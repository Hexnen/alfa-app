# Retest napraw ankiety zlecenia — 2026-11-28 (adwersarz)

Zakres: naprawy A1–A17 i koszyk z `docs/ANKIETA-ZLECENIA-TEST-I-AUDYT.md` (sekcja „Naprawy”), niezacommitowane drzewo robocze. Kod aplikacji i `scripts/` nie były zmieniane.

**Werdykt: najpierw naprawić R1 i R2 (oba przy szkicu, A2 działa tylko częściowo), potem commit.** R3–R5 można zostawić na osobną paczkę, jeśli właściciel przyjmie je jako znane ograniczenia ścieżki wygranej.

## 0. Środowisko

- Kopia bazy `scratchpad/ankieta/db` przeniesiona do `scratchpad/ankieta-retest/db`. Przed startem sprawdziłem: `mail.send_enabled=false`, SMTP na 127.0.0.1:1 bez hasła, `cma_mail_settings` z wyłączonym importem, wysyłką i podjazdami, `push_subscriptions` puste, brak `VAPID_*`. Mail nie wyszedł. Bazy dev nie ruszałem.
- Backend kopii na :4081 (`ALFA_DB_PATH`), proxy :4082 (front z dev :4000, `/api` na :4081). Chromium z Playwrighta, `locale pl-PL`. Na koniec ubite po PID: backend, proxy i przeglądarki z tej sesji.
- Konta: admin (2), `ank_handlowiec` (308, edycja szans, bez Obiektów), `ank_bezzlecen` (309), `ank_view` (310), nowe `rt_hview` (311: zlecenia edycja, `handlowy/leady` podgląd, `handlowy/wszystkie`).
- Dane testowe w kopii: szanse #51 (nowy klient + V-Tools 1850,50 / 12 500 / 36 mies. / 8 kam.), #58 (jej bliźniak do porównania ścieżek), #52 (dwa warianty V-Tools), #53 (rozbudowa AGROBEX 1215 + V-Tools), #54 (bez oferty), #55 (kosz), #56 (przegrana), #59 (rozbudowa Glok 1218 + V-Tools).
- Skrypty klikające i API: `scratchpad/ankieta-retest/js/` (`s1` liczby wewn., `s2` edycja zlecenia, `s3` publiczny, `s4` z szansy, `s5`/`s5d` szkice, `s6` rozszerzenie z szansy, `s7` A3/A16, `p1–p3` API). Zrzuty w `scratchpad/ankieta-retest/shots/`.

## 1. Retest A1–A17

| # | Wynik | Dowód |
|---|---|---|
| A1 liczby | **naprawione** (jeden przypadek brzegowy, R6) | Wewn. (handlowiec, 1440): abonament „1 234,56” z NBSP → `monthly_amount=1234.56`, obiekt `monthly_zdw=1234.56`, dzierżawa „99,9” → 99.9, kamery 8, megafony 2 (ZL-2026-60234). Macierz w polach kwota/kamery/miesiące: „1,5”, „1.5”, „1 234,56”, NBSP, „12 zł”, tabulator → OK; „1.234,56”, „1,234.56”, „abc”, „1e3”, „-5” → błąd przy polu; ułamek w kamerach/miesiącach → „Podaj liczbę całkowitą”. Edycja istniejącego zlecenia (`OrderForm`): pole pokazuje „1850,5”, zapis bez zmian nie rusza wartości, „1,5” → 1.5, „2,5” megafonów → błąd, „2 000,10” → 2000.1. Dialog „Nowe zlecenie”: „1.234,56” i „abc” → błąd. Publiczny 1440/390: „1 234,56” → 1234.56, „0,5” → 0.5. API publiczne wprost: „1,5” jako tekst → 1.5, „1 234,56” → 1234.56, „abc”/„1.234,56”/`true`/„1e3” → 400, 1e15 → 400 (maks. 1 000 000), −5 → 400, kamery 2.5 → 400, „3” → 3. Wyjątek: R6 („1.500” = 1,5 zł) |
| A2 szkic z innej szansy | **częściowo** | Działa: szansa 52 → 54 pyta, „Zacznij od nowa” daje czyste dane 54. Szkic z szansy → wejście bez szansy pyta. Nie działa: „Wczytaj szkic” przy ręcznym szkicu i tak dociąga dane szansy (R1). Dwie karty omijają pytanie (R2). Szkic poprzedniego użytkownika widzi następny (R7) |
| A3 tryb po zapisie | **naprawione** | Po zapisie rozszerzenia z szansy (#53) i po wygranej (#51): formularz pusty, tryb „Nowy obiekt”, oba klucze `localStorage` puste. Admin po wcześniejszych zapisach: `[null,null]` |
| A4 wygrana z formularza | **naprawione w głównej ścieżce**, z zastrzeżeniami R3–R5 | #51 (handlowiec, podwójne kliknięcie „Wyślij”): dokładnie jeden `POST /leads/51/win` 201, szansa `wygrany`, V-Tools `accepted`, zlecenie powiązane. Ponowienie `win` → 409 „Szansa ma już zlecenie ZL-…”. **Porównanie pole po polu** zlecenia z wygranej (#51) i ze starej ścieżki `POST /orders` (#58, konto bez edycji szans, te same dane): wszystkie kolumny `orders` identyczne poza numerem, NIP/nazwą, nr oferty i datami. Uwagi bez zdublowanej linii wdrożenia, megafony 2, internet Tak, kamery 8, daty, mail do faktur i kontakt się zgadzają. Różnice poza zleceniem (stara ścieżka): obiekt bez `salesperson_id`, kontakt nie przeniesiony do kontrahenta, kontrahent bez telefonu. Bramki: konto bez edycji szans → stara ścieżka z jasnym komunikatem w banerze, na podsumowaniu i na ekranie potwierdzenia. Przegrana (#56) → baner „NIE zmieni etapu — Szansa jest przegrana”. Kosz (#55) → prefill 404. Bramka WIN_MISSING (#54, 390 px) → powrót do kroku „Zakres”, pole podświetlone, dane zostają (ale R4). Rozszerzenie z szansy (#53, handlowiec bez Obiektów, test, którego wykonawca nie miał): 201, `kind=zmiana`, `service_changes` 2→6 kamer, +GI, ZDW 1495→2100. Obiekt 1215 w kartotece bez zmian. Pojawia się ostrzeżenie A11 o ZL-2026-78202 |
| A5 prefill | **naprawione** (wybór wariantu: R3) | #51: 1850,5, 8 kamer, 36 mies., VT/…9001, linia wdrożenia w uwagach. #53: 2100, 6 kamer, 36 mies., GI. #54 (bez oferty): kwota z szacunku 640. #52 (warianty): bierze najnowszy wariant B, a A po wygranej → `rejected` (R3). Oferty zastąpionej (CRM) nie testowałem — w kopii nie ma rodziny ofert CRM z szansą |
| A6 adres / pinezka | **naprawione** | Publiczny 1440/390: adres wpisany ręcznie, potem przesunięta pinezka → „Adres z pinezki: ul. Królewska 19, Lublin — w formularzu jest …” z wyborem. „Zostaw mój” → do obiektu trafia ręczny adres i nowe współrzędne. Wewn. z szansy: adres szansy „ul. Testowa 7” zostaje po ustawieniu pinezki. Adres „Rynek bez numeru” przyjęty |
| A7 | nie ruszane (D4) | zgodnie z deklaracją |
| A8 kontrahent | **naprawione**, ale R5 | Bez szansy: `contractors.email` = mail do faktur. Z szansy bez adresu siedziby kontrahent dostaje adres OBIEKTU, a formularz podpisuje go „Siedziba z wykazu VAT” (R5) |
| A9 walidacja w kroku | **naprawione** | Telefon „+49 (30) 1234-5678”, „+420 601 123 456”, e-maile z plusem, `.co.uk`, nazwa 165 znaków, adres bez numeru → bez fałszywych blokad. Złe liczby i e-mail → błąd przy polu, bez przejścia dalej. Błąd serwera (WIN_MISSING) → skok do kroku i pola. Ograniczenie: zagranicznego NIP-u nie da się podać (tak było i jest też w backendzie) |
| A10 kwoty przy rozszerzeniu | **naprawione** | Handlowiec bez Obiektów, #53: „Obecnie (z szansy): abonament 1495,00 zł · kamery 2” (zrzut `s6-53-handl-scope.png`) |
| A11 | **naprawione** | Ostrzeżenie o ZL-2026-78202 na ekranie potwierdzenia. Fałszywego alarmu nie było (zapytanie bierze tylko `service_changes` niewprowadzone i niewycofane) |
| A12 | **naprawione** w wewnętrznym, R8 w publicznym | Wewn.: ostrzeżenie, bez blokady (test wykonawcy i kod). Publiczny: patrz R8 |
| A13 | **naprawione** | `objectInstallationType` w payloadzie, prefill go ustawia |
| A14 | **naprawione** | Instrukcja nad mapą (`zdw-location-help` / `intake-location-help`), pole z `aria-label` |
| A15 | **naprawione** | Ostrzeżenie idzie tylko do formularza wewnętrznego. Publiczna odpowiedź to tylko `orderNumber` — nazwa z kartoteki nie wycieka anonimowi |
| A16 | **naprawione** (w zakresie testu) | 12 szybkich „Wstecz/Dalej” przez „Lokalizację” (s7) — brak `pageerror` |
| A17 | nie ruszane (D3) | — |

Koszyk: nagłówek (U1) w obu formularzach — jest. Podsumowanie z „Zmień” (U2) — jest i przenosi do kroku. Ekran potwierdzenia: „Podgląd maila do klienta” i „Otwórz zlecenie” (U10) — są. Etykiety „Od / Do (puste = trwa) / Kamer” (U8) — są (zrzut 390). Instrukcja lokalizacji (U4) — jest. U12: plakietka `v1.26.2` dalej nachodzi na formularz przy 1440 (otwarte, zgodnie z deklaracją).

## 2. Nowe błędy

**R1 (wysoka) — „Wczytaj szkic” przy szkicu ręcznym i tak wlewa dane innej szansy (A2 omija się sam).**
Kroki: `/orders/formularz` bez szansy, wpisz „Ręczny Wpis” i telefon. Otwórz `?leadId=54`, pojawia się pytanie, kliknij „Wczytaj szkic”.
Wynik (s5d): adres traci `leadId`, ale baner pokazuje „Zlecenie z szansy: RT Bez oferty”. Puste pola wypełniają się danymi szansy 54: e-mail zlecającego `olek@bezoferty.pl`, NIP, nazwa płatnika, mail do faktur. Powstaje dokładnie ta mieszanka danych dwóch klientów, przed którą miało chronić pytanie.
Przyczyna: `keepDraft` (`OrderIntakeForm.tsx:972`) w jednym przebiegu czyści `draftConflict` i woła `setSearchParams` bez `leadId`. Efekt prefillu (`:901–909`) odpala się po `draftConflict=null`, zanim router zdejmie `leadId` z adresu, więc woła `loadPrefill(54)`.
Naprawa: w `keepDraft` przy szkicu bez szansy ustawić blokadę prefillu (np. `prefilledFor.current = <leadId z URL>`) przed zdjęciem konfliktu. Dodać test: szkic ręczny → `?leadId=X` → „Wczytaj szkic” → zero pól z X i brak banera.

**R2 (średnia) — dwie karty: pytanie A2 nie pojawia się i szkic klienta A wraca pod szansą B.**
Kroki: karta 1 `?leadId=52`, karta 2 `?leadId=54` → „Zacznij od nowa”. W karcie 1 zmień dowolne pole. Odśwież kartę 2.
Wynik (s5): karta 2 bez pytania, baner „Zlecenie z szansy: RT Bez oferty”, w polach Ewa Wariant / `ewa@warianty.pl` z szansy 52. Wysłanie z tej karty idzie po starej ścieżce („NIP inny niż w szansie”), czyli zlecenie z danymi klienta A powiązane z szansą B.
Przyczyna: pola (`orderIntakeDraft`) zapisują się przy każdej zmianie, a kontekst (`orderIntakeExpandDraft.lead`) tylko przy zmianie trybu lub szansy (`:461–475`). Dwie karty rozjeżdżają te klucze.
Naprawa: trzymać `lead` w tym samym kluczu co pola (jeden zapis), albo zapisywać kontekst w efekcie zależnym od `form`. Opcjonalnie nasłuch `storage`.

**R3 (średnia) — szansa z kilkoma wariantami oferty: formularz sam wybiera wariant, pozostałe odrzuca.**
Kroki: #52 z wariantami V-Tools A (1000) i B (1500) → `?leadId=52` → wyślij.
Wynik: wygrywa B (wybór domyślny `pickLeadOffer`), A dostaje `rejected`. W formularzu nie ma wyboru oferty, a baner pokazuje tylko B. Jeśli klient kupił A, handlowiec poprawi kwoty ręcznie, ale zaakceptowana zostanie B, a nowy obiekt dostanie kwoty A bez kontroli „inne niż oferta”.
Miejsce: `OrderIntakeForm.tsx:1360` (`offerId: leadOffer.id`), `src/routes/leads.ts:3049–3060`.
Naprawa: gdy szansa ma więcej niż jedną ofertę możliwą do wygrania, pokazać wybór oferty w banerze (prefill z `offerChoice`) albo kierować do arkusza wygranej.

**R4 (średnia) — wygrana z formularza ma ostrzejsze wymagania niż kroki formularza, a wychodzą one dopiero po „Wyślij”.**
- (a) #54 bez oferty: wszystkie 9 kroków przechodzą, podsumowanie też, a po „Wyślij” jest 400 WIN_MISSING „liczba kamer, długość umowy”. Formularz wraca do „Zakresu” z podświetlonym polem, dane zostają. Stara ścieżka zapisałaby to zlecenie.
- (b) #59 rozbudowa z ofertą, handlowiec zmienia abonament (450,5 zamiast 400): 403 `CHANGES_NEED_OBJECTS_EDIT` „Warunki inne niż w wybranej ofercie … zatwierdza biuro”. Komunikat jest tylko u góry, bez pola. Formularz nie daje innej drogi (zapisu bez wygranej), choć przed naprawą to samo zlecenie przechodziło przez `POST /orders`. Handlowiec utyka, dopóki nie wróci do kwoty z oferty.
Miejsce: `OrderIntakeForm.tsx:1061–1075` (`winTarget`), `validateIntakeStep`; `src/routes/leads.ts:3590–3680`.
Naprawa: (a) przy ścieżce wygranej dołożyć do kroku „Zakres” wymagane pola bramki (prefill może zwrócić `missing` z `winGate`). (b) Pokazać przy polu kwoty „inna niż w ofercie — zatwierdzi biuro” jeszcze przed wysłaniem albo dać jawny wybór „zapisz zlecenie bez zamykania szansy”. To decyzja właściciela.

**R5 (niska) — kontrahent z szansy bez adresu siedziby dostaje adres obiektu, opisany jako „Siedziba z wykazu VAT”.**
#51 i #58: `contractors.address = 'ul. Testowa 7', Radom` (to adres obiektu z szansy). Formularz pokazuje „Siedziba z wykazu VAT: ul. Testowa 7, Radom”. Źródło: `pickVal("contractorAddress", [lead.prospectAddress], [lead.address])` (`src/routes/leads.ts:3246`), prefill to przenosi (`:2158`), a etykieta w `OrderIntakeForm.tsx:2093` przypisuje mu pochodzenie z wykazu. Przez nową A8 trafia to teraz także do starej ścieżki.
Naprawa: w prefillu formularza brać tylko `prospectAddress/PostalCode/City`, bez fallbacku na adres obiektu, albo zmienić etykietę na „z szansy”.

**R6 (niska) — „1.500” w kwocie zapisuje się jako 1,50 zł.**
Kropka jako separator tysięcy („1.500 zł”) przechodzi bez ostrzeżenia jako ułamek (kwoty). W polach liczb całkowitych jest blokowana. Parser `normalizeNumText` (kadry/oferty — wspólny).
Naprawa: ostrzeżenie przy polu kwoty dla wzorca `^\d{1,3}\.\d{3}$` („czy chodziło o 1500?”).

**R7 (niska) — szkic formularza przeżywa wylogowanie: następny użytkownik w tej samej przeglądarce dostaje cudze dane.**
Kroki: handlowiec otwiera `?leadId=52`, wylogowanie i logowanie jako admin, `/orders/formularz`.
Wynik: pytanie „Masz niedokończony szkic dla szansy „RT Warianty””, a „Wczytaj szkic” wczytuje osobę i dane klienta handlowca. `logout` (`frontend/src/auth/AuthProvider.tsx:138`) nie czyści `orderIntakeDraft`/`orderIntakeExpandDraft`. Błąd był już przed naprawą, ale pytanie A2 teraz pokazuje go wprost.
Naprawa: czyścić klucze szkicu przy wylogowaniu albo zapisywać id użytkownika w szkicu.

**R8 (niska) — formularz publiczny: data startu ponad 30 dni wstecz to „ostrzeżenie”, a serwer ją odrzuca, z datą w ISO.**
Kroki: publiczny, start usługi dziś −40 dni.
Wynik: pod polem „ponad 30 dni wstecz … Sprawdź, czy to nie pomyłka”, krok i podsumowanie przechodzą. „Wyślij” → 400 „Data rozpoczęcia usługi: najwcześniej 2026-10-29 (maks. 30 dni wstecz)”. Formularz wraca do pola, więc nic nie przepada, ale ostrzeżenie mówi co innego niż reguła, a data jest w ISO.
Miejsce: `PublicOrderForm.tsx:887` (`startDateWarning`), `src/routes/public.ts:93–103`.
Naprawa: w publicznym `validateStep` zrobić z tego błąd z limitem 30 dni (lustro `PUBLIC_START_MAX_DAYS_BACK`), datę w komunikacie podać jako dd.mm.rrrr.

**R9 (niska) — stara ścieżka przypina zlecenie do szansy przegranej.**
`POST /orders` z `leadId=56` (przegrana) → 201, `leads.order_id=461`, etap `przegrany`. Formularz uprzedza („NIE zmieni etapu — Szansa jest przegrana”), ale zapis przechodzi. Karta szansy pokaże przegraną ze zleceniem. Zachowanie sprzed naprawy.
Naprawa: przy szansie przegranej formularz nie powinien wiązać zlecenia, albo powinien wymagać przywrócenia szansy.

Liczba: krytyczne 0, wysokie 1 (R1), średnie 3 (R2–R4), niskie 5 (R5–R9).

## 3. Hipotezy (niepotwierdzone)

- H1: utrata odpowiedzi `POST /leads/:id/win` (sieć) przy udanym zapisie → ponowne „Wyślij” daje 409 „Szansa ma już zlecenie ZL-…”, a formularz zostaje wypełniony. Nie ma duplikatu, ale użytkownik nie trafi do zlecenia jednym kliknięciem. Potwierdzone tylko przez API (409), bez symulacji zerwania w przeglądarce.
- H2: limit publicznego formularza liczy IP z ostatniego elementu `X-Forwarded-For`. Bez proxy, które dopisuje adres, nagłówek pozwala obejść limit (w teście omijałem go bez trudu). Za Traefikiem w Dokploy ostatni element dopisuje proxy, więc na produkcji raczej nie działa. Do sprawdzenia przy D3/A17.
- H3: oferta CRM zastąpiona w rodzinie — prefill używa `winOfferOptions` (zastąpiona nie jest „selectable”), więc powinna zostać pominięta. Nie przeklikane, bo w kopii brak takiej rodziny przy szansie.

## 4. Czyste

- Publiczne endpointy bez logowania: `/objects/catalog`, `/contractors/catalog`, `/leads/*/order-prefill`, `/leads/pick`, `/leads/nip-check` → 401. `/public/company-lookup` zwraca tylko dane z wykazu MF. Odpowiedź `/public/order-intake` to tylko numer. Pola wewnętrzne (`monthlyGi`, `status`, `leadId`, `salespersonId`) w publicznym zgłoszeniu są ignorowane.
- Uprawnienia: bez Zleceń → `POST /orders` 403, prefill cudzej szansy 404. Tylko podgląd → `POST /leads/:id/win` 403. Handlowiec z podglądem szans → `win` 403, formularz sam przechodzi na starą ścieżkę z komunikatem.
- 390 i 768: publiczny 390 i 1440 oraz wewnętrzny z szansą przy 390 (#52 wygrana, #54 bramka) bez przewijania poziomego (`scrollWidth = szerokość`). W konsoli brak błędów aplikacji.
- Walidacja nie blokuje poprawnych danych: zagraniczne telefony, e-maile z plusem i domeną `.co.uk`/`.cz`, adres bez numeru, długie nazwy (≤ 200).
- Podwójne kliknięcie „Wyślij” (wygrana) → jedno żądanie, jedno zlecenie.
- `ObjectServicesEditor`: kamery tekstem, ułamek i śmieci blokują krok.

## 5. Regresja i zmiana w teście I4-6

`MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts`: test-order-intake-expansion, test-order-mail, test-lead-order, test-pipeline-faza0-orders, test-leads, test-pipeline-faza3, test-bughunt-11-a, test-bughunt-11-a2 — **wszystkie OK** (logi `scratchpad/ankieta-retest/reg-*.log`).

Zmiana w `scripts/test-bughunt-11-a2.ts` (I4-6) jest **uczciwa**. Krok e1 tego samego testu celowo zostawia na obiekcie niewprowadzone zlecenie, więc e2 musi dostać nowe ostrzeżenie A11. Filtr usuwa tylko ten jeden tekst („niewprowadzone do kartoteki zlecenie”), a sens asercji (brak ostrzeżeń o linii GI / ujemnym ZDW) zostaje. Drobiazg: wzorzec nie złapie liczby mnogiej „zlecenia”, gdyby e1 kiedyś tworzył dwa zlecenia. Wtedy test zgłosi błąd, a nie zamaskuje problemu, więc to bezpieczne.

## 6. Naprawy (runda 2, 2026-11-28)

Wszystko odtworzone najpierw na kopii bazy (backend 4085, proxy 4086, scratchpad `ankieta-fix2`), potem naprawione i przeklikane ponownie.

| # | Status | Co zmienione |
|---|---|---|
| R1/R2/R7 | naprawione | Szkic to jeden rekord `{v:2, userId, leadId, mode, step, data, savedAt}` pod kluczem `orderIntakeDraft:v2:u<id>:<lead<id>\|bez-szansy>`. „Wczytaj szkic” wczytuje WYŁĄCZNIE szkic (bez prefillu innej szansy, URL wraca do kontekstu szkicu), „Zacznij od nowa” usuwa szkic i robi prefill. Kontekst zmienia się tylko w handlerach; odpowiedź prefillu dla innej szansy jest odrzucana (`ctxLeadRef`). Stare klucze (`orderIntakeDraft`, `orderIntakeExpandDraft`) i rekordy innego użytkownika/szansy są kasowane. Wylogowanie usuwa wszystkie klucze `orderIntake*` (`AuthProvider.logout`). |
| R3 | naprawione | `GET /leads/:id/order-prefill` zwraca `offers` (te same, co arkusz wygranej — `winOfferOptions`, selectable) i `selectedOfferId` (domyślnie `chosenOffer`); `?offerId=` buduje prefill z tej oferty (oferta spoza szansy → 400). W kroku „Zakres” i w podsumowaniu „Zlecenie wg oferty” (select), zmiana pyta „Podmienić kwoty na wartości z oferty X?” (Podmień / Zostaw moje / Anuluj). Do `/win` idzie wybrana oferta; podsumowanie mówi, że pozostałe zostaną odrzucone. |
| R4a | naprawione | `POST /leads/:id/win` z `dryRun: true` — pełna walidacja bez transakcji. Na podsumowaniu próba (debounce) pokazuje braki bramki z „Zmień” (skok do kroku + fokus + bursztynowa notka przy polu, ramka w kroku) i przycisk „Zapisz zlecenie bez zamykania szansy” (stara ścieżka). |
| R4b | naprawione | Odmowy niebędące błędem danych (403 `CHANGES_NEED_OBJECTS_EDIT`, brak uprawnienia itd.) → formularz sam zapisuje `POST /orders` z `leadId`; ekran potwierdzenia mówi, że szansa nie zmieniła etapu, dlaczego i co zrobić. |
| R5 | naprawione | Siedziba kontrahenta w prefillu tylko z `prospectAddress/City/PostalCode` (wykaz VAT), nigdy z adresu obiektu. Etykieta „Siedziba z wykazu VAT” tylko po pobraniu z wykazu; dane z szansy → „Siedziba z danych klienta w szansie”. |
| R6 | naprawione (formularz) | `numberField`: w polach kwot „1.500” (1–3 cyfry, kropka, dokładnie 3 cyfry) → „Niejednoznaczne „1.500” — wpisz 1500 albo 1,50”; 1.5/1.50/1,5 przechodzą. Prefill kwot w formacie polskim (`1500,5`). **Otwarte:** `fieldToNum` w Ofertach (`kadry/shared`) ma ten sam problem („1.500” → 1,5) — nie ruszane (granica zespołu); publiczny backend (`parseNumber`) też przyjmuje „1.500”. |
| R8 | naprawione | Front publiczny blokuje krok „Terminy” tą samą regułą co serwer (maks. 30 dni wstecz), serwer podaje daty jako dd.mm.rrrr (`plDate`). |
| R9 | naprawione | `createOrderFromInput`: szansa przegrana → 409 `LEAD_LOST` („wznów ją… albo zapisz bez powiązania”), w koszu → 409 `LEAD_DELETED` (dotąd 400). Formularz pokazuje ramkę z „Wznów szansę (karta szansy)” i „Zapisz bez powiązania z szansą”. |
| H1 | potwierdzone, naprawione | Druga wygrana → 409 `LEAD_HAS_ORDER` z `orderId`/`orderNumber`; formularz pokazuje komunikat z przyciskiem „Otwórz zlecenie”. Bez duplikatu. |
| H2 | bez zmian | Ostatni element `X-Forwarded-For` to założenie pod Traefika (dokłada adres na koniec); lookup ma też globalny sufit. Bez proxy limit da się obejść — kwestia konfiguracji wdrożenia. |
| H3 | wynika z kodu | Lista ofert w prefillu = `winOfferOptions` (tylko selectable), więc oferta zastąpiona w rodzinie nie trafia na listę. Nie przeklikane (brak rodziny w kopii). |
| U12 | naprawione | Znaczek wersji (`app-version-badge`) ukryty na `/orders/formularz*`; na innych stronach bez zmian. |

**Testy (nowe, w `scripts/test-lead-order.ts`, blok „RETEST ANKIETY”):** R3 (lista ofert, domyślna, `?offerId=`, oferta obca → 400, wygrana wybraną A → A accepted / B rejected, kwota i nr z A), R4 (`dryRun` OK bez zapisu; braki → 400 `WIN_MISSING` z polami; stara ścieżka z tymi samymi brakami → 201, etap bez zmian), H1, R5 (z/bez siedziby prospekta), R9 (`LEAD_LOST`, nic nie powstaje), E2E rozszerzenia obiektu z kartoteki przez ścieżkę wygranej (kwota inna niż oferta → `dryRun` 403 bez zapisu; zgodna → 201, zlecenie `zmiana` na tym obiekcie, „było→będzie” kamery 2→4, ZDW 700, obiekt i okresy usług nienadpisane). Zmieniona asercja: usunięta szansa 400 → 409 `LEAD_DELETED`. W `scripts/test-order-intake-expansion.ts`: R8 (komunikat dd.mm.rrrr).
**Dowód, że testy łapią błąd:** kopia drzewa `src/` z cofniętymi poprawkami (leads.ts, orders.ts, public.ts) w scratchpadzie (`ankieta-fix2/prefix`) — `test-lead-order` 19 FAIL (R3, `dryRun`, H1 409 z numerem, R5 bez siedziby, R9, R4b/E2E wygranej; przechodzą tylko asercje opisujące zachowanie, które już było poprawne — stara ścieżka z brakami, siedziba prospekta, brak duplikatu, nienadpisany obiekt), `test-order-intake-expansion` 1 FAIL (R8: „najwcześniej 2026-10-29”). Na kodzie z poprawkami: 0 FAIL.

**Regresja (kopia bazy, `MF_OFFLINE=1`):** test-order-intake-expansion 59, test-order-mail 105, test-lead-order 126, test-pipeline-faza0-orders 67, test-leads 151, test-lead-external-offer 107, test-pipeline-faza3 196, test-bughunt-11-a 57, -a2 27, -b 59, -k 42, -l 102 — wszystkie OK. `tsc` backend i frontend czyste, eslint zmienionych plików czysty.

**Przeklikane po naprawie (kopia bazy):** R1 (szkic ręczny → `?leadId=54` → „Wczytaj szkic”: dane szkicu, bez danych szansy, URL bez `leadId`), R2 (dwie karty: #52 i #54 mają osobne szkice, odświeżenie każdej karty wraca do swojej szansy), R7 (admin nie widzi szkicu handlowca ani jego telefonu; wylogowanie czyści wszystkie klucze), R3 (szansa #61: wybór VT/A zamiast domyślnej VT/B, podmiana kwot 1500,5 → 1000; w bazie A accepted, B rejected, zlecenie 1000/4 kamery/24 mies.), R4a (#62 przy 390 px: lista braków, „Zmień” → pole z notką, zapis bez zamykania szansy), R4b (#59, 450,5 zł: automatyczny zapis starą ścieżką, zlecenie `zmiana` 450,5, szansa w etapie „nowy”, czytelne potwierdzenie), R9 (#64: ramka przegranej, „Wyślij” zablokowane z komunikatem, „Zapisz bez powiązania” → zlecenie bez `lead_id`, szansa bez zmian), U12 (1440: znaczek ukryty na formularzu, widoczny na `/orders`). **Nie przeklikane:** R8 w publicznym formularzu (skrypt nie przeszedł kroku „Zakres” — pokryte testem API i `tsc`); R4b przy 390 px.

## Parser kwot — ujednolicenie (2026-11-28)

Reguła R6 („1.500” w KWOCIE = błąd „Niejednoznaczne „1.500” — wpisz 1500 albo 1,50”) przeniesiona z formularza zlecenia do wspólnych miejsc. Dotyczy tylko kropki z dokładnie 3 cyframi po niej, bez przecinka, przy 1–3 cyfrach przed nią (pierwsza nie-zero). „1.5”, „1.50”, „1,5”, „1,500”, „0.125”, „1 234,56” bez zmian; ilości, mnożniki, procenty i stawka VAT bez reguły; liczby JSON (typ number) na backendzie bez reguły.

**Front**
- `frontend/src/lib/ambiguousAmount.ts` (NOWY, bez importów — testowalny ze skryptu): `ambiguousAmountError(text)`, jedyne źródło reguły i komunikatu.
- `offersShared.ts`: `DecimalRules.amount?: boolean`; `parseDecimalField` przy `amount` zwraca błąd R6 (po walidacji składni i zakresu — ta sama kolejność co dawny `numberFieldError`).
- `lib/numberField.ts`: bez własnej kopii — re-eksport `ambiguousAmountError`, `AmountRules = DecimalRules`, `numberFieldError` = sam `parseDecimalField` (zachowanie identyczne).
- `DecimalInput.tsx`: nowy prop `amount` (API bez zmian poza dodaniem). `OfferSectionCard.tsx`: `amount` na koszcie (`offer-item-cost`) i cenie (`offer-item-price`); ilość, rabaty %, miesiące, parametry pakietu — bez.
- `fieldToNum` (kadry/shared) nietknięty — dalej czyta „1.500” jako 1,5 (ilości).

**Backend** (wspólna reguła `ambiguousAmountError(raw, label)` w `src/lib/money.ts`, tylko dla stringów)
- `parseMoney` (magazyn: ceny towaru/źródeł/pozycji dokumentu; cennik; usługi): domyślnie stosuje regułę; `{ amount: false }` dla stawki VAT źródła sklepowego.
- `parseNumber` (`src/lib/validate.ts`): nowa opcja `amount`; włączona dla abonamentu, dzierżawy, GI, OFI w `src/services/orders.ts` (publiczny `/public/order-intake` i `POST/PUT /orders`) oraz GI/OFI w `src/routes/orders.ts`.
- `src/routes/offers.ts`: `amountNum()` (= `num()` + R6) dla ceny/kosztu pozycji i `unitPriceOverride` pakietu; `qtyNum`/`pct` bez zmian.
- Komunikat: `<pole>: niejednoznaczne „1.500” — wpisz 1500 albo 1,50` (w `parseNumber`: `Pole „Abonament miesięczny”: …`).

**Testy** (każda nowa asercja pada z wyłączoną regułą — sprawdzone podmianą regexu na `/(?!)/`): `test-offers` (R6 backend: PUT/POST cena „1.500”/„12.000” → 400, ilość „1.500” → 1,5; R6 front: funkcja + źródła `parseDecimalField`/`OfferSectionCard`/`numberField`), `test-order-intake-expansion` (R6a abonament „1.500”, dzierżawa „12.000” → 400; R6b „1.50” i 1.5 → 201), `test-warehouse-pricing`, `test-services` (cena „1.500” → 400).

**Inwentarz parserów liczb** (✔ = bez pułapki lub naprawione; ⚠ = pułapka „1.500”→1,5, tylko zgłoszone)
- ✔ front: `parseDecimalField`/`DecimalInput` (oferty, z `amount`), `numberField`/`DecimalField` (zlecenie), `fieldToNum` (Kadry — dla ilości poprawne), `WarehouseItemForm`/`ServiceForm` `parseMoney` (wysyłają STRING → łapie backend `parseMoney`), filtr kwot w `Oferty.tsx` (filtr, nie zapis).
- ✔ backend: `parseMoney` (magazyn/cennik/usługi), `parseNumber` z `amount` (zlecenia), `num`→`amountNum` (oferty).
- ⚠ front (zapis): `LeadWinSheet`/`LeadDialog`/`ServiceChangesTable` `numOrNull` (parseFloat — dodatkowo „1 234”→1), `LeadExternalOffer.parseNum`, `QuoteForm.num` (parseFloat), `interventions/helpers.ts` (kwoty GI), `KadryForms`/`PayrollTab`/`PasteAmountsDialog` (kwoty płac przez `fieldToNum`), `CompanyForm`, `Spolki`, `Salespeople`, `Templates`, `Contracts`, `Objects`/`ObjectForm`/`Contractors` (filtry i pola kwot przez parseFloat), `AdminCompany` (`type=number` + parseFloat — stawki), `technik/lib/protocol.ts`, `lib/api.ts:9042`.
- ⚠ front (tylko filtry list, parseFloat): `Uslugi.tsx`, `Warehouse.tsx`, `Monitoring.tsx`, `Technical.tsx`, `AdminCatalogSeed.parsePct` (procent — pułapki brak w praktyce).
- ⚠ backend: `objects.ts parseMoneyOrNull` (abonament obiektu, `Number(replace)` — też przyjmuje „0x10”), `intervention-groups.ts parseAmount`, `contracts.ts` „Wartość umowy” (`parseNumber` bez `amount` — wystarczy dopisać flagę), `hr.ts` (`DECIMAL_RE`, kwoty płac), `leads.ts:2731 num` (Number bez przecinka — „1,5” → NaN), `offers.ts num()` dla pozostałych pól (`Number(replace)` przyjmuje też „0x10”, „1e3”).
- n/d: parsery współrzędnych/odległości (`maps-url.ts`, `public.ts:440`, `LocationPicker`), `shop-import/*` (ceny ze stron sklepów — osobna logika separatorów).
