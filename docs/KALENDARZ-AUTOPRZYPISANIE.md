# Kalendarz — autoprzypisanie technika przy typie „wizja” / „biuro”

Stan: 2026-12-07, niezacommitowane.

## Zachowanie

W oknie wydarzenia (`frontend/src/components/CalendarEventDialog.tsx`, funkcja `changeType`)
kliknięcie kafelka typu `wizja` albo `biuro` przypisuje do wydarzenia technika powiązanego
z zalogowanym kontem — o ile:

- kalendarz jest techniczny (`cfg.department === "technical"`),
- konto ma powiązanego, aktywnego technika (`useAuth().user.technicianId`; `/auth/me`
  zwraca `null` dla konta bez powiązania i dla technika nieaktywnego — wtedy nic się nie dzieje),
- w formularzu nie ma jeszcze żadnego technika (`assigneeIds.length === 0`) — ręczny wybór
  (inny technik albo ten sam) nie jest nadpisywany ani dublowany,
- technik jest na liście aktywnych techników dialogu (sprawdzane tylko, gdy lista już się wczytała).

## Decyzje

- **Tworzenie i edycja:** działa w obu trybach. W edycji to też jawny klik użytkownika, a warunek
  „brak techników” wyklucza nadpisanie istniejącego przypisania. Zmiana trafia do formularza
  (brudzi go) i zapisuje się dopiero „Zapisz” — można ją cofnąć odznaczeniem.
- **Tylko w momencie kliknięcia:** wydarzenie otwarte z prefillem typu `wizja`/`biuro` nie dostaje
  technika samo z siebie — dopiero klik w kafelek (także ponowny klik w już aktywny typ).
- **Bez zmian w backendzie:** `technicianId` (z `technicians.user_id`) już jest w `AuthUser`
  (`src/routes/auth.ts`, `findTechnicianByUserId`), więc lista techników nie potrzebuje `userId`.
- **Kalendarz handlowy:** od 2026-12-07 zrobione — patrz sekcja niżej.

## Uogólnienie na kalendarz handlowy (2026-12-07)

- `CalendarConfig.selfAssignTypes` (`lib/calendar-config.ts`): techniczny `["wizja", "biuro"]`,
  handlowy `["wizja"]`. `changeType` sprawdza `cfg.selfAssignTypes.includes(type)` zamiast stałej listy.
- „Ja” liczone przez istniejący `myAssigneeId(user, cfg)` (techniczny → `technicianId`, handlowy →
  `salespersonId`), więc pole przypisanych działu (`technicianIds`/`salespersonIds`) idzie przez
  `assigneeIds` formularza jak dotąd. Warunki bez zmian: pusta lista przypisanych, osoba na liście
  aktywnych dialogu (handlowcy z `getSalespeopleCatalog(true)`).
- Konto bez `salespersonId` (w tym „unlinked”) → nic. Celowo NIE blokujemy przy `scopeHidden`
  z `useSalesScope`: dla zwykłego handlowca `hidden` jest zawsze `true` (`!seesAll`), więc warunek
  wyłączyłby funkcję właśnie tym, dla których jest; „hidden bez portfela” = brak `salespersonId`.
- **Inne typy handlowego:** `biuro` tam nie istnieje. `spotkanie`/`telefon`/`email`/`zadanie`/
  `prezentacja`/`termin` bez autoprzypisania — często planowane dla kolegi albo pod szansę, której
  handlowiec podpina się z karty leada (prefill `lead.salespersonId`). Dopisanie typu = jedna pozycja
  w `selfAssignTypes`.
- Test (Playwright, baza dev, tymczasowi handlowcy usunięci): handlowy — Spotkanie → nikt; Wizja →
  zalogowany handlowiec; ręcznie inny + Wizja → bez zmian; konto bez handlowca → nikt. Techniczny —
  Serwis → nikt, Biuro → technik konta (bez regresji).
