# Práce na vibe-admin

AI správce statických webů pro netechnické klienty. Piš jednoduše česky, včetně komentářů v kódu a UI. Před změnou čti [plán](docs/ROADMAP.md) a [model hrozeb](docs/BEZPECNOST.md).

## Rozsah a souhlas

- Pracuj jen na právě schválené fázi. Pro každou fázi vytvoř vlastní větev a jeden PR. Po předání se zastav. Po Fázi 1 vyčkej na samostatné schválení Fáze 2.
- Sám nikdy nemerguj, nenasazuj a neměň secrets. Ani dočasně nenasazuj vývojový režim. Pozor na push do větví klientských webů, může spustit nasazení.
- Zachovej fungující funkce. Neprováděj nesouvisející přepisy. Před každou opravou napiš regresní test, ověř jeho selhání z očekávaného důvodu a po opravě úspěch. Používej syntetická data a náhrady služeb. Skutečné modely zkoušej jen ručně po dohodě.
- Vše zdarma. Bez výslovného souhlasu majitele nepřidávej placenou službu ani službu vyžadující kartu. Nepřidávej Cron Trigger. Před použitím ověř limity, API, podmínky, modely a jejich formáty v oficiální dokumentaci. Uveď odkazy, datum a vše neověřené.
- Veřejné repo. Do souborů, historie, testů, výpisů CI, veřejných issues ani PR nedávej e-maily a domény klientů, ID účtů, soukromé cesty, klíče, JWT ani skutečné konverzace. Používej zástupné hodnoty. Vlastní klíče nikdy neloguj.
- Frontend ponech ve vanilla JS bez buildu. Cíl je mobil, zejména Safari na iOS a Chrome na Androidu. Ověř i klávesnici. Závislosti drž minimální, za běhu případně jose, ve vývoji Wrangler, Vitest a @cloudflare/vitest-pool-workers.

## Orientace a konvence

- Worker v `src/index.js` deleguje `/api/*` do `src/routes.js`, chat streamuje NDJSON. Identity a weby patří do D1. Vzory v test/fixtures.js slouží pouze testům. Vazby ADMIN_DB, AI a ASSETS nastavuje `wrangler.jsonc`. Aktuální datové toky jsou v modelu hrozeb.
- `public/` obsahuje PWA. Zachovej českou diakritiku, srozumitelné stavy, bezpečné vkládání textu a čerstvá data adminu. `templates/` obsahuje příklady pro repozitáře webů.
- Bezpečnost vynucuj na serveru pro každý požadavek i nástroj. Ověř identitu, členství, roli, web, cestu, obsah, limit a verzi při návrhu i zápisu. Nedůvěřuj klientovi, modelu, promptu ani obsahu webu. Změny potvrzuje oprávněný člověk. Chybějící ověření zápis zastaví.
- Kontext pro AI může být výřez. Podklad pro zápis musí být úplný a z jedné revize. Při konfliktu nevynucuj přepis. Obnova se týká jen spravovaných souborů. Rozlišuj návrh, commit, nasazení a ověření.

## Příkazy z kořene

| Příkaz | Kdy jej použít |
| --- | --- |
| `git status --short --branch` a `git diff --check` | Před prací a před předáním. Po přidání souborů také `git diff --cached --check`. |
| `npm ci` | Instalace podle lockfile, pokud jsou potřeba vývojové nástroje. |
| `node --check src/proposals.js && node --check src/index.js && node --check src/management.js && node --check public/app.js && node --check public/sw.js` | Kontrola syntaxe JS. Nepokrývá chování. |
| `npm test` | Node.js 24, vestavěný testovací modul, SQLite v paměti a náhrady služeb bez skutečných klíčů. |
| `npx wrangler d1 migrations apply ADMIN_DB --local` | Jen lokální databáze pro Wrangler. |
| `npm run dev` | Lokální Wrangler. Používej oddělená testovací data, ověř vazby před voláním. Lokální běh sám nezaručuje izolaci od vzdálených služeb. |
| `npx wrangler deploy --dry-run` | Kontrola balíčku s lokálně instalovaným Wranglerem bez nahrání. Zachovej přepínač. |
| `npm run tail` | Jen domluvená diagnostika bez úniku údajů. |

Skutečný deploy je vyhrazen majiteli. Spusť také `npm run lint` pro syntaxi, styl a připnutí akcí. Prázdná sada není úspěšný test.

## Předání každé fáze

Zkontroluj diff a nové soubory včetně metadat. Aktualizuj checklist a Poučení. Do PR uveď změny a důvody, nový test ke každé opravě, výsledky celé sady, jednoduché ruční kroky s očekávaným výsledkem, dopad na bezplatné kvóty, migrace, postup návratu a co se nepodařilo ověřit. Nepovažuj otevřený PR za souhlas pokračovat.

Místní měření spustíš příkazem `VIBE_BENCH=1 npm test -- --test-name-pattern=Měření`. [Poznámky k limitům](docs/LIMITY.md).

## Poučení

- Fáze 0 · Porovnávej celý skutečný výsledek po bajtech. Souhrn řádků může skrýt ztrátu dat. U kvót rozlišuj zprávu s návrhem a bez něj. Schéma odpovědi ověřuj pro každý model a konkrétní rozhraní.
- Fáze 1 · Změna verze návrhu vyžaduje podmíněný zápis. V KV drž oddělené neměnné verze, v D1 odkaz na právě platnou verzi a stav potvrzení. Při změně formátu odděl i jmenný prostor pro bezpečný návrat. Souběžné záložky a ztracená odpověď po commitu patří do regresních testů.

- Fáze 2 · Otestuj také sestavený balíček z `wrangler deploy --dry-run`. Skript výběru se spouští samostatně v sandboxu a vyžaduje `keep_names: false`, jinak Wrangler může přidat nedostupnou pomocnou funkci. Při změnách náhledu ověř přímé otevření, styly, obrázky, výběr dotykem i oddělení účtů. Každá nová cesta k zápisu má projít společnou politikou a schválením přesné verze.
- Fáze 3 · Testuj velikost jednoho řádku i celou transakci D1 včetně selhání uprostřed. Přesměrování a další pokusy počítej před voláním. Při změně modelů ověř i jejich sazby v `src/store.js`. Rozlišuj odhad účtu, měření CPU testovacího procesu a účtovanou spotřebu Workeru.
- Fáze 3 · Měř zvlášť nahrání a náhled velké přílohy. Ověř dostupnost dekodéru v místním Workerd, verze Node v testech může používat jinou cestu.
- Fáze 4 · Zkoušej opětovné povolení účtu i odvolání souhlasu. Obnovu ověř v oddělené databázi. Přístup k panelu a k monitoringu ověřuj různými publiky Access. Šablony nasazení v public/workflows a templates měň spolu.
- Fáze 5 · Při plánování ověřuj souhlas, verzi a oprávnění i při spuštění. Testuj zrušení, konflikt a opakovaný běh. Rozlišuj nejdřívější termín a skutečné nasazení.
- Fáze 6 · Odděluj hodnocení uživatelů od měření dostupnosti a od testů s mockem. Nikdy nevkládej volný text zpětné vazby do promptu ani do Issue. Po každé změně ověř izolaci webů.
