# Pipeline leadów → projekt → oferta → zlecenie — analiza (B), 2026-11-26

Tylko analiza, bez zmian w kodzie. Stan kodu: master `e85ac57` (v1.24.2) + niezacommitowane prace z
`docs/HANDLOWY-NOWA-SZANSA.md`. Dane policzone na lokalnej `data/alfa.db` (kopia deweloperska, Node 22,
tylko do odczytu). Produkcja może mieć inne liczby, ale struktura jest ta sama.

Cel właściciela: szansa (lead) ma być podstawą dla **projektu** (opcjonalnego, dostępnego dopiero
przy komplecie: adres + dane firmy + dane obiektu), **oferty** i **zlecenia**. Docelowo oferta
uzupełnia się częściowo z projektu, a zlecenie z oferty.

„Projekt” = projekt monitoringu z designera CCTV (`monitoring_projects`, strona
`frontend/src/pages/Monitoring.tsx`, designer `frontend/public/monitoring/designer.html`, API
`src/routes/monitoring.ts`, klucz uprawnień `technical/projekty`).

---

## 1. Co dziś trzyma każdy byt

### 1.1 Szansa (`leads`, `src/routes/leads.ts`)
- Klient: `contractor_id` ALBO prospekt `prospect_name/nip/phone/email` (od 2026-11-02 NIP wymagany,
  wyjątek: osoba prywatna). Kontakty w osobnej encji `contacts` (`lead_id`, `is_primary`).
- Obiekt: `object_kind`, `address`, `city`, `maps_url`, `lat/lng`. Rodzaj obiektu i pinezka są
  wymagane od etapu „wizja” (`LOCATION_REQUIRED_STAGES`).
- Zakres: `services` (JSON `kamery|sswin|wideorecepcja|ofi|ochrona`), `estimated_monthly`,
  `estimated_setup`. **Nie ma liczby kamer ani innych wielkości technicznych.**
- Powiązania: `object_id` (dopiero po `POST /:id/convert`), `order_id`, `salesperson_id`.
  Oferty wiszą przez `offers.lead_id`. **Projektów nie ma wcale.**

### 1.2 Projekt CCTV (`monitoring_projects`)
- Kolumny: `name`, `address`, `object_id` (nullable, FK do `objects`, migracja 0100), `notes`,
  `data` (JSON stanu designera), `offer` (JSON pól narracyjnego dokumentu „wizja”). Zdjęcia,
  overlaye (plany PDF/DWG) i snapshoty w osobnych tabelach.
- `data` (funkcja `serialize()` w designer.html ok. linii 4118):
  - `cameras[]`: `type` (bullet/dome/ptz/pano/lpr), `model` (**wolny tekst = nazwa szablonu z
    `/api/camera-models`**, np. „30m”, „Guanlan”), `mpx`, `focal`, `sensor`, `ir`, `height`,
    `fov`, `range`, `dori`, `group`, `perimeterZone`, `lat/lng`, `az`, `notes`;
  - `camGroups[]` (nazwa, kolor);
  - `points[]`: typy `nvr` (NVR/serwerownia), `szlaban`, `budka` (budka ochrony);
  - `cables[]`: `len` (m) + globalnie `slack` (% zapasu) i `pricePerM` (zł/m wpisywane ręcznie
    w designerze, poza magazynem);
  - `zones[]`: `kind` main/side („Obszary do wyceny”: obszar poboczny = teren do osobnej wyceny),
    `area` (m²);
  - `objPin` {lat, lng, address};
  - słupy **nie są bytem**: designer liczy je heurystycznie jako unikalne pozycje kamer (dwie
    kamery w jednym punkcie = jeden maszt; tryb perymetru „fewer” paruje kamery na masztach).
- `camera_models` (katalog szablonów): nazwa, producent, typ, rozdzielczość, obiektyw, IR,
  zasilanie, fov/range/height. **Brak ceny i brak powiązania z `warehouse_items`.** Optyka szablonów
  (mpx/focal/sensor/ir) żyje w localStorage (memory: monitoring-designer-visibility).
- Stan danych lokalnie: 16 projektów, **0 powiązanych z obiektem**, 3 szablony kamer. Pole `model`
  ustawione w połowie projektów, kable rysowane w 2, `pricePerM` zawsze 0.

### 1.3 Oferta (`offers` + `offer_sections` + `offer_items`, `src/routes/offers.ts`)
- Nagłówek: `contractor_id` + migawki `client_name`, `client_nip`; `object_id` + `site`,
  `address` (jeden string); `salesperson_id`, `company_id`, `lead_id`; `kind`
  (rozbudowa/montaz/serwis); `discount_pct`; `contract_months` (przewidywany czas kontraktu);
  dzierżawa (`lease_mode` none/y1/y2/custom, `lease_months`, `lease_annual_rate`,
  `lease_include_labour`); ślady akceptacji `order_id`, `warehouse_doc_id`; `share_token`.
- Sekcje: `category` (cctv/sswin/kd/wideoweryfikacja/abonament/inne), `package_id`, `params`
  (JSON, np. `{"cameras":8}`), warianty (`variant_group`/`variant_selected`), `is_optional`.
- Pozycje: `source` warehouse/service/manual, `warehouse_item_id`/`service_id`, migawki nazwy
  i jednostki, `qty`, `kind` material/labour/subscription/other, `billing` one_time/monthly,
  `unit_cost`, `unit_price`, `discount_pct`, `is_optional`.
- Ceny: towar = `warehouse_items.sale_price` albo (gdy NULL) zakup × `company.warehouse_markup`
  liczone przy odczycie; usługa = `services.price`/`cost`.
- Pakiety (`offer_packages` + `offer_package_items`): parametryczne (`qty_base` + `qty_per_param`
  × parametr, zaokrąglanie), sloty wariantów po zakresie parametru. **`expandPackage`
  (`src/lib/offer-packages.ts`) przyjmuje dowolne klucze parametrów**, nie tylko `cameras`.
- Brak w ofercie: rodzaj obiektu, miasto osobno, pinezka, osoba kontaktowa, link do projektu.
- Stan danych lokalnie: 0 pakietów, 6 towarów (5 z ceną zakupu, 0 z ceną sprzedaży), 1 usługa,
  4 oferty (0 z kontrahentem/szansą). **Bez katalogu nie da się dziś niczego wycenić automatem**
  (`from-monitoring` rzuca 400 „Brak ceny w kartotece”, a bez pakietów front od razu odmawia).

### 1.4 Zlecenie (`orders`, `src/services/orders.ts` `createOrderFromInput`, formularz ZDW)
Wymagane (NOT NULL / `parseOrderInput`):
- osoba zlecająca: `requester_name`, `requester_phone`, `requester_email`;
- płatnik: `payer_name`, `payer_nip` (przy istniejącym kontrahencie przepisywane z kartoteki);
- obiekt: `object_name`; formularz wymaga obiektu z kartoteki albo `createObject` (+ typ instalacji);
- kontakt na obiekcie: `contact_person`, `contact_phone`.

Opcjonalne: `payer_invoice_email`, `object_kind`, `object_address`, `object_city`,
`object_location_url`, `contact_email`, `is_camera_installation`, `camera_count`,
`megaphone_count`, `vtools_offer_number` (numer oferty z zewnętrznego systemu VTools),
`internet_included`, `intervention_group`, `video_reception`, `monthly_amount`,
`contract_length_months`, `rental_amount`, `rental_length_months`, `invoice_issuer`,
`object_services` (JSON okresów usług — trafiają do obiektu tylko przy `createObject`),
`service_start_date`, `installation_start_date`, `notes`, `lead_id`, `salesperson_id`.
Kreator 7 kroków: `frontend/src/lib/orderIntakeSteps.ts`. **Zlecenie nie ma `offer_id`**
(powiązanie tylko w drugą stronę: `offers.order_id`) ani pozycji sprzętowych — sprzęt idzie
szkicem WZ z oferty.

---

## 2. Pary: co jest, czego brakuje, co zbudować

### 2.1 Szansa → Projekt
**Jest:** nic. Projekt zna tylko `object_id`, a szansa ma obiekt dopiero po konwersji na wygraną —
czyli projekt rysowany na etapie wizji/oferty (normalny przypadek, komentarz w schemacie mówi to
wprost) nie ma się do czego podpiąć. Wybór obiektu w dialogu projektu (`/monitoring/pick/objects`)
nie zna szans.

**Brakuje:**
- FK `monitoring_projects.lead_id` (nullable, `set null`) + indeks; zwrotnie lista projektów na
  karcie szansy (`GET /leads/:id` → `projects[]`, licznik jak `offersCount`).
- Bramka „projekt dostępny dopiero przy komplecie danych” — reguła do zapisania jedną funkcją
  `leadReadyForProject(lead)`: klient (kontrahent albo prospekt z NIP-em i nazwą, osoba prywatna
  z nazwą) + `object_kind` + adres/miasto + pinezka (`maps_url` albo `lat/lng`). To prawie
  dokładnie warunek etapu „wizja” (`LOCATION_REQUIRED_STAGES` + `assertClient`), więc można go
  z niego złożyć; adres warto dołożyć jako wymagany (dziś przy wizji wymagana jest tylko pinezka).
- Prefill nowego projektu z szansy: `name` ← `lead.title`, `address` ← `address, city`,
  `data.objPin` ← `lat/lng/address` (designer centruje mapę na `objPin`), `data.center` ← to samo,
  `offer.contact` ← kontakt główny szansy, `object_id` ← `lead.object_id` (gdy już jest).
- Przy `POST /leads/:id/convert` dopiąć `object_id` do projektów tej szansy (obok przenoszenia
  kontaktów, które już tam jest).
- Uprawnienia: handlowiec ma `handlowy/leady`, ale projekty stoją za `technical/projekty`
  (`API_TAB_MAP` `/monitoring`). Decyzja właściciela: czy handlowiec może zakładać projekt
  (wtedy endpoint `POST /leads/:id/project` za kluczem leadów), czy tylko widzi listę/link,
  a projekt zakłada technik. Widoczność „tylko swoje” (sales-scope) musi objąć projekty szansy.

**Do zbudowania:** migracja + trasa tworzenia z szansy + sekcja „Projekty” na karcie szansy +
pole „Szansa” w dialogu projektu (Monitoring.tsx) — **M**.

### 2.2 Projekt → Oferta
**Jest:** `POST /offers/from-monitoring/:projectId` (+ przycisk „Wyceń” w Monitoring.tsx): liczy
`cameras = data.cameras.length`, rozwija **jeden** pakiet CCTV z parametrem `{cameras}`,
`site`/`address` z projektu, w `notes` tekst „Z projektu CCTV …”, dokleja domyślne opisy.

**Luki i błędy w tym, co jest:**
1. **`objectId` projektu nie przechodzi na ofertę** — backend bierze `objectId`/`contractorId`
   wyłącznie z body, a front wysyła tylko `packageId`. Oferta z projektu podpiętego pod obiekt
   powstaje bez obiektu i bez kontrahenta (mały bug, **S**).
2. Brak migawek `client_name`/`client_nip` (wydruk bez nabywcy) i brak `lead_id`/`salesperson_id`.
3. Brak trwałego linku oferta↔projekt (tylko tekst w `notes`) — nie da się wrócić do planu ani
   przeliczyć oferty po zmianie projektu.
4. Wykorzystywana jest tylko liczba kamer; typy, modele, słupy, kable, NVR, obszary — ignorowane.

**Mapowanie danych projektu na pozycje oferty:**

| Element planu | Wielkość z `data` | Cel w ofercie | Czego brakuje |
|---|---|---|---|
| Kamery wg modelu | count po `cameras[].model` (+ `type`) | pozycja `warehouse`, qty = liczba | `camera_models.warehouse_item_id` (FK) — dziś `model` to wolny tekst, szablon nie zna towaru ani ceny |
| Kamery wg typu | count po `type` (bullet/dome/ptz/pano/lpr) | parametry pakietu `cameras_bullet`… | tylko rozszerzenie listy parametrów (expandPackage już to umie) |
| Montaż/uruchomienie kamer | liczba kamer | pozycja `service` (labour) | usługi w katalogu (lokalnie 1 pozycja) |
| Słupy / maszty | unikalne pozycje kamer (heurystyka designera) | towar „słup” + usługa „montaż słupa” | słup nie jest bytem w planie (brak typu, wysokości, fundamentu); trzeba albo zapisać `poles` w `serialize()`, albo liczyć backendem tą samą regułą (`lat/lng` do 6 miejsc) |
| Okablowanie | Σ `cables[].len` × (1 + `slack`/100) | towar „kabel” w mb + usługa „układanie” | `pricePerM` z designera omija magazyn — cenę brać z kartoteki; typ kabla nieokreślony |
| Rejestrator | liczba kamer → slot wariantu (już działa w pakietach) / `points` typu `nvr` | towar z pakietu | nic — wystarczy pakiet ze slotem; `nvr` z planu mówi raczej o liczbie lokalizacji |
| Szlaban, budka | `points` typu `szlaban`/`budka` | pozycje ręczne / osobne pakiety | katalog towarów; raczej poza CCTV |
| Obszary poboczne | `zones[kind=side]` + kamery w nich (`perimeterZone` lub punkt-w-wielokącie) | sekcja `is_optional` („Propozycje dodatkowe”) albo wariant | logika przypisania kamer do obszaru; sens biznesowy do potwierdzenia |
| Zdjęcia, plan, notatki z wizji | `monitoring_photos`, overlaye, `offer` JSON | załącznik / link do narracyjnej „oferty” HTML | link oferta↔projekt |
| Abonament (monitoring zdalny) | liczba kamer | sekcja `abonament`, `billing=monthly` | cennik abonamentu za kamerę (dziś tylko `estimated_monthly` szansy) |

**Do zbudowania (kolejno):**
- (a) naprawa from-monitoring: obiekt/kontrahent z projektu, migawki klienta, `lead_id` z projektu,
  `offers.monitoring_project_id` FK — **S**;
- (b) bogatsze parametry: backend liczy z `data` zestaw `{cameras, cameras_<typ>, poles, cable_m,
  nvr_points, side_zone_cameras}` i podaje do `expandPackage`; edytor pakietów pokazuje te klucze
  do wyboru; możliwość kilku pakietów naraz (kilka sekcji) — **M**;
- (c) katalog: `camera_models.warehouse_item_id` (+ opcjonalnie domyślna usługa montażu), migracja
  i UI w szablonach; wtedy sekcja „Kamery wg planu” może powstać bez pakietu (pozycja na model) —
  **M**; przy okazji przenieść optykę szablonów z localStorage do kolumn (otwarty punkt z pamięci);
- (d) „Przelicz z projektu” na istniejącej ofercie (jak `reexpand` sekcji) z ostrzeżeniem o utracie
  ręcznych poprawek — **M**;
- (e) słupy jako byt w designerze (typ/wysokość) — **L**, dopiero gdy (b) pokaże, że heurystyka
  nie wystarcza.

### 2.3 Oferta → Zlecenie
**Jest:** `POST /offers/:id/accept` (tylko oferta wysłana i ważna) w jednej transakcji tworzy
zlecenie z migawek + szkic WZ ze sprzętu magazynowego, ustawia `offers.order_id`, przy szansie bez
zlecenia ustawia `orders.lead_id` i `leads.order_id`, dopisuje oś czasu szansy (bez zmiany etapu).
Kontakty bierze z body albo z kontrahenta (`resolveContact`); brak → 400 z listą.

**Mapowanie pól (oferta → zlecenie) i luki:**

| Pole zlecenia | Dziś z akceptacji | Uwagi / luka |
|---|---|---|
| requester_* / contact_* | body → `contractors.contact_person/phone/email` | **nie sięga do `contacts` szansy ani do `prospect_phone/email`** — prospekt bez kontrahenta zawsze kończy się ręcznym wpisem |
| payer_name / payer_nip | `client_name/nip` → kontrahent | OK |
| payer_contractor_id | `offer.contractor_id` | prospekt → NULL; akceptacja **nie zakłada kontrahenta** (w przeciwieństwie do formularza ZDW `createContractor`) |
| payer_invoice_email | — | brak; formularz z szansy bierze `contractor.email` |
| object_id | `offer.object_id` | prospekt → NULL; akceptacja **nie zakłada obiektu** — powstaje zlecenie bez obiektu, którego formularz ZDW by nie przepuścił; `object_services` nigdzie nie trafiają |
| object_name / object_address | `site` / `address` | `address` to sklejony string, bez rozbicia na miasto |
| object_kind, object_city, object_location_url | — | brak w ofercie; są w szansie (`object_kind`, `city`, `maps_url/lat/lng`) i w projekcie (`objPin`) |
| is_camera_installation, camera_count | — | do wyliczenia z sekcji `cctv` (liczba pozycji kamer / `params.cameras`) |
| video_reception, intervention_group, internet_included | — | z kategorii sekcji (`wideoweryfikacja`) / usług szansy |
| monthly_amount | `totals.monthlyPrice` | **błąd: kwota PRZED rabatem dokumentu**; dokument klienta pokazuje `monthlyPriceNet` |
| rental_amount | `totals.leaseMonthly` | **błąd: jw.** — powinno być `leaseMonthlyNet` |
| contract_length_months | `offer.lease_months` | **myli długość dzierżawy z czasem kontraktu** — oferta ma `contract_months` |
| rental_length_months | y1→12, y2→24, custom→`lease_months` | OK |
| invoice_issuer | `companies.name` | OK |
| object_services | — | brak; do zbudowania z kategorii sekcji + daty startu |
| service_start_date / installation_start_date | — | brak (oferta nie zna terminów — pole do dodania w dialogu akceptacji) |
| vtools_offer_number | — | zostaje dla starych zleceń; nowe powinny wskazywać ofertę wewnętrzną |
| notes | „Z oferty OF/…” | tylko tekst; **brak `orders.offer_id`** i linku w `OrderDetails.tsx` |
| salesperson_id, lead_id | z oferty | OK |

**Do zbudowania:**
- (a) poprawki kwot i długości: `monthlyPriceNet`, `leaseMonthlyNet`, `contract_months ??
  lease_months` + test — **S**;
- (b) drabinka kontaktów jak w `order-prefill` (body → `contacts` szansy/kontrahenta →
  `contractor.contact_person` → `prospect_*`) — **S**;
- (c) dociągnięcie pól obiektu z szansy/projektu (`object_kind`, `city`, `location_url`) oraz
  `camera_count`/flag z sekcji; najlepiej wydzielić wspólny `buildOrderPrefill(lead, offer,
  project)` używany i przez akceptację, i przez `GET /leads/:id/order-prefill` — **M**;
- (d) decyzja właściciela, co robi akceptacja oferty dla prospekta: (1) wymaga wcześniejszej
  konwersji szansy (kontrahent + obiekt), (2) zakłada je sama przez `createOrderFromInput`
  (`createContractor/createObject`), albo (3) zamiast zakładać zlecenie, otwiera formularz ZDW
  z prefillem z oferty (`/orders/formularz?offerId=`). Wariant 3 jest najbliższy obecnemu wzorcowi
  szansa→formularz i nie omija walidacji — **M**;
- (e) `orders.offer_id` (albo czytanie `offers.order_id` w szczegółach zlecenia) + link — **S**.

### 2.4 Szansa → Oferta
**Jest:** `POST /offers` z `leadId` (przycisk „Nowa oferta” na karcie szansy → `Oferty.tsx
?leadId=`): prefill tylko pustych pól — `contractor_id`, `client_name/nip` (kontrahent bije
prospekta), `object_id`, `site` ← tytuł, `address` ← adres + miasto, `salesperson_id`; oś czasu
i `touchLead`. Lista ofert na karcie szansy (`lead.offers`, z redakcją kosztów).

**Brakuje:**
- sekcji startowych z `lead.services` (kamery→`cctv`, sswin→`sswin`, wideorecepcja→
  `wideoweryfikacja`, ofi/ochrona→`abonament`/`inne`) i pozycji abonamentu z
  `estimated_monthly` (do decyzji: czy prefillować kwotę, czy tylko pustą sekcję);
- wyboru projektu szansy jako źródła („Nowa oferta z projektu …”), gdy szansa ma projekt (→ 2.2);
- propagacji po konwersji: `convert` zakłada kontrahenta i obiekt, ale **nie aktualizuje
  `contractor_id`/`object_id` w ofertach szansy** (roboczych i wysłanych) — potem akceptacja
  tworzy zlecenie bez obiektu. Robocze oferty można uzupełnić; wysłane są zamrożone (409), ale
  same FK to nie treść dokumentu — do decyzji, czy wolno je dopiąć jak `share_token`;
- pól lokalizacji na ofercie (`object_kind`, `city`, pinezka) albo czytania ich z szansy przy
  akceptacji (wystarczy to drugie).

**Do zbudowania:** propagacja FK przy `convert` — **S**; sekcje z usług szansy — **S**; wybór
projektu przy tworzeniu z szansy — **S** (po 2.2a).

### 2.5 Szansa → Zlecenie
**Jest:** `GET /leads/:id/order-prefill` → `/orders/formularz?leadId=` (kreator ZDW z prefillem);
`createOrderFromInput` pilnuje „jedna szansa = jedno zlecenie” (409) i wiąże obie strony; publiczny
formularz odrzuca `leadId`. Prefill: kontakt (drabinka `contacts` → `contact_person` → prospekt),
płatnik, obiekt (`title`, `object_kind`, adres, miasto, link z szansy/obiektu), flagi z usług,
`monthly_amount` ← `estimated_monthly`, `object_services` z usług z datą dziś („szacowana”).
Druga droga: akceptacja oferty (2.3).

**Brakuje:**
- prefill **nie patrzy na zaakceptowaną/wysłaną ofertę szansy** — kwoty (abonament, dzierżawa,
  okres), liczba kamer, wystawca, numer oferty mogłyby przyjść z niej zamiast z szacunku lejka;
- `camera_count` (z oferty albo projektu), `megaphone_count`, `internet_included` — dziś puste;
- konflikt dwóch dróg: jeśli handlowiec założy zlecenie z formularza, a potem ktoś zaakceptuje
  ofertę, powstaje drugie zlecenie bez `lead_id` (akceptacja nie sprawdza, że szansa ma już
  zlecenie — tylko nie podpina). Do decyzji: akceptacja przy szansie ze zleceniem powinna
  podpiąć ofertę do istniejącego zlecenia zamiast zakładać nowe.

**Do zbudowania:** wspólny `buildOrderPrefill` (2.3c) z priorytetem: oferta zaakceptowana >
projekt > szansa — **M**; reguła dla drugiej drogi — **S**.

---

## 3. Macierz pól źródło → cel (zbiorczo)

Legenda: ✔ działa, ◐ częściowo, ✖ brak (do zbudowania), — nie dotyczy.

| Pole | Szansa | Projekt | Oferta | Zlecenie | Przepływ dziś |
|---|---|---|---|---|---|
| Klient (kontrahent FK) | `contractor_id` | (przez `object_id`) | `contractor_id` | `payer_contractor_id` | lead→oferta ✔, projekt→oferta ✖ (bug), oferta→zlecenie ✔, lead→zlecenie ✔ |
| Nazwa / NIP klienta | kontrahent / `prospect_*` | — | `client_name/nip` | `payer_name/nip` | lead→oferta ✔, projekt→oferta ✖, oferta→zlecenie ✔ |
| E-mail do faktur | kontrahent / prospekt | — | — | `payer_invoice_email` | lead→zlecenie ✔, oferta→zlecenie ✖ |
| Osoba zlecająca / kontakt | `contacts`, `prospect_phone/email` | `offer.contact` (tekst) | — | `requester_*`, `contact_*` | lead→zlecenie ✔, oferta→zlecenie ◐ (tylko kontrahent) |
| Obiekt (FK) | `object_id` po konwersji | `object_id` | `object_id` | `object_id` | lead→projekt ✖, projekt→oferta ✖ (bug), convert→oferty ✖, oferta→zlecenie ◐ |
| Nazwa obiektu | `title` | `name` | `site` | `object_name` | ✔ wszędzie, gdzie jest przepływ |
| Adres / miasto | `address`, `city` | `address` (string), `objPin.address` | `address` (sklejony) | `object_address`, `object_city` | lead→oferta ◐ (sklejenie), oferta→zlecenie ◐ (bez miasta) |
| Rodzaj obiektu | `object_kind` | — | — | `object_kind` | lead→zlecenie ✔, reszta ✖ |
| Pinezka | `maps_url`, `lat/lng` | `objPin` | — | `object_location_url` | lead→zlecenie ✔, lead→projekt ✖, oferta→zlecenie ✖ |
| Usługi | `services` | — | kategorie sekcji | flagi + `object_services` | lead→zlecenie ✔, lead→oferta ✖, oferta→zlecenie ✖ |
| Liczba kamer | — | `cameras.length` | `params.cameras` / pozycje | `camera_count` | projekt→oferta ✔ (tylko liczba), oferta→zlecenie ✖ |
| Modele kamer | — | `cameras[].model` (tekst) | pozycje `warehouse` | (szkic WZ) | ✖ — brak `camera_models`↔`warehouse_items` |
| Słupy | — | heurystyka pozycji | — | — | ✖ |
| Kable (m) | — | `cables[].len`, `slack` | — | — | ✖ (cena w designerze poza magazynem) |
| NVR / szlaban / budka | — | `points[].type` | — | — | ✖ (NVR pokrywa slot pakietu) |
| Obszary do wyceny | — | `zones[]` (main/side, m²) | sekcje opcjonalne / warianty | — | ✖ |
| Abonament mies. | `estimated_monthly` | — | pozycje `monthly` → `monthlyPriceNet` | `monthly_amount` | lead→zlecenie ✔ (szacunek), oferta→zlecenie ◐ (kwota przed rabatem) |
| Wdrożenie jednorazowe | `estimated_setup` | — | `oneTimePayable` | — (obiekt `setup_cost` przy convert) | ✖ do zlecenia |
| Dzierżawa (rata, okres) | — | — | `lease_*` → `leaseMonthlyNet` | `rental_amount`, `rental_length_months` | oferta→zlecenie ◐ (rata przed rabatem) |
| Czas kontraktu | — | — | `contract_months` | `contract_length_months` | ✖ (bierze `lease_months`) |
| Handlowiec | `salesperson_id` | — | `salesperson_id` | `salesperson_id` | ✔ (projekt nie ma) |
| Spółka wystawiająca | — | — | `company_id` | `invoice_issuer` | ✔ |
| Terminy | `expected_close_date` | `offer.visitDate` | `valid_until` | `service_start_date`, `installation_start_date` | ✖ (ręcznie) |
| Powiązanie wstecz | — | ✖ `lead_id` | `lead_id` ✔, ✖ `monitoring_project_id` | `lead_id` ✔, ✖ `offer_id` | |

---

## 4. Brakujące dane źródłowe (nie kod, tylko treść katalogów)

To blokuje automat mocniej niż kod — bez tego nawet obecne `from-monitoring` kończy się 400:
1. **Pakiety ofertowe**: lokalnie 0. Minimum: 1–2 pakiety CCTV parametryczne (kamera na kamerę,
   rejestrator w slotach wg liczby kamer, dysk, switch PoE, montaż na kamerę, uruchomienie).
2. **Ceny w magazynie**: 6 towarów, 0 cen sprzedaży (automat narzutu działa tylko przy cenie zakupu
   i ustawionym `company.warehouse_markup`). Potrzebne: kamery z szablonów, rejestratory, dyski,
   switche, słupy/maszty, kabel (mb), osprzęt.
3. **Usługi**: 1 pozycja. Potrzebne: montaż kamery, montaż słupa (z fundamentem?), układanie kabla
   (mb), uruchomienie/konfiguracja rejestratora, dojazd, projekt.
4. **Szablony kamer ↔ towary**: 3 szablony, nazwy techniczne („30m”) zamiast modeli handlowych.
   Właściciel musi zdecydować, czy szablon designera = konkretny towar (1:1), czy klasa kamery
   mapowana na towar w pakiecie.
5. **Cennik abonamentu** (zł/kamera/mies., wideoweryfikacja, OFI) — dziś istnieje tylko jako
   ręczne `estimated_monthly` w szansie i `monthly_amount` w zleceniu.
6. **Reguły słupów i kabli**: kiedy słup jest potrzebny (kamera na budynku vs. na maszcie), typ
   kabla, czy `pricePerM` z designera ma zniknąć na rzecz magazynu.

---

## 5. Proponowana kolejność prac

Zasada: najpierw naprawić to, co już łączy byty (tanio, od razu daje poprawne dane), potem dołożyć
brakujące FK, na końcu automaty zależne od katalogu.

| # | Zakres | Pliki (orientacyjnie) | Wielkość |
|---|---|---|---|
| 1 | Akceptacja oferty: kwoty po rabacie (`monthlyPriceNet`, `leaseMonthlyNet`), `contract_months ?? lease_months`, drabinka kontaktów z szansy, `payer_invoice_email`; test w `scripts/test-offers.ts` | `src/routes/offers.ts` | S |
| 2 | `from-monitoring`: `objectId`/`contractorId` z projektu (i jego obiektu), migawki `client_name/nip`; front przestaje gubić obiekt | `offers.ts`, `Monitoring.tsx` | S |
| 3 | `convert` szansy dopina `contractor_id`/`object_id` do ofert szansy (robocze na pewno, wysłane po decyzji) | `src/routes/leads.ts` | S |
| 4 | Migracja: `monitoring_projects.lead_id`, `offers.monitoring_project_id`, `orders.offer_id` (sprawdzić `meta/_journal.json` i `when`, memory: migration-when-ordering) | `schema.ts`, migracja | S |
| 5 | Szansa → projekt: bramka `leadReadyForProject`, `POST /leads/:id/project` z prefillem (`objPin`, adres, kontakt), sekcja „Projekty” na karcie szansy, pole szansy w dialogu projektu, dopięcie obiektu przy `convert`, sales-scope dla projektów; decyzja o uprawnieniach | `leads.ts`, `monitoring.ts`, `HandlowyLeadDetails.tsx`, `Monitoring.tsx`, `sales-scope.ts` | M |
| 6 | Szansa → oferta: wybór projektu szansy jako źródła, sekcje startowe z `lead.services`, `lead_id` przenoszony z projektu | `offers.ts`, `Oferty.tsx` | S–M |
| 7 | Wspólny `buildOrderPrefill(lead, offer, project)` używany przez `order-prefill` i akceptację; priorytet oferta > projekt > szansa; `camera_count`, flagi, lokalizacja, `object_services`; decyzja dla prospekta (rekomendacja: akceptacja otwiera formularz ZDW `?offerId=` zamiast zakładać zlecenie omijające walidację) oraz reguła dla szansy, która ma już zlecenie | `src/lib/order-prefill.ts` (nowy), `leads.ts`, `offers.ts`, `OrderIntakeForm.tsx` | M |
| 8 | Bogatsze parametry projektu do pakietów (`cameras_<typ>`, `poles`, `cable_m`, `nvr_points`), kilka pakietów naraz, edytor pakietów zna klucze | `offers.ts`, `offer-packages.ts`, edytor pakietów | M |
| 9 | Katalog: `camera_models.warehouse_item_id` (+ optyka z localStorage do kolumn), sekcja „Kamery wg planu” pozycja-na-model; „Przelicz z projektu” na ofercie | `camera-models.ts`, designer (szablony), `offers.ts` | M |
| 10 | Obszary poboczne → sekcje opcjonalne/warianty; słupy jako byt w designerze | designer.html, `offers.ts` | L |

Równolegle (właściciel/biuro, nie kod): uzupełnić pakiety, ceny, usługi, szablony kamer i cennik
abonamentu (sekcja 4). Bez tego kroki 8–9 nie dadzą sensownych kwot, choć kroki 1–7 da się zrobić
i przetestować na danych testowych.

## 6. Decyzje do potwierdzenia przez właściciela
1. Kto zakłada projekt z szansy: handlowiec (nowa trasa za `handlowy/leady`) czy tylko technik?
2. Czy „komplet danych” do projektu = warunki etapu „wizja” + adres (propozycja), czy coś więcej?
3. Akceptacja oferty prospekta: wymagać konwersji / zakładać kontrahenta i obiekt / przekierować
   do formularza ZDW z prefillem (rekomendacja: formularz).
4. Czy wolno dopiąć FK obiektu/kontrahenta do oferty wysłanej (zamrożonej) przy konwersji szansy.
5. Szablon kamery = konkretny towar czy klasa kamery w pakiecie.
6. Czy `pricePerM` w designerze zostaje (szybka wycena techniczna), czy znika na rzecz magazynu.
7. Akceptacja oferty, gdy szansa ma już zlecenie z formularza: podpiąć do istniejącego zamiast
   zakładać drugie?
