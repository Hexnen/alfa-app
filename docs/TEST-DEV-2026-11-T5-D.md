# Test na dev 2026-11-27 — T5-D: końcowy adwersarz designera po poprawkach D4

## WERDYKT: wstrzymać (0 KRYTYCZNYCH, 1 WYSOKA, 0 ŚREDNICH, 4 NISKIE)

Wszystkie poprawki D4 działają na żywym serwerze. T4-1, T4-2, T4-4 i T4-6 przechodzą (tabela w p. 1). Bramki `editLocked()` nie dało się zablokować na stałe: próbowałem błędu sieci, 502, 401, odświeżenia, Esc i kliknięcia w tło. Po zamknięciu okna normalna praca wraca w pełni. Komunikat „tylko PC” i ostrzeżenie o perymetrze działają zgodnie z opisem. Trzy sesje losowe (657 akcji, z pisaniem i wszystkimi zakłóceniami) dały 0 zgubionych roszczeń, 0 duplikatów, 0 niezasadnych okien (po ręcznej weryfikacji jednego oznaczonego przez harness) i 0 PAGEERROR. Obie strony = serwer.

Wstrzymuję z jednego powodu, który nie pochodzi z D4, ale wyjdzie w tym samym wypchnięciu (`mergeText` nie ma w HEAD 65b5c3b, wchodzi z niezacommitowaną falą T2):

1. **T5-1 (WYSOKA): scalanie tekstu po cichu gubi tekst obu osób.** Sytuacja: druga osoba wstawia tekst dokładnie w miejscu, w którym zaczyna się fragment usunięty albo zastąpiony przeze mnie. Przykład z żywego dev: A usuwa „brama. ” z „Uwagi: brama. Szlaban.”, a B w tym samym miejscu wpisuje „pilnie ”. Na serwerze zostaje „Uwagi: brama. Szlaban.”, czyli usunięcie A jest cofnięte, a „pilnie ” od B przepadło. Nie ma okna ani kopii w „Wersjach”. Inne przykłady: „Ala ma kota” daje „Ala ma psego kota”, a Ctrl+A + nowy opis ‖ dopisek na początku daje „Zupełnie nowy tekst Aobiektu.”. Poprawka to jedna linia (`designer.html:5095`).

NISKIE:
- T5-2: dwa dopiski w tym samym miejscu, oba bez spacji, sklejają się albo rozcinają słowo („Kameryera”, „Tekst BTekst A”).
- T5-3: pasek ostrzeżenia o perymetrze znika przy następnym zwykłym scaleniu u tej samej osoby.
- T5-4: okno konfliktu „Ustawienia perymetru (zone)”, gdy dwie osoby wybiorą różne obszary w panelu perymetru (okno niezasadne).
- T5-5: na liście ustaleń, bez wpływu na wypchnięcie: nazwa pliku awaryjnej kopii JSON ma czas UTC.

Oryginalny **LK3** z `t4.mjs` przechodzi na żywym serwerze (okno zostaje, Enter niczego nie wybiera). Wywrotka „element is not stable”, którą zgłosiło D4, to więc wada ich środowiska albo skryptu, nie aplikacji.

Środowisko: HEAD 65b5c3b + niezacommitowane T2/D3/D4, żywy dev (front :4000, backend :4001, `data/alfa.db`). Backend nie restartował się w trakcie testu: w `/tmp/alfa-backend.log` jest jeden start, sprzed testu. Konta `t2-tech` (A, id 312) i `t2-tech2` (B, id 317), sesje z `accounts.json` (tokeny bez zmian). Harness T4 skopiowałem do `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/t5d/` (prefiks „T5-”) i dodałem:
- `d4.mjs`: scenariusze ekipy D4 przepięte na żywy serwer;
- `t5.mjs`: nowe ataki `g1` (utknięcie), `g2`/`g2b`/`g4` (praca po oknach i pola w oknach), `g3` (dotyk), `tx`/`tx2` (tekst), `pc`/`pc2`, `perim`/`p3b`;
- `mt.cjs`: test jednostkowy `mergeText` wycięty z trzech wersji designera.

Wyniki: `item1.txt` (t4.mjs: ty6, lk5, lk3, ty1, lk1, lk2, lk4), `scen.txt` (S6a–d), `d4live.txt`, `t5tx.txt`, `t5b.txt`, `p3b.txt`, `p3c.txt`, `g2b.txt`, `g4.txt`, `sess.txt` i `sess{1,2,3}.log/.json`.

Dane testowe do przywrócenia kopią bazy: projekty monitoringu „T5- …” (id od ~205), ich wersje i kopie automatyczne. Kont, sesji ani prawdziwych projektów nie ruszałem.

---

## 1. Zarzuty T4 — przed (T4) / po (T5, po D4), żywy dev

| # | scenariusz | T4 (przed D4) | T5 (po D4) |
|---|---|---|---|
| T4-1 | LK5 ×2 decyzje: okno konfliktu, fokus na przycisku, zaznaczona K3 → Delete, Ctrl+Z, „n” | BŁĄD (K3 usunięta, tryb NVR, po decyzji K3 wraca) | **OK**: 0 zmian, `mode` bez zmian |
| T4-1 | S6d (`scen.mjs`): Ctrl+Z przy oknie | `a4LocalDuringModal:false` (cofnął) | **OK**: `a4LocalDuringModal:true` (nie cofnął), a4 na serwerze |
| T4-1 | `d4 all`: 20 klawiszy (Delete, Backspace, Ctrl+Z/Y/Shift+Z, k s b n m o g l p, strzałki, Ctrl+V, Esc) przy fokusie domyślnym / na przycisku / na body (+Enter/Spacja) | — | **OK ×3**: 0 zmian, tryb i historia bez zmian, okno zostaje |
| T4-1 | zwykły `uiConfirm` „Usunąć kamerę”: skróty bez skutku, Esc zamyka, Enter = Usuń | — | **OK** |
| T4-2 | TY6a (nazwa punktu, „abc def”) / TY6c (nazwa kamery, „ wjazd”) | BŁĄD: spacja wybierała „Wczytaj jego wersję” | **OK**: okno zostaje, fokus na karcie okna |
| T4-2 | LK3 **oryginalny** (`t4.mjs lk3`, klik w `#objInfo`) | BŁĄD: Enter wybrał, „linia2” połknięte | **OK**: `oknoPo:1`, przebieg bez wyjątku → wywrotka z raportu D4 to wada środowiska D4, nie aplikacji |
| T4-2 | LK3b (`d4.mjs`) | — | **OK**: okno zostaje, po „Nadpisz moją” „ linia1” na serwerze |
| T4-2 | `d4 guard`: fokus na karcie; Enter/Spacja < 800 ms i na karcie nic nie robią; Tab → „Nadpisz moją” + Enter wybiera; keyup Spacji bez keydown nic nie robi | — | **OK** |
| T4-6 | TY6b (fokus w nazwie usuniętej kamery, „gkn”) | `mode` = NVR | **OK**: `mode:null` |
| T4-6 | `d4 lost` (sam fokus / pisanie → okno → „Wczytaj jego wersję”) | — | **OK**: toast „…usunęła w międzyczasie inna osoba”, po 1,8 s „k” znów działa |
| T4-4 | TY1 jedna osoba: krótki dopisek | 1,0 s | **1,0 s** (1024 ms), 0 okien, 0 wersji |
| T4-4 | TY1 pisanie ciągłe 20 s | 0 PUT w trakcie | **PUT po 10,5 s** w trakcie, reszta 1,5 s po ostatnim znaku |
| T4-4 | `d4 save` pisanie ciągłe 25 s | — | **PUT po 10,0 s i 20,4 s**, kursor na końcu |
| T4-4 | przypadek `SRV.sync` (TY3) | stoi przez całe pisanie | nie ruszany (D4: świadomie odłożone) — nie zgłaszam ponownie |
| T4-3 | patrz p. 5 | 4 kamery, bez ostrzeżenia | pasek + „Pokaż” |
| — | LK1 (Esc, offline, 401 przy wyborze), LK2 (Tab+Spacja pod nakładką), LK4 (wolny POST kopii) | OK | **OK** |

## 2. Bramka `editLocked()`

### 2a. Czy da się utknąć

| test | wynik |
|---|---|
| G1a: Esc i klik w tło przy oknie konfliktu | okno zostaje (`noDismiss`) — **OK** |
| G1a: klik myszą w „Nadpisz moją” po 313 ms od otwarcia (przed 800 ms) | działa od razu, blokada zdjęta, potem pełna praca — **OK** |
| G1b: odświeżenie przy otwartym oknie konfliktu | po wczytaniu okno „Niezapisane zmiany w tej przeglądarce” (strażnik), „Przywróć” → scalenie → brak martwej blokady, praca działa, strony = serwer — **OK** |
| G1c: „restart backendu” w chwili wyboru: wszystkie `/api` przez 6 s jako zerwane połączenie / 502 / 401 | „Nie udało się odłożyć Twojej wersji…”, a pod nim nakładka (`locked:true`) → „Wczytaj mimo to” → pobrany plik JSON, blokada zdjęta, po powrocie sieci zapis przechodzi, strony = serwer — **OK ×3** |
| LK1/LK2/LK4 (t4.mjs) | **OK** (jak w T4) |

Nie udało się doprowadzić do trwałego utknięcia. Uwaga z kodu (bez zarzutu): `SRV.conflict=true` (`designer.html:5430`) zdejmuje dopiero `srvFinishApply` (`:5504`), a ścieżka między nimi nie ma `try/finally`. Gdyby coś tam rzuciło wyjątek, bramka blokowałaby wszystko aż do odświeżenia, bo od D4 blokuje także kółko i kliki. Wywołać tego nie umiałem: `snapAuto` łapie błędy sieci, a `mergeStates` jest czyste.

### 2b. Normalna praca po zamknięciu okien

| test | wynik |
|---|---|
| G2: nazwa obszaru w oknie: litery, Backspace, polskie znaki, Ctrl+A, Ctrl+Z (natywne cofnięcie w polu działa: „Brama głó”), Enter | **OK**, obszar „Strefa ąę” na serwerze |
| G2: nazwa kabla („Odcinek ż 1”), nowa grupa z menu kontekstowego listy (PPM → „Przenieś do grupy” → „Nowa grupa…” → „Grupa Ł”) | **OK** |
| G2: wersje: nazwa w polu panelu + Enter, „Zmień nazwę” (okno, Ctrl+A, „Zmieniona Ą”, Enter) | **OK** |
| G4: okna planu: skala PDF (Ctrl+A, „1 2x”, Backspace, „50”, Enter → 1250), szerokość planu z obrazu („85,5” → 85.5), kalibracja (Home, Delete, Enter) | **OK**, wartości zwrócone poprawnie |
| po każdym oknie (`workOk`): `k` → tryb kamery, Esc, kółko → zoom, przeciąganie kamery, pisanie w opisie (polskie znaki, Enter = nowa linia) | **OK** po każdym oknie (G1a, G1b, G1c×3, G2×5, G4) |
| eksport/import JSON | nie mają pól w oknie (pobranie pliku / systemowy wybór pliku); REG2 z T4 bez zmian w kodzie |

Uwaga: w G2/G2b przeciąganie kamery raz nie zadziałało tuż po przejściu z zakładki „Wersje” (`afterTabOnly`, bez żadnego okna, `editLocked()=false`), a przy drugiej próbie działało. Nie ma to związku z bramką, bo powtarza się bez okna. Przyczyny nie badałem.

### 2c. Klawiatura i dotyk

| test | wynik |
|---|---|
| okno konfliktu samą klawiaturą: Tab → „Nadpisz moją” → Enter po 800 ms | **OK** (`d4 guard`) |
| myszą od razu (313 ms) | **OK** (G1a) |
| G3 dotyk 820 px: tap „Nadpisz moją” od razu, potem tap w mapę dodaje kamerę | **OK** |
| G3 dotyk 390 px: tap w przycisk okna | **OK**. Tap w mapę nie dodał kamery, bo przy 390 px panel zostawia na mapę pas 54 px (T3-12, znane, nie zgłaszam) |

## 3. Tekst (`mergeText`, `syncMapCaret`)

Metoda (`t5.mjs tx`): A ma wstrzymany zapis (PUT → 503), robi edycję, B robi swoją i zapisuje, A odzyskuje sieć i scala (mine = A, theirs = B). Każda edycja to prawdziwe klawisze w `#objInfo`. Do tego `tx2`: obie osoby piszą naraz, bez blokady zapisu, z pauzami 6 s (scalenie przy fokusie).

| # | przypadek | wynik na serwerze | ocena |
|---|---|---|---|
| TX1 | A usuwa „brama. ”, B wstawia „pilnie ” w tym samym miejscu | „Uwagi: brama. Szlaban.” — bez okna, 0 wersji | **BŁĄD T5-1**: przepadło usunięcie A i dopisek B |
| TX2 | A: Ctrl+A + „Zupełnie nowy tekst A.”, B: „PILNE: ” na początku | „Zupełnie nowy tekst Aobiektu.” — bez okna | **BŁĄD T5-1**: dopisek B zgubiony, w tekście śmieci |
| TX3 | A zamienia „kota” na „psa”, B wstawia „rudego ” przed „kota” | „Ala ma psego kota” — bez okna | **BŁĄD T5-1** |
| TX9 | kontrola, odwrotne role do TX1 (A wstawia, B usuwa) | „Uwagi: pilnie Szlaban.” | OK |
| TX4 | różne miejsca, polskie znaki i emoji (A na końcu „ zażółć 😀”, B na początku „Ąę 🚧 ”) | „Ąę 🚧 Opis bazowy. zażółć 😀” | **OK** |
| TX5 | A usuwa zdanie, B pisze w jego środku | okno „Opis obiektu”, wersja B w „Wersjach” | **OK** (kolizja, nic po cichu) |
| TX6 | obaj dokańczają „Kam” (A „era”, B „ery”) | „Kameryera” — bez okna | NISKA T5-2: rozcięte słowo A |
| TX7 | puste pole, obaj piszą | „Tekst BTekst A” — oba teksty są, sklejone | NISKA T5-2 |
| TX8 | B wkleja ok. 4,6 tys. znaków na początku, A pisze na końcu | całość + „Środek. koniecA” | **OK** |
| TX-żywe 1 | A pisze na końcu, B na początku, po 12 tokenów, pauzy 6 s co 4 | wszystkie 24 tokeny w całości, 0 okien | **OK** (`syncMapCaret` z D4 trzyma kursor) |
| TX-żywe 2 | oboje piszą na końcu, po 8 tokenów, pauzy 6 s | wszystkie 16 tokenów w całości (bloki naprzemienne), 0 okien | **OK** |

Test jednostkowy (`mt.cjs`) daje te same wyniki na designerze po D4, sprzed D4 i sprzed D3. To znaczy, że T5-1 i T5-2 **nie są regresem D4**: wchodzą razem z `mergeText` w fali T2, która nie jest jeszcze w HEAD. D4 zmieniło tylko jeden przypadek (dokańczane słowo przy cudzym dopisku od spacji: „Kamera wjazd1” zmieniło się na „Kamera1 wjazd”, i to jest poprawne).

## 4. Komunikat „Designer działa na komputerze”

| ekran | wynik |
|---|---|
| 1440×900 mysz | brak — **OK** |
| 1024×700 dotyk (tablet poziomo) | raz (warunek „tylko dotyk”) — zgodnie z opisem D4 |
| 820×1180 dotyk / 820×1000 mysz / 390×844 dotyk | raz; „Rozumiem” (tap/klik) zamyka; po odświeżeniu w tej samej karcie brak; nowa karta = nowa sesja → znów raz; podgląd działa (READY, 3 kamery); po zamknięciu mapa przesuwa się dotykiem (CDP touch, PC2) — **OK** |
| osadzenia w aplikacji | designera nie osadza nigdzie żaden `<iframe>`. Karta obiektu otwiera go w nowej karcie (`ObjectMonitoringProjectsSection.tsx:97,192,213`), karta szansy w tej samej karcie z `?back=` (`api.ts:4552`), kalendarz zwykłym linkiem (`LeadRequestEventCard.tsx:24`). Nie ma więc podglądu, który komunikat mógłby zasłonić — **OK** |

Komunikat to zwykłe okno, więc do „Rozumiem” bramka blokuje mapę. Trwa to jedno kliknięcie, raz na kartę, i jest zgodne z decyzją właściciela.

## 5. Ostrzeżenie o perymetrze

| test | wynik |
|---|---|
| P1 / `d4 perim`: scenariusz T4-3 (A i B układają perymetr z100, B bez łączności) | 4 + 4 = 8 kamer, pasek u B „Obszar «Obszar A» ma kamery perymetru z dwóch rozmieszczeń (8 szt.)…”, „Pokaż” zaznacza 8 kamer i przełącza na listę — **OK** |
| P1b: zaraz potem obie osoby pracują dalej (X ma niezapisaną zmianę, Y przesuwa kamerę) → X scala bez kolizji | **pasek znika** — T5-3 |
| P2: A układa perymetr dwa razy świadomie (zastąpienie), B w tym czasie przesuwa kamerę i scala | bez paska, jeden komplet (4) — **OK** |
| P3/p3c: A perymetr z100, B (offline) perymetr z101 | bez paska, oba komplety (4 + 3) — **OK**. Ale u B **okno konfliktu „Ustawienia perymetru (zone)”** — T5-4 |
| p3b: jak P3, ale B najpierw wybiera szablon (zostaje domyślny obszar z100) | wybór szablonu sam układa perymetr na z100 (`autoLay`, `designer.html:7618`), potem B przełącza na z101 i układa → B ma też komplet z100 → pasek „dwa rozmieszczenia”. **Zasadny**: B naprawdę ułożył drugi komplet z100 (UX jednej osoby sprzed fali, nie zarzut) |
| P4: ponowne otwarcie projektu | bez paska — **OK** (brak fałszywego alarmu; ograniczenie „widzi tylko scalający” opisane przez D4) |
| P5: A układa, B po otrzymaniu zmian A układa ponownie ten sam obszar | bez paska, jeden komplet — **OK** |

## 6. Sesje losowe

Te same seedy 1–3 co w T4/D4, 105 akcji na osobę, prawdziwe kliki i klawisze. Akcje pisania: opis z pauzą w środku tokenu (połowa pauz 5,5–9,5 s, czyli scalenie przy fokusie), nazwa obszaru z pauzą, notatka kamery. Zakłócenia u każdej osoby: prawdziwy offline, 401, odświeżenie, zamknięcie karty, zgubiona odpowiedź PUT, pisanie + zamknięcie karty po 300 ms.

| sesja | min | akcji A/B (skuteczne) | pisanie z pauzą (opis/nazwa/notatka) | roszczeń | utrzymane / nadpisane później / odrzucone decyzją (w Wersjach) | **zgubione** | duplikaty / bliźniaki | strony = serwer | okna zasadne / niezasadne | okno w pauzie pisania / fokus zgubiony / skrót odpalony | PAGEERROR | PUT·409 A / B | kopie auto |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 13,0 | 110/109 (110/108) | 19 / 10 / 10 | 220 | 135 / 85 / 0 | **0** | 0 / 0 | tak | 2 / 0 | 0 / 0 / 0 | 0 | 153·32 / 151·31 | 2 |
| 2 | 13,2 | 110/110 (109/110) | 16 / 4 / 9 | 221 | 108 / 112 / 0 | **0** | 0 / 0 | tak | 1 / 0 | 0 / 0 / 0 | 0 | 152·36 / 153·36 | 1 |
| 3 | 12,8 | 108/110 (108/110) | 10 / 1 / 9 | 220 | 114 / 103 / 2 | **0** | 0 / 0 | tak | 4 / 0 (*) | 0 / 0 / 0 | 0 | 143·29 / 147·34 | 4 |

Okna (wszystkie rozstrzygnięte losowo):
- sesja 1: „K4” (położenie), obszar „ZB8529” (nazwa);
- sesja 2: „Cena kabla za metr”;
- sesja 3: kamera „B-6308” (usunięta u B, przesunięta przez A 1,3 s wcześniej), dwa razy „K6” (usunięta u B, notatka A), punkt NVR (położenie).

(*) Harness oznaczył pierwsze okno „K6” (09:26:17,381) jako niezasadne. Sprawdziłem w `sess3.log`: A pisał notatkę K6 z pauzą, a roszczenie zapisuje się dopiero na końcu akcji (17,671), więc 0,3 s PO oknie. Okno jest zasadne, to artefakt znacznika czasu. Drugie okno „K6” 1,7 s później też jest zasadne: notatka A trafiła na serwer już po bazie pierwszej decyzji, więc ponowny zapis B znów trafił na kolizję z tym samym elementem.

Wszystkie sesje szły na żywym backendzie bez restartu: sesje 1+2 równolegle, potem 2+3. Konsola i PAGEERROR: 0 w każdej sesji. Wyniki mieszczą się w przedziale z D4 (0/0/0 zgubionych, okna 1/1/0).

Jedna osoba (TY1 + `d4 save`): 0 okien, 0 wersji, 0×409. Zapis 1,0 s po krótkim dopisku, przy pisaniu ciągłym PUT co ok. 10 s.

---

## Zarzuty

### T5-1 — WYSOKA (nowe w fali T2, przed D4; nie ma go w HEAD, wyjdzie z tym wypchnięciem): scalenie tekstu gubi po cichu tekst obu stron, gdy cudzy dopisek stoi dokładnie na początku mojego usuniętego albo zastąpionego fragmentu

Kroki (`t5.mjs tx`, TX1–TX3, żywy dev; `mt.cjs` jednostkowo):
1. Opis „Uwagi: brama. Szlaban.”. A zaznacza „brama. ” i wciska Delete, ale nie ma jeszcze zapisu (sieć).
2. B stawia kursor za „Uwagi: ” i wpisuje „pilnie ”. Zapis B przechodzi.
3. A odzyskuje sieć i scala. Na serwerze i u obu jest „Uwagi: brama. Szlaban.”: usunięcie A cofnięte, „pilnie ” B zgubione. Okna nie ma, w „Wersjach” 0 kopii.

Inne wyniki:
- TX2 (A zaznacza całość i pisze nowy opis, B dopisuje „PILNE: ” na początku): „Zupełnie nowy tekst Aobiektu.”;
- TX3: „Ala ma psego kota”;
- dotyczy też notatek kamer (`MERGE_TEXT_FIELDS` = info, notes);
- emoji (A zmienia 😀→😁, B wstawia 😃 przed): „a😁😀b”.

Przy odwrotnych rolach (TX9: to ja wstawiam, druga osoba usuwa) wynik jest poprawny, więc trafia się mniej więcej w połowie takich zbiegów.

Przyczyna (`designer.html:5095`): w gałęzi „rozłączne zmiany” kolejność nakładania wybiera `M.a>T.a`. Przy równych początkach (`M.a===T.a`), gdy cudza zmiana jest czystym wstawieniem (`T.a===T.z`), a moja ma zakres (`M.z>M.a`), najpierw wstawia się cudzy tekst. Potem mój zakres wycina się według indeksów sprzed wstawienia, czyli z cudzego tekstu i z niewłaściwego miejsca.

Kierunek: przy `M.a===T.a` najpierw nakładać zmianę z niepustym zakresem, potem wstawienie. Prościej: `const [x,y]=(M.a>T.a||(M.a===T.a&&T.a===T.z))?[M,T]:[T,M];`. Druga możliwość: przy równych początkach i zakresie po jednej stronie zgłaszać kolizję (okno). Dodać przypadki TX1–TX3 i emoji do `test-bughunt-11-d3.ts`.

### T5-2 — NISKA (fala T2, przed D4): dwa dopiski w tym samym miejscu bez spacji sklejają się albo rozcinają słowo, bez okna
- TX6: „Kam” + A „era” ‖ B „ery” daje „Kameryera”.
- TX7: puste pole, „Tekst A” ‖ „Tekst B” daje „Tekst BTekst A”.

Tekst nie ginie, ale słowo A jest rozcięte, a wpisy sklejone. Reguła D4 „dokańczam słowo” obejmuje tylko cudzy dopisek od spacji (`designer.html:5092`).

Kierunek: gdy oba dopiski są w tym samym miejscu i żaden nie zaczyna się od odstępu, zgłosić kolizję (okno) albo wstawić między nie spację/nową linię.

### T5-3 — NISKA (nowe w D4): pasek „dwa rozmieszczenia” znika przy następnym scaleniu u tej samej osoby
Kroki (`t5.mjs perim`, P1b): po scenariuszu T4-3 pasek jest u B. Obie osoby pracują dalej (B ma niezapisaną zmianę, A przesuwa kamerę). B scala bez kolizji i pasek znika, chociaż dublujące się kamery nadal są w projekcie.

`perimTwinsWarn()` przy każdym scaleniu najpierw usuwa stary pasek (`designer.html:5486`), a nowe scalenie nie spełnia już kryterium „dodane po obu stronach względem bazy” (`:5472–5483`). Przy wspólnej pracy pasek żyje więc tyle, co jedno scalenie, często kilka sekund.

Kierunek: nie zdejmować paska przy scaleniu, które go nie wykrywa. Zdejmować tylko przez „×”, ponowne „Ułóż perymetr” na tym obszarze albo gdy kamer z listy już nie ma.

### T5-4 — NISKA (stan sprzed D4, analogia do T3-8): okno konfliktu „Ustawienia perymetru (zone)”, gdy dwie osoby wybierają różne obszary w panelu perymetru
Kroki (`t5.mjs p3b`, wariant `p3c`): A układa perymetr na z100, a B (bez łączności) na z101. Po powrocie B dostaje okno „…zmieniliście te same miejsca projektu: Ustawienia perymetru (zone)”. Prawdziwej kolizji nie ma: kamery są w różnych obszarach i po „Nadpisz moją” oba komplety są na serwerze. Kolidował tylko wybór w liście panelu (`perim` w `MERGE_SCALAR`, `designer.html:5100`, zapisywany przez `readPerimSel()` + `save()` w `:7617–7619`).

Kierunek: traktować `perim` jak „Warstwy” po T3-8, czyli pole po polu wygrywa ostatni zapis, bez okna.

### T5-5 — NISKA (uwaga, stan sprzed D4): nazwa pliku awaryjnej kopii JSON ma czas UTC
G1c: „Wczytaj mimo to” o 10:09 czasu lokalnego pobiera `monitoring-t5-g1c-abort-moja-wersja-2026-11-27-09-09.json`. To ta sama rodzina co T4-7 (czas UTC w „Wersjach”, odłożone). Zgłaszam tylko po to, żeby poprawić oba miejsca razem.

---

## Co działa (bez zastrzeżeń)
- T4-1, T4-2, T4-4 (zapis przy ciągłym pisaniu) i T4-6 naprawione, potwierdzone na żywym dev oryginalnymi scenariuszami T4 i scenariuszami D4.
- Bramka: nie da się utknąć (Esc, tło, odświeżenie, zerwane połączenie/502/401 przez 6 s w chwili wyboru). Po zamknięciu każdego okna działają skróty, kółko, przeciąganie i pisanie z Enterem w polach panelu. Pola w oknach przyjmują litery, Backspace, Delete, Home, Ctrl+A, Ctrl+Z i Enter (nazwa obszaru, kabla, grupy, wersji, skala PDF, szerokość planu, kalibracja). Okno konfliktu działa samą klawiaturą, myszą od razu i tapnięciem na 820 px.
- Komunikat PC: brak na 1440 px; raz na kartę przy 820 i 390 px; zamykalny; podgląd i przesuwanie mapy działają; designer nie jest nigdzie osadzony w iframe.
- Perymetr: pasek i „Pokaż” w scenariuszu T4-3; brak fałszywego paska przy zastąpieniu, różnych obszarach, kolejnym układaniu i ponownym otwarciu.
- Tekst: różne miejsca, polskie znaki, emoji, długie wklejenie, równoczesne pisanie z pauzami; kursor po D4 (`syncMapCaret`) trzyma się tekstu.
