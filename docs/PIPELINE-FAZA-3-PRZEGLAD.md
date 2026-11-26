# Pipeline leadów: przegląd adwersarza, runda 3 (backend Fazy 3 + poprawki R3, 2026-11-26)

Przedmiot: niezacommitowany backend Fazy 3 (`src/lib/monitoring-scope.ts`, `src/routes/monitoring.ts`, `src/routes/lead-projects.ts`, `src/lib/lead-projects.ts`, `src/routes/camera-models.ts`, wpisy `API_TAB_MAP`, migracja 0125, prośba o projekt → kalendarz techniczny), poprawki R3 z 2. rundy (`sales-scope.ts`, wygrana/odnowienie, `apply-to-object` + `stateToken`, przedłużanie okresów, `monthly_gi`) oraz w `designer.html` parametr `?back=` i tryb tylko-do-odczytu szablonów.

Metoda: lektura kodu i odtworzenia jednorazowym skryptem na KOPII bazy (`scripts/test-on-copy.ts`, Node 22, `MF_OFFLINE=1`; trasy przez `app.request` z prawdziwym `tabPermissionGuard`). Skrypt jest poza repo: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/rv3/rv3.mts` (sekcje: `RV3_SECTION=mon|lp|r3|r3b`). Wykonanie XSS sprawdzone w headless Chromium (`scratchpad/rv3/xss.cjs`, Leaflet 1.9.4 podstawiony lokalnie). Żywego serwera ani `data/alfa.db` nie dotykałem.

Konta: A, B — handlowcy (`handlowy/leady|kontakty|pulpit: edit`); T — technik (`technical/projekty: edit`, `technical/kalendarz: edit`); TV — `technical/projekty: view`; OFF — biuro (`orders`, `objects: edit`); ADM — admin.

## Naprawy z 2. rundy: skuteczne czy nie

| # | Stan | Dowód |
|---|---|---|
| K2-1 (odnowienie cudzego obiektu po NIP-ie) | **skuteczna** dla nie-opiekuna | ODTWORZONE: A na obiekcie B — `win-prefill.writeBlock = OBJECT_OWNER_ONLY`, także po przestawieniu `kind` rozbudowa → odnowienie; wygrana w trybie zlecenia nie zmienia obiektu ani okresów (porównanie wiersza 1:1). `test-pipeline-faza2-review` zielony. |
| K2-1 pkt 2 (`CHANGES_NEED_OBJECTS_EDIT`) | **nieskuteczna** (obejście) | ODTWORZONE — patrz **W3-3**: ten sam skutek co zablokowane `changes{monthlyZdw:0}` daje pole arkusza `monthlyAmount`/`monthlyGi`. |
| W2-1 (nieaktualna migawka przy „Wprowadź do kartoteki”) | **skuteczna** | `test-pipeline-faza2-review` (a–d) zielony; ponowne `apply` → 409. Uwaga drobna o `stateToken` — **D3-8**. |
| W2-2 (wyścig dwóch wygranych) | **skuteczna** | `assertLeadWinnable` w transakcji obu trybów; test zielony. |
| W2-3 (odnowienie przedłuża okresy) | **skuteczna, ale nadgorliwa** | ODTWORZONE — patrz **W3-2**: przedłuża także usługi, które świadomie kończyły się PRZED starym końcem umowy (wskrzesza je). |
| W2-4 (linia GI) | **skuteczna** | Wszystkie sumy abonamentu (`salespeople.ts:204`, `index.ts:328`, `contractors.ts:105/107/184/259/283`, `objects.ts` `monthlyValueOf`, `companies.ts:164`, `analytics.ts:430`) liczą `monthly_gi` dokładnie raz — podwójnego liczenia nie ma. |
| D-1 (walidacja pinezki/linku) | **skuteczna** | test review zielony. |
| D-2 / D7 (ujawnienie danych klienta po NIP-ie) | do decyzji właściciela (bez zmian) | `savedOn: "lead"` działa: ODTWORZONE (R4) — adres/link/rodzaj zapisane na szansie NIE trafiają do kartoteki ani przy wygranej, ani przy `apply-to-object`. |
| D-3 (technik przesuwa cudzą szansę, oferta innego klienta) | **skuteczna** | test review zielony. |
| D-4 (data zmiany wstecz) | **skuteczna** | `START_TOO_EARLY` dla kont bez admin/`objects: edit`. |
| D-5, D-7, D-8, D-9, D-10, D8, D9 (runda 1) | **skuteczne** | test review zielony. |
| D-6 (nazwa obiektu) | bez zmian (decyzja) | — |

## KRYTYCZNE

### K3-1. Stored XSS: handlowiec zapisuje stan projektu, admin/technik otwiera „Ofertę HTML” projektu → skrypt wykonuje się na originie aplikacji. ODTWORZONE (Chromium)
Faza 3 dała zapis `PUT /monitoring/:id/data` handlowcom (tryb szansy). Serwerowy szablon oferty (`src/lib/monitoring-offer.ts`) bezpiecznie wstawia JSON projektu do `<script>` (`<` → `<`), ale potem skrypt strony podaje teksty z projektu do Leafleta jako HTML:
- `monitoring-offer.ts:323` `m.bindTooltip(p.name, …)` — Leaflet ustawia `innerHTML` dla treści typu string,
- `monitoring-offer.ts:327` `pl.bindTooltip(z.name + …)` — j.w. (nazwy obszarów),
- `monitoring-offer.ts:319` `L.divIcon({html: \`…background:${col}…<span>${c.num}</span>…\`})` — kolor i numer kamery prosto do HTML.

Kroki: A zakłada projekt swojej szansy (`POST /leads/:id/project`), `PUT /monitoring/:pid/data` z `points:[{name:'<img src=x onerror="document.title=…">'}]` i `cameras:[{num:'<img src=x onerror="window.__x2=1">'}]` → 200. Admin (i technik z `technical/projekty`) `GET /api/monitoring/:pid/offer` → 200 `text/html`. W Chromium: `document.title = "XSS-<host>"`, `window.__x2 = 1` — oba wektory wykonane.

Skutek: `/api/monitoring/:id/offer` to ten sam origin co aplikacja (sesja w cookie), a CSP ustawia tylko `frame-ancestors` — wstrzyknięty skrypt może wołać dowolne API jako admin (np. nadać sobie uprawnienia w panelu admina). Wcześniej pisać mógł tylko dział techniczny; teraz każdy handlowiec. Projekty szans technik/admin otwiera z listy Projektów i z prośby o projekt, więc to realny scenariusz. Designer (`designer.html`) ma własne `esc()`/`safeColor()` — dziura jest tylko w szablonie serwerowym.

Poprawka:
1. W skrypcie `renderOffer` dodać `esc` po stronie klienta i używać go dla `p.name`, `z.name`, `c.num`; kolor tylko przez whitelistę hex jak `safeColor` w designerze (domyślny kolor przy niepasującym). Alternatywnie tooltip z węzłem tekstowym (`document.createTextNode`).
2. Obrona w głąb: dla `GET /monitoring/:id/offer` nagłówek `Content-Security-Policy: sandbox allow-scripts allow-popups allow-modals` (strona dostaje nieprzezroczysty origin — skrypt mapy działa, ale nie ma ciasteczek ani API) albo `script-src` z nonce + `https://unpkg.com`.
3. Test: projekt z `<img onerror>` w `points[].name`, `zones[].name`, `cameras[].num`, `cameras[].color` → w HTML brak surowego `<img` po stronie wykonania (np. render przez jsdom/Chromium) albo jednostkowo: funkcja escapująca użyta w tych 4 miejscach.

## WAŻNE

### W3-1. Technik podpina pod szansę dowolną liczbę projektów przez prośbę już `done` (także projekt cudzego obiektu); handlowiec widzi wtedy obcy obiekt i może skasować projekt techniczny. ODTWORZONE
- Gdzie: `monitoring.ts:356–409`, `POST /monitoring/lead-requests/:rid/project` odrzuca tylko `cancelled` (`:374`); prośba `done` przyjmuje kolejne `projectId` bez końca. Projekt dostaje `lead_id`, a `objectId` zostaje własny (`p.objectId ?? lead.objectId`, `:386`), nawet gdy to obiekt innego klienta.
- Kroki: A prosi o projekt → T zakłada projekt (prośba `done`) → T `POST …/lead-requests/<ta sama>/project {projectId: p0}`, gdzie p0 to projekt techniczny obiektu klienta B → 201. A: `GET /monitoring/p0` 404 → **200**, w odpowiedzi `object: {name:"… Obiekt obcy X", address, city}` i adres projektu; A `DELETE /monitoring/p0` → **200**, projekt techniczny znika.
- Skutek: kontrakt mówi „technik NIE może podpiąć projektu pod szansę bez prośby” — jedna stara prośba otwiera to na stałe; pomyłka technika (zły projekt z listy „podepnij istniejący”) daje handlowcowi odczyt, zapis i USUNIĘCIE cudzego projektu z danymi obiektu spoza jego portfela.
- Poprawka: (1) prośba `done` → 409 `REQUEST_DONE` (wyjątek: ponowne podpięcie tego samego `projectId` idempotentnie); (2) przy podpinaniu wymagać `p.objectId IS NULL` albo `= lead.objectId`, inaczej 409 `PROJECT_OF_OTHER_OBJECT`; (3) rozważyć: w trybie szansy `DELETE /monitoring/:id` tylko dla `created_by = ja` i projektu bez ofert (patrz D3-7). Testy: trzy przypadki do `test-pipeline-faza3` §4.

### W3-2. Przedłużanie okresów przy odnowieniu/„Wprowadź do kartoteki” wskrzesza usługi, które klient kończył przed starym końcem umowy. ODTWORZONE
- Gdzie: `lead-readiness.ts:881–906` `extendPeriodsToNewEnd`, filtr `:894` `r.endDate >= boundary && r.endDate < newEnd` (boundary = dzień przed datą zmiany). Przedłuża KAŻDY okres kończący się po dacie zmiany, nie tylko te, które kończyły się razem z umową.
- Kroki: obiekt A (opiekun A) — umowa do 2027-06-30, okresy: kamery do 2027-06-30, GI do **2027-01-31** (klient rezygnuje z grupy), OFI do **2026-11-30** (dzień przed zmianą). Odnowienie od 2026-12-01 na 24 mies. → 201, wszystkie trzy okresy kończą się **2028-11-30**, flagi `has_gi`/`has_ofi` = true.
- Skutek: zakończone usługi wracają w kartotece, analityce (przekrój usług), planowaniu (np. podjazdy GI) — po cichu, jedyny ślad to linia w historii obiektu.
- Poprawka: przedłużać tylko okresy, które kończyły się razem z umową: `r.endDate >= before.expectedEndDate` (gdy `before.expectedEndDate` jest NULL — nic), ewentualnie z tolerancją kilku dni. Okresy kończące się wcześniej — zostawić i pokazać w arkuszu („GI kończy się 2027-01-31 — przedłużyć?”). Test: ten scenariusz do `test-pipeline-faza2-review` (W2-3).

### W3-3. `CHANGES_NEED_OBJECTS_EDIT` jest kosmetyczne: te same zmiany kartoteki przechodzą polami arkusza. ODTWORZONE
- Gdzie: `leads.ts` `POST /win` — porównanie `override` z `winChanges(ctx.object, values, today)` (ok. `:2812`), a `values` to prefill NADPISANY kluczami z body (`WIN_INPUT_KEYS`: `monthlyAmount`, `monthlyGi`, `monthlyOfi`, `contractLengthMonths`, `cameraCount`…). Kamery mają blokadę zmniejszenia, kwoty i długość umowy — żadnej.
- Kroki (opiekun A, odnowienie własnego obiektu: ZDW 400, GI 100): `changes:{monthlyZdw:0}` → 403 `CHANGES_NEED_OBJECTS_EDIT`; zaraz potem `monthlyAmount:100, monthlyGi:100` → **201**, ZDW 400 → **0**. `contractLengthMonths: 1200` → **201**, koniec umowy **2126-11-30** (i wszystkie okresy przedłużone do 2126 przez W3-2).
- To samo w trybie zlecenia przez nie-opiekuna (R4): A na obiekcie B `monthlyAmount: 50` → zlecenie z „ZDW 900 → 50”; biuro `apply-to-object` → 200 bez żadnego potwierdzenia (stan zgodny z migawką, więc bez 409) — patrz D3-9.
- Poprawka (wybrać): (a) dla kont bez admin/`objects: edit` — obniżka linii abonamentu poniżej `before` → 400 jak przy kamerach („obniżkę wprowadza biuro”); (b) `contractLengthMonths` ∈ [1, 120] (walidacja ogólna, wszyscy); (c) jeżeli celem było „handlowiec tylko z oferty” — porównywać z `ctx.prefill.values`, a nie z wartościami z body. Testy: oba przypadki do `test-pipeline-faza2-review`.

## DROBNE

- **D3-1. Autor szansy zachowuje dostęp do projektów po przekazaniu szansy.** ODTWORZONE: szansa A przepisana na B (`salesperson_id`), A nadal `GET`/`PUT data` → 200. Wynika z `leadVisibleSql` (`salesperson_id = ja OR created_by = ja`, `sales-scope.ts:160`) — designer jest spójny z widocznością szansy. Jeśli „przekazana = tracę dostęp”, zmiana dotyczy całego modułu handlowego (do decyzji właściciela), nie tylko projektów.
- **D3-2. Prośba o projekt przeżywa kosz i przegraną.** ODTWORZONE: szansa z oczekującą prośbą → `DELETE /leads/:id` 200, wydarzenie `przygotowanie` dalej `planned`, prośba `pending` (lista techników ją ukrywa, kalendarz nie). Przegrana szansa: technik `POST …/lead-requests/:rid/project` → 201. Poprawka: przy koszu i przegranej anulować oczekujące prośby i ich wydarzenia; w trasie technika 409 `LEAD_CLOSED`.
- **D3-3. `offer-from-project` na zamkniętej szansie.** ODTWORZONE: przegrana → 201 (oferta bez zmiany etapu), wygrana → 201 (nowy szkic po zamknięciu pozostałych ofert przy wygranej). Podwójne wywołanie → druga oferta (to akurat zgodne z „wariantami”). Poprawka: 409 `LEAD_CLOSED` dla `przegrany`, a dla `wygrany` z `orderId`/`wonChanges`.
- **D3-4. `offer-from-project` przyjmuje pakiet dowolnej kategorii** (`lead-projects.ts:389` sprawdza tylko `active`). ODTWORZONE: pakiet `sswin` → 201. Poprawka: `pkg.category === "cctv"` (lista `packages` w GET i tak jest tylko CCTV).
- **D3-5. Prośba: brak sensownych granic.** ODTWORZONE: 6× prośba+wycofanie → 6 anulowanych wydarzeń w kalendarzu technicznym (+ wpisy dziennika, SSE do działu); `dueDate: "1999-01-01"` → 201. Poprawka: `dueDate ≥ dziś`; po wycofaniu ponowna prośba w ciągu np. 10 min reaktywuje to samo wydarzenie zamiast nowego.
- **D3-6. Objętość projektu bez sufitu, a pisze go teraz szersza grupa.** ODTWORZONE (5 × 1 MB snapshotów przez handlowca → 201). Limit to 30 MB na żądanie × 30 snapshotów + dowolna liczba zdjęć i planów (≈1 GB+ na projekt). `stateBodyLimit` (`monitoring.ts:100`) nadal nieużywany. Poprawka: limit sumy bajtów na projekt (stan + snapshoty + zdjęcia + plany) albo liczby zdjęć/planów.
- **D3-7. Handlowiec kasuje projekt założony przez technika i projekt z ofertami.** ODTWORZONE (W3-1; projekt z ofertą → `offers.monitoring_project_id = NULL`, w ofercie zostaje tylko notatka). Poprawka: w trybie szansy `DELETE` tylko `created_by = ja` i bez ofert, albo miękkie usuwanie.
- **D3-8. `stateToken` nie wiąże zlecenia.** `orders.ts:381`: `sha1([objectId, state])[:16]` — deterministyczny; token z 409 zlecenia X przechodzi dla zlecenia Y na tym samym obiekcie i stanie (potwierdza wtedy różnicę Y, której biuro nie widziało). Ryzyko małe (biuro z `objects: edit`). Poprawka: hash z `orderId` i różnicy (`changes`), nie tylko ze stanu.
- **D3-9. Obniżki z wygranej przechodzą przez „Wprowadź do kartoteki” bez potwierdzenia.** ODTWORZONE (R4: „ZDW 900 → 50”, 200 przy pierwszym kliknięciu). Zgodne z decyzją „jawne kliknięcie biura”, ale skoro to jedyna kontrola K2-1 dla nie-opiekuna — front powinien zawsze pokazać „było → będzie” przed zapisem i wyróżnić obniżki/skrócenia (albo backend: obniżka linii = wymagane `confirmCurrent`).
- **D3-10. Zdjęcia bez sprawdzenia sygnatury** (`monitoring.ts:624`, plany ją mają). Nieszkodliwe dziś (`thumbnail` z `nosniff` i zadeklarowanym typem, w ofercie jako `<img src=data:…>`), ale dla spójności warto dołożyć `overlayImageSignatureOk`.

## Sprawdzone, bez zastrzeżeń
- **Lista tras `/monitoring` (z kodu) = tabela P3.** 33 trasy w `monitoring.ts` (`GET /`, `by-object`, `pick/objects`, 3× `lead-requests`, `POST /`, `GET/PUT/DELETE /:id`, `PUT data`, `GET offer`, `GET thumbnail`, `GET/POST photos`, `PUT/DELETE photos/:id`, `GET/POST overlays`, `PUT/DELETE overlays/:id`, `POST dwg-import`, `GET/DELETE dwg-import/:jobId`, `GET …/image`, `GET/POST snapshots`, `GET/PUT/DELETE snapshots/:id`) — każda woła `assertProjectAccess`/`projectVisibleSql`/`requireTechnical`. Pominiętych nie ma; brak SSE, kopiowania/duplikowania i plików statycznych pod `/api/monitoring`. Prefiks `/monitoring` w `API_TAB_MAP` nie łapie `/monitored-objects` (`path === prefix || startsWith(prefix + "/")`).
- **Id nie-cyfrowe:** `55.0`, `0x37`, `55e0`, `+55`, `%2055`, `55%20`, `55/`, `%2B55` → 404 (GET, thumbnail; A i B). `055` → 200 tylko dla właściciela (to samo id, kontrola wierszowa działa — bez znaczenia). `objectId` w PUT jako `"7.0"`, `" 7"`, obcy obiekt → 403 w trybie szansy. `?eventId=0x1` → 400. `offer-from-project {projectId:"55"}` (string) → 400.
- **Technik bez `handlowy/*`** (`technical/projekty: view`): `lead-requests` zwraca skrót szansy bez kwot i bez kontaktów (klucze: tytuł, etap, rodzaj, klient+NIP, obiekt, adres, mapa, współrzędne, rodzaj obiektu, usługi, szacunek kamer, handlowiec) — zgodnie z kontraktem. Handlowiec → `lead-requests` 403.
- **Wydarzenie prośby:** `department: technical`, `type: przygotowanie`, bez `lead_id`, bez technika; handlowiec `GET /calendar/events/:id` → 403. Opis zawiera klienta, NIP, adres, usługi, handlowca — bez kwot.
- **Szablony kamer:** zapis tylko `technical/szablony` (writeTabs) — tryb `tpl-ro` w designerze to tylko UI, ale backend pilnuje (P3 test + `API_TAB_MAP`). `GET /camera-models` nie ma pól cenowych.
- **designer.html `?back=`** (`designer.html:1502`): `^\/(?![\/\\])[A-Za-z0-9\/_\-?=&.%]*$` — odrzuca `javascript:`, `//host`, `/\host`, białe znaki, `:`; `%2F%2Fhost` zostaje ścieżką (przeglądarka nie dekoduje tego do autorytetu). Nawigacja tylko w obrębie originu; przycisk wstawiany przez `a.href`, bez innerHTML z parametru. Bez zastrzeżeń.
- **Migracja 0125:** addytywna (kolumny NULL, nowa tabela, indeksy), `when` 1789300032000 > 0124, journal uporządkowany; Drizzle (`schema.ts:1463–1465`, `:2511`, `:4519–4542`) = SQL; `foreign_keys = 1`. Usunięcie projektu → `offers.monitoring_project_id` NULL (ODTWORZONE); twarde usunięcie szansy → projekty `lead_id` NULL (niewidoczne dla handlowca), prośby CASCADE; kosz (miękkie) → projekty niewidoczne (`deleted_at IS NULL` w `projectVisibleSql`).
- **Lead-projects:** `POST /leads/:id/project` na cudzej/w koszu → 404, niekompletna wizja → `PROJECT_NOT_READY`, przegrana → `LEAD_CLOSED` (test P3); `offer-from-project` z projektem innej szansy → 404; wycofanie prośby wymaga widoczności szansy.
- Testy na kopii: `test-pipeline-faza2-review`, `test-pipeline-faza3` — zielone.

## Kolejność napraw
1. **K3-1** (XSS w ofercie HTML) — przed wpuszczeniem handlowców do designera na produkcji.
2. **W3-1**, **W3-2**, **W3-3** (+ D3-9 we froncie „Wprowadź do kartoteki”).
3. Drobne: D3-2, D3-3, D3-4, D3-7 razem (jedno miejsce: stan szansy/projektu), potem D3-5, D3-6, D3-8, D3-10. D3-1 — decyzja właściciela.
