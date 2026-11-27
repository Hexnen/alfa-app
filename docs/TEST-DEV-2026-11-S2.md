# Test adwersarza S2 — poprawki ekipy S (zlecenia biura, arkusz wygranej), 2026-11-27

## WERDYKT: można wypchnąć

Nie ma zarzutów KRYTYCZNYCH ani WYSOKICH. Główne poprawki S działają:
- S-1: ostrzeżenia po edycji widać na ekranie;
- S-2: KPI liczy się zgodnie;
- S-4: podział GI/OFI w edycji;
- S-5: czyszczenie pól z podpowiedzią „obowiązuje …”.

Niezmiennik „kartoteka dostaje tylko to, co widać” trzyma. Zapis „na pusto” 91 zleceń (61 prawdziwych z kopii i 30 fikstur, w tym po „Wprowadź”) nie zmienił żadnego pola. Nie było też fałszywych ostrzeżeń.

Dwie ŚREDNIE warto poprawić przed albo zaraz po wypchnięciu:
- **S2-1:** komunikat każe zaznaczyć „bez abonamentu”, a tego pola w arkuszu nie ma;
- **S2-2:** reguła adresu odrzuca legalne adresy wiejskie („12”, „7e”, „5/7”), a komunikat tego nie wyjaśnia.

**Środowisko:**
- kod: HEAD 65b5c3b z niezacommitowanymi poprawkami fali;
- backend: własny, na kopii `data/alfa.db` (`better-sqlite3 backup`, tylko odczyt źródła), port 47993, uruchomiony przez `src/routes/index.js` bez `src/index.ts`;
- front: własny vite, port 47390;
- przeglądarka: headless Chromium 1208, 1440 px i 390 px (iPhone 13, dotyk);
- designera nie ruszałem.

Serwery ubiłem po PID. Harness, wyniki i zrzuty są w `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/s2/`:
- skrypty: `matrix.mts`, `kpi.mts`, `addr.mts`, `fx.mts`, `s1.mjs`, `s45.mjs`, `s4b.mjs`, `win.mjs`, `reg.mjs`, `create.mjs`;
- wyniki: pliki `*.txt` i `*.out`.

**Log backendu:** 4237 żądań, **0 × 5xx**. Pozostałe odpowiedzi:
- 400 (135) to zamierzone próby z macierzy i bramek;
- 409 (6) to zamierzone „obniżki do potwierdzenia” przy „Wprowadź”;
- 404 (1) to `designer.html` z vite.

PAGEERROR: 0 we wszystkich przebiegach.

## Zarzuty

### S2-1 — ŚREDNIA (częściowo regres po S-3): „albo zaznacz „bez abonamentu”” bez pola do zaznaczenia
**Przyczyna:**
- `frontend/src/components/sales/LeadWinSheet.tsx:461`: `subRequired` (checkbox `win-no-subscription`) wynika WYŁĄCZNIE z `prefill.required`, czyli z kwoty w chwili otwarcia arkusza;
- backend (`src/routes/leads.ts:2449`) ocenia kwotę z zapisu.

Gdy prefill ma kwotę (oferta z pozycją miesięczną albo szacunek szansy przy „bez oferty”), a użytkownik ją wyczyści, wpisze 0 albo 0,004, backend zwraca 400: „Uzupełnij przed wygraną: abonament (zł/mies.) — albo zaznacz „bez abonamentu””. Checkboxa nie ma ani przed odmową, ani po niej (`win.mjs`, W2 i W3, `reqAfter: 0`). Przy wartościach 0 i 0,004 pole nie jest nawet czerwone (`data-missing` = 0).

**Kroki:**
1. Szansa bez szacunku, usługa Kamery, oferta z abonamentem 300 zł.
2. Arkusz wygranej: ✎ przy abonamencie, wpisz „0”, kliknij „Wygrana — utwórz zlecenie”.
3. Pojawia się komunikat o checkboxie, którego nie ma.

Wariant W3: szacunek 420, „bez oferty”, kwota 0. Ten sam efekt.

**Wyjście:** wpisać kwotę ≥ 0,01 albo przełączyć na „bez oferty”. To drugie pomaga tylko przy szansie bez szacunku, bo wtedy prefill ma pustą kwotę i checkbox się pojawia. Przy szansie z szacunkiem (W3) „sama sprzedaż” jest niemożliwa bez zmiany szacunku na karcie.

**Regres czy stan sprzed:**
- W2 (szansa bez szacunku) to regres po S-3: przed S bramka działała tylko przy `estimatedMonthly > 0`, więc zapis przechodził;
- W3 to stan sprzed S (T2-7), ale komunikat z „zaznacz” jest nowy.

**Kierunek:** pokazywać checkbox także wtedy, gdy `serverMissing` zawiera `monthlyAmount` albo gdy kwota w arkuszu jest < 0,01 przy usłudze abonamentowej na nowym obiekcie.

### S2-2 — ŚREDNIA (regres po S, „Niskie: adres”): legalne krótkie adresy odrzucone, komunikat nie mówi dlaczego
**Przyczyna:** `src/routes/leads.ts:2391` `addressOk` wymaga co najmniej 3 liter lub cyfr.

**Wynik przez API (`addr.mts`):**

| wynik | adresy |
|---|---|
| **odrzucone** | „12”, „11”, „7e”, „2a”, „5/7”, „ab”, „ul.”, „🏠🏠🏠”, „---”, ZWSP×3, „​ab​” |
| przyjęte | „Łódź”, „a 1 b”, „1 2 3”, „nr 5”, „Al. 3”, „dz. 12”, „Rynek 1”, „ul. Ą 1”, „١٢٣”, NBSP+„ab1” (zapisane przycięte) |

Adres złożony z samego numeru przy mieście-wsi („Łęki”, adres „12”) to w Polsce normalny przypadek.

**W UI (`win.mjs`, W5):** wpisuję „12” i zapisuję. Komunikat brzmi „Uzupełnij przed wygraną: adres obiektu”, a pole z wartością „12” **nie jest zaznaczone na czerwono** (`data-missing` = 0, bo pole jest dotknięte i niepuste, `LeadWinSheet.tsx` ok. 484). Użytkownik nie wie, co poprawić. Zrzut: `w5-addr.png`.

**Kierunek:**
- wymagać ≥ 1 cyfry albo ≥ 2 liter;
- albo liczyć adres razem z miastem;
- komunikat w stylu „adres musi zawierać ulicę albo numer (np. „Łęki 12”)”.

### S2-3 — NISKA (regres po S-1): podwójny komunikat po przywróceniu zlecenia z anulowanych
Przywrócenie wprowadzonego zlecenia (status Anulowane → Nowe) pokazuje dwa zdania o tym samym:
- frontowe: „Zlecenie było już wprowadzone… wprowadź zmianę ponownie”;
- z backendu: „Zlecenie przywrócone z anulowanych — zmiana do wprowadzenia…: Abonament ZDW 700 zł → 800 zł”.

Filtr duplikatu `frontend/src/pages/Orders.tsx:345` (`/wprowadzone/i`) nie łapie słów „przywrócone… do wprowadzenia”. Przed S-1 ostrzeżenie backendu w ogóle nie dochodziło do ekranu. (`s1.mjs` B3b)

### S2-4 — NISKA (stan sprzed, odsłonięty przez S-1): „Pusta liczba kamer … zostaje 2” przy kartotece 4
Zlecenie na obiekcie z 4 kamerami:
1. Wcześniejsza edycja wpisała 2 kamery. Zlecenie trzyma 2, migawka 4 (stan docelowy przycięty do kartoteki).
2. Wyczyszczenie pola daje komunikat „zostaje 2 (łączny stan docelowy obiektu)”.

Faktyczny stan docelowy to 4. Tekst bierze `cur.cameraCount` (`src/routes/orders.ts:1237`). Podgląd w oknie mówi to samo („zostaje 2”, `OrderForm.tsx`, `keepHint("cameraCount")`). Kartoteka dostaje poprawne 4, więc myli tylko tekst. (`s1.mjs` B5)

### S2-5 — NISKA (S-2): po cofnięciu wygranej „bez abonamentu” szacunek szansy przepada
Wygrana z `noSubscription` zapisuje `estimated_monthly = 0` (`src/routes/leads.ts:3570`). Szansa B miała szacunek 420. Cofnięcie wygranej wygląda tak:
1. usunięcie zlecenia (FK `set null`);
2. etap → Negocjacje (200).

Szansa wraca do lejka z abonamentem **0** (pulpit „Negocjacje 2 · 420” zamiast 840). Ponowna wygrana bez oferty startuje z pustą kwotą.

Wygrana z kwotą nadpisywała szacunek już wcześniej (QA W5), więc to ten sam wzorzec, tylko teraz również dla „bez abonamentu”. Ścieżka cofnięcia jest rzadka i wymaga usunięcia zlecenia. (`kpi.mjs`)

### S2-6 — NISKA (stan sprzed, S-6 niedokończone): „bez abonamentu” + 0,004 zł zapisuje 0,004 jako abonament
`noSubscription: true` z kwotą 0,004 daje:
- zlecenie `monthly_amount = 0.004`;
- obiekt ZDW (albo GI/OFI) 0,004;
- szansę `estimated_monthly = 0`.

`amountError` nadal nie zaokrągla do grosza. Na obiekcie z kartoteki (sprzedaż jednorazowa) 0,004 trafia do zlecenia „zmiana” i do szansy (macierz n=186–236).

### S2-7 — NISKA (sprzeczność bez skutku): „bez abonamentu” zaznaczone + kwota 500 → abonament 500 bez słowa
Checkbox zostaje zaznaczony, a body niesie `noSubscription: true, monthlyAmount: 500`. Backend po cichu bierze kwotę: zlecenie 500, szansa 500, dziennik bez „bez abonamentu”. Wynik jest rozsądny (kwota wygrywa), ale arkusz powinien albo odznaczyć checkbox po wpisaniu kwoty, albo zablokować pole. (`win.mjs` W6, macierz n=8–40)

### S2-8 — NISKA (stan sprzed, odsłonięty przez S-4): przesunięcie kwoty z ZDW do GI/OFI wymaga potwierdzenia „obniżki”
GI 500 → 700 przy łącznym 3 900 (ZDW 3374 → 3200) daje przy „Wprowadź” okno „To zlecenie OBNIŻA warunki”. Łączny abonament przy tym rośnie. Potwierdzenie działa i kartoteka = migawka (`s4b.mjs`). To samo dzieje się przy OFI. Do decyzji: czy obniżka jednej linii przy niezmienionej albo wyższej sumie ma pytać.

### S2-9 — NISKA (S-4): wyczyszczone „w tym GI” nie pokazuje wartości obowiązującej
Pole GI wyczyszczone przy zmianie łącznej kwoty (3 874 → 3 974) daje:
- podgląd `order-terms-preview` jest pusty (nie ma linii podziału);
- migawka zostaje z GI 500 i ZDW 3474;
- po ponownym otwarciu pole znów pokazuje 500.

Kartoteka dostaje to, co pokazuje okno „Wprowadź” (GI 500), więc niezmiennik trzyma. W edycji brakuje jednak podpowiedzi albo placeholdera „obowiązuje 500”, jakie mają kwota i dzierżawa (S-5). Drobiazg: GI −5 pokazuje w podglądzie „GI −5,00 zł, ZDW 3879” bez ⚠. Zapis i tak odrzuca: „nie może być mniejsze niż 0”. (`s45.mjs` S4-3/S4-4)

## Wyniki po obszarach

**S-1 ostrzeżenia** (`s1.mjs`, 1440 px):
- każde ostrzeżenie widać:
  - mniej kamer (przed wprowadzeniem i po nim, z podglądem ⚠);
  - edycja zlecenia nowego obiektu (notka w oknie i „Kartoteka obiektu nie została zmieniona”);
  - anulowanie z edycją („anulowane…” i „po przywróceniu…”);
  - przywrócenie;
  - „wprowadź ponownie” (raz, bez dubla z frontem);
  - pusta liczba kamer;
- po odświeżeniu ostrzeżenia nie wracają; zapis bez zmian = 0 ostrzeżeń;
- wygrana: ostrzeżenie „GI obok innych usług bez „w tym GI”” widać w `win-done-warnings`;
- obiekt nieaktywny i kontrahent w archiwum ostrzegają tylko przy przyjęciu (POST), nie przy edycji. Zgodne z T1-Ś5.

**S-2 KPI** (`kpi.mjs`): dla handlowca policzyłem wygrane w czterech wariantach:
- z kwotą 500;
- „bez abonamentu” przy szacunku 420;
- „stara” (zlecenie bez kwoty, szacunek 420);
- „bez abonamentu”, a potem kwota 300 dopisana na zleceniu.

| widok | wynik |
|---|---|
| pulpit `stats/pipeline` | 4 / 1220 |
| kanban (kolumna Wygrany) | 4 / 1220 |
| lejek (`won`, `bySalesperson.wonMonthly`) | 4 / 1220 |

Widoki są identyczne. „Bez abonamentu” liczy się jako 0, dopisana później kwota zlecenia jako 300, a stara wygrana jako 420 (znane, nie do odróżnienia).

Otwarta szansa z szacunkiem 420 liczy się w lejku i na pulpicie bez zmian. Karta wygranej szansy pokazuje „Abonament 0,00 zł/mies.” i dziennik „…, bez abonamentu”.

Osobnego eksportu szans nie ma (lista to widok). Uwaga poboczna, stan sprzed: lista i karta szansy pokazują `estimated_monthly`, a nie kwotę zlecenia. Przy szansie D karta ma 0, a KPI 300.

**S-3 macierz** (`matrix.mts`, 240 kombinacji przez API):
- typy: nowa sprzedaż, rozbudowa, odnowienie, sprzedaż jednorazowa;
- usługi: kamery, SSWiN, GI, OFI, „tylko montaż”, brak usług;
- kwota: brak, 0, 0,004, 0,01, 500;
- „bez abonamentu”: tak / nie.

Wyniki:
- **0 zleceń nowego obiektu z usługą abonamentową i kwotą < 0,01 bez jawnej zgody.**
- Prefill i backend są zgodne we wszystkich odmowach `monthlyAmount`. Rozjazd pojawia się dopiero po edycji kwoty w arkuszu (S2-1).
- Obiekt z kartoteki i odnowienie przechodzą bez pytania.
- Odmowy, które nie dotyczą bramki S, są poprawne:
  - „co najmniej jedna usługa” dla „tylko montaż” i braku usług: bramka gotowości, wszystkie usługi w rejestrze są abonamentowe;
  - „linia GI/OFI wyszłaby ujemna” przy łącznej kwocie mniejszej niż pozostałe linie;
  - odnowienie, które dodaje usługi.

W przeglądarce:
- oferta zakupowa bez szacunku: checkbox jest; bez wyboru zapis nie przechodzi; z „bez abonamentu” zlecenie powstaje bez kwoty, a szacunek wynosi 0;
- szacunek 0 + oferta zakupowa: checkbox od razu;
- rozjazd opisuje S2-1.

**S-4** (`s45.mjs`, `s4b.mjs`):

| przypadek | wynik |
|---|---|
| start edycji | pole GI = 500 z migawki |
| GI 5000 > suma | ⚠ w podglądzie, 400 z czytelnym tekstem w oknie, migawka bez zmian |
| GI −5 | 400 „nie może być mniejsze niż 0” |
| 3974 / GI 600 | podgląd „GI 600, ZDW 3374” = migawka |
| sama kwota 4074 | GI 600, ZDW 3474 |
| po wprowadzeniu, GI 700 | korekta GI 500→700, ZDW 3374→3200, ostrzeżenie „wprowadź ponownie” |
| OFI 2500 przy 3300 | ZDW 800 |

Każde „Wprowadź” daje kartotekę zgodną z migawką i z oknem (po potwierdzeniu obniżek, S2-8). Mail (podgląd) pokazuje sumę („Abonament netto/mies.: 4074,00 zł”) bez podziału, zgodnie z kwotą.

Zapis „na pusto” (UI: otwórz, „Zapisz zmiany”) wszystkich 61 prawdziwych zleceń z kopii, w tym 467–470 z GI w migawce, 429 z OFI, 15 wprowadzonych, 23 `nowy_obiekt` i 3 `zmiana` bez migawki, oraz 30 fikstur po wprowadzeniu: **0 zmian** w migawce, `appliedAt`, kwotach, kamerach, dzierżawie, starcie, usługach i statusie. **0 ostrzeżeń.**

**S-5** (`s45.mjs`). Zlecenie wprowadzone 7493 z czekającą korektą 7600, sekwencja wyczyść → zapisz → otwórz → wpisz 8000 → zapisz → wyczyść:
- podpowiedź „obowiązuje 7493,00 zł (ostatnio wprowadzone do kartoteki)”, placeholder „obowiązuje 7493”, PUT z `null`;
- stan wraca do „wprowadzone” bez korekty, z komunikatem „wróciły do wprowadzonych”;
- czyszczenie dzierżawy („obowiązuje 100”), długości („zostaje 27.11.2028”), kamer i startu nie daje korekty;
- po czyszczeniach nie ma przycisku „Wprowadź”;
- potem 7700 → „Wprowadź” → ZDW 7700, dzierżawa, koniec i kamery bez zmian.

Zlecenie nigdy niewprowadzone:
- podpowiedź „obowiązuje 7000 (stan przy przyjęciu/wygranej)”;
- 7100 → wyczyść kwotę i dzierżawę → „Wprowadź” daje tylko kamery 1→2, a ZDW 7000 i dzierżawa bez zmian.

Zlecenie nowego obiektu: kwota null, kartoteka nietknięta, ostrzeżenie Ś4.

**Kartoteka ani razu nie dostała wartości niewidocznej w oknie „Wprowadź”.** Okno edycji na 390 px nie ma poziomego scrolla.

**Adres:** opisuje S2-2.

**Regres** (`reg.mjs`, `create.mjs`):
- strony `/orders`, karta zlecenia (×2), `/orders/formularz`, `/handlowy/leady`, `/handlowy/pulpit`, karta obiektu przy 1440 i 390 px otwierają się bez poziomego scrolla i bez błędów;
- zlecenie biura z UI:
  - nowy obiekt: kartoteka ZDW 390, kamery 3;
  - obiekt z kartoteki z chipem GI i „w tym GI” 200: `zmiana`, sekcja „Zakres po zleceniu” widoczna;
  - oba warianty na 1440 i 390 px;
- pełna wygrana nowej szansy na telefonie:
  - sama pinezka, oferta zakupowa, „bez abonamentu”: 7 dotknięć w arkuszu;
  - bez oferty z kwotą 350: 7 dotknięć;
  - obie zapisane, wynik 0 i 350.
- **0 PAGEERROR, 0 × 5xx.**

Poboczne, stan sprzed (nie S):
- kontrahenta z `active = 0` pole NIP w „Nowym zleceniu” nie znajduje („Tworzenie nowego kontrahenta”);
- formularz trzyma „Dane finansowe” w `grid-cols-3` także na 390 px (bez poziomego scrolla, ale ciasno).

## Rekordy (tylko kopia bazy w scratchpadzie, `s2/db/alfa.db`)
Żywa baza i serwery 4000/4001 nietknięte.

Na kopii powstały:
- użytkownik 321 „S2 admin” i handlowcy `S2ADV`/`S2KPI…`;
- szanse z prefiksem `S2ADV`;
- zlecenia od id 478;
- obiekty i kontrahenci `S2ADV …`.
