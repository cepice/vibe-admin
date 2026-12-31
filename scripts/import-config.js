// Jednorázově vytvoří soukromý SQL soubor pro prázdné tabulky po migraci 0004.
// Původní modul spouštíme jen lokálně. Použijte vlastní důvěryhodnou kopii.
import {writeFileSync} from "node:fs";
import {resolve,relative} from "node:path";
import {pathToFileURL} from "node:url";

const [source,destination]=process.argv.slice(2);
if (!source || !destination || !relative(process.cwd(),resolve(destination)).startsWith("../"))
  throw Error("Zadejte původní modul a novou cestu mimo repozitář.");
const {SITES,USERS,SITE_ADMINS={},OWNER}=await import(pathToFileURL(resolve(source)));
const mail=email=>typeof email==="string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email===email.trim().toLowerCase();
if (!mail(OWNER)) throw Error("V soukromém modulu nastavte OWNER malými písmeny.");
const q=value=>"'"+String(value).replaceAll("'","''")+"'";
const sql=[];
for (const [site,c] of Object.entries(SITES)) {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(site)) throw Error("Zkontrolujte identifikátor webu.");
  const config={models:[],readonly:false,...c};
  sql.push("INSERT INTO sites VALUES ("+q(site)+",1,"+q(JSON.stringify(config))+");");
}
for (const email of new Set([OWNER,...Object.keys(USERS)])) {
  if (!mail(email)) throw Error("Zkontrolujte e-maily a malá písmena.");
  sql.push("INSERT INTO users(email,owner) VALUES ("+q(email)+","+Number(email===OWNER)+");");
  for (const id of USERS[email]||[]) {
    if (!Object.hasOwn(SITES,id)) throw Error("Členství odkazuje na neznámý web.");
    const role=SITE_ADMINS[id]?.includes(email)?"admin":"editor";
    sql.push("INSERT INTO memberships VALUES ("+[email,id,role].map(q).join(",")+");");
  }
}
writeFileSync(destination,sql.join("\n")+"\n",{flag:"wx",mode:0o600});
