# Pipeline leadów dla ISTNIEJĄCEGO obiektu: oferta, zlecenie, projekt, usługi (analiza D2)

Data: 2026-11-26. Tylko odczyt, kod `master` @ e85ac57 (v1.24.2). Liczby z lokalnej `data/alfa.db` (kopia dev, tylko odczyt).
Zakres: oferta, zlecenie, projekt CCTV i usługi obiektu, gdy szansa dotyczy obiektu, który JUŻ jest w kartotece
(dosprzedaż, rozbudowa, nowa usługa, zmiana warunków, odnowienie). Strona szansy, widoczność i jakość kartoteki są w
`PIPELINE-LEADOW-ANALIZA-D1.md` (tu ich nie powtarzam). Decyzje właściciela: `PIPELINE-LEADOW-DECYZJE.md` (wiążące, UX nadrzędny).

---

## 0. Najważniejsze w 8 punktach

1. **Zlecenie na istniejący obiekt nie zmienia w nim nic.** Potwierdzone w kodzie: `src/services/orders.ts:606-633` robi tylko `SELECT id` i podpina FK.
   Usługi, liczba kamer, abonament, dzierżawa i długość umowy zostają na zleceniu (`orders.object_services` jako JSON i kolumny kwot).
   Do kartoteki nie trafiają nigdy, ani przy zmianie statusu (`src/routes/orders.ts:692-766`), ani przy edycji (`:583-663`).
   Rozbudowa „8 → 12 kamer, abonament 400 → 550” kończy się więc tak, że kartoteka, analityka, koszt CMA i draft umowy dalej pokazują 8 kamer i 400 zł.
2. **Ani oferta, ani zlecenie nie wiedzą, że to zmiana.** Zlecenie nie ma rodzaju (`orders` nie ma kolumny typu). Oferta ma `kind` (`rozbudowa|montaz|serwis`, `schema.ts:2382`), ale to tylko etykieta: domyślnie zawsze `montaz`, a do zlecenia nie przechodzi.
   Nigdzie nie ma „było → będzie”, delty ani snapshotu stanu sprzed zmiany.
3. **Prefill z istniejącego obiektu prawie nie istnieje.** Oferta z szansy bierze nazwę i adres z szansy, nie z obiektu (`offers.ts:1465-1471`).
   Prefill zlecenia robi to samo (`leads.ts:1608-1610`), a usługi z szansy podaje jako nowe okresy „od dziś” (`leads.ts:1620`). Przy istniejącym obiekcie backend je ignoruje.
   Dotychczasowego abonamentu, liczby kamer i dzierżawy nie widać w ofercie ani w arkuszu zlecenia.
4. **Karta obiektu nie pokazuje ofert ani zleceń.** `GET /objects/:id` zwraca usługi i umowy (`objects.ts:691-790`), a `GET /offers` i `GET /orders` nie mają filtra `objectId`.
   Handlowiec nie zobaczy historii sprzedaży obiektu, któremu chce coś dosprzedać.
5. **Pułapka modelu okresów:** `camera_count` obiektu to SUMA niezakończonych okresów kamer, a okres z przyszłym startem też się liczy (`object-services.ts:99`, `:164-168`).
   „Zamknij stary okres, otwórz nowy z łączną liczbą” z przyszłą datą PODWAJA kamery do dnia przełączenia (8 + 12 = 20).
   Rozbudowę trzeba więc zapisywać jako okres przyrostowy „+4 kamery od …”, który z sumą działa poprawnie.
6. **Słowników usług jest 7, a nie 5**: szansa, obiekt, zlecenie (flagi), oferta, katalog robocizny, analityka (własna kolejność i etykiety) i etykiety maila. Do tego GI ma już własną tabelę okresów po stronie kosztu (`intervention_terms`).
   W §3 jest inwentaryzacja z plik:linia, w §4 jeden wspólny rejestr usług i plan migracji. Słownik jest **M**. Brak CHECK w SQLite, więc nowe wartości to zmiana tylko w TS. Do tego 3 kolumny cache `has_*` (ADD COLUMN).
7. **Umowa:** draft ZDW bierze abonament z `objects.monthly_zdw` (`contract-templates/zdw.ts:217-223`). Dopóki zlecenie nie aktualizuje kartoteki, aneks i nowa umowa wyjdą ze starą kwotą.
   Plan nie może zgubić stanu „było” (zapisywać różnicę na zleceniu, a nie tylko nadpisywać obiekt).
8. **Rekomendacja:** jedne drzwi „Wygrana — utwórz zlecenie” rozpoznają istniejący obiekt i pokazują tabelkę „było → będzie” wypełnioną z kartoteki i oferty. Edycja odbywa się w miejscu.
   Zlecenie zapisuje różnicę (`orders.service_changes`). Do kartoteki trafia ona jednym kliknięciem „Wprowadź do kartoteki” (decyzja właściciela, pyt. 1), bez cichego nadpisywania.

---

## 1. Stan dziś

### 1.1 Oferta dla istniejącego obiektu

| Co | Stan | Gdzie |
|---|---|---|
| Wskazanie obiektu | `offers.object_id` istnieje, ale w edytorze **nie ma wyboru obiektu**: pole „Obiekt” to wolny tekst `site`, a „Adres” to wolny tekst `address`. `objectId` ustawia się tylko z szansy (`fill("objectId", lead.objectId)`) albo przez API. | `OfferEditor.tsx:684-702`, `offers.ts:1238`, `:1468` |
| Nazwa i adres z obiektu | **Nie.** Przy szansie z obiektem `site` = tytuł szansy, `address` = adres z szansy. Kartoteka (`objects.name/address/city`) jest pomijana. | `offers.ts:1469-1474` |
| Kontakty obiektu | Nie (oferta nie ma kontaktów; akceptacja bierze `contractors.contact_*`). | `offers.ts:2774` (`resolveContact`) |
| Aktualne usługi, liczba kamer, abonament, dzierżawa | **Nic.** Oferta nie czyta `object_services`, `camera_count`, `monthly_zdw/ofi/rental` ani `expected_end_date`. | — |
| „Nowa instalacja” vs „rozbudowa” | Pole `kind` (`rozbudowa/montaz/serwis`) z etykietami „Rozbudowa / Montaż i uruchomienie / Serwis”. Domyślnie `montaz`, także przy szansie z obiektem i przy ofercie z projektu. Steruje wyłącznie etykietą, filtrem listy i drukiem: nie zmienia liczenia ani zlecenia. | `schema.ts:2382,2419`, `offers.ts:1234`, `:3060`, `offersShared.ts:21-25`, `OfferEditor.tsx:761-771` |
| Delta vs całość | Brak pojęcia. Pozycje oferty to to, co w niej jest. Abonament to suma pozycji `billing=monthly` (`totals.monthlyPriceNet`). Nie wiadomo, czy to dopłata, czy nowa łączna kwota. | `OfferEditor.tsx:1181-1184` |
| Nowy abonament po rozbudowie | Nie da się go policzyć w systemie: oferta nie zna starego abonamentu, a obiekt nie dostaje nowego. | — |
| Pakiet przy rozbudowie | `expandPackage` przyjmuje dowolne klucze parametrów (`params`), ale sekcja zapisuje tylko `{cameras}`. Slot wariantów (np. rejestrator 16-kanałowy od 9 kamer) liczy się od parametru sekcji, więc przy rozbudowie „+4” dobierze rejestrator do 4 kamer, a nie do łącznej liczby 12. | `offers.ts:3065-3086`, pamięć `offers-module` |
| Akceptacja → zlecenie | Zlecenie dostaje `objectId` z oferty (OK), `objectName` = `site` (tekst z szansy), `monthlyAmount` = suma pozycji miesięcznych **przed rabatem** (błąd z Fazy 0), `contractLengthMonths` = długość dzierżawy (błąd z Fazy 0), `object_services` = NULL. `kind` oferty ginie. | `offers.ts:2823-2856` |

### 1.2 Projekt CCTV dla obiektu, który ma już projekt

| Co | Stan | Gdzie |
|---|---|---|
| Powiązanie projekt ↔ obiekt | `monitoring_projects.object_id` (migracja 0100). Karta obiektu pokazuje projekty (sekcja za kluczem `technical/projekty`). Lokalnie 0 projektów z obiektem. | `ObjectDetails.tsx:1097-1110`, ANALIZA-B §1.2 |
| Wersje | Nazwane snapshoty pełnego stanu (`monitoring_snapshots`: `name`, `data`). Ręczne, bez znaczenia biznesowego (nie ma snapshotu typu „stan istniejący”). | `schema.ts:1503-1513`, `monitoring.ts:558-660` |
| Kamera „istniejąca” vs „nowa” | **Brak.** Kamera w `data.cameras[]` nie ma statusu. Jedyny zamiennik to grupy kamer (`camGroups`): można ręcznie zrobić grupę „Istniejące”, ale nic jej nie rozumie. | designer.html (serialize ok. l. 4118), ANALIZA-B §1.2 |
| Oferta z projektu | Liczba kamer = **wszystkie** kamery na planie (`data.cameras.length`), `kind` zawsze `montaz`. `objectId` pochodzi z body, a nie z `project.object_id` (luka z Fazy 0). Brak `leadId`. | `offers.ts:3046-3063` |

Wniosek: przy rozbudowie obiektu z projektem dziś trzeba albo dorysować kamery w starym projekcie (i wtedy oferta wyceni wszystkie od nowa), albo założyć nowy projekt tylko z nowymi kamerami (tracąc kontekst pokrycia).

### 1.3 Zlecenie dla istniejącego obiektu

**Co robi `createOrderFromInput` przy `objectId`** (`src/services/orders.ts`):
- `:618-632`: sprawdza tylko, czy obiekt istnieje. **Nie sprawdza, czy obiekt należy do płatnika** (`objects.contractor_id` vs `payerContractorId`). Bywa to celowe (wieże: najemca ≠ właściciel obiektu), ale w pipeline powinno być co najmniej ostrzeżenie.
- `:353-354`, `:695`: okresy usług (`orderObjectServices`, z body albo z flag `objectHas*`) zapisuje **tylko na zleceniu** (`orders.object_services`).
- Kwoty (`monthly_amount`, `rental_amount`, `contract_length_months`), `camera_count`, `service_start_date` zostają na zleceniu. Rozbicie ZDW/OFI (`splitAbonament`) i `expected_end_date` liczą się tylko w gałęzi `createObject` (`:498-514`).
- `:729-741`: szansa dostaje `order_id` i ewentualnie `object_id`/`contractor_id` (`COALESCE`).
- Edycja (`PUT /orders/:id`, `routes/orders.ts:583-663`) i status (`PATCH /:id/status`, `:692-766`) piszą wyłącznie do `orders`. Status „Zakończone” nie ma żadnego efektu ubocznego.

**Typy zleceń:** brak. `orders` nie ma kolumny rodzaju. Jest tylko `is_camera_installation` („Potrzebny montaż?”) i `vtools_offer_number`. Rozbudowy, serwisu, demontażu ani zmiany warunków nie da się odróżnić inaczej niż w uwagach. Serwis i tak idzie torem kalendarz → protokół → wycena (`document-flow`), nie zleceniem.

**Formularze:**
- `OrderForm.tsx` (dialog „Nowe zlecenie” w `/orders`) ma ścieżkę „istniejący obiekt”: `payer-objects` (`:113-117`). Usługi istniejącego obiektu pokazuje **tylko do odczytu** (`:126-131`, `:371-399`, UI `:841-880`). Edytor okresów jest tylko przy zakładaniu obiektu (`:1010-1032`). Zapis i tak wysyła `objectServices` (`:532`), które trafiają wyłącznie na zlecenie.
- `OrderIntakeForm.tsx` (kreator `/orders/formularz`) **nie ma wyboru istniejącego obiektu**. `objectId` bierze wyłącznie z szansy, w przeciwnym razie `createObject: true` (`:466-471`). Zlecenie od obecnego klienta bez szansy zakłada więc duplikat obiektu.
- Trasy `/orders/payer-objects/:id` i `/orders/object-services/:id` są bez zawężenia wierszowego (`routes/orders.ts:268-296`, ANALIZA-C 7a).

**Prefill zlecenia z szansy z obiektem** (`leads.ts:1537-1625`):
- `objectName: lead.title` (`:1608`), `objectAddress: lead.address` (`:1610`): migawka nazwy i adresu na zleceniu pochodzi z szansy, a nie z kartoteki. Z obiektu brany jest tylko link do mapy (`:1574-1580`).
- `objectServices` = usługi szansy jako nowe okresy od dziś, `startEstimated: true` (`:1620`). Przy istniejącym obiekcie nie wiadomo, czy to cały zakres, czy dopłata, i backend i tak tego nie stosuje.
- `interventionGroup: services.includes("ochrona") || services.includes("ofi")` (`:1618`), co jest sprzeczne z decyzją „OFI ≠ GI”.
- `monthlyAmount` = szacunek z lejka (`:1619`), bez odniesienia do obecnego abonamentu.

**Co ginie przy zleceniu na istniejący obiekt (pełna lista):**

| Dana | Gdzie zostaje | Skutek |
|---|---|---|
| nowe/zmienione usługi (w tym KD, wideoweryfikacja, GI, których obiekt nie zna) | `orders.object_services` (JSON) / brak słownika | kartoteka, filtry listy obiektów, analityka i koszt CMA bez zmian |
| liczba kamer po rozbudowie | `orders.camera_count` | `objects.camera_count` stare, a waga w koszcie centrum zaniżona (`object-personnel-cost.ts:174-176`) |
| nowy abonament | `orders.monthly_amount` (jedna kwota) | `monthly_zdw/ofi` stare, więc analityka przychodu i draft umowy mają starą kwotę |
| dzierżawa | `orders.rental_amount` | `objects.monthly_rental` stare (to ten sam dług, który `offers-module` naprawił tylko dla nowych obiektów) |
| długość / koniec umowy | `orders.contract_length_months`, `service_start_date` | `objects.expected_end_date` stare, więc „kończy się w N dni” alarmuje o umowie, która właśnie została odnowiona |
| rodzaj zmiany (rozbudowa / odnowienie) | nigdzie (`offers.kind` ginie przy akceptacji) | brak raportu dosprzedaży |
| stan „było” | nigdzie | po ręcznej poprawce kartoteki nie wiadomo, co zmieniło zlecenie; aneks bez punktu odniesienia |

### 1.4 Usługi obiektu: mechanika, na której trzeba budować

- `object_services`: okres (`service`, `start_date` NOT NULL, `end_date`, `start_estimated`, `camera_count` tylko dla kamer, `notes`). **Wiele niezakończonych okresów tej samej usługi jest dozwolone**: walidator nie sprawdza nakładania (`object-services-validate.ts:43-117`). Lokalnie: kamery 303, sswin 281, ofi 59 okresów, wszystkie otwarte, żaden obiekt nie ma dwóch okresów tej samej usługi.
- Flagi `has_*` i `camera_count` to cache przeliczany przez `syncObjectServiceFlags` (`object-services.ts:293-320`) po każdym zapisie i codziennie (bulk tylko dla obiektów z okresami, `:326-394`).
  Aktywny = niezakończony, **również z przyszłym startem** (`:99`). `camera_count` = suma aktywnych okresów kamer, a NULL, gdy któremuś brakuje liczby (`:164-168`).
- `applyServiceRows` (`:405-480`) = pełna podmiana listy (diff po `id`); `upsertServiceRowsFromFlags` (`:492-547`) = idempotentne dopisanie dla skryptów.
- Abonament **nie jest okresowy**: jedna bieżąca kwota w `objects.monthly_zdw/ofi/rental` (`schema.ts:117-151`), rozbijana regułą `splitAbonament` (`abonament-split.ts:115-150`).
  Analityka liczy przychód każdego miesiąca z kwoty bieżącej (`analytics.ts:1003-1036`, `revenue += r.revenue`), więc zmiana abonamentu przepisuje historię przychodu wstecz. To ograniczenie istniejące, niezwiązane z pipeline, ale rozbudowy będą je uruchamiać częściej.
- Analityka liczy „rozpoczęcia” i „zakończenia” z dat okresów (`analytics.ts:1016-1025`). Okres przyrostowy „+4 kamery” policzy się jako rozpoczęcie usługi (patrz §6.4, jak to rozróżnić bez nowej kolumny).
- GI po stronie **kosztu** już ma okresy: `intervention_terms` (obiekt, firma GI, `start_date/end_date`, stawki; `schema.ts:3874-3910`). To nie jest usługa sprzedana klientowi, tylko umowa z podwykonawcą (lokalnie 0 wierszy).

---

## 2. Luki (numeracja E = existing object)

| # | Luka | Plik:linia | Szac. |
|---|---|---|---|
| E1 | Zlecenie nie przenosi zmian (usługi, kamery, abonament, dzierżawa, koniec umowy) do istniejącego obiektu; brak mechanizmu „zastosuj” | `services/orders.ts:606-633` | M–L (§6) |
| E2 | Zlecenie bez rodzaju i bez stanu „było”; `offers.kind` ginie przy akceptacji | `schema.ts` (orders ~l. 440-500), `offers.ts:2823-2856` | S (kolumna) + M (diff) |
| E3 | Oferta z szansy z obiektem: nazwa i adres z szansy, nie z kartoteki; brak wyboru obiektu w edytorze | `offers.ts:1469-1474`, `OfferEditor.tsx:684-702` | S |
| E4 | Prefill zlecenia: nazwa i adres z szansy, usługi szansy jako nowe okresy od dziś, `ofi → interventionGroup` | `leads.ts:1608-1610`, `:1618`, `:1620` | S |
| E5 | Oferta nie zna obecnego abonamentu, kamer i dzierżawy; brak trybu „dopłata / nowa kwota łącznie” | `offers.ts` (brak), `OfferEditor.tsx:1181` | M |
| E6 | Pakiet przy rozbudowie dobiera warianty (rejestrator) od delty, a nie od łącznej liczby kamer | `offers.ts:3065-3070`, `lib/offer-packages.ts` | S–M |
| E7 | Projekt: brak statusu kamery „istniejąca”; oferta z projektu liczy wszystkie kamery; `kind=montaz`; ignoruje `project.object_id` | `offers.ts:3046-3063`, designer.html | M |
| E8 | Kreator `/orders/formularz` bez wyboru istniejącego obiektu, więc duplikat obiektu u obecnego klienta | `OrderIntakeForm.tsx:466-471` | S–M (lub wygaszenie na rzecz arkusza wygranej) |
| E9 | Brak kontroli obiekt ↔ płatnik przy `objectId` | `services/orders.ts:618-632` | S |
| E10 | Karta obiektu bez listy ofert i zleceń; `GET /offers` i `GET /orders` bez filtra `objectId` | `objects.ts:691-790`, `offers.ts:1308-1340`, `routes/orders.ts:79-120` | S |
| E11 | `expected_end_date` nie odnawia się przy odnowieniu/przedłużeniu | `services/orders.ts:511-514` (tylko nowy obiekt) | S (w ramach E1) |
| E12 | Pułapka: zamknięcie i otwarcie okresu kamer z przyszłą datą podwaja `camera_count` do dnia przełączenia | `object-services.ts:99`, `:164-168` | — (reguła projektowa, §6.3) |
| E13 | Draft umowy ZDW bierze abonament z kartoteki, więc po rozbudowie ma starą kwotę; brak pojęcia aneksu | `contract-templates/zdw.ts:217-223`, `schema.ts:366-404` | poza zakresem (§5) |

---

## 3. Inwentaryzacja słowników usług

| # | Miejsce | Wartości | Plik:linia (definicja / użycia) |
|---|---|---|---|
| 1 | **Szansa** `leads.services` (JSON) | `kamery, sswin, wideorecepcja, ofi, ochrona` | def. `src/db/schema.ts:2860`; walidacja `leads.ts:168`, filtry `leads.ts:338`, `:535`; front `frontend/src/lib/sales-labels.ts:151-166` (etykiety, ikony, tony; `ochrona` = „Ochrona fizyczna”, `ofi` = „OFI”); konsumenci `HandlowyLeadDetails.tsx`, `HandlowyLeady.tsx`, `LeadBoard.tsx`, `LeadDialog.tsx`, `lib/api.ts` |
| 2 | Mapowanie szansa → obiekt / zlecenie | `ochrona → ofi`; GI = `ochrona ∨ ofi` | `leads.ts:1528-1535` (`SERVICE_TO_OBJECT`), `leads.ts:1617-1618`; konwersja: `LeadConvertDialog.tsx:85-88` (`hasOfi = ofi ∨ ochrona`), `:379`; `leads.ts:1418-1439` |
| 3 | **Obiekt** `object_services.service` | `kamery, sswin, wideorecepcja, ofi` (enum tylko w TS, bez CHECK) | `schema.ts:321-323`; `src/types/index.ts:86`; `src/lib/object-services.ts:50` (`OBJECT_SERVICE_KINDS`), `:53-58` (etykiety: `ofi` = „Ochrona fizyczna”); walidator `object-services-validate.ts` |
| 4 | **Obiekt** flagi cache | `has_cameras, camera_count, has_sswin, has_videoreception, has_ofi` + @deprecated `type` | `schema.ts:90-103`; `object-services.ts:13-18`, `:29-41` (`legacyObjectType`), `:70-76`, `:293-394`, `:492-547`; filtr listy `objects.ts:74-77`; POST/PUT `objects.ts:782-860` |
| 5 | **Zlecenie** | `orders.object_services` (słownik obiektu) + flagi `is_camera_installation`, `camera_count`, `video_reception`, `intervention_group`, `internet_included` + wejściowe `objectHas*` | `schema.ts:456-485`; `services/orders.ts:72-78`, `:161-165`, `:231-242`; front `OrderForm.tsx:532-538`, `OrderIntakeForm.tsx:109-110`, `:242-262`, `:454-455`, `lib/orderIntakeSteps.ts:44`, `:58`, `:117-140`; podgląd `OrderDetails.tsx:254`, `:342-346` |
| 6 | **Formularz publiczny** | pytania „Montaż?”, „Wideo recepcja?”, „Grupa interwencyjna?” → okresy tylko `kamery`, `wideorecepcja` | `src/routes/public.ts:48-49` (whitelist), `:251-266`; `PublicOrderForm.tsx:180-188`, `:414-417`, `:601-605` |
| 7 | **Mail zlecenia** | etykiety `kamery, sswin, wideorecepcja („Wideo recepcja”), ofi` | `src/lib/order-mail.ts:159-164` |
| 8 | **Oferta** sekcje | `cctv, sswin, kd, wideoweryfikacja, abonament, inne` (+ wyliczany zakres `dzierzawa`) | `schema.ts:2518-2525`, `:2544`, `:2661` (pakiety); `offers.ts` `scopeOf` (~l. 1280-1306), `OFFER_SCOPE_LEASE`; front `offers/offersShared.ts:70-77` (`OFFER_SCOPE_LABEL`), `OFFER_QUICK_CATEGORIES` (~l. 84) |
| 9 | **Katalog robocizny** `services.system` | `cctv, sswin, kd, ppoz, sieci, inne` | `schema.ts:1364-1372`, `:1381`; front `components/servicesShared.ts:29-35` |
| 10 | **Analityka** | przekrój `zdv` = kamery ∨ sswin ∨ wideorecepcja, `ofi`; własna kolejność `ofi, kamery, sswin, wideorecepcja` i etykiety | `src/routes/analytics.ts:130`, `:147-157`, `:290`, `:349-353`, `:447`, `:855-870`, `:992-1036`; front `analytics/ServiceToggle.tsx:5`, `analytics/views/shared.ts:316`, `analytics/views/ObiektyView.tsx:16-17`, `:82-89`, `:419` |
| 11 | **Koszt CMA i abonament** | waga CMA: SSWiN 1 + wideorecepcja 1 + kamery po sztuce; linia ZDW = kamery/sswin/wideorecepcja, OFI osobno | `src/lib/object-personnel-cost.ts:57`, `:147-176`, `:482-485`; `src/lib/abonament-split.ts:10`, `:55-83`, `:115-150` |
| 12 | **Front kartoteki** | `objectServiceLabels` (`ofi` = „OFI”, inna etykieta niż backend), tony | `frontend/src/lib/utils.ts:30-45`; `lib/api.ts:227-230`, `:781-795`; `ObjectServicesEditor.tsx:36-50`, `:241-312`; `ObjectDetails.tsx:141`, `:178-180`, `:483-486`, `:567`, `:886`; `ObjectForm.tsx:16`, `:170`, `:332`, `:955`, `:1008`, `:1025`; `Objects.tsx:48`, `:549` |
| 13 | **CMA / GI** | GI jako okresy warunków podwykonawcy (`intervention_terms`); w kartotece `cma_interventions`, `cma_groups` (tekst z eksportu) | `schema.ts:3820-3910`, `:225`; `routes/intervention-groups.ts`; `ObjectDetails.tsx:1062-1076` |
| 14 | **Importy** | wykrywanie `hasOfi/hasCameras/hasSswin` z grup i urządzeń CMA (wideorecepcji nie wykrywają) | `scripts/import-obiekty-2026-11.ts:452-477`, `:1159-1161`; `scripts/import-baza-obiektowa.ts:428-430`, `:455-458`, `:523`; `scripts/migrate-abonament-split.ts:63-66`, `:119-122`; `scripts/uzupelnij-kartoteke.ts:274`, `:658-661` |
| 15 | **Kalendarz** | brak słownika usług (wydarzenia znają tylko obiekt) | — |
| 16 | Fałszywy przyjaciel | `hr_objects.kind = ochrona/biuro` (kadry: rodzaj posterunku, nie usługa) | `routes/hr.ts:495-506`, `lib/hr-activity.ts:192`, `kadry/ui.tsx:139` — **nie ruszać** |
| 17 | Seedy i testy | słownik obiektu i flagi | `scripts/seed-dev/{commercial,links,offers,services}.ts`, `seed-dev-year.ts`, `seed-offer-texts.ts`; testy `test-object-services`, `test-analytics`, `test-lead-order`, `test-leads`, `test-order-mail`, `test-baza-obiektowa`, `test-intervention-groups`, `test-hr-departments` |

Rozjazdy etykiet: `ofi` = „Ochrona fizyczna” (backend, mail, analityka) albo „OFI” (front kartoteki, szansa). `wideorecepcja` = „Wideorecepcja” albo „Wideo recepcja” (mail, zlecenie, formularz publiczny). `kamery` (obiekt) ↔ `cctv` (oferta, katalog).

---

## 4. Jeden wspólny słownik: propozycja i plan migracji

### 4.1 Rejestr usług (jedno źródło prawdy)

Nowy moduł `src/lib/service-registry.ts` (front: lustro w `frontend/src/lib/serviceRegistry.ts` albo pobieranie przez `/config`; wzorzec lustra jak `kwota-slownie`). Klucze zostają **polskie, jak w `object_services`** (dane produkcyjne już je mają). Oferta i katalog dostają mapowanie, bez przepisywania danych.

| klucz | etykieta | krótko | linia abonamentu | waga CMA | ilość | kategoria oferty | system katalogu | flaga cache |
|---|---|---|---|---|---|---|---|---|
| `kamery` | Kamery (CCTV) | CCTV | ZDW | 1 / kamera | `cameraCount` | `cctv` | `cctv` | `has_cameras` + `camera_count` |
| `sswin` | SSWiN | SSWiN | ZDW | 1 | — | `sswin` | `sswin` | `has_sswin` |
| `wideorecepcja` | Wideorecepcja | WR | ZDW | 1 | — | **nowa** `wideorecepcja` | — | `has_videoreception` |
| `wideoweryfikacja` **(nowa)** | Wideoweryfikacja | WW | ZDW? (pyt. 5) | 1? (pyt. 5) | — | `wideoweryfikacja` | `cctv` | **nowa** `has_videoverification` |
| `kd` **(nowa)** | Kontrola dostępu | KD | ? (pyt. 5) | 0? | (liczba przejść? pyt. 5) | `kd` | `kd` | **nowa** `has_kd` |
| `ofi` | Ochrona fizyczna (OFI) | OFI | OFI | 0 (koszt z Kadr) | — | **nowa** `ofi` | — | `has_ofi` |
| `gi` **(nowa)** | Grupa interwencyjna | GI | ? (pyt. 4) | 0 (koszt z `intervention_terms`) | — | **nowa** `gi` | — | **nowa** `has_gi` |

Poza rejestrem usług obiektu (świadomie): kategorie oferty `abonament` (strumień pieniędzy, nie usługa) i `inne`; systemy katalogu `ppoz`, `sieci`, `inne` (praca bez usługi abonamentowej). Rejestr eksportuje `OFFER_CATEGORY_TO_SERVICE` (`cctv→kamery`, `sswin→sswin`, `kd→kd`, `wideoweryfikacja→wideoweryfikacja`, `wideorecepcja→wideorecepcja`, `ofi→ofi`, `gi→gi`, `abonament/inne→null`) i `SERVICE_SYSTEM_TO_SERVICE`.

Każdy wpis niesie też `zdvSection: boolean` (przekrój analityki), `cmaWeight(o)`, `abonamentLine`, `tone`, `icon`. Dzięki temu analityka, koszt CMA i split abonamentu czytają metadane zamiast trzymać własne listy (dziś 7 kopii).

### 4.2 Plan migracji

| Krok | Co | Pliki | Szac. |
|---|---|---|---|
| M1 | Rejestr + typy: `ObjectServiceKind` rozszerzony o `wideoweryfikacja, kd, gi`; `LEAD_SERVICES` = klucze rejestru (bez `ochrona`); enum `object_services.service` w drizzle (bez CHECK w SQLite, więc bez przebudowy tabeli) | `service-registry.ts` (nowy), `schema.ts:321-323`, `:2860`, `types/index.ts:86`, `lib/api.ts:230`, `sales-labels.ts:151-166` | S |
| M2 | Migracja `ADD COLUMN has_videoverification, has_kd, has_gi` (default 0, NOT NULL). **Uwaga na `when`** (pamięć `migration-when-ordering`). `flagsFromServices`, `syncObjectServiceFlags`, `syncAllObjectServiceFlags`, `upsertServiceRowsFromFlags` w pętli po rejestrze. `legacyObjectType`: nowe usługi nie zmieniają `type` (kd/gi → bez zmian; wideoweryfikacja → `monitoring`) | migracja, `object-services.ts:13-41`, `:70-76`, `:152-180`, `:293-394`, `:492-547`, `objects.ts:74-77`, `:782-860` | S–M |
| M3 | Konsumenci na rejestr: analityka (`SERVICE_SQL.zdv`, `SERVICE_ORDER`, `activeUnits`), waga CMA, `hasZdwService`, etykiety maila, front kartoteki i analityki | `analytics.ts:147-157`, `:855-870`, `:992-1036`; `object-personnel-cost.ts:147-176`; `abonament-split.ts:55-83`; `order-mail.ts:159-164`; `utils.ts:30-45`, `ObjectServicesEditor.tsx:44-50`, `ObjectDetails.tsx:178-180`, `ObiektyView.tsx:82-89`, `Objects.tsx:549`, `ObjectForm.tsx:955`, `:1008` | M |
| M4 | Usunięcie mapowań `ochrona → ofi` i `ofi → interventionGroup`; chip GI w szansie | `leads.ts:1528-1535`, `:1617-1618`; `LeadConvertDialog.tsx:88` (dialog i tak znika w Fazie 1) | S |
| M5 | Zlecenie: `intervention_group` i `video_reception` stają się **pochodnymi** okresów (`gi`, `wideorecepcja`) w mailu i podglądzie; kolumny zostają dla starych zleceń i formularza publicznego. Pytanie „Grupa interwencyjna? Tak” dopisuje okres `gi` (dziś nie dopisuje nic; pyt. 8) | `services/orders.ts:72-78`, `:231-242`; `OrderIntakeForm.tsx:242-262`; `orderIntakeSteps.ts:117-140`; `public.ts:251-266`; `OrderDetails.tsx:254`, `:342-346` | S–M |
| M6 | Oferta: dopisać kategorie `wideorecepcja`, `ofi`, `gi` (TS, bez migracji danych), etykiety, `OFFER_CATEGORY_TO_SERVICE`; komentarz „pokrywa się z usługami obiektu” zamienić na mapowanie | `schema.ts:2518-2525`, `offersShared.ts:70-90`, `offers.ts` `scopeOf` | S |
| M7 | Importy: bez zmian logiki (wykrywają tylko 4 usługi). GI nie wykrywać z `cma_interventions` automatycznie (zgadywanie usługi jest gorsze niż jej brak; ta sama zasada co w `public.ts:241-249`) | `scripts/import-*.ts` (tylko typy) | S |
| M8 | Testy: rozszerzyć `test-object-services` (nowe flagi + sync), `test-analytics` (zdv), `test-lead-order` (brak `ochrona`), `test-order-mail` | `scripts/test-*.ts` | S–M |

**Razem M** (ok. 2–3 dni pracy agenta). Nowe kolumny zawiera kolejność „M2 przed M3”. M4 i M6 są niezależne.

**Ryzyka:**
- **Liczby w analityce i koszcie CMA.** Jeśli wideoweryfikacja dostanie wagę 1 i wejdzie do `zdv`, zmieni się podział kosztu centrum dla obiektów, którym ktoś ją wpisze. To zamierzone, ale musi wynikać z decyzji właściciela (pyt. 5).
- **Linia abonamentu GI/KD:** `splitAbonament` zna tylko ZDW/OFI. GI wrzucony do OFI zawyży przekrój OFI, osobna linia `monthly_gi` to kolejna kolumna i zmiana analityki (pyt. 4).
- **Dwa byty GI:** usługa sprzedana (`object_services.gi`) i warunki podwykonawcy (`intervention_terms`). Bez jasnej reguły ktoś je pomyli. Propozycja: karta obiektu pokazuje ostrzeżenie „usługa GI bez warunków z firmą GI” i odwrotnie, bez automatycznego zapisu.
- **Typy unii na froncie:** `Record<ObjectServiceKind, …>` w 6+ miejscach przestanie się kompilować. To dobrze (typecheck wskaże wszystko), ale trzeba to robić jednym agentem.
- **Bulk-sync:** omija obiekty bez okresów. Nowe flagi będą zawsze `false` dla obiektów skryptowych, co jest zgodne z dzisiejszą regułą.

---

## 5. Umowa (poza zakresem): co zmienia się przy istniejącym obiekcie

Tylko po to, żeby plan nie zamknął drogi:
- Dziś nie ma pojęcia aneksu. `contracts` ma `object_id`, numer, `start/end_date`, `value`, `status` (`draft/active/expired/terminated`), `draft_id` (`schema.ts:366-404`).
  Nakładające się umowy dają tylko ostrzeżenie (`contracts.ts:90`), a aneksy są „załącznikami” draftu (`contract-drafts.ts:1416`). Promocja draftu do rejestru bierze abonament jako wartość umowy (`contract-drafts.ts:1232`).
- Prefill draftu ZDW czyta `objects.monthly_zdw` (`contract-templates/zdw.ts:217-223`), adres obiektu, spółkę, kontrahenta i kontakty. Przy rozbudowie aneks potrzebuje:
  nowego abonamentu (i słownie), daty wejścia zmiany, zakresu usług (kamery 8 → 12, nowa KD), odwołania do umowy głównej (numer i data) oraz ewentualnie nowej stawki patrolu (GI).
  Wzorzec „data umowy głównej z najnowszego draftu ZDW obiektu” już istnieje w szablonie RODO (`contract-drafts-module`).
- **Wymóg dla planu:** zlecenie musi przechować różnicę „było → będzie” (`orders.service_changes`, §6.2), a nie tylko nadpisać kartotekę. Wtedy przyszły szablon „Aneks ZDW” wypełni się ze zlecenia.
  Do tego `expected_end_date` i `monthly_*` obiektu muszą być aktualizowane przy wprowadzeniu zmian (inaczej nowa umowa wyjdzie ze starą kwotą).
- Kolejność „najpierw aneks podpisany, potem kartoteka” jest możliwa, jeśli wprowadzenie do kartoteki jest jawnym krokiem (pyt. 1, wariant b).

---

## 6. Docelowy przebieg „Wygranej” dla istniejącego obiektu

### 6.1 Arkusz „Wygrana — utwórz zlecenie” (te same drzwi, co dla nowego klienta)

Arkusz sam rozpoznaje tryb: szansa wskazuje obiekt z kartoteki → **„Zmiana na obiekcie”**. Handlowiec nie wybiera „typu zlecenia”: typ wynika z różnicy (§6.4).

| Pole arkusza wygranej (plan v2) | Nowy obiekt | Istniejący obiekt: skąd |
|---|---|---|
| wybrana oferta / „bez oferty” | wymagane | wymagane (to samo) |
| płatnik, NIP | wykaz VAT / szansa | **znane**: kontrahent obiektu (ostrzeżenie, gdy szansa wskazuje innego, E9) |
| nazwa, adres, miasto, pinezka, rodzaj obiektu | wymagane na „wizji” | **znane z kartoteki**, tylko do odczytu z linkiem „popraw w kartotece” |
| typ instalacji (nowa/przejęcie) | wymagane | **niepotrzebne** (obiekt go ma) |
| e-mail do faktur | e-mail kontaktu | **znane**: `payer_invoice_email` z ostatniego zlecenia obiektu → `contractors.email` |
| kontakt na obiekcie | osoba kontaktowa | **znane**: kontakt z ostatniego zlecenia / kontakt obiektu (`contacts.object_id`) → osoba kontaktowa szansy |
| osoba zlecająca | osoba kontaktowa | osoba kontaktowa szansy (bez zmian) |
| termin startu | wymagane | wymagane jako **„od kiedy zmiana”** (domyślnie: termin montażu z oferty albo +14 dni) |
| liczba kamer | z oferty | z tabeli „było → będzie” (było = kartoteka, delta = oferta) |
| długość umowy | wymagane przy abonamencie | wymagane **tylko** przy zmianie abonamentu lub odnowieniu; domyślnie `offer.contract_months`; podpowiedź „obecna umowa do {expected_end_date}” |
| abonament, dzierżawa | z oferty | z tabeli „było → będzie” |
| wystawca faktury | spółka oferty | spółka oferty → spółka obiektu (`objects.company_id`) |

Efekt UX: przy istniejącym obiekcie arkusz ma **mniej** pól niż dla nowego klienta. Zostają: wybór oferty, „od kiedy”, ewentualnie długość umowy i kontrola tabelki.

### 6.2 Tabelka „było → będzie” (serce arkusza)

Widok (desktop: tabela; telefon: karty jedna pod drugą):

```
Na obiekcie dziś            Po zmianie (od 2026-12-15)
Kamery         8      →     12   (+4)        [– 12 +]
SSWiN          ✓      →     ✓    bez zmian
Kontrola dost. —      →     ✓    nowa         [×]
Abonament ZDW  400 zł →     550 zł (+150)     [edytuj]
Abonament OFI  —      →     —
Dzierżawa      —      →     120 zł (nowa)
Koniec umowy   2027-03-31 → 2029-12-14 (36 mies.)
▸ bez zmian: SSWiN, OFI (2)
```

- **Kolumna „dziś”** pochodzi z kartoteki: aktywne okresy (`readObjectServices` + `flagsFromServices`), `monthly_zdw/ofi/rental`, `expected_end_date`. Trasa szansy zwraca wąski widok bez kosztów (handlowiec nie ma klucza `objects`, ANALIZA-C).
- **Kolumna „po zmianie”** jest wypełniana z wybranej oferty: kategorie sekcji przez `OFFER_CATEGORY_TO_SERVICE`, delta kamer z `params.cameras` sekcji `cctv`, abonament wg trybu oferty (§7, F3-b): „dopłata” = dziś + suma pozycji miesięcznych netto, „całość” = suma pozycji. Bez oferty kolumna jest kopią „dziś”, a handlowiec zmienia tylko to, co trzeba.
- Edycja w miejscu: stepper liczby kamer, przełącznik usługi, kwota. Wiersze bez zmian są zwinięte. Zmiany podświetlone kolorem i opisane słownie („nowa”, „+4”, „zakończona”).
- Bramka przy wygranej: musi istnieć co najmniej jedna zmiana albo jawne „tylko odnowienie” (zmiana końca umowy). Pusta różnica = czerwony komunikat „nic się nie zmienia — wybierz ofertę albo zaznacz, co się zmienia”.

Zapis na zleceniu (nowe kolumny, migracja z uwagą na `when`):
- `orders.kind`: `'nowy_obiekt' | 'zmiana'` (rodzaj wyliczany, nie wybierany);
- `orders.service_changes` (JSON):
  `{ effectiveDate, before: {services[], monthlyZdw, monthlyOfi, monthlyRental, expectedEndDate}, ops: [{op:'add', service, cameraCount?}, {op:'end', periodId}, {op:'cameras', delta}], after: {monthlyZdw, monthlyOfi, monthlyRental, expectedEndDate} }`;
- `orders.offer_id` (już w Fazie 3 planu v2);
- `orders.applied_at`, `applied_by` (kiedy zmiany weszły do kartoteki).

`orders.object_services` zostaje dla nowych obiektów i starych zleceń.

### 6.3 Co zlecenie robi z `object_services`

**Rekomendacja:** zmiana NIE jest stosowana po cichu przy tworzeniu zlecenia (zgodnie z wcześniejszą decyzją „kartoteka jest źródłem prawdy”). Wprowadza ją funkcja `applyOrderServiceChanges(tx, orderId)`, wywoływana przyciskiem **„Wprowadź do kartoteki”** na zleceniu.
Przycisk pokazuje tę samą tabelkę „było → będzie” i jest dostępny dla osoby z `objects: edit` (biuro/koordynator). Pojawia się też jako podpowiedź przy zmianie statusu na „Zakończone”. Alternatywy w pyt. 1.

Reguły zastosowania (w jednej transakcji):
1. **Nowa usługa** → nowy okres `{service, startDate: effectiveDate}` (`start_estimated = false`, w `notes` numer zlecenia).
2. **Rozbudowa kamer (+N)** → **nowy okres przyrostowy** `kamery` z `cameraCount = N` od `effectiveDate`. Suma w `flagsFromServices` daje od razu poprawną łączną liczbę.
   **Nie** zamykać starego okresu i nie otwierać nowego z łączną liczbą: przy przyszłej dacie oba okresy liczą się jako aktywne i `camera_count` się podwaja (E12).
3. **Zmniejszenie kamer / rezygnacja z usługi** → `end_date = effectiveDate − 1` na wybranym okresie (dla zmniejszenia: zamknięcie okresu przyrostowego albo, gdy go brak, zamknięcie i nowy okres z mniejszą liczbą od `effectiveDate`. Ten wariant ma podwojenie tylko wtedy, gdy start jest w przyszłości, więc dopuszczać go tylko dla daty ≤ dziś albo stosować dopiero w dniu zmiany).
4. **Abonament / dzierżawa** → `monthly_zdw/ofi/rental = after.*`. Rozbicie: `after` jest już rozbite w arkuszu (pozycje oferty niosą kategorię sekcji, więc linię znamy). Dla „bez oferty” działa `splitAbonament` jak dziś.
5. **Koniec umowy** → `expected_end_date = after.expectedEndDate` (start + długość umowy, `addMonths` z `services/orders.ts:248`).
6. `syncObjectServiceFlags` + wpis `object_history` („Zmiana ze zlecenia ZL-…”, `old_value` = `before`, `new_value` = `after`) + `orders.applied_at`.
7. Ponowne wywołanie = 409 (idempotencja). Edycja zlecenia po zastosowaniu nie zmienia kartoteki (jak dziś).

`has_*` i cache: wyłącznie przez sync, bez ręcznego ustawiania flag. Codzienny bulk-sync przełączy flagi, gdy przyszły okres się zacznie albo zakończony minie (bez zmian w mechanizmie).

### 6.4 Rodzaj zmiany: wyliczany, nie wybierany

Z `ops` i `before/after`: nowa usługa → **dosprzedaż**; +kamery → **rozbudowa**; tylko kwota lub koniec umowy → **zmiana warunków / odnowienie**; `end` → **rezygnacja / demontaż**. Etykieta trafia na zlecenie, do osi czasu szansy i do raportów.
Analityka może odróżnić „rozbudowę” od „nowej usługi” bez nowej kolumny w `object_services`: okres, który zaczyna się, gdy na tym samym obiekcie trwa już okres tej samej usługi, jest rozbudową. Opcjonalnie `object_services.order_id` (S) dla śladu.

### 6.5 Oferta i projekt dla istniejącego obiektu

- Oferta z szansy z obiektem: `kind = rozbudowa`, gdy obiekt ma aktywne usługi; `site/address` z kartoteki. Migawka `offers.base_*` (abonament ZDW/OFI, dzierżawa, liczba kamer, usługi; tylko odczyt) zapisana przy utworzeniu.
  Na ekranie pasek „Na obiekcie dziś: 8 kamer, SSWiN, abonament 400 zł”. Podsumowanie: „Abonament dziś 400 + dopłata 150 = po zmianie 550 zł”.
- Tryb abonamentu oferty: `dopłata` (domyślny przy `rozbudowa`) albo `całość` (domyślny przy odnowieniu i renegocjacji). Jedno pole z dobrym domyślnym.
- Pakiet przy rozbudowie: `params = {cameras: delta, camerasTotal: dziś + delta}`. Sloty wariantów (rejestrator) mogą wskazywać `camerasTotal` (`expandPackage` już przyjmuje dowolne klucze). Decyzja, czy dobór od łącznej liczby, czy technik ręcznie: pyt. 9.
- Projekt: przy obiekcie z projektem przycisk „Projekt rozbudowy”. Robi automatyczny snapshot „Stan przed rozbudową {data}” i przełącza kamery w tryb, w którym istniejące mają znacznik `existing: true` (szare na planie). Nowe kamery są normalne.
  Oferta z projektu liczy `cameras = nowe`, `camerasTotal = wszystkie`, bierze `objectId` z `project.object_id`, a `kind = rozbudowa`, gdy są kamery istniejące.

---

## 7. Propozycja zmian do planu v2

| Faza planu v2 | Dodać | Szac. |
|---|---|---|
| **Faza 0** (błędy) | E3: oferta z szansy z obiektem bierze nazwę i adres z kartoteki (`offers.ts:1469-1474`) | S |
| | E4: prefill zlecenia przy `lead.objectId`: nazwa i adres z obiektu (`leads.ts:1608-1610`); `objectServices` nie podawać jako nowych okresów | S |
| | E9: ostrzeżenie/409, gdy obiekt nie należy do płatnika (`services/orders.ts:618-632`), z jawnym „płatnik inny niż właściciel” | S |
| | M4: usunąć `ochrona → ofi` i `ofi → interventionGroup` (decyzja już zapadła) | S |
| | `from-monitoring`: `project.object_id` + `kind` (już w F0 planu; dopisać `kind`) | S |
| **Faza 1** (karta szansy) | Arkusz wygranej w trybie „Zmiana na obiekcie”: pola znane z kartoteki tylko do odczytu, mniej wymaganych pól (§6.1) | M |
| | E10: na karcie obiektu i karcie szansy lista ofert i zleceń obiektu (`?objectId=` w `GET /offers`, `/orders` oraz wąska trasa szansy) | S |
| | E8: kreator `/orders/formularz` dostaje wybór istniejącego obiektu po kontrahencie (wzorzec `OrderForm`) albo zostaje wygaszony na rzecz arkusza | S–M |
| **Faza 2** (dane i bramki) | **Wspólny rejestr usług M1–M8 PRZED bramkami** (zasada 3 planu: „wymagania zależą od usług” potrzebuje jednego słownika) | M |
| | `leadReadiness` dla istniejącego obiektu: wymagania „wizji” spełnione przez wskazanie obiektu; „wygrany” wymaga niepustej różnicy lub „tylko odnowienie” | S |
| **Faza 3** (powiązania i prefill) | F3-a: `orders.kind`, `orders.service_changes`, `applied_at/by`; tabelka „było → będzie” w arkuszu | M |
| | F3-b: oferta: `base_*` z obiektu, tryb abonamentu dopłata/całość, `kind=rozbudowa` domyślnie | M |
| | F3-c: `applyOrderServiceChanges` + przycisk „Wprowadź do kartoteki” + historia obiektu + test na kopii bazy (rozbudowa przyrostowa, odnowienie, rezygnacja, idempotencja, brak podwojenia kamer) | M–L |
| | Akceptacja oferty (jeśli zostaje jako ścieżka techniczna) zapisuje `service_changes` z mapowania kategorii, a nie `object_services = NULL` | S–M |
| **Faza 4** (oferta z projektu) | Projekt rozbudowy: znacznik `existing` kamery, automatyczny snapshot, `cameras/camerasTotal` w ofercie z projektu, sloty pakietu od `camerasTotal` | M |
| **Później** (poza pipeline) | Historia kwot abonamentu (okresowe kwoty albo `object_amount_history`), żeby analityka przychodu nie przepisywała przeszłości przy każdej zmianie | L |
| | Szablon „Aneks ZDW” wypełniany ze `service_changes` zlecenia | M |

---

## 8. Pytania do właściciela

1. **Kiedy zmiana ze zlecenia trafia do kartoteki obiektu?** (a) od razu przy wygranej (okresy z datą startu w przyszłości; flagi i abonament zmieniają się natychmiast), (b) jednym kliknięciem „Wprowadź do kartoteki” na zleceniu, przez biuro/koordynatora, z podpowiedzią przy statusie „Zakończone”, (c) automatycznie przy statusie „Zakończone”. **Rekomendacja: b** (zgodne z dotychczasową decyzją „kartoteka źródłem prawdy”, pozwala poczekać na podpisany aneks).
2. **Oferta rozbudowy:** abonament na dokumencie jako dopłata („+150 zł/mies.”) czy nowa łączna kwota („550 zł/mies.”)? Czy na wydruku dla klienta pokazywać dotychczasowy abonament?
3. **Historia kamer:** rozbudowa jako osobny okres „+4 kamery od …” (rekomendacja; bezpieczne dla sumy) czy zamknięcie okresu i nowy „12 kamer od …” (czytelniejsze, ale wymaga zmiany reguły „przyszły start liczy się do flag”)?
4. **Grupa interwencyjna:** do której linii abonamentu (ZDW, OFI czy osobna `monthly_gi`)? Czy usługa GI na obiekcie ma ostrzegać, gdy obiekt nie ma warunków z firmą GI (`intervention_terms`)?
5. **KD i wideoweryfikacja:** czy obsługuje je centrum monitorowania (przekrój ZDV w analityce, waga w podziale kosztu CMA)? Czy KD ma ilość (np. liczbę przejść)? Potwierdzić, że wideoweryfikacja ≠ wideorecepcja (decyzja mówi „nowa usługa”, oferta dziś miesza nazwy).
6. **Rezygnacja / demontaż / obniżka:** przez lejek (szansa → zlecenie) czy tylko z karty obiektu? Rekomendacja: poza lejkiem, ale tą samą funkcją „zmiana usług”.
7. **Odnowienie bez zmiany usług** (tylko nowa kwota lub okres): szansa w lejku z ofertą czy bezpośrednio aneks?
8. **Formularz publiczny:** odpowiedź „Grupa interwencyjna? Tak” ma zakładać usługę GI na obiekcie (dziś nie zakłada nic)?
9. **Pakiety przy rozbudowie:** czy sprzęt zależny od skali (rejestrator) ma się dobierać od łącznej liczby kamer na obiekcie, czy zostawić to technikowi?
10. **Kreator `/orders/formularz`:** dodać wybór istniejącego obiektu czy wygasić go dla handlowców na rzecz arkusza wygranej (biuro i formularz publiczny bez zmian)?
