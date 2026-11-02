# Bughunt 2026-11 B — import obiektów z eksportu CMA 2026-11-02

Rewir: `scripts/import-obiekty-2026-11.ts`, `scripts/data/mapowanie-obiektow/2026-11-nowe.json`, sekcja 2026-11 w
`scripts/test-baza-obiektowa.ts`, plik `Obiekty - wypolerowane 2026-11-02.xlsx`. Łowca: agent (Opus), 2026-11-02. **Naprawy: 2026-11-02 — wszystkie 12 naprawione** (statusy przy każdym punkcie, opis reguł w `docs/IMPORT-OBIEKTY-2026-11.md`).

**Środowisko dowodów.** Kopia `data/alfa.db` przez `better-sqlite3 .backup()` + `src/db/migrate.ts` → `base.db` (382 obiekty, 0 z importu 2026-11).
Wszystkie przebiegi na kopiach w scratchpadzie (`a1` = `--apply`, `a2` = drugi `--apply`, `c1` = `--apply --close-periods`,
`m1` = kopia z ręcznymi edycjami, `d1` = podwójne mapowanie, `f1` = zmodyfikowany xlsx przez `--file`, `t1` = wymuszony błąd w połowie).
Node 22, `ALFA_DB_PATH=<kopia> npx tsx scripts/import-obiekty-2026-11.ts …`. Zapytania przez `better-sqlite3` (sqlite3 CLI nie ma na maszynie).
Raport `obiekty/RAPORT-import-2026-11.md` przywrócony do wersji sprzed bughuntu (skrypt go nadpisuje — patrz N7).

## Podsumowanie

| Waga | Liczba |
| --- | --- |
| Wysoka | 1 |
| Średnia | 3 |
| Niska | 8 |
| Do weryfikacji (dane, nie kod) | 3 |

Sprawdzone i **w porządku** (bez zarzutu): idempotencja (drugi `--apply` = 0 zmian, 190 „już w kartotece”), atomowość
(trigger `RAISE(ABORT)` na 100+ wstawieniu → 382 obiekty, MAGDA nadal `active=0`, 643 okresy — nic nie zostało w połowie),
ochrona ręcznych edycji adresu/miasta/współrzędnych/statusu/linii notatki (`m1`: zmieniony adres i status trafiły do „Pola NIE nadpisane”),
nazwy, abonamenty, `contractor_id` istniejących obiektów nietknięte (diff kolumn `base`→`c1`), NIP-y decyzji „nip” zgadzają się z
kartoteką (nazwy w JSON = nazwy kontrahentów), grupy GLOK/DES/ROMANOWSKI/DUSSMAN/WM DEMBUD we wrześniu w 100% na jednego płatnika,
brak duplikatów `ID obiektu` i nazw w ramach konta, CRLF w 2792 komórkach poprawnie spłaszczone (brak „luźnych” linii w notatkach),
polskie znaki OK, 617 wierszy w 1,8 s, `test-baza-obiektowa` 26/26 na `a1`. Wzorzec sekretów łapie wszystkie realne kody
z 8 starych notatek (#1253, #1352, #1450, #1510, #1513, #1517, #1576, #1581).

---

## WYSOKA

### W1. Odświeżenie przesuwa start okresu usług W PRZÓD i kasuje historię usług (25 okresów, 13 obiektów)
**Status: NAPRAWIONE.** `planServicePeriods` (osobno na usługę): szacowany start → data z eksportu; wcześniejszy start → tylko gdy jedyny okres ma datę z rejestru; późniejszy start → nowy okres po zakończonym, albo domknięcie datą końca z rejestru + nowy okres (#1252: dwa okresy), inaczej nic + „Pola NIE nadpisane” (#1389, #1233, #1276, #1317, #1337). Prawdziwy start nigdy nie rośnie. Asercje: „historia usług nie zaczyna się później niż start z rejestru CMA”, „okresy tej samej usługi nie nachodzą na siebie” (DB) + 6 przypadków jednostkowych (#1389, #1252, idempotencja, wznowienie po zakończonym, szacowany, wstecz/ręczny).

`scripts/import-obiekty-2026-11.ts:544-552` (zapis: `:762-768`). Warunek `s.startEstimated || (oldStart && s.startDate === oldStart)`
przestawia start na `newStart` bez względu na kierunek. W eksporcie wieże/obiekty po przestawieniu albo wznowieniu mają NOWĄ datę
„Rozpoczęcie monitorowania” — skrypt traktuje ją jak poprawkę daty, a nie nowy okres.

Dowód (`base` → `a1`, `object_services` z niezmienionym `id`):

| obiekt | stary start (nieszacowany) | nowy start | rejestr lipcowy |
| --- | --- | --- | --- |
| #1389 PBDIM MICHAŁÓW REGINÓW Wieża | 2023-12-13 | **2026-10-02** | start 2023-12-13, bez końca |
| #1252 CHRZANOWSCY MOVIMENTO Lublin | 2024-06-24 | **2026-08-06** | 2024-06-24 … 2026-03-12 (zakończony, potem wznowiony) |
| #1233 ASILI Nowy Pawłów | 2025-08-07 | 2026-08-28 | |
| #1276 Eko Prime Osiek, #1317 GLOK Most Poniatowski, #1337 GTE Skotniki | 2026-04…06 | 2026-07…09 | |

(po 2 okresy: kamery + sswin). Prawie 3 lata usług #1389 i 2 lata #1252 znikają z `object_services` — źródła prawdy dla
timeline'u „rozpoczęć” w Analityce i historii obiektu. Po `--apply` nie da się tego odtworzyć bez backupu. Dla #1252 poprawny stan to
dwa okresy (2024-06-24–2026-03-12 i od 2026-08-06), a skrypt robi jeden „od 2026-08-06”.

Odtworzenie: `--apply` na kopii, potem
`select o.object_id,o.start_date,n.start_date from base.object_services o join a1.object_services n using(id) where o.start_date<>n.start_date`.

Poprawka: start przestawiać tylko gdy `startEstimated` albo `newStart < s.startDate` (doprecyzowanie wstecz). Gdy `newStart > s.startDate`
dla nieszacowanego okresu: domknąć stary okres (`oldEnd` z rejestru albo dzień przed `newStart`) i wstawić nowy od `newStart`,
albo co najmniej wrzucić to do „Pola NIE nadpisane” do decyzji człowieka. Asercja w teście: żaden nieszacowany `start_date` nie rośnie.

---

## ŚREDNIA

### S1. Nowy obiekt bez daty startu, a z datą końca → okres z `end_date < start_date`, którego API nie da się potem zapisać
**Status: NAPRAWIONE.** `newObjectPeriod`: brak startu + koniec → start szacowany = min(„Data dodania”, koniec); obie daty odwrócone → start = koniec + ostrzeżenie. 425455 → okres 2026-10-13…2026-10-13 (szac.). Asercja DB „koniec nie wcześniejszy niż start” + jednostkowa.

`:623-643` (`serviceStart: start` = null), `:746` (`plan.serviceStart ?? TODAY`) + `serviceEnd` z eksportu.
Dowód: CMA 425455 „Moczydłowska 65G” (Hobus): brak „Rozpoczęcia”, „Zakończenie” 2026-10-13 → obiekt #2057, okres
`sswin 2026-11-02 … 2026-10-13`, `start_estimated=1`. Walidator API (`src/lib/object-services-validate.ts:73`) odrzuca taki okres:
`parseObjectServices(<okresy #2057>)` → „SSWiN: data zakończenia nie może być wcześniejsza niż data rozpoczęcia”. Formularz obiektu wysyła
pełną listę okresów, więc każdy zapis usług tego obiektu kończy się 400, dopóki ktoś nie zgadnie, co poprawić. `test-baza-obiektowa`
przechodzi 26/26 (patrz N8). Ten sam błąd dotknie każdy przyszły wiersz z samym końcem.

Poprawka: gdy brak startu, a jest koniec — start = min(`Data dodania`, koniec) albo = koniec (szacowany); ewentualnie nie tworzyć okresu
i zgłosić w raporcie. Ostrzeżenie w raporcie dla `end < start` także dla wierszy z obiema datami (w eksporcie: 174806 Bar Bliss 17,
301764 Voestalpine — oba istniejące, ścieżka odświeżenia je poprawnie pomija).

### S2. `--close-periods` zamyka okresy obiektu, któremu skrypt sam uznał status za ręczną edycję
**Status: NAPRAWIONE.** Okresów nie domykamy, gdy data końca minęła, a status obiektu po przebiegu to `active` (ręczna decyzja) — pozycja w „Pola NIE nadpisane”. Odtworzenie `m1` (#1553 active + `--close-periods`): okres OFI otwarty, `has_ofi=1`. Asercja DB „obiekt aktywny z okresami ma trwającą usługę” + jednostkowa (`allowEnds`).

`:553-560` (plan `serviceEnds` liczony bez względu na `plan.kept`), `:770-776`.
Dowód (`m1`): obiekt #1553 Direx (wygaszony w CMA 2024-01-01) ręcznie przywrócony do `active`. Przebieg `--apply --close-periods`:
raport — „status: active / inactive / status różny od wrześniowego — edycja ręczna” (status zostaje), ALE okres OFI
`2023-06-26 → 2024-01-01` zostaje domknięty i `has_ofi` spada do 0. Wynik: obiekt aktywny bez żadnej usługi, wypada z flag,
splitu kosztu CMA i filtrów „aktywne usługi” — dokładnie wbrew decyzji użytkownika, którą skrypt uszanował polem obok.

Poprawka: nie planować `serviceEnds` dla obiektów, których status skrypt zostawił jako ręczny (albo których `status = 'active'`);
wrzucić je do „Pola NIE nadpisane”.

### S3. Regex central alarmowych łapie domeny e-mail kont aplikacji (`@sgo`), nie typ urządzenia → konto pracownika Hobus wchodzi jako obiekt SSWiN
**Status: NAPRAWIONE.** Sufiks typu dopasowywany na końcu (`/@(…)$/i`) dla kamer, SSWiN i central; `hobus`/`arimax` usunięte; 366743 → `decision: "test"` w `2026-11-nowe.json`. Asercje: jednostkowa `servicesFor` (e-mail @sgo ≠ SSWiN, prawdziwe sufiksy działają) + decyzja 366743 = test (test 4b pilnuje braku obiektu).

`:240` `ALARM_PANEL_DEV_RE = /@(satel|pulson|visonic|arimax|sms|hobus)\b/i`. W eksporcie `@hobus` i `@arimax` występują wyłącznie
jako fragment adresu e-mail urządzenia typu `@sgo`: `arkadiusz.lipski@hobus.pl@sgo`, `eloe@arimax.pl@sgo` (`\b` przed kropką pasuje).
Dowód (`a1`): CMA 366743 „Arkadiusz” — jedyne urządzenie `arkadiusz.lipski@hobus.pl@sgo`, bez adresu i miasta → obiekt #1929,
`status=active`, `has_sswin=1`, okres `sswin od 2023-07-13`, płatnik HOBUS. To konto aplikacji pracownika Hobus, nie obiekt klienta
(hipoteza 6 — powinno być „test”/pominięte). #2045 „Eloe - serwerownia” dostaje SSWiN przez `@arimax` w e-mailu (tu akurat ma też
`@pulson`, więc wynik się nie zmienia).

Poprawka: dopasowywać sufiks typu na KOŃCU identyfikatora (`/@(satel|pulson|visonic|sms|stationary|sai|ebs)$/i`), usunąć `hobus`/`arimax`
z listy (to nie typy central); w `2026-11-nowe.json` dać 366743 `decision: "test"` (konto aplikacji pracownika).

---

## NISKA

### N1. Dane osobowe z „Opis obiektu” trafiają do notatki (imię, nazwisko, telefon komórkowy)
**Status: NAPRAWIONE.** `PHONE_RE` w `sanitize()` — pole z numerem telefonu wypada w całości (jak pole z sekretem). W tym eksporcie: 1 nowy obiekt bez „Opis:” (Lexus Romanowski). Asercje: notatki z eksportu 2026-11 bez telefonów (DB) + jednostkowa.
`:413-414`, `:182-183` — `sanitize` nie filtruje numerów telefonów. Dowód: #2055 Lexus Romanowski Radom (CMA 424579), notatka:
„Osoba do kontaktu … kierownik działu części Marcin Szczerbiński, tel. 660 757 093”. Docs obiecują, że telefony nie są czytane.
Waga niska, bo kartoteka już celowo trzyma „Osoby upoważnione (CMA)” z telefonami (318 obiektów, `scripts/uzupelnij-kontakty.ts`).
Poprawka: wyciąć/zamaskować `(\+48)?\s?\d{3}[ -]?\d{3}[ -]?\d{3}` i „tel.” w polach opisowych albo świadomie to udokumentować.

### N2. Przyszła data końca = obiekt od razu `inactive` (regres względem importu wrześniowego)
**Status: NAPRAWIONE.** `exportStatus`: koniec < dziś → inactive, przyszły → active, nieczytelny → null (status bez zmian). Asercja jednostkowa.
`:259` `exportStatus` — każde niepuste „Zakończenie” daje `inactive`; wrzesień miał `end < TODAY`.
Dowód (`f1`, `--file` z Pląsy 14 „Zakończenie” = 2027-03-31): obiekt #2012 `status=inactive`, a okres `sswin 2023-08-17 … 2027-03-31`
→ `has_sswin=1`. W tym eksporcie 0 takich wierszy, ale ścieżka odświeżenia też wygasi aktywne obiekty z zaplanowanym końcem umowy.
Poprawka: `end && end.slice(0,10) < TODAY ? "inactive" : "active"`.

### N3. Dziury w filtrze sekretów
**Status: NAPRAWIONE.** `SECRET_RE` poszerzony (kod… + cyfry bez „kod pocztowy”, kłódki, PIN, `1234#`/`*3456`, słowo-klucz + ≥4 cyfry). Przy okazji złapał hasło `AlfaGroup2025#` w opisie 383639 (istniejący obiekt — nie trafiało do notatek). Asercje: wszystkie 10 przykładów łowcy + 4 zwykłe opisy, które muszą przejść.
`:182-183`. Dowód (wykonanie regexu): przechodzą „Kod na bramę 1234#”, „kod klatki 4321”, „Kod drzwi 4455”,
„kod otwierający bramę: 99”, „Kłódka: 1234”, „furtka 5678#”, „Brama: 1234*”, „Domofon 12*3456”, „Pinem 1234 rozbrajamy”,
„Alarm 4321 uzbrojenie”. W obecnym eksporcie 0 trafień w importowanych wierszach (sprawdzone szerokim wzorcem), więc to luka na przyszłe eksporty.
Poprawka: `\bkod\w*\b[^.\n]{0,25}\d{3,}`, `k[łl][óo]dk\w*\s*[:\-]?\s*\d`, `\bpin\w*`, `\d{3,}\s*[#*]|[#*]\s*\d{3,}`.

### N4. Dwa wiersze eksportu zmapowane na ten sam obiekt → drugi nadpisuje adres/współrzędne pierwszego
**Status: NAPRAWIONE.** Cel odświeżenia ustalany dla wszystkich wierszy przed planowaniem; `findDuplicateTargets` — oba wiersze pominięte, ostrzeżenie + sekcja raportu. Odtworzenie `d1`: #1233 nietknięty. Asercja jednostkowa.
`:340-344`, `:569-583`. Mapowanie `monitored_objects.object_id` w module CMA (`src/routes/monitored-objects.ts:371`) nie pilnuje
unikalności, a plany liczone są z jednego zrzutu obiektu. Dowód (`d1`: rejestr 376590 Chrzanowscy Lublin przepięty na #1233 ASILI Nowy Pawłów):
po `--apply` #1233 ma adres „ul. Związkowa 24” i współrzędne 51.279991, 22.502765 (Lublin), start okresów z drugiego wiersza.
Poprawka: wykryć powtórzony `objectId` w pętli odświeżenia i oba wiersze wrzucić do raportu zamiast planować.

### N5. `TODAY` w UTC
**Status: NAPRAWIONE.** `localDate()` = `zonedToday()` (Europe/Warsaw) w imporcie i w teście. Asercja jednostkowa (00:30 CET, 23:30 UTC latem).
`:70` `new Date().toISOString().slice(0,10)`. Dowód: `new Date("2026-11-03T00:30:00+01:00").toISOString().slice(0,10)` → `2026-11-02`.
Przebieg między północą a 01:00/02:00 czasu PL daje wczorajszy „szacowany” start i porównania statusu. Poprawka: data lokalna (`Europe/Warsaw`).

### N6. Daty w innym formacie gubione bez ostrzeżenia
**Status: NAPRAWIONE.** `cellDates: true` + daty czytane z surowych komórek; `parseExportDate`: ISO (z godziną), `DD.MM.RRRR`, Date, numer seryjny; nieczytelna → `warn()`. Sprawdzone na zmodyfikowanym xlsx (komórka-data, „02.10.2026”, „10/13/26” → ostrzeżenie). Asercja jednostkowa (9 przypadków).
`:226-229` (`isoOrNull`), `:269` (`raw: false`). Dziś daty są tekstem ISO (523 + 170 komórek, 0 innych formatów). Gdy Safestar
wyeksportuje je jako komórki typu data, `raw:false` zwraca `10/26/18` → `isoOrNull` = null → start „szacowany = dziś”, linia
„Monitoring od” znika, a W1 nie zadziała jak trzeba — bez słowa w raporcie. Dowód: xlsx z komórką-datą → `'10/26/18'`; wiersz
z „02.10.2025” (`f1`) — brak linii „Monitoring od”, brak ostrzeżenia. Poprawka: `cellDates: true` + obsługa `DD.MM.RRRR`,
`warn()` dla niepustej, nieparsowalnej daty.

### N7. Przebieg na kopii nadpisuje raport „produkcyjny” w repo
**Status: NAPRAWIONE.** `reportPathFor`: `--report` → wskazany plik; kopia → `<kopia>.db.RAPORT-import-2026-11.md`; repo `obiekty/RAPORT-import-2026-11.md` tylko przy `--apply` na bazie domyślnej (suchy na domyślnej → `…-suchy.md`). Przebiegi napraw nie zmieniły md5 raportu w repo. Asercja jednostkowa.
`:62`, `:925-926` — `obiekty/RAPORT-import-2026-11.md` zawsze w katalogu repo, niezależnie od `ALFA_DB_PATH` (tu nadpisany przez każdy
przebieg testowy — przywrócony ręcznie). Poprawka: raport obok bazy albo nazwa z sufiksem bazy, gdy `ALFA_DB_PATH` ≠ domyślna.

### N8. Test kartoteki nie łapie okresu z końcem przed startem
**Status: NAPRAWIONE.** Dodane asercje: `end_date >= start_date` (globalnie) oraz pełny `SECRET_RE` importu + telefony dla notatek obiektów z eksportu 2026-11 (stare notatki z 8 znanymi kodami pilnuje dalej węższy test 6). Na wyniku starego skryptu test daje 3 błędy (S1, W1, N1); po poprawkach 51/51.
`scripts/test-baza-obiektowa.ts` — brak asercji `end_date >= start_date`; na `a1` (z okresem z S1) wynik 26/26. Wzorzec sekretów w teście
(`:212`) węższy niż `SECRET_RE` importu (bez `kod…`, `pin`, `szyfr`). Poprawka: dodać obie asercje.

---

## Do weryfikacji z użytkownikiem (dane, nie kod)

Przeniesione (z pkt. 4 — późniejsze starty okresów) do `docs/IMPORT-OBIEKTY-2026-11.md` → „Do sprawdzenia przez użytkownika”. Skrypt ich nie rozstrzyga.

1. **DES Lewantpool (423387) i DES - biuro Lewandpol (423867)** — ten sam adres Otolińska 8 Płock i identyczne współrzędne, bez urządzeń,
   bez dat monitorowania, grupa „Przedszkole CMA”, dodane 2026-08-25 i 2026-09-07 → dwa obiekty #2051/#2052 z usługą „kamery” od „dziś (szac.)”.
   Wygląda na jeden obiekt wpisany dwa razy (literówka w nazwie) i jeszcze nieuruchomiony.
2. **„Repiter - Batuty 7” (367361)** — przekaźnik radiowy (`0776@visonic`) zaimportowany jako obiekt klienta Hobus z SSWiN.
3. **Wałbrzyska 2A / 4 / 6 / 6 (drugi numer)** — tuż przy siedzibie Hobus (Wałbrzyska 6a, kartoteka #589); możliwe obiekty własne Hobus.
   Także ogólnie: grupa „Przedszkole CMA” zawiera wiersze testowe (NDI Księżycowa - test, Chojnacki) — obiekty z tej grupy bez urządzeń
   i bez startu warto traktować jako „jeszcze nie uruchomione”, a nie aktywne.

## Poza rewirem (do wiadomości)
- 318 istniejących notatek ma sekcję „Osoby upoważnione (CMA)” z nazwiskami i telefonami (`scripts/uzupelnij-kontakty.ts`) — świadoma decyzja
  innego skryptu, ale kłóci się z deklaracją z `docs/IMPORT-OBIEKTY-2026-11.md` („telefony nie są czytane”).
- `SSWIN_DEV_RE` z importu wrześniowego liczy `@sai` jako SSWiN — w nowych obiektach `@sai` siedzi praktycznie na każdej wieży kamerowej
  obok `@dahua/@hikvision`; jeśli `sai` to moduł analityki/sterownik wieży, a nie centrala, flagi SSWiN wież są zawyżone (konwencja z września — nie zgłaszam jako bug).
