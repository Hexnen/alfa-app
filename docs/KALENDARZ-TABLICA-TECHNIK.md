# Tablica kalendarza — układ „wg technika” / „wg handlowca”

Stan: 2026-12-07, niezacommitowane (bez podbicia wersji i changelogu).

## Jak działa

- Trzeci układ kolumn Tablicy obok „wg statusu” i „wg typu”: `BoardGroupBy = "status" | "type" | "assignee"`.
- Etykieta przełącznika pochodzi z konfiguracji działu: `cfg.assignees.labels.boardGroup`
  („wg technika” w technicznym, „wg handlowca” w handlowym; nowe pole w `AssigneeLabels`,
  `frontend/src/lib/calendar-config.ts`). Kalendarz handlowy działa przez tę samą abstrakcję
  (`assigneesOf`, `assigneeIdsInput`), bez osobnego kodu.
- Wybór układu zapamiętywany jak dotąd: `localStorage[storageKey(cfg, "boardGroup")]`
  (`alfa.calendar.boardGroup` / prefiks działu handlowego), wartość `assignee`.
- Kolumny (`buildAssigneeColumns` w `frontend/src/components/calendar/board-assignee.ts`):
  - klucz `a:<id>`, „Bez technika/handlowca” = `a:none` (`BOARD_NO_ASSIGNEE_KEY`);
  - kolejność: malejąco wg liczby wydarzeń w aktualnie załadowanym (przefiltrowanym) zakresie,
    remis → alfabetycznie (`localeCompare(..., "pl")`);
  - za nimi osoby bez wydarzeń (`assigneeOptions`: przy aktywnym filtrze przypisanych tylko
    wybrani, inaczej wszyscy aktywni) — jako cel przeciągnięcia;
  - „Bez …” ZAWSZE PIERWSZA, także pusta (poprawka 2026-12-07, uwaga użytkownika; wcześniej
    na końcu i tylko gdy niepusta).
- Wydarzenie z kilkoma osobami pojawia się w każdej ich kolumnie (licznik kolumny liczy je
  w każdej; pusty stan tablicy liczy wydarzenia raz).

## Przeciąganie (decyzja: włączone)

- Karta niesie kolumnę źródłową (`dragFrom`); `onMove(ev, target, from)`.
- Semantyka w `reassignOnBoard` (CalendarPage): zamiana TEJ osoby (z kolumny źródłowej) na
  docelową, pozostali przypisani zostają. Z „Bez …” = dopisanie; do „Bez …” = zdjęcie tej osoby.
  Upuszczenie na osobę już przypisaną do wydarzenia jest blokowane (kolumna nie jest celem).
- Zapis tym samym PUT co zmiana statusu/typu z tablicy: `calendarApi.update(id, {...toEventInput(ev, cfg), ...assigneeIdsInput(next, cfg)}, seria ? "this" : undefined)` —
  seria zmienia się tylko dla tego wystąpienia.
- Wyłączone dla kafelków notatki (`canReassign`), urlop nie może trafić do „Bez …”
  (komunikat `labels.leave`, backend i tak by odrzucił).
- Kolizje terminów NIE są sprawdzane przy dropie (PUT ich nie blokuje, dialog tylko ostrzega);
  siatka i tak oznacza konflikty. Jeśli kiedyś potrzebne — `GET /calendar/conflicts` po dropie.

## Gdzie renderowany jest kafelek tablicy

- `frontend/src/components/CalendarBoard.tsx`, komponent `BoardCard` (na dole pliku).
  Atrybut `data-board-card={ev.id}`. Wiersz tytułu + daty, opcjonalny `meta`
  (`renderCardMeta`, np. szansa w handlowym), stopka ze znacznikami (obiekt, inicjały
  przypisanych, seria, „po terminie”, pogoda, odznaki techniczne).
- Oznaczenie „twoje zlecenie”: najprościej nowy opcjonalny prop `CalendarBoard`
  (np. `isMine?: (ev) => boolean`) przekazany do `BoardCard` i wyrenderowany w stopce obok
  inicjałów; dane o „moim” powinny przyjść z CalendarPage (tam jest `useAuth` i `cfg`).

## Pułapki

- Eksporty nie-komponentowe (klucze, `buildAssigneeColumns`) są w `components/calendar/board-assignee.ts`,
  nie w `CalendarBoard.tsx` — inaczej `react-refresh/only-export-components` (2 takie błędy w
  CalendarBoard.tsx istniały już wcześniej: `isOverdue`, `buildBoardColumns`).
- `getAssignees` w CalendarPage jest w `useCallback` (`boardAssigneesOf`) — kolumny układu
  liczą się w `useMemo` od niego; inline arrow przeliczałby je przy każdym renderze.
- W układzie „assignee” prop `columns` jest ignorowany (kolumny zależą od wydarzeń).

## Układ kolumn: jeden rząd przewijany w poziomie (2026-12-07, uwagi użytkownika)

Wcześniej desktop = siatka `auto-fit minmax(230px,1fr)` zawijająca kolumny w rzędy — przy
większej liczbie techników „sieczka”. Teraz (`CalendarBoard.tsx`):
- **Wszystkie układy** (status, typ, przypisani): kontener `.alfa-board` = `flex` + `overflow-x-auto`,
  jeden rząd. Desktop: kolumna `flex: 1 1 280px`, `min-w 260px`, `max-w 420px` — 4 statusy
  wypełniają szerokość bez paska przewijania (przy 1440 px: 4×279 px), 10 typów i wielu techników
  przewija się na boki. Mobile: `78vw`, max 300 px, snap do kolumny (widać skraj następnej).
  „wg typu” (10 kolumn) wcześniej zawijał się w 2–3 rzędy — przeszedł na ten sam układ;
  „wg statusu” wygląda jak dotąd (mieści się w jednym rzędzie).
- Pionowo: przewija się ciało każdej kolumny (`.alfa-board-col-body`, jak wcześniej), nagłówki
  stoją na górze kolumny — działa z trybem pełnej wysokości (`data-fit`).
- **Puste kolumny osób → wąskie paski** (decyzja): 44 px, licznik „0”, nazwisko pionowo
  (`writing-mode: vertical-rl` + `rotate-180`), dymek z nazwą, `data-collapsed="true"`; ★ i „(Ty)”
  też w pasku. Pasek jest celem upuszczenia: przy przeciąganiu ma przerywaną ramkę, a gdy karta
  jest NAD nim, rozwija się do pełnej kolumny z „Upuść tutaj” (rozwija się w prawo, kursor zostaje
  nad nim). Po upuszczeniu kolumna ma 1 wydarzenie → zwykła kolumna (wg liczby). Brak ręcznego
  rozwijania kliknięciem (pusta kolumna nie ma czego pokazać).
- **Pusta „Bez …”**: węższa (160/176 px) z tekstem „Wszystko przypisane — upuść tu, by zdjąć osobę”.
- **Auto-przewijanie przy DnD**: HTML5 DnD nie przewija kontenera overflow w poziomie, więc
  `onDragOver` na `.alfa-board` liczy odległość kursora od krawędzi (strefa min(96 px, ¼ szer.)),
  a pętla `requestAnimationFrame` przesuwa `scrollLeft` (do 18 px/klatkę, szybciej bliżej krawędzi).
  Stop: `drop`, wyjście kursora z tablicy, koniec przeciągania (`dragging=false` → efekt).
- Test (baza dev, 8 tymczasowych techników TB-KOL + 30 wydarzeń, potem usunięte): kolejność
  „Bez technika | 7 | 5 | 4 | … | 1 | paski 0”; DnD tech → „Bez” (`[176]→[]`), „Bez” → zwinięty
  pasek na końcu tablicy z auto-scrollem w prawo (`[]→[183]`, pasek rozwinął się pod kursorem),
  powrót z końca na 2. kolumnę z auto-scrollem w lewo (`[183]→[176]`), PUT 200. Zrzuty:
  `/tmp/claude-1000/s/287914615891/scratchpad/kolumny-*.png`.
- Pułapka testowa: Playwright `locator.dragTo` + auto-scroll = kursor po przewinięciu trafia w inną
  kartę/kolumnę (raz przeniósł inne wydarzenie). Do testów DnD z przewijaniem używać
  `mouse.down/move/up` z ponownym `boundingBox()` po przewinięciu.
