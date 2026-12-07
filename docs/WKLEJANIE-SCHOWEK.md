# Wklejanie ze schowka (Ctrl+V)

Wspólny helper: `frontend/src/lib/clipboard.ts`.

## Notatki wydarzeń

- **Helper `clipboardFiles(dataTransfer)`** (`lib/clipboard.ts`, obok `clipboardImages`): zwraca wszystkie pliki ze schowka — zrzuty i pliki skopiowane w eksploratorze. Obrazki bez prawdziwej nazwy („image.png”, pusta) dostają `wklejony-RRRR-MM-DD-HHMMSS[-n].ext`, pliki z nazwą ją zachowują. Pusta tablica = sam tekst → handler nie woła `preventDefault`.
- **Pułapka Office:** Word/Excel/Outlook kopiują tekst razem z jego „zdjęciem” (`image/png`). Gdy w schowku jest `text/plain`, a pliki to same obrazki, `clipboardFiles` zwraca `[]` — wkleja się tekst. Nie-obrazki (np. PDF) przechodzą zawsze.
- **Kompozytor notatki** (`CalendarEventNotes.tsx`, `data-testid="note-add"`): `onPaste` na całym kontenerze → `addFiles` (te same limity/walidacja co wybór z dysku, photoMeta czytane przy wysyłce jak dla plików z dysku). `stopPropagation`, żeby dialog nie dodał drugi raz. Podpowiedź: placeholder pustego pola i title spinacza.
- **Całe okno wydarzenia** (`CalendarEventDialog.tsx`): `onPaste` dołożony do `dropProps` (te same warunki co drop: `dropEnabled`) → ta sama ścieżka co upuszczenie pliku (`setDroppedFiles` → rozwinięcie dziennika → `notesRef.addFiles`). Działa np. z fokusem w tytule/opisie; pomija zdarzenia już obsłużone (`defaultPrevented`). Drop maila `.msg` na komórkę kalendarza nietknięty.
- **Panel technika** (`technik/zlecenie/Notatki.tsx`): `onPaste` na sekcji dodawania → `pickPhotos(files, "upload")` (limit, odsiew nie-zdjęć z toastem, EXIF z oryginału przed kompresją). Podpowiedź w `title` pola.
- `AttachmentUploader.tsx` **nie** zmieniony (używają go tylko Grupy interwencyjne i drafty umów — zakres drugiego agenta).
- Frontend nie ma vitesta — helper sprawdzony skryptem tsx (zrzut → `wklejony-…`, dwa zrzuty → `-2`, PDF zachowuje nazwę, tekst z Worda → `[]`).

## Audyt innych modułów

Stan na 2026-12-07 (poza notatkami wydarzeń, AttachmentUploaderem i /technik — to osobna sekcja). Wspólny helper dla dialogów:
`frontend/src/lib/pasteFiles.ts` → `takePastedImages(e)` — obrazki ze schowka (przez `clipboardImages`), `preventDefault` tylko gdy są obrazki
(zwykły tekst wkleja się jak dotąd); gdy zdarzenie już obsłużył ktoś głębiej (`defaultPrevented`, np. przyszły paste w AttachmentUploaderze) — zwraca `[]`, więc bez dublowania.
Paste wisi na `DialogContent` (całe okno), bo strefa uploadera nie dostaje fokusu.

| Miejsce | Miało paste? | Co zrobiono / rekomendacja |
|---|---|---|
| Manuale (`ManualDialog`, `ManualSectionsEditor`) | tak | bez zmian — wzorzec |
| CMA grupy interwencyjne: `InterventionCompanyDialog`, `InterventionTermDialog`, `InterventionDialog` | nie | Ctrl+V w oknie → `queue.addFiles(images, attachments.length)` (te same limity/typy co „Dodaj pliki”), blokada przy `busy` |
| Umowy → drafty: `ContractDraftAttachments` | nie | jw., tylko gdy `editable` |
| Umowy → drafty: `ContractDraftDialog` | nie | jw., tylko w kroku „pola” (uploader nie istnieje w kroku „wybór”) |
| Umowy → `ExternalContractDraftDialog` (PDF umowy zewnętrznej) | nie (drop był) | od 2026-12-07 Ctrl+V PDF-a — sekcja „Umowy: wklejanie PDF” |
| Rejestr umów `pages/Contracts.tsx` (dokument PDF) | nie | od 2026-12-07 Ctrl+V PDF-a + strefa drop — sekcja „Umowy: wklejanie PDF” |
| Monitoring → `MonitoringOfferDialog` (galeria zdjęć oferty) | nie | Ctrl+V + drag&drop zdjęć na okno; wspólna lista typów `PHOTO_TYPES` (JPG/PNG/WebP) dla wyboru, wklejenia i upuszczenia |
| Magazyn → `WarehouseItemForm` (zdjęcie towaru) | nie | Ctrl+V obrazka (zrzut, „Kopiuj obraz” ze strony sklepu) → `handlePhoto`; upuszczony obrazek → zdjęcie (wcześniej szedł do importu strony sklepu i się wywalał), HTML dalej do importu |
| Magazyn → `WarehouseDocumentForm` (załącznik faktury PZ) | nie | Ctrl+V zrzutu/skanu → `handleInvoiceFile` (limit 10 MB), tylko PZ i tylko gdy faktury jeszcze nie ma; typ PNG/JPG jak w `accept` |
| `ObjectForm` / `OrderForm` | tak (tekst: link Maps → pole linku) | bez zmian — brak pól plików |
| `components/AttachmentList.tsx` | — | tylko lista (bez wgrywania) — nic do zrobienia |
| `ObjectNotes` (notatki obiektu), /handlowy (kompozytor „Co ustaliłeś?” na karcie szansy) | tak (od 2026-12-07) | wybór z dysku, drag&drop i Ctrl+V; tabela object_note_attachments (migracja 0129), notatki szansy przez CalendarEventNotes/addNoteWithFiles — szczegóły: docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md. Od 2026-12-07 także oferty z V-Tools (okno oferty: Ctrl+V/drop/wybór, lista na karcie) i „Ustalenia” szansy (Ctrl+V także z fokusem w polu tekstu) — tabela lead_attachments (migracja 0130), sekcja „Pliki na karcie szansy” |
| Importy: `CmaPatrols`, `CmaReports`, `TechnicalObjects` (xlsx/csv), `AdminMaintenance`, import PZT | — | pominięte celowo (paste bez sensu) |

## Umowy: wklejanie PDF (2026-12-07)

- Helper `components/contracts/pastePdf.ts`: `takePastedPdf(e)` na `clipboardFiles` → `null` (sam tekst /
  `defaultPrevented` — bez `preventDefault`, tekst wkleja się normalnie), `{ file }` (pierwszy PDF) albo
  `{ error }` (same obrazki → „Wklejono obrazek — tutaj przyjmujemy tylko PDF…”; inny plik → „nie jest
  PDF-em”). `isPdfFile` = ten sam test co przy wyborze z dysku.
- `ExternalContractDraftDialog`: `onPaste` na `DialogContent` → `take()` (te same walidacje: PDF, pusty, 5 MB);
  blokada przy `busy`. Tekst strefy wspomina Ctrl+V.
- `pages/Contracts.tsx` (formularz rejestru): wspólne `takeDoc()` dla wyboru, upuszczenia i wklejenia
  (PDF + pusty + 5 MB jak `ATTACHMENT_MAX_BYTES`; wcześniej wybór sprawdzał tylko typ); `onPaste` na
  `DialogContent` (`data-testid="umowy-rejestr-form"`), strefa drop na ramce „Dokument (PDF)”
  (`umowy-rejestr-dokument-drop`, podświetlenie przerywaną ramką jak w dialogu PDF). Input pliku czyszczony
  po wyborze (ten sam plik drugi raz).
- Test (Playwright, syntetyczny `ClipboardEvent` z `DataTransfer`): tekst → nie zablokowany; PNG → komunikat;
  `.txt` → „nie jest PDF-em”; PDF → plik wybrany, błąd znika; drop PDF na rejestrze → plik wybrany. Bez zapisu.
