# Pipeline leadów jako podstawa projektu, oferty i zlecenia: analiza stanu (A)

Data: 2026-11-26. Tryb: tylko odczyt, kod `master` @ e85ac57 (v1.24.2) + niezacommitowane zmiany z `HANDLOWY-NOWA-SZANSA.md` / `HANDLOWY-WIDOCZNOSC.md` (o ile są w drzewie).
Cel właściciela: szansa ma być źródłem danych dla **projektu** (opcjonalny, dostępny dopiero gdy są adres + dane firmy i obiektu), **oferty** i **zlecenia**. Z każdym etapem przybywa pól obowiązkowych, więc na końcu oferta, zlecenie i projekt mają komplet. Ma być prosto i przyjaźnie.

Przeczytane: `src/routes/leads.ts`, `src/lib/sales-leads.ts`, `src/db/schema.ts` (leads, contacts, orders, offers, objects, contractors, monitoring_projects), `src/services/orders.ts`, `src/routes/offers.ts` (POST z `leadId`, accept), `src/routes/monitoring.ts`, `frontend/src/components/sales/{LeadDialog,LeadConvertDialog,LeadBoard}.tsx`, `frontend/src/pages/HandlowyLead{Details,y}.tsx`, `frontend/src/lib/{sales-labels,orderIntakeSteps}.ts`, `frontend/src/components/OrderIntakeForm.tsx`.

---

## 1. Pola szansy i wymagania na etapach (stan dzisiejszy)

Etapy (`LEAD_STAGES`, stałe w TS): nowy → kontakt → wizja → oferta → negocjacje → wygrany / przegrany. Przejścia są **dowolne**: można skoczyć z „nowy” od razu na „negocjacje” i cofnąć się z „wygrany” (backend czyści wtedy `won_at`). Bramki istnieją tylko trzy:
- **lokalizacja** od wizji (`LOCATION_REQUIRED_STAGES` = wizja, oferta, negocjacje, wygrany): rodzaj obiektu + pinezka (`mapsUrl` albo `lat/lng`). Backend: `assertLocationForStage` (`leads.ts:1084`) w POST, w PUT (gdy zmienia się etap albo body ma klucze lokalizacji) i w `PATCH /stage`. Front: `validate()` w `LeadDialog.tsx:222`, a `leadMissingLocation` w kanbanie i stepperze otwiera edycję z `stageOverride`.
- **przegrany** wymaga powodu (`PATCH /stage`, `leads.ts:1293`), przez `LeadLostDialog`.
- **wygrany** z UI zawsze idzie przez `LeadConvertDialog` → `POST /:id/convert`, czyli zakłada kontrahenta i obiekt. Sam `PATCH /stage {stage:"wygrany"}` przechodzi bez konwersji (API pozwala, UI nie). `convert` **nie** sprawdza lokalizacji, bo to świadoma decyzja.

Legenda: **W** = wymagane (backend + front), w = wymagane tylko na froncie, A = ustawiane automatycznie, o = opcjonalne, — = nie dotyczy lub brak pola.

| Pole (`leads.*`) | nowy | kontakt | wizja | oferta | negocjacje | wygrany | Uwagi |
|---|---|---|---|---|---|---|---|
| `title` | W (front A: „klient — rodzaj”) | W | W | W | W | W | Front generuje tytuł, jeśli pusty. Potem tytuł idzie jako **nazwa obiektu** do zlecenia, oferty i konwersji. |
| klient: `contractor_id` ∨ `prospect_nip`+`prospect_name` ∨ osoba prywatna + nazwa | W (POST) | W* | W* | W* | W* | W* | *PUT pilnuje tylko „nie zgub klienta”. Stare szanse bez NIP-u zapisują się dalej. `privatePerson` nie jest zapisywane w bazie. |
| `prospect_phone` | o | o | o | o | o | o | Telefonu nie wymaga żaden etap, a zlecenie go wymaga (×2). |
| `prospect_email` | o | o | o | o | o | o | Zlecenie wymaga e-maila zlecającego i e-maila do faktur. |
| osoba kontaktowa (`contacts.lead_id`) | o | o | o | o | o | o | Hint etapu „Kontakt” mówi „znamy osobę decyzyjną”, ale nic tego nie egzekwuje. |
| `source` | o | o | o | o | o | o | |
| `services[]` | o | o | o | o | o | o | Mapują się na usługi obiektu i flagi zlecenia. |
| `object_kind` | o | o | **W** | **W** | **W** | **W** | Lista `OBJECT_KINDS` jak w zleceniu. |
| pinezka `maps_url` / `lat,lng` | o | o | **W** | **W** | **W** | **W** | Front wysyła `lat/lng` sparsowane z linku. |
| `address`, `city` | o | o | o | o | o | o | Schowane w „Więcej szczegółów”. Brak kodu pocztowego. Adres jest jeden dla obiektu i klienta naraz. |
| `estimated_monthly` / `estimated_setup` | o | o | o | o | o | o | Oferta ich nie aktualizuje (P1-3 z audytu). |
| `expected_close_date` | o | o | o | o | o | o | |
| `salesperson_id` | A (zalogowany) | o | o | o | o | o | |
| `probability` | — | — | — | — | — | — | Martwa kolumna. Ważenie idzie po etapie (`LEAD_STAGE_WEIGHT`). |
| oferta (`offers.lead_id`) | o | o | o | o | o | o | Etap „Oferta” nie wymaga oferty. Utworzenie oferty nie przesuwa etapu. |
| `object_id` | — | — | — | — | — | A (convert) / A (zlecenie, COALESCE) | |
| `order_id` | — | — | — | — | — | o | Zlecenie nie zmienia etapu. |
| `lost_reason` | — | — | — | — | — | — | Na „przegrany” **W**. |

Wniosek: dziś obowiązkowość rośnie tylko raz (rodzaj + pinezka od wizji). Etapy „oferta”, „negocjacje” i „wygrany” niczego nowego nie wymagają. Komplet danych do zlecenia nie jest pilnowany na żadnym etapie.

### Czego potrzebują dokumenty docelowe, a czego szansa w ogóle nie ma

| Dane | Zlecenie (wymagane) | Oferta | Konwersja (obiekt + kontrahent) | Projekt monitoringu | Jest w `leads`? |
|---|---|---|---|---|---|
| Osoba zlecająca: imię, telefon, e-mail | **W** (krok 1) | — | — | — | częściowo: kontakt albo `prospect_*` (opcjonalne) |
| Płatnik: nazwa, NIP | **W** | migawka `client_name/nip` | **W** (NIP przy nowym) | — | tak (NIP od NOWA-SZANSA) |
| E-mail do faktur | **w** (krok 2) | — | — | — | **nie** (prefill bierze `prospect_email`) |
| Adres, kod, miasto płatnika | o (nowy kontrahent) | — | o | — | **nie** (prefill konwersji wkleja adres obiektu) |
| Pinezka obiektu | **w** (krok 4) | — | o | `objPin` w JSON | tak |
| Nazwa obiektu (SAFESTAR) | **W** | `site` | **W** | `name` **W** | **nie**, zastępuje ją tytuł szansy |
| Rodzaj obiektu | o | — | — (obiekt nie ma kolumny) | — | tak |
| Kontakt na obiekcie: osoba, telefon | **W** | — | — | — | częściowo (jeden kontakt na wszystko) |
| Usługi / okresy usług | o (`objectServices`, start wymagany, gdy są usługi) | pozycje | flagi has_* | — | tak (`services`) |
| Liczba kamer, montaż, typ instalacji (nowa / przejęcie) | o | pozycje | o | kamery w designerze | **nie** |
| Abonament ZDW / OFI, wdrożenie | o | wyliczane | o | — | jeden `estimated_monthly` (bez podziału ZDW/OFI) |
| Długość umowy, dzierżawa, wystawca faktury | o | `contract_months`, lease | — | — | **nie** |
| Spółka wystawiająca | — | `company_id` | — | — | **nie** |

---

## 2. Powiązania szansy (FK, prefill, konwersja)

```
contractors ◄─ leads.contractor_id (NULL = prospekt: prospect_name/nip/phone/email)
objects     ◄─ leads.object_id     (ustawia convert albo zlecenie przez COALESCE)
orders      ◄─ leads.order_id  ⇄  orders.lead_id   (cykl FK, „1 szansa = 1 zlecenie”, 409)
offers.lead_id ─► leads            (wiele ofert/wersji na szansę)
contacts.lead_id ─► leads          (pojedyncze, kontakt należy do JEDNEJ szansy)
calendar_events.lead_id ─► leads   (aktywności, gnicie, touchLead)
monitoring_projects ── BRAK powiązania z leads (tylko object_id, NULL dozwolone)
```

Przepływy danych:

| Ścieżka | Co przechodzi | Czego nie przenosi albo co gubi |
|---|---|---|
| **Szansa → oferta** (`POST /offers {leadId}`, przycisk „Nowa oferta” od razu tworzy szkic i przenosi do `/technical/oferty`) | `contractorId`, `clientName/Nip` (kartoteka > prospekt), `objectId`, `site` = tytuł, `address` = adres + miasto, `salespersonId` (`offers.ts:1447`) | usługi (pozycje oferty od zera), rodzaj obiektu, wartości szacunkowe, kontakt, pinezka. Oferta nie przesuwa etapu i nie aktualizuje kwot szansy. |
| **Oferta zaakceptowana → zlecenie** (`offers.ts` accept) | płatnik z oferty / kontrahenta, `objectName` = `site`, `address`, kwoty z sum oferty, `leadId` (jeśli wolny), handlowiec | **kontakt bierze z body albo z `contractors.contact_person/phone/email`**, a nie z kontaktów szansy ani `prospect_*`. Prospekt bez kontrahenta wpada więc w 400 „brak osoby zlecającej…”. Gubi `objectKind`, `objectCity`, pinezkę i usługi szansy. Etap szansy bez zmian (tylko baner-podpowiedź). |
| **Szansa → zlecenie** (`GET /:id/order-prefill` → `/orders/formularz?leadId=`, wypełnia tylko PUSTE pola) | osoba zlecająca i kontakt na obiekcie z tego samego kontaktu (główny kontrahenta > pierwszy szansy > `contact_person` > nazwa prospekta), telefon i e-mail, płatnik, **e-mail do faktur = e-mail prospekta**, `objectName` = **tytuł szansy**, rodzaj, adres, miasto, pinezka (szansa > obiekt), flagi usług, `monthlyAmount`, okresy usług ze startem „dziś (szacunkowo)” | `lat/lng` (tylko link), adres płatnika ≠ adres obiektu, kod pocztowy, liczba kamer, długość umowy, dzierżawa, wystawca. Nie korzysta z zaakceptowanej oferty szansy (kwoty, dzierżawa, długość). Zlecenie ustawia `object_id`/`contractor_id` w szansie, ale **nie zmienia etapu**. |
| **Wygrana → convert** (`LeadConvertDialog` → `POST /:id/convert`) | kontrahent: istniejący albo nowy z `prospect_*` (adres i miasto = **adres obiektu** z szansy, kod pusty), obiekt: nazwa = tytuł, adres, miasto, `maps_url`, flagi usług, `monthly_zdw` = `estimated_monthly`, `setup_cost`, handlowiec, kontakty szansy przepięte do kontrahenta i obiektu | `lat/lng` szansy nie trafia do `objects.latitude/longitude`. Dialog ładuje **pełną kartotekę w `Select`** (`getContractorCatalog`), podczas gdy LeadDialog już tego nie robi. **Nie sprawdza `lead.object_id`**, patrz luka L1. |
| **Projekt monitoringu** | brak | Projekt powstaje osobno (nazwa, adres, opcjonalny `objectId`). Szansa nie ma przycisku ani FK. |

### Co jest dziś duplikowane albo wpisywane ponownie
1. **Adres i miasto**: wpisane w szansie, potem jeszcze raz w konwersji (klient i obiekt mają osobne pola z tym samym prefillem), w zleceniu (adres płatnika nowego kontrahenta jest pusty) i w projekcie (od zera).
2. **Nazwa obiektu**: szansa nie ma takiego pola, więc tytuł („Firma — Wspólnota mieszkaniowa”) ląduje jako nazwa obiektu w SAFESTAR, w ofercie i w kartotece. Handlowiec poprawia to ręcznie w każdym dokumencie.
3. **Usługi, liczba kamer, typ instalacji, abonament ZDW/OFI**: pytane w konwersji, potem jeszcze raz w zleceniu (kroki „Montaż”, „Zakres”), a pozycje oferty i tak budowane są od zera.
4. **Kontakt**: jeden `contacts.lead_id` na szansę, przez co ta sama osoba bywa zakładana N razy (P2-5 z audytu). Akceptacja oferty kontaktów szansy w ogóle nie czyta.
5. **Kwoty**: `estimated_monthly` w szansie, sumy w ofercie, `monthlyAmount` w zleceniu i `monthly_zdw` w obiekcie. Nic nie synchronizuje się w żadną stronę (zlecenie z karty szansy bierze szacunek, a nie kwotę z zaakceptowanej oferty).
6. **Dane firmy z wykazu VAT**: `fillFromRegistry` w LeadDialog wstawia tylko nazwę. Adres siedziby, REGON i kod przepadają, a potem wpisuje się je ręcznie w konwersji lub zleceniu.

---

## 3. Luki i ryzyka (stan dzisiejszy)

- **L1 (błąd danych): podwójny obiekt.** „Utwórz zlecenie” z `createObject` zakłada obiekt i wpisuje `leads.object_id`, ale etap zostaje otwarty, więc przycisk „Wygrana” dalej jest widoczny. `convert` zawsze robi `INSERT objects` (`leads.ts:1426`), nie patrząc na `lead.object_id`, a potem nadpisuje `leads.object_id` nowym obiektem. W kartotece powstają dwa obiekty dla jednego klienta.
- **L2:** dwie konkurencyjne drogi do „wygranej” (convert vs. zlecenie vs. akceptacja oferty). Żadna nie domyka drugiej: zlecenie nie ustawia etapu, convert nie wie o zleceniu, a akceptacja oferty pokazuje tylko podpowiedź.
- **L3:** etapy „oferta” i „negocjacje” nie wymagają oferty, a „wygrany” nie wymaga ani zaakceptowanej oferty, ani zlecenia. Lejek może być niespójny z dokumentami (P1-3 z audytu dalej otwarte).
- **L4:** przejścia są dowolne (skok o kilka etapów, cofanie z wygranej). Tylko PATCH sprawdza lokalizację, inne braki przy skoku przechodzą.
- **L5:** szansa nie ma pól, które zlecenie wymaga: e-mail do faktur, nazwa obiektu, kontakt na obiekcie (osobny od decydenta), adres płatnika z kodem, termin startu. Nie da się więc przed etapem „wygrany” wymusić kompletu, bo nie ma gdzie go wpisać.
- **L6:** brak FK `monitoring_projects ↔ leads`. Projekt nie skorzysta z adresu, pinezki ani klienta szansy, a karta szansy go nie pokaże. Warunek „projekt dostępny dopiero gdy adres + firma + obiekt” nie ma dziś na czym stanąć.
- **L7:** `privatePerson` nie jest utrwalane. Szansa osoby prywatnej przy edycji jest nie do odróżnienia od starej szansy bez NIP-u, a zlecenie i tak wymaga NIP-u płatnika (`requireString payerNip`). Ścieżka „dom prywatny → zlecenie” jest niewyjaśniona.
- **L8:** akceptacja oferty dla prospekta (bez `contractor_id`) kończy się 400, jeśli nie podano kontaktu w body, bo `resolveContact` patrzy tylko na kontrahenta.
- **L9:** `lat/lng` szansy giną w zleceniu i konwersji (przechodzi tylko link), a obiekt potem geokoduje adres od nowa.

---

## 4. Gdzie UX jest ciężki dla handlowca

| Miejsce | Kliknięcia / tarcie | Co blokuje |
|---|---|---|
| Nowa szansa | Otwarcie dialogu, wpisanie NIP-u, 300 ms lookupu, „Wstaw dane” (tylko nazwa), telefon, e-mail, chipy usług, abonament. Adres i miasto są w zwiniętym „Więcej szczegółów”. Około 8–12 akcji. | Bez NIP-u trzeba zaznaczyć „Osoba prywatna”. Wykaz VAT bywa niedostępny (502). |
| Przesunięcie na wizję | Drop na kanbanie albo klik w stepper otwiera pełny dialog edycji (cały formularz), w nim rozwinięcie pinezki i wybór na mapie lub wklejenie linku. | Komunikat jest czytelny, ale dialog nie mówi „brakuje tylko tych 2 pól”. Pokazuje cały formularz. |
| Etap „Oferta” | „Nowa oferta” od razu tworzy szkic i wyrzuca do `/technical/oferty` (inny moduł, klucz `technical/oferty`). Powrót przez historię przeglądarki. | Bez klucza: 403 po kliknięciu (P2-7). Każde kliknięcie zostawia szkic. |
| Wygrana | „Wygrana” otwiera dialog konwersji z drugim kompletem pól (klient: adres/kod/telefon/e-mail, obiekt: nazwa/adres/usługi/kamery/ZDW/OFI/instalacja) i kartoteką w `Select` bez wyszukiwania. | Nazwa kontrahenta i obiektu domyślnie = tytuł szansy, trzeba poprawić. |
| Zlecenie | Jeden klik, potem kreator 7–8 kroków. Prefill wypełnia około połowy pól. Trzeba dopisać e-mail do faktur (jeśli inny niż prospekta), nazwę obiektu SAFESTAR, osobny kontakt na obiekcie, kamery i montaż, długość umowy, dzierżawę, wystawcę i start usług. | Kroki blokują przejście, dopóki nie ma wymaganych pól. Przy szansie, która ma już zlecenie, formularz to mówi (409), ale dopiero w formularzu, nie na karcie. |
| Wygrana + zlecenie | Dwa dialogi z tymi samymi danymi obiektu (L1/L2). Kolejność decyduje o duplikacie. | — |
| Projekt monitoringu | Brak drogi z szansy: trzeba wejść w Monitoring, założyć projekt i przepisać nazwę i adres. | — |
| Karta szansy na telefonie | 7 przycisków w nagłówku (P3-4). „Zrobione” bez pytania o następny krok (P1-2). | — |

---

## 5. Wnioski pod docelowy pipeline (do decyzji właściciela, nie implementowane)

Propozycja progresji pól obowiązkowych. Każdy etap dokłada tylko to, czego wymaga następny dokument:

| Etap | Nowe pola wymagane | Odblokowuje |
|---|---|---|
| nowy | klient (NIP→kartoteka/VAT albo osoba prywatna), telefon **lub** e-mail | — |
| kontakt | osoba kontaktowa (imię, telefon, e-mail) jako encja `contacts` (decydent), usługi (≥1) | — |
| wizja | rodzaj obiektu, pinezka, **adres + miasto obiektu**, **nazwa obiektu** (nowe pole zamiast tytułu) | **Projekt monitoringu** (adres + firma + obiekt kompletne) |
| oferta | ≥1 oferta powiązana (utworzenie oferty samo przesuwa na ten etap), abonament z oferty | Oferta (z prefillem usług i rodzaju) |
| negocjacje | przewidywane zamknięcie, adres płatnika (z VAT), e-mail do faktur | — |
| wygrany | zaakceptowana oferta **albo** jawne „bez oferty”, kontakt na obiekcie (może = decydent), start usług | **Zlecenie** z kompletem. Konwersja i zlecenie jako JEDEN krok (obiekt powstaje raz). |

Warunki techniczne tej zmiany:
1. Nowe kolumny w `leads`: `object_name`, `postal_code`, adres płatnika (albo z VAT do `contractors` od razu przy NIP-ie), `invoice_email`, `private_person` (bool), `site_contact_id`. Migracja: uwaga na `when` (pamięć `migration-when-ordering`).
2. FK `monitoring_projects.lead_id` + przycisk „Projekt” na karcie szansy, aktywny dopiero przy komplecie (adres, firma, obiekt).
3. Jedna funkcja `leadReadiness(lead) → {stage → missing[]}` w `src/lib/sales-leads.ts` z lustrem w `sales-labels.ts` (jak `leadMissingLocation`). Na karcie: checklista „Do następnego etapu brakuje: …” z polami edytowalnymi inline zamiast pełnego dialogu.
4. Naprawić L1 przed resztą: `convert` ma używać `lead.object_id`, jeśli jest. Najlepiej scalić convert ze zleceniem albo ukryć „Wygrana”, gdy jest zlecenie.
5. Akceptacja oferty i zlecenie powinny czytać kontakty szansy i `prospect_*` (L8). Zlecenie z karty szansy powinno brać kwoty z zaakceptowanej oferty, jeśli jest.
6. Rozstrzygnąć przejścia: zakaz skoku o kilka etapów bez kompletu (backend liczy braki dla etapu docelowego, a nie tylko lokalizację).
