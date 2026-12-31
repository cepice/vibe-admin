// Konfigurace adminu: weby a uživatelé (e-mail → seznam webů, které smí spravovat).
// GitHub token je v secretu GH_TOKEN (fine-grained, jen na tato repa, Contents: Read and write, Actions: Read).
//
// Pro každý web:
//   name       – název v adminu
//   url        – živá adresa webu (odkaz v hlavičce + kontrola po nasazení)
//   repo       – GitHub repo s obsahem webu (owner/nazev)
//   branch     – větev s nasazeným obsahem (obvykle main)
//   webDirs    – spravované složky pro všechny operace ("" jen kořen)
//   webFiles   – jednotlivé soubory mimo HTML spravované v kořeni
//   workflow   – volitelný název souboru nasazovacího workflow
//   uploadDir  – kam ukládat nahrané soubory (vzhledem ke kořeni repa)
//   checkTexts – texty, které musí být po nasazení na živém webu (kontrola)
//   rules      – instrukce pro AI (struktura webu, co neupravovat…)

export const SITES = {
  demo: {
    name: "Můj web",
    url: "https://example.cz",
    repo: "tvuj-ucet/demo-web",
    branch: "main",
    extensions: ["html", "htm", "css", "js", "mjs", "jpg", "jpeg", "png", "webp", "avif", "gif", "ico", "pdf", "woff", "woff2", "ttf"],
    dailyNeurons: 10000, // Místní odhad, celková bezplatná kvóta je společná pro účet.
    dailyBudget: 500, // Počet náročných požadavků za den UTC, nula vypne operace.
    webDirs: ["", "assets", "css", "js", "images", "blog"],
    webFiles: ["style.css", "styles.css", "app.js", "script.js", "favicon.ico"],
    uploadDir: "assets",
    checkTexts: ["Můj web"],
    rules:
      "Web je statický (index.html, style.css). Neupravuj .htaccess ani soubory v assets/, pokud to klient výslovně nechce.",
  },
};

// Kdo se smí přihlásit a které weby uvidí.
// E-maily musí být zároveň povolené v Cloudflare Access policy pro admin doménu.
export const USERS = {
  "admin@example.cz": ["demo"],
};
