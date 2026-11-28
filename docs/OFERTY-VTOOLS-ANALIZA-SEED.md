# Oferty V-Tools: analiza i propozycja startowego katalogu (magazyn, usługi, pakiety)

Data: 2026-11-28. **Zadanie tylko analityczne.** Nie zmieniono kodu, bazy ani plików w `oferty/`.

**Dane wejściowe:** 7 plików `oferty/oferta_<nr>_<data>.xlsx`. Oba pliki 1089 są **identyczne bajt w bajt** (ten sam md5), więc analiza obejmuje **6 ofert**: 1089, 1090, 1091, 1092, 1093, 1099 i 1103. W raporcie oferty mają tylko numery. Nazwy klientów i handlowców nie trafiły ani tutaj, ani do plików seeda.

**Założenie od właściciela:** na **produkcji magazyn i pakiety są puste**. Propozycja jest więc **kompletnym katalogiem startowym dla pustej bazy**, a nie uzupełnieniem bazy dev. Baza dev zawiera wyłącznie dane testowe (§8).

**Pliki robocze** (to propozycja, nic nie zostało załadowane):
- `docs/seed-propozycja/magazyn.csv`: 45 towarów,
- `docs/seed-propozycja/uslugi.csv`: 13 usług (8 jednorazowych i 5 abonamentowych),
- `docs/seed-propozycja/pakiety.json`: 10 pakietów w formacie body `POST /api/offers/packages`. Pozycje wskazują towar lub usługę przez `ref` (to `klucz_seed` z plików CSV). Przy każdym pakiecie jest jego cena przy parametrach domyślnych i porównanie z ofertami.

---

## 1. Anatomia oferty V-Tools (eksport xlsx)

### 1.1 Co jest w pliku
- **Dwa arkusze, bez ukrytych arkuszy, ukrytych wierszy, formuł i ochrony.** Wszystkie wartości są wpisane na sztywno, a liczby zapisano jako tekst (np. `'7030.0'`, marża `'35.79 %'`).
- **Arkusz „Oferta”** ma płaską listę i kolumny `Oznaczenie | CenaSP | Marża | CenaZK | Rabat | CenaSPR | Ilość | J.m. | WartośćSPR`:
  - `CenaSP` to cena sprzedaży netto za jednostkę, a `CenaZK` to cena zakupu, czyli koszt.
  - `Marża = (CenaSP − CenaZK) / CenaSP`, czyli marża od ceny, a nie narzut.
  - `Rabat` jest **wszędzie 0**. `CenaSPR` to cena po rabacie (zawsze równa CenaSP), a `WartośćSPR = CenaSPR × Ilość`.
- **Wiersz bez jednostki to nagłówek grupy (sekcji).** Jego `CenaSP` i `CenaZK` to sumy pozycji pod nim (sprawdzone skryptem: zgadzają się co do grosza w 11 z 12 grup). Tytuły grup są w praktyce sekcjami oferty, na przykład:
  - „URZĄDZENIA SYSTEMU CCTV:”,
  - „Abonament miesięczny: Zdalny Dozór Wideo”,
  - „Wariant I … / Wariant II …”,
  - dwa obiekty jednego klienta w 1090.
- **Arkusz „Zestawienie produktowe”** (`Oznaczenie | Ilość`) to zbiorcze zapotrzebowanie: ilości zsumowane po wszystkich grupach. Uwaga: w 1099 sumuje **oba warianty alternatywne**, więc pokazuje podwójny sprzęt. Do importu nie nadaje się bez arkusza „Oferta”.
- **Brak pól nagłówka w arkuszach.** Nie ma klienta, obiektu, daty oferty, ważności, VAT-u, okresu umowy, dzierżawy ani numeru:
  - numer jest tylko w **nazwie pliku**,
  - data w nazwie pliku to **data eksportu** (wszystkie 2026-11-28 14:23–14:25), a nie data oferty,
  - klient i handlowiec są tylko w metadanych pliku (`docProps/core.xml`: tytuł, temat i opis w formacie `„<handlowiec> || <klient / obiekt>”`).

### 1.2 Jak V-Tools liczy i co z tego wynika
- **Abonament nie jest osobną kolumną.** Pozycje miesięczne poznaje się wyłącznie po nazwie („ABONAMENT MIESIĘCZNY: …”) albo po tytule grupy. Suma grupy abonamentowej (np. 2118 w 1091) to kwota miesięczna, a nie jednorazowa. Eksport nie rozdziela obu strumieni.
- **Warianty** (1099) to po prostu dwie grupy; nic nie mówi, że to alternatywy. W 1099 wariant „tylko montaż” jest w sumie **o 28% droższy** niż wariant „z ZDW” (60 720 wobec 47 395). Pojedyncze pozycje drożeją od 7% (kamera 1400 → 1500) do 71% (rura 3,50 → 6 zł/mb), a rejestrator kosztuje 1200 zamiast 890. V-Tools przerzuca więc część marży na abonament.
- **Koszt robocizny i abonamentów zwykle nie jest wpisany** (`CenaZK = 0`, marża 100%). Wyjątki:
  - montaż kamery: 150 zł/szt.,
  - obchody i weryfikacja: po 80 zł/mies.,
  - materiały instalacyjne: 100 zł.

  Marże całych ofert z V-Tools (36–62%) są przez to zawyżone.
- **Anomalie w danych:**
  - 1092: cztery pozycje leżą poza jedynym nagłówkiem (suma nagłówka 1999 nie obejmuje czujki 190, okablowania 5 ani dwóch abonamentów 190 zł/mies.). Eksport gubi przynależność do grupy albo grupa nie miała nagłówka.
  - 1092: ta sama czujka PIR-11 dwa razy, po 100 i po 190; przycisk PNK-1 z ilością 0.
  - 1089: usługa uruchomienia nadajnika z kosztem 500 przy cenie 100 (marża −400%).
  - 1090: „Dojazd ryczałt” w jednostce KM z ilością 1.
  - Literówki: „HIKVISIOH”, „Uplikn”, „Wairant”, „bramowowej”.

### 1.3 Sumy ofert (netto, z nagłówków grup)

| Oferta | Profil | Jednorazowo | Miesięcznie | Kamery | Marża V-Tools |
|---|---|---|---|---|---|
| 1089 | modernizacja CCTV (elewacja) | 7 030 | — | 2 | 35,8% |
| 1090 | modernizacja CCTV + automatyka bram, 2 obiekty | 24 005 + 24 895 | — | 3 + 3 | 55,8% / 56,8% |
| 1091 | CCTV na budowie, 19 kamer | 50 735 | 2 118 | 19 | 59,6% |
| 1092 | SSWiN w lokalu | 1 999 (+195 poza grupą) | 190 (poza grupą) | 0 | 51,3% |
| 1093 | CCTV na budowie, 8 kamer | 17 815 | 1 000 | 8 | 40,5% |
| 1099 | CCTV z fundamentami, 2 warianty | I: 47 395 / II: 60 720 | (wariant I zakłada ZDW, kwoty brak) | 5 | 51,9% / 62,1% |
| 1103 | CCTV na budowie, 7 kamer | 21 873 | 700 | 7 | 37,1% |

### 1.4 Co moduł Oferty w CRM odwzoruje, a czego nie (krótko, bez dublowania bughuntu)

**Odwzoruje:**
- sekcje (`offer_sections`), w tym kategorię abonament,
- pozycje z kosztem i ceną (`unit_cost` i `unit_price`) oraz marżę,
- rabat na pozycji i na dokumencie,
- jednostki,
- strumień miesięczny (`billing: monthly`) oddzielony od jednorazowego, czyli to, czego V-Tools nie umie,
- **warianty** (`variant_group` i `variant_selected`): 1099 da się zapisać jako dwie alternatywy, a do sum wejdzie tylko wybrana,
- klienta, obiekt, handlowca, ważność i okres kontraktu,
- pakiety parametryczne.

**Luki i różnice:**
1. **Brak VAT i kwot brutto.** Moduł jest świadomie tylko netto, podobnie jak eksport V-Tools, więc to nie jest regres.
2. **Dwa poziomy cen sprzętu** („z abonamentem” i „bez abonamentu”, wzorzec z 1099) nie mają odpowiednika w kartotece. Towar ma jedną cenę sprzedaży, a obniżkę trzeba robić rabatem pozycji lub sekcji (pytanie P1).
3. **Jednostki:** V-Tools używa „mb”, a magazyn podpowiada „m” (`COMMON_UNITS`). W usługach „mb” jest normalne. Seed powinien ujednolicić: towary w „m”, usługi w „mb”.
4. **Abonament zależny od liczby kamer** da się zrobić tylko pakietem parametrycznym (§4, pakiet ZDW). Usługa ma jedną stawkę i jeden koszt na jednostkę, więc stały koszt obiektu (80 zł/mies.) przy cenie za kamerę trzeba rozłożyć umownie.
5. **Pozycje ryczałtowe zależne od obiektu** (prace ziemne, automatyka bram, dojazd ryczałtem) to w CRM pozycje ręczne (`source: manual`). Nie ma ich czym zasilić z katalogu i nie powinno być.

---

## 2. Katalog pozycji: wszystkie unikalne pozycje ze wszystkich ofert

**69 różnych zapisów nazw** po normalizacji daje **62 unikalne pozycje**:
- 46 to sprzęt: 45 do seeda i 1 niejednoznaczny,
- 13 to usługi jednorazowe: 8 do seeda i 3 ryczałty bez seeda,
- 5 to abonamenty.

Zasady normalizacji:
- ten sam model producenta to jedna pozycja (także z literówką albo w innym szyku nazwy),
- warianty kolorystyczne (`-BLACK`) są złączone, z uwagą,
- akumulator 12 V 7 Ah ma trzy zapisy, które dają jedną pozycję,
- dwie usługi montażowe są złączone, bo ilość w obu to liczba urządzeń.

Kolumny tabeli:
- „Ceny sprzedaży” to każde wystąpienie w kolejności ofert,
- stawki ryczałtowe montażu (1800 zł i 3500/4500 zł za „1 szt.”) są pominięte w statystyce stawki,
- „Wyst.” to liczba wystąpień, czyli sekcji, w których pozycja wystąpiła.

**Dopasowanie do bazy:** na produkcji katalog jest pusty, więc dla wszystkich pozycji wynik to **„brak — do dodania”**. W bazie dev żadna pozycja z ofert nie ma odpowiednika (§8).

| # | Pozycja (znormalizowana) | Typ | Kategoria | Jm | Ceny sprzedaży w ofertach | Koszt (CenaZK) | Oferty | Wyst. | Warianty zapisu |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Kamera IP Dahua IPC-HDW2449TM-S-IL 4 Mpx 2,8 mm (kopułkowa eyeball) | towar | Kamery | szt | 490 / 490 / 490 | 370 / 437 | 1089, 1090 | 3 | „DAHUA KAMERA IP IPC-HDW2449TM-S-IL-0280B 4Mpx, 2.8mm”<br>„DAHUA KAMERA IP IPC-HDW2449TM-S-IL-0280B-BLACK 4Mpx, 2.8mm” |
| 2 | Kamera IP Dahua IPC-HFW3549T1 5 Mpx 2,8 mm (tubowa, światło białe 30 m) | towar | Kamery | szt | 990 / 1200 | 755 / 990 | 1090 | 2 | „DAHUA IPC-HFW3549T1, KAMERA IP, TUBOWA,  5Mpx, światło białe do 30m, 2.8MM”<br>„Dahua Kamera IP 5Mpx, 2.8 mm IPC-HFW3549T1 BLACK” |
| 3 | Kamera IP Hikvision iDS-2CD5T47G2/V-XS 4 Mpx 2,8 mm (tubowa, światło białe 80 m, AI Guanlan) | towar | Kamery | szt | 1200 / 1400 / 1500 / 1300 | 870 / 990 | 1089, 1099, 1103 | 4 | — |
| 4 | Kamera IP Kenik KG-4430TAS-IL 4 Mpx 2,8 mm | towar | Kamery | szt | 280 / 280 | 215 | 1091, 1093 | 2 | — |
| 5 | Adapter montażowy Dahua PFA13G (puszka przyłączeniowa) | towar | Akcesoria montażowe | szt | 30 | 29,04 | 1089 | 1 | — |
| 6 | Adapter montażowy do kamer (bez modelu) | nie seedować | Akcesoria montażowe | szt | 50 / 50 | 35,88 | 1090 | 2 | — |
| 7 | Adapter montażowy Kenik do kamer tubowych | towar | Akcesoria montażowe | szt | 85 / 85 | 65 | 1091, 1093 | 2 | — |
| 8 | Uchwyt słupowy (adapter na słup) ASUP | towar | Akcesoria montażowe | szt | 70 / 70 / 80 | 55 | 1093, 1099 | 3 | — |
| 9 | Rejestrator IP Dahua NVR2104-P-4KS3 4 kanały PoE | towar | Rejestratory | szt | 350 | 255 | 1089 | 1 | — |
| 10 | Rejestrator IP Kenik KG-NVR40116-V2 16 kanałów | towar | Rejestratory | szt | 467 | 350 | 1093 | 1 | — |
| 11 | Rejestrator IP Kenik KG-NVR60232-V2 32 kanały, 2×HDD | towar | Rejestratory | szt | 890 | 732 | 1091 | 1 | — |
| 12 | Rejestrator IP Hikvision DS-7616NXI-K2 16 kanałów, 2×HDD do 10 TB | towar | Rejestratory | szt | 890 / 1200 / 890 | 620 | 1099, 1103 | 3 | — |
| 13 | Dysk HDD 1 TB WD Purple (do monitoringu) | towar | Dyski | szt | 660 | 560 | 1089 | 1 | — |
| 14 | Dysk HDD 6 TB Seagate SkyHawk ST6000VX001 | towar | Dyski | szt | 1100 / 1100 / 950 | 510,64 / 905 | 1091, 1093, 1103 | 3 | — |
| 15 | Dysk HDD 8 TB Seagate SkyHawk ST8000VX004 | towar | Dyski | szt | 1600 / 2000 | 1230 | 1099 | 2 | — |
| 16 | Megafon IP Hikvision DS-QAZ1307G1T-E (tubowy 7 W, SIP, PoE) | towar | Nagłośnienie | szt | 1000 / 1200 / 1500 | 850 / 870 | 1089, 1099 | 3 | — |
| 17 | Megafon IP SIP/VoIP zewnętrzny (model do ustalenia) | towar | Nagłośnienie | szt | 1500 / 1300 / 1300 / 1300 / 1200 | 950 | 1090, 1091, 1093, 1103 | 5 | — |
| 18 | Słup stalowy ocynkowany 50×50 mm, 4 m, mocowany do ogrodzenia | towar | Słupy i maszty | szt | 400 / 400 | 200 | 1089, 1093 | 2 | — |
| 19 | Słup z kantówki 14×14 cm z wkopaniem | towar | Słupy i maszty | szt | 250 | — | 1091 | 1 | — |
| 20 | Słup kamerowy z fundamentem (komplet) | towar | Słupy i maszty | kpl | 1200 / 1500 | 950 | 1099 | 2 | — |
| 21 | Switch PoE Pulsar SG64H 6-portowy z zasilaczem, obudowa hermetyczna (do 4 kamer) | towar | Sieć | szt | 390 / 390 / 390 / 390 / 390 | 310 / 340 / 348,39 | 1090, 1091, 1093, 1103 | 5 | — |
| 22 | Switch Netgear GS105GE 5×1 GbE | towar | Sieć | szt | 120 / 120 | 80,38 | 1091, 1093 | 2 | — |
| 23 | Switch Netgear GS108GE 8×1 GbE | towar | Sieć | szt | 150 | 105,28 | 1103 | 1 | — |
| 24 | Switch PoE Dahua CHS4212-8GT-110 8×PoE + 2× uplink | towar | Sieć | szt | 490 / 590 | 380 | 1099 | 2 | — |
| 25 | Extender PoE Pulsar EXT-POEG4-OTD zewnętrzny 4+1 | towar | Sieć | szt | 95 / 95 | 61 | 1090 | 2 | — |
| 26 | Most radiowy Wi-Fi Ruijie RG-EST100-E 2,4 GHz | towar | Sieć | szt | 310 / 310 / 420 | 219,53 | 1090, 1099 | 3 | — |
| 27 | Szafa rack wisząca 4U CMR-P-CAB-04-450 | towar | Szafy rack | szt | 220 / 250 / 250 | 159,42 | 1091, 1093, 1103 | 3 | — |
| 28 | Szafa rack 19" wisząca 6U 600×450 ipTIME, czarna | towar | Szafy rack | szt | 315 / 450 | 273,7 | 1099 | 2 | — |
| 29 | UPS Volt Polska Micro 1500 VA / 900 W | towar | Zasilanie | szt | 480 / 480 / 480 / 590 / 480 | 287,63 / 366,67 | 1091, 1093, 1099, 1103 | 5 | — |
| 30 | Akumulator 12 V 7 Ah Alarmtec | towar | Zasilanie | szt | 50 / 50 / 50 / 50 | 33,43 / 35 | 1091, 1092, 1093, 1103 | 4 | „AKUMULATOR 7APH AKU7”<br>„ALARMTEC Akumulator 12V-7Ah”<br>„Akumulator 12V-7Ah, ALARMTEC” |
| 31 | Rozdzielnica elektryczna z wyposażeniem (komplet) | towar | Elektryka | kpl | 600 / 900 | 500 | 1099 | 2 | — |
| 32 | Kabel UTP kat. 5e zewnętrzny (suchy, odporny na UV) | towar | Okablowanie | m | 3 / 2,5 / 2,5 / 2,5 / 3 / 2,5 | 1,18 / 1,46 | 1090, 1091, 1099, 1103 | 6 | — |
| 33 | Kabel UTP kat. 5e wewnętrzny | towar | Okablowanie | m | 1,5 | 0,85 | 1093 | 1 | — |
| 34 | Przewód zasilający giętki BIT 500 2×1 mm² 300/500 V | towar | Okablowanie | m | 2 | 1,78 | 1091 | 1 | — |
| 35 | Przewód sterowniczy Ölflex 2×1 mm² szary 300/500 V | towar | Okablowanie | m | 3 | 1,99 | 1093 | 1 | — |
| 36 | Kabel ziemny YKY 4×2,5 mm² 0,6/1 kV | towar | Okablowanie | m | 10 / 12 | 7,24 | 1099 | 2 | — |
| 37 | Rura osłonowa karbowana QRK 32/50 Flex, niebieska | towar | Okablowanie | m | 3,5 / 3,5 / 3,5 / 6 | 2,49 | 1091, 1093, 1099 | 4 | — |
| 38 | Nadajnik GSM EBS PX200NB-50 w obudowie z transformatorem | towar | Łączność i nadajniki | szt | 500 / 500 / 500 / 700 / 500 | 370 | 1089, 1090, 1091, 1093 | 5 | — |
| 39 | Nadajnik alarmowy EBS EPX400-50 w obudowie z transformatorem | towar | Łączność i nadajniki | szt | 670 | 580 | 1103 | 1 | — |
| 40 | Centrala alarmowa EBS Callisto CPX230NWB | towar | Alarm (SSWiN) | szt | 690 | 535 | 1092 | 1 | — |
| 41 | Obudowa z transformatorem EBS OBDNA-TS20 | towar | Alarm (SSWiN) | szt | 230 | 175 | 1092 | 1 | — |
| 42 | Klawiatura EBS KP32-9 do Callisto CPX230NWB, biała | towar | Alarm (SSWiN) | szt | 190 | 122 | 1092 | 1 | — |
| 43 | Czujka ruchu bezprzewodowa EBS PIR-11 (dualna) | towar | Alarm (SSWiN) | szt | 100 / 190 | 79 | 1092 | 2 | — |
| 44 | Przycisk napadowy podblatowy Satel PNK-1 | towar | Alarm (SSWiN) | szt | 25 | 19 | 1092 | 1 | — |
| 45 | Sygnalizator przewodowy Actii 110 dB | towar | Alarm (SSWiN) | szt | 39 | 28 | 1092 | 1 | — |
| 46 | Czujka ruchu PIR przewodowa | towar | Alarm (SSWiN) | szt | 69 / 69 | 26,79 | 1093, 1103 | 2 | — |
| 47 | Montaż, uruchomienie i konfiguracja urządzenia CCTV (kamera, megafon) | usługa | montaz / cctv | szt | 800 / 500 / 500 / 800 / 400 | 150 | 1089, 1090, 1091, 1093, 1099, 1103 | 8 | „USŁUGA: MONTAŻ ORAZ URUCHOMIENIE”<br>„USŁUGA: MONTAŻ, URUCHOMIENIE ORAZ KONFIGURACJA KAMER” |
| 48 | Ułożenie okablowania | usługa | montaz / sieci | mb | 5 / 5 / 5 / 5 / 5 / 6 / 2 | — | 1090, 1091, 1092, 1099, 1103 | 7 | — |
| 49 | Montaż i uruchomienie systemu SSWiN | usługa | montaz / sswin | kpl | 700 | — | 1092 | 1 | — |
| 50 | Montaż halogenu (doświetlenie) | usługa | montaz / cctv | szt | 250 / 250 | — | 1099 | 2 | — |
| 51 | Uruchomienie nadajnika GSM sterującego bramą / szlabanem | usługa | uruchomienie / kd | szt | 100 | 500 | 1089 | 1 | — |
| 52 | Dojazd na obiekt | usługa | serwis / - | km | 3 | — | 1091 | 1 | — |
| 53 | Nocleg ekipy montażowej | usługa | inne / - | szt | 500 / 150 | — | 1090, 1091 | 2 | „Nocleg”<br>„USŁUGA: NOCLEG” |
| 54 | Materiały instalacyjne (ryczałt) | usługa | inne / - | kpl | 500 / 500 / 1000 / 500 / 1000 / 500 | 100 | 1090, 1091, 1099, 1103 | 6 | — |
| 55 | Dojazd — ryczałt | nie seedować |  | kpl | 600 | — | 1090 | 1 | — |
| 56 | Prace ziemne (ryczałt) | nie seedować |  | kpl | 6000 / 8000 | — | 1099 | 2 | — |
| 57 | Montaż automatyki bramowej | nie seedować |  | kpl | 8000 / 12000 | 4000 | 1090 | 2 | — |
| 58 | Abonament: wideo obchody (3 obchody w nocy) | abonament | abonament / cctv | kam./mies. | 550 / 200 / 250 | 80 | 1091, 1093, 1103 | 3 | „ABONAMENT MIESIĘCZNY: WIDEO OBCHODY”<br>„ABONAMENT MIESIĘCZNY: WIDEO OBCHODY - w cenie wliczone są 3 obchody w ciągu nocy” |
| 59 | Abonament: wideoweryfikacja alarmów | abonament | abonament / cctv | kam./mies. | 1368 / 600 / 250 | 80 | 1091, 1093, 1103 | 3 | — |
| 60 | Abonament: internet LTE | abonament | abonament / sieci | mies. | 100 / 100 / 100 | — | 1091, 1093, 1103 | 3 | — |
| 61 | Abonament: grupa interwencyjna | abonament | abonament / - | mies. | 100 / 90 / 100 / 100 | — | 1091, 1092, 1093, 1103 | 4 | — |
| 62 | Abonament: monitorowanie sygnałów alarmowych SSWiN | abonament | abonament / sswin | mies. | 100 | — | 1092 | 1 | — |

---

## 3. Propozycja zasiania magazynu i usług

### 3.1 Konwencje
- **Nazwa:** `<Rodzaj> <Producent> <Model> <kluczowe parametry> (<doprecyzowanie>)`, polskie przecinki dziesiętne, bez wersalików i bez prefiksu „USŁUGA:”. Usługi abonamentowe: `Abonament: <co>`.
- **Kategorie magazynu** (pole `category` to wolny tekst, bez słownika w bazie): Kamery, Rejestratory, Dyski, Akcesoria montażowe, Słupy i maszty, Sieć, Szafy rack, Zasilanie, Okablowanie, Nagłośnienie, Łączność i nadajniki, Alarm (SSWiN), Elektryka. „Kamery” i „Akcesoria” już padły w dev, więc zostają.
- **SKU:** proponowany czytelny kod z klucza (`KAM-HIK-IDS5T47` itd., kolumna `sku_proponowany`). Pole `sku` jest UNIQUE i służy też do idempotencji seeda. Jeśli firma ma własny system etykiet, trzeba to rozstrzygnąć przed seedem (wtedy `sku` zostaje puste, a idempotencja idzie po kodzie producenta i nazwie).
- **Ceny:**
  - **cena sprzedaży** wpisana jawnie (`sale_price`), bo przy pustej cenie liczy się `zakup + company.warehouse_markup`, a ten narzut na pustej produkcji wynosi **0%**,
  - wybrana cena to **cena standardowa**: najczęstsza w ofertach albo mediana, ale nie z wariantu „bez abonamentu” w 1099; kolumna `uwagi` mówi, gdzie wybór był arbitralny,
  - **cena zakupu** to najczęstsza CenaZK; przy rozbieżności bierzemy nowszą lub bardziej typową i piszemy o tym w uwagach,
  - przy `CenaZK = 0` cena zakupu zostaje **pusta**, bo „nieznana” to nie „zero”.
- **VAT:** kartoteka i usługi nie mają pola VAT (cały moduł jest netto). Kolumna `stawka_vat_pct = 23` jest tylko informacyjna i seed jej nie zapisuje. `warehouse_item_sources.vat_rate` dotyczy źródeł sklepowych, a nie kartoteki.
- **`price_updated_at`** ustawić na dzień seeda. Ceny pochodzą z ofert z listopada 2026, więc wskaźnik wieku ceny będzie zielony przez 6 miesięcy.

### 3.2 Towary do dodania (45), pełne dane w `magazyn.csv`

| klucz | Nazwa docelowa | Kategoria | Producent / kod | Jm | Zakup | Sprzedaż | Marża | Pewność | Uwagi |
|---|---|---|---|---|---|---|---|---|---|
| `kam-dahua-hdw2449` | Kamera IP Dahua IPC-HDW2449TM-S-IL 4 Mpx 2,8 mm (kopułkowa eyeball) | Kamery | Dahua / IPC-HDW2449TM-S-IL-0280B | szt | 437 | 490 | 10,8% | średnia | Dwa zapisy: z sufiksem -BLACK (koszt 370) i bez (koszt 437). Jeśli kolor ma znaczenie magazynowe — drugi indeks z MPN ...-BLACK. |
| `kam-dahua-hfw3549` | Kamera IP Dahua IPC-HFW3549T1 5 Mpx 2,8 mm (tubowa, światło białe 30 m) | Kamery | Dahua / IPC-HFW3549T1 | szt | 755 | 990 | 23,7% | średnia | Dwa zapisy w jednej ofercie (1090): biała 990/755 i BLACK 1200/990 — możliwe dwa indeksy (kolor). |
| `kam-hik-ids5t47` | Kamera IP Hikvision iDS-2CD5T47G2/V-XS 4 Mpx 2,8 mm (tubowa, światło białe 80 m, AI Guanlan) | Kamery | Hikvision / iDS-2CD5T47G2/V-XS(2.8mm) | szt | 990 | 1300 | 23,8% | wysoka | Najczęstsza kamera w próbie (3 oferty, 4 sekcje). Duży rozrzut cen sprzedaży 1200–1500. |
| `kam-kenik-4430` | Kamera IP Kenik KG-4430TAS-IL 4 Mpx 2,8 mm | Kamery | Kenik / KG-4430TAS-IL | szt | 215 | 280 | 23,2% | wysoka | Ekonomiczna kamera „budowlana" — identyczna cena w 2 ofertach. |
| `adp-dahua-pfa13g` | Adapter montażowy Dahua PFA13G (puszka przyłączeniowa) | Akcesoria montażowe | Dahua / PFA13G | szt | 29,04 | 30 | 3,2% | średnia | Jedno wystąpienie; marża 3% — cena do korekty. |
| `adp-kenik` | Adapter montażowy Kenik do kamer tubowych | Akcesoria montażowe | Kenik | szt | 65 | 85 | 23,5% | średnia | Brak symbolu modelu w ofercie — uzupełnić MPN przy pierwszym zakupie. |
| `adp-asup` | Uchwyt słupowy (adapter na słup) ASUP | Akcesoria montażowe | ASUP | szt | 55 | 70 | 21,4% | średnia | Zawsze 1:1 z kamerą montowaną na słupie (1093, 1099). Producent nieznany. |
| `nvr-dahua-2104` | Rejestrator IP Dahua NVR2104-P-4KS3 4 kanały PoE | Rejestratory | Dahua / NVR2104-P-4KS3 | szt | 255 | 350 | 27,1% | średnia | Jedno wystąpienie (modernizacja 1089). |
| `nvr-kenik-16` | Rejestrator IP Kenik KG-NVR40116-V2 16 kanałów | Rejestratory | Kenik / KG-NVR40116-V2 | szt | 350 | 467 | 25,1% | średnia |  |
| `nvr-kenik-32` | Rejestrator IP Kenik KG-NVR60232-V2 32 kanały, 2×HDD | Rejestratory | Kenik / KG-NVR60232-V2 | szt | 732 | 890 | 17,8% | średnia |  |
| `nvr-hik-7616` | Rejestrator IP Hikvision DS-7616NXI-K2 16 kanałów, 2×HDD do 10 TB | Rejestratory | Hikvision / DS-7616NXI-K2 | szt | 620 | 890 | 30,3% | wysoka | W ofertach literówka „HIKVISIOH". |
| `hdd-wd-1tb` | Dysk HDD 1 TB WD Purple (do monitoringu) | Dyski | Western Digital / WD Purple 1TB | szt | 560 | 660 | 15,2% | niska | Cena 660 / koszt 560 za 1 TB wygląda na błąd (6 TB kosztuje 905) — sprawdzić przed seedem. |
| `hdd-sg-6tb` | Dysk HDD 6 TB Seagate SkyHawk ST6000VX001 | Dyski | Seagate / ST6000VX001 | szt | 905 | 1100 | 17,7% | wysoka | Koszt 905 (1091, 1093) vs 510,64 (1103) — nowsza cena zakupu niższa. |
| `hdd-sg-8tb` | Dysk HDD 8 TB Seagate SkyHawk ST8000VX004 | Dyski | Seagate / ST8000VX004 | szt | 1230 | 1600 | 23,1% | średnia |  |
| `meg-hik-qaz1307` | Megafon IP Hikvision DS-QAZ1307G1T-E (tubowy 7 W, SIP, PoE) | Nagłośnienie | Hikvision / DS-QAZ1307G1T-E | szt | 870 | 1200 | 27,5% | wysoka |  |
| `meg-generic` | Megafon IP SIP/VoIP zewnętrzny (model do ustalenia) | Nagłośnienie | — | szt | 950 | 1300 | 26,9% | średnia | Pojawia się w 4 ofertach bez modelu (koszt zawsze 950). Ustalić model; możliwe, że to ten sam Hikvision po innej cenie zakupu. |
| `slup-metal-4m` | Słup stalowy ocynkowany 50×50 mm, 4 m, mocowany do ogrodzenia | Słupy i maszty | — | szt | 200 | 400 | 50,0% | wysoka | Identyczna cena 400 / koszt 200 w 2 ofertach. |
| `slup-kantowka` | Słup z kantówki 14×14 cm z wkopaniem | Słupy i maszty | — | szt | — | 250 | — | średnia | Koszt w V-Tools = 0 (nie wpisany, nie darmowy) — zostawić cenę zakupu pustą. Zawiera robociznę (wkopanie). |
| `slup-fundament` | Słup kamerowy z fundamentem (komplet) | Słupy i maszty | — | kpl | 950 | 1200 | 20,8% | średnia | Komplet z fundamentem; wysokość/typ nieopisane — doprecyzować nazwę. |
| `sw-pulsar-sg64h` | Switch PoE Pulsar SG64H 6-portowy z zasilaczem, obudowa hermetyczna (do 4 kamer) | Sieć | Pulsar / SG64H | szt | 340 | 390 | 12,8% | wysoka | Najczęstszy element sieciowy (4 oferty). Koszt 310–348,39. |
| `sw-netgear-105` | Switch Netgear GS105GE 5×1 GbE | Sieć | Netgear / GS105GE | szt | 80,38 | 120 | 33,0% | wysoka |  |
| `sw-netgear-108` | Switch Netgear GS108GE 8×1 GbE | Sieć | Netgear / GS108GE | szt | 105,28 | 150 | 29,8% | średnia |  |
| `sw-dahua-4212` | Switch PoE Dahua CHS4212-8GT-110 8×PoE + 2× uplink | Sieć | Dahua / CHS4212-8GT-110 | szt | 380 | 490 | 22,4% | średnia | W ofercie literówka „Uplikn". |
| `ext-pulsar-poeg4` | Extender PoE Pulsar EXT-POEG4-OTD zewnętrzny 4+1 | Sieć | Pulsar / EXT-POEG4-OTD | szt | 61 | 95 | 35,8% | średnia |  |
| `most-ruijie` | Most radiowy Wi-Fi Ruijie RG-EST100-E 2,4 GHz | Sieć | Ruijie / RG-EST100-E | szt | 219,53 | 310 | 29,2% | wysoka | Sprzedawany parami (na jeden link 2 szt.) — w 1090 tylko 1 szt. |
| `rack-cmr-4u` | Szafa rack wisząca 4U CMR-P-CAB-04-450 | Szafy rack | CMR / CMR-P-CAB-04-450 | szt | 159,42 | 250 | 36,2% | wysoka |  |
| `rack-iptime-6u` | Szafa rack 19" wisząca 6U 600×450 ipTIME, czarna | Szafy rack | ipTIME | szt | 273,7 | 315 | 13,1% | średnia |  |
| `ups-volt-1500` | UPS Volt Polska Micro 1500 VA / 900 W | Zasilanie | Volt Polska / Micro UPS 1500 | szt | 366,67 | 480 | 23,6% | wysoka | 4 oferty. Koszt 366,67 vs 287,63 (1099). |
| `aku-12v7` | Akumulator 12 V 7 Ah Alarmtec | Zasilanie | Alarmtec / 12V 7Ah | szt | 33,43 | 50 | 33,1% | wysoka | Trzy zapisy nazwy, jedna pozycja. |
| `rozdz-el` | Rozdzielnica elektryczna z wyposażeniem (komplet) | Elektryka | — | kpl | 500 | 600 | 16,7% | niska | Pozycja zbiorcza bez specyfikacji (1099). |
| `kab-utp-zew` | Kabel UTP kat. 5e zewnętrzny (suchy, odporny na UV) | Okablowanie | — | m | 1,18 | 2,5 | 52,8% | wysoka | W V-Tools jm „mb" → w magazynie „m". 5 wystąpień w 4 ofertach. |
| `kab-utp-wew` | Kabel UTP kat. 5e wewnętrzny | Okablowanie | — | m | 0,85 | 1,5 | 43,3% | średnia | Jedno wystąpienie (1093) — tańszy kabel; może to ten sam kabel zapisany inaczej. |
| `kab-bit500` | Przewód zasilający giętki BIT 500 2×1 mm² 300/500 V | Okablowanie | Bitner / BIT 500 2x1 | m | 1,78 | 2 | 11,0% | średnia |  |
| `kab-olflex` | Przewód sterowniczy Ölflex 2×1 mm² szary 300/500 V | Okablowanie | Lapp / ÖLFLEX 2x1 (087710) | m | 1,99 | 3 | 33,7% | średnia | Pełni tę samą rolę co BIT 500 (zasilanie kamer). |
| `kab-yky` | Kabel ziemny YKY 4×2,5 mm² 0,6/1 kV | Okablowanie | YKY 4x2,5 | m | 7,24 | 10 | 27,6% | średnia |  |
| `rura-qrk` | Rura osłonowa karbowana QRK 32/50 Flex, niebieska | Okablowanie | QRK 32-50 | m | 2,49 | 3,5 | 28,9% | wysoka | Zwykle tyle metrów co UTP (1091, 1093). |
| `nad-ebs-px200` | Nadajnik GSM EBS PX200NB-50 w obudowie z transformatorem | Łączność i nadajniki | EBS / PX200NB-50 | szt | 370 | 500 | 26,0% | wysoka | W 1089/1090 do otwierania bramy/szlabanu, w 1091/1093 obok czujek PIR (powiadomienie). |
| `nad-ebs-epx400` | Nadajnik alarmowy EBS EPX400-50 w obudowie z transformatorem | Łączność i nadajniki | EBS / EPX400-50 | szt | 580 | 670 | 13,4% | średnia |  |
| `alm-ebs-cpx230` | Centrala alarmowa EBS Callisto CPX230NWB | Alarm (SSWiN) | EBS / CPX230NWB | szt | 535 | 690 | 22,5% | średnia |  |
| `alm-ebs-obdna` | Obudowa z transformatorem EBS OBDNA-TS20 | Alarm (SSWiN) | EBS / OBDNA-TS20 | szt | 175 | 230 | 23,9% | średnia |  |
| `alm-ebs-kp32` | Klawiatura EBS KP32-9 do Callisto CPX230NWB, biała | Alarm (SSWiN) | EBS / KP32-9 | szt | 122 | 190 | 35,8% | średnia |  |
| `alm-ebs-pir11` | Czujka ruchu bezprzewodowa EBS PIR-11 (dualna) | Alarm (SSWiN) | EBS / PIR-11 | szt | 79 | 190 | 58,4% | średnia | W jednej ofercie dwie ceny: 100 i 190 przy tym samym koszcie 79. |
| `alm-satel-pnk1` | Przycisk napadowy podblatowy Satel PNK-1 | Alarm (SSWiN) | Satel / PNK-1 | szt | 19 | 25 | 24,0% | niska | Ilość 0 w ofercie (opcja wyłączona) — towar realny, ale nie sprzedany. |
| `alm-actii-syg` | Sygnalizator przewodowy Actii 110 dB | Alarm (SSWiN) | Actii | szt | 28 | 39 | 28,2% | średnia |  |
| `alm-pir-wired` | Czujka ruchu PIR przewodowa | Alarm (SSWiN) | — | szt | 26,79 | 69 | 61,2% | średnia | Bez producenta/modelu; ta sama cena 69/26,79 w 2 ofertach. |

Najwięcej uwagi wymagają:
- **WD Purple 1 TB:** cena 660 przy koszcie 560 wygląda na błąd.
- **Słup z kantówki:** koszt nieznany.
- **Megafon „SIP VOIP” bez modelu:** występuje w 4 ofertach, a koszt to zawsze 950, więc to konkretny model, którego nazwy brak.
- **Kamera Dahua HDW2449:** marża 10,8%.
- **Adapter PFA13G:** marża 3,2%.

### 3.3 Usługi do dodania do katalogu usług (13), pełne dane w `uslugi.csv`

| klucz | Nazwa | Kategoria / system | Jm | Rozliczenie | Koszt | Cena | Pewność | Uwagi |
|---|---|---|---|---|---|---|---|---|
| `u-montaz-kamery` | Montaż, uruchomienie i konfiguracja urządzenia CCTV (kamera, megafon) | montaz / cctv | szt | jednorazowo | 150 | 500 | średnia | Dwa zapisy w V-Tools („…KONFIGURACJA KAMER" i „MONTAŻ ORAZ URUCHOMIENIE"). Ilość = liczba kamer (+ megafony w 1093/1099). Stawki ryczałtowe (1800, 3500, 4500 za 1 szt.) pominięte w statystyce stawki. |
| `u-okablowanie` | Ułożenie okablowania | montaz / sieci | mb | jednorazowo | 0 (nieznany) | 5 | wysoka | Ilość zawsze = metry kabla UTP. |
| `u-montaz-sswin` | Montaż i uruchomienie systemu SSWiN | montaz / sswin | kpl | jednorazowo | 0 (nieznany) | 700 | niska | Jedno wystąpienie (ryczałt 700). |
| `u-halogen` | Montaż halogenu (doświetlenie) | montaz / cctv | szt | jednorazowo | 0 (nieznany) | 250 | średnia | Jedna oferta (oba warianty), sam halogen nie występuje jako towar. |
| `u-nadajnik-brama` | Uruchomienie nadajnika GSM sterującego bramą / szlabanem | uruchomienie / kd | szt | jednorazowo | 0 (nieznany) | 100 | niska | Koszt 500 przy cenie 100 (marża −400%) — błąd danych w V-Tools; koszt własny do ustalenia. |
| `u-dojazd-km` | Dojazd na obiekt | serwis / — | km | jednorazowo | 0 (nieznany) | 3 | średnia | 3 zł/km (1091). Cennik serwisowy ma 1,80 zł/km — ustalić, czy to świadomie różne stawki. |
| `u-nocleg` | Nocleg ekipy montażowej | inne / — | szt | jednorazowo | 0 (nieznany) | 150 | niska | 150 (1091) vs 500 (1090) — różna jednostka (os./ekipa?). |
| `u-materialy` | Materiały instalacyjne (ryczałt) | inne / — | kpl | jednorazowo | 100 | 500 | średnia | Drobnica w ryczałcie 500/1000; koszt 100 lub 0. Usługa, nie towar — nie ma czego trzymać na stanie. |
| `a-obchody` | Abonament: wideo obchody (3 obchody w nocy) | abonament / cctv | kam./mies. | miesięcznie | 10 | 30 | średnia | Cena rośnie z liczbą kamer; koszt 80/mies. stały. Proponowana stawka 30 zł za kamerę/mies. (550/19=28,9; 200/8=25; 250/7=35,7). Koszt 10 = 80 zł/mies. rozłożone na typowe 8 kamer. |
| `a-weryfikacja` | Abonament: wideoweryfikacja alarmów | abonament / cctv | kam./mies. | miesięcznie | 10 | 70 | średnia | Cena rośnie z liczbą kamer; koszt 80/mies. stały. Proponowana stawka 70 zł za kamerę/mies. (1368/19=72; 600/8=75; 250/7=35,7). Koszt 10 = 80 zł/mies. rozłożone na typowe 8 kamer. |
| `a-lte` | Abonament: internet LTE | abonament / sieci | mies. | miesięcznie | 0 (nieznany) | 100 | wysoka | 100 we wszystkich 3 ofertach; koszt 0 w V-Tools = nie wpisany. |
| `a-gi` | Abonament: grupa interwencyjna | abonament / — | mies. | miesięcznie | 0 (nieznany) | 100 | wysoka | 100 (CCTV) / 90 (SSWiN); koszt nie wpisany — realny koszt jest w module Grupy interwencyjne. |
| `a-sswin` | Abonament: monitorowanie sygnałów alarmowych SSWiN | abonament / sswin | mies. | miesięcznie | 0 (nieznany) | 100 | średnia | Jedno wystąpienie. |

Abonamenty obchodów i wideoweryfikacji są w propozycji **za kamerę** (jm „kam./mies.”). Uzasadnienie i alternatywę opisuje pytanie P3.

### 3.4 Pozycje, których NIE proponuję seedować

| Pozycja | Oferty | Dlaczego |
|---|---|---|
| Adapter montażowy do kamer (bez modelu) | 1090 | Niejednoznaczny: brak producenta i modelu. Na ofercie dobiera się adapter właściwy dla kamery (PFA13G, Kenik). |
| Dojazd — ryczałt (600, jm „KM”, ilość 1) | 1090 | Ryczałt dla konkretnego obiektu. Stawka za km jest w katalogu jako usługa „Dojazd na obiekt”. |
| Prace ziemne (6000 / 8000 ryczałtem) | 1099 | Zależne od obiektu, więc to pozycja ręczna. W cenniku serwisowym są już „PRACE ZIEMNE” po 24 zł/mb (patrz §3.5). |
| Montaż automatyki bramowej (8000 / 12 000, koszt 4000) | 1090 | Podwykonawstwo wyceniane per obiekt, jednorazowe. |
| Nagłówki grup („URZĄDZENIA SYSTEMU CCTV”, „Wariant I…”) | wszystkie | To sekcje, a nie pozycje. W CRM odpowiada im tytuł sekcji. |

### 3.5 Konflikty z tym, co już jest lub może być w bazie
- **Magazyn i pakiety na produkcji:** puste według właściciela, więc konfliktów nie ma. Seed i tak sprawdza duplikaty (§5).
- **Usługi (`services`) na produkcji:** w kodzie **nie ma seeda usług uruchamianego przy starcie ani w migracjach**:
  - przy starcie (`src/index.ts`) zakładany jest tylko „Magazyn główny”,
  - migracja `0040` zakłada tylko „Cennik podstawowy” w `price_lists`,
  - jedyne wstawienia do `services` to formularz w UI (`POST /api/services`) i generator danych deweloperskich `scripts/seed-dev/offers.ts`. Ten ostatni ma znacznik „[dane deweloperskie]” i nie powinien być uruchamiany na produkcji.

  Na produkcji usługi będą więc puste, **chyba że ktoś dodał je ręcznie w UI**. Bez dostępu do produkcji tego nie stwierdzę. Dlatego tryb na sucho pokazuje istniejące wiersze.
- **Cennik serwisowy (`price_list`) to inny katalog** (stawki RBH i km do automatu protokół → wycena). Zasila go ręczny `scripts/seed-pricelist.ts`: 10 pozycji, wykonuje się tylko przy pustej tabeli, nie uruchamia się sam. Zbieżne nazwy:
  - KABEL UTP KAT 5E. (3 zł/mb),
  - PESZEL (4,20),
  - PRACE ZIEMNE (24 zł/mb),
  - DOJAZD (1,80 zł/km wobec **3 zł/km** w ofercie 1091).

  Nie dublujemy ich w `services`, z wyjątkiem dojazdu (rozbieżność stawek to pytanie P5). Kabel i rura idą do magazynu, bo to towar z ruchem magazynowym.
- **Magazyny i lokalizacje:** „Magazyn główny (MAG)” powstaje sam przy pierwszym starcie. Seed towarów go nie potrzebuje, bo kartoteka nie ma FK do magazynu; seed nie tworzy też stanów (żadnych PZ).

---

## 4. Propozycja pakietów

**Czym są „pakiety” w tej aplikacji:** to istniejący byt, czyli **biblioteka pakietów ofertowych** (`offer_packages` + `offer_package_items`, zakładka „Pakiety” w `/technical/oferty`, logika rozwijania w `src/lib/offer-packages.ts`). Pakiet to **przepis na sekcję oferty**: dodanie go do oferty rozwija pozycje na `offer_items` w nowej sekcji (`offer_sections.package_id`, `params`). Możliwości:
- **parametryczny**: ilość = `qty_base + qty_per_param × parametr`, z zaokrągleniem w górę,
- **sloty**: wybór modelu zależnie od zakresu parametru, np. rejestrator 16-kanałowy przy 1–16 kamerach i 32-kanałowy powyżej,
- **stały**,
- pozycje z magazynu, z usług albo ręczne,
- opcjonalne nadpisanie ceny (`unit_price_override`),
- `billing` jednorazowy lub miesięczny.

Każda pozycja ma jeden `paramKey`, a pakiet może mieć kilka parametrów. **Model wystarcza dla wszystkich proponowanych pakietów, bez migracji.**

**Uczciwie o próbie:** to 6 ofert, w tym jedna SSWiN i jedna modernizacja z automatyką. Wzorce oznaczone jako „wysoka” powtarzają się w 3–5 ofertach z identycznymi modelami lub ilościami. Pozostałe to domysł z 1–2 przypadków.

Ceny poniżej to cena przy parametrach domyślnych z katalogowymi cenami z §3, czyli cena „liczona ze składników”. „Porównanie” to suma tych samych pozycji (lub ich odpowiedników w tej samej roli) w danej ofercie wobec wyniku pakietu przy jej parametrach.

| # | Pakiet | Tryb / parametry (domyślnie) | Skład (ilości) | Cena przy domyślnych | Wystąpił w | Porównanie z ofertami | Pewność |
|---|---|---|---|---|---|---|---|
| 1 | **CCTV Kenik — system kamerowy IP** (budowa / obiekt ekonomiczny) | param.: kamery (8, 1–32), megafony (1) | slot Rejestrator: Kenik 16 kan. (1–16) / 32 kan. (17–32); slot Dysk: 6 TB ×1 (1–16) / ×2 (17–32); kamera Kenik KG-4430 ×kamery; adapter Kenik ×kamery; switch Pulsar SG64H ×⌈kamery/4⌉; Netgear GS105 ×1; szafa 4U ×1; UPS 1500 ×1; megafon ×megafony; montaż ×(kamery+megafony); materiały ×1 | **12 417 zł** (koszt 7 181, marża 42%) | 1093, 1091 | 1093 (8 kam.): **0,0%**; 1091 (19 kam.): −17% (tam montaż po 800 i 6 switchy) | wysoka (skład), średnia (proporcje) |
| 2 | **CCTV Hikvision — system kamerowy IP z AI** | param.: kamery (6, 1–16), megafony (1) | NVR DS-7616NXI-K2 ×1; dysk 6 TB ×1; kamera iDS-2CD5T47G2 ×kamery; Pulsar SG64H ×⌈kamery/4⌉; Netgear GS108 ×1; szafa 4U ×1; UPS ×1; megafon Hikvision ×megafony; montaż ×(kamery+megafony); materiały ×1 | **16 650 zł** (koszt 10 796, marża 35%) | 1103, 1099 (oba warianty), częściowo 1089 | 1103: −5%; 1099-I: −3%; 1099-II: −25% (wariant „bez abonamentu”) | średnia (infrastruktura różni się między 1099 i 1103) |
| 3 | **Okablowanie zewnętrzne CCTV** | param.: metry UTP (250), metry w rurze z zasilaniem (0) | UTP 5e zewn. ×metry; ułożenie okablowania ×metry; rura QRK 32/50 ×metry_rura; przewód BIT 500 2×1 ×metry_rura | **1 875 zł** (250 m) | 1091, 1093, 1099, 1103, 1090 | 1091: **0,0%**; 1090: −6%; 1093: +63% (brak usługi ułożenia, tańszy kabel); 1103: +67% (ułożenie po 2 zł) | wysoka (UTP = ułożenie 1:1 w 4/5), średnia (rura + przewód) |
| 4 | **Słupy kamerowe stalowe 4 m do ogrodzenia** | param.: słupy (4), kamery na słupach (4) | słup stalowy 4 m ×słupy; uchwyt ASUP ×kamery_na_slupach | **1 880 zł** | 1093, 1089 | 1093 (4 słupy, 8 kamer): **0,0%** | średnia |
| 5 | **Abonament: Zdalny Dozór Wideo** | param.: kamery (8, 1–64); miesięczny | wideo obchody ×kamery (30 zł); wideoweryfikacja ×kamery (70 zł); internet LTE ×1 (100); grupa interwencyjna ×1 (100) | **1 000 zł/mies.** | 1091, 1093, 1103 (3/3 ofert z abonamentem CCTV) | 1091: −0,8%; 1093: **0,0%**; 1103: +29% (tam ok. 71 zł/kamerę) | wysoka (skład), średnia (stawka za kamerę) |
| 6 | **Ochrona obwodowa: czujki PIR z nadajnikiem GSM** | param.: czujki (2) | nadajnik EBS PX200NB ×1; czujka PIR przewodowa ×czujki; akumulator 12 V 7 Ah ×1 | **688 zł** | 1093, 1103 (1091 bez czujek) | 1093: −44% (tam 2 nadajniki i 2 akumulatory); 1103: −20% (droższy nadajnik EPX400) | niska |
| 7 | **Sterowanie bramą / szlabanem przez GSM** | stały | nadajnik EBS PX200NB ×2; uruchomienie nadajnika ×1 | **1 100 zł** | 1089, 1090 | 1089: **0,0%** | niska |
| 8 | **SSWiN EBS Callisto — system alarmowy** | param.: czujki (2) | centrala CPX230NWB, obudowa OBDNA-TS20, akumulator, klawiatura KP32-9, czujka PIR-11 ×czujki, sygnalizator Actii, montaż SSWiN ×1 | **2 279 zł** | 1092 | +4% | niska (1 oferta) |
| 9 | **Abonament: monitorowanie SSWiN z grupą interwencyjną** | stały; miesięczny | monitoring sygnałów ×1 (100); grupa interwencyjna ×1 (100) | **200 zł/mies.** | 1092 | +5% (tam GI 90 zł) | niska (1 oferta) |
| 10 | **Łącze radiowe: para mostów Wi-Fi Ruijie** | stały | most Ruijie RG-EST100-E ×2 | **620 zł** | 1099, 1090 | 1099-I: **0,0%**; 1099-II: −26% | niska |

**Jak składa się typową ofertę „CCTV na budowie” z tych klocków:** to wzorzec 1091, 1093 i 1103, czyli 3 z 6 ofert. Sekcje:
- sekcja „CCTV” z pakietu 1 lub 2,
- sekcja „Okablowanie” z pakietu 3,
- sekcja „Słupy” z pakietu 4, ewentualnie z ręczną zamianą typu słupa,
- opcjonalnie sekcja „Czujki PIR” z pakietu 6,
- sekcja „Abonament” z pakietu 5 z tą samą liczbą kamer,
- dojazd, nocleg i prace ziemne jako pozycje z katalogu usług albo ręczne.

**Odrzucone pomysły na pakiety:**
- **Węzeł rejestracji jako osobny pakiet** (szafa + UPS + NVR + dysk + switch). Występuje w 4 ofertach, ale zawsze razem z kamerami tej samej marki, więc wchodzi w pakiety 1 i 2. Osobny pakiet dublowałby slot rejestratora.
- **Pakiet słupów z fundamentem** (1099) i **słupów z kantówki** (1091). Mamy po jednym przypadku, więc to zamiana pozycji słupa w sekcji z pakietu 4.
- **Modernizacja** (1089, 1090). Mieszanina zależna od obiektu, bez powtarzalnego składu.

---

## 5. Jak to wdrożyć

### 5.1 Co seed musi mieć wcześniej w pustej bazie (zależności)
Sprawdzone w `src/db/schema.ts` i walidacji tras:

| Tabela | Wymaga | Stan na pustej produkcji |
|---|---|---|
| `warehouse_items` | nic: `category`, `manufacturer` i `unit` to wolny tekst, bez FK i słowników; `sku` UNIQUE (nullable) | — |
| `services` | nic poza wartościami z enumów: `category` ∈ montaz/uruchomienie/konfiguracja/serwis/projekt/abonament/inne, `system` ∈ cctv/sswin/kd/ppoz/sieci/inne lub NULL | — |
| `offer_packages` | `category` ∈ cctv/sswin/kd/wideoweryfikacja/wideorecepcja/ofi/gi/abonament/inne, `mode`, `params` jako JSON | — |
| `offer_package_items` | **FK `package_id`, `warehouse_item_id`, `service_id`**, czyli towary i usługi muszą istnieć wcześniej; sloty bez nakładających się zakresów (`assertSlotRangesSane`); zakres tylko ze slotem | kolejność: towary → usługi → pakiety |
| `warehouses` | niepotrzebne do seeda (zero stanów) | „Magazyn główny” zakłada się sam przy starcie |
| `price_lists` / `price_list` | niepotrzebne (cennik serwisowy to osobny katalog) | „Cennik podstawowy” z migracji 0040 |
| `app_settings` `company.warehouse_markup` | nie blokuje, ale przy 0% towar **bez** `sale_price` sprzedaje się po cenie zakupu | seed ustawia `sale_price` jawnie; narzut dla przyszłych towarów i próg marży właściciel ustawia w Ustawieniach (P6) |
| `users` | nic: `created_by` i `updated_by` to tekst, a nie FK | seed wpisze np. `seed:vtools-2026-11` |

Nie są potrzebni dostawcy (`warehouse_item_sources` są opcjonalne) ani jednostki czy stawki VAT (brak słowników).

### 5.2 Mechanizm: nowy, samodzielny skrypt na wzór `scripts/seed-offer-texts.ts`
- **Plik:** `scripts/seed-katalog-vtools.ts`. Dane przy skrypcie w `scripts/data/seed-katalog-vtools/` jako kopia zatwierdzonych `magazyn.csv`, `uslugi.csv` i `pakiety.json`, po przejrzeniu przez właściciela. Do CSV wystarczy prosty parser albo konwersja do JSON przy zatwierdzeniu, bez nowych zależności.
- **Bez API i bez migracji.** Bezpośrednio przez `db` i `schema` (jak `seed-offer-texts.ts`) w **jednej transakcji** better-sqlite3. Pozycje pakietów walidować tą samą logiką co trasa: wyciągnąć `parsePackageItems` do `src/lib` albo wywołać ją przez wspólny moduł, żeby nie zapisać pakietu, którego API by nie przyjęło. Seed **nie dotyka** `warehouse_markup` ani innych ustawień.
- **Kolejność:** (1) towary, (2) usługi, (3) pakiety. `ref` w pakietach jest rozwiązywany na id po kroku 1 i 2: najpierw po `sku`, potem po `manufacturer_code`, potem po nazwie.
- **Idempotencja, czyli „nie dotyka istniejących wierszy”:**
  - towar jest pomijany, jeśli istnieje wiersz (także zarchiwizowany) o tym samym `sku` **albo** `manufacturer_code` (porównanie bez wielkości liter i spacji) **albo** nazwie (lower/trim); takie trafienie trafia do raportu jako „już jest: #id, nazwa”,
  - usługa jest pomijana przy tej samej nazwie (lower/trim),
  - pakiet jest pomijany przy tej samej nazwie; jeśli którykolwiek `ref` nie rozwiązuje się na id, pakiet jest pomijany z ostrzeżeniem, a pozostałe idą dalej,
  - żadnego UPDATE ani DELETE: ponowne uruchomienie dokłada tylko brakujące wiersze; skrypt nie ma trybu `--reset`.
- **Tryb na sucho jest domyślny.** Bez `--apply` skrypt otwiera transakcję, liczy plan i drukuje raport:
  - ile towarów, usług i pakietów doda,
  - które pominie i dlaczego,
  - które `ref` są nierozwiązane,
  - ceny pakietów przy domyślnych parametrach,
  - ostrzeżenia: towar bez ceny zakupu, marża poniżej progu.

  Na koniec robi rollback. `--apply` wykonuje to samo i commituje.
- **Bezpiecznik:** skrypt drukuje `DB_PATH` (z `ALFA_DB_PATH` lub `./data/alfa.db`) i liczności tabel przed planem.

### 5.3 Uruchomienie na produkcji (Dokploy, jeden serwis z Dockerfile, wolumen `/app/data`)
`Dockerfile` kopiuje `scripts/` do obrazu, a `tsx` jest w zależnościach runtime, bo obraz robi `npm ci` z devDependencies. Skrypt będzie więc dostępny po zwykłym deployu commita, który go zawiera.
1. **Kopia bazy:** Panel admina → utrzymanie bazy → pobranie kopii (`GET /api/admin/maintenance/download`, online backup; patrz `docs/MAINTENANCE-I-BACKUP.md`).
2. Dokploy → serwis → **Terminal** (albo na hoście `docker exec -it <kontener> sh`). Katalog roboczy to `/app`.
3. Na sucho: `npx tsx scripts/seed-katalog-vtools.ts`. Przeczytać raport, przede wszystkim „pominięte, bo już są”.
4. Zapis: `npx tsx scripts/seed-katalog-vtools.ts --apply`.
5. Sprawdzić w UI: Magazyn → Towary, Usługi, Oferty → Pakiety. Złożyć testową ofertę z pakietów 1, 3 i 5 i porównać z 1093 (powinno wyjść 12 417 + część okablowania i 1000 zł/mies.).

Restart aplikacji nie jest potrzebny: dane są czytane przy każdym żądaniu, a zapis przez osobny proces jest bezpieczny w WAL z `busy_timeout`.

### 5.4 Szacunek pracy
- Akceptacja i poprawki danych przez właściciela (CSV, JSON): 1–2 h jego czasu.
- Skrypt seeda z trybem na sucho, walidacją pakietów wspólną z trasą i testem na kopii bazy (`scripts/test-on-copy.ts`): ok. **0,5–1 dnia** pracy jednego agenta, łącznie z testem idempotencji (dwa uruchomienia i porównanie liczności).
- Bez migracji i bez zmian w UI.

### 5.5 Import oferty V-Tools do szansy (`lead_external_offers`): ocena wykonalności
**Wykonalne, ale tylko jako „podpowiedź z pliku”, a nie pełny automat.** Biblioteka `xlsx` (SheetJS) jest już w zależnościach. Pola:

| Pole `lead_external_offers` | Z pliku? | Jak |
|---|---|---|
| `number` | **tak** | z nazwy pliku `oferta_<nr>_…`. Tylko z nazwy, w arkuszu go nie ma, więc zmiana nazwy pliku gubi numer. |
| `offer_date` | **nie** | data w nazwie to data eksportu; trzeba ją wpisać ręcznie albo przyjąć datę eksportu z ostrzeżeniem |
| `monthly_net` | **tak, heurystycznie** | suma pozycji „ABONAMENT MIESIĘCZNY:” lub suma grupy z „Abonament” w tytule. Działa w 4 z 4 ofert z abonamentem; w 1092 abonamenty leżą poza grupą, ale heurystyka po nazwie pozycji je łapie. |
| `setup_net` | **tak, z zastrzeżeniem** | suma `WartośćSPR` pozycji nieabonamentowych. **Warianty (1099) trzeba wybrać ręcznie**, bo eksport nie oznacza alternatyw. Dwa obiekty w 1090 sumujemy. |
| `camera_count` | **tak, heurystycznie** | suma ilości pozycji z „KAMERA” w nazwie; poprawnie w 6 z 6 ofert, z ryzykiem przy nowych nazwach. Pewniej: liczyć towary dopasowane do kategorii „Kamery” w katalogu po seedzie. |
| `contract_months` | **nie** | brak w eksporcie |
| `description` | **częściowo** | tytuł z metadanych pliku („<handlowiec> &#124;&#124; <obiekt>”); część po `||` jako opis |

**Rekomendacja:** w oknie „Oferta z V-Tools” dodać „Wczytaj z pliku xlsx”. Okno wypełnia numer, kwoty i liczbę kamer; użytkownik potwierdza datę, okres umowy i wybór wariantu. Praca: ok. 0,5 dnia (parser czysty i testowalny na tych 6 plikach jako fiksturach, po zanonimizowaniu metadanych). Pełny import pozycji do oferty CRM (pozycja po pozycji, z dopasowaniem do katalogu) jest możliwy dopiero po seedzie. Dopasowanie po kodzie producenta zadziała dla ok. 80% sprzętu (modele są w nazwach), ale usługi i pozycje opisowe wymagają mapy aliasów, czyli kolumny `warianty_zapisu` z CSV. To większa praca (2–3 dni) i warto ją odłożyć do decyzji o wygaszeniu V-Tools.

---

## 6. Pytania do właściciela (z rekomendacją)

- **P1. Ceny w ofertach to cennik katalogowy czy ceny „pod klienta”?** W 1099 ten sam zakres jest w sumie o 28% droższy w wariancie bez abonamentu (pozycje od +7% do +71%).
  *Rekomendacja:* w katalogu cena standardowa (z ofert z abonamentem lub najczęstsza, jak w CSV). Wariant „bez abonamentu” robić rabatem ujemnym, czyli dopłatą, albo `unit_price_override` w osobnym pakiecie, zamiast drugiej ceny w kartotece.
- **P2. Pakiety: cena liczona ze składników czy stała?**
  *Rekomendacja:* liczona ze składników (`unit_price_override = NULL`). Zmiana ceny towaru w magazynie przelicza wtedy pakiety, a „Przelicz ceny” na ofercie działa. Cenę stałą zostawić tylko dla abonamentu ZDW, jeśli ma być „od kamery” niezależnie od katalogu.
- **P3. Abonament ZDW: stawka za kamerę czy ryczałt za obiekt?** Dane: ok. 100 zł/kamerę za obchody i weryfikację (1091, 1093), 71 zł (1103), plus stałe 100 zł LTE i 100 zł GI. Koszt V-Tools to 80 + 80 zł/obiekt.
  *Rekomendacja:* za kamerę (30 obchody + 70 weryfikacja), z kosztem umownym 10 zł/kamerę. Kwoty z 1103 traktować jako rabat negocjacyjny.
- **P4. Czy kolor kamery (`-BLACK`) to osobny towar w magazynie?** Koszty się różnią (370 wobec 437, 755 wobec 990).
  *Rekomendacja:* tak, osobny indeks, jeśli magazyn ma liczyć stany. Na start seedujemy wersję podstawową, a `-BLACK` dokłada się importem ze sklepu (wtyczka), gdy pierwszy raz trafi na PZ.
- **P5. Dojazd 3 zł/km (oferta) wobec 1,80 zł/km (cennik serwisowy):** dwie świadome stawki (montaż wobec serwisu) czy jedna?
  *Rekomendacja:* dwie. W usługach ofertowych 3 zł/km, a cennik serwisowy zostaje bez zmian, bo automat protokół → wycena go używa.
- **P6. Narzut domyślny dla towarów spoza seeda** (`company.warehouse_markup`, dziś 0%) i próg ostrzeżenia marży (dziś 0%).
  *Rekomendacja:* narzut 30–35% (mediana narzutu proponowanego katalogu to 32,5%, a licząc każde wystąpienie w ofertach 42%) i próg marży 20%, ustawione ręcznie w Ustawieniach. Seed tego nie zmienia.

---

## 7. Największe niepewności
1. **Próba to 6 ofert, a w praktyce 4 profile.** Pakiety 6–10 to domysły z 1–2 przypadków; warto je zasiać jako `active = 0` (szkic) albo zostawić do akceptacji.
2. **Ceny zakupu się rozjeżdżają** (dysk 6 TB: 905 lub 510,64; UPS: 366,67 lub 287,63; switch Pulsar: 310–348). Wybrana wartość to typowa, a nie najnowsza. Przed pierwszą ofertą przejść kartotekę wskaźnikiem wieku ceny albo odświeżyć ceny importem ze sklepów.
3. **Brak kosztu robocizny i abonamentów** (w V-Tools wpisany jako 0). Usługi dostaną `cost = 0` jako „zadeklarowane zero”, więc marże ofert będą zawyżone, dopóki właściciel nie wpisze kosztów (zwłaszcza GI i LTE: realny koszt GI jest w module Grupy interwencyjne).
4. **Megafon „SIP VOIP” bez modelu** występuje w 4 ofertach; trzeba ustalić, co to za urządzenie.
5. **1092 ma rozjechane grupowanie**, więc kwoty tej oferty są niepewne.

## 8. Notatka o bazie dev (`data/alfa.db`, odczyt read-only)
- **Stan:**
  - `warehouse_items` ma 6 wierszy: 1 diagnostyczny „DIAG Kamera IP Dahua IPC-HFW2431S” oraz 5 z testów importu ze sklepów (Tiandy TC-C320N, uchwyt STG-PFA156, 4S-707, Bosch ASD, extender HDMI), wszystkie bez ceny sprzedaży,
  - `services` ma 1 wiersz („DIAG Montaż kamery”),
  - `offer_packages` ma 0 wierszy, `price_list` 10, `warehouses` 1.
- **Pokrycie z ofertami: zero.** Żaden model z ofert nie występuje w dev.
- **Co warto przenieść:** nic z danych. Z dev warto wziąć jedynie konwencję kategorii („Kamery”, „Akcesoria”) i to, że importy ze sklepów wypełniają `manufacturer_code`, z którego korzysta idempotencja seeda.
- Generator `scripts/seed-dev/offers.ts` ma własny, **fikcyjny** katalog usług i pakietów. Nie jest wzorcem cen i nie wolno go uruchamiać na produkcji.
