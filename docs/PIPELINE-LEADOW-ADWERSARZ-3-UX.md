# Pipeline leadów — adwersarz UX (oczami handlowca), 2026-11-26

Tryb: tylko odczyt, zero zmian w kodzie. Stan: `master` @ e85ac57 (v1.24.2).
Przedmiot krytyki: `docs/PIPELINE-LEADOW-PLAN.md`. Kryterium nadrzędne (DECYZJE): **łatwość obsługi**.
Logikę i model danych krytykuje osobno `docs/PIPELINE-LEADOW-ADWERSARZ-2.md`. Tu jest tylko to, co handlowiec klika, widzi i wpisuje.

Oceniane pliki: `frontend/src/pages/HandlowyLeady.tsx`, `HandlowyLeadDetails.tsx`, `HandlowyPulpit.tsx`, `components/sales/LeadDialog.tsx`, `LeadBoard.tsx`, `LeadConvertDialog.tsx`, `components/OrderIntakeForm.tsx` + `lib/orderIntakeSteps.ts`, `pages/Oferty.tsx` + `components/offers/OfferEditor.tsx`, `pages/Monitoring.tsx`, `components/LocationPicker.tsx` + `lib/maps-url.ts`, backend `src/routes/leads.ts` (order-prefill).

Liczby kliknięć to szacunki z kodu (nie z nagrania). „Pole” oznacza wpisanie albo świadomy wybór. Pole wypełnione z prefillu, które wystarczy zostawić, nie jest liczone.

---

## 0. Najważniejsze w 10 punktach

1. **Dziś ścieżka od szansy do zlecenia to ok. 60–75 kliknięć, 6–8 dialogów lub ekranów, 3 przejścia do innych modułów (z projektem 5), około 30 ręcznie wpisanych pól.** Te same dane wpisuje się wielokrotnie: adres obiektu w 5 miejscach, nazwę obiektu w 4, abonament w 4, liczbę kamer w 3.
2. **Plan po automatach: ok. 8–13 pól ręcznych w całym lejku i 25–35 kliknięć**, ale tylko pod warunkiem, że karta szansy staje się jedynym miejscem pracy i każdy etap ma jedną główną akcję. Jeśli bramki wejdą bez tego (Faza 1 przed Fazą 3), handlowiec dostanie same blokady, a pracy nie ubędzie.
3. KRYTYCZNE: na telefonie **kanban w ogóle nie zmienia etapu**. HTML5 drag&drop nie działa na dotyku, a kolumny Wygrane/Przegrane są ukryte (`LeadBoard.tsx:239`). Etap zmienia się tylko stepperem na karcie, przyciskami 32 px.
4. KRYTYCZNE: **zapis dialogu zawsze sprawdza bramkę** (dialog wysyła wszystkie pola, `HANDLOWY-NOWA-SZANSA.md:160`). Gdy wymagań będzie więcej, poprawka numeru telefonu na szansie w „Negocjacjach” zażąda e-maila do faktur i daty zamknięcia. To jest kara w czystej postaci.
5. KRYTYCZNE: plan zakłada „pinezka → adres + kod z geokodera”, a geokoder **nie zwraca kodu** i zapisuje brudny adres „ulica, miasto, województwo” (`maps-url.ts:253`, `LocationPicker.tsx:97-99`). Bez poprawki każda wizja to ręczny kod pocztowy i poprawianie adresu.
6. KRYTYCZNE: bramka „oferta” (≥1 oferta) bez Fazy 3 to **zablokowanie handlowca bez klucza `technical/oferty`**. Ma tylko przycisk, który kończy się 403 (`HandlowyLeadDetails.tsx:332-340`). Bramka i zakładanie oferty z karty muszą wejść razem.
7. WAŻNE: czerwone pola jako jedyny wzorzec są złe. Brak danych potrzebnych na PRZYSZŁY etap to nie błąd. Lepszy jest neutralny panel „Do etapu X brakuje…” z edycją w miejscu, paskiem postępu i jedną główną akcją. Kolor czerwony tylko po nieudanej próbie przejścia.
8. WAŻNE: przeciągnięcie o kilka etapów zsumuje braki kilku etapów, np. nowy → negocjacje to około 10 pól w jednym oknie. Kolumny poza zasięgiem trzeba pokazać już W TRAKCIE przeciągania (kłódka + liczba braków) i dać wyjście „Przesuń tylko do Kontaktu”.
9. WAŻNE: telefon wpisuje się dwa razy (prospekt na „nowy”, osoba kontaktowa na „kontakt”), kontakt na obiekcie trzeci raz (wygrana). Pierwsza osoba z pierwszej rozmowy ma od razu być encją `contacts` = decydentem, a kontakt na obiekcie domyślnie tą samą osobą.
10. Wygrana musi być **jednym arkuszem** (wybór oferty, kontakt na obiekcie, start, długość, kamery: 3–5 pól, z czego większość z oferty), a nie trzema drzwiami jak dziś: „Wygrana”, „Utwórz zlecenie” i „Akceptuj” w ofercie.

---

## 1. Ścieżka DZIŚ — krok po kroku

### 1a. Desktop

| # | Etap | Co klika handlowiec (kod) | Ekrany / dialogi | Kliknięcia | Pola ręczne | Te same dane drugi raz | Utrata kontekstu |
|---|---|---|---|---|---|---|---|
| 1 | Nowa szansa | „Nowa szansa” → NIP → czeka na lookup → „Wstaw dane” (wstawia **tylko nazwę**, `LeadDialog.tsx:217-219`) → telefon, e-mail → chipy usług → abonament → Zapisz | 1 dialog (`LeadDialog`, 92vh) | 9–11 | 4 (NIP, tel, e-mail, abonament) | adres z wykazu VAT jest pobrany, ale wyrzucony | — |
| 2 | Kontakt | stepper „Kontakt” (bez wymagań) → Kontakty „Dodaj” → imię, nazwisko, rola, telefon, e-mail → Zapisz (`HandlowyLeadDetails.tsx:1050-1181`) → „Nowa aktywność” → dialog wydarzenia (typ, data, godzina, tytuł) | formularz w kolumnie + dialog wydarzenia | 9–12 | 5 + 4 | **telefon i e-mail drugi raz** (już są w prospekcie) | — |
| 3 | Wizja | stepper „Wizja lokalna” → brak rodzaju/pinezki → **otwiera się CAŁY dialog edycji** (`HandlowyLeadDetails.tsx:193-198`) → rodzaj obiektu (Select) → pinezka (szukaj, klik w mapę albo wklej link) → Zapisz. Wizyty jako aktywności nie proponuje nic: trzeba osobno „Nowa aktywność” → typ „wizja” | 2 dialogi | 6–8 + 6 | 2 + 4 | ten sam dialog co w kroku 1 | — |
| 4 | Oferta | „Nowa oferta” → **od razu zakłada szkic i przenosi do `/technical/oferty/<nr>`** (`Oferty.tsx:337-347`) → pozycje/pakiety → „Wyślij” (`window.confirm`) → pigułka „szansa →” → stepper „Oferta” (oferta NIE przesuwa etapu: `offers.ts` nie dotyka `stage`) → edycja szansy, by przepisać abonament z oferty | edytor oferty + karta + dialog | 10–14 + pozycje | 1 (abonament z oferty, ręcznie) | **abonament drugi raz** | **1. przejście do modułu Techniczny** |
| 4p | Projekt (opcja) | Techniczny → Projekty → „Nowy projekt” → **nazwa i adres od nowa** (`Monitoring.tsx:663-693`), ObjectPicker nie pomoże, bo prospekt nie ma obiektu → „Utwórz i otwórz” = designer w **nowej karcie** (`Monitoring.tsx:395`) → projekt → „Wyceń” → **`window.prompt`: wpisz NAZWĘ pakietu** (`Monitoring.tsx:174`) → przejście na LISTĘ ofert, nie do oferty (`:185`) → odszukać ofertę → LeadPicker „Szansa” (oferta z projektu nie zna szansy) | 4 ekrany | 12–16 | 3 (nazwa, adres, nazwa pakietu) | **adres i nazwa obiektu drugi raz** | **2. i 3. przejście (Monitoring + nowa karta)** |
| 5 | Negocjacje | stepper „Negocjacje” | — | 1 | 0 | — | — |
| 6 | Wygrana | w ofercie „Akceptuj” → `confirm` → `alert` (**po cichu zakłada zlecenie**, `OfferEditor.tsx:573-578`) → baner „Oznacz szansę jako wygraną →” → karta → „Wygrana” → `LeadConvertDialog`: klient (kod pocztowy **pusty**, adres klienta = **adres obiektu** z szansy `:69-71`), obiekt (nazwa = **tytuł szansy** `:75`, adres, ZDW, OFI, kamery, instalacja, 4 checkboxy) → „Utwórz klienta i obiekt” | edytor oferty + 2 alerty + dialog z 16 polami | 10–13 | 4–6 (kod, adres płatnika, nazwa obiektu, kamery, instalacja) | **nazwa, adres obiektu, abonament: trzeci raz** | powrót z modułu technicznego |
| 7 | Zlecenie (gdy nie przez akceptację) | „Utwórz zlecenie” (wymaga klucza `orders`, którego handlowcy mieć nie powinni, ANALIZA-C) → `/orders/formularz?leadId=` → kreator 8 kroków, 7× „Dalej” → do wpisania: nazwa obiektu SAFESTAR (prefill = tytuł szansy), mail do faktur (prefill = e-mail prospekta), wystawca, kamery, długość umowy, dzierżawa (kwota + okres), numer oferty vTools (przy montażu), start montażu, start usług | 8 kroków | 12–16 | 7–10 | **nazwa, adres, kamery, abonament: czwarty raz**. Konwersja + zlecenie = drugi obiekt (A-L1) | **4. przejście (Zlecenia)** |

**Suma (desktop, z ofertą, bez projektu):** ok. 60–75 kliknięć, 6–8 dialogów lub ekranów, 3 przejścia do innych modułów, 27–35 pól ręcznych. Z projektem: +12–16 kliknięć, +2 przejścia, +3 pola.

**Wielokrotne dane (dziś):**

| Dana | Gdzie wpisywana lub poprawiana |
|---|---|
| adres obiektu | LeadDialog (pinezka), projekt monitoringu, edytor oferty (prefill), konwersja, zlecenie: **5** |
| nazwa obiektu | projekt, oferta „Obiekt”, konwersja (= tytuł), zlecenie (= tytuł): **4** |
| abonament | szansa, oferta, konwersja „ZDW”, zlecenie: **4** |
| liczba kamer | designer, konwersja, zlecenie: **3** |
| telefon/e-mail osoby | prospekt, kontakt, zlecenie (zlecający + kontakt na obiekcie, prefill): **2–3** |
| adres płatnika | pobrany z VAT przy NIP-ie i wyrzucony, potem ręcznie w konwersji: **1 zbędne** |

### 1b. Telefon (~390 px)

| Miejsce | Co się psuje | Dowód |
|---|---|---|
| Kanban | Kolumna 82vw ze swipe (dobrze), ale **przeciąganie nie działa na dotyku** (tylko HTML5 DnD, brak obsługi pointer/touch). Kolumny Wygrane/Przegrane ukryte poniżej md. Na telefonie z kanbanu nie da się zmienić etapu ani zamknąć szansy. | `LeadBoard.tsx:84-123`, `:239` |
| „+” w nagłówku kolumny | cel dotykowy ok. 18 px (`p-0.5` + ikona 14 px) | `LeadBoard.tsx:190` |
| Nagłówek karty | 5–7 przycisków (`flex-wrap`) zawija się w 2–3 rzędy. Kosz stoi tuż obok ołówka (ryzyko pomyłki). | `HandlowyLeadDetails.tsx:326-385` |
| Stepper | 5 przycisków `h-8` (32 px, poniżej 44 px), zawija się na 2 rzędy. „Wizja lokalna” i „Negocjacje” to długie etykiety. | `:460-486` |
| Kolejność bloków | Na telefonie lewa kolumna idzie pierwsza: Następny krok → Aktywności → **Oś czasu (do 100 wpisów)** → dopiero Klient i telefon. „Zadzwoń” jest kilka ekranów niżej. | `:496-650`, `:275` |
| Formularz kontaktu | telefon **bez `type="tel"`** (klawiatura QWERTY), pola `h-8` | `:1135-1145` |
| LeadDialog | długi przewijany dialog z Leafletem w środku: przewijanie i przesuwanie mapy się gryzą. Stopka nie jest przyklejona, więc „Zapisz” jest pod mapą i „Więcej szczegółów”. Błąd walidacji pojawia się na dole, bez przewinięcia do pola. | `LeadDialog.tsx:295`, `:513-530`, `:641-656` |
| Dialog konwersji | telefon bez `type=tel` (`:277-282`), kod pocztowy bez `inputMode=numeric` (`:253-258`), NIP zwykłym inputem zamiast `NIPField` (`:239-247`), **Select całej kartoteki** bez wyszukiwania (`:209-225`, tysiące pozycji) | `LeadConvertDialog.tsx` |
| Edytor oferty | sticky pasek z 5+ akcjami, pola `h-8`, `window.confirm/alert` | `OfferEditor.tsx:593-618`, `:559`, `:573-578` |
| Designer | strona desktopowa (HUD), otwierana w nowej karcie. Na telefonie praktycznie nie do użycia, i nie musi być, ale wtedy „Poproś technika o projekt” jest JEDYNĄ drogą handlowca w terenie. | `Monitoring.tsx:395` |
| Kreator zlecenia | `type=tel/email` są (dobrze), ale to 8 kroków po ok. 3 pola | `OrderIntakeForm.tsx:654,669,862,877` |
| Podpowiedzi `tip()` | na dotyku się nie pokazują. Wyjaśnienia typu „Szansa ma już zlecenie” na wyłączonym przycisku są niewidoczne. | `HandlowyLeadDetails.tsx:341-356` |

**Telefon: dziś cała ścieżka jest de facto desktopowa.** Na telefonie da się wygodnie zrobić tylko kroki 1–3, i to z bólem.

---

## 2. Ścieżka z PLANU — pola ręczne po automatach

Założone automaty (z planu i decyzji): NIP → wykaz VAT (nazwa + adres płatnika), pinezka → adres/miasto/kod (geokoder), kontakt na obiekcie = decydent, kwoty, kamery i długość z oferty.

| Etap docelowy | Wymagane wg planu | Automat / domyślne | **Ręcznie (plan dosłownie)** | **Ręcznie (z moimi poprawkami)** | Kliknięcia (z poprawkami) |
|---|---|---|---|---|---|
| nowy | klient (NIP albo osoba prywatna), tel **lub** e-mail | nazwa + adres płatnika z VAT (wymaga zapisu adresu, dziś wyrzucany). Klient z kartoteki → tel/e-mail z kartoteki. | 2 (NIP, tel) | **2** (NIP, imię + tel osoby = od razu kontakt) | 5–6 |
| kontakt | osoba kontaktowa (imię, tel/e-mail), ≥1 usługa | osoba z „nowego” = decydent, usługi chipami | 3 (imię, tel, usługa) | **1** (chip usługi) | 1–2 |
| wizja | rodzaj obiektu, pinezka, adres + miasto + kod, nazwa obiektu | adres/miasto/kod z geokodera (**dziś bez kodu i z brudnym adresem**). Nazwa podpowiedziana: „<rodzaj skrót> <ulica nr>”. Rodzaj = „Dom prywatny” dla osoby prywatnej. Pinezka: „Obiekt pod adresem firmy?” jednym tapnięciem. | 4–6 (rodzaj, pinezka, nazwa, kod, poprawka adresu) | **2** (rodzaj, pinezka). Kod tylko przy porażce geokodera, nazwa tylko zatwierdzana. | 4–5 |
| oferta | ≥1 oferta | oferta zakładana z karty sama przesuwa etap | 0 (+ zrobienie oferty) | **0** | 1 („Zrób ofertę”) + pozycje |
| negocjacje | adres płatnika, e-mail do faktur, przewidywane zamknięcie | adres płatnika z VAT (osoba prywatna: = adres obiektu). E-mail do faktur = e-mail decydenta (do zatwierdzenia). Zamknięcie domyślnie dziś + 30 dni. | 2–3 | **0–1** (zatwierdzenie e-maila) | 1–2 |
| wygrany | zaakceptowana oferta / „bez oferty”, kontakt na obiekcie, start, długość umowy, liczba kamer | kontakt = decydent (wybór domyślny). Długość, kamery i abonament z oferty. Kamery tylko gdy usługa „kamery”. | 5 | **2** (wybór oferty, data startu) | 3–4 |
| zlecenie | — | prefill oferta > projekt > szansa | (dziś 7–10) | **0–3** (wystawca, vTools przy montażu, start montażu) | 2–4 |
| **SUMA** | | | **16–19** | **7–11** | **ok. 20–30 + pozycje oferty** |

Wniosek: plan zmniejsza liczbę wpisywanych pól z ok. 30 do 8–11 tylko wtedy, gdy automaty z kolumny 3 rzeczywiście istnieją. Bez nich (dosłowny plan) wychodzi 16–19 pól ręcznych **plus** bramki, czyli handlowiec wpisuje mniej niż dziś, ale wcześniej i pod przymusem. To da się sprzedać zespołowi tylko wtedy, gdy na końcu nie ma już drugiego formularza (konwersja + kreator zlecenia).

---

## 3. Zarzuty wobec planu

### KRYTYCZNE

**K1. Bramka liczona przy KAŻDYM zapisie dialogu = kara za poprawianie danych.**
Dialog szansy wysyła wszystkie pola, więc backend przy każdym zapisie z dialogu sprawdza wymagania etapu (`HANDLOWY-NOWA-SZANSA.md:160`; `LeadDialog.tsx:253-277` buduje pełny payload). Dziś dotyczy to dwóch pól lokalizacji. Po planie handlowiec, który na szansie w „Negocjacjach” chce tylko poprawić numer telefonu, dostanie odmowę z powodu braku e-maila do faktur.
→ Bramka sprawdza się **wyłącznie przy zmianie etapu**. Zapis innych pól ma zawsze przechodzić (braki pokazuje panel). Decyzja „uzupełniać przy najbliższej edycji” = panel to podpowiada, nie wymusza. Doprecyzować w planie (Faza 1), zanim ktoś skopiuje dzisiejszy wzorzec.

**K2. Telefon: kanban nie zmienia etapu, więc bramka żyje tylko w stepperze.**
`LeadBoard.tsx:84-123` (HTML5 DnD bez touch), `:239` (zamknięte kolumny `hidden md:flex`). Handlowiec w terenie zmienia etap wyłącznie stepperem 32 px (`HandlowyLeadDetails.tsx:475`). Jeśli wtedy otworzy się pełny dialog (dziś `:193-198`), to na 390 px jest to przewijany formularz z mapą.
→ Na telefonie: dolny pasek z przyciskiem etapu, który otwiera arkusz od dołu z samymi brakami (patrz §4). Na kanbanie mobilnym długie przytrzymanie karty otwiera menu „Przenieś do…”, tak jak w kalendarzu (pamięć calendar-module: long-press 500 ms → „Przenieś…”).

**K3. Geokoder nie daje tego, co plan od niego bierze.**
`reverseGeocode` zwraca `{street, city, display}`, gdzie display = „ulica, miasto, województwo”. Kodu pocztowego brak, choć Nominatim ma `address.postcode` (`maps-url.ts:227-253`). `LocationPicker` oddaje `display` jako adres (`LocationPicker.tsx:97-99`), więc w `leads.address` ląduje „ul. Aluzyjna 25, Warszawa, mazowieckie”, a miasto drugi raz w `city`. Ten adres idzie potem do konwersji i zlecenia.
→ (a) `reverseGeocode` zwraca `postcode` i czystą ulicę; (b) szansa zapisuje ulicę bez miasta i województwa; (c) kod jest wymagany, ale pytamy o niego **tylko wtedy, gdy geokoder go nie znalazł** (pole w panelu braków, `inputMode="numeric"`, maska `00-000`). Bez tego wymaganie „adres + miasto + kod” to 2–3 ręczne pola przy każdej wizji.

**K4. Bramka „oferta” przed drogą do oferty z karty = handlowiec utknie.**
Dziś „Nowa oferta” nie sprawdza uprawnienia i kończy się 403 (`HandlowyLeadDetails.tsx:332-340`; audyt P2-7). Plan stawia bramki w Fazie 1, a zakładanie oferty z karty pod `handlowy/leady` dopiero w Fazie 3. Przez ten czas handlowiec bez `technical/oferty` nie przejdzie na „Ofertę” w ogóle. Decyzja właściciela brzmi „nie utknie”.
→ Bramka „≥1 oferta” wchodzi razem z Fazą 3 (albo do tego czasu jest miękka). Kolejność faz zmienić: Faza 1 = dane i panel braków, bramki twarde dla etapów, których dane da się uzupełnić na karcie. Bramka „oferta” i „wygrany” dopiero razem z drogą z karty.

**K5. Wygrana nadal ma troje drzwi.**
„Wygrana” (konwersja, `:357-367`), „Utwórz zlecenie” (`:346-355`) i „Akceptuj” w ofercie, które po cichu zakłada zlecenie (`OfferEditor.tsx:567-583`). Plan scala konwersję ze zleceniem (Faza 2), ale nie mówi, co dzieje się z „Akceptuj” w edytorze oferty ani z przyciskiem „Utwórz zlecenie”.
→ Jedne drzwi: **„Wygrana — utwórz zlecenie”** na karcie szansy (główna akcja etapu Negocjacje). Wybór zaakceptowanej oferty odbywa się TAM. „Akceptuj” w edytorze oferty z `leadId` prowadzi do tego samego arkusza na karcie szansy, zamiast osobnego `confirm` + `alert`. Pozostałe przyciski znikają, gdy szansa ma zlecenie.

**K6. Wymagania stałe zamiast zależnych od usług i typu klienta.**
„Liczba kamer” i „długość umowy” na wygranej, gdy usługą jest tylko SSWiN albo OFI. „Adres płatnika z wykazu VAT” i „e-mail do faktur” dla osoby prywatnej, która nie ma VAT, a często nie ma e-maila. Twarda bramka bez wyjątków (decyzja) przy wymaganiach niepasujących do przypadku to gwarantowane obejścia: „0 kamer”, „brak@brak.pl”.
→ `leadReadiness` liczy wymagania z `services` i `private_person`: kamery tylko przy `kamery`; płatnik osoby prywatnej = adres obiektu (domyślnie, z checkboxem „inny”); e-mail do faktur z opcją „faktura papierowa / bez e-maila”. To nie są zwolnienia, tylko poprawne wymagania.

### WAŻNE

**W1. Przeciągnięcie o kilka etapów.** Plan liczy braki dla etapu DOCELOWEGO (słusznie), ale nie mówi, co zobaczy handlowiec. Nowy → negocjacje to suma kontakt + wizja + negocjacje, czyli ok. 10 pól (osoba, usługa, rodzaj, pinezka, nazwa, kod, płatnik, e-mail, zamknięcie). Dziś jest to pełny dialog (`HandlowyLeady.tsx:335-342`).
→ (a) **W trakcie przeciągania** kolumny osiągalne podświetlają się, a nieosiągalne mają kłódkę i „brakuje 6”. `LeadBoard` ma już stan `dragged`/`isTarget` (`:79`, `:140`), wystarczy dołożyć `readiness`. (b) Upuszczenie na zablokowaną kolumnę otwiera arkusz braków pogrupowany per etap i drugi przycisk „Przesuń do Kontaktu” (najdalszy spełniony etap). (c) Nigdy nie cofać karty bez słowa (dziś przy 400 karta „odskakuje” z czerwonym napisem na górze listy, `:360-362`).

**W2. „Pola na czerwono” to zły domyślny wzorzec.** Czerwień oznacza błąd, a brak danych potrzebnych na przyszły etap błędem nie jest. Do tego dziś czerwony jest już zajęty przez „Brak następnej aktywności” (`HandlowyLeadDetails.tsx:516-529`, `LeadBoard.tsx:413-420`). Dwa czerwone komunikaty o różnej wadze to szum.
→ Panel „Co dalej” (§4) z neutralną listą „Do etapu Oferta brakuje 2” i edycją w miejscu, pasek kompletności, jedna główna akcja. Kolor czerwony **tylko** w arkuszu po nieudanej próbie przejścia i tylko przy polach, które blokują. Porównanie wariantów:

| Wariant | Plusy | Minusy | Werdykt |
|---|---|---|---|
| Czerwone pola w pełnym dialogu (dziś, plan) | proste | kara, szukanie pól w długim formularzu, mapa w dialogu na telefonie | nie |
| Pasek kompletności sam w sobie | motywuje | nie mówi, CO wpisać | jako dodatek |
| Checklista z edycją inline | 1 pole = 1 tapnięcie, kontekst etapu | wymaga mini-edytorów per typ pola | **tak (rdzeń)** |
| Panel „co dalej” + jedna główna akcja | prowadzi, mniej przycisków | trzeba zaprojektować akcję per etap | **tak (rdzeń)** |

**W3. Nazwy etapów a ich wymagania.** „Wizja lokalna” wymaga danych obiektu, a nie odbytej wizji (protokół z wizji nigdy nie jest bramką, DECYZJE). Handlowiec, który wycenia z telefonu po zdjęciach, musi „przejść przez Wizję”, której nie było, więc etap kłamie.
→ Etykieta „Obiekt” albo „Wizja / obiekt”, z podpowiedzią „Ustalony obiekt: adres, pinezka, rodzaj”. Akcje nazwane czasownikami: „Umów wizję”, „Zrób ofertę”, „Poproś technika o projekt”, „Wygrana — utwórz zlecenie”. Nie „Konwertuj”, nie „Zmień etap”.

**W4. Telefon i osoba wpisywane dwa lub trzy razy.** Plan: telefon na „nowy” (prospekt), osoba z telefonem na „kontakt”, kontakt na obiekcie na „wygrany”. W praktyce to ta sama osoba.
→ Na „nowy” pytamy „Z kim rozmawiasz: imię, telefon”, co od razu tworzy `contacts` (decydent). Na „kontakt” zostaje tylko usługa. Na „wygrany” kontakt na obiekcie jest domyślnie decydentem: radio „ta sama osoba / inna” (1 tapnięcie). Formularz kontaktu wymaga dziś nazwiska (`HandlowyLeadDetails.tsx:1071`), a w praktyce handlowiec zna „Pan Marek”. Wymagać jednego z: imię/nazwisko.

**W5. Nazwa obiektu jako twarde pole na „wizji”.** Handlowiec nie zna konwencji „nazwa w SAFESTAR”. Dziś wszędzie domyślnie wchodzi tytuł szansy („Firma X — Wspólnota mieszkaniowa”, `LeadConvertDialog.tsx:75`, `leads.ts:1607`), który ktoś potem poprawia.
→ Podpowiedź zbudowana z danych: „WM Aluzyjna 25” (rodzaj + ulica + nr z geokodera), widoczna w panelu jako wypełniona. Wymóg spełnia zatwierdzenie (✓), a nie przepisywanie.

**W6. Oferta z projektu i oferta „Nowa” muszą wracać na kartę.** Dziś: oferta ze szansy przenosi do innego modułu, a powrót jest przez pigułkę „szansa →” (`OfferEditor.tsx:602-606`). Wycena z projektu przenosi na LISTĘ ofert (`Monitoring.tsx:185`), pakiet wybiera się wpisując nazwę w `window.prompt` (`:174`), a oferta z projektu nie zna szansy.
→ Plan (Faza 3) to przewiduje, ale bez szczegółu UX. Wymagać: (a) edytor oferty otwarty z karty ma okruszek „← Szansa: WM Aluzyjna 25” zamiast „Lista ofert” (`OfferEditor.tsx:594-596`); (b) po „Wyślij” jest pytanie „Wrócić do szansy i zaplanować telefon za 3 dni?”; (c) wybór pakietu przez Select, nigdy `prompt`.

**W7. Cofnięcie etapu: plan milczy.**
→ Cofnięcie zawsze bez bramki i bez dialogu, z wpisem na osi czasu. Wyjątki z wyjaśnieniem w treści (nie w `tip`): z „wygrany” ze zleceniem — nie da się (link do zlecenia); z „oferta”, gdy są oferty, można (oferty zostają). Przegrana → „Wznów” wraca na etap sprzed zamknięcia (trzeba go zapamiętać), a nie na „nowy”.

**W8. Stany puste i przyciski wyłączone na telefonie.** „Projekt dostępny dopiero po komplecie”: wyłączony przycisk z `tip()` na dotyku nic nie mówi (patrz `:341-356`).
→ Wyłączona akcja zawsze z tekstem obok: „Projekt — najpierw pinezka i rodzaj obiektu [Uzupełnij]”. Stany puste z akcją, nie z diagnozą: zamiast „Brak ofert powiązanych z tą szansą” (`:811-814`) → „Brak ofert. [Zrób ofertę] [Poproś technika o projekt]”.

**W9. Komunikaty błędów.** Dziś jest jeden sklejony napis na dole dialogu (`LeadDialog.tsx:222-239`, `:641-645`; konwersja `:105-116` skleja „problems.join(' ')”).
→ Komunikat przy polu, przewinięcie i fokus na pierwsze pole, nagłówek arkusza „Do Negocjacji brakuje 2 rzeczy” plus powód biznesowy przy polu („potrzebne do faktury”, „trafi do zlecenia”). Komunikat backendu (400) zwraca **klucze pól**, nie tylko zdanie, żeby front mógł podświetlić konkretne pola.

**W10. Kolejność bloków na telefonie.** Bez zmiany układu panel braków wyląduje pod osią czasu albo nad nią w lewej kolumnie, a Klient/telefon dalej będzie na dole (`HandlowyLeadDetails.tsx:496-650`).
→ Na telefonie: nagłówek → panel „Co dalej” → Następny krok → Klient + kontakty → Oferty → Obiekt → oś czasu zwinięta (Section z `summary`).

### DROBNE

- D1. Kontakt: telefon bez `type="tel"`/`inputMode` (`HandlowyLeadDetails.tsx:1139-1144`); konwersja: telefon (`LeadConvertDialog.tsx:277-282`), kod (`:253-258`) — `inputMode="numeric"`, `autoComplete="postal-code"`.
- D2. „Wstaw dane” z wykazu VAT wstawia tylko nazwę (`LeadDialog.tsx:217-219`). Adres płatnika jest już w `CompanyData` (`lib/api.ts:1144-1158`), wystarczy go zapisać. Plan to przewiduje (Faza 1), ale bez drugiego kliknięcia: zapis ma się dziać przy „Wstaw dane” albo automatycznie przy znalezieniu.
- D3. Natywne `window.confirm`/`alert`/`prompt`: usunięcie szansy (`HandlowyLeadDetails.tsx:241`), Wyślij/Akceptuj/Odrzuć (`OfferEditor.tsx:559,573,578`), wybór pakietu (`Monitoring.tsx:174`). Zastąpić `AlertDialog` (`components/ui/alert-dialog.tsx`).
- D4. Cele dotykowe: stepper `h-8` (`:475`), „+” w kolumnie ok. 18 px (`LeadBoard.tsx:190`), „Zrobione/Przełóż” `h-7` (`ActivityList.tsx:253,278`), ikony gwiazdki w kontaktach `p-1` (`HandlowyLeadDetails.tsx:1034`). Na `<md` minimum 40–44 px.
- D5. Kosz obok ołówka bez odstępu w nagłówku (`:379-384`). Na telefonie przenieść do menu „⋯”.
- D6. Konwersja: Select całej kartoteki (`LeadConvertDialog.tsx:209-225`). Po scaleniu ze zleceniem zniknie, ale gdyby został — `ContractorPicker`.
- D7. Abonament na karcie (`:736-739`) nie odróżnia „szacunek handlowca” od „z oferty”. Po planie: etykieta „z oferty OF/112 v2” i blokada ręcznej edycji, gdy jest zaakceptowana oferta (inaczej dwie prawdy).
- D8. Etykieta przycisku konwersji „Utwórz klienta i obiekt” (`LeadConvertDialog.tsx:421`) — język kartoteki, nie sprzedaży. W nowym arkuszu: „Wygrana — utwórz zlecenie”.

---

## 4. Projekt karty szansy pod pipeline

### 4.1 Zasady

1. **Jedna główna akcja na etap** (wypełniony przycisk), reszta jako drugorzędne albo w „⋯”. Akcja wykonuje pracę, a etap przesuwa się jako jej skutek albo jednym tapnięciem po niej.
2. **Panel „Co dalej”** pod stepperem: lista braków do NASTĘPNEGO etapu z edycją w miejscu (1 pole = 1 wiersz), pasek kompletności, główna akcja. Gdy braków brak: „Gotowe do etapu X → [Przejdź]” albo od razu główna akcja.
3. **Stepper z informacją**: ✓ etapy przebyte, ● bieżący, ○ następne. Przy zablokowanym kłódka i liczba braków („Negocjacje · 3”). Klik w zablokowany otwiera ten sam panel/arkusz z brakami do TEGO etapu.
4. **Bramka tylko przy zmianie etapu** (K1). Edycje pól zawsze zapisują się od razu (autosave na blur jak w edytorze oferty, `OfferEditor.tsx:691`).
5. Wszystko, co powstaje z szansy (projekt, oferty, zlecenie), **widać i otwiera się z karty**, a powrót zawsze prowadzi na kartę.

### 4.2 Główna akcja per etap

| Etap | Główna akcja | Drugorzędne | Co robi główna akcja |
|---|---|---|---|
| Nowy | **Zadzwoń** (tel: decydenta) → po rozmowie „Jak poszło?” | Zaplanuj kontakt, Przegrana | po wyniku proponuje „→ Kontakt” + następny krok (audyt P1-2) |
| Kontakt | **Umów wizję** | Zrób ofertę (gdy dane obiektu są), Zaplanuj telefon | `CalendarEventDialog` z typem `wizja`, `leadId` i adresem w prefillu. Brakującą pinezkę dopytuje panel. Etap → „Obiekt/Wizja” po zapisie (gdy komplet). |
| Obiekt / Wizja | **Zrób ofertę** | Poproś technika o projekt, Projekt (sam), Umów wizję | zakłada ofertę z karty (Faza 3) w edytorze z okruszkiem „← Szansa”. Etap → Oferta automatycznie. |
| Oferta | **Zaplanuj telefon w sprawie oferty** (domyślnie za 3 dni) | Nowy wariant, Wyślij (gdy szkic) | gdy jest szkic niewysłany: główna akcja = **Wyślij ofertę** |
| Negocjacje | **Wygrana — utwórz zlecenie** | Nowy wariant, Przegrana | arkusz wygranej (§4.5) |
| Wygrany | **Otwórz zlecenie** | — | link do zlecenia |
| Przegrany | **Wznów** | — | powrót na etap sprzed zamknięcia |

### 4.3 Desktop (≥ lg)

```
← Szanse sprzedaży                                                       [⋯ Edytuj · Przekaż · Usuń]
WM Aluzyjna 25 ✎                                  [Obiekt/Wizja]  [⚠ Wymaga uwagi]
Wspólnota Mieszkaniowa Aluzyjna 25 · NIP 525-000-00-00 · opiekun: Jan Kowalski

 ✓ Nowy ── ✓ Kontakt ── ● Obiekt/Wizja ── ○ Oferta ── ○ Negocjacje 🔒3 ── ○ Wygrana 🔒5
┌─ Co dalej ───────────────────────────────────────────────────── 7/9 ▓▓▓▓▓▓▓░░ ─┐
│ Do etapu „Oferta” brakuje 2 rzeczy                                               │
│  ○ Nazwa obiektu    [ WM Aluzyjna 25            ] ← podpowiedź z adresu   [✓]    │
│  ○ Kod pocztowy     [ 02-___ ]   geokoder nie znalazł kodu dla tej pinezki        │
│                                                                                   │
│  [ ▶ Zrób ofertę ]     Poproś technika o projekt  ·  Projekt (sam)  ·  Umów wizję │
└───────────────────────────────────────────────────────────────────────────────────┘
┌─ Następny krok ──────────────────────────┐  ┌─ Klient ─────────────────────────────┐
│ 📞 Telefon: Anna Nowak · jutro 10:00      │  │ WM Aluzyjna 25 · NIP 525…            │
│                     [Zrobione] [Przełóż]  │  │ Płatnik: ul. Aluzyjna 25, 02-xxx W-wa│
└───────────────────────────────────────────┘  │   (z wykazu VAT)                      │
┌─ Aktywności ─────────────────────────────┐  │ Anna Nowak — zarządca ★ decydent      │
│ …                                         │  │ [📞 Zadzwoń] [✉]                      │
└───────────────────────────────────────────┘  ├─ Oferty i projekt ────────────────────┤
┌─ Oś czasu (zwinięta, 12) ────────────────┐  │ Projekt PRJ-41 · 8 kamer [Designer ↗] │
└───────────────────────────────────────────┘  │ OF/2026/112 v2 · 8 kam · dzierż.       │
                                               │   1 240 zł/mies.            [Wysłana]  │
                                               │ OF/2026/113 v1 · 6 kam · zakup         │
                                               │   980 zł/mies.              [Szkic]    │
                                               │ [+ Wariant] [Wycena z projektu]        │
                                               ├─ Obiekt ──────────────────────────────┤
                                               │ Wspólnota mieszk. · ul. Aluzyjna 25   │
                                               │ [mini-mapa MapPreviewCard]  12 km     │
                                               ├─ Wartość ─────────────────────────────┤
                                               │ Abonament 1 240 zł/mies. (z OF/112 v2) │
                                               │ Zamknięcie: 26.12 (domyślnie +30 dni) │
                                               └───────────────────────────────────────┘
```

### 4.4 Telefon (390 px)

```
┌──────────────────────────────────────┐
│ ←  WM Aluzyjna 25              [⋯]   │
│ [Obiekt/Wizja]  Jan K. · NIP 525…    │
│ ✓ ✓ ● ○ ○🔒 ○🔒   Obiekt/Wizja ▾      │  ← kropki etapów, tap = lista etapów (arkusz)
├──────────────────────────────────────┤
│ CO DALEJ                      7/9    │
│ Do „Oferty” brakuje 2:               │
│ ┌──────────────────────────────────┐ │
│ │ Nazwa obiektu                    │ │
│ │ [WM Aluzyjna 25          ] [✓]   │ │  ← pola h-11, kod: inputMode=numeric
│ │ Kod pocztowy                     │ │
│ │ [02-___]                         │ │
│ └──────────────────────────────────┘ │
├──────────────────────────────────────┤
│ Następny krok: 📞 jutro 10:00        │
│ Anna Nowak — zarządca  [📞] [✉]      │
├──────────────────────────────────────┤
│ Oferty (2) · Projekt  ›              │  ← Section zwinięta z summary
│ Obiekt  ›   Wartość  ›   Oś czasu ›  │
│                                      │
├──────────────────────────────────────┤  ← fixed bottom bar (wzorzec AdminCompany.tsx:877)
│ [📞 Zadzwoń] [📅 Zaplanuj] [▶ Zrób ofertę]│
└──────────────────────────────────────┘
```

Tap w kropki etapów albo w zablokowany etap otwiera arkusz od dołu (Dialog przyklejony do dołu na `<md`):

```
┌──────────────────────────────────────┐
│ Przenieś do „Negocjacji”             │
│ Brakuje 3 rzeczy:                    │
│ ● Kod pocztowy obiektu   [02-___]    │  ← czerwone dopiero tutaj
│ ● E-mail do faktur                   │
│   ◉ anna.nowak@wm-aluzyjna.pl (decydent)│
│   ○ inny [            ]  ○ papierowa │
│ ● Oferta — brak oferty [Zrób ofertę] │
│ ──────────────────────────────────── │
│ [ Zapisz i przenieś ]  (aktywne po komplecie)│
│ Przenieś tylko do „Obiekt/Wizja” ›   │  ← najdalszy spełniony
└──────────────────────────────────────┘
```

### 4.5 Arkusz „Wygrana — utwórz zlecenie”

```
┌─ Wygrana — utwórz zlecenie ──────────────────────────────┐
│ Która oferta została przyjęta?                            │
│  ◉ OF/2026/112 v2 · 8 kamer · dzierżawa 36 mies. · 1 240 zł│
│  ○ OF/2026/113 v1 · 6 kamer · zakup · 980 zł              │
│  ○ Bez oferty — wpiszę kwotę [      ] zł/mies.             │
│                                                            │
│ Kontakt na obiekcie   ◉ Anna Nowak (decydent)  ○ inna osoba│
│ Start usług           [ 15.12.2026 ]                       │
│ Długość umowy         36 mies. (z oferty)  ✎               │
│ Liczba kamer          8 (z oferty)  ✎   ← tylko przy usłudze kamery │
│                                                            │
│ Pozostałe oferty zostaną oznaczone jako „nieaktualne”.     │
│            [Anuluj]   [ Wygrana — utwórz zlecenie ]        │
└────────────────────────────────────────────────────────────┘
```

Po zapisie: w zależności od decyzji właściciela (otwarte pytanie 2) albo zlecenie powstaje od razu i karta pokazuje „Zlecenie ZL/… [Otwórz]”, albo otwiera się kreator zlecenia z prefillem. W tym drugim wariancie kreator **pomija kroki w całości wypełnione** i startuje od pierwszego z brakami (dziś 7× „Dalej” przez wypełnione kroki). Zalecam: zlecenie od razu, a w kreatorze tylko pola, których szansa nie zna (wystawca, vTools, start montażu), w jednym kroku „Uzupełnij zlecenie”.

### 4.6 Gdzie żyją warianty oferty i projekt

- Jedna sekcja na karcie **„Oferty i projekt”**: projekt (0–1, link do designera w nowej karcie, status „u technika”, gdy zlecony), pod nim lista ofert (numer, wersja, kluczowe parametry: kamery, dzierżawa/zakup, abonament, status). Na wygranej gwiazdka oznacza zaakceptowaną.
- „+ Wariant” = nowa oferta z tej szansy (prefill jak dziś + opcja „skopiuj pozycje z OF/112”). „Wycena z projektu” = `from-monitoring` z `leadId`, z wyborem pakietu w Select.
- „Poproś technika o projekt” = zadanie w kalendarzu technicznym z linkiem do szansy. Na karcie stan „Projekt zlecony: Tomek, termin 28.11” zamiast pustego miejsca.

### 4.7 Komponenty do reużycia

| Potrzeba | Istniejący komponent / wzorzec |
|---|---|
| sekcje zwijane z podsumowaniem | `Section` (`components/ui/section.tsx`) — summary/open/onToggle |
| pigułki etapów, statusów, braków | `pillClass`, `stagePillClass` (`lib/calendar-labels`, `lib/sales-labels`) |
| pole NIP + wykaz VAT | `NIPField` (+ zapis adresu z `CompanyData`) |
| pinezka + adres | `LocationPicker` (rozszerzyć o postcode / czystą ulicę), `MapPreviewCard` do podglądu |
| wybór osoby / szansy / obiektu / kontrahenta | `ContactPicker`, `LeadPicker`, `ObjectPicker`, `ContractorPicker` (zamiast Select całej kartoteki) |
| aktywność z prefillem typu | `CalendarEventDialog` z `SALES_CALENDAR` + `prefill` (dołożyć `type`, `address`) |
| następny krok, „Zrobione/Przełóż” | `ActivityList` |
| przyklejony dolny pasek | wzorzec `fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 backdrop-blur lg:left-64` (`AdminCompany.tsx:877`) |
| potwierdzenia | `AlertDialog` zamiast `window.confirm/alert/prompt` |
| stany puste z akcją | `EmptyState` (`components/analytics`) |
| autosave pola na blur | idiom z `OfferEditor.tsx:686-692` |
| logika braków | `leadReadiness` (plan) obok `leadMissingLocation` w `lib/sales-labels.ts:234` |
| menu „Przenieś do…” na dotyku | idiom long-press z kalendarza (pamięć calendar-module) |

---

## 5. Lista automatyzacji pól (zamiast wymagać)

| Pole | Skąd automatycznie / domyślnie | Kiedy pytać ręcznie | Stan dziś |
|---|---|---|---|
| nazwa klienta | wykaz VAT po NIP-ie (automatycznie przy trafieniu, bez „Wstaw dane”) | VAT niedostępny (502), osoba prywatna | ręcznie „Wstaw dane” (`LeadDialog.tsx:217`) |
| adres płatnika (ulica, kod, miasto) | wykaz VAT (`CompanyData.address/postalCode/city`); osoba prywatna = adres obiektu | brak w VAT | pobierany i wyrzucany |
| klient z kartoteki | `nip-check` → podpięcie | — | jest |
| telefon/e-mail klienta z kartoteki | kontakty kontrahenta | nowy klient | częściowo |
| osoba kontaktowa (decydent) | osoba z pierwszego formularza („Z kim rozmawiasz”) | — | osobny formularz |
| nazwisko kontaktu | niewymagane, gdy jest imię | — | wymagane (`:1071`) |
| rodzaj obiektu | „Dom prywatny” dla osoby prywatnej; ostatnio używany rodzaj u tego handlowca jako pierwszy na liście | zawsze potwierdzić | ręcznie |
| pinezka | „Obiekt pod adresem płatnika?” → geokodowanie adresu z VAT jednym tapnięciem; wklejenie linku Google Maps (parser jest) | inny adres | ręcznie (mapa / link) |
| adres obiektu, miasto | reverse-geocode z pinezki (czysta ulica, bez województwa) | geokoder pusty | brudny adres (`maps-url.ts:253`) |
| kod pocztowy obiektu | `address.postcode` z Nominatim | brak kodu w odpowiedzi | nie istnieje |
| nazwa obiektu | „<skrót rodzaju> <ulica nr>” do zatwierdzenia | — | = tytuł szansy |
| tytuł szansy | = nazwa obiektu (jedno pole zamiast dwóch) | — | „klient — rodzaj” |
| usługi | chipy; z oferty po jej utworzeniu (synchronizacja) | — | chipy |
| abonament / wdrożenie | z ostatniej wysłanej (potem zaakceptowanej) oferty | brak oferty | ręcznie, rozjeżdża się z ofertą |
| etap „oferta” | automatycznie przy utworzeniu oferty z karty | — | ręcznie stepperem |
| przewidywane zamknięcie | dziś + 30 dni przy wejściu na Negocjacje (edytowalne) | — | ręcznie, puste |
| e-mail do faktur | e-mail decydenta / kontrahenta; opcja „papierowa” | inny | ręcznie w zleceniu |
| kontakt na obiekcie | = decydent (radio) | inna osoba | ręcznie w zleceniu (prefill = kontakt) |
| liczba kamer | z oferty (pozycje kamer) albo z projektu | brak oferty i projektu; tylko przy usłudze „kamery” | ręcznie 2–3× |
| długość umowy | z oferty (okres) — **uwaga**: dziś akceptacja bierze okres dzierżawy (A/B, Faza 0) | „bez oferty” | ręcznie w zleceniu |
| start usług | domyślnie 1. dzień następnego miesiąca albo data z oferty | zawsze potwierdzić | ręcznie |
| wystawca faktury | ostatnio użyty / spółka z oferty | — | domyślnie pierwszy z listy |
| następny krok po zmianie etapu | dialog aktywności z typem per etap (wizja → `wizja`, oferta → telefon za 3 dni) | — | brak (audyt P3-2) |

---

## 6. Rekomendowane zmiany w planie (do naniesienia przez orkiestratora / właściciela)

1. **Zasada:** dopisać „bramka sprawdza się wyłącznie przy zmianie etapu; zapis pól nigdy nie jest blokowany” (K1).
2. **Faza 1:** do `reverseGeocode` dodać kod pocztowy i czystą ulicę (K3). Zapis adresu z wykazu VAT bez drugiego kliknięcia (D2). Osoba z pierwszej rozmowy staje się `contacts` (W4). Wymagania zależne od usług i osoby prywatnej (K6). Odpowiedź 400 z kluczami pól (W9).
3. **Kolejność:** bramki „oferta” i „wygrany” wchodzą dopiero razem z Fazą 3 (oferta z karty) i Fazą 2 (jeden arkusz wygranej) (K4, K5).
4. **UI w Fazie 1, nie później:** panel „Co dalej” z edycją w miejscu, stepper z kłódkami i licznikami, arkusz braków z „przesuń do najdalszego spełnionego”, podświetlanie osiągalnych kolumn w trakcie przeciągania (W1, W2). Mobile: dolny pasek, menu „Przenieś do…” na long-press (K2).
5. **Nazwa etapu** „Wizja” → „Obiekt / wizja” (W3). Akcje jako czasowniki.
6. **Cofnięcie i wznowienie** opisać w planie (W7).
7. **Pytanie do właściciela (nowe):** czy „przewidywane zamknięcie” ma być twarde na Negocjacjach, czy wystarczy domyślne +30 dni (to pole czysto raportowe, a twarde wymaganie rodzi daty wpisywane byle jakie).
