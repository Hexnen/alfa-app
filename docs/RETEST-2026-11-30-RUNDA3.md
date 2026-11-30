# Retest adwersarski 2026-11-30, runda 3: poczta (M1–M11) i formularz publiczny (R1–R12) w v1.27.0

Testowałem niezależnie kod z commita **d653d21** (v1.27.0), a nie drzewo robocze. Kod uruchamiałem z `git worktree` w `scratchpad/wt-1270`, który po teście usunąłem. Kodu aplikacji ani `scripts/` nie zmieniałem. Nie zrobiłem żadnego commita.

## Środowisko i bezpieczeństwo

**Baza.** Pracowałem na kopii `data/alfa.db` zrobionej przez `backup()` ze źródła otwartego tylko do odczytu. Kopia leży w `scratchpad/retest-1270/db/alfa.db`. Przed startem backendu wyczyściłem w niej:
- wszystkie klucze `mail.*`;
- w `cma_mail_settings`: e-mail, hasło, `imap_host`, `smtp_host` i odbiorców; `import/patrol/send/auto_send` ustawiłem na 0;
- `push_subscriptions` (wynik: 0 wierszy).

Stan sprawdziłem zapytaniem przez `better-sqlite3`.

**Konta testowe** (dodane tylko w kopii):
- 2 — admin;
- 303 — drugi admin;
- 10 — `orders:edit`;
- 902 — `orders:view`;
- 901 — bez uprawnień.

**Procesy:**
- backend z worktree na 127.0.0.1:4181 (`ALFA_DB_PATH` = kopia, `VAPID_*` puste, `MF_OFFLINE=1`);
- Vite z worktree na 4183: `ALFA_API_PORT=4181` plus własna konfiguracja z osobnym `cacheDir`, nie commitowana i usunięta;
- atrapy SMTP na 127.0.0.1: 4185 `ok`, 4186 `hang-data`, 4187 `silent`;
- Chromium z Playwright.

**Poczta.** Żaden mail nie wyszedł poza 127.0.0.1. W ustawieniach był wyłącznie host `127.0.0.1`. Atrapy odebrały 41 plików `.eml`, a adresatami były tylko domeny testowe (`*.example`).

**Uwaga o efekcie ubocznym.** Pierwszy start Vite z worktree przeoptymalizował wspólny cache `frontend/node_modules/.vite` (`node_modules` to dowiązanie). Od razu wróciłem do stanu pod główne repo poleceniem `vite optimize` z katalogu `frontend/` głównego repo. Sprawdziłem, że wszystkie pliki `deps/chunk-*`, do których odwołuje się działający serwer :4000, istnieją. Kolejne uruchomienie miało już osobny cache.

Jeśli :4000 zgłosi kiedyś „Outdated Optimize Dep” albo 404 na `chunk-*.js`, wystarczy przeładować stronę albo zrobić `./alfa restart`.

**Na przyszłość:** przy worktree z dowiązanym `frontend/node_modules` zawsze ustawiać osobny `cacheDir`.

Skrypty, logi i zrzuty są w `scratchpad/retest-1270/{js,tests,shots}`.

## Podsumowanie

| | Krytyczne | Wysokie | Średnie | Niskie |
|---|---|---|---|---|
| Nowe błędy (S1…) | 0 | 0 | 1 | 6 |

**Naprawy:**
- M1–M11 potwierdzone: 11/11. Przy M8 zostaje zadeklarowana resztka, czyli przycisk „Wstecz” w obrębie SPA.
- R1–R12 potwierdzone: 12/12. Przy R2 jest luka w trybie „domyślnym” (S1), a przy R3 drobna resztka (S3).
- „Testowe zlecenie” działa zgodnie z opisem.

**Werdykt.** 1.27.0 można wdrożyć na produkcję i włączyć powiadomienia. Warunek: przed włączeniem ustawić „Adres aplikacji” w Administracja → Poczta (albo `APP_PUBLIC_URL`).

Link do formularza można podać klientom. Przedtem trzeba jednak jawnie wybrać spółkę-administratora danych w Administracja → Firma (S1). Bez tego klauzula RODO po dezaktywacji spółki ALFA po cichu przełączy się na inną osobę prawną. Reszta to kwestie niskie.

---

## Tabela retestu — poczta

| Pkt | Wynik | Jak sprawdzone |
|---|---|---|
| **M1** | **naprawione** | Wysłałem zlecenia czterema drogami jednocześnie z wrogimi `Origin`, `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `Forwarded`, `Referer`, `X-Forwarded-Server` i `X-Original-Host`: publiczną (także `/start` z tymi nagłówkami), `POST /orders`, `/leads/:id/win` i `/offers/:id/accept`. Do tego „Ponów” (`orders:edit`) i „Testowe zlecenie”. Prawdziwe żądania HTTP szły na :4181 przez `http.request`, żeby dało się podmienić `Host`. Bez `mail.app_url` wyszło 6 maili, wszystkie bez obcej domeny, bez `<img>` i bez linku do CRM, z dopiskiem „Otwórz zlecenie w aplikacji: ZL-…”. Z `app_url=https://crm.alfa.example` wyszło 5 maili; każdy link i logo prowadzą wyłącznie do `crm.alfa.example`. Ręczny podgląd i wysyłka maila zlecenia też ignorują nagłówki, gdy `app_url` jest ustawiony. Walidacja `mail.app_url`: odrzucone `javascript:`, `data:`, `ftp:`, `//host`, adres bez schematu, `user@`, `host@evil`, `\@`, ścieżka, zapytanie, fragment, CR/LF, spacja, cudzysłów, port 99999 i ponad 200 znaków. IDN zapisuje się jako punycode, końcowy `/` jest zdejmowany, wielkie litery zamieniane na małe. Przyjmowane są IP, `localhost` i `http://` (decyzja admina, uwaga niżej). Zapis: tylko admin. `orders:edit`, `view` i bez uprawnień dostają 403, anonim 401. „Użyj tego adresu” bierze `window.location.origin` przeglądarki admina (sprawdzone: `http://localhost:4183`), nie nagłówki. |
| M2 | naprawione | Atrapa `hang-data` i nowe zlecenie: karta pokazuje `pending` i `inFlight`, „Ponów” w trakcie daje 409. Po `kill -9` backendu w trakcie i ponownym starcie: `failed`, `interrupted: true`, komunikat „przerwana… nie wiadomo, czy mail wyszedł”, `retryBlocked: null`. Wpis w dzienniku jest jeden i ten sam (nadpisany). Dwa równoległe „Ponów” (admin i `orders:edit`) dają 200 i 409 oraz jeden mail. Kolejne „Ponów” daje 409 „już wysłano”. Leniwe domykanie nie oznacza trwającej wysyłki jako przerwanej: `isOrphan` wymaga braku wpisu w `inFlight`, a twardy limit wysyłki to 60 s, wobec progu 3 min. |
| M3 | naprawione | Po „Sprawdź połączenie” zmieniałem po jednym polu. Pasek unieważniają (`stale=true`): host, port, SSL, login (także wielkość liter), hasło i adres nadawcy. Nie unieważniają: nazwa nadawcy, Reply-To, adres powiadomień, `app_url`, adresaci wewnętrzni, włącznik ręcznej wysyłki, ponowny zapis tego samego hasła, pusty adres nadawcy równy loginowi, zmiana portu i powrót. Przywrócenie hosta domyślnego daje `stale=true`. |
| M4 | naprawione | „Ponów” zwraca 409: bez wcześniejszej próby, po udanej, przy wyłączonych powiadomieniach (failed), przy zakresie „tylko od klientów” dla zlecenia wewnętrznego i w trakcie wysyłki. `view`/`noperm` dostają 403, anonim 401. |
| M5 | naprawione | Atrapa `silent`: błąd po 16 s („serwer nie odpowiada”). `hang-data`: błąd po 30 s („przestał odpowiadać… 30 s ciszy — nie wiadomo, czy mail wyszedł”). Karta zlecenia przy 390 px: „Wysyłam…”, po 29 s sama przechodzi w „Nie wysłano” z „Ponów”, a po kliknięciu pokazuje „wysłane (ponowił: verify_tester)”. Odpowiedź API przychodzi w 6–10 ms. |
| M6 | naprawione | Zamknięty port: karta i `mail_log` podają ten sam komunikat („…serwer odrzucił połączenie (sprawdź port)”). |
| M7 | naprawione | Treść maila: zima 10:00 UTC → 11:00, lato → 12:00. Zmiana czasu 29.03 00:30/01:30 UTC → 01:30/03:30, 25.10 00:30/01:30 UTC → 02:30/02:30. Format ISO z `Z` → poprawnie. Front w strefie Warszawy: historia wysyłek 13:30 dla `mail_log` 12:30 UTC, karta i pasek tak samo. W bazie `mail_log` nie ma wpisów w formacie ISO, są tylko `RRRR-MM-DD GG:MM:SS`. |
| M8 | naprawione z zadeklarowaną resztką | Menu boczne, „CMA → Ustawienia”, logo i Enter na linku pytają o potwierdzenie; anulowanie zostawia szkic. Zamknięcie lub przeładowanie strony uruchamia `beforeunload`. **„Wstecz” w obrębie SPA (popstate) nie pyta i szkic przepada** — to zgodne z „Otwarte” u wykonawcy. Wylogowanie jest przyciskiem, nie linkiem, więc też nie pyta (to świadome wyjście). |
| M9 | naprawione | Na kopii bez `mail.*` pole Serwer jest puste, z podpowiedzią (zrzut `poczta-390.png` pokazuje stan po konfiguracji; pusty stan sprawdziłem w GET: `sources.smtpHost=default`). |
| M10 | naprawione | `test-on-copy` z `ALFA_DB_PATH` wskazującym kopię w scratchpadzie; źródło otwierane tylko do odczytu. |
| M11 | naprawione | `a@b.pl\0` oraz CR/LF + `Bcc:` dają 400 (także w polu adresata testowego zlecenia). |
| Testowe zlecenie | działa | (1) **Podgląd = wysyłka:** HTML podglądu i HTML odebrany przez atrapę są identyczne we wszystkich 3 wariantach (po normalizacji białych znaków i daty); temat też. (2) **Nic w bazie:** liczby wierszy `orders`, `objects`, `contractors`, `leads`, `offers`, `object_services`, `contacts` i `activity_log` bez zmian; `mail_log` +3 (wariant `test`); `app_settings` bez nowych kluczy (aktualizuje się `mail.last_check`). (3) Dowolny adres tylko dla admina; `orders`, `view` i `noperm` dostają 403, anonim 401, także na `preview` i `test-smtp`. Adresy z przecinkiem, CR/LF, nazwą wyświetlaną, tablicą albo `a@b` dają 400. Pusty adres trafia na adres powiadomień. (4) Limit: dwa żądania od razu dają 200 i 429 („Poczekaj kilka sekund”), a w oknie 10 min jest 429 „10 na 10 minut”, także dla `test-notify`. **Obejście:** drugi admin ma własny limit, a `/admin/mail/test-smtp` nie ma żadnego (S2). (5) Ramka podglądu ma `sandbox=""`, czyli bez skryptów i bez `allow-same-origin`. Pola są escapowane (`<script>` → `&lt;script&gt;`). (6) Render przy 390: patrz S5. Brak reguł ciemnego motywu; przy wymuszonym odwróceniu kolorów treść jest czytelna. (7) Testowe a prawdziwe powiadomienie dla tych samych danych różnią się tylko: banerem TEST, „[TEST]” w temacie, numerem, linkiem do `/orders` zamiast `/orders/:id` oraz brakiem wierszy „Kontrahent w CRM” i „Obiekt w CRM” (testowe zlecenie nie ma rekordów). To zgodne z opisem. |

## Tabela retestu — formularz publiczny

| Pkt | Wynik | Jak sprawdzone |
|---|---|---|
| **R1** | **naprawione** | Znacznik młodszy niż 8 s daje 425 `PUBLIC_INTAKE_TOO_EARLY`, `retryAfterSeconds: 8` i `Retry-After: 8`. Po odczekaniu ten sam znacznik daje 201. **Wyrocznia:** 425 zwraca się przed walidacją pól, RODO i regułą „link w nazwie” (w tych przypadkach dostałem 425, nie podpowiedź), a pułapka idzie przed znacznikiem (400 ogólne). Bot dowiaduje się tylko, ile sekund czekać, a reguła czasu i tak wynika z zachowania. Odczekać musi. **Limity:** 15× „za wcześnie” daje same 425, po nich poprawne zgłoszenie 201 (limit IP nietknięty). 5× pułapka i 5× podrobiony podpis dają 10× 400, a 11. poprawne zgłoszenie z tego IP dostaje **429** — twarde sygnały zjadają limit. Znacznik „przyszły” z podrobionym podpisem: 400. **Front (Chromium):** tryb ostrożności (`PUBLIC_FORM_CAUTION_PER_HOUR=1`): API po 8,5 s daje 425 z `retryAfterSeconds: 22`; w przeglądarce przy 390 px jest odliczanie „Wysyłamy zgłoszenie… jeszcze ok. N s — nie zamykaj strony”, potem jedno ponowienie i 201 po 22 s od kliknięcia. Dwa 425 pod rząd (podstawione w Playwright) dają 2 POST-y i ogólny komunikat „spróbuj ponownie za chwilę… dane zostają”; kolejne kliknięcie przechodzi (201). Utrata sieci: 1 próba, komunikat „Brak połączenia z serwerem — sprawdź internet”, szkic zostaje w `localStorage`. 502 z HTML-em od proxy: ogólny komunikat. Wygasły znacznik w przeglądarce: front odświeża znacznik, gdy jest starszy niż TTL − 1 h, i czeka 9 s od nowego. W trybie ostrożności łącznie daje to około 30 s, czyli tyle, ile trzeba, bez podwójnego czekania. Kosmetyka: 425 pojawia się w konsoli przeglądarki jako „Failed to load resource”. |
| R2 | **naprawione dla wybranej spółki; luka w trybie domyślnym (S1)** | Wybrana spółka (TRUST 7 → id 30): zmiana skrótu nic nie zmienia. Poprawka adresu daje nowy adres w klauzuli i nową wersję treści, a migawka się odświeża. To właściwe zachowanie: ta sama osoba prawna, aktualne dane; klienci w trakcie wypełniania dostają adnotację o zmianie wersji. Dezaktywacja: klauzula z migawki i ostrzeżenie w panelu („jest nieaktywna — … ostatnie zapisane dane”). Ponowna aktywacja: stan `ok`. Usunięcie NIP-u: NIP z migawki. Usunięcie spółki z umowami: 409 („zarchiwizuj”). Stary zapis skrótem (`GUARD 2`) przy pierwszym `/start` zamienia się na `11`. Nieistniejący skrót: klauzula z ostatniej migawki, status `snapshot`/`missing`. Skrót spółki złożony z cyfr: patrz hipoteza H3. **Bez wybranej spółki** (stan kopii dev, więc najpewniej i produkcji): S1. |
| R3 | naprawione z resztką (S3) | 65 adresów przez `publicLocationUrl`. Przechodzą prawdziwe adresy: `maps.app.goo.gl`, `goo.gl/maps`, `google.{com,pl,de,co.uk,com.ua}/maps/…`, `maps.google.*`, `/maps/search`, `/maps/dir`, port `:443`; `http://` i adres bez schematu zapisują się jako `https://`. Odrzucane: Apple Maps, OSM, Waze, `geo:` (klient dostaje komunikat „wklej link z Map Google… albo współrzędne”); podróbki `google.com.evil.pl`, `evilgoogle.com`, `/maps@evil`, `google.com@evil`, `/maps/../url` i `%2e%2e` (normalizacja URL), `//evil.pl`, homoglif cyrylicą, końcowa kropka w hoście, port 8080, `/url?q=`, `maps.google.com/url` i `/local_url`, `sites.`, `docs.`, `/search`, `g.co/kgs`, `javascript:`, `google.xyz`, `/MAPS` wielkimi literami. Współrzędne: kropka, przecinek dziesiętny, średnik; poza zakresem (91 / 181) odrzucone; zamienione kolejnością (21,0122, 52,2297) **przyjęte**, czyli pinezka w Somalii (walidator tego nie wie); `N52 E21` i stopnie-minuty odrzucone; „52,2297, 21,0122” odrzucone (patrz S3). Do zlecenia i maila trafia znormalizowany `https://…google…`, a link w mailu do biura jest escapowany. |
| R4 | nie retestowane (obszar drugiej ekipy, `PUT /orders/:id` w przebudowie) | — |
| R5 | naprawione (kod) | Adnotacja „identyczna treść / inna treść” liczona z `c:` wpisu znacznika (`sameContentAs`), przez indeks `(entity_type, entity_id)`. |
| R6 | naprawione | Bez telefonu i e-maila odmowa z limitu brzmi „…spróbuj ponownie za godzinę.”, bez „zadzwoń”. Wpis dla admina mówi wprost „klient NIE dostał kontaktu”. |
| R7 | naprawione | 61 błędów walidacji z jednego IP daje 60× 400 i 1× 429. Po tym poprawne zgłoszenie dostaje 429 „za kilka minut”, a `/start` działa. Powtórki duplikatu liczą się do limitu (1× 201 + 5× 200). `EXPLAIN QUERY PLAN` na kopii (bez `sqlite_stat1`): `findIntakeByTag` daje `SEARCH activity_log USING INDEX activity_log_created_at_idx (created_at>?)` (+ TEMP B-TREE ORDER BY w oknie, tanie); `sameContentAs` / `lastOrderNotify` dają `activity_log_entity_idx (entity_type=? AND entity_id=?)`; `findPossibleDuplicate` daje `SCAN orders` (znane, „Otwarte”); jednorazowy przegląd „w toku” idzie po `entity_type`. **Fałszywe blokady:** front sprawdza pola sam, więc człowiek prawie nie trafia na 400 z serwera; 60 / 10 min wymagałoby kilkunastu osób poprawiających formularz za jednym NAT-em naraz. |
| R8 | naprawione (kod) | `LINK_START_RE` liczy początki adresów, front i backend tak samo; próg przychodzi z `/start`. |
| R9 | nie retestowane (`orders.ts`, druga ekipa) | — |
| R10 | naprawione (kod + `test-public-order-form`) | Wpisy w tej samej transakcji (`afterCreate` / `db.transaction`). |
| R11 | naprawione (kod) | `trim(nip) <> ''` w `defaultControllerCompany`. |
| R12 | nie retestowane w UI | — |

Przejście pełne jako klient (Chromium, Vite :4183 → backend :4181):
- **firma 1440:** 4 kroki, numer `wew. 12` przeniesiony do uwag, współrzędne z przecinkiem dają pinezkę, potwierdzenie ZL-2026-90601, `scrollWidth` 1440, 0 błędów konsoli;
- **osoba 390:** ZL-2026-81609, `scrollWidth` 390;
- **w trybie ostrożności 390:** ZL-2026-95050.

W biurze dla każdego zgłoszenia przyszło dokładnie jedno powiadomienie „Zgłoszenie od klienta ZL-…”. Wszystkie linki prowadzą do `https://crm.alfa.example` z `mail.app_url`, kwoty mają postać „do ustalenia”, a `<script>` i `<b>` z pól są escapowane.

---

## Nowe błędy

### S1 (średnia): bez jawnie wybranej spółki-administratora klauzula RODO po cichu przechodzi na INNĄ osobę prawną
- **Kroki:**
  1. Stan kopii dev: `company.public_form_controller` nie jest ustawione.
  2. `/start` pokazuje „Administratorem … jest ALFA GROUP SPÓŁKA Z O.O., …, NIP 6931836206”.
  3. Spółki → ALFA → archiwizacja (`PUT /companies/1 {active:false}`), co jest zwykłą czynnością w kartotece.
  4. `/start` pokazuje teraz „…jest **ALFA GROUP S** SPÓŁKA Z O.O., …, NIP **5242758200**”. Nagłówek formularza też się zmienia.
  5. Panel Firma: `status: "default"`, `warning: null`, więc admin niczego nie widzi.
- **Skutek:** dokładnie ten skutek, który R2 miało usunąć (cicha zmiana administratora danych), tylko inną drogą. Zgody zapisują się z nową wersją, a klient nie wie, że administrator jest inny. Na produkcji ustawienie najpewniej jest puste, bo w kopii dev nie ma klucza.
- **Miejsce:** `src/lib/public-form-rodo.ts:217` (`if (!ref)`: dobór „na żywo” bez migawki) i `:146` (`defaultControllerCompany` — pierwsza aktywna z NIP-em).
- **Naprawa:**
  - przy pierwszym odczycie w trybie domyślnym zapisać wybraną spółkę jako jawny wybór (`company.public_form_controller = id` + migawka), tak samo jak przy zamianie skrótu na id; od tej chwili obowiązuje logika R2;
  - albo przynajmniej pokazywać w panelu Firma stałe ostrzeżenie „Administrator danych nie jest wybrany — klauzula bierze pierwszą aktywną spółkę (X)”.
- **Doraźnie przed podaniem linku klientom:** w Administracja → Firma wybrać spółkę z listy i zapisać.

### S2 (niska): limit wysyłek testowych obchodzi `/admin/mail/test-smtp` (dowolny adresat, bez limitu)
- **Kroki:** admin z wyczerpanym limitem testowego zlecenia (429) wywołuje 6× `POST /admin/mail/test-smtp {to: "dowolnyN@evil.example"}` bez przerwy. Wynik: 6× 200, 6 maili. Limit testowego zlecenia jest per admin (drugi admin ma własne 10/10 min) i trzymany w pamięci procesu (restart go zeruje).
- **Skutek:** tylko admin, a treść testu SMTP jest stała. Limit wokół „Testowego zlecenia” chroni więc reputację skrzynki tylko częściowo.
- **Miejsce:** `src/routes/admin-mail.ts:332` (`/test-smtp` bez `testOrderRateLimit`) i `:425`.
- **Naprawa:** objąć `/test-smtp` tym samym limitem `testOrderRateLimit(user.id)`. Opcjonalnie limit globalny, nie tylko per użytkownik.

### S3 (niska): „tylko Mapy Google” przepuszcza Moje Mapy (`/maps/d/…`) i odrzuca „52,2297, 21,0122”
- `https://www.google.com/maps/d/viewer?mid=…` i `/maps/d/u/0/edit?…` przechodzą. To mapy tworzone przez dowolnego użytkownika Google, z dowolnym opisem i linkami, więc phishing hostowany na google.com da się wkleić jako „Lokalizacja”. Ryzyko jest małe, bo to wciąż domena Google, a link widzi tylko biuro.
- Popularny polski zapis „52,2297, 21,0122” (przecinek dziesiętny i przecinek jako separator) jest odrzucany. Współrzędne zamienione kolejnością (lng, lat) są przyjmowane.
- **Miejsce:** `src/lib/maps-url.ts:423` (`mapsPath` = dowolna ścieżka pod `/maps`) i `coordsFromText`.
- **Naprawa:**
  - wykluczyć `^/maps/d(/|$)`;
  - w `coordsFromText` dopuścić wzorzec `\d+,\d+\s*,\s*\d+,\d+`;
  - opcjonalnie ostrzegać, gdy punkt leży poza Polską (front), bo to pewna zamiana kolejności.

### S4 (niska / informacyjna): `calendar-shares` i ICS składają URL z nagłówków bez walidacji
- `POST /calendar/events/:id/shares` z `Host: evil-host.example` i `X-Forwarded-Proto: javascript` przy pustym `mail.app_url` zwraca `url: "javascript://evil-host.example/u/<token>"`.
- `POST /calendar/feed-token` z `Host: evil-host.example` zwraca `http://evil-host.example/api/calendar/feed.ics?token=…`.
- **Skutek:** nic się nie utrwala. W bazie jest tylko `token_hash`, a URL wraca do zalogowanego, który sam podmienił nagłówek; front i tak składa link z `window.location`. Przeglądarka nie podstawi `Host` w cudzym żądaniu, a sesja `SameSite=Lax` i brak CORS-u dla obcych originów (sprawdzone preflightem) zamykają drogę CSRF.
- **Miejsce:** `src/routes/calendar-shares.ts:127` (`proto`, `host` bez walidacji formatu), `src/routes/calendar.ts` (`feedUrl`).
- **Naprawa:** użyć `resolveBaseUrl` (walidacja hosta, proto tylko http/https), żeby wszystkie miejsca miały jedną regułę.

### S5 (niska): powiadomienie ma stałą szerokość 640 px — przy 390 px przewija się w poziomie
- Wyrenderowany HTML powiadomienia (`tests/notify-pf1440.html`) przy szerokości 390 daje `scrollWidth` 664. Gmail, iOS Mail i Outlook mobile zwykle skalują taki mail; webmaile i klienci bez autoskalowania pokażą poziome przewijanie. Ciemnego motywu nie ma (brak `color-scheme` i `@media (prefers-color-scheme)`); przy odwracaniu kolorów przez klienta treść jest czytelna. Szablon jest wspólny z mailami zleceń, więc to nie regresja 1.27.0, tylko widoczne teraz przy częstszych mailach.
- **Miejsce:** `src/lib/order-mail.ts:471` (`width="640"` + `width:640px`).
- **Naprawa:** `width:100%;max-width:640px` w stylu przy zachowaniu atrybutu `width` dla Worda/Outlooka (wzorzec „fluid hybrid”); dwukolumnowe wiersze kart dopuścić do zawijania.

### S6 (niska): `wew.` przy „Kontakt na miejscu = ja” dopisuje do uwag dwie linie z tym samym numerem
- Przy zaznaczonym „to ja” front kopiuje telefon zgłaszającego z `wew. 12` do telefonu kontaktu. Backend dopisuje wtedy do uwag „Telefon zgłaszającego: numer wewnętrzny 12” oraz „Telefon osoby na miejscu: numer wewnętrzny 12”. To kosmetyka w treści zlecenia i maila.
- **Miejsce:** `src/routes/public.ts:616`.
- **Naprawa:** pominąć drugi wpis, gdy oba numery (bez `wew.`) są równe.

### S7 (niska): `mail.app_url` przyjmuje `http://`, IP i `localhost`
- Zapis `http://10.0.0.5`, `https://127.0.0.1:4000`, `https://[::1]` i `http://localhost` daje 200. Zapisać to może tylko admin, ale „Użyj tego adresu” kliknięte z dev, Tailscale albo z adresu IP utrwala adres, pod którym biuro nie otworzy linku (z `http://` także bez szyfrowania).
- **Miejsce:** `src/lib/mail-config.ts:348-363` (`normalizeAppUrl`).
- **Naprawa:** ostrzeżenie w UI, gdy adres nie jest `https://` z nazwą domeny (bez blokady, bo dev tego potrzebuje).

---

## Hipotezy (niepotwierdzone)

- **H1.** Bez ustawionego `mail.app_url` ręczne maile (zlecenia i Grupy interwencyjne) biorą adres z `Origin`/`X-Forwarded-Host`. Z obcej strony jest to nierealne: `SameSite=Lax`, preflight bez `Access-Control-Allow-Origin` dla obcego originu. Wyjątek to strona w tej samej domenie rejestrowej (np. przejęta subdomena `*.alfagroup.com.pl`), bo przeglądarka uzna ją za same-site i wyśle ciasteczko. Wtedy `Origin` byłby subdomeną atakującego, a mail z linkiem wysłałby zalogowany pracownik, choć sam widzi podgląd. Ustawienie `mail.app_url` zamyka i tę drogę, bo nagłówki są wtedy ignorowane (sprawdzone).
- **H2.** Pole-pułapka może zostać wypełnione przez autouzupełnianie przeglądarki lub menedżer haseł (`autocomplete=off` bywa ignorowane). Klient dostaje wtedy ogólną odmowę, a front ponawia z nowym znacznikiem (znów wypełnione). Każda próba zjada limit IP 10/h jako twardy sygnał bota. Nie odtworzyłem tego w Chromium bez profilu.
- **H3.** Stary zapis administratora skrótem złożonym z samych cyfr (np. spółka o skrócie „2000”) zostanie odczytany jako id. W kartotece nie ma dziś takiego skrótu.
- **H4.** `/public/order-intake/start` (anonimowy GET) zapisuje do `app_settings`: zamiana skrótu na id, odświeżenie migawki, sekret HMAC przy pierwszym użyciu. To nie problem dziś, ale GET z efektem ubocznym w trasie publicznej.
- **H5.** Wiersz w kartotece Spółek „przerobiony” na inną osobę prawną (zmiana pełnej nazwy, NIP-u i KRS pod tym samym id) zmienia klauzulę bez ostrzeżenia, a migawka się nadpisuje. Odtworzone, ale to raczej nadużycie kartoteki niż ścieżka użytkownika.

## Czyste (sprawdzone, bez uwag)

- M1: żaden automatyczny mail (4 drogi tworzenia, ponowienie, testowe zlecenie, `test-notify`) nie bierze adresu z nagłówków — ani z `Origin`, `Host`, `X-Forwarded-*`, `Forwarded`, `Referer`. `Origin` z cudzysłowem lub `>` w ręcznym podglądzie jest odrzucany albo escapowany.
- Testowe zlecenie: podgląd jest bajt w bajt tym, co wychodzi; zero zapisów do kartotek; uprawnienia wyłącznie admina.
- M2/M4/M5/M6: ślad przed wysyłką, przerwanie po restarcie, warunki „Ponów”, wyścig dwóch „Ponów” (jeden mail), limity SMTP, spójne komunikaty.
- `/admin/poczta` przy 390 bez poziomego przewijania; jedyny błąd konsoli to `ERR_NAME_NOT_RESOLVED` logo z fikcyjnej domeny w ramce podglądu (artefakt środowiska). Historia wysyłek pokazuje czas lokalny.
- Formularz publiczny: pełne przejście firma 1440 / osoba 390, jedno powiadomienie na zgłoszenie, escapowanie, R1 w trybie ostrożności po stronie przeglądarki.
- Zapisy tylko do kopii; baza dev nietknięta (kopia przez `backup()` ze źródła tylko do odczytu, regresja z `ALFA_DB_PATH` wskazującym kopię w scratchpadzie).

## Regresja skryptami (worktree d653d21, każdy osobno: `MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts scripts/<t>.ts`, `ALFA_DB_PATH` = kopia w scratchpadzie, `TMPDIR=/tmp/claude-1000/r3t`)

| Skrypt | Wynik |
|---|---|
| test-order-notify | rc=0, 0 FAIL |
| test-mail-config | rc=0, 0 FAIL |
| test-order-mail | rc=0, 0 FAIL |
| test-public-order-form | rc=0, 0 FAIL |
| test-amount-rule | rc=0, 0 FAIL (211 OK) |
| test-order-intake-expansion | rc=0, 0 FAIL |
| test-lead-order | rc=0, 0 FAIL |
| test-offers | rc=0, 0 FAIL |
| test-intervention-groups | rc=0, 0 FAIL |
| test-perms-audit | rc=0, 0 FAIL |
| test-maintenance | **rc=1, 10 FAIL na kopii bazy dev; rc=0, 105 OK na kopii bez migracji 0128** |

**test-maintenance: przyczyna środowiskowa, nie regresja.** Baza dev ma już migrację `0128_orders_setup_amount` z niezacommitowanej pracy drugiej ekipy (`src/db/migrations/0128_*.sql` jako `??`, zmieniony `_journal.json`). Kod d653d21 zna ich 128, więc trasa przywracania kopii słusznie odmawia: „Baza zawiera 1 migracji nieznanych tej wersji”. Na kopii z usuniętym wpisem tej migracji z `__drizzle_migrations` (sama kolumna zostaje) skrypt przechodzi: 105 OK, 0 FAIL.

**Wniosek dla wdrożenia:** produkcja nie ma 0128, więc to jej nie dotyczy. Dev po wdrożeniu paczki drugiej ekipy też będzie spójny. Logi: `scratchpad/retest-1270/tests/reg-*.log`.

---

## Naprawy (2026-11-30, po retestcie — bez commita)

Każda zmiana backendu ma test; nowe asercje sprawdzone także na kopii drzewa z wyłączoną poprawką (`scratchpad/pakiety/neg`, bez `git stash`) — tam padają: `test-public-order-form` 16 (3S1a–c, e–j, 3S3a, 3S3c, 3S6a), `test-order-notify` 4 (B4b, B4c, B4d, B10), `test-event-shares` 3 (S4).

| Pkt | Stan | Co zrobione | Test |
|---|---|---|---|
| **S1** | naprawione | `src/lib/public-form-rodo.ts`: brak jawnego wyboru = brak zgadywania. Przy pierwszym prawdziwym odczycie bez ustawienia: **dokładnie jedna** aktywna spółka z NIP-em → zapis jawny (`company.public_form_controller` = id + migawka, wpis `controller_adopted` w dzienniku formularza), dalej logika R2. **Kilka** → status `unselected`, **żadna** → `none`; w obu `formAvailable: false`. `src/routes/public.ts`: `/start` i `POST /order-intake` → **503 `PUBLIC_FORM_UNAVAILABLE`** z komunikatem „Formularz jest chwilowo niedostępny — skontaktuj się z nami: telefon …, e-mail ….” (bez przyczyny), nic się nie zapisuje; ostrzeżenie do dziennika formularza (dławione). Nowa trasa `GET /public/order-intake/status` → `{available}`. Front: formularz publiczny pokazuje sam komunikat zamiast pól; Administracja → Firma — czerwony/bursztynowy pasek „Formularz na stronie NIE przyjmuje zgłoszeń: administrator danych nie jest wybrany, a aktywnych spółek z NIP-em jest N („…”). Wybierz …” (opcja listy „— nie wybrano —”, opis pola zaktualizowany); Zlecenia → Formularz → „Formularz dla klienta — skopiuj link” NIE kopiuje linku i mówi „Najpierw wybierz administratora danych w Administracja → Firma …”. `/admin/poczta` bez zmian. | `test-public-order-form` 3S1a–k; wspólny helper `scripts/lib/public-form-controller.ts` (`ensurePublicFormController`) w testach wołających formularz publiczny |
| S2 | naprawione | `src/routes/admin-mail.ts`: `/test-smtp` objęty `testOrderRateLimit` (wspólny z testowym zleceniem/powiadomieniem: 1 / 5 s, 10 / 10 min na admina) + nowy limit globalny 20 / 10 min dla wszystkich adminów razem. | `test-order-notify` B4b, B4c |
| S3 | naprawione | `src/lib/maps-url.ts`: `/maps/d/…` (Moje Mapy) odrzucane; `coordsFromText` przyjmuje „52,2297, 21,0122” i „52,2297,21,0122” (oba z częścią dziesiętną — inaczej niejednoznaczne, np. „52,21,0122” → odmowa). Front (`frontend/src/lib/maps-url.ts` `commaDecimalCoords`) to samo; formularz publiczny pokazuje podpowiedź, gdy punkt leży poza Polską („sprawdź kolejność współrzędnych”) — bez blokady. | `test-public-order-form` 3S3a–d |
| S4 | naprawione | `calendar-shares.ts` (`publicOrigin`) i `calendar.ts` (`feedUrl`) składają adres przez `resolveBaseUrl` (adres aplikacji → `Origin` → nagłówki proxy z walidacją hosta, schemat tylko http/https). | `test-event-shares` S4 ×3 |
| S5 | naprawione | `src/lib/order-mail.ts`: tabela `width="640"` (Word/Outlook) + styl `width:100%;max-width:640px` („fluid hybrid”), komórka wartości z `word-break`/`overflow-wrap`. | `test-order-notify` B4d |
| S6 | naprawione | `src/routes/public.ts`: ten sam numer z tym samym wewnętrznym u zgłaszającego i osoby na miejscu → jedna linia w uwagach; różne numery → dwie. | `test-public-order-form` 3S6a–b |
| S7 | naprawione (UI) | `AdminMail.tsx`: bursztynowa podpowiedź przy „Adres aplikacji”, gdy adres to IP/`localhost`/host bez kropki albo `http://` — bez blokady zapisu. | front (eslint/tsc) |
| H1 | bez zmian | Zamyka ją ustawienie `mail.app_url` (opisane w werdykcie); bez niego ręczne maile biorą `Origin` — to świadoma reguła M1. | — |
| H2 | bez zmian | Nieodtworzone; pułapka ma `autocomplete=off` i jest ukryta. Do obserwacji w dzienniku odmów. | — |
| H3 | naprawione | `findControllerCompany` / `resolveControllerSetting`: same cyfry bez spółki o takim id → szukamy po skrócie i zamieniamy na id. (Gdy istnieje i id, i skrót o tej samej wartości — wygrywa id; nowe zapisy zawsze są id-ami.) | 3S1i |
| H4 | bez zmian (świadomie) | `GET /start` nadal zapisuje (zamiana skrótu na id, migawka, sekret HMAC, a od S1 także jawny zapis jedynej spółki) — zapis musi nastąpić przy pierwszym odczycie, inaczej klauzula pokazana klientowi i zapisana zgoda mogłyby się rozjechać. Zapisy są idempotentne. | — |
| H5 | częściowo | Zmiana NIP-u spółki-administratora pod tym samym id → wpis `controller_nip_changed` w dzienniku formularza (widoczny w panelu Firma, „ostatnie ostrzeżenia”) ze starym i nowym NIP-em/nazwą. Klauzula bierze nowe dane (to może być poprawka literówki). | 3S1j |

**Krok po wdrożeniu (WAŻNE):** produkcja (jak kopia dev: 28 aktywnych spółek z NIP-em, brak `company.public_form_controller`) po wdrożeniu **zablokuje formularz publiczny (503) do czasu wyboru administratora** w Administracja → Firma → „Formularz zgłoszeń na stronie”. Admin widzi pasek ostrzeżenia na górze panelu Firma, biuro przy kopiowaniu linku dostaje komunikat, a klient — kontakt do biura. Wybór = jeden zapis w panelu. Jeśli formularz ma działać bez przerwy, wybrać administratora zaraz po wdrożeniu (albo przed nim — ustawienie istnieje od v1.27.0).

**Przeklikane** (Chromium, kopia bazy, backend :4201, front :4000): dwie aktywne spółki bez wyboru → formularz 390 „Formularz chwilowo niedostępny…”, panel Firma 1440 z ostrzeżeniem, Zlecenia → „skopiuj link” z komunikatem i bez kopiowania; jedna aktywna spółka → formularz działa, w ustawieniach zapisane id 1 + migawka. Zrzuty: `scratchpad/pakiety/s1-*.png`.
