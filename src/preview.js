import { managedFile } from "./policy.js";

const mime = {
  html:"text/html", htm:"text/html", css:"text/css", jpg:"image/jpeg", jpeg:"image/jpeg",
  png:"image/png", webp:"image/webp", avif:"image/avif", gif:"image/gif", ico:"image/x-icon",
  woff:"font/woff", woff2:"font/woff2", ttf:"font/ttf",
};
const sandbox = "sandbox allow-scripts; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
export function secureResponse(url, response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Permissions-Policy", url.pathname==="/" || url.pathname==="/index.html" ? "camera=(), microphone=(self), geolocation=()" : "camera=(), microphone=(), geolocation=()");
  headers.set("Strict-Transport-Security", "max-age=31536000");
  if (url.pathname.startsWith("/api/preview/")) {
    if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", sandbox);
    headers.set("X-Robots-Tag", "noindex");
  } else if (!headers.has("Content-Security-Policy")) {
    headers.set("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data: blob:");
  }
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {status:response.status, headers});
}

export async function previewFile(site, path, gh, proposal, version) {
  const type = mime[path.split(".").pop().toLowerCase()];
  const missing = () => new Response("Soubor není v této verzi dostupný.", {status:404});
  if (!type || !managedFile(site, path) || (proposal && !["before","after"].includes(version))) return missing();
  const change = version === "after" && proposal?.changes.find(c => c.path === path);
  let body;
  if (change && "content" in change) {
    if (change.content === null) return missing();
    body = change.content;
  } else if (change?.base64) {
    if (typeof Uint8Array.fromBase64 === "function") {
      body = Uint8Array.fromBase64(change.base64);
    } else {
      // Starší prostředí bez přímého dekodéru. Nevytváříme mezilehlé pole znaků.
      const bytes = atob(change.base64);
      body = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) body[i] = bytes.charCodeAt(i);
    }
  } else {
    if (change?.restoreSha === null) return missing();
    const ref = change ? proposal.restore : proposal?.base;
    const source = await gh.rawFetch(path, ref);
    if (!source) return missing();
    body = type === "text/html" ? await source.text() : source.body;
  }
  if (type !== "text/html") return new Response(body, {headers:{"Content-Type": type}});
  const nonce = crypto.randomUUID();
  const data = JSON.stringify([body, path]).replaceAll("<", "\\u003c");
  const script = "(" + picker.toString() + ")(..." + data + ")";
  const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><body><script nonce="' +
    nonce + '">' + script + '</script>';
  return new Response(html, {headers:{
    "Content-Type":"text/html; charset=utf-8",
    "Content-Security-Policy":sandbox + "; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; img-src data:; font-src data:",
  }});
}

// Samostatná funkce běží pouze v izolovaném rámci. Přístup k API nemá.
// Z neaktivní šablony kopírujeme jen zobrazitelné prvky a vybrané atributy.
function picker(source, path) {
  const template = document.createElement("template");
  template.innerHTML = source;
  const channel = location.hash.slice(1);
  const { port1, port2 } = new MessageChannel();
  const pending = new Map();
  if (parent !== window && channel) parent.postMessage({kind:"preview", channel}, location.origin, [port2]);
  port1.onmessage = ({data}) => {
    pending.get(data.path)?.resolve(data.value);
  };
  function local(value, base) {
    try {
      const url = new URL(value, "https://preview.invalid/" + base);
      if (url.origin === "https://preview.invalid") return decodeURIComponent(url.pathname.slice(1));
    } catch {}
    return "";
  }
  function asset(file) {
    if (!file || !channel || parent === window) return Promise.resolve("");
    if (pending.has(file)) return pending.get(file).promise;
    if (pending.size >= 60) return Promise.resolve("");
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    pending.set(file, {resolve, promise});
    port1.postMessage({kind:"asset", path:file});
    return promise;
  }
  async function styles(css, base) {
    const matches = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)];
    const values = await Promise.all(matches.map(m => asset(local(m[1], base))));
    let i = 0;
    return css.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, () => 'url("' + values[i++] + '")');
  }
  const allowed = new Set(("main div header footer article section aside nav h1 h2 h3 h4 h5 h6 p br hr span strong b em i u s small sup sub a " +
    "ul ol li dl dt dd address blockquote pre code figure figcaption picture img table thead tbody tfoot tr th td caption " +
    "label button time details summary mark q abbr").split(" "));
  const originals = new WeakMap();
  function copy(node, dest) {
    if (node.nodeType === 3) { dest.append(document.createTextNode(node.data)); return; }
    if (node.nodeType !== 1) return;
    const tag = node.localName;
    if (["script","iframe","frame","object","embed","svg","math","template","noscript","title","meta","base"].includes(tag)) return;
    if (tag === "style" || tag === "link") {
      if (tag === "link" && node.getAttribute("rel") !== "stylesheet") return;
      const style = document.createElement("style");
      document.head.append(style);
      const file = tag === "link" ? local(node.getAttribute("href"),path) : path;
      const css = tag === "link" ? asset(file) : Promise.resolve(node.textContent);
      css.then(text => styles(text,file)).then(text => { style.textContent = text; });
      return;
    }
    const el = document.createElement(allowed.has(tag) ? tag : "div");
    for (const attr of ["class","id","title","alt","width","height","colspan","rowspan","style"]) {
      if (node.hasAttribute(attr)) el.setAttribute(attr, node.getAttribute(attr));
    }
    originals.set(el,node);
    if (tag === "img") {
      asset(local(node.getAttribute("src"),path)).then(data => { if (data) el.src = data; });
    }
    for (const child of node.childNodes) copy(child, el);
    dest.append(el);
  }
  document.currentScript.remove();
  for (const node of template.content.childNodes) copy(node, document.body);
  let last;
  document.addEventListener("mouseover", e => {
    if (last) last.style.removeProperty("outline");
    last = e.target;
    last.style.setProperty("outline","2px solid #2563eb","important");
  });
  document.addEventListener("click", e => {
    e.preventDefault();
    const node = originals.get(e.target);
    if (!node) return;
    const parts = [];
    for (let el=e.target; el && el !== document.body && parts.length < 5; el=el.parentElement) {
      if (el.id) { parts.unshift("#" + CSS.escape(el.id)); break; }
      const n = [...el.parentElement.children].indexOf(el) + 1;
      parts.unshift(el.localName + ":nth-child(" + n + ")");
    }
    port1.postMessage({kind:"pick", selector:parts.join(" > ").slice(0,300),
      plain:!node.children.length && node.textContent.length<=3000 ? node.textContent : null,
      snippet:node.outerHTML.slice(0,180).replace(/\s+/g," ")});
  }, true);
}
