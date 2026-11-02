# Import obiektów z eksportu CMA 2026-11-02

Skrypt: `scripts/import-obiekty-2026-11.ts` · decyzje płatników nowych obiektów: `scripts/data/mapowanie-obiektow/2026-11-nowe.json`
· raport: `obiekty/RAPORT-import-2026-11.md` (gitignore; tylko przy `--apply` na bazie domyślnej — patrz niżej) · test: `scripts/test-baza-obiektowa.ts` (rozszerzony o eksport 2026-11).
Poprawki po bughuncie: `docs/BUGHUNT-2026-11-B.md` (12 bugów naprawionych 2026-11-02).

Źródło: `Obiekty - wypolerowane 2026-11-02.xlsx` w katalogu repo (617 wierszy, eksport Safestar; konta „ALFA Group” 442 i „Hobus sp. z o.o.” 175).
Cel: kartoteka CRM (`contractors` + `objects` + `object_services`). **`monitored_objects` nie jest ruszane.**

## Uruchamianie

```bash
# zawsze najpierw kopia (Node 22 — better-sqlite3):
ALFA_DB_PATH=/ścieżka/kopia.db npx tsx scripts/import-obiekty-2026-11.ts             # suchy przebieg
ALFA_DB_PATH=/ścieżka/kopia.db npx tsx scripts/import-obiekty-2026-11.ts --apply     # zapis
ALFA_DB_PATH=/ścieżka/kopia.db npx tsx scripts/import-obiekty-2026-11.ts --apply --close-periods
ALFA_DB_PATH=/ścieżka/kopia.db npx tsx scripts/test-on-copy.ts scripts/test-baza-obiektowa.ts
# --report <plik.md> — raport w wskazane miejsce; --file <eksport.xlsx> — inny plik eksportu
```

**Gdzie ląduje raport** (`reportPathFor`): `--report` → wskazana ścieżka; baza ≠ domyślna (`ALFA_DB_PATH` na kopię) →
`<kopia>.db.RAPORT-import-2026-11.md` obok kopii; baza domyślna + `--apply` → `obiekty/RAPORT-import-2026-11.md`;
baza domyślna bez `--apply` → `obiekty/RAPORT-import-2026-11-suchy.md`. Przebieg testowy nie nadpisuje więc raportu „produkcyjnego”.

Kopię najprościej zrobić `better-sqlite3` `.backup()` (baza w WAL — sam `cp` pliku `.db` bywa niekompletny), potem `src/db/migrate.ts` na kopii.
`test-on-copy.ts` NIE działa z `TMPDIR` ustawionym na scratchpad (tsx: `EADDRINUSE` na pipe) — zostaw domyślne `/tmp`.

## Co robi

1. **415 wierszy z wrześniową decyzją** (`cma-1..3.json`): tylko odświeżenie istniejącego obiektu — adres (Ulica + Numer budynku),
   miasto, współrzędne (parą), status, linie notatki „Monitoring od/do”, daty startu okresów usług.
   - Reguła „bez nadpisywania ręcznych zmian”: pole zmienia się tylko, gdy obecna wartość jest pusta albo RÓWNA temu, co wrześniowy import
     wyprowadził z `monitored_objects` (rejestr z lipca). Inna wartość = edycja ręczna → zostaje i trafia do sekcji „Pola NIE nadpisane”.
   - Status: `Zakończenie monitorowania` w PRZESZŁOŚCI → `inactive`; przyszła data końca (zaplanowany koniec umowy) → nadal `active`;
     nieczytelna data końca → status bez zmian (ostrzeżenie). `inactive → active` tylko gdy w rejestrze lipcowym była data końca, a w eksporcie
     już jej nie ma (eksport nie ma kolumny statusu, więc brak daty końca nie dowodzi powrotu obiektu).
   - Okresy usług (`planServicePeriods`, osobno dla każdej usługi) — **prawdziwa (nieszacowana) data startu nigdy nie rośnie, historia nie znika**:
     · start szacowany (`start_estimated=1`) → data z eksportu;
     · eksport podaje WCZEŚNIEJSZY start niż jedyny okres, którego data = lipcowy `monitoring_start` → doprecyzowanie wstecz;
     · eksport podaje PÓŹNIEJSZY start: ostatni okres zakończony przed nim → nowy okres (wznowienie); ostatni okres otwarty, a rejestr lipcowy
       znał koniec przed nowym startem → stary okres domknięty tą datą + nowy okres (notatka okresu „Wznowienie wg eksportu CMA 2026-11-02”;
       #1252: 2024-06-24…2026-03-12 i od 2026-08-06); w pozostałych przypadkach (przestawiona wieża bez daty końca, np. #1389) — **nic**, pozycja
       w „Pola NIE nadpisane” do decyzji człowieka. Wcześniej skrypt przesuwał takie starty w przód (bughunt B, W1).
   - Dwa wiersze eksportu wskazujące ten sam obiekt (mapowanie w module CMA nie pilnuje unikalności) → żaden nie jest stosowany, sekcja w raporcie.
   - Obiekt szukany po `monitored_objects.object_id`, potem po linii `ID CMA: <id>` w notatce.
   - 22 wrześniowe pozycje nie mają obiektu (decyzje new/noNip) — bez zmian, dalej w `obiekty/RAPORT-do-uzupelnienia.md`; 13 „internal” pominięte.
2. **202 nowe wiersze**: decyzja w `2026-11-nowe.json` — `nip` (import), `review` (do zatwierdzenia), `missing` (brak płatnika), `test` (pomijany).
   Zatwierdzenie = zmiana `decision` na `nip` (ew. poprawa `nip`) i ponowny `--apply`. NIP spoza kartoteki musi być w
   `kontrahenci-zweryfikowani.json` albo `kontrahenci-uzupelnienie.json` (wtedy kontrahent powstaje z tych danych), inaczej → „do uzupełnienia”.
   Archiwalny kontrahent (`active=0`), który dostaje obiekt, wraca do aktywnych (konwencja z września: active = ma obiekt).
3. **Idempotencja**: nowy obiekt rozpoznawany przy kolejnych przebiegach po `objects.cma_external_id` (od fazy 2), potem po linii `ID CMA: <id>`
   w notatce (i parze kontrahent+nazwa).
4. **Dane z CMA** (od fazy 2, docs/OBIEKT-DANE-CMA.md): każdy nowy i każdy odświeżany obiekt dostaje komplet kolumn `cma_*` i rekord
   `object_cma_secure` przez `upsertObjectCmaData` (`overwrite: false`). Wartości wrażliwe nigdy do notatek/raportów/logów — raport podaje nazwy pól.
   **Tej linii nie wolno usuwać z notatek** — bez niej kolejny przebieg utworzy duplikat. Drugi `--apply` = 0 zmian (sprawdzone).

## Decyzje i konwencje

- **Hobus**: 175 obiektów → HOBUS SP. Z O.O., NIP 5213462106 (jest w KONTRAHENCI, MF: czynny, w kartotece jako kontrahent #589). Lookup MF niepotrzebny.
- **ALFA Group, nowe (27)**: dopasowania ręczne, opis każdej decyzji w polu `note` JSON-a. Pewne tylko przy: grupie CMA, której wszystkie
  wrześniowe obiekty mają tego samego płatnika (GLOK, DES, STB, DEMBUD, ROMANOWSKI, Toyota Bielany, DUSSMAN), konwencji z września
  (Safetower (Now-Bud) → NOW-BUD 8971903051) albo nazwie + identycznym adresie w KONTRAHENCI (Fryzjer Magda = „MAGDA” Leonarda Przybyłek,
  Lechicka 18; Rawski BMW Marki = ASO Auto Rawski Tomasz, Majora Billa 2). Grupa „AITower” NIE wskazuje płatnika (5 różnych płatników).
  Wynik: 15 pewnych, 7 do zatwierdzenia, 3 bez kandydata, 2 testowe.
- **Usługi nowych obiektów**: reguły z `import-baza-obiektowa.ts` (OFI z grup/Identyfikatora 1, kamery z grup CMA/ZDW/Budowy/… i urządzeń
  @dahua/@hikvision/@vdev, SSWiN z @sai/@ebs/@stationary) **plus** centrale alarmowe `@satel|@pulson|@visonic|@sms` → SSWiN.
  Typ urządzenia = **sufiks na końcu identyfikatora** (`0776@visonic`). `hobus`/`arimax` to nie typy — występują tylko w e-mailach kont
  aplikacji typu `@sgo` (`arkadiusz.lipski@hobus.pl@sgo`), które wcześniej dawały SSWiN (bughunt B, S3). Sufiksy w eksporcie: sai, sip, dahua, ebs,
  vdev, stationary, satel, hikvision, pulson, sms, visonic, psc, sgo, genevo, onvif. Rozszerzenie dotyczy tylko nowych obiektów.
- **Okresy usług nowych obiektów**: start z eksportu, koniec z eksportu; potem `syncObjectServiceFlags`. Brak startu → szacowany (`start_estimated`):
  dziś, a gdy jest data końca — min(„Data dodania”, koniec), żeby nie powstał okres z końcem przed startem (API odrzuca taki formularz; CMA 425455).
  Obie daty, ale koniec przed startem → start = koniec + ostrzeżenie.
- **Domykanie okresów istniejących obiektów** tylko z `--close-periods` (migracja 0084 celowo zostawiła okresy otwarte — „osobna, świadoma decyzja”).
  Na 2026-11-02: 183 okresy w 115 obiektach czekają na tę decyzję użytkownika. Domknięcie gasi flagi `has_*` → obiekt wypada z podziału kosztu CMA.
  Obiekt, który mimo minionej daty końca ma (po przebiegu) status `active` — czyli ktoś go ręcznie przywrócił — **nie** ma domykanych okresów
  (pozycja w „Pola NIE nadpisane”; bughunt B, S2 — Direx #1553).
- **Daty z eksportu** (`parseExportDate`): tekst ISO (z godziną lub bez), `DD.MM.RRRR`, komórka-data Excela (`cellDates`), numer seryjny.
  Niepusta, nieczytelna data (np. `10/26/18`) → ostrzeżenie w raporcie, nigdy cicha zamiana na „dziś”. „Dziś” liczone w Europe/Warsaw.
- **Notatki**: Kategoria CMA, Dopłaty (Dane dodatkowe 2), Patrol (Interwencje), Monitoring od/do, Lokalizacja, Opis (≤300 zn.), Konto CMA, ID CMA,
  „Źródło: eksport CMA 2026-11-02”. Nie są czytane kolumny: osoby upoważnione/telefony/hasła/hasła przymusu, Urządzenia (tylko do wykrycia
  usługi), Dane dodatkowe 3–5, Identyfikator 2/3. `sanitize()` = kopia wrześniowego filtra poszerzona o „kod do/dostępu/wejścia…”, „szyfr”, „pass”,
  a po bughuncie B (N3) także „kod/kodem … + cyfry” (bez „kod pocztowy”), kłódki, PIN-y, `1234#`/`*3456`, „alarm/brama/furtka/domofon/klatka + ≥4 cyfry”.
  **Pole z numerem telefonu wypada w całości** (dane osobowe — opisy CMA wymieniają osoby kontaktowe z komórkami; N1). W tym eksporcie dotyczy to
  1 nowego obiektu (Lexus Romanowski Radom, CMA 424579 — notatka bez „Opis:”); w całym pliku telefon ma ~48 opisów, ale opisy istniejących obiektów
  nie są przepisywane. Uwaga: sekcje „Osoby upoważnione (CMA)” z telefonami w 318 starszych notatkach to świadoma decyzja `scripts/uzupelnij-kontakty.ts`.

## Pułapki / znaleziska

- Plik „wypolerowany” ma poprawione adresy (`ul.` z kropką, „3A” zamiast „3 A”) — stąd ~248 zmian adresu przy odświeżeniu; to oczekiwane.
- `monitored_objects` 418254 (ESIX Stare Bielice Farma 1, obiekt #1279) nie występuje w eksporcie — do wyjaśnienia (usunięty z CMA?).
- **Istniejące (sprzed importu) notatki 8 obiektów zawierają kody dostępu** (#1352 „Kod do kłódki…”, #1510 kody drzwi/telefonu wspólnoty,
  #1581 „kod wejściowy”, #1253, #1450, #1513, #1517, #1576 — kody bram/domofonów/klatek). Pochodzą z wcześniejszych edycji, nie z tego importu; do ręcznego
  wyczyszczenia. (#1237/#1344 „pod przymusem” to opis alarmu napadowego — nie sekret.)
- Weryfikacja na kopii (2026-11-02, PRZED poprawkami z bughuntu B): 382 → 572 obiekty, 624 kontrahentów (0 nowych, 1 przywrócony do aktywnych: „MAGDA” Leonarda Przybyłek), 0 trafień wzorców sekretów
  w nowych notatkach, 0 fragmentów z kolumn sekretów (9681 tokenów) w notatkach nowych obiektów; `test-baza-obiektowa` 26/26 (także po
  `--close-periods`), na bazie sprzed importu 23/23.
- **Weryfikacja po poprawkach z bughuntu B (2026-11-02, świeża kopia `data/alfa.db` + migracje)**: suchy przebieg i `--apply` — 189 nowych obiektów
  (Hobus 174, ALFA Group 15; było 190 — wypadło konto aplikacji „Arkadiusz” 366743), 252 obiekty odświeżone (bez zmian liczby), 89 bez zmian,
  7 do zatwierdzenia, 3 do uzupełnienia, 16 pominiętych (było 15), 22 wrześniowe bez obiektu. Okresy: 13 szacowanych startów poprawionych (wcześniej
  25 zmian startu, w tym 12 prawdziwych dat przesuniętych w przód), 2 okresy wznowione (#1252 kamery+sswin, stare domknięte 2026-03-12),
  10 okresów w 5 obiektach (#1389 PBDIM, #1317 GLOK Most Poniatowski, #1337 GTE Skotniki, #1233 ASILI, #1276 Eko Prime) zostaje bez zmian w „Pola NIE nadpisane”.
  382 → 571 obiektów, 1 kontrahent przywrócony. Drugi `--apply` = 0 zmian. `--close-periods` — 183 okresy w 115 obiektach.
  `test-baza-obiektowa` 51/51 (po `--apply` i po `--close-periods`), na bazie sprzed importu 48/48; na wyniku starego skryptu nowe asercje łapią W1, S1 i N1.
  Scenariusze łowcy odtworzone: ręcznie aktywny Direx #1553 + `--close-periods` → okres OFI otwarty; 376590 przepięty na #1233 → oba wiersze pominięte.

## Do sprawdzenia przez użytkownika (dane, nie kod — skrypt niczego tu nie zgaduje)

1. **DES Lewantpool (423387) i DES - biuro Lewandpol (423867)** — ten sam adres Otolińska 8 Płock, identyczne współrzędne, bez urządzeń i dat
   monitorowania, grupa „Przedszkole CMA”, dodane 2026-08-25 i 2026-09-07 → dwa obiekty z usługą „kamery” od „dziś (szac.)”. Wygląda na jeden
   obiekt wpisany dwa razy (literówka w nazwie) i jeszcze nieuruchomiony. Decyzja: zostawić oba / scalić / zmienić jeden na `test` w `2026-11-nowe.json`.
2. **„Repiter - Batuty 7” (367361)** — przekaźnik radiowy (`0776@visonic`) zaimportowany jako obiekt klienta Hobus z SSWiN. Czy to obiekt rozliczany?
3. **Wałbrzyska 2A / 4 / 6 / 6 (drugi numer)** (Hobus) — tuż przy siedzibie Hobus (Wałbrzyska 6a, kartoteka #589); możliwe obiekty własne Hobus.
   Ogólnie grupa „Przedszkole CMA” ma wiersze testowe (NDI Księżycowa - test, Chojnacki) — obiekty z tej grupy bez urządzeń i bez startu
   to raczej „jeszcze nie uruchomione” niż aktywne.
4. **Okresy z późniejszym startem w eksporcie** (5 obiektów wyżej, sekcja „Pola NIE nadpisane” raportu) — przestawienie wieży czy przerwa w usłudze?
   Jeśli przerwa: domknąć stary okres i dodać nowy ręcznie w formularzu obiektu. #1389 PBDIM ma w eksporcie też nowy adres (Żdżary 26-670)
   i współrzędne 53.58, 14.80 (okolice Szczecina, nie Żdżar) — do sprawdzenia w CMA.

## Wdrożenie na produkcji (2026-11-02, kopia `alfa-2026-11-02-1432.db`)

Wynik: **`alfa-po-imporcie-2026-11-02.db`** w katalogu repo (gitignore `alfa-*.db`; `VACUUM INTO`, `journal_mode=DELETE`, bez WAL;
sha256 `8ecb699f…217f`). Wgrywa się go przez Administracja → Konserwacja (`docs/MAINTENANCE-I-BACKUP.md`). `validateUploadedDb` przechodzi.
Raporty: `obiekty/RAPORT-import-prod-2026-11-02.md`, `obiekty/RAPORT-do-uzupelnienia-prod-2026-11-02.md` (skrypt wrześniowy),
`obiekty/RAPORT-import-prod-2026-11-02-nowe.md` (import 2026-11). `obiekty/RAPORT-import.md` / `RAPORT-do-uzupelnienia.md` przywrócone
po przebiegu (uwaga: już przed nim nadpisał je suchy przebieg orkiestratora o 14:33 — wrześniowych oryginałów tam nie ma).

**Stan produkcji przed:** 6 kontrahentów, 10 obiektów (#2–#11, ręcznie ze zleceń), 10 okresów usług, 99 wydarzeń, 2 zlecenia, 8 userów, 6 sesji,
`monitored_objects` = 0, `hr_objects` = 0, `companies` = tylko „ALFA”. Migracje: 121/121 (ostatnia 0120, `when` 1789300027000) — nic do
dogrania; jedyna anomalia kolejności `when` w journalu to historyczne 0077/0078 (obie zastosowane).

### Kolejność kroków (powtórzenie na świeżej kopii prod)

Skrypt kroków użyty przy wdrożeniu: `pipeline.sh <kopia.db> <katalog>` (scratchpad sesji; poniżej to samo ręcznie). Node 22.

1. Kopia przez `better-sqlite3` `.backup()` (nie `cp` — WAL), potem `ALFA_DB_PATH=kopia.db npx tsx src/db/migrate.ts`.
   Uwaga: otwarcie pliku prod nawet `readonly` tworzy obok niego `-wal`/`-shm` — usunąć po zamknięciu.
2. **Rejestr CMA:** `importObjectReportBuffer(readFileSync(xlsx), "Obiekty - wypolerowane 2026-11-02.xlsx")` (`src/utils/object-report-import.ts`)
   → `monitored_objects` = 617 (617 nowych, `object_imports` #1). Hasła/osoby/telefony zostają tylko w kolumnach rejestru CMA (jak dotąd).
3. **Powiązania z obiektami produkcji** (żeby nie powstały duplikaty — oba skrypty szukają obiektu najpierw po `monitored_objects.object_id`):
   `UPDATE monitored_objects SET object_id=? WHERE external_id=? AND object_id IS NULL` dla par
   418928→#8 (Eko Prime Kluki = EKO PRIME Bełchatów, Kluki 88, start 2026-09-18 w obu), 344651→#6 (SM Na Skraju Szolc-Rogozińskiego 15,
   te same współrzędne), 420900→#2 (Torpol DK61, start 2026-09-08 w obu), 370917→#10 (Eko Prime Żdżary), 423903→#5 (STB Suwałki —
   import 2026-11 i tak dopasowuje go po parze kontrahent+nazwa; link uodparnia na zmianę nazwy). Do zweryfikowania przez użytkownika
   (przepięcie w module CMA).
4. `scripts/import-baza-obiektowa.ts` (suchy), potem **`--apply` bez `--rebuild`** (rebuild kasuje kontrahentów/obiekty/kalendarz!).
   Skrypt nadpisuje `obiekty/RAPORT-import.md` i `RAPORT-do-uzupelnienia.md` — skopiować przed i po.
   Wynik: +619 kontrahentów (5 istniejących po NIP pominiętych — Fundacji Gawra nie ma w KONTRAHENCI), +377 obiektów (4 istniejące = linki z kroku 3,
   nic w nich nie nadpisane poza pustym `company_id` #2 → ALFA), 376 nowych powiązań CMA, 24 pozycje „do uzupełnienia”, 0 powiązań kadrowych
   (prod nie ma `hr_objects`; 1 posterunek OFI z kadr — „Toyota Impreza” — powstaje bez powiązania). 25 spółek SK nie istnieje w `companies` →
   `company_id` puste (raport, sekcja „Spółki do dodania”). Drugi `--apply` = 0 zmian.
5. `scripts/import-obiekty-2026-11.ts` (suchy), potem `--apply --report …`: 188 nowych (Hobus 174, ALFA Group 14), 1 „już w kartotece” (#5),
   4 obiekty odświeżone (#6 i #5: szacowane starty okresów → daty z CMA; 2 adresy wspólnot), 16 pól nienadpisanych w 5 obiektach (prod #2/#5/#6/#8/#10 —
   ręczne adresy/współrzędne/statusy zostają), 7 review + 3 missing NIE zaimportowane, 16 testowych pominiętych, 22 wrześniowe bez obiektu.
   Drugi `--apply` = 0 zmian (także drugi przebieg skryptu wrześniowego po nim).

### Liczby po imporcie

625 kontrahentów (184 aktywnych), 575 obiektów (413 active, 157 inactive, 4 pending, 1 in_progress), 849 okresów usług (622 trwające,
152 ze startem szacowanym), `monitored_objects` 617 (381 powiązanych; nowe obiekty z importu 2026-11 są rozpoznawane po „ID CMA” w notatce,
rejestru nie dowiązują). Eksport: 170 wierszy z minioną datą końca (156 obiektów `inactive`, 14 bez obiektu), 447 bez daty końca (410 `active`,
2 ręczne statusy prod #8 pending / #10 in_progress, 35 bez obiektu); przyszłych dat końca brak. Wydarzenia/zlecenia/userzy/sesje/protokoły/wyceny —
identyczne (hash wierszy). Obiekty #2–#11 i kontrahenci #2–#7 bez zmian poza: #2 `company_id` NULL→1, okresy #5 (kamery, sswin) 2026-09-10 szac. →
2026-09-15 i #6 2026-09-10 szac. → 2022-09-01 (`start_estimated` 1→0). `integrity_check` ok, `foreign_key_check` pusty, 0 okresów z końcem przed startem.
Notatki: 0 trafień `SECRET_RE`/`PHONE_RE` z importu 2026-11 (poza linkiem goo.gl w ręcznych notatkach prod #3/#4), 0 tokenów z kolumn haseł/extra 3–5.

`test-baza-obiektowa` na wyniku: 45 OK, 7 BŁĄD — wszystkie oczekiwane przy prod: 418254 nie ma w eksporcie; płatnik #2/#10 ≠ wrześniowa decyzja
(GTE/PBDIM — wieże przestawione, linki z kroku 3); 423903 bez linii „ID CMA” (obiekt prod #5); 6 ręcznych obiektów prod + posterunek „Toyota Impreza”
bez źródła; 22 posterunki kadr niedowiązane (brak `hr_objects`); 3 obiekty prod z `monthly_value` bez rozbicia ZDW/OFI (było tak przed importem).

### Zmiany w kodzie zrobione przy wdrożeniu

- `src/utils/object-report-csv.ts`: nagłówki porównywane bez względu na wielkość liter/spacje (eksport ma „ID obiektu”, raport dzienny „ID Obiektu”).
  Regresja: `npx tsx scripts/test-object-report-csv.ts` (bez bazy; na pliku eksportu sprawdza 617).
- `scripts/import-baza-obiektowa.ts` (niezbędne, bo skrypt dostał eksport 2026-11 zamiast lipcowego raportu):
  · status: eksport nie ma kolumny „Status obiektu” (`object_status` NULL) → o statusie decyduje sama data końca (wcześniej wszystko „inactive”);
    na danych lipcowych bez zmian („1” ⇔ brak daty końca);
  · `sanitize` dodatkowo przez pełny filtr z importu 2026-11 — wrześniowy przepuszczał hasło „…2025#” (Rezydencja Zegrze II) i ~26 linii z telefonami;
  · okres usług przez `newObjectPeriod` (brak startu przy znanym końcu → min(„Data dodania”, koniec)) — wcześniej 49 okresów „start dziś, koniec w przeszłości”.

### Pułapki / do decyzji użytkownika

- **Wrześniowe decyzje płatnika są z lipca, dane z listopada.** 246 pozycji ma inną nazwę; część wież zmieniła klienta: obiekty powstają z nową nazwą
  i starym płatnikiem, np. 390639 „DK61 (były PBDiM…)” → ASILI, 390284 „GLOK Wieża Głuchołazy” → GTE, 407231 „AHH01” → Dussmann. Do przejrzenia
  (lista: zmiana nazwy w `cma-*.json` vs eksport).
- ~~**3 pozycje review to obiekty, które prod już ma**~~ — **rozwiązane 2026-11-02 (decyzje użytkownika, sekcja niżej)**: 422543 Eko Prime Trześń = #4, 423916 Eko Prime Jurki = #11, 423988 Fundacja Gawra Relaksowa 10A = #7
  (Gawra spoza KONTRAHENCI). Zatwierdzać przez powiązanie w module CMA (`object_id`), NIE przez `decision: nip` — nazwy się różnią, więc powstałyby duplikaty.
- 420805 „Victoria - Miasteczko Julianów” (Piaseczno, 52.089/21.060) zaimportowany obok prod #9 „VICTORIA Miasteczko Julianów 2” (Warszawa, 52.206/20.969) —
  uznane za różne obiekty (13 km); sprawdzić. **Rozwiązane 2026-11-02:** użytkownik — to jeden obiekt; powiązanie 420805→#9 (sekcja niżej).
- Prod #3 „EKO PRIME Trzcianka Osiek” (inactive) to poprzednia lokalizacja wieży z #8.
- ~~25 obiektów ma zdublowany numer budynku w adresie („ul. Hoserów 15C 15 C”)~~ — **naprawione 2026-11-02 (faza 2)**: wspólny `streetFrom`
  (eksport z `import-obiekty-2026-11.ts`, używa go też `import-baza-obiektowa.ts`) dokleja „Numer budynku” tylko, gdy KOŃCÓWKA „Ulicy” go
  nie zawiera (27 wierszy eksportu: „15C”+„15 C”, „29 m. 6”+„29 m 6”, „32-40”+„32,34,…”), a numer w formie kodu pocztowego (CMA 369241
  „05-200”) pomija; „ul. 3 Maja” + „3” nadal daje „ul. 3 Maja 3”. Odświeżenie traktuje stary zdublowany adres (`legacyStreetFrom`) jak wartość
  z importu, więc kolejny przebieg na bazie po starym skrypcie naprawia go sam (sprawdzone: kopia dev po starym imporcie → 25 adresów poprawionych).
  Regresja: `test-baza-obiektowa` sekcja 14 + „adresy obiektów z eksportu bez zdublowanego numeru budynku”.
- Import 2026-11 liczy „wrześniowy” status z `object_status` — przy rejestrze z eksportu (NULL) zawsze „inactive”, więc przy kolejnym eksporcie zmiana
  statusu aktywnego obiektu trafi do „Pola NIE nadpisane”, a nie zostanie zastosowana.
- ~~Plik wynikowy jest na 0120~~ — od fazy 2 plik wynikowy jest na **0121** z wypełnionymi danymi CMA (sekcja niżej).

### Przeliczenie po fazie 2 danych CMA (2026-11-02, świeża kopia `alfa-2026-11-02-1432.db`)

Plik **`alfa-po-imporcie-2026-11-02.db`** nadpisany wynikiem (sha256 `8e18552c…c947`, 9,8 MB, `VACUUM INTO`, `journal_mode=DELETE`,
`validateUploadedDb`: 122 migracje, 0 oczekujących, 94 tabele). Źródło nieruszone (sha256 `e26f1e14…9b74`, kopiowane `cp` przed otwarciem).
Kroki = `pipeline.sh <źródło> <katalog> [baza-nowe|nowe-baza]` (scratchpad sesji 23576c9b…/prod): cp → `.backup()` → migracje (0121 dograna,
`when` 1789300028000) → rejestr CMA (617) → 5 powiązań → baza (suchy, `--apply`) → nowe (suchy, `--apply`) → drugi `--apply` obu →
test, sekrety, integrity, `VACUUM INTO`, `validateUploadedDb`. Raporty wrześniowe w `obiekty/` przywracane po każdym przebiegu.

- Liczby kartoteki jak w pierwszym wdrożeniu: 625 kontrahentów (184 aktywnych), 575 obiektów (413 active, 157 inactive, 4 pending, 1 in_progress),
  849 okresów (622 trwające, 152 szacowane), `monitored_objects` 617 (381 powiązanych).
- **Dane CMA:** 569/575 obiektów z `cma_external_id` (6 bez: ręczne #3/#4/#7/#9/#11 bez odpowiednika w eksporcie + posterunek „Toyota Impreza”),
  **569 rekordów `object_cma_secure`** (wszystkie z osobami upoważnionymi), 569 wpisów `object_history` `cma_sync` (same nazwy pól), 0 pól
  nienadpisanych. Skrypt wrześniowy uzupełnił 380 obiektów (376 nowych + 4 powiązane #2/#6/#8/#10), import 2026-11 — 189 (188 nowych + #5).
- Prod #2–#11 / kontrahenci #2–#7: zmiany wyłącznie dozwolone — puste `cma_*` uzupełnione w #2/#5/#6/#8/#10 (+ `updated_at` tych pięciu
  obiektów), #2 `company_id` NULL→1, okresy #5 i #6 (szacowane → daty z CMA) jak wcześniej. Wydarzenia/notatki/zlecenia/userzy/sesje/protokoły/
  wyceny — hash identyczny (99/2/8/6).
- Drugi `--apply` obu skryptów = identyczny hash KAŻDEJ tabeli. Odwrotna kolejność (nowe → baza) = te same dane CMA/nazwy/adresy/statusy.
- `integrity_check` ok, `foreign_key_check` pusty; 0 trafień tokenów haseł/extra 3–5 w notatkach; `test-baza-obiektowa` 52 OK / 6 BŁĄD —
  oczekiwane przy prod (418254 spoza eksportu; płatnik #2/#10; 423903 bez linii „ID CMA” = #5; 6 obiektów bez źródła; 22 posterunki kadr;
  3 abonamenty bez rozbicia), wszystkie nowe asercje CMA i adresów OK. Na kopii dev po obu importach: 57 OK / 1 BŁĄD (wyciek #1405, patrz OBIEKT-DANE-CMA.md).

### Decyzje użytkownika 2026-11-02 i przeliczenie 3 (świeża kopia `alfa-2026-11-02-1432.db`)

Decyzje:
1. **Powiązania w rejestrze CMA** (krok 3, przed skryptami) — poza 5 dotychczasowymi także **422543→#4** (Eko Prime Trześń = „EKO PRIME
   Trześń-Gorzyce”), **423988→#7** (Fundacja Gawra Relaksowa 10A = „Relaksowa 10a”; płatnik zostaje FUNDACJA GAWRA, nie STB z grupy CMA),
   **423916→#11** (Eko Prime Jurki = „Ekoprime Jurki”), **420805→#9** (Julianów to jeden obiekt mimo Piaseczno/Warszawa — ręczny adres prod zostaje).
2. 421937 Asili Farma Fotowoltaiczna Nowy Pawłów: `review` → **`nip`** 7252078330 („ASILI” SP. Z O.O.).
3. Telefony w jawnym „Opisie obiektu” (`objects.cma_object_description`) zostają jawne — bez zmian w kodzie.
4. 367361 „Repiter - Batuty 7” zostaje zwykłym obiektem klienta Hobus — bez zmian.
5. Bez decyzji (zostają): review 422066, 422779, 423917; missing 422243, 423679, 423733.

**Nowa decyzja `linked` w `2026-11-nowe.json`** (422543, 423916, 423988): „obiekt jest już w kartotece pod inną nazwą/adresem”. Skrypt
`import-obiekty-2026-11.ts` NIGDY nie tworzy dla niej obiektu: gdy pozycja jest powiązana (`cma_external_id` / `monitored_objects.object_id` /
„ID CMA” w notatce) — odświeża ten obiekt (tylko puste pola i dane CMA; ręczne nazwy/adresy/statusy/płatnik zostają, trafiają do „Pola NIE
nadpisane”); bez powiązania — „Do uzupełnienia” z prośbą o powiązanie w module CMA. `nip`/`contractorName` = płatnik istniejącego obiektu
(informacyjnie). Raport ma sekcję „Powiązane z istniejącymi obiektami” i wiersz w podsumowaniu. `test-baza-obiektowa` 4b: nowa asercja
„pozycje „linked” powiązane z obiektem właściwego płatnika”, a „test/review/missing/linked nie mają własnego obiektu” pilnuje braku duplikatu.

Wynik: **`alfa-po-imporcie-2026-11-02.db`** nadpisany (sha256 `19512703…a066`, 9,8 MB, `VACUUM INTO`, `journal_mode=DELETE`; `validateUploadedDb`:
122 migracje, 0 oczekujących, 94 tabele). Źródło nieruszone (sha256 `e26f1e14…9b74`). Raporty w `obiekty/RAPORT-*-prod-2026-11-02*.md` podmienione.
- Skrypt wrześniowy: +619 kontrahentów, **+376 obiektów** (5 istniejących = linki #2/#6/#8/#9/#10), 375 nowych powiązań CMA, 24 „do uzupełnienia”;
  #9 dostał tylko puste `company_id` → ALFA i dane CMA (adres „Architektów”, Warszawa — bez zmian).
- Import 2026-11: **189 nowych** (Hobus 174, ALFA Group 15 — w tym Asili 421937), 1 „już w kartotece” (#5), **3 „linked”** (#4/#7/#11),
  3 obiekty odświeżone, 32 pola nienadpisane w 9 obiektach (ręczne adresy/miasta/współrzędne/statusy prod), **3 review + 3 missing** NIE zaimportowane,
  16 testowych pominiętych.
- Kartoteka: **625 kontrahentów** (184 aktywnych), **575 obiektów** (413 active, 157 inactive, 4 pending, 1 in_progress) — liczba ta sama co wcześniej:
  Julianów nie powstaje drugi raz (−1), Asili dochodzi (+1). 849 okresów (622 trwające, 151 szacowanych), `monitored_objects` 617 (**384 powiązane**).
  0 duplikatów obiektów (nazwa+adres+miasto).
- **Dane CMA: 573/575 obiektów z `cma_external_id`, 573 `object_cma_secure`**, 573 wpisy `cma_sync`. Bez CMA tylko prod #3 (poprzednia lokalizacja
  wieży #8) i posterunek „Toyota Impreza”. **Obiekty prod z `cma_external_id`: 9 z 10** (#2 420900, #4 422543, #5 423903, #6 344651, #7 423988,
  #8 418928, #9 420805, #10 370917, #11 423916).
- Prod #2–#11 / kontrahenci #2–#7: tylko dozwolone uzupełnienia — puste `cma_*` w 9 obiektach (+ `updated_at`), `company_id` NULL→1 w #2 i #9,
  okresy szacowane → daty z CMA: #4 kamery 2026-09-09 → 2026-08-01, #5 (×2) → 2026-09-15, #6 → 2022-09-01. Wydarzenia/notatki/zlecenia/userzy/
  sesje/protokoły/wyceny — hash identyczny (99/2/8/6).
- Drugi `--apply` obu skryptów = identyczny hash każdej tabeli. `integrity_check` ok, `foreign_key_check` pusty, 0 tokenów haseł w notatkach.
- `test-baza-obiektowa`: **52 OK / 7 BŁĄD** — 6 oczekiwanych jak wyżej (lista „bez źródła” skurczyła się do #3 + „Toyota Impreza”) + nowy, też
  oczekiwany: **#11 kamery start 2026-10-02 > rejestr CMA 2026-10-01** — prawdziwa (nieszacowana) data ręczna prod; skrypt jej nie cofa
  (raport: „eksport podaje wcześniejszy start”). Do ewentualnej ręcznej korekty. `test-object-cma-data` — wszystkie asercje OK (73).
