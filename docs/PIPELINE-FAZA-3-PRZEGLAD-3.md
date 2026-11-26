# Pipeline leadów: przegląd adwersarza, runda 5 (kontrola napraw R5, 2026-11-26)

Przedmiot: poprawki R5 (raport „### Agent R5” w `docs/PIPELINE-FAZA-3-KONTRAKT.md`) do znalezisk 4. rundy (`docs/PIPELINE-FAZA-3-PRZEGLAD-2.md`: K4-1, W4-1, D4-1…8) oraz W6 z QA.

Metoda: przegląd kodu i odtworzenia na KOPII bazy (`scripts/test-on-copy.ts`, Node 22, `MF_OFFLINE=1`, trasy przez `app.request` z prawdziwym `tabPermissionGuard`). Designer i ofertę sprawdzałem w headless Chromium 1208 (libs ze scratchpadu). HTML był podawany z plików, a API zamockowane danymi z kopii. Żywego serwera ani `data/alfa.db` nie dotykałem. Skrypty leżą poza repo, w `/tmp/claude-1000/-config-workspace-programming-alfa-app/74f06765-75a3-4a70-b14a-501a068c704e/scratchpad/rv5/`:
- `rv5.mts`: sekcje `RV5_SECTION=fid|xss|ro|w41`;
- `dz5.cjs`: Chromium, tryby `srv|legacy|local|real|ro|imp`;
- `run.sh`: uruchamia `dz5.cjs`;
- `designer-head.html`: designer z HEAD, porównanie przed i po.

Równolegle agent B5 edytował `src/routes/leads.ts` i `src/services/orders.ts`. Numery linii w `leads.ts` mogą się przesuwać, więc odwołuję się do treści.

**Przeciwwskazania do commita: NIE ze względów bezpieczeństwa.** K4-1 jest naprawione skutecznie (zero wykonań w Chromium, także dla stanów sprzed poprawki). Backend niezależnie odrzuca zapis kont tylko z odczytem. Odnowienia nie da się obejść. Są jednak dwie regresje R5 w zwykłych scenariuszach (**W5-1**, **W5-2**). Obie poprawia się jedną linią i warto je zrobić przed commitem.

## Tabela: naprawy z 4. rundy

| # | Stan | Dowód |
|---|---|---|
| K4-1 designer | **skuteczna** | ODTWORZONE (Chromium, `dz5.cjs srv`). Handlowiec A wysyła `PUT data`, snapshot, meta projektu, plan z ładunkami w nazwie, meta i liczbach, zdjęcie, szansę z ładunkiem w tytule i `plannedObjectName` (to nazwa projektu z prefillu), a technik szablonów zapisuje szablon kamery z ładunkami. Admin otwiera projekt i klika: wszystkie zakładki, każdy wiersz kamery, menu kontekstowe, zastosowanie szablonu, perymetr, przywrócenie wersji, historię i formularz szablonu, najeżdża też na wszystkie markery. Wynik: `__hit = null`, 0 surowych `<img>`. |
| K4-1 stare stany | **skuteczna** | Stan sprzed poprawki wstrzyknięty wprost do bazy (`id`, `num`, `range`, `fov`, kolor, grupa, `perimeterZone`, obszar, kabel, `perim` z ładunkami) → `dz5.cjs legacy`: `__hit = null`. Wariant z localStorage (stan i szablony, w tym `mon_cam_tpl_extra_v1` z ładunkiem) → `dz5.cjs local`: `__hit = null`. |
| K4-1 serwer (`monitoring-state.ts`) | **skuteczna** | Odrzucone są pola nieznane i zagnieżdżone oraz `__proto__` na najwyższym poziomie. Nazwa 300 000 znaków jest przycinana do 200. `"0x10"` daje 16, `"1e400"`, `[90]` i `{}` dają wartości domyślne, a kamera z `lat: [..]` wypada. Ładunki zostają tylko w polach tekstowych (nazwy), a te designer escapuje. Identyfikatory `__proto__`, `constructor` i `toString` przechodzą przez `ID_RE`, ale designer obsługuje je poprawnie (3 kamery, 3 piny, grupy działają). Wyjątek: **D5-2** (`base`). |
| K4-1 oferta HTML (źródła b) | **skuteczna** | Chromium: oferta projektu z ładunkami → `__hit = null`, 0 `<img src=x>` poza skryptem. Prawdziwy projekt „Aluzyjna 25” pod nową CSP: 55 pinów, 6 punktów, 58 warstw, legenda 4 grup. Drobna wada: **D5-3**. |
| Pełna lista ujść HTML w `designer.html` | sprawdzona niezależnie | Przejrzałem 98 wywołań `innerHTML/insertAdjacentHTML/bindTooltip/setTooltipContent/setContent/divIcon`, wszystkie `style=`/`title=` w szablonach, `setAttribute`, `.href/.src`, `document.title`, `URLSearchParams` i modale (`uiModal` używa `textContent`). W kodzie nie ma `eval` ani `new Function`. Worker PDF to stały tekst. Każda wartość z danych przechodzi przez `esc`/`safeColor` albo przez `textContent`/`value`. Nazwa pliku przy imporcie trafia do `input.value` i `textContent` (sprawdzone importem pliku `plan<img …>.png`, bez wykonania). `back` ma whitelistę bez `:`. Tooltipy `data-tip` → `fmtTip` (escapuje). |
| W6 tryb tylko do odczytu, frontend | **skuteczna z jednym wyjątkiem** | Chromium (`dz5.cjs ro`), konto z `view`. Przetestowane: klawisze (k, p, z, c, m, Delete, Backspace, r, Ctrl+Z/Y/S/D/A), 80× Tab+Enter, wpisywanie w selecty, przeciąganie pinezki, upuszczenie pliku, `input[type=file]`, globalne `save()` i `histApply()`, `beforeunload`. Żadne nie wysyła żądania. Wyjątek: przycisk **„← Szansa”** wysyła `PUT /data` (**D5-1**). |
| W6 backend | **skuteczna** | `rv5.mts ro`: konta `handlowy/leady: view`, `technical/projekty: view` i obie naraz. Na projekcie szansy i projekcie technicznym `PUT data/meta`, `POST snapshot/overlay/photo`, `PUT`/`DELETE` planu, wersji, zdjęcia i projektu dają **403**. Wiersze zostają nietknięte. |
| W4-1 `RENEWAL_NEEDS_OFFICE` | **skuteczna** | Opiekun A na własnym obiekcie: z ofertą „wysłaną” przez siebie, bez oferty i z `changes` → 403 `RENEWAL_NEEDS_OFFICE`, obiekt bez zmian. `win-prefill.writeBlock` jest poprawny. |
| W4-1 obejście zmianą `kind` | **brak obejścia** | A zmienia na szansie z podpiętym obiektem `kind` na `rozbudowa` albo `nowy_obiekt` (`PUT /leads` 200), a potem wygrywa z ZDW 150 (obniżka z 400) i 30 kamerami. Wynik: **201, ale powstaje zlecenie** i obiekt zostaje bez zmian. `apply-to-object` z konta A → 403. Biuro bez potwierdzenia → 409 `REDUCTIONS_NEED_CONFIRM` („ZDW 400 → 50”). Zmianę zapisuje dopiero kliknięcie biura, zgodnie z decyzją właściciela. Uprawnień nie da się nadać samemu: `admin.ts` ma `requireAdmin`. |
| W4-1 zakresy (admin, odnowienie) | **skuteczna**, drobne luki typów | Ujemne kwoty, `NaN`, `Infinity`, 1e308, `"abc"`, 0,5 i 121 miesiąca, kamery 1,5/−1/1e9, daty spoza okna i nieprawidłowe, `changes.*` (ujemne, `NaN`, `true`, 2e6, ułamek kamer, 2200/1999, nieznana usługa), łączna kwota poniżej GI i dzierżawa −1 dają **400**. Luki: **D5-4**. |
| W4-1 tryb zlecenia handlowca | **działa** z jednym wyjątkiem | Nowy obiekt → 201 (zlecenie). Rozbudowa bez oferty → 201 („Kamery 8 → 12 (+4)”, „ZDW 400 → 600”), obiekt bez zmian. Rozbudowa z ofertą 650 → 201, `termsLocked`. Wyjątek: **W5-2**. |
| D4-1 | skuteczna | `PUT offer` z nie-tekstem → 400; stare dane → 200 (testy R5 zielone). |
| D4-2 | skuteczna | `script-src 'nonce-…'` bez hosta (`monitoring-offer.ts:243`); oferta działa w Chromium. |
| D4-3 | skuteczna | Limity w `PUT /:id`, `PUT photos/:id`, `PUT overlays/:id` (400) oraz przycięcie w `POST photos/overlays`. `meta` planu ≤ 2000 znaków. `stateBodyLimit` jest wpięty. |
| D4-4 | skuteczna | `assertOwnProjectForDelete` obejmuje wersje, zdjęcia, plany i projekt (testy zielone). |
| D4-5 | skuteczna | Limit 10 próśb na autora na dobę. |
| D4-6 | skuteczna | `PROJECT_NOT_ATTACHABLE`, porównanie `julianday` (oba czasy UTC). |
| D4-7 | skuteczna | Automatyczne zerowanie z etykietą. Pytanie w arkuszu czeka na decyzję właściciela. |
| D4-8 | skuteczna | Notka `win-lines-note`. |

Testy na jednej kopii, kolejno, wszystkie **zielone** (12/12): `test-pipeline-faza3-review` (z sekcją R5), `-faza3`, `-faza2-review`, `-faza2-readiness`, `-faza2-services`, `-faza1`, `-faza0-orders`, `test-lead-order`, `test-leads`, `test-offers`, `test-monitoring-plan-images`, `test-monitoring-object-link`. Praca B5 w toku niczego w nich nie wywróciła.

## Pkt 5: czy R5 coś zepsuł (wierność danych)
- **Serwer:** wszystkie 30 prawdziwych stanów z kopii (projekty i wersje) przechodzi przez `sanitizeProjectState` bez zmian przy porównaniu głębokim, bez kolejności kluczy. Sanitizer jest idempotentny (`rv5.mts fid`). Jedyny realny plan na kopii przechodzi przez `sanitizeOvMeta` bez zmian. Meta z importu obrazu, PDF i DWG ma wyłącznie wartości skalarne, więc nic nie ginie.
- **Designer, wczytanie → `serialize()`:** 30 stanów sprawdziłem na nowym i na HEAD (`dz5.cjs real`, `DESIGNER=designer-head.html`). Różnic względem HEAD jest dwie:
  - `pricePerM: "0" → ""` w 18 stanach, semantycznie to samo (cena 0);
  - **`slack: "0" → "10"`** (**W5-1**). Na kopii żaden projekt nie ma zapasu 0 %, więc pokazałem to na stanie testowym.

  Pozostałe różnice (`fov` przycinany do kąta optyki, domyślna optyka, `group: null`) są takie same na HEAD.
- **Import:** obraz PNG (dialog „Plan z obrazu”, szerokość 120 m) i PDF A4 z tekstem „1:500” (pdf.js z unpkg, dialog skali, „Zastosuj skalę”) dają `POST /overlays` z poprawną meta (`mppImage`, `scaleDenom 500`, `sheetMM [210,297]`). Po ponownym wczytaniu z API oba plany wyświetlają się z informacją „0.300 m/px · skalibrowany” i „≈1:499”. DWG nie było sprawdzane, bo wymaga konwersji na serwerze. W ścieżce R5 zmieniła się tam tylko ucieczka liczb w dialogu, co jest bezpieczne. Kalibrację znam tylko z kodu: zapis przez `persistOverlay` nie zmienił się.
- **Szablony kamer:** lista, edycja, zastosowanie na kamerze i perymetr działają (`dz5.cjs srv`).
- **Oferta projektu:** działa (prawdziwy projekt pod nową CSP).

## WAŻNE

### W5-1. Zapas kabla 0 % zamienia się po wczytaniu w 10 % (regresja R5). ODTWORZONE (Chromium, nowy designer vs HEAD)
- `designer.html:1806` `o.slack=numOr(d.slack,10,0,1000)` zamienia zapisane `"0"` na liczbę `0`, a `loadState` (`designer.html:4478`) robi `el('cableSlack').value=d.slack||10`. Wychodzi 10. Na HEAD `"0"` był stringiem (truthy) i zostawał.
- Skutek: projekt z zapasem 0 % po otwarciu pokazuje i liczy kable z zapasem 10 %. Pierwszy autozapis po dowolnej edycji utrwala 10 % w bazie, a długości i koszty kabli w PDF i ofercie rosną po cichu. Serwer (`monitoring-state.ts:169`) zachowuje `"0"`, więc winny jest tylko klient.
- Poprawka: `el('cableSlack').value=d.slack==null?10:d.slack;` (analogicznie `pricePerM`: `d.pricePerM===''||d.pricePerM==null?'':d.pricePerM`). Do testu R5 (K4-1e) warto dołożyć stan z `slack:"0"` i `pricePerM:"0"` w Chromium.

### W5-2. Rozbudowa handlowca bez oferty: wygrana pada na wartości z SZANSY, mimo poprawnej kwoty w arkuszu (regresja R5). ODTWORZONE
- Kroki: obiekt z ZDW 400 i GI 100, szansa rozbudowy z `estimatedMonthly 1` (handlowiec wpisał przyrost zamiast łącznej kwoty), w arkuszu `monthlyAmount 150` → `POST /win` **400** „Abonament ZDW po zmianie wyszedłby ujemny (−99 zł) … popraw kwoty”. Ta sama szansa z `estimatedMonthly 150` → 201.
- Przyczyna: dla konta bez `objects: edit` `POST /win` zawsze liczy `baseline = winChanges(ctx.object, {...ctx.prefill.values, …})` (prefill bierze kwotę z szansy). R5 dodało w `computeServiceChanges` wyjątek dla ujemnej linii (`lead-readiness.ts:783`), więc baseline rzuca, choć w trybie zlecenia bez oferty (`strict = false`) nie jest w ogóle używany.
- Skutek: handlowiec utyka. Komunikat każe poprawić kwotę, którą już poprawił, a jedyne wyjście to edycja pola w szansie. To kłóci się z kryterium UX właściciela.
- Poprawka (`leads.ts`, blok `if (changes && ctx.object && !canOverrideChanges(user))`): liczyć `baseline` tylko przy `strict` (`mode === "renewal" || !!ctx.offer`), np. `const reference = strict ? winChanges(...prefill...).after : winChanges(ctx.object, values, today).after;`. Do testów dołożyć przypadek „szansa 1 zł, arkusz 150 zł, GI 100 → 201 i zlecenie”.

## DROBNE
- **D5-1. Tryb tylko do odczytu: „← Szansa” wysyła `PUT /data`.** ODTWORZONE: `designer.html:1683`, handler przycisku sprawdza `SERVER&&READY&&!_printing`, ale nie `READONLY`, a `lastSrv` jest pusty, więc żądanie wychodzi zawsze. Backend odpowiada 403, więc danych to nie zmienia, ale przeczy deklaracji „zero żądań zapisu”. Także bez osłony, choć niedostępne dla użytkownika (przyciski ukryte `display:none`; ODTWORZONE tylko programowym `.click()`): `deleteOverlay` (`:3416`), `snapRename` (`:4670`), `snapDelete` (`:4684`) i zapis szablonów (`apiSave/apiDel`). Poprawka: `&&!READONLY` w handlerze „← Szansa” oraz `if(READONLY)return;` na początku tych trzech funkcji (obrona w głąb). Do tego, gdy `/api/auth/me` się nie uda (`me = null`), designer zostaje edytowalny (`init`: `if(me&&!projectCanEdit…)`). Zapisy i tak odrzuci serwer, ale lepiej fail-closed: `if(!me||!projectCanEdit(me,p))`.
- **D5-2. `base: "constructor"` (także `__proto__`, `toString`, `hasOwnProperty`) blokuje otwarcie projektu.** ODTWORZONE (Chromium): 0 wierszy i 0 pinów zamiast 1 (na HEAD to samo, więc to nie regresja, ale sanitizery R5 to przepuszczają). `setBase` (`designer.html:1551`) robi `bases[key].addTo` bez `hasOwnProperty`, więc `loadState` rzuca, a `init` łapie wyjątek. Danych nie traci, bo `READY` nie jest ustawiane i autozapis nie rusza. Handlowiec może tak „zamrozić” projekt technika podpięty do swojej szansy (zapis stanu jest dozwolony, W3-1h). Naprawa przez przywrócenie wersji. Poprawka: `designer.html:1800` `if(hasKey(bases,d.base)||d.base===BASE_NONE)o.base=d.base;`, `setBase`: `if(!hasKey(bases,key)&&key!==BASE_NONE)return;`, a na serwerze (`monitoring-state.ts:160`) whitelista nazw podkładów (albo `^[\w ąćęłńóśźżĄĆĘŁŃÓŚŹŻ-]{1,64}$` bez nazw z prototypu).
- **D5-3. Oferta HTML: kamera bez `az` wywraca mapę oferty.** ODTWORZONE (Chromium): `pageerror: Invalid LatLng object: (NaN, NaN)`, potem brak punktów i obszarów. Serwer celowo nie dopisuje brakującego `az` (`OPTIONAL_CAM_KEYS`), a skrypt oferty liczy `c.az-c.fov/2` (`monitoring-offer.ts:343`). Prawdziwy designer zawsze zapisuje `az`, więc dotyczy to tylko stanów spreparowanych. Poprawka: w skrypcie oferty `num(c.az)`, `num(c.fov)||90`, `num(c.range)` (pomocnik `num` już tam jest) albo per-kamera `try/catch`.
- **D5-4. Rzutowanie typów w wejściach wygranej.** `amountError`/`monthsError` (`term-limits.ts`) używają `Number(v)`. Przez to `true` daje 1, `[500]` daje 500, a `"0x1F4"` daje 500. ODTWORZONE (admin, odnowienie): `contractLengthMonths: true` → **201**, koniec umowy = start + 1 mies.; `monthlyGi: true` → 201, GI 1 zł, ZDW 499. UI wysyła liczby, więc to tylko droga przez API. `changes.*` są już ścisłe (`optNumber` → 400). Poprawka: w `amountError`/`monthsError` przyjmować wyłącznie `typeof v === "number"` albo string pasujący do `/^-?\d+([.,]\d+)?$/`.
- **D5-5. `?id=` designera bez walidacji.** `PROJECT_ID = …get('id')` (`designer.html:1492`) trafia do ścieżek `fetch` (`'/api/monitoring/'+PROJECT_ID+'/data'`), więc `?id=../leads/5%3F` kieruje GET i autozapis `PUT` (ciało = stan designera) do innej trasy API tego samego originu. Nie znalazłem trasy, która przyjęłaby klucze stanu (`center`, `cameras`, `info`…), więc ryzyko jest teoretyczne. Poprawka: `const PROJECT_ID=/^\d+$/.test(q)?q:null`.
- **D5-6. Uwaga do raportu R5, bez błędu w kodzie.** Raport twierdzi, że „`save()`, `serverSave`, `persistOverlay`, `createOverlayRecord`, `histApply`, `snapSave` i `snapRestore` nic nie wysyłają”. To prawda, ale lista nie jest pełna (patrz D5-1).

## Nie sprawdzone / poza zakresem
- Import DWG end-to-end (wymaga konwersji na serwerze) i kalibracja 2-punktowa w przeglądarce. Tu tylko kod.
- `tsc` i `eslint` nie były uruchamiane w tej rundzie (deklarowane przez R5 jako czyste).
