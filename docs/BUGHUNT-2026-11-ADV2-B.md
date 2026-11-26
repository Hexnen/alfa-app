# Bughunt 2026-11 ADV2-B: druga fala na poprawki backendu (Ekipy A, B, A2)

Rewir: niezacommitowane zmiany w `src/**` i `scripts/**` na HEAD ac87447 (G1–G13, H1, I1–I12, J4, J5, J11). Nie naprawiałem niczego, tu są same zarzuty. Znanych ograniczeń z `BUGHUNT-2026-11-NAPRAWY.md` (kwoty nieokresowe, odnowienie z przyszłą datą, `reexpand`, readiness l. 404/480, „cofnij wprowadzenie”) nie zgłaszam.

Dowody (scratchpad sesji `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/adv2b/`):
- `adv1.mts`, `adv2.mts`, `adv3.mts` to scenariusze `app.request()` na kopii bazy, uruchamiane przez `MF_OFFLINE=1 PATH=…node v22… TMPDIR=/tmp/claude-1000/adv2b npx tsx scripts/test-on-copy.ts <skrypt>`. Wyniki są wypisywane w liniach `## …`.
- `head1.mts` to te same scenariusze na worktree HEAD (porównanie „przed”). Worktree został usunięty.
- `g3.mts` porównuje regułę końca umowy na froncie i w backendzie (czyste funkcje).
- Kopia bazy tylko do odczytu: `/tmp/claude-1000/adv2b/ro.db` (zapytania SQL o dane rzeczywiste).

Dane rzeczywiste (kopia): 382 obiekty, 643 okresy usług. Okresów z przyszłym startem jest 0, zakończonych 0, `start_estimated` 147. 21 obiektów nie ma okresów, 39 okresów kamer ma `camera_count = NULL`, 141 obiektów jest nieaktywnych. Zleceń jest **0**, szans 7 (wszystkie w koszu), ofert 6. Z tego wynika, że `cacheFlagsFromServices` ≡ `flagsFromServices` dla każdego istniejącego obiektu (bez okresów zaplanowanych `running = notEnded`). Na danych z dziś I6 nie zmienia żadnej flagi, kamer, wagi CMA ani sumy. Potwierdza to zrzut 0 różnic Ekipy A2. Regresje są w ścieżkach, nie w obecnych danych.

---

## ADV2B-1 — WYSOKA: po wygranej nowego obiektu „Edytuj szansę” (LeadDialog) zawsze kończy się 409 `LEAD_WON_FROZEN`
**Zarzut.** Wygrana prospekta zakłada kontrahenta i obiekt (`leads.contractor_id`, `object_id`), ale zostawia `prospect_nip`. `LeadDialog.tsx:554–562` wysyła pełny payload: przy kontrahencie `prospectNip: null`, a przy szansie „nowy obiekt” `objectId: null` (`existingObject ? objectId : null`). `assertWonLeadFrozen` (`src/routes/leads.ts:1555`) widzi w tym „zmianę” NIP-u i obiektu. Każdy zapis z okna edycji jest odrzucany, także sama notatka, tytuł, data zamknięcia, opiekun czy kontakt na obiekcie. Wyszarzenie pól w UI nic nie daje, bo wartości i tak idą w body. Na HEAD ten sam zapis po cichu zerował `objectId` wygranej szansy (pierwotny G2). Poprawka zamieniła ciche psucie danych w twardą blokadę legalnej edycji. Według decyzji nadrzędnej („UX ponad wszystko”) to regresja. Dotyczy najczęstszego przypadku: nowy klient, nowy obiekt.
**Dowód.** `adv1.mts` §1: `G2-dialog-PUT (tylko notatka): 409 LEAD_WON_FROZEN fields ["prospectNip","objectId"]`. Z `objectId` i NIP-em z wiersza wychodzi 200, sam `{notes}` też daje 200. HEAD (`head1.mts`): `put 200, objAfter null`.
**Kierunek.** Front przy `wonFrozen` nie wysyła zamrożonych pól (albo wysyła wartości z wiersza). Backend może dodatkowo traktować `null` w zamrożonym polu szansy z `orderId` jako „bez zmian”.

## ADV2B-2 — WYSOKA: zlecenia biura na istniejący obiekt nie da się już edytować (400 `CAMERAS_BELOW_OBJECT` przy poprawce telefonu)
**Zarzut.** I3 przy przyjęciu zlecenia traktuje liczbę kamer mniejszą niż w kartotece łagodnie: „bez zmiany kamer” (`src/services/orders.ts:789`). Formularz biura podaje w tym polu liczbę **montowanych** kamer („Zlecenie mówi, ile kamer się montuje”, `OrderIntakeForm.tsx` ok. l. 275). Zlecenie „montaż 4 kamer” na obiekt z 8 kamerami powstaje więc jako `kind=zmiana`. Przeliczenie I1 w `PUT /orders/:id` (`src/routes/orders.ts:933–946`) jest jednak ostre, a do tego włącza się przy samej **obecności** klucza, nie przy jego zmianie (`TERM_KEYS.some((k) => k in fields)`). `OrderForm` zawsze wysyła pełny payload, z `cameraCount` włącznie. Skutek: każda późniejsza edycja takiego zlecenia, nawet poprawka telefonu kontaktu, kończy się 400.
**Dowód.** `adv1.mts` §3: `I3-a … 201 kind "zmiana"`, potem `I1-a PUT /orders (tylko poprawka telefonu): 400 CAMERAS_BELOW_OBJECT`. HEAD: `put 200`.
**Kierunek.** W I1 przeliczać tylko przy faktycznej różnicy pól warunków (porównanie z `cur`). Regułę kamer ujednolicić z I3: mniej niż w kartotece = bez zmiany kamer, a nie 400.

## ADV2B-3 — WYSOKA: dowolna edycja zlecenia „zmiana” kasuje ręczne poprawki biura z arkusza wygranej (dzierżawa, koniec umowy)
**Zarzut.** Ten sam wyzwalacz I1 („klucz obecny”) liczy migawkę od zera: `computeServiceChanges(before, {… monthlyRental: merged.rentalAmount ?? null, contractMonths …})` (`src/routes/orders.ts:952–965`). Ręczne `changes` wpisane przy wygranej przez konto z `canEditChanges`, czyli dzierżawa i koniec umowy w kolumnie „po zmianie”, nie są nigdzie zapisane poza migawką. Pierwsza edycja zlecenia (np. notatki) przywraca więc wartości wyliczone, a „Wprowadź do kartoteki” zapisze już stan bez poprawek. Nikt tego nie zauważy, bo `PUT` zwraca 200.
**Dowód.** `adv1.mts` §3 (I1-b). Wygrana z `changes: {expectedEndDate: "2029-06-30", monthlyRental: 50}` daje `after.monthlyRental 50, expectedEndDate "2029-06-30"`. Po `PUT /orders` z samą notatką: `after.monthlyRental null, expectedEndDate "2028-11-26"`, status 200.
**Kierunek.** Przeliczać tylko przy realnej zmianie warunków. Przy przeliczeniu zachować pola migawki, których edycja nie dotyczy (albo przenieść override na zlecenie).

## ADV2B-4 — ŚREDNIA: KPI „Wygrane” liczy całą kwotę obiektu dla sprzedaży jednorazowej (G1) na istniejącym obiekcie
**Zarzut.** G1 tworzy zlecenie `kind=zmiana` z `service_changes = NULL` i `monthly_amount = NULL`. `wonMonthlySum` (`src/routes/leads.ts:628`) i `wonMonthlyGain` w lejku analityki przy braku migawki wracają do `WON_MONTHLY_SQL`, czyli do `leads.estimated_monthly`. W szansie rozbudowy to pole zawiera według decyzji stan docelowy (łączny abonament obiektu). Sprzedaż rejestratora na obiekcie za 4000 zł/mies. zwiększa „Wygrane” o 4000 zł/mies. Pulpit, kanban i lejek są ze sobą zgodne, ale wszystkie pokazują źle. I5 odtwarza się więc tylną furtką G1.
**Dowód.** `adv3.mts`: wygrana ofertą jednorazową (sprzęt 2500 zł) na obiekcie z ZDW 4000 daje `kind "zmiana", sc null, amt null`, a `/leads/stats/pipeline won` zmienia się z `{count 0, monthly 0}` na `{count 1, monthly 4000}`.
**Kierunek.** Wygrana `kind ≠ nowy_obiekt` ze zleceniem `zmiana` bez migawki = przyrost 0 (pusta różnica jest jawna), a nie fallback do szacunku.

## ADV2B-5 — ŚREDNIA: J11 „zadanie usunięte” nie działa dla usunięcia z kalendarza (soft delete), więc prośba wisi i blokuje nową
**Zarzut.** Kalendarz usuwa wydarzenie miękko: `deleteEvent` ustawia `deleted_at` i nie zmienia statusu (`src/lib/calendar-mutations.ts` ok. 1281). `reconcileLeadProjectRequests` (`src/lib/lead-projects.ts:629`: `if (ev && ev.status !== "cancelled") continue`) i zapytanie w `GET /monitoring/lead-requests` (`src/routes/monitoring.ts:381`: `e.id IS NULL OR e.status = 'cancelled'`) w ogóle nie patrzą na `deleted_at`. Prośba zostaje `pending`, technik dalej widzi ją na liście „do zrobienia”, a handlowiec dostaje 409 `REQUEST_PENDING` przy nowej prośbie. Ekipy testowały twardym `db.delete`, którego aplikacja nie robi (`test-bughunt-11-a2.ts` J11b-2). `syncLeadProjectRequestEvents` dalej przepisuje też usunięte wydarzenie.
**Dowód.** `adv1.mts` §4: po `deleted_at` na zadaniu `reqStatus "pending"`, lista technika `["pending"]`, a ponowna prośba kończy się `409 REQUEST_PENDING`.
**Kierunek.** W trzech miejscach traktować `deleted_at IS NOT NULL` jak „zadanie usunięte”.

## ADV2B-6 — ŚREDNIA: PUT /leads nadpisuje tytuł i opis, które technik wpisał w zadaniu prośby
**Zarzut.** `syncLeadProjectRequestEvents` (`src/lib/lead-projects.ts:727–738`) przy każdym `PUT /leads` liczy tytuł, lokalizację i opis od nowa i zapisuje je, gdy różnią się od bieżących. Notatki technika w opisie wydarzenia (dojazd, godziny, uwagi) albo zmieniony tytuł znikają po dowolnej edycji szansy, nawet samej notatki handlowca. „Realna różnica” to tutaj w praktyce zawsze różnica względem ręcznej edycji technika.
**Dowód.** `adv1.mts` §4: technik wpisuje „TECHNIK: klient prosi o kontakt po 15:00…” i tytuł „Projekt CCTV — pilne”. Po `PUT /leads {notes}`: `title "Projekt CCTV: … J11desc", techNoteKept false`.
**Kierunek.** Aktualizować pole tylko wtedy, gdy zmieniło się jego źródło w szansie (porównanie z wartością wyliczoną ze stanu sprzed PUT), albo trzymać część „z szansy” w osobnym bloku opisu.

## ADV2B-7 — ŚREDNIA: H1 — ręczna kwota szansy przepada przy każdym zapisie oferty, także bez zmiany treści
**Zarzut.** „Ręczna kwota nowsza niż zmiana oferty” jest chroniona tylko wtedy, gdy oferty nikt nie dotyka. Middleware (`src/routes/offers.ts:143`) wrzuca do `changedOfferIds` ofertę z każdego udanego POST, PUT lub DELETE pod `/offers/:id/...`, a `changedNow` (`:214`) wyłącza ochronę. Kwotę wpisaną po negocjacjach nadpisuje więc `texts/reorder`, `PUT` nagłówka bez zmian, `send` i nowa wersja-kopia o tych samych kwotach.
**Dowód.** `adv1.mts` §2 i `adv2.mts`. Ręczne 450 po ofercie 400, potem `send` daje 400. Ręczne 460, potem `texts/reorder` daje 400. Ręczne 470, potem `PUT` nagłówka (bez zmian) daje 400. Ręczne 450, potem `version` daje 400.
**Kierunek.** Za „zmianę oferty” uznawać tylko zmianę jej kwot: porównać `monthlyPriceNet`/`oneTimePayable` przed i po żądaniu, a nie fakt zapisu.

## ADV2B-8 — ŚREDNIA: koniec umowy na froncie liczony starą regułą (−1 dzień, przeskok miesiąca), a serwer zapisuje nową
**Zarzut.** G3 zmienił backend (`contractEndDate`), ale `frontend/src/lib/leadReadiness.ts:225` `endDateFor` („lustro `addMonthsIso`”) liczy dalej start + N − 1 dzień z przepełnieniem miesiąca. Korzystają z niego podgląd „po zmianie” w arkuszu wygranej (`targetFromWinValues`, kolumna dla kont bez `canEditChanges`), podpowiedź w `ServiceChangesTable.tsx:219` i auto-uzupełnienie w `LeadWinSheet.tsx:609`. Handlowiec widzi jedną datę końca umowy, a zapisuje się inna. Admin, który poprawi pole ręcznie (wtedy jest „touched”), wyśle starą konwencję i ta wejdzie do kartoteki. „Ta sama data w formularzu biura, wygranej i odnowieniu” jest prawdą tylko po stronie serwera.
**Dowód.** `g3.mts` (backend / front): 2027-01-31+1 → 2027-02-28 / **2027-03-02**; 2026-11-26+36 → 2029-11-26 / 2029-11-25; 2026-08-31+6 → 2027-02-28 / **2027-03-02**; 2027-01-01+24 → 2029-01-01 / 2028-12-31.
**Kierunek.** `endDateFor` = kopia `contractEndDate` (albo wspólny moduł).

## ADV2B-9 — NISKA: G6 ujawnia nazwę cudzego klienta handlowcowi z zakresem „tylko swoje”
**Zarzut.** Komunikat `OBJECT_OWNER_CHANGED` (`src/routes/leads.ts:3037`) podaje nazwę nowego właściciela obiektu, a odpowiedź zawiera `ownerContractorId`, choć handlowiec A nie ma dostępu do tego kontrahenta (`GET /contractors/:id` daje 403).
**Dowód.** `adv1.mts` §5: `canSeeB 403`, `win 409 … „należy teraz do „__ADV2B__ G6 TAJNY klient B””`.
**Kierunek.** Nazwę i id podawać tylko wtedy, gdy `canSeeContractor`. W pozostałych przypadkach „do innego kontrahenta”.

## ADV2B-10 — NISKA: G5 — handlowiec A reaktywuje archiwalnego klienta handlowca B i zakłada mu zlecenie
**Zarzut.** Szansa A z NIP-em nieaktywnego kontrahenta przypisanego do B wygrywa się (to było już na HEAD). Teraz dodatkowo `active=false` zmienia się na `true` (`leads.ts` ok. 3374–3396), bez prawa `contractors` i z pominięciem zawężenia „tylko swoje”. Opiekun zostaje B, a zlecenie i szansa należą do A. Kłóci się to z decyzją „opiekun istniejącego klienta = handlowiec oryginalny”.
**Dowód.** `adv1.mts` §6: `win 201, react true, active true, sp = spB`. HEAD (`head1.mts`): `win 201, active false`.
**Kierunek.** Przy kliencie z cudzym opiekunem (i/lub nieaktywnym) zażądać decyzji biura albo zablokować wygraną komunikatem. Reaktywacja tylko z prawem kartoteki.

## ADV2B-11 — NISKA: H1 — kwota szansy zostaje przy ofercie, której już nie ma albo która nie ma abonamentu
**Zarzut.** (a) Kwota 0 nie nadpisuje szansy (`offers.ts:228`). Gdy oferta zmienia się z abonamentowej na jednorazową, zostaje stara kwota z oferty (wpis „Z oferty…”, nie ręczny), więc lejek i „Ważony abonament” liczą abonament, którego nie ma. (b) Oferta przepięta do innej szansy albo usunięta: stara szansa nie ma już ofert (`chosen` = brak, `return null`) i zachowuje kwotę cudzej oferty. Obie szanse pokazują wtedy tę samą kwotę.
**Dowód.** `adv1.mts` §2: `H1-2 est 800` po przerobieniu oferty na jednorazową. `H1-4 estA 650, estB 650` po przepięciu.
**Kierunek.** Gdy ostatni wpis pola pochodzi z synchronizacji („Z oferty…”), wolno go wyzerować lub wyczyścić.

## ADV2B-12 — NISKA: J11 — prośba „done” zamyka na siłę zadanie, które technik ponownie otworzył
**Zarzut.** `reconcileLeadProjectRequests` (gałąź done, `lead-projects.ts:650`) przy każdym `GET /leads/:id/projects` i liście technika ustawia zadaniu `done`, choćby technik świadomie przywrócił je do pracy (poprawki projektu).
**Dowód.** `adv1.mts` §4: po `in_progress` i `GET` karty szansy `evAfterGet "done"`.
**Kierunek.** Domykać tylko raz, w chwili przejścia prośby w `done` (to już robi `POST …/project`). W GET-ach nie ruszać.

## ADV2B-13 — NISKA: I6 — „dojrzewanie” okresu zaplanowanego spóźnia się do 24 h
**Zarzut.** Przed zmianą okres zaplanowany liczył się od razu (D2), więc start nie potrzebował synca. Teraz cache włącza go dopiero `syncAllObjectServiceFlags`. Ten sync biegnie przy starcie procesu i potem co 24 h (`object-services-sync.ts:38`), a nie o północy Europe/Warsaw. Lista obiektów, filtry, analityka i waga CMA w dniu startu (do kilkunastu godzin) pokazują stan sprzed rozbudowy. Odczyty nie przeliczają cache.
**Kierunek.** Harmonogram o 00:05 strefy aplikacji (albo przeliczenie leniwe w GET dla obiektów z okresem startującym ≤ dziś).

---

## Próbowałem złamać, trzyma
- **I6 na prawdziwych danych**: brak okresów z przyszłym startem, więc `cacheFlagsFromServices` = `flagsFromServices` dla każdego z 382 obiektów (dowód z definicji plus zapytanie). Flagi, kamery, waga CMA i analityka bez zmian. Obiekty nieaktywne, bez okresów (21) i z `camera_count NULL` (39) idą tą samą ścieżką co na HEAD.
- **I6 ścieżka**: zlecenie +4 kamery i KD od daty przyszłej, `confirmEarly`. Cache ma dziś 8 kamer bez KD, okresy są 3. Zapis formularza obiektu bez zmian (`services[]`) zostawia okresy i cache. Prefill odnowienia widzi stan zakontraktowany (12 kamer + KD), odnowienie przed datą rozbudowy przechodzi (201) bez `RENEWAL_NO_EXPANSION`. Okres startujący dziś liczy się jako trwający. `todayIso` jest w strefie Warszawy. Ścieżka flagowa `hasX:false` nie jest używana przez UI (`ObjectForm` wysyła `services`, `ObjectCmaSection` tylko zmienione klucze), więc echo flag z cache nie skasuje zaplanowanych okresów.
- **G2, inne trasy**: `PATCH /stage` z wygranej ze zleceniem daje `REOPEN_BLOCKED` (także na „przegrany”). Synchronizacja H1 pomija szanse `wygrany` oraz te z `orderId`/`wonChanges`. Samo `{notes}` i zmiana opiekuna przechodzą (200).
- **G4/G12**: kosz szansy ze zleceniem daje 409. Po usunięciu zlecenia: szansa edytowalna, prefill `changes: null`, ponowna wygrana 201, zmiana opiekuna 200.
- **I10**: wszystkie 32 kombinacje formularza publicznego (kamery / wideorecepcja / GI-odpowiedź × start pusty / −29 dni / +400 dni) dają 201. Tylko −31 dni daje 400 `PUBLIC_DATE_OUT_OF_RANGE`, zgodnie z przyjętym limitem. Odpowiedź „Grupa interwencyjna: Tak” nie zakłada okresu `gi`, więc nie odbija się od `PUBLIC_SERVICE_NOT_ALLOWED`.
- **ORDER_PAYER_NOT_OWNER**: na kopii jest 0 zleceń, więc nie ma istniejących danych, które reguła by unieważniła. Agencje pokrywa decyzja „klient = płatnik z kartoteki”.
- **I7 „+10 obiektów w zdv”**: 1247 CAN-DOM Łukowisko (2700), 1375 Newflow Konwaliowa (1450), 1386 Pasaż Muranów BORCASH (100, **jedyny aktywny**), 1492 TOYOTA CYGAN Bemowo (600), 1525 Zalew Bardowskiego (1800), 1547 Apartus Północna (2750), 1549 BUDIMEX Górczewska (4685), 1559 LAND ROVER Łódź (2975), 1563 MULTIFIRGO Lublin (3700), 1566 TOTALBUD Szarych Szeregów (680). Wszystkie mają kwotę ZDW i zero okresów. 9 to nieaktywne obiekty z danych historycznych, więc w `scope=all` należą do ZDW, a sumowanie się przekrojów jest poprawne. Do sprawdzenia w danych jest 1386: aktywny, 100 zł, bez żadnej usługi.
- **I8**: na kopii 0 obiektów z kwotami tekstowymi, ujemnymi albo > 1 000 000. Walidacja dotyczy tylko kluczy obecnych w body, więc zapisy innych pól nie są blokowane.
- **H1, uprawnienia**: handlowiec B nie zapisze oferty szansy A (404), więc synchronizacja nie obchodzi zawężenia.

## Nie sprawdzone
- J4/J5: zgodność `warnings[]` z faktycznymi ilościami w ofercie z projektu (poza zakresem czasu, testy ekipy B przeczytane, nie atakowane).
- G10/G13 dla szans z danymi sprzed walidacji: na kopii 7 szans w koszu z poprawnymi telefonami i NIP-ami, więc nie było na czym.
- Wyścig dwóch równoległych GET-ów reconcile: better-sqlite3 jest synchroniczny, a transakcja obejmuje całą pętlę. Ryzyka nie widzę, nie testowałem.
