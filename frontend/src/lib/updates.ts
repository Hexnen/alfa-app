// Najnowsze pierwsze. Utrzymywane przez skill /commit.

import { UPDATES_2026 } from "./updates.2026";

/** Rodzaj wpisu — decyduje o ikonie i kolorze na stronie „Co nowego”. */
export type UpdateType = "feat" | "fix" | "tweak" | "style";

/**
 * Moduł aplikacji, którego dotyczy wpis — odpowiada sekcjom menu bocznego.
 * `ogolne` to zmiany przekrojowe (logowanie, menu, panel admina, wydajność).
 */
export type UpdateModule =
  | "ogolne"
  | "analityka"
  | "kadry"
  | "cma"
  | "handlowy"
  | "techniczny"
  | "ofi"
  // Panel technika (`/technik`) ma własny numer wersji i własną stronę
  // „Co nowego”, więc jego wpisy żyją w `UPDATES_TECHNIK`, a nie w historii
  // CRM-a — ale moduł jest wspólny, żeby filtr na `/co-nowego` mógł je pokazać.
  | "technik";

/** Etykiety modułów pokazywane przy wpisach i w filtrze. */
export const MODULE_LABELS: Record<UpdateModule, string> = {
  ogolne: "Ogólne",
  analityka: "Analityka",
  kadry: "Kadry",
  cma: "CMA",
  handlowy: "Handlowy",
  techniczny: "Techniczny",
  ofi: "OFI",
  technik: "Panel technika",
};

/** Pojedynczy punkt na liście zmian jednej wersji. */
export interface UpdateEntry {
  text: string;
  type: UpdateType;
  module: UpdateModule;
}

/** Jedna karta na stronie „Co nowego”. */
export interface VersionUpdate {
  /**
   * Wersja aplikacji, np. `'1.2.0'`, albo zakres z półpauzą (`'1.2.0–1.2.3'`),
   * gdy kilka wydań tego samego dnia trafiło do jednej karty. Brak wersji =
   * wpis historyczny sprzed wprowadzenia wersjonowania.
   */
  version?: string;
  /** Data wydania w formacie `YYYY-MM-DD`. */
  date: string;
  /** Tytuł karty — tylko dla kamieni milowych. */
  title?: string;
  entries: UpdateEntry[];
}

/**
 * Wpisy dopisywane na bieżąco przez `/commit` (najnowsze pierwsze). Historia
 * zamknięta leży w plikach rocznych `updates.YYYY.ts` — gdy ta lista urośnie
 * albo zmieni się rok, przenosi się ją na górę pliku bieżącego roku.
 */
export const UPDATES_CURRENT: VersionUpdate[] = [
  {
    version: "1.31.0–1.31.2",
    date: "2026-12-18",
    entries: [
      {
        text: "Oferta ma osobne pole „Uwagi dla klienta”: widać je na wydruku i w linku dla klienta, a w treści można używać pogrubienia i list",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Dotychczasowe uwagi w ofercie nazywają się teraz „Uwagi wewnętrzne” i, jak dotąd, nie trafiają do klienta",
        type: "tweak",
        module: "techniczny",
      },
      {
        text: "Uwagi dla klienta edytuje się od razu w docelowym wyglądzie: pasek formatowania i skróty Ctrl+B oraz Ctrl+I działają na tekście, który wygląda tak jak na ofercie, bez wpisywania znaczników i bez osobnego podglądu",
        type: "tweak",
        module: "techniczny",
      },
    ],
  },
  {
    version: "1.29.0–1.30.0",
    date: "2026-12-07",
    title: "Kalendarz: tablica wg technika i Twoje wydarzenia",
    entries: [
      {
        text: "Do notatek obiektu można dołączać zdjęcia i pliki, także wklejając zrzut przez Ctrl+V; notatka skopiowana z kalendarza zabiera załączniki ze sobą",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Na karcie szansy pliki trafiają do „Ustaleń”, do ofert z V-Tools i do notatek. PDF oferty wkleja się wprost ze schowka, zamiast odkładać go gdzieś na dysku",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Wizja w kalendarzu handlowym od razu przypisuje zakładającego ją handlowca",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "PDF umowy wkleja się przez Ctrl+V albo przeciąga na formularz",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Link do aplikacji i do wydarzenia wklejony w komunikator pokazuje logo, opis i rodzaj, termin oraz miejscowość zlecenia, bez danych klienta",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Panel technika: link do zlecenia ma w karcie przeglądarki rodzaj i termin prac",
        type: "feat",
        module: "technik",
      },
      {
        text: "Tablica wg technika i wg typu to jeden rząd kolumn przewijany w bok, z nieprzypisanymi na początku, zamiast ściany zawiniętych kart",
        type: "tweak",
        module: "techniczny",
      },
      {
        text: "Tablicę w kalendarzu można ułożyć według techników, od najbardziej zajętego; przeciągnięcie karty do innej kolumny zmienia przypisanie",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Twoje wydarzenia mają gwiazdkę w rogu kafelka, a filtr „Tylko moje” zostawia w kalendarzu wyłącznie je",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Wizja i biuro od razu przypisują technika, który zakłada wydarzenie, zamiast wybierać siebie z listy",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Zrzut ekranu wkleja się przez Ctrl+V do notatki wydarzenia, grup interwencyjnych, draftów umów, oferty monitoringu i magazynu",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Panel technika: zdjęcie do notatki można wkleić ze schowka",
        type: "feat",
        module: "technik",
      },
    ],
  },
  {
    version: "1.28.0",
    date: "2026-12-04",
    title: "Kalendarz: filtry pod jednym przyciskiem",
    entries: [
      {
        text: "W kalendarzu technicznym i handlowym filtry są pod jednym przyciskiem, a pod paskiem widać tylko te faktycznie ustawione, każdy do zdjęcia jednym kliknięciem",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Nowy filtr „Utworzył” pokazuje wydarzenia dodane przez wybrane osoby, a autora widać też w dymku wydarzenia, bez otwierania go",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Aktywność, subskrypcja kalendarza i legenda są w menu pod trzema kropkami, a pasek kalendarza ma stały, uporządkowany układ",
        type: "tweak",
        module: "ogolne",
      },
    ],
  },
  {
    version: "1.26.3–1.27.1",
    date: "2026-11-30",
    title: "Powiadomienia o zleceniach i formularz dla klienta",
    entries: [
      {
        text: "Kwota wdrożenia ma w zleceniu własne pole, zamiast ginąć w uwagach",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Zlecenie bez abonamentu wymaga zaznaczenia „sam montaż”, więc nie wyjdzie przez pomyłkę z pustym abonamentem",
        type: "tweak",
        module: "kadry",
      },
      {
        text: "W pakietach i ofertach rozliczenie wynika z rodzaju pozycji: sprzęt i robocizna jednorazowo, abonament miesięcznie",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Każde nowe zlecenie może przychodzić mailem na jedną wskazaną skrzynkę, bez zaglądania na listę zleceń",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Ustawienia poczty są ułożone po kolei, z testowym zleceniem do sprawdzenia, jak wygląda mail",
        type: "tweak",
        module: "ogolne",
      },
      {
        text: "Formularz zlecenia dla klienta pyta tylko o to, co klient wie; kwoty uzupełnia biuro",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Zapis kwoty typu „1.500” prosi o doprecyzowanie w całej aplikacji, zamiast po cichu zapisać 1,50 zł",
        type: "fix",
        module: "ogolne",
      },
      {
        text: "Kwoty z przecinkiem w ankiecie zlecenia zapisują się poprawnie, a zapis „1.500” prosi o doprecyzowanie, zamiast po cichu zmieniać kwotę",
        type: "fix",
        module: "kadry",
      },
      {
        text: "Zlecenie wysłane formularzem z szansy od razu zamyka ją jako wygraną, bez osobnego klikania na karcie",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Ankieta zlecenia pokazuje błędy przy polach i podsumowanie przed wysłaniem",
        type: "tweak",
        module: "kadry",
      },
      {
        text: "„Nowa oferta” nie zużywa numeru, dopóki nic w niej nie wpiszesz, a sprawdzoną cenę w magazynie potwierdza się jednym kliknięciem",
        type: "fix",
        module: "techniczny",
      },
    ],
  },
  {
    version: "1.26.1–1.26.2",
    date: "2026-11-28",
    title: "Karta szansy w nowym układzie",
    entries: [
      {
        text: "Karta szansy pokazuje od razu kwoty, etap, następny krok i jedną główną akcję, zamiast kazać przewijać po to, co najważniejsze",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Ofertę z V-Tools można dopisać do szansy po numerze i kwotach; w lejku liczy się jak oferta z CRM",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Dane klienta na szansie uzupełnia się z NIP-u jednym przyciskiem, a przy kliencie widać status w wykazie VAT",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Lista projektów monitoringu pokazuje, kto projekt utworzył i kto ostatnio edytował, z filtrem po osobie",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Jedna oferta daje jedno zlecenie: po wysłaniu nowej wersji stara jest oznaczona jako zastąpiona i nie da się jej już zaakceptować",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Pola liczbowe w ofertach poprawnie przyjmują zapis z przecinkiem, np. 1,5",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Pozycja ręczna w ofercie ma własny koszt, więc marża całej oferty nie znika po jej dodaniu",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Startowy katalog towarów, usług i pakietów zakłada się z panelu administratora, zamiast wpisywać kilkadziesiąt pozycji ręcznie",
        type: "feat",
        module: "ogolne",
      },
    ],
  },
  {
    version: "1.26.0",
    date: "2026-11-27",
    title: "Zlecenia na istniejącym obiekcie i wspólna praca w designerze",
    entries: [
      {
        text: "Formularz zlecenia przyjmuje też rozszerzenie usługi na obiekcie z kartoteki, zamiast zakładać ten sam obiekt drugi raz",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Nad jednym projektem monitoringu mogą pracować dwie osoby naraz: zmiany w różnych elementach łączą się same, a pytanie pojawia się tylko przy tym samym elemencie",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Do etapu „Kontakt” wystarczy telefon albo e-mail, a do wizji lokalnej pinezka albo adres obiektu",
        type: "tweak",
        module: "handlowy",
      },
      {
        text: "Zlecenie na istniejącym obiekcie pokazuje zestawienie „było → będzie” z kwotami GI i OFI jeszcze przed zapisem",
        type: "fix",
        module: "kadry",
      },
    ],
  },
  {
    version: "1.25.0–1.25.1",
    date: "2026-11-26",
    title: "Lejek sprzedaży: od szansy do zlecenia",
    entries: [
      {
        text: "Karta szansy pokazuje, czego brakuje do następnego etapu, i pozwala uzupełnić to na miejscu, zamiast szukać pól w pełnym formularzu",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Ofertę robi się wprost z karty szansy, a wygrana od razu zakłada zlecenie wypełnione danymi z oferty i szansy",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Szansę można założyć na istniejący obiekt: rozbudowa pokazuje zestawienie „było → będzie”, a zmianę warunków zatwierdza biuro",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Projekt monitoringu zakłada się z karty szansy albo zleca technikowi jednym kliknięciem",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Plan do projektu można wczytać z pliku JPG lub PNG i ustawić mu skalę, bez przerabiania go na PDF",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Usługi mają jedną wspólną listę: OFI i grupa interwencyjna są osobno, doszły kontrola dostępu i wideoweryfikacja",
        type: "tweak",
        module: "ogolne",
      },
      {
        text: "Designer ponawia nieudany zapis projektu i pokazuje, że zmiany jeszcze nie są zapisane, zamiast gubić je po odświeżeniu strony",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Gdy dwie osoby pracują nad tym samym projektem, designer pyta, czyją wersję zostawić, i odkłada drugą w „Wersjach”",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Kwota z oferty od razu zasila wartość szansy i lejek, bez przepisywania jej ręcznie na karcie szansy",
        type: "fix",
        module: "handlowy",
      },
      {
        text: "Edytor oferty na telefonie pokazuje nazwy i ceny pozycji, a przy rozbudowie długość umowy ustawia się wprost w arkuszu wygranej",
        type: "fix",
        module: "handlowy",
      },
      {
        text: "Zlecenie wprowadzane do kartoteki bierze aktualne dane zlecenia, a „Wygrane” przy rozbudowie liczą różnicę abonamentu",
        type: "fix",
        module: "kadry",
      },
    ],
  },
  {
    version: "1.24.0–1.24.2",
    date: "2026-11-04",
    title: "Technicy: obszar działania i mapa",
    entries: [
      {
        text: "Technik ma bazę (miasto albo pinezkę) i zakres województw zaznaczany na mapce, zamiast trzymania tego w głowie koordynatora",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Nowa zakładka „Mapa techników” pokazuje, kto obsługuje które województwo i skąd wyjeżdża",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "W wydarzeniu lista techników zawęża się do tych w zasięgu obiektu, z czasem dojazdu i zakładkami Wew/Zew; panel „Więcej…” ma mapę, listę i dane obok siebie",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "W ustawieniach technika przycisk „Cała Polska” zaznacza wszystkie województwa jednym kliknięciem, zamiast klikania w każde z osobna",
        type: "tweak",
        module: "techniczny",
      },
      {
        text: "Obiekty i bazy w portach oraz tuż przy granicy dostają właściwe województwo, zamiast zostawać bez zasięgu",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Archiwalny technik nie wraca na listę po zapisaniu zmian",
        type: "fix",
        module: "techniczny",
      },
    ],
  },
  {
    version: "1.23.0",
    date: "2026-11-04",
    title: "Handlowy: każdy widzi swoje",
    entries: [
      {
        text: "Każdy handlowiec widzi tylko swoje szanse, kontakty, wydarzenia i oferty, a kierownik z dodatkowym uprawnieniem widzi cały zespół",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Nową szansę zakłada się po NIP-ie, a program od razu pokazuje, czy klient jest już w kartotece i kto go prowadzi",
        type: "feat",
        module: "handlowy",
      },
      {
        text: "Rodzaj obiektu i pinezka są wymagane od etapu wizji, zamiast uzupełniania ich po fakcie",
        type: "tweak",
        module: "handlowy",
      },
      {
        text: "Pole „Szansa (%)” zniknęło, a prognoza liczy się z etapu szansy",
        type: "tweak",
        module: "handlowy",
      },
      {
        text: "Formularze i karty Handlowego mieszczą się na ekranie telefonu, bez przewijania na boki",
        type: "fix",
        module: "handlowy",
      },
    ],
  },
  {
    version: "1.21.0–1.22.2",
    date: "2026-11-02",
    title: "Prace serwisowe i kopia bazy",
    entries: [
      {
        text: "Administrator może zablokować aplikację na czas aktualizacji, a pozostali użytkownicy zobaczą komunikat o pracach serwisowych zamiast błędów",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Kopię bazy można pobrać i przywrócić z poziomu administracji, a przed każdym przywróceniem aplikacja sama robi kopię zapasową",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Karta obiektu pokazuje dane z Safestara, w tym ID, urządzenia, grupy i pełny opis, a osoby upoważnione z hasłami widzą tylko osoby z uprawnieniem",
        type: "feat",
        module: "cma",
      },
      {
        text: "Usprawnienia pod maską",
        type: "tweak",
        module: "ogolne",
      },
    ],
  },
  {
    version: "1.19.1–1.20.2",
    date: "2026-10-20",
    entries: [
      {
        text: "Numery telefonów i linki do map w notatkach ze zlecenia otwierają się jednym dotknięciem, jako duże kafelki, zamiast przepisywać numer albo kopiować adres do mapy",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Link do wydarzenia ma dwa niezależne przełączniki: jeden pozwala odbiorcy dodawać i edytować własne notatki oraz rozpoczynać i kończyć pracę, drugi pokazuje mu notatki pozostałych osób",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Wydarzenie z kalendarza technicznego można udostępnić linkiem technikowi albo gościowi: otwiera zlecenie bez logowania, dodaje własne notatki oraz rozpoczyna i kończy pracę",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Uprawnienie linku włącza się przełącznikiem przy każdym linku, a w historii wydarzenia widać, kto jaki link dostał",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Panel technika: zlecenie otwarte z linku wygląda tak samo jak w panelu",
        type: "feat",
        module: "technik",
      },
      {
        text: "Kalendarz: osoby z wąskim dostępem widzą obiekty i techników (handlowców) do przypisania, zamiast pustych list",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Zlecenia, umowy, oferty i cennik działają także bez dostępu do pełnych kartotek: wybór klienta, obiektu i towaru nie kończy się pustą listą",
        type: "fix",
        module: "ogolne",
      },
      {
        text: "Kadry: wynagrodzenia można edytować bez dostępu do godzin, a jedna niedostępna lista nie blokuje reszty zakładek",
        type: "fix",
        module: "kadry",
      },
      {
        text: "Dziennik aktywności w kalendarzu pokazuje tylko wydarzenia z działów, które oglądasz, bez wypłat i ofert; koszty ofert przy szansie widać tylko z uprawnieniem do kosztów",
        type: "fix",
        module: "ogolne",
      },
    ],
  },
  {
    version: "1.19.0",
    date: "2026-10-15",
    title: "CMA: raporty z podjazdów",
    entries: [
      {
        text: "Raporty z podjazdów trafiają z maila do zakładki Podjazdy w CMA, z osobnym raportem dla każdego podjazdu, zamiast przeglądania arkusza z dziennikiem zdarzeń",
        type: "feat",
        module: "cma",
      },
      {
        text: "Raport podjazdu otwiera się z boku listy i można przeskakiwać między podjazdami strzałkami, bez zamykania okna po każdym",
        type: "feat",
        module: "cma",
      },
      {
        text: "W ustawieniach poczty jest osobna karta dla raportów z podjazdów: wybór folderu z listy i podgląd pasujących maili przed importem",
        type: "feat",
        module: "cma",
      },
    ],
  },
  {
    version: "1.17.0–1.18.0",
    date: "2026-09-19",
    title: "Kadry: miesiąc prowadzony od godzin do wypłat",
    entries: [
      {
        text: "Kwoty od księgowości wpisuje się prosto w tabeli wynagrodzeń albo wkleja z arkusza, zamiast otwierać okno dla każdej ze stu kilkudziesięciu umów",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Godziny nowego miesiąca pokazują poprzedni miesiąc obok pustego pola, da się je skopiować lub wkleić z grafiku, a wiersze z podejrzaną liczbą godzin dostają ostrzeżenie",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Wynagrodzenia mają listy „Godzinowe” i „Stałe”, widok po osobach z rozbiciem na spółki, porównanie z poprzednim miesiącem i listę największych zmian przed zamknięciem",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Miesiąc można zamknąć: po zamknięciu nikt nie zmieni godzin ani kwot, a ponowne otwarcie wymaga podania powodu",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Zmiany innych osób widać w Kadrach od razu, a wejście w edycję rezerwuje listę na 15 minut; kto trafi na zajętą, może poprosić o zwolnienie",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Każda zmiana w Kadrach trafia do historii: kto, kiedy, co było i co jest, z podglądem przy każdym wpisie i pracowniku",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Działy CMA, OFI, Handlowy i Techniczny dostały własną zakładkę „Godziny” tylko ze swoimi ludźmi; obiekty rozlicza dział OFI, a działy mają kolory",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Normy miesięczne liczą się z Kodeksu pracy i listy świąt, do której można dopisać nowe święto",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Umowy mają okres obowiązywania, zmianę warunków od wybranego dnia i przypomnienie o kończących się",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Nowe wydruki: lista wypłat gotówkowych z miejscem na podpis i lista przelewów z plikiem dla banku; wszystkie kwoty opisane jako netto",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Tabele Kadr wyglądają jak kalendarz: pełne nazwy kolumn, ikony akcji po najechaniu, legenda pod znakiem zapytania i nowa kolejność zakładek",
        type: "style",
        module: "kadry",
      },
      {
        text: "Przy zdjęciu w notatce wydarzenia jest przycisk „i”: kiedy i gdzie zdjęcie zrobiono, jak daleko od obiektu, jakim urządzeniem i w jakiej rozdzielczości, bez dopytywania technika",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Panel technika: zdjęcia w notatkach zapamiętują datę i miejsce wykonania",
        type: "feat",
        module: "technik",
      },
    ],
  },
  {
    version: "1.16.0",
    date: "2026-09-18",
    entries: [
      {
        text: "Panel technika: do notatki zlecenia można dodać zdjęcia z galerii telefonu, nie tylko prosto z aparatu",
        type: "feat",
        module: "technik",
      },
    ],
  },
  {
    version: "1.11.0–1.15.0",
    date: "2026-09-15",
    entries: [
      {
        text: "Panel technika: nowa Historia w „Więcej” ze wszystkimi przeszłymi zleceniami technika",
        type: "feat",
        module: "technik",
      },
      {
        text: "Panel technika: na tablet trafiają wszystkie typy wydarzeń przypisane technikowi, nie tylko te z protokołem",
        type: "feat",
        module: "technik",
      },
      {
        text: "Kalendarz na telefonie: pasek narzędzi zajmuje piątą część ekranu zamiast prawie połowy, widok wybiera się z listy, a datę z kalendarzyka po tapnięciu w tytuł",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Nakładające się wydarzenia w tygodniu i dniu są czytelne („+N” zamiast wąskich pasków), miesiąc pokazuje kolorowe paski z listą dnia po tapnięciu, a przytrzymanie kafelka otwiera menu z „Przenieś…”, bez przeciągania",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Nowy rodzaj wydarzenia „Nagranie”; wybór typu to dziewięć kafelków w trzech rzędach",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Dymek z informacją o wydarzeniu pojawia się obok kafelka albo pod nim, zamiast zasłaniać to, co wyżej",
        type: "tweak",
        module: "techniczny",
      },
      {
        text: "Wydarzenie, które technik właśnie realizuje, świeci w kalendarzu złotą pulsującą poświatą, aż do zakończenia",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Panel technika: zmiany z kalendarza pojawiają się na tablecie od razu, bez odświeżania",
        type: "feat",
        module: "technik",
      },
      {
        text: "Aplikacja ładuje tylko tę część, której używasz: pierwsze otwarcie i każda sekcja startują szybciej, a panel technika ściąga pięć razy mniej",
        type: "tweak",
        module: "ogolne",
      },
      {
        text: "Szary tekst pomocniczy jest ciemniejszy i czytelniejszy w całej aplikacji",
        type: "fix",
        module: "ogolne",
      },
      {
        text: "Kalendarz dociera zmiany zrobione w chwili, gdy połączenie na żywo było zerwane, bez odświeżania strony",
        type: "fix",
        module: "techniczny",
      },
    ],
  },
  {
    version: "1.6.0–1.10.0",
    date: "2026-09-14",
    title: "Panel technika",
    entries: [
      {
        text: "Panel technika: technicy i podwykonawcy logują się na tablecie, widzą swoje zlecenia, rozpoczynają je, kończą i podpisują protokół u klienta",
        type: "feat",
        module: "technik",
      },
      {
        text: "Konta mają nową rolę technik, a pracownikom biura można włączyć panel technika w ustawieniach konta",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Protokół wypełniony przez technika zostawia w wydarzeniu notatkę z czynnościami, urządzeniami i stanem podpisu, z odnośnikiem do protokołu",
        type: "feat",
        module: "techniczny",
      },
      {
        text: "Strona Co nowego ma osobną zakładkę z historią zmian panelu technika",
        type: "tweak",
        module: "ogolne",
      },
      {
        text: "Panel technika: instalacja na ekranie tabletu, powiadomienia o zleceniach, pogoda i dojazd z biura",
        type: "feat",
        module: "technik",
      },
      {
        text: "Panel technika: liczniki zleceń na dolnym pasku, żółte przy zmianach z biura",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Panel technika: zdjęcia z aparatu jako notatki zlecenia (widoczne też w kalendarzu) i protokół w czterech krokach",
        type: "feat",
        module: "technik",
      },
      {
        text: "Panel technika: mapa zleceń, nowy ekran zlecenia i poprawki po pierwszej fali testów",
        type: "feat",
        module: "technik",
      },
      {
        text: "Zmiana roli konta przy błędzie zapisu nie degraduje już administratora",
        type: "fix",
        module: "ogolne",
      },
      {
        text: "Protokół podpisuje się tylko na wersji, którą widać na ekranie, a usunięty protokół nie oddaje numeru",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Panel technika: poprawki po drugiej fali testów, „Wznów” po omyłkowym zakończeniu, lista kontaktów do zlecenia",
        type: "fix",
        module: "technik",
      },
      {
        text: "Dopisek biura w notatce protokołu nie ginie już przy zapisie z tabletu, a puste „Wykonane czynności” nie dostają tytułu zlecenia",
        type: "fix",
        module: "techniczny",
      },
      {
        text: "Aplikacja ładuje się szybciej po aktualizacji: niezmienione pliki nie są pobierane ponownie",
        type: "tweak",
        module: "ogolne",
      },
    ],
  },
  {
    version: "1.5.0",
    date: "2026-09-14",
    entries: [
      {
        text: "Umowę spoza generatora (skan podpisanej, umowa od klienta) dodaje się jako PDF do draftów i przenosi do rejestru, zamiast trzymać ją na dysku sieciowym",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Wpis w rejestrze umów ma własny dokument z podpisami, niezależnie od wersji z generatora",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Umowa powierzenia danych (RODO) ma osobny szablon i własną serię numerów, więc nie zabiera numerów umowom ZDW",
        type: "feat",
        module: "kadry",
      },
      {
        text: "Projekt CCTV można podpiąć pod obiekt z kartoteki, a karta obiektu pokazuje jego projekty",
        type: "feat",
        module: "techniczny",
      },
    ],
  },
  {
    version: "1.2.0–1.4.0",
    date: "2026-09-10",
    title: "Co nowego w aplikacji",
    entries: [
      {
        text: "Link do Google Maps w notatce pokazuje małą mapkę z pinezką i nazwą miejsca, z przyciskami do otwarcia w Mapach i nawigacji",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Pod mapką od razu widać kilometry i czas dojazdu od biura i od obiektu, bez sprawdzania trasy osobno",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Notatki zajmują całą szerokość karty, a przyciski akcji mają lekkie tło",
        type: "tweak",
        module: "ogolne",
      },
      {
        text: "Karta obiektu pokazuje mapkę pod linkiem do Google Maps",
        type: "tweak",
        module: "kadry",
      },
      {
        text: "Na węższych ekranach panel wydarzenia w kalendarzu wsuwa się z boku, a przy niezapisanych zmianach aplikacja pyta przed podmianą wydarzenia",
        type: "tweak",
        module: "ogolne",
      },
      {
        text: "Mail z Outlooka można upuścić prosto na dzień albo godzinę w kalendarzu, a wydarzenie powstaje z tematem w tytule i treścią maila jako notatką, zamiast przeklejania tego ręcznie",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Notatka z maila pokazuje nadawcę, odbiorców, datę i załączniki, obrazki z maila widać po najechaniu, a obiekt podpowiada się sam po adresach kontaktów",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Linki w notatkach i opisach są klikalne i mają podgląd strony z ikoną i tytułem",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Notatki lepiej się czytają: listy, pogrubienia i cytaty, a w mailach cytowana historia jest zwinięta",
        type: "tweak",
        module: "ogolne",
      },
      {
        text: "W zwiniętym menu bocznym miniaturka konta otwiera menu użytkownika",
        type: "tweak",
        module: "ogolne",
      },
      {
        text: "Nowa strona „Co nowego” z historią zmian od początku aplikacji, z filtrem po module i typie zmiany",
        type: "feat",
        module: "ogolne",
      },
      {
        text: "Numer wersji w prawym dolnym rogu prowadzi wprost do listy zmian, bez pytania w firmie, co weszło z ostatnią aktualizacją",
        type: "feat",
        module: "ogolne",
      },
    ],
  },
];

/** Pełna historia zmian — najnowsze pierwsze. */
export const UPDATES: VersionUpdate[] = [...UPDATES_CURRENT, ...UPDATES_2026];

/**
 * HISTORIA PANELU TECHNIKA — osobna lista i osobne numery wersji
 * (`TECHNIK_VERSION`), bo panel wydaje się niezależnie od CRM-a, a jego
 * changelog czyta ktoś inny: technik w aucie, nie biuro. Stąd też inny język
 * wpisów — co się zmienia w robocie, bez nazw modułów i ekranów.
 */
export const UPDATES_TECHNIK: VersionUpdate[] = [
  {
    version: "1.12.0–1.13.0",
    date: "2026-12-07",
    entries: [
      {
        text: "Link do zlecenia otwarty z wiadomości ma w karcie przeglądarki rodzaj i termin prac, a w komunikatorze pokazuje się z logo i krótkim opisem",
        type: "feat",
        module: "technik",
      },
      {
        text: "Zdjęcie lub zrzut ekranu wkleja się do notatki przez Ctrl+V, bez zapisywania go najpierw w galerii",
        type: "feat",
        module: "technik",
      },
    ],
  },
  {
    version: "1.11.0–1.11.2",
    date: "2026-10-20",
    entries: [
      {
        text: "Numer telefonu i link do mapy wpisane w notatce są kafelkami: dzwonisz albo nawigujesz jednym dotknięciem, bez przepisywania",
        type: "feat",
        module: "technik",
      },
      {
        text: "Na zleceniu otwartym z linku widać notatki innych osób razem z podpisami, a edytować możesz tylko swoje",
        type: "feat",
        module: "technik",
      },
      {
        text: "Notatki i przyciski Rozpocznij/Zakończ działają tak samo na zleceniu, które biuro wysłało Ci linkiem, także bez logowania",
        type: "feat",
        module: "technik",
      },
    ],
  },
  {
    version: "1.10.0",
    date: "2026-09-19",
    entries: [
      {
        text: "Zdjęcie dodane z galerii zachowuje prawdziwą datę i miejsce wykonania, więc biuro widzi, że powstało na obiekcie, nawet gdy wysyłasz je wieczorem",
        type: "feat",
        module: "technik",
      },
      {
        text: "Pod „i” przy zdjęciu sprawdzisz datę, miejsce i odległość od obiektu",
        type: "feat",
        module: "technik",
      },
    ],
  },
  {
    version: "1.9.0",
    date: "2026-09-18",
    entries: [
      {
        text: "Obok „Aparat” jest „Galeria”: zdjęcia zrobione wcześniej dodajesz do notatki po kilka naraz, zamiast fotografować wszystko drugi raz",
        type: "feat",
        module: "technik",
      },
      {
        text: "Przy zdjęciu z galerii widać, kiedy zostało zrobione",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Gdy telefon poda format, którego nie da się dodać, albo film zamiast zdjęcia, dostajesz jasny komunikat, a wybrane zdjęcia zostają na ekranie",
        type: "fix",
        module: "technik",
      },
    ],
  },
  {
    version: "1.5.0–1.8.0",
    date: "2026-09-15",
    entries: [
      {
        text: "W „Więcej” jest Historia: wszystkie Twoje przeszłe zlecenia miesiąc po miesiącu, z szukaniem po obiekcie i filtrem protokołu, zamiast przewijania kalendarza wstecz dzień po dniu",
        type: "feat",
        module: "technik",
      },
      {
        text: "Z Historii wchodzisz w każde zakończone zlecenie, także odwołane, z protokołem i notatkami",
        type: "feat",
        module: "technik",
      },
      {
        text: "Na liście widzisz wszystko, co masz w grafiku: nagrania, biuro, przygotowanie i urlop, a nie tylko roboty z protokołem",
        type: "feat",
        module: "technik",
      },
      {
        text: "Zlecenie bez protokołu (np. nagranie) da się rozpocząć i zakończyć jak każde inne, bez karty papieru",
        type: "feat",
        module: "technik",
      },
      {
        text: "Urlop jest w grafiku tylko do wglądu, bez przycisków rozpoczynania",
        type: "tweak",
        module: "technik",
      },
      { text: "Usprawnienia pod maską", type: "tweak", module: "technik" },
      {
        text: "Zmiany z biura (termin, opis, notatka, odwołanie, przypisanie) pojawiają się na liście i w zleceniu od razu, bez odświeżania",
        type: "feat",
        module: "technik",
      },
      {
        text: "Kafelek zlecenia pokazuje, ile nowych notatek dopisało biuro od ostatniego zajrzenia",
        type: "feat",
        module: "technik",
      },
      {
        text: "Dojazd z biura liczy się raz na zlecenie, więc protokół ma kilometry od razu, bez czekania",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Motyw ciemny: Jasny / Ciemny / Systemowy w zakładce Więcej",
        type: "feat",
        module: "technik",
      },
      {
        text: "Panel ładuje się kilka razy szybciej na słabym zasięgu",
        type: "feat",
        module: "technik",
      },
      {
        text: "Podpis, okno „Inna godzina” i lista kontaktów działają poprawnie na telefonie w poziomie i w ciemnym motywie, a pola protokołu nie chowają się pod klawiaturą",
        type: "fix",
        module: "technik",
      },
      {
        text: "Większe cele dotyku na mapie i suwakach, adresy i numery telefonów bez ucinania, powiększanie palcami odblokowane",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Plakietka „Nadchodzące” liczy tylko przyszłe dni, a wpisy „Rozpoczęto / Zakończono” w dzienniku mówią, który technik je zrobił",
        type: "tweak",
        module: "technik",
      },
    ],
  },
  {
    version: "1.0.0–1.4.0",
    date: "2026-09-14",
    title: "Panel technika",
    entries: [
      {
        text: "Technik widzi swoje zlecenia na dziś i najbliższe dni na tablecie — bez dzwonienia do biura po adres i godzinę",
        type: "feat",
        module: "technik",
      },
      {
        text: "Rozpoczęcie i zakończenie zlecenia jednym dotknięciem; biuro od razu widzi, co jest w toku",
        type: "feat",
        module: "technik",
      },
      {
        text: "Protokół z podpisem klienta wypełnia się na miejscu, zamiast spisywać go potem w biurze",
        type: "feat",
        module: "technik",
      },
      {
        text: "Wykonane czynności wybiera się z podpowiedzi jednym dotknięciem, zamiast wpisywać je za każdym razem",
        type: "feat",
        module: "technik",
      },
      {
        text: "Kilometry w protokole wypełniają się same z odległości od biura",
        type: "feat",
        module: "technik",
      },
      {
        text: "Rozpoczęcie i zakończenie można cofnąć na inną godzinę, gdy zapomniało się kliknąć na miejscu",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Panel można zainstalować na ekranie głównym tabletu i otwierać jak zwykłą aplikację, bez paska przeglądarki",
        type: "feat",
        module: "technik",
      },
      {
        text: "Powiadomienie o nowym zleceniu, zmianie terminu i odwołaniu przychodzi na tablet, bez sprawdzania listy co chwilę",
        type: "feat",
        module: "technik",
      },
      {
        text: "Przy każdym zleceniu widać pogodę z temperaturą, a pod „Nawiguj” kilometry i czas dojazdu z biura",
        type: "feat",
        module: "technik",
      },
      {
        text: "Ekrany zakładek nie mają już powtórzonego tytułu u góry, więcej miejsca na listę",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Liczba zleceń na dziś i nadchodzących stoi na dolnym pasku, a plakietka żółknie, gdy biuro coś dodało lub przesunęło od ostatniego zajrzenia",
        type: "feat",
        module: "technik",
      },
      {
        text: "Data na ekranie Dziś i w nagłówku zlecenia mieści się w całości, w dwóch liniach zamiast uciętej jednej",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Zdjęcie z aparatu dodaje się do zlecenia jako notatka, kilka naraz, bez wysyłania ich potem mailem do biura",
        type: "feat",
        module: "technik",
      },
      {
        text: "Protokół wypełnia się w czterech krokach: dane, czynności, urządzenia, odbiór — z podsumowaniem i listą braków przed podpisem",
        type: "feat",
        module: "technik",
      },
      {
        text: "Godziny, kilometry, typ pracy i data wybiera się dotknięciem z wartości ze zlecenia, zamiast wpisywać je z klawiatury",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Protokół zapisuje się sam w trakcie wypełniania, a stan zapisu widać na dole z godziną",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Zakładka Mapa pokazuje zlecenia na dziś lub 14 dni jako pinezki z rodzajem pracy i nazwą obiektu, dopasowane tak, żeby wszystko było widoczne",
        type: "feat",
        module: "technik",
      },
      {
        text: "Ekran zlecenia: obiekt i godzina na górze, Nawiguj i Zadzwoń pod kciukiem, notatki i protokół zwinięte, jeden główny przycisk",
        type: "feat",
        module: "technik",
      },
      {
        text: "Bez zasięgu panel mówi „Brak połączenia” zamiast wylogowywać, a logowanie nie zawiesza się na zawsze",
        type: "fix",
        module: "technik",
      },
      {
        text: "Zapis protokołu przy zerwanym połączeniu nie czyści już wypełnionych pól",
        type: "fix",
        module: "technik",
      },
      {
        text: "„Zakończ” bez wcześniejszego „Rozpocznij” i ponowne dotknięcie nie blokują już poprawki godziny",
        type: "fix",
        module: "technik",
      },
      {
        text: "Powiadomienia: seria terminów to jedno powiadomienie, a przełącznik pokazuje prawdziwy stan konta",
        type: "tweak",
        module: "technik",
      },
      {
        text: "Po podpisaniu protokołu panel od razu pyta, czy zakończyć wizytę",
        type: "feat",
        module: "technik",
      },
      {
        text: "„Zadzwoń” pyta przed połączeniem, a przy kilku osobach pokazuje listę kontaktów do zlecenia",
        type: "feat",
        module: "technik",
      },
      {
        text: "Omyłkowe „Zakończ” da się cofnąć przyciskiem „Wznów” do 24 godzin",
        type: "feat",
        module: "technik",
      },
      {
        text: "Odwołane zlecenie otwiera się z informacją od biura zamiast komunikatu o braku dostępu",
        type: "feat",
        module: "technik",
      },
      {
        text: "W uwagach protokołu działają spacje i nowe linie, a wyjście z protokołu zapisuje ostatnie zmiany",
        type: "fix",
        module: "technik",
      },
      {
        text: "Mapa nie gubi już zbliżenia po powrocie z nawigacji, obrocie ekranu ani zmianie zakresu",
        type: "fix",
        module: "technik",
      },
      {
        text: "Czas trwania wizyty w godzinach i minutach, jedna informacja o odbiorze po podpisie",
        type: "tweak",
        module: "technik",
      },
    ],
  },
];
