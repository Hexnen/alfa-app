# Bughunt 2026-11-H — pipeline szans oczami handlowca (v1.25.0, commit ac87447)

Rewir: wszystko, co widzi handlowiec (konto z samymi kluczami `handlowy/{pulpit,leady,kontakty,aktywnosci,kalendarz}`,
przypięte do rekordu `salespeople`) na 1366 px i 390 px (isMobile, touch). Bez napraw, same zarzuty.
Kryterium nadrzędne: łatwość obsługi (`PIPELINE-LEADOW-DECYZJE.md`), więc uciążliwość liczę jako błąd.

Dowody (scratchpad `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/bhh/`):
skrypty Playwright `s*.mjs` (desktop, ścieżka 1), `m*.mjs` (telefon), `e*.mjs`/`o*.mjs` (istniejący klient, odnowienie),
`x*.mjs` (błędy), `k1.mjs`/`mk*.mjs` (kanban), `pr*.mjs` (projekt), `wl.mjs` (wykaz VAT); zrzuty w `shots/`.
Konta: `setup.ts` (wiersz `users` + `createSession`, jak `scripts/test-offers-perms.ts`): handlowiec 293 (handlowiec 94), biuro 294, admin 295.
Dane: prefiks „BH-H”, własni kontrahenci 1062 (opiekun = handlowiec testowy, 3 obiekty) i 1063 („niczyj”, 1 obiekt), NIP-y
z poprawną sumą kontrolną spoza kartoteki. Nowi klienci po NIP-ie z wykazu: ORLEN (7740001454) i CD PROJEKT (7342867148),
nazwa zmieniona na „BH-H …” (ten wpis nie jest liczony jako pole).

## Zarzuty

### H1 — WYSOKA: wartość szansy i lejek nie widzą ofert (abonament „—”, MRR w lejku 0 zł)
**Kroki.** Nowa szansa bez wpisywania „Abonament” w dialogu → oferta 500 zł/mies. + 351,36 zł jednorazowo → wysłana.
Karta: „WARTOŚĆ — Abonament —, Wdrożenie —, Ważony abonament 0,00 zł/mies.”; Leady: „Abonament w lejku 0,00 zł”,
„Ważony 0,00 zł”, kolumna „Oferta 0,00 zł/mies.”; Pulpit: „MRR w lejku 0 zł”, „Lejek jest pusty”.
Kwota pojawia się dopiero po wygranej (B5/W5). Plan mówi „źródło prawdy kwot: wybrana oferta > szansa”, a handlowiec
naturalnie wpisuje kwotę raz — w ofercie. Lejek i prognoza są więc ślepe na każdą szansę z ofertą.
**Przyczyna.** `leads.estimated_monthly`/`estimated_setup` ustawiają tylko dialog/PUT szansy i wygrana
(`src/routes/leads.ts` ~l. 3128, 3281); `src/routes/offers.ts` nigdy ich nie dotyka, a KPI i kanban liczą z
`leads.estimated_monthly` (`leads.ts` ~l. 315, `/stats/pipeline` ~l. 684).
**Zrzuty.** `d-19-card-after-send.png`, `d-60-kanban.png`, `m-30-kanban.png`.

### H2 — WYSOKA: telefon — w edytorze oferty nie widać nazw pozycji
Na 390 px kolumna „Pozycja” ma 0 px szerokości (`span.truncate` clientWidth=0): w wierszu widać tylko plakietkę
„stan 0”/„miesięcznie”, rodzaj, ilość i j.m., a „Cena jedn.” i „Wartość” są za prawą krawędzią (przewijanie wewnątrz
tabeli, `overflow-x-auto` sw=482/545 przy cw=336). Handlowiec nie wie, którą pozycję edytuje, i nie widzi ceny bez
przewijania w bok. Dotyczy każdej sekcji (CCTV, Abonament).
**Przyczyna.** `frontend/src/components/offers/OfferSectionCard.tsx` ~l. 344–348: tabela `w-full`, `th Pozycja w-full`,
pozostałe kolumny `whitespace-nowrap` — na wąskim ekranie kolumna z `truncate` dostaje resztę, czyli 0.
**Zrzuty.** `m-15-cctv-row.png`, `m-16-abon-row.png`.

### H3 — ŚREDNIA: arkusz braków — odświeżenie strony i „wstecz” gubią wpisane dane bez pytania
Telefon, karta → stepper „Wizja” → w arkuszu rodzaj „Teren budowy”, pinezka dotknięciem mapy (adres
„ul. Marszałkowska, Lipce Reymontowskie” wpisał się sam) → odświeżenie strony: arkusz znika, szansa nadal
„Kontakt”, nic nie zapisane (`m3.mjs`: „after reload: sheet visible false … 6/6 Komplet do Kontakt”). Przycisk „wstecz”
(Android: sprzętowy) przy otwartym arkuszu przenosi z karty na listę szans, arkusz i jego stan przepadają
(`m4.mjs`: „after back URL …/handlowy/leady”). Pytanie „Zapisz bez przenoszenia / Odrzuć” (F4/W2) działa tylko przy
„Anuluj”/krzyżyku. Na telefonie odświeżenie (pociągnięcie w dół, powrót do zakładki wyrzuconej z pamięci) to
codzienność.
**Sugestia.** Szkic arkusza w `sessionStorage` + `beforeunload`, a „wstecz” zamyka arkusz (wpis w historii przy otwarciu).

### H4 — ŚREDNIA: Kontakty na 390 px — poziomy scroll całej strony (351 px)
`/handlowy/kontakty` na telefonie: `scrollWidth − clientWidth = 351`. Tabela (9 kolumn) rozpycha stronę, zamiast
przewijać się we własnym kontenerze; strona „pływa” w bok razem z nagłówkiem. Na desktopie 0.
**Prawdopodobna przyczyna.** `frontend/src/pages/HandlowyKontakty.tsx` ~l. 384: `grid gap-4` bez `grid-cols-1`/`minmax(0,1fr)`
przy zamkniętym panelu — ścieżka siatki przyjmuje min-content tabeli, `min-w-0` na `Card` nie pomaga.
Do tego cele dotykowe w tabeli: sortowanie 16 px, gwiazdka „główny” 24 px.
**Zrzut.** `m-71-kontakty.png`.

### H5 — ŚREDNIA: odnowienie u klienta „niczyjego” — „przekaż szansę do zatwierdzenia”, ale nie ma czym
Handlowiec → szansa „Odnowienie” na obiekcie 1880 → „Wygrana”: arkusz „Wygrana — zmień warunki” z blokadą
„Zmianę warunków na obiekcie zatwierdza biuro — przekaż szansę do zatwierdzenia” i stopką „Zapis nowych warunków: biuro.”
Na karcie i w arkuszu nie ma akcji „Przekaż do biura” ani powiadomienia; biuro nie wie, że ma coś zatwierdzić.
Jednocześnie arkusz pozwala wypełnić „Od kiedy”, „Abonament po zmianie”, tabelkę „było → będzie” — tych danych nie
da się zapisać, więc biuro wpisze je drugi raz.
**Gdzie.** `frontend/src/components/sales/LeadWinSheet.tsx` ~l. 484, `src/routes/leads.ts` l. 2402 (`RENEWAL_NEEDS_OFFICE`).
**Zrzut.** `d-42-odnowienie-win.png`.

### H6 — ŚREDNIA: wygrana z wczesnego etapu — arkusz udaje, że pola są opcjonalne, potem serwer odrzuca
Szansa na etapie „Nowy” (nowy klient, bez wizji) → „Wygrana” → „Bez oferty”. Arkusz podaje w „Najpierw uzupełnij na
karcie” tylko „Co najmniej jedna usługa”, a rodzaj obiektu, adres, pinezkę, typ instalacji i długość umowy oznacza
„· domyślnie”. Po wypełnieniu czerwonych pól i „Wygrana” serwer zwraca 400 `WIN_MISSING`: „Uzupełnij przed wygraną:
rodzaj obiektu, pinezka na mapie, adres obiektu, typ instalacji (nowa / przejęcie), długość umowy (mies.)” — dopiero
teraz te pola robią się czerwone (druga runda). Pinezka w arkuszu to samo pole tekstowe „link do mapy”, bez mapy
i wyszukiwarki (na telefonie trzeba skądś skopiować link). „Instalacja · uzupełnij” jest czerwona, choć przycisk
„Nowa instalacja” wygląda na wciśnięty.
**Zrzuty.** `d-84-win-at-nowy.png`, `d-88-win-nowy-submit.png`.

### H7 — ŚREDNIA: dialog nowej szansy — błąd zbyt długiej nazwy jest niewidoczny i surowy
Nazwa klienta 267 znaków (pole bez `maxLength`) → „Zapisz”: nic się nie dzieje w widocznym obszarze. Komunikat
„Pole title jest za długie (maks. 200 znaków)” leży na dole przewijanego dialogu (y=1032 przy oknie 800), mówi o polu
„title”, którego handlowiec nie widział (tytuł bierze się z nazwy klienta), i nie wskazuje pola „Nazwa klienta”.
Długie nazwy z wykazu VAT (spółki komandytowe) zdarzają się naprawdę.
**Zrzut.** `d-87-long-error.png` (po przewinięciu do komunikatu).

### H8 — NISKA: „Co dalej” — główny przycisk nieaktywny, właściwa akcja schowana
Na etapie „Wizja” (brakuje tylko oferty) panel ma duży szary, nieaktywny „Przejdź do „Oferta””, a „Zrób ofertę” jest
małym przyciskiem w liście braków (desktop) albo za „Uzupełnij (1)” w arkuszu (telefon, +1 dotknięcie). Plan:
„jedna główna akcja na etap”, dla wizji „Zrób ofertę”. Dolny pasek na telefonie ma „Zrób ofertę” poprawnie — panel nie.
**Zrzuty.** `d-09-wizja.png`, `m-11-wizja.png`.

### H9 — NISKA: karta szansy-odnowienia obiecuje zlecenie
Sekcja „ZLECENIE” na karcie odnowienia: „Zlecenie powstaje razem z wygraną — „Wygrana — utwórz zlecenie” wypełni je…”.
Decyzja właściciela: odnowienie NIE tworzy zlecenia (arkusz sam mówi „bez nowego zlecenia”). Zrzut `d-41-odnowienie-card.png`.

### H10 — NISKA: „Co dalej” przy rozbudowie — tekst i przycisk mówią o różnych etapach
Rozbudowa po wpisaniu e-maila: „Komplet do „Kontakt” — możesz przejść dalej.” obok przycisku „Przejdź do „Wizja””
(`frontend/src/components/sales/LeadNextPanel.tsx` l. 100 vs 125 — przycisk z `maxStage`, napis z `nextStage`).

### H11 — NISKA: „4 kamer”
Odmiana: „4 kamer” w arkuszu wygranej („Liczba kamer · z oferty 4 kamer”), w pasku „Obiekt dziś: … 4 kamer” nad ofertą
rozbudowy i na karcie obiektu w szansie. `LeadWinSheet.tsx` l. 887, `HandlowyOferta.tsx` l. 390,
`HandlowyLeadDetails.tsx` l. 1307 (powinno być 2–4 „kamery”, 5+ „kamer”, 1 „kamera”).

### H12 — NISKA: telefon — przyklejony nagłówek oferty chowa się pod paskiem aplikacji
Po przewinięciu edytora oferty nagłówek (`OfferEditor.tsx` l. 656, `sticky top-0`) wsuwa się pod górny pasek
„Handlowy: Leady”: znika „← Szansa: …”, tytuł „OF/2026/11/002” jest ucięty w połowie; zostają tylko „Udostępnij /
Aktualizuj / Wyślij”. Powrót do szansy wymaga przewinięcia na górę. Zrzut `m-15-cctv-row.png`.

### H13 — NISKA: telefon — cele dotykowe < 44 px poza tym, co poprawił D11
Edytor oferty: nagłówki zwijanych sekcji „Klient i obiekt / Dokument / Dzierżawa / Uwagi / Opisy” 348×24 px, przyciski
kategorii (CCTV, SSWiN…), „+ Pusta sekcja”, „Udostępnij/Aktualizuj/Wyślij”, „← Szansa” 36 px, tytuł sekcji 32 px.
Pulpit: linki szans w „Wymagają uwagi” 20 px, „Wszystkie aktywności/szanse” 20 px. Karta szansy: telefon/e-mail
16–32 px. (Pola pozycji, cykl, kosz i krzyżyki dialogów — 40–44 px, D11 działa.)

### H14 — NISKA: edytor oferty — opisy rozwinięte domyślnie
Po pierwszej zmianie oferta dostaje 3 bloki opisów i sekcja „Opisy na ofercie” otwiera się sama: trzy długie pola
tekstowe pod pozycjami (na telefonie kilka ekranów), choć handlowiec ich zwykle nie rusza. Zrzut `d-14-item-added.png`.

### H15 — NISKA: KPI wygranych — „wdrożenia 0 zł”
Pulpit po wygranej z oferty (jednorazowo 351,36 zł): „Wygrane w tym miesiącu 500 zł · 1 szansa · wdrożenia 0 zł”.
B5 przepisuje przy wygranej tylko abonament, nie `estimated_setup`. Zrzut `d-22-pulpit.png`.

### H16 — NISKA: dwie karty, ta sama wygrana — po 409 przycisk dalej aktywny
Karta A tworzy zlecenie, karta B dostaje czytelne 409 „Szansa ma już zlecenie ZL-2026-43981 — wygrana jest zamknięta”,
ale arkusz zostaje z aktywnym „Wygrana — utwórz zlecenie” i bez „Odśwież”/linku do stanu. Brak duplikatu — dobrze.
Zrzut `d-24-two-tabs-win.png`.

### H17 — NISKA: NIP bez sieci → „Failed to fetch”
Przerwane połączenie przy wyszukiwaniu firmy (symulacja w `wl.mjs`): pod NIP-em surowe angielskie „Failed to fetch”.
Przy nieznalezionym NIP-ie podpis „Siedziba — uzupełni się z wykazu VAT” brzmi, jakby jeszcze miało się uzupełnić
(już wiadomo, że nie). Zrzut `d-95-wykaz-down.png`, `d-81-unknown-nip.png`.

### H18 — NISKA: fałszywe ostrzeżenie o dublowaniu tematu
Dialog szansy na obiekcie „Radom 3”: „Ten klient ma już otwartą szansę: „BH-H Obiekt Radom 2” … Upewnij się, że nie
dublujesz tematu kolegi.” Szansa dotyczy innego obiektu, a reguła to 1 szansa = 1 obiekt, więc ostrzeżenie powinno
dotyczyć tylko tego samego obiektu (na liście obiektów jest zresztą osobna plakietka „otwarta szansa”).

### H19 — NISKA: telefon — lista szans zaczyna się pod 6 kaflami KPI
Na `/handlowy/leady` (390 px) pierwsza karta lejka jest dopiero po ok. 500 px kafli KPI i filtrów (`m-30-kanban.png`).

## Naprawy po QA (F4/B5) — sprawdzone w przeglądarce

| # | Wynik | Jak sprawdzone |
|---|---|---|
| W1 pozycja „co miesiąc” | **działa** | „Abonament → Pusta sekcja → «Abonament monitoringu» + Enter” = pozycja ręczna `billing=monthly`, select „co miesiąc”; „Razem miesięcznie 500 zł”, desktop i 390 px |
| W2 pinezka w arkuszu braków wypełnia adres | **działa** | telefon: dotknięcie mapy → „Ulica/Miasto” wypełnione, pozycja zaliczona; wklejony link `@52.2297,21.0122` → „Aleje Jerozolimskie, Warszawa”; zapis jednym PUT z adresem i lat/lng |
| W3 obiekt z wygranej: współrzędne, adres bez miasta | **działa** | API/DB po wygranej: obiekt 1881 `address="ul. Chemików 7"`, `city="Płock"`, `latitude=52.5849741`, `longitude=19.6501771`; zlecenie `object_address="ul. Chemików 7"` |
| W4 szansa biura z karty obiektu ma opiekuna | **działa** | biuro `/objects/1879` → „Nowa szansa” → Zapisz: `salespersonId=94`, handlowiec widzi szansę (GET 200); dialog „Opiekun klienta: BH-H Handlowiec” |
| W5 KPI „Wygrane w tym miesiącu” z kwotą | **działa** (z uwagą H15) | Pulpit „500 zł”, Leady „900,00 zł/mies.” po 2 wygranych; `estimatedMonthly=500` |
| W7 ekran „Brak dostępu” | **działa** | `/orders/407`, `/objects/1881`, `/technical/oferty`, `/monitoring`→`/technical/projekty`: ekran z nazwą sekcji, desktop i 390 px |
| W8 „/” → pulpit handlowy | **działa** | „/” → `/handlowy/pulpit`, w menu same linki handlowe |
| D1 po zapisie dialogu karta szansy | **działa** | z listy → `/handlowy/leady/25` |
| D2 Enter w wyszukiwarce pinezki | **działa** | „Chemików 7, Płock” + Enter → pinezka i adres |
| D4 kamery z oferty | **działa** | 6× kamera Tiandy → „Liczba kamer · z oferty 6 kamer”; rozbudowa: obiekt 4 + oferta 2 → `cameraCount=6`, źródło `offer` |
| D5 własne potwierdzenie „Wyślij” | **działa** | „Oznaczyć ofertę jako wysłaną?” (`kadry-confirm-ok`) |
| D6 nagłówek arkusza bez dubla | **działa** | „Wygrana — utwórz zlecenie / BH-H ORLEN SPÓŁKA AKCYJNA” raz |
| D7 szansa na istniejącym obiekcie bierze dane z kartoteki | **działa** | chip „Kamery” wciśnięty, „Liczba kamer (łącznie) 4”, „Adres i pinezka z kartoteki”, rodzaj szansy ustawiony |
| D8 oferta rozbudowy | **działa** | „Dokument … · Rozbudowa”, pasek „Obiekt dziś: … · 4 kamer · abonament 400,00 zł/mies.”, API `kind=rozbudowa` |
| D11 cele dotykowe w ofercie | **częściowo** | pola pozycji, cykl, kosz 40 px — OK; nagłówki sekcji 24 px, przyciski 36 px (H13); nazwy pozycji niewidoczne (H2) |
| D12 klawiatura cyfrowa NIP | **działa** | `#lead-nip inputmode=numeric`; arkusz wygranej: długość umowy `numeric`, telefon `type=tel` |
| D14 „0 w bibliotece” bez rady „zapisz jako pakiet” | **działa** | dialog CCTV/Abonament: „Pusta sekcja” jako główna akcja, sekcja nazwana „CCTV”/„Abonament” |
| STAGE_GATE bez strzału | **częściowo (znane)** | następny etap — arkusz bez 4xx; skok o 2 etapy (stepper „Wizja” z „Nowy”, kanban na „Oferta”) — nadal 400 w konsoli, zgodnie z F4 |
| D3, D9, D15 | nie klikane | D3 — nie dodawałem osoby w arkuszu; D9 — wymaga biura; D15 — widziałem tylko „· BH-H Handlowiec” w nagłówku oferty |

Odporność: podwójny klik „Zapisz” w dialogu → 1× `POST /leads`; podwójny klik „Wygrana” → 1× `POST /win` (201);
dwie karty z tą samą wygraną → druga 409 po polsku (H16); powrót z edytora oferty i z designera (SPA) → karta pokazuje
aktualny etap, ofertę i projekt bez przeładowania; zapis w miejscu (e-mail Enter, chip usługi, rodzaj, pinezka, typ
instalacji) odświeża pasek „x/y”, listę braków i kłódki steppera od razu; kanban pokazuje „do Oferta brakuje 1”;
long-press karty na telefonie i „⋮” otwierają „Przenieś do…” z kłódkami.

## Kliknięcia i pola wpisywane ręcznie

| Ścieżka | Kliknięcia | Pola | Cel |
|---|---|---|---|
| 1) nowy klient → zlecenie, desktop (NIP z wykazu, kontakt, Kamery, wizja z pinezką z wyszukiwarki, oferta: kamera z magazynu ×6 + abonament ręczny 500 zł, wysłanie, wygrana bez negocjacji) | **23** | **11** | 20–30 / 7–11 — na granicy pól |
| 1) to samo na telefonie (pinezka dotknięciem mapy) | **20** | **10** | — |
| 2) istniejący klient z NIP-u (3 obiekty) → rozbudowa → oferta | **6–7** (Nowa szansa, Istniejący, obiekt, Zapisz, [Enter e-mail], Przejdź do „Wizja”, Zrób ofertę) | **4** (NIP, osoba, telefon, e-mail) | 4–5 — o 2 za dużo |

Pola z ścieżki 1: NIP, osoba, telefon, e-mail, wyszukiwarka pinezki, szukaj towaru, ilość, nazwa pozycji abonamentu,
cena abonamentu, start usług, długość umowy.

**Do zautomatyzowania / zbędne kroki:**
- **Długość umowy w arkuszu wygranej** — oferta liczy „Wartość kontraktu (12 mies.)”, ale `offers.contract_months` = NULL,
  więc arkusz pyta od zera. Prefill = wartość, którą widział klient (12), albo pole w ofercie (−1 pole).
- **Start usług** — brak wartości domyślnej (np. 1. dzień następnego miesiąca, oznaczony „szacunkowo”; kolumna
  `start_estimated` już istnieje) (−1 pole).
- **Pozycja abonamentu** — handlowiec za każdym razem wpisuje nazwę i cenę; przy usłudze „Kamery” sekcja Abonament
  mogłaby powstać z pozycją „Abonament monitoringu” (−1 pole, −3 kliknięcia: Abonament, Pusta sekcja, Enter).
- **Sekcja CCTV z usług szansy** — szansa ma „Kamery”, oferta startuje pusta (−2 kliknięcia: CCTV, Pusta sekcja).
- **Szansa zapisana od razu na „Kontakt”**, gdy dialog ma komplet (osoba + telefon + e-mail + usługa) — dziś zawsze
  „Nowy” i osobne „Przejdź do „Kontakt”” (−1 klik); przy rozbudowie analogicznie od razu do `maxStage`.
- **Wysłanie oferty → „Negocjacje”** albo jawna podpowiedź; dziś etap zostaje „Oferta” (−1 klik przy prowadzeniu lejka).
- **Wizja → „Zrób ofertę” jako główny przycisk** panelu (H8, −1 dotknięcie na telefonie).
- Ścieżka 2: przy kliencie z jednym obiektem wybór „Istniejący” mógłby się podpowiadać (F4 świadomie nie robi —
  zostawiam jako do decyzji); e-mail kontaktu — gdy klient ma osoby w kartotece, „Z kim rozmawiasz” mogłoby je podpowiadać.

## Konsola i log backendu
- Konsola przeglądarki na wszystkich ścieżkach: **0 `pageerror`, 0 ostrzeżeń Reacta** (klucze, niekontrolowane pola).
  Jedyne błędy to odpowiedzi 4xx używane jako przepływ: 400 `STAGE_GATE` przy skoku o kilka etapów (znane), 400
  `WIN_MISSING` (H6), 409 drugiej wygranej (H16), 400 za długiego tytułu (H7). `win-prefill` wołany 2× przy otwarciu
  arkusza (drobne, nie błąd).
- `/tmp/alfa-backend.log` (2221 linii, tylko odczyt): brak wyjątków i 5xx. 403 na `/api/offers*`, `/api/services`,
  `/api/offers/from-monitoring/1` i 401 nie pochodzą z moich ścieżek handlowca (najpewniej równoległy agent).

## Poza rewirem (zauważone przy przygotowaniu danych)
- `POST /objects` z `mapsUrl` zawierającym współrzędne (`?q=51.40,21.15`) nie ustawia `latitude/longitude` obiektu
  (B5 dodał to dla zlecenia i `PATCH /leads/:id/object`, nie dla kartoteki). `object-options` zwraca wtedy `lat/lng=null`.
- Kontakt z szansy na kliencie „niczyim” (odnowienie, kontrahent 1063) zapisuje się bez `contractor_id`, a przy kliencie
  z opiekunem — z nim. Może zamierzone (cudzy klient), do potwierdzenia.

## Sprzątanie — stan
**Przez API usunięte:** prośba o projekt 2 wycofana (`status=cancelled`), wydarzenie 6131 (`deleted_at`), projekt 57,
oferta-szkic 744, zlecenia 407 i 408, dokumenty WZ 689 i 690, obiekty 1877–1882, kontakty 24–28, kontrahenci 1062–1065,
handlowiec 94, konta 293 i 294 (`/admin/users`), wszystkie sesje (logout); szanse 25–31 — tylko do kosza.

**Zostało (nie da się przez API, w bazie nic nie kasowałem):**
- `users` id **295** `bh-h-admin@example.invalid` (rola admin, 0 sesji) — nie można usunąć własnego konta; do usunięcia innym adminem;
- `leads` id **25–31** w koszu (`deleted_at` ustawione);
- `offers` id **742** i **743** (status `accepted`, wskazują na usunięte zlecenia/kontrahentów) + `offer_sections`
  **1306–1309**, `offer_items` **2639–2642** i ich bloki opisów;
- `lead_project_requests` id **2** (`cancelled`), `calendar_events` id **6131** (miękko usunięte);
- `activity_log` — ok. **63** wpisy (szanse 25–31, konta 293–295);
- zużyta numeracja: OF/2026/11/001–003, ZL-2026-33385, ZL-2026-43981, numery WZ dokumentów 689/690.
