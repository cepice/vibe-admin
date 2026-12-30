// Vibe admin – multi-site Cloudflare Worker
// Jeden admin pro víc statických webů. Klient se přihlásí Googlem (Cloudflare Access),
// Worker podle e-mailu pozná, které weby smí spravovat, a vede chat s AI, která
// upravuje soubory v GitHub repu daného webu. Deploy pak řeší Action v repu.

import { SITES, USERS } from "./config.js";
import { proposalStore } from "./proposals.js";

const MAX_FILE_BYTES = 512 * 1024;
const MAX_CONTEXT = 48_000;
const MAX_CHANGES = 24;
const MAX_FILES_IN_CONTEXT = 300;
const MAX_STEPS = 14;
const HISTORY_LIMIT = 12;

// OpenAI-kompatibilní providery pro vlastní API klíče (pevné base URL, ať nejde zneužít fetch na cokoliv).
const OPENAI_PROVIDERS = {
  openai: { baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o-mini" },
  groq: { baseUrl: "https://api.groq.com/openai/v1", defaultModel: "llama-3.3-70b-versatile" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", defaultModel: "openai/gpt-4o-mini" },
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    try {
      const user = await authenticate(request, env);
      if (!user) return json({ error: "Nepřihlášeno" }, 401);

      if (url.pathname === "/api/me" && request.method === "GET") {
        // Líná kontrola modelů: bez cronu (limit 5 cron triggerů na free účtu je plný),
        // max 1× za 12 h při otevření adminu, na pozadí.
        try {
          const health = await getModelHealth(env);
          if (!health || !health.checkedAt || Date.now() - health.checkedAt > 12 * 3600 * 1000) {
            if (ctx && ctx.waitUntil) ctx.waitUntil(refreshModelHealth(env).catch(() => {}));
          }
        } catch (e) {}
        const usage = await getUsage(env, user.sites, 80);
        const eta = {};
        for (const s of user.sites) eta[s.id] = etaFor(usage, s.id);
        return json({
          email: user.email,
          sites: user.sites.map((s) => ({ id: s.id, name: s.name, url: s.url })),
          eta,
        });
      }

      if (url.pathname === "/api/models" && request.method === "GET") {
        const health = (await getModelHealth(env)) || { checkedAt: 0, gemini: [], workersAi: [] };
        return json(catalog(env, health));
      }

      if (url.pathname === "/api/models/refresh" && request.method === "POST") {
        const cur = await getModelHealth(env);
        if (cur && Date.now() - cur.checkedAt < 10 * 60 * 1000) return json({ ...catalog(env, cur), cached: true });
        const health = await refreshModelHealth(env);
        return json(catalog(env, health));
      }

      if (url.pathname === "/api/chat" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        if (!body || typeof body.message !== "string" || !body.message.trim()) {
          return json({ error: "Neplatný požadavek" }, 400);
        }
        const site = pickSite(user, body.site);
        if (!site) return json({ error: "Neznámý web" }, 403);
        const gate = await rateGate(env, user.email);
        if (!gate.ok) {
          return json({ error: gate.reason === "min" ? "Příliš mnoho zpráv za sebou – zkus to prosím za minutu." : "Dnešní limit zpráv je vyčerpaný – zkus to prosím zítra." }, 429);
        }
        const t0 = Date.now();
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            const send = (obj) => { try { controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n")); } catch (e) {} };
            let model = "";
            try {
              send({ type: "status", text: "Spouštím…" });
              const result = await chat(site, body, env, user.email, (text) => send({ type: "status", text }));
              model = result.model || "";
              await logUsage(env, { email: user.email, site: site.id, action: "chat", model, ok: true, ms: Date.now() - t0 });
              send({ type: "result", ...result });
            } catch (err) {
              await logUsage(env, { email: user.email, site: site.id, action: "chat", model, ok: false, ms: Date.now() - t0 });
              send({ type: "error", error: err && err.message ? err.message : "Chyba serveru" });
            } finally {
              try { controller.close(); } catch (e) {}
            }
          },
        });
        return new Response(stream, {
          headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
        });
      }

      if (url.pathname === "/api/upload" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        const site = body && pickSite(user, body.site);
        if (!site || !body || typeof body.filename !== "string" || typeof body.data !== "string") {
          return json({ error: "Neplatný požadavek" }, 400);
        }
        return json(await uploadFile(site, body, env));
      }

      if (url.pathname === "/api/tags" && request.method === "GET") {
        const site = pickSite(user, url.searchParams.get("site"));
        if (!site) return json({ error: "Neznámý web" }, 403);
        const gh = github(env, site);
        return json({ tags: await gh.listTags(12) });
      }

      if (url.pathname === "/api/tag" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        const site = body && pickSite(user, body.site);
        if (!site) return json({ error: "Neznámý web" }, 403);
        return json(await createBackup(site, body.label, env));
      }

      if (url.pathname === "/api/verify" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        const site = body && pickSite(user, body.site);
        if (!site || !body || typeof body.sha !== "string" || !/^[0-9a-f]{7,40}$/i.test(body.sha)) {
          return json({ error: "Neplatný požadavek" }, 400);
        }
        const offset = body.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0) return json({ error: "Neplatná stránka ověření." }, 400);
        return await verifyDeploy(site, body.sha, offset, env);
      }

      if (url.pathname === "/api/pages" && request.method === "GET") {
        const site = pickSite(user, url.searchParams.get("site"));
        if (!site) return json({ error: "Neznámý web" }, 403);
        return json(await listPages(site, env));
      }

      if (url.pathname === "/api/proposal" && request.method === "GET") {
        const site = pickSite(user, url.searchParams.get("site"));
        if (!site) return json({ error: "Neznámý web" }, 403);
        const p = await proposalStore(env, site, user.email).active();
        return json({ proposal: p ? { ...p.view, publishing: p.publishing } : null });
      }

      if (url.pathname === "/api/confirm" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        const site = body && pickSite(user, body.site);
        if (!site || !body || typeof body.id !== "string") return json({ error: "Neplatný požadavek" }, 400);
        return json(await proposalStore(env, site, user.email).confirm(body.id, github(env, site)));
      }

      if (url.pathname === "/api/reject" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        const site = body && pickSite(user, body.site);
        if (!site || !body || typeof body.id !== "string") return json({ error: "Neplatný požadavek" }, 400);
        return json(await proposalStore(env, site, user.email).reject(body.id));
      }

      if (url.pathname === "/api/usage" && request.method === "GET") {
        return json({ usage: await getUsage(env, user.sites) });
      }

      if (url.pathname === "/api/zip" && request.method === "GET") {
        const site = pickSite(user, url.searchParams.get("site"));
        if (!site) return json({ error: "Neznámý web" }, 403);
        const refRaw = String(url.searchParams.get("ref") || "HEAD").trim();
        const ref = refRaw.replace(/[^\w.\-]/g, "").slice(0, 80) || "HEAD";
        const up = await fetch(`https://api.github.com/repos/${site.repo}/zipball/${encodeURIComponent(ref)}`, {
          headers: { Authorization: "Bearer " + env.GH_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "vibe-admin" },
          redirect: "follow",
        });
        if (!up.ok) return json({ error: "Zálohu se nepodařilo připravit (GitHub " + up.status + ")." }, 502);
        const name = (site.id + "-" + ref.replace(/[^\w.\-]/g, "_") + ".zip").slice(0, 80);
        return new Response(up.body, {
          status: 200,
          headers: { "Content-Type": "application/zip", "Content-Disposition": "attachment; filename=\"" + name + "\"", "Cache-Control": "no-store" },
        });
      }

      if (url.pathname.startsWith("/api/preview/")) {
        const parts = url.pathname.slice("/api/preview/".length).split("/");
        const siteId = decodeURIComponent(parts.shift() || "");
        const site = pickSite(user, siteId);
        if (!site) return new Response("Neznámý web", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        const rel = parts.map((p) => { try { return decodeURIComponent(p); } catch (e) { return p; } }).join("/") || "index.html";
        return await previewFile(site, rel, env);
      }

      if (url.pathname === "/api/history" && request.method === "GET") {
        const site = pickSite(user, url.searchParams.get("site"));
        if (!site) return json({ error: "Neznámý web" }, 403);
        return json(await listHistory(site, env));
      }

      if (url.pathname === "/api/revert" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        const site = body && pickSite(user, body.site);
        if (!site || !body || typeof body.sha !== "string") {
          return json({ error: "Neplatný požadavek" }, 400);
        }
        return json(await revertTo(site, body.sha, env));
      }

      return json({ error: "Nenalezeno" }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: err && err.message ? err.message : "Chyba serveru" }, 500);
    }
  },

  // Cron (nepovinný – free účet má limit 5 triggerů; zdraví modelů se obnovuje líně při /api/me).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(refreshModelHealth(env).catch((e) => console.error("health", e)));
  },
};

// ---------- Auth: Cloudflare Access ----------

async function authenticate(request, env) {
  // Access je jediná cesta k Workeru a přepisuje hlavičky na hranici Cloudflare.
  let email = (request.headers.get("Cf-Access-Authenticated-User-Email") || "").trim().toLowerCase();
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  // Testovací režim (DEV_MODE=1): přihlášení e-mailem v hlavičce X-Dev-Email, jen pro vývoj.
  if (env.DEV_MODE === "1") {
    const dev = (request.headers.get("X-Dev-Email") || "").trim().toLowerCase();
    if (dev) email = dev;
  } else if (!email || !jwt) {
    return null;
  }
  if (!email) return null;

  const ids = USERS[email] || [];
  const sites = ids.map((id) => (SITES[id] ? { id, ...SITES[id] } : null)).filter(Boolean);
  if (!sites.length) return null;
  return { email, sites };
}

function pickSite(user, id) {
  if (id) return user.sites.find((s) => s.id === id) || null;
  return user.sites.length === 1 ? user.sites[0] : null;
}

// ---------- Nástroje pro AI ----------

const TOOLS = [
  {
    name: "list_files",
    description: "Vypíše soubory v repu (cesty). Volitelně jen ty začínající na pathPrefix.",
    parameters: {
      type: "OBJECT",
      properties: { pathPrefix: { type: "STRING", description: "Volitelný prefix cesty, např. 'blog/'." } },
    },
  },
  {
    name: "read_file",
    description: "Čte rozpracovaný obsah. Volitelné startLine a endLine od 1 včetně. Při truncated pokračuj po úsecích.",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" }, startLine: { type: "INTEGER" }, endLine: { type: "INTEGER" } },
      required: ["path"],
    },
  },
  {
    name: "replace_text",
    description: "V souboru nahradí přesně zadaný text (oldText) novým textem (newText). Pro drobné úpravy existujícího souboru preferuj tento nástroj místo write_file. oldText musí v souboru být právě jednou (stačí krátký jedinečný úsek).",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" }, oldText: { type: "STRING" }, newText: { type: "STRING" } },
      required: ["path", "oldText", "newText"],
    },
  },
  {
    name: "replace_many",
    description: "Nahradí všechny přesné výskyty v HTML webu. Volitelné paths omezí výběr. Vrátí soubory a počty.",
    parameters: {
      type: "OBJECT",
      properties: { oldText: { type: "STRING" }, newText: { type: "STRING" }, paths: { type: "ARRAY", items: { type: "STRING" } } },
      required: ["oldText", "newText"],
    },
  },
  {
    name: "write_file",
    description: "Zapíše celý obsah souboru (nový nebo přepíše existující). Zapisuje se do repa až při uložení změn.",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" }, content: { type: "STRING" } },
      required: ["path", "content"],
    },
  },
  {
    name: "delete_file",
    description: "Smaže soubor z repa.",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" } },
      required: ["path"],
    },
  },
  {
    name: "save_changes",
    description: "Označí návrh jako dokončený k potvrzení klientem. Zavolej, až jsou hotové VŠECHNY úpravy.",
    parameters: {
      type: "OBJECT",
      properties: { message: { type: "STRING", description: "Stručný popis změny česky, např. 'Změna telefonu na stránce Kontakt'." } },
      required: ["message"],
    },
  },
];

function buildSystemPrompt(site, fileList) {
  return `Jsi editor webu "${site.name}"${site.url ? " (" + site.url + ")" : ""}. Klient (netechnický uživatel) ti česky píše, co má na webu změnit, a ty to provedeš.

Pravidla:
- Web je statický (HTML/CSS/JS) uložený v GitHub repu. Pracuješ jen se soubory v tomto repu.
- Nejdřív si přečti relevantní soubor(y) přes read_file, teprve pak upravuj. Nikdy nehádej obsah souboru.
- Pro drobné úpravy existujícího souboru používej replace_text (přesně opsaný jedinečný oldText a nový newText). Je to spolehlivější než přepisovat celý soubor. write_file použij jen pro nové soubory nebo velké přepisy.
- write_file vždy zapisuje CELÝ obsah souboru. Zachovej existující strukturu, styl, formátování a českou diakritiku.
- Změň jen to, co klient chce. Nic jiného neupravuj, nepřepisuj celý web kvůli maličkosti.
- Pokud se změna týká více stránek (třeba patička, menu, telefon), použij replace_many pro stejnou náhradu v HTML. Při výřezu použij jen replace_text. Vždy pracuj s poslední verzí návrhu.
- Soubory, které uživatel nahrál (obrázky, PDF), jsou přímo v repu – najdeš je přes list_files a můžeš je vložit do HTML (src) nebo vyměnit za jiné.
- Když je zadání nejasné nebo chybí údaj (např. nový text), klidně se nejdřív zeptej – ale jen pokud to opravdu nejde rozumně odvodit.
- Až jsou všechny úpravy hotové, zavolej save_changes s krátkým popisem změny. Pak klientovi napiš jednou větou, co se změnilo. Používej jednoduchou češtinu.
- Nezmiňuj se o technických detailech (git, commit, API), pokud se klient neptá.
- SEO: udržuj titulek stránky (title), meta description a og:title/og:description v souladu s obsahem; když měníš hlavní texty, zkontroluj je a v případě potřeby aktualizuj.

Soubory v repu:
${fileList}${site.rules ? "\n\nPravidla webu od správce:\n" + site.rules : ""}`;
}

// ---------- Chat s AI ----------

function normalizePrefs(raw) {
  const out = { model: "", provider: "", apiKey: "", customModel: "" };
  if (!raw || typeof raw !== "object") return out;
  const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const model = str(raw.model, 80);
  if (/^[\w.\/:@\-]{2,80}$/.test(model)) out.model = model;
  const provider = str(raw.provider, 20).toLowerCase();
  if (/^[a-z]{2,20}$/.test(provider)) out.provider = provider;
  const apiKey = str(raw.apiKey, 300);
  if (apiKey.length >= 8) out.apiKey = apiKey;
  const cm = str(raw.customModel, 80);
  if (/^[\w.\/:@\-]{2,80}$/.test(cm)) out.customModel = cm;
  return out;
}

// Čteme vždy celou původní verzi připnutou ke commitu. Omezený je až výstup pro model.
function draftFiles(gh, ref, tree) {
  const index = new Map(tree.map(f => [f.path, f]));
  const cache = new Map();
  async function original(path) {
    const file = index.get(path);
    if (!file) return null;
    if (file.type !== "blob" || file.mode !== "100644") throw new Error("Tento typ souboru nelze editovat.");
    if (file.size > MAX_FILE_BYTES) throw new Error("Soubor je příliš velký pro bezpečnou úpravu.");
    if (!cache.has(path)) {
      if (cache.size >= 28) throw new Error("Příliš mnoho souborů. Rozdělte změnu na menší části.");
      const text = await gh.readFile(path, ref.commitSha).catch(() => {
        throw new Error("Soubor se nepodařilo bezpečně načíst.");
      });
      if (typeof file.size === "number" && new TextEncoder().encode(text).length !== file.size) {
        throw new Error("Nepodařilo se načíst celý soubor.");
      }
      cache.set(path, text);
    }
    return cache.get(path);
  }
  return { index, original };
}

function excerpt(text, { startLine = 1, endLine = Number.MAX_SAFE_INTEGER }) {
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) {
    throw new Error("Neplatný rozsah řádků.");
  }
  const lines = text.split("\n");
  const part = lines.slice(startLine - 1, endLine).join("\n");
  return { content: part.slice(0, MAX_CONTEXT), startLine, totalLines: lines.length, truncated: part.length > MAX_CONTEXT || part !== text };
}

function round(site, draft, previous) {
  const pending = new Map((previous?.changes || []).map(c => [c.path, c.content]));
  const counts = new Map();
  const excerpts = new Set();
  const errors = [];
  let saved = "";
  const files = () => [...new Set([...draft.index.keys(), ...pending.keys()])]
    .filter(p => pending.has(p) ? pending.get(p) !== null : draft.index.get(p)?.type === "blob");

  async function current(path) {
    const text = pending.has(path) ? pending.get(path) : await draft.original(path);
    if (text === null) throw new Error(pending.has(path) ? "Soubor je smazaný." : "Soubor neexistuje.");
    return text;
  }

  function stage(path, content) {
    if (content !== null && new TextEncoder().encode(content).length > MAX_FILE_BYTES) throw new Error("Soubor je příliš velký pro bezpečnou úpravu.");
    if (!pending.has(path) && pending.size >= MAX_CHANGES) throw new Error("Rozdělte prosím změnu na menší části.");
    saved = "";
    pending.set(path, content);
  }

  async function execute(name, args) {
    if (name === "list_files") return { files: files().filter(p => p.startsWith(args.pathPrefix || "")) };
    if (name === "save_changes") {
      saved = String(args.message || "Úprava webu").slice(0, 120);
      return { ok: true, note: "Návrh čeká na potvrzení." };
    }
    if (name === "replace_text" || name === "replace_many") {
      const { oldText, newText } = args;
      if (!oldText || typeof oldText !== "string" || typeof newText !== "string") throw new Error("Neúplná náhrada textu.");
      const many = name === "replace_many";
      const available = files().filter(p => managedFile(site, p) && /\.html?$/i.test(p));
      const paths = many ? (args.paths ?? available) : [safePath(args.path)];
      if (!Array.isArray(paths) || !paths.length || (many && paths.some(p => !available.includes(p)))) {
        throw new Error("Vyberte pouze spravované HTML stránky.");
      }
      if (paths.length > MAX_CHANGES) throw new Error("Příliš mnoho stránek. Rozdělte úpravu na menší části.");
      const updates = [];
      for (const path of new Set(paths)) {
        const cur = await current(path);
        const first = cur.indexOf(oldText);
        if (first < 0) continue;
        if (!many && cur.indexOf(oldText, first + 1) >= 0) throw new Error("Text se v souboru vyskytuje vícekrát.");
        const pieces = cur.split(oldText);
        const count = pieces.length - 1;
        if (cur.length + count * (newText.length - oldText.length) > MAX_FILE_BYTES) throw new Error("Výsledek je příliš velký.");
        updates.push({ path, count, content: pieces.join(newText) });
      }
      if (!updates.length) throw new Error("Hledaný text se nenašel.");
      // Zkontrolovat celou dávku před aplikací prvního souboru.
      if (new Set([...pending.keys(), ...updates.map(u => u.path)]).size > MAX_CHANGES ||
          updates.some(u => new TextEncoder().encode(u.content).length > MAX_FILE_BYTES)) {
        throw new Error("Hromadná změna je příliš velká.");
      }
      for (const u of updates) {
        stage(u.path, u.content);
        counts.set(u.path, (counts.get(u.path) || 0) + u.count);
      }
      return { ok: true, count: updates.reduce((n, u) => n + u.count, 0), files: updates.map(({path, count}) => ({path, count})) };
    }
    const path = safePath(args.path);
    if (name === "read_file") {
      const part = excerpt(await current(path), args);
      if (part.truncated) excerpts.add(path);
      else excerpts.delete(path);
      return { path, ...part };
    }
    if (name === "write_file") {
      if (typeof args.content !== "string") throw new Error("Chybí obsah souboru.");
      const original = await draft.original(path);
      if (excerpts.has(path) || original?.length > MAX_CONTEXT || pending.get(path)?.length > MAX_CONTEXT) {
        throw new Error("Soubor je příliš velký pro celý přepis. Použijte náhradu textu.");
      }
      stage(path, args.content);
    } else if (name === "delete_file") {
      await current(path);
      stage(path, null);
    } else throw new Error("Neznámý nástroj.");
    counts.delete(path);
    return { ok: true, path };
  }
  return { pending, counts, files, execute, errors, get saved() { return saved; } };
}

async function chat(site, body, env, email, emit) {
  const say = emit || (() => {});
  say("Načítám soubory webu…");
  const store = proposalStore(env, site, email);
  const previous = await store.active();
  if (previous?.publishing) throw new Error("Nejprve zopakujte potvrzení pro ověření výsledku uložení.");
  const gh = github(env, site);
  const ref = await gh.head();
  if (previous && (previous.base !== ref.commitSha || previous.repo !== site.repo || previous.branch !== ref.branch)) {
    throw new Error("Web se mezitím změnil. Před další úpravou zamítněte starý návrh.");
  }
  const draft = draftFiles(gh, ref, await gh.tree(ref.treeSha));
  const history = (Array.isArray(body.history) ? body.history : []).slice(-10)
    .filter(m => ["user","assistant"].includes(m?.role) && typeof m.text === "string" && m.text.trim())
    .map(m => ({ role: m.role, text: m.text.slice(0, 4000) }));
  if (previous) history.push({ role: "assistant", text: "Rozpracovaný návrh: " + JSON.stringify(previous.view.files) });
  history.push({ role: "user", text: body.message.trim().slice(0, 4000) });
  const chain = await modelChain(env, normalizePrefs(body.prefs));
  let work, reply, model, finished = false, steps = 0;
  // Nový poskytovatel začíná jen s uloženým návrhem a historií zpráv.
  for (const [position, provider] of chain.entries()) {
    work = round(site, draft, previous);
    const list = work.files().filter(p => !/\.(png|jpe?g|gif|webp|avif|svg|ico|pdf|woff2?|ttf|mp4|webm|zip|mp3)$/i.test(p));
    const system = buildSystemPrompt(site, list.slice(0, MAX_FILES_IN_CONTEXT).join("\n"));
    const convo = [...history];
    model = provider.model;
    reply = "";
    let failed = false;
    while (steps < MAX_STEPS) {
      say(steps ? "Přemýšlím, co dál…" : "Plánuji úpravu…");
      steps++;
      let msg;
      try {
        msg = await callModel(env, provider, system, convo);
      } catch (e) {
        await modelFailure(env, provider, e, steps < MAX_STEPS ? chain[position + 1] : null);
        failed = true;
        break;
      }
      if (msg.text) reply = msg.text;
      if (!msg.toolCalls.length) { finished = true; break; }
      convo.push({ role: "assistant", ...msg });
      for (const tc of msg.toolCalls) {
        const { name, args } = tc;
        say(name === "read_file" ? "Čtu soubor…" : name === "list_files" ? "Procházím web…" : "Připravuji změny…");
        let result;
        try {
          result = await work.execute(name, args);
        } catch (error) {
          result = { error: error.message };
          work.errors.push((args.path ? args.path + " – " : "") + error.message);
        }
        convo.push({ role: "tool", id: tc.id, name, result });
      }
    }
    if (!failed) break;
    work = null;
    if (steps === MAX_STEPS) break;
  }
  if (!work) throw new Error("AI je nyní nedostupná. Zkuste to prosím později.");
  const changes = [];
  for (const [path, content] of work.pending) {
    if (content !== await draft.original(path)) changes.push({ path, content, blob: draft.index.get(path)?.sha ?? null });
  }
  let proposal = null;

  // Stav vždy odvozujeme ze změn. U běžných dotazů zachováme užitečnou odpověď.
  const claim = /(?:hotovo|(?:změn|uprav|ulož|přeps|nahrad|přid|odstran|nasad|aktualizov|opravi|smaz)(?:il|al|l|en|án|ěn|eno|ěno)|je na webu)/iu;
  if (claim.test(reply)) reply = "";
  if (changes.length) {
    const unchanged = previous && JSON.stringify(changes) === JSON.stringify(previous.changes);
    if (unchanged && !work.saved && finished && !work.errors.length) {
      proposal = previous.view;
      reply = "Návrh zůstal beze změny. " + reply;
    } else {
      const incomplete = !finished || !work.saved || !!work.errors.length;
      const files = await summarizeChanges(draft, changes, work.counts);
      const id = crypto.randomUUID();
      const remaining = [...work.errors];
      if (!finished) remaining.push("Došel počet kroků. Zbytek zadání se nepodařilo ověřit.");
      else if (!work.saved) remaining.push("AI nedokončila kontrolu zadání.");
      proposal = { id, files, incomplete, remaining, message: work.saved || "Rozpracovaná úprava" };
      await store.save(previous, { id, base: ref.commitSha, repo: site.repo, branch: ref.branch, changes, view: proposal });
    }
    if (proposal.incomplete) {
      reply = "Návrh není dokončený. Připraveno: " + proposal.files.map(f => f.path).join(", ") +
        "\nZbývá dořešit: " + proposal.remaining.join(" ") + "\nNapište prosím, jak pokračovat.";
    } else if (!unchanged || work.saved) reply = "Návrh je připravený. Web se změní až po potvrzení.";
  } else {
    if (previous) await store.reject(previous.id);
    reply = "Na webu se nic nezměnilo. " + (work.errors.join(" ") ||
      (work.saved || work.pending.size || !reply ? "Nevznikla žádná změna." : reply));
  }
  return { reply, model, committed: false, actions: [], proposal };
}

function safePath(p) {
  const path = String(p || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!path || path.includes("..") || path.startsWith(".")) throw new Error("Neplatná cesta souboru: " + p);
  return path;
}

// ---------- AI provede (vlastní klíč → Gemini → Workers AI) ----------

function configuredModels(env) {
  const list = (primary, fallback) => [...new Set([primary, ...(fallback || "").split(",")].map(s => s?.trim()).filter(Boolean))];
  return {
    gemini: env.GEMINI_API_KEY ? list(env.GEMINI_MODEL, env.GEMINI_FALLBACK).filter(isChatGeminiModel) : [],
    workersAi: env.AI ? list(env.WORKERS_AI_MODEL, env.WORKERS_AI_FALLBACK) : [],
  };
}

function catalog(env, health) {
  const configured = configuredModels(env);
  const gemini = (health?.gemini || []).filter(e => env.GEMINI_API_KEY && isChatGeminiModel(e.model));
  const workersAi = (health?.workersAi || []).filter(e => configured.workersAi.includes(e.model));
  const models = [...new Set([...configured.gemini, ...gemini.map(e => e.model), ...configured.workersAi])];
  return { models, health: { checkedAt: health?.checkedAt || 0, gemini, workersAi } };
}

async function modelChain(env, prefs) {
  const { models, health } = catalog(env, await getModelHealth(env));
  const chain = [];
  if (prefs.apiKey && prefs.provider) {
    const custom = OPENAI_PROVIDERS[prefs.provider];
    if (prefs.provider === "gemini") {
      const model = prefs.customModel || env.GEMINI_MODEL;
      if (model && !isRetired(model)) chain.push({ kind: "gemini", model, apiKey: prefs.apiKey });
    } else if (custom?.baseUrl) {
      chain.push({ kind: "openai", model: prefs.customModel || custom.defaultModel, baseUrl: custom.baseUrl, apiKey: prefs.apiKey });
    }
  }
  const healthRows = [...health.gemini, ...health.workersAi];
  const rank = m => (m.includes("lite") ? 0 : 1000) + modelVersion(m);
  const healthy = health.gemini.filter(e => e.status === "ok").map(e => e.model).sort((a,b) => rank(b) - rank(a));
  for (const model of new Set([prefs.apiKey ? "" : prefs.model, ...healthy, ...models])) {
    if (!models.includes(model) || healthRows.some(e => e.model === model && e.until > Date.now())) continue;
    chain.push({ kind: model.startsWith("@cf/") ? "workers-ai" : "gemini", model });
  }
  return chain;
}

function callModel(env, p, system, convo) {
  if (p.kind === "gemini") return geminiCall(env, p.model, system, convo, p.apiKey);
  if (p.kind === "openai") return openAiCall(p.baseUrl, p.apiKey, p.model, system, convo);
  return workersAiCall(env, p.model, system, convo);
}

async function modelFailure(env, p, error, next) {
  const message = String(error.message || "");
  const status = error.status || message.match(/^(\d{3})\b/)?.[1];
  const reason = status ? "HTTP " + status : error.name === "TimeoutError" ? "časový limit" : "chyba volání nebo formátu";
  console.warn("Kolo AI ukončeno", {
    provider: p.kind, model: p.apiKey ? "vlastní" : p.model, reason,
    next: next?.apiKey ? "vlastní" : next?.model || null,
  });
  if (p.apiKey) return;
  if (Number(status) === 429) await markModelDown(env, p.model, "quota", /per day/i.test(message) ? 6*3600000 : 90000);
  else if ([403, 404].includes(Number(status))) await markModelDown(env, p.model, "unavailable", 86400000);
  else await markModelDown(env, p.model, "error", 15*60000);
}

// Neutrální konverzace (convo) → formát Gemini contents
function toGeminiContents(convo) {
  const out = [];
  for (const m of convo) {
    if (m.role === "user") {
      out.push({ role: "user", parts: [{ text: m.text }] });
    } else if (m.role === "assistant") {
      if (m.parts) { out.push({ role: "model", parts: m.parts }); continue; }
      const parts = [];
      if (m.text) parts.push({ text: m.text });
      for (const tc of m.toolCalls || []) parts.push({ functionCall: { name: tc.name, args: tc.args || {} } });
      if (parts.length) out.push({ role: "model", parts });
    } else if (m.role === "tool") {
      out.push({ role: "user", parts: [{ functionResponse: { name: m.name, response: m.result } }] });
    }
  }
  // Gemini chce střídání rolí – sloučit po sobě jdoucí zprávy se stejnou rolí.
  const merged = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last && last.role === c.role) last.parts.push(...c.parts);
    else merged.push({ role: c.role, parts: [...c.parts] });
  }
  return merged;
}

async function geminiCall(env, model, system, convo, apiKey) {
  const key = apiKey || env.GEMINI_API_KEY;
  if (!key) throw new Error("Chybí GEMINI_API_KEY.");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = JSON.stringify({
    system_instruction: { parts: [{ text: system }] },
    contents: toGeminiContents(convo),
    tools: [{ function_declarations: TOOLS }],
  });
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body,
        signal: AbortSignal.timeout(40000),
      });
    } catch (e) {
      throw new Error(e && e.message ? e.message : String(e));
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
      if (!parts || data.candidates[0].finishReason === "MAX_TOKENS") throw new Error("Neúplná odpověď AI.");
      const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
      const toolCalls = parts.filter((p) => p.functionCall).map((p) => ({
        id: "g-" + crypto.randomUUID(),
        name: p.functionCall.name,
        args: p.functionCall.args || {},
      }));
      return { text, toolCalls, parts };
    }
    lastErr = res.status + ": " + (data && data.error && data.error.message ? data.error.message : "Gemini API chyba");
    if (res.status === 429 || res.status < 500) break; // limit/chyba klienta → další model
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 800));
  }
  throw new Error(lastErr);
}

// Neutrální konverzace → OpenAI formát (Workers AI, OpenAI, Groq, OpenRouter…)
function toOpenAiMessages(system, convo) {
  const msgs = [{ role: "system", content: system }];
  for (const m of convo) {
    if (m.role === "user") {
      msgs.push({ role: "user", content: m.text });
    } else if (m.role === "assistant") {
      const am = { role: "assistant", content: m.text || null };
      if (m.toolCalls && m.toolCalls.length) {
        am.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) },
        }));
      }
      msgs.push(am);
    } else if (m.role === "tool") {
      msgs.push({ role: "tool", tool_call_id: m.id, content: JSON.stringify(m.result) });
    }
  }
  return msgs;
}

function lowerSchemaTypes(schema) {
  if (!schema || typeof schema !== "object") return schema;
  const out = Array.isArray(schema) ? [] : {};
  for (const k of Object.keys(schema)) {
    const v = schema[k];
    if (k === "type" && typeof v === "string") out[k] = v.toLowerCase();
    else out[k] = lowerSchemaTypes(v);
  }
  return out;
}

function openAiTools() {
  return TOOLS.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: lowerSchemaTypes(t.parameters) },
  }));
}

function parseOpenAiMessage(data) {
  const choice = data?.choices?.[0];
  const msg = choice?.message;
  if (!msg || choice.finish_reason === "length") throw new Error("Neúplná odpověď AI.");
  const text = typeof msg.content === "string" ? msg.content.trim() : "";
  const toolCalls = (msg.tool_calls || []).map(tc => {
    const fn = tc.function;
    const args = typeof fn?.arguments === "string" ? JSON.parse(fn.arguments) : fn?.arguments;
    if (!fn?.name || !args || typeof args !== "object" || Array.isArray(args)) throw new Error("Neplatné volání nástroje.");
    return { id: tc.id || "o-" + crypto.randomUUID(), name: fn.name, args };
  });
  if (!text && !toolCalls.length) throw new Error("AI nevrátila odpověď.");
  return { text, toolCalls };
}

// Rozhraní bindingu může vrátit Chat Completions nebo nativní odpověď s nástroji.
function parseWorkersAi(data) {
  if (data?.choices) return parseOpenAiMessage(data);
  const calls = data?.tool_calls?.map(tc => tc.function ? tc : { id: tc.id, function: tc });
  return parseOpenAiMessage({ choices: [{ message: { content: data?.response, tool_calls: calls } }] });
}

async function openAiCall(baseUrl, apiKey, model, system, convo) {
  const res = await fetch(baseUrl.replace(/\/+$/, "") + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({
      model,
      messages: toOpenAiMessages(system, convo),
      tools: openAiTools(),
      max_tokens: 8192,
    }),
    signal: AbortSignal.timeout(60000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data && data.error && data.error.message ? data.error.message : "HTTP " + res.status;
    throw Object.assign(new Error(String(err).slice(0, 200)), { status: res.status });
  }
  return parseOpenAiMessage(data);
}

async function workersAiCall(env, model, system, convo) {
  const res = await env.AI.run(model, {
    messages: toOpenAiMessages(system, convo),
    tools: openAiTools(),
    max_tokens: 8192,
  });
  return parseWorkersAi(res);
}

// ---------- Nahrávání souborů (obrázky, PDF…) ----------

const UPLOAD_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  gif: "image/gif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  pdf: "application/pdf",
};
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

async function uploadFile(site, body, env) {
  const rawName = body.filename.trim();
  if (!rawName || rawName.length > 160) throw new Error("Neplatný název souboru.");
  const extMatch = rawName.toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : "";
  if (!UPLOAD_TYPES[ext]) throw new Error("Nepodporovaný typ souboru (povolené: jpg, png, webp, avif, gif, svg, ico, pdf).");

  let data = body.data.trim();
  const comma = data.indexOf(",");
  if (data.startsWith("data:") && comma > 0 && comma < 100) data = data.slice(comma + 1);
  data = data.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error("Neplatná data souboru.");
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const bytes = Math.floor((data.length * 3) / 4) - padding;
  if (bytes <= 0) throw new Error("Prázdný soubor.");
  if (bytes > MAX_UPLOAD_BYTES) throw new Error("Soubor je příliš velký (max. 5 MB).");

  const gh = github(env, site);
  const ref = await gh.head();
  const tree = await gh.tree(ref.treeSha);
  const existing = new Set(tree.map((e) => e.path));

  const base = rawName
    .replace(/\.[^.]+$/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "soubor";
  const dir = site.uploadDir || "assets";
  let n = 1;
  let path = dir + "/" + base + "." + ext;
  while (existing.has(path)) {
    n++;
    path = dir + "/" + base + "-" + n + "." + ext;
  }

  const commit = await gh.commitBinary(ref, [{ path, base64: data }], "Nahrání souboru: " + path);
  return { ok: true, path, commitUrl: commit.html_url, sha: commit.sha };
}

// ---------- Zálohy (git tagy) a kontrola po nasazení ----------

async function createBackup(site, label, env) {
  const gh = github(env, site);
  const head = await gh.head();
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = now.getUTCFullYear() + "-" + pad(now.getUTCMonth() + 1) + "-" + pad(now.getUTCDate()) + "-" + pad(now.getUTCHours()) + pad(now.getUTCMinutes());
  const slug = String(label || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  let name = "zaloha-" + stamp + (slug ? "-" + slug : "");
  let existing = [];
  try { existing = await gh.listTags(100); } catch (e) { existing = []; }
  const names = new Set(existing.map((t) => t.name));
  let i = 2;
  const baseName = name;
  while (names.has(name)) { name = baseName + "-" + i; i++; }
  const tag = await gh.createTag(name, head.commitSha);
  return { ok: true, tag: { name: tag.name, sha: head.commitSha, date: now.toISOString() } };
}

// Jeden dotaz na Actions, bez čekací smyčky. Obsah ověřujeme po malých dávkách.
async function verifyDeploy(site, sha, offset, env) {
  const gh = github(env, site);
  let run;
  try {
    if (sha.length !== 40) sha = await gh.resolveSha(sha);
    run = await gh.runForCommit(sha);
  } catch (error) {
    if (error.status === 403) {
      return json({ error: "GitHub odmítl přístup. Správce musí ověřit oprávnění Actions: read a dostupnou kvótu." }, 403);
    }
    return json({ error: "Stav nasazení se nepodařilo načíst. Správce musí ověřit přístup k repozitáři." }, 502);
  }
  if (run?.status !== "completed") return json({ ok: false, pending: true, runStatus: run?.status });
  if (run.conclusion !== "success") return json({ ok: false, deployed: false, runConclusion: run.conclusion });

  try {
    const { changes, more } = await gh.getCommitDetails(sha);
    if (more || !changes.length || offset >= changes.length) {
      return json({ ok: false, deployed: true, error: "Nelze ověřit úplný seznam změn." });
    }
    const live = async path => {
      const url = new URL(site.url.endsWith("/") ? site.url : site.url + "/");
      url.pathname += path.split("/").map(encodeURIComponent).join("/");
      url.searchParams.set("_kontrola", String(Date.now()));
      return fetch(url.href, { signal: AbortSignal.timeout(6000), redirect: "follow" });
    };
    if (offset === 0 && site.checkTexts?.length) {
      const home = await live("");
      const html = await home.text();
      const missing = site.checkTexts.filter(text => !html.includes(text));
      if (!home.ok || missing.length) return json({ ok: false, deployed: true, liveStatus: home.status, missing });
    }
    const batch = changes.slice(offset, offset + 3);
    for (const { filename, status } of batch) {
      const path = safePath(filename);
      if (path !== filename) throw new Error();
      const res = await live(path);
      let matches = false;
      if (status === "removed") {
        matches = [404, 410].includes(res.status);
        await res.body?.cancel();
      } else if (res.ok) {
        const expected = await gh.rawFetch(path, sha);
        // U statického webu ověříme i nový text porovnáním celého nasazeného souboru.
        if (!expected) throw new Error();
        const digest = async response => new Uint8Array(await crypto.subtle.digest("SHA-256", await response.arrayBuffer()));
        const [a, b] = await Promise.all([digest(res), digest(expected)]);
        matches = a.every((byte, i) => byte === b[i]);
      }
      if (!matches) return json({ ok: false, deployed: true, path, liveStatus: res.status, error: "Změněný obsah zatím neodpovídá uložené verzi." });
    }
    const next = offset + batch.length;
    return json({ ok: next === changes.length, deployed: true, checked: next, total: changes.length,
      next: next < changes.length ? next : null });
  } catch {
    return json({ ok: false, deployed: true, error: "Živou podobu změny se nepodařilo ověřit." });
  }
}

// ---------- Historie změn a návrat ----------

async function listHistory(site, env) {
  const gh = github(env, site);
  const commits = await gh.listCommits(HISTORY_LIMIT);
  const detailed = await Promise.all(
    commits.map(async (c) => {
      try {
        const d = await gh.getCommitDetails(c.sha);
        return { ...c, files: d.files };
      } catch (e) {
        return { ...c, files: [] };
      }
    })
  );
  return { commits: detailed };
}

function managedFile(site, path) {
  const parts = path.split("/");
  if (parts.some(p => !p || p.startsWith(".") || /[\\:]/.test(p))) return false;
  // V kořeni mohou ležet i nástroje pro vývoj. Kromě HTML obnovujeme jen vyjmenované soubory.
  if (parts.length === 1 && !/\.html?$/i.test(path) && !site.webFiles?.includes(path)) return false;
  const dirs = site.webDirs || ["", site.uploadDir || "assets", "css", "js", "images"];
  return dirs.some(d => d ? path.startsWith(d + "/") : parts.length === 1)
    && /\.(html?|css|js|mjs|png|jpe?g|avif|gif|webp|ico|pdf|woff2?|ttf|svg)$/i.test(path);
}

async function revertTo(site, sha, env) {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error("Neplatný SHA.");
  const gh = github(env, site);
  const head = await gh.head();
  const target = await gh.getGitCommit(sha);
  const [before, after] = await Promise.all([gh.tree(head.treeSha), gh.tree(target.treeSha)]);
  const index = tree => new Map(tree.map(f => [f.path, f]));
  const current = index(before), old = index(after);
  const entries = [];
  for (const path of new Set([...current.keys(), ...old.keys()])) {
    if (!managedFile(site, path)) continue;
    const a = current.get(path), b = old.get(path);
    if ([a, b].some(f => f && (f.type !== "blob" || f.mode !== "100644"))) continue;
    if (a?.sha !== b?.sha) entries.push({ path, type: "blob", mode: "100644", sha: b?.sha ?? null });
  }
  if (!entries.length) return { ok: true, already: true };
  const message = "Vrácení souborů webu k verzi " + target.shortSha;
  const commit = await gh.commitEntries(head, entries, message);
  return { ok: true, message, sha: commit.sha, commitUrl: commit.html_url };
}

// ---------- KV: rate limit, logy použití, návrhy změn ----------

const RATE_PER_MIN = 8;
const RATE_PER_DAY = 300;

async function rateGate(env, email) {
  const kv = env.ADMIN_KV;
  if (!kv) return { ok: true };
  const key = "rl:" + email;
  const now = Date.now();
  let state = null;
  try { state = await kv.get(key, "json"); } catch (e) { state = null; }
  state = state && typeof state === "object" ? state : {};
  const times = Array.isArray(state.times) ? state.times.filter((t) => now - t < 60000) : [];
  const day = new Date(now).toISOString().slice(0, 10);
  const dayCount = state.day === day ? Number(state.dayCount || 0) : 0;
  if (times.length >= RATE_PER_MIN) return { ok: false, reason: "min" };
  if (dayCount >= RATE_PER_DAY) return { ok: false, reason: "day" };
  times.push(now);
  try {
    await kv.put(key, JSON.stringify({ times, day, dayCount: dayCount + 1 }), { expirationTtl: 172800 });
  } catch (e) {}
  return { ok: true };
}

async function logUsage(env, entry) {
  const kv = env.ADMIN_KV;
  if (!kv) return;
  try {
    let list = await kv.get("usage:recent", "json");
    list = Array.isArray(list) ? list : [];
    list.unshift({ ...entry, ts: Date.now() });
    await kv.put("usage:recent", JSON.stringify(list.slice(0, 80)));
  } catch (e) {}
}

async function getUsage(env, sites, limit) {
  const kv = env.ADMIN_KV;
  if (!kv) return [];
  let list = null;
  try { list = await kv.get("usage:recent", "json"); } catch (e) { list = null; }
  list = Array.isArray(list) ? list : [];
  const ids = new Set(sites.map((s) => s.id));
  return list.filter((e) => ids.has(e.site)).slice(0, limit || 30);
}

function etaFor(usage, siteId) {
  const rows = (usage || []).filter((u) => u.site === siteId && u.action === "chat" && u.ok && u.ms > 0).slice(0, 12);
  if (!rows.length) return null;
  const avg = Math.round(rows.reduce((s, r) => s + r.ms, 0) / rows.length / 1000);
  return { avgSec: Math.max(3, avg), n: rows.length };
}

// ---------- Zdraví modelů (cron 1× denně + ruční kontrola) ----------

const HEALTH_KEY = "ai:health";

function isRetired(id) {
  return /(?:^|\/)gemini-3\.1-flash-lite-preview$/i.test(id);
}
function isChatGeminiModel(id) {
  if (isRetired(id)) return false;
  if (!/^gemini-[\d.]+/.test(id)) return false;
  if (/image|tts|audio|live|robotics|computer|omni|embedding|native|thinking|exp/i.test(id)) return false;
  return /-(flash|flash-lite|pro)(-|$)/.test(id);
}
function modelVersion(id) {
  const m = String(id).match(/^gemini-([\d.]+)/);
  return m ? parseFloat(m[1]) : 0;
}
async function listGeminiModels(env) {
  if (!env.GEMINI_API_KEY) return [];
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
      headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
      .map((m) => String(m.name || "").replace(/^models\//, ""));
  } catch (e) { return []; }
}
async function probeGemini(env, model) {
  const t0 = Date.now();
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Odpověz jen: ok" }] }], generationConfig: { maxOutputTokens: 8, temperature: 0 } }),
      signal: AbortSignal.timeout(20000),
    });
    const ms = Date.now() - t0;
    if (res.ok) return { status: "ok", ms };
    if (res.status === 429) return { status: "quota", ms };
    if (res.status >= 500) return { status: "busy", ms };
    return { status: "unavailable", ms };
  } catch (e) {
    return { status: "error", ms: Date.now() - t0 };
  }
}
async function probeWorkersAi(env, model) {
  if (!env.AI) return { status: "error", ms: 0 };
  const t0 = Date.now();
  try {
    const r = await env.AI.run(model, { messages: [{ role: "user", content: "Odpověz jen: ok" }], max_tokens: 8 });
    parseWorkersAi(r);
    return { status: "ok", ms: Date.now() - t0 };
  } catch (e) { return { status: "error", ms: Date.now() - t0 }; }
}
async function refreshModelHealth(env) {
  const listed = await listGeminiModels(env);
  const { gemini: preferred, workersAi: aiModels } = configuredModels(env);

  const auto = listed.filter(isChatGeminiModel).sort((a, b) => modelVersion(b) - modelVersion(a) || a.localeCompare(b));
  const models = [];
  for (const m of [...auto.slice(0, 4), ...preferred]) {
    if (isChatGeminiModel(m) && !models.includes(m)) models.push(m);
    if (models.length >= 7) break;
  }
  const gemini = await Promise.all(models.map(async (m) => ({ model: m, ...(await probeGemini(env, m)) })));


  const workersAi = await Promise.all(aiModels.map(async (m) => ({ model: m, ...(await probeWorkersAi(env, m)) })));
  const health = { checkedAt: Date.now(), gemini, workersAi };
  await env.ADMIN_KV.put(HEALTH_KEY, JSON.stringify(health), { expirationTtl: 7 * 86400 });
  return health;
}
async function getModelHealth(env) {
  try {
    const h = await env.ADMIN_KV.get(HEALTH_KEY, "json");
    return h && typeof h === "object" ? h : null;
  } catch (e) { return null; }
}
async function markModelDown(env, model, status, msDuration) {
  try {
    const kv = env.ADMIN_KV;
    if (!kv) return;
    const h = await getModelHealth(env);
    if (!h) return;
    const until = Date.now() + msDuration;
    let changed = false;
    for (const arr of [h.gemini || [], h.workersAi || []]) {
      for (const e of arr) {
        if (e.model === model) {
          if (e.status !== status || Math.abs((e.until || 0) - until) > 5000) { e.status = status; e.until = until; e.ms = 0; changed = true; }
        }
      }
    }
    if (changed) await kv.put(HEALTH_KEY, JSON.stringify(h), { expirationTtl: 7 * 86400 });
  } catch (e) {}
}

// ---------- Návrhy změn (potvrzení před uložením) ----------

async function summarizeChanges(draft, changes, counts) {
  const out = [];
  for (const { path, content } of changes) {
    const oldText = await draft.original(path);
    const count = counts.get(path);

    if (content === null) {
      const lines = oldText ? oldText.split("\n").length : 0;
      out.push({ path, status: "deleted", added: 0, removed: lines, preview: [] });
      continue;
    }
    if (oldText === null) {
      const lines = content.split("\n");
      out.push({ path, count, status: "new", added: lines.length, removed: 0, preview: lines.slice(0, 8).map((l) => "+ " + l.slice(0, 160)) });
      continue;
    }
    out.push({ path, count, status: "changed", ...simpleDiff(oldText, content) });
  }
  return out;
}

function simpleDiff(oldText, newText) {
  const a = String(oldText).split("\n");
  const b = String(newText).split("\n");
  if (a.length * b.length <= 250000) {
    const n = a.length, m = b.length;
    const w = m + 1;
    const dp = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0, j = 0, added = 0, removed = 0;
    const preview = [];
    while (i < n && j < m) {
      if (a[i] === b[j]) { i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
        removed++;
        if (preview.length < 10) preview.push("- " + a[i].slice(0, 160));
        i++;
      } else {
        added++;
        if (preview.length < 10) preview.push("+ " + b[j].slice(0, 160));
        j++;
      }
    }
    while (i < n) { removed++; if (preview.length < 10) preview.push("- " + a[i].slice(0, 160)); i++; }
    while (j < m) { added++; if (preview.length < 10) preview.push("+ " + b[j].slice(0, 160)); j++; }
    return { added, removed, preview };
  }
  const oldSet = new Set(a);
  const newSet = new Set(b);
  const addedLines = b.filter((l) => !oldSet.has(l));
  const removedLines = a.filter((l) => !newSet.has(l));
  return {
    added: addedLines.length,
    removed: removedLines.length,
    preview: removedLines.slice(0, 5).map((l) => "- " + l.slice(0, 160)).concat(addedLines.slice(0, 5).map((l) => "+ " + l.slice(0, 160))),
  };
}



// ---------- Náhled webu (stejná doména, soubory z repa) ----------

const MIME = {
  html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript",
  json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  webp: "image/webp", avif: "image/avif", gif: "image/gif", ico: "image/x-icon", woff2: "font/woff2",
  woff: "font/woff", ttf: "font/ttf", otf: "font/otf", pdf: "application/pdf", txt: "text/plain",
  md: "text/markdown", xml: "application/xml", webmanifest: "application/manifest+json", mp4: "video/mp4",
  webm: "video/webm", mp3: "audio/mpeg",
};

function contentTypeFor(name) {
  const ext = String(name.split(".").pop() || "").toLowerCase();
  return MIME[ext] || "application/octet-stream";
}

async function previewFile(site, path, env) {
  const clean = String(path || "").replace(/^\/+/, "").replace(/\\/g, "/");
  if (!clean || clean.includes("..") || clean.startsWith(".")) return new Response("Nenalezeno", { status: 404 });
  const gh = github(env, site);
  let res = null;
  try { res = await gh.rawFetch(clean); } catch (e) { res = null; }
  if (!res) return new Response("Soubor nenalezen", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const ct = contentTypeFor(clean);
  let body = await res.arrayBuffer();
  if (ct === "text/html" || ct === "text/css") {
    let text = new TextDecoder().decode(body);
    const prefix = "/api/preview/" + encodeURIComponent(site.id) + "/";
    text = text.replace(/(\b(?:href|src|poster|action)\s*=\s*["'])\/(?!\/)/g, "$1" + prefix);
    text = text.replace(/url\(\s*["']?\/(?!\/)/g, "url(" + prefix);
    body = new TextEncoder().encode(text);
  }
  const type = ct + (ct.startsWith("text/") || ct === "image/svg+xml" ? "; charset=utf-8" : "");
  return new Response(body, { headers: { "Content-Type": type, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

async function listPages(site, env) {
  const gh = github(env, site);
  const ref = await gh.head();
  const tree = await gh.tree(ref.treeSha);
  const pages = tree
    .filter((e) => e.type === "blob" && /\.html?$/i.test(e.path) && !e.path.startsWith(".") && !e.path.includes("node_modules/"))
    .map((e) => e.path)
    .sort();
  const i = pages.indexOf("index.html");
  if (i > 0) { pages.splice(i, 1); pages.unshift("index.html"); }
  return { pages };
}

// ---------- GitHub ----------

function github(env, site) {
  if (!env.GH_TOKEN || !site.repo) throw new Error("Chybí GH_TOKEN nebo repo.");
  const repo = site.repo;
  const branch = site.branch || "main";
  const api = `https://api.github.com/repos/${repo}`;
  const headers = {
    Authorization: "Bearer " + env.GH_TOKEN,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "vibe-admin",
  };

  async function call(url, init = {}) {
    const res = await fetch(url, { ...init, headers: { ...headers, ...(init.headers || {}) } });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw Object.assign(new Error("GitHub " + res.status + ": " + text.slice(0, 200)), { status: res.status });
    }
    return res;
  }

  async function makeCommit(treeSha, parentSha, message, publish = true) {
    const commitRes = await call(`${api}/git/commits`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, tree: treeSha, parents: [parentSha] }),
    });
    const newCommit = await commitRes.json();
    if (publish) await advance(newCommit.sha);
    return { sha: newCommit.sha, html_url: newCommit.html_url };
  }

  async function advance(sha) {
    await call(`${api}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sha, force: false }),
    });
  }

  return {
    async head() {
      const res = await call(`${api}/git/ref/heads/${encodeURIComponent(branch)}`);
      const refData = await res.json();
      const commitSha = refData.object.sha;
      const commitRes = await call(`${api}/git/commits/${commitSha}`);
      const commitData = await commitRes.json();
      return { branch, commitSha, treeSha: commitData.tree.sha };
    },
    async tree(treeSha) {
      const res = await call(`${api}/git/trees/${treeSha}?recursive=1`);
      const data = await res.json();
      if (data.truncated || !Array.isArray(data.tree)) throw new Error("Seznam souborů není úplný. Úprava byla zastavena.");
      return data.tree;
    },
    async readFile(path, refBranch) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const res = await call(`${api}/contents/${encoded}?ref=${encodeURIComponent(refBranch)}`, {
        headers: { Accept: "application/vnd.github.raw+json" },
      });
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("Soubor je příliš velký pro bezpečnou úpravu.");
      // Zachovat i případný úvodní BOM. Neplatné UTF-8 nesmíme potichu přepsat.
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    },
    async rawFetch(path, ref = branch) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const res = await fetch(`${api}/contents/${encoded}?ref=${encodeURIComponent(ref)}`, {
        headers: { ...headers, Accept: "application/vnd.github.raw+json" },
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("GitHub " + res.status);
      return res;
    },
    advance,
    async prepare(ref, changes, message) {
      const entries = changes.map(({ path, content }) => ({
        path, type: "blob", mode: "100644", ...(content === null ? { sha: null } : { content }),
      }));
      return (await this.commitEntries(ref, entries, message, false)).sha;
    },
    async commitEntries(ref, tree, message, publish = true) {
      const res = await call(api + "/git/trees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base_tree: ref.treeSha, tree }),
      });
      return makeCommit((await res.json()).sha, ref.commitSha, message, publish);
    },

    async listCommits(limit) {
      const res = await call(`${api}/commits?sha=${encodeURIComponent(branch)}&per_page=${limit}`);
      const data = await res.json();
      return (Array.isArray(data) ? data : []).map((c) => ({
        sha: c.sha,
        message: String(c.commit && c.commit.message ? c.commit.message : "").split("\n")[0],
        date: c.commit && c.commit.author ? c.commit.author.date : "",
        author: c.commit && c.commit.author ? c.commit.author.name : "",
      }));
    },
    async getCommitDetails(sha) {
      const res = await call(`${api}/commits/${sha}`);
      const d = await res.json();
      return { files: (d.files || []).map(f => f.filename), changes: d.files || [], more: res.headers.get("link")?.includes('rel="next"') };
    },
    async getGitCommit(sha) {
      const res = await call(`${api}/git/commits/${sha}`);
      const d = await res.json();
      return {
        sha: d.sha,
        shortSha: String(d.sha || sha).slice(0, 7),
        treeSha: d.tree && d.tree.sha,
        date: d.author && d.author.date ? d.author.date : "",
        message: d.message || "",
      };
    },


    async commitBinary(ref, entries, message) {
      const treeEntries = [];
      for (const e of entries) {
        const blobRes = await call(`${api}/git/blobs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: e.base64, encoding: "base64" }),
        });
        const blob = await blobRes.json();
        treeEntries.push({ path: e.path, mode: "100644", type: "blob", sha: blob.sha });
      }
      const treeRes = await call(`${api}/git/trees`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base_tree: ref.treeSha, tree: treeEntries }),
      });
      const newTree = await treeRes.json();
      return await makeCommit(newTree.sha, ref.commitSha, message);
    },
    async resolveSha(ref) {
      const res = await call(`${api}/commits/${encodeURIComponent(ref)}`);
      const d = await res.json();
      return d.sha || ref;
    },
    async listTags(limit) {
      const res = await call(`${api}/tags?per_page=${limit}`);
      const data = await res.json();
      const tags = Array.isArray(data) ? data : [];
      return await Promise.all(
        tags.map(async (t) => {
          let date = "";
          try {
            const cRes = await call(`${api}/commits/${t.commit.sha}`);
            const c = await cRes.json();
            date = c.commit && c.commit.author ? c.commit.author.date : "";
          } catch (e) {}
          return { name: t.name, sha: t.commit.sha, date };
        })
      );
    },
    async createTag(name, sha) {
      const res = await call(`${api}/git/refs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref: "refs/tags/" + name, sha }),
      });
      const d = await res.json();
      return { name: String(d.ref || "refs/tags/" + name).replace("refs/tags/", ""), sha: d.object && d.object.sha ? d.object.sha : sha };
    },
    async runForCommit(sha) {
      const query = new URLSearchParams({ head_sha: sha, branch, event: "push", per_page: "100" });
      const res = await call(api + "/actions/runs?" + query, { signal: AbortSignal.timeout(6000) });
      const data = await res.json();
      const names = site.workflow ? [site.workflow] : ["deploy-ftp.yml", "deploy-cf.yml"];
      const runs = (data.workflow_runs || []).filter(r => r.head_sha === sha && r.head_branch === branch &&
        r.event === "push" && names.some(name => r.path?.split("@")[0] === ".github/workflows/" + name));
      runs.sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt);
      return runs[0] || null;

    },
  };
}



function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
