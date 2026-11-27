# Test na dev 2026-11-27 — T4-D: adwersarz designera „we dwoje” po poprawkach D3

## WERDYKT: wstrzymać (0 KRYTYCZNYCH, 0 WYSOKICH, 2 ŚREDNIE, 5 NISKICH)

Poprawki D3 działają: wszystkie scenariusze T3-1…T3-10 poza jednym przechodzą (tabela w p. 1). Trzy sesje losowe (600 akcji, z pisaniem jako akcją i wszystkimi zakłóceniami) dały 0 zgubionych, 0 duplikatów, 0 niezasadnych okien i 0 PAGEERROR. Strony = serwer. Regres jednej osoby, kopii 55 kamer, oferty, szansy i importu/eksportu jest czysty.

Wstrzymuję z jednego konkretnego powodu, który łatwo naprawić:

1. **T4-1 (ŚREDNIA, poprawka T3-3 niedokończona).** Gdy okno konfliktu jest otwarte, fokus domyślnie stoi na przycisku okna. Wtedy skróty designera działają dalej: Delete usuwa zaznaczoną kamerę, Ctrl+Z cofa, litery przełączają narzędzia. Po decyzji te zmiany po cichu znikają, bo wynik jest liczony ze stanu sprzed okna. To dokładnie T3-3, tylko innymi drzwiami. D3 uznało przypadek S6d za naprawiony, bo odwrotnie odczytało flagę `a4LocalDuringModal:false` (oznacza ona, że Ctrl+Z JEDNAK cofnął).
2. **T4-2 (ŚREDNIA, nowe przez D3).** Scalenie przychodzi teraz przy fokusie w polu, po 5 s przerwy w pisaniu. Kolizja otwiera okno z fokusem na „Wczytaj jego wersję”. Użytkownik, który wraca do pisania, **spacją albo Enterem wybiera wersję drugiej osoby**, nie wiedząc o tym. Jego zmiana w kolidującym miejscu trafia do „Wersji”. Odzyskiwalne, ale wybór pada „za niego”.

NISKIE: T4-3 (dwa komplety perymetru przy układaniu bez łączności), T4-4 (zapis własnych zmian stoi przez cały czas ciągłego pisania, zmierzono 2 min), T4-5 (luki w numeracji; przy wyłączonej auto-numeracji duplikaty numerów), T4-6 (litery po scaleniu, które usunęło pole z fokusem, odpalają skróty), T4-7 (godzina na liście „Wersje” przesunięta o 1 h względem nazwy kopii).

Środowisko: HEAD 65b5c3b + niezacommitowane T2 + D3, żywy dev (front :4000 → backend :4001, `data/alfa.db`), serwer świeżo uruchomiony 06:27 (bez restartu w trakcie testu). Konta `t2-tech` (A, id 312) i `t2-tech2` (B, id 317). Harness T3 skopiowany do `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/t4d/` i rozszerzony:
- `scen.mjs` — scenariusze T3 1–6, 9 bez zmian (poza prefiksem „T4-” i akceptacją natywnego „opuścić stronę?” przy zamykaniu karty offline, jak w D3);
- `t4.mjs` — nowe ataki D3 (pisanie, nakładka, numeracja, wierzchołki, odwołania, kopia offline, znacznik kopii);
- `sess.mjs` — sesje losowe z nowymi akcjami PISANIA (opis z pauzą w środku słowa, nazwa obszaru w liście z pauzą, notatka kamery z pauzą) i zakłóceniem „pisanie + zamknięcie karty po 300 ms”; poprawione rozliczanie cofnięcia dopisku (artefakt z D3/sesja 2);
- `test8.mjs` (kopia projektu 1), `reg.mjs` (obiekt, szansa, oferta, import/eksport JSON).

Wyniki: `scen.txt`, `t4.txt` + `t4b.txt` + `t4c.txt`, `sess.txt`, `sess{1,2,3}.log/.json`, `test8.txt`, `reg.txt`, zrzut listy wersji `shots/k1-wersje.png`.

**Uwaga o harnessie (ważne dla kolejnych testerów):** zamykanie karty na stronie z `page.route` NIE odzwierciedla przeglądarki — żądanie keepalive wysłane w `pagehide` ginie razem z obsługą trasy (TY2a: tekstu brak na serwerze), a przy „offline” potrafi przejść po wyłączeniu emulacji (TY2b: tekst na serwerze bez przywracania). Do testów zamykania karty trzeba strony BEZ przechwytywania (`openRaw` w `t4.mjs`, natywne `context.setOffline`). Z taką stroną wszystko działa (TY2r). Pierwsze TY2a/TY2b odrzucone jako wada harnessu.

Dane testowe do przywrócenia kopią bazy: projekty monitoringu o nazwach „T4- …” (id od ~124 do ~200), ich wersje i plan (kopia planu projektu 1 w projekcie „T4- KOPIA …”), projekt szansy 57 „T4- projekt szansy 57” (id 167) z wpisem aktywności na szansie 57 i **oferta id 767 (OF/2026/11/017)** utworzona z projektu (REG3), projekt „T4- REG obiekt” podpięty do obiektu 1545. Kont i sesji nie zmieniałem. Projekt 1 tylko odczytany.

---

## 1. Scenariusze T3 — przed (T3) / po (T4, po D3)

| # | scenariusz | T3 (przed D3) | T4 (po D3) |
|---|---|---|---|
| T3-1 | S4d: A pisze w opisie, pauza 9 s, B dopisuje na początku, A pisze dalej | BŁĄD („Lini betaa 3. alfa”) | **OK** — „B-LINIA. … Linia 3. alfa beta”, kursor 46 = koniec |
| T3-2 | S4e: nazwa obszaru w liście, pauza 6 s, scalenie, A pisze „Ygkn” | BŁĄD (fokus znika, `g/k/n` → tryb NVR) | **OK** — „Obszar A XYgkn”, `mode:null` |
| T3-3 | S5d: wolne odkładanie kopii (5 s), B klika kamerę | BŁĄD (kamera znika po cichu) | nakładka zasłania mapę → klik nie dochodzi (harness: „brak miejsca” — zamierzone). LK4: kliki/kółko/Ctrl+Z/`k` na nakładce bez skutku, potem nakładka znika — **OK** |
| T3-3 | S6d: Ctrl+Z przy otwartym oknie konfliktu | cofało lokalnie, po decyzji znikało | **NADAL BŁĄD** — Ctrl+Z cofa lokalnie (a4 znika w trakcie okna: `a4LocalDuringModal:false` znaczy „a4 NIE było na liście po Ctrl+Z”), po „Nadpisz moją” a4 wraca na serwer. D3 odczytało tę flagę odwrotnie. Patrz **T4-1** |
| T3-4 | S6c: A dodaje, B dodaje, A Ctrl+Z | niezasadne okno „K8 usunięty u Ciebie…” | **OK**, 0 okien |
| T3-4 | S1 ×3, S1b, S3c | OK | **OK**, numery i nazwy unikalne |
| T3-5 | S4g: offline + zamknięcie karty, obie decyzje | okno „różni się” dla wszystkiego | **OK** — 0 okien konfliktu, wszystkie zmiany A i B na serwerze |
| T3-6 | S2d: obszar usunięty ‖ kamera perymetru | wiszące `perimeterZone` | **OK** — kamera bez `perimeterZone`; okno tylko o NVR (zasadne) |
| T3-7 | S5a: ręczna wersja z prefiksem + 23 automatyczne | ręczna rotowana | **OK** — ręczne zostają, auto = 20, `auto:false` |
| T3-8 | S2g: „Analityka” ‖ „Widoczność” | okno „Warstwy” | **OK**, bez okna |
| T3-9 | S2f: kalibracja planu usuniętego przez drugą osobę | „Plan nie istnieje… ponów” + pytanie o przesunięcie | **OK** — jeden komunikat „Plan usunięty przez inną osobę”, bez pytania, „Ponów” nie wskrzesza |
| T3-10 | S3b: wstawienie wierzchołka ‖ przesunięcie innego | okno „kształt” | **OK**, bez okna |
| — | S2a, S2b ×2, S2c ×2, S2e, S3a, S4a, S4b, S4c, S4f (2 min), S5b, S5c, S6a, S6b, S9a, S9c | OK | **OK** (48 × OK) |
| T3-12 | S9m telefon 390 px | BŁĄD | BŁĄD (znane, odłożone — nie zgłaszam) |

T8 (kopia projektu 1: 55 kamer, 6 punktów, 3 obszary, 4 grupy, 1 plan): otwarcie przez 2 osoby 0 PUT; po scaleniu różnice JSON pole po polu tylko: K6 pozycja (A) + nazwa (B), notatka K31 (A), nowa kamera B (num 56), dopisek opisu, `seq.cam`; plan pole po polu bez zmian; strony = serwer. **OK**.

---

## 2. Ataki na mechanizmy D3

### 2a. Pisanie i odraczanie (5 s bez klawisza)

| test | wynik |
|---|---|
| TY1 jedna osoba: krótki dopisek → serwer | **1,0 s** od ostatniego znaku (600 ms zwłoki + PUT) |
| TY1 jedna osoba: pisanie ciągłe 20 s (znak co ~250 ms) | **0 PUT w trakcie**, tekst na serwerze 1,5 s po ostatnim znaku (zwłoka 600 ms resetowana każdym znakiem i co 4 s — stan sprzed fali); 0 okien, 0 wersji |
| TY2r-a zamknięcie karty 300 ms po ostatnim znaku (prawdziwe keepalive) | **OK** — tekst na serwerze po 267 ms |
| TY2r-a2 odświeżenie 200 ms po ostatnim znaku | **OK** — tekst na serwerze i w karcie, bez pytania |
| TY2r-b prawdziwy offline, zamknięcie 300 ms po pisaniu, powrót | **OK** — serwer bez tekstu, po powrocie „Niezapisane zmiany…” → „Przywróć” → tekst na serwerze (0,8 s) |
| TY2c odświeżenie 400 ms po pisaniu, gdy czeka cudza zmiana (`sync:true`, `busy:'pisanie'`) | **OK** — natywne „opuścić stronę?” (zamierzone), kopia → przywrócenie → scalenie bez okna, tekst A + kamera B |
| TY2d sieć pada w trakcie pisania, wraca po 9 s | **OK** — tekst na serwerze 0,5 s po powrocie |
| TY3 pisanie ciągłe 2 min (pauzy < 5 s) ‖ 20 zmian B co 5,8 s | **OK** co do treści: cały tekst A ciągły, wszystkie zmiany B, 0 okien, fokus w opisie. **Ale** zapis A stoi przez całe 2 min: 3 PUT (200, 200, 409 w ~4. s), potem nic — `sync:true, busy:'pisanie'`; tekst A dochodzi na serwer 3,6 s po ostatnim znaku. Patrz **T4-4** |
| TY4 dwa pola na zmianę (nazwy dwóch obszarów) przez 60 s, czasem pauza > 5 s, kamery B co 4,5 s | **OK** — wszystkie litery w swoich polach, żaden skrót się nie odpalił |
| TY5a „zażółć gęślą” + `insertText` („ jaźń”) + „ĄĘ”, w środku scalenie z dopiskiem B | **OK** |
| TY5b wklejenie (zdarzenie paste + insertText) w notatce kamery, Ctrl+A + Delete w opisie ‖ B dopisuje na końcu | **OK** — notatka „WKLEJONE ąę!”, opis „NOWY OPIS dalej [B2]” (dopisek B zostaje, bez okna) |
| TY5c kompozycja IME (CDP `imeSetComposition`) trwa > 5 s, w tym czasie scalenie, potem zatwierdzenie | **OK** — zatwierdzony tekst raz, na końcu, bez błędów (asercja w `t4b.txt` miała zły oczekiwany tekst — wada harnessu) |
| TY6a A pisze nazwę punktu, B usuwa punkt → okno; A pisze dalej „abc def” | okno zasadne, ale **spacja wybrała „Wczytaj jego wersję”**, a „b” włączyło tryb „Budka” — patrz **T4-2**, **T4-1** |
| TY6b fokus w polu nazwy kamery (bez pisania), B usuwa kamerę → A pisze „gkn” | fokus wraca na `body`, „gkn” włącza tryb „Punkt NVR”; PAGEERROR: 0. Element zniknął, więc to zachowanie dopuszczalne — patrz **T4-6** |
| TY6c A pisze nazwę kamery, B ją usuwa → okno; A pisze dalej „ wjazd” | **spacja wybrała „Wczytaj jego wersję”** — nazwa A („K3 brama”) tylko w „Wersjach” (**T4-2**) |
| TY6d zdarzenie `input` w `fName` zaraz po scaleniu usuwającym kamerę | **OK** — bez wyjątku (`selected` = null nie wybucha) |
| TY7 A pisze w nazwie 2. obszaru (kursor przed ostatnią literą), B odwraca kolejność obszarów i zmienia nazwę 1. | **OK** — fokus w `data-sk=zone:z101` (teraz 1. wiersz), kursor przesunięty poprawnie, „Obszar QQWWB” |

### 2b. Nakładka podczas konfliktu

| test | wynik |
|---|---|
| LK1 Esc w oknie konfliktu | **OK** — okno zostaje (`noDismiss`), nakładka zostaje |
| LK1 offline / 401 w chwili wyboru → „Nie udało się odłożyć…” → „Wczytaj mimo to” | **OK** — plik JSON pobrany, nakładka zdjęta, klawisz `k` znów działa, po powrocie sieci zapis przechodzi, strony = serwer |
| LK2 Tab przenosi fokus pod nakładkę (pasek narzędzi, pole adresu, przyciski), Spacja na nich | **OK** — fokus wychodzi poza okno, ale Spacja/klawisze są blokowane, projekt bez zmian |
| LK3 B pisze w opisie, pauza 5,6 s → okno (kolizja na K2), B wciska Enter i pisze dalej | **Enter wybrał „Wczytaj jego wersję”**, dalsze litery („linia2”) połknięte przez blokadę — patrz **T4-2** |
| LK4 wolne odkładanie kopii (5 s): klik, kółko, Ctrl+Z, `k` | **OK** — nakładka przez cały czas, 0 zmian, potem zdjęta |
| LK5 okno konfliktu, fokus na przycisku okna (domyślny po otwarciu), zaznaczona K3: Delete, Ctrl+Z, `n` | **BŁĄD** — Delete usuwa K3 (i przenumerowuje K5→K3) w trakcie okna, `n` włącza tryb NVR; po decyzji (obie) K3 wraca na serwer — usunięcie przepadło po cichu (**T4-1**) |
| Utknięcie nakładki | nie udało się doprowadzić do utknięcia (Esc, offline, 401, wolny POST, Tab). Zapis w toku: `srvSyncRun` czeka na koniec PUT, zapisy wstrzymane do `srvFinishApply` — OK |

### 2c. Numeracja kamer (`mergeTidy`)

| test | wynik |
|---|---|
| N1 A i B dodają po 10 kamer równocześnie (start przesunięty o 173 ms) | **OK** — 23 kamery, numery 1…23 bez luk i duplikatów, domyślne nazwy = numer, numer na pinezce mapy = `num` u obu, 0 okien |
| N1/N5b/N6 pierwszy przebieg (obie akcje w tej samej milisekundzie) | okno „Kamera „K4” (dodany u obu z tym samym id)” — id kamery to `'c'+Date.now()+camSeq`, a `camSeq` jest wspólne po scaleniu; dwie osoby w tej samej ms dają to samo id. Nic nie ginie (okno, kopia w „Wersjach”). Dla ludzi praktycznie niemożliwe (ta sama ms) — **uwaga, nie zarzut** (`designer.html:2296`, `:2555`, `:7439`; obszar `'z'+Date.now()` `:3122` — nawet bez licznika) |
| N2 usunięcie ‖ dodanie ×3, potem ręczne nazwy „Brama”/„Wjazd” ‖ usunięcie K1 | **OK** co do unikalności i nazw ręcznych (nietknięte); numeracja końcowa „2:Brama 3:Wjazd 4:K4 5:K5 7:K7” — **luki 1 i 6** (znany skutek uboczny D3) — **T4-5** |
| N3 „Duplikuj” ×5 u A i ×5 u B | **OK** — 13 kamer, numery unikalne |
| N4 A i B układają perymetr na tym samym obszarze, B bez łączności (PUT wstrzymany) | 2 + 2 = **4 kamery perymetru** (dwa komplety w tych samych miejscach) — **T4-3** |
| N4b duży obszar, A układa, B 2 s później (bez blokady) | **OK** — B zdążył dostać zmianę A, jeden komplet (20 kamer) |
| N5a jedna osoba: usunięcie K2 z 5 kamer | **OK** — „1:K1 2:K2 3:Brama 4:K4” (zachowanie jak przed falą) |
| N5b auto-numeracja wyłączona, obie strony dodają kamerę | **numery [1,2,3,4,4]** — dwie „K4” (bez okna) — **T4-5** |
| N6 numery: serwer = eksport (serialize) = pinezki | **OK** (1…11) |
| Oferta (GET `/offer`) po scaleniach | 200, pinezki z `num` (`monitoring-offer.ts:358`) |

### 2d. Wierzchołki obszaru, kable

UI designera nie ma ani dodawania, ani usuwania wierzchołków (tylko przeciąganie) — wstawienia/usunięcia testowałem programowo (jak T3/D3), więc w praktyce dotyczą tylko importu.

| test | wynik |
|---|---|
| P1a A usuwa wierzchołek 2, B przesuwa sąsiedni 3 | **OK** — 4 pkt, przesunięcie B zachowane, bez okna |
| P1b A usuwa wierzchołek, B przesuwa ten sam | okno „Obszar A (kształt)” — zasadne |
| P1c A i B wstawiają identyczny wierzchołek w tym samym odcinku | **OK** — bez okna, bez dubla (5 pkt) |
| P1d trójkąt, A usuwa wierzchołek (2 pkt), B przesuwa inny | serwer odrzuca obszar < 3 pkt (sanityzacja), u A zostaje 2-punktowy obszar w karcie, u B okno „zmieniony u Ciebie, usunięty u drugiej” — niedostępne z UI, nie zarzut |
| P1e kabel: A zmienia nazwę, B kształt | **OK** — scalone |
| S3b (wstawienie ‖ przesunięcie innego) | **OK** |

### 2e. Sprzątanie odwołań

| test | wynik |
|---|---|
| R1 grupy: A zmienia nazwę g1 i przypisuje K3→g2, B przypisuje K4→g1 i przesuwa K1 (g1) | **OK** — wszystkie przypisania zostają |
| R2 kamera perymetru z100; B zmienia nazwę i kształt z100, dodaje kamerę; A zmienia nazwę z101 | **OK** — `perimeterZone` zostaje |
| S2d obszar usunięty ‖ kamera perymetru; grupa usunięta ‖ przypisanie | **OK** — czyszczone tylko martwe odwołania |

### 2f. Powrót po offline z zamkniętą kartą

| test | wynik |
|---|---|
| O1a A offline (przesunięcie K1 + kamera), zamyka kartę; B robi 26 zapisów; A wraca | **OK** — pytanie „połączę ją ze zmianami innych osób”, 0 okien, wszystko na serwerze, numery unikalne |
| O1b kopia w starym formacie (bez `baseState`) | okno „Kopia Twoich zmian powstała na starszej wersji… Różnice: Kamera „K4” (różni się)” — zachowanie jak w T2 (zgodne z opisem D3); po „Nadpisz moją” stan spójny |
| O1c kopia projektu X przy otwarciu projektu Y | **OK** — nie jest proponowana |
| S4g ×2 | **OK** |

### 2g. Znacznik kopii automatycznej

| test | wynik |
|---|---|
| K1 kolizja → kopia automatyczna → „Przywróć” w zakładce „Wersje” | **OK** — znacznik nie trafia do projektu (serwer), do `serialize()`/eksportu, do GET wersji (`auto:true` osobno) ani do oferty |
| K1 ręczna wersja przez API z danymi `{"__autoSnapshot":1,…}` | **OK** — sanityzacja zdejmuje klucz, `auto:false` |
| K1 22 kopie automatyczne | **OK** — auto = 20, ręczne „Moja wersja przed scaleniem — ręczna” i „Ręczna z kluczem” zostają |
| K1 lista „Wersje” | czytelna, „· kopia automatyczna” przy kopiach; **ale godzina w opisie różni się o 1 h od godziny w nazwie** — patrz **T4-7** |

---

## 3. Sesje losowe

Dwie osoby na świeżym projekcie (4 kamery, NVR, szlaban, kabel, 2 obszary), te same seedy 1–3 co T3/D3. Akcje wykonywane prawdziwymi kliknięciami i klawiaturą, jak w T3. Do tego **nowe akcje pisania**:
- `typeSlow`: dopisek w opisie z pauzą w środku tokenu, w połowie przypadków 5,5–9,5 s, czyli scalenie przy fokusie;
- `typeZone`: nazwa obszaru w liście z pauzą 5,5–8,5 s, potem litera „x”, sprawdzane: fokus i brak skrótu;
- `notes`: notatka kamery z pauzą.

Zakłócenia u każdej osoby: prawdziwy offline z 2 akcjami, 401 z 2 akcjami, odświeżenie, zamknięcie karty, zgubiona odpowiedź PUT oraz **pisanie + zamknięcie karty po 300 ms** (`typeclose`). Okna rozstrzygane losowo. Każda akcja jest weryfikowana różnicą stanu i daje roszczenie (dla pisania: cały token MUSI być w opisie ciągiem). Na końcu roszczenia sprawdza się względem serwera i „Wersji”, a obie strony względem serwera.

| sesja | min | akcji A/B (skuteczne) | w tym pisanie z pauzą (opis/nazwa/notatka) | roszczeń | utrzymane / nadpisane później / odrzucone decyzją (w Wersjach) | **zgubione** | duplikaty / bliźniaki | strony = serwer | okna: zasadne / niezasadne | okno w trakcie pauzy w pisaniu / fokus zgubiony / skrót odpalony | PAGEERROR | PUT · 409 (A / B) | kopie auto |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 10,2 | 100/100 (100/100) | 11 / 4 / 3 | 202 | 115 / 87 / 0 | **0** | 0 / 0 | tak | 1 / 0 | 0 / 0 / 0 | 0 | 138·32 / 141·34 | 1 |
| 2 | 11,5 | 100/100 (100/100) | 17 / 4 / 7 | 202 | 110 / 89 / 1 | **0** | 0 / 0 | tak | 2 / 0 | 0 / 0 / 0 | 0 | 139·30 / 145·33 | 2 |
| 3 | 12,0 | 100/100 (100/100) | 18 / 7 / 10 | 202 | 111 / 90 / 1 | **0** | 0 / 0 | tak | 2 / 0 | 0 / 0 / 0 | 0 | 142·33 / 144·37 | 2 |

Okna (wszystkie zasadne, obie osoby ruszały ten sam element w ciągu 90 s):
- sesja 1: „K4” (położenie);
- sesja 2: kamera „usunięta u Ciebie, zmieniona u drugiej” oraz obszar „zmieniony u Ciebie, usunięty u drugiej”;
- sesja 3: kamera „A-2370” (położenie) oraz obszar „ZB2502” (nazwa).

Jedyny wpis w konsoli to natywne „opuścić stronę?” przy zamykaniu karty offline lub w trakcie scalenia, co jest zamierzone. Sesje 2 i 3 szły równolegle (większe obciążenie maszyny), bez wpływu na wynik.

Wnioski: (1) przed D3 zostawało 4 niezasadne okna na 8, po D3 jest 0 na 5; (2) w ~25 % akcji pisanie przechodziło przez scalenie przy fokusie, a tekst zawsze zostawał ciągły i na swoim miejscu; (3) `typeclose` ×6 nie zgubiło tekstu. Okno w trakcie pauzy w pisaniu nie wystąpiło losowo, więc T4-2 pokazują tylko scenariusze celowane (TY6a, TY6c, LK3).

---

## 4. Regres

| sprawdzenie | wynik |
|---|---|
| jedna osoba: 14 akcji + Ctrl+Z/Y + 25 s (S9c) | **OK** — 0 okien, 0 wersji, 0×409, serwer = strona (9 PUT) |
| jedna osoba: zapis po pisaniu (TY1) | 1,0 s po ostatnim znaku; przy pisaniu ciągłym dopiero po przerwie ≥ 0,6 s (stan sprzed fali) |
| widok mapy (S9a) | przesunięcie/zoom: 0 PUT |
| kopia projektu 1 (55 kamer) + plan pole po polu (T8) | **OK** |
| REG1 projekt podpięty do obiektu 1545, edycja we dwoje | **OK** — `objectId` zostaje, `/by-object` widzi projekt, oferta HTML 200 |
| REG2 eksport JSON (Plik → Zapisz) → import w pustym projekcie | **OK** — treść identyczna pole po polu, bez znacznika |
| REG3 szansa 57 → projekt → edycja we dwoje → oferta z projektu | **OK** — 201, oferta 767 z parametrami 6 kamer / 6 słupów / 44 m (ostrzeżenie „Brak pakietów CCTV w katalogu” — dane dev) |
| N5a usunięcie kamery przez jedną osobę przenumerowuje 1…N | **OK** |

---

## Zarzuty

### T4-1 — ŚREDNIA (poprawka T3-3 niedokończona, regres po T2): przy oknie konfliktu skróty designera działają, gdy fokus jest na przycisku okna, a ich skutek po decyzji po cichu znika
Kroki (`t4.mjs lk5`, także `scen.mjs s6d`):
1. Kolizja na K2, okno „Projekt zmienił ktoś inny” u B. Fokus stoi na „Wczytaj jego wersję”, bo tak ustawia go `uiModal`.
2. B ma zaznaczoną K3 i wciska Delete → K3 znika z mapy, a K5 zostaje przenumerowana na K3. Ctrl+Z cofa (w S6d kamera a4 znika lokalnie). `n` włącza tryb „Punkt NVR”.
3. B wybiera dowolną opcję → K3 **wraca** (jest na serwerze), a cofnięcie z S6d przepada (a4 na serwerze).

Użytkownik widział, że coś usunął, i po chwili rzecz wraca bez słowa. Tryb narzędzia zostaje włączony, więc następny klik w mapę postawi NVR.

Przyczyna: blokada `designer.html:5298` celowo przepuszcza klawisze z celem wewnątrz `.modal-overlay`, żeby przyciski okna działały. Tymczasem globalne skróty (`:4527–4543`, typing = tylko INPUT/TEXTAREA/SELECT) i Ctrl+Z/Y (`:5581–5587`) nie sprawdzają ani otwartego okna, ani `SRV.conflict`, a domyślny fokus to przycisk (`:1963`).

Uwaga: D3 w tabeli raportuje S6d jako „Ctrl+Z zablokowany (`a4LocalDuringModal:false`)”. W `scen.mjs` ta flaga to `cameras.includes(a4)` PO Ctrl+Z, więc `false` znaczy, że cofnięcie się wykonało.

Kierunek: w obu globalnych handlerach `if(SRV.conflict||document.querySelector('.modal-overlay'))return;` (albo w blokadzie przepuszczać tylko Enter, Esc, Tab i Spację, gdy cel jest przyciskiem okna).

### T4-2 — ŚREDNIA (nowe przez D3): okno konfliktu, które wyskakuje w trakcie pisania, przechwytuje Spację/Enter i wybiera „Wczytaj jego wersję” za użytkownika
Kroki:
- `t4.mjs ty6c`: A pisze nazwę kamery „ brama”, B usuwa tę kamerę. Po ~5,4 s bez klawisza u A przychodzi scalenie z kolizją, a okno ma fokus na „Wczytaj jego wersję”. A pisze dalej „ wjazd”: pierwsza spacja klika przycisk, kamera znika, nazwa A jest tylko w „Wersjach”.
- `ty6a`: to samo z nazwą punktu i „abc def” (spacja po „abc”, dodatkowo „b” włączyło tryb „Budka”).
- `lk3`: B pisze w opisie, kolizja dotyczy INNEGO miejsca (położenie K2). B wciska Enter (chciał nowej linii) i okno rozstrzyga się na „Wczytaj jego wersję”. Dalsze litery są połykane przez nakładkę, bez śladu.

Przed D3 scalenie czekało na 1,5 s ciszy i nie przychodziło przy fokusie w polu w taki sposób. Teraz D3 celowo scala przy fokusie po 5 s przerwy (pauza na myśl), więc okno zjawia się dokładnie wtedy, gdy człowiek wraca do klawiatury.

Nic nie ginie nieodwracalnie (kopia w „Wersjach”, toast mówi o wyborze), ale decyzja pada bez czytania okna.

`designer.html:1963` (fokus na OK), `:5351–5355` (okno konfliktu, OK = „Wczytaj jego wersję”), `:1958` (Enter = OK).

Kierunek: przy oknie konfliktu nie ustawiać fokusu na żadnej opcji (fokus na tytule/karcie, Spacja i Enter nieaktywne przez ~1 s po pokazaniu) albo nie otwierać okna, dopóki fokus jest w polu tekstowym (kolizja czeka na blur).

### T4-3 — NISKA (regres po T2): dwie osoby układające perymetr tego samego obszaru bez łączności dostają dwa komplety kamer
Kroki (`n4`): B bez zapisu (PUT wstrzymany, jak offline). A i B klikają „Ułóż perymetr” na tym samym obszarze z tym samym szablonem. Po scaleniu są 4 kamery perymetru zamiast 2, po dwie w tych samych punktach. Każda strona usunęła tylko „stare” kamery perymetru znane sobie, a dodania się sumują.

W N4b (duży obszar, 20 kamer, B 2 s po A, z łącznością) B zdążył dostać zmianę A i wynik jest poprawny (1 komplet). Problem dotyczy więc tylko pracy bez łączności albo w tej samej sekundzie, ale wtedy podwaja liczbę kamer w ofercie.

`designer.html:7434–7445` (`layPerimeter`→`removePerimCams` + dodanie), `mergeStates` (sumowanie dodań).

Kierunek: przy scaleniu wykrywać „bliźniaki” perymetru (ta sama `perimeterZone`, pozycja i szablon) albo traktować ponowne ułożenie perymetru obszaru jako kolizję na obszarze.

### T4-4 — NISKA (nowe przez D3): przy ciągłym pisaniu zapis własnych zmian stoi tak długo, jak trwa pisanie
Kroki (`ty3`): A pisze w opisie przez 2 min z przerwami < 5 s, B robi 20 zmian. Po pierwszym 409 (≈4. s) A ma `sync:true, busy:'pisanie'`. `srvFlush` przy `SRV.sync` tylko odkłada kopię do localStorage, a scalenie czeka na 5 s ciszy. Przez ~2 min serwer i B nie widzą ani litery A. Tekst dociera 3,6 s po zakończeniu pisania, cały i ciągły.

Nic nie ginie (kopia „niezapisane” jest aktualna, zamknięcie karty → natywne pytanie + kopia, sprawdzone w TY2c). Ale druga osoba dłużej pracuje na nieaktualnym opisie, a wyłącznie lokalna kopia jest jedynym miejscem tekstu.

Także jedna osoba (stan sprzed fali): przy pisaniu ciągłym 0 PUT przez 20 s, bo zwłokę 600 ms resetuje każdy znak i `save()` co 4 s.

`designer.html:5012` (`'pisanie'`), `:5015` (`TYPING_IDLE_MS=5000`), `:4938`, `:4922`.

Kierunek: górny limit odraczania (np. scalenie najpóźniej po 20–30 s pisania, z zachowaniem kursora, który już działa) oraz maksymalny odstęp zapisu przy pisaniu ciągłym.

### T4-5 — NISKA: numeracja po scaleniu — luki przy usunięciu ‖ dodaniu, duplikaty przy wyłączonej auto-numeracji
- `n2`: po 3 parach „A usuwa K2 ‖ B dodaje kamerę” i „B usuwa K1” numeracja końcowa to „2:Brama 3:Wjazd 4:K4 5:K5 7:K7”, z lukami 1 i 6. Te numery widać na pinezkach i w ofercie. Skutek uboczny opisany przez D3 („Przenumeruj 1…N” naprawia).
- `n5b`: przy wyłączonej auto-numeracji obie osoby dodają kamerę → numery [1,2,3,4,4], dwie „K4”, bez okna. `mergeTidy` pomija porządki przy `autoRenumber===false` (`designer.html:5105`). Jedna osoba nigdy nie dostanie duplikatu (`nextCamNum`). W HEAD (bez T2) była tu decyzja w oknie.

Kierunek: przy `autoRenumber===false` nadawać kamerze lokalnej najniższy wolny numer tylko przy duplikacie (bez ruszania reszty); luki domykać po scaleniu, jeśli żadna strona nie ruszała ręcznie numerów.

### T4-6 — NISKA (nowe przez D3, wąskie): pole z fokusem znika w scaleniu → dalsze litery to skróty
Kroki (`ty6b`): A klika w nazwę kamery (bez pisania), B usuwa tę kamerę. Scalenie chowa formularz, fokus wraca na `body`, a „gkn” włącza tryb „Punkt NVR”. Element naprawdę zniknął, więc przywrócić fokusu się nie da. Brak PAGEERROR i brak zapisu do usuniętej kamery (TY6d).

`designer.html:5238` (`offsetParent===null` → bez fokusu).

Kierunek: gdy pole sprzed scalenia nie istnieje, krótki toast „Element, który edytowałeś, usunęła inna osoba” i ignorowanie skrótów literowych przez ~1 s.

### T4-7 — NISKA (stan sprzed fali, uwidoczniony przez kopie T2/D3): lista „Wersje” pokazuje czas UTC jako lokalny
Kroki (`k1`, zrzut `shots/k1-wersje.png`): kopia „Moja wersja przed wczytaniem cudzej (27.11.2026, 06:52:00)” ma w opisie „27.11.2026 05:52 · kopia automatyczna”. `createdAt` z SQLite (`"2026-11-27 05:52:00"`, UTC bez strefy) jest parsowany przez `new Date()` jako czas lokalny, więc różnica to 1 h zimą i 2 h latem. Dotyczy wszystkich wersji.

`designer.html:5616–5621` (`fmt(s.createdAt)`).

Kierunek: dopisywać `Z` (albo `T…Z`) przed parsowaniem.

---

## Uwagi (nie zarzuty)
- Id kamery `'c'+Date.now()+camSeq` (`designer.html:2296`, `:2555`, `:7439`) i obszaru `'z'+Date.now()` (`:3122`) mogą się zderzyć, gdy dwie osoby dodają w tej samej milisekundzie (`camSeq` jest wspólne po scaleniu). W harnessie (dwie akcje w `Promise.all`) dało to okno „dodany u obu z tym samym id”. U ludzi to praktycznie niemożliwe i nic nie ginie, ale losowa końcówka id usunęłaby problem.
- Dodawanie/usuwanie wierzchołków obszaru jest niedostępne w UI, więc scenariusze P1a–P1d mają znaczenie tylko dla importu. Obszar < 3 pkt serwer odrzuca przy sanityzacji, a karta autora zostaje wtedy z 2-punktowym obszarem do odświeżenia.
- T3-11 (historia od nowa po scaleniu) i T3-12 (telefon 390 px) bez zmian, znane i odłożone.

## Co działa (bez zastrzeżeń)
- T3-1, T3-2, T3-4, T3-5, T3-6, T3-7, T3-8, T3-9, T3-10 naprawione i potwierdzone na żywym dev, także celowanymi atakami:
  - kursor i fokus w polach z `id` i `data-sk` po zmianie kolejności list;
  - polskie znaki, `insertText`, wklejanie, Ctrl+A+Delete, kompozycja IME;
  - dwa pola na zmianę;
  - pisanie przez 2 min przy 20 cudzych zmianach.
- Zamknięcie karty, odświeżenie i utrata sieci w ciągu 300 ms od ostatniego znaku nie gubią tekstu (prawdziwe keepalive i prawdziwy offline).
- Nakładka: Esc, offline/401 przy wyborze, wolny POST kopii, Tab+Spacja pod nakładką — nie da się utknąć ani zmienić projektu klikiem.
- Numeracja: 10+10 równoczesnych kamer, „Duplikuj” ×5+5, ręczne nazwy nietknięte, numer na mapie = w liście = w eksporcie = w ofercie; jedna osoba przenumerowuje po usunięciu jak przed falą.
- Odwołania (grupy, `perimeterZone`) czyszczone tylko, gdy martwe.
- Powrót po offline z zamkniętą kartą po 26 cudzych zapisach scala się bez okna. Stary format kopii zachowuje się jak w T2, a kopia innego projektu nie jest proponowana.
- Znacznik kopii nie wycieka do projektu, eksportu, GET wersji ani oferty; ręczne wersje (także z kluczem `__autoSnapshot` w danych i z nazwą-prefiksem) nie są rotowane.
- Sesje losowe: 600 akcji, 0 zgubionych, 0 duplikatów, 0 niezasadnych okien, 0 PAGEERROR.
