# BUGHUNT 2026-11 — fala 2, rewir E: poprawki C1–C7 (obszary techników)

Data: 2026-11-04. Zakres: poprawki z „Raport C-fix” w `docs/BUGHUNT-2026-11-C.md` —
`frontend/src/components/technicians/area-controller.ts`, `TechnicianAreaField.tsx`, `src/routes/technicians.ts`
(limity geokodera, cache pudeł, `optNumber`, `parseArea`, `baseLabelFromDisplay`), zgodność formularza z backendem.
Bez zmian w kodzie.

**Jak sprawdzane**
- Backend: `app.request()` na kopii bazy (`scripts/test-on-copy.ts`, Node 22), Nominatim mockowany przez `setGeoFetch`
  (opóźnienia sterowane w skrypcie). Skrypt:
  `/tmp/claude-1000/-config-workspace-programming-alfa-app/91bc29fc-ddbd-45ff-9073-d7d7fed0e8ad/scratchpad/bh-e/bh-e.mts`
  (`npx tsx scripts/test-on-copy.ts <ścieżka>`). Sprząta po sobie (prefiks `__BHE__`), a i tak chodzi na kopii.
- UI: headless Chromium na dev-froncie :4000, całe `/api/**` przechwycone `page.route` (prawdziwa baza i dane techników
  nietknięte). Skrypty `bh-e/ui-e.mjs` (F1, F2) i `bh-e/ui-e3.mjs` (F3) w tym samym katalogu.

## Zarzuty

### E1 — Globalny sufit 2 zapytań blokuje innych użytkowników, także trafienia w cache (ŚREDNIA)
`geoGate()` sprawdza `geoInFlight >= 2` PRZED cache'em (`geo_cache`, cache pudeł). Slot jest trzymany przez cały czas
`geocode()` — do 3 wariantów zapytania + ewentualny `reverseDetails`, każde ≥ 1 s w kolejce `throttled()`, a kolejka
jest wspólna, więc drugi slot czeka za pierwszym.
Dowód (`bh-e.mts`, E1/E2):
- A i B szukają nieistniejących miejscowości (mock 3 s na wywołanie) → sloty zajęte **4,0 s i 8,0 s**. W tym czasie
  użytkownik C pyta o miasto, które JEST w `geo_cache` (zero sieci potrzebne) → **429 „Geokoder jest zajęty”**; jego
  `/reverse` też 429.
- Inny moduł ma w kolejce 5 zapytań (`geo.geocode()` x5) → dwa `/reverse` techników trzymają sloty **6,0 s i 7,0 s**,
  trzeci użytkownik → 429.
Skutek: limit chroni kolejkę przed technikami, ale w praktyce „zajęty” dostaje każdy trzeci użytkownik, gdy dwóch innych
akurat ustawia bazę albo gdy kalendarz liczy dystanse — także dla zapytań, które nie potrzebują sieci. Sugestia (nie
naprawiane): cache (`geo_cache` / pudła) sprawdzać przed sufitem; sufit liczyć per użytkownik albo tylko na wywołania sieciowe.

### E2 — Jeden użytkownik: trzecie szybkie przeciągnięcie pinezki = 429, etykieta zostaje współrzędnymi bez komunikatu (NISKA)
Sufit 2 jest globalny, więc i jeden człowiek go osiąga (przeciąganie pinezki → `placePin` → `/reverse` za każdym
`dragend`). Front połyka błąd reverse (`catch {}`) i nie ponawia.
Dowód: 3 równoległe `/reverse` jednego użytkownika → `[200, 200, 429]` (E3). UI (`ui-e3.mjs`, reverse mockowany na 429):
klik na mapie w trybie pinezki → „Baza: 51.26191, 20.47852 (pinezka)”, `tech-base-error` brak, 1 wywołanie reverse;
zapis da `baseLabel` = współrzędne. Województwo dalej z PIP („1 z 16 (województwo bazy)”), więc szkoda kosmetyczna.

### E3 — Odbicia 429 „zajęty” zjadają limit 30/min (NISKA)
`geoLimiter.check()` liczy żądanie zanim sprawdzi sufit, cache pudeł i ramkę „poza Polską”. Dowód (E4): przy dwóch
wiszących zapytaniach 40 żądań użytkownika A dostało 429 „zajęty” (zero sieci), po zwolnieniu slotów kolejne
(trafienie w cache) → **429 „Za dużo zapytań do geokodera — spróbuj za minutę”**. Realnie wymaga wielokrotnego
ponawiania „Ustaw” przy zajętym geokoderze, ale łączy się z E1: im częściej „zajęty”, tym szybciej blokada na minutę.

### E4 — Enter w trakcie geokodowania: wpisane miasto po cichu ignorowane i nadpisane starym (NISKA–ŚREDNIA)
Poprawka C2 (ignorowanie drugiego wyszukiwania w trakcie pierwszego) usunęła wyścig, ale nie daje znaku, że Enter
nic nie zrobił, a odpowiedź pierwszego zapytania nadpisuje pole tekstowe (`onCityQuery(label)`).
Dowód (UI, `ui-e.mjs`, „Kielce” 1,5 s): „Kielce” + Enter → po 150 ms „Gdańsk” + Enter → pole = „Gdańsk” → po
odpowiedzi pole = **„Kielce”**, „Baza: Kielce (miasto)”, brak komunikatu. Użytkownik, który poprawił literówkę
w trakcie, musi zauważyć, że tekst mu się podmienił.

### E5 — Wpisane, ale nieustawione miasto: zapis bierze starą bazę (NISKA–ŚREDNIA, zgodność formularz↔backend)
Baza zmienia się wyłącznie po „Ustaw”/Enter; „Zapisz” nie ostrzega, że pole miasta różni się od bazy.
Dowód (UI, kontynuacja E4): w polu wpisane „Gdańsk” (bez „Ustaw”), „Zapisz” → body POST:
`baseKind: "city", baseLabel: "Kielce", baseLat: 50.8703, regions: ["świętokrzyskie"]`. Na ekranie przed zapisem pole
pokazuje „Gdańsk” (plakietka „Baza: Kielce” jest niżej). Istniało przed C-fix (raport B), ale E4 to pogłębia.
Zgodność pól: body zawsze zawiera komplet `baseKind/baseLabel/baseLat/baseLng/regions` (sprawdzone kluczami POST) — OK.

### E6 — Cache pudeł zapamiętuje odpowiedź-błąd Nominatima 200 `{error}` jako „nie znaleziono” na 10 min (NISKA)
`geocode()` traktuje 200 z nie-tablicą jako pudło (`rows = []`), a nowa trasa zapisuje je w `geoMisses`.
Dowód (E5): mock zwraca `200 {"error":"Unable to geocode (temporary)"}` → 404, potem Nominatim zdrowy → to samo zapytanie
**404 bez wywołania sieci** (calls2 = 0) przez 10 min. Błędy HTTP/sieci (502) nie są cache'owane — OK; ryzyko zależy od
tego, czy Nominatim faktycznie odpowiada 200 z obiektem błędu (zwykle 4xx/HTML), więc waga niska.

### E7 — `optNumber("1,000")` = 1 (NISKA, uwaga)
Przecinek dziesiętny jest celowo przyjmowany, więc „1,000” (separator tysięcy) daje 1. Dowód: `PUT baseLat:"1,000"` → 200,
`baseLat: 1`; `/reverse?lat=1,000&lng=20` → 200 `{label:null}` (ramka „poza PL” — bez sieci). Dla współrzędnych w Polsce
nieistotne; wpisuje to tylko API.

### E8 — `baseLabelFromDisplay`: numery domów spoza wzorca zostają jako etykieta (NISKA)
`HOUSE_NO_RE` = `^\d+[a-z]?(?:\s*[/-]\s*\d+[a-z]?)?$`. Dowód (E9):
- „12 A, Długa, Gdańsk, …” → **„12 A”**; „12–14, …” (półpauza) → **„12–14”**; „12;14, …” → **„12;14”**
  (OSM `addr:housenumber` bywa w tych postaciach);
- „12, gmina Morawica, powiat …” (dom bez ulicy i miejscowości w nazwie) → „12”;
- „Biedronka, 12, Długa, Gdańsk” (POI przed numerem) → „Biedronka”.
Poprawne: „12a/12/3 …” → „Długa 12a, Gdańsk”, „Bilcza 5” (wieś bez ulicy), „Rynek 7, Kraków”, „Aleja Jana Pawła II 3,
Warszawa”, „Polna 2, Polska Wieś” (`polska$` nie łapie „Polska Wieś”), miasto → pierwszy człon, pusty → fallback.
Zagraniczne („…, Deutschland” → „Hauptstraße 12, Deutschland”) nieosiągalne, bo `geocode` ma `countrycodes=pl`.

## Sprawdzone, bez zarzutu
- **C1/C2/C5 kontroler** (kod): jeden licznik `seq` dla miasta/pinezki/usunięcia; `touched` czytane po każdym `await`;
  `busy` gaszone tylko przez najnowszą operację; `clearBase` przy `!touched` → `regions: []`, przy ręcznym — zostają;
  baza bez województwa → `[]`. `TechnicianForm` używa funkcyjnego `setFormData(p => …)`, więc dwa `onChange` w jednym
  ticku (baza + regiony) się nie gubią mimo podmiany callbacku w efekcie.
- **Enter/disabled:** przycisk i Enter mają ten sam warunek (`geoBusy || !cityQuery.trim()`) plus `busy` w kontrolerze.
- **Licznik w toku:** `withGeoSlot` zwalnia w `finally` (`Math.max(0, …)`), reset w testach nie daje ujemnych wartości;
  limiter per użytkownik (klucz `u:<id>`, `auth.ts` ustawia `user`), mapa ograniczona `maxKeys: 2000`, okno stałe —
  licznik nie rośnie bez końca. Cache pudeł: twardy sufit 500, wygasa po 10 min, błędy sieci/HTTP nie są zapamiętywane.
- **Ścisłe liczby (C7):** 400 dla `"1e2"`, `[50]`, `{}`, `true`, `"NaN"`, `"Infinity"`, `"٥٠"`, `"50,5,5"`, `"50."`, `".5"`,
  400-cyfrowych (→ Infinity). Przyjęte: `"+50"`, `"-0"`, `"0050"`, JSON `1e1`/`1e2` (liczba, zakres pilnowany). Powtórzony
  parametr `lat` w `/reverse` — bierze pierwszy.
- **C6:** `baseKind` `["city"]`/`"CITY"` → 400; `""` = brak bazy; `baseLabel` liczba/spacje → `null`; `city` bez etykiety
  → 200 z `baseLabel: null`; `regions: null` → `[]` (zgodne z `parseRegions`).

## Poza rewirem
- `reverseTechnicianBase` wysyła `String(lat)` — dla |x| < 1e-6 byłoby „1e-7” → 400 z C7; w Polsce nieosiągalne.

## Raport E-fix (2026-11-04)

Pliki: `src/routes/technicians.ts`, `src/lib/geo.ts` (tylko dopisane), `frontend/src/components/technicians/area-controller.ts`,
`TechnicianAreaField.tsx`, `frontend/src/components/TechnicianForm.tsx`, `scripts/test-technician-areas.ts`.

- **E1** Cache przed sufitem. `/geocode`: najpierw `geocode(q, {cacheOnly})` + województwo z `display_name` albo z wpisu
  `rev:` (nowy `reverseDetailsCached()` w geo.ts — odróżnia „brak wpisu” od zapamiętanego „nic tam nie ma”), potem cache
  pudeł; dopiero zapytanie sieciowe przechodzi przez `geoGate` + `withGeoSlot`. `/reverse`: walidacja → ramka „poza PL” →
  `reverseDetailsCached` → bramka. `/travel` już miał komplet z `ttravel:` przed bramką — dopisana asercja przy zajętych
  slotach. Trafienia w cache nie zajmują slotu, nie liczą się do limitu i nie dostają 429.
- **E2** Kontroler: 429 → do `GEO_RETRIES = 2` ponowień (1,5 s, 3 s), przerywane, gdy przyszła nowsza operacja; dotyczy
  reverse i geocode. Reverse, który dalej pada (429 albo inny błąd) → komunikat `PIN_LABEL_FAILED` w `tech-base-error`
  („…zapiszemy współrzędne. Przesuń pinezkę, żeby spróbować ponownie.”); etykieta = współrzędne, województwo z PIP jak dotąd.
- **E3** `geoGate`: najpierw sufit równoległych („zajęty” — nic nie liczy), potem `geoLimiter.check()`.
- **E4** `searchCity` bez blokady `busy`: każde wyszukiwanie dostaje nowy `seq`, najnowsze wygrywa, starsza odpowiedź
  przepada (w obie strony kolejności). `onCityQuery(label, onlyIf)` — pole dostaje etykietę tylko, gdy nadal zawiera to, czego
  szukano; dopisany w trakcie tekst zostaje. Przycisk „Ustaw” i Enter działają też w trakcie (spinner zostaje).
- **E5** Wybrane: **ostrzeżenie i blokada zapisu** (prostsze niż geokodowanie przy zapisie — bez wyścigu stanu formularza
  z odpowiedzią geokodera i bez niespodziewanej zmiany województw). `pendingBaseWarning()` (czysta funkcja w kontrolerze):
  w trybie „Miasto” niepusty tekst ≠ etykieta bazy typu city (porównanie bez wielkości liter/spacji) albo trwające
  geokodowanie → ostrzeżenie. Pole pokazuje podpowiedź „Naciśnij Enter albo „Ustaw”…” (`tech-base-pending`), „Zapisz”
  nie wysyła, pokazuje komunikat (`tech-form-area-warning`) i ustawia fokus w polu miasta. Puste pole / tryb pinezki — bez
  ostrzeżenia (zostaje dotychczasowa baza).
- **E6** `GeocodeOptions.rejectMalformed` (nowa opcja, domyślnie off — istniejące wywołania bez zmian): 200 z nie-tablicą →
  błąd „nieprawidłowa odpowiedź”. Trasa `/geocode` używa jej w ścieżce sieciowej → 502, bez wpisu w cache pudeł.
- **E7** `DECIMAL_RE`: przecinek z dokładnie 3 cyframi („1,000”, „50,870”) → 400 (niejednoznaczny z separatorem tysięcy);
  „50,87”, „50,8703”, „1.000” przyjęte. Front wysyła liczby, więc dotyczy tylko API.
- **E8** `HOUSE_NO_RE` przyjmuje „12 A”, „12–14”/„12—14”, „12;14”, kilka członów; „1 Maja” dalej nie jest numerem. Numer +
  gmina/powiat → „12, gmina Morawica”; sam numer albo numer + kraj/kod → fallback (zapytanie). **Nie zmienione:** POI przed
  numerem („Biedronka, 12, Długa…” → „Biedronka”) — poza listą do naprawy.

**Testy** (`scripts/test-technician-areas.ts`, 21 nowych asercji E1–E8): cache geocode/reverse/poza PL/pudło przy
zajętych slotach i przy wyczerpanym limicie → bez 429 i bez sieci; 40× „zajęty” nie zjada limitu; travel z cache przy
zajętych slotach 200; 200 `{error}` → 502, następne zapytanie trafia; „1,000” w PUT/reverse → 400; etykiety E8; kontroler:
E4 (obie kolejności, dopisany tekst), E2 (ponowienie, komunikat, przerwanie przez nowszą pinezkę, geocode 429), E5.
Zmienione stare asercje: C2 „drugie wyszukiwanie nie startuje” → E4; C3 limit 30/min liczony na zapytaniach sieciowych
(trafienia w cache już się nie liczą).
Weryfikacja: `test-on-copy.ts test-technician-areas.ts` — wszystko OK (~1,5 min przez kolejkę 1 req/s); `test-technician-range`
101 OK; `test-technik-perms`, `test-geo`, `test-link-distances` OK; `tsc` backend i `tsc -b` czysto; eslint zmienionych plików
frontu czysto (backend nie ma konfiguracji eslint); `vite build` OK. Bez testu w przeglądarce.
