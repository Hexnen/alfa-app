# Bughunt 2026-11-A — tryb maintenance, pobranie i przywrócenie bazy (commit bc5a66d)

Łowca: 1 agent, 2026-11-02. Tylko szukanie i dowody — **bez napraw**. Wszystkie dowody na kopii
bazy w scratchpadzie (`ALFA_DB_PATH=<scratch>/tN/alfa.db`, kopia przez `backup()` + `src/db/migrate.ts`),
przez `app.request()` na routerze `src/routes/index.ts` albo przez `@hono/node-server` `serve()` na
porcie 4097/4098 z samym routerem API (NIE `src/index.ts`, bez IMAP). Node 22.22.0.
Skrypty dowodowe: `<scratch>/probe1.mts … probe7.mts` (scratch =
`/tmp/claude-1000/-config-workspace-programming-alfa-app/23576c9b-5cb4-4341-a4a4-1c06f0530bfb/scratchpad`,
`node_modules` podlinkowane z repo; scratch jest sesyjny — treść kluczowych prób przepisana niżej).

Uwaga dla następnych łowców: `scripts/test-on-copy.ts` z `TMPDIR=<scratch>` wywraca się na IPC
tsx (`EADDRINUSE …/tsx-1000/<pid>.pipe`) — kopię trzeba zrobić ręcznie (jak wyżej). Bazowy
`scripts/test-maintenance.ts` na kopii: **wszystkie asercje przechodzą**.

## Podsumowanie

Naprawy: 2026-11-02 (1 agent), wszystkie 8 — każdy z asercją regresyjną „BUG #n” w
`scripts/test-maintenance.ts` (98 asercji OK na kopii bazy; `test-event-shares`, `test-perms-audit` OK).

| # | Waga | Temat | Status |
|---|---|---|---|
| 1 | **WYSOKA** | Brak miejsca na dysku (albo dowolny błąd zapisu) w trakcie wgrywania bazy = **crash całego procesu** (nieobsłużony `error` na WriteStream) | NAPRAWIONY — `pipeline` w `streamToFile`, 507 przy ENOSPC, `statfs` przed uploadem, sprzątanie `data/tmp` przy starcie (PID w nazwie) |
| 2 | **ŚREDNIA** | Nieudane przywrócenie (po walidacji) zostawia **automatycznie włączony** maintenance — wszyscy zablokowani, choć „bieżąca baza bez zmian”; panel admina pokazuje stary stan | NAPRAWIONY — cofnięcie auto-włączonego trybu, `maintenanceEnabled`/`swapped` w odpowiedzi; panel: `load()` + `notifyMaintenanceChanged()` w `catch` |
| 3 | **ŚREDNIA** | Restore nie czeka na żądania w locie — zapis zwykłego usera (i ticku IMAP) ląduje w **przywróconej** bazie po podmianie, z id z poprzedniej bazy | NAPRAWIONY — rejestr operacji w toku w strażniku + ticki poczty, restore czeka (`ALFA_RESTORE_DRAIN_MS`, 60 s) albo 409; SSE `/live` zamykane. Luka: tura asystenta porzucona przez klienta (opis w docs) |
| 4 | **ŚREDNIA** | Upload bazy przerywany po 300 s przez domyślny `requestTimeout` Node (`serve()` bez opcji) — duże pliki / wolne łącze nie do przywrócenia mimo limitu 1024 MB | NAPRAWIONY (odstępstwo od sugestii) — `requestTimeout` wyłączany w trakcie uploadu z poziomu trasy (`socket.server`), bez zmian w `src/index.ts`; timeouty proxy opisane w docs |
| 5 | NISKA | Przekroczenie limitu przy uploadzie chunked → 500 „Nie udało się odebrać pliku” zamiast 413 z limitem | NAPRAWIONY — `BodyLimitError` → 413 |
| 6 | NISKA | `GET /download` bez kontroli pochodzenia i bez limitu współbieżności — nawigacja cross-site (SameSite=Lax) wyzwala pełną kopię bazy na dysk + wpis w dzienniku; N równoległych = N kopii w `data/tmp` | NAPRAWIONY — 403 dla `Sec-Fetch-Site` cross-site/same-site lub obcego Origin/Referer (cały `/admin/maintenance/*`), jedna kopia naraz (409) |
| 7 | NISKA | Komunikat „bieżąca baza bez zmian” bywa nieprawdziwy (błąd po commicie podmiany, np. `quick_check`) | NAPRAWIONY — `swapIntoLive` zwraca `quickCheck`, faza `swapped`, komunikat „ZOSTAŁA podmieniona” + plik kopii |
| 8 | NISKA | Designer (`frontend/public/monitoring/designer.html`) nie jest objęty bramą — w maintenance pokazuje tylko czerwony znaczek zapisu, użytkownik dalej edytuje | NAPRAWIONY — `frontend/public/monitoring/maintenance-gate.js` + 1 linia w `designer.html` (pliki spoza przydzielonej listy — jedyne miejsce, gdzie da się to zrobić) |

Sprawdzone i **niepotwierdzone** (bez buga): ominięcie strażnika ścieżkami — patrz sekcja „Odrzucone hipotezy”.

---

## 1. WYSOKA — błąd zapisu przy uploadzie zabija proces

**Plik:** `src/lib/db-backup.ts:238-259` (`streamToFile`), wołane z `src/routes/admin-maintenance.ts:158`.

`createWriteStream(dest)` nie ma słuchacza `'error'`. Przy ENOSPC (pełny volume — realne przy limicie
1024 MB na `/app/data`), EACCES/ENOENT itp. strumień emituje `'error'` bez słuchacza → Node rzuca
**nieobsłużony wyjątek → proces kończy się kodem 1** (w `src/index.ts` brak `uncaughtException`).
`try/catch` w trasie nic tu nie da — błąd nie przechodzi przez obietnicę. Dodatkowo: gdyby `'error'`
przyszedł w trakcie `await once("drain")`, obietnica wisiałaby wiecznie (drain nie nadejdzie).

Skutek wtórny: częściowy plik `data/tmp/restore-*.db` zostaje, a `cleanupTmp()` przy starcie kasuje
tylko pliki **starsze niż 1 h** (`db-backup.ts:80`) — po restarcie kontenera dysk dalej pełny, SQLite
(WAL) nie ma gdzie pisać.

**Odtworzenie** (`probe4.mts`, wywołuje `streamToFile` z 50 MB strumieniem):
```
ALFA_DB_PATH=<scratch>/t5/alfa.db npx tsx <scratch>/probe4.mts /dev/full
→ process exit code 1
  node:events:497  throw er; // Unhandled 'error' event
  Error: ENOSPC: no space left on device, write   Emitted 'error' event on WriteStream instance
ALFA_DB_PATH=… npx tsx <scratch>/probe4.mts <scratch>/nonexistent-dir/x.db
→ process exit code 1, Unhandled 'error' event, ENOENT
```
Linia „streamToFile rejected (handled)” ani „still alive after 2s” się nie pojawia.

**Poprawka:** `out.on("error", …)` zapamiętujące błąd + sprawdzanie go po każdym `write`/w pętli;
oczekiwanie na drain przez `Promise.race([once(out,"drain"), once(out,"error")])` (albo po prostu
`stream.pipeline(Readable.fromWeb(body), licznikLimitu, out)` z `node:stream/promises`), w `finally`
`out.destroy()` przy błędzie. Opcjonalnie sprawdzić `statfs` wolne miejsce ≥ 2–3× Content-Length przed
startem (kopia robocza + kopia „przed przywróceniem” + WAL podmiany). Test: `streamToFile` na
`/dev/full` ma zwrócić odrzuconą obietnicę, proces żyje.

## 2. ŚREDNIA — nieudany restore zostawia włączony maintenance

**Plik:** `src/routes/admin-maintenance.ts:173-177` (auto-włączenie) vs `:224-236` (catch/finally —
brak cofnięcia `maintenanceAutoEnabled`); front `frontend/src/pages/AdminMaintenance.tsx:106-107`
(w `catch` brak `load()` i `notifyMaintenanceChanged()`).

Gdy walidacja przejdzie, a coś padnie później (migracja na kopii, `carryAdminSession`,
`backupCurrent` przy pełnym dysku, `swapIntoLive` przed commitem), odpowiedź brzmi „Przywracanie nie
powiodło się — bieżąca baza bez zmian”, ale tryb włączony automatycznie **zostaje** — wszyscy
użytkownicy dostają 503 bez żadnego powodu. Panel admina nie przeładowuje stanu po błędzie, więc
dalej pokazuje „wyłączony” (stan sprzed próby), a pigułka admina pojawi się dopiero po cyklu 60 s.
Dokumentacja mówi o pozostawieniu trybu tylko po **udanym** przywróceniu i o „tryb bez zmian” przy
błędzie walidacji — ten przypadek nie jest opisany.

**Odtworzenie** (`probe1.mts`): pobranie bazy przez `/download`, w pliku usunięty ostatni wiersz
`__drizzle_migrations` (walidacja przechodzi — żadna migracja nieznana), upload:
```
restore(failing migration) 500 {"success":false,"error":"Przywracanie nie powiodło się — bieżąca baza bez zmian. Failed to run the query '…ALTER TABLE `calendar_event_shares` ADD `see_all_notes`…'
maintenance before false after failed restore true
user /stats after failed restore: 503
```
**Poprawka:** w `catch` (i gdy nie doszło do podmiany) `if (maintenanceAutoEnabled) setMaintenance({ enabled:false, by:label })`
+ wpis w dzienniku; w odpowiedzi błędu pole `maintenanceEnabled`. Front: w `catch` wywołać `load()` i
`notifyMaintenanceChanged()`. Test: nieudany restore przy wyłączonym trybie → tryb nadal wyłączony.

## 3. ŚREDNIA — żądania w locie piszą do przywróconej bazy

**Plik:** `src/middleware/maintenance.ts:183-195` (blokada sprawdzana tylko na wejściu żądania),
`src/routes/admin-maintenance.ts:173-192` (włączenie trybu i podmiana bez odczekania/odcięcia żądań w
toku), `src/services/cma-mail.ts:1830-1839` (tick IMAP sprawdza tryb tylko na starcie).

Żądanie, które przeszło strażnika przed włączeniem trybu (wolny upload zdjęć notatki, strumień
asystenta, tick IMAP pobierający załączniki), kończy się **po** podmianie i zapisuje do nowej bazy:
z `user_id`, `object_id`, `event_id` itd. wziętymi z poprzedniej bazy. Przy kopii z innego dnia te id
mogą wskazywać inne rekordy (notatka u innego klienta, wiadomość w cudzym czacie asystenta) albo nie
istnieć. Do tego zwykły user „pisze” w trakcie maintenance.

**Odtworzenie** (`probe6.mts`): user (`objects: edit`) zaczyna `POST /api/objects/:id/notes` z ciałem
strumieniowym (tryb wyłączony → przepuszczony), admin w tym czasie robi restore (auto-maintenance),
potem user domyka ciało:
```
maintenance on start: false
restore 200 maintenance now: true
user note request -> 201 {"success":true,"data":{"id":8,"objectId":1213,"userId":264,…}}
row in RESTORED live db: [ { id: 8, object_id: 1213, text: 'NOTATKA-USERA-W-TRAKCIE-RESTORE' } ]
```
**Poprawka:** licznik żądań w locie w `maintenanceGuard` (inkrementacja przed `next()`, dekrementacja w
`finally`, z wyłączeniem samego żądania restore i długich SSE, które trzeba zamknąć osobno); restore
po włączeniu trybu czeka (z limitem czasu, np. 30 s) aż licznik spadnie do zera, inaczej 409 „trwają
operacje użytkowników”. Dla pollera: flaga `state.running` — restore czeka na koniec bieżącego ticku
(albo tick sprawdza `isRestoreInProgress()` przed każdym zapisem). Alternatywa minimalna: guard
po `next()` nie pomoże — zapisy idą synchronicznie w handlerze.

## 4. ŚREDNIA — upload ucinany po 300 s (requestTimeout Node)

**Plik:** `src/index.ts` — `serve({ fetch, port, hostname })` bez `serverOptions`; `@hono/node-server`
tworzy `http.Server` z domyślnym `requestTimeout = 300000` ms (Node ≥ 18): cały request (z ciałem)
musi dojść w 5 min. Limit uploadu to 1024 MB, a panel ma pasek postępu dla dużych plików.
48 MB (dzisiejsza baza) przy uplinku 1 Mb/s = ~6,5 min → przerwane. (Do tego ewentualne limity
Traefika/Dokploy — poza repo.)

**Odtworzenie** (`probe2.mts`/`probe3.mts`, `serve()` z tym samym routerem):
```
requestTimeout(ms)= 300000 headersTimeout= 60000
curl --limit-rate 120k --data-binary @alfa.db (48 MB) …/api/admin/maintenance/restore?confirm=…
start 13:27:25 → koniec 13:32:49: HTTP 408 time 324.3 s
log serwera: [maintenance] wgranie bazy nie powiodło się: Error: aborted (ECONNRESET)
```
(plik tymczasowy posprzątany poprawnie, baza i tryb bez zmian — tylko przywrócenie się nie da).
**Poprawka:** w `serve()` przekazać `serverOptions: { requestTimeout: 0 }` (albo np. 1 h) i polegać na
`bodyLimit` + `headersTimeout`; ewentualnie podnieść timeout tylko dla tej trasy przez
`c.env.incoming.setTimeout`/`socket.setTimeout` (requestTimeout jest per serwer). Opisać w docs
wymaganie timeoutów proxy dla uploadu.

## 5. NISKA — chunked ponad limit → 500 zamiast 413

**Plik:** `src/routes/admin-maintenance.ts:157-167`. Przy żądaniu bez `Content-Length`
`bodyLimit` (src/routes/index.ts:146) przerywa strumień `BodyLimitError`em, który trasa łapie jako
„inny błąd” → 500 „Nie udało się odebrać pliku.” (log: `BodyLimitError: Payload Too Large`).
`streamToFile` sam liczy ten sam limit, ale nie zdąży — `bodyLimit` rzuca pierwszy.

**Odtworzenie** (`probe7.mts`, `ALFA_DB_UPLOAD_MAX_MB=1`, 3 MB ReadableStream, `duplex:"half"`):
`chunked over-limit -> 500 {"success":false,"error":"Nie udało się odebrać pliku."}`

**Poprawka:** w `catch` rozpoznać `e.name === "BodyLimitError"` (lub `instanceof` z `hono/body-limit`)
→ 413 z komunikatem o limicie. Limit działa (plik nie przechodzi), więc to tylko UX/diagnostyka.

## 6. NISKA — GET /download: wyzwalany cross-site, bez limitu równoległości

**Plik:** `src/routes/admin-maintenance.ts:98-126`. Cookie sesji ma `SameSite=Lax`
(`src/routes/auth.ts:60`), więc nawigacja najwyższego poziomu z obcej strony (link, `window.open`)
niesie sesję admina. GET ma skutki uboczne: pełna kopia bazy na dysk (`data/tmp/download-*`) i wpis
„Pobrano kopię bazy” w `activity_log`. Atakujący nie odczyta pliku (ląduje w Pobranych admina), ale
może zaśmiecić dziennik i dysk; brak limitu równoległych kopii.

**Odtworzenie** (`probe7.mts`): 5 równoległych GET z `Sec-Fetch-Site: cross-site`,
`Referer: https://evil.example/`:
```
cross-site download statuses: 200,200,200,200,200
tmp files while responses unread: [ '48.1MB', '48.1MB', '48.1MB', '48.1MB', '48.1MB' ]
activity_log 'database' rows: 5
```
**Poprawka:** odrzucać `Sec-Fetch-Site: cross-site` (lub sprawdzać `Origin/Referer` = własny host) dla
`/admin/maintenance/*`; najwyżej jedna kopia do pobrania naraz (flaga jak `restoreInProgress`, 409).
Restore/PUT są chronione przez Lax (POST/PUT cross-site nie niosą cookie) — tam CSRF nie potwierdzony.

## 7. NISKA — „bieżąca baza bez zmian” także po udanej podmianie

**Plik:** `src/lib/db-backup.ts:330-336` + `src/routes/admin-maintenance.ts:229-231`. `swapIntoLive`
rzuca, gdy `quick_check` po commicie podmiany nie zwróci `ok` — baza JEST już podmieniona, a trasa
odpowiada „Przywracanie nie powiodło się — bieżąca baza bez zmian” (i pomija `ensureMasterAdmin`,
restart pollera, wpis „restored”). Nie odtworzone wykonaniem (wymaga uszkodzenia po commicie) —
dowód z kodu: komunikat jest stały dla każdego wyjątku po `setRestoreInProgress(true)`.

**Poprawka:** rozróżnić fazę (flaga `swapped = true` po `await src.backup`) i w komunikacie podać, że
baza została podmieniona, wskazać plik kopii „przed przywróceniem” do ręcznego cofnięcia.

## 8. NISKA — designer poza bramą maintenance

`frontend/public/monitoring/designer.html` to osobna strona (nie ładuje `main.tsx`), więc owinięty
`window.fetch` i `MaintenanceGate` jej nie obejmują. W trakcie maintenance zapis (`PUT
/api/monitoring/:id/data`, l. 4158) dostaje 503 → tylko `markStatus(false)` (czerwona ikonka), brak
strony „Prace serwisowe”; użytkownik może dalej projektować przekonany, że to chwilowy błąd.
`grep -n "Maintenance\|503" designer.html` → tylko trafienie w SVG (l. 1609).

**Poprawka:** w designerze przy odpowiedzi 503 z `X-Alfa-Maintenance: 1` pokazać nakładkę z
komunikatem (treść z JSON) i wstrzymać autozapis; albo dopisać designer do docs jako świadomy wyjątek.

---

## Odrzucone hipotezy (sprawdzone, bez buga)

- **Ominięcie strażnika ścieżką** (`probe1.mts` przez `app.request`, `probe2.mts` przez prawdziwy
  `serve()` + `curl --path-as-is`, zwykły user z cookie, tryb włączony): `/api/auth/../stats`,
  `/api/auth/%2e%2e/stats`, `/api/auth/%2E%2E/stats`, `/api/auth/.%2e/stats`, `/api/./stats`,
  `/api/maintenance/status/../../stats`, `/api/auth/me/../../objects` → **503**;
  `//api/stats`, `/api/auth/..%2fstats`, `/api/auth/..;/stats`, `/api/STATS`, `/api/Auth/me` → 404/503
  (nie trafiają w trasę). HEAD → 503 jak GET. OPTIONS przechodzi strażnika, ale żadna trasa API nie
  obsługuje OPTIONS (404; preflight i tak kończy `cors()` w `src/index.ts`).
- **`/admin/*` przepuszczane** — każdy router `admin*.ts` ma `use("*", requireAdmin)`; `/auth/*` to
  tylko register/login/logout/me.
- **Trasy poza `/api`**: tylko `/healthz` i statyki (zamierzone, docs).
- **Podmiana bazy**: inny `page_size` wgrywanej bazy (1024 i 8192 vs 4096 na żywej) → 200, marker
  widoczny przez żywe połączenie, statement przygotowany PRZED podmianą działa, `journal_mode` żywej
  zostaje `wal`, `quick_check ok` (`probe5.mts`). Plik pobrany przez `/download` ma nagłówek WAL
  (bajty 18/19 = 2/2) i wraca bez problemu. Cookie schematu: backup SQLite ustawia
  `schema_cookie = stary+1`, więc stare połączenie zawsze widzi zmianę.
- **Dwa równoległe uploady**: drugi sprawdza flagę synchronicznie po walidacji → 409; wyścig okna
  między sprawdzeniem a `setRestoreInProgress(true)` nie istnieje (brak `await` pomiędzy).
- **`maintenance.json` uszkodzony/pusty/nieczytelny** → włączony (fail-closed, zamierzone i w docs).
  `[]`, `{}`, `{"enabled":"true"}` → wyłączony — formalnie poprawny JSON, nie uznaję za błąd.
- **Front**: gate reaguje tylko na 503 **z nagłówkiem** `X-Alfa-Maintenance` — inne 503 nie
  przełączają; `reload()` tylko gdy `blocked && canEnter`, a `canEnter` liczone tym samym
  `requestIsAdmin` co strażnik — pętli przeładowań nie znalazłem. Owinięty `fetch` klonuje ciało tylko
  dla 503 z nagłówkiem, więc strumienie (SSE/asystent) nie są dotknięte; upload idzie przez XHR.
- **Restore/PUT przez CSRF** — `SameSite=Lax` blokuje cookie dla cross-site POST/PUT; nie potwierdzone.
- Poller poczty restartowany po restore jest idempotentny (`startMailPoller` czyści interwały).

## Uwagi poboczne (nie bugi rewiru)

- `scripts/test-maintenance.ts` po restore woła `startMailPoller()` na kopii z prawdziwymi
  ustawieniami IMAP (`[cma-mail] Poller poczty uruchomiony`). Ticki pomija maintenance, a proces testu
  kończy się wcześniej — ale gdyby test kiedyś wyłączał tryb na końcu i chwilę żył, kopia odebrałaby
  prawdziwą pocztę. Warto w teście zerować `cma_mail_settings` jak w docs (sekcja „Lokalny test”).
- Restore „wskrzesza” sesje i tokeny wtyczki z kopii (wylogowania/odebrane tokeny po dacie kopii
  przestają obowiązywać) — naturalna cecha przywracania, warto dopisać do „Pułapek”.
