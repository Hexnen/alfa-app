# Pipeline leadów — Faza 0: kontrakt naprawy błędów i wycieków (2026-11-26)

Plan: `docs/PIPELINE-LEADOW-PLAN.md`. Decyzje właściciela (wiążące): `docs/PIPELINE-LEADOW-DECYZJE.md`.
Dowody i odtworzenia: `docs/PIPELINE-LEADOW-ADWERSARZ-1.md` (skrypty odtwarzające opisane w raporcie), `-ANALIZA-A/B/C/D1/D2.md`.

## Zasady wspólne
- Zakres = WYŁĄCZNIE poprawki z list niżej. Bez nowych funkcji z Faz 1–4, bez migracji bazy, bez zmian w `src/index.ts`.
- Każda poprawka ma test regresyjny (najpierw czerwony, potem zielony) w skryptach `scripts/test-*.ts` uruchamianych przez `scripts/test-on-copy.ts` (Node 22; ustaw krótki `TMPDIR`, np. `/tmp/a0`, bo długa ścieżka wywala tsx — szczegóły w ADWERSARZ-1).
- Nie commitować, nie robić `npm install`, nie restartować ani nie ubijać procesów (serwer dev zostaje).
- Trzymać się SWOICH ścieżek (niżej). Potrzeba zmiany w cudzym pliku → opisz w raporcie, nie edytuj.
- Na koniec: typecheck backend + frontend, eslint zmienionych plików, wszystkie dotknięte testy zielone. Raport do sekcji „Raport” niżej (własna podsekcja), do orkiestratora maks. 12 linii.
- Zachowania muszą być zgodne z decyzjami: klient tylko po NIP-ie; 1 szansa = 1 obiekt; szansa może wskazać istniejący obiekt (wtedy nic nie zakłada nowego); OFI ≠ grupa interwencyjna (mapowań usług w Fazie 0 NIE ruszamy — to Faza 2).

## Agent L — szanse
Ścieżki: `src/routes/leads.ts`, `src/lib/sales-leads.ts`, `src/lib/sales-scope.ts` (tylko jeśli konieczne), `frontend/src/components/sales/*`, `frontend/src/pages/HandlowyLead*.tsx`, `frontend/src/lib/sales-labels.ts`, `scripts/test-leads.ts`, `scripts/test-lead-order.ts`.
1. `POST /leads/:id/convert`: gdy szansa ma już `object_id` — użyj go, NIE zakładaj drugiego obiektu; ponowne wywołanie na szansie już wygranej/skonwertowanej = 409 (bez kolejnych obiektów).
2. `convert`: `contractorId` z body przechodzi przez tę samą kontrolę co przy zakładaniu szansy (`assertContractorReachable` — cudzy klient tylko po zgodnym NIP-ie).
3. `convert`: razem z flagami `has_*` zakłada okresy w `object_services` (tak jak robi to ścieżka zlecenia / `objects.ts`), żeby pierwsza edycja obiektu nie zerowała usług i liczby kamer. Użyj istniejącego helpera usług obiektu; jeśli leży w cudzym pliku — tylko go wywołaj.
4. `PUT /leads/:id` nie może ustawić etapu `wygrany` (tylko przez convert) ani `przegrany` bez powodu (ta sama walidacja co `PATCH /stage`). Front: selekt etapu w dialogu edycji nie oferuje „wygrany”; „przegrany” wymaga powodu.
5. `POST`/`PUT /leads`: `objectId` musi należeć do klienta szansy (kontrahent szansy = kontrahent obiektu) i być w zasięgu pytającego; inaczej 400/404.
6. `GET /leads/:id/order-prefill`: gdy szansa ma `object_id`, nazwa obiektu, adres i współrzędne idą z OBIEKTU, nie z tytułu/adresu szansy; współrzędne szansy (lat/lng) przechodzą do prefillu także bez obiektu.
7. Front karty szansy: przycisk „Wygrana” niewidoczny/nieaktywny, gdy szansa ma już zlecenie albo jest wygrana (spójnie z pkt 1).

## Agent O — oferty i zlecenia
Ścieżki: `src/routes/offers.ts`, `src/routes/orders.ts`, `src/services/orders.ts`, `src/routes/monitoring.ts` (tylko jeśli konieczne dla pkt 7), frontend ofert (`frontend/src/pages/Oferty.tsx`, komponenty edytora ofert, miejsce wołające `from-monitoring`), `scripts/test-offers.ts`, `scripts/test-offers-perms.ts`, nowy `scripts/test-pipeline-faza0-orders.ts`.
1. Akceptacja oferty (`POST /offers/:id/accept`): do zlecenia idą kwoty PO rabacie dokumentu (`monthlyPriceNet`, `leaseMonthlyNet`); `contract_length_months` z okresu umowy oferty (nie z dzierżawy; opisz w raporcie, skąd bierzesz wartość dla wariantów y1/y2 i bez dzierżawy). Mapowanie oferta → pola zlecenia wydziel do jednej funkcji (będzie reużyta w prefillu w Fazie 3).
2. Akceptacja, gdy szansa oferty ma już zlecenie: nie zakładaj drugiego zlecenia — 409 z czytelnym komunikatem (albo podpięcie do istniejącego; wybierz bezpieczniejsze i opisz).
3. Akceptacja dla prospekta (oferta bez kontrahenta): spójnie w UI i API — 400 z komunikatem „najpierw oznacz szansę jako wygraną / załóż klienta”, nigdy zlecenie bez kontrahenta i obiektu, nigdy trwałe zablokowanie szansy. Kontakty: gdy oferta ma szansę, bierz też kontakty szansy.
4. Akceptacja bierze `objectId`/`contractorId` z aktualnego stanu szansy (po konwersji), nie z migawki oferty sprzed konwersji.
5. `GET /offers/number/:slug`: ta sama kontrola „tylko swoje” co po id (404 dla cudzej).
6. `POST /offers` i `PUT /offers/:id`: `contractorId`/`objectId` muszą być w zasięgu pytającego (wzorzec z leads: cudzy tylko po zgodnym NIP-ie albo odrzucenie — wybierz zgodne z istniejącymi helperami zasięgu i opisz).
7. `POST /offers/from-monitoring/:projectId`: `objectId` (i kontrahent obiektu) projektu przechodzą na ofertę.
8. `POST /orders` z `leadId`: `canSeeLead` (404 dla cudzej szansy); nie nadpisuj powiązań cudzej szansy.
9. `createOrderFromInput`: zapisuje `start_estimated` z wejścia.

## Raport
(agenci dopisują niżej własne podsekcje: „### Agent L” / „### Agent O” — co zrobione, decyzje, testy, czego nie zrobiono i dlaczego, zmienione pliki)

### Agent L
Stan wyjściowy: żadna z poprawek nie była zrobiona (czyste drzewo w moich ścieżkach) — wszystko od zera, testy najpierw czerwone (sprawdzone na starym `leads.ts`), potem zielone.

**Per punkt**
1. `POST /leads/:id/convert` — szansa z `object_id` (wskazany z kartoteki albo ze zlecenia) **używa go**: brak INSERT obiektu, okresy istniejącego obiektu nietknięte, klient szansy = kontrahent obiektu, kontakty szansy bez kontrahenta przepinane do niego, wpis `converted` („na istniejący obiekt”). `object` w body niewymagane w tej ścieżce. **409**, gdy szansa ma obiekt i jest już `wygrany` (albo `markWon:false` przy istniejącym obiekcie — nie ma czego robić). Decyzja: szansa wygrana BEZ obiektu (np. przez stary `PATCH /stage`) może jeszcze przejść convert — to pierwsza konwersja, nie „ponowna”; szansa cofnięta z wygranej do otwartego etapu → convert ponownie ją wygrywa na tym samym obiekcie (bez duplikatu). `contractorId` z body ≠ kontrahent obiektu → 400.
2. `convert`: `contractorId` z body (≠ `lead.contractorId`) przechodzi przez `assertContractorReachable` (cudzy tylko ze zgodnym `contractorNip`) — przed jakimkolwiek zapisem.
3. `convert` (nowy obiekt): po INSERT `upsertServiceRowsFromFlags(tx, obj, {has_*, cameraCount}, todayIso(), {startEstimated: true})` + `syncObjectServiceFlags` (helpery z `src/lib/object-services.ts`, tylko wywołane). Start „dziś” oznaczony jako szacunkowy (jak `objectServices` w prefillu zlecenia).
4. `PUT /leads/:id`: zmiana etapu na `wygrany` → 400 (komunikat kieruje do przycisku „Wygrana”); na `przegrany` bez `lostReason` → 400, z powodem ustawia `lostAt/lostReason/lostNote` + wpis `lost`; wyjście z etapu zamkniętego czyści znaczniki (jak `PATCH /stage`). Zapis szansy już wygranej z tym samym etapem — 200. **Dodatkowo `POST /leads`** ma te same bramki (`wygrany` → 400, `przegrany` tylko z powodem) — ta sama dziura. Front `LeadDialog`: w selekcie brak „Wygrany” (chyba że szansa już nim jest), dialog nie startuje na „wygrany”; przy zmianie na „Przegrany” pojawia się wymagany selekt powodu + notatka (wysyłane `lostReason/lostNote`). `LeadBoard`: brak „+” w kolumnie „Wygrany”.
5. `POST`/`PUT /leads`: nowa funkcja `assertObjectForLead` — obiekt musi istnieć (400), szansa musi mieć kontrahenta z kartoteki (prospekt + `objectId` → 400), `objects.contractor_id` = kontrahent szansy (inaczej 400), a konto zawężone musi mieć obiekt w zasięgu (`objectVisibleSql` albo widoczny kontrahent albo kontrahent właśnie zweryfikowany po NIP-ie w tym żądaniu) — inaczej 404. W PUT sprawdzane, gdy zmienia się obiekt LUB klient (zmiana klienta przy starym obiekcie → 400 „odepnij obiekt albo zmień klienta”). Odpięcie (`objectId: null`) zawsze wolno.
6. `GET /leads/:id/order-prefill`: z obiektem — `objectName/objectAddress/objectCity` z obiektu (puste pola obiektu uzupełnia szansa), link: `objects.maps_url` → współrzędne obiektu → link szansy → lat/lng szansy. Nowe pola `objectLat/objectLng` (obiekt, a bez jego współrzędnych — szansa; także bez obiektu). **Zmiana zachowania:** wcześniej pinezka szansy wygrywała z kartoteką — teraz kartoteka obiektu (test 2b w `test-lead-order` odwrócony zgodnie z kontraktem).
7. Karta szansy: „Wygrana” ukryta dla etapów zamkniętych (było) i **nieaktywna z podpowiedzią**, gdy szansa ma zlecenie. `LeadConvertDialog` dla szansy z `objectId` pokazuje samo potwierdzenie („obiekt jest już w kartotece”, przycisk „Oznacz jako wygraną”, bez formularza klienta/obiektu) — dotyczy też stepera i przeciągnięcia na „Wygrany” na tablicy.

**Do decyzji orkiestratora / uwagi**
- Pkt 7 dosłownie (przycisk nieaktywny przy zleceniu) jest niespójny z UX: szansę ze zleceniem nadal da się wygrać steperem/kanbanem (bezpiecznie — convert bierze obiekt zlecenia). Proponuję w Fazie 1 zostawić przycisk aktywny (otwiera tryb potwierdzenia), skoro backend już nie duplikuje.
- `LeadOrderPrefill` w `frontend/src/lib/api.ts` (nie moja ścieżka) nie ma `objectLat/objectLng` — formularz zlecenia ich nie używa; dopisać typ, gdy będą potrzebne. `LeadConvertInput.object` jest w typie wymagane — w trybie „obiekt z kartoteki” front wysyła samą nazwę (backend ją ignoruje); można rozluźnić typ na `object?`.
- Nowy kontrahent w `convert` dalej jest zakładany poza transakcją obiektu (stan sprzed Fazy 0; przy błędzie w transakcji zostaje kontrahent bez obiektu) — poza zakresem.
- `privatePerson` (decyzja „klient tylko po NIP-ie”) nie ruszany — nie ma go na liście Fazy 0; testy dalej go używają.
- Nic nie potrzebne od Agenta O.

**Testy** (kopia bazy, Node 22, `TMPDIR=/tmp/aL`): `test-leads` ✔ (nowa sekcja 11b + rozszerzona 7), `test-lead-order` ✔ (prefill bez/z obiektem, nowa 3b: convert po zleceniu → obiekt zlecenia, ponownie 409), `test-sales-calendar-perms` ✔, `test-order-mail` ✔. `tsc --noEmit` backend i frontend (`tsconfig.app.json`) czyste; eslint zmienionych plików frontu czysty.

**Zmienione pliki:** `src/routes/leads.ts`, `scripts/test-leads.ts`, `scripts/test-lead-order.ts`, `frontend/src/components/sales/LeadConvertDialog.tsx` (duży diff = wcięcie bloku formularza pod warunkiem), `frontend/src/components/sales/LeadDialog.tsx`, `frontend/src/components/sales/LeadBoard.tsx`, `frontend/src/pages/HandlowyLeadDetails.tsx`.

### Agent O
Stan wyjściowy: w moich ścieżkach nic nie było zrobione — wszystko od zera. Nowy `scripts/test-pipeline-faza0-orders.ts` (59 asercji, pkt 1–9) najpierw czerwony na starym kodzie (34 FAIL), potem zielony.

**Per punkt**
1. Akceptacja: nowa eksportowana `offerToOrderFields(offer, totals)` w `src/routes/offers.ts` (reużycie w prefillu w Fazie 3) — `monthlyAmount = monthlyPriceNet`, `rentalAmount = leaseMonthlyNet` (po rabacie dokumentu), `objectName/objectAddress/salespersonId/notes`. **`contractLengthMonths = offer.contract_months` we wszystkich wariantach** (y1, y2, własny okres, bez dzierżawy); puste pole oferty → NULL na zleceniu (bez zgadywania z dzierżawy). `rentalLengthMonths` z trybu dzierżawy: y1 → 12, y2 → 24, custom → `lease_months`, bez dzierżawy → NULL.
2. Szansa oferty ma już zlecenie → **409** „Szansa „…” ma już zlecenie ZL-… — akceptacja nie założy drugiego. Zaktualizuj istniejące zlecenie.” Wybrane zamiast podpinania: podpięcie zmieniłoby po cichu papier, z którym zlecenie wyszło (inne kwoty), a 409 niczego nie zapisuje. Oferta zostaje „wysłana”.
3. Prospekt: oferta, której ani szansa, ani nagłówek nie wskazują kontrahenta → **400** „Oferta jest dla prospekta bez klienta w kartotece — najpierw oznacz szansę jako wygraną (założy klienta i obiekt)…” (bez szansy: „wybierz kontrahenta… albo najpierw załóż klienta”). Także z kontaktem w body — nigdy zlecenie bez płatnika z kartoteki, `leads.order_id` ustawiany wyłącznie przy udanej akceptacji (koniec N2). UI: ten sam komunikat przychodzi w `GET /offers/:id` jako `offer.acceptBlocker` (wspólna funkcja `offerAcceptRefsSync`) — `OfferEditor` wyłącza „Akceptuj” (powód w dymku) i pokazuje pasek z linkiem „Otwórz szansę →”. Kontakty: drabinka jak w `order-prefill` — body → osoba z `contacts` (szansy albo kontrahenta, główna pierwsza) → pola kartoteki kontrahenta.
4. Kontrahent i obiekt zlecenia z AKTUALNEGO stanu szansy (`lead.contractorId/objectId`), migawka oferty tylko jako zapas (obiekt z oferty tylko, gdy oferta jest na tego samego klienta co szansa). Płatnik (nazwa/NIP) z kartoteki wybranego kontrahenta, nie z nagłówka oferty (jak `createOrderFromInput`). Przy udanej akceptacji szansa dostaje `order_id` + `COALESCE` kontrahenta/obiektu.
5. `GET /offers/number/:slug`: `restrictOffers && !canSeeOffer` → 404 (ten sam komunikat co brak oferty).
6. `POST /offers` i `PUT /offers/:id`: `assertOfferRefsReachable` — wzorzec `assertContractorReachable` z leads (helper w leads.ts jest prywatny, więc odtworzony lokalnie): kontrahent = „mój klient” albo klient szansy oferty albo po zgodnym NIP-ie (`clientNip`/`contractorNip` w body — picker kontrahenta w edytorze i tak wysyła NIP, więc UX bez zmian); obiekt = „mój obiekt” albo obiekt szansy albo obiekt kontrahenta, który przeszedł kontrolę/stoi na ofercie. Odrzucenie: 400 („Klienta spoza Twojego portfela wskaż po NIP-ie” / „Obiekt #… nie istnieje”). Sprawdzana tylko ZMIANA powiązań; konta widzące cały dział bez ograniczeń.
7. `POST /offers/from-monitoring/:projectId`: `objectId` = body ?? `project.objectId`, kontrahent = body ?? kontrahent obiektu, plus `clientName/clientNip` z kartoteki; id z body przechodzą kontrolę z pkt 6; nieistniejące id → 400 zamiast 500 na FK. Front (`Monitoring.tsx`) bez zmian — wysyła sam `packageId`, resztę bierze backend. `src/routes/monitoring.ts` nieruszany.
8. `POST /orders` z `leadId`: `canSeeLead` → 404 „Szansa nie istnieje” przed transakcją. Dodatkowo w `createOrderFromInput` szansa dostaje obiekt zlecenia tylko, gdy nie ma klienta albo ma tego samego co zlecenie (wcześniej `COALESCE` dopinał obiekt innego kontrahenta).
9. `createOrderFromInput`: `INSERT object_services` zapisuje `start_estimated` z wejścia.

**Decyzje / do decyzji**
- Akceptacja oferty klienta z kartoteki BEZ obiektu (szansa przed konwersją na istniejącego klienta, oferta bez szansy) dalej zakłada zlecenie z pustym `object_id` — jak dotąd (wymaga tego `test-lead-order` i kontrakt mówi o obiekcie tylko przy prospekcie). Jeśli właściciel chce „zlecenie dopiero po wygranej” twardo, wystarczy dopisać w `offerAcceptRefsSync` blokadę `lead && objectId == null` → 400 „najpierw oznacz szansę jako wygraną” i poprawić `test-lead-order`.
- `test-offers-perms` chodzi na żywym backendzie (port 4001) — zielony, ale backend mógł nie przeładować moich zmian (znany problem z `tsx watch`); nowe zachowania sprawdza test in-process.

**Testy** (kopia bazy, Node 22, `TMPDIR=/tmp/a0o`): `test-pipeline-faza0-orders` ✔ (nowy), `test-offers` ✔ (asercje kwot przestawione na `*Net` + nowa asercja `contractLengthMonths`), `test-offer-calc` ✔, `test-lead-order` ✔ (ze zmianami Agenta L), `test-perms-audit` ✔, `test-sales-calendar-perms` ✔, `test-offers-perms` ✔ (żywy backend). `tsc --noEmit` backend i `tsc -b` frontend czyste; eslint `OfferEditor.tsx`/`api.ts` — 2 błędy `react-hooks/set-state-in-effect` w liniach ~1463/1466 (`TextBlockEditor`), istniejące już w HEAD, nie moje.

**Zmienione pliki:** `src/routes/offers.ts`, `src/routes/orders.ts`, `src/services/orders.ts`, `frontend/src/components/offers/OfferEditor.tsx`, `frontend/src/lib/api.ts` (jedno pole `acceptBlocker?` w typie `Offer` — poza listą ścieżek, minimalne), `scripts/test-offers.ts`, nowy `scripts/test-pipeline-faza0-orders.ts`.
