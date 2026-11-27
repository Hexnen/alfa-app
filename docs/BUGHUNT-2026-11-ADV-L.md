# Bughunt 2026-11-ADV-L — adwersarz na poprawki ekipy L (backend)

Rewir: niezacommitowane poprawki L1–L14 na HEAD 65b5c3b (`git diff -- src scripts`: `orders.ts`, `services/orders.ts`,
`calendar-mutations.ts`, `lead-projects.ts` (lib i route), `lead-readiness.ts`, `lead-offer-choice.ts`, `offers.ts`, `leads.ts`,
`monitoring.ts`, `companies/contractors/objects/salespeople/contacts.ts`). Nic nie naprawiałem, poniżej są same zarzuty. Znanych
ograniczeń z `BUGHUNT-2026-11-NAPRAWY-2.md` („Czego nie zrobiono”, różnica H1 „status zapisany vs efektywny” przy jednej ofercie
po terminie, `kind = NULL` w starych zleceniach) nie zgłaszam.

Dowody (scratchpad `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/advl/`):
- `h.mts` to fikstury łowcy L (`bhl/h.mts`) rozszerzone o `companies`, `salespeople` i `contacts`. Użytkownicy A/B (handlowcy), T (technik), OFF (biuro),
  ORD (same zlecenia), NONE (bez kluczy), ADM. Wszystko idzie przez `app.request()` z `tabPermissionGuard`.
- Skrypty: `s6-routes.mts` (L13, każda trasa i uprawnienia), `s2-orders.mts` + `s2b.mts` (L1–L4, L11), `s7-ui.mts` (zapis z payloadem jak
  OrderForm), `s8-past.mts`, `s3-req.mts` (L5–L7), `s4-offers.mts` (L8/L9), `s5-win.mts` (L10–L14). Wyniki: `*.new.out` (poprawki), `*.old.out` (65b5c3b).
- Uruchomienie: `MF_OFFLINE=1 PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/advl npx tsx scripts/test-on-copy.ts <skrypt>`.
  Porównanie robiłem na worktree 65b5c3b (`BHL_R=/tmp/claude-1000/advl/wt`), po użyciu go usunąłem.
- Dodatkowo `test-bughunt-11-r7`, `-r9` i `-l` na kopii: wszystkie 3 rc=0. `tsc --noEmit` rc=0.

---

## ADV-L1 — WYSOKA: zwykły zapis zlecenia z formularza (sama notatka) cofa „wprowadzone” i szykuje cofnięcie ręcznej poprawki kartoteki
**Zarzut.** L2 przelicza migawkę wprowadzonego zlecenia, gdy zmieniło się któreś z `TERM_KEYS`. Zlecenie biura na istniejący obiekt ma w bazie
`object_services = NULL`, bo formularz wysyła wtedy `objectServices: []`, a `services/orders.ts:425` zapisuje pustą listę jako NULL. Przy edycji
OrderForm odtwarza okresy z checkboxów: `setObjectServices(order?.objectServices ?? derived)` (`frontend/src/components/OrderForm.tsx:219`),
czyli „kamery = cameraCount zlecenia” plus „wideorecepcja”, jeśli zaznaczona. Pierwszy zapis z formularza wysyła więc `objectServices`, które
`termNorm` (`src/routes/orders.ts:999`) uznaje za zmianę warunków, choć biuro poprawiło tylko notatkę. Skutek:
- gałąź `applied` (`orders.ts:1023`) nie przepisuje usług ani kamer z kartoteki (`ch("objectServices")`). Gdy kartoteka po wprowadzeniu została
  ręcznie poprawiona (np. 12 → 10 kamer), zlecenie wraca do „do wprowadzenia” z migawką „Kamery 10 → 12 (+2)”. Front nie pokazuje `warnings`
  (`pages/Orders.tsx:335`), więc widać tylko, że przycisk „Wprowadź do kartoteki” wrócił. Jedno kliknięcie dopisuje okres +2 i cofa ręczną
  poprawkę. Dokładnie przed tym miała chronić reguła L2 „pola bez zmian wejść zostają jak w kartotece”;
- bez dryfu kartoteki każdy pierwszy zapis notatki daje fałszywe ostrzeżenie „…zmniejszenia wprowadza się w kartotece”.

**Dowód.** `s7-ui.mts` (payload złożony jak w OrderForm, z wiersza `GET /orders`):
- U1e: apply → kartoteka ręcznie 10 kamer → zapis notatki: `200, warnings ["…wprowadź zmianę ponownie…: Kamery 10 → 12 (+2)"], applied false`;
  apply `200`, obiekt **12**, okresy `8 + 2 + 2`;
- na 65b5c3b: zlecenie zostaje wprowadzone, apply `409 „wprowadzono już”`, obiekt 10;
- U1b: bez dryfu kartoteki ten sam zapis daje fałszywe ostrzeżenie.

**Kierunek.** Sama zmiana „kształtu” `objectServices` (NULL → okresy odtworzone z checkboxów) nie może liczyć się jako zmiana warunków. Wystarczy
jedno z dwóch: porównywać z okresami odtworzonymi tą samą regułą (`orderObjectServices`) albo ustawić w OrderForm `objectServices ?? []`
dla zlecenia na istniejącym obiekcie.

## ADV-L2 — ŚREDNIA: L3 + formularz — zapis notatki na zleceniu serwisowym biura dopisuje „Wideorecepcja — nowa” do „Wprowadź do kartoteki”
**Zarzut.** Ta sama przyczyna co ADV-L1, ale przed wprowadzeniem, i nowa przez L3. Każde zlecenie biura na istniejący obiekt ma teraz
`kind = 'zmiana'` (`src/services/orders.ts:921`), także zgłoszenie serwisowe przyjęte „bez zmian”. Zaznaczony checkbox „Wideo recepcja” trafia
przy zapisie z formularza do `objectServices` (fallback `derived`). PUT liczy wtedy migawkę „Wideorecepcja — nowa” i zlecenie dostaje przycisk
„Wprowadź do kartoteki”, który dopisze obiektowi nową usługę. Przy przyjęciu ta sama treść nie dawała żadnej zmiany. Na 65b5c3b takie zlecenie
miało `kind = NULL` i edycja nic nie liczyła.

**Dowód.** `s7-ui.mts` U2:
- create: `kind "zmiana", labels null`;
- zapis notatki z formularza: `labels ["Wideorecepcja — nowa"]`;
- na 65b5c3b: `kind null`, bez migawki.

**Kierunek.** Jak w ADV-L1. Dodatkowo checkboxy „montaż kamer” i „wideorecepcja” zlecenia na istniejący obiekt nie powinny same zakładać usług
w migawce, bo przy przyjęciu też tego nie robią.

## ADV-L3 — ŚREDNIA: L2 przepisuje migawkę zlecenia z wygranej, więc KPI „Wygrane” (przyrost abonamentu) liczy tylko ostatnią poprawkę albo zero
**Zarzut.** Przyrost wygranej rozbudowy w kanbanie, pulpicie i lejku analityki liczy się z `orders.service_changes` zlecenia `kind='zmiana'`
(`src/routes/leads.ts:623`, `src/routes/analytics.ts:1582`, `wonMonthlyGain`). Po L2 edycja warunków WPROWADZONEGO zlecenia zastępuje migawkę
różnicą „aktualna kartoteka → nowe warunki”, a `before` = stan po pierwszym wprowadzeniu. Przyrost wygranej handlowca zmienia się więc
z +400 na +200 (sama dopłata), po powrocie kwoty spada do −200, a po cofnięciu poprawki przed ponownym wprowadzeniem do 0
(`service_changes = NULL` → `EMPTY_CHANGES_JSON`). Szansa jest zamrożona (`wygrany`, `estimatedMonthly 4400`), a KPI z niej i tak się zmienia.

**Dowód.** `s2-orders.mts`:
- B0 `gain 400`; B1 apply; B2 (kamery 16, kwota 4600) `gain 200`; B6 (powrót 4400) `gain −200`;
- B′1/B′2 (16, potem 12 przed apply) `gain null` → KPI 0;
- na 65b5c3b migawka po wprowadzeniu się nie zmienia (+400).

**Kierunek.** Korekta po wprowadzeniu powinna iść do osobnego pola albo osobnego wpisu (np. `service_changes_correction`). Druga możliwość:
KPI liczy z pierwszej migawki (wpis `applied_at` w dzienniku), a nie z bieżącej.

## ADV-L4 — ŚREDNIA: cofnięcie poprawki po wprowadzeniu (przed ponownym „Wprowadź”) gubi na stałe stan „wprowadzone do kartoteki”
**Zarzut.** Po L2 edycja wprowadzonego zlecenia ustawia `applied_at = NULL`. Jeśli biuro cofnie potem tę samą zmianę (pomyłka), gałąź
„niewprowadzone” (`orders.ts:1094`) liczy od nowej migawki pustą różnicę i zapisuje `service_changes = NULL`. Zlecenie, które faktycznie
wprowadzono do kartoteki, wygląda wtedy jak nigdy niewprowadzone: `appliedAt`/`appliedBy` są puste, migawki nie ma, apply odpowiada `409 „nie ma zmian”`.
Na zleceniu anulowanym wystarczy jedna edycja warunków, żeby zgubić `applied_at`, bo ponowne apply blokuje `ORDER_CANCELLED`.

**Dowód.**
- `s2-orders.mts` A9–A12: kwota 900 po apply, potem znów 700 → `appliedAt null, appliedBy null, sc null`, apply `409`, kartoteka nadal 16 kamer
  i 700 zł z pierwszych wprowadzeń; B′2/B′3 to samo dla zlecenia z wygranej;
- `s8-past.mts` P2: zlecenie wprowadzone, anulowane, PUT kamer → `appliedAt null`, apply `409 ORDER_CANCELLED`.

**Kierunek.** Przy pustej różnicy na zleceniu cofniętym z „wprowadzone” przywracać `applied_at`/`applied_by` z wpisu `field=applied_at`
w dzienniku zlecenia. Anulowanych zleceń nie cofać z „wprowadzone”.

## ADV-L5 — ŚREDNIA: L4 gubi ręczny koniec umowy z arkusza po chwilowym powrocie kwoty
**Zarzut.** L4 przenosi koniec umowy z migawki tylko wtedy, gdy abonament nadal się zmienia, ale nie zapamiętuje ręcznej poprawki biura
(R7 ADV2B-3). Po powrocie kwoty migawka traci „Koniec umowy → 2029-06-30”, a następna zmiana kwoty liczy koniec od zera (`endCandidate`,
`orders.ts:1066`, czyta tylko bieżącą migawkę). Nawet powrót do kwoty pierwotnej z wygranej daje koniec wyliczony 2028-11-26, a nie ręczny
2029-06-30. Reguła R7 („ręczne poprawki z arkusza zostają, gdy wejścia stoją”) przestaje działać po dowolnej sekwencji, która przejdzie przez
„bez zmiany abonamentu”.

**Dowód.** `s2b.mts` G (wygrana z `changes.expectedEndDate = 2029-06-30`):
- G0 `Koniec umowy 2027-06-30 → 2029-06-30`;
- G1 (4000) `["Kamery 8 → 12 (+4)"]`;
- G2 (4500) `… Koniec umowy → 2028-11-26`;
- G3 (4400, jak przy wygranej) `… → 2028-11-26`;
- na 65b5c3b G2/G3 dają `→ 2029-06-30`.

**Kierunek.** Ręczny koniec umowy brać z migawki wygranej (`orders.won_*`, dziennik albo osobne pole „poprawka ręczna”). Przy powrocie kwot go
nie stosować, ale też nie kasować na stałe.

## ADV-L6 — ŚREDNIA: L5 blokuje przywrócenie ZROBIONEGO zadania (także przez „Przywróć” z toastu po usunięciu)
**Zarzut.** `reopenProjectRequestOfEvent` (`src/lib/calendar-mutations.ts:1291`) pomija tylko wydarzenie usunięte albo anulowane
(`:1292`). Zadanie prośby w stanie `done` przechodzi więc dalej. Jeśli jego prośba jest `cancelled` (handlowiec ją wycofał po zrobieniu
zadania albo zamknęła ją wygrana, przegrana lub kosz), `restoreEvent` dostaje 409. Zrobionego zadania z protokołem lub realizacją, usuniętego
przez pomyłkę, nie da się przywrócić, także przyciskiem „Przywróć” w toaście (`CalendarPage.tsx:2112`). Przywrócenie i tak nie otwiera żadnej
pracy: zadanie zostaje `done`, a prośby nie ma czego wznawiać. Ten sam problem dotyczy usuniętego zrobionego zadania, gdy szansa ma już nową
prośbę („Szansa ma już nową prośbę”).

**Dowód.** `s3-req.mts`:
- R7a (zadanie `done`, prośba wycofana, usunięte): restore `409 „Prośbę wycofał handlowiec…”`, wydarzenie zostaje usunięte;
- R7b (zadanie `done`, szansa wygrana, usunięte): restore `409 „Szansa jest zamknięta…”`;
- na 65b5c3b oba przypadki dają 200.

**Kierunek.** W `reopenProjectRequestOfEvent` wracać od razu, gdy `ev.status` nie jest otwarty (`done` też). Wznawiać albo blokować tylko
zadanie, które po operacji jest `planned` lub w toku.

## ADV-L7 — NISKA: L8 nie ujednolica trzeciej reguły (readiness) i w jednym przypadku rozjeżdża to, co wcześniej było zgodne
**Zarzut.** Kwotę szansy (H1) i arkusz wybiera teraz `pickLeadOffer`, ale readiness (liczba kamer i długość umowy oferty dla bramek etapów,
`src/lib/lead-readiness.ts:255–264`) dalej bierze najnowszą WAŻNĄ wysłaną, a bez niej najnowszą o dowolnym statusie, także odrzuconą.
- O4 (wysłana po terminie 400/m24 + nowy szkic 450/m36, czyli droga „Oferta po terminie — zrób nową wersję”): H1 = **400** (wysłana po terminie
  wygrywa ze szkicem), readiness = szkic m36. Na 65b5c3b H1 i readiness wskazywały ten sam szkic (450/m36). Handlowiec, który robi nową wersję
  przeterminowanej oferty, widzi w lejku starą kwotę aż do wysyłki.
- O2 (stare, nie z L8): szkic m12 + nowsza odrzucona m36 → H1 bierze szkic, readiness odrzuconą (m36).
- O3 (znane „zapisany vs efektywny”, ale tu z dwiema wysłanymi): H1 500 z nowszej po terminie, arkusz i readiness 300/m12 ze starszej ważnej.

**Dowód.** `s4-offers.mts` O2/O3/O4 (`H1`, `sheet`, `readinessMonths`) vs `s4.old.out`.

**Kierunek.** Readiness ma wołać `pickLeadOffer`. W `pickLeadOffer` wysłana po terminie nie powinna wygrywać z nowszym szkicem.

## ADV-L8 — NISKA: ponowne „Wprowadź” po poprawce wpisuje przyrost wstecz, od daty pierwotnej zmiany
**Zarzut.** Po L2 korekta wprowadzonego zlecenia dziedziczy `effectiveDate` z pierwszej migawki (`orders.ts:1077`). Dopłacone kamery dostają
okres od daty sprzed miesięcy, więc rozliczenia, waga CMA i analityka po okresach liczą je wstecz. Kontrola I6 (`APPLY_BEFORE_EFFECTIVE`) patrzy
tylko na daty przyszłe.

**Dowód.** `s8-past.mts` P1: start −90 dni, apply, PUT 16 kamer dziś, apply → okresy `["kamery","2026-08-28",null,4]` ×2.

**Kierunek.** Dla korekty po wprowadzeniu `effectiveDate` = dzień edycji (albo jawna data z formularza), a nie data z pierwszej migawki.

## ADV-L9 — NISKA: fałszywy komunikat po zmianie długości umowy albo startu na wprowadzonym zleceniu
**Zarzut.** Zmiana samej długości umowy (24 → 36) albo samego startu po wprowadzeniu daje pustą różnicę (koniec umowy zmienia się tylko razem
z abonamentem). Ostrzeżenie mówi wtedy „…zmniejszenia wprowadza się w kartotece obiektu” (`orders.ts:1087`), choć nic nie zmniejszono.
Zlecenie mówi 36 miesięcy, a kartoteka ma koniec z 24.

**Dowód.** `s2-orders.mts` A7/A8: `warnings ["…nowe warunki nie zmieniają kartoteki (zmniejszenia…)"]`, `months 36`, obiekt `end 2028-11-26`.

**Kierunek.** Komunikat ma zależeć od przyczyny (zmniejszenie vs „długość/start zmienia koniec tylko razem z abonamentem”).

## ADV-L10 — NISKA: L11 + L3 — na zleceniu serwisowym biura nie da się wyczyścić liczby kamer (API)
**Zarzut.** Po L3 każde zlecenie biura na istniejący obiekt jest „zmianą”, więc reguła L11 („pusta liczba kamer = bez zmiany”) obejmuje też
zgłoszenia serwisowe, w których `cameraCount` znaczy „ile kamer wymienić”. `cameraCount: null` jest po cichu ignorowane. OrderForm i tak nie
wysyła pustego pola, więc dotyczy to API.

**Dowód.** `s2-orders.mts` E0/E1: zlecenie „wymiana 2 kamer”, PUT `cameraCount: null` → zostaje `2` + ostrzeżenie o „łącznym stanie docelowym”.

**Kierunek.** L11 stosować tylko do zleceń z migawką (z wygranej albo z niepustą różnicą przy przyjęciu).

## ADV-L11 — NISKA: L12 przy `cameraCount: 0` z arkusza — obiekt i okres mają 0 kamer, zlecenie `null`
**Zarzut.** Okres kamer i obiekt dostają 0, a zlecenie `cameraCount = null`. Ta sama liczba nie trafia więc wszędzie, czyli cel L12 nie jest
spełniony. Do tego powstaje okres „kamery” z 0 kamer (pokrewne znanemu L11(b), ale ta droga jest nowa przez L12).

**Dowód.** `s5-win.mts` W1 „arkusz 0”: `objCam 0, per [["kamery",…,0]], ord.cam null`. Na 65b5c3b obiekt 4, zlecenie `null`.

**Kierunek.** W `win` 0 kamer przy usłudze kamer odrzucać (400) albo zapisywać jednakowo w obiekcie, okresie i zleceniu.

---

## Uwaga do commita (nie zarzut backendu)
Front ignoruje `warnings` z `PUT /orders` (`pages/Orders.tsx:335`). Wszystkie komunikaty L2/L11 („wprowadź ponownie…”, „pusta liczba kamer =
bez zmiany”) użytkownik dziś po cichu traci, a „zlecenie wróciło do kartoteki” zdradza tylko przycisk. To jest w „Zmiany kontraktu API (dla frontu)”,
ale commit samego backendu wypuszcza to zachowanie bez komunikatu. W trakcie tego przeglądu w drzewie pojawiły się niezacommitowane zmiany frontu
(11 plików, inna sesja). Ani `pages/Orders.tsx`, ani `components/OrderForm.tsx` nie zmieniają obsługi `warnings` ani fallbacku `derived`, więc
ADV-L1/L2 nadal obowiązują.

## Próbowałem złamać, trzyma
- **L13, wszystkie trasy** (`s6-routes.mts`, 275 żądań na obu wersjach, `diff`):
  - każda trasa z id w orders, companies, contractors, objects, salespeople, leads, contacts (GET, zapisy, DELETE) z poprawnym id, id z zerem
    wiodącym (`0123`) i id ogromnym (`99999999999999999999`) daje identyczny status na obu wersjach;
  - różnice są tylko dla id niecyfrowych: `abc`, `1e1`, `0x10`, `-1` → 404 (Hono, bez JSON), i wszystkie są zamierzone. Na 65b5c3b
    `PUT /companies/1e1` trafiał w spółkę #1, `PUT /orders/<id>abc` zmieniał zlecenie, `GET /objects/<id>abc/notes` dawał 400;
  - trasy statyczne (`/contractors/catalog|pick|by-nip`, `/objects/catalog`, `/salespeople/catalog`, `/leads/board|pick|stats/pipeline|nip-check|object-options`):
    bez zmian. Nieistniejące `/orders/next-number`, `/objects/export`, `/contractors/lookup` dawały 404 i dalej dają 404;
  - kolejność rejestracji niczego nie przesłania ani nie odsłania (żadna trasa statyczna nie była zarejestrowana za `/:id`);
  - front (`frontend/src`, `frontend/public`) wywołuje te trasy tylko z id liczbowym. Ścieżki `/orders/formularz` itp. to trasy SPA, nie API.
- **Uprawnienia** (`s6`): A, B, OFF, T, ORD i NONE dostają na GET/PUT zlecenia, szansy, obiektu, kontrahenta, prośbę o projekt i apply te same statusy co
  na 65b5c3b. Jedyna różnica w treści to pole `warnings: []` w odpowiedzi PUT.
- **L1:**
  - zmiana obiektu na cudzy → 400, płatnik i obiekt zmieniane razem → 200;
  - zlecenie, którego obiekt zmienił właściciela PO utworzeniu, nadal da się edytować (notatka, kamery 200);
  - apply → 409 `ORDER_PAYER_NOT_OWNER`, a po `PUT payer=nowy właściciel` → 200;
  - nazwa właściciela w komunikacie PUT jest jak w istniejącym POST (bez nowego wycieku). Handlowiec bez klucza `orders` dostaje 403 przed walidacją.
- **L2:**
  - zlecenie biura i z wygranej: notatka i ten sam payload jako stringi nie cofają „wprowadzone”;
  - druga rozbudowa po wprowadzeniu nie dubluje okresów (8 + 4 + 4 = 16, bez drugiej linii);
  - linie GI zostają (C: ZDW 600 → 700, GI 200 bez zmian);
  - zmniejszenie po wprowadzeniu → bez zmian kartoteki.
- **L3:** formularz publiczny na istniejący obiekt nadal daje `kind = NULL`. Nowy obiekt z formularza biura → `nowy_obiekt`, a `GET` zlecenia bierze linie
  abonamentu z obiektu. Stare `kind = NULL` → PUT bez migawki (znane).
- **L5/L6/L7** (`s3-req.mts`, niezmiennik „≤ 1 prośba pending, ≤ 1 otwarte zadanie, brak prośby pending bez zadania” sprawdzany po każdym scenariuszu, zawsze OK):
  - anuluj/cofnij bez odczytu; wycofana przez handlowca → odanulowanie 409, usuń/przywróć anulowanego 200;
  - usuń/przywróć ×2, a potem projekt 201;
  - dwie prośby: przywrócenie starszej → 200 (wznowiona), przywrócenie drugiej → 409. Na 65b5c3b ten sam przebieg dawał dwa otwarte zadania;
  - przegrana → wznowienie → odanulowanie starego zadania 409, nowa prośba 201; kosz → przywrócenie szansy → przywrócenie zadania 200 (anulowane);
  - prośba zrobiona → anuluj/odanuluj zadanie 200;
  - zwykłe wydarzenia (techniczne, techniczne z `leadId`, handlowe, seria) — anuluj, cofnij, usuń, przywróć: wszędzie 200;
  - edycja tytułu i przeniesienie anulowanego zadania wycofanej prośby: 200;
  - prośba na szansie przegranej i wygranej → 409 `LEAD_CLOSED`, w koszu i cudzej → 404. Front nie zależy od statusu (`LeadProjectSection` pokazuje `error`),
    a jedyne obsługi 409 we froncie to zlecenia i kontakty;
  - po podpięciu projektu zadanie jest `done` i edycja tytułu go nie otwiera.
- **L8/L9** (`s4-offers.mts`):
  - wysłana 400 + szkic wersji 450 → lejek 400, po wysyłce wersji 450, po jej odrzuceniu 400;
  - 777 → oferta 400 → ręczne 650 → oferta 300 → usunięcie 300 (400) → usunięcie 400 (650);
  - 777 → 400 → usunięcie (777);
  - pozycja jednorazowa i powrót abonamentu; ręczne 999 zostaje.
- **L10/L12/L14** (`s5-win.mts`):
  - odnowienie: `12` i `"12"` trafiają do szansy, własne 36 szansy nie jest nadpisywane, brak długości → `WIN_MISSING`;
  - kamery z arkusza (6, `"7"`) są w obiekcie, okresie i zleceniu; `null`/`""` → `WIN_MISSING`; body z `objectServices` ma pierwszeństwo;
  - rozbudowa 8 + 4 → 16: migawka +4, apply bez dubla;
  - „Dokończ” po cofnięciu etapu: nowy obiekt → `nowy_obiekt` (jak bez cofania), rozbudowa i `nowy_obiekt` na istniejącym obiekcie → `zmiana` (L14
    nie myli cudzego obiektu z „własnym”).
- **R7/R9:** `test-bughunt-11-r7`, `-r9` i `-l` przechodzą na kopii, `tsc` rc=0.

## Nie sprawdzone
- `setEventProgress` (panel technika `/technik`) i asystent AI (`calendarChanges.ts`) przy odanulowaniu zadania prośby. Kod ścieżki jest wspólny
  z PUT, więc spodziewam się 409 jak wyżej, ale tego nie uruchamiałem.
- L7 przy innej zmianie statusu niż ponowne otwarcie (np. `planned → in_progress` po oznaczeniu prośby przez handlowca): zadanie zostaje
  otwarte na zawsze. Wynika to z kodu (każda zmiana statusu po `doneAt` blokuje domknięcie), testem tego nie potwierdzałem.
