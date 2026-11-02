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
3. **Idempotencja**: nowy obiekt rozpoznawany przy kolejnych przebiegach po linii `ID CMA: <id>` w notatce (i parze kontrahent+nazwa).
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
