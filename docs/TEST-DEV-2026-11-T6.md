# Test na dev 2026-11-27 — T6: końcowy adwersarz przed wydaniem (designer: scalanie tekstu; formularz zlecenia)

## WERDYKT: można wypchnąć (0 KRYTYCZNYCH, 0 WYSOKICH, 0 ŚREDNICH, 3 NISKIE)

Poprawki D5 (designer) i F3 (formularz) działają na żywym serwerze dev. Tekst scala się po cichu tylko przy zmianach rozłącznych. W każdym innym przypadku pojawia się okno, a przegrana wersja trafia do „Wersji” w całości: sprawdziłem jej treść w API i przez „Przywróć” w UI. W żadnym scenariuszu tekst nie zginął po cichu ani nie został rozcięty. Oba „zgubione” z sesji losowych D5 sprawdziłem niezależnie i oba okazały się artefaktami harnessu, nie utratą danych. Przy normalnej pracy okna się nie pojawiają: 0 przy różnych elementach, 0 przy różnych akapitach jednego opisu i 0 dla jednej osoby. Okno pojawia się dopiero, gdy dwie osoby piszą w tym samym miejscu. Trzy sesje losowe po 110 akcji na osobę dały 0 zgubionych (2 „zgubione” według harnessu w sesji 3 to tokeny rozcięte decyzją w oknie; obie części są w „Wersjach” i na serwerze), 0 duplikatów i 0 niezasadnych okien, bez PAGEERROR. Strony zgadzają się z serwerem. Formularz zlecenia przy 1440 i 390 px: F2-1…F2-6 i wejścia z szansy są poprawne, ramka „Zmieniono obiekt” nie pojawia się fałszywie i nie da się w niej utknąć. Regres skrótowy jest czysty: 0 PAGEERROR, 0×5xx w przeglądarce i w `/tmp/alfa-backend.log`.

NISKIE (żadna nie blokuje wydania):
- **T6-1** (nowe w F3): w notce „Ten kontrahent ma już w kartotece 33 obiektów” jest zła forma liczby mnogiej (powinno być „33 obiekty”);
- **T6-2** (stan sprzed T6): gdy druga osoba wybierze „Nadpisz moją”, tekst autora przegranej wersji znika mu spod kursora. Autor widzi tylko ogólny komunikat „Wczytano zmiany innej osoby”;
- **T6-3** (stan sprzed T6): szansa, dla której zlecenie założono formularzem, zostaje na etapie „Negocjacje” z głównym przyciskiem „Wygrana — utwórz zlecenie”.

Środowisko:
- HEAD 65b5c3b + niezacommitowane T2/D3/D4/D5/F3;
- żywy dev: front :4000, backend :4001, `data/alfa.db`. Backend nie restartował się w trakcie testu: w logu jest 1 start, a odpowiedzi to 3877×200, 107×201, 214×409, 1×401, 0×5xx;
- konta `t2-tech` (A) i `t2-tech2` (B) w designerze, `t2-admin` w formularzu (tokeny z `accounts.json`);
- headless Chromium 1243 (libs ze scratchpadu);
- harness: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/t6/`. Przeniosłem tam harness T5 (`lib/ui/sess/t5/d5.mjs`) i F3 (`fe.mjs` → `t6fe.mjs`) z prefiksem „T6-” i dopisałem:
  - `t6tx.mjs`: tekst, obie decyzje, przegrana wersja w API i UI;
  - `t6freq.mjs`: częstość okien;
  - `t6d5case.mjs`: przypadki D5;
  - `mprop.cjs`: niezależny test własnościowy `mergeText`;
  - `t6fx.mts`: fikstury formularza na żywej bazie;
  - `winchk.mjs`, `snaps.mjs`: analiza okien i wersji.
- wyniki: `t6tx.txt`, `t6freq.txt`, `t6d5.txt`, `t6p3b.txt`, `t6d5case.txt`, `sess{1,2,3}.{log,json,out}`, `fe-d.out`, `fe-d2.out`, `fe-d3.out`, `fe-m.out`, zrzuty `t1-*`, `t1j-*`, `t12-public-*`, `lead-117.png`.

**Dane testowe do przywrócenia kopią bazy:**
- projekty monitoringu „T6- …” (id 263–~300), ich wersje i kopie automatyczne;
- kontrahenci „T6-d/T6-m Klient Jeden” (1081, 1082), obiekty 1920–1927, szanse 117–124 (wstawione bezpośrednio do `data/alfa.db` skryptem `t6fx.mts`, bez migracji);
- zlecenia z formularza, z okna i publiczne („T6-…”, m.in. 478, 485, 497);
- nowi kontrahenci i obiekty „T6-… Nowy/Publiczny”;
- kartoteka obiektów T6 po „Wprowadź”.

Prawdziwych obiektów nie zmieniałem. Obiekty NOW-BUD były tylko czytane i wybierane w formularzu, bez zapisu. Maili nie wysyłałem.

---

## CZĘŚĆ A — designer

### A1. Scenariusze tekstowe T5: przed (T5) / po (T6, żywy dev)

Metoda (`t6tx.mjs`):
1. Zapis A jest wstrzymany (PUT → 503). A robi swoją edycję prawdziwymi klawiszami, B robi swoją i zapisuje.
2. A odzyskuje sieć i scala.
3. Każdy przypadek kolizyjny przechodzi w dwóch przebiegach: „Nadpisz moją” i „Wczytaj jego wersję”.
4. Przegraną wersję sprawdzam na dwa sposoby: przez API (`/monitoring/snapshots/:id`, pole `info` musi być równe tekstowi przegranej strony) i w UI (zakładka „Wersje” u A → „Przywróć” → pole opisu musi być równe przegranej).

| # | przypadek | T5 (przed D5) | T6: wynik | T6: przegrana wersja |
|---|---|---|---|---|
| TX1 / T5-1 | A usuwa „brama. ”, B wstawia „pilnie ” w tym miejscu | „Uwagi: brama. Szlaban.”, bez okna (utrata obu) | okno „Opis obiektu”; mine → „Uwagi: Szlaban.”, theirs → „Uwagi: pilnie brama. Szlaban.” | 1 wersja, treść = przegrana, „Przywróć” zgodne (×2) |
| TX2 / T5-1 | A Ctrl+A + nowy opis ‖ B „PILNE: ” na początku | „Zupełnie nowy tekst Aobiektu.” | okno; wynik = wybrana strona | OK ×2 |
| TX3 / T5-1 | A „kota”→„psa” ‖ B „rudego ” przed „kota” | „Ala ma psego kota” | okno; „Ala ma psa” / „Ala ma rudego kota” | OK ×2 |
| EMOJI / T5-1 | A 😀→😁 ‖ B 😃 przed 😀 | „a😁😀b” | okno; „a😁b” / „a😃😀b” | OK ×2 |
| TX9 | role odwrotne do TX1 | „Uwagi: pilnie Szlaban.” (po cichu) | okno | OK ×2 |
| TX5 | A usuwa zdanie ‖ B pisze w nim | okno | okno | OK ×2 |
| TX6 / T5-2 | „Kam” + A „era” ‖ B „ery” | „Kameryera” | okno; „Kamera” / „Kamery” | OK ×2 |
| TX7 / T5-2 | puste pole, oboje piszą | „Tekst BTekst A” | okno; „Tekst A” / „Tekst B” | OK ×2 |
| TX4 | różne miejsca, polskie znaki, emoji | OK | bez okna, „Ąę 🚧 Opis bazowy. zażółć 😀” | 0 wersji |
| TX8 | B wkleja 4,6 tys. znaków na początku ‖ A pisze na końcu | OK | bez okna, całość + „Środek. koniecA” (4595 zn.) | 0 wersji |
| ROZL1 (nowy) | A usuwa „brama. ” ‖ B wstawia 1 znak dalej („S|zlaban”) | — | bez okna, „Uwagi: SNowy zlaban.” (rozłączne, 1 znak odstępu) | 0 wersji |

19/19 OK, 0 PAGEERROR. Nazwy wersji to „Wersja innej osoby sprzed nadpisania (27.11.2026, 11:37:57)” i „Moja wersja przed wczytaniem cudzej (…)”, a meta na liście pokazuje „27.11.2026 11:37 · kopia automatyczna” w czasie lokalnym.

**Niezależny test własnościowy** (`mprop.cjs`, inna wyrocznia niż D5). Funkcję `mergeText` wyciąłem z żywego `designer.html` po znacznikach. Dane: 60 000 losowych par edycji (polskie znaki, emoji, `\n`), z czego 59 438 nietrywialnych. Wyniki:
- 34 388 scaleń automatycznych:
  - **0 cichych wyników przy kolizji zamiarów**;
  - każdy wynik zawiera obie wstawki w całości i ma długość |A|+|B|−|baza|;
  - wynik jest symetryczny: A∘B = B∘A;
  - 0 rozciętych par surogatów;
- 25 050 kolizji, w tym 1307 (ok. 2%) przy zamiarach formalnie rozłącznych. Wszystkie to niejednoznaczności powtarzających się znaków na styku (np. baza „a”, A wstawia „a\n” na początku, a diff widzi to jako „\na” na końcu). Okno jest wtedy nadmiarowe, ale nic nie ginie. Zgodne z regułą „nigdy cichy wynik”, nie zgłaszam.

### A2. „Zgubione” z sesji losowych D5: niezależna weryfikacja

Bazy kopii D5 już nie ma (`test-on-copy` sprząta), więc wykorzystałem trzy źródła:
- logi i JSON-y D5 (`scratchpad/fd5/sess{1,3}.*`);
- deterministyczne odtworzenie obu przypadków na żywym dev (`t6d5case.mjs`);
- przebiegi tych samych seedów 1 i 3 na żywym dev (A5).

**Sesja 1 D5: token „ [A9194966]” rozcięty.** Odtworzenie: opis „Opis.”. B jest offline i dopisuje „ [B123]” na końcu. A dopisuje na końcu „ [A91949” i robi pauzę, w której jego zapis przechodzi. B wraca, dostaje okno „Opis obiektu” i wybiera „Nadpisz moją”. Potem A dopisuje „66]”. Trzy warianty:

| wariant | co wpisał A | pole A po decyzji B | okno u A | serwer na końcu | „Wersje” |
|---|---|---|---|---|---|
| A pisze dalej bez pauzy (fokus cały czas w polu) | „ [A91949” + „66]” | „Opis. [A91949” (jeszcze bez zmian B) | **tak**, „Opis obiektu” (zasadne: ten sam punkt) | po „Nadpisz moją”: „Opis. [A9194966]” | „Opis. [A91949” (od B) + „Opis. [B123]” (od A) |
| jak wyżej, A wybiera „Wczytaj jego wersję” | to samo | to samo | tak | „Opis. [B123]” | „Opis. [A91949” + **„Opis. [A9194966]”** (cały tekst A) |
| A wraca do okna i zdarzenie `focus` wczytuje zmiany (jak w D5) | to samo | **„Opis. [B123]”**: połowa tokenu znika spod kursora, toast „Wczytano zmiany innej osoby (zapis z 11:54).” | nie | „Opis. [B123]66]” | „Opis. [A91949” (wszystko, co A miał na serwerze przed decyzją B) |

Wniosek: **to nie jest cicha utrata.** Okno pojawiło się u B, a B świadomie wybrał „Nadpisz moją”. Cały zapisany tekst A („ [A91949”) jest w „Wersjach”, a reszta („66]”) jest na serwerze. D5 opisało ten przypadek poprawnie. Słabość widzę tylko w komunikacie dla A (T6-2).

**Sesja 3 D5: nazwa „K15” → „K13”.** W logu D5 (`fd5/sess3.log:107–161`) kamera `c179577460245820` przechodzi taką drogę: B dodaje ją (nazwa domyślna), zmienia nazwę na „B-4604”, a potem cofa to Ctrl+Z, więc wraca domyślne „K15”. Później kamera dostaje numer 13 i nazwę „K13”. Odtworzenie na żywym dev:
1. B dodaje kamerę: „5:K5”.
2. Nazwa „B-4604”, potem Ctrl+Z: „5:K5”.
3. A usuwa K1.
4. Na serwerze jest „4:K4” (`autoRenumber:true`), a lista to `1:K1, 2:K2, 3:K3, 4:K4`.

Nazwa domyślna „K<num>” to pochodna numeru (`designer.html:5136–5139` `camAutoName`, `:2607–2613` `renumberCameras` aktualizuje tylko nazwy domyślne). Użytkownik nie wpisał „K15”, a nazwę wpisaną ręcznie („B-4604”) sam cofnął. **Nie ma tu utraty.** To artefakt `claimFromDiff`, który traktuje cofnięcie do nazwy domyślnej jak roszczenie do napisu.

### A3. Częstość okien przy normalnej pracy (`t6freq.mjs`)

Dwie osoby piszą jednocześnie po 9 tokenów (opóźnienie 70 ms na znak). Co 3 tokeny jest pauza 6,5 s, więc scalenia zachodzą przy fokusie w polu. Notatki kamer zapisują się po opuszczeniu pola, więc w pauzie użytkownik klika obok i wraca.

| # | sytuacja | okna | wersje | wynik |
|---|---|---|---|---|
| F1 | A opisuje K1, B opisuje K2 (notatki) | **0** | 0 | wszystkie tokeny w swoich notatkach, w kolejności |
| F1b | A notatka K1, B opis obiektu | **0** | 0 | OK |
| F2 | ten sam długi opis (3 akapity): A na końcu akapitu 1, B na końcu akapitu 3 | **0** | 0 | wszystkie tokeny A w akapicie 1, B w akapicie 3, w kolejności; kursor trzyma się miejsca |
| F3 | ten sam opis, to samo miejsce (koniec akapitu 1 u obu) | **3** (zasadne) | 3 | 0 zgubionych. Część tokenów B jest tylko w „Wersjach” (decyzja „Nadpisz moją”). 2 tokeny nie zostały wpisane, bo okno blokowało klawiaturę (bramka D4) |
| F4 | jedna osoba, opis, 12 tokenów z pauzami | **0** | 0 | OK |
| F4b | jedna osoba, notatka kamery | **0** | 0 | OK |

### A4. T5-3, T5-4, godziny

| test | wynik |
|---|---|
| T5-3: pasek „dwa rozmieszczenia” po 3 kolejnych zwykłych scaleniach u tej samej osoby | **zostaje** za każdym razem (`t6d5.txt`) |
| T5-3: ponowne „Ułóż perymetr” na tym obszarze | pasek znika, na serwerze jeden komplet (4) |
| T5-3: „×” i kolejne scalenie | pasek nie wraca |
| T5-4: A perymetr z100, B (offline) perymetr z101 (`t5.mjs p3b`) | **bez okna** u A i B, oba komplety na serwerze (4 + 3), brak paska |
| T4-7: godzina w „Wersjach” | `createdAt` „2026-11-27 10:50:35” (UTC) → lista „27.11.2026 11:50” = czas lokalny |
| T5-5: plik awaryjny JSON | `monitoring-t6-czas-moja-wersja-2026-11-27-11-50.json` = czas lokalny |
| godziny w nazwach wersji automatycznych i w oknie („zapis z 11:52”) | lokalne |

### A5. Sesje losowe (seedy 1–3 jak w T5/D5, 105 akcji + zakłócenia na osobę)

Prawdziwe kliknięcia i klawisze. Pisanie z pauzą w środku tokenu, a do tego offline, 401, odświeżenie, zamknięcie karty, zgubiona odpowiedź PUT i pisanie + zamknięcie karty po 300 ms. Decyzje w oknach losowe. Sesje 1 i 2 szły równolegle, potem sesja 3 (równolegle z innymi testami).

| sesja | min | akcji A/B (skuteczne) | roszczeń | utrzymane / nadpisane / odrzucone decyzją (są w „Wersjach”) | **zgubione** | duplikaty / bliźniaki | strony = serwer | okna zasadne / niezasadne | PAGEERROR | PUT·409 A / B |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 12,8 | 110/110 (110/110) | 222 | 123 / 95 / 3 | **0** | 0 / 0 | tak | 6 / 0 (5× tekst, 1× „K4” położenie) | 0 | 150·31 / 151·35 |
| 2 | 12,2 | 110/110 (110/110) | 222 | 116 / 104 / 1 | **0** | 0 / 0 | tak | 4 / 0 (3× tekst, 1× kamera zmieniona/usunięta) | 0 | 155·39 / 152·29 |
| 3 | 12,9 | 110/110 (110/110) | 222 | 127 / 92 / 0 (+2 rozcięte, patrz niżej) | **0** (harness: 2) | 0 / 0 | tak | 3 / 0 (2× tekst, 1× notatki „K7”) | 0 | 158·37 / 144·37 |

**Sesja 3: dwa „zgubione” według harnessu.** Oba to rozcięty token „typeSlow” (`part.mjs`: najdłuższy prefiks i sufiks w wersjach i na serwerze). Mechanizm jest ten sam co w sesji 1 D5:
- „ [B379850]”: w pauzie w środku tokenu u B pojawiło się zasadne okno „Opis obiektu” (oboje dopisali na końcu), a B wybrał „Wczytaj jego wersję”. Część „[B37985” jest w całości w „Moja wersja przed wczytaniem cudzej (12:00:50)”, a ostatnie klawisze poszły już po oknie;
- „ [B9979585]”: okno pojawiło się u A, który wybrał „Nadpisz moją”. Część „[B99795” jest w „Wersja innej osoby sprzed nadpisania (12:01:37)”, a dopisane potem przez B „85]” jest na serwerze („…[A7958978]85]”). To dokładnie przypadek T6-2, który w 3 sesjach wystąpił raz.

Nic nie zginęło po cichu: każda wpisana i zapisana część jest na serwerze albo w „Wersjach”, a za każdym razem ktoś widział okno i podjął decyzję.

Okna tekstowe sprawdziłem ręcznie (`winchk.mjs`, `snaps.mjs`): we wszystkich obie osoby dopisały na końcu opisu między scaleniami (ten sam punkt), więc okno jest zasadne według reguły. Jedyny „błąd” konsoli to `NATIVE beforeunload` przy celowym zamknięciu karty z niezapisanym tekstem, bez PAGEERROR.

---

## CZĘŚĆ B — formularz `/orders/formularz` i okno „Nowe zlecenie” (1440 i 390 px)

Fikstury (`t6fx.mts`), osobny komplet dla każdej szerokości („T6-d”, „T6-m”):
- kontrahent;
- obiekty: A (kamery 4 + SSWiN, ZDW 1000), B (kamery 10, GI, OFI), D (pusty), E (kamery 3, ZDW 500);
- szanse: rozbudowa na A, bez obiektu, odnowienie na B, rozbudowa ze złym obiektem D.

F2-6 sprawdzałem na **prawdziwych** danych NOW-BUD (NIP 8971903051, 33 obiekty SAFETOWER). Harness `t6fe.mjs` (z F3, przepięty na żywy dev). Wyniki: 1440 px `fe-d.out` + `fe-d2.out` + `fe-d3.out`, 390 px `fe-m.out` (71/71 OK).

### B6. Wejście z szansy

| krok | 1440 | 390 |
|---|---|---|
| `?leadId=` rozbudowa z obiektem A → od razu „Rozszerzenie usługi” z A, baner szansy, osoba zlecająca z szansy | OK | OK |
| Płatnik z kartoteki tylko do odczytu, krok „Obiekt z kartoteki” zamiast mapy, nazwa A tylko do odczytu | OK | OK |
| Zakres: kamery i SSWiN zablokowane, GI/OFI z szansy, abonament 1600 → kamery 6, GI 300, podgląd „OFI nowa, GI nowa, Kamery 4 → 6”, bez ramki, bez poziomego przewijania | OK | OK |
| Zapis: payload `leadId`, `objectId=A`, `createObject:false`, 201 → ekran ostrzeżeń (OFI bez „w tym OFI”) → „Otwórz zlecenie” → karta | OK | OK |
| „Wprowadź do kartoteki” → kartoteka A: kamery 6, GI 300, OFI, SSWiN, ZDW 1300 (= podgląd) | OK | OK |
| Szansa: `orderId` ustawione; karta szansy pokazuje sekcję „Zlecenie ZL-2026-27296” z linkiem i wpis na osi „Utworzono zlecenie … z szansy” (`lead-117.png`) | OK | OK |
| Drugie zlecenie z tej samej szansy: już przy wejściu notka „Ta szansa ma już zlecenie — zapis zostanie odrzucony…”, a po wysłaniu 409 z komunikatem na ekranie „Szansa „T6-d rozbudowa na A” ma już zlecenie — otwórz istniejące zamiast zakładać drugie” | OK | OK |
| Szansa bez obiektu → „Nowy obiekt”, NIP z szansy | OK | OK |
| Odnowienie z obiektem → „Nowy obiekt” po staremu + notka `zlecenie-lead-renewal`, bez błędu | OK | OK |
| Zły obiekt w szansie → ręcznie „Nowy obiekt”: notka „zapis założy NOWY obiekt”, pola obiektu puste, płatnik z szansy | OK | OK |
| **Sprzedaż jednorazowa** na istniejącym E (rozszerzenie, zakres bez zmian, bez abonamentu, uwaga „dysk 4 TB”): podgląd „Bez zmian usług i kamer”, bez ramki, 201 bez `monthlyAmount`, karta zlecenia bez „Wprowadź”, kartoteka E bez zmian | OK | OK |

Dodatkowo sprawdziłem, co się stanie po kliknięciu „Wygrana — utwórz zlecenie” na szansie, która ma już zlecenie z formularza. Arkusz pokazuje „Szansa ma już zlecenie ZL-… — drugiego nie zakładamy.” i „Otwórz zlecenie →”. Działa poprawnie, ale patrz T6-3.

### B7. F2-1…F2-6: przed (F2) / po (T6)

| # | F2 (przed) | T6 1440 | T6 390 |
|---|---|---|---|
| F2-1 rozszerzenie → „Nowy obiekt” | w payloadzie NIP i nazwa A, duplikat obiektu | OK: NIP, nazwa płatnika i nazwa obiektu nowego trybu zostają, w payloadzie nic z A; w drugą stronę payload D nie ma nic z nowego trybu | OK |
| F2-2 zmiana obiektu przy wpisanych kwotach | 4000/12/300 z B lądowały na D | OK: ramka „Zmieniono obiekt — sprawdź zakres i kwoty…” z wartościami, zakres przeliczony dla D, zapis zablokowany z komunikatem; „Wyczyść” → zapis bez kwot; „Zostaw” → świadome 2500 | OK |
| F2-2 dialog | stan sprzed | OK: ramka A→B, blokada, powrót na A zdejmuje ramkę, zapis E bez regresu (kamery 6, GI 200) | OK |
| F2-3 wejście z szansy | „Nowy obiekt” z pinezką | OK (B6) | OK |
| F2-4 / F2-5 zapis przy nieświeżych okresach (opóźnienie 4 s) | przycisk aktywny | OK: kreator „Wczytuję usługi obiektu…” nieaktywny, potem „Wyślij zlecenie”; dialog: nieaktywny „Utwórz” + „Odświeżam usługi obiektu… (poniżej stan z poprzedniego wczytania)” | OK |
| F2-6 duplikat, prawdziwe dane NOW-BUD | fałszywe alarmy | OK: „SAFETOWER (NOW-BUD) Nowa wieża” → brak „taki obiekt już jest”, tylko notka o 33 obiektach z listą do wyboru (wybór GAŁÓW → rozszerzenie); „ul. Akacjowa 12, Opole” ≠ Gałów → brak; „Akacjowa, Gałów” bez numeru → brak; bez NIP, „Akacjowa, Opole” → brak; „ul. Brylantowa 21, Dobrzykowice” → podpowiedź „SAFETOWER (NOW-BUD) Dobrzykowice”; cała nazwa inną wielkością liter → podpowiedź GAŁÓW | OK |

### B8. Ramka „Zmieniono obiekt”: fałszywe alarmy i utknięcie

| test | 1440 | 390 |
|---|---|---|
| Pierwszy wybór obiektu (bez kwot) → brak ramki; kwoty wpisane po wyborze → brak ramki | OK | OK |
| Świeży kreator w trybie „Nowy obiekt” z kwotami → brak ramki | OK | OK |
| Wejście z szansy (kwota z szansy) → brak ramki | OK | OK |
| Edycja istniejącego zlecenia w oknie („Edytuj” na liście) → brak `order-object-changed`, zapis PUT 200 | OK | OK |
| A (kwoty) → B → D → „Nowy obiekt” → A: ramka na B, D i „Nowy”, znika po powrocie na A | OK | OK |
| „Zostaw” na B → zmiana na D znów pyta → „Wyczyść” → przycisk aktywny, zapis 201 na D bez kwot | OK | OK |
| Edycja kwoty po zmianie obiektu nie zatwierdza ramki. Na ostatnim kroku zapis jest zablokowany z komunikatem, ale ramka jest u góry formularza, a „Zostaw” odblokowuje zapis (201, kwota 1500) | OK | OK |

Nie udało się utknąć z zablokowanym zapisem: z każdego stanu prowadzi „Wyczyść” albo „Zostaw” na bieżącym kroku.

### B9. Regres skrótowy

| test | 1440 | 390 |
|---|---|---|
| Kreator: nowy kontrahent + nowy obiekt → 201 `createObject:true` | OK | OK |
| Okno „Nowe zlecenie”: nowy kontrahent + nowy obiekt → 201 | OK | OK |
| Edycja zlecenia (okno) → PUT 200 | OK | OK |
| `/formularz/zlecenie` bez sesji: renderuje „Krok 1 z 7”, bez przełącznika trybu, bez zapytań o kartotekę (tylko `maintenance/status` i `auth/me`), bez poziomego przewijania; POST `/public/order-intake` → 201 | OK | OK |
| PAGEERROR / 5xx (przeglądarka, bez `/company-lookup`) | 0 / 0 | 0 / 0 |
| `/tmp/alfa-backend.log` z czasu testu | 0×5xx, 1 start | |

Dwa BŁĘDY w pierwszym przebiegu 1440 (`fe-d.out`) to wady harnessu, poprawione i przepuszczone ponownie:
- T1i: regex szukał „Zlecenie”, a nagłówek ma CSS uppercase. Zlecenie jest na karcie (`lead-117.png`);
- T9: fikstura A dostała już GI w T1, więc przycisk GI w oknie był słusznie zablokowany. Przepięte na E, T9 8/8 OK.

---

## Zarzuty

### T6-1 — NISKA (nowe w F3, regres tej fali): zła odmiana „N obiektów” w notce o obiektach kontrahenta
Kroki: kreator `/orders/formularz`, płatnik NIP 8971903051 (NOW-BUD, 33 obiekty), przejście do następnego kroku. Notka „Ten kontrahent ma już w kartotece **33 obiektów**.” Poprawnie: „33 obiekty” (tak samo 22–24, 32–34…).
Gdzie: `frontend/src/components/OrderIntakeForm.tsx:1262` (`payerObjects.length < 5 ? "obiekty" : "obiektów"`).
Kierunek: zwykła reguła polskiej liczby mnogiej (n%10 w 2..4 i n%100 nie w 12..14 → „obiekty”).

### T6-2 — NISKA (stan sprzed T6, semantyka „Nadpisz moją” z T2/D3): autor przegranej wersji dostaje tylko ogólny toast
Kroki (`t6d5case.mjs`, wariant `POKE`):
1. B offline dopisuje na końcu opisu.
2. A dopisuje w tym samym miejscu, a jego zapis przechodzi.
3. B dostaje okno i wybiera „Nadpisz moją”.
4. A z fokusem w polu wraca do okna (zdarzenie `focus`).

Wynik: tekst A znika mu spod kursora (w sesji losowej 3 zdarzyło się to raz: „[B99795” → „…]85]”), a jedyny sygnał to toast „Wczytano zmiany innej osoby (zapis z 11:54).” Tekst A jest w „Wersjach” w całości („Wersja innej osoby sprzed nadpisania”, utworzona przez B), więc to **nie** jest utrata danych. A nie dowiaduje się jednak, że jego zmiana przegrała ani gdzie jej szukać. Gdy A pisze dalej, dopisuje do wersji B (dokładnie przypadek z sesji 1 D5).
Gdzie: `frontend/public/monitoring/designer.html:5428–5431` (`srvApplyRemote`, gałąź `clean`).
Kierunek: gdy po wczytaniu z mojego stanu znika tekst, który zapisałem sam, toast powinien mówić wprost, że inna osoba nadpisała moje zmiany i są one w „Wersjach”. Można też dać przycisk „Pokaż”.

### T6-3 — NISKA (stan sprzed, backend bez zmian w F3): szansa ze zleceniem z formularza zostaje w „Negocjacjach”
Kroki: zlecenie z `/orders/formularz?leadId=` (B6) → karta szansy. Etap to dalej „Negocjacje”, a główny przycisk to „Wygrana — utwórz zlecenie”. W „Co dalej” wisi „brakuje 3 rzeczy” (termin, liczba kamer, długość umowy), chociaż sekcja „Zlecenie ZL-…” obok pokazuje, że zlecenie jest. Kliknięcie w przycisk jest bezpieczne: arkusz mówi „Szansa ma już zlecenie… drugiego nie zakładamy” i daje link.
Gdzie: `frontend/src/pages/HandlowyLeadDetails.tsx:414–424` (główna akcja zależy od `stage`, a nie od `hasOrder`). Etapu po `POST /orders` z `leadId` backend nie zmienia.
Kierunek: przy `hasOrder` główna akcja „Zlecenie ZL-…” niezależnie od etapu. Można też podpowiedzieć „oznacz jako wygraną”.

## Uwagi bez zarzutu
- Ekran ostrzeżeń po zapisie z szansy (OFI bez kwoty „w tym OFI” → przyrost w jednej linii ZDW) jest zgodny z F3, sprawdzony i opisany.
- Po decyzji w oknie fokus w polu opisu zostaje, a klawisze wciśnięte w czasie okna przepadają (bramka D4). Użytkownik widzi wtedy okno, a nie znikający tekst. Przy pisaniu w tym samym miejscu przez dwie osoby to około 1 token na okno.
- `mergeText` daje nadmiarowe okno przy niejednoznacznych powtórzeniach znaków na styku wysp (ok. 2% losowych przypadków na małym alfabecie, w prawdziwym tekście rzadziej). Nic nie ginie.

Własne przeglądarki: każda zamykana przez `b.close()` na końcu skryptu. Po teście `ps` nie pokazuje żadnego `chrome-headless-shell` z moich przebiegów. Serwera dev nie ruszałem.
