import {execFileSync} from "node:child_process";
import {readFileSync,readdirSync} from "node:fs";
for (const dir of ["src","public","test","evals","scripts","templates","templates/private",".github/workflows"]) {
  for (const name of readdirSync(dir)) {
    const file=dir+"/"+name;
    if (name.endsWith(".js")) {
      execFileSync(process.execPath,["--check",file],{stdio:"inherit"});
      if (/^(?:.*[ \t]+|.*\bdebugger;)$/m.test(readFileSync(file,"utf8"))) throw Error(file);
    }
    if (name.endsWith(".yml") && /^\s*-?\s*uses:\s*(?!\s*[^\s]+@[a-f0-9]{40}\b)/m.test(readFileSync(file,"utf8"))) throw Error("Nepřipnutá akce "+file);
  }
}
