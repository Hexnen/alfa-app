# Test adwersarski 2026-11-28: oferta z V-Tools przy szansie + autorstwo projektów CCTV

Zakres: niezacommitowane zmiany Paczki D (`lead_external_offers`, `src/routes/lead-external-offers.ts`,
`src/lib/lead-external-offers.ts`, zmiany w `leads.ts`, `offers.ts`, `lead-readiness.ts`, `sales-leads.ts`,
`company-config.ts`) oraz listy projektów (`monitoring_projects.updated_by`, `src/routes/monitoring.ts`,
`src/lib/lead-projects.ts`). Kod aplikacji nie był zmieniany.

**Jak testowane:** wyłącznie na kopii bazy przez `scripts/test-on-copy.ts`. `test-on-copy` przyjmuje ścieżkę spoza
`scripts/`, ale skrypt musi mieć rozszerzenie `.mts` (top-level await) i importy po ścieżkach bezwzględnych
(`node_modules/hono/dist/index.js`, `node_modules/drizzle-orm/index.js`). Skrypty (scratchpad sesji, `tester-1/`):
`v-adv.mts`, `v-adv2.mts` (V-Tools), `m-adv.mts` (projekty). Uruchomienie:
`MF_OFFLINE=1 PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH npx tsx scripts/test-on-copy.ts <skrypt>.mts`.

Wynik: **0 krytycznych, 0 wysokich, 0 średnich, 7 niskich** (V1–V3, P1–P4) + uwagi do decyzji.
Nie znalazłem błędu, który psułby kwoty, wybór oferty ani wygraną.

---

## Błędy — oferta z V-Tools

### V1 (niska): PUT bez żadnej zmiany przestawia „zmieniał” i datę zmiany oferty
- **Kroki:** handlowiec A dodaje ofertę; admin (albo ktokolwiek z prawem zapisu) wysyła `PUT /leads/:id/external-offers/:oid`
  z `{}` albo z polami identycznymi z zapisanymi.
- **Wynik:** 200, `updated_by` = ten, kto wysłał PUT, `updated_at` = teraz; w dzienniku nie ma wpisu (bo nic się nie zmieniło).
  Odtworzone: `T6 PUT {} przez admina: 200 updatedBy 311 (admin) … wpisy vtools_offer: 1`.
- **Skutek:** karta oferty pokazuje „zmienił: X, dziś”, chociaż X niczego nie zmienił (np. otworzył okno edycji
  i kliknął „Zapisz”). Na kwoty to nie wpływa (synchronizacja zawsze idzie z `force`).
- **Miejsce:** `src/routes/lead-external-offers.ts:313`.
- **Naprawa:** policzyć `changes` przed zapisem i przy pustej liście nie robić UPDATE (tak jak `PUT /monitoring/:id` po tej zmianie).

### V2 (niska): kontrolę duplikatu numeru da się obejść polskimi literami i znakami niewidocznymi
- **Kroki:** na jednej szansie `POST` z numerem `ŻÓŁW/1`, potem `żółw/1`; osobno `VT/2026/101​` (spacja zerowej
  szerokości) i `VT/2026/101`; osobno numer złożony wyłącznie z `​`.
- **Wynik:** wszystkie 201. SQLite-owe `lower()` zmienia wielkość tylko w ASCII, a `​` nie należy do `\s`, więc
  nie znika przy `trim()`. Numer „pusty” (`​`) przechodzi jako niepusty.
  Odtworzone: `T7 ŻÓŁW/1 201 / żółw/1 201 / zero-width 201 / VT/2026/101 + ZWSP 201 i bez 201`.
- **Skutek:** dwie „różne” oferty o tym samym numerze (w praktyce zdarzy się to przy kopiowaniu z V-Tools/PDF).
  Do zlecenia trafia numer z niewidocznym znakiem, a wyszukiwanie po numerze go nie znajdzie.
- **Miejsce:** `src/routes/lead-external-offers.ts:150` (normalizacja), `:194` (`lower()` w SQL).
- **Naprawa:** w `parseInput` wyciąć `[​-‍﻿]` i znaki sterujące, a duplikat sprawdzać w JS
  (`toLocaleLowerCase("pl")` na liście numerów szansy) zamiast przez `lower()` w SQLite.

### V3 (niska): kwota wdrożenia z oferty V-Tools nie trafia do zlecenia
- **Kroki:** szansa z jedną ofertą V-Tools `monthlyNet 0, setupNet 25000, cameraCount 8, description "montaż"` →
  wygrana z tej oferty (`noSubscription: true`).
- **Wynik:** zlecenie ma `vtoolsOfferNumber = VT-15`, `notes = "Z oferty V-Tools nr VT-15 — montaż"`, kamery 8.
  Kwoty 25 000 zł nie ma nigdzie (ani w polu, ani w uwagach). Odtworzone: `T15 czy 25000 gdziekolwiek w zleceniu: false`.
- **Skutek:** przy ofercie CRM jednorazowe pozycje idą do szkicu WZ, a przy V-Tools wartość wdrożenia ginie przy
  wygranej. Biuro musi zajrzeć do starego systemu albo na szansę (po wygranej kwota szansy zostaje, ale nie na zleceniu).
- **Miejsce:** `src/routes/leads.ts:2975` (`notes` w `offerMapped` dla `ext`).
- **Naprawa:** dopisać do uwag zlecenia „wdrożenie N zł netto” (i ewentualnie długość umowy), gdy `setupNet > 0`.

---

## Błędy — lista projektów (autorstwo)

### P1 (niska): „Generuj ofertę” / „Pobierz HTML” bez edycji robi z czytającego „ostatnio edytował”
- **Kroki:** projekt z `offer = ''` (tak jest w **15 z 16** projektów na bazie dev) → okno „Dokument z wizji” → „Generuj
  ofertę” bez dotykania pól. Front (`MonitoringOfferDialog.tsx:123` → `save()` → `PUT /monitoring/:id` z `{offer:
  {...EMPTY_OFFER}}`).
- **Wynik:** `''` ≠ JSON domyślnej oferty, więc `changed = true` → `updated_by` = czytający, `updated_at` = teraz.
  Odtworzone: `M1 PUT oferty bez edycji (jak front): 200 updatedBy=4 … untouched? false`. Drugi taki zapis jest już
  no-op (`M1b untouched? true`). Projekt z wcześniej zapisaną ofertą (#1) się nie zmienia (`M1c … false`).
- **Skutek:** dokumentacja zmiany mówi wprost, że „zapis okna oferty bez edycji nie robi z czytelnika edytującego”.
  Tymczasem przy pierwszym podglądzie dokumentu prawie każdego istniejącego projektu tak się właśnie dzieje, a na
  liście wypada wtedy osoba, która tylko wygenerowała podgląd.
- **Miejsce:** `src/routes/monitoring.ts:908` (porównanie surowego stringa `offer`), `frontend/src/components/MonitoringOfferDialog.tsx:112,123`.
- **Naprawa:** porównywać znormalizowaną ofertę (`JSON.stringify(parseOffer(cur.offer))` kontra nowa, tak by `''`/`null`
  = `DEFAULT_OFFER`) albo w dialogu pomijać `save()`, gdy formularz nie jest zmieniony.

### P2 (niska): PUT zdjęcia/planu bez zmiany albo zmiana czysto widokowa przestawia autora
- **Kroki:** `PUT /monitoring/overlays/:id` z tą samą przezroczystością; `PUT … {visible:false}` (designer wysyła to
  przy samym przełączeniu oczka planu: `designer.html:3622`); `PUT /monitoring/photos/:id` z tym samym podpisem —
  wszystko z konta drugiej osoby (z prawem edycji).
- **Wynik:** za każdym razem `updated_by` = druga osoba, `updated_at` = teraz (`M2`, `M2b`, `M2c`).
- **Skutek:** wystarczy, że ktoś ukryje plan, żeby lepiej widzieć mapę, a na liście staje się „ostatnio edytującym”.
  To odwrotność reguły z `PUT /:id` i `PUT /:id/data`, gdzie zapis bez zmiany treści nic nie rusza.
- **Miejsce:** `src/routes/monitoring.ts:1161` (zdjęcia), `:1326` (plany).
- **Naprawa:** wołać `touchProject` tylko wtedy, gdy zmieniło się pole treściowe: geometria, nazwa, obraz, podpis,
  „uwaga” (przy planach bez `visible`/`opacity`, które są stanem widoku).

### P3 (niska): toast designera przypisuje cudzą zmianę planu osobie, która dodała zdjęcie
- **Kroki:** osoba X zapisuje stan w designerze (nowa kamera); chwilę później Y dodaje zdjęcie z wizji; designer Z
  wykrywa nową `dataVersion` (od X) i pobiera `GET /monitoring/:id`.
- **Wynik:** `updatedByName = "Druga Osoba"` (Y), a `updatedAt` to czas zdjęcia, nie zapisu stanu. Toast mówi
  „Wczytano zmiany innej osoby (zapis z 12:40, Druga Osoba)”, a kamerę dodał X (`M3`).
- **Skutek:** mylący podpis we wspólnej pracy. Same konflikty działają poprawnie: `dataVersion` się nie zmienia,
  zapis z bazą sprzed zdjęcia → 200 (`M3b`).
- **Miejsce:** `src/routes/monitoring.ts:782` (`updatedByName` z `updated_by`), `designer.html:5431,5441`.
- **Naprawa:** trzymać osobno „ostatni zapis stanu” (`data_updated_by/_at`) dla designera albo w toaście nie podawać
  nazwiska, gdy ostatnie dotknięcie nie było zapisem stanu.

### P4 (niska, do decyzji): lista projektów pokazuje tytuł i klienta szansy każdemu z `technical/projekty`, także szansy w koszu
- **Kroki:** konto z samym `technical/projekty: view` (bez kluczy handlowych) → `GET /monitoring`.
- **Wynik:** `lead: {title: "… tajna szansa", clientName: "… Klient X", deleted: false}`, a po przeniesieniu szansy
  do kosza dalej widać tytuł i klienta z `deleted: true` (`M4`, `M4b`). Handlowiec w trybie szansy nie widzi projektów
  cudzych szans (`M4c` — tu poprawnie).
- **Skutek:** dział techniczny widzi portfel handlowy (kto z kim rozmawia), łącznie ze skasowanymi szansami. Wcześniej
  lista zwracała tylko `leadId`. W dokumentacji to zamierzone („szansa z klientem, link tylko z `handlowy/leady`”),
  ale stoi to w sprzeczności z zasadą widoczności z `sales-scope.ts`.
- **Miejsce:** `src/routes/monitoring.ts:248` (`listExtras`).
- **Naprawa:** dla szansy w koszu zwracać samo `{deleted: true}`; o tym, czy technik ma widzieć tytuł i klienta,
  powinien zdecydować właściciel.

---

## Uwagi i hipotezy (niepotwierdzone jako błąd / zgodne z kontraktem)
- **Wyłącznik a PUT:** przy wyłączonym dodawaniu `PUT` pozwala zmienić numer, datę i kwoty istniejącej oferty, także
  odrzuconej (rejected → sent). W praktyce to „nowa oferta w starym wierszu” (T19: 200). Kontrakt dopuszcza to
  świadomie (poprawki literówek). Do decyzji, czy po wyłączeniu nie blokować przynajmniej zmiany numeru.
- **Odrzucona oferta spełnia bramkę „Oferta”:** szansa z samą odrzuconą ofertą V-Tools nie ma braku `offer` (T14).
  Tak samo działa oferta CRM i kontrakt to opisuje. Wygrana z takiej oferty jest poprawnie blokowana
  (400 „Oferta odrzucona”), a prefill nie wybiera nic.
- **„Wybierz” na odrzuconej:** `choose` przywraca odrzuconą jako wybraną (T14: 200 → accepted). Wygląda na zamierzone.
- **Ten sam numer V-Tools na dwóch szansach** nie jest wykrywany (unikalność tylko w obrębie szansy), więc mogą
  powstać dwa zlecenia z tym samym `vtools_offer_number`. Nie testowane jako błąd.
- **Wyścig:** obsługa POST czyta szansę (`assertLeadOpen`) przed `await` na body. Teoretycznie wygrana w tym oknie
  pozwoliłaby dopisać ofertę do zamkniętej szansy. better-sqlite3 jest synchroniczny, więc okno to tylko parsowanie
  JSON. Nieodtworzone.
- **Dokumentacja nieaktualna:** `docs/PROJEKTY-LISTA-PORZADKI.md` („Czego nie zrobiono”) mówi, że
  `createProjectForLead` nie ustawia `updated_by`. Kod już to robi (`src/lib/lead-projects.ts:326`).

## Sprawdzone i czyste
**V-Tools**
- Uprawnienia: konto tylko do odczytu (`handlowy/leady: view`) → 403 na POST/PUT/choose/DELETE. Cudza szansa → 404
  (test autora). Szansa w koszu → 404 na wszystkich trasach. Przegrana → 409 `LEAD_CLOSED` na wszystkich zapisach.
  Wygrana (zlecenie i odnowienie bez zlecenia) → 409.
- Walidacja: ujemne i `-0`, `NaN`/`Infinity`/`true`/`[5]`/`"1e3"`/`"1.234,56"`/same spacje → 400. `1e3` jako liczba,
  `"12,345"` → 12,35, sufit 1 mln abonamentu i 10 mln wdrożenia, kwoty < 1 gr → „bez kwot”. Umowa 0/−1/121/12,5 → 400,
  `"12"` → 12. Kamery −1/10001 → 400, `""` → null. Daty: przyszła, < 2000, `20261128`, z godziną → 400, ze spacjami
  → przycinane. Numer: same spacje/nbsp → 400, 60/61 znaków. Opis: liczba / 501 znaków → 400.
- Wybór: jedna wybrana (druga wraca na „wysłana”); dwa równoczesne `choose` → spójny stan i kwota ostatniej.
  Zaakceptowana CRM blokuje wybór (akceptacja CRM z modułu Ofert przy szansie i tak jest zablokowana — `WIN_FROM_LEAD`,
  więc dwie zaakceptowane naraz nie powstaną).
- Kwoty szansy: przy dodaniu, zmianie, wyborze, odrzuceniu i usunięciu. L9 (powrót do kwoty sprzed oferty: 300/1000)
  działa.
- Auto-przejście: nowy → oferta, a szansa na „negocjacje” nie cofa się po dodaniu kolejnej oferty.
- Wygrana: z V-Tools w trybie zlecenia (numer w `orders.vtools_offer_number`, kwoty, kamery, `isCameraInstallation`)
  i w trybie odnowienia (zmiana warunków na obiekcie, oferta → accepted, wpis „won” z numerem). Ujemne id trafia tylko
  do `externalOfferById`; dodatnie i ujemne są rozdzielone w `buildWinContext`; `offerId=0`/`-0` → 400. Front
  (`?win=`) przyjmuje tylko id > 0.
- Wyłącznik: dodawanie blokowane, istniejące dalej liczą się w prefillu wygranej (T19).

**Projekty**
- Konflikty wersji: zdjęcia i plany nie zmieniają `dataVersion`. `/version` przelicza z kolumny `data`, a zapis z bazą
  sprzed zdjęcia → 200.
- `PUT /:id` bez zmian (także nazwa z odstępami) → bez śladu. Konto z `view` → 403, bez dotykania autorstwa.
- Tryb szansy: handlowiec nie widzi projektów cudzych szans.
- Lista: 3 zapytania zbiorcze w `listExtras` (bez N+1); 20× lista z 18 projektami ≈ 43 ms. Usunięty użytkownik → `null`.
- Ścieżki zapisu z `src/lib/lead-projects.ts` / `src/routes/lead-projects.ts`: projekt zakłada tylko
  `createProjectForLead` (ustawia `updated_by`). Prośba / oferta z projektu nie zmieniają wiersza projektu, a
  podpięcie z prośby ustawia autora (test autora).

---

## Naprawy (2026-11-28)

Wszystkie 7 błędów naprawione; do każdego dopisany przypadek testowy (`scripts/test-lead-external-offer.ts`
sekcja 10 — V1–V3, `scripts/test-monitoring-authorship.ts` — P1–P4).

- **V1** (`src/routes/lead-external-offers.ts`, `PUT`): lista zmian liczona PRZED zapisem z wiersza scalonego
  (`{...before, ...input, status}`); pusta → 200 z bieżącym wierszem, bez UPDATE, bez wpisu na osi czasu, bez `touchLead`
  i bez przeliczenia kwot. Numer z odstępami, kwota `"300,00"`, opis ze spacją na końcu = brak zmiany.
- **V2**: `cleanOfferNumber` (NFC, usuwa U+200B–U+200D, U+2060, U+FEFF, U+00AD i znaki sterujące, każdy odstęp łącznie
  z NBSP → spacja, redukcja spacji) — tym oczyszczonym numerem jest też ZAPISYWANY numer (numer z samych znaków
  niewidocznych → 400). Duplikat sprawdzany w JS: `offerNumberKey` = oczyszczony + NFKC + `toLocaleLowerCase("pl")`
  na liście numerów szansy (zamiast `lower()` w SQLite). Postać rozłożona (Z + kropka łącząca) = Ż. Zmiana wielkości
  liter własnego numeru nie jest duplikatem.
- **V3** (`src/routes/leads.ts`): `buildWinContext` liczy `setupNoteLine` = „Wdrożenie wg oferty <etykieta>: 12 500,00 zł
  netto” (V-Tools: `setupNet`, etykieta „V-Tools nr …”; CRM: `totals.oneTimePayable`, etykieta „nr OF/…”), tylko gdy kwota
  ≥ 0,005 zł. Linia jest w prefillu uwag (arkusz ją pokazuje), a `POST /win` po scaleniu z body woła `withSetupLine` —
  dopisuje ją, gdy jej brak w uwagach (porównanie linii po zredukowaniu odstępów), więc nie dubluje się przy uwagach
  z prefillu, ponownym zapisie ani przy uwagach wpisanych od nowa. Separator tysięcy: zwykła spacja (pl-PL daje NBSP).
  Mail ze zlecenia: uwagi wielolinijkowe już obsługiwane (`<br>` w HTML); `test-order-mail` bez zmian zielony. Zapis
  linii także wtedy, gdy handlowiec wyczyścił ją w arkuszu — decyzja: kwota z wybranej oferty ma być na zleceniu.
  Uwaga: oferta CRM i tak tworzy szkic WZ z pozycji jednorazowych — linia w uwagach to informacja, nie dubel dokumentu.
- **P1** (`src/routes/monitoring.ts`, `PUT /:id`): oferta porównywana po normalizacji `parseOffer` (`''`/`null`/brak pola
  = `DEFAULT_OFFER`); równa → pole wypada z `updates`, więc „Generuj ofertę” / „Pobierz HTML” bez edycji nic nie
  zapisuje. Front (`MonitoringOfferDialog`) bez zmian. Wyczyszczenie pola z wartością domyślną (np. `kicker: ""`) dalej
  jest zmianą.
- **P2**: `PUT /photos/:id` i `PUT /overlays/:id` czytają wiersz przed zapisem; brak różnicy → 200 bez UPDATE.
  **Decyzja co do widoczności planu:** designer przy kliknięciu „oczka” i suwaku przezroczystości wysyła `PUT` z `visible`
  / `opacity` — to są kolumny WSPÓLNEGO wiersza planu (wszyscy widzą ukryty plan), ale nie zmieniają treści projektu
  (położenia, skali, obrazu). Zapisujemy je jak dotąd, tylko bez `touchProject` (zbiór `OVERLAY_VIEW_FIELDS`). Zmiana
  mieszana (np. `visible` + `name`) ustawia autora. `locked` i `sortOrder` liczą się jako edycja (świadome ustawienia).
- **P3**: bez migracji — `lastDataSave` (pamięć procesu) zapisywane w `PUT /:id/data`; `GET /:id` zwraca `dataSavedAt` /
  `dataSavedByName` tylko gdy czas znacznika = bieżące `updated_at` (ostatnie dotknięcie było zapisem stanu). Po
  późniejszym zdjęciu/planie/zmianie metadanych albo po restarcie serwera → `null`, a designer pokazuje „Wczytano zmiany
  innej osoby.” bez godziny i nazwiska (godzina z `updated_at` też była czasem zdjęcia). `designer.html`: 3 punktowe
  zmiany (2 toasty + godzina w oknie kolizji). `updatedByName` zostaje w odpowiedzi (zgodność).
- **P4**: `listExtras` — szansa w koszu → `{id, title: "Szansa usunięta", clientName: null, deleted: true}` (front dopisuje
  „(w koszu)”, wyszukiwarka nie znajdzie po starym tytule). Tytuł i klient żywej szansy dla kont bez kluczy handlowych
  ZOSTAJĄ — świadoma decyzja zapisana w `docs/PROJEKTY-LISTA-PORZADKI.md`.
- **Dokumentacja:** w `PROJEKTY-LISTA-PORZADKI.md` usunięte nieaktualne zdanie o `createProjectForLead` (ustawia
  `updated_by`), opisane P1–P4.

**Weryfikacja:** `tsc` backend i front 0 błędów. Na kopii: test-lead-external-offer 107 OK, test-monitoring-authorship 42,
test-leads 147, test-lead-order 74, test-offers 269, test-order-mail 105, test-pipeline-faza3 196,
test-monitoring-object-link 22, test-monitoring-plan-images 17, test-bughunt-11-d3 62, -t1 51, -t2 77, -l 102 — 0 FAIL.
Istniejące przypadki zmienione świadomie: „PUT /overlays opacity → updated_by” → teraz obrót (przezroczystość nie jest
edycją); „PUT oferty `{title}`” (pole spoza `DEFAULT_OFFER`, po normalizacji = brak zmiany) → realne pole `summary`.

**Nie naprawiono / otwarte:** uwagi z sekcji „Uwagi i hipotezy” (wyłącznik a PUT numeru, ten sam numer V-Tools na dwóch
szansach, wyścig POST) — poza zakresem, do decyzji właściciela. Wersja tekstowa maila ze zlecenia wcina tylko pierwszą
linię uwag (kosmetyka, istniała wcześniej przy wielolinijkowych uwagach). Znacznik P3 nie przetrwa restartu serwera
(wtedy komunikat bez nazwiska — zgodnie z zasadą „lepiej brak niż błędne”); pełne rozwiązanie = kolumny
`data_updated_by/_at` (migracja).
