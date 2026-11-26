# Pipeline leadów — plan v2 (po adwersarzach, 2026-11-26)

Stan: PROPOZYCJA, nic nie wdrożone. Decyzje właściciela (wiążące): `docs/PIPELINE-LEADOW-DECYZJE.md`.
Źródła: `PIPELINE-LEADOW-ANALIZA-A/B/C.md`, `PIPELINE-LEADOW-ADWERSARZ-1.md` (błędy odtworzone na kopii bazy), `-ADWERSARZ-2.md` (krytyka planu: 5 krytycznych, 11 ważnych, 9 drobnych, 12 pytań), `-ADWERSARZ-3-UX.md` (liczby kliknięć, makiety karty, lista automatów pól).
v1 planu obalona w punktach: kolejność faz, pokrycie pól zlecenia, osoba prywatna, duplikaty obiektów, niezdefiniowane przejścia, bramka przy każdym zapisie.

## Zasady
1. **Karta szansy jest jedynym miejscem pracy handlowca.** Ofertę, projekt i zlecenie uruchamia się z niej; żadnego wyrzucania do modułu technicznego.
2. **Bramka działa TYLKO przy zmianie etapu** (i przy tworzeniu szansy od razu na dalszym etapie) — nigdy przy zwykłym zapisie notatki/telefonu. Liczona dla etapu docelowego, kumulatywnie.
3. **Wymagania zależą od usług** (kamery → liczba kamer; abonament → długość umowy; sam montaż/SSWiN/OFI ich nie wymaga).
4. **Najpierw automat, potem pole.** Wymagane jest tylko to, czego nie da się pobrać (wykaz VAT, pinezka, kartoteka, oferta) ani ustawić domyślnie.
5. **Jedne drzwi do wygranej:** akcja „Wygrana — utwórz zlecenie” na karcie. „Akceptuj” w ofercie i osobna konwersja przestają po cichu zakładać zlecenie/obiekt.
6. Braki pokazuje panel **„Co dalej”** na karcie: lista brakujących pól na czerwono z edycją w miejscu, pasek kompletności, jedna główna akcja na etap. Na telefonie: arkusz z samymi brakami + dolny pasek akcji.
7. Klient tylko po NIP-ie. 1 szansa = 1 obiekt (nowy albo wskazany z kartoteki), kilka ofert. Projekt i protokół z wizji nigdy nie są bramką. Umowa poza zakresem.

## Etapy i pola obowiązkowe

| Etap | Wymagane (nowe na tym etapie) | Automat / domyślnie | Główna akcja |
|---|---|---|---|
| nowy | NIP, telefon lub e-mail | nazwa i adres firmy z wykazu VAT / kartoteki | „Zapisz kontakt” |
| kontakt | osoba kontaktowa: imię, telefon i e-mail (zlecenie wymaga obu); ≥1 usługa | telefon/e-mail z szansy | „Umów wizję” |
| wizja | obiekt: wskazany z kartoteki ALBO nowy (nazwa, rodzaj, pinezka, adres, typ instalacji: nowa/przejęcie) | adres z pinezki; nazwa domyślnie „klient — miasto” | „Zrób ofertę” / „Projekt” / „Poproś technika o projekt” |
| oferta | ≥1 oferta przy szansie (utworzenie oferty samo przesuwa etap) | oferta z prefillem z szansy | „Wyślij ofertę” |
| negocjacje | nic nowego | przewidywane zamknięcie domyślnie +30 dni | „Wygrana — utwórz zlecenie” |
| wygrany | wybrana oferta albo jawne „bez oferty”; e-mail do faktur; kontakt na obiekcie; termin startu; wg usług: liczba kamer, długość umowy | kwoty/kamery/długość z wybranej oferty; kontakt na obiekcie = osoba kontaktowa; e-mail do faktur = e-mail kontaktu | (zlecenie powstaje w tym kroku) |
| przegrany | powód | — | — |

Projekt dostępny od kompletu „wizji” (firma + obiekt z adresem). Kod pocztowy obiektu NIE jest wymagany (brak kolumny w obiekcie/zleceniu, geokoder go nie zwraca).

## Przejścia (do zdefiniowania w kodzie)
- Naprzód: tylko przy komplecie etapu docelowego; skok o kilka etapów dozwolony, jeśli komplet jest. Kanban: kłódki na kolumnach niedostępnych, upuszczenie na zablokowaną otwiera arkusz braków.
- „Wygrany” wyłącznie przez akcję „Wygrana — utwórz zlecenie”; „przegrany” wyłącznie z powodem. Zwykły `PUT /leads` nie może ustawić żadnego z nich (dziś może — luka).
- Cofanie: swobodne między etapami otwartymi, bez bramek; z „wygrany” zablokowane, gdy istnieje zlecenie.
- Usunięcie jedynej oferty: etap zostaje, panel „Co dalej” pokazuje brak (bez automatycznego cofania).
- Źródło prawdy kwot: wybrana oferta > szansa; po utworzeniu zlecenia — zlecenie.

## Kolejność prac

### Faza 0 — błędy i wycieki (S; wszystkie odtworzone, ADWERSARZ-1)
- `convert`: drugi obiekt po zleceniu; wielokrotne wywołanie = kolejne obiekty; dowolny `contractorId` bez `assertContractorReachable` (przejęcie widoczności cudzego klienta).
- Akceptacja oferty: kwoty sprzed rabatu; długość umowy z dzierżawy/NULL; duplikat zlecenia bez `leadId`; prospekt — 400 z UI, a przez API zlecenie bez kontrahenta/obiektu i trwałe zablokowanie szansy; obiekt z migawki sprzed konwersji.
- `GET /offers/number/:slug` omija „tylko swoje”; `POST /orders {leadId}` bez `canSeeLead` (cudza szansa dostaje obiekt innego kontrahenta); `POST`/`PUT /offers` z cudzym kontrahentem/obiektem.
- `convert` bez okresów w `object_services` → edycja obiektu zeruje usługi i kamery; `start_estimated` gubione; `from-monitoring` gubi `objectId`.
- `PUT /leads` ustawia wygrany/przegrany z pominięciem konwersji i powodu.

### Faza 1 — handlowiec pracuje z karty szansy (M–L) — PRZED bramkami
- Trasy po szansie pod `handlowy/leady` z kontrolą wierszową: oferta (utwórz/edytuj swoje), zlecenie. Handlowcom NIE nadawać `orders` ani `technical/projekty`.
- Jedne drzwi do wygranej (arkusz „Wygrana — utwórz zlecenie”: wybór oferty lub „bez oferty”, obiekt powstaje raz albo używany jest wskazany).
- Wybór istniejącego obiektu z kartoteki w szansie.
- Usunięcie „Osoby prywatnej” (dialog + API).
- Telefon: zmiana etapu działająca na dotyku (menu „Przenieś do…”, dolny pasek akcji).

### Faza 2 — dane i bramki (M)
- Nowe kolumny `leads`: nazwa obiektu, typ instalacji, e-mail do faktur, kontakt na obiekcie, termin startu, długość umowy, liczba kamer (migracja: uwaga na `when`).
- NIP → zapis adresu z wykazu VAT; geokoder: czysty adres (ulica, miasto) zamiast „ulica, miasto, województwo”.
- `leadReadiness(lead, targetStage)` na backendzie (zależne od usług) + lustro na froncie; panel „Co dalej”, arkusz braków, kłódki na kanbanie; komunikaty błędów wskazujące pola.

### Faza 3 — powiązania i prefill (M)
- FK: `monitoring_projects.lead_id`, `offers.monitoring_project_id`, `orders.offer_id`.
- Projekt z karty szansy (designer przepuszczany po szansie; trasy designera dziś bez identyfikatora projektu — niedoszacowane w v1) i „Poproś technika o projekt” (osobna trasa — handlowiec nie pisze do kalendarza technicznego).
- Prefill zlecenia: oferta > projekt > szansa; konwersja dopina kontrahenta i obiekt do ofert szansy.

### Faza 4 — oferta z projektu (M/L, zależne od danych)
- Szablony kamer ↔ towary magazynu; bogatsze parametry pakietów; słupy w designerze.
- Blokuje brak danych w katalogach (lokalnie: 0 pakietów, towary bez cen sprzedaży, 1 usługa).

### Przekrojowo w każdej fazie
Testy na kopii bazy (`test-leads`, `test-lead-order`, `test-offers`, `test-sales-calendar-perms`), analityka lejka (wagi etapów, zawężenie „tylko swoje”), publiczny formularz zlecenia bez regresji, wpis w changelogu przez `/commit`.

- **OFI i grupa interwencyjna to dwie RÓŻNE usługi** — w szansie osobne chipy; mapowanie „ochrona → ofi” (obiekt) i „ochrona → interventionGroup” (zlecenie) do rozdzielenia.
- **Kontrola dostępu (`kd`) i wideoweryfikacja** — dodać jako nowe usługi obiektu (i szansy/zlecenia), jeden wspólny słownik usług.
- Pipeline ma obsługiwać także szanse i oferty dla ISTNIEJĄCYCH klientów i obiektów (analiza: `docs/PIPELINE-LEADOW-ANALIZA-D1.md`, `-D2.md`).

## Istniejący klienci i obiekty (dopisane po analizach D1/D2, 2026-11-26)

Źródła: `PIPELINE-LEADOW-ANALIZA-D1.md` (szansa, widoczność, jakość kartoteki), `-D2.md` (oferta, zlecenie, usługi obiektu, słowniki). Propozycja — czeka na decyzje właściciela niżej.

### Stan dziś
- Szansy nie da się założyć z karty obiektu/kontrahenta; dialog nie ma wyboru obiektu; rodzaj, pinezkę i adres trzeba przepisać (obiekt nie ma kolumny rodzaju). Ścieżka „karta obiektu → szansa → oferta”: ~18–22 akcji, cel 4–5.
- Zlecenie podpięte do istniejącego obiektu NIE zmienia w nim nic (usługi, kamery, abonament zostają na zleceniu) → po rozbudowie kartoteka, analityka, koszt CMA i draft umowy pokazują stary stan.
- Oferta i zlecenie biorą nazwę/adres z szansy, nie z obiektu; nie widać obecnego abonamentu ani kamer; `offers.kind` (rozbudowa/montaż/serwis) jest martwe; karta obiektu nie pokazuje ofert ani zleceń.
- Nikt nie jest opiekunem istniejących klientów (lokalnie 0/624 kontrahentów, 0/382 obiektów) — handlowiec widzi klienta tylko znając NIP.
- Kartoteka pod bramki (lokalna kopia, październik): NIP 100% aktywnych kontrahentów; adres+pinezka 304/361 obiektów z usługą; rodzaj obiektu 0; osoby kontaktowe jako rekordy 0 (kontakt to tekst przy kontrahencie).
- Słowników usług jest 7 (szansa, obiekt, zlecenie, oferta, robocizna, analityka, mail).

### Zasady dla istniejących
1. **Wejście z karty obiektu i kontrahenta:** przycisk „Nowa szansa” z wypełnionym klientem i obiektem; na karcie obiektu historia szans, ofert i zleceń. Ostrzeżenie o otwartej szansie na ten sam obiekt.
2. **Kartoteka spełnia bramki:** gdy szansa wskazuje obiekt, pola „wizji” (adres, pinezka, nazwa) czytane są z obiektu, nie przepisywane; brakujące (np. rodzaj obiektu) uzupełnia się raz i zapisuje W OBIEKCIE (nowa kolumna rodzaju). Bramka „kontakt”: automat „zapisz osobę z kartoteki jako kontakt” jednym kliknięciem.
3. **Rodzaj szansy** (`leads.kind`): nowy obiekt / rozbudowa / odnowienie. Rozbudowa startuje z kompletem do „wizji”; odnowienie pomija wizję i projekt. „Nowa usługa” wynika z różnicy usług — handlowiec jej nie wybiera.
4. **Wygrana = te same drzwi** („Wygrana — utwórz zlecenie”), które rozpoznają istniejący obiekt: pola znane z kartoteki tylko do odczytu, sercem arkusza jest tabelka **„było → będzie”** (usługi, kamery, abonament) z kartoteki i wybranej oferty.
5. **Zlecenie zapisuje różnicę „było → będzie”**, a do kartoteki (object_services) zmiany trafiają jawnym „Wprowadź do kartoteki” na zleceniu, z wpisem w historii obiektu. Rozbudowa = OSOBNY okres usługi („+4 kamery od …”), nie zamknięcie starego i otwarcie nowego (inaczej kamery się podwajają do dnia przełączenia).
6. **Jeden rejestr usług** (zamiast 7 słowników): + kontrola dostępu, wideoweryfikacja, grupa interwencyjna (osobno od OFI) — trzy nowe flagi obiektu.

### Zmiany w fazach
- Faza 0: + `POST/PUT /leads` przyjmuje dowolne `objectId` (bez zasięgu i bez sprawdzenia, czy obiekt należy do klienta szansy); + `order-prefill` przy podpiętym obiekcie bierze nazwę/adres z szansy zamiast z obiektu.
- Faza 1: + „Nowa szansa” z karty obiektu/kontrahenta, wybór obiektu klienta w dialogu (tylko obiekty klienta szansy), historia szans/ofert/zleceń na karcie obiektu.
- Faza 2: + jeden rejestr usług (M, PRZED bramkami); + kolumna rodzaju w obiekcie; + `leads.kind`; `leadReadiness` czyta z obiektu, gdy jest wskazany; automat kontaktu z kartoteki.
- Faza 3: + zlecenie z różnicą „było → będzie” i „Wprowadź do kartoteki” (osobne okresy usług); oferta z wyborem obiektu i widocznym obecnym abonamentem/kamerami; ożywienie `offers.kind`.
- Umowa (poza zakresem): draft ZDW bierze abonament z kartoteki — różnica zapisana na zleceniu wystarczy pod przyszły aneks.

## Decyzje dla istniejących klientów (2026-11-26)
- **Opiekun istniejącego klienta = handlowiec oryginalny** (ten, który klienta pozyskał/prowadził); na klienta „niczyjego” szansę może założyć **każdy** handlowiec.
- **Odnowienie / zmiana warunków NIE tworzy zlecenia** — wygrana kończy się zmianą warunków na obiekcie (wyjątek od „po wygranej tworzymy zlecenie”, które dotyczy nowego obiektu i rozbudowy).
- **Rozbudowa: w szansie/ofercie podaje się stan docelowy** — nowa łączna kwota abonamentu i łączna liczba kamer; przyrost („+4”) system wylicza sam i zapisuje jako osobny okres usługi.
- **Zmiany trafiają do kartoteki obiektu jawnym kliknięciem** „Wprowadź do kartoteki” na zleceniu (nie automatycznie przy zapisie).
- **Kontrolę dostępu i wideoweryfikację obsługuje CMA.** **Grupa interwencyjna liczona niezależnie** — osobna linia abonamentu, nie wliczana w inne usługi.
Skutki dla planu: (a) odnowienie ma własne zakończenie — arkusz „Wygrana — zmień warunki” z tabelką „było → będzie”, zapis nowego okresu usług na obiekcie z wpisem w historii, bez zlecenia; (b) `contractors/objects.salesperson_id` trzeba wypełnić „handlowcem oryginalnym” (źródło danych do ustalenia — lokalnie puste) i pokazywać opiekuna w ostrzeżeniu przy NIP-ie; (c) grupa interwencyjna = osobna usługa z własną kwotą w rejestrze usług.
- **Opiekunów istniejących klientów na razie brak — będą przypisani RĘCZNIE** (admin/kierownik w kartotece); do tego czasu klient jest „niczyj” i szansę może założyć każdy handlowiec. Bez importu i automatycznego wypełniania.

## Otwarte decyzje właściciela
1. Agencje (GLOK, NOW-BUD): kto jest klientem szansy przy ich obiektach? Do czasu decyzji: kontrahent-płatnik obiektu z kartoteki.
Pytania szczegółowe: `ADWERSARZ-2` (12), `ANALIZA-D1` §7, `ANALIZA-D2`.
