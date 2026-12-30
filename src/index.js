// Vibe admin – multi-site Cloudflare Worker
// Jeden admin pro víc statických webů. Klient se přihlásí Googlem (Cloudflare Access),
// Worker podle e-mailu pozná, které weby smí spravovat, a vede chat s AI, která
// upravuje soubory v GitHub repu daného webu. Deploy pak řeší Action v repu.

import { SITES, USERS } from "./config.js";

const MAX_FILE_BYTES = 200_000;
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
        return json({ health });
      }

      if (url.pathname === "/api/models/refresh" && request.method === "POST") {
        const cur = await getModelHealth(env);
        if (cur && Date.now() - cur.checkedAt < 10 * 60 * 1000) return json({ health: cur, cached: true });
        const health = await refreshModelHealth(env);
        return json({ health });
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
        return json(await verifyDeploy(site, body.sha, env));
      }

      if (url.pathname === "/api/pages" && request.method === "GET") {
        const site = pickSite(user, url.searchParams.get("site"));
        if (!site) return json({ error: "Neznámý web" }, 403);
        return json(await listPages(site, env));
      }

      if (url.pathname === "/api/confirm" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        const site = body && pickSite(user, body.site);
        if (!site || !body || typeof body.id !== "string") return json({ error: "Neplatný požadavek" }, 400);
        return json(await confirmProposal(site, body.id, user.email, env));
      }

      if (url.pathname === "/api/reject" && request.method === "POST") {
        const body = await request.json().catch(() => null);
        const site = body && pickSite(user, body.site);
        if (!site || !body || typeof body.id !== "string") return json({ error: "Neplatný požadavek" }, 400);
        return json(await rejectProposal(site, body.id, user.email, env));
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
    description: "Přečte obsah souboru z repa.",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" } },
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
    description: "Uloží všechny dosud provedené změny jako jeden commit do GitHubu (a tím spustí nasazení na web). Zavolej, až jsou hotové VŠECHNY úpravy.",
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
- Pokud se změna týká více stránek (třeba patička, menu, telefon), najdi je přes list_files a uprav všechny.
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

async function chat(site, body, env, email, emit) {
  const say = typeof emit === "function" ? emit : () => {};
  say("Načítám soubory webu…");
  const gh = github(env, site);
  const ref = await gh.head();
  const tree = await gh.tree(ref.treeSha);
  const files = tree.filter((e) => e.type === "blob").map((e) => e.path);
  const textFiles = files.filter((p) => !/\.(png|jpe?g|gif|webp|avif|svg|ico|pdf|woff2?|ttf|mp4|webm|zip|mp3)$/i.test(p));
  const fileList = textFiles.slice(0, MAX_FILES_IN_CONTEXT).join("\n");

  const pending = new Map(); // path -> string (obsah) | null (smazat)
  const actions = [];
  const convo = [];
  const historyList = Array.isArray(body.history) ? body.history : [];
  for (const m of historyList.slice(-10)) {
    if ((m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim()) {
      convo.push({ role: m.role, text: m.text.slice(0, 4000) });
    }
  }
  convo.push({ role: "user", text: String(body.message).trim().slice(0, 4000) });

  const prefs = normalizePrefs(body.prefs);
  const system = buildSystemPrompt(site, fileList);
  let reply = "";
  let saveMessage = "";
  let lastModel = "";

  for (let step = 0; step < MAX_STEPS; step++) {
    say(step === 0 ? "Plánuji úpravu…" : "Přemýšlím, co dál…");
    const msg = await callModel(env, prefs, system, convo);
    if (msg.model) lastModel = msg.model;
    if (msg.text) reply = msg.text;
    if (!msg.toolCalls.length) break;

    convo.push({ role: "assistant", text: msg.text || "", toolCalls: msg.toolCalls });

    for (const tc of msg.toolCalls) {
      const { name, args = {} } = tc;
      let result;
      try {
        if (name === "list_files") {
          say("Procházím strukturu webu…");
          const prefix = String(args.pathPrefix || "");
          result = { files: files.filter((p) => p.startsWith(prefix)) };
        } else if (name === "read_file") {
          say("Čtu " + String(args.path || "soubor") + "…");
          const path = safePath(args.path);
          const textContent = await gh.readFile(path, ref.branch, MAX_FILE_BYTES);
          result = { path, content: textContent };
        } else if (name === "replace_text") {
          say("Upravuji " + String(args.path || "soubor") + "…");
          const path = safePath(args.path);
          let cur;
          if (pending.has(path)) {
            cur = pending.get(path);
            if (cur === null) throw new Error("Soubor je smazaný: " + path);
          } else {
            cur = await gh.readFile(path, ref.branch, MAX_FILE_BYTES);
          }
          const oldT = String(args.oldText ?? "");
          const newT = String(args.newText ?? "");
          if (!oldT) throw new Error("oldText nesmí být prázdný.");
          const first = cur.indexOf(oldT);
          if (first < 0) throw new Error("oldText se v souboru nenašel.");
          if (cur.indexOf(oldT, first + oldT.length) >= 0) throw new Error("oldText je v souboru vícekrát – zvol delší, jedinečný úsek.");
          pending.set(path, cur.slice(0, first) + newT + cur.slice(first + oldT.length));
          actions.push({ type: "write", path });
          result = { ok: true, path };
        } else if (name === "write_file") {
          say("Zapisuji " + String(args.path || "soubor") + "…");
          const path = safePath(args.path);
          const content = String(args.content ?? "");
          if (content.length > MAX_FILE_BYTES * 2) throw new Error("Soubor je příliš velký.");
          pending.set(path, content);
          actions.push({ type: "write", path });
          result = { ok: true, path };
        } else if (name === "delete_file") {
          say("Mažu " + String(args.path || "soubor") + "…");
          const path = safePath(args.path);
          if (!files.includes(path)) throw new Error("Soubor v repu neexistuje: " + path);
          pending.set(path, null);
          actions.push({ type: "delete", path });
          result = { ok: true, path };
        } else if (name === "save_changes") {
          say("Připravuji návrh změny…");
          if (pending.size === 0) {
            result = { ok: true, note: "Žádné změny k uložení." };
          } else {
            saveMessage = String(args.message || "").slice(0, 200);
            result = { ok: true, note: "Změny jsou připravené. Klient je musí potvrdit, teprve pak se uloží." };
          }
        } else {
          result = { error: "Neznámý nástroj " + name };
        }
      } catch (err) {
        result = { error: err && err.message ? err.message : String(err) };
      }
      convo.push({ role: "tool", id: tc.id, name, result });
    }
  }

  // Změny se necommitují rovnou – nejdřív si je klient potvrdí.
  let proposal = null;
  if (pending.size > 0) {
    const msgText = (saveMessage || reply || String(body.message).trim()).slice(0, 120) || "Úprava webu";
    const changes = [];
    for (const [path, content] of pending) changes.push({ path, content });
    const view = await summarizeChanges(gh, ref, pending);
    const id = crypto.randomUUID();
    await env.ADMIN_KV.put("proposal:" + id, JSON.stringify({ id, site: site.id, email, message: msgText, changes }), { expirationTtl: 3600 });
    proposal = { id, message: msgText, files: view };
  }

  if (!reply) {
    reply = proposal ? "Připravil jsem změnu – potvrď ji prosím tlačítkem níže." : "Nerozuměl jsem zadání, zkus to prosím napsat jinak.";
  }

  return { reply, actions, model: lastModel, committed: false, commitUrl: null, commitSha: null, proposal };
}

function safePath(p) {
  const path = String(p || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!path || path.includes("..") || path.startsWith(".")) throw new Error("Neplatná cesta souboru: " + p);
  return path;
}

// ---------- AI provede (vlastní klíč → Gemini → Workers AI) ----------

async function modelChain(env, prefs) {
  const chain = [];
  const seen = new Set();
  function add(kind, model, extra = {}) {
    const key = kind + "|" + model + "|" + (extra.apiKey ? "c" : "");
    if (seen.has(key)) return;
    seen.add(key);
    chain.push({ kind, model, ...extra });
  }
  if (prefs.apiKey && prefs.provider) {
    if (prefs.provider === "gemini") add("gemini", prefs.customModel || env.GEMINI_MODEL || "gemini-3.5-flash-lite", { apiKey: prefs.apiKey });
    else if (OPENAI_PROVIDERS[prefs.provider]) add("openai", prefs.customModel || OPENAI_PROVIDERS[prefs.provider].defaultModel, { baseUrl: OPENAI_PROVIDERS[prefs.provider].baseUrl, apiKey: prefs.apiKey });
  } else if (prefs.model) {
    if (prefs.model.startsWith("@cf/")) add("workers-ai", prefs.model);
    else add("gemini", prefs.model);
  }
  // Zdravé Gemini modely podle poslední kontroly (lepší modely první).
  const health = await getModelHealth(env);
  const now = Date.now();
  const healthy = (e) => e && (e.status === "ok" || (e.until && e.until <= now));
  if (health && Array.isArray(health.gemini)) {
    const ok = health.gemini.filter((e) => healthy(e) && isChatGeminiModel(e.model));
    const rank = (m) => (m.includes("lite") ? 0 : 1000) + modelVersion(m);
    ok.sort((a, b) => rank(b.model) - rank(a.model));
    for (const e of ok) add("gemini", e.model);
  }
  const geminiModels = [env.GEMINI_MODEL || "gemini-3.5-flash-lite"]
    .concat((env.GEMINI_FALLBACK || "").split(","))
    .map((m) => m.trim())
    .filter(Boolean);
  for (const m of geminiModels) add("gemini", m);
  if (env.AI) {
    const configured = [env.WORKERS_AI_MODEL || "@cf/openai/gpt-oss-20b"]
      .concat((env.WORKERS_AI_FALLBACK || "@cf/google/gemma-4-26b-a4b-it,@cf/meta/llama-3.3-70b-instruct-fp8-fast").split(","))
      .map((m) => m.trim())
      .filter(Boolean);
    for (const m of configured) add("workers-ai", m);
    if (health && Array.isArray(health.workersAi)) {
      for (const e of health.workersAi) if (healthy(e)) add("workers-ai", e.model);
    }
  }
  return chain;
}

async function callModel(env, prefs, system, convo) {
  let lastErr = "";
  for (const p of await modelChain(env, prefs)) {
    try {
      if (p.kind === "gemini") { const r = await geminiCall(env, p.model, system, convo, p.apiKey); r.model = p.model; return r; }
      if (p.kind === "openai") { const r = await openAiCall(p.baseUrl, p.apiKey, p.model, system, convo); r.model = p.model; return r; }
      { const r = await workersAiCall(env, p.model, system, convo); r.model = p.model; return r; }
    } catch (e) {
      const emsg = e && e.message ? e.message : String(e);
      lastErr = p.model + ": " + emsg;
      if (p.kind === "gemini") {
        const code = (emsg.match(/^(\d{3})/) || [])[1];
        if (code === "429") {
          const perDay = /per day/i.test(emsg);
          await markModelDown(env, p.model, "quota", perDay ? 6 * 3600 * 1000 : 90 * 1000);
        } else if (code && Number(code) >= 500) {
          await markModelDown(env, p.model, "busy", 15 * 60 * 1000);
        } else if (code === "404" || code === "403") {
          await markModelDown(env, p.model, "unavailable", 24 * 3600 * 1000);
        }
      } else if (p.kind === "workers-ai") {
        await markModelDown(env, p.model, "error", 15 * 60 * 1000);
      }
    }
  }
  console.error("AI error: " + lastErr);
  throw new Error("AI je teď vytížená nebo vyčerpala dnešní limit. Zkus to prosím za chvíli.");
}

// Neutrální konverzace (convo) → formát Gemini contents
function toGeminiContents(convo) {
  const out = [];
  for (const m of convo) {
    if (m.role === "user") {
      out.push({ role: "user", parts: [{ text: m.text }] });
    } else if (m.role === "assistant") {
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
      if (!parts) throw new Error("AI nevrátila odpověď.");
      const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
      const toolCalls = parts.filter((p) => p.functionCall).map((p) => ({
        id: "g-" + crypto.randomUUID(),
        name: p.functionCall.name,
        args: p.functionCall.args || {},
      }));
      return { text, toolCalls };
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
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!msg) throw new Error("AI nevrátila odpověď.");
  const toolCalls = (msg.tool_calls || []).map((tc) => {
    let args = {};
    const raw = tc.function && tc.function.arguments;
    if (typeof raw === "string") {
      try { args = JSON.parse(raw); } catch (e) { args = {}; }
    } else if (raw && typeof raw === "object") {
      args = raw;
    }
    return { id: tc.id || "o-" + crypto.randomUUID(), name: tc.function && tc.function.name, args };
  });
  return { text: typeof msg.content === "string" ? msg.content.trim() : "", toolCalls };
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
    throw new Error(String(err).slice(0, 200));
  }
  return parseOpenAiMessage(data);
}

async function workersAiCall(env, model, system, convo) {
  const res = await env.AI.run(model, {
    messages: toOpenAiMessages(system, convo),
    tools: openAiTools(),
    max_tokens: 8192,
  });
  return parseOpenAiMessage(res);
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

async function verifyDeploy(site, sha, env) {
  const gh = github(env, site);
  try { sha = await gh.resolveSha(sha); } catch (e) {}
  const deadline = Date.now() + 75000;
  let run = null;
  while (Date.now() < deadline) {
    try { run = await gh.runForCommit(sha); } catch (e) { run = null; }
    if (run && run.status === "completed") break;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  const deployed = !!(run && run.status === "completed" && run.conclusion === "success");
  let liveStatus = 0;
  let liveError = "";
  const missing = [];
  try {
    const u = new URL(site.url);
    u.searchParams.set("_kontrola", String(Date.now()));
    const res = await fetch(u.toString(), { redirect: "follow", signal: AbortSignal.timeout(20000) });
    liveStatus = res.status;
    const html = await res.text();
    for (const t of site.checkTexts || []) {
      if (!html.includes(t)) missing.push(t);
    }
  } catch (e) {
    liveError = e && e.message ? e.message : String(e);
  }
  const ok = deployed && liveStatus >= 200 && liveStatus < 300 && missing.length === 0;
  return {
    ok,
    deployed,
    runStatus: run ? run.status : null,
    runConclusion: run ? run.conclusion : null,
    liveStatus,
    missing,
    liveError,
  };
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

async function revertTo(site, sha, env) {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error("Neplatný SHA.");
  const gh = github(env, site);
  const head = await gh.head();
  const target = await gh.getGitCommit(sha);
  if (target.treeSha === head.treeSha) return { ok: true, already: true };
  const when = (target.date || "").slice(0, 10);
  const message = ("Vrácení webu do stavu " + when + " (" + target.shortSha + ")").slice(0, 200);
  const commit = await gh.commitTree(head, target.treeSha, message);
  return { ok: true, commitUrl: commit.html_url, message, sha: commit.sha };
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

function isChatGeminiModel(id) {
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
    if (r && r.choices) return { status: "ok", ms: Date.now() - t0 };
    return { status: "error", ms: Date.now() - t0 };
  } catch (e) { return { status: "error", ms: Date.now() - t0 }; }
}
async function refreshModelHealth(env) {
  const listed = await listGeminiModels(env);
  const preferred = [env.GEMINI_MODEL || "gemini-3.5-flash-lite"]
    .concat((env.GEMINI_FALLBACK || "").split(","))
    .map((m) => m.trim()).filter(Boolean);
  const auto = listed.filter(isChatGeminiModel).sort((a, b) => modelVersion(b) - modelVersion(a) || a.localeCompare(b));
  const models = [];
  for (const m of [...auto.slice(0, 4), ...preferred]) {
    if (isChatGeminiModel(m) && !models.includes(m)) models.push(m);
    if (models.length >= 7) break;
  }
  const gemini = await Promise.all(models.map(async (m) => ({ model: m, ...(await probeGemini(env, m)) })));
  const aiModels = [...new Set([env.WORKERS_AI_MODEL || "@cf/openai/gpt-oss-20b"].concat((env.WORKERS_AI_FALLBACK || "@cf/google/gemma-4-26b-a4b-it,@cf/meta/llama-3.3-70b-instruct-fp8-fast").split(",")).map((s) => s.trim()).filter(Boolean))];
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

async function summarizeChanges(gh, ref, pending) {
  const out = [];
  for (const [path, content] of pending) {
    let oldText = null;
    try { oldText = await gh.readFile(path, ref.branch, MAX_FILE_BYTES); } catch (e) { oldText = null; }
    if (content === null) {
      const lines = oldText ? oldText.split("\n").length : 0;
      out.push({ path, status: "deleted", added: 0, removed: lines, preview: [] });
      continue;
    }
    if (oldText === null) {
      const lines = content.split("\n");
      out.push({ path, status: "new", added: lines.length, removed: 0, preview: lines.slice(0, 8).map((l) => "+ " + l.slice(0, 160)) });
      continue;
    }
    out.push({ path, status: "changed", ...simpleDiff(oldText, content) });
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

async function confirmProposal(site, id, email, env) {
  const key = "proposal:" + id;
  const p = await env.ADMIN_KV.get(key, "json");
  if (!p || p.site !== site.id || p.email !== email) throw new Error("Návrh změny už není k dispozici (vypršel nebo byl vyřízen).");
  const gh = github(env, site);
  const ref = await gh.head();
  const pending = new Map();
  for (const c of p.changes || []) pending.set(c.path, c.content === undefined ? null : c.content);
  const commit = await gh.commit(ref, pending, p.message || "Úprava webu");
  await env.ADMIN_KV.delete(key);
  return { ok: true, committed: true, commitUrl: commit.html_url, commitSha: commit.sha, message: p.message || "Úprava webu" };
}

async function rejectProposal(site, id, email, env) {
  const key = "proposal:" + id;
  try {
    const p = await env.ADMIN_KV.get(key, "json");
    if (p && p.site === site.id && p.email === email) await env.ADMIN_KV.delete(key);
  } catch (e) {}
  return { ok: true };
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
      throw new Error("GitHub " + res.status + ": " + text.slice(0, 200));
    }
    return res;
  }

  async function makeCommit(treeSha, parentSha, message) {
    const commitRes = await call(`${api}/git/commits`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, tree: treeSha, parents: [parentSha] }),
    });
    const newCommit = await commitRes.json();
    await call(`${api}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sha: newCommit.sha }),
    });
    return { sha: newCommit.sha, html_url: newCommit.html_url };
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
      return data.tree || [];
    },
    async readFile(path, refBranch, maxBytes) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const res = await call(`${api}/contents/${encoded}?ref=${encodeURIComponent(refBranch)}`, {
        headers: { Accept: "application/vnd.github.raw+json" },
      });
      const text = await res.text();
      return text.slice(0, maxBytes);
    },
    async rawFetch(path) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const res = await fetch(`${api}/contents/${encoded}?ref=${encodeURIComponent(branch)}`, {
        headers: { ...headers, Accept: "application/vnd.github.raw+json" },
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("GitHub " + res.status);
      return res;
    },
    async commit(ref, pending, message) {
      const treeEntries = [];
      for (const [path, content] of pending) {
        if (content === null) {
          treeEntries.push({ path, mode: "100644", type: "blob", sha: null });
        } else {
          const blobRes = await call(`${api}/git/blobs`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: toBase64(content), encoding: "base64" }),
          });
          const blob = await blobRes.json();
          treeEntries.push({ path, mode: "100644", type: "blob", sha: blob.sha });
        }
      }
      const treeRes = await call(`${api}/git/trees`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base_tree: ref.treeSha, tree: treeEntries }),
      });
      const newTree = await treeRes.json();
      return await makeCommit(newTree.sha, ref.commitSha, message);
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
      return { files: (d.files || []).map((f) => f.filename) };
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
    async commitTree(head, treeSha, message) {
      return await makeCommit(treeSha, head.commitSha, message);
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
      const res = await call(`${api}/actions/runs?head_sha=${sha}&per_page=1`);
      const d = await res.json();
      const runs = d.workflow_runs || [];
      if (!runs.length) return null;
      return { status: runs[0].status, conclusion: runs[0].conclusion, htmlUrl: runs[0].html_url };
    },
  };
}

function toBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
