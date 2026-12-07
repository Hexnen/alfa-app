# Podgląd linków w komunikatorach (Open Graph)

Stan: 2026-12-07, niezacommitowane.

## Problem

Link do aplikacji i link do wydarzenia dla podwykonawcy (`/u/:token`) wklejony w WhatsApp, SMS,
Teams, Messenger czy Outlook pokazywał się jako goły adres — bez opisu, logo i kontekstu.
Komunikatory budują kartę z meta tagów `<head>` pobranego HTML-a i **nie wykonują JavaScriptu**,
a SPA ma jeden `index.html` z tytułem „Alfa Group - System Wdrozen”.

## Rozwiązanie

| Element | Gdzie |
|---|---|
| Meta ogólne (title, description, Open Graph, `twitter:card`), blok między `<!--link-meta:start-->` a `<!--link-meta:end-->` | `frontend/index.html` |
| Obrazek 1200×630 z logo | `frontend/public/og-image.png` (generator: `scripts/make-og-image.ts`) |
| Podmiana bloku per ścieżka przy serwowaniu `index.html` | `src/lib/link-meta.ts` (`injectLinkMeta`) |
| Wpięcie w serwowanie, ETag | `src/lib/static-assets.ts` (`mountStatic`, 4. parametr `transformIndexHtml`, domyślnie `injectLinkMeta`) — `src/index.ts` bez zmian |
| Tytuł karty przeglądarki na `/u/:token` | `frontend/src/technik/pages/Udostepnione.tsx` („Montaż · 11 grudnia, 09:00 · Alfa Group”) |
| Testy | `npx tsx scripts/test-on-copy.ts scripts/test-link-meta.ts` |

Ścieżki z własnym opisem:

- `/u/:token` — `og:title` = „Rodzaj · termin · miejscowość”, np. „Montaż · pt. 11 grudnia, 9:00 · Kraków”
  (całodniowe bez godziny, inny rok z rokiem). Opis zależy od `can_work`:
  z pracą — „…dodać notatki i zdjęcia oraz oznaczyć rozpoczęcie i zakończenie prac”, bez — „…zobaczyć szczegóły i termin”.
- `/formularz/zlecenie` — „Zgłoś zlecenie · Alfa Group”.
- `/oferta/:token` — ogólne „Oferta · Alfa Group” (treści oferty nie czytamy).
- wszystko inne — „Alfa Group · System Wdrożeń”.

## Prywatność (`/u/:token`)

Kartę widzi każdy w czacie i serwer komunikatora (crawler). Dlatego w meta jest **tylko**:
rodzaj prac, termin, miejscowość. Miejscowość: `objects.city` obiektu wydarzenia, a bez obiektu —
miasto po kodzie pocztowym w `location` („…, 30-001 Kraków”); bez kodu pocztowego **nie zgadujemy**
(w lokalizacji bywa ulica, nazwa firmy, nazwisko). Nigdy: tytuł wydarzenia, nazwa klienta/obiektu,
adres, telefon, kwoty, opis, notatki, imię odbiorcy linku, sam token (`og:url` dla linków z tokenem
nie jest wstawiany).

Nieważny format, nieznany, wygasły, odwołany link, usunięte **lub odwołane (`cancelled`)** wydarzenie
→ meta identyczne bajt w bajt jak dla zmyślonego tokenu (test to sprawdza) — nie zdradzamy, że token
istniał. Odczyt przez `lookupShareToken` — crawler nie podbija licznika otwarć. Tokenu nie logujemy;
błąd bazy przy podglądzie → meta ogólne, aplikacja i tak się otwiera. Wszystkie wartości są
escapowane (`escapeHtml`).

## Adres bazowy (og:image musi być bezwzględny)

Tylko z konfiguracji, jak w mailach: `appBaseUrl()` — „Adres aplikacji” (Administracja → Poczta,
`mail.app_url`), zapasowo env `APP_PUBLIC_URL`. **Nigdy z nagłówków żądania** (trasa publiczna —
podstawiony `Host` trafiłby do cudzego podglądu). Bez konfiguracji `og:image` zostaje względne
(`/og-image.png`) i brak `og:url` — część komunikatorów to rozwiąże, ale WhatsApp/Facebook mogą
pokazać kartę bez obrazka. **Po wdrożeniu ustaw „Adres aplikacji”** (to samo ustawienie co dla maili).

## Cache i ETag

`index.html` jest teraz zależny od ustawień, nie tylko od pliku, więc ETag `/`, `/index.html`
i tras SPA liczony jest z wynikowej treści (`W/"h-<sha1>"`), `Cache-Control: no-cache`, 304 na
`If-None-Match`. `/u/*` jak dotąd: `no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`,
bez ETagu. `/` i `/index.html` obsługuje `serveIndex` przed `serveStatic` (inaczej poszedłby surowy plik).
`og-image.png` leci z cache na dobę (reguła obrazków spoza `/assets/`).

## Dev vs prod

- **Prod (Docker/Dokploy):** backend serwuje `frontend/dist` i wstrzykuje meta — wszystko działa.
- **Dev na Vite (:4000/:5173):** Vite serwuje `frontend/index.html` sam, bez backendu — widać
  statyczny blok zapasowy (meta ogólne, `og:image` względne). Komunikatory i tak nie dotrą do devu.
- **Dev backend (:4001)** serwuje `./frontend/dist` (gitignorowany build lokalny) — do sprawdzenia
  podglądu: `cd frontend && npx vite build`, potem `./alfa restart` (watcher nie zawsze przeładowuje).

Sprawdzenie lokalne (token z modala „Udostępnij”):

```bash
curl -s -A "WhatsApp/2.23.20.0" http://127.0.0.1:4001/u/<token> | sed -n '/link-meta:start/,/link-meta:end/p'
curl -s -A "facebookexternalhit/1.1" http://127.0.0.1:4001/ | grep og:
```

## Test po wdrożeniu i odświeżanie cache podglądów

1. Ustaw „Adres aplikacji” (https://…), sprawdź `curl -s https://<adres>/ | grep og:image` — ma być bezwzględny.
2. Debuggery: Facebook/Messenger/WhatsApp — https://developers.facebook.com/tools/debug/ („Scrape Again”
   odświeża cache Meta); LinkedIn — Post Inspector; ogólnie — opengraph.xyz.
   **Nie wklejaj tam prawdziwych linków `/u/…`** (token = uprawnienie) — testuj adres główny albo link
   testowy, który potem odwołasz.
3. WhatsApp trzyma podgląd danego adresu w cache po stronie urządzenia i serwera (dni); dla testu
   dopisz parametr (`/?v=2`) albo użyj nowego linku. Nowe linki `/u/…` są zawsze nowym adresem, więc
   ich to nie dotyczy. Teams/Outlook też cache’ują po URL — to samo obejście.
4. WhatsApp pokazuje obrazek, gdy jest pod HTTPS, ma < ~600 kB (nasz ~200 kB) i proporcje ~1.91:1.

## Obrazek

`scripts/make-og-image.ts` składa tło, logo (`alfa-logo.png`, 221 px — powiększone do 380, lekko
miękkie; lepszy byłby wektor/większy PNG logo) i napisy. Tekst rysuje librsvg, więc potrzebuje fontu
z polskimi znakami: `FONTCONFIG_FILE=<fonts.conf z <dir>/config/.fonts</dir>> npx tsx scripts/make-og-image.ts`
(na tej maszynie systemowy fontconfig jest pusty).
