const el=id=>document.getElementById(id);
const status=message=>el("status").textContent=message;
const field=(form,key)=>el(form).elements.namedItem(key);
const lists=["webDirs","webFiles","checkTexts","extensions"];
const defaults={branch:"main",workflow:"deploy-ftp.yml",uploadDir:"assets",webDirs:["","assets"],webFiles:[],
  extensions:["html","css","jpg","jpeg","png","webp","pdf"],checkTexts:[],dailyBudget:500,dailyNeurons:10000};
let data;
function add(parent,tag,text) {
  const node=document.createElement(tag);
  node.textContent=text;
  parent.append(node);
  return node;
}
async function request(path="",body) {
  const r=await fetch("/api/admin"+path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{});
  const result=await r.json();
  if (!r.ok) throw Error(result.error||"Přístup odepřen.");
  return result;
}
function action(fn) {
  return async event=>{
    event?.preventDefault();
    try { await fn(); } catch(e) { status(e.message); }
  };
}
function editSite() {
  const id=el("sites").value;
  const row=data.sites.find(s=>s.id===id);
  const c=row?JSON.parse(row.config):defaults;
  el("site").reset();
  field("site","id").readOnly=!!id;
  field("site","id").value=id;
  field("site","workflow").value=c.workflow||"";
  field("site","enabled").checked=!!row?.enabled;
  field("site","readonly").checked=!!c.readonly;
  for (const [k,v] of Object.entries(c)) {
    if (k==="readonly" || k==="models" || !field("site",k)) continue;
    field("site",k).value=lists.includes(k)?v.map(x=>x||".").join("\n"):v;
  }
  el("models").replaceChildren();
  add(el("models"),"legend","Povolené modely");
  for (const name of data.models) {
    const label=add(el("models"),"label",name);
    const box=document.createElement("input");
    Object.assign(box,{type:"checkbox",name:"models",value:name,checked:!!c.models?.includes(name)});
    label.prepend(box);
  }
  el("result").textContent=el("yaml").textContent="";
}
function siteBody(kind) {
  const form=new FormData(el("site"));
  const {id,enabled,...config}=Object.fromEntries(form);
  config.models=form.getAll("models");
  config.readonly=form.has("readonly");
  for (const k of lists) config[k]=config[k].split("\n").map(x=>x.trim()).filter(Boolean).map(x=>x==="."?"":x);
  for (const k of ["dailyBudget","dailyNeurons"]) config[k]=Number(config[k]);
  return {kind,id,enabled:!!enabled,config};
}
function editUser() {
  const id=el("users").value;
  field("user","id").value=id;
  field("user","id").readOnly=!!id;
  field("user","enabled").checked=!!data.users.find(u=>u.email===id)?.enabled;
  el("roles").replaceChildren();
  for (const site of data.sites) {
    const select=add(add(el("roles"),"label",site.id),"select","");
    select.dataset.site=site.id;
    for (const [role,name] of Object.entries({"":"Bez přístupu",admin:"Správce webu",editor:"Editor",review:"Editor se schvalováním"}))
      select.add(new Option(name,role));
    select.value=data.roles.find(r=>r.site===site.id && r.email===id)?.role||"";
  }
}
function historyPage(rows,query) {
  el("audit").replaceChildren();
  for (const r of rows) add(el("audit"),"article",[new Date(r.ts).toLocaleString("cs"),r.actor,r.action,r.target,r.previous,"→",r.current].join(" "));
  el("export").href="/api/admin?csv&"+query;
  el("next").hidden=rows.length<100;
  el("next").onclick=action(()=>filter(rows.at(-1).id));
}
async function filter(before="") {
  const query=new URLSearchParams({target:field("filter","target").value,before});
  historyPage((await request("?"+query)).audit,query);
}
async function load() {
  data=await request();
  el("panel").hidden=false;
  el("sites").replaceChildren(new Option("Nový web",""));
  el("users").replaceChildren(new Option("Nový uživatel",""));
  el("inbox").hidden=!data.tickets.length;
  el("tickets").replaceChildren();
  document.title=(data.tickets.length?"("+data.tickets.length+") ":"")+"Správa účtu";
  for (const ticket of data.tickets) {
    const card=add(el("tickets"),"article",ticket.site+" · "+ticket.author+" · "+new Date(ticket.ts).toLocaleString("cs"));
    add(card,"p",ticket.message);
    add(card,"button","Vyřešeno").onclick=action(()=>save({kind:"resolve",id:ticket.id}));
  }
  el("health").replaceChildren();
  for (const u of data.users) if (!u.owner) el("users").add(new Option(u.email,u.email));
  for (const s of data.sites) {
    el("sites").add(new Option(s.id,s.id));
    const u=data.usage.find(x=>x.site===s.id);
    const card=add(el("health"),"article","");
    add(card,"strong",s.id+(s.enabled?"":" · vypnuto"));
    add(card,"div",Math.ceil(u?.neurons||0)+" neuronů · "+(u?.errors||0)+" chyb AI");
    for (const kind of ["deploy","monitor"]) {
      const row=data.health.find(x=>x.site===s.id && x.kind===kind);
      add(card,"div",(kind==="deploy"?"Nasazení":"Kontrola")+" · "+(row?
        new Date(row.ts).toLocaleString("cs")+" · "+row.result+ (kind==="monitor" && Date.now()-row.ts>36*3600000?" · kontrola chybí":""):"zatím bez údajů"));
    }
  }
  field("system","readonly").checked=!!data.system.readonly;
  field("system","message").value=data.system.message||"";
  el("filter").reset();
  historyPage(data.audit,"");
  editSite();
  editUser();
  status("Načteno");
}
async function save(body) {
  await request("",body);
  await load();
  status("Uloženo");
}
el("sites").onchange=editSite;
el("users").onchange=editUser;
el("filter").onsubmit=action(()=>filter());
el("site").onsubmit=action(()=>save(siteBody("site")));
el("system").onsubmit=action(()=>save({kind:"system",readonly:field("system","readonly").checked,message:field("system","message").value}));
el("user").onsubmit=action(()=>save({kind:"user",id:field("user","id").value.trim().toLowerCase(),enabled:field("user","enabled").checked,
  roles:Object.fromEntries([...el("roles").querySelectorAll("select")].filter(x=>x.value).map(x=>[x.dataset.site,x.value]))}));
el("inspect").onclick=action(async()=>{
  el("result").textContent="Kontroluji…";
  const r=await request("",siteBody("inspect"));
  el("result").textContent="Repo "+(r.repo?"dostupné":"nedostupné")+", workflow "+(r.workflow?"aktivní":"chybí nebo je nepřístupné")+", HTTP "+r.live+". "+r.manual;
});
el("generate").onclick=action(async()=>{
  const {workflow,branch}=siteBody("site").config;
  if (!["deploy-ftp.yml","deploy-cf.yml"].includes(workflow) || !/^[\w./-]+$/.test(branch)) throw Error("Vyberte šablonu a platnou větev.");
  const r=await fetch("/workflows/"+workflow);
  if (!r.ok) throw Error("Šablona není dostupná.");
  el("yaml").textContent=(await r.text()).replace("branches: [main]","branches: ['"+branch+"']");
});
action(load)();
