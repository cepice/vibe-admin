import {PublicError} from "./auth.js";
import {github,attachment} from "./github.js";
import {textPath} from "./policy.js";
import {proposalStore} from "./proposals.js";
import {MAX_FILE_BYTES} from "./limits.js";

function requireValue(ok,reason="Zkontrolujte zadané údaje.") {
  if (!ok) throw new PublicError(reason);
}
const escapeText=value=>value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const dateOK=d=>typeof d==="string" && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d);

// Měníme pouze obsah jednoznačného prvku. Zbytek HTML se neserializuje.
export function edit(source,{kind,value,old,from,to},asset) {
  requireValue(typeof value==="string" && value.trim() && value.length<=3000);
  const text=escapeText(value.trim());
  let replacement=text;
  if (kind==="phone") {
    requireValue(/^\+?[\d ()-]{3,30}$/.test(value) && /\d/.test(value));
    replacement='<a href="tel:'+value.replace(/[ ()-]/g,"")+'">'+text+'</a>';
  } else if (kind==="email") {
    requireValue(/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(value));
    replacement='<a href="mailto:'+text+'">'+text+'</a>';
  } else if (kind==="notice") {
    requireValue(dateOK(from) && dateOK(to) && from<=to,"Vyberte platné období.");
    replacement='<time data-from="'+from+'" data-to="'+to+'">'+text+'</time>';
  } else if (kind==="gallery") replacement='<img loading="lazy" src="'+asset+'" alt="'+text+'">';
  else if (kind==="price") replacement='<a href="'+asset+'">'+text+'</a>';
  else if (kind==="text") requireValue(typeof old==="string" && old.trim() && old.length<=3000);
  else requireValue(["hours","news"].includes(kind));

  const matches=[];
  // Nepřepisujeme komentáře, skripty ani značky uvnitř atributů.
  const tokens=/<!--[\s\S]*?-->|<(script|style|textarea|title|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>|<(?:[^<>"']|"[^"]*"|'[^']*')+>/gi;
  for (const token of source.matchAll(tokens)) {
    const tag=/^<(span|p|div|section|h[1-6]|li|strong|em|a|small|address|article)\b/i.exec(token[0])?.[1];
    if (!tag) continue;
    const start=token.index+token[0].length;
    if (kind==="text") {
      const end=source.indexOf("<",start);
      if (end<0 || end-start>3000 || !source.startsWith("</"+tag+">",end)) continue;
      const raw=source.slice(start,end);
      const decoded=raw.replace(/&(amp|quot|lt|gt);/g,(_,name)=>({amp:"&",quot:'"',lt:"<",gt:">"})[name]);
      if (decoded===old) matches.push({start,end});
    } else {
      if (token[0].match(/^<\w+\s+data-vibe=(["'])([a-z]+)\1\s*>$/)?.[2]!==kind) continue;
      const end=source.indexOf("</"+tag+">",start);
      requireValue(end>=start && !source.slice(start,end).includes("<"+tag) && tag!=="a","Nepodporované vnoření značek.");
      matches.push({start:kind==="gallery"?end:start,end});
    }
  }
  requireValue(matches.length===1,"Místo není jednoznačné. Vyberte jinou stránku nebo požádejte správce o označení prvku.");
  const {start,end}=matches[0];
  return source.slice(0,start)+replacement+source.slice(end);
}

export async function quick(site,body,env,email) {
  const path=textPath(site,body.path);
  requireValue(/\.html?$/i.test(path));
  const store=proposalStore(env,site,email);
  requireValue(!await store.active(),"Nejdřív dokončete nebo zamítněte stávající návrh.");
  const gh=github(env,site);
  const head=await gh.head();
  const tree=await gh.tree(head.treeSha);
  const entry=tree.find(e=>e.path===path && e.mode==="100644" && e.type==="blob");
  requireValue(entry,"Stránka není dostupná.");
  const source=await gh.readFile(path,head.commitSha);
  const changes=[],files=[];
  let asset;
  if (["gallery","price"].includes(body.kind)) {
    const file=attachment(site,body)(tree);
    requireValue(body.kind==="price" ? /\.pdf$/.test(file) : /\.(webp|png|jpe?g)$/.test(file));
    changes.push({path:file,base64:body.data,blob:null});
    files.push({path:file,binary:true,status:"new"});
    asset="../".repeat(path.split("/").length-1)+file.split("/").map(encodeURIComponent).join("/");
  }
  const content=edit(source,body,asset);
  requireValue(content!==source,"Obsah už odpovídá zadání.");
  requireValue(new TextEncoder().encode(content).length<=MAX_FILE_BYTES,"Výsledek je příliš velký.");
  changes.unshift({path,content,blob:entry.sha});
  files.unshift({path,status:"changed"});
  const id=crypto.randomUUID();
  const view={id,files,message:"Rychlá úprava · "+path,incomplete:false};
  await store.save(null,{id,base:head.commitSha,branch:head.branch,repo:site.repo,changes,view});
  return {proposal:view};
}
