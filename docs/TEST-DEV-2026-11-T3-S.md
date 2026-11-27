# Test na dev 2026-11-27 — T3-S: ścieżka handlowca i zlecenia biura po poprawkach T1, L4, T2

## WERDYKT: można wypchnąć (bez KRYTYCZNYCH i WYSOKICH), po decyzji w sprawie dwóch ŚREDNICH

Poprawki fali działają na żywym serwerze i na prawdziwej kartotece:
- T2-4: adres przy wygranej;
- T2-6: komunikat o usuniętym zadaniu;
- L4: odnowienie z datą przyszłą i czyszczenie pól po wprowadzeniu;
- T1: zakres po zmianie, ostrzeżenia, kamery „na dziś”.

Niezmiennik D trzyma w 4 sekwencjach z 15 „Wprowadź”: 0 naruszeń, kartoteka dostała wyłącznie wartości widoczne w oknie. Log backendu: 0 × 5xx. Konsola: 0 × PAGEERROR.

Przed wypchnięciem warto poprawić dwie rzeczy:
- **S-1 (ŚREDNIA, regres fali):** ostrzeżenia z `PUT /orders/:id` nigdy nie trafiają do UI. Poprawka to jedna linia.
- **S-2 (ŚREDNIA, regres fali):** wygrana z zaznaczonym „bez abonamentu” zawyża KPI „Wygrane” o szacunek szansy.

Środowisko: HEAD 65b5c3b + niezacommitowane poprawki fali. Front :4000, backend :4001, `data/alfa.db`. Test trwał od 03:30 do 04:05.

Konta (utworzone przez `POST /admin/users` z sesji admina T2 308):
- 318 `t3s-h@example.invalid`: handlowiec, w słowniku handlowców jako 100;
- 319 `t3s-biuro`;
- 320 `t3s-tech`.

Narzędzia: Playwright headless 1440 px i 390 px (dotyk). Nominatim był przepuszczony, żeby podpowiedź adresu działała naprawdę. Skrypty, wyniki (`wyniki.txt`) i zrzuty (`shots/`) są w `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/t3s/`.

## Zarzuty

### S-1 — ŚREDNIA (regres fali): ostrzeżenia z edycji zlecenia nie wyświetlają się nigdy
**Gdzie:**
- backend zwraca `warnings` w kopercie odpowiedzi PUT (`src/routes/orders.ts:1544-1548`: `{ success, data, warnings }`);
- front czyta je z obiektu zlecenia: `warningsOf(res.data)` (`frontend/src/pages/Orders.tsx:342`). Tam ich nie ma.

**Skutek:** po edycji nie pojawia się żaden z komunikatów kontraktu L/L2/T1:
- mniej kamer — „zakończ okres w kartotece”;
- Ś4 — „kartoteka obiektu nie została zmieniona” dla zlecenia nowego obiektu;
- zlecenie anulowane — zmiana warunków nie zmienia stanu wprowadzenia;
- „pusta liczba kamer = bez zmiany”;
- „usługi wprowadzonej do kartoteki nie wycofuje się”;
- „długość/start tylko razem ze zmianą abonamentu”.

Pokazuje się tylko syntetyczny komunikat „wprowadź ponownie”, który front składa sam.

**Kroki (`c4.mjs`):** edycja zlecenia ZL `nowy_obiekt` 452 z listy, kwota 420 → 500, zapis.
- `PUT 200 warnings: ["Kartoteka obiektu nie została zmieniona…"]`;
- `[data-testid=order-created-warnings]` pusty.

**Łagodzi:** notka w samym dialogu (`order-created-object-note`) i podgląd `order-target-warn`. Komunikaty po zapisie giną.

**Poprawka:** `warningsOf({ warnings: res.warnings ?? res.data?.warnings })`.

Ekipa T1 sprawdzała w UI tylko ostrzeżenia z POST, a te są w `data.warnings` i działają.

### S-2 — ŚREDNIA (regres fali, styk T1 + T2): „bez abonamentu” liczy się w KPI „Wygrane” jako szacunek szansy
**Gdzie:** `wonLeadMonthly` (`src/lib/abonament-split.ts:246`): `base = orderMonthly > 0 ? orderMonthly : estimatedMonthly`. Przy jawnym `noSubscription: true` zlecenie ma `monthly_amount = NULL`, a szansa nadal 420.

**Kroki (`aapi.mjs`):** szansa 101 z szacunkiem 420 zł, wygrana z `noSubscription: true` → zlecenie 460 `monthlyAmount: null`. Pulpit, kanban i lejek pokazują dla handlowca 100 „Wygrane 2 820 zł”, z czego 420 zł pochodzi z tej wygranej (`kpi.mjs`). Te same 420 zł w liczbie i kwocie widać w UI pulpitu i lejka.

Wszystkie trzy widoki są zgodne co do złotówki (13 szans, 2 820,01 zł). Źle jest liczona sama wartość.

**Kierunek:** przy wygranej z `noSubscription` zapisać `estimated_monthly = 0` albo w KPI brać 0, gdy zlecenie nowego obiektu ma kwotę NULL, a wygrana była jawnie „bez abonamentu”.

### S-3 — ŚREDNIA (stan sprzed fali, wąska bramka T2-7): szansa bez szacunku abonamentu → zlecenie z kamerami bez abonamentu, bez pytania
Bramka T2-7 działa tylko przy `lead.estimatedMonthly > 0` (`src/routes/leads.ts:2441-2442`). To świadome zawężenie ekipy T2.

Szansa z usługą „Kamery” bez wpisanego szacunku plus oferta tylko z zakupem kończy się cicho:
- szansa 90, oferta 761 → zlecenie 455 z `kamery`, `monthlyAmount: null`, obiekt 1910 z `ZDW null`;
- to samo bez oferty przy szacunku 0 albo null: zlecenia 461, 462, 463.

Oferta zakupowa nie zeruje szacunku. Szacunek 420 przy ofercie 758 został, więc bramka działa wtedy, gdy handlowiec wpisał kwotę na szansie.

**Do decyzji właściciela:** pytać zawsze, gdy nowy obiekt ma usługę abonamentową, a kwota wynosi 0. Odhaczenie „bez abonamentu” to 1 kliknięcie.

### S-4 — ŚREDNIA (stan sprzed fali): w edycji zlecenia nie ma pola „w tym GI/OFI” — zmiana kwoty idzie do ZDW
`showGiLine = !order && …` (`frontend/src/components/OrderForm.tsx:570-571`).

**Kroki (`c1.mjs`, obiekt 1538):**
1. Zlecenie 468 z dopisanym GI: 3 874 zł, w tym GI 500.
2. Edycja do 3 974 z zamiarem GI 600. Pola GI w dialogu nie ma, a podgląd edycji pokazuje tylko usługi.
3. Zapis daje „Abonament ZDW 3374 → 3474”, GI zostaje 500.
4. Po „Wprowadź” kartoteka ma ZDW 3 474 i GI 500.

Karta zlecenia pokazuje to przed „Wprowadź”, więc niezmiennik trzyma. Biuro nie ma jednak jak poprawić podziału GI.

### S-5 — ŚREDNIA (stan sprzed fali): wyczyszczenia pola w edycji UI nie da się wysłać, zapis po cichu je ignoruje
`handleNumberChange` zamienia `""` na `undefined` (`OrderForm.tsx:393`), więc klucz znika z body PUT. Backend czyta brak klucza jako „bez zmiany”. Reguła L4 („wyczyszczony warunek = zlecenie nie zmienia tej wartości”) działa tylko przez API, gdzie wysyła się `null` (D1–D3 zielone).

**Kroki (`d6.mjs`, zlecenie 476):**
1. Korekta czeka: „ZDW 7493 → 7600”.
2. W edycji czyszczę kwotę i zapisuję. Body nie ma `monthlyAmount`, zlecenie dalej ma 7 600, a korekta zostaje. Po ponownym otwarciu pole znów pokazuje 7600.
3. To samo dzieje się z dzierżawą, długością umowy i kamerami.

Kartoteka nie dostaje niczego, czego nie ma w oknie „Wprowadź” (tam jest 7 600). Użytkownik myśli jednak, że wyczyścił pole.

### S-6 — NISKA
- **Adres z samych znaków niewidocznych albo „.”.** `"​"` i `"."` przechodzą bramkę adresu (`leads.ts:2385` `blankV` = `trim()`), więc obiekt ma adres „​”. Spacje, NBSP, tab i nowa linia są odrzucane poprawnie.
- **Abonament 0,004 zł przechodzi bramkę T2-7.** Zlecenie 458 i obiekt 1913 mają `ZDW 0.004`, a lista pokazuje 0,00 zł. `amountError` nie zaokrągla do grosza. W KPI daje to 2 820,014 w lejku wobec 2 820,01 na pulpicie.
- **Odnowienie — daty ISO w tekście dla człowieka.** Okno potwierdzenia mówi „Nowe warunki obowiązują od 2026-12-15”, a lista zmian „Koniec umowy — → 2027-12-15”. Nagłówek w tym samym oknie ma 15.12.2026. Źródło: `leads.ts:3322` i etykiety `changes.labels`. To samo dotyczy etykiet korekty zleceń („Koniec umowy 2028-11-27 → 2029-11-27”).
- **Karta zlecenia trzyma datę startu, której zlecenie już nie ma.** Nagłówek mówi „WG ZLECENIA (OD 1.12.2026)” po wyczyszczeniu startu (zlecenie 475, `st: null`). Korekta i okno „Wprowadź” mówią „od 27.11.2026”. Wartości są zgodne, myli tylko data w nagłówku.
- **Komunikat dla zlecenia biura mówi o wygranej.** `SNAPSHOT_STALE` na zleceniu biura (467, bez szansy) brzmi „Kartoteka obiektu zmieniła się **od wygranej**” (`src/routes/orders.ts:835`).
- **Usługi z kartoteki da się zdjąć z samego zlecenia przez API.** `PUT /orders/468` z `objectServices` bez SSWiN i kamer (zlecenie już wprowadzone) → 200, `warnings: []`. Zlecenie i mail mówią potem „Grupa interwencyjna”, a kartoteka zachowuje kamery i SSWiN. Kartoteki to nie rusza, a UI tego nie pozwala, bo chipy są zablokowane. Przy wideorecepcji dopisanej tym samym zleceniem ostrzeżenie jest (469).
- **Ostrzeżenia o obiekcie nieaktywnym i kontrahencie w archiwum pojawiają się dopiero po zapisie** (Ś5 działa). Przed zapisem jest tylko znacznik „Nieaktywny” przy obiekcie na liście wyboru.

## A — wygrana szansy

| przypadek | wynik |
|---|---|
| nowa szansa, sama pinezka (390 px, dotyk, szansa 69) | arkusz: „Adres obiektu * · uzupełnij” + „**Spod pinezki: ul. Fabryczna 7e, Radom [Wpisz]**”. 1. próba bez adresu: „Do uzupełnienia: 2”. „Wpisz” daje adres i miasto. Zlecenie ZL-2026-20197 i obiekt 1908 mają adres, miasto, pinezkę i link. **OK** |
| ta sama ścieżka, gdy Nominatim działa przy zakładaniu szansy (szansa 67) | okno „Pinezka” samo wpisuje adres z geokodera („ul. Fabryczna 7e”), więc arkusz go już nie żąda. **OK** |
| sam adres bez pinezki (1440 px, szansa 70) | adres nie jest wymagany ponownie. Obiekt 1909 ma adres, bez pinezki (decyzja nie wymaga). **OK** |
| API: brak klucza / `""` / spacje / NBSP / tab+nl | 400 `missing: objectAddress`. **OK** |
| API: `"​"`, `"."` | przechodzą (S-6) |
| T2-7: oferta tylko z zakupem, szansa 420 (UI i API) | `win-subscription-required` + checkbox, 400 `monthlyAmount`. Kwota 0, `"0"`, null, `noSubscription:"true"` → 400. `noSubscription:true` → 201. **OK** |
| T2-7: obejścia | szacunek 0 albo null (S-3), kwota 0,004 albo 0,01 (S-6) |
| nie blokuje: sprzedaż jednorazowa na obiekcie z kartoteki (1347, oferta 765 tylko zakup) | 201, kartoteka bez zmian. **OK** |
| nie blokuje: wygrana bez oferty na obiekcie (1366) | 201. **OK** |
| nie blokuje: rozbudowa 1228 (kamery 1→3, ZDW 1260→1400) | 201, zlecenie do wprowadzenia. **OK** |
| nie blokuje: odnowienie | 201 (R1–R3). **OK** |
| nie blokuje: „sam montaż” na nowym obiekcie (bez szacunku) | 201 bez pytania (S-3) |
| oferta z pozycją miesięczną 300 | 201, zlecenie 300 zł. **OK** |
| odnowienie od 15.12.2026 (biuro, szansa 109, obiekt 1530) | 409 → okno `win-renewal-early` z treścią, datą i „ZDW 825 → 900, Koniec — → 2027-12-15”. „Anuluj”: obiekt i szansa bez zmian. Ponowny „Zapisz”: okno. **Podwójne kliknięcie „Zapisz teraz”: 1 żądanie z `confirmEarly`, 201**. Obiekt 900 / 2027-12-15, okresów nadal 2, zleceń 0 (odnowienie ich nie tworzy). **OK** |
| odnowienie z datą dzisiejszą (110) i przeszłą 1.11 (111) | 201 bez okna. **OK** |
| wyścig API: 3 × równoległe `POST /win` (odnowienie z `confirmEarly` i nowy obiekt) | 1 × 201, 2 × 409 „Szansa jest już wygrana / ma już zlecenie”. 1 zlecenie, 1 obiekt. **OK** |

## B — prośba o projekt i pełna ścieżka na telefonie

| krok | wynik |
|---|---|
| prośba (UI handlowca) | `pending`, zadanie w kalendarzu technika. **Termin 30.11 (poniedziałek)**, T2-9 naprawione |
| technik usuwa zadanie (`DELETE` z konta technika; w szufladzie są „Edytuj / Potwierdź / Wykonane”, usunięcie jest w menu kafelka) | prośba `cancelled`, `cancelReason: task_deleted`. Na karcie (390 px): „**Technik usunął zadanie — prośba o projekt zamknięta (27.11.2026). Możesz poprosić technika ponownie…**” + aktywny przycisk. Druga prośba `pending`, komunikat znika. **OK** |
| technik anuluje zadanie (status `cancelled`, 1440 px) | „**Technik anulował zadanie** — …”, ponowna prośba OK. **OK** |
| przywrócenie starego zadania po nowej prośbie (`restore` i odanulowanie) | 409 „Szansa ma już nową prośbę…”. Prośby się nie dublują. **OK** |
| oferta z projektu (biuro, projekt 66) | okno „Oferta z projektu” → OF/2026/11/016, „(2 kamery na planie)”. Bez błędów |

**Pełna ścieżka na telefonie** (390 px, dotyk, sama pinezka, oferta 1 pozycja zakupowa, szansa 69): **22 dotknięcia / 12 pól.**

| odcinek | dotknięcia | pola |
|---|---|---|
| okno „Nowa szansa” | 5 | 7 |
| bramki Nowy → Kontakt → Wizja | 5 | 0 |
| oferta + wysłanie | 7 | 1 |
| arkusz wygranej | 5 | 4 |

W arkuszu wygranej są: start (chip), 36 mies. (chip), 1. próba, „Wpisz” adresu, zapis. Pola to e-mail do faktur, e-mail osoby zlecającej i abonament (T2-7). T2 miało ~21/10, więc różnica to adres (+1 dotknięcie) i abonament (+1 pole).

Nigdzie nie utknąłem. Bez poziomego scrolla, konsola czysta. „Kontakt → Wizja” wymaga raz arkusza z chipem „Nowa instalacja”, jak w T2.

## C — zlecenie biura na obiekcie z kartoteki

| przypadek | wynik |
|---|---|
| 1538 ZDUNEK GDYNIA (kamery 4, SSWiN, 3374): chip GI | chipy kamery i SSWiN zablokowane. Pole „w tym GI”, placeholder kamer „w kartotece: 4”. Podgląd „+ Grupa interwencyjna — nowa”. POST wysyła pełny zakres. Zlecenie 468: GI 500, etykiety OK. Karta: było → będzie |
| edycja kwoty 3874 → 3974 | brak pola GI (S-4), +100 do ZDW |
| „Wprowadź” | kartoteka ZDW 3474, GI 500, okres GI od 27.11, koniec 27.11.2028, wartość 3974. Zgodne z oknem |
| mail (podgląd, wysyłka wyłączona) | „Grupa interwencyjna · od 27 listopada 2026”, „Abonament 3974,00 zł netto/mies. × 24 mies.”. Zgodne |
| zdjęcie usług z kartoteki przez API | kartoteka nietknięta, zlecenie samo się „odchudza” (S-6) |
| zakres jawny tylko z wideorecepcją (469) | dopisuje, niczego nie zdejmuje |
| mniej kamer (2 przy 4, zlecenie 470) | podgląd ⚠ przed zapisem i ostrzeżenie po zapisie. **OK** |
| obiekt nieaktywny 1221 (471) | ostrzeżenie po zapisie. **OK** |
| kontrahent w archiwum + obiekt nieaktywny 1556 (472) | dwa ostrzeżenia po zapisie. **OK** |
| edycja zlecenia nowego obiektu (452) | notka w dialogu jest. Ostrzeżenie z PUT nie wyświetla się (S-1) |
| obiekt bez żadnych usług 1519 (473) | „obiekt nie ma jeszcze zapisanych okresów usług”, chip Kamery, podgląd „Kamery — nowa (3)”, „Wprowadź” → okres kamer 3 i ZDW 450. **OK** |
| zmiana z datą przyszłą 1543 PANATTONI (474, +2 kamery od 20.12) | karta „Zmiany wejdą od 20.12.2026”. „Wprowadź” → okno `order-apply-early` z prawdziwym tekstem → okres kamer 2 od 20.12. **OK** |
| dwa zlecenia biura na tym samym obiekcie (467 sprzed wprowadzenia 468) | „Wprowadź” 467 → 409 `SNAPSHOT_STALE` z listą różnic (S-6: „od wygranej”) |

## D — edycja po wprowadzeniu (model before/applied/correction + L4)

Zlecenie 475 na 1502 VICTORIA (5993, 1 kamera). Sekwencje D1–D3 przez API (`null` = wyczyszczenie), każde „Wprowadź” klikane w UI. Po każdym wprowadzeniu porównuję obiekt przed i po z tekstem okna.

Kroki:
- kwota, dzierżawa, długość, start i kamery do pustych w różnych kolejnościach;
- powroty;
- anulowanie z edycją w trakcie;
- przywrócenie;
- anulowanie bez zmian i przywrócenie.

Wyniki:
- **15 wprowadzeń, 0 naruszeń.**
- Po każdym wyczyszczeniu zlecenie wraca do „Wprowadzono”, bez przycisku i bez fantomowej korekty.
- Anulowane z edycją dostaje ostrzeżenia „anulowane…” i „po przywróceniu będzie do wprowadzenia: ZDW 6793 → 7293”. Przywrócenie daje `appliedAt: null` i przycisk.
- Anulowanie bez zmiany warunków zostawia wprowadzone.

D4 — drugie zlecenie 476 na tym samym obiekcie:
- „Wprowadź” 476, potem korekta 475 (7293 → 7993);
- okno `SNAPSHOT_STALE` pokazuje „aktualna kartoteka 7493 → po wprowadzeniu 7993”;
- kartoteka 7993, kamery 4 z 476 zostają.

D5 — dwie karty edycji 476 naraz:
- karta A zapisuje (200);
- karta B dostaje 409 i komunikat „zmienione przez kogoś innego”;
- kwota zostaje 7600 z karty A, B jej nie nadpisuje.

D6 — czyszczenie w UI nie działa (S-5).

## E — liczby

- **1543 z okresem zaplanowanym** (+2 od 20.12):
  - API 1, lista API 1, lista UI „Kamery 1 · SSWiN · Ochrona fizyczna”, karta „Kamery 1”, osobna pigułka „od 20.12.2026: +2 kamery”, analityka `cameraCount 1`.
  - **Zgodne.**
- **Po „nadejściu daty”** (start okresu przestawiony w kartotece na 26.11):
  - API 3, lista 3, karta 3, analityka 3, pigułka znika.
  - **Zgodne.**
  - Codzienny przebieg flag po północy jest w `src/lib/object-services-sync.ts`. Upływu czasu nie dało się zasymulować bez zmiany zegara.
- **KPI „Wygrane”, handlowiec 100:**

  | widok | wynik |
  |---|---|
  | `stats/pipeline` biuro | 13 / 2 820,01 |
  | `stats/pipeline` handlowiec | 13 / 2 820,01 |
  | lejek | 13 / 2 820,014 |
  | pulpit UI | „13 · 2 820 zł / mies.” |
  | kanban UI | „Wygrany 13 · 2820,01 zł/mies.” |
  | analityka handlowców | 2 820 zł |

  **Spójne.** Zawyżenie o 420 opisuje S-2.

## F — regres

Na 1440 i 390 px:
- `/handlowy/leady` (kanban i lista);
- karty szans 67 i 112;
- `/handlowy/pulpit`;
- `/orders`, `/orders/468`;
- `/orders/formularz` i publiczny `/formularz/zlecenie` (tylko otwarcie, wysyłki nie robiłem);
- `/objects/1543`;
- oferta z projektu.

Wynik: **0 PAGEERROR, 0 odpowiedzi ≥ 500, 0 poziomego scrolla.** Jedyne `console.error` to zamierzone 409, plus log „Error submitting form” przy 409 z dwóch kart (D5), który UI obsłużyło komunikatem.

`/tmp/alfa-backend.log` (03:30–04:05, 7631 wierszy, jeden start serwera bez restartów):

| status | liczba | skąd |
|---|---|---|
| 200 | 3456 | |
| 201 | 201 | |
| 400 | 40 | wszystkie to zamierzone próby obejść bramek z `aapi.mjs`, plus 3 × POST /orders i 2 × PUT z budowania body w `c2.mjs` |
| 401 | 2 | |
| 404 | 2 | `PUT /monitoring/overlays/65`, ruch drugiego testera |
| 409 | 101 | ~80 to `PUT /monitoring/:id/data` drugiego testera; reszta to zamierzone apply, wygrane, wyścigi i 2 karty |
| 428 | 6 | moje wywołania bez `expectedUpdatedAt` |
| **5xx** | **0** | |

Stack trace'ów brak.

## Rekordy T3-S (do przywrócenia kopią bazy)

- **Użytkownicy:** 318–320, handlowiec 100.
- **Kontrahenci:** 1077–1080.
- **Szanse:** 67–114 oraz dwie z `race.mjs`.
- **Zlecenia:** 451–477.
- **Obiekty utworzone:** 1906–1919.
- **Oferty:** 757–766. Oferta 766 powstała na szansie 57 z T2.
- **Prośby:** 13–16. Zadania: 6146–6149.
- **Zmienione prawdziwe obiekty:** 1347, 1366, 1228 (zlecenia bez wprowadzenia), 1530, 1535, 1539, 1484 (odnowienia), 1538, 1519, 1543 (w tym przestawiony start okresu 713), 1502, 1221, 1556.
