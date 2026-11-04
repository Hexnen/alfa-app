# Handlowy — przebudowa panelu „Nowa szansa” (kontrakt, 2026-11-02)

Decyzje właściciela (słowa użytkownika):
- Szansę zawsze wprowadza handlowiec (opiekun = zalogowany handlowiec, bez wyboru innego w trybie create; admin/`handlowy/wszystkie` może wskazać).
- Prospekt wymaga NIP-u i wprowadzamy go PO NIP-ie — użyć istniejącego mechanizmu sprawdzania NIP (src/routes/company-lookup.ts, kontrahenci/GUS; sprawdź jak robi to formularz ZDW / kontrahenci). NIP wpisany → lookup → dane firmy uzupełniają prospekta; istniejący kontrahent z tym NIP-em → użyj go zamiast duplikować (zarazem rozwiązuje duplikaty szans, P2 z docs/HANDLOWY-AUDYT-UX.md).
- W kartotece (kontrahenci/obiekty/kontakty) handlowiec widzi tylko swoich klientów (powiązanych z jego szansami/jest opiekunem); admin i `handlowy/wszystkie` widzą wszystkich. Spójne z docs/HANDLOWY-WIDOCZNOSC.md.
- Rodzaj obiektu i pinezka (mapsUrl/lat/lng) są WYMAGANE od etapu „wizja” wzwyż (walidacja backend przy zmianie etapu/zapisie + front blokuje z czytelnym komunikatem); w etapach nowy/kontakt opcjonalne.
- Usuwamy pole „Szansa (%)” (probability) z dialogu i UI; sprawdź użycia (kanban, pulpit, ważona wartość lejka) i zdecyduj o bezpiecznym usunięciu: kolumnę w bazie zostaw (bez migracji niszczącej), przestań ją pokazywać/wymagać; ważone prognozy oprzyj na etapie albo usuń — opisz decyzję w raporcie.
- Dialog odchudzić (audyt P1 #5): najważniejsze pola na wierzchu, reszta zwinięta.

---

## Raport (wdrożenie 2026-11-02, agent; niezacommitowane)

### Klient po NIP-ie
- Dialog: na górze pole NIP (`NIPField`, ten sam komponent co kontrahenci/zlecenia/ZDW; `checkExisting={false}`, bo `/contractors/by-nip` jest za kluczem kartoteki) → wykaz VAT MF (`/company-lookup/nip/:nip`) podpowiada nazwę („Wstaw dane”).
- Nowy endpoint **`GET /leads/nip-check/:nip[?excludeLeadId=]`** (za bramką `handlowy/leady`, view). Działa PONAD widocznością „tylko swoje” i oddaje minimum:
  - `contractor: { id, name, city, active, mine } | null` — bez telefonu, e-maila, adresu, obiektów, kontaktów (test pilnuje dokładnego zestawu kluczy),
  - `openLeads[]: { stage, salespersonName, mine, id|null, title|null }` — otwarte szanse z tym NIP-em (prospekt albo kontrahent); id i tytuł tylko dla szans, które pytający i tak widzi. To jest wykrywanie duplikatów z P2-1 (ostrzeżenie w dialogu, nie blokada).
- Klient w kartotece → dialog sam podpina szansę pod kontrahenta (zielona karta, „Zmień” wraca do NIP-u) zamiast zakładać prospekta-duplikat.
- Podpięcie kontrahenta spoza własnego portfela (konto zawężone) wymaga `contractorNip` w body zgodnego z NIP-em z kartoteki (`assertContractorReachable`) — samo id = 400 „Klienta spoza Twojego portfela wskaż po NIP-ie”. Bez tego handlowiec mógłby podpiąć dowolne id i „przejąć” widoczność cudzego klienta. Własny klient i kierownik/admin — po samym id. **Skutek do świadomości właściciela:** po zapisie takiej szansy kontrahent staje się „moim klientem” (reguła z sales-scope: mam z nim szansę) — handlowiec widzi wtedy jego kartę/kontakty jak każdego swojego klienta. Ostrzeżenie o otwartej szansie kolegi pokazuje się wcześniej.
- Osoba prywatna (np. dom prywatny): checkbox „Osoba prywatna (bez NIP-u)” → `privatePerson: true` (nie zapisywane), wymaga imienia i nazwiska.
- Backend (`assertClient`): nowa szansa = kontrahent ALBO prospekt z NIP-em i nazwą ALBO osoba prywatna z nazwą. NIP o złej sumie kontrolnej = 400 (POST i PUT). Edycja: nie wolno „zgubić” klienta (kto miał kontrahenta/NIP, musi go mieć); stare szanse bez NIP-u zapisują się jak dotąd — front w edycji NIP-u nie wymaga.

### Opiekun
- POST: konto zawężone (zwykły handlowiec) — `salespersonId` wymuszany na `salespeople.user_id` zalogowanego (podany w body jest ignorowany; nieprzypięty → NULL + `created_by`). Admin / `handlowy/wszystkie` może wskazać; bez pola — też na siebie.
- PUT bez zmian: przekazanie szansy koledze w edycji dalej dozwolone (test). Front: wybór opiekuna w „Więcej szczegółów” tylko dla kierownika/admina albo w trybie edycji; przy nowej szansie handlowiec widzi „Ty — nowa szansa trafia do Twojego portfela”.

### Rodzaj obiektu + pinezka od wizji
- Etapy wymagające: wizja, oferta, negocjacje, wygrany (`LOCATION_REQUIRED_STAGES`; „przegrany” celowo nie — zamknięcie przegranej nie może wymagać dojazdu). Pinezka = `mapsUrl` albo para `lat/lng`.
- Backend 400 z listą braków („…uzupełnij: rodzaj obiektu, pinezka na mapie”): POST; PUT gdy zmienia etap albo dotyka pól lokalizacji (dialog wysyła je zawsze, więc zapis z dialogu zawsze sprawdza; częściowe PUT-y innych ekranów nie blokują starych szans); `PATCH /stage` przy zmianie etapu.
- `POST /:id/convert` (markWon) NIE sprawdza — obiekt ma tam własne pola lokalizacji (świadoma decyzja).
- Front: gwiazdki przy polach, walidacja przed wysyłką; sekcja pinezki rozwija się sama, gdy jej brakuje. Kanban (drop) i stepper karty szansy przy braku lokalizacji NIE strzelają w 400 — otwierają edycję z docelowym etapem (`stageOverride`), braki uzupełnia się jednym zapisem (`leadMissingLocation` w `sales-labels.ts`).

### „Szansa (%)” — decyzja
- Pole usunięte z dialogu, z kanbanu (chip „%”), z listy (kolumna „P%”) i z karty szansy. Kolumna `leads.probability` zostaje w bazie i w API (stare dane, brak migracji), nic jej nie czyta ani nie wymaga.
- Ważony MRR oparty na **wadze etapu**: nowy 10, kontakt 20, wizja 40, oferta 60, negocjacje 80, wygrany 100, przegrany 0 (%). Backend: `LEAD_STAGE_WEIGHT` w `src/routes/leads.ts` (CASE w sumie listy), front: lustro w `frontend/src/lib/sales-labels.ts` (`weightedValue`, karta pokazuje „Ważony abonament (etap X%)”). Wagi do ewentualnej korekty przez właściciela.

### Dialog (P1-5)
- Na wierzchu: klient (NIP / osoba prywatna, nazwa, telefon `type=tel`, e-mail), ostrzeżenie o duplikatach, etap, abonament, usługi (chipy), rodzaj obiektu, pinezka. Zwinięte „Więcej szczegółów”: tytuł (opcjonalny — domyślnie „klient — rodzaj obiektu”), źródło, opiekun, miasto, adres, wdrożenie, przewidywane zamknięcie, notatka. Zniknął wybór kontrahenta z pełnej kartoteki (`getContractorCatalog`) — klient tylko po NIP-ie.
- Nie zrobione z P1-5: FAB „Szybka szansa” i jedno-POST-owa pierwsza aktywność.

### Testy (kopia bazy, Node 22) — zielone
- `test-leads.ts` — nowa sekcja 11 (klient wymagany, NIP/osoba prywatna, wymuszony opiekun vs kierownik, lokalizacja od wizji w POST/PUT/PATCH, przegrany bez lokalizacji, nip-check: minimum danych, duplikaty cudze bez id/tytułu, excludeLeadId, 400/403, cudzy kontrahent tylko po NIP-ie w POST i PUT); dotychczasowe sekcje dostosowane (NIP prospekta, ważony MRR z etapu = 600, wizja dopiero po uzupełnieniu lokalizacji, przekazanie szansy w PUT).
- Dostosowane: `test-lead-order.ts` (contractorNip, osoby prywatne, etap „kontakt” dla szansy bez pinezki), `test-sales-calendar.ts` (szanse kohorty lejka zakłada kierownik — handlowiec zakłada zawsze na siebie).
- Przechodzą: `test-leads`, `test-sales-calendar-perms`, `test-sales-calendar`, `test-lead-order`, `test-offers`, `test-catalog-perms`, `test-perms-audit`, `test-calendar-live`.
- Typecheck backend + frontend czysty, eslint zmienionych plików czysty. UI nie klikane w przeglądarce.

### Uwagi poza zakresem
- `GET /analytics/lejek` nie jest zawężany przez sales-scope (handlowiec z dostępem do analityki widzi lejek kolegi po `salespersonId`) — do decyzji przy widoczności.
- Brak wpisu w changelogu (przez `/commit`).

### Zmienione pliki
Backend: `src/routes/leads.ts`. Frontend: `frontend/src/components/sales/LeadDialog.tsx` (przepisany), `frontend/src/lib/api.ts` (LeadInput.contractorNip/privatePerson, `LeadNipCheck`, `leadsApi.nipCheck`), `frontend/src/lib/sales-labels.ts` (wagi etapów, `leadMissingLocation`), `frontend/src/pages/HandlowyLeady.tsx`, `frontend/src/pages/HandlowyLeadDetails.tsx`, `frontend/src/components/sales/LeadBoard.tsx`. Testy: `scripts/test-leads.ts`, `scripts/test-lead-order.ts`, `scripts/test-sales-calendar.ts`.
