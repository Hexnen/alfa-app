# Bughunt 2026-11-I — skutki v1.25.0 dla BIURA i KARTOTEKI (backend, ac87447)

Rewir: rejestr usług (`src/lib/service-registry.ts`) i jego konsumenci, `object-services.ts`, `abonament-split.ts`,
`object-personnel-cost.ts`, `routes/objects.ts`, `routes/orders.ts` + `services/orders.ts` (formularz biura,
publiczny `routes/public.ts`), `order-mail.ts`, `analytics.ts`, `contractors.ts`, importy, migracje 0123–0125.
Bez napraw, same zarzuty. Pominięte jako znane: D10, D4-7 (QA-POPRAWKI), decyzje z PIPELINE-LEADOW-DECYZJE,
G1–G13 (BUGHUNT-G), samo „GI: Tak” z formularza publicznego bez okresu `gi` (otwarte pytanie 8 z D2).

Dowody: `app.request()` z prawdziwym `tabPermissionGuard` na KOPII bazy, skrypty w
`/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/bhi/`:
- `h1-snap.mts`: zrzut list, sum i analityki. Uruchomiony dwa razy na tej samej kopii: `ROOT=` worktree HEAD~1
  i `ROOT=` repo HEAD; wyniki w `h1-old.json` / `h1-new.json`. Worktree usunięty.
- `i1.mts` (sekcje A–K, log `i1.log`) i `i2.mts` (T1–T4, log `i2.log`).

Uruchomienie: `PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/bhi MF_OFFLINE=1 npx tsx
scripts/test-on-copy.ts <skrypt>` (`BHI_ONLY=A,C` zawęża sekcje). Konto: admin. Kopia: 388 obiektów (247 bieżących),
1 zlecenie, 2 szanse, okresy: kamery 308, sswin 281, ofi 59.

## I1 — WYSOKA: „Wprowadź do kartoteki” wprowadza migawkę z wygranej i pomija późniejszą edycję zlecenia
**Zarzut.** `PUT /orders/:id` (`routes/orders.ts:844`, `parseOrderPatch` w `services/orders.ts:216`) zmienia
`monthly_amount`, `camera_count` i `object_services` zlecenia, ale nie zmienia `service_changes`. Apply
(`routes/orders.ts:486–533`) liczy różnicę wyłącznie z tej migawki (`rebaseServiceChanges`). Zlecenie „zmiana”
z wygranej (kamery 8 → 12, ZDW 400 → 600). Biuro poprawia zlecenie na 750 zł, 16 kamer i dodaje SSWiN
(`PUT` → 200). Skutki (`i1 C`):
- `GET /orders/:id`: `monthlyAmount 750`, a `abonamentLines` = ZDW **600**, `serviceChanges.after` = 12 kamer, bez SSWiN.
- apply → **200**, etykiety „Kamery 8 → 12, ZDW 400 → 600”. Kartoteka po zapisie: 12 kamer, 600 zł, bez SSWiN.
  Zlecenie, mail i technicy mówią 16 kamer, 750 zł i SSWiN.

Nie ma też drogi, żeby poprawione warunki trafiły do kartoteki inaczej niż ręczną edycją obiektu.
**Kierunek.** PUT zlecenia z `service_changes` (przed `applied_at`) powinien przeliczać migawkę z nowych pól albo
odrzucać zmianę kwot, kamer i usług z komunikatem „popraw w arkuszu wygranej”.

## I2 — ŚREDNIA: anulowane zlecenie da się wprowadzić do kartoteki, a wprowadzenia nie da się cofnąć
**Zarzut.** Apply nie sprawdza `orders.status` (`routes/orders.ts:480–489`). Front `OrderApplyToObject.tsx` też
nie patrzy na status. Przebieg (`i1 C`):
- `PATCH /orders/416/status {cancelled}` → 200, potem apply → **200**: obiekt 4 → 10 kamer, ZDW 200 → 500,
  koniec umowy ustawiony.
- `DELETE /orders` po wprowadzeniu → 200. Okresy z notatką „Zlecenie ZL-…”, kwoty i koniec umowy zostają, a
  ślad wskazuje skasowane zlecenie.

Trasy „cofnij wprowadzenie” nie ma. Odkręcenie to ręczna edycja okresów, kwot i końca umowy, z wiedzą, co było
przed zmianą (jest tylko w `object_history.old_value`).
**Kierunek.** Apply tylko dla statusów `new/in_progress/completed` (409 dla `cancelled`). Przy anulowaniu albo
usunięciu wprowadzonego zlecenia: ostrzeżenie albo prosty „cofnij” z `object_history`.

## I3 — ŚREDNIA: zlecenie biura na ISTNIEJĄCY obiekt nigdy nie trafia do kartoteki
**Zarzut.** `createOrderInTransactionSync` dla `objectId` (`services/orders.ts:685–710`) nie liczy różnicy.
`kind` i `service_changes` zostają NULL (ustawia je tylko `leads.ts:3244`). Przebieg (`i1 B`):
- obiekt: 4 kamery, 200 zł; zlecenie biura: 12 kamer, `gi`, 900 zł → 201;
- obiekt bez zmian (zgodnie z regułą, że zlecenie nie zmienia obiektu);
- `apply-to-object` → **409** „Zlecenie nie ma zmian do wprowadzenia do kartoteki”.

Rozbudowa przyjęta przez biuro bez szansy (telefon, mail) ma więc tylko drogę ręczną. Do tego `intervention_group`
zlecenia = 1 przez sam okres `gi` w zakresie, choć obiekt GI nie dostaje.

Przy okazji: płatnik C2 z obiektem kontrahenta C1 → 201 bez ostrzeżenia. To luka E9 z ANALIZA-D2, nadal otwarta
w ścieżce biura (G6 dotyczy tylko wygranej).
**Kierunek.** Przy `objectId` liczyć `computeServiceChanges(stan obiektu, zakres zlecenia)` i zapisywać
`kind=zmiana` + migawkę (ten sam przycisk „Wprowadź”). Alternatywnie jawnie zablokować w formularzu biura i
odsyłać do szansy. Do tego kontrola obiekt ↔ płatnik.

## I4 — ŚREDNIA: formularz biura nie umie wpisać linii GI — kwota GI ląduje w ZDW albo OFI
**Zarzut.** Front (`OrderIntakeForm.tsx`, `OrderForm.tsx`) nie wysyła `monthlyGi` ani `monthlyOfi`. Backend rozbija
jedną kwotę `splitAbonament`. GI dostaje własną linię tylko w regule „sama GI” (`abonament-split.ts:131–141`,
`services/orders.ts:548–568`). Przypadki (`i1 A`):
- kamery + KD + WW + GI, 1000 zł → obiekt `monthly_zdw 1000`, `monthly_gi NULL`. W analityce przekrój „gi” ma ten
  obiekt z przychodem **0**, a „zdv” z 1000.
- OFI + GI, 5000 zł → całość w `monthly_ofi`.
- Z jawnym `monthlyGi: 200` (API) rozbicie działa: ZDW 800 / GI 200. Brakuje więc tylko pola w formularzu.

Decyzja właściciela brzmi: „GI liczona niezależnie — osobna linia”. Ten sam obiekt ma inne linie zależnie od
ścieżki (wygrana z oferty a formularz biura). Draft umowy ZDW bierze `monthly_zdw` (`contract-templates/zdw.ts:218`),
więc raz zawiera GI, raz nie (`i2 T3`: „KD+GI” → abonament 100, „sama GI” → pusty).
**Kierunek.** Pole „w tym GI” (i OFI) w formularzu biura. Przy mieszanym zakresie z GI bez podanej linii:
ostrzeżenie zamiast cichego przypisania do ZDW/OFI.

## I5 — ŚREDNIA: KPI „Wygrane” dla rozbudowy liczy cały abonament obiektu, nie przyrost
**Zarzut.** `WON_MONTHLY_SQL` (`leads.ts:601`) bierze `orders.monthly_amount`. Lejek w analityce (`analytics.ts:1528`)
bierze `leads.estimated_monthly`. Przy rozbudowie oba to łączny stan docelowy (decyzja „podaje się stan docelowy”),
przy odnowieniu `estimatedMonthly = wonMonthly(after)` (`leads.ts:3128`). Przebieg (`i2 T4`): obiekt z
abonamentem 4000 zł, rozbudowa o 1 kamerę do 4100 zł. `GET /leads/stats/pipeline` won.monthly: 900 → **5000**
(+4100, a sprzedaż to +100), `GET /analytics/lejek` won.monthly = 5000. Pulpit i ranking handlowców zawyżają
sprzedaż o abonament, który klient już płacił.
**Kierunek.** Dla `kind ≠ nowy_obiekt` liczyć `after − before` z `service_changes` / `won_changes` (łączne linie +
dzierżawa). Osobno pokazać „wartość portfela odnowionego”.

## I6 — ŚREDNIA: wprowadzenie z datą zmiany w przyszłości działa od razu (kwoty, flagi, waga CMA)
**Zarzut.** Apply sprawdza tylko zakres daty (`termDateError`, `routes/orders.ts:520`), a
`applyServiceChangesToObject` (`lead-readiness.ts:825–858`) zapisuje nowe kwoty i koniec umowy natychmiast. Okres
z przyszłym startem liczy się do flag od dziś (reguła D2 / E12). Przebieg (`i1 D`): wygrana z
`serviceStartDate = dziś+90`, apply dziś → 200. Obiekt **dziś** ma KD, 12 kamer, ZDW 700. Analityka dziś:
przychód 700, `serviceUnits` 13. Kwota nie jest okresowa (D2 §1.4), więc wyższy abonament przepisuje też przychód
wstecz. Klient płaci 400 zł jeszcze przez 3 miesiące.
**Kierunek.** Blokować apply przed `effectiveDate` (np. „wprowadź po <data>”) albo przynajmniej żądać potwierdzenia.

## I7 — ŚREDNIA: przekroje „zdv + ofi + gi” nie sumują się do „all” (GI bez usługi, dzierżawa przy samej GI)
**Zarzut.** Przekrój wybiera wiersze po flagach (`matchesService`, `analytics.ts:534–539`). Przychód idzie za linią
(`:427–431`, `:576`), a dzierżawa zawsze do ZDW. Komentarz w `analytics.ts:152` obiecuje „zdv + ofi + gi = all”.
Przypadki:
- `I sama GI` (`i1 I`): GI 200 + dzierżawa 40 → all **240**, gi 200, zdv brak. 40 zł znika ze wszystkich
  przekrojów.
- `PUT /objects` zdejmujący okres `gi` (`i1 F`) zostawia `monthly_gi 150`: all 450, zdv 300, gi — obiekt
  nieobecny. Nic tego nie sygnalizuje.
- `GET /objects?service=gi` nie znajduje obiektu z `monthly_gi 77` bez okresu `gi`, a suma listy go liczy (`i1 G`).

Dla OFI ten sam mechanizm był wcześniej, GI go powiela.
**Kierunek.** Przy zdjęciu ostatniego okresu GI/OFI pytać o zerowanie linii. Dzierżawę obiektu bez usługi ZDW
przypisywać do jego jedynej linii albo pokazywać osobny kubełek „bez przekroju”, żeby suma się zgadzała.

## I8 — ŚREDNIA: `PUT/POST /objects` przyjmuje ZDW/OFI jako tekst, ujemne i bez limitu, co psuje sumy analityki
**Zarzut.** `abonamentPatch` (`objects.ts:213–217`) przepuszcza `monthlyZdw`/`monthlyOfi` bez walidacji
(v1.25.0 dodało walidację tylko dla `monthlyGi`, bez górnej granicy z `term-limits`). Przebieg (`i2 T1`):
- `PUT {monthlyZdw: "abc"}` → 200, w bazie `typeof = text`. `GET /objects` → `monthlyValue "abc00"`.
  `/analytics/obiekty` i `/kontrahenci` → `totals.revenue = "947516.14…abc000"` (string). Jeden wiersz psuje sumy
  całej firmy.
- `PUT {monthlyZdw: -250, monthlyOfi: 1e12}` → 200. `POST /objects {monthlyZdw: -100}` → 201.
  `PUT {monthlyGi: 1e12}` → 200 (`i1 G`).

Przed v1.25 było tak samo (HEAD~1 ma ten sam `abonamentPatch`). Teraz jest jednak niespójne z GI, a obiekt
z linią spoza limitu blokuje wygraną i apply („Abonament: maksymalnie 1 000 000 zł”). Front wysyła liczby, więc
ryzyko dotyczy API, skryptów i asystenta.
**Kierunek.** `parseMoneyOrNull` + `MAX_MONTHLY_NET` dla wszystkich linii i dzierżawy w POST/PUT.

## I9 — NISKA: mail zlecenia wypisuje „Grupa interwencyjna” dwa razy (i wbrew odpowiedzi „Nie”)
**Zarzut.** `orders.intervention_group` jest pochodną okresu `gi` (`services/orders.ts:764`). Mail wypisuje okres
(„Grupa interwencyjna · od …”) i dodatkowo `included("Grupa interwencyjna", intervention)` (`order-mail.ts:581`).
Dla wideorecepcji ten drugi wpis jest tłumiony przy okresach (`:583`), dla GI nie.
- `i1 A`: 2 wystąpienia w zakresie usługi.
- `i2 T2`: zgłoszenie publiczne z „Grupa interwencyjna: Nie” i okresem `gi` w `objectServices` → zlecenie
  `intervention_group = 1`, w mailu dwie linie GI.

Kwoty w mailu to jedna łączna kwota (bez linii GI). To D10, nie zgłaszam.
**Kierunek.** `periods ? "" : included("Grupa interwencyjna", …)` jak przy wideorecepcji.

## I10 — NISKA: publiczny formularz zakłada dowolne usługi z rejestru i z dowolną datą wstecz
**Zarzut.** Whitelist `public.ts:38–70` przepuszcza `objectServices` bez ograniczenia kluczy i dat. Od v1.25 to
7 usług, w tym GI, OFI, KD i WW. Przykład (`i2 T2`): anonimowe zgłoszenie z `gi` od **2020-01-01** + `kd` →
obiekt `pending` z `has_gi`, `has_kd` i okresem GI od 2020. Kwota 300 zł trafia do ZDW, bo KD to linia ZDW
(`monthly_gi NULL`).

To nie jest pytanie o „GI: Tak”, tylko o surowe `objectServices`. Mechanizm był już wcześniej dla 4 usług.
Obiekt jest `pending`, więc do mianownika CMA nie wchodzi, ale po weryfikacji przez biuro zostaje z datami klienta.
**Kierunek.** W publicznym wejściu przyjmować tylko `kamery`/`wideorecepcja` (to, o co formularz pyta) i daty nie
wcześniejsze niż dziś.

## I11 — NISKA: ścieżka flagowa `PUT /objects {hasKd:false}` rozjeżdża cache z okresami
**Zarzut.** Przy body bez `services[]` flagi są zapisywane wprost (`objects.ts:1094`). Okres zostaje otwarty, a
nowy okres powstaje tylko dla `true` (`:1117`). Przebieg (`i1 F`): obiekt z okresem `kd`, `PUT {hasKd:false}` →
200, `has_kd = 0`, okres `kd:2024-01-01..` otwarty („ROZJAZD cache”). Po nocnym `syncAllObjectServiceFlags` znowu
`has_kd = 1`. Mechanizm sprzed v1.25 (dotyczył też `hasOfi` itd.), teraz obejmuje KD, WW i GI. Front używa
`services[]`, więc ryzyko dotyczy API i asystenta.
**Kierunek.** `has*: false` w ścieżce flagowej ma kończyć otwarte okresy tej usługi (data dziś) albo zwracać 400.

## I12 — NISKA (z kodu): skrypty kartoteki ignorują `monthly_gi`
**Zarzut.** `scripts/uzupelnij-kartoteke.ts` jest opisany jako idempotentny i do ponownego uruchamiania. Uznaje
obiekt za „bez abonamentu”, gdy `monthly_zdw` i `monthly_ofi` są NULL (`:274`, `:650`), a wartość liczy przez
`monthlyValueOf(zdw, ofi)` bez GI (`:416`). Obiekt z samą linią GI dostałby więc dopisany ZDW/OFI z wpływu
bankowego (podwójne liczenie). `import-baza-obiektowa.ts:894` i `import-obiekty-2026-11.ts:1182` odrzucają
`split.monthlyGi`. Dziś nie strzela, bo importy nie ustawiają `hasGi` (decyzja S2), ale reguła „sama GI” już jest
w `splitAbonament`.
**Kierunek.** Warunek „bez abonamentu” i sumy w skryptach przez `HAS_ANY_REVENUE_SQL` / `monthlyValueOf(…, gi)`.

## Sprawdzone — bez zarzutu
- **H1 regresja na prawdziwych danych** (HEAD~1 vs HEAD na tej samej kopii, `h1-*.json`): bez różnic w 388
  obiektach (`monthlyValue`, linie, flagi, `camera_count`, `type`). To samo dla sum listy obiektów
  (947 516,14 zł; ZDW 602 473,69; OFI 345 042,45), filtrów `?service=` (kamery 309, ofi 59, sswin 281),
  sum 628 kontrahentów, handlowców i spółek.
- Analityka `obiekty/kontrahenci/handlowcy` × `all/zdv/ofi` × `current/all`: `totals` identyczne, w tym jednostki
  CMA 401 i koszt CMA 211 848,31. Jedyna różnica to nowe puste kubełki GI/WW/KD w `serviceBreakdown`.
  `syncAllObjectServiceFlags` zmienia 0 obiektów w obu wersjach. Na kopii nie ma szans z „ochrona” ani zleceń
  z `intervention_group=1` (1 zlecenie, 2 szanse).
- Nowy obiekt z formularza biura: okresy KD/WW/GI, flagi zgodne z przeliczeniem od zera, `object_kind`, adres bez
  zdublowanego miasta („ul. Długa 7” + „Płock”), współrzędne z linku, `installation_type` (`i1 A`). Waga CMA:
  4 kamery + KD + WW = 6 jednostek, „KD bez kamer” = 1.
- Dwa zlecenia-zmiany na ten sam obiekt wprowadzone w odwrotnej kolejności (`i1 E`): drugie dostaje 409
  `SNAPSHOT_STALE` z czytelną listą. Po potwierdzeniu przyrosty się składają (12 kamer, ZDW 600, GI 300), bez
  podwojenia kamer.
- Cache flag po każdej operacji testu (`i1 K`): 0 rozjazdów poza I11.
- `objectKind`: pusty → NULL, >100 znaków / liczba → 400, wartość spoza słownika przyjmowana (tekst wolny wg
  kontraktu). `monthlyGi`: −1 / „abc” / „12,50” → 400, „” → NULL. Lista obiektów i `/contractors/:id/objects`
  zwracają `objectKind`, `monthlyGi`, `monthlyValue` z GI. `totalMonthlyGi` w sumie listy. Sumy kontrahentów
  z GI (`contractors.ts`).
- Obiekt nieaktywny z otwartymi okresami: poza `scope=current` i poza mianownikiem CMA (status).
- Migracje: świeża baza 0000 → 0125 OK (126 wpisów, 5 nowych kolumn `objects`). Drugie uruchomienie: no-op.
  `when` 0123–0125 rosnące (+1000).

## Nie sprawdzone / poza rewirem
- Eksport CSV: w rewirze backendu nie ma eksportu obiektów ani analityki (CSV tylko w `monitored-objects`).
- `seed-dev-year.ts` na świeżej bazie wymaga najpierw seeda spółek („Brak spółek w bazie”). Bez związku z v1.25.
- Poza rewirem (sprzed v1.25): na `data/alfa.db` brak wpisu migracji **0078** (`when` 1788695028930 < 0077,
  pominięta przez migrator), więc nie ma indeksu `hr_office_payroll_employee_month_company_uidx`. Hashe 0041,
  0043, 0049 i 0109 różnią się od plików (edytowane po zastosowaniu).
