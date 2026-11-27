# Bughunt 2026-11-K — żywy serwer: designer (R8/D/C), poprawki R9 na froncie, ścieżka handlowca na 390 px

Rewir: A) designer na prawdziwym backendzie, B) front poprawek R9, C) pełna ścieżka handlowca od zera na 390 px
(dotyk), D) konsola i `/tmp/alfa-backend.log`. HEAD `65b5c3b` (v1.25.1), dev 4000/4001. Bez napraw, same zarzuty.

Dowody (scratchpad `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/bhk/`):
- logowanie: `seed.ts` (konto admina BH-K wstawione do bazy + `createSession`, jak w ADV3 — nic nie blokowało), potem
  konta `POST /admin/users` + `/auth/login` (`mkacc.mjs`, `relogin.mjs`). Uwaga: jedna aktywna sesja na konto —
  zalogowanie tego samego konta w drugim skrypcie unieważnia token pierwszego.
- Playwright headless (`run.sh`, Node 22), CDN zablokowany → leaflet/pdf.js podane lokalnie przez `page.route`
  (błąd integrity `leaflet.css` w konsoli to artefakt atrapy, pomijam).
- skrypty: `a1…a6.mjs` (designer), `a4ro.mjs` (tylko podgląd), `b1…b5.mjs` (R9), `c1…c7.mjs` (390 px),
  `q.cjs` (tylko SELECT), wyniki `wyniki.txt`, zrzuty `shots/*.png`, sprzątanie `cleanup.mjs`.
- Dane testowe z prefiksem „BH-K”: własni kontrahenci 1070–1073, obiekty 1890–1896, szanse 43–48, projekty 59–61.
  Żadnych prawdziwych rekordów kartoteki ani cudzych projektów nie ruszano.

## K1 — WYSOKA: wygrana i karta szansy biorą kontakt klienta zamiast kontaktu tej szansy
**Zarzut.** Kontrahent 1070 miał kilka szans, każda z własną osobą (szansa 43 → Jan BH-K, 45 → Anna BH-K leadC,
46 → Ewa BH-K 600300400). Arkusz wygranej szans 45 i 46 podpowiedział jako kontakt na obiekcie i osobę zlecającą
**Jana** (najstarszy kontakt klienta) — zlecenia 419 i 420 poszły z Janem jako zlecającym/kontaktem. Na karcie
szansy 46 przycisk „Zadzwoń” dzwonił na 600100200 (Jan), nie na 600300400 (Ewa). `GET /leads/45` zwraca w
`contacts` wszystkie kontakty kontrahenta z `leadTitle` bieżącej szansy (mylące etykiety).
**Gdzie.** `src/routes/leads.ts:2744-2752` (win-prefill: pierwszy kontakt kontrahenta `isPrimary desc, id asc`,
ignoruje `lead_id`); `frontend/src/pages/HandlowyLeadDetails.tsx:356-359` (telefon = pierwszy kontakt z numerem
spośród wszystkich kontaktów kontrahenta).
**Skutek.** U stałego klienta z kilkoma budowami zlecenie i telefon trafiają do złej osoby; handlowiec tego nie
widzi, bo pole jest „z szansy” (zwinięte). Przy jednym kontakcie (ścieżka C, szansa 48) wszystko poprawne.
**Dowód.** `b2*.mjs`, `wyniki.txt` („kontakt”), zrzut `shots/b2-win-sheet.png`, `shots/a5-req-done-empty.png` (kontakt w wyniku).

## K2 — WYSOKA: biuro nie złoży zlecenia z formularza dla istniejącego klienta (409 po angielsku na 7/7)
**Zarzut.** `/orders/formularz` jako biuro: NIP istniejącego klienta (9773206613) → podpowiedź „Użyj tego” →
przejście wszystkich 7 kroków → przy wysyłce **409 „Contractor with this NIP already exists. Use the existing
contractor instead.”** Formularz po „Użyj tego” ustawia tylko nazwę płatnika, a przy wysyłce i tak zakłada nowego
kontrahenta.
**Gdzie.** `frontend/src/components/OrderIntakeForm.tsx:728` (`onUseExisting` ustawia tylko `payerName`),
`:496` (`createContractor` gdy `leadContractorId === null`), `src/services/orders.ts:491` (komunikat po angielsku).
**Skutek.** Zlecenie dla stałego klienta bez szansy jest niemożliwe z formularza; błąd dopiero po wypełnieniu
całości i nieprzetłumaczony.
**Dowód.** `b4.mjs existing`, zrzuty `shots/b4-nogi-step*.png` (krok 7/7 z komunikatem 409).

## K3 — ŚREDNIA: designer nie zauważa cudzego zapisu, dopóki nie zmienisz czegoś sam
**Zarzut.** Dwie osoby w projekcie 59: A zapisuje 5 zmian, B tylko ogląda/przesuwa mapę → B nie dostaje żadnej
wskazówki i nadal widzi stary stan. Pierwsza zmiana B (choć B nie miał żadnej niezapisanej pracy) → okno
„Projekt zmienił ktoś inny”. W serii 10 naprzemiennych zmian bez przeładowania: **9 okien konfliktu** (A 4, B 5);
z odświeżeniem przed każdą zmianą — 0. Okno działa poprawnie (patrz tabela), ale przy czystym stanie lokalnym
mogłoby się nie pojawiać: sprawdzenie `dataVersion` przy focusie/co N s i ciche przeładowanie, gdy nie ma
niezapisanych zmian.
**Dowód.** `a3.mjs`, `a3c.mjs`, zrzut `shots/a3c-b-conflict.png`, `shots/a3-b-stale-no-hint.png`; log backendu: 12× `PUT …/data 409`.

## K4 — ŚREDNIA: prośba o projekt „gotowa” i zadanie zamknięte w chwili założenia pustego projektu
**Zarzut.** Szansa 44, prośba 5 (zadanie 6136). Technik otwiera zadanie z kalendarza (`?event=6136`) → karta
prośby OK → „Załóż projekt dla szansy” → projekt 60 w nowej karcie. **Od razu** prośba `done`, zadanie `done`,
a handlowiec widzi „Technik przygotował projekt … 0 kamer” z „Zrób ofertę z projektu” — zanim technik cokolwiek
narysował. Brak kroku „gotowe”; zadanie znika technikowi z planu dnia. (Po dorysowaniu 2 kamer handlowiec widzi 2.)
**Gdzie.** `src/routes/monitoring.ts` `POST /lead-requests/:rid/project` (oznacza prośbę i zamyka zadanie przy
założeniu). Część „pusty projekt” z J11a nie jest zaadresowana.
**Dowód.** `a5.mjs`, zrzuty `shots/a5-*.png`.

## K5 — NISKA: „(4 kamer na planie)” w uwagach oferty widocznych dla klienta
**Gdzie.** `src/routes/lead-projects.ts:413`, `src/routes/offers.ts:3749`, także
`frontend/src/components/ObjectMonitoringProjectsSection.tsx:361`. Brak odmiany (1 kamera / 2–4 kamery / 5 kamer).
**Dowód.** oferta 751 z projektu 59: „Z projektu CCTV „BH-K Designer A” (4 kamer na planie)”.

## K6 — NISKA: technik z samym `technical/projekty` widzi „⚠️ Brak połączenia z biblioteką szablonów”
**Zarzut.** `GET /api/camera-models` → 403 dla konta tylko z `technical/projekty` (w logu 13× 403). Zakładka
Szablony pokazuje komunikat o braku połączenia zamiast pracy na szablonach/odczytu.
**Gdzie.** `src/middleware/auth.ts:425` (camera-models tylko dla `technical/szablony`, `handlowy/leady`).
**Dowód.** zrzut `shots/a3-tech-szablony.png`.

## K7 — NISKA: dwa przyciski „Wygrana — utwórz zlecenie” na karcie, jeden aktywny, drugi nie
Na karcie szansy 46: w nagłówku `lead-primary` aktywny, w panelu „Co dalej” `lead-next-main` wyszarzony z
„Do wygranej brakuje 2 rzeczy: Termin startu, Długość umowy” (arkusz i tak je zbiera). Sprzeczny sygnał.
Zrzut `shots/b2-card-two-win-buttons.png`.

## K8 — NISKA: po 413 przy zapisie planu proponowane jest „Ponów”
Komunikat poprawnie mówi „plik planu jest za duży … zmniejsz rozdzielczość”, ale wiersz planu oferuje „Ponów”,
które z tym samym plikiem nie może się udać (`a4.mjs`, wiersz 413).

## K9 — NISKA: designer na 390 px — dokument szeroki na ~6400 px
`documentElement.scrollWidth − clientWidth = 6060` w projekcie 59 na 390 px (paski narzędzi w jednym rzędzie).
0 PUT przy otwarciu/przesuwaniu i „← Szansa” działają; dodanie kamery dotykiem (Kamera → tap na mapie) w moim
harnessie nie dodało kamery — **nie rozstrzygam**, czy to aplikacja czy symulacja dotyku. Designer na telefonie
był wyłączony z zakresu ADV3, więc to tylko sygnał. Zrzut `shots/a7-designer-390.png`.

## K10 — NISKA: „Grupa interwencyjna? Tak” w formularzu biura nie zakłada okresu usługi GI
W pytaniach formularza „Tak” zmienia tylko tekst; GI jako usługa obiektu powstaje wyłącznie z kwoty GI (zlecenie
423 / obiekt 1894: okres `gi` od 2026-12-01 — tak; zlecenie 422 z „Tak” bez kwoty — brak okresu GI).

## K11 — NISKA: format `updatedAt` projektu zmienia się po pierwszym zapisie
Po utworzeniu `"2026-11-26 20:21:20"` (sqlite), po PUT ISO z `T…Z`. Porównania tekstowe po stronie klienta mogą
to źle odczytać; obecnie bez widocznego skutku.

## Ścieżka C — handlowiec od zera na 390 px (dotyk), szansa 48 → oferta 753 → zlecenie 425
Liczniki (tapnięcia / wpisane pola): okno „Nowa szansa” 6/7 (NIP, nazwa, osoba, telefon, abonament, nazwa
obiektu, pinezka współrzędnymi) · bramki etapów 5/3 · oferta: start + 1. pozycja 5/1 · edycja (ilość, cena,
pozycja ręczna, usunięcie, Abonament „co miesiąc”, rabat) 8/6 · wysłanie + wygrana 6/0. **Razem ok. 30 tapnięć,
17 pól.** Sumy oferty telefon = desktop (358,20 zł jednorazowo, 315,00 zł/mies., 4138,20 zł / 12 mies.).
Zlecenie ZL-2026-42740: 315 zł/mies., 36 mies., 2 kamery, kontakt Marek, start 2026-12-01 — zgodne z arkuszem.
Bez poziomego scrolla na wszystkich ekranach poza designerem; cele dotykowe ≥ 40 px poza 2 checkboxami
(„Opcja dodatkowa” sekcji, 20 px). Konsola czysta.
Irytacje (NISKA, do decyzji UX):
- bramka „Kontakt” wymaga e-maila, choć jest telefon; bramka „Wizja” prosi o adres, choć pinezka już jest
  (pinezka ze współrzędnych nie uzupełnia adresu);
- oferta pokazuje „Wartość kontraktu (12 mies.)”, a arkusz wygranej mówi, że długości umowy nie ma („uzupełnij”);
- usunięcie pozycji oferty koszem — bez potwierdzenia i bez „Cofnij” (sumy przeliczone poprawnie);
- start usług i długość umowy trzeba wybrać chipami w arkuszu (2 tapnięcia) — akceptowalne.
Zrzuty `shots/c1-*.png … c7-*.png`.

## D — konsola i log backendu
- Log `/tmp/alfa-backend.log` (2593 linie): 1133× 200, 49× 201, **0× 5xx**, brak stacków/ostrzeżeń. 4xx
  wyjaśnione testami: 12× 409 PUT designera (konflikty z A3), 1× 409 `/orders` (K2), 1× 409 `/leads/44/win`
  (H16 — oczekiwane), 13× 403 camera-models (K6), 401 z testu sesji, 403/400 z wcześniejszego testu uprawnień.
- Konsola: designer czysty poza oczekiwanymi 4xx; na `/technical/projekty` 2× ostrzeżenie Radix
  „Missing `Description` or `aria-describedby`” dla `DialogContent` (okno „Nowy projekt”) — NISKA; pętli
  odświeżeń/żądań nie zaobserwowano.

## Poprawki R8 / R9 / D / C — stan na żywym serwerze
| Poprawka | Stan | Jak sprawdzone |
|---|---|---|
| R8 D1/D7 widok ≠ zmiana | **działa** | otwarcie 10 s, pan/zoom/drag, zmiana podkładu → 0 PUT, `updated_at` bez zmian; kadr pamiętany po odświeżeniu (projekty 59, 61, też 390 px) |
| R8 D2/D10 kopia „niezapisane” | **działa** | 503 + zamknięcie → pytanie → „Przywróć” → zapis; kolejne otwarcie bez pytania; po keepalive brak pytania |
| R8 D3 keepalive | **działa** | zamknięcie karty 100 ms po zmianie → kamera na serwerze |
| R8 D4 „Przesuń z planem” + Ctrl+Z/Y | **działa** | kalibracja ×1,35 → pytanie → tylko kamera na planie przesunięta; Ctrl+Z/Ctrl+Y razem ze skalą; odświeżenie trzyma skalę |
| R8 D5 „Niezapisany … Ponów” | **działa** | 413 → komunikat + wiersz, czerwona ikona; po odblokowaniu „Ponów” → zapis (uwaga K8) |
| R8 D6 „Nadpisz moją” odkłada cudzą | **działa** | „Wersja innej osoby sprzed nadpisania” w Wersjach |
| R8 D8 parser liczb | **działa** | szerokość „1 200” → 1200 m |
| R8 D9 IndexedDB | nie sprawdzono | — |
| Ekipa D/J1 autozapis, 500/abort/401 | **działa** | 500 → ponowienia 2 s/4 s; abort → baner „Brak połączenia”; 401 → „Sesja wygasła” + logowanie w 2. karcie → zapis po powrocie |
| Ekipa C/D okno konfliktu | **działa** (K3) | 409 → okno, Esc nie zamyka, serwer nietknięty do decyzji; „Wczytaj jego wersję” + odłożona wersja; przywrócenie 409→200 |
| Import planów PNG/JPG/PDF/DWG | **działa** | PNG 8,5 MB, JPG 7,3 MB, PDF 3,6 MB (okno skali 1:500), DWG 32 MB → komunikat o limicie |
| Tryb tylko podgląd | **działa** | odznaka, pasek ukryty, K/klik/Del/Ctrl+Z bez zmian, 0 PUT, eksport JSON |
| „← Szansa” | **działa** | wraca na kartę szansy (desktop i 390 px) |
| R9 ADV3-1 chipy 12/24/36 w rozbudowie | **działa** | szansa 46: 24 mies. → podgląd „Koniec 2027-06-30 → 2028-12-01” = zlecenie 420 |
| R9 ADV3-2 „Zmień rodzaj na Rozbudowa” | **działa** | szansa 47: data końca po zmianie = zapisana (2027-12-01) |
| R9 ADV3-3 ostrzeżenie GI bez kwoty | **działa** | formularz biura: ekran potwierdzenia „Zakres ma grupę interwencyjną… popraw podział” |
| R9 ADV3-4 wygrana zamyka prośbę i zadanie | **działa** | szansa 45: prośba 6 i zadanie 6137 `cancelled` |
| R9 ADV3-7 długość umowy w szansie | **działa** | `contractMonths` 24 po wygranej (45, 46) |
| R9 H16 dwie karty tej samej szansy | **działa** | 2. karta: „Szansa ma już zlecenie ZL-2026-44766 — drugiego nie zakładamy”, brak przycisku; jedno zlecenie |
| R9 warnings[] po zleceniu z Zleceń (`Orders.tsx`) | nie sprawdzono | — |
| Kwoty GI w formularzu → zlecenie/obiekt/analityka | **działa** | zlecenie 423 `monthlyGi` 200, pozycje ZDW 300/GI 200; obiekt 1894 zdw 300/gi 200 + okres `gi`; `/analytics/obiekty` liczy przychód 500 |
| Kwoty w mailu | nie działa (znane ADV3-9) | podgląd maila: tylko „Abonament 500,00 zł … × 12 mies.” bez podziału |
| OFI w formularzu | nie sprawdzono | — |

## Sprzątanie (przez API, `cleanup.mjs`)
Usunięte: projekty 59, 60, 61 (z planami 51–54 i wersjami), zlecenia 419–425, oferta 751 (szkic), obiekty
1890–1896, kontakty 33–38, kontrahenci 1070–1073, handlowiec 96, konta 304–307 (po wylogowaniu), sesje BH-K (0).
Zostało (API nie pozwala usunąć — do decyzji orkiestratora, **nic nie kasowałem w bazie**):
| tabela | id | dlaczego |
|---|---|---|
| `offers` | 752 (OF/2026/11/002), 753 (OF/2026/11/003) | `accepted` → 409 „oferta zamknięta” |
| `leads` | 43, 44, 45, 46, 47, 48 | w koszu (`deleted_at` 2026-11-26 20:53:50) |
| `lead_project_requests` | 5 (`done`), 6 (`cancelled`) | brak endpointu usuwania |
| `calendar_events` | 6136 (`done`), 6137 (`cancelled`) — „Projekt CCTV: BH-K …” | zadania prośb, nie usuwane z prośbą |
| `users` | 303 `bh-k-admin@example.invalid` (seed) | „Nie można usunąć własnego konta”; sesje wylogowane |
Lokalne: localStorage tylko w przeglądarkach testowych (usunięte z kontekstem Playwrighta).
