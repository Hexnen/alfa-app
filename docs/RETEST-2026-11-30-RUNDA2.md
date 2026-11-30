# Retest adwersarski 2026-11-30, runda 2 — formularz publiczny (P1–P12) i reguła kwot (K1–K7)

Tester niezależny, bez zmian w kodzie aplikacji i `scripts/`. HEAD `df73c29`, testowane drzewo robocze (paczki opisane
w `docs/RETEST-2026-11-30.md`, sekcje „Naprawy — …”). Obszaru poczty (druga ekipa) nie oceniam — w trakcie testu backend
raz nie wstał przez ich plik w połowie edycji (`admin-mail.ts` → `resolveBaseUrl`), po kilku minutach ruszył.

Środowisko: kopia bazy `scratchpad/retest-p2/db/alfa.db` (z `scratchpad/publiczny-fix/`), w kopii `mail.send_enabled=0`,
`mail.order_notify_enabled=0`, brak `mail.smtp_*`, `cma_mail_settings` wyczyszczone (host/hasło/odbiorcy puste, import,
wysyłka i podjazdy wyłączone), backend z pustymi `VAPID_*`, `push_subscriptions` = 0 (sprawdzone zapytaniem przed startem).
Backend 4161 (restartowany 3× — test P9 i tryb ostrożności z env), pośrednik 4162 (front :4000, `/api` → 4161),
Chromium z Playwright. Sesje w kopii: `r2admin…` (user 2, admin), `r2orders…` (user 10, `orders:edit`),
`r2ordview…` (nowy user 901, `orders:view`), `r2noperm…` (nowy user 900, bez uprawnień).
Skrypty: `scratchpad/retest-p2/js/` (t1–t8 API, b1–b4 przeglądarka, `amt.ts` tabela parserów), zrzuty `retest-p2/shots/`,
logi testów `retest-p2/tests/`.

## Podsumowanie

| | Krytyczne | Wysokie | Średnie | Niskie |
|---|---|---|---|---|
| Nowe błędy (R1…) | 0 | 0 | 3 | 9 |

Naprawy: **P1–P9, P12 i K1–K7 potwierdzone** (P1 i P5 z resztkami opisanymi jako R-y), P10 bez zmian (akceptowalne),
P11 częściowo (jak deklarowano). Regresja skryptami: patrz tabela niżej.

**Werdykt: można commitować** — żaden nowy błąd nie blokuje biura ani klienta w normalnym ruchu. Do poprawki w następnej
kolejności (najlepiej przed wdrożeniem formularza publicznie): **R1** (tryb ostrożności odrzuca szybkich klientów i cichą
ponowną próbę frontu), **R2** (zmiana skrótu spółki po cichu zmienia administratora danych w klauzuli), **R3** („tylko
Mapy Google” przepuszcza dowolną podstronę google.com — Google Sites, przekierowanie `/url?q=`).

---

## Tabela retestu

| Pkt | Wynik | Jak sprawdzone |
|---|---|---|
| P1 osoba prywatna w biurze | **naprawione** (resztki: R4, R9) | Przeglądarka: karta ZL-2026-65464 → „Edytuj” → dialog z „Osoba prywatna (bez NIP-u)” zaznaczonym → 450 zł → PUT 200 z `payerNip:""`; pasek karty „kwoty uzupełnione przez biuro”. „Firma — uzupełnij NIP” + zły NIP → komunikat przy polu, brak PUT. API: osoba → kwoty 200; zły NIP 400; NIP spoza kartoteki 200 + ostrzeżenie; z powrotem osoba 200; NIP istniejącego kontrahenta → podpięty, **dane kontrahenta nietknięte** (nazwa/adres/e-mail/telefon), mail do faktur ze zgłoszenia zostaje tylko na zleceniu; podpięte → osoba bez odpięcia 400 `PAYER_NIP_REQUIRED`. Statusy `in_progress`/`completed` 200, edycja po zakończeniu 200, podgląd maila/dziennik/notify 200, lista (wyszukiwanie, sortowania, status, 500/strona) i 4 trasy Analityki 200 — brak 500 w logu. „Nowe zlecenie”: bez NIP-u nadal „Podaj prawidłowy NIP”, żadnego POST (wybór osoba/firma pokazuje się tylko w edycji zlecenia bez kontrahenta). |
| P2 linki w uwagach | **naprawione** (resztka: R8) | Kod: jeden wzorzec na adres, próg 5, błąd pola przed antyspamem; front lustrzany. |
| P3 limity | **naprawione** (resztka: R1, R6, R7) | 10/h per IP → 11. = 429 z telefonem (`contact`); „fałszywy, Z” w XFF → 429 (ostatni człon); znaczniki 30/10 min → 31. = 429; 300 błędów walidacji jednym znacznikiem z jednego IP → same 400 (śr. 2,2 ms), limit IP nietknięty, potem poprawne zgłoszenie 201; ostrzeżenia w Administracja → Firma (dławione, 1 wpis na rodzaj). Tryb ostrożności (env próg 2): włącza się, admin widzi wpis. |
| P4 deduplikacja | **naprawione** (resztka: R5, R10) | Ten sam znacznik + ta sama treść → 200 z numerem tego zgłoszenia; ten sam znacznik + inna treść → 400; nowy znacznik + identyczna treść → 200 ten sam numer; podwójna spacja/spacja na końcu → ten sam numer (normalizacja); WIELKIE litery nazwy / 1 znak w uwagach → nowe zlecenie + „Możliwy duplikat ZL-…” wskazujący właściwe (pierwsze) zgłoszenie, tylko na karcie w biurze (odpowiedź publiczna bez cudzego numeru); po 16 min (przesunięty wpis w kopii) identyczna treść → nowe zlecenie. **Wyścig**: 3 równoległe z tym samym znacznikiem → 1 zlecenie (201 + 2×200 ten sam numer); 3 równoległe z różnymi znacznikami i tą samą treścią → 1 zlecenie. |
| P5 RODO/administrator | **naprawione na zapisie** (resztka: R2, R11) | Lista spółek w panelu (bez NIP-u oznaczone), zapis „trust 7”/„NIE MA”/`<script>` → 400, „GUARD 1” bez NIP-u → 400, „TRUST 7” → klauzula z pełną nazwą/adresem/NIP/KRS tej spółki. Walidacja telefonu/e-maili (P12) działa. |
| P6 pełny ekran | **naprawione** (hipoteza H3) | Bez sesji → ekran logowania, zero danych (tylko `maintenance/status`, `auth/me`); bez uprawnień i `orders:view` → „Brak uprawnień do tworzenia zleceń.”; `orders:edit` 390 px → ankieta wewnętrzna, `scrollWidth` 390; „Formularz dla klienta — skopiuj link” → `…/formularz/zlecenie` (origin aplikacji); przycisk otwiera `/orders/formularz/pelny-ekran` w nowej karcie. Ramka „Jesteś zalogowany w CRM — to formularz dla klientów…” tylko dla zalogowanego; anonim jej nie widzi, w HTML brak adresu formularza wewnętrznego. |
| P7 plakietka | **naprawione** | Lista: „Od klienta” po wpisaniu kwot, „Od klienta — do uzupełnienia” przy pustych. |
| P8 baner NIP po przełączeniu | **naprawione (kod)** | `set("customerType")` czyści problem/błąd; nie przeklikane ponownie. |
| P9 znacznik po restarcie | **naprawione** | Restart backendu: ten sam znacznik + ta sama treść → 200 z numerem; + inna treść → 400; nieużyty znacznik sprzed restartu → 201. |
| P10 | bez zmian (akceptowalne) | — |
| P11 VAT UE / „wew.” | częściowo (jak deklarowano) | „wew.” w formularzu przechodzi (do uwag); zob. R12 (panel admina odrzuca „wew.”). |
| P12 walidacja kontaktów | **naprawione** | „abc”, „nie-email”, „a@b” → 400 z opisem. |
| K1 „-1.500” | **naprawione** | Tabela `amt.ts` + `test-amount-rule`. |
| K2 backend „1.500 zł” | **naprawione** | `ambiguousAmountError` backendu → komunikat dla „1.500 zł”. |
| K3 wklejka Kadr | **naprawione** | Przeglądarka (Kadry → Wynagrodzenia → Wklej z arkusza): „1.500,00” → 1500,00 zł; „(1 200,50)” → −1200,50 zł; „1,200.50” → „kwota nieliczbowa”; „1.500” → podpowiedź R6; „1 500 PLN” → 1500,00 zł. Zob. H4 („1,500” → 1,50). |
| K4 `/payroll/bulk` | **naprawione** | `test-hr-departments`. |
| K5 „1.500,00” | **naprawione** | Front i backend → 1500. |
| K6 podpowiedź bez zaokrąglania | **naprawione** | „1.125” → „…albo 1,125”. |
| K7 kosmetyka | naprawione wg kodu (`labeledFieldError`), nie przeklikane ponownie | — |

### Kwoty — tabela wpisów ludzi (front `numberFromText`/R6 vs backend `decimalFromText`/R6, `js/amt.ts`)

Wszystkie zgodne po obu stronach. Przechodzą jak przedtem: „1500”, „1500,00”, „1 500”, „1 500,00” (też NBSP/wąska spacja),
„1500.00”, „1500 zł”, „1500zł”, „0,5”, „-0” (→ 0), „1.500,00” (nowe: 1500). Błąd pola (nigdy cicha liczba): „.5”, „5.”,
„5,”, „1 500 PLN”, „PLN 1500”, „1,200.50”, „1.500,-”, „12,5%”. Puste → `null`. Tabela w `scripts/test-amount-rule.ts`
jest sensowna — nie uznaje za błąd niczego, co wcześniej działało (jedyna zmiana kierunku: „1.500,00” z błędu na 1500).
**`fieldToNum` w polach ilościowych** — przejrzane wszystkie użycia (godziny `KadryForms`/`HoursTab`, `maxHours*`,
`hoursForAccounting`, ilości wycen `QuoteForm`, `ObjectServicesEditor` (kamery), oferty `offersShared`, `Oferty.tsx`):
reguła R6 tylko tam, gdzie jawnie kwota (`KADRY_AMOUNT_KEYS`, komórki wypłat, `HoursTab` tylko potrącenia/dodatki,
`hoursForAccounting` wyłączone, `PRICE_RULES` vs `QTY_RULES`). „7.500” godzin → 7,5, „1.250” mnożnik → 1,25,
„0.125” → 0,125 — bez zmian zachowania. Jedyna zmiana w ilościach: „1.500,00” dawniej błąd, teraz 1500 (jednoznaczne).
Prefill wszystkich formularzy kwot (`LeadDialog`, `Contracts`, `SalespersonForm`, GI `numField`, `KadryForms`, arkusz wygranej)
idzie przez `numberToField`/`numToField` — wartość z bazy 1.125 wraca jako „1,125”, więc zapis bez edycji nie trafia na R6.
Wyceny w bazie dev: 34 pozycje, wszystkie przejdą nowe reguły.

---

## Nowe błędy

### R1 (średnia) — tryb „podwyższonej ostrożności” odrzuca klientów, którzy wysyłają w < 30 s, i zawsze psuje cichą ponowną próbę frontu

Kroki: backend z `PUBLIC_FORM_CAUTION_PER_HOUR=2` (symulacja progu 200/h), 2 przyjęte zgłoszenia → tryb aktywny. Klient
ze znacznikiem 12 s → 400 `PUBLIC_INTAKE_REJECTED`; symulacja frontu (nowy znacznik + 9 s, `MIN_WAIT_MS`) → znowu 400;
znacznik 31 s → 201. Log: `odmowa: token_too_fast` ×2.
Skutek: front czeka zawsze 9 s (nie wie o 30 s), więc w trybie ostrożności: (a) cicha ponowna próba po odmowie **zawsze**
pada; (b) klient wracający po > 23 h (front pobiera nowy znacznik przy wysyłce) **zawsze** dostaje ogólną odmowę;
(c) szybki klient (szkic z `localStorage`, 4× „Dalej”) — też. Każda taka odmowa liczy się do limitu IP (`reject()` →
`intakePerIp.check`), czyli 2 z 10 na próbę — po 5 próbach biuro klienta ma blokadę na godzinę. Komunikat ogólny, bez
wskazówki „spróbuj za chwilę” w sensie sekund. W teście ubocznie: przez ten tryb seria 10 moich zapytań (każde z odmową)
skończyła się 429 dla całego adresu.
Miejsce: `src/routes/public.ts:499-501` (próg z `cautionActive()`), `:491-494` (`reject` zjada limit IP),
`frontend/src/pages/PublicOrderForm.tsx:40` (`MIN_WAIT_MS = 9_000`), `:415-421` (`freshToken`).
Naprawa: `GET /order-intake/start` zwraca bieżący `minFillMs` (także przy ostrożności), front czeka do niego przed wysyłką
i przy cichej ponownej próbie; `too_fast` nie liczy się do limitu IP (to nie dowód bota) — albo serwer zamiast odmowy
odpowiada 425/kodem „poczekaj N s”, a front sam ponawia.

### R2 (średnia) — zmiana skrótu spółki (Spółki) po cichu zmienia administratora danych w klauzuli publicznej

Kroki: Administracja → Firma → administrator „TRUST 7” (zapis 200; klauzula: „…TRUST 7 SPÓŁKA KOMANDYTOWA, UL. STEFANA
OKRZEI 1A…, NIP 5242898266”). Spółki → zmiana skrótu „TRUST 7” → „TRUST 7X” (PUT 200, bez ostrzeżenia).
Wynik: klauzula na stronie publicznej natychmiast mówi „Administratorem … jest ALFA GROUP SPÓŁKA Z O.O., Koniczynowa 2a…”
— inna osoba prawna; klient tego nie wie, a zgody zapisują się z nową wersją. Ostrzeżenie tylko w panelu Firma
(`matched:false`) i w logu serwera (`console.warn` przy KAŻDYM `/start`, zgłoszeniu i 429 — zalew logu). Zapis innych
ustawień Firma przechodzi dalej bez przypomnienia. To dokładnie skutek z P5, tylko inną drogą (opisaną w kodzie jako
„zostaje przypadek…”).
Też: spółka wskazana przy zapisie może potem stracić NIP/adres — klauzula pokazuje wtedy „jest TRUST 7,  (dalej…)”
bez ostrzeżenia (`controllerMatched` patrzy tylko na nazwę). (Odtworzone przypadkiem: mój PUT /companies z niepełnym body
wyczyścił spółce dane; w kopii przywrócone.)
Miejsce: `src/lib/public-form-rodo.ts:70-85` (dopasowanie po `companies.name`, fallback do pierwszej spółki),
`src/routes/companies.ts:243` (PUT bez sprawdzenia użycia jako administratora).
Naprawa: trzymać `companies.id`, nie skrót; PUT/DELETE spółki wskazanej jako administrator — ostrzeżenie/blokada
(jak `usageOf` przy kasowaniu); w runtime przy braku dopasowania albo braku NIP-u nie podstawiać innej spółki, tylko
klauzulę bez danych rejestrowych + alarm w panelu; `console.warn` raz na proces/zmianę.

### R3 (średnia) — „link do lokalizacji tylko z Map Google” przyjmuje dowolną podstronę Google

Prawdziwe linki przechodzą: `maps.app.goo.gl/…`, `goo.gl/maps/…`, `www.google.com/maps/place/…@lat,lng`,
`www.google.pl/maps/@…?entry=ttu`, `maps.google.com/?q=…`, `/maps/search/?api=1…`, `/maps/dir/…`, `g.co/kgs/…`,
`http://maps.google.pl/maps?q=…`. Podróbki odrzucone: `google.com.evil.pl`, `evil.pl/google.com/maps`,
`maps.google.com@evil.pl`, `google.com.evil`, punycode, `javascript:`.
Ale przyjęte też: `https://sites.google.com/view/phish-page` (strona hostowana przez kogokolwiek),
`https://docs.google.com/forms/…` (formularz zbierający dane), `https://www.google.com/url?q=https://evil.pl`
(przekierowanie Google). Taki link ląduje jako „Lokalizacja” na karcie zlecenia/obiektu w zaufanym CRM i ktoś z biura
w niego kliknie. Odrzucone za to: `www.google.de/maps/…` (klient z zagranicy), współrzędne wklejone tekstem
(„52.2297, 21.0122”) i `www.google.com/maps/…` bez `https://` — komunikat „musi być adresem http(s)”.
Miejsce: `src/lib/maps-url.ts:23-42` (tylko host, bez ścieżki), `src/routes/public.ts:157`.
Naprawa: dla formularza publicznego (i najlepiej `objects.maps_url`) dopuszczać host `maps.google.*`/`maps.app.goo.gl`/
`goo.gl/maps`/`g.co/kgs` albo `(www.)google.(com|pl)` **ze ścieżką `/maps`**; wykluczyć `/url`, `sites.`, `docs.` itd.
Współrzędne tekstem zamieniać na `https://www.google.com/maps?q=lat,lng` (front lub backend).

### R4 (niska) — przez API zlecenie FIRMY da się „zdegradować” do osoby prywatnej (NIP wyczyszczony, kartoteka odpięta)

Kroki: zgłoszenie firmy z formularza (ZL-2026-90733: kontrahent 1117 i obiekt 1946 założone jako `pending`) →
`PUT /orders/483 {payerNip:"", payerContractorId:null, objectId:null}` (konto `orders:edit`) → 200; NIP pusty, kartoteka
odpięta, obiekt `pending` i kontrahent zostają sierotami. Same `payerNip:""` → 400 `PAYER_NIP_REQUIRED`, z samym
`payerContractorId:null` → 400 `ORDER_PAYER_NOT_OWNER` — trzeba trzech pól naraz. UI tego nie robi (wybór „osoba/firma”
tylko dla zlecenia bez kontrahenta), więc to droga API dla użytkownika z prawem edycji, nie zewnętrznego atakującego.
Na HEAD odpięcie było możliwe, wyczyszczenie NIP-u nie. Następnie: `PUT {payerNip:"5671871724"}` podpięło to samo zlecenie
pod zupełnie innego kontrahenta (#353) — zlecenie firmy X wisi u firmy Y (to też dało się wcześniej przez
`payerContractorId`).
Miejsce: `src/routes/orders.ts` (blok „Retest P1”, `blankPayerNip`).
Naprawa: pusty NIP tylko dla zlecenia, które jest „osobą” u źródła (`public_intake = osoba` w dzienniku albo
`cur.payerNip === ""` przed zmianą) albo nie miało nigdy kontrahenta; w innym wypadku 400.

### R5 (niska) — „Możliwy duplikat … inna treść” przy identycznej treści po 15 min

Identyczne zgłoszenie po 16 min (okno ponowienia minęło) → słusznie nowe zlecenie, ale adnotacja na karcie mówi
„(to samo miejsce od tego samego klienta w ciągu 24 h, **inna treść**)”. Biuro może nie zauważyć, że to kopia 1:1.
Miejsce: `src/routes/public.ts:793`. Naprawa: porównać `cTag` z wpisem znacznika wskazanego zlecenia i pisać
„identyczna treść” / „inna treść”.

### R6 (niska) — 429 bez skonfigurowanego telefonu/e-maila: „zadzwoń do nas” bez numeru; podwójne „zadzwoń”

Przy pustych `public_form_phone` i e-mailach odmowa z limitu brzmi „…albo zadzwoń do nas.”, `contact:{phone:null,email:null}`,
a nagłówek formularza też bez numeru — klient nie ma drogi wyjścia. Brak zapasowego źródła (telefon/e-mail spółki z kartoteki).
Przy ustawionym telefonie: „…albo zadzwoń do nas (zadzwoń: 22 123 45 67).” — powtórzenie. Wpis ostrzeżenia dla admina
twierdzi „klient dostał telefon/e-mail biura” także wtedy, gdy nic nie było ustawione.
Miejsce: `src/routes/public.ts:414-426`, `:488`; `src/lib/public-form-rodo.ts:96-98`.
Naprawa: fallback do danych spółki-administratora; brzmienie „…spróbuj za godzinę albo zadzwoń: X / napisz: Y”;
ostrzenie w panelu Firma, gdy telefon i e-mail są puste.

### R7 (niska) — błędy walidacji bez żadnego limitu; dedup bez limitu i z pełnym skanem `activity_log`

300 żądań z błędem walidacji jednym (ważnym, nigdy niezużywanym) znacznikiem z jednego IP → 300× 400, 0× 429. Powtórki
z identyczną treścią (odpowiedź „duplikat”) też nie liczą się do limitu. Koszt dziś znikomy (2 ms), ale ścieżka
duplikatu robi 1–2 zapytania `activity_log WHERE entity_type='order' AND field=… AND new_value LIKE '%c:…%'`:
plan = `SEARCH USING INDEX activity_log_entity_idx (entity_type=?)` + `TEMP B-TREE FOR ORDER BY` — czyli skan WSZYSTKICH
wpisów dziennika zleceń (dziś 1137 wierszy całego dziennika, < 1 ms). Pomiar na kopii z 500 tys. wpisów zleceń:
**213 ms na zapytanie**, synchronicznie (better-sqlite3 blokuje event loop całego backendu). Ten sam koszt płaci KAŻDE
poprawne zgłoszenie (×2). Problem na lata, ale nieograniczona pętla duplikatów z jednego IP mnoży go dowolnie.
Miejsce: `src/routes/public.ts:375-391` (`findIntakeByTag`), `:486-495` (limit liczony tylko dla botów i sukcesów).
Naprawa: indeks częściowy `activity_log(field, created_at) WHERE field='public_intake_token'` albo osobna kolumna/tabela
skrótów; luźny limit per IP także dla błędów walidacji i duplikatów (np. 60/10 min).

### R8 (niska) — linki rozdzielone przecinkiem liczą się jako jeden

`countLinks` bierze `[^\s<>"']*`, więc „https://a.pl,https://b.pl,…,https://z.pl” (bez spacji) to 1 link — limit 5
łatwo obejść w uwagach (spam linkami). Odwrotnie nie szkodzi ludziom. Front ma ten sam wzorzec, a próg zaszyty na 5
(backend z env — przy innym env front i serwer się rozjadą).
Miejsce: `src/lib/public-intake-guard.ts:154-156`, `frontend/src/pages/PublicOrderForm.tsx:151`.
Naprawa: liczyć `https?://|www\.` bez ciągnięcia ogona (np. `/https?:\/\/|www\./gi` z wykluczeniem `https://www.` jako
jednego dopasowania: `/(?:https?:\/\/(?:www\.)?|www\.)/gi`); próg do frontu z `/start`.

### R9 (niska) — „Wprowadź do kartoteki” dla osoby prywatnej: 409 „nie ma zmian do wprowadzenia”

Zlecenie osoby (bez kontrahenta/obiektu) z kwotami i statusem „Zakończone” → `apply-to-object` (admin) → 409 „Zlecenie nie
ma zmian do wprowadzenia do kartoteki”. Komunikat mylący (prawdziwy powód: brak obiektu/kontrahenta). Bez 500, bez
zapisu. Znane jako „otwarte” u wykonawcy — kwestia komunikatu. Miejsce: `src/routes/orders.ts:711`.

### R10 (niska) — wpisy dziennika zgłoszenia poza transakcją z zleceniem

`public_intake`, `rodo_consent` i `public_intake_token` zapisują się osobnymi `logActivity` PO utworzeniu zlecenia
(`public.ts:748-795`, `createPublicPrivatePersonOrder` bez transakcji wspólnej). Błąd/zabicie procesu pomiędzy = zlecenie
bez plakietki „od klienta”, bez dowodu zgody RODO i bez skrótu znacznika (ponowienie utworzy drugie). Ryzyko małe
(SQLite lokalnie), ale zgoda RODO to dowód. Naprawa: jedna transakcja na zlecenie + wpisy.

### R11 (niska) — klauzula bez spółki z NIP-em / fallback na pusty NIP

Fallback `isNotNull(companies.nip)` przepuszcza `nip = ''` (pusty tekst), a gdy w kartotece nie ma żadnej spółki z NIP-em,
pkt 1 brzmi „…jest Alfa Group, (dalej: …)” — niezgrabne, bez adresu. Miejsce: `src/lib/public-form-rodo.ts:78-89`.
Naprawa: `nip <> ''`; przy braku danych rejestrowych — alarm w panelu.

### R12 (niska) — telefon biura w panelu nie przyjmuje „wew.”, choć formularz klienta przyjmuje

Administracja → Firma: „+48 22 123 45 67 wew. 5” → 400 „wpisz numer telefonu (cyfry, spacje…)”. Klient może podać numer
wewnętrzny (P11), biuro swojego nie. Miejsce: `src/lib/company-config.ts` (walidacja `publicFormPhone`).

---

## Hipotezy (niepotwierdzone / zależne od wdrożenia)

- **H3 — dwie karty z tym samym szkicem.** Pełny ekran otwiera się w NOWEJ karcie, a zwykła zakładka Formularz zostaje
  otwarta; obie używają tego samego klucza szkicu (`orderIntakeDraft:v2:u<id>:…`) — edycja w jednej nadpisuje szkic
  drugiej przy następnym zapisie (ostatni wygrywa). Zamierzone współdzielenie, ale równoległa praca w dwóch kartach może
  zgubić wpisy. Nie przeklikane.
- **H4 — wklejka z Excela w formacie amerykańskim.** „1,500” (US: tysiąc pięćset) → 1,50 zł bez ostrzeżenia
  (w PL to poprawny zapis 1,5), „1,200.50” → bezpiecznie „nieliczbowa”. Ryzyko tylko przy arkuszu z angielskimi ustawieniami.
- **H2 (z rundy 1) — potwierdzone zachowanie**: z `CLIENT_IP_HEADER=cf-connecting-ip` serwer bierze PIERWSZY człon
  nagłówka; 12 otwarć z rotowanym pierwszym członem → 12× 200 (limit 30 i tak by nie wybił, ale klucz był za każdym razem
  inny). Bezpieczne tylko, gdy ruch nie omija CDN — jak w dokumentacji. Bez zmiennej: ostatni człon XFF (sprawdzone).
- **Skrót IP w logu** (`ipTag`, SHA-256 ze stałą solą, 10 hex) da się odwrócić przeszukaniem całej przestrzeni IPv4 —
  to pseudonimizacja, nie anonimizacja (istotne przy RODO dla logów).

## Czyste

- Anonim i konto bez uprawnień nie dostają danych z pełnego ekranu; ramka dla pracownika nie ujawnia klientowi
  formularza wewnętrznego (brak w HTML anonima).
- Podpięcie kontrahenta po NIP-ie nie nadpisuje jego danych danymi ze zgłoszenia.
- Wyścigi (ten sam znacznik / różne znaczniki, ta sama treść) → dokładnie jedno zlecenie.
- Restart nie odnawia zużytego znacznika; nieużyty znacznik sprzed restartu działa (sekret w bazie).
- Panel Firma: zapis tylko admin (403 dla `orders:edit` i bez uprawnień, 401 bez sesji); XSS w nazwie administratora
  odrzucany na zapisie (lista).
- Zlecenie osoby/odpięte: lista, filtry, sortowania, Analityka (kontrahenci/obiekty/handlowcy/lejek), podgląd maila,
  dziennik maili, statusy do „Zakończone” — bez 500.
- `test-offers-perms.ts` / `test-analytics-perms.ts`: bez `ALFA_DB_PATH` (kopia ≠ `./data/alfa.db`) i `ALFA_TEST_API`
  odmawiają startu; konta i sesje zakładają w kopii, więc wycelowane w serwer dev dostaną 401 (nic nie zapiszą).
  Dziura tylko teoretyczna: dowiązanie symboliczne do `data/alfa.db` pod inną nazwą przejdzie porównanie ścieżek.
- Wysyłka: w kopii nic nie wyszło (`mail_log` bez nowych wpisów wysłanych, `notify.enabled=false`).

## Regresja skryptami (każdy osobnym wywołaniem `test-on-copy`, `MF_OFFLINE=1`)

| Skrypt | Asercje OK (z logu) | Wynik |
|---|---|---|
| public-order-form | ~72 | 0 FAIL |
| amount-rule | ~211 | 0 FAIL |
| order-intake-expansion | ~64 | 0 FAIL |
| order-mail | ~116 | 0 FAIL |
| lead-order | ~131 | 0 FAIL |
| leads | ~158 | 0 FAIL |
| offers | ~411 | 0 FAIL |
| offer-calc | ~110 | 0 FAIL |
| hr-departments | ~61 | 0 FAIL |
| pipeline-qa-b5 | ~51 | 0 FAIL |
| pipeline-faza3-review | ~110 | 0 FAIL |
| contract-drafts | ~179 | 0 FAIL |
| intervention-groups | ~112 | 0 FAIL |
| catalog-perms | ~66 | 0 FAIL |
| warehouse-pricing | ~48 | 0 FAIL |
| services | ~46 | 0 FAIL |
| bughunt-11-b | ~67 | 0 FAIL |

Wszystkie 17 — exit 0, „Wszystkie skrypty (1) przeszły na kopii” (liczba OK to wystąpienia „OK” w logu, ±1 względem liczby asercji). Logi: `scratchpad/retest-p2/tests/`.

Uwaga dla środowiska: `TMPDIR` w długiej ścieżce scratchpada wywraca `tsx` (`EADDRINUSE` na rurze IPC — ścieżka gniazda
za długa) i każdy test kończy się „Migracje na kopii nie przeszły”. Działa z krótkim `TMPDIR=/tmp/claude-1000/r2t`.

### `git diff scripts/`

Przejrzane: zmiany w istniejących testach zgodne z opisem rundy 1 (asercje kwot przeniesione 1:1, nowe asercje R6, P4h/P8e
zmienione pod nową semantykę deduplikacji — sprawdzone, że nowa semantyka jest tą, którą chcemy: inna treść = nowe
zlecenie). `test-on-copy.ts` kasuje w kopii hasło SMTP i włączniki — **nie czyści `cma_mail_settings`** (host/e-mail/
hasło skrzynki CMA i odbiorcy zostają w kopii; poller nie startuje w testach, ale przy backendzie postawionym na kopii
z `import_enabled=1` w źródle zacząłby czytać prawdziwą skrzynkę) — warto dopisać.

---

## Naprawy (2026-11-30, runda 3 — wykonawca)

Kopia bazy `scratchpad/publiczny-fix3/db/` (z `retest-p2`; przed startem sprawdzone zapytaniem: `mail.send_enabled=0`,
`mail.order_notify_enabled=0`, brak `mail.smtp_*`, `cma_mail_settings` puste i wyłączone, `push_subscriptions` = 0,
backend z pustymi `VAPID_*`). Backend 4171 (raz z `PUBLIC_FORM_CAUTION_PER_HOUR=1`, `PUBLIC_FORM_TOKEN_TTL_HOURS=0.05`;
raz z `PUBLIC_FORM_IP_PER_HOUR=1`), pośrednik 4172 (front :4000). Skrypty `scratchpad/publiczny-fix3/js/` (`b1.cjs` R1/R3,
`b2.cjs` P8/R2/R6-panel/K7, `b3.cjs` R6, `perf.cjs` R7), zrzuty `scratchpad/publiczny-fix3/shots/`, logi testów
`scratchpad/publiczny-fix3/tests/`. Progi i zachowanie: `docs/FORMULARZ-PUBLICZNY-2026-11-30.md` §2–3.

| Pkt | Status | Rozwiązanie |
|---|---|---|
| R1 | naprawione | „Za wcześnie” to nie odmowa: 425 `PUBLIC_INTAKE_TOO_EARLY` z `retryAfterSeconds` (+ `Retry-After`), liczone od wydania znacznika (2 min wypełniania zawsze przechodzi, także w ostrożności). Front: „Wysyłamy zgłoszenie… jeszcze ok. N s” (odliczanie), czeka i ponawia raz TYM SAMYM znacznikiem; po ogólnej odmowie raz nowym znacznikiem. Powrót po nocy: front po cichu pobiera nowy znacznik, dane zostają. Limit IP liczy tylko przyjęte i twarde sygnały bota (pułapka, brak/podrobiony/zniekształcony/„przyszły” znacznik, link w nazwie) — „za wcześnie”, wygasły i powtórzony znacznik idą do limitu szumu (R7). Przeklikane 390 w trybie ostrożności (próg 1, 30 s, TTL 3 min): nowy znacznik przy wysyłce → 9 s → 425 → 22 s → 201, ekran potwierdzenia; 1440 w trybie zwykłym → 201. |
| R2 | naprawione | Ustawienie trzyma `companies.id`; stary skrót zamieniany na id przy odczycie (GET ustawień, `/start`), bez migracji. Migawka danych administratora zapisywana przy wyborze (i odświeżana przy zmianie danych spółki). Spółka usunięta / nieaktywna / bez NIP-u → klauzula z migawki (ta sama osoba prawna), panel: pasek u góry strony Firma + komunikat pod polem + przypomnienie w pasku zapisu; log raz na stan (powtórka co 6 h). Zapis spółki nieaktywnej / bez NIP-u → 400. Przeklikane: wybór ALFA S → zapis → zmiana skrótu → klauzula bez zmian → dezaktywacja → klauzula bez zmian + pasek ostrzeżenia. |
| R3 | naprawione | `publicLocationUrl` w `src/lib/maps-url.ts` (obok istniejącego parsera Map; host + ścieżka `/maps`, zamknięta lista tld Google, krótkie linki tylko `maps.app.goo.gl` / `goo.gl/maps`; bez `sites.`/`docs.`/`/url`/`/search`/`g.co`, `@`, portu, schematów innych niż http(s); `http://` i brak schematu → zapis jako `https://`); współrzędne tekstem → `https://www.google.com/maps?q=lat,lng`. Komunikat: „wklej link z Map Google (Udostępnij → Kopiuj link) albo współrzędne…”. Kartoteka obiektu i `resolve-location` bez zmian (formularz wewnętrzny bez zmian). Front: `LocationPicker acceptCommaDecimals` (tylko publiczny) — „52,2297 21,0122” → pinezka. Przeklikane 1440 i 390: współrzędne z przecinkiem, `google.de/maps/place/…@…` → pinezka; wysłane `https://www.google.com/maps?q=52.2297,21.0122`. `http://` celowo przyjmowany i podnoszony do `https://` (nic nieszyfrowanego nie trafia do karty, a prawdziwy stary link klienta nie dostaje błędu). |
| R4 | naprawione | `PUT /orders/:id` pusty NIP tylko dla zlecenia „osoby u źródła” (`public_intake = osoba` albo NIP już pusty) bez kontrahenta PRZED zmianą. Zlecenie firmy → 400 `PAYER_NIP_REQUIRED` także z jednoczesnym wyzerowaniem płatnika i obiektu i w dwóch krokach. Samo odpięcie kontrahenta/obiektu (stara ścieżka API, UI jej nie ma) bez zmian — zlecenie firmy zostaje firmą. |
| R5 | naprawione | Adnotacja porównuje skrót treści z wpisem znacznika wskazanego zlecenia: „identyczna treść — kopia po oknie ponowienia” / „inna treść”. |
| R6 | naprawione | Jeden komunikat z kontaktem: „…spróbuj ponownie za godzinę [albo zadzwoń: X][ lub napisz: Y].” (start: „za kilka minut”, ogólna odmowa: „za chwilę”), „zadzwoń” najwyżej raz, bez kontaktu — bez „zadzwoń”. Front: to samo w komunikacie ogólnym. Panel Firma: ostrzeżenie przy pustym telefonie i e-mailach; wpis ostrzeżenia `ip_rate_limit` mówi, czy klient dostał kontakt. Zapasowego źródła brak (kartoteka Spółek nie ma telefonu/e-maila). Przeklikane 390 (limit IP 1/h): z telefonem „…za godzinę albo zadzwoń: 22 123 45 67. Wpisane dane zostają w formularzu.”, bez — „…za godzinę. Wpisane dane…”. |
| R7 | naprawione | Limit szumu per IP 60 / 10 min (env `PUBLIC_FORM_NOISE_PER_IP_PER_10MIN`): błędy walidacji, powtórki duplikatu, „za wcześnie”, wygasły/powtórzony znacznik, brak zgody → potem 429 z kontaktem. `findIntakeByTag` przez surowe zapytanie z `+entity_type`/`+field` — planer bierze `activity_log_created_at_idx` (okno 25 h / 15 min). Pomiar na kopii z 503 tys. wpisów (bez ANALYZE, jak na produkcji): stary plan `SEARCH USING INDEX activity_log_entity_idx (entity_type=?)` **230 ms**, nowy `SEARCH USING INDEX activity_log_created_at_idx (created_at>?)` **0,65 ms** (25 h, 2000 wpisów w dobie) / 0,03 ms (15 min). Adnotacja R5 — `activity_log_entity_idx (entity_type, entity_id)`, 0,05 ms. Nowy indeks niepotrzebny. |
| R8 | naprawione | Liczenie początków adresów (`/(?:https?:\/\/(?:www\.)?|www\.)/gi`) po obu stronach; próg z `/start` (`maxLinksInNotes`). |
| R9 | naprawione | `apply-to-object` bez obiektu → 409 `ORDER_NO_OBJECT` „Zlecenie nie ma obiektu w kartotece (np. zgłoszenie osoby prywatnej) — załóż obiekt i kontrahenta, podepnij je w zleceniu…”. |
| R10 | naprawione | Wpisy dziennika w tej samej transakcji co zlecenie: `createOrderFromInput(…, { afterCreate })` (przed COMMIT) i `db.transaction` dla osoby. Test: wyzwalacz psujący zapis zgody → 500, zero zleceń (firma i osoba). |
| R11 | naprawione | Domyślny administrator: aktywna spółka z NIEPUSTYM NIP-em (`trim(nip) <> ''`); brak takiej → status `none` + ostrzeżenie w panelu. |
| R12 | naprawione | Telefon biura w panelu przyjmuje „wew. 5” (sprawdzany sam numer). |
| H2 | bez zmian (opis) | Zachowanie `CLIENT_IP_HEADER` jak w dokumentacji — tylko konfiguracja sieci. |
| H3, H4 | bez zmian | Formularz wewnętrzny (szkic w dwóch kartach) i wklejka Kadr (`money.ts`) poza zakresem tej rundy — otwarte. |
| skrót IP | naprawione | `ipTag` = HMAC-SHA-256 z losowym sekretem z bazy zamiast stałej soli — bez sekretu nieodwracalny przeszukaniem IPv4. |
| P8 | potwierdzone w przeglądarce | 390: zły NIP → baner + komunikat przy polu; „Osoba prywatna” → oba znikają. |
| K7 | potwierdzone w przeglądarce | Okno obiektu, „Koszt miesięczny” = „1.500” → pod polem „Niejednoznaczne „1.500” — wpisz 1500 albo 1,50”, baner „Popraw pole „Koszt miesięczny” — opis błędu pod polem.” (bez dubla). |

### Testy

- `scripts/test-public-order-form.ts`: nowe przypadki 2R1–2R12 (razem 125 asercji). **Bez poprawek** (nowe i zmienione
  asercje uruchomione na drzewie przed zmianami): **44 FAIL / 81 OK** (`tests/before.log`); z poprawkami 125 OK, 0 FAIL. Zmienione
  oczekiwania: P4b i R3c (za wcześnie = 425 zamiast odmowy), wzorzec komunikatu ogólnego, R5a (komunikat).
- Regresja (każdy osobno, `MF_OFFLINE=1`, `TMPDIR` krótki): public-order-form 125, order-intake-expansion 63, order-mail 115,
  order-notify 102, lead-order 131, pipeline-faza0-orders 67, bughunt-11-a 57, -a2 27, -b 66, -k 42, -l 102 — 0 FAIL.
- `tsc` backend i front (`tsconfig.app.json`) czyste; eslint zmienionych plików frontu czysty poza 5 starymi `any`
  w `LocationPicker.tsx` (są w HEAD, `declare const L: any` i referencje Leafleta).

### Zmienione pliki

`src/lib/public-intake-guard.ts`, `src/lib/public-form-rodo.ts`, `src/lib/maps-url.ts`, `src/lib/company-config.ts` (R12, opis),
`src/routes/public.ts` (bez linii powiadomienia/adresu bazowego), `src/routes/admin-company.ts`, `src/routes/orders.ts` (R4, R9),
`src/services/orders.ts` (`afterCreate`), `frontend/src/pages/PublicOrderForm.tsx`, `frontend/src/pages/AdminCompany.tsx`,
`frontend/src/components/LocationPicker.tsx` (prop opcjonalny, domyślnie wyłączony), `frontend/src/lib/maps-url.ts`
(`commaDecimalCoords`), `frontend/src/lib/api.ts` (typy), `scripts/test-public-order-form.ts`, ten dokument,
`docs/FORMULARZ-PUBLICZNY-2026-11-30.md`.

### Otwarte

- `findPossibleDuplicate` robi `SCAN orders` (brak indeksu `payer_nip`/`created_at`) — dziś ułamki ms; przy setkach tysięcy
  zleceń: w przyszłej migracji `CREATE INDEX orders_payer_nip_created_idx ON orders(payer_nip, created_at)`.
- R4: samo odpięcie kontrahenta/obiektu od zlecenia firmy przez API (bez UI) nadal możliwe — obiekt `pending` zostaje wtedy
  bez zlecenia; blokada wymagałaby decyzji, czy biuro ma taką akcję mieć.
- H3, H4 (poza formularzem publicznym); prawnik — klauzula; brak kontaktu zapasowego w kartotece Spółek (R6).
