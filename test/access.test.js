import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT, exportJWK } from "jose";
import worker from "../src/index.js";
import { USERS } from "../src/config.js";

const email = Object.keys(USERS)[0];
const issuer = "https://team.cloudflareaccess.com";
const keys = await generateKeyPair("RS256");
const jwk = { ...await exportJWK(keys.publicKey), kid:"local", alg:"RS256" };
const config = { TEAM_DOMAIN: issuer, POLICY_AUD: {"one.invalid":"a", "two.invalid":"b"} };
const now = Math.floor(Date.now()/1000);
async function request(t, claims = {}, host = "one.invalid", env = config, key = keys.privateKey) {
  t.mock.method(globalThis,"fetch", async url => {
    assert.equal(String(url), issuer + "/cdn-cgi/access/certs");
    return Response.json({keys:[jwk]});
  });
  const token = await new SignJWT({ email, iss:issuer, aud:["a"], exp:now+3600, ...claims })
    .setProtectedHeader({ alg:"RS256", kid:"local" }).sign(key);
  return worker.fetch(new Request("https://" + host + "/api/me", { headers:{
    "Cf-Access-Jwt-Assertion": token, "Cf-Access-Authenticated-User-Email": email, "X-Dev-Email":email,
  } }), env, {});
}

test("2.4 platný podpis a publikum pro konkrétní aplikaci", async t => {
  assert.equal((await request(t)).status,200);
  assert.equal((await request(t, {aud:"b"}, "two.invalid")).status,200);
});
for (const [label, claims] of Object.entries({
  identita:{email:"mimo"}, vydavatel:{iss:"https://other.invalid"}, publikum:{aud:"b"},
  expirace:{exp:now-1}, "chybějící exp":{exp:undefined}, budoucnost:{nbf:now+1000},
})) test("2.4 odmítnutí – " + label, async t => assert.equal((await request(t,claims)).status,401));

test("2.4 jiný podpis a chybějící nastavení neprojdou", async t => {
  const other = await generateKeyPair("RS256");
  assert.equal((await request(t,{},undefined,config,other.privateKey)).status,401);
  assert.equal((await request(t,{},undefined,{})).status,401);
  assert.equal((await request(t,{},"unlisted.invalid")).status,401);
});

test("2.4 vývojový režim odmítne požadavek mimo localhost i přímý přístup k PWA", async t => {
  const env = { DEV_MODE:"1", ASSETS:{ fetch:async()=>new Response("admin") } };
  assert.equal((await request(t,{},undefined,env)).status,401);
  assert.equal((await worker.fetch(new Request("https://one.invalid/"),env,{})).status,401);
});

for (const [label, headers, body, status] of [
  ["původ",{Origin:"https://other.invalid"},"{}",403],
  ["jiný web",{"Sec-Fetch-Site":"cross-site"},"{}",403],
  ["typ",{"Content-Type":"text/plain"},"{}",415],
  ["skutečná délka",{}," ".repeat(300000)+"{}",413],
  ["chybí původ",{Origin:""},"{}",403],
]) test("2.5 kontrola POST před čtením dat – " + label, async () => {
  const r = await worker.fetch(new Request("http://localhost/api/reject",{
    method:"POST",headers:{Origin:"http://localhost","Sec-Fetch-Site":"same-origin","Content-Type":"application/json","X-Dev-Email":email,...headers},body
  }),{DEV_MODE:"1"},{});
  assert.equal(r.status,status);
});
