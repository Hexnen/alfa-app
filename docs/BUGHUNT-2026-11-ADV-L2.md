# Bughunt 2026-11-ADV-L2 — adwersarz na poprawki ekipy L2 (model „zmiany warunków” zlecenia)

Rewir: niezacommitowane poprawki L2 na HEAD 65b5c3b — `src/routes/orders.ts` (`PUT /orders/:id`, `apply-to-object`,
`OrderSnapshot`), `src/lib/lead-offer-choice.ts`, `src/lib/calendar-mutations.ts` (przywracanie zadań próśb) oraz konsumenci
migawki `orders.service_changes`. Nic nie naprawiałem, poniżej są same zarzuty. Znanych ograniczeń z
`BUGHUNT-2026-11-NAPRAWY-2.md` („Czego nie zrobiono” ekip L i L2: zerowanie migawki niewprowadzonego zlecenia, O3 z upływem
`validUntil`, anulowane wprowadzone zlecenie z nowymi warunkami, L11(b), `kind = NULL`) nie zgłaszam.

**Werdykt.** Model L2 jest w rdzeniu spójny: 7 200 losowych sekwencji (50 163 kroki) nie złamało niezmienników (a), (c),
(d), (e), (f), (g) ani (h). Jedyna prawdziwa niespójność stanu to ADV-L2-1 (anulowanie w trakcie korekty). Do tego karta
zlecenia na froncie nie zna `correction`, więc pokazuje inną różnicę niż ta, którą wprowadza „Wprowadź do kartoteki”
(ADV-L2-2). Reszta to zarzuty niskie.

Dowody (scratchpad `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/advl2/`):
- `prop.mts` — test własnościowy (opis niżej), wyniki `prop300.out` (seed 5000), `prop300b.out` (seed 9000), `prop300c.out`
  (seed 20000, więcej operacji). Payload zapisu odtwarza `OrderForm.tsx` 1:1 (`form.mts`: `formData` z wiersza `GET /orders`,
  `objectServices ?? derived`, flagi `objectHas*` z okresów, `status`, puste pola jako `""`/pominięte jak w `JSON.stringify`).
- `t1.mts` (`t1.out`) — ADV-L2-1, ADV-L2-4, karta frontu (ADV-L2-2); `t2.mts` — ADV-L2-3; `t4.mts` (`t4.out`) — wybór oferty;
  `legacy-create.mts` + `legacy-check.mts` (`legacy-check.out`) — migawki ze starego kodu; `reg/` — regresja `advl/*` i `bhl/*`.
- Uruchomienie: `MF_OFFLINE=1 PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/advl2 npx tsx scripts/test-on-copy.ts <skrypt>`;
  test własnościowy: `N=300 SEED=… [TYPES=…] [ONLY_SEED=… VERBOSE=1]`.
- Dane „starego formatu”: trwała kopia bazy, na niej `legacy-create.mts` uruchomiony na worktree **ac87447** i **65b5c3b**
  (`BHL_R=<worktree>`), potem `legacy-check.mts` na bieżącym kodzie. Worktree i kopie usunięte po użyciu.
- `tsc --noEmit` rc=0. `test-bughunt-11-l`, `-r7`, `-r9`, `test-pipeline-faza2-services`, `test-order-mail`, `test-analytics`
  na kopii: wszystkie rc=0.

### Test własnościowy — jak liczony
Rodzaje zlecenia (po 300 sekwencji na rodzaj w każdym z 3 przebiegów, 4–10 kroków): wygrana-rozbudowa (z ręcznym końcem umowy
z arkusza w ~30%, z dzierżawą w ~30%, obiekt z linią GI w ~30%), wygrana jednorazowa (pusta różnica), wygrana na nowy obiekt,
biuro na nowy obiekt, biuro na istniejący obiekt (z/bez kamer, kwoty, długości, z okresami albo `[]`), serwisowe
(„wymiana 2 kamer”), stare `kind = NULL` z pustymi i z niepustymi okresami. Start zmiany: −60…+30 dni.
Operacje: zapis z formularza (notatka, telefon, status), anuluj/odanuluj (PATCH i formularz), kwota, kamery, `cameraCount: null`,
długość umowy, start, dzierżawa (także czyszczenie), usługi (`objectServices` + wideorecepcja/SSWiN albo bez nich), powrót do
dowolnej wcześniejszej wartości, apply (z `confirmEarly`/`confirmReductions`, przy `SNAPSHOT_STALE` w 60% `confirmCurrent`),
ręczne zmiany kartoteki (okres kamer ±, ZDW ±, koniec umowy, dodatkowy okres usługi, pola spoza zlecenia), w przebiegu C też
przepięcie zlecenia na inny obiekt tego płatnika.
Niezmienniki po KAŻDYM kroku: (a) PUT bez zmiany warunków (normalizacja niezależna od kodu) nie zmienia migawki ani `applied_at`,
żaden PUT nie zmienia kartoteki; (b) przycisk „Wprowadź” (warunek z `OrderApplyToObject.tsx`) ⇒ apply ma co wprowadzić;
warunki = ostatnio wprowadzone ⇒ zlecenie wprowadzone; warunki wyraźnie inne (kwota, dzierżawa, więcej kamer niż kartoteka)
⇒ zlecenie „do wprowadzenia”; (c) drugie apply = 409 i zero zmian w zleceniu, obiekcie i okresach; (d) po apply: linie
abonamentu/dzierżawa/koniec = `after` tam, gdzie zmiana ich dotyka, gdzie indziej bez zmian; pola spoza zlecenia i istniejące
okresy nietknięte; bez ręcznego dryfu kartoteka = kwota i dzierżawa zlecenia, zakontraktowane kamery ≥ kamery zlecenia;
(e) `before` stałe, dopóki migawka istnieje; `wonMonthlyGain` = „będzie” − pierwotne „było”; „będzie” = kwota zlecenia;
(f) koniec umowy w migawce ≠ „było” tylko przy zmianie abonamentu albo równy ręcznemu, zawsze równy wyliczonemu albo ręcznemu;
(g) cache flag obiektu = `syncObjectServiceFlags` od zera; (h) brak 5xx.

| przebieg | sekwencje | kroki | złamane | z tego prawdziwe |
|---|---|---|---|---|
| A (seed 5000) | 2400 | 16 567 | 0 | 0 |
| B (seed 9000, częstsze odanulowanie) | 2400 | 16 773 | 4 | 2× ADV-L2-1; 1× ujawniło ADV-L2-3 (fałszywy alarm (b)); 1× błąd harnessu (d) |
| C (seed 20000, + przepięcie obiektu, ręczny koniec/usługa) | 2400 | 16 823 | 3 | 3× ADV-L2-1 |

Na wcześniejszych, odrzuconych wersjach harnessu (24 + 320 sekwencji) wyszły tylko błędy samego harnessu (kamery „na dziś”
zamiast zakontraktowanych przy starcie w przyszłości, ręczny koniec z arkusza przed pierwszym przeliczeniem).

---

## ADV-L2-1 — ŚREDNIA: zmiana warunków anulowanego zlecenia, które czekało na korektę, zostawia martwy przycisk „Wprowadź do kartoteki”
**Zarzut.** Gałąź „zlecenie anulowane” (`src/routes/orders.ts:1190–1193`) zapisuje `correction: null` i nie rusza `applied_at`.
Gdy zlecenie było wprowadzone, potem zmieniono warunki (czeka korekta, `applied_at = NULL`), a potem je anulowano i jeszcze raz
zmieniono warunki, zostaje stan „niewprowadzone i bez korekty”. Po odanulowaniu (PATCH statusu, zapis formularza ze statusem
„nowe” albo „zakończone”):
- karta pokazuje przycisk „Wprowadź do kartoteki” (`kind = zmiana`, migawka, `!appliedAt`, `!empty`);
- apply odpowiada 409 „Zlecenie nie ma zmian do wprowadzenia do kartoteki”;
- zapis notatki niczego nie zmienia. Zlecenie mówi 14 kamer i 650 zł, kartoteka ma 12 i 600 zł, a zlecenie nigdy nie wróci do
  „wprowadzone”. Wyjść da się tylko kolejną zmianą warunków (wtedy korekta liczy się od nowa).
To złamanie niezmiennika (b) i jedyny przypadek, w którym stan zlecenia przeczy sam sobie.

**Dowód.**
- `t1.mts` S1-patch i S1-put, oba warianty identycznie: a apply → b PUT kamery 14 (`corr ["Kamery 12 → 14 (+2)"]`) → c anuluj
  → d PUT kwota 650 (`corr null, appliedAt null`) → e odanuluj (`front: PRZYCISK „Wprowadź”`) → f apply `409 „nie ma zmian”`,
  obiekt `{cam 12, zdw 600}` → g notatka → h apply `409`.
- Test własnościowy B: seed **409147** (biuro na istniejący obiekt) `apply, cams(14), amount(4050), status(completed), amount(4400),
  cancel(patch), rental(30), amount(4050), camsNull, uncancel(put)` i seed **9141** (wygrana) `apply, months(48), manualZdw(-100),
  months(24), cancel(put), amount(1100), cams(18), status("completed")`; w przebiegu C najkrótszy seed **20194** (wygrana) `amount(1050), note, apply, services(wideorecepcja), note, cancel(patch), amount(800), uncancel(patch)`. Odtworzenie:
  `ONLY_SEED=409147 TYPES=off_exist VERBOSE=1 …prop.mts`.

**Kierunek.** Na anulowanym zleceniu liczyć i zapisywać korektę tak samo jak na otwartym (bez zmiany `applied_at`), a stan
wprowadzenia wyliczać dopiero po odanulowaniu. Alternatywa: przy odanulowaniu (PATCH/PUT statusu) przeliczyć korektę.

## ADV-L2-2 — ŚREDNIA: karta zlecenia (front) nie zna `correction`, więc po korekcie pokazuje inną zmianę, inną datę i fałszywe „nie da się drugi raz”
**Zarzut.** Kontrakt L2 mówi: „Gdy `appliedAt == null && correction`, karta »Wprowadź do kartoteki« powinna pokazać
`correction.labels`”. `frontend/src/components/OrderApplyToObject.tsx` jest niezmieniony (nie ma go w `git status`), a
`ServiceChanges` w `frontend/src/lib/api.ts:1215` nie ma pól `applied`/`correction`/`manualEnd`. Po zmianie warunków
wprowadzonego zlecenia karta:
- rysuje tabelę z pierwotnego „było → będzie” (`:132`, `:209`): „Kamery 8 → 16, ZDW 400 → 600”. Apply wprowadza tylko korektę
  „Kamery 12 → 16 (+4)”;
- pisze „Kartoteka obiektu pokazuje jeszcze stan „było”. Zmiany wejdą od 17.10.2026” (`:152`, pierwotne `effectiveDate`), a korekta
  wchodzi od dziś (ADV-L8 załatwiony w backendzie, ale nie na ekranie);
- w oknie potwierdzenia: „kwoty i koniec umowy — jak w kolumnie „po zmianie”… Tego nie da się zrobić drugi raz” (`:185`), a przy
  409 tytuł „Kartoteka zmieniła się od wygranej” (`:181`).
`Orders.tsx` pokazuje już `warnings` z PUT (zmiana równoległej ekipy), więc komunikat „wprowadź zmianę ponownie: Kamery 12 → 16”
trafia do użytkownika. Na karcie zlecenia widzi jednak co innego.

**Dowód.** `t1.mts` S3 (start −40 dni, apply, PUT 16 kamer): `GET /orders/:id` → tabela `before [8,400] → after [16,600]`,
`eff 2026-10-17`; `correction.labels ["Kamery 12 → 16 (+4)"]`, `eff 2026-11-26`; apply → okres `+4` od 2026-11-26.

**Kierunek.** Przed commitem (albo razem z nim) `OrderApplyToObject` ma przy `serviceChanges.applied && !appliedAt` pokazywać
`correction` (tabela `correction.before → after`, data `correction.effectiveDate`, tekst „korekta po wprowadzeniu”), a typ
`ServiceChanges` na froncie ma znać nowe pola.

## ADV-L2-3 — NISKA: „ostatnio wprowadzone” po zmniejszeniu kamer zapisuje mniej kamer, niż ma kartoteka — fantomowa korekta „Kamery 11 → 12”
**Zarzut.** Apply zapisuje `applied.target = snap.after` (`src/routes/orders.ts:665`). Po zmniejszeniu kamer na zleceniu
(13 → 11) korekta trzyma kamery bez zmiany (`fewerCams`, `:1200–1202`), ale następne wprowadzenie (np. samej kwoty) zapisuje
`target.cameraCount = 11`, a kartoteka ma 13 (`state 13`). Kolejna zmiana warunków na 12 kamer liczy korektę od 11:
ostrzeżenie mówi „wprowadź zmianę ponownie: Kamery 11 → 12 (+1); Abonament…”, ale apply dopisuje tylko kwotę (rebase na `state`
13 obcina kamery). Kartoteka jest poprawna, myli tylko komunikat. Front z kontraktem „pokaż `correction.labels`” pokazałby
tę samą fantomową zmianę.

**Dowód.** `t2.mts`: 1 apply (13, 600) → 2 PUT 11 + 650 (`target 13`) → 3 apply (`target 11, state 13`) → 4 PUT 12 + 700:
`warnings ["…: Kamery 11 → 12 (+1); Abonament ZDW 650 zł → 700 zł"]` → 5 apply: `changes ["Abonament ZDW 650 zł → 700 zł"]`, obiekt 13.
W teście własnościowym: seed **409149** (`note, apply, apply, note, services(wideorecepcja), cams(11), apply, cams(12)`).

**Kierunek.** W apply zapisywać jako `target` stan po korekcie (kamery = max(`snap.after`, poprzedni `target`), tak jak liczy
`fewerCams`) albo liczyć etykiety korekty od `rebaseServiceChanges(correction, applied.state)`.

## ADV-L2-4 — NISKA: usunięcie usługi ze zlecenia po wprowadzeniu daje komunikat „warunki wróciły do wprowadzonych”, a migawka gubi wprowadzoną usługę
**Zarzut.** Korekta nie umie usuwać usług (`computeServiceChanges` scala usługi z „było”), więc zlecenie bez wideorecepcji, która
weszła już do kartoteki, daje pustą korektę. W stanie „czeka korekta” PUT przywraca `applied_at` z komunikatem „Warunki zlecenia
wróciły do wprowadzonych do kartoteki” (`src/routes/orders.ts:1230–1235`), choć warunki są inne niż wprowadzone. W stanie
„wprowadzone” nie ma żadnego ostrzeżenia (brak gałęzi dla usuniętej usługi, odpowiednika `fewerCams`). Główne `labels`
(„było → będzie”, karta, KPI) tracą przy tym „Wideorecepcja — nowa”, a okres wideorecepcji z tego zlecenia dalej jest w kartotece.

**Dowód.** `t1.mts` S2: b apply (`wideorecepcja` + 4 kamery) → c PUT 14 (korekta czeka) → d PUT 12 bez wideorecepcji:
`warnings ["Warunki zlecenia wróciły do wprowadzonych…"]`, `appliedAt SET`, `labels ["Kamery 8 → 12 (+4)", "Abonament…"]`;
e notatka na wprowadzonym: bez ostrzeżeń.

**Kierunek.** Usunięta usługa = komunikat jak przy mniejszej liczbie kamer („zakończ okres w kartotece obiektu”), a `after`
migawki zlecenia ma zachować usługi już wprowadzone (albo jawnie oznaczać, że zlecenie ich już nie obejmuje).

## ADV-L2-5 — NISKA: migawki z v1.25.0 (ac87447) mają koniec umowy „−1 dzień”, a `inferManualEnd` bierze go za ręczny
**Zarzut.** W ac87447 koniec liczył `addMonthsIso` (`start + n mies. − 1 dzień`: 2026-11-26 + 24 → 2028-11-25). Od 65b5c3b liczy
go `contractEndDate` (→ 2028-11-26). `inferManualEnd` (`src/routes/orders.ts:503`) widzi koniec różny od „było” i od wyliczonego,
więc przy pierwszym przeliczeniu zapisuje `manualEnd {2028-11-25, 24, start}`. Skutek: zmiana kwoty przy tej samej długości trzyma
koniec o dzień krótszy niż ten, który policzyłby dziś kod, a zmiana długości liczy już od nowa. Pomyłka o jeden dzień jest
nieszkodliwa, ale stara migawka zaczyna udawać „ręczną poprawkę z arkusza”. W bazie dev (`data/alfa.db`) jest 0 zleceń. Na
produkcji ten przypadek dotyczy tylko zleceń z wygranych założonych na v1.25.0.

**Dowód.** `legacy-check.out`: `ac:win-pending` krok 3 → `manualEnd {"date":"2028-11-25","months":24,…}`, to samo w
`ac:win-applied`, `ac:win-oneoff`, `ac:win-applied-put`. Zlecenia `65:*` → `manualEnd null`.

**Kierunek.** W `inferManualEnd` traktować także `addMonthsIso(eff, months)` jako wyliczony (tolerancja ±1 dzień), albo ignorować
migawki bez `manualEnd` sprzed 65b5c3b.

## ADV-L2-6 — NISKA (stare, nie regresja L2): migawka o nieobiektowym kształcie JSON daje 500, a `applied_at` przy uszkodzonej migawce „przykrywa” nową
**Zarzut.**
- `service_changes` = `[]`, `{}`, `"x"` albo `{"before":{},"after":{}}`: `GET /orders/:id` 500 (`src/routes/orders.ts:371–373`
  czyta `serviceChanges.after.monthlyZdw` bez sprawdzenia kształtu). PUT z warunkami i apply też dają 500 (`snap.after`,
  `snap.before.services`). `parseServiceChanges` przepuszcza każdy poprawny JSON. Ten sam kod GET był na 65b5c3b.
- `applied_at` ustawione przy migawce NULL albo nieczytelnej: PUT warunków liczy nową migawkę gałęzią „nigdy niewprowadzone”
  (`appliedRec` = null), więc `applied_at` zostaje. Karta pokazuje „Wprowadzono” z etykietami, których nikt nie wprowadził, a apply
  odpowiada 409 „wprowadzono już”.
Oba przypadki wymagają uszkodzonych danych. Żaden zapis aplikacji ich nie tworzy (`EMPTY_CHANGES_JSON` żyje tylko w SQL `coalesce`).

**Dowód.** `legacy-check.out`, sekcje `broken:*`: `array`, `empty-object`, `json-string` → `get 500`, PUT `+2` 500, apply 500;
`EMPTY_CHANGES_JSON` → PUT 500, apply 500; `broken+applied` i `null+applied` → po PUT `applied true` z nowymi `labels`,
apply `409 „wprowadzono już”`, obiekt bez zmian.

**Kierunek.** `parseServiceChanges` ma zwracać `null`, gdy wynik nie ma `before`/`after` z `services`. W PUT `cur.appliedAt` bez
czytelnej migawki traktować jak zlecenie wprowadzone ze stanem nieznanym (korekta od kartoteki).

---

## Próbowałem złamać, trzyma
- **Niezmienniki (a), (c), (d), (e), (f), (g), (h)** — 0 naruszeń w 7 200 sekwencjach:
  - zapis z formularza bez zmiany wartości (notatka, telefon, status, ten sam payload, `objectServices` odtworzone z checkboxów,
    `""` vs `null`, liczby jako tekst) nigdy nie ruszył migawki, `applied_at` ani kartoteki;
  - drugie apply zawsze 409 bez zmian. Brak zdublowanych okresów: kamery w kartotece nigdy nie spadły poniżej kamer zlecenia
    i nie przekroczyły sumy wprowadzeń;
  - po apply linie, których zmiana nie dotyka, są nietknięte (także po ręcznej zmianie ZDW, końca umowy i usług przed apply
    i `confirmCurrent`);
  - `before` nigdy nie zmieniło się, dopóki migawka istniała. KPI = „będzie” − pierwotne „było”, a „będzie” = kwota zlecenia;
  - koniec umowy w migawce zawsze był wyliczony albo ręczny i nigdy nie zmienił się bez zmiany abonamentu;
  - cache flag = przeliczenie od zera po każdym kroku.
- **Zgodność wsteczna** (`legacy-check.out`, migawki z ac87447 i 65b5c3b: niewprowadzone, wprowadzone, wprowadzone po
  `confirmCurrent`, z ręcznym końcem, jednorazowe, zmienione starym PUT przed i po wprowadzeniu):
  - odczyt karty, lista i mail → 200;
  - zapis notatki nie zmienia migawki ani `applied_at`;
  - +2 kamery na wprowadzonym → korekta od starego `after` (np. 65b5c3b „wprowadzone, potem stary PUT 16” → korekta
    12 → 18), apply dopisuje tylko korektę, drugie apply 409;
  - KPI bez zmian (400/200/300), pulpit `/leads/stats/pipeline` 200.
  - Zlecenia biura z ac87447 mają `kind = NULL` (znane).
- **Konsumenci migawki poza `orders`:**
  - `order-mail.ts` nie czyta migawki;
  - KPI (`leads.ts:623`, `analytics.ts:1582`) liczy `wonMonthlyGain` z `before`/`after`, które L2 utrzymuje;
  - lista zleceń zwraca surowy tekst migawki;
  - eksporty i win-prefill („Dokończ zlecenie”) nie czytają `orders.service_changes`;
  - na froncie migawkę czyta tylko `OrderApplyToObject` (ADV-L2-2).
- **Wybór oferty** (`t4.out`, 155 kombinacji 1–3 ofert ze statusów szkic / wysłana ważna / wysłana po terminie / odrzucona /
  zaakceptowana, w każdej kolejności):
  - readiness = H1 w 155/155 (to samo zapytanie, sortowanie i `today`);
  - arkusz różni się w 107 przypadkach, wyłącznie wtedy, gdy wybrana oferta nie jest do wygrania: szkic albo po terminie →
    arkusz bez domyślnej, zaakceptowana → najnowsza ważna wysłana. To reguła arkusza sprzed L8;
  - odrzucona nigdy nie jest wybrana;
  - przeterminowana nie blokuje i nie odblokowuje etapu: bramka „oferta” liczy `offersCount`, a „wygrany” bierze z oferty
    tylko fallback długości, kamer i `hasMonthly`.
- **Kalendarz** (`calendar-mutations.ts`):
  - statusy wydarzeń to tylko `planned | confirmed | done | cancelled`, więc warunek ADV-L6 jest zupełny;
  - hak `reopenProjectRequestOfEvent` dla wydarzenia bez prośby kończy się na pustym zapytaniu (zwykłe wydarzenia, serie,
    wystąpienia, handlowe, urlopy bez zmian);
  - `advl/s3-req` rc=0, niezmiennik „≤ 1 prośba pending, ≤ 1 otwarte zadanie” OK. Różnice względem wyników L2 (R3, R8, R11:
    prośba zostaje `pending` po podpięciu projektu) wynikają z K4 równoległej ekipy („założenie projektu NIE zamyka prośby”,
    `monitoring.ts:458`), nie z L2.
- **Regresja** `advl/*` (s2, s2b, s3, s4, s5, s6, s7, s8) i `bhl/*` (s1 `MATRIX=1`, s2, s3-j11, s3b, s4): wszystkie rc=0. Różnice
  względem `l2/*.l2.out`:
  - znaczniki czasu;
  - komunikaty po polsku w `GET /orders/<huge|0>` i bramce etapu (równoległe zmiany);
  - s2 A7–A10/B6: korekta nie zawiera już „Kamery 16 → 12 (−4)”, tylko ostrzeżenie o mniejszej liczbie kamer (poprawka po
    raporcie L2).
  Żaden zarzut ADV-L1–L11 ani L1–L14 się nie odtwarza.

## Nie sprawdzone
- Linie GI/OFI z oferty (sekcje `gi`/`ofi`, `keepLine`) w teście własnościowym. Fikstury mają linię GI tylko w kartotece,
  a wygrane idą bez oferty.
- Dwa zlecenia „zmiana” na tym samym obiekcie przeplatane losowo (sprawdzone tylko ręcznie w kodzie: `SNAPSHOT_STALE` → potwierdzenie).
