# Pipeline leadów: przegląd adwersarza, runda 4 (kontrola napraw R4, 2026-11-26)

Przedmiot: poprawki R4 do znalezisk 3. rundy (`docs/PIPELINE-FAZA-3-PRZEGLAD.md`, raport „### Agent R4” w `docs/PIPELINE-FAZA-3-KONTRAKT.md`).

Metoda: kod oraz odtworzenia na KOPII bazy (`scripts/test-on-copy.ts`, Node 22, `MF_OFFLINE=1`, trasy przez `app.request` z prawdziwym `tabPermissionGuard`). Skrypty są poza repo, w `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/rv4/`: `rv4.mts` (sekcje `RV4_SECTION=xss|ren|own|ana`), `offer2.mts` (render oferty z ładunkami + prawdziwy projekt z kopii) i `xss.cjs` (headless Chromium 1208 z libs ze scratchpadu; HTML oferty i `designer.html` podawane z plików lokalnych przez `page.route`, API designera zamockowane danymi z kopii). Żywego serwera ani `data/alfa.db` nie dotykałem.

**Przeciwwskazania do commita: TAK.** K3-1 jest naprawione tylko w ofercie HTML. W designerze, który admin i technik otwierają na projekcie zapisanym przez handlowca, skrypt nadal się wykonuje (ODTWORZONE w Chromium). Do tego reguła W3-3 da się obejść ofertą, którą handlowiec sam robi i sam oznacza jako „wysłaną”, a odnowienie zapisuje **ujemny** abonament ZDW. Obie poprawki są punktowe (niżej).

## Tabela: naprawy z 3. rundy

| # | Stan | Dowód |
|---|---|---|
| K3-1 oferta HTML (`monitoring-offer.ts`) | **skuteczna** | ODTWORZONE (Chromium): ładunki we wszystkich polach (nazwa, adres, 9 pól oferty, `**…**`, podpisy zdjęć, numer/kolor/zasięg kamery, punkty z `type: __proto__/constructor/toString`, obszary z kolorem `url(javascript:)` i polem `area`, grupy, `</script>`, `<!--`, U+2028/2029, encje) → `window.__hit` puste, w HTML poza `<script>` nie ma surowego `<img`. Nonce jest losowy w każdej odpowiedzi (dwa GET-y, dwa różne). Meta-CSP stoi przed pierwszą wartością z danych. Ręcznie wstrzyknięte `<img onerror>`, `<script>` i `href=javascript:` (atrapa przyszłego błędu escapowania) **nie wykonują się**. SVG jako zdjęcie i plan → 400, PNG z treścią SVG → 400 (D3-10). |
| K3-1 designer (`designer.html`) | **NIESKUTECZNA** | ODTWORZONE (Chromium): `__hit = ["range","clen","num","zid"]`. Patrz **K4-1**. |
| W3-1 (podpinanie przez prośbę `done`) | **skuteczna** | `test-pipeline-faza3-review` zielony; `REQUEST_DONE`, `PROJECT_OF_OTHER_OBJECT`, `LEAD_CLOSED`. Wariant: projekt techniczny BEZ obiektu (np. cudzy, niepodpięty do kartoteki) dalej da się podpiąć — **D4-6**. |
| W3-1 `PROJECT_NOT_OWN` | **skuteczna, ale wąska** | Projekt technika: A DELETE → 403; projekt bez `created_by` (16 z 18 projektów na kopii) → 403 (fail-closed). Ten sam skutek co usunięcie daje jednak usunięcie wersji i zdjęć oraz `PUT data {}` (200/200/200) — **D4-4**. |
| W3-2 (przedłużanie okresów) | **skuteczna** | test zielony (W3-2a–e). Skutek uboczny: linia `monthly_gi` zostaje przy zakończonej usłudze — **D4-7**. |
| W3-3 zakresy (`term-limits`) | **skuteczna** na wejściach: szansa, oferta (`contractMonths` 0/−1/240 → 400), zlecenie (biuro i publiczny formularz przez `parseOrderInput`), `POST /win`, `apply-to-object` | Luki: `changes.after` przy odnowieniu nie jest sprawdzany (ujemny ZDW, **W4-1**); `PUT /objects` bez limitów (biuro, z kodu, `objects.ts:209`); cena pozycji oferty 5 mln → 201 (nie dociera do kartoteki: `POST /win` i `apply-to-object` zatrzymują ją na 400). |
| W3-3 `RENEWAL_NEEDS_OFFER` / `CHANGES_NEED_OBJECTS_EDIT` / `termsLocked` | **obejście** | ODTWORZONE — **W4-1**. |
| D3-2 (kosz/przegrana zamyka prośbę) | **skuteczna** | test zielony. |
| D3-3 / D3-4 | **skuteczne** | test zielony. |
| D3-5 `REQUEST_LIMIT` | **skuteczna na szansę** | 4 szanse × 3 prośby = 12 zadań w kalendarzu technicznym — **D4-5**. |
| D3-6 `PROJECT_TOO_LARGE` | **obejście** | ODTWORZONE: 136 MB w projekcie mimo sufitu 80 MB — **D4-3**. |
| D3-8 `stateToken` | **skuteczna** | `orders.ts:383`: hash z `orderId`, obiektu, stanu i różnicy. `serviceChanges` zlecenia nie ma ścieżki edycji po wygranej, więc `confirmReductions` bez tokenu nie potwierdzi niczego, czego biuro nie widziało. |
| D3-9 `REDUCTIONS_NEED_CONFIRM` | **skuteczna** | test zielony (D3-9a…); obniżki ZDW/OFI/GI/dzierżawy, kamery, usługi, koniec umowy. Ujemne kwoty z odnowienia tu nie dotrą (`amountError(changes.after…)`, `orders.ts:479`), ale odnowienie omija `apply-to-object` — **W4-1**. |
| D3-10 (sygnatura zdjęć) | **skuteczna** | PNG z treścią SVG → 400. |
| D3-1 | bez zmian (decyzja właściciela) | — |

Testy na kopii (jedna kopia, kolejno): `test-pipeline-faza3-review`, `-faza3`, `-faza2-review`, `-faza2-readiness`, `-faza2-services`, `-faza1`, `-faza0-orders`, `test-lead-order`, `test-leads`, `test-offers`, `test-sales-calendar`, `test-monitoring-object-link`, `test-monitoring-plan-images` — **zielone**. `test-analytics` — 1 czerwona asercja (pkt 5, wada testu).

## KRYTYCZNE

### K4-1. K3-1 nienaprawione w designerze: dane projektu handlowca trafiają surowe do `innerHTML`. ODTWORZONE (Chromium)
R4 dołożyło `esc(cam.num)` tylko w pinie na mapie. Te same pola idą bez escapowania do tabel bocznych, które designer renderuje zaraz po wczytaniu projektu (`loadState` → `refreshList/refreshCable/…`):
- `designer.html:2752`: `${c.num}` (lista kamer), `${c.range}`, `${c.fov}`; `loadState` (`:4335`) kopiuje kamerę `{...CAM_DEFAULTS,...c}` bez rzutowania liczb, a `autoRenumber:false` z zapisu zachowuje dowolny `num`,
- `designer.html:2880`: `${c.len}` (tabela kabli; tooltip na `:4345` jest już escapowany),
- `designer.html:6046`: `${c.num}` (lista kamer perymetru),
- `designer.html:6076`: `value="${z.id}"` (select obszarów; Chromium parsuje `<img>` wewnątrz `<select>`),
- mniejsza waga: `:5491/:5498` `value="${t.id}"`, `${t.fov}`, `${t.range}` (szablony kamer piszą tylko konta `technical/szablony`).

Kroki: handlowiec A zakłada projekt swojej szansy, `PUT /monitoring/:id/data` z `autoRenumber:false`, `cameras:[{num:'<img src=x onerror=…>', range:'<img …>'}]`, `cables:[{len:'<img …>'}]`, `zones:[{id:'"><img …>'}]` → 200. Admin otwiera `/monitoring/designer.html?id=N` → wykonują się wszystkie cztery wektory (`range`, `clen`, `num`, `zid`). Designer to strona na originie aplikacji bez CSP (`src/index.ts:84`). Skrypt działa z sesją admina, więc może nadać sobie uprawnienia przez API. To ten sam skutek co K3-1, w miejscu, które technik i admin otwierają najczęściej (lista Projektów, prośba o projekt).

Poprawka:
1. `loadState` (`designer.html:4335`): rzutować liczby kamery (`lat,lng,az,fov,range,height,mpx,focal,ir…` → `Number()`, NaN → domyślne z `CAM_DEFAULTS`), `num` → `Number.isFinite(+num) ? +num : 0`; kable `len` → `Number(c.len)||0`; obszary `id` → `String(z.id).replace(/[^\w-]/g,'')` (albo `'z'+index`), `area` → `Number`. Punkty: `type` tylko z `POINT_TYPES` (już jest).
2. Tak czy inaczej escapować przy wyjściu: `:2752` `${esc(c.num)}`, `${esc(c.range)}`, `${esc(c.fov)}`; `:2880` `${esc(c.len)}`; `:6046` `${esc(c.num)}`; `:6076` `value="${esc(z.id)}"`; `:5491/:5498` `esc(t.id/t.fov/t.range)`.
3. Obrona w głąb: meta-CSP z nonce jak w ofercie nie wchodzi w grę (designer ma inline'owe handlery), ale serwerowa sanitacja stanu przy `PUT /monitoring/:id/data` w trybie szansy (typy liczbowe pól kamer/kabli/obszarów) zamyka wszystkie przyszłe ścieżki naraz.
4. Test: rozszerzyć `test-pipeline-faza3-review` o render `designer.html` (jsdom albo Chromium jak w `xss.cjs`) z ładunkami w `num/range/fov/len/zone.id`. Samo grepowanie `esc(` nie wystarcza.

## WAŻNE

### W4-1. `RENEWAL_NEEDS_OFFER` / `CHANGES_NEED_OBJECTS_EDIT` obchodzi oferta, którą handlowiec sam robi i sam „wysyła”; odnowienie zapisuje ujemny ZDW. ODTWORZONE
- „Wysłana” to tylko status: `POST /offers/:id/send` (`offers.ts:1946`) przestawia `draft → sent` bez wysyłki i bez udziału klienta, a handlowiec ma do tego prawo w trybie szansy. `offerSelectable` (`leads.ts:2340`) przepuszcza `sent`. Reguła W3-3 („stan docelowy = wyliczony z oferty”, `leads.ts:2885`) porównuje więc z dokumentem, który handlowiec sam ułożył.
- Do tego prefill bierze wartości z **szansy i projektu**, gdy oferta ich nie ma (`leads.ts:2519` kamery: oferta > projekt > szansa; `:2592` abonament: oferta > `lead.estimatedMonthly`; `:2595` długość: oferta > `lead.contractMonths`). „Oferta” może więc zawierać jedną pozycję jednorazową za 1 zł, a warunki przyjdą z pól szansy.
- Kroki (opiekun A, własny obiekt: ZDW 400, GI 100, kamery 8):
  - R1: `POST /offers {leadId}` → sekcja CCTV → pozycja 1 zł/mies. → `POST /offers/:id/send` 200 → `POST /leads/:id/win {offerId}` → **201**, „Abonament ZDW 400 zł → **−99 zł**”, koniec umowy +10 lat (długość 120 z szansy). Obiekt: `monthly_zdw = -99`.
  - R2: oferta tylko z pozycją jednorazową 1 zł; `PUT /leads {estimatedMonthly:1, contractMonths:120, cameraCount:30}` → win **201**: „Kamery 8 → 30, ZDW 400 → 1 zł, koniec 2036”; źródła w prefillu: `lead/lead/lead`.
- Ujemna kwota: gałąź „bez linii” w `winChanges` (`lead-readiness.ts:763–772`) dopisuje różnicę `monthlyTotal − beforeTotal` do ZDW bez sprawdzenia znaku. Sprawdzenie `rest < 0` jest tylko w gałęzi z liniami (`:757`). `POST /win` waliduje `values` (`leads.ts:2850`), a `changes.after` nie. Odnowienie nie przechodzi przez `apply-to-object` (tam `amountError(changes.after…)` by to złapało), więc −99 trafia do kartoteki, analityki i sum abonamentów. Dotyczy też admina i biura.
- Poprawka:
  1. `lead-readiness.ts:772`: po `after[key] = …` → `if (after[key] < 0) throw new ApiError(400, "Abonament po zmianie wyszedłby ujemny — …")`. W `leads.ts` po `:2864` (`const changes = …`) ta sama `firstError(amountError(changes.after.monthlyZdw…), termDateError(changes.after.expectedEndDate…))` co w `orders.ts:479`.
  2. Przy `termsLocked` (konto bez admina/`objects: edit`) wartości warunków muszą mieć źródło `offer`: jeśli `sources.monthlyAmount/contractLengthMonths/cameraCount` ≠ `"offer"` → 403 `RENEWAL_NEEDS_OFFER` („oferta nie określa abonamentu/długości/kamer”).
  3. Do decyzji właściciela (UX!): skoro „wysłana” jest deklaracją handlowca, sama oferta niczego nie gwarantuje. Uczciwy wariant: odnowienie z konta handlowca zapisuje zmianę jako **oczekującą** i wymaga kliknięcia biura (jak „Wprowadź do kartoteki” z D3-9, z listą obniżek). Wariant minimalny: obniżka dowolnej linii albo wcześniejszy koniec umowy z konta handlowca → 403 także z ofertą.
  4. Testy do `test-pipeline-faza3-review`: R1 (ujemny ZDW → 400, także admin) i R2 (wartości z szansy przy `termsLocked` → 403).

## DROBNE

- **D4-1. Oferta HTML pada na nie-stringowym polu oferty.** ODTWORZONE: `PUT /monitoring/:id {offer:{summary:5}}` (handlowiec) → 200, potem `GET /offer` → **500** (`o.summary.trim is not a function`, `monitoring-offer.ts:183`). Handlowiec może zepsuć technikowi podgląd oferty. Poprawka: `parseOffer` rzutuje każde pole `DEFAULT_OFFER` na string (`typeof v === "string" ? v : ""`), a `JSON.parse` dający nie-obiekt → domyślne.
- **D4-2. Meta-CSP: `script-src … https://unpkg.com` to cały host.** Przy przyszłym wstrzyknięciu HTML wpuściłby `<script src="https://unpkg.com/<dowolny-pakiet-npm>">`. Tag Leafleta ma nonce (i SRI), więc host jest zbędny: `script-src 'nonce-…'` (`monitoring-offer.ts:231`). Opcjonalnie `img-src data: https://server.arcgisonline.com https://*.tile…` zamiast `https:`.
- **D4-3. Sufit 80 MB liczy tylko kolumny `data`.** ODTWORZONE: 9 zdjęć 1 px + `PUT /monitoring/photos/:id {caption: 10 MB}` × 9, `PUT /monitoring/:id {notes: 20 MB, offer:{summary:10 MB}}`, snapshot z nazwą 10 MB → wszystko 200/201; w projekcie **136 MB**. Kolejny `PUT data` → 200. `stateBodyLimit` (`monitoring.ts:100`) dalej nigdzie nie użyty, a globalnego `bodyLimit` nie ma. Poprawka: limity długości pól tekstowych (podpis/nazwa ≤ 500, `notes` ≤ 20 000, `offer` ≤ 50 000) w `PUT /:id`, `PUT photos/:id`, `POST/PUT snapshots`, `PUT overlays/:id`; `stateBodyLimit` na `PUT /:id/data`.
- **D4-4. `PROJECT_NOT_OWN` chroni tylko wiersz projektu.** ODTWORZONE: na projekcie technika handlowiec dalej usuwa wersje (`DELETE /monitoring/snapshots/:id` 200), zdjęcia (200) i czyści stan (`PUT data {}` 200), a usunięte wersje to jedyna droga przywrócenia. Poprawka: w trybie szansy `DELETE snapshots/photos/overlays` tylko na projekcie z `created_by = ja`. Zapis stanu zostaje (tego wymaga współpraca).
- **D4-5. `REQUEST_LIMIT` liczy się na szansę.** ODTWORZONE: 4 szanse × 3 prośby+wycofania = 12 zadań w kalendarzu technicznym w jedną dobę. Poprawka: dodatkowy limit na autora (np. 10/dobę, `created_by`).
- **D4-6. Podpięcie projektu bez obiektu przez prośbę.** `PROJECT_OF_OTHER_OBJECT` sprawdza tylko `objectId`. Projekt techniczny innego klienta, jeszcze niepodpięty do kartoteki, technik nadal może pomyłkowo podpiąć pod szansę (z kodu, `monitoring.ts:424`). Ryzyko małe, bo technik wybiera z przefiltrowanej listy. Można dopuścić tylko projekty `created_by = technik` albo z `lead_id IS NULL AND object_id IS NULL AND created_at > prośba`.
- **D4-7. W3-2 zostawia linię abonamentu przy zakończonej usłudze.** Po odnowieniu GI kończy się 2027-01-31, ale `monthly_gi = 100` zostaje. Po tej dacie `has_gi = 0`, a 100 zł dalej liczy się do abonamentu (sumy handlowców i kontrahentów, analityka „all”), choć do żadnego przekroju usług już nie wchodzi (pkt 5, obiekt `ANA-ORPH`). Poprawka: arkusz odnowienia pokazuje „GI kończy się X — przedłużyć czy wyzerować linię?”; do tego czasu zakończenie okresu bez przedłużenia zeruje linię w `after` (z wpisem w historii).
- **D4-8. Semantyka „oferta bez linii GI” przy obiekcie z GI.** ODTWORZONE (zwykły scenariusz): obiekt ZDW 400 + GI 100, oferta odnowienia tylko CCTV 450/mies. → ZDW **350**, GI 100 (450 traktowane jako łączny abonament). Zgodne z decyzją „podaje się stan docelowy, łączną kwotę”, ale handlowiec przy `termsLocked` nie może tego poprawić w arkuszu. Musi zrobić nową wersję oferty z sekcją GI. Do wyjaśnienia w UI arkusza: „Łączny abonament z oferty 450 zł obejmuje GI 100 zł → ZDW 350 zł”.

## Regresje R4 w zwykłych scenariuszach
- Handlowiec: nowy klient → wygrana ze zleceniem, biuro: formularz zlecenia (biuro i publiczny), oferta → zlecenie — testy `faza0-orders`, `faza1`, `faza2-*`, `faza3*`, `lead-order`, `leads`, `offers`, `sales-calendar` zielone na kopii.
- Technik: projekt bez szansy — `test-monitoring-object-link`, `-plan-images` zielone.
- Oferta HTML prawdziwego projektu z kopii (`Aluzyjna 25`, 55 kamer, 6 punktów, 3 obszary, 4 grupy) pod nową CSP w Chromium: **55 pinów kamer, 6 pinów punktów, 58 warstw (stożki + obszary), tooltipy z nazwami i polem („Aluzyjna — 3,76 ha”), legenda 4 grup, licznik 55**. Lightbox i zdjęcie `data:image/png` działają (fikstura). Na kopii nie ma ani jednego zdjęcia (`monitoring_photos` puste), więc filtr `PHOTO_DATA_URL` (jpeg/png/webp; ten sam regex co `POST /photos`) niczego dziś nie ukryje. Uwaga: raport R4 wymienia też `gif`, a kod go nie ma — rozbieżność tylko w dokumentacji.
- Odnowienie handlowca bez oferty → 403 `RENEWAL_NEEDS_OFFER` to zmiana zachowania (świadoma, R4). W połączeniu z W4-1 dokłada handlowcowi kroków (oferta + „wyślij”), a bezpieczeństwa nie dodaje — do oceny pod kryterium UX właściciela.

## Pkt 5: czerwona asercja `test-analytics`. Wada TESTU (plus drobna niespójność danych)
- Minimalny przypadek (kopia, `RV4_SECTION=ana`): obiekt kamery+OFI+GI, ZDW 1000 / OFI 500 / GI 270 → przekroje `all 1770 = zdv 1000 + ofi 500 + gi 270`. Kod analityki jest spójny: `analytics.ts:426–431` (przychód = ZDW+dzierżawa+OFI+GI) i `applyServiceView` (`:576`, `gi` → `revenueGi`), a od Fazy 2 jest przekrój `gi` (`parseService`, `:153`).
- Test (`scripts/test-analytics.ts:1076–1090`) sprawdza stary niezmiennik `zdv + ofi = all − bez usług` i nie dodaje przekroju `gi`. Każdy obiekt z linią GI i z OFI albo kamerami wywraca asercję dokładnie o swoją kwotę GI. Rozbicie na kopii: QA-PIPE FUNDACJA WOŚP (`objects.id 1875`) 270 + mój ANA-MIX 270 = różnica co do grosza. 570 zł z raportu R4 to 270 (rekord QA) + 300 z obiektów z GI, które zostawiły na tej samej kopii wcześniejsze skrypty pakietu (`faza2/faza3-review` robią odnowienia z GI). Nie chodzi więc tylko o dane testera: test wywali się na każdej bazie z abonamentem GI.
- Druga, osobna rzecz (kod/dane, D4-7): przychód linii bez aktywnej usługi (np. `monthly_gi` przy `has_gi = 0`, obiekt `ANA-ORPH`: `all 500`, `zdv 200`, `gi —`) jest w „all” i w żadnym przekroju. Na kopii takiego przychodu jest łącznie 21 740 zł (głównie obiekty bez flag). Test to toleruje, bo odejmuje „bez usług” po flagach, ale obiekt z kamerami i osieroconym GI też go wywróci.
- Poprawka testu (`scripts/test-analytics.ts`):
  - `:1026` dopisać `const vGi = await serviceView("gi");`,
  - `:1028` `isZdv` dodać `|| r.services.videoverification || r.services.kd` (jak `matchesService`, `analytics.ts:538`),
  - `:1076–1078` `noServiceRevenue`: filtr `!r.services.ofi && !isZdv(r) && !r.services.gi`,
  - `:1079–1090` porównać `vZdv.totals.revenue + vOfi.totals.revenue + vGi.totals.revenue` z `vAll.totals.revenue − noServiceRevenue − orphanRevenue`, gdzie `orphanRevenue` = suma po wierszach `vAll` z jakąkolwiek usługą: `r.revenue − (Z.get(r.id) ?? 0) − (O.get(r.id) ?? 0) − (G.get(r.id) ?? 0)` (mapy id → revenue z trzech przekrojów). Najprościej zastąpić tę asercję asercją per wiersz: dla fikstur testu (`PREFIX`) `all = zdv + ofi + gi`, a dla całej bazy `zdv + ofi + gi ≤ all`. Do tego dodać fiksturę z GI (np. „MIESZANY” z `monthlyGi`).
