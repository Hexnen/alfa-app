# Karta szansy — nowy układ od strony pracy handlowca (makieta, 2026-11-28)

Stan: PROPOZYCJA, kod aplikacji niezmieniony. Niezależne od audytu ze zrzutów (`docs/KARTA-SZANSY-AUDYT-UX.md`).
Makieta (statyczny HTML, przełącznik stanu A/B, podgląd telefonu, motyw):
`/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/lead-mockup/karta-szansy-makieta.html`
(scratchpad, może zniknąć — skopiować, jeśli ma zostać). W tym samym katalogu są zrzuty `zrzut-{A-lejek,B-przed-wygrana}-{1440,390}[-ciemny][-ekran1].png`.
Treść: baza `data/alfa.db` ma tylko testowe szanse z bughuntu (wszystkie w koszu), więc szkielet wzięto z szansy #48 (salon samochodowy, Radom, kamery, 36 mies.), a nazwy i osoby zmieniono.

## 1. Po co handlowiec wchodzi na kartę — per etap

| Etap | Po co wchodzi | Musi zobaczyć od razu (3–5) | JEDNA główna akcja | Potrzebne rzadko |
|---|---|---|---|---|
| Nowy | oddzwonić na zgłoszenie | kto (firma, telefon), skąd (źródło), czy jest NIP, następny krok | **Zadzwoń** (brak telefonu → „Zaplanuj kontakt”) | wartość, obiekt, oferty, projekt |
| Kontakt | po rozmowie: zapisać ustalenia, umówić wizję | osoba kontaktowa + telefon, usługi, braki do „Wizji”, następny krok | **Umów wizję** | wartość ważona, źródło, oferty |
| Wizja | przygotować wycenę | obiekt i adres/pinezka, zakres (usługi, ~kamery), ustalenia z wizji, stan prośby o projekt, braki do „Oferty” | **Zrób ofertę** (szkic istnieje → „Dokończ ofertę”) | źródło, NIP, wartość ważona |
| Oferta | dopilnować odpowiedzi klienta | oferty (numer, status, kwota), data zamknięcia, następny krok (telefon po ofercie) | wysłana → **Wygrana — utwórz zlecenie**; tylko szkic → „Dokończ ofertę” | projekt (już zrobiony), obiekt |
| Negocjacje | domknąć warunki, przygotować zlecenie | wybrana oferta i kwoty, zakres (kamery, umowa, start), gotowość „do zlecenia”, termin spotkania | **Wygrana — utwórz zlecenie** (odnowienie: „— zmień warunki”) | ustalenia sprzed wizji, źródło |
| Wygrany | sprawdzić zlecenie | numer zlecenia, obiekt, kwoty | **Zlecenie ZL/…** (bez zlecenia: „Dokończ zlecenie”) | prawie wszystko: karta staje się archiwum |
| Przegrany | przegląd / ewentualny powrót | powód przegranej, ostatnie aktywności | brak (w menu „Przenieś do…”, żeby wznowić) | wszystko poza historią |

## 2. Budżet miejsca

Poziomy: **D** = duże, zawsze widoczne · **K** = kompaktowe (jedna–dwie linie) · **Z** = zwinięte domyślnie · **M** = schowane w menu „⋯” / oknie.

| Blok | Nowy | Kontakt | Wizja | Oferta | Negocjacje | Wygrany/Przegrany | Uzasadnienie |
|---|---|---|---|---|---|---|---|
| Tytuł + klient | D | D | D | D | D | D | „kto” — zawsze |
| Abonament / wdrożenie / zamknięcie | K (puste = „—”) | K | D | D | D | K | „ile i do kiedy”; przed wyceną to szacunek, więc mniejsza waga |
| Etap (pasek 5 odcinków) | D | D | D | D | D | K + powód przegranej | orientacja w lejku; klik w odcinek = przejście (z kłódką i arkuszem braków jak dziś) |
| Główna akcja | D | D | D | D | D | D (link do zlecenia) | jedna wypełniona na etap |
| Następny krok | D | D | D | D | D | ukryty | sedno modułu: każda otwarta szansa ma krok |
| Braki do następnego etapu (z edycją w miejscu) | D | D | D | K | — | — | blokada etapu; edycja bez wychodzenia |
| Gotowość „do zlecenia” | — | — | Z („później: 4 pola”) | Z | D (lista ✓) | — | potrzebna dopiero przy zamykaniu |
| Ostrzeżenia (gnije, brak kroku, prośba czeka, wygrana bez zlecenia, skutki wygranej) | D w panelu „Teraz” | jw. | jw. | jw. | jw. | jw. | **jedno miejsce**, nie rozsiane po karcie |
| Szybkie dopisanie notatki/rozmowy | D | D | D | D | D | K | najczęstsza czynność po telefonie |
| Historia (aktywności + zmiany pól) | D | D | D | D | D | D | stały strumień; zmiany pól jako szare jednolinijkowe |
| Osoba kontaktowa (+telefon) | D | D | D | K | K | Z | dzwoni się z niej; później i tak jest w dolnym pasku |
| Ustalenia (notatka szansy) | K | D | D | K | Z | Z | kontekst potrzebny przed wyceną, potem mniej |
| Obiekt i zakres usług | — / K | K | D | K | D (zakres) | K | wycena i zlecenie stoją na zakresie |
| Projekt CCTV | — | — | K (stan prośby) | K | K | Z | opcjonalny, nigdy bramka |
| Oferty | — | — | K (pusty = jedno zdanie) | D | D (wybrana wyróżniona) | K | serce etapów oferta/negocjacje |
| Zlecenie | — | — | — | — | info w „Teraz” | D (główna akcja) | istnieje dopiero po wygranej |
| Szczegóły: NIP, źródło, rodzaj szansy, typ instalacji, ważony abonament, ostatni kontakt | Z | Z | Z | Z | Z | Z | potrzebne przy przeglądzie lejka, nie przy pracy |
| Edytuj szansę, Przenieś do…, Przegrana…, Usuń (kosz) | M | M | M | M | M | M | rzadkie i/lub niebezpieczne |
| Nowa oferta / wariant, Nowy projekt, Poproś technika | w bloku | w bloku | w bloku | w bloku | w bloku | — | akcje przy swoich danych, nie w nagłówku |

## 3. Strefy układu

**PC (≥1280; kontener karty ≥900 px):**
1. **Nagłówek bez ramki**: powrót, tytuł 26 px, pod nim cicha linia „klient · miasto, adres · opiekun”. Po prawej tylko trzy przyciski: główna akcja (wypełniona; wygrana na zielono), „Zaplanuj”, „⋯”. Dziś stoi tam pięć–sześć przycisków równej wagi.
2. **Rząd faktów**: abonament, wdrożenie, zamknięcie (22 px, etykiety 11 px wersalikami w kolorze muted) i pasek etapu z podpisami. Zastępuje stepper z przyciskami, pigułki i kolumnę „Wartość”.
3. **Panel „Teraz”** (jedna ramka, dwie komórki + pas komunikatów): lewa — następny krok (tytuł 17 px, termin pogrubiony, telefon, „Zrobione”/„Przełóż”); prawa — „Do etapu X” z paskiem n/m i brakami z edycją w miejscu (dzisiejsze `ReadinessField`), a na negocjacjach — „Do zlecenia” z listą ✓ i wartością każdego pola. Pas pod spodem zbiera **wszystkie** ostrzeżenia i informacje.
4. **Dwie kolumny** (1,75 : 1): lewa — kompozytor („Co ustaliłeś?” + typ: telefon/spotkanie/mail/notatka + „potem zaplanuj następny krok” + Zapisz), pod nim „Historia” z filtrem Wszystko/Rozmowy/Zmiany i grupami Zaplanowane/Wykonane. Prawa — bloki faktów w kolejności zależnej od etapu (przed wyceną: kontakt → ustalenia → obiekt i zakres → projekt → oferty; przed wygraną: oferty → zakres → projekt → kontakt), na końcu zwinięte „Ustalenia”/„Szczegóły”.

**Telefon (390):**
1. Nagłówek: tytuł 20 px, sam klient (adres i opiekun → szczegóły), trzy fakty w jednym rzędzie, pasek etapu.
2. Panel „Teraz” jak na PC, komórki jedna pod drugą. Pierwszy ekran: kto, ile, etap, następny krok z terminem, początek braków.
3. Zakładki: **Aktywność · Klient i obiekt · Oferty i projekt**; domyślna zależy od etapu (do wizji: Aktywność, od oferty: Oferty).
4. Przyklejony dolny pasek: Zadzwoń · główna akcja (szeroka) · Zaplanuj · „⋯” (dziś podobnie — zostaje).

Zasady: mało ramek (ramka tylko dla „Teraz”, strumienia i bloków faktów), etykiety ciche, wartości głośne, czerwony wyłącznie dla braków blokujących, bursztyn dla „wymaga uwagi”, jedna wypełniona akcja na ekranie.

## 4. Wszystkie dzisiejsze funkcje karty → nowe miejsce

| Dziś (`HandlowyLeadDetails.tsx` i komponenty) | Nowe miejsce |
|---|---|
| Powrót „Szanse sprzedaży” | nagłówek (bez zmian) |
| Główna akcja per etap (`primary`: Zadzwoń / Zaplanuj kontakt / Umów wizję / Zrób ofertę / Dokończ ofertę / Wygrana — utwórz zlecenie / zmień warunki / Dokończ zlecenie / link do zlecenia) | nagłówek po prawej + dolny pasek na telefonie (logika bez zmian) |
| „Nowa aktywność” | „Zaplanuj” w nagłówku + kompozytor w historii |
| „Nowa oferta” (drugorzędny) | blok Oferty („+ Wariant” / pusty stan) + „⋯” |
| „Wygrana” (drugorzędny), „Przegrana” | wygrana: główna akcja od etapu oferty z wysłaną ofertą, wcześniej w „⋯”; przegrana: „⋯” |
| „⋯”: Przenieś do… (`LeadMoveSheet`), Edytuj szansę (`LeadDialog`), Usuń (kosz, z powodem blokady G12) | „⋯” bez zmian |
| Tytuł + edycja tytułu (ołówek, dwuklik) | tytuł; edycja dwuklikiem i w „Edytuj szansę” (ołówek znika z widoku) |
| Pigułka etapu, pigułka rodzaju (rozbudowa/odnowienie), „Wymaga uwagi” (gnicie) | etap → pasek etapu; rodzaj → linia pod tytułem, gdy ≠ nowy obiekt, i w Szczegółach; gnicie → pas ostrzeżeń w „Teraz” |
| Linia klient · opiekun · źródło | klient + opiekun pod tytułem; źródło → Szczegóły |
| Stepper (klik = zmiana etapu, kłódki z liczbą braków, przekreślona wizja przy odnowieniu, powód przegranej) | pasek etapu: odcinki klikalne, kłódka + liczba na odcinku, powód przegranej obok paska |
| `ReadOnlyBanner`, `SalesNoticeBar`, błędy (`lead-error`) | pas komunikatów w panelu „Teraz” (banner tylko-do-odczytu nad nagłówkiem) |
| Panel „Co dalej” (`LeadNextPanel`): braki, pasek, edycja w miejscu, „Uzupełnij (n)” na telefonie, „Warto uzupełnić” (podpowiedzi), „Przejdź do …” / skok `maxStage` | prawa komórka „Teraz”; podpowiedzi jako zwinięta linia; „Przejdź do …” jako główna akcja, gdy komplet i brak innej |
| „Szansa wygrana, zlecenie nie powstało” (`lead-resume-hint`) | pas ostrzeżeń + główna akcja „Dokończ zlecenie” |
| Następny krok (`ActivityList`: otwórz, zrobione, przełóż) / czerwony brak kroku z „Zaplanuj następną” | lewa komórka „Teraz” |
| Klient (link do kontrahenta / prospekt, NIP, telefon i e-mail prospektu, „trafi do kartoteki przy wygranej”) | nazwa w nagłówku (link); NIP i dopisek → Szczegóły; telefon/e-mail prospektu → blok Osoba kontaktowa, gdy brak osób |
| Kontakty (lista, gwiazdka główny, dodaj — `LeadContactForm`) | blok Osoba kontaktowa (przycisk dzwonienia, „+ Dodaj”, gwiazdka) |
| Oferty (`OfferRow`: numer, status, kwoty, otwórz, wygrana przy wielu ofertach, „+ Wariant”, dopisek o zamknięciu pozostałych) | blok Oferty; wybrana/wysłana wyróżniona i większa; dopisek → pas informacji w „Teraz” |
| Projekt CCTV (`LeadProjectSection`: lista, nowy/wariant, otwórz designer, prośba do technika/wycofaj, oferta z projektu, wyszarzenie z brakami) | blok Projekt CCTV (stan prośby jako wiersz; czekająca prośba także w pasie „Teraz”) |
| Obiekt (`ObjectFacts`: kartoteka/nowy, rodzaj, adres, usługi i kamery obiektu, abonament obiektu, opiekun, mapa, `LeadPlanFacts`) | blok Obiekt i zakres („Mapa” w nagłówku bloku); przy rozbudowie/odnowieniu ten blok pokazuje „dziś → po zmianie” (skrót `ServiceChangesTable`) |
| Wartość (abonament, wdrożenie, ważony, przewidywane zamknięcie, ostatni kontakt, chipy usług) | abonament/wdrożenie/zamknięcie → rząd faktów; ważony i ostatni kontakt → Szczegóły; usługi → Obiekt i zakres |
| Zlecenie (lista zleceń, komunikat o odnowieniu) | główna akcja po wygranej + Szczegóły; komunikat o odnowieniu → pas informacji |
| Notatka (markdown, edycja) | blok Ustalenia (4 linie + „Edytuj”), od negocjacji zwinięty |
| Aktywności (Zaległe/Dziś/Nadchodzące/Wykonane, dodaj) | Historia: grupy Zaległe (czerwone) / Zaplanowane / Wykonane + kompozytor |
| Oś czasu (`activity_log`, autor, czas) | ta sama Historia, wiersze systemowe (filtr „Zmiany”) |
| `CalendarEventDialog` (podgląd/edycja/„zaplanuj następną”) | bez zmian — otwierany z historii, „Teraz” i „Zaplanuj” |
| `LeadGateSheet` (arkusz braków przy zmianie etapu), `LeadWinSheet` (+ `ServiceChangesTable`), `LeadLostDialog` | bez zmian (okna) |
| `SalesEntitySections` | nie dotyczy karty szansy (kartoteka obiektu/kontrahenta) |

Nowe, nieistniejące dziś elementy: kompozytor szybkiej notatki (zapisuje zwykłe wykonane wydarzenie kalendarza handlowego — żadnego nowego bytu), filtr historii, zwinięta zapowiedź „do zlecenia” na wcześniejszych etapach, kolejność bloków zależna od etapu, zakładki na telefonie.

## 5. Pytania do właściciela

1. **Czy „Oś czasu” (zmiany pól) może się zlać z aktywnościami w jedną historię?** Rekomendacja: tak, wiersze systemowe drobne i szare, z filtrem „Zmiany”. Mniej przewijania, jedna odpowiedź na „co się działo”.
2. **Czy szybka notatka z karty ma od razu proponować następny krok?** Rekomendacja: tak, zaznaczone domyślnie („potem zaplanuj następny krok”), bo moduł stoi na zasadzie „każda otwarta szansa ma krok”.
3. **Czy przyciski „Wygrana” i „Przegrana” mogą zniknąć z nagłówka na wczesnych etapach?** Rekomendacja: tak. Wygrana jest główną akcją od etapu oferty z wysłaną ofertą, wcześniej i przegrana tylko w „⋯”.
4. **Kwoty przed wyceną: pokazywać duże „ok. 690 zł” czy dopiero po pierwszej ofercie?** Rekomendacja: pokazywać z dopiskiem „szacunek”, bo handlowiec i kierownik patrzą na wartość lejka od wizji.
