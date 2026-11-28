# Retest 2026-11-28: naprawy backendu modułu Oferty (O1–O18), stan niezacommitowany

Tester-adwersarz, osobno od ekipy napraw. Sprawdzałem kod z `git diff` (`src/routes/offers.ts`, `src/lib/offer-calc.ts`,
`src/lib/offer-costs.ts`, `src/routes/warehouse.ts`, `scripts/test-offers.ts`), a nie opisy w `docs/BUGHUNT-2026-11-28-OFERTY.md`.
Kodu aplikacji ani `scripts/` nie zmieniałem.

**Środowisko.** Kopia bazy `scratchpad/retest-oferty/db/alfa.db` (migracje przeszły, poczta CMA wyłączona w kopii), osobny backend
na `127.0.0.1:4047` (już zatrzymany, ubity po PID). Konta z `seed.mts` pierwotnego bughuntu plus `seed2.mts`: `objViewer` (`objects: view`
+ `technical/oferty: view`, bez kosztów), towary w „kpl” i „m”, usługi w „godz” i „km”.
Skrypty: `scratchpad/retest-oferty/r1-family.mts` (rodzina wersji, numeracja), `r2-blocks.mts` (nowe blokady, O4/O6/O13),
`r3-costs.mts` (O3/O9/O12/O14/O18, wycieki), `r4-lead.mts` + `r4b-w4.mts` (wygrana szansy), `r5-proj.mts` (oferta z projektu),
`old/a1…a5.cjs` (skrypty pierwotnego bughuntu przepięte na 4047). W logu backendu nie było ani jednego 500.

**Zestawy testów repo** (na kopii przez `test-on-copy.ts`): `test-offers`, `test-offer-calc`, `test-lead-external-offer`, `test-lead-order`,
`test-leads`, `test-pipeline-faza0-orders`, `-faza1`, `-faza2-readiness`, `-faza2-review`, `-faza2-services`, `-faza3-review`, `-faza3`,
`-qa-b5`, `test-warehouse-pricing`: wszystkie zielone. `test-offers-perms` (wymaga żywego serwera) puściłem na kopii przeciw
backendowi 4047: zielony.

## Podsumowanie

| Waga | Liczba | Błędy |
|---|---|---|
| krytyczna | 0 | — |
| wysoka | 0 | — |
| średnia | 3 | R1, R2, R3 |
| niska | 5 | R4–R8 |

Werdykt: **najpierw naprawić R1 i R2** (obie poprawki są małe) **i podjąć decyzję w R3**. Reszta może iść osobną rundą.

---

## Błędy

### R1 — ŚREDNIA: wygrana z karty szansy akceptuje ZASTĄPIONĄ wersję (O1 domknięte tylko w zakładce Oferty)
**Kroki** (`r4-lead.mts` W1, W2). Szansa z ofertą w1 → Wyślij → Nowa wersja w2 (szkic albo wysłana). W zakładce Oferty w1 ma status
`superseded`, `POST /offers/w1/accept` → 409 `OFFER_SUPERSEDED`, link klienta do w1 → 410. Jednocześnie:
- `GET /leads/:id/win-prefill` pokazuje w1 jako `status: "sent", selectable: true`, karta szansy też ma w1 jako „sent”,
- `POST /leads/:id/win { offerId: w1 }` → **201**: w1 `accepted`, zlecenie i WZ z cenami w1, a NOWSZA w2 (także wysłana do klienta) → `rejected`
  przez `closeOtherOffers`.

**Skutek.** Ta sama reguła („akceptuje się najnowszą wersję”) obowiązuje w jednej ścieżce, a w drugiej nie. Zlecenie powstaje ze starych
cen, których klient nie mógł już nawet obejrzeć (link 410), a dokument, który klient faktycznie dostał (w2), zostaje oznaczony jako
odrzucony. Duplikatu zlecenia nie ma, bo `closeOtherOffers` zamyka resztę.
**Miejsce.** `src/routes/offers.ts` `acceptOfferWithOrderSync` (ok. 3934): sprawdza tylko `OFFER_FAMILY_ACCEPTED`, a `OFFER_SUPERSEDED` już nie.
`src/routes/leads.ts`: `offerEffectiveStatus` i `selectable` w win-prefill nie znają stanu „zastąpiona”.
**Naprawa.** W `acceptOfferWithOrderSync` wołać pełne `familyAcceptBlocker` (zastąpiona + zaakceptowana). W win-prefill ustawiać
`selectable: false` z powodem „zastąpiona przez …”. Jeśli właściciel chce zostawić handlowcowi wybór starszej wersji przy wygranej,
to trzeba to zapisać jako decyzję, a wtedy link do niej nie powinien dawać 410.

### R2 — ŚREDNIA: migawka sprzedawcy razem ze stawką prowizji wycieka przez historię obiektu
**Kroki** (`r3-costs.mts`, `r4b-w4.mts` W4). Oferta z obiektem i handlowcem (stawka 10%) → Wyślij. Konto `objViewer`
(`objects: view`, bez `technical/oferty-koszty`) → `GET /api/activity/object/:objectId` → 200, a w wpisie `field: "seller_snapshot"`
`newValue` zawiera pełny JSON: `{"company":{…},"preparedBy":"Ola BH-A",…,"salesCommissionPct":10}`.
**Skutek.** `salesCommissionPct` jest na liście pól kosztowych (`OFFER_COST_FIELDS`), a `sellerSnapshot` w odpowiedzi oferty celowo jest
bez stawki. Dziennik obiektu oddaje ją każdemu, kto widzi obiekty. Do tego w historii obiektu pojawia się wpis techniczny z surowym JSON-em
(zależy od tego, jak front renderuje `newValue`).
**Miejsce.** `src/routes/offers.ts` `writeSellerSnapshotSync` (`objectId: offer.objectId`, JSON z `salesCommissionPct` w `newValue`);
`src/routes/activity.ts:69` oddaje wszystkie wpisy obiektu.
**Naprawa.** Najprościej: migawkę zapisywać z `objectId: null` (wtedy nie trafia do historii obiektu) i/lub osobnym `entity_type`
(np. `offer_snapshot`), czytać po nim. Ewentualnie wycinać `field = 'seller_snapshot'` w `activity.ts`. Docelowo kolumna
`offers.seller_snapshot`, tak jak zapisano w „Naprawy — backend”.

### R3 — ŚREDNIA (decyzja do potwierdzenia): sam SZKIC nowej wersji gasi link klienta i blokuje akceptację wysłanej oferty
**Kroki** (`r1-family.mts` §1). w1 wysłana i udostępniona → klik „Nowa wersja” (szkic w2, nic nie wysłane) → link klienta do w1
od razu daje **410** „Ta oferta została zastąpiona nowszą wersją — poproś handlowca o aktualny dokument”, a akceptacja w1 → 409.
Dopiero usunięcie szkicu przywraca link.
**Skutek.** Typowa sytuacja wygląda tak: klient czyta ofertę, a handlowiec zaczyna szykować poprawki. Od tej chwili klient trafia
na komunikat o nowszym dokumencie, którego nikt mu nie wysłał. Przypadkowy klik „Nowa wersja” ma ten sam skutek. Kontrakt mówi
„także szkic”, więc działa to zgodnie z opisem, ale skutek uboczny jest dotkliwy, a ochronę przed dublem i tak już daje O16
(najwyżej jeden szkic w rodzinie) razem z blokadą `OFFER_FAMILY_ACCEPTED`.
**Miejsce.** `supersededByOf` (`offers.ts` ok. 949): liczy każdą nowszą wersję, niezależnie od jej statusu.
**Naprawa (propozycja).** Za zastępującą uznawać tylko nowszą wersję `sent` albo `accepted`. Przy szkicu: link działa, a akceptacja w1
przechodzi (szkic można potem usunąć albo zostawić) albo jest blokowana osobnym kodem „w rodzinie trwa edycja wersji …”.
Do decyzji właściciela.

### R4 — NISKA: odrzucona nowsza wersja dalej „zastępuje” starszą
**Kroki** (`r1-family.mts` §2). w1 i w2 wysłane → klient odrzuca w2 (`/reject` 200) → w1 nadal `superseded`, link 410, akceptacja 409
`OFFER_SUPERSEDED`. Jedyne wyjście to w3 jako kopia w1 i ponowna wysyłka.
**Miejsce.** `supersededByOf`. **Naprawa.** Pomijać wersje `rejected` (razem z R3: liczyć tylko `sent`/`accepted`).

### R5 — NISKA: ofertę można przepiąć na szansę z kosza, a potem nie da się jej już odpiąć
**Kroki** (`r3-costs.mts` TRASH-LINK). Admin: `PUT /offers/:id { leadId: <szansa w koszu> }` → **200** (`leadId` zapisany).
Następne `PUT { leadId: null }` → 409 `LEAD_IN_TRASH`, dodanie pozycji → 409. Oferta jest zamrożona, dopóki ktoś nie przywróci cudzej szansy.
`POST /offers` z tą samą szansą po cichu zeruje `leadId`, więc obie ścieżki zachowują się różnie.
**Miejsce.** `offers.ts` `PUT /:id` (ok. 2338): `assertOfferClientMatchesLead` nie sprawdza `deletedAt`. Sam błąd przepięcia jest starszy,
dopiero blokada O6 zrobiła z niego pułapkę.
**Naprawa.** 400 przy przepięciu na szansę w koszu (jak `Szansa #N nie istnieje`).

### R6 — NISKA: licznik numerów łapie numery z dowolnego tekstu w dzienniku
**Kroki** (`r1-family.mts` §7e). Pozycja ręczna o nazwie „Zgodnie z OF/2026/07/950 (poprzednia oferta)” w ofercie OF/2026/07/001.
Następna oferta lipcowa dostaje **OF/2026/07/951**. To samo dzieje się z tytułami sekcji i każdym `summary`, które cytuje tekst użytkownika
(O18 dopisało nazwy pozycji i sekcji do dziennika).
**Miejsce.** `nextOfferNumberSync` (`offers.ts` ok. 750): regex po całym `summary` wpisów `entity_type='offer'`.
**Naprawa.** Brać tylko wpisy `action IN ('created','deleted')` oraz `field = 'number'` (`newValue`/`oldValue`) i zakotwiczyć wzorzec
(„Utworzono ofertę …”, „Usunięto ofertę …”, „Utworzono wersję …”). Docelowo tabela liczników.

### R7 — NISKA: oferta z projektu rozwija pakiet bez kontroli ilości całkowitej
**Kroki** (`r5-proj.mts`). Pakiet z `qtyPerParam: 0,5` dla towaru w „kpl” (domyślne `qtyRound: none`) → `POST /offers/from-monitoring/1`
(55 kamer) → **201**, pozycja „27,5 kpl”. Błąd wychodzi dopiero przy wysyłce (400 `OFFER_QTY_NOT_INTEGER`). Dodanie tego samego pakietu
przez `POST /:id/sections` od razu daje 400 (zgodnie z kontraktem).
**Miejsce.** `offers.ts` `/from-monitoring` (ok. 4410, `drafts.forEach` bez `assertWholeQtySync`). Z kodu wynika, że ten sam brak ma
`src/routes/lead-projects.ts` (rozwinięcie `expandProjectPackage`), czego nie odtwarzałem.
**Naprawa.** W obu ścieżkach `assertWholeQtySync` albo ostrzeżenie w `warnings`. Przy zapisie pakietu warto ostrzegać o niecałkowitym
mnożniku dla towaru w jednostce niepodzielnej bez `qtyRound: up`.

### R8 — NISKA (wniosek z potwierdzonej arytmetyki O3): pozycja ręczna bez kosztu wypada z progu minimalnej marży i z prowizji
O3 liczy marżę, `belowMinMargin` i prowizję wyłącznie z pozycji o znanym koszcie (sprawdzone co do grosza, niżej). Skutek uboczny:
sprzęt dodany jako pozycja ręczna bez kosztu i sprzedany poniżej kosztu po prostu znika z kontroli. Próg minimalnej marży się nie zapala,
a prowizja wychodzi wyższa niż przy uczciwym koszcie. Wcześniej taka oferta pokazywała „—”. Żadna trasa nie bramkuje po `belowMinMargin`
ani nie zapisuje prowizji, więc skutek jest wyłącznie informacyjny. Wystarczy, że front wyraźnie pokaże „marża bez N pozycji” (`missingCostCount`),
a właściciel uzna to za akceptowalne.

---

## Hipotezy i uwagi (bez potwierdzenia albo poza zakresem)

- **H1.** `familyBase` = `split("-w")[0]`. Numer niestandardowy (np. „OF/2026/11/123-wawa”) trafia do rodziny „OF/2026/11/123”:
  jego wersja dostaje numer „…/123-w2” i oznacza niezwiązaną ofertę „…/123” jako zastąpioną (`r1-family.mts` §8, odtworzone po ręcznej
  zmianie numeru w kopii). API numeru nie zmienia (`PUT { number }` jest ignorowane), a w bazie dev wszystkie 6 ofert ma format standardowy,
  więc dziś problem nie występuje. Groźne przy imporcie z V-Tools. Lepiej użyć `/-w\d+$/`.
- **H2.** Zmiana numeru szkicu przy zmianie miesiąca (O11) zmienia adres `/offers/number/:slug`. Zapisany link wewnętrzny do szkicu przestaje
  działać (z kodu, nie testowane).
- **H3.** Nowa formuła O14 (cena po rabacie zaokrąglana przed mnożeniem) może przesunąć o grosze kwoty JUŻ wysłanych i zaakceptowanych ofert
  z rabatem pozycji. W bazie dev nie ma ani jednej pozycji z rabatem ani ceny z więcej niż 2 miejscami po przecinku, więc dziś bez skutku.
- **H4.** `status: "superseded"` to nowa wartość w odpowiedziach `GET /offers` i `GET /offers/:id`. Front (inna ekipa) musi ją znać, w tym
  filtr i etykiety. `?status=sent` dalej zwraca też zastąpione (opisane w decyzjach).
- **U1.** O6: `POST /:id/reject` oferty szansy z kosza przechodzi (200). Kontrakt tego nie obejmuje, a skutek jest kosmetyczny.
- **U2.** O2: na starej pozycji „1,5 szt” zmiana ceny albo nazwy daje 400 „najpierw popraw ilość”. Komunikat jest czytelny, usunięcie
  pozycji i zmiana innych pozycji działają. Akceptowalne.

## Ocena trzech przerobionych starych przypadków w `scripts/test-offers.ts`

1. **Główny przepływ akceptacji** (dawniej akceptacja w1 przy istniejących w2/w3): teraz akceptowana jest w2 po usunięciu szkicu w3,
   a kaskada usuwania przeszła przed akceptację. Zmiana wynika wprost z O1 (w1 jest zastąpiona). Kwoty zlecenia nadal są porównywane
   z kwotami akceptowanej oferty (w2 to kopia w1), a test dostał nowe asercje: 409 dla w1, link w2 po usunięciu w3, jedno zlecenie
   w rodzinie, aneks → `OFFER_FAMILY_ACCEPTED`. **Uzasadnione, pokrycie nie spadło.** Brakuje tylko przypadku R1 (wygrana z zastąpioną).
2. **„Oferta z samą sekcją opcjonalną daje się wysłać”** → teraz 400 `OFFER_SEND_INCOMPLETE`, a stan „wysłana” jest wymuszany przez bazę,
   żeby dalej testować obronę w głąb `share` (409 przy braku pozycji wliczonych). Zmiana wynika wprost z O13. **Uzasadnione.**
3. **„Opcja + niewybrany wariant wysłana”**: to samo co w punkcie 2. **Uzasadnione.**
   Dopisany `clientName` w siedmiu `POST /offers` jest wymagany przez O13 i niczego nie zmienia w tym, co testy sprawdzają.

Żaden z trzech nie zamiata regresji.

## Sprawdzone i czyste

- **O1** (zakładka Oferty): w2 wysłana → w1 `superseded` + `supersededBy`, `share` w1 → 409, link w1 → 410 bez kwot, akceptacja w1 → 409.
  Usunięcie szkicu nowszej wersji przywraca link i status `sent`. Akceptacja → aneks (wersja) → wysyłka → akceptacja aneksu → 409
  `OFFER_FAMILY_ACCEPTED`, zaakceptowana zostaje `accepted`, w rodzinie jest jedno zlecenie. Trzy równoległe akceptacje tej samej oferty:
  dokładnie jedna 200 i jedno zlecenie. Równoległe `version` + `accept`: 201 + 409. DELETE zaakceptowanej → 409. Wygrana szansy aneksem
  rodziny, w której jest akceptacja z zakładki Oferty → 409 `OFFER_FAMILY_ACCEPTED` z kodem, szansa bez zmian. Warianty szansy to osobne
  oferty z osobnymi numerami (osobne rodziny), więc nie są mylone z wersjami.
- **O2**: towar „szt”/„kpl” z ułamkiem → 400 z nazwą pozycji. Towar „m”/„mb”, usługi „godz”/„km”, pozycja ręczna „szt 1,5” → 201.
  Nadpisanie j.m. pozycji na „m” nie omija reguły kartoteki. Pakiet: 4 kamery × 0,5 kpl → 201, 5 kamer → 400, reexpand do 7 → 400
  i sekcja zostaje nietknięta. Stara wysłana oferta z 1,5 szt: akceptacja → 400 z kodem (nie 500), nowa wersja → poprawa ilości → wysyłka 200.
  `2.0000001` zaokrągla się do 2 i przechodzi.
- **O13, legalne przepływy**: sam abonament, sama dzierżawa (jednorazowo 0, rata 191,10), prospekt bez kontrahenta (nazwa z szansy),
  kontrahent z pustym `clientName`, gratis 0 zł obok płatnej pozycji: wszystko się wysyła. Blokowane są: klient ze spacji, rabat 100%,
  same opcje. Brak terminu → 30 dni od dziś albo od przyszłej daty oferty, z komunikatem.
- **O3**: mieszanka (towar z rabatem pozycji, usługa, ręczna z kosztem i bez, towar bez ceny zakupu, sekcja opcjonalna, rabat dokumentu 5%,
  handlowiec 10%). `missingCostCount = 2`, `marginRevenue = 1502,90`, `oneTimeCost = 940`, marża 562,90, prowizja 56,29, kwota klienta
  1882,90: wszystko zgodne z ręcznym wyliczeniem. Usługa z kosztem 0 nie liczy się jako brak. `PUT unitCost: null` z kluczem → brak.
  Same pozycje bez kosztu → `margin: null`, `marginRevenue: 0`. Dzierżawa: rata z pełnej oferty, marża ze znanych.
- **Wycieki kosztów** (tech, viewer, objViewer): szczegóły, lista, `/number/:slug`, `reprice-preview`. Handlowiec bez klucza: karta szansy,
  `?leadId`, win-prefill. Link publiczny: zero pól kosztowych, nowe pola O3 też są wycinane. Jedyny wyciek to R2.
- **O4**: wersja oferty nieprzeterminowanej dostaje datę dziś i ten sam okres (30 dni). Termin równy dacie daje 0 dni.
- **O6**: oferta szansy w koszu: edycja, wysyłka, `share`, akceptacja → 409, link klienta → 404. Po przywróceniu: wysłana zostaje zamrożona
  (409 „zamknięta”, bez `LEAD_IN_TRASH`), wersja 201, `acceptBlocker` = „z karty szansy”.
- **O9**: po zmianie adresu spółki, nazwiska i stawki handlowca wysłana albo zaakceptowana oferta pokazuje dane z migawki: adres, `preparedBy`,
  prowizja liczona starą stawką. Strona klienta też bierze adres z migawki. `sellerSnapshot` w API nie ma stawki.
- **O10, O15, O16** (`old/a1`, `old/a4`): niepoprawne daty → 400, dzierżawa 100 000 mies. → 400, podwójna „Nowa wersja” → 201 + 409.
- **O11**: szkic przeniesiony na inny miesiąc dostaje numer z tego miesiąca, a po powrocie kolejny numer (bez reuse). Wersja zachowuje numer
  rodziny. Przełom roku: OF/2026/12/002 i OF/2027/01/001. Pięć równoległych POST → pięć różnych numerów.
- **O12**: konto bez klucza: `unitCost` w PUT ignorowany, w POST towaru koszt z kartoteki.
- **O14**: `effectiveUnitPrice` jest na pozycjach wewnętrznie i publicznie. 9,99 × 7 z rabatem 12,5% daje 61,18 (`old/a1`).
- **O18**: dodanie, zmiana i usunięcie pozycji oraz zmiana sekcji są w dzienniku. Koszt bez kwot („koszt jedn. zmieniony”).
- **Sąsiedztwo**: wygrana szansy najnowszą wersją → 201, oferta `accepted`, szkic WZ (status draft, 3 szt), zlecenie z linią
  „Wdrożenie wg oferty nr …: 1 470,00 zł netto”, kwoty szansy (`estimated_setup` 1470, `estimated_monthly` 150) zgodne z ofertą przed wygraną,
  po niej i po aneksie. Zestawy `test-lead-external-offer`, `test-lead-order`, `test-pipeline-*` zielone.
- **Zamrożenie** (`old/a2` §1): 11 mutacji wysłanej oferty → 409. Zmiana ceny w magazynie nie rusza kwot.

---

## Naprawy (2026-11-28, po retescie)

Zakres: `src/routes/offers.ts`, `src/routes/leads.ts` (win-prefill i odnowienie), `src/routes/lead-projects.ts` (R7),
`src/routes/activity.ts` (R2, filtr), `src/lib/offer-calc.ts` + `offer-costs.ts` (R8); front: `OfferEditor.tsx`, `Oferty.tsx`,
typy w `lib/api.ts`, `sales/LeadWinSheet.tsx` (punktowo). Bez migracji i bez zmian `schema.ts`.

### Definicja „zastąpiona” (R3 + R4) i los szkicu
- **Wersja jest zastąpiona wyłącznie wtedy, gdy w jej rodzinie istnieje NOWSZA wersja w stanie „wysłana” albo „zaakceptowana”.**
  Sam szkic nowszej wersji niczego nie zastępuje: link klienta do wysłanej w1 działa, w1 da się zaakceptować (zakładka Oferty)
  albo wybrać przy wygranej. Nowsza wersja **odrzucona** też nie zastępuje — po odrzuceniu w2 w1 wraca do „wysłana” (link, akceptacja).
  `supersededByOf` filtruje rodzinę po `status IN (sent, accepted)`; to samo wylicza lista, szczegóły, link publiczny (410), `share` (409)
  i blokada akceptacji.
- **Szkic w2 po akceptacji w1** (zakładka Oferty): akceptacja w1 jest dozwolona, szkic **zostaje szkicem**. Szczegóły oferty mają nowe
  pole `offer.familyAccepted: {id, number} | null`, a edytor pokazuje na szkicu baner „W tej rodzinie zaakceptowano już wersję 1 … można
  wysłać jako korektę, nie da się zaakceptować” z przyciskiem do zaakceptowanej. Wysłanie takiej wersji jest dozwolone (to istniejąca
  decyzja „aneks/korekta”), akceptacja → 409 `OFFER_FAMILY_ACCEPTED`, więc drugie zlecenie nie powstanie. Wysłana korekta NIE oznacza
  zaakceptowanej w1 jako zastąpionej (zastąpiona może być tylko wysłana). W ścieżce szansy szkic i tak zamyka `closeOtherOffers` (→ odrzucona).
- Front: okno „Nowa wersja” (teraz z potwierdzeniem) mówi, że wysłana wersja zostaje ważna dla klienta do czasu wysłania nowej;
  okno „Wyślij” wersji ≥ 2 mówi, że poprzednia wysłana stanie się zastąpiona (albo — przy `familyAccepted` — że to korekta bez akceptacji);
  baner „zastąpiona” mówi „zastąpiona wersją N, wysłaną do klienta”.

### Status R1–R8
| Błąd | Status | Co zrobiono |
|---|---|---|
| **R1** | naprawiony | `acceptOfferWithOrderSync` woła pełne `assertOfferFamilyAcceptableSync` (zastąpiona + zaakceptowana w rodzinie) — to samo co `POST /:id/accept`. Odnowienie bez zlecenia (`POST /leads/:id/win`, tryb renewal) też je woła. `win-prefill`: zastąpiona wersja ma `selectable: false`, `reason: „Zastąpiona wersją … — wybierz najnowszą wersję”` i nowe pole `supersededBy`; domyślnie wybrana jest aktualna wersja; `win` z w1 → 400 z tym powodem, szansa bez zmian. Oferty V-Tools (ujemne id) dostają `supersededBy: null` — bez zmian w regułach (`test-lead-external-offer` zielony). Arkusz wygranej pokazuje pigułkę „Zastąpiona” i powód; podpowiedź „pozostałe oferty zostaną zamknięte” liczy też zastąpione. |
| **R2** | naprawiony | Migawka sprzedawcy zapisywana jako `entity_type = 'offer_snapshot'` z `objectId = null` — żadna trasa dziennika (historia obiektu, karta szansy, historia wydarzenia, feed kalendarza, Kadry) tego typu nie czyta; odczyt tylko w `readSellerSnapshotSync` (czyta też stare wpisy `offer`, które istnieją jedynie w kopiach testowych). Dodatkowo `/activity/object/:id` odfiltrowuje `field = 'seller_snapshot'`. Stawka prowizji **zostaje** w migawce: jest potrzebna do odtworzenia prowizji wysłanej oferty w widoku wewnętrznym (O9, pole kosztowe, wycinane bez klucza), a po R2 nie ma do niej drogi poza tym odczytem. Przejrzane trasy: `activity.ts` (object, recent), `leads.ts` (oś czasu: tylko `lead` + `calendar_event`), `calendar.ts` (historia wydarzenia), `hr-activity.ts` (typy HR), `analytics.ts` (`lead`), `lead-projects.ts`, kopia zapasowa (admin). |
| **R3** | naprawiony (decyzja wyżej) | Szkic nie zastępuje; akceptacja w1 przy szkicu w2 dozwolona, szkic zostaje z `familyAccepted`. |
| **R4** | naprawiony | Odrzucona nowsza wersja nie zastępuje. |
| **R5** | naprawiony | `PUT /offers/:id { leadId: <szansa w koszu> }` → 400 „Szansa #N jest w koszu — nie można do niej podpiąć oferty”. Szkic przypięty do szansy z kosza da się odpiąć (`PUT { leadId: null }` omija blokadę `LEAD_IN_TRASH`, każda inna zmiana dalej 409). Nowe pole `offer.leadInTrash: boolean` w szczegółach; edytor używa go zamiast rozpoznawania po treści `acceptBlocker` (kod 409 zostaje jako zapas) i ma w banerze kosza przycisk „Odepnij od szansy” (szkic, konto z edycją, poza trybem handlowca). |
| **R6** | naprawiony | `nextOfferNumberSync` bierze z dziennika tylko wpisy, których `summary` ZACZYNA się od „Utworzono ofertę / Usunięto ofertę / Utworzono wersję <numer>”, oraz `old_value`/`new_value` wpisów `field = 'number'` (O11) dopasowane w całości. Nazwy pozycji i tytuły sekcji nie podbijają licznika. |
| **R7** | naprawiony | Oferta z projektu (`/offers/from-monitoring` i „Oferta z projektu” na karcie szansy, `lead-projects.ts`) zaokrągla ilość TOWARU w jednostce niepodzielnej **w górę** do całości (`roundUpProjectDraftQtys`) i dopisuje do `warnings` wyliczoną wartość („z pakietu wyszło 27,5 kpl — zaokrąglono w górę do 28 kpl”). Uzasadnienie: ilość wylicza mnożnik pakietu, nie handlowiec; niedobór sprzętu wyszedłby przy montażu, a odrzucenie całej oferty z projektu byłoby gorsze. Ręczne dodanie pakietu (`POST /:id/sections`) dalej daje 400 (tam handlowiec poprawia parametr). Ostrzeżenia przy zapisie pakietu — nie robione. |
| **R8** | naprawiony (informacyjnie) | `totals.minMarginCheck: "ok" | "below" | "unverified" | "none"` (pole kosztowe). `unverified` = marża z pozycji o znanym koszcie spełnia próg, ale część pozycji nie ma kosztu. Edytor: pod marżą „niepełna: N pozycji bez kosztu — próg min. marży niepotwierdzony”, prowizja z dopiskiem „z niepełnych danych” i wyjaśnieniem w dymku; lista ofert: marża „≈ 24,5%” na bursztynowo z dymkiem. Bez nowych blokad. |
| Strona klienta | już było | `GET /public-offer/:token` bierze spółkę z `offer.sellerSnapshot.company` (od napraw O9), `PublicOffer.tsx` czyta `company` z odpowiedzi — sprawdzone testem „O9: strona klienta też bierze spółkę z migawki”. |

H1 (rodzina po `split("-w")`) — bez zmian, poza zakresem.

### Testy
- Nowe przypadki: `scripts/test-offers.ts` blok „RETEST 2026-11-28” (R1 przez `acceptOfferWithOrderSync`, R2 z trasą `/activity/object`,
  R3, R4, R5, R6, R7, R8) + przerobione dwa stare asercje O1 („w1 superseded od szkicu w2”, „link w2 po szkicu w3 → 410”) na nową
  definicję. `scripts/test-lead-order.ts`: R1 w ścieżce szansy (szkic w2 → w1 do wyboru; wysłana w2 → w1 `selectable: false`, domyślnie w2,
  `win` z w1 → 400, wygrana w2 zamyka w1).
- `tsc` backend i `frontend/tsconfig.app.json` czyste. Na kopii (`test-on-copy.ts`): test-offers 370 OK, test-offer-calc 109, test-leads 147,
  test-lead-order 82, test-lead-external-offer 107, test-pipeline-faza3 196, -faza3-review 110, -qa-b5 50, test-bughunt-11-l 102,
  -11-r7 56, test-order-mail 105, test-perms-audit 47 — zero FAIL. eslint zmienionych plików: tylko 2 stare błędy w `TextBlockRow`.
- Skrypty retestu (kopie w `scratchpad/fix-retest/`, backend 4049 na bazie `retest-oferty/db`): R1 (W2: 400 „Zastąpiona…”, prefill
  wybiera w2), R2 (wpis migawki w historii obiektu: brak), R5 (400 / odpięcie 200), R6 (§7e ok), R7 (28 kpl, wysyłka 200) — błędy już się
  nie odtwarzają. Zmienione oczekiwania: §1d/§2 `r1-family` i W1 `r4-lead` zakładały starą definicję (szkic zastępuje) — teraz akceptacja
  w1 przy szkicu w2 przechodzi zgodnie z decyzją. §8 (H1) wymaga ręcznej zmiany numeru i nie jest idempotentny na tej kopii.
- Przeglądarka (`fix-retest/ui-fix.cjs`, zrzuty `fix-retest/shots/fix-0*.png`): w1 przy szkicu w2 „Wysłana”, Akceptuj aktywny, okno
  „Nowa wersja” z wyjaśnieniem; po wysłaniu w2 w1 „Zastąpiona wersją 2” z banerem; arkusz wygranej: w1 z pigułką „Zastąpiona”, radio
  wyłączone, zaznaczona w2; baner kosza z „Odepnij od szansy” (po kliknięciu `leadId = null`); szkic obok zaakceptowanej w1 z banerem
  `familyAccepted`; marża „niepełna … próg min. marży niepotwierdzony”. Backend 4049 ubity po PID, przeglądarki zamknięte.

### Otwarte
- Karta szansy (`leads.ts` `offerRows`/`offerEffectiveStatus`, front `components/sales`) nadal pokazuje zastąpioną wersję jako „wysłana”
  (poza zakresem frontu tej rundy) — arkusz wygranej już jej nie pozwala wybrać.
- R7: ostrzeżenie przy ZAPISIE pakietu o niecałkowitym mnożniku dla towaru niepodzielnego bez `qtyRound: up` — nie robione.
- Docelowo kolumna `offers.seller_snapshot` i tabela liczników numerów (migracje) — bez zmian.
