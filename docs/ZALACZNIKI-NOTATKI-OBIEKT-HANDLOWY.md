# Zdjęcia i pliki w notatkach obiektu i w module Handlowy (2026-12-07)

Kontynuacja audytu z `docs/WKLEJANIE-SCHOWEK.md` (wiersz „ObjectNotes / handlowy”). Jeden mechanizm plików:
`src/lib/calendar-attachments.ts` (`storeUploads(scope, files)`, limit 15 × 5 MB, obrazki → WebP bez EXIF,
`photoMeta` + EXIF z oryginału). Żadnego drugiego systemu plików.

## Decyzje

1. **Notatki kartoteki obiektu** dostały własną tabelę `object_note_attachments` (bliźniak
   `calendar_note_attachments`, te same kolumny metadanych zdjęć z 0113 + `source_attachment_id`).
   Scope na dysku: `objects/<objectId>/notes/<uuid>.<ext>` — JEDEN katalog na obiekt, bo scope trzeba znać
   przed transakcją (id notatki powstaje w niej). Twarde usunięcie obiektu kasuje `objects/<id>` (trasa DELETE
   w `src/routes/objects.ts`). Soft delete notatki plików nie rusza (jak w kalendarzu).
2. **Notatka może mieć pustą treść, gdy ma pliki** (dodanie i edycja). Ostatniego pliku notatki bez treści nie da
   się usunąć osobno (400 — usuń całą notatkę); front nie pokazuje wtedy krzyżyka.
3. **Uprawnienia**: jak dotychczasowe notatki obiektu — `tabPermissionGuard` (`/objects` → klucz `objects`:
   view = lista i pobieranie plików, edit = zapis), dokładanie/usuwanie plików tylko autor notatki albo admin
   (`canManageObjectNote`). Brak sprawdzania widoczności obiektu (sales-scope) — tak jak w istniejącym GET notatek.
4. **Handlowy — gdzie się pisze notatki**:
   - *Aktywności* (`/handlowy/aktywnosci`, Pulpit) to wydarzenia kalendarza otwierane w `CalendarEventDialog` →
     `CalendarEventNotes`, które JUŻ mają pliki/drop/Ctrl+V. Nic do zrobienia.
   - *Kompozytor „Co ustaliłeś?”* na karcie szansy (`components/sales/LeadHistory.tsx` → `Composer`, panel „Teraz”)
     — główne miejsce pisania. Dostał kolejkę plików (`usePendingAttachments` + `AttachmentUploader`), Ctrl+V
     (`clipboardFiles`; sam tekst wkleja się normalnie) i drop na cały kompozytor. Zapis: wydarzenie jak dotąd,
     potem pliki jako NOTATKA tego wydarzenia (`calendarApi.addNoteWithFiles(id, "", files, {photoMeta})`) —
     izolacja działów (`eventForAccess`/calendar-scope) i limity bez zmian. Same pliki bez tekstu → tytuł wpisu
     z nazwy pliku / „Załączniki (N)”. Błąd plików nie cofa wpisu (komunikat w kompozytorze).
   - *Notatka szansy* (typ „notatka” bez `noteId`, dział handlowy, z `leadId`) dotąd odrzucała własne notatki (400).
     Teraz `isLeadNoteEvent()` (src/lib/calendar-mutations.ts) robi wyjątek w `addNote` i w trasie
     POST /calendar/events/:id/notes. **Kafelek notatki (z `noteId`) nadal 400.** Test `test-sales-calendar.ts`
     zaktualizowany (oczekuje 201).
   - *Historia* karty szansy: wiersze „Wykonane” z `notesCount > 0` pokazują miniatury/pliki
     (`components/sales/EventNoteAttachments.tsx`, `ActivityStreamRow` dostał prop `extra`). Potrzebne, bo
     `CalendarEventDialog` nie renderuje sekcji „Notatki” dla typu „notatka” (`!isNoteEvent`) — zdjęcia notatki
     szansy w oknie wydarzenia NIE są widoczne (plik dialogu był poza zakresem tej zmiany). **Rekomendacja:**
     w dialogu pokazać `CalendarEventNotes` także dla `event.type === "notatka" && event.noteId == null`.
   - *„Ustalenia”* szansy (`leads.notes`, `LeadSideSections`) to jedno stałe pole tekstowe — bez plików (świadomie;
     pliki do szansy idą przez kompozytor). Oferty zewnętrzne — osobny przepływ, pominięte.
5. **copyToObject kopiuje załączniki**: `copyCalendarNoteToObject` dociąga pliki notatki kalendarza, kopiuje je
   na dysk (`copyStoredFile` w calendar-attachments → nowy uuid w `objects/<id>/notes`) z metadanymi zdjęć
   i `source_attachment_id`. Kopia niezależna — skasowanie oryginału w kalendarzu nie rusza pliku w obiekcie.
   Notatka z samymi plikami da się teraz skopiować (wcześniej 400); `CalendarEventNotes` pokazuje przycisk
   kopiowania także dla takiej notatki (`hasCopyContent`). Brakujący plik źródłowy na dysku jest pomijany.
   Uwaga: gdy transakcja padnie PO skopiowaniu plików (rzadkie), kopie zostają sierotami w `objects/<id>/notes`.

## Endpointy (prefiks `/api/objects`)

| Metoda | Ścieżka | Co |
|---|---|---|
| GET | `/:id/notes` | notatki z polem `attachments[]` (`id, fileName, mime, size, kind, width, height, url, downloadUrl, meta`) |
| POST | `/:id/notes` | JSON `{text}` jak dotąd ALBO multipart `text`, `files[]`, `photoMeta` (JSON wyrównany z files) |
| POST | `/notes/:noteId/attachments` | multipart `files[]`, `photoMeta` — dokłada (autor/admin, łącznie ≤ 15); zwraca listę |
| GET | `/notes/attachments/:attId` | plik inline; `?download=1` = attachment; 404 dla notatki skasowanej |
| DELETE | `/notes/attachments/:attId` | autor/admin; plik kasowany po commicie |

Limit ciała 80 MB dla obu POST-ów multipart: `bodyLimitFor` w `src/routes/index.ts`.
Front: `objectsApi.addNoteWithFiles / addNoteAttachments / deleteNoteAttachment`, typ `ObjectNoteAttachment`
(`frontend/src/lib/api.ts`); UI `components/ObjectNotes.tsx` — kompozytor (uploader + Ctrl+V + drop), lista
(`AttachmentList`, krzyżyk z potwierdzeniem `AlertDialog`), edycja (usuwanie + dokładanie plików). Przycisk „i”
z metadanymi (PhotoMetaInfo) NIE jest pokazany w `AttachmentList` — metadane są w API (`meta`), do dołożenia.

## Migracja

`src/db/migrations/0129_object_note_attachments.sql`, journal `when` = **1789300036000** (+1000 po 0128).
Bez snapshotu (jak inne ręczne). Na bazie dev już zastosowana (tsx watch).

## Testy

- `npx tsx scripts/test-on-copy.ts scripts/test-object-note-attachments.ts` — 43 asercje (multipart, WebP/meta,
  limity, typy, uprawnienia view/edit/autor/admin, usuwanie, kopia z kalendarza z plikami, notatka szansy,
  izolacja technik ↔ handlowy, kafelek nadal 400).
- Regresja zielona: test-object-notes, test-note-attachments, test-note-actions, test-note-mentions,
  test-photo-meta, test-sales-calendar(-perms), test-leads. `test-notes.ts` ma 1 FAIL („search_events brief:
  notesCount”) — **istniejący wcześniej** (sprawdzone na czystym HEAD w worktree), niezwiązany.
- Przeglądarka (DEV, 2026-12-07): notatka obiektu — Ctrl+V obrazka → 1 plik w kolejce, Ctrl+V tekstu → tekst
  w polu (plików bez zmian), wybór PDF → 2 pliki, zapis 201, miniatura się ładuje; karta szansy — Ctrl+V +
  wybór pliku w kompozytorze (typ Notatka i Telefon), `POST /calendar/events` 201 + `POST …/notes` 201,
  Historia pokazuje miniatury i pliki. Dane testowe usunięte.

## Pułapki

- `takePastedImages` (lib/pasteFiles.ts) bierze tylko obrazki — tu użyto `clipboardFiles` (zrzuty + pliki
  z Eksploratora, z ochroną przed „tekst z Worda + obrazek”).
- Drop: `AttachmentUploader` robi `preventDefault` w swoim `onDrop`; zewnętrzny handler kompozytora sprawdza
  `defaultPrevented`, żeby nie dodać pliku dwa razy.
- Kompozytor szansy zwija się na blur — przy otwartym oknie wyboru plików (`!document.hasFocus()`) nie zwijamy,
  inaczej odmontowałby się ukryty `<input type=file>`.
- Domyślnie zaznaczone „potem zaplanuj następny krok” otwiera po zapisie dialog nowego wydarzenia (testy E2E
  muszą go odznaczyć).

## Notatka szansy w oknie wydarzenia (2026-12-07, uzupełnienie)

- Zrealizowana rekomendacja z p. 4: `CalendarEventDialog` pokazuje zwykłą sekcję „Notatki (N)” (`CalendarEventNotes`)
  także dla notatki szansy — pod `LeadNoteBody` (podgląd) i pod zablokowanym typem (edycja). Wybrano istniejącą
  sekcję zamiast nowego paska plików: te same miniatury, lightbox z „i”, kompozytor (spinacz, drop, Ctrl+V,
  opis do plików), edycja/usuwanie wpisów i uprawnienia (`canEdit` = `onEdit` jak dla innych wydarzeń; backend
  decyduje o izolacji działów).
- Frontowe lustro backendu: `isLeadNoteEvent()` i `hasOwnJournal()` w `CalendarEventDialog.tsx`
  (typ `notatka` + `noteId == null` + dział `handlowy` + `leadId`). `dropEnabled` (drop/paste na całe okno)
  używa `hasOwnJournal`, więc Ctrl+V/drop poza kompozytorem też trafia do notatek szansy.
- **Kafelek notatki (z `noteId`) bez zmian**: brak sekcji, drop/paste wyłączone (backend nadal 400).
- `EventNoteAttachments` w Historii karty szansy zostaje (podgląd bez otwierania okna).
- Test w przeglądarce (DEV): notatka szansy ze zdjęciem w kalendarzu handlowym → miniatura + lightbox; Ctrl+V
  obrazka w kompozytorze → 1 plik, Ctrl+V tekstu → tekst w polu; zapis `POST …/notes` 201 (raz), 2 miniatury;
  syntetyczny paste obrazka poza kompozytorem → +1 plik, tekstu → bez `preventDefault`; tryb edycji pokazuje
  sekcję; kafelek 5976 (techniczny) — brak sekcji, paste nieprzechwycony. Dane testowe usunięte (soft delete
  szansy i wydarzenia, sesja `diagtb-*`).

## Pliki na karcie szansy: oferty z V-Tools i „Ustalenia” (2026-12-07, migracja 0130)

Wcześniej oferta z V-Tools (`lead_external_offers`) nie miała plików wcale, a „Ustalenia” to pole tekstowe
`leads.notes` (edytowane w `NotesBlock`, `components/sales/LeadSideSections.tsx`). Najprostsze spójne rozwiązanie:
**jedna tabela `lead_attachments`** przypięta do szansy, z kolumną `external_offer_id` (NOT NULL = plik oferty
V-Tools, NULL = plik „Ustaleń”). `leads.notes` zostaje tekstem. Ten sam moduł `calendar-attachments.ts`
(`storeUploads`, `attachmentRows`, WebP bez EXIF, `photoMeta`), scope na dysku `leads/<leadId>` (jeden katalog na
szansę). Limit 15 × 5 MB liczony **per miejsce** (każda oferta osobno, „Ustalenia” osobno).

**Backend** — `src/routes/lead-attachments.ts` (montowany pod `/leads` przed głównym routerem szans),
`src/lib/lead-attachments.ts`:

| Metoda | Ścieżka | Co |
|---|---|---|
| GET | `/leads/:id/attachments` | `{ notes: [...], offers: { [offerId]: [...] } }` |
| POST | `/leads/:id/attachments` | multipart `files[]`, `photoMeta`, opcjonalnie `offerId` (brak = „Ustalenia”); 201 + lista plików tego miejsca |
| GET | `/leads/:id/attachments/:attId` | plik inline; `?download=1` = attachment |
| DELETE | `/leads/:id/attachments/:attId` | usuwa wiersz, plik z dysku po commicie; zwraca pozostałe pliki miejsca |

- Serializacja: `GET /leads/:id` → `notesAttachments[]`; `externalOffers[].attachments[]` (także w odpowiedziach
  CRUD `/external-offers`). Kształt jak `ObjectNoteAttachment` + `leadId`, `externalOfferId`, `createdBy`, `createdAt`.
- **Uprawnienia** jak trasy ofert V-Tools: bramka `API_TAB_MAP` `/leads` (odczyt `handlowy/leady|pulpit`, zapis
  `handlowy/leady: edit`) + `liveLead` + `assertLeadVisible` (izolacja „moje/wszystkie”, cudza szansa = 404).
  Plik zawsze szukany w obrębie szansy z URL-a (`lead_id` = `:id`) — id pliku innej szansy = 404. Usuwać może każdy
  z prawem edycji szansy (jak pole „Ustalenia”), bez reguły „tylko autor”.
- Szansa wygrana/przegrana: pliki **oferty** tylko do odczytu (`assertLeadOpen` wyeksportowany z
  `lead-external-offers.ts` → 409 `LEAD_CLOSED`), pliki **„Ustaleń”** można dalej dodawać (jak tekst `notes`).
- Usunięcie oferty V-Tools: kaskada FK kasuje wiersze, trasa DELETE oferty zbiera `stored_path` przed transakcją
  i kasuje pliki po commicie. Szanse mają tylko soft delete — pliki zostają (jak w kalendarzu).
- Dziennik szansy: `linked`/`unlinked`, `field = "attachment"`, „Dodano plik do ustaleń: …” / „… do oferty V-Tools nr …”.
- Limit ciała 80 MB: `bodyLimitFor` (`/leads/\d+/attachments` POST) w `src/routes/index.ts`.
- Migracja `0130_lead_attachments.sql`, journal `when` = **1789300037000**; na bazie dev zastosowana (tsx watch).

**Front**:
- `components/sales/LeadAttachments.tsx` → `LeadAttachmentsSection`: lista (`AttachmentList`, usuwanie
  z potwierdzeniem `AlertDialog`) + `AttachmentUploader`; pliki wgrywają się **od razu** (kolejka uploadera to
  pliki „w locie”, bez przycisku „Wyślij”). Paste (`clipboardFiles`) i drop na całym kontenerze. Helpery bez
  komponentów: `components/sales/leadFiles.ts` (`pasteFilesTo`, `dropFilesTo`, `isFileDrag`, `photoMetaOf`).
- „Ustalenia” (`NotesBlock`): cała zawartość bloku owinięta w `LeadAttachmentsSection` — Ctrl+V zrzutu/PDF-u
  działa także z fokusem w polu tekstu (tekst wkleja się normalnie); podsumowanie zwiniętego bloku pokazuje liczbę plików.
- Oferta V-Tools: okno `LeadExternalOfferDialog` ma sekcję „PDF oferty i zrzuty” (zapisane z usuwaniem od razu
  + kolejka `usePendingAttachments`), Ctrl+V i drop na całym oknie; kolejka wysyłana PO zapisie oferty (nowa
  oferta: id z `create().data.item.id`). Gdy oferta się zapisze, a pliki nie — okno zostaje otwarte z kolejką,
  kolejny „Zapisz” poprawia TĘ ofertę (`savedId`) i dosyła pliki. Karta oferty (`ExternalOfferRow`) pokazuje
  pliki (usuwanie, upuszczenie na listę) i ma w menu „⋯” pozycję „Pliki oferty (PDF, zrzuty)” → to samo okno.
  W oknie usuwanie zapisanego pliku pyta o potwierdzenie (ten sam `AlertDialog` co na karcie), plik z kolejki — bez pytania.
- `lib/api.ts`: `LeadAttachment`, `leadAttachmentsApi.upload(leadId, files, {offerId, photoMeta}) / remove`.

**Testy**: `npx tsx scripts/test-on-copy.ts scripts/test-lead-attachments.ts` — 44 asercje (WebP/meta, PDF,
inline/download, limit per miejsce, zły typ, oferta innej szansy, viewer 403, bez handlowy/* 403, cudza szansa 404
na każdej trasie, plik przez ścieżkę innej szansy 404, wygrana 409 dla oferty / 201 dla ustaleń, usunięcie pliku
i oferty sprząta dysk, dziennik). Regresja zielona: test-leads, test-lead-external-offer, test-sales-calendar(-perms),
test-lead-order, test-object-note-attachments.
Przeglądarka (DEV): „Ustalenia” — syntetyczny paste PDF bez fokusu → 201, prawdziwy Ctrl+V PNG w polu tekstu →
201 (tekst pola bez zmian), Ctrl+V tekstu → tekst w polu, bez uploadu; okno oferty — Ctrl+V PNG z fokusem
w numerze + paste PDF → 2 pliki w kolejce (numer bez zmian), paste tekstu nie przechwycony, „Zapisz zmiany” →
PUT 200 + POST 201, karta oferty pokazuje miniaturę i PDF. Zrzuty `/tmp/claude-1000/s/287914615891/scratchpad/szansa-*.png`.
Dane testowe (szansa 51, oferta 1, pliki, sesja) usunięte.
