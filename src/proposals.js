import { isAdmin, PublicError } from "./auth.js";
import { validateChanges } from "./policy.js";

// Obsah a verze v D1 se mění společně.
// Souběžné požadavky si nesmějí navzájem přepsat už schválenou verzi.
const TTL = 3600;
const unavailable = "Návrh už není aktuální. Obnovte stránku a zkontrolujte poslední návrh.";
const conflict = "Web se mezitím změnil. Původní návrh zamítněte a zadejte úpravu znovu.";


export function proposalStore(env, site, email) {
  const db = env.ADMIN_DB;

  if (!db) throw new PublicError("Úložiště návrhů není nastavené. Kontaktujte správce.");
  const who = [site.id, email];

  async function slot() {
    return db.prepare("SELECT * FROM proposals WHERE site=? AND author=? AND expires>?")
      .bind(...who, Date.now()).first();
  }

  async function change(sql, ...params) {
    const result = await db.prepare(sql + " RETURNING id").bind(...params).first();
    if (!result) throw new PublicError(unavailable);
  }

  async function load(row) {
    const { results } = await db.prepare("SELECT value FROM proposal_parts WHERE id=? ORDER BY part").bind(row.id).all();
    const p = results.length && JSON.parse(results.map(r=>r.value).join(""));

    if (!p || p.id !== row.id || p.site !== site.id || p.email !== row.author || row.expires <= Date.now()) {
      throw new PublicError("Návrh se nepodařilo načíst. Zkuste to za chvíli znovu.");
    }
    if (p.repo !== site.repo || p.branch !== (site.branch || "main")) throw new PublicError(conflict);
    if (row.review && !p.view.risks.length) p.view.risks.push("Změnu musí schválit správce.");
    p.view.due=row.due;
    p.view.saved=!!row.saved;
    p.view.expires=row.expires;
    p.view.approved = !!row.approved_by && isAdmin(env, site.id, row.approved_by);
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
    proposal.view.risks = validateChanges(site, proposal.changes);
    if (site.role==="review") proposal.view.risks.push("Změnu musí schválit správce.");
    const review = proposal.view.risks.length ? 1 : 0;
    const value = JSON.stringify({ ...proposal, site: site.id, email, expires });
    if (new TextEncoder().encode(value).length > 20 * 1024 * 1024) throw new PublicError("Návrh je příliš velký. Rozdělte jej na části.");
    const claim = previous
      ? db.prepare("UPDATE proposals SET due=NULL,saved=0,id=?, expires=?, review=?, approved_by=NULL WHERE site=? AND author=? AND id=? AND state='draft' AND expires>? RETURNING id")
          .bind(id, expires, review, ...who, previous.id, now)
      : db.prepare("INSERT INTO proposals(site,author,id,state,expires,review) VALUES (?,?,?,'draft',?,?) " +
          "ON CONFLICT(site,author) DO UPDATE SET due=NULL,saved=0,id=excluded.id,state='draft',commit_sha=NULL,expires=excluded.expires,review=excluded.review,approved_by=NULL " +
          "WHERE state IN ('done','rejected') OR expires<=? RETURNING id").bind(...who,id,expires,review,now);
    // Jeden batch je transakce. Bez získání verze se nesmí zapsat ani první část.
    const statements = [claim,db.prepare("UPDATE proposals SET model=?,restoration=? WHERE site=? AND author=? AND id=?")
      .bind(proposal.model||null,proposal.restore?1:0,...who,id)];
    if (proposal.note) statements.push(db.prepare(`INSERT INTO site_notes(site,note,created)
      SELECT site,?,? FROM proposals WHERE site=? AND author=? AND id=?
      AND (SELECT count(*) FROM site_notes WHERE site=? AND approved_by IS NULL)<10
      AND NOT EXISTS(SELECT 1 FROM site_notes WHERE site=? AND note=?)`)
      .bind(proposal.note,now,...who,id,site.id,site.id,proposal.note));
    for (let start=0; start<value.length;) {
      let end = Math.min(start+400000,value.length);
      if (/[\uD800-\uDBFF]/.test(value[end-1])) end--;
      statements.push(db.prepare("INSERT INTO proposal_parts SELECT id,?,? FROM proposals WHERE site=? AND author=? AND id=?")
        .bind(statements.length,value.slice(start,end),...who,id));
      start=end;
    }
    statements.push(db.prepare("DELETE FROM proposals WHERE expires<=?").bind(now));
    const [result] = await db.batch(statements);
    if (!result.results.length) throw new PublicError(unavailable);
  }

  function requireAdmin() {
    if (!isAdmin(env, site.id, email)) throw new PublicError("Pouze pro správce webu.", 403);
  }

  async function forView(id) {
    const row = await db.prepare("SELECT * FROM proposals WHERE site=? AND id=? AND state='draft' AND expires>?")
      .bind(site.id, id, Date.now()).first();
    if (!row) throw new PublicError(unavailable, 409);
    if (row.author !== email) requireAdmin();
    const proposal = await load(row);
    proposal.view.risks = validateChanges(site, proposal.changes);
    if (row.review && !proposal.view.risks.length) proposal.view.risks.push("Změnu musí schválit správce.");
    return proposal;
  }

  async function reviews() {
    requireAdmin();
    const { results } = await db.prepare("SELECT * FROM proposals WHERE site=? AND state='draft' AND review=1 AND expires>? ORDER BY expires LIMIT 20")
      .bind(site.id, Date.now()).all();
    const proposals = [];
    for (const row of results) {
      const { view } = await load(row);
      if (!view.incomplete && !view.approved) proposals.push(view);
    }
    return { proposals };
  }

  async function approve(id) {
    requireAdmin();
    const { view } = await forView(id);
    if (view.incomplete || !view.risks.length) throw new PublicError(unavailable);
    await change("UPDATE proposals SET approved_by=? WHERE site=? AND id=? AND state='draft' AND review=1 AND expires>?",
      email, site.id, id, Date.now());
    return { ok: true };
  }

  async function reject(id) {
    await change("UPDATE proposals SET state='rejected',due=NULL WHERE site=? AND author=? AND id=? AND state='draft' AND expires>?",
      ...who, id, Date.now());

    return { ok: true };
  }

  async function plan(id,mode,due) {
    const row=await slot();
    if (!row || row.id!==id || row.state!=="draft") throw new PublicError(unavailable);
    const p=await load(row);
    const now=Date.now(), month=30*86400000;
    if (mode==="schedule") {
      if (env.SCHEDULE_ENABLED!=="1" || !Number.isSafeInteger(due) || due<=now || due>now+month)
        throw new PublicError("Vyberte budoucí termín do 30 dnů a ověřte dostupnost plánování.");
      if (p.view.incomplete || ((row.review || site.role==="review" || validateChanges(site,p.changes).length) && !p.view.approved))
        throw new PublicError("Nejprve dokončete návrh a zajistěte potřebný souhlas.",403);
    } else if (mode==="draft") due=null;
    else throw new PublicError("Neznámý režim návrhu.");
    await change("UPDATE proposals SET due=?,saved=1,expires=? WHERE id=? AND site=? AND author=? AND state='draft' AND expires>? AND approved_by IS ?",
      due, due===null?now+month:due+2*86400000,id,...who,now,row.approved_by);
    return {ok:true,proposal:(await active())?.view};
  }

  async function confirm(id, gh, due=null) {
    const row = await slot();
    if (!row || row.id !== id || row.state === "rejected") throw new PublicError(unavailable);
    const receipt = commitSha => ({ ok: true, committed: true, commitSha });
    if (row.state === "done") return receipt(row.commit_sha);
    if (row.state==="draft" && (row.due!==due || due>Date.now())) throw new PublicError("Nejprve zrušte naplánovaný termín.");
    const p = await load(row);
    if (p.view.incomplete || !p.changes.length) throw new PublicError("Nejprve dokončete návrh v chatu.");
    const activeContent = validateChanges(site,p.changes).length;
    const risky = activeContent || p.restore || p.changes.some(c=>c.content===null);
    if ((row.review || site.role==="review" || activeContent) && !p.view.approved) {
      throw new PublicError("Tuto verzi musí nejdřív schválit správce webu.", 403);
    }
    const head = await gh.head();
    let sha = row.commit_sha;
    if (row.state === "draft") {
      const current = new Map((await gh.tree(head.treeSha)).map(f => [f.path, f.sha]));
      if (p.repo !== site.repo || p.branch !== head.branch || p.base !== head.commitSha ||
          p.changes.some(c => c.blob !== (current.get(c.path) ?? null))) throw new PublicError(conflict);
      // Nejprve vytvořit nedostupný commit, pak rezervovat jeho SHA před posunem větve.
      if (risky) await gh.createTag("zaloha-"+new Date().toISOString().slice(0,16).replace("T","-").replace(":","")+"-"+crypto.randomUUID().slice(0,8),head.commitSha);
      sha = await gh.prepare(head, p.changes, p.view.message);
      await change("UPDATE proposals SET state='publishing',due=NULL,commit_sha=? WHERE site=? AND author=? AND id=? AND state='draft' AND expires>? AND due IS ? AND approved_by IS ?",
        sha, ...who, id, Date.now(),due,row.approved_by);
    }
    // Po ztrátě odpovědi pokračujeme výhradně se stejným SHA.
    if (head.commitSha !== sha) {
      try {
        if (head.commitSha !== p.base || p.repo !== site.repo || head.branch !== p.branch) throw new PublicError(conflict);
        await gh.advance(sha);
      } catch (error) {
        const latest = await gh.head();
        if (latest.commitSha !== sha) {
          if (latest.commitSha === p.base && [401, 403, 422].includes(error.status)) {
            await change("UPDATE proposals SET state='draft',commit_sha=NULL WHERE site=? AND author=? AND id=? AND state='publishing'",
              ...who, id);
            throw new PublicError("GitHub odmítl zápis. Požádejte správce o kontrolu oprávnění a pravidel větve.");
          }
          if (latest.commitSha === p.base) throw new PublicError("Uložení se nepodařilo ověřit. Zkuste potvrzení zopakovat.");
          await change("UPDATE proposals SET state='rejected',due=NULL WHERE site=? AND author=? AND id=? AND state='publishing'",
            ...who, id);
          throw new PublicError(conflict);
        }
      }
    }
    // Už uloženou změnu nesmíme kvůli úklidu hlásit jako neúspěšnou.
    try {
      await change("UPDATE proposals SET state='done' WHERE site=? AND author=? AND id=? AND state='publishing'",
        ...who, id);

    } catch { console.warn("Úklid dokončeného návrhu se nezdařil."); }
    return { ...receipt(sha), message: p.view.message };
  }
  return { active, save, plan, confirm, reject, forView, reviews, approve };
}
