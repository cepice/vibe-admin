import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import worker from "../src/index.js";
import { SITES, USERS } from "../src/config.js";

const page = "kontakt.html";
const base = "a".repeat(40), next = "b".repeat(40), past = "c".repeat(40);
const call = (name, args) => ({ id: crypto.randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) } });
const tools = (...calls) => ({ choices: [{ message: { role: "assistant", tool_calls: calls } }] });
const text = (content) => ({ choices: [{ message: { role: "assistant", content } }] });
const replace = (oldText = "Praha", newText = "Brno", path = page) => call("replace_text", { path, oldText, newText });
const save = call("save_changes", { message: "Úprava kontaktu" });
const write = (content, path = page) => call("write_file", { path, content });
const read = (args = {}) => call("read_file", { path: page, ...args });
const remove = call("delete_file", { path: page });
const models = ["@cf/openai/gpt-oss-20b", "@cf/google/gemma-4-26b-a4b-it", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"];

// Zkoušíme skutečný vstup Workeru. Databáze, větve, odpovědi AI i živý web jsou pouze v paměti.
function setup(t, files = { [page]: "Praha" }) {
  const db = new DatabaseSync(":memory:");
  const migration = "migrations/0001_proposal_slots.sql";
  if (existsSync(migration)) db.exec(readFileSync(migration, "utf8"));
  const kv = new Map(), log = [], ai = [], queue = [], google = [], requests = [];
  const user = Object.keys(USERS)[0];
  const site = SITES.demo;
  const state = {
    files, past: {}, head: base, live: {}, runs: [], actionsStatus: 200, commits: 0,
    tree: [], blobs: {}, ai, google, requests, log, kv, changes: [{ filename: page, status: "modified" }],
  };
  const env = {
    DEV_MODE: "1", GH_TOKEN: "mock", WORKERS_AI_MODEL: models[0], WORKERS_AI_FALLBACK: models.slice(1).join(","),
    GEMINI_MODEL: "gemini-3.5-flash-lite", GEMINI_FALLBACK: "gemini-3.6-flash",
    ADMIN_DB: { prepare: (sql) => ({ bind: (...args) => ({
      first: async () => db.prepare(sql).get(...args) ?? null,
      run: async () => ({ meta: { changes: db.prepare(sql).run(...args).changes } }),
    }) }) },
    ADMIN_KV: {
      get: async key => kv.get(key) ?? null,
      put: async (key, value) => kv.set(key, JSON.parse(value)),
      delete: async key => { if (state.deleteFails) throw Error("KV"); kv.delete(key); },
    },
    AI: { async run(model, payload) {
      ai.push({ model, ...structuredClone(payload) });
      const response = queue.shift() ?? text("Hotovo.");
      if (response instanceof Error) throw response;
      return response;
    } },
  };
  state.env = env;
  t.after(() => db.close());
  for (const name of ["error", "warn"]) t.mock.method(console, name, (...args) => log.push(JSON.stringify(args)));
  const json = (v, status = 200) => Response.json(v, { status });
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : {};
    const path = decodeURIComponent(url.pathname.split("/" + site.repo + "/").at(-1));
    requests.push({ path, url, body });
    if (url.hostname === "generativelanguage.googleapis.com") {
      const parts = google.shift();
      return parts ? json({ candidates: [{ content: { role: "model", parts } }] }) : json({ error: { message: "osobní údaj" } }, 400);
    }
    if (url.origin === new URL(site.url).origin) {
      return new Response(state.live[url.pathname] ?? "", { status: Object.hasOwn(state.live, url.pathname) ? 200 : 404 });
    }
    if (path.startsWith("git/ref/")) return json({ object: { sha: state.head } });
    if (path.startsWith("git/commits/")) {
      const sha = path.split("/").pop();
      return json({ sha, tree: { sha: "tree-" + sha } });
    }
    if (path.startsWith("git/trees/")) {
      const source = path.endsWith(past) ? state.past : files;
      return json({ truncated: !!state.truncated, tree: Object.entries(source).map(([path, value], i) => ({
        path, type: "blob", mode: "100644", sha: state.blobs[path] || (source === state.past ? past : String(i+1).padStart(40, "0")),
        size: Buffer.byteLength(value),
      })) });
    }
    if (path.startsWith("contents/")) {
      const p = path.slice(9);
      return state.readFails || !Object.hasOwn(files,p) ? json({}, 503) : new Response(files[p]);
    }
    if (path === "git/blobs") {
      state.written = Buffer.from(body.content, "base64");
      return json({ sha: "blob" });
    }
    if (path === "git/trees") {
      state.tree = body.tree;
      if (body.tree[0]?.content != null) state.written = Buffer.from(body.tree[0].content);
      return json({ sha: "updated" });
    }
    if (path === "git/commits") return json({ sha: next, html_url: "https://example.invalid/commit" });
    if (path.startsWith("git/refs/")) {
      if (state.race) return json({}, 422);
      state.head = next;
      state.commits++;
      return json({});
    }
    if (path.startsWith("commits/")) return json({ sha: state.head, files: state.changes });
    if (path.startsWith("actions/")) return json({ workflow_runs: state.runs }, state.actionsStatus);
    throw Error("Neočekávaná cesta " + path);
  });
  async function api(route, args, identity = user) {
    const response = await worker.fetch(new Request("http://localhost/api/" + route, {
      method: args ? "POST" : "GET",
      headers: { "X-Dev-Email": identity, "Content-Type": "application/json" },
      body: args && JSON.stringify({ site: "demo", ...args }),
    }), env, {});
    const result = JSON.parse((await response.text()).trim().split("\n").pop());
    return { status: response.status, ...result };
  }
  state.api = api;
  state.chat = (...answers) => { queue.push(...answers); return api("chat", { message: "Změň město" }); };
  state.propose = async (...calls) => (await state.chat(tools(...calls, save), text("Hotovo."))).proposal;
  state.confirm = (p) => api("confirm", { id: p.id });
  return state;
}

test("1.1 náhrada začátku 300 kB zachová zbytek včetně BOM, CRLF a diakritiky", async t => {
  const prefix = "\uFEFFPraha\r\nŽluťoučký 🏡\r\n";
  const original = prefix + "x".repeat(300000 - Buffer.byteLength(prefix));
  const s = setup(t, { [page]: original });
  const p = await s.propose(replace());
  assert.ok((await s.confirm(p)).committed);
  assert.equal(s.written.length, 299999);
  assert.ok(s.written.equals(Buffer.from(original.replace("Praha", "Brno"))));
  assert.ok(s.requests.filter(r => r.path.startsWith("contents/")).every(r => r.url.searchParams.get("ref") === base));
});

test("1.1 výřez je jen pro AI, náhrada kontroluje i konec", async t => {
  const s = setup(t, { [page]: "Praha\n" + "x".repeat(220000) + "\nPraha" });
  const result = await s.chat(tools(read({ startLine: 3, endLine: 3 })), tools(replace(), save), text("Upraveno"));
  const part = s.ai[1].messages.at(-1);
  assert.equal(JSON.parse(part.content).content.length, 5);
  assert.equal(result.proposal, null);
  assert.match(result.reply, /vícekrát/);
});

test("1.1 celý přepis z výřezu ani příliš velká náhrada neprojde", async t => {
  const s = setup(t, { [page]: "Praha" + "x".repeat(600000) });
  const r = await s.chat(tools(write("Brno"), replace(), save), text("Změněno"));
  assert.equal(r.proposal?.id, undefined);
  assert.match(r.reply, /velký|velikost/);
});

test("1.1 chyba čtení není nový soubor", async t => {
  const s = setup(t);
  s.readFails = true;
  const r = await s.chat(tools(write("Brno"), save), text("Uloženo"));
  assert.ok(!r.proposal);
  assert.match(r.reply || r.error, /načíst|přečíst/);
});

for (const kind of ["změna", "smazání", "vytvoření"]) {
  test("1.2 konflikt při potvrzení – " + kind, async t => {
    const s = setup(t, kind === "vytvoření" ? {} : { [page]: "Praha" });
    const p = await s.propose(kind === "smazání" ? remove : write("Brno"));
    s.head = past;
    s.files[page] = "Cizí změna";
    s.blobs[page] = past;
    const r = await s.confirm(p);
    assert.equal(s.commits, 0);
    assert.match(r.error, /změnil|změněn/);
  });
}

test("1.2 jedna aktivní verze, upřesnění čte rozpracovaný obsah", async t => {
  const s = setup(t);
  const a = await s.propose(replace());
  const b = await s.propose(read(), replace("Brno", "Most"));
  assert.match(s.ai.at(-1).messages.find(m => m.role === "tool").content, /Brno/);
  assert.notEqual(a.id, b.id);
  assert.ok((await s.confirm(a)).error);
  assert.equal((await s.api("proposal?site=demo")).proposal.id, b.id);
  assert.ok((await s.confirm(b)).committed);
  assert.equal(s.written.toString(), "Most");
});

test("1.2 souběžné návrhy nemohou oba získat aktivní verzi", async t => {
  const s = setup(t);
  const results = await Promise.all([s.chat(tools(replace(), save)), s.chat(tools(replace(), save))]);
  assert.equal(results.filter(r => r.proposal).length, 1);
});

test("1.2 výsledek po úspěšném commitu přežije chybu úklidu i opakované potvrzení", async t => {
  const s = setup(t);
  const p = await s.propose(replace());
  s.deleteFails = true;
  assert.equal((await s.confirm(p)).commitSha, next);
  assert.equal((await s.confirm(p)).commitSha, next);
  assert.equal(s.commits, 1);
});

test("1.2 zamítnutí staré verze nehlásí úspěch", async t => {
  const s = setup(t);
  const p = await s.propose(replace());
  await s.propose(write("Most"));
  assert.ok((await s.api("reject", { id: p.id })).error);
});

test("1.2 posun větve při zápisu nepoužije vynucený přepis", async t => {
  const s = setup(t);
  const p = await s.propose(replace());
  s.race = true;
  assert.match((await s.confirm(p)).error, /změnil|změněn/);
  assert.equal(s.commits, 0);
});

test("1.2 návrat zachová workflow, konfiguraci a nespravované složky", async t => {
  const s = setup(t, { [page]: "dnes", "nova.html": "nová", ".github/workflows/test.yml": "test", "src/index.js": "kód", "wrangler.jsonc": "{}" });
  s.past = { [page]: "včera", "stara.html": "stará", ".github/workflows/test.yml": "dřív", "src/index.js": "v1", "docs/manual.html": "návod" };
  const r = await s.api("revert", { sha: past });
  assert.equal(r.ok, true);
  assert.deepEqual(s.tree.map(f => f.path).sort(), [page, "nova.html", "stara.html"]);
  assert.equal(s.tree.find(f => f.path === "nova.html").sha, null);
});

test("1.3 po 14 krocích nelze návrh potvrdit", async t => {
  const s = setup(t);
  const r = await s.chat(tools(replace()), ...Array.from({ length: 13 }, () => tools(read())));
  assert.ok(r.proposal.incomplete);
  assert.match(r.reply, /kontakt.html/);
  assert.ok((await s.confirm(r.proposal)).error);
  assert.equal(s.commits, 0);
});

test("1.3 hromadná náhrada spočítá patičky a vynechá jiné cesty", async t => {
  const s = setup(t, { [page]: "Praha", "index.html": "Praha a Praha", "docs/manual.html": "Praha" });
  const p = await s.propose(call("replace_many", { oldText: "Praha", newText: "Brno" }));
  assert.deepEqual(p.files.map(f => [f.path, f.count]).sort(), [["index.html", 2], [page, 1]]);
});

test("1.3 chyba druhého nástroje neumožní potvrdit jen část", async t => {
  const s = setup(t);
  const p = await s.propose(replace(), replace("není", "nové"));
  assert.ok((await s.confirm(p)).error);
  assert.equal(s.commits, 0);
});

test("1.4 Gemini dostane původní části včetně podpisu a jejich pořadí", async t => {
  const s = setup(t);
  s.env.GEMINI_API_KEY = "mock";
  const parts = [{ thought: true, text: "…"}, { functionCall: { name: "read_file", args: { path: page } }, thoughtSignature: "synteticky-podpis" }];
  s.google.push(parts, [{ text: "Praha" }]);
  await s.chat();
  const calls = s.requests.filter(r => r.body.contents);
  assert.deepEqual(calls[1].body.contents.at(-2).parts, parts);
});

test("1.4 přepnutí zahájí nové kolo, zahodí mezivýsledky a zaloguje jen bezpečný důvod", async t => {
  const s = setup(t);
  s.env.GEMINI_API_KEY = "mock";
  s.google.push([{functionCall: { name:"write_file", args:{ path: page, content:"omyl" } }, thoughtSignature:"test"}]);
  const r = await s.chat(text("Návrh nebyl vytvořen."));
  assert.ok(!r.proposal);
  assert.equal(s.ai[0].messages.length, 2);
  assert.match(s.log.join(), /400/);
  assert.doesNotMatch(s.log.join(), /osobní údaj/);
});

// Syntetické vzorky podle veřejných schémat. Žádné skutečné konverzace.
const native = { response: "", tool_calls: [{ name:"read_file", arguments:{ path:page } }] };
test("1.5 Llama přijme nativní nástroj i text bez změny modelu", async t => {
  const s = setup(t);
  s.env.WORKERS_AI_MODEL = models[2];
  s.env.WORKERS_AI_FALLBACK = models[1];
  const r = await s.chat(native, { response:"Praha" });
  assert.match(r.reply, /Praha/);
  assert.deepEqual(s.ai.map(a => a.model), [models[2], models[2]]);
  assert.ok(s.ai[1].messages.some(m => m.role === "tool" && m.content.includes("Praha")));
});

test("1.5 kontrola dostupnosti validuje skutečnou zprávu ve všech třech formátech", async t => {
  const s = setup(t);
  s.env.AI.run = async model => model === models[2] ? { response:"ok" } : model === models[0] ? text("ok") : { choices:[] };
  const { health } = await s.api("models/refresh", {});
  assert.deepEqual(health.workersAi.map(m => m.status), ["ok","error","ok"]);
});

test("1.5 neplatné argumenty AI nesmí vytvořit prázdnou náhradu", async t => {
  const s = setup(t);
  const r = await s.chat(tools(call("write_file", { path:page }), save), text("Hotovo"));
  assert.ok(!r.proposal);
});

function deployment(t) {
  const s = setup(t, { [page]: "Nový text" });
  s.live["/"] = SITES.demo.checkTexts.join(" ");
  s.live["/" + page] = "Starý text";
  const run = { head_sha:base, head_branch:"main", status:"completed", conclusion:"success", event:"push" };
  s.runs = [{ ...run, path:".github/workflows/test.yml" }, { ...run, path:".github/workflows/deploy-ftp.yml@main" }];
  s.verify = () => s.api("verify", { sha:base });
  // Původní verze čeká v cyklu 75 s. V testu posuneme čas místo čekání.
  let now = Date.now();
  t.mock.method(Date, "now", () => now += 1000);
  t.mock.method(globalThis, "setTimeout", fn => { now += 3000; queueMicrotask(fn); });
  return s;
}

test("1.6 oprávnění Actions read – při 403 žádný další pokus", async t => {
  const s = deployment(t);
  s.actionsStatus = 403;
  const r = await s.verify();
  assert.equal(s.requests.filter(r => r.path.startsWith("actions/")).length, 1);
  assert.equal(r.status, 403);
  assert.match(r.error, /Actions.*read/i);
});

test("1.6 úspěšné testy ani stará verze stránky nepotvrzují nasazení", async t => {
  const s = deployment(t);
  s.runs[1].status = "in_progress";
  assert.equal((await s.verify()).pending, true);
  s.runs[1].status = "completed";
  assert.equal((await s.verify()).ok, false);
  s.live["/" + page] = s.files[page];
  assert.equal((await s.verify()).ok, true);
});

test("1.6 chybějící běh vrátí čekání po jednom dotazu", async t => {
  const s = deployment(t);
  s.runs = [];
  const r = await s.verify();
  assert.equal(s.requests.filter(r => r.path.startsWith("actions/")).length, 1);
  assert.ok(r.pending);
});

test("1.7 katalog serveru i ruční volba vynechají zrušený model", async t => {
  const s = setup(t);
  const obsolete = "gemini-3.1-" + "flash-lite-preview";
  s.env.GEMINI_FALLBACK = obsolete;
  s.env.GEMINI_API_KEY = "mock";
  const { models: catalog } = await s.api("models");
  assert.ok(catalog.includes(models[0]) && !catalog.includes(obsolete));
  await s.api("chat", { message:"Ahoj", prefs:{ model:obsolete } });
  assert.ok(!s.requests.some(r => r.path.includes(obsolete)));
  for (const path of ["public/index.html","public/app.js","wrangler.jsonc"]) assert.ok(!readFileSync(path,"utf8").includes(obsolete));
});

test("1.7 pauza po chybě platí i pro nastavený model", async t => {
  const s = setup(t);
  s.kv.set("ai:health", { workersAi:[{ model:models[0], status:"error", until:Date.now()+60000 }] });
  await s.chat(text("Dotaz"));
  assert.equal(s.ai[0].model, models[1]);
});

test("1.7 server opraví nepravdivé hlášení i při shodném obsahu", async t => {
  const s = setup(t);
  for (const messages of [[text("Telefon jsem upravil.")], [tools(write("Praha"),save), text("Uloženo.")]]) {
    const r = await s.chat(...messages);
    assert.ok(!r.proposal);
    assert.match(r.reply, /žádn.*změn|nic.*nezměn/i);
  }
});
