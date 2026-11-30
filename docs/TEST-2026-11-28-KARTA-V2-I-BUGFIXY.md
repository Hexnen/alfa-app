# Test karty szansy v2 i bugfixów ofert/katalogu po 1.26.2 (2026-11-28)

Niezależny tester-adwersarz (tylko klikanie, API na kopii i czytanie kodu, bez zmian w aplikacji). Stan: `master` @ b053165 + niezacommitowane bugfixy (karta szansy pkt 1–8, oferty O11/R7/„potwierdź cenę”/mapa zasiewu/H1/H2/H-d/komunikaty).

## Środowisko
- Kopia `scratchpad/lead-fix3/db` → `scratchpad/tester-3/db/alfa.db` (przez `backup()`). W kopii: `cma_mail_settings` import/wysyłka/podjazdy = 0, hasło NULL; `push_subscriptions` puste; backend uruchomiony z pustymi `VAPID_*` (repo ma `.env` z kluczami VAPID — bez nadpisania push byłby aktywny), `/api/technik/push/config` → `enabled:false`. Kopie zapasowe backendu (zasiew katalogu) w `scratchpad/tester-3/db/backups` — poza repo.
- Backend `ALFA_DB_PATH=<kopia> PORT=4067`, Node 22, ubity po PID na końcu. Front dev :4000 przez Playwright z `/api` przekierowanym na 4067. Konta: sesje `t2*` z kopii (admin 2, właściciel 308 = handlowiec 97, obcy 309, podgląd 310) + dosiane `t3magview…` (magazyn/usługi/oferty: view) i `t3oferty…` (oferty: edit, magazyn: view).
- Katalog startowy zasiany w kopii z `/api/admin/catalog-seed/apply` (45 towarów, 13 usług, 10 pakietów).
- Skrypty i zrzuty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/tester-3/` (`f*.cjs` lejek, `g1` przegrana, `h*` historia, `l1` układ, `p1` uprawnienia, `c1` kompletność testidów, `d*` odporność, `o*` nowa oferta, `b1`/`pk` katalog i pakiety; zrzuty `*.png`).

## Błędy

Każdy odtworzony; hipotezy osobno na końcu.

### T1 (wysoka). „Lista ofert” kasuje nową ofertę z wpisanym własnym opisem
- Kroki: `/technical/oferty` → „Nowa oferta” → „Opisy na ofercie” → „Własny opis” (oferta dostaje numer OF/2026/11/008) → wpisać tekst („Gwarancja 36 miesięcy…”) → „Lista ofert”.
- Skutek: oferta (status szkic, 0 sekcji, 4 bloki opisu, w tym wpisany) zostaje usunięta bez pytania. Pigułka w edytorze obiecuje „numer nada się przy dodaniu pierwszej sekcji lub **opisu**”, więc opis jest dla użytkownika treścią. To samo przy „sekcja → usuń sekcję → dopisz opis → Lista ofert”. (Skrypt `o2.cjs`, stan bazy przed/po: `c 10 → 9`).
- Miejsce: `frontend/src/pages/Oferty.tsx:651` — warunek `d.sections.length === 0` nie patrzy na `d.texts` (ani na uwagi/nagłówek po utworzeniu).
- Naprawa: kasować tylko, gdy brak sekcji **i** brak bloków opisu innych niż domyślne (porównać z `is_default` biblioteki albo liczyć bloki dodane w tej wizycie) **i** puste `notes`; najlepiej zapytać „Oferta nie ma pozycji — usunąć ją?”.

### T2 (średnia). Pusta oferta z numerem zostaje w bazie przy każdym wyjściu innym niż „Lista ofert”
- Kroki: „Nowa oferta” → „Pusta sekcja” (numer OF/2026/11/010) → „Usuń sekcję” → przejście bokiem menu do Magazynu. Osobno: „Nowa oferta” → sekcja → **odświeżenie** (adres przechodzi na `/of202611011`) → usunąć sekcję → „Lista ofert”.
- Skutek: w obu przypadkach zostaje pusty szkic z numerem (OF/2026/11/010, /011 w kopii). Po odświeżeniu `createdHere` (ref) jest zgubione, więc nawet „Lista ofert” nie sprząta. Wstecz przeglądarki i zamknięcie karty — ten sam mechanizm (sprzątanie tylko w `backToList`). Numeracja po serii utworzeń i usunięć ma luki (008 usunięta → następna 009; świadomie, R6).
- Miejsce: `Oferty.tsx:330-336` (stan „utworzona w tej wizycie” tylko w `useRef`), `:647-657`.
- Naprawa: albo nie zakładać oferty przy pierwszej sekcji, dopóki nie ma pozycji, albo trzymać „utworzona w tej wizycie” w `sessionStorage` per id + sprzątać w `useEffect` cleanup / przy wejściu na listę; ewentualnie backendowy „pusty szkic starszy niż N h bez pozycji” w liście jako „porzucony”.

### T3 (średnia). Ponowne zasianie po zmianie nazwy usługi dubluje ją, a przemianowany oryginał znika z „Do przejrzenia”
- Kroki (API na kopii): zasiać katalog → zmienić nazwę usługi #414 „Dojazd na obiekt” → „Dojazd na obiekt (km)” → `GET /admin/catalog-seed/plan` pokazuje `uslugi.added: u-dojazd-km` → `POST /apply`.
- Skutek: w Usługach są dwie: #414 „Dojazd na obiekt (km)” i nowa #422 „Dojazd na obiekt”. Druga mapa `seed_map` nadpisuje klucz `u-dojazd-km → 422`, więc lista „Do przejrzenia” pokazuje #422, a przemianowana #414 (koszt dalej 0 zł) z listy **wypada**. Pakiety mają tę samą słabość (pomijane wyłącznie po nazwie — przemianowany pakiet wróci jako drugi).
- Miejsce: `src/lib/catalog-seed.ts:285-293` (usługi dopasowywane tylko po `normName`), `:353` (pakiety po nazwie), `readSeedMap` `:619-636` (późniejszy wpis wygrywa).
- Naprawa: przy `apply` najpierw sprawdzać mapę `seed_map` (klucz już zasiany → pomiń, także gdy wiersz przemianowany/zarchiwizowany), dopiero potem nazwę/SKU; w `readSeedMap` nie nadpisywać istniejącego klucza.

### T4 (średnia). Odwołana wizja liczy się jako „umówiona”
- Kroki: szansa #52 na etapie Kontakt bez wizji; dodać wydarzenie typu Wizja ze statusem „Anulowane” (tu przez API kopii; w UI: umówić wizję, potem w oknie wydarzenia status „Anulowane”).
- Skutek: lista pokazuje „✓ Umów wizję lokalną na obiekcie — umówiona na 3 gru”, akcja główna zmienia się z „Umów wizję” na „Uzupełnij dane do wizji” / „Przejdź do etapu „Wizja””. Na etapie Wizja ta sama odwołana wizja daje „umówiona na … — po wizji kliknij „Zrobione”” (`d2-52-cancelled-visit.png`).
- Miejsce: `LeadNowPanel.tsx:437` (`visit` = dowolna wizja), `HandlowyLeadDetails.tsx:145` (`hasVisit`).
- Naprawa: pomijać `status === "cancelled"` w obu miejscach (i w `lastTalk` dla porządku).

### T5 (średnia). Na zamkniętej szansie zaplanowane aktywności chowają się w zwiniętej historii
- Kroki: #44 (Wygrany, 1 zaplanowana na 30.11) albo #43 po „Przegrana” (2 zaplanowane: zadanie 4.12, prezentacja 8.12).
- Skutek: panel „Teraz” na zamkniętym etapie pokazuje tylko notatkę (bez „Następny krok”, bez „Kolejne zaplanowane”); jedyny ślad to „(…, 2 zaplanowane)” w szarej belce historii (`h1-44-won.png`, `g1-lost.png`). Zadania nadal wiszą w kalendarzu handlowca (a zaległe będą świecić w pulpicie), a karta nie mówi, że trzeba je zamknąć/anulować.
- Miejsce: `LeadNowPanel.tsx:420-430` (gałąź `closed`).
- Naprawa: na zamkniętym etapie, gdy są zaplanowane, pas „Zostały zaplanowane aktywności (N) — zamknij je albo odwołaj” + ta sama lista `lead-now-planned-list`; ewentualnie pytanie w arkuszu przegranej/wygranej „anulować N zaplanowanych?”.

### T6 (średnia). Szkic oferty wystarcza do Negocjacji, a tam znika krok „Wyślij ofertę”, arkusz wygranej szkic blokuje
- Kroki: #53 (nowa szansa) na etapie Oferta z samym szkicem: lista „1 z 1 wymaganego”, zielone „Gotowe — możesz przejść do etapu „Negocjacje”” (zalecane „wyślij ofertę” tylko dopiskiem) → „Przejdź do „Negocjacje”” → na Negocjacjach lista pokazuje „✓ Oferta OF/2026/11/007” (to szkic), bieżący krok „Zamknij sprzedaż: kliknij „Wygrana — utwórz zlecenie”” → arkusz: „OF/2026/11/007 Szkic — Najpierw wyślij ofertę klientowi”, do wyboru tylko „Bez oferty” (`f9-neg-draft.png`, `f9-neg-draft-win.png`).
- Skutek: karta prowadzi do stanu, w którym bieżący krok (wygrana) jest dla tej oferty zablokowany, a jedyna droga to zlecenie „bez oferty” z ręcznie wpisanym abonamentem. Nic na Negocjacjach nie mówi „najpierw wyślij szkic”.
- Miejsce: backend `src/lib/lead-readiness.ts:494-500` (`offersCount > 0` liczy szkic), front `LeadNowPanel.tsx:150-152` (`ownRequirements("wygrany")` bierze szkic jako „Oferta”), `:521-537` (krok „Wyślij” tylko na etapie Oferta).
- Naprawa: na Negocjacjach, gdy jest tylko szkic, krok „Wyślij ofertę klientowi” (z „Dokończ ofertę”) przed krokiem wygranej; w wierszu „Oferta” pokazywać „szkic — niewysłana”.

### T7 (niska). „Pinezka na mapie albo adres obiektu” — pole nie przyjmuje adresu
- Kroki: #53, Kontakt, bieżący krok „Pinezka na mapie albo adres obiektu”.
- Skutek: są tylko „Wskaż na mapie” i „albo wklej link z Google Maps”; adresu nie da się wpisać w miejscu (tylko przez „⋯ → Edytuj szansę”), choć backend przyjmuje adres (`lead-readiness.ts:482`).
- Miejsce: `ReadinessField.tsx:202-212` (`objectPin` → tylko `PinEditor`).
- Naprawa: w `objectPin` dodać pole adresu (jak `AddressEditor`) albo zmienić etykietę na „Pinezka obiektu”.

### T8 (niska). „Na później, do zlecenia: N pól” zaniża liczbę pól wymaganych w arkuszu wygranej
- Kroki: #53 na Ofercie: „Na później, do zlecenia: 4 pola” (start, kamery, długość umowy, e-mail do faktur). Arkusz wygranej wymaga dodatkowo „Adres obiektu” (pinezka nie wystarcza) i „E-mail osoby zlecającej” (`f13-win-err.png`, „Do uzupełnienia: 1”).
- Miejsce: `LeadNowPanel.tsx:183` (`laterItems`) vs walidacja `LeadWinSheet`.
- Naprawa: liczyć „na później” z tej samej listy pól co arkusz (albo mówić „co najmniej N pól”).

### T9 (niska). Lista kroków na Wizji: „Potem” stoi przed „Teraz”
- Kroki: #53 albo #43 na etapie Wizja.
- Skutek: „4 Potem: Wizja lokalna (zalecane)”, „5 Potem: Projekt kamer (zalecane)”, „6 Teraz: Oferta przy szansie” (`f7-wizja-1440.png`). Obca osoba czyta 4 → 5 → 6 i nie wie, czy ma najpierw zrobić 4.
- Miejsce: `LeadNowPanel.tsx:1013-1014` (`todoSteps` = przed + wymagane; nieobowiązkowe nie mogą być bieżące).
- Naprawa: nieobowiązkowe kroki stawiać po wymaganych albo podpisać je „w międzyczasie”, nie „Potem”.

### T10 (niska). „Ostatnio” w zwiniętej historii pokazuje zrobione wydarzenie z przyszłą datą jako „przed chwilą”
- Kroki: „Zrobione” na kroku zaplanowanym na później (np. wizja 18:00 kliknięta o 17:10; w kopii #43 telefon 1.12 oznaczony jako zrobiony).
- Skutek: belka #43 (przegrana): „Ostatnio: … Telefon: Potwierdzić liczbę kamer z zarządem · przed chwilą” zamiast przegranej; #53 po wygranej: „Ostatnio: Wizja…” zamiast wygranej. `fmtRelative` dla przyszłej daty zwraca „przed chwilą”.
- Miejsce: `LeadHistory.tsx:557-563` (sortowanie po `startAt`), `calendar-labels.ts:540-542`.
- Naprawa: dla zrobionych z `startAt` w przyszłości brać `updatedAt`/chwilę oznaczenia; w `fmtRelative` ujemną różnicę opisywać „za …”.

### T11 (niska). Drobne w karcie
- Brak potwierdzenia po zaplanowaniu z akcji głównej („Umów wizję” → zapis w oknie): pas `lead-now-flash` się nie pojawia, choć krok listy zmienia się na ✓ (`f5.cjs`). Pozostałe potwierdzenia (notatka, „Zrobione”, „Przełóż”, braki, etap) są.
- „Kolejne zaplanowane” w „Teraz” nie ma limitu: #51 rozwija 21 wierszy (strona 1800 px) — ten sam problem co dawne K7, w nowym miejscu (`LeadNowPanel.tsx:590`). Lista nie pokazuje godzin („Dzisiejsze spotkanie 1 · 28 lis”, „… 2 · 28 lis”).
- Sprzeczne podpowiedzi przy osobie kontaktowej: „Wystarczy telefon albo e-mail” (`lead-readiness.ts:414`) i pod spodem „Zlecenie potrzebuje osoby z telefonem i e-mailem — wystarczy samo imię („Pan Marek”)” (`ReadinessField.tsx:705`).
- „Czekasz na decyzję klienta”: „Odmówił → „⋯ → Przegrana”” — od xl „Przegrana” stoi obok akcji głównej (`LeadNowPanel.tsx:1159`).
- „(5 wpisów, 1 zaplanowane)” — odmiana („1 zaplanowana”) (`LeadHistory.tsx:589`).
- Konto z podglądem widzi „Po rozmowie zapisz, co ustaliłeś — pole „Zapisz ustalenie” po lewej” (pola nie ma) i „możesz ją wznowić („Wznów”)” (przycisku nie ma).
- Stan zwinięcia historii jest jeden na przeglądarkę, nie na użytkownika (`alfa:lead-history-open`, `LeadHistory.tsx:457`): admin zwija → właściciel w tej samej przeglądarce też ma zwiniętą. Zgodne z dopiskiem „użytkownik/przeglądarka” w kontrakcie; do decyzji, czy klucz ma mieć id użytkownika.
- Kompozytor po zapisie zostaje rozwinięty (typy + „potem zaplanuj”) z pustym polem; wklejenie > 5000 znaków ucina tekst bez komunikatu (`maxLength`).

### T12 (niska). Raport zasiewu: zła „reguła” przy drugiej pozycji z tej samej usługi
- `GET /admin/catalog-seed/plan`, pakiet Kenik: druga linia „Montaż…” (megafony, qty 1) ma regułę „1 × Liczba kamer”. Kwota pakietu poprawna (12 417 zł).
- Miejsce: `src/lib/catalog-seed.ts:459-461` (`resolved.find` po id usługi łapie pierwszą linię). Naprawa: dopasowywać po indeksie linii.

## Hipotezy (niepotwierdzone albo do decyzji)
- H1: pozycja „tylko potwierdź” znika z „Do przejrzenia” po **dowolnej** edycji kartoteki (np. samej nazwy), bo warunek to `confirmOnly && row.updatedBy` (`catalog-seed.ts:741`, `:768`), a `PUT` ustawia `updated_by`. Jeśli ruch magazynowy też ustawia `updated_by`, pozycja wypadnie bez potwierdzenia ceny. Nie sprawdzałem ruchów magazynowych.
- H2: wpis dziennika „Potwierdzono aktualność ceny towaru … (zakup 366,67 zł, …)” zawiera cenę zakupu, a usługi celowo jej nie podają („dziennik bywa czytany przez konta bez wglądu w koszty”). W Magazynie ceny zakupu widzi każdy z dostępem, więc dziś bez skutku — niespójność do decyzji.
- „kontrola_dostepu” jako surowy klucz w „Usługi” na #51 to artefakt seeda testera-2 (zły klucz w bazie), nie błąd aplikacji.

## Test „obcej osoby” (zrzuty 1440; a — gdzie jestem, b — co mam zrobić, c — co potem)
| Etap (zrzut) | a | b | c | Uwagi |
|---|---|---|---|---|
| Nowy (`f1-new-1440`, `f3-after-talk`) | tak („Krok 1 z 5 · Nowe zgłoszenie”) | tak (bieżący krok = akcja główna) | tak (zdanie pod paskiem) | „Zadzwoń” na PC to `tel:` — po rozmowie trzeba samemu wybrać typ „Telefon” w notatce; podpowiedź to mówi |
| Kontakt (`f5-kontakt`, `f7-kontakt-complete`) | tak | tak | tak | po odwołaniu wizji mylące (T4); brak adresu w polu pinezki (T7) |
| Wizja (`f7-wizja-1440`) | tak | z wahaniem — „Potem” przed „Teraz” (T9) | tak | |
| Oferta, szkic (`f8-card-draft`) | tak | tak („Dokończ ofertę”) | **nie** — „Gotowe, możesz przejść do Negocjacji” bez wysłania prowadzi w ślepą uliczkę (T6) | |
| Oferta, wysłana (`f11-card-sent`) | tak | tak („Czekasz na decyzję klienta” + zielona akcja) | tak (pas „Co się stanie przy wygranej”) | |
| Negocjacje (`l1-46-1440`, `l1-46-1920`) | tak | tak (krok-akcja z pucharem = akcja główna) | tak | ze szkicem — T6 |
| Wygrana (`f13-won`, `h1-44-won`) | tak („Sprawa zakończona · Wygrany”) | tak (nic; „Zlecenie …”) | tak | zaplanowane ukryte (T5); bez prawa do zleceń brak akcji głównej — OK |
| Przegrana (`g1-lost`) | tak | tak („Wznów”) | tak | zaplanowane ukryte (T5), „Ostatnio” mylące (T10) |
Żargonu w zasadzie nie ma; zostały „Pinezka”, „Kłódka z liczbą przy etapie”, „wariant”.

## Kompletność (`data-testid` z `TEST-2026-11-28-KARTA-SZANSY.md`)
Skan `c1.cjs` (10 szans, stan zwinięty vs po rozwinięciu historii i wszystkich bloków): wszystkie testidy z tabeli poprzedniego testu są osiągalne. **Teraz wymagają rozwinięcia historii** (wcześniej były zawsze widoczne): `lead-activity-list`, `lead-timeline`, `lead-history-filter-all/talks/changes`, `lead-history-more`, `lead-planned-more`, `lead-change-lead-<id>`, `lead-change-more-…`, wiersze `lead-overdue-*`, `lead-today-*`, `lead-upcoming-*`, `lead-done-*` (zaplanowane są też w „Teraz” jako `lead-now-planned-<id>` — na etapach otwartych). Wymagają rozwinięcia bloku (zależnie od etapu): `lead-details`, `lead-project*` (np. `lead-project-request` na Nowy/Kontakt), `lead-client*` (`lead-client-nip-entry`, `-registry`, `-fill`), `lead-offers-empty`/`lead-new-offer`/`lead-external-offer-add` (przed Ofertą), `lead-contact-*` i `lead-notes-*` na przegranej/wygranej, `lead-object-summary`/`lead-plan-facts` na przegranej. Kompozytor: `lead-composer-*` poza polem tekstu dopiero po fokusie. `lead-sticky-*` dopiero po przewinięciu (zgodnie z K1/K2).

## Czyste (bez uwag)
- Pełny lejek kliknięciami jako handlowiec (#53: NIP → telefon → notatka „Telefon” → osoba → usługa → Kontakt → Umów wizję → rodzaj/pinezka/typ → Wizja → Zrób ofertę → sekcja + pozycja 590 zł → Wyślij → Wygrana; podwójny klik w arkuszu → jedno zlecenie ZL-2026-16048). Po każdym kroku „Krok N z 5”, lista, licznik „n z m wymaganych”, kłódki paska i akcja główna spójne i odświeżone bez przeładowania; licznik nie liczy kroków zalecanych.
- Przegrana (#43, powód + komentarz) → „Wznów” → arkusz „Przenieś do…” z kłódkami → Wizja.
- Historia: zwinięcie/rozwinięcie, pamiętanie po przeładowaniu i na innej szansie, zablokowany `localStorage` (karta działa, stan tylko w pamięci).
- Kompozytor: 4 typy, „potem zaplanuj” wł./wył., pusta i biała treść (przycisk nieaktywny), „wczoraj” (`startAt` −24 h), „wybierz…” w przeszłości (zapis z tą datą), przyszłość (komunikat), notatka po wybraniu daty (zawsze dziś, cały dzień), 5000 znaków (tytuł 88 + opis), podwójny klik → 1 wpis.
- Zastąpiona wersja (#46: „Zastąpiona wersją 2”, bez „Wygrana z tą ofertą”, pas wygranej liczy 1 otwartą), „Wygrana z tą ofertą” tylko przy wysłanej, „⋯” na wygranej ze zleceniem bez „Nowa oferta”.
- Układ 390/768/1024/1280/1440/1920 dla Nowy/Kontakt/Wizja/Negocjacje×2/Przegrana/Wygrana: brak przewijania poziomego (`scrollWidth = szerokość`), kolumny bez dziur, dolny pasek na telefonie, długi tytuł #51 nie łamie układu.
- Uprawnienia: obcy handlowiec → 404 „Nie znaleziono szansy”; podgląd → brak akcji głównej, „Zaplanuj”, „⋯”, kompozytora, pól braków, „Przejdź”; konsola bez `pageerror` i ostrzeżeń React (tylko oczekiwane 404).
- Podwójne kliknięcia: „Przejdź do „Kontakt”” → 1 zmiana etapu, „Zrobione” → 1 krok.
- Pakiety (R7): 0,5×1 → 1 szt, 0,1×1 → 1 szt, 0,1×4 → 1 szt (z komunikatem), 0,1×30 = 3,0000000000000004 → 3 (bez fałszywego zaokrąglenia), kabel w „m” bez zmian (0,5 m); edytor pakietu: żółta ramka + okno „Wróć i popraw / Zapisz mimo to”. Kenik z domyślnymi parametrami (8 kamer, 1 megafon) = **12 417 zł**.
- „Cena aktualna — potwierdź”: uprawnienia (podgląd magazynu/usług → 403 „tylko do odczytu”, oferty-edit → 403, handlowiec → 403, admin → 200), wpis `price_confirmed` w dzienniku, wiek ceny odświeżony („przed chwilą”), przycisk tylko przy przeterminowanej i z ceną (towar bez cen go nie ma), lista „Do przejrzenia” 22 → 20 → 19 po potwierdzeniach, przycisk znika.
- Ponowne zasianie po archiwizacji towaru/usługi: pomija (nie wskrzesza). Równoległe `POST /offers` ×5 → unikalne numery 012–016.
- Regresja (`MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts`): test-offers, test-offer-calc, test-leads, test-lead-order, test-lead-external-offer, test-sales-calendar, test-pipeline-faza3, test-admin-catalog-seed, test-seed-katalog-vtools, test-maintenance — wszystkie „przeszły na kopii”, 0 FAIL (logi `tester-3/reg-*.log`). WZ po rabatach, numer wersji z bazy rodziny i polskie komunikaty kodów sprawdzone tymi testami, nie klikaniem.

Nie sprawdzone: tryb ciemny, dwie karty przeglądarki na `/technical/oferty/nowa` klikaniem (zastąpione równoległym API), wybór szansy w nowej ofercie z listy.

## Naprawy (2026-11-28)

Bez migracji, bez zmian `schema.ts`, bez nowych zależności, `data-testid` zachowane (nowe dopisane). Pliki drugiej ekipy (formularz zlecenia, `orders.ts`, `public.ts`, `services/orders.ts`) nietknięte; `src/routes/leads.ts` nietknięty; `api.ts` — dwie punktowe edycje.

| Błąd | Status | Rozwiązanie |
|---|---|---|
| T1 | naprawione | Oferta z wpisanym opisem nigdy nie jest kasowana. „Własny opis” na niezapisanej ofercie to blok tylko na ekranie: oferta (i numer) powstaje dopiero po wpisaniu treści. |
| T2 | naprawione | Sprzątanie decyduje SERWER: `POST /offers/discard-empty` (`src/routes/offers.ts`, `isAbandonedNewOfferSync`). Kasuje wyłącznie ofertę: z „Nowa oferta” (znacznik `field=origin`, `new_value=nowa` w NAJNOWSZYM wpisie „Utworzono” tego id, `POST /offers` z `origin:"nowa"`), założoną przez TO konto, szkic v1 bez rodzica/kolejnych wersji, nigdy niewysłaną, bez linku, szansy, projektu, zlecenia, WZ, klienta, NIP-u, obiektu, miejsca, adresu, uwag, rabatu i sekcji, z opisami wyłącznie domyślnymi niezmienionymi albo pustymi „własnymi”. Front woła ją przy wejściu na listę (przegląd wszystkich oznaczonych ofert konta — łapie zamkniętą kartę, odświeżenie i pełne przeładowanie) i przy wyjściu z edytora w bok (cleanup efektu, `useRef` `createdHere` usunięty). Numer: zostaje zasada „numery nie wracają” (R6), ale numer nadaje się dopiero przy pierwszej TREŚCI (sekcja, pakiet, wpisany opis) — samo wejście, nagłówek ani klik „Własny opis” go nie zużywa. Wpis dziennika: „Usunięto pustą ofertę … (porzucona bez treści)”. |
| T3 | naprawione | Zasiew dopasowuje: mapa `seed_map` (teraz także `pakiety`; PIERWSZY wpis klucza wygrywa — duplikat z dawnych zasiań nie przejmuje klucza) → dla zasiań sprzed mapy to samo `alignSeeded` co lista „Do przejrzenia” (treść, potem kolejność wstawiania, tylko wiersze z zasiewu) → SKU/kod/nazwa; pakiet sprzed mapy także po nazwie z wpisu „Dodano pakiet ofertowy „…”” (przemianowany). Usunięty ręcznie (klucz w mapie albo w dzienniku utworzenia, wiersza brak) → `skipped` z `deleted: true`, „usunięty ręcznie po zasianiu — pominięty, nie wskrzeszamy”; panel pokazuje je na bursztynowo z licznikiem. Pakiet z pozycją usuniętą ręcznie jest pomijany z powodem. Świadomego przywrócenia nie dodałem (trzeba by przełącznika w planie, zasianiu i UI) — przywraca się ręcznie (towar/usługa: z archiwum; pakiet: dodać w Ofertach). Towary i usługi i tak nie są kasowane fizycznie (archiwum), więc dotyczy to praktycznie pakietów. |
| T4 | naprawione | `isLiveLeadEvent` (`LeadHistory.tsx`: nieusunięte i nie `cancelled`) — jedna definicja dla kroków „Teraz” i akcji głównej nagłówka; backend gotowości nie liczy wizyt, a „następny krok” już pomijał `cancelled`. |
| T5 | naprawione | Zamknięta szansa z zaplanowanymi: pas `lead-now-closed-planned` „Zostały zaplanowane aktywności (N)…” + lista `lead-now-planned-list` z „Zrobione” (`lead-now-planned-done-<id>`) i „Odwołaj” (`lead-now-planned-cancel-<id>`, status „Anulowane”, nowe `cancelActivity` w `ActivityList.tsx`). |
| T6 | naprawione (prowadzenie, bramki bez zmian) | Decyzje nie mówią, że do Negocjacji potrzebna jest oferta wysłana — bramka zostaje. Negocjacje z samym szkicem: akcja główna „Dokończ i wyślij ofertę …”, bieżący krok `lead-next-send-draft` przed „Zamknij sprzedaż”, wiersz „Oferta … — szkic, niewysłana”; Oferta → „Gotowe”: dopisek `lead-next-complete-draft`; arkusz wygranej przy szkicu: `win-draft-help-<id>` z „Otwórz szkic i wyślij” / „Usuń szkic” / „Bez oferty”. |
| T7 | naprawione | `objectPin` (szansa): pod pinezką „albo wpisz adres obiektu” (`readiness-pin-or-address`, `AddressEditor`). |
| T8 | naprawione | Backend `stageChecks("wygrany")` (`lead-readiness.ts`): adres nowego obiektu i e-mail osoby zlecającej (jak `winGate`/prefill); lustro w `laterItems`. Test `test-pipeline-faza2-readiness` T8a–d. |
| T9 | naprawione | Kroki nieobowiązkowe na końcu listy („W międzyczasie”), bieżący jest pierwszy. |
| T10 | naprawione | `eventMoment`: zrobione z terminem w przyszłości → chwila oznaczenia (`updatedAt`); `fmtRelative` dla przyszłości: „za N min”, „jutro 10:00”… |
| T11 | naprawione poza jednym | Pas potwierdzenia po zaplanowaniu z panelu i z akcji głównej strony (prop `notice`); „Kolejne zaplanowane”: 5 + „Pokaż wszystkie (N)” (`lead-now-planned-more`), godziny; podpowiedź przy osobie spójna z bramką; „Odmówił → „Przegrana” (obok akcji głównej albo w „⋯”)”; odmiana „1 zaplanowana”; podgląd: bez „Po rozmowie zapisz…” i bez obietnicy „Wznów”; kompozytor zwija się po zapisie, przy 5000 znaków komunikat `lead-composer-limit`. **Otwarte:** klucz zwinięcia historii per użytkownik — do decyzji (bez zmian). |
| T12 | naprawione | Linia rozwinięcia bierze pierwszą nieużytą pozycję pakietu o ilości najbliższej rozwinięciu (sloty, dwie linie „Montaż”). |
| H1 | potwierdzona częściowo, naprawiona | Ruchy magazynowe nie ustawiają `updated_by` (tylko PUT, „potwierdź”, przywrócenie z archiwum) — ale sama zmiana nazwy czy przywrócenie zdejmowały pozycję. Teraz „tylko potwierdź” znika dopiero, gdy `price_updated_at` jest późniejsze niż utworzenie (potwierdzenie albo zmiana ceny). Lista na kopii: 19 → 18 (wróciła pozycja zapisana wcześniej bez zmiany ceny). |
| H2 | naprawiona | Wpis potwierdzenia ceny towaru bez ceny zakupu (jak usługi). |

**Testy (kopia, `test-on-copy`):** test-offers 401 OK (nowe T1/T2: 14), test-offer-calc 109, test-leads 147, test-lead-order 99, test-lead-external-offer 107, test-sales-calendar 111, test-pipeline-faza3 196, test-pipeline-faza2-readiness 92 (+T8), test-admin-catalog-seed (T3/T12/H1/H2, w tym stare zasianie), test-seed-katalog-vtools, test-services 44, test-warehouse-pricing 46 — 0 FAIL. Oba `tsc` czyste; eslint `components/sales/*`, `HandlowyLeadDetails`, `Oferty`, `AdminCatalogSeed` czysty (w `OfferEditor.tsx` 2 stare błędy `set-state-in-effect` w `TextBlockRow`, nie moje).

**Przeklikane** (kopia `scratchpad/fix-t/db`, backend :4075, pośrednik :4076, skrypty `fix-t/t12*.cjs`, `t3.cjs`, `tl*.cjs`, zrzuty `fix-t/fx-*.png`): T1 (klik „Własny opis” nie zakłada oferty, wpisany nagłówek zakłada, „Lista ofert” zostawia), T2 — menu boczne, odświeżenie + „Lista ofert”, wstecz, zamknięcie karty (usunięta przy następnym wejściu na listę), pełne przeładowanie gdzie indziej; oferta z sekcją zostaje. T3: zmiana nazwy usługi w Usługach → panel katalogu „nic do dodania”, przemianowane #414/#415 na liście „Do przejrzenia”. T4 #52, T5 #44 (Odwołaj → `cancelled`), T6 #47 (V-Tools odrzucona w kopii, szkic OF/2026/11/025), T7 #52, T9/T10 #43, T11 #51 i #52 (Umów wizję → pas potwierdzenia).

## Domknięcie (2026-11-28)

Bez migracji, bez nowych zależności, `data-testid` zachowane (nowe: `lead-trash`, `lead-trash-title`, `lead-trash-meta`, `lead-trash-restore`, `lead-trash-back`, `lead-trash-error`, `lead-next-phone-more`). Pliki formularza zlecenia, `orders.ts`, `public.ts`, `services/orders.ts`, `src/index.ts` nietknięte. `src/routes/leads.ts` — jedna punktowa edycja w `GET /:id` (okolice `/win` i win-prefill nietknięte).

| Pkt | Status | Rozwiązanie |
|---|---|---|
| 1. Karta po akcjach arkusza wygranej | naprawione | `LeadWinSheet` ma nowy opcjonalny prop `onChanged` (karta: `reload`), wołany od razu po „Usuń szkic”, po zmianie rodzaju na „Rozbudowa” i po nieudanej próbie zapisu wygranej (odmowa mogła przyjść po częściowym zapisie). Wygrana jak dotąd przez `onWon`; „Otwórz szkic i wyślij” to inna trasa (karta montuje się od nowa po powrocie). Przegląd pozostałych akcji karty — ten sam błąd miały: **(a)** arkusz braków przy zmianie etapu (`LeadGateSheet`): pola zapisane od razu (np. osoba z kartoteki) albo częściowy zapis po odmowie bramki, a potem „Anuluj”/„Odrzuć”/wstecz — karta zostawała stara; teraz `onClose(changed)` i `useLeadStageMove` przeładowuje widok; **(b)** blok projektu (`LeadProjectSection`) odświeżał się tylko przy zmianie `updatedAt`/`readiness.done` szansy — usunięcie szkicu czy zapis osoby nie zmienia `updatedAt`, więc oferty przy projekcie wisiały do przeładowania; teraz przy każdej nowej wersji `lead`. Bez zmian (już dobrze): oferty V-Tools (wybór/odrzucenie/usunięcie/edycja → `onChanged`), nowa oferta z projektu i prośba o projekt, klient/NIP (panel wykazu, wpis NIP), osoby (dodanie, gwiazdka), notatka, aktywności (Historia i „Teraz”: zrobione, +1 dzień, odwołaj, okno wydarzenia), kompozytor, zmiana etapu i przegrana, edycja szansy i tytułu, okno V-Tools, kosz (przejście na listę). Załączników karta szansy nie ma. Lista szans (`HandlowyLeady.tsx`, poza zakresem) nie podaje `onChanged` — po „Usuń szkic” w arkuszu otwartym z tablicy tablica odświeży się dopiero po wygranej albo ręcznie. |
| 2. Zwinięcie historii per użytkownik | naprawione | Klucz `alfa:lead-history-open:<id konta>` (`useAuth`). Dawny `alfa:lead-history-open` odczytany raz jako wartość początkowa, przepisany na klucz konta i usunięty. Bez konta — nic nie zapisujemy. |
| 3. Szansa w koszu | naprawione | `GET /leads/:id` dla szansy w koszu: `leadRow(id, user, true)` (ten sam test zasięgu co reszta tras — cudza = 404 bez nazwy), potem **410** `{ code: "LEAD_IN_TRASH", lead: { id, title, deletedAt, deletedBy } }` (`deletedBy` = `user_label` ostatniego wpisu „deleted” z `activity_log`) z nagłówkiem `Cache-Control: no-store` — bez niego Chromium podawał po „Przywróć” 410 z pamięci podręcznej (410 jest heurystycznie cache'owalne). Karta: ekran „Ta szansa jest w koszu” (nazwa, „Usunięta: kto, kiedy”), „Przywróć” dla `canEdit("handlowy/leady")` — ta sama reguła co `POST /leads/:id/restore` (strażnik `writeTabs: ["handlowy/leady"]` + zasięg), osobnej listy kosza szans w UI nie ma — i „Wróć do listy”. Podgląd (view) widzi ekran bez „Przywróć” z dopiskiem, kto może przywrócić. Test `test-leads`: 410 z nazwą/kto/kiedy, brak danych karty, konto bez `handlowy/*` → 403, inny handlowiec → 404 bez nazwy i kodu, właścicielka → 410. |
| 4. Lint `OfferEditor.tsx` | naprawione | `TextBlockRow`: resynchronizacja z serwera bez efektu — wzorzec „dostosuj stan przy zmianie propa” w renderze (ostatnio widziana wartość z serwera + fokus z `onFocus`/`onBlur` zamiast `document.activeElement`); semantyka bez zmian. `npx eslint src/components/offers src/pages/Oferty.tsx`: zostaje 1 błąd poza zakresem — `PackageEditor.tsx:340` nieużywane `_k` (`no-unused-vars` w destrukturyzacji `rows.map(({ key: _k, ...r }) => r)`; prosta poprawka, ale plik poza moimi granicami). |
| 5. Telefon 390 — „Co zrobić…” | naprawione | Poniżej `md`: widoczny tylko bieżący krok, reszta (pozostałe i zrobione) za jedną linią `lead-next-phone-more` „Jeszcze N kroków (i M zrobionych) — pokaż” / „Zwiń pozostałe kroki”. Wiersze zostają w DOM (`max-md:hidden`), „Pokaż wszystkie pola do uzupełnienia” rozwija wszystko jak dotąd; od `md` bez zmian. |

**Weryfikacja:** oba `tsc` czyste (backend `npx tsc --noEmit -p .`, front `npx tsc -b`); eslint `components/sales/*`, `pages/HandlowyLeadDetails.tsx`, `components/offers/OfferEditor.tsx` — czysto. Na kopii (`test-on-copy`): test-leads 151 OK (+6 nowych), test-lead-order 99, test-lead-external-offer 107, test-sales-calendar 111, test-pipeline-faza3 196, test-offers 401 — 0 FAIL.

**Przeklikane** (kopia `scratchpad/fix-u/db` z `fix-t`; poczta: import/wysyłka/podjazdy = 0, hasło NULL; `push_subscriptions` puste, backend z pustymi `VAPID_*` → `/api/technik/push/config` `enabled:false`; backend :4091, pośrednik :4092 — oba ubite po PID; skrypty `fix-u/u1.cjs`, `u3*.cjs`, `u4*.cjs`, `u5.cjs`, zrzuty `fix-u/u*.png`):
- Pkt 1 (#47, 1440): przed — akcja główna „Dokończ i wyślij ofertę OF/2026/11/025”, bieżący „Wyślij ofertę klientowi”; arkusz → „Usuń szkic” → zamknięcie: bez przeładowania „Wygrana — utwórz zlecenie”, bieżący „Zamknij sprzedaż…”, „Oferty (1)”, numer szkicu znika z karty (`u1-47-after.png`).
- Pkt 2: stary klucz `=1` → po wejściu tylko `alfa:lead-history-open:2 = 1` (historia rozwinięta); zwinięcie → `:2 = 0`; drugie konto w tej samej przeglądarce — zwinięta, rozwinięcie zapisuje `:308 = 1`, `:2` bez zmian.
- Pkt 3: właściciel usuwa #51 z „⋯” → lista; wejście na kartę: ekran kosza 1440 i 390 (kto/kiedy, „Przywróć”), podgląd — bez „Przywróć”, inny handlowiec — „Nie znaleziono szansy” bez nazwy; „Przywróć” na 390 → karta szansy od razu.
- Pkt 4: oferta OF/2026/11/023 — dopisanie do opisu z enterem → jeden PUT, pole po zapisie bez końcowego entera (wartość z serwera), drugi blur bez zmian — 0 zapisów.
- Pkt 5: #52 i #46 na 390 — widoczny tylko bieżący krok + „Jeszcze 2 kroki (i 3 zrobione) — pokaż” / „Jeszcze 1 krok (i 5 zrobionych) — pokaż”, rozwinięcie pokazuje wszystkie; 1440 — wszystkie wiersze, przycisku nie widać.

**Nie przeklikane:** pkt 1(a) arkusz braków zamknięty po częściowym zapisie (ścieżka trudna do odtworzenia klikaniem — sprawdzone typami i czytaniem kodu); tryb ciemny ekranu kosza.

**Otwarte:** `PackageEditor.tsx:340` (lint, poza zakresem); `HandlowyLeady.tsx` może podać `onChanged` do `LeadWinSheet`, żeby tablica też odświeżała się po „Usuń szkic”; pozostałe „Otwarte” z `KARTA-SZANSY-KONTRAKT.md` (notatka w „Wykonane”, `chosenLeadOffer` a „zastąpiona”, natywny `datetime-local`) bez zmian.
