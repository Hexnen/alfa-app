# Pipeline leadów — poprawki po QA (`docs/PIPELINE-QA-RAPORT.md`)

### Agent F4 — frontend: poprawki po QA (2026-11-26)

Zakres: `frontend/src` (bez `public/monitoring/designer.html`, bez backendu). Bez commitów i bez `npm install`.
Weryfikacja: `npx tsc --noEmit -p tsconfig.app.json` czysty. ESLint zmienionych plików bez nowych błędów; zostają stare: `LocationPicker` (`any`, Leaflet z CDN), `OfferEditor` (2× `set-state-in-effect` w edytorze opisów), `permissions.ts` (ostrzeżenie o nieużytym `eslint-disable`). Wszystkie były już w HEAD.
Uwaga dla następnych: `npx tsc -p .` we froncie nic nie sprawdza (referencje projektów). Typy sprawdza `-p tsconfig.app.json` albo `tsc -b`.

#### Znaleziska QA — stan

| # | Co zrobione |
|---|---|
| **W1** | API już przyjmuje `billing` na pozycji (`POST/PUT /offers/:id/items`), więc zmiana backendu nie była potrzebna. **(1)** W wierszu pozycji niebędącej sprzętem jest select „jednorazowo / co miesiąc” (`OfferSectionCard`, `data-testid=offer-item-billing`). Przy „co miesiąc” ustawia się `kind=subscription`. **(2)** Wyszukiwarka pozycji ma ostatni wiersz „Dodaj «…» jako własną pozycję” (`source: "manual"`, cena 0 do wpisania). Enter robi to samo, gdy nic z katalogu nie pasuje (`OfferItemPicker`). **(3)** Nowa pozycja usługowa lub ręczna w sekcji Abonament / OFI / GI albo z „abonament” w nazwie jest domyślnie miesięczna (`defaultMonthly` w `offersShared`). Towar z magazynu zawsze jest jednorazowy. **(4)** Przy pustym katalogu „Pusta sekcja” jest przyciskiem głównym. Sprawdzone: oferta handlowca z 0 pakietami ma „Razem miesięcznie 450 zł”, a przełączenie cyklu przelicza sumy (0/450 ⇄ 450/0). |
| **W2** | Pinezka wskazana w arkuszu braków wypełnia „Adres obiektu” (ulica + miasto). Pozycja jest wtedy zaliczona i opisana „Adres z pinezki — popraw, jeśli trzeba” (`LeadGateSheet` → `linkedAddress` → `AddressEditor`). Zamknięcie arkusza z wpisanymi danymi pyta „Zapisz bez przenoszenia / Odrzuć / Wróć” i niczego nie gubi. Sprawdzone: przy pozycjach kontakt, usługi, rodzaj, pinezka i adres brakuje tylko typu instalacji. Po zapisie: `address="ul. Chemików 7"`, `city="Płock"`, `lat/lng` ustawione. |
| **W3 (front)** | Źródło dublowania: `LocationPicker.onAddress` oddawał `display` („ulica, miasto”), a każdy formularz trzyma miasto osobno. Teraz w górę idzie sama ulica z numerem (`street`), a podpis pod mapą zostaje pełny. Dotyczy wszystkich użyć: szansa, arkusz, formularz zlecenia, publiczny formularz. Dla starych zapisów jest `joinAddress()` w `lib/utils.ts`: nie dokleja miasta, gdy adres już się nim kończy. Użyty na karcie szansy, karcie obiektu, w ofercie z szansy, w dialogu szansy, arkuszu braków i karcie prośby o projekt. Współrzędne: front wysyła pinezkę (`mapsUrl` + `lat/lng` w `PATCH /leads`, `objectLocationUrl` w prefillu wygranej). Gubi je backend — patrz „Dla backendu”. |
| **W4 (front)** | Biuro zakłada szansę na obiekcie z opiekunem: domyślny handlowiec = opiekun obiektu, dopasowany po nazwisku z `object-options.salespersonName` (`LeadDialog`). Etykieta „Twój klient” jest tylko dla opiekuna. Biuro widzi „Opiekun klienta: X” albo „bez opiekuna”. Prawdziwą regułę musi mieć backend — patrz niżej. |
| **W5** | Nie dotyczy frontu (`estimatedMonthly` przy wygranej) — patrz „Dla backendu”. |
| **W6** | Nie moje (designer — agent R5). |
| **W7** | `AccessGuard` owija trasy. Bez uprawnień nie ma już przekierowania na „/”: jest ekran „Brak dostępu do tej strony” z nazwą sekcji („Zlecenia”, „Administracja”…), przyciskiem „Wróć” (gdy jest historia w aplikacji) i „Przejdź do strony startowej”. Strona docelowa się nie montuje, więc nie ma strzałów 403. Sprawdzone: handlowiec na `/orders/403`, `/admin/users`, `/objects/1`, desktop i 390 px. |
| **W8** | `homePathFor()` w `auth/permissions.ts`: konto bez `contractors/objects/contracts` trafia z „/” na pierwszą dostępną zakładkę (pulpit handlowy jest pierwszy). Pozycja „Dashboard” w menu znika. Dashboard dla innych kont pokazuje „Zobacz wszystkie” tylko przy uprawnieniu. Sprawdzone: handlowiec „/” → `/handlowy/pulpit`, w menu same linki handlowe. |
| **Nadmiarowe pole (kamery, D4)** | Winny jest backend. `win-prefill` liczy kamery z oferty wyłącznie z parametru `cameras` sekcji pakietu, więc pozycje „6× kamera” dodane z magazynu dają `null`. Front pokazuje to, co przyjdzie. Patrz „Dla backendu”. |
| D1 | Nowa szansa zapisana z listy Leady otwiera od razu swoją kartę (`HandlowyLeady`). Edycja zostaje na liście. |
| D2 | Enter w wyszukiwarce pinezki wybiera zaznaczoną podpowiedź, a bez zaznaczenia pierwszą. Gdy lista jest jeszcze w drodze, wybiera pierwszą po jej przyjściu (`LocationPicker`). Wklejony link lub współrzędne w arkuszu i panelu „Co dalej” (`PinEditor`) dają pinezkę i adres z geokodera. Krótkie linki rozwija `resolveMapsLink`. |
| D3 | Nowa osoba kontaktowa w „Co dalej” / arkuszu bierze telefon i e-mail z szansy (`prospectPhone/Email`). Sprawdzone: pole telefonu było wypełnione `600100200`. |
| D4 | Patrz wyżej (backend). |
| D5 | „Wyślij” i „Odrzucona” w ofercie mają własne okno potwierdzenia (`useConfirm` z Kadr) zamiast `window.confirm`. Inne `confirm` w ofercie (usuń sekcję, przelicz) zostały — poza zgłoszeniem. |
| D6 | Nagłówek arkusza wygranej nie powtarza nazwy, gdy tytuł szansy = nazwa klienta (wąska edycja jednej linii w `LeadWinSheet`). |
| D7 | Szansa z karty obiektu (`prefill.objectId`) przechodzi przez `pickObject`: adres, pinezka (gdy backend ją poda), chipy usług z kartoteki, kamery „łącznie” = stan obecny, rodzaj obiektu (gdy backend go poda). Panel „Co dalej” przy komplecie skacze od razu do `readiness.maxStage` (bez wygranej), a nie etap po etapie. Pinezka i rodzaj obiektu wymagają pól w `GET /leads/object-options` — patrz „Dla backendu”. Nie klikane w przeglądarce (potrzebny obiekt w kartotece). |
| D8 | Oferta z szansy „rozbudowa” ma zakres „Rozbudowa”: szkic oraz `POST /offers` z `kind` (`HandlowyOferta`). Nad edytorem jest pasek „Obiekt dziś: usługi · N kamer · abonament X zł/mies.” z podpowiedzią, co wpisać przy rozbudowie. Nie klikane (jak D7). |
| D9 | Zmiana daty startu albo długości umowy w arkuszu przelicza „Koniec umowy” w tabelce „było → będzie” i liście zmian, tak samo jak serwer, chyba że ktoś wpisał koniec ręcznie (`LeadWinSheet`, wąska edycja). Surowy ISO w komunikatach 409 „Wprowadź do kartoteki” jest formatowany po stronie frontu (`humanizeIsoInText`). Backend też powinien to naprawić. |
| D10 | Nie dotyczy frontu (API zlecenia). |
| D11 | Telefon: ilość, cena i cykl pozycji mają 40 px (`md:h-7`), checkbox „Opcja dodatkowa” 20 px w etykiecie 44 px, „Usuń sekcję” i kosz 40 px. Krzyżyk zamykania wszystkich dialogów/arkuszy ma pole dotyku 44×44 (`ui/dialog.tsx`, ikona w tym samym miejscu, `sr-only` „Zamknij”). Pola liczb mają `inputMode="decimal"`. |
| D12 | `NIPField` ma `inputMode="numeric"`, więc wszędzie, gdzie jest NIP, otwiera się klawiatura cyfrowa. |
| D13 | Nie dotyczy frontu (500 w API). |
| D14 | Pusta sekcja z „+ Abonament/CCTV…” nosi nazwę kategorii, a nie „Nowa sekcja”. Komunikat „0 w bibliotece” dla konta bez klucza Ofert nie radzi „zapisz jako pakiet”. |
| D15 | Oferta z szansy w module handlowym: lista „Handlowiec” zablokowana na handlowcu szansy, bez listy wszystkich handlowców. |
| Uwaga z konsoli (400 `STAGE_GATE`) | `useLeadStageMove`: przy celu = następny etap i znanych brakach (`readiness.missing`) arkusz otwiera się bez strzału. Sprawdzone: kanban „nowy → kontakt” daje arkusz bez żadnego 4xx. Dalsze etapy dalej pyta serwer, bo lista jest kumulatywna. |
| S1 | Środowisko, nie dotyczy. |
| Uwaga: 7 kliknięć przy istniejącym obiekcie | Częściowo: D1 (−1 klik) i D7 (usługi/kamery z kartoteki). Automatycznego „Istniejący” przy kliencie z jednym obiektem świadomie nie robię, bo rozbudowa i nowy obiekt u tego samego klienta są równie częste. |

#### Dla backendu (agent po R5)

1. **W3 — współrzędne obiektu z wygranej.** `src/services/orders.ts`, `insertObjectStmt.run(...)` (~l. 552) nie zapisuje `objects.latitude/longitude`. Trzeba je wyciągnąć z `body.objectLocationUrl` (`parseMapsUrlInput`/`parseCoords` z `src/lib/maps-url.ts`). Przy wygranej z szansy alternatywnie wziąć `lead.lat/lng` (szansa je ma: `PATCH /leads/:id/object`, `PUT /leads`).
2. **W3 — dublowane miasto w danych.** Zapis `address` szansy (`src/routes/leads.ts` l. 1173 i 3281, `cleanAddressLine`) oraz `objectAddress` zlecenia i obiektu powinien obcinać końcowy człon równy `city` (`"ul. Chemików 7, Płock"` + `city="Płock"` → `"ul. Chemików 7"`). `GET /leads/:id/offer-defaults` → `address` składać bez dublowania. Front od teraz wysyła samą ulicę, ale stare rekordy i API zostają.
3. **W4.** `POST /leads` bez `salespersonId` od konta bez własnego rekordu handlowca (biuro): domyślnie opiekun obiektu (`objects.salesperson_id`), potem kontrahenta. `GET /leads/nip-check` → `contractor.mine` dla biura nie powinno znaczyć „opiekun”. Front porównuje już `contractor.salespersonId` z własnym handlowcem.
4. **W5.** `POST /leads/:id/win`: `leads.estimated_monthly` = wygrana łączna kwota (`values.monthlyAmount`), żeby KPI „Wygrane…zł/mies.”, lejek i karta szansy widziały kwotę.
5. **D4 / nadmiarowe pole kamer.** `src/routes/leads.ts` ~l. 2466 `offerCameras` liczy tylko `params.cameras` sekcji `cctv`. Do tego trzeba doliczyć ilość pozycji sprzętu-kamer w liczonych sekcjach `cctv` (pozycje `source=warehouse` z kartoteki o kategorii/typie kamery, bez opcji i wariantów niewybranych). **Rozbudowa** (`lead.kind="rozbudowa"`): oferta zawiera przyrost, więc prefill `cameraCount` = `object.cameraCount + offerCameras` (źródło `offer`), chyba że szansa ma stan docelowy.
6. **D7.** `GET /leads/object-options` (l. ~2020): dodać `mapsUrl` (albo z `latitude/longitude`) i `objectKind`. Front ma już pola w `LeadObjectOption` (`mapsUrl?`, `objectKind?`) i sam je wykorzysta.
7. **D8.** `POST /offers {leadId}` bez `kind`: domyślnie `rozbudowa` dla szansy `kind="rozbudowa"`. Front wysyła już `kind` z `HandlowyOferta`, ale inne wejścia, np. „oferta z projektu”, nie.
8. **D9.** `src/routes/orders.ts` l. 448: „Zmiany z tego zlecenia wprowadzono już ${order.appliedAt}” — sformatować datę po polsku.
9. **W1 (opcjonalnie).** Nic nie jest wymagane. Do rozważenia: `POST /offers/:id/items` z `source=service` mógłby domyślnie brać `billing=monthly` dla usług oznaczonych w katalogu jako abonament (dziś decyduje front).

#### Co klikane i na czym

- Prawdziwy backend dev (`:4000`/`:4001`), headless Chromium ze scratchpadu QA, desktop 1366×800 i telefon 390×844. Logowanie jak w QA: konto `users` + `createSession` (`scratchpad/f4/setup.ts`, konta `qa-pipe-f4-*`). Skrypty i zrzuty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/f4/` (`t1`–`t4.mjs`, `shots/`).
  - **W7/W8:** `d|m-w7-noaccess`, `d|m-w8-home`.
  - **W2:** `d|m-w2-map`, `d|m-w2-sheet`, `m-w2-confirm-close`.
  - **W1/D14/D11:** `d|m-w1-addpkg`, `d|m-w1-picker`, `d|m-w1-offer`.
  - **D5:** `d-d5-send-confirm`.
  - Poziomy scroll 0 px w arkuszu i ofercie na 390 px.
- Nie klikane (tylko kod + tsc): D7, D8, W4 (front), D9, D6. Wymagają obiektu w kartotece, biura albo wygranej.
- Backend przeładowywał się w trakcie (jedno 500 na `/auth/me`, powtórzone z sukcesem).

#### Sprzątanie

- Przez API usunięte: oferty-szkice 739 i 740, kontakt 23, handlowiec 93, konto 287 (handlowiec testowy). Szanse 23 i 24 tylko miękko (`DELETE /leads/:id` → kosz).
- **Zostało (nie da się przez API, w bazie nic nie ruszałem):**
  - szanse 23, 24 w koszu (`leads.deleted_at`);
  - konto admina testowego **288** `qa-pipe-f4-admin@example.invalid` z 1 sesją („Nie można usunąć własnego konta”, a innego admina nie zakładałem);
  - ok. 13 wpisów `activity_log` (szanse 23/24, konta 287/288);
  - zużyte numery OF/2026/11/001–002.
- Weryfikacja: `GET /leads?search=QA-PIPE F4` → 0, `GET /contacts?search=QA-PIPE` → 0, odczyt DB (tylko SELECT): 0 ofert/kontaktów/handlowców F4.

### Agent B5 — backend: poprawki po QA (2026-11-26)

Zakres: backend (`src/`), minimalnie typy w `frontend/src/lib/api.ts` (pola opcjonalne). Bez migracji, bez commitów, bez `npm install`, bez `src/index.ts` i designera.
**Wynik:** `tsc` backendu i `tsc -p tsconfig.app.json` frontu czyste. Na kopii bazy zielone: nowy `scripts/test-pipeline-qa-b5.ts` (50 asercji, każde znalezisko z regresją) oraz faza3, faza3-review, faza2-review, faza2-readiness, faza2-services, faza1, faza0-orders, leads, lead-order, offers, offer-calc, sales-calendar, sales-calendar-perms, perms-audit, catalog-perms, analytics, object-services, monitoring-plan-images.
Jedyna zmiana asercji w starych testach: `test-leads` — lista pól `nip-check.contractor` poszerzona o `reachable`.

#### Wspólne helpery (`src/lib/maps-url.ts`)
- `stripTrailingCity(address, city)` — po `cleanAddressLine` zdejmuje z końca człony równe miastu (bez wielkości liter, także „09-400 Płock”); zostawia co najmniej jeden człon („Płock” sam zostaje, „ul. Płocka 1” nietknięte).
- `joinAddress(address, city)` — „ulica, miasto” bez dublowania (lustro `joinAddress` frontu).
- `pinCoords(mapsUrl, lat, lng)` — jawne lat/lng, a bez nich współrzędne z linku (`@lat,lng`, `?q=`, `!3d!4d`); krótki link → null. `mapsUrlFromCoords(lat, lng)` → `https://www.google.com/maps?q=lat,lng`.

#### Lista „Dla backendu” F4 i polecenie orkiestratora
| # | Co zrobione |
|---|---|
| 1. W3 współrzędne | `createOrderInTransactionSync` (`src/services/orders.ts`): nowy obiekt dostaje `latitude/longitude` z linku pinezki zlecenia, a gdy link ich nie niesie (krótki `maps.app.goo.gl`) albo pinezka szansy to same współrzędne — z szansy (`leads.lat/lng`), o ile zlecenie nie wskazało innej lokalizacji. `maps_url` = link, a bez linku — `?q=lat,lng`. Działa dla wygranej i dla `POST /orders` z `leadId`. `PATCH /leads/:id/object`: sam link ze współrzędnymi uzupełnia lat/lng (szansy albo pustej kartoteki, nigdy jako konflikt 409). |
| 2. W3 adres | Jeden helper `stripTrailingCity` we wszystkich wejściach: `POST/PUT /leads` (PUT z samym adresem bierze miasto z zapisu; samo nowe miasto czyści stary adres), `PATCH /leads/:id/object`, `POST/PUT /objects`, `parseOrderFields` (zlecenie, publiczny formularz, wygrana). `GET /leads/:id/offer-defaults` i prefill `POST /offers {leadId}` składają adres przez `joinAddress`. Starych rekordów w bazie nie przepisywałem (front i tak składa przez `joinAddress`). |
| 3. W4 | `POST /leads` od konta bez własnego rekordu handlowca z `handlowy/wszystkie` (biuro/admin), bez `salespersonId` albo z `null`: opiekun obiektu → opiekun klienta (`defaultLeadOwner`) → bez handlowca. Jawny `salespersonId` wygrywa. Handlowiec i kierownik z własnym rekordem — jak dotąd (on sam). Szansa bez handlowca: widoczna dla `handlowy/wszystkie`; `LeadJson.noOwner: boolean` (front: „bez opiekuna”). `nip-check`: u konta widzącego wszystko `contractor.mine` = „jestem opiekunem” (nowe `reachable` = dawne znaczenie: wolno podpiąć bez NIP-u); `openLeads[].mine` i `object-options.openLeads[].mine` = „prowadzisz Ty” (własny handlowiec), u kont zawężonych bez zmian. |
| 4. W5 | Wygrana (zlecenie): `leads.estimated_monthly` = łączny abonament zlecenia (z GI/OFI); odnowienie: suma ZDW+OFI+GI stanu „po zmianie”. KPI „Wygrane” (`/stats/pipeline` → `won.monthly`) i kolumna „wygrany” kanbanu liczą `WON_MONTHLY_SQL` = kwota zlecenia (`orders.monthly_amount`), potem abonament szansy — także dla starszych wygranych bez uzupełnionej kwoty. |
| 5. D4 kamery | `offerCameraCount` (`leads.ts`): sekcje `cctv` liczone do sumy (bez opcji, niewybranych wariantów); w sekcji parametr pakietu `cameras`, a bez niego suma ilości pozycji-kamer: towar z kategorii magazynu `Kamery…`, bez towaru — nazwa „kamera/kamery …” (nie „uchwyt do kamer”), bez pozycji opcjonalnych, usług, robocizny i abonamentu. Parametr bije pozycje tej samej sekcji (bez podwójnego liczenia). **Rozbudowa** (`kind=rozbudowa` z obiektem): `cameraCount` = kartoteka + kamery oferty (źródło `offer`), chyba że szansa ma stan docelowy WIĘKSZY niż obecny (dialog szansy wpisuje domyślnie stan obecny) — wtedy ten (źródło `lead`). |
| 6. D7 | `GET /leads/object-options`: `mapsUrl` (link, a bez niego z lat/lng), `lat`, `lng`, `objectKind`, `salespersonId` (opiekun obiektu, a bez niego klienta — do domyślnego handlowca w dialogu). |
| 7. D8 | `POST /offers {leadId}` bez klucza `kind` przy szansie `rozbudowa` → `kind=rozbudowa` (jawny `kind` wygrywa). Oferta z projektu szansy-rozbudowy (`from-monitoring`) też `rozbudowa`. `offer-defaults.kind`. |
| 8. D9 | 409 `apply-to-object` „wprowadzono już 26.11.2026, 12:09” (czas polski) + surowy ISO w osobnym polu `appliedAt`. |
| 9. W1 (opcjonalnie) | Nie zrobione: katalog usług nie ma znacznika „abonament” (byłaby potrzebna migracja); decyduje front (F4). |

#### Pozostałe znaleziska QA (W1–W8, D1–D15)
| # | Stan |
|---|---|
| W1 | F4 (front); backend już przyjmował `billing` — bez zmian. |
| W2 | F4 (front). |
| W3 | F4 (front: sama ulica z `LocationPicker`, `joinAddress`) + **B5** (dane: adres, współrzędne). |
| W4 | F4 (front: domyślny handlowiec w dialogu) + **B5** (reguła serwera, `noOwner`, `mine`). |
| W5 | **B5**. |
| W6 | R5 (designer). |
| W7, W8 | F4 (front). |
| D1, D2, D3, D5, D6, D11, D12, D14, D15 | F4 (front), nie backend. D15: serwer już wymuszał handlowca szansy. |
| D4 | **B5** (kamery z pozycji, rozbudowa). |
| D7 | F4 (front) + **B5** (`object-options`). |
| D8 | F4 (front) + **B5** (domyślny `kind`). |
| D9 | F4 (lista zmian, formatowanie) + **B5** (komunikat 409). |
| D10 | **B5**, bez migracji: `GET /orders/:id` → `abonamentLines {source, monthlyZdw, monthlyOfi, monthlyGi}` oraz `monthlyGi`/`monthlyOfi`. Źródło: „po zmianie” (zlecenie `zmiana`) albo obiekt założony z tego zlecenia (`nowy_obiekt`, `source: "object"` — stan kartoteki, nie migawka). Trwała migawka linii na zleceniu wymagałaby kolumn `orders.monthly_gi/ofi` (świadomie odłożone: migracja i restart dev-serwera w trakcie pracy innych agentów). Front jeszcze tego nie pokazuje. |
| D13 | **B5**: `POST /objects` bez nazwy, kontrahenta albo `installationType` → 400 po polsku (było 500 z SQLite). |
| D4-7 (R5) | Zostawione bez zmian — do decyzji właściciela (zerowanie linii GI/OFI kończącej się przed nowym końcem umowy). |
| S1 | Środowisko. |

#### Sprzątanie po testach przez API — co jest nieusuwalne (bez nowych tras, tylko spis)
- **Szanse w koszu** (`DELETE /leads/:id` = miękko, `deleted_at`): nie ma twardego usunięcia ani „opróżnij kosz”. Zamierzone (historia lejka, `restore`); dla testów zostaje skrypt DB.
- **Oferty niebędące szkicem** (wysłane, zaakceptowane, odrzucone): `DELETE /offers/:id` kasuje tylko szkice (`assertEditable`) — zamierzone (dokument u klienta, zlecenie i WZ po akceptacji).
- **Pakiety ofert**: `DELETE /offers/packages/:id` = dezaktywacja (`active=false`) — zamierzone (pakiety użyte w ofertach).
- **Prośby o projekt** (`lead_project_requests`): `DELETE /leads/:id/project-request` je zamyka/anuluje, wiersz zostaje — zamierzone (ślad pracy technika).
- **Wydarzenia kalendarza**: QA widziało wiersz po `DELETE /calendar/events/:id` (miękkie/serie) — nie sprawdzałem zamiaru; do potwierdzenia przy kalendarzu.
- **Dziennik `activity_log`** i **historia obiektu**: brak tras kasujących — zamierzone (audyt).
- **Własne konto admina**: „Nie można usunąć własnego konta” — zamierzone; testowe konto usuwa drugi admin.
- **Numeracja** ofert/WZ/zleceń: zużyte numery zostają — zamierzone.
