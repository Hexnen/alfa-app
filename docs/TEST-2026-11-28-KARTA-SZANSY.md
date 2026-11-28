# Test przebudowanej karty szansy (`/handlowy/leady/:id`), 2026-11-28

Niezależny tester (tylko klikanie i odczyt kodu, bez zmian w aplikacji). Stan: `master` @ 8c03c5f + niezacommitowane paczki A, B, C, D i osadzenie V-Tools.

## Środowisko
- Kopia bazy `scratchpad/pkg-f/db` → `scratchpad/tester-2/db/alfa.db`. Poczta (`cma_mail_settings`: import, wysyłka i podjazdy) wyłączona, push nieaktywny (brak `VAPID_*` w env). Backend `ALFA_DB_PATH=<kopia> PORT=4031` (Node 22), front dev :4000 przez Playwright z `/api` przekierowanym na 4031. Na koniec backend ubity po PID.
- Konta w kopii (sesje `t2*`): admin (user 2), **właściciel** (308, handlowiec 97 Marta Kowalczyk, `handlowy/leady: edit` + kalendarz), **inny handlowiec** (309, własny handlowiec, `leady: edit`, bez `handlowy/wszystkie`), **podgląd** (310, `leady/kalendarz/pulpit: view` + `wszystkie: view`), **kierownik** (311, `leady: edit` + `wszystkie: view`).
- Dosiane: #50 założona kliknięciami (pełny lejek), #51 (tytuł 200 znaków, nazwa klienta 140 znaków, notatka 40 linii + ciąg 200 znaków bez spacji, 58 aktywności: 6 zaległych, 2 dzisiejsze, 15 przyszłych, 35 wykonanych, 70 wpisów osi czasu), #52 (pusta: sam tytuł „X”). Skrypty: `scratchpad/tester-2/seed-users.cjs`, `seed-big.cjs`, `lib.cjs`, scenariusze `a1…x1.cjs`.
- Zrzuty: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/tester-2/*.png`.

## Błędy

Waga: krytyczna / wysoka / średnia / niska. Każdy odtworzony co najmniej dwa razy.

### K1 (wysoka). Tablet 768–1023: lepki nagłówek chowa się pod górnym paskiem aplikacji, akcja główna znika
- Kroki: 768×1024 (albo 1023 szer.), karta #46, przewinąć w dół o ~1500 px.
- Skutek: pasek tytułu z akcjami (`Wygrana — utwórz zlecenie`, `Zaplanuj`, `⋯`) przykleja się do `top:0`, a mobilny nagłówek aplikacji (`Layout.tsx:990`, `sticky top-0 z-30 h-16 lg:hidden`) leży nad nim. Górne 64 px nagłówka karty, czyli cały rząd przycisków i pierwsza linia tytułu, są zasłonięte. Dolnego paska karty od `md` nie ma (`md:hidden`), więc po przewinięciu na tablecie nie ma żadnej akcji głównej. Zrzuty: `m2-46-768-scrolled.png`, `m2-51-768-scrolled.png`, dla porównania `m2-46-768.png`.
- Miejsce: `frontend/src/components/sales/LeadHeader.tsx:438` (`md:sticky md:top-0 md:z-20`).
- Naprawa: `md:top-16 lg:top-0` (pod wysokość paska aplikacji) albo lepki dopiero od `lg`, a dolny pasek karty do `lg:hidden`.

### K2 (wysoka). Lepki nagłówek przy długim tytule lub wąskim ekranie zajmuje 25–56% wysokości ekranu
- Kroki: #51 (długi tytuł) na 1440/1024/768 oraz #46 na 1024, przewinąć.
- Skutek: wysokość lepkiego paska: #46: 72 px (1440), 209 px (1024), 177 px (768); #51: 209 px (1440), **432 px (1024×768)**, 379 px (768). Na 1024 tytuł „Hala magazynowa Słoneczna 5” ma ~170 px szerokości i łamie się w środku słowa („magazynow|a”), bo prawy rząd (Przegrana · Wygrana · Zaplanuj · ⋯) zabiera resztę. Linia klient · adres · opiekun też jest w lepkiej części. Zrzuty: `m2-46-1024-scrolled.png`, `m2-51-1440.png`, `k1-51-1440.png`.
- Miejsce: `LeadHeader.tsx:438–505` (tytuł `break-words`, brak `line-clamp`).
- Naprawa: w stanie przyklejonym tytuł w 1 linii (`truncate`/`line-clamp-1` z pełnym tekstem w `title`), podtytuł poza lepką częścią. Poniżej `xl` akcje drugorzędne („Przegrana”) przenieść do „⋯” albo pod tytuł.

### K3 (średnia). Prośba do technika i jej wycofanie nie odświeżają panelu „Teraz”
- Kroki: #50 (etap Oferta), Projekt CCTV → „Poproś technika” → „Wyślij prośbę”.
- Skutek: blok projektu pokazuje „Prośba do technika — czeka”, ale komunikat „Prośba do technika o projekt CCTV czeka… Pokaż” (`lead-now-note-request`) pojawia się dopiero po ręcznym przeładowaniu strony (`f9-after-request-1440.png` vs `f10-reload-1440.png`). To samo przy „Wycofaj prośbę”: komunikat w „Teraz” zostaje, choć prośby już nie ma. Panel „Teraz” jest z założenia jedynym miejscem na ostrzeżenia, a tu pokazuje stan sprzed akcji.
- Miejsce: `LeadProjectSection.tsx:243` i `:581` (`onDone` woła tylko `load()` sekcji, bez `onLeadChanged()`), `cancelRequest` (`:176`) tak samo. `LeadNowPanel.tsx:221-231` pobiera prośbę tylko przy nowym obiekcie `lead`.
- Naprawa: w `onDone`/`cancelRequest` dołożyć `onLeadChanged()` (dopiero wtedy strona zrobi `load()`, a „Teraz” pobierze prośbę na nowo).

### K4 (średnia). Telefon: kwoty w rzędzie faktów są ucinane wielokropkiem
- Kroki: 390×844, #51 (abonament 1234,5, wdrożenie 98 765,43).
- Skutek: „1234,5 z…”, „98 765,4…”. Ucięta jest najważniejsza liczba karty (U1). Zrzut: `m1-51-390-client.png` (góra).
- Miejsce: `LeadHeader.tsx:193` (`truncate` na wartości kafla).
- Naprawa: na telefonie zaokrąglać do pełnych złotych (dla kwot ≥ 1000 bez groszy), zmniejszyć czcionkę albo układać fakty 2+1 zamiast 3 w rzędzie.

### K5 (średnia). Notatka z kompozytora to w kalendarzu „Zadanie” (wykonane)
- Kroki: #46, kompozytor → typ „Notatka” → Zapisz. Potem Historia, `/handlowy/kalendarz`, `/handlowy/aktywnosci`, `/handlowy/pulpit`.
- Skutek, ocena:
  - Na „do zrobienia” i na „następny krok” nie wpływa, bo zapis ma `status: done` i `startAt = teraz`. „Teraz” po zapisie dalej pokazuje właściwy (zaległy) krok.
  - W Historii wiersz ma dopisek „· zadanie” (`h1-after-notes-1440.png`), a nie „notatka”.
  - W kalendarzu handlowym każda notatka to 15-minutowy kafel „Zadanie ✓” w chwili zapisu. Filtr „Notatka” w kalendarzu jej nie znajduje, a licznik „Wykonane” i statystyki wykonanych zadań rosną o notatki. Notatki zapisane w weekend są w widoku miesiąca schowane pod „N wydarzeń w weekend” (`n1-kalendarz.png`).
  - Ta sama uwaga dotyczy notatek typu Telefon/Spotkanie/Mail: wpis „rozmowa była” od razu staje się wykonanym wydarzeniem w kalendarzu, w chwili zapisu, a nie w chwili rozmowy.
- Miejsce: `LeadHistory.tsx:161-167, 194-208`.
- Naprawa (do decyzji): podpis „notatka” w historii dla `zadanie` z kompozytora (np. znacznik w opisie albo osobne pole). Docelowo albo typ kalendarza „notatka” bez `noteId` dla działu handlowego, albo zapis do notatki szansy zamiast do kalendarza. Do rozważenia pole „kiedy” (domyślnie teraz).

### K6 (niska). Zła odmiana „6 zaległe aktywności”
- Kroki: #51 (6 zaległych). Pas „Teraz”: „6 zaległe aktywności — pozostałe są w Historii.” (`k1-51-1440.png`).
- Miejsce: `LeadNowPanel.tsx:251`. Naprawa: odmiana (2–4 „zaległe”, 5+ „zaległych aktywności”, 12–14 „zaległych”).

### K7 (niska). „Zaplanowane” w Historii nie ma limitu
- Kroki: #51 (6 zaległych + 2 dziś + 15 przyszłych). Wszystkie 22 zaplanowane są rozwinięte (każda ok. 90 px), a „Pokaż starsze” dotyczy tylko „Wykonanych”. Strona ma 3993 px na 1440 i 5613 px na 390 (`k1-51-1440.png`).
- Miejsce: `LeadHistory.tsx:~341` (scalanie kubełków). Naprawa: limit 5 + „pokaż wszystkie zaplanowane (N)”.

### K8 (niska). Projekt CCTV zwinięty zawsze ma podsumowanie „opcjonalny”
- Kroki: #50 po wygranej (projekt „Kwiatex Sp. z o.o.” istnieje): zwinięty blok „Projekt CCTV — opcjonalny” (`f12-won-1440.png`).
- Miejsce: `LeadSideSections.tsx:217` (stały tekst). Naprawa: „1 projekt” / „prośba czeka” / „opcjonalny”.

### K9 (niska). Okno „Oferta z V-Tools”: podpowiedź o rozbudowie zawsze widoczna i przycisk zapisu pod zgięciem na telefonie
- Podpowiedź „Rozbudowa: ile kamer dochodzi” jest widoczna także przy nowym obiekcie (#46, `nowy_obiekt`) (`LeadExternalOffer.tsx:632`). Wystarczy pokazywać ją przy `kind === "rozbudowa"`.
- Na 390 okno ma `scrollHeight 906 > clientHeight 774`, a „Zapisz” jest widoczny dopiero po przewinięciu wnętrza okna (`m1-46-390-dlg-vtools.png`). Stopka nie jest lepka.

### K10 (niska). Drobne niespójności formatu
- Kwoty: `fmtZl` daje „1234,5 zł” (jedna cyfra po przecinku, `LeadHeader.tsx:100-101`) oraz „9900 zł” obok „12 500 zł” (grupowanie `pl-PL` dopiero od 5 cyfr). Już opisane w kontrakcie, nadal widoczne.
- NIP: w „Teraz” „NIP 9482110386” bez kresek, w bloku Klient „948-211-03-86”.
- „Do etapu «Kontakt»”: mianownik licznika zmienia się w trakcie uzupełniania (#50: „1 z 4” → „3 z 4” → „5 z 5”) i nie zgadza się z liczbą widocznych wierszy (4).
- Blok Obiekt przy nowym obiekcie bez danych: „Nowy obiekt / nowy obiekt” (`f1-new-1440.png`).
- „Uzupełnij z NIP-u” zostaje widoczne, gdy karta pisze „Dane szansy zgadzają się z wykazem” (#52 po zapisie NIP-u).

### Spostrzeżenia sprzed przebudowy (nie regresja, do kolejki)
- `/handlowy/leady/abc` (id nieliczbowe): wieczne „Ładowanie szansy…” (`HandlowyLeadDetails.tsx:132`, wczesny `return` bez `setLoading(false)`). Tak samo w starej wersji.
- Szansa w koszu: ten sam ekran co nieistniejąca („Szansa nie istnieje”), bez informacji „w koszu / przywróć”.
- „Wygrana z tą ofertą” jest też przy ofercie-szkicu, a arkusz wygranej szkic blokuje („Najpierw wyślij ofertę klientowi”) (`f11-win-sheet.png`). Warunek `canWin` taki sam jak w starej karcie.
- Po umówieniu wizji w etapie Kontakt akcja główna nadal brzmi „Umów wizję”, choć wizja już jest w „Teraz” (logika `primary` bez zmian).
- Wpis osi czasu przy przejściu przez arkusz braków: „Zmieniono etap: kontakt → wizja” (surowe klucze), obok „Etap: Nowy → Kontakt” (opis z backendu).
- „⋯” na wygranej ze zleceniem dalej proponuje „Nowa oferta” (dawniej tylko na telefonie).

## Tabela kompletności funkcji (stara karta → nowa)

| Funkcja (stara `HandlowyLeadDetails.tsx` @ HEAD) | Gdzie teraz | Wynik |
|---|---|---|
| Powrót „Szanse sprzedaży” | nagłówek | działa |
| Tytuł + edycja dwuklikiem (`lead-title-input`) | nagłówek | działa (zapis, odświeżenie) |
| Główna akcja per etap: Zadzwoń / Zaplanuj kontakt / Umów wizję / Zrób ofertę / Dokończ ofertę / Wygrana — utwórz zlecenie / Dokończ zlecenie / Zlecenie ZL-… | nagłówek + dolny pasek (telefon) | działa we wszystkich etapach (#50, #43, #46, #47, #48, #50 admin); nowa „Wznów” na przegranej działa |
| Nowa aktywność (`lead-plan-activity`) | „Zaplanuj” w nagłówku, dolny pasek | działa |
| Nowa oferta | „⋯”, blok Ofert („+ Wariant”, pusty stan „Zrób ofertę”) | działa (prowadzi do edytora, utworzony szkic OF/2026/11/004) |
| Wygrana (drugorzędna) / Przegrana | nagłówek od etapu Oferta + „⋯” | działa (arkusz wygranej, dialog przegranej z powodem i notatką) |
| „⋯”: Przenieś do…, Edytuj szansę, Usuń (kosz, powód blokady G12) | „⋯” | działa; Usuń przy zleceniu nieaktywne z powodem (#50); usunięcie → lista, potem 404 |
| Stepper: klik = etap, kłódki z liczbą, bramka braków | pasek etapu | działa (#50: Kontakt → Wizja przez arkusz braków), `data-locked` obecne |
| Pigułki etapu / rodzaju / „Wymaga uwagi” | pasek etapu / `lead-kind-pill` / pas „Teraz” (`lead-rotting`) | działa |
| Linia klient · opiekun · źródło | podtytuł nagłówka; źródło w „Szczegółach” | działa |
| `ReadOnlyBanner`, `SalesNoticeBar`, `lead-error` | nad nagłówkiem / pod nagłówkiem | działa (podgląd: baner, brak przycisków) |
| „Co dalej”: braki, pasek n/m, edycja w miejscu, „Uzupełnij (n)” na telefonie, „Warto uzupełnić”, „Przejdź do …” | prawa komórka „Teraz” | działa (telefon, osoba, usługi, rodzaj, pinezka z linku Google Maps, typ instalacji; „Przejdź dalej”) |
| Baner „wygrana bez zlecenia” (`lead-resume-hint`) | kafel „Zlecenie: nie powstało” + `lead-now-note-resume` + „Dokończ zlecenie” | działa (#48) |
| Następny krok (otwórz, zrobione, przełóż), brak kroku z „Zaplanuj” | lewa komórka „Teraz” | działa; zaległe najpierw; „Przełóż” 1d/2d/7d i „Inny termin…” poprawne; podwójny klik „Zrobione” zamyka jeden krok |
| Klient (kontrahent/prospekt, NIP, telefon/e-mail) | blok Klient (`LeadClientCard`) + Osoba kontaktowa | działa; statusy: czynny, nie figuruje, błędny, brak NIP-u; „Uzupełnij z NIP-u” i wpis NIP-u działają |
| Kontakty (lista, gwiazdka, dodaj) | blok Osoba kontaktowa | działa (dodanie „Ewa Testowa” na #47) |
| Oferty (`OfferRow`, otwórz, wygrana przy wielu, + Wariant) | blok Oferty (CRM + V-Tools jedna lista) | działa |
| Projekt CCTV (lista, nowy, prośba/wycofaj, oferta z projektu, blokada) | blok Projekt CCTV (`compact`) | działa (prośba, nowy projekt → designer z `back=`); „Teraz” nie odświeża się (K3) |
| Obiekt (`ObjectFacts`, mapa, `LeadPlanFacts`) | blok Obiekt i zakres | działa (`lead-object-summary`, `lead-plan-facts`, „Mapa”) |
| Wartość (abonament, wdrożenie, ważony, zamknięcie, ostatni kontakt, usługi) | rząd faktów + „Szczegóły szansy” + chipy w Obiekcie | działa |
| Zlecenie (sekcja) | kafel faktów + blok Zlecenie po wygranej | działa |
| Notatka (markdown, edycja `lead-notes-input`) | blok Ustalenia (4 linie + „Pokaż całość”) | działa (zapis, markdown) |
| Aktywności (Zaległe/Dziś/Nadchodzące/Wykonane) | Historia (Zaplanowane / Wykonane) + „Teraz” | działa; edycja i usunięcie z okna wydarzenia odświeżają listę |
| Oś czasu (`activity_log`) | Historia, szare wiersze, filtr „Zmiany” | działa; „Pokaż starsze” do końca (97 → 0) |
| `CalendarEventDialog` (podgląd/edycja/„zaplanuj następną”) | z Historii, „Teraz”, kompozytora | działa (podgląd w trybie tylko do odczytu dla konta podglądu) |
| `LeadGateSheet`, `LeadWinSheet`, `LeadLostDialog`, `LeadMoveSheet` | okna | działają (podwójny klik w arkuszu wygranej → jedno zlecenie ZL-2026-16392) |
| `?win=<offerId>` | strona | działa (otwiera arkusz, czyści parametr) |
| `scrollIntoView` steppera na telefonie | usunięty | bez skutków: na 390 cały pasek etapu mieści się w szerokości |

`data-testid` z listy audytu (§5): wszystkie są w kodzie. W DOM potwierdzone w stanach, w których powinny być (#43–#52), także `lead-title-input`, `lead-contact-form/lastname/save`, `lead-more-*` z `-delete-reason`, `lead-resume-hint`, `lead-kind-pill`, `lead-object-summary/link`, `lead-plan-facts`, `lead-next-*`, prefiksy `lead-overdue/today/upcoming/done-*`, `lead-timeline` (gdy są wpisy), `lead-rotting` (gdy jest komunikat o ciszy). Bloku zwiniętego (np. Oferty w etapie Nowy) nie ma w DOM, więc nie ma też `lead-offers-empty`/`lead-new-offer`. To zgodne z projektem, ale skrypt, który ich szuka, musi najpierw rozwinąć blok.

## Pełne przejście lejka (#50, 1440, właściciel)
Nowa szansa (NIP) → karta „Zaplanuj kontakt” → w „Teraz” telefon klienta (akcja główna zmienia się na „Zadzwoń”), usługa, osoba (kłódki na pasku etapu maleją na bieżąco: 3→2→1→0) → „Przejdź dalej” = Kontakt („Umów wizję”) → wizja umówiona (trafia do „Teraz”) → klik „Wizja” na pasku → arkusz braków (rodzaj, link Google Maps, typ) → Wizja („Zrób ofertę”) → „Zrobione” na wizji → edytor oferty, pusta sekcja (szkic) → karta sama na Oferta („Dokończ ofertę” + „Wygrana” drugorzędna) → „⋯ → Oferta z V-Tools…” (nagłówek „z oferty V-Tools nr VT/2026/200”, akcja główna „Wygrana — utwórz zlecenie”) → „Poproś technika” + „Nowy projekt” → „⋯ → Przenieś do… → Negocjacje” → arkusz wygranej (2 braki uzupełnione w arkuszu) → Wygrany, kafel „Zlecenie ZL-2026-16392”, oferty: V-Tools „Wybrana”, CRM „Odrzucona”. Po każdym kroku nagłówek, „Teraz”, Historia i prawa kolumna odświeżyły się bez przeładowania (wyjątek: K3). Nigdzie nie było dwóch sprzecznych akcji.
Osobno: #49 Przegrana (powód + długa notatka; notatka widoczna pod faktami, oferty/projekt bez akcji) → „Wznów” → arkusz braków / „Przenieś tylko do Nowy”. #43 do kosza → lista, karta 404.

## Uprawnienia
- **Właściciel**: pełna praca, bez błędów 403.
- **Inny handlowiec bez `handlowy/wszystkie`**: cudza szansa daje 404 „Nie znaleziono szansy” (zgodnie z `sales-scope`). W konsoli są tylko 404 z tego żądania.
- **Podgląd** (`view` + `wszystkie`): baner tylko-do-odczytu, brak akcji głównej, „Zaplanuj”, „⋯”, kompozytora, dolnego paska, edycji braków, „Uzupełnij z NIP-u”, „+ Wariant”, projektu. Okno wydarzenia otwiera się w podglądzie (tylko „Zamknij”). Brak błędów 403 i pustych bloków.
- **Kierownik** (`leady: edit` + `wszystkie`): pełna edycja cudzej szansy.

## Telefon 390 i tablet 768/1024
- 390: zakładki Aktywność · Klient i obiekt · Oferty i projekt działają, domyślna zależna od etapu. Dolny pasek nie zasłania końca treści (`pb-28`). Brak poziomego przewijania (`scrollWidth = 390`), także przy nazwie 140 znaków i e-mailu 80 znaków. Arkusze „⋯”, „Zaplanuj”, wygrana i V-Tools mieszczą się w ekranie (V-Tools: K9). Problem: ucinane kwoty (K4).
- 768/1024: układ jednokolumnowy/dwukolumnowy poprawny, ale lepki nagłówek jest wadliwy (K1, K2). Na 768 podpisy etapów są ucięte („Kon…”, „Ne…”).

## Odporność
- Konsola przy wszystkich przebiegach: brak `pageerror`, brak ostrzeżeń React (klucze/stany). Jedyne błędy to oczekiwane 404 (nieistniejąca/cudza/kosz) i 400 `PATCH /leads/49/stage` przy „Wznów” do etapu z brakami (otwiera arkusz braków, tak jak dawniej).
- Podwójne kliknięcia: arkusz wygranej → jedno zlecenie, „Zrobione” → jeden krok, „Zapisz” w kompozytorze → jeden wpis.
- „Wstecz” z edytora oferty → karta w poprawnym stanie. `?win=` czyszczony.
- #52 bez danych: wszystko się renderuje, „Brak następnego kroku”, 0 z 4.
- #51: notatka przycięta do 4 linii, ciąg bez spacji nie rozpycha kolumny, „Pokaż starsze” do końca. Strona bardzo długa (K7).

## Czytelność (ocena, nie błąd)
1. `m2-46-1024-scrolled.png`: na 1024 tytuł zgnieciony do ~170 px przez cztery przyciski, a makieta ma tytuł na pełną szerokość z trzema akcjami. Wygrana + Przegrana + Zaplanuj + ⋯ to nadal cztery przyciski w rzędzie.
2. `a1-46-1440.png`: zaległy krok w „Teraz” na czerwono, a niżej w Historii „Zaplanowane” nie mówi, że jest jeszcze zaległy krok wyżej. Przy 1 zaległym brak pasa „zaległe” (pojawia się dopiero od 2).
3. `k1-51-1440.png`: każdy zaplanowany wiersz ma pełne przyciski „Zrobione” i „+1 dzień” (ok. 90 px). Makieta ma wiersze jednolinijkowe, akcje dopiero przy najechaniu.
4. `h1-after-notes-1440.png`: wiersze osi czasu z długim tekstem („Z oferty V-Tools…: wdrożenie… · abonament… · Wybrano… · Dodano…”) zbite w 2 linie z wielokropkiem, trudno je przeczytać. Lepszy byłby jeden skrót („Wybrano ofertę V-Tools nr …, kwoty z oferty”).
5. `f1-new-1440.png`: panel „Teraz” na świeżej szansie jest wysoki (formularz 3 braków), a lewa komórka „Brak następnego kroku” zostaje w połowie pusta. Puste miejsce pod lewą komórką ma ok. 300 px.
6. `g1-49-lost-1440.png`: przegrana ma szacunek „ok. 380 zł / szacunek” w dużej czcionce (wyszarzony). Na zamkniętej szansie można go zmniejszyć albo zdjąć.
7. `a1-46-1440.png`: „Później, do zlecenia: 1 pole — część uzupełni się z oferty” i „Warto uzupełnić (1)” to dwie podobne, ciche linie jedna pod drugą. Różnica między nimi jest nieczytelna.
8. `m1-46-390-fold.png`: na telefonie pierwszy ekran to nagłówek + fakty + „Teraz”; zakładki są dopiero na ~2. ekranie (zgodnie z makietą, ale „Do etapu” rozwinięte zabiera dużo miejsca).

## Czyste (bez uwag)
Logika akcji głównej i drugorzędnych per etap, bramki etapów i arkusz braków, arkusz wygranej z ofertą V-Tools (kwoty, umowa, kamery, numer na zleceniu), przegrana z notatką i „Wznów”, kosz, „Przełóż” (wszystkie opcje, liczenie od dziś przy zaległych), kompozytor (4 typy, z planowaniem i bez, zachowanie zaznaczenia), filtry Historii, edycja i usunięcie aktywności, NIP (statusy, uzupełnianie, wpis na szansie bez NIP-u, zgodność z wykazem), V-Tools (dodanie z „⋯”, źródło kwot w nagłówku), uprawnienia (404 dla cudzych, czysty tryb podglądu), dolny pasek i zakładki na 390, brak błędów w konsoli.

Nie sprawdzone: załączniki do aktywności (żadne wydarzenie w kopii ich nie ma, okno wydarzenia bez zmian), tryb ciemny, kafel V-Tools przy wyłączniku (sprawdzone wcześniej w pkg-f).

## Naprawy (2026-11-28, po teście)

Weryfikacja: oba `tsc` czyste; na kopii bazy (`test-on-copy`) zielone: `test-leads`, `test-sales-calendar` (+ nowy blok 6b), `test-sales-calendar-perms`, `test-lead-external-offer`, `test-lead-order`, `test-note-mentions`. Przeglądarka na kopii `scratchpad/fix-k/db` (poczta i podjazdy wyłączone, bez `VAPID_*`), backend :4033, skrypty `scratchpad/fix-k/s1–s3.cjs`, zrzuty `scratchpad/fix-k/s*.png` (390/768/1024/1280/1440, góra i po przewinięciu, #46 i #51).

- **K1 + K2: wąska lepka belka.** Tytuł, linia klienta i fakty przewijają się normalnie. Lepka jest tylko belka `lead-sticky-bar` (52 px): tytuł w jednej linii z wielokropkiem, pełny tytuł w `title`, akcja główna `lead-sticky-primary`, „Zaplanuj” (`lead-sticky-plan`, poniżej xl sama ikona) i „⋯” (`lead-sticky-more`). Belka pojawia się dopiero wtedy, gdy tytuł zjedzie pod krawędź: kotwica `sticky` o zerowej wysokości pod tytułem, więc treść nie skacze. Na 768–1023 belka przykleja się pod paskiem aplikacji (`top-16`), od `lg` do góry (`top-0`). `Layout.tsx` bez zmian. Pomiar po przewinięciu: belka 52 px na 768/1024/1280/1440 (#46 i #51), akcja główna widoczna i klikalna (`elementFromPoint`). Tytuł w nagłówku ma `basis-[18rem]`, więc przy braku miejsca akcje schodzą pod tytuł i słowa nie łamią się w środku. Poniżej xl „Wygrana/Przegrana” (drugorzędne) są tylko w „⋯”, więc w rzędzie stoją 3 przyciski. Fakty i pasek etapu stoją obok siebie dopiero od xl, a węziej pasek etapu jest pod faktami (na 1024 pełne podpisy etapów).
- **K3.** `LeadProjectSection`: „Wyślij prośbę” (oba miejsca) i „Wycofaj prośbę” wołają `onLeadChanged()`. Sprawdzone: `lead-now-note-request` 0 → 1 po wysłaniu → 0 po wycofaniu, bez przeładowania.
- **K4.** Telefon: abonament i wdrożenie w 2 kolumnach, termin/zlecenie pod nimi (`col-span-2`, od md `contents`). Wartość faktu nie ma już `truncate`, kwota ma `whitespace-nowrap`, jednostka „/ mies.” może zejść niżej. Na 390: „1 234,50 zł”, „98 765,43 zł” w całości.
- **K5: prawdziwa notatka, bez migracji.** Kalendarz nie ma samodzielnych notatek: notatka (`calendar_event_notes`) zawsze wisi na wydarzeniu, a typ „notatka” to kafelek wskazujący ją przez `noteId`. Dlatego dodałem punktowo w `src/lib/calendar-mutations.ts` **notatkę szansy**: typ `notatka` bez `noteId` jest dozwolony wyłącznie w dziale handlowym z `leadId` (`parseInput`, `assertRefs`, `createEvent` zwykłą ścieżką, `updateNoteEvent` zmienia tylko dzień/status, treść zostaje). Bez szansy albo w dziale technicznym nadal 400. Kompozytor zapisuje „Notatkę” jako `type: "notatka"`, cały dzień, `status: done`, z handlowcem. Efekt: w Historii „· notatka” z czasem zapisu („2 min temu”, `createdAt`, nie północ), w `/handlowy/aktywnosci` znajduje ją filtr „Notatka”, w kalendarzu to całodniowy kafel notatki (nie 15-minutowe „Zadanie ✓”), nie jest następnym krokiem ani zaległą. W `CalendarEventDialog.tsx` (punktowo, poza listą plików paczki) dodałem podgląd treści notatki szansy (`lead-note-body`) zamiast „Notatka źródłowa niedostępna”, a walidacja edycji nie żąda wskazania notatki. Test: `scripts/test-sales-calendar.ts` blok 6b (201, `noteId` null, cały dzień, handlowiec, nie w upcoming/overdue, PUT nie zmienia treści, 400 bez szansy, 400 w technicznym, 400 na dziennik notatek). Starych notatek zapisanych jako „zadanie” nie konwertowałem.
- **K6.** Odmiana przez `pluralPl` („2 zaległe aktywności”, „5 zaległych aktywności”), tekst: „… — najstarsza wyżej, pozostałe w Historii.”
- **K7.** „Zaplanowane” pokazuje 5 pozycji, przycisk `lead-planned-more`: „Pokaż wszystkie zaplanowane (N)” / „Zwiń zaplanowane”. W nagłówku sekcji dopisek „· najbliższy krok jest wyżej, w „Teraz”” (uwaga czytelności 2).
- **K8.** Podsumowanie zwiniętego „Projekt CCTV” bierze dane z `GET /leads/:id/projects`: „1 projekt” / „N projekty” / „prośba czeka” / „opcjonalny” (#50: „1 projekt”).
- **K9.** Podpowiedź „Rozbudowa: ile kamer dochodzi” pokazuje się tylko przy `kind === "rozbudowa"` (nowy prop `leadKind`). Na telefonie stopka okna jest lepka, a „Dodaj ofertę” widać bez przewijania (390×844: przycisk na 677–721 px).
- **K10.** `fmtZl`: tysiące zawsze rozdzielone twardą spacją, grosze zawsze dwiema cyframi („9 900 zł”, „1 234,50 zł”). Ten sam formatter działa w karcie V-Tools. NIP w „Teraz” jest formatowany (`formatNIP`). Licznik „n z m” liczy widoczne wiersze (braki + spełnione), a nie `r.total` z backendu. „Nowy obiekt / nowy obiekt” zastąpiony samym nagłówkiem. „Uzupełnij z NIP-u” znika, gdy dane zgadzają się z wykazem.
- Dodatkowo (sprzed przebudowy): `/handlowy/leady/abc` od razu pokazuje „Nie znaleziono szansy” zamiast wiecznego ładowania.

### Otwarte
- Telefon/Spotkanie/Mail z kompozytora nadal zapisują się jako wykonane wydarzenie w chwili zapisu. Pole „kiedy” do decyzji.
- Notatka szansy liczy się w zakładce „Wykonane (N)” w `/handlowy/aktywnosci` (jako notatka, nie zadanie). Jeśli ma tam nie być, potrzebna jest decyzja.
- Uwagi czytelności niewdrożone: 3 (wiersze zaplanowane jednolinijkowe, akcje dopiero po najechaniu), 4 (skrót długich wpisów osi czasu V-Tools), 5 (puste miejsce pod „Brak następnego kroku”), 6 (mniejszy szacunek na przegranej), 7 (dwie podobne linie „Później, do zlecenia” / „Warto uzupełnić”), 8 (pierwszy ekran telefonu). Pozostałe spostrzeżenia sprzed przebudowy (kosz, „Wygrana z tą ofertą” przy szkicu, „Umów wizję” po umówieniu, surowe klucze etapu w osi czasu, „Nowa oferta” na wygranej ze zleceniem) też zostają w kolejce.
