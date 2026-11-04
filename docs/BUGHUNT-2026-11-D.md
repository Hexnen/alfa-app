# Bughunt 2026-11-D — wybór techników wg zasięgu (kalendarz techniczny)

Rewir: `frontend/src/lib/technician-range.ts`, `use-technician-range.ts`,
`components/calendar/TechnicianPickerDialog.tsx`, `TechnicianRangeMap.tsx`, sekcja „Kto”
w `CalendarEventDialog.tsx`, `scripts/test-technician-range.ts`. Bez napraw — same zarzuty.

Dowody:
- czyste funkcje: `scratchpad/bhd-probe.mts`, `scratchpad/bhd-pip-db.mts` (tsx, Node 22; PIP po wszystkich obiektach z kopii bazy, kopia usunięta);
- UI: `scratchpad/bhd-shots.mjs` (Playwright na dev 4000/4001, token `bhdhuntQ7` — usunięty; technicy 8/9/10 chwilowo ustawieni przez PUT i przywróceni, obszar = jak przed testem; **zmienił się tylko `updated_at`** tych trzech wierszy — ten sam efekt co skrypty Etapu 2). Zrzuty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/91bc29fc-ddbd-45ff-9073-d7d7fed0e8ad/scratchpad/bhd-out/*.png`.
- `scripts/test-technician-range.ts` — 26 OK.

Ścieżka scratchpadu: `/tmp/claude-1000/-config-workspace-programming-alfa-app/91bc29fc-ddbd-45ff-9073-d7d7fed0e8ad/scratchpad/`.

## D1 — WYSOKA: po wdrożeniu (nikt nie ma obszaru) sekcja „Kto” znika dla prawie każdego obiektu
**Zarzut.** Na dziś wszyscy technicy w bazie mają `base_* = NULL, regions = '[]'` (8/8). 336 z 382 obiektów ma
współrzędne, biuro ma `office_lat/lng`, `km_source = route` → `travel.to` jest prawie zawsze → `range.target` ≠ null.
Każdy technik ma `noArea` → `rangeCount = 0` → gałąź `range.target && rangeCount === 0 && rangeExtraSelected === 0`
**zastępuje całą listę chipów** komunikatem „Nikt nie ma tego obiektu w swoim obszarze — wybierz z pełnej listy przez
„Więcej…””. Dodanie technika do wydarzenia z obiektem wymaga od razu modala, a w modalu filtr „Tylko w zasięgu”
domyślnie włączony daje pustą listę („Nikt nie ma… odznacz „Tylko w zasięgu””) — trzy kliknięcia zamiast jednego.
Przy edycji wydarzenia z przypisanymi widać tylko już wybranych. Kontrakt mówił „obiekt bez współrzędnych → jak
dotąd”, ale nie przewidział stanu „nikt nie ma obszaru” — w praktyce to stan produkcji w dniu wdrożenia i dla każdego
nowego technika bez obszaru.
**Dowód.** `bhd-shots.mjs` scenariusz A (dane bez zmian): `W zasięgu obiektu (woj. mazowieckie): 0 z 3 … Nikt nie
ma…`, `chips: 0`; lista w panelu: „Nikt nie ma tego obiektu w zasięgu — odznacz…”. Zrzuty `A-kto-bez-obszarow.png`,
`A-wiecej-pusto.png`.
**Sugestia (do decyzji):** zawężać dopiero, gdy choć jeden aktywny technik ma obszar; albo pokazywać resztę pod
zwijanym „Pozostali (N)” zamiast ukrywać.

## D2 — ŚREDNIA: w panelu z wyłączonym filtrem technicy spoza zasięgu stoją nad technikami w zasięgu
**Zarzut.** `compareByDistance` sortuje wyłącznie po dystansie, technicy bez bazy na końcu — bez względu na `inRange`.
Technik z województwem obiektu, ale bez bazy (w zasięgu) ląduje pod technikiem z Gdańska ~371 km „spoza województw”.
To samo `rankTechnicians` decyduje o kolejności chipów (tam filtr ukrywa spoza zasięgu, ale „wybrany spoza” też
wskakuje przed w zasięgu bez bazy).
**Dowód.** `bhd-shots.mjs` B: „Dominik Jaworski ~68 km woj. mazowieckie | Wojtek Brodzicki ~371 km spoza
województw | Mikołaj Sajdak — woj. mazowieckie”. `bhd-probe.mts`: `rank: Bbb:false:410 | Aaa:false | RegNoBase:true`.
Kontrakt mówi „sort po odległości”, więc to luka kontraktu, nie implementacji — ale wynik jest mylący.

## D3 — NISKA/ŚREDNIA: „Zastosuj” bez zmian brudzi formularz (fałszywe „niezapisane zmiany”)
**Zarzut.** `onApply` przestawia `assigneeIds` w kolejność dystansu (`order` z `range.ranked` + reszta).
`dirty` = `JSON.stringify(form) !== JSON.stringify(initialRef.current)` — porównanie zależne od kolejności. Otwarcie
„Więcej…” w edytowanym wydarzeniu z ≥2 technikami w innej kolejności niż dystansowa i „Zastosuj” bez żadnej zmiany
→ dialog brudny (nagłówek „· niezapisane zmiany”, pytanie przy zamykaniu, panel kalendarza nie podmieni wydarzenia
z live SSE, bo `onDirtyChange(true)`). „Anuluj” — OK, nic nie mutuje (sprawdzone: zaznaczenie w pickerze + Anuluj →
0 zaznaczonych chipów).
**Dowód.** Z kodu (`TechnicianPickerDialog.tsx`, handler `tech-picker-apply`; `CalendarEventDialog.tsx` ~l. 2103);
nie odpalane w UI na prawdziwym wydarzeniu (wymagałoby zapisu wydarzenia w bazie dev).

## D4 — NISKA: obiekty na wybrzeżu/granicy bez województwa → technicy „tylko z województwami” wypadają
**Zarzut.** Uproszczony GeoJSON nie pokrywa części linii brzegowej/rzek granicznych; `findVoivodeship` → null →
z decyzji Raportu C o zasięgu decyduje sam dystans, więc technik z `regions=[pomorskie]` bez bazy nie jest w zasięgu
obiektu w porcie w Ustce. Dla obecnych 336 obiektów z bazy: **0 przypadków** (wszystkie trafiają w województwo).
**Dowód.** `bhd-probe.mts`: Ustka port (54.5911,16.8540) → null, Gubin nad Nysą (51.95,14.72) → null, Sopot molo →
null; centra miast (Ustka, Gubin, Sopot, Świnoujście, Hel, Międzyzdroje, Darłowo, Zgorzelec) → poprawnie.
`bhd-pip-db.mts`: `obiekty z coords: 336, bez województwa: 0`. Sugestia: fallback „najbliższy wielokąt ≤ ~2 km”.

## D5 — NISKA: obiekt bez współrzędnych i bez geokodu w cache nigdy nie dostaje zasięgu
**Zarzut.** `GET /company/travel` działa tylko z cache; przy braku wpisu zwraca `pending: true`, ale **nikt
w froncie nie woła `POST /travel/warm`** (grep `warm` po `frontend/src` — zero trafień poza nazwą województwa).
`useTravel` dopyta 2× i się poddaje → `travel.to` null → stara lista. Zgodne z kontraktem („jak dotąd”), ale
40 obiektów z adresem bez współrzędnych nigdy nie dostanie zasięgu z tego dialogu. Pre-existing (nie z Etapu 2).

## D6 — NISKA: kosmetyka granicy 100 km
`fmtRangeKm` zaokrągla, `≤` liczone na surowym float: 100.4 km → „~100 km · baza > 100 km” (sprzeczność w jednej
plakietce). Punkt dokładnie 100 km → 100.0000000004 → poza zasięgiem (pomijalne). Dowód: `bhd-probe.mts`.

## D7 — NISKA: a11y panelu
- Wiersz listy (`li` z `onClick` = podświetlenie) nie jest fokusowalny — szczegóły technika z klawiatury dostępne
  tylko przez checkbox (który przy okazji przełącza zaznaczenie).
- Tab po stopce wchodzi w mapę i w każdy z 16 wielokątów województw (`path` z tooltipem są tab-stopami Leafleta)
  przed pinezkami. Dowód: `A tab order: … BUTTON:Close | DIV:tech-range-map | path: | path: | path:`.
- Fokus startowy na szukajce — OK. Esc zamyka tylko panel, szuflada zostaje — OK.

## D8 — NISKA: `techPickerOpen` nie jest zerowany przy zniknięciu `range.target`
Picker jest renderowany pod `range.target &&`; gdy target zniknie przy otwartym panelu (zamknięcie dialogu z zewnątrz,
np. live/zapis), `techPickerOpen` zostaje `true` i panel wyskoczy sam przy następnym obiekcie ze współrzędnymi
w tej samej instancji. W praktyce panel modalny blokuje zmianę obiektu, a szuflada remountuje się po `dialogNonce`,
więc ścieżka wąska. Z kodu.

## Sprawdzone — bez zarzutu
- haversine: 0 dla tego samego punktu, antypody 20015 km, biegun, linia zmiany daty (22 km) — OK; brak zamiany lat/lng
  (`objectPoint` → `{lat,lng}`, PIP z zamienionymi współrzędnymi daje null — aplikacja podaje poprawnie).
- Technik z województwami a z bazą daleko (400 km) i województwem obiektu w zakresie → w zasięgu (zgodnie z regułą).
- Wyścig `useTravel`: wynik trzymany z `id` + `travel.objectId === form.objectId` — stara odpowiedź nie nadpisze nowej.
  `useTechnicianRange` trzyma województwo z kluczem punktu — bez migania poprzedniego.
- Wybrany technik spoza zasięgu po zmianie obiektu/zastosowaniu — chip zostaje z plakietką „spoza województw” i licznikiem
  „1 wybranych spoza zasięgu” (B po Zastosuj).
- Leaflet: 4× otwórz/zamknij → 0 `.leaflet-container` w DOM; StrictMode/odmontowanie przed załadowaniem obsłużone.
- Mobile 390 px: dialog mieści się (793/844), „Zastosuj” widoczne, kontener przewija się (683/581), wheel nad mapą
  przewija listę zamiast zoomować.
- `/calendar/conflicts` dzień→dzień+1: łapie wydarzenia godzinowe i całodniowe (koniec wyłączny); brak daty → zapytania nie ma.
- Kalendarz handlowy i podgląd: `rangeEnabled` wymaga `technical` + `!readOnly`; `getTechnicians` nie jest wołane.
- Zero błędów konsoli/pageerror w przebiegu.

## Raport D-fix — naprawy D1, D2, D3 + tanie NISKIE (2026-11-04)

Pliki: `frontend/src/lib/technician-range.ts`, `components/calendar/TechnicianPickerDialog.tsx`, punktowo
`components/CalendarEventDialog.tsx` (importy, `dirty`, reset `techPickerOpen`, chipy „Kto”, `onApply` pickera),
`scripts/test-technician-range.ts`. `use-technician-range.ts` i `TechnicianRangeMap.tsx` bez zmian (nie trzeba było).

- **D1** — nowe czyste funkcje `rangeListMode(ranked)` → `"range" | "no-area" | "none-in-range"`,
  `rangeFallbackText(mode)`, `visibleAssignees(list, ranked, selectedIds)`, `pickerDefaultOnlyInRange(ranked)`.
  Gdy nikt nie ma obszaru albo nikt nie jest w zasięgu: chipy = **wszyscy** (posortowani wg rankingu), w wierszu
  `cal-tech-range` dyskretne „· Nikt nie ma ustawionego obszaru — pokazuję wszystkich.” / „· Nikt nie ma tego obiektu
  w zasięgu — pokazuję wszystkich.” (`data-testid="cal-tech-fallback"`). Usunięty komunikat zastępujący chipy.
  W panelu filtr „Tylko w zasięgu” startuje wyłączony przy 0 w zasięgu (dalej przełączalny), obok ta sama informacja
  (`tech-picker-fallback`).
- **D2** — `compareByDistance`: najpierw `inRange`, potem reszta; w każdej grupie dystans rosnąco, bez bazy na końcu
  grupy, remis alfabetycznie. Chipy i lista panelu korzystają z tego samego porządku.
- **D3** — `sameIdSet`, `mergePickerSelection(current, selected, rankedIds)`: bez zmian zestawu zwraca **tę samą
  tablicę**; inaczej zostawieni w dotychczasowej kolejności, nowi doklejeni wg dystansu. `onApply` w dialogu nie
  woła `set` przy tym samym zbiorze; `dirty` porównuje `assigneeIds` jako zbiór (reszta formularza jak dotąd).
- **D6/plakietka** — `rangeBadgeParts(info, voiv)`: w zasięgu przez województwo km jako „baza ~371 km” obok
  „woj. X” (nie wygląda na „za daleko”); poza zasięgiem tuż za granicą (100.4 km) „>100 km · baza > 100 km”
  zamiast sprzecznego „~100 km”. `RangeBadge` używa tej funkcji.
- **D7 (część)** — wiersze listy w panelu `tabIndex=0`, `aria-current`, `focus-visible` ring; Enter = szczegóły,
  spacja = zaznacz (`pickerRowKeyAction`); checkbox w wierszu `tabIndex=-1` (jeden tab-stop na wiersz). Tab-stopy
  wielokątów Leafleta — nie ruszane.
- **D8** — `techPickerResetKey(eventId, open, hasTarget)`; zmiana klucza zeruje `techPickerOpen` w renderze
  (wzorzec „reset stanu przy zmianie propsa”, bez efektu).
- Pominięte zgodnie ze zleceniem: D4 (wybrzeże), D5 (`/travel/warm`).

**Weryfikacja:** `npx tsx scripts/test-technician-range.ts` — **57 OK** (było 26; nowe asercje D1/D2/D3/plakietka/
klawiatura/reset); `tsc -b` czysto; `eslint` 5 plików — tylko 3 błędy + 1 ostrzeżenie sprzed zmian
w `CalendarEventDialog.tsx` (l. 821, 1143, 1680, 2694); `vite build` OK. Przeglądarka (`scratchpad/bhd-fix-shots.mjs`,
token `bhdfixR4` usunięty, technicy 8/9/10 przywróceni — zmienił się tylko `updated_at`, zero błędów konsoli):
A (nikt bez obszaru) → 3 chipy + „pokazuję wszystkich”, filtr w panelu `unchecked`, lista pełna, Enter/spacja
działają, Tab z wiersza → następny wiersz; B (obszary jak w Etapie 2) → „2 z 3”, chipy Jaworski „baza ~68 km ·
woj. mazowieckie”, Sajdak; lista z wył. filtrem: Jaworski, Sajdak (w zasięgu bez bazy), potem Brodzicki ~371 km.
Zrzuty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/91bc29fc-ddbd-45ff-9073-d7d7fed0e8ad/scratchpad/bhd-fix-out/*.png`.
Bez commitu, bez wpisu w `updates.ts`.
