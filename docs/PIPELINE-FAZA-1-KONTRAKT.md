# Pipeline leadów — Faza 1: handlowiec pracuje z karty szansy (kontrakt, 2026-11-26)

Plan: `docs/PIPELINE-LEADOW-PLAN.md`. Decyzje właściciela (wiążące, UX nadrzędny): `docs/PIPELINE-LEADOW-DECYZJE.md`.
Tło: `PIPELINE-LEADOW-ANALIZA-C.md` (uprawnienia, opcja B), `-ANALIZA-D1.md`, `-D2.md`, `-ADWERSARZ-2.md`, `-ADWERSARZ-3-UX.md` (makiety karty, arkusz wygranej, telefon). Faza 0 zrobiona: `PIPELINE-FAZA-0-KONTRAKT.md` (sekcja Raport — przeczytaj, co już zmieniono).

Stan Fazy 0 (zweryfikowany przez orkiestratora): tsc backend+frontend czysty; zielone na kopii bazy: test-leads, test-lead-order, test-pipeline-faza0-orders, test-offers, test-offer-calc, test-sales-calendar-perms. Niezacommitowane.

## Cel Fazy 1
Typowy handlowiec (klucze `handlowy/*`, BEZ `orders`, BEZ `technical/*`) z karty szansy: robi ofertę, wygrywa szansę i w tym samym kroku tworzy zlecenie; może założyć szansę na istniejący obiekt. Bez bramek pól (to Faza 2) i bez projektu (Faza 3).
NIE nadajemy handlowcom `orders` ani `technical/projekty` (otwierają rejestr zleceń i całą kartotekę — ANALIZA-C §1.4).

## Zasady wspólne
- Bez commitów, bez `npm install`, nie ruszać `src/index.ts`, nie restartować ani nie ubijać procesów. Migracji bazy w Fazie 1 NIE przewidujemy; jeśli okaże się konieczna — opisz i zatrzymaj ten punkt.
- Każda zmiana backendu z testem na kopii bazy (`scripts/test-on-copy.ts`, Node 22: `PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/<krótka>`). Test uprawnień w stylu `test-sales-calendar-perms.ts` obowiązkowy dla każdej nowej/otwartej trasy (handlowiec A nie widzi/nie zmienia danych handlowca B; konto bez `handlowy/*` nie wchodzi).
- Dotychczasowe testy mają zostać zielone (dostosowanie dozwolone tylko tam, gdzie zmienia się zachowanie zgodnie z tym kontraktem — opisz w raporcie).
- Raport do sekcji „Raport” niżej; do orkiestratora maks. 12 linii.

## Agent B1 — backend (start pierwszy)
Ścieżki: `src/routes/leads.ts`, `src/routes/offers.ts`, `src/routes/orders.ts`, `src/services/orders.ts`, `src/lib/sales-*.ts`, `src/middleware/*` i mapa uprawnień (API_TAB_MAP), `src/routes/contractors.ts`, `src/routes/objects.ts` (punktowo), `scripts/test-*.ts`. NIE dotyka `frontend/`.
PIERWSZY KROK: uzupełnij sekcję „API (ustalone przez B1)” niżej o dokładne kształty żądań/odpowiedzi, ZANIM skończysz implementację — agent frontu (F1) startuje równolegle z tego opisu.

1. **Oferta z karty szansy bez `technical/oferty`.** Konto z `handlowy/leady` (edit) może tworzyć, czytać, edytować, przeliczać, wysyłać/udostępniać oferty SWOICH szans (istniejące zawężenie `restrictOffers`/`canSeeOffer`) oraz czytać słowniki edytora (`/offers/catalog/*`, `/offers/config`, `/offers/packages`, `/offers/texts`, `/services` — odczyt, z wycięciem kosztów jak dziś). ZAPIS we wspólnych słownikach (pakiety, teksty, config) nadal tylko z `technical/oferty`. Oferta zakładana z szansy zawsze ma `leadId` i handlowca szansy. Nowa oferta nie zostawia pustego szkicu przy samym kliknięciu, jeśli da się tego uniknąć po stronie API (np. tworzenie dopiero z pierwszym zapisem — ustal z kształtem API dla F1).
2. **Jedne drzwi do wygranej: `POST /leads/:id/win`** (pod `handlowy/leady` edit + widoczność szansy). Wejście: dane zlecenia (te same pola co `createOrderFromInput`/formularz ZDW) + `offerId` (wybrana oferta szansy) ALBO `noOffer: true`. Działanie w jednej transakcji: kontrahent (istniejący z szansy albo założony z prospekta po NIP-ie — logika z `convert`), obiekt (wskazany `lead.object_id` albo nowy — RAZ), okresy usług jak w Fazie 0, zlecenie przez `createOrderFromInput` z `lead_id` (+ pola z oferty przez `offerToOrderFields`), szansa → `wygrany`, wybrana oferta → zaakceptowana, pozostałe otwarte oferty szansy → zamknięte/odrzucone (użyj istniejących statusów; opisz). Idempotencja: szansa wygrana ze zleceniem → 409. Szansa wygrana BEZ zlecenia (przerwane) → `win` dokańcza (tworzy zlecenie, nie dubluje obiektu).
3. **`GET /leads/:id/win-prefill[?offerId=]`**: gotowe wartości arkusza wygranej, priorytet: wybrana oferta > obiekt z kartoteki > szansa > kontrahent; dla każdego pola zwróć też źródło (`offer|object|lead|contractor|default`) i listę `missing` (pola wymagane przez zlecenie, których nie da się wypełnić). Zwróć listę ofert szansy do wyboru (id, numer, status, abonament netto po rabacie, dzierżawa). Istniejący `order-prefill` może zostać jako alias/wewnętrzny helper.
4. **Stare drogi:** `POST /offers/:id/accept` przestaje zakładać zlecenie — dla oferty z szansą zwraca 409/400 z komunikatem „Wygraną i zlecenie zrób z karty szansy” (+ `acceptBlocker` w GET oferty); dla oferty BEZ szansy (technik/biuro) zachowanie zostaje jak dziś. `POST /leads/:id/convert` zostaje dla zgodności, ale front handlowy go nie używa (opisz, czy da się usunąć). `POST /orders {leadId}` z formularza biura — bez zmian (Faza 0).
5. **Szansa na istniejący obiekt:** `GET /leads/object-options?contractorId=|nip=` — obiekty klienta szansy do wyboru (minimum pól: id, nazwa, adres, miasto, aktywne usługi, liczba kamer, opiekun), dostępne dla handlowca także wtedy, gdy klient nie jest „jego” (jak `nip-check` — ponad zawężeniem, ale tylko po zgodnym NIP-ie). `POST/PUT /leads` z `objectId` — kontrola z Fazy 0. Odpowiedź szansy (`GET /leads/:id`) zawiera skrót obiektu (nazwa, adres, pinezka, usługi, kamery, abonament), żeby karta nie wymagała klucza `objects`. Ostrzeżenie o otwartej szansie na ten sam obiekt (rozszerz `nip-check` albo `object-options` o `openLeads`).
6. **Opiekun klienta:** `nip-check` zwraca nazwę opiekuna kontrahenta (`contractors.salesperson_id`), jeśli jest; „niczyj” klient — szansę może założyć każdy (decyzja). Przypisanie opiekuna kontrahenta/obiektu: sprawdź istniejące trasy `PUT /contractors/:id`, `PUT /objects/:id` — ma być możliwe dla admina i `handlowy/wszystkie`; jeśli już jest, tylko potwierdź testem.
7. **Usunięcie osoby prywatnej:** `privatePerson` znika z `POST/PUT /leads` (400 bez NIP-u/kontrahenta); testy dostosować.
8. **Historia na karcie obiektu/kontrahenta:** `GET /leads/by-object/:objectId` i/lub rozszerzenie istniejących tras tak, by karta obiektu mogła pokazać szanse, oferty i zlecenia obiektu (z zawężeniem „tylko swoje” dla handlowca; biuro z kluczem `objects` widzi wszystkie). Sprawdź, co już istnieje (ObjectDetails pokazuje listę szans) — rozszerz, nie dubluj.

## Agent F1 — frontend (start po zwolnieniu slotu; czyta „API (ustalone przez B1)”)
Ścieżki: `frontend/src/**` modułu handlowego (`pages/Handlowy*.tsx`, `components/sales/*`, `lib/sales-labels.ts`), `frontend/src/lib/api.ts`, `frontend/src/components/offers/*` i `pages/Oferty.tsx` (tylko osadzenie/wejście z szansy), `pages/ObjectDetails.tsx`, karta/dialog kontrahenta, routing (`App.tsx`, `tabKeyForPath`/AccessGuard). NIE dotyka `src/` ani `scripts/`.
Trzymaj się makiet i komponentów z `PIPELINE-LEADOW-ADWERSARZ-3-UX.md` oraz konwencji UI aplikacji. Bez paneli „Co dalej”/bramek (Faza 2) — ale układ karty ma zostawić na nie miejsce.
1. Typy zaległe z Fazy 0: `LeadOrderPrefill.objectLat/objectLng`, `LeadConvertInput.object` opcjonalne.
2. **Oferta z karty szansy:** „Nowa oferta”/otwarcie oferty działa dla handlowca bez `technical/oferty` — edytor ofert osadzony pod trasą handlową (np. `/handlowy/leady/:id/oferta/:offerId`) z powrotem na kartę szansy; bez cichego przekierowania na `/`; bez pustych szkiców po samym kliknięciu. Lista ofert szansy na karcie (numer, status, kwoty, akcje).
3. **Arkusz „Wygrana — utwórz zlecenie”** (zastępuje „Wygrana”, „Utwórz zlecenie” i `LeadConvertDialog` w module handlowym): wybór oferty albo „bez oferty”, pola z `win-prefill` (wypełnione, z oznaczeniem źródła; brakujące na czerwono), jeden przycisk zapisu → `POST /leads/:id/win`. Szansa wygrana bez zlecenia: główna akcja „Dokończ zlecenie”. Działa na telefonie (~390 px) jako pełnoekranowy arkusz.
4. **Szansa na istniejący obiekt:** w `LeadDialog` po rozpoznaniu klienta z kartoteki wybór „Nowy obiekt / istniejący obiekt” (lista z `object-options`), ostrzeżenie o otwartej szansie na ten obiekt, opiekun klienta w karcie rozpoznania NIP-u; telefon/e-mail klienta z kartoteki nie są chowane ani zerowane.
5. **„Nowa szansa” z karty obiektu i kontrahenta** (klient i obiekt wypełnione) + historia szans/ofert/zleceń na karcie obiektu.
6. Usunięcie „Osoby prywatnej” z dialogu.
7. **Telefon:** zmiana etapu działa na dotyku (menu „Przenieś do…” na karcie w kanbanie i na karcie szansy, dolny pasek z główną akcją); kolumny Wygrane/Przegrane dostępne.
8. Przypisanie opiekuna na karcie kontrahenta i obiektu (admin / `handlowy/wszystkie`), jeśli jeszcze nie ma w UI.
Weryfikacja: tsc + eslint zmienionych plików; przejście ścieżki w przeglądarce wg `browser-testing-env.md` (zrzuty desktop + 390 px do scratchpadu) — jeśli wymaga restartu backendu, zgłoś orkiestratorowi zamiast restartować.

## API (ustalone przez B1)
Wersja 1 (2026-11-26). Wszystkie odpowiedzi w kopercie `{ success: true, data } | { success: false, error: string }`. Cudzy wiersz (poza „tylko swoje”) = **404** jak nieistniejący. Kwoty NETTO. Zmiany po starcie F1 oznaczam **[zm. N]**.

### A. Uprawnienia (API_TAB_MAP) — co się zmienia
| Prefiks | Odczyt | Zapis | Uwaga |
|---|---|---|---|
| `/offers` | `technical/oferty` ∨ `handlowy/leady` | `technical/oferty` ∨ `handlowy/leady` (edit) | Konto BEZ `technical/oferty` = **tryb szansy**: widzi/zmienia WYŁĄCZNIE oferty z `leadId` widocznej szansy; reszta → 404. Zapis w bibliotece (`POST/PUT/DELETE /offers/packages*`, `/offers/texts*`, `POST /offers/:id/sections/:sid/save-as-package`, `POST /offers/from-monitoring/*`) → **403** „Biblioteka … — tylko z kluczem Oferty”. Odczyt słowników (`GET /offers/catalog/items`, `/catalog/stock`, `/config`, `/packages`, `/packages/:id`, `/texts`, `/texts/:id`) — dozwolony. Koszty jak dziś: bez `technical/oferty-koszty` pola kosztów wycięte. |
| `/services` | + `handlowy/leady` | bez zmian (zapis tylko `technical/uslugi`, pilnuje trasa) | koszt/marża wycinane jak dziś |
| `/companies` | + `handlowy/leady` | `spolki` | stopka/spółka w edytorze |
| `/contractors/pick` | + `handlowy/leady` | `contractors` | trasa i tak zawęża do „moich klientów” |
| `/leads/by-object`, `/leads/by-contractor` | `handlowy/leady` ∨ `handlowy/pulpit` ∨ `objects` ∨ `contractors` | — (tylko GET) | biuro z `objects`/`contractors` widzi wszystko, handlowiec tylko swoje |
NIE nadajemy `orders`, `technical/projekty`, `contractors`, `objects`. Front: ekran/edytor oferty w module handlowym pokazuje się przy `canEdit("handlowy/leady")` ∨ `canEdit("technical/oferty")`; akcje biblioteki (zapis pakietu/tekstu, „zapisz jako pakiet”) tylko przy `canEdit("technical/oferty")`.

### B. Oferta z karty szansy
- `GET /leads/:id/offer-defaults` (`handlowy/leady` view + szansa widoczna) → `LeadOfferDefaults`:
  ```ts
  interface LeadOfferDefaults { leadId: number; leadTitle: string; contractorId: number | null; clientName: string; clientNip: string;
    objectId: number | null; site: string; address: string; salespersonId: number | null; salespersonName: string | null }
  ```
  To są dokładnie wartości, które `POST /offers {leadId}` sam wpisze — front pokazuje „nową ofertę” w trybie niezapisanym z tymi danymi i **wywołuje `POST /offers` dopiero przy pierwszej akcji zapisu** (zapis nagłówka, dodanie pakietu/sekcji/pozycji). Tak nie powstają puste szkice po samym kliknięciu. Porzucony pusty szkic front może skasować `DELETE /offers/:id` (dozwolone dla szkiców).
- `POST /offers` body jak dziś (`OfferHead` + `leadId`). W trybie szansy `leadId` **wymagany** (400 „Ofertę z modułu handlowego zakłada się z karty szansy”), szansa poza zasięgiem → 400 „Szansa #… nie istnieje”. Z szansy: `contractorId/clientName/clientNip/objectId/site/address` uzupełniane, gdy puste; `salespersonId` = handlowiec szansy **zawsze** dla konta zawężonego (dla admina/`handlowy/wszystkie` — gdy nie podano). Odpowiedź 201 `{ data: Offer }` (jak dziś).
- `PUT /offers/:id` — w trybie szansy nie wolno odpiąć szansy (`leadId: null` → 400 „Oferta z karty szansy musi zostać przy szansie”).
- Pozostałe trasy oferty (`GET /offers/:id`, `/number/:slug`, sekcje, pozycje, teksty oferty `/:id/texts*`, `reprice*`, `send`, `reject`, `version`, `share`, `DELETE` szkicu) — bez zmian kształtu, działają w trybie szansy dla ofert widocznej szansy.
- `GET /offers?leadId=` — w trybie szansy lista zawsze ograniczona do ofert widocznych szans.

### C. Wygrana — `GET /leads/:id/win-prefill[?offerId=]` i `POST /leads/:id/win`
Klucz: `handlowy/leady` (prefill: view, win: edit) + szansa widoczna (inaczej 404).
```ts
type WinSource = "offer" | "object" | "lead" | "contractor" | "default";
interface LeadWinOfferOption { id: number; number: string; status: OfferStatus /* efektywny, z „expired” */; date: string;
  monthlyNet: number /* abonament po rabacie */; leaseMonthlyNet: number; leaseMode: "none"|"y1"|"y2"|"custom";
  leaseMonths: number | null; oneTimeNet: number /* jednorazowo po rabacie (oneTimePayable) */; contractMonths: number | null;
  selectable: boolean; reason: string | null /* czemu nie da się wybrać, np. „odrzucona” */ }
interface LeadWinValues {           // pola = te same nazwy co OrderInput / POST /orders
  requesterName: string; requesterPhone: string; requesterEmail: string;
  payerName: string; payerNip: string; payerInvoiceEmail: string;
  objectName: string; objectKind: string; objectAddress: string; objectCity: string; objectLocationUrl: string;
  contactPerson: string; contactPhone: string; contactEmail: string;
  isCameraInstallation: boolean; cameraCount: number | null; interventionGroup: boolean; videoReception: boolean;
  monthlyAmount: number | null; contractLengthMonths: number | null; rentalAmount: number | null; rentalLengthMonths: number | null;
  invoiceIssuer: string; serviceStartDate: string; installationStartDate: string; notes: string;
  objectInstallationType: "new" | "takeover";                 // tylko przy nowym obiekcie
  objectServices: { service: "kamery"|"sswin"|"wideorecepcja"|"ofi"; startDate: string; startEstimated?: boolean; cameraCount?: number | null }[];
  // dane NOWEGO kontrahenta (gdy klient to prospekt):
  contractorAddress: string; contractorCity: string; contractorPostalCode: string; contractorPhone: string; contractorEmail: string;
}
interface LeadWinPrefill {
  leadId: number; leadTitle: string; leadStage: LeadStage;
  leadOrderId: number | null; leadOrderNumber: string | null;   // != null → szansa ma zlecenie, win zwróci 409
  resume: boolean;                     // szansa już „wygrany”, ale bez zlecenia → akcja „Dokończ zlecenie”
  contractor: { mode: "existing" | "new"; id: number | null; name: string; nip: string };
  object: { mode: "existing" | "new"; id: number | null; name: string | null };
  offers: LeadWinOfferOption[];
  selectedOfferId: number | null;      // ?offerId= albo domyślnie najnowsza „sent”, potem najnowszy szkic; null = brak ofert
  values: LeadWinValues;
  sources: Partial<Record<keyof LeadWinValues, WinSource>>;
  required: (keyof LeadWinValues)[];   // wymagane przez zlecenie
  missing: (keyof LeadWinValues)[];    // wymagane i puste → front na czerwono
}
```
**[zm. 1]** `?noOffer=1` = prefill „bez oferty” (bez wyboru domyślnego). W `POST /win` puste `contactPerson/contactPhone/contactEmail` = dane osoby zlecającej (jak dawna akceptacja). Adres przy NOWYM obiekcie: szansa > oferta (oferta trzyma adres sklejony z miastem). Kontrahent znaleziony po NIP-ie prospekta, którego handlowiec nie ma w portfelu: z kartoteki brane są tylko nazwa i NIP (bez telefonów/maili/kontaktów).
Priorytet wartości: **oferta > obiekt z kartoteki > szansa > kontrahent > default**. Wyjątek: przy istniejącym obiekcie nazwa/adres/miasto/pinezka idą z obiektu (to tożsamość obiektu, oferta trzyma tylko migawkę). `?offerId=` spoza szansy → 400.

`POST /leads/:id/win` body:
```ts
type LeadWinInput = Partial<LeadWinValues> & ({ offerId: number; noOffer?: never } | { noOffer: true; offerId?: never });
```
Serwer sam uzupełnia brakujące/puste pola z prefillu (front może wysłać tylko zmienione), a ignoruje/wymusza: `payerContractorId/createContractor`, `objectId/createObject`, `leadId`, `salespersonId` (= handlowiec szansy), `status` („new”). Płatnik istniejący → nazwa/NIP z kartoteki; prospekt → kontrahent z kartoteki po `prospectNip` albo NOWY (opiekun = handlowiec szansy). Obiekt: `lead.objectId` albo nowy RAZ (opiekun = handlowiec szansy; okresy usług z `objectServices`). Jedna transakcja: kontrahent, obiekt, okresy, zlecenie (`createOrderFromInput`, `lead_id`), szkic WZ z wybranej oferty (jak dawna akceptacja), szansa → `wygrany` (+`wonAt`, dziennik), kontakty szansy → do kontrahenta, wybrana oferta → `accepted` (+`orderId`, `warehouseDocId`), pozostałe oferty szansy w `draft`/`sent` → `rejected` (wpis w dzienniku „zamknięta po wygranej”).
Odpowiedź 201:
```ts
interface LeadWinResult { lead: LeadJson; orderId: number; orderNumber: string; contractorId: number; objectId: number;
  createdContractor: boolean; createdObject: boolean; acceptedOfferId: number | null; closedOfferIds: number[]; warehouseDocId: number | null }
```
Błędy: 400 — brak `offerId` i `noOffer`, oferta spoza szansy, oferta `rejected`, brak pól wymaganych (komunikat z listą + `missing: string[]` w ciele błędu), zły NIP, szansa przegrana („przenieś ją do otwartego etapu”); 404 — szansa niewidoczna; 409 — szansa ma już zlecenie (`leadOrderId`), zarchiwizowany towar w ofercie, brak magazynu głównego.

### D. Stare drogi
- `POST /offers/:id/accept` dla oferty z (nieusuniętą) szansą → **409** „Wygraną i zlecenie zrób z karty szansy”; `GET /offers/:id` → `offer.acceptBlocker` = ten sam tekst. Oferta bez szansy — jak dziś.
- `POST /leads/:id/convert` — zostaje (zgodność), front handlowy go nie woła. `GET /leads/:id/order-prefill` — zostaje (formularz biura).

### E. Szansa na istniejący obiekt
- `GET /leads/object-options?contractorId=<id>[&nip=<nip>][&excludeLeadId=<id>]` (`handlowy/leady` view). Kontrahent „mój” albo konto widzące cały dział → OK; inny → wymagany `nip` zgodny z NIP-em kontrahenta, inaczej **404**. Odpowiedź:
  ```ts
  interface LeadObjectOption { id: number; name: string; address: string | null; city: string | null; status: string;
    services: ("kamery"|"sswin"|"wideorecepcja"|"ofi")[]; cameraCount: number | null; salespersonName: string | null;
    openLeads: { id: number | null; title: string | null; stage: LeadStage; salespersonName: string | null; mine: boolean }[] }
  // data: LeadObjectOption[]  (bez kwot)
  ```
- `GET /leads/:id` dostaje pole **`object: LeadObjectSummary | null`**:
  ```ts
  interface LeadObjectSummary { id: number; name: string; address: string | null; city: string | null; mapsUrl: string | null;
    lat: number | null; lng: number | null; status: string; services: string[]; cameraCount: number | null;
    monthlyZdw: number | null; monthlyOfi: number | null; monthlyRental: number | null; monthlyTotal: number | null; salespersonName: string | null }
  ```
- `POST/PUT /leads` z `objectId` — kontrola z Fazy 0 (bez zmian; cudzy klient po NIP-ie → jego obiekty wolno wskazać).

### F. Opiekun klienta
- `GET /leads/nip-check/:nip` → `contractor` dostaje `salespersonId: number | null`, `salespersonName: string | null` (opiekun z `contractors.salesperson_id`; null = „niczyj”).
- `PATCH /leads/owners` (`handlowy/leady` edit **i** admin albo `handlowy/wszystkie`, inaczej 403) body `{ contractorId?: number; objectId?: number; salespersonId: number | null }` (co najmniej jedno z id) → `{ data: { contractorId?: number; objectId?: number; salespersonId: number | null } }`. 400 — brak id / nieistniejący handlowiec; 404 — nieistniejący kontrahent/obiekt. Dla kont z `contractors`/`objects` edit działa też dotychczasowe `PUT /contractors/:id {salespersonId}` / `PUT /objects/:id {salespersonId}`.

### G. Osoba prywatna
`privatePerson` usunięte: `POST /leads` bez `contractorId` i bez prawidłowego `prospectNip` → 400 „Podaj NIP klienta — szanse prowadzimy tylko dla firm z NIP-em”. Pole w body jest ignorowane.

### H. Historia na karcie obiektu / kontrahenta
`GET /leads/by-object/:objectId` i `GET /leads/by-contractor/:contractorId` → 
```ts
interface SalesHistory {
  leads: { id: number; title: string; stage: LeadStage; salespersonName: string | null; estimatedMonthly: number | null; wonAt: string | null; lostAt: string | null; orderId: number | null; createdAt: string }[];
  offers: { id: number; number: string; status: OfferStatus; date: string; leadId: number | null; monthlyNet: number; oneTimeNet: number; salespersonName: string | null }[];
  orders: { id: number; orderNumber: string; status: string; createdAt: string; leadId: number | null; monthlyAmount: number | null; objectName: string }[];
}
```
Handlowiec zawężony: tylko swoje szanse, oferty (`offerVisibleSql`) i zlecenia swoich szans / ze swoim `salespersonId`. Biuro/admin/`handlowy/wszystkie` — wszystko. Istniejące `GET /leads?objectId=` zostaje.

## Raport
(podsekcje „### Agent B1”, „### Agent F1”)

### Agent B1
- [krok 1] Stan z dysku: nic z Fazy 1 nie było zaczęte (leads.ts/offers.ts = stan po Fazie 0). Sekcja „API (ustalone przez B1)” wpisana (wersja 1). Implementacja w toku.

### Agent F1
- [krok 0] Stan z dysku: front Fazy 1 nie zaczęty (w drzewie tylko zmiany Fazy 0). B1 jeszcze bez tras `win`/`win-prefill`/`offer-defaults`/`object-options`/`by-object` w `src/routes/leads.ts` — front piszę pod kontrakt API v1.
- [krok 2] Zaimplementowane (tsc czysty, testy w toku): API_TAB_MAP (`/offers`, `/services`, `/companies`, `/contractors/pick` + `handlowy/leady`; `/leads/by-object|by-contractor`), tryb szansy w `offers.ts` (`isLeadMode`, `offerInLeadMode`, 403 biblioteki), blokada akceptacji ofert z szansą (`WIN_FROM_LEAD`), wydzielone `acceptOfferWithOrderSync` (WZ + status), `createOrderInTransactionSync` w `services/orders.ts` (rdzeń bez własnej transakcji; `createOrderFromInput` = BEGIN/COMMIT wokół niego), w `leads.ts`: `object-options`, `offer-defaults`, `win-prefill`, `win`, `PATCH owners`, `by-object`, `by-contractor`, `object` w `GET /:id`, opiekun w `nip-check`, usunięte `privatePerson`.
- [krok 3] Dotychczasowe testy dostosowane i zielone: `test-leads` (privatePerson → 400; nip-check z opiekunem), `test-lead-order` (akceptacja oferty z szansą → 409 + `POST /leads/:id/win`), `test-pipeline-faza0-orders` (P2–P4 przez `win`: prospekt → nowy kontrahent, prospekt z NIP-em z kartoteki → istniejący, „wygrany” bez zlecenia → dokończenie, ponowna wygrana 409), `test-sales-calendar` (NIP zamiast osoby prywatnej; sekcja 11 `analytics/lejek` czerwona JUŻ NA HEAD — nie moja, sprawdzone w worktree HEAD). Następnie: `scripts/test-pipeline-faza1.ts` (uprawnienia).
- [krok 4 — KONIEC] Nowy `scripts/test-pipeline-faza1.ts` (103 asercje, zielony na kopii): tryb szansy ofert (A vs B, oferta bez szansy niewidoczna nawet jako „mój handlowiec”, numer/slug, lista, odpięcie/przepięcie szansy, biblioteka 403, koszty wycięte, `/services` bez kosztu i bez zapisu, `/contractors/pick` zawężony, akceptacja 409), konto mieszane (Oferty view + Leady edit: zapis tylko ofert szans), `win-prefill`/`win` (A vs B 404, bez handlowy/* 403, technik z samym Oferty 403, cudza oferta 400, brak wyboru 400, braki 400 + `missing`, istniejący obiekt, prospekt → nowy klient+obiekt z opiekunem i okresami usług, warianty → rejected, ponowna 409), handlowiec po wygranej dalej 403 na `/orders`, `/objects/:id`, `/contractors/:id`; `object-options` (cudzy tylko po NIP-ie, maskowanie otwartych szans, bez kwot), `object` w karcie szansy, opiekun w `nip-check`, `offer-defaults` (bez szkicu), `PATCH owners` (handlowiec 403, kierownik/admin 200), `by-object`/`by-contractor` (A swoje, B nic, biuro z `objects` wszystko, bez kosztów).
- Zielone na kopii: test-leads, test-lead-order, test-pipeline-faza0-orders, test-offers, test-offer-calc, test-sales-calendar-perms, test-perms-audit, test-catalog-perms, test-pipeline-faza1. `test-sales-calendar`: sekcja 11 (lejek analityki) czerwona już na HEAD — nie ruszana. `test-offers-perms` nieuruchamiany (chodzi na żywym backendzie 4001, który nie ma tych zmian — restart do decyzji orkiestratora). tsc backend czysty. tsc frontu: 1 błąd `LeadDialog.tsx:284 privatePerson` — skutek równoległej pracy F1 nad `api.ts` (front nie mój).
- Decyzje / do decyzji: (1) `PATCH /leads/:id/stage` → „wygrany” nadal przechodzi (kanban, test lejka) — szansa wygrana bez zlecenia jest obsłużona przez `win` jako „Dokończ zlecenie”; jeśli właściciel chce twardo „jedne drzwi”, wystarczy 400 w `PATCH /stage` dla `wygrany` (+ poprawka `test-sales-calendar` §11). (2) `POST /leads/:id/convert` da się usunąć razem z `LeadConvertDialog`, gdy F1 przepnie front na `win` (używają go jeszcze `test-leads` §7 i `test-lead-order` 3b). (3) `win` nie wymusza pinezki/rodzaju obiektu (bramki to Faza 2). (4) Pozostałe szkice szansy też idą na `rejected` (zamrożone) — status „zamknięta” nie istnieje. (5) Mapowanie `ochrona/ofi → interventionGroup` jak w order-prefill (rozdzielenie w Fazie 2). (6) Obiekt z `win` ma dział `technical` (jak ścieżka zlecenia), nie `sales` jak dawny convert.
- Zmienione pliki: `src/middleware/auth.ts`, `src/routes/offers.ts`, `src/routes/leads.ts`, `src/services/orders.ts` (duży diff = wcięcie po wydzieleniu `createOrderInTransactionSync`), `scripts/test-leads.ts`, `scripts/test-lead-order.ts`, `scripts/test-pipeline-faza0-orders.ts`, `scripts/test-sales-calendar.ts`, nowy `scripts/test-pipeline-faza1.ts`. Migracji brak.
- [krok 1] `lib/api.ts`: typy i metody z API v1 (offerDefaults, winPrefill, win, objectOptions, setOwners, byObject, byContractor; LeadObjectSummary w LeadDetail.object; nip-check → opiekun; `privatePerson` usunięte; zaległe typy Fazy 0). `request` dokleja `missing` z ciała błędu (`apiErrorMissing`, `apiErrorStatus`).
- [krok 2] Oferta z karty: nowa strona `pages/HandlowyOferta.tsx` pod `/handlowy/leady/:id/oferta/:offerId` (`nowa` = niezapisana; `POST /offers {leadId}` dopiero przy pierwszym zapisie przez `OfferEditor.ensureOfferId`; pusty szkic założony w tej wizycie kasowany przy powrocie). `OfferEditor`: `backLabel`, `ensureOfferId`, `libraryEditable` (bez „Zapisz jako pakiet” bez klucza Ofert), `leadLocked` (bez pola Szansa), `onWin` — oferta z szansą ma „Wygrana — utwórz zlecenie” zamiast „Akceptuj” (→ karta `?win=<offerId>`), także w module Technicznym. `Oferty.tsx ?leadId=` przekierowuje na nową trasę (koniec pustych szkiców).
- [krok 3] `components/sales/LeadWinSheet.tsx` — arkusz wygranej (pełny ekran na telefonie), `LeadMoveSheet.tsx` — „Przenieś do…”. Karta szansy przebudowana: główna akcja per etap, „⋯” (przenieś/edytuj/usuń), dolny pasek na telefonie, stepper 44 px, kolejność bloków na telefonie (W10), lista ofert z akcją „Wygrana” przy wierszu, skrót obiektu z kartoteki, slot `data-slot="lead-co-dalej"` na Fazę 2. `LeadDialog`: bez osoby prywatnej, opiekun klienta w karcie NIP-u, telefon/e-mail nie chowane ani zerowane przy kliencie z kartoteki, wybór „Nowy / Istniejący obiekt”, ostrzeżenie o otwartej szansie na obiekt, przyklejona stopka.
- [krok 4] Kanban: „⋯”/long-press na karcie → `LeadMoveSheet`, kolumny Wygrane/Przegrane przewijane na telefonie, drop na „wygrany” = arkusz wygranej (LeadConvertDialog nieużywany w module handlowym). `SalesEntitySections`: sekcja „Sprzedaż” = historia szans/ofert/zleceń z `by-object|by-contractor` (404 → stara lista szans) + „Nowa szansa” z klientem i obiektem wypełnionym (`LeadDialog prefill`); `OwnerAssign` (admin / `handlowy/wszystkie`, `PATCH /leads/owners`) na karcie obiektu (wiersz Handlowiec) i w dialogu „Sprzedaż” kontrahenta. [zm. 1] obsłużone: „Bez oferty” pobiera `win-prefill?noOffer=1`.
- [krok 5 — KONIEC] tsc frontu czysty; eslint zmienionych plików czysty poza starymi błędami z HEAD (`OfferEditor` TextBlockEditor ×2, `SalesEntitySections` ContactsSection ×1). Przeglądarka: backend 4001 stary (bez tras B1) i bez sesji testowej (wstawienie sesji do bazy zablokowane przez klasyfikator) → zrzuty Playwrightem na ZAMOCKOWANYM API (`/api/**` route): karta szansy, arkusz wygranej (z brakami), „⋯”, Przenieś do, edycja szansy z wyborem obiektu, nowa oferta, kanban + Przenieś — desktop 1366 i 390 px, bez błędów konsoli, bez poziomego scrolla. NIE klikane na prawdziwym backendzie: zapis wygranej, tworzenie oferty przy pierwszej zmianie, PATCH owners, historia na karcie obiektu/kontrahenta — do przeklikania po `./alfa restart`.

### Agent F1 → uwagi do B1
- Bramka lokalizacji (wizja+) w `PATCH/POST /leads`: przy `objectId` z kartoteki front ukrywa sekcję mapy tylko, gdy obiekt ma pinezkę — jeśli obiekt jej nie ma, handlowiec musi ją dodać; rozważ uznanie `objectId` za spełnioną bramkę (obiekt ma adres w kartotece).
- `POST /contacts` wymaga nazwiska (contacts.ts:271), UX W4 chce „imię ALBO nazwisko” — do Fazy 2.
- Front wysyła `prospectPhone`/`prospectEmail` także przy szansie z kontrahentem — backend nie może ich zerować przy `contractorId`.
- Front czyta `missing: string[]` z ciała błędu 400 (`win`) i podświetla pola — zostawić tę nazwę.

