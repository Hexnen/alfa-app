# Kalendarz — porządki w pasku narzędzi, filtry pod jednym przyciskiem, filtr „Utworzył”

Zlecenie użytkownika (2026-12-04), dotyczy OBU kalendarzy (techniczny `/technical/kalendarz`
i handlowy `/handlowy/kalendarz`) — wspólny `frontend/src/components/calendar/CalendarPage.tsx`
sterowany `CalendarConfig`:

> w kalendarzu, w handlowym i w technicznym, schowaj filtry pod samym buttonem i pokazuj tylko
> faktycznie zastosowane filtry. dodaj też filtr Utworzył, żeby było wiadomo kto stworzył
> zdarzenie. Aktywność i Subskrybuj ukryj pod 3 pionowymi kropkami. poukładaj całą tą sekcję

## Kontrakt (desktop ≥768 px)

1. **Jeden przycisk „Filtry”** (ikona `Filter`, etykieta, licznik aktywnych w znaczku;
   `data-testid="filters-open"`). Klik otwiera panel (popover zakotwiczony pod przyciskiem,
   zamykany Esc / klikiem poza / ponownym klikiem) ze WSZYSTKIMI grupami filtrów, które dziś
   leżą luzem w pasku: typ, osoby (technicy/handlowcy), status, rozliczenie, protokół,
   realizacja, szansa (tylko tam, gdzie config je dziś pokazuje) + nowy „Utworzył”.
   W panelu stopka z „Wyczyść wszystko”. Luzem w pasku nie zostaje żadna kontrolka filtra.
2. **Pasek zastosowanych filtrów**: pod paskiem narzędzi (albo w jego drugim rzędzie) czipy
   WYŁĄCZNIE dla filtrów faktycznie ustawionych, np. `Typ: Serwis, Montaż ×`,
   `Utworzył: Jan Kowalski ×`. „×” zdejmuje ten jeden filtr, klik w czip otwiera panel.
   Na końcu „Wyczyść”. Gdy nic nie ustawione — rząd nie istnieje (zero pustego miejsca).
   `data-testid="filters-applied"`, czipy `filter-chip-<klucz>`.
3. **Filtr „Utworzył”** (`data-testid="filter-created-by"`): wielokrotny wybór osób.
   - Opcje = autorzy wydarzeń (`createdBy` + `createdByLabel` z `CalendarEvent`), z licznikiem
     wydarzeń w bieżącym zakresie; wybrana osoba nie znika z listy, gdy w zakresie nie ma jej
     wydarzeń. Wydarzenia bez autora (`createdBy == null`, np. z linku/automatu) — sprawdzić
     w kodzie, skąd się biorą, i dać im osobną pozycję, jeśli występują.
   - Filtrowanie po stronie klienta (jak status/rozliczenie) — chyba że backend ma już
     naturalne miejsce na parametr; nie zmieniać reguł widoczności działów (`calendar-scope`).
   - Zapamiętywany jak pozostałe filtry (localStorage `filters`) i w zapisanych zestawach
     (`CalendarFilterSetFilters.createdByIds: number[]`, opcjonalne — stare zestawy bez pola
     działają; backendowa walidacja zestawów musi pole przepuścić i zwrócić).
   - Wchodzi do `activeFilterCount` i `clearFilters`.
4. **„Kto utworzył” widoczne na wydarzeniu**: sprawdzić dymek kafelka i dialog wydarzenia —
   jeśli autora tam nie ma, dodać dyskretną linię „Utworzył: …” (dymek + dialog/szczegóły).
5. **Menu „⋮”** (`MoreVertical`, `data-testid="calendar-more"`): „Aktywność” i
   „Subskrybuj (ICS)” przestają być przyciskami — lądują w menu na końcu paska. Otwarty panel
   Aktywności ma być widoczny w menu (zaznaczenie) i zamykalny z samego panelu.
   Pomoc/legenda („?”) też może wejść do tego menu, jeśli to upraszcza pasek. Na mobile menu
   już istnieje — zmienić ikonę na pionowe kropki dla spójności.
6. **Układ paska** (jedna linia przy ~1280 px, sensowne zawijanie niżej), kolejność od lewej:
   nawigacja dat + tytuł · [widoki] [weekendy] [grupowanie tablicy, gdy tablica] ·
   [Filtry] [Zestawy] · na prawo: [Asystent] [Nowe wydarzenie] [⋮].
   Spójne wysokości (h-9), odstępy, wizualne grupy; nic nie skacze przy zmianie widoku.
   Wysokość paska nadal trafia do `--alfa-cal-toolbar-h` (sticky nagłówki listy).

## Mobile (<768 px)

Arkusz `FiltersSheet` zostaje — dochodzi w nim „Utworzył”; czipy zastosowanych filtrów
pokazać także na mobile (przewijane poziomo, jedna linia). Reszta gałęzi mobilnej bez zmian.

## Nie ruszać

Skróty klawiszowe, logika drag&drop (`eventReceive`), SSE, trasa, zasady widoczności działów.
Istniejące `data-testid` zachować tam, gdzie kontrolka przetrwała (testy/skrypty z nich korzystają).

## Weryfikacja

`npm run typecheck`/lint (wg AGENTS.md), istniejące skrypty testowe kalendarza, oraz zrzuty
z przeglądarki: oba kalendarze, desktop 1280 i 1440 + mobile 390, stany: bez filtrów,
z 3 filtrami (w tym Utworzył), otwarty panel, otwarte menu ⋮. Raport: dopisać sekcję
„Wykonanie” na dole tego pliku.

## Wykonanie (2026-12-04)

### Co zmienione
- **Nowy plik `frontend/src/components/calendar/CalendarFilterBar.tsx`**: `FiltersPopover` (przycisk
  „Filtry” `filters-open` z licznikiem + panel `filters-panel` w portalu, dwie kolumny: chipy | listy osób;
  stopka „Wyczyść wszystko” `filters-clear-all` + „Gotowe”; Esc / klik poza / ponowny klik zamyka, Esc i „×”
  oddają fokus przyciskowi; `role="dialog"`, `aria-expanded`), `AppliedFilters` (`filters-applied`, czipy
  `filter-chip-<klucz>` + `filter-chip-<klucz>-remove`, „Wyczyść” `filters-applied-clear`; klik w czip otwiera
  panel/arkusz), `CreatedByFilter` (`filter-created-by`, pozycje `filter-created-by-<id>`), `FilterGroup`.
- **`CalendarPage.tsx`**:
  - stan `createdByFilter` (Set id; `NO_AUTHOR_ID = 0` = wydarzenia bez autora) — filtrowanie po stronie
    klienta w `events`, w `activeFilterCount`, `clearFilters`, localStorage (`<prefix>.filters` →
    `createdByIds` + `createdByNames`), zestawach (`currentFilterState` / `applyFilterSet`);
  - `authorNames` (id → etykieta) zbierane przy każdym wczytaniu wydarzeń i trzymane w localStorage dla
    wybranych autorów — czip ma nazwę po F5 i w okresie, w którym ta osoba nic nie utworzyła;
  - opcje „Utworzył”: autorzy w bieżącym zakresie z licznikami, wybrani zostają (z zerem), „Bez autora (konto
    usunięte)” na końcu tylko gdy występuje/jest wybrany, „(Ty)” przy zalogowanym;
  - `filterControls` zastąpione `filterLeft` (Typ, Status, Rozliczenie, Protokół, Realizacja, Zakres
    „Moje/Wszyscy”) + `filterRight` (Technicy/Handlowcy, Utworzył, Szansa) — wspólne dla panelu desktop i
    arkusza `FiltersSheet` (mobile); osoby/szansa w panelu zawsze inline (bez zagnieżdżonych popoverów);
  - stary rząd 2 z kontrolkami luzem i mobilny pasek „Filtry: N aktywne” usunięte → czipy zastosowanych;
  - pasek desktop: rząd 1 `[‹ Dziś ›] Tytuł [po terminie][weekend-hint] … [Asystent][Nowe wydarzenie][⋮]`,
    rząd 2 `[widoki][weekendy] | [Filtry][Zestawy] | [grupowanie Tablicy]` + czipy (w tym samym rzędzie, gdy
    się mieszczą, inaczej rząd niżej); od 1800 px szerokości okna wszystko w jednej linii (CSS `order`);
  - menu „⋮” (`calendar-more`, `MoreVertical`) na desktopie: Aktywność (zaznaczenie ✓ + „otwarta · zamknij”,
    „⋮” wyróżniony przy otwartym panelu), Subskrybuj (ICS), Legenda i skróty (popover „?” wisi teraz pod „⋮”,
    skrót `?` działa jak dotąd); na mobile ikona zmieniona na pionowe kropki, pozycje bez zmian; po zamknięciu
    menu fokus wraca na „⋮” (o ile akcja nie przeniosła go do dialogu);
  - przyciski Aktywność / Subskrybuj / „?” zniknęły z paska; „Nowe wydarzenie” dostał `data-testid="calendar-create"`;
  - weekendy poza siatką (Tablica/Trasa) są wyszarzone (disabled) zamiast znikać — pasek nie skacze
    (zmierzone: przycisk „Filtry” w tym samym miejscu we wszystkich 5 widokach);
  - dymek kafelka: dodatkowy wiersz „Utworzył: …” (`withAuthorRow`); dialog wydarzenia już miał linię
    „Utworzył …, <czas>” — bez zmian;
  - mobile: czipy w przyklejonym pasku (jedna linia przewijana poziomo), arkusz ma „Utworzył”; arkusz renderuje
    się tylko na mobile (wcześniej `filtersOpen` na desktopie blokowałby scroll `body`).
- **`FilterSets.tsx`**: `createdByIds` w porównaniach/zapisie (puste pomijane — zestaw wygląda jak sprzed
  filtra), opis zestawu „utworzył: …” (`createdByLabel`), przycisk h-9 z nazwą aktywnego zestawu w środku
  (osobny napis „Zestaw: …” rozpychał pasek), „Przywróć” obok tylko ≥2xl (w popoverze klik w aktywny zestaw
  przywraca go jak dawniej).
- **API**: `CalendarFilterSetFilters.createdByIds?: number[]` (api.ts); backend `sanitizeFilters`
  (`src/routes/calendar-filter-sets.ts`) przepuszcza `createdByIds` (int ≥ 0, bez duplikatów, max 200) —
  tylko gdy pole przyszło; stare zestawy wracają bez niego. Test `scripts/test-filter-sets.ts` +2 asercje.

### Skąd wydarzenia bez autora
Wszystkie ścieżki zapisu (`calendar-mutations.ts`: create, kafelek notatki, seria) ustawiają `createdBy =
ctx.user.id`; `NULL` bierze się z `ON DELETE SET NULL` po usunięciu konta (w bazie dev 2 takie zadania
„Projekt CCTV: BH-K …” po kontach z bughuntu). Stąd pozycja „Bez autora (konto usunięte)”.

### Decyzje / odstępstwa od kontraktu
- **„Jedna linia przy ~1280 px” — nie da się bez okrojenia widoków**: przy 1280 z menu bocznym jest ~990 px
  treści, a sam zestaw akcji (6 widoków ~390 px + Filtry + Zestawy + Asystent + Nowe + ⋮) ma ~990 px. Zamiast
  chować etykiety widoków wybrałem dwa STAŁE rzędy (rząd 2 = widok + filtry + czipy), jedna linia od 1800 px.
  Wysokość paska bez filtrów: 82 px (1280 i 1440), z czipami w rzędzie 2 bez zmiany, gdy się mieszczą.
- Grupowanie Tablicy stoi na końcu rzędu 2 (po Zestawach), nie zaraz po weekendach — dzięki temu wejście
  w Tablicę niczego nie przesuwa.
- Asystent został w pasku (kontrakt), na mobile dalej w „⋮”.
- `--alfa-cal-toolbar-h` liczone jak dotąd tylko na mobile (tam pasek jest sticky i obejmuje teraz czipy).
- Czip osób w dziale handlowym: „×” = `setScope("all")` (jak „Wyczyść”), bo „Moje” to filtr osób.

### Pułapki
- Mobilny pasek to `flex-col` + dziedziczone `flex-wrap` — w kolumnie z zawijaniem linia brała szerokość
  z najszerszego dziecka (czipy) i wypychała „›/Dziś/⋮” poza ekran. Wymuszone `flex-nowrap` na mobile.
- Rząd-łamacz `h-0 basis-full` z `gap-y` dawał podwójny odstęp — desktop ma `gap-x-2` + `mt-2` na rzędach 2+.
- Panel filtrów jest `role="dialog"`, więc globalne skróty kalendarza (i „F” zestawów) milkną, gdy jest
  otwarty — celowo (pola wyszukiwania w panelu).

### Czego nie zrobiono
- Karty Tablicy (`components/CalendarBoard.tsx`, poza zakresem plików) nie mają linii „Utworzył” w dymku.
- Segmenty Protokół/Realizacja w arkuszu mobile przy 390 px łamią etykiety w dwie linie (stan sprzed zmian).
- Przy otwartym panelu bocznym (Aktywność/Asystent/wydarzenie) na 1280 pasek ma 3–4 rzędy — zawija się
  czytelnie, ale nie jest kompaktowy.

### Weryfikacja
- `npx tsc --noEmit` (backend), `cd frontend && npx tsc -b`, `npx eslint .` — czysto.
- `npx tsx scripts/test-on-copy.ts scripts/test-filter-sets.ts` — wszystkie OK (w tym nowe asercje).
- Przeglądarka (Playwright + chromium z libs, backend 4012 na kopii bazy z 12 dosianymi wydarzeniami grudnia
  od 4 autorów, Vite 4010; skrypt `scratchpad/kp/run.cjs`): oba kalendarze × 1280/1440/390 — 0 błędów konsoli,
  brak poziomego scrolla; sprawdzone: 3 filtry (typ, status, Utworzył) zawężają do liczby z API, przetrwają F5,
  zapis/wczytanie zestawu (backend zwraca `createdByIds: [4]`), „×” zdejmuje jeden filtr, klik w czip otwiera
  panel, Esc zamyka panel/menu z powrotem fokusu, Aktywność i Subskrybuj z „⋮”, zaznaczenie otwartej
  Aktywności, zamykanie panelu z samego panelu, Legenda z „⋮”, pozycja „Filtry” stała w 5 widokach,
  dymek kafelka zawiera „Utworzył”.
- Zrzuty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/eaeac0db-d722-42e5-80c3-5ea3b77cadd5/scratchpad/kal-pasek/`
  — `{tech,sales}-{1280,1440,390}-{1-bez-filtrow,2-panel,3-panel-z-filtrami,4-trzy-filtry,6-menu,8-ics}.png`,
  desktop także `7-menu-aktywnosc-otwarta`, tech `5-zestaw-wczytany`, `tech-1280-tablica.png`,
  `tech-1280-dymek-utworzyl.png`.
