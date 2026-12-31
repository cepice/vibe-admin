import {PublicError,accountFor,checkBudget} from "./auth.js";
import {github} from "./github.js";
import {proposalStore} from "./proposals.js";

export async function ticket(env,site,email,message) {
  if (typeof message!=="string" || !message.trim() || message.length>2000)
    throw new PublicError("Napište dotaz do 2 000 znaků.");
  await env.ADMIN_DB.prepare("INSERT INTO tickets(site,author,ts,message,state) VALUES (?,?,?,?,'open')")
    .bind(site.id,email,Date.now(),message.trim()).run();
  let notified=false;
  // Do oznámení nevkládáme text, adresu klienta ani jeho web.
  if (/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w.-]+$/.test(env.DISCORD_WEBHOOK)) {
    try {
      const r=await env.budget.fetch(env.DISCORD_WEBHOOK,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({content:"Nový dotaz čeká v panelu správce."}),signal:AbortSignal.timeout(4000)});
      notified=r.ok;
    } catch { /* Dotaz je uložený a zůstává viditelný v panelu. */ }
  }
  return {ok:true,notified};
}

export async function publishDue(env,siteId,actor=null,id=null) {
  if (env.SCHEDULE_ENABLED!=="1" || typeof siteId!=="string") return {ok:true};
  const db=env.ADMIN_DB;
  const row=await db.prepare(`SELECT id,author,due FROM proposals WHERE site=? AND state='draft'
    AND due<=? AND expires>? AND (? IS NULL OR (author=? AND id=?)) ORDER BY due LIMIT 1`).bind(siteId,Date.now(),Date.now(),actor,actor,id).first();
  if (!row) return {ok:true};
  const user=await accountFor(env,row.author);
  const site=user?.sites.find(s=>s.id===siteId);
  if (!site || site.readonly || user.system.readonly) return {ok:true,paused:true};
  await checkBudget(env,site,"confirm");
  const receipt=await proposalStore(env,site,row.author).confirm(row.id,github(env,site),row.due);
  await db.prepare("INSERT OR REPLACE INTO health_checks VALUES (?,'deploy',?,?)")
    .bind(siteId,Date.now(),receipt.commitSha.slice(0,7)+" čeká na ověření").run();
  return {ok:true,published:true};
}

export async function report(env,site,month) {
  if (!/^20\d\d-(0[1-9]|1[012])$/.test(month)) throw new PublicError("Vyberte měsíc.");
  const start=Date.parse(month+"-01T00:00:00Z");
  const end=new Date(start).setUTCMonth(new Date(start).getUTCMonth()+1);
  const db=env.ADMIN_DB;
  const {changes}=await db.prepare(`SELECT count(*) changes FROM audit_log WHERE target=? AND ts>=? AND ts<?
    AND action='proposal' AND json_extract(current,'$[1]')='done'`).bind(site.id,start,end).first();
  const stats=await db.prepare(`SELECT count(*) samples,sum(http=200) up,sum(http<>200) errors,
    max(broken) broken,round(avg(CASE WHEN score>=0 THEN score END)) score
    FROM uptime WHERE site=? AND day>=? AND day<?`).bind(site.id,start/86400000,end/86400000).first();
  const tips=[];
  if (stats.broken>0) tips.push("Opravte nefunkční odkazy na úvodní stránce.");
  if (stats.score!==null && stats.score<70) tips.push("Zmenšete velké obrázky a zkontrolujte rychlost načítání.");
  tips.push("Zkontrolujte jedinečné titulky stránek a popisky nových fotek.");
  return {month,changes,...stats,tips};
}
