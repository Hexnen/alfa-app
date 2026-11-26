# Bughunt 2026-11-G — cykl życia szansy (backend, v1.25.0 / ac87447)

Rewir: `src/lib/lead-readiness.ts`, `src/routes/leads.ts` (POST/PUT/PATCH stage, win, win-prefill,
contact-from-contractor, PATCH object, owners, kosz), `src/services/orders.ts` (tworzenie zlecenia z szansy).
Bez napraw, same zarzuty. Znane i odłożone (PRZEGLĄD-3, QA-POPRAWKI „Nie zrobione”, D10, D4-7) pominięte.

Dowody: `app.request()` z prawdziwym `tabPermissionGuard` na KOPII bazy, skrypty w
`/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/bhg/`:
`g1.mts` (sekcje S0–S14), `g2.mts` (T1–T7). Uruchomienie:
`PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/bhg MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts <skrypt>`
(`BHG_ONLY=S1,S4` zawęża sekcje). Konta: handlowiec A (`handlowy/*: edit`, własny handlowiec), admin.
Kopia ma 626 kontrahentów, z czego **444 nieaktywnych**; obiekty: 241 active / 141 inactive / 4 pending.

## G1 — WYSOKA: sprzedaży jednorazowej na ISTNIEJĄCYM obiekcie nie da się wygrać (albo wygrana psuje umowę)
**Zarzut.** Szansa z obiektem z kartoteki (rozbudowa sprzętowa: wymiana rejestratora, dołożenie sprzętu bez
zmiany abonamentu i liczby kamer) — oferta wyłącznie jednorazowa. Wygrana w trybie zlecenia liczy „było → będzie”
i odrzuca pustą różnicę (`leads.ts:3094` `NO_CHANGES`), a decyzja właściciela mówi „po wygranej tworzymy zlecenie —
także dla istniejących klientów/obiektów”. Do tego `monthlyAmount` z oferty bez pozycji miesięcznych spada na
szacunek z SZANSY (`leads.ts:2766`, źródło `lead`), więc `winGate` widzi abonament i wymaga długości umowy
(`leads.ts:2286`), a podana długość zmienia koniec umowy obiektu:
- admin, oferta jednorazowa, długość 12 → **201**, ale zlecenie niesie „Koniec umowy 2028-01-31 → 2027-11-25”
  (skrócenie umowy, której klient nie ruszał) — `g2 T2a`;
- admin, szansa bez kwoty → **400 NO_CHANGES** „Nic się nie zmienia na obiekcie” — `g2 T2b`;
- handlowiec: prefill `monthly 400 (src lead)`, `termsLocked`; bez długości **400 WIN_MISSING**, z długością
  **403 CHANGES_NEED_OBJECTS_EDIT** — ślepa uliczka, szansy nie wygra — `g2 T2c`; to samo `g1 S7`.
**Kierunek.** W trybie zlecenia dopuścić pustą różnicę (zlecenie bez `serviceChanges`), a kwotę z szansy brać tylko
„bez oferty”.

## G2 — WYSOKA: szansę wygraną ZE ZLECENIEM można dowolnie edytować — rozjazd z zleceniem
**Zarzut.** `PUT /leads/:id` (`leads.ts:1599`) nie ma blokady dla etapu „wygrany” z `orderId`; bramka działa tylko
przy zmianie etapu. Po wygranej (zlecenie #411, obiekt O1, płatnik C1) — `g1 S4`:
- handlowiec `PUT {objectId: O2}` → **200**: `lead.object_id = O2`, `orders.object_id = O1` (historia na karcie
  obiektu, „1 szansa = 1 obiekt” i zasięg po obiekcie wskazują zły obiekt);
- admin `PUT {contractorId: C2, objectId: null}` → **200**: `lead.contractor_id = C2`, płatnik zlecenia C1;
- `PUT {kind: "odnowienie", estimatedMonthly: 1, services: []}` → **200**: wygrana rozbudowa staje się
  „odnowieniem” z abonamentem 1 zł na karcie (KPI liczy z zlecenia, więc karta i KPI mówią co innego).
**Kierunek.** Po wygranej (orderId/wonChanges) zamrozić klienta, obiekt, rodzaj, usługi i kwoty szansy (400).

## G3 — ŚREDNIA: koniec umowy przy odnowieniu/rozbudowie przeskakuje miesiąc i ma inną konwencję niż nowy obiekt
**Zarzut.** `addMonthsIso` (`lead-readiness.ts:694`) robi `Date.UTC(r, m-1+N, d)` bez przycięcia dnia, potem −1 dzień:
31.12 + 2 mies. → **2027-03-02**, 31.01 + 1 mies. → **2027-03-02**, 31.03 + 11 → **2028-03-01**, 30.11 + 3 →
**2027-03-01** (`g1 S9`, odnowienia przez admina, wartość z `objects.expected_end_date`). Ten sam start i długość dla
NOWEGO obiektu (`orders.ts:272` `addMonths`, z przycięciem, bez −1 dnia) → **2027-02-28**. Dwie konwencje
(„start+N” vs „start+N−1 dzień”) dają różne końce dla tej samej umowy; skutek uboczny w G4.
**Kierunek.** Jedna funkcja dat umowy (przycięcie do końca miesiąca, jedna konwencja) w obu miejscach.

## G4 — ŚREDNIA: „Dokończ zlecenie” po usunięciu zlecenia — fałszywa zmiana albo blokada
**Zarzut.** `DELETE /orders/:id` (FK `leads.order_id ON DELETE SET NULL`) zostawia szansę „wygrany” bez zlecenia, ale
z `object_id` obiektu założonego przez to zlecenie. Ponowna wygrana (`resume`, arkusz „Dokończ”) traktuje go jak
istniejący obiekt (`leads.ts:3216`), choć szansa jest `nowy_obiekt` — `g2 T1`:
- z abonamentem: **201**, zlecenie `kind = "zmiana"` z jedyną „zmianą” `Koniec umowy 2029-11-26 → 2029-11-25`
  (różnica konwencji z G3); „Wprowadź do kartoteki” skróci umowę o dzień;
- bez abonamentu: **400 NO_CHANGES** — dokończyć się nie da (to samo po cofnięciu „wygrany → negocjacje”, 200).
**Kierunek.** Dla szansy `nowy_obiekt`, której obiekt powstał z jej (usuniętego) zlecenia, dopuścić zlecenie bez
różnicy / z `kind=nowy_obiekt`.

## G5 — ŚREDNIA: wygrana dla NIP-u kontrahenta nieaktywnego zostawia go w archiwum
**Zarzut.** `buildWinContext` szuka kontrahenta po NIP-ie prospekta z `orderBy(desc(active))` (`leads.ts:2599–2605`),
więc trafia też w nieaktywnego; `createOrderInTransactionSync` (`orders.ts:484–506`) nie sprawdza `active`. `g1 S3`:
`nip-check` → `{id, active:false}`, wygrana **201**, `createdContractor:false`, kontrahent po wygranej **active = false**
— nowy klient z nowym zleceniem i obiektem siedzi w zakładce „Archiwum”. Na kopii 444/626 kontrahentów jest
nieaktywnych (powracający klienci to realny przypadek).
**Kierunek.** Przy wygranej reaktywować kontrahenta (z wpisem w dzienniku) albo pokazać to w arkuszu.

## G6 — ŚREDNIA: wygrana nie sprawdza, czy obiekt szansy nadal należy do jej klienta
**Zarzut.** `assertObjectForLead` działa tylko przy POST/PUT szansy; `win` bierze `lead.objectId` bez ponownej kontroli,
a `createOrderInTransactionSync` sprawdza jedynie istnienie obiektu (`orders.ts:696–709`). Obiekt przepięty w kartotece
na innego kontrahenta po założeniu szansy → `g1 S2`: wygrana **201**, zlecenie `payer = C1`, `object = O` należący
do **C2**. Przy okazji: szansę „rozbudowa” da się założyć na obiekcie `status = inactive` bez żadnego sygnału (201).
**Kierunek.** W transakcji wygranej `object.contractor_id === payerContractorId`, inaczej 409 z komunikatem.

## G7 — ŚREDNIA: odnowienie dopisuje nowe usługi i przyrost kamer bez zlecenia
**Zarzut.** Tryb `renewal` stosuje do kartoteki wszystkie operacje `computeServiceChanges`, także `add` i `cameras`
(`leads.ts:3101–3118`, `applyServiceChangesToObject`). `g1 S8` (admin): szansa „odnowienie” z usługami
`kamery+gi` i 20 kamerami na obiekcie z 8 → **201**, `orderId: null`, w kartotece nowy okres `gi` i okres
`kamery +12` od dziś. Decyzja właściciela: odnowienie = zmiana warunków bez zlecenia; nowa usługa i rozbudowa = zlecenie
(montaż 12 kamer bez zlecenia nie trafi do techników).
**Kierunek.** W odnowieniu odrzucać `ops` (400 „to rozbudowa — zmień rodzaj szansy”), zostawić kwoty i koniec umowy.

## G8 — ŚREDNIA: zmiana klienta szansy zostawia „kontakt na obiekcie” poprzedniego klienta
**Zarzut.** `PUT` sprawdza `siteContactId` tylko, gdy przychodzi nowy (`leads.ts:1629`); zmiana `contractorId` nie
czyści starego. `g1 S13` (admin): kontakt na obiekcie = osoba kontrahenta C1, `PUT {contractorId: C2}` → 200,
`siteContactId` bez zmian, prefill wygranej dla płatnika C2: „Obca Osoba C1, 699000000” — trafi na zlecenie.
**Kierunek.** Przy zmianie klienta zerować `siteContactId`, jeśli nie jest kontaktem szansy ani nowego klienta.

## G9 — NISKA: readiness liczy kamery z oferty inaczej niż arkusz wygranej
**Zarzut.** `offerCameraCount` w `lead-readiness.ts:127` czyta tylko parametr pakietu `cameras`; wersja w
`leads.ts:2551` (B5, D4) liczy też pozycje-kamery. `g1 S6`: oferta z pozycją „Kamera IP 4MP ×5” bez parametru →
prefill `cameraCount 5 (offer)`, a panel „Co dalej” na negocjacjach pokazuje na czerwono `cameraCount`
(`blocked.wygrany` też liczy ten brak). Wygranej to nie blokuje — fałszywy alarm dla handlowca.
**Kierunek.** Jedna funkcja liczenia kamer (pozycje + parametr) w obu miejscach.

## G10 — NISKA: e-mail i telefon prospekta bez walidacji; readiness „komplet”, wygrana 400
**Zarzut.** `prospectEmail`/`prospectPhone` to `optText` (`leads.ts:1188–1189`) — przechodzi „to nie jest mail”,
„x@@y”, „abc”, „---” (`g1 S12`, `g2 T3`). Telefon „---” spełnia etap „nowy” (`maxStage = nowy`). Readiness i prefill
nie pokazują braku, a wygrana kończy się **400 „Pole „E-mail kontrahenta” musi być adresem e-mail”**
(`contractorEmail` z prospekta → `parseOrderInput`). Analogicznie e-mail kontrahenta z kartoteki w formacie
„a@x; b@x” (readiness `blocked.wygrany = 0`, wygrana `WIN_MISSING payerInvoiceEmail`, `g1 S11`) — na kopii 0 takich
rekordów, więc tylko teoretycznie.
**Kierunek.** `isValidEmail` przy zapisie `prospectEmail`, minimalna walidacja telefonu (cyfry).

## G11 — NISKA: szansę „odnowienie” da się przenieść na etap „Wizja”, którego jej lejek nie ma
**Zarzut.** `assertStageTransition` (`lead-readiness.ts:571`) nie sprawdza `stageOrder(kind)`. `g1 S10`:
`PATCH stage: "wizja"` dla odnowienia → **200**, karta w kolumnie „wizja” kanbanu (`nextStage = oferta`).
To samo daje `PUT {kind: "odnowienie"}` na szansie stojącej na „wizji”.
**Kierunek.** 400 dla etapu spoza `stageOrder(kind)`; przy zmianie rodzaju przesunąć etap.

## G12 — NISKA: wygrana szansa ze zleceniem trafia do kosza i znika z KPI
**Zarzut.** `DELETE /leads/:id` (`leads.ts:3777`) nie patrzy na `orderId`. `g2 T4`: KPI „Wygrane” 4/1000 zł → po koszu
3/700 zł, zlecenie dalej ma `leadId` szansy z kosza. (Przywrócenie działa — `g1 S5`.)
**Kierunek.** Szansy ze zleceniem/`wonChanges` nie usuwać (409) albo liczyć ją w KPI.

## G13 — NISKA: NIP z nadmiarową cyfrą jest po cichu obcinany
**Zarzut.** `normalizeNIP` robi `replace(/\D/g,'').slice(0,10)`; `"PL 526-000-12-46-9"` (11 cyfr) → `5260001246`,
201 (`g1 S12`). Gdy obcięty numer ma poprawną sumę kontrolną, szansa (i potem kontrahent) dostaje cudzy NIP.
**Kierunek.** Po usunięciu prefiksu „PL” i separatorów wymagać dokładnie 10 cyfr.

## Sprawdzone — bez zarzutu
- Bramki: skok o kilka etapów, cofanie, przegrana bez powodu (400), wznowienie z przegranej na „negocjacje” bez oferty
  → 400 STAGE_GATE, `PUT` przegrany→kontakt czyści `lostAt/lostReason` (`g1 S14`).
- Druga wygrana tej samej szansy → 409; dwie szanse tego samego NIP-u wygrane po kolei → ten sam kontrahent, dwa
  obiekty, bez 409 (`g2 T6`).
- Przekazanie szansy innemu handlowcowi (PUT `salespersonId`) — B widzi i wygrywa ofertą A, zlecenie ma handlowca B
  (`g2 T7`); szansa bez opiekuna (`noOwner`) niewidoczna dla handlowca (404) — zgodnie z B5.
- Rozbudowa ze stanem docelowym mniejszym niż obecny → czytelne 400 „Zmniejszenie liczby kamer…” (`g2 T5`).
- Odnowienie obiektu bez aktywnych usług: readiness wymaga usług szansy (`missing: services`).
- Dane kopii: wszystkie NIP-y w formacie 10 cyfr, e-maile aktywnych kontrahentów poprawne.

## Nie sprawdzone
- Równoległe `PUT /leads` (brak `expectedUpdatedAt`, w odróżnieniu od zleceń) — z kodu: ostatni zapis wygrywa per pole.
- Oferta z dzierżawą, rabatem 100% i kilkoma wariantami przy wygranej; oferta innej spółki.
