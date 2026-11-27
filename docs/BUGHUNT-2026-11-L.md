# Bughunt 2026-11-L — adwersarz po R7/R9 (backend, rewir ac87447..65b5c3b)

Rewir: zmiany w `src/**` między ac87447 a 65b5c3b poza designerem (`leads.ts`, `orders.ts`, `services/orders.ts`, `offers.ts`, `lead-projects.ts`, `calendar-mutations.ts`, `object-services*.ts`, `lead-readiness.ts`, `analytics.ts`, `public.ts`, `order-mail.ts`), nacisk na poprawki R7 i R9. Nie naprawiałem niczego, tu są same zarzuty. Znanych ograniczeń i decyzji z `BUGHUNT-2026-11-NAPRAWY.md` nie zgłaszam (kwoty nieokresowe, „cofnij wprowadzenie”, `reexpand`, readiness l. 404/480, ADV3-5/6/9/10/12, filtr `deleted_at` w `monitoring.ts`).

Dowody (scratchpad sesji `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/bhl/`):
- `h.mts` to wspólne fikstury: użytkownicy A/B (handlowcy), T (technik), OFF (biuro), ORD (same zlecenia), NONE (bez kluczy), ADM. Wszystko idzie przez `app.request()` z `tabPermissionGuard`.
- Scenariusze: `s1-orders.mts` (PUT /orders, I3, apply), `s2-leads.mts` (zamrożenie, R9, H1, „Dokończ”), `s3-j11.mts` + `s3b.mts` (prośba ↔ zadanie przez trasy kalendarza), `s4.mts` (J11 z upływem czasu, I3 do końca, uprawnienia, mail), `s5-time.mts` (stan „na dziś”, DST).
- Uruchomienie: `MF_OFFLINE=1 PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/bhl npx tsx scripts/test-on-copy.ts <skrypt>`. Wyniki są w liniach `## …`, zapisane w `s1.out` (macierz pól), `s1b.out`, `s2.out`, `s3.out`, `s4.out`.
- Porównanie z ac87447: worktree `/tmp/claude-1000/bhl/wt` (`BHL_R=… s3b.mts`), po użyciu usunięty.

---

## L1 — WYSOKA: regułę I3 (płatnik = właściciel obiektu) obchodzi `PUT /orders`, a „Wprowadź do kartoteki” wpisuje wtedy warunki na obiekt cudzego kontrahenta
**Zarzut.** `ORDER_PAYER_NOT_OWNER` jest sprawdzane tylko przy zakładaniu zlecenia (`src/services/orders.ts` ok. 760). `parseOrderPatch` (`src/services/orders.ts:234–235`) przyjmuje w `PUT /orders/:id` dowolne `objectId` i `payerContractorId`, a trasa (`src/routes/orders.ts:872–1019`) nie porównuje ich z właścicielem obiektu.
- (a) Zmiana samego płatnika na nie-właściciela daje 200 bez żadnego pytania. Powstaje dokładnie ten rozjazd faktury i opiekuna, przed którym I3 miało chronić.
- (b) Zmiana obiektu na obiekt kontrahenta B przy płatniku A daje 200. Apply odpowiada 409 `SNAPSHOT_STALE` („Zlecenie wskazuje teraz inny obiekt…”), ale po `confirmCurrent` + `stateToken` przechodzi. Kartoteka obiektu B dostaje kwotę i kamery ze zlecenia płaconego przez A.

**Dowód.** `s1-orders.mts` §4 i `s4.mts` B:
- bezpośrednio `POST /orders` z obiektem B: `400 ORDER_PAYER_NOT_OWNER`;
- `PUT objectId=B`: `200`, potem apply: `a1 409 SNAPSHOT_STALE`, `a2 200`;
- obiekt B: ZDW `300 → 600`, kamery `8 → 12`, właściciel B, płatnik zlecenia A;
- §4b: `PUT payerContractorId=B` na zleceniu obiektu A daje `st 200, payer B, objOwner A`.

**Kierunek.** W `PUT /orders` po scaleniu `{...cur, ...fields}` sprawdzić `objects.contractor_id === payerContractorId` (400 `ORDER_PAYER_NOT_OWNER`), a apply odrzucać zlecenie z rozjazdem płatnik/właściciel, także po potwierdzeniu.

## L2 — ŚREDNIA: edycja zlecenia po „Wprowadź do kartoteki” po cichu rozjeżdża zlecenie, mail i kartotekę
**Zarzut.** Po `appliedAt` I1 słusznie nie przelicza migawki (`src/routes/orders.ts:954`), ale `PUT` nadal przyjmuje nowe warunki. Zlecenie mówi wtedy 5000 zł i 16 kamer, a migawka i kartoteka zostają przy 4400 zł i 12 kamerach. Przycisku „Wprowadź” już nie ma, nie ma też ostrzeżenia ani wpisu, że kartoteka nie poszła za zmianą. Mail ze zlecenia pokaże klientowi nowe kwoty.
**Dowód.** `s1-orders.mts` §2: `ap 200, put 200, orderAmt 5000, orderCam 16, objZdw 4400, objCam 12, labels` = stara migawka.
**Kierunek.** Po `appliedAt` zmiana pól warunków (`TERM_KEYS`) daje 409 `ORDER_APPLIED` („zmień w kartotece obiektu”) albo powstaje nowa migawka-korekta z ponownym „Wprowadź”.

## L3 — ŚREDNIA: zlecenie biura na istniejący obiekt, przyjęte bez zmian, nigdy nie dostaje „było → będzie”
**Zarzut.** I3 ustawia `kind='zmiana'` tylko wtedy, gdy różnica przy przyjęciu jest niepusta (`src/services/orders.ts` ok. 779–821 i 913). W przeciwnym razie `kind` zostaje `NULL`. Przeliczenie I1 działa wyłącznie dla `cur.kind === "zmiana"` (`src/routes/orders.ts:954`). Jeśli biuro przyjmie zlecenie na istniejący obiekt bez kwoty (np. zgłoszenie serwisowe), a potem wpisze abonament i kamery, zlecenie zostaje bez migawki, a apply odpowiada 409 „nie ma zmian”. Ta sama treść podana od razu przy przyjęciu daje `kind=zmiana` i 3 zmiany. `kind = NULL` jest przy tym niejednoznaczne: tak samo wygląda zlecenie biura, które założyło nowy obiekt.
**Dowód.** `s1-orders.mts` §5: `create [201, null, null]`, po `PUT` z 700 zł, 12 kamerami i 24 mies. jest `[null, null]`, apply `409 „Zlecenie nie ma zmian do wprowadzenia”`. §5b: `kind "zmiana"`, `labels ["Kamery 8 → 12 (+4)", "Abonament ZDW 400 → 700", "Koniec umowy — → 2028-11-26"]`.
**Kierunek.** Przy przyjęciu na istniejący obiekt zawsze zapisywać `kind='zmiana'` (a `nowy_obiekt` przy założeniu obiektu). Przeliczenie w PUT wtedy zadziała.

## L4 — ŚREDNIA: powrót kwoty na zleceniu do stanu sprzed zostawia przedłużenie umowy
**Zarzut.** R7 (ADV2B-3) przenosi koniec umowy z migawki, gdy nie zmieniła się długość umowy ani start (`src/routes/orders.ts:995–997`), nawet gdy po edycji abonament w ogóle się już nie zmienia. Polityka `withAbonament` (`src/lib/lead-readiness.ts:841–848`) mówi: przy zleceniu koniec umowy zmienia się tylko razem z abonamentem. Wygrana z tymi samymi warunkami (12 kamer, 4000 zł, 24 mies.) nie zmienia więc końca umowy, a zlecenie po edycji 4400 → 4000 go zmienia. Apply przedłuża umowę o 17 miesięcy bez żadnej zmiany abonamentu. To samo dotyczy pełnego powrotu (kwota i kamery jak przed): zostaje zmiana „Koniec umowy” plus dzierżawa z arkusza.
**Dowód.** `s1.out`, „monthlyAmount powrót 4000”: `labelsAfter ["Kamery 8 → 12 (+4)", "Koniec umowy 2027-06-30 → 2028-11-26"]`, ZDW 4000 = przed. `s1b.out` 1R: po powrocie kwoty i kamer `labels ["Dzierżawa — → 50 zł", "Koniec umowy 2027-06-30 → 2029-06-30"]`, apply 200, obiekt `end 2029-06-30`. Brak zmiany końca przy wygranej z tymi samymi warunkami stwierdzam z kodu (`abonamentChanged` nie liczy przyrostu kamer).
**Kierunek.** Koniec umowy z migawki przenosić tylko wtedy, gdy był poprawiony ręcznie (≠ wyliczony z `contractEndDate`). W pozostałych przypadkach po przeliczeniu stosować `withAbonament`.

## L5 — ŚREDNIA: J11 — przywrócenie usuniętego albo „odanulowanie” zadania nie przywraca prośby, a potem są dwa zadania i fałszywy komunikat
**Zarzut.** `deleteEvent` (R7) i reconcile zamykają prośbę przy usunięciu lub anulowaniu zadania. Ruchu odwrotnego nie ma: `restoreEvent` (`src/lib/calendar-mutations.ts:1332`) ani zmiana statusu `cancelled → planned` nie dotykają prośby.
- Zadanie żyje w kalendarzu technicznym, a prośba ma status `cancelled` i znika z listy technika.
- Technik, który zrobi projekt z przywróconego zadania, dostaje 409 `REQUEST_CANCELLED` „Prośba została wycofana przez handlowca”, choć handlowiec niczego nie wycofał.
- Handlowiec może założyć nową prośbę (201), więc jedna szansa ma dwa otwarte zadania „przygotowanie”.

**Dowód.** `s3-j11.mts`:
- B: `del 200, restore 200, reqAfterRestore "cancelled", evAfterRestore ["planned", null], techList [], newReq 201, tasks [{st cancelled, evSt planned}, {st pending, evSt planned}]`; potem `409 REQUEST_CANCELLED`;
- C (anuluj, GET, cofnij anulowanie): `req "cancelled", ev "planned"`.

**Kierunek.** Przy przywróceniu lub odanulowaniu zadania ponownie otwierać jego prośbę (`pending`), jeśli szansa nie ma innej prośby `pending` i jest otwarta. Komunikat 409 ma mówić o zamknięciu zadania, nie o wycofaniu przez handlowca.

## L6 — ŚREDNIA: prośba o projekt na wygranej szansie zakłada zadanie technika, którego już nic nie zamknie
**Zarzut.** R9 (ADV3-4) zamyka prośby przy wygranej „jak przy przegranej”, ale bramka `assertLeadReadyForProject` (`src/lib/lead-projects.ts:216–219`) blokuje tylko `przegrany`. Na wygranej szansie (ze zleceniem albo z zapisanym odnowieniem) `POST /leads/:id/project-request` daje 201 i zakłada nowe zadanie w kalendarzu technicznym. Wygrana się nie powtórzy, więc zadanie nie zamknie się automatycznie. Przy okazji `POST /offers {leadId}` na wygranej szansie też daje 201 (szkic oferty do zamkniętej szansy).
**Dowód.** `s2-leads.mts` §1: `prośba o projekt NA WYGRANEJ szansie: st 201, ev 6136`; `nowa oferta na wygranej szansie: st 201`.
**Kierunek.** Albo blokada 409 `LEAD_CLOSED` dla szans z `order_id`/`won_changes` (spójnie z R9), albo świadoma decyzja „projekt po wygranej dozwolony”, opisana w dokumentacji i z innym typem zadania.

## L7 — NISKA: ADV2B-12, wariant — zadanie zamknięte przed oznaczeniem prośby i potem otwarte ponownie jest znów zamykane przy GET
**Zarzut.** Jednorazowe domknięcie z R7 (`src/lib/lead-projects.ts:657–675`) uznaje zadanie za „już domknięte” tylko wtedy, gdy w dzienniku jest wpis `status → done` z `created_at ≥ doneAt` prośby. Naturalna kolejność wygląda jednak tak: technik najpierw zamyka zadanie w kalendarzu, a potem podpina projekt. Wpis `done` jest wtedy starszy niż `doneAt`, `POST …/project` nic nie loguje (zadanie już jest `done`), więc gdy technik otworzy zadanie ponownie, pierwszy `GET /leads/:id/projects` znów je zamyka. W szybkim teście wszystko dzieje się w tej samej sekundzie, więc błąd jest niewidoczny (`s3b.mts` A: `planned` zostaje). Pokazuje go dopiero cofnięcie wpisu o godzinę.
**Dowód.** `s4.mts` A: `afterReopen "planned", afterGet "done"`.
**Kierunek.** Znacznik „domknięte” zapisywać przy przejściu prośby w `done` (także gdy zadanie już jest `done`) zamiast wyszukiwać go w dzienniku po czasie.

## L8 — NISKA: H1 — kwotę szansy bierze nowy szkic oferty, choć arkusz wygranej go nie dopuszcza
**Zarzut.** `chosenLeadOffer` (`src/routes/offers.ts:195–204`) wybiera najpierw zaakceptowaną, potem najnowszą nieodrzuconą, czyli także szkic. Handlowiec, który przy wysłanej ofercie za 400 zł robi roboczy wariant za 250, od razu obniża wartość szansy w lejku i „Ważonym abonamencie” do 250. Arkusz wygranej nie pozwala wybrać szkicu (`selectable: false`), a prefill pokazuje 400. Dwie reguły „wybranej oferty” dają dwie różne kwoty tej samej szansy.
**Dowód.** `s2-leads.mts` §4d: `est [250, null], prefillMonthly 400, offers [[765, "draft", false], [764, "sent", true]]`.
**Kierunek.** Jedna reguła dla H1 i arkusza: zaakceptowana > najnowsza wysłana > najnowszy szkic (ten ostatni tylko wtedy, gdy nie ma wysłanych).

## L9 — NISKA: H1 — po „czyszczeniu do pustej” znika kwota, którą handlowiec wpisał przed ofertą
**Zarzut.** Kwotę wpisaną przy zakładaniu szansy (`POST /leads` nie loguje pola, więc dziennik jej nie zna) albo ręcznie przed ofertą nadpisuje oferta, zgodnie z regułą „oferta > szansa”. Gdy oferta traci abonament albo zostaje usunięta, szansa dostaje `null` (`src/routes/offers.ts:260–266`, `293–298`) zamiast wrócić do kwoty handlowca. Lejek pokazuje wtedy szansę bez wartości.
**Dowód.** `s2-leads.mts` §4a: 777 z POST, potem oferta 400 (`[400, null]`), potem pozycja na jednorazową: `[null, 400]`. §4b: ręczne 650, potem oferta 400, potem usunięcie oferty: `[null, null]`.
**Kierunek.** Przy czyszczeniu przywracać `oldValue` pierwszego wpisu „Z oferty…” z bieżącego ciągu synchronizacji, a `POST /leads` z kwotą logować jako wpis ręczny.

## L10 — NISKA: R9 (ADV3-7) działa tylko w trybie zlecenia — przy odnowieniu długość umowy z arkusza nie trafia do szansy
**Zarzut.** Gałąź odnowienia (`src/routes/leads.ts:3263–3277`) nie zapisuje `contractMonths`, w przeciwieństwie do trybu zlecenia (`:3477`). Odnowienie z biura z 12 miesiącami w arkuszu zmienia koniec umowy obiektu, ale szansa ma dalej `contractMonths = null`, a po wygranej pole jest zamrożone. To ten sam objaw, który ADV3-7 miało usunąć.
**Dowód.** `s2-leads.mts` §2: `odnowienie (biuro) 12 mies.: st 201, leadCm null, objEnd "2027-11-26"`.
**Kierunek.** Ten sam warunkowy zapis `contractMonths` w gałęzi `renewal`.

## L11 — NISKA: liczba kamer wyczyszczona albo 0 na zleceniu po cichu kasuje rozbudowę; obiekt bez kamer dostaje okres z 0 kamer
**Zarzut.**
- (a) W `PUT /orders` przy `cameraCount: null` wartość spada do `objectServices[kamery].cameraCount` (`src/routes/orders.ts:964`). Przy wygranej ten okres ma liczbę z prefillu, czyli stan sprzed rozbudowy (8). Rozbudowa +4 znika bez komunikatu. Przy 0 (i przy 4 = „montowane”) działa reguła R7 „mniej niż kartoteka = bez zmiany”, zgodnie z decyzją, ale z tym samym skutkiem.
- (b) Zlecenie biura „kamery 0” na obiekt bez kamer (KD) daje zmianę „Kamery — nowa (0)”, czyli okres kamer bez kamer.

**Dowód.** `s1.out`: „cameraCount null”, „cameraCount 0” dają `labelsAfter` bez „Kamery 8 → 12”. `s1b.out` §6: `labels ["Kamery — nowa (0)"], after.cameraCount 0`.
**Kierunek.** `null` w PUT traktować jako „bez zmiany pola” (zostawić `snap.after.cameraCount`). Dopisanie usługi kamer z liczbą 0 powinno dawać 400.

## L12 — NISKA (istniejące przed 1.25.1, tylko API): wygrana bez `objectServices` w body nie przenosi `cameraCount` z arkusza do okresów nowego obiektu
**Zarzut.** Prefill buduje okres kamer z `values.cameraCount` z prefillu (`src/routes/leads.ts:2897–2902`). Body z samym `cameraCount` go nie poprawia. Nowy obiekt dostaje liczbę kamer z szansy (albo `null`), a zlecenie liczbę z arkusza. Front (`LeadWinSheet.tsx:503–510`) dosyła `objectServices` po zmianie liczby kamer, więc w UI błąd jest zamaskowany. Dotyczy innych klientów API, testów i skryptów.
**Dowód.** `s3b.mts` E (identycznie na ac87447): `lead null / arkusz 4 → objCam null, okres kamer null, zlecenie 4`; `lead 4 / arkusz 6 → objCam 4, zlecenie 6`.
**Kierunek.** W `win` przy kluczu `cameraCount` bez `objectServices` przepisywać liczbę do okresu kamer (tak jak robi to `serviceStartDate` w l. 3126).

## L13 — NISKA (istniejące): `PUT`/`DELETE /orders/123abc` działa na zleceniu 123
**Zarzut.** `parseInt(c.req.param("id"))` (`src/routes/orders.ts:873`, `:1055`) obcina ogon. Inne trasy mają już `{[0-9]+}`.
**Dowód.** `s4.mts` C: `PUT_order_idabc [200, "przez id z literami"]`.
**Kierunek.** `/:id{[0-9]+}` jak w apply.

## L14 — NISKA: „Dokończ zlecenie” rozpoznaje własny obiekt tylko na etapie „wygrany”
**Zarzut.** Scenariusz: wygrana „nowy obiekt”, usunięcie zlecenia, cofnięcie etapu (`PATCH /stage` 200), ponowna wygrana. Powstaje zlecenie `kind=zmiana` bez migawki na obiekt, który założyło pierwsze (usunięte) zlecenie. Montaż nowego obiektu staje się wtedy „zmianą”. Przyczyna: `resumesOwnObject` (`src/routes/leads.ts:2668`) wymaga `stage === "wygrany"`.
**Dowód.** `s2-leads.mts` §5: `back [200], stage "negocjacje", obj true, w2 [201], kind "zmiana", sc null`.
**Kierunek.** Rozpoznawać obiekt założony z tej szansy niezależnie od etapu albo blokować cofanie etapu po wygranej bez zlecenia.

---

## Znane i nadal obecne (nie liczę jako nowe)
- **ADV3-6** (R9: „nie zrobione”): ręczne 460 po ofercie 400 i dodanie pozycji jednorazowej dają szansę 400 (`s2` §4c: `[400, 900]`). Wspólny podpis kwoty miesięcznej i jednorazowej.
- Filtr wstępny `reconcileRequests` w `monitoring.ts` bez `deleted_at` (R7: „nie zrobione”).

## Próbowałem złamać, trzyma
- **Zarzuty ADV2-B po R7** (`adv2b/adv1–3.mts` uruchomione ponownie, każdy na osobnej kopii):
  - G2-dialog 200;
  - I1-a 200; I1-b: dzierżawa 50 i koniec 2029-06-30 zostają;
  - J11: soft delete → `cancelled`, ponowna prośba 201; opis technika zostaje; reopen zostaje;
  - G6 bez nazwy cudzego klienta; G5 409 `CONTRACTOR_ARCHIVED_FOREIGN`;
  - H1: ręczne 450/460/470 zostają przy wysyłce, `texts/reorder`, nagłówku i wersji; przepięcie A=null/B=650;
  - KPI przy G1: +0;
  - I10: 32 kombinacje formularza publicznego jak w raporcie;
  - I6: `confirmEarly` i odnowienie przed datą rozbudowy.
- **R7, zamrożenie** (`s2` §1, 14 wariantów): duplikat usług, NIP z `PL`/`pl`/kreskami, `"500"`, `"500,00"`, `24.0`, `"24"`, `" 4 "`, pusty string, ten sam `kind`, `contractorId: ""` → 200 bez zmian. Prawdziwa zmiana (`estimatedSetup: 0`) → 409 z polem. `objectId: 0` → 400. `PATCH /stage` → `REOPEN_BLOCKED`. Innymi trasami (H1 middleware, `offer-from-project` z `LEAD_CLOSED`, PATCH `/object`) pól zamrożonych nie da się zmienić.
- **R7, macierz `PUT /orders`** (`s1.out`): każde pojedyncze pole zmienia tylko swoją część migawki (kwota → linia ZDW; kamery; dzierżawa; długość → koniec; start → data zmiany i koniec). `"4400.00"` i `"12"` nie są traktowane jako zmiana. Odwrócona kolejność okresów nie zmienia etykiet. Dopisanie KD dodaje tylko „KD — nowa”.
- **Dwie rozbudowy przed wprowadzeniem pierwszej:** druga dostaje `SNAPSHOT_STALE`, po rebase +4 do 16 (okresy 8 + 4 + 4, ZDW 4800). Bez podwojenia.
- **R9:** długość 0/−1/121/12,5/„abc” → 400, `null`/`""` → `WIN_MISSING`, `"12"` → 201. Priorytet: oferta (24) przed szansą (36), a 36 z arkusza → 403. Handlowiec przy odnowieniu nadal `RENEWAL_NEEDS_OFFICE`, więc R9 nie otwiera obejścia `RENEWAL_NO_EXPANSION`. Wygrana wycofana (`CONTRACTOR_ARCHIVED_FOREIGN`) zostawia prośbę `pending` i zadanie `planned`, bo transakcja się wycofuje.
- **Stan „na dziś”** (`s5`):
  - okres zaplanowany obok trwającego dojrzewa w syncu dnia startu (8 → 12 kamer, KD), filtr `?service=kd` idzie za nim;
  - okres z `end_date = dziś` liczy się do końca dnia i znika następnego;
  - obiekt z samymi przyszłymi okresami trzyma D2;
  - `servicesSyncDue` poprawnie przechodzi przez północ przy zmianie czasu w marcu i październiku 2027.
- **Uprawnienia** (`s4` C):
  - handlowiec B dostaje 404 na PUT, `win`, `projects` i `project-request` szansy A;
  - technik dostaje 403 na karcie projektów szansy;
  - konto bez kluczy i handlowiec dostają 403 na `/monitoring/lead-requests` (reconcile idzie dopiero po `requireTechnical`);
  - konto z samymi zleceniami dostaje 403 na apply;
  - kontrahent archiwalny „niczyj” jest reaktywowany przez handlowca zgodnie z decyzją.
- **`deleteEvent`:** seria techniczna bez prośby, „usuń całą” → 200, 3 wystąpienia. Hak R7 działa tylko dla zadań z prośbą `pending`.
- **Importy:** `uzupelnij-kartoteke.ts --no-mf` i `import-obiekty-2026-11.ts` w trybie próbnym na kopii (`/tmp/claude-1000/bhl/imp.db`, raporty `uzup.md`/`imp.md`) przechodzą bez błędów. `tsc --noEmit` rc=0.
- **Mail** (nowy obiekt, rozbudowa z GI na obiekcie): jedna linia abonamentu, bez dubla GI (I9).
- **Draft umowy:** nie liczy dat końca (`contract-templates/*`), więc G3 go nie dotyczy.

## Nie sprawdzone
- Zadanie prośby zamienione w serię i usunięcie jednego wystąpienia: zapytanie o rodzeństwo w `s3` nie zwróciło wierszy (`series_id` po PUT z `recurrence`). Wyniku nie interpretuję.
- Formularz publiczny poza 32 kombinacjami ADV2-B. Analityka przy przyszłych okresach w zakresie dat: z kodu (`flagsFromServicesInRange` liczy okresy w zakresie, zgodnie z zamiarem).
