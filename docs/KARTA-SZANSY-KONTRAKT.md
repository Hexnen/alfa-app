# Karta szansy — kontrakt wdrożenia nowego układu (2026-11-28)

Źródła: `docs/KARTA-SZANSY-AUDYT-UX.md` (problemy U1–U13, lista testid, zrzuty stanu obecnego),
`docs/KARTA-SZANSY-MAKIETA.md` (budżet miejsca, mapa funkcji) i makieta
`docs/makiety/karta-szansy-makieta.html` (+ zrzuty obok). **Makieta jest wzorcem wyglądu**; audyt
uzupełnia ją o rzeczy, których makieta nie pokazuje (stan przegranej, zaległe kroki, lepki nagłówek).

## Decyzje przyjęte (rekomendacje obu ekip; właściciel może je cofnąć)
1. Oś czasu + aktywności = jedna „Historia” z filtrem Wszystko / Rozmowy / Zmiany.
2. Szybka notatka nad historią; pole „potem zaplanuj następny krok” domyślnie zaznaczone.
3. Jedna wypełniona akcja główna na etap. „Wygrana” i „Przegrana” przed etapem Oferta — w menu „⋯”.
   W etapie Oferta z wysłaną ofertą główną akcją jest „Wygrana — utwórz zlecenie”, „Negocjacje” jako link.
4. Kwoty przed pierwszą ofertą jako „ok. … zł” z dopiskiem „szacunek”; po ofercie — ze źródłem („z oferty …”).
5. „Następny krok” bierze najpierw ZALEGŁE (U4), potem najbliższy; ten sam krok nie pojawia się dwa razy bez potrzeby.
6. Przegrana: widać powód i notatkę przegranej, akcja „Wznów”, bez tworzenia oferty/projektu.
7. Żadna dzisiejsza funkcja karty nie znika — zmienia tylko miejsce (mapa w KARTA-SZANSY-MAKIETA.md).
8. Wszystkie `data-testid` z listy w audycie zostają (testy i skrypty na nich polegają).

## Strefy i właściciele plików (rozłączne)
### Paczka A — szkielet strony
Pliki: `frontend/src/pages/HandlowyLeadDetails.tsx`, NOWE `frontend/src/components/sales/LeadHeader.tsx`
(tytuł, klient/adres/opiekun, fakty: abonament · wdrożenie · zamknięcie, pasek etapu, akcja główna, „Zaplanuj”, menu „⋯”),
ewentualnie NOWE `frontend/src/components/sales/LeadSideSections.tsx` (prawa kolumna: kolejność i zwijanie zależne od etapu),
układ telefonu (nagłówek + „Teraz” na górze, 3 zakładki, dolny pasek: zadzwoń · akcja główna · menu).
A osadza komponenty paczki B i (później) blok klienta z NIP-em.

### Paczka B — „Teraz” i „Historia”
Pliki: NOWE `frontend/src/components/sales/LeadNowPanel.tsx`, NOWE `frontend/src/components/sales/LeadHistory.tsx`,
oraz istniejące `LeadNextPanel.tsx`, `ReadinessField.tsx`, `ActivityList.tsx`, `LeadProjectSection.tsx`
(tylko nowe OPCJONALNE propsy / warianty kompaktowe — dotychczasowe użycia w innych miejscach nie mogą się zmienić).

Interfejs (B tworzy oba pliki ze szkieletem o tej sygnaturze w PIERWSZYM kroku pracy, A od razu je importuje):
```ts
// lead = obiekt szczegółów szansy dokładnie taki, jaki strona trzyma dziś w stanie (wynik pobrania szansy z api)
export function LeadNowPanel(props: { lead: LeadDetails; canEdit: boolean; onChanged: () => void }): JSX.Element
export function LeadHistory(props: { lead: LeadDetails; canEdit: boolean; onChanged: () => void }): JSX.Element
```
(`LeadDetails` = istniejący typ z `frontend/src/lib/api.ts`; jeśli nazywa się inaczej, użyj istniejącej nazwy — nie twórz nowego typu.)
- `LeadNowPanel`: lewa część — następny krok (zaległe najpierw; „Zrobione”, „Przełóż”, telefon kontaktu); prawa — braki
  do następnego etapu z edycją w miejscu (w Negocjacjach: lista „Do zlecenia”); pod spodem jedna linia informacyjna
  (prośba o projekt, skutki wygranej). To JEDYNE miejsce na ostrzeżenia. Wymagania „na później” zwinięte.
- `LeadHistory`: kompozytor notatki (Telefon/Spotkanie/Mail/Notatka), sekcje Zaplanowane / Wykonane, zmiany pól jako
  szare wiersze, filtr, „Pokaż starsze”.

### Paczka C — klient i NIP (po A/B)
NOWE `frontend/src/components/sales/LeadClientCard.tsx` + ewentualny endpoint w `src/routes/leads.ts`:
status weryfikacji NIP-u w wykazie VAT, przycisk „Uzupełnij z NIP-u” (wypełnia puste, różnice do zatwierdzenia).
Bez migracji (REGON/KRS tylko wyświetlane z wykazu, nie zapisywane).

## Weryfikacja
`npx tsc --noEmit -p tsconfig.json` oraz `cd frontend && npx tsc -p tsconfig.app.json --noEmit`.
Baza dev ma wszystkie szanse w koszu — do oglądania karty używaj KOPII bazy i drugiego backendu na własnym porcie
(sposób opisany w audycie), nigdy nie zapisuj do `data/alfa.db`.

### Paczka D — oferta z V-Tools (po A/B; decyzja właściciela 2026-11-28)
Ofertowanie w CRM nie jest dokończone, a starych ofert z V-Tools (system legacy) nie da się zaimportować.
Szansa ma więc przyjąć „ofertę z V-Tools”: numer oferty + ręcznie przepisane dane (co najmniej abonament
miesięczny, kwota wdrożenia, data oferty; dalsze pola wg tego, czego wymagają bramki etapu i wygrana).
Taka oferta liczy się jak oferta przy szansie (bramka etapu Oferta, kwoty w nagłówku ze źródłem „V-Tools nr …”,
prefill wygranej). Ścieżka docelowo zostanie ZABLOKOWANA — musi mieć wyłącznik w ustawieniach (po wyłączeniu:
nie da się dodać nowej, istniejące zostają czytelne). Backend: `src/db/schema.ts` + migracja, `src/routes/leads.ts`,
`src/lib/lead-readiness.ts`; front: NOWE `frontend/src/components/sales/LeadExternalOffer.tsx` osadzane w sekcji Oferty.

## Paczka B — wdrożenie (2026-11-28)

**Zrobione.**
- `LeadNowPanel.tsx` (`{ lead, canEdit, onChanged }`): lewa „Następny krok” — `pickNextStep` = najstarszy ZALEGŁY → dzisiejszy → najbliższy (U4); tytuł z typem, termin „pon. 30 listopada, 10:00”, „za N dni” / „zaległe od 26.11 · 2 dni” (czerwono), telefon (kontakt wydarzenia albo ta sama kolejność co nagłówek, K1), miejsce; „Zrobione” i „Przełóż” (menu: jutro / pojutrze / za tydzień — liczone od dziś, gdy zaległe — oraz „Inny termin…” = okno wydarzenia). Brak kroku: czerwona kropka + „Zaplanuj”. Prawa „Do etapu «X»” / „Do zlecenia”: licznik i pasek z `lead.readiness` (front braków nie liczy), braki z edycją w miejscu (`ReadinessField`), na telefonie zwinięte pod „Uzupełnij (n)”; spełnione wymagania bieżącego i następnego etapu (przed wygraną: lista „do zlecenia” + oferta) jako ciche wiersze z wartością; „Później, do zlecenia: N pól” zwinięte (rozwinięcie pozwala uzupełnić pola wygranej z wyprzedzeniem); „Warto uzupełnić” zwinięte; przy komplecie link „Przejdź dalej” (własny `useLeadStageMove` + arkusz braków). Pas informacji (jedyne ostrzeżenia karty): >1 zaległa, cisza (rot idle), czekająca prośba o projekt (z „Pokaż” → przewija do `[data-testid=lead-project]`), skutki wygranej / odnowienia, wygrana bez zlecenia.
- `LeadHistory.tsx` (`{ lead, canEdit, onChanged }`): kompozytor „Co ustaliłeś?…” + Telefon/Spotkanie/Mail/Notatka + „potem zaplanuj następny krok” (domyślnie zaznaczone, ukryte na zamkniętej) + „Zapisz” (Ctrl+Enter). Zapis = wykonane wydarzenie kalendarza handlowego (tytuł z 1. linii, reszta w opisie); po zapisie z zaznaczonym polem otwiera się `CalendarEventDialog` (nowe, z szansą i opiekunem). Historia z filtrem Wszystko / Rozmowy / Zmiany; „Zaplanowane” (bez kroku z „Teraz” — decyzja 5) i „Wykonane” przemieszane z wpisami osi czasu jako szare jednowierszowe; wpisy tego samego autora z tych samych sekund zbite w jeden wiersz (D1); „Pokaż starsze (N)” (8 na start, +20).
- Oba komponenty same pobierają aktywności (`useLeadEvents` w `LeadHistory.tsx`, wspólny bufor per obiekt `lead` → jedno zapytanie na render strony) i odświeżają je przy każdym nowym obiekcie `lead`; po akcji wołają `onChanged()`. Każdy ma własny `CalendarEventDialog` (`useLeadEventDialog`); `LeadNowPanel` też własny `LeadDialog` (edycja z `ReadinessField`) i arkusz braków.

**Nowe propsy / eksporty (opcjonalne, dotychczasowe użycia bez zmian):**
- `ActivityList.tsx`: eksport `toSalesEventInput`, `shiftDays`, `markActivityDone(ev)`, `moveActivityToDay(ev, "YYYY-MM-DD")`, komponent `ActivityStreamRow` (wiersz strumienia z makiety; testid `${prefix}-row|open|done|postpone-${id}` jak w `ActivityList`).
- `LeadProjectSection`: `compact?: boolean` — wariant pod wąską kolumnę (prośba w 1–2 liniach + „Wycofaj prośbę”, projekty jako zwięzłe wiersze z miniaturą i linkami „Otwórz” / „Oferta z projektu”, blokada „do wizji” jako jedna linia z „Uzupełnij”, akcje jako linki). Wszystkie `lead-project-*` testid zachowane. **Paczka A jeszcze go nie włączyła** (`LeadSideSections.tsx:199`) — wystarczy dopisać `compact`.
- `LeadNextPanel.tsx`, `ReadinessField.tsx` — bez zmian (panel „Teraz” zastępuje `LeadNextPanel` na karcie; komponent zostaje dla innych miejsc/porównań).

**testid przeniesione do nowych komponentów:** `lead-next-panel` (+`data-slot="lead-co-dalej"`), `lead-next-progress`, `lead-next-summary` (sr-only), `lead-next-complete`, `lead-next-list`, `lead-next-item-{key}`, `lead-next-fill`, `lead-next-main` (teraz link „Przejdź dalej”), `lead-next-win-hint`, `lead-next-hints-toggle`, `lead-no-next`, `lead-plan-next`, `lead-next-row|open|done|postpone-{id}`, `lead-activity-list`, `lead-timeline`, `lead-overdue-* / lead-today-* / lead-upcoming-* / lead-done-*`. Nowe: `lead-now-panel` (`data-state`), `lead-now-next`, `lead-now-notes`, `lead-now-note-{resume|overdue|rot|request|win}`, `lead-next-postpone-{1d|2d|7d|pick}`, `lead-next-done-list`, `lead-next-ok-{key}`, `lead-next-later-toggle|list`, `lead-history`, `lead-composer`, `lead-composer-text|plan-next|save|type-{telefon|spotkanie|email|notatka}`, `lead-history-filter-{all|talks|changes}`, `lead-history-more`, `lead-history-empty`, `lead-change-{…}`.

**Odstępstwa i pułapki.**
- „Notatka” z kompozytora zapisuje się jako wydarzenie typu `zadanie` — typ kalendarza `notatka` to kafelek wskazujący istniejącą notatkę i backend odrzuca go bez `noteId`.
- Spełnione wymagania: listę i wartości dobiera front (`ownRequirements`, lustro `stageChecks` z `src/lib/lead-readiness.ts` — tylko do podpisów). O tym, CZY coś brakuje, decyduje wyłącznie `readiness.missing`. Przy zmianie wymagań w backendzie trzeba dopisać etykietę tutaj, inaczej spełnione pole po prostu się nie pokaże (nic się nie zepsuje).
- „Później, do zlecenia: N” = `readiness.blocked.wygrany − braki bieżące (bez oferty)`; obejmuje też pola etapów pośrednich, rozwinięta lista pokazuje tylko pola wygranej, których wartości front nie widzi.
- Wygrana / przegrana: panel zwija się do samego pasa informacji (np. „zlecenie nie powstało”), a bez komunikatów nie renderuje się wcale — datę, powód i notatkę przegranej oraz zlecenie pokazuje rząd faktów Paczki A (inaczej był dubel). `lead-resume-hint` nie jest używany przez B — komunikat ma `lead-now-note-resume`.
- Strona osadza `LeadHistory` dwa razy (desktop + zakładka telefonu) — obie instancje dzielą jedno zapytanie o aktywności, ale każda ma własny kompozytor i okno.
- W aplikacji głównej nie ma trybu ciemnego (tylko `/technik`); komponenty używają tokenów i wariantów `dark:`, sprawdzone przez wymuszenie klasy `dark`.
- Przeklikane na kopii bazy (backend 4023): notatka z kompozytora (z i bez „zaplanuj następny krok”), „Zrobione” na zaległym kroku (następny krok przeskakuje na kolejny), „Przełóż → jutro”, uzupełnienie braku w miejscu (typ instalacji, usługi — licznik 5→6 z 8), filtry historii, „Zaplanuj” przy braku kroku, „Uzupełnij (n)” na 390. Zrzuty: `scratchpad/pkg-b/b-*.png`, seed `scratchpad/pkg-b/seed.cjs`.

## Paczka A — wdrożenie (2026-11-28)

**Pliki:** `frontend/src/pages/HandlowyLeadDetails.tsx` (przepisany szkielet), NOWE
`frontend/src/components/sales/LeadHeader.tsx`, NOWE `frontend/src/components/sales/LeadSideSections.tsx`.
Backend bez zmian, nowych zależności brak. `tsc -p tsconfig.app.json` czysty (stan z końca pracy B).

**Co zrobione**
- `LeadHeader`: powrót, tytuł 26 px (edycja dwuklikiem → `lead-title-input`, ołówek zniknął), cicha linia
  klient · adres · opiekun (+ pigułka rodzaju `lead-kind-pill`, gdy ≠ nowy obiekt). Po prawej: drugorzędne
  link-przyciski (od etapu Oferta: „Przegrana” `lead-mark-lost`; „Wygrana” `lead-mark-won`, gdy nie jest akcją
  główną), JEDNA wypełniona akcja główna (`lead-primary`, wygrana na zielono), „Zaplanuj” (`lead-plan-activity`),
  „⋯” (`lead-more`). Tytuł + akcje to lepki pasek od `md` (wzorzec `ObjectDetails`).
- Fakty: Abonament / Wdrożenie / Zamknięcie (22 px, etykiety 11 px wersalikami). Przed pierwszą wysłaną/przyjętą
  ofertą „ok. … zł” + „szacunek”; potem „z oferty OF/…” (oferta, której kwota = kwota szansy, tolerancja 0,5 zł)
  albo „wartość szansy”. Wygrana: kafel „Zlecenie” (link) albo „nie powstało” (`lead-resume-hint`); przegrana:
  kafel „Przegrana: powód” + data, notatka w dymku.
- Pasek etapu (`lead-stepper`, odcinki `lead-stage-{etap}` z `data-locked`): kolor etapu dla bieżącego, szary
  + ✓ dla przebytych, kłódka z liczbą (od `md`), przekreślona wizja przy odnowieniu, na zamkniętej szansie bez
  kłódek; pigułka `lead-stage-pill` = podpis bieżącego odcinka (otwarte) / pigułka „Wygrany”/„Przegrany”.
- Akcja główna — logika bez zmian; nowa tylko „Wznów” dla przegranej (otwiera `LeadMoveSheet`).
  „⋯”: Przenieś do… (na przegranej „Wznów — przenieś do…”), Nowa oferta (poza przegraną), Wygrana (gdy nie jest
  główną), Przegrana…, Edytuj, Usuń (z powodem blokady G12) — wszystkie pozycje także na PC (koniec `mobileOnly`).
- `LeadSideSections`: bloki w ramkach z cichym tytułem, zwijane, kolejność i rozwinięcie per etap (tabela
  `LAYOUT`), stan zwinięcia resetowany przy zmianie etapu. Bloki: Osoba kontaktowa (telefon/e-mail prospektu
  tylko gdy nie dubluje osób), Klient, Ustalenia (4 linie + „Pokaż całość”, edycja `lead-notes-input`), Obiekt
  i zakres („Mapa” w nagłówku, „dziś: …” dla obiektu z kartoteki, chipy usług, `lead-plan-facts`), Projekt CCTV
  (`LeadProjectSection` bez zmian), Oferty (wysłana/przyjęta wyróżniona i pierwsza), Zlecenie (tylko gdy jest
  albo przy odnowieniu), Szczegóły szansy (NIP, źródło, rodzaj, typ instalacji, ważony abonament, ostatni
  kontakt, opiekun, utworzona).
- Strona: `LeadHeader` → błędy (`lead-error`) → `LeadNowPanel` na całą szerokość → siatka
  `lg:grid-cols-[1.75fr_1fr]` (lewa `LeadHistory`, prawa `LeadSideSections`). Strona pobiera już tylko szansę
  (aktywności pobiera B). `CalendarEventDialog` zostaje tylko w trybie „create” (Zaplanuj / Umów wizję / Zaplanuj kontakt).
- Telefon (<768, `matchMedia`): nagłówek + „Teraz”, potem zakładki Aktywność · Klient i obiekt · Oferty i projekt
  (`lead-tab-*`; domyślna: oferta/negocjacje/wygrany → Oferty, reszta → Aktywność). Dolny pasek: zadzwoń ·
  akcja główna (krótka etykieta „Wygrana — zlecenie”) · zaplanuj · „⋯”; treść ma `pb-28`, więc pasek nie
  zasłania końca strony.
- Przegrana: bez tworzenia oferty i projektu (blok Ofert bez przycisków, `LeadProjectSection` z `editable=false`).

**Odstępstwa od makiety**
- Lepki jest tylko pasek tytułu z akcjami, nie cały nagłówek z faktami (fakty + pasek etapu ≈ 90 px — przy
  przewijaniu historii zabierałyby za dużo).
- Na telefonie bez „ok.” i bez numeru oferty w dopisku („z oferty”) — trzy fakty w rzędzie się nie mieszczą;
  kłódki na pasku etapu tylko od `md` (braki i tak są w „Teraz”).
- Notatka przegranej: w całości w panelu „Teraz” (B), w nagłówku tylko powód + data (żeby nie dublować, U6).
- „Klient” to osobny zwinięty blok (makieta B sklejała „Klient, obiekt i szczegóły”) — to miejsce dla Paczki C.
- Telefon „Zaplanuj” jest ikoną w dolnym pasku (makieta pokazywała ją tylko w nagłówku).

**Dla C / D**
- C: podmienić `case "client"` w `LeadSideSections` na `LeadClientCard` (funkcja `ClientBlock` do usunięcia).
  NIP jest też w „Szczegółach” — po C można go stamtąd zdjąć.
- D: ofertę z V-Tools osadzić w `OffersBlock` (pod listą ofert); źródło kwot w nagłówku — funkcja `amountSource`
  w `LeadHeader.tsx` (dopisać „V-Tools nr …”).

**Pułapki / otwarte**
- `data-testid="lead-rotting"` nie istnieje — gnicie pokazuje panel „Teraz” (B) bez tego ID; trzeba je dopiąć w B.
- `lead-timeline`, `lead-activity-list`, `lead-no-next`, `lead-plan-next`, `lead-next-*` — po stronie B.
- Na 390 px dla przegranej (#45 w kopii) `LeadNowPanel` nic nie renderował (na 1440 tak) — do sprawdzenia w B.
- `sticky` musi być dzieckiem wysokiego kontenera strony — dlatego `LeadHeader` zwraca fragment, nie `<header>`.
- Oglądanie: kopia bazy + seed `scratchpad/pkg-a/seed.cjs` (przywraca 6 szans: Nowy, Wizja, Oferta z wysłaną
  ofertą, Negocjacje, Wygrany bez zlecenia, Przegrany; wyłącza pocztę; sesja `pkgaleadcard0001`), backend
  `ALFA_DB_PATH=<kopia> PORT=4021 npx tsx src/index.ts`, zrzuty `scratchpad/pkg-a/shot.cjs` (Playwright, `/api` → 4021).

## Paczka C — wdrożenie (2026-11-28)

**Pliki:** NOWE `frontend/src/components/sales/LeadClientCard.tsx`; zmiany punktowe: `LeadSideSections.tsx`,
`LeadNowPanel.tsx`, `LeadHeader.tsx`, `frontend/src/lib/api.ts` (typ `LeadNipCheck`), `src/routes/leads.ts`
(TYLKO handler `GET /leads/nip-check/:nip`). Bez migracji, bez zapisu nowych pól, bez nowych zależności.

**Klient i NIP (`LeadClientCard({ lead, canEdit, onChanged, open?, onToggle?, canSeeContractors? })`)**
- Osadzony w `case "client"` `LeadSideSections` (stara `ClientBlock` usunięta; NIP zdjęty ze „Szczegółów”).
  Ramka i nagłówek jak `SideBlock` (`lead-side-client`), zwijanie sterowane przez `LeadSideSections`.
- Nagłówek: zwinięty — nazwa · NIP (`lead-client-summary`); zawsze — znacznik `lead-client-verify`
  (`data-status`): `active` „VAT czynny” (zielony), `exempt` „VAT zwolniony”, `notListed` „nie figuruje w wykazie
  VAT” (bursztyn), `unchecked` „NIP niesprawdzony”, `noNip` „brak NIP-u”, `badNip` „błędny NIP” (czerwony, suma
  kontrolna liczona na froncie), `checking`, `failed` „nie udało się sprawdzić” (+ „Spróbuj ponownie”
  `lead-client-retry`, w środku bloku `lead-client-failed`).
- Backend: `nip-check?registry=1` zwraca dodatkowo `registryStatus: "found" | "not_found" | "error" | null`
  (wcześniej `registry: null` mieszało „nie figuruje” z awarią MF) i w `registry` pola odczytowe `regon`, `krs`.
- Cache: pamięć modułu + `sessionStorage` (`alfa.leadNipCheck.v1:<nip>:<leadId>`, TTL 30 min); zapisywane tylko
  `found`/`not_found` — awaria MF nie trafia do cache; równoległe zapytania o ten sam klucz współdzielą obietnicę.
  Sprawdzone: przeładowanie karty nie robi drugiego zapytania. Zapytanie leci, gdy blok jest zamontowany — na
  telefonie dopiero po wejściu w zakładkę „Klient i obiekt” (na PC od razu).
- Rozwinięty: dane na szansie (nazwa, NIP, siedziba, telefon/e-mail firmy), kartoteka (`lead-client-in-registry`
  przy prospekcie z NIP-em z kartoteki — tylko informacja + link; podpięcie pod kontrahenta zostaje w „Edytuj
  szansę”, bo zmienia obiekt/kontakty), inne otwarte szanse tego NIP-u (`lead-client-other-leads`, bez bieżącej —
  `excludeLeadId`), ramka „W wykazie VAT” (`lead-client-registry`: nazwa, siedziba, status, REGON, KRS) i zdanie o
  różnicach albo „zgadzają się” (`lead-client-match`).
- „Uzupełnij z NIP-u” (`lead-client-fill` → `lead-client-fill-panel`, wiersze `lead-client-fill-<pole>`,
  `lead-client-fill-apply`): nazwa/adres/kod/miasto; puste zaznaczone, różne odznaczone, para „jest → w wykazie”;
  zapis `leadsApi.update` (PUT `/leads/:id`). Porównanie bez wielkości liter i wielokrotnych spacji.
- Szansa z kontrahentem: dane z `getContractor` (tylko z dostępem do kontrahentów), porównanie z wykazem
  (`lead-client-diffs`) i link do kartoteki (`lead-client-contractor-link`) — karta szansy NIE nadpisuje kartoteki.
  Bez dostępu do kontrahentów: NIP nieznany → bez znacznika, cicha informacja.
- Brak / błędny NIP (prospekt): pole w miejscu (`lead-client-nip-entry`, `lead-client-nip-input`, auto-format,
  `lead-client-nip-invalid` przy złej sumie) → po 10 poprawnych cyfrach sprawdzenie i ten sam panel wyboru;
  „Zapisz NIP i N pól” / „Zapisz sam NIP”. **Pułapka:** backend przy NOWYM NIP-ie sam dopisuje adres z MF, gdy w body
  nie ma pól adresu (`fillProspectAddress`) — panel zawsze wysyła `prospectAddress/PostalCode/City` (bieżące albo
  wybrane), żeby odznaczone pole naprawdę zostało. `NIPField` nie użyty: robi własne zapytania (kartoteka przez
  moduł kontrahentów, MF bez kontekstu szansy) — tu wystarczy walidacja z `lib/nip.ts` i jedno `nip-check`.
- Bez `canEdit`: tylko odczyt (bez przycisku i bez pola NIP-u).

**Szlif po A i B**
1. `LeadProjectSection compact` włączony w „Projekt CCTV” (cicha linia z kłódką + „Uzupełnij”, akcje jako linki).
2. `data-testid="lead-rotting"` — na treści komunikatu o ciszy w pasie „Teraz” (`lead-now-note-rot` zostaje na `<li>`).
3. Notatka przegranej widoczna na każdej szerokości: linia `lead-lost-note` pod faktami w `LeadHeader` (dymek usunięty).
4. Tytuł kroku w „Teraz” bez dubla typu: `typedTitle` pomija „Telefon: ”, gdy tytuł zaczyna się od nazwy typu.
5. `lead-resume-hint` istnieje (kafel „Zlecenie: nie powstało” w nagłówku) — potwierdzone w DOM (#48).
6. Na kopii (seed `scratchpad/pkg-c/seed-c.cjs`, szansa #49: kontrahent ASILI + obiekt, rozbudowa, etap Oferta bez
   oferty) potwierdzone w DOM: `lead-kind-pill`, `lead-mark-won`, `lead-object-summary`, `lead-object-link`.
7. Własny przegląd (1440/390, wszystkie etapy): na zamkniętej szansie puste bloki (kontakt, ustalenia, oferty)
   domyślnie zwinięte z „brak”; „+ Wariant” ofert ukryty na zamkniętej szansie; na telefonie kafel „Zlecenie”
   mówi „brak” zamiast obciętego „nie pows…”; „Rodzaj” zdjęty z bloku „Obiekt i zakres” (dubel pigułki nagłówka).
- Paczka D: w `OffersBlock` zostawiony komentarz-miejsce na `<LeadExternalOffers …/>` (pod listą ofert z CRM).

**Weryfikacja:** oba `tsc` czyste; `MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts scripts/test-leads.ts` — przeszło.
Przeklikane na kopii (backend 4025, prawdziwy wykaz MF — sieć działa): czynny NIP (PKO BP, ORLEN, ASILI), „nie
figuruje” (#48), błędny NIP (#44, #47 + wpisanie błędnego w polu), awaria MF (podmieniona odpowiedź w Playwright →
„nie udało się sprawdzić” + ponów), „Uzupełnij z NIP-u” z pustymi i różnymi polami (#46: zapisane tylko puste),
wpisanie NIP-u na szansie bez NIP-u (#43: NIP + adres/kod/miasto, nazwa zostawiona), szansa z kontrahentem (#49).
Nie sprawdzone: konto bez `canEdit` i bez dostępu do kontrahentów (tylko z kodu). Zrzuty: `scratchpad/pkg-c/c*.png`.

**Otwarte:** podpięcie prospekta pod znalezionego w kartotece kontrahenta wprost z bloku (dziś tylko informacja);
`lead-new-offer` w pustym bloku Ofert dubluje akcję główną „Zrób ofertę” (zostawione — testid z listy audytu).

## Paczka D — wdrożenie (2026-11-28)

**Pliki.** NOWE: `src/db/migrations/0126_lead_external_offers.sql` (+ wpis w `_journal.json`, `when` = 1789300033000 —
konwencja +1000, nie „bieżący czas”: duży `when` po cichu zablokowałby kolejne migracje innych sesji),
`src/lib/lead-external-offers.ts`, `src/routes/lead-external-offers.ts` (router pod `/leads`, zamontowany w
`src/routes/index.ts` obok `lead-projects`), `frontend/src/components/sales/LeadExternalOffer.tsx`,
`scripts/test-lead-external-offer.ts`. ZMIENIONE: `src/db/schema.ts` (tabela `leadExternalOffers`),
`src/routes/offers.ts` (wybór oferty + kwoty szansy), `src/lib/lead-readiness.ts`, `src/lib/sales-leads.ts`
(`offersCount`), `src/routes/leads.ts` (szczegóły, arkusz wygranej, wygrana), `src/lib/company-config.ts` +
`frontend/src/pages/AdminCompany.tsx` (wyłącznik), `frontend/src/lib/api.ts`, `LeadWinSheet.tsx` (pigułka „V-Tools”).

**Model** — `lead_external_offers`: `lead_id` (FK, cascade), `number` (wymagany, ≤60, unikalny w szansie bez
wielkości liter), `offer_date` (≤ dziś), `monthly_net` (wymagany, ≥0; 0 = bez abonamentu), `setup_net`,
`contract_months` (1–120), `camera_count` (0–10000), `description` (≤500), `status` `sent|accepted|rejected`
(wysłana / wybrana / odrzucona — podzbiór statusów ofert CRM; „wybrana” = `accepted`, bo tak `pickLeadOffer`
traktuje ofertę zaakceptowaną), `created_by/at`, `updated_by/at`. Oferta musi mieć abonament > 0 albo wdrożenie > 0.
Pola dodatkowe — tylko te, które oferta CRM przekazuje dalej: **`contract_months`** (bramka wygranej „Długość umowy”
przy abonamencie: `l.contractMonths ?? offer.contractMonths`; prefill `contractLengthMonths` zlecenia) i
**`camera_count`** (bramka wygranej „Liczba kamer” przy usłudze kamery: `l.cameraCount ?? offer.cameras`; prefill
`cameraCount` i `isCameraInstallation`). Linie GI/OFI, dzierżawa i spółka wystawiająca nie są przepisywane (pola
puste, handlowiec uzupełnia w arkuszu jak przy szansie bez oferty).

**Endpointy** (`{ success, data: { item, items, enabled, chosenOffer } }`; uprawnienia jak szansa: odczyt
`handlowy/leady|pulpit`, zapis `handlowy/leady: edit`, cudza szansa 404):
`GET /leads/:id/external-offers` · `POST` (201; 400 `VTOOLS_DISABLED` przy wyłączniku) ·
`PUT …/:offerId` (pola częściowo; `status` tylko `sent`↔`rejected`) · `POST …/:offerId/choose` (wybór; 409
`CRM_OFFER_ACCEPTED`, gdy szansa ma zaakceptowaną ofertę CRM) · `DELETE …/:offerId`. Szansa wygrana/przegrana →
409 `LEAD_CLOSED` na każdym zapisie. `GET /leads/:id` ma nowe pola: `externalOffers[]`, `externalOffersEnabled`,
`chosenOffer: { source: "crm"|"vtools", id, label, status } | null`. Dziennik szansy: `field = "vtools_offer"`
(`linked` dodanie, `updated` poprawka, `status_changed` wybór/odrzucenie/zamknięcie po wygranej, `unlinked` usunięcie).

**Jak działa w lejku.**
- Jedna reguła wyboru: oferty CRM i V-Tools sklejone w jedną listę (`mergeOfferCandidates`: data oferty malejąco,
  przy remisie później założona) i `pickLeadOffer` (zaakceptowana/wybrana > najnowsza ważna wysłana > szkic/po
  terminie). Używają jej: kwota szansy (`syncLeadEstimateFromOffers`), oferta bramek (`loadReadinessInputs`) i domyślna
  oferta arkusza wygranej. „Wybierz tę ofertę” = `accepted`; inna wybrana V-Tools wraca na `sent` (jedna wybrana).
- Bramka „Oferta”: oferta V-Tools liczy się do `offersCount` (jak CRM — także odrzucona); dodanie przesuwa szansę
  z nowy/kontakt/wizja na „Oferta” (`autoAdvanceToOffer`), gdy bramka przechodzi.
- Kwoty szansy: przeliczane tylko, gdy zapis zmienił podpis kwot wybranej oferty (R7). Wpisy dziennika
  „Z oferty V-Tools nr …: abonament …” — prefiks „Z oferty” zachowany, więc logika „kwota ręczna nowsza niż oferta”
  i powrót kwoty sprzed oferty (L9) działają bez zmian.
- Arkusz wygranej: oferta V-Tools jest na liście `prefill.offers` z **UJEMNYM id** (`-externalOfferId`), `source:
  "vtools"`, `number: "V-Tools nr …"` — arkusz działa bez zmian logiki. Do wygrania: `sent` i `accepted` (nie ma
  szkicu ani terminu ważności). `win-prefill` przyjmuje też `?externalOfferId=N`, `POST /win` — `externalOfferId`
  albo `offerId: -N`. Wybrana V-Tools działa jak oferta (tryb ścisły R4/W3-3, G1: abonament 0 = brak abonamentu, nie
  szacunek szansy). Wygrana: oferta → `accepted`, pozostałe V-Tools i otwarte CRM → `rejected`; numer trafia do
  istniejącego pola zlecenia **`orders.vtools_offer_number`** (formularz ZDW ma je od dawna) i do uwag
  („Z oferty V-Tools nr … — opis”). Wygrana ofertą CRM też zamyka otwarte oferty V-Tools.
  Rozbudowa: `camera_count` traktowane jak kamery z oferty CRM (PRZYROST, stan docelowy = kartoteka + oferta) —
  formularz podpowiada „Rozbudowa: ile kamer dochodzi”.

**Wyłącznik** — ustawienie firmy `vtoolsOffersEnabled` (`app_settings.company.vtools_offers_enabled`, brak wpisu =
włączone), przełącznik w Administracja → Firma, sekcja ze stawkami ofert (pod „Dzierżawa — procent roczny”).
Wyłączony: `POST` → 400 `VTOOLS_DISABLED`; istniejące widoczne, **edycja/wybór/usunięcie dozwolone** (poprawka
literówki w numerze czy kwocie nie otwiera ścieżki na nowo, a blokada zostawiłaby w lejku błędne kwoty), nadal liczą
się w bramce, kwotach i wygranej. Front: brak „+ Oferta z V-Tools”, przy istniejących dopisek „Dodawanie … wyłączone”.

**Jak osadzić (dla orkiestratora / Paczki A).** W `LeadSideSections.tsx` → `OffersBlock`, w miejscu komentarza
„MIEJSCE NA PACZKĘ D”:
```tsx
<LeadExternalOffers lead={lead} canEdit={editable} onChanged={onChanged} onWin={(id) => onWin(id)} />
```
(`onChanged` trzeba przekazać do `OffersBlock`; `onWin` opcjonalne — id ujemne, `LeadWinSheet initialOfferId` je
przyjmuje). Do poprawienia w `OffersBlock`: pusty stan „Jeszcze nie ma oferty” i licznik w tytule/`summary` liczą
tylko `lead.offers` — powinny uwzględniać `lead.externalOffers` (inaczej szansa z samą ofertą V-Tools pokaże „brak”).
Komponent sam chowa się (null), gdy nie ma ofert i nie wolno dodawać. testid: `lead-external-offers`,
`lead-external-offer-{add|list|dialog|save|number|monthly|setup|date|months|cameras|description}`,
`lead-external-offer-{id}` (`data-status`), `-status-{id}`, `-menu-{id}`, `-edit-{id}`, `-reject-{id}`,
`-unreject-{id}`, `-delete-{id}`, `-choose-{id}`, `-win-{id}`, `-delete-confirm`, `-disabled`, `-error`.
**Nagłówek (`LeadHeader.amountSource`)**: zamiast dopasowywać kwotę do `lead.offers`, brać `lead.chosenOffer` —
gdy jest: „z oferty {chosenOffer.label}” (dla V-Tools wyjdzie „z oferty V-Tools nr …”; na telefonie samo „z oferty”
albo „z V-Tools”); gdy `chosenOffer` brak albo kwota szansy ≠ kwota wybranej oferty (ręczna nowsza) — jak dziś
„szacunek” / „wartość szansy”. Uwaga: dziś `real` w `amountSource` liczy tylko oferty CRM `sent|accepted`, więc
szansa z samą ofertą V-Tools pokazuje „szacunek”.

**Pułapki.**
- Dev backend (`tsx watch`, PID z 13:07) przeładował się po zmianach plików i SAM zastosował migrację 0126 na
  `data/alfa.db` (tabela pusta, addytywna; `max(created_at)` = 1789300033000). Nie uruchamiałem migracji ręcznie.
  Kolejna migracja w repo musi mieć `when` > 1789300033000 (np. +1000) i numer 0127.
- Id ofert V-Tools to osobna przestrzeń — w arkuszu wygranej zawsze ujemne; `offerId` dodatnie to wyłącznie CRM.
- `chosenOfferSignature` porównuje same kwoty (jak przed zmianą) — zmiana wyboru przy tych samych kwotach nie
  nadpisuje kwoty wpisanej ręcznie.
- Przegrana szansa: oferty V-Tools tylko do odczytu (decyzja 6 — bez tworzenia ofert); po wznowieniu znowu edytowalne.

**Testy.** `scripts/test-lead-external-offer.ts` — 86 asercji (CRUD, walidacja, uprawnienia, bramka, wybór i
współistnienie z CRM, prefill, wyłącznik przez panel admina, wygrana tylko z V-Tools → zlecenie z numerem i kwotami,
wygrana CRM zamyka V-Tools, usunięcie cofa kwotę). Regresja zielona: test-leads 147, test-lead-order 74,
test-offers 269, test-pipeline-faza2-readiness 88, test-pipeline-faza3 196, test-bughunt-11-l + r7 158.

**Nie zrobione.** Osadzenie na karcie (pliki Paczki A) i źródło kwot w nagłówku — opis wyżej. Brak pola V-Tools
w module Ofert / na liście zleceń poza istniejącym `vtoolsOfferNumber`. Brak sprawdzania, czy ten sam numer V-Tools
nie wisi na innej szansie (tylko w obrębie szansy). Nie przeklikane w przeglądarce (komponent nie jest osadzony).

## Osadzenie V-Tools i szlif końcowy (2026-11-28)

**Pliki:** `LeadExternalOffer.tsx`, `LeadSideSections.tsx`, `LeadHeader.tsx`, `LeadNowPanel.tsx`,
`pages/HandlowyLeadDetails.tsx`. Backend bez zmian (błędu w ścieżce V-Tools nie znalazłem).

**Jedna lista ofert.** `LeadExternalOffer.tsx` eksportuje teraz: `LeadOfferCard` (wspólna karta oferty wg makiety
`.offer`: numer · status, cichy wiersz „co”, kwoty „…/mies.” + „jednorazowo …”, wyróżniona na zielono, odrzucona/po
terminie przygaszona; `data-status`, `data-featured`), `VToolsTag` (cichy obrysowany znacznik „V-TOOLS”),
`useLeadExternalOfferRows` (akcje ofert V-Tools: popraw / klient odrzucił / przywróć / usuń / wybierz / wygrana —
rysuje wiersz + nakładki), `LeadExternalOfferDialog` (okno nowej/poprawianej oferty) i dotychczasowy
`LeadExternalOffers` (samodzielny, karta go już nie używa). `OffersBlock` rysuje jedną `<ul lead-offer-list>`:
wybrana (`lead.chosenOffer`, CRM albo V-Tools) zawsze pierwsza, potem CRM, potem V-Tools. Licznik w tytule, podsumowanie
zwiniętego bloku i pusty stan liczą CRM + V-Tools. „Wygrana z tą ofertą” (link w stopce karty, CRM i V-Tools jednakowo,
`lead-offer-win-{id}` / `lead-external-offer-win-{id}`) tylko gdy otwartych ofert > 1 i NIE na wyróżnionej (tam robi to
akcja główna). „Wybierz tę ofertę” nie pokazuje się na wyróżnionej wysłanej V-Tools.

**Dodawanie.** Okno nowej oferty V-Tools trzyma strona (`vtoolsOpen`), otwierają je: nagłówek bloku Ofert („+ Wariant”
i obok cichy „z V-Tools”, `lead-external-offer-add`), pusty blok (ciche linki „Zrób ofertę” `lead-new-offer` albo „wpisz
ofertę z V-Tools” — przycisk zamieniony na link, bo „Zrób ofertę” była trzy razy: akcja główna, „Teraz”, blok), panel
„Teraz” przy braku „Oferta przy szansie” (`lead-now-vtools`, widoczne też na telefonie, gdzie pole braku jest zwinięte)
i „⋯” → „Oferta z V-Tools…” (`lead-more-vtools`). Warunek: `editable && !closed && !orderId && externalOffersEnabled
!== false` — przy wyłączniku żadna z tych opcji się nie pokazuje, istniejące oferty zostają z dopiskiem
`lead-external-offer-disabled`.

**Nagłówek.** `amountSource(lead, "monthly"|"setup", value)`: „szacunek”, dopóki nie ma wysłanej/przyjętej oferty CRM
ani V-Tools; potem kwota porównana z WYBRANĄ ofertą (`chosenOffer`; CRM: `monthlyPriceNet` lub `monthlyTotal`,
`oneTimePayable`; V-Tools: `monthlyNet`, `setupNet`) → „z oferty {label}” (na telefonie „z oferty” / „z V-Tools”),
inaczej „wartość szansy”. testid `lead-amount-source-{monthly|setup}` z `data-source`.

**Akcja główna.** `hasSent` = wysłana CRM albo V-Tools wysłana/wybrana → w etapie Oferta „Wygrana — utwórz zlecenie”.
Oferta do arkusza: `chosenOffer` (V-Tools → id ujemne), potem dotychczasowe K7. „Teraz”: wiersze „Oferta przy szansie” /
„Oferta” biorą `chosenOffer.label`; komunikat „pozostałe otwarte oferty (n)” liczy też V-Tools.

**Szlif.** `LeadSideSections`: reset zwinięcia przy zmianie etapu bez `useEffect` (wzorzec „poprzedni stan”, lint).

**Przeklikane na kopii (backend 4029, `scratchpad/pkg-f/`, sesja `pkgfleadcard0001`, skrypty `s1–s6.cjs`):** #44 Wizja bez
oferty → „Mam już ofertę z V-Tools” → VT/2026/118 650/12 500 → etap Oferta, nagłówek „z oferty V-Tools nr VT/2026/118”,
akcja „Wygrana”; druga VT/2026/121 (nowsza → wyróżniona, kwoty 720/9900) → „Wybierz” pierwszą (kwoty wracają 650/12 500)
→ poprawa abonamentu 640 (nagłówek 640) → usunięcie drugiej → wygrana z arkusza (oferta „V-Tools · Wybrana”, umowa 36,
kamery 12, uwagi „Z oferty V-Tools nr …”) → zlecenie ZL-2026-42816: `vtools_offer_number` VT/2026/118, `monthly_amount`
640, `contract_length_months` 36, `camera_count` 12; oferta `accepted`. #46: CRM wysłana + V-Tools → wybór V-Tools przy
wysłanej CRM działa (CRM dostaje „Wygrana z tą ofertą”). Wyłącznik w Administracja → Firma: brak „z V-Tools”, linku w
„Teraz” i pozycji „⋯” (#46, #47), istniejąca V-Tools widoczna z dopiskiem; potem włączony z powrotem.

**Uwagi / otwarte.**
- Zlecenie nie ma pola kwoty jednorazowej — wdrożenie z oferty (V-Tools i CRM tak samo) nie trafia na zlecenie.
- Wybór oferty V-Tools z wdrożeniem 0 czyści szacunek wdrożenia szansy (nagłówek „—”) — zgodne z G1, ale warto wiedzieć.
- Kopia bazy sprzed migracji 0127 (`monitoring_projects.updated_by`, ekipa listy projektów) → 500 na
  `/leads/:id/projects` i `win-prefill`, dopóki backend nie zostanie zrestartowany (migruje sam).
- `react-refresh/only-export-components` na eksporcie hooka w `LeadExternalOffer.tsx` (jak `fmtZl` w `LeadHeader`).
- Kwoty czterocyfrowe bez spacji („9900 zł”) — tak formatuje `pl-PL` (makieta pokazuje „9 900”); dotyczy całej karty.
- Zrzuty: `scratchpad/pkg-f/f*.png` (ścieżka), `r-*-1440.png`, `r-*-390-{teraz,oferty}.png`.

## Układ v2 — historia zwinięta i prowadzenie przez proces (2026-11-28)

Powód: właściciel po obejrzeniu karty: „Historia w leadzie zajmuje strasznie dużo miejsca… powinna być zwinięta, a cała przestrzeń lepiej zagospodarowana” oraz „czytelniej dla kogoś, kto nie zna interfejsu; proste i PROWADZĄCE PRZEZ PROCES”. Założenie z makiety (historia jako najszersza, stale rozwinięta kolumna) odrzucone: najwięcej miejsca ma to, nad czym handlowiec pracuje na danym etapie.

Pliki: `HandlowyLeadDetails.tsx`, `LeadHeader.tsx`, `LeadNowPanel.tsx`, `LeadHistory.tsx`, `LeadSideSections.tsx`, punktowo teksty w `LeadClientCard.tsx` i `LeadProjectSection.tsx`. Backend, `api.ts`, `LeadWinSheet`, `ReadinessField`, `LeadGateSheet` bez zmian. Bez nowych zależności.

### Co zmieniono
- **Historia zwinięta (PC/tablet)**: jedna belka `lead-history` z `data-collapsed="1"`: „Historia (N wpisów, M zaplanowane) · Ostatnio: kto · co · kiedy · Pokaż całą historię” (`lead-history-toggle`, `lead-history-count`, `lead-history-summary`). Rozwinięta: dotychczasowy strumień z filtrem, „Zaplanowane”, „Pokaż starsze” i wszystkie dawne `data-testid` (`lead-activity-list`, `lead-timeline`, `lead-history-filter-*`, `lead-planned-more`, `lead-history-more`…); nagłówek „Historia — zwiń” (ten sam `lead-history-toggle`). Stan pamiętany na użytkownika/przeglądarkę: `localStorage["alfa:lead-history-open"]` w try/catch, nie per szansa. Belka stoi na końcu karty.
- **Zaplanowane bez rozwijania historii**: w „Teraz” pod następnym krokiem `lead-now-planned-toggle` „Kolejne zaplanowane: N (w tym zaległe)” rozwija jednolinijkową listę (`lead-now-planned-list`, wiersze `lead-now-planned-<id>` otwierają okno wydarzenia). Komunikat o zaległych odsyła już tam, nie do Historii.
- **Szybka notatka w „Teraz”** (lewa komórka, pod następnym krokiem, nagłówek „Zapisz ustalenie”, `lead-now-composer`): jedna linia pola; typy, „potem zaplanuj następny krok” i „Zapisz” pojawiają się po fokusie albo gdy jest tekst (`lead-composer` ma `data-expanded`). Uzasadnienie: handlowiec zamyka krok („Zrobione”) i zapisuje ustalenie w tym samym miejscu; lewa komórka „Teraz” była w połowie pusta (uwaga czytelności 5). Na zamkniętych etapach „Teraz” = pas informacji + ta sama zwarta notatka. Historia kompozytora już nie pokazuje (prop `showComposer`, domyślnie false). Testidy kompozytora bez zmian.
- **Obszar roboczy pod „Teraz”** (`lead-work`): Oferta/Negocjacje z ofertami — blok Ofert na całą szerokość, karty wariantów obok siebie (`sm:2`, `xl:3` kolumny — porównanie kwot). Reszta bloków w kolumnach gazetowych (`lead-work-columns`: CSS `columns` — 2 od md, 3 od xl; przeglądarka sama wyrównuje wysokość kolumn), najpierw rozwinięte w kolejności etapu, na końcu zwinięte jednowierszowe paski. Telefon: zakładki jak dotąd; zakładka „Aktywność” nazywa się teraz „Historia” (`lead-tab-activity` bez zmian) i pokazuje historię rozwiniętą.
- Kolejność per etap (`LAYOUT`): Nowy — kontakt, klient (NIP), ustalenia, obiekt; oferty/projekt/szczegóły zwinięte. Kontakt — kontakt, ustalenia, obiekt; reszta zwinięta. **Wizja (zmiana)** — obiekt i zakres, projekt CCTV, ustalenia, kontakt; oferty zwinięte (oferta jest bieżącym krokiem w „Teraz” i akcją główną). Oferta/Negocjacje — oferty szeroko, potem obiekt, projekt, kontakt, ustalenia. Wygrany — zlecenie, oferty, obiekt, kontakt. Przegrany — oferty, kontakt, ustalenia; reszta zwinięta.

### Prowadzenie przez proces
- **Pasek etapu mówi, gdzie jestem**: nad paskiem „Krok 3 z 5 · Wizja lokalna” (`lead-stage-step`; odnowienie ma 4 kroki, zamknięte: „Sprawa zakończona” + pigułka), pod paskiem jedno zdanie: co robić na tym etapie i co dalej (`lead-stage-guide`, słownik `STAGE_GUIDE` w `LeadHeader.tsx`, wspólny z „Teraz”). Dopisek o kłódkach tylko, gdy jakaś kłódka jest.
- **„Co zrobić, żeby przejść do etapu „X”” / „…utworzyć zlecenie”** (prawa komórka „Teraz”, `lead-next-panel`): ponumerowana lista w kolejności wykonywania — zrobione (zielone ✓ + wartość, `lead-next-done-list`, wiersze `lead-next-ok-*`), bieżący (wyróżniony, `data-current="1"`, z polem `ReadinessField` albo przyciskiem), kolejne (przygaszone, z cichym „Uzupełnij” `lead-next-edit-<key>`; braki z backendu w `lead-next-list`, wiersze `lead-next-item-*`). Licznik „n z m zrobione” (`lead-next-progress`). Koniec listy: zielone „Gotowe — możesz przejść do etapu „X”” + jedno zdanie skutku + „Przejdź do …” (`lead-next-complete`, `lead-next-main`); na Ofercie z wysłaną ofertą — „Czekasz na decyzję klienta” (zgoda → wygrana, rozmowa o cenie → negocjacje, odmowa → przegrana); przed wygraną — „Gotowe — wszystko do zlecenia” + przycisk wygranej (`lead-guide-win`, ten sam arkusz co akcja główna).
- Kroki-czynności liczone z aktywności (prowadzą, NIE blokują — bramki dalej liczy wyłącznie backend): Nowy — „Porozmawiaj z klientem” (✓ po wykonanej rozmowie/mailu/spotkaniu; „Zadzwoń: numer” albo „Zaplanuj telefon”; bez telefonu najpierw brak „Telefon lub e-mail”); Kontakt — „Umów wizję lokalną” (✓ gdy jest wydarzenie typu wizja); Wizja — „Wizja lokalna” i „Projekt kamer na planie obiektu” jako nieobowiązkowe (z akcjami „Umów wizję” / „Poproś technika o projekt” — przewija do bloku projektu i otwiera jego okno prośby); Oferta — „Wyślij ofertę klientowi” (szkic → „Dokończ ofertę OF/…”).
- **Akcja główna = bieżący krok**: Nowy „Zadzwoń”/„Zaplanuj kontakt” = „Porozmawiaj z klientem”; Kontakt bez wizji „Umów wizję” = krok 1; **Kontakt z umówioną wizją (zmiana logiki `primary`)**: komplet → „Przejdź do etapu „Wizja”” (`setStage`), braki → „Uzupełnij dane do wizji” (przewija do listy) — dawniej wisiało „Umów wizję” (spostrzeżenie testera); Wizja „Zrób ofertę” = brak „Oferta przy szansie”; Oferta ze szkicem „Dokończ ofertę” = „Wyślij ofertę”; Oferta z wysłaną/Negocjacje „Wygrana — utwórz zlecenie” = koniec listy. Strona sprawdza wizję przez `fetchLeadEvents` (eksport z `LeadHistory`, ten sam bufor per obiekt `lead` — bez dodatkowego żądania).
- **Potwierdzenia** (`lead-now-flash`, zielony pas na górze „Teraz”, znika po 9 s albo „OK”): po zapisie notatki („Zapisano w historii… okno już się otwiera”), „Zrobione”, „Przełóż”, uzupełnieniu braku („Zapisano: …”) i po każdej zmianie etapu (z panelu, paska, „Przenieś do…”, auto-przejścia po ofercie V-Tools): „Szansa jest teraz na etapie „X”. <co teraz robić>”. Pas „win”: „Co się stanie przy wygranej: powstanie zlecenie dla biura, … klient trafi do kartoteki, obiekt „…” trafi do kartoteki.”
- **Zwykły język**: „Abonament … miesięcznie”, „Wdrożenie … jednorazowo”, „Planowane zamknięcie … za 17 dni”, dopiski „szacunek przed ofertą” / „uzupełni się z oferty” / „oferta bez opłaty jednorazowej”; „Szczegóły szansy” → „Więcej o szansie” (Skąd przyszła, Rodzaj sprawy, „Wartość w prognozie sprzedaży … (50%)” z podpowiedzią zamiast „ważony abonament”); „Prospekt” → „Nowy klient — trafi do kartoteki przy wygranej”; „Brak następnego kroku” → „Nic nie jest zaplanowane” + po co planować; „Później, do zlecenia” / „Warto uzupełnić” → „Na później, do zlecenia: N pól (nie blokuje; część przyjdzie z oferty)” i „Dobrze uzupełnić: <nazwy> (nie blokuje)” (uwaga czytelności 7). Zwinięte bloki mają „pokaż” i opisowe podsumowanie („nie dodano osoby”, „nic nie zapisano”, „jeszcze nie ma”, „nie ma — nieobowiązkowy”).
- **Puste stany z akcją**: osoba kontaktowa („Nie ma jeszcze osoby kontaktowej. Dodaj ją, żeby było wiadomo, z kim rozmawiać i do kogo dzwonić. [+ Dodaj osobę]”, `lead-contact-empty`, `lead-contact-empty-add`), ustalenia (`lead-notes-empty`, `lead-notes-empty-add`), oferty (kiedy się ją robi), projekt (czym jest i że nie jest wymagany).
- Uwagi czytelności testera: 5 (pustka pod „Brak kroku” — wypełniona notatką i listą zaplanowanych), 6 (szacunek na przegranej mniejszy, `Fact small`), 7 (dwie linie „na później”) — wdrożone; 2 (zaległy krok) — przez „Kolejne zaplanowane (w tym zaległe)”; 3 (jednolinijkowe zaplanowane) — w „Teraz” tak, w rozwiniętej Historii nadal `ActivityStreamRow` (plik poza zakresem); 4 (skrót długich wpisów V-Tools) i 8 (pierwszy ekran telefonu — „Teraz” pokazuje teraz tylko bieżące pole, reszta po „Uzupełnij”) — 4 niewdrożone.

### Pomiar (kopia bazy `scratchpad/lead-layout2`, 1440×900, wysokość całej strony)
| Szansa | przed | po |
|---|---|---|
| #46 Oferta | 1590 px (1,77 ekranu; historia 848 px rozwinięta) | 1211 px (1,35 ekranu; historia 42 px) |
| #43 Wizja | 1391 px (1,55) | 1040 px (1,16) |
| #51 Kontakt (106 wpisów, 22 zaplanowane) | 2351 px (2,6) | 1199 px (1,33) |
| #47 Negocjacje | 1702 px | 1140 px |
| #52 Nowy (pusta) | 1461 px | 1046 px |
1920: wszystkie ≤ 1157 px; 1024 (2 kolumny): 1273–1794 px. Telefon 390 dłuższy niż wcześniej o „Teraz” z notatką (np. #46 2019 px), ale bez przewijania poziomego.

### Test „obcej osoby” (z samego ekranu: a — etap, b — co teraz, c — co potem)
- Nowy (#52): a „Krok 1 z 5 · Nowe zgłoszenie”; b bieżący krok „Telefon lub e-mail klienta” (brak numeru) = akcja główna „Zaplanuj kontakt”; c zdanie pod paskiem „Dalej: rozmowa i umówienie wizji” + lista do „Kontakt”. Zaliczony.
- Kontakt (#51): a „Krok 2 z 5 · Po pierwszej rozmowie”; b wizja ✓ umówiona, bieżący „Klient (NIP)”, akcja główna „Uzupełnij dane do wizji”; c „Co zrobić, żeby przejść do etapu „Wizja”” (4 kroki). Zaliczony.
- Wizja (#43): a „Krok 3 z 5 · Wizja lokalna”; b bieżący „Oferta przy szansie: Zrób ofertę / Mam ofertę z V-Tools” = akcja główna „Zrób ofertę”; c „Dalej: oferta dla klienta”. Zaliczony.
- Oferta (#46): a „Krok 4 z 5 · Oferta”; b „Czekasz na decyzję klienta” — trzy ścieżki z akcją; akcja główna „Wygrana — utwórz zlecenie”; c pas „Co się stanie przy wygranej”. Zaliczony.
- Negocjacje (#47): a „Krok 5 z 5 · Negocjacje”; b bieżący brak do zlecenia (np. „Typ instalacji”) z polem, akcja główna „Wygrana — utwórz zlecenie” i dopisek, że pola uzupełnisz też w okienku wygranej; c skutki wygranej w pasie. Zaliczony z uwagą: akcja główna (wygrana) i bieżący krok (pole) to dwie rzeczy — świadomie, bo arkusz wygranej sam zbiera braki.
- Wygrana bez zlecenia (#48): a „Sprawa zakończona · Wygrany”; b „Dokończ zlecenie” (akcja + zdanie pod paskiem + pas w „Teraz”); c „Dalsza praca toczy się w zleceniu”. Zaliczony.
- Przegrana (#49): a „Sprawa zakończona · Przegrany” + powód i notatka; b nic do zrobienia, „Wznów” jako akcja; c zdanie „Jeśli klient wróci, możesz ją wznowić”. Zaliczony.

### Przeklikane (kopia bazy, backend :4053)
Historia: rozwiń → `lead-activity-list` jest → przeładowanie → nadal rozwinięta → zwiń → przeładowanie → zwinięta. Kompozytor: przed fokusem bez typów, po fokusie typy; notatka „Notatka” z „potem zaplanuj” → wpis w Historii (licznik 8→9, „Ostatnio: … Notatka: …”), otwiera się okno nowego wydarzenia, pas potwierdzenia. „Kolejne zaplanowane”: 2 wiersze. „Zrobione” → następny krok zmienia się, potwierdzenie. „Przełóż → jutro” → „za 6 dni”, potwierdzenie. „Mam ofertę z V-Tools” → oferta zapisana, fakty z oferty, etap sam na „Oferta”, potwierdzenie zmiany etapu, akcja główna „Wygrana — utwórz zlecenie”. „Uzupełnij z NIP-u” → nazwa z wykazu w nagłówku i bloku. Brak w „Teraz” (#47: rodzaj obiektu, typ instalacji) → krok ✓, licznik 3→4 z 6, kolejny krok bieżący. „Przejdź do „Negocjacje”” z listy → potwierdzenie z opisem etapu, lista „…utworzyć zlecenie”. `tsc` czysty; `eslint` na zmienionych plikach czysty poza starszymi błędami w `LeadClientCard.tsx` (setState w efekcie — nie z tej zmiany).

### Pułapki i odstępstwa
- `lead-next-complete`/`lead-next-main` pokazują się dopiero, gdy nie ma żadnego niezrobionego kroku obowiązkowego — także kroku-czynności (np. Kontakt bez umówionej wizji przy komplecie danych: zamiast „Przejdź dalej” bieżący jest „Umów wizję”). Przejście paskiem etapu i „Przenieś do…” działa jak dotąd.
- Na telefonie pole widać tylko przy bieżącym kroku (dawniej wszystkie po „Uzupełnij (n)”); `lead-next-fill` („Pokaż wszystkie pola do uzupełnienia (n)”) zostaje, od 2 braków.
- Kolumny gazetowe (CSS `columns`) przy rozwinięciu/zwinięciu bloku przelewają bloki między kolumnami — to cena automatycznego wyrównania wysokości. Menu kontekstowe w kartach ofert są portalami, nie ucina ich `columns`.
- Wiersz braku zapisany w tej sesji, którego backend już nie zwraca, a lustro `ownRequirements` nie zna (np. rodzaj obiektu na Negocjacjach), zostaje jako ✓ „uzupełniono” do zmiany etapu (`resolved` w `Guide`) — bez tego krok znikał, a mianownik licznika malał.
- „Poproś technika o projekt” z listy klika `lead-project-request` w bloku projektu — działa tylko, gdy blok projektu jest w DOM (na Wizji jest rozwinięty domyślnie).
- Kopia bazy: #43 (z kosza) dostała etap „wizja”, notatkę, osobę i 5 aktywności, żeby był przypadek Wizji. Zrzuty „po”: `scratchpad/lead-layout2/po-<id>-<szer>.png`, „przed”: `before-*`.

## Bugfixy po 1.26.2 (2026-11-28)

Pliki: `src/routes/leads.ts` (punktowo, GET `/leads/:id`), `scripts/test-lead-order.ts`, `HandlowyLeadDetails.tsx`, `LeadNowPanel.tsx`, `LeadHistory.tsx`, `ActivityList.tsx` (nowy prop), `LeadSideSections.tsx`, `LeadClientCard.tsx`, `LeadExternalOffer.tsx` + nowe `useLeadExternalOfferRows.tsx` i `LeadExternalOffers.tsx`, `SalesEntitySections.tsx`. Bez migracji, bez nowych zależności, `offers.ts`/`components/offers`/`Oferty.tsx`/`api.ts` nietknięte (typ `OfferListRow.supersededBy` już był).

1. **Zastąpiona wersja na karcie.** GET `/leads/:id` zwraca w `offers[]` dla wersji zastąpionej `status: "superseded"` + `supersededBy {id, number}` (reguła `offerSupersededBySync` — ta sama co win-prefill i zakładka Oferty; reszta ma `supersededBy: null`). `offerRows` (win-prefill, kwoty) bez zmian. Dzięki statusowi wszystkie filtry karty „wysłana” same ją pomijają: wyróżniona, `primaryWinId`, akcja główna, pas „co się stanie przy wygranej” (liczba otwartych ofert), krok „Wyślij ofertę”. Karta oferty: pigułka „Zastąpiona wersją N” (`offerStatusLabel`, `lead-offer-superseded-<id>`), przygaszona, bez „Wygrana z tą ofertą”, nigdy wyróżniona. Test: `test-lead-order` (3 nowe asercje „pkt 1”: przy samym szkicu w2 — w1 `sent`; po wysłaniu w2 — w1 `superseded` z `supersededBy = w2`, w2 `sent`).
2. **Akcja główna = bieżący krok.** Negocjacje (i Oferta z wysłaną ofertą) z brakami: na górze listy krok-akcja `lead-next-win-step` „Zamknij sprzedaż: kliknij „Wygrana — utwórz zlecenie”” + „Brakujące dane (N) uzupełnisz w następnym oknie — albo wpisz je niżej już teraz” i przycisk `lead-guide-win` (ten sam arkusz). Ma ikonę pucharu zamiast numeru i nie wchodzi do licznika; braki niżej z „Uzupełnij”. Pozostałe etapy (`primary` w `HandlowyLeadDetails.tsx`): Nowy — „Zadzwoń” tylko póki nie było rozmowy (strona sprawdza też `hasTalk` z tego samego bufora `fetchLeadEvents`), potem braki → „Uzupełnij dane do etapu „Kontakt”” (przewija do listy), komplet → „Przejdź do etapu …”; bez telefonu i z brakami — „Uzupełnij…” (dawniej „Zaplanuj kontakt”, a bieżący był brak telefonu). Wizja — pierwszy brak inny niż oferta → „Uzupełnij…”, komplet → „Przejdź do etapu „Oferta””, inaczej „Zrób ofertę”. Oferta ze szkicem — braki przed „Dokończ ofertę”. Etap docelowy przejścia = ten sam co w „Gotowe” (`maxStage`, gdy dalej niż następny). Przeklikane: #46/#47 (Negocjacje), #51 (Kontakt), #52 (Nowy), #43 (Wizja) — akcja główna i bieżący krok wskazują to samo.
3. **Wymagane vs zalecane.** Kroki-czynności (rozmowa na Nowym, umówienie wizji na Kontakcie, wysłanie oferty) mają flagę `recommended`: mogą być bieżące (to naturalna czynność i akcja główna), ale mają plakietkę „zalecane · nie blokuje” (`lead-next-recommended-<key>`, przerywane kółko — też przy dawnych „nieobowiązkowych” z Wizji), nie liczą się do licznika („n z m wymaganych”). „Gotowe — możesz przejść…” (`lead-next-complete`) zależy wyłącznie od wymagań backendu; gdy zostało coś zalecanego, w bloku dopisek `lead-next-complete-recommended` „Zalecane wcześniej (nie blokuje): …”. Sprawdzone na #52 po uzupełnieniu danych: 4 z 4 wymaganych, bieżący „Porozmawiaj z klientem (zalecane)” = „Zadzwoń”, obok „Gotowe — możesz przejść do „Kontakt””.
4. **Rozwinięta historia.** `ActivityStreamRow` ma nowy prop `compact` (domyślnie false — jedyne użycie komponentu to `LeadHistory`): „Zaplanowane” to wiersze jednolinijkowe (~33 px zamiast ~90) — ikona, tytuł · typ, termin, „Zrobione” i „+1 dzień” w tej samej linii, opis/osoby/miejsce w dymku; testidy bez zmian. Wpisy zmian: zgrupowane (np. trzy wpisy V-Tools) albo dłuższe niż 200 znaków — jedna linia + `lead-change-more-<key>` „pokaż więcej (3 zmiany)”, po rozwinięciu każda zmiana w osobnej linii (`lead-change-lines-<key>`); krótkie jak dotąd (2 linie).
5. **Telefon 390.** Notatka w „Teraz” zwinięta do przycisku `lead-now-composer-open` „Zapisz ustalenie z klientem…”; klik otwiera pole z kursorem, po zapisie zwija się z powrotem. Kompozytor zostaje w DOM (ukryty klasą `hidden md:block`), od `md` bez zmian. Dolny pasek: ostatni blok kończy się nad paskiem (`pb-28` strony), zrzut po przewinięciu na dół.
6. **„Kiedy” w kompozytorze.** Przy Telefon/Spotkanie/Mail cichy link `lead-composer-when-toggle` „inna data” → `lead-composer-when-now|yesterday|pick` („dziś, teraz” / „wczoraj” — ta sama godzina dzień wcześniej / „wybierz…” z `datetime-local` `lead-composer-when-at`, bez przyszłości). Notatka zawsze z chwilą zapisu. Po zapisie wraca „teraz”. Sprawdzone: telefon „wczoraj” → `startAt` 2026-11-27 16:46; spotkanie „wybierz” 25.11 10:30 → `2026-11-25T10:30–10:45`, `done`.
7. **Lint.** `LeadClientCard`: `useNipCheck` wylicza stan z klucza (NIP+szansa), cache i ostatniej odpowiedzi (efekt tylko pobiera; „Spróbuj ponownie” = licznik wymuszeń dla klucza); kontrahent trzymany z id (inny id / brak uprawnień → null bez resetu w efekcie); panel „uzupełnij z wykazu” przypięty do wersji szansy (`id|updatedAt`) zamiast efektu; `diffs` liczone przy renderze (bez `useMemo` z wyciszeniem). `useLeadExternalOfferRows` → `useLeadExternalOfferRows.tsx`, nieużywany dziś `LeadExternalOffers` → `LeadExternalOffers.tsx` (bez cyklu importów), `ExternalOfferRow` eksportowany. Dodatkowo `SalesEntitySections.ContactsSection` (ten sam błąd reguły): „wczytuję” wyliczane z klucza zakresu + numeru przeładowania. `npx eslint src/components/sales/ src/pages/HandlowyLeadDetails.tsx` — czysto.
8. **Drobiazgi.** „Wygrana z tą ofertą” tylko przy ofercie wysłanej (dawniej też przy szkicu, który arkusz i tak blokował). „⋯” na wygranej ze zleceniem bez „Nowa oferta”. Wpis dziennika „Zmieniono etap: kontakt → wizja” (surowe klucze z `logFieldDiffs`) pokazywany jako „Etap: Kontakt → Wizja” (`describeChange` w `LeadHistory`).

**Weryfikacja:** oba `tsc` czyste; eslint jw.; na kopii (`test-on-copy`): test-leads, test-lead-order, test-lead-external-offer, test-sales-calendar, test-pipeline-faza3 — zero FAIL. Przeglądarka: kopia `scratchpad/lead-fix3/db` (poczta/podjazdy wyłączone, push bez subskrypcji), backend :4061 (ubity po PID), skrypty `scratchpad/lead-fix3/s1–s4.cjs`, zrzuty `scratchpad/lead-fix3/f-*.png`, `p-*.png`. Na kopii #46 dostał wysłaną w2 (w1 zastąpiona), #47 ofertę V-Tools VT/2026/777, #52 telefon, osobę i usługę.

**Otwarte (decyzja / poza zakresem):**
- Szansa w koszu nadal pokazuje „Nie znaleziono szansy” bez „w koszu / przywróć” — potrzebna informacja z backendu (GET `/leads/:id` dla kosza) i decyzja, kto może przywracać.
- Notatka szansy liczy się w „Wykonane (N)” w `/handlowy/aktywnosci` — decyzja właściciela.
- `chosenLeadOffer` (backend, `offers.ts`) nie zna „zastąpionej” — w praktyce nie wybiera jej (najnowsza nieodrzucona), front i tak ją pomija; do domknięcia przez ekipę Ofert, jeśli ma być symetrycznie.
- Uwaga czytelności 8 (pierwszy ekran telefonu) — częściowo (notatka zwinięta); lista „Co zrobić…” na telefonie nadal pełna.
- Wybór daty w kompozytorze to natywny `datetime-local` (format zależny od przeglądarki).
