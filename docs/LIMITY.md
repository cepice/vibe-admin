# Fáze 3 · Spotřeba a provoz

Ověřeno 30. 12. 2026. Údaje poskytovatelů se mohou změnit.

## Síť a data

- [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) má 100 000 požadavků denně, 10 ms CPU na HTTP požadavek a 50 externích podpožadavků včetně přesměrování. Worker si vyhradí čítač pro každý požadavek samostatně. Po 45 pokusech odmítne další volání a doporučí menší dávku. Do tohoto místního limitu započítává konzervativně i Workers AI. Zbývá rezerva například pro klíče Access. Přesměrování živé stránky sleduje nejvýše čtyřikrát bez přihlašovacích údajů. ZIP má vlastní kontrolu cíle.
- [GitHub tagy](https://docs.github.com/en/rest/repos/repos#list-repository-tags) vyžadují jeden požadavek na stránku. [Založení reference](https://docs.github.com/en/rest/git/refs#create-a-reference) potřebuje dva dotazy na výchozí stav a jeden zápis, po 409 nebo 422 nejvýše dvě další zkoušky s jiným názvem. Kód 422 může znamenat také validační chybu. Texty se vkládají přímo do [stromu](https://docs.github.com/en/rest/git/trees#create-a-tree). Cache původních textů žije jen pro konkrétní požadavek, web a commit.
- [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) zahrnuje 5 milionů přečtených a 100 000 zapsaných řádků denně včetně dopadu indexů. [Limity D1](https://developers.cloudflare.com/d1/platform/limits/) jsou 5 GB celkem, 500 MB pro jednu databázi, 2 000 000 bajtů na řádek a 1 000 dotazů na požadavek zdarma. Nový Worker nevyužívá KV ani nový cron.
- Jedna zpráva obvykle změní dva čítače webu, jeden limit uživatele a jeden záznam AI. Při spotřebě Workers AI přidá dva součty. Návrh přidá verzi a části, navíc se počítají indexy, úklid, stav modelů a potvrzení. Místní limity nezaručují dostupnou kvótu.
- `proposals` a `proposal_parts` používají [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) a podmíněnou změnu verze. Každý kus má nejvýše 400 000 jednotek UTF-16, dvojice náhradních znaků se nerozdělují. Triggery odstraní obsah při nahrazení, zamítnutí, dokončení nebo úklidu. Doba platnosti je nezávislá na úklidu. Bez dalšího provozu mohou fyzické záznamy zůstat déle.
- `request_limits` drží okna webu, `chat_limits` posledních osm časů a počet za den na identitu. Staré čítače chatu se mažou po 48 hodinách při dalším chatu. `ai_usage` uchovává čas, web, operaci, model, výsledek, trvání, počty tokenů a odhad neuronů. Čtení i další zápis omezují historii na sedm dní. `ai_totals` přepisuje součty po dnech. `model_checks` koordinuje ruční kontroly a `model_health` sdílí stav modelů včetně pauz. Už první chyba aktivuje pauzu. Při dostupném modelu stačí běžné volání.

## Workers AI

[Ceník](https://developers.cloudflare.com/workers-ai/platform/pricing/) uvádí 10 000 neuronů na účet za den. Následující srovnání počítá pro stejnou úlohu vyhledání a změny města s 10 000 vstupními a 500 výstupními tokeny. Test používá simulované odpovědi. Kvalitu skutečných modelů ani skutečný počet tokenů neměří.

| Model | Vstup na milion | Výstup na milion | Neurony za úlohu |
| --- | ---: | ---: | ---: |
| [GPT OSS 20B](https://developers.cloudflare.com/workers-ai/models/gpt-oss-20b/) | 18 182 | 27 273 | 195,46 |
| [Gemma 4](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/) | 9 091 | 27 273 | 104,55 |
| [Llama 3.3](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/) | 26 668 | 204 805 | 369,08 |

GPT OSS vychází přibližně na 550 tisíc vstupních tokenů bez výstupu. Gemma má v tomto příkladu zhruba o 47 % menší spotřebu. Pořadí zůstává stejné do porovnání úspěšnosti. Když odpověď neobsahuje počty vstupních a výstupních tokenů, odhadujeme jeden token na tři jednotky UTF-16 serializovaných dat. Jde o pracovní odhad. U neúspěšného pokusu bez odpovědi se odhaduje jen vstup. Evidence patří celému požadavku včetně přepnutí, zobrazený model je poslední úspěšný. Při nulovém odhadu se další volání Workers AI zastaví. Rozpracovaná volání nejsou rezervací kvóty.

## Měření

Příkaz `VIBE_BENCH=1 npm test -- --test-name-pattern=Měření` měří CPU procesu Node 24 včetně simulovaných služeb, serializace a místní SQLite. Medián pěti pokusů po zahřátí v pracovním prostředí vyšel pro text 300 000 B na 19,2 ms, pro 512 KiB na 25,6 ms, pro testovací přílohu 300 000 B na 11,1 ms a pro 5 MiB na 163,1 ms. Příloha je syntetická s hlavičkou PNG. V lokálním Workerd s D1 prošlo vytvoření, načtení a zamítnutí obou velikostí přílohy. Chromium zmenšilo JPEG 3840 × 2160 na 1920 × 1080.

CPU účtované Cloudflare nelze z těchto hodnot odvodit. Před ostrým provozem po schválení majitelem ověř CPU na zkušebním webu, zejména přílohy a velké dávky. U největšího návrhu zůstává riziko paměti i CPU. Při překročení limitu bude třeba rozdělit přenos na menší požadavky.

### Náhled přílohy · 31. 12. 2026

Samostatné měření vytvoření odpovědi pro 5 MiB syntetických dat bez D1 a přenosu ukázalo v Node 24 pokles mediánu z 496 na 30 ms CPU. V sadě měření výše vyšel další běh na 53 ms. Test porovnává i celý výsledek po bajtech mimo měřený úsek. Node zde používá náhradní smyčku s předem přiděleným polem. Lokální Workerd s datem kompatibility projektu podporuje přímo [Uint8Array.fromBase64](https://tc39.es/ecma262/multipage/indexed-collections.html#sec-uint8array.frombase64) a pro 5 MiB vrátil HTTP 200. [Limit CPU Workers Free](https://developers.cloudflare.com/workers/platform/limits/) 10 ms pro celý požadavek zůstává v produkci neověřený.
