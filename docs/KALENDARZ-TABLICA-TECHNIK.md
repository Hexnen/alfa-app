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
  - „Bez …” na końcu, tylko gdy są wydarzenia bez przypisanych.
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
