import { createRemoteJWKSet, jwtVerify } from "jose";


// Jen tyto chyby mají text určený klientovi. Výjimky SDK ani těla odpovědí nelogujeme.
export class PublicError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function failure(err) {
  const errorId = crypto.randomUUID();
  const status = err instanceof PublicError ? err.status : 500;
  if (status >= 500) console.error("Chyba požadavku", { errorId, status });
  return { errorId, error: err instanceof PublicError ? err.message : "Operace se nezdařila. Zkuste to znovu nebo předejte ID správci." };
}

const keys = new Map();
export function isAdmin(env, site, email) {
  return env.admins?.some(a => a.email === email && (a.owner || a.site === site));
}
export async function authenticate(request, env) {
  const { hostname } = new URL(request.url);
  let email;
  if (env.DEV_MODE === "1" && hostname === "localhost") {
    email = request.headers.get("X-Dev-Email");
  } else {
    const issuer = env.TEAM_DOMAIN;
    const audience = typeof env.POLICY_AUD === "string" ? env.POLICY_AUD : env.POLICY_AUD?.[hostname];
    const token = request.headers.get("Cf-Access-Jwt-Assertion");
    if (!token || typeof issuer !== "string" || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
        typeof audience !== "string" || !audience.trim()) return null;
    try {
      if (!keys.has(issuer)) keys.set(issuer, createRemoteJWKSet(new URL(issuer + "/cdn-cgi/access/certs")));
      const { payload } = await jwtVerify(token, keys.get(issuer), {
        issuer, audience, algorithms: ["RS256"], requiredClaims: ["email", "exp"],
      });
      email = payload.email;
    } catch { return null; }
  }
  if (typeof email !== "string") return null;
  return accountFor(env,email.trim().toLowerCase());
}

export async function accountFor(env,email) {
  const db = env.ADMIN_DB;
  const account = await db?.prepare("SELECT owner FROM users WHERE email=? AND enabled=1").bind(email).first();
  if (!account) return null;
  const {results} = await db.prepare(`SELECT s.id,s.config,m.role FROM sites s
    LEFT JOIN memberships m ON m.site=s.id AND m.email=?
    WHERE s.enabled=1 AND (?=1 OR m.role IS NOT NULL) ORDER BY s.id`).bind(email,account.owner).all();
  const sites = results.map(r => ({...JSON.parse(r.config),id:r.id,role:account.owner?"admin":r.role}));
  if (!sites.length && !account.owner) return null;
  env.admins = (await db.prepare(`SELECT u.email,u.owner,m.site FROM users u LEFT JOIN memberships m
    ON u.email=m.email AND m.role='admin' WHERE u.enabled=1 AND (u.owner=1 OR m.role='admin')`).bind().all()).results;
  const system = await db.prepare("SELECT value FROM settings WHERE id='system'").bind().first();
  return {email, sites, owner:!!account.owner, system:JSON.parse(system?.value || "{}")};
}

export async function postBody(request, url, service=false) {
  const h = request.headers;
  if (!service && (h.get("Origin") !== url.origin || h.get("Sec-Fetch-Site") !== "same-origin")) {
    throw new PublicError("Otevřete admin v nové kartě a zkuste to znovu.", 403);
  }
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h.get("Content-Type")) || h.has("Content-Encoding")) {
    throw new PublicError("Nepodporovaný formát.", 415);
  }
  const limit = ["/api/upload","/api/quick"].includes(url.pathname) ? 7 * 1024 * 1024 : 256 * 1024;
  const tooBig = new PublicError("Požadavek je příliš velký.", 413);
  if (Number(h.get("Content-Length")) > limit) throw tooBig;
  const reader = request.body?.getReader();
  let length = 0, text = "";
  const decoder = new TextDecoder();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw tooBig;
    }
    text += decoder.decode(value, {stream:true});
  }
  try {
    const body = JSON.parse(text + decoder.decode());
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {}
  throw new PublicError("Neplatný požadavek.");
}

// Vlastní provozní limity adminu. Okna jsou společná pro všechny uživatele webu.
const perMinute = { feedback: 10, note: 10, ticket: 3, plan: 8, quick: 8, upload: 8, revert: 3, tag: 3, zip: 3, verify: 40, "models/refresh": 1, chat: 12, confirm: 12 };
export async function checkBudget(env, site, operation) {
  if (!Object.hasOwn(perMinute, operation)) return;
  const now = Date.now();
  for (const [scope, duration, max] of [[operation, 60000, perMinute[operation]], ["day", 86400000, site.dailyBudget ?? 500]]) {
    const exhausted = new PublicError(scope === "day" ? "Dnešní limit webu je vyčerpaný." : "Příliš mnoho požadavků. Zkuste to za minutu.", 429);
    if (!Number.isSafeInteger(max) || max <= 0) throw exhausted;
    const result = await env.ADMIN_DB.prepare(
      "INSERT INTO request_limits VALUES (?,?,?,1) ON CONFLICT(site,scope) DO UPDATE SET " +
      "window_id=excluded.window_id, hits=CASE WHEN window_id=excluded.window_id THEN hits+1 ELSE 1 END " +
      "WHERE window_id<excluded.window_id OR (window_id=excluded.window_id AND hits<?)"
    ).bind(site.id, scope, Math.floor(now/duration), max).run();
    if (result.meta.changes !== 1) throw exhausted;
  }
}

// Zvláštní aplikace Access pouze pro servisní token. Běžné přihlášení nestačí.
export async function serviceRequest(request,env) {
  const issuer=env.TEAM_DOMAIN, audience=env.MONITOR_AUD;
  const token=request.headers.get("Cf-Access-Jwt-Assertion");
  if (request.method!=="POST" || !token || !env.MONITOR_CLIENT_ID ||
      typeof audience!=="string" || !audience.trim() ||
      !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)) return false;
  try {
    if (!keys.has(issuer)) keys.set(issuer,createRemoteJWKSet(new URL(issuer+"/cdn-cgi/access/certs")));
    const {payload}=await jwtVerify(token,keys.get(issuer),{
      issuer,audience,algorithms:["RS256"],requiredClaims:["common_name","exp","sub"],
    });
    return payload.sub==="" && payload.common_name===env.MONITOR_CLIENT_ID;
  } catch { return false; }
}
