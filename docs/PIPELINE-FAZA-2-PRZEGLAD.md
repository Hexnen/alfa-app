# Pipeline leadów: przegląd adwersarza, runda 2 (backend Faz 0–2, 2026-11-26)

Przedmiot: niezacommitowany backend Faz 0–2 (`git diff HEAD -- src scripts`, nowe `src/lib/lead-readiness.ts` i `src/lib/service-registry.ts`, migracje 0123 i 0124). Frontu nie oceniałem, bo inny agent go teraz zmienia.

Metoda: lektura kodu oraz odtworzenia jednorazowym skryptem na KOPII bazy (`scripts/test-on-copy.ts`, Node 22, `MF_OFFLINE=1`). Trasy szły przez `app.request` z prawdziwym `tabPermissionGuard`. Skrypt nie jest w repo, leży w scratchpadzie sesji: `.../scratchpad/rv2/rv2.mts`, sekcje wybiera zmienna `RV2_SECTION` (ids, leads, renewal, apply, gates, more).

Konta w odtworzeniach:
- A, B: handlowcy z samymi kluczami `handlowy/*` (leady, kontakty i pulpit z prawem edycji),
- V: `handlowy/leady` tylko do odczytu,
- PUL: sam `handlowy/pulpit`,
- T: technik z `technical/oferty: edit`,
- OFF: biuro z `orders` i `objects` (edycja),
- NO: konto bez kluczy handlowych.

## Naprawy z 1. rundy: skuteczne czy nie

| # | Stan | Dowód |
|---|---|---|
| K1 (id oferty w innej postaci) | **skuteczna** | ODTWORZONE. 16 wariantów (`.0`, `0x`, `e0`, `+`, `%2B`, `0…`, `%00`, `%20`, `/…`, `…/`, `%2F`, `;a`, `?`, `#`) × 8 tras (GET, PUT, share, accept, version, send, reprice-preview, texts) × 2 oferty (technika bez szansy, handlowca B). Wszystko daje 404. `/number/:slug` (także wielkimi literami) daje 404. `?leadId=` w każdej postaci zwraca pustą listę. |
| W1 (szkic i oferta po terminie przy wygranej) | **skuteczna** | `test-pipeline-faza1` zielony. Prefill B pokazuje szkice z `selectable:false`. |
| W2 (wyczyszczone pole wraca z prefillu) | **skuteczna** | `test-pipeline-faza1` (W2) zielony. Kod: `leads.ts`, pętla `has(k)` w `POST /win`. |
| W3 („wygrany” obok `/win`) | **skuteczna** | ODTWORZONE. `PATCH /stage`, `PUT` i `POST` z `wygrany` dają `WON_ONLY_BY_WIN`. `POST stage=przegrany` bez powodu daje `LOST_NEEDS_REASON`. |
| W4 (linki w `OfferEditor`) | front, nie oceniałem | — |
| D1 (`payerName` z body) | **skuteczna** | `test-pipeline-faza1` (D1) zielony. W `services/orders.ts` płatnik przy kontrahencie jest zawsze brany z kartoteki. |
| D2–D5 | front, nie oceniałem | — |
| D6 (kwoty w `by-object`/`by-contractor` dla biura) | otwarte, czeka na decyzję | bez zmian |
| D7 (bramka „po NIP-ie”) | otwarte i **poszerzone** w Fazie 2 | patrz K2-1 i D-2 niżej |
| D8 (brak śladu zmiany opiekuna kontrahenta) | **nienaprawione** | `leads.ts`, `PATCH /owners`: dla kontrahenta nadal nie ma `logActivity` |
| D9 (`/companies` dla handlowca) | **nienaprawione** | ODTWORZONE. A dostaje `employerMarkup*`, `contractsCount` i `objectsCount`. |
| D10 (martwe `convert`) | **skuteczna** | ODTWORZONE: `POST /leads/:id/convert` daje 404. |

## KRYTYCZNE

### K2-1. Handlowiec z samymi kluczami `handlowy/*` zmienia warunki umowy na obiekcie dowolnego klienta, którego NIP zna. Robi to przez wygraną szansy typu „odnowienie”. ODTWORZONE
Odnowienie zapisuje kartotekę od razu, bez zlecenia i bez kliknięcia biura. Do tego klienta spoza portfela wolno wskazać samym NIP-em (D7), a NIP jest daną publiczną.
- Kroki (konto A, klient i obiekt należą do handlowca B):
  1. `POST /leads {contractorId: <klient B>, contractorNip: <jego NIP>, objectId: <obiekt B>, kind: "odnowienie", contact:{…}}` daje 201.
  2. `POST /leads/:id/win {noOffer:true, serviceStartDate, contractLengthMonths:12, monthlyAmount:900, changes:{monthlyZdw:0, expectedEndDate:"2026-12-31"}}` daje 201.
  3. Obiekt B: `monthly_zdw` 900 → **0**, `expected_end_date` 2027-06-30 → **2026-12-31**. Opiekun obiektu nadal B.
- Gdzie:
  - `leads.ts`, `POST /win`, blok `mode === "renewal"`, który woła `applyServiceChangesToObject` (`lead-readiness.ts:762`),
  - `parseChangesOverride` (`leads.ts:2157`) przyjmuje dowolne kwoty ≥ 0 i dowolny koniec umowy,
  - `assertContractorReachable` (`leads.ts:1275`) i `assertObjectForLead` przy `contractorChecked=true` przepuszczają klienta i obiekt innego opiekuna po samym NIP-ie.
- Skutek:
  - konto bez `objects` (a nawet bez `orders`) zeruje abonament, skraca albo wydłuża umowę i dopisuje usługi i kamery w kartotece kolegi,
  - zmienia się przychód w analityce, liście obiektów i portfelach,
  - jedyny ślad to wpis w historii obiektu.

  Kontrakt przewiduje zapis odnowienia wprost, ale nie przewiduje go na cudzym portfelu ani zmniejszania kwot bez kontroli.
- Poprawka (minimum):
  1. W trybie `renewal` wymagać, żeby obiekt był „mój” w ścisłym sensie: `objects.salesperson_id = ja`, albo obiekt bez handlowca u klienta, którego jestem opiekunem. Inaczej scope.all (admin, `handlowy/wszystkie`). Pozostałym zwracać 403 „Odnowienie u klienta innego opiekuna — przekaż szansę opiekunowi”. Możliwa alternatywa: odnowienie spoza portfela zapisuje tylko `won_changes` i czeka na „Wprowadź do kartoteki”, analogicznie do zlecenia.
  2. `changes` z body (ręczne nadpisanie kwot i końca umowy) przyjmować tylko od konta z `objects: edit` albo scope.all. Handlowcowi zostaje stan docelowy z oferty i szansy.
  3. Do decyzji właściciela: czy klienta z PRZYPISANYM opiekunem w ogóle wolno podpiąć do szansy innego handlowca. Decyzja „opiekun = handlowiec oryginalny” sugeruje, że nie, a dziś przepuszcza go sam NIP.
- Test: do `test-pipeline-faza2-readiness` §9 dopisać „A: odnowienie obiektu B (klient wskazany po NIP) → 403, obiekt bez zmian”.

## WAŻNE

### W2-1. „Wprowadź do kartoteki” stosuje nieaktualną migawkę „było → będzie”. Skutki: podwójne kamery, zdublowane okresy, cofnięte ręczne zmiany, zapis na innym obiekcie. ODTWORZONE
`applyServiceChangesToObject` (`lead-readiness.ts:762`) wykonuje `ops` i `after` policzone przy wygranej. Nie porównuje ich z bieżącym stanem obiektu, a `POST /orders/:id/apply-to-object` (`orders.ts:363`) tego nie sprawdza. Odtworzone przypadki:

| Scenariusz | Oczekiwane | Wynik |
|---|---|---|
| (a) Obiekt ma 8 kamer i 400 zł. Dwie rozbudowy wygrane przed jakimkolwiek wprowadzeniem: cel 12 kamer i 550 zł oraz cel 10 kamer i 500 zł, obie dodają KD. Oba wprowadzenia dają 200. | 12 kamer | **14 kamer** (8+4+2), dwa okresy `kd`, ZDW = 500 (drugie wprowadzenie nadpisało 550) |
| (b) Obiekt bez kamer. Dwa zlecenia „dodaj kamery”: 4 i 6. | max 6 | **10 kamer**, czyli dokładnie to podwojenie, przed którym ostrzega D2 pkt 4 |
| (c) Po wygranej biuro ręcznie zmienia OFI 50 → 80 i dzierżawę na 40, potem wprowadza zmiany ze zlecenia. | 80 / 40 | **OFI 50, dzierżawa null**: ręczna zmiana po cichu cofnięta |
| (d) `PUT /orders/:id {objectId: <inny obiekt>}` (biuro, 200), potem wprowadzenie. | 409 | 200. Obcy obiekt dostaje okres „kamery: 3” i ZDW 999 → **150** |

- Poprawka:
  1. Zapisać `objectId` w `ServiceChanges`. W `apply-to-object` liczyć `objectServiceState(obiekt teraz)` i porównać z `changes.before`. Przy rozjeździe (albo innym `objectId`) zwrócić 409 „Kartoteka zmieniła się od wygranej — przelicz różnicę”.
  2. Lepiej: przeliczać `ops` w chwili wprowadzenia z `after` względem stanu bieżącego. Przyrost kamer = `after.cameraCount − teraz` (≤ 0 → nic). `add` tylko dla usług, których nie ma. Kwoty: ruszać tylko linie, które w `before → after` faktycznie się zmieniły, a nie przepisywać wszystkich pięciu pól.
  3. `PUT /orders` ze zmianą `objectId` przy `serviceChanges && !appliedAt` → 409 albo czyszczenie `serviceChanges` z komunikatem.
- Testy: przypadki (a)–(d) dopisać do `test-pipeline-faza2-readiness` §6.

### W2-2. Wyścig dwóch wygranych odnowienia: obie przechodzą. ODTWORZONE
- Gdzie: `leads.ts`, `POST /win`. `leadRow` czyta szansę przed `await body(c)`. Kontrola `lead.wonChanges` i `lead.stage` nie jest powtarzana w transakcji, a `UPDATE leads` nie ma warunku.
- Przy dwóch identycznych żądaniach drugie dostało przypadkiem 400 NO_CHANGES, bo obiekt był już zmieniony.
- Przy różnych ciałach (cel 12 i cel 16 kamer, np. dwa urządzenia albo poprawka i ponowny klik):
  - oba żądania dały **201**,
  - okresy `kamery: 8, 4, 4` dają 16 kamer,
  - powstały 2 wpisy w historii obiektu,
  - `won_changes` zostało nadpisane drugim.

  Tryb zlecenia jest odporny, bo `order_id` jest sprawdzany w transakcji.
- Poprawka: w transakcji `UPDATE leads SET … WHERE id = ? AND won_changes IS NULL AND order_id IS NULL`, a gdy `changes() === 0`, rzucić 409. Można też ponownie odczytać szansę w `tx` przed `applyServiceChangesToObject`.

### W2-3. Odnowienie nie przedłuża okresów usług, które mają `end_date`. Obiekt „odnowiony” do 2028 traci usługę po starym końcu umowy. ODTWORZONE
- Przykład: obiekt z okresem `kamery 4` do 2026-12-31 i `expected_end_date` 2026-12-31. Po wygranej odnowienia na 24 miesiące od 2027-01-01:
  - `expected_end_date` = 2028-12-31,
  - okres dalej kończy się **2026-12-31**.
- Od 2027-01-01 flagi `has_*`, liczba kamer, waga CMA i przekroje analityki uznają usługę za zakończoną.
- Gdzie: `applyServiceChangesToObject` (`lead-readiness.ts:762-816`). Robi tylko INSERT nowych okresów i UPDATE kwot. Istniejących okresów nie dotyka.
- Skala dziś: na kopii produkcji 1 okres (1 obiekt) z przyszłym `end_date`. Każde ręczne „koniec usługi” i każdy import z datą końca dołoży kolejne.
- Poprawka: przy `mode=renewal` (i przy zmianie `expectedEndDate` w `after`) aktywnym okresom, których `end_date` przypada przed nowym końcem, ustawić `end_date = NULL` (albo nowy koniec). Zmianę zapisać w `oldValue`/`newValue` historii.

### W2-4. Grupa interwencyjna nie trafia na własną linię abonamentu. Przekrój analityki „gi” zostaje pusty. ODTWORZONE + Z KODU
- Decyzja właściciela: „GI liczona niezależnie — osobna linia”. Kolumna `monthly_gi` istnieje, ale żadna droga sprzedaży jej nie wypełnia. Wyjątki: „sama GI” w `splitAbonament` (`abonament-split.ts:135`) i ręczna edycja obiektu.
- Dowody:
  - Zlecenie biura z GI, KD i WW za 100 zł daje `monthly_zdw = 100`, `monthly_gi = null`.
  - Przy rozbudowie dodającej GI razem z kamerami `computeServiceChanges` (`lead-readiness.ts:721-731`) wkłada CAŁY przyrost do ZDW. Pierwszeństwo `zdw` w `changedLines`.
  - W `POST /win` kwota idzie jedną liczbą `monthlyAmount` z oferty, bez podziału na kategorie sekcji `gi` i `ofi`.
- Poprawka:
  1. W `win-prefill` i `win`: `monthlyGi` i `monthlyOfi` liczone z pozycji miesięcznych w sekcjach oferty kategorii `gi` i `ofi`, reszta do ZDW. Przekazywać to do `createOrderInTransactionSync` i do `computeServiceChanges` jako kwoty linii, a nie jedną sumę.
  2. W arkuszu wygranej (front) osobne pole „Abonament GI” przy usłudze `gi`.
  3. `computeServiceChanges`: przyrost dzielić per linia, a nie przez pierwszeństwo.

## DROBNE

- **D-1. `PATCH /leads/:id/object` omija walidację pinezki.** ODTWORZONE: zapisało w kartotece `latitude = 999`, `longitude = -999`.
  - `mapsUrl` przechodzi przez gołe `optText` (`leads.ts:3040`), bez `parseMapsUrlInput`, którego używa `objects.ts:794`. Do kartoteki obiektu trafia każdy tekst. React 19 blokuje `javascript:` w `href`, ale tekst zostaje w danych dla innych kanałów (CSV, mail, technik).
  - To samo dotyczy `mapsUrl` szansy (`leads.ts:1138`, stan sprzed Fazy 2).
  - Poprawka: `parseMapsUrlInput` oraz lat ∈ [-90, 90], lng ∈ [-180, 180].
- **D-2. D7 poszerzone przez Fazę 2.** ODTWORZONE. Po wskazaniu klienta B NIP-em konto A:
  - widzi jego kontakty (`GET /contacts?contractorId=` → 2),
  - `contact-from-contractor` kopiuje do kontaktu A osobę, telefon i e-mail z kartoteki klienta B (to jest dokładnie to, czego Faza 1 [zm. 1] miała nie ujawniać),
  - `PATCH /leads/:id/object` uzupełnia puste pola obiektu B.

  Do jednej decyzji razem z K2-1 (pkt 3). Najprościej: oba automaty tylko dla „mojego” klienta lub obiektu, inaczej 403.
- **D-3. Technik bez `handlowy/*` przesuwa etap cudzej szansy i dopina do niej ofertę innego klienta.** ODTWORZONE:
  - `POST /offers {leadId: <szansa A>}` (T) daje 201, a szansa A przechodzi na „oferta” (`autoAdvanceToOffer`),
  - `PUT /offers/<oferta T, klient T> {leadId: <szansa B>}` daje 200, a oferta pojawia się w win-prefill B.

  Poprawka: przy zmianie `leadId` wymagać zgodności klienta oferty (`contractorId`/`clientNip`) z klientem szansy. Auto-przesunięcie robić tylko przy koncie z `handlowy/leady: edit` albo widzącym szansę.
- **D-4. Dowolnie wczesna data zmiany.** `serviceStartDate` przy odnowieniu i wprowadzeniu do kartoteki może być dowolnie stara, więc okresy zaczynają się wstecz i zmieniają historię startów w analityce. Z KODU. Poprawka: dolna granica (np. nie wcześniej niż 30 dni przed dniem wygranej) albo ostrzeżenie w arkuszu.
- **D-5. Brak „Obiekt z kartoteki” przy odnowieniu ma `stage: "wizja"`, a odnowienie nie ma etapu wizji.** `lead-readiness.ts:354`, `stageOrder:91`. `blocked.wizja` jest liczony także dla odnowienia. Poprawka: przy odnowieniu przypisać brak do „kontakt” (albo „oferta”).
- **D-6. Niespójność z planem v2.** Plan mówi: nazwa nowego obiektu domyślnie „klient — miasto”. Kod (hint) używa tytułu szansy. Do ujednolicenia w dokumentacji albo w kodzie.
- **D-7. „Wprowadź do kartoteki” nie podbija `orders.updated_at`.** Formularz zlecenia otwarty przed kliknięciem nie dostanie 409 przy zapisie. Pola są rozłączne, więc szkody nie ma, ale karta pokaże stary stan.
- **D-8. Ścieżka flagowa `PUT /objects` z nowymi flagami nie tworzy okresów.** ODTWORZONE: `{hasGi:true, hasKd:true}` daje flagi `true` przy okresach tylko `sswin`. Najbliższy sync przeliczy flagi z okresów i je wyzeruje. To stara ścieżka (D5 z poprzednich prac) rozszerzona na nowe usługi. Poprawka: w ścieżce flagowej `upsertServiceRowsFromFlags`, a po nim `syncObjectServiceFlags`.
- **D-9. `GET /objects` nie zwraca `sumGi`/`totalMonthlyGi`.** Zgłosił to F2a. Suma ogółem zawiera GI, rozbicie nie (`objects.ts:497-500`).
- **D-10. `GET /contractors/pick/objects` daje 200.** Prefiks `/contractors/pick/` w `API_TAB_MAP` łączy się z trasą `/:id/objects` przy `id = "pick"`. Dziś to pusta lista (`parseInt` → NaN), ale lepiej przy okazji uszczelnić: `/:id{[0-9]+}` w `contractors.ts`.
- **D8, D9 z rundy 1** — nadal otwarte (tabela wyżej).

## Sprawdzone, bez zastrzeżeń

**Uprawnienia: A na danych B.** Każda trasa `/:id` daje 404: GET, PUT, PATCH stage, order-prefill, offer-defaults, win-prefill, win, contact-from-contractor, PATCH object, DELETE, restore, convert. To samo dla `0…`, `.0` i `+` w ścieżce.
- `by-object` i `by-contractor` dla obiektu i klienta B zwracają puste listy.
- `object-options?contractorId=<B>` bez NIP-u albo ze złym NIP-em daje 404.
- `PATCH /leads/owners` daje 403.

**Kontrola kont.** Każde z tych żądań daje 403:
- konto V (Leady: view): `win`, `PATCH object`, `contact-from-contractor`, `POST /offers`,
- konto PUL (sam pulpit): zapis w `/leads`, odczyt `/offers`,
- konto NO (bez kluczy handlowych): `by-object`,
- handlowiec: `apply-to-object`, a do tego test R2 sprawdza `orders` bez `objects`.

**IDOR w body.** `contractorId` jako `"1058"`, `"1058.0"`, `"0x422"`, `"+1058"`, `" 1058"`, `"1058e0"`, `[1058]` i `"1058,0"` dają 400 „wskaż po NIP-ie”. Parser liczb jest luźny, ale kontrola i zapis używają TEJ SAMEJ sparsowanej wartości, więc obejścia nie ma.
- Te same warianty odrzucają: `objectId` przy prospekcie, `siteContactId` kontaktu B, `leadId` szansy B w `POST`/`PUT /offers` i w `POST /contacts`, `contractorId`/`objectId` B w `PUT /offers`, `leadId: null`/`""` w trybie szansy.
- `offerId` oferty B w `win` daje 400 „nie należy do tej szansy”.

**Koszty.** Odpowiedzi dla A z samymi kluczami `handlowy/*` nie zawierają pól kosztów, cen zakupu ani marży:
- `GET /offers/<A>` (jest tylko `marginHorizonMonths`, czyli ustawienie, nie kwota),
- `/offers/catalog/items`,
- `/services`.

**Bramki.** Weryfikacja ODTWORZONA:
- `PUT {stage:"wizja", objectKind:null}` daje 400: bramka liczy stan PO zapisie.
- Zmiana `kind` zwykłym zapisem nie blokuje.
- Odnowienie bez obiektu daje `WIN_MISSING objectId`.
- Wygrana na przegranej daje 400.
- Skok „nowy → wygrany” przez arkusz z kompletem daje 201, zgodnie z kontraktem.
- `POST` na przegranego z powodem daje 201.

Pozostałe reguły (cofanie, wznowienie, `REOPEN_BLOCKED`, NO_CHANGES, zmniejszenie kamer → 400) pokrywa zielony `test-pipeline-faza2-readiness`.

**Migracje 0123/0124.**
- Są wyłącznie addytywne. Kolumny z defaultami albo NULL, FK `ON DELETE SET NULL`.
- `when` rośnie monotonicznie (0122 = …29000, 0123 = …30000, 0124 = …31000) i jest najwyższy w dzienniku.
- Migrator przechodzi na kopii produkcji. Ponowne uruchomienie przy każdym teście niczego nie robi.
- Po migracji 0 szans zawiera „ochrona”. Backfill deduplikuje (`GROUP BY` z `min(key)`).
- Schemat Drizzle zgadza się z SQL: `orders.kind/service_changes/applied_at/applied_by`, `leads.kind` NOT NULL default, `site_contact_id` FK, `won_changes`, `objects.has_*` NOT NULL default false, `monthly_gi`, `object_kind`.

**Regresje.** Zielone na kopii (jeden przebieg):
- `test-pipeline-faza2-readiness`, `-faza2-services`, `-faza1`, `-faza0-orders`,
- `test-leads`, `test-lead-order`, `test-offers`,
- `test-sales-calendar`, `test-sales-calendar-perms`, `test-perms-audit`,
- `test-analytics`, `test-order-mail`, `test-object-services`, `test-intervention-groups`.

Zlecenie biura z nowymi flagami GI, KD i WW daje 201: okresy `wideoweryfikacja, kd, gi`, flagi zapalone, `intervention_group = true` z okresu `gi`. Formularz publiczny bez zmian: whitelist, a `leadId` i `salespersonId` wycięte w dwóch miejscach.

## Kolejność napraw
1. **K2-1** przed wdrożeniem: bramka „mój obiekt” w trybie renewal, a `changes` tylko dla `objects: edit` lub scope.all. Do tego decyzja właściciela o podpinaniu klienta innego opiekuna po NIP-ie.
2. **W2-1 i W2-2**: kontrola migawki przy wprowadzaniu do kartoteki (409 albo przeliczenie) oraz warunkowy UPDATE w odnowieniu. Każda poprawka z testem w `test-pipeline-faza2-readiness`.
3. **W2-3, W2-4**: przedłużanie okresów przy odnowieniu, kwoty GI i OFI z kategorii oferty.
4. Drobne D-1 (walidacja pinezki), D-2 (razem z decyzją K2-1), D-3, D8 i D9 z rundy 1. Reszta jako porządki.
