# Import obiektów z eksportu CMA 2026-11-02

Skrypt: `scripts/import-obiekty-2026-11.ts` · decyzje płatników nowych obiektów: `scripts/data/mapowanie-obiektow/2026-11-nowe.json`
· raport: `obiekty/RAPORT-import-2026-11.md` (gitignore) · test: `scripts/test-baza-obiektowa.ts` (rozszerzony o eksport 2026-11).

Źródło: `Obiekty - wypolerowane 2026-11-02.xlsx` w katalogu repo (617 wierszy, eksport Safestar; konta „ALFA Group” 442 i „Hobus sp. z o.o.” 175).
Cel: kartoteka CRM (`contractors` + `objects` + `object_services`). **`monitored_objects` nie jest ruszane.**

## Uruchamianie

```bash
# zawsze najpierw kopia (Node 22 — better-sqlite3):
ALFA_DB_PATH=/ścieżka/kopia.db npx tsx scripts/import-obiekty-2026-11.ts             # suchy przebieg
ALFA_DB_PATH=/ścieżka/kopia.db npx tsx scripts/import-obiekty-2026-11.ts --apply     # zapis
ALFA_DB_PATH=/ścieżka/kopia.db npx tsx scripts/import-obiekty-2026-11.ts --apply --close-periods
ALFA_DB_PATH=/ścieżka/kopia.db npx tsx scripts/test-on-copy.ts scripts/test-baza-obiektowa.ts
```

Kopię najprościej zrobić `better-sqlite3` `.backup()` (baza w WAL — sam `cp` pliku `.db` bywa niekompletny), potem `src/db/migrate.ts` na kopii.
`test-on-copy.ts` NIE działa z `TMPDIR` ustawionym na scratchpad (tsx: `EADDRINUSE` na pipe) — zostaw domyślne `/tmp`.

## Co robi

1. **415 wierszy z wrześniową decyzją** (`cma-1..3.json`): tylko odświeżenie istniejącego obiektu — adres (Ulica + Numer budynku),
   miasto, współrzędne (parą), status, linie notatki „Monitoring od/do”, daty startu okresów usług.
   - Reguła „bez nadpisywania ręcznych zmian”: pole zmienia się tylko, gdy obecna wartość jest pusta albo RÓWNA temu, co wrześniowy import
     wyprowadził z `monitored_objects` (rejestr z lipca). Inna wartość = edycja ręczna → zostaje i trafia do sekcji „Pola NIE nadpisane”.
   - Status: `Zakończenie monitorowania` niepuste → `inactive`. `inactive → active` tylko gdy w rejestrze lipcowym była data końca, a w eksporcie
     już jej nie ma (eksport nie ma kolumny statusu, więc brak daty końca nie dowodzi powrotu obiektu).
   - Okresy usług: start „szacowany” (`start_estimated=1`) albo równy lipcowemu `monitoring_start` → data z eksportu.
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
  @dahua/@hikvision/@vdev, SSWiN z @sai/@ebs/@stationary) **plus** centrale alarmowe `@satel|@pulson|@visonic|@arimax|@sms|@hobus` → SSWiN.
  Bez tego 174 obiekty Hobus (czysty monitoring alarmowy) weszłyby bez żadnej usługi. Rozszerzenie dotyczy tylko nowych obiektów.
  4 obiekty Hobus bez urządzeń zostają bez usług.
- **Okresy usług nowych obiektów**: start z eksportu (brak → dziś + `start_estimated`), koniec z eksportu; potem `syncObjectServiceFlags`.
- **Domykanie okresów istniejących obiektów** tylko z `--close-periods` (migracja 0084 celowo zostawiła okresy otwarte — „osobna, świadoma decyzja”).
  Na 2026-11-02: 183 okresy w 115 obiektach czekają na tę decyzję użytkownika. Domknięcie gasi flagi `has_*` → obiekt wypada z podziału kosztu CMA.
- **Notatki**: Kategoria CMA, Dopłaty (Dane dodatkowe 2), Patrol (Interwencje), Monitoring od/do, Lokalizacja, Opis (≤300 zn.), Konto CMA, ID CMA,
  „Źródło: eksport CMA 2026-11-02”. Nie są czytane kolumny: osoby upoważnione/telefony/hasła/hasła przymusu, Urządzenia (tylko do wykrycia
  usługi), Dane dodatkowe 3–5, Identyfikator 2/3. `sanitize()` = kopia wrześniowego filtra poszerzona o „kod do/dostępu/wejścia…”, „szyfr”, „pass”.

## Pułapki / znaleziska

- Plik „wypolerowany” ma poprawione adresy (`ul.` z kropką, „3A” zamiast „3 A”) — stąd ~248 zmian adresu przy odświeżeniu; to oczekiwane.
- `monitored_objects` 418254 (ESIX Stare Bielice Farma 1, obiekt #1279) nie występuje w eksporcie — do wyjaśnienia (usunięty z CMA?).
- **Istniejące (sprzed importu) notatki 8 obiektów zawierają kody dostępu** (#1352 „Kod do kłódki…”, #1510 kody drzwi/telefonu wspólnoty,
  #1581 „kod wejściowy”, #1253, #1450, #1513, #1517, #1576 — kody bram/domofonów/klatek). Pochodzą z wcześniejszych edycji, nie z tego importu; do ręcznego
  wyczyszczenia. (#1237/#1344 „pod przymusem” to opis alarmu napadowego — nie sekret.)
- Weryfikacja na kopii (2026-11-02): 382 → 572 obiekty, 624 kontrahentów (0 nowych, 1 przywrócony do aktywnych: „MAGDA” Leonarda Przybyłek), 0 trafień wzorców sekretów
  w nowych notatkach, 0 fragmentów z kolumn sekretów (9681 tokenów) w notatkach nowych obiektów; `test-baza-obiektowa` 26/26 (także po
  `--close-periods`), na bazie sprzed importu 23/23.
