# Ankieta zlecenia (formularz ZDW) — test i audyt UX (2026-11-28)

Tryb: tylko test i ocena. Kod aplikacji niezmieniony. Stan: `master` @ b053165 (v1.26.2) plus niezacommitowane zmiany innych ekip (karta szansy, moduł ofert).
Oceniane: wewnętrzny `/orders/formularz` (`OrderIntakeForm.tsx` + `lib/orderIntakeSteps.ts`, `OrderTargetScope.tsx`, `lib/orderTargetScope.ts`), publiczny `/formularz/zlecenie` (`PublicOrderForm.tsx`), backend `src/routes/orders.ts`, `src/routes/public.ts`, `src/services/orders.ts`, prefill `GET /leads/:id/order-prefill` (`src/routes/leads.ts`).

**Werdykt: działa z zastrzeżeniami.** Wszystkie ścieżki kończą się zapisem, a dane trafiają do bazy zgodnie z tym, co pokazuje formularz. Są jednak cztery rzeczy, które psują dane po cichu: kwoty z przecinkiem, szkic z innej szansy, tryb rozszerzenia zapamiętany po zapisie i szansa, która po zleceniu zostaje na swoim etapie. Do tego prefill z szansy nie bierze nic z oferty.

## 0. Środowisko

- Kopia `data/alfa.db` (backup API) w `scratchpad/ankieta/db/alfa.db`, migracje na kopii. Bazy dev nie ruszałem.
- W kopii przed startem: `cma_mail_settings` z wyłączonym importem, podjazdami i wysyłką, bez hasła, z hostami 127.0.0.1; `app_settings`: `mail.send_enabled=false`, `mail.smtp_host=127.0.0.1:1`, puste hasło; `push_subscriptions` wyczyszczone; backend uruchomiony bez `VAPID_*`. Podgląd maila potwierdził: „Wysyłka maili jest wyłączona w ustawieniach poczty”. Żaden mail nie wyszedł.
- Backend kopii na :4065 (już zatrzymany), front dev :4000 oglądany przez Playwright (Chromium headless, `locale: pl-PL`) z przekierowaniem `/api` na :4065. Formularz nie wysyła plików, więc przechwytywanie żądań niczego nie psuło.
- Konta w kopii: admin (user 2), handlowiec `ank_handlowiec` (id 308; zlecenia, handlowy, oferty — bez Obiektów; handlowiec id 97), `ank_bezzlecen` (309; bez Zleceń), `ank_view` (310; Zlecenia tylko podgląd).
- Dane testowe w kopii: szansa #49 (nowy klient, oferta V-Tools VT/2026/11/0457: 1850,50 zł/mies., wdrożenie 12 500 zł), szansa #50 (rozbudowa obiektu 1216 „AiTower Asili Kujakowice Górne”, oferta CRM OF/2026/11/002 podpięta w kopii).
- Sieć: wykaz VAT MF działa (`/public/company-lookup` i NIPField zwracają dane). Wyszukiwarka adresów Nominatim odpowiada z tej maszyny „Access denied”, więc adres szukany tekstem nic nie znajduje. Pinezkę ustawiałem współrzędnymi. Odwrotne geokodowanie (adres z pinezki) działa.
- Skrypty klikające: `scratchpad/ankieta/s1…s11.cjs`, zrzuty: `scratchpad/ankieta/shots/`.

## Część 1 — czy działa

### Scenariusze

| # | Scenariusz | Wynik | Potwierdzenie w bazie kopii / uwagi |
|---|---|---|---|
| 1 | Wewnętrzny: nowy klient + nowy obiekt, NIP z wykazu, abonament + montaż (1440/390/768) | **działa z zastrzeżeniem** | ZL-2026-36086: zlecenie, obiekt 1897 `pending`, okresy kamery 8 + wideorecepcja od 15.12, ZDW 1500, dzierżawa 350, 36 mies., nr V-Tools, uwagi. Zastrzeżenia: adres z mapy nadpisał wpisany (A6), kontrahent założony bez danych z wykazu (A8) |
| 2 | Nowy obiekt u istniejącego kontrahenta, podpowiedź duplikatu | **działa** | „Kontrahent o tym NIP już istnieje → Użyj tego” podpina 349. Notka „ma już 2 obiekty”, podpowiedź „Taki obiekt już jest” przy identycznej nazwie, znika po zmianie nazwy. ZL-2026-83345, obiekt 1898 pod 349 |
| 3 | Rozszerzenie usługi na obiekcie z kartoteki | **działa z zastrzeżeniem** | ZL-2026-23568: `kind=zmiana`, `service_changes` = kamery 5→8, ZDW 1775→2200, GI —→400. Obiekt bez zmian do „Wprowadź do kartoteki”. Karta zlecenia pokazuje „było → będzie” z kwotami. Zastrzeżenia: w formularzu podgląd bez kwot, handlowiec bez klucza Obiektów nie zna obecnego abonamentu (A10), drugie rozszerzenie bez ostrzeżenia (A11), tryb zostaje zapamiętany po zapisie (A3) |
| 4 | Sam montaż „bez abonamentu” | **działa z zastrzeżeniem** | ZL-2026-24558 zapisane, ale obiekt dostał aktywną usługę „Kamery” bez kwoty, a „termin rozpoczęcia usługi” był wymagany (A7) |
| 5 | Wejście z szansy (`?leadId=`, wybór w kroku 1) | **działa z zastrzeżeniem** | Prefill osób, płatnika, obiektu i usług działa. Szansa z obiektem otwiera tryb rozszerzenia (#50). Po zapisie przejście na kartę zlecenia, szansa dostaje `order_id`. Ale: oferta ignorowana — brak nr V-Tools i linii wdrożenia, kwota z szacunku szansy (A5); szansa zostaje na etapie „Nowy” (A4); szkic z poprzedniej szansy przechodzi do następnej (A2). Karta szansy nie ma przycisku do formularza (jedyna droga z karty to arkusz wygranej) |
| 6 | Publiczny `/formularz/zlecenie` | **działa z zastrzeżeniem** | ZL-2026-44441: kontrahent po NIP-ie podpięty, obiekt `pending`, okres kamer. Pola wymuszane (`status`, `objectId`, `leadId`) backend ignoruje. Powtórka w ciągu 24 h zwraca ten sam numer. Limit: 11. zgłoszenie z IP → 429. Komunikat „Dziękujemy — zlecenie zostało przyjęte. Numer: …”. Zastrzeżenia: „1,5” → 15 (A1), brak captcha/honeypota (A17) |
| 7 | Błędy i brzegi | **nie działa w części** | Puste wymagane, zły NIP i zły mail do faktur są łapane w kroku. Kwoty z przecinkiem psują liczbę (A1). Telefon „abc”, mail „jan@firma”, nazwa 412 znaków, uwagi 18 000 znaków i „-3 mies.” wychodzą dopiero po ostatnim kroku, po jednym błędzie naraz (A9). Data 2020-01-01 przyjęta bez słowa, 2099 odrzucona (A12). Podwójne kliknięcie „Wyślij” daje 1 POST. Odświeżenie: dane zostają, krok wraca do 1, kwoty „w tym GI/OFI” przepadają. Wstecz w przeglądarce wychodzi z kreatora (kroki nie są w URL), powrót odtwarza szkic od kroku 1 |
| 8 | Telefon 390, tablet 768 | **działa** | Oba formularze da się wypełnić i wysłać (ZL-2026-85511, ZL-2026-48023, publiczny ZL-2026-40923). Nic nie jest zasłonięte, nie ma przewijania poziomego. Na telefonie przełącznik trybu (~150 px) stoi nad każdym krokiem. Edytor okresów to kolumna pól bez etykiet |
| 9 | Uprawnienia | **działa** | Bez „Zlecenia”: strona „Brak dostępu”, `POST /orders` 403. Tylko podgląd: zakładka „Brak uprawnień do tworzenia zleceń”, POST 403. Handlowiec: pełny formularz, szanse tylko swoje (cudza → „Szansa nie istnieje”), kwoty obiektu ukryte |
| 10 | Mail ze zlecenia (podgląd) | **działa** | `GET /orders/:id/mail-preview`: temat, adresat = zlecający, DW = kontakt na obiekcie, treść zgodna z zleceniem (kamery, okresy, kwoty × miesiące, wystawca faktury, mail do faktur, uwagi). Przenosi jednak błędy danych: adres z geokodera (A6), brak wdrożenia (A5). Podgląd jest tylko ikoną na liście zleceń — ekran potwierdzenia o nim nie mówi |

Skrypty (`MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts …`): `test-order-intake-expansion` ✓, `test-order-mail` ✓, `test-lead-order` ✓, `test-pipeline-faza0-orders` ✓ (wszystkie „przeszły na kopii”). Uwaga: pierwszy przebieg z własnym `TMPDIR` padł na kolizji potoku IPC tsx — to środowisko, nie kod.

### Błędy

Waga: krytyczna / wysoka / średnia / niska. Krytycznych brak: każdy z poniższych da się zauważyć przed wysyłką maila do klienta, która jest ręczna.

**A1 (wysoka) — kwota z przecinkiem zapisuje się 10× albo 100× większa (oba formularze).**
Kroki: krok „Zakres” → Abonament: wpisz z klawiatury `1,5`; Dzierżawa: `1 234,56`; Ilość kamer: `2,5`.
Wynik (Chromium, pl-PL): pola pokazują `15`, `123456`, `25`, a zlecenie zapisuje te liczby. Publiczne ZL-2026-44441 ma `monthly_amount=15`, `objects.monthly_zdw=15` (zrzut `s6-390-k7.png`). To ten sam błąd, który właśnie naprawiano w ofertach. Pola `type="number"` zachowują się różnie w zależności od przeglądarki i locale: przecinek bywa wycinany albo pole oddaje `""` i kwota znika bez komunikatu (`num("")` → `undefined`). W publicznym formularzu `inputMode="decimal"` podsuwa na telefonie klawiaturę z przecinkiem.
Miejsce: `frontend/src/components/OrderIntakeForm.tsx:1752–1890` (pola liczbowe), `:81` (`num`), `:485` (`numOrNull`); `frontend/src/pages/PublicOrderForm.tsx:525–590`.
Naprawa: kwoty jako `type="text" inputMode="decimal"` + `parseDecimalField` z `components/offers/offersShared.ts:206` (spacje, przecinek, komunikat przy polu). Kamery i miesiące: `inputMode="numeric"` + walidacja liczby całkowitej ≥ 0. Backend (`parseNumber`) już rozumie „1 234,56” — wystarczy wysłać tekst albo poprawnie sparsowaną liczbę.

**A2 (wysoka) — szkic z jednej szansy (albo z ręcznego wpisywania) przechodzi do zlecenia innego klienta.**
Kroki: otwórz `/orders/formularz?leadId=49` (Logistyka Testowa, Anna Nowak) i nie wysyłaj; otwórz `/orders/formularz?leadId=50` (ASILI).
Wynik: przy szansie ASILI zostają osoba zlecająca, telefon, e-mail i kontakt na obiekcie Anny Nowak, mail do faktur `zakupy@logtest.pl` i wideorecepcja z #49 („+ Wideorecepcja — nowa” w zakresie). Kwotę z #49 łapie ramka „Zmieniono obiekt” (F2-2), ale tylko kwotę. Prefill uzupełnia wyłącznie puste pola, a szkic w `localStorage` nie wie, z której szansy pochodzi.
Skutek: zlecenie klienta B z danymi osobowymi klienta A. Potwierdzenie (podgląd → „Wyślij”) poszłoby do osoby z innej firmy, faktury na cudzy adres.
Miejsce: `OrderIntakeForm.tsx:649–698` (`applyPrefill`), `lib/orderIntakeSteps.ts:351` (`useOrderIntakeDraft`).
Naprawa: zapisywać w szkicu `leadId`. Wejście z inną szansą przy niepustym szkicu → pytanie „Masz rozpoczęte zlecenie dla „…” — [Zacznij od danych tej szansy] [Wróć do szkicu]”. Domyślnie czysty start.

**A3 (wysoka) — po zapisie rozszerzenia następne zlecenie otwiera się w trybie „Rozszerzenie” z poprzednim obiektem.**
Kroki: Rozszerzenie → obiekt 1215 AGROBEX → wyślij (ZL-2026-78202) → „Otwórz zlecenie” → menu „Formularz”.
Wynik: tryb „Rozszerzenie usługi”, obiekt AGROBEX już wybrany, kontrahent tylko do odczytu (zrzut `s11-po-powrocie.png`). To samo dzieje się po każdym zleceniu z szansy z obiektem, bo przejście na kartę zlecenia następuje od razu. Kolejne zlecenie łatwo podpiąć pod zły obiekt.
Miejsce: `OrderIntakeForm.tsx:355–362` (efekt zapisuje `orderIntakeExpandDraft`, także na ekranie potwierdzenia), `:962` (`clearDraft()` czyści tylko `orderIntakeDraft`).
Naprawa: po udanym zapisie `localStorage.removeItem(EXPAND_DRAFT_KEY)` i reset `mode/expandObj` (jak w `resetForm`), zanim nastąpi przejście na kartę.

**A4 (wysoka) — zlecenie z szansy przez formularz nie domyka szansy.**
Kroki: `?leadId=49` → wypełnij → „Wyślij zlecenie” → karta szansy #49.
Wynik: `leads.stage='nowy'`, `order_id=431`. Karta pokazuje „Krok 1 z 5 · Nowe zgłoszenie”, akcję główną „Zadzwoń”, „Gotowe — możesz przejść do „Negocjacje””, a obok blok „Zlecenie ZL-2026-81697” (zrzut `s5a-szansa-po.png`). Oferta V-Tools zostaje „wysłana”. #50 tak samo. Karta szansy v2 prowadzi więc handlowca przez sprzedaż, która już się skończyła.
Miejsce: `src/services/orders.ts:1010–1044` (`UPDATE leads` ustawia tylko `order_id`, obiekt i kontrahenta).
Naprawa: decyzja D1 — formularz z wybraną szansą idzie przez `POST /leads/:id/win` (etap „wygrany”, oferta zaakceptowana, pozostałe zamknięte) albo w ogóle nie przyjmuje szansy.

**A5 (wysoka) — prefill z szansy pomija ofertę i część danych szansy.**
Kroki: `?leadId=49` (oferta V-Tools VT/2026/11/0457, 1850,50 zł/mies., wdrożenie 12 500 zł) i `?leadId=50` (oferta CRM OF/2026/11/002, 600 zł/mies.).
Wynik: ZL-2026-81697 ma pusty `vtools_offer_number`, puste uwagi (brak „Wdrożenie wg oferty … zł netto”), brak długości umowy i liczby kamer. ZL-2026-67646 ma abonament 2300 (szacunek szansy), a nie kwotę z oferty. Arkusz wygranej robi to dobrze (`offerToOrderFields`, linia wdrożenia). Prefill nie przenosi też `contractMonths`, `cameraCount`, `serviceStartDate`, `installationType` ani kontaktu na obiekcie (`siteContactId`) — bierze pierwszą osobę szansy. Nazwą obiektu w SAFESTAR zostaje tytuł szansy („… — CCTV”).
Miejsce: `src/routes/leads.ts:2004–2091` (order-prefill) wobec `:2910–2916` i `:3030` (wygrana).
Naprawa: prefill przez tę samą funkcję co arkusz wygranej (wybrana albo jedyna otwarta oferta → kwoty, nr V-Tools, linia wdrożenia, miesiące), plus brakujące pola szansy. Przy D1 = „jedne drzwi” znika samo.

**A6 (średnia) — adres obiektu nadpisuje geokoder, a w formularzu nie ma pola, żeby go poprawić.**
Kroki: krok „Lokalizacja” → ustaw pinezkę → krok „Dane obiektu” (są tylko nazwa, rodzaj i kontakt).
Wynik: wpisany adres albo adres z szansy („ul. Słoneczna 5”) zamienia się na wynik odwrotnego geokodowania („plac Kazimierza Wielkiego”, bez numeru). Trafia to do zlecenia, kartoteki obiektu i maila do klienta (ZL-2026-36086, ZL-2026-81697).
Miejsce: `OrderIntakeForm.tsx:1612–1621` (`onAddress` zawsze nadpisuje), `:1626–1717` (krok bez pól adresu). Publiczny tak samo.
Naprawa: pola „Adres” i „Miejscowość” w kroku „Dane obiektu”. Geokoder wypełnia je tylko wtedy, gdy są puste, z dopiskiem „z mapy — popraw, jeśli trzeba”.

**A7 (średnia) — „sam montaż” zakłada obiektowi abonamentową usługę „Kamery” bez kwoty.**
Kroki: „Potrzebny montaż? Tak”, abonament pusty.
Wynik: okres „Kamery” od daty startu (ZL-2026-24558, obiekt 1899 `has_cameras=1`, `monthly_zdw` puste). „Przewidywany termin rozpoczęcia usługi *” jest wymagany, choć usługi nie ma. Nie ma odpowiednika jawnego „bez abonamentu” z arkusza wygranej (decyzja PIPELINE-LEADOW-DECYZJE pkt 1).
Miejsce: `OrderIntakeForm.tsx:455–477` (`setAnswer` dopisuje okres), `lib/orderIntakeSteps.ts:117–134`, `:270–283`.
Naprawa: przy montażu bez abonamentu pytanie „Czy to sam montaż, bez abonamentu?” → bez okresu „Kamery” i bez wymaganej daty startu usługi (D4).

**A8 (średnia) — nowy kontrahent powstaje „goły”.**
Wynik: z wykazu MF trafia tylko nazwa — bez ulicy, kodu i miasta, choć formularz je pokazał. Mail do faktur zostaje tylko w zleceniu (kontrahent 1074 ma `email` pusty). Karta szansy pokazuje potem „Kartoteka różni się od wykazu: puste → …”.
Miejsce: `OrderIntakeForm.tsx:1481–1483` (`onCompanyFound` bierze tylko `name`), payload `:864–925` bez `contractorAddress/City/PostalCode/Email`, choć backend je przyjmuje (`src/services/orders.ts:177`, `:536–547`).
Naprawa: przekazać dane z wykazu i mail do faktur jako dane kontrahenta.

**A9 (średnia) — błędy formatu wychodzą dopiero po ostatnim kroku, po jednym naraz i bez wskazania kroku.**
Kroki: telefon `abc`, e-mail `jan@firma`, nazwa obiektu 412 znaków, uwagi 18 000 znaków, długość kontraktu `-3`.
Wynik: kroki 1–7 przepuszczają. Na „Terminach” kolejne wysyłki zwracają po jednym błędzie: „Pole „Telefon zlecającego” musi być numerem telefonu” → „…E-mail zlecającego…” → „Nazwa obiektu … maks. 200” → „Długość umowy … nie może być mniejsze niż 0” → „Uwagi … maks. 5000”. Za każdym razem trzeba się ręcznie cofać o kilka kroków (zrzut `s7-blad-serwera.png`).
Miejsce: `lib/orderIntakeSteps.ts:248–286` (`validateStep` sprawdza tylko niepuste pola, NIP i mail do faktur), `OrderIntakeForm.tsx:979–984`.
Naprawa: w `validateStep` sprawdzać format i długości jak backend (`STR.*`, telefon, e-mail, ≥ 0), dodać `maxLength` na polach. Błąd serwera mapować z nazwy pola na krok: przeskoczyć tam i podświetlić pole.

**A10 (średnia) — przy rozszerzeniu trzeba podać „abonament łącznie po zmianie”, nie widząc obecnego.**
Wynik: handlowiec bez klucza Obiektów widzi „Kwot obiektu nie pokazujemy…”, a pole wymaga nowej sumy. Nie da się jej poprawnie wpisać. Podgląd „było → będzie” w formularzu ma tylko usługi i kamery, kwoty widać dopiero na karcie zlecenia (zrzut `s3-admin-k7-zakres.png`).
Miejsce: `OrderIntakeForm.tsx:1143–1165`, `:1786–1806`; `OrderTargetScope.tsx:102–120`.
Naprawa: pokazać obecny abonament obiektu wybranego do rozszerzenia (karta szansy już to robi przez `objectSummary`) albo przyjmować przyrost („+ … zł/mies.”). Do podglądu dopisać linie kwot (`computeServiceChanges` je zna).

**A11 (niska)** — drugie rozszerzenie tego samego obiektu, zanim pierwsze „wprowadzono do kartoteki”, przechodzi bez ostrzeżenia. Obiekt 1216 ma trzy takie zlecenia (ZL-2026-23568, -70985, -67646) i każde liczy „było” od tego samego stanu. Miejsce: `src/services/orders.ts:833–890` (ostrzeżenia). Naprawa: ostrzeżenie „Obiekt ma niewprowadzone zlecenie ZL-…”.

**A12 (niska)** — formularz wewnętrzny przyjmuje datę startu usługi 2020-01-01 bez ostrzeżenia (publiczny ma limit 30 dni wstecz). Odrzucenie 2099 pokazuje zakres w ISO („2000-01-01 – 2029-11-28”).

**A13 (niska)** — typ instalacji wysyłany na sztywno jako `"new"` (`OrderIntakeForm.tsx:924`). Przejęcia obiektu nie da się zgłosić, choć szansa ma `installationType`.

**A14 (niska)** — wyszukiwarka adresu w kroku „Lokalizacja” milczy, gdy geokoder zawiedzie: brak wyników, brak komunikatu, Enter nic nie robi (`LocationPicker.tsx:245–272`, `catch` → pusta lista). Pole nie ma etykiety. Z tej maszyny Nominatim odmawia, u użytkowników może działać, ale ciche niepowodzenie zostaje.

**A15 (niska)** — gdy NIP jest już w kartotece, a nikt nie kliknął „Użyj tego”, zlecenie dostaje nazwę płatnika z kartoteki zamiast wpisanej („Logistyka Testowa Sp. z o.o.” → „GOOGLE POLAND…”, ZL-2026-81697) bez komunikatu (`src/services/orders.ts:518–531`). Zachowanie celowe (K2), brakuje tylko informacji w odpowiedzi.

**A16 (niska)** — szybkie cofanie przez krok „Lokalizacja” rzuca w konsoli `Cannot read properties of undefined (reading '_leaflet_pos')` (Leaflet przy odmontowaniu mapy).

**A17 (średnia) — publiczny formularz: brak captcha i honeypota.** Limit to 10 zgłoszeń na godzinę z IP i 200 na godzinę globalnie. Każde anonimowe zgłoszenie z cudzym, poprawnym NIP-em dopina obiekt `pending` do prawdziwego kontrahenta: w kopii 11 obiektów „TEST Spam” u Orange z jednego IP, kolejne z innego IP przechodzą. Miejsce: `src/routes/public.ts:186–188`, `:343–383`. Naprawa: ukryte pole-pułapka + minimalny czas wypełnienia, a docelowo captcha. Zgłoszenia z formularza publicznego jako „do weryfikacji” bez dopinania do kartoteki do czasu akceptacji przez biuro.

Liczba: krytyczne 0, wysokie 5 (A1–A5), średnie 6 (A6–A10, A17), niskie 6 (A11–A16).

## Część 2 — czy trzeba poprawić (audyt UX)

Miara właściciela: czytelny dla kogoś, kto widzi go pierwszy raz, prosty i prowadzący przez proces. Wzorzec: karta szansy v2 („Krok n z 5 · nazwa” + zdanie „co teraz / co dalej” + lista zrobione ✓ / bieżący / kolejne).

Zrzuty (katalog `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/ankieta/shots/`): `s1-1440-k1…k8`, `s1-390-*`, `s1-768-*` (nowy obiekt), `s3-admin-k7-zakres.png` (rozszerzenie), `s5a-k1.png` / `s5a-szansa-po.png` (z szansy), `s4-k7-zakres.png` (sam montaż), `s6-1440-*` / `s6-390-*` (publiczny), `s7-blad-serwera.png`, `s7-k7-przecinki.png`, `s11-po-powrocie.png`.

| # | Waga | Problem | Zrzut |
|---|---|---|---|
| U1 | wysoka | **Nie wiadomo, co to za strona i co się stanie po wysłaniu.** Na desktopie nie ma nagłówka — strona zaczyna się od przełącznika „Nowy obiekt / Rozszerzenie”. Nigdzie nie pada, że powstanie zlecenie „Nowe”, kontrahent i obiekt „oczekujący”, że mail do klienta NIE wyjdzie sam i że szansa nie zmieni etapu | `s1-1440-k2-platnik.png` |
| U2 | wysoka | **Brak podsumowania przed wysłaniem.** Osiem kroków, a ostatni to „Terminy + Uwagi” i od razu „Wyślij zlecenie”. Nie da się zobaczyć całości ani skoczyć do kroku z błędem | `s1-1440-k8-terminy.png` |
| U3 | wysoka | **Komunikaty błędów nie wskazują pola.** Jeden czerwony pas nad krokiem, pole nie jest podświetlone, błędy serwera pojawiają się na ostatnim kroku i dotyczą pól z kroków 1–5 (A9) | `s7-blad-serwera.png` |
| U4 | wysoka | **Krok „Lokalizacja” nie mówi, co zrobić.** Pole bez etykiety („Adres, link lub współrzędne”), mapa pół Europy, komunikat „Uzupełnij pole: Pinezka obiektu na mapie” bez instrukcji (kliknij na mapie / wklej link z Google Maps). Adresu potem nie da się poprawić (A6) | `s1-1440-k4-lokalizacja.png` |
| U5 | średnia | **Licznik kroków się zmienia** (3 z 7 → 4 z 8 po „Montaż: Tak”). Krok „Montaż” to jedno opcjonalne pole (nr V-Tools), a termin montażu jest w „Terminach”. Nr V-Tools jest ukryty, gdy montaż = Nie, choć oferta V-Tools bywa też na sam abonament | — |
| U6 | średnia | **Żargon i niejasne pytania**: „Nazwa obiektu w SAFESTAR”, „Wideo recepcja?”, „Internet?” (czyj? w ramach usługi?), „Faktury wystawia: ALFA GROUP SP Z O.O. / ALFA GROUP S SP Z O.O.” bez podpowiedzi, „Nr oferty Vtools”, „Ilość megafonów” | `s3-*` / `s1-1440-k3-pytania.png` |
| U7 | średnia | **Dublowanie**: grupa interwencyjna w trzech miejscach (pytanie, chip zakresu, podsumowanie „Internet/GI/Wideo”), „Ilość kamer” i liczba w wierszu okresu, osoba zlecająca i kontakt na obiekcie (prefill wpisuje tę samą osobę dwa razy), przełącznik trybu i notki o kontrahencie na każdym kroku (na 390 ~150 px nad treścią) | `s3-admin-k7-zakres.png`, `s1-390-k7-zakres.png` |
| U8 | średnia | **Edytor okresów bez nagłówków**: dwie daty i liczba bez etykiet („od”, „do”, „kamer”), siedem przycisków „+ usługa”, data startu „dziś”, choć właściwą wpisuje się dopiero w kroku 8 | `s1-1440-k7-zakres.png` |
| U9 | średnia | **Wejście z szansy nie mówi, co z ofertą i szansą.** Baner „Zlecenie z szansy” nie wspomina oferty (V-Tools/CRM), nie mówi, że szansa nie przejdzie na „Wygrany”. Z karty szansy nie ma drogi do formularza — dwie równoległe drogi (arkusz wygranej, formularz z wyborem szansy) prowadzą do różnych skutków (A4, A5) | `s5a-k1.png` |
| U10 | średnia | **Ekran potwierdzenia nie prowadzi dalej**: „Utworzono zlecenie … / Otwórz zlecenie / Dodaj kolejne”. Brak „Wyślij potwierdzenie do klienta (podgląd maila)” — podgląd jest tylko ikoną w wierszu listy — i brak „Otwórz obiekt” | `s1-1440-po-wyslaniu.png` |
| U11 | średnia | **Publiczny formularz pyta klienta o abonament, dzierżawę, długość kontraktu i nr oferty V-Tools** — wygląda, jakby klient ustalał cenę. Brak informacji o danych osobowych (RODO), po wysłaniu tylko numer, bez „co dalej / kto się odezwie”. Etykiety niepowiązane z polami (czytniki ekranu) | `s6-390-k7.png` |
| U12 | niska | **Rozjazd z kartą szansy v2**: „Krok n z 8 · tytuł” bez zdania przewodniego, bez listy kroków z ✓, bez „Uzupełnij”. Numer wersji „v1.26.2” przy 1440 nachodzi na przycisk „Dalej” | `s1-1440-k7-zakres.png` |
| U13 | niska | „Otwórz samodzielny formularz” w rogu formularza wewnętrznego — dla pracownika niejasne. To wersja dla klienta, a zlecenie wysłane nią traci handlowca i szansę | — |

### Koszyk „szybkie i bezsporne” (bez decyzji, ok. 1,5–2 dni łącznie)

1. **A1** — kwoty jako tekst + `parseDecimalField` (oba formularze), kamery i miesiące jako liczby całkowite ≥ 0.
2. **A3** — czyszczenie `orderIntakeExpandDraft` i reset trybu po udanym zapisie.
3. **A2** — szkic pamięta `leadId`; wejście z inną szansą → pytanie / czysty start.
4. **A9 + U3** — walidacja formatu i długości w kroku, `maxLength`, błąd przy polu (`aria-invalid`, czerwona ramka). Błąd serwera → skok do kroku z polem.
5. **A6** — pola „Adres” i „Miejscowość” w „Dane obiektu”, geokoder tylko podpowiada.
6. **A8** — dane z wykazu MF i mail do faktur zapisywane u nowego kontrahenta.
7. **U4 + A14** — etykieta i jedno zdanie instrukcji w kroku „Lokalizacja”, komunikat „wyszukiwarka adresów nie odpowiada — kliknij na mapie albo wklej link”, mapa startuje na Polsce.
8. **U1** — nagłówek „Nowe zlecenie” + zdanie „Po wysłaniu: zlecenie trafi do biura jako Nowe; obiekt i kontrahent do kartoteki (oczekujące); mail do klienta wyślesz z podglądu”.
9. **U10** — ekran potwierdzenia: „Podgląd maila do klienta” (istniejący `OrderMailPreviewDialog`) i „Otwórz obiekt”.
10. **U8** — etykiety „Od / Do / Kamer” w kompaktowym edytorze okresów.
11. **A11, A12** — ostrzeżenia: niewprowadzone zlecenie na obiekcie, start usługi > 30 dni wstecz. Zakres dat w komunikacie po polsku.
12. **U12 (wersja)** — odsunąć „v1.26.2” od przycisku.

### Większa przebudowa

**B1. Cztery kroki zamiast ośmiu, z podsumowaniem (front ~2,5–3 dni, backend 0).** Kolejność według tego, jak handlowiec myśli o zleceniu, z zdaniem „co tu robisz” jak na karcie szansy:

```
Nowe zlecenie                                  Krok 2 z 4 · Usługi i kwoty
Ustal, co i za ile — kwoty z oferty wpisaliśmy, sprawdź je.
[✓ Klient i obiekt] [● Usługi i kwoty] [○ Osoby i terminy] [○ Sprawdź i wyślij]
──────────────────────────────────────────────────────────────────────────────
Co sprzedajemy?  [✓Kamery] [ SSWiN] [✓Wideorecepcja] [ GI] [ Ochrona fiz.] …
  Kamery: 8 szt. (było 5)      Montaż: (•) tak  ( ) nie     Internet od nas: ( )
Abonament   [ 1 850,50 ] zł/mies.   ( ) sam montaż, bez abonamentu
  w tym GI  [        ]  (osobna linia)
Wdrożenie   [ 12 500,00 ] zł jednorazowo        Oferta: V-Tools VT/2026/11/0457
Dzierżawa   [        ] zł/mies. × [  ] mies.    Umowa: [36] mies.
Było → będzie:  ZDW 1 775 → 2 200 · GI — → 400 · Kamery 5 → 8
                                                [Wstecz]   [Dalej: osoby]
```

Krok 1 „Klient i obiekt”: najpierw pytanie „Nowy obiekt czy rozszerzenie istniejącego?”, potem NIP → płatnik (z wykazu), obiekt: nazwa, adres (edytowalny), pinezka z instrukcją. Krok 3 „Osoby i terminy”: zlecający, kontakt na obiekcie z „ta sama osoba”, mail do faktur, wystawca faktury z podpowiedzią, daty montażu i startu. Krok 4 „Sprawdź i wyślij”: podsumowanie sekcjami z „Zmień” i zdanie „co się stanie”. Przełącznik trybu znika z kolejnych kroków — zostaje jedna linia „Rozszerzenie: AiTower Asili… (zmień)”. Pytania Tak/Nie zastępują chipy usług (jedno miejsce na GI). Publiczny formularz dostaje te same kroki 1, 3 i 4 bez kwot.

**B2. Szansa → zlecenie jednymi drzwiami (~1–1,5 dnia).** Wybór szansy w formularzu (albo `?leadId=`) otwiera arkusz wygranej `LeadWinSheet` dla tej szansy albo formularz wysyła przez `POST /leads/:id/win`. Załatwia A4 i A5, kasuje osobny prefill. Wymaga D1.

**B3. Pole „Wdrożenie (jednorazowo, zł netto)” w zleceniu (~1 dzień: migracja, payload, karta, mail, analityka).** Dziś kwota wdrożenia żyje tylko jako zdanie w uwagach (arkusz wygranej) albo nigdzie (formularz). Wymaga D2.

**B4. Publiczny formularz „dla klienta” (~1 dzień).** Bez kwot, okresów i numeru oferty. Z klauzulą o danych, honeypotem i ekranem „co dalej”. Zgłoszenie trafia do biura do weryfikacji. Wymaga D3.

### Decyzje dla właściciela (z rekomendacją)

1. **D1 — zlecenie z szansą: jedne drzwi czy dwa?** Dziś formularz z wybraną szansą zakłada zlecenie, ale nie wygrywa szansy i nie bierze oferty (A4, A5). **Rekomendacja:** jedne drzwi — arkusz „Wygrana — utwórz zlecenie”. Formularz po wyborze szansy przekierowuje do niego (albo używa jego endpointu). Formularz zostaje dla zleceń spoza lejka.
2. **D2 — kwota wdrożenia w zleceniu:** osobne pole (rekomendowane: widać ją na karcie, w mailu i w analityce, nie ginie w uwagach) czy dalej linia „Wdrożenie wg oferty …” w uwagach.
3. **D3 — co wpisuje klient w formularzu publicznym:** **rekomendacja** — bez abonamentu, dzierżawy, długości umowy i nr V-Tools (wypełnia biuro). Zostają dane firmy, obiekt, kontakt, zakres, termin, plus klauzula RODO i ochrona przed spamem. Zgłoszenie nie dopina obiektu do kartoteki przed akceptacją biura.
4. **D4 — „sam montaż” w formularzu:** jawny wybór „sam montaż, bez abonamentu” jak w arkuszu wygranej (rekomendowane: obiekt bez usługi „Kamery”, bez wymaganej daty startu usługi) czy jak dziś — okres „Kamery” zawsze przy montażu.

---

## Naprawy (2026-11-28, po teście)

Zakres: błędy A1–A17 (bez A7 = decyzja D4 i A17 = antyspam, część D3), cały koszyk „szybkie i bezsporne” i podsumowanie przed „Wyślij”. Bez migracji i bez zmian w `schema.ts`, bez nowych zależności, istniejące `data-testid` zostają.

### Błędy

| | Stan | Jak |
|---|---|---|
| A1 | naprawione | Pola liczbowe w obu formularzach i w `OrderForm` (dialog/edycja zlecenia) są tekstowe, a parsuje je wspólny `parseDecimalField`. Reguły są w `frontend/src/lib/numberField.ts`, pole w `components/DecimalField.tsx`. Przyjmuje „1,5”, „1.5” i „1 234,56”. Wpis „abc”, „1.234,56” albo ułamek w miesiącach/sztukach to błąd przy polu i nic nie idzie do serwera. W `ObjectServicesEditor` liczba kamer też jest już tekstowa. Backend (`parseNumber`) waliduje jak dotąd. Testy A1a–e są w `test-order-intake-expansion`. |
| A2 | naprawione | Szkic pamięta swój kontekst (`orderIntakeExpandDraft.lead`). Wejście z `?leadId=` innej szansy, wejście bez szansy przy szkicu z szansy albo wybór innej szansy w pickerze pokazuje „Masz niedokończony szkic dla … — wczytać czy zacząć od nowa?” (`intake-draft-conflict`). Prefill czeka na odpowiedź. |
| A3 | naprawione | `resetFormState()` po udanym zapisie czyści pola, tryb, obiekt z kartoteki, szansę, kwoty, `orderIntakeExpandDraft` i `?leadId=`. |
| A4 | naprawione (wariant główny) | Formularz z szansy wysyła przez `POST /leads/:id/win`, czyli tę samą transakcję co arkusz wygranej. `WIN_INPUT_KEYS` dostały `megaphoneCount`, `vtoolsOfferNumber` i `internetIncluded`. Warunki: prefill zwrócił `win.possible`, użytkownik ma edycję `handlowy/leady`, a formularz dotyczy tego samego klienta i obiektu co szansa. Jeśli któryś nie jest spełniony, zapis idzie po staremu (`POST /orders` z `leadId`), a ekran potwierdzenia mówi, że szansa nie zmieniła etapu i dlaczego. Ten sam komunikat jest w banerze i na podsumowaniu. Test w `test-lead-order`: etap „wygrany”, oferta zaakceptowana, druga odrzucona, log „won”, drugi prefill daje `win.possible=false`. |
| A5 | naprawione | `GET /leads/:id/order-prefill` bierze warunki z `buildWinContext` (tej samej oferty co arkusz wygranej): kwoty, GI/OFI, dzierżawę, długość umowy, kamery, nr V-Tools, linię „Wdrożenie wg oferty …” w uwagach, start, typ instalacji, okresy usług i adres siedziby prospekta. Zwraca też `offer`, `win`, `objectAmounts`, `leadStage` i `leadKind`. Baner pokazuje ofertę. |
| A6 | naprawione | Krok „Dane obiektu” ma pola Adres i Miejscowość w obu formularzach. Pinezka wypełnia tylko puste pola. Gdy adres był już wpisany, pojawia się wybór „Użyj adresu z mapy / Zostaw mój”. |
| A7 | **nie ruszane** | To decyzja D4. Komunikat bramki przy braku abonamentu odsyła do arkusza wygranej na karcie szansy. |
| A8 | naprawione | Nowy kontrahent dostaje adres, kod i miasto z wykazu VAT („Wstaw dane” w NIPField albo „Pobierz dane” w formularzu publicznym, a w formularzu z szansy z danych prospekta) oraz mail do faktur jako `contractorEmail`. `PUBLIC_INTAKE_FIELDS` przyjmuje te 4 pola. Testy A8a–b. |
| A9 | naprawione | Każdy krok sprawdza wymagane pola, format (telefon, e-mail, NIP), długości i liczby tymi samymi regułami co backend (`validateStep`). „Wyślij” sprawdza wszystkie kroki (`validateSteps`) i przenosi do kroku z błędem. Pole z błędem dostaje czerwoną ramkę, `aria-invalid`, komunikat pod polem i fokus. Błąd serwera trafia do pola przez `fieldFromServerError`. |
| A10 | naprawione | Przy rozszerzeniu z szansy osoba bez klucza Obiektów widzi obecny abonament, GI, dzierżawę i liczbę kamer (`objectAmounts` z prefillu). |
| A11 | naprawione | Ostrzeżenie „Obiekt … ma niewprowadzone do kartoteki zlecenie ZL-…” (`src/services/orders.ts`). Testy A11a–b. `test-bughunt-11-a2` I4-6 punktowo pomija to (zamierzone) ostrzeżenie. |
| A12 | naprawione | Ostrzeżenie (nie blokada), gdy start jest ponad 30 dni wstecz, w obu formularzach i w odpowiedzi API. Zakres błędu daty jest w formacie dd.mm.rrrr. Testy A12a–b. |
| A13 | naprawione | Wybór „Typ instalacji” (nowa / przejęcie) w kroku „Dane obiektu”. Prefill z szansy go ustawia. |
| A14 | naprawione | `LocationPicker`: przy braku wyników albo błędzie geokodera komunikat mówi, co zrobić zamiast tego. Pole ma `aria-label`, nad mapą jest instrukcja. |
| A15 | naprawione | Ostrzeżenie „NIP … jest już w kartotece — zlecenie podpięto pod „X” (nazwa z kartoteki zamiast wpisanej „Y”)”. Test A15. Widać je było przy klikaniu na 390 px. |
| A16 | ograniczone | Timer `invalidateSize` nie rusza już usuniętej mapy, a `map.stop()` jest wywoływane przed `remove()`. Przy klikaniu błąd się nie powtórzył, ale nie robiłem stresowego cofania. |
| A17 | **nie ruszane** | Część D3 (antyspam). |

### Koszyk „szybkie i bezsporne”

Zrobione wszystko:
- walidacja formatu w krokach z błędem przy polu i przejściem do kroku (A9);
- edytowalny adres i miejscowość (A6);
- dane z wykazu VAT i mail do faktur u nowego kontrahenta (A8);
- instrukcja i komunikat błędu wyszukiwarki adresów (A14);
- nagłówek, który mówi, czym jest formularz i co się dzieje po wysłaniu (U1, oba formularze);
- na ekranie potwierdzenia przycisk „Podgląd maila do klienta” (`OrderMailPreviewDialog`, wysyłka zależy od ustawień poczty i uprawnienia `orders`) oraz „Otwórz obiekt” dla osoby z dostępem do Obiektów;
- etykiety „Od / Do (puste = trwa) / Kamer” w kompaktowym edytorze usług;
- ostrzeżenia A11 i A12.

Ostatni krok „Sprawdź i wyślij” (U2) zestawia wszystkie dane, a „Zmień” przenosi do właściwego kroku. Pole numeru V-Tools jest też w kroku „Zakres”, gdy nie ma kroku „Montaż” (U5).

### D3: pola formularza publicznego bez funkcji dla klienta (tylko lista, nic nie usunięto)

- „Faktury wystawia” — wybór spółki Alfa, wewnętrzna decyzja biura.
- „Nazwa obiektu w SAFESTAR” — nazwa w naszym systemie monitoringu. Klient zna tylko swoją nazwę obiektu.
- „Nr oferty V-Tools” i kwoty — według D3 zostają. Klient zna je z oferty, ale nie powinien ich ustalać.

### Weryfikacja

- `tsc` backend i frontend (`tsconfig.app.json`) czysto.
- 12 skryptów na kopii (`MF_OFFLINE=1 scripts/test-on-copy.ts`), 1066 asercji OK, 0 FAIL. Nowe testy A1, A4, A5, A8, A11, A12 i A15 przechodzą. Nie uruchamiałem ich najpierw na starym kodzie, więc nie ma dowodu, że wcześniej wypadały na czerwono.
- Przeglądarka na kopii bazy (`scratchpad/ankieta-fix`, backend :4071, proxy :4072, wysyłka maili i import wyłączone, brak subskrypcji push). Przeklikane:
  - wewnętrzny 1440 i 390: telefon „abc” → błąd w kroku 1; „abc” w kamerach i „1.5” w miesiącach → błąd przy polu; „1 234,56” i „1,5” → w bazie 1234.56 i 1.5; start 60 dni wstecz → ostrzeżenie; podsumowanie i „Zmień”; zapis; podgląd maila; po zapisie pusty formularz w trybie „Nowy obiekt”;
  - A2: szkic bez szansy, potem `?leadId=` → pytanie, „Zacznij od nowa” → prefill;
  - A4: szansa z dwiema ofertami V-Tools → abonament 1850,5, 8 kamer, 36 mies., nr 0457, linia wdrożenia; po wysłaniu `/leads/51/win` 201, szansa „wygrany”, oferta 0457 accepted, 0400 rejected, kontrahent z adresem siedziby;
  - publiczny 390: e-mail „zly-mail” → błąd przy polu; pinezka nie nadpisuje poprawionego adresu (pytanie); „abc” w kamerach → błąd; „1,5” / „1 234,56” → w bazie 1.5 i 1234.56; mail do faktur u nowego kontrahenta;
  - `OrderForm` (dialog „Nowe zlecenie”): „abc” → błąd, „1,5”, „1.5”, „1 234,56” bez błędu.
- Zrzuty: `scratchpad/ankieta-fix/shots/`.

### Otwarte

- Plakietka wersji `v1.26.2` (prawy dolny róg) dalej nachodzi na kartę przy 1440 px (U12). To element globalny, poza zakresem formularza.
- Prefill pokazuje kwoty z kropką („1850.5”). Parser je przyjmuje, ale zapis z przecinkiem byłby spójniejszy.
- Rozszerzenie (tryb „Rozszerzenie”) z szansy przez ścieżkę wygranej nie ma osobnego testu E2E. Test pokrywa nowy obiekt.
