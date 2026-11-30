# Test adwersarski: powiadomienia o nowych zleceniach + /admin/poczta (2026-11-30)

Zakres: niezacommitowana paczka opisana w `docs/POCZTA-POWIADOMIENIA-2026-11-30.md` (HEAD df73c29, drzewo robocze).
Kodu aplikacji i `scripts/` nie zmieniałem.

**Środowisko.** Robiłem wszystko na kopii `data/alfa.db` (backup tylko do odczytu) w `scratchpad/poczta-test/db/`. Przed startem backendu wyczyściłem w kopii:
- `cma_mail_settings`: host, e-mail i hasło SMTP/IMAP, `import/patrol/send_enabled=0`;
- klucze `mail.*`;
- `push_subscriptions`.

Stan sprawdziłem zapytaniem. Backend działał na 127.0.0.1:4141 z `VAPID_*` pustymi i `MF_OFFLINE=1`, proxy na 4142. Atrapy SMTP stały na 127.0.0.1:4145 i 4146, to własny skrypt `net` z trybami `ok`, `silent`, `reject-rcpt` i `hang-data`, a hasło „zle” daje 535.
**Żaden mail nie wyszedł poza 127.0.0.1.** Na kopii ustawiałem wyłącznie host `127.0.0.1`. Hasło CMA wpisane do kopii na potrzeby testu „Skopiuj z CMA” było sztuczne.

---

## Błędy

### M1. KRYTYCZNA: link w powiadomieniu o zgłoszeniu publicznym może prowadzić do domeny atakującego (nagłówek `Origin`)
- **Kroki:**
  1. `GET /api/public/order-intake/start`.
  2. `POST /api/public/order-intake` z nagłówkiem `Origin: https://alfa-login.evil.example`. Działa bez logowania, wystarczy `curl`.
- **Skutek:** mail „Zgłoszenie od klienta ZL-…” trafia do biura z naszego SMTP, w naszym szablonie i z naszym logo. Zawiera jednak:
  - `href="https://alfa-login.evil.example/orders/432"` („Otwórz zlecenie w CRM”);
  - `…/objects/…` i `…/contractors`;
  - `<img src="https://alfa-login.evil.example/alfa-logo-mail.png">`, czyli piksel śledzący.

  Pracownik klika „Otwórz zlecenie”, trafia na podrobioną stronę logowania i oddaje hasło do CRM. To gotowy phishing.

  To samo daje `X-Forwarded-Host`/`X-Forwarded-Proto`, gdy przed aplikacją nie ma proxy, które je nadpisuje. W zrzucie maila było `https://evil2.example/...`.
- **Miejsce:**
  - `src/lib/order-mail.ts:990-1004` (`resolveBaseUrl`: `APP_PUBLIC_URL`, potem `Origin`, potem `X-Forwarded-Host`/`Host`);
  - wywołanie w `src/routes/public.ts:798`.

  `APP_PUBLIC_URL` nie występuje w Dockerfile ani w notatkach wdrożenia Dokploy, więc na produkcji najpewniej jest nieustawione.
- **Naprawa:**
  - Adres bazowy powiadomień nie może pochodzić z żądania anonimowego. Dla `origin: "public"`, a najlepiej dla wszystkich automatycznych powiadomień, trzeba brać go wyłącznie z konfiguracji: `APP_PUBLIC_URL` albo nowego klucza `app_settings` (np. „Adres aplikacji” w Administracja → Firma). Gdy go nie ma, w mailu ma nie być linku i logo z hosta, tylko numer zlecenia.
  - Ewentualnie `Origin` można przepuścić tylko, gdy jest na liście dozwolonych (`CORS_ORIGINS` + własny host).
  - W `/admin/poczta` warto ostrzec: „Brak adresu aplikacji — w powiadomieniach nie będzie linku”.
  - Test: zgłoszenie z obcym `Origin` nie zawiera tej domeny w treści.

### M2. ŚREDNIA: restart backendu w trakcie wysyłki oznacza zero powiadomień i zero śladu
- **Kroki:** atrapa `hang-data` (przyjmuje DATA i milczy) → nowe zlecenie → `kill` backendu → start.
- **Skutek:**
  - `GET /orders/452/notify` zwraca `{last:null, inFlight:false}`, a `mail_log` dla zlecenia jest pusty.
  - Karta niczego nie pokazuje, bo `if (!last) return null`, więc nie ma też przycisku „Ponów”.
  - Biuro nie dostaje maila i nikt się o tym nie dowie.

  Wykonawca opisał to jako „Otwarte”. Łamie to jednak główną obietnicę („dokładnie jedno”). W praktyce wystarczy redeploy w Dokploy w chwili, gdy klient wysyła formularz.
- **Miejsce:**
  - `src/services/order-notify.ts:120` (`inFlight` tylko w pamięci), `196-219`;
  - `frontend/src/components/OrderNotifyStatus.tsx:66`.
- **Naprawa:** przed wysyłką zapisać w `activity_log` wpis `order_notify` ze statusem `pending` (w tej samej transakcji co zlecenie albo zaraz po COMMIT). Potem:
  - przy starcie backendu każdy `pending` starszy niż ok. 2 min przestawić na `failed` z powodem „przerwane restartem” (albo wysłać ponownie);
  - karta pokazuje `failed`, więc pojawia się „Ponów”;
  - `lastOrderNotify` traktuje `pending` jako „była próba”.

### M3. ŚREDNIA: „Ostatni test” na pasku stanu nie unieważnia się po zmianie skrzynki
- **Kroki:**
  - Sprawdź połączenie → OK, potem zmień hasło na złe i Zapisz. Pasek pokazuje dalej zielone „OK · 11:33 (sprawdzenie połączenia)”.
  - W drugą stronę: test się nie udaje, poprawiasz hasło i zapisujesz. Pasek pokazuje czerwone „Błąd”, choć konfiguracja jest już dobra.
- **Skutek:** pasek stanu nie zgadza się z rzeczywistością w dokładnie tym momencie, w którym człowiek coś zmienia. To narusza miarę właściciela („pasek zgodny z rzeczywistością”).
- **Miejsce:**
  - `src/routes/admin-mail.ts:120-212` (PUT `/settings` nie rusza `mail.last_check`), także `/import-cma` (`:266`);
  - `frontend/src/pages/AdminMail.tsx:506-516`.
- **Naprawa:** gdy zmienia się którekolwiek z pól SMTP i nadawcy (`smtpHost/Port/Secure/User/Password/fromAddress`), skasować `mail.last_check` albo dopisać `stale: true`. Pasek pokazuje wtedy szare „Ustawienia zmienione — sprawdź połączenie”.

### M4. NISKA: „Ponów” (API) wysyła powiadomienie dla zlecenia, które nigdy go nie miało, mimo wyłącznika i zakresu
- **Kroki:** powiadomienia wyłączone (albo zakres „tylko od klientów”) → zlecenie wewnętrzne → konto `orders: edit` (`pt-edytor`) robi `POST /orders/:id/notify/retry` → 200, mail wychodzi.
- **Skutek:** każdy z edycją zleceń może wywołać po jednym mailu dla każdego zlecenia w bazie, także historycznego, z pominięciem wyłącznika. Adresat jest stały, więc to nie otwarty przekaźnik, ale spam w skrzynce biura i obejście decyzji admina.
- **Miejsce:** `src/services/order-notify.ts:231-245` (blokuje tylko `sent` i w toku).
- **Naprawa:** ponowienie wyłącznie przy `last?.status === "failed"` (później także `pending` z M2), a przy `last == null` zwracać 409 „Dla tego zlecenia nie było powiadomienia”.

### M5. NISKA: wiszący SMTP oznacza wieczne „Wysyłam…” na karcie i blokadę „Ponów” do 10 min
- **Kroki:**
  - Atrapa `silent`: odpowiedź API wraca szybko (57 ms), ale błąd pojawia się dopiero po 20 s (`greetingTimeout`). Karta odświeża się 5 × co 2 s (10 s), potem przestaje i zostaje „Wysyłam…” do przeładowania strony.
  - Atrapa `hang-data` (serwer milknie po DATA): `transport` nie ma `socketTimeout`, więc działa domyślne 10 min nodemailera. Przez ten czas `inFlight`, a „Ponów” daje 409.
- **Miejsce:**
  - `frontend/src/components/OrderNotifyStatus.tsx:48`;
  - `src/services/mail-sender.ts:135-141`.
- **Naprawa:**
  - dodać `socketTimeout: 30000` w `createMailTransport`;
  - karta ma odpytywać do ok. 60 s (np. 2 s, potem 5 s) albo do zniknięcia `inFlight`.

### M6. NISKA: historia wysyłek i karta podają różne powody tego samego błędu
- **Kroki:** port zamknięty (ECONNREFUSED).
  - Karta i dziennik zlecenia: „Nie można połączyć z 127.0.0.1:4145 — serwer odrzucił połączenie (sprawdź port).”
  - `mail_log` i Historia wysyłek: „Błąd połączenia SMTP: przekroczono limit czasu połączenia.”
- **Miejsce:** `src/services/mail-sender.ts:55` (`describeSmtpError` mapuje każdy `ESOCKET` na timeout; nodemailer opakowuje ECONNREFUSED w `ESOCKET`), wywołanie `:294`.
- **Naprawa:** zapisywać do `mail_log` `explainSmtpError(...).message` (+ `detail`) zamiast `describeSmtpError`, albo poprawić `describeSmtpError` tak jak `explainSmtpError` (szukać kodu w `message`).

### M7. NISKA (stara usterka, potwierdzona): czasy UTC pokazywane jako lokalne
- **Historia wysyłek:** 10:32 przy czasie lokalnym 11:32, a pasek stanu i karta na tej samej stronie pokazują 11:33. `mail_log.created_at` to `datetime('now')` (UTC bez strefy), a `fmtDateTime` (`frontend/src/components/admin-assistant/helpers.ts:91`) robi `new Date("2026-11-30 10:32:00")`, co przeglądarka czyta jako czas lokalny. Wywołanie: `frontend/src/components/MailLogTable.tsx:94`.
  **Naprawa:** w `MailLogTable` parsować jak `plDateTime` w `AdminMail.tsx:90` (`replace(" ", "T") + "Z"`). Najlepiej wydzielić jeden helper `parseSqliteUtc` w `lib/utils` i użyć go w obu nowych plikach (`plDateTime` jest dziś skopiowany w `AdminMail.tsx` i `OrderNotifyStatus.tsx`). Nie zmieniać globalnie `fmtDateTime`, bo dostaje też ISO z `Z`.
- **Treść maila (każde powiadomienie):** „Utworzono / Zaktualizowano: 30.11.2026, 10:26”. `dateTime()` w `src/lib/order-mail.ts:219-230` parsuje UTC z SQLite jako czas lokalny serwera. Na produkcji (`TZ=Europe/Warsaw`) wyjdzie godzina za wcześnie.
  **Naprawa:** tak samo, dopisać `Z`, i formatować z `timeZone: "Europe/Warsaw"`.

### M8. NISKA: niezapisany szkic ginie bez ostrzeżenia przy nawigacji w aplikacji
- **Kroki:** zmień Serwer → kliknij „CMA → Ustawienia” (albo pozycję w menu bocznym) → Wstecz. Zmiana przepadła i nikt nie zapytał.
- **Miejsce:** `frontend/src/pages/AdminMail.tsx:288-297`. Jest tylko `beforeunload` (zamknięcie karty lub przeładowanie), nie ma blokady routera.
- **Naprawa:** `useBlocker` z React Router (jak w innych formularzach z szkicem, jeśli są) z `uiConfirm`. Dla linku do CMA wystarczy `target="_blank"` albo potwierdzenie.

### M9. NISKA: na czystej instalacji pole „Serwer” jest wypełnione `smtp.zenbox.pl`
- Przy stanie „nic nieustawione” pasek mówi „Nieskonfigurowana — Nie ustawiono loginu SMTP”, ale w polu Serwer stoi wartość `smtp.zenbox.pl` (domyślna z `MAIL_DEFAULTS`), a nie podpowiedź. Doc wykonawcy wymienia to jako problem „przed”, a zostało. Ktoś, kto nie zna interfejsu, uzna, że serwer jest już ustawiony.
- **Miejsce:**
  - `frontend/src/pages/AdminMail.tsx:542` (`val("smtpHost")` bierze domyślne);
  - `src/lib/mail-config.ts` (`MAIL_DEFAULTS.smtpHost`).
- **Naprawa:** gdy `sources.smtpHost === "default"`, pokazywać pusty input z placeholderem `np. smtp.zenbox.pl`. Port 465 może zostać.

### M10. NISKA: `test-on-copy.ts` przy błędzie przepuszcza dalej i nie czyści poczty CMA
- **Miejsce:** `scripts/test-on-copy.ts:53-63`.
  - `catch {}` łapie każdy błąd, nie tylko brak tabeli. Gdy DELETE się nie uda, testy pójdą na kopii z hasłem SMTP.
  - Kopia niesie dalej `cma_mail_settings.password` i `import_enabled=1`, `patrol_enabled=1`: prawdziwe hasło skrzynki msajdak@ w każdym katalogu `alfa-test-*`.
- **Sprawdzone:**
  - działa, bo kasuje w kopii, a źródło otwiera `readonly`;
  - prawdziwej bazy nie dotyka;
  - pełny przebieg regresji poniżej przeszedł.

  Dodatkowe zabezpieczenie: testy in-process nie oddają pętli zdarzeń (`setImmediate`). Bez `__waitForOrderNotifications` żadna wysyłka w trakcie testu nie rusza. Sprawdziłem to na osobnej kopii z włączonymi powiadomieniami na atrapę: test-offers, test-lead-order, test-order-intake-expansion i test-public-order-form nie wysłały nic.
- **Naprawa:**
  - łapać tylko `no such table` i w każdym innym przypadku przerwać;
  - dodatkowo wyczyścić w kopii `cma_mail_settings` (`password=''`, `import_enabled=0`, `patrol_enabled=0`, `send_enabled=0`) i `push_subscriptions`.

### M11. NISKA: adres powiadomień przyjmuje znaki sterujące
- `PUT /admin/mail/settings {orderNotifyTo: "a@b.pl\u0000"}` daje 200 i wartość zapisuje się w bazie. `EMAIL_RE` (`src/lib/mail-config.ts:33`) wyklucza `\s`, ale nie `\0` ani innych znaków sterujących, a `trim()` ich nie usuwa. Wprowadzić to może tylko admin, a wysyłka po prostu się nie uda.
- **Naprawa:** w `EMAIL_RE` zamiast `[^\s…]` użyć `[^\s\x00-\x1f\x7f@,;<>"]`.

---

## Hipotezy (niepotwierdzone albo poza zakresem)

- **H1.** `POST /orders/:id/notify/retry` przy błędzie SMTP zwraca **502**. Przy proxy, które podmienia treść odpowiedzi 5xx (np. Cloudflare), front zamiast „Serwer odrzucił login lub hasło” dostanie stronę błędu proxy. Bezpieczniej użyć 422 lub 409. Na Traefiku bez modyfikacji błędów działa poprawnie.
- **H2.** Publiczny formularz zapisuje CR/LF w nazwie obiektu, płatnika i zgłaszającego (np. `"Obiekt\r\nBcc: x"`). W mailu nie ma to skutku, bo nodemailer koduje temat (`=?UTF-8?Q?…?=`) i nie powstał żaden nagłówek ani dodatkowy adresat. Treść tekstowa ma jednak przez to linie „Bcc: …”. To obszar drugiej ekipy (walidacja `public.ts`), zgłaszam tylko informacyjnie.
- **H3.** Dwa równoległe `POST /orders` z identycznym body tworzą dwa zlecenia (stara cecha, nie z tej paczki). Każde dostaje dokładnie jedno powiadomienie, więc dla tej paczki to nie jest błąd. Kreator przeklikany z dwuklikiem w „Wyślij zlecenie” wysłał jedno żądanie i jeden mail.
- **H4.** Komunikat powodu „Wysyłka maili jest wyłączona w ustawieniach poczty” (`mail-config.ts:468`) nie pasuje do nowej nazwy włącznika „Ręczna wysyłka maili”. To kosmetyka.
- **H5.** `GET /orders/:id/notify` widzi każdy z `orders: view`, z adresem powiadomień i surową odpowiedzią serwera SMTP w `detail`. Haseł tam nie ma, wpisuję to tylko jako informację.

---

## Czyste (sprawdzone, bez uwag)

**Dokładnie jedno powiadomienie (atrapa SMTP, liczenie maili):**
- kreator `/orders/formularz` przeklikany do końca, z dwuklikiem w „Wyślij zlecenie”: 1;
- `POST /orders`: 1, temat „Nowe zlecenie”;
- `POST /orders` z `leadId` (ścieżka awaryjna formularza z szansy): 1, temat „Nowe zlecenie z szansy”. Późniejsza wygrana tej szansy daje 409 i nie ma drugiego maila;
- `POST /leads/:id/win`: 1. Dwie równoległe wygrane: 201 i 409, jeden mail;
- `POST /offers/:id/accept`: 1. Dwie równoległe akceptacje: 200 i 409, jeden mail;
- formularz publiczny, firma i osoba prywatna: po 1, temat „Zgłoszenie od klienta”;
- powtórka z tym samym znacznikiem i dwa równoległe wysłania: `duplicate: true`, bez drugiego maila;
- edycja (PUT), zmiana statusu i usunięcie: 0 maili.

**Drogi, których nie ma:**
- akceptacji oferty z publicznego linku nie ma, bo `/public-offer/:token` jest tylko do odczytu;
- duplikowania zleceń i importu przez API nie ma;
- seedy i importy piszą wprost do bazy.

**Zakres i wyłącznik:**
- zakres „tylko od klientów”: wewnętrzne 0, publiczne 1, a po przełączeniu na „wszystkie” od razu działa;
- wyłącznik OFF daje 0.

**Niezawodność:**
- przy SMTP milczącym odpowiedź API przychodzi po 57 ms (zlecenie) i 30 ms (publiczne), a powód pojawia się w dzienniku po 20 s;
- złe hasło, port zamknięty i odrzucony adresat (550): czytelne komunikaty na karcie, w szczegółach surowy tekst, wpis w `mail_log` z `variant=notify`;
- „Ponów”:
  - trzy równoległe kliknięcia dają 200, 409 i 409, czyli jeden mail; dwuklik w UI też daje jeden mail;
  - na wysłanym zwraca 409;
  - użytkownicy `view`, `none` i anonim dostają 403/401, a konto tylko do podglądu nie widzi przycisku;
  - wpis „(ponowił: …)”.

**Bezpieczeństwo i treść maila:**
- uprawnienia `/admin/mail/*` (ustawienia, test-smtp, test-notify, verify, import-cma): anonim 401, zwykły użytkownik, podgląd i edytor 403. Nie ma otwartego przekaźnika dla nieuprawnionych;
- hasło SMTP nie wraca w GET ani PUT, ani w `import-cma`. Hasła CMA nie ma w odpowiedziach. W `activity_log`, `mail_log`, `mail.last_check` i logu backendu nie ma hasła;
- walidacja adresu powiadomień odrzuca:
  - kilka adresów (`,` i `;`);
  - nową linię z `Bcc:`;
  - nazwę wyświetlaną;
  - `a@b`.

  Włączenie bez adresu daje 400 z czytelnym komunikatem. Wyczyszczenie adresu przy włączonych też daje 400. Na froncie „Zapisz” jest wtedy nieaktywny;
- wstrzyknięcie nagłówków przez pola zgłoszenia nie działa, bo jest tylko jeden RCPT;
- HTML i skrypt w polach są poprawnie escapowane (`<title>`, preheader, wiersze, uwagi);
- polskie znaki w temacie i pola po 190 znaków oraz uwagi 4900 znaków wysyłają się poprawnie;
- w mailu nie ma marż ani prowizji. Zgłoszenie publiczne ma kwoty „—”.

**Wyłącznik „Ręczna wysyłka maili” (przeszukane `sendEnabled`, `isMailSendingReady`, `sendMail`):**
- maile ze zleceń (`orders.ts:1056`) i Grupy interwencyjne (`intervention-groups.ts:811`) nadal wymagają włącznika;
- obchodzą go tylko powiadomienia, test-smtp i test-notify (zamierzone, tylko dla admina);
- poczta CMA ma własny `send_enabled`, bez zmian;
- nowe klucze mają domyślnie `order_notify_enabled = 0`, więc istniejąca instalacja niczego sama nie zacznie wysyłać.

**/admin/poczta:**
- wszystkie `data-testid` z HEAD zostały (porównanie `comm`);
- przy 390 px nie ma poziomego przewijania;
- przy niezapisanych zmianach skrzynki „Sprawdź połączenie” i test są zablokowane z komunikatem;
- pasek stanu przy szkicu pokazuje stan zapisany. Oprócz M3 jest zgodny w stanach: nic, SMTP bez testu, test nieudany, wszystko włączone;
- plakietka wersji przy 1440 px leży w prawym marginesie karty, nie przykrywa treści, a lepki pasek „Niezapisane zmiany” ją zasłania. Bez uwag.

**Karta zlecenia:** stany wysłane, nieudane z Ponów, w toku i po ponowieniu działają przy 1440 i 390 bez poziomego przewijania.

**Regresja** (`MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts scripts/<t>.ts`, każdy osobno): test-order-notify, test-order-mail, test-mail-config, test-intervention-groups, test-public-order-form, test-order-intake-expansion, test-lead-order, test-offers, test-perms-audit, test-maintenance. Wynik: wszystkie 10 przeszło (rc=0, zero FAIL). Uwaga dla następnych: `TMPDIR` w długiej ścieżce scratchpadu psuje potok IPC tsx (`EADDRINUSE …pipe`), użyj krótkiego, np. `/tmp/claude-1000/ptm`.

Zrzuty i skrypty: `scratchpad/poczta-test/{shots,js}` (m.in. `A-zero-1440.png`, `D-all-390.png`, `card-failed-390.png`).

---

## Naprawy (2026-11-30, druga ekipa)

Wszystko na drzewie roboczym (bez commitów, migracji, zmian `schema.ts` i nowych zależności; `src/index.ts` nietknięty).

### Status
| | Status | Jak |
|---|---|---|
| M1 | naprawione | adres bazowy maili automatycznych WYŁĄCZNIE z konfiguracji (niżej) |
| M2 | naprawione | wpis „w toku” przed wysyłką + leniwe domykanie po restarcie |
| M3 | naprawione | `mail.last_check` z odciskiem konfiguracji (`fp`), w API `lastCheck.stale` |
| M4 | naprawione | `orderNotifyRetryBlock`: tylko po nieudanej/przerwanej próbie, z włącznikiem i zakresem |
| M5 | naprawione | limity SMTP 15/15/30 s + twardy limit 60 s; karta odpytuje do skutku, po 90 s „trwa dłużej — Odśwież” |
| M6 | naprawione | `describeSmtpError` = `explainSmtpError` (jeden słownik); cisza gniazda ma własny komunikat |
| M7 | naprawione | mail: `dateTime` dopisuje `Z` i formatuje w `Europe/Warsaw`; front: `lib/dbTime.ts` (`parseTimestamp` z kalendarza) w historii, pasku i na karcie |
| M8 | naprawione | `lib/useUnsavedChangesGuard.ts`: `beforeunload` + potwierdzenie przy kliknięciu odnośnika w aplikacji (BrowserRouter nie ma `useBlocker`); przycisk „Wstecz” przeglądarki nie jest przechwytywany |
| M9 | naprawione | serwer z wartości domyślnej = puste pole z placeholderem „np. smtp.zenbox.pl (domyślny)”; wyczyszczenie nie zapisuje pustego serwera |
| M10 | naprawione | `test-on-copy.ts`: czyszczenie PO migracjach, w transakcji, z kontrolnym zapytaniem; każdy błąd przerywa; czyści też `cma_mail_settings` (hasło, import, podjazdy, wysyłka, auto-wysyłka) i `push_subscriptions` — wyłącznie w kopii |
| M11 | naprawione | `EMAIL_RE` wyklucza `\x00-\x1f\x7f` |
| H1 | naprawione | ponowienie z błędem SMTP → 422 zamiast 502 |
| H2, H3, H5 | bez zmian | poza zakresem (H2 — obszar `public.ts`, nie ruszany poza M1) |
| H4 | bez zmian | kosmetyka komunikatu włącznika |

### M1 — skąd adres bazowy
- Nowe ustawienie **„Adres aplikacji”** (`mail.app_url`, pole `appUrl` w `MAIL_FIELDS`, bez migracji), env `APP_PUBLIC_URL` jako zapas (precedencja DB → env). Walidacja `normalizeAppUrl`: tylko http/https + host (+port), bez ścieżki, zapytania, loginu i znaków sterujących; zapisywany sam origin. UI: sekcja 1 → „Linki w mailach”, przycisk „Użyj tego adresu” (origin przeglądarki admina), pasek stanu: „Ustaw adres aplikacji, żeby maile miały linki”.
- `appBaseUrl()` (`src/lib/mail-config.ts`) — tylko konfiguracja. `resolveBaseUrl(c)` przeniesione do `src/lib/app-url.ts`: konfiguracja → dopiero potem nagłówki (`Origin` → `X-Forwarded-Host` → `Host`, z walidacją formatu). `order-mail.ts` zostaje czystą funkcją.
- Bez adresu: `buildOrderInternalMail(…, { standalone: true })` — bez `<img>` logo, bez przycisku do CRM, dopisek „Otwórz zlecenie w aplikacji: ZL-… (Zlecenia → wyszukaj numer)”.

| Miejsce | Trasa | Decyzja |
|---|---|---|
| `public.ts` order-intake → powiadomienie | publiczna | tylko konfiguracja (`baseUrl` usunięty z wywołania) |
| `orders.ts` POST `/` → powiadomienie | za logowaniem, wysyłka automatyczna | tylko konfiguracja |
| `leads.ts` win, `offers.ts` accept → powiadomienie | j.w. | tylko konfiguracja |
| `orders.ts` `/notify/retry` | za logowaniem | tylko konfiguracja (to samo powiadomienie) |
| `admin-mail.ts` test-notify, test-order | admin | tylko konfiguracja (test ma wyglądać jak prawdziwe) |
| `orders.ts` mail-preview i `/mail/send` (ręczny mail zlecenia) | za logowaniem, człowiek widzi podgląd | `resolveBaseUrl`: konfiguracja, potem nagłówki |
| `intervention-groups.ts` preview/send | j.w. | j.w. |
| `plugin.ts` `/me`, import (wtyczka, token Bearer) | za tokenem | j.w. (+ origin żądania) |
| `warehouse-plugin.ts` paczka wtyczki | admin | j.w. |
| `calendar-shares.ts` `publicOrigin` (link `/u/:token` zwracany zalogowanemu) | za logowaniem | `PUBLIC_BASE_URL` → konfiguracja → nagłówki |
| ICS `feedUrl`, oferty publiczne | — | bez zmian: ICS bierze origin żądania (zwracany zalogowanemu), oferta — adres składa przeglądarka |
| push (`lib/push.ts`) | — | ścieżki względne, nie dotyczy |

Uzasadnienie nagłówków w trasach za logowaniem: sesja `SameSite=Lax` (cudze POST-y nie niosą ciasteczka), `Host`/`X-Forwarded-Host` nie da się podstawić z obcej strony bez CORS, a podmiana przez curl z własną sesją psuje tylko mail, który pracownik sam wysyła i ogląda.

### M2 — ślad przed wysyłką
`scheduleOrderNotification` synchronicznie zapisuje w `activity_log` wpis `order_notify` ze `status: "pending"` i `boot` (losowy identyfikator procesu); wynik nadpisuje TEN SAM wiersz (jeden wpis na próbę). Wpis „w toku” jest osierocony, gdy nie ma go w mapie wysyłek procesu i (`boot` inny = sprzed restartu) albo jest starszy niż 3 min. Domykanie leniwie: `lastOrderNotify` (karta, GET `/notify`, ponowienie, planowanie) + jednorazowe zbiorcze `sweepInterruptedOrderNotifications` przy pierwszym użyciu modułu → „Nie wysłano … wysyłka przerwana (np. restart serwera) i nie wiadomo, czy mail wyszedł”, karta pokazuje „Ponów”. `src/index.ts` nie był potrzebny. Przerwana próba liczy się jako próba (brak drugiej automatycznej wysyłki).

### Testy
- `test-order-notify` 102 OK (nowe: M1a–l z wrogimi `Origin`/`Host`/`X-Forwarded-Host`/`X-Forwarded-Proto`/`Referer` dla formularza publicznego, POST /orders, wygranej, oferty, ponowienia, testowego powiadomienia i zlecenia; M2a–j; M3a–e; M4a–d; M11; B: 3 warianty, podgląd = wysyłka, link do listy, inny adres, walidacja, limit 429, admin jako domyślny adresat, bez skrzynki, 403 dla nie-admina, test-notify = ta sama funkcja, zero wierszy w `orders`/`objects`/`contractors`/ich dzienniku, 7 wpisów `mail_log` „test”), `test-order-mail` 115 (M7a–c, M1a–e, „do ustalenia”), `test-mail-config` 78 (M11, `normalizeAppUrl`, `appBaseUrl` DB/env, `resolveBaseUrl`, odcisk M3, M6, M5).
- Bez poprawek (tymczasowe cofnięcie w kopii plików, przywrócone z kopii w scratchpadzie, bez `git stash`): padają M1d–i, M2d–g/i, M3b/e, M4a–d, M11 (oba pliki), M6a–b, M7a–c, M1a (logo) + kaskada B.
- Regresja na kopii: test-intervention-groups 111, test-public-order-form 71, test-order-intake-expansion 63, test-lead-order 131, test-offers 410, test-perms-audit 47, test-maintenance 105, test-leads 158 — wszystkie rc=0. Oba `tsc` czyste, eslint zmienionych plików frontu czysty.

### Przeklikane (kopia `scratchpad/poczta-fix/db`, backend 4151, proxy 4152, atrapy SMTP 127.0.0.1:4155 ok / 4156 hang-data)
Czysta instalacja (puste „Serwer”, ostrzeżenie o adresie aplikacji, „Wyślij testowe zlecenie” nieaktywne z wyjaśnieniem, podgląd działa); M8 (potwierdzenie przy „CMA → Ustawienia”, anulowanie zostawia szkic); konfiguracja z UI + „Użyj tego adresu”; „Sprawdź połączenie”; trzy warianty testowego zlecenia wysłane do atrapy, HTML wyrenderowany 1440/390; M3 (zmiana hasła → „Nie testowano po zmianie skrzynki”, ponowne sprawdzenie → OK); M1 na żywo (wrogie nagłówki: z adresem linki `http://localhost:4152/…`, bez adresu — bez linków, bez `<img>`, z dopiskiem); M5 (hang-data: karta „Wysyłam…”, po 31,5 s „Serwer … przestał odpowiadać …” + Ponów → wysłane); M2 na żywo (kill backendu w trakcie → po starcie „przerwane”, Ponów → wysłane). 390 px bez poziomego przewijania. Zrzuty: `scratchpad/poczta-fix/shots/`.

### Otwarte
- Przycisk „Wstecz” przeglądarki przy niezapisanym szkicu nie pyta (tylko odnośniki i zamknięcie karty) — do pełnej blokady potrzebny router danych.
- Limit testowych wysyłek jest w pamięci procesu (restart zeruje).
- H2 (CR/LF w polach formularza publicznego) — dla ekipy `public.ts`.
