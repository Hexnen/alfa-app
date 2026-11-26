# Bughunt 2026-11-ADV2-D — fala 2 (adwersarz) na poprawki ekipy D: designer monitoringu (J1–J3, J6–J10, J12–J14)

Rewir: niezacommitowane zmiany w `frontend/public/monitoring/designer.html` i `src/routes/monitoring.ts` (HEAD ac87447).
Bez napraw, same zarzuty. Nie zgłaszam znanych ograniczeń z „Czego nie zrobiono” ani klienta bez `base`.

Dowody (scratchpad `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/adv2d/`):
- `server.mts`: PRAWDZIWE trasy `/api/monitoring` (Hono + `@hono/node-server`, 127.0.0.1:47731) na KOPII bazy przez
  `scripts/test-on-copy.ts` oraz statyczny `frontend/public`. Użytkownik wstrzykiwany (admin #2, „inny” #242 przez ciasteczko).
  Serwer zatrzymany po PID, kopię posprzątał `test-on-copy`. Nie użyłem atrapy API ani harnessu ekipy D.
- `lib.cjs` + `run.sh`: headless Chromium 1208 (playwright). Wstrzykiwanie błędów (`page.route`) tylko tam, gdzie scenariusz tego wymaga.
- Scenariusze: `t1-open.cjs` (16 projektów z kopii), `t2-conflict.cjs`, `t2b.cjs`, `t3-plan.cjs`, `t3b.cjs`,
  `t4-cycle.cjs`, `t5-unsavedplan.cjs`, `dbg20*.cjs`. Wyniki w `wynik-*.txt`, zrzuty w `shots-*.png`.
- `data/alfa.db` i żywego serwera nie dotykałem. `src/index.ts` nie był uruchamiany.

## ADV2-D1 — WYSOKA: samo przesunięcie lub przybliżenie mapy to „zmiana”: PUT, `updated_at` i fałszywy konflikt u drugiej osoby
**Zarzut.**
- `serialize()` (`designer.html:4575`) zawiera widok mapy: `center`, `zoom`, `base`. Sprawdzenie „czy coś się zmieniło” (`serverSave` 4748, `srvFlush` 4759) i wersja na serwerze (`stateVersion` = sha1 całej kolumny `data`, `monitoring.ts`) liczą go jak treść projektu.
- Skutek 1: handlowiec, który tylko zajrzy do wariantu i przesunie mapę, robi PUT i podbija `updated_at`. Wraca więc J3: zmienia się „najświeższy wariant” w `win-prefill` i kolejność na karcie szansy. Poprawka J3 działa tylko wtedy, gdy nikt nie dotknie mapy.
- Skutek 2 (nowy, od J2): dwie osoby mają otwarty ten sam projekt i obie tylko przesuwają mapę. Druga dostaje 409 i obowiązkowe okno „Projekt zmienił ktoś inny… Twoje ostatnie zmiany nie zostały zapisane”, choć nikt niczego nie zmienił.
- Od Fazy 3 to codzienny scenariusz: handlowiec i technik w jednym projekcie, do tego dwie karty jednej osoby. Takie okna uczą klikać „Nadpisz moją”, a to wybór, który niszczy pracę drugiej osoby bez kopii (patrz D6).

**Dowód.**
- `t1-open.cjs`: wszystkie 16 projektów z kopii otwarte bez edycji, potem `panBy` + `setZoom(-1)`. Wynik: **16/16 × 1 PUT 200, `updated_at` zmieniony**.
- `t2-conflict.cjs view`: A i B w projekcie #15, A przesuwa mapę (PUT 200), B przesuwa mapę → **409**, okno konfliktu (`shots-view-conflict.png`).

**Kierunek.** Wyłączyć `center/zoom/base` z porównania „dirty” i z wersji (skrót liczony z treści bez widoku albo widok w osobnym polu). Sama zmiana widoku nie powinna wysyłać PUT, a przy konflikcie nie powinna się liczyć.

## ADV2-D2 — ŚREDNIA: po udanym zapisie keepalive designer i tak pokazuje „zmiany nie dotarły na serwer”; „Przywróć” zastępuje pracę innej osoby
**Zarzut.**
- `srvUnloadFlush` (4847) zapisuje kopię `…:unsaved` i wysyła PUT keepalive. Strona już się zamyka, więc `then` z `srvFlush` (4779–4786), który czyści kopię po 2xx, nigdy się nie wykona. Kopia zostaje, choć serwer zapisał stan.
- Przy następnym otwarciu kopia znika po cichu tylko wtedy, gdy `pend.body === lastSrv`.
- Jeśli w międzyczasie ktoś inny zapisał projekt, `offerPendingRestore` (6023) pyta: „W tej przeglądarce są zmiany…, które **nie dotarły na serwer**… projekt na serwerze zmienił się…”. To nieprawda.
- „Przywróć moje zmiany” zastępuje pracę drugiej osoby starszym stanem. Jej wersja trafia do „Wersji”, ale tylko gdy POST wersji się uda (błąd jest połykany, `catch(e){}` w 6035).

**Dowód.** `t2-conflict.cjs pend`:
- A zmienia opis i zamyka kartę po 150 ms. Keepalive dotarł (`aOn2:true`).
- B zapisuje „B-PRACA-TECHNIKA” (`bOn:true`).
- A otwiera projekt ponownie i widzi pytanie o „niezapisane” zmiany. Po „Przywróć” serwer ma `info = "A-DRUGA-ZMIANA"`, a praca B leży tylko w wersji #109 (`shots-pend.png`).
- Bez udziału B pytania nie ma (trzyma).

**Kierunek.** Przy wysyłce keepalive oznaczyć kopię jako „wysłaną” (np. skrót body + czas). Przy otwarciu nie proponować przywrócenia, gdy serwer zmienił się po `pend.t` z tej samej wersji bazowej. Ewentualnie pytać innym tekstem („mogły już dotrzeć…”).

## ADV2-D3 — ŚREDNIA: keepalive mierzy znaki, nie bajty — polski opis przy zamknięciu karty ginie bez ostrzeżenia
**Zarzut.**
- `KEEPALIVE_MAX = 60000` (4679) porównywane z `body.length` (`srvUnloadFlush` 4853, `srvFlush` 4777), czyli w jednostkach UTF-16. Limit przeglądarki to ~64 KiB **bajtów** (UTF-8).
- Stan, który ma < 60 000 znaków, ale > 64 KiB (polski opis z ogonkami, emoji), dostaje `keepalive:true` i fetch odrzuca go w Chromium od razu. Żądanie nie wychodzi.
- `srvUnloadFlush` zwraca jednak `true` („wysłane”). `SRV.err` jeszcze nie jest ustawiony, więc `beforeunload` nie ostrzega.
- Jedyna siatka to propozycja przywrócenia przy ponownym otwarciu w TEJ SAMEJ przeglądarce.

**Dowód.**
- `t2-conflict.cjs ka`: opis = 35 000 × „ą” (35 k znaków, ~70 kB). Zamknięcie 100 ms po zmianie daje **0 PUT na serwerze, 0 dialogów `beforeunload`**.
- `t2b.cjs`: ponowne otwarcie pokazuje „Niezapisane zmiany” (siatka działa). Ten sam stan zwykłym PUT (bez keepalive) przechodzi: `[200, 39606]`.

**Kierunek.** Liczyć bajty (`new Blob([body]).size` lub `TextEncoder`) z zapasem na nagłówki. Gdy keepalive odpada, zwracać `false`, żeby przeglądarka zapytała „opuścić stronę?”.

## ADV2-D4 — ŚREDNIA: J8 + Ctrl+Z — cofnięcie „Przesuń z planem” rozjeżdża kamery z rysunkiem i utrwala to na serwerze
**Zarzut.**
- `applyPlanTransform` (3486) przesuwa elementy przez `save()`, więc trafia to do historii. Skala planu (`persistOverlay` → `PUT /overlays`) do historii nie trafia.
- Toast mówi „Przesunięto elementy razem z planem (**Ctrl+Z cofa**)”. Ctrl+Z cofa jednak tylko elementy, a plan zostaje skalibrowany. Kamery wracają do starych współrzędnych, a rysunek jest już w nowej skali.
- To dokładnie stan z zarzutu J8, tylko teraz wywołany jednym skrótem, do którego toast zachęca. Wcześniej Ctrl+Z po kalibracji nic nie zmieniał.
- Autozapis utrwala ten rozjazd.

**Dowód.** `t3-plan.cjs calib` (prawdziwy backend, projekt #20):
- kamera na (0,75; 0,75) rysunku → kalibracja ×3 + „Przesuń z planem” → **(0,75; 0,75)**;
- Ctrl+Z → **(0,583; 0,583)**;
- po odświeżeniu z serwera nadal (0,583; 0,583), plan `calibrated:true` (`shots-calib-undo.png`).

**Kierunek.** Albo wpisać geometrię planu do tej samej operacji cofania (Ctrl+Z cofa skalę i elementy razem), albo nie obiecywać Ctrl+Z i dać przycisk „Cofnij kalibrację”.

## ADV2-D5 — ŚREDNIA: plan „Niezapisany … Ponów” (J6) znika po cichu po Ctrl+Z, „Wczytaj jego wersję” i przywróceniu kopii
**Zarzut.**
- `histApply` (4974–4975), `srvReloadTheirs` (4836) i `offerPendingRestore` (6036) wołają `loadState()`. Ten zeruje `overlays=[]` (4882), a `loadOverlays()` dociąga tylko plany z serwera.
- Plan, którego POST się nie udał (J6: wiersz „Niezapisany … [Ponów]”, czerwona ikona, ostrzeżenie przy zamknięciu), istnieje tylko w pamięci karty. Po jednym Ctrl+Z albo po „Wczytaj jego wersję” znika.
- Ikona wraca na zieloną, `beforeunload` już nie ostrzega. Wersja „Moja wersja przed wczytaniem cudzej” też nie ma planów.
- Poprawka J6 obiecuje coś, czego te trzy ścieżki nie dotrzymują.

**Dowód.** `t5-unsavedplan.cjs`: POST planu → 400 `PROJECT_TOO_LARGE`, plan „Niezapisany” (`unsavedPrzed:1`), potem kamera:
- Ctrl+Z → `{"plans":0,"unsaved":0,"ls":"ok"}`;
- 409 → „Wczytaj jego wersję” → `{"plans":1 (tylko stary),"unsaved":0,"ls":"ok"}` (`shots-unsaved-*.png`).

**Kierunek.** W `loadState` w trybie serwerowym zachowywać plany bez `dbId` lub z `_saveErr` (doklejać po `loadOverlays`) albo przed wczytaniem pytać o niezapisane plany.

## ADV2-D6 — ŚREDNIA: „Nadpisz moją” kasuje wersję drugiej osoby bez kopii — asymetria z „Wczytaj jego wersję”
**Zarzut.**
- `srvConflict`, gałąź „mine” (4821–4822): `SRV.ver = j.dataVersion; srvFlush(true)`. Nie powstaje żadna wersja stanu, który właśnie się nadpisuje.
- „Wczytaj jego wersję” odkłada stan użytkownika w „Wersjach” (`srvReloadTheirs` 4829). `offerPendingRestore` odkłada wersję serwera. Tylko „Nadpisz moją” niszczy cudzą pracę nieodwracalnie: nie ma jej w historii (to inna karta) ani w wersjach.
- W połączeniu z D1, gdzie okno pojawia się nawet przy samym przesunięciu mapy, ryzyko „odruchowego” nadpisania rośnie.

**Dowód.** Tylko z kodu: `designer.html:4820–4822`, w tej gałęzi nie ma wywołania `snapApi(…/snapshots)`. W przeglądarce tego nie sprawdzałem.

**Kierunek.** Przed „Nadpisz moją” zrobić `POST /snapshots` ze stanem serwera („Wersja X sprzed nadpisania (…)”), tak jak przy przywróceniu kopii.

## ADV2-D7 — NISKA: J3 nadal zapisuje przy samym otwarciu projektów z „ogólnym” powiększeniem (animacja Leafleta)
**Zarzut.**
- `loadState` woła `map.setView(d.center, d.zoom)` bez `{animate:false}` (4884). Przy różnicy powiększenia ≤ 4 względem `DEFAULT_ZOOM=12` (zapisany zoom ~8–16) Leaflet animuje.
- `initProject` liczy `lastSrv = serialize()` (6062) w trakcie animacji, czyli ze starym widokiem.
- Po `moveend` stan „różni się”, więc samo otwarcie robi PUT i podbija `updated_at` (ten sam skutek co J3).

**Dowód.**
- `t1-open.cjs`: projekt #20 (zoom 11) → 1 PUT bez dotykania.
- `t4-cycle.cjs`: #19 (zoom 10) i #20 → 1 PUT po ponownym wczytaniu.
- `dbg20.cjs`: `lastSrv` ma środek domyślny `[52.2297,21.0122] / 12`, a PUT środek zapisany `[52.3049,21.1188] / 11`.
- `dbg20b.cjs`: `setView` w `loadState`, a `moveend` przychodzi dopiero po `READY=true`.

**Kierunek.** `setView(…,{animate:false})` w `loadState` (albo D1: widok poza porównaniem).

## ADV2-D8 — NISKA: `parseNumPL` przyjmuje literówki z mieszanymi separatorami jako liczby rzędu większe
**Zarzut.** Przy kropce i przecinku naraz (`designer.html:3226–3227`) grupy tysięcy nie są sprawdzane, więc:
- „1,2.5” → **12,5**;
- „12,5.0” → **125**;
- „1.2.3,5” → **123,5**.

Spacje są walidowane („12 5” → błąd), a mieszane separatory nie. Szerokość planu albo odległość kalibracji wychodzi wtedy 10× za duża, a jedynym śladem jest toast. Do tego „1.200” → 1,2 m i „1,234” → 1,234, ale „1,234,567” → 1 234 567 („decyzja” ekipy D). Pierwotny przykład J12 („1.200” → 1,2 m po cichu) nie dostał nawet pytania.

**Dowód.** `t3-plan.cjs parse`: pełna tabela w `wynik-t3-all.txt`.

**Kierunek.** W gałęzi mieszanej wymagać `^\d{1,3}(th\d{3})*dec\d+$`. Dla jednej kropki z dokładnie 3 cyframi („1.200”) pokazać potwierdzenie „1,2 m czy 1200 m?”.

## ADV2-D9 — NISKA: `typeof indexedDB` rzuca, gdy przeglądarka blokuje dostęp do magazynu — designer nie startuje
**Zarzut.**
- `let planIdbOk = typeof indexedDB !== 'undefined'` (4614) stoi poza `try`. W Firefoksie z zablokowanymi danymi witryny getter `window.indexedDB` rzuca `SecurityError`, a cały skrypt designera pada. Dotyczy to także trybu serwerowego, który IDB w ogóle nie używa.
- Zastrzeżenie: w tym samym środowisku zwykle rzuca też `localStorage` w niechronionym `designer.html:5836` (stan sprzed poprawek). Realna regresja jest więc tylko tam, gdzie IDB jest zablokowane, a `localStorage` nie.

**Dowód.** `t3-plan.cjs noidb`: getter rzuca → `pageerror: SecurityError: The operation is insecure.`, mapa nie powstaje. `indexedDB` = `undefined` albo `open()` rzuca → trzyma.

**Kierunek.** `let planIdbOk = false; try { planIdbOk = !!window.indexedDB; } catch(e) {}`.

## ADV2-D10 — NISKA: kopia „niezapisanych” zmian nie jest przypisana do konta ani terminu ważności
**Zarzut.**
- `PENDING_KEY = monitoring_project_<id>_v1:unsaved` (4680) jest wspólny dla wszystkich kont na danym komputerze i nie wygasa. Przeżywa też wylogowanie.
- Druga osoba z prawem edycji, która otworzy ten projekt na tym samym komputerze (np. komputer biurowy), dostaje propozycję przywrócenia cudzych, nigdy niezapisanych zmian.
- Jeśli je przywróci, trafiają na serwer z jej sesji. Mały wyciek treści i błędne przypisanie autorstwa.

**Dowód.** Kod `srvPendingStore` (4736), `offerPendingRestore` (6023–6036): brak `user.id` w kluczu i w treści, brak sprawdzenia wieku `pend.t`.

**Kierunek.** Dopisać `userId` z `/me` do klucza lub treści (inne konto → nie proponować) i odrzucać kopie starsze niż np. 14 dni.

## ADV2-D11 — NISKA: plany i wersje omijają kontrolę wersji; po konflikcie skala planu i elementy mogą się rozjechać
**Zarzut.**
- `PUT /overlays/:id` (kalibracja, rozmiar, obrót, kłódka, widoczność) nie ma `base`. Dwie osoby edytujące ten sam plan to nadal „ostatni wygrywa” po cichu.
- Groźniejsze jest połączenie z J8: „Przesuń z planem” zapisuje skalę planu PUT-em overlay (przechodzi) i elementy PUT-em `/data`. Jeśli ten drugi dostanie 409, a użytkownik wybierze „Wczytaj jego wersję”, plan zostaje przeskalowany, a elementy wracają do stanu sprzed przesunięcia. To rozjazd z D4.

**Dowód.** Kod: `debouncePut` (4298) bez `base`, `applyPlanTransform` → `save()` i `persistOverlay` (3484, 4253). Scenariusz wynika z D4 i D1.

**Kierunek.** Na razie wystarczy, że po „Wczytaj jego wersję” designer sprawdzi plany skalibrowane w tej sesji i zaproponuje ponowne „Przesuń z planem”. Docelowo wersja również dla `overlays`.

## Próbowałem złamać — trzyma
- **Konflikt z samym sobą:** 15 projektów z kopii przez pełny cykl edycja → PUT → ponowne wczytanie (prawdziwy `sanitizeProjectState`): **0 × 409**. Skrót z kolumny `data` (nie z wysłanego body) nie daje fałszywego konfliktu po normalizacji.
- **Wierność zapisu:** te same 15 projektów: `serialize()` po ponownym wczytaniu bez różnic (poza widokiem), ikona zielona, 0 błędów konsoli (`t4-cycle.cjs`). Otwarcie 16 projektów: 0 `pageerror`.
- **Pętle ponowień:** 400/403/404/413 → `failedBody` blokuje ponawianie tego samego stanu (także przy `setInterval` 4 s i `visibilitychange`). 409 bez `VERSION_CONFLICT` trafia do gałęzi trwałej. Ponowienie zawsze wysyła stan BIEŻĄCY (`serialize()` w `srvFlush`), nie zapamiętane body. Jeden PUT naraz, a `again` wysyła nowszą zmianę po powrocie odpowiedzi, więc odwrócona kolejność odpowiedzi nie jest możliwa.
- **Odpowiedź 409:** zawiera tylko `dataVersion` i `updatedAt`, bez treści cudzego projektu. Spreparowany `base` niczego nie odsłania.
- **XSS w nowych miejscach:** baner sesji, okno konfliktu, propozycja przywrócenia, ekran błędu wczytania, `ovFail`, „Niezapisany: …”, dymek ikony (`fmtTip` → `esc`), nazwy wersji (`snapEsc`). Wszędzie `textContent` albo `esc()`. Stan z kopii `…:unsaved` i z IndexedDB przechodzi przez `loadState` → `sanitizeState`, a plany z IDB przez `sanitizeOverlay` (tylko `data:image`).
- **Kopia przy prawdziwym braku zapisu:** po nieudanym keepalive (D3) i po 401 propozycja przywrócenia się pojawia. Bez udziału drugiej osoby udany keepalive kopię czyści po cichu (D2 dotyczy tylko sytuacji „ktoś zapisał w międzyczasie”).
- **IndexedDB:** `indexedDB` = `undefined` albo `open()` rzuca → designer startuje, plan idzie inline do `localStorage` (3478 zn.). Dwie karty projektu lokalnego: GC karty 2 nie skasował obrazu z karty 1. Nadpisywanie stanu przez ostatnią kartę w trybie lokalnym istniało już wcześniej, więc tego nie zgłaszam.
- **Wydajność:** `save()` w trybie lokalnym z dwoma planami po 3,7 M znaków trwa 0,2 ms (średnia z 20). Skrót stanu po stronie przeglądarki nie jest liczony (porównanie stringów), a serwer liczy sha1 raz na PUT.
- **Tryb podglądu:** `persistOverlay`, `createOverlayRecord`, drop pliku, `startCalibration`, `toggleOverlayLock`, `histApply`, `snap*` i `srvFlush` mają strażnika `READONLY`. `offerPendingRestore` w podglądzie nic nie proponuje.
- **J14:** długość mierzona tak samo po obu stronach (jednostki UTF-16 w `String.length`). Na kopii najdłuższe `info` ma 1 347 znaków.
- **Parser — główne przypadki:** „1 200” → 1200, „1 200,5” → 1200,5, „12 000” (twarda spacja), „12 m”, „1,5”, „,5”/„.5”, „5.”. Odrzucane: „1e3”, „-5”, „0” (przez warunek `>0`), pusty, cyfry arabskie i pełnej szerokości.

## Nie sprawdzone
- Import DWG end-to-end (konwersja na serwerze) i PDF przez pdf.js. Tę ścieżkę pokrył harness ekipy D: w diffie zmieniły się tylko pola liczbowe dialogów.
- Firefox i Safari: rzeczywiste zachowanie `keepalive`, getterów IDB i `localStorage` (testowałem tylko Chromium, D9 to symulacja getterem).
