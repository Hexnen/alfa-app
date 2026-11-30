# Rozliczenie pozycji w pakietach i ofertach — reguła „rozliczenie wynika z rodzaju” (2026-11-30)

Uwaga właściciela: „dlaczego w pakiecie montaż ma rodzaj do wyboru jednorazowo / miesięcznie, skoro powinien być rodzaj robocizna?”

## Diagnoza

Pozycja oferty i pakietu ma dwa pola:

- **Rodzaj** (`kind`: Sprzęt / Robocizna / Abonament / Inne, `OFFER_ITEM_KINDS`) — decyduje o podstawie dzierżawy, podziale kosztu „sprzęt / robocizna” i o tym, co jedzie na WZ przy akceptacji;
- **Rozliczenie** (`billing`: jednorazowo / miesięcznie, `OFFER_ITEM_BILLINGS`) — decyduje, w którym strumieniu pieniędzy pozycja się liczy.

W edytorze pakietu (`PackageEditor.tsx`) nagłówki kolumn były widoczne dopiero od `xl` (1280 px). Poniżej każdy wiersz zwijał się do dwóch niepodpisanych pól wyboru na pełną szerokość („Robocizna”, a pod nim „jednorazowo”), więc „Rozliczenie” wyglądało jak drugi rodzaj (zrzut PRZED: `scratchpad/pakiety/pakiet-kenik-PRZED-1024.png`). Do tego oba pola były niezależne — dało się ustawić „Robocizna, miesięcznie” albo „Sprzęt, miesięcznie”.

## Reguła

| Rodzaj | Rozliczenie |
|---|---|
| Sprzęt | zawsze jednorazowo |
| Robocizna | zawsze jednorazowo |
| Abonament | zawsze miesięcznie |
| Inne | wybór |

Jedno źródło: `src/lib/offer-item-billing.ts` (`forcedBilling`, `billingRuleError`), lustro na froncie w `frontend/src/components/offers/offersShared.ts` (`forcedBilling`, `billingMismatch`).

### Czy jest uzasadniony wyjątek? (sprawdzone)

- **Sprzęt w dzierżawie** — NIE jest pozycją „Sprzęt, miesięcznie”. Dzierżawa to osobny mechanizm w `src/lib/offer-calc.ts`: podstawa = sprzęt **jednorazowy** (+ robocizna przy `leaseIncludeLabour`), rata = podstawa × stawka roczna / 12, sprzęt wypada z kwoty jednorazowej. Pozycja „Sprzęt, miesięcznie” nigdy nie wchodzi do podstawy dzierżawy (filtr `oneTime`) i liczyłaby się jak abonament — to błąd danych, nie wyjątek.
- **Usługa miesięczna nie-abonamentowa** (np. serwis w ryczałcie) — od tego jest „Inne” z wyborem.
- **Dane** (kopia `data/alfa.db`, 2026-11-30):
  - `offer_items` (6 ofert): `labour×one_time` 25, `material×one_time` 36, `subscription×monthly` 5 — **zero** kombinacji zakazanych;
  - `offer_package_items`: **0 wierszy** (pakietów w bazie dev nie ma);
  - katalog startowy (`src/lib/catalog-seed-data/pakiety.json`): 50 pozycji — `material×one_time` 35, `labour×one_time` 9, `subscription×monthly` 6 — zgodny z regułą.
- **Klienci API:** front (OfferEditor → `addItem`/`updateItem`) zawsze wysyłał zgodne pary (towar → Sprzęt jednorazowo, miesięczne → Abonament). Niezgodne pary wysyłały wyłącznie skrypty testowe (`test-bughunt-11-b/-l/-r7`, `test-lead-external-offer`: „Robocizna” + „miesięcznie” dla abonamentu) — poprawione na „Abonament”.

**Decyzja: odmowa (400) z czytelnym komunikatem**, nie ciche wyrównanie. Wyrównujemy tylko pole POMINIĘTE:

- pominięte rozliczenie → narzucone przez rodzaj (Abonament → miesięcznie), „Inne” → jednorazowo;
- pominięty rodzaj przy „miesięcznie” → Abonament (wcześniej po cichu „Sprzęt, miesięcznie”);
- zmiana samego rodzaju (PUT) → rozliczenie przestawia się samo; „Inne” zostawia dotychczasowe.

Komunikat: `Pozycja „Montaż”: rodzaj „Robocizna” rozlicza się zawsze jednorazowo, nie miesięcznie — pozycję miesięczną oznacz jako „Abonament” albo „Inne”`.

### Dane sprzed reguły

Nie psujemy ich (dziś ich nie ma, ale produkcja może mieć):

- wczytują się i liczą jak dotąd (kalkulator nie zmieniony);
- PUT pozycji oferty, który nie rusza rodzaju ani rozliczenia (ilość, cena), przechodzi;
- PUT pakietu podmienia pozycje w całości — pozycja z identyczną kombinacją źródło/towar/usługa/(nazwa ręcznej)/rodzaj/rozliczenie, jaką pakiet miał przed zapisem, przechodzi (`packageItemLegacyKey`); nowa niezgodna pozycja → 400;
- edytory pokazują przy niej bursztynową pigułkę **„nietypowe: miesięcznie · popraw”** (dymek wyjaśnia; klik ustawia rozliczenie z rodzaju, albo zmień rodzaj na „Abonament”/„Inne”);
- dodanie pakietu do oferty i „zapisz sekcję jako pakiet” kopiują pozycję 1:1 (łącznie z ewentualną nietypową kombinacją — to kopia, nie nowy wybór; edytor ją oznaczy).

## Co zmieniono

**Backend**
- `src/lib/offer-item-billing.ts` (nowy) — reguła i komunikaty.
- `src/routes/offers.ts` — `POST/PUT /:id/items`, `POST/PUT /packages` (`parsePackageItems` z `legacyKeys`).
- `src/lib/catalog-seed.ts` — walidacja danych seeda (`enumChecks`) odrzuca niezgodną parę `SeedError`.

**Front**
- `PackageEditor.tsx` — „Rodzaj” zostaje polem wyboru; zmiana ustawia rozliczenie. „Rozliczenie” to spokojny tekst („jednorazowo”/„miesięcznie”), pole wyboru tylko przy „Inne”. Poniżej `xl` oba pola mają widoczne podpisy „Rodzaj” / „Rozliczenie” i stoją w jednej linii obok siebie (nazwa pozycji w linii nad nimi). Od `xl` jak dotąd — nagłówek kolumn.
- `OfferSectionCard.tsx` — kolumna „Rodzaj · rozliczenie”: pozycja ręczna i usługa wybierają rodzaj (Sprzęt / Robocizna / Abonament / Inne — wcześniej usługa miała tylko przełącznik cyklu, a pozycja ręczna łączone pole z „Abonament (co miesiąc)”), obok rozliczenie tekstem; wybór tylko przy „Inne”. Towar z magazynu: „Sprzęt jednorazowo” tekstem. Na telefonie (karty) podpisy „Rodzaj” i „· rozliczenie”.
- Okno dodawania pozycji / pozycji ręcznej (`OfferItemPicker`) i `AddPackageDialog` nie pokazują rodzaju ani rozliczenia — rodzaj nadaje OfferEditor (towar → Sprzęt, usługa/ręczna → Robocizna albo Abonament w sekcji abonamentowej), zawsze zgodnie z regułą. Bez zmian.

**Sprawdzone w przeglądarce** (kopia bazy z katalogiem startowym, backend :4201): edytor pakietu Kenik 1024 / 1280 / 1440 / 390 — `scrollWidth` = szerokość okna, 14 pozycji z tekstem rozliczenia, 0 pól wyboru rozliczenia; zmiana rodzaju montażu na Abonament → „miesięcznie”, na Inne → pojawia się pole wyboru. Pakiet Hikvision z wierszem „Robocizna, miesięcznie” (wstawionym w kopii) → pigułka „nietypowe”, klik → poprawione. Edytor oferty 1440 / 390: 9 pól rodzaju, 1 pole rozliczenia (pozycja „Inne”), 1 pigułka „nietypowe”. Zrzuty: `scratchpad/pakiety/pakiet-kenik-{PRZED,PO}-{1024,1440}.png`, `pakiet-kenik-PO-{1280,390}.png`, `pakiet-hikvision-nietypowe-1024.png`, `oferta-PO-{1440,390}.png`.

**Testy:** `test-offers` RB1–RB18, `test-admin-catalog-seed` RB (3 asercje). Bez reguły (kopia drzewa z wyłączoną regułą) pada 9 asercji RB w `test-offers` i 1 w `test-admin-catalog-seed`; przypadki „dane sprzed reguły” (RB10–12, RB15, RB17) przechodzą w obu wersjach — to celowe (zachowanie danych).

## Zgłoszenie (bez zmian): „Materiały instalacyjne (ryczałt)” (`u-materialy`) ma rodzaj „Robocizna”

Pozycja jest w pakietach „CCTV Kenik” i „CCTV Hikvision” (1 kpl, cena 500 zł, koszt 100 zł), jako **usługa** (nie towar magazynowy).

Skutki rodzaju „Robocizna”:

1. **Marża** — bez wpływu na wynik: marża liczy wszystkie koszty i przychody niezależnie od rodzaju (`offer-calc.ts`, `horizonCost`/`horizonRevenue`).
2. **Podział kosztu w podsumowaniu** — koszt 100 zł ląduje w „robociźnie” (`oneTimeCostLabour`), nie w „sprzęcie” (`oneTimeCostMaterial`). Kosmetyka, ale zawyża robociznę i zaniża materiały w rozbiciu wdrożenia.
3. **Dzierżawa** — przy dzierżawie bez „z robocizną” materiały (500 zł) **nie wchodzą do podstawy raty** i klient płaci je jednorazowo, mimo że sprzęt idzie w ratach. Przy „z robocizną” wchodzą. Nie wchodzą też do „wartości sprzętu” na dokumencie.
4. **WZ przy akceptacji** — bez wpływu (na WZ idą tylko towary z magazynu, a to usługa).
5. **Liczenie kamer** (`lead-readiness`) — bez wpływu (usługa nie jest kamerą).

**Zalecenie:** materiały montażowe to fizyczny towar zużyty w instalacji, a w dzierżawie zwykle finansuje się je razem ze sprzętem. Proponuję zmienić rodzaj `u-materialy` na **„Sprzęt”** (jednorazowo) w danych katalogu startowego i w obu pakietach — wtedy wchodzi do podstawy dzierżawy i do kosztu sprzętu. Jeśli właściciel woli, żeby materiały zawsze płacić z góry (jak robociznę), zostaje „Robocizna”, ewentualnie „Inne” (jednorazowo) — „Inne” liczy się w koszcie po stronie robocizny i jest ZAWSZE poza dzierżawą (także przy „z robocizną”), więc to uczciwsza nazwa, ale nie identyczny skutek. Decyzja należy do właściciela; zmiana to edycja `src/lib/catalog-seed-data/pakiety.json` (+ ewentualnie istniejących pakietów w Administracja/Oferty → Pakiety; reguła na to pozwala).
