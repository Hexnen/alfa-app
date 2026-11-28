# Seed startowego katalogu z ofert V-Tools

Data: 2026-11-28. **Główna ścieżka: panel admina → Administracja → Katalog startowy (`/admin/katalog-startowy`)** — bez terminala.
Logika: `src/lib/catalog-seed.ts` (plan/zapis/lista „do przejrzenia”) + `src/lib/catalog-seed-data.ts` (dane, walidacja, kontrola migracji — bez otwierania bazy).
Trasy: `src/routes/admin-catalog-seed.ts` (`GET /api/admin/catalog-seed/plan`, `GET …/review`, `POST …/apply` z `{confirm:true}`; tylko administrator). Strona: `frontend/src/pages/AdminCatalogSeed.tsx`.
Skrypt awaryjny (cienka nakładka na moduł): `scripts/seed-katalog-vtools.ts`. Testy: `scripts/test-seed-katalog-vtools.ts` (skrypt), `scripts/test-admin-catalog-seed.ts` (panel).
Dane (źródło prawdy): `src/lib/catalog-seed-data/` (`towary.json`, `uslugi.json`, `pakiety.json`) — w `src/`, więc są w obrazie produkcyjnym (`COPY src ./src`, serwer chodzi przez tsx ze źródeł); ścieżka liczona od pliku modułu, nie od katalogu roboczego. Do 2026-11-28 dane leżały w `scripts/data/seed-katalog-vtools/`.
Skąd pochodzą liczby i decyzje: `docs/OFERTY-VTOOLS-ANALIZA-SEED.md` (decyzje P1–P6 „według rekomendacji”).

## Co skrypt robi

Zakłada w bazie startowy katalog, który do tej pory żył w ofertach V-Tools:

| Co | Ile | Uwagi |
|---|---|---|
| Towary (kartoteki magazynu) | **45** | 44 z ceną sprzedaży (43 także z ceną zakupu), 1 bez cen (dysk WD 1 TB). **Bez stanów i bez dokumentów PZ** (stan 0). |
| Usługi | **13** | 8 jednorazowych, 5 abonamentowych. 9 z kosztem 0 („zadeklarowane zero”). |
| Pakiety ofertowe | **10** | 1–5 **aktywne**, 6–10 **nieaktywne szkice** (domysł z 1–2 ofert). Razem 50 pozycji pakietów. |
| Wpisy w dzienniku zmian | 10 | „Dodano pakiet ofertowy …” — jak przy zakładaniu pakietu z ekranu. |

Nie zmienia żadnych ustawień (narzut domyślny, próg marży) ani istniejących wierszy.

### Zasady działania
- **Domyślnie na sucho.** Bez `--apply` skrypt wykonuje dokładnie ten sam przebieg co przy zapisie (te same wstawienia, klucze obce, walidacje, przeliczenie pakietów), drukuje raport i **wycofuje transakcję**. Nic nie zapisuje i nie robi kopii.
- **Zapis** (przycisk w panelu / `--apply`): najpierw kopia bazy tym samym mechanizmem co Konserwacja (`backupCurrent` → `<katalog bazy>/backups/alfa-RRRR-MM-DD-GGmm-przed-seed-vtools.db`, online backup SQLite — bezpieczne przy działającej aplikacji), potem wszystko **w jednej transakcji** (albo wszystko, albo nic). Gdy nie ma nic do dodania — bez kopii (od 2026-11-28; wcześniej skrypt robił pustą kopię przy każdym `--apply`).
- **Z panelu dodatkowo:** blokada równoczesnego uruchomienia (drugie żądanie → 409), odmowa w trakcie przywracania bazy, praca zarejestrowana w `beginWork` (przywracanie na nią poczeka), wpis w dzienniku zmian `entity_type=database` „Zasiano katalog startowy: …; kopia bazy przed zasianiem: <plik>” z podpisem administratora (skrypt tego wpisu nie robi — dziennik jak dawniej: wpis na pakiet). Pakiety założone z panelu są podpisane administratorem, ze skryptu — „Seed katalogu V-Tools”. Trasa zapisu ma tę samą ochronę przed wywołaniem z obcej strony co Konserwacja.
- **Idempotentny, nigdy nie nadpisuje.** Żadnego UPDATE ani DELETE. Pomija:
  - towar, gdy w bazie jest wiersz (także zarchiwizowany) o tym samym **SKU** (bez wielkości liter), albo **kodzie producenta** (bez wielkości liter i spacji), albo **nazwie**,
  - usługę o tej samej nazwie,
  - pakiet o tej samej nazwie — w całości.
  Pakiet, którego pozycja wskazuje pominięty towar/usługę, dostaje ISTNIEJĄCY wiersz (raport to pokazuje; jeśli ma inną cenę, cena pakietu wyjdzie inna niż w analizie — raport ostrzega).
- **Ta sama baza co aplikacja:** `ALFA_DB_PATH`, a bez niej `./data/alfa.db`; `--db <ścieżka>` nadpisuje. Nieistniejący plik = błąd (skrypt nie zakłada pustej bazy).
- **Odmawia pracy**, gdy baza ma niezastosowane migracje (albo migracje nowsze niż kod).
- **Kod wyjścia ≠ 0** przy każdym błędzie, z komunikatem „BŁĄD: …”; wtedy nic nie jest zapisane.
- Kolejność: zależności → towary → usługi → pakiety. Zależności w pustej bazie: **żadne** — kategorie, producenci i jednostki to wolny tekst (bez słowników), stawek VAT moduł nie ma (wszystko netto), magazyn niepotrzebny (bez stanów). Raport to wypisuje.
- Wiersze mają kształt jak z UI (`POST /api/warehouse/items`, `/api/services`, `/api/offers/packages`): `created_by = seed:vtools-2026-11`, usługi z `position` = liczba wierszy + 1, pozycje pakietów z nazwą i jednostką ze źródła, walidacja pozycji pakietu jak `parsePackageItems` + `assertSlotRangesSane` (zakres tylko w slocie, rozłączne zakresy slotów). Dodatkowo dla każdego pakietu sprawdza każdą całkowitą wartość parametru z zakresu: żadna nie może dać ułamkowej ilości towaru w jednostce niepodzielnej (szt, kpl…).
- Opis (`description`) każdego towaru i usługi: „Kartoteka startowa z ofert V-Tools (XI 2026).” + ewentualne „DO WERYFIKACJI: …” i uwagi z analizy.

### Wiek cen (wybór)
Ceny pochodzą z ofert, a nie z cennika dostawcy, więc **stempel ceny jest cofnięty tuż za próg „do odświeżenia”**: towary = dzień seeda − 6 mies. − 1 dzień, usługi = − 12 mies. − 1 dzień (progi z `frontend/src/lib/price-age.ts`). Efekt: od pierwszego dnia **żółta** kropka („zajrzyj przy okazji”), a nie zielona (fałszywa pewność) ani czerwona („nie wstawiaj do oferty” — za mocno, ceny są realne i oferty z nich przechodzą). Po kolejnych 6 miesiącach (usługi: 12) kropka zrobi się czerwona. Kropka gaśnie, gdy ktoś zapisze **nową** cenę (edycja, import ze sklepu). Uwaga: aplikacja nie ma akcji „potwierdź cenę bez zmiany” — sprawdzona i poprawna cena zostaje żółta, dopóki się nie zmieni (to cecha aplikacji, nie seeda).
Dysk WD 1 TB nie ma cen, więc nie ma też stempla (jak przy zakładaniu z ekranu bez cen).

### Decyzje zastosowane w danych
- **P1:** jedna, standardowa cena w kartotece (z ofert z abonamentem / najczęstsza).
- **P2:** ceny pakietów liczone ze składników (`unitPriceOverride = null`); wyjątek: w pakiecie 5 (ZDW) stawki za kamerę 30 zł (obchody) i 70 zł (wideoweryfikacja) są **narzucone w pakiecie**, LTE i grupa interwencyjna — z katalogu.
- **P3:** abonament ZDW za kamerę (30 + 70 zł, koszt umowny 10 + 10 zł) + LTE 100 zł + GI 100 zł za obiekt.
- **P4:** tylko wersje podstawowe kamer (bez `-BLACK`).
- **P5:** „Dojazd na obiekt” w usługach 3 zł/km; cennik serwisowy (1,80 zł/km) nietknięty.
- **P6:** narzut i próg marży bez zmian — raport tylko przypomina.

### Poprawki względem propozycji z analizy (`docs/seed-propozycja/`)
- **Dysk WD Purple 1 TB** (660 zł / zakup 560 zł — prawie jak 6 TB): zasiany **bez cen** (zachowawczo: oferta z nim się nie złoży, dopóki ktoś nie wpisze ceny). Do weryfikacji.
- **Megafon bez modelu**: SKU `MEG-SIP-ZEW` zamiast `MEG-GENERIC`, nazwa z „(model do ustalenia)”, ceny jak w ofertach (1300 / 950 zł) — jest w pakiecie 1, bez niego suma 1093 by się nie zgadzała. Do weryfikacji.
- **Kody producenta** tylko tam, gdzie to prawdziwy symbol modelu. Usunięte opisy typu kabla/akumulatora (`12V 7Ah`, `YKY 4x2,5`, `QRK 32-50`, `BIT 500 2x1`, `ÖLFLEX 2x1 (087710)`, `WD Purple 1TB`) — inaczej dopasowanie po kodzie łapałoby przypadkowe towary z importów ze sklepów.
- Usunięte kolumny z oryginalnymi zapisami nazw z V-Tools; w danych nie ma nazw klientów ani handlowców (tylko numery ofert w uwagach).
- Pakiety: aktywność (1–5 tak, 6–10 nie), pozycje na liście (10, 20, … 100), opisy dla użytkownika; przy pakietach 6–10 opis zaczyna się od „SZKIC”.

## Instrukcja dla właściciela — z panelu admina (główna ścieżka)

Po wdrożeniu wersji z tą funkcją (restart niepotrzebny po zasianiu):

1. **Administracja → Katalog startowy.** Strona od razu pokazuje podgląd „na sucho” (nic się nie zapisuje): ile towarów / usług / pakietów doda, co pominie jako istniejące, rozwijane listy z cenami, pakiety ze składem i ceną przy parametrach domyślnych, oznaczenie aktywny / szkic, uwagi (niskie marże). Na pustej produkcji: 45 / 13 / 10, pominiętych 0.
2. **Krok 1 na stronie: „Pobierz kopię bazy”** (zalecane) — własna kopia `alfa-RRRR-MM-DD-GGmm.db` na swój dysk (zawiera hasła i sesje — traktuj jak hasło). Od 2026-11-28 nie jest jedyną drogą cofnięcia: kopię, którą aplikacja robi sama przed zasianiem, da się pobrać po fakcie (raport, sekcja „Jak cofnąć”, lista w Konserwacji) — ale własna kopia nie zależy od tego, czy plik na serwerze przetrwa.
3. **Krok 2: „Zasiej katalog”** → okno mówi, ile pozycji doda, że istniejących nie zmienia i że przed zapisem powstaje kopia bazy → potwierdź.
4. **Raport:** ile dodano, nazwa kopii zrobionej na serwerze i przycisk **„Pobierz kopię sprzed zasiania”**. Przy ponownym wejściu strona pokazuje „Katalog startowy jest już w aplikacji — nie ma nic do dodania” z datą i osobą, a sekcja „Jak cofnąć” — przycisk do tej samej kopii (nazwa z wpisu w dzienniku, `status.lastRun.backupFile`; `null`, gdy pliku już nie ma w `data/backups`).
5. **„Do przejrzenia po zasianiu”** — lista kontrolna 22 pozycji, liczona na żywo z bazy. Każda ma przycisk „Otwórz do edycji” (towar: `/technical/magazyn?item=<id>` otwiera formularz kartoteki; usługa: `/technical/uslugi?edit=<id>`). Pozycja znika, gdy problem jest poprawiony:
   - towar: brak ceny sprzedaży / zakupu, marża poniżej progu (próg z ustawień firmy; gdy tam 0 — 20%), „model do ustalenia” w nazwie;
   - usługa: koszt własny 0 zł;
   - pozycje bez twardego problemu (rozjechane ceny zakupu, nazwy do doprecyzowania, koszt umowny abonamentów) mają znacznik „Do potwierdzenia” i znikają, gdy ktoś je zapisze w edycji (`updated_by`);
   - zarchiwizowany towar / nieaktywna usługa = decyzja podjęta, znika.
   Lista odświeża się po powrocie do karty.
6. **Narzut domyślny i próg minimalnej marży** — pola na tej samej stronie (zapis do tych samych ustawień co Administracja → Firma, przez to samo API). Podpowiedź z analizy: narzut 30–35%, próg 20%.
7. **Sprawdź w aplikacji** (jak niżej w wersji terminalowej, krok 6).

### Jak cofnąć (panel, bez terminala — od 2026-11-28)
1. **Pobierz kopię sprzed zasiania**: przycisk w raporcie po zasianiu albo w sekcji „Jak cofnąć” na stronie Katalog startowy (konkretny plik `alfa-…-przed-seed-vtools.db`), ewentualnie „Pobierz” przy tej kopii na liście w Konserwacji — albo własna kopia z kroku 1.
2. Administracja → **Konserwacja** → **Przywróć bazę z pliku**.
3. Wskaż pobrany plik → „Przywróć…” → przepisz słowo potwierdzenia. Aplikacja sama zrobi kopię „przed przywróceniem” i włączy tryb konserwacji — po sprawdzeniu danych wyłącz go.

Pobieranie kopii z serwera: `GET /api/admin/maintenance/backups/download?name=<plik>` (tylko admin, ochrona przed obcą stroną jak cała Konserwacja). Przyjmuje NAZWĘ, nie ścieżkę: wzorzec `[A-Za-z0-9][A-Za-z0-9._-]*.db` bez `..` (inaczej 400), nazwa musi być na liście `listBackups()` (inaczej 404), a po `realpath` plik musi leżeć bezpośrednio w katalogu kopii (dowiązanie na zewnątrz → 404). Strumień z deskryptora otwartego po sprawdzeniu, nagłówki `attachment`, `Content-Length`, `no-store`; wpis w dzienniku `entity_type=database` „Pobrano kopię bazy z serwera (<plik>, N MB)” z podpisem. Przywrócenie cofa **wszystko** zapisane po kopii, nie tylko katalog. **Nie zbudowano** (świadomie, osobna decyzja): przywracania wprost z listy kopii na serwerze ani usuwania kopii z panelu.

## Instrukcja awaryjna — terminal kontenera (Dokploy)

Ten sam moduł co panel; używaj tylko, gdy panel jest niedostępny.

1. Kopia bazy z panelu admina: Konserwacja → **Pobierz bazę**.
2. **Terminal kontenera:** Dokploy → serwis aplikacji → **Terminal** (albo `docker exec -it <kontener> sh`). Katalog roboczy `/app`.
3. **Na sucho:** `cd /app && npx tsx scripts/seed-katalog-vtools.ts`
4. Raport: na pustej produkcji `TOWARY: DODAŁBY 45, pominięto 0`, `USŁUGI: DODAŁBY 13`, `PAKIETY: DODAŁBY 10`, przy każdym pakiecie „✓ zgodne z analizą”. Przejrzyj „OSTRZEŻENIA” i „DO WERYFIKACJI”.
5. **Zapis:** `cd /app && npx tsx scripts/seed-katalog-vtools.ts --apply` → „Kopia bazy: /app/data/backups/alfa-…-przed-seed-vtools.db” i „Zapisano (jedna transakcja).”. Restart niepotrzebny.
6. **Sprawdź w aplikacji:**
   - Techniczny → Magazyn → Towary: 45 pozycji, ceny z żółtą kropką, stany 0; dysk WD 1 TB bez cen.
   - Techniczny → Usługi: 13 pozycji (5 „Abonament: …”).
   - Techniczny → Oferty → Pakiety: 5 aktywnych; po włączeniu „pokaż nieaktywne” — 10.
   - Testowa oferta: sekcja z pakietu „CCTV Kenik” przy 8 kamerach i 1 megafonie = **12 417 zł** (jak oferta 1093), sekcja z pakietu „Abonament: Zdalny Dozór Wideo” przy 8 kamerach = **1 000 zł/mies.** Ofertę testową potem usuń/odrzuć.
7. Ponowne uruchomienie jest bezpieczne: dokłada tylko brakujące (przy „nic do dodania” bez kopii).
Cofanie — jak w wersji panelowej.

## Do ręcznej weryfikacji po seedzie
Pełna lista jest w raporcie (sekcja „DO WERYFIKACJI”, 22 pozycje); najważniejsze:
- **Ceny zakupu** rozjechane między ofertami: dysk 6 TB (przyjęto 905 zł, było też 510,64), UPS Volt 1500 (366,67 / 287,63), switch Pulsar SG64H (340; 310–348,39), kamera Dahua HDW2449 (437; wersja BLACK 370 — marża 10,8%), czujka PIR-11 (sprzedaż 190, była też 100).
- **Niskie marże** (< 20%): adapter Dahua PFA13G (3,2% — cena sprzedaży do korekty), kamera Dahua HDW2449, Pulsar SG64H, BIT 500, szafa ipTIME 6U, EBS EPX400, rejestrator Kenik 32, dysk 6 TB, rozdzielnica.
- **Dysk WD Purple 1 TB** — wpisz ceny (zasiany bez nich).
- **Megafon „model do ustalenia”** — ustal model, popraw nazwę i kod producenta.
- **Słup z kantówki** — brak ceny zakupu; **słup z fundamentem** i **rozdzielnica** — doprecyzuj nazwy.
- **Koszty usług = 0** („zadeklarowane zero”, marże ofert zawyżone): ułożenie okablowania, montaż SSWiN, montaż halogenu, uruchomienie nadajnika (w V-Tools błędne 500 zł), dojazd, nocleg (też jednostka: za osobę czy ekipę?), internet LTE, grupa interwencyjna (realny koszt jest w module Grupy interwencyjne), monitoring SSWiN. Abonamenty obchodów i wideoweryfikacji mają koszt umowny 10 zł/kamerę.
- **Ustawienia firmy:** narzut domyślny na towary (rekomendacja 30–35%) i próg ostrzeżenia marży (rekomendacja 20%) — seed ich nie rusza.
- **Pakiety 6–10** (szkice): przejrzyj skład i włącz te, które pasują.

## Test
```sh
export PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH
npx tsx scripts/test-on-copy.ts scripts/test-seed-katalog-vtools.ts
npx tsx scripts/test-on-copy.ts scripts/test-admin-catalog-seed.ts
```
`test-admin-catalog-seed.ts` (panel, kopia dev + świeża pusta baza, 116 sprawdzeń 2026-11-28): zwykły użytkownik i użytkownik z kluczami magazynu/usług → 403 na plan/review/apply; plan nic nie zapisuje i nie robi kopii, nie zdradza ścieżek serwera; apply bez `confirm: true` → 400; dwa równoczesne apply → 200 + 409; apply dodaje 45/13/10 (+50 pozycji, bez stanów), dziennik = wpis na pakiet + wpis „kto zasiał”, jedna kopia obok bazy testowej (nie w `data/backups` repo) ze stanem sprzed; drugie apply dodaje 0 bez kopii; plan po = „nic do dodania” + kto zasiał; lista „do przejrzenia” 22 → 21 (cena dysku) → 20 (koszt LTE) → 19 (UPS zapisany), próg 5% zdejmuje problem marży kamery HDW2449 (zostaje „do potwierdzenia”), a adapter PFA13G (3,2%) zostaje. Pobranie kopii sprzed zasiania: `lastRun.backupFile` = plik kopii, kopia na liście Konserwacji, admin dostaje 200 z zawartością bajt w bajt i nagłówkami pobierania + wpis w dzienniku; zwykły użytkownik/magazynier → 403; `../…`, `..\…`, `sub/…`, `./…`, ścieżka bezwzględna, pusta nazwa, `..`, bajt NUL → 400; nazwa spoza listy (także `alfa.db` obok) i dowiązanie w katalogu kopii do pliku poza nim → 404; odmowy bez wpisów w dzienniku.

Test skryptu:
Sprawdza na (a) kopii bazy dev z fiksturami (towar o SKU `nvr-dahua-2104` i usługa „nocleg ekipy MONTAŻOWEJ” — pominięte i nietknięte) i (b) świeżej pustej bazie po migracjach: na sucho nic nie zapisuje i nie robi kopii; `--apply` dodaje dokładnie 45/13/10 (na kopii 44/12/10), 50 pozycji, 10 wpisów dziennika, zero stanów, robi kopię ze stanem sprzed seeda; drugie `--apply` dodaje 0; odmowa przy niezastosowanej migracji i przy nieistniejącym pliku. Przez trasy Hono: wyszukanie towaru (katalog ofert i magazyn), stempel ceny w strefie żółtej, pakiety 5 aktywnych / 10 razem, **pakiet 1 przy 8 kamerach i 1 megafonie = 12 417 zł (oferta 1093, co do złotówki)**, pakiet 5 przy 8 kamerach = 1 000 zł/mies., przy 19 kamerach = 2 100 zł/mies., pakiet 1 przy 19 kamerach = 26 425 zł (slot: rejestrator 32 kan., 2 dyski, 5 switchy), przy 7 kamerach bez ułamków, wysyłka obu ofert przechodzi (walidacja: ilości całkowite, kwota > 0).
Wynik 2026-11-28: wszystkie sprawdzenia zielone.

## Raport na sucho wobec kopii bazy dev (2026-11-28, skrót)
```
 SEED KATALOGU V-TOOLS — NA SUCHO (nic nie zapisano)
Migracje:        aktualne — brak oczekujących (wpisów w bazie 127, w kodzie 128)
Przed:           towary 6, usługi 1, pakiety 0 (pozycji 0)
Dane seeda:      towary 45, usługi 13, pakiety 10 (aktywne 5, szkice 5)
ZALEŻNOŚCI: wolny tekst / netto / magazyny: 1 (niepotrzebny); wiek cen: towary 2026-05-27, usługi 2025-11-27
TOWARY: DODAŁBY 45, pominięto 0
USŁUGI: DODAŁBY 13, pominięto 0
PAKIETY: DODAŁBY 10, pominięto 0
  + [aktywny]  CCTV Kenik — system kamerowy IP …            12 417 zł, koszt 7181,47 zł  ✓
  + [aktywny]  CCTV Hikvision — system kamerowy IP z AI     16 650 zł, koszt 10 796,37 zł ✓
  + [aktywny]  Okablowanie zewnętrzne CCTV                   1875 zł, koszt 295 zł        ✓
  + [aktywny]  Słupy kamerowe stalowe 4 m                    1880 zł, koszt 1020 zł       ✓
  + [aktywny]  Abonament: Zdalny Dozór Wideo                 1000 zł/mies., koszt 160 zł  ✓
  + [SZKIC]    Ochrona obwodowa: czujki PIR z nadajnikiem GSM  688 zł                      ✓
  + [SZKIC]    Sterowanie bramą / szlabanem przez GSM        1100 zł                       ✓
  + [SZKIC]    SSWiN EBS Callisto                            2279 zł                       ✓
  + [SZKIC]    Abonament: monitorowanie SSWiN z GI            200 zł/mies.                 ✓
  + [SZKIC]    Łącze radiowe — para mostów Wi-Fi Ruijie       620 zł                       ✓
OSTRZEŻENIA (9): marże < 20% (HDW2449, PFA13G, Kenik 32, dysk 6 TB, Pulsar, ipTIME 6U, rozdzielnica, BIT 500, EPX400)
DO WERYFIKACJI PRZEZ WŁAŚCICIELA (22)
USTAWIENIA (seed ich NIE zmienia): narzut 20%, próg marży 20% (na dev)
Po: towary 51, usługi 14, pakiety 10 (pozycji 50) — tak BY BYŁO; transakcja wycofana
```
„127 w bazie, 128 w kodzie” na dev to znana anomalia migracji 0078 (`when` starszy od już zastosowanych — patrz pamięć „Kolejność migracji po `when`”); drizzle też jej nie uważa za oczekującą, a świeża baza ma komplet.

## Uwagi dla kolejnych sesji
- Dane zmieniaj w `src/lib/catalog-seed-data/*.json`; `docs/seed-propozycja/` to zamrożona propozycja z analizy.
- `pakiety.json` → `kontrola.cenaPrzyDomyslnych`: skrypt porównuje z nią cenę pakietu przy parametrach domyślnych; po zmianie cen w danych zaktualizuj też tę liczbę (inaczej raport pokaże „✗”, test padnie).
- `src/lib/catalog-seed.ts` importuje `isIntegerUnit` z `src/routes/warehouse.ts` i `expandPackage` z `src/lib/offer-packages.ts` — sprawdzenia ilości i cen idą tą samą logiką co oferta. Walidację pozycji pakietu (`parsePackageItems`, `assertSlotRangesSane` w `src/routes/offers.ts`) moduł odwzorowuje (`catalog-seed-data.ts`), bo te funkcje nie są eksportowane.
- Lista „do przejrzenia” rozpoznaje zasiane wiersze po `created_by = seed:vtools-2026-11` i dopasowaniu SKU / kod / nazwa (usługi: nazwa, a po zmianie nazwy — uwaga z analizy w opisie). Pozycja przemianowana i bez SKU/opisu wypada z listy.
- Deep linki dodane minimalnie: `Warehouse.tsx` obsługuje `?item=<id>` (zakładka Towary + formularz; bez prawa edycji — wyszukiwanie po nazwie), `Uslugi.tsx` — `?edit=<id>`. Parametr zdejmowany po obsłużeniu.
- Testy przeglądarkowe przez Playwright z przekierowaniem `/api` na drugi backend muszą podmienić nagłówki na `sec-fetch-site: same-origin` bez `origin` — inaczej POST /apply dostaje 403 z ochrony przed obcą stroną (host 4051 ≠ origin 4000). W prawdziwej aplikacji ten sam origin, problem nie występuje.
