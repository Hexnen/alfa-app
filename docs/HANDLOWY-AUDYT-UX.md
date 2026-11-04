# Handlowy — audyt UX z perspektywy handlowca terenowego (2026-11-02)

Tryb: adwersarz, tylko odczyt. Stan kodu: `master` @ 8d554a0 (v1.22.2), przed wdrożeniem „tylko swoje” (`docs/HANDLOWY-WIDOCZNOSC.md`).
Oceniane: `frontend/src/pages/Handlowy*.tsx`, `frontend/src/components/sales/*`, `src/routes/leads.ts`, `src/routes/contacts.ts`, `src/routes/offers.ts`, `src/services/orders.ts`, `frontend/src/lib/calendar-config.ts`, `src/lib/push.ts`.

## Co działa dobrze (żeby nie psuć)

- Zasada „każda otwarta szansa ma następny krok” jest egzekwowana spójnie: gnicie liczone w jednym miejscu (`src/routes/leads.ts:182`), czerwony baner „Brak zaplanowanej następnej aktywności” na karcie (`HandlowyLeadDetails.tsx:505-518`), lista „Wymagają uwagi” z przyciskiem „Zaplanuj” na pulpicie (`HandlowyPulpit.tsx:366-380`).
- Przegrana wymaga powodu (backend `leads.ts:1033`), pulpit pokazuje top powodów z 30 dni.
- Kanban ma tryb mobilny (swipe kolumn `LeadBoard.tsx:129,152`), telefony i maile są klikalne (`tel:`/`mailto:`).
- Nowa szansa domyślnie przypisana do zalogowanego (`HandlowyLeady.tsx:798`).
- Oś czasu szansy łączy dziennik szansy i jej wydarzeń; utworzenie oferty/zlecenia „dotyka” szansę (`offers.ts:1464-1476`, `orders.ts:729-740`).

## Lista priorytetowa

Wysiłek: S = do pół dnia, M = 1–3 dni, L = tydzień+.

### P1 — łamie codzienną pracę albo przekłamuje lejek

**P1-1. Brak przypomnień i powiadomień dla handlowca.**
- Problem: push istnieje wyłącznie dla techników; handlowiec nie dostaje niczego — ani przypomnienia o spotkaniu za 30 min, ani porannego „masz 3 zaległe”, ani informacji, że kierownik przypisał mu szansę. Cała dyscyplina „następnego kroku” opiera się na tym, że sam otworzy pulpit.
- Dowód: `src/lib/push.ts:2` („powiadomienia o zleceniach dla panelu technika”), jedyny producent `src/lib/calendar-mutations.ts:36` (`queueTechnicianPush`); w schemacie brak pól przypomnień (`grep reminder src/db/schema.ts` = 0).
- Zmiana: (a) poranny digest e-mail per handlowiec (zaległe, dziś, gnijące) — SMTP już jest (`mail.*`); (b) push PWA dla handlowców na infrastrukturze technika (subskrypcje po `salespeople.user_id`), zdarzenia: przypisanie szansy, aktywność za X min, szansa zaczyna gnić.
- Wysiłek: digest S/M, push M (VAPID wciąż nieustawiony na produkcji — patrz pamięć push-launch-todo).

**P1-2. „Zrobione” jednym klikiem nie pyta o wynik ani o następny krok.**
- Problem: na pulpicie, w Aktywnościach i na karcie szansy przycisk „Zrobione” robi PUT `status: done` i odświeża listę. Nie ma pola „jak poszło”, nie ma pytania „co dalej?”. Szansa, której jedyna aktywność właśnie została odhaczona, w tej samej sekundzie wpada w „gnicie”. Podpowiedź „Zaplanuj następną” istnieje tylko w pełnym dialogu wydarzenia, do którego z listy nikt nie wchodzi.
- Dowód: `frontend/src/components/sales/ActivityList.tsx:235-250` (done = PUT, potem `onDone` → `load()`), `HandlowyPulpit.tsx:302`; „Zaplanuj następną” tylko w `CalendarEventDialog.tsx:3031-3048,3177`.
- Zmiana: po „Zrobione” na wydarzeniu z `leadId` otworzyć mały popover: wynik (1 linia, trafia do opisu/osi czasu) + szybkie przyciski „za 2 dni telefon / za tydzień spotkanie / bez następnego kroku” + opcjonalnie „przesuń etap”. Jedno tapnięcie zamiast wejścia w dialog.
- Wysiłek: M.

**P1-3. Zlecenie i oferta nie przesuwają etapu — lejek kłamie.**
- Problem: (a) utworzenie zlecenia z szansy podpina `order_id`, ale zostawia etap (np. „Negocjacje”) — szansa ze zleceniem dalej wisi w lejku i w MRR otwartym, a „Wygrane w tym miesiącu” jej nie liczą; (b) utworzenie oferty nie przesuwa szansy na „Oferta” ani nie przepisuje wartości oferty do `estimatedMonthly/Setup` — handlowiec przepisuje kwoty ręcznie albo lejek pokazuje szacunki sprzed oferty; (c) akceptacja oferty to tylko baner-podpowiedź.
- Dowód: `src/services/orders.ts:729-740` (UPDATE bez `stage`/`won_at`), `src/routes/offers.ts:1464-1476` (tylko log + `touchLead`), `frontend/src/components/offers/OfferEditor.tsx:623` (podpowiedź przy `accepted`).
- Zmiana: przy tworzeniu oferty z szansy — jeśli etap < „oferta”, przesuń na „oferta” i zaproponuj nadpisanie wartości sumami oferty (checkbox domyślnie zaznaczony); przy wysłaniu kolejnej wersji — aktualizuj wartość; przy założeniu zlecenia — zaproponuj „Oznacz jako wygraną” (bez konwersji, bo obiekt powstaje w zleceniu). Decyzja właściciela „akceptacja nie zmienia etapu automatycznie” zostaje — wystarczy jedno kliknięcie zamiast przejścia przez stepper.
- Wysiłek: M.

**P1-4. Przekazanie szansy i zastępstwo — w modelu „tylko swoje” brak narzędzi.**
- Problem: (a) zmiana opiekuna w edycji szansy nie przepina jej otwartych aktywności — po wdrożeniu widoczności nowy opiekun widzi szansę, ale nie widzi zaplanowanych przy niej spotkań (przypisanych do poprzednika), a poprzednik dalej je ma w kalendarzu, choć szansy już nie zobaczy; (b) brak masowego przepisania (odejście/urlop handlowca = klikanie szansa po szansie przez 7-sekcyjny dialog); (c) brak pojęcia zastępcy/urlopu w `salespeople` — w czasie urlopu nikt poza kierownikiem nie widzi zaległych aktywności nieobecnego; (d) kontakty nie mają właściciela (tylko `created_by`), więc „swój kontakt” jest niejednoznaczny: kontakt przy kontrahencie, którego obsługuje dwóch handlowców, zniknie jednemu z nich.
- Dowód: `src/routes/leads.ts:973-1005` (PUT bez kaskady na `calendar_event_salespeople`), brak akcji zbiorczych w `HandlowyLeady.tsx` (`grep bulk|selected` = 0), `src/db/schema.ts:989-1020` (brak `deputy`/nieobecności), `src/db/schema.ts:2937-2954` (kontakt bez `owner`).
- Zmiana: endpoint `POST /leads/reassign {leadIds|fromSalespersonId, toSalespersonId, moveOpenEvents: true}` z wpisem na osi czasu i powiadomieniem nowego opiekuna; zaznaczanie wielu w widoku Lista + akcja „Przekaż”; tabela `salesperson_deputies (salesperson_id, deputy_id, from, to)` rozszerzająca „swoje” zastępcy w oknie dat (helper widoczności z `HANDLOWY-WIDOCZNOSC.md` musi to brać pod uwagę od początku); widoczność kontaktu liczona przez powiązaną szansę/kontrahenta-z-szansą, nie tylko `created_by`.
- Wysiłek: reassign M, zastępstwa M, kontakty S (decyzja) + S.

**P1-5. Dodanie szansy z telefonu jest za ciężkie, a wybór klienta nie ma wyszukiwarki.**
- Problem: jedyna droga to dialog z 7 sekcjami (Szansa, Klient, Obiekt, Pinezka, Wartość, Notatka) na `max-h-[92vh]`. Kontrahent z kartoteki to zwykły `Select` z całą kartoteką (kilka tysięcy pozycji po imporcie KONTRAHENCI.XLSX) — na telefonie nie do użycia, bez wpisywania. Telefon prospektu ma zwykły input bez `type="tel"`. Handlowiec po spotkaniu na parkingu chce w 20 sekund wpisać: kto, telefon, co chce, kiedy oddzwonić.
- Dowód: `frontend/src/components/sales/LeadDialog.tsx:222-529` (sekcje), `:324-341` (Select z `catalog.map`), `:364-369` (telefon bez `type="tel"`); `getContractorCatalog()` ładowane w całości `:141`.
- Zmiana: „Szybka szansa” (przycisk FAB na mobile + na pulpicie): nazwa/telefon/miasto/usługi-chipy/„oddzwoń za…” → tworzy szansę + pierwszą aktywność w jednym POST; resztę uzupełnia się później. Wybór kontrahenta przez istniejący wzorzec combobox z wyszukiwaniem (jak `LeadPicker`/`ContactPicker`). `type="tel"`, `inputMode` na liczbach.
- Wysiłek: M.

### P2 — spowalnia, wymusza obejścia

**P2-1. Brak wykrywania duplikatów przy zakładaniu szansy.**
- Problem: dwóch handlowców (a po „tylko swoje” — nie widząc się nawzajem!) zakłada szansę na tę samą wspólnotę/NIP. Ostrzeżenie o duplikacie istnieje dopiero przy konwersji na wygraną (kontrahent), czyli za późno.
- Dowód: `src/routes/leads.ts:917-971` (POST bez żadnego sprawdzenia), `LeadConvertDialog.tsx:295` (jedyne miejsce ze słowem „duplikat”).
- Zmiana: `GET /leads/duplicates?nip=&phone=&address=&city=&contractorId=` przeszukujące WSZYSTKIE szanse (z pominięciem widoczności, ale zwracające tylko „istnieje otwarta szansa u <handlowiec>, etap X”, bez treści) + ostrzeżenie w dialogu przed zapisem. To ważne właśnie w modelu „tylko swoje”.
- Wysiłek: M.

**P2-2. Pulpit pokazuje liczbę zaległych, ale nie same zaległe.**
- Problem: KPI „Zaległe” i napis „Zaległych: N — zacznij od nich”, a agenda renderuje wyłącznie `buckets.today`. Żeby zacząć od zaległych, trzeba przejść do Aktywności.
- Dowód: `frontend/src/pages/HandlowyPulpit.tsx:291-305` (`events={buckets.today.slice(0, AGENDA_MAX)}`).
- Zmiana: agenda = zaległe (czerwone, na górze) + dziś, jedna lista z „Zrobione/+1 dzień”; zaległe to i tak „zadania na dziś”.
- Wysiłek: S.

**P2-3. Planer trasy wyłączony w kalendarzu handlowym.**
- Problem: handlowiec terenowy jeździ na wizje i spotkania, szanse mają `lat/lng`, planer trasy (OSRM, kotwice) istnieje — ale jest wyłączony flagą.
- Dowód: `frontend/src/lib/calendar-config.ts:196` (`routePlanner: false` w `SALES_CALENDAR`); `leads.lat/lng` w `src/db/schema.ts:2880-2881`.
- Zmiana: włączyć `routePlanner` dla handlowego (punkty z wydarzeń: obiekt → szansa → adres), sprawdzić że kotwice biorą `leads.lat/lng` gdy brak obiektu. Bonus: „szanse w okolicy” — przy wizji w mieście X pokaż otwarte szanse w promieniu 10 km bez następnego kroku.
- Wysiłek: M (S jeśli planer już czyta współrzędne wydarzenia generycznie).

**P2-4. Notatka szansy to jedno nadpisywane pole, bez historii.**
- Problem: „Notatka” na karcie to `leads.notes` edytowane w miejscu; poprzednia treść ginie, a zmiany notatki nie trafiają do osi czasu (`notes` nie ma w polach diffu). Krótka notatka „klient prosi o kontakt po 15.” wymaga więc albo nadpisania całego pola, albo założenia wydarzenia typu notatka w kalendarzu.
- Dowód: `HandlowyLeadDetails.tsx:214-226` (`update({notes})`), `src/routes/leads.ts:886-898` (`DIFF_FIELDS` bez `notes`).
- Zmiana: na karcie szansy pole „Dodaj wpis” (jak komentarz) → wpis na osi czasu z autorem i datą (`activity_log` action `note`); `leads.notes` zostawić jako „opis/ustalenia stałe”.
- Wysiłek: S/M.

**P2-5. Kontakt może należeć tylko do jednej szansy.**
- Problem: typowy klient tej branży to zarządca nieruchomości obsługujący wiele wspólnot = wiele szans. `contacts.lead_id` jest pojedyncze, więc ta sama osoba musi być założona N razy (i znów duplikaty, rozjechane telefony).
- Dowód: `src/db/schema.ts:2942` (`leadId` jako jedna kolumna), karta szansy zbiera kontakty `leadId = id OR contractorId = …` (`src/routes/leads.ts:695-706`) — działa tylko, gdy szansa ma już kontrahenta z kartoteki, prospekt nie.
- Zmiana: tabela łącząca `lead_contacts (lead_id, contact_id, role)`; picker „Dodaj istniejącą osobę” na karcie szansy.
- Wysiłek: M.

**P2-6. Prognoza: brak widoku „co zamknę w tym/następnym miesiącu”.**
- Problem: pulpit pokazuje MRR w lejku (nieważony) per etap; ważony MRR jest tylko w podsumowaniu listy. `expectedCloseDate` jest zbierane, ale nigdzie nie grupowane po miesiącach. Prawdopodobieństwo wpisywane ręcznie, bez domyślnej wartości per etap — w praktyce puste, więc ważony MRR ≈ 0. Kierownik nie ma widoku „lejek per handlowiec”.
- Dowód: `HandlowyPulpit.tsx:257-263` (MRR nieważony), `src/routes/leads.ts:386` (weighted tylko w `GET /`), `LeadDialog.tsx:497-506` (probability ręcznie, brak domyślnych), `src/routes/leads.ts:551-662` (stats bez grupowania po miesiącu zamknięcia i per handlowiec).
- Zmiana: domyślne % per etap w `LEAD_STAGE_META` (nadpisywalne), w `/stats/pipeline` dodać `forecastByMonth` (ważony MRR po `expected_close_date`, 3 miesiące) i `bySalesperson` dla kierownika; kafel „Prognoza” na pulpicie; szanse z przeterminowaną datą zamknięcia oznaczać jak gnijące.
- Wysiłek: M.

**P2-7. Oferta „wychodzi” do modułu technicznego i wymaga cudzego klucza.**
- Problem: „Nowa oferta” z karty szansy przenosi do `/technical/oferty?leadId=` — inna sekcja menu, inny kontekst, powrót do szansy przez historię przeglądarki; handlowiec potrzebuje klucza `technical/oferty` (a koszty/marża dodatkowo `technical/oferty-koszty`). Brak przycisku, gdy klucza nie ma — jest 403 po kliknięciu.
- Dowód: `HandlowyLeadDetails.tsx:321-329` (navigate bez sprawdzenia uprawnienia, w odróżnieniu od „Utwórz zlecenie” z `canOrders` `:338`), `src/middleware/auth.ts:316` (`/offers` → `technical/oferty`).
- Zmiana: ukrywać/wyłączać przycisk bez klucza (S); w edytorze oferty z `leadId` pokazać okruszek „← Szansa: <tytuł>” (S); docelowo skrót „Oferty” w sekcji Handlowy z filtrem „moje szanse”.
- Wysiłek: S.

### P3 — dopracowanie

**P3-1. Powody przegranej bez konkurenta i bez „wróć za…”.**
- Problem: enum powodów jest stały, „konkurencja” nie mówi której; brak daty ponownego kontaktu (umowa z konkurencją kończy się za rok — idealny lead za 11 miesięcy).
- Dowód: `src/db/schema.ts:2853` (`LEAD_LOST_REASONS`), `LeadLostDialog.tsx` (powód + notatka).
- Zmiana: pole `lost_competitor` (tekst z podpowiedziami z historii) + opcjonalne „przypomnij o kliencie dnia…” tworzące zadanie w kalendarzu; statystyka „przegrane do konkurenta X”.
- Wysiłek: S.

**P3-2. Zmiana etapu nie proponuje kolejnego kroku specyficznego dla etapu.**
- Problem: kliknięcie „Wizja lokalna” w stepperze tylko zmienia etap; naturalne byłoby od razu „umów wizję” z typem `wizja` i adresem szansy.
- Dowód: `HandlowyLeadDetails.tsx:189-198` (`setStage` → PATCH → `load()`).
- Zmiana: po przejściu na `wizja`/`oferta`/`negocjacje`, jeśli brak przyszłej aktywności — otworzyć dialog z prefillem typu (wizja/zadanie „wyślij ofertę”/telefon).
- Wysiłek: S.

**P3-3. Mail od klienta nie trafia do szansy.**
- Problem: drop `.msg` działa tylko na komórkę kalendarza (desktop, Outlook); na karcie szansy nie da się upuścić maila, nie ma też adresu „przekaż do CRM”. Historia korespondencji z klientem żyje poza aplikacją.
- Dowód: `frontend/src/components/calendar/CalendarPage.tsx:1258-1340` (strefa zrzutu = komórki kalendarza).
- Zmiana: strefa zrzutu `.msg` na karcie szansy i kontaktu (ten sam `POST /calendar/msg/parse`, prefill `leadId` + `kind=email`, status `done`); później skrzynka IMAP „crm+lead<ID>@”.
- Wysiłek: S (drop na karcie), L (skrzynka).

**P3-4. Karta szansy na telefonie: 7 przycisków w nagłówku, akcje na dole strony.**
- Problem: pasek akcji (`Nowa aktywność`, `Nowa oferta`, `Utwórz zlecenie`, `Wygrana`, `Przegrana`, edycja, kosz) zawija się w kilka rzędów; kosz obok edycji bez odstępu; na telefonie najważniejsze „Zadzwoń” jest schowane w prawej kolumnie, która spada pod oś czasu.
- Dowód: `HandlowyLeadDetails.tsx:315-375` (nagłówek), `:639-680` (klient/telefon w prawej kolumnie `lg:col-span`).
- Zmiana: na `<md` dolny pasek z 3 akcjami (Zadzwoń / Zaplanuj / Etap), reszta w menu „⋯”; blok „Klient + kontakty” przed osią czasu.
- Wysiłek: S/M.

**P3-5. Zależność od trwającej zmiany widoczności.**
- Stan dziś: `GET /leads/:id`, `PUT`, `PATCH /stage`, `/pick?id=` nie sprawdzają właściciela (`src/routes/leads.ts:425-440, 685-692, 973-977, 1021-1025`). To zakres `HANDLOWY-WIDOCZNOSC.md`; przy wdrożeniu pamiętać o: duplikatach (P2-1 musi przeszukiwać poza widocznością, ujawniając minimum), zastępstwach (P1-4) i kontaktach bez właściciela.

## Proponowana kolejność

1. P2-2 (S), P2-7 (S), P1-2 (M) — szybkie i najbardziej odczuwalne codziennie.
2. P1-4 razem z wdrożeniem widoczności (reassign + zastępstwa projektować w tym samym helperze).
3. P1-3, P1-5, P2-1.
4. P1-1 (digest e-mail najpierw, push gdy VAPID ustawiony), P2-6, P2-3.
5. Reszta P2/P3.
