# Bughunt 2026-11-28: moduł Oferty (v1.26.1 / 08901c6)

Rewir: `src/routes/offers.ts`, `src/lib/offer-calc.ts`, `offer-packages.ts`, `offer-costs.ts`, tabele ofert w `src/db/schema.ts`,
front `components/offers/*`, `lib/offerPrint.ts`, `pages/Oferty.tsx`, `pages/PublicOffer.tsx`. Powiązania z szansą sprawdzałem
tylko tam, gdzie wcześniejsze raporty (G, H, J, L, ADV-L, ADV-L2, ADV2-B, ADV3-UI) ich nie dotykały.

**Środowisko.** Kopia bazy `scratchpad/bughunt-oferty/db/alfa.db` (import poczty, wysyłka i patrol wyłączone, bez VAPID).
Drugi backend na 4041 (już zatrzymany), front dev 4000 przez Playwright z przekierowaniem `/api` → 4041.
Konta w kopii (`seed.mts`): admin (id 2), handlowcy hA/hB (`handlowy/leady` + `technical/oferty`), hLead (sam `handlowy/leady`),
viewer (`technical/oferty: view`), tech (`technical/oferty: edit` bez kosztów), techCosts (z `oferty-koszty`).
Skrypty i wyniki: `scratchpad/bughunt-oferty/a1…a5.cjs` (API), `ui1.cjs`, `ui2.cjs` (przeglądarka), zrzuty w `shots/`.
Bazy dev nie ruszałem, kodu aplikacji też nie.

## Podsumowanie

| Waga | Liczba | Błędy |
|---|---|---|
| krytyczna | 0 | — |
| wysoka | 3 | O1, O2, O3 |
| średnia | 6 | O4–O9 |
| niska | 9 | O10–O18 |

---

## Błędy

### O1 — WYSOKA: jedna rodzina wersji daje kilka zleceń (stare wersje zostają „wysłane” i da się je zaakceptować)
**Kroki** (`a2.cjs` §2–3). Oferta bez szansy OF/2026/11/008 → Wyślij → Nowa wersja (w2) → Wyślij w2. Na liście obie mają status
„wysłana”. Akceptuj w2 → 200, zlecenie ZL-2026-74405. Akceptuj w1 → **200, drugie zlecenie** ZL-2026-40352 i drugi szkic WZ.
Nowa wersja z zaakceptowanej (w3) → Wyślij → Akceptuj → **trzecie zlecenie**. Link klienta do w1 dalej działa i pokazuje stare
kwoty bez żadnej informacji, że jest nowsza wersja.
**Skutek.** Zdublowane zlecenia i WZ (magazyn może wydać sprzęt dwa razy), klient z nieaktualnym linkiem akceptuje stare ceny.
Na ścieżce szansy problemu nie ma, bo wygrana woła `closeOtherOffers` (`leads.ts:3311`). Zakładka Oferty i oferty bez szansy go mają.
**Miejsce.** `src/routes/offers.ts:2127–2233` (wersja nie zamyka rodzica), `:2236` (wysłanie nie zamyka rodzeństwa), `:3540` (akceptacja nie sprawdza rodziny).
**Naprawa.** Przy wysłaniu wersji zamknąć pozostałe wysłane wersje rodziny (nowy status `superseded` albo `rejected`, z kasowaniem
`shareToken`). Akceptacja ma odmawiać, gdy w rodzinie jest już `accepted` z `orderId`.

### O2 — WYSOKA: ułamkowa ilość sprzętu w „szt” przechodzi przez ofertę i wysyłkę, a akceptacja kończy się 500
**Kroki** (`a4.cjs`). Pozycja z magazynu (j.m. „szt”), ilość 1,5 → zapis 200 → Wyślij 200 → Akceptuj → **500**. W logu:
`ApiError: Pozycja nr 1: ilość w jednostce „szt" musi być liczbą całkowitą` (`warehouse.ts:1646` przez `createDocumentSync`).
Ten sam ułamek daje pakiet z `qty_per_param` i `qtyRound: none`.
**Skutek.** Klient dostał dokument z „1,5 szt kamery”, a zlecenia nie da się założyć. Wysłanej oferty nie można poprawić, więc
zostaje nowa wersja i ponowna wysyłka. W zakładce Oferty użytkownik widzi błąd serwera. Ścieżka szansy (`leads.ts:3933`)
mapuje ten błąd na 400 i pokazuje sensowny komunikat, ale dopiero przy wygranej.
**Miejsce.** `offers.ts:678` `qtyNum` i `:2957`/`:2995` (brak kontroli j.m.); `guard` `:605–618` nie zna `ApiError` z `warehouse.ts`,
więc wychodzi 500.
**Naprawa.** Walidować liczbę całkowitą dla towaru magazynowego w jednostce niepodzielnej już przy POST/PUT pozycji i przy rozwijaniu
pakietu (jedna funkcja z magazynem). W `guard` przepuszczać błędy z polem `status`.

### O3 — WYSOKA: każda pozycja ręczna dodana z edytora kasuje marżę, zysk i prowizję całej oferty, a kosztu nie da się wpisać
**Kroki** (`a5.cjs`, `ui1.cjs`, zrzut `shots/05-po-dodaniu.png`). Oferta z 10 kamerami ma marżę 24,49% (1200 zł). Dodanie z wyszukiwarki
„Materiały instalacyjne” jako własnej pozycji → `margin: null`, `oneTimeCost: null`, `salesCommission: null`. W pasku zostają
„Wdrożenie —”, „Marża —”, „Prowizja —”. Edytor nie ma pola kosztu (ani dla pozycji ręcznej, ani dla konta z kluczem kosztów).
**Skutek.** Stare oferty z V-Tools (`oferty/*.xlsx`) mają w każdej ofercie kilka pozycji spoza katalogu („SŁUP Z FUNDAMENTEM”,
„MATERIAŁY INSTALACYJNE”, „USŁUGA: PRACE ZIEMNE”), każdą z kosztem `CenaZK`. W CRM typowa oferta traci więc całą kontrolę
rentowności: nie widać progu minimalnej marży ani prowizji.
**Miejsce.** `frontend/src/components/offers/OfferEditor.tsx:1033–1041` (ręczna pozycja bez `unitCost`),
`OfferSectionCard.tsx:495–500` (koszt tylko do odczytu), `offer-calc.ts:153–161` (jedna pozycja bez kosztu zeruje sumę).
**Naprawa.** Edytowalny „Koszt jedn.” dla kont z `technical/oferty-koszty`. Przy pozycji ręcznej pytać o koszt albo przyjmować 0
z wyraźnym znacznikiem. Opcjonalnie liczyć marżę częściową z dopiskiem „bez N pozycji”.

### O4 — ŚREDNIA: nowa wersja dziedziczy datę i termin ważności, więc wersja przeterminowanej oferty od razu jest „po terminie”
**Kroki** (`a2.cjs` §4). OF/2026/10/001 (ważna do 2026-10-31, status „po terminie”) → Nowa wersja → w2 ma `date 2026-10-01`,
`validUntil 2026-10-31`. Wyślij → status „po terminie”. Akceptuj → 409 „straciła ważność … utwórz nową wersję”, co prowadzi w kółko.
**Skutek.** Typowa droga „oferta wygasła, zrób nową wersję” kończy się dokumentem z październikową datą, chyba że handlowiec
sam rozwinie zwiniętą sekcję „Dokument” i poprawi obie daty. Wydruk wewnętrzny pokazuje starą datę.
**Miejsce.** `offers.ts:2145–2167` (`...src` kopiuje `date`/`validUntil`).
**Naprawa.** Wersja dostaje `date = dziś`, a `validUntil = dziś + (stary validUntil − stara data)` (albo pusty termin).

### O5 — ŚREDNIA: wersja „osieroconej” wersji kończy się 500 (UNIQUE na numerze)
**Kroki** (`a2.cjs` §5). Szkic OF/2026/09/004 → Nowa wersja (004-w2) → usunięcie szkicu-korzenia (200; `parent_id` → NULL)
→ Nowa wersja z 004-w2 → **500 `UNIQUE constraint failed: offers.number`**. Rodzina liczy się od `parentId ?? id`, więc w2 staje się
korzeniem, `maxVersion` = 1, a numer wychodzi znowu „004-w2”.
**Miejsce.** `offers.ts:2137–2152`, `:765`. Usuwanie korzenia, który ma wersje: `:2094`.
**Naprawa.** Wersję liczyć po prefiksie numeru (`base-w%`), nie po `parent_id`. Alternatywnie blokować usunięcie oferty, która ma wersje.

### O6 — ŚREDNIA: oferta szansy z kosza daje się zaakceptować w zakładce Oferty i zakłada zlecenie poza lejkiem
**Kroki** (`a3.cjs`, `a4.cjs`). hA tworzy ofertę z szansy 49, wersję w2, przenosi szansę do kosza. Oferta jest dalej edytowalna
(PUT 200). `acceptBlocker` = null (blokada „Wygraną zrób z karty szansy” znika). Admin: Wyślij → Akceptuj → 200, zlecenie
ZL-2026-40512 bez `lead_id`.
**Skutek.** Po przywróceniu szansy z kosza istnieje zlecenie z jej oferty, o którym szansa nie wie (`order_id` pusty), więc da się
ją jeszcze raz „wygrać”. To dokładnie ta druga, równoległa droga do zlecenia, którą Faza 1 miała zamknąć.
**Miejsce.** `offers.ts:3360` (`lead = row && !row.deletedAt ? row : null`), `:3368–3376`.
**Naprawa.** Blokada `WIN_FROM_LEAD` także dla szansy w koszu (z komunikatem „przywróć szansę”). Edycję ofert szansy z kosza
traktować jak tryb odczytu.

### O7 — ŚREDNIA: ilość i cena wpisana z przecinkiem („1,5”) zapisuje się jako 15
**Kroki** (`ui1.cjs`, Chromium, `locale` en-US i pl-PL). Pole „Ilość” pozycji: wpisanie `1,5` → po wyjściu z pola zapis
`qty: 15`, wartość 7350 zł zamiast 735 zł. Żadnego ostrzeżenia. Pole ceny ma ten sam kod.
**Zastrzeżenie.** Potwierdzone w Chromium headless. Desktopowy Chrome z polskimi ustawieniami regionalnymi może przyjąć przecinek,
ale zależność od ustawień przeglądarki przy kwotach to i tak błąd.
**Miejsce.** `OfferSectionCard.tsx:476–488` i `:504–518` (`type="number"`, `Number(e.target.value)`). To samo w `OfferEditor.tsx:959` (rabat),
`:1108`, `:1128` (dzierżawa).
**Naprawa.** `type="text" inputMode="decimal"` i parser z przecinkiem (backend już go ma w `num()`), plus odrzucenie niejednoznacznych wpisów.

### O8 — ŚREDNIA: ręczna pozycja z edytora zawsze jest „robocizną”, więc ręcznie wpisany sprzęt nie wchodzi do dzierżawy ani do WZ
**Kroki** (`a5.cjs`). Własna pozycja z wyszukiwarki dostaje `kind: "labour"`. Edytor nie ma wyboru rodzaju (select zmienia tylko cykl).
Dzierżawa y2: `leaseBase` obejmuje tylko towar z magazynu, a „Słup z fundamentem 1200 zł” zostaje w kwocie jednorazowej.
**Skutek.** Sprzęt spoza kartoteki (słupy, szafy, rozdzielnice, częste w ofertach V-Tools) nie trafi do raty dzierżawy, a koszt
wdrożenia zostanie rozbity na sprzęt i robociznę błędnie.
**Miejsce.** `OfferEditor.tsx:1039`, `OfferSectionCard.tsx:440–465`.
**Naprawa.** Wybór „Sprzęt / Robocizna / Inne” dla pozycji ręcznej (API już przyjmuje `kind`).

### O9 — ŚREDNIA: wysłana oferta nie jest w pełni zamrożona: dane spółki i „Wykonanie oferty” czytane są na żywo
**Analiza kodu.** Pozycje, kwoty i opisy są kopiami (sprawdzone: zmiana ceny i kosztu w magazynie po wysłaniu nie zmienia
`oneTimePayable`, `a2.cjs` §1). Za to wydruk i strona klienta biorą NIP, adres i nazwę spółki z bieżącej kartoteki `companies`
(`offers.ts:4143`, `OfferEditor.tsx:372`), a „Wykonanie oferty” z bieżącego handlowca lub konta (`offers.ts:1016–1032`). Na żywo liczy się też
prowizja (stawka handlowca).
**Skutek.** Po zmianie adresu spółki, nazwiska albo przypisanego handlowca ponowny wydruk wysłanej oferty różni się od papieru u klienta.
**Naprawa.** Migawka danych sprzedawcy i `preparedBy` w ofercie w chwili wysłania.

### O10 — NISKA: data oferty sprawdzana tylko regexem: „2026-13-45” przechodzi i daje numer OF/2026/13/001
`a1.cjs`: POST z `date: "2026-13-45"` → 201, `OF/2026/13/001`. To samo dotyczy `validUntil` (np. 2026-02-31 przechodzi, o ile jest po dacie).
`offers.ts:654–661`. **Naprawa:** sprawdzić datę kalendarzową (round-trip przez `Date`).

### O11 — NISKA: numer nie podąża za datą i bywa używany ponownie
Zmiana daty z 2026-08-10 na 2027-01-05 zostawia `OF/2026/08/002` (`a2.cjs` §7). Usunięcie najwyższego szkicu w miesiącu
oddaje jego numer następnej ofercie (`OF/2026/08/002` dwa razy, §6). Do tego „Nowa oferta” na liście (`Oferty.tsx:589–591`) od razu
zakłada szkic z numerem, więc samo wejście i wyjście zostawia śmieci z numerami (w teście powstały 013–018). Front bierze datę
z `toISOString()` (UTC), więc między 0:00 a 1:00/2:00 czasu polskiego oferta dostaje wczorajszą datę.
**Naprawa:** licznik numerów odporny na usuwanie, numer nadawany przy wysłaniu albo blokada zmiany miesiąca; data lokalna z `zonedNow`.

### O12 — NISKA: konto bez wglądu w koszty może je nadpisywać przez API
`a3.cjs`: tech (bez `technical/oferty-koszty`) `PUT /offers/:id/items/:iid {unitCost: 0}` → 200. Admin widzi potem koszt 0.
Konto, które kosztów nie widzi, może więc po cichu zmienić marżę i prowizję liczoną innym. UI tego nie wysyła, to wyłącznie API.
`offers.ts:2961–2962`, `:2999–3004`. **Naprawa:** ignorować `unitCost` bez klucza kosztów.

### O13 — NISKA: wysyłka nie sprawdza minimum dokumentu
Oferta bez klienta, bez terminu ważności i na 0,00 zł (pozycja ręczna z domyślną ceną 0) → Wyślij 200, Udostępnij 200 (`a2.cjs` §8).
Pozycja ręczna z UI startuje z ceną 0 (`OfferEditor.tsx:1038`), więc zapomniana cena przechodzi do klienta.
`offers.ts:2236–2274`. **Naprawa:** przy wysłaniu wymagać klienta, terminu i kwoty > 0 (albo ostrzec o pozycjach za 0 zł).

### O14 — NISKA: wydruk: ilość × cena ≠ wartość o grosz przy rabacie pozycji
9,99 zł, rabat 12,5%, ilość 7: wydruk pokazuje cenę 8,74 i wartość 61,19 (8,74 × 7 = 61,18). `offerPrint.ts:460–470`
(cena efektywna niezaokrąglona przed mnożeniem, `lineTotal` zaokrąglony). **Naprawa:** zaokrąglić cenę efektywną do groszy i liczyć
z niej `lineTotal` (jedna formuła w `offer-calc.ts`).

### O15 — NISKA: brak górnych granic dzierżawy
`leaseMonths: 100000`, `leaseAnnualRate: 1e9` → 201 (`a1.cjs`). Horyzont marży to wtedy 8333 lata. `offers.ts:1711–1733`.
**Naprawa:** limity jak przy `contractMonths` (1–120) i rozsądny sufit procentu.

### O16 — NISKA: podwójne „Nowa wersja” tworzy dwie wersje
Dwa równoległe POST `/version` → w2 i w3 (`a4.cjs`). Brak idempotencji i blokady przycisku poza `busy`. **Naprawa:** odmawiać,
gdy w rodzinie istnieje szkic.

### O17 — NISKA: Enter w wyszukiwarce pozycji nie wybiera podpowiedzi z katalogu
`ui1.cjs`: wpisanie „__BHOF__Kamera” + Enter nie dodaje nic (0 wierszy). Przy braku trafień Enter dodaje pozycję ręczną.
Klawiatura działa więc niespójnie, a przy szybkiej pracy łatwo dodać ręczny duplikat zamiast towaru. `OfferItemPicker.tsx`.

### O18 — NISKA: zmiany pozycji nie trafiają do dziennika
PUT/DELETE pozycji i `PUT` sekcji nie wołają `logActivity` (`offers.ts:2977–3039`, `:2455–2540`). W szkicu nie da się ustalić, kto i kiedy
zmienił cenę, ilość albo usunął pozycję. Ślad jest tylko dla nagłówka, dodania sekcji i aktualizacji cen.

---

## Hipotezy niepotwierdzone

- **H-a.** Z `/offers/catalog/items` (`effectiveSalePrice` = zakup × (1 + narzut), gdy brak ceny sprzedaży) konto bez kluczy kosztów
  może odtworzyć cenę zakupu, jeśli zna globalny narzut. Narzutu API ofert nie wystawia, więc to tylko wyciek pośredni.
- **H-b.** Równoczesna edycja: zapis nagłówka i pozycji jest polowy (PATCH), więc różne pola dwóch osób się nie gubią (`a4.cjs`),
  ale ta sama pozycja lub to samo pole = ostatni wygrywa, bez ostrzeżenia. Nie odtwarzałem w dwóch przeglądarkach.
- **H-c.** Rabat dokumentu obniża też ratę dzierżawy (`leaseMonthlyNet = leaseMonthly × (1 − rabat)`). Wygląda na celowe,
  ale nigdzie nie jest to opisane. Do potwierdzenia u właściciela.
- **H-d.** Szkic WZ z akceptacji ma `unitPrice` katalogową (przed rabatem pozycji i dokumentu), więc wartość WZ ≠ wartość oferty
  (`offers.ts:3475–3479`). Nieistotne, jeśli WZ jest tylko ilościowa.

## Braki do gotowości (codzienna praca zamiast V-Tools)

| Prio | Brak | Dlaczego potrzebne |
|---|---|---|
| **P1** | Edycja **kosztu** pozycji (zwłaszcza ręcznej) i wybór **rodzaju** (sprzęt/robocizna) w edytorze | O3/O8. V-Tools pokazuje `CenaZK` i marżę każdej pozycji. Bez tego marża i prowizja to „—” w prawie każdej realnej ofercie |
| **P1** | Domknięcie **rodziny wersji** (stara wersja = zastąpiona, link wygaszony, jedna akceptacja) | O1 |
| **P1** | **Rabat pozycji** i **pozycja opcjonalna** w edytorze | API i wydruk to obsługują, UI nie ma pól. V-Tools ma kolumnę „Rabat” |
| **P1** | Edycja **nazwy** pozycji (ADV3-12, nadal otwarte) | Oferta ręczna z V-Tools ma długie opisy, które się dopieszcza pod klienta |
| **P2** | **VAT / brutto** na dokumencie dla klienta (choćby wiersz informacyjny „VAT 23%: …, brutto: …”) | Moduł liczy tylko netto. Klienci niebędący VAT-owcami (wspólnoty, osoby fizyczne) pytają o brutto |
| **P2** | **Zestawienie produktowe** / eksport XLSX (BOM zsumowany po wariantach) | Arkusz „Zestawienie produktowe” w każdej ofercie V-Tools służy do zamówień u dostawców |
| **P2** | **Podsumowanie wariantów obok siebie** („Wariant I: 47 395 zł / Wariant II: 60 720 zł”) na dokumencie dla klienta | V-Tools (oferta 1099) daje klientowi do wyboru dwa warianty z sumami. Wydruk kliencki pokazuje tylko wybrany |
| **P2** | Pakiety w bazie: **0 pakietów** w `data/alfa.db` | Przyciski „+ CCTV” itp. otwierają pusty dialog. Bez zasianej biblioteki oferta od zera to ręczne klikanie każdej pozycji |
| **P2** | Walidacja przed wysłaniem (klient, termin, kwota > 0, ilości całkowite) | O2, O13 |
| **P3** | Serwerowy PDF / wysyłka e-mailem z CRM | Dziś „Zapisz jako PDF” z okna druku i link. Brak śladu, co i kiedy poszło do klienta |
| **P3** | Pozycja ujemna / rabat kwotowy (np. „rabat za rozbudowę −500 zł”) | `num()` odrzuca wartości ujemne. Rabat jest tylko procentowy |
| **P3** | Kopia oferty jako nowa (inny klient), nie tylko wersja | Częste przy podobnych obiektach |
| **P3** | Dziennik zmian pozycji | O18 |

## Sprawdzone i czyste

- **Arytmetyka** (`a1.cjs`): sumy pozycji, ilości ułamkowe (3 × 0,333 × 10,01), rabat pozycji i dokumentu, abonament po rabacie,
  dzierżawa y2 z domyślnym procentem 117% po `leaseAnnualRate: 0`, `oneTimePayable` bez sprzętu w dzierżawie, horyzont
  marży = dzierżawa, prowizja od zysku. Wszystko zgodne z opisem w `offer-calc.ts` co do grosza. Ilość i cena ujemna → 400,
  „12,5” → 12,5, „1.234,5” → 400.
- **Zamrożenie** (`a2.cjs` §1): wszystkie 11 mutacji wysłanej oferty (nagłówek, `status`, pozycje, sekcje, reprice, opisy, DELETE,
  ponowne wysłanie) → 409. Zmiana ceny i kosztu w magazynie po wysłaniu nie rusza kwot, tylko pokazuje `priceDrift`.
- **Uprawnienia** (`a3.cjs`): handlowiec B dostaje 404 na GET/PUT/pozycje/share/version/reprice cudzej oferty, lista `?leadId=` cudzej
  szansy jest pusta, przepięcie na cudzą szansę → 400, klient spoza portfela bez NIP-u → 400. Viewer: share/PUT/version → 403.
  Konto bez kosztów: brak pól kosztowych w szczegółach, liście, katalogu i `/services`. Tryb szansy: lista tylko swoich,
  POST bez szansy → 400, zapis pakietu → 403. Akceptacja oferty żywej szansy z zakładki Oferty → 409.
- **XSS** (`a5.cjs` + `ui2.cjs`, zrzut `shots/10-public.png`): ładunki `"><img onerror>`, `<script>`, `javascript:` w kliencie, obiekcie,
  adresie, sekcji, nazwie, j.m., uwagach, tytule i treści opisu. Na stronie publicznej (iframe sandbox), w podglądzie i w oknie wydruku
  wewnętrznego wszystko wyświetla się jako tekst, `window.__xss` = 0, brak dialogów.
- **Wydruk**: 62 pozycje, nazwa 300+ znaków, kwota 1 234 567,89 zł, polskie cudzysłowy i `&`. Układ się nie rozjeżdża, sumy się zgadzają.
- **Wydajność** (`a4.cjs`): oferta z 400 pozycjami: GET 9 ms (140 kB), PUT pozycji 10 ms, POST 10–13 ms, reprice-preview 7 ms. Podwójna
  akceptacja jest zabezpieczona statusem (tu obie dostały błąd O2).

## Sprzątanie

Backend 4041 zatrzymany (PID z `backend.pid`), przeglądarki zamknięte przez skrypty. Wszystkie dane testowe (oferty 754+, zlecenia
426–429, konta `__BHOF__*`) są tylko w kopii `scratchpad/bughunt-oferty/db/alfa.db`.

---

## Naprawy — kontrakt backend↔front

Ustalone przez ekipę backendu na starcie napraw (2026-11-28). Pola kosztowe (oznaczone *K*) są wycinane z odpowiedzi
dla kont bez `technical/oferty-koszty`, tak jak `margin`.

**O3 — marża przy pozycjach bez kosztu** (`totals` w `GET /offers/:id`, w liście `GET /offers` i w każdej odpowiedzi z `loadOfferSync`):
- `totals.marginIncomplete: boolean` *K* — `true`, gdy choć jedna pozycja WLICZANA do kwoty ma `unitCost = null`.
- `totals.missingCostCount: number` *K* — ile takich pozycji (do napisu „marża bez N pozycji”).
- `totals.marginRevenue: number` *K* — przychód w okresie marży z pozycji o znanym koszcie (przy pełnych danych = `horizonRevenue`).
- Gdy `marginIncomplete`, a choć jedna wliczana pozycja ma koszt: `oneTimeCost*`, `monthlyCost`, `horizonCost`, `margin`,
  `salesCommission`, `companyProfit`, `companyProfitPct`, `belowMinMargin` liczone są WYŁĄCZNIE z pozycji o znanym koszcie
  (ich przychód vs ich koszt), zamiast `null`. Gdy żadna wliczana pozycja nie ma kosztu — jak dotąd `null`.
- Koszt pozycji: `POST /offers/:id/items` i `PUT /offers/:id/items/:iid` przyjmują `unitCost` (liczba ≥ 0, przecinek dozwolony;
  w PUT `null` = „koszt nieznany”). Przyjmowany TYLKO od konta z `technical/oferty-koszty`; bez klucza pole jest ignorowane (O12).
  Pozycja ręczna bez `unitCost` = koszt nieznany (liczy się do `missingCostCount`).

**O1 — rodzina wersji** (rodzina = numer bazowy `OF/RRRR/MM/NNN` + jego `-wN`):
- `offer.status` może mieć wartość wyliczaną **`"superseded"`** (w bazie dalej `sent`): wysłana wersja, dla której w rodzinie
  istnieje NOWSZA wersja ~~(także szkic)~~ **wysłana albo zaakceptowana** (zmiana po retescie R3/R4 — patrz `docs/RETEST-2026-11-28-OFERTY.md`, „Naprawy”). Nowe pole `offer.supersededBy: { id: number; number: string } | null` (szczegóły i lista).
- `POST /offers/:id/accept` → 409 z `code`: `"OFFER_SUPERSEDED"` (zastąpiona) albo `"OFFER_FAMILY_ACCEPTED"` (w rodzinie jest już
  zaakceptowana wersja; pole `acceptedNumber`). Te same komunikaty trafiają do `offer.acceptBlocker`.
- `POST /offers/:id/version` → 409 `code: "OFFER_FAMILY_HAS_DRAFT"` (+ `draftId`, `draftNumber`), gdy w rodzinie jest już szkic (O16).
- Link klienta do zastąpionej wersji: `GET /api/public-offer/:token` → **410** `{ success: false, code: "OFFER_SUPERSEDED",
  error: "Ta oferta została zastąpiona nowszą wersją…", data: { number } }` — bez pozycji i kwot. `POST /:id/share` zastąpionej → 409.

**O2 — ilość niepodzielna**: zapis pozycji (POST/PUT), dodanie/przeliczenie pakietu, wysyłka i akceptacja → 400
`code: "OFFER_QTY_NOT_INTEGER"` (+ `itemId`, gdy pozycja już istnieje) z komunikatem wskazującym pozycję. Reguła = jednostka
TOWARU z magazynu (`warehouse.ts`, `INTEGER_UNITS`: szt, kpl, para, op…), bo ta sama reguła blokowała WZ przy akceptacji.

**O13 — wysyłka**: `POST /:id/send` → 400 `code: "OFFER_SEND_INCOMPLETE"`, `problems: string[]` (brak klienta, kwota 0 zł).
Brak terminu ważności nie blokuje: wysyłka ustawia `validUntil = dziś + 30 dni` i mówi o tym w `message`.

**O6 — szansa w koszu**: każda zmiana oferty takiej szansy (nagłówek, pozycje, sekcje, opisy, wysyłka, wersja, usunięcie,
akceptacja) → 409 `code: "LEAD_IN_TRASH"`; `acceptBlocker` = „Szansa jest w koszu — przywróć ją…”. Front: tryb odczytu.

**O14 — cena po rabacie pozycji**: pozycje w `GET /offers/:id` i w publicznym widoku mają `effectiveUnitPrice`
(cena po rabacie pozycji, zaokrąglona do groszy); `lineTotal = round2(effectiveUnitPrice × qty)`. Wydruk ma brać te pola.

**O9 — migawka sprzedawcy**: `offer.sellerSnapshot: { company: {name, fullName, nip, regon, krs, address, postalCode, city} | null;
preparedBy: string | null; preparedByPublic: string | null } | null` — dla ofert wysłanych po tej zmianie (zapis przy wysyłce).
Wydruk i strona klienta mają brać spółkę z migawki, gdy jest (`preparedBy*` w ofercie już ją uwzględniają).

---

## Naprawy — backend

Ekipa backendu, 2026-11-28. Zakres: `src/routes/offers.ts`, `src/lib/offer-calc.ts`, `src/lib/offer-costs.ts`,
`src/routes/warehouse.ts` (tylko `export isIntegerUnit`). Bez migracji i bez zmian `schema.ts`. Testy: nowe przypadki
w `scripts/test-offers.ts` (blok „BUGHUNT 2026-11-28”) i `scripts/test-offer-calc.ts` (O3, O14).

| Błąd | Status | Co zrobiono |
|---|---|---|
| **O1** | naprawiony | Rodzina wersji liczona po numerze (`OF/…/NNN` + `-wN`). Wysłana wersja z nowszą wersją w rodzinie (także szkicem) ma status wyliczany `superseded` + `supersededBy`. Akceptacja: 409 `OFFER_SUPERSEDED` / `OFFER_FAMILY_ACCEPTED`; sprawdzenie rodziny także w `acceptOfferWithOrderSync` (wspólne z wygraną z karty szansy), w synchronicznej transakcji better-sqlite3, więc równoległe żądania nie przejdą obu. Link klienta do zastąpionej wersji → 410 z komunikatem, bez kwot; `share` zastąpionej → 409. Usunięcie szkicu nowszej wersji „odwiesza” poprzednią (stan wyliczany). |
| **O2** | naprawiony | `assertWholeQtySync`: jednostka TOWARU z kartoteki (`INTEGER_UNITS` z `warehouse.ts`) wymaga liczby całkowitej przy POST/PUT pozycji, dodaniu i przeliczeniu pakietu, wysyłce i akceptacji (400 `OFFER_QTY_NOT_INTEGER` z nazwą pozycji). `guard` przepuszcza błędy z polem `status` z innych modułów (nigdy 500 za błąd biznesowy). Pozycje ręczne (np. kabel w „m”) nadal mogą być ułamkowe. |
| **O3** | naprawiony (backend) | `computeOffer` liczy koszty/marżę/prowizję/próg z pozycji o znanym koszcie + `marginIncomplete`, `missingCostCount`, `marginRevenue` (pola kosztowe). API już przyjmowało `unitCost` w POST/PUT pozycji — potwierdzone, teraz tylko z kluczem kosztów. UI (pole kosztu, znacznik) — ekipa frontu. |
| **O4** | naprawiony | Nowa wersja: `date = dziś` (strefa Warszawa), `validUntil = dziś + (stary termin − stara data)`; bez terminu — bez terminu. |
| **O5** | naprawiony | Numer i wersja z rodziny po numerze (max wersji z numerów), nie po `parent_id`. Korzeń usunięty → `parent_id` nowej wersji = wersja źródłowa. |
| **O6** | naprawiony | Oferta szansy w koszu: wszystkie mutacje (nagłówek, pozycje, sekcje, opisy, reprice, wysyłka, wersja, usunięcie) i akceptacja → 409 `LEAD_IN_TRASH`; `acceptBlocker` z komunikatem „przywróć szansę”. Po przywróceniu wszystko jak dawniej (blokada „z karty szansy”). |
| O7 | — | Front (pola liczbowe z przecinkiem). Backend już przyjmuje „1,5”. |
| O8 | — | Front (wybór rodzaju pozycji ręcznej). API przyjmuje `kind` — potwierdzone. |
| **O9** | naprawiony bez migracji | Przy wysyłce zapis migawki (spółka, „Wykonanie oferty”, stawka prowizji) w `activity_log` (`field = 'seller_snapshot'`, JSON w `new_value`). Odczyt oferty wysłanej/zamkniętej bierze dane z migawki (`offer.sellerSnapshot`, `preparedBy*`, prowizja); publiczna strona — spółkę z migawki. Oferty wysłane wcześniej — na żywo jak dotąd. **Docelowo migracja:** kolumna `offers.seller_snapshot TEXT` (JSON) zamiast wpisu w dzienniku. Wydruk wewnętrzny bierze spółkę z frontu — ekipa frontu ma czytać `sellerSnapshot.company`. |
| **O10** | naprawiony | `optDate` sprawdza datę kalendarzową (round-trip UTC). |
| **O11** | naprawiony częściowo | (a) Licznik numerów bierze maksimum także z dziennika (`Utworzono/Usunięto ofertę OF/…`), więc numer usuniętego szkicu nie wraca — bez nowej tabeli. (b) Zmiana daty samodzielnego szkicu (bez wersji) na inny miesiąc → nowy numer z tego miesiąca (wpis w dzienniku). Wersje zachowują numer rodziny. (c) `todayISO` = `zonedToday()` (Europe/Warsaw). **Nie zrobione:** „Nowa oferta” na liście od razu zakłada szkic z numerem — to zachowanie frontu (`Oferty.tsx`). Porządny licznik odporny na wszystko = tabela liczników (migracja). |
| **O12** | naprawiony | `unitCost` z ciała POST/PUT pozycji tylko z kluczem `technical/oferty-koszty`; bez klucza ignorowany (POST bierze koszt z kartoteki). |
| **O13** | naprawiony | Wysyłka: 400 `OFFER_SEND_INCOMPLETE` + `problems[]` przy braku klienta (nazwa albo kontrahent) i kwocie 0,00 zł (jednorazowo i miesięcznie). Brak terminu ważności nie blokuje — ustawiamy 30 dni (od dziś albo od daty oferty, jeśli późniejsza) i mówimy o tym w `message`. Pozycji za 0 zł przy kwocie > 0 nie blokuję (gratisy bywają celowe) — ostrzeżenie może dać front. |
| **O14** | naprawiony (backend) | `effectiveUnitPrice = round2(cena × (1 − rabat))`, `lineTotal = round2(effectiveUnitPrice × ilość)` — jedna formuła w `offer-calc.ts`, użyta też w `loadOfferSync`; pole `effectiveUnitPrice` na pozycjach (wewnętrznie i publicznie). Wydruk (`offerPrint.ts`) — ekipa frontu. |
| **O15** | naprawiony | `leaseMonths` 1–120 (jak `contractMonths`), `leaseAnnualRate` ≤ 500%. |
| **O16** | naprawiony | Nowa wersja odmawia (409 `OFFER_FAMILY_HAS_DRAFT`), gdy w rodzinie jest szkic — także wersja ze szkicu (szkic poprawia się wprost). Równoległe POST → 201 + 409 (test). |
| O17 | — | Front (Enter w wyszukiwarce). |
| **O18** | naprawiony | Dziennik dla POST/PUT/DELETE pozycji (pole po polu, koszt bez kwot w opisie — dziennik czytają też konta bez klucza kosztów) i PUT sekcji. |

**Decyzje i zastrzeżenia**
- „Zastąpiona” jest stanem WYLICZANYM (słownik `status` w schemacie jest zamknięty, migracja zakazana). Filtr listy `?status=sent`
  dalej działa po kolumnie, więc zwraca też wersje zastąpione (ze statusem `superseded` w odpowiedzi).
- Wersję z zaakceptowanej oferty nadal da się utworzyć i wysłać (np. aneks/korekta dokumentu), ale nie da się jej zaakceptować.
- Karta szansy (`leads.ts`) ma własne `offerEffectiveStatus` i nie pokazuje `superseded`; w lejku szansy problem O1 nie występował
  (`closeOtherOffers`), więc zostawiłem bez zmian.
- `offer-costs.ts` jest teraz jedyną listą pól kosztowych (`offers.ts` ją importuje) — zamknięty TODO o dwóch kopiach.
- Hipotezy H-a…H-d — bez zmian (poza zakresem napraw).

---

## Naprawy — front

Ekipa frontu, 2026-11-28. Zakres `frontend/**`, kontrakt jak w sekcji wyżej. Przeklikane w Chromium (locale pl-PL i en-US) na kopii
`scratchpad/fix-oferty-fe/db/alfa.db`, backend z bieżącego kodu repo na 4043 (już zatrzymany), skrypty `fix-oferty-fe/ui1–ui4.cjs`,
zrzuty `fix-oferty-fe/shots/fe-*.png`. `tsc -p tsconfig.app.json` czysty; eslint zgłasza tylko błędy sprzed zmian (`TextBlockRow`, `_k` w PackageEditor).

**Pola liczbowe (O7).** Nowy `components/offers/DecimalInput.tsx` (`type="text" inputMode="decimal"`) i czysta funkcja
`parseDecimalField` w `offersShared.ts` na parserze Kadr (`fieldToNum`/`isNumFieldValid` z `components/kadry/shared.ts`): przecinek
albo kropka, spacje tysięcy, dopisek „zł”; „1.234,56”, „abc”, „12h” → błąd pod polem, nic nie idzie do serwera; Esc cofa, Enter zapisuje.
Reguły per pole: min/max, liczba całkowita, puste = błąd / `null` / 0. Zamienione WSZYSTKIE pola liczbowe modułu: ilość, cena, koszt
(pozycja ręczna), parametr pakietu na sekcji, rabat dokumentu (0–100), czas kontraktu (całkowity 1–120), dzierżawa: miesiące (całkowite 1–120)
i procent; dialog „Dodaj pakiet” (parametry); edytor pakietu (ilość stała, na jednostkę, zakres od/do, wartość domyślna, podgląd); filtry
kwot na liście (dawniej `parseFloat`: „1 234” → 1). Wynik: „1,5”, „1.5” → 1,5; „1 234,56” → 1234,56 niezależnie od locale. Pole z błędem
nie daje zwinąć sekcji nagłówka (`AutoCollapse`), bo zwinięcie gubiło wpis i komunikat.

**O2.** `INTEGER_UNITS`/`isIntegerUnit` w `components/warehouse/warehouseShared.ts` (lustro backendu, o którym mówił komentarz w `warehouse.ts`).
Towar z magazynu w szt/kpl/op/para: ułamek → błąd przy polu („W „szt” tylko liczba całkowita”), stara pozycja z ułamkiem świeci od wejścia.
Błąd zapisu pozycji (400 z backendu) staje pod polem tej pozycji, nie w alercie. 400 `OFFER_QTY_NOT_INTEGER` z `itemId` z wysyłki/akceptacji
→ komunikat w oknie i przy polu ilości tej pozycji (`itemErrors`). Dialog „Dodaj pakiet” pokazuje błąd w stopce zamiast alertu.

**O3.** Pozycja ręczna ma pole „Koszt jedn.” (tylko gdy przychodzą koszty, czyli z `technical/oferty-koszty`; puste = koszt nieznany → `null`).
Podsumowanie: przy `marginIncomplete` widoczny dopisek „niepełna: N pozycji bez kosztu” pod Wdrożeniem i Marżą, w dymkach przychód z pozycji
o znanym koszcie (`marginRevenue`). Wydruk wewnętrzny: dopisek „niepełna: N poz. bez kosztu” przy marży.

**O1 / O16.** Typy: status `superseded`, `offer.supersededBy`, `sellerSnapshot`, `effectiveUnitPrice`, `marginIncomplete`/`missingCostCount`/
`marginRevenue` (`lib/api.ts`). Status „Zastąpiona wersją N” w pasku edytora i na liście (`offerStatusLabel`); w edytorze baner z przyciskiem
„Otwórz wersję N →”, brak Akceptuj/Odrzucona, „Utwórz link dla klienta” wyłączone. „Nowa wersja” przy istniejącym szkicu (409
`OFFER_FAMILY_HAS_DRAFT`) pyta i otwiera ten szkic. Strona klienta: 410 `OFFER_SUPERSEDED` → „Ta oferta została zastąpiona nowszą wersją”
z numerem z `data.number`.

**O6.** Szansa w koszu → edytor tylko do odczytu z banerem. Brak osobnej flagi w szczegółach, więc rozpoznanie po `acceptBlocker`
(„… jest w koszu …”) i dodatkowo po pierwszym 409 `LEAD_IN_TRASH`. **Do backendu:** przydałoby się pole `offer.leadInTrash`, żeby nie wiązać się z tekstem.

**O8.** Pozycja ręczna: wybór „Sprzęt / Robocizna / Inne / Abonament (co miesiąc)” (`data-testid="offer-item-kind"`).

**O9.** Edytor, podgląd i wydruk biorą spółkę z `offer.sellerSnapshot.company`, gdy migawka jest (`OfferPreviewDialog` przyjmuje `PrintCompany`).
Strona klienta bierze `company` z odpowiedzi publicznej — podmiana na migawkę jest po stronie backendu.

**O11 (część frontu).** „Nowa oferta” na liście: data lokalna (`todayIsoLocal`) zamiast `toISOString()`. Szkic z numerem nadal powstaje od razu
(przejście na tryb „niezapisanej oferty” jak z szansy — otwarte).

**O13.** Pigułka „cena 0 zł” przy pozycji; okno „Wyślij” wymienia braki (klient, termin → 30 dni, pozycje za 0 zł, ułamkowe sztuki);
400 `OFFER_SEND_INCOMPLETE` zostaje w oknie; po wysyłce bez terminu alert z komunikatem backendu o dopisanym terminie.

**O14.** Wydruk bierze `effectiveUnitPrice` (fallback: to samo zaokrąglenie do groszy). Nie przeklikane w przeglądarce — edytor nie ma pola
rabatu pozycji.

**O17.** Wyszukiwarka pozycji: Enter wybiera podświetloną podpowiedź (domyślnie pierwszą z katalogu), strzałki ↑/↓, Esc zamyka;
pozycja ręczna — gdy nic nie pasuje albo zjedzie się na nią strzałką.

Bez zmian we froncie: O4, O5, O10, O12, O15 (limity sprawdza backend, front ma 1–120 dla miesięcy), O18 — backend.

## Bugfixy po 1.26.2

Bez migracji i bez zmian w `schema.ts`. Testy przeszły na kopii bazy (`test-on-copy`). Przeklikane w Chromium na kopii (backend 4063,
skrypt `scratchpad/oferty-fix3/ui1.cjs`).

**O11: nowa oferta bez szkicu.** `/technical/oferty/nowa` otwiera dokument niezapisany (`blankOfferDetail`, id 0), tym samym
mechanizmem co nowa oferta z karty szansy (`ensureOfferId` w `OfferEditor`). Zmiany nagłówka (klient, obiekt, data…) zbiera
`onDraftHeader` i trzyma lokalnie. `POST /offers`, a z nim numer, idzie dopiero przy pierwszej treści: sekcji, pakiecie albo opisie.
Wyjątkiem jest wybór szansy, który zakłada ofertę od razu, bo backend uzupełnia z niej klienta. Gdy ktoś wyjdzie z oferty założonej
w tej wizycie bez sekcji, oferta jest kasowana.
Przeklikane: wejście, wpisanie obiektu i powrót nie zmieniają liczby ofert, wpisów „Utworzono” ani maksymalnego numeru. Po wyborze
kontrahenta oferta nadal jest niezapisana. Pakiet Kenik nadał numer, potem wysyłka przeszła (12 417 zł).
Uwaga: numer może przeskoczyć, bo R6 liczy też numery z dziennika (szkice usunięte wcześniej). To celowe, numer nie wraca do obiegu.

**R7: pakiet z ułamkowym mnożnikiem.** `packageFractionWarnings` (`src/lib/offer-packages.ts`, lustro w `offersShared.ts`) sprawdza
towar w jednostce niepodzielnej bez zaokrąglenia „w górę”: tryb stały i parametryczny dla wartości 1…64 (w zakresie slotu).
- `POST`/`PUT /offers/packages` zwracają `warnings`.
- Edytor pakietu pokazuje żółtą ramkę na bieżąco, a przy zapisie okno z przykładem („przy liczba kamer = 1 wyjdzie 0,5 szt… zaokrąglimy
  w górę do 1 szt”) i przyciskami „Wróć i popraw” / „Zapisz mimo to”.
- `POST /:id/sections` i `/reexpand` zaokrąglają w górę (`roundUpProjectDraftQtys`, tak jak `/from-monitoring`) zamiast odrzucać
  dodanie z `OFFER_QTY_NOT_INTEGER`. Zwracają `warnings` i komunikat; edytor oferty pokazuje je w niebieskiej ramce `oferta-notice`.
- Przeklikane: 3 kamery × 0,5 → 2 szt z informacją.

**Cena aktualna — potwierdź.**
- Backend: `POST /warehouse/items/:id/confirm-price` (te same uprawnienia co edycja ceny, czyli edycja `technical/magazyn`) i
  `POST /services/:id/confirm-price` (`canWriteServices`). Odświeżają tylko `priceUpdatedAt` i `updatedBy`, kwot nie ruszają.
  Do dziennika trafia `field = price_confirmed`, kto i kiedy. Zwracają 400 bez ceny, 409 dla archiwum, 404 dla braku.
- Front: ikona przy przeterminowanej cenie w Magazynie (lista i formularz towaru) oraz w Usługach (kolumna ceny).
- Katalog startowy: na liście „Do przejrzenia” przycisk „Potwierdź” dla pozycji `confirmOnly`.
- Trwały identyfikator bez migracji: zasiew zapisuje mapę „klucz katalogu → id” w `activity_log` (`entity_type = catalog_seed`,
  `field = seed_map`). Przegląd dopasowuje najpierw po mapie, potem po SKU, kodzie i nazwie, a na końcu pozycyjnie między dopasowanymi
  sąsiadami. Towar bez SKU po zmianie nazwy zostaje na liście nawet po skasowaniu mapy (test).
- Przeklikane: magazyn (43 → 42 przyciski, wpis „Potwierdzono aktualność ceny… (zakup 65 zł, sprzedaż 85 zł)”), formularz towaru,
  usługi (13 → 12), katalog (22 → 21 z 22).

**Hipotezy i pozycje „otwarte/częściowe”**

| Pozycja | Wynik |
|---|---|
| H1 (numer wersji z numeru rodziny) | potwierdzone, naprawione: `familyBase` obcina `-wN`, numer kolejnej wersji liczony od bazy rodziny (test) |
| H2 (stary adres po zmianie numeru szkicu) | potwierdzone, naprawione: `/number/:slug` szuka w dzienniku `field = number`, front przechodzi na aktualny adres (`replace`) |
| H-d (WZ z ceną katalogową) | potwierdzone, naprawione: `unitPrice` WZ = cena efektywna pozycji × (1 − rabat dokumentu) (test) |
| U1 (odrzucenie oferty szansy w koszu) | potwierdzone, naprawione: `reject` woła `assertLeadNotTrashed` (test) |
| H-a (odtworzenie zakupu z ceny sprzedaży) | zamknięte: API ofert nie wystawia narzutu, a cena sprzedaży wyliczana z zakupu działa tak z założenia |
| H-b (ostatni zapis wygrywa) | potwierdzone dla tego samego pola, ale blokada edycji to nowa funkcja — odłożone |
| H-c (rabat obniża ratę dzierżawy) | zamknięte jako celowe (`leaseMonthlyNet = leaseMonthly × (1 − rabat)` w kalkulatorze). Decyzja należy do właściciela |
| H3 (rabat pozycji w danych dev) | zamknięte: w `data/alfa.db` (odczyt) 0 pozycji z `discount_pct > 0` |
| H4 (filtr „Zastąpiona” na liście) | zamknięte: filtr statusu bierze wszystkie klucze `OFFER_STATUS_META`, w tym `superseded` |
| U2 | zamknięte: zachowanie do przyjęcia, bez zmian |
| Karta szansy nie pokazuje „zastąpiona” | odłożone: kod w `sales/*`/`leads.ts` (inna ekipa) |

**Komunikaty błędów (punkt 5).** `API_ERROR_TEXT` ma polskie odpowiedniki dla `OFFER_FAMILY_ACCEPTED`, `OFFER_FAMILY_HAS_DRAFT`,
`OFFER_QTY_NOT_INTEGER`, `OFFER_SEND_INCOMPLETE`, `LEAD_IN_TRASH` i `OFFER_SUPERSEDED`. Komunikaty backendu dla `FAMILY_ACCEPTED`,
`SUPERSEDED` i `QTY_NOT_INTEGER` mówią, co zrobić. Przeklikane:
- `SEND_INCOMPLETE` i `QTY_NOT_INTEGER`: w oknie „Wyślij”, ten drugi także przy polu ilości.
- `FAMILY_HAS_DRAFT`: pytanie „Otworzyć go zamiast…” otwiera szkic.
- `FAMILY_ACCEPTED`: baner i nieaktywny przycisk „Akceptuj”.
- `SUPERSEDED`: baner z linkiem do nowej wersji; strona klienta mówi o nowszej wersji.
- `LEAD_IN_TRASH`: baner, a usunięcie z listy pokazuje alert z komunikatem.

Nigdzie nie ma kodu ani „Błąd 409”.

**Odłożone (wymagają migracji):** kolumna migawki sprzedawcy `offers.seller_snapshot`, tabela licznika numerów (zamiast maksimum
z ofert i dziennika), kolumna `seed_key` w kartotekach (mapa w dzienniku ją zastępuje).
