# Poczta: powiadomienia o nowych zleceniach i porządki na /admin/poczta (2026-11-30)

Właściciel zapytał: „Czy zlecenia idą gdzieś na maila po zrobieniu, czy tylko do CRM?” Do tej pory szły tylko do CRM. Decyzja: „na razie tylko żeby szły na maila jednego, dedykowanego”. Drugie zadanie: „uporządkować /admin/poczta”.
Ograniczenia: bez migracji, bez zmian w `schema.ts`, bez nowych zależności. Nowe ustawienia to klucze `mail.*` w `app_settings`.

> **Do zrobienia przez właściciela po wdrożeniu:** Administracja → Poczta:
> (1) w sekcji 1 ustawić skrzynkę nadawczą (albo „Skopiuj dane z poczty CMA”), Zapisz, potem „Sprawdź połączenie”;
> (2) w sekcji 1 → „Linki w mailach” kliknąć **„Użyj tego adresu”** (będąc na produkcyjnym adresie aplikacji) albo wpisać go ręcznie, Zapisz — bez tego powiadomienia wychodzą bez linków i bez logo (alternatywa: env `APP_PUBLIC_URL` w Dokploy);
> (3) w sekcji 3 wpisać adres powiadomień (np. `zlecenia@alfagroup.com.pl`), wybrać „Wszystkie” albo „Tylko zgłoszenia od klientów”, włączyć i zapisać;
> (4) w sekcji 1 → „Testowe zlecenie” obejrzeć podgląd i wysłać trzy warianty (z biura / od klienta / z szansy) — albo „Wyślij testowe powiadomienie” w sekcji 3.
> Powiadomienia są **domyślnie wyłączone**. Ręczna wysyłka (sekcja 2) zostaje tak, jak była ustawiona.

## A. Powiadomienie o nowym zleceniu

### Drogi tworzenia zlecenia i miejsca wpięcia
Każda droga po zatwierdzeniu transakcji woła tę samą funkcję, `scheduleOrderNotification(orderId, { origin, baseUrl })` z `src/services/order-notify.ts`:

| Droga | Plik | origin → temat |
|---|---|---|
| `POST /api/orders` (formularz wewnętrzny, „Nowe zlecenie”) | `src/routes/orders.ts` | `internal` → „Nowe zlecenie ZL-…”; `lead`, gdy zlecenie ma `leadId` |
| `POST /api/public/order-intake` (firma i osoba prywatna; wywołanie stoi po wpisach `public_intake`/`rodo_consent`) | `src/routes/public.ts` | `public` → „Zgłoszenie od klienta ZL-…” |
| `POST /api/leads/:id/win` (wygrana z karty szansy; jedno wywołanie po transakcji) | `src/routes/leads.ts` | `lead` → „Nowe zlecenie z szansy ZL-…” |
| `POST /api/offers/:id/accept` (akceptacja oferty w Ofertach) | `src/routes/offers.ts` | `offer` → „Nowe zlecenie ZL-…” |

Pełny temat wygląda tak: `<prefiks> ZL-… — [ZDW] OBIEKT / Płatnik`. Treść to wewnętrzny mail zlecenia (`buildOrderInternalMail`) z odnośnikiem `…/orders/:id` i akapitem „skąd” (od klienta: „kwoty do ustalenia”; z szansy: rodzaj wdrożenia i oferta V-Tools). Do klienta nic nie wychodzi automatycznie.

**Adres aplikacji (po teście M1, `docs/TEST-2026-11-30-POCZTA.md` → „Naprawy”).** Adres bazowy linków i logo w powiadomieniach (i ich ponowieniu, i w testach z panelu) pochodzi WYŁĄCZNIE z konfiguracji: ustawienie „Adres aplikacji” (`mail.app_url`) albo env `APP_PUBLIC_URL` — nigdy z nagłówków żądania (formularz publiczny jest anonimowy; wcześniej `Origin: https://evil…` dawał link phishingowy w mailu do biura). Bez adresu mail idzie bez linków i bez logo, z dopiskiem „Otwórz zlecenie w aplikacji: ZL-…”. Ręczne maile ze zleceń i Grup interwencyjnych (trasy za logowaniem) używają `resolveBaseUrl` z `src/lib/app-url.ts`: konfiguracja, a dopiero bez niej nagłówki.
Masowe drogi, czyli `scripts/seed-dev/*` i importy, wstawiają wiersze bezpośrednio do bazy. Tej funkcji nie wołają, więc nie wysyłają powiadomień.

### Ustawienia (`app_settings`, bez migracji)
- `mail.order_notify_enabled`: domyślnie `0`.
- `mail.order_notify_to`: jeden adres, walidowany. Włączenie bez adresu kończy się błędem 400.
- `mail.order_notify_scope`: `all` (domyślnie) albo `public`.
- `mail.last_check`: JSON z wynikiem ostatniego „Sprawdź połączenie” lub testu, do paska stanu. To nie jest ustawienie.

Powiadomienia mają własny włącznik, niezależny od `mail.send_enabled`. Ten włącznik nazywa się teraz „Ręczna wysyłka maili” i obejmuje też Grupy interwencyjne. Powiadomienia wymagają za to kompletnego SMTP. Sprawdza to `isSmtpConfigured`, czyli gotowość bez patrzenia na włącznik ręcznej wysyłki. `sendMail` dostał opcję `ignoreSendSwitch`. Wiadomość testowa i „Sprawdź połączenie” też nie zależą już od włącznika ręcznej wysyłki.

### Niezawodność
- Zapisu zlecenia nic nie blokuje. Decyzja (włącznik, zakres, duplikat) zapada synchronicznie, a wysyłka rusza w `setImmediate` po odpowiedzi. Każdy błąd jest złapany i funkcja nigdy nie rzuca. Test N2a sprawdza to tak: transport wisi 1500 ms, a odpowiedź przychodzi w mniej niż 1000 ms.
- Dziennik zlecenia (`activity_log`): `action=note_added`, `field=order_notify`, `new_value` = JSON `{status, to, origin, message, detail}`. Summary to „Powiadomienie o nowym zleceniu wysłane do …” albo „Nie wysłano powiadomienia … : <powód>”. Każda próba trafia też technicznie do `mail_log` (`variant=notify`, w historii widoczna jako „Powiadomienie o zleceniu”).
- Dokładnie jedna automatyczna próba na zlecenie. Pomijane jest zlecenie, które ma już wpis `order_notify` albo właśnie jest w wysyłce. Powtórka zgłoszenia publicznego zwraca ten sam numer bez nowego zlecenia. Druga wygrana tej samej szansy dostaje 409. Edycja i zmiana statusu niczego nie wysyłają.
- Karta zlecenia (`components/OrderNotifyStatus.tsx`) pokazuje jeden z trzech stanów:
  - „Powiadomienie o nowym zleceniu wysłane do … · data”;
  - czerwony pasek „Nie wysłano … · powód” z przyciskiem **Ponów** i rozwijanymi „Szczegółami” (surowy tekst);
  - „Wysyłam…”, gdy wysyłka trwa (pasek sam się odświeża).
- Ponowienie działa jak ręczna wysyłka: `POST /orders/:id/notify/retry`, uprawnienie „edit” zakładki orders. Gdy powiadomienie już wyszło, odpowiedź to 409.
- API: `GET /orders/:id/notify`, `POST /orders/:id/notify/retry`, `POST /admin/mail/verify-smtp` (niczego nie wysyła), `POST /admin/mail/test-notify`.
- Błędy SMTP są opisane po ludzku przez `explainSmtpError`, np. „Serwer odrzucił login lub hasło”, „Nie można połączyć z host:port — serwer odrzucił połączenie”, błąd SSL/STARTTLS, „nie znaleziono serwera”. Surowy tekst trafia do `detail` i jest widoczny pod „Szczegóły”.
- Bezpieczeństwo testów: `scripts/test-on-copy.ts` kasuje w KOPII bazy `mail.smtp_password`, `mail.send_enabled` i `mail.order_notify_enabled`. Testy tworzące zlecenia nie mają więc jak wysłać poczty z kopii produkcji.

### Testy
`scripts/test-order-notify.ts` ma 48 asercji (N1–N6). Transport podmienia `__setMailTransportForTests`, więc żaden prawdziwy mail nie wychodzi.
Gdy `scheduleOrderNotification` jest wyłączony („bez poprawki”), nie przechodzi 22 asercji (N2c–N2o, N3c, N4b–N4e, N4i, N5c–N5f).

## B. /admin/poczta

### Audyt (przed): zrzuty `przed-poczta-1440.png`, `przed-poczta-390.png`
- Brak stanu. Nie widać, czy wysyłka działa, kiedy był ostatni test ani czy skrzynka jest kompletna. Pole Host było wstępnie wypełnione domyślnym `smtp.zenbox.pl`, więc skrzynka wyglądała na skonfigurowaną.
- Przy każdym polu stał znaczek „domyślne”, czyli szum.
- Najważniejszy przełącznik („Wysyłka włączona”, w praktyce główny bezpiecznik) leżał na dole sekcji „Maile ze zleceń”, a ostrzeżenie pod nim powtarzało jego opis.
- „Test” był osobną kartą i od razu wysyłał prawdziwy mail. Nie było samego sprawdzenia połączenia. Test wymagał włączonej wysyłki, choć konfiguruje się go przed włączeniem.
- Błędy SMTP pokazywały się jako surowy tekst („Błąd SMTP: …”).
- Relacja do CMA była niejasna. Opis „To samo, którym CMA pobiera raporty” sugerował jedną skrzynkę, a na stronie nie było odnośnika do ustawień CMA (`/cma/ustawienia`: import raportów kamer, podjazdy, wysyłka usterek). Użytkownik nie wie, która strona do czego służy.
- Na 390 px tabela historii ucina kolumny (przewija się wewnątrz). To zostaje bez zmian, tak działa `MailLogTable`.
- Kolejność sekcji nie odpowiadała kolejności konfiguracji: „Nadawca” był osobno, test na końcu.

### Nowy układ (po): `po-poczta-1440.png`, `po-poczta-390.png`
0. **Pasek stanu** (`mail-status`): Skrzynka nadawcza (adres · host:port albo „Nieskonfigurowana — powód”) · Ręczna wysyłka · Powiadomienia (adres / zakres) · Ostatni test (OK/Błąd, czas, rodzaj). Kropki są zielone, szare albo czerwone, a każdy kafelek prowadzi do swojej sekcji.
1. **Skrzynka nadawcza (SMTP)** ze znaczkiem „Gotowa/Nieskonfigurowana”. Zawiera serwer, port, SSL, login, hasło, „Skopiuj dane z poczty CMA” i podsekcję Nadawca. Blok „Sprawdź, czy działa” ma „Sprawdź połączenie” (niczego nie wysyła) i „Wiadomość testowa”. Wynik jest zielony albo czerwony, z „Szczegółami”. Przy niezapisanych zmianach przyciski czekają na zapis i strona to mówi.
2. **Maile ze zleceń — wysyłka ręczna**: włącznik ze znaczkiem stanu (pierwszy w sekcji), odbiorcy wariantu „Wewnętrzny”, UDW. Ostrzega, gdy włącznik jest włączony, a skrzynka nie działa.
3. **Powiadomienia o nowych zleceniach**: włącznik, adres, zakres (dwa duże przyciski wyboru z opisem) i „Wyślij testowe powiadomienie”. Gdy SMTP nie jest gotowe, sekcja mówi to wprost i daje link do sekcji 1.
4. **Inne skrzynki**: karta „Poczta CMA” z jednym zdaniem i przyciskiem „CMA → Ustawienia”.
5. **Historia wysyłek** bez zmian funkcjonalnych (nowy typ „Powiadomienie o zleceniu”).

Zapis działa jak w Administracja → Firma: szkic i jeden lepki pasek „Niezapisane zmiany · Odrzuć · Zapisz”. Znaczek źródła pokazuje się tylko dla wartości z env. Wszystkie dotychczasowe `data-testid` zostały, nowe to: `mail-status*`, `mail-verify-run/result`, `mail-notify-*`, `mail-link-cma`, `mail-smtp-state`, `mail-send-state`, `mail-test-dirty`.
Hasło nigdy nie wracało z serwera (tylko `hasPassword`) i tak zostaje. Sprawdza to test N6e.

### Przeklikane (kopia bazy, backend 4111, proxy 4112, atrapa SMTP 127.0.0.1:4125)
Kolejno:
- konfiguracja od zera i zapis;
- „Sprawdź połączenie” OK;
- zły port: „Nie można połączyć z 127.0.0.1:4126 — serwer odrzucił połączenie (sprawdź port).” + Szczegóły „ESOCKET · connect ECONNREFUSED…”;
- złe hasło: „Serwer odrzucił login lub hasło…”;
- wiadomość testowa;
- włączenie powiadomień: bez adresu „Zapisz” jest zablokowany;
- testowe powiadomienie;
- zlecenie wewnętrzne (POST `/api/orders`) i zgłoszenie publiczne (`/public/order-intake/start` → POST): w atrapie po jednym mailu „Nowe zlecenie ZL-…” i „Zgłoszenie od klienta ZL-…”, karta pokazuje „wysłane do …”;
- złe hasło SMTP przy nowym zleceniu: karta pokazuje „Nie wysłano … Serwer odrzucił login lub hasło” i przycisk „Ponów”;
- po poprawie hasła „Ponów” i karta pokazuje „wysłane (ponowił: …)”.

Strona przy szerokości 390 px nie ma poziomego przewijania. Oba zlecenia złożono wywołaniami API, które wysyłają formularze. Samych kreatorów formularzy nie przeklikano.

## C. Testowe zlecenie (prośba właściciela, 2026-11-30)
Sekcja 1 → „Testowe zlecenie”: wariant (z biura / zgłoszenie od klienta / z szansy), adres (puste = adres powiadomień, a bez niego login admina, jeśli jest adresem e-mail; inny adres jednorazowo), „Pokaż podgląd” (ten sam HTML w `iframe sandbox=""`, nic nie wysyła, działa bez skrzynki) i „Wyślij testowe zlecenie”.
- Treść: `buildTestOrderMail` → `buildOrderNotifyMail` (ten sam builder i temat co prawdziwe powiadomienie) na fikcyjnym zleceniu z `sampleTestOrder` (Przykładowa Firma Sp. z o.o., NIP 1234563218, ZL-TEST-0001) zbudowanym w pamięci — nic nie trafia do bazy CRM. Temat z „[TEST]”, żółty akapit „TEST — dane fikcyjne”, link do listy zleceń (`/orders`).
- API (tylko admin): `POST /admin/mail/test-order/preview {variant}`, `POST /admin/mail/test-order/send {variant, to?}`; limit 1 wysyłka/5 s i 10/10 min na admina (429). `POST /admin/mail/test-notify` to skrót do tej samej funkcji (wariant „z biura”, adres powiadomień). Historia: wariant „Testowy”; pasek stanu: „testowe zlecenie”.
- Niezależne od włączników powiadomień i ręcznej wysyłki; wymaga skonfigurowanej skrzynki.

## Otwarte
- Karta zlecenia przy 390 px ma ucięte prawe kolumny w kartach „Zlecający” i „Obiekt”. To wcześniejszy problem układu, nie dotyczy nowego paska.
- Po restarcie w trakcie wysyłki wpis „w toku” zamienia się w „przerwane” (M2) — automatycznej kolejki ponowień nadal nie ma, ponawia człowiek („Ponów”).
- Nie ma `scripts/test-admin-mail.ts`. Trasy `admin-mail` (ustawienia, verify, test-notify) pokrywa N6 w `test-order-notify.ts`.
