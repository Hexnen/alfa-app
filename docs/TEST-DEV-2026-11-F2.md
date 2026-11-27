# Test adwersarza F2: formularz `/orders/formularz` w trybie „Rozszerzenie usługi” i wspólny zakres po Ekipie F

Data: 2026-11-27. Zakres to niezacommitowane zmiany Ekipy F (`orderTargetScope.ts`, `OrderTargetScope.tsx`, `OrderForm.tsx`, `OrderIntakeForm.tsx`). Designera nie sprawdzałem.

## WERDYKT: można wypchnąć

Nie ma zarzutów krytycznych ani wysokich. Dialog „Nowe zlecenie” po wydzieleniu zakresu działa jak przed zmianą, a na tym samym obiekcie z tymi samymi danymi kreator wysyła ten sam payload i daje tę samą migawkę. Uprawnienia i formularz publiczny są bez zmian. Dwa zarzuty średnie dotyczą przenoszenia danych przy zmianie trybu albo obiektu w kreatorze. Warto je poprawić w następnej rundzie, ale nie blokują wydania, bo widać je na ekranie i backend nic nie psuje w kartotece.

## Środowisko
- Własny backend na kopii bazy (`better-sqlite3 backup` z `data/alfa.db`, tylko do odczytu) na porcie :47985 i własny vite na :47382 (`ALFA_WEB_PORT`/`ALFA_API_PORT`). Oba ubite po PID. Serwera dev na 4000/4001 nie ruszałem.
- Headless Chromium 1208, szerokości 1440 px i 390 px (iPhone 13). Opóźnienia sieci robiłem przez `route` w Playwright na `/orders/object-services/:id`.
- Harness jest w `scratchpad/f2x/`:
  - `server.mts`: fikstury A–F i 5 użytkowników;
  - `fx2.mts`: szanse;
  - `apit.mjs`: testy API;
  - `fe.mjs`: przeglądarka;
  - `wyniki-*.txt` i zrzuty.
- Fikstury:
  - A: kamery 4 + SSWiN;
  - B: kamery 10 + GI + OFI, kwoty 2000/300/400;
  - C: obiekt nieaktywny, okres zakończony;
  - D: obiekt bez usług;
  - E: kamery zaplanowane od 2027-03-01;
  - F: kontrahent w archiwum.
- **0 PAGEERROR i 0×5xx** we wszystkich przebiegach. Logi backendu: `server-1.log`, `server-2.log`, `server.log`, w każdym 0 linii `5XX`.

## Zarzuty

### F2-1 ŚREDNIA (regres po Ekipie F, nowa funkcja): przełączenie „Rozszerzenie → Nowy obiekt” zostawia w formularzu dane obiektu z kartoteki i kasuje to, co wpisał użytkownik
**Kroki:**
1. Tryb „Nowy obiekt”: wpisz nowy NIP i nazwę płatnika („F2ADV Nowy Tryb”), pinezkę, nazwę „F2ADV Nowy obiekt trybu” i kwotę.
2. Przełącz na „Rozszerzenie” i wybierz obiekt A.
3. Wróć na „Nowy obiekt”, uzupełnij datę i wyślij.

**Wynik:**
- W szkicu i w payloadzie są NIP i nazwa kontrahenta A, `objectName` = „F2ADV Alfa Magazyn” i adres A.
- Wpisane wcześniej NIP i nazwa nowego klienta przepadły bez śladu.
- Backend przyjmuje `createContractor:true` z istniejącym NIP-em: podpina kontrahenta A i **zakłada drugi obiekt „F2ADV Alfa Magazyn”** (obiekty 1939 i 1950 w kopii). Powstaje więc dokładnie taki duplikat, jakiemu tryb miał zapobiegać.
- Podpowiedź duplikatu się pokazuje, ale nie blokuje zapisu.
- Odtworzone przy 1440 i 390 px.

**Gdzie:**
- `frontend/src/components/OrderIntakeForm.tsx:446-471`: `pickExpandObject` nadpisuje `payerName`, `payerNip`, `objectName`, `objectAddress` i `objectCity` w szkicu.
- `:473-494`: `switchMode("new")` niczego nie przywraca ani nie czyści.

**Kierunek:** dane z kartoteki trzymać poza szkicem (payload rozszerzenia i tak bierze je z `expandObj`, `:780-801`). Druga możliwość: przy powrocie na „Nowy obiekt” przywracać pola sprzed wyboru albo je czyścić.

### F2-2 ŚREDNIA (w kreatorze nowe po Ekipie F; w dialogu stan sprzed): zmiana obiektu nie czyści kwot ani kamer „łącznie po zmianie” poprzedniego obiektu
**Kroki:**
1. Rozszerzenie na B. W kroku Zakres wpisz kamery 12, abonament 4000 i „w tym GI” 300.
2. Kliknij „Zmień obiekt” i wybierz D (obiekt bez usług).
3. Wyślij.

**Wynik:**
- Zakres usług przelicza się poprawnie: same usługi D, bez kamer i OFI z B.
- Pola zostają jednak z B: `monthlyAmount: 4000`, `cameraCount: 12` (D nie ma kamer).
- Przy D z GI zostaje też `monthlyGi: 300`. Tak było w pierwszym przebiegu, gdy D miał już GI z poprzedniego testu.
- Ostrzeżeń brak. Abonament 4000 policzony dla B ląduje w migawce D jako ZDW.
- Wybór obiektu jest u góry na każdym kroku, więc można go zmienić na ostatnim kroku i nie wrócić do Zakresu.

**Dialog OrderForm:** `handleSelectObject` (`OrderForm.tsx:567-580`) też nie czyści kwot (A→B→A: zostaje 3000/6/200). W HEAD było tak samo, więc w dialogu to stan sprzed.

**Gdzie:** `OrderIntakeForm.tsx:446-471` (zerowane jest tylko `addedKeys`) i `:969` („Zmień obiekt” = `setExpandObj(null)`).

**Kierunek:**
- przy zmianie obiektu czyścić `cameraCount`, `monthlyAmount` i `monthlyGi`/`monthlyOfi` albo pokazać „kwoty dotyczyły poprzedniego obiektu — sprawdź”;
- nie wysyłać `cameraCount` bez usługi kamer w zakresie.

### F2-3 ŚREDNIA (stan sprzed, Ekipa F to opisała): szansa wskazująca obiekt z kartoteki otwiera kreator w trybie „Nowy obiekt”
**Kroki:** `/orders/formularz?leadId=<szansa rozbudowa, objectId=A>`.

**Wynik:**
- Tryb zostaje „Nowy obiekt”. Krok mapy i pinezka są wymagane. Podpowiedź duplikatu jest wyłączona (`leadObjectId != null`).
- Payload ma `createObject:false`, `objectId: A`, a `objectServices` pochodzi z edytora nowego obiektu (prefill szansy): kamery **bez liczby**, GI, bez SSWiN.
- Backend zapisuje zlecenie `kind=zmiana` z ostrzeżeniem „Zlecenie nie zdejmuje usług z kartoteki: SSWiN”.
- Kreator nie przechodzi na kartę zlecenia, tylko zostaje na ekranie potwierdzenia, bo są ostrzeżenia.
- Bez błędów i bez 5xx. Szansa bez obiektu działa po staremu: `nowy_obiekt`, przejście na kartę.

**Gdzie:** `OrderIntakeForm.tsx:555-581` (prefill) i `:757-762`.

**Kierunek:** ten, który podała Ekipa F: przy prefillu z `objectId` przełączać na „expand” z tym obiektem.

### F2-4 NISKA (regres po Ekipie F, opisany przez nią): przy ponownym otwarciu dialogu na tym samym obiekcie przez chwilę widać nieaktualne okresy i można z nimi zapisać
**Kroki:**
1. Dialog, obiekt X bez usług. Zamknij.
2. W międzyczasie inne zlecenie wprowadza do X usługę GI.
3. Otwórz dialog jeszcze raz i wybierz X. Odświeżenie okresów opóźniłem o 4 s.
4. Kliknij „Utwórz”.

**Wynik:**
- Panel od razu pokazuje „Ten obiekt nie ma jeszcze zapisanych okresów usług”, chipy są odblokowane, a „Utwórz” aktywny.
- Zapis wysyła `objectServices: []`, choć kartoteka ma już GI. Backend zapisuje to jako zlecenie bez zakresu, czyli nieszkodliwie.
- W odwrotnym przypadku (usługa zakończona w międzyczasie) zakres docelowy niósłby ją dalej jako aktywną. To wywnioskowane z kodu, nie odtworzone.
- Okno trwa tyle, co jedno lokalne żądanie, więc w praktyce jest bardzo krótkie.

**Gdzie:** `frontend/src/lib/orderTargetScope.ts:74-105`. `fetched` przeżywa zamknięcie dialogu, a `linkedServices` jest liczone z `fetched` po samym `objectId`.

**Kierunek:** przy `active` false→true traktować `fetched` jako nieaktualne (`linkedLoading`), dopóki nie przyjdzie świeża odpowiedź.

### F2-5 NISKA (stan sprzed, w HEAD identycznie): zapis w trakcie wczytywania okresów obiektu
**Wynik:**
- Dialog: obiekt B, odpowiedź opóźniona o 5 s, natychmiast „Utwórz zlecenie”. Chipy są zablokowane (`linkedLoading`), ale przycisk jest aktywny.
- Payload ma `objectServices: []` i zapisuje się jako zlecenie bez zakresu, bez ostrzeżeń.
- Z włączonym przełącznikiem (np. wideorecepcja) zakres = sam przełącznik. Backend zapisuje go z ostrzeżeniem „nie zdejmuje usług…” i przy „Wprowadź” niczego nie zdejmuje (sprawdzone przez API).
- Kreator ma to samo: `handleSubmit` nie patrzy na `scope.linkedLoading`. Sprawdzone tylko w kodzie.

**Gdzie:** `OrderForm.tsx:633-651`, `OrderIntakeForm.tsx:773-804`.

**Kierunek:** blokować wysyłkę przy `scope.linkedLoading`.

### F2-6 NISKA (nowe po Ekipie F, heurystyka): podpowiedź duplikatu daje fałszywe alarmy u klientów z wieloma obiektami
**Działa poprawnie:**
- NIP z myślnikami („811-126-22-85”) i ze spacjami;
- nazwa inną wielkością liter („f2adv ALFA magazyn”);
- część nazwy („Beta Salon”);
- brak podpowiedzi dla zupełnie innej nazwy;
- „Przełącz na rozszerzenie” przenosi właściwy obiekt.

**Fałszywe alarmy:**
- Nazwa: zawieranie przy co najmniej 5 znakach, więc „Magazyn” pasuje do „Alfa Magazyn”, a „Salon” do „Beta Salon”. U agencji każdy prefiks „SAFETOWER (NOW-BUD) …” pasuje do wszystkich 33 obiektów, dopóki nazwa się nie rozjedzie.
- Adres: miasto jest ignorowane, a w kartotece adresy są często samą ulicą. Na prawdziwych danych „SAFETOWER (NOW-BUD) Opole, ul. Akacjowa 12, Opole” trafia w „GAŁÓW KOŁO WROCŁAWIA | Akacjowa”, a „GLOK Rzeszów, ul. Plac Biały 1” w dwa wrocławskie obiekty „Plac Biały”.
- Kontrahent dopasowany po identycznej nazwie dokłada obiekty firmy o innym NIP-ie, nawet gdy NIP wpisano poprawnie. Na kopii z dwoma „F2ADV Klient Jeden” przełączenie przeniosło obiekt kontrahenta z innym NIP-em. W prawdziwej kartotece nie ma dwóch kontrahentów o tej samej nazwie (0 grup na 624), więc to teoria.

**Wydajność:**
- oba słowniki są wczytywane raz na wejście na stronę (`catalogRequested`) i nie ma żądań przy pisaniu;
- pełna kartoteka to 411 obiektów i 633 kontrahentów;
- czas pisania ok. 40–60 ms na znak w harnessie, przy opóźnieniu wpisywania 10–15 ms. Bez zauważalnych przycięć.

**Gdzie:** `OrderIntakeForm.tsx:177-183` i `:515-526`.

**Kierunek:**
- adres porównywać razem z miastem (albo wymagać numeru);
- nazwę dopasowywać po całych słowach, bez wspólnego prefiksu kontrahenta;
- przy poprawnym NIP-ie nie dodawać dopasowań po nazwie.

## Sprawdzone bez zarzutów

### 1. Dialog „Nowe zlecenie” (1440 px)
- Nowy kontrahent z nowym obiektem → `nowy_obiekt`, bez panelu kartoteki.
- Obiekt A z kartoteki:
  - kamery i SSWiN zablokowane;
  - chip GI ↔ przełącznik;
  - kamery 6 dają podgląd „Kamery 4 → 6 (+2)”, „Grupa interwencyjna — nowa” i pole „w tym GI”.
- A→B→A przy wolnej sieci (B opóźnione o 2,5 s, odpowiedź przychodzi już po powrocie na A):
  - na końcu chipy i podgląd należą do A;
  - spóźniona odpowiedź B jest odrzucana (`cancelled`);
  - w trakcie wczytywania wszystkie chipy są zablokowane;
  - zapis ma `objectId=A` i zakres A (kamery 6, SSWiN, GI), bez OFI i kamer 10 z B.
- Zakresu cudzego obiektu nie udało się zapisać.
- Edycja zlecenia z GI:
  - „w tym GI” = 500 z migawki;
  - po wyczyszczeniu placeholder „obowiązuje 500”, podpowiedź „linia GI bez zmian” i podgląd „GI 500,00 zł (bez zmian), OFI 400, ZDW …”;
  - wyczyszczony abonament daje podpowiedź „obowiązuje 2700,00 zł”;
  - zapis 3500 → migawka GI 500, OFI 400, ZDW 2600;
  - PUT wysyła zakres zlecenia bez zmian (chipów nie ruszano).

### 2. Kreator, rozszerzenie (1440 i 390 px)
- Pełny przebieg na A:
  - karta zawiera nazwę, NIP, status „Aktywny” i (u admina) kwoty;
  - kamery i SSWiN są zablokowane, GI wynika z pytania;
  - podgląd się zgadza i nie ma poziomego scrolla.
- Payload: `createObject:false`, `objectId=A`, `payerContractorId=c1`, `createContractor:false`, `objectServices` = [kamery 6 od 2024-01-01, SSWiN, GI od daty zmiany 2026-12-15], `objectHas*` = false, `objectKind` pusty.
- **Podwójne kliknięcie „Wyślij” → 1 POST** (desktop i mobile).
- **Ten sam wynik co w dialogu.** Rekord zlecenia z kreatora porównany pole po polu z rekordem z dialogu na tym samym A z tymi samymi kwotami:
  - różnią się tylko pola wejściowe: zgłaszający, kontakt, mail do faktur, domyślny wystawca „ALFA GROUP” (domyślna wartość kreatora) i data zmiany;
  - `kind`, płatnik, obiekt, kwoty, `objectServices` (poza startem GI wynikającym z daty) oraz migawka before/after/ops/labels są identyczne.
- Karta zlecenia → „Wprowadź do kartoteki”:
  - okresy w kartotece = podgląd: GI od 15.12, kamery +2 od 15.12;
  - kwoty ZDW 2800 / GI 200 wchodzą od razu, a kamery „na dziś” zostają 4 do 15.12. Tak działa backend (I6/T1-Ś2, dialog to mówi wprost), więc to nie regres.
- Podgląd maila: 200, temat „[ZDW] F2ADV ALFA MAGAZYN / F2ADV Klient Jeden sp. z o.o.”.
- Obiekty brzegowe (zapis przechodzi w każdym przypadku):
  - nieaktywny: etykieta „Nieaktywny” na karcie, okres zakończony nie jest chipem, ostrzeżenie „obiekt jest nieaktywny” na ekranie potwierdzenia;
  - kontrahent w archiwum: ostrzeżenie „kontrahent jest w archiwum”;
  - obiekt bez usług: wszystkie chipy wolne;
  - okres zaplanowany: kamery 6 zablokowane, podgląd 6 → 8.
- Data zmiany w przeszłości (2025-06-01) i w przyszłości (2027-06-01), przez API: zapis 201, nowy okres od tej daty.
- Płatnik ≠ właściciel → 400 `ORDER_PAYER_NOT_OWNER`.
- Rozszerzenie → Nowy → Rozszerzenie: obiekt trzeba wybrać ponownie, a payload ma zakres B z kartoteki, bez okresów nowego obiektu. W tę stronę dane nie przeciekają (w drugą stronę patrz F2-1).
- Odświeżenie strony w połowie: tryb, obiekt i pola zostają, krok wraca na 1 (jak dotąd).
- Walidacja:
  - bez obiektu: „Wybierz obiekt z kartoteki (wyszukiwarka u góry formularza) albo przełącz na „Nowy obiekt””;
  - bez maila do faktur: „Uzupełnij pole: Mail do faktur płatnika.”;
  - zły mail: „Podaj prawidłowy mail do faktur płatnika.”.

### 3. Uprawnienia
Backend tych tras się nie zmienił: `objects.ts` i `contractors.ts` różnią się od HEAD tylko regexem `:id{[0-9]+}`, a wpisy `API_TAB_MAP` dla `/objects/catalog` i `/contractors/catalog` z kluczem „orders” są takie jak w HEAD (`git show HEAD:src/middleware/auth.ts`).
- Samo „orders: edit”:
  - `/objects/catalog` 200, pola `id, name, address, city, status, contractorId, contractor{id,name}`;
  - `/contractors/catalog` 200, pola `id, name, nip, active`;
  - `/orders/object-services/:id` 200, okresy bez kwot;
  - `/objects/:id`, `/objects/:id/notes` i `/contractors/:id` dają 403, ale kreator ich nie woła;
  - w UI karta jest bez kwot (`intake-object-amounts-hidden`), zakres działa i nie ma żadnego 403;
  - unikalne żądania: `auth/me`, `maintenance/status`, `contractors/catalog`, `salespeople/catalog`, `orders?…`, `objects/catalog`, `orders/object-services/N`.
- „orders + objects: view” widzi kwoty, 0×403.
- „orders: view”: strona w trybie tylko do odczytu, bez przełącznika trybu; POST /orders → 403.
- Bez „orders”: „Brak dostępu do tej strony”, a `/orders`, `/orders/object-services` i `/contractors/catalog` dają 403.
- `/objects/catalog` zwraca 200 dla klucza `technical/kalendarz`, jak w HEAD.
- Izolacja działów: z kluczem „orders” słownik jest pełny (`restrictCatalogToOwn` z „orders” na liście, bez zmian). Trasa POST nie zawęża obiektów, jak dotąd. Wierszowe zawężenie dotyczy tylko handlowca z samymi kluczami handlowymi, a ten nie ma dostępu do formularza.

### 4. Formularz publiczny `/formularz/zlecenie`
- `PublicOrderForm.tsx` i jego zależności (`orderIntakeSteps`, `nip`, `LocationPicker`) są bez zmian względem HEAD.
- Bez sesji strona woła tylko `maintenance/status` i `auth/me`. Nie ma przełącznika ani słowników kartoteki.
- POST `/public/order-intake` z `objectId=A`, `payerContractorId`, `createObject:false` i `mode:"expand"` → 201, nowy obiekt i nowy kontrahent (`nowy_obiekt`), `objectId` zignorowany.

### 5. Wejście z szansy
Szansa na nowy obiekt działa po staremu. Szansa z obiektem z kartoteki to F2-3.

## Pliki
- Raport: ten plik.
- Harness i wyniki: `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/f2x/` (`wyniki-d.txt`, `wyniki-m.txt`, zrzuty `s2a-scope-*.png`, `s2c-*.png`, `s2i-card-*.png`, `s4-public-*.png`).
