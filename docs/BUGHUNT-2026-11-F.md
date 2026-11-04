# Bughunt 2026-11-F — fala 2 na poprawki D1–D3 (zasięg techników) + Mapa techników

Rewir: `frontend/src/lib/technician-range.ts`, `components/calendar/TechnicianPickerDialog.tsx`, sekcja „Kto”
i `dirty` w `CalendarEventDialog.tsx`, `components/technicians/TechniciansMap.tsx`. Bez napraw, same zarzuty.

Dowody (scratchpad `/tmp/claude-1000/-config-workspace-programming-alfa-app/91bc29fc-ddbd-45ff-9073-d7d7fed0e8ad/scratchpad/`):
- `bhf-probe.mts` — czyste funkcje (tsx, Node 22); `scripts/test-technician-range.ts` — 57 OK.
- `bhf-shots.mjs` (+ log `bhf.log`), `bhf-edit.mjs` — Playwright na dev 4000/4001, wydarzenie **#5964** (Biuro,
  technicy 8+9, obiekt 1213 w woj. lubelskim) otwierane `?event=5964` → „Edytuj”, **bez zapisu** (zamknięcie przez
  „Odrzuć zmiany”; `updated_at` i przypisani #5964 przed/po identyczni). Technicy 8/9/10 chwilowo ustawieni PUT-em
  (8 = Kielce + [świętokrzyskie, mazowieckie], 9 = sama baza Gdańsk, 10 = same [lubelskie]) i przywróceni
  (obszar = jak przed testem, wszystko NULL/`[]`; zmienia się tylko `updated_at`). Tokeny `bhfwaveK2/K3` usunięte.
  Zero błędów konsoli/pageerror. Zrzuty: `bhf-out/*.png`.

## F1 — WYSOKA: Mapa techników przykrywa listy rozwijane filtrów i okno „Edytuj technika”
**Zarzut.** Kontener mapy w `TechniciansMap.tsx` nie tworzy własnego kontekstu nakładania (`isolate`), więc panele
Leafleta (z-index 200–700) konkurują z portalami Radixa (`z-50`) w kontekście głównym i wygrywają:
- otwarte Selecty „Status / Typ / Technik” rysują się POD mapą — widać tylko kilkupikselowy pasek nad mapą,
  opcji nie da się kliknąć myszą (działa tylko klawiatura). `elementFromPoint` w środku opcji „Wszyscy” →
  `path.leaflet-interactive`.
- ołówek „Edytuj technika” z listy obok mapy otwiera Dialog, a mapa (bez przyciemnienia) leży NA dialogu
  i zasłania środek formularza (m.in. sekcje nad „Obszar działania”); wielokąty województw przechwytują kliknięcia.
W `technik/mapa/JobsMap.tsx` jest to opisane i rozwiązane (`relative isolate`, komentarz „`isolate` jest tu
OBOWIĄZKOWE”) — tutaj tego brakuje.
**Dowód.** `bhf-shots.mjs` → `SELECT option Wszyscy … elementFromPoint: path.leaflet-interactive`, zrzut
`M-select-otwarty.png` / `M-select-tech.png` (lista ucięta do paska nad mapą); `bhf-edit.mjs` → `M-edit-dialog.png`
(mapa na wierzchu dialogu). Playwright musiał wybierać opcje klawiaturą, kliknięcie myszą kończyło się timeoutem.

## F2 — ŚREDNIA: odznaczenie wybranego technika spoza zasięgu chowa jego chip (bez powrotu bez „Więcej…”)
**Zarzut.** W trybie `range` `visibleAssignees` pokazuje „w zasięgu ∪ wybrani”. Jedno (np. przypadkowe) kliknięcie
w chip wybranego spoza zasięgu usuwa go z listy — żeby cofnąć, trzeba otworzyć panel i wyłączyć filtr. Dotyczy
głównie edycji istniejących wydarzeń, gdzie przypisani zwykle są „spoza” (dziś nikt nie ma obszaru — po pierwszym
uzupełnieniu obszarów każde stare wydarzenie trafia w ten przypadek). To samo w panelu: przy filtrze „Tylko
w zasięgu” odznaczony wiersz spoza zasięgu znika z listy.
**Dowód.** E2: przed `[ ]Sajdak woj. lubelskie | [x]Jaworski ~140 km spoza województw | [x]Brodzicki ~442 km` →
po kliknięciu Brodzickiego `Brodzicki widoczny: 0` (`E2-po-odznaczeniu-spoza.png`); panel: `wiersz 8 przed: 1` →
`po odznaczeniu: 0`.
**Sugestia (do decyzji):** zbiór „wybranych” do widoczności liczyć z `initialRef`/ze stanu przy otwarciu (chip
zostaje do zamknięcia dialogu), w panelu — z `selectedIds` przy otwarciu.

## F3 — NISKA: w trybie „nikt nie ma obszaru” wiersz zasięgu i chipy mówią rzeczy sprzeczne/hałaśliwe
**Zarzut.** Stan produkcyjny (8/8 bez obszaru): wiersz `cal-tech-range` brzmi „W zasięgu obiektu (woj. lubelskie):
**0** z 3 · **2 wybranych spoza zasięgu** · Nikt nie ma ustawionego obszaru — pokazuję wszystkich.” — „spoza
zasięgu” przy braku jakichkolwiek obszarów jest mylące, a każdy chip dostaje kursywą „bez obszaru” (3× w jednej
linijce, przy 8 technikach chipy łamią się na więcej wierszy niż przed zmianą). Przy każdym wydarzeniu z obiektem.
**Dowód.** E1 `who:` (log), zrzut `E1-kto-edycja.png`; `bhf-probe.mts`: `no-area mode … extraSelected(sel=[1,2]) 2`.
**Sugestia:** w trybie `no-area` nie liczyć „spoza zasięgu” i nie pokazywać plakietek (albo cały wiersz skrócić do
„Nikt nie ma ustawionego obszaru · Więcej…”).

## F4 — NISKA: panel — przy szukaniu z filtrem „Tylko w zasięgu” komunikat twierdzi, że nikt nie jest w zasięgu
**Zarzut.** `visible.length === 0 && onlyInRange` → „Nikt nie ma tego obiektu w zasięgu — odznacz „Tylko
w zasięgu””, także gdy w zasięgu są inni, tylko nie pasują do frazy (w nagłówku jednocześnie „w zasięgu: 1 z 3”).
**Dowód.** E2: szukaj „Brodz” przy filtrze → dokładnie ten komunikat (`E2-panel-szukaj.png`).

## F5 — NISKA: Mapa techników — wybór technika bez województw / bez obszaru
- Technik **tylko z bazą** (9): wszystkie 16 województw blednie (`#94a3b8@0.04` ×16), legenda „■ Zakres: Wojtek
  Brodzicki” z czerwoną próbką, choć nic nie jest czerwone; brak okręgu 100 km, który w kalendarzu decyduje o jego
  zasięgu — mapa nie pokazuje realnego zakresu takiego technika.
- Technik **bez obszaru** (11, archiwalny): mapa zostaje tam, gdzie była (zoom 8 z poprzedniego wyboru), wszystko
  blednie, legenda „Zakres: Daniel Styczewski” — bez informacji „bez obszaru” na mapie (plakietka jest tylko na liście).
**Dowód.** log `M sel 9 …`, `M sel 11 …`, zrzuty `M-sel-9.png`, `M-sel-11-bez-obszaru.png`.

## F6 — NISKA: Mapa techników — wybór „wraca” po zmianie filtra tam i z powrotem
`selected` (string) nie jest zerowany, gdy technik wypada z filtrów — tylko maskowany. Wybór archiwalnego (11) →
„Aktywni” (select „Wszyscy technicy”, legenda skali) → „Wszyscy” → znów „Zakres: Daniel Styczewski”, select
„Daniel Styczewski”, mimo że użytkownik w międzyczasie widział „wszyscy”. Kadr mapy przez cały czas na starym
techniku. Dowód: log `M po Aktywni` / `M po Wszyscy`.

## F7 — NISKA: technik w słowniku dialogu, którego nie ma w `ranked`, znika w trybie `range`
`visibleAssignees` w trybie `range` chowa każdego spoza `ranked` (np. technik dodany po załadowaniu pełnej listy
w `useTechnicianRange` — hook ładuje ją raz na otwarcie, słownik `cfg.assignees` osobno). Nie ma go też w panelu.
Wąskie okno. Dowód: `bhf-probe.mts`: `visible sel=[] [1]` dla listy `[1,2,3,99]` (99 spoza `ranked`).

## Sprawdzone — bez zarzutu
- **D3 / `dirty` (edycja istniejącego #5964, technicy [8,9])**: „Zastosuj” bez zmian → czysto; odznacz → brudny;
  zaznacz z powrotem (kolejność [9,8]) → czysto; dodanie trzeciego chipem → brudny, odjęcie → czysto; to samo przez
  panel (dodaj → brudny, odejmij → czysto); usunięcie przypisanego → brudny i pytanie „Odrzucić niezapisane zmiany?”
  przy zamykaniu. `mergePickerSelection` bez zmian zbioru zwraca tę samą tablicę, dodani doklejani wg dystansu,
  usunięci wypadają. `sameIdSet` ignoruje duplikaty — formularz duplikatów nie wytwarza (`toggleAssignee`, merge),
  a tabela `calendar_event_assignees` ma PK (event, technik), kolejność nie jest utrwalana jako znacząca.
  `dirty` nie bramkuje zapisu (payload zawsze z `form.assigneeIds`), więc „niebrudna” zmiana kolejności nic nie gubi.
- **D1 fallback**: nikt bez obszaru → wszyscy + informacja, filtr panelu startuje wyłączony; obszary są, ale nikt
  nie obejmuje → wszyscy; województwo obiektu nieznane + technik tylko z województwami → `none-in-range` → wszyscy;
  technicy jeszcze się nie załadowali (`ranked=[]`) → `no-area` → wszyscy (bez znikania chipów); obiekt bez
  współrzędnych / wyczyszczony → `target` null → stara lista bez wiersza zasięgu.
- **D2 sortowanie**: w zasięgu najpierw (Sajdak bez bazy przed Jaworskim ~140 km i Brodzickim ~442 km), w grupie po
  dystansie, bez bazy na końcu grupy.
- Kalendarz handlowy: `rangeEnabled` wymaga `technical` → `useTechnicianRange(null,false)` nie woła API, chipy =
  `assigneeList`; zmiana `dirty` (zbiór) dotyczy też `salespersonIds` i jest równoważna. `/technik` nie używa
  `CalendarEventDialog` (lista użyć: CalendarPage, Handlowy*, ObjectDetails/ObjectForm, asystent) — bez regresji.
- Mapa techników: tylko z województwami (10) → `fitBounds` województwa (zoom 7), czerwone 1; z bazą+woj. (8) →
  `setView` zoom ≥8, 2 czerwone; 0 techników (Aktywni + Zewnętrzni) → „0 techników · Brak techników dla wybranych
  filtrów”, 16 pustych województw; „Cała Polska” → zoom 6; „Wszyscy” → licznik „Bez obszaru: 5”; mobile 390 px bez
  poziomego scrolla (`M-mobile.png`).
