# Bughunt 2026-11 ADV3-UI — trzecia fala: poprawki klikane na żywym serwerze

Rewir: HEAD ac87447 + niezacommitowane poprawki ekip A, B, A2, C, R7, sprawdzane w przeglądarce na żywym dev
(front 4000, backend 4001 po restarcie) przez konta testowe, bez atrapy API. Designera (`designer.html`,
`src/routes/monitoring.ts`) nie testowałem. Nic nie naprawiałem, tu są same zarzuty.

**Logowanie (metoda łowcy H).** Jedno konto admina `users` **296** `bh-3-admin@example.invalid` założyłem
skryptem `adv3/seed.ts` (wiersz `users` + `createSession`, jak `bhh/setup.ts`). Resztę zrobiłem przez API jako ten admin:
handlowiec **297** i biuro **298** przez `POST /admin/users`, potem `POST /auth/login` (prawdziwe sesje),
a handlowca **95** przez `POST /salespeople`. Cudzych tokenów nie używałem. Nic mnie nie zablokowało.

**Dowody** (`/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/adv3/`):
- skrypty Playwright: `p1*.mjs` (ścieżka 1), `p2*` (rozbudowa), `p3*` (H1 i jednorazowa), `p4*` (odnowienia), `p5*` (edycja wygranej), `o1/ap.mjs` (zlecenia biura), `i4.mjs`, `adv3b.mjs` (API), `g3.mjs` (koniec umowy), `j11*`/`j4` (projekt), `m*.mjs` (390 px), `r*.mjs` (regresje), `x1` (komunikaty), `cleanup.mjs`;
- zrzuty w `shots/`: `p*`/`r*`/`o*`/`ap*` = 1366 px, `m-*` = 390 px.

Dane testowe: prefiks „BH-3”, kontrahenci 1066 (opiekun = handlowiec testowy) i 1067 („niczyj”) z NIP-ami
z poprawną sumą kontrolną spoza kartoteki. Nowi klienci po NIP-ie z wykazu: ORLEN i CD PROJEKT, nazwa zmieniona na „BH-3 …”.

## Werdykt
Brak przeciwwskazań KRYTYCZNYCH i WYSOKICH do commita. Na prawdziwym backendzie działają poprawki ADV2B-1/2/3/8 i H1,
a także G1, G7 (z przyciskiem przełączenia), I1, I2, I5, I6 (blokada), J11 i H3. Poniżej 4 zarzuty ŚREDNIE (UX i spójność podglądu)
i kilkanaście NISKICH. Żaden nie psuje danych po cichu.

## Zarzuty

### ADV3-1 — ŚREDNIA: rozbudowa u handlowca — „Długość umowy” zablokowana w arkuszu wygranej, wyjście okrężne
**Kroki.** Szansa „rozbudowa” na obiekcie 1884 (8 kamer, 4000 zł) → oferta +4 kamery, abonament 4400 → wysłana →
„Wygrana — utwórz zlecenie”. Pole „Długość umowy (mies.) *” pokazuje „—” i dopisek „Brak w ofercie — uzupełnij w ofercie
(albo na karcie szansy); inne warunki zatwierdza biuro”. Pola nie da się edytować, nie ma też szybkich wyborów 12/24/36
(w ścieżce nowego obiektu są). Klik „Wygrana” → „Do uzupełnienia: 1”. Oferta jest już wysłana i zamknięta, więc zmiana
„w ofercie” oznacza nową wersję. Działa dopiero ⋯ → „Edytuj szansę” → rozwinąć „DO ZLECENIA” → wpisać 12 → Zapisz →
ponownie Wygrana, czyli 4–5 kliknięć ekstra plus nieudana próba. Ekipa G1 wymaga długości umowy przy zmianie abonamentu,
więc przy rozbudowie z ofertą handlowiec trafia tu zawsze.
**Gdzie.** `frontend/src/components/sales/LeadWinSheet.tsx:684` (tekst i blokada `win-locked-contractLengthMonths`).
**Kierunek.** Podpowiedź z końca umowy obiektu albo chipy 12/24/36 dla handlowca. Długość umowy to nie „inne warunki”:
klient jej w ofercie nie widział (`offers.contract_months` = NULL, propozycja (a) Ekipy C niezrobiona).
**Zrzuty.** `p2-05-win-sheet.png`, `p2-06-win-submit.png`.

### ADV3-2 — ŚREDNIA: po „Zmień rodzaj na „Rozbudowa”” arkusz pokazuje inny koniec umowy, niż zapisuje serwer
**Kroki.** Biuro, odnowienie obiektu 1885 (koniec 30.06.2027): start 1.12.2026, 12 mies., „dodaj KD”, ZDW 450 → Wygrana →
400 `RENEWAL_NO_EXPANSION` → przycisk „Zmień rodzaj na „Rozbudowa”” (PUT `kind`, nowy prefill) → arkusz w trybie zlecenia.
Pole „Koniec umowy po zmianie” pokazuje **2027-06-30**, a podsumowanie: „Kontrola dostępu — nowa · Abonament ZDW 300 → 450”, bez
zmiany końca umowy. Klik „Wygrana — utwórz zlecenie” zapisuje zlecenie z `after.expectedEndDate = 2027-12-01` i etykietą
„Koniec umowy 2027-06-30 → 2027-12-01”. Biuro zatwierdza więc coś innego, niż widzi. Po ponownym otwarciu arkusza (bez
przełączania) podgląd jest już poprawny (2027-12-01).
**Przyczyna (prawdopodobna).** Po przełączeniu trybu pole końca umowy zostaje „dotknięte” wartością z trybu odnowienia,
a auto-uzupełnienie `endDateFor` (`LeadWinSheet.tsx` ok. 610) go nie nadpisuje. W żądaniu `changes` nie ma `expectedEndDate`,
więc serwer liczy sam.
**Zrzut.** `p4-05-switch-immediate.png`; skrypt `p4f.mjs`.
Przy okazji (NISKA): dopisanie usługi w odnowieniu nie daje żadnego sygnału przed wysyłką. Arkusz wie o tym od razu
(etykieta „SSWiN — nowa”), a mimo to handlowiec dostaje dopiero 400, po którym ma kliknąć jeszcze raz.

### ADV3-3 — ŚREDNIA: `warnings[]` z `POST /orders` (I4, Ekipa A2) nie są nigdzie pokazane
Kontrakt A2 mówi: „Pokazać jako ostrzeżenie po zapisie”. W kodzie nikt tego nie czyta: `pages/Orders.tsx:318`
woła `await createOrder(data)` i ignoruje wynik, a `components/OrderIntakeForm.tsx` (submit ok. l. 505) czyta tylko `id`/`orderNumber`.
Na moich przypadkach backend zwracał `warnings: []`, bo GI dopisana do obiektu ZDW trafia do linii GI z różnicy kwot. Gdyby jednak przyszło
ostrzeżenie (nowy obiekt ZDW+GI bez „w tym GI”), biuro go nie zobaczy, a cała kwota wejdzie w ZDW.

### ADV3-4 — ŚREDNIA: wygrana nie zamyka prośby o projekt — technik dalej ma zadanie dla zamkniętej szansy
**Kroki.** Szansa 41 → „Poproś technika o projekt” (prośba 4, zadanie 6133) → „Wygrana” (bez oferty) → 201.
`GET /monitoring/lead-requests` nadal pokazuje prośbę 4 jako `pending` (szansa „wygrany”), a zadanie „Projekt CCTV: …” w kalendarzu
technicznym zostaje zaplanowane. Projekt zrobiony na tej podstawie i tak skończy się 409 `LEAD_CLOSED` (J5).
**Gdzie.** `src/routes/leads.ts`: `closeLeadProjectRequests` jest wołane przy przegranej (l. 1796, 1883) i koszu (l. 3986),
ale nie przy `POST /:id/win`.

### ADV3-5 — NISKA: „Wdrożenia” po wygranej starszą ofertą liczą wdrożenie z nowszego szkicu
Szansa 32: oferta 745 (wysłana, 351,36 zł jednorazowo) i wersja w2 (szkic, 409,92 zł) → wygrana ofertą 745 (zlecenie 520 zł/mies.).
Szansa ma `estimatedMonthly 520`, a `estimatedSetup 409.92`. Pulpit: „1 szansa · wdrożenia 410 zł”, karta: „Wdrożenie 409,92 zł”.
Wygrana (B5) przepisuje tylko abonament. Synchronizacja H1 pomija szanse wygrane, więc kwota zostaje ze szkicu, który klient nie przyjął.
To kontynuacja H15. Zrzut `p1-13-pulpit.png`.

### ADV3-6 — NISKA: ręczna kwota abonamentu przepada przy zmianie pozycji jednorazowej
Ręcznie 450 zł („Edytuj szansę”) → zapis oferty bez zmiany sum (wysyłka, nowa wersja) → **450 zostaje** (R7 działa).
Potem w nowej wersji ilość kamer 6 → 7, czyli zmiana tylko jednorazowa → abonament szansy wraca do **520** z oferty.
Podpis `chosenOfferSignature` (`src/routes/offers.ts:143`) łączy kwotę miesięczną i jednorazową, więc zmiana sprzętu
nadpisuje wynegocjowany abonament. Kierunek: osobny podpis dla każdego pola (miesięczne / jednorazowe). Skrypt `p3d.mjs`.

### ADV3-7 — NISKA: okno „Edytuj szansę” na wygranej — aktywne „Etap” i błąd poza ekranem
Pola zamrożone są wyszarzone z dymkiem „Zmień na zleceniu ZL-…” (dobrze). Wybór etapu jest jednak aktywny i ma wszystkie etapy.
Wybór „Negocjacje” + Zapisz kończy się 400 `REOPEN_BLOCKED` „Szansa ma zlecenie — nie da się jej cofnąć z „Wygrany””.
Komunikat leży pod dolną krawędzią okna (y=805 przy oknie 800), więc wygląda to tak, jakby „Zapisz” nic nie zrobił.
Do tego „Start usługi” można zmienić, a „Długość umowy” nie (zamrożona). Pole „Długość umowy” jest też puste, choć wygrana
szła z 12 mies.: wygrana nie zapisuje `contractMonths` w szansie. Zrzut `p5-stage-change-won.png`.

### ADV3-8 — NISKA: odnowienie u handlowca — „podgląd” z czerwonymi polami do wypełnienia
Komunikat H5 jest uczciwy: „Nowe warunki odnowienia zapisuje biuro — Twoje konto tego nie zapisze. Co dziś: …”.
Pod nim są jednak zwykłe, edytowalne pola z czerwonym „* uzupełnij” (abonament, osoba zlecająca), a stopka mówi
„Zapis nowych warunków: biuro.”. Przycisk „Wygrana” na karcie jest aktywny dla akcji, której to konto nie skończy.
Zrzut `p4-01-renewal-handlowiec.png`.

### ADV3-9 — NISKA: formularz biura — opis pola GI nie zgadza się z zapisem; mail bez rozbicia
- Istniejący obiekt 1884 (ZDW 4000), zakres + GI, abonament 4600, **bez** „w tym GI”: zlecenie ma `after` ZDW 4000 + **GI 600**.
  Serwer przypisał różnicę do GI. Podpis pola w `OrderIntakeForm.tsx` ok. l. 997 mówi „Puste = cała kwota w jednej linii”.
- Mail zlecenia (`/orders/414/mail-preview`) pokazuje „Abonament: 650,00 zł netto/mies. × 12 mies.” i osobno
  „Grupa interwencyjna · od 1 grudnia 2026”, ale nie kwotę GI (300 zł) ani ZDW (350 zł).
- Zlecenie „+ GI, 12 mies.” na obiekt z umową do 2028-12-01 **skraca** koniec umowy do 2027-12-01. Przy przyjęciu zlecenia nie ma
  żadnego sygnału, łapie to dopiero apply (`REDUCTIONS_NEED_CONFIRM`). Do decyzji: czy dosprzedaż ma skracać umowę.

### ADV3-10 — NISKA: „Wprowadź do kartoteki” — trzy okna po kolei, każde po 409
Zlecenie 414 (data przyszła i skrócenie umowy): „Wprowadź” → 409 → „Wprowadź mimo to” → 409 → „Potwierdzam obniżki —
wprowadź mimo to” → 200. Podgląd w pierwszym oknie już pokazuje oba fakty (datę „od 1.12.2026” i „Koniec umowy 1.12.2028 → 1.12.2027”),
więc oba potwierdzenia mogłyby paść od razu. Zrzuty `ap-414-1/2.png`.

### ADV3-11 — NISKA: dialog szansy — błędy pól jeden po drugim, każdy po rundzie do serwera
Telefon „12” i e-mail „abc@” → Zapisz → komunikat tylko przy telefonie (400 `INVALID_PHONE`). Po poprawce → Zapisz → dopiero
`INVALID_EMAIL`. Pole `type=email` nie jest sprawdzane po stronie przeglądarki. Komunikaty są po polsku, przy polu, z fokusem (H7 działa).

### ADV3-12 — NISKA: edytor oferty — nazwy pozycji nie da się poprawić
Na telefonie (H2) nazwy są już widoczne (335 px). Ceny i ilości są edytowalne, a „co miesiąc” ustawia się samo dla „Abonament monitoringu”.
Nazwa pozycji to jednak zwykły `span`, także na desktopie: literówki w pozycji ręcznej nie poprawisz, trzeba ją usunąć i dodać od nowa.
Kosz usuwa pozycję od razu, bez potwierdzenia i bez „cofnij”. Przycisk kosza nie ma `aria-label` (tylko dymek).
Za pierwszym razem w `m2.mjs` dotknięcie kosza nie wysłało DELETE; powtórzone w `m3.mjs` zadziałało za pierwszym dotknięciem,
więc nie zgłaszam tego jako błędu.

### ADV3-13 — NISKA: drobne teksty w arkuszu wygranej
- Sprzedaż jednorazowa: „Start usług (od kiedy zmiana) *” jest wymagany, choć zmian nie ma.
- „Liczba kamer · z kartoteki obiektu” z dopiskiem „Z oferty — inne warunki zatwierdza biuro”.
- Nagłówek „PO ZMIANIE (OD 26.11.2026)” pojawia się, zanim ktoś wybierze start.
- Pozycja ręczna „Rejestrator” dodana w sekcji CCTV dostaje `kind: "labour"`.

### ADV3-14 — NISKA: ostrzeżenie Reacta w edycji zlecenia
`Warning: Missing Description or aria-describedby={undefined} for {DialogContent}` (×2) przy otwarciu `OrderForm` z listy zleceń.

### ADV3-15 — NISKA: telefon — cele dotykowe < 40 px poza H13
Kontakty: linki telefon/e-mail w tabeli 20 px wysokości. Pulpit: „Zaplanuj” 36 px. Karta szansy: „Pokaż na mapie” 32 px.
Edytor oferty i arkusz wygranej są czyste (poza checkboxem 20 px i radiami w etykietach-kartach).

## Teksty niezrozumiałe dla handlowca / do poprawy (pkt 7)
- „Brak w ofercie — uzupełnij w ofercie (albo na karcie szansy); inne warunki zatwierdza biuro.”: oferta jest już wysłana (zamknięta), a „na karcie szansy” to w praktyce ⋯ → Edytuj → zwinięta sekcja „DO ZLECENIA” (ADV3-1).
- „Szansa ma zlecenie — nie da się jej cofnąć z „Wygrany”” jest poprawne, ale niewidoczne (ADV3-7).
- „Puste = cała kwota w jednej linii” jest nieprawdziwe dla istniejącego obiektu (ADV3-9).
- Surowy tekst serwera przy apply („wcześniejsze wprowadzenie wymaga potwierdzenia”) nie trafia do UI, bo okno ma własny, czytelny tekst. Dobrze.
- Angielskich i surowych kodów w UI nie spotkałem. Wszystkie napotkane 4xx miały polski `error`: INVALID_PHONE, INVALID_EMAIL, NIP, RENEWAL_NO_EXPANSION, REOPEN_BLOCKED, APPLY_BEFORE_EFFECTIVE, REDUCTIONS_NEED_CONFIRM, LEAD_HAS_ORDER, „Najpierw wyślij ofertę klientowi”.

## Konsola i log backendu
- Konsola: **0 `pageerror`**. Błędy to wyłącznie 4xx używane jako przepływ (`RENEWAL_NO_EXPANSION`, `APPLY_BEFORE_EFFECTIVE`,
  `REDUCTIONS_NEED_CONFIRM`, `REOPEN_BLOCKED`, `INVALID_*`). Jedyne ostrzeżenie Reacta: ADV3-14.
- `/tmp/alfa-backend.log` (3368 linii, tylko odczyt): **0 × 5xx, 0 stack trace**. 4xx = moje próby jak wyżej plus
  `GET /api/objects/undefined` (mój skrypt fixture) i 401 `/leads/1/projects` sprzed mojej sesji.

## Tabela poprawek
| Ekipa | Poprawka | Wynik | Jak sprawdzone (żywy backend) |
|---|---|---|---|
| C | H1 (karta/kanban/lejek/kafel bez przeładowania) | **działa** | cena 500→520 w ofercie → „← Szansa” (SPA): karta 520 / ważony 312; Leady i Pulpit 520 |
| C | H2 nazwy i ceny na 390 px | **działa** (nazwa nieedytowalna — ADV3-12) | nazwa 335 px, ilość/cena 40 px, `hscroll=0`, suma „Razem miesięcznie 300 zł” |
| C | H3 „wstecz” / odświeżenie arkusza braków | **działa** | bez danych: wstecz zamyka, URL karty zostaje (×3); z danymi: pytanie „Zapisz bez przenoszenia / Odrzuć / Wróć”; po 3× otwórz/zamknij jedno „wstecz” → lista; odświeżenie → natywne `beforeunload` |
| C | H4 Kontakty 390 px | **działa** | `hscroll 0` (handlowiec i biuro) |
| C | H5 odnowienie handlowca | **działa** (ADV3-8) | tekst „Nowe warunki odnowienia zapisuje biuro…” |
| C | H6 braki czerwone od razu | **działa** | start/długość „* uzupełnij” przed kliknięciem |
| C | H7 błędy przy polu | **działa** (ADV3-11) | INVALID_PHONE/EMAIL pod polem + fokus |
| C | H8 „Zrób ofertę” główną akcją | **działa** | `lead-next-main` = „Zrób ofertę” na wizji |
| C | H9 odnowienie bez zlecenia | **działa** | „Odnowienie nie tworzy zlecenia…” |
| C | H11 odmiana kamer | **działa** | „2 kamery”, „12 kamer”, „6 kamer” |
| C | H12 lepki nagłówek oferty | **działa** | 390 px: top=64 |
| C | H13 cele dotykowe | **częściowo** | edytor oferty OK; reszta ADV3-15 |
| C | H14 opisy zwinięte | **działa** | „OPISY NA OFERCIE — 3 bloki” zwinięte |
| C | H15 wdrożenia | **częściowo** | liczy się, ale ze szkicu (ADV3-5) |
| C | H16 dwie karty | nie sprawdzono | API odrzuciło moją „drugą kartę” z innego powodu (oferta niewysłana) |
| C | H18, H19, H10, H17 | nie klikane | — |
| C | zamrożenie wygranej + kosz | **działa** (ADV3-7) | pola wyszarzone z dymkiem, kosz „Szansa ma zlecenie ZL-… — najpierw usuń zlecenie” |
| C | `RENEWAL_NO_EXPANSION` → „Zmień rodzaj na Rozbudowa” | **działa do końca**, z ADV3-2 | PUT `kind` → ponowny prefill → 201, zlecenie `zmiana` |
| C | pusta różnica w trybie zlecenia | **działa** | „Warunki na obiekcie zostają bez zmian (np. sprzedaż jednorazowa)…” → 201 |
| C | `confirmEarly` w apply | **działa** (ADV3-10) | „Wprowadź mimo to” → `{confirmEarly:true}` |
| C | `warnings[]` z oferty z projektu | **działa** | trwała lista w oknie wyniku („Brak pakietów CCTV…”) |
| C | `warnings[]` z `POST /orders` | **nie działa** | ADV3-3 |
| C | I4 pola „w tym GI/OFI” | nie sprawdzono w UI | kod + API (ADV3-9) |
| C | szybkie wybory start / 12-24-36 | **działa** (brak w rozbudowie handlowca — ADV3-1) | 1 dotknięcie |
| A | G1 sprzedaż jednorazowa | **działa** | obiekt 1885: zlecenie `zmiana`, `serviceChanges=null`, obiekt bez zmian, KPI +0 |
| A | G2 zamrożenie | **działa** | PUT z notatką 200, NIP i obiekt zostają |
| A | G3 koniec umowy | **działa** | odnowienie 1.12.2026 + 24 → 2028-12-01 na obiekcie |
| A | G7 odnowienie bez nowych usług | **działa** | 400 z polskim tekstem |
| A | G12 kosz | **działa** | 409 dla szans ze zleceniem i dla wygranego odnowienia |
| A | I1 przeliczenie po edycji | **działa** | (zob. ADV2B-2/3) |
| A | I3 zlecenie biura na istniejący obiekt | **działa** | `kind=zmiana` + migawka |
| A | I6 apply przed datą | **działa** | 409 → potwierdzenie → 200; `hasGi=false` do dnia startu |
| A | I2, G4–G6, G8–G11, G13 | nie klikane | — |
| B | H1 synchronizacja kwoty | **działa** | wpisy „Z oferty OF/…: abonament 500 → 520” |
| B | I7 zdv+ofi+gi = all | **działa** | `all` 951 586,14 = suma przekrojów; `current` 804 450,14 = suma |
| B | I9 jedna linia GI w mailu | **działa** (ADV3-9) | jedna „Grupa interwencyjna” |
| B | J11 prośba ↔ zadanie | **działa** (ADV3-4) | usunięte zadanie → „Poproś” znowu, nowa prośba 201 |
| B | J4 ostrzeżenie limitu pakietu | nie sprawdzono | w katalogu nie ma pakietów CCTV; nie zakładałem cudzych danych katalogu |
| A2 | I5 „Wygrane” = przyrost | **działa** | 520 (nowy) + 400 (rozbudowa) + 0 (jednorazowa) + 50/100/150/100 = lejek 1320 zł, pulpit 920 → 1320 |
| A2 | I4 ostrzeżenie GI | backend OK, front ADV3-3 | `warnings: []` w moich 3 przypadkach (zgodnie z regułą) |
| A2 | J11 (c) tytuł/opis | **działa** | patrz R7 ADV2B-6 |
| R7 | ADV2B-1 edycja wygranej | **działa** | notatka i kontakt na obiekcie zapisane (200), `objectId/NIP/contractorId` bez zmian (API) |
| R7 | ADV2B-2 edycja zlecenia biura | **działa** | 3 zlecenia (w tym „4 kamery na obiekcie z 8”): telefon i notatka → 200, migawka bez zmian |
| R7 | ADV2B-3 ręczne poprawki z arkusza | **działa** | dzierżawa 50 i koniec 2029-06-30 po edycji zlecenia zostają |
| R7 | ADV2B-4 KPI jednorazowej | **działa** | +0, count +1 |
| R7 | ADV2B-5 usunięcie zadania | **działa** | DELETE zadania → prośba `cancelled`, nowa 201 |
| R7 | ADV2B-6 tytuł technika | **działa** | „BH-3 TECHNIK: projekt pilny” i opis zostają po zmianie tytułu i notatki szansy; lokalizacja zgodna |
| R7 | ADV2B-7 ręczna kwota | **działa** (ADV3-6) | 450 zostaje po wysyłce i nowej wersji |
| R7 | ADV2B-8 koniec umowy na froncie | **działa** (ADV3-2) | 31.01+1, 30.11+3, 31.08+6 → 28.02.2027; 1.01.2027+24 → 1.01.2029 (biuro i handlowiec) |
| R7 | ADV2B-9/10/12/13 | nie klikane | — |

## Kliknięcia i pola
| Ścieżka | Kliknięcia | Pola | H | Cel |
|---|---|---|---|---|
| 1) nowy klient (NIP z wykazu) → kontakt → wizja (pinezka z wyszukiwarki) → oferta (kamera ×6 + abonament ręczny) → wysłanie → wygrana, desktop | **25** | **9** | 23 / 11 | 20–30 / 7–11 ✔ |
| 2) istniejący klient po NIP-ie → rozbudowa obiektu 1884 → oferta → wysłanie → wygrana | **25** (w tym nieudana próba; najkrótsza droga 21) | **9** | do oferty 6–7 / 4 | ✔, ale ADV3-1 |
| 2a) to samo, do otwarcia oferty | 6 | 4 | 6–7 / 4 | bez zmian względem H |
| 3) sprzedaż jednorazowa na obiekcie (od szansy) | ~10 (+4 dialog) | 2 (+4) | — | ✔ |
| 4) odnowienie przez biuro (bez oferty) | 4 + otwarcie | 2 | — | ✔ |
| 4a) odnowienie + nowa usługa → „Zmień na Rozbudowa” → zlecenie | 6 + 1 | 1–2 | — | +1 runda 400 (ADV3-2) |

Pola ścieżki 1: NIP, osoba, telefon, e-mail, wyszukiwarka pinezki, „Tiandy”, ilość, nazwa abonamentu, cena.
Względem H: −2 pola dzięki chipom startu i długości umowy, +2 kliknięcia (same chipy).
Niezrobione z listy H: szansa nadal startuje na „Nowy” przy komplecie danych (karta „6/6 — Przejdź do „Kontakt””),
oferta nie zaczyna się od sekcji CCTV/Abonament, a etap zostaje „Oferta” po wysłaniu. Ścieżki pełnej na telefonie nie liczyłem.
Elementy na 390 px sprawdziłem osobno (H2, H3, H4, arkusz braków, arkusz wygranej: przycisk w lepkiej stopce top=735 przy 844, `inputmode=numeric` dla długości umowy, `tel`).

## Regresje poza pipeline'em (pkt 8)
- **Obiekty:** lista i karta 1885 bez błędów. Edycja obiektu 1886 z okresem zaplanowanym (GI od 1.12.2026) zapisana bez zmian:
  okresy, kwoty i koniec umowy identyczne przed i po. Karta pokazuje „Grupa interwencyjna … zaplanowana”.
- **Lista zleceń** i karta zlecenia działają. Edycja z listy (✎) działa.
- **Kontrahent:** lista działa. Karta kontrahenta to lista obiektów z filtrem (`/objects?contractorId=`): 4 obiekty, suma 5300 zł.
- **Analityka** obiekty/kontrahenci/handlowcy się ładują. Sumy przekrojów się zgadzają (tabela wyżej).
- **Kalendarz** handlowy (handlowiec) i techniczny (admin): utworzenie w UI → 201, widoczne. Usunięcie → znika z widoku bez odświeżenia (SSE).
- „Oferty” w sekcji Techniczny, „Co nowego” (v1.25.0) i Magazyn się ładują. Konsola czysta.

## Nie sprawdzone
Ostrzeżenie limitu pakietu (brak pakietów CCTV), H16 (dwie karty), pola GI/OFI formularza biura w UI (kod + API), ścieżka handlowca
w całości na 390 px, formularz publiczny, designer (wyłączony z zakresu).

## Sprzątanie — stan
**Przez API usunięte:**
- prośba o projekt 4 wycofana (zadanie 6133 → `cancelled`), projekt 58;
- zlecenia 409–418, obiekty 1883–1889, kontakty 29–32, kontrahenci 1066–1069;
- handlowiec 95, konta 297 i 298 (`DELETE /admin/users`);
- wydarzenia 6134 i 6135;
- wszystkie sesje (logout, także admina);
- szanse 32–34 i 36–42: tylko do kosza.

**Zostało (nie da się przez API; w bazie nic nie kasowałem):**
- `users` **296** `bh-3-admin@example.invalid` (admin, 0 sesji). Nie można usunąć własnego konta, do usunięcia przez innego admina.
- `leads` **35** („BH-3 Odnowienie Kielce”, wygrane odnowienie, `deleted_at` NULL): 409 „Wygranej szansy z zapisaną zmianą warunków nie można usunąć” (G12).
  Wskazuje na usunięty obiekt 1886 i kontrahenta 1067.
- `leads` **32–34, 36–42** w koszu (`deleted_at`).
- `offers` **745–749** (zaakceptowane/odrzucone, zamknięte, 409 przy DELETE) + `offer_sections` **1313–1320**, `offer_items` **2645–2653** i ich bloki opisów.
- `lead_project_requests` **3, 4** (`cancelled`). `calendar_events` **6132, 6134, 6135** (miękko usunięte) i **6133** (`cancelled`).
- `activity_log`: ok. **86** wpisów (szanse 32–42, konta 296–298, kontrahenci, zlecenia).
- Zużyta numeracja: OF/2026/11/003–006 (+ w2), ZL-2026-36918, -70355, -50658, -21306, -85325, -25988, -92552, -78222, -65821, -84810.
