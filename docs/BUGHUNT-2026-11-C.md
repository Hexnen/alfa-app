# BUGHUNT 2026-11 — rewir C: obszary techników (backend + formularz + mapa)

Data: 2026-11-04. Zakres: `src/routes/technicians.ts`, `src/lib/voivodeships.ts`, `src/lib/geo.ts` (`reverseDetails`),
migracja `0122_technician_areas.sql`, `frontend/src/lib/voivodeships.ts`, `frontend/src/components/technicians/*`,
`TechnicianForm.tsx`, fragmenty `Technical.tsx`. Kontrakt: `docs/TECHNICY-ZAKRES.md`. Bez zmian w kodzie.

**Jak sprawdzane**
- Backend: `app.request()` na kopii bazy (`scripts/test-on-copy.ts`, Node 22), Nominatim przez `setGeoFetch` (mock, zero sieci).
  Skrypty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/91bc29fc-ddbd-45ff-9073-d7d7fed0e8ad/scratchpad/bh/bh-c.mts`
  (walidacja, PUT, reverse/geocode, cache) i `bh-c2.mts` (kolejka geokodera). Uruchomienie:
  `npx tsx scripts/test-on-copy.ts <ścieżka>.mts` (pliki `.mts` z importami absolutnymi — poza repo `.ts` idzie jako CJS).
- Frontend: headless Chromium (playwright, `LD_LIBRARY_PATH=/config/libs`, `FONTCONFIG_FILE=/config/pwenv/etc/fonts/fonts.conf`)
  na dev-froncie :4000, **całe `/api/**` przechwycone `page.route`** (backend 4001 i prawdziwa baza nietknięte); skrypt `ui.mjs`
  w tym samym katalogu. Pułapka mocka: `/realizations/summary` musi zwrócić `data: null`, inaczej strona pada na `summary.counts`.
- Point-in-polygon: skrypt `pip.mts` (27 punktów granicznych/nadmorskich + siatka 0,02° po całej Polsce).

## Zarzuty

### C1 — Ręczne zaznaczenie województwa nadpisywane przez spóźniony geokoder (ŚREDNIA)
`TechnicianAreaField.autoRegion` sprawdza `touched` z domknięcia renderu, w którym kliknięto „Ustaw”. Gdy użytkownik
w czasie trwania geokodowania kliknie województwo (`touched` → true w stanie), odpowiedź geokodera i tak wykonuje
`onChange({ regions: [kod] })` — **zastępuje** całe ręczne zaznaczenie województwem bazy. To samo dotyczy `placePin`
(reverse z serwera trwa ≥1 s przez kolejkę Nominatim, więc okno jest realne).
Dowód (UI, geokoder „Kielce” z opóźnieniem 1,5 s): nowy technik → „Kielce” → Ustaw → po 200 ms klik `tech-region-pomorskie`
→ licznik „1 z 16” (pomorskie) → po odpowiedzi zaznaczone jest wyłącznie `świętokrzyskie`, pomorskie zniknęło.
Kontrakt: „pola ręczne zawsze wygrywają” — złamany.

### C2 — Wyścig dwóch geokodowań miasta: wygrywa starsze zapytanie (ŚREDNIA)
Przycisk „Ustaw” jest `disabled` w trakcie, ale **Enter w polu** woła `searchCity()` bez sprawdzenia `geoBusy`, a
`searchCity` nie ma licznika sekwencji (w przeciwieństwie do `placePin`/`pinSeq`). Spóźniona odpowiedź starego zapytania
nadpisuje bazę, pole tekstowe i auto-województwo.
Dowód (UI): „Kielce” + Enter (odpowiedź 1,5 s), po 100 ms „Gdańsk” + Enter (0,2 s). Po 0,6 s: „Baza: Gdańsk (miasto)”;
po 2,4 s: „Baza: Kielce (miasto)”, pole = „Kielce”, województwo = świętokrzyskie. Użytkownik, który zdążył zobaczyć Gdańsk,
zapisze technika w Kielcach. Dodatkowo `geoBusy` gaśnie po pierwszej odpowiedzi, choć druga jeszcze trwa.

### C3 — `/technicians/geocode` i `/reverse`: brak limitu, pudła nie są cache'owane, wspólna kolejka 1 req/s (ŚREDNIA)
Oba endpointy są dostępne dla każdego z `technical/kalendarz: view` (także bez dostępu do Techników — zgodne z routerem,
ale to GET z efektem ubocznym: ruch do Nominatim + zapis `geo_cache`). Nie ma `createRateLimiter` (jest w repo, używany
w `plugin.ts`/`auth.ts`). Pudło `geocode()` nie trafia do cache, a zapytanie z „ul.” i kodem pocztowym to 3 warianty
= 3 wywołania sieci; `/reverse` przyjmuje dowolny punkt na świecie (każdy nowy punkt = nowe wywołanie, nowy wiersz cache).
Wszystko idzie przez **globalną** kolejkę `throttled()` wspólną z dystansami kalendarza, mini-mapami linków, OSRM.
Dowód (`bh-c.mts`/`bh-c2.mts`, mock fetch):
- `GET /geocode?q=ul. Brak 1, 00-001 Nigdzie BHC` → 404, **3 wywołania sieci, 3,0 s**; drugi raz to samo → znowu 3 wywołania.
- 5× `/reverse` równolegle z konta „kalendarz: view”, punkty na Atlantyku → 5× 200, 5 wywołań sieci, 5,0 s.
- 4 równoległe pudła `/geocode` → zwykłe `geocode()` innego modułu czeka **3,96 s** (liniowo: N zapytań = N sekund opóźnienia
  dla całej aplikacji; przy ToS Nominatim możliwa też blokada IP serwera).

### C4 — Etykieta bazy z geokodera = numer domu, gdy wpisano adres (NISKA–ŚREDNIA)
`shortLabel()` bierze pierwszy człon `display_name`. Dla adresu Nominatim zaczyna od numeru domu.
Dowód: mock `display_name: "12, Sienkiewicza, Śródmieście, Kielce, województwo świętokrzyskie, …"` →
`GET /geocode?q=Sienkiewicza 12, Kielce` → `{ label: "12", … }`. Front wstawia to jako `baseLabel` i do pola miasta;
w kolumnie „Obszar”, na mapie techników i w panelu wyboru technika baza nazywa się „12”.
Pole jest opisane jako miasto, ale nic nie blokuje wpisania adresu (a geocode z `countrycodes=pl` je znajduje).

### C5 — Usunięcie bazy zostawia auto-województwo z podpisem „(województwo bazy)” (NISKA)
`clearBase()` zeruje `base*`, ale nie regiony ani nie ustawia `touched`. Dowód (UI): „Gdańsk” → „1 z 16 (województwo bazy)”
→ „×” przy bazie → nadal „1 z 16 (województwo bazy)”, choć bazy nie ma; zapis da technika bez bazy z pomorskim.
Ten sam mechanizm (wniosek z kodu `autoRegion`: przy `code == null` nic nie robi): nowa baza poza Polską / na morzu
(PIP → null, reverse bez `state`) zostawia województwo POPRZEDNIEJ bazy z tym samym podpisem.
Backend: `baseKind: null` też nie czyści regionów (`PUT bez bazy -> regions` = `["świętokrzyskie"]`) — to raczej zamierzone.

### C6 — Częściowa aktualizacja bazy w PUT kasuje całą bazę (NISKA, tylko API)
Baza liczy się jako „podana”, gdy w body jest KTÓRYKOLWIEK z `baseKind/baseLabel/baseLat/baseLng`; brak `baseKind`
traktowany jest jak „bez bazy”. Dowód: `PUT {lastName, baseLabel:"Kielce-centrum"}` → `baseKind/baseLabel/baseLat = null`;
`PUT {lastName, baseLat: 50.9}` → baza skasowana. Obecny front wysyła komplet, więc dziś nie boli; kłóci się z deklarowaną
semantyką „pominięte pola zostają”. Raczej 400 („podaj baseKind”) niż ciche skasowanie.

### C7 — `optNumber` przyjmuje spacje jako 0 i zapis szesnastkowy (NISKA)
`Number(" ")` = 0, `Number("0x32")` = 50. Dowód: `PUT baseLat=" "` → 200, `baseLat: 0`; `"\t"` → 0; `"0x32"` → 50;
`GET /reverse?lat=%20&lng=%20` → 200 + wywołanie Nominatim dla (0,0); `lat=0x32&lng=0x14` → 200.
Przy okazji: baza (0,0) albo Sydney (`-33.9, 151.2`) z województwem mazowieckim przechodzą — brak sprawdzenia
„w okolicy Polski” (kontrakt wymaga tylko zakresów ±90/±180, więc to raczej uwaga niż błąd).

## Sprawdzone, bez zarzutu
- Migracja 0122 na kopii z 8 istniejącymi technikami: wszyscy `regions='[]'`, `base_kind NULL`; `when` 1789300029000 > 0121.
- `parseRegions`: `null`→`[]`, string/obiekt → 400, liczba w tablicy → 400, duplikaty i warianty („Mazowieckie”, „ województwo
  mazowieckie ”, „woj. śląskie”, „MAZOWIECKIE”) normalizowane i zdejmowane. `regionsFromDb` odrzuca śmieci (`"xx"`, `"Śląskie"`,
  `'null'`) bez wybuchu. `true`/`[50]`/`"Infinity"` jako lat → 400; `"50,5"` → 50.5.
- Uprawnienia: PUT z `kalendarz: view` → 403.
- Cache `rev:`: stary wpis bez `state` + brak sieci → stara etykieta, `voivodeship: null`, bez błędu; odpowiedź bez `state` → null.
- Point-in-polygon: Hel, Jastarnia, Krynica Morska, Świnoujście, Międzyzdroje, Łeba, Ustka, Westerplatte, Sopot, Zakopane,
  Terespol, Słubice, Zgorzelec, Cieszyn, Sejny, Ustrzyki Górne, Częstochowa, Sosnowiec, Jaworzno — poprawnie; Bałtyk i Frankfurt
  (Oder) → null. Siatka 141 360 punktów: 0 nakładań, 1 „dziura” (50.44, 16.90 — granica z Czechami, prawdopodobnie realna geografia).
- Wyciek stanu formularza: edycja A (2 województwa) → zamknij → „Dodaj technika” = „brak”, bez bazy (`key` + warunkowy render).
- Leaflet: 5× przełączenie Lista ↔ Mapa techników → 1 `.leaflet-container` w DOM, zero błędów konsoli.

## Poza rewirem (do wiadomości)
- PUT technika (przed tą zmianą też) resetuje pominięte pola podstawowe: `PUT {lastName}` → `phone ""`, `notes ""`,
  **`active: true`** (archiwalny technik wraca do aktywnych). Kontrastuje z nową semantyką pól obszaru.
- `GET /technicians` (czytelny z `kalendarz: view`) oddaje dokładne współrzędne pinezki bazy — jeśli baza = adres domowy
  technika, widzi go każdy z dostępem do kalendarza.

## Raport C-fix (2026-11-04)

**Pliki:** `src/routes/technicians.ts`, `frontend/src/components/technicians/area-controller.ts` (nowy, czysta logika bez
importów — testowalna z `tsx`), `frontend/src/components/technicians/TechnicianAreaField.tsx`, `scripts/test-technician-areas.ts`.
`src/lib/geo.ts`, `src/lib/voivodeships.ts`, `TechnicianForm.tsx`, `TechniciansMap.tsx`, `frontend/src/lib/voivodeships.ts`
bez zmian (kolejka `throttled()` i `/company/travel` nietknięte).

- **C1/C2/C5 (front):** cała logika bazy przeniesiona do `createAreaController` (komponent trzyma go w `useState`, najnowszy
  `onChange` podaje efektem przez `setOnChange` — reguła `react-hooks/refs`). Jeden licznik sekwencji dla miasta, pinezki i
  usunięcia bazy: spóźniona odpowiedź starszej operacji nic nie zmienia, `busy` gasi tylko najnowsza operacja (pinezka/usunięcie
  gaszą od razu). `touched` jest zmienną kontrolera czytaną w chwili odpowiedzi (po `findVoivodeship` też), więc ręczny klik
  w trakcie geokodowania wygrywa. Enter respektuje „zajęty”/puste pole jak przycisk; drugie wyszukiwanie w trakcie pierwszego
  jest ignorowane. Dopóki zaznaczenie jest automatyczne: usunięcie bazy czyści województwa, baza bez województwa (poza PL)
  ustawia `[]` zamiast zostawiać województwo poprzedniej bazy. Ręczne/zapisane zaznaczenie nigdy nie jest ruszane.
- **C3 (backend, tylko trasy techników):** limit `GEO_LIMIT_PER_MIN = 30`/min na użytkownika (wspólny dla `/geocode` i
  `/reverse`, klucz `u:<id>`, awaryjnie IP) → 429; globalny sufit `GEO_MAX_IN_FLIGHT = 2` równoległych zapytań tych tras
  w procesie → 429 „Geokoder jest zajęty” (inne moduły czekają w kolejce najwyżej na 2 zapytania techników); pudła geokodera
  w pamięci na 10 min (maks. 500 kluczy, bez zapisu do `geo_cache`); `/reverse` poza ramką ~Polski (48,5–55,5 / 13,5–24,7)
  oddaje `{label:null, voivodeship:null}` bez sieci i bez wiersza cache. `resetTechnicianGeoLimits()` dla testów.
- **C4:** `baseLabelFromDisplay` — gdy pierwszy człon `display_name` to numer domu: „Ulica Nr, Miejscowość” (miejscowość = człon
  przed gminą/powiatem/województwem/kodem); miejscowość jak dotąd pierwszym członem.
- **C6:** PUT/POST z którymkolwiek `base*` bez klucza `baseKind` → 400 („Zmiana bazy wymaga pola baseKind …”), baza nietknięta.
  Jawne `baseKind: null` nadal kasuje bazę.
- **C7:** `optNumber` przyjmuje tekst tylko jako `^[+-]?\d+([.,]\d+)?$` po trim (spacje/tab/„0x32”/„1e2”/„50.” → 400), także
  w `/reverse` (bez wywołania sieci). „50,5” dalej działa. Uwaga „baza (0,0)/Sydney przechodzi w PUT” — bez zmian (kontrakt ±90/±180).

**Asercje** (`scripts/test-technician-areas.ts`, 66 OK): C7 ×8, C6 ×2, C4 ×2, C3 ×4 (cache pudła 3→0 wywołań, reverse
Atlantyk bez sieci, sufit 2 + 429, limit 30/min i brak wpływu na innego użytkownika), C1 ×3, C2 ×4, C5 ×5 (kontroler na
odroczonych promise'ach).

**Weryfikacja:** Node 22 — `test-on-copy test-technician-areas.ts` i `test-technik-perms.ts` OK; `tsc` backend i `tsc -b`
frontend czysto; `eslint` `components/technicians/`, `TechnicianForm.tsx`, `lib/voivodeships.ts` czysto; `vite build` OK.
Bez testu w przeglądarce (logika formularza pokryta testem kontrolera).

**Decyzje dla użytkownika (poza rewirem, NIE naprawiane):**
1. `PUT /technicians/:id` bez `active` reaktywuje archiwalnego technika (`active: true`), a pominięte `phone/notes/…` zeruje —
   czy PUT ma być „pełny” (jak dziś), czy pominięte pola mają zostawać (jak pola obszaru)?
2. `GET /technicians` z samym `technical/kalendarz: view` oddaje dokładne współrzędne bazy (pinezka = może być adres domowy) —
   czy dla „tylko kalendarz” zaokrąglać/ukrywać `baseLat/baseLng`, czy zostawić (zasięg w kalendarzu liczy z nich dystans)?
