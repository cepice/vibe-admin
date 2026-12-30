# Vibe admin

**AI správce statických webů pro netechnické klienty.** Jeden malý Cloudflare Worker, přes který klient po přihlášení Googlem napíše česky, co chce na webu změnit – AI upraví soubory v GitHub repu, GitHub Action změnu nahraje na běžný FTP hosting (nebo Cloudflare) a admin ověří, že je změna živě.

Bez CMS, bez buildu, bez instalace u klienta. Klient nevidí GitHub, FTP ani tokeny – jen chat, náhled webu a historii změn.

```
klient (prohlížeč / PWA)
   │  Google login (Cloudflare Access)
   ▼
Cloudflare Worker "vibe-admin"  ──►  AI (Gemini / Workers AI / vlastní klíč)
   │  Git Data API (fine-grained token)
   ▼
GitHub repo webu  ──►  GitHub Action  ──►  hosting (FTP/FTPS nebo Cloudflare)
```

## Funkce

- **Multi-web admin** – jeden Worker pro víc webů; po přihlášení Googlem vidí uživatel jen weby, které mu v `src/config.js` patří (`USERS`).
- **Chat s AI** – česky, s proudícím průběhem („Čtu index.html…“, „Upravuji…“), časomírou a odhadem doby úpravy z historie.
- **Potvrzení před uložením** – AI změny nejdřív ukáže jako návrh (soubory, +/− řádky, barevný náhled) a commitne až po kliknutí na **Potvrdit**.
- **Historie změn a návrat** – seznam commitů ze repa; tlačítko „Vrátit web sem“ (nový commit s obnovou spravovaných cest).
- **Zálohy** – štítek verze (git tag) jedním kliknutím, přehled záloh, „Vrátit web sem“ i u zálohy, stažení ZIPu (aktuální web i libovolná záloha).
- **Náhled webu s výběrem prvku** – náhled ze stejné domény (servírovaný z repa, bez zásahu do hostingu); klik na prvek vloží do chatu jeho HTML snippet, soubor a CSS selektor – AI pak přesně ví, co měnit.
- **Nahrávání souborů** – sponka v chatu: obrázek/PDF (max 5 MB) se commitne do repa a AI ho může vložit do HTML.
- **Kontrola po nasazení** – prohlížeč se krátkými dotazy ptá na stav nasazovacího workflow. Worker porovná změněné soubory včetně nového textu se stejnou verzí na GitHubu a zkontroluje i klíčové texty na úvodní stránce.
- **Zdraví modelů** – jednou za čas na pozadí otestuje dostupné Gemini a Workers AI modely (dostupný / limit / vytížený) a řadí je podle toho; nové lepší modely se chytnou samy. V Nastavení je přehled a tlačítko „Zkontrolovat teď“.
- **Vlastní model a API klíč** – v Nastavení lze zvolit preferovaný model nebo zadat vlastní klíč (Google Gemini, OpenAI, Groq, OpenRouter; ukládá se jen v prohlížeči uživatele).
- **Rate limit a logy** – max 8 zpráv/min a 300/den na uživatele, poslední použití AI (e-mail, web, model, čas) v Nastavení.
- **PWA a mobil** – manifest, ikony, service worker; responzivní UI s dotykovými cíli 38–44 px.

## Co potřebuješ

- **Cloudflare účet** (free stačí): Workers, KV, D1, Workers AI (10 000 neuronů/den), Zero Trust / Access (Google login, free do 50 uživatelů).
- **GitHub účet** (free) – jedno privátní repo na každý web (nebo jedno repo s více weby) + Actions (sdílený kredit podle [aktuálního tarifu](https://docs.github.com/en/billing/concepts/product-billing/github-actions)).
- **GitHub fine-grained token** na repa webů (Contents: Read and write, Actions: Read).
- Pro bezplatný provoz v EHP používej Workers AI. [Podmínky Gemini API](https://aistudio.google.com/docs/terms) vyžadují pro klientské aplikace v EHP aktivní billing. Bez rozhodnutí majitele nepřidávej klíč ani přes Nastavení.
- **Hosting webu** – cokoliv s FTP/FTPS (GitHub Action to tam nahraje) nebo Cloudflare (viz `templates/deploy-cf.yml`).

## Rychlý start

### 1. Repo webu + deploy Action
Nahraj obsah statického webu do privátního repa (větev `main`). Do repa zkopíruj jednu ze šablon:
- `templates/deploy-ftp.yml` → `.github/workflows/deploy-ftp.yml` (FTP/FTPS; do GitHub Secrets přidej `FTP_HOST`, `FTP_USER`, `FTP_PASSWORD`, `FTP_DIR`),
- `templates/deploy-cf.yml` → `.github/workflows/deploy-cf.yml` (Cloudflare static assets; secret `CLOUDFLARE_API_TOKEN` = token s právem Workers Scripts: Edit).

Ověř, že push do `main` web opravdu nasadí (Actions → Run workflow / zelená fajfka).

> Tip: pro FTP použij FTPS (`protocol: ftps`, `security: strict`); kdyby server neměl platný certifikát, dej `security: loose`.

### 2. GitHub token
GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token:
- Repository access: jen repa webů,
- Permissions: **Contents: Read and write**, **Actions: Read** a Metadata read-only,
- ulož si ho pro `wrangler secret put GH_TOKEN`.

U privátních repozitářů potřebuje kontrola [běhů workflow](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository) oprávnění Actions. Při chybě 403 zkontroluj také výběr repozitářů, platnost tokenu a kvótu. Uložení změny a ověření nasazení mají samostatný výsledek.

### 3. Gemini klíč (jen po schválení billingu)
[aistudio.google.com](https://aistudio.google.com) → Get API key. Bez něj poběží jen Workers AI (pomalejší, ale zdarma).

### 4. Cloudflare Worker
```bash
npm install
npx wrangler login
npx wrangler kv namespace create ADMIN_KV     # → id
npx wrangler d1 create vibe-admin             # jen při prvním zřízení
```
V soukromé konfiguraci Wrangleru doplň následující hodnoty. Do veřejného repa je nikdy neukládej.
- `account_id` (uvidíš v `npx wrangler whoami`),
- `kv_namespaces[0].id` a `d1_databases[0].database_id` (z předchozího kroku),
- `routes` – admin adresa (doména musí být ve tvém Cloudflare účtu),
- případně `vars` (výchozí modely).

Následující příkazy jsou pro majitele po kontrole účtu a schválení nasazení. Před nasazením aplikuj [migraci D1](https://developers.cloudflare.com/d1/reference/migrations/). Při aktualizaci zachovej stávající secrets.

```bash
npx wrangler d1 migrations apply ADMIN_DB --remote
npx wrangler deploy
npx wrangler secret put GH_TOKEN          # fine-grained token z kroku 2
npx wrangler secret put GEMINI_API_KEY    # z kroku 3 (nepovinné)
```

### 5. Cloudflare Access (nutné!)
Zero Trust → Access → Applications → Add an application → **Self-hosted**:
- Application domain: admin adresa z `wrangler.jsonc`,
- Policy: Allow → Include → **Emails** (e-maily, kteří smí dovnitř),
- Identity provider: Google (Zero Trust → Settings → Authentication).

Bez Access aplikace je admin dostupný komukoliv z internetu! (API bez Access hlaviček sice vrátí 401, ale UI je vidět a přihlášení neřeší.)

### 6. Weby a uživatelé
V `src/config.js` uprav `SITES` (repo, url, uploadDir, checkTexts, rules) a `USERS` (e-mail → weby). Pak `npx wrangler deploy`.

Otevři admin adresu, přihlas se Googlem a vyzkoušej: krátký dotaz, úpravu (ukáže se návrh → Potvrdit), Historii a Náhled.

## Přidání dalšího webu
1. Repo webu + Action + FTP/Cloudflare secrets (jako v kroku 1) a ověřený deploy.
2. V `src/config.js` přidat web do `SITES` a e-maily do `USERS`.
3. Token `GH_TOKEN` musí mít mezi vybranými repy i nový web.
4. Když má web vlastní admin adresu: přidat ji do `routes` a vytvořit pro ni Access aplikaci (policy s e-maily).
5. `npx wrangler deploy`.

## Návrhy a přechod na Fázi 1

- Před přechodem dokonči nebo zamítni staré návrhy. Nová verze je kvůli chybějícím SHA nepřijme. Po přechodu obnov otevřené záložky.
- Jeden uživatel má na webu jeden návrh. Další zpráva ho upřesní. Rozpracovanou verzi lze zamítnout nebo pokračovat v chatu. Nový chat vymaže místní historii, aktivní návrh zůstává. Po změně větve včetně jiného souboru návrh zamítni a zopakuj zadání.
- [KV neposkytuje atomické změny](https://developers.cloudflare.com/kv/concepts/how-kv-works/). Tabulka `proposal_slots` v D1 proto podmíněným zápisem hlídá aktuální verzi a SHA připravovaného commitu. Bez migrace chat a návrhy bezpečně skončí chybou. D1 uchovává nejvýše jeden řádek na dvojici web a e-mail. Po hodině záznam přestane platit, metadata zůstanou do přepsání příštím návrhem. Obsah v KV vyprší po hodině. Při krátké prodlevě KV obnov stránku.
- Textové úpravy podporují UTF-8 do 512 KiB. AI čte nejvýše 48 000 jednotek UTF-16 najednou, může vybrat řádky od 1 včetně. Delší soubor upravuje přes přesnou náhradu. Hromadná náhrada pracuje až s 24 spravovanými HTML stránkami v dávce. To jsou místní ochranné meze aplikace, výkon ve Free je třeba změřit.
- Před obnovou nastav u každého webu `webDirs` podle struktury repa. Složky se procházejí včetně podsložek. Prázdný řetězec povolí jen kořen, tam se obnovuje HTML a položky `webFiles`. Platí i omezení typů v `managedFile`. Skryté cesty, symlinky a workflow se neobnovují. Zkontroluj, zda se spravované složky nepřekrývají s jiným webem.
- U vlastního workflow nastav `workflow` na jméno souboru bez složky. Jinak se hledají šablony `deploy-ftp.yml` a `deploy-cf.yml` pro danou větev, push a SHA. Prohlížeč provede nejvýše 36 dotazů, během čekání s odstupem 3 s. Po nasazení se kontrolují nejvýše tři změněné cesty na dotaz. Smazaný soubor má vrátit 404 nebo 410. Přepis adres, optimalizace obsahu či cache hostingu mohou způsobit neshodu i po úspěšném běhu. Při neúplném seznamu souborů zůstane výsledek neověřený.
- Při návratu k dřívějšímu Workeru nejdřív uzavři návrhy a počkej na expiraci starých klíčů. Vrať společně Worker i PWA a obnov záložky. Nové návrhy mají vlastní jmenný prostor. Předchozí verze D1 nepoužívá, tabulku není třeba mazat. Návrat Workeru nevrací již uložené změny klientských webů.

## Jak se uvnitř co řeší

### AI a limity zdarma
- Výchozí řetěz: vlastní klíč (Nastavení) → ruční volba modelu → zdravé Gemini modely (flash dřív než lite, podle verze) → `GEMINI_MODEL`/`GEMINI_FALLBACK` → Workers AI.
- Seznam pro UI i chat vrací server přes `/api/models` podle konfigurace a dostupných vazeb. U Gemini se zachovávají celé [části odpovědi včetně podpisů](https://aistudio.google.com/docs/thought-signatures.md?generate-content=true). Při přechodu na jiný model běží kolo znovu od posledního uloženého návrhu. Celkem má 14 kroků.
- [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) sdílí 10 000 neuronů denně. Formáty tří modelů a omezení ověření uvádí [plán](docs/ROADMAP.md).

- Když model vrátí 429, Worker si ho poznamená (denní limit → 6 h pauza, minutový → 90 s) a příště ho přeskočí.
- **Zdraví modelů** se obnovuje líně (max 1× za 12 h) při otevření adminu + ručně v Nastavení – záměrně bez cronu: Cloudflare free účet má limit 5 cron triggerů. Jeden testovací požadavek na model je spotřeba minimální.
- Workers AI modely jsou dobré na dotazy a `replace_text` (přesnou náhradu úseku), ale celý soubor přepisují nespolehlivě – proto nástroj `replace_text` preferuje prompt.

### Bezpečnost
- `GH_TOKEN`, `GEMINI_API_KEY` jsou Workers secrets – nikdy ne v repu. `.dev.vars` je v `.gitignore`.
- FTP/SFTP údaje jsou jen v GitHub Secrets daného webu; klient je nikdy nevidí.
- Worker ověřuje e-mail z hlaviček Cloudflare Access (`Cf-Access-Authenticated-User-Email` + JWT) a `USERS`; kdo není v Access policy, se na admin vůbec nedostane.
- Vlastní výběr webu se kontroluje na serveru (`pickSite`), ne jen v UI.
- Nahrané soubory: povolené typy (jpg, png, webp, avif, gif, svg, ico, pdf), max 5 MB, sanitizovaný název.
- `DEV_MODE=1` + hlavička `X-Dev-Email` je jen pro lokální testování – v produkci nikdy nenasazovat (když se nasadí, kdokoliv s touto hlavičkou předstírá e-mail; ochranu drží jen Access).
- Návrhy změn (KV) platí 1 h a jsou vázané na e-mail a web; potvrdit je může jen autor.

### Datové klíče v KV (`ADMIN_KV`)
- `rl:<email>` – rate limit (časy za poslední minutu + denní počet),
- `usage:recent` – posledních 80 použití AI (pro přehled a odhad délky),
- `draft-v1:<uuid>` – návrh změny k potvrzení (TTL 1 h),
- `ai:health` – výsledky kontroly modelů.

### API endpointy
| metoda | cesta | co dělá |
|---|---|---|
| GET | `/api/me` | e-mail, seznam webů, odhad doby úprav |
| POST | `/api/chat` | stream (NDJSON): stavy + výsledek / návrh změny |
| GET | `/api/proposal?site=` | aktuální návrh přihlášeného uživatele |
| POST | `/api/confirm`, `/api/reject` | potvrzení / zamítnutí návrhu (commit) |
| POST | `/api/upload` | nahrání souboru do repa |
| GET | `/api/history?site=` | commity (popis, datum, soubory) |
| POST | `/api/revert` | návrat webu do stavu z commitu/tagu |
| GET/POST | `/api/tags`, `/api/tag` | zálohy (git tagy) |
| GET | `/api/zip?site=&ref=` | stažení ZIPu verze |
| GET | `/api/pages`, `/api/preview/<site>/<path>` | náhled webu z repa |
| POST | `/api/verify` | kontrola živého webu po nasazení |
| GET/POST | `/api/models`, `/api/models/refresh` | zdraví modelů |
| GET | `/api/usage` | poslední použití AI |

## Struktura projektu
```
src/config.js       weby + uživatelé (jediná věc, kterou měníš při přidání webu)
src/index.js        Worker: auth, chat, AI providery, GitHub, historie, KV
src/proposals.js    verze a potvrzení návrhů
migrations/         postupné změny D1
test/               izolované regresní testy
public/             UI (chat, historie, náhled, nastavení) + PWA (manifest, SW, ikony)
templates/          šablony GitHub Actions (FTP/FTPS, Cloudflare)
wrangler.jsonc      konfigurace Workeru (routes, KV, D1, AI binding, výchozí modely)
```

## Lokální vývoj

Použij Node.js 24 se zabudovaným testovacím modulem a SQLite. Testy používají dočasnou databázi v paměti, ukázkový web a simulované odpovědi služeb. Nepotřebují klíče.

```bash
npm ci
npm test
npx wrangler d1 migrations apply ADMIN_DB --local
npx wrangler deploy --dry-run
npm run dev
```

DEV_MODE používej pouze při lokálním vývoji bez provozních klíčů. Nikdy jej nenasazuj.

## Omezení
- Statické weby bez buildu (HTML/CSS/JS). Weby s buildem by potřebovaly krok buildu v Action.
- AI neumí upravovat obrázky (jen je nahradit/vložit); fotku nahraješ přes sponku.
- Free kvóty Gemini/Workers AI jsou malé – při vytížení se hodí vlastní klíč nebo placený tier.
- Náhled servíruje soubory z repa (ne živý web) a přepisuje absolutní odkazy; formuláře a externí skripty se mohou chovat jinak než na produkci.

## Licence
MIT – viz [LICENSE](LICENSE).
