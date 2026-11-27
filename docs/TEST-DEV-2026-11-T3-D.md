# Test na dev 2026-11-27 — T3-D: adwersarz designera „we dwoje” po poprawkach T2 (scalanie trójstronne)

## WERDYKT: wstrzymać (2 WYSOKIE, 4 ŚREDNIE; KRYTYCZNYCH brak)

Najważniejsze: w 3 sesjach losowych (538 akcji, wszystkie zakłócenia) scalanie trójstronne **nie zgubiło ani nie zdublowało żadnego elementu** (0 zgubionych, 0 duplikatów id, strony = serwer), duży projekt scala się pole po polu bez skutków ubocznych. Wstrzymuję z dwóch powodów:

1. **T3-4 (WYSOKA)** — auto-numeracja kamer zmienia po cichu kamery drugiej osoby (numer i domyślną nazwę „K<n>”) po każdym usunięciu i po równoczesnym dodaniu kamer. To dziś główne źródło okien konfliktu: 4 z 8 okien w sesjach (sesja 2: 3 z 3) były niezasadne, a każde zmusza do wyboru, który może wyrzucić z projektu prawdziwą edycję drugiej osoby (do „Wersji”).
2. **T3-1 (WYSOKA)** — scalenie w trakcie pisania w „Opisie obiektu” przestawia kursor; dalszy tekst wpada w środek cudzego tekstu i zapisuje się bez ostrzeżenia.

Do tego ŚREDNIE: T3-2 (fokus w polu nazwy w liście ginie, litery odpalają skróty), T3-3 (zmiany zrobione w czasie rozstrzygania konfliktu po cichu znikają), T3-5 (powrót po offline + zamknięciu karty: okno „różni się” dla wszystkiego, bez scalenia — stan sprzed T2), T3-12 (designer na 390 px nieużywalny — stan sprzed T2).

Środowisko: HEAD 65b5c3b + niezacommitowane poprawki T2, żywy dev (front :4000 → backend :4001, `data/alfa.db`). Konta `t2-tech` (A, id 312) i `t2-tech2` (B, id 317), oba `technical/projekty: edit`. Projekty testowe tworzone przez admina T2 (308) z nazwą „T3- …” (id 69–~120). Dane testowe do przywrócenia kopią bazy: projekty monitoringu **69–114** (46 szt., nazwy „T3- …”), ich wersje (50) i plany (kopia planu projektu 1 w projekcie 101, plan testowy S2f usunięty); kont nie zakładano, sesji (tokenów) nie zmieniano. Projekt 1 tylko odczytany (kopia → „T3- KOPIA Aluzyjna 25”). Danych T3S- nie dotykano.

**leaflet.css:** harness NIE podmienia Leafleta — designer ładuje `leaflet.css` i `leaflet.js` z unpkg przez prawdziwy front. Potwierdzone w przeglądarce: arkusz `https://unpkg.com/leaflet@1.9.4/dist/leaflet.css` w `document.styleSheets`, `.leaflet-pane` ma `position:absolute`, kafelki Esri się rysują (zrzut `shots/probe.png`).

Skrypty, logi, zrzuty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/t3d/`
- `lib.mjs` (osoby, sieć, `settle`, porównania pole po polu), `ui.mjs` (akcje UI z weryfikacją KAŻDEGO punktu klikania + akcje programowe tymi samymi funkcjami designera), `scen.mjs` (scenariusze 1–6, 9), `test8.mjs` (duży projekt), `sess.mjs` (sesje losowe), `offl.mjs` (sonda offline);
- wyniki: `scen.txt`, `test8.txt`, `sess.txt`, `sess{1,2,3}.log/.json`, zrzuty `shots/`.

### Uwaga o harnessie (ważne także dla T2)
1. **`context.setOffline(true)` nie odcina żądań, które harness przechwytuje `page.route` i wykonuje `route.fetch()`** — idą z Node, z pominięciem emulacji offline (`offl.mjs`: PUT „offline” dostał 200). Harness T2 (`t2/eng.mjs`, `ft2/h/dz.mjs`) miał ten sam układ, więc jego „offline 10–20 s” prawdopodobnie **wcale nie był offline**. W T3 offline = jawne `abort('internetdisconnected')` w trasie + `setOffline` (zdarzenia `online/offline`). Pierwszy przebieg S4g (błędnie zielony) odrzucony.
2. Freespot sprawdza teraz WSZYSTKIE punkty czynności (kamera 2 pkt, obszar 4 pkt, kabel 3 pkt) i omija przyciski/etykiety/kontrolki; każda akcja jest liczona jako „bez skutku”, gdy nie zmieniła stanu strony.
3. Pierwszy przebieg S1 liczył okna nazwy obszaru/kabla jako okna konfliktu (BŁĄD w `scen.txt` dla S1.0–S1.2) — to wada harnessu; sama treść (`expectFail: []`, serwer = obie strony) była zielona; po poprawce filtra zielony (`s1b.out`).

---

## Wyniki wg punktów zlecenia

| # | sprawdzenie | wynik |
|---|---|---|
| 1 | A: 2 kamery (UI) ‖ B: kabel + obszar + szlaban + dopisek opisu (UI), 3 powtórzenia; A i B równocześnie kamera + dopisek na końcu opisu + obszar | **OK** — wszystko u obu i na serwerze, 0 duplikatów id, 0 okien, numery i nazwy kamer unikalne (renumeracja) |
| 2a | ten sam element, różne pola: K1 pozycja (A) / nazwa (B); NVR nazwa / pozycja; obszar nazwa / wierzchołek | **OK** — scalone po polach, bez okna |
| 2b | ten sam element, to samo pole (obie przesuwają K2) | **OK** — okno wymienia tylko „Kamera K2 (położenie)”, niekolidująca kamera B zostaje; obie decyzje działają, przegrana strona jest w „Wersjach” (sprawdzona treść kopii) |
| 2c | A usuwa kamerę, B ją edytuje | **OK** — okno „zmieniony u Ciebie, usunięty u drugiej osoby”; „Nadpisz moją” przywraca kamerę bez duplikatu, „Wczytaj jego” ją usuwa; notatka B na innej kamerze zostaje |
| 2d | B usuwa NVR, A go przesuwa; B usuwa obszar, A dokłada do niego kamerę perymetru; B usuwa grupę, A przypisuje do niej kamerę | okno o NVR — OK; grupa — OK (martwe `group` czyszczone w `loadState`); **perymetr — wiszące `perimeterZone` (T3-6)**. PAGEERROR: 0 |
| 2e | ustawienia: cena/m po obu stronach, zapas (A), auto-numeracja (B) | **OK** — okno tylko o „Cena kabla za metr”, reszta scalona |
| 2f | A usuwa plan, B go w tym czasie kalibruje | plan nie wraca na serwer (OK), „Ponów” nie wskrzesza (OK); B dostaje „Plan nie istnieje … ponów w zakładce Plany” (mylące, ponawianie zawsze 404) i pytanie „Przesunąć elementy z planem?” dla planu, którego już nie ma (T3-9) |
| 2g | A przełącza warstwę „Analityka”, B „Widoczność” | **okno „Warstwy”** — kolizja na różnych kluczach (T3-8) |
| 3a | A odwraca kolejność obszarów ‖ B dodaje obszar | **OK** — kolejność A + nowy obszar |
| 3b | A dodaje wierzchołek, B przesuwa INNY wierzchołek tego samego obszaru | okno „Obszar (kształt)” — `pts` to jedno pole (T3-10) |
| 3c | A zmienia kolejność kamer (renumeracja) ‖ B dodaje kamerę | **OK**, numery i nazwy unikalne |
| 4a | B zapisuje, gdy A rysuje obszar (2 pkt, 6 s ruchu myszy) | **OK** — obszar 4 pkt + kamera B |
| 4b | okno nazwy obszaru otwarte u A, B robi 2 zmiany, A pisze dalej | **OK** |
| 4c | A przeciąga NVR 8 s, B dodaje kamerę | **OK** |
| 4d | A pisze w „Opisie obiektu”, pauza 9 s, B dopisuje na początku, A pisze dalej | **BŁĄD — tekst A wpada w środek cudzego słowa (T3-1)** |
| 4e | A wpisuje nazwę obszaru w liście, pauza 6 s, B dodaje kamerę, A pisze dalej | **BŁĄD — fokus ginie, dalsze litery odpalają skróty (T3-2)** |
| 4f | A: niezapisana zmiana + okno nazwy otwarte 2 min; B: 10 zmian co 11 s | **OK** — po zamknięciu okna wszystko u obu |
| 4g | A offline: 2 zmiany; B: 2 zmiany; A zamyka kartę i wraca | **okno „różni się” dla wszystkiego, bez scalenia — jedna strona wylatuje do „Wersji” (T3-5)** |
| 5a | 3 ręczne + 23 automatyczne | **OK** — ręczne zostają, automatycznych 20; **ale ręczna wersja nazwana jak kopia automatyczna jest rotowana (T3-7)** |
| 5b | kopii nie da się zapisać (POST 500) | **OK** — okno „Nie udało się odłożyć…”, „Wczytaj mimo to” pobiera JSON |
| 5c | A przywraca wersję, B ma niezapisane (kamera, notatka, nazwa K1) | **OK** — zmiany B zostają; okno tylko o nazwie K1 (przywrócenie ją cofnęło — zasadne) |
| 5d | odkładanie kopii trwa (5 s), B w tym czasie klika kamerę | **BŁĄD — kamera znika bez śladu (T3-3)** |
| 6a | Ctrl+Z po scaleniu | **OK** — nie usuwa pracy B; własnej akcji sprzed scalenia nie da się cofnąć (historia od nowa — T3-11) |
| 6b | Ctrl+Z / Ctrl+Y akcji po scaleniu | **OK** |
| 6c | A dodaje kamerę, B dodaje kamerę, A Ctrl+Z zanim pozna zapis B | **niezasadne okno „K8 usunięty u Ciebie, zmieniony u drugiej osoby” — renumeracja B przepisała kamerę A (T3-4)** |
| 6d | Ctrl+Z przy otwartym oknie konfliktu | cofnięcie działa lokalnie, a po decyzji po cichu znika (część T3-3) |
| 7 | 3 sesje losowe ≥ 85 akcji na osobę z zakłóceniami | patrz tabela niżej |
| 8 | kopia projektu 1 (55 kamer, 6 punktów, 3 obszary, 4 grupy, 1 plan), dwie osoby, scalenie bez kolizji | **OK** — otwarcie 0 PUT; po scaleniu różnice JSON pole po polu tylko: K6 pozycja (A) + nazwa (B), notatka K31 (A), nowa kamera B, dopisek opisu, `seq.cam`; kolejność wszystkich tablic zachowana, zestaw kluczy ten sam, plan pole po polu bez zmian; strony = serwer |
| 9 | widok mapy; jedna osoba; telefon 390 px | przesunięcie/zoom: 0 PUT (OK); jedna osoba 14 akcji + Ctrl+Z/Y + 25 s: 0 okien, 0 wersji, 0×409 (OK); przełącznik warstwy = PUT (zmiana treści, T3-8); **390 px: panel boczny zasłania mapę, tap nie trafia w mapę, poziomy scroll 52 px (T3-12, stan sprzed)** |

### 7 — sesje losowe

Dwie osoby (A, B) na świeżym projekcie z 4 kamerami, NVR, szlabanem, kablem i 2 obszarami. Akcje prawdziwymi kliknięciami: kamera (2 kliki), punkt, obszar (4 kliki + nazwa z klawiatury), kabel (3 kliki + nazwa), przeciągnięcie kamery/punktu, usunięcie kamery (zaznacz + Delete), nazwa kamery w `#fName`, nazwa obszaru w liście, dopisek w opisie (na końcu albo na początku), cena za metr, Ctrl+Z, Ctrl+Y. Odstępy 0,5–18 s. Zakłócenia u każdej osoby: offline (prawdziwe odcięcie) z 2 akcjami, 401 z 2 akcjami, odświeżenie, zamknięcie karty i powrót, zgubiona odpowiedź PUT. Okna konfliktu rozstrzygane losowo.

Każda akcja jest sprawdzana: różnica stanu strony przed/po akcji, zawężona do celu akcji, daje „roszczenie” (dodany/usunięty element, pole z wartością, dopisek tekstu). Na końcu każde roszczenie, którego nikt później nie ruszył, musi być na serwerze; jeśli nie jest — szukam go w wersjach (odrzucone decyzją, odzyskiwalne) albo liczę jako zgubione. Duplikaty: te same id i „bliźniaki” (identyczna treść pod innym id). Okno jest „zasadne”, gdy obie osoby miały roszczenie na kolidującym elemencie w ciągu 90 s przed oknem (kolizje z `mergeStates` przechwycone w stronie).

| sesja | min | akcji A/B (skuteczne) | roszczeń | utrzymane / nadpisane później / odrzucone decyzją (w Wersjach) | **zgubione** | duplikaty | strony = serwer | okna: zasadne / niezasadne | PAGEERROR / konsola | PUT · 409 · GET /version · GET pełny (A / B) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 8,9 | 90/90 (74/73)¹ | 147 | 59 / 88 / 0 | **0** | 0 | tak | 3 / 1 (T3-4) | 0 / 0 | 98·21·61·53 / 93·20·62·57 |
| 2 | 9,2 | 88/90 (88/89) | 177 | 92 / 85 / 0 | **0** | 0 | tak | 0 / 3 (T3-4) | 0 / 0 | 112·26·74·56 / 115·29·69·60 |
| 3 | 8,7 | 90/90 (90/90) | 180 | 100 / 79 / 1 | **0** | 0 | tak | 1 / 0 | 0 / 0 | 115·28·69·63 / 124·38·67·72 |

¹ Sesja 1: 33 akcje „bez skutku” to „brak wolnego miejsca” — mapa zapełniła się stożkami kamer, a harness nie przesuwał mapy (poprawione przed sesjami 2–3: przesunięcie kadru, gdy nie ma miejsca). To wada harnessu, nie designera.

Wnioski: 0 zgubionych i 0 duplikatów przy wszystkich zakłóceniach; 409 jest dużo (~3/min na osobę), ale każde kończy się cichym scaleniem — okna tylko 8 na ~27 min pracy dwóch osób (T2: 31 na ~23 min). Okna niezasadne pochodzą wyłącznie z T3-4. Kopie automatyczne: 4 / 3 / 1, żadne „Nie udało się odłożyć”. W trakcie sesji 3 backend zrestartował się raz (03:15:20 UTC, zmiana `src/lib/lead-readiness.ts` przez inną ekipę) — sesja przeszła bez strat; żaden zarzut nie pochodzi z tego okresu (scenariusze 1–6, 8, 9 wykonano wcześniej przy jednym starcie backendu, log `/tmp/alfa-backend.log` wiersz 8).

---

## Zarzuty

### T3-1 — WYSOKA (regres po T2): scalenie podczas pisania w „Opisie obiektu” przestawia kursor — dalszy tekst wpada w środek cudzego tekstu
Kroki (`scen.mjs s4d`, projekt „T3- S4d …”): A klika na końcu opisu i pisze „ alfa”. B dopisuje na początku „B-LINIA. ”. A przez 9 s nie naciska klawisza (rusza myszą) → scalenie (`mergeText` poprawnie łączy oba teksty). A pisze dalej „ beta”.
Wynik na serwerze: `"B-LINIA. Opis startowy.\nLinia 2.\nLini betaa 3. alfa"` — tekst A wylądował 9 znaków wcześniej, w środku słowa „Linia”. Nic nie ostrzega; zapis idzie automatycznie.
Przyczyna: `designer.html:5090` (`syncCaptureUi`) zapamiętuje `selectionStart/End` jako liczby, `:5099` (`syncRestoreUi`) przywraca je bez przesunięcia o długość tekstu wstawionego PRZED kursorem przez drugą osobę. Dotyczy każdego pola z id (opis, notatki kamery `fNotes`, nazwa `fName`).
Przed T2 karta z niezapisanym pisaniem dostawała okno, a ciche wczytanie było tylko przy „czystej” karcie — przestawienie kursora w trakcie pisania to nowe zachowanie T2.
Kierunek: przy przywracaniu kursora przeliczyć pozycję przez różnicę (prefiks wspólny przed kursorem) albo nie scalać pola, które ma fokus i niezatwierdzony tekst.

### T3-2 — ŚREDNIA (regres po T2): scalenie podczas wpisywania nazwy obszaru/punktu/grupy w liście zdejmuje fokus — dalsze litery stają się skrótami
Kroki (`s4e`): zakładka Obszary, A wpisuje w polu nazwy „ X”, 6 s pauzy (mysz), B dodaje kamerę → scalenie przebudowuje listę. A pisze „Ygkn” i Enter.
Wynik: nazwa zostaje „Obszar A X” (reszta przepada), a litery uruchamiają skróty: `g` — obszar główny, `k` — kamera, `n` — tryb „Punkt NVR” (stan końcowy `mode: "pt:nvr"`); następny klik na mapie postawi NVR.
Przyczyna: `designer.html:5090` łapie fokus tylko dla elementu z `id`; pola w listach nie mają id (`:3161` obszary, `:2995` punkty, `:2882` grupy) i są tworzone na nowo w `refreshZones/refreshPoints`; globalne skróty `:4508`.
Kierunek: odraczać scalenie, gdy fokus jest w polu edycji (nie tylko 1,5 s po klawiszu), albo przywracać fokus po `data-` kluczu elementu.

### T3-3 — ŚREDNIA (regres po T2): zmiany zrobione w czasie rozstrzygania konfliktu po cichu znikają
Kroki (`s5d`): kolizja u B → B wybiera „Wczytaj jego wersję”. Odkładanie kopii (`POST /snapshots`) trwa 5 s (opóźnienie w trasie testu, odpowiada wolnej sieci). Okno już zamknięte, flagi: `busy:""`, `modal:false` — interfejs w pełni klikalny. B stawia kamerę (2 kliki, kamera powstaje). Po zapisie kopii kamera **znika**, nie ma jej na serwerze ani w żadnej wersji.
Wariant `s6d`: przy otwartym oknie konfliktu klawiatura działa (Ctrl+Z, Delete na zaznaczonej kamerze) — Ctrl+Z cofa lokalnie, po decyzji wynik jest liczony ze stanu sprzed okna i cofnięcie przepada.
Przyczyna: `designer.html:5148` `mineFull=serialize()` zrobione PRZED `await uiModal` (`:5178`) i `await snapAuto` (`:5188`); `:5203` `syncLoadMerged(res.state, mineFull)` nadpisuje wszystko, co powstało w tym czasie. Skróty `:4508` i `:5407` nie sprawdzają otwartego okna.
Przy szybkiej sieci okno czasowe to dziesiątki ms, ale na telefonie/słabym łączu — sekundy. Kierunek: blokada interfejsu do końca `srvApplyRemote` (np. nakładka) albo ponowne `serialize()` i trójstronne scalenie po każdym `await`.

### T3-4 — WYSOKA (regres po T2): auto-numeracja po równoczesnym dodaniu kamer przepisuje kamerę drugiej osoby → niezasadne okna
Kroki (`s6`, część S6c): A dodaje kamerę (K7, zapisana). B — jeszcze bez wiedzy o niej — dodaje swoją (też K7). Scalenie u B: `syncLoadMerged` widzi dwa numery 7 i woła `renumberCameras()`, które zmienia kamerę **A** na „K8” (`num` i domyślna `name`) i zapisuje. A robi Ctrl+Z swojej kamery → okno „Kamera K8 (usunięty u Ciebie, zmieniony u drugiej osoby)”, choć B tej kamery nie ruszał.
To samo grozi przy każdej późniejszej edycji nazwy albo usunięciu tej kamery przez A (kolizja na `name`/usunięcie). W sesjach losowych to samo zjawisko dało **wszystkie 4 niezasadne okna** (sesja 1: 1 z 4, sesja 2: 3 z 3). Prześledzone ręcznie w `sess2.log`: 03:03:06 A usuwa kamerę → `delCam` → `renumberCameras` zmienia domyślną nazwę kamery c1002, którą B 2 s wcześniej nazwał → okno „K2 (nazwa)” u A, A wybiera „Nadpisz moją” → **nazwa nadana przez B wylatuje z projektu** (jest tylko w „Wersjach”); 03:05:00 B usuwa swoją kamerę, a renumeracja u A zmieniła jej `num` → okno „usunięty u Ciebie, zmieniony u drugiej osoby”. Także `delCam` (`:2561`) renumeruje wszystkie kamery, więc każde usunięcie kamery przy włączonej auto-numeracji „dotyka” cudzych kamer.
Przyczyna: `designer.html:5105` (renumeracja w scaleniu) + `:2566–2573` (`renumberCameras` zmienia domyślne nazwy i woła `save()`); `mergeStates :5060` zwalnia z kolizji tylko `num`, nie `name` zmienioną przez renumerację.
Kierunek: przy kolizji numerów przenumerować tylko kamery „moje” (dodane po bazie) albo traktować domyślne nazwy `K<num>` jak pochodną `num`.

### T3-5 — ŚREDNIA (stan sprzed T2, niepoprawiony): po zamknięciu karty z niezapisaną pracą (offline/401) powrót daje okno „różni się” dla WSZYSTKIEGO — bez scalenia
Kroki (`s4g`, prawdziwe odcięcie sieci): A offline przesuwa K1 i dodaje kamerę; B dodaje kamerę i zmienia nazwę K3 (zapisane). A zamyka kartę (keepalive nie przechodzi), wraca online, otwiera projekt → „Niezapisane zmiany w tej przeglądarce” → „Przywróć moje zmiany” → okno „Kopia Twoich zmian powstała na starszej wersji… Różnice: Kamera „K1” (różni się); „K3” (różni się); „K4” (różni się); „K4” (różni się)”.
- „Nadpisz moją” → kamera i nazwa B **znikają z projektu** (są tylko w „Wersjach”);
- „Wczytaj jego wersję” → obie zmiany A znikają z projektu (w „Wersjach”).
Żadna z tych zmian nie kolidowała. Dwie różne kamery mają w oknie tę samą etykietę „K4”.
Przyczyna: kopia „niezapisane” trzyma tylko `base` = znacznik wersji, nie treść bazy (`designer.html:4865`), więc `offerPendingRestore` ustawia `SRV.noBase=true` (`:6459`) i `mergeStates` bez bazy uznaje każdą różnicę za kolizję (`:4993–4997`, `:5068`). Nic nie ginie po cichu, ale obietnica „reszta połączy się sama” tu nie działa, a po jednej stronie trzeba ręcznie odtwarzać z „Wersji”.
Kierunek: zapisywać w kopii `lastSrv` (treść bazy) i scalać trójstronnie.

### T3-6 — NISKA (regres po T2): scalenie nie pilnuje odwołań — kamera perymetru z martwym `perimeterZone`
Kroki (`s2d`): B usuwa obszar „Obszar B” (razem z jego kamerą perymetru — tak działa `deleteZone`), A równocześnie dodaje do niego kamerę perymetru. Po scaleniu: obszaru nie ma, kamera A zostaje z `perimeterZone: "z101"` (na serwerze). Komentarz przy `deleteZone` (`designer.html:3136–3139`) mówi wprost, że takich kamer nie da się potem zbiorczo usunąć. Grupy kamer są samonaprawiane (`:5301`), perymetr nie.
Przyczyna: `mergeStates :5040–5073` scala kolekcje niezależnie. Kierunek: po scaleniu czyścić `perimeterZone` do nieistniejących obszarów (jak `group`) albo traktować to jako kolizję.

### T3-7 — NISKA: rotacja kopii automatycznych kasuje wersję RĘCZNĄ, jeśli jej nazwa zaczyna się od prefiksu kopii
Kroki (`s5a`): ręczna wersja „Moja wersja przed scaleniem — WAŻNA, nie kasować” (POST bez `auto`), potem 23 kopie automatyczne → ręcznej wersji nie ma. Lista pokazuje ją też jako „kopia automatyczna”.
Przyczyna: `src/routes/monitoring.ts:1440` (`autoRows` po samej nazwie), `:1453` (rotacja z `autoRows`), `:1375` (`auto` w liście po nazwie). Kierunek: znacznik w bazie albo przynajmniej odrzucać ręczne nazwy z tymi prefiksami.

### T3-8 — NISKA: przełączniki warstw to zmiana projektu i kolidują na różnych kluczach
„Analityka/Widoczność/Martwa strefa” zapisują `layerToggles` (PUT, nowa wersja dla drugiej osoby). A wyłącza „Analitykę”, B „Widoczność” → okno „Warstwy” + kopia automatyczna (`s2g`). Przyczyna: `layerToggles` scalane jako jedno pole (`designer.html:5011`, `:5079`). Kierunek: scalać obiekt po kluczach albo uznać warstwy za widok (`VIEW_KEYS :4765` + lustro w `src/lib/monitoring-state.ts`).

### T3-9 — NISKA: kalibracja planu, który druga osoba właśnie usunęła
B kalibruje plan, A go usuwa (`s2f`). B dostaje „Nie udało się zapisać zmian planu… Plan nie istnieje… ponów w zakładce Plany” — „Ponów” zawsze kończy się 404; plan wisi u B jako „niezapisany” do odświeżenia. Pod spodem pytanie „Przesunąć elementy z planem?” dla planu, którego już nie ma (zgoda przesuwa kamery, punkty, kable i obszary). Danych na serwerze nic nie psuje, plan nie wraca. `designer.html:4369–4381` (`debouncePut`), `:4361` (`ovFail`).

### T3-10 — NISKA: kształt obszaru to jedno pole — dwie osoby ruszające RÓŻNE wierzchołki tego samego obszaru dostają okno
`s3b`: okno „Obszar „Obszar A” (kształt)”. Danych nie traci (przegrana strona w „Wersjach”). `designer.html:5056–5062`. W UI dodawać wierzchołków się nie da (tylko przeciągać), więc w praktyce rzadkie.

### T3-11 — NISKA (świadome w T2): po każdym scaleniu historia cofania zaczyna się od nowa
Przy pracy we dwoje scalenie przychodzi co kilkadziesiąt sekund, więc Ctrl+Z praktycznie nie sięga dalej niż ostatnie scalenie; własnej akcji sprzed scalenia nie da się cofnąć (`s6a`: `undo` wyłączone). Bezpieczne (nie kasuje cudzej pracy), ale warto o tym powiedzieć w UI. `designer.html:5216`.

### T3-12 — ŚREDNIA (stan sprzed T2, nie regres): designer na telefonie 390 px nie nadaje się do edycji
Panel boczny zajmuje ~85% szerokości, mapy widać pas ~55 px zasłonięty kontrolkami zoomu; tap „Kamera” + 2 tapnięcia trafiają w panel (kamera nie powstaje); poziomy scroll 52 px. Zrzuty `shots/s9m-0.png`, `s9m-1.png`. HEAD nie ma żadnych reguł `@media (max-width…)` poza ukrywaniem `kbd` — to nie regres. Edycja z komputera drugiej osoby i scalenie z kontekstem „telefonowym” działa.

---

## Co działa (bez zastrzeżeń)
- Scalanie bez kolizji wszystkich kolekcji (kamery, punkty, kable, obszary, grupy), tekstu opisu (dopiski w różnych i w tym samym miejscu), ustawień skalarnych; 0 duplikatów id we wszystkich testach i sesjach.
- Okno tylko dla rzeczywistych kolizji tego samego pola; obie decyzje + kopia przegranej w „Wersjach”, awaria kopii → okno + plik JSON.
- Odraczanie (T2-1): rysowanie obszaru, okno nazwy (także 2 minuty, 10 cudzych zmian), przeciąganie NVR — nic nie ginie.
- Rotacja: 20 automatycznych, ręczne nietknięte (poza T3-7).
- Ctrl+Z po scaleniu nie kasuje cudzej pracy (T2-3 naprawione); Ctrl+Z zanim karta pozna cudzy zapis daje poprawne scalenie (poza niezasadnym oknem z T3-4).
- Duży projekt (55 kamer + plan): scalenie zmienia tylko zmienione pola.
- Jedna osoba: 0 okien, 0 wersji, 0×409, widok mapy = 0 PUT.
