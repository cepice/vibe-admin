// KV neumí podmíněný zápis. V D1 proto měníme verzi jediným SQL příkazem.
// Souběžné požadavky si nesmějí navzájem přepsat už schválenou verzi.
const TTL = 3600;
const unavailable = "Návrh už není aktuální. Obnovte stránku a zkontrolujte poslední návrh.";
const conflict = "Web se mezitím změnil. Původní návrh zamítněte a zadejte úpravu znovu.";
const key = id => "draft-v1:" + id;

export function proposalStore(env, site, email) {
  const db = env.ADMIN_DB;
  const kv = env.ADMIN_KV;
  if (!db || !kv) throw new Error("Úložiště návrhů není nastavené. Kontaktujte správce.");
  const who = [site.id, email];

  async function slot() {
    return db.prepare("SELECT * FROM proposal_slots WHERE site=? AND author=? AND expires>?")
      .bind(...who, Date.now()).first();
  }

  async function change(sql, ...params) {
    const result = await db.prepare(sql).bind(...params).run();
    if (result.meta.changes !== 1) throw new Error(unavailable);
  }

  async function load(row) {
    const p = await kv.get(key(row.id), "json");
    if (!p || p.id !== row.id || p.site !== site.id || p.email !== email || p.expires <= Date.now()) {
      throw new Error("Návrh se nepodařilo načíst. Zkuste to za chvíli znovu.");
    }
    return p;
  }

  async function active() {
    const row = await slot();
    if (!row || !["draft", "publishing"].includes(row.state)) return null;
    const proposal = await load(row);
    return { ...proposal, publishing: row.state === "publishing" };
  }

  async function save(previous, proposal) {
    const now = Date.now();
    const expires = now + TTL * 1000;
    const id = proposal.id;
    await kv.put(key(id), JSON.stringify({ ...proposal, site: site.id, email, expires }), { expirationTtl: TTL });
    if (previous) {
      await change("UPDATE proposal_slots SET id=?, expires=? WHERE site=? AND author=? AND id=? AND state='draft' AND expires>?",
        id, expires, ...who, previous.id, now);
    } else {
      await change("INSERT INTO proposal_slots(site,author,id,state,expires) VALUES (?,?,?,'draft',?) " +
        "ON CONFLICT(site,author) DO UPDATE SET id=excluded.id,state='draft',commit_sha=NULL,expires=excluded.expires " +
        "WHERE state IN ('done','rejected') OR expires<=?", ...who, id, expires, now);
    }
  }

  async function reject(id) {
    await change("UPDATE proposal_slots SET state='rejected' WHERE site=? AND author=? AND id=? AND state='draft' AND expires>?",
      ...who, id, Date.now());
    await kv.delete(key(id)).catch(() => {});
    return { ok: true };
  }

  async function confirm(id, gh) {
    const row = await slot();
    if (!row || row.id !== id || row.state === "rejected") throw new Error(unavailable);
    const receipt = commitSha => ({ ok: true, committed: true, commitSha });
    if (row.state === "done") return receipt(row.commit_sha);
    const p = await load(row);
    if (p.view.incomplete || !p.changes.length) throw new Error("Nejprve dokončete návrh v chatu.");
    const head = await gh.head();
    let sha = row.commit_sha;
    if (row.state === "draft") {
      const current = new Map((await gh.tree(head.treeSha)).map(f => [f.path, f.sha]));
      if (p.repo !== site.repo || p.branch !== head.branch || p.base !== head.commitSha ||
          p.changes.some(c => c.blob !== (current.get(c.path) ?? null))) throw new Error(conflict);
      // Nejprve vytvořit nedostupný commit, pak rezervovat jeho SHA před posunem větve.
      sha = await gh.prepare(head, p.changes, p.view.message);
      await change("UPDATE proposal_slots SET state='publishing',commit_sha=? WHERE site=? AND author=? AND id=? AND state='draft' AND expires>?",
        sha, ...who, id, Date.now());
    }
    // Po ztrátě odpovědi pokračujeme výhradně se stejným SHA.
    if (head.commitSha !== sha) {
      try {
        if (head.commitSha !== p.base || p.repo !== site.repo || head.branch !== p.branch) throw new Error(conflict);
        await gh.advance(sha);
      } catch (error) {
        const latest = await gh.head();
        if (latest.commitSha !== sha) {
          if (latest.commitSha === p.base && [401, 403, 422].includes(error.status)) {
            await change("UPDATE proposal_slots SET state='draft',commit_sha=NULL WHERE site=? AND author=? AND id=? AND state='publishing'",
              ...who, id);
            throw new Error("GitHub odmítl zápis. Požádejte správce o kontrolu oprávnění a pravidel větve.");
          }
          if (latest.commitSha === p.base) throw new Error("Uložení se nepodařilo ověřit. Zkuste potvrzení zopakovat.");
          await change("UPDATE proposal_slots SET state='rejected' WHERE site=? AND author=? AND id=? AND state='publishing'",
            ...who, id);
          throw new Error(conflict);
        }
      }
    }
    // Už uloženou změnu nesmíme kvůli úklidu hlásit jako neúspěšnou.
    try {
      await change("UPDATE proposal_slots SET state='done' WHERE site=? AND author=? AND id=? AND state='publishing'",
        ...who, id);
      await kv.delete(key(id));
    } catch { console.warn("Úklid dokončeného návrhu se nezdařil."); }
    return { ...receipt(sha), message: p.view.message };
  }
  return { active, save, confirm, reject };
}
