import { PublicError } from "./security.js";

export const textFile = path => /\.(?:html?|css|m?js|txt)$/i.test(path);
export const assetFile = path => /\.(?:png|jpe?g|gif|webp|avif|ico|pdf|woff2?|ttf)$/i.test(path);
const dangerous = /(?:^|\.)(?:php\w*|phtml|phar|cgi|pl|py|asp[x]?|jsp|shtml|htaccess|user\.ini|web\.config|git|github)(?:\.|$)/i;

export function managedFile(site, path) {
  // Nepřevádíme nejednoznačné cesty na jiný název při zápisu ani při obnově.
  if (typeof path !== "string" || path.length > 512 || path !== path.normalize("NFKC")) return false;
  const parts = path.split("/");
  if (parts.some(p => !/^[\p{L}\p{N}_-][\p{L}\p{N}\p{M} ._-]*$/u.test(p) || /[. ]$/.test(p) || dangerous.test(p))) return false;
  if (!textFile(path) && !assetFile(path)) return false;
  if (!site.extensions?.includes(path.split(".").pop().toLowerCase())) return false;
  if (parts.length === 1 && !/\.html?$/i.test(path) && !site.webFiles?.includes(path)) return false;
  return !!site.webDirs?.some(d => d ? path.startsWith(d + "/") : parts.length === 1);
}

export function textPath(site, path) {
  if (!managedFile(site, path) || !textFile(path)) throw new PublicError("Tento soubor nelze upravovat jako text.");
  return path;
}

export function checkUpload(path, base64) {
  const ext = path.split(".").pop().toLowerCase();
  if (typeof base64 !== "string" || base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) ||
      base64.length / 4 * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0) > 5 * 1024 * 1024) {
    throw new PublicError("Soubor je neplatný nebo větší než 5 MB.");
  }
  const bytes = atob(base64.slice(0, 48));
  const ok = {
    jpg: bytes.startsWith("\xff\xd8\xff"), jpeg: bytes.startsWith("\xff\xd8\xff"),
    png: bytes.startsWith("\x89PNG\r\n\x1a\n"), gif: /^GIF8[79]a/.test(bytes),
    webp: bytes.startsWith("RIFF") && bytes.slice(8,12) === "WEBP",
    avif: /^ftypavi[fs]$/.test(bytes.slice(4,12)), ico: bytes.startsWith("\0\0\x01\0"),
    pdf: bytes.startsWith("%PDF-"),
  };
  if (ok[ext] !== true) throw new PublicError("Typ souboru není podporovaný nebo obsah neodpovídá příponě.");
}

// U aktivního obsahu záměrně žádáme kontrolu i pro místní zdroje a starší značky.
// Výraz nerozhoduje o důvěryhodnosti URL. Nerozpoznanou adresu předáme správci.
function reasons(path, content) {
  if (content === null) return [];
  if (/\.m?js$/i.test(path)) return ["JavaScript včetně možného přesměrování"];
  const flags = [];
  if (/<script\b|[\s/]on[\w-]+\s*=|javascript\s*:/i.test(content)) flags.push("Skript nebo aktivní obsah");
  if (/<(?:i?frame|object|embed|portal)\b/i.test(content)) flags.push("Vložená stránka");
  if (/<form\b|(?:form)?action\s*=/i.test(content)) flags.push("Formulář nebo cíl odeslání");
  if (/http-equiv\b|<base\b|location\s*(?:[.=]|\[)|window\.open\s*\(/i.test(content)) flags.push("Možné přesměrování");
  return flags;
}

export function validateChanges(site, changes) {
  if (!changes.length || changes.length > 24) throw new PublicError("Rozdělte úpravu na menší části.");
  const risks = [];
  for (const change of changes) {
    const { path, content, base64, restoreSha } = change;
    if (!managedFile(site, path)) throw new PublicError("Soubor není pro tento web povolený.");
    if (textFile(path)) {
      if (base64 !== undefined || restoreSha !== undefined || (content !== null && typeof content !== "string")) {
        throw new PublicError("Neplatná textová změna.");
      }
      for (const reason of reasons(path, content)) risks.push(path + " – " + reason);
    } else if (base64 !== undefined && path.startsWith(site.uploadDir + "/") && change.blob === null) {
      checkUpload(path, base64);
    } else if (!("restoreSha" in change) || (restoreSha !== null && !/^[a-f0-9]{40}$/.test(restoreSha))) {
      throw new PublicError("Nepovolená změna přílohy.");
    }
  }
  return risks;
}
