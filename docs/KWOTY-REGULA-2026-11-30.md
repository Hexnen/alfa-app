# Reguła niejednoznacznej kwoty — rozszerzenie na resztę aplikacji (2026-11-30)

Ciąg dalszy „Parser kwot — ujednolicenie” z `docs/RETEST-2026-11-28-ANKIETA.md`. Reguła R6: w polu KWOTOWYM zapis
z kropką i dokładnie trzema cyframi po niej, bez przecinka, przy 1–3 cyfrach przed nią („1.500”, „12.000”) to błąd pola
„Niejednoznaczne „1.500” — wpisz 1500 albo 1,50” zamiast cichego 1,5. „1,5”, „1.5”, „1.50”, „1 234,56”, „0.125” działają.
Przy okazji te same pola przyjmują przecinek, spacje (też NBSP) i „zł”, a śmieci („abc”, „0x10”, „1e3”, „12h”) są błędem
przy polu, nie cichym zerem ani prefiksem z `parseFloat`.

Stan: niezacommitowane (HEAD df73c29, v1.26.3). Commit przez `/commit` — wpis do „Co nowego” jeszcze nie dopisany.

## Wspólne narzędzia (bez nowych kopii logiki)

| Gdzie | Co | Zmiana |
|---|---|---|
| `frontend/src/lib/ambiguousAmount.ts` | `ambiguousAmountError` | bez zmian (jedyne źródło reguły na froncie) |
| `frontend/src/lib/numberField.ts` | `parseDecimalFieldValue(text, rules)` | DOPISANE: liczba / `null` / `undefined` (= błędny wpis) |
| `frontend/src/lib/numberField.ts` | `filterNumber(text)` | DOPISANE: filtr listy — przecinek, spacje, bez R6, śmieci = `undefined` |
| `frontend/src/components/DecimalField.tsx` | prop `title` | DOPISANE (podpowiedź zablokowanego pola w oknie szansy) |
| `src/lib/money.ts` | `decimalFromText(raw)` | DOPISANE: „1 234,56 zł” → 1234.56, śmieci → NaN; lustro `fieldToNum`. Bez R6 (wołający dokłada `ambiguousAmountError`) |
| `src/lib/money.ts` `ambiguousAmountError`, `src/lib/validate.ts` `parseNumber({ amount })` | — | bez zmian, tylko użyte w nowych miejscach |

Uwaga: `parseMoney` (magazyn/cennik/usługi) celowo NIE przyjmuje spacji („bez spacji” w komunikacie) — dlatego trasy
z polami Kadr/obiektu/szansy używają `decimalFromText` + `ambiguousAmountError`, a nie `parseMoney`.

## Tabela pól

K = kwota (R6 + przecinek/spacje + śmieci = błąd), I = ilość/procent/mnożnik (przecinek/spacje + śmieci = błąd, bez R6),
F = filtr listy (przecinek/spacje, bez R6, śmieci = brak filtra).

### 1. Handlowy

| Plik | Pole | Typ | Co zmienione |
|---|---|---|---|
| `components/sales/LeadWinSheet.tsx` | Abonament (`monthlyAmount`), Abonament GI/OFI | K | pole tekstowe `DecimalField` z `AMOUNT_RULES`; szkic tekstu w stanie (`numText`), do wartości trafia tylko poprawny wpis; błąd pod polem; „Wygrana” blokowana z „Popraw liczby w polach: …”. Dawniej `parseFloat` na każdym znaku — przecinka nie dało się wpisać, „1 234,56” → 1, wklejone „1.500” → 1,5 |
| j.w. | Liczba kamer, Długość umowy | I | `COUNT_RULES` / `MONTHS_RULES` (całkowite) |
| j.w. | strażnik zapisu | — | pole `aria-invalid` w arkuszu (np. tabelka „było → będzie”) blokuje wysyłkę |
| `components/sales/ServiceChangesTable.tsx` | Abonament ZDW/OFI/GI, Dzierżawa „po zmianie” | K | `DecimalInput` z ofert (`amount`, zapis na blur/Enter, max 1 mln) |
| j.w. | Łączna liczba kamer po zmianie | I | `DecimalInput` całkowite 0–10000 |
| `components/sales/LeadDialog.tsx` | Abonament (szacunek), Wdrożenie (szacunek) | K | `DecimalField`; walidacja przed zapisem z błędem przy polu (`showFieldError`), prefill przez `numberToField` (przecinek — stara wartość 1.125 nie wywoła fałszywego R6); edycja pola zdejmuje komunikat z próby zapisu |
| j.w. | `intOrNull` (kamery, miesiące) | I | wspólny parser zamiast `Number` („0x10” już nie jest 16) |
| `components/sales/LeadExternalOffer.tsx` (V-Tools) | Abonament netto, Wdrożenie netto | K | `parseNum(raw, amount)` na `parseDecimalFieldValue`; komunikat R6 przy polu |
| j.w. | Długość umowy, Liczba kamer | I | ten sam parser bez R6 |
| `lib/leadReadiness.ts` | `leadFieldErrorOf` | — | kod `AMBIGUOUS_AMOUNT` + `field` z backendu → błąd przy polu okna szansy |
| `components/sales/ReadinessField.tsx` | kamery/miesiące | I | bez zmian — już ścisłe `^\d{1,3}$`; arkusz braków nie ma pól kwotowych |
| `src/routes/leads.ts` `optNumber` | wszystkie liczby body szansy | I/K | string przez `decimalFromText` (dawniej `Number(replace)`: „1 234,56” → NaN, „  ” → 0, `true` → 1); trzeci argument = etykieta kwoty → R6 jako `GateError 400 {code: AMBIGUOUS_AMOUNT, field}` |
| j.w. | `estimatedMonthly`, `estimatedSetup` (POST/PUT szansy) | K | R6 z etykietą „Abonament (szacunek)” / „Wdrożenie (szacunek)” |
| j.w. | `/win`: `monthlyAmount`, `monthlyGi`, `monthlyOfi`, `rentalAmount` | K | `normalizeWinAmounts` — string → liczba albo 400 `WIN_MISSING` z `missing: [pole]` (arkusz podświetla pole); „1 000,00” działa |
| j.w. | `/win` `changes.monthlyZdw/Ofi/Gi/Rental` | K | R6 przez `optNumber` z etykietą „Abonament ZDW po zmianie” itd. |
| j.w. | `winChanges` `num()` (~2731) | — | bez zmian: dostaje już znormalizowane liczby |
| `src/routes/lead-external-offers.ts` `amount()` | Abonament netto, Wdrożenie netto | K | R6 (parser już ścisły, ze spacjami) |

### 2. Kartoteki i umowy

| Plik | Pole | Typ | Co zmienione |
|---|---|---|---|
| `components/ObjectForm.tsx` | Abonament ZDW/OFI/GI, Dzierżawa, Koszt miesięczny, Koszt wdrożenia | K | `type="number"` + `parseFloat` → `DecimalField` z tekstem (`moneyText`), zapis blokowany z komunikatem „<pole>: …”; koszt wdrożenia max 100 mln (jak backend) |
| j.w. | Szerokość/długość geogr. | — | pominięte (współrzędne, n/d) |
| `src/routes/objects.ts` `parseMoneyOrNull` | wszystkie kwoty obiektu (linie abonamentu, dzierżawa, koszty) | K | R6 → 400 `INVALID_AMOUNT`; string przez `decimalFromText` („1 234,56” działa, „0x10” → 400) |
| `pages/Contracts.tsx` | Wartość umowy | K | `type="number"` → `DecimalField` (`valueText`), R6 + max 1 mld, błąd w formularzu |
| j.w. | filtr kwot od–do | F | `filterNumber` |
| `src/routes/contracts.ts` | `value` | K | `parseNumber(..., { amount: true })` |
| `components/CompanyForm.tsx` | narzuty składek | I (mnożnik 1–3) | `parseDecimalFieldValue` z min/max zamiast `parseFloat` |
| `src/routes/companies.ts` `parseMarkup` | narzuty | I | `decimalFromText` zamiast `parseFloat` („1,6x” już nie przechodzi jako 1,6) |
| `pages/Spolki.tsx`, `pages/Salespeople.tsx` | filtry kwot | F | `filterNumber` |
| `components/SalespersonForm.tsx` | Koszt miesięczny | K | `DecimalField` (`COST_RULES`, R6); pomijany przy osobie z Kadr (pole zablokowane) |
| j.w. | Prowizja (%) | I | `DecimalField` 0–100 bez R6 |
| `src/routes/salespeople.ts` | `monthlyCost` | K | R6 + `decimalFromText` |
| j.w. | `commissionRate` | I | `decimalFromText`, bez R6 |
| `pages/AdminCompany.tsx` | Stawka RBH, Koszt godzinowy, Stawka za km | K | `DecimalInput` (`amount`), zapis na blur; „Zapisz” blokowany przy polu z błędem |
| j.w. | Norma dnia, narzuty %, marża %, dzierżawa %, narzuty składek | I | `DecimalInput` bez R6, z min/max |
| j.w. | współrzędne biura | — | pominięte (n/d) |
| `src/lib/company-config.ts` | `numberField(..., { amount })` | K dla `rateHour`, `hourlyCost`, `rateKm` | R6 w `validate`; `toNumber` przez `decimalFromText` (koniec „0x10”/„1e3”) |
| `pages/Templates.tsx` | filtr zasięgu (m) | F | `filterNumber`; `leadingNumber` („4MP”) bez zmian — świadomie czyta prefiks do sortowania |

### 3. Wyceny i grupy interwencyjne

| Plik | Pole | Typ | Co zmienione |
|---|---|---|---|
| `components/QuoteForm.tsx` | Cena pozycji | K | walidacja przy zapisie (R6, śmieci), lista błędów „Poz. N, cena: …”, czerwone pole |
| j.w. | Ilość pozycji | I | walidacja bez R6 |
| j.w. + `lib/quotePrint.ts` | podgląd sumy / wydruk | — | `fieldToNum` zamiast `parseFloat` („1 234,56” → 1234,56, nie 1) |
| `src/routes/quotes.ts` `num` | suma wyceny | — | `decimalFromText`; `isQuoteUntouched` traktuje nieliczbową ilość („2 szt” ze starych wycen) jako pracę człowieka (bez ryzyka auto-kasowania) |
| `components/interventions/helpers.ts` | `parseAmountField` (kwota podjazdu, abonament, stawka postoju) | K | `parseDecimalFieldValue` z R6; nowy `amountFieldError`; `numField` pisze „1,5” |
| j.w. | `parseAmountField(.., { quantity: true })` — godziny postoju | I | bez R6 (`InterventionDialog`) |
| j.w. | `parseIntField` (darmowe podjazdy) | I | wspólny parser, całkowite |
| `components/interventions/InterventionTermDialog.tsx` | komunikat | — | wskazuje pole i treść R6 |
| `src/routes/intervention-groups.ts` `amountField` | calloutFee, subscriptionFee, hourlyStandbyFee | K | R6 + `decimalFromText` |
| j.w. | standbyHours | I | `amountField(.., true)` — bez R6 |

### 4. Kadry

| Plik | Pole | Typ | Co zmienione |
|---|---|---|---|
| `components/KadryForms.tsx` `NumField` | Potrącenia, Dodatki (godziny); Kwota główna, Stawka dodatku, Wyrównanie stawki, Kwota dodatku (wypłata); Stawka, Potrącenia, Dodatki, Kwota, Podstawa ROR, Gotówka (biuro) | K | prop `amount` → komunikat R6 pod polem; `hasInvalidNums` blokuje zapis/podgląd (`KADRY_AMOUNT_KEYS`) |
| j.w. | godziny, nocne, maks, UW, L4, etat, UW/L4, godziny do księgowej, nadpisania godzin | I | bez zmian (`fieldToNum` czyta „7.500” jako 7,5 — poprawne dla ilości) |
| `components/kadry/PayrollTab.tsx` | komórki wypłaty (wszystkie 4 pola) | K | R6 → błąd komórki, brudnopis zostaje |
| j.w. | komórki biura | K, poza „Godziny do księgowej” (I) | j.w. |
| `components/kadry/HoursTab.tsx` | komórki Potrącenia/Dodatki | K | R6 → błąd wiersza; godziny bez zmian |
| `components/kadry/PasteAmountsDialog.tsx` | kwota z wklejki | K | „1.500” → wiersz „kwota nieliczbowa” z podpowiedzią R6 zamiast 1,5 |
| `src/routes/hr.ts` `optionalNum`/`parseNumericFields(.., amountKeys)` | godziny: deductions, bonuses; wypłata: mainAmount, bonusRate, rateAdjustment, bonusAmountOverride; biuro: deductions, bonuses, rate, amount, rorBase, cashOverride | K | R6; string przez `decimalFromText` („3 200,00” z API — dawniej 400) |
| j.w. | godziny, normy, nadpisania godzin, etat | I | bez R6 |

### 5. Filtry list

| Plik | Typ | Co zmienione |
|---|---|---|
| `pages/Uslugi.tsx`, `Warehouse.tsx`, `Monitoring.tsx`, `Technical.tsx`, `Objects.tsx`, `Contractors.tsx` (+ `Contracts`, `Spolki`, `Salespeople`, `Templates` wyżej) | F | `parseFloat` → `filterNumber`: „1 234,56” to 1234,56 (dawniej 1), „12h” to brak filtra (dawniej 12); bez R6 |

## Świadomie pominięte

- `src/routes/quotes.ts` — bez R6 na backendzie: pozycje wyceny to wolny tekst (zapisywany jak wpisano), stare wyceny mają „2 szt” itp.; R6 pilnuje formularz `QuoteForm`. Backend tylko liczy sumy nowym parserem.
- Współrzędne (`ObjectForm`, `AdminCompany`, `LocationPicker`, `maps-url`) — n/d.
- `frontend/src/lib/api.ts:~9063` (`asNum`) — normalizuje odpowiedź serwera (`app_settings`), nie wpis użytkownika; plik równolegle edytuje inna ekipa.
- `technik/lib/protocol.ts` — brak `parseFloat` w zapisie (inwentarz z 28.11 był nieaktualny).
- `AdminCatalogSeed.parsePct` — procent, pułapki brak w praktyce.
- `src/routes/offers.ts` `num()` dla nie-kwot i `shop-import/*` — poza zakresem (oferty zrobione 28.11; ceny ze sklepów mają własną logikę separatorów).
- Pliki ekipy formularza zlecenia (`OrderIntakeForm`, `PublicOrderForm*`, `public.ts`, `services/orders.ts`, `orderIntakeSteps.ts`) i `src/index.ts` — nietknięte.
- ~~Komunikat w oknach z etykietą „Abonament: Niejednoznaczne …”~~ — poprawione (K7, `labeledFieldError`); naprawy K1–K7 i wspólna tabela przypadków front/backend (`scripts/test-amount-rule.ts`) opisane w `docs/RETEST-2026-11-30.md` → „Naprawy — kwoty i testy”.

## Testy

Nowe asercje (każda pada z wyłączoną regułą — sprawdzone podmianą `AMBIGUOUS_THOUSANDS_RE` w `src/lib/money.ts` na `/(?!)/`, potem przywrócenie; 21 FAIL w przebiegu bez reguły):
- `test-leads.ts` — PUT szansy: „1.500” → 400 `AMBIGUOUS_AMOUNT` + `field`, „12.000” wdrożenie, „abc”, „1 234,56”/„1,5” → 200, „1.50” → 1,5.
- `test-lead-order.ts` — `/win` (dryRun): abonament „1.500” → 400 `WIN_MISSING` z `monthlyAmount`, „abc”, GI „12.000”, „1 000,00” → 200; wygrana R3 idzie teraz z „1 000,00”.
- `test-lead-external-offer.ts` — V-Tools „1.500”/„12.000” → 400; „1 234,56”/„1.50”/1.5 → 201; panel Firma: stawka za km „1.500” → 400, procent „12.500” → 12,5.
- `test-bughunt-11-b.ts` — obiekt: „1.500”, „12.000”, „0x10” → 400 `INVALID_AMOUNT`, komunikat z polem, koszt „1 234,56” → 200.
- `test-contract-drafts.ts` — rejestr umów: wartość „1.500” → 400, „1 234,56” → 201, PUT „12.000” → 400, liczba 1.5 → 200.
- `test-intervention-groups.ts` — warunki GI: „1.500”, „12.000” → 400; „1 200,50” → 200; godziny postoju „1.500” → 1,5.
- `test-catalog-perms.ts` — handlowiec: koszt „1.500” → 400; „1 234,56” → 1234,56; prowizja „1.500” → 1,5.
- `test-hr-departments.ts` — `/hours`: potrącenia „1.500” → 400, godziny „7.500” → 7,5, dodatki „1 200,50”. Test wcześniej padał wyjątkiem (trasy godzin wymagają konta i rezerwacji listy) — dostał konto admina testu i rezerwację listy w `call()`. Zostaje 1 stary FAIL („PUT /hours z obydwoma id” — backend sprawdza dziś najpierw regułę działu obiektowego; nie związane z kwotami).

Przebieg zbiorczy na kopii (36 skryptów, w tym pipeline-*, bughunt-11-*, offers, services, warehouse-pricing, order-intake-expansion, object-services, analytics, protocol-flow): 3233 OK, 2 FAIL — wspomniany `test-hr-departments` oraz `test-pipeline-qa-b5` W5e (zależny od kolejności w zbiorczym przebiegu na jednej kopii; sam przechodzi).

## Przeglądarka (kopia bazy `scratchpad/kwoty/db`, backend 4101, proxy 4102)

- Arkusz wygranej, szansa #47 (bez oferty): „1.500” → błąd pod polem + „Popraw liczby w polach: Abonament (zł/mies.)”, nic nie poszło do serwera; „abc” → „Nieprawidłowa liczba…”; „1,5” i „1 234,56” bez błędu; zapis → zlecenie ZL-2026-17978 z `monthly_amount = 1234.56` w kopii.
- Okno szansy #43: „1.500” → błąd przy polu, okno zostaje; „abc” → komunikat pola; „1 234,56” → zapis, `estimated_monthly = 1234.56`.
- Oferta V-Tools #46: abonament „12.000” → „Niejednoznaczne „12.000” — wpisz 12000 albo 12,00”; „1 234,56” + wdrożenie „1,5” → 201 (1234,56 / 1,5).
- Seed kopii: #47 miał NIP prospekta z błędną sumą (poprawiony w kopii), #46 ma starą usługę „monitoring” (PUT szansy → 400 „Nieznana usługa” — dane, nie regresja).
