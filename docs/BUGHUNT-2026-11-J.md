# Bughunt 2026-11-J — projekty CCTV: designer, plany graficzne, podgląd, prośby, oferta z projektu (v1.25.0 / ac87447)

Rewir: `frontend/public/monitoring/designer.html` (zapis, plany graficzne, kalibracja, „Tylko podgląd”), `src/lib/monitoring-state.ts`,
`src/routes/monitoring.ts`, `src/routes/lead-projects.ts` + `src/lib/lead-projects.ts`, `from-monitoring` w `src/routes/offers.ts`,
`bodyLimitFor`. Same zarzuty, bez napraw. Pominięte: zamierzone (`PIPELINE-LEADOW-DECYZJE.md`), znane i odłożone (D3-1, D3-7, CSP
designera — `PIPELINE-FAZA-3-*`), zarzuty G i I. Nowych wektorów XSS/IDOR nie znalazłem.

Dowody (scratchpad `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/bhj/`):
- `b1.mts` — backend przez `app.request()` na KOPII bazy (`MF_OFFLINE=1 … TMPDIR=/tmp/claude-1000/bhj npx tsx scripts/test-on-copy.ts …/bhj/b1.mts`,
  sekcje `BHJ_SECTION=fid,ov,off,req,del,upd,inv`). Żywego serwera ani `data/alfa.db` nie dotykałem.
- `dzj.cjs` + `run.sh` — headless Chromium 1208, designer z WŁASNEGO `python3 -m http.server` na `frontend/public`
  (127.0.0.1:47583, zatrzymany po PID), API = atrapa w `page.route` (wspólny „serwer” w pamięci, także dla dwóch kart naraz).
  Tryby: `retry unload openput conflict offlineopen localundo quota quota2 width ovfail plandel formats calib ro rich`.
- `img/` — pliki testowe (PNG z przezroczystością, szum 2600², CMYK JPG, JPG z EXIF Orientation=6, animowany GIF, BMP, TIFF,
  PNG 2×2, PNG 12000×1500, „fake.jpg”). Zrzuty: `shots/*.png`.

## J1 — WYSOKA: nieudany autozapis designera nie jest ponawiany; zmiany sprzed zamknięcia karty nie wychodzą
**Zarzut.** `serverSave()` (`designer.html:4450–4457`) ustawia `lastSrv = body` PRZED wysłaniem i nie patrzy na wynik — po 500/401/braku
sieci kolejne `save()` (także co 4 s) widzą `body === lastSrv` i nic nie wysyłają, dopóki użytkownik czegoś znów nie zmieni. Po
odświeżeniu `init` czyta projekt z serwera (nie z kopii w `localStorage`), więc zmiana przepada. Jedynym sygnałem jest ikonka
„Błąd zapisu” (bez komunikatu, bez propozycji ponownego logowania przy 401). Do tego `beforeunload → save()` tylko planuje PUT za 600 ms
(`setTimeout`), więc zmiana zrobiona tuż przed zamknięciem karty (lub odświeżeniem) nie jest wysyłana wcale. To samo „← Szansa”: przy
nieudanym PUT nawiguje dalej. QA (S1 w `PIPELINE-QA-RAPORT.md`) prosiło o to sprawdzenie — potwierdzone.
**Dowód.** `run.sh retry`: PUT `[500]` → przez 10 s zero ponowień, serwer `info = "OPIS"`, karta `"ZMIANA PO AWARII"`; po odświeżeniu
`"OPIS"` (zmiana leży tylko w `localStorage`, którego tryb serwerowy nie czyta). To samo dla `[401]`. Modale/toasty: brak
(`shots/retry-500.png`). `run.sh unload`: zmiana opisu, zamknięcie karty po 150 ms z `beforeunload` → **0 PUT**, serwer bez zmiany.
**Kierunek.** `lastSrv` ustawiać dopiero po `r.ok`, ponawiać z backoffem, przy 401 pokazać baner „sesja wygasła — zaloguj i wróć”, w
`beforeunload` wysłać od razu (`fetch(…,{keepalive:true})`) i ostrzec, gdy zapis nie przeszedł.

## J2 — WYSOKA: dwie osoby w jednym projekcie — ostatni zapis po cichu kasuje pracę drugiej
**Zarzut.** `PUT /monitoring/:id/data` nadpisuje cały stan bez żadnego znacznika wersji (`monitoring.ts:651`), a designer wysyła swój
pełny, stary stan przy pierwszej własnej zmianie. Od Fazy 3 to zwykły scenariusz: handlowiec i technik edytują ten sam projekt szansy
(W3-1h — współpraca zamierzona), do tego dwie karty jednej osoby. Nikt nie dostaje ostrzeżenia.
**Dowód.** `run.sh conflict` (dwie karty na wspólnym „serwerze”): B dodaje kamerę → serwer 2 kamery; A (otwarty wcześniej) zmienia
tylko opis → serwer **1 kamera**, `info = "A zmienia opis"`, PUT-y `A:200, B:200, A:200`, u A brak komunikatu.
**Kierunek.** `updatedAt`/rewizja w GET i w PUT (409 przy rozjeździe) + w designerze „projekt zmienił ktoś inny — wczytaj/scal”.

## J3 — ŚREDNIA: samo otwarcie projektu zapisuje go i zmienia „najświeższy wariant” (win-prefill, kolejność na karcie szansy)
**Zarzut.** Po wczytaniu `lastSrv` jest pusty, więc pierwszy cykl `setInterval(save,4000)` wysyła `PUT /data` z niezmienionym
stanem. Serwer zawsze ustawia `updated_at` (`monitoring.ts:651`). `leadProjectCameraCount` (`lead-projects.ts:179`) bierze kamery
z NAJŚWIEŻSZEGO projektu szansy, a lista projektów na karcie sortuje po `updated_at`. Handlowiec, który tylko zajrzy do starego
wariantu, zmienia liczbę kamer proponowaną w arkuszu wygranej i kolejność wariantów.
**Dowód.** `run.sh openput`: samo otwarcie, 8,5 s bez dotykania → **1× PUT /data**. `b1.mts upd`: wariant 1 (5 kamer), wariant 2
(8 kamer, nowszy) → `win-prefill.cameraCount 8 (project)`; „otwarcie” wariantu 1 (PUT tego samego, już znormalizowanego stanu) →
**`5 (project)`**, lista `["Wariant 2 (ostateczny)","Wariant 1"] → ["Wariant 1","Wariant 2 (ostateczny)"]`.
**Kierunek.** Po wczytaniu ustawić `lastSrv = JSON.stringify(serialize())`; na serwerze nie ruszać `updated_at`, gdy `data` się nie zmienia.

## J4 — ŚREDNIA: oferta z projektu — liczba kamer w sekcji ≠ pozycje (widełki pakietu po cichu ucinają ilość)
**Zarzut.** `expandPackage` przycina parametry do `min/max` pakietu (`offer-packages.ts:101–113`), ale sekcja zapisuje surową liczbę
z projektu (`lead-projects.ts:455` + `stored.cameras = cameras`; `offers.ts:3566` `{cameras}`). Projekt 20 kamer, pakiet „max 16” →
sekcja „cameras: 20”, a pozycje (także abonament miesięczny) policzone dla 16 — bez ostrzeżenia. `win-prefill` czyta 20. W drugą
stronę: projekt bez kamer + pakiet z `min: 1` → pozycje dla 1 kamery (w tym abonament), a odpowiedź mówi „Projekt nie ma jeszcze kamer —
oferta powstała bez sekcji CCTV” (`lead-projects.ts:491`), choć sekcja jest.
**Dowód.** `b1.mts off` (pakiet testowy, katalog na kopii jest pusty): trasa szansy → `params {"cameras":20,"cable_m":300,"poles":3}`,
`Kamera qty 16`, `Monitoring kamery / mies. qty 16` (485,28 zł/mies. zamiast 606,60); `from-monitoring` → to samo 16 przy `{"cameras":20}`.
Projekt 0 kamer + pakiet → `warning "…bez sekcji CCTV"`, a w ofercie `Kamera qty 1` i `Monitoring … qty 1`.
**Kierunek.** Zapisywać w sekcji wartości PO `normalizeParams` i zwracać `warning`, gdy projekt wychodzi poza widełki pakietu; tekst
ostrzeżenia dla 0 kamer zależny od tego, czy sekcja powstała.

## J5 — ŚREDNIA: ten sam projekt daje różne oferty zależnie od drogi (karta szansy vs „Oferta z projektu” w Projektach)
**Zarzut.** `POST /offers/from-monitoring/:id` rozwija pakiet tylko z `{cameras}` (`offers.ts:3548`), a `offer-from-project` z pełnych
statystyk planu (kable z zapasem, słupy, NVR, szlabany, budki). Przy pakiecie z parametrami `cable_m`/`poles` biuro/technik dostaje
wartości domyślne pakietu zamiast z planu. Do tego `from-monitoring` z pakietem i projektem bez kamer po cichu pomija pakiet (pusta oferta,
`offers.ts:3532`), nie sprawdza kategorii ani `active` pakietu (D3-4 poprawione tylko w trasie szansy) i podpina ofertę pod szansę
przegraną (D3-3 tylko w trasie szansy).
**Dowód.** `b1.mts off`: ten sam projekt (300 m kabla, 3 słupy) → trasa szansy `Kabel UTP 300`, `Słup 3`; `from-monitoring` →
`Kabel UTP 50` (domyślne), brak słupów. Projekt 0 kamer + pakiet → `from-monitoring` 201 bez sekcji. Pakiet `sswin`, `active=false` →
201 z sekcją. Projekt szansy przegranej → 201, `offer.leadId` = ta szansa (trasa szansy dla tego samego: 409).
**Kierunek.** Jedna funkcja „oferta z projektu” (parametry `projectPackageParams`, bramki D3-3/D3-4, aktywność pakietu) wołana z obu tras.

## J6 — ŚREDNIA: błędy zapisu planów są niewidoczne — plan „jest”, ikonka zielona, po odświeżeniu znika
**Zarzut.** `createOverlayRecord` (`designer.html:4185–4194`) i `deleteOverlay` (`:4416–4423`) przy błędzie robią tylko
`markStatus(false)`, a najbliższy udany autozapis stanu nadpisuje ikonkę na zieloną. Komunikat serwera (np. `PROJECT_TOO_LARGE`
„usuń stare wersje…”, `PROJECT_NOT_OWN`) nie jest pokazywany. Plan bez `dbId` zostaje w karcie, a jego późniejsze zmiany (kalibracja,
obrót) idą donikąd (`persistOverlay` wychodzi przy `!ov.dbId`). Usunięcie planu technika przez handlowca (403) znika plan z mapy, po
odświeżeniu wraca.
**Dowód.** `run.sh ovfail`: POST planu → 400 `PROJECT_TOO_LARGE` oraz 413: w karcie `{"n":1,"dbId":null,"status":"Auto-zapis w alfa-app"}`,
modale `[]`, po odświeżeniu **0 planów** (`shots/ovfail-400.png`). `run.sh plandel` (konto `handlowy/leady: edit`, DELETE → 403
`PROJECT_NOT_OWN`): plany `0`, status zielony, komunikatów brak, po odświeżeniu **1 plan**.
**Kierunek.** Przy `!r.ok` pokazać `uiAlert(j.error)`, zostawić plan oznaczony „niezapisany” z „Spróbuj ponownie”, przy DELETE
cofnąć usunięcie; status zapisu nie może zmienić się na zielony, gdy plan wisi bez `dbId`.

## J7 — ŚREDNIA: otwarcie projektu bez sieci → „Projekt lokalny” ze starą kopią, zielony status, edycje nigdy nie trafiają na serwer
**Zarzut.** `init()` przy wyjątku `fetch` projektu (`designer.html:5614` `catch(e){markStatus(false);}`) spada do gałęzi lokalnej:
wczytuje `localStorage` (kopię sprzed ostatniego otwarcia), `READY` zostaje `false`, więc `serverSave` nigdy nic nie wyśle, choć `SERVER`
jest `true` i `markStatus(true)` pokazuje „Auto-zapis w alfa-app”. Nie ma też sprawdzenia uprawnień (`READONLY=false` dla każdego).
Po powrocie sieci praca z tej sesji nie wychodzi; przy następnym otwarciu z serwera — znika.
**Dowód.** `run.sh offlineopen`: GET projektu `internetdisconnected` → `{"name":"Projekt lokalny","status":"Auto-zapis w alfa-app","READY":false}`;
dodana kamera i opis, 9 s przy działającym PUT → **0 zapisów** (`shots/offlineopen.png`).
**Kierunek.** Przy błędzie sieci pokazać ekran „brak połączenia — spróbuj ponownie” (jak `showAccessBlock`) albo ponowić GET; nigdy nie
przełączać projektu z `?id` w tryb lokalny po cichu.

## J8 — ŚREDNIA: kalibracja/zmiana rozmiaru planu nie przesuwa kamer — rozjeżdżają się z rysunkiem
**Zarzut.** `calibClick` (`designer.html:4113–4131`) i suwak „Rozmiar” skalują tylko granice planu wokół jego środka; kamery, punkty,
kable i obszary zostają w starych współrzędnych. Typowa praca: plan z obrazu bez skali (auto-kalibrację można pominąć Esc, „Użyj jako
mapy”), rozstawienie kamer na rysunku, potem „Kalibruj skalę” → wszystkie kamery stoją w innych miejscach budynku, zasięgi w metrach
nie pasują do rysunku. Bez ostrzeżenia i bez opcji „przeskaluj też elementy”.
**Dowód.** `run.sh calib`: kamera na planie w punkcie (0,75; 0,75) → kalibracja ×3 → **(0,583; 0,583)** (`shots/calib-po.png`).
**Kierunek.** Przy kalibracji/rozmiarze/obrocie planu z elementami na nim zapytać „przeskalować też kamery i obiekty na planie?” i
zastosować to samo przekształcenie (albo co najmniej ostrzec).

## J9 — ŚREDNIA: tryb lokalny — cofnij (Ctrl+Z) i „Przywróć wersję” gubią skalę i kłódkę planu
**Zarzut.** `histApply` (`designer.html:4561`) i `snapRestore` (`:4665`) bez `?id` odtwarzają plany z obiektu bez `locked` i `meta`
(`{name,data,sw,ne,rotation,opacity,visible}`), a `sanitizeOverlay` robi z tego `locked:false`, `meta:null`. Po jednym Ctrl+Z plan PDF/
skalibrowany traci `mppImage`, `scaleDenom`, „skalibrowany” i zostaje odblokowany; `save()` utrwala to w `localStorage`.
**Dowód.** `run.sh localundo`: przed `{"meta":{"mppImage":0.25,"scaleDenom":500,"calibrated":true,…},"locked":true}` → dodanie kamery →
`histUndo()` → **`{"meta":null,"locked":false}`**, w `localStorage` też; wiersz planu bez „≈1:476 · 0.250 m/px · skalibrowany”
(`shots/localundo.png`).
**Kierunek.** W obu miejscach dokładać `locked` i `meta` (najlepiej jedna funkcja `overlaysForState()` jak w `serialize()`).

## J10 — ŚREDNIA: tryb lokalny — drugi duży plan przepełnia `localStorage`, cała dalsza praca znika bez słowa
**Zarzut.** Od zmiany progów (7000 px / ≤ 4 M znaków zamiast 1800 px) jeden plan z obrazu zajmuje do ~3,7 M znaków. `save()`
(`designer.html:4460`) łyka wyjątek `QuotaExceededError` (`catch(e){}`), status zostaje „Zapis w przeglądarce”. Każda kolejna zmiana
też się nie zapisuje — po odświeżeniu wraca stan sprzed drugiego planu. (Wersje lokalne mają komunikat o braku miejsca — autozapis nie.)
**Dowód.** `run.sh quota` — jeden plan (3 721 311 znaków) się mieści. `run.sh quota2` — dwa plany + 2 kamery + opis: w karcie
`{"plans":2,"cams":2}`, `localStorage` nadal 3 722 180 znaków (stary zapis), komunikatów brak; po odświeżeniu **`{"plans":1,"cams":0,"info":"OBIEKT:…"}`**.
**Kierunek.** W `save()` łapać przepełnienie i pokazać alert („pobierz projekt jako JSON / usuń plan”), a w trybie lokalnym ciąć plany
do mniejszego progu albo trzymać je w IndexedDB.

## J11 — ŚREDNIA: prośba o projekt i zadanie technika rozjeżdżają się
**Zarzut.** (a) Zrealizowanie prośby (`POST /monitoring/lead-requests/:rid/project`) zmienia tylko `lead_project_requests`; zadanie
`przygotowanie` w kalendarzu technicznym zostaje „planned” (technik musi pamiętać, żeby je zamknąć). Prośba jest „done”, gdy technik
założy PUSTY projekt — handlowiec widzi „projekt gotowy” przy 0 kamer; powiadomienia zwrotnego brak (z kodu: żadnego `publish`/push w
trasie). (b) Zadanie anulowane albo usunięte w kalendarzu technicznym zostawia prośbę „pending” na zawsze — nowa prośba dostaje 409
`REQUEST_PENDING`, a handlowiec nie wie, że nikt jej nie zrobi. (c) Zmiana tytułu/adresu szansy po prośbie nie dociera do zadania.
**Dowód.** `b1.mts req`: prośba → zadanie `planned`; technik zakłada projekt → prośba `done`, `projectCams: 0`, zadanie dalej `planned`.
Zadanie → `cancelled` → karta szansy `request: "pending"`, nowa prośba **409 REQUEST_PENDING**. `PUT /leads` (adres „ul. Inna 99, Gliwice”,
nowy tytuł) → zadanie: `"Projekt CCTV: __BHJ__ REQ3"`, `"ul. Testowa 1, Katowice"`.
**Kierunek.** Przy `done` zamykać zadanie (`done`) i dać handlowcowi sygnał (aktywność/powiadomienie); anulowanie/usunięcie zadania
ma anulować prośbę; przy zmianie szansy aktualizować tytuł/lokalizację zadania prośby `pending`.

## J12 — NISKA: szerokość planu i odległość kalibracji z separatorem tysięcy są po cichu źle czytane
**Zarzut.** `readW` (`designer.html:3705`) i kalibracja (`:4122`) robią `parseFloat(t.replace(',','.'))`. „1 200” → 1 m, „1.200” → 1,2 m,
„1 250” w kalibracji → 1 m. Plan dostaje skalę 1000× za małą; jedynym śladem jest toast „szerokość 1 m”.
**Dowód.** `run.sh width`: `„1 200” → widthM 0.999`, `„1.200” → 1.199`, `„120 m” → 119.866`, kalibracja `„1 250” → 1`.
**Kierunek.** Usuwać spacje (także twarde) przed parsowaniem, odrzucać tekst z nadmiarowymi znakami zamiast `parseFloat`.

## J13 — NISKA: „Tylko podgląd” — „Kalibruj skalę” i kłódka planu dalej klikalne, udają działanie
**Zarzut.** W `ro-mode` przyciski wiersza planu (kłódka, „Kalibruj skalę”, oko) nie są ukryte ani wyłączone. „Kalibruj skalę” pokazuje
toast „kliknij 2 punkty…”, ale `setMode` w podglądzie wymusza `null`, więc kliknięcia nic nie robią; kłódka zmienia ikonę i
`ov.locked` lokalnie (bez zapisu). Mylące dla handlowca z odczytem (nic nie traci, ale „coś nie działa”).
**Dowód.** `run.sh ro` (konto `handlowy/leady: view`): przyciski `Zablokuj plan → aktywny`, `Kliknij 2 punkty… → aktywny`; po
kliknięciu „Kalibruj” `mode = null` + toast; po kłódce `locked = true`, 0 zapisów (`shots/ro-plans.png`).
**Kierunek.** Dopisać `.plan-row .icon-btn` (poza okiem) i przycisk kalibracji do reguł `body.ro-mode` albo `disabled` w `renderPlans`.

## J14 — NISKA: opis „Obiekt” dłuższy niż 50 000 znaków jest po cichu obcinany przez serwer
**Zarzut.** Designer przyjmuje `info` do 100 000 znaków (`sanitizeState`, `designer.html:1804`), serwer tnie do 50 000
(`TEXT_LIMITS.info`, `monitoring-state.ts:169`) i odpowiada 200. Po odświeżeniu koniec opisu znika.
**Dowód.** `b1.mts fid` (graniczne): `info` 60 000 znaków → po `sanitizeProjectState` 50 000 (`.info: "xxx…" → "xxx…"`).
**Kierunek.** Jeden limit w obu miejscach i 400 z komunikatem zamiast cichego cięcia (albo `maxlength` w polu).

## Sprawdzone — bez zarzutu
- **Wierność sanitizera (serwer):** bogaty stan (5 typów kamer + słup z 2 kamerami, `mpx/focal: null`, `perimeterZone`, grupy, 3 typy
  punktów, kabel `len 0`, `pricePerM "0"`, `slack "0"`, `false`/0 w przełącznikach, polskie znaki, „„cytat””, `"`, `'`, `<`, `&`, `\`, emoji,
  perymetr `-15 %/fewer`) → `sanitizeProjectState` i `PUT/GET /data`: **0 różnic**. Wszystkie 16 projektów z kopii przez pełny cykl
  `PUT /data` (admin, kopia): **16/16 bez zmian**. Graniczne: `num -3`, `range 5000`, `az -720`, `height 1000`, `fov 360`, pusta nazwa,
  `points.num 0`, `pricePerM "12.5"`, `slack "150"`, `zoom 22` — bez zmian (poza J14 i etykietą kabla > 300, jak w designerze).
- **Wierność designera:** ten sam stan wczytany w Chromium → `serialize()`: 0 różnic (po pominięciu kolejności kamer —
  `sortCamerasByGroup` celowo grupuje), 0 błędów konsoli (`run.sh rich`).
- **Formaty planu (Chromium, ścieżka `#planInput`):** PNG, PNG z przezroczystością (białe tło), CMYK JPG, JPG z EXIF 6 (1200×1600, obrócony),
  animowany GIF (1. klatka), BMP → dialog „Plan z obrazu”, zapis WebP; PNG 12000×1500 → 7000×875 z informacją w dialogu; PNG 2×2 przechodzi;
  TIFF → czytelny komunikat „zapisz jako JPG/PNG”; „fake.jpg” → „nie wygląda na obraz…”. Serwer: WebP/JPEG 201, GIF i PNG z bajtami JPEG 400,
  > 8 M znaków 400, `bodyLimitFor` POST overlays/data 30 MB, PUT overlays 2 MB (wystarcza — PUT nie niesie obrazu).
- **Autozapis nie wysyła planów:** w trybie serwerowym `serialize()` pomija `overlays`; plan idzie raz `POST /overlays`, potem tylko `PUT` pól.
- **Usunięcie projektu z ofertą i prośbą (technik):** oferta zostaje (`monitoring_project_id = NULL`), prośba `done` z `projectId: null`,
  karta szansy bez błędu; handlowiec na projekcie technika → 403 `PROJECT_NOT_OWN` (zgodnie z R4/R5).
- **„Tylko podgląd”:** eksport JSON, druk i PDF są dostępne (menu „Plik”), zapisów 0 — zgodnie z R6.

## Nie sprawdzone
- Import DWG end-to-end (konwersja na serwerze) i PDF w przeglądarce (pdf.js z unpkg) — w tej rundzie tylko obraz; PDF/DWG pokrył R5.
- Wydruk/PDF oferty (moduł Oferty) z pozycją miesięczną, zamrożona wersja i kopia oferty — poza wąskim rewirem from-monitoring; sumy
  oferty z projektu sprawdzone tylko na poziomie `totals` (`oneTimePrice 11450`, `monthlyPrice 485,28`).
- Prawdziwy limit 30 MB ciała na żywym serwerze (harness nie montuje `index.ts`); obrazy po kompresji i tak mają ≤ 8 M znaków.
