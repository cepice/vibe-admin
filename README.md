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

- **Multi-web admin** – jeden Worker pro víc webů; po přihlášení Googlem vidí uživatel jen weby, které mu patří podle členství v D1.
- **Chat s AI** – česky, s proudícím průběhem („Čtu index.html…“, „Upravuji…“), časomírou a odhadem doby úpravy z historie.
- **Návrh před uložením** ukazuje seznam souborů, rozbalitelný celý rozdíl a izolovaný náhled před a po. Rizikové změny potřebují nejdřív schválení správce, potom potvrzení autora.
- **Historie změn a návrat** ukazuje commity a umožňuje připravit návrh obnovy spravovaných cest.

- **Zálohy** – štítek verze (git tag) jedním kliknutím, přehled záloh, „Vrátit web sem“ i u zálohy, stažení ZIPu (aktuální web i libovolná záloha).
- **Náhled webu s výběrem prvku** zobrazuje soubory z repa v izolovaném rámci. Dotyk připojí k příštímu zadání úryvek HTML, stránku a selektor.
- **Nahrávání souborů** přidá obrázek nebo PDF do návrhu. V chatu pak můžeš požádat o vložení do stránky.

- **Kontrola po nasazení** – prohlížeč se krátkými dotazy ptá na stav nasazovacího workflow. Worker porovná změněné soubory včetně nového textu se stejnou verzí na GitHubu a zkontroluje i klíčové texty na úvodní stránce.
- **Nastavení AI** umožňuje zkontrolovat dostupnost modelů a vybrat vlastní model a klíč. Uložení klíče jen pro relaci je předvolené. Staré společné předvolby se při prvním přihlášení odstraní.
- **Limity a logy** zahrnují omezení chatu na 8 zpráv za minutu a 300 za den na uživatele a samostatný rozpočet webu. [Informace o údajích](public/udaje.html) jsou v Nastavení.

- **PWA a mobil** – manifest, ikony, service worker; responzivní UI s dotykovými cíli 38–44 px.

## Co potřebuješ

- **Cloudflare účet** (free stačí): Workers, D1, Workers AI (10 000 neuronů/den), Zero Trust / Access (Google login, free do 50 uživatelů).
- **GitHub účet** (free) – jedno privátní repo na každý web + Actions (sdílený kredit podle [aktuálního tarifu](https://docs.github.com/en/billing/concepts/product-billing/github-actions)).
- **GitHub fine-grained token** na repa webů (Contents: Read and write, Actions: Read).
- Pro bezplatný provoz v EHP používej Workers AI. [Podmínky Gemini API](https://aistudio.google.com/docs/terms) vyžadují pro klientské aplikace v EHP aktivní billing. Bez rozhodnutí majitele nepřidávej klíč ani přes Nastavení.
- **Hosting webu** – cokoliv s FTP/FTPS (GitHub Action to tam nahraje) nebo Cloudflare (viz `templates/deploy-cf.yml`).

## Rychlý start

### 1. Repo webu + deploy Action
Nahraj obsah statického webu do privátního repa (větev `main`). Do repa zkopíruj jednu ze šablon:
- `templates/deploy-ftp.yml` → `.github/workflows/deploy-ftp.yml` (FTP/FTPS; do GitHub Secrets přidej `FTP_HOST`, `FTP_USER`, `FTP_PASSWORD`, `FTP_DIR`),
- `templates/deploy-cf.yml` → `.github/workflows/deploy-cf.yml` (Cloudflare static assets; secrets `CLOUDFLARE_ACCOUNT_ID` a `CLOUDFLARE_API_TOKEN` = token s právem Workers Scripts: Edit).

Ověř, že push do `main` web opravdu nasadí (Actions → Run workflow / zelená fajfka).

> Pro FTP používej FTPS s platným certifikátem. Při chybě oprav ověření certifikátu na hostingu.

### 2. GitHub token
GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token:
- Repository access: jen repa webů,
- Permissions: **Contents: Read and write**, **Actions: Read** a Metadata read-only,
- ulož si ho pro `wrangler secret put GH_TOKEN`.

U privátních repozitářů potřebuje kontrola [běhů workflow](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository) oprávnění Actions. Při chybě 403 zkontroluj také výběr repozitářů, platnost tokenu a kvótu. Uložení změny a ověření nasazení mají samostatný výsledek.

### 3. Gemini klíč (jen po schválení billingu)
Výchozí Workers AI Google klíč nepotřebuje. Pouze majitel může po ověření placeného projektu v soukromé konfiguraci nastavit `GEMINI_BILLING_CONFIRMED` na řetězec `"1"`. Výchozí `"0"` blokuje přímé Gemini včetně vlastního klíče, záloh, katalogu a sond. Přepínač je prohlášení majitele. Worker neověřuje stav fakturace klíče. Před povolením prověř i projekty vlastních klíčů a [podmínky poskytovatelů](docs/BEZPECNOST.md).

### 4. Cloudflare Worker
```bash
npm install
npx wrangler login
npx wrangler d1 create vibe-admin             # jen při prvním zřízení
```
V soukromé konfiguraci Wrangleru doplň následující hodnoty. Do veřejného repa je nikdy neukládej.
- `account_id` (uvidíš v `npx wrangler whoami`),
- `d1_databases[0].database_id` (z předchozího kroku),
- `routes` – admin adresa (doména musí být ve tvém Cloudflare účtu),
- `vars.TEAM_DOMAIN` ve tvaru `https://tym.cloudflareaccess.com` bez koncového lomítka a `vars.POLICY_AUD` z nastavení Access aplikace. Pro jednu aplikaci použij řetězec, pro víc aplikací objekt podle hostitele, například `{"prvni.invalid":"aud-prvni","druhy.invalid":"aud-druhe"}`. Nepoužívej společný seznam publik pro různé aplikace.
- Přístup řídí D1. Před nasazením připrav soukromá data podle [postupu pro majitele](docs/RUNBOOK.md).
- Před prvním nasazením připrav Access a weby podle kroků 5 a 6. Zkontroluj i konkrétní informace pro klienty v `public/udaje.html`.

Následující příkazy jsou pro majitele po kontrole účtu a schválení nasazení. Před nasazením aplikuj [migraci D1](https://developers.cloudflare.com/d1/reference/migrations/). Při aktualizaci zachovej stávající secrets.

```bash
npx wrangler d1 migrations apply ADMIN_DB --remote
# Po 0004 nejprve vlož vlastníka a ověř členství podle RUNBOOK.md.
npx wrangler deploy
npx wrangler secret put GH_TOKEN          # fine-grained token z kroku 2
npx wrangler secret put GEMINI_API_KEY    # z kroku 3 (nepovinné)
```

### 5. Cloudflare Access (nutné!)
Zero Trust → Access → Applications → Add an application → **Self-hosted**:
- Application domain: admin adresa z `wrangler.jsonc`,
- Policy: Allow → Include → **Emails** (e-maily, kteří smí dovnitř),
- Identity provider: Google (Zero Trust → Settings → Authentication).

Worker ověřuje [Access JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) i před vydáním souborů aplikace. Kontroluje podpis pomocí veřejných klíčů týmu, vydavatele, publikum, expiraci a případné nbf. Čte pouze ověřený e-mail. Chybějící konfigurace nebo neplatný token znamenají HTTP 401. Zachovej `run_worker_first: true`, vypnuté `workers_dev` i `preview_urls` a Access na všech adresách.

### 6. Weby a uživatelé
Po migraci 0004 založ jediný účet majitele v D1. Podrobnosti k importu starší konfigurace, kontrolám a zálohám jsou v [provozní příručce](docs/RUNBOOK.md). Do veřejného repa nepatří údaje zákazníků. K dispozici je [návod pro klienta](docs/KLIENT.md).

## Přidání dalšího webu

1. V sekci **Správa → Weby** vyplň samostatný repozitář a živou adresu. Historie a ZIP zahrnují celé repo. Používej stálý identifikátor pro jediného zákazníka.
2. Vyber šablonu, vygeneruj ji pro správnou větev a po kontrole vlož do repa webu. Nastav secrets, přístup tokenu a ověř přístup průvodcem. Živý web se kontroluje metodou HEAD. Právo zápisu posuď u tokenu ručně.
3. Nastav povolené soubory, modely a limity, aktivuj web. Prázdný seznam modelů povolí dostupné modely a vlastní klíče, výběr omezí chat na označené serverové modely.
4. V Access povol e-mail a v panelu přiděl uživateli roli na jednotlivých webech. Změny platí při dalším požadavku bez nového nasazení. Nová adresa samotného adminu potřebuje vlastní route a Access aplikaci.

## Návrhy a přechod na Fázi 3

- Majitel nejdřív omezí přístup, zastaví nové zápisy a ověří dokončení publikací. Uzavře všechny návrhy nebo nechá vypršet hodinu platnosti. Po záloze databáze aplikuje migrace v pořadí 0001 až 0003 podle kroku 4. Migrace 0003 zneplatní staré rozpracované verze. Obsah, čítače a přehledy KV se nekopírují. Po přechodu začíná odhad AI od nuly, skutečná kvóta se tím neobnoví. Zachovej původní namespace pro případ návratu.
- Nový Worker a PWA patří k sobě. Po aktualizaci obnov karty. Při návratu znovu zastav zápisy, zkontroluj poslední commity a uzavři návrhy. Obnov Worker i PWA Fáze 2 se stejnou vazbou ADMIN_KV. Ponech rozšířené tabulky D1. Před opětovným přechodem dej starým návrhům čas vypršet. Návrat nemění historii klientských webů.

- Jeden uživatel má na webu jeden návrh. Další zpráva ho upřesní. Rozpracovanou verzi lze zamítnout nebo pokračovat v chatu. Nový chat vymaže místní historii, aktivní návrh zůstává. Po změně větve včetně jiného souboru návrh zamítni a zopakuj zadání.
- V D1 hlídá tabulka `proposals` jedinou verzi na web a autora. Části obsahu se zapisují společně v transakci. Při výpadku zůstane předchozí verze. Potvrzení i zamítnutí odstraní obsah, potvrzené SHA dovoluje opakovat dotaz po ztrátě spojení. Platnost je jedna hodina. Fyzický úklid po expiraci proběhne při dalším chatu nebo zápisu návrhu.

- Textové úpravy podporují UTF-8 do 512 KiB. AI čte nejvýše 8 000 jednotek UTF-16 najednou, může vybrat řádky od 1 včetně. Delší soubor upravuje přes přesnou náhradu. Hromadná náhrada pracuje až s 24 spravovanými HTML stránkami v dávce. To jsou místní ochranné meze aplikace, výkon ve Free je třeba změřit.
- Před přidáním webu nastav u každého webu `webDirs` podle struktury repa. Složky se procházejí včetně podsložek. Prázdný řetězec povolí jen kořen, tam se obnovuje HTML a položky `webFiles`. Platí i omezení typů v `managedFile`. Skryté cesty, symlinky a workflow se neobnovují. Zkontroluj, zda se spravované složky nepřekrývají s jiným webem.
- U vlastního workflow nastav `workflow` na jméno souboru bez složky. Jinak se hledají šablony `deploy-ftp.yml` a `deploy-cf.yml` pro danou větev, push a SHA. Prohlížeč provede nejvýše 36 dotazů, během čekání s odstupem 3 s. Po nasazení se kontrolují nejvýše tři změněné cesty na dotaz. Smazaný soubor má vrátit 404 nebo 410. Přepis adres, optimalizace obsahu či cache hostingu mohou způsobit neshodu i po úspěšném běhu. Při neúplném seznamu souborů zůstane výsledek neověřený.
- Zálohy se načítají po 12 položkách. U štítků adminu pochází datum z názvu v UTC, u ostatních může chybět. Při vytvoření se neprochází historie. Po kolizi má název náhodnou koncovku.
- Rozdíl i počty řádků se dopočítají až při rozbalení v prohlížeči. JPEG do 25 MiB prohlížeč před odesláním zkusí zmenšit na delší stranu nejvýše 1920 px, použije menší výsledek. Server vždy kontroluje velikost, formát a cestu.

## Jak se uvnitř co řeší

### AI a limity zdarma
- Standardně se použije Workers AI. Vlastní klíč a ruční volba mají přednost. Pokud majitel povolí Gemini a nastaví serverový klíč, budou modely Gemini před zálohou Workers AI.

- Seznam pro UI i chat vrací server přes `/api/models` podle konfigurace a dostupných vazeb. U Gemini se zachovávají celé [části odpovědi včetně podpisů](https://aistudio.google.com/docs/thought-signatures.md?generate-content=true). Při přechodu na jiný model běží kolo znovu od posledního uloženého návrhu. Celkem má 14 kroků.
- [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) sdílí 10 000 neuronů denně. Formáty tří modelů a omezení ověření uvádí [plán](docs/ROADMAP.md).

- Když model vrátí 429, Worker si ho poznamená (denní limit → 6 h pauza, minutový → 90 s) a příště ho přeskočí.
- Chyby modelů se vyhodnocují při chatu. Ruční kontrola má společný odstup deset minut a testuje neznámé nebo dříve chybující modely po skončení pauzy. Bez nového cronu.

- Workers AI modely jsou dobré na dotazy a `replace_text` (přesnou náhradu úseku), ale celý soubor přepisují nespolehlivě – proto nástroj `replace_text` preferuje prompt.

### Bezpečnost
- `GH_TOKEN`, `GEMINI_API_KEY` jsou Workers secrets – nikdy ne v repu. `.dev.vars` je v `.gitignore`.
- FTP/SFTP údaje jsou jen v GitHub Secrets daného webu; klient je nikdy nevidí.
- Každý POST z prohlížeče vyžaduje stejný Origin, `Sec-Fetch-Site: same-origin` a JSON do 256 KiB, u nahrávání do 7 MiB včetně base64. Prohlížeč bez těchto hlaviček zápis neprovede.
- Nahrávání do 5 MiB s jednou příponou jpg, jpeg, png, webp, avif, gif, ico nebo pdf. Ověřují se úvodní bajty a povolená cesta. SVG je zakázané. Kontrola nenahrazuje antivir. Jeden návrh smí mít do 24 souborů a 20 MiB po serializaci.
- Změny skriptů, stránek s aktivním obsahem, formuláři, rámci nebo možným přesměrováním se kontrolují konzervativně včetně starších značek. Správce otevře **Historie → Ke schválení** a zkontroluje celý rozdíl. Schválí konkrétní verzi. Autor použije **Ověřit schválení** a **Potvrdit změnu**. Úprava schválení ruší.
- Místní limity na web za kalendářní minutu jsou 8 nahrání, 3 obnovy, 3 zálohy, 3 stažení ZIP, 40 kontrol nasazení, 1 kontrola modelů, 12 zpráv a 12 potvrzení. Sdílený denní počet těchto požadavků je standardně 500 podle UTC. I neúspěšný pokus může odečíst požadavek. Tyto limity nezaručují dostupnost kvót poskytovatelů.

### Spotřeba a data

V Nastavení uvidíš odhad zbývající kvóty Workers AI na účtu a na webu. Zahrnuje pouze záznamy tohoto adminu od půlnoci UTC. `dailyNeurons` nastaví rozpočet webu. Modely sdílejí kvótu účtu. Odchylky mohou způsobit souběh, další aplikace, neúplné počty tokenů a výpadek evidence. Podrobnosti, měření a datové tabulky popisuje [Fáze 3](docs/LIMITY.md).

### API endpointy
| metoda | cesta | co dělá |
|---|---|---|
| GET/POST | `/api/admin` | správa a export CSV pro majitele |
| POST | `/api/monitor` | samostatné Access publikum a servisní token |
| GET | `/api/me` | e-mail, seznam webů, odhad doby úprav |
| POST | `/api/chat` | stream (NDJSON): stavy + výsledek / návrh změny |
| GET | `/api/proposal?site=` | aktuální návrh přihlášeného uživatele |
| POST | `/api/confirm`, `/api/reject` | potvrzení / zamítnutí návrhu (commit) |
| GET | `/api/diff?site=&id=&path=` | obě celé textové verze pro porovnání |
| GET | `/api/reviews?site=` | návrhy ke schválení pro správce webu |
| POST | `/api/approve` | souhlas správce s verzí bez zveřejnění |
| POST | `/api/upload` | přidání přílohy do návrhu |
| GET | `/api/history?site=` | commity (popis, datum, soubory) |
| POST | `/api/revert` | návrh obnovy webu z commitu/tagu |
| GET/POST | `/api/tags`, `/api/tag` | zálohy (git tagy) |
| GET | `/api/zip?site=&ref=` | stažení ZIPu verze |
| GET | `/api/pages`, `/api/preview/<site>/<path>` | náhled webu z repa |
| POST | `/api/verify` | kontrola živého webu po nasazení |
| GET/POST | `/api/models`, `/api/models/refresh` | zdraví modelů |
| GET | `/api/usage` | poslední použití AI |

## Struktura projektu
```
src/management.js   správa účtu, audit, monitoring
src/auth.js     ověření Access, POST a rozpočty
src/policy.js       povolené cesty, přílohy a rizika
src/preview.js      izolovaný náhled a výběr prvku
src/index.js        vstup Workeru a společná obsluha chyb
src/routes.js       rozhraní API a chat
src/ai.js           modely, kontext a kontroly
src/tools.js        nástroje AI a čtení souborů
src/github.js       GitHub, zálohy, historie a ověření
src/store.js        D1, spotřeba a čítače
src/budget.js       počítání síťových požadavků
src/proposals.js    verze a potvrzení návrhů
migrations/         postupné změny D1
test/               izolované regresní testy
public/             UI (chat, historie, náhled, nastavení) + PWA (manifest, SW, ikony)
templates/          šablony GitHub Actions (FTP/FTPS, Cloudflare)
wrangler.jsonc      konfigurace Workeru (routes, D1, AI binding, výchozí modely)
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

Pro lokální test dej `DEV_MODE=1` do ignorovaného souboru `.dev.vars`, použij výhradně hostitele `localhost` a pošli hlavičku `X-Dev-Email` s hodnotou z ukázkových USERS. Bez ní se nenačte ani PWA. Nikdy nenasazuj vývojový režim, nepoužívej provozní klíče. Wrangler může volat skutečné vazby. Pro izolované testy použij `npm test`.

## Omezení
- Statické weby bez buildu (HTML/CSS/JS). Weby s buildem by potřebovaly krok buildu v Action.
- AI neumí upravovat obrázky (jen je nahradit/vložit); fotku nahraješ přes sponku.
- Náhled zobrazí bezpečnou část HTML a až 60 místních zdrojů na rámec. Neprovádí skripty, neodesílá formuláře, nenačítá vzdálené služby ani SVG. Vzhled se může lišit. Přímo otevřený náhled bez nadřazeného adminu nezíská místní přílohy. PDF a fonty se v porovnání uvádějí jako přílohy.

## Licence
MIT – viz [LICENSE](LICENSE).

## Fáze 5 · klientské funkce

Po záloze a uzavření rozpracovaných publikací aplikuj migraci 0005 po 0004. Při návratu nejprve zruš všechny plány a dlouhodobé koncepty, vypni plánování a vrať Worker i PWA fáze 4. Rozšíření D1 ponech.

Rychlé akce hledají na vybrané HTML stránce právě jeden jednoduchý obal bez dalších atributů, například `<div data-vibe="phone">123</div>`. Podporované hodnoty jsou phone, email, hours, news, notice, gallery a price. Obal ponech bez vnořené stejné značky. Galerie přidává obrázek, ostatní mění obsah obalu. Pro notice přidej na web soubor templates/notice.js jako externí skript s defer. Jinak se časové omezení neuplatní. Datum se řídí místním časem návštěvníka včetně obou mezních dní. Přímá úprava kliknutím podporuje jednoduché jednoznačné textové prvky.

Dotazy najde majitel v panelu. Volitelný secret DISCORD_WEBHOOK dovolí obecné upozornění bez textu zprávy. Zapnutí plánování vyžaduje SCHEDULE_ENABLED nastavené na 1 a aktualizaci privátního monitor.yml z fáze 4. Každý běh vyřídí jeden splatný návrh webu. Otevřený chat kontroluje vlastní plán po minutě. Zavřená aplikace spoléhá na denní běh Actions. Není zaručen přesný čas. Návrh vyprší dva dny po termínu. Při konfliktu jej zkontroluj ručně. Změny oprávnění nebo webu mohou plán zrušit. Po obnově starší D1 zkontroluj a zruš staré termíny před povolením provozu.

Přehled za kalendářní měsíc UTC vychází z dokončených změn v auditu a posledního měření za každý měřený den. Chybějící den se nepočítá jako výpadek. Kontroluj růst tabulek uptime a tickets. Přibývá jeden záznam na měřený den a web, zápisy dotazů, plánů a auditu. Koncepty déle zabírají místo. Bez nového cronu nebo závislosti.

Ověřeno v dokumentaci 31. 12. 2026 · [rodiče commitů](https://docs.github.com/en/rest/git/commits), [diktování](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition), [sdílení](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target), [převod fotek](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob), [D1](https://developers.cloudflare.com/d1/platform/pricing/). Rozpoznání hlasu a příjem sdílených souborů závisejí na prohlížeči a systému. Při chybějícím WebP se použije PNG.

## Fáze 6 · vyhodnocování změn

Po záloze a dokončení publikací aplikuj 0006 po 0005. Pro návrat vypni MONTHLY_ISSUE v privátním monitoringu a vrať Worker i klienta fáze 5. Ponech tabulky a indexy. Trigger výsledků bude dál evidovat přechody stavu, stará verze neprovádí jejich úklid. Při delším návratu zajisti odstranění údajů po 90 dnech.

- Autor hodnotí uloženou změnu jednou s důvodem do 300 znaků. Nejde o ověření nasazení. V Historii najde až 20 posledních nehodnocených změn. Správce webu vidí posledních 20 hodnocení a návrhy poznámek. Model může při save_changes navrhnout fakt do 240 znaků. Nejvýše deset čeká na kontrolu, pět schválených jde do dalšího kontextu jako data. Správce může poznámku smazat.
- Mezi dostupnými a povolenými modely používáme za web a 90 dnů skóre (kladné hlasy + 1) / (všechny hlasy + zamítnuté návrhy + 2). Bez měření je skóre 0,5. Shoda ponechá původní pořadí. Vlastní klíč a výslovný výběr mají přednost. Zamítnutí je nepřesný signál, zahrnuje také konflikty končící zamítnutím. Obnovy sledujeme zvlášť. Nastavení ani oprávnění se automaticky nemění.
- V soukromém monitoringu pro jeden web aktualizuj templates/private/monitor.yml a nastav proměnnou MONTHLY_ISSUE na 1 pouze v repu přístupném majiteli. Vyžaduje zapnuté Issues a právo issues: write. Denní běh kontroluje existenci Issue za minulý měsíc UTC a založí ji, pokud chybí. Neměň její titulek. Žádné klientské identifikátory ani volné texty do hlášení nepatří. Další job spotřebuje část sdíleného kreditu Actions. Před zapnutím ověř dostupný kredit. Bez nového cronu.
- D1 přidává čtení skóre a poznámek, zápisy výsledků, hlasů, metadat návrhu, chyb nástrojů a indexů. Při dalším chatu se čistí provozní data starší než 90 dní. Původní audit má samostatnou retenci. Ověřeno 31. 12. 2026 v [ceníku D1](https://developers.cloudflare.com/d1/platform/pricing/) a [dokumentaci Issues](https://docs.github.com/en/rest/issues/issues#create-an-issue). Skutečné čerpání Free, živé modely a publikování Issue nebyly ověřeny.

### Zkušební úlohy

Příkaz `npm test -- --test-name-pattern='eval ·'` spustí 30 zadání v evals/tasks.js proti ukázkovému webu evals/web. CI je zahrnuje v npm test. Simulovaný model dostává zadání a vrací předem připravené volání. Kontrolujeme server, přesnou změnu, strukturu HTML ukázkových stránek, diakritiku a odmítnutí šesti nepovolených cest. Test neměří porozumění modelu. Skutečný model zkoušej jen ručně po dohodě v odděleném testovacím webu s těmito dvěma stránkami. Porovnej návrh s očekávaným výsledkem každé úlohy a před další úlohou jej zamítni. Testovací účet nesmí sdílet produkční evidenci výsledků.
