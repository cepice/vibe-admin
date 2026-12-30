// Konfigurace adminu: weby a uživatelé (e-mail → seznam webů, které smí spravovat).
// GitHub token je v secretu GH_TOKEN (fine-grained, jen na tato repa, Contents: Read and write).
//
// Pro každý web:
//   name       – název v adminu
//   url        – živá adresa webu (odkaz v hlavičce + kontrola po nasazení)
//   repo       – GitHub repo s obsahem webu (owner/nazev)
//   branch     – větev s nasazeným obsahem (obvykle main)
//   uploadDir  – kam ukládat nahrané soubory (vzhledem ke kořeni repa)
//   checkTexts – texty, které musí být po nasazení na živém webu (kontrola)
//   rules      – instrukce pro AI (struktura webu, co neupravovat…)

export const SITES = {
  demo: {
    name: "Můj web",
    url: "https://example.cz",
    repo: "tvuj-ucet/demo-web",
    branch: "main",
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
