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
| Umowy → `ExternalContractDraftDialog` (PDF umowy zewnętrznej) | nie (drop był) | bez zmian — przyjmuje tylko PDF; zrzut ekranu nie ma sensu. Rekomendacja: ew. paste PDF-a skopiowanego z Eksploratora, gdy `clipboardFiles` będzie w `lib/clipboard.ts` |
| Rejestr umów `pages/Contracts.tsx` (dokument PDF) | nie | bez zmian — tylko PDF (jw.); drop też nie ma — rekomendacja: strefa drop jak w ExternalContractDraftDialog |
| Monitoring → `MonitoringOfferDialog` (galeria zdjęć oferty) | nie | Ctrl+V + drag&drop zdjęć na okno; wspólna lista typów `PHOTO_TYPES` (JPG/PNG/WebP) dla wyboru, wklejenia i upuszczenia |
| Magazyn → `WarehouseItemForm` (zdjęcie towaru) | nie | Ctrl+V obrazka (zrzut, „Kopiuj obraz” ze strony sklepu) → `handlePhoto`; upuszczony obrazek → zdjęcie (wcześniej szedł do importu strony sklepu i się wywalał), HTML dalej do importu |
| Magazyn → `WarehouseDocumentForm` (załącznik faktury PZ) | nie | Ctrl+V zrzutu/skanu → `handleInvoiceFile` (limit 10 MB), tylko PZ i tylko gdy faktury jeszcze nie ma; typ PNG/JPG jak w `accept` |
| `ObjectForm` / `OrderForm` | tak (tekst: link Maps → pole linku) | bez zmian — brak pól plików |
| `components/AttachmentList.tsx` | — | tylko lista (bez wgrywania) — nic do zrobienia |
| `ObjectNotes` (notatki obiektu), /handlowy (aktywności, karta szansy, oferty zewn.) | nie | brak backendu na pliki (object_notes, leads, lead-external-offers bez załączników) — NIE budowano. Rekomendacja: jeśli potrzebne, scope `objects/<id>/notes/<noteId>` w `calendar-attachments` + `AttachmentUploader` |
| Importy: `CmaPatrols`, `CmaReports`, `TechnicalObjects` (xlsx/csv), `AdminMaintenance`, import PZT | — | pominięte celowo (paste bez sensu) |
