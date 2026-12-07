# Test w przeglądarce — 2026-12-07 (niezacommitowane zmiany)

Środowisko: Vite 4000 + backend 4001 na bazie dev `data/alfa.db` (nie produkcja). Playwright (`node_modules/playwright` z roota) + chromium z `/config/.cache/ms-playwright`, libs/fonts ze scratchpadu poprzedniej sesji (`/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-…/scratchpad/libs`, `fonts.conf`). Logowanie: tymczasowe wiersze `sessions` (`diagtb-*`, usunięte na końcu) — user 2 (msajdak, admin, powiązany z technikiem 10 Mikołaj Sajdak) i user 303 (BH-K Admin, bez technika).

Wklejanie testowane PRAWDZIWYM Ctrl+V (`navigator.clipboard.write` z `ClipboardItem` image/png lub text/plain + `keyboard.press('Control+V')`), dla miejsc bez fokusu — syntetyczny `ClipboardEvent('paste')` z `DataTransfer`.

Skrypty: `/tmp/claude-1000/s/287914615891/scratchpad/tb/t*.cjs` (helper `blib.cjs`), zrzuty: `/tmp/claude-1000/s/287914615891/scratchpad/tb/shots/`.

## 1. Notatka wydarzenia kalendarza — PRZESZŁO

Wydarzenie testowe otwarte przez `?event=ID` (panel boczny w trybie podglądu).

| Krok | Wynik |
|---|---|
| Ctrl+V obrazka w polu nowej notatki | 1 plik w „Pliki do wysłania”, nazwa `wklejony-2026-12-07-120544.png` (bez dublowania) |
| Ctrl+V tekstu w polu notatki | tekst wklejony („Tekst wklejony TB”), liczba plików bez zmian |
| paste obrazka na nagłówku panelu (podgląd, poza kompozytorem) | `preventDefault`, +1 plik w kompozytorze |
| Zapis notatki | `POST /api/calendar/events/6145/notes 201`, notatka ma 1 załącznik (`note-attachments data-count=1`) |
| Tryb edycji: fokus w „Tytuł”, Ctrl+V obrazka | +1 plik w kompozytorze notatki (dokładnie jeden), tytuł niezmieniony |
| Tryb edycji: Ctrl+V tekstu w „Tytuł” | tekst dopisany do tytułu, plików bez zmian |

Zrzuty: `shots/cal-1-composer.png`, `cal-3-saved.png`, `cal-4-edit-title-paste.png`, `cal-5-preview-paste.png`.
Uwaga (zgodnie z projektem): paste działa tylko dla istniejącego wydarzenia (`dropEnabled` wymaga `event`); w nowym, niezapisanym wydarzeniu nie ma kompozytora.

## 2. Inne miejsca — PRZESZŁO

- **CMA → Grupy interwencyjne → Dodaj firmę** (`InterventionCompanyDialog`): Ctrl+V tekstu w „Nazwa” → tekst w polu, 0 plików; Ctrl+V obrazka z fokusem w „Nazwa” → 1 plik w kolejce, nazwa pola bez zmian; syntetyczny paste obrazka w „Notatki” → 2 pliki; paste samego tekstu nie jest `preventDefault`. Zapis: `POST companies 201` + `POST companies/2/attachments 200`, w bazie 2 załączniki (skonwertowane do .webp). Firma testowa usunięta (DELETE). Zrzut: `shots/int-firma-paste.png`.
- **Magazyn → Towary → Nowy towar** (`WarehouseItemForm`): Ctrl+V tekstu w pierwszym polu → tekst; Ctrl+V obrazka → pojawia się podgląd „Zdjęcie towaru”, pole tekstowe bez zmian. Bez zapisu. Zrzut: `shots/mag-towar-paste.png`.

## 3. Autoprzypisanie technika — PRZESZŁO

| Scenariusz | Wynik |
|---|---|
| Admin (technik 10), nowe wydarzenie, klik „Serwis” | nikt nie przypisany |
| … potem klik „Wizja” | zaznaczony MS (Mikołaj Sajdak); zapis → `POST` z `technicianIds: [10]` (201) |
| Ręcznie Dominik → klik „Biuro” | tylko DJ (bez nadpisania) |
| Odznaczenie Dominika → ponowny klik „Biuro” | MS |
| Ręcznie ten sam technik (MS) → „Wizja” | tylko MS, bez dubla |
| Edycja istniejącego (Wojtek) → „Wizja” | tylko WB |
| Konto bez technika (user 303) → „Wizja” | nikt |

Zrzuty: `shots/auto-1-wizja.png` … `auto-5-no-tech.png`.

## 4. Tablica „wg technika” — PRZESZŁO

Zakres tablicy = miesiąc (`from=2026-12-01&to=2027-01-01`). Nagłówki: „Dominik Jaworski — 3 | Mikołaj Sajdak — 3 | Wojtek Brodzicki — 1 | Bez technika — 2” (malejąco, remis alfabetycznie, „Bez technika” na końcu). Później z większą liczbą wydarzeń: Sajdak 10 | Dominik 5 | Wojtek 2 | Bez 2.

Przeciąganie (HTML5 DnD przez Playwright `dragTo`), weryfikacja przez `GET /api/calendar/events/:id`:
- 6141 Wojtek → Dominik: `[9]` → `[8]`; kolumna Wojtka zostaje pusta (0) jako cel.
- 6144 Bez → Wojtek: `[]` → `[9]`; Wojtek → Bez: `[9]` → `[]`.
- 6141 z powrotem do Wojtka: `[9]`. Wszystkie PUT 200.

Zrzuty: `shots/board-1-assignee.png`, `board-2-after-drag.png`, `board-3-restored.png`.

## 5. Gwiazdka „twoje wydarzenie” (zadanie dodatkowe) — PRZESZŁO

Zalogowany user 2 (technik Mikołaj Sajdak); wydarzenia testowe wszystkich typów przypisane do niego + cudze (Dominik, Wojtek) i wspólne (MS+DJ).
- Tydzień: 10 kafelków `cal-mine`, 10 gwiazdek; „(Ty)” w podpisie; wspólne „★ +1”; cudze bez gwiazdki.
- Miesiąc: ★ w każdym moim kafelku.
- Tablica wg technika: nagłówek „★ Mikołaj Sajdak (Ty)” (`board-my-column`), 11 kart `board-card-mine` (10 w mojej kolumnie + wspólna u Dominika).
- Filtr „Tylko moje” (`filter-only-mine` w panelu Filtry): 18 → 10 wydarzeń (wszystkie `cal-mine`), `aria-pressed=true`; ponowny klik przywraca 18.
- Czytelność: czarna ★ czytelna na wszystkich kolorach typów (serwis, montaż, konserwacja, demontaż, przygotowanie, nagranie, wizja, biuro) — zob. zbliżenie.
- Drobiazg kosmetyczny: na karcie tablicy z dwiema osobami awatar „MS” z pierścieniem nachodzi na „DJ” (DJ traci okrąg) — `gwiazdka-7-karta-wspolna.png`.
- W trakcie pracy drugiego agenta chwilowo był błąd HMR `myId is not defined` (biała strona) — po jego zakończeniu zniknął.

Zrzuty: `/tmp/claude-1000/s/287914615891/scratchpad/gwiazdka-1-tydzien.png`, `gwiazdka-2-miesiac.png`, `gwiazdka-3-tablica-wg-technika.png`, `gwiazdka-4-tydzien-zblizenie.png` (2x), `gwiazdka-4-kafelek-1..10.png` (2x), `gwiazdka-5-naglowek-kolumny.png`, `gwiazdka-6-karta-tablicy.png`, `gwiazdka-7-karta-wspolna.png`, `gwiazdka-8-filtr-tylko-moje.png`.

## Sprzątanie

- Wydarzenia testowe TB-TEST 6138–6155 usunięte przez API (soft delete; realizacje 3530–3544 utworzone automatycznie dla typów serwis/montaż itd. zniknęły razem z nimi, protokołów/wycen nie zostało). Notatka z 1 załącznikiem zostaje przy skasowanym 6145.
- Firma interwencyjna TB-TEST (id 2) + 2 załączniki usunięte.
- Sesje `diagtb-*` usunięte. Przeglądarki zamknięte (brak procesów chromium z tej sesji).
