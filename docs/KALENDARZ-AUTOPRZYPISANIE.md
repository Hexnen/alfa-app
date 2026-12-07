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
- **Kalendarz handlowy:** typ `wizja` jest wspólny dla obu działów, ale handlowy przypisuje
  handlowców (`salespersonIds`); autoprzypisanie jest tam wyłączone. Analogiczne zachowanie
  dałoby się dodać przez `user.salespersonId` — niezrobione, czeka na decyzję.
