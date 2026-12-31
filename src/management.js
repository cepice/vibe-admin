import { PublicError, checkBudget } from "./auth.js";
import { json } from "./http.js";
import { catalog } from "./ai.js";
import { github, createBackup } from "./github.js";

function valid(condition) {
  if (!condition) throw new PublicError("Zkontrolujte identifikátor, adresu, role a nastavení webu.");
}

function configuration(env,c) {
  valid(c && typeof c.name==="string" && c.name.trim() && typeof c.rules==="string");
  valid(typeof c.repo==="string" && /^[\w-]+\/[\w-][\w.-]*$/.test(c.repo));
  valid(typeof c.url==="string" && /^https:\/\/[a-z\d.-]+\.[a-z]{2,}(\/[\w/-]*)?$/i.test(c.url));
  valid(/^[\w-][\w./-]*$/.test(c.branch) && !c.branch.includes(".."));
  valid(c.workflow==="" || typeof c.workflow==="string" && /^[\w-]+\.ya?ml$/.test(c.workflow));
  for (const key of ["extensions","webFiles","webDirs","checkTexts","models"]) {
    valid(Array.isArray(c[key]) && c[key].every(x=>typeof x==="string"));
  }
  valid(c.webDirs.includes(c.uploadDir) && c.uploadDir && c.webDirs.every(d=>!d || /^[\w/-]+$/.test(d)));
  valid(c.models.every(m=>catalog(env,null).models.includes(m)));
  valid([c.dailyBudget,c.dailyNeurons].every(n=>Number.isSafeInteger(n) && n>=0) && c.dailyNeurons<=10000);
  const keys=["name","rules","repo","url","branch","workflow","extensions","webFiles","webDirs","uploadDir","checkTexts","models","dailyBudget","dailyNeurons"];
  return {...Object.fromEntries(keys.map(k=>[k,c[k]])),readonly:c.readonly===true};
}

async function inspect(env,c) {
  const head=await github(env,c).head();
  const url="https://api.github.com/repos/"+c.repo;
  const get=path=>env.budget.fetch(url+path,{headers:{Authorization:"Bearer "+env.GH_TOKEN,"User-Agent":"vibe-admin"}});
  const repo=await get("");
  const permissions=repo.ok ? (await repo.json()).permissions : null;
  const workflow=await get("/actions/workflows/"+c.workflow);
  const active=workflow.ok && (await workflow.json()).state==="active";
  const live=await env.budget.fetch(c.url,{method:"HEAD"});
  return json({commit:head.commitSha,repo:repo.ok,workflow:active,live:live.status,
    push:permissions?.push??null,manual:"Ověřte Contents: write přímo u tokenu. Test neprovádí zápis."});
}

export async function management(env,user,body,url) {
  if (!user.owner) throw new PublicError("Pouze pro majitele.",403);
  const db=env.ADMIN_DB;
  const sql=(q,...args)=>db.prepare(q).bind(...args);
  const rows=async(q,...args)=>(await sql(q,...args).all()).results;
  if (!body) {
    const target=url.searchParams.get("target")||"";
    const audit=await rows("SELECT * FROM audit_log WHERE (?='' OR target=?) AND id<? ORDER BY id DESC LIMIT 100",
      target,target,Number(url.searchParams.get("before"))||Number.MAX_SAFE_INTEGER);
    if (url.searchParams.has("csv")) {
      const field=v=>'"'+String(v??"").replace(/^([\s]*[=+@-])/,"'$1").replaceAll('"','""')+'"';
      const keys=["id","ts","actor","action","target","previous","current"];
      return new Response("\ufeff"+[keys,...audit.map(r=>keys.map(k=>r[k]))].map(row=>row.map(field).join(";")).join("\r\n"),
        {headers:{"Content-Type":"text/csv;charset=utf-8","Content-Disposition":"attachment; filename=audit.csv"}});
    }
    return json({tickets:await rows("SELECT * FROM tickets WHERE state='open' ORDER BY ts LIMIT 100"),
      sites:await rows("SELECT * FROM sites ORDER BY id"),users:await rows("SELECT * FROM users ORDER BY email"),
      roles:await rows("SELECT * FROM memberships"),system:user.system,audit,models:catalog(env,null).models,
      health:await rows("SELECT * FROM health_checks"),
      usage:await rows("SELECT site,sum(micro_neurons)/1000000.0 neurons,sum(1-ok) errors FROM ai_usage WHERE ts>=? GROUP BY site",Date.now()-86400000)});
  }
  const {kind,id,enabled,roles}=body;
  const changes=[];
  // Původní stav čteme ve stejné transakci jako zápis.
  function audit(target,previous,next,...args) {
    changes.push(sql("INSERT INTO audit_log(ts,actor,action,target,previous,current) SELECT ?,?,?,?,("+previous+"),?",
      Date.now(),user.email,kind,target,...args,JSON.stringify(next)));
  }
  if (kind==="resolve") {
    valid(Number.isSafeInteger(id));
    audit(String(id),"SELECT state FROM tickets WHERE id=?","closed",id);
    changes.push(sql("UPDATE tickets SET state='closed' WHERE id=?",id));
  } else if (kind==="system") {
    const value={readonly:body.readonly===true,message:String(body.message||"").slice(0,500)};
    audit("system","SELECT value FROM settings WHERE id='system'",value);
    changes.push(sql("INSERT OR REPLACE INTO settings VALUES ('system',?)",JSON.stringify(value)));
  } else if (kind==="user") {
    valid(typeof id==="string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id) && id===id.toLowerCase() && id!==user.email);
    valid(typeof enabled==="boolean" && roles && typeof roles==="object" && !Array.isArray(roles));
    audit(id,`SELECT json_object('enabled',enabled,'roles',(SELECT json_group_object(site,role) FROM memberships WHERE email=?))
      FROM users WHERE email=?`,{enabled,roles},id,id);
    // Odebrané členství ani přerušení přístupu nesmí později oživit souhlas.
    changes.push(sql(`UPDATE proposals SET approved_by=NULL WHERE state='draft' AND approved_by=?
      AND (?=0 OR site NOT IN (SELECT key FROM json_each(?) WHERE value='admin'))`,id,+enabled,JSON.stringify(roles)));
    changes.push(sql(`UPDATE proposals SET approved_by=NULL,review=1 WHERE state='draft' AND author=?
      AND (?=0 OR site NOT IN (SELECT key FROM json_each(?) WHERE value IN ('editor','admin')))`,id,+enabled,JSON.stringify(roles)));
    changes.push(sql("INSERT INTO users(email,enabled) VALUES (?,?) ON CONFLICT(email) DO UPDATE SET enabled=excluded.enabled",id,+enabled),
      sql("DELETE FROM memberships WHERE email=?",id));
    for (const [site,role] of Object.entries(roles)) {
      valid(["admin","editor","review"].includes(role));
      changes.push(sql("INSERT INTO memberships VALUES (?,?,?)",id,site,role));
    }
  } else if (kind==="site" || kind==="inspect") {
    valid(typeof id==="string" && /^[a-z][a-z0-9-]{0,62}$/.test(id) && typeof enabled==="boolean");
    const config=configuration(env,body.config);
    if (kind==="inspect") { valid(config.workflow); return inspect(env,config); }
    audit(id,"SELECT json_object('enabled',enabled,'config',json(config)) FROM sites WHERE id=?",{enabled,config},id);
    changes.push(sql("UPDATE proposals SET approved_by=NULL WHERE site=? AND state='draft' AND approved_by IS NOT NULL",id));
    changes.push(sql("INSERT INTO sites VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,config=excluded.config",id,+enabled,JSON.stringify(config)));
  } else valid(false);
  await db.batch(changes);
  return json({ok:true});
}

export async function recordHealth(env,site,kind,result) {
  await env.ADMIN_DB.prepare("INSERT OR REPLACE INTO health_checks VALUES (?,?,?,?)")
    .bind(site,kind,Date.now(),result).run();
}

export async function monitor(env,body) {
  const id=body.site;
  valid(typeof id==="string");
  const row=await env.ADMIN_DB.prepare("SELECT config FROM sites WHERE id=? AND enabled=1").bind(id).first();
  if (!row) throw new PublicError("Web není dostupný.",404);
  const site={...JSON.parse(row.config),id};
  if (body.backup===true) {
    const system=await env.ADMIN_DB.prepare("SELECT value FROM settings WHERE id='system'").bind().first();
    if (site.readonly || JSON.parse(system?.value||"{}").readonly) throw new PublicError("Pouze čtení.",423);
    await checkBudget(env,site,"tag");
    const {tag}=await createBackup(site,"tydenni",env);
    await logTag(env,id,"monitor",tag);
    return json({ok:true});
  }
  const {http,tls,domain,token,broken,score}=body;
  valid([http,tls,domain,token,broken,score].every(Number.isSafeInteger));
  await env.ADMIN_DB.prepare("INSERT OR REPLACE INTO uptime VALUES (?,?,?,?,?)")
    .bind(id,Math.floor(Date.now()/86400000),http,broken,score).run();
  await recordHealth(env,id,"monitor",`HTTP ${http}, TLS ${tls} dní, doména ${domain} dní, token ${token} dní, vadné odkazy ${broken}, výkon ${score}/100`);
  let deploy="nezjištěno";
  if (env.GH_TOKEN) {
    try {
      const gh=github(env,site);
      const head=await gh.head();
      const run=await gh.runForCommit(head.commitSha);
      deploy=head.commitSha.slice(0,7)+" "+(run?.conclusion || run?.status || "bez běhu");
    } catch { deploy="chyba kontroly"; }
    await recordHealth(env,id,"deploy",deploy);
  }
  return json({ok:true,alert:http!==200 || Math.min(tls,domain,token)<15 || broken!==0 || score<50 || !deploy.endsWith(" success")});
}

export async function logTag(env,id,email,tag) {
  await env.ADMIN_DB.prepare("INSERT INTO audit_log(ts,actor,action,target,previous,current) VALUES (?,?,'tag',?,?,?)")
    .bind(Date.now(),email,id,tag.sha,tag.name).run();
}
