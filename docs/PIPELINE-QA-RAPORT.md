# Pipeline leadów — raport QA na prawdziwym backendzie (2026-11-26)

Tester: agent QA (bez zmian w kodzie). Środowisko: front Vite :4000, backend tsx watch :4001, baza `data/alfa.db` (migracje 0123–0125), headless Chromium (Playwright 1.58, libs ze scratchpadu), desktop 1366×800 i telefon 390×844 (isMobile, touch).
Konta: zakładane i sprzątane jak w `scripts/test-offers-perms.ts` (wiersz `users` + `createSession`, cookie `alfa_session`). Logowanie zadziałało, nic nie trzeba było obchodzić.
- **Handlowiec A** i **Handlowiec B**: same klucze `handlowy/{pulpit,leady,kontakty,aktywnosci,kalendarz}` (edit), bez `orders` i `technical/*`, każdy przypięty do własnego rekordu `salespeople`.
- **Biuro**: `handlowy/*` + `handlowy/wszystkie`, `orders`, `objects`, `contractors`, `technical/oferty(+koszty)`, `analityka/*`, `technical/kalendarz`.
- **Technik**: `technical/projekty`, `technical/kalendarz`, `technical/oferty`, `technical/szablony:view`.
- **Admin**: rola `admin`.

Skrypty, zrzuty i logi leżą w scratchpadzie sesji: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/qa/`. Zrzuty są w `shots/` (nazwy niżej), log konsoli przeglądarki w `console.log`.

## Wynik — scenariusz × rezultat

| # | Scenariusz | Wynik | Uwagi |
|---|---|---|---|
| 1 | Nowy klient po NIP-ie → … → wygrana → zlecenie | **OK z błędami** | Dane się zgadzają: 1 kontrahent, 1 obiekt z okresem `kamery`, 1 zlecenie (abonament 450 zł = 500 zł − 10% rabatu, 36 mies., 6 kamer, `kind=nowy_obiekt`). Bramka twarda działa we wszystkich trzech wejściach. Błędy: W1, W2, W3, W5, D1–D6 |
| 1b | Bramka: stepper / kanban drag&drop / „Przenieś do…” → arkusz braków → „Zapisz i przenieś” | **OK** | Wszystkie trzy wejścia otwierają ten sam arkusz z listą braków na czerwono. Kanban pokazuje kłódki „brakuje N” na kolumnach. Jest też „Zapisz i przenieś do «Kontakt»” (zapis części). `wygrany`/`przegrany` przez API: odpowiednio `WON_ONLY_BY_WIN`/`LOST_NEEDS_REASON`. Cofnięcie z „wygrany” przy zleceniu: `REOPEN_BLOCKED` |
| 2 | Istniejący klient/obiekt: rozbudowa → oferta → wygrana „było → będzie” → zlecenie → „Wprowadź do kartoteki” | **OK z błędami** | Tabelka „było → będzie” jest poprawna (KD — nowa, kamery 6 → 10, ZDW 450 → 700, koniec umowy). „Wprowadź”: osobny okres +4 kamery i KD, łącznie 10 kamer (brak podwojenia). Drugie wywołanie → 409, a przycisk znika. Konflikt stanu (biuro zmieniło ZDW 450 → 480): arkusz „Kartoteka zmieniła się od wygranej” z nową różnicą, „Wprowadź tę różnicę” zapisuje. Błędy: W4, D7, D8 |
| 2b | Odnowienie: handlowiec na kliencie „niczyim” / opiekun / biuro | **OK** | Handlowiec dostaje czytelną blokadę („Zmianę warunków na tym obiekcie zatwierdza opiekun klienta lub biuro”) i nic się nie zapisuje. Opiekun (A na swoim obiekcie): `writeBlock=null`. Biuro: zapis bez zlecenia, ZDW 300 → 350, oba okresy przedłużone do 2028-12-31. Drobna niespójność: D9 |
| 3 | Usługi: OFI i GI osobno, KD, wideoweryfikacja → oferta → zlecenie → obiekt → analityka | **OK** | Chipy są osobne. Arkusz wygranej prefilluje GI 270 / OFI 900 (po rabacie 10%). Obiekt: flagi kamery, SSWiN, WW, KD, OFI i GI; ZDW 450, OFI 900, GI 270; 6 okresów. Zlecenie: `interventionGroup=true`, łącznie 1620. Analityka `?service=gi` → przychód 270. Uwaga D10 (zlecenie nie trzyma linii GI/OFI w API) |
| 4 | Projekt z karty szansy, designer, prośba do technika, oferta z projektu, kamery w prefillu | **OK z błędem** | Sekcja „Projekt” jest już na karcie (F3). „Nowy projekt” otwiera designer z pinezką i przyciskiem „← Szansa”. 5 kamer zapisuje się i karta pokazuje „5 kamer · 5 słupy”. Oferta z projektu przy pustym katalogu daje czytelny komunikat i szkic z `monitoringProjectId`. Prefill wygranej: `cameraCount=5`, źródło `project`. Prośba → wydarzenie `przygotowanie`. Technik widzi kartę prośby w kalendarzu i „Załóż projekt dla szansy” (wariant 2, prośba → `done`, na karcie szansy „Projekt zlecony technikowi”). Cudzy projekt i projekt bez szansy → API 404. Błąd UX: W6 |
| 5 | Plany graficzne w designerze (projekt w bazie) | **OK** | PNG 3,1 MB (3200×2400): „Użyj jako mapy”, potem automatyczna kalibracja 2-punktowa, POST 201 (659 kB po kompresji). JPG 6,8 MB (4000×3000): szerokość 120 m, „Nałóż na satelitę”, POST 201 (2,2 MB). Fałszywy `.jpg` odrzucony komunikatem. Po odświeżeniu oba plany zostają. PDF (rastrowy, bez skali): dialog skali, plan dodany. DWG z żurawiem: import się udał („Zastosuj wymiary”). Dwie pierwsze próby DWG przerwał restart backendu (środowisko, S1) |
| 6 | Uprawnienia w UI | **Częściowo BŁĄD** | Handlowiec: w UI nie ma martwych linków (numer zlecenia na karcie nie jest linkiem, akcje biblioteki ukryte) i nie ma surowych 403/500. Ale wejście z adresu na `/orders*`, `/objects*`, `/contractors*`, `/technical/*`, `/analityka/*` to **ciche przekierowanie na „/”** (W7). Dashboard „/” dla handlowca pokazuje zera i linki „Zobacz wszystkie” prowadzące donikąd (W8). Biuro: `/orders`, `/orders/formularz`, zlecenie, karta obiektu, `/technical/oferty`, analityka i leady działają. Technik: oferty i projekty działają, `/orders` i `/handlowy/leady` przekierowują na „/” (jak wcześniej) |
| 7 | Telefon 390 px — cała ścieżka 1 | **OK z błędem** | Brak poziomego scrolla na żadnym kroku (0 px). Dolny pasek akcji („Zadzwoń”/„Zrób ofertę”/„Wygrana” + kalendarz + „⋯”). Arkusz wygranej pełnoekranowy (390×844), arkusz braków dolny (390×630–721). Klawiatury: telefon `type=tel`, abonament `inputmode=decimal`, kamery w arkuszu `numeric`. Błędy: **W2** (adres z pinezki w arkuszu nie zalicza się do braków), D11 (małe cele dotykowe w edytorze oferty), D12 (NIP bez `inputmode=numeric`) |

## Błędy

Nic nie zostało ocenione jako KRYTYCZNE (utrata danych albo wyciek). Wszystkie bramki serwera i izolacja A/B trzymały: cudza szansa, oferta i projekt zwracają 404.

### WAŻNE

- **W1. Handlowiec nie wpisze abonamentu w ofercie bez pakietu z biblioteki.**
  - Pozycje dodawane z wyszukiwarki mają zawsze `billing: "one_time"` (`OfferEditor.tsx` ~l.1017). Komentarz w kodzie mówi, że usługa „abonament” to pozycja miesięczna, kod tego nie robi. Edytor nie ma też przełącznika cyklu pozycji.
  - Lokalnie są 0 pakietów i 1 usługa, więc oferta handlowca ma „Razem miesięcznie 0 zł”. Wtedy prefill wygranej, rabat na abonamencie i linie GI/OFI nie dostają danych.
  - Na potrzeby testu biuro założyło 3 pakiety `QA-PIPE Abonament …` (ZDW 500, GI 300, OFI 1000; już usunięte).
  - Odtworzenie: karta szansy → „Zrób ofertę” → „Abonament” → „0 w bibliotece” → „Pusta sekcja” → nie da się dodać pozycji miesięcznej.
  - Zachowanie istniało przed zmianami, ale blokuje sens pipeline'u przy obecnym katalogu.
- **W2. Arkusz braków: pinezka wybrana z wyszukiwarki adresu nie uzupełnia pola „Adres obiektu”.**
  - Arkusz pokazuje „ul. Komitetu Obrony Robotników 43, Warszawa, Warszawa — adres zapisze się razem z pinezką”, a mimo to „Adres obiektu” zostaje czerwony z pustymi polami. Przycisk „Zapisz i przenieś (brakuje 1)” jest nieaktywny, więc trzeba ręcznie przepisać ulicę i miasto (+2 pola).
  - W panelu „Co dalej” na desktopie (zapis od razu) adres z kliknięcia mapy się uzupełniał.
  - Arkusz trzyma wszystko w pamięci: zamknięcie arkusza bez „Zapisz” gubi rodzaj, pinezkę i typ.
  - Zrzut: `shots/m-12-typ.png`.
- **W3. Miasto zdublowane w adresie.**
  - Z wyszukiwarki pinezki zapisuje się `address="ul. Chemików 7, Płock"` i `city="Płock"`. W ofercie widać „ul. Chemików 7, Płock, Płock”, na karcie obiektu i w liście obiektów „…, Płock, Płock”. Minimapa obiektu pisze „Brak współrzędnych dla «ul. Chemików 7, Płock, Płock»”.
  - Na telefonie podpowiedź pokazuje „…, Warszawa, Warszawa”.
  - Obiekt z wygranej ma `latitude/longitude = null`, choć szansa miała współrzędne (zostaje tylko `mapsUrl`).
  - Zrzuty: `shots/s1-16-oferta-pusta-sekcja.png`, `shots/e-03-nowa-szansa-obiekt-wybrany.png`.
- **W4. Szansa założona przez biuro z karty obiektu nie ma handlowca.**
  - Biuro: `/objects/1873` → „Nowa szansa” → Zapisz. Szansa dostaje `salespersonId=null`, choć obiekt i klient mają opiekuna (Handlowiec A).
  - Opiekun jej nie widzi (404 „Szansa nie istnieje”), a w dialogu NIP-u dostaje tylko ostrzeżenie „otwarta szansa: bez opiekuna”.
  - Domyślny handlowiec powinien pochodzić z opiekuna obiektu albo klienta.
  - Ten sam dialog pokazuje biuru etykietę „Twój klient”, choć biuro nie jest opiekunem.
- **W5. KPI „Wygrane w tym miesiącu: 1 — 0,00 zł/mies.” i karta wygranej szansy „Abonament —”.**
  - Wygrana z oferty (450 zł) nie aktualizuje `estimatedMonthly` szansy, więc lejek i ważony abonament nie widzą kwoty wygranej.
  - Zrzut: `shots/g-04-kanban-drag.png`.
- **W6. Designer otwarty bez dostępu (cudzy projekt, projekt bez szansy) zostaje w pełni edytowalny.**
  - W nagłówku jest tylko mały napis „⚠️ Nie znaleziono projektu #55”. Pasek narzędzi jest aktywny i nie ma ekranu „brak dostępu” ani powrotu do szansy.
  - Handlowiec może rysować, a zapisy kończą się 404.
  - Zrzut: `shots/p-09-cudzy-projekt-hB.png`.
- **W7. Ciche przekierowanie na „/” bez komunikatu.**
  - Dotyczy handlowca wchodzącego z linku (np. mail z `/orders/403`, `/objects/1873`) na trasę bez uprawnień. Technik tak samo na `/handlowy/leady`.
  - Wynik dla kont: `perm-*.png`.
- **W8. Dashboard „/” dla handlowca jest bezużyteczny.**
  - Pokazuje Kontrahenci/Obiekty/Umowy = 0 i przychód 0 zł, a linki „Zobacz wszystkich/wszystkie” prowadzą na trasy, które odbijają z powrotem na „/”.
  - Handlowiec powinien lądować na `/handlowy/pulpit`.
  - Zrzut: `shots/perm-hA-_orders_403.png`.

### DROBNE

- **D1.** Po zapisaniu „Nowej szansy” z listy Leady zostajemy na liście (z karty obiektu otwiera się karta szansy). Niespójne i kosztuje +1 klik.
- **D2.** Wyszukiwarka pinezki: Enter niczego nie wybiera; trzeba kliknąć podpowiedź. Wklejony link Google Maps ustawia pinezkę, ale nie uzupełnia adresu (kliknięcie mapy uzupełnia).
- **D3.** Kontakt w „Co dalej” nie bierze telefonu z szansy („Z kim rozmawiasz” był pusty) i telefon trzeba wpisać drugi raz.
- **D4.** Arkusz wygranej: liczba kamer nie wynika z pozycji oferty (6× kamera w CCTV), więc pole „Liczba kamer” jest czerwone i trzeba je wpisać ręcznie. W rozbudowie podobnie: oferta +4 kamery, pole pokazuje 6 z kartoteki, a trzeba wpisać 10.
- **D5.** „Wyślij” w ofercie to natywny `window.confirm` (reszta aplikacji ma własne dialogi).
- **D6.** Nagłówek arkusza wygranej „QA-PIPE ORLEN… · QA-PIPE ORLEN…”: tytuł szansy równy nazwie klienta jest wyświetlany dwa razy.
- **D7.** Dialog nowej szansy przy rozbudowie nie bierze usług obiektu: obiekt ma kamery, a chip „Kamery” nie jest zaznaczony i nie ma pola liczby kamer. Pokazuje też „Rodzaj obiektu: Nieokreślony” i „PINEZKA — brak”, choć obiekt to ma. Panel „Co dalej” prowadzi krok po kroku („Przejdź do Kontakt”), choć `maxStage=wizja`.
- **D8.** Oferta dla istniejącego obiektu ma domyślnie „Zakres: Montaż i uruchomienie” zamiast „Rozbudowa”. Nie widać obecnego abonamentu ani kamer obiektu.
- **D9.** Odnowienie: lista zmian pod tabelką nie przelicza się po zmianie daty startu („Koniec umowy 2026-12-31 → 2028-11-25”, a w tabelce 31.12.2028; zapisane 2028-12-31). Drugi komunikat 409 „wprowadzono już” zawiera surowy ISO `2026-11-26T11:09:02.269Z`.
- **D10.** `GET /orders/:id` nie zwraca `monthlyGi`/`monthlyOfi`, tylko łączną kwotę. Linie są na obiekcie, ale zlecenie ich nie pokazuje.
- **D11.** Telefon, edytor oferty: pola ilości i ceny mają 28 px wysokości, checkbox „Opcja dodatkowa” 14 px, „Usuń sekcję” 28 px. Krzyżyk zamykania arkuszy ma 16×16 px.
- **D12.** Pole NIP nie ma `inputmode="numeric"`, więc na telefonie otwiera się pełna klawiatura.
- **D13.** `POST /objects` bez `installationType` → **500** „NOT NULL constraint failed: objects.installation_type” (API; formularz UI pewnie zawsze je wysyła).
- **D14.** Dialog „Dodaj CCTV — 0 w bibliotece” radzi handlowcowi „zapisz jako pakiet”, czego handlowiec nie może zrobić. Sekcja założona przyciskiem „CCTV → Pusta sekcja” ma tytuł „Nowa sekcja”.
- **D15.** Lista „Handlowiec” w nagłówku oferty pokazuje handlowcowi wszystkich handlowców (serwer i tak wymusza handlowca szansy).

### Środowisko (nie błąd kodu)

- **S1.** `tsx watch` restartował backend 17 razy w trakcie testu (równoległa praca agenta F3). Vite oddawał wtedy 500 (`ECONNREFUSED`) na `PUT /monitoring/:id/data` i `dwg-import`; zadanie DWG w pamięci przepadało („utracono zadanie konwersji”).
  - Warto sprawdzić osobno, czy designer ponawia zapis `PUT /data` po chwilowym 500. Jeśli nie, chwilowa awaria serwera gubi zmiany.

## Kliknięcia i pola ręczne

| Ścieżka | Kliknięcia | Pola | Cel z planu |
|---|---|---|---|
| 1) nowy klient, desktop: NIP → kontakt → wizja → oferta (CCTV z magazynu + abonament z pakietu, rabat, 36 mies.) → wysłanie → negocjacje → wygrana | ok. 25 | 12 (NIP, telefon, kontakt ×3, szukaj pinezki, szukaj towaru, ilość, czas kontraktu, rabat, start usług, kamery) | 20–30 / 7–11 — kliknięcia OK, pola o 1 za dużo (kamery: D4) |
| 1) to samo na telefonie | ok. 26 | 13 (+2 przez W2) | — |
| 2) istniejący obiekt → oferta (biuro z karty obiektu) | 4 (Nowa szansa, chip usługi, Zapisz → karta, Nowa oferta) | 0 | 4–5 ✓ |
| 2) istniejący obiekt → oferta (handlowiec po NIP-ie) | 7 | 2 (NIP, abonament) | 4–5 — za dużo (wybór „Istniejący”, obiektu, rodzaju i ręczne otwarcie karty) |
| 2) rozbudowa: oferta → wygrana „było → będzie” | 10 + 2 | 3 + 3 (start, długość umowy, kamery łącznie) | — |

Pole testowe „QA-PIPE …” w nazwie klienta (oznaczenie danych) nie jest liczone.

## Konsola i log backendu
- Konsola przeglądarki: żadnych `pageerror`. Jedyne błędy to oczekiwane odpowiedzi bramek używane jako przepływ: 400 `STAGE_GATE` przy stepperze, kanbanie i „Przenieś do…” (front ma `readiness`, więc mógłby nie strzelać na ślepo) oraz 409 `SNAPSHOT_STALE`. Do tego 404 przy cudzym projekcie i 500 z proxy w czasie restartów (S1).
- Log backendu: jedyne wyjątki to 2× `NOT NULL constraint failed: objects.installation_type` z moich wywołań API (D13).

## Sprzątanie — stan: **czysto**
- **Przez API** (konto admin QA):
  - usunięte: projekty 55 i 56 (z planami), oferta-szkic 737, zlecenia 403–406, obiekty 1873–1876, kontrahenci 1058–1061, dokumenty WZ 686–688, wydarzenie 6130, kontakty 20 i 21;
  - szanse 15–22 i pakiety 232–234 tylko oznaczone jako usunięte (miękko).
- **Nie dało się przez API/UI**, usunięte twardo skryptem DB (`scratchpad/qa/cleanup-db.mts --apply`, po ID):
  - oferty zaakceptowane 733, 734, 735, 736, 738 („zamknięta — utwórz nową wersję”) z sekcjami, pozycjami i opisami;
  - szanse 15–22 w koszu (tabela `leads`);
  - pakiety 232–234 z pozycjami (`offer_packages`, `offer_package_items`);
  - prośba o projekt 1 (`lead_project_requests`);
  - wydarzenie 6130 (`calendar_events`, po DELETE z API dalej było w tabeli);
  - konta 281–285 z sesjami i handlowcy 91–92;
  - 108 wpisów `activity_log` po ID encji i kontach testowych.
- **Weryfikacja:**
  - zapytaniem DB (`verify.mts`): 0 wierszy z „QA-PIPE” albo z tymi ID w 18 tabelach/przekrojach;
  - przez API (tymczasowe konto admin, potem usunięte): `GET /leads, /leads?stage=wygrany, /offers, /orders, /objects, /contractors, /monitoring, /offers/packages, /contacts` → 0 trafień.
- **Pozostaje** zużyta numeracja ofert/WZ (OF/2026/11/001–006 i numery dokumentów magazynowych), o ile liczniki nie są liczone z MAX.
