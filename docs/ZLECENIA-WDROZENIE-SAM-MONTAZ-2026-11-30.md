# Zlecenia: wdrożenie jako pole, „sam montaż”, zakaz odpinania, strażnik testów (2026-11-30)

Baza: HEAD d653d21 (v1.27.0). Źródła: `docs/ANKIETA-ZLECENIA-TEST-I-AUDYT.md` (D2, D4, A7),
`docs/RETEST-2026-11-30-RUNDA2.md` (R4), `docs/RETEST-2026-11-30.md` (skrypty piszące do dev).
Bez commita. Zmiany niezacommitowane, do `/commit`.

## Migracja 0128

- Plik `src/db/migrations/0128_orders_setup_amount.sql`, wpis w journalu `when = 1789300035000`.
- Dodaje trzy kolumny w `orders`:
  - `setup_amount REAL` — wdrożenie / montaż jednorazowo, netto;
  - `setup_note TEXT` — źródło kwoty, np. „wg oferty V-Tools nr …”;
  - `no_subscription INTEGER NOT NULL DEFAULT 0`.
- Migracja nie robi backfillu. Stare zlecenia zachowują linię „Wdrożenie wg oferty …” w uwagach i pokazują ją jak dotąd.
- Sprawdzona na kopii bazy (127 → 128, `foreign_key_check` i `integrity_check` ok, idempotentna).
- **Na bazę dev nałożył ją sam serwer dev** (`tsx watch`): 128 wpisów w `__drizzle_migrations`, kolumny są.

## 1. D2 — wdrożenie jako osobne pole zlecenia

### Zapis

Kwota przechodzi przez regułę kwot (`amount: true`), więc „1.500” daje 400 wskazujące pole. Sufit to `MAX_SETUP_NET = 10 mln` w `src/lib/term-limits.ts`; wcześniej stała siedziała lokalnie w `lead-external-offers.ts`.

| Ścieżka | Co robi z wdrożeniem |
|---|---|
| `POST /orders`, `createOrderInTransactionSync` | Przyjmuje `setupAmount`, `setupNote`, `noSubscription`. |
| `PUT /orders/:id` | Kwota pusta albo 0 czyści też opis. |
| `GET /leads/:id/win-prefill` i `order-prefill` | Kwotę z oferty V-Tools (`setupNet`) albo z oferty CRM (`oneTimePayable`) wpisują w pole `setupAmount` z opisem `setupNote`. |
| `POST /leads/:id/win` | Zapisuje kwotę w polu i nie dopisuje linii do uwag (w uwagach nie ma dubla). Kwota z arkusza (`setupAmount`) nadpisuje prefill; opis „wg oferty” zostaje tylko przy niezmienionej kwocie. |
| Akceptacja oferty (`offerToOrderFields`) | `setupAmount` z `oneTimePayable` plus „wg oferty nr …”. |
| Formularz publiczny | Pola nie przyjmuje: whitelist je pomija, a lista `PUBLIC_INTERNAL_FIELDS` służy tylko do logowania. Mail i karta pokazują „do ustalenia przez biuro”. |

### Formularze

- **Formularz wewnętrzny**, krok „Zakres”: pole „Wdrożenie / montaż jednorazowo (zł netto)”. Kwota trafia też do podsumowania, prefillu z szansy, podmiany oferty i ramki F2-2 „kwoty innego obiektu”.
- **Dialog zlecenia**: to samo pole w sekcji „Dane finansowe”.
- **Arkusz wygranej**: edytowalne pole w sekcji „Dzierżawa i uwagi”, z podpowiedzią źródła.

### Odczyt

- **Karta zlecenia, Finanse**: wiersz „Wdrożenie jednorazowo (netto)” z opisem źródła.
- **Lista zleceń**: znacznik „Od klienta — do uzupełnienia” uwzględnia wdrożenie i „sam montaż”. Lista nie pokazuje kwot, więc kwoty wdrożenia tam nie ma.
- **Oba maile** (do klienta i wewnętrzny): wiersz „Wdrożenie jednorazowo”.
  - „Wartość łączna” = abonament × mies. + dzierżawa × mies. + wdrożenie, z opisem składników, np. „(abonament × 24 mies. + wdrożenie jednorazowo)”.
  - W zgłoszeniu publicznym wiersz brzmi „do ustalenia”.
- **Próbka „Testowe zlecenie”** (`order-notify`): wdrożenie 4500 zł „wg oferty VT/TEST/0001”. Wariant publiczny ma tę kwotę pustą.

### Decyzja: analityka

Wdrożenie zlecenia **nie wchodzi** do MRR ani do analityki obiektów:
- MRR liczy kwoty miesięczne, a wdrożenie jest jednorazowe.
- Lejek „wygrane wdrożenie” dalej bierze `estimated_setup` szansy, który oferty już synchronizują. Liczenie także pola zlecenia zdublowałoby kwotę.
- `objects.setupCost` to koszt, nie przychód.
- Zlecenia nie mają eksportów CSV, więc nie ma czego rozszerzać.

## 2. D4 / A7 — „Sam montaż / jednorazowo — bez abonamentu”

- **Formularz wewnętrzny** (tryb nowego obiektu): bez kwoty abonamentu ≥ 0,01 zł i bez zaznaczenia przejście dalej jest zablokowane.
  - Błąd pojawia się przy polu (czerwona ramka) i na górze: „Abonament jest pusty — wpisz kwotę abonamentu albo zaznacz …”.
  - Zaznaczenie czyści i blokuje pole abonamentu, a wpisanie kwoty zdejmuje zaznaczenie.
  - Tryb rozszerzenia: zaznaczenie jest opcjonalne (puste = bez zmiany).
- **Dialog zlecenia**:
  - nowe zlecenie z nowym obiektem wymaga kwoty albo zaznaczenia;
  - edycja blokuje tylko wyczyszczenie istniejącego abonamentu bez zaznaczenia, więc stare zlecenia bez kwot dalej się zapisują.
- **Backend**:
  - kwota abonamentu ≥ 0,01 zł wygrywa z flagą (flaga = false);
  - „sam montaż” na **nowym** obiekcie (`POST /orders` i wygrana) nie zakłada okresów usług abonamentowych, czyli nie powstaje okres „Kamery” bez kwoty (A7);
  - wygrana „sam montaż” na nowym obiekcie nie wymaga „Startu usług”;
  - `PUT` z kwotą abonamentu zdejmuje flagę.
- **Widoczność**: znacznik „Sam montaż / jednorazowo — bez abonamentu” na karcie (Finanse) i na liście. W mailach wiersz „Abonament: bez abonamentu — sam montaż / jednorazowo”, a mail wewnętrzny ma dodatkowo wiersz „Sam montaż (bez abonamentu)” w Zakresie.
- **Formularz publiczny** nie jest blokowany i nie wysyła flagi.
- **Test `test-pipeline-faza1` 2k**: dotąd używał „bez abonamentu” tylko po to, by przejść bramkę, a sprawdzał okresy usług. Teraz wygrywa z abonamentem 450 zł / 24 mies. Intencja testu (okresy z arkusza) zostaje.

## 3. R4 — PUT nie odpina kontrahenta ani obiektu

- `PUT /orders/:id` z `payerContractorId: null` albo `objectId: null` na zleceniu, które je ma, zwraca 409 z kodem `ORDER_UNLINK_FORBIDDEN` i komunikatem „Zlecenia nie można odpiąć od … — można je przepiąć na inny wpis kartoteki albo usunąć zlecenie”. Zmiana nie jest zapisywana, więc nie zostaje osierocony rekord `pending`.
- Przepięcie X → Y zostaje w API, bo zależą od niego istniejące testy L1-ok1/ok2 i faza2-review put4. UI w edycji go nie oferuje.
- Komunikat „osoba prywatna” nie podpowiada już „najpierw odepnij kontrahenta”.

## 4. Strażnik skryptów testowych

- **Strażnik**: `scripts/lib/require-copy.ts`, wstawiony skryptem jako PIERWSZY import do wszystkich 103 plików `scripts/test-*.ts` (poza `test-on-copy.ts`).
- **Kiedy przerywa** (kod 2):
  - brak `ALFA_DB_PATH`;
  - `ALFA_DB_PATH` wskazuje `data/alfa.db` repozytorium albo bieżącego katalogu (porównanie po realpath: dowiązania, `./data/../data/alfa.db`);
  - `ALFA_TEST_API` na porcie dev 4001 (albo `ALFA_DEV_PORT`).
- **Pomocnicze eksporty**: `isDevServerUrl` i `assertNotDevServer`.
- **Sprawdzone**: brak env, ścieżka okrężna, symlink i API na 4001 — każdy przypadek przerwał skrypt, a `data/alfa.db` się nie zmieniła. `test-on-copy.ts` pozostaje jedyną drogą uruchamiania testów.

### Skrypty nietestowe, które domyślnie (bez `--apply`) piszą do bazy dev

Domyślnie `ALFA_DB_PATH` albo `./data/alfa.db`:

| Skrypt | Ryzyko |
|---|---|
| `bootstrap-admin.ts` | Przy ustawionym `ADMIN_PASSWORD` tworzy lub podnosi konto admina w bazie, na którą wskazuje env. Odpalany też przy starcie serwera. |
| `create-user.ts` | Od razu zakłada konto albo podnosi je do admina (`--admin`), bez podglądu. |
| `import-kadry-master-2026.ts` | Importuje cały skoroszyt kadr (pracownicy, godziny, umowy, płace) bez trybu podglądu, więc powtórka na żywej bazie dubluje albo nadpisuje dane. |
| `import-monitoring-aluzyjna25.ts` | Dopisuje projekt monitoringu do `monitoring_projects` przy każdym uruchomieniu. |
| `import-realizacje-luty-2026.ts` | Dopisuje realizacje lutego; chroni go tylko sprawdzenie „są już wpisy”. |
| `import-realizacje-sty-mar-2026.ts` | Dopisuje realizacje i koryguje stawki w lutym; pomija tylko miesiące z wpisami, więc częściowy stan zostanie „dorobiony”. |
| `patrol-reimport.ts` | Z `force` przelicza raporty podjazdów i upsertem nadpisuje zdarzenia w bazie. |
| `seed-dev-year.ts` (+ moduły `scripts/seed-dev/*`) | Wypełnia rok danymi demo (kadry, oferty, magazyn, operacje). `--reset` kasuje dane modułów. |
| `seed-offer-texts.ts` | Wgrywa bibliotekę opisów ofertowych (`offer_texts`) bez podglądu. |
| `seed-pricelist.ts` | Wgrywa cennik protokołów (`price_list`) bez podglądu. |
| `seed-technicians.ts` | **Nadpisuje** tabelę techników, więc ręczne zmiany w kartotece techników przepadają. |

Z trybem podglądu domyślnie (piszą tylko z `--apply`): `backfill-*`, `import-baza-obiektowa`, `import-kadry-master-45`, `import-obiekty-2026-11`, `link-companies-krs`, `migrate-*`, `seed-companies-from-hr`, `seed-demo-data`, `seed-katalog-vtools`, `uzupelnij-*`, `validate-companies-mf`.

## Weryfikacja

- **tsc**: backend czysty. Frontend: moje pliki czyste, ale w chwili końcowego sprawdzenia `tsc` frontu pokazuje 9 błędów w `frontend/src/components/offers/PackageEditor.tsx`. To praca równoległej sesji (oferty: `PackageEditor`, `OfferSectionCard`, `offersShared`, `src/lib/offer-item-billing.ts`, `catalog-seed.ts`), nie tego zadania. Wcześniej, przed tymi zmianami, `FE rc=0`.
- **eslint** na zmienionych plikach frontu: czysto. Jedyny wyjątek to `orderIntakeSteps.ts:553`, gdzie są 1 błąd i 1 ostrzeżenie `useMemo` istniejące już na HEAD (sprawdzone na kopii pliku z HEAD).
- **Testy**: 48 zestawów z `verify-all.sh`, każdy osobno przez `test-on-copy.ts`, przechodzi w całości.
  - Jedyny upadek w pierwszym przebiegu, `test-pipeline-faza1` 2k, był skutkiem D4 i został poprawiony (178 OK).
  - Nowe asercje: `test-order-intake-expansion` (D2a–h, D4a–e, R4a–d), `test-order-mail` (W1a–W3), `test-order-notify`, `test-public-order-form` (P2b2, 2R4c), `test-lead-order` (A5/D2, A4/D2), `test-lead-external-offer` (V3a–h, V3c2–c4, V3e2).
- **Dowód, że nowe asercje łapią błąd** (bez `git stash`): worktree z HEAD w scratchpadzie z podmienionymi tylko skryptami testów i strażnikiem. Na kodzie sprzed zmian padają:
  - `test-order-intake-expansion`: 15 asercji;
  - `test-order-mail`: 7;
  - `test-lead-external-offer`: 8;
  - `test-order-notify`, `test-public-order-form`, `test-lead-order`: po 2.
  
  Poluzowanie „Startu usług” sprawdzone osobno: V3c3 pada bez poprawki w `leads.ts`.
- **Przeglądarka**: kopia bazy z wyczyszczoną pocztą CMA/SMTP, bez push i bez kluczy VAPID; backend 4191, proxy 4192; szerokości 1440 i 390.
  - Formularz wewnętrzny: bez zaznaczenia jest błąd przy polu; „1.500” jest odrzucane; po zaznaczeniu pole abonamentu jest zablokowane, a pod usługami pojawia się notka.
  - Podsumowanie pokazuje „bez abonamentu …” i „Wdrożenie jednorazowo 4500,00 zł”.
  - Zlecenie zapisane z `noSubscription: true`, `setupAmount: 4500`, a obiekt nie ma okresów usług.
  - Karta pokazuje znacznik i wdrożenie. Podgląd maila (przez API) ma oba wiersze.
  - Wygrana z oferty V-Tools (12 500 zł): pole w arkuszu = 12500, w uwagach tylko „Z oferty V-Tools nr …” (bez dubla). Zlecenie ma `setupAmount` 12500 i `setupNote` „wg oferty V-Tools nr …”.
  - Dialogu edycji zlecenia nie klikałem (pokrywa go typecheck i backendowe D4d/e).
  - Zrzuty: `…/scratchpad/wdrozenie/shots/`.

## Zmienione pliki

- **Backend**:
  - `src/db/schema.ts`, migracja 0128 + `_journal.json`, `src/types/index.ts`;
  - `src/lib/term-limits.ts`, `src/lib/order-mail.ts`;
  - `src/services/orders.ts`, `src/services/order-notify.ts`;
  - `src/routes/orders.ts`, `src/routes/leads.ts`, `src/routes/offers.ts`, `src/routes/lead-external-offers.ts`, `src/routes/public.ts` (tylko lista do logowania).
- **Frontend**:
  - `lib/api.ts`, `lib/numberField.ts` (`SETUP_AMOUNT_RULES`), `lib/orderIntakeSteps.ts`;
  - `components/OrderIntakeForm.tsx`, `components/OrderForm.tsx`, `components/sales/LeadWinSheet.tsx`;
  - `pages/OrderDetails.tsx`, `pages/Orders.tsx`.
- **Skrypty**: nowy `scripts/lib/require-copy.ts`; import strażnika w 103 `scripts/test-*.ts`; nowe lub zmienione asercje w testach wymienionych wyżej i w `test-pipeline-faza1.ts`.

## Otwarte

- **Kolizja z równoległą sesją (retest runda 3, S1).** Ta sesja zmienia `src/routes/public.ts`, `public-form-rodo.ts`, `AdminCompany.tsx` i `PublicOrderForm.tsx`.
  - Po jej zmianach powtórny przebieg `test-order-intake-expansion` pada na F4a–c (publiczny formularz → 503 `PUBLIC_FORM_UNAVAILABLE`, „brak wybranego administratora danych”). To nie jest kod tego zadania. W pełnym przebiegu sprzed tych zmian test przechodził.
  - Asercje D2/D4/R4 w powtórce przechodzą.
  - Do uzgodnienia przy scalaniu: moja jedyna zmiana w `public.ts` to trzy nazwy pól dopisane do `PUBLIC_INTERNAL_FIELDS`.

- Przy commicie potrzebny wpis w changelogu i podbicie wersji (`/commit`).
- `tsc` frontu stoi na pracy równoległej sesji w `components/offers/`.
- Ostrzeżenie `useMemo` w `orderIntakeSteps.ts` istnieje od dawna, nie jest regresją.
