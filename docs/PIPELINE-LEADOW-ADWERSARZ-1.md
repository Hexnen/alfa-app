# Pipeline leadów — adwersarz 1 (weryfikacja Fazy 0)

Data: 2026-11-26. Zakres: twierdzenia z sekcji „Faza 0” w `docs/PIPELINE-LEADOW-PLAN.md`
(źródła: ANALIZA-A, -B, -C). Zadanie: spróbować je **obalić**. Zero zmian w kodzie produkcyjnym.

## Metoda

- Czytanie kodu pod kątem strażników (middleware `offers.ts:83`, `tabPermissionGuard`,
  `assertOfferLeadVisible`, `assertContractorReachable`, wczesne returny w `createOrderFromInput`).
- Odtworzenie przez `app.request()` na **kopii** bazy (`scripts/test-on-copy.ts`), z prawdziwym
  `tabPermissionGuard` i podstawionym userem — wzorzec z `scripts/test-lead-order.ts`.
  Skrypty (poza repo):
  - `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/adv1-repro.mts` (T1–T7),
  - `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/adv1-t8.mts` (N1, znalezisko dodatkowe).
  Oba odmawiają pracy, gdy `ALFA_DB_PATH` nie wskazuje kopii `alfa-test-*`.
- Uruchomienie:
  `PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/adv1 npx tsx scripts/test-on-copy.ts <skrypt.mts>`

**Pułapki środowiska (dla następnych):**
- `TMPDIR` ustawiony na scratchpad sesji (długa ścieżka) wywala tsx: `listen EADDRINUSE ... tsx-1000/<pid>.pipe`
  (za długa ścieżka gniazda unix). Krótki `TMPDIR` (`/tmp/claude-1000/adv1`) działa.
- Skrypt spoza repo: rozszerzenie `.mts` (inaczej esbuild buduje CJS i odrzuca top-level await)
  i absolutne importy `node_modules/hono/dist/index.js`, `node_modules/drizzle-orm/index.js`.
- Wstawiając obiekt wprost do `objects`, trzeba podać `type` i `installation_type` (NOT NULL).

## Werdykty

| # | Twierdzenie | Werdykt | Waga |
|---|---|---|---|
| 1 | `convert` zakłada drugi obiekt przy szansie z obiektem ze zlecenia | **POTWIERDZONE (odtworzone)** | wysoka (dane) |
| 2a | Akceptacja: kwoty sprzed rabatu dokumentu | **POTWIERDZONE (odtworzone)** | wysoka (pieniądze) |
| 2b | `contract_length_months` ← `lease_months` | **POTWIERDZONE (odtworzone)**, a dla dzierżawy y1/y2 gorzej: zawsze NULL | średnia |
| 2c | Szansa ze zleceniem dostaje drugie zlecenie | **CZĘŚCIOWE** — drugie zlecenie powstaje, ale NIE jest podpięte pod szansę | średnia |
| 2d | Prospekt: 400 czy zlecenie bez kontrahenta/obiektu | **Obie analizy mają rację** — z UI zawsze 400; przez API z kontaktem w body 200 i zlecenie bez kontrahenta i obiektu | średnia/wysoka |
| 3 | `GET /offers/number/:slug` omija „tylko swoje” | **POTWIERDZONE (odtworzone)** (tylko odczyt) | średnia (wyciek) |
| 4a | `POST /orders {leadId}` bez `canSeeLead` | **POTWIERDZONE (odtworzone)** + skutek gorszy niż w analizie | średnia/wysoka |
| 4b | `PUT /offers` bez kontroli kontrahenta/obiektu | **POTWIERDZONE (odtworzone)**; `POST /offers` ma tę samą lukę | niska/średnia |
| 5 | `convert`: flagi bez okresów, pierwsza edycja zeruje usługi i kamery | **POTWIERDZONE (odtworzone)** | wysoka (cicha utrata danych) |
| 6 | `createOrderFromInput` gubi `start_estimated` | **POTWIERDZONE (odtworzone)** | średnia (analityka) |
| 7 | `from-monitoring` gubi `objectId` projektu | **POTWIERDZONE (odtworzone)** | średnia |

Niczego nie udało się obalić. Jedna korekta zakresu (2c) i jedno rozstrzygnięcie sporu (2d).

---

## 1. `convert` zakłada drugi obiekt — POTWIERDZONE (odtworzone)

**Kod.** `src/routes/leads.ts:1359` — `leadRow(id, user)` sprawdza tylko widoczność.
Nie ma żadnego warunku na `lead.objectId`, `lead.orderId` ani etap; transakcja zawsze robi
`tx.insert(schema.objects)` (`leads.ts:1426-1452`), a potem **nadpisuje** `leads.object_id`
(`leads.ts:1471-1482`, bez `COALESCE`). Wywołanie powtarzalne: każde kolejne `convert` = kolejny obiekt.

**UI tego nie blokuje.** `frontend/src/pages/HandlowyLeadDetails.tsx:357-366`: przycisk „Wygrana”
jest widoczny, gdy `!isClosedStage(lead.stage)`; zlecenie etapu nie zmienia, więc po „Utwórz
zlecenie” „Wygrana” dalej otwiera `LeadConvertDialog`. Tak samo przeciągnięcie karty na „wygrany”
na tablicy (`HandlowyLeady.tsx:331`). `LeadConvertDialog.tsx` nie patrzy na `lead.objectId`.

**Odtworzenie (T1):**
```
POST /orders {leadId, createObject} → 201; lead {orderId:403, objectId:1873}
POST /leads/:id/convert              → 200, objectId:1874
obiekty kontrahenta przed/po: 1 → 2; lead.objectId teraz 1874, zlecenie dalej wskazuje 1873
```
Skutek: duplikat obiektu w kartotece, szansa odpina się od obiektu swojego zlecenia (zlecenie
i szansa wskazują różne obiekty). Kolejne oferty z szansy biorą już nowy obiekt (w T2 oferta
z tej szansy dostała `objectId 1874`, zlecenie z akceptacji też).

## 2. Akceptacja oferty (`POST /offers/:id/accept`, `offers.ts:2727`)

### 2a. Kwoty sprzed rabatu — POTWIERDZONE (odtworzone)
`offers.ts:2837` `monthlyAmount: totals.monthlyPrice`, `offers.ts:2839` `rentalAmount: totals.leaseMonthly`.
`offer-calc.ts:271-279`: rabat dokumentu jest stosowany dopiero w `monthlyPriceNet`/`leaseMonthlyNet`;
edytor i wydruk pokazują wersje `Net` (`OfferEditor.tsx:1178,1182`).
```
oferta: rabat 10%, abonament 1000, kamera 12000 w dzierżawie 12%/rok
totals: monthlyPrice 1000 / monthlyPriceNet 900, leaseMonthly 120 / leaseMonthlyNet 108
zlecenie: monthlyAmount 1000, rentalAmount 120   ← klient ma na papierze 900 i 108
```

### 2b. `contract_length_months` ← `lease_months` — POTWIERDZONE (odtworzone), szerzej niż w analizie
`offers.ts:2838` `contractLengthMonths: offer.leaseMonths ?? null`; oferta ma osobne `contract_months`
(`schema.ts:2457`). `lease_months` jest ustawiane tylko dla trybu `custom` — dla `y1`/`y2` jest NULL.
```
custom 24 mies., contractMonths 36 → contractLengthMonths 24
y1,           contractMonths 36 → contractLengthMonths NULL (rentalLengthMonths 12)
bez dzierżawy, contractMonths 36 → NULL (z kodu)
```
Czyli czas kontraktu z oferty **nigdy** nie trafia do zlecenia.

### 2c. „Szansa ze zleceniem dostaje drugie zlecenie” — CZĘŚCIOWE
Kod liczy `linkableLeadId = openLead.orderId === null ? openLead.id : null` (`offers.ts:2813`)
i przy szansie ze zleceniem wstawia zlecenie z `leadId: null` (`offers.ts:2853`). Reguła
„jedna szansa = jedno zlecenie” w sensie FK jest więc zachowana — ale **nic nie blokuje**
utworzenia drugiego zlecenia dla tego samego klienta/obiektu i nie ma ostrzeżenia.
```
szansa z orderId 403 → accept → 200; zlecenia kontrahenta 1 → 2; nowe zlecenie leadId: null
lead.orderId dalej 403
```
Skutek: duplikat w rejestrze zleceń (z inną kwotą niż pierwsze), osierocony od lejka; szansa
dostaje tylko wpis „Oferta … zaakceptowana” w osi czasu bez numeru zlecenia.

### 2d. Prospekt — spór A vs B rozstrzygnięty: oba warianty występują
- **Z UI zawsze 400.** `OfferEditor.tsx:576` woła `offersApi.accept(offer.id)` bez kontaktu
  (body `{}`); `resolveContact` (`offers.ts:2683`) bierze kontakt z body albo z
  `contractors.contact_person/phone/email` — prospekt nie ma kontrahenta, więc
  `400 „…osoba zlecająca, telefon zlecającego, e-mail zlecającego, kontakt na obiekcie, telefon kontaktu”`.
  Nie ma w UI formularza, który by te dane dosłał → oferty prospekta **nie da się zaakceptować z aplikacji**.
  (Ta sama 400 trafia kontrahenta z kartoteki bez `contact_person`/`phone`/`email`.)
- **Przez API z kontaktem w body: 200 i zlecenie bez kontrahenta i obiektu.** Płatnik przechodzi,
  bo `clientName/clientNip` oferty wypełnił prefill z prospekta (`offers.ts:1463-1464`).
  ```
  accept {requesterName, requesterPhone, requesterEmail} → 200
  zlecenie: payerContractorId null, objectId null, payerNip = NIP prospekta, leadId = szansa
  ```
  Patrz też N2 niżej — szansa zostaje wtedy zablokowana.

## 3. `GET /offers/number/:slug` — POTWIERDZONE (odtworzone)
Middleware `offers.ts:83-92` łapie tylko `/offers/<cyfry>`; `/offers/number/of…` nie pasuje.
Trasa `offers.ts:853-867` nie woła `canSeeOffer`. Numery są sekwencyjne
(`nextOfferNumberSync`, `offers.ts:241`: `OF/RRRR/MM/NNN`), a front używa tej trasy do otwierania
oferty z URL (`frontend/src/lib/api.ts:3713`).
```
handlowiec A (zawężony), oferta handlowca B: GET /offers/:id → 404, GET /offers/number/<slug> → 200 (pełny dokument)
```
Waga: tylko odczyt (każda akcja idzie już przez `/:id` i dostaje 404), ale pełna treść: klient,
pozycje, kwoty (koszty zależnie od `respond`/`technical/oferty-koszty`).

## 4. IDOR

### 4a. `POST /orders {leadId}` bez `canSeeLead` — POTWIERDZONE (odtworzone), skutek szerszy
`src/routes/orders.ts:536-550` → `createOrderFromInput` (`services/orders.ts:373-397`) sprawdza tylko
istnienie, `deleted_at` i `order_id`. Żadnej kontroli zasięgu.
```
A nie widzi szansy B (GET /leads/:id → 404), a POST /orders {leadId: szansa B} → 201
szansa B: orderId = zlecenie A, objectId = obiekt założony przez A (pod kontrahentem A!)
zlecenie dziedziczy handlowca B (salespersonId 92 = B)
```
Nowe względem analizy C: przez `COALESCE` (`services/orders.ts:731-740`) szansa B dostaje
**obiekt innego kontrahenta niż jej własny** (szansa B miała `contractor_id` B, obiekt należy do A).
To skażenie danych, nie tylko zablokowanie „Utwórz zlecenie”. Dotyczy kont z kluczem `orders`.

### 4b. `PUT /offers/:id` bez kontroli kontrahenta/obiektu — POTWIERDZONE (odtworzone)
`offers.ts:1515-1555`: `parseOfferHead` (`offers.ts:1235,1238`) bierze `contractorId`/`objectId`
przez `optId` (sam format), jedyna kontrola wierszowa to `assertOfferLeadVisible`.
```
A: PUT /offers/<swoja> {contractorId: B, objectId: B} → 200
A: POST /offers {contractorId: B, objectId: B}         → 201   (ta sama luka w POST, analiza jej nie wymienia)
```
Waga niższa niż 4a: odpowiedź oferty nie odsłania kartoteki B (brak nazwy kontrahenta/obiektu w
nagłówku), ale po akceptacji zlecenie ląduje na cudzym kontrahencie/obiekcie (`offers.ts:2830,2833`),
a `activity_log` dopisuje wpisy z `objectId` cudzego obiektu (widoczne na jego osi czasu).

## 5. `convert` → flagi bez okresów → pierwsza edycja zeruje — POTWIERDZONE (odtworzone)
`leads.ts:1426-1452` wstawia `has_*`/`camera_count`, brak `INSERT object_services`.
`GET /objects/:id` zwraca `services: []` (`objects.ts:752`), `ObjectForm` inicjuje z niego stan
(`ObjectForm.tsx:176-197`) i zawsze wysyła `services` (`ObjectForm.tsx:495-500`).
`PUT /objects/:id`: `services` obecne → `applyServiceRows` + `syncObjectServiceFlags`
(`objects.ts:1072-1075`, `object-services.ts:293-311`) → flagi z pustej listy.
```
po convert: hasCameras true, cameraCount 8, okresów 0; GET services: []
PUT (zmiana samej nazwy, services: []) → 200; hasCameras false, cameraCount null, type "monitoring"
```
Brak ostrzeżenia, a `syncAllObjectServiceFlags` celowo omija obiekty bez okresów
(`object-services.ts:314-326`), więc stan po convert wygląda poprawnie aż do pierwszego zapisu.
(Zauważone: kwoty `monthlyZdw/monthlyOfi` nie są ruszane, bo `abonamentPatch` dostaje je z body.)

## 6. `start_estimated` gubione — POTWIERDZONE (odtworzone)
`services/orders.ts:552-564`: `INSERT INTO object_services (... start_date, end_date, camera_count, notes ...)`
— bez `start_estimated` (kolumna z defaultem 0, `schema.ts:339`). Walidator przepuszcza flagę
(`object-services-validate.ts:103-110`), prefill szansy ją wysyła (`leads.ts:1620`).
```
POST /orders objectServices [{kamery, startEstimated: true}] → object_services.start_estimated = false
```
Skutek: „dziś (szacunkowo)” z szansy liczy się w analityce jako realne rozpoczęcie
(`analytics.ts:1022` liczy szacowane osobno — ten podział przestaje działać dla obiektów ze zleceń).

## 7. `from-monitoring` gubi `objectId` — POTWIERDZONE (odtworzone)
`offers.ts:3063-3064` bierze `objectId`/`contractorId` **z body**, a nie z `project.objectId`;
front wysyła tylko `{ packageId }` (`frontend/src/pages/Monitoring.tsx:184`).
```
projekt z objectId 1875 → POST /offers/from-monitoring/:id {packageId:null} → 201, offer.objectId null, contractorId null, salespersonId null
```
Dodatkowo (zgodne z C): oferta bez `leadId`, `salespersonId`, `clientName/Nip`.

---

## Znaleziska dodatkowe (przeoczone przez analizy)

### N1. `convert` pozwala „przejąć” widoczność dowolnego kontrahenta — POTWIERDZONE (odtworzone), wysoka (uprawnienia)
`leads.ts:1374-1382`: `contractorId` z body sprawdzany tylko na istnienie. Tworzenie i edycja szansy
wołają `assertContractorReachable` (`leads.ts:1110`: klient spoza portfela tylko po NIP-ie), `convert` — nie.
Po konwersji `leads.contractor_id` = cudzy kontrahent, a `ownContractorIdsSub`/`ownObjectIdsSub`
(`sales-scope.ts:105-125`) liczą kontrahentów i obiekty z szans jako „moje”.
```
konto tylko z handlowy/leady:
POST /leads {contractorId: cudzy, bez NIP}                    → 400 „Klienta spoza Twojego portfela wskaż po NIP-ie”
POST /leads {prospekt} + POST /leads/:id/convert {contractorId: cudzy} → 200
contractorVisibleSql przed: false, po: true; GET /leads/:id pokazuje nazwę kontrahenta
```
Skutek: handlowiec zawężony dostaje cudzego klienta do portfela znając samo id (sekwencyjne),
zakłada mu obiekt w dziale handlowym i przepina do niego kontakty szansy. Naprawa: w `convert`
`assertContractorReachable(user, contractorId, b)`, gdy `contractorId` pochodzi z body i różni się od `lead.contractorId`.

### N2. Akceptacja oferty prospekta przez API trwale blokuje szansę — POTWIERDZONE (odtworzone), średnia
Przy 2d (wariant 200) `linkableLeadId` ustawia `leads.order_id` (`offers.ts:2988-2993`), choć zlecenie
nie ma kontrahenta ani obiektu, a `leads.contractor_id/object_id` zostają NULL (akceptacja ich nie
ustawia, w przeciwieństwie do `createOrderFromInput`). Potem: „Utwórz zlecenie” = 409, a późniejszy
`convert` zakłada obiekt, którego zlecenie nigdy nie dostanie (`orders.object_id` zostaje NULL).
Odtworzone: zlecenie `payerContractorId null, objectId null, leadId 16`.

### N3. `convert` jest nieidempotentny i nie patrzy na etap
Brak warunku na `stage === "wygrany"`/`objectId` — każde powtórzenie (podwójny klik, retry po
timeoucie, ponowne przeciągnięcie na „wygrany” z widoku, gdy etap był ręcznie cofnięty) zakłada
kolejny obiekt i ewentualnie kolejnego kontrahenta. To szersza wersja #1; naprawa #1 musi to objąć
(`if (lead.objectId) → użyj/409`).

### N4. Akceptacja bierze `objectId` z migawki oferty, nie z szansy
Oferta utworzona przed `convert` ma `object_id` NULL (prefill z `lead.objectId` tylko przy tworzeniu,
`offers.ts:1465`), a `convert` nie propaguje obiektu do ofert (B wspomina to jako brak propagacji).
Skutek dla akceptacji: zlecenie bez obiektu, mimo że szansa ma obiekt. Z kodu, nieodtworzone osobno.

## Rekomendacje do Fazy 0 (kolejność wg wagi)
1. #5 i #1/N3 razem (jedna funkcja zakładania obiektu z szansy z okresami usług; `convert` z istniejącym `lead.objectId` nie robi INSERT).
2. #2a/2b — dwie linie w `offers.ts:2837-2839` (`monthlyPriceNet`, `leaseMonthlyNet`, `contractMonths ?? null`), test w `scripts/test-offers.ts`.
3. N1 + #4a (`canSeeLead` w `POST /orders`, `assertContractorReachable` w `convert`), #3 (`canSeeOffer` w `/number/:slug`).
4. #6, #7, 2c/2d/N2 (decyzja właściciela co do prospekta; do tego czasu przynajmniej nie linkować szansy bez kontrahenta).
