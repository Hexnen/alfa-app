# Pipeline leadów dla ISTNIEJĄCYCH klientów i obiektów — strona szansy (analiza D1)

Data: 2026-11-26. Tryb: tylko odczyt (zero zmian w kodzie), `master` @ e85ac57 (v1.24.2).
Zakres: szansa (zakładanie, widoczność, bramki, typy, UX). Oferta, zlecenie i usługi obiektu dla istniejących obiektów są w `PIPELINE-LEADOW-ANALIZA-D2.md`, tu tylko jako zależności.
Wiążące: `PIPELINE-LEADOW-DECYZJE.md` (UX nadrzędny; 1 szansa = 1 obiekt, nowy albo wskazany z kartoteki; konwersja/zlecenie nie zakładają wtedy nowego obiektu), plan `PIPELINE-LEADOW-PLAN.md` v2.
Przeczytane: `src/routes/leads.ts`, `src/lib/sales-leads.ts`, `src/lib/sales-scope.ts`, `src/lib/object-catalog.ts`, `src/routes/{objects,contacts}.ts` (fragmenty), `src/middleware/auth.ts` (API_TAB_MAP), `src/db/schema.ts` (contractors, objects, object_services, leads, contacts, orders), frontend: `LeadDialog.tsx`, `LeadConvertDialog.tsx`, `SalesEntitySections.tsx`, `HandlowyLeadDetails.tsx`, `ObjectDetails.tsx`, `Contractors.tsx`, `HandlowyKontakty.tsx`, `HandlowyPulpit.tsx`, `HandlowyLeady.tsx`, `App.tsx` (AccessGuard). Nakładanie z `ADWERSARZ-2` K4 zaznaczam, żeby nie dublować.

---

## 1. Stan dziś: szansa dla istniejącego kontrahenta / obiektu

### 1.1 Skąd się zakłada
- **Jedyne wejście: „Nowa szansa” na `/handlowy/leady`** (`HandlowyLeady.tsx:461`, plus „+” na kolumnach kanbanu). Pulpit, Kontakty, karta obiektu i karta kontrahenta przycisku nie mają.
- **Karta obiektu** (`ObjectDetails.tsx:1057`) i dialog „Sprzedaż — X” na liście kontrahentów (`Contractors.tsx:976-992`; osobnej karty kontrahenta nie ma) pokazują `LeadsSection` (`SalesEntitySections.tsx:36-121`). To lista tylko do odczytu: bez „Nowa szansa”, bez ofert i zleceń obiektu.
- Handlowiec z samymi kluczami `handlowy/*` **w ogóle nie wejdzie** na `/objects/:id` ani `/contractors`. AccessGuard przekierowuje go na `/` (`App.tsx:351-360`), a API `/objects` i `/contractors` wymaga kluczy `objects`/`contractors` (`auth.ts:154,176`). Link „Obiekt” na karcie szansy (`HandlowyLeadDetails.tsx:776-782`) i link do kontrahenta w Kontaktach (`HandlowyKontakty.tsx:459`) prowadzą go więc donikąd.

### 1.2 Co dialog podpowiada z kartoteki
Wejście jest tylko przez NIP (`LeadDialog.tsx:170-200`): `GET /leads/nip-check/:nip` (`leads.ts:748-836`) zwraca `{id, name, city, active, mine}` kontrahenta i otwarte szanse z tym NIP-em. Dialog sam podpina wtedy kontrahenta (zielona karta).

| Dane | Podpowiadane dla istniejącego klienta? | Uwagi |
|---|---|---|
| nazwa, miasto klienta | tak (z nip-check) | tylko do wyświetlenia |
| telefon / e-mail klienta | **nie, a pola znikają** | przy kontrahencie dialog chowa telefon i e-mail, a zapis zeruje `prospectPhone/Email` (`LeadDialog.tsx:263-264`). Kontrahent ma je w kartotece, ale szansa ich nie pokazuje |
| osoba kontaktowa | nie w dialogu | na karcie szansy kontakty kontrahenta są widoczne (`leads.ts:849-860`) |
| obiekt | **nie ma wyboru obiektu** | dialog nie ma pola `objectId` ani pickera (to samo co ADWERSARZ-2 K4) |
| adres, miasto, pinezka obiektu | nie | wpisuje się od nowa, adres jest schowany w „Więcej szczegółów” |
| rodzaj obiektu | nie | obiekt **nie ma kolumny** rodzaju (jest tylko w `orders.object_kind`), więc nie ma skąd go podpowiedzieć |
| usługi aktywne, kamery, kwoty | nie | `object_services`, `camera_count`, `monthly_zdw/ofi` nie są czytane |

Bramka „wizja” (`assertLocationForStage`, `leads.ts:1084-1098`) sprawdza `objectKind` i pinezkę **na samej szansie**. Nawet szansa z ustawionym `object_id` musi mieć je przepisane ręcznie.

### 1.3 Czy szansa może wskazać `object_id` przed wygraną
- **API: tak.** `parseLeadInput` przyjmuje `objectId` (`leads.ts:1037`), a POST zapisuje go (`leads.ts:1190`). **UI: nie** (patrz wyżej).
- **Nowa luka D1-1 (Faza 0, S).** `assertLeadRefs` (`sales-leads.ts:389-417`) sprawdza tylko, czy obiekt istnieje. Nie sprawdza:
  - zasięgu: zwykły handlowiec może wpisać dowolne id,
  - zgodności z kontrahentem szansy: obiekt może należeć do innego klienta.

  `ownObjectIdsSub` (`sales-scope.ts:120-126`) uznaje obiekt podpięty pod moją szansę za „mój”. Jeden `PUT /leads/:id {objectId: X}` daje więc:
  - obiekt X w `/objects/catalog`,
  - wszystkie kontakty z `contacts.object_id = X` (`contactVisibleSql`, `sales-scope.ts:194`),
  - nazwę obiektu na karcie szansy,
  - pinezkę i współrzędne obiektu w `order-prefill` (`leads.ts:1559-1589`).

  ADWERSARZ-1 opisał tę samą klasę błędu dla ofert (`contractorId/objectId` w `POST/PUT /offers`), ale nie dla szans.

### 1.4 Co robi convert / zlecenie, gdy obiekt już jest
- `convert` zawsze robi `INSERT objects` (`leads.ts:1426-1452`) i nadpisuje `leads.object_id`. To L1 z ANALIZY-A i ADWERSARZ-1 #1: dla rozbudowy każda wygrana daje duplikat obiektu.
- `LeadConvertDialog` w trybie „Z kartoteki” ładuje pełną kartotekę w `Select` (`LeadConvertDialog.tsx:96`). Pola obiektu wypełnia z szansy, nie z obiektu.
- `order-prefill` przy `lead.objectId` bierze z obiektu **tylko pinezkę**. Nazwa obiektu to `lead.title`, a adres i miasto pochodzą z szansy (`leads.ts:1608-1611`). Zlecenie na istniejący obiekt dostaje więc nazwę w stylu „Firma — Wspólnota” zamiast nazwy z kartoteki. Poprawka S.
- Kreator zlecenia: `createObject: leadObjectId === null` (`OrderIntakeForm.tsx:471`). Bez `object_id` w szansie zawsze powstaje nowy obiekt (ADWERSARZ-2 K4). Zlecenie na istniejącym obiekcie nie zmienia jego usług (pamięć `object-service-periods`), więc „nowa usługa” wygrana przez zlecenie nie trafia do `object_services`. Szczegóły w D2.

---

## 2. Widoczność „tylko swoje” a istniejący klienci

| Pytanie | Stan (kod) |
|---|---|
| Czy obiekt/kontrahent ma pole handlowca? | **Tak.** `contractors.salesperson_id` („opiekun klienta”, edycja w `ContractorForm.tsx:195`) i `objects.salesperson_id` (efektywny opiekun obiektu = obiekt ?? kontrahent, `objects.ts:64-108`). |
| Kto jest opiekunem klienta z importu? | **Nikt.** Lokalnie 0/624 kontrahentów i 0/382 obiektów ma handlowca, a tabela `salespeople` jest pusta (0 wierszy). Import kartoteki (`baza-obiektowa`) opiekunów nie ustawiał. |
| Czy zwykły handlowiec zobaczy takiego klienta? | **Nie** w słownikach (`/contractors/catalog`, `/objects/catalog` są zawężone do „moich”, `restrictCatalogToOwn`) ani w Kontaktach. Jedyna droga to **znać NIP**: nip-check działa ponad widocznością, a `assertContractorReachable` (`leads.ts:1110-1128`) przepuszcza obcego kontrahenta tylko z `contractorNip` zgodnym z kartoteką. |
| Co odsłania szansa założona na obcego klienta | Kontrahent staje się „mój” (`ownContractorIdsSub`: mam z nim szansę), więc handlowiec widzi go w słowniku, **wszystkie jego kontakty** (`contactVisibleSql` przez `contractor_id`) i jego zlecenia w prefillu. **Obiektów klienta nie widzi.** `ownObjectIdsSub` liczy tylko obiekty, których jestem handlowcem, obiekty niczyje u klienta, którego jestem *opiekunem*, i obiekty podpięte pod moją szansę. Kontakty klienta są więc widoczne, a obiekty nie. Gdyby powstał picker obiektów oparty na `/objects/catalog`, handlowiec nie wybrałby obiektu, na który właśnie zakłada szansę. |
| Ryzyko przejmowania | Znajomość NIP-u wystarcza, żeby podpiąć szansę pod klienta kolegi (albo niczyjego) i zobaczyć jego kontakty. Ostrzeżenie pokazuje tylko **otwarte szanse** z tym NIP-em. Opiekuna klienta nie widać (nip-check zwraca `mine`, bez nazwiska opiekuna). Wygrana na istniejącym kontrahencie opiekuna nie zmienia: `convert` ustawia `salesperson_id` tylko nowemu kontrahentowi i nowemu obiektowi. |

Wniosek: dla klientów z kartoteki obowiązują dziś dwa różne światy. Kierownik/admin widzi wszystko, a zwykły handlowiec nic, dopóki nie wpisze NIP-u. Pipeline dla istniejących wymaga decyzji o opiekunach (pytania 1–3) i spójnej reguły „klient przez szansę → także jego obiekty, w minimalnym zakresie”.

---

## 3. Jakość danych kartoteki pod bramki planu v2 (lokalna baza dev)

Źródło: `data/alfa.db`, odczyt przez `node:sqlite` z `readOnly: true`, bez modyfikacji. **Lokalna kopia nie jest produkcją:**
- ostatni wpis w dzienniku jest z 2026-10-20,
- pola CMA obiektu (`cma_name`, `cma_category`, `cma_postal_code`) są puste mimo migracji 0121,
- 0 szans, 0 kontaktów, 0 handlowców, 0 zleceń, 0 umów, 4 oferty bez obiektu.

Danych deweloperskich (`[dane deweloperskie]`) nie ma. Liczby z produkcji mogą się różnić, szczególnie opiekunowie, kontakty i CMA.

### Kontrahenci (624 wszystkich / 180 aktywnych / 160 z obiektem z aktywną usługą)
| Pole | wszyscy | aktywni | z aktywnym obiektem |
|---|---|---|---|
| NIP (10 cyfr) | 624 (100%) | 180 | 160 |
| adres | 606 | 162 (90%) | 142 |
| miasto + kod | 598 | 159 | 139 |
| telefon | 168 (27%) | 163 (91%) | 155 |
| e-mail | 165 | 128 (71%) | 116 |
| telefon **lub** e-mail (bramka „nowy”) | 214 | 173 (96%) | 157 (98%) |
| `contact_person` + telefon + e-mail (tekst w kartotece) | 118 | 118 (66%) | 114 (71%) |
| kontakt jako encja `contacts` | 0 | 0 | 0 |
| opiekun (`salesperson_id`) | 0 | 0 | 0 |
| sprawdzony w wykazie VAT / REGON | 624 / 595 | 180 / 158 | 160 / 138 |

### Obiekty (382 wszystkich; 361 z aktywnym okresem usługi; 241 `status=active`)
| Pole | wszystkie | z aktywną usługą | status active |
|---|---|---|---|
| adres + miasto | 352 | 334 (93%) | 223 |
| współrzędne (lat/lng) | 336 | 317 (88%) | 207 |
| `maps_url` | 0 | 0 | 0 |
| adres + miasto + pinezka | 322 | **304 (84%)** | 202 |
| rodzaj obiektu | **brak kolumny**; `cma_category` 0, `orders.object_kind` 0 | 0 | 0 |
| kod pocztowy (`cma_postal_code`) | 0 (w `monitored_objects` 314/416) | – | – |
| kontakt z tel. + e-mail (encja, obiekt albo kontrahent) | 0 | 0 | 0 |
| ten sam kontakt z pól tekstowych kontrahenta | 310 | 300 (83%) | 207 |
| handlowiec obiektu | 0 | 0 | 0 |
| spółka (`company_id`) | 257 | 253 | 202 |
| abonament (zdw lub ofi) | 292 | 282 | 206 |
| kamery / z liczbą kamer | 303 / 264 | 303 / 264 | 199 / 184 |
| `expected_end_date` | 0 | 0 | 0 |

- Usługi aktywne: kamery 303, SSWiN 281, OFI 59 obiektów. Ze 643 okresów 147 ma szacowaną datę startu i **żaden nie ma daty końca**.
- Aż 126 ze 141 obiektów `status=inactive` ma otwarte okresy usług. Status obiektu i „aktywne usługi” nie są spójne, więc trigger odnowień z dat końca nie ma dziś na czym stanąć.
- Obiektów bez pinezki jest 44 (wśród aktywnych). 30 z nich ma adres do zgeokodowania jednym kliknięciem, 7 nie ma ani adresu, ani pinezki.
- 45 klientów ma więcej niż jeden aktywny obiekt (picker obiektu jest potrzebny). Rekordziści to GLOK (49 obiektów) i NOW-BUD (33). To agencja i najemca wież jako **płatnik**, więc decydent rozbudowy bywa kimś innym niż kontrahent (pytanie 8).

### Ile istniejących obiektów przejdzie bramkę „wizja” bez dopisywania
| Definicja bramki dla obiektu z kartoteki | Przechodzi (z 361 aktywnych) |
|---|---|
| plan v2 dosłownie: „obiekt wskazany z kartoteki” | 361 (100%) |
| obiekt ma adres + miasto + pinezkę (potrzebne do projektu, dojazdu i zlecenia) | **304 (84%)** |
| j.w. + rodzaj obiektu | **0** (brak źródła) |
| łańcuch nowy + kontakt (bez usługi) + dane obiektu, liczony z pól tekstowych kontrahenta | 257 (71%) |
| j.w., ale wymagając encji `contacts` (jak plan v2) | 0 |

Wnioski:
- Kartoteka niesie prawie komplet „wizji” dla istniejących obiektów, o ile rodzaj obiektu nie jest wymagany.
- Kontakty istnieją tylko jako tekst w kontrahencie, więc bramka „kontakt” wymagająca encji `contacts` zablokuje 100% istniejących klientów. Potrzebny jest automat „zapisz osobę z kartoteki jako kontakt” (1 klik).

---

## 4. Typy szans dla istniejących — propozycja

To, czy klient i obiekt są istniejące, **da się wyliczyć** (`contractor_id` przy zakładaniu, `object_id` przed wygraną), więc nie trzeba tego zapisywać. Zapisać trzeba tylko to, czego wyliczyć się nie da: czy na istniejącym obiekcie chodzi o pracę techniczną, czy o same warunki. Proponuję **`leads.kind`** z 3 wartościami (S: kolumna TEXT + enum TS bez CHECK, migracja z uwagą na `when`):

| `kind` | Kiedy | Obiekt | Wyliczane pod-warianty (raporty) |
|---|---|---|---|
| `nowy_obiekt` (domyślny) | nowy klient albo nowy obiekt u istniejącego | nowy (powstaje przy wygranej) | „nowy klient” = brak `contractor_id` przy założeniu |
| `rozbudowa` | dosprzedaż, więcej kamer, nowa usługa na obiekcie | wskazany z kartoteki (wymagany) | „nowa usługa” = usługi szansy ∖ aktywne usługi obiektu ≠ ∅ |
| `odnowienie` | przedłużenie, zmiana ceny lub warunków, bez prac | wskazany z kartoteki (wymagany) | – |

Wariant 4-wartościowy (osobno `nowa_usluga`) jest możliwy, ale dorzuca handlowcowi wybór, który system wylicza sam.

### Etapy i pola (tabela planu v2), z podziałem na typy
Oznaczenia: **K** = spełnione z kartoteki (szansa startuje z kompletem), **W** = wymagane jak w v2, **—** = odpada.

| Etap / pole v2 | nowy_obiekt u istniejącego klienta | rozbudowa | odnowienie |
|---|---|---|---|
| nowy: NIP | K | K | K |
| nowy: telefon lub e-mail | K (kontrahent 96–98%; brak → W) | K | K |
| kontakt: osoba (imię, tel., e-mail) | K, jeśli jest kontakt kontrahenta; tekst `contact_person` → automat „zapisz jako kontakt” | K (kontakt obiektu > główny kontrahenta) | K |
| kontakt: ≥1 usługa | W | W: chipy z oznaczeniem „już ma” przy aktywnych usługach; wymagana ≥1 nowa albo rozszerzana | K: domyślnie usługi aktywne obiektu |
| wizja: wybór obiektu | „nowy” | K (wskazany) | K (wskazany) |
| wizja: nazwa, adres, pinezka | W (jak v2) | K z obiektu (84%). Brak pinezki → uzupełnić **na obiekcie** (zapis do kartoteki), nie w szansie | — (etap pomijany automatycznie) |
| wizja: rodzaj obiektu | W | — (obiekt nie ma kolumny; albo jednorazowe uzupełnienie obiektu, pytanie 7) | — |
| wizja: typ instalacji nowa/przejęcie | W | — (obiekt już ma `installation_type`) | — |
| projekt (od kompletu wizji) | dostępny | dostępny | **ukryty** |
| oferta: ≥1 oferta | W | W (oferta z prefillem obiektu, D2) | W (oferta z bieżącymi warunkami jako punkt wyjścia, D2) |
| negocjacje | bez zmian | bez zmian | bez zmian |
| wygrany: wybrana oferta / „bez oferty” | W | W | W |
| wygrany: e-mail do faktur | K (kontrahent 71%) | K | K |
| wygrany: kontakt na obiekcie | K (= osoba kontaktowa) | K | K |
| wygrany: termin startu | W | W | W (data nowych warunków) |
| wygrany: liczba kamer | W (gdy kamery) | W: **przyrost czy stan docelowy?** (pytanie 5) | — |
| wygrany: długość umowy | W (gdy abonament) | W (gdy abonament) | W |
| wygrany → co powstaje | zlecenie + nowy obiekt pod istniejącym kontrahentem | zlecenie na **istniejący** obiekt (`createObject=false`) | **brak zlecenia montażowego** (pytanie 4) |

Konsekwencje dla backendu:
- `leadReadiness(lead, target)` z planu v2 musi znać `kind` i czytać dane obiektu oraz kontrahenta *zamiast* pól szansy, bez kopiowania do `leads`.
- `assertLocationForStage` dla `object_id ≠ NULL` liczy pinezkę z obiektu, a rodzaj pomija.
- Szansa założona na istniejącym obiekcie może od razu stanąć na najwyższym kompletnym etapie (rozbudowa: zwykle „wizja”). Dialog podpowiada etap, handlowiec może go obniżyć. Bramka i tak przepuści, bo komplet jest.

---

## 5. UX — najkrótsza ścieżka i duplikaty

### „Jestem na karcie obiektu → szansa → oferta”
**Dziś** (konto z kluczami `objects` + `handlowy/*`), około 18–22 akcji:
1. Na karcie obiektu nie ma przycisku, więc trzeba przejść do sidebara: Handlowy → Leady (2).
2. „Nowa szansa” (1).
3. Skopiować NIP kontrahenta. Karta obiektu go nie pokazuje, więc trzeba wejść w kontrahenta (3–4).
4. Wkleić NIP i czekać na lookup (1).
5. Wybrać etap i usługi (2).
6. Rodzaj obiektu (2) i pinezka: rozwinąć, wyszukać, kliknąć na mapie (3–5).
7. Rozwinąć „Więcej szczegółów” i wpisać adres i miasto (3).
8. Zapisz (1), potem „Nowa oferta” (1). Oferta w `/technical/oferty` powstaje **bez obiektu**, bo `lead.objectId` jest NULL, więc obiekt trzeba wskazać w ofercie (D2).

Efekt końcowy: szansa nigdy nie jest powiązana z obiektem, a wygrana robi duplikat. Zwykły handlowiec tej ścieżki w ogóle nie zacznie, bo nie widzi karty obiektu.

**Propozycja:** 4–5 akcji.
1. „Nowa szansa” w sekcji „Szanse sprzedaży” na karcie obiektu (1). Dialog startuje z `preset {contractorId, objectId}`: klient i obiekt jako zielone karty „z kartoteki”, adres i pinezka tylko do odczytu, chipy usług z oznaczeniem „już ma”.
2. Wybór „Rozbudowa / Odnowienie” (1; domyślnie rozbudowa) i usługi (1).
3. Zapisz (1). Etap podpowiedziany jako „wizja”, bo komplet jest.
4. „Zrób ofertę” na karcie szansy (1). Oferta z prefillem klienta, obiektu i usług (D2).

**Dla zwykłego handlowca** wejście idzie przez dialog: NIP istniejącego klienta → nowa sekcja „Obiekt: nowy / z kartoteki klienta” z listą jego obiektów (nazwa, miasto, aktywne usługi). Lista jest dostępna ponad widocznością, bo NIP służy za dowód, ta sama zasada co `assertContractorReachable`, i zwraca minimum danych jak nip-check. To +1–2 akcje względem nowego klienta, a za to rodzaj, pinezka i adres odpadają.

### Karta obiektu i kontrahenta
- Przycisk „Nowa szansa” w `LeadsSection` (`SalesEntitySections.tsx:66-80`) i w dialogu „Sprzedaż — X” (`Contractors.tsx:986`). Widoczny tylko z `canEdit("handlowy/leady")`.
- Historia sprzedaży obiektu: szanse (już są, także zamknięte) **plus oferty** (`offers.object_id`) i zlecenia obiektu. Dziś na karcie obiektu ofert nie widać. Na kontrahencie dodatkowo szanse „u klienta, bez obiektu”.
- Karta szansy, sekcja „Obiekt” (`HandlowyLeadDetails.tsx:774-790`): dla handlowca bez `objects` pokazać podsumowanie obiektu (adres, usługi, kamery) zamiast martwego linku.

### Wykrywanie duplikatów
- Dziś działa tylko po NIP-ie, na poziomie klienta (`leads.ts:779-802`). Przy dosprzedaży to szum: klient z 9 obiektami i jedną otwartą szansą dostaje ostrzeżenie przy każdej nowej.
- Propozycja:
  - **po obiekcie**: otwarta szansa na ten sam `object_id`, dowolny handlowiec, minimum danych (etap, handlowiec) → wyraźne ostrzeżenie z „Przejdź do szansy”, gdy widoczna;
  - **po kliencie**: łagodna informacja „klient ma N otwartych szans na innych obiektach”;
  - **dla `nowy_obiekt` u istniejącego klienta**: ostrzeżenie, gdy pinezka wypada w promieniu około 150 m od istniejącego obiektu klienta („czy to nie rozbudowa obiektu X?”), bo to najczęstszy sposób na duplikat obiektu.
- Blokada czy ostrzeżenie: zgodnie z dotychczasową decyzją przy NIP-ie proponuję ostrzeżenie. Wyjątek: ten sam obiekt i ten sam `kind` u tego samego handlowca. Wtedy zamiast zapisu proponujemy istniejącą szansę.

---

## 6. Propozycja zmian do planu v2 (S/M/L)

**Faza 0 (błędy):**
- **D1-1 (S)** `POST/PUT /leads` z `objectId`: obiekt musi należeć do kontrahenta szansy (`objects.contractor_id = lead.contractor_id`). Dla konta zawężonego obiekt musi być „mój” albo osiągalny przez kontrahenta wskazanego NIP-em. Inaczej 400. Test w `test-leads.ts` (oba kierunki A↔B). Bez tego przyszły picker obiektów będzie furtką do cudzych kontaktów i pinezek.
- **(S)** `order-prefill` przy `lead.objectId`: `objectName`, `objectAddress`, `objectCity` z obiektu (tytuł i adres szansy jako zapas).

**Faza 1 (praca z karty szansy):**
- **(S)** `leads.kind` (`nowy_obiekt | rozbudowa | odnowienie`), migracja (`when`!), lustro w `sales-labels.ts`, filtr i kolumna na liście.
- **(M)** Kontekst klienta i obiektu dla szansy:
  - rozszerzyć `nip-check` o `objects[]: {id, name, city, activeServices, hasPin}` (minimum danych),
  - `GET /leads/object-context/:objectId`: adres, miasto, lat/lng, usługi aktywne, kamery, kontakty minimalnie; tylko dla obiektu osiągalnego (patrz D1-1),
  - spójnie w `sales-scope`: obiekty klienta, z którym mam szansę, widoczne w minimalnym słowniku (dziś kontakty tak, obiekty nie).
- **(M)** `LeadDialog`:
  - prop `preset {contractorId, objectId}`,
  - przełącznik „Czego dotyczy?” (Nowy obiekt / Rozbudowa / Odnowienie) widoczny tylko przy kliencie z kartoteki,
  - picker obiektu klienta,
  - przy obiekcie z kartoteki: rodzaj, pinezka i adres jako podsumowanie tylko do odczytu,
  - telefon i e-mail z kartoteki pokazane, a nie wyzerowane.
- **(S)** Przycisk „Nowa szansa” na karcie obiektu i w „Sprzedaż — X”.
- **(M, wspólne z „Jednymi drzwiami”)** Wygrana z `lead.object_id`: bez `INSERT objects`, zlecenie z `objectId` i `createObject=false`. Dla `odnowienie` wygrana bez zlecenia, wariant zależny od pytania 4.

**Faza 2 (bramki):**
- **(M)** `leadReadiness` zależne od `kind` i czytające kartotekę (tabela w §4). Etap „wizja” dla `odnowienie` przechodzi automatycznie. Podpowiedź etapu startowego = najwyższy kompletny.
- **(S)** Automat „zapisz osobę z kartoteki jako kontakt”: `contractors.contact_person/phone/email` → `contacts` (1 klik w panelu „Co dalej”). Bez tego bramka „kontakt” zatrzyma wszystkich istniejących klientów (0 encji `contacts` lokalnie).
- **(S/M)** Brak pinezki na istniejącym obiekcie: wąska trasa pod `handlowy/leady` (np. `PATCH /leads/:id/object-location`) zapisująca pinezkę **do obiektu** z kontrolą wierszową, bo handlowiec nie ma klucza `objects`. Geokod adresu załatwia 30 z 44 przypadków.

**Faza 3 (powiązania, karta):**
- **(M)** Sekcja „Sprzedaż” na karcie obiektu: szanse, oferty i zlecenia obiektu. Na kontrahencie szanse bez obiektu.
- **(S)** Duplikaty po `object_id`. **(M)** Ostrzeżenie o bliskiej pinezce dla `nowy_obiekt` u istniejącego klienta.

**Później (L, zależne od danych):**
- Pulpit „Do odnowienia / dosprzedaży” z końców okresów usług i `expected_end_date`. Dziś 0 dat końca i 0 `expected_end_date`, więc widżet byłby pusty.
- Masowe przypisanie opiekunów kartoteki.

---

## 7. Pytania do właściciela
1. **Opiekunowie istniejących klientów.** Lokalnie wszyscy (624/382) są bez handlowca. Jak jest na produkcji? Przypisać opiekunów hurtowo przed startem pipeline'u, czy „niczyj” klient jest wolny dla każdego, kto zna NIP?
2. **Szansa na klienta z innym opiekunem.** Wystarczy ostrzeżenie (z nazwiskiem opiekuna)? Powiadomienie opiekuna? Zgoda kierownika?
3. Czy wygrana na „niczyim” kliencie robi z handlowca jego opiekuna (`contractors.salesperson_id`)?
4. **Odnowienie / zmiana warunków.** Czym kończy się wygrana? Zlecenie (jakie?), zmiana kwot i okresów w obiekcie przez biuro, czy tylko oferta „zaakceptowana” do czasu, aż umowy wejdą w łańcuch?
5. **Rozbudowa.** Liczba kamer i abonament w szansie, ofercie i zleceniu to **przyrost** czy **stan docelowy** obiektu? Od tego zależy lejek MRR, bo przy odnowieniu `estimated_monthly` to nie jest nowy przychód.
6. Czy handlowcy mają dostać kartę obiektu (klucz `objects`), czy wystarczy kontekst obiektu w module Handlowy (rekomendacja: kontekst, bez kwot i kosztów kartoteki)?
7. **Rodzaj obiektu** dla obiektów z kartoteki: dodać kolumnę do `objects` (jednorazowo uzupełnianą przy pierwszej szansie), czy nie wymagać go dla istniejących?
8. **Obiekty agencji i najemców** (GLOK 49, NOW-BUD 33 obiekty): przy rozbudowie klientem szansy jest płatnik z kartoteki, czy końcowy klient (wtedy nowy kontrahent i zmiana płatnika)?
9. Czy podział `kind` na 3 wartości (nowa usługa wyliczana) wystarczy, czy „nowa usługa” ma być osobnym, ręcznie wybieranym typem?
10. Czy analityka lejka ma rozdzielać nowych i istniejących klientów (osobne kafelki lub filtr po `kind`)?
