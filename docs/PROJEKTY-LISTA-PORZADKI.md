# Lista projektów CCTV (`/technical/projekty`) — porządki i autorstwo

Data: 2026-11-28. Zakres: `frontend/src/pages/Monitoring.tsx`, `frontend/src/components/monitoring/ProjectRowMenu.tsx`,
`src/routes/monitoring.ts`, `src/db/schema.ts` (kolumna `updated_by`), migracja `0127_monitoring_projects_updated_by`,
typy w `frontend/src/lib/api.ts`, dwa dopiski w `frontend/public/monitoring/designer.html`, test
`scripts/test-monitoring-authorship.ts`. Nic niezacommitowane.

## Problemy stanu „przed” (zrzuty na kopii bazy, 1440 i 390)

1. Nie widać, kto projekt założył ani kto go ostatnio zmieniał — w bazie nie było nawet kolumny „kto edytował”.
2. Pięć ikon akcji bez podpisów w każdym wierszu (designer, dokument z wizji, wycena, edycja, usuń) — usuń obok
   edycji, nic nie jest główną akcją.
3. Kolumna „Nr oferty” pokazuje numer PROJEKTU (myląca nazwa).
4. Adres w osobnej kolumnie zawija się do 5–6 linii (adresy z geokodera) i rozpycha wiersze; nazwy też łamane.
5. Daty jako surowe `2026-08-07 07:00` w dwóch liniach, bez względnego „kiedy”.
6. Kolumna „Obiekt” prawie zawsze `-`; powiązanie z szansą (Faza 3) w ogóle niewidoczne.
7. Brak licznika projektów, brak filtra osoby i statusu.
8. Telefon: tabela przewijana w bok, akcje i daty poza ekranem, filtry „Kamer od/do” rozjechane.

## Co zrobione

**Backend**
- `monitoring_projects.updated_by` → `users.id` (ON DELETE SET NULL). Helper `touchedBy(c)` / `touchProject(c, id)`
  w `src/routes/monitoring.ts` ustawia `updated_by` + `updated_at` razem.
- Lista `GET /monitoring` i `GET /monitoring/by-object/:id` zwracają dodatkowo (funkcja `listExtras`):
  `createdByUser`, `updatedByUser` (`{id, name}` albo `null`), `lead` (`{id, title, clientName, deleted}`),
  `offersCount`. Nazwa = `display_name` albo e-mail. Usunięte konto → `null` → front pokazuje „—”.
  Projekt nigdy nieedytowany z pustym `updated_by` → „edytował” = autor (`updated_at == created_at`). Dotyczy już tylko
  starych wierszy: `createProjectForLead` (`src/lib/lead-projects.ts`, projekt z karty szansy) ustawia `updated_by` sam.
- **Szansa przy projekcie — decyzja (2026-11-28, P4 testu):** tytuł szansy i klient są widoczne dla KAŻDEGO konta
  z dostępem do listy projektów (`technical/projekty`), także bez kluczy handlowych. Świadomie: technik robiący projekt
  na prośbę handlowca musi wiedzieć, czego projekt dotyczy. Link do karty szansy — tylko z `handlowy/leady`.
  Szansa w KOSZU: lista zwraca `{id, title: "Szansa usunięta", clientName: null, deleted: true}` (front dopisuje
  „(w koszu)”) — skasowanej szansy nie pokazujemy z nazwy ani klienta.
- `GET /monitoring/:id` zwraca `updatedByName` oraz `dataSavedAt` / `dataSavedByName` (P3 testu 2026-11-28): kto i kiedy
  zapisał STAN — znacznik w pamięci z `PUT /:id/data`, ważny tylko gdy jego czas = bieżące `updated_at` (ostatnie dotknięcie
  było zapisem stanu). Po późniejszym zdjęciu/planie/metadanych albo po restarcie serwera → `null`.
- `PUT /monitoring/:id` zapisuje i przestawia autorstwo TYLKO przy faktycznej zmianie pola (wcześniej każdy PUT,
  także bez zmian, bumpował `updated_at`) — zapis formularza / okna oferty bez edycji nie robi z czytelnika edytującego.

**Ścieżki zapisu ustawiające `updated_by` (+ `updated_at`)**
| Trasa | Uwagi |
|---|---|
| `POST /monitoring` | `updated_by = created_by` = zakładający |
| `PUT /monitoring/:id` | nazwa, adres, notatki, oferta (dokument z wizji), obiekt — tylko gdy coś się zmieniło |
| `PUT /monitoring/:id/data` | zapis z designera; tędy idą też **przywrócenie wersji** i **scalenie zmian** we wspólnej pracy (designer zapisuje wynik zwykłym PUT z `?base`) |
| `POST /monitoring/lead-requests/:rid/project` (podpięcie istniejącego projektu) | zmienia `lead_id`/`object_id` |
| `POST /:id/photos`, `PUT/DELETE /photos/:id` | zdjęcia z wizji są częścią projektu (dokument) — NOWE: wcześniej nie ruszały `updated_at`. `PUT` tylko przy faktycznej zmianie podpisu / „uwagi” / kolejności |
| `POST /:id/overlays`, `PUT/DELETE /overlays/:id` | plany/podkłady — NOWE jak wyżej. `PUT` tylko przy zmianie treści planu (położenie, obrót, nazwa, kolejność, blokada, metadane); `visible` i `opacity` to stan widoku — zapisują się w wierszu planu, ale autorstwa nie ruszają |

**Nie ruszają autorstwa:** wszystkie GET (w tym `/version`, otwarcie designera), `PUT /:id/data` z identyczną treścią
(`unchanged`, różnica tylko w kadrze/podkładzie), `PUT /:id` bez zmian (oferta porównywana po `parseOffer` — `''`/brak pola
= wartości domyślne, więc „Generuj ofertę” bez edycji nie jest zmianą), `PUT` zdjęcia/planu bez zmiany treści,
ukrycie planu i suwak przezroczystości, wersje i kopie automatyczne
(`POST/PUT/DELETE /snapshots`), import DWG (sam job; plan powstaje dopiero przez `POST /overlays`), `POST …/done`
prośby (zmienia prośbę, nie projekt). Zmiana `updated_at` przy zdjęciach/planach jest bezpieczna dla `/version`:
cache przelicza `dataVersion` z kolumny `data`, która się nie zmienia → designer nie widzi fałszywego konfliktu.

**Migracja `0127_monitoring_projects_updated_by.sql`**, wpis w dzienniku `idx 127`, `when 1789300034000` (orkiestrator obniżył z 1795868900000 do konwencji „ostatni + 1000”, także we wpisie `__drizzle_migrations` bazy dev)
(bieżący czas, większy od 0126 = 1789300033000). Backfill: `monitoring_snapshots` nie ma kolumny autora, więc
jedyne źródło to `created_by` → `UPDATE … SET updated_by = created_by WHERE created_by IS NOT NULL`. Na bazie dev
wszystkie 16 projektów ma `created_by = NULL` (sprzed 0125) → po migracji „Utworzył/Edytował: —” do pierwszej edycji.
Migracji NIE uruchamiałem na `data/alfa.db`.

**Front (`Monitoring.tsx`)** — wariant „filtrowanie w przeglądarce” wzorca list (projektów są dziesiątki):
- Kolumny: Nr · Projekt (nazwa do 2 linii + adres w jednej linii z pełnym w podpowiedzi) · Obiekt / szansa
  (link do obiektu; szansa z klientem, link tylko z `handlowy/leady`, w koszu → „(w koszu)”) · Status ·
  Kamery · Utworzył · Ostatnio edytował (osoba + data względna, pełna w podpowiedzi) · „Otwórz” + menu „⋯”.
- Status wyliczany (projekty nie mają pola statusu): Pusty (bez elementów planu) / W projekcie / Wyceniony
  (`offersCount > 0`).
- Sortowanie po każdej kolumnie (nowy klucz `status`), domyślnie „Ostatnio edytował” malejąco; remis → data edycji, nazwa.
- Filtry: szukaj (też obiekt, szansa, klient, osoby, `#id`), status, osoba + rola (utworzył lub edytował /
  utworzył / ostatnio edytował), dotychczasowe: zmiana (7/30/90 dni), kamery (tryb, od/do), „Wyczyść filtry”, licznik.
- Menu wiersza (`ProjectRowMenu`, portal + `fixed`, bez Radix DropdownMenu): Dokument z wizji, Wyceń (z `technical/oferty`),
  Edytuj dane projektu, Usuń (czerwone, za kreską). Formularz edycji pokazuje autorstwo z pełnymi datami.
- Telefon (`< md`): karty (nazwa → designer, który sam mówi „działa na komputerze”; status; menu; powiązanie;
  „Edytował/Utworzył”), sortowanie selectem, druga linia filtrów za „Więcej filtrów”.
- Zachowane `data-testid`: `projekty-sort-{id,name,object,address,cameras,created,updated}`, `projekty-filter-updated`,
  `projekty-filter-cameras-mode`, `projekty-filter-min/max`, `projekty-filters-clear`, `projekty-obiekt-link`,
  `projekty-obiekt`. Nowe: `projekty-search`, `projekty-filter-status`, `projekty-filter-person(-role)`, `projekty-new`,
  `projekty-summary(-mobile)`, `projekty-sort-status`, `projekty-sort-mobile`, `projekty-filters-toggle`,
  `projekty-table`, `projekty-row-<id>`, `projekty-open-<id>`, `projekty-menu-<id>`, `projekty-menu-{doc,quote,edit,delete}-<id>`,
  `projekty-status-<id>`, `projekty-created-<id>`, `projekty-updated-<id>`, `projekty-cards`, `projekty-card-<id>`,
  `projekty-szansa(-link)`, `projekty-form-authorship`.

**Designer** — jedyny dopisek: toasty „Wczytano zmiany innej osoby (zapis z 12:30, Anna Nowak)” i „Połączono…”
(oraz godzina w oknie kolizji) biorą godzinę i nazwisko z `dataSavedAt`/`dataSavedByName` (przez `textContent`, bez HTML).
Gdy ostatnim dotknięciem nie był zapis stanu — komunikat bez godziny i nazwiska.

## Weryfikacja

- `tsc` backend i front: 0 błędów; eslint na zmienionych plikach czysty.
- Na kopii (`test-on-copy`): `test-monitoring-authorship` 28 OK, `test-monitoring-object-link` 22, `test-monitoring-plan-images` 17,
  `test-bughunt-11-d3` 62, `-t1` 51, `-t2` 77 — wszystkie przeszły.
- Przeglądarka: drugi backend na kopii (port 4027, poczta/push wyłączone), zrzuty w scratchpadzie `pkg-e/`
  (`przed-*.png`, `po-*.png`). Zapis z prawdziwego designera jako „Anna Nowak” (inny użytkownik, `addCamera` w designerze) →
  na liście w kolumnie „Ostatnio edytował” Anna Nowak, filtr osoby ją znajduje.

## Pułapki

- `test-on-copy.ts` nie działa z `TMPDIR` ustawionym na scratchpad (tsx: `EADDRINUSE …pipe`) — uruchamiać bez nadpisywania.
- Kopia bazy dev ma w `cma_mail_settings` włączony import poczty — przed postawieniem drugiego backendu wyłączyć
  `import_enabled/patrol_enabled/send_enabled` i wyczyścić hasło, inaczej poller IMAP rusza na kopii.
- Migracje innych ekip dopisane po 0127 muszą mieć `when > 1789300034000`, inaczej migrator je po cichu pominie
  (Paczka D używa `when` z 2026-09 — jej kolejna migracja z `when` 1789300034000 zostałaby pominięta).

## Czego nie zrobiono

- „Duplikuj projekt” — nie ma takiej funkcji w backendzie; nie dodawałem.
- Projekty sprzed 0125 nie mają autora i nie da się go odtworzyć (wersje nie mają autora, activity_log nie loguje projektów).
