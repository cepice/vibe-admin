# Plán vibe-admin

Zadání a audit ze dne 30. 12. 2026. Výchozí revize `f1489a0` obsahuje 18 souborů. Zaškrtnutí značí dokončenou práci v dané fázi. Ověření nálezu samo o sobě chybu neopravuje. Stav ověření a podklady jsou níže a v [modelu hrozeb](BEZPECNOST.md).

## Společná pravidla a podmínky dokončení

Dodržuj [AGENTS.md](../AGENTS.md). Každá fáze dostane vlastní větev a PR. Po předání čekej na souhlas. Žádné samostatné sloučení, nasazení ani změna secrets. Zachovat stávající funkce, české komentáře, jednoduchou českou PWA pro mobil bez frameworku a buildu, minimální závislosti a serverové vynucení bezpečnosti. Do veřejného repa nepatří údaje klientů ani ID účtů. Bez souhlasu žádné placení ani karta.

Pro každý PR zkopíruj tento seznam do popisu.

- [ ] Popsat změny a důvody. U opravy nejdřív prokázat selhání novým testem, pak opravit, znovu spustit a doložit zelenou sadu.
- [ ] Napsat ruční kroky pro netestera a očekávaný výsledek.
- [ ] Vyčíslit dopad na bezplatné limity, uvést migrace a návrat.
- [ ] Ověřit API, názvy modelů a kvóty v primárních zdrojích, přiznat mezery. Doplnit Poučení v AGENTS.md.

## Fáze 0 · Audit a plán

- [x] Projít celou výchozí revizi včetně PWA, ikon, šablon, všech položek lockfile, konfigurace, licence a README.
- [x] Vyhodnotit body 1–3, další provozní rizika a zdroje. Připravit AGENTS.md, tento plán a BEZPECNOST.md. Žádná úprava kódu.
- [x] Majitel schválil pokračování Fází 1.

## Fáze 1 · Ztráta dat a rozbité funkce

- [x] **1.1** Oddělit výřezy pro kontext AI od úplného vstupu pro úpravu i porovnání. Nabídnout rozsah řádků a serverovou náhradu nad celkem. Nad bezpečným limitem odmítnout zápis s českým vysvětlením. Test změny začátku 300 kB ověří každý zbývající bajt včetně diakritiky a konců řádků.
- [x] **1.2** Číst z konkrétního commitu. Uložit základní commit a SHA blobu každé cesty včetně informace o neexistenci. Při potvrzení porovnat s aktuálním stavem, při konfliktu odmítnout nebo bezpečně přepočítat a znovu předložit. Test dvou návrhů, souběžného posunu větve, vytvoření i smazání.
- [x] **1.2** Jediný aktivní návrh na web a uživatele. Další zpráva upřesní stejný návrh. AI čte i rozpracované změny a smazání. Obnova z commitu či zálohy mění jen web, zachová aktuální `.github/` a všechny ostatní nespravované cesty.
- [x] **1.3** Po vyčerpání 14 kroků či nedokončení zobrazit hotové a chybějící úpravy, zakázat běžné potvrzení i na serveru. Serverové hledání a náhrada napříč povolenými soubory uvede počty výskytů a seznam souborů. Test patiček.
- [x] **1.4** Zachovat původní části Gemini v pořadí a beze změny včetně thoughtSignature. Neměnit rodinu modelů uvnitř kola. Při přechodu začít kolo znovu bez duplicitních účinků. Bezpečně zaznamenat důvod každého přepnutí. Test s mockem.
- [ ] **1.4** Ruční ověření s oprávněným klíčem a wrangler tail až po rozhodnutí vlastníka o billingu.
- [x] **1.5** Adaptéry a testy podle schémat všech tří Workers AI modelů, včetně textu, nástroje, výsledku a chyby. Stejná interpretace při kontrole dostupnosti.
- [ ] **1.5** Získat anonymizované skutečné odpovědi všech tří modelů na syntetické vstupy a spustit nad nimi testy. Dosud ověřeno na simulovaných odpovědích.
- [x] **1.6** Doplnit Actions read vedle Contents read/write do README a konfiguračního komentáře. Přidat test oprávnění a jasnou hlášku při 403. Krátké dotazy z prohlížeče s omezením počtu a prodlevou. Sledovat správné nasazovací workflow pro SHA a web. Ověřit změněnou stránku a nový text, odlišit čekání, selhání a neověřitelný stav.
- [x] **1.7** Odstranit vypnutý preview model ze všech míst. Jediný katalog na serveru pro UI, automatiku i kontroly. Bez skutečného rozdílu musí server jasně říct, že nic nezměnil, i když model tvrdí opak.

### Provozní poznámky po Fázi 1

Kontrola zdrojů 30. 12. 2026. Kvůli [konzistenci KV](https://developers.cloudflare.com/kv/concepts/how-kv-works/) přesouváme už v této fázi rozhodování o platné verzi do [D1](https://developers.cloudflare.com/d1/worker-api/prepared-statements/). Obsah zůstává v KV, čítače a logy čekají na Fázi 3. Základní postup přechodu a návratu popisuje [README](../README.md). Pro návrhy se používají [soubory v konkrétní revizi](https://docs.github.com/en/rest/repos/contents), [strom s vloženým obsahem](https://docs.github.com/en/rest/git/trees), [commit](https://docs.github.com/en/rest/git/commits) a [posun větve bez vynucení](https://docs.github.com/en/rest/git/refs). Ověření nasazení vychází ze [seznamu změněných souborů](https://docs.github.com/en/rest/commits/commits#get-a-commit). Provedené opravy nemění historické výsledky auditu níže.

## Fáze 2 · Bezpečnost

- [x] **2.1** Na každé odpovědi náhledu včetně přímého otevření a chyb CSP se `sandbox allow-scripts`, bez stejného původu. Vypnout skripty webu. Povolit jen vlastní výběrový skript pomocí jednorázového nonce. Izolovat iframe, nahradit přímé čtení DOM pomocí postMessage s kontrolou zdroje, zprávy a vazby na aktuální náhled. Posoudit samostatnou doménu bez API. Test izolace stránky se skriptem, CSS, PNG a dotykem v místním Chromiu.
- [ ] **2.1 ručně** Na iOS Safari a Android Chrome za skutečným Access ověřit CSS, obrázky, výběr prvku a přihlášení po expiraci. Totéž v samostatně spuštěné PWA.
- [x] **2.2** Pozitivní seznam složek a přípon pro každý web. Po normalizaci ověřovat i vnořené cesty při návrhu, potvrzení, mazání, nahrání i obnově. Zakázat vše ostatní včetně `.php`, `.phtml`, `.phar`, `.cgi`, `.htaccess`, `.user.ini`, `web.config`, `.git` a `.github`.
- [x] **2.2** Nový externí script, iframe, cizí action formuláře či přesměrování zvýraznit a vyžádat schválení správce vázané na přesnou verzi změny. Do zavedení rolí bez určeného správce bezpečně zastavit.
- [x] **2.3** Sbalitelný úplný diff včetně dlouhých řádků, přidání a smazání. Izolovaný vizuální náhled před a po. Test opakovaných řádků, změny pořadí a chyby čtení.
- [x] **2.4** Ověřovat podpis Access JWT, iss, aud, exp i časovou platnost nbf. Použít jose podle kompatibility, TEAM_DOMAIN, POLICY_AUD pro více aplikací a vazbu na správnou adresu. Identitu vzít z ověřeného tokenu. Při chybě konfigurace odmítnout vše chráněné. DEV_MODE jen lokálně na localhostu. Výslovné `preview_urls: false`. Opravit README včetně návodu na vývoj.
- [x] **2.5** Všechny POST sjednotit pod kontroly Origin, Sec-Fetch-Site, Content-Type a skutečné velikosti těla před parsováním. Sladit i dnes prázdný POST kontroly modelů. Upload ověřit podle magických bajtů a přípony, standardně vypnout SVG nebo je bezpečně sanitizovat. Vše přes potvrzení.
- [x] **2.5** Doplnit `public/_headers` s CSP, `frame-ancestors 'none'`, nosniff, Referrer-Policy, Permissions-Policy a HSTS pro admin. Hlavičky dynamických odpovědí řešit ve Workeru. Klíč volitelně jen pro relaci, bez logování.
- [x] **2.5** Limity pro upload, revert, zálohy, ZIP, ověření a sondy modelů i denní rozpočet webu. Soubory a vybrané HTML jsou data. Přidat testy prompt injection. Chyby GitHubu a AI převést na bezpečný český text s ID chyby.
- [x] **2.5** Navrhnout GitHub App s krátkodobým tokenem pro jednotlivé repo. Šablony připnout na ověřené SHA, doplnit `permissions: contents: read` a concurrency pro nasazení.
- [x] **2.6** Zdarma standardně Workers AI. Gemini včetně vlastního klíče, záloh a sond povolit jen po přepnutí majitelem potvrzujícím aktivní billing. Prověřit podmínky Groq a OpenRouter pro konkrétní použití. Připravit českou stránku o odesílaných údajích, příjemcích, logování a době uchování.

### Předání Fáze 2

- [x] Potvrzení autora je oddělené od schválení rizik správcem. Změna verze vyžaduje nové schválení. Náhled, úplné porovnání a schválení kontrolují přístup ke konkrétnímu webu a verzi.
- [x] Doplnit [návod k přechodu a návratu](../README.md), [ochrany a zdroje](BEZPECNOST.md) a [údaje pro klienty](../public/udaje.html). Nové provozní limity jsou nastavení aplikace. Provozní měření CPU a spotřeby patří do Fáze 3.
- [ ] Majitel před provozem ověří konkrétní smlouvy, kontakty pro klienty, dobu uchování v externích službách, konfiguraci Access a oprávnění správců. Před nasazením uzavřít návrhy a aplikovat D1 0002. Při návratu obnovit Worker i PWA společně.

## Fáze 3 · Spolehlivost zdarma

- [x] **3.1** Datum záloh z názvu tagu nebo D1. Vyřadit dotaz na každý tag, vyřešit kolize a stránkování. Otestovat více než 46 i 100 tagů.
- [x] **3.2** Sdílet načtený obsah podle revize a cesty během požadavku. Pro text použít vložený obsah ve stromu GitHubu. Počítat subrequesty včetně opakování a přesměrování, včas upozornit a ponechat rezervu na dokončení. Neúplný strom nesmí působit jako úplný.
- [x] **3.3** Diff počítat v prohlížeči, tam také zmenšit obrázky. Změřit místní CPU při uploadu a velkých souborech. Zachovat serverové ověření přesného výsledku.
- [x] **3.4** Přesunout limity, logy a návrhy z KV do D1 s migrací, expirací, testy souběhu a postupem návratu. Počítat i indexy a velikost řádku. Navázat na datový model Fáze 4.
- [x] **3.5** Zmenšit opakovaný kontext, přidat nástroj hledání textu a práce s úryvky. Porovnat cenu stejných úloh s náhradami modelů. Ukazovat odhad zbývajícího rozpočtu účtu a webu se vstupem i výstupem.
- [x] **3.6** Testovat modely hlavně po selhání, sdílet výsledky, dodržet pauzy a zabránit souběžným sondám.
- [x] **3.7** Postupně rozdělit src/index.js na auth, routes, ai, tools, github, store, policy a preview. Pokrýt existující rozhraní testy.

[Výsledky, zdroje, spotřeba a měření](LIMITY.md) · [Přechod a návrat](../README.md)

- [ ] Po souhlasu majitele ověřit účtovaný čas CPU na Workers Free a reálnou úspěšnost modelů. Místní měření a simulované odpovědi tyto hodnoty neprokazují.

## Fáze 4 · Následná správa, priorita majitele
Stav implementace v PR. Šablony nejsou aktivované. Živé kontroly, externí upozornění, přístup k nastavení GitHubu a produkční obnovu popisuje [provozní příručka](RUNBOOK.md). Zaškrtnutí značí připravený kód či dokumentaci.

- [x] **4.1** Přesunout weby a uživatele z config.js do D1 s verzovanými migracemi. Navázat na Fázi 3. Tabulky sites, users, memberships, proposals, audit_log, ai_usage, feedback, site_notes, health_checks, tickets a settings. Role superadmin (majitel), správce webu, editor a editor se schvalováním. Otestovat hranice rolí mezi weby.
- [x] **4.2** V panelu přidat, upravit a vypnout web i uživatele bez nasazení. Nastavit pravidla, povolené soubory, limity a modely každého webu.
- [x] **4.2** Audit kdo, kdy, co a z čeho na co s filtrem a exportem CSV. Zobrazit spotřebu AI, chyby a poslední nasazení všech webů. Režim jen pro čtení pro systém i jednotlivý web, klientská hláška o údržbě.
- [x] **4.3** Průvodce novým webem prověří repo, oprávnění, workflow a živou adresu. Vygeneruje workflow a seznam ručních kroků včetně secrets a Access policy.
- [x] **4.4** Plánovaný GitHub Actions workflow pro dostupnost, SSL, platnost domény, rozbité odkazy, Lighthouse a expiraci tokenů. Výsledky posílat přes Access service token do adminu bez veřejného přijímacího endpointu. Řešit vynechané běhy a vypnutí plánu ve veřejném repu po 60 dnech bez aktivity.
- [x] **4.4** Po ověření podmínek a možností odesílání vybrat upozornění e-mailem přes Cloudflare Email Routing nebo přes Telegram či Discord webhook. Nezveřejnit údaje webů ani v logu Actions.
- [x] **4.5** Automatický tag před rizikovou změnou a týdně. D1 Time Travel a pravidelný export D1 do privátního repa s omezeným přístupem. Popsat obnovu, jednou ji vyzkoušet na oddělených datech a zaznamenat výsledek.
- [ ] **4.6** Na PR testy, lint a `wrangler deploy --dry-run`. Nasazení z main jedině po schválení majitelem. Dependabot, CodeQL, secret scanning a push protection.
- [x] **4.6** docs/RUNBOOK.md pokryje únik tokenu, potíže s přihlášením, výpadek AI, rozbitý web a návrat verze Workeru. Přidat jednostránkový český návod pro klienta, CHANGELOG a aktuální README.

## Fáze 5 · Klientská vylepšení v závazném pořadí

- [x] **5.1** Rozvinout bezpečný náhled z Fáze 2 pro porovnání před a po na mobilu i počítači před potvrzením.
- [x] **5.2** Velké tlačítko „Vrátit poslední změnu“.
- [x] **5.3** Rychlé akce bez AI přes atributy data-vibe v HTML i po vyčerpání kvóty. Telefon, e-mail, otevírací doba, novinka, upozornění od–do, přidání fotky do galerie a výměna PDF ceníku.
- [x] **5.4** Upravit text přímo kliknutím v náhledu bez AI.
- [x] **5.5** Fotky z mobilu zmenšit a převést do WebP, odstranit EXIF i polohu, doplnit alt a sdílení do PWA.
- [x] **5.6** Diktování v podporovaných prohlížečích s informací, kam zvuk odchází.
- [x] **5.7** „Poslat dotaz správci“ vytvoří požadavek v panelu a upozorní majitele.
- [x] **5.8** Koncepty a plánované zveřejnění bez nového cron triggeru.
- [x] **5.9** Měsíční přehled změn, dostupnosti, chyb a tipů na SEO.
- [x] **5.10** Úvodní průvodce, srozumitelné stavy, klávesnice, správný fokus v dialozích, tmavý režim a hláška při výpadku sítě.

## Fáze 6 · Sebezlepšování

- [x] Palec nahoru/dolů s důvodem po každé změně. Evidovat i zamítnuté návrhy, vrácené změny a selhání nástrojů s přiměřenou retencí.
- [x] Paměť každého webu s omezenou délkou. AI navrhne poznámku, například umístění otevírací doby. Do promptu ji zařadit až po schválení správcem.
- [x] V evals/ ukázkový web a asi 30 českých úloh. Ověřit správný soubor, žádné další zásahy, platné HTML, diakritiku i odmítnutí nebezpečných požadavků. CI s mockem, skutečné modely jen ručně.
- [x] Seřadit povolené modely podle naměřené úspěšnosti a dostupnosti.
- [x] Měsíční GitHub Issue pro majitele s nejčastějšími selháními a návrhy úprav, bez identifikátorů klientů. Systém nikdy sám neupraví svůj kód, pravidla ani oprávnění. Po každé fázi lidská revize Poučení.

## Audit funkčnosti a provozu

**Potvrzeno** znamená doloženo zdrojovým kódem, lokální simulací nebo konkrétní dokumentací. **Vyvráceno** znamená, že tvrzení v daném rozsahu neplatí. **Nelze ověřit** označuje chybějící provozní důkaz. Čísla řádků patří k výchozí revizi. Bez uvedení cesty jde o src/index.js. [Body 2.1–2.6 a podmínky poskytovatelů](BEZPECNOST.md) mají samostatnou tabulku.

| Bod | Výsledek a podklad |
| --- | --- |
| 1.1 | **Potvrzeno.** readFile 1169–1175 používá slice podle jednotek UTF-16. chat 386–395 i summarizeChanges 989 vycházejí z ořezu. Simulace 300 000 ASCII bajtů, první „AB“ nahrazeno „C“, výsledek 199 999 místo 299 999, souhrn +1 −1. Původní uživatelské měření s 256 006 znaky jsem samostatně neopakoval. |
| 1.2 | **Potvrzeno.** chat 339–438 zakládá nový stav, read_file ignoruje pending a čte větev. Návrh neobsahuje základ. confirmProposal 1046–1056 vezme novou hlavu. V simulaci „one two“ → „1 two“ → „one 2“. revertTo 821–830 používá celý cílový strom. Zda GitHub dovolí konkrétní změnu workflow, **nelze ověřit** bez oprávnění cílového repa. |
| 1.3 | **Potvrzeno.** Po 14 nástrojových krocích bez save_changes vznikl běžný návrh s id, message, files. chat 356–439 rozhoduje podle pending.size. TOOLS 236–290 nemá hromadnou náhradu. |
| 1.4 | **Potvrzeno.** geminiCall 579–587 a toGeminiContents 531–553 ztrácejí původní části. Pro [generateContent](https://aistudio.google.com/docs/thought-signatures.md?generate-content=true) Gemini 3 vyžaduje podpis první volané funkce v každém kroku aktuálního kola, jinak dokumentuje HTTP 400. [Základní stránka](https://ai.google.dev/gemini-api/docs/thought-signatures) popisuje také jiné rozhraní. callModel 501–527 zkouší další model se stejnou historií a loguje až poslední chybu po vyčerpání. Konkrétní živý běh **nelze ověřit**. |
| 1.5 | **Potvrzeno** pro nesoulad dokumentovaného formátu Llama s parseOpenAiMessage 637–650, workersAiCall 673–679 a probeWorkersAi 931–938. Tvrzení, že každý skutečný běh selže, **nelze ověřit**. Rozdíly viz níže. |
| 1.6 | **Potvrzeno.** [GitHub](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository) vyžaduje Actions read pro fine-grained token a neveřejné repo. README krok 2 a src/config.js uvádějí jen Contents a případně Metadata. verifyDeploy 765–800 zahazuje chyby v cyklu s lhůtou 75 s, testuje site.url a checkTexts. Skutečné oprávnění, status a délku čekání **nelze ověřit**. |
| 1.7 | **Potvrzeno.** [Seznam ukončení](https://ai.google.dev/gemini-api/docs/deprecations) a [záznam k 25. 5. 2026](https://aistudio.google.com/docs/changelog#05-25-2026) potvrzují vypnutí gemini-3.1-flash-lite-preview. Zůstává ve wrangler.jsonc, public/index.html a public/app.js v MODEL_LABELS. chat 442–446 vrací i nepodloženou odpověď. UI addMessage používá minulý čas už u návrhu. |
| 3.1 | **Potvrzeno.** createBackup 741–762, head 1156, listTags 1262 a createTag 1278. Dvě volání pro hlavu, seznam, N detailů a vytvoření tagu. Simulace se 46 tagy dala 50 volání, se 47 už 51. Jde o všechny vrácené tagy. Datum commitu se může lišit od data zálohy. |
| 3.2 | **Potvrzeno.** Čtení ve 376, 386 a 989 se opakují. Potvrzení s N novými či přepsanými texty potřebuje N + 5 volání GitHubu, bez dalších pokusů. [Git Trees](https://docs.github.com/en/rest/git/trees) podporuje content místo sha. Rozpočet volání chybí. |
| 3.3 | **Potvrzeno** pro práci simpleDiff 1005, toBase64 1297, uploadFile 697 a chybějící zmenšení v public/app.js readAsDataUrl. Překročení 10 ms **nelze ověřit** bez metrik na Workeru. Doba čekání na síť není čas CPU. |
| 3.4 | **Vyvráceno** pro „každá zpráva alespoň 3 zápisy“. V izolované úspěšné cestě rateGate 853 a logUsage 865 volají put dvakrát, s návrhem 438 třikrát. Další zápisy může přidat stav modelů. Smazání má vlastní kvótu. |
| 3.5 | **Potvrzeno** pro teoretický strop přibližně 550 tisíc vstupních tokenů bez výstupu. chat 335–358, 372–377 a 426 znovu posílá rostoucí kontext. Chybí hledání obsahu a rozpočet. Skutečnou denní kapacitu **nelze ověřit** bez měření. |
| 3.6 | **Potvrzeno.** fetch 31–59 po 12 h při otevření a ručně s 10minutovou cache spouští refreshModelHealth 940–956 i bez výpadku. scheduled existuje, v konfiguraci není trigger. |
| 3.7 | **Potvrzeno.** Veškerá logika Workeru je v 1 311 řádcích jediného modulu vedle konfigurace. |

Lokální simulace používala původní funkce Workeru, syntetické texty a paměťové náhrady GitHubu, AI a KV. Nepoužila produkční data. Jde o diagnostiku Fáze 0. Trvalé regresní testy jsou prvním krokem příslušných oprav.

### Další nálezy mimo zadání

| Oblast | Potvrzeno v kódu | Doplnit do fáze |
| --- | --- | --- |
| Stav návrhu | confirmProposal 1054–1055 maže KV až po commitu. Selhání mazání může klientovi oznámit chybu i po uložení. rejectProposal 1061–1065 potlačí chybu a public/app.js 782 nekontroluje HTTP výsledek. | 1.2 · Jednorázové zpracování s dohledáním výsledného SHA, po opakování vrátit tentýž výsledek. Ověřit výpadek po commitu i neúspěšné zamítnutí. |
| Přepnutí webu | public/app.js setSite 99 nemění picked ani rozepsaný text. Dokončení chatu, uploadOne a verifyAndReport používají měnitelný stav. | 1.2 · Svázat operaci, výběr a log s původním webem. Test pomalé odezvy a přepnutí mezi dvěma weby. |
| Neúplný přehled | summarizeChanges 989 při jakékoli chybě označí původní obsah za neexistující. simpleDiff 1035 používá množiny. Přidání 10 opakovaných řádků k 500 stejným ukázalo +0 −0. | 1.1 a 2.3 · Rozlišit doloženou neexistenci od chyby čtení. Zachovat pořadí a násobnost řádků. |
| Nesprávný běh | runForCommit 1287 bere první běh pro SHA bez výběru workflow. Může hodnotit testy místo nasazení. | 1.6 · Rozlišit workflow, větev, SHA a opakovaný běh. Test se dvěma workflow. |
| Pauza modelu | modelChain 477–496 znovu přidává nakonfigurované modely bez ohledu na markModelDown. refreshModelHealth 941–951 zkouší preferované Gemini i bez serverového klíče. | 1.7 a 3.6 · Jednotná dostupnost a povolení před každým zařazením, oddělit vlastní a sdílený klíč. |
| Správná verze ZIPu | fetch 154–159 volí HEAD i pro web s jinou nastavenou větví. GitHub tree 1164 ignoruje příznak truncated. | 3.2 · ZIP podle SHA webu, neúplný strom doplnit v limitu nebo bezpečně zastavit. |
| Souběh v KV | rateGate a logUsage 838–866 přepisují načtený stav, chyby zápisů potlačí. usage:recent sdílejí všechny weby. | 3.4 · Atomické čítače a jednotlivé záznamy, test paralelních požadavků i nedostupnosti úložiště. |

### Workers AI a bezplatné limity

Ověřeno v dokumentaci 30. 12. 2026. Před použitím vždy zkontrolovat znovu. Bez přístupu ke konkrétnímu účtu nelze určit čerpání, dostupnost ani provozní kvóty jiných poskytovatelů.

| Model pro env.AI.run s messages | Dokumentovaný synchronní výstup a nejistota | Neurony na milion vstupních / výstupních tokenů |
| --- | --- | --- |
| [@cf/openai/gpt-oss-20b](https://developers.cloudflare.com/workers-ai/models/gpt-oss-20b/sync-output.json) | [Changelog](https://developers.cloudflare.com/workers-ai/changelog/) potvrzuje podporu Chat Completions pro messages. Schéma udává jen objekt JSON. Přesná pole konkrétní odpovědi **nelze ověřit** ze schématu. | 18 182 / 27 273 |
| [@cf/google/gemma-4-26b-a4b-it](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/sync-output.json) | **Potvrzeno** schéma choices s message a tool_calls uvnitř zprávy. **Vyvráceno** pro domněnku, že schéma má stejný problém jako Llama. | 9 091 / 27 273 |
| [@cf/meta/llama-3.3-70b-instruct-fp8-fast](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/sync-output.json) | **Potvrzeno** response a volitelné tool_calls na nejvyšší úrovni s name a arguments. Tuto podobu dnešní parser nepřijme. Skutečné odpovědi bindingu pro všechny tři **nelze ověřit** bez ručního běhu. | 26 668 / 204 805 |

| Zdroj | Ověřená hodnota a dopad |
| --- | --- |
| [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) | 100 000 požadavků denně, 10 ms CPU na HTTP požadavek, 50 externích subrequestů včetně přesměrování, odděleně 1 000 interních. Pět Cron Triggerů na účet, plán předpokládá všechny obsazené. |
| [KV](https://developers.cloudflare.com/kv/platform/limits/) | 1 000 zápisů denně a nejvýše jeden zápis za sekundu na stejný klíč. Čistě při třech zápisech na návrh jde nejvýše o 333 návrhů denně bez dalšího provozu. |
| [D1 ceny](https://developers.cloudflare.com/d1/platform/pricing/) a [limity](https://developers.cloudflare.com/d1/platform/limits/) | 100 000 zapsaných řádků denně včetně dopadu indexů. Účet celkem 5 GB, jedna databáze 500 MB, řádek 2 000 000 bajtů, Time Travel 7 dní. Dnešní upload až 5 MiB se do jednoho řádku nevejde. Ukládat metadata a odděleně řešit dočasný obsah s expirací v bezplatném rozpočtu. |
| [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) | Společně 10 000 neuronů denně. Pro gpt-oss-20b je horní odhad 10 000 × 1 000 000 / 18 182 vstupních tokenů. Výstup, opakování historie, sondy a jiné modely tuto kapacitu snižují. Nižší cena vstupu sama nezaručuje úspěšnou úpravu. |
| [GitHub Free](https://docs.github.com/en/billing/concepts/product-billing/github-actions) a [sazby](https://docs.github.com/en/billing/reference/actions-runner-pricing) | **Vyvráceno** jako pevná kvóta 2 000 minut. Zahrnutý výpočetní kredit je 12 USD měsíčně, sdílený i s další způsobilou spotřebou. Pro standardní Linux x64 se dvěma jádry za 0,006 USD/min vyjde 2 000 minut v privátních repech při nulové jiné spotřebě. Počítat se zaokrouhlením jednotlivých úloh nahoru. [Plánované workflow](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) ve veřejném repu se po 60 dnech nečinnosti vypíná. |
