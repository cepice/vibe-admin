import {PublicError} from "./auth.js";

const day=86400000;
export async function context(db,site,chain,prefs) {
  const cutoff=Date.now()-90*day;
  const {results:notes}=await db.prepare("SELECT note FROM site_notes WHERE site=? AND approved_by IS NOT NULL ORDER BY id DESC LIMIT 5").bind(site).all();
  const {results}=await db.prepare(`SELECT model,count(*) total,sum(f.rating=1) good FROM outcomes o
    LEFT JOIN feedback f ON f.proposal=o.proposal AND f.site=o.site
    WHERE o.site=? AND o.ts>=? AND model IS NOT NULL AND (f.rating IS NOT NULL OR outcome='rejected')
    GROUP BY model`).bind(site,cutoff).all();
  // Dva virtuální výsledky tlumí dopad jednotlivého hlasu.
  const scores=new Map(results.map(r=>[r.model,((r.good||0)+1)/(r.total+2)]));
  const score=p=>p.apiKey?3:p.model===prefs.model?2:scores.get(p.model)??0.5;
  chain.sort((a,b)=>score(b)-score(a));
  return notes.map(r=>r.note);
}

export async function learning(env,site,email,body) {
  const db=env.ADMIN_DB;
  const admin=site.role==="admin";
  const cutoff=Date.now()-90*day;
  if (!body) {
    const {results:pending}=await db.prepare(`SELECT proposal,ts,sha FROM outcomes o
      WHERE site=? AND author=? AND ts>=? AND outcome IN ('done','restored')
      AND NOT EXISTS(SELECT 1 FROM feedback WHERE proposal=o.proposal AND site=o.site)
      ORDER BY ts DESC LIMIT 20`).bind(site.id,email,cutoff).all();
    const notes=admin?(await db.prepare("SELECT id,note,approved_by IS NOT NULL approved FROM site_notes WHERE site=? AND (approved_by IS NOT NULL OR created>=?) ORDER BY id DESC").bind(site.id,cutoff).all()).results:[];
    const votes=admin?(await db.prepare("SELECT ts,rating,reason FROM feedback WHERE site=? AND ts>=? ORDER BY ts DESC LIMIT 20").bind(site.id,cutoff).all()).results:[];
    return {pending,notes,votes};
  }
  if (body.action==="note") {
    if (!admin) throw new PublicError("Pouze pro správce.",403);
    if (!Number.isSafeInteger(body.id) || typeof body.accept!=="boolean") throw new PublicError("Neplatná poznámka.");
    const stmt=body.accept?
      db.prepare(`UPDATE site_notes SET approved_by=? WHERE id=? AND site=? AND approved_by IS NULL AND created>=?
        AND (SELECT count(*) FROM site_notes WHERE site=? AND approved_by IS NOT NULL)<5`).bind(email,body.id,site.id,cutoff,site.id):
      db.prepare("DELETE FROM site_notes WHERE id=? AND site=?").bind(body.id,site.id);
    if (!(await stmt.run()).meta.changes) throw new PublicError("Poznámka už není dostupná nebo je paměť plná.");
  } else {
    const {rating,id,reason}=body;
    if (![1,-1].includes(rating) || typeof id!=="string" || typeof reason!=="string" || !reason.trim() || reason.length>300)
      throw new PublicError("Doplňte krátký důvod do 300 znaků.");
    const r=await db.prepare(`INSERT OR IGNORE INTO feedback(site,proposal,ts,rating,reason)
      SELECT site,proposal,?,?,? FROM outcomes WHERE proposal=? AND site=? AND author=? AND ts>=? AND outcome IN ('done','restored')`)
      .bind(Date.now(),rating,reason.trim(),id,site.id,email,cutoff).run();
    if (!r.meta.changes) throw new PublicError("Změnu již nelze hodnotit.",409);
  }
  return {ok:true};
}

// Výstup pro privátní Issue je jen souhrn čísel bez textu klientů.
export async function monthly(db,site) {
  const now=new Date();
  const end=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1);
  const start=Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,1);
  const {results}=await db.prepare(`SELECT tool,count(*) n FROM tool_errors WHERE site=? AND ts>=? AND ts<? GROUP BY tool ORDER BY n DESC LIMIT 5`).bind(site,start,end).all();
  const counts=await db.prepare(`SELECT count(*) total,count(*) FILTER(WHERE outcome='rejected') rejected,
    count(*) FILTER(WHERE outcome='restored') restored FROM outcomes WHERE site=? AND ts>=? AND ts<?`).bind(site,start,end).first();
  const {negative}=await db.prepare("SELECT count(*) negative FROM feedback WHERE site=? AND ts>=? AND ts<? AND rating=-1").bind(site,start,end).first();
  return {month:new Date(start).toISOString().slice(0,7),...counts,negative,errors:results};
}
