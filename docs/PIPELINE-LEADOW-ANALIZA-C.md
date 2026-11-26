# Pipeline leadów: uprawnienia handlowca i usługi obiektu (analiza C)

Data: 2026-11-26. Tylko odczyt, kod `master` @ e85ac57 (v1.24.2) plus niezacommitowane zmiany z `HANDLOWY-WIDOCZNOSC.md`.
Nie powtarza `PIPELINE-LEADOW-ANALIZA-A.md` (pola i etapy szansy) ani B (projekt → oferta → zlecenie: pola i mapowania).

Przeczytane: `src/middleware/auth.ts` (`API_TAB_MAP`, `tabPermissionGuard`), `src/lib/auth/permissions.ts`, `src/lib/sales-scope.ts`, `src/routes/{offers,monitoring,services,orders,contractors,objects,leads}.ts`, `src/services/orders.ts`, `src/lib/object-services*.ts`, `frontend/src/pages/{HandlowyLeadDetails,Oferty,Monitoring,Orders}.tsx`, `components/offers/OfferEditor.tsx`, `components/ObjectForm.tsx`, `public/monitoring/designer.html`.

---

## 1. Uprawnienia

### 1.1 Jak to działa (skrót)
- `tabPermissionGuard`: prefiks API → lista kluczy, `maxLevel()`. GET wymaga `view`, zapis wymaga `edit` z `writeTabs` (jeśli wpis je ma). Trasy spoza mapy są otwarte dla zalogowanych.
- Zasięg „tylko swoje” (`sales-scope.ts`): konto z dowolnym kluczem `handlowy/{pulpit,leady,kontakty,aktywnosci,kalendarz}` bez `handlowy/wszystkie` jest zawężane wierszowo. Dotyczy szans, kontaktów, wydarzeń handlowych, ofert (`restrictOffers`) i słowników kontrahentów/obiektów (`restrictCatalogToOwn`). **Słowniki zawęża tylko wtedy, gdy konto nie ma żadnego klucza z listy `otherTabs`** (`contractors`, `objects`, `orders`, `contracts`…).
- Front: `AccessGuard` po `tabKeyForPath` (np. `/technical/oferty` wymaga `technical/oferty`, `/orders/formularz` wymaga `orders`). Strony chowają akcje przy `!canEdit`.

### 1.2 Typowe konto handlowca dziś
`handlowy/pulpit, leady, kontakty, aktywnosci, kalendarz` (edit), bez `handlowy/wszystkie`, przypięty w `salespeople.user_id`. Bez `technical/*` i bez `orders`.

### 1.3 Tabela: akcja × wymagany klucz × stan dziś

Legenda stanu dla typowego konta: ✅ działa, ⛔ 403 / przekierowanie, ⚠️ działa, ale z luką.

| # | Akcja z karty szansy | Endpointy / ekran | Wymagany klucz | Stan dziś (typowy handlowiec) | Uwagi |
|---|---|---|---|---|---|
| 1 | Karta szansy, edycja, kontakty | `/leads/*`, `/contacts`, `/contractors/catalog`, `/objects/catalog`, `/salespeople/catalog` | `handlowy/leady` (edit) | ✅ | Słowniki zawężone do „moich klientów/obiektów”. |
| 2 | „Wygrana” → konwersja | `POST /leads/:id/convert`, `LeadConvertDialog` (`/contractors/catalog`) | `handlowy/leady` (edit) | ✅ | Zakłada kontrahenta i obiekt **bez klucza `contractors`/`objects`**. To świadome (moduł handlowy), ale patrz §2 (flagi bez okresów). |
| 3 | „Nowa oferta” | front `navigate('/technical/oferty?leadId=')` → `POST /offers {leadId}` | `technical/oferty` (edit) | ⛔ przycisk widoczny (gate tylko `handlowy/leady`), `AccessGuard` cicho odsyła na `/` | P2-7 z audytu UX. Przycisk nie sprawdza `canEdit("technical/oferty")`. |
| 4 | Edycja oferty: nagłówek, sekcje, pozycje, pakiety, teksty, przeliczenie, wysyłka, udostępnienie | `/offers/*`, `/offers/catalog/items`, `/offers/catalog/stock`, `/offers/config`, `/offers/packages`, `/offers/texts` | `technical/oferty` (edit) | ⛔ bez klucza; ✅ z kluczem | Słowniki edytora są już pod kluczem ofert, **bez `/warehouse` i bez `/pricelist`** (Cennik ofert nie dotyczy). |
| 4a | Robocizna do oferty | `GET /services` | `technical/uslugi` ∨ `technical/oferty` | ✅ z `technical/oferty` | `cost` i marże wycinane bez `technical/uslugi`/`oferty-koszty`. |
| 4b | Kontrahent w ofercie | `/contractors/pick` | `contractors` ∨ `technical/oferty` ∨ … | ✅ z `technical/oferty`, zawężone do swoich | |
| 4c | Szansa w ofercie (LeadPicker) | `/leads/pick` | `handlowy/*` | ✅ (handlowiec ma) | Technik z samymi ofertami picker ma ukryty (`canSeeLeads`). |
| 4d | Spółka, handlowiec na ofercie | `/companies`, `/salespeople/catalog` | `technical/oferty` jest na obu listach | ✅ | |
| 4e | Koszty i marża | pola w odpowiedziach `/offers` | `technical/oferty-koszty` (view) | redagowane bez klucza | Klucz nie poszerza zasięgu ofert (2. runda WIDOCZNOSC). |
| 5 | Akceptacja oferty (→ zlecenie + szkic WZ) | `POST /offers/:id/accept` | `technical/oferty` (edit) | ✅ z kluczem ofert | ⚠️ **Tworzy zlecenie bez klucza `orders` i szkic WZ bez `technical/magazyn`.** Linki „zlecenie →” i „szkic WZ →” w nagłówku oferty prowadzą potem handlowca na ekrany, do których nie ma wstępu (przekierowanie na `/`). |
| 6 | Projekt monitoringu: lista, nowy, edycja | `/technical/projekty`, `GET/POST/PUT /monitoring` | `technical/projekty` (view / edit) | ⛔ | Karta szansy nie ma przycisku. Brak FK z szansą (A, L6). |
| 6a | Designer: otwarcie i zapis | `designer.html?id=`, `GET /monitoring/:id`, `PUT /monitoring/:id/data`, zdjęcia, overlaye, DWG, snapshoty | `technical/projekty` (edit do zapisu) | ⛔ | |
| 6b | Szablony kamer w designerze | `GET/POST/PUT/DELETE /camera-models` | `technical/szablony` | ⛔ nawet z `technical/projekty` | Designer łapie błąd i jedzie na `localStorage` (`mon_cam_tpl_*`). Nowy handlowiec ma pustą bibliotekę szablonów. |
| 6c | Podpięcie projektu pod obiekt | `GET /monitoring/pick/objects` | `technical/projekty` | ⛔ (bez klucza) | ⚠️ z kluczem: **niezawężone**, cała kartoteka obiektów + nazwy kontrahentów. |
| 6d | Oferta z projektu | `POST /offers/from-monitoring/:projectId`, `GET /offers/packages` | `technical/oferty` (edit) + `technical/projekty` (view, sprawdzane w trasie) | ⛔ | Oferta powstaje bez `leadId` i bez `salespersonId` (widoczna dla autora przez `created_by`). |
| 7 | „Utwórz zlecenie” | front `/orders/formularz?leadId=`, `GET /leads/:id/order-prefill`, `POST /orders` | `orders` (edit) | ⛔ przycisk wyszarzony (`canOrders`) | Prefill jest pod `/leads` (✅), sam zapis pod `/orders`. |
| 7a | Słowniki formularza zlecenia | `/contractors/by-nip`, `/orders/payer-objects/:id`, `/orders/object-services/:id`, `/objects/catalog`, `/contractors/catalog` | `orders` | ⛔ bez klucza | ⚠️ z kluczem: `payer-objects` i `object-services` **bez zawężenia** (dowolne id kontrahenta/obiektu). |
| 7b | Ekran `/orders/formularz` | `Orders.tsx` ładuje też `getOrders()` i `getContractorCatalog()` | `orders` (view) | | ⚠️ z kluczem: **pełny rejestr zleceń firmy** (płatnicy, NIP-y, kwoty abonamentów, dzierżawy), bez zawężenia do handlowca. |

### 1.4 Co się dzieje, gdy admin „po prostu doda klucze”
Najprostsza naprawa to dopisanie handlowcowi `technical/oferty`, `technical/projekty`, `technical/szablony` i `orders`. Działa, ale otwiera:

| Dodany klucz | Co otwiera poza potrzebą | Ryzyko |
|---|---|---|
| `technical/oferty` | Biblioteka pakietów i tekstów (edit = może zmieniać wspólne pakiety i wzorce opisów dla całej firmy). Katalog magazynu z ceną sprzedaży i stanami. | Średnie: zapis we wspólnych słownikach. Ceny zakupu nie wychodzą, ale `effectiveSalePrice` przy `sale_price = NULL` to `zakup × (1 + narzut)`, więc ktoś, kto zna globalny narzut, odtworzy cenę zakupu. Niskie. |
| `technical/projekty` | **Wszystkie** projekty CCTV firmy (`GET /monitoring` bez zawężenia), cała kartoteka obiektów w `/monitoring/pick/objects`, możliwość edycji i usuwania cudzych projektów. | Wysokie dla modelu „tylko swoje”: cudzy klienci (nazwa, adres, liczba kamer). |
| `technical/szablony` | CRUD wspólnej biblioteki modeli kamer. | Niskie (dane techniczne), ale edit to zapis dla wszystkich. |
| `orders` | **Pełny rejestr zleceń** (GET `/orders` bez `salesScope`), szczegóły zleceń, zmiana statusów i usuwanie (edit), wysyłka maili ze zlecenia. **Do tego wyłącza zawężenie słowników**: `orders` jest w `otherTabs` `/contractors/catalog` i `/objects/catalog`, więc handlowiec od razu widzi całą kartotekę kontrahentów i obiektów. | **Wysokie.** To jest dokładnie wyciek „cudzych klientów”, który WIDOCZNOSC zamknęło. Test `test-sales-calendar-perms.ts` ma przypadek `repAorders` z `orders: view` i sprawdza właśnie to poszerzenie jako zamierzone. |

### 1.5 Luki znalezione przy okazji (niezależne od pipeline'u)
- **U1 (wyciek, S): `GET /offers/number/:slug` omija bramkę „tylko swoje”.** Middleware w `offers.ts:84` łapie tylko `/offers/<cyfry>`. Trasa po numerze zwraca pełną ofertę (`loadOfferSync`). Numery są sekwencyjne (`OF/RRRR/MM/NNN`), więc handlowiec z `technical/oferty` otworzy każdą ofertę kolegi pod `/technical/oferty/of202611001`. Test uprawnień tej trasy nie sprawdza. Naprawa: w trasie `if (restrictOffers(user) && !canSeeOffer(user, row.id)) 404`.
- **U2 (IDOR, S): `POST /orders {leadId}` nie sprawdza `canSeeLead`.** Konto z `orders` podepnie zlecenie pod cudzą szansę (zablokuje jej „Utwórz zlecenie” 409 i przejmie handlowca z szansy). To samo w `PUT /offers/:id {contractorId, objectId}`: brak sprawdzenia, czy kontrahent i obiekt są „moje”.
- **U3 (S): akceptacja oferty nie wymaga `orders`**, a front linkuje do zlecenia i WZ. To akurat dobry kierunek (handlowiec ma domknąć sprzedaż), tylko linki trzeba ukryć albo podmienić na podgląd w karcie szansy.
- **U4 (S): przycisk „Nowa oferta”** na karcie szansy nie sprawdza `canEdit("technical/oferty")` (zlecenie sprawdza).

### 1.6 Opcje naprawy

| Opcja | Na czym polega | Zalety | Ryzyka / koszt | Szac. |
|---|---|---|---|---|
| **A. Tylko klucze + poprawki bramek** | Nadać `technical/oferty`. Projekt i zlecenie zostają u technika i biura. Naprawić U1, U2, U4, ukryć martwe linki (U3). | Zero nowej architektury. Oferta jest już przygotowana pod handlowca (słowniki pod `/offers`, redakcja kosztów, zasięg). | Nie spełnia celu „handlowiec uruchamia projekt i zlecenie z karty”. Pakiety/teksty dalej edytowalne dla każdego z `edit`. | **S** |
| **B. Ścieżki handlowe przez szansę** (rekomendowana) | Projekt i zlecenie zakładane **przez trasy szansy**, pod kluczem `handlowy/leady`, z wierszową kontrolą `assertLeadVisible`: `POST /leads/:id/project` (tworzy `monitoring_projects` z `lead_id`, nazwą, adresem, `objectId`), `POST /leads/:id/order` (woła `createOrderFromInput` z prefillem i walidacją `canSeeLead`). Odczyt projektu i zlecenia szansy przez `GET /leads/:id/project(s)` / `.../order` (zwężone pola). Designer dostaje dostęp wierszowy: `GET/PUT /monitoring/:id*` przepuszcza też, gdy projekt należy do widocznej szansy (`monitoring_projects.lead_id` → `canSeeLead`), w stylu `calendar-scope`. `GET /camera-models` (tylko odczyt) otworzyć dla `handlowy/leady` wpisem z `writeTabs: ["technical/szablony"]`. | Handlowiec nie dostaje rejestrów (`orders`, `technical/projekty`), więc nie traci zawężenia słowników. Jeden wzorzec: „dokument szansy = widoczny, jeśli szansa jest widoczna”. | Wymaga FK `monitoring_projects.lead_id` (migracja, uwaga na `when`) i bramki wierszowej w `monitoring.ts` (dziś zero kontroli wierszy). Designer musi działać na trasach `/monitoring/:id/*`, więc wpis w `API_TAB_MAP` dla `/monitoring` trzeba rozszerzyć o `handlowy/leady` **razem** z bramką wierszową w routerze (inaczej handlowiec dostanie wszystkie projekty). Test w stylu `test-sales-calendar-perms.ts` obowiązkowy. | **M–L** |
| **C. Nowe klucze „handlowe”** | `handlowy/projekty` i `handlowy/zlecenia` jako zasięgi: handlowiec widzi tylko projekty/zlecenia swoich szans. Rozszerzenie `restrictOffers`-podobnych helperów na `orders` (`orderVisibleSql`: `salesperson_id` = ja ∨ `lead_id` ∈ moje) i `monitoring_projects`. | Ekrany `/orders` i `/technical/projekty` dostępne, ale zawężone. | Więcej powierzchni do zawężania: lista zleceń, szczegóły, maile, statusy, PUT, DELETE, `payer-objects`, `object-services`, SSE. Trzeba też wyjąć `orders` z `otherTabs` słowników dla kont zawężanych. Każda pominięta trasa to wyciek. | **L** |
| **D. Zawężenie istniejących kluczy dla handlowca** | Zostawić klucze `orders`/`technical/projekty`, ale gdy konto jest handlowcem (`!seesAllSales`), zawężać wiersze w `orders.ts` i `monitoring.ts`. | Brak nowych kluczy w macierzy. | Zmienia znaczenie istniejących kluczy dla kont mieszanych (biuro z kluczem handlowym nagle widzi mniej zleceń). Jak C pod względem liczby tras. | **L** |

Rekomendacja: **A od razu** (U1–U4 są tanie i niezależne od decyzji właściciela), potem **B**. B pasuje do decyzji „projekt dostępny dopiero przy komplecie danych”: trasa `POST /leads/:id/project` może sama sprawdzać gotowość (`leadReadiness`, A §5.3). C/D tylko, jeśli handlowiec ma przeglądać rejestr zleceń, a nie tylko swoje z karty szansy.

Dodatkowe decyzje do B:
- Czy handlowiec może edytować pakiety i wzorce tekstów? Dziś `technical/oferty: edit` = tak. Jeśli nie, potrzebny `writeTabs` dla `/offers/packages` i `/offers/texts` (np. nowy klucz `technical/oferty-biblioteka`). **S**
- Szkic WZ z akceptacji: zostawić automat (magazynier zatwierdza), tylko nie linkować handlowca do Magazynu.

---

## 2. Usługi obiektu: przepływ szansa → oferta → zlecenie → obiekt

### 2.1 Słowniki (pięć różnych)

| Miejsce | Słownik | Plik |
|---|---|---|
| Szansa `leads.services` (JSON) | `kamery, sswin, wideorecepcja, ofi, ochrona` | `schema.ts:2860` (`LEAD_SERVICES`), lustro `sales-labels.ts:160` |
| Obiekt `object_services.service` + flagi `has_*` | `kamery, sswin, wideorecepcja, ofi` (+ `camera_count` przy kamerach) | `object-services.ts:50` (`OBJECT_SERVICE_KINDS`) |
| Zlecenie | `orders.object_services` (JSON, słownik obiektu) **oraz** stare flagi `objectHas*`, `isCameraInstallation`, `videoReception`, `interventionGroup` | `services/orders.ts` |
| Oferta: sekcje | `cctv, sswin, kd, wideoweryfikacja, abonament, inne` (`OFFER_SECTION_CATEGORIES`) + wyliczany `scopeOf` (+ `dzierzawa`). Liczba kamer w `offer_sections.params` (`{"cameras":8}`). | `schema.ts:2518`, `offers.ts:1266` |
| Katalog usług (robocizna) | `system`: `cctv, sswin, kd, ppoz, sieci, inne`; `category`: `montaz…abonament` | `schema.ts:1352–1371` |
| Projekt monitoringu | brak słownika; liczba kamer = `data.cameras.length` | `monitoring_projects.data` |

Rozjazdy:
- `ochrona` (szansa) nie ma odpowiednika na obiekcie. Prefill i konwersja mapują ją na `ofi`, a w zleceniu na `interventionGroup` (grupa interwencyjna). To dwie różne rzeczy biznesowo (ochrona fizyczna vs. podjazd GI). Do decyzji właściciela, co znaczy „ochrona”.
- Oferta mówi `cctv`, obiekt mówi `kamery`. Oferta ma `kd` (kontrola dostępu), którego obiekt nie zna. `wideoweryfikacja` (oferta) a `wideorecepcja` (obiekt): nie wiadomo, czy to ta sama usługa. `abonament` w ofercie to strumień pieniędzy, nie usługa.
- Komentarz przy `OFFER_SECTION_CATEGORIES` twierdzi „pokrywa się z usługami obiektu”, ale nie pokrywa się i nigdzie nie ma mapowania.

### 2.2 Mapa przepływów (źródło → cel)

| Ścieżka | Co trafia do `object_services` | Co trafia do flag `has_*` | Co ginie / co jest wpisywane ponownie |
|---|---|---|---|
| **Szansa → konwersja** (`POST /leads/:id/convert`, `leads.ts:1418`) | **NIC.** Brak `INSERT object_services`. | Wprost z checkboxów dialogu (`o.hasCameras…`), nie z `leads.services`. `camera_count` z dialogu. | Usługi wpisywane drugi raz w dialogu (prefill z `leads.services` jest tylko w UI). Brak daty startu. **Błąd K1 niżej.** |
| **Szansa → zlecenie** (`GET /leads/:id/order-prefill` → `POST /orders`) | Przy `createObject`: okresy z `objectServices` (prefill: każda usługa szansy, start „dziś”, `startEstimated: true`, `ochrona` → `ofi`, zdublowane usunięte). Przy istniejącym obiekcie: **nic** (decyzja właściciela). | `syncObjectServiceFlags` po wstawieniu okresów. | **`startEstimated` ginie przy INSERT** (`services/orders.ts:556`: kolumna `start_estimated` pominięta), więc „dziś (szacunkowo)” z szansy staje się prawdziwą datą startu i liczy się w analityce jako rozpoczęcie. Liczba kamer: szansa jej nie ma, wpisywana w kroku „Montaż”. Gdy szansa była już skonwertowana (`lead.object_id` ustawione), zlecenie idzie na istniejący obiekt i jego usługi **nigdy** nie trafiają do obiektu. |
| **Oferta → akceptacja → zlecenie** (`offers.ts:2727`) | **NIC.** Zlecenie powstaje bezpośrednim `INSERT orders` (nie przez `createOrderFromInput`), bez `object_services` i bez `createObject`. | Nic. | Kategorie sekcji, liczba kamer z `params`, usługi szansy: nic z tego nie trafia na zlecenie (`orders.object_services = NULL`). Obiekt zostaje taki, jaki był (`offer.objectId`) albo zlecenie ma `object_id = NULL`. Kwota abonamentu trafia (`monthly_amount`), ale bez podziału ZDW/OFI. |
| **Szansa → oferta** (`POST /offers {leadId}`) | — | — | Usługi szansy nie wpływają na ofertę (pozycje od zera). Patrz B. |
| **Projekt → oferta** (`from-monitoring`) | — | — | Liczba kamer idzie tylko do parametru pakietu. Brak `leadId`. |
| **Edycja zlecenia** (`PUT /orders/:id`) | Nic (decyzja: zlecenie nie zmienia istniejącego obiektu). | — | Poprawka usług na zleceniu po utworzeniu obiektu nie dociera do kartoteki. |
| **Edycja obiektu** (`PUT /objects/:id {services}`) | Pełna podmiana. | `syncObjectServiceFlags`. | Patrz K1. |

### 2.3 Luki

- **K1 (utrata danych, S): obiekt z konwersji ma flagi bez okresów, a pierwsza edycja w kartotece je zeruje.** `convert` ustawia `has_*` i `camera_count`, ale nie wstawia `object_services`. `ObjectForm` inicjuje usługi z `object.services` (pusta lista) i zawsze wysyła `services: []`. `PUT /objects/:id` robi wtedy podmianę na pustą listę i `syncObjectServiceFlags`, czyli flagi spadają na `false`, a `camera_count` na `null`. Wystarczy zapisać obiekt po poprawce nazwy. Bulk-sync tego nie wyłapie, bo omija obiekty bez okresów. Naprawa: w `convert` wstawić okresy (`applyServiceRows` albo `upsertServiceRowsFromFlags` z datą „dziś”, `startEstimated: true`) i zawołać `syncObjectServiceFlags`, jak robi `createOrderFromInput`. Jednorazowy skrypt dla obiektów `department='sales'` z flagami bez okresów (na produkcji szans nie ma, więc pewnie zero wierszy, ale trzeba to sprawdzić).
- **K2 (S): `start_estimated` gubione w `createOrderFromInput`.** Dopisać kolumnę do `INSERT object_services` (`p.startEstimated ? 1 : 0`).
- **K3 (M): akceptacja oferty nie niesie usług.** Zlecenie z oferty nie ma `object_services`, więc gdy później ktoś zakłada z niego obiekt, usługi wpisuje od zera. Wymaga mapowania kategorii sekcji na usługi obiektu (`cctv→kamery`, `sswin→sswin`, `wideoweryfikacja→wideorecepcja?`, `kd→?`) i liczby kamer z `params.cameras`. Zależy od decyzji o słowniku (2.1).
- **K4 (M): dwie drogi zakładania obiektu i dwie różne logiki usług** (`convert`: flagi z dialogu, zlecenie: okresy). To ta sama luka co A-L1/L2 (podwójny obiekt), tylko od strony usług. Scalenie konwersji ze zleceniem albo wspólna funkcja `createObjectFromLead(tx, lead, services)` rozwiązuje oba problemy.
- **K5 (S, decyzja): znaczenie `ochrona`.** Dziś: obiekt `ofi`, zlecenie `interventionGroup`. Albo usunąć `ochrona` z `LEAD_SERVICES` (na produkcji nie ma szans, więc migracja niepotrzebna), albo dodać jawne mapowanie z komentarzem.
- **K6 (M): brak wspólnego słownika.** Propozycja: `OBJECT_SERVICE_KINDS` jako jedyne źródło prawdy dla szansy (szansa = te same 4 wartości) plus jawna tabela `OFFER_CATEGORY_TO_SERVICE` w `object-services.ts`, z której korzystają akceptacja oferty, prefill zlecenia z oferty i (B) prefill oferty z szansy.
- **K7 (S): liczba kamer.** Szansa jej nie ma, oferta trzyma ją w `params` sekcji, projekt w `data.cameras`, zlecenie w okresie `kamery.cameraCount`. Pole `camera_count` szansy albo odczyt z projektu i oferty przy prefillu zlecenia (temat B).

### 2.4 Opcje naprawy (usługi)

| Krok | Zakres | Szac. |
|---|---|---|
| K1 + K2: `convert` pisze okresy i synchronizuje flagi, `start_estimated` w zleceniu. Test: konwersja → `GET /objects/:id` ma `services` → `PUT` bez zmian zostawia flagi. | `leads.ts`, `services/orders.ts`, test | **S** |
| K5: decyzja o `ochrona` + ujednolicenie `LEAD_SERVICES` z `OBJECT_SERVICE_KINDS` | `schema.ts`, `sales-labels.ts`, `leads.ts` | **S** |
| K6: wspólne mapowanie kategorii oferty na usługi obiektu | `object-services.ts`, `offers.ts` | **S–M** |
| K3: akceptacja oferty przez `createOrderFromInput` (albo przynajmniej zapis `orders.object_services` z mapowania K6 i z liczbą kamer) | `offers.ts`, `services/orders.ts` | **M** |
| K4: jedna funkcja zakładania obiektu z szansy (konwersja = zlecenie albo wspólny helper), razem z A-L1 | `leads.ts`, `services/orders.ts`, front `LeadConvertDialog` | **M–L** |

---

## 3. Podsumowanie do decyzji
1. Szybkie poprawki bez decyzji właściciela: U1 (wyciek oferty po numerze), U2, U4, K1, K2. Wszystkie **S**.
2. Model uprawnień dla „projekt i zlecenie z karty szansy”: rekomendacja B (trasy przez szansę + bramka wierszowa projektów), **nie** nadawać handlowcom `orders` ani `technical/projekty`, bo `orders` wyłącza zawężenie słowników kontrahentów i obiektów, a oba klucze otwierają pełne rejestry.
3. Słownik usług: decyzja o `ochrona` i o mapowaniu `kd` / `wideoweryfikacja` przed K3/K6.
