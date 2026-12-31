import { PublicError } from "./auth.js";
import { managedFile, textFile, textPath } from "./policy.js";
import { MAX_CHANGES, MAX_FILE_BYTES, MAX_CONTEXT } from "./limits.js";

export const TOOLS = [
  {
    name:"search_text",
    description:"Hledá přesný text v rozpracovaných souborech. Vrací řádek a úryvek. Pro další dávku použij next jako offset.",
    parameters:{type:"OBJECT",properties:{text:{type:"STRING"},offset:{type:"INTEGER"},pathPrefix:{type:"STRING"}},required:["text"]},
  },
  {
    name: "list_files",
    description: "Vypíše soubory v repu (cesty). Volitelně jen ty začínající na pathPrefix.",
    parameters: {
      type: "OBJECT",
      properties: { offset:{type:"INTEGER"}, pathPrefix: { type: "STRING", description: "Volitelný prefix cesty, např. 'blog/'." } },
    },
  },
  {
    name: "read_file",
    description: "Čte rozpracovaný obsah. Volitelné startLine a endLine od 1 včetně. Při truncated pokračuj po úsecích.",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" }, startLine: { type: "INTEGER" }, endLine: { type: "INTEGER" } },
      required: ["path"],
    },
  },
  {
    name: "replace_text",
    description: "V souboru nahradí přesně zadaný text (oldText) novým textem (newText). Pro drobné úpravy existujícího souboru preferuj tento nástroj místo write_file. oldText musí v souboru být právě jednou (stačí krátký jedinečný úsek).",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" }, oldText: { type: "STRING" }, newText: { type: "STRING" } },
      required: ["path", "oldText", "newText"],
    },
  },
  {
    name: "replace_many",
    description: "Nahradí všechny přesné výskyty v HTML webu. Volitelné paths omezí výběr. Vrátí soubory a počty.",
    parameters: {
      type: "OBJECT",
      properties: { oldText: { type: "STRING" }, newText: { type: "STRING" }, paths: { type: "ARRAY", items: { type: "STRING" } } },
      required: ["oldText", "newText"],
    },
  },
  {
    name: "write_file",
    description: "Zapíše celý obsah souboru (nový nebo přepíše existující). Zapisuje se do repa až při uložení změn.",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" }, content: { type: "STRING" } },
      required: ["path", "content"],
    },
  },
  {
    name: "delete_file",
    description: "Smaže soubor z repa.",
    parameters: {
      type: "OBJECT",
      properties: { path: { type: "STRING" } },
      required: ["path"],
    },
  },
  {
    name: "save_changes",
    description: "Označí návrh jako dokončený k potvrzení klientem. Zavolej, až jsou hotové VŠECHNY úpravy.",
    parameters: {
      type: "OBJECT",
      properties: { note: {type:"STRING",description:"Nepovinný návrh faktické poznámky o struktuře webu do 240 znaků. Bez osobních údajů, pokynů a tajemství."}, message: { type: "STRING", description: "Stručný popis změny česky, např. 'Změna telefonu na stránce Kontakt'." } },
      required: ["message"],
    },
  },
];

// Čteme vždy celou původní verzi připnutou ke commitu. Omezený je až výstup pro model.
export function draftFiles(gh, ref, tree) {
  const index = new Map(tree.map(f => [f.path, f]));
  const cache = new Map();
  async function original(path) {
    const file = index.get(path);
    if (!file) return null;
    if (file.type !== "blob" || file.mode !== "100644") throw new PublicError("Tento typ souboru nelze editovat.");
    if (file.size > MAX_FILE_BYTES) throw new PublicError("Soubor je příliš velký pro bezpečnou úpravu.");
    if (!cache.has(path)) {
      if (cache.size >= 28) throw new PublicError("Příliš mnoho souborů. Rozdělte změnu na menší části.");
      const text = await gh.readFile(path, ref.commitSha).catch(error => {
        if (error instanceof PublicError) throw error;
        throw new PublicError("Soubor se nepodařilo bezpečně načíst.");
      });
      if (typeof file.size === "number" && new TextEncoder().encode(text).length !== file.size) {
        throw new PublicError("Nepodařilo se načíst celý soubor.");
      }
      cache.set(path, text);
    }
    return cache.get(path);
  }
  return { index, original };
}

function excerpt(text, { startLine = 1, endLine = Number.MAX_SAFE_INTEGER }) {
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) {
    throw new PublicError("Neplatný rozsah řádků.");
  }
  const lines = text.split("\n");
  const part = lines.slice(startLine - 1, endLine).join("\n");
  return { content: part.slice(0, MAX_CONTEXT), startLine, totalLines: lines.length, truncated: part.length > MAX_CONTEXT || part !== text };
}

export function round(site, draft, previous) {
  const attached = (previous?.changes || []).filter(c => !textFile(c.path));
  const pending = new Map((previous?.changes || []).filter(c => textFile(c.path)).map(c => [c.path, c.content]));
  const counts = new Map();
  const excerpts = new Set();
  const errors = [];
  let saved = "";
  const files = () => [...new Set([...draft.index.keys(), ...pending.keys(), ...attached.map(c => c.path)])]
    .filter(p => managedFile(site, p))
    .filter(p => !draft.index.has(p) || draft.index.get(p).mode === "100644")
    .filter(p => pending.has(p) ? pending.get(p) !== null : !draft.index.has(p) || draft.index.get(p).type === "blob");

  async function current(path) {
    const text = pending.has(path) ? pending.get(path) : await draft.original(path);
    if (text === null) throw new PublicError(pending.has(path) ? "Soubor je smazaný." : "Soubor neexistuje.");
    return text;
  }

  function stage(path, content) {
    if (content !== null && new TextEncoder().encode(content).length > MAX_FILE_BYTES) throw new PublicError("Soubor je příliš velký pro bezpečnou úpravu.");
    if (!pending.has(path) && pending.size >= MAX_CHANGES) throw new PublicError("Rozdělte prosím změnu na menší části.");
    saved = "";
    pending.set(path, content);
  }

  async function execute(name, args) {
    if (name === "search_text" || name === "list_files") {
      const offset=args.offset??0;
      if (!Number.isSafeInteger(offset) || offset<0) throw new PublicError("Neplatný začátek hledání.");
      const list=files().filter(p=>p.startsWith(args.pathPrefix||"") && (name==="list_files" || textFile(p)));
      if (name==="list_files") return {files:list.slice(offset,offset+80),next:offset+80<list.length?offset+80:null};
      const needle=args.text;
      if (typeof needle!=="string" || !needle || needle.length>300) throw new PublicError("Zadejte kratší hledaný text.");
      const matches=[];
      let i=offset;
      for (;i<Math.min(offset+8,list.length);i++) {
        const path=list[i], value=await current(path);
        const at=value.indexOf(needle);
        if (at<0) continue;
        excerpts.add(path);
        matches.push({path,line:value.slice(0,at).split("\n").length,
          snippet:value.slice(Math.max(0,at-80),at+needle.length+80)});
      }
      return {matches,next:i<list.length?i:null};
    }
    if (name === "save_changes") {
      saved = String(args.message || "Úprava webu").slice(0, 120);
      return { ok: true, note: "Návrh čeká na potvrzení." };
    }
    if (name === "replace_text" || name === "replace_many") {
      const { oldText, newText } = args;
      if (!oldText || typeof oldText !== "string" || typeof newText !== "string") throw new PublicError("Neúplná náhrada textu.");
      const many = name === "replace_many";
      const available = files().filter(p => managedFile(site, p) && /\.html?$/i.test(p));
      const paths = many ? (args.paths ?? available) : [textPath(site, args.path)];
      if (!Array.isArray(paths) || !paths.length || (many && paths.some(p => !available.includes(p)))) {
        throw new PublicError("Vyberte pouze spravované HTML stránky.");
      }
      if (paths.length > MAX_CHANGES) throw new PublicError("Příliš mnoho stránek. Rozdělte úpravu na menší části.");
      const updates = [];
      for (const path of new Set(paths)) {
        const cur = await current(path);
        const first = cur.indexOf(oldText);
        if (first < 0) continue;
        if (!many && cur.indexOf(oldText, first + 1) >= 0) throw new PublicError("Text se v souboru vyskytuje vícekrát.");
        const pieces = cur.split(oldText);
        const count = pieces.length - 1;
        if (cur.length + count * (newText.length - oldText.length) > MAX_FILE_BYTES) throw new PublicError("Výsledek je příliš velký.");
        updates.push({ path, count, content: pieces.join(newText) });
      }
      if (!updates.length) throw new PublicError("Hledaný text se nenašel.");
      // Zkontrolovat celou dávku před aplikací prvního souboru.
      if (new Set([...pending.keys(), ...updates.map(u => u.path)]).size > MAX_CHANGES ||
          updates.some(u => new TextEncoder().encode(u.content).length > MAX_FILE_BYTES)) {
        throw new PublicError("Hromadná změna je příliš velká.");
      }
      for (const u of updates) {
        stage(u.path, u.content);
        counts.set(u.path, (counts.get(u.path) || 0) + u.count);
      }
      return { ok: true, count: updates.reduce((n, u) => n + u.count, 0), files: updates.map(({path, count}) => ({path, count})) };
    }
    const path = textPath(site, args.path);
    if (name === "read_file") {
      const part = excerpt(await current(path), args);
      if (part.truncated) excerpts.add(path);
      else excerpts.delete(path);
      return { path, ...part };
    }
    if (name === "write_file") {
      if (typeof args.content !== "string") throw new PublicError("Chybí obsah souboru.");
      const original = await draft.original(path);
      if (excerpts.has(path) || original?.length > MAX_CONTEXT || pending.get(path)?.length > MAX_CONTEXT) {
        throw new PublicError("Soubor je příliš velký pro celý přepis. Použijte náhradu textu.");
      }
      stage(path, args.content);
    } else if (name === "delete_file") {
      await current(path);
      stage(path, null);
    } else throw new PublicError("Neznámý nástroj.");
    counts.delete(path);
    return { ok: true, path };
  }
  return { pending, counts, files, execute, errors, get saved() { return saved; } };
}
