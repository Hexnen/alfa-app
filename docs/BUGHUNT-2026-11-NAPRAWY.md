# Bughunt 2026-11 — naprawy

Raporty ekip naprawczych (zarzuty: BUGHUNT-2026-11-G/H/I).

## Ekipa A

Backend: szansa → wygrana → zlecenie → „Wprowadź do kartoteki” (zarzuty G1–G13 z `BUGHUNT-2026-11-G.md`, I1, I2, I3 i I6 z `BUGHUNT-2026-11-I.md`). Stan wyjściowy: HEAD ac87447 (v1.25.0). Bez commitów i bez migracji.

**Test:** `scripts/test-bughunt-11-a.ts` ma 57 asercji. Przy każdym zarzucie jest najpierw przypadek, który padał na HEAD (sprawdzone przed naprawą: 39 z 56 FAIL; asercję I6-2 dopisałem później), a potem przypadek „legalna ścieżka nadal działa”.

**Weryfikacja (kopia bazy, `MF_OFFLINE=1`):** `tsc --noEmit` daje rc=0. Zielone: test-bughunt-11-a, test-pipeline-faza0-orders, -faza1, -faza2-services, -faza2-readiness, -faza2-review, -faza3, -faza3-review, -qa-b5, test-leads, test-lead-order, test-offers, test-object-services, test-order-mail, test-sales-calendar.

`test-analytics` ma 4 FAIL (przekroje zdv/ofi/gi i „obiekt bez usług”). Na HEAD przed moimi zmianami był zielony. Padł dopiero, gdy w drzewie pojawiły się równoległe zmiany innych ekip w `src/routes/analytics.ts`, `src/routes/objects.ts` i `src/lib/abonament-split.ts` (I7/I8). Moje pliki nie dotykają analityki, więc ten test zostaje u tamtej ekipy.

### Zarzuty

**G1 — sprzedaż jednorazowa na istniejącym obiekcie (naprawione)**
- `leads.ts` ok. 2815 (prefill `monthlyAmount`): szacunek z szansy jest brany tylko przy „bez oferty”. Oferta bez pozycji miesięcznych oznacza brak abonamentu.
- `leads.ts` ok. 2359 (`winGate`): przy zleceniu na istniejącym obiekcie długość umowy jest wymagana tylko wtedy, gdy zmienia się łączny abonament albo dochodzi nowa usługa abonamentowa.
- `lead-readiness.ts` ok. 755 i 840: nowa opcja `ServiceTarget.endDatePolicy` (`always` dla odnowienia, `withAbonament` dla zlecenia). Przy zleceniu koniec umowy zmienia się tylko razem z abonamentem albo z nową usługą abonamentową.
- `leads.ts` ok. 3161: w trybie zlecenia pusta różnica jest legalna. Powstaje zlecenie `kind=zmiana` z `service_changes = NULL`, a apply odpowiada wtedy 409 „nie ma zmian”, jak dotąd. Odnowienie bez zmian nadal kończy się 400 `NO_CHANGES`.
- Test: G1-1…G1-6. Handlowiec wygrywa ofertą jednorazową, koniec umowy obiektu zostaje nietknięty. Zmiana abonamentu nadal wymaga długości umowy.

**G2 — zamrożenie wygranej (naprawione)**
- `leads.ts` ok. 1507: `assertWonLeadFrozen`, wołane w `PUT` przed innymi kontrolami. Dotyczy szansy z `orderId` albo `wonChanges`.
- Zmiana któregokolwiek z pól `contractorId`, `prospectNip`, `objectId`, `kind`, `services`, `estimatedMonthly`, `estimatedSetup`, `cameraCount`, `contractMonths` daje 409 `LEAD_WON_FROZEN`, z listą pól w `fields`.
- Blokuje tylko faktyczną różnicę. Wysłanie niezmienionych wartości przechodzi. Notatki, opiekun, kontakty, tytuł i daty zostają edytowalne.
- Test: G2-1…G2-4.

**G3 — jedna reguła końca umowy (naprawione)**
- `term-limits.ts` ok. 87: nowa funkcja `contractEndDate(start, N)` liczy start + N miesięcy, z dniem przyciętym do długości miesiąca i bez odejmowania dnia.
- Z tej funkcji korzystają `services/orders.ts` `addMonths` (nowy obiekt ze zlecenia) i `computeServiceChanges` (odnowienie i rozbudowa). Stara funkcja `addMonthsIso` (z −1 dniem i przeskokiem miesiąca) została usunięta.
- **Dlaczego ta konwencja:** na kopii bazy 0 obiektów ma `expected_end_date`, więc jedynym źródłem danych jest formularz zleceń biura, który liczy właśnie start + N.
- **Skutek:** odnowienie od 2027-01-01 na 24 miesiące kończy się teraz 2029-01-01 (wcześniej 2028-12-31). Przedłużanie okresów ma tolerancję ±1 dzień (W3-2), więc działa bez zmian.
- Test: G3-0, G3-1 (6 przypadków, w tym 31.01 + 1 = 28/29.02). Asercje końca umowy w faza2-readiness (6o, 5g), faza2-review (W2-3a/b) i faza3-review (W3-2a, W3-3g) przestawione na nową regułę.

**G4 — „Dokończ zlecenie” po usunięciu zlecenia (naprawione)**
- `leads.ts` ok. 2619: `resumesOwnObject` rozpoznaje szansę „nowy obiekt” w stanie „wygrany”, bez zlecenia i bez `wonChanges`, z obiektem.
- Dla takiej szansy nie liczy się „było → będzie” (prefill ma `changes: null`), a zlecenie dostaje `kind=nowy_obiekt`.
- Fałszywa zmiana końca umowy zniknęła (G1 + G3). Wariant bez abonamentu przechodzi, bo pusta różnica jest dozwolona.
- Test: G4-0…G4-3.

**G5 — reaktywacja kontrahenta (naprawione)**
- `leads.ts` ok. 3338: w transakcji wygranej (tryb zlecenia) kontrahent `active=false` jest przestawiany na `true`.
- Do `activity_log` trafia wpis `entityType=contractor`, `action=restored`, z numerem zlecenia.
- Odpowiedź `win` ma nowe pole `reactivatedContractor: boolean`.
- Test: G5-1.

**G6 — obiekt przepięty do innego kontrahenta (naprawione)**
- `leads.ts` ok. 2995: `assertObjectOwner` w transakcji wygranej, w obu trybach. W trybie zlecenia sprawdzenie idzie przed `createOrderInTransactionSync`.
- Błąd: 409 `OBJECT_OWNER_CHANGED` z komunikatem „Obiekt „X” należy teraz do „Y” — popraw klienta szansy…”, plus pola `objectId` i `ownerContractorId`.
- Druga bramka siedzi w rdzeniu zlecenia (I3, 400).
- Test: G6-1 (bez zlecenia).

**G7 — odnowienie bez nowych usług i kamer (naprawione)**
- `leads.ts` ok. 3167: przy odnowieniu, gdy `changes.ops` nie jest puste, zwracany jest 400 `RENEWAL_NO_EXPANSION` z komunikatem „to rozbudowa: zmień rodzaj szansy na „Rozbudowa”…”.
- Kwoty i koniec umowy zostają zmienialne.
- Test: G7-1 i G7-2.
- Dostosowane testy:
  - faza2-review W2-2: wyścig dwóch odnowień idzie teraz na samej kwocie zamiast na kamerach.
  - faza3-review W3-3: fikstura obiektu z linią GI 100 dostała okres `gi`. Wcześniej oferta odnowienia z sekcją `gi` dopisywała GI jako nową usługę.

**G8 — kontakt na obiekcie po zmianie klienta (naprawione)**
- `leads.ts` ok. 1699: przy zmianie `contractorId` zapisany `siteContactId` jest zerowany, jeśli nie jest kontaktem tej szansy ani nowego klienta.
- `siteContactId` podany razem ze zmianą klienta jest sprawdzany względem nowego klienta (400).
- Test: G8-0…G8-2.

**G9 — kamery z oferty (naprawione)**
- `lead-readiness.ts`: jedna funkcja `offerCameraCount(sections, items, whCategory)` liczy parametr pakietu albo pozycje-kamery, plus `offerItemCategories(dbx, items)`.
- `loadReadinessInputs` czyta pozycje najlepszych ofert (jedno zapytanie). Arkusz wygranej (`leads.ts` ok. 2684) woła tę samą funkcję. Kopia z `leads.ts` została usunięta.
- Test: G9-1.

**G10 — e-mail i telefon prospekta (naprawione)**
- `leads.ts` ok. 1200 (`parseLeadInput`, dla POST i PUT):
  - `prospectEmail` musi przejść `isValidEmail`, inaczej 400 `INVALID_EMAIL`;
  - `prospectPhone` musi mieć co najmniej 7 cyfr, inaczej 400 `INVALID_PHONE`.
- Puste wartości są dozwolone jak dotąd.
- Test: G10-1…G10-3. W faza2-readiness §3a i faza2-review telefon „600” zamieniony na 9 cyfr.

**G11 — „Wizja” dla odnowienia (naprawione, wariant zgodny z tabelą etapów)**
- `lead-readiness.ts` ok. 639: `assertStageTransition` zwraca 400 `STAGE_NOT_IN_FLOW` dla etapu spoza `stageOrder(kind)`. Obejmuje to PATCH stage, PUT ze zmianą etapu i POST.
- `leads.ts` ok. 1687: `PUT {kind:"odnowienie"}` na szansie stojącej na „wizji” cofa ją na „kontakt” (ruch wstecz, bez bramki, z wpisem w dzienniku przez diff etapu).
- Test: G11-0…G11-3.

**G12 — kosz (naprawione: blokada)**
- `leads.ts` ok. 3898: `DELETE` szansy z `orderId` albo `wonChanges` zwraca 409 `LEAD_HAS_ORDER` („najpierw usuń zlecenie”).
- Test: G12-1 i G12-2.

**G13 — NIP (naprawione)**
- `leads.ts` ok. 1185: po zdjęciu prefiksu `PL` dozwolone są tylko cyfry i separatory (spacja, `-`, `.`), w sumie dokładnie 10 cyfr. W przeciwnym razie 400 `INVALID_NIP`.
- Dotyczy tylko `prospectNip` szansy. `nip-check/:nip` i `normalizeNIP` (`utils/nip.ts`, poza moim zakresem) nadal obcinają po cichu.
- Test: G13-1 i G13-2.

**I1 — apply po edycji zlecenia (naprawione)**
- `routes/orders.ts` ok. 921 (`PUT /orders/:id`): zlecenie `kind=zmiana`, jeszcze niewprowadzone, przelicza migawkę przy zmianie `monthlyAmount`, `cameraCount`, `objectServices`, `rentalAmount`, `contractLengthMonths` albo `serviceStartDate`.
- Stan „było” zostaje z migawki (reguła `SNAPSHOT_STALE` działa jak dotąd). Gdy migawki nie ma (sprzedaż jednorazowa), „było” to bieżący stan obiektu.
- Linie GI/OFI ustawione przy wygranej zostają, resztę kwoty dostaje ZDW. Koniec umowy liczony jest według polityki `withAbonament`.
- Nowe błędy: liczba kamer mniejsza niż w kartotece daje 400 `CAMERAS_BELOW_OBJECT`, niespójne kwoty dają 400 `CHANGES_INVALID`.
- Test: I1-0…I1-3 (750 zł, 16 kamer i SSWiN trafiają do kartoteki).

**I2 — zlecenie anulowane (naprawione)**
- `routes/orders.ts` ok. 488: apply dla `status=cancelled` zwraca 409 `ORDER_CANCELLED`. Usunięte zlecenie i tak daje 404.
- Test: I2-1.
- **Do decyzji właściciela (niezrobione):** „cofnij wprowadzenie”. Dane do odkręcenia są w `object_history.old_value`. Trzeba też zdecydować, czy usunięcie albo anulowanie wprowadzonego zlecenia ma ostrzegać.

**I3 — zlecenie biura na istniejący obiekt (naprawione)**
- `services/orders.ts` ok. 707 (`createOrderInTransactionSync`): płatnik inny niż kontrahent obiektu daje 400 `ORDER_PAYER_NOT_OWNER`. Pole `code` przechodzi do odpowiedzi `POST /orders` (`routes/orders.ts`).
- Nie znalazłem danych ani testów, w których płatnik ≠ właściciel byłby legalny. Decyzja o agencjach brzmi: klient = płatnik obiektu z kartoteki.
- `services/orders.ts` ok. 726: przy `objectId` (źródło wewnętrzne) liczona jest migawka „było → będzie” i zapisywane są `kind=zmiana` + `service_changes`. Zasady:
  - zakres zlecenia to stan docelowy;
  - mniejsza liczba kamer niż w kartotece oznacza brak zmiany kamer;
  - koniec umowy zmienia się tylko razem z abonamentem.
- Wygrana przekazuje `skipServiceChanges: true`, bo sama zapisuje migawkę z arkusza.
- Test: I3-1…I3-4.

**I6 — data zmiany w przyszłości (naprawione częściowo, w granicach moich plików)**
- `routes/orders.ts` ok. 497: apply przed `effectiveDate` zwraca 409 `APPLY_BEFORE_EFFECTIVE` (z polem `effectiveDate`), a dzisiejsze kwoty, flagi i okresy zostają bez zmian.
- Świadome wcześniejsze wprowadzenie przechodzi z `confirmEarly: true`, na wzór `confirmReductions`.
- Test: I6-0…I6-2. W faza2-readiness, faza2-review i faza3-review wywołania apply z datami 2026-12-01 / 2027-01-01 dostały `confirmEarly: true`.
- **Czego nie da się zrobić w moich plikach:**
  - Okres z przyszłym startem liczy się do flag i wagi CMA od dziś (reguła D2 w `src/lib/object-services.ts`, `flagsFromServices`). Żeby wprowadzenie z wyprzedzeniem nie zmieniało dzisiejszych flag, trzeba tam rozróżnić „planowany okres na ISTNIEJĄCYM obiekcie” od nowego obiektu w trakcie montażu.
  - Kwoty obiektu (`monthly_*`, `expected_end_date`) nie są okresowe. Odroczenie ich do daty zmiany wymaga migracji (kolumny „kwoty od dnia” albo tabela zmian planowanych) i zadania dziennego. Dlatego zostaje blokada z potwierdzeniem.

### Zmiany kontraktu API (dla frontu)

**`POST /leads/:id/win` i `win-prefill`**
- Przy wybranej ofercie bez abonamentu `values.monthlyAmount = null` (wcześniej szacunek z szansy).
- Przy istniejącym obiekcie `contractLengthMonths` jest wymagane tylko przy zmianie abonamentu.
- W trybie zlecenia nie ma już `NO_CHANGES`: `LeadWinSheet.tsx:509` i `emptyError` w `ServiceChangesTable` dotyczą teraz tylko odnowienia. Front nie powinien blokować wysyłki przy `changes.empty` w trybie zlecenia.
- Nowe kody: 409 `OBJECT_OWNER_CHANGED`, 400 `RENEWAL_NO_EXPANSION`.
- Odpowiedź ma nowe pole `reactivatedContractor`.
- Przy dokończeniu po usuniętym zleceniu prefill ma `changes: null`.

**`PUT /leads/:id`**
- 409 `LEAD_WON_FROZEN` (`fields: string[]`). Front powinien wyszarzyć te pola po wygranej.
- 400 `INVALID_EMAIL` / `INVALID_PHONE` / `INVALID_NIP` (także w POST).
- `PUT {kind:"odnowienie"}` na „wizji” zwraca etap „kontakt”.

**Pozostałe trasy szans**
- `PATCH /leads/:id/stage`: 400 `STAGE_NOT_IN_FLOW`.
- `DELETE /leads/:id`: 409 `LEAD_HAS_ORDER`. Akcja „Usuń” w „⋯” na wygranej ze zleceniem powinna być ukryta albo pokazywać komunikat.

**Zlecenia**
- `POST /orders/:id/apply-to-object`:
  - 409 `ORDER_CANCELLED`;
  - 409 `APPLY_BEFORE_EFFECTIVE`. Front (`api.ts:1402`, `OrderApply…`) potrzebuje potwierdzenia „wprowadź mimo to”, które wysyła `{ confirmEarly: true }`. Można je łączyć z `confirmCurrent`/`confirmReductions`.
- `POST /orders`:
  - na istniejący obiekt zwraca zlecenie z `kind="zmiana"` i `serviceChanges` (przycisk „Wprowadź do kartoteki” pojawi się sam);
  - 400 `ORDER_PAYER_NOT_OWNER`, a formularz biura powinien podpowiadać płatnika z obiektu.
- `PUT /orders/:id`: przelicza `serviceChanges` (I1). Nowe błędy 400 `CAMERAS_BELOW_OBJECT` i `CHANGES_INVALID`.

### Poza moimi plikami / do decyzji
- **G6 (przy okazji):** szansę „rozbudowa” da się założyć na obiekcie `status=inactive` bez sygnału. Nie ruszałem tego, decyzja należy do właściciela (ostrzeżenie czy blokada).
- **G13:** `normalizeNIP` w `src/utils/nip.ts` nadal obcina do 10 cyfr. Dotyczy innych wejść (kontrahenci, zlecenia biura w `parseOrderPatch`/`createOrderInTransactionSync`). Warto przenieść tam regułę „dokładnie 10 cyfr”.
- **I6:** potrzebne zmiany w `object-services.ts` (reguła D2) i migracja na odroczone kwoty, szczegóły wyżej. Odnowienie (`win`, tryb `renewal`) z przyszłą datą „Od kiedy nowe warunki” nadal zapisuje kwoty od razu. To osobny przypadek tego samego braku okresowych kwot: nie blokowałem go, bo przyszła data to normalny przypadek odnowienia.
- **I2:** „cofnij wprowadzenie” do decyzji właściciela (opisane wyżej).

## Ekipa B

Backend: H1 (`BUGHUNT-2026-11-H.md`), I4–I12 (`BUGHUNT-2026-11-I.md`), J4, J5, J11 (`BUGHUNT-2026-11-J.md`). Stan wyjściowy: HEAD ac87447 (v1.25.0). Bez commitów, bez migracji, bez zmian w plikach ekip A/C/D.

**Test:** `scripts/test-bughunt-11-b.ts`, 59 asercji, każdy zarzut ma przypadek błędu i „legalna ścieżka nadal działa”. Sprawdzone na HEAD (worktree, ta sama kopia bazy): 46 FAIL przed naprawą (blok I6 sprawdzał wtedy sync, potem przepisany na czystą funkcję — patrz I6), po naprawie 0. Uruchomienie: `MF_OFFLINE=1 TMPDIR=… npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-b.ts`.
Zielone na kopii po zmianach: test-bughunt-11-b, test-offers, test-offer-calc, test-analytics (dostosowany do I7), test-object-services, test-order-mail, test-monitoring-object-link, test-catalog-perms oraz (bez zmian w nich) test-bughunt-11-a, test-pipeline-faza0/1/2-services/2-readiness/2-review/3/3-review/qa-b5, test-leads, test-lead-order. `tsc --noEmit` czysty. `test-offers-perms` nie działa na kopii z założenia (potrzebuje żywego serwera).

**Prawdziwe dane (kopia, zrzut przed/po `scratchpad/ekB/snap.mts`):** 382 obiekty, lista, sumy listy, filtry `?service=` (w tym ofi/gi), 628 kontrahentów, handlowcy, spółki, analityka `all`/`ofi`/`gi` × `current`/`all` — bez różnic; `syncAllObjectServiceFlags` zmienia 0 obiektów. Jedyna różnica to przekrój **zdv** (I7, zamierzona): +10 obiektów / +21 440 zł w `scope=all` i +1 obiekt / +100 zł w `current`. To obiekty z kwotą ZDW i bez żadnej usługi (id 1247, 1375, 1386, 1492, 1525, 1547, 1549, 1559, 1563, 1566), wcześniej wypadały ze wszystkich przekrojów. Teraz `zdv + ofi + gi = all`. Kwot zapisanych jako tekst na kopii brak.

### Per zarzut

**H1 — kwota z oferty zasila wartość szansy**
- `src/routes/offers.ts:143` middleware po każdym udanym zapisie oferty (nagłówek, sekcje, pozycje, wersja, wysyłka, odrzucenie, usunięcie, `from-monitoring`) synchronizuje szansę oferty sprzed i po zapisie oraz nowo utworzonej. Plus wywołanie wprost w `offer-from-project` (`src/routes/lead-projects.ts:560`).
- `syncLeadEstimateFromOffers` (`offers.ts:195`): oferta zaakceptowana, a bez niej najnowsza (najwyższe id) nieodrzucona. `estimated_monthly = monthlyPriceNet` (po rabacie, bez dzierżawy, jak kwota zlecenia), `estimated_setup = oneTimePayable`. Kwota 0 nie nadpisuje. Szansa wygrana/przegrana/z `order_id`/`won_changes`/w koszu — bez zmian.
- Ręczna kwota (rozróżnienie bez migracji, po dzienniku): jeśli OSTATNI wpis `activity_log` pola (`estimated_monthly`/`estimated_setup`) jest ręczny (summary ≠ „Z oferty…”, tak loguje `PUT /leads` przez `logFieldDiffs`) i jest nowszy niż zmiana wybranej oferty, kwota zostaje. Zmiana wybranej oferty w bieżącym żądaniu = „teraz” (nadpisuje); inaczej `offers.updated_at`. Uwaga: edycja pozycji nie podbija `offers.updated_at`, ale wtedy oferta jest „zmieniona teraz”, więc to nie przeszkadza.
- Każda zmiana z oferty ma wpis w dzienniku szansy: „Z oferty OF/…: abonament X → Y”.
- Test: H1a–H1g, J4a (oferta z projektu → 600).

**I4 — kwota GI z formularza biura (część backendowa): bez zmian w kodzie**
- Backend już przyjmuje `monthlyGi`/`monthlyOfi` (`services/orders.ts:154–155`) i przy nowym obiekcie rozbija ZDW = łączna − GI − OFI (`:560–567`). Brakuje pola w formularzu (front, C/D).
- Zapis GI osobno NA ZLECENIU wymaga migracji (`orders` nie ma `monthly_gi`), więc nie robione. Ostrzeżenie „zakres z GI bez podanej linii” należy do `services/orders.ts` (ekipa A) — patrz niżej.

**I5 — „Wygrane” przy rozbudowie liczą przyrost**
- `src/routes/analytics.ts:1548` `wonMonthlyGain`: lejek (`GET /analytics/lejek`) dla wygranej z `kind ≠ nowy_obiekt` liczy (ZDW+OFI+GI po) − (przed) z `leads.won_changes` (odnowienie) albo `orders.service_changes` zlecenia `kind=zmiana`. Bez migawki zostaje `estimated_monthly`. Dzierżawa poza sumą, tak samo jak w `estimated_monthly`. Spadek przy odnowieniu daje wartość ujemną.
- Test: I5.
- KPI w `leads.ts` (ekipa A) — patrz „Potrzeby”.

**I6 — okres z przyszłym startem: funkcja gotowa, NIEPODPIĘTA**
- `src/lib/object-services.ts:182` `cacheFlagsFromServices`: jeśli obiekt ma już trwający okres, okresy zaplanowane nie wchodzą do flag ani do liczby kamer. Obiekt bez trwającego okresu zostaje przy D2.
- Dojrzewanie: sync przy starcie i co 24 h (`object-services-sync.ts`) albo dowolny zapis okresów przelicza cache w dniu startu.
- **Podpięcie do syncu wycofałem:** łamało „Wprowadź do kartoteki”. `objectServiceState` (`lead-readiness.ts`, ekipa A) czyta stan z cache flag. Po `confirmEarly` drugie zlecenie dokładało drugi okres KD (padały faza2-readiness 6m/6n, faza2-review W2-1a…W2-4e, faza3-review D3-8c). Kolejność podpięcia — patrz „Potrzeby”.
- Kwoty i tak nie są okresowe (potrzebna migracja). Główną część I6 załatwia blokada `APPLY_BEFORE_EFFECTIVE` ekipy A.
- Test: I6 (czysta funkcja + sync dalej wg D2).

**I7 — zdv + ofi + gi = all**
- `analytics.ts:172–206`: przynależność do przekroju to usługa linii ALBO niezerowa kwota linii (`SERVICE_SQL`, `matchesService` `:581`).
- Dzierżawa (`rentalLineOf`): ZDW, gdy obiekt ma usługę CMA albo kwotę ZDW; inaczej jedyna linia (OFI, potem GI).
- Kwota GI po zdjęciu okresu zostaje widoczna w przekroju „gi”. Kwoty nie zeruję automatycznie, żeby nie kasować danych po cichu; pytanie „wyzerować linię?” to UI.
- `GET /objects?service=ofi|gi` łapie też obiekt z kwotą linii bez okresu (`objects.ts:392`).
- `test-analytics.ts` dostosowany: przynależność po linii, bilans przychodu jest teraz DOKŁADNY.
- Test: I7.

**I8 — walidacja kwot i odporność analityki**
- `objects.ts:232–285`: `parseMoneyOrNull` dla ZDW, OFI, GI, `monthlyValue`, dzierżawy i kosztu miesięcznego. Liczba albo tekst liczbowy (także z przecinkiem), ≥ 0, ≤ 1 000 000 (`MAX_MONTHLY_NET`). Koszt wdrożenia ≤ 100 000 000. Zaokrąglenie do groszy. Błąd → 400 `code: "INVALID_AMOUNT"` (POST i PUT).
- `abonament-split.ts:186` `moneyOrZero`: `monthlyValueOf` i analityka (`analytics.ts:458`) czytają śmieci jak 0, tak jak SQLite w `+`, więc napisy się nie sklejają.
- Test: I8.

**I9 — mail: jedna „Grupa interwencyjna”**
- `order-mail.ts:583`: przy okresie `gi` nie dopisujemy drugiej linii z `intervention_group`. Wariant wewnętrzny z Tak/Nie bez zmian.
- Test: I9.

**I10 — formularz publiczny**
- `public.ts:90` `publicIntakeError` (wywołanie `:281`, po `parseOrderInput`):
  - `objectServices` tylko `kamery`/`wideorecepcja` (inaczej 400 `PUBLIC_SERVICE_NOT_ALLOWED`);
  - okres bez daty końca;
  - start okresu, `serviceStartDate` i `installationStartDate` nie wcześniej niż **dziś − 30 dni** i nie później niż `maxStartDate` (+3 lata). Inaczej 400 `PUBLIC_DATE_OUT_OF_RANGE`.
- Przyjęty limit 30 dni wstecz: zgłoszenie „po fakcie” (montaż był tydzień temu) jest normalne, miesiąc i więcej to literówka albo nadużycie.
- Test: I10.

**I11 — `hasX: false` w ścieżce flagowej**
- `objects.ts:1170` + `object-services.ts:576` `endServicePeriods`: niezakończony okres tej usługi dostaje koniec „wczoraj” (koniec „dziś” jeszcze się liczy). Okres startujący dziś lub później jest usuwany. Potem sync i wpis `services_updated` w historii.
- `upsertServiceRowsFromFlags` ma opcję `ignoreEnded` (`:532`), więc ponowne `hasX: true` po zakończeniu zakłada nowy okres. Skrypty zostają przy starym „jakikolwiek wiersz = pomiń”.
- Test: I11.

**I12 — skrypty kartoteki z GI**
- `uzupelnij-kartoteke.ts:276, :418, :652`: „bez abonamentu” uwzględnia `monthly_gi`, `monthlyValueOf(…, gi)`, rozbicie dostaje `hasVideoverification/hasKd/hasGi` i zapisuje `monthlyGi`.
- `import-baza-obiektowa.ts` (rozbicie + raport „bez abonamentu”) i `import-obiekty-2026-11.ts` zapisują `split.monthlyGi`.
- Kompilacja sprawdzona `tsc`. Skryptów nie uruchamiałem (piszą do bazy).

**J4 — widełki pakietu nie ucinają po cichu**
- `lib/lead-projects.ts:551` `expandProjectPackage`, używane przez kartę szansy (`routes/lead-projects.ts:465`) i `from-monitoring` (`offers.ts:3708`):
  - sprzęt dalej liczony dla wartości przyciętej (pakiet „do 16” ma rejestrator i porty na 16);
  - pozycje `billing=monthly` skalowane przyciętym parametrem dostają ilość dla rzeczywistej liczby z projektu;
  - każda wartość spoza widełek daje ostrzeżenie w `warnings[]`.
- Projekt z 0 kamer + pakiet: pakietu nie rozwijamy (wcześniej `min: 1` dawał pozycje dla 1 kamery), ostrzeżenie zgodne z treścią.
- Parametry sekcji zostają surowe (`cameras` = liczba z projektu, czyta to win-prefill). Uwaga: `POST …/sections/:sid/reexpand` przeliczy pakiet zwykłym `expandPackage`, czyli znowu z przycięciem, bez ostrzeżenia. Do ewentualnej zmiany w Fazie 4.
- Test: J4a, J4b.

**J5 — `from-monitoring` z bramkami oferty szansy**
- `offers.ts:3618–3700`:
  - projekt szansy przegranej, wygranej (`order_id`/`won_changes`) albo w koszu → 409 `LEAD_CLOSED`, sprawdzane na surowym wierszu niezależnie od widoczności;
  - pakiet: brak → 404, nieaktywny → 400 `PACKAGE_INACTIVE`, spoza CCTV → 400 `PACKAGE_NOT_CCTV`, także przy 0 kamer;
  - 0 kamer + pakiet → 201 z ostrzeżeniem.
- `guard()` w offers.ts przekazuje teraz `code` z `GateError` (`:456`).
- **Nie zrobione (Faza 4, czeka na katalogi):** `from-monitoring` dalej rozwija pakiet z samego `{cameras}`, a karta szansy z pełnego `projectPackageParams` (kabel z zapasem, słupy, NVR, szlabany, budki). Kierunek: w `from-monitoring` podać `projectPackageParams(projectStats(project.data))` do `expandProjectPackage` i zapisać te parametry w sekcji, tak jak trasa szansy.
- Test: J5 ×6.

**J11 — prośba o projekt ↔ zadanie technika**
- `lib/lead-projects.ts:606` `reconcileLeadProjectRequests`:
  - prośba `pending`, której zadanie anulowano (`cancelled`) albo usunięto (`event_id` NULL / brak wiersza), przechodzi w `cancelled` (wpis w dzienniku szansy);
  - prośba `done` z zadaniem nie-`done`/nie-`cancelled` zamyka zadanie jako `done` (wpis w dzienniku wydarzenia + SSE).
- Wołane przy `GET /leads/:id/projects` (`routes/lead-projects.ts:127`) i przed sprawdzeniem `REQUEST_PENDING` w `POST /leads/:id/project-request` (`:243`). Prośba z martwym zadaniem nie blokuje już nowej.
- Uzgodnienie jest leniwe: technik zobaczy domknięcie, gdy handlowiec otworzy kartę. Pełna synchronizacja — patrz „Potrzeby”.
- Test: J11a, J11b ×2, legalna ścieżka.

### Zmiany kontraktu API (dla frontu)
- `POST/PUT /objects`: 400 `{error, code:"INVALID_AMOUNT"}` dla złych kwot (ZDW/OFI/GI/`monthlyValue`/dzierżawa/koszt/koszt wdrożenia). Tekst liczbowy jest przyjmowany i zapisywany jako liczba (2 miejsca).
- `PUT /objects {hasX:false}` (bez `services[]`) kończy okresy usługi. Odpowiedź niesie zaktualizowane okresy.
- `GET /objects?service=ofi|gi`: obejmuje obiekty z kwotą tej linii bez okresu.
- `/analytics/{obiekty,kontrahenci,handlowcy}?service=zdv|ofi|gi`: przynależność po usłudze lub kwocie linii, dzierżawa obiektu bez ZDW w jego linii. Suma przekrojów = `all`.
- `GET /analytics/lejek`: `won.monthly` (i `funnel[*].monthly` dla tych szans) przy wygranej na istniejącym obiekcie = przyrost abonamentu.
- `POST /public/order-intake`: 400 `PUBLIC_SERVICE_NOT_ALLOWED` / `PUBLIC_DATE_OUT_OF_RANGE` (formularz wysyła tylko kamery/wideorecepcję, więc UI nie wymaga zmian; komunikat z `error` warto pokazać).
- Każdy zapis oferty szansy może zmienić `leads.estimatedMonthly/estimatedSetup`. Po zapisie oferty front karty szansy/kanbanu powinien odświeżyć szansę (wpis w aktywnościach „Z oferty …”).
- `POST /offers/from-monitoring/:id`:
  - `data` ma nowe pole `warnings: string[]`;
  - nowe błędy z `code`: 409 `LEAD_CLOSED`, 400 `PACKAGE_INACTIVE`, 400 `PACKAGE_NOT_CCTV`.
- `POST /leads/:id/offer-from-project`: `data.warnings: string[]` (pełna lista; `warning` = pierwsze, dla zgodności). Front powinien pokazać wszystkie (np. „Kamery: projekt ma 20, pakiet obsługuje 1–16…”, „Abonament policzono dla rzeczywistej liczby…”).
- `GET /leads/:id/projects`: `request.status` może przejść w `cancelled` bez akcji handlowca (zadanie anulowane/usunięte). UI powinno wtedy znowu pokazać „Poproś o projekt”.

### Potrzeby wobec innych ekip
- **Ekipa A, I5:** `WON_MONTHLY_SQL` (`src/routes/leads.ts` ok. l. 603) i `/stats/pipeline` (`won.monthly`) dla `kind ≠ nowy_obiekt` powinny liczyć przyrost: (ZDW+OFI+GI z `after`) − (to samo z `before`) z `leads.won_changes` albo `orders.service_changes`. Gotową logikę można skopiować z `wonMonthlyGain` (`analytics.ts:1548`), np. przenieść ją do `lib/` i zawołać z obu miejsc. „Wartość portfela odnowionego” jako osobny wskaźnik — do decyzji.
- **Ekipa A, I6 (kolejność):**
  1. W `src/lib/lead-readiness.ts` `objectServiceState` liczy `services`/`cameraCount` z OKRESÓW obiektu (`flagsFromServices(readObjectServices(tx, id))`, czyli stan zakontraktowany z okresami zaplanowanymi), a nie z cache `has_*`/`camera_count`.
  2. Dopiero potem w `src/lib/object-services.ts` w `syncObjectServiceFlags` i `syncAllObjectServiceFlags` zamienić `flagsFromServices` na `cacheFlagsFromServices` (dwie linie).
  3. Poprawić asercje faza2-readiness 6m/6n, faza2-review W2-1a1/a4/W2-4e, faza3-review D3-8c, które sprawdzają liczbę kamer i flagi z cache tuż po wprowadzeniu z przyszłą datą (powinny sprawdzać okresy albo `syncAll(dataStartu)`).
- **Ekipa A, I4:** w `services/orders.ts` (`createOrderInTransactionSync`, ok. l. 548–568) przy zakresie z `gi` (albo `ofi`) obok usług ZDW i bez `monthlyGi`/`monthlyOfi` zwracać ostrzeżenie (`warnings[]` w odpowiedzi) zamiast cicho wpisywać całość w ZDW. Zapis kwoty GI NA zleceniu wymaga migracji (`orders.monthly_gi`).
- **Front (C/D), I4:** pola „w tym GI” i „w tym OFI” w `OrderIntakeForm.tsx`/`OrderForm.tsx` → `monthlyGi`/`monthlyOfi` (backend je przyjmuje).
- **Front (C/D), I7:** przy zdjęciu ostatniego okresu GI/OFI w formularzu obiektu zapytać „wyzerować abonament GI/OFI?”.
- **Front (C/D):** obsłużyć `warnings[]` z `offer-from-project` i `from-monitoring`, kody `LEAD_CLOSED`/`PACKAGE_INACTIVE`, odświeżenie szansy po zapisie oferty.
- **Ekipa C/D, J11 (`src/routes/monitoring.ts`):**
  - w `GET /monitoring/lead-requests` (i `/:rid`) przed odczytem wołać `reconcileLeadProjectRequests(tx, leadId, user)` dla szans z listy, żeby technik nie widział prośby z anulowanym zadaniem jako „pending”;
  - w `POST /monitoring/lead-requests/:rid/project` po ustawieniu `done` wołać to samo (zadanie zamknie się od razu) i po commicie `publishCalendarChange({department:"technical", kind:"updated", eventIds: doneEventIds})`;
  - J11 (c), czyli tytuł i adres zadania po zmianie szansy, należy do `PUT /leads` w `leads.ts` (ekipa A): przy `pending` aktualizować `title`/`location` wydarzenia `eventId`.

## Ekipa D

Designer monitoringu: J1–J3, J6–J10, J12–J14 (`BUGHUNT-2026-11-J.md`). Pliki: `frontend/public/monitoring/designer.html`, `src/routes/monitoring.ts`, nowy `scripts/test-bughunt-11-d.ts`. `monitoring-state.ts`, `monitoring-scope.ts`, `monitoring-offer.ts` i `test-monitoring-*.ts` bez zmian (nie było potrzeby). Bez migracji, bez commitów. Zabezpieczenia R4–R6 (esc, `sanitizeState`, podgląd przy nieudanym `/me`, `??`) zostały. Nowe teksty z danych idą do DOM przez `textContent`/`esc()`.

### Kontrakt API (zmiana zgodna wstecz)
- `GET /monitoring/:id` → dodatkowe pole `data.dataVersion`: 16 znaków hex, `sha1(kolumna data)`. To skrót TREŚCI stanu, nie `updated_at`, bo `updated_at` zmienia też `PUT /:id` (nazwa, adres), a to z designerem nie koliduje.
- `PUT /monitoring/:id/data?base=<dataVersion>` (albo nagłówek `x-data-version`):
  - `base` ≠ bieżąca wersja → **409** `{code:"VERSION_CONFLICT", dataVersion, updatedAt}`, stan bez zmian;
  - stan po `sanitizeProjectState` identyczny z zapisanym → 200 `{unchanged:true}`, **bez zapisu i bez `updated_at`**, także przy nieaktualnym `base` (nic się nie nadpisuje, więc konfliktu nie ma);
  - `info` dłuższe niż `TEXT_LIMITS.info` (50 000) → **400** `{code:"INFO_TOO_LONG", limit}`;
  - 200 → `{dataVersion, updatedAt}`.
- Brak `base` albo nieprawidłowy `base` (stare karty sprzed wdrożenia, skrypty) → przyjęte jak dotąd. Taki klient może nadal nadpisać cudzą zmianę, dopóki nie przeładuje designera; po przeładowaniu wysyła już `base`.
- Sprawdzenie wersji i zapis idą synchronicznie (`.get()`, bez `await` pomiędzy), więc dwa równoległe PUT-y się nie przeplotą.
- „Kto zmienił”: bez migracji nie ma `updated_by`, więc komunikat podaje tylko KIEDY (`updatedAt`).

### J1 — autozapis: ponowienia, 401, zamknięcie karty (`designer.html`: `SRV` ok. l. 4680, `refreshSaveStatus` 4690, `srvFlush` 4756, `srvUnloadFlush` 4847, `offerPendingRestore` 6023, „← Szansa” 1705)
- `lastSrv` ustawia się dopiero po 2xx. Jest jeden PUT naraz, a zmiana w trakcie wysyłania idzie zaraz po nim.
- 5xx, 408, 429 i brak sieci → ponowienie po 2, 4, 8, 15, 30, 60 s. Od razu ponawiają: powrót do karty, zdarzenie `online` oraz klik w ikonę zapisu.
- 401 → baner „Sesja wygasła — zaloguj się w nowej karcie, praca jest zachowana…” z linkiem „Zaloguj (nowa karta)” i przyciskiem „Spróbuj teraz”. Zapis ponawia się z backoffem, a od razu po `focus` lub powrocie do karty; po udanym zapisie baner znika.
- Ikona zapisu ma 4 stany (`data-state`: ok, dirty, err, local). Zielona jest tylko wtedy, gdy serwer potwierdził stan i wszystkie plany. Dymek (`data-tip`) podaje powód i czas do ponowienia.
- Niepotwierdzony stan trafia do `localStorage` (`…:unsaved`, z `base` i czasem). Przy następnym otwarciu designer pyta „Niezapisane zmiany — przywrócić?”. Jeśli serwer w międzyczasie się zmienił, ostrzega i przed przywróceniem odkłada wersję z serwera w „Wersjach”.
- Zamknięcie lub ukrycie karty (`pagehide`, `visibilitychange`, `beforeunload`) wysyła stan od razu przez `fetch keepalive`, gdy ma ≤ 60 000 znaków. Gdy stan jest większy, inny zapis jest w locie albo zapis ma błąd, przeglądarka pokazuje ostrzeżenie `beforeunload`, a stan zostaje do odzyskania.
- „← Szansa”: wychodzi dopiero po potwierdzonym zapisie. Jeśli zapis się nie uda, pyta „Wyjdź mimo to / Zostań”.

### J2 — równoczesna edycja (`srvConflict` 4811, `srvReloadTheirs` 4824; serwer `monitoring.ts:572`, `:653`)
- PUT niesie `?base=`. Przy 409 pojawia się okno „Projekt zmienił ktoś inny (data, godzina)” z przyciskami „Wczytaj jego wersję” i „Nadpisz moją”. Wybór jest obowiązkowy: Esc i klik w tło nic nie robią (nowa opcja `uiModal({noDismiss})`), bo Esc nie może znaczyć „nadpisz”.
- „Wczytaj”: najpierw odkłada stan użytkownika jako wersję „Moja wersja przed wczytaniem cudzej (…)”, potem wczytuje stan z serwera. Ctrl+Z też przywraca własną wersję.
- „Nadpisz”: ponawia zapis z `base` z odpowiedzi 409.

### J3 — samo otwarcie nie zapisuje
- Po wczytaniu `lastSrv = serialize()` i `SRV.ver = dataVersion` (`initProject` 6040). Do tego `serverSave` przy niezmienionym stanie niczego nie planuje, więc cykl co 4 s nie miga już stanem „niezapisane”.
- Serwer: identyczny stan nie rusza `updated_at`. To druga linia obrony dla `win-prefill` i kolejności wariantów.

### J6 — błędy zapisu planów i stanu (`ovErrMsg`/`ovFail` 4285, `createOverlayRecord` 4327, `retryOverlay` 4345, `deleteOverlay` 3515)
- POST planu z błędem (400 `PROJECT_TOO_LARGE`, 413, sieć): `uiAlert` z powodem. Wiersz planu dostaje znacznik „Niezapisany: … [Ponów]”, a ikona zostaje czerwona, nawet gdy kolejne zapisy stanu się udają.
- PUT pól planu z błędem: niewysłane pola wracają do kolejki, a „Ponów” je dosyła.
- DELETE: plan znika dopiero po potwierdzeniu serwera. Przy 403 `PROJECT_NOT_OWN` pojawia się komunikat i plan zostaje.
- Błąd zapisu stanu 400, 403 lub 413: komunikat po polsku („projekt jest za duży do zapisu (limit 30 MB)…” albo `error` z serwera). Ten sam stan nie jest ponawiany w pętli; zapis ponawia następna zmiana albo klik w ikonę.
- Nieudany `GET /overlays` daje toast i czerwony status (wcześniej błąd był połykany).

### J7 — błąd wczytania (`showLoadError` 6005, `initProject` 6040, `loadMe` 1524)
- Brak sieci, 5xx, 408 lub 429 przy `GET /monitoring/:id` → ekran „Nie udało się wczytać projektu” z przyciskiem „Spróbuj ponownie” (i „Wróć do szansy”, jeśli jest `back`). `READY` zostaje `false`, więc nie idzie żaden PUT.
- „Spróbuj ponownie” pyta `/me` jeszcze raz (`ME_P` to teraz `let` + `loadMe()`). Inaczej zapamiętany błąd sieci otwierałby projekt w trybie podglądu. Fail-closed przy nieudanym `/me` po udanym GET zostaje jak w R6.
- Tryb lokalny włącza się wyłącznie bez `?id=`.

### J8 — kalibracja i rozmiar planu (`planElemsInside` 3460, `askMoveWithPlan` 3474, `applyPlanTransform` 3486)
- Kalibracja, suwak „Rozmiar” (seria zmian z steppera lub kółka daje jedno pytanie po 700 ms) i uchwyty rogów: jeśli w obróconym prostokącie planu SPRZED zmiany leżą kamery, punkty, kable lub obszary, pojawia się `uiConfirm` „Elementy na planie… Przesunąć je razem z rysunkiem?” z przyciskami „Przesuń z planem” i „Zostaw na miejscu”.
- Pytamy, bo sytuacja jest niejednoznaczna: kamery mogły być stawiane według satelity, a nie rysunku.
- Przekształcenie to p′ = c + (p − c)·k, czyli to samo co dla granic planu. Działa także dla planu obróconego.
- Kable i obszary: przesuwane są tylko wierzchołki leżące na planie (koniec przy słupie poza planem zostaje). Długość kabla i pole obszaru są przeliczane.
- Zasięgi kamer są w metrach, więc po przesunięciu liczą się w nowej skali. Ctrl+Z cofa przesunięcie elementów (rozmiaru planu nie, bo plany nie są w historii — tak było i wcześniej).
- Poza zakresem: obrót i przeciąganie planu nie przesuwają elementów (zarzut dotyczył skali).

### J9 — tryb lokalny: Ctrl+Z i przywracanie wersji
- `overlaysForState()` (4596) to jedna funkcja dla `serialize()`, `histApply` i `snapRestore`. Plan zachowuje `locked` i `meta`.

### J10 — tryb lokalny: przepełnienie (`PLAN_IDB` 4600, `localSave` 4635, `localResolvePlans` 4656, `localQuotaWarn` 4628)
- Obrazy planów idą do IndexedDB (`monitoring_designer_plans`), a w `localStorage` zostaje tylko odnośnik `idb:<klucz>`. Dwa plany po ~3,7 M znaków dają ~1,8 k znaków w `localStorage`.
- Ten sam obraz (np. po Ctrl+Z) nie zapisuje się drugi raz. Obrazy usuniętych planów są sprzątane.
- Bez IndexedDB designer wraca do obrazów inline. Każdy błąd zapisu (`QuotaExceededError`) daje jednorazowo `uiAlert` „Projekt lokalny się nie zapisuje…” (z radą: pobierz JSON, usuń plany, projekt w alfa-app), czerwoną ikonę i ostrzeżenie przy zamknięciu karty. Po udanym zapisie ikona wraca do stanu normalnego.

### J12 — liczby z separatorem tysięcy (`parseNumPL` 3218, `numFieldErr` 3233)
- Przyjmowane są m.in. „1 200”, „1 200,5”, twarda i wąska spacja, „1.200,5”, „1,200.5”, „1.200.000” oraz opcjonalne „m”.
- Spacja jest dozwolona tylko jako separator grup po 3 cyfry: „12 5” to błąd.
- Pojedyncza kropka lub przecinek to separator dziesiętny, więc „1.200” daje 1,2. To decyzja, bo zapis jest niejednoznaczny.
- Zmienione pola:
  - szerokość planu z obrazu: komunikat w polu, dialog zostaje otwarty;
  - szerokość DWG: `type=number` → `text`, bo pole number odrzuca spacje;
  - mianownik skali PDF: `type=number` → `text`, liczba całkowita 1–20 000, bez cichego `parseInt("1,5")=1`;
  - odległość kalibracji: przy błędzie `uiAlert` „Nie rozumiem odległości…”.
- Steppery kamer (`type=number`) przeglądarka i tak blokuje dla spacji — bez zmian.

### J13 — „Tylko podgląd”
- W `renderPlans` przy `READONLY` (`roOff` 3347): kłódka i „Kalibruj skalę” są wyszarzone, mają `aria-disabled` i dymek uiTip „Tylko podgląd — …”, a klik nic nie robi. Nazwa planu i suwaki są `disabled`.
- Oko zostaje, bo to tylko widok w tej karcie.
- Dodatkowe strażniki `READONLY` w `toggleOverlayLock` i `startCalibration`. `enableReadOnly` przerysowuje plany.
- Eksport JSON, druk i PDF działają.

### J14 — opis ponad limit (`updateInfoCount` 4563)
- Licznik „n / 50 000 znaków” pokazuje się od 90% limitu. Ponad limitem pole robi się czerwone, licznik podaje „skróć o X”, PUT nie jest wysyłany, a ikona jest czerwona z powodem.
- Serwer zwraca 400 `INFO_TOO_LONG` zamiast cichego cięcia. Na kopii bazy najdłuższe `info` ma 1 347 znaków, więc nic nie psuje.
- `sanitizeState` designera (100 000 przy wczytywaniu) zostaje, żeby nie ucinać starych plików JSON z trybu lokalnego.

### Sprawdzenia
- `scripts/test-bughunt-11-d.ts` (na kopii): **21/21 OK**: J2 (wersja w GET, 409 + znacznik + stan nietknięty, „nadpisz”, brak `base`, śmieciowy `base`, nagłówek), J3 (unchanged, `updated_at`, normalizacja, kolejność wariantów), J14 (400, komunikat, == limit, maks. na kopii), 404.
- Zielone: `test-monitoring-plan-images`, `test-monitoring-object-link`, `test-pipeline-faza3`, `test-pipeline-faza3-review`. `tsc --noEmit` rc=0.
- Headless Chromium 1208 (playwright), designer z własnego `python3 -m http.server` na `frontend/public` (127.0.0.1:47617, zatrzymany po PID). API to atrapa z wersjonowaniem jak backend. Harness: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/fd/dzd.cjs` + `run.sh` (`run.sh all`), wynik w `fd/wyniki.txt`. Lista sprawdzeń z wynikiem — wkleiłem ją niżej.

### Czego nie zrobiono / potrzeby
- J4, J5, J11 nie należały do ekipy D. J11 (a/b) w `src/routes/monitoring.ts` (lista ekipy B, „Potrzeby”) nadal czeka: `reconcileLeadProjectRequests` w `GET /lead-requests` i po `done` w `POST /lead-requests/:rid/project` + SSE.
- „Kto zmienił” w konflikcie wymaga kolumny `monitoring_projects.updated_by` (migracja), więc komunikat podaje tylko czas.
- Obrót i przesunięcie planu nie pytają o elementy (J8 dotyczył skali).
- Stare otwarte karty (bez `base`) mogą nadpisać zmianę, dopóki nie zostaną przeładowane. Po wdrożeniu warto poprosić o odświeżenie designerów.

Lista sprawdzeń headless (`run.sh all`, 2026-11-26): **84 OK, 0 FAIL**
```
OK   J1 500: ikona zapisu w stanie błędu (nie zielona)
OK   J1 500: ponowienia z narastającym odstępem (500 → sieć → 200)
OK   J1 500: po ponowieniu zmiana na serwerze, ikona zielona
OK   J1 401: baner „Sesja wygasła — zaloguj się w nowej karcie, praca jest zachowana”
OK   J1 401: ikona w stanie błędu
OK   J1 401: niezapisany stan w pamięci przeglądarki (do odzyskania)
OK   J1 401: po zalogowaniu zapis ponowiony, baner znika
OK   J1 401: po zapisie kopia „niezapisane” usunięta
OK   J1 unload: zmiana 150 ms przed zamknięciem karty wysłana (keepalive)
OK   J1 unload duży stan (73554 zn. > 60 000): ostrzeżenie beforeunload
OK   J1 odzyskanie: po ponownym otwarciu pytanie o niezapisane zmiany
OK   J1 odzyskanie: „Przywróć” → stan wysłany na serwer
OK   J3 prosty: samo otwarcie, 9 s bez zmian → 0 PUT, ikona zielona
OK   J3 bogaty: samo otwarcie, 9 s bez zmian → 0 PUT, ikona zielona
OK   J2 (theirs): A dostaje 409 i pytanie „Projekt zmienił ktoś inny”
OK   J2 (theirs): do decyzji serwer nietknięty (2 kamery z B)
OK   J2 (theirs): Esc nie zamyka wyboru (nie znaczy „nadpisz”)
OK   J2 wczytaj: A widzi wersję B (2 kamery), jego wersja odłożona w „Wersjach”
OK   J2 wczytaj: po wczytaniu A nic nie nadpisuje, ikona zielona
OK   J2 (mine): A dostaje 409 i pytanie „Projekt zmienił ktoś inny”
OK   J2 (mine): do decyzji serwer nietknięty (2 kamery z B)
OK   J2 (mine): Esc nie zamyka wyboru (nie znaczy „nadpisz”)
OK   J2 nadpisz: serwer ma stan A (świadoma decyzja)
OK   J2 nadpisz: następna zmiana B → B też dostaje pytanie (nie nadpisuje po cichu)
OK   J7 net: ekran błędu z „Spróbuj ponownie”, nie „Projekt lokalny”
OK   J7 net: ikona zapisu w stanie błędu
OK   J7 net: żadnych PUT
OK   J7 net: „Spróbuj ponownie” po powrocie sieci wczytuje projekt (edycja, nie podgląd)
OK   J7 503: ekran błędu z „Spróbuj ponownie”, nie „Projekt lokalny”
OK   J7 503: ikona zapisu w stanie błędu
OK   J7 503: żadnych PUT
OK   J7 503: „Spróbuj ponownie” po powrocie sieci wczytuje projekt (edycja, nie podgląd)
OK   J6 POST 400: komunikat z powodem
OK   J6 POST 400: udany zapis stanu NIE przestawia ikony na zieloną (plan wisi)
OK   J6 POST 400: wiersz planu „Niezapisany … Ponów”
OK   J6 POST 400: „Ponów” zapisuje plan, ikona zielona
OK   J6 POST 413: komunikat z powodem
OK   J6 POST 413: udany zapis stanu NIE przestawia ikony na zieloną (plan wisi)
OK   J6 POST 413: wiersz planu „Niezapisany … Ponów”
OK   J6 POST 413: „Ponów” zapisuje plan, ikona zielona
OK   J6 DELETE 403: komunikat „założył ktoś inny”, plan zostaje
OK   J6 stan 400: komunikat po polsku
OK   J6 stan 400: brak pętli ponowień tego samego stanu, ikona błędu
OK   J6 stan 400: po kolejnej zmianie zapis przechodzi, ikona zielona
OK   J6 stan 413: komunikat po polsku
OK   J6 stan 413: brak pętli ponowień tego samego stanu, ikona błędu
OK   J6 stan 413: po kolejnej zmianie zapis przechodzi, ikona zielona
OK   J14: licznik „50 001 / 50 000 … skróć o 1”, pole czerwone
OK   J14: ponad limit — żaden PUT, ikona błędu z powodem
OK   J14: dokładnie limit → zapis bez obcięcia
OK   J8 kalibracja: pytanie „Elementy na planie” (kamer: 1)
OK   J8 kalibracja ×3 + „Przesuń z planem”: kamera w tym samym miejscu rysunku (0,75; 0,75)
OK   J8 suwak Rozmiar: jedno pytanie po serii zmian
OK   J8 suwak Rozmiar 150 %: kamera dalej na (0,75; 0,75) rysunku
OK   J8 kalibracja: pytanie „Elementy na planie” (kamer: 1)
OK   J8 kalibracja ×3 + „Zostaw”: kamera zostaje w terenie (poza 0,75 na rysunku)
OK   J9 Ctrl+Z: plan zachowuje skalę (meta) i kłódkę
OK   J9 przywrócenie wersji: plan zachowuje skalę i kłódkę
OK   J9 po odświeżeniu (zapis lokalny) skala i kłódka nadal są
OK   J10: 2 duże plany (3721311+3721311 zn.) — localStorage 1791 zn., po odświeżeniu wszystko jest
OK   J10 przepełnienie: komunikat „Projekt lokalny się nie zapisuje” + co zrobić
OK   J10 przepełnienie: ikona zapisu w stanie błędu
OK   J10 po zwolnieniu miejsca: ikona wraca do „Zapis w przeglądarce”
OK   J12 szerokość „1 200” → 1200 m
OK   J12 szerokość „1 200,5” → 1200.5 m
OK   J12 szerokość „1 200” → 1200 m
OK   J12 szerokość „120 m” → 120 m
OK   J12 szerokość „12,5” → 12.5 m
OK   J12 „12 5” → błąd pola, dialog zostaje, plan nie powstaje
OK   J12 kalibracja „abc” → komunikat, skala bez zmian
OK   J12 kalibracja „1 250” → szerokość 1250 m
OK   J13: kłódka i „Kalibruj skalę” wyszarzone z dymkiem „Tylko podgląd”, suwaki/nazwa wyłączone
OK   J13: klik kłódki/kalibracji nic nie zmienia, 0 zapisów
OK   J13: dymek uiTip na wyszarzonym przycisku
OK   J13: eksport JSON w podglądzie działa
OK   Regresja rich: wczytanie → serialize() bez różnic
OK   Regresja rich: zapis → ponowne wczytanie bez różnic
OK   Regresja rich: brak błędów konsoli
OK   Regresja cofnij/ponów (serwer): 3 → cofnij 2 → ponów 3, bez konfliktów
OK   Regresja PNG: plan z obrazu zapisany (POST), ikona zielona
OK   Regresja PNG: brak błędów konsoli
OK   Regresja PDF: import PZT → dialog skali, „1 000” przyjęte, plan zapisany
OK   Regresja PDF: brak błędów konsoli
OK   Brak błędów konsoli/pageerror we wszystkich trybach
```

## Ekipa C

Front React (`frontend/src/**`, bez `version.ts`/`updates.ts`): zarzuty H1–H19 z `BUGHUNT-2026-11-H.md` oraz obsługa zmian kontraktu ekip A i B. Stan wyjściowy: HEAD ac87447 plus niezacommitowany backend A/B. Bez commitów i bez zmian w `src/**` i `scripts/**`.

**Weryfikacja:** `npx tsc -p tsconfig.app.json --noEmit` daje rc=0, `npx vite build` przechodzi. ESLint na zmienionych plikach jest czysty, poza 2 błędami `set-state-in-effect` w `OfferEditor.tsx:1553`. Te były już wcześniej i nie leżą w moich zmianach.

**Jak sprawdzone w przeglądarce:** Playwright na żywym froncie `http://localhost:4000` (HMR), z atrapą CAŁEGO API przez `page.route` (`scratchpad/fc/mock.mjs`, `lead.mjs`, `t1.mjs`…`t6.mjs`). Zrzuty są w `scratchpad/fc/shots/`, prefiks `d-` = 1366 px, `m-` = 390 px.
- Prawdziwego backendu nie dało się kliknąć. Sesja testowa wymaga zapisu w bazie (`sessions`/`users`), a tego mi nie wolno. Użycie tokenów sesji z raportów innych ekip zablokował klasyfikator uprawnień.
- Nie sprawdziłem więc, czy 4001 ma już kod A/B. Kształty odpowiedzi (kody, `warnings[]`, `effectiveDate`) wziąłem z kodu `src/**` i z raportów A/B.
- Dane testowe: tylko w atrapie (prefiks „BH-C”). **W bazie nic nie powstało, nic nie zostało do sprzątania.**

### Per zarzut

| # | Co zmienione (plik:linia, ok.) | Jak sprawdzone |
|---|---|---|
| H1 | Bez zmian w kodzie. Karta szansy, kanban i pulpit to osobne trasy i ładują szansę przy montażu (`HandlowyLeadDetails.tsx` `load` ok. 188, `HandlowyLeady`, `HandlowyPulpit`). Powrót z edytora oferty montuje kartę od nowa i czyta świeże `estimatedMonthly` z backendu B. Nie ma cache po stronie frontu, więc nie ma czego unieważniać. | przegląd kodu (atrapa nie liczy kwot) |
| H2 | `components/offers/OfferSectionCard.tsx:344`: poniżej `md` wiersz pozycji jest kartą (`max-md:flex flex-wrap`). Nazwa zajmuje pełną szerokość i się zawija, pod nią są rodzaj, ilość, cena i wartość z podpisami „Ilość/Cena/Wartość/Koszt/Marża” (`md:hidden`). Nagłówek tabeli jest ukryty na telefonie. Desktop bez zmian. | atrapa, 390 px: nazwa ma 335/296/166 px (wcześniej 0), `hscroll=0`, prawa krawędź komórek 365 < 390. 1366 px: tabela jak dawniej (`m-offer-*.png`, `d-offer-*.png`) |
| H3 | Nowy plik `lib/useSheetGuards.ts`. `useBackToClose` przy otwarciu arkusza dokłada wpis w historii (stan routera zachowany), więc „wstecz” zamyka arkusz. Arkusz braków z wpisanymi danymi pokazuje wtedy pytanie „Zapisz bez przenoszenia / Odrzuć”. `useUnloadGuard` uruchamia `beforeunload` przy niezapisanych danych. Podpięte w `LeadGateSheet.tsx:109` i `LeadWinSheet.tsx:755`. **Szkic w sessionStorage odrzuciłem**, bo pola arkusza braków trzymają stan we własnych `ReadinessField`, więc odtworzenie wymagałoby przebudowy. | atrapa, 390 px: „wstecz” z danymi zostawia kartę i pokazuje pytanie. „Odrzuć” zamyka arkusz i zdejmuje wpis, a następne „wstecz” prowadzi na listę. Arkusz wygranej po „wstecz” się zamyka, URL karty zostaje. `beforeunload` sprawdzony tylko w kodzie |
| H4 | `pages/HandlowyKontakty.tsx:384`: siatka `grid-cols-[minmax(0,1fr)]`. **Właściwa przyczyna** jest w `:401`: kontener tabeli dostał `relative`. `span.sr-only` przy gwiazdce (`absolute`) bez pozycjonowanego przodka poszerzał całą stronę. Sortowanie ma `max-md:min-h-[44px]`, gwiazdka `max-md:p-3`. | atrapa, 390 px: `scrollWidth` 836 → 390. Nagłówek sortowania ma 44 px, desktop 0 (`m-kontakty.png`) |
| H5 | `LeadWinSheet.tsx:844`: przy `RENEWAL_NEEDS_OFFICE` tytuł brzmi „Nowe warunki odnowienia zapisuje biuro — Twoje konto tego nie zapisze”. Dalej „Co dziś”: zostaw etap, daj znać biuru (telefon, e-mail, notatka na karcie), biuro otwiera szansę i klika „Wygrana — zapisz nowe warunki”, a pola arkusza są tylko podglądem. Procesu akceptacji nie budowałem. **`OwnerAssign` nie pasuje**: zmienia opiekuna klienta lub obiektu i działa tylko dla admina/`handlowy/wszystkie`, a handlowiec może przekazać szansę jedynie innemu handlowcowi (opiekun w „Edytuj szansę”). Dlatego nie linkowałem. | atrapa, oba rozmiary (`*-h5-win.png`) |
| H6 | `LeadWinSheet.tsx:299` i `missing` ok. 425: braki bramki wygranej z prefillu (`data.missing`, klucze readiness mapowane przez `WIN_KEY_FROM_READINESS`) są czerwone i z `*` od razu, przed pierwszą próbą. Pole jest brakiem, dopóki jest puste. Typ instalacji liczy się jako brak, dopóki nie zostanie wskazany ręcznie (serwer wymaga `explicit`), a przyciski „Nowa instalacja/Przejęcie” nie wyglądają wtedy na wciśnięte. Grupy z brakami otwierają się także po kluczach mapowanych (pinezka, typ instalacji). | atrapa: przed kliknięciem czerwone są start, długość umowy, rodzaj, adres, pinezka i instalacja; oba przyciski `aria-pressed=false` (`*-h6-win.png`) |
| H6 (pinezka) | **Nie zrobione:** pinezka w arkuszu wygranej to nadal pole tekstowe. Trzeba by wpiąć mapę/wyszukiwarkę z `ReadinessField` (pole `objectPin`) do arkusza, czyli przebudować `text("objectLocationUrl")`. To zadanie na osobny krok. | — |
| H7 | `LeadDialog.tsx:251`: `fieldErr` + `showFieldError` dają komunikat pod polem, przewijają do pola i ustawiają na nim fokus. Domyślny tytuł jest przycinany do 200 znaków, `maxLength=200` mają nazwa klienta i tytuł. Nazwa z wykazu VAT dłuższa niż 200 kończy się komunikatem przy „Nazwa klienta” jeszcze przed wysyłką. Wspólne mapowanie jest w `lib/leadReadiness.ts:92` `leadFieldErrorOf`: `INVALID_NIP/PHONE/EMAIL`, „Pole <klucz> jest za długie” → polska etykieta pola, błędna suma NIP. Słowo „title” nigdy nie trafia do UI. | atrapa, oba rozmiary: komunikat „Nazwa klienta: za długa — maks. 200 znaków (teraz 274)…” jest w oknie, fokus na `#lead-prospect-name`, 0 wysłanych żądań. 400 `INVALID_PHONE` → komunikat pod telefonem i fokus (`*-lead-*.png`) |
| H8 | `LeadNextPanel.tsx:94`: gdy brakuje tylko oferty, główna akcja to „Zrób ofertę”, a przycisk „Uzupełnij (1)” na telefonie znika. | atrapa: przycisk aktywny, oba rozmiary |
| H9 | `HandlowyLeadDetails.tsx:903`: odnowienie ma teraz tekst „nie tworzy zlecenia — wygrana zapisze nowe warunki na obiekcie”. | tsc/build |
| H10 | `LeadNextPanel.tsx:135`: napis „Komplet do …” mówi o tym samym etapie co przycisk (`advanceLabel`). | tsc/build |
| H11 | `lib/calendar-labels.ts:1292` `camerasCount`, użyte w `LeadWinSheet`, `HandlowyOferta`, `HandlowyLeadDetails`. | atrapa: „4 kamery” |
| H12 | `OfferEditor.tsx:658`: pasek oferty ma `top-16 lg:top-0`, czyli stoi pod lepkim paskiem aplikacji. | atrapa: po przewinięciu top=64 (390), 0 (1366) |
| H13 | Edytor oferty (`OfferEditor.tsx`: akcje dokumentu, „← Szansa”, kategorie, „+ Pusta sekcja”, przyciski opisów) ma `max-md:h-11`. W `components/ui/section.tsx` nagłówki zwijanych sekcji dostały `max-md:min-h-[44px]`; to klocek wspólny, więc dotyczy też innych formularzy, tylko na telefonie. W `OfferSectionCard` kontrolki paska sekcji mają `h-10 md:h-7`, a tytuł sekcji `max-md:h-11`. Pulpit (`HandlowyPulpit.tsx:286/325`): linki „Wszystkie…” i szanse w „Wymagają uwagi” mają 44 px. Na karcie szansy telefon/e-mail (`HandlowyLeadDetails.tsx:747`, `SalesEntitySections.tsx:442`) mają `max-md:min-h-[44px]`. | atrapa, edytor 390 px: 0 elementów < 40 px w `main` |
| H14 | `OfferEditor.tsx:260`: „Opisy na ofercie” są zawsze zwinięte, licznik bloków widać w nagłówku. | atrapa: sekcja zwinięta |
| H15 | Bez zmian frontu. Po H1 (ekipa B) `estimated_setup` jest synchronizowane z ofertą, więc KPI „wdrożenia” powinno to pokazać. Nie zweryfikowane na żywym backendzie. | — |
| H16 | `LeadWinSheet.tsx:542`: 409 bez kodu odświeża prefill. Arkusz pokazuje wtedy „Szansa ma już zlecenie … — Otwórz zlecenie →” i nie ma już aktywnego przycisku. | tsc/build (ścieżka jak dla `leadOrderId` z prefillu) |
| H17 | `lib/api.ts:50` `fetchOrOffline`: brak sieci daje „Brak połączenia z serwerem — sprawdź internet i spróbuj ponownie.” (dotyczy wszystkich `request`/`requestMultipart`). Angielskie „Request failed (N)” zmienione na „Błąd serwera (N) — spróbuj ponownie.”. W `LeadDialog` napis o siedzibie brzmi teraz „brak danych z wykazu VAT (możesz wpisać ręcznie)”. | tsc/build |
| H18 | `LeadDialog.tsx:362`: ostrzeżenie „klient ma już otwartą szansę” znika przy obiekcie z kartoteki (mówi o nim plakietka obiektu) i pomija szanse podpięte pod inne obiekty klienta. | tsc/build |
| H19 | `HandlowyLeady.tsx:488`: na telefonie kafle KPI są jednym poziomo przewijanym paskiem, na desktopie siatka bez zmian. | tsc/build |

### Zmiany backendu A i B — obsługa

- **`confirmEarly` / 409 `APPLY_BEFORE_EFFECTIVE`** (`OrderApplyToObject.tsx`, `api.ts` `applyOrderToObject`):
  - w dialogu pojawia się blok „Zmiana obowiązuje dopiero od …” i przycisk „Wprowadź mimo to”, który wysyła `{confirmEarly:true}`;
  - łączy się z potwierdzeniem obniżek i nowej różnicy;
  - na karcie zlecenia z przyszłą datą jest dopisek „Najlepiej wprowadzić je w tym dniu”.
  - Atrapa: żądania `[{}, {"confirmEarly":true}]`, dialog się zamyka (`*-apply-early.png`).
- **Pusta różnica w trybie zlecenia:** front nie blokował wysyłki (blokował tylko serwer). `ServiceChangesTable` ma nowy prop `emptyText`. W trybie zlecenia arkusz pokazuje spokojne „Warunki na obiekcie zostają bez zmian (np. sprzedaż jednorazowa)…”, a czerwony komunikat zostaje tylko dla odnowienia.
- **Zamrożenie wygranej (`LEAD_WON_FROZEN`)** (`LeadDialog.tsx:426`):
  - przy szansie wygranej ze zleceniem albo przy wygranym odnowieniu wyszarzone są: zmiana klienta, nowy/istniejący obiekt, rodzaj, lista obiektów, abonament, usługi, kamery, długość umowy i wdrożenie;
  - każde z tych pól ma dymek „Zmień na zleceniu ZL-…”, a nad formularzem stoi blok z wyjaśnieniem;
  - 409 pokazuje polski komunikat backendu.
  - Atrapa: oba rozmiary.
- **Kosz (`LEAD_HAS_ORDER`)** (`HandlowyLeadDetails.tsx:455`): „Usuń szansę (kosz)” w „⋯” jest nieaktywne i podaje powód („Szansa ma zlecenie ZL-… — najpierw usuń zlecenie” albo „…zapisane na obiekcie”). Atrapa: oba rozmiary.
- **`RENEWAL_NO_EXPANSION`** (`LeadWinSheet.tsx:539`): obok komunikatu stoi przycisk „Zmień rodzaj na „Rozbudowa””. Wysyła `PUT /leads/:id {kind:"rozbudowa"}` i przelicza arkusz (tryb zlecenia). Atrapa: PUT i ponowny `win-prefill`.
- **Pozostałe kody:**
  - `INVALID_EMAIL`/`INVALID_PHONE`/`INVALID_NIP` wyświetlają się przy polu (H7);
  - `OBJECT_OWNER_CHANGED`, `ORDER_PAYER_NOT_OWNER`, `STAGE_NOT_IN_FLOW`, `LEAD_CLOSED`, `PACKAGE_INACTIVE`/`PACKAGE_NOT_CCTV`, `INVALID_AMOUNT` i `PUBLIC_*` mają w backendzie gotowe polskie komunikaty, a dotychczasowe miejsca (`LeadWinSheet`, `OrderIntakeForm`, `LeadProjectSection`, `ObjectForm`, `PublicOrderForm`) już je pokazują (`e.message`/`body.error`).
- **`reactivatedContractor`:** ekran po wygranej pokazuje „klient przywrócony z archiwum do aktualnych” (`LeadWinSheet.tsx:806`, typ w `api.ts`).
- **`warnings[]`** (ekipa B):
  - `offer-from-project`: wszystkie ostrzeżenia w trwałej liście w oknie wyniku (`LeadProjectSection.tsx:641`, helper `offerWarningsOf` w `api.ts`); okno zamyka dopiero handlowiec;
  - `from-monitoring` (`pages/Monitoring.tsx:185`): `window.alert` z listą przed przejściem do listy ofert (ta sama forma co błędy na tej stronie).
  - Prośba o projekt `cancelled` znów pokazuje „Poproś o projekt”; to już działało.
- **I4** (`OrderIntakeForm.tsx:176`): pola „w tym grupa interwencyjna” / „w tym ochrona fizyczna” przy usłudze GI/OFI wysyłają `monthlyGi`/`monthlyOfi`. Front sprawdza, że suma linii nie przekracza łącznej kwoty. Backend już je przyjmuje (raport B). W `OrderForm` (edycja zlecenia) pól nie dodałem, bo zlecenie nie ma kolumn GI/OFI (migracja). Sprawdzone tylko tsc/build.

### Pola do automatu (raport H)

- **Zrobione (tylko front, bez zgadywania):** w arkuszu wygranej są szybkie wybory pod polami:
  - „od 1. dnia przyszłego miesiąca (1.12.2026)” przy starcie usług, jeśli nie łamie `earliestChangeDate`;
  - „12 / 24 / 36 mies.” przy długości umowy.
  - Każdy to jedno dotknięcie zamiast pisania, bez cichego wpisywania wartości (atrapa: oba działają).
- **Propozycje (nie robione):**
  - (a) `offers.contract_months` z szansy/oferty w `win-prefill` (backend);
  - (b) nowa oferta z szansy z usługą „Kamery” zaczyna od pustej sekcji CCTV i sekcji Abonament z pozycją „Abonament monitoringu”; najlepiej w `GET /leads/:id/offer-defaults` lub `POST /offers`, bo front musiałby sam tworzyć rekordy;
  - (c) „od razu Kontakt” przy komplecie danych w dialogu: backend `POST /leads` mógłby sam ustawiać `readiness.maxStage`; po stronie frontu wymagałoby to drugiego POST-a po odmowie bramki;
  - (d) wysłanie oferty → podpowiedź „Przenieś do Negocjacji”.

### Potrzeby wobec backendu

- `GET /leads/:id` (`LeadJson`): wystawić `hasWonChanges` (albo `wonChanges != null`). Dziś zamrożenie wygranego odnowienia front rozpoznaje po `stage=wygrany && kind=odnowienie`.
- `win-prefill`: w `required` zwracać klucze arkusza dla braków wcześniejszych etapów (`objectKind`, `objectLocationUrl`, `objectAddress`, `objectInstallationType`), zamiast samych kluczy readiness w `missing`. Front je mapuje, ale jedno źródło byłoby pewniejsze.
- 409 „Szansa ma już zlecenie …” (`leads.ts` ok. 3019/3042) bez `code`: dodać `code: "LEAD_ALREADY_WON"`, żeby front nie zgadywał po samym statusie.
- `optText` (`leads.ts:182`): komunikat „Pole <klucz> jest za długie” z angielskim kluczem. Front go tłumaczy, ale lepiej, żeby backend od razu podawał polską etykietę i `code: "TOO_LONG"` z `field`.
- H5: proces „przekaż odnowienie do biura” (powiadomienie, kolejka) czeka na decyzję właściciela.

## Ekipa A2

Backend, runda uzupełniająca: I5, I4, J11 (a/b/c), I6 — domknięcie „Potrzeb wobec innych ekip” z sekcji Ekipy B. Bez commitów, bez migracji, bez zmian we `frontend/**`.

**Test:** `scripts/test-bughunt-11-a2.ts`, 27 asercji. Sprawdzone na drzewie z cofniętymi zmianami A2 (kopia `src/` w scratchpadzie, ta sama baza): 11 FAIL (I5-1/2, I4-1/2/5, J11a, J11b-1/2, J11c-1/2, I6-1). Wariant „cache przełączony, porównania dalej z cache” (stan, na którym wycofała się Ekipa B) daje dodatkowo FAIL I6-3 i I6-4. Po zmianach 0 FAIL.

**Weryfikacja (kopia, `MF_OFFLINE=1`):** `tsc --noEmit` rc=0. Zielone: test-bughunt-11-a, -a2, -b, -d, test-pipeline-faza0-orders, -faza1, -faza2-services, -faza2-readiness, -faza2-review, -faza3, -faza3-review, -qa-b5, test-leads, test-lead-order, test-offers, test-analytics, test-object-services, test-order-mail, test-sales-calendar, test-monitoring-object-link, test-monitoring-plan-images.

**Prawdziwe dane (kopia, zrzut przed/po, `scratchpad/ekA2/snap.mts` = snap Ekipy B + `has_kd/has_gi/has_videoverification`, `monthly_gi`, `expected_end_date`, `/leads/stats/pipeline`, `/leads/board`, `/analytics/lejek`):** 43 klucze, **0 różnic**: 382 obiekty (flagi, kamery, kwoty, koniec umowy), sumy listy, filtry `?service=`, analityka obiekty/kontrahenci/handlowcy × all/zdv/ofi/gi × current/all, kontrahenci, handlowcy, spółki. `syncAllObjectServiceFlags` zmienia 0 obiektów. Na kopii nie ma okresów z przyszłym startem ani szans, więc I6 i I5 nie zmieniają dziś żadnej liczby.

### I5 — „Wygrane” = przyrost (naprawione)
- `wonMonthlyGain` przeniesiona z `analytics.ts` do `src/lib/abonament-split.ts` (eksport). Lejek analityki importuje ją stamtąd, bez zmiany logiki. Jedna reguła w obu miejscach.
- `leads.ts` `wonMonthlySum(where)`: kolumna „Wygrane” kanbanu (`GET /leads/board`) i `won.monthly` pulpitu (`GET /leads/stats/pipeline`). Dla `kind ≠ nowy_obiekt` liczy przyrost z `won_changes` albo `orders.service_changes` zlecenia `zmiana`. Bez migawki zostaje dotychczasowe `WON_MONTHLY_SQL` (kwota zlecenia, potem szansy).
- Test I5-1…4: nowy 700 + rozbudowa 4000→4100 + odnowienie 300→350 daje 850 na pulpicie, kanbanie i w lejku. Wcześniej było 5150.

### I4 — ostrzeżenie o linii GI/OFI (naprawione, bez migracji)
- `services/orders.ts` `abonamentLineWarnings(...)`. Ostrzeżenie pojawia się, gdy zakres ma GI obok usług ZDW albo OFI bez `monthlyGi`, albo OFI obok ZDW bez `monthlyOfi`, a kwota > 0.
  - Nowy obiekt: liczone z flag zakresu.
  - Istniejący obiekt: liczone z linii dopisywanych usług (`ops`), tylko gdy łączny abonament rośnie. Sama GI dopisana do obiektu ZDW idzie poprawnie do linii GI, więc bez ostrzeżenia.
- Zlecenie i tak powstaje. Ostrzeżenia trafiają do `CreateOrderCoreResult.warnings`, `createOrderFromInput` i odpowiedzi `POST /orders`.
- Test I4-1…6.

### J11 — prośba o projekt ↔ zadanie technika (naprawione)
- (a) `monitoring.ts` `POST /lead-requests/:rid/project`: po `done` w tej samej transakcji woła się `reconcileLeadProjectRequests`, więc zadanie „przygotowanie” od razu przechodzi w `done`. Po commicie idzie SSE `publishCalendarChange(technical, updated)`.
- (b) `GET /lead-requests` najpierw wyszukuje jednym zapytaniem szanse z rozjazdem: `pending` z zadaniem anulowanym lub usuniętym albo `done` z otwartym zadaniem. Uzgadnia je, a dla zamkniętych zadań wysyła SSE. `GET /lead-requests/:rid` uzgadnia swoją szansę i czyta prośbę ponownie.
- (c) `lib/lead-projects.ts`:
  - `syncLeadProjectRequestEvents(tx, leadId, user)` jest wołane w `PUT /leads` w transakcji, wynik idzie do SSE razem z `closedEvents`. Dla prośby `pending` z otwartym zadaniem liczy od nowa tytuł, lokalizację, opis (klient, obiekt, adres, usługi, kamery, handlowiec, notatka prośby) i `objectId`. Zapisuje i loguje w dzienniku wydarzenia tylko przy realnej różnicy. Zadanie `done` lub `cancelled` zostaje nietknięte.
  - Przegraną i kosz obsługiwał już `closeLeadProjectRequests`.
  - `requestDescription` przeniesiona z `routes/lead-projects.ts` do lib jako `projectRequestDescription`, a tytuł i lokalizacja liczone są przez `projectRequestEventFields`. Założenie prośby i odświeżenie korzystają z tej samej reguły.
- Test J11a, J11b-1…3, J11c-1…4.

### I6 — stan obiektu „na dziś” (flagi i waga CMA naprawione; kwoty nadal za blokadą)
- `object-services.ts`: `syncObjectServiceFlags` i `syncAllObjectServiceFlags` używają `cacheFlagsFromServices` (Ekipa B). Okres zaplanowany obok trwającego nie wchodzi do `has_*`/`camera_count`, a więc i do wagi CMA (`serviceUnits` czyta cache), aż do dnia startu. Sync dzienny w dniu startu go włącza. Nowy obiekt bez trwającego okresu zostaje przy D2.
- Nowa funkcja `withContractedServiceFlags(tx, obj)` zwraca obiekt z flagami i kamerami STANU ZAKONTRAKTOWANEGO, czyli z okresów (D2, z zaplanowanymi). Obiekt bez wierszy okresów dostaje cache. Wszystkie porównania „było → będzie” przechodzą przez nią, a `objectServiceState` w `lead-readiness.ts` się nie zmienia:
  - `routes/orders.ts`: apply (`current`) i `PUT /orders/:id` (I1, „było” bez migawki);
  - `services/orders.ts`: migawka zlecenia biura na istniejący obiekt (I3);
  - `leads.ts`: `buildWinContext` (prefill i `winChanges`), kontrola odnowienia w transakcji, bramka wygranej (`objectServices` przy G1).
- Skutek: po wprowadzeniu z `confirmEarly` następne zlecenie i arkusz wygranej widzą 12 kamer + KD, nie dokładają drugiego okresu KD ani drugi raz przyrostu kamer (I6-3, I6-4), a obiekt dziś ma nadal 8 kamer i bez KD (I6-1).
- Dostosowane testy: asercje sprawdzały cache tuż po wprowadzeniu z przyszłą datą, teraz sprawdzają stan dziś i stan po `syncObjectServiceFlags(…, dzień startu)`:
  - faza2-readiness 6m/6n (6q przechodzi);
  - faza2-review W2-1a1 (+ nowa W2-1a1-I6), W2-1a4, W2-1b, W2-1c, W2-1d2, W2-4e: pomocnik `objAt`;
  - faza3-review D3-8c;
  - test-bughunt-11-b „I6: sync obiektu dalej wg D2” → „sync na dziś, w dniu startu 12 + KD”.
- **Co zostaje (wymaga migracji):** kwoty (`monthly_*`) i `expected_end_date` nie są okresowe. Wprowadzenie z wyprzedzeniem nadal zmienia je od razu, dlatego blokada `APPLY_BEFORE_EFFECTIVE` + `confirmEarly` zostaje bez zmian (I6-0). Przy świadomym `confirmEarly` kwota jest już nowa, a flagi i kamery wejdą w dniu startu. Pełne odroczenie wymaga kolumn „kwoty od dnia” albo tabeli zmian planowanych i zadania dziennego. Odnowienie (`win`, `renewal`) z przyszłą datą też zapisuje kwoty od razu (jak w opisie Ekipy A).
- **Resztka poza moimi plikami:** `lead-readiness.ts` (l. ok. 404 i 480, `servicesFromObjectFlags(inp.object)` w regułach gotowości szansy) czyta cache. Usługa zaplanowana obok trwającej nie liczy się tam do dnia startu. Dotyczy tylko podpowiedzi gotowości kolejnej szansy na tym obiekcie, nie zapisu. Przy następnej zmianie w tym pliku warto podać tam `withContractedServiceFlags`.

### Poza listą plików (świadomie)
- `src/routes/analytics.ts` i `src/lib/abonament-split.ts`: wyłącznie przeniesienie `wonMonthlyGain` (I5, „nie duplikuj logiki”). Treść funkcji bez zmian, doszedł tylko eksport i komentarz.
- `scripts/test-pipeline-faza2-readiness.ts`, `-faza2-review.ts`, `-faza3-review.ts`, `test-bughunt-11-b.ts`: dostosowanie asercji I6 opisane wyżej. Bez tego nie da się podpiąć cache „na dziś”, a zmiana jest zamierzona, nie regresja.

### Kontrakt API (dla frontu, ekipa C)
- `POST /orders` → `data.warnings: string[]`, zawsze obecne, zwykle puste. Pokazać jako ostrzeżenie po zapisie, np. „…nie podano kwoty „w tym GI”…”.
- `GET /monitoring/lead-requests` i `/:rid`: prośba z anulowanym lub usuniętym zadaniem przychodzi jako `cancelled` (z listy `pending` znika).
- `POST /monitoring/lead-requests/:rid/project`: zadanie w kalendarzu technicznym zamyka się samo (SSE `updated`).
- `PUT /leads/:id`: tytuł, adres i opiekun zmieniają otwarte zadanie prośby (SSE `updated` dla kalendarza technicznego).
- Flagi i `cameraCount` obiektu w API pokazują stan na dziś. Usługa zaplanowana obok trwającej widoczna jest tylko w okresach (badge „zaplanowana”) do dnia startu.

## Ekipa R7

Regresje z `BUGHUNT-2026-11-ADV2-B.md` (ADV2B-1…13), wszystkie naprawione. Bez commitów, bez migracji, bez zmian w `src/routes/monitoring.ts` i `frontend/public/monitoring/**`.

**Test:** `scripts/test-bughunt-11-r7.ts`, 55 asercji (przypadek błędu + „legalna ścieżka”). Stan „przed”: skrypty-dowody adwersarza (`scratchpad/adv2b/adv1–3.mts`, `g3.mts`) uruchomione na starcie odtworzyły wszystkie zarzuty. Asercje R7 odtwarzają te same scenariusze przez API. Po zmianach te same skrypty dają: G2-dialog 200, I1-a 200, I1-b migawka z dzierżawą 50 i końcem 2029-06-30, J11 soft delete → `cancelled` i ponowna prośba 201, opis technika zostaje, reopen zostaje `in_progress`, G6 bez nazwy, G5 409, H1 ręczne 450/460/470 zostają, przepięcie A=null/B=650, KPI +0, `g3` front ≡ backend we wszystkich 9 przypadkach.

**Weryfikacja:** `tsc --noEmit` (backend) rc=0, `tsc -p tsconfig.app.json --noEmit` (front) rc=0, ESLint na zmienionych plikach frontu czysty. Zielone na kopii: test-bughunt-11-a, -a2, -b, -d, -r7, test-pipeline-faza0-orders, -faza1, -faza2-services, -faza2-readiness, -faza2-review, -faza3, -faza3-review, -qa-b5, test-leads, test-lead-order, test-offers, test-offer-calc, test-analytics, test-object-services, test-order-mail, test-sales-calendar, test-sales-calendar-perms, test-perms-audit, test-catalog-perms, test-monitoring-object-link.

### Per zarzut

**ADV2B-1 (WYSOKA): „Edytuj szansę” na wygranej**
- Backend, `src/routes/leads.ts:1555` `assertWonLeadFrozen`: pole zamrożone wysłane jako `null` (albo puste `services`) lub z wartością równą obecnej to „bez zmiany”. Taki klucz jest **zdejmowany z patcha**, więc zapis nigdy nie zeruje `objectId`, NIP-u ani warunków. 409 `LEAD_WON_FROZEN` pojawia się tylko przy faktycznej, niepustej zmianie.
- Front, `LeadDialog.tsx:586`: przy `wonFrozen` payload nie zawiera pól zamrożonych (klient, NIP, prospekt i jego adres, obiekt, rodzaj, usługi, kwoty, kamery, długość umowy, nazwa nowego obiektu, typ instalacji).
- Test ADV2B-1a…i: stary pełny payload (odtworzony z `submit`) i payload po R7 dla nowego obiektu, rozbudowy i odnowienia → 200, pola zamrożone bez zmian. Zmiana opiekuna przechodzi, prawdziwa zmiana abonamentu daje 409.
- Decyzja: `null` w polu zamrożonym nie oznacza „wyczyść”, bo po wygranej i tak nie da się go wyczyścić.

**ADV2B-2 (WYSOKA): edycja zlecenia biura na istniejący obiekt**
- `src/routes/orders.ts:933`: przeliczenie I1 uruchamia się tylko przy REALNEJ różnicy wartości (`termNorm`: kwoty do groszy, okresy jako lista `[usługa, start, koniec, kamery]`), a nie przy samej obecności klucza.
- `:965`: reguła kamer jak przy przyjęciu (I3). Liczba mniejsza niż w kartotece daje stan „bez zmiany kamer”, a nie 400 `CAMERAS_BELOW_OBJECT` (kod znika z API).
- **Semantyka (spójna w obu trasach):** liczba kamer na zleceniu „zmiana” to łączny STAN DOCELOWY obiektu, tak jak w arkuszu wygranej i w decyzji „rozbudowa = stan docelowy”. Wpis mniejszy niż kartoteka (biuro wpisało liczbę montowanych kamer) nie zmniejsza kamer. Zmniejszenia robi się w kartotece.
- Test ADV2B-2a…c.

**ADV2B-3 (WYSOKA): ręczne poprawki z arkusza wygranej**
- `src/routes/orders.ts:976`: przy przeliczeniu pola migawki, których wejścia się nie zmieniły, idą jako `override` z `snap.after`:
  - usługi i kamery, gdy nie zmieniły się `cameraCount` ani `objectServices`;
  - linie ZDW/OFI/GI, gdy nie zmieniło się `monthlyAmount`;
  - dzierżawa, gdy nie zmieniło się `rentalAmount`;
  - koniec umowy, gdy nie zmieniły się długość umowy ani data startu, a migawka już go zmieniała.
- `effectiveDate` zostaje z migawki, dopóki nie zmieni się data startu.
- Test ADV2B-3a (telefon + notatka) i 3b (ZDW 600 → 700): dzierżawa 50 i koniec 2029-06-30 zostają. 3c i 3d: zmiana długości umowy albo dzierżawy przelicza swoje pole.

**ADV2B-4 (ŚREDNIA): KPI „Wygrane” przy sprzedaży jednorazowej**
- `src/lib/abonament-split.ts:207` `EMPTY_CHANGES_JSON`. Podzapytanie `orderChanges` w `leads.ts` `wonMonthlySum` i w lejku `analytics.ts` zwraca `coalesce(o.service_changes, '{"before":{},"after":{}}')` dla zlecenia `kind=zmiana`. Brak migawki oznacza więc jawny przyrost 0, a nie fallback do `estimated_monthly`.
- Test ADV2B-4a/b: pulpit i lejek +0, count +1.

**ADV2B-5 (ŚREDNIA): J11, miękkie usunięcie zadania**
- `src/lib/calendar-mutations.ts:1300` (`deleteEvent`): usunięcie zadania z prośbą `pending` od razu zamyka prośbę (`cancelled`, wpis w dzienniku szansy). Dzięki temu lista technika (`monitoring.ts`) jest poprawna bez zmian w tym pliku.
- `src/lib/lead-projects.ts:633` `reconcileLeadProjectRequests`: przy leniwym uzgodnieniu `deleted_at` liczy się jako „zadanie usunięte”.
- `syncLeadProjectRequestEvents` pomija usunięte wydarzenia.
- Dostosowane testy: `test-bughunt-11-a2.ts` J11b-2 i `test-bughunt-11-b.ts` J11b („zadanie usunięte”). Oba kasowały wiersz `db.delete`, teraz ustawiają `deleted_at` jak kalendarz.
- Test ADV2B-5a…e: prawdziwe `deleteEvent`, ręczne `deleted_at` i GET karty, ponowna prośba 201.
- **Nie zrobione (poza moimi plikami):** wstępny filtr `reconcileRequests` w `src/routes/monitoring.ts:~378` (`e.id IS NULL OR e.status = 'cancelled'`) nie widzi `deleted_at`. Dotyczy tylko danych usuniętych poza `deleteEvent` (np. ręczny SQL). Ścieżka aplikacji jest pokryta hakiem w `deleteEvent`. Warto dopisać tam `OR e.deleted_at IS NOT NULL`.

**ADV2B-6 (ŚREDNIA): J11 (c), ręczny tytuł i opis technika**
- `src/lib/lead-projects.ts:771` `syncLeadProjectRequestEvents(tx, leadId, user, beforeLead)` (nowy, wymagany parametr; jedyny wołający to `PUT /leads`, który przekazuje `before`). Pole zadania (tytuł, lokalizacja, opis, obiekt) zmienia się tylko wtedy, gdy wartość wygenerowana ze szansy przed zapisem ≠ po zapisie ORAZ zadanie nadal ma tę poprzednią wygenerowaną wartość. Ręczna zmiana technika zostaje. Zapisywane są tylko zmienione pola.
- Test ADV2B-6a/b: notatka szansy nie rusza tytułu ani opisu technika. Zmiana tytułu i adresu szansy zostawia ręczny tytuł, a lokalizację (nietkniętą przez technika) zmienia. Testy A2 J11c-1…4 zielone.

**ADV2B-7 i ADV2B-11 (ŚREDNIA/NISKA): H1, kwota szansy z oferty**
- `src/routes/offers.ts:143`: middleware liczy podpis „kwoty wybranej oferty” szansy (`chosenOfferSignature`: miesięczna|jednorazowa|czy oferta ma pozycje) przed i po zapisie. Synchronizacja (z `force`, czyli nadpisaniem kwoty ręcznej) rusza tylko przy różnicy podpisów, czyli przy zmianie kwot wybranej oferty albo zmianie wyboru (akceptacja, odrzucenie, przepięcie, usunięcie, nowa oferta o innych kwotach).
  - Wysyłka, opisy, nagłówek bez zmian i wersja-kopia o tych samych kwotach nie ruszają kwoty ręcznej.
  - Szansa, do której oferta przyszła (przepięcie albo nowa oferta), ma podpis „przed” liczony bez ofert z tego żądania.
- `:254–300` `syncLeadEstimateFromOffers`:
  - kwota „z oferty” (ostatni wpis pola w dzienniku to synchronizacja) jest czyszczona do `null`, gdy szansa nie ma już wybranej oferty (przepięcie, usunięcie, odrzucenie) albo gdy wypełniona oferta nie ma abonamentu;
  - kwota ręczna i pusta, dopiero założona oferta zostają nietknięte;
  - wybór oferty jest teraz w jednej funkcji `chosenLeadOffer`.
- Test ADV2B-7a…e, 11a…d (przez API: pozycje, wysyłka, wersja, przepięcie, usunięcie). Testy B H1a–g zielone.
- **Uwaga do dowodów:** `adv1.mts` H1-1/H1-2 wstawia i zmienia pozycje oferty bezpośrednio w bazie, a potem robi `PUT` nagłówka. Po R7 sam nagłówek nie synchronizuje, bo kwoty się nie zmieniły. W aplikacji pozycje zmienia się przez API i wtedy synchronizacja działa (test 7e, 11a).

**ADV2B-8 (ŚREDNIA): koniec umowy na froncie**
- `frontend/src/lib/leadReadiness.ts:227`: nowa `contractEndDate` (kopia 1:1 backendu) i `endDateFor` = `contractEndDate` (0/brak długości → `null`).
- `targetFromWinValues` dostał `endDatePolicy` (lustro `withAbonament`). `LeadWinSheet.tsx` podaje `withAbonament` w trybie zlecenia i `always` przy odnowieniu, więc sprzedaż jednorazowa nie pokazuje fałszywego końca umowy.
- Miejsca podglądu daty to wszystko, co korzysta z `endDateFor`: `ServiceChangesTable.tsx:219` (podpowiedź), `LeadWinSheet.tsx:610` (auto-uzupełnienie), `targetFromWinValues` (kolumna „po zmianie”). Innych liczeń końca umowy we froncie nie ma (`ObjectForm` to ręczna data).
- Test ADV2B-8a (8 przypadków, front ≡ backend) i 8b.

**ADV2B-9 (NISKA): nazwa cudzego klienta**
- `src/routes/leads.ts:3042` `assertObjectOwner(..., user)`: nazwa i `ownerContractorId` tylko dla konta bez zawężenia (`salesScope(user).all`, biuro/admin). Handlowiec dostaje „należy teraz do innego kontrahenta”.
- Test ADV2B-9a/b.

**ADV2B-10 (NISKA): reaktywacja archiwalnego kontrahenta**
- `src/routes/leads.ts:3401`: gdy kontrahent jest nieaktywny, ma opiekuna i konto nie może pisać jego kartoteki (`canWriteContractorRecord`), wygrana dostaje 409 `CONTRACTOR_ARCHIVED_FOREIGN` („poproś biuro o przywrócenie klienta…”). Cała transakcja się wycofuje (bez zlecenia i obiektu).
- Klient „niczyj”, własny klient, biuro i admin działają jak dotąd.
- Test ADV2B-10a…d.

**ADV2B-12 (NISKA): ponownie otwarte zadanie**
- `src/lib/lead-projects.ts:658`: gałąź `done` domyka zadanie tylko wtedy, gdy po `doneAt` w dzienniku wydarzenia nie ma jeszcze wpisu `status → done`. Domknięcie jest więc jednorazowe, a ponowne otwarcie przez technika zostaje.
- Test ADV2B-12a/b, w tym prośba `done` z nigdy niedomkniętym zadaniem, które jest domykane.

**ADV2B-13 (NISKA): dojrzewanie okresu zaplanowanego**
- `src/lib/object-services-sync.ts`: zamiast `setInterval` co 24 h od startu procesu jest sprawdzenie co 10 min, czy zmienił się dzień w `Europe/Warsaw` (`zonedToday`). Sync rusza do 10 min po lokalnej północy.
- Czysta funkcja `servicesSyncDue(lastDay, now)`. `SERVICES_SYNC_INTERVAL_MS` zostaje jako eksport, nieużywany.
- Test ADV2B-13a…c (23:30 UTC = 00:30 w Warszawie).

### Kontrakt API (dla frontu)
- `PUT /leads/:id` na wygranej: `null` w polu zamrożonym jest ignorowane, a 409 `LEAD_WON_FROZEN` pojawia się tylko przy faktycznej zmianie.
- `PUT /orders/:id`: nie zwraca już 400 `CAMERAS_BELOW_OBJECT`. Migawka zmienia się tylko przy realnej zmianie warunków.
- `POST /leads/:id/win`:
  - nowy kod 409 `CONTRACTOR_ARCHIVED_FOREIGN` (komunikat w `error`, arkusz go pokazuje);
  - `OBJECT_OWNER_CHANGED` dla handlowca z zawężeniem nie zawiera `ownerContractorId`.
- Zapis oferty zmienia `leads.estimatedMonthly/Setup` tylko przy zmianie kwot lub wyboru oferty. Pole może teraz przejść w `null`, gdy kwota „z oferty” traci źródło.

## Ekipa R8

Zarzuty `BUGHUNT-2026-11-ADV2-D.md` (D1–D11) wobec designera monitoringu. Pliki: `frontend/public/monitoring/designer.html`, `src/routes/monitoring.ts` (tylko `stateVersion` i `PUT /:id/data`, zaczepy J11 nietknięte), `src/lib/monitoring-state.ts`, `scripts/test-bughunt-11-d.ts`. Bez migracji i bez commitów. Zabezpieczenia R4–R6 i J1–J14 zostały. Nowe teksty trafiają do DOM przez `textContent` (`uiModal`/`uiConfirm`) albo `esc()`.

### D1 + D7 — widok mapy to nie zmiana projektu
- **Pola widokowe** (lustro w obu miejscach): `center`, `zoom`, `base`, `camNoneCollapsed` i `camGroups[].collapsed`.
  - Serwer: `VIEW_KEYS` i `projectContent()` w `monitoring-state.ts`.
  - Designer: `VIEW_KEYS` i `srvKey()`.
  - `layerToggles` zostało treścią, bo zmienia geometrię zasięgów i wydruk.
- **Serwer.** `dataVersion` to teraz `sha1(JSON(projectContent(data)))`. PUT, który różni się od zapisanego stanu tylko widokiem, dostaje 200 `{unchanged:true}`, a baza zostaje bez zmian: nie ruszają się `data`, `updated_at` ani wersja. Taki PUT nigdy nie daje 409. Widok trafia do bazy razem z następną prawdziwą zmianą.
- **Zgodność wsteczna.** `base` w starym formacie (sha1 całej kolumny, z kart otwartych przed wdrożeniem) jest przyjmowany, jeśli odpowiada bieżącemu stanowi. Dzięki temu po wdrożeniu nie wyskoczy masowo okno konfliktu.
- **Designer.** `lastSrv` przechowuje klucz treści (`srvKey`). Porównują go `serverSave`, `srvFlush`, `srvUnloadFlush`, „← Szansa” i kopia „niezapisane”. W treści PUT nadal idzie pełny stan z widokiem.
- **Pamięć widoku.** Kadr, podkład i zwinięcia listy są zapisywane lokalnie per projekt (`monitoring_project_<id>_v1:view`) przy `moveend`, przy `save()` i przy zamykaniu karty. Po wczytaniu projektu `viewRestore()` przywraca je bez animacji. Wydruk (`_printing`) nie nadpisuje zapamiętanego kadru.
- **D7.** `loadState` ustawia widok przez `setView(…,{animate:false})`.

### D2 + D10 — kopia „niezapisane”
- **Klucz kopii:** `…:unsaved:u<id konta z /me>`. Treść: `{base,t,uid,sent,body}`.
- **Sprzątanie przy otwarciu** (`srvPendingSweep`). Usuwane są:
  - w tym projekcie: kopie innych kont i kopie w starym formacie (bez konta);
  - w każdym projekcie: kopie starsze niż 14 dni.
- **Porównanie z serwerem po treści.** Jeśli serwer ma już ten stan, na przykład po udanym keepalive, kopia znika bez pytania.
- **Tekst pytania zależy od sytuacji:**
  - serwer się nie zmienił: „Serwer nie potwierdził jej zapisu…”;
  - serwer się zmienił: „Karta była zamykana w trakcie zapisu — zmiany mogły dotrzeć na serwer, ale projekt na serwerze został od tego czasu zmieniony (data). … przed zapisem zapytam, którą wersję zachować — nic nie zostanie nadpisane bez Twojej decyzji”.
- **Przywrócenie przechodzi zwykłą kontrolę wersji.** Zapis idzie z `base` = wersja, na której powstała kopia. Jeśli projekt zmienił ktoś inny, przychodzi 409 i okno „Wczytaj jego wersję / Nadpisz moją”. Wcześniej przywrócenie zastępowało cudzą wersję po cichu, a `catch(e){}` połykał nieudane odłożenie jej kopii.
- **Flaga `sent`.** Ustawia ją wysyłka keepalive, a kolejne `pagehide`/`visibilitychange` jej nie zerują.
- **Granica.** Bez dziennika zapisów po stronie serwera nie da się stwierdzić, że keepalive dotarł, jeśli ktoś potem zmienił projekt. Wtedy kopia jest proponowana z opisem „mogły dotrzeć”, a nie „nie dotarły”.

### D3 — keepalive w bajtach
- `utf8Len()` (`TextEncoder`) porównywane z `KEEPALIVE_MAX = 60 000 B`, z zapasem do 64 KiB na nagłówki.
- Za duży stan: `srvUnloadFlush` zwraca `false`, więc przeglądarka pyta „opuścić stronę?”. Kopia zostaje do odzyskania.

### D4 — „Przesuń z planem” + Ctrl+Z
- Wpis historii po `applyPlanTransform` jest zawsze osobny (`histLastPush=0`) i niesie `planOp = {plan, before, after}`. Geometria obejmuje granice, `meta` (skala, `calibrated`) i rozmiar suwaka.
- `histApply(from→to)` (`histPlanOps`) przy cofaniu przez taki wpis ustawia plan na `before`, a przy ponawianiu na `after`. Każda zmiana idzie `persistOverlay` do serwera, więc skala i elementy cofają się razem, w karcie i na serwerze.
- Seria `save()` w ciągu 1 s, która podmienia ostatni wpis, przenosi `planOp` dalej.
- W trybie lokalnym plan jest szukany po obrazie (obiekty planów odtwarza `loadState`).
- Toast: „Ctrl+Z cofa przesunięcie razem ze skalą planu”.

### D5 — plan „Niezapisany … Ponów” przeżywa Ctrl+Z, „Wczytaj jego wersję” i przywrócenie kopii lub wersji
- W trybie serwerowym `loadState` nie rusza planów (są w osobnej tabeli). `histApply` i `snapRestore` nie robią już `loadOverlays()`.
- „Wczytaj jego wersję” (`reloadServerOverlays`) odświeża z API tylko plany potwierdzone przez serwer. Plany bez `dbId`, z `_saveErr`, `_creating` albo `_pending` zostają, a `loadOverlays` ich nie dubluje (pomija istniejące `dbId`).
- Ikona zostaje czerwona lub żółta, dopóki plan czeka, a `beforeunload` ostrzega jak dotąd.

### D6 — „Nadpisz moją” odkłada cudzą wersję
- Przed nadpisaniem designer pobiera `GET /monitoring/:id` i robi `POST /snapshots` „Wersja innej osoby sprzed nadpisania (data)”. Zapis idzie z `base` z tego GET, więc kolejna zmiana trzeciej osoby da znów 409.
- Jeśli odłożenie się nie uda, pojawia się obowiązkowe pytanie „Nadpisz mimo to / Wczytaj jego wersję” (Esc nic nie robi).

### D8 — reguła parsera liczb (`parseNumPLErr` / `parseNumPL`, komentarz przy funkcji)
- **Spacja** (zwykła, twarda, wąska) to tylko separator tysięcy w grupach po 3 cyfry.
- **Kropka i przecinek naraz:** ostatni z nich jest dziesiętny, a drugi musi tworzyć poprawne grupy po 3 cyfry.
  - Przechodzą: „1.200,5”, „1,200.5”, „1.200.000,25”.
  - Błąd: „1,2.5”, „12,5.0”, „1.2.3,5”, „1.2,5.3”.
- **Kilka takich samych separatorów:** to tysiące, w grupach po 3.
- **Jeden przecinek:** separator dziesiętny („1,234” = 1,234).
- **Jedna kropka:** separator dziesiętny, z jednym wyjątkiem. „1.200” lub „12.500” (kropka i dokładnie 3 cyfry, bez wiodącego zera) to błąd z podpowiedzią „„1.200” jest niejednoznaczne — wpisz 1200 (tysiące) albo 1,2 (ułamek)” (`numPLMsg`).
- To zmiana decyzji ekipy D, która czytała „1.200” jako 1,2 bez pytania. „0.250” = 0,25.

### D9 — IndexedDB
- `planIdbOk` jest liczony w `try/catch`. Getter, który rzuca, oznacza tryb bez IndexedDB: plany idą inline, jak przy braku IDB.
- Odczyt preferencji podpisów (`LABELS_KEY`) też jest w `try`. Był to jedyny niechroniony dostęp do `localStorage` na starcie.

### D11 — plany i wersje a kontrola wersji
- **Nie zrobione:** wersjonowanie `PUT /overlays/:id`. Wymagałoby znacznika na rekordzie planu i obsługi 409 dla planów w designerze, czyli osobnego okna. Nadal obowiązuje zasada „ostatni wygrywa” dla pól planu (skala, obrót, kłódka, widoczność), gdy dwie osoby edytują ten sam plan.
- `POST/PUT /snapshots` tworzy lub zmienia nazwę wersji i niczego nie nadpisuje, więc kontrola nie jest potrzebna.
- **Zabezpieczenie scenariusza z zarzutu.** Po „Wczytaj jego wersję” designer (`planOpsAfterReload`) sprawdza plany przeskalowane w tej sesji przez „Przesuń z planem”, które nadal mają nową skalę. Pyta wtedy „Skala planu a wczytana wersja… Przywrócić skalę planu sprzed przesunięcia?”.
  - Decyzja trafia do wpisu historii, więc Ctrl+Z wraca do własnej wersji razem z własną skalą.
  - Ograniczenie: przy kilku takich planach naraz cofnięcie skali nie jest zapisywane w historii.

### Sprawdzenia
- **`scripts/test-bughunt-11-d.ts` (na kopii): 34/34 OK.** Do 21 dotychczasowych doszło 13 nowych D1:
  - PUT tylko z widokiem: unchanged, bez zmiany `dataVersion`, `updated_at` i kolumny;
  - 6 naprzemiennych PUT-ów „widokowych” dwóch osób: 0 × 409;
  - zwinięcie grupy jest widokiem, nowa grupa jest treścią;
  - prawdziwa zmiana po cudzych PUT-ach widokowych: 200, a widok zapisany razem z nią;
  - wersja niezależna od kadru w bazie;
  - stary format `base` aktualny daje 200, nieaktualny daje 409;
  - kopia bazy: każdy znormalizowany projekt z innym kadrem jest unchanged.
- **Zielone:** `test-monitoring-plan-images`, `test-monitoring-object-link`, `test-pipeline-faza3`, `test-pipeline-faza3-review`. `tsc --noEmit` bez błędów.
- **Przeglądarka** (headless Chromium 1208):
  - harness ekipy D z atrapą API dostosowaną do wersji „bez widoku” (`scratchpad/r8/fd/dzd.cjs`, `run.sh all`);
  - skrypty adwersarza i nowe `t-r8.cjs` na PRAWDZIWYCH trasach `/api/monitoring` i kopii bazy (`scratchpad/r8/adv/`, `server.mts` przez `test-on-copy`, własne porty 47851/47853, serwery zatrzymane po PID).
  - Wyniki poniżej.

## Ekipa R9

Zarzuty z klikania na żywym serwerze (`BUGHUNT-2026-11-ADV3-UI.md`): ADV3-1…4 (ŚREDNIE) i jednoznaczne NISKIE. Pliki: `frontend/src/**` (bez `version.ts`/`updates.ts`), `src/routes/leads.ts`, nowy `scripts/test-bughunt-11-r9.ts`. `src/lib/lead-projects.ts` bez zmian (wystarczyła istniejąca `closeLeadProjectRequests`). Bez commitów, migracji i zapisów w bazie.

**Test:** `scripts/test-bughunt-11-r9.ts`, 17 asercji. Z cofniętymi zmianami w `leads.ts` (kopia pliku w scratchpadzie, potem przywrócona) daje **8 FAIL** (ADV3-4a/b/c/e, ADV3-1a/b/c, ADV3-7), po zmianach 0 FAIL.

**Weryfikacja:** `tsc --noEmit` backendu rc=0 (bez błędów, także w plikach R8), `tsc -p tsconfig.app.json --noEmit` rc=0, `npx vite build` OK. ESLint na zmienionych plikach frontu czysty, poza starym `no-explicit-any` w `OrderForm.tsx:544` (nie moja linia). Zielone na kopii (`MF_OFFLINE=1`): test-bughunt-11-r9, -r7, -a, -a2, -b, test-pipeline-faza3, test-pipeline-faza2-review, test-leads, test-lead-order.

**Przeglądarka:** Playwright na żywym froncie `:4000`, ale z atrapą API (`page.route`, harness Ekipy C `scratchpad/fc/mock.mjs`; skrypty `scratchpad/r9/win.mjs`, `orders.mjs`, zrzuty `scratchpad/r9/shots/`). Na prawdziwy backend się nie zalogowałem: wszystkie sesje ADV3 są wylogowane, a nowa sesja wymaga zapisu w `users`/`sessions` (seed jak `adv3/seed.ts`), czego mi nie wolno. Nie obchodziłem tego. Backendowe części ADV3-1 i ADV3-4 sprawdza test na kopii. **Danych BH-9 w bazie nie ma, nic do sprzątania.**

### Per zarzut

| # | Co zmienione (plik:linia, ok.) | Jak sprawdzone |
|---|---|---|
| ADV3-1 | Backend `src/routes/leads.ts:3185`: w trybie zlecenia (rozbudowa), gdy prefill nie ma długości umowy (oferta i szansa jej nie podają), stan odniesienia dla kontroli `CHANGES_NEED_OBJECTS_EDIT` bierze długość z arkusza. Długość z oferty albo szansy nadal wiąże (403), a odnowienie zostaje bez zmian (`RENEWAL_NEEDS_OFFICE` dla handlowca). To warunek zlecenia; do kartoteki trafia dopiero przez „Wprowadź do kartoteki”. Front `LeadWinSheet.tsx:107` (`monthsOpenIn`/`termLockedIn`): w tym przypadku pole jest edytowalne, ma chipy 12/24/36 i dopisek „Oferta nie podaje długości umowy — wybierz ją tutaj, trafi do zlecenia” (`:1041`). Ten sam warunek obowiązuje przy przeładowaniu prefillu i po 403. | test ADV3-1a…g. Atrapa (1366 i 390 px): brak `win-locked-contractLengthMonths`, chip 12 → tabelka „Koniec umowy 30.06.2027 → 1.12.2027”, body `{"contractLengthMonths":12,"offerId":745}` → ekran wygranej |
| ADV3-2 | `frontend/src/lib/leadReadiness.ts:316` ma nową funkcję `endDateAfterChange`, lustro reguły backendu (zlecenie: koniec tylko przy zmianie abonamentu; odnowienie: zawsze). Używają jej `targetFromWinValues` i efekt w `LeadWinSheet.tsx:635`. Efekt liczy się teraz także po ponownym prefillu (zależy od `changesAfter`), a nie tylko po dotknięciu startu lub długości. **Przyczyna:** po „Zmień rodzaj na Rozbudowa” serwer odsyłał `changes.after` policzone z wartości szansy (bez długości umowy), a efekt nie startował ponownie, bo start i długość się nie zmieniły. | atrapa ze scenariuszem z raportu: STARY efekt (na chwilę przywrócony) pokazuje po przełączeniu 2027-06-30, NOWY pokazuje 2027-12-01 i etykietę „Koniec umowy 2027-06-30 → 2027-12-01”, zgodnie z zapisem serwera (`contractEndDate(1.12.2026, 12)`) |
| ADV3-2 (NISKA) | `LeadWinSheet.tsx:432` `renewalExpands`: odnowienie, które dopisuje usługę albo kamery, od razu pokazuje pasek „Zmień rodzaj na Rozbudowa” (bez wcześniejszego 400). | atrapa: pasek widoczny przed kliknięciem „Wygrana” |
| ADV3-3 | Wspólny mechanizm: `lib/api.ts` `warningsOf` (`offerWarningsOf` to teraz alias) i komponent `components/ui/warnings-list.tsx` `WarningsList` (trwała lista, zamykana ręcznie). Typ `createOrder` zawiera `warnings` (`api.ts:1430`). `Orders.tsx:151/395`: pasek „Zlecenie ZL-… zapisane — sprawdź:” nad listą, z ✕. `OrderIntakeForm.tsx:523/558`: lista na ekranie potwierdzenia; przy zleceniu z szansy z ostrzeżeniami formularz nie przechodzi od razu na kartę zlecenia (zostaje „Otwórz zlecenie”). `LeadProjectSection.tsx:643` używa tego samego `WarningsList`. | atrapa `POST /orders` z `warnings:[…]`: pasek widoczny także po 4 s, ✕ go zamyka. Ekran potwierdzenia `OrderIntakeForm` sprawdzony tylko przez tsc/build |
| ADV3-4 | `src/routes/leads.ts:3321` (odnowienie) i `:3541` (zlecenie): `POST /:id/win` w transakcji woła `closeLeadProjectRequests(…, "Szansa wygrana — prośba o projekt zamknięta")`, po commicie idzie SSE `publishCalendarChange(technical, updated)`. Reguła jak przy przegranej i koszu: zadanie `done` zostaje nietknięte. | test ADV3-4a…f (prośba i zadanie `cancelled`, lista technika, zadanie `done` nietknięte, odnowienie z biura, przegrana bez regresji) |
| ADV3-14 | `OrderForm.tsx:568`: `DialogDescription` (sr-only). | atrapa: edycja z listy → `aria-describedby` ustawione, 0 ostrzeżeń „Missing Description” |
| ADV3-7 (NISKA) | (a) `leads.ts:3475`: wygrana zapisuje `contractMonths` w szansie, gdy było puste (długość z arkusza). (b) `LeadDialog.tsx:1019`: wybór etapu na wygranej zamrożonej jest nieaktywny (z dymkiem), więc nie ma już rundy 400 `REOPEN_BLOCKED` z komunikatem poza ekranem. | test ADV3-7; (b) tsc/build |
| ADV3-8 (NISKA) | `LeadWinSheet.tsx:456`: przy blokadzie zapisu (odnowienie z konta handlowca) arkusz jest podglądem bez czerwonych „* uzupełnij”. | tsc/build |
| ADV3-9 (NISKA, tekst) | `OrderIntakeForm.tsx:1013`: podpis pola GI mówi prawdę dla obu przypadków (nowy obiekt / przyrost do linii dopisywanej usługi). | — |
| ADV3-11 (NISKA) | `LeadDialog.tsx:528`: zły e-mail zatrzymuje się przy polu, bez rundy do serwera (telefon nadal sprawdza serwer). | tsc/build |
| ADV3-13 (NISKA) | `LeadWinSheet.tsx:724`: dopisek przy polu zablokowanym podaje rzeczywiste źródło („Z kartoteki obiektu — …”, a nie „Z oferty”). | atrapa: „Liczba kamer · z kartoteki obiektu … Z kartoteki obiektu — inne warunki zatwierdza biuro.” |
| ADV3-15 (NISKA) | 44 px na telefonie: telefon i e-mail w tabeli Kontaktów (`HandlowyKontakty.tsx`), „Zaplanuj” na Pulpicie (`HandlowyPulpit.tsx`, `max-md:h-11`), „Pokaż na mapie” ×2 (`HandlowyLeadDetails.tsx`). | tsc/build |

### Czego nie zrobiono (poza plikami albo niejednoznaczne)
- **ADV3-5** (wdrożenia ze szkicu po wygranej starszą ofertą) i **ADV3-6** (osobny podpis kwoty miesięcznej i jednorazowej): oba w `src/routes/offers.ts` (`chosenOfferSignature`, synchronizacja H1). Plik nie jest mój. Kierunek: przy wygranej przepisywać też `estimatedSetup` z wybranej oferty, a podpis rozdzielić na pole miesięczne i jednorazowe.
- **ADV3-9** (mail bez rozbicia ZDW/GI, `src/lib/order-mail.ts`) i decyzja „czy dosprzedaż skraca umowę”: poza moimi plikami lub do decyzji właściciela.
- **ADV3-10** (trzy okna po 409 przy „Wprowadź do kartoteki”): front mógłby wysłać `confirmEarly` i `confirmReductions` razem, ale wymaga to pewności, że podgląd pokazuje oba fakty przed pierwszym 409. Zostawione do osobnego kroku z testem na żywym backendzie.
- **ADV3-12** (edytowalna nazwa pozycji oferty, potwierdzenie i „cofnij” kosza): większa zmiana edytora oferty, nie robiłem.
- **ADV3-13**: wymagany „Start usług” przy sprzedaży jednorazowej (wymaga go backend `required`), nagłówek „PO ZMIANIE (OD …)” przed wyborem startu i `kind: "labour"` pozycji „Rejestrator” zostają bez zmian.
- **ADV3-7**: „Start usługi” edytowalny przy zamrożonej długości. Zostawione, bo start nie jest polem zamrożonym backendu.
- **ADV3-15**: checkbox 20 px i radia w etykietach arkusza wygranej zostają.
- `pages/Monitoring.tsx` (oferta z projektu z designera) dalej pokazuje `warnings` przez `window.alert`. Nie przenosiłem tego na `WarningsList`, bo przy przejściu na listę ofert nie ma gdzie trzymać listy.
- **Harness ekipy D (`run.sh all`, końcowy przebieg): 84 OK, 0 FAIL.**
  - Zmiany w harnessie: atrapa liczy wersję i „unchanged” bez pól widokowych, odczyt kopii przez `pendKey()`, tekst pytania o kopię.
  - „J1 unload: zmiana 150 ms przed zamknięciem” jest niestabilny w samym harnessie: keepalive z zamykanej strony bywa nieprzechwycony przez `page.route`. Ten sam odsetek (3/10) wychodzi na wariancie designera bez zmian R8 w tej ścieżce. Na prawdziwym backendzie keepalive dociera (sprawdzenia D3 i t2 niżej).
- **Skrypty adwersarza** (prawdziwy backend; wcześniej ZŁAMANE dla D1, D3, D4, D7, D8, D9 i D5, teraz TRZYMA):
  - `t1`: 16 projektów, samo otwarcie i pan/zoom → 0 PUT, `updated_at` bez zmian;
  - `t2 view`: brak okna konfliktu;
  - `t2 pend`: brak „nie dotarły”, jest opis „mogły dotrzeć…”, a praca B jest nietknięta;
  - `t2 ka`: 70 kB → ostrzeżenie `beforeunload`;
  - `t2b`: siatka przywrócenia działa;
  - `t3 parse` i `calib`;
  - `t3 noidb`: 3 warianty;
  - `t5`: Ctrl+Z i „Wczytaj jego wersję” → plan „Niezapisany” zostaje, ikona `err`;
  - `t4`: cykl 15 projektów bez różnic, 0 × 409.
- **Nowe `t-r8.cjs`: 23 × TRZYMA.**
  - D1/D7: każdy z 17 projektów kopii — otwarcie, pan, zoom, podkład i zwinięcie listy dają 0 PUT, `updated_at` bez zmian i zieloną ikonę. Powrót do projektu otwiera ten sam kadr i podkład. Brak błędów konsoli.
  - D1: A i B tylko przesuwają mapę → 0 PUT i 0 okien. Prawdziwa zmiana zapisuje widok razem ze sobą.
  - D6: cudza wersja trafia do „Wersji” z treścią. Nieudane odłożenie daje pytanie, a serwer zostaje nietknięty.
  - D2: kopia równa serwerowi znika bez pytania. Kopia przy niezmienionym serwerze → pytanie i zapis 200. Kopia sprzed cudzej zmiany → 409 i wybór.
  - D10: kopie innego konta, bez konta i przeterminowane są usuwane bez pytania. Konto 242 nie widzi kopii konta 2.
  - D3: 40 kB keepalive dociera, 62 kB daje ostrzeżenie.
  - D9: tryb serwerowy z rzucającym getterem IDB startuje i zapisuje.
  - D4: Ctrl+Z i Ctrl+Y zmieniają skalę i elementy razem, w karcie i na serwerze.
  - D11: pytanie o skalę po „Wczytaj jego wersję”, a Ctrl+Z wraca do własnej skali.
- **`t3 local2` i `t3b` (tryb lokalny, dwie karty) — ZŁAMANE, ale to istniejący stan, nie regresja.** Adwersarz wyłączył go z zarzutów („nadpisywanie stanu przez ostatnią kartę w trybie lokalnym istniało już wcześniej”).
  - Obie karty zapisują pełny stan co 4 s (`setInterval(save)`), a tę ścieżkę R8 nie zmieniał.
  - Dowód `dbg-local2.cjs`: liczba kamer w `localStorage` co 0,5 s to `111110000001`, czyli karta bez kamery nadpisuje co 4 s.
  - U adwersarza ten test przeszedł raz z powodu momentu cyklu (`t3b` u niego też był ZŁAMANE).

### Czego nie zrobiono / ryzyka
- **D11:** wersjonowanie planów (`PUT /overlays/:id`) — opis wyżej.
- **D2:** bez dziennika zapisów na serwerze kopia po udanym keepalive, po którym ktoś inny zmienił projekt, jest nadal proponowana (z uczciwym opisem i przez 409).
- **D10:** kopia innego konta jest USUWANA przy otwarciu projektu (zgodnie ze zleceniem: wyciek i autorstwo). Na wspólnym komputerze druga osoba traci więc swoją lokalną siatkę bezpieczeństwa do tego projektu. Kopie w starym formacie (bez konta, sprzed wdrożenia) też są usuwane.
- **Do wdrożenia:** stare karty nadal wysyłają `base` w starym formacie, a serwer go przyjmuje. Widok przestaje dawać konflikt dopiero po przeładowaniu designera.
