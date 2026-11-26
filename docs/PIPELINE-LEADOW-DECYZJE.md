# Pipeline leadów — decyzje właściciela (2026-11-26)

Analizy: `docs/PIPELINE-LEADOW-ANALIZA-A.md` (stan pipeline'u), `docs/PIPELINE-LEADOW-ANALIZA-B.md` (projekt → oferta → zlecenie).

## Cel
- Pipeline leadów jest podstawą dla projektu, oferty i zlecenia.
- Z każdym etapem rośnie lista pól obowiązkowych; dane raz wpisane w szansie mają być już uzupełnione w projekcie/ofercie/zleceniu.
- Ma być łatwo, przyjaźnie i intuicyjnie dla handlowca.
- Projekt jest opcjonalny i dostępny dopiero, gdy jest adres oraz dane firmy i obiektu.
- Docelowo: oferta uzupełnia się częściowo z planu (projektu), zlecenie z oferty.

## Ustalone
- Na produkcji nie ma danych szans → brak migracji starych rekordów, nowe pola obowiązkowe wchodzą od razu twardo, bez wyjątków.
- Umowa: docelowo też w łańcuchu, ale NIE teraz (poza zakresem tego etapu).
- Protokół z wizji: nie jest i nie będzie obowiązkowym elementem układanki (nie robić z niego bramki ani wymaganego źródła danych).

- Projekt może zrobić i handlowiec sam, i technik na jego prośbę (oba warianty).
- Oferta może powstać bez projektu (z samych danych szansy).
- Jedna szansa = JEDEN obiekt (na razie; kilka obiektów odłożone), ale może mieć kilka ofert (warianty).
- Braki pól: TWARDA blokada zmiany etapu + pokazanie na czerwono, co trzeba uzupełnić.
- Szanse z brakami (starsze/niekompletne): uzupełniać — bez zwolnień; braki do uzupełnienia przy najbliższej edycji/zmianie etapu.

- **Klient tylko po NIP-ie.** Osób prywatnych (bez NIP-u) nie obsługujemy — opcja „Osoba prywatna” w dialogu szansy i `privatePerson` w API do usunięcia; kartoteka kontrahentów bez zmian (NIP NOT NULL).
- **Szansa może wskazać obiekt już istniejący w kartotece** (np. rozbudowa u obecnego klienta) — wtedy konwersja/zlecenie NIE zakładają nowego obiektu.
- **Łatwość obsługi (UX) jest kryterium nadrzędnym** (właściciel, powtórzone 2026-11-26): każda bramka i każde nowe pole musi być ocenione pod kątem liczby kliknięć, pracy na telefonie i tego, czy handlowiec nie utknie. Rozwiązanie poprawne w danych, ale uciążliwe = do poprawy.

- Katalogi (cennik sprzedaży, pakiety, usługi) uzupełnia **dział techniczny**.
- `kd` w ofercie = **kontrola dostępu**.
- Nazwa etapu „Wizja” zostaje.
- Tabela etapów z planu v2 zaakceptowana.

- **OFI i grupa interwencyjna to dwie RÓŻNE usługi** — w szansie osobne chipy; mapowanie „ochrona → ofi” (obiekt) i „ochrona → interventionGroup” (zlecenie) do rozdzielenia.
- **Kontrola dostępu (`kd`) i wideoweryfikacja** — dodać jako nowe usługi obiektu (i szansy/zlecenia), jeden wspólny słownik usług.
- Pipeline ma obsługiwać także szanse i oferty dla ISTNIEJĄCYCH klientów i obiektów (analiza: `docs/PIPELINE-LEADOW-ANALIZA-D1.md`, `-D2.md`).

- **Po wygranej tworzymy zlecenie** (właściciel, 2026-11-26) — także dla istniejących klientów/obiektów. Zlecenie jest następstwem wygranej, nie osobną, równoległą drogą; oferta zaakceptowana nie zakłada zlecenia po cichu.

- **Opiekun istniejącego klienta = handlowiec oryginalny** (ten, który klienta pozyskał/prowadził); na klienta „niczyjego” szansę może założyć **każdy** handlowiec.
- **Odnowienie / zmiana warunków NIE tworzy zlecenia** — wygrana kończy się zmianą warunków na obiekcie (wyjątek od „po wygranej tworzymy zlecenie”, które dotyczy nowego obiektu i rozbudowy).
- **Rozbudowa: w szansie/ofercie podaje się stan docelowy** — nowa łączna kwota abonamentu i łączna liczba kamer; przyrost („+4”) system wylicza sam i zapisuje jako osobny okres usługi.
- **Zmiany trafiają do kartoteki obiektu jawnym kliknięciem** „Wprowadź do kartoteki” na zleceniu (nie automatycznie przy zapisie).
- **Kontrolę dostępu i wideoweryfikację obsługuje CMA.** **Grupa interwencyjna liczona niezależnie** — osobna linia abonamentu, nie wliczana w inne usługi.
- **Opiekunów istniejących klientów na razie brak — będą przypisani RĘCZNIE** (admin/kierownik w kartotece); do tego czasu klient jest „niczyj” i szansę może założyć każdy handlowiec. Bez importu i automatycznego wypełniania.

## Otwarte (czekają na właściciela)
1. Agencje (GLOK, NOW-BUD): kto jest klientem szansy przy ich obiektach — agencja (płatnik w kartotece) czy firma na obiekcie? Właściciel: „nie wiem” (2026-11-26). Do czasu decyzji: klient szansy = kontrahent-płatnik obiektu z kartoteki, bez specjalnej obsługi agencji.
Pytania szczegółowe: `ADWERSARZ-2` (12), `ANALIZA-D1` §7, `ANALIZA-D2`.
