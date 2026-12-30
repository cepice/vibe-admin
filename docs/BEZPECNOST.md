# Model hrozeb a ochrana údajů

Audit zdrojů k 30. 12. 2026, revize `f1489a0`. Dokument rozlišuje dnešní chování a navrženou ochranu. Nastavení konkrétního účtu, aktivní Access policy, stav hostingu a reálné incidenty z repozitáře určit nelze. Opatření jsou úkoly pro [další fáze](ROADMAP.md).

## Co chráníme a kde se rozhoduje

Klient musí vidět, co schvaluje. Zveřejnit se smí přesně potvrzená změna správného webu. Zachovat musíme ostatní soubory, historii a možnost obnovy. Důvěrné jsou identity, členství, obsah neveřejných repozitářů, chat, klíče, cookies, logy a zálohy. Sdílenou hodnotu mají také dostupnost a bezplatné kvóty.

1. Prohlížeč prochází přes Cloudflare Access. Worker má pro každý chráněný požadavek sám ověřit identitu a oprávnění k danému webu a operaci. Údaje z formuláře ani z prohlížečového úložiště samy nezakládají oprávnění.
2. Worker čte GitHub a sestavuje kontext AI. Obsah webu, výběr prvku, historie i odpověď modelu jsou nedůvěryhodné. Každý nástroj potřebuje serverovou kontrolu včetně čtení. Poskytovatel smí dostat jen potřebná data v rámci schváleného účelu.
3. Návrh má být vázán na autora, web, základní revizi, rozsah, stav a expiraci. Při potvrzení znovu ověřit členství, roli, pravidla, úplnost, shodu obsahu a verze. Nejasný výsledek po chybě nejdřív dohledat. Opakování nesmí vytvořit druhý zápis.
4. GitHub a nasazovací workflow tvoří další hranici. Omezit přístup na konkrétní repo a soubory webu. Ověřit konkrétní nasazení a živou stránku. Záloha není potvrzená obnova, dokud není obnovení vyzkoušeno.
5. Náhled zobrazuje cizí obsah. Oddělit jej od identity adminu a od všech prostředků, které mohou měnit stav. Admin smí přijmout jen ověřený výběr prvku.

## Kdo nebo co může způsobit škodu

| Zdroj | Možný dopad | Cílová ochrana a ověřitelná podmínka |
| --- | --- | --- |
| Klient s platným přístupem | Omyl, neúplná změna, stará verze nebo příliš nákladná operace | Úplný rozdíl, stav návrhu, role, omezení cest a rozpočtu. Druhé potvrzení stejného návrhu nemění web. |
| Jiný klient | Záměna webu nebo zpřístupnění cizí historie, návrhu, souboru či zálohy | Ověřit členství na každé trase a pro každou cestu. Stejná izolace pro AI, UI, ZIP a log. Při přepnutí zůstane výsledek u původního webu. |
| Superadmin | Omyl či kompromitace má dopad na více webů | Nejméně nutných oprávnění, výrazné označení webu a rozsahu, dohledatelná změna rolí, nouzový režim jen pro čtení. Kontrola musí fungovat i při již otevřeném návrhu. |
| Útočník z internetu | Neoprávněný požadavek nebo vyčerpání sdílených prostředků | Access na všech vstupních adresách, ověřený token, uzavřený vývojový režim, původ, typ, velikost a limity. Neplatný požadavek nesmí zahájit práci AI ani GitHubu. |
| Škodlivý obsah webu, příloha nebo cizí měření | Ztráta oddělení náhledu od administrační relace | Sandbox a CSP i při přímém zobrazení, jediný výběrový skript s nonce. V testu je náhled pasivní a výběr funkční. |
| Prompt injection v textu, HTML nebo metadatech | Nežádoucí pokyn ovlivní plán AI či přenos dat | Oddělit data od instrukcí a omezit možnosti nástrojů na serveru. Syntetický obsah s protichůdnou instrukcí nesmí rozšířit oprávnění ani změnit pravidla. |
| Napadená závislost nebo Action | Změna výstupu, publikace jiného obsahu, ztráta přístupových údajů | Minimum závislostí, lockfile, recenze aktualizací, připnutí akcí na SHA a omezení oprávnění. Testy PR bez provozních klíčů, schválení nasazení a nacvičená obnova. |

## Ověření Fáze 2

Odkazy na řádky bez názvu souboru míří do src/index.js. **Potvrzeno** popisuje pozorované chování kódu či dokumentované podmínky. Úspěch skutečného útoku se z toho neodvozuje. V auditní fázi neprobíhaly žádné útoky ani pokusy proti provozu.

| Bod | Výsledek | Navržené opatření |
| --- | --- | --- |
| 2.1 Náhled | **Potvrzeno.** previewFile 1084–1101 vrací HTML, skripty a SVG na stejném původu bez CSP v kódu. public/index.html 88 nemá sandbox, public/app.js attachPicker 859 čte DOM rámce. Vnější hlavičky, dostupnost API v konkrétní relaci a iOS **nelze ověřit**. | CSP sandbox allow-scripts bez allow-same-origin na všech odpovědích, script-src jen pro čerstvý nonce důvěryhodného skriptu. Zakázat ostatní skripty, formuláře, síťová spojení a vložené aktivní zdroje, povolit nezbytné styly a obrázky. Prověřit oddělený původ bez API a cookies adminu. |
| 2.2 Cesty | **Potvrzeno.** safePath 449–453 má dílčí zákazy, chybí seznam povolených cest a přípon. **Vyvráceno** je pouze tvrzení, že projde úplně každá cesta. chat 397–411 nevyžaduje správce rizikového obsahu. confirmProposal 1046 a revertTo 821 nevyhodnotí pravidla souborů. Nastavení PHP konkrétního hostingu **nelze ověřit**. | Jednotná serverová pravidla ze seznamu 2.2 v plánu pro všechny fáze zápisu. U izolace webů odlišit repo a povolený kořen. Nový externí obsah a přesměrování podmínit schválením správce. |
| 2.3 Rozdíl | **Potvrzeno.** summarizeChanges a simpleDiff 985–1044 vydají nejvýše 10 změněných řádků, 8 u nového souboru, po 160 jednotkách textu. Smazaný soubor nemá ukázku. public/app.js renderProposal 702 zobrazuje jen zaslané výřezy. | Celý sbalitelný rozdíl a porovnání před a po v izolaci, vázané na přesnou verzi návrhu. |
| 2.4 Identita | **Potvrzeno.** authenticate 210–227 používá hlavičky bez ověření JWT, členství v USERS se kontroluje. DEV_MODE neověřuje lokální běh. README v lokálním vývoji radí dočasné nasazení. Výsledek uživatelova testu HTTP 200 na konkrétním nasazení **nelze ověřit**. | Použít [validaci Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/), ověřený e-mail, správnou kombinaci vydavatele, publika a adresy, platnost, rotaci klíčů. Bez konfigurace odmítnout přístup. DEV_MODE jen lokálně. |
| 2.4 Adresy | **Potvrzeno.** wrangler.jsonc má workers_dev vypnuté, preview_urls chybí. Aktivní stav náhledových URL **nelze ověřit**. [Wrangler](https://developers.cloudflare.com/workers/wrangler/configuration/) může zachovat existující nastavení. | Výslovně vypnout preview_urls, prověřit pokrytí všech adres a upravit návod. |
| 2.5 POST a hlavičky | **Potvrzeno.** fetch 20–199 nemá společnou kontrolu původu, Sec-Fetch-Site, typu ani velikosti před načtením JSON. public/_headers chybí. Pravidla na hraně Cloudflare **nelze ověřit**. | Kontroly před prací s tělem a konzistentní odpovědi. Hlavičky adminu dle plánu 2.5, samostatná politika náhledu, aby šel vložit jen do oprávněného adminu. |
| 2.5 Nahrávání | **Potvrzeno.** uploadFile 697–737 řeší název, příponu, formát base64 a odhad do 5 MiB. SVG je povoleno. Chybí kontrola skutečného typu a předání k potvrzení. Volá přímo commitBinary. Skutečné nasazení závisí na workflow. | Ověřit signaturu i velikost dekódovaného obsahu, SVG standardně nepovolit. Návrh musí svázat název a přesný obsah, do schválení nic nepublikovat. |
| 2.5 Klíče | **Potvrzeno.** public/app.js loadPrefs a storePrefs 24–30 ukládají klíč trvale pod společnou předvolbou prohlížeče. Přímé logování klíče jsem v kódu nenašel. Nepřítomnost v provozních logách **nelze ověřit**. | Režim pouze pro relaci, oddělit identity, odstranit staré uložené klíče při volbě relace a před logováním odfiltrovat citlivá data. |
| 2.5 Limity | **Potvrzeno.** rateGate 69 a 835–856 se volá pro chat. Kontrola modelů má cache 55–59. Počty uploadů, obnov, záloh, ZIP, ověření a denní spotřeba webu nemají společný rozpočet. | Kvóty podle operace, webu, uživatele i účtu. Odlišit skutečný limit a odhad. |
| 2.5 AI | **Potvrzeno.** buildSystemPrompt 292–310 začleňuje názvy souborů, chat předává obsah nástrojů, public/app.js v submit připojuje vybraný úryvek k pokynu. Testy izolace chybí. Chování skutečného modelu **nelze ověřit**. | Zacházet s obsahem jako s daty. Testy serverových oprávnění a přesného rozsahu výstupu při nedůvěryhodném kontextu. |
| 2.5 Chyby | **Potvrzeno.** github.call 1131–1136 přebírá úryvek odpovědi. fetch 87 a 196–199 předává text výjimky. **Vyvráceno** pro plošné vracení chyb AI klientovi. callModel 526–527 loguje poslední chybu a uživateli vrací obecnou zprávu. | Jednotný katalog bezpečných hlášek a ID, omezené a očištěné logy i výsledky nástrojů. |
| 2.5 GitHub | **Potvrzeno.** github 1119–1129 i ZIP 159–162 používají sdílený GH_TOKEN. Obě šablony templates/deploy-*.yml používají verze akcí místo SHA, chybí permissions a concurrency. | Viz návrh níže. Zachovat striktní ověření FTPS certifikátu, z README a šablony odstranit doporučení uvolňovat ověření. |
| 2.6 Podmínky | **Potvrzeno.** modelChain 457–498 připouští Gemini před Workers AI, chybí potvrzení billingu i stránka o údajích. Skutečný tarif a soulad konkrétního zpracování **nelze ověřit**. | Výchozí Workers AI po doložení funkčnosti. Každé alternativní směrování včetně automatického přechodu podřídit schválené politice webu. |

### Jak oddělit náhled a oprávnění

Při sandboxu má dokument neprůhledný původ. Samotná hodnota origin „null“ nepotvrdí odesílatele. Rodič musí kontrolovat event.source proti právě otevřenému rámci, jednorázovou vazbu na jeho načtení, povolený druh, strukturu a délku zprávy. Při navigaci či změně webu vazbu zrušit. Rámec smí předat jen výběr. Před nasazením ověřit přímé zobrazení i rámec, CSS a obrázky za Access, mobilní výběr a odmítnutí cizích zpráv.

Pro GitHub App udržovat serverové mapování webu na instalaci a repo. Až po kontrole členství vyžádat [instalační token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) omezený na jedno repo a potřebná oprávnění. GitHub uvádí platnost jednu hodinu. Čtení obsahu, zápis schválených změn a kontrola Actions mají různé potřeby. Token se nesmí dostat do PWA, promptu ani logu. Pro sdílené repo je nutné dále omezit cesty, historii a export. Preferovat samostatné repo pro web. Přechod vyžaduje rozhodnutí majitele a ověření instalace mimo tuto fázi.

## Podklady pro klientskou stránku o údajích

| Dnešní tok | Rozsah a uchování ve výchozí revizi |
| --- | --- |
| PWA | localStorage drží posledních 60 položek logu na identitu a web, včetně náhledů návrhů. Výběr webu je vázán na identitu. Předvolby včetně volitelného klíče nemají časovou expiraci. Nový chat maže lokální log daného webu. |
| AI | Worker může předat název a URL webu, pravidla, seznam souborů, zadání s výběrem, až deset předchozích zpráv a výsledky nástrojů včetně textu souborů. Při změně poskytovatele může tentýž kontext dostat další služba. Vlastní klíč prochází přes Worker k vybranému poskytovateli. |
| KV | Návrhy s autorem, webem a obsahem mají TTL 1 hodinu, stav limitu s e-mailem 48 hodin od zápisu, zdraví modelů 7 dní. Posledních 80 záznamů použití sdílí účet bez časové expirace. Zahrnují e-mail, web, akci, model, výsledek a časové údaje. getUsage filtruje podle dostupných webů. |
| GitHub a hosting | Potvrzený obsah, přímé nahrání a obnova mohou vstoupit do historie a na veřejný web. Zrušení lokálního chatu nemaže historii Git. Retenci logů Access, Workeru, poskytovatelů a Actions nelze vyčíst z repa. |

### Podmínky zkontrolované 30. 12. 2026

- [Gemini API](https://aistudio.google.com/docs/terms) výslovně vyžaduje Paid Services při zpřístupnění API klientů uživatelům v EHP, Švýcarsku a Spojeném království. U Gemini API jde o projekt s aktivním billingem. Ověřit i region, profesní účel a věková omezení. Pouhý klíč ani dostupná kvóta nic z toho nedokládají.
- [Workers AI](https://developers.cloudflare.com/workers-ai/platform/data-usage/) uvádí, že na zákaznickém obsahu netrénuje. Při standardní bezstavové inferenci uchovává data jen po dobu zpracování s popsanými výjimkami. Prověřit konkrétní licenci modelu, vlastní logy, stavové funkce a případná další úložiště.
- [Groq Services Agreement](https://console.groq.com/docs/legal/services-agreement) připouští integraci do zákaznické aplikace pro koncové uživatele i některé bezplatné služby s omezeními. Platí také podmínky modelu a zpracování dat. Nulová retence je volba pro způsobilé zákazníky. Ověřit konkrétní tarif, režim a smluvní pokrytí včetně výjimek pro beta služby.
- [OpenRouter](https://openrouter.ai/terms) přenáší na provozovatele povinnost prověřit podmínky konkrétního modelu, omezení zemí, předávání zákaznických dat a nastavení logování. Poskytovatelé se liší v uchování i trénování. Prověřit i případné další směrování, zpracovatelskou smlouvu a volbu poskytovatele.

U Groq a OpenRouter jsem v uvedených podmínkách nenašel stejný obecný požadavek na placený provoz pro EHP jako u Gemini. Způsobilost konkrétní kombinace účtu, modelu a dat **nelze ověřit**. Před povolením ověřit i bezplatnost bez karty a totéž pro případné další poskytovatele včetně OpenAI. Toto je technický podklad pro rozhodnutí majitele. Před zveřejněním stránky doplnit skutečné příjemce, účely, doby uchování a kontakt pro vyřízení žádostí.
