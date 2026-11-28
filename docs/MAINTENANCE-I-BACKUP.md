# Tryb maintenance, pobranie i przywrócenie bazy

Administracja → **Konserwacja** (`/admin/konserwacja`, tylko admin). Dodane 2026-11-02.

## Pliki

| Warstwa | Plik |
|---|---|
| Stan trybu (plik, bez bazy) | `src/lib/maintenance.ts` → `data/maintenance.json` |
| Strażnik API (503) | `src/middleware/maintenance.ts`, montowany na górze `src/routes/index.ts` |
| Publiczny status | `GET /api/maintenance/status` (w `src/routes/index.ts`) |
| Kopia / walidacja / podmiana | `src/lib/db-backup.ts` |
| Trasy admina | `src/routes/admin-maintenance.ts` → `/api/admin/maintenance` (`GET`, `PUT`, `GET /download`, `POST /restore`) |
| Front: wykrywanie 503 + stan | `frontend/src/lib/maintenance.ts` (owinięty `window.fetch`, instalowany w `main.tsx`) |
| Front: strona serwisowa + baner | `frontend/src/components/MaintenanceGate.tsx` (w `App.tsx`, wewnątrz `BrowserRouter`) |
| Front: panel | `frontend/src/pages/AdminMaintenance.tsx` |
| Front: designer monitoringu | `frontend/public/monitoring/maintenance-gate.js` (ładowany w `<head>` `designer.html` — osobna strona bez `main.tsx`) |
| Test | `npx tsx scripts/test-on-copy.ts scripts/test-maintenance.ts` (skrypt odmawia pracy na `data/alfa.db`) |

## Tryb maintenance

- Stan: `{ enabled, message, since, by }` w **`data/maintenance.json`**, nie w bazie — przywrócenie
  bazy podmienia całą jej zawartość i zgasiłoby przełącznik w trakcie prac. Plik leży na volume
  `/app/data`, więc przeżywa restart/redeploy. Zapis atomowy (tmp + rename). Pamięć procesu
  odświeża się z pliku co 3 s.
- **Awaryjne wyłączenie bez panelu:** usuń `data/maintenance.json` (działa po ≤3 s, bez restartu).
  Uszkodzony (nieparsowalny) plik = traktowany jak WŁĄCZONY.
- Strażnik stoi **przed wszystkimi trasami** API (Hono nie obejmuje middlewarem tras
  zarejestrowanych wcześniej): `/public` (formularz zlecenia), `/share` (linki `/u/:token`),
  `/plugin` (wtyczka, Bearer), feed ICS, `/technik` (panel + push), SSE `/calendar/live` itd.
  Przepuszcza zawsze: `/auth/*` (logowanie, `/auth/me`, wylogowanie), `/maintenance/status`,
  `/admin/*` (mają własne `requireAdmin` → nie-admin dostaje 403). Zalogowany admin (cookie
  sesji) przechodzi wszędzie — nie da się zablokować samemu.
- Odpowiedź blokady: **503**, `{ success:false, code:"MAINTENANCE", error, message }`,
  nagłówki `X-Alfa-Maintenance: 1`, `Retry-After: 30`, `Cache-Control: no-store`.
- Wtyczka admina też dostaje 503 (uwierzytelnia się tokenem, nie cookie) — świadomie.
- `/healthz` i pliki statyczne frontu NIE są blokowane (Dokploy healthcheck dalej zielony).

### Front

- Wykrywanie w jednym miejscu: owinięty `window.fetch` łapie 503 + nagłówek → stan `blocked`
  → `MaintenanceGate` podmienia całą aplikację na stronę „Prace serwisowe” (odmontowuje moduły,
  więc zamykają się też SSE). Polling statusu co 15 s; po wyłączeniu trybu — `location.reload()`.
- Blokada „z wyprzedzeniem” wg statusu (`enabled && !bypass`): publiczny formularz i ekran
  logowania technika nie wołają API przy wejściu — bez tego ktoś wypełniłby formularz i dowiedział
  się przy wysyłce. Wyjątek: link **„Jestem administratorem — zaloguj się”** (wylogowuje, ustawia
  flagę w `sessionStorage`, pokazuje ekran logowania; flaga znika po wyłączeniu trybu).
- `bypass` w statusie = to żądanie przechodzi blokadę (admin) → baner-pigułka na dole ekranu
  (link do panelu). Pigułka, nie pasek u góry — pasek rozpychałby układy liczone od `100dvh`.
- Upload z panelu idzie przez XHR (postęp wysyłania); jego chwilowe 503 nie przełączają okna admina.
  Po błędzie przywracania panel też przeładowuje stan (`load()` + `notifyMaintenanceChanged()`) —
  tryb mógł zostać cofnięty albo (błąd po podmianie) zostawiony włączony.
- **Designer monitoringu** (`/monitoring/designer.html`) to osobna strona: bramę daje
  `maintenance-gate.js` (owinięty `fetch` + status co 15 s) — nakładka „Prace serwisowe” na cały
  ekran blokuje edycję, po wyłączeniu trybu strona się przeładowuje. Gdy blokadę wykrył zapis
  (nie-GET), nakładka ostrzega, że ostatnia zmiana mogła nie trafić na serwer.

### Zadania w tle

- Poller IMAP (`runPollTick`) i harmonogram wysyłki raportów (`runSchedulerTick`) w
  `src/services/cma-mail.ts` **pomijają ticki przy włączonym trybie** — maile zostają na serwerze
  IMAP i wejdą pierwszym tickiem po wyłączeniu; harmonogram sprawdza slot przy każdym ticku.
- Retencja czatów asystenta i sync flag usług obiektów (co 24 h) pomijają przebieg tylko w trakcie
  samej podmiany bazy.

### Operacje w toku (opróżnianie przed podmianą)

- Strażnik rejestruje KAŻDE przepuszczone żądanie API jako „operację w toku”
  (`beginWork` w `src/lib/maintenance.ts`) aż do zamknięcia odpowiedzi Node (`outgoing` 'close');
  strumienie SSE — do końca strumienia (np. asystent). Wyjątki: `/maintenance/status` i
  `/admin/maintenance/*` (panel/restore; pobranie rejestruje samą fazę snapshotu).
- Strumienie „na żywo” (`GET …/live`: kalendarz, technik, kadry) są tylko do odczytu i nie kończą
  się same — nie blokują restore, tylko są przez niego **zamykane** (`closeLiveFeeds`); przeglądarka
  łączy się ponownie i dostaje 503.
- Tick IMAP i tick harmonogramu wysyłki rejestrują się jako praca w tle (`trackBackgroundWork` /
  `beginWork(…, "background")`).
- Restore po włączeniu `restoreInProgress` (nowe żądania = 503 dla wszystkich) czeka do
  `ALFA_RESTORE_DRAIN_MS` (domyślnie 60 000 ms), aż rejestr będzie pusty. Nie zdąży → **409**
  z listą operacji (`pending`), baza bez zmian, auto-włączony tryb cofnięty.
- Znana luka: tura asystenta działa niezależnie od żądania HTTP (`src/lib/ai/turnRunner.ts`) —
  jest liczona tylko dopóki klient trzyma strumień odpowiedzi. Tura porzucona przez klienta
  (zamknięta karta) może zapisać odpowiedź po podmianie (maks. `TURN_TIMEOUT_MS` = 180 s).

## Pobranie bazy

`GET /api/admin/maintenance/download` → `sqliteRaw.backup()` (online backup API, krokowo, nie blokuje
pętli zdarzeń jak `VACUUM INTO`) do `data/tmp/download-<losowe>.db` → strumień do przeglądarki jako
`alfa-YYYY-MM-DD-HHmm.db` (czas Europe/Warsaw) → plik pośredni kasowany po wysłaniu. Wpis w
`activity_log` (`entity_type = "database"`). **Plik zawiera skróty haseł, sesje (tokeny w jawnej
postaci!) i tokeny wtyczki** — traktować jak hasło.

- **Najwyżej jedna kopia naraz** — druga równoległa dostaje 409 (każda to pełny plik w `data/tmp`).
- **Ochrona przed obcą stroną** (cały `/api/admin/maintenance/*`): cookie ma `SameSite=Lax`, więc
  nawigacja z obcej strony niesie sesję admina. Odrzucamy (403) `Sec-Fetch-Site` inne niż
  `same-origin`/`none`; bez tego nagłówka — `Origin`/`Referer` z innym hostem niż `Host` /
  `X-Forwarded-Host`. Klienci bez żadnego z nagłówków (curl) przechodzą.

### Pobranie gotowej kopii z `data/backups` (od 2026-11-28)

`GET /api/admin/maintenance/backups/download?name=<plik>` — przycisk „Pobierz” przy każdej kopii na
liście w Konserwacji (i „Pobierz kopię sprzed zasiania” na stronie Katalog startowy). Nazwa, nie
ścieżka: wzorzec `[A-Za-z0-9][A-Za-z0-9._-]*.db` bez `..` → inaczej 400; musi być na liście
`listBackups()` → inaczej 404; po `realpath` plik musi leżeć bezpośrednio w `data/backups`
(dowiązanie na zewnątrz → 404). Strumień z deskryptora otwartego po sprawdzeniu, bez pliku
pośredniego; wpis w `activity_log` „Pobrano kopię bazy z serwera (…)”. Przywraca się pobrany plik
zwykłym „Przywróć bazę z pliku” — przywracania wprost z serwera i usuwania kopii świadomie nie ma.
Testy: `scripts/test-admin-catalog-seed.ts`.

## Przywrócenie bazy

`POST /api/admin/maintenance/restore?confirm=PRZYWRÓĆ`, ciało = surowy plik
(`application/octet-stream`, bez multipartu). Limit `ALFA_DB_UPLOAD_MAX_MB` (domyślnie 1024 MB;
ten sam limit w `bodyLimitFor`). Kolejność:

0. Gdy znany `Content-Length`: sprawdzenie wolnego miejsca (`statfs`) — potrzeba ok.
   2 × plik + rozmiar bieżącej bazy (plik roboczy, WAL podmiany, kopia „przed przywróceniem”),
   inaczej **507**.
1. Zapis strumieniowy (`stream.pipeline`) do `data/tmp/restore-p<PID>-<losowe>.db` (nazwa NIE
   pochodzi od użytkownika → brak path traversal; katalog poza `frontend/dist`, tryb 0600/0700).
   Błąd zapisu (ENOSPC/EACCES) = odrzucona obietnica → 507/500, plik usunięty — nie wyjątek
   kładący proces. Chunked ponad limit → **413** (błąd `BodyLimitError` z `bodyLimit`).
   Na czas wgrywania `requestTimeout` serwera Node jest **wyłączany** (domyślne 300 s ucinały
   upload przy wolnym łączu; licznik dla równoległych uploadów, potem stara wartość wraca;
   `headersTimeout` działa dalej). Proxy przed aplikacją (Traefik/nginx w Dokploy) musi mieć
   własne timeouty odczytu ciała ≥ czasu uploadu — to poza repo.
2. Walidacja (zanim cokolwiek zablokujemy): nagłówek `SQLite format 3\0`, `integrity_check`,
   tabele `__drizzle_migrations, users, sessions, objects, contractors, orders, activity_log,
   app_settings`, każda migracja w bazie znana journalowi kodu i żadna nowsza niż najnowsza w kodzie.
   Błąd → 400 z listą problemów, baza i tryb bez zmian.
3. Gdy tryb wyłączony — **włącza go** (i zostawia włączonym po przywróceniu: admin sprawdza dane,
   potem sam wyłącza). Flaga `restoreInProgress`: 503 dla wszystkich (także admina) poza statusem.
   Potem zamknięcie strumieni „na żywo” i oczekiwanie na operacje w toku (sekcja wyżej) — 409,
   gdy się nie skończą.
   **Gdy do podmiany nie dojdzie** (409, błąd migracji kopii, pełny dysk przy kopii „przed”,
   awaria przed commitem): automatycznie włączony tryb jest **cofany** (wpis w dzienniku),
   odpowiedź ma `maintenanceEnabled` i `swapped:false`. Ręcznie włączony tryb zostaje.
4. Kopia robocza: `journal_mode=DELETE`, `page_size` wyrównany do żywej bazy (backup do bazy w WAL
   wymaga tego samego rozmiaru strony), `runMigrations(tempPath)` — brakujące migracje + FK check.
5. Sesja bieżącego admina dopisywana do kopii, jeśli to samo konto (id + login, rola admin) w niej
   istnieje — inaczej admin zostanie wylogowany i loguje się kontem z kopii.
6. **Obowiązkowa kopia** bieżącej bazy: `data/backups/alfa-YYYY-MM-DD-HHmm-przed-przywroceniem.db`
   (konwencja jak `alfa-2026-09-07-przed-baza-obiektowa.db`).
7. Podmiana: `backup()` z kopii roboczej **do pliku żywej bazy**. To jedna transakcja zapisu po
   stronie celu: połączenie aplikacji do commitu widzi starą zawartość, po commicie nową (SQLite sam
   przygotowuje zapytania od nowa po zmianie schematu). Bez restartu procesu i bez ponownego
   otwierania `db` (importowanego w pół aplikacji; w dev `tsx watch` po `exit` nie wstaje sam).
   Potem `wal_checkpoint(TRUNCATE)` + `quick_check`. Błąd PO commicie (np. `quick_check` ≠ ok)
   NIE jest zgłaszany jako „bieżąca baza bez zmian”: odpowiedź 500 z `swapped:true`, nazwą kopii
   „przed przywróceniem” do ręcznego cofnięcia (tym samym panelem), tryb zostaje włączony.
8. Po podmianie: `ensureMasterAdmin()` (env `ADMIN_LOGIN/ADMIN_PASSWORD`), restart pollera poczty
   z ustawieniami nowej bazy, wpis `restored` w `activity_log` nowej bazy.

## Pułapki

- **Sprzątanie `data/tmp`**: przy starcie procesu (`cleanupTmp({ startup: true })`) znika wszystko
  poza plikami innego ŻYWEGO procesu (PID w nazwie) młodszymi niż 1 h — także częściowy upload
  po ENOSPC, który wcześniej zapychał volume aż do upływu godziny.
- Restore „wskrzesza” sesje i tokeny wtyczki z kopii — wylogowania i odebrane tokeny po dacie
  kopii przestają obowiązywać (naturalna cecha przywracania).
- Test (`scripts/test-maintenance.ts`) zeruje hasło IMAP i włączniki poczty w kopii na starcie —
  restore restartuje poller z ustawieniami bazy.
- `test-on-copy.ts` z `TMPDIR` w scratchpadzie bywa wywracany przez IPC tsx (`EADDRINUSE …pipe`) —
  wtedy kopia ręcznie: `backup()` do pliku + `ALFA_DB_PATH=… npx tsx src/db/migrate.ts` +
  `ALFA_DB_PATH=… npx tsx scripts/test-maintenance.ts`.

- **Załączniki nie są w bazie** (`data/attachments`, zdjęcia notatek, manuale) — przywrócenie bazy
  ich nie cofa. Starsza baza = pliki-sieroty na dysku; nowsze pliki bez wierszy są niegroźne,
  brakujące pliki dla wierszy z kopii z innej maszyny dadzą 404 przy podglądzie.
- `__drizzle_migrations.id` bywa **NULL** (`SERIAL` nie jest aliasem rowid w SQLite) — operować na
  `created_at` (= `when` z journala), nie na `id`.
- W produkcyjnej bazie jest 120 wierszy migracji przy 121 wpisach journala (jedna pominięta
  historycznie — patrz pamięć „Kolejność migracji po `when`”). Walidacja to toleruje: odrzuca tylko
  migracje NIEZNANE kodowi albo nowsze niż kod.
- Cache w pamięci procesu po podmianie: `calendar-live` (pamięć techników, krótki TTL) — niegroźne;
  ustawienia asystenta i poczty czytane są przy każdym żądaniu / poller restartowany. W razie
  wątpliwości: restart kontenera po przywróceniu jest bezpieczny (stan maintenance w pliku zostaje).
- Otwarte połączenia SSE zwykłych userów nie są zrywane przy włączeniu trybu — front i tak
  przełącza się na stronę serwisową przy pierwszym 503 (lub przy statusie co 15–60 s) i odmontowuje
  moduły, więc strumienie się zamykają.
- Lokalny test przeglądarkowy: drugi backend na kopii (`ALFA_DB_PATH=…/alfa.db PORT=4012`) +
  `ALFA_WEB_PORT=4010 ALFA_API_PORT=4012 npx vite`. **Przed startem wyzeruj hasło IMAP w kopii**
  (`UPDATE cma_mail_settings SET password='', import_enabled=0, patrol_enabled=0, send_enabled=0`)
  — inaczej kopia zacznie odbierać prawdziwą pocztę.
