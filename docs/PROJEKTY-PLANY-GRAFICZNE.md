# Plany z plików graficznych w projektach monitoringu (designer)

Życzenie właściciela (2026-11-26): „dodaj obsługę planów w formie jpg png itd … możliwość wstawienia jako samodzielne”.

## Stan przed zmianą (rozpoznanie)

- Designer: `frontend/public/monitoring/designer.html`. Jedno wejście „Dodaj plan” (`#btnAddPlan` → `#planInput`
  `accept="image/*,application/pdf,.dwg"`) + drag&drop na mapę → `loadPlanFile()` → `loadDwgPlan` / `loadImagePlan` / `loadPdfPlan`.
- Obrazy BYŁY już częściowo obsługiwane (`loadImagePlan`), ale tylko jako nakładka na satelitę:
  - zmniejszane do 1800 px dłuższego boku (PDF dostaje do 7000 px / 16 Mpx) — plan z JPG tracił czytelność,
  - brak dialogu skali i opcji „Użyj jako mapy (tryb samodzielny)” (PDF i DWG ją mają),
  - routing po `file.type`/rozszerzeniu, bez sprawdzenia sygnatury pliku,
  - przezroczyste tło PNG zostawało przezroczyste (czarne linie niewidoczne na ciemnym tle trybu samodzielnego).
- Backend: plan to wiersz `monitoring_overlays` (data-URL `image/jpeg|png|webp`, max 8 M znaków, bounds, rotacja,
  przezroczystość, `meta` JSON ≤ 2000 zn.). Front zawsze wysyła WebP.
- **Błąd znaleziony przy okazji:** globalny limit ciała żądania (`bodyLimitFor` w `src/routes/index.ts`) nie obejmował
  `POST /monitoring/:id/overlays` ani `/photos` → dostawały domyślne 2 MB, choć trasa przyjmuje do 8 M znaków,
  a front celuje w ≤ 4 M. Każdy plan (także z PDF/DWG) po kompresji > ~2 MB dostawał 413, zostawał tylko w pamięci
  karty i znikał po odświeżeniu.

## Kontrakt rozwiązania

Bez nowych zależności, bez migracji, bez nowych tras. Rozszerzamy istniejący mechanizm podkładów.

### Formaty
- Rozpoznanie typu po **sygnaturze** (pierwsze bajty), rozszerzenie/MIME tylko jako podpowiedź:
  JPEG `FF D8 FF`, PNG `89 50 4E 47`, GIF `GIF8`, WEBP `RIFF....WEBP`, BMP `BM`, TIFF `II*\0`/`MM\0*`,
  HEIC/HEIF/AVIF (`....ftyp` + marka), PDF `%PDF`, DWG `AC10`.
- JPG, PNG, WEBP, GIF (pierwsza klatka), BMP, AVIF — dekoduje każda współczesna przeglądarka.
- TIFF, HEIC/HEIF — próbujemy dekodować (Safari umie); gdy przeglądarka nie umie → czytelny komunikat
  „zapisz plan jako JPG lub PNG”. Konwersja po stronie serwera wymagałaby nowej zależności (np. sharp/libheif) — nie robimy.
- Plik, którego sygnatura nie pasuje do żadnego formatu → odrzucenie z komunikatem (nawet jeśli ma rozszerzenie .jpg).

### Przetwarzanie obrazu (przeglądarka)
- Limit pliku wejściowego: 60 MB.
- Orientacja EXIF: dekodowanie przez `<img>` — przeglądarki stosują `image-orientation: from-image` także przy
  `drawImage`, więc zdjęcie planu z telefonu ląduje prosto; `naturalWidth/Height` są już po obrocie.
- Zmniejszanie: dłuższy bok ≤ 7000 px i ≤ 16 Mpx (te same progi co render PDF). Mniejsze obrazy bez zmian.
- Białe tło pod przezroczystością (jak PDF/DWG), potem istniejąca drabinka WebP (`compressCanvasAsync`, cel ≤ 4 M znaków).
- `meta.extra = {source:'image', format, origW, origH}` (mieści się w limicie 2000 zn.).

### UX
- Jedno wejście „Dodaj plan” + drag&drop przyjmują PDF / DWG / obraz (accept rozszerzony o `.heic,.heif,.tif,.tiff`).
- Po kompresji obrazu dialog „Plan z obrazu”:
  - pole opcjonalne „Szerokość planu w terenie [m]” — gdy podana, plan od razu w skali rzeczywistej,
  - główny przycisk **„Użyj jako mapy (tryb samodzielny)”** — wyłącza podkład satelitarny, plan JEST mapą,
  - „Nałóż na mapę satelitarną” — zostaje podkład,
  - „Anuluj” / Esc — bez śladów.
- Bez podanej szerokości kalibracja 2-punktowa startuje **automatycznie** po umieszczeniu (istniejące `startCalibration`;
  Esc pomija). W trybie samodzielnym widok dopasowuje się do planu.
- Dalej działa wszystko, co już było: przesuwanie, obrót, przezroczystość, kłódka, zapis w projekcie, snapshoty.

### Backend
- `src/routes/index.ts` `bodyLimitFor`: `POST /monitoring/:id/(overlays|photos)` dostaje klasę `BODY_LIMIT_DESIGNER`
  (funkcja eksportowana na potrzeby testu).
- `src/routes/monitoring.ts` `POST /:id/overlays`: oprócz regexa data-URL — sprawdzenie, że zdekodowane bajty mają
  sygnaturę zgodną z zadeklarowanym typem (`jpeg|png|webp`); niezgodne → 400 „Nieprawidłowy plan”.

## Raport (2026-11-26)

### Zrobione
- **Designer** (`frontend/public/monitoring/designer.html`):
  - `sniffPlanFile()` — typ pliku po sygnaturze; `loadPlanFile()` kieruje do PDF/DWG/obrazu wg zawartości
    (rozszerzenie tylko jako zapas dla nietypowych DWG/PDF). Plik z rozszerzeniem obrazu, który nim nie jest → komunikat.
  - `loadImagePlan()` przepisane: limit 60 MB, dekodowanie przez `<img>` (EXIF), progi 7000 px / 16 Mpx zamiast 1800 px,
    białe tło, istniejąca drabinka WebP, `meta.extra={source:'image',format,origW,origH}`.
  - Nowy dialog `uiImagePlanDialog()` („Plan z obrazu”): opcjonalna szerokość w terenie [m], główny przycisk
    „Użyj jako mapy (tryb samodzielny)”, „Nałóż na mapę satelitarną” (z trybu samodzielnego wraca na pierwszy podkład), Anuluj/Esc.
    Bez szerokości — automatyczny start kalibracji 2-punktowej; w trybie samodzielnym widok dopasowany do planu.
  - `addOverlayFromImage()` zwraca utworzony plan; `accept` pliku, podpowiedź przycisku „Dodaj plan”, teksty pustej listy
    i strefy upuszczania wymieniają nowe formaty; `isPlanFile` przepuszcza też HEIC/TIFF bez MIME (po rozszerzeniu).
- **Backend:**
  - `src/routes/index.ts`: `bodyLimitFor` (teraz eksportowana) — `POST /monitoring/:id/overlays|photos` w klasie
    `BODY_LIMIT_DESIGNER` (30 MB). Naprawia 413 dla planów > 2 MB (dotyczyło też PDF/DWG i zdjęć projektu).
  - `src/routes/monitoring.ts`: `overlayImageSignatureOk()` — POST planu sprawdza sygnaturę bajtów vs zadeklarowany typ.

### Formaty
- Pełna obsługa: JPG/JPEG/JFIF, PNG, WEBP, GIF (1. klatka), BMP, AVIF.
- Zależnie od przeglądarki: TIFF, HEIC/HEIF (Safari tak, Chrome/Firefox nie → komunikat „zapisz jako JPG lub PNG”).
  Konwersja na serwerze wymagałaby nowej zależności (sharp/libheif) — nie dodano.
- Nie obsługiwane jako plan: SVG (brak gwarantowanych wymiarów, ryzyko skryptów) — nie dodano.

### Limity
- Plik wejściowy ≤ 60 MB; zapisany obraz ≤ 7000 px dłuższego boku i ≤ 16 Mpx; data-URL po kompresji cel ≤ 4 M znaków,
  twardo 7,4 M (backend odrzuca > 8 M); ciało POST overlays ≤ 30 MB.

### Testy
- `scripts/test-monitoring-plan-images.ts` na kopii bazy (`TMPDIR=/tmp/a1 npx tsx scripts/test-on-copy.ts …`, Node 22): 17/17 OK
  (sygnatury WebP/PNG/JPEG, odrzucenie niezgodnych, meta `source:image`, plan ~3 MB, `bodyLimitFor`).
- `tsc --noEmit` backend i `tsc -b` frontend — czysto; składnia skryptów designera (`node --check`) — OK.
  ESLint nie obejmuje designer.html ani backendu (konfiguracja tylko dla `frontend/src/**/*.{ts,tsx}`) — nie dotyczy.
- Przeglądarka (headless Chrome, designer w trybie lokalnym bez `?id` przez Vite 4000 — bez bazy i bez restartu serwera),
  16/16 OK: PNG 3000×2000 z przezroczystością → dialog → tryb samodzielny → auto-kalibracja 2 kliknięcia + „100” → m/px zgodne;
  JPG z EXIF Orientation=6 → 1200×1600, szerokość 120 m → 0,1 m/px, powrót na satelitę; fałszywy .jpg odrzucony;
  Esc bez śladów; plany wracają po przeładowaniu. Zrzuty: scratchpad sesji `shots/`.

### Czego nie zrobiono / uwagi
- Ścieżka serwerowa (projekt z `?id`, zapis POST do bazy) nie była klikana w przeglądarce — działający backend na 4001
  mógł nie przeładować zmian (zob. pamięć „dev-backend-watcher-stale”); trasy pokryte testem skryptowym.
  Po wdrożeniu/restarcie warto raz wczytać duży plan (> 2 MB) w projekcie z serwera i odświeżyć stronę.
- Upuszczenie kilku plików naraz nadal wczytuje tylko pierwszy (blokada `planBusy`, zachowanie sprzed zmiany).
- Bez migracji, bez nowych zależności, bez nowych tras.

### Zmienione pliki
- `frontend/public/monitoring/designer.html`
- `src/routes/index.ts` (tylko `bodyLimitFor`)
- `src/routes/monitoring.ts` (tylko `POST /:id/overlays` + helper nad nim)
- `scripts/test-monitoring-plan-images.ts` (nowy)
- `docs/PROJEKTY-PLANY-GRAFICZNE.md` (nowy)
