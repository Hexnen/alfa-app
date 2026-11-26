# Pipeline leadów: przegląd adwersarza Faz 0–1 (2026-11-26)

Przedmiot: niezacommitowany diff Faz 0–1 (`src/routes/{leads,offers,orders}.ts`, `src/services/orders.ts`, `src/middleware/auth.ts`, `src/lib/sales-*.ts`, front modułu handlowego). Zmian Fazy 2 (rejestr usług, GI, migracja 0123) nie oceniałem.
Metoda: lektura kodu i odtworzenia jednorazowym skryptem na KOPII bazy (`scripts/test-on-copy.ts`, Node 22). Skrypt jest w scratchpadzie sesji (`.../scratchpad/rv1/rv1.mts`), nie w repo. Trasy szły przez `app.request` z prawdziwym `tabPermissionGuard`.
Regresje: na kopii zielone `test-pipeline-faza1`, `test-pipeline-faza0-orders`, `test-leads`, `test-lead-order`, `test-offers`, `test-sales-calendar-perms`, `test-perms-audit`.

Konta w odtworzeniach: A i B to handlowcy z samymi kluczami `handlowy/*` (tryb szansy w ofertach), T to technik z `technical/oferty: edit`.

## KRYTYCZNE

### K1. Bramka „tylko swoje” i tryb szansy w `/offers` da się obejść id w innej postaci (`731.0`, `0x2db`, `731e0`, `+731`). ODTWORZONE
- Gdzie: `src/routes/offers.ts:105`. Middleware rozpoznaje ofertę wyrażeniem `/\/offers\/(\d+)(?:\/|$)/`. Trasy biorą id przez `requireId` (`offers.ts:345`, `Number(raw)`), a `share` i `DELETE share` przez gołe `Number(...)` (`offers.ts:3557`, `3605`). `Number("731.0") === 731`, ale wyrażenie tego nie łapie, więc kontrola `canSeeOffer`/`offerInLeadMode` jest pomijana.
- To samo dotyczy bramki biblioteki `LIBRARY_WRITE_RE` (`offers.ts:132`): wystarczy sid `3.0` w `.../sections/3.0/save-as-package`.
- Wynik skryptu. A ma wyłącznie `handlowy/*`, kanonicznie dostaje 404:
  - `GET /offers/731.0` na ofertę technika bez szansy: **200**, pełna oferta (klient, pozycje, ceny),
  - `GET /offers/<oferta B>.0`: **200**; `PUT /offers/<oferta B>.0 {notes}`: **200**, notatka zmieniona w bazie,
  - `POST /offers/731.0/share`: **200**, token publicznego linku do cudzej oferty,
  - `POST /offers/731.0/accept` (oferta bez szansy): **200**, powstało **zlecenie ZL-…** (konto bez `orders`, bez `technical/oferty`),
  - `POST /offers/<swoja>/sections/<sid>.0/save-as-package`: **201**, nowy pakiet we wspólnej bibliotece (kanonicznie 403).
- Ten sam wektor działał już przed Fazą 1 dla handlowca z `technical/oferty` (cudze oferty kolegów). Faza 1 rozszerzyła go na każde konto z `handlowy/leady`.
- Poprawka (jedna z dwóch, najlepiej obie):
  1. Trasy oferty z ograniczeniem `:id{[0-9]+}` (także `:sid`, `:iid`, `:tid`), jak w `leads.ts`. Wtedy `731.0` nie trafi w żadną trasę.
  2. `requireId` ścisłe: `if (!/^\d+$/.test(raw)) 400`. Middleware wyciąga segment `/offers/([^/]+)` i odrzuca każdy segment, który nie jest słowem trasy (`number`, `packages`, `texts`, `catalog`, `config`, `from-monitoring`) ani czystymi cyframi. `share`/`DELETE share` przez `requireId`. `LIBRARY_WRITE_RE` liczony na sparsowanych parametrach, nie na surowej ścieżce.
- Test regresyjny: do `test-pipeline-faza1.ts` dopisać pętlę po wariantach `${id}.0`, `0x…`, `${id}e0`, `+${id}` dla GET, PUT, share, accept i save-as-package. Każdy ma dać 400 albo 404.

## WAŻNE

### W1. `POST /leads/:id/win` akceptuje SZKIC i ofertę PRZETERMINOWANĄ, a `POST /offers/:id/accept` obu odmawia. ODTWORZONE
- Gdzie: `leads.ts:2309` (`offerSelectable` blokuje tylko `rejected`/`accepted`) i `leads.ts:2806` (akceptuje `draft` i `sent`). `/accept` (`offers.ts:3169`, `3178`) wymaga `sent` i odrzuca `expired`.
- Skrypt:
  - win na szkicu nigdy nie wysłanym: 201, oferta `accepted`,
  - prefill pokazuje ofertę przeterminowaną jako `{"status":"expired","selectable":true}`, win na niej: 201.
- Dodatkowo domyślny wybór w prefillu (`leads.ts:2404`) bierze szkic, gdy nie ma wysłanej.
- Skutek: zlecenie i szkic WZ z cen, których klient nie dostał albo które straciły ważność. To dwie różne reguły na to samo zdarzenie.
- Poprawka do decyzji. Najprościej: `draft` → `selectable:false, reason:"Najpierw wyślij ofertę"`, `expired` → `"Oferta po terminie — zrób nową wersję"`. Jeśli właściciel chce wygrywać szkicem (handlowiec pokazał ofertę na spotkaniu), to świadomie, z wpisem w dzienniku, i to samo w `/accept`. Prefill niech domyślnie wybiera tylko oferty `selectable`.

### W2. Arkusz wygranej: wyczyszczenie pola nic nie daje, serwer wstawia z powrotem wartość z prefillu. Z KODU
- Front wysyła tylko zmienione pola (`LeadWinSheet.tsx:330-331`), w tym puste `""` i `null`. Serwer pomija puste wartości z body i zostawia prefill (`leads.ts:2696-2700`).
- Przykład: handlowiec kasuje błędny e-mail kontaktowy, notatkę „Z oferty OF/…” albo dzierżawę z oferty. Zlecenie dostaje je mimo to, bez żadnego komunikatu.
- Poprawka: w `POST /win` rozróżnić „brak klucza” (wtedy prefill) od „klucz obecny, pusty” (wtedy puste, a pole wymagane łapie walidacja `missing`). Przykład: `if (!(k in b)) continue; values[k] = b[k]`. Do testu: win z `notes: ""` daje zlecenie bez notatki.

### W3. „Jedne drzwi do wygranej” obchodzi `PATCH /leads/:id/stage → wygrany`. Z KODU, B1 to zgłosił
- Kanban i arkusz kierują na `/win`, ale API dalej przestawia szansę na „wygrany” bez zlecenia, a dla prospekta także bez klienta i obiektu. W skrypcie zatrzymała to dopiero bramka pól Fazy 2 (400 „wymaga rodzaju obiektu i pinezki”). Z kompletem pól przejdzie.
- To sprzeczne z decyzją „zlecenie jest następstwem wygranej”. Lejek i analityka liczą wygraną, której nie ma w rejestrze zleceń.
- Poprawka: `PATCH /stage` i `PUT /leads/:id` z `wygrany` → 400 „Użyj Wygrana — utwórz zlecenie”, a `test-sales-calendar` §11 przestawić na `/win`. Przypadek „wygrany bez zlecenia” zostaje tylko dla danych historycznych (`resume`).

### W4. W edytorze oferty linki „zlecenie →” i „szkic WZ →” są bez bramki. Z KODU
- `OfferEditor.tsx:657-666`: zwykłe `<a href="/orders/…">` i `<a href="/technical/magazyn">`. Po wygranej handlowiec otwiera zaakceptowaną ofertę na karcie szansy, klika i trafia na pełne przeładowanie strony, a AccessGuard cicho przenosi go na `/`. To luka U3 z ANALIZY-C, wciąż otwarta.
- Poprawka: renderować je tylko przy `canView("orders")` / `canView("technical/magazyn")`, i jako `<Link>`. Handlowcowi zamiast linku pokazać numer zlecenia jako tekst (tak jak robi już `HandlowyLeadDetails.tsx:868`).

## DROBNE

- **D1. `payerName` z body wygrywa z kartoteką przy istniejącym kontrahencie.** ODTWORZONE. Win z `payerName:"Zupełnie Inna Firma SA"` daje zlecenie z tą nazwą przy NIP-ie i FK klienta A. Przyczyna: `services/orders.ts:477` (`if (!body.payerName)`). Poprawka: przy `payerContractorId` zawsze `body.payerName = contractor.name`. W `/win` można też ignorować `payerName`/`payerNip`, gdy `contractor.mode === "existing"`, a w arkuszu zablokować te pola.
- **D2. Sprzątanie pustego szkicu w `HandlowyOferta` w praktyce nie działa.** Z KODU + baza: `backToLead` (`HandlowyOferta.tsx:265-273`) kasuje szkic tylko przy `texts.length === 0`, a `POST /offers` dokleja domyślne opisy (`attachDefaultTextsSync`, na produkcji są 3 aktywne). Wyjście bocznym menu albo przyciskiem „wstecz” przeglądarki też nie sprząta. Główny cel (brak szkicu po samym kliknięciu) jest spełniony dzięki `ensureOfferId`. Poprawka: warunek „brak sekcji i pozycji” bez patrzenia na teksty.
- **D3. Przycisk „Wygrana — utwórz zlecenie” widać bez prawa zapisu.** `HandlowyOferta.tsx:335` podaje `onWin` bez `canEdit("handlowy/leady")`, a `Oferty.tsx:634` bierze `canView("handlowy/leady")`. Konto „Leady: view” dostaje arkusz, a zapis kończy się 403. Poprawka: `canEdit`.
- **D4. `HandlowyOferta` nie sprawdza, czy oferta z URL należy do szansy z URL.** `/handlowy/leady/5/oferta/99`, gdzie oferta 99 jest przy szansie 7, pokazuje powrót do szansy 5, a „Wygrana” daje 400 „nie należy do tej szansy”. Poprawka: przy `detail.offer.leadId !== leadId` zrobić `navigate` z `replace` na właściwą szansę.
- **D5. Historia na karcie obiektu i kontrahenta: dla biura klik w ofertę jest martwy.** `SalesEntitySections.tsx:201` zawsze kieruje na `/handlowy/leady/:id/oferta/:id`. Konto z `objects` bez `handlowy/leady` wraca przez AccessGuard na `/`. Poprawka: przy `canView("technical/oferty")` link na `/technical/oferty/<slug>`, bez żadnego z kluczy zwykły tekst.
- **D6. `by-object`/`by-contractor` daje kontu z samym `objects` albo `contractors` kwoty ofert i zleceń** (numery, statusy, abonament netto) bez `orders` i `technical/oferty`. Kontrakt §A tak to opisuje („biuro widzi wszystko”), ale to nowy zakres dla kont kartotekowych. Do potwierdzenia przez właściciela.
- **D7. Bramka „po zgodnym NIP-ie” niewiele chroni.** NIP to dana publiczna (wykaz VAT, CEIDG). `object-options` z NIP-em pokazuje obiekty cudzego klienta: nazwę, adres, usługi, liczbę kamer i opiekuna. Po podpięciu obiektu do szansy `GET /leads/:id` (skrót obiektu) pokazuje też jego abonament, a `contractorVisibleSql` uznaje klienta za „mojego”, więc widać wszystkie jego kontakty. Model jest świadomy (nip-check), ale „bez kwot” w `object-options` jest pozorne. Do decyzji: skrót obiektu bez kwot, gdy obiekt należy do innego opiekuna.
- **D8. `PATCH /leads/owners`** zapisuje historię zmiany opiekuna tylko dla obiektu (`object_history`). Zmiana opiekuna kontrahenta nie zostawia śladu w `activity_log`. Poprawka: `logActivity` dla kontrahenta.
- **D9. `GET /companies` dla handlowca** zwraca też narzuty składek pracodawcy (`employerMarkup*`), `contractsCount` (umowy kadrowe) i liczby obiektów per spółka. Niska wrażliwość, ale edytorowi oferty wystarczy nazwa, NIP, adres i stopka. Poprawka: przy samym `handlowy/leady` zwracać krótki rekord.
- **D10. Martwy kod.** `LeadConvertDialog.tsx` i `leadsApi.convert` (`api.ts:10753`) nie są już używane przez front. `POST /leads/:id/convert` dalej zakłada obiekt w dziale `sales` bez zlecenia, z kontrahentem poza transakcją (zgłosił to Agent L). Usunąć razem z §7 `test-leads` i 3b `test-lead-order`, albo zostawić z komentarzem „tylko zgodność”.

## Sprawdzone, bez zastrzeżeń
- **Wyścig `/win`.** ODTWORZONE: dwa równoległe wywołania dają 201 i 409. Powstaje 1 kontrahent, 1 obiekt i 1 zlecenie, bo `order_id` szansy jest sprawdzany w transakcji (`services/orders.ts:387-403`).
- **Transakcyjność `/win`.** ODTWORZONE: zarchiwizowany towar w ofercie daje 409 w środku transakcji. Zostaje 0 kontrahentów i 0 zleceń, szansa bez zmian (`oferta`, `order_id` null).
- **IDOR w body `/win`.** Oferta spoza szansy daje 400 (ODTWORZONE). `objectId`, `payerContractorId`, `leadId` i `salespersonId` nie są na liście `WIN_INPUT_KEYS`, więc serwer bierze je wyłącznie z szansy. `createContractor` z NIP-em istniejącym w kartotece daje 409, więc cudzego klienta nie da się przejąć.
- **Cykl FK `orders.lead_id` ↔ `leads.order_id`** jest ustawiany w jednej transakcji. Numeracja zleceń ma ponawianie przy UNIQUE (także w `/win`).
- **Akceptacja oferty bez szansy** (biuro/technik) działa jak przed Fazą 1. Formularz zlecenia i formularz publiczny idą przez `createOrderFromInput`, który jest cienką otoczką transakcji wokół `createOrderInTransactionSync`. Testy zielone.
- **`tabPermissionGuard`** dopasowuje prefiks z granicą `/`. Ścieżki są dekodowane przez Hono przed dopasowaniem, więc `%31` nie obchodzi bramki. Problem jest tylko w parsowaniu id (K1).
- **Front.** Linki do `/orders`, `/objects`, `/contractors` na karcie szansy i w arkuszu mają bramkę `canView`. „Osoba prywatna” zniknęła z UI. Arkusz zachowuje wpisane dane po 400 (podświetla `missing`). Zmiana oferty w arkuszu zachowuje ręczne poprawki.

## Kolejność napraw
1. K1, przed jakimkolwiek wdrożeniem. Zmiana jest mała: regex parametrów i ścisłe `requireId`, plus pętla wariantów w teście.
2. W1–W3, każde z testem w `test-pipeline-faza1.ts`. W3 z poprawką `test-sales-calendar` §11.
3. W4 i D1–D5 (front + jedna linia w `services/orders.ts`).
4. D6–D10 do decyzji właściciela albo jako porządki.
