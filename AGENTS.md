# Práce na vibe-admin

AI správce statických webů pro netechnické klienty. Piš jednoduše česky, včetně komentářů v kódu a UI. Před změnou čti [plán](docs/ROADMAP.md) a [model hrozeb](docs/BEZPECNOST.md).

## Rozsah a souhlas

- Pracuj jen na právě schválené fázi. Pro každou fázi vytvoř vlastní větev a jeden PR. Po předání se zastav. Fáze 0 je pouze audit a dokumentace. K zahájení další fáze čekej na „Pokračuj fází 1“.
- Sám nikdy nemerguj, nenasazuj a neměň secrets. Ani dočasně nenasazuj vývojový režim. Pozor na push do větví klientských webů, může spustit nasazení.
- Zachovej fungující funkce. Neprováděj nesouvisející přepisy. Před každou opravou napiš regresní test, ověř jeho selhání z očekávaného důvodu a po opravě úspěch. Používej syntetická data a náhrady služeb. Skutečné modely zkoušej jen ručně po dohodě.
- Vše zdarma. Bez výslovného souhlasu majitele nepřidávej placenou službu ani službu vyžadující kartu. Nepřidávej Cron Trigger. Před použitím ověř limity, API, podmínky, modely a jejich formáty v oficiální dokumentaci. Uveď odkazy, datum a vše neověřené.
- Veřejné repo. Do souborů, historie, testů, výpisů CI, veřejných issues ani PR nedávej e-maily a domény klientů, ID účtů, soukromé cesty, klíče, JWT ani skutečné konverzace. Používej zástupné hodnoty. Vlastní klíče nikdy neloguj.
- Frontend ponech ve vanilla JS bez buildu. Cíl je mobil, zejména Safari na iOS a Chrome na Androidu. Ověř i klávesnici. Závislosti drž minimální, za běhu případně jose, ve vývoji Wrangler, Vitest a @cloudflare/vitest-pool-workers.

## Orientace a konvence

- Worker v `src/index.js` obsluhuje `/api/*`, chat streamuje NDJSON. `src/config.js` obsahuje vzorové SITES a USERS. Vazby ADMIN_KV, AI a ASSETS nastavuje `wrangler.jsonc`. Aktuální datové toky jsou v modelu hrozeb.
- `public/` obsahuje PWA. Zachovej českou diakritiku, srozumitelné stavy, bezpečné vkládání textu a čerstvá data adminu. `templates/` obsahuje příklady pro repozitáře webů.
- Bezpečnost vynucuj na serveru pro každý požadavek i nástroj. Ověř identitu, členství, roli, web, cestu, obsah, limit a verzi při návrhu i zápisu. Nedůvěřuj klientovi, modelu, promptu ani obsahu webu. Změny potvrzuje oprávněný člověk. Chybějící ověření zápis zastaví.
- Kontext pro AI může být výřez. Podklad pro zápis musí být úplný a z jedné revize. Při konfliktu nevynucuj přepis. Obnova se týká jen spravovaných souborů. Rozlišuj návrh, commit, nasazení a ověření.

## Příkazy z kořene

| Příkaz | Kdy jej použít |
| --- | --- |
| `git status --short --branch` a `git diff --check` | Před prací a před předáním. Po přidání souborů také `git diff --cached --check`. |
| `npm ci` | Instalace podle lockfile, pokud jsou potřeba vývojové nástroje. |
| `node --check src/index.js && node --check src/config.js && node --check public/app.js && node --check public/sw.js` | Kontrola syntaxe JS. Nepokrývá chování. |
| `npm run dev` | Lokální Wrangler. Používej oddělená testovací data, ověř vazby před voláním. Lokální běh sám nezaručuje izolaci od vzdálených služeb. |
| `npx wrangler deploy --dry-run` | Kontrola balíčku s lokálně instalovaným Wranglerem bez nahrání. Zachovej přepínač. |
| `npm run tail` | Jen domluvená diagnostika bez úniku údajů. |

V revizi Fáze 0 existují skripty dev, deploy a tail. Skutečný deploy je vyhrazen majiteli. Testovací ani lintovací skript zatím neexistuje. V první opravné fázi doplň testovací příkaz a dokumentuj ho zde. Prázdná sada není úspěšný test.

## Předání každé fáze

Zkontroluj diff a nové soubory včetně metadat. Aktualizuj checklist a Poučení. Do PR uveď změny a důvody, nový test ke každé opravě, výsledky celé sady, jednoduché ruční kroky s očekávaným výsledkem, dopad na bezplatné kvóty, migrace, postup návratu a co se nepodařilo ověřit. Nepovažuj otevřený PR za souhlas pokračovat.

## Poučení

- Fáze 0 · Porovnávej celý skutečný výsledek po bajtech. Souhrn řádků může skrýt ztrátu dat. U kvót rozlišuj zprávu s návrhem a bez něj. Schéma odpovědi ověřuj pro každý model a konkrétní rozhraní.
