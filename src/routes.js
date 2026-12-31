import {learning,monthly} from "./learning.js";
import {ticket,publishDue,report} from "./client.js";
import {quick} from "./quick.js";
import { management, monitor, logTag, recordHealth } from "./management.js";
import { serviceRequest, authenticate, checkBudget, failure, isAdmin, postBody, PublicError } from "./auth.js";
import { textPath } from "./policy.js";
import { previewFile } from "./preview.js";
import { proposalStore } from "./proposals.js";
import { github, createBackup, verifyDeploy, listHistory, listPages, revertTo, uploadFile } from "./github.js";
import { chat, catalog, getModelHealth, refreshModelHealth } from "./ai.js";
import { rateGate, logUsage, getUsage, etaFor, neuronBudget, startMeter } from "./store.js";
import { json } from "./http.js";

export async function route(request, env, url) {
  if (url.pathname==="/api/monitor") {
    if (!await serviceRequest(request,env)) throw new PublicError("Přístup odepřen.",403);
    const payload=await postBody(request,url,true);
    if (payload.monthly===true && typeof payload.site==="string") return json(await monthly(env.ADMIN_DB,payload.site));
    if (payload.publish===true) return json(await publishDue(env,payload.site));
    return monitor(env,payload);
  }
  const user = await authenticate(request, env);
  if (!user) return json({ error: "Nepřihlášeno" }, 401);
  const post = request.method === "POST";
  const body = post ? await postBody(request, url) : null;
  if (url.pathname === "/api/admin" && (post || request.method==="GET")) return management(env,user,body,url);
  if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
  if (post || url.pathname === "/api/zip") {
    const site = pickSite(user, post ? body.site : url.searchParams.get("site"));
    if (!site) return json({ error: "Neznámý web" }, 403);
    if (post && (user.system.readonly || site.readonly) && url.pathname!=="/api/verify") throw new PublicError("Probíhá údržba. Web je jen pro čtení.",423);
    await checkBudget(env, site, url.pathname.slice(5));
    if (post && ["/api/note","/api/feedback"].includes(url.pathname))
      return json(await learning(env,site,user.email,{...body,action:url.pathname.slice(5)}));
    if (post && url.pathname==="/api/due") return json(await publishDue(env,site.id,user.email,body.id));
    if (post && url.pathname==="/api/ticket") return json(await ticket(env,site,user.email,body.message));
    if (post && url.pathname==="/api/plan") return json(await proposalStore(env,site,user.email).plan(body.id,body.mode,body.due));
    if (post && url.pathname==="/api/quick") return json(await quick(site,body,env,user.email));
  }

  if (url.pathname==="/api/learning" && request.method==="GET") {
    const site=pickSite(user,url.searchParams.get("site"));
    if (!site) throw new PublicError("Neznámý web",403);
    return json(await learning(env,site,user.email));
  }
  if (url.pathname==="/api/report" && request.method==="GET") {
    const site=pickSite(user,url.searchParams.get("site"));
    if (!site) throw new PublicError("Neznámý web",403);
    return json(await report(env,site,url.searchParams.get("month")));
  }

  if (url.pathname === "/api/me" && request.method === "GET") {
    const usage = await getUsage(env, user.sites, 80);
    const eta = {};
    for (const s of user.sites) eta[s.id] = etaFor(usage, s.id);
    return json({
      email: user.email,
      scheduling:env.SCHEDULE_ENABLED==="1",owner:user.owner,message:user.system.message,readonly:user.system.readonly,
      geminiEnabled: env.GEMINI_BILLING_CONFIRMED === "1",
      sites: user.sites.map((s) => ({ id: s.id, name: s.name, url: s.url, readonly: s.readonly, admin: isAdmin(env, s.id, user.email) })),
      eta,
    });
  }

  if (url.pathname === "/api/models" && request.method === "GET") {
    const health = (await getModelHealth(env)) || { checkedAt: 0, gemini: [], workersAi: [] };
    const site=pickSite(user,url.searchParams.get("site"));
    const data=catalog(env,health);
    if (site?.models?.length) data.models=data.models.filter(m=>site.models.includes(m));
    return json(data);
  }

  if (url.pathname === "/api/models/refresh" && request.method === "POST") {
    const site=pickSite(user,body.site);
    await startMeter(env,site);
    const health = await refreshModelHealth(env,site);
    const data=catalog(env,health);
    if (site.models?.length) data.models=data.models.filter(m=>site.models.includes(m));
    return json(data);
  }

  if (url.pathname === "/api/chat" && request.method === "POST") {
    if (!body || typeof body.message !== "string" || !body.message.trim()) {
      return json({ error: "Neplatný požadavek" }, 400);
    }
    const site = pickSite(user, body.site);
    if (!site) return json({ error: "Neznámý web" }, 403);
    const gate = await rateGate(env, user.email);
    if (!gate.ok) {
      return json({ error: gate.reason === "min" ? "Příliš mnoho zpráv za sebou – zkus to prosím za minutu." : "Dnešní limit zpráv je vyčerpaný – zkus to prosím zítra." }, 429);
    }
    await startMeter(env,site);
    const t0 = Date.now();
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (obj) => { try { controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n")); } catch (e) {} };
        let model = "";
        try {
          send({ type: "status", text: "Spouštím…" });
          const result = await chat(site, body, env, user.email, (text) => send({ type: "status", text }));
          model = result.model || "";
          await logUsage(env, { site: site.id, action: "chat", model, ok: true, ms: Date.now() - t0 });
          send({ type: "result", ...result });
        } catch (err) {
          await logUsage(env, { site: site.id, action: "chat", model, ok: false, ms: Date.now() - t0 });
          send({ type: "error", ...failure(err) });
        } finally {
          try { controller.close(); } catch (e) {}
        }
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  if (url.pathname === "/api/upload" && request.method === "POST") {
    const site = body && pickSite(user, body.site);
    if (!site || !body || typeof body.filename !== "string" || typeof body.data !== "string") {
      return json({ error: "Neplatný požadavek" }, 400);
    }
    return json(await uploadFile(site, body, env, user.email));
  }

  if (url.pathname === "/api/tags" && request.method === "GET") {
    const site = pickSite(user, url.searchParams.get("site"));
    if (!site) return json({ error: "Neznámý web" }, 403);
    const gh = github(env, site);
    return json(await gh.listTags(Number(url.searchParams.get("page") ?? 1)));
  }

  if (url.pathname === "/api/tag" && request.method === "POST") {
    const site = body && pickSite(user, body.site);
    if (!site) return json({ error: "Neznámý web" }, 403);
    const result=await createBackup(site,body.label,env);
    await logTag(env,site.id,user.email,result.tag);
    return json(result);
  }

  if (url.pathname === "/api/verify" && request.method === "POST") {
    const site = body && pickSite(user, body.site);
    if (!site || !body || typeof body.sha !== "string" || !/^[0-9a-f]{7,40}$/i.test(body.sha)) {
      return json({ error: "Neplatný požadavek" }, 400);
    }
    const offset = body.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) return json({ error: "Neplatná stránka ověření." }, 400);
    const response=await verifyDeploy(site,body.sha,offset,env);
    const result=await response.clone().json();
    if (!result.pending && !result.next) {
      await env.ADMIN_DB.prepare("UPDATE health_checks SET result=?, ts=? WHERE site=? AND kind='deploy' AND substr(result,1,7)=?")
        .bind(body.sha.slice(0,7)+(result.ok?" ověřeno":" neověřeno"),Date.now(),site.id,body.sha.slice(0,7)).run();
    }
    return response;
  }

  if (url.pathname === "/api/pages" && request.method === "GET") {
    const site = pickSite(user, url.searchParams.get("site"));
    if (!site) return json({ error: "Neznámý web" }, 403);
    return json(await listPages(site, env));
  }

  if (url.pathname === "/api/proposal" && request.method === "GET") {
    const site = pickSite(user, url.searchParams.get("site"));
    if (!site) return json({ error: "Neznámý web" }, 403);
    const p = await proposalStore(env, site, user.email).active();
    return json({ proposal: p ? { ...p.view, publishing: p.publishing } : null });
  }

  if (url.pathname === "/api/approve" && post && typeof body.id === "string") {
    return json(await proposalStore(env, pickSite(user, body.site), user.email).approve(body.id));
  }

  if (["/api/diff", "/api/reviews"].includes(url.pathname) && request.method === "GET") {
    const site = pickSite(user, url.searchParams.get("site"));
    if (!site) throw new PublicError("Neznámý web", 403);
    const store = proposalStore(env, site, user.email);
    if (url.pathname === "/api/reviews") return json(await store.reviews());
    const p = await store.forView(url.searchParams.get("id"));
    const path = textPath(site, url.searchParams.get("path"));
    const change = p.changes.find(c => c.path === path);
    if (!change) throw new PublicError("Soubor není součástí návrhu.", 404);
    const before = change.blob ? await github(env, site).readFile(path, p.base) : null;
    return json({ before, after: change.content });
  }

  if (url.pathname === "/api/confirm" && request.method === "POST") {
    const site = body && pickSite(user, body.site);
    if (!site || !body || typeof body.id !== "string") return json({ error: "Neplatný požadavek" }, 400);
    const result=await proposalStore(env,site,user.email).confirm(body.id,github(env,site));
    if (result.committed) await recordHealth(env,site.id,"deploy",result.commitSha.slice(0,7)+" čeká na ověření");
    return json(result);
  }

  if (url.pathname === "/api/reject" && request.method === "POST") {
    const site = body && pickSite(user, body.site);
    if (!site || !body || typeof body.id !== "string") return json({ error: "Neplatný požadavek" }, 400);
    return json(await proposalStore(env, site, user.email).reject(body.id));
  }

  if (url.pathname === "/api/usage" && request.method === "GET") {
    const site=pickSite(user,url.searchParams.get("site"));
    return json({ usage: await getUsage(env,site?[site]:user.sites), budget:site?await neuronBudget(env,site):null });
  }

  if (url.pathname === "/api/zip" && request.method === "GET") {
    const site = pickSite(user, url.searchParams.get("site"));
    if (!site) return json({ error: "Neznámý web" }, 403);
    const refRaw = String(url.searchParams.get("ref") || "HEAD").trim();
    const ref = refRaw.replace(/[^\w.\-]/g, "").slice(0, 80) || "HEAD";
    let up = await env.budget.fetch(`https://api.github.com/repos/${site.repo}/zipball/${encodeURIComponent(ref)}`, {
      headers: { Authorization: "Bearer " + env.GH_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "vibe-admin" },
      redirect: "manual",
    });
    if (up.status === 302) {
      const target = new URL(up.headers.get("location"));
      if (target.origin !== "https://codeload.github.com") throw new PublicError("Neznámý zdroj zálohy.", 502);
      up = await env.budget.fetch(target.href, { redirect: "error" });
    }
    if (!up.ok) throw new PublicError("Zálohu se nepodařilo připravit.", 502);

    const name = (site.id + "-" + ref.replace(/[^\w.\-]/g, "_") + ".zip").slice(0, 80);
    return new Response(up.body, {
      status: 200,
      headers: { "Content-Type": "application/zip", "Content-Disposition": "attachment; filename=\"" + name + "\"", "Cache-Control": "no-store" },
    });
  }

  if (url.pathname.startsWith("/api/preview/") && request.method === "GET") {
    const parts = url.pathname.slice("/api/preview/".length).split("/");
    const siteId = decodeURIComponent(parts.shift() || "");
    const site = pickSite(user, siteId);
    if (!site) return new Response("Neznámý web", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    const rel = parts.map((p) => { try { return decodeURIComponent(p); } catch (e) { return p; } }).join("/") || "index.html";
    const p = url.searchParams.has("id")
      ? await proposalStore(env, site, user.email).forView(url.searchParams.get("id")) : null;
    return previewFile(site, rel, github(env, site), p, url.searchParams.get("version"));
  }

  if (url.pathname === "/api/history" && request.method === "GET") {
    const site = pickSite(user, url.searchParams.get("site"));
    if (!site) return json({ error: "Neznámý web" }, 403);
    return json(await listHistory(site, env));
  }

  if (url.pathname === "/api/revert" && request.method === "POST") {
    const site = body && pickSite(user, body.site);
    if (!site || !body || typeof body.sha !== "string") {
      return json({ error: "Neplatný požadavek" }, 400);
    }
    return json(await revertTo(site, body.sha, env, user.email));
  }

  return json({ error: "Nenalezeno" }, 404);
}

function pickSite(user, id) {
  if (id) return user.sites.find((s) => s.id === id) || null;
  return user.sites.length === 1 ? user.sites[0] : null;
}
