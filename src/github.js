import { PublicError } from "./auth.js";
import { managedFile, textFile, checkUpload } from "./policy.js";
import { proposalStore } from "./proposals.js";
import { MAX_CHANGES, MAX_FILE_BYTES } from "./limits.js";
import { json } from "./http.js";

const HISTORY_LIMIT = 12;

// ---------- Nahrávání souborů (obrázky, PDF…) ----------

export async function uploadFile(site, body, env, email) {
  const {data}=body;
  const allocate=attachment(site,body);
  const store = proposalStore(env, site, email);
  const previous = await store.active();
  const gh = github(env, site);
  const ref = await gh.head();
  if (previous && (previous.publishing || previous.base !== ref.commitSha || previous.restore)) {
    throw new PublicError("Nejprve vyřešte předchozí návrh.");
  }
  const tree = await gh.tree(ref.treeSha);
  const path=allocate([...tree,...(previous?.changes||[])]);
  const id = crypto.randomUUID();
  const changes = [...(previous?.changes || []), {path, base64:data, blob:null}];
  const files = [...(previous?.view.files || []), {path, binary:true, status:"new"}];
  const view = { id, files, message: previous?.view.message || "Nahrání souboru: " + path,
    incomplete: !!previous?.view.incomplete, remaining: previous?.view.remaining || [] };
  await store.save(previous, { id, base:ref.commitSha, repo:site.repo, branch:ref.branch, changes, view });
  return { ok:true, path, proposal:view };
}

// ---------- Zálohy (git tagy) a kontrola po nasazení ----------

export async function createBackup(site, label, env) {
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
  const base = "zaloha-" + stamp + (slug ? "-" + slug : "");
  // Vytvoření reference na GitHubu je podmíněné. Předběžný seznam by
  // nezabránil kolizi s paralelní zálohou ani s další stránkou tagů.
  for (let attempt=0; attempt<3; attempt++) {
    const name = attempt ? base + "-" + crypto.randomUUID().slice(0,8) : base;
    try {
      const tag = await gh.createTag(name, head.commitSha);
      return { ok:true, tag:{ name:tag.name, sha:head.commitSha, date:now.toISOString() } };
    } catch (err) {
      if (![409,422].includes(err.status) || attempt === 2) throw err;
    }
  }
}

// Jeden dotaz na Actions, bez čekací smyčky. Obsah ověřujeme po malých dávkách.
export async function verifyDeploy(site, sha, offset, env) {
  const gh = github(env, site);
  let run;
  try {
    if (sha.length !== 40) sha = await gh.resolveSha(sha);
    run = await gh.runForCommit(sha);
  } catch (error) {
    if (error.status === 403) {
      throw new PublicError("GitHub odmítl přístup. Správce musí ověřit oprávnění Actions: read a dostupnou kvótu.", 403);
    }
    throw new PublicError("Stav nasazení se nepodařilo načíst. Správce musí ověřit přístup k repozitáři.", 502);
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
      return env.budget.fetch(url.href, { signal: AbortSignal.timeout(6000), redirect: "follow" });
    };
    if (offset === 0 && site.checkTexts?.length) {
      const home = await live("");
      const html = await home.text();
      const missing = site.checkTexts.filter(text => !html.includes(text));
      if (!home.ok || missing.length) return json({ ok: false, deployed: true, liveStatus: home.status, missing });
    }
    const batch = changes.slice(offset, offset + 3);
    for (const { filename, status } of batch) {
      const path = filename;
      if (!managedFile(site, filename)) throw new Error();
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

export async function listHistory(site, env) {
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

export async function revertTo(site, sha, env, email) {
  if (sha!=="previous" && !/^[0-9a-f]{7,40}$/i.test(sha)) throw new PublicError("Neplatná verze.");
  const store = proposalStore(env, site, email);
  if (await store.active()) throw new PublicError("Nejdřív potvrďte nebo zamítněte otevřený návrh.");

  const gh = github(env, site);
  const head = await gh.head();
  if (sha==="previous") {
    sha=head.parent;
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new PublicError("Předchozí verzi nelze jednoznačně určit. Vyberte ji v Historii.");
  }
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
  if (entries.length > MAX_CHANGES) throw new PublicError("Obnova zahrnuje příliš mnoho souborů. Kontaktujte správce.");
  const changes = [], files = [];
  for (const { path, sha: restoreSha } of entries) {
    const blob = current.get(path)?.sha ?? null;
    const binary = !textFile(path);
    files.push({ path, binary, status: !restoreSha ? "deleted" : blob ? "changed" : "new" });
    if (binary) changes.push({ path, blob, restoreSha });
    else changes.push({ path, blob, content: restoreSha ? await gh.readFile(path, target.sha) : null });
  }
  const id = crypto.randomUUID();
  const view = { id, message, files, incomplete:false };
  await store.save(null, { id, base:head.commitSha, branch:head.branch, repo:site.repo, changes, view, restore:target.sha });
  return { ok:true, proposal:view };
}
export async function listPages(site, env) {
  const gh = github(env, site);
  const ref = await gh.head();
  const tree = await gh.tree(ref.treeSha);
  const pages = tree
    .filter((e) => e.type === "blob" && /\.html?$/i.test(e.path) && e.mode === "100644" && managedFile(site, e.path))
    .map((e) => e.path)
    .sort();
  const i = pages.indexOf("index.html");
  if (i > 0) { pages.splice(i, 1); pages.unshift("index.html"); }
  return { pages };
}
// ---------- GitHub ----------

export function github(env, site) {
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
    const res = await env.budget.fetch(url, { ...init, headers: { ...headers, ...(init.headers || {}) } });
    if (!res.ok) {
      await res.body?.cancel();
      throw Object.assign(new Error("GitHub"), { status: res.status });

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
      return { branch, commitSha, treeSha: commitData.tree.sha, parent:commitData.parents?.length===1 ? commitData.parents[0].sha : null };
    },
    async tree(treeSha) {
      const res = await call(`${api}/git/trees/${treeSha}?recursive=1`);
      const data = await res.json();
      if (data.truncated || !Array.isArray(data.tree)) throw new PublicError("Seznam souborů není úplný. Úprava byla zastavena.");
      return data.tree;
    },
    async readFile(path, refBranch) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const res = await call(`${api}/contents/${encoded}?ref=${encodeURIComponent(refBranch)}`, {
        headers: { Accept: "application/vnd.github.raw+json" },
      });
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > MAX_FILE_BYTES) throw new PublicError("Soubor je příliš velký pro bezpečnou úpravu.");
      // Zachovat i případný úvodní BOM. Neplatné UTF-8 nesmíme potichu přepsat.
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    },
    async rawFetch(path, ref = branch) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const res = await env.budget.fetch(`${api}/contents/${encoded}?ref=${encodeURIComponent(ref)}`, {
        headers: { ...headers, Accept: "application/vnd.github.raw+json" },
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("GitHub " + res.status);
      return res;
    },
    advance,
    async prepare(ref, changes, message) {
      // Rezerva na strom, commit, větev a případné ověření výsledku.
      env.budget.requireRoom(changes.filter(c => c.base64).length + 5);
      const entries = [];
      for (const {path, content, base64, restoreSha} of changes) {
        const entry = {path, type:"blob", mode:"100644"};
        if (base64) {
          const res = await call(api + "/git/blobs", {
            method:"POST", headers:{"Content-Type":"application/json"},
            body: JSON.stringify({content:base64, encoding:"base64"}),
          });
          entry.sha = (await res.json()).sha;
        } else if (restoreSha !== undefined) entry.sha = restoreSha;
        else if (content === null) entry.sha = null;
        else entry.content = content;
        entries.push(entry);
      }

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

    async resolveSha(ref) {
      const res = await call(`${api}/commits/${encodeURIComponent(ref)}`);
      const d = await res.json();
      return d.sha || ref;
    },
    async listTags(page) {
      if (!Number.isSafeInteger(page) || page < 1) throw new PublicError("Neplatná stránka záloh.");
      const res = await call(api + "/tags?per_page=12&page=" + page);
      const data = await res.json();
      const tags = data.map(t => {
        const match = /^zaloha-(\d{4}-\d\d-\d\d)-(\d\d)(\d\d)(?:-|$)/.exec(t.name);
        const iso = match ? match[1] + "T" + match[2] + ":" + match[3] + ":00.000Z" : "";
        const date = iso && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString() === iso ? iso : "";
        return { name:t.name, sha:t.commit.sha, date };
      });
      return { tags, next: res.headers.get("link")?.includes('rel="next"') ? page + 1 : null };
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


// Rychlé akce i samostatné přílohy sdílejí kontrolu obsahu a pojmenování.
export function attachment(site,body) {
  const rawName = body.filename;
  if (typeof rawName!=="string" || !rawName || rawName.length > 160 || /[\/\\%\x00-\x1f]/.test(rawName) || rawName.startsWith(".") ||
      rawName.split(".").length !== 2) throw new PublicError("Použijte jednoduchý název s jednou příponou.");
  const ext = rawName.split(".").pop().toLowerCase();
  const data = body.data;
  checkUpload(rawName, data);
  return entries=>{
    const existing=new Set(entries.map(e=>e.path));
    const base = rawName
      .replace(/\.[^.]+$/, "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "soubor";
    const dir = site.uploadDir;
    let n = 1;
    let path = dir + "/" + base + "." + ext;
    while (existing.has(path)) {
      n++;
      path = dir + "/" + base + "-" + n + "." + ext;
    }
    return path;
  };
}
