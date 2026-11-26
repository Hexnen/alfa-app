# Pipeline leadów — Faza 3: projekt z karty szansy, powiązania, prefill (kontrakt, 2026-11-26)

Plan: `docs/PIPELINE-LEADOW-PLAN.md`. Decyzje (wiążące, UX nadrzędny): `docs/PIPELINE-LEADOW-DECYZJE.md`.
Tło: `PIPELINE-LEADOW-ANALIZA-B.md` (projekt → oferta: co się mapuje, błędy from-monitoring), `-ANALIZA-C.md` (§1.3 wiersze 6–6d, §1.6 opcja B: dostęp wierszowy do designera po szansie), `-ADWERSARZ-2.md` (designer ma trasy bez identyfikatora projektu; handlowiec nie pisze do kalendarza technicznego). Zrobione: kontrakty Faz 0–2 (sekcje API i Raport), przeglądy `PIPELINE-FAZA-1-PRZEGLAD.md`, `PIPELINE-FAZA-2-PRZEGLAD.md` (wzorce luk, których NIE wolno powtórzyć: id jako nie-cyfry, podpięcie cudzego klienta po NIP-ie → zapis, brak ponownego sprawdzenia w transakcji).

## Decyzje dotyczące projektu
- Projekt jest opcjonalny, dostępny dopiero przy komplecie „wizji” (firma + obiekt z adresem) — sprawdzane przez `readiness` z Fazy 2.
- Robi go handlowiec sam ALBO technik na prośbę handlowca. Projekt nigdy nie jest bramką etapu.
- Oferta może (nie musi) powstać z projektu; zlecenie wypełnia się w kolejności oferta > projekt > szansa.
- Handlowcom NIE nadajemy `technical/projekty` ani `technical/szablony`.

## Zasady wspólne
Bez commitów, bez `npm install`, nie ruszać `src/index.ts`, nie restartować/nie ubijać procesów, testy tylko na kopii bazy (`PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/<krótka> npx tsx scripts/test-on-copy.ts scripts/<test>.ts`). Migracja addytywna, tworzona NA KOŃCU pracy po sprawdzeniu dziennika migracji (inny agent może w międzyczasie dodać kolejną po 0124 — weź następny numer i większy `when`; pamięć `migration-when-ordering.md`). Postęp na bieżąco w „Raport”. Do orkiestratora maks. 12 linii.

## Agent P3 — backend (NIE dotyka `frontend/` ani `frontend/public/monitoring/designer.html`)
Ścieżki: `src/routes/monitoring.ts`, `src/routes/camera-models.ts`, mapa uprawnień (punktowo — wpisy `/monitoring`, `/camera-models`), nowe trasy projektu szansy (w `monitoring.ts` albo osobnym pliku routera; w `src/routes/leads.ts`, `offers.ts`, `orders.ts`, `src/lib/lead-readiness.ts` TYLKO punktowe dopięcia — równolegle agent R3 naprawia tam znaleziska przeglądu; nie reformatuj, nie ruszaj jego fragmentów: win/odnowienie/apply-to-object/uprawnienia zapisu kartoteki), `scripts/test-pipeline-faza3.ts`.
1. **Powiązania (migracja):** `monitoring_projects.lead_id`, `offers.monitoring_project_id`, `orders.offer_id` (sprawdź, które już istnieją — nie dubluj). `from-monitoring` zapisuje powiązanie oferta ↔ projekt; oferta z projektu szansy dostaje `leadId`, handlowca, klienta i obiekt szansy.
2. **Projekt z karty szansy:** `POST /leads/:id/project` (klucz `handlowy/leady` edit + widoczność szansy + `readiness` „wizji” spełnione, inaczej 400 z `missing`): zakłada projekt z `lead_id`, nazwą, adresem/pinezką i obiektem szansy; `GET /leads/:id/projects` — lista projektów szansy (skrót: id, nazwa, liczba kamer wg typu, miniatura jeśli jest, kto i kiedy). Jedna szansa może mieć kilka projektów (warianty) — opisz.
3. **Dostęp wierszowy do designera:** WSZYSTKIE trasy `/monitoring/:id*` (odczyt, zapis danych, zdjęcia, plany/overlaye, DWG, snapshoty, usuwanie) przepuszczają konto bez `technical/projekty` wyłącznie wtedy, gdy projekt ma `lead_id` widocznej dla pytającego szansy (wzorzec `calendar-scope`: jedna funkcja `assertProjectAccess` wołana w KAŻDEJ trasie; zapis wymaga `handlowy/leady` edit). Lista `GET /monitoring` dla takiego konta = tylko projekty jego szans. `/monitoring/pick/objects` dla handlowca niedostępne. Trasy designera bez identyfikatora projektu (zidentyfikuj wszystkie) — dla handlowca niedostępne albo zawężone; opisz każdą. `GET /camera-models` tylko do odczytu dla `handlowy/leady` (zapis nadal `technical/szablony`). Id w ścieżce wyłącznie cyfry.
4. **„Poproś technika o projekt”:** `POST /leads/:id/project-request` (handlowiec; opcjonalna notatka i termin) — tworzy zadanie w kalendarzu TECHNICZNYM (istniejący typ wydarzenia — wybierz właściwy, np. zadanie/wizja; opisz) z linkiem do szansy i obiektu, bez przypisanego technika albo z przypisanym wg istniejących reguł; handlowiec nie dostaje przez to dostępu do kalendarza technicznego; szansa zwraca stan prośby (oczekuje / projekt gotowy — gdy technik podepnie projekt pod szansę). Technik z `technical/projekty` może założyć/podpiąć projekt do szansy z prośby (`lead_id`), widząc minimum danych szansy potrzebne do projektu (klient, obiekt, adres, usługi, notatka) — bez kwot.
5. **Oferta z projektu z karty szansy:** `POST /leads/:id/offer-from-project` (albo rozszerzenie istniejącego `from-monitoring`) dostępne dla handlowca dla projektów jego szans; mapuje to, co dziś da się zmapować (ANALIZA-B pkt 5: liczba kamer wg typu, słupy heurystycznie, metry kabla, NVR/szlaban/budka), gdy katalog (pakiety/towary) na to pozwala; gdy katalog jest pusty — czytelny błąd „brak pakietów w katalogu — uzupełnia dział techniczny” zamiast 400 bez wyjaśnienia; minimum zawsze: liczba kamer przeniesiona do oferty i szansy.
6. **Prefill wygranej:** `win-prefill` — priorytet oferta > projekt > szansa (liczba kamer z projektu, gdy brak oferty); źródło `project`.
7. **Testy `scripts/test-pipeline-faza3.ts`:** handlowiec A vs B na każdej trasie designera (odczyt i zapis, wszystkie warianty id nie-cyfrowe), konto bez kluczy, technik, projekt bez `lead_id` niewidoczny dla handlowca, prośba o projekt, oferta z projektu, prefill. Istniejące `test-monitoring-plan-images` i testy Faz 0–2 zostają zielone.
PIERWSZY KROK: wpisz „API (ustalone przez P3)” niżej.

## Agent F3 — frontend (po P3)
Karta szansy: sekcja „Projekt” (aktywna przy komplecie „wizji”, inaczej wyszarzona z listą braków): „Otwórz projekt” (designer osadzony/otwierany z powrotem na kartę szansy), „Poproś technika o projekt” (notatka, termin, stan prośby), lista projektów szansy z miniaturą i liczbą kamer, „Zrób ofertę z projektu”. Designer dla handlowca: bez funkcji wymagających kluczy technicznych (ukryte, nie 403), biblioteka szablonów kamer tylko do odczytu. Technik: w zadaniu z prośby przycisk „Załóż projekt dla szansy”. Dostosowanie do zmian „[zm. R3]” z Fazy 2 oraz zaległości F2b (LeadMoveSheet zna rodzaj szansy; kolumna Wizja wyszarzona dla odnowień; filtr `?kind=`).

## API (ustalone przez P3)
Wersja 1 (2026-11-26). Koperta jak w Fazach 0–2 (`{success,data}` / `{success:false,error,code?}`), cudzy wiersz = 404 (jak nieistniejący), kwoty NETTO. Zmiany po starcie oznaczam **[zm. N]**. Id w ścieżce WYŁĄCZNIE cyfry (`12.0`, `0x1`, `+1`, `1e0`, `%20`… = 404).

### 0. Model (migracja `0125_pipeline_faza3_projects`, addytywna)
- `monitoring_projects.lead_id` (FK `leads`, ON DELETE SET NULL, indeks) — projekt szansy. Jedna szansa → wiele projektów (warianty: „wariant 2”, „wersja z PTZ”…), każdy osobny wiersz; projekt należy do co najwyżej jednej szansy.
- `monitoring_projects.created_by` (FK `users`, SET NULL) — „kto założył” (stare projekty: NULL).
- `offers.monitoring_project_id` (FK `monitoring_projects`, SET NULL, indeks) — oferta z projektu (z `from-monitoring` i z karty szansy).
- `orders.offer_id` — **NIE dodane**: powiązanie już jest w drugą stronę, `offers.order_id` (ustawia je akceptacja oferty i wygrana z ofertą). Zlecenie → oferta: `SELECT id FROM offers WHERE order_id = ?`.
- Nowa tabela `lead_project_requests` (prośba handlowca o projekt): `id, lead_id (FK CASCADE), event_id (FK calendar_events SET NULL), note, due_date, status ('pending'|'done'|'cancelled'), project_id (FK monitoring_projects SET NULL), requested_by (FK users), done_by, created_at, done_at`.

### 1. Dostęp do `/monitoring` (designer, lista projektów)
- `API_TAB_MAP`: `/monitoring` → `tabs: [technical/projekty, handlowy/leady]`, `writeTabs: [technical/projekty, handlowy/leady]`; `/camera-models` → `tabs: [technical/szablony, handlowy/leady]`, `writeTabs: [technical/szablony]` (handlowiec czyta bibliotekę szablonów, zapis 403).
- W routerze (`src/lib/monitoring-scope.ts`, `assertProjectAccess` wołane w KAŻDEJ trasie z projektem):
  - **tryb pełny** = admin albo `technical/projekty` (view do odczytu, edit do zapisu) — wszystko jak dotąd;
  - **tryb szansy** = pozostałe konta: odczyt wymaga `handlowy/leady: view`, zapis `handlowy/leady: edit` (inaczej 403); projekt widoczny WYŁĄCZNIE, gdy ma `lead_id` szansy nieusuniętej i widocznej dla konta (`canSeeLead`, sales-scope), inaczej 404 „Projekt nie istnieje”. Mieszane konto „Projekty: view + Leady: edit” czyta wszystko, zapisuje tylko projekty szans.
  - Tryb szansy: `GET /monitoring` = tylko projekty widocznych szans; `GET /monitoring/by-object/:objectId` = j.w. zawężone; `GET /monitoring/pick/objects` = 403; `POST /monitoring` = 403 („Projekt szansy zakłada się z karty szansy”); `PUT /monitoring/:id` z `objectId` innym niż obecny = 403; `/monitoring/lead-requests*` = 403.
  - `leadId` w ciele `POST/PUT /monitoring` jest IGNOROWANY — powiązanie z szansą ustawiają tylko trasy niżej.
- Odpowiedzi `GET /monitoring`, `GET /monitoring/:id`, `by-object` niosą nowe pola wiersza: `leadId: number|null`, `createdBy: number|null`.
- Nowa trasa `GET /monitoring/:id/thumbnail` → bajty pierwszego zdjęcia projektu (`image/jpeg|png|webp`, `Cache-Control: private, max-age=300`) albo 404 „Brak miniatury” (designer nie robi zrzutów mapy — miniatura = pierwsze zdjęcie z wizji).

### 2. Projekty szansy (router `src/routes/lead-projects.ts`, prefiks `/leads`, klucz jak `/leads`: odczyt `handlowy/leady|pulpit`, zapis `handlowy/leady: edit`; szansa poza zasięgiem / w koszu = 404)
```ts
interface LeadProjectSummary {
  id: number; name: string; address: string; objectId: number | null; leadId: number;
  cameras: number;                                   // łącznie
  camerasByType: Partial<Record<"bullet"|"dome"|"ptz"|"pano"|"lpr"|"inne", number>>;
  poles: number;                                     // słupy/maszty — heurystyka designera: unikalne pozycje kamer (lat/lng do 6 miejsc)
  cableM: number;                                    // Σ cables[].len × (1 + slack/100), zaokrąglone do 1 m
  points: { nvr: number; szlaban: number; budka: number };
  hasThumbnail: boolean;                             // → <img src="/api/monitoring/:id/thumbnail">
  designerUrl: string;                               // "/monitoring/designer.html?id=N"
  createdAt: string; updatedAt: string;
  createdBy: { id: number; name: string } | null;
  offers: { id: number; number: string; status: string }[];  // oferty z tego projektu (offers.monitoring_project_id)
}
interface LeadProjectRequest {
  id: number; leadId: number; status: "pending" | "done" | "cancelled";
  note: string | null; dueDate: string | null; eventId: number | null; projectId: number | null;
  requestedBy: { id: number; name: string } | null; createdAt: string; doneAt: string | null;
}
```
- `GET /leads/:id/projects` → `{ projects: LeadProjectSummary[] /* updatedAt desc */, readiness: { ready: boolean, missing: string[], missingItems: ReadinessItem[] } /* komplet „wizji” */, request: LeadProjectRequest | null /* ostatnia prośba */, packages: { id, name, category, params: {key,label}[] }[] /* aktywne pakiety CCTV do „Zrób ofertę z projektu” */, catalogEmpty: boolean }`.
- `POST /leads/:id/project` (edit) body `{ name?: string, notes?: string }` → 201 `{ project: LeadProjectSummary }`. Prefill: `lead_id`, nazwa = `name` ‖ planowana nazwa obiektu ‖ nazwa obiektu z kartoteki ‖ tytuł szansy (kolejny projekt tej szansy dostaje sufiks „— wariant N”), adres (obiekt z kartoteki albo adres+miasto szansy), `object_id` = obiekt szansy, stan designera `{center, zoom:18, objPin:{lat,lng,address}}` z pinezki (szansa → obiekt → współrzędne z linku Google Maps; bez współrzędnych stan pusty). Błędy: 400 `code:"PROJECT_NOT_READY"` + `missing`, `missingItems` (readiness do etapu „wizja”: klient, kontakt, usługi, obiekt z adresem/pinezką…); 400 `code:"LEAD_CLOSED"` dla szansy przegranej.
- `POST /leads/:id/project-request` (edit) body `{ note?: string (≤2000), dueDate?: "YYYY-MM-DD" }` → 201 `{ request: LeadProjectRequest }`. Ta sama bramka `PROJECT_NOT_READY`/`LEAD_CLOSED`; 409 `code:"REQUEST_PENDING"`, gdy prośba już czeka. Tworzy wydarzenie w kalendarzu TECHNICZNYM: typ `przygotowanie` (praca biurowa przed wyjazdem — bez realizacji, protokołu i rozliczenia), cały dzień w `dueDate` (domyślnie dziś), BEZ technika (rozdziela kierownik), `object_id` = obiekt szansy, tytuł „Projekt CCTV: <tytuł szansy>”, opis: klient, adres, usługi, notatka, „Szansa #N — prośba o projekt #R”. Wydarzenie NIE ma `lead_id` (kolumna jest działu handlowego) — handlowiec nie widzi kalendarza technicznego; stan widzi w `request`.
- `DELETE /leads/:id/project-request` (edit) → 200 `{ request }` — wycofanie oczekującej prośby (status `cancelled`, wydarzenie → `cancelled`); 404, gdy nic nie czeka.
- `POST /leads/:id/offer-from-project` (edit) body `{ projectId: number, packageId?: number | null }` → 201 `{ offer: { id, number }, params: Record<string, number>, warning: string | null }`. Projekt musi należeć do tej szansy (inaczej 404). Oferta: `lead_id`, handlowiec szansy, klient (kontrahent albo prospekt NIP+nazwa), obiekt szansy, `site`/`address` jak `POST /offers {leadId}`, `monitoring_project_id`, notatka „Z projektu CCTV …”, domyślne opisy, auto-przesunięcie szansy na „oferta” (jak `POST /offers`). Parametry z planu: `cameras, cameras_bullet|dome|ptz|pano|lpr, poles, cable_m, nvr_points, barriers, booths` — pakiet bierze te klucze, które ma zdefiniowane.
  - Z `packageId`: sekcja z pakietu rozwinięta parametrami; brak ceny → 400 `code:"CATALOG_INCOMPLETE"` „Brak ceny w kartotece: X — uzupełnia dział techniczny”; pakiet nie istnieje → 404.
  - Bez `packageId` (albo gdy katalog pusty): sekcja CCTV „Kamery wg projektu” z `params` (liczba kamer) BEZ pozycji + `warning` („Brak pakietów CCTV w katalogu — pozycje i ceny uzupełnia dział techniczny” albo „Nie wybrano pakietu — sekcja ma tylko liczbę kamer”). Liczba kamer ZAWSZE trafia do oferty (`params.cameras` sekcji CCTV, więc win-prefill ją widzi) i do szansy (`leads.camera_count`, tylko gdy puste).
- `GET /leads/:id/win-prefill`: `cameraCount` — priorytet oferta > **projekt** (najświeższy projekt szansy z kamerami) > szansa > obiekt; `sources.cameraCount: "project"` (nowa wartość `WinSource`).

### 3. Technik: prośby o projekt (`/monitoring/lead-requests`, tryb pełny: `technical/projekty` view/edit; tryb szansy 403)
```ts
interface LeadRequestBrief extends LeadProjectRequest {
  lead: { id: number; title: string; stage: string; kind: string; clientName: string; clientNip: string;
          objectId: number | null; objectName: string | null; address: string | null; city: string | null;
          mapsUrl: string | null; lat: number | null; lng: number | null; objectKind: string | null;
          services: string[]; cameraCount: number | null; salespersonName: string | null };  // BEZ kwot
  projects: { id: number; name: string; cameras: number }[];   // projekty już podpięte pod tę szansę
}
```
- `GET /monitoring/lead-requests?status=pending|all&eventId=N` → `{ items: LeadRequestBrief[] }` (domyślnie `pending`; `eventId` = prośba za wydarzeniem kalendarza — przycisk w oknie zadania).
- `GET /monitoring/lead-requests/:rid` → `LeadRequestBrief`.
- `POST /monitoring/lead-requests/:rid/project` (`technical/projekty: edit`) body `{ projectId?: number, name?: string }` → 201 `{ project: LeadProjectSummary, request: LeadProjectRequest }`. Bez `projectId` zakłada projekt z prefillem szansy (jak §2); z `projectId` podpina istniejący projekt (bez szansy albo już tej szansy; cudzej szansy → 409 `code:"PROJECT_OF_OTHER_LEAD"`). Prośba → `done` (+ `project_id`, `done_at`). Prośba `cancelled` → 409. Technik NIE może podpiąć projektu pod szansę bez prośby.
- `POST /offers/from-monitoring/:projectId` (biuro/technik, bez zmian uprawnień): zapisuje `monitoring_project_id`; projekt z `lead_id` → oferta dostaje `leadId`, handlowca, klienta i obiekt szansy (pola nie podane w body).

## Raport
(podsekcje „### Agent P3”, „### Agent F3”)

### Agent P3
- [krok 1] Kod przeczytany, sekcja „API (ustalone przez P3)” wpisana (wersja 1).
- [krok 2 — KONIEC] Zrobione pkt 1–7. Bez commitów, bez `npm install`, bez dotykania `frontend/`, `designer.html`, `src/index.ts`.

**Pliki.** Nowe: `src/lib/monitoring-scope.ts` (`assertProjectAccess`, `projectVisibleSql`, `requireProjectMode`, `strictId`), `src/lib/lead-projects.ts` (statystyki planu, prefill projektu, bramka „wizji”, prośby, skrót szansy dla technika, `leadProjectCameraCount`, `projectLeadForOffer`), `src/routes/lead-projects.ts` (trasy `/leads/:id/project*`, `offer-from-project`), `src/db/migrations/0125_pipeline_faza3_projects.sql` (`when` 1789300032000, po 0124), `scripts/test-pipeline-faza3.ts`. Zmienione: `src/routes/monitoring.ts` (przepisane trasy: kontrola wierszowa w każdej, id `{[0-9]+}`, ciało JSON → 400 zamiast 500), `src/db/schema.ts` (kolumny + `leadProjectRequests`), `src/middleware/auth.ts` (wpisy `/monitoring`, `/camera-models`), `src/routes/index.ts` (montaż routera przed `/leads`), `src/routes/camera-models.ts` (`/:id{[0-9]+}`). Punktowo w plikach R3: `offers.ts` — `export` przy `attachDefaultTextsSync`/`priceSourceSync`, import i 4 linie w `from-monitoring` (szansa projektu, `monitoring_project_id`); `leads.ts` — `WinSource` += `"project"`, jeden kandydat w `pickVal("cameraCount")`, import.

**Trasy `/monitoring` i ich ochrona** (gruba bramka API_TAB_MAP: `technical/projekty` ∨ `handlowy/leady`; zapis: edit jednego z nich; potem w routerze):
| Trasa | Ochrona |
|---|---|
| `GET /monitoring` | `projectVisibleSql` — tryb szansy: tylko projekty nieusuniętych widocznych szans |
| `GET /by-object/:objectId` | j.w. + filtr obiektu |
| `GET /pick/objects` | tylko tryb pełny (handlowiec 403) |
| `POST /monitoring` | tylko tryb pełny (403 „z karty szansy”); `leadId` z ciała ignorowany |
| `GET/PUT/DELETE /:id` | `assertProjectAccess(view/edit)`; PUT w trybie szansy: zmiana `objectId` = 403; `leadId` ignorowany |
| `PUT /:id/data`, `GET /:id/offer`, `GET /:id/thumbnail` (nowa) | `assertProjectAccess` |
| `GET/POST /:id/photos`, `GET/POST /:id/overlays`, `GET/POST /:id/snapshots`, `POST /:id/dwg-import` | `assertProjectAccess` (przed czytaniem ciała) |
| `PUT/DELETE /photos/:photoId`, `PUT/DELETE /overlays/:overlayId`, `GET/PUT/DELETE /snapshots/:snapshotId` | projekt ustalany z wiersza → `assertProjectAccess`; cudzy = 404 „… nie istnieje” |
| `GET /dwg-import/:jobId`, `GET …/image`, `DELETE /dwg-import/:jobId` | projekt z `job.projectId` → `assertProjectAccess`; cudze zadanie = 404 (wcześniej każdy mógł anulować cudzy import) |
| `GET /lead-requests`, `GET /lead-requests/:rid`, `POST /lead-requests/:rid/project` (nowe) | tylko tryb pełny (`technical/projekty` view/edit), handlowiec 403 |
| każdy inny pierwszy segment niż cyfry/słowo trasy | middleware routera → 404 |
Trasy bez id projektu: lista, `by-object` (zawężone), `pick/objects` (403), `POST /` (403), `lead-requests*` (403), `dwg-import/:jobId*` (przez projekt zadania). `/camera-models`: GET dla `handlowy/leady`, zapis tylko `technical/szablony`.

**Decyzje.** Prośba o projekt = typ `przygotowanie` w kalendarzu technicznym (praca biurowa, bez realizacji/protokołu/rozliczenia), cały dzień, bez technika, BEZ `lead_id` na wydarzeniu (kolumna działu handlowego, a `PUT /calendar/events` i tak by ją wyzerował); stan w tabeli `lead_project_requests`. Technik podpina projekt tylko przez prośbę (bez prośby nie wrzuci projektu do cudzego lejka). Bramka projektu = `leadReadiness(..., "wizja")` + szansa nieprzegrana. `orders.offer_id` nie dodane (jest `offers.order_id`). Oferta z projektu bez pakietu/pustego katalogu nie jest błędem — sekcja CCTV z liczbą kamer + `warning`; brak ceny w pakiecie = 400 `CATALOG_INCOMPLETE`. win-prefill: projekt liczy się, gdy WYBRANA oferta nie ma kamer (np. szkic nie jest wybierany — W1).

**Testy (kopia bazy, Node 22).** `tsc --noEmit` backendu czysty. Zielone: `test-pipeline-faza3` (194 asercje: każda trasa designera A/B/bez szansy/kosz × odczyt/zapis, 9 wariantów id × 10 tras × 3 konta, konta bez kluczy/pulpit/technik view+edit/mieszane, szablony, prośba, oferta, from-monitoring, prefill), `test-monitoring-plan-images`, `test-monitoring-object-link`, `test-pipeline-faza2-readiness`, `-faza2-services`, `-faza1`, `-faza0-orders`, `test-leads`, `test-offers`, `test-sales-calendar-perms`, `test-perms-audit`. `test-offers-perms` pominięty — wymaga żywego backendu na 4001 (nie uruchamiany z polecenia).

**Dla frontu (F3).**
1. Karta szansy: `GET /leads/:id/projects` daje wszystko do sekcji „Projekt” (lista, `readiness.missingItems` do wyszarzenia, `request`, `packages`, `catalogEmpty`). Miniatura: `<img src="/api/monitoring/:id/thumbnail">` tylko przy `hasThumbnail`.
2. Designer dla handlowca działa bez zmian tras; należy ukryć: zapis szablonów kamer (`POST/PUT/DELETE /api/camera-models` → 403) i wszystko, co woła `/api/monitoring/pick/objects` lub `POST /api/monitoring`. Strona `/technical/projekty` (Monitoring.tsx) zostaje za `technical/projekty`.
3. Powrót z designera na kartę szansy: projekt ma `leadId` w `GET /api/monitoring/:id`.
4. Technik: w oknie zadania typu `przygotowanie` — `GET /api/monitoring/lead-requests?eventId=<id>&status=all` → przycisk „Załóż projekt dla szansy” (`POST /api/monitoring/lead-requests/:rid/project`), opcjonalnie lista „Prośby o projekt” na stronie Projektów.
5. `WinSource` we froncie += `"project"` (etykieta „z projektu”).
6. Kody błędów: `PROJECT_NOT_READY` (pokaż `missingItems`), `LEAD_CLOSED`, `REQUEST_PENDING`, `CATALOG_INCOMPLETE`, `REQUEST_CANCELLED`, `PROJECT_OF_OTHER_LEAD`.

**Uwagi / ryzyka.** Serwer dev na 4001 nie zna nowych tras ani migracji do restartu (`./alfa restart` — pamięć „dev-backend-watcher-stale”); migracja 0125 nie była uruchamiana na `data/alfa.db`. `stateBodyLimit` w `monitoring.ts` jest zdefiniowany, ale (jak przed zmianą) nieużywany — limit robi `bodyLimitFor` w `index.ts`.

### Agent F3
- [KONIEC] Bez commitów, bez `npm install`, bez dotykania `src/`, `scripts/`, procesów i bazy dev. API P3 (wersja 1) zgodne z tym, co zaimplementowano — brak uwag do P3.

**A) [zm. R3] (Faza 2).**
- Arkusz wygranej (`LeadWinSheet.tsx`): `writeBlock` → bursztynowy baner „Zmianę warunków na tym obiekcie zatwierdza opiekun klienta lub biuro” + notka w stopce, przycisk zapisu znika (zamiast martwego); 403 `OBJECT_OWNER_ONLY` z zapisu też włącza ten stan. `canEditChanges:false` → tabelka „było → będzie” tylko do odczytu i liczona na żywo z pól arkusza (lustro `targetFromWinValues` w `lib/leadReadiness.ts`), pola kamer/abonamentu opisane „po zmianie — łącznie”, `changes` nie wysyłane; `CHANGES_NEED_OBJECTS_EDIT` → reset ręcznych poprawek + komunikat. `earliestChangeDate` → `min` daty + podpowiedź + walidacja przed wysłaniem. `monthlyGi`/`monthlyOfi` → pola „w tym grupa interwencyjna / OFI” przy usługach gi/ofi. `WinSource` += `project` („z projektu”).
- `savedOn: "lead"` (zapis pola obiektu / kontaktu z kartoteki na szansie zamiast w kartotece) → globalny pasek informacji `SalesNoticeBar` (`lib/salesNotice.ts`) na liście i karcie szansy.
- „Wprowadź do kartoteki” (`OrderApplyToObject.tsx`): 409 `SNAPSHOT_STALE` → okno „Kartoteka zmieniła się od wygranej”: powody, tabelka aktualny stan → po wprowadzeniu, przycisk „Wprowadź tę różnicę” (`confirmCurrent` + `stateToken`; pusta różnica → „Oznacz jako wprowadzone”); kolejny 409 pokazuje świeży stan. `request()` w `api.ts` niesie teraz `body` błędu (`apiErrorBody`).
- Filtr rodzaju na kanbanie i liście → serwerowy `?kind=` (bez filtrowania po stronie klienta).

**B) Backlog F2b.** `LeadMoveSheet` zna `kind`: odnowienie → „Wygrana — zmień warunki”, „Wizja” wyszarzona („pomijana przy odnowieniu”). Kanban: podczas przeciągania odnowienia kolumna Wizja wyszarzona („odnowienie pomija wizję”), drop odrzucany.

**C) Faza 3.**
- Karta szansy: sekcja „Projekt CCTV” (`components/sales/LeadProjectSection.tsx`, w prawej kolumnie przed „Obiekt”). Bez kompletu wizji: wyszarzone akcje + lista braków + „Uzupełnij (N)” — pola wypełniane w miejscu (`ReadinessField` instant, bez zmiany etapu). Lista projektów: miniatura (`hasThumbnail`, fallback ikona), kamery wg typów, słupy/kabel/punkty, autor, oferty z projektu (pigułki → oferta), „Otwórz projekt”, „Zrób ofertę z projektu”. „Nowy projekt”/„Wariant projektu” → `POST /leads/:id/project` i od razu designer w tej samej karcie z `?back=/handlowy/leady/N`. „Poproś technika o projekt” (notatka, termin, domyślnie dziś+3) → baner stanu „Projekt zlecony technikowi · termin …” z „Wycofaj”; `done` → zielony. Oferta z projektu: wybór pakietu albo „Bez pakietu”; pusty katalog → jasny komunikat, że pozycje i ceny uzupełni dział techniczny; `warning` → ekran wyniku z „Otwórz ofertę”; `CATALOG_INCOMPLETE` → komunikat w oknie. Na telefonie „Poproś technika” jest pierwszym przyciskiem.
- Designer (`designer.html`, punktowo): przycisk „← Szansa” (tylko bezpieczna ścieżka względna z `?back=`, przed wyjściem dopycha zapis `PUT /data`); biblioteka szablonów tylko do odczytu bez `technical/szablony: edit` (klasa `tpl-ro`: ukryte „Nowy”, „Zapisz jako szablon”, formularz, edycja/usuwanie + notka z kłódką; wstawianie kamery z szablonu działa). Designer sam nie woła `pick/objects` ani `POST /monitoring` (to robi strona Projektów) — nic więcej do ukrycia.
- Technik: `components/calendar/LeadRequestEventCard.tsx` w oknie zadania `przygotowanie` kalendarza technicznego (widoczne z `technical/projekty`, tylko gdy za wydarzeniem stoi prośba): skrót szansy bez kwot (klient, NIP, obiekt, adres + mapa, usługi, termin, notatka, handlowiec), „Załóż projekt dla szansy” (designer w nowej karcie) albo „podepnij istniejący projekt” (projekty bez szansy, najpierw ten sam obiekt), po zrobieniu lista podpiętych projektów.

**Sprawdzone.** `tsc -p tsconfig.app.json` czysty; eslint zmienionych plików czysty poza 4 starymi uwagami w `CalendarEventDialog.tsx` (linie 828/1150/1687/2724, nie z F3). Klikanie Playwright na ZAMOCKOWANYM API (skrypt `scratchpad/f3/shots.cjs`, zrzuty desktop 1366 + 390 px w `scratchpad/f3/out`): projekt zablokowany → „Uzupełnij”; lista z miniaturą + prośba czeka; oferta z projektu przy pustym katalogu → ostrzeżenie; prośba → wycofanie; „Nowy projekt” → designer → szablony tylko do odczytu → „← Szansa” wraca na kartę (zapis `PUT /data` przed wyjściem); arkusz wygranej z `writeBlock` (brak przycisku zapisu) i z tabelką tylko do odczytu (kamery 14 → +6, GI 150 w abonamencie), data przed `earliestChangeDate` zablokowana; `SNAPSHOT_STALE` → „Wprowadź tę różnicę” wysyła `confirmCurrent`+`stateToken`; kanban — przeciąganie odnowienia wyszarza Wizję, filtr „Odnowienia” idzie `?kind=`; technik — karta prośby, podpinanie, „Załóż projekt” otwiera `designer.html?id=34`. Bez poziomego scrolla na 390 px.

**Nie zrobione / do decyzji.** Lista „Prośby o projekt” na stronie Projektów (`Monitoring.tsx`) — opcjonalna w kontrakcie, pominięta. Nie klikane na prawdziwym backendzie (dev 4001 bez migracji 0125 do restartu). Miniatura = pierwsze zdjęcie projektu (backend), więc świeży projekt pokazuje ikonę.

### Agent R4 — poprawki po 3. przeglądzie (`docs/PIPELINE-FAZA-3-PRZEGLAD.md`)

Testy regresji: nowy `scripts/test-pipeline-faza3-review.ts` (K3-1, W3-1…3, D3-2…10, D3-1 bez zmian) + dostosowane `test-pipeline-faza3` (4t), `test-pipeline-faza2-review` (K2-1f/g/i, W2-1, W2-2/3), `test-pipeline-faza2-readiness` (5e2/5f–5j). Na kopii zielone: wszystkie z listy R4 poza `test-analytics` — jedna asercja („zdv + ofi = all − bez usług”, różnica 570 zł) psuje się od rekordu QA w żywej bazie (`objects.id 1875 „QA-PIPE FUNDACJA WOŚP”`, linia GI 270 zł, utworzony 2026-11-26 przez testera) — linia GI nie należy do przekroju zdv/ofi; kod analityki nie był ruszany. tsc backend/frontend czyste, eslint zmienionych plików frontu czysty.

- **K3-1 (XSS w `/monitoring/:id/offer`)** — `src/lib/monitoring-offer.ts`: `esc` także `'`, kolory tylko hex (`safeColor`, inne → domyślny) w legendzie i w skrypcie klienta, zdjęcia tylko z poprawnym `data:image/(png|jpeg|webp|gif);base64`, JSON projektu w `<script>` z `</>/&/ / `; skrypt klienta escapuje numer kamery, nazwy punktów/obszarów, pole powierzchni (divIcon/bindTooltip = innerHTML), `POINT_TYPES` przez `hasOwnProperty`. Strona ma `<meta http-equiv="Content-Security-Policy">` z nonce na obu `<script>` (`script-src 'nonce-…' unpkg`, `connect-src/frame-src/object-src/form-action/base-uri 'none'`). `designer.html`: punktowo `esc(cam.num)` w pinie, `esc(cab.len)` w tooltipie kabla, `POINT_TYPES` przez `hasOwnProperty`. Pozostałe renderery HTML (mail zlecenia, podgląd/druk oferty) — sprawdzone, escapują i działają w sandboxowanym iframe, bez zmian.
- **W3-1** — `POST /monitoring/lead-requests/:rid/project`: prośba `done` → **409 `REQUEST_DONE`** [zm. R4]; ponowne podpięcie TEGO SAMEGO projektu → **200** (idempotentnie) [zm. R4]; projekt z `objectId` innym niż obiekt szansy → **409 `PROJECT_OF_OTHER_OBJECT`** [zm. R4]; szansa przegrana → **409 `LEAD_CLOSED`** [zm. R4]. `DELETE /monitoring/:id` w trybie szansy tylko autor projektu, inaczej **403 `PROJECT_NOT_OWN`** [zm. R4] (odczyt/zapis bez zmian). Front: lista „podepnij istniejący” filtruje tylko dopuszczalne projekty.
- **W3-2** — `extendPeriodsToNewEnd` (`src/lib/lead-readiness.ts`): przedłuża tylko okresy usług objętych odnowieniem, które kończyły się ze starym końcem umowy (±1 dzień); bez starego końca umowy nic nie przedłuża.
- **W3-3** — `src/lib/term-limits.ts` (nowy): 1–120 mies., kwoty 0–1 000 000 zł, daty 2000-01-01…(dziś+3 lata start / dziś+14 lat koniec) [zm. R4] — w `POST/PUT /leads` (`estimatedMonthly`, `contractMonths`, `serviceStartDate`), `changes` wygranej, `POST /win` (wszyscy, także admin), `parseOrderFields` (zlecenia), `PUT /offers` (`contractMonths`), apply-to-object (`changes.after`). `POST /win` przy istniejącym obiekcie, konto bez admina/`objects: edit`: odnowienie bez oferty → **403 `RENEWAL_NEEDS_OFFER`** („zmianę warunków bez oferty zatwierdza biuro”) [zm. R4]; odnowienie albo zlecenie z ofertą — stan docelowy musi równać się wyliczonemu z oferty (kwoty ZDW/OFI/GI, kamery, długość umowy), inaczej **403 `CHANGES_NEED_OBJECTS_EDIT`** z `expected` [zm. R4]. Zlecenie bez oferty — jak dotąd; obniżki łapie D3-9. `GET /win-prefill` zwraca `termsLocked` [zm. R4]; LeadWinSheet pokazuje wtedy warunki tylko do odczytu (kłódka) i baner „odnowienie bez oferty — przez biuro”.
- **D3-2** — kosz (`DELETE /leads/:id`) i przegrana (`PUT` / `PATCH stage`) zamykają oczekującą prośbę o projekt (`cancelled`) i jej zadanie w kalendarzu technicznym (`cancelled`, wpis w activity_log, live SSE) — `closeLeadProjectRequests` w `src/lib/lead-projects.ts`.
- **D3-3** — `POST /leads/:id/offer-from-project` na szansie zamkniętej (przegrana/wygrana/zlecenie/zapisana zmiana) → **409 `LEAD_CLOSED`** [zm. R4]. **D3-4** — pakiet spoza kategorii `cctv` → **400 `PACKAGE_NOT_CCTV`** [zm. R4].
- **D3-5** — `POST /leads/:id/project-request`: `dueDate` prawdziwa data, nie wstecz (**400 `DUE_DATE_PAST`**), najwyżej rok naprzód (**400 `DUE_DATE_TOO_FAR`**); najwyżej 3 prośby na szansę na dobę (**409 `REQUEST_LIMIT`**) [zm. R4]. Front: `min` na polu terminu.
- **D3-6** — sufit 80 MiB na projekt (stan + zdjęcia + plany + wersje) przy `PUT data`, `POST photos/overlays/snapshots` → **400 `PROJECT_TOO_LARGE`** [zm. R4].
- **D3-8** — `stateToken` liczony z id zlecenia + id obiektu + stanu + różnicy; token jednego zlecenia nie potwierdza innego [zm. R4].
- **D3-9** — apply-to-object: obniżki (linia ZDW/OFI/GI/dzierżawa w dół, mniej kamer, usunięte usługi, wcześniejszy koniec umowy) → **409 `REDUCTIONS_NEED_CONFIRM`** z `reductions[]`, `current`, `changes`, `stateToken`; przechodzi z `confirmReductions: true` [zm. R4]. Front `OrderApplyToObject`: czerwona lista obniżek i przycisk „Potwierdzam obniżki — wprowadź”.
- **D3-10** — `POST /monitoring/:id/photos` sprawdza sygnaturę pliku (jak plany) → 400.

Nie zrobione / świadomie inaczej:
- **D3-1** (autor szansy zachowuje dostęp do projektów po przekazaniu szansy) — bez zmian, decyzja właściciela; test to utrwala.
- **CSP `sandbox`** — nagłówek nadpisuje `secureHeaders` w `src/index.ts` (zakaz zmian), a `sandbox` nie działa w `<meta>`; zamiast tego meta-CSP z nonce (inline'owe wstrzyknięcia nie wykonają się). Do rozważenia: wyjątek dla `/api/monitoring/*/offer` w `secureHeaders` z `sandbox allow-scripts allow-popups`.
- **D3-7** (usunięcie projektu z ofertami) — nie blokowane; jest tylko ograniczenie „usuwa autor” (W3-1).
- **D3-5** ponowne użycie zadania przy kolejnej prośbie — zamiast tego limit 3/dobę.
- Odnowienie/zlecenie **bez oferty** w trybie zlecenia (rozbudowa) nadal przyjmuje kwoty z arkusza; kontrola przesunięta na „Wprowadź do kartoteki” (D3-9).

### Agent R5 — poprawki po 4. kontroli (`docs/PIPELINE-FAZA-3-PRZEGLAD-2.md`) + W6 z `docs/PIPELINE-QA-RAPORT.md`

**Wynik:** tsc backend i frontend czyste, eslint czysty na zmienionych plikach frontu. Na kopii bazy zielone wszystkie 18 skryptów: faza3, faza3-review (nowa sekcja „R5”), faza2-review, faza2-readiness, faza2-services, faza1, faza0-orders, leads, lead-order, offers, offer-calc, monitoring-plan-images, monitoring-object-link, sales-calendar-perms, perms-audit, catalog-perms, analytics, object-services. Bez migracji, bez commitów, bez `npm install`.

**K4-1 (stored XSS w designerze), zrobione na trzech warstwach:**
1. *Wejście w designerze.* `sanitizeState()` + pomocnicze (`numOr`, `strOr`, `safeId` z `ID_RE=/^[A-Za-z0-9_-]{1,64}$/`, `safeColor` tylko hex, `safeLatLng`, `safePts`, `optNum`, `sanitizeCamera/Point/OvMeta/Overlay/Template`). `loadState(raw)` zaczyna od `const d=sanitizeState(raw)`.
   - Liczby są rzutowane i przycinane: fov 1–360, range 0–5000, height 0–1000, ir 0–10000, sky ±100, tilt ±90, num ±1e6, len 0–1e7.
   - Typy, sensor i DORI przyjmują tylko znane klucze. id, grupa, `perimeterZone`, id obszaru i szablonu muszą pasować do wzorca. Kamera bez współrzędnych jest odrzucana.
   - Plan przechodzi tylko jako `data:image/(png|jpe?g|webp|gif);base64`. `parseOvMeta` i `loadOverlays` (tryb serwerowy) też idą przez sanitizer.
   - Szablony z API i z localStorage przechodzą przez `sanitizeTemplate` (`cleanTpls`). `applyTemplate` sanityzuje ponownie.
2. *Wyjście w designerze.* `esc()` / `safeColor()` dodane wszędzie, gdzie wartość z danych trafia do HTML (pełna lista niżej).
3. *Serwer (nowe: `src/lib/monitoring-state.ts`).* `sanitizeProjectState()` jest lustrem `serialize()` designera: normalizuje typy jak wyżej i odrzuca klucze spoza kształtu. Pola opcjonalne nieobecne w zapisie zostają nieobecne.
   - Wpięte w `PUT /monitoring/:id/data` (dla każdego konta i trybu; doszło też nieużywane wcześniej `stateBodyLimit`, 30 MB) i w `POST /:id/snapshots` (string albo obiekt; nieprawidłowy JSON → 400).
   - Wierność sprawdzona testem R5 K4-1e: wszystkie 30 prawdziwych stanów z kopii (projekty i wersje) przechodzą bez zmian, bez względu na kolejność kluczy.

*Weryfikacja w Chromium 1208 (headless), na kopii pliku, nie na żywym serwerze.* Harness jest w scratchpadzie sesji (`r5/dz.cjs`).
- **evil:** payloady rv4 plus własne w num, fov, range, len, id obszaru, nazwach, kolorach, nazwie planu i szablonie. Nowy designer: `window.__hit` = null, 0 surowych `<img>`. Ten sam plik na HEAD: trafienia w tfov, fov, range, tid, num, trange i 9 surowych `<img>`, czyli harness wykrywa błąd.
- **real** (projekt „Aluzyjna 25” z kopii): 55 wierszy, 55 pinów, 6 punktów, 3 obszary, 5 wierszy grup, 3 szablony, 1 plan. Edycja nazwy daje autozapis (1× `PUT /data`). Diff stanu po wczytaniu względem oryginału: 0.

*Meta CSP w designerze: świadomie NIE dodana.* Designer ma kilka dużych skryptów inline (≈6 tys. linii) i ładuje Leaflet z unpkg. Potrzebowałby też kafli Esri, Nominatim i OSRM (`connect-src`), `blob:`, `data:` i workerów PDF/DWG.
- CSP bez `unsafe-inline` wymaga hashy skryptów inline, które zmieniają się przy każdej edycji pliku (bez kroku budowania łatwo o martwy designer po drobnej poprawce).
- CSP z `unsafe-inline` nie chroni przed tym wektorem (wstrzyknięty `onerror` to właśnie inline).
- Ochrona to escape plus sanitizacja na wejściu i na serwerze. Do rozważenia później: przeniesienie skryptów do pliku `.js` i nonce z serwera.

*Wszystkie miejsca wstawiania HTML w `designer.html` (numery linii po zmianach):*
- **Stałe lub ikony, bez danych (OK bez zmian):** 1682, 1844, 1870, 2450, 2731, 2754, 2779 (etykieta z `TYPE_META`), 2793, 2829, 2834, 2868, 2971, 3130, 3143, 3216, 3261, 3449, 3452, 3454, 3471, 3475, 3551, 3707, 3839, 3998, 4311, 4314, 4833, 5479, 5483, 6489, 6498, 6570; divIcony uchwytów 2322, 3335, 4356; 5440, 5504.
- **Dane, poprawione w R5:**
  - 2057/2069/2281 `camIcon`/pin: klaster `esc(pt.count)`, kolor `safeColor`, transformacje liczbowe.
  - 2891 wiersz kamery: num, fov, range, widoczność, noc, etykieta typu, kolor.
  - 2964 punkt: typ przez `hasOwnProperty`.
  - 3019 tabela kabli: `esc(len)`, `esc(withS)`.
  - 3141 pole obszaru.
  - 4490 dymek kabla: `esc(Math.round(len))`.
  - 3692/3789/3824/3982 okna PDF/DWG: wykryta skala, strony, jednostka, pewność, wymiary, format, skala ramki.
  - 4576 historia: czas, etykieta, liczniki.
  - 4620/4622 wersje: liczniki i data.
  - 5664/5682/5689 szablony: id, fov, range, etykieta, kolor.
  - 6223/6224 info obwodu.
  - 6238 lista kamer obwodu.
  - 6268 wybór obszaru: `value="${esc(z.id)}"`.
  - 6291 info planu obwodu.
- **Dane, escapowane już wcześniej (sprawdzone):** 1908 (`card.innerHTML=html`, treść z `esc`), 2222 `zoneTip`, 2295 (pusty), 2464 (liczby wyliczane), 2718/2745/2765 (nazwy grup przez `textContent`), 2787, 2814/2954/3013/3154 (czyszczenie), 2941/2942 punkt (`esc(p.name)`), 3003, 3063/3105, 3441, 4444 (stały tekst), 5443 adres pinezki, 5480 (komunikaty stałe), 5490 (odpowiedź geokodera przez `esc`), 6436 (`fmtTip` escapuje), 5575/5582 (nowy ekran W6, tylko stałe i `esc`).

**W6 (QA): designer bez dostępu lub tylko z odczytem.**
- `init()` pobiera `/api/auth/me`. `projectCanEdit(u,p)` daje edycję adminowi, kontu z `technical/projekty: edit` albo kontu z `handlowy/leady: edit`, gdy projekt ma szansę (serwer i tak pilnuje zakresu).
- Bez prawa edycji `enableReadOnly()` przełącza designer w tryb tylko do odczytu:
  - plakietka „Tylko podgląd” w nagłówku;
  - ukryte: pasek narzędzi, dodawanie i usuwanie, szablony, wersje, cofnij/ponów, obwód;
  - pola panelu, przełączniki i stepery nieaktywne; markery bez przeciągania (`L.Marker.addInitHook`);
  - zablokowane: skróty klawiszowe, menu kontekstowe i upuszczanie plików.
- `save()`, `serverSave`, `persistOverlay`, `createOverlayRecord`, `histApply`, `snapSave` i `snapRestore` nic nie wysyłają. Nie ma cichych nieudanych zapisów.
- 404 lub 401 przy otwieraniu daje ekran „Brak dostępu do projektu” (modal w stylu designera, ikona kłódki). Komunikat zależy od statusu i jest link „Wróć do szansy” albo „Wróć do aplikacji”. Stan jest wtedy READONLY i nic się nie zapisuje.
- Chromium: tryb **ro** — po k, Delete, kliknięciach, przeciąganiu i pisaniu 0 żądań PUT/POST, nazwa bez zmian. Tryb **noaccess** — ekran i link są, 0 zapisów.

**W4-1 [zm. R5]:**
- **(a) Zakresy wartości.** Nowe `assertChangesInRange` w `POST /leads/:id/win` (oba tryby, każde konto, także admin) → 400 `CHANGES_OUT_OF_RANGE`. Sprawdza kwoty ZDW, OFI, GI i dzierżawy (`amountError`), koniec umowy (`termDateError`) i kamery 0–10000.
  - `computeServiceChanges` rzuca 400, gdy po rozkładzie łącznej kwoty któraś linia wychodzi ujemna („Abonament ZDW po zmianie wyszedłby ujemny …”). Przykład: łącznie 100 przy GI 300.
  - `win-prefill` nie wywraca się na takim stanie (`changes` = null, błąd pojawia się dopiero przy zapisie).
- **(b) Odnowienie zapisuje wyłącznie biuro.** Odnowienie bez uprawnień admina lub `objects: edit` → 403 `RENEWAL_NEEDS_OFFICE` „Zmianę warunków na obiekcie zatwierdza biuro — przekaż szansę do zatwierdzenia”. Dotyczy każdego konta handlowego (opiekuna, kierownika, z ofertą i bez) i nic nie zostaje zapisane.
  - `win-prefill.writeBlock` = `{code:"RENEWAL_NEEDS_OFFICE", message}`. `OBJECT_OWNER_ONLY` zostaje dla kont z `objects: edit` bez opiekuna, a w praktyce jest martwe, bo `canOverrideChanges` je przepuszcza.
  - Usunięte: gałąź `RENEWAL_NEEDS_OFFER` w backendzie oraz baner `win-needs-offer` i obsługa tego kodu w `LeadWinSheet`.
  - `termsLocked` zostaje tylko dla trybu zlecenia z ofertą (`!!object && !canOverrideChanges && !!offer`).
  - `LeadWinSheet`: kod `RENEWAL_NEEDS_OFFICE` obsłużony jak `OBJECT_OWNER_ONLY` (baner blokady). Tekst pomocniczy przy tej blokadzie mówi „nowe warunki zapisze w kartotece biuro”, a stopka „Zapis nowych warunków: biuro.”.
  - `api.ts`: unia `writeBlock.code` poszerzona.
- Tryb zlecenia bez zmian.

**D4-1..8:**
- **D4-1:** `parseOffer` rzutuje każde pole na tekst, a JSON, który nie jest obiektem, zamienia na wartości domyślne (stare dane dają 200, nie 500). `PUT /monitoring/:id` z `offer` niebędącym obiektem albo z polem, które nie jest tekstem → 400 [zm. R5]. Zapisywane są tylko znane pola, pole do 10 tys. znaków, całość do 50 tys.
- **D4-2:** CSP strony oferty: `script-src 'nonce-…'` bez hosta unpkg (Leaflet ma nonce), `img-src data: blob: https://server.arcgisonline.com https://unpkg.com`, `font-src data:`.
- **D4-3:** `projectBytes` liczy też nazwę, adres, notatki i ofertę projektu, podpisy zdjęć, nazwy i meta planów oraz nazwy wersji. Limity: nazwa, adres, podpis, nazwa planu i nazwa wersji ≤ 500; notatki ≤ 20 000; oferta ≤ 50 000 (→ 400) [zm. R5]. `PUT /:id` sprawdza objętość z nowymi tekstami.
- **D4-4:** `assertOwnProjectForDelete`. W trybie szansy `DELETE` wersji, zdjęć i planów (oraz projektu, jak w R4) wolno tylko autorowi projektu, inaczej 403 `PROJECT_NOT_OWN` [zm. R5]. Zapis stanu do projektu technika zostaje (W3-1h).
- **D4-5:** dodatkowy limit 10 próśb o projekt na autora na dobę (`REQUESTS_PER_USER_PER_DAY`), ten sam kod 409 `REQUEST_LIMIT`.
- **D4-6:** `POST /monitoring/lead-requests/:rid/project` z projektem bez obiektu i bez szansy, założonym przez kogoś innego przed prośbą → 409 `PROJECT_NOT_ATTACHABLE` [zm. R5]. Własny projekt technika albo założony po prośbie przechodzi. Filtr listy w `LeadRequestEventCard` (frontend/src) pokazuje dalej wszystkie luźne projekty; to obszar F4, serwer i tak odrzuca.
- **D4-7:** `zeroLinesOfEndingServices`. Gdy odnowienie zmienia koniec umowy, a okres GI/OFI kończy się przed nowym końcem (nie został przedłużony), linia `monthly_gi`/`monthly_ofi` w `after` dostaje 0 z etykietą „Abonament GI 100 zł → 0 zł (usługa kończy się X, bez przedłużenia)”. Trafia to do historii obiektu i do `wonChanges`.
  - Działa tylko w zapisie odnowienia (`applyServiceChangesToObject(..., {zeroEndingLines:true})`) i w podglądzie `win-prefill` trybu odnowienia.
  - `apply-to-object` zlecenia jest bez zmian (ma własne potwierdzanie obniżek D3-9).
  - Uwaga: łączna kwota z oferty spada wtedy o tę linię, bo ZDW nie przejmuje GI. Właściciel może zdecydować inaczej (np. przenieść kwotę do ZDW albo przedłużyć GI pytaniem w arkuszu).
- **D4-8:** w sekcji „było → będzie” arkusza (`data-testid="win-lines-note"`): „Łączny abonament X obejmuje GI Y [i OFI Z] → ZDW W. Inny podział: popraw kolumnę „po zmianie” albo dodaj w ofercie sekcję GI/OFI.” Pokazywane, gdy linia GI/OFI nie ma osobnej wartości z arkusza lub oferty.

**test-analytics (poprawiony TEST, kod analityki bez zmian):**
- Doszły widok `gi` i fikstura `KAMERY_GI` (ZDW 700 + GI 300; w „gi” 300, w „zdv” 700, poza „ofi”).
- `isZdv` obejmuje wideoweryfikację i KD (jak `matchesService`).
- Bilans obiektów obejmuje trzy linie.
- Bilans przychodu: `zdv + ofi + gi = all − bez usług − linie osierocone`. Kwoty linii są z kartoteki, bo wiersze API nie niosą rozbicia.
- Niespójności w kodzie nie ma. Na kopii suma linii osieroconych po tej poprawce = 0.

**Testy R5** (`scripts/test-pipeline-faza3-review.ts`, sekcja „R5”):
- K4-1b–f: serwerowa normalizacja, wersje, wierność na kopii, parsowanie skryptów designera.
- W6.
- W4-1a–a5.
- D4-7a–c, D4-1a–c, D4-3a–d, D4-4a–c, D4-6a–b, D4-5.

Zaktualizowane asercje pod nowe zachowanie:
- faza3-review: K3-1e (CSP), K3-1k (surowy stan wstrzyknięty do bazy, bo serwer już normalizuje), D3-6 (zapas liczony z tekstami, wersja i stan to poprawny JSON), W3-3a–g (biuro).
- faza2-review: K2-1b/c/e/f/g/h/i (`RENEWAL_NEEDS_OFFICE`, zapis przez admina).
- faza2-readiness: 5e/5e2.
- faza3: fikstura planu w kształcie z designera (odcinki z `pts`, punkty ze współrzędnymi).

**Nie zrobione / do decyzji:**
- Meta CSP w designerze (uzasadnienie wyżej).
- Pytanie w arkuszu „GI kończy się X — przedłużyć czy wyzerować?” (D4-7, wariant docelowy z przeglądu); jest tylko automatyczne zerowanie z podglądem.
- Filtr listy projektów w `LeadRequestEventCard` (frontend/src, obszar F4).
- `PUT /objects` bez limitów (biuro, poza zakresem) i cena pozycji oferty 5 mln (nie dociera do kartoteki).
- Punkty QA W1, W3, W4, W5 zostają dla kolejnego agenta.

### Agent R6 — ostatnie poprawki przed commitem (`docs/PIPELINE-FAZA-3-PRZEGLAD-3.md`: W5-1, W5-2, D5-1…D5-5)

**Wynik:** tsc backend i frontend czyste. Na kopii bazy zielone wszystkie 11 skryptów: faza3, faza3-review (nowa sekcja „R6”), faza2-review, faza2-readiness, qa-b5, faza1, leads, lead-order, offers, monitoring-plan-images, monitoring-object-link. Bez migracji, bez commitów, bez `npm install`. Zakres wąski, bez refaktoryzacji.

- **W5-1 (zapas 0 % → 10 %).** `designer.html` `loadState`: `cableSlack = d.slack==null?10:d.slack`, `pricePerM = d.pricePerM==null?'':d.pricePerM` (przy okazji znika różnica `pricePerM "0" → ""` z pkt 5 przeglądu). Ten sam błąd (0 / `''` / `false` traktowane jak brak) poprawiony jeszcze w dwóch miejscach: `camGroupSeq = d.seq?.grp ?? camGroups.length` (było `||`) oraz `info`: `sanitizeState` zostawia brak jako `undefined`, a `loadState` daje opis domyślny tylko przy braku (wyczyszczony opis `""` zostaje pusty, wcześniej wracał domyślny). Reszta pól sanitizera była już poprawna (`!==false`, `numOr`, `optNum`, `!=null`). Serwer (`monitoring-state.ts`) zachowywał zera poprawnie, dostał test.
- **W5-2 (rozbudowa bez oferty: 400 z kwoty szansy).** `leads.ts` (`POST /win`, blok `!canOverrideChanges`): stan z prefillu liczony tylko w trybie ścisłym (`renewal` albo wybrana oferta). Bez oferty referencją jest arkusz. `expected` w 403 = ta sama referencja.
- **D5-1.** „← Szansa” wysyła PUT tylko przy `!READONLY`. `if(READONLY)return` w `deleteOverlay`, `snapRename`, `snapDelete`; `apiSave`/`apiDel` szablonów rzucają w trybie podglądu. `init`: brak `/me` → tryb tylko do odczytu (fail-closed).
- **D5-2.** Designer: `setBase` i `sanitizeState` przyjmują tylko własne klucze `bases` (`hasOwnProperty`) albo `__none__`. Serwer pomija `base` będący nazwą z `Object.prototype` (`constructor`, `__proto__`, `toString`…).
- **D5-3.** `monitoring-offer.ts`: kamera w mapie oferty dostaje `az`/`fov`/`range` przez `num()` (fov ≤ 0 → 90, max 360). Bez współrzędnych liczbowych jest pomijana (string liczbowy nadal przechodzi). Do tego per-kamera `try/catch`.
- **D5-4.** `term-limits.ts`: nowe `strictNumber()` (tylko `number` albo string dziesiętny `-?\d+(\.\d+)?`) w `amountError` i `monthsError`, a w `leads.ts` też dla `cameraCount` arkusza. `true`, `[500]`, `"0x1F4"`, `"1e3"` → 400. Przecinek był odrzucany już wcześniej (`Number("1,5")` = NaN), więc nic się tu nie zmienia.
- **D5-5.** `PROJECT_ID` w designerze tylko `^\d{1,12}$`, inaczej tryb lokalny.

*Testy.* `scripts/test-pipeline-faza3-review.ts`, sekcja R6:
- W5-1a/b/c: stan z zerami przez sanitizer i `PUT /data`, plus kontrola tekstu designera;
- D5-2: nazwy z prototypu;
- D5-3: skrypt oferty;
- D5-4a/b: jednostkowo oraz admin/odnowienie → 400, obiekt bez zmian;
- W5-2: szansa 1 zł, arkusz 150 zł, GI 100 → 201 i zlecenie. Test sprawdzony na wersji bez poprawki, gdzie daje FAIL. W5-2b: arkusz 50 zł → nadal 400.

*Chromium 1208 headless.* Plik designera z repo, API zamockowane, bez żywego serwera; harness: `scratchpad/r6/dz6.cjs` + `r6/offer.mts`. Wyniki:
- stan z `slack "0"`, `pricePerM "0"`, `info ""`, `false`/0 i `base "constructor"` wczytuje się, a `serialize()` oddaje te same wartości (1 kamera, 0 `pageerror`);
- konto `view` oraz `/me` = 500: „← Szansa”, `deleteOverlay`, `snapRename` i `snapDelete` dają 0 żądań zapisu. Kontrola: admin → PUT;
- `?id=../leads/5%3F` → `PROJECT_ID = null`, zero żądań do `/api/leads` i `/api/monitoring`;
- oferta z kamerą bez `az`: 0 `pageerror`, 2 piny kamer, punkt i obszar narysowane.
