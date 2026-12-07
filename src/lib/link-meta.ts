/**
 * PODGLĄD LINKU W KOMUNIKATORACH (Open Graph) — docs/PODGLAD-LINKOW.md.
 *
 * WhatsApp, Messenger, Teams, Outlook i podgląd SMS-ów pobierają wklejony adres i czytają
 * meta z `<head>` — JavaScriptu nie wykonują. SPA ma jeden `index.html`, więc kontekst
 * konkretnego linku trzeba wstawić PO STRONIE SERWERA, przy jego serwowaniu
 * (`mountStatic`, src/lib/static-assets.ts). Podmieniamy blok między znacznikami
 * `<!--link-meta:start-->` … `<!--link-meta:end-->` z frontend/index.html.
 *
 * ADRES BAZOWY — wyłącznie z konfiguracji (`appBaseUrl()`: „Adres aplikacji” w Administracja →
 * Poczta, zapasowo env `APP_PUBLIC_URL`), NIGDY z nagłówków żądania: to trasa publiczna,
 * a podstawiony `Host` trafiłby do podglądu oglądanego przez kogoś innego. Bez konfiguracji
 * `og:image` zostaje względne (część komunikatorów i tak je rozwiąże) i brak `og:url`.
 *
 * PRYWATNOŚĆ /u/:token — podgląd widzi każdy w czacie i crawler komunikatora. Wolno
 * pokazać tylko: rodzaj prac, termin i miejscowość (miasto obiektu albo miasto po kodzie
 * pocztowym w lokalizacji). NIGDY: nazwy klienta/obiektu, tytułu wydarzenia, adresu,
 * telefonu, kwot, notatek, imienia odbiorcy. Nieważny/wygasły/odwołany link, usunięte
 * albo odwołane wydarzenie → ogólne meta aplikacji, identyczne jak dla zmyślonego tokenu
 * (nie zdradzamy, że token istniał). Odczyt przez `lookupShareToken` — bez licznika otwarć
 * (crawler to nie odbiorca). Tokenu nie logujemy.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { appBaseUrl } from "./app-url.js";
import { lookupShareToken } from "./calendar-shares.js";
import { TYPE_LABELS } from "./calendar-labels.js";
import { zonedToday } from "./tz.js";

export const SITE_NAME = "Alfa Group";
export const DEFAULT_TITLE = "Alfa Group · System Wdrożeń";
export const DEFAULT_DESCRIPTION = "System obsługi zleceń, serwisu i montaży Alfa Group.";
export const OG_IMAGE_PATH = "/og-image.png";

export interface LinkMeta {
  title: string;
  description: string;
  /** Ścieżka kanoniczna (do `og:url`); `null` = bez `og:url` (np. linki z tokenem). */
  canonicalPath: string | null;
}

const START = "<!--link-meta:start-->";
const END = "<!--link-meta:end-->";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

const DEFAULT_META: LinkMeta = { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION, canonicalPath: "/" };

// ---------------------------------------------------------------------------
// Termin i miejscowość
// ---------------------------------------------------------------------------

const WEEKDAYS = ["niedz.", "pon.", "wt.", "śr.", "czw.", "pt.", "sob."];
const MONTHS_GEN = [
  "stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca",
  "lipca", "sierpnia", "września", "października", "listopada", "grudnia",
];

/**
 * „pt. 12 grudnia, 9:00” (całodniowe: „pt. 12 grudnia”; inny rok niż bieżący — z rokiem).
 * `startAt` to lokalny czas kalendarza („2026-12-12T09:00”), więc liczymy na samym tekście.
 */
export function formatWhen(startAt: string, allDay: boolean, today = zonedToday()): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(startAt);
  if (!m) return null;
  const [, y, mo, d, hh, mm] = m;
  const weekday = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d))).getUTCDay();
  const year = y !== today.slice(0, 4) ? ` ${y}` : "";
  const day = `${WEEKDAYS[weekday]} ${Number(d)} ${MONTHS_GEN[Number(mo) - 1]}${year}`;
  if (allDay || hh == null) return day;
  return `${day}, ${Number(hh)}:${mm}`;
}

/** Sama miejscowość — bez ulicy i numeru. Pusta/podejrzana → `null`. */
function cleanCity(raw: string | null | undefined): string | null {
  const city = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!city || city.length > 40 || /\d/.test(city)) return null;
  return city;
}

/**
 * Miasto z wolnego tekstu lokalizacji — TYLKO po kodzie pocztowym („…, 30-001 Kraków”).
 * Bez kodu nie zgadujemy: w lokalizacji bywa ulica, nazwa firmy albo nazwisko.
 */
export function cityFromLocation(location: string | null | undefined): string | null {
  const m = /\b\d{2}-\d{3}\s+([\p{L}][\p{L} .'-]{1,38}?)\s*(?:$|[,;(\n])/u.exec(location ?? "");
  return m ? cleanCity(m[1]) : null;
}

// ---------------------------------------------------------------------------
// Meta per ścieżka
// ---------------------------------------------------------------------------

function shareMeta(token: string): LinkMeta {
  let found: ReturnType<typeof lookupShareToken>;
  try {
    found = lookupShareToken(token);
  } catch {
    // Błąd bazy nie może wywrócić serwowania aplikacji (i nie logujemy tokenu).
    return DEFAULT_META;
  }
  if (!found) return DEFAULT_META;
  const { share, event } = found;
  if (event.status === "cancelled") return DEFAULT_META;

  let city: string | null = null;
  if (event.objectId != null) {
    const obj = db
      .select({ city: schema.objects.city })
      .from(schema.objects)
      .where(eq(schema.objects.id, event.objectId))
      .get();
    city = cleanCity(obj?.city);
  }
  if (!city) city = cityFromLocation(event.location);

  const parts = [TYPE_LABELS[event.type] ?? "Zlecenie", formatWhen(event.startAt, event.allDay), city].filter(
    (p): p is string => !!p
  );
  const description = share.canWork
    ? `Zlecenie od ${SITE_NAME} — otwórz, by zobaczyć szczegóły, dodać notatki i zdjęcia oraz oznaczyć rozpoczęcie i zakończenie prac.`
    : `Zlecenie od ${SITE_NAME} — otwórz, by zobaczyć szczegóły i termin.`;
  return { title: parts.join(" · "), description, canonicalPath: null };
}

/** Meta dla ścieżki żądania. Nieznane ścieżki → ogólne meta aplikacji. */
export function linkMetaFor(path: string): LinkMeta {
  const share = /^\/u\/([^/?#]+)\/?$/.exec(path);
  if (share) return shareMeta(share[1]);
  if (/^\/formularz\/zlecenie\/?$/.test(path)) {
    return {
      title: `Zgłoś zlecenie · ${SITE_NAME}`,
      description: "Formularz zgłoszenia montażu lub serwisu — wypełnij, a skontaktujemy się z Tobą.",
      canonicalPath: "/formularz/zlecenie",
    };
  }
  if (/^\/oferta\/[^/]+\/?$/.test(path)) {
    // Treści oferty nie czytamy — podgląd ma tylko powiedzieć, czym jest link.
    return {
      title: `Oferta · ${SITE_NAME}`,
      description: `Oferta przygotowana przez ${SITE_NAME} — otwórz, by zobaczyć szczegóły.`,
      canonicalPath: null,
    };
  }
  return DEFAULT_META;
}

// ---------------------------------------------------------------------------
// Render i wstrzyknięcie
// ---------------------------------------------------------------------------

/** Blok `<head>` dla meta i adresu bazowego (bez ukośnika na końcu; pusty = adresy względne). */
export function renderMetaBlock(meta: LinkMeta, baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const image = `${base}${OG_IMAGE_PATH}`;
  const t = escapeHtml(meta.title);
  const d = escapeHtml(meta.description);
  const img = escapeHtml(image);
  const lines = [
    `<title>${t}</title>`,
    `<meta name="description" content="${d}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${escapeHtml(SITE_NAME)}" />`,
    `<meta property="og:locale" content="pl_PL" />`,
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${d}" />`,
  ];
  if (base && meta.canonicalPath) {
    lines.push(`<meta property="og:url" content="${escapeHtml(base + meta.canonicalPath)}" />`);
  }
  lines.push(
    `<meta property="og:image" content="${img}" />`,
    ...(image.startsWith("https://") ? [`<meta property="og:image:secure_url" content="${img}" />`] : []),
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="Logo ${escapeHtml(SITE_NAME)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${d}" />`,
    `<meta name="twitter:image" content="${img}" />`
  );
  return `${START}\n    ${lines.join("\n    ")}\n    ${END}`;
}

/** Podmienia blok link-meta w `html`. Bez znaczników — HTML bez zmian. */
export function injectMetaBlock(html: string, block: string): string {
  const start = html.indexOf(START);
  const end = html.indexOf(END, start);
  if (start < 0 || end < 0) return html;
  return html.slice(0, start) + block + html.slice(end + END.length);
}

/** `index.html` z meta dla tej ścieżki (używane przez `mountStatic`). */
export function injectLinkMeta(html: string, path: string): string {
  let base = "";
  try {
    base = appBaseUrl();
  } catch {
    base = "";
  }
  return injectMetaBlock(html, renderMetaBlock(linkMetaFor(path), base));
}
