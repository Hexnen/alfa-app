# Test ryzyka na dev — T1: zlecenia i kartoteka na prawdziwych danych (2026-11-26)

Stan: HEAD 65b5c3b + niezacommitowane poprawki fali (L, L2, L3, K, K2). Żywy dev (front :4000, backend :4001), prawdziwa kartoteka (382 obiekty na starcie). Nic w kodzie nie zmieniałem. Orkiestrator przywraca bazę z kopii.
Konta (metoda z ADV3-UI): admin `users` 309 (`t1-admin@example.invalid`, wiersz + `createSession`), przez `POST /admin/users` biuro **315** (orders/objects/contractors/contracts/analityka/*/cma/kadry/handlowy/*) i handlowiec **314** (handlowy/*), handlowiec w słowniku `salespeople` **98**. Logowanie nic nie zablokowało.
Dowody: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/t1/` (skrypty `s2*.mjs`, `s3*.mjs`, `s4*.mjs`, `s5*.mjs`, `s6.mjs`, `s7.mjs`, `p5.cjs`; zrzuty 1366 px w `shots/`, migawki stanu w `snaps/`).

## WERDYKT

**Nic KRYTYCZNEGO. Jedna rzecz WYSOKA warta decyzji przed wypchnięciem (W1).** Rdzeń modelu z fali (było → będzie, „Wprowadź do kartoteki”, korekta po wprowadzeniu, potwierdzenia obniżek i wcześniejszego wprowadzenia, powrót z anulowanych, ręczna zmiana kartoteki między krokami, brak dubli przy drugim kliknięciu, KPI „Wygrane” na pulpicie i kanbanie) działa na prawdziwych obiektach dokładnie wg kontraktu. Kartoteka po „Wprowadź” = to, co pokazuje tabela zlecenia. Nic poza tym się nie zmieniło. Analityka zgadza się co do złotówki (suma delt 2 900 zł na moich aktywnych obiektach + 8 500 zł nowych obiektów oczekujących = +11 400 zł, tyle samo w przekroju „wszystkie”). 0 × 5xx w logu backendu, 0 błędów strony w konsoli.

**W1 (WYSOKA):** biuro nie może zleceniem dopisać usługi do istniejącego obiektu. Dotyczy kamer na obiekcie bez kamer, GI i wideorecepcji. Zaznaczenia w formularzu nic nie dają, a przyrost kwoty trafia do złej linii, np. GI do OFI albo ZDW. Mail do klienta mówi o usłudze, której kartoteka nie dostanie. Danych nie psuje to po cichu, bo tabela przed „Wprowadź” pokazuje tylko kwotę. Biuro nie ma jednak jak tego zrobić poprawnie. To nie regresja tej fali, tylko luka całego modelu „zlecenie zmiana” z v1.25.x. Albo naprawić przed wypchnięciem, albo przynajmniej pokazać ostrzeżenie i ukryć przełączniki na obiekcie z kartoteki.

## Zarzuty

### W1 — WYSOKA: „Nowe zlecenie” (dialog na /orders) na istniejącym obiekcie gubi dopisywane usługi i liczbę kamer
**Kroki i dowody:**
- **O3**, zlecenie 428, obiekt 1237 Auchan Brwinów (bez kamer, SSWiN, 260 zł): „Czy montaż kamer” = Tak, 3 kamery, 500 zł. Migawka i karta pokazują tylko „Abonament ZDW 260 → 500”. Kamer nie ma. Po „Wprowadź” obiekt ma 500 zł, 0 kamer i żadnego okresu kamer. Edycja zlecenia 3 → 4 kamery nic nie daje (0 ostrzeżeń).
- **O4**, zlecenie 429, obiekt 1232 Aptekarz (sama OFI 30 640 zł): „Grupa interwencyjna” = Tak, 31 640 zł. Karta pokazuje „Abonament OFI 30 640 → 31 640”, okresu GI nie ma. Po wprowadzeniu analityka ma +1000 zł w OFI zamiast w GI (przekrój GI = 0).
- **O9**, zlecenie 434, obiekt 1294 GLOK BRUZDOWA: „Wideo recepcja” = Tak, 904 → 1104 zł. Okresu wideorecepcji nie ma, +200 zł poszło do ZDW.
- **O10**, zlecenie 435, obiekt 1417 SAFETOWER GARBY: GI bez kwoty. Brak migawki, brak karty, brak ostrzeżenia. Po dopisaniu kwoty (430 → 700) karta pokazuje „Abonament ZDW 430 → 700”, a GI dalej nie ma. Mail do klienta (`GET /orders/435/mail-preview`) mówi „ZAKRES USŁUGI – Grupa interwencyjna, 700 zł”.

**Przyczyna:**
- `frontend/src/components/OrderForm.tsx:464` (`showServicesEditor = createObject && !order`) i `:530`: dla obiektu z kartoteki leci `objectServices: []`, a przełączniki `isCameraInstallation` / `interventionGroup` / `videoReception` nie zamieniają się w usługi;
- `src/services/orders.ts:787`: `services` bierze wyłącznie `orderPeriods`;
- przy edycji backend uznaje okresy odtworzone z przełączników za brak zmiany (model L2, `src/routes/orders.ts` ok. 1112).

Dialog dodatkowo pisze przy obiekcie „Usługi zmienisz w kartotece obiektu — zlecenie ich nie nadpisuje” (`OrderForm.tsx:897`), co przeczy przyciskowi „Wprowadź do kartoteki”.

**Zrzuty:** `s2-O3-card.png`, `s2-O4-card.png`, `s2-O9-card.png`, `s3h-card.png`.

### Ś1 — ŚREDNIA: mniej kamer w zleceniu jest po cichu pomijane przy zakładaniu
Zlecenie 446 na obiekt 1489 (9 kamer): 5 kamer, 3000 zł. `POST` zwraca `warnings: []`, a karta pokazuje tylko „Abonament ZDW 3250 → 3000”. Komunikat „zmniejszenia rób w kartotece” istnieje tylko w `PUT` (L11/ADV-L9), w `POST` go nie ma. „Zdjęcia usługi” zleceniem zrobić się nie da w ogóle, nigdzie o tym nie piszemy. Zrzut `s2c-card.png`.

### Ś2 — ŚREDNIA: data zmiany w przyszłości — kwota wchodzi od razu, kamery dopiero w dniu zmiany, a komunikat mówi co innego
Zlecenie 444, obiekt 1449 SM DEMBUD (1 kamera, 1480 zł): +2 kamery, 1880 zł, 12 mies., od 26.12.2026.
- **Przed wprowadzeniem** karta mówi: „Kartoteka obiektu pokazuje jeszcze stan „było”. Zmiany wejdą od 26.12.2026. Najlepiej wprowadzić je w tym dniu.” To jest uczciwe.
- **„Wprowadź”** daje 409 `APPLY_BEFORE_EFFECTIVE` i okno: „Wprowadzenie dziś zmieni kwoty i usługi obiektu już teraz — przed terminem (także w analityce i abonamencie)” → „Wprowadź mimo to”. Przy obniżce (O6, obiekt 1383) dochodzi drugie okno z obniżkami, razem 3 kliknięcia.
- **Po wprowadzeniu:**
  - kwota 1880 zł od razu (API, lista, analityka: przychód 1880);
  - koniec umowy 26.12.2027;
  - kamery w API, na liście, we flagach i w wadze CMA: **1**. Okres +2 jest „zaplanowany” od 26.12;
  - nagłówek karty obiektu pokazuje **„Kamery 3”**, bo `ObjectDetails.tsx:470` (`activeServiceFlagsOf` liczy okres zaplanowany).

**Rozjazd:** przez miesiąc przychód jest za 3 kamery, a usługa i koszt za 1. Karta obiektu i lista pokazują różne liczby kamer. Komunikat twierdzi, że usługi zmienią się „już teraz”, a nie zmieniają się. Przy obniżce O6 kwota 2800 obowiązuje od razu (analityka −400 zł), choć zmiana jest od 26.12.

Ta sama rzecz bez żadnego potwierdzenia dzieje się przy **odnowieniu** z datą przyszłą: szansa 52, obiekt 1514, start 1.12.2026. Wygrana od razu zapisała 2100 zł i koniec umowy 1.12.2027, bez odpowiednika `APPLY_BEFORE_EFFECTIVE`.

**Zrzuty:** `s6-card-before.png`, `s6-apply0.png`, `s6-apply1.png`, `s6-object-card.png`.

### Ś3 — ŚREDNIA: KPI „Wygrane” — lejek w analityce ≠ pulpit/kanban po edycji zlecenia nowego obiektu
Pięć wygranych handlowca 98: rozbudowa +400, jednorazowa 0 (wdrożenie 4000), odnowienie +100, nowy obiekt 1500, archiwalny kontrahent 800. Po wygranej wszędzie 2800 zł / 5 szans / wdrożenia 4000 zł, zgodnie z oczekiwaniem.

Potem edycja:
- zlecenie 440 (rozbudowa) 3250 → 3300: KPI +450, liczone poprawnie od pierwotnego „było”;
- zlecenie 442 (nowy obiekt) 1500 → 1600.

Wynik: pulpit i kanban pokazują **2950**, a `GET /analytics/lejek` pokazuje **2850**. Przyczyna: dla `nowy_obiekt` lejek bierze `leads.estimated_monthly` (`src/routes/analytics.ts:1598–1602`), a pulpit `orders.monthly_amount` (`WON_MONTHLY_SQL`, `src/routes/leads.ts:609`).

### Ś4 — ŚREDNIA: edycja kwoty zlecenia „nowy obiekt” po cichu rozjeżdża zlecenie i kartotekę
Zlecenie 442 (wygrana, obiekt 1900 założony z 1500 zł) → edycja na 1600 zł. `PUT 200`, `warnings: []`. Obiekt zostaje na 1500 zł. Przycisku „Wprowadź” nie ma (tylko `kind=zmiana`), ostrzeżenia też nie.

### Ś5 — ŚREDNIA: zlecenie na obiekt nieaktywny albo kontrahenta archiwalnego bez słowa
- **O8**, zlecenie 433: obiekt 1217 (nieaktywny) → „Wprowadź” zmienia kwotę 450 → 500 na obiekcie nieaktywnym. Obiekt zostaje nieaktywny, a analityka tej zmiany nie widzi.
- **O11**, zlecenie 436: obiekt 1556 kontrahenta archiwalnego 725 → kwota 2500 → 2600. Kontrahent zostaje archiwalny.
- Dla porównania wygrana szansy na kontrahenta archiwalnym 350 go **reaktywuje** (`active=1`, szansa 54).

Nigdzie nie ma ostrzeżenia „obiekt nieaktywny / kontrahent w archiwum”.

### Ś6 — ŚREDNIA: /orders/formularz nie umie zlecenia na istniejący obiekt — po cichu zakłada duplikat
Kreator przyjmuje istniejącego kontrahenta („Użyj tego”), ale obiekt zakłada zawsze nowy (`OrderIntakeForm.tsx:509`, `createObject: leadObjectId === null`). Próba dla Bona-Agra (NIP 1250033828, nazwa „Bona-Agra”) dała zlecenie 437 i **drugi obiekt 1897 „Bona-Agra”** (status oczekujący) obok 1245. Nie było podpowiedzi „ten kontrahent ma już obiekt o tej nazwie”. Scenariusze 2 z /orders/formularz da się więc zrobić tylko dialogiem na liście zleceń. Kreator działa poprawnie dla nowych obiektów: GI/OFI z osobną kwotą → obiekt 1898 ma ZDW 2200 / OFI 2000 / GI 800 / dzierżawę 300 / koniec 26.11.2029. GI bez kwoty → obiekt 1899 ma ZDW 900 i ostrzeżenie, ale dopiero na ekranie „Utworzono zlecenie” (zrzut `s2b-B-done.png`).

### Ś7 — ŚREDNIA: płatnik ≠ właściciel — reguła w UI niewidoczna, jedyne wyjścia to duplikat albo przepięcie obiektu (wyniki p. 5 niżej)

### N1 — NISKA: okno „Wprowadzić zmiany…” kończy się zdaniem „Tego nie da się zrobić drugi raz.”
Po fali korekty wprowadza się wielokrotnie. Zdanie myli (`OrderApplyToObject.tsx:222`).

### N2 — NISKA: anulowane zlecenie, które było już wprowadzone, nadal pokazuje „Wprowadzono do kartoteki”
Karta pokazuje też nowe warunki, których w kartotece nie ma. Zlecenie 432 po anulowaniu i edycji 1895 → 1995: karta „Wg zlecenia 1995 · Wprowadzono…”, kartoteka 1895. Ostrzeżenie z `PUT` mówi prawdę. Brak też informacji, że anulowanie nie cofa kartoteki.

### N3 — NISKA: mail ze zlecenia-zmiany brzmi jak mail o montażu
- O6 (obniżka 3200 → 2800, zlecenie 431): „Skontaktujemy się… w sprawie uzgodnienia terminów montażu”. Nie ma słowa o obniżce.
- Rozbudowa 4 → 7 (zlecenie 426): „Kamery: 7 szt. – Montaż kamer”. Klient może zrozumieć, że montujemy 7 kamer.

### N4 — NISKA: draft umowy ZDW nie zgadza się ze zleceniem
Prefill bierze dane z kartoteki, nie ze zlecenia:
- abonament to tylko linia ZDW: 438 → 2200 przy zleceniu 5000 z OFI/GI i dzierżawą 300;
- 440 → 3250 przy zleceniu 3300, bo korekta jeszcze niewprowadzona;
- e-mail do faktur jest z kontrahenta, nie ze zlecenia (440: `j.manastyrski@…` zamiast `t1-faktury@…`);
- wzór ZDW nie ma pola długości ani końca umowy, więc nie ma czego porównać z „× 24 mies.” w mailu.

### N5 — NISKA: brak „Edytuj” na karcie zlecenia
Edycja jest tylko z ołówka na liście, a to na karcie biuro widzi „do wprowadzenia”.

### N6 — NISKA: „Wartość mies.” na liście i w API (`monthlyValue`) nie wlicza dzierżawy, a analityka ją wlicza
Obiekt 1898: 5000 zł na liście i 5300 zł w analityce (`abonament-split.ts:169`).

### N7 — NISKA: pomieszane formaty `objects.updatedAt`
Format `2026-09-07 15:28:05` obok `2026-11-26T22:07:30.817Z` (apply pisze ISO).

### Info (bez zarzutu)
- Koszt CMA nie reaguje na dzisiejsze zmiany kamer. Waga CMA liczy się z okresów w miesiącu płacowym (2026-08), tak zaprojektowano.
- Obiekty „oczekujące” z nowych zleceń liczą się od razu do przychodu „bieżące” w analityce (n 241 → 246).

## Tabela: scenariusz × obiekt

| # | Obiekt (id) — dlaczego | Scenariusz | Zlecenie | Wynik |
|---|---|---|---|---|
| O1 | 1371 MULTIDECOR — kamery+SSWiN+OFI, 3 okresy | rozbudowa 4→6, 2890→3290, dziś | 426 | OK (+ okres #2, drugie apply 409) |
| O1 | 1371 | S3: notatka+telefon / kwota 3490 / apply / powrót 3290 (obniżka) / ręczne 3300 w kartotece + kamery 7 | 426 | OK (wprowadzone zostaje; korekta „3290→3490”; potwierdzenie obniżki; `SNAPSHOT_STALE`, ręczne 3300 zostaje) |
| O2 | 1245 Bona-Agra — 3 okresy, OFI bez kwoty OFI | serwis bez zmian | 427 | OK (brak karty, nic nie zmienione) |
| O3 | 1237 Auchan Brwinów — bez kamer | kamery 3 + kwota | 428 | **BŁĄD W1** (kamery zgubione) |
| O4 | 1232 Aptekarz — sama OFI | GI + kwota | 429 | **BŁĄD W1** (+1000 do OFI, brak GI) |
| O5 | 1386 BORCASH — kwota bez usług | kwota 100→150, data wstecz 1.10 | 430 | OK |
| O6 | 1383 Osiedle Regaty — 3 okresy | obniżka 3200→2800, za 30 dni | 431 | OK z potwierdzeniami; Ś2 (kwota od razu) |
| O7 | 1215 AGROBEX — okresy szacowane | rozbudowa 2→4, 24 mies.; S3: anuluj → edycja → odanuluj → apply | 432 | OK (korekta po przywróceniu, koniec umowy 2028-11-26); N2 |
| O8 | 1217 AITower — obiekt nieaktywny | kwota 450→500 | 433 | działa, Ś5 (brak ostrzeżenia) |
| O9 | 1294 GLOK BRUZDOWA — agencja, 49 obiektów kontrahenta | wideorecepcja + kwota | 434 | **BŁĄD W1** |
| O10 | 1417 SAFETOWER GARBY — NOW-BUD, okresy szacowane | GI bez kwoty, potem z kwotą | 435 | **BŁĄD W1** (brak ostrzeżenia, GI nigdy nie wchodzi) |
| O11 | 1556 IDM SA — kontrahent archiwalny 725, obiekt nieaktywny | kwota 2500→2600 | 436 | działa, Ś5 |
| O12 | 1449 SM DEMBUD | rozbudowa +2 za 30 dni | 444 | Ś2 |
| O14 | 1489 Toyota Blizne | mniej kamer 9→5 + obniżka | 446 | Ś1 (cicho, niewprowadzone) |
| F1 | 1245 przez /orders/formularz | zlecenie na istniejący obiekt | 437 | **Ś6** (duplikat 1897) |
| F2 | nowy 1898 (kontrahent BORCASH) | GI 800 + OFI 2000 + dzierżawa 300/24 + 36 mies. | 438 | OK |
| F3 | nowy 1899 | GI bez kwoty | 439 | OK (ostrzeżenie po zapisie) |
| L1 | 1489 Toyota Blizne (CYGAN) | wygrana rozbudowa 7→9, 3250, potem edycja 3300 | szansa 50 / zl. 440 | OK (KPI +400 → +450, korekta do wprowadzenia) |
| L2 | 1510 Metropoint | sprzedaż jednorazowa (wdrożenie 4000) | 51 / 441 | OK (KPI 0 / wdrożenia 4000, kartoteka bez zmian) |
| L3 | 1514 Villa Onyx | odnowienie (biuro) 2000→2100 od 1.12 | 52 | OK; Ś2 (wchodzi od razu, bez potwierdzenia) |
| L4 | nowy 1900 dla TOYOTA BIELANY (867) po NIP-ie | wygrana nowy obiekt 1500, edycja 1600 | 53 / 442 | Ś3, Ś4 |
| L5 | nowy 1901 dla archiwalnego ATHLON (350) | wygrana → reaktywacja kontrahenta | 54 / 443 | OK (`active=1`) |

Kontrahenta bez NIP-u w kartotece nie ma: kolumna jest NOT NULL, wszystkie 624 rekordy mają 10 cyfr. Przypadku nie da się odtworzyć. Okresu GI i dzierżawy nie miał przed testem żaden obiekt (0 i 0), więc powstały w testach (F2, F3).

KPI „Wygrane” (handlowiec 98):

| Moment | Pulpit | Kanban | `stats/pipeline` | Lejek (analityka) | Uwagi |
|---|---|---|---|---|---|
| przed | 0 | 0 | 0 | 0 | |
| po 5 wygranych | 2800 | 2800 | 2800 | 2800 | zgodnie z oczekiwaniem: 5 szans, wdrożenia 4000 |
| po edycjach | 2950 | 2950 | 2950 | **2850** | Ś3 |

## P. 5 — płatnik ≠ właściciel obiektu (odczyt kartoteki + UI)

Liczby z kartoteki (382 obiekty sprzed testu):

| Grupa | Obiekty | W tym aktywne | Uwagi |
|---|---|---|---|
| GLOK (411) | 49 | 29 | |
| NOW-BUD / SAFETOWER (724) | 33 | 11 | |
| DES (413) | 9 | 4 | |
| **Agencje jako płatnik, razem** | **91** | **44** | 91 obiektów GLOK/NOW-BUD ma w notatkach „Fakturowanie zbiorcze: <agencja>” |
| Inni kontrahenci-agencje z obiektami: KOBRA SECURITY (646), SZTABA SECURITY (847) | 7 + 5 | | |
| Wieże SAFETOWER przypisane najemcy zamiast NOW-BUD | 9 | | np. 1283 „FARMA PV GTE … (Wieża od SAFETOWER NOW-BUD)” → GTE, 1407–1411 → CAMNET, 1412, 1414 |
| Nazwa obiektu bez wspólnego słowa z kontrahentem (heurystyka, dużo fałszywych trafień) | 68 | 47 | np. 1237 „Auchan Brwinów” → A46 (franczyzobiorca), 1236 „Atende” → SCARTON POLAND I, 1213/1214 „7RSA” → INDUSTRIAL CENTER 32 / PDC 84, 1234/1235 „ASILI” → WMC SPV 14 |
| Nazwy z innym podmiotem w nawiasie (poza agencjami) | 21 | | |
| Notatki obiektów ze słowami płatnik / faktura zbiorcza / pośrednik / agencja | 73 | | |
| Notatki kontrahentów z tymi słowami | 4 | | agencje GLOK, SZABEL, EGIDA, GROM |

**UI:**
- Dialog „Nowe zlecenie” po NIP-ie pokazuje wyłącznie obiekty tego płatnika (zrzut `s5-dialog-objects.png`: Toyota Bielany widzi tylko swoich 10). Cudzego obiektu nie da się wybrać.
- W edycji zlecenia pole NIP jest zablokowane.
- `ORDER_PAYER_NOT_OWNER` jest więc z UI nieosiągalne. Przez API komunikat jest zrozumiały: „Obiekt „GLOK BRUZDOWA” należy do „AGENCJA OCHRONY "GLOK"…” — płatnikiem zlecenia na ten obiekt jest jego kontrahent”.
- Biuro, które chce przyjąć zlecenie od klienta końcowego na obiekt agencji, nie dostaje żadnego komunikatu. Po prostu nie widzi obiektu. Wyjścia są dwa i oba złe:
  - zaznaczyć „Utwórz nowy obiekt”, co daje duplikat z pustą historią i drugi wpis w CMA/analityce;
  - najpierw przepiąć obiekt w kartotece na nowego kontrahenta. Obiekt wypada wtedy z faktury zbiorczej agencji i z jej analityki.

**Ocena:**
- W bieżącej pracy reguła nie blokuje, bo kartoteka konsekwentnie ma agencję jako płatnika 91 obiektów, a zlecenia do nich wystawia się na agencję.
- Blokuje realny przypadek „klient końcowy przejmuje płatność” albo „agencja zamawia rozbudowę, a fakturę chce klient”. Dla 44 aktywnych obiektów agencji i 9 wież najemców nie ma na to ścieżki poza przepięciem obiektu.
- Brakuje podpowiedzi w dialogu w stylu „obiekt o tym adresie/nazwie należy do X”.
- Decyzja właściciela w sprawie agencji nadal otwarta (`PIPELINE-LEADOW-DECYZJE.md`, „Otwarte” pkt 1).

## Co jest mylące dla biura (zebrane)
1. Przełączniki „Czy montaż kamer / Grupa interwencyjna / Wideo recepcja” na obiekcie z kartoteki wyglądają jak dopisanie usługi, a nic nie robią (W1). Do tego napis „Usługi zmienisz w kartotece obiektu — zlecenie ich nie nadpisuje” obok przycisku „Wprowadź do kartoteki”.
2. Ostrzeżenie o mniejszej liczbie kamer pojawia się dopiero przy edycji, nie przy zakładaniu (Ś1).
3. Okno „wcześniejszego wprowadzenia” obiecuje zmianę usług „już teraz”, a zmieniają się tylko kwoty. Karta obiektu pokazuje kamery zaplanowane, lista nie (Ś2).
4. Dwa kolejne okna potwierdzeń (data, potem obniżka) zamiast jednego.
5. Karta zlecenia z korektą ma dwie tabele: duża zielona „Przed zleceniem → Wg zlecenia” (+600) i żółta ramka „do wprowadzenia zostaje 3290 → 3490”. Liczba na górze nie jest tym, co wejdzie (zrzut `s3b-card.png`), choć tekst to wyjaśnia.
6. „Tego nie da się zrobić drugi raz” w oknie wprowadzenia (N1).
7. Anulowane zlecenie dalej wygląda na „Wprowadzone”, a anulowanie nie cofa kartoteki (N2).
8. Edycja kwoty zlecenia nowego obiektu nie mówi, że kartoteka zostaje po staremu (Ś4).
9. Brak ostrzeżeń o obiekcie nieaktywnym i kontrahencie w archiwum (Ś5).
10. /orders/formularz bez wyboru istniejącego obiektu, bez ostrzeżenia o duplikacie (Ś6).
11. Mail „terminy montażu” przy samej zmianie kwoty. Mail „Kamery: 7 szt. – montaż” przy +3 (N3).
12. Edycja tylko z listy, nie z karty zlecenia (N5).
13. Lista „Wartość mies.” ≠ analityka przy dzierżawie (N6).

## Konsola i log backendu (p. 8)
- Konsola przeglądarki (wszystkie przebiegi Playwrighta): 0 × `pageerror`. Jedyne błędy to „Failed to load resource: 409” przy zamierzonych 409 z „Wprowadź” (obniżki, data, `SNAPSHOT_STALE`).
- `/tmp/alfa-backend.log` (3751 linii, także ruch T2): 0 × 5xx, 0 stack trace'ów.
- 4xx:
  - 15 × 409 apply (zamierzone);
  - 1 × 400 `POST /orders` (mój test `ORDER_PAYER_NOT_OWNER`);
  - 1 × 400 `POST /leads` (handlowiec bez `contractorNip` — „Klienta spoza Twojego portfela wskaż po NIP-ie”, zgodnie z regułą);
  - reszta to 409/400 designera i szans T2.

## Rekordy T1 (do przywrócenia bazy)
- users 309, 314, 315; salespeople 98;
- zlecenia 426–446;
- szanse 50–54;
- obiekty utworzone: 1897 (duplikat Bona-Agra), 1898, 1899, 1900, 1901;
- zmienione prawdziwe obiekty: 1371, 1237, 1232, 1386, 1383, 1215, 1217, 1294, 1556, 1489, 1514, 1449;
- kontrahent 350 reaktywowany.
- Zlecenie 445 (obiekt 1488) powstało przez pomyłkę selektora testu, nie zostało wprowadzone.
