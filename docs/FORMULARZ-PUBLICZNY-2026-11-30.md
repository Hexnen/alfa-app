# Formularz zgłoszeń na stronie (`/formularz/zlecenie`) — 2026-11-30

Zakres: publiczna wersja ankiety zlecenia — tylko pola klienta, klauzula RODO, antyspam bez usług zewnętrznych,
czytelność, oznaczenie zgłoszenia w biurze. Bez migracji, bez zmian w `schema.ts`, bez nowych zależności.
Wewnętrzny formularz `/orders/formularz` bez zmian.

> **Do decyzji/akcji właściciela:** (1) treść klauzuli RODO musi przejrzeć właściciel albo prawnik (wzór niżej);
> (2) w Administracja → Firma → „Formularz zgłoszeń na stronie” ustawić telefon i e-mail w sprawach danych osobowych
> (bez nich klauzula podaje tylko adres listowny, a formularz nie pokazuje numeru do biura);
> (3) produkcja: sprawdzić, czy przed Traefikiem nie stoi Cloudflare/CDN (wtedy `CLIENT_IP_HEADER`, patrz „IP za proxy”);
> (4) osoby prywatne — patrz „Otwarte”.

## Zmienione pliki

| Plik | Co |
|---|---|
| `src/lib/public-intake-guard.ts` (nowy) | znacznik formularza (HMAC), pole-pułapka, śmieci, log odmów |
| `src/lib/public-form-rodo.ts` (nowy) | klauzula RODO z danymi spółki, wersja (skrót treści), dane do nagłówka |
| `src/routes/public.ts` | `GET /public/order-intake/start`, przebudowa `POST /public/order-intake` (biała lista pól, antyspam, RODO, osoba prywatna, znaczniki w dzienniku) |
| `src/services/orders.ts` | `createPublicPrivatePersonOrder`, tekst historii obiektu ze zgłoszenia |
| `src/routes/orders.ts` | `publicIntake` („firma”/„osoba”/null) na liście i karcie zlecenia — z dziennika |
| `src/lib/company-config.ts` | 4 ustawienia `company.public_form_*` |
| `src/lib/rate-limit.ts` | opcjonalny nagłówek IP z `CLIENT_IP_HEADER` |
| `frontend/src/pages/PublicOrderForm.tsx` + `.css` | nowy formularz (4 kroki) |
| `frontend/src/pages/Orders.tsx`, `OrderDetails.tsx` | znaczek „Od klienta — do uzupełnienia”, „do ustalenia przez biuro”, „osoba prywatna” zamiast pustego NIP |
| `frontend/src/pages/AdminCompany.tsx`, `frontend/src/lib/api.ts` | sekcja ustawień formularza, typy |
| `scripts/test-public-order-form.ts` (nowy) | 44 asercje P1–P10 |
| `scripts/test-order-intake-expansion.ts`, `test-bughunt-11-b.ts`, `test-lead-order.ts` | znacznik + RODO w wywołaniach publicznych; patrz „Testy” |

## 1. Pola: co zostaje, co wypada

Klient podaje: kim jest, kontakt, adres miejsca, czego potrzebuje, od kiedy, uwagi, mail do faktur. Wszystko inne
ustala biuro. Backend przyjmuje **tylko** pola z białej listy (`PUBLIC_INTAKE_FIELDS`); pola wewnętrzne
(`PUBLIC_INTERNAL_FIELDS`) wysłane wprost (curl) są **odrzucane po cichu** (nazwy — nie wartości — trafiają do logu),
zgłoszenie przechodzi bez nich. Status, obiekt, kontrahent, szansa, handlowiec — zawsze ustawiane przez serwer.

| Pole | Publiczny | Dlaczego |
|---|---|---|
| Typ klienta: firma / osoba prywatna | **nowe** | osoba prywatna nie ma NIP-u |
| NIP, nazwa firmy (+ „Pobierz dane” z wykazu VAT) | zostaje (tylko firma) | identyfikacja płatnika |
| Adres siedziby z wykazu VAT (`contractorAddress/City/PostalCode`) | zostaje (niewidoczne, z „Pobierz dane”) | dane nowego kontrahenta |
| Imię i nazwisko, telefon, e-mail zgłaszającego | zostaje | kontakt |
| E-mail do faktur | zostaje (osoba: opcjonalny, „jak wyżej”) | faktura; u nowego kontrahenta = jego e-mail |
| Nazwa miejsca, adres, miejscowość, rodzaj (opcjonalnie) | zostaje | obiekt |
| Pinezka na mapie | zostaje, schowana za przyciskiem „Zaznacz na mapie” (opcjonalnie) | mniej przewijania na telefonie |
| Kontakt na miejscu | domyślnie „to ja” (checkbox), inaczej imię/telefon/e-mail | mniej pól |
| Monitoring z montażem kamer + orientacyjna liczba kamer | zostaje | potrzeba |
| Wideorecepcja | zostaje, z opisem po ludzku | potrzeba |
| Dojazd grupy interwencyjnej | zostaje jako flaga zgłoszenia, z opisem | klient o to prosi; okres GI i warunki ustala biuro |
| Od kiedy usługa ma działać | zostaje (30 dni wstecz – 3 lata naprzód) | orientacyjnie |
| Uwagi (do 5000 znaków) | zostaje | wszystko, czego nie ma w polach |
| Abonament (ZDW/GI/OFI), długość umowy | **wypada** | cena — ustala biuro |
| Dzierżawa (kwota, okres), wdrożenie | **wypada** | j.w. |
| Nr oferty V-Tools, wystawca faktury (spółka) | **wypada** | wiedza wewnętrzna |
| Megafony, „internet w cenie” | **wypada** | szczegół techniczny ustalany przez biuro |
| Okresy usług (`objectServices`) | **wypada z body** — serwer składa je sam z odpowiedzi (kamery + liczba, wideorecepcja) | klient nie zakłada GI/OFI ani nie cofa dat |
| Telefon/e-mail/osoba kontaktowa kontrahenta (`contractor*`) | **wypada** | e-mail kontrahenta = mail do faktur |
| Handlowiec, szansa, status, obiekt/kontrahent z kartoteki, `createObject`, typ instalacji | **wypada** | wyłącznie biuro |

Oznaczenie zgłoszenia (bez migracji): dziennik zlecenia (`activity_log`, `entity_type=order`, `action=created`)
`field=public_intake` (`firma`/`osoba`, opis „…kwoty i warunki uzupełnia biuro”) oraz `field=rodo_consent`.
API zleceń zwraca `publicIntake`; lista pokazuje bursztynowy znaczek „Od klienta — do uzupełnienia”, karta — pasek
z instrukcją dla biura i w „Finanse” **„do ustalenia przez biuro”** (zamiast pustej karty; nigdzie „0 zł”).
Obiekt powstaje jako `pending` bez kwot, w historii: „Utworzono ze zgłoszenia klienta z formularza na stronie
(do weryfikacji — kwoty i warunki uzupełnia biuro)”. Mail do klienta (podgląd) — wiersze bez kwot się nie pokazują
(sprawdzone: brak „0,00 zł”).

**Osoba prywatna:** `contractors.nip` jest NOT NULL UNIQUE, a szanse tylko dla firm z NIP-em (decyzja 2026-11-26),
więc zgłoszenie osoby to „gołe” zlecenie: `payer_nip=''`, płatnik = zgłaszający, **bez kontrahenta i obiektu w
kartotece** (okresy usług zapisane w zleceniu). Biuro zakłada kartotekę ręcznie po rozmowie. Karta i lista pokazują
„osoba prywatna”, mail działa.

## 2. RODO

- Wymagany checkbox „Zapoznałem(-am) się z informacją o przetwarzaniu danych osobowych przez {firma}” + przycisk
  „Pokaż pełną treść”. Brak → front: komunikat przy checkboxie; serwer: 400 `RODO_CONSENT_REQUIRED`
  (musi być jawne `true`).
- Treść: Administracja → Firma → „Formularz zgłoszeń na stronie” (`company.public_form_rodo_clause`, do 12000 znaków).
  Puste = wzór niżej. Znaczniki: `{administrator}`, `{adres}`, `{nip}`, `{krs}`, `{email}`, `{telefon}`, `{kontakt}`.
- Administrator (retest P5): spółka wybierana z LISTY w panelu (kartoteka Spółek, tylko z NIP-em); zapis nieistniejącej
  spółki albo spółki bez NIP-u → 400; pod polem rozwiązany administrator, obok podgląd klauzuli z podstawionymi danymi.
  Spółka wskazana w `company.public_form_controller` — **od retestu rundy 2 (R2) to `companies.id`** (trwały
  identyfikator; stary zapis skrótem zamieniany na id przy pierwszym odczycie, bez migracji bazy), a gdy puste —
  pierwsza aktywna spółka z niepustym NIP-em (na kopii: ALFA GROUP SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ,
  Koniczynowa 2a, 03-612 Warszawa, NIP, KRS). Przy wyborze zapisuje się **migawka** danych administratora
  (`company.public_form_controller_snapshot`: id, nazwy, adres, NIP, KRS; odświeżana, gdy dane spółki się zmienią).
  Spółka usunięta / nieaktywna / bez NIP-u → klauzula podaje dane z migawki (ta sama osoba prawna, **nigdy inna
  spółka**), admin widzi ostrzeżenie w panelu Firma (pasek u góry strony, pod polem, w pasku zapisu), log serwera
  raz na stan (powtórka najwyżej co 6 h). Bez migawki — sama zapisana nazwa, bez adresu/NIP-u + ostrzeżenie. Zmiana
  skrótu spółki niczego nie zmienia. Zapis spółki nieaktywnej albo bez NIP-u → 400. Telefon i e-mail w sprawach danych: `company.public_form_phone`,
  `company.public_form_privacy_email`.
- Zapis zgody: dziennik zlecenia `field=rodo_consent`, `newValue` = `{"at":"RRRR-MM-DD GG:MM:SS" (UTC),
  "version":"<12 hex>","clientVersion":"<wersja, którą widział front>"}`; opis z czasem i wersją, przy niezgodności
  wersji (treść zmieniona w trakcie wypełniania) — adnotacja. Wersja = SHA-256 wyrenderowanej treści, 12 znaków.

### Domyślna klauzula — **do przejrzenia przez właściciela/prawnika**

```
Informacja o przetwarzaniu danych osobowych

1. Administratorem Twoich danych osobowych jest {administrator}, {adres}{nip}{krs} (dalej: „Administrator”).
2. W sprawach dotyczących danych osobowych możesz skontaktować się z Administratorem: {kontakt}.
3. Dane podane w formularzu (imię i nazwisko, telefon, adres e-mail, dane firmy i adres obiektu, a także osoby wskazanej do kontaktu na miejscu) przetwarzamy, aby:
   a) obsłużyć zgłoszenie, skontaktować się w jego sprawie i przygotować ofertę lub umowę — na Twoje żądanie przed zawarciem umowy oraz w celu jej wykonania (art. 6 ust. 1 lit. b RODO), a gdy działasz w imieniu firmy lub podajesz dane innej osoby — w prawnie uzasadnionym interesie Administratora, jakim jest kontakt w sprawie zgłoszenia i obsługa klienta (art. 6 ust. 1 lit. f RODO);
   b) ustalić, dochodzić lub bronić roszczeń (art. 6 ust. 1 lit. f RODO);
   c) wypełnić obowiązki prawne, w tym podatkowe i rachunkowe, jeśli dojdzie do zawarcia umowy (art. 6 ust. 1 lit. c RODO).
4. Odbiorcami danych mogą być podmioty, które na zlecenie Administratora świadczą usługi informatyczne, hostingowe, pocztowe i księgowe, oraz podmioty uprawnione na podstawie przepisów prawa. Danych nie przekazujemy poza Europejski Obszar Gospodarczy.
5. Dane przechowujemy przez czas obsługi zgłoszenia, a jeśli dojdzie do zawarcia umowy — przez czas jej trwania i do upływu okresu przedawnienia roszczeń oraz obowiązkowego przechowywania dokumentacji księgowej. Jeżeli umowa nie zostanie zawarta, dane usuniemy nie później niż po 12 miesiącach od zgłoszenia.
6. Masz prawo dostępu do swoich danych, ich sprostowania, usunięcia lub ograniczenia przetwarzania, przenoszenia danych oraz wniesienia sprzeciwu wobec przetwarzania opartego na prawnie uzasadnionym interesie.
7. Masz prawo wnieść skargę do Prezesa Urzędu Ochrony Danych Osobowych (ul. Stawki 2, 00-193 Warszawa), jeśli uznasz, że przetwarzanie narusza RODO.
8. Podanie danych jest dobrowolne, ale bez danych oznaczonych jako wymagane nie możemy przyjąć i obsłużyć zgłoszenia.
9. Twoje dane nie będą podlegały zautomatyzowanemu podejmowaniu decyzji, w tym profilowaniu.
10. Jeśli podajesz dane innej osoby (np. osoby do kontaktu na miejscu), przekaż jej tę informację.
```

Do sprawdzenia przez prawnika w szczególności: pkt 4 (czy dostawcy poczty/hostingu są w EOG — np. Microsoft 365),
pkt 5 (okres 12 miesięcy — app nie usuwa niczego automatycznie, to deklaracja do realizacji procesowej),
podstawy prawne w pkt 3. Klauzula nie zawiera inspektora ochrony danych (dopisać, jeśli wyznaczony).

## 3. Antyspam (bez usług zewnętrznych)

| Warstwa | Próg | Gdzie zmienić |
|---|---|---|
| Znacznik formularza (`GET /public/order-intake/start`): `<czas>.<nonce>.<HMAC-SHA256>`; sekret losowy w `app_settings` `public_form.token_secret` (przeżywa restart) | brak / podrobiony / przyszły → odmowa | `src/lib/public-intake-guard.ts` |
| Minimalny czas wypełniania | **8 s** od WYDANIA znacznika (front i tak czeka do 9 s od pobrania znacznika). Za wcześnie → **nie odmowa**: 425 `PUBLIC_INTAKE_TOO_EARLY` z `retryAfterSeconds` (+ nagłówek `Retry-After`); front pokazuje „Wysyłamy zgłoszenie… jeszcze ok. N s” (odliczanie) i ponawia raz TYM SAMYM znacznikiem. Nie liczy się do limitu IP (runda 2, R1) | env `PUBLIC_FORM_MIN_FILL_SECONDS` |
| Ważność znacznika | **24 h**; front sam pobiera nowy, gdy stary ma > 23 h (powrót do karty po nocy — dane zostają, w trybie ostrożności front odczeka brakujące sekundy) i raz po cichu ponawia wysyłkę nowym znacznikiem po ogólnej odmowie. Wygasły znacznik nie liczy się do limitu IP | env `PUBLIC_FORM_TOKEN_TTL_HOURS` |
| Jednorazowość (retest P4/P9) | `nonce` zużywa się dopiero przy **udanym** zgłoszeniu (poprawka błędu walidacji tym samym znacznikiem przechodzi). Przyjęte zgłoszenie zapisuje w dzienniku zlecenia `field=public_intake_token`, `new_value="n:<skrót nonce>;c:<skrót treści>"`: ten sam znacznik + ta sama treść → 200 i numer TEGO zgłoszenia; ten sam znacznik + inna treść → odmowa (**także po restarcie**); nowy znacznik + identyczna treść w ciągu 15 min → numer tego zgłoszenia. Równoległe żądania z tym samym znacznikiem czekają na pierwsze (1 zlecenie). | `public.ts` (`findIntakeByTag`, `inflight`) |
| Deduplikacja (retest P4) | **Tylko ponowienie** (wyżej). Inne zgłoszenie tej samej firmy/osoby na to samo miejsce = **nowe zlecenie** + w dzienniku `public_intake_possible_duplicate` (karta: „Możliwy duplikat zgłoszenia ZL-…”). Odpowiedź publiczna nigdy nie zwraca numeru innego zgłoszenia | `findPossibleDuplicate` |
| Pole-pułapka `website` (w HTML `alfa_hp_website`) | wypełnione → odmowa. Ukryte: poza ekranem (`left:-10000px`), `aria-hidden`, `tabIndex=-1`, `autocomplete=off`; poza blokiem kroku, więc nie gubi wartości | `HONEYPOT_FIELD`, `.zdw-hp` |
| Śmieci | link (`http(s)://`, `www.`, `<a `, `[url`) w polach nazw: zgłaszający, firma, miejsce, kontakt → odmowa. Front pokazuje regułę wprost przy polu nazwy, więc człowiek nie trafia na ogólną odmowę | `LINK_RE` |
| Linki w uwagach (retest P2, runda 2 R8) | liczone są POCZĄTKI adresów (`https://`, `http://`, `www.`; `https://www.` = jeden) — linki sklejone przecinkiem liczą się osobno; **> 5** → zwykły błąd pola „Uwagi: może być w nich najwyżej 5 linków (jest N)…” (400 `PUBLIC_NOTES_LINKS`), front sprawdza ten sam próg (przychodzi w `/start` jako `maxLinksInNotes`); nie zjada limitu IP ani znacznika | env `PUBLIC_FORM_MAX_LINKS_IN_NOTES` (5) |
| Link do lokalizacji (runda 2, R3) | tylko prawdziwe adresy Map: `maps.app.goo.gl/<id>`, `goo.gl/maps/<id>`, `maps.google.<tld>/` i `/maps…`, `www.google.<tld>/maps…`, `google.<tld>/maps…` (tld z zamkniętej listy krajowych domen Google); odrzucane: `sites.`/`docs.`, `/url?q=`, `/search`, `g.co/kgs`, login/hasło (`@`), port, schematy inne niż http(s). `http://` z prawdziwego linku zapisywany jako `https://`, link bez schematu dostaje `https://`. **Współrzędne tekstem** („52.2297, 21.0122”, „52,2297 21,0122”) → `https://www.google.com/maps?q=lat,lng`. Błąd pola: „wklej link z Map Google (Udostępnij → Kopiuj link) albo współrzędne…”. Front: mapa przyjmuje też współrzędne z przecinkiem dziesiętnym (`LocationPicker acceptCommaDecimals`, tylko formularz publiczny) | `publicLocationUrl` (`src/lib/maps-url.ts`) |
| Limit per IP (główny hamulec) | **10 / h**: przyjęte zgłoszenia + TWARDE sygnały automatu (pułapka, brak / zniekształcony / podrobiony / „przyszły” znacznik, link w nazwie). NIE liczą się: błędy walidacji, „za wcześnie”, wygasły i powtórzony znacznik (runda 2, R1). 11. → 429 **z telefonem i e-mailem biura** („…spróbuj ponownie za godzinę albo zadzwoń: X lub napisz: Y.”) | env `PUBLIC_FORM_IP_PER_HOUR` (10) |
| Limit „szumu” per IP (runda 2, R7) | **60 / 10 min**: błędy walidacji, powtórki duplikatu (200 z tym samym numerem), „za wcześnie”, wygasły / powtórzony znacznik, brak zgody RODO. Przekroczenie → 429 z kontaktem („za kilka minut”) + ostrzeżenie `noise_rate_limit`. Człowiek poprawiający formularz tego nie dotyka | env `PUBLIC_FORM_NOISE_PER_IP_PER_10MIN` (60) |
| Podwyższona ostrożność (retest P3) | po **200 przyjętych / h** łącznie formularz NIE odmawia — minimalny czas wypełniania rośnie do **30 s** (liczony od wydania znacznika: kto wypełnia dłużej, nie zauważy; szybszy dostaje 425 i front sam odczeka); ostrzeżenie dla admina | env `PUBLIC_FORM_CAUTION_PER_HOUR` (200), `PUBLIC_FORM_CAUTION_MIN_FILL_SECONDS` (30) |
| Twardy sufit globalny | **2000 przyjętych / h** (ochrona bazy przed botnetem) → 429 z kontaktem + ostrzeżenie dla admina | env `PUBLIC_FORM_HARD_PER_HOUR` (2000) |
| Limit pobrań znacznika | **30 / 10 min per IP**, bez limitu globalnego; przekroczenie → 429 z kontaktem | env `PUBLIC_FORM_START_PER_IP_PER_10MIN` (30) |
| Ostrzeżenia dla admina | `activity_log` `entity_type=public_form` (`ip_rate_limit`, `caution`, `hard_global_limit`, `start_rate_limit`, `noise_rate_limit`), max 1 wpis danego rodzaju / 15 min (+ liczba pominiętych), skrót IP zamiast adresu; widoczne w Administracja → Firma → „Formularz zgłoszeń na stronie” (`POST /admin/company/public-form-preview`) | `publicFormWarning` |
| Rozmiar treści | **24 KB** na żądanie (413); pola: dotychczasowe limity parsera (uwagi 5000 znaków itd., 400 z nazwą pola) | `bodyLimit` w trasie |

Kontakt przy odmowie (limit i ogólna odmowa): telefon `company.public_form_phone` + e-mail `company.public_form_contact_email`
(„E-mail biura dla klientów”; puste = e-mail w sprawach danych), w treści błędu (raz) i w polu `contact`. Runda 2 (R6):
bez telefonu i e-maila komunikat to samo „…spróbuj ponownie za godzinę.” (bez „zadzwoń do nas” bez numeru), a panel Firma
pokazuje ostrzeżenie „Nie ustawiono telefonu ani e-maila biura…” (pasek u góry). Kartoteka Spółek nie ma telefonu ani
e-maila, więc zapasowego źródła kontaktu nie ma.

Odmowa antyspamowa nie zdradza mechanizmu: zawsze 400 z `code: PUBLIC_INTAKE_REJECTED` i tekstem
„Nie udało się wysłać zgłoszenia — spróbuj ponownie za chwilę[ albo zadzwoń: X][ lub napisz: Y].” Front dodaje
„Wpisane dane zostają w formularzu”. Log serwera: `[public-intake] odmowa: <reguła> (ip#<10 hex>)` — od rundy 2 skrót
HMAC-SHA-256 IP z losowym sekretem z bazy (`public_form.token_secret`; bez sekretu nieodwracalny przeszukaniem IPv4),
bez treści, e-maili, telefonów i nazw.

Zapis zgłoszenia (runda 2, R10): zlecenie (+ kontrahent/obiekt) i wpisy dziennika `public_intake`, `rodo_consent`,
`public_intake_token`, `public_intake_possible_duplicate` w JEDNEJ transakcji — błąd wpisu wycofuje zlecenie (500).
Adnotacja „Możliwy duplikat” mówi „identyczna treść — kopia po oknie ponowienia” albo „inna treść” (R5).

Wyszukiwanie ponowienia po skrócie znacznika/treści (R7) idzie indeksem `activity_log_created_at_idx` (okno 25 h / 15 min);
`+entity_type`/`+field` wyłączają w planerze indeks `entity_type`, który skanował cały dziennik zleceń
(500 tys. wpisów: 230 ms → 0,65 ms).

Człowiek nie jest blokowany: wolne wypełnianie (24 h), powrót po godzinie (nowy znacznik), drugi formularz tego
samego dnia z tego samego biura (10/h z jednego IP), błąd walidacji poprawiony tym samym znacznikiem — wszystko
w testach (P5, P7).

## IP za proxy (Dokploy/Traefik)

`clientIp()` (`src/lib/rate-limit.ts`) bierze **ostatni** element `X-Forwarded-For`, potem `X-Real-IP`, potem adres
gniazda. Traefik w Dokploy domyślnie **nie ufa** cudzemu `X-Forwarded-For` (bez `forwardedHeaders.trustedIPs`
nadpisuje/dopisuje własny) i dopisuje adres klienta na końcu — ostatni element to realny klient, a zmyślony
pierwszy człon od bota nic nie daje (test P7e). **Na produkcji:**
- Bez CDN przed Traefikiem — nic nie ustawiać.
- Jeśli przed Traefikiem stoi Cloudflare (lub inne proxy) — ostatni element XFF to adres proxy, wszyscy klienci
  wpadają do jednego koszyka (10/h dla wszystkich!). Wtedy ustawić env `CLIENT_IP_HEADER=cf-connecting-ip`
  (albo nagłówek danego CDN) **i** upewnić się, że serwer przyjmuje ruch tylko z tego CDN.
- Sprawdzenie: po wdrożeniu dwie odmowy z różnych sieci (np. telefon na LTE i biuro) muszą mieć różne `ip#…` w logu.

## 4. Czytelność

- Nagłówek: logo, „Zgłoszenie usługi ochrony”, nazwa spółki; zdanie, co to jest, ile trwa (~3 min), że nie trzeba
  znać cen, co się stanie po wysłaniu, i telefon (jeśli ustawiony).
- 4 kroki zamiast dotychczasowych: Kto zgłasza → Gdzie → Czego potrzebujesz → Sprawdź i wyślij; każdy krok ma
  jedno zdanie wyjaśnienia. Bez żargonu: „ZDW/GI/OFI” zastąpione opisami („Monitoring z montażem kamer”,
  „Wideorecepcja: nasz operator przez kamerę i głośnik…”, „Dojazd grupy interwencyjnej: gdy dzieje się coś
  niepokojącego, przyjeżdża patrol”). „Nie wiesz, co wybrać? … opisz w uwagach”.
- Podsumowanie z „Zmień” przy każdej grupie; ekran potwierdzenia: numer, „Co dalej?” (biuro oddzwoni/odpisze na
  podany adres, nic nie płacisz ani nie podpisujesz przed akceptacją oferty, zachowaj numer), „Wyślij kolejne”.
- Szkic w `localStorage` (`zdwPublicOrderDraft:v2`), czyszczony po wysłaniu. 390 px: bez poziomego przewijania
  (sprawdzone na każdym kroku i na potwierdzeniu).

## 5. Weryfikacja przeklikaniem (kopia bazy, backend 4105, proxy 4106; maile i push wyłączone w kopii)

| Punkt | Wynik |
|---|---|
| Firma z NIP, 1440 px | przejście do potwierdzenia ZL-2026-53356; zlecenie bez kwot, znaczek na liście, pasek i „do ustalenia” na karcie, podgląd maila bez „0,00 zł” |
| Osoba prywatna, 390 px | ZL-2026-80775; bez kontrahenta/obiektu, „— (osoba prywatna)” na karcie, „osoba prywatna” na liście, mail 200 |
| Link w nazwie | komunikat przy polu, nie ogólna odmowa |
| Brak zgody RODO | komunikat przy checkboxie i w banerze |
| Pole-pułapka wypełnione w przeglądarce | **błąd znaleziony i naprawiony**: pole było w bloku kroku (`key={step.id}`) i przejście kroku je czyściło — bot wypełniający DOM przechodził (zlecenie ZL-2026-20078 w kopii, oznaczone w uwagach). Po przeniesieniu poza blok: 2× 400 ogólna odmowa (z cichą ponowną próbą), log `odmowa: honeypot (ip#…)`, nic nie powstaje |
| Poprawiony błąd pola | baner nad formularzem nie znikał po poprawieniu pola — naprawione (gaśnie razem z komunikatem pola) |
| **5a** R8 w publicznym | front: „Data rozpoczęcia usługi: najwcześniej 31.10.2026 (maks. 30 dni wstecz). Wcześniejszy start opisz w uwagach — ustali go biuro.”; serwer ta sama reguła (`publicIntakeError`, data dd.mm.rrrr) — test I10/P, 60 dni wstecz → 400 `PUBLIC_DATE_OUT_OF_RANGE` |
| **5b** formularz z szansy, 390 px, odmowa wygrania niebędąca błędem danych | szansa #63, abonament 450,5 ≠ oferta: `POST /leads/63/win` (dryRun) 403 `CHANGES_NEED_OBJECTS_EDIT` → podsumowanie mówi wprost, że zlecenie zostanie zapisane i powiązane, a etap się nie zmieni; „Wyślij” → `POST /orders` 201 ZL-2026-49351, ekran potwierdzenia z tym samym wyjaśnieniem. Działa |
| **5c** H3 prefill tylko z ofert do wybrania | w kopii utworzona rodzina przy szansie #54: OF/2026/11/090 (wysłana) i OF/2026/11/090-w2 (wysłana, nowsza). `GET /leads/54/order-prefill` → lista ofert tylko `[756 = -w2]`, domyślna -w2; baner formularza „Kwoty i warunki z oferty: oferta OF/2026/11/090-w2”. Zastąpiona wersja nie jest proponowana. Działa |

Zrzuty: `scratchpad/publiczny/shots/` (firma-0…5, osoba-0…5, spam-odmowa, biuro-lista, biuro-karta-firma/osoba,
fx-r4b390-summary/done, h3-oferty).

## Testy

- `scripts/test-public-order-form.ts` — 44 asercje (P1 start/klauzula, P2 pola wewnętrzne ignorowane, P3 oznaczenie +
  RODO, P4 antyspam ×10 + log bez PII, P5 poprawka tym samym znacznikiem/deduplikacja, P6 zgoda, P7 limity i XFF,
  P8 osoba prywatna, P9 karta/mail bez „0 zł”, P10 rozmiar). **Bez poprawki** (kopia `src/` z `public.ts`,
  `orders.ts` i `PublicOrderForm.tsx` z HEAD): **34 FAIL / 10 OK** (przechodzą tylko asercje o zachowaniu, które już
  było poprawne). Z poprawką: 0 FAIL.
- `test-order-intake-expansion.ts`: wywołania publiczne dostają znacznik i zgodę. A1/R6 (parser kwot) przeniesione na
  formularz wewnętrzny (`POST /orders`) — te same wejścia i oczekiwania, bo publiczny już kwot nie przyjmuje; nowa
  asercja D3: publiczny z kwotami w body → 201, w zleceniu puste. A8 (adres z wykazu, mail do faktur) bez zmian.
- `test-bughunt-11-b.ts` I10: GI w `objectServices` z body → teraz ignorowane (obiekt tylko z okresem kamer) zamiast
  400; daty wstecz → 400 jak było.
- `test-lead-order.ts`: publiczny z podrzuconym `leadId`/`salespersonId` — znacznik + zgoda, asercje bez zmian.
- `test-maintenance.ts` (POST `{}` w trybie serwisowym → 503) — bez zmian, tryb serwisowy działa przed trasą.

## Otwarte

- **Osoby prywatne** jako zlecenie bez kontrahenta/obiektu — decyzja właściciela, czy tak zostaje (kartoteka
  kontrahentów wymaga NIP-u; szansa tylko dla firm).
- Zgoda RODO i znacznik „od klienta” żyją w dzienniku zlecenia — nie ma osobnej kolumny ani filtra „tylko od
  klientów” na liście (wymagałoby migracji).
- ~~Zużyte znaczniki tylko w pamięci~~ — od retestu P9 trwale w dzienniku zlecenia (skrót znacznika).
- Brak automatycznego usuwania danych po 12 miesiącach (deklaracja w klauzuli).
- (runda 2) `findPossibleDuplicate` skanuje tabelę `orders` (brak indeksu na `payer_nip`/`created_at`) — przy tysiącach
  zleceń to ułamki ms; przy setkach tysięcy dodać w przyszłej migracji `CREATE INDEX orders_payer_nip_created_idx ON
  orders(payer_nip, created_at)`.
