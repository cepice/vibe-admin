import { PublicError } from "./auth.js";
const DAY = 86400000;
const day = () => Math.floor(Date.now()/DAY);

export async function rateGate(env,email) {
  const now=Date.now(), db=env.ADMIN_DB;
  const [result]=await db.batch([
    db.prepare(`INSERT INTO chat_limits(author,day,hits,t1) VALUES (?,?,1,?)
      ON CONFLICT(author) DO UPDATE SET day=excluded.day,
      hits=CASE WHEN day=excluded.day THEN hits+1 ELSE 1 END,
      t8=t7,t7=t6,t6=t5,t5=t4,t4=t3,t3=t2,t2=t1,t1=excluded.t1
      WHERE (t8 IS NULL OR t8<=?) AND (day<excluded.day OR hits<300) RETURNING hits`)
      .bind(email,day(),now,now-60000),
    db.prepare("DELETE FROM feedback WHERE ts<?").bind(now-90*DAY),
    db.prepare("DELETE FROM outcomes WHERE ts<?").bind(now-90*DAY),
    db.prepare("DELETE FROM tool_errors WHERE ts<?").bind(now-90*DAY),
    db.prepare("DELETE FROM site_notes WHERE approved_by IS NULL AND created<?").bind(now-90*DAY),
    db.prepare("DELETE FROM chat_limits WHERE t1<?").bind(now-2*DAY),
    db.prepare("DELETE FROM proposals WHERE expires<=?").bind(now),
  ]);
  if (result.results.length) return {ok:true};
  const row=await db.prepare("SELECT hits FROM chat_limits WHERE author=? AND day=?").bind(email,day()).first();
  return {ok:false, reason:row?.hits>=300?"day":"min"};
}

// Neurony na milion vstupních a výstupních tokenů podle ceníku Workers AI.
export const rates = {
  "@cf/openai/gpt-oss-20b":[18182,27273],
  "@cf/google/gemma-4-26b-a4b-it":[9091,27273],
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast":[26668,204805],
};

export async function neuronBudget(env,site) {
  const {results}=await env.ADMIN_DB.prepare("SELECT site,micro_neurons FROM ai_totals WHERE day=? AND site IN ('',?)")
    .bind(day(),site.id).all();
  const remaining=(key,cap)=>Math.max(0,Math.floor(cap-(results.find(r=>r.site===key)?.micro_neurons||0)/1e6));
  return {accountRemaining:remaining("",10000),siteRemaining:remaining(site.id,site.dailyNeurons??10000)};
}

export async function runMetered(env,model,payload) {
  const meter=env.meter;
  const rate=rates[model];
  if (!rate) throw new PublicError("Pro model není ověřený ceník.");
  if (meter.micro>=meter.limit) throw new PublicError("Odhadovaný denní rozpočet AI je vyčerpaný.",429);
  env.budget.take();
  let response;
  try {
    response=await env.AI.run(model,payload);
    return response;
  } finally {
    const estimate=obj=>Math.ceil(JSON.stringify(obj).length/3);
    const input=response?.usage?.prompt_tokens ?? estimate(payload);
    const output=response?.usage?.completion_tokens ?? (response ? estimate(response) : 0);
    meter.input+=input;
    meter.output+=output;
    meter.micro+=input*rate[0]+output*rate[1];
  }
}

export async function startMeter(env,site) {
  const b=await neuronBudget(env,site);
  env.meter={input:0,output:0,micro:0,limit:Math.min(b.accountRemaining,b.siteRemaining)*1e6};
}

export async function logUsage(env,{site,action,model,ok,ms}) {
  const db=env.ADMIN_DB, {input,output,micro}=env.meter;
  const total=id=>db.prepare(`INSERT INTO ai_totals VALUES (?,?,?)
    ON CONFLICT(site) DO UPDATE SET day=excluded.day,
    micro_neurons=CASE WHEN day=excluded.day THEN micro_neurons+excluded.micro_neurons ELSE excluded.micro_neurons END
    WHERE day<=excluded.day`).bind(id,day(),micro);
  try {
    await db.batch([
      db.prepare("INSERT INTO ai_usage(site,ts,action,model,ok,ms,input_tokens,output_tokens,micro_neurons) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(site,Date.now(),action,model,Number(ok),ms,input,output,micro),
      db.prepare("DELETE FROM ai_usage WHERE ts<=?").bind(Date.now()-7*DAY),
      ...(micro ? [total(site),total("")] : []),
    ]);
  } catch { console.warn("Nepodařilo se zaznamenat spotřebu AI."); }
}

export async function getUsage(env,sites,limit=30) {
  if (!env.ADMIN_DB) return [];
  const rows=await Promise.all(sites.map(async site=>{
    const {results}=await env.ADMIN_DB.prepare(`SELECT site,ts,action,model,ok,ms,
      input_tokens AS inputTokens,output_tokens AS outputTokens,micro_neurons/1000000.0 AS neurons
      FROM ai_usage WHERE site=? AND ts>? ORDER BY ts DESC LIMIT ?`)
      .bind(site.id,Date.now()-7*DAY,limit).all();
    return results;
  }));
  return rows.flat().sort((a,b)=>b.ts-a.ts).slice(0,limit);
}

export function etaFor(usage, siteId) {
  const rows = (usage || []).filter((u) => u.site === siteId && u.action === "chat" && u.ok && u.ms > 0).slice(0, 12);
  if (!rows.length) return null;
  const avg = Math.round(rows.reduce((s, r) => s + r.ms, 0) / rows.length / 1000);
  return { avgSec: Math.max(3, avg), n: rows.length };
}
