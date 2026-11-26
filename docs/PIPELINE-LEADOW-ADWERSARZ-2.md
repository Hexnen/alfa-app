# Pipeline leadów — adwersarz planu (2), 2026-11-26

Przedmiot krytyki: `docs/PIPELINE-LEADOW-PLAN.md`. Decyzje wiążące: `docs/PIPELINE-LEADOW-DECYZJE.md`.
Tryb: tylko odczyt, kod `master` @ e85ac57 + niezacommitowane prace NOWA-SZANSA/WIDOCZNOSC. Błędów z „Fazy 0” nie weryfikowałem (robi to ADWERSARZ-1).
Każdy zarzut sprawdziłem w kodzie (plik:linia). Poprawki to propozycje zmian w planie, nie w kodzie.

---

## KRYTYCZNE

### K1. Osoba prywatna nie ma żadnej drogi do wygranej ani do zlecenia
Plan wpuszcza osobę prywatną na etapie „nowy”, ale dalej tabela zakłada firmę. Kod na każdym kolejnym kroku wymaga NIP-u:
- `contractors.nip` jest `NOT NULL UNIQUE` (`src/db/schema.ts:32`), a `objects.contractor_id` jest `NOT NULL` (`schema.ts:68-70`). Bez kontrahenta nie powstanie więc ani obiekt, ani zlecenie na obiekt.
- `convert` odrzuca brak NIP-u i błędną sumę kontrolną (`src/routes/leads.ts:1390-1393`), a front blokuje to samo (`LeadConvertDialog.tsx:109-110`). Przycisk „Wygrana” prowadzi zawsze przez convert (`HandlowyLeady.tsx:331-333`).
- Kreator zlecenia na kroku płatnika wymaga poprawnego NIP-u (`frontend/src/lib/orderIntakeSteps.ts:293-296`), backend tak samo (`src/services/orders.ts:110`).
- Akceptacja oferty kończy się 400 przy braku NIP-u (`src/routes/offers.ts:2783-2794`).
- „Adres płatnika z wykazu VAT” (etap negocjacje) dla osoby prywatnej nie istnieje.

Skutek: szansa „dom prywatny” po planie dojdzie najwyżej do „negocjacji” i tam utknie. To jest dokładnie przypadek „handlowiec utknie”, którego właściciel zabronił.
**Poprawka planu:** dopisać osobny wiersz, jak etapy wyglądają dla osoby prywatnej, oraz decyzję modelu. Warianty: (a) kontrahent-osoba bez NIP-u, co wymaga zdjęcia `NOT NULL UNIQUE` z `contractors.nip` (unikalność tylko dla niepustych), PESEL albo adres jako klucz, `payer_nip` nullable w `orders` i zmian w kreatorze, akceptacji oraz convert; (b) świadomie „osoba prywatna = tylko oferta, zlecenie poza systemem”. Do tego czasu `private_person` jako kolumna w Fazie 1 niczego nie rozwiązuje. To pytanie do właściciela (Q1).

### K2. Fazy w złej kolejności: handlowiec traci możliwość przejścia lejka między Fazą 1 a Fazą 3
- Typowy handlowiec nie ma `technical/oferty` ani `orders` (ANALIZA-C §1.2, potwierdzone w `src/middleware/auth.ts:316` `/offers` → `technical/oferty` i `:191` `/orders` → `orders`).
- Faza 1 wprowadza twardą bramkę „oferta: ≥1 oferta powiązana”, bez wyjątków. Handlowiec bez klucza ofert nie założy oferty, więc nie wyjdzie poza „wizję”. Dziś może.
- Faza 2 scala convert ze zleceniem w jeden krok. Convert działa dziś pod `handlowy/leady`, zlecenie wymaga `orders` (`HandlowyLeadDetails.tsx:122,349`). Po scaleniu handlowiec bez `orders` w ogóle nie zamknie wygranej. Ścieżka handlowa pod `handlowy/leady` pojawia się dopiero w Fazie 3.
- Faza 2 każe akceptacji oferty „otworzyć formularz zlecenia”. Formularz `/orders/formularz` stoi za `orders` (AccessGuard), a jego słowniki (`/orders/payer-objects`, `/contractors/by-nip`) też (C §1.3 #7a). Dla handlowca to martwy przycisk aż do Fazy 3.

**Poprawka planu:** zlecenie i oferta zakładane trasami szansy (część Fazy 3) muszą wejść razem z bramkami z Fazy 1 albo przed nimi. Druga możliwość: bramki „≥1 oferta” i „wygrany” włączyć dopiero w Fazie 3, a w Fazie 1 zostawić tylko pola danych szansy. Plan musi też jawnie powiedzieć, czy handlowiec dostaje `technical/oferty` (opcja A z C) i czy zapis do `/offers/packages` i `/offers/texts` ma osobny `writeTabs`. „Oferta przez trasę szansy” nie zastąpi całego edytora `/offers/*`, który ma kilkadziesiąt tras (`offers.ts:782-3231`).

### K3. Tabela nie pokrywa pól wymaganych przez zlecenie (pełne porównanie)
Wymagania realne: backend `parseOrderInput` (`src/services/orders.ts:110-128`, `:339-347`), kreator (`orderIntakeSteps.ts:189-247`, `:262-300`), akceptacja (`offers.ts:2687-2698`, `:2783-2794`).

| Pole wymagane przez zlecenie | Gdzie wymagane | Etap w planie | Ocena |
|---|---|---|---|
| Osoba zlecająca: imię | BE `orders.ts:114` | kontakt (osoba kontaktowa) | OK |
| Telefon zlecającego **i** e-mail zlecającego (oba) | BE `orders.ts:115-116`, kreator `:193-196`, akceptacja `offers.ts:2695-2696` | „telefon **lub** e-mail” (nowy), „telefon/e-mail” (kontakt) | **NIE POKRYTE.** Szansa z samym telefonem przejdzie wszystkie etapy, a zlecenie i akceptacja ją odrzucą |
| Nazwa i NIP płatnika | BE `:110-111` | nowy | OK poza osobą prywatną (K1) |
| E-mail do faktur (format) | kreator `:203-204`, `:297-299` (tylko front) | negocjacje | OK; trzeba przyjąć `contractors.email` jako źródło dla klienta z kartoteki |
| Pinezka jako **link** (`objectLocationUrl`) | kreator `:215-217` | wizja („pinezka” = link **albo** lat/lng, `leads.ts:1075-1077`) | Luka: szansa z samymi `lat/lng` przejdzie bramkę, a prefill zlecenia czyta tylko `mapsUrl` (`leads.ts:1575-1580`), więc krok 4 kreatora ją zablokuje. Z UI to dziś zawsze link, ale API pozwala na `lat/lng` |
| Nazwa obiektu | BE `:121` | wizja | OK, ale prefill trzech dokumentów dalej bierze `lead.title` (D2) |
| Kontakt na obiekcie: osoba **i telefon** | BE `:127-128`, kreator `:224-225` | wygrany („kontakt na obiekcie”) | Częściowo. Plan nie mówi, że kontakt musi mieć telefon (`contacts.phone` jest opcjonalne) |
| Typ instalacji (nowa/przejęcie) przy zakładaniu obiektu | BE `orders.ts:339-347` | **brak** | **NIE POKRYTE.** Kreator wpisuje go na sztywno jako `"new"` (`OrderIntakeForm.tsx:480`), więc przejęcie instalacji z szansy nigdy nie jest zapisywane. Convert o to pyta (`leads.ts:1423`), zlecenie już nie |
| Wybór istniejącego albo nowego kontrahenta i obiektu | BE `orders.ts:325-337` | brak (implicit) | Patrz K4: nowy obiekt powstaje zawsze |
| Start usługi, gdy są usługi albo montaż | kreator `:248-262` | wygrany („termin startu”) | OK, ale plan wymaga go bezwarunkowo |
| Liczba kamer | opcjonalne | wygrany, bezwarunkowo | **Za wcześnie albo zbędnie:** dla samego SSWiN/OFI to pole bez sensu (P: warunkowo od usługi `kamery`) |
| Długość umowy | opcjonalne | wygrany, bezwarunkowo | Zbędne przy jednorazowym montażu lub sprzedaży bez abonamentu |
| Przewidywane zamknięcie | **nigdzie** | negocjacje | Łamie zasadę planu „etap dokłada tylko pola potrzebne następnemu dokumentowi” |
| Adres płatnika | opcjonalne (`contractorAddress`) | negocjacje, „z wykazu VAT” | Nadmiar. Wykaz VAT bywa niedostępny (502, ANALIZA-A §4), więc twarda bramka zależna od zewnętrznego API zablokuje handlowca. Pole musi dać się wpisać ręcznie |
| Kod pocztowy obiektu | — | wizja | **Dane do nikąd:** `objects` nie ma `postal_code` (`schema.ts:66-140`), `orders` też nie (tylko `object_address/city`). Kod wpisany w szansie przepada przy konwersji i zleceniu, wbrew zasadzie „dane wpisane raz” |

Oferta (`offers.ts:1432-1515`, `:1699-1716`) wymaga tylko daty i ≥1 pozycji do wysyłki, a akceptacja dodatkowo ważności, NIP-u i kontaktów jak wyżej. Projekt (`monitoring_projects`, `schema.ts:1420-1436`) wymaga tylko `name`.
**Poprawka planu:** (1) od „kontaktu” wymagać osoby z telefonem **i** e-mailem (albo przenieść e-mail na „negocjacje”, ale wtedy jawnie); (2) „kontakt na obiekcie” = osoba + telefon; (3) typ instalacji (nowa/przejęcie) na „wizji” albo „wygranym” oraz przekazanie go do kreatora zamiast stałego `"new"`; (4) kamery i długość umowy warunkowo (usługa `kamery`, abonament); (5) przewidywane zamknięcie jako opcjonalne (to prognoza, nie dane dokumentu); (6) adres płatnika opcjonalny, z VAT jako prefill, nie jako bramka; (7) kod pocztowy albo dodać do `objects` i `orders` (migracja), albo usunąć z bramki; (8) „pinezka” w bramce = link albo lat/lng, a prefill zlecenia składa link z `lat/lng`.

### K4. Istniejący klient i istniejący obiekt: każdy proces kończy się duplikatem obiektu
To codzienny przypadek firmy ochroniarskiej z zaimportowaną bazą (rozbudowa, dodatkowe kamery, przejęcie). Plan „1 szansa = 1 obiekt” nie mówi, jak wskazać obiekt, który już jest w kartotece.
- API szansy przyjmuje `objectId` (`leads.ts:1037`), ale `LeadDialog.tsx` nie ma wyboru obiektu (brak `objectId` i pickera w pliku).
- Convert zawsze robi `INSERT objects` (`leads.ts:1426-1450`).
- Kreator zlecenia z szansy ustawia `createObject: leadObjectId === null` (`OrderIntakeForm.tsx:469-471`), czyli bez obiektu w szansie zakłada nowy, nawet gdy kontrahent ma ich 20.
- Bramka „wizja” każe wpisać rodzaj, pinezkę, adres, kod i nazwę od nowa, choć obiekt ma je w kartotece. Źródła się rozjeżdżają: prefill zlecenia woli `lead.mapsUrl` od pinezki obiektu (`leads.ts:1575-1580`).

**Poprawka planu (Faza 1):** na etapie „kontakt” albo „wizja” dodać pytanie „Obiekt istniejący z kartoteki klienta / nowy”, z pickerem obiektów kontrahenta pod sales-scope. Przy obiekcie istniejącym bramka „wizja” liczy dane z obiektu (bez kopiowania do szansy), a convert, zlecenie i projekt używają `lead.object_id`. To trzeba zaprojektować przed scaleniem convert ze zleceniem (Faza 2), bo inaczej scalenie utrwali duplikaty.

### K5. Bramki etapów nie są zdefiniowane dla przejść, które istnieją w kodzie
Plan mówi tylko „blokada liczona dla etapu docelowego”. W kodzie etap zmienia się pięcioma drogami, a jedna z nich dziś omija nawet obecne reguły:
- `PUT /leads/:id` przyjmuje dowolny `stage`, także `wygrany`/`przegrany` (`leads.ts:1009-1011`), bez `won_at`, bez powodu przegranej i bez konwersji. `LeadDialog` pokazuje w selekcie wszystkie etapy, z zamkniętymi włącznie (`LeadDialog.tsx:437-446`). To obejście bramki „wygrany” i „powód przegranej” z poziomu UI.
- `POST /leads` z etapem docelowym (`leads.ts:1160`). Szansa założona od razu na „negocjacjach” nie ma jak mieć oferty (oferta wymaga istniejącej szansy), więc bramka „≥1 oferta” robi z POST na późny etap błąd nie do obejścia.
- Planowane „utworzenie oferty przesuwa na etap oferta”. Co, jeśli szansa jest na „nowy”/„kontakt” bez danych „wizji”? (a) blokować ofertę, (b) przesuwać mimo braków, łamiąc bramkę, czy (c) nie przesuwać? Co, jeśli jest na „negocjacjach”? Wtedy nie wolno cofać. Oferta podpięta później przez `PUT /offers {leadId}` z `Oferty.tsx` (LeadPicker) albo z `from-monitoring` też musi to rozstrzygać.
- Niezmiennik „≥1 oferta” można zepsuć po fakcie: szkic da się usunąć (`offers.ts:1557-1575`), a `PUT /offers` przepina albo odpina `leadId` (`offers.ts:1515-1525`). Szansa na „oferta/negocjacje” zostaje wtedy z zerem ofert.
- Cofanie z „wygranego”: backend czyści `won_at` (`leads.ts:1304`), ale obiekt, kontrahent i zlecenie zostają podpięte. Plan milczy, czy cofnięcie szansy ze zleceniem jest dozwolone.
- „przegrany”: plan go nie wymienia. Musi zostać osiągalny z każdego etapu bez bramek (dziś celowo bez lokalizacji, `HANDLOWY-NOWA-SZANSA.md` §Rodzaj obiektu). Wznowienie z przegranej na etap otwarty podlega bramce etapu docelowego.
- Sprzeczność „wygrany: zaakceptowana oferta **albo bez oferty**” z kumulatywnością: jeśli wygrany dziedziczy „≥1 oferta” z etapu „oferta”, wyjście „bez oferty” jest martwe.

**Poprawka planu:** dopisać tabelę przejść. `leadReadiness` wołane w POST, PUT (zawsze, gdy zmienia się `stage`), PATCH, convert/zlecenie i auto-przesunięciu. PUT nie może ustawiać `wygrany`/`przegrany` (tylko dedykowane trasy), więc selekt w dialogu bez etapów zamkniętych. POST tylko do „wizji”. Auto-przesunięcie z oferty tylko w przód i tylko gdy bramka przechodzi (w przeciwnym razie oferta powstaje, a etap stoi). Wymóg „≥1 oferta” liczyć jako „≥1 oferta albo jawne bez oferty” na wszystkich etapach od „oferty”. Cofanie z „wygranego” zablokować, gdy jest zlecenie. Przegrana zawsze dozwolona.

---

## WAŻNE

### W1. „Zaakceptowana oferta” jako warunek wygranej jest dziś cykliczny ze zleceniem
Akceptacja wymaga oferty wysłanej i ważnej (`offers.ts:2741-2753`) i **w tej samej transakcji zakłada zlecenie** (`offers.ts:2817-2860`), bez zmiany etapu. Tabela planu mówi: „wygrany (wymaga zaakceptowanej oferty) → odblokowuje zlecenie”. Przy obecnej akceptacji zlecenie istnieje, zanim szansa w ogóle może być wygrana, a potem convert dorabia obiekt obok zlecenia z `object_id = NULL`. Plan uzależnia to od otwartej decyzji nr 2, ale nie podaje wariantu tabeli dla „cichego zlecenia”.
Dodatkowo: klient zgadza się telefonicznie po `valid_until`, więc handlowiec musi zrobić nową wersję, wysłać ją i zaakceptować. To trzy kroki, żeby „wygrać”.
**Poprawka:** zapisać oba warianty. „Formularz” oznacza, że akceptacja to tylko status, a zlecenie powstaje w kroku „wygrany”. „Ciche” oznacza, że akceptacja sama przesuwa szansę na „wygrany” (z bramką) i zakłada obiekt. Dla UX: „Akceptuj” na szkicu albo ofercie po terminie robi wysłanie i akceptację jednym krokiem, z wpisem w dzienniku.

### W2. „Warianty” w planie kolidują z istniejącymi wersjami i wariantami sekcji
W kodzie są już dwa mechanizmy:
- **wersje** (rodzina `parent_id`/`version`, `offers.ts:1590-1690`): kopia, w tym `lead_id`;
- **warianty sekcji wewnątrz jednej oferty** (`variant_group`/`variant_selected`, `schema.ts:2531-2560`): akceptacja liczy tylko wybrany wariant (`offers.ts:2870-2875`).

Plan mówi o „kilku ofertach (wariantach)” i o „wyborze zaakceptowanej, pozostałe zamykane”. Nie ma jednak statusu, w którym można zamknąć szkic („rejected” wymaga wysłanej, `offers.ts:1745-1755`; `OFFER_STATUSES` `schema.ts:2385-2391`). Nie wiadomo też, czy liczą się wersje tej samej rodziny. Do tego zmiana wariantu sekcji po wysłaniu jest zamrożona, więc klient wybierający „wariant B” wymusza nową wersję.
**Poprawka:** zdefiniować słownik: wersja (poprawka tej samej oferty), wariant (sekcja alternatywna), oferta alternatywna (osobna rodzina). Akceptacja pozwala wybrać wariant sekcji w dialogu (bez nowej wersji). „Zamykanie pozostałych” dotyczy tylko innych rodzin, przez nowy status `superseded` (zmiana `OFFER_STATUSES`, filtrów listy, widoku publicznego) albo przez samo oznaczenie bez zmiany statusu.

### W3. Brak reguły źródła prawdy dla kwot i parametrów, plan dokłada czwarte źródło
Plan dodaje do `leads` „start usług, długość umowy, liczba kamer”. Te same dane są w ofercie (`contract_months`, `params.cameras`, `schema.ts:2457`), w zleceniu (`contract_length_months`, `camera_count`) i w obiekcie (`camera_count`, `monthly_zdw`). Prefill „oferta > projekt > szansa” (Faza 2) oznacza, że przy zaakceptowanej ofercie pola szansy wymagane na „wygranym” są ignorowane, czyli handlowiec wpisuje je na próżno. Ważony lejek liczy z `estimated_monthly`, które oferta nie aktualizuje (audyt P1-3), a plan tego nie rusza.
Edycja po zleceniu: oferta zaakceptowana jest zamrożona, ale `POST /:id/version` działa z każdego statusu (`offers.ts:1590-1600`), więc powstaje nowa wersja „aneksu”. Zlecenie się nie zmienia i plan nie mówi, co wtedy.
**Poprawka:** pola „liczba kamer / długość umowy / start” wymagać w szansie **tylko przy „bez oferty”**. Przy ofercie czytać je z oferty, a start podawać w kroku zlecenia. Zapisać regułę: do akceptacji źródłem jest szansa, potem oferta, a po utworzeniu zlecenia jest ono źródłem prawdy, a obiekt jego pochodną. Wersja zaakceptowanej oferty to aneks, poza zakresem: zablokować akceptację albo ostrzec. Przy wysłaniu lub akceptacji oferty aktualizować `estimated_monthly`/`setup` szansy (P1-3).

### W4. Synteza zgubiła ustalenia z analiz B i C
Nie ma ich w żadnej fazie planu:
- B §2.4 / B #3: `convert` **nie dopina `contractor_id`/`object_id` do ofert szansy** (a w Fazie 2 także do projektów szansy). Bez tego akceptacja oferty z prospekta da zlecenie bez obiektu.
- B #6: sekcje startowe oferty z `lead.services`.
- B 2.3(e): link do oferty w `OrderDetails.tsx`.
- C U3: ukrycie linków „zlecenie →” i „szkic WZ →” dla handlowca bez `orders`/`technical/magazyn` (dziś przekierowują na `/`).
- C §1.6 B: odczyt `GET /camera-models` dla handlowca (designer bez tego ma pustą bibliotekę szablonów) i `writeTabs` dla pakietów i tekstów.
- C K3/K6: mapowanie kategorii oferty na usługi obiektu jako zadanie (plan ma tylko pytanie nr 3, bez fazy wdrożenia).
- C K5: przy otwartym pytaniu o „ochronę” bramka „≥1 usługa” wymusza na szansie wybór ze słownika, który nie ma `kd` ani serwisu (`schema.ts:2860` vs `OFFER_KINDS`/`OFFER_SECTION_CATEGORIES`, `schema.ts:2382`, `:2518`). Szansa „tylko kontrola dostępu” albo „serwis” nie ma czego zaznaczyć.

**Poprawka:** dopisać do Fazy 2 (propagacja FK, link w zleceniu), Fazy 3 (U3, camera-models, writeTabs) i rozstrzygnąć słownik usług **przed** Fazą 1, bo „≥1 usługa” jest bramką w Fazie 1.

### W5. Faza 3 jest niedoszacowana: designer ma trasy bez identyfikatora projektu
Kontrola wierszowa „projekt widoczny, jeśli szansa widoczna” musi objąć trasy po `photoId`, `overlayId`, `snapshotId` i `jobId` (`src/routes/monitoring.ts:348,366,446,509-546,581,642,664`). Każda wymaga rozwiązania rodzica, a `dwg-import/:jobId` to zadanie w pamięci, bez wiersza w bazie. Designer woła je bezpośrednio (`frontend/public/monitoring/designer.html`, `fetch('/api/monitoring/overlays/'+…)`, `dwg-import/'+jobId`). Do tego `/monitoring/pick/objects` jest niezawężone (C 6c).
**Poprawka:** wycenić Fazę 3 na L, wydzielić „bramkę wierszową monitoringu” jako osobne zadanie z obowiązkowym testem w stylu `scripts/test-sales-calendar-perms.ts`, a `dwg-import` związać z projektem (job ↔ projectId).

### W6. „Poproś technika o projekt”: handlowiec nie może pisać do kalendarza technicznego
`calendar-scope.ts:29-32`: edycja działu `technical` wymaga `technical/kalendarz`. Handlowiec nie założy zadania w kalendarzu technicznym ani nie zobaczy, czy ktoś je podjął. Panel technika (`/technik`) pokazuje typy wydarzeń z flagami `canProtocol/canProgress`, a typu „projekt” nie ma.
**Poprawka:** dedykowana trasa `POST /leads/:id/project-request` (serwer zakłada wydarzenie techniczne z `lead_id`, bez nadawania klucza), status prośby widoczny na karcie szansy (data, technik, gotowe/niegotowe) i decyzja, czy prośba trafia do panelu technika (nowy typ albo `zadanie`), plus powiadomienie handlowca, gdy projekt jest gotowy. Do tego sprawdzić, czy techniczne wydarzenie z `lead_id` nie odsłania technikowi danych szansy ponad potrzebę.

### W7. Kontakt na etapie „kontakt” zmusza do duplikowania osób
`contacts.lead_id` jest pojedyncze (`schema.ts:2952`, audyt P2-5). Zarządca z wieloma wspólnotami musi być zakładany przy każdej szansie. Do tego telefon i e-mail z etapu „nowy” (`prospect_phone/email`) to drugi magazyn tych samych danych co kontakt z etapu „kontakt”. To dwa wpisy tej samej osoby, wbrew zasadzie „dane wpisane raz”.
**Poprawka:** bramka „osoba kontaktowa” liczy także kontakty kontrahenta (`contacts.contractor_id`, tak jak prefill `leads.ts:1544-1552`). Na „nowym” pierwszy telefon lub e-mail zapisywać od razu jako kontakt (encja), a nie `prospect_*`. Rozważyć `lead_contacts` (P2-5) w Fazie 1, bo inaczej `site_contact_id` też będzie kopią.

### W8. Zapis notatki i tytułu przechodzi przez ten sam PUT co bramki
`HandlowyLeadDetails.tsx:218,229` zapisuje tytuł i notatkę przez `PUT /leads/:id`. Decyzja „braki uzupełniać przy najbliższej edycji” zrealizowana prosto (readiness na każdym PUT) zablokuje dopisanie notatki na szansie z brakami. Pełny `LeadDialog` wysyła zawsze klucze lokalizacji (`HANDLOWY-NOWA-SZANSA.md`), więc dziś każdy zapis dialogu odpala kontrolę.
**Poprawka:** readiness tylko przy zmianie etapu i przy zapisie pól należących do bramki aktualnego etapu (z listą braków, nie 400 na pierwszym). Notatka, tytuł i aktywności nigdy nie są blokowane.

### W9. UX bramek: kanban, telefon, czerwone pola dla danych spoza szansy
- Drag&drop to HTML5 `draggable` (`LeadBoard.tsx:217,298`), więc na dotyku nie działa. Na telefonie zostaje stepper karty. Plan powinien projektować checklistę mobile-first, a nie „edycję w miejscu na karcie” rozumianą desktopowo.
- Checklista „edycja w miejscu” nie obsłuży braków, które są osobnymi dokumentami: „≥1 oferta”, „zaakceptowana oferta”, „kontakt” (encja, `ContactDialog`). Plan musi dla każdej pozycji checklisty podać akcję („Utwórz ofertę”, „Dodaj osobę”, „Wybierz z kontaktów”), a nie pole.
- Drop na „wygrany” otworzy po scaleniu convert + zlecenie (Faza 2) kreator wielokrokowy z poziomu kanbanu.
- Etap „wizja” to wg podpowiedzi „Umówiona **albo** wykonana” (`frontend/src/lib/sales-labels.ts:82`). Przy umawianiu wizji handlowiec nie zna jeszcze nazwy obiektu w SAFESTAR ani kodu pocztowego, więc bramka jest za wcześnie dla połowy przypadków. Propozycja: nazwa obiektu z domyślną wartością (rodzaj + ulica, do poprawy), kod z geokodera, przycisk „moja lokalizacja” do pinezki na telefonie. Ewentualnie rozdzielić „wizja umówiona” / „po wizji”.
- „Bez oferty” musi być akcją z uzasadnieniem (pole w dzienniku), inaczej stanie się domyślnym obejściem bramki.

### W10. Analityka lejka i testy nie są w planie
- `GET /analytics/lejek` liczy z historii zmian etapu (`src/routes/analytics.ts:1467`, `:1608`). Auto-przesunięcie z oferty i wygrana przez zlecenie muszą zapisywać `stage_changed`/`won` w dzienniku, inaczej konwersja etapów się rozjedzie. Dodatkowo lejek nie jest zawężany przez sales-scope (uwaga w `HANDLOWY-NOWA-SZANSA.md`).
- Twarde bramki bez wyjątków rozbiją istniejące testy, które zakładają szanse z minimalnym zestawem pól i przesuwają je po etapach: `scripts/test-leads.ts`, `test-lead-order.ts`, `test-offers.ts`, `test-sales-calendar.ts`, `test-monitoring-object-link.ts`, `test-offers-perms.ts`.
**Poprawka:** w Fazie 1 helper testowy „szansa gotowa do etapu X” i nowa sekcja testów readiness (każde przejście i każda droga: POST/PUT/PATCH/convert/auto). W każdej fazie test uprawnień. Wpis changelogu przez `/commit` przy każdej fazie (CLAUDE.md).

### W11. Publiczny formularz zlecenia dzieli kroki z wewnętrznym
`ORDER_INTAKE_STEPS` używają i `OrderIntakeForm`, i `PublicOrderForm.tsx`. Każda zmiana wymagalności w krokach (typ instalacji, kod, nazwa obiektu, prefill `?offerId=`) dotknie anonimowego formularza ZDW. Plan o nim nie wspomina.
**Poprawka:** zmiany wymagalności robić w warstwie prefillu i formularza „z szansy”, a nie w `ORDER_INTAKE_STEPS`, albo dodać jawny test publicznego formularza.

---

## DROBNE

- **D1. Cykle FK.** Plan dodaje `orders.offer_id`, a `offers.order_id` już jest. To druga para dwukierunkowa obok `leads.order_id ⇄ orders.lead_id`, czyli dwa źródła tej samej relacji. Wystarczy jeden kierunek (czytać `offers.order_id` w szczegółach zlecenia, B 2.3e). Trójkąt `offers.lead_id` / `offers.monitoring_project_id` → `monitoring_projects.lead_id` wymaga niezmiennika „lead oferty = lead projektu” (walidacja w trasie).
- **D2. Nazwa obiektu.** Nowa kolumna `object_name` nic nie da bez zmiany prefillów, które biorą `lead.title`: oferta `site` (`offers.ts:1466`), order-prefill (`leads.ts:1610`), convert (dialog), nazwa projektu. Wpisać do Fazy 1.
- **D3. Rodzaj obiektu przepada w kartotece.** `objects` nie ma `object_kind` (`schema.ts:66-140`), więc dane z bramki „wizja” giną przy konwersji. Albo kolumna w `objects`, albo świadomie „tylko w zleceniu”.
- **D4. Wystawca / spółka.** Ani tabela, ani prefill nie niosą `company_id` oferty → `invoice_issuer` zlecenia przy „bez oferty”. Przy kilku spółkach (drafty umów) warto mieć to na szansie albo w kroku wygranej.
- **D5. Telefon lub e-mail przy kliencie z kartoteki.** Szansa z `contractor_id` nie ma `prospect_phone`, więc readiness musi przyjmować telefon i e-mail kontrahenta i kontaktów kontrahenta, inaczej handlowiec przepisze dane z kartoteki.
- **D6. Adres płatnika i e-mail do faktur dla klienta z kartoteki** to kolumny `contractors`, nie `leads`. Dublowanie ich w szansie tworzy kolejne źródło prawdy. Przy kliencie z kartoteki trzeba je edytować w kartotece (a konto zawężone nie ma klucza `contractors`) albo przez trasę szansy.
- **D7. Wycięcie z planu.** „Przewidywane zamknięcie” jako bramka (K3) oraz Faza 4 do czasu odpowiedzi na pytanie o katalogi (blokuje ją brak danych, nie kod). Nie planować jej z terminem.
- **D8. Wagi etapów** (`LEAD_STAGE_WEIGHT`) a auto-przesunięcia: szansa skoczy na „oferta” (60%) przez sam szkic. Rozważyć liczenie dopiero od oferty wysłanej.
- **D9. Projekt dla prospekta.** Owner: „dane firmy”. Dla osoby prywatnej firmy nie ma, więc bramka projektu musi mieć wariant prywatny (Q1).

---

## Pytania tylko do właściciela

1. **Osoba prywatna:** ma dojść do zlecenia i obiektu w kartotece (zmiana modelu: kontrahent bez NIP-u), czy szansa prywatna kończy się na ofercie? Czy projekt jest dla niej dostępny?
2. **Istniejący obiekt:** szansa na rozbudowę lub dodatkowe usługi na obiekcie z kartoteki. Handlowiec wybiera obiekt z listy klienta, a bramka „wizja” jest wtedy spełniona danymi obiektu?
3. **Uprawnienia:** handlowiec dostaje `technical/oferty` (edytor ofert jak dziś), czy oferty mają mieć osobną ścieżkę handlową? Może zmieniać wspólne pakiety i wzorce tekstów?
4. **„Wizja”** oznacza wizję umówioną czy wykonaną? Od tego zależy, czy nazwa obiektu i kod mogą być wymagane na tym etapie.
5. **E-mail zlecającego:** zlecenie wymaga i telefonu, i e-maila osoby zlecającej. Od którego etapu wymagać obu?
6. **„Bez oferty”:** kto może to wybrać, czy z obowiązkowym uzasadnieniem i czy wtedy kwoty (abonament, montaż) są wymagane w szansie?
7. **Cofanie:** czy wolno cofnąć szansę z „wygranego”, gdy jest już zlecenie lub obiekt? Czy wolno cofnąć etap, gdy istnieje wysłana oferta?
8. **Oferty alternatywne:** wystarczą warianty sekcji w jednej ofercie, czy potrzebne są osobne oferty dla jednej szansy? Co się dzieje z pozostałymi po akceptacji?
9. **Oferta po terminie zaakceptowana telefonicznie:** wolno ją zaakceptować bez nowej wersji?
10. **Typ instalacji (nowa/przejęcie):** czy ma być zbierany w szansie? Dziś zlecenie z szansy zawsze zapisuje „nowa”.
11. **Kod pocztowy obiektu:** ma trafić do kartoteki obiektów i zlecenia (migracja), czy rezygnujemy z niego w bramce?
12. **Prośba o projekt do technika:** ma być widoczna w panelu technika, do kogo trafia (dyspozytor czy konkretny technik) i czy handlowiec ma dostawać powiadomienie o gotowym projekcie?
