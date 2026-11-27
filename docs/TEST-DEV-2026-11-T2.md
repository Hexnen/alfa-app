# Test ryzyka na dev 2026-11-26 — T2: designer we dwoje, pełna ścieżka handlowca, poluzowane bramki

## WERDYKT: BLOKUJE wypchnięcie (4 zarzuty WYSOKIE, bez KRYTYCZNYCH)

Trzy z czterech WYSOKICH dotyczą nowego kodu tej fali: ciche wczytywanie cudzej wersji z K3 i bramki poluzowane 2026-11-27.

1. **T2-1.** Ciche wczytanie cudzej wersji kasuje czynność w toku: rysowany obszar, okno nazwy obszaru, przeciąganie NVR/szlabanu/budki. Strata jest cicha.
2. **T2-2.** Po wyczerpaniu limitu 30 wersji „Wczytaj jego wersję” niczego nie odkłada. Na żywo w sesji 3 przepadło 12 odrzuconych zmian bez kopii.
3. **T2-3.** Toast podpowiada „Ctrl+Z przywraca Twoją”. Ctrl+Z po cichu usuwa wtedy z serwera pracę drugiej osoby, bez okna konfliktu.
4. **T2-4.** Wygrana szansy z samą pinezką zakłada obiekt i zlecenie **bez adresu**. Decyzja z 2026-11-27 wymaga twardo „adres obiektu w arkuszu wygranej”, a arkusz o niego nie prosi.

Co działa: zapisy przy dwóch osobach (0 zgubionych elementów na końcu 3 sesji), zakłócenia sieci i sesji, K1, K2, K4, K5, K7, poluzowane bramki „Kontakt” i „Wizja” oraz regresje D.

Środowisko: HEAD 65b5c3b + niezacommitowane poprawki fali. Dev: front :4000, backend :4001 (`tsx watch`). **Uwaga:** o 23:31 ktoś edytował `src/services/orders.ts`. Backend restartował się 12×, front widział wtedy chwilowe 500 i „fetch failed” (sesja A2, jeden przebieg C). To nie są błędy aplikacji. Patrz sekcja D.

Metoda: jak w raporcie K. Konta `t2-*@example.invalid` założone przez `POST /admin/users` (admin T2 wstawiony do bazy + `createSession`). Playwright headless, Node 22. CDN zablokowany, więc leaflet.js/.css i pdf.js podane lokalnie przez `page.route`. Dla porządku: `leaflet.css` z unpkg ma ten sam hash integrity.

> **Uwaga do raportu K:** harness K nie miał `leaflet.css` (atrapa zwracała pusty plik). Panele Leafleta nie były pozycjonowane, a markery leżały ~2000 px pod mapą. Testy K z przeciąganiem i klikaniem markerów (oraz K9 „tap nie dodał kamery”) mogły przez to być niemiarodajne. W T2 CSS jest prawdziwy.

Skrypty, logi i zrzuty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/t2/`:
- silnik sesji: `eng.mjs`, `acts.mjs`, `sess.mjs`;
- analiza: `ana.mjs`, `conf.mjs`;
- wyścigi: `race.mjs`, `lim.mjs`;
- kopia bogatego projektu: `dup.mjs`;
- B: `b1.mjs`, `b2.mjs`;
- C: `c1.mjs`, `c2.mjs`, `k2.mjs`;
- D: `d1.mjs`;
- wyniki: `wyniki.txt`, `sess{1,2,3}.log/.json`, zrzuty w `shots/`.

Dane testowe (do przywrócenia kopią bazy przez orkiestratora):

| rodzaj | rekordy |
|---|---|
| użytkownicy | 308–315 |
| handlowcy | 97, 98 |
| kontrahenci | 1074 (T2- Klient Designer) + nowi z wygranych C |
| szanse | 49, 55–58, 59–66 |
| projekty | 62 (sesje A), 63 (wyścigi), 64–67 (prośby), 68 (kopia projektu 1) |
| prośby | 7–12 |
| zadania | 6138–6145 |
| oferty | 754–756 |
| zlecenia | ZL-2026-58798, -75211, -96298, -18344 |
| obiekty | 1902–1905 |

Prawdziwych projektów i rekordów T1 nie ruszano. Projekt 1 tylko odczytany do kopii.

---

## A — designer, dwie osoby naraz (handlowiec H + technik T, projekt szansy 62)

Każda sesja: dwa konteksty przeglądarki, ~40 akcji na osobę w nieregularnym rytmie. Odstępy: 60% 0,5–3 s, 25% 3–10 s, 15% 10–30 s. Trzy razy w sesji obie osoby działają w tej samej chwili (bariera).

Akcje (prawdziwe kliknięcia i przeciągnięcia, z `leaflet.css`):
- kamery: dodanie, przesunięcie, usunięcie;
- NVR: dodanie, przesunięcie;
- obszar (4 wierzchołki + nazwa wpisywana z klawiatury);
- kabel (pomiar 3 punkty + nazwa);
- opis obiektu;
- cofnij/ponów, wersja nazwana, plan PNG/JPG, kalibracja.

Zakłócenia w każdej sesji: odświeżenie, zamknięcie i ponowne otwarcie karty, ukrycie karty (visibility) na 8–28 s, bezczynność 25–35 s, offline 10–20 s z 2 akcjami, zgubiona odpowiedź PUT (serwer zapisał, klient dostał timeout), wylogowanie (401) z 2 akcjami i ponowne logowanie.

Rozliczenie: każda akcja to różnica `serialize()` przed i po akcji, w kolejności czasu. Decyzja w oknie konfliktu resetuje oczekiwania do stanu z serwera. To, co decyzja odrzuciła, sprawdzam w odłożonej wersji.

### Tabela

| sesja | min | akcji (H/T) | zgubione na końcu | akcje bez skutku | okna konfliktu | w tym jednoczesne / nieświeża baza¹ | odrzucone decyzją: odzyskiwalne / NIE | żądań/min na osobę (PUT · GET version · GET pełny · razem) |
|---|---|---|---|---|---|---|---|---|
| 1 | 7,6 | 48 (23/25) | **0** | 1 — T rysował obszar, ciche wczytanie skasowało wierzchołki (T2-1) | 11 | 7 / 4 | 16 / 0 | H 3,0·4,6·2,0·12,3 · T 3,3·5,0·1,7·12,4 |
| 2 | 7,8 | 47 (25/22) | **0** | 1 (timeout harnessu podczas restartu backendu) | 10 (11× 409) | 4 / 7 | 17 / 0² | H 3,5·3,8·1,4·11,0 · T 2,8·4,0·1,7·11,1 |
| 3 | 8,0 | 47 (24/23) | **0** | 2 (wersje nazwane: limit 30) | 10 | 4 / 6 | 6 / **12** (T2-2) | H 3,0·4,5·1,8·10,9 · T 3,1·4,3·2,0·12,4 |

¹ „Jednoczesne” = druga osoba zapisała po tym, jak ja zacząłem swoją zmianę. Wtedy obie strony miały niezapisane zmiany i okno jest uzasadnione. „Nieświeża baza” = druga osoba zapisała 3,5–8,2 s przed moją czynnością, a ja w tym czasie nie miałem niczego niezapisanego. Według kryterium testu takie okno jest **nieuzasadnione** (patrz T2-5). Dokładne czasy: `conf.mjs <nr>`.

² Jeden wpis „nieodzyskiwalny” w sesji 2 to artefakt analizy (odczytałem wersję odłożoną drugiej osoby z tej samej minuty). Właściwa wersja ją zawiera.

### Odpowiedzi na pytania (1)–(6)
1. **Stan końcowy:** we wszystkich 3 sesjach serwer zawiera każdą akcję, której decyzja nie odrzuciła świadomie (0 zgubionych). Lokalne stany obu kart są zgodne z serwerem.
2. **Okna konfliktu:** 31 okien na ~23 min pracy dwóch osób, czyli ~1,3/min. 15 było jednoczesnych (uzasadnionych), 17 z nieświeżej bazy (avoidable). 0 okien wynikło z własnego zapisu tej samej osoby: zgubiona odpowiedź PUT nie dała fałszywego 409.
3. **Ciche wczytanie a czynność w toku:** kasuje obszar w trakcie rysowania, nazwę obszaru w oknie i przeciąganie punktu (T2-1). Przeciąganie kamery, wierzchołka obszaru, pomiar kabla, celowanie kamerą i pisanie nazwy kamery są bezpieczne: stan jest od razu „brudny”, więc wychodzi okno albo poprawny zapis.
4. **„Wersje”:** do wyczerpania limitu 30 każda odrzucona zmiana (39) była w odłożonej wersji. Po limicie praca nie jest odkładana (T2-2), a sugerowane Ctrl+Z niszczy pracę drugiej osoby (T2-3).
5. **Polling:** GET /version ~4–5/min na aktywną osobę (bez ruchu 3/min), GET pełny ~2/min, PUT ~3/min. Razem ~11–12 żądań/min na osobę. Serwera nie zalewa.
6. **Konsola:** 1× `PAGEERROR Error: latlngs not passed` (T2-1, wariant R3), poza tym czysto. Zakłócenia bez strat:
   - offline: baner „Brak połączenia”, po powrocie zapis albo uzasadnione okno;
   - 401: baner „Sesja wygasła”, po zalogowaniu zapis sam się wznowił;
   - zamknięcie karty: keepalive;
   - odświeżenie.

### Kopia prawdziwego bogatego projektu (projekt 1 „Aluzyjna 25”, 55 kamer + plan → projekt 68)
- Kopia stanu i planu przez API.
- Otwarcie przez technika: 0 PUT przez 6 s.
- Dodanie 1 kamery, autozapis, odświeżenie.
- Głębokie porównanie stanu sprzed i po: **jedyna różnica to dodana kamera** (poza kadrem i `seq.cam`). Plany 1 → 1. Kopia = oryginał (poza nową kamerą).
- **OK.**

---

## Zarzuty

### T2-1 — WYSOKA: ciche wczytanie cudzej wersji kasuje czynność w toku (obszar, nazwa obszaru, przeciąganie punktu)
Ciche wczytanie z K3 (`srvSilentReload`) uznaje kartę za „czystą”, gdy `serialize()` = ostatni zapis. Trzy czynności nie zmieniają stanu aż do końca:
- rysowanie obszaru: `areaPts` są poza stanem;
- okno nazwy obszaru;
- przeciąganie NVR/szlabanu/budki: `p.lat` zmienia się dopiero na `dragend`.

Sprawdzenie wersji odpala się przy `pointermove`/`keydown`, czyli właśnie w trakcie tych czynności. `loadState()` woła `startArea()` i zdejmuje markery.

Kroki (`race.mjs`, projekt 63, dwie karty):
- **R2.** T klika 2 wierzchołki obszaru, H dodaje kamerę, T rusza myszą ~6 s i klika 2 kolejne, Enter. W połowie `areaN:0`, toast „Wczytano zmiany innej osoby”. **Obszar nie powstaje**, cisza. Zrzut `shots/r2.png`. W sesji A1 zdarzyło się to samo samo z siebie (T: addZone „bez skutku [ciche]”).
- **R3.** T kończy obrys (4 pkt), wpisuje nazwę w oknie, H w tym czasie zapisuje. `PAGEERROR Error: latlngs not passed`, **obszar ginie**. Zrzut `shots/r3.png`.
- **R1** (2/2 powtórzeń). T przeciąga NVR 8 s, H dodaje kamerę. Toast „Wczytano zmiany innej osoby”, **NVR wraca na stare miejsce**, przesunięcie przepada. Zrzuty `shots/r1-0.png`, `r1-1.png`.

Gdzie:
- `frontend/public/monitoring/designer.html:5018-5020` (`srvCleanNow`), `:5039-5059` (`srvSilentReload`), `:5065` (poll na `pointermove`/`keydown`);
- `:5107` (`loadState` → `startArea()`);
- `:2971` (punkt zapisuje pozycję dopiero na `dragend`).

Kierunek: nie wczytywać po cichu, gdy `mode` ≠ null, `areaPts.length` > 0, otwarty jest modal lub trwa przeciąganie markera. Albo odłożyć wczytanie do końca czynności.

### T2-2 — WYSOKA: limit 30 wersji — po jego wyczerpaniu „Wczytaj jego wersję” wyrzuca pracę bez kopii
Każde okno konfliktu dokłada automatyczną wersję („Moja wersja przed wczytaniem cudzej” albo „Wersja innej osoby sprzed nadpisania”). Przy ~1,3 okna/min dwie osoby wyczerpują limit `MAX_SNAPSHOTS_PER_PROJECT = 30` w ~20 minut wspólnej pracy. W projekcie 62 stało się to w sesji 3: 7× `POST /snapshots 400` w logu backendu.

Co się dzieje po limicie:
- **„Wczytaj jego wersję”:** `srvReloadTheirs` cicho łapie błąd (`kept=false`), wczytuje cudzą wersję i pokazuje tylko toast „Wczytano zapisaną wersję (Ctrl+Z przywraca Twoją)”. Brak okna i ostrzeżenia, że wersja nie została odłożona. W sesji 3 przepadło tak **12 zmian** (kamery, NVR, przesunięcia, opis) bez kopii w „Wersjach”.
- **„Nadpisz moją”:** jest poprawne ostrzeżenie „Nie udało się odłożyć tamtej wersji…”.
- Ręczna „Zapisz wersję” dostaje okno „Osiągnięto limit 30 wersji”.

Gdzie: `src/routes/monitoring.ts:1341` i `:1422-1428` (limit), `designer.html:4984-4991` i `:5004` (`srvReloadTheirs`: `catch(e){}` i toast).

Kroki: `lim.mjs`. Przy 30 wersjach T ma 2 niezapisane zmiany, a H zapisuje. Okno → „Wczytaj jego wersję” → `POST /snapshots 400`, toast bez ostrzeżenia, zmiany T znikają. Zrzut `shots/limit-after-load.png`. Log `sess3.log` (wiersze „INNE OKNO … limit 30”).

Kierunek: wersje automatyczne poza limitem albo rotowane (usuwanie najstarszych automatycznych). Przy niepowodzeniu odłożenia — okno jak przy „Nadpisz moją”.

### T2-3 — WYSOKA: Ctrl+Z po „Wczytaj jego wersję” (jak radzi toast) po cichu kasuje pracę drugiej osoby
Kroki (`lim.mjs`, projekt 62):
1. Konflikt.
2. T wybiera „Wczytaj jego wersję”, toast: „(Ctrl+Z przywraca Twoją)”.
3. T: Ctrl+Z.

Wynik:
- zmiany T wracają i zapisują się bez okna (`histApply` → `loadState` → `save`, a baza wersji jest już aktualna);
- **kamera dodana przez H znika z serwera** (`onSrv: []`);
- H po chwili cicho dostaje stan bez swojej kamery.

Ten sam toast (w wariancie „Twoja jest w zakładce Wersje (Ctrl+Z też ją przywraca)”) pojawia się przy każdym „Wczytaj jego wersję”, także poniżej limitu.

Gdzie: `designer.html:5004` (toast) i `:5192-5207` (`histApply` przywraca cały stan sprzed wczytania).

Kierunek: po wczytaniu cudzej wersji nie oferować Ctrl+Z jako odzysku, albo ucinać historię jak w `srvSilentReload` (`histStack=[]`). Odzysk tylko przez „Wersje” z jawnym przywróceniem.

### T2-4 — WYSOKA: wygrana nowej szansy z samą pinezką → obiekt i zlecenie bez adresu (decyzja 2026-11-27 nie egzekwowana)
Kroki (390 px, dotyk, szansa 59 „T2- tel”): nowa szansa z telefonem i pinezką „51.3905, 21.1612”, bez adresu → Kontakt → Wizja → oferta → „Wygrana”.

Arkusz pyta tylko o start usług, e-mail do faktur i e-mail osoby zlecającej. Sekcja „NOWY OBIEKT” jest zwinięta, **bez braków**. Wynik:
- zlecenie ZL-2026-58798;
- obiekt 1902: `address: null`, `city: null`, współrzędne i link są.

Lustrzany przypadek (adres bez pinezki, szansa 66): obiekt 1903 z adresem, bez współrzędnych i linku. Tego decyzja nie wymaga, ale „komplet” (adres + współrzędne) ma tylko szansa z oboma polami.

Gdzie:
- `src/routes/leads.ts:2342-2351` (`WIN_REQUIRED` bez `objectAddress`/`objectCity`) i `:2424`;
- `:2380-2385` (`coveredBySheet.objectPin` gasi brak adresu samą pinezką);
- komentarz w `src/lib/lead-readiness.ts:464-465` twierdzi, że „adres egzekwuje arkusz wygranej (WIN_MISSING: objectAddress)” — to nieprawda.

Dowód: `wyniki.txt` (c-tel-m), zrzuty `shots/c-tel-m-win-sheet*.png`.

### T2-5 — ŚREDNIA: dużo okien konfliktu przy zwykłej pracy we dwoje (~1,3/min), ponad połowa z „nieświeżej bazy”
Sprawdzenie wersji jest dławione do 1/5 s przy ruchu myszy, a poza tym co 20 s. Sprawdzenie odpalone pierwszym ruchem myszy po bezczynności wraca już po kliknięciu, a wtedy karta jest „brudna” i cichego wczytania nie ma. Efekt: 17 z 31 okien powstało, choć druga osoba zapisała 3,5–8,2 s wcześniej, a ja przed swoją czynnością nie miałem niczego niezapisanego.

K3 poprawiło przypadek „tylko oglądam” (0 okien), ale przy realnej pracy we dwoje okno wyskakuje co ~45 s. To również napędza T2-2.

Kierunek: przy 409 bez wcześniejszej zmiany lokalnej (jedna zmiana na świeżo wczytanej, ale nieaktualnej bazie) scalić automatycznie, czyli zastosować różnicę własnej czynności na nowym stanie. Albo sprawdzać wersję tuż przed wysłaniem PUT.

### T2-6 — ŚREDNIA: technik usuwa zadanie prośby → prośba cicho „cancelled”, handlowiec nic nie widzi
Kroki (B3, szansa 57): prośba → technik zakłada projekt i rysuje 2 kamery → usuwa zadanie w kalendarzu.

Wynik:
- prośba ma status `cancelled`;
- na karcie szansy projekt widnieje bez statusu („2 kamery · Otwórz projekt · Zrób ofertę z projektu · Poproś technika o projekt”), bez „w przygotowaniu”, „gotowy” ani informacji, że technik zrezygnował;
- przywrócenie zadania (`POST /calendar/events/:id/restore`) przywraca prośbę jako `pending`, i to dobrze.

Zrzut `shots/b3-h-card.png`.

### T2-7 — ŚREDNIA: zlecenie z wygranej bez abonamentu, choć szansa ma 420 zł/mies. i usługę Kamery
Gdy wybrana oferta ma tylko pozycję zakupową (0 zł/mies.), arkusz nie wymaga abonamentu. Pole „Abonament · domyślnie” jest puste i nie przenosi kwoty z szansy. Zlecenia ZL-2026-58798 i -75211 mają `monthlyAmount: null`. Przy szkicu oferty bez pozycji (B1) to samo pole jest wymagane („uzupełnij”) — niespójnie. Abonament dla zlecenia z kamerami jest prawie zawsze spodziewany.

### T2-8 — NISKA: plan wgrany przez drugą osobę nie pojawia się po cichym wczytaniu
R8: H wgrywa plan PNG i dodaje kamerę. T po cichym wczytaniu widzi kamerę, ale ma 0 planów, przy 1 na serwerze. Plan zobaczy dopiero po odświeżeniu. Kamera stoi na planie, którego T nie widzi. Opisane w K3 jako świadome, ale bez żadnej wskazówki w UI.

### T2-9 — NISKA: drobiazgi UX ścieżek B i C
- Bramka Nowy → Kontakt w arkuszu prosi o **dwa** pola telefonu: „Telefon klienta” i „Telefon albo e-mail: Kasia”. Po wpisaniu pierwszego dalej „brakuje 1”, trzeba przepisać ten sam numer. W oknie „Nowa szansa” jedno pole wypełnia oba. Zrzut `shots/c-none-m-gate-0-sheet.png`.
- Arkusz wygranej żąda tego samego dwa razy:
  - tel: e-mail do faktur + e-mail osoby zlecającej (ta sama osoba);
  - desktop: telefon kontaktu na obiekcie + telefon osoby zlecającej.
  
  To +1 pole. Osoby zlecającej decyzja 2026-11-27 nie wymienia.
- Odmiana „5 słupy/maszty” (ma być „5 słupów/masztów”): `frontend/src/components/sales/LeadProjectSection.tsx:391`.
- Domyślny termin prośby = dziś + 3, czyli 29.11.2026, **niedziela**. W siatce Pon–Pt technika zadanie widać tylko pod „2 wydarzenia w weekend — pokaż”.
- Handlowiec ma „Zrób ofertę z projektu” przy projekcie „w przygotowaniu u technika — 0 kamer”, zanim technik oznaczy gotowe.

---

## B — prośba o projekt po K4 (konto handlowca + technik `technical/kalendarz, technical/projekty`)

| krok | wynik |
|---|---|
| handlowiec: „Poproś technika o projekt” | prośba `pending` + zadanie „Projekt CCTV: …” (przygotowanie) |
| technik: `/technical/kalendarz?event=` | karta prośby w szufladzie, kafelek w kalendarzu. Za 1. razem pusty kalendarz — trafiło na restart backendu |
| „Załóż projekt dla szansy” | designer w nowej karcie. Prośba **nadal `pending`** z `projectId`, zadanie `planned` — **K4 działa** |
| handlowiec | „Projekt w przygotowaniu u technika … w przygotowaniu u technika · 0 kamer” (bez „przygotował”) |
| designer: przycisk w nagłówku | widoczny. Pusty projekt → okno „Pusty projekt” → „Wróć do rysowania” → dalej `pending` |
| 1 kamera → „Oznacz projekt jako gotowy” | bez okna, znacznik „Projekt gotowy — handlowiec go widzi”, prośba `done`, zadanie `done` |
| handlowiec | „Technik przygotował projekt”, **„1 kamera”**, potem „2 kamery”, „5 kamer” (odmiana OK; „słupy/maszty” — T2-9) |
| oferta z projektu | OF/2026/11/006, uwagi „(5 kamer na planie)” — **K5 OK** |
| druga prośba po zamknięciu pierwszej | przycisk dostępny, nowa prośba `pending` i nowe zadanie |
| wygrana | prośba 2 → `cancelled`, jej zadanie → `cancelled`. Zadanie 1 zostaje `done`. **Wygrana zamyka resztę.** Zlecenie ZL-2026-96298: kontakt Ola (osoba TEJ szansy) — **K1 OK** |
| wariant: technik „Wykonane” w kalendarzu zamiast przycisku (B2) | prośba `done`, handlowiec „Technik przygotował projekt · 2 kamery” — OK |
| wariant: technik usuwa zadanie (B3) | prośba `cancelled`, cisza u handlowca (T2-6). Przywrócenie zadania → prośba `pending` |
| wariant: handlowiec „Wycofaj” (B4) | prośba `cancelled`, zadanie `cancelled` (technik widzi „Anulowane · wycofana”), projekt zostaje przy szansie, w designerze nie ma już przycisku „Oznacz…”. Druga prośba po wycofaniu — OK |

Konsola czysta.

## C — pełna ścieżka handlowca z poluzowanymi bramkami

| wariant | Kontakt | Wizja | uwagi |
|---|---|---|---|
| sam telefon + sama pinezka (390 px, dotyk, szansa 59) | **przepuszcza** | **przepuszcza** (brak tylko „typ instalacji”) | bez poziomego scrolla |
| sam e-mail + sam adres (1366 px, szansa 66) | **przepuszcza** | **przepuszcza** (typ instalacji chipem w panelu) | — |
| brak obu (390 px, szansa 64) | **czytelna blokada**: „Telefon lub e-mail klienta”, „Telefon albo e-mail: Kasia” na czerwono, „Zapisz i przenieś (brakuje 2)” | blokada „Pinezka na mapie albo adres obiektu” + „Wskaż na mapie / wklej link” | dwa pola telefonu (T2-9) |

**Arkusz wygranej.** Braki są w jednym miejscu, oznaczone „· uzupełnij” na czerwono, do wpisania na miejscu, bez wychodzenia. Ale:
- adresu obiektu nie żąda (T2-4);
- abonamentu nie przenosi (T2-7).

Zlecenia i obiekty:
- telefon + pinezka → ZL-2026-58798 / obiekt 1902: kontakt Kasia (tej szansy), tel. OK, faktury OK, **adres brak**, współrzędne są;
- e-mail + adres → ZL-2026-75211 / obiekt 1903: adres OK, **współrzędnych brak**, kontakt Kasia z telefonem wpisanym w arkuszu.

**Liczby (dotknięcia / wpisane pola):**

| odcinek | telefon 390 px (tel + pinezka) | desktop 1366 px (e-mail + adres) |
|---|---|---|
| okno „Nowa szansa” | 5 / 7 | 5 / 8 |
| bramki Nowy → Kontakt → Wizja | 5 / 0 | 4 / 0 |
| oferta: start + 1 pozycja z katalogu + wysłanie | ~7 / 1 * | ~7 / 1 * |
| arkusz wygranej | 4 / 2 | 4 / 2 |
| **razem** | **~21 / 10** (było ~30 / 17) | **~20 / 11** |

\* Odcinek oferty wg kroków skryptu. Licznik tego odcinka zginął przy restarcie backendu i nie był ponawiany. Oferta w K miała więcej edycji (ilość, cena, rabat, abonament), więc porównanie z ~30/17 obejmuje tylko wspólne kroki. Bramki zjadają dziś 0 pól: zostały 1–2 tapnięcia „Przejdź” i chip typu instalacji.

Sprawdzenia K:
- **K7:** jeden aktywny przycisk „Wygrana” na karcie (`lead-primary`, a przy szkicu oferty `lead-mark-won`). **OK.**
- **K1:** „Zadzwoń” i pierwszy `tel:` na karcie to osoba tej szansy (600700916; w B1 600200301 mimo 5 kontaktów klienta). Zlecenia mają kontakt szansy. **OK.**
- **K2:** biuro `/orders/formularz`, NIP istniejącego kontrahenta 1074 → „Użyj tego” → 7 kroków → 201 ZL-2026-18344. `payerContractorId` = 1074, kontrahentów z tym NIP-em nadal 1. **OK.** Ostrzeżenie „GI bez kwoty” działa.

## D — regresje wokół

| ekran / czynność | wynik |
|---|---|
| `/handlowy/leady` lejek i lista (1366 i 390) | OK, bez błędów i poziomego scrolla |
| `/handlowy/pulpit` | OK. `stats/pipeline` ×6 (3 różne zakresy × 2 — podwójny efekt dev/StrictMode, bez pętli w 20 s) |
| `/handlowy/kontakty`, `/handlowy/kalendarz`, `/co-nowego` | OK |
| kalendarz techniczny: dodanie (API), usunięcie z menu kontekstowego, „Przywróć” z toastu | OK |
| kalendarz handlowy: to samo | OK |
| „Nowe wydarzenie” — otwarcie okna | nie rozstrzygnięte (harness nie znalazł `[role=dialog]`) |

Log `/tmp/alfa-backend.log` (8186 wierszy, tylko odczyt):
- 3856× 200, 111× 201, **0× 5xx z backendu**;
- 12 restartów `tsx watch` (zmiany w `src/services/orders.ts` od 23:31 — nie T2); w ich trakcie proxy Vite dawało frontowi 500, a designer to przeżył (ponowienia, 0 strat);
- 409: 39× `PUT /monitoring/:id/data` (okna konfliktu A), 15× `apply-to-object` (T1), 1× `lead-requests/:id/done` (PROJECT_EMPTY — oczekiwane);
- 400: 7× `POST /monitoring/62/snapshots` (limit 30 — T2-2), reszta to bramki z testów;
- 401: wylogowania z zakłóceń A;
- pętli żądań brak.

Konsola: jedyny błąd JS to `latlngs not passed` (T2-1). Radix ani inne ostrzeżenia nie wystąpiły na odwiedzonych ekranach.
