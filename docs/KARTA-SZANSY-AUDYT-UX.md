# Karta szansy — audyt UX i projekt nowego układu (2026-11-28)

Tryb: tylko odczyt i projekt. Kod aplikacji niezmieniony. Stan: `master` @ 8c03c5f (v1.26.0).
Oceniane: `frontend/src/pages/HandlowyLeadDetails.tsx` + `components/sales/{LeadNextPanel,ReadinessField,LeadProjectSection,ActivityList,LeadGateSheet,LeadWinSheet,LeadDialog}.tsx`; dla porównania `pages/ObjectDetails.tsx`.
Punkt wyjścia: właściciel mówi „mało czytelnie i kiepski układ”. Odbiorca: handlowiec w biurze (PC, czasem telefon), kilkanaście wejść dziennie — „co dalej”, dopisać aktywność, przesunąć etap, przejść do projektu/oferty/zlecenia.

## 0. Jak powstały zrzuty

Wszystkie 6 szans w `data/alfa.db` jest w koszu (`deleted_at` po bughuncie 26.11), więc karta zwraca 404. Bazy dev nie ruszałem. Zrobiłem kopię (`scratchpad/lead-ux/db/alfa.db`), w niej przywróciłem szanse, nadałem im realistyczne nazwy, etapy, kontakty i aktywności, wyłączyłem pocztę i push, a na kopii postawiłem drugi backend (port 4011). Front dev (4000) oglądałem przez Playwright z przekierowaniem `/api` na 4011. Wpisy osi czasu typu „BH-K Handlowiec — …” to historia z bughuntu, nie z mojego seeda.

Zrzuty (katalog `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/lead-ux/`):

| Plik | Szansa / stan |
|---|---|
| `lead-43-nowy-1440.png`, `-1920`, `-390`, `lead-43-nowy-1440-fold.png` | #43 Nowy, najbardziej pusta (bez opiekuna, kontaktów, aktywności) |
| `lead-44-kontakt-1440.png` | #44 Kontakt, projekt przygotowany przez technika |
| `lead-46-oferta-1440.png`, `-1920`, `-390`, `*-fold.png` | #46 Oferta, najpełniejsza: 2 kontakty, wysłana oferta, 1 zaległa + 2 nadchodzące + 3 wykonane aktywności, notatka |
| `lead-47-negocjacje-odnowienie-1440.png` | #47 Negocjacje, odnowienie, 4 braki do wygranej |
| `lead-48-wygrany-1440.png`, `-1920`, `-390` | #48 Wygrany bez zlecenia („Dokończ zlecenie”) |
| `lead-45-przegrany-1440.png` | #45 Przegrany (cena) |
| `dlg-46-wygrana-arkusz-1440.png` | arkusz „Wygrana — utwórz zlecenie” |
| `dlg-46-bramka-negocjacje-1440.png` | bramka po kliknięciu zablokowanego etapu |
| `dlg-46-edycja-1440.png` | dialog „Edycja szansy” |
| `dlg-46-menu-wiecej-1440.png`, `dlg-46-menu-wiecej-390.png` | menu „⋯” |
| `ref-obiekt-1213-1440.png` | kartoteka obiektu, punkt odniesienia dla stylu |

Wysokość strony: 1440 → 1310–1972 px (1,5–2,2 ekranu), 390 → 3048–3943 px (3,6–4,7 ekranu).

## 1. Problemy

Waga: **W** wysoka · **Ś** średnia · **N** niska.

**U1 (W). Najważniejszych liczb nie ma na pierwszym ekranie.** Abonament, wdrożenie i przewidywane zamknięcie stoją w sekcji „Wartość”, szóstej w prawej kolumnie, na y≈1400–1600 przy 1440 (`lead-46-oferta-1440.png`, `lead-43-nowy-1440.png`). Nad zgięciem jest tylko nazwa klienta w szarym podtytule. Tymczasem kartoteka obiektu (`ref-obiekt-1213-1440.png`) zaczyna od rzędu kafli z kwotami. Handlowiec, który chce sprawdzić „ile i na kiedy”, musi przewijać na każdej karcie.

**U2 (W). „Co dalej” zabiera najlepsze miejsce na formularz braków.** Panel ma pełną szerokość i zajmuje 28% wysokości pierwszego ekranu (#46, 1 brak), 41% (#43, 3 braki) i 45% (#47, 4 braki): `lead-43-nowy-1440-fold.png`, `lead-47-…-1440.png`. W środku są edytowalne pola (NIP, telefon, osoba z trzema inputami, data), czyli praca, która zdarza się raz na etap, a widać ją przy każdym wejściu. Przy 1920 dwa przyciski wyboru „Nowa instalacja / Przejęcie” mają po ok. 680 px szerokości (`lead-46-oferta-1920.png`). Braki są na czerwono (czerwony = błąd), co wcześniejszy audyt już krytykował (ADWERSARZ-3 W2). To nadal aktualne.

**U3 (W). Dwie główne akcje się kłócą.** W #46 (Oferta, oferta wysłana) w nagłówku jest czarny przycisk „Wygrana — utwórz zlecenie”, a w panelu „Co dalej” duży szary, wyłączony „Przejdź do „Negocjacje” →” (`lead-46-oferta-1440.png`). Karta mówi jednocześnie „wygraj” i „najpierw negocjacje, ale nie możesz”. W #43 jest tak samo: „Zaplanuj kontakt” w nagłówku i wyłączone „Przejdź do „Kontakt”” w panelu. Nagłówek ma do tego 4 obrysowane przyciski i „⋯” obok głównego (5–6 akcji w jednym rzędzie). Pasek akcji stoi nad tytułem, oddzielnie od niego, a nie w jednym lepkim pasku jak w obiekcie.

**U4 (W). „Następny krok” ignoruje zaległe i dubluje listę.** `nextEvent = buckets.today[0] ?? buckets.upcoming[0]` (`HandlowyLeadDetails.tsx:351`). W #46 „Następny krok” pokazuje spotkanie 02.12, a zaległy telefon z 26.11 („2 dni temu”) jest dopiero niżej w „Aktywnościach”. To samo spotkanie 02.12 widać dwa razy: w „Następnym kroku” i w „Nadchodzących”. Pigułka „Wymaga uwagi” przy tytule nie mówi dlaczego (powód jest tylko w tooltipie).

**U5 (Ś). Prawa kolumna to 8 sekcji w jednej karcie, ok. 1500 px wysokości.** Klient, Kontakty, Oferty, Projekt CCTV, Obiekt, Wartość, Zlecenie, Notatka. Kolejność nie wynika z etapu: „Zlecenie” i „Projekt” są zawsze w środku. Lewa kolumna kończy się wcześniej, więc pod nią zostaje 400–740 px pustki (`lead-47-…-1440.png`: lewa do y≈1175, prawa do y≈1910; `lead-45-przegrany-1440.png`). Na 1920 prawa kolumna ma 1/3 szerokości, a lewa rozciąga wiersze aktywności i osi czasu do 1050 px przy krótkich tytułach.

**U6 (Ś). Te same informacje pokazane 2–4 razy.**
- Braki: lista „Co dalej”, kłódka z liczbą w stepperze, ramka „Projekt będzie dostępny przy komplecie… brakuje 1: Typ instalacji [Uzupełnij (1)]” w sekcji Projekt i jeszcze arkusz bramki (`lead-46`, `lead-44`, `lead-47`).
- Telefon klienta: w „Kliencie” (prospekt 600300400) i w „Kontaktach” (Anna Nowak 600300400).
- „Dokończ zlecenie”: przycisk w nagłówku i bursztynowy baner z identycznym przyciskiem (`lead-48-wygrany-1440.png`).
- Kolumna obiektu w każdym wierszu aktywności („Hala magazynowa Słon…”). Na karcie tej szansy to ciągle ta sama szansa.

**U7 (Ś). Dużo tekstu instruktażowego zamiast danych.** Przykłady: „Klient trafi do kartoteki przy wygranej („Wygrana — utwórz zlecenie”).”, „Zlecenie powstaje razem z wygraną — „Wygrana — utwórz zlecenie” wypełni je z oferty i szansy.”, „Odnowienie nie tworzy zlecenia — wygrana zapisze nowe warunki…”, „Brak osób kontaktowych — bez nazwiska i telefonu szansa wisi w próżni.”, „Brak zaplanowanej następnej aktywności — szansa bez następnego kroku umiera po cichu.”, „Nowy obiekt — powstanie przy wygranej.”. Przy kilkunastu wejściach dziennie to szum, który handlowiec zna na pamięć. Na karcie przegranej (`lead-45`) nadal widać „Klient trafi do kartoteki przy wygranej” i „powstanie przy wygranej”.

**U8 (Ś). Oś czasu nie jest zwinięta i jest pełna technicznych wpisów.** Do 100 pozycji, każda ok. 36 px. W #48 to największy blok lewej kolumny (15 wpisów, z czego 6 to „Z oferty OF/…: wdrożenie 58,56 zł → 175,68 zł”) (`lead-48-wygrany-1440.png`). Wykonane aktywności i oś czasu to dwie osobne karty o podobnej treści („Wizja lokalna hali” wykonana / „Etap: Wizja → Oferta”).

**U9 (Ś). Telefon: lista aktywności na dole 4-ekranowej strony.** Na 390 kolejność to: Co dalej → Następny krok → cała prawa kolumna (klient … notatka) → Aktywności (y≈2500 z 3943) → oś czasu (`lead-46-oferta-390.png`). Przyklejony dolny pasek zasłania „Następny krok” na pierwszym ekranie (`lead-46-oferta-390-fold.png`). Tytuł zajmuje 3 linie, stepper przewija się w bok i ucina „Nowy”. Wiersze aktywności są ścięte do „Telefon — …” z ikonami bez podpisów. Dobre: dolny pasek z jedną główną akcją, zwarty „Co dalej” z „Uzupełnij (1)”, menu „⋯” z wierszami 48 px (`dlg-46-menu-wiecej-390.png`).

**U10 (Ś). Stany zamknięte są niedopracowane.**
- Przegrana (`lead-45`): w stepperze kłódki z licznikami na wszystkich etapach (Nowy 🔒2, Kontakt 🔒3…). Nadal są „Nowa oferta” i „Zrób ofertę”. Nie widać notatki do przegranej (`lost_note` „Wybrali tańszą ofertę…” nie pojawia się nigdzie). Nie ma akcji „Wznów”, tylko schowane „Przenieś do…”. „Ważony abonament (etap 0%)” = 0,00 zł.
- Wygrana (`lead-48`): sekcja Projekt nadal każe „Uzupełnij (1)”, żeby odblokować projekt. „Nowa oferta” jest w nagłówku. „Następny krok” to pusta karta z jednym zdaniem.

**U11 (N). Stepper słabo pokazuje postęp.** Etapy przebyte różnią się od przyszłych tylko odcieniem tła (brak ✓). Wygrana i przegrana nie leżą na ścieżce, tylko obok jako pigułka. Licznik kłódki ma 10 px. Pasek „9/10” w „Co dalej” nie mówi, z czego jest te 10 (liczy wszystkie wymagania do etapu, a nie kroki).

**U12 (N). Etykiety i wartości są niespójne z resztą aplikacji.** W „Wartości” etykiety są wersalikami 11 px („WAŻONY ABONAMENT (ETAP 60%)”), w „Obiekcie” małymi literami 12 px („Kamery 4”), a kartoteka obiektu używa `dl grid-cols-[120px_1fr]` z ikonami. Karty mają karty w kartach (ramki wierszy aktywności w ramce sekcji w ramce karty), więc są 3 poziomy obramowań. Nagłówek nie jest lepki (obiekt i edytor oferty mają lepki pasek `OfferEditor.tsx:580`).

**U13 (N). Kwoty z różnych źródeł nie mają oznaczenia, skąd pochodzą.** „Wartość: abonament 1240 zł” (szacunek szansy) stoi obok „OF/2026/11/002 600 zł/mies.” w sekcji Ofert, a arkusz wygranej bierze 600 zł „z oferty” i „2 kamery” wobec „Kamery 4” w Obiekcie (`dlg-46-wygrana-arkusz-1440.png`). Na seedzie rozjazd jest sztuczny, ale karta i tak nie mówi, która liczba obowiązuje. Normalnie oferta nadpisuje szacunek (wpisy „Z oferty … abonament → 600 zł”), więc wystarczy dopisek „(z OF/…)” albo „(szacunek)”.

Co nadal aktualne z poprzednich audytów: ADWERSARZ-3 W2 (czerwień braków), W10 (kolejność na telefonie, tylko częściowo naprawiona), §4.3 „Oferty i projekt jako jedna sekcja” i „Oś czasu zwinięta” (niewdrożone). HANDLOWY-AUDYT P3-4 jest rozwiązane (dolny pasek, „⋯”), P2-4 (notatka bez historii) bez zmian.

## 2. Budżet miejsca

(a) udział w pierwszym ekranie 1440×900 (obszar treści ok. 1170×900 px) według zrzutów #46 / #43; (b) jak często potrzebne przy wejściu; (c) werdykt.

| Blok | (a) dziś na 1. ekranie | (b) potrzeba | (c) werdykt |
|---|---|---|---|
| Pasek akcji + tytuł + podtytuł | ok. 14% wys., pełna szer. (2 osobne rzędy) | zawsze | **kompaktowy, lepki**: jeden rząd jak w obiekcie (tytuł, etap, główna akcja, „⋯”) |
| Stepper etapów | 4% wys. | zawsze, ale krótko | **kompaktowy** (z ✓ i kłódkami) |
| Fakty: klient, abonament/wdrożenie, zamknięcie, opiekun | 0% (podtytuł + y≈1400) | **zawsze** | **duże i zawsze widoczne**: pasek faktów pod tytułem |
| Następny krok + zaległe | 12% wys. × 2/3 szer. (bez zaległych) | **zawsze** | **duże i zawsze widoczne**, na górze lewej kolumny, zaległe na górze |
| „Co dalej” (braki do etapu) | 28% (#46) – 41% (#43) – 45% (#47), pełna szer. | w etapie przed przesunięciem; Nowy/Kontakt często, potem rzadko | **kompaktowe**: jedna linia „Do X brakuje N: a, b [Uzupełnij]”; rozwinięte domyślnie tylko w Nowy/Kontakt; zamknięte szanse: znika |
| „Warto uzupełnić” | 4% | rzadko | **zwinięte** (jak dziś) |
| Aktywności nadchodzące | ok. 20% (#46) | zawsze | **duże**, razem z „Następnym krokiem” jako jedna lista „Do zrobienia” |
| Aktywności wykonane | 0% | często (co było ostatnio) | **kompaktowe**: 3 ostatnie + „pokaż wszystkie” |
| Oś czasu (zmiany) | 0%, za to ok. 500 px niżej | rzadko | **zwinięte domyślnie** (albo wmieszane w „Historię”, decyzja D1) |
| Klient + kontakty | 18% wys. × 1/3 szer. | zawsze (telefon) | **kompaktowe**: jedna sekcja, decydent z „Zadzwoń”, reszta zwinięta |
| Oferty | 3% (ucięte) | Wizja/Oferta/Negocjacje: zawsze; Nowy/Kontakt: rzadko; Wygrany: tylko zaakceptowana | **zależnie od etapu**: od Wizji rozwinięte i wysoko w prawej kolumnie, wcześniej jedna linia „Brak ofert · Zrób ofertę” |
| Projekt CCTV | 0% (y≈950–1250) | Wizja/Oferta: często; poza tym rzadko | **kompaktowe** w jednej sekcji z ofertami („Projekt i oferty”); stan zablokowany = 1 linia; po wygranej/przegranej tylko link |
| Obiekt (adres, rodzaj, kamery, umowa) | 0% | Kontakt/Wizja: często, potem rzadko | **kompaktowe**: adres + link do mapy; szczegóły zwinięte |
| Wartość (szczegóły, ważony) | 0% | kwoty zawsze (idą do paska faktów), ważony rzadko | szczegóły **schowane** (ważony w tooltipie paska faktów) |
| Zlecenie | 0% | tylko Wygrany | **znika**, gdy go nie ma; przy wygranej idzie do paska faktów i głównej akcji |
| Notatka | 0% | często czytana, rzadko edytowana | **kompaktowe**: 4 linie + „rozwiń”, wysoko w prawej kolumnie |
| Zakres usług (pigułki) | 0% | przy wygranej/odnowieniu | **kompaktowe** w pasku faktów (pigułki) |
| Rzadkie akcje (edytuj, przenieś, usuń, przegrana) | 4 przyciski w nagłówku | rzadko | **schowane w „⋯”** (przegrana zostaje widoczna na Negocjacjach, decyzja D3) |

## 3. Nowy układ

### 3.1 Zasady
1. Pierwszy ekran odpowiada na: kto, ile, na kiedy, na jakim etapie, co teraz zrobić. Wszystko inne jest niżej albo zwinięte.
2. Jedna główna akcja na kartę, w lepkim pasku (desktop) i w dolnym pasku (telefon). Panel braków nie ma własnego dużego przycisku.
3. Braki to informacja, nie błąd: kolor bursztynowy/neutralny, czerwień tylko dla zaległych i braku następnego kroku.
4. Treść zależna od etapu: sekcje niepotrzebne w danym etapie zwijają się do jednej linii z podsumowaniem (`Section` ma już `summary/open/onToggle`) albo znikają.
5. Styl z kartoteki obiektu: lepki pasek, rząd faktów, `dl` z etykietą 120 px, prawa kolumna o stałej szerokości `lg:grid-cols-[1fr_360px]`, jeden poziom obramowań.

### 3.2 Desktop (≥ 1280)

```
┌ A. LEPKI PASEK ────────────────────────────────────────────────────────────────────────────────┐
│ ← Szanse  Hala magazynowa Słoneczna 5 ✎  [Oferta] [Rozbudowa] [⚠ zaległy telefon]     [▶ Wygrana — utwórz zlecenie] [📅] [⋯] │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
 B. ETAPY   ✓ Nowy ─ ✓ Kontakt ─ ✓ Wizja ─ ● Oferta ─ ○ Negocjacje 🔒1 ─ ○ Wygrana
            Do „Negocjacji” brakuje 1: Typ instalacji  [Uzupełnij ▾]        ← jedna linia; ▾ rozwija edycję w miejscu
┌ C. FAKTY (rząd kafli, jak KpiRow w obiekcie) ─────────────────────────────────────────────────┐
│ KLIENT                 │ ABONAMENT          │ WDROŻENIE   │ ZAMKNIĘCIE        │ OPIEKUN        │
│ Logistyka Radom Sp.z o.o│ 600 zł/mies.      │ 117 zł      │ 15.12 (za 17 dni) │ Jan Kowalski   │
│ Anna Nowak ☎ 600300400 │ z OF/2026/11/002   │             │                   │ źródło: polec. │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
┌ D. DO ZROBIENIA ───────────────────────────── [+ Aktywność] ┐ ┌ E. PROJEKT I OFERTY ─────────────┐
│ ⚠ 26.11 Telefon — czy oferta dotarła  (2 dni temu) [✓][+1d] │ │ Projekt: —  [Nowy] [Poproś techn.]│
│   02.12 11:00 Prezentacja oferty u zarządu         [✓][+1d] │ │ OF/2026/11/002 v1 · Wysłana      │
│   10.12 09:00 Telefon — decyzja                     [✓][+1d] │ │   600 zł/mies. · 117 zł  [Otwórz]│
│ ─ Historia (3 ostatnie) ──────────────── [wszystko + zmiany ▾]│ │ [+ Wariant]                       │
│ ✓ 12.11 Wizja lokalna hali                                   │ ├ F. KLIENT I KONTAKTY ────────────┤
│ ✓ 08.11 Spotkanie wstępne                                    │ │ ★ Anna Nowak · kier. admin. ☎ ✉  │
│ ✓ 05.11 Pierwszy kontakt                                     │ │   Piotr Wiśniewski · magazyn ☎   │
└──────────────────────────────────────────────────────────────┘ │ NIP 796-299-88-77 · zakupy@…  [+]│
                                                                 ├ G. NOTATKA (4 linie, rozwiń) ✎ ─┤
                                                                 │ Klient ma 6 kamer analog. od…   │
                                                                 ├ H. OBIEKT ── ul. Słoneczna 5, Radom · magazyn · mapa ↗ ▸ ┤ (zwinięte)
                                                                 └──────────────────────────────────┘
```

- **A. Lepki pasek** (`sticky top-0`, wzorzec `ObjectDetails.tsx:580`): tytuł `text-xl` z ołówkiem, pigułki etapu/rodzaju, pigułka uwagi z **treścią** („zaległy telefon”, „brak następnego kroku”, „bez kontaktu 21 dni”). Po prawej: główna akcja (jedna), „Zaplanuj aktywność” jako ikona z podpisem w tooltipie, „⋯” (Przenieś do…, Nowa oferta, Przegrana…, Edytuj, Usuń).
- **B. Etapy**: stepper z ✓, a pod nim jedna linia braków do następnego etapu. „Uzupełnij” rozwija dzisiejszą listę z `ReadinessField` w miejscu, pod linią, z ograniczoną szerokością pól (`max-w-xl`). Domyślnie rozwinięte tylko w etapach Nowy i Kontakt. Przy komplecie: „Komplet do „Negocjacji” — [Przejdź]” jako przycisk drugorzędny (link). „Warto uzupełnić” zwinięte jak dziś.
- **C. Fakty**: 5 kafli w jednym rzędzie (na `md` 3+2). Abonament z dopiskiem źródła („z OF/…” albo „szacunek”), ważony w tooltipie. Na Wygranej kafel „Zlecenie ZL/…” zastępuje „Zamknięcie”. Na Przegranej kafel „Powód: cena — <notatka>”.
- **D. Do zrobienia + historia**: jedna lista w kolejności zaległe → dziś → nadchodzące (pierwszy wiersz to „Następny krok”, wyróżniony tłem). Bez kolumny szansy. Brak przyszłych: jeden czerwony wiersz „Brak następnego kroku [Zaplanuj]”. Pod listą 3 ostatnie wykonane i rozwinięcie „wszystko + zmiany” (oś czasu, D1).
- **E. Projekt i oferty**: jedna sekcja. Projekt to 1 linia (stan albo zablokowanie z linkiem „uzupełnij”, bez listy braków). Pod nim oferty. Od Wizji sekcja stoi na górze prawej kolumny, w Nowy/Kontakt pod Klientem i jest zwinięta do „Brak ofert · Zrób ofertę”.
- **F. Klient i kontakty**: decydent z gwiazdką i ☎/✉, pozostali w jednej linii każdy. NIP/e-mail prospektu tylko raz. Telefon prospektu pokazany tylko wtedy, gdy różni się od kontaktów.
- **G. Notatka**: clamp 4 linie. **H. Obiekt**: zwinięty do linii z adresem (rozwinięty w Kontakt/Wizja). Sekcja „Zlecenie” znika (fakty + główna akcja), teksty-instrukcje z U7 znikają albo idą do tooltipów.

### 3.3 Telefon (390)

```
┌──────────────────────────────────────┐
│ ← Hala magazynowa Słoneczna 5    [⋯] │  ← tytuł 1 linia (truncate), tap = pełny
│ [Oferta] Logistyka Radom · J. Kowalski│
│ ✓✓✓●○🔒 Oferta ▾                     │  ← kropki etapów, tap = LeadMoveSheet
├──────────────────────────────────────┤
│ 600 zł/mies. · 117 zł · zamkn. 15.12 │  ← fakty w 1–2 liniach
│ ⚠ Brakuje 1 do „Negocjacji” [Uzupełnij]│ ← jedna linia → arkusz bramki
├──────────────────────────────────────┤
│ DO ZROBIENIA                     [+] │
│ ⚠ 26.11 Telefon — czy oferta dotarła │
│        [✓ Zrobione] [+1 dzień]       │  ← przyciski z podpisem, pod tytułem
│   02.12 11:00 Prezentacja oferty     │
├──────────────────────────────────────┤
│ ★ Anna Nowak · kier. admin.   [☎][✉]│
├──────────────────────────────────────┤
│ Projekt i oferty (1) ›               │  ← zwinięte z podsumowaniem
│ Notatka ›  Obiekt ›  Historia (14) › │
│                                      │
├──────────────────────────────────────┤  ← dolny pasek (jest, zostaje)
│ [☎] [📅] [▶ Wygrana — utwórz zlec.]  │
└──────────────────────────────────────┘
```

Kolejność: nagłówek → fakty → braki (1 linia) → do zrobienia → kontakt → reszta zwinięta. Treść ma `pb-24`, żeby dolny pasek nie zasłaniał (dziś zasłania „Następny krok”).

### 3.4 Jedna główna akcja na etap

Zostaje logika `primary` z `HandlowyLeadDetails.tsx:414-440`. Zmieniają się trzy rzeczy: panel braków traci własny przycisk główny, dochodzi „Wznów” dla przegranej, znika podwójny „Dokończ zlecenie”.

| Etap | Główna akcja (lepki pasek / dolny pasek) | W „⋯” / drugorzędne |
|---|---|---|
| Nowy | Zadzwoń (jest telefon) / Zaplanuj kontakt | Przenieś, Przegrana, Edytuj, Usuń |
| Kontakt | Umów wizję | Zrób ofertę, Przenieś… |
| Wizja | Zrób ofertę | Projekt, Poproś technika (w sekcji E) |
| Oferta, szkic | Dokończ ofertę | Wariant |
| Oferta, wysłana | Wygrana — utwórz zlecenie (decyzja D2) | „Przejdź do Negocjacji” jako link w linii braków |
| Negocjacje | Wygrana — utwórz zlecenie / zmień warunki | Przegrana (widoczna jako drugorzędna, D3) |
| Wygrany | Zlecenie ZL/… (link) / Dokończ zlecenie | baner usunięty |
| Przegrany | **Wznów** (nowe; otwiera `LeadMoveSheet` z etapem sprzed zamknięcia) | oferta i projekt ukryte |

## 4. Mapowanie komponentów i podział pracy

| Istniejący element | Nowa strefa | Co z nim |
|---|---|---|
| Pasek akcji `lead-actions` + h1 + podtytuł (`:491-605`) | A | **przebudowa**: jeden lepki rząd; Nowa oferta / Wygrana / Przegrana do „⋯” (już są tam jako `mobileOnly`, wystarczy zdjąć flagę) |
| Stepper `lead-stepper` (`:610-660`) | B | **przestawienie + drobna przeróbka**: ✓ dla przebytych, bez kłódek na zamkniętych |
| `LeadNextPanel` | B | **przebudowa**: tryb `compact` (1 linia + rozwijana lista), bez `lead-next-main` jako dużego przycisku, kolor neutralny |
| `ReadinessField` | B (rozwinięte) | **tylko styl**: `max-w` dla przycisków wyboru, reszta bez zmian |
| sekcja „Wartość” + podtytuł klienta | C | **nowy komponent** `LeadFactStrip` (wzorzec `KpiRow/KpiTile` z `components/analytics`) |
| „Następny krok” + „Aktywności” (`:695-1041`) | D | **przebudowa**: jedna lista, zaległe na górze, wykonane po 3 |
| `ActivityList` | D | **drobna zmiana**: prop ukrywający kolumnę szansy, przyciski z podpisem na telefonie |
| „Oś czasu” (`:1043-1095`) | D (zwinięta) | **przestawienie**: `Section` z `open/onToggle`, domyślnie zamknięta |
| „Oferty” `OfferRow` + `LeadProjectSection` | E | **sklejenie**: jedna sekcja; `LeadProjectSection` dostaje tryb kompaktowy (zablokowany = 1 linia) i ukrycie na zamkniętej |
| „Klient” + „Kontakty” `ContactRow` | F | **sklejenie i przestawienie**, bez nowych komponentów |
| „Notatka” | G | **drobna zmiana**: clamp + rozwiń |
| `ObjectFacts` | H | **przestawienie**: `Section` zwijana z `summary` = adres |
| „Zlecenie” sekcja, `lead-resume-hint` | C / A | **usunięcie** (zastąpione kaflem i główną akcją) |
| dolny pasek `lead-bottom-bar`, „⋯” `lead-more-sheet` | bez zmian | zostają |
| `LeadGateSheet`, `LeadWinSheet`, `LeadDialog`, `LeadMoveSheet` | okna | bez zmian w tej rundzie (arkusz wygranej jest czytelny) |

**Paczki do równoległego wdrożenia (rozłączne pliki):**

- **Paczka A, szkielet karty (M, 1,5–2 dni)**. Pliki: `frontend/src/pages/HandlowyLeadDetails.tsx`, nowy `frontend/src/components/sales/LeadFactStrip.tsx`. Strefy A, C, D (lista + historia), F, G, H, nowa siatka `lg:grid-cols-[1fr_360px]`, kolejność na telefonie, stany Wygrany/Przegrany, „Wznów”, usunięcie banera i sekcji Zlecenie.
- **Paczka B, komponenty (S/M, ok. 1 dzień)**. Pliki: `components/sales/LeadNextPanel.tsx`, `ReadinessField.tsx`, `LeadProjectSection.tsx`, `ActivityList.tsx`. Kontrakt: wyłącznie **nowe, opcjonalne** propsy, żeby A kompilowała się niezależnie od kolejności scalania:
  - `LeadNextPanel`: `variant?: "panel" | "inline"` (domyślnie `"panel"` = dziś), `defaultOpen?: boolean`, `hideMainAction?: boolean`;
  - `LeadProjectSection`: `compact?: boolean` (zablokowany = 1 linia + link „Uzupełnij”), `closed?: boolean` (tylko lista/link, bez akcji);
  - `ActivityList`: `hideLeadColumn?: boolean`, `labelledActions?: boolean` (podpisane przyciski na telefonie);
  - `ReadinessField`: bez API; przyciski wyboru `max-w-xs`.
  A po scaleniu B ustawia te propsy. Przed scaleniem karta działa jak dziś.

## 5. `data-testid` i teksty, których nie wolno zgubić

Automatyczne testy UI w repo z nich dziś nie korzystają (`scripts/test-*` testują API; grep po `lead-primary|lead-stepper|lead-next-panel` poza `src` = 0). Używają ich jednak ręczne skrypty bughuntów i makiety z dokumentów, a `LeadDialog`/`LeadNextPanel` odwołują się do siebie nawzajem. Zachować:

- karta: `lead-title`, `lead-title-input`, `lead-stage-pill`, `lead-kind-pill`, `lead-rotting`, `lead-actions`, `lead-primary`, `lead-plan-activity`, `lead-new-offer`, `lead-mark-won`, `lead-mark-lost`, `lead-more`, `lead-more-sheet`, `lead-more-{move,offer,win,lost,edit,delete}`, `lead-more-delete-reason`, `lead-stepper`, `lead-stage-{nowy,kontakt,wizja,oferta,negocjacje}` (+ atrybut `data-locked`), `lead-error`, `lead-resume-hint` (jeśli baner zniknie, przenieść ID na kafel/akcję „Dokończ zlecenie”), `lead-no-next`, `lead-plan-next`, `lead-activity-list`, prefiksy `lead-next-*` / `lead-overdue-*` / `lead-today-*` / `lead-upcoming-*` / `lead-done-*` (z `ActivityList testIdPrefix`), `lead-timeline`, `lead-contact-add`, `lead-contact-form`, `lead-contact-lastname`, `lead-contact-save`, `lead-offer-list`, `lead-offers-empty`, `lead-offer-add`, `lead-offer-{id}`, `lead-offer-win-{id}`, `lead-object-summary`, `lead-object-link`, `lead-plan-facts`, `lead-notes-input`, `lead-bottom-bar`, `lead-bottom-plan`, `lead-bottom-more`;
- panel: `lead-next-panel` (+ `data-slot="lead-co-dalej"`), `lead-next-progress`, `lead-next-summary`, `lead-next-complete`, `lead-next-list`, `lead-next-item-{key}`, `lead-next-fill`, `lead-next-main`, `lead-next-win-hint`, `lead-next-hints-toggle`;
- projekt: wszystkie `lead-project-*` (ok. 25 ID w `LeadProjectSection.tsx`), gotowość: `readiness-*`;
- teksty i parametry, na których coś polega: „Wygrana — utwórz zlecenie” / „Wygrana — zmień warunki” (cytowane w `LeadNextPanel` i w notatkach), „Dokończ zlecenie”, „Przenieś do…”, „Szanse sprzedaży” (powrót); parametr `?win=<offerId>` (wejście z `HandlowyOferta`); `scrollIntoView` po `[data-testid="lead-stage-${stage}"]` (`:240-245`), bo bez tego ID telefon nie przewinie steppera.

## 6. Decyzje dla właściciela

- **D1. Oś czasu: osobna (zwinięta) czy wmieszana w historię aktywności?** Rekomendacja: jedna „Historia” w strefie D. Domyślnie tylko aktywności (3 ostatnie), przełącznik „+ zmiany” dokłada wpisy osi czasu, a techniczne wpisy „Z oferty … wdrożenie → …” zbijamy w jeden („wartości z oferty OF/…”).
- **D2. Etap Oferta z wysłaną ofertą: główną akcją jest „Wygrana” czy „Przejdź do Negocjacji”?** Dziś pokazujemy obie i jedna jest wyłączona. Rekomendacja: „Wygrana — utwórz zlecenie” (jak w kodzie po K7), a Negocjacje jako link w linii braków. Jeśli właściciel chce wymusić etap Negocjacji, główną akcją ma być „Przejdź do Negocjacji”, a Wygrana idzie do „⋯” do czasu tego etapu.
- **D3. „Przegrana” zawsze w „⋯” czy widoczna?** Rekomendacja: w „⋯” na wszystkich etapach poza Negocjacjami, tam jako przycisk drugorzędny obok Wygranej.
- **D4. Przegrana szansa: dodać „Wznów” i ukryć tworzenie oferty/projektu?** Rekomendacja: tak. Przegrana staje się kartą do odczytu z powodem i notatką na wierzchu oraz jedną akcją „Wznów”.
