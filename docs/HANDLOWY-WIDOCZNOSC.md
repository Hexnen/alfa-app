# Handlowy — widoczność „tylko swoje” (kontrakt, 2026-11-02)

Decyzje właściciela:
- Handlowiec widzi WYŁĄCZNIE swoje: wydarzenia (calendar_events department='handlowy'), szanse (leads) i kontakty (contacts).
- „Swoje” = powiązanie przez `salespeople.user_id` = zalogowany użytkownik (przypisany handlowiec / przypisani w calendar_event_salespeople / właściciel leada/kontaktu), plus rekordy utworzone przez niego (created_by), jeśli kolumna istnieje.
- Widzi wszystko: admin ORAZ nowy klucz uprawnienia `handlowy/wszystkie` (kierownik; view wystarcza), nadawany w panelu admina (admin-permissions).
- Użytkownik handlowy bez przypiętego `salespeople.user_id` i bez klucza = widzi pusto (nie wszystko!).
- Egzekwowanie na BACKENDZIE wierszowo: lista, szczegóły, edycja, usuwanie, pickery (/leads/pickers itd.), /activity/recent, feed ICS, SSE live, eksporty, pulpit (agregaty liczone tylko z widocznych), src/lib/ai/freeSlots.ts. Nowy helper w src/lib/calendar-scope.ts (lub sales-scope.ts) używany wszędzie; test scripts/test-sales-calendar-perms.ts rozszerzyć o oba kierunki.
- Frontend: usunąć przełącznik „Moje/Wszyscy” dla zwykłych handlowców (SalesScopeToggle/useSalesScope) — dla kierownika/admina zostaje jako filtr. Brak przypiętego konta → czytelny komunikat.
- Migracje Drizzle: uwaga na kolejność `when` (patrz pamięć migration-when-ordering). Wpis w changelogu przez /commit — agent NIE commituje.

---

## Raport (wdrożenie 2026-11-02, agent; niezacommitowane)

### Model (jedno źródło prawdy: `src/lib/sales-scope.ts`)
- `seesAllSales(user)` = admin ∨ `handlowy/wszystkie` (view) ∨ konto BEZ żadnego klucza modułu handlowego (`handlowy/{pulpit,leady,kontakty,aktywnosci,kalendarz}`; `handlowy/godziny` się nie liczy). Ostatni warunek: biuro z `contractors`/`objects` czyta kontakty na karcie kontrahenta bez zmian, a routery montowane bez bramki (skrypty) działają jak dotąd.
- „Swoje” (konto → `salespeople.user_id`; brak przypięcia → sid = -1, czyli zostaje tylko `created_by`):
  - szansa: `salesperson_id` = ja ∨ `created_by` = ja,
  - wydarzenie handlowe: `created_by` ∨ przypisany w `calendar_event_salespeople` ∨ wydarzenie MOJEJ szansy (`lead_id`),
  - klient (kontrahent): opiekun `contractors.salesperson_id` ∨ mam z nim szansę ∨ prowadzę jego obiekt,
  - obiekt: `objects.salesperson_id` = ja ∨ (obiekt bez handlowca, a ja opiekunem kontrahenta) ∨ podpięty pod moją szansę,
  - kontakt: `created_by` ∨ kontakt mojej szansy ∨ mojego klienta ∨ mojego obiektu. **Bez nowej kolumny i migracji** — właściciel wyprowadzany przy odczycie (decyzja „lub wyprowadź” z doprecyzowania); przepisanie szansy/klienta od razu przenosi kontakty, nie ma backfillu, który by się rozjeżdżał, i nie ma ryzyka `when`.
  - oferta: `offers.salesperson_id` = ja ∨ `lower(created_by)` = mój e-mail (kolumna trzyma LOGIN) ∨ oferta mojej szansy. Zawężane tylko gdy `restrictOffers` (handlowiec bez `handlowy/wszystkie` i BEZ `technical/oferty-koszty`) — technicy i posiadacze klucza kosztowego bez zmian.
- Konto handlowe bez przypięcia widzi tylko to, co samo utworzyło (w praktyce pusto) — nigdy wszystko.
- Cudzy wiersz = **404** („nie istnieje”), żeby nie dało się zgadywać id; między działami zostaje 403 (calendar-scope).

### Gdzie egzekwowane (backend)
- `calendar-scope.assertEventAccess` — dla działu handlowego sprawdza też wiersz (`canSeeEventRow`), więc pokrywa wszystkie trasy pojedynczego wydarzenia/notatki/załącznika/pogody/copy-to-object. Sygnatura wymaga teraz `ev.id`.
- `routes/calendar.ts`: `/events`, `/notes/search` (nowy parametr `eventScope` w `calendar-queries.searchNotes`), `/conflicts`, `/weather` (batch), `/availability?department=handlowy` (tylko swoje urlopy), `/objects/:id/events`, `/pick/contacts` (szansa musi być widoczna + filtr kontaktów), POST/PUT `/events` (podpięta szansa/kontakt muszą być widoczne → 400; przy edycji tylko ZMIENIONE powiązanie), SSE `/live` (sygnały handlowe przycinane do widocznych id). ICS bez zmian — już wcześniej dawał wyłącznie wydarzenia właściciela tokenu (także kierownikowi).
- `routes/leads.ts`: lista/pick/board/stats-pipeline (pulpit liczy agregaty tylko z widocznych), `leadRow(id, user)` w KAŻDEJ trasie `/:id…` (GET, PUT, PATCH stage, convert, order-prefill, DELETE, restore) — zamyka P3-5 z `HANDLOWY-AUDYT-UX.md`. W PUT odczyt „after” bez kontroli (przepisanie na kolegę nie wycofuje zapisu).
- `routes/contacts.ts`: lista, karta (+ jej wydarzenia), PUT, DELETE; POST/PUT pod cudzą szansę → 400.
- `routes/activity.ts`: `/recent` i `/object/:id` (wpisy cudzych wydarzeń handlowych wypadają).
- `routes/offers.ts`: middleware na wszystkie `/offers/:id…` (szczegóły, edycja, wersje, sekcje, pozycje, teksty, send/reject/accept, reprice, share = podgląd/PDF) + filtr listy + POST/PUT pod cudzą szansę → 400. Publiczny podgląd po tokenie bez zmian.
- Kartoteka w kontekście handlowym: `GET /contractors/catalog`, `GET /contractors/pick`, `GET /objects/catalog` (`lib/object-catalog.ts` dostał `scope`) — zawężane tylko gdy konto weszło WYŁĄCZNIE kluczami handlowymi (`restrictCatalogToOwn`); z kluczem pełnej kartoteki, Zleceń, Umów, kalendarza technicznego, realizacji, protokołów/wycen — pełny słownik (te moduły go potrzebują). Pełne strony `/contractors`, `/objects` są za kluczami `contractors`/`objects` → bez zmian.
- Asystent AI (`lib/ai/calendarTools.ts`): `get_event`/`show_events` przepuszczają wydarzenie tylko przez `assertEventAccess` (wcześniej czytały dowolne id, także handlowe). `freeSlots.ts` już był wyłącznie techniczny — bez zmian.

### Uprawnienia i frontend
- Nowy klucz `handlowy/wszystkie` („Widzi cały dział (kierownik)”) w `TABS` backendu i frontu (panel admina pokazuje go automatycznie); na froncie w `NON_NAVIGABLE_KEYS` (to zasięg, nie ekran).
- `SalesScopeToggle.tsx`: `seesAllSales` (lustro backendu), hook zwraca `seesAll`/`unlinked`; przełącznik „Moje/Wszyscy” tylko dla widzących wszystko z własnym portfelem; zwykły handlowiec ma `scope="all"` na sztywno (backend i tak przycina). `SalesUnlinkedNotice` (pełny na Pulpicie/Leadach/Aktywnościach/Kontaktach, `compact` w pasku filtrów kalendarza handlowego).
- `LeadDialog.tsx` nietknięty (przebudowa osobnym etapem, `HANDLOWY-NOWA-SZANSA.md`).

### Testy (kopia bazy, Node 22) — wszystkie zielone
- `test-sales-calendar-perms.ts` 160 OK — nowa sekcja 10: szanse, kontakty, kalendarz, notatki, kolizje, dostępność, pickery, dziennik, ICS, słowniki kontrahentów/obiektów, oferty; w obu kierunkach (A↔B) + kierownik + admin + nieprzypięty + technik z kluczem kosztowym.
- `test-leads.ts` (+ sekcja 10), `test-sales-calendar.ts` (filtr po cudzym handlowcu tylko dla kierownika), `test-lead-order`, `test-offers`, `test-calendar-live`, `test-calendar-realizations`, `test-technik-perms`, `test-catalog-perms`, `test-perms-audit`.
- `test-catalog-perms` i `test-perms-audit`: kontom handlowym, które sprawdzają kształt/bramki między działami, dodano `handlowy/wszystkie` — ich asercje nie dotyczą widoczności wierszy.
- NIE uruchomione: `test-offers-perms.ts`, `test-analytics-perms.ts` — wymagają żywego serwera na `data/alfa.db` (odmawiają kopii).
- Typecheck backend + frontend czysty; eslint zmienionych plików bez nowych uwag.

### Ograniczenia / do decyzji
- SSE: wydarzenie, które przestało być „moje” (przepisane na kolegę), nie wyśle sygnału — karta odświeży je przy przeładowaniu zakresu.
- Handlowiec z samymi kluczami handlowymi nie wybierze w słowniku kontrahenta, z którym jeszcze nic nie ma — nowa szansa idzie przez prospekta/NIP (`HANDLOWY-NOWA-SZANSA.md`; P2-1 duplikaty musi szukać poza widocznością).
- `assistant/apply-changes` (AI) nadal może zmienić wydarzenie po id z kluczem `technical/kalendarz` (istniejąca luka międzydziałowa, poza zakresem).
- ~~Oferty: handlowiec z `technical/oferty-koszty` widzi wszystkie oferty~~ — zamknięte w drugiej rundzie (niżej).
- Brak wpisu w changelogu (przez `/commit`).

### Zmienione pliki
Nowy: `src/lib/sales-scope.ts`. Backend: `src/lib/calendar-scope.ts`, `src/lib/calendar-queries.ts`, `src/lib/object-catalog.ts`, `src/lib/ai/calendarTools.ts`, `src/lib/auth/permissions.ts`, `src/routes/{calendar,leads,contacts,activity,offers,contractors,objects}.ts`. Frontend: `frontend/src/auth/permissions.ts`, `frontend/src/components/sales/SalesScopeToggle.tsx`, `frontend/src/components/calendar/CalendarPage.tsx`, `frontend/src/pages/Handlowy{Pulpit,Leady,Aktywnosci,Kontakty}.tsx`. Testy: `scripts/test-sales-calendar-perms.ts`, `scripts/test-leads.ts`, `scripts/test-sales-calendar.ts`, `scripts/test-catalog-perms.ts`, `scripts/test-perms-audit.ts`.

## Druga runda (2026-11-02, agent; niezacommitowane) — analityka i oferty

### Analityka „tylko swoje”
- `GET /analytics/lejek` (klucz `analityka/handlowcy`): do filtrów kohorty, historii etapów i „gnicia” dokładany `leadVisibleSql(salesScope(user))` — handlowiec liczy lejek, przegrane, tabelę „Handlowcy” i openNow/rotting wyłącznie ze swoich szans (opiekun ∨ autor). Filtr `salespersonId` działa dalej, ale tylko W ŚRODKU zasięgu (filtr na kolegę = 0). Nieprzypięte konto handlowe → pusto.
- `GET /analytics/handlowcy`: `baseline(c, sales)` zawęża wiersze obiektów do EFEKTYWNEGO opiekuna = ja PRZED sumami (kafelki nie zdradzają wyniku firmy, portfel niczyj = 0), lista handlowców tylko własny wiersz (bez pensji/prowizji kolegów).
- Bez zmian: admin, `handlowy/wszystkie`, konta bez kluczy handlowych (zarząd z samą Analityką) — cały zespół. `/analytics/kontrahenci` i `/analytics/obiekty` NIE zawężane: to rentowność obiektów pod osobnymi kluczami (`analityka/kontrahenci|obiekty`), nadawanymi zarządowi; gdyby handlowiec je dostał, zobaczy całą firmę — wtedy przekazać `salesScope` do `baseline` tak jak w `/handlowcy`.
- Front bez zmian (backend przycina; `HandlowcyView` po prostu dostaje mniej wierszy).

### Oferty niezależne od klucza kosztowego
- `restrictOffers(user)` = `!seesAllSales(user)`: handlowiec (dowolny klucz `handlowy/{pulpit,leady,kontakty,aktywnosci,kalendarz}` bez `handlowy/wszystkie`) widzi tylko swoje oferty także z `technical/oferty-koszty`. Klucz kosztowy daje wyłącznie pola kosztów (`lib/offer-costs.ts`) na ofertach, które konto i tak widzi. Konta czysto techniczne/biurowe (bez kluczy handlowych) — wszystkie oferty jak dotąd.

### Testy (kopia bazy, Node 22)
- `test-leads.ts` sekcja 12 (router analityki zamontowany w `clientFor`): lejek handlowca = 2 własne szanse, filtr na kolegę = 0, nieprzypięty pusto, zarząd = kierownik = cały zespół, bez `analityka/handlowcy` 403; `/handlowcy` — własny wiersz, portfel niczyj 0, zarząd/kierownik wszyscy.
- `test-offers.ts` blok „Widoczność tylko swoje vs klucz kosztowy”: handlowiec z kluczem kosztowym — swoja (z kosztami) tak, cudza 404 (GET/PUT) i poza listą; bez klucza — swoja bez kosztów; kierownik i konta techniczne (z/bez klucza) — obie.
- `test-sales-calendar-perms.ts`: asercja „handlowiec z kluczem kosztowym bez zawężenia” odwrócona (teraz tylko swoje).
- Zielone: test-leads, test-offers, test-sales-calendar-perms, test-lead-order. `test-analytics.ts` ma 1 FAIL (`CAM4: jednostki = 4`) — występuje też na `HEAD:src/routes/analytics.ts`, niezwiązany z tą zmianą. Typecheck backend + frontend czysty.

### Pliki
`src/lib/sales-scope.ts` (`restrictOffers` + komentarze), `src/routes/analytics.ts`, `src/routes/offers.ts` (komentarz), `scripts/test-leads.ts`, `scripts/test-offers.ts`, `scripts/test-sales-calendar-perms.ts`.

## Weryfikacja w przeglądarce (2026-11-02, agent; niezacommitowane)

### Środowisko
- KOPIA bazy (`better-sqlite3 .backup` z `data/alfa.db` do scratchpadu), w kopii wyłączony poller/wysyłka poczty (`cma_mail_settings`). Własna para serwerów: backend `PORT=4012 ALFA_DB_PATH=<kopia> tsx src/index.ts` (bez watch — gwarantuje świeży kod), Vite `ALFA_WEB_PORT=4010 ALFA_API_PORT=4012`. Instancji 4000/4001 i `./alfa` nie ruszałem (`./alfa stop` robi `pkill -f vite`/`tsx watch`, ubiłby serwery użytkownika i innych sesji); własne procesy zatrzymane po PID.
- Chrome: playwrightowy `chromium_headless_shell-1243` + `LD_LIBRARY_PATH=/config/libs` (stały katalog z bibliotekami — w scratchpadach poprzednich sesji `libs/` już nie było) + `FONTCONFIG_FILE` z `/config/.fonts`. Sesje przez wiersze `sessions` (`diagvt*`, tylko w kopii).
- Seed w kopii: handlowcy A (Anna) i B (Bartek) z przypiętymi kontami i samymi kluczami `handlowy/*`, kierownik K (`handlowy/wszystkie` + własny portfel), U bez przypięcia, admin `msajdak`; po szansie/kontakcie/spotkaniu/ofercie na A, B i K; A opiekunem jednego kontrahenta. Do sprawdzenia ofert A/B/K dostali `technical/oferty`. Skrypty: `seed.cjs`, `vis.mjs`, `dlg.mjs`, `off.mjs` w scratchpadzie sesji.

### (a) Widoczność — wynik: zgodnie z kontraktem
| konto | Pulpit / Leady / Aktywności / Kalendarz / Kontakty | przełącznik | komunikat |
|---|---|---|---|
| A | tylko VT-A (+ kontakt A) | brak | — |
| B | tylko VT-B (+ kontakt B) | brak | — |
| K | „Moje” = VT-K; „Wszyscy” = A+B+K (Kontakty bez przełącznika — od razu wszystko) | jest (Pulpit, Leady, Aktywności, Kalendarz) | — |
| admin | wszystko | brak (admin bez portfela — „Wszyscy” na sztywno) | — |
| U | pusto | brak | `sales-unlinked-notice` na wszystkich 5 ekranach (w kalendarzu wersja kompaktowa) |
- Cudza szansa po URL-u (`/handlowy/leady/<id B>` jako A i odwrotnie) → „Nie znaleziono szansy / Szansa nie istnieje” (API 404).
- Oferty: `/technical/oferty` i sekcja „Oferty” na karcie szansy — A widzi tylko VT/A/1, B tylko VT/B/1, K obie; `GET /offers/<cudza>` = 404.
- Pulpit admina/kierownika nie pokazuje VT-K, bo jego spotkanie jest jutro (agenda = dziś) — nie błąd.

### (b) Dialog „Nowa szansa” — wynik: działa, z poprawkami układu na telefonie
- Brak pola „Szansa (%)” w dialogu (390 px i desktop), brak „%” na kartach kanbanu; karta szansy pokazuje tylko „Ważony abonament (etap 10%)”.
- Pusty zapis → „Podaj NIP klienta — po nim sprawdzimy kartotekę i wykaz VAT…”.
- NIP własnego kontrahenta → zielona karta „Klient z kartoteki · Koszalin · NIP …” + ostrzeżenie o własnej otwartej szansie. NIP kontrahenta spoza portfela → karta + „Klient jest już w kartotece firmy — szansa zostanie podpięta pod niego.”
- NIP prospekta z otwartą szansą B → ostrzeżenie „prowadzi Bartek Handlowy, etap Wizja” BEZ tytułu cudzej szansy (zgodnie z minimum danych). Zapis na „Nowy” mimo ostrzeżenia przechodzi (ostrzeżenie, nie blokada).
- Wykaz VAT MF w chwili testu odpowiadał „HTTP 400: Trwa aktualizacja bazy danych” (proxy 502) — dialog pokazuje to czytelnie, nazwę da się wpisać ręcznie. Zewnętrzne, nie błąd aplikacji; „Wstaw dane” nie dało się więc kliknąć.
- „Wizja” bez rodzaju i pinezki → blokada z komunikatem (front). Kanban: przeciągnięcie szansy „Nowy” na „Wizja” otwiera „Edycja szansy” z etapem Wizja; zapis bez uzupełnienia → ten sam komunikat. Karta szansy: klik „Wizja” w stepperze → dialog z etapem Wizja.
- Opiekun w „Więcej szczegółów”: „Ty — nowa szansa trafia do Twojego portfela”.

### Poprawione (punktowo, frontend)
1. **Dialog na 390 px przewijał się w bok** (scrollWidth 525 przy 388): niełamliwe podsumowanie zwiniętej sekcji „Więcej szczegółów” rozpychało kolumnę gridu `DialogContent`; po rozwinięciu pinezki drugi winowajca — input wyszukiwania w `LocationPicker` (flex bez `minWidth: 0`). Poprawki: `min-w-0` na kontenerze treści `LeadDialog.tsx`, `minWidth: 0` w `LocationPicker.tsx`. Po zmianie 388/388, także z rozwiniętą pinezką i szczegółami.
2. **Komunikat walidacji**: „wymaga: rodzaj obiektu i pinezkę na mapie” → „wymaga rodzaju obiektu i pinezki na mapie” (`LeadDialog.tsx`).
3. **Ostrzeżenie o duplikacie dla własnej szansy** mówiło „prowadzi Anna Handlowa … nie dublujesz tematu kolegi” samej Annie → „prowadzisz Ty”, a gdy wszystkie duplikaty są moje: „Może wystarczy zaktualizować istniejącą szansę…” (`LeadDialog.tsx`, pole `mine` z `nip-check`).
4. **Leady: filtr „Wszyscy handlowcy” u zwykłego handlowca** (lista wszystkich nazwisk, filtr na kolegę = zawsze pusto) → pokazywany tylko przy `seesAll` (`HandlowyLeady.tsx`).
5. **KPI „Ważony abonament”** miał podpis „MRR × prawdopodobieństwo” → „MRR × waga etapu” (`HandlowyLeady.tsx`).
6. **Karta szansy na 390 px** była szersza niż ekran (layout 413 px): `min-w-0` na kolumnach gridu (`HandlowyLeadDetails.tsx`) + wiersz aktywności na telefonie bez etykiet „Zrobione”/„+1 dzień” (same ikony, etykiety od `sm`; `ActivityList.tsx`) — to samo naprawiło Aktywności (395 → 390).
7. **Pulpit na 390 px**: karty Agenda/Wymagają uwagi miały 572 px i były ucinane przez `overflow-x-clip` layoutu → `[&>*]:min-w-0` na obu siatkach (`HandlowyPulpit.tsx`).
- Typecheck frontu czysty; eslint zmienionych plików bez nowych uwag (5× `no-explicit-any` w `LocationPicker.tsx` istniało wcześniej).

### Zgłoszone, nie poprawiane
- Kalendarz handlowy: zwykły handlowiec ma w filtrach chip „Handlowcy” z listą kolegów (filtr na kolegę = pusto) — analogicznie do pkt 4, ale filtr siedzi we wspólnym kalendarzu (techniczny/handlowy), więc do decyzji przy nim.
- Kontakty u kierownika: brak przełącznika „Moje/Wszyscy” (od razu wszystko) — niespójne z pozostałymi ekranami, jeśli ma być — osobna zmiana.
- Pulpit 390 px: wiersze lejka (`components/analytics/RankBar.tsx`, `w-32`) wystają ~7 px — wspólny komponent analityki, kosmetyka.
- Kontakty 390 px: tabela przewija się w karcie (OK wizualnie), ale strona raportuje szerokość layoutu 619 px — do sprawdzenia, czy telefon nie pomniejsza widoku.
