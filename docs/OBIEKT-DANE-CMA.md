# Dane z CMA (Safestar) w kartotece obiektu

Stan: faza 1 i faza 2 gotowe (2026-11-02, niezacommitowane). Faza 2 = podpięcie biblioteki pod oba importery — sekcja „Faza 2” niżej.

Cel: obiekt (`objects`) przechowuje WSZYSTKIE dane z eksportu obiektów Safestar/CMA
(`Obiekty - wypolerowane 2026-11-02.xlsx`, 39 kolumn), które importery dotąd gubiły albo
wpisywały okrojone do `notes`.

## Model danych (migracja `0121_object_cma_data`, `when` 1789300028000)

**Jawne → kolumny `objects.cma_*`** (wszystkie NULL-owalne, tekst poza ID):

| Kolumna eksportu | Kolumna | Uwagi |
|---|---|---|
| ID obiektu | `cma_external_id` integer | indeks UNIKALNY częściowy (`WHERE cma_external_id IS NOT NULL`) |
| Konto | `cma_account` | |
| Nazwa obiektu | `cma_name` | nazwa w CMA (kartoteka może mieć inną) |
| Kategoria obiektu | `cma_category` | w eksporcie 2026-11 pusta |
| Identyfikator 1/2/3 | `cma_identifier1/2/3` | |
| Adres, Kod pocztowy | `cma_address`, `cma_postal_code` | `address`/`city` kartoteki zostają bez zmian |
| Urządzenia | `cma_devices` | identyfikatory z sufiksem typu, BEZ numerów SIM |
| Interwencje, Grupy | `cma_interventions`, `cma_groups` | |
| Rozpoczęcie/Zakończenie monitorowania | `cma_monitoring_start/end` | YYYY-MM-DD; nieczytelna data zostaje surowa + ostrzeżenie |
| Data dodania | `cma_added_at` | „YYYY-MM-DD HH:MM:SS” jak w eksporcie |
| Dane dodatkowe 1–2 | `cma_extra_data1/2` | |
| ID zewnętrzny | `cma_external_ref` | to NIE jest ID obiektu |
| Karta Obiektu (EKZM) / Techniczna (EKT) | `cma_card_ekzm`, `cma_card_ekt` | |
| Opis lokalizacji / Opis obiektu | `cma_location_description`, `cma_object_description` | opis PEŁNY (do ~10 tys. zn.), bez ucinania do 300 |
| Numer rejestracyjny / VIN / Broń | `cma_registration_number`, `cma_vin`, `cma_weapon` | w eksporcie 2026-11 puste |
| — | `cma_import_hashes` | techniczne: JSON `{pole: sha256[:16]}` wartości z ostatniego importu; API go NIE zwraca |
| — | `cma_synced_at` | ISO, ostatni import dotykający obiektu |

Ulica, Numer budynku, Miasto, współrzędne i „Nazwa obiektu z kategorią” biblioteka celowo pomija
(`CMA_HEADERS_HANDLED_ELSEWHERE`) — mają swoje kolumny i reguły w `scripts/import-obiekty-2026-11.ts`.

**Wrażliwe → tabela 1:1 `object_cma_secure`** (PK = `object_id`, FK cascade):
`authorized_persons` (JSON `[{order, person, phone, password, duressPassword}]` — złożone z czterech
numerowanych list eksportu PO NUMERZE), `devices_with_sim` („Urządzenia wraz z kartą SIM” — numery SIM),
`extra_data3/4/5`, `import_hashes`, `updated_by` (FK users, NULL = import), `created_at`, `updated_at`.

**Odstępstwo od pierwotnej listy:** Dane dodatkowe 3–5 są w tabeli wrażliwej, nie w `objects` —
w eksporcie zawierają loginy, hasła i adresy rejestratorów z hasłem w URL (zgodnie z wrześniową regułą
„hasła z extra_data3-5 nigdy do notes”). Dane dodatkowe 1–2 (numery, dopłaty) są jawne.

**Backfill w migracji:** (a) `cma_external_id` z linii `ID CMA: <cyfry>` na początku linii `notes`
(CRLF ok, tylko notatki z JEDNĄ taką linią, tylko ID jednoznaczne między obiektami); (b) potem z rejestru
`monitored_objects.object_id → external_id` dla obiektów bez ID (mapowanie jednoznaczne w obie strony,
ID jeszcze wolne). Duplikaty zostają NULL — do decyzji człowieka. Kopia dev (382 obiekty): 381 z ID.
Kopia produkcji `alfa-2026-11-02-1432.db` ma 10 obiektów i ostatnią migrację `when` 1789300027000 → 0121 wejdzie.

## Uprawnienia

- **`cma/dane-wrazliwe`** — nowy klucz (grupa CMA, „Osoby upoważnione i hasła obiektów”), NIE-nawigowalny
  (jak `technical/oferty-koszty`; w `NON_NAVIGABLE_KEYS` na froncie, bez wpisu w `API_TAB_MAP`).
  `view` = odczyt jawnym tekstem, `edit` = zapis. Admin ma wszystko. Klucz pojawia się sam w macierzy `/admin/users`.
- Trasy pod `/objects` dalej wymagają `objects` (view/edit) przez `tabPermissionGuard` — klucz wrażliwy działa DODATKOWO.
- **Zmiana `cma_external_id`** (POST/PUT obiektu) wymaga `cma/obiekty: edit` (403), duplikat → 409, śmieci → 400.
  Odesłanie TEJ SAMEJ wartości (formularz odsyła cały obiekt) uprawnienia nie wymaga.

## API

- `GET /objects` — jawne `cma*` w wierszach; bez `cmaImportHashes`; dane wrażliwe nigdy (osobna tabela).
  Szukajka: sama liczba w `search` = także dokładne `cma_external_id`. Filtr `?cmaId=<id>|none|any`. Sort `sort=cmaId` (NULL na końcu w obu kierunkach).
- `GET /objects/:id` — jawne `cma*` + `cmaSecure: {exists, personCount, canView, canEdit}` (BEZ wartości, także dla uprawnionych).
- `GET /objects/:id/cma-secure` — z kluczem view: wartości; bez klucza: ta sama struktura, każda niepusta wartość = `"••••"`,
  `masked: true`. `data: null` = brak danych. `Cache-Control: no-store`.
- `PUT /objects/:id/cma-secure` — tylko `cma/dane-wrazliwe: edit` (inaczej 403). Body: `authorizedPersons?` (lista
  `{person, phone, password, duressPassword}`, kolejność = numeracja), `devicesWithSim?`, `extraData3..5?`; brak klucza = bez zmian.
- `PUT /objects/:id` — jawne `cma*` walidowane (tekst, limity), `cmaImportHashes`/`cmaSyncedAt`/`cmaSecure` z body ignorowane.
- Historia: `object_history` dostaje `cma_sync` (import; JSON z NAZWAMI pól filled/refreshed/kept) i `cma_secure_updated`
  (ręczny zapis; same nazwy pól). Wartości wrażliwe NIGDY nie trafiają do `notes`, `object_history`, `activity_log` — test to sprawdza.

## Front

`frontend/src/components/ObjectCmaSection.tsx` na karcie obiektu (`ObjectDetails.tsx`, przed sekcjami handlowymi):
karta „Dane z CMA (Safestar)” — niepuste pola jawne, długie opisy zwijane, „Edytuj” (`objects: edit`; pole ID aktywne tylko z
`cma/obiekty: edit`). Pod spodem zwijany blok „Osoby upoważnione i hasła” — tylko gdy `cmaSecure.canView`; dane pobierane
dopiero po rozwinięciu i usuwane ze stanu po zwinięciu; hasła, hasła pod przymusem, SIM i Dane dodatkowe 3–5 jako „••••”
z przyciskiem odsłonięcia (pojedynczo); edycja w dialogu z kluczem `edit`. Lista obiektów: kolumna „ID CMA” (sortowalna),
szukajka przyjmuje ID. Historia: etykiety „Zaktualizowano dane z CMA” / „Zmieniono dane wrażliwe CMA”.

## Biblioteka `src/lib/object-cma-data.ts` — kontrakt dla fazy 2 (importery)

Plik nie otwiera bazy (bez importu `db/index`) — parser czysty, zapis na przekazanym `db`/`tx`.

```ts
import XLSX from "xlsx";
import { parseExportRow, upsertObjectCmaData } from "../src/lib/object-cma-data.js";

const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: null, raw: true });
for (const row of rows) {
  const parsed = parseExportRow(row);          // { externalId, public, secure, warnings }
  // ... importer ustala objectId (po cma_external_id, potem „ID CMA:” w notes / monitored_objects) ...
  const res = db.transaction((tx) => upsertObjectCmaData(tx, objectId, parsed /*, { overwrite: false } */));
  // res.filled / res.refreshed / res.kept[{field, reason: manual|id-conflict|id-differs}] — NAZWY pól do raportu
}
```

Reguła `upsertObjectCmaData` (domyślnie `overwrite: false`):
pusta wartość w eksporcie (`null`, `""`, `---`) nigdy nie czyści pola → puste pole w kartotece zostaje uzupełnione →
pole równe wartości z POPRZEDNIEGO importu (odcisk w `*_import_hashes`) jest odświeżane → inna wartość = ręczna zmiana,
zostaje (`kept: manual`). `overwrite: true` — eksport wygrywa (dalej bez czyszczenia nullem). `cma_external_id`: ustawiany,
gdy pusty i wolny; zajęty przez inny obiekt → `id-conflict`; inna wartość w kartotece → `id-differs` (bez zmiany, chyba że overwrite i wolne).
Ręczne zapisy (PUT obiektu / PUT cma-secure) NIE ruszają odcisków — dlatego kolejny import je rozpozna.
Pierwszy import po wdrożeniu: odcisków nie ma, więc wypełnione już pole z inną wartością liczy się jako „ręczne” (bezpiecznie).

Pozostałe eksporty: `parseNumberedList`, `mergeAuthorizedPersons`, `cleanCmaValue`, `cmaDateValue`, `parseCmaExternalId`,
`normalizeHeader`, `readObjectCmaSecure(db, id, reveal)`, `writeObjectCmaSecure`, `parseCmaSecureInput`, `cmaSecureSummary`,
`stripCmaInternal`, stałe `CMA_SECURE_PERMISSION`, `CMA_ID_PERMISSION`, `CMA_MASK`, `CMA_PUBLIC_TEXT_FIELDS`, `CMA_SECURE_TEXT_FIELDS`.

**Ponowny import tych samych danych nic nie pisze** (zmiana w fazie 2): gdy żadna wartość się nie zmienia, a odciski są
te same, `upsertObjectCmaData` nie robi UPDATE — `cma_synced_at` znaczy więc „ostatni import, który coś zmienił”
(wcześniej każdy przebieg przestawiał znacznik czasu, przez co „drugi `--apply` = 0 zmian” nie był prawdą na poziomie wierszy).
Test: `upsert #2: wiersz obiektu i danych wrażliwych bit w bit bez zmian`.

## Faza 2 — importery (2026-11-02)

Wspólne helpery w `scripts/import-obiekty-2026-11.ts` (eksportowane, używa ich też `import-baza-obiektowa.ts`):
`readCmaExportRows(path)` (xlsx `cellDates`, `raw: true`), `indexCmaExport(rows)` → `byId` (ID powtórzone w pliku wypada
w całości), `syncObjectCma(tx, objectId, parsed, stats)` (= `upsertObjectCmaData(..., { overwrite: false })` + liczniki),
`simulateInTransaction(fn)` (suchy przebieg wykonuje zapis w wycofywanej transakcji — liczby jak przy `--apply`),
`cmaSyncReport(...)` (sekcja raportu: wyłącznie NAZWY pól i liczby, nigdy wartości).

- **`import-obiekty-2026-11.ts`**: obiekt szukany najpierw po `objects.cma_external_id`, potem `monitored_objects.object_id`,
  potem linia `ID CMA:` w notatce (dla nowych z decyzją `nip` dodatkowo para kontrahent+nazwa). Dane CMA dostają: każdy nowy
  obiekt zaraz po utworzeniu i KAŻDY istniejący cel odświeżenia (także bez zmian adresu/statusu); obiekty wskazane przez kilka
  wierszy eksportu (N4) — nie. Sekcja „Dane z CMA w kartotece” w raporcie, linia „Dane CMA: …” w konsoli.
- **`import-baza-obiektowa.ts`**: plik eksportu domyślnie `Obiekty - wypolerowane 2026-11-02.xlsx` w katalogu repo
  (`--cma-file <xlsx>` — inny; brak pliku = ostrzeżenie, reszta importu działa). Dane CMA dostaje każdy planowany obiekt
  z ID z rejestru — nowy i istniejący (przebieg przyrostowy). Lookup: `cma_external_id` → `monitored_objects.object_id` → para.
  Sekcja w `obiekty/RAPORT-import.md`. Przy `--rebuild` suchy przebieg nie symuluje danych CMA (kartoteka i tak powstaje od nowa).
- Kolejność skryptów nie ma znaczenia: na kopii prod `baza → nowe` i `nowe → baza` dają identyczne dane CMA (oraz nazwy,
  adresy, miasta, statusy) dla wszystkich 569 obiektów; drugi przebieg obu = identyczny hash każdej tabeli.
- Linia `ID CMA:` w notatkach zostaje (idempotencja i stare bazy), ale źródłem prawdy jest kolumna.
- Obiekty bez danych CMA: ręczne obiekty produkcji bez odpowiednika w eksporcie (#3, #4, #7, #9, #11) i posterunek OFI z kadr.
  **Od decyzji użytkownika 2026-11-02** (powiązania 422543→#4, 423988→#7, 423916→#11, 420805→#9) bez danych CMA zostają tylko #3 i posterunek
  OFI — 573/575 obiektów z `cma_external_id` (szczegóły: docs/IMPORT-OBIEKTY-2026-11.md, „Decyzje użytkownika 2026-11-02”).

Testy integracji w `scripts/test-baza-obiektowa.ts` (sekcja 15, wykonywana gdy baza przeszła synchronizację i jest plik eksportu):
`cma_external_id` unikalne; każdy obiekt z eksportu (znacznik w notatce / powiązanie w rejestrze) ma ID w kolumnie; komplet pól
jawnych i wrażliwych (każda niepusta wartość eksportu jest w kartotece — równa albo zachowana ręczna zmiana z odciskiem importu);
wartości wrażliwe (hasła z cyfrą/znakiem ≥ 6 zn., tokeny z cyframi ≥ 6 zn. z Danych dodatkowych 3–5 i „Urządzeń z SIM”) nie
występują w `notes`, `object_history`, `activity_log` (test podaje tylko numery obiektów, nigdy wartości). Hasła-słowa
i hasła w postaci grup cyfr („123 456” — trafiają w fragmenty telefonów starszych notatek) są pominięte jako nierozróżnialne.
**Znalezisko na bazie dev:** notatka #1405 „Rezydencja Zegrze” zawiera wartość z „Dane dodatkowe 5” (wrześniowy filtr ją
przepuścił — znane z docs/IMPORT-OBIEKTY-2026-11.md) — do ręcznego wyczyszczenia na dev; kopia produkcji jest czysta.

## Parser — szczegóły i pułapki

- Numerowane listy: `N. tekst` zaczyna pozycję N; linia bez numeru dokleja się do poprzedniej (przed pierwszym numerem → pozycja 0);
  tekst bez numerów = pozycja 1; powtórzony numer dokleja; `---` = null; numeracja do 3 cyfr (w eksporcie są pozycje 10+).
  Pozycja z czterema pustymi polami wypada.
- Nagłówki dopasowywane bez wielkości liter i polskich znaków. Komórki-daty Excela i numery seryjne obsłużone.
- Na eksporcie 2026-11: 617/617 wierszy z ID, każda kolumna rozpoznana, zero ostrzeżeń.
- **Opis obiektu jest jawny z decyzji użytkownika**, choć ~48 opisów zawiera telefony osób kontaktowych (patrz
  docs/IMPORT-OBIEKTY-2026-11.md, N1) — do ewentualnej zmiany decyzji.
- „Urządzenia” (jawne) zawierają czasem e-maile kont aplikacji (`…@hobus.pl@sgo`) — jawne, bo bez nich nie da się wykryć usługi.
- `monitored_objects` (rejestr CMA z lipca) ma WŁASNE kolumny z osobami/hasłami (`authorized_*`, `duress_passwords`) — poza zakresem tej fazy.

## Testy

`npx tsx scripts/test-on-copy.ts scripts/test-object-cma-data.ts` — 72 asercje: parser, backfill (SQL z pliku migracji na bazie
w pamięci + spójność na kopii), upsert (puste/odświeżanie/ręczne/overwrite/konflikt ID), uprawnienia i wycieki (lista, karta,
notes, object_history, activity_log, cały wiersz `objects`), 403/409 na `cma_external_id`, szukajka/filtr/sort, cascade przy
DELETE, parser na prawdziwym eksporcie (same liczby).
