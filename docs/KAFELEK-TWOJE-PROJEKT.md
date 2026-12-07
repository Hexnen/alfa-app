# Kafelek „twoje” — projekt oznaczenia własnych wydarzeń

Status: **ETAP 1 — analiza i projekt (2026-12-07); ETAP 2 — wdrożony wariant ★ (2026-12-07, niezacommitowany), patrz „Wdrożenie” na końcu.**
Cel: na kafelku wydarzenia/zlecenia ma być od razu widać, że dotyczy zalogowanej osoby.

---

## 1. Gdzie renderuje się kafelek wydarzenia

| # | Miejsce | Plik / funkcja | Uwagi |
|---|---------|----------------|-------|
| 1 | Siatka kalendarza — miesiąc / tydzień / dzień / lista (oba działy) | `frontend/src/components/calendar/CalendarPage.tsx` → `makeRenderEventContent(cfg)` (≈l. 591), klasy kafelka w `toFcEvent()` (≈l. 496), `eventContent={renderEventContent}` (≈l. 3694) | Trzy gałęzie: `isList` (`.cal-list-item`), `isTimeGrid` (`.cal-ev` z `.cal-ev-head` + `.cal-ev-sub`), reszta = miesiąc/all-day (jedna linia). Podpis `sub` = obiekt · przypisani (`assigneesOf(ev,cfg).map(techShort)`). |
| 2 | Style kafelka siatki | `frontend/src/pages/Calendar.css` (`.fc-event` ≈l. 226, statusy ≈l. 327, mobile-miesiąc 9-px paski ≈l. 880, `.cal-running` ≈l. 1634) | |
| 3 | Tablica (kanban wg statusu / typu / **wg technika** — w budowie przez innego agenta) | `frontend/src/components/CalendarBoard.tsx` → `BoardCard` (≈l. 486), kolumny `buildAssigneeColumns` (≈l. 163) | Karta ma już inicjały przypisanych (awatary 20 px). **Nie ruszać do czasu zakończenia pracy nad układem „wg technika”.** |
| 4 | Dymek kafelka (siatka + tablica) | `frontend/src/lib/calendar-labels.ts` → `eventTipData()` (≈l. 1527), wiersz `users` z technikami; w CalendarPage dopisek „Utworzył” (≈l. 309) | |
| 5 | Lista zleceń `/orders` | `frontend/src/pages/Orders.tsx` (kolumna „Handlowiec” ≈l. 799, filtr handlowca ≈l. 590) | To nie są wydarzenia: zlecenie ma tylko `salespersonId/salespersonName`. „Moje” = mój handlowiec. |
| 6 | Panel `/technik` | `frontend/src/technik/JobCard.tsx` | Backend zwraca **wyłącznie** zlecenia technika (`mineConditions` w `src/routes/technik.ts`) — wszystko jest „twoje”, oznaczenie zbędne. Współtechnicy już są (`coTechnicians`). **Bez zmian.** |
| 7 | Pulpit `/` (Dashboard) | `frontend/src/pages/Dashboard.tsx` | Brak kafelków wydarzeń. Bez zmian. |
| 8 | Drugorzędne listy wydarzeń | `pages/ObjectDetails.tsx` (≈l. 1556, wydarzenia obiektu), `components/sales/ActivityList.tsx`, `LeadNowPanel.tsx`, `LeadHistory.tsx`, `components/assistant/EventListCard.tsx`, `components/calendar/RoutePlanner.tsx` | Etap 2b, opcjonalnie — ten sam helper, plakietka „Ty”. Handlowiec i tak widzi tam tylko swoje (backend przycina). |

## 2. Skąd wiadomo „moje”

- `useAuth().user` (`frontend/src/auth/AuthProvider.tsx`) ma `technicianId` (tylko **aktywny** technik, patrz `src/routes/auth.ts`) i `salespersonId`.
- Wydarzenie: `assigneesOf(ev, cfg)` (`lib/calendar-config.ts`) → `ev.technicians` (dział techniczny) albo `ev.salespeople` (handlowy).
- **Reguła:** „twoje” = id z konta jest wśród przypisanych **w polu działu** (`cfg.assignees.field`): techniczny → `user.technicianId`, handlowy → `user.salespersonId`.
- **„Utworzył” się NIE liczy** do „twoje”. Autor to osoba z biura, która wpisuje wydarzenia innym — gdyby liczyć, biuro miałoby oznaczone pół kalendarza i sygnał straciłby sens. Autorstwo ma już filtr „Utworzył” (z „(Ty)”) i wiersz w dymku; ewentualnie dymek może mówić „Utworzył: Ty”.
- Dwa stany: `solo` (tylko ja) i `shared` (ja + inni). Konto bez powiązania (`technicianId == null`, np. admin) → nic nie oznaczamy i chowamy przełącznik „Tylko moje”.
- **Handlowiec bez wglądu w cały dział** (`useSalesScope().hidden`) widzi wyłącznie swoje — wtedy oznaczenie byłoby na każdym kafelku; wyłączyć (szum).

Proponowany helper (nowy plik, bez JSX, by nie psuć Fast Refresh): `frontend/src/lib/calendar-mine.ts`
```ts
export type MineKind = "solo" | "shared" | null;
export function myAssigneeId(user: AuthUser | null, cfg: CalendarConfig): number | null;
export function mineKind(ev: Pick<CalendarEvent,"technicians"|"salespeople">, cfg: CalendarConfig, myId: number | null): MineKind;
```

## 3. Dzisiejsze kodowanie kafelka (co jest zajęte)

| Kanał | Co koduje |
|-------|-----------|
| Kolor (tło 12 %, lewy pasek 3 px, ramka 35 %) | **typ** — 15 barw (sky, emerald, violet, orange, slate, amber, teal, fuchsia, rose, indigo, cyan, lime, blue, red…). Praktycznie każda barwa jest już zajęta. |
| Styl ramki | anulowane = przerywana, usunięte = kropkowana |
| Przezroczystość | done 0.75, cancelled 0.6, deleted 0.4 (mobile-miesiąc: 0.45 / 0.35) |
| Czerwona ramka / czerwona zaślepka inset z lewej (mobile-miesiąc) | po terminie (+ ikona ⚠) |
| Złota pulsująca poświata (`box-shadow`) | „technik u klienta teraz” (`cal-running`) |
| Ikony w linii | typ, ⚠, ✓, rozliczenie, protokół, wycena, realizacja, pogoda, seria ↻ |
| `fc-event-conflict`, `fc-event-changing`, ghosty | stany edycji |

Wnioski: **nie** używać nowej barwy (kolizja z typami), **nie** przezroczystości (to „zrobione/anulowane”), **nie** `box-shadow` (running, drag, hover) ani `border-color` (overdue). Wolne: neutralny kolor `--foreground` (czerń/biel — `--primary` w tym motywie też jest prawie czarny/biały), `outline`, grubość/kształt, ikona/plakietka tekstowa, kolejność.

## 4. Warianty

### Wariant ★ — gwiazdka (propozycja użytkownika, GŁÓWNY KANDYDAT)

**Czy gwiazdka już coś znaczy w aplikacji?** (grep `Star`/★/ulubione, 2026-12-07)
- `components/calendar/FilterSets.tsx` — ★ amber = **domyślny zestaw filtrów** kalendarza (w menu zestawów, nie na kafelkach).
- `pages/HandlowyKontakty.tsx`, `components/sales/SalesEntitySections.tsx` — ★ amber = **osoba główna** kontrahenta.
- „Ulubionych” wydarzeń/zleceń w aplikacji **nie ma**. Na kafelkach gwiazdka nie występuje.
- Wniosek: kolizji znaczeniowej na kafelku brak, ale **amber jest „zajęty”**: w kalendarzu to kolor typów `przygotowanie`/`notatka` i złotej poświaty „technik u klienta” (`cal-running`), a gwiazdki-ulubione w innych aplikacjach są żółte. Gwiazdka „twoje” ma więc być **neutralna (`--foreground`), nie złota** — wtedy nie miesza się ani z typem, ani z „domyślny/główny”. Jeśli kiedyś dojdą „ulubione”, trzeba będzie wybrać dla nich inny znak (np. zakładka `Bookmark`) — zapisać to w designer-ui-system.

**Umiejscowienie:** w treści, **przed tytułem** (po ikonie typu i godzinie), nie w rogu.
- Róg (`position:absolute; top/right`) zasłania koniec tytułu i ikony stanu (⚠ ✓ rozliczenie…) w wąskich kafelkach tygodnia, a w liście FullCalendara (`<td>`) róg nie istnieje. Inline działa tak samo we wszystkich trzech gałęziach `renderEventContent` i nigdy się nie ucina (tytuł ma `truncate`, gwiazdka `shrink-0`).
- Kolejność: `[ikona typu] [godz.] ★ Tytuł … [⚠][✓][znaczniki]` — gwiazdka przy tytule czyta się jak „to moje: Serwis CCTV”.

**Rozmiar/kolor (czytelność na każdym typie i w ciemnym):** Lucide `Star` 11–12 px (jak `.cal-ev-icon`), `fill: hsl(var(--foreground)); stroke: hsl(var(--background)); stroke-width: 1.5` — ciemna gwiazdka z jasnym obrysem na jasnym motywie, odwrotnie w ciemnym. Tło kafelka to zawsze kolor typu w 12–18 % na tle karty, więc kontrast foreground ≈ kontrast tytułu (ten sam kolor co tekst) — czytelna na każdym z 15 kolorów. `aria-label="Twoje"` / `"Twoje, razem z: J. Nowak"`; tytuł dymka: wiersz „Przypisani: **Ty**, J. Nowak”.

**Wypełniona vs obrys:**
- ★ wypełniona = **jestem przypisany** (techniczny: `technicianId`, handlowy: `salespersonId`).
- Ja + inni: ta sama ★ + w timeGrid/liście licznik „+1” (mały, muted) — w miesiącu sama ★ (miejsce).
- ☆ obrys = „utworzyłem, ale nie jestem przypisany” — **odradzam jako domyślne**: biuro tworzy wydarzenia innym, więc ☆ byłaby na połowie kalendarza; przy 11 px różnica ★/☆ jest słaba (zwłaszcza na mobile i dla słabowidzących), a dwa stany jednego znaku trzeba tłumaczyć. Jeśli użytkownik jednak chce: ☆ tylko w liście i timeGrid (nie w miesiącu), domyślnie wyłączone przełącznikiem „Pokaż też utworzone przeze mnie” w menu ⋮. Autorstwo i tak jest w filtrze „Utworzył” i w dymku.

**Malutkie kafelki:**
- Miesiąc desktop (1 linia ~18 px): ★ 10 px przed tytułem — mieści się.
- Mobile-miesiąc (paski 9 px, treść ukryta): gwiazdka 9 px to nieczytelna plamka → **biała/ciemna kropka-znacznik z prawej strony paska** (`::after` 5 px, `--foreground` + pierścień `--background`); lewy koniec zajmuje czerwona zaślepka „po terminie”. W widoku dnia po tapnięciu jest już pełna ★. Opcjonalnie glif ★ 8 px zamiast kropki — do sprawdzenia na urządzeniu, kropka pewniejsza.
- Tablica: ★ przed tytułem karty + mój awatar pierwszy z pierścieniem `ring-foreground` (po agencie „wg technika”).
- Lista: ★ przed tytułem.

```
Tydzień/dzień                          Miesiąc desktop
┃▌🔧 08:00 ★ Serwis CCTV        ┃      ┃▌🔧 08:00 ★ Serwis CC… ┃
┃▌ Biedronka · Ty, J.Nowak   +1 ┃      ┃▌🔧 10:00 Montaż alarm… ┃  ← cudze: bez zmian
┃▌🔧 10:00 Montaż alarmu        ┃      ┃▌📞 12:00 ★ Telefon do…┃
┃▌ Lidl Gliwice · A.Kowal       ┃
                                        Mobile-miesiąc (9 px)
Lista                                   [▌████████████●] moje
 🔧 ★ Serwis CCTV  Biedronka · Ty, J.Nowak  [+1] [Rozl.]     [▌████████████ ] cudze (po terminie)
```

- Plusy: znak sam w sobie mówi „wyróżnione/moje”, intuicyjny (propozycja użytkownika), mały (12 px vs ~22 px pigułki „Ty”), nie-kolorowy (kształt), działa w ciemnym, nie dotyka kanałów zajętych (kolor typu, ramka, przezroczystość, poświata).
- Minusy: nowej osobie trzeba raz powiedzieć, co znaczy (dymek + `aria-label` + legenda w menu ⋮ / wpis w „Co nowego”); z daleka słabiej widoczna niż obwódka; ★ ≠ słowo „Ty”, więc w podpisie przypisanych i tak warto pisać „Ty”.

### Wariant A — plakietka „Ty” (tekst + ikona), neutralna

Mała pigułka w kolorze `--foreground` na `--background` (odwrócone w trybie ciemnym automatycznie), z tekstem **„Ty”**; przy współdzielonym **„Ty +2”**. W podpisie przypisanych moje nazwisko zastąpione „Ty” i przesunięte na początek. Dymek: „Technicy: **Ty**, J. Nowak”.

```
Tydzień/dzień (timeGrid)                Miesiąc desktop (1 linia)
┃ 🔧 08:00 [Ty] Serwis CCTV       ┃     ┃🔧 08:00 [Ty] Serwis CC… ┃
┃ Biedronka Rybnik · Ty, J.Nowak  ┃     ┃🔧 10:00 Montaż alarmu… ┃  ← cudze bez zmian
                                        ┃🔧 12:00 [Ty+1] Wizja … ┃
Lista
 🔧 Serwis CCTV  Biedronka · Ty, J.Nowak   [Ty +1] [Rozl.] [Zaplan.]

Tablica (BoardCard) — mój awatar pierwszy, z pierścieniem foreground
┃ 🔧 Serwis CCTV                ┃
┃ 08:00–10:00                   ┃
┃ 🏢 Biedronka  👥 (TY)(JN)     ┃
```
- Plusy: nie-kolorowe (czytelne dla daltonistów, w druku, w ciemnym), jednoznaczne słowo, obsługuje „ja + inni”.
- Minusy: zjada ~22 px w wąskich kafelkach (tydzień z 4 nakładającymi się) — tytuł ucina się wcześniej; mało widoczne „z drugiego końca ekranu”.

### Wariant B — neutralna obwódka własności (`outline`) + pogrubiony tytuł

Kafelek „mój” dostaje `outline: 2px solid hsl(var(--foreground) / .85); outline-offset: -1px` (solo) albo `outline: 2px dashed …` (shared — ja + inni). Tytuł `font-weight: 700`. Kolor typu (tło + lewy pasek) zostaje nietknięty. `outline` nie koliduje z `box-shadow` (running/hover/drag) ani z `border-color` (overdue); focus-visible przenieść na `--ring` + offset 2px, żeby się odróżniał.

```
┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓   ← solo: ciągła neutralna ramka
┃▌🔧 08:00 **Serwis CCTV**      ┃
┃▌ Biedronka · Ty, J.Nowak      ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
┏ ━ ━ ━ ━ ━ ━ ━ ━ ━ ━ ━ ━ ━ ━ ━┓   ← shared: przerywana
┃▌🔧 12:00 **Wizja lokalna**    ┃
 ▌🔧 10:00 Montaż alarmu          ← cudze bez zmian
```
- Plusy: widać z daleka, zero miejsca w treści, dobrze działa w gęstym tygodniu.
- Minusy: przerywana ramka myli się z „anulowane” (dashed border) — shared lepiej odróżnić inaczej; sama ramka bez tekstu nie mówi „to twoje” nowej osobie (wymaga legendy/dymka); obwódka przy anulowanym + kropkowanym usuniętym robi się ciężka.

### Wariant C — przygaszenie cudzych („tryb skupienia”)

Przełącznik w pasku: „Wyróżnij moje”. Cudze kafelki: `filter: saturate(.35)` + tło `--muted`; moje bez zmian.

```
┃▌🔧 08:00 Serwis CCTV ┃  (pełny kolor — moje)
 ░ 10:00 Montaż alarmu ░  (wyszarzone — cudze)
```
- Plusy: najsilniejszy kontrast „moje vs reszta”, nic nie dokłada do treści.
- Minusy: kanał „przygaszenie” = dziś „zrobione/anulowane” — kolizja znaczeń; gubi informację o typie u cudzych (biuro planuje innych); jako domyślne — zły pomysł. Sensowne co najwyżej jako opcja, a „Tylko moje” (filtr) i tak załatwia to czyściej.

### Małe kafelki: mobile-miesiąc (9-px paski) i wąskie tygodnie

- Paski 9 px nie mieszczą tekstu ani ramki (obwódka zjada kolor — ta sama lekcja co przy overdue). Propozycja: **kropka „własności” z prawej**: `::after` 5×5 px, `--foreground` z 1-px pierścieniem `--background`, przyklejona do prawego końca paska (overdue zajmuje lewy koniec — nie kolidują). Shared = ta sama kropka pusta w środku (pierścień).
- Mobile tydzień (`eventMaxStack 1`) / dzień: jak desktop.
- Lista mobilna: plakietka „Ty”.

```
mobile-miesiąc:  [████████████●]  moje   [███████████○] ja+inni   [▌██████████] po terminie (cudze)
```

### Porównanie

| | ★ gwiazdka | A „Ty” | B obwódka | C przygaszenie |
|---|---|---|---|---|
| Znaczenie bez legendy | średnie (★ = „wyróżnione”) | **najlepsze** (słowo) | słabe | średnie |
| Miejsce w wąskim kafelku | **~12 px** | ~22 px | 0 | 0 |
| Widoczność z daleka | średnia | średnia | **wysoka** | **wysoka** |
| Kolizja z obecnym kodowaniem | brak (gdy neutralna, nie amber) | brak | ryzyko z dashed/overdue | **tak** (done/cancelled) |
| Ja + inni | ★ + „+N” | „Ty +N” | (dashed — myli się) | brak |
| Tryb ciemny / bez koloru | tak | tak | tak | częściowo |

## 5. Rekomendacja: **★ gwiazdka (neutralna, przed tytułem) + „Ty” w podpisie + opcjonalna cienka obwódka, z filtrem „Tylko moje”**

1. **★ wypełniona w kolorze `--foreground`** przed tytułem we wszystkich widokach siatki, liście i tablicy; „+N” przy współdzielonych w timeGrid/liście; `aria-label` „Twoje” / „Twoje, razem z: …”. Gwiazdka z obrysem (☆ = „utworzyłem”) — **nie w pierwszej wersji**; ewentualnie za przełącznikiem w menu ⋮.
2. **Opcjonalnie: cienka neutralna obwódka `outline` 1.5 px** (z B, zawsze ciągła — przerywaną zostawiamy anulowanym) dla widoczności z daleka. Proponuję zrobić za flagą CSS i pokazać użytkownikowi obie wersje (sama ★ vs ★ + obwódka) na zrzutach przed decyzją.
3. **Mobile-miesiąc**: kropka z prawej strony paska (gwiazdki 9 px nie da się przeczytać).
(Wariant A — pigułka „Ty” — zostaje jako zapasowy, gdyby ★ okazała się niejasna dla zespołu; techniczne miejsce wpięcia identyczne.)
4. **Podpis przypisanych**: „Ty” na początku zamiast własnego nazwiska (wszędzie: kafelek, lista, dymek, tablica — awatar „TY” pierwszy z pierścieniem `ring-foreground`).
5. **Filtr „Tylko moje”** w dziale technicznym — dziś go brak (jest tylko w handlowym jako „Moje / Wszyscy”, a w technicznym wybór siebie z listy techników, bez „(Ty)”). Wykonanie: przycisk-czip „Tylko moje” w pasku filtrów = `setAssigneeFilter(new Set([user.technicianId]))` (reużywa istniejącego filtra przypisanych, backend już umie `technicianId=`), plus dopisek „(Ty)” i pozycja na górze w `AssigneeFilter`. Widoczny tylko gdy `user.technicianId != null`. Zapamiętywany w istniejącym `StoredFilters` (bez nowego klucza).
6. **Tablica „wg technika”**: moja kolumna pierwsza, nagłówek „Ty · Jan Kowalski” — dopiero PO zakończeniu pracy drugiego agenta nad `CalendarBoard.tsx`.
7. **Kiedy nie pokazywać**: konto bez powiązania; handlowiec z `scopeHidden` (widzi tylko swoje); `/technik`; filtr „Tylko moje” aktywny (wszystko jest moje — plakietkę zostawić, obwódkę wyłączyć klasą na kontenerze, żeby nie było ściany ramek).

Tryb ciemny: wszystko na `--foreground`/`--background`, więc odwraca się samo; sprawdzić kontrast pigułki na `--ev / 0.18` (ciemne tło). Dostępność: znaczenie niesie tekst „Ty” + aria-label, obwódka/kropka to tylko wzmocnienie; `prefers-reduced-motion` nie dotyczy (brak animacji).

Odrzucone: nowa barwa akcentu (wszystkie barwy zajęte przez typy), przygaszanie cudzych jako domyślne (kolizja z done/cancelled), liczenie „Utworzył” jako „twoje”.

## 6. Pliki do zmiany (rekomendacja)

| Plik | Zmiana |
|------|--------|
| `frontend/src/lib/calendar-mine.ts` (nowy) | `myAssigneeId`, `mineKind` (+ test jednostkowy/skrypt, jeśli jest harness) |
| `frontend/src/components/calendar/CalendarPage.tsx` | `toFcEvent(ev, now, wx, myId)` → klasy `cal-mine`, `cal-mine-shared`; `makeRenderEventContent(cfg, myId)` → ★ (lub plakietka „Ty”) + „+N” + „Ty” w `sub`; czip „Tylko moje” + „(Ty)” w `AssigneeFilter`; wyłączenie przy `scopeHidden`; klasa kontenera przy aktywnym „tylko moje” |
| `frontend/src/pages/Calendar.css` | `.cal-mine-star` (fill foreground, stroke background), opcjonalny `.cal-mine` outline, kropka mobile-miesiąc (`::after`), warianty `.dark`, focus-visible z offsetem |
| `frontend/src/lib/calendar-labels.ts` | `eventTipData(…, { meId })` → „Ty” w wierszu przypisanych |
| `frontend/src/components/CalendarBoard.tsx` | **później** (po agencie „wg technika”): awatar „TY” pierwszy z pierścieniem, plakietka, moja kolumna pierwsza |
| `frontend/src/pages/Orders.tsx` | opcjonalnie: „Ty” w kolumnie Handlowiec + opcja „Moje” w filtrze handlowca (`user.salespersonId`) |
| `ObjectDetails.tsx`, `sales/ActivityList.tsx`, `assistant/EventListCard.tsx` | opcjonalnie, etap 2b: plakietka „Ty” przez ten sam helper |
| `frontend/src/lib/updates.ts` | wpis „Co nowego” (przez `/commit`) |

Wariant ★ i wariant A: te same pliki (różni się tylko element w `renderEventContent`). Bez obwódki: pomijamy reguły outline w CSS. Wariant B sam: tylko `CalendarPage.tsx` (klasy) + `Calendar.css`. Wariant C: `CalendarPage.tsx` (przełącznik + klasa kontenera) + `Calendar.css` + zapamiętanie w `StoredFilters`.

## 7. Pułapki dla implementacji

- `toFcEvent` jest funkcją modułu — `myId` trzeba przekazać parametrem; FullCalendar recyklinguje DOM, więc znacznik ma siedzieć w `classNames`/`extendedProps` zdarzenia, nie w domknięciu (jak pogoda).
- `makeRenderEventContent` jest memoizowane po `cfg` — dodać `myId` do zależności.
- Mobile-miesiąc: overdue to `inset 5px 0 0` z lewej — kropkę własności dać z prawej i przez `::after`, nie przez `box-shadow` (nadpisałby overdue).
- `CalendarBoard.tsx` jest w trakcie zmian przez innego agenta — koordynować kolejność.

## 8. Wdrożenie (2026-12-07, niezacommitowane, bez wersji/changelogu)

Wdrożony wariant ★ bez obwódki i bez ☆ „utworzyłem” (obie opcje odrzucone na razie).

**Reguła „moje”** — `lib/calendar-config.ts`:
- `myAssigneeId(user, cfg)` → `technicianId` (techniczny) / `salespersonId` (handlowy), inaczej `null`.
- `mineOthers(ev, cfg, myId)` → `null` = nie moje, liczba = ilu jeszcze przypisanych (do „+N”).
- `mineLabel(n)` → „Twoje wydarzenie” / „Twoje wydarzenie (razem z N osobą/osobami)” (aria-label).
- W `CalendarPage`: `myId = isSales && scopeHidden ? null : myAssigneeId(user, cfg)`. „Utworzył” się nie liczy.

**Siatka** — `components/calendar/CalendarPage.tsx` + `pages/Calendar.css`:
- `toFcEvent(ev, now, wx, cfg, myId)` → klasa `cal-mine` + `extendedProps.mine` (dane zdarzenia, nie domknięcie — recykling DOM FullCalendara). `fcEvents` memo ma `cfg, myId` w zależnościach.
- `makeRenderEventContent(cfg, myId)`: ★ w **prawym górnym rogu** kafelka (poprawka 2026-12-07 na życzenie użytkownika; wcześniej przed tytułem), `.cal-mine-mark` = „+N” + `Star.cal-mine-star` (`data-testid="cal-mine-mark"`). Tydzień/dzień: element `.cal-ev-head` tuż przed tytułem z `margin-left:auto` — tytuł ma `flex-basis:100%`, więc zawsze schodzi do nowego wiersza i nie wejdzie pod gwiazdkę, także w wąskich kafelkach równoległych (<100 px: sama ★, bez „+N”). Miesiąc/cały dzień: ostatni element wiersza, za ikonkami dokumentów/pogody, sama ★. Lista: bez zmian — ★ w spanie tytułu przed tekstem (nie rozbija `grid-template-areas` listy mobilnej). Podpis przypisanych: ja pierwszy z „(Ty)”.
- CSS: `fill: --foreground; stroke: --background; stroke-width 1.5`, 11 px (miesiąc 10 px, lista 12 px). Ciemny motyw — te same zmienne, odwraca się samo.
- Mobile-miesiąc (paski 9 px): kropka 5 px `::after` przy prawym końcu paska (`--foreground` + pierścień `--background`); lewy koniec dalej zaślepka „po terminie”.
- Dymek: `eventTipData(ev, { …, me: { field, id } })` → „Jan Kowalski (Ty)” pierwszy na liście techników/handlowców (`lib/calendar-labels.ts`; typ wejścia dostał opcjonalne `id`). aria-label kafelka: „Twoje wydarzenie · …” na początku.

**Filtr „Tylko moje”** (tylko techniczny; handlowy ma swoje „Moje / Wszyscy”): przycisk nad listą w `AssigneeFilter` (panel filtrów v1.28.0) = `setAssigneeFilter(new Set([myId]))`, ponowny klik czyści; `aria-pressed`, `data-testid="filter-only-mine"`. Bez nowego klucza w `StoredFilters` (to ten sam filtr przypisanych). W liście filtra (oba działy) ja pierwszy z „(Ty)”; czip zastosowanego filtra też z „(Ty)”. Przycisk znika, gdy konto niepowiązane albo technik nieaktywny (nie ma go na liście).

**Tablica** — `components/CalendarBoard.tsx`: nowy prop `me?: { field, id } | null` (z CalendarPage `meTip`). `BoardCard`: „+N ★” w prawym górnym rogu karty (osobny element flex `shrink-0` za blokiem tytułu, tytuł `truncate` ucina się przed nim; `data-testid="board-card-mine"`), `data-mine` na karcie, mój awatar pierwszy z pierścieniem, „(Ty)” w dymku inicjałów i dymku karty. Układ „wg technika”: ★ + „(Ty)” w nagłówku mojej kolumny (`data-testid="board-my-column"`); **kolejność kolumn bez zmian** (malejąco wg liczby wydarzeń).

- Awatary na karcie tablicy (poprawka 2026-12-07): zamiast stosu `-space-x-1` (pierścień „MS” zasłaniał sąsiada, który tracił okrąg) — rząd z odstępem `gap-1`, każdy awatar `border-border` (czytelny okrąg), mój `ring-1 ring-foreground ring-offset-1 ring-offset-card` (wystaje 2 px, mieści się w odstępie); `data-testid="board-card-avatars"`. Sprawdzone dla 2 i 3 osób (zrzut `scratchpad/awatary-po.png`); >4 → „+N” w tym samym kółku.

**Odstępstwa od projektu:**
- Helper nie w osobnym `lib/calendar-mine.ts`, tylko w `lib/calendar-config.ts` (obok `assigneesOf`; zakres ścieżek zadania).
- Bez natywnego `title` na gwiazdce (dublowałby własny dymek kafelka) — znaczenie niesie `aria-label` + „(Ty)” w dymku.
- Moja kolumna na tablicy NIE idzie na początek (decyzja: kolejność wg liczby wydarzeń zostaje).
- Nie ruszone (etap 2b, opcjonalne): `/orders`, `ObjectDetails`, listy handlowe, asystent; legenda w menu ⋮.
- Znana drobnostka: FullCalendar przy zaznaczeniu wydarzenia dotykiem używa `.fc-event-selected::after` (nakładka) — na pasku mobilnego miesiąca z `cal-mine` nakładkę zastępuje kropka. Do sprawdzenia na urządzeniu.
