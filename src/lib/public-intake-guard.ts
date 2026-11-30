/**
 * Ochrona publicznego formularza zgłoszeń (`/formularz/zlecenie` → `POST /api/public/order-intake`)
 * przed spamem — bez usług zewnętrznych i bez nowych zależności (decyzja D3, błąd A17;
 * docs/FORMULARZ-PUBLICZNY-2026-11-30.md).
 *
 * Warstwy (każda osobno łatwa do obejścia, razem odsiewają automaty „strzelające” w formularz):
 *  1. ZNACZNIK FORMULARZA — `GET /public/order-intake/start` wydaje podpisany HMAC znacznik
 *     z czasem wydania i jednorazowym `nonce`. Zgłoszenie bez znacznika, z podrobionym, starszym niż
 *     `TOKEN_TTL_MS` albo wysłane szybciej niż `MIN_FILL_MS` od otwarcia formularza → odmowa.
 *     `nonce` zużywa się dopiero przy UDANYM zgłoszeniu (poprawka błędu walidacji tym samym
 *     znacznikiem przechodzi), NOWE zgłoszenie zużytym znacznikiem → odmowa (powtórka tego samego
 *     zgłoszenia dostaje jego numer z deduplikacji).
 *  2. POLE-PUŁAPKA (`website`) — niewidoczne dla ludzi i czytników ekranu; wypełnione → odmowa.
 *  3. ŚMIECI — link w polach nazw (osoba, firma, obiekt, kontakt) → odmowa. Liczba linków w uwagach to od
 *     2026-11-30 (retest P2) zwykły BŁĄD POLA (`notesLinksError`), nie odmowa: klient wkleja 1–3 linki do map.
 *  4. LIMITY — per IP (główny hamulec) i globalny jako „podwyższona ostrożność” (retest P3; src/routes/public.ts).
 *
 * Progi z env (opis: docs/FORMULARZ-PUBLICZNY-2026-11-30.md, „Antyspam”) — `PUBLIC_FORM_LIMITS` niżej.
 *
 * Odmowa nie zdradza mechanizmu: jeden komunikat `PUBLIC_INTAKE_REJECTED_MESSAGE` i kod
 * `PUBLIC_INTAKE_REJECTED`. Powód trafia tylko do logu serwera (bez danych osobowych —
 * skrót IP i nazwa reguły).
 *
 * Sekret HMAC: losowy, zapisywany raz w `app_settings` (`public_form.token_secret`) — przeżywa
 * restart, więc otwarty wczoraj formularz da się wysłać dziś. Zużyte `nonce` żyją w pamięci procesu (szybka
 * ścieżka i wyścig równoległych żądań), a TRWALE — skrót znacznika w dzienniku zlecenia (`activity_log`,
 * `field = public_intake_token`, src/routes/public.ts; retest P9: restart nie pozwala już użyć znacznika ponownie).
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getSetting, setSetting } from "./settings.js";

/** Najkrótszy czas od otwarcia formularza do wysłania. Człowiek przechodzi 4 kroki w > 30 s. */
export const MIN_FILL_MS = envMs("PUBLIC_FORM_MIN_FILL_SECONDS", 8);
/**
 * Retest P3: progi limitów formularza (env, liczby całkowite). Limit per IP jest głównym hamulcem; próg globalny
 * NIE odrzuca — włącza „podwyższoną ostrożność” (dłuższy minimalny czas wypełniania + ostrzeżenie dla admina).
 * Twardy sufit globalny jest wysoko (ochrona bazy przed zalewem z botnetu) i też zostawia ślad dla admina.
 */
export const PUBLIC_FORM_LIMITS = {
  /** Przyjęte zgłoszenia (i odmowy botowe) z jednego IP na godzinę. */
  perIpPerHour: envInt("PUBLIC_FORM_IP_PER_HOUR", 10),
  /** Przyjęte zgłoszenia ze wszystkich IP na godzinę, od których włącza się podwyższona ostrożność. */
  cautionPerHour: envInt("PUBLIC_FORM_CAUTION_PER_HOUR", 200),
  /** Twardy sufit przyjętych zgłoszeń na godzinę dla całego formularza (odmowa z kontaktem do biura). */
  hardPerHour: envInt("PUBLIC_FORM_HARD_PER_HOUR", 2000),
  /** Minimalny czas wypełniania w trybie podwyższonej ostrożności. */
  cautionMinFillMs: envMs("PUBLIC_FORM_CAUTION_MIN_FILL_SECONDS", 30),
  /** Otwarcia formularza (wydanie znacznika) z jednego IP na 10 minut — bez limitu globalnego. */
  startPerIpPer10Min: envInt("PUBLIC_FORM_START_PER_IP_PER_10MIN", 30),
  /** Linki w uwagach (więcej = błąd pola „Uwagi”, nie odmowa). */
  maxLinksInNotes: envInt("PUBLIC_FORM_MAX_LINKS_IN_NOTES", 5),
  /**
   * Retest runda 2 (R7): „szum” z jednego IP na 10 minut — błędy walidacji, powtórki duplikatu, „za wcześnie”, wygasły
   * albo powtórzony znacznik. Luźny (człowiek poprawia formularz kilka razy, nie 60), chroni serwer przed pętlą żądań.
   */
  noisePerIpPer10Min: envInt("PUBLIC_FORM_NOISE_PER_IP_PER_10MIN", 60),
} as const;

function envInt(name: string, def: number): number {
  const raw = process.env[name];
  const n = raw != null && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 ? n : def;
}
/** Ważność znacznika. Front pobiera nowy, gdy stary zbliża się do końca (powrót do karty po nocy). */
export const TOKEN_TTL_MS = envMs("PUBLIC_FORM_TOKEN_TTL_HOURS", 24, 3600_000);

/** Jedyny komunikat odmowy antyspamowej — ten sam dla każdej reguły (bez kontaktu; z kontaktem: `rejectionMessage`). */
export const PUBLIC_INTAKE_REJECTED_MESSAGE = "Nie udało się wysłać zgłoszenia — spróbuj ponownie za chwilę.";
export const PUBLIC_INTAKE_REJECTED_CODE = "PUBLIC_INTAKE_REJECTED";
/** Retest runda 2 (R1): zgłoszenie wysłane przed minimalnym czasem wypełniania — 425 z `retryAfterSeconds`, front czeka i ponawia. */
export const PUBLIC_INTAKE_TOO_EARLY_CODE = "PUBLIC_INTAKE_TOO_EARLY";
export const PUBLIC_INTAKE_TOO_EARLY_MESSAGE = "Wysyłamy zgłoszenie — to potrwa jeszcze kilka sekund.";

/**
 * Retest runda 2 (R6): komunikat odmowy z drogą wyjścia — „…spróbuj ponownie <kiedy> albo zadzwoń: X lub napisz: Y.”
 * Bez telefonu i e-maila — sam termin, bez „zadzwoń do nas” bez numeru; „zadzwoń” najwyżej raz.
 */
export function rejectionMessage(when: string, contact: { phone?: string | null; email?: string | null } = {}): string {
  const phone = (contact.phone ?? "").trim();
  const email = (contact.email ?? "").trim();
  const tail = phone && email ? ` albo zadzwoń: ${phone} lub napisz: ${email}` : phone ? ` albo zadzwoń: ${phone}` : email ? ` albo napisz: ${email}` : "";
  return `Nie udało się wysłać zgłoszenia — spróbuj ponownie ${when}${tail}.`;
}

const SECRET_KEY = "public_form.token_secret";

function envMs(name: string, def: number, unitMs = 1000): number {
  const raw = process.env[name];
  const n = raw != null && raw.trim() !== "" ? Number(raw.replace(",", ".")) : NaN;
  return Math.round((Number.isFinite(n) && n >= 0 ? n : def) * unitMs);
}

let cachedSecret: Buffer | null = null;
function secret(): Buffer {
  if (cachedSecret) return cachedSecret;
  let hex = getSetting(SECRET_KEY);
  if (!hex || !/^[0-9a-f]{64}$/.test(hex)) {
    hex = randomBytes(32).toString("hex");
    setSetting(SECRET_KEY, hex, null);
  }
  cachedSecret = Buffer.from(hex, "hex");
  return cachedSecret;
}

const b64u = (b: Buffer) => b.toString("base64url");
const sign = (payload: string) => b64u(createHmac("sha256", secret()).update(payload).digest());

/** Nowy znacznik formularza: `<iat ms>.<nonce>.<podpis>`. `now` — tylko dla testów (znacznik „sprzed minuty”). */
export function issueFormToken(now = Date.now()): string {
  const payload = `${now}.${b64u(randomBytes(12))}`;
  return `${payload}.${sign(payload)}`;
}

export type TokenCheck =
  | { ok: true; nonce: string; issuedAt: number }
  | { ok: false; reason: "missing" | "malformed" | "bad_signature" | "expired" | "future" }
  /** Retest runda 2 (R1): znacznik prawdziwy, tylko za wcześnie — `waitMs` = ile jeszcze odczekać (od wydania znacznika). */
  | { ok: false; reason: "too_fast"; waitMs: number };

/**
 * Twarde sygnały automatu (retest runda 2, R1): tylko te odmowy liczą się do limitu IP. „Za wcześnie” i wygasły znacznik
 * to zwykle człowiek (szybki klient ze szkicem, powrót po nocy) — nie zjadają limitu, liczą się do luźnego limitu szumu.
 */
export const HARD_BOT_TOKEN_REASONS: ReadonlySet<string> = new Set(["missing", "malformed", "bad_signature", "future"]);

/** Zużyte `nonce` (do końca ważności znacznika). Mapa z twardym sufitem — chroni pamięć. */
const usedNonces = new Map<string, number>();
const USED_MAX = 20_000;

/** `minFillMs` — wyższy próg w trybie podwyższonej ostrożności (retest P3); domyślnie `MIN_FILL_MS`. */
export function checkFormToken(token: unknown, now = Date.now(), minFillMs = MIN_FILL_MS): TokenCheck {
  if (typeof token !== "string" || token.length === 0) return { ok: false, reason: "missing" };
  if (token.length > 200) return { ok: false, reason: "malformed" };
  const m = /^(\d{10,16})\.([A-Za-z0-9_-]{8,40})\.([A-Za-z0-9_-]{20,100})$/.exec(token);
  if (!m) return { ok: false, reason: "malformed" };
  const expected = Buffer.from(sign(`${m[1]}.${m[2]}`));
  const got = Buffer.from(m[3]);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return { ok: false, reason: "bad_signature" };
  const issuedAt = Number(m[1]);
  if (issuedAt > now + 60_000) return { ok: false, reason: "future" };
  if (now - issuedAt > TOKEN_TTL_MS) return { ok: false, reason: "expired" };
  const minMs = Math.max(MIN_FILL_MS, minFillMs);
  if (now - issuedAt < minMs) return { ok: false, reason: "too_fast", waitMs: minMs - (now - issuedAt) };
  // Zużycie sprawdza `isFormTokenUsed` osobno: powtórka TEGO SAMEGO zgłoszenia (zerwane połączenie) ma dostać
  // jego numer z deduplikacji, a nie odmowę — odmowa dotyczy tylko NOWEGO zgłoszenia ze zużytym znacznikiem.
  return { ok: true, nonce: m[2], issuedAt };
}

/** Czy znacznik został już zużyty udanym zgłoszeniem. */
export function isFormTokenUsed(nonce: string, now = Date.now()): boolean {
  const exp = usedNonces.get(nonce);
  return exp !== undefined && exp >= now;
}

/** Znacznik zużyty — wołać PO udanym zapisie zgłoszenia. */
export function consumeFormToken(nonce: string, now = Date.now()): void {
  if (usedNonces.size >= USED_MAX) {
    for (const [k, exp] of usedNonces) if (exp < now) usedNonces.delete(k);
    if (usedNonces.size >= USED_MAX) {
      const oldest = usedNonces.keys().next();
      if (!oldest.done) usedNonces.delete(oldest.value);
    }
  }
  usedNonces.set(nonce, now + TOKEN_TTL_MS);
}

/** Pole-pułapka: nazwa wygląda „smacznie” dla automatów (strona www firmy). */
export const HONEYPOT_FIELD = "website";

/**
 * Link / znacznik HTML / BBCode — w polu nazwy nie ma prawa się pojawić. Celowo BEZ zgadywania domen
 * („Sklep.net Sp. z o.o.” to prawdziwa nazwa). Front pokazuje tę regułę wprost przy polu
 * (`PublicOrderForm`), więc człowiek nie dostaje ogólnej odmowy za „www” w nazwie firmy.
 */
export const LINK_RE = /(https?:\/\/|www\.|<\s*a\s|\[url)/i;
const NAME_FIELDS = ["requesterName", "payerName", "objectName", "contactPerson"] as const;
/**
 * Retest P2: liczba ADRESÓW w tekście — jeden wzorzec na adres, więc „https://www.google.com/maps/…” to jeden link
 * (wcześniej `https://` i `www.` liczyły się osobno i dwa linki do Map Google przekraczały limit „3”).
 * Retest runda 2 (R8): liczymy POCZĄTKI adresów (`https://`, `http://`, `www.`; „https://www.” = jeden), bez ciągnięcia
 * ogona — „https://a.pl,https://b.pl” bez spacji to dwa linki, nie jeden. Lustro: `countLinks` w PublicOrderForm.tsx.
 */
export const LINK_START_RE = /(?:https?:\/\/(?:www\.)?|www\.)/gi;
export function countLinks(text: string): number {
  return (text.match(LINK_START_RE) ?? []).length;
}

/**
 * Retest P2: za dużo linków w uwagach to zwykły błąd pola (klient widzi, co poprawić), nie odmowa antyspamowa —
 * nie zjada limitu IP ani znacznika. Front ma tę samą regułę (`PublicOrderForm`, krok „Czego potrzebujesz”).
 */
export function notesLinksError(notes: unknown): string | null {
  if (typeof notes !== "string") return null;
  const n = countLinks(notes);
  const max = PUBLIC_FORM_LIMITS.maxLinksInNotes;
  return n > max ? `Uwagi: może być w nich najwyżej ${max} linków (jest ${n}) — usuń nadmiarowe adresy.` : null;
}

/** Oczywiste śmieci w treści zgłoszenia → nazwa reguły (do logu) albo null. */
export function junkReason(body: Record<string, unknown>): string | null {
  for (const k of NAME_FIELDS) {
    const v = body[k];
    if (typeof v === "string" && LINK_RE.test(v)) return `link_in_${k}`;
  }
  return null;
}

/** Skrót `nonce` znacznika do dziennika zlecenia (trwała jednorazowość, retest P9) — sam `nonce` nie wychodzi z procesu. */
export function nonceTag(nonce: string): string {
  return createHash("sha256").update(`nonce|${nonce}`).digest("hex").slice(0, 24);
}

/**
 * Skrót TREŚCI zgłoszenia (retest P4): klucze posortowane, pola techniczne (znacznik, pułapka, wersja RODO) poza
 * skrótem. Ta sama treść = to samo ponowienie (podwójne kliknięcie, zerwane połączenie).
 */
export function contentTag(body: Record<string, unknown>): string {
  const skip = new Set(["formToken", HONEYPOT_FIELD, "rodoVersion", "rodoConsent"]);
  const norm = (v: unknown): unknown => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : v);
  const keys = Object.keys(body).filter((k) => !skip.has(k)).sort();
  const canon = JSON.stringify(keys.map((k) => [k, norm(body[k])]));
  return createHash("sha256").update(canon).digest("hex").slice(0, 24);
}

/**
 * Skrót IP do logu (bez pełnego adresu — to dana osobowa).
 * Retest runda 2 (hipoteza „skrót IP”): HMAC z losowym sekretem z bazy zamiast SHA-256 ze stałą solą z kodu —
 * bez sekretu nie da się go odwrócić przeszukaniem przestrzeni IPv4; ten sam adres daje ten sam skrót (także po restarcie).
 */
export function ipTag(ip: string): string {
  return createHmac("sha256", secret()).update(`ip|${ip}`).digest("hex").slice(0, 10);
}

/** Log odmowy: reguła + skrót IP, bez treści formularza. */
export function logRejection(reason: string, ip: string): void {
  console.warn(`[public-intake] odmowa: ${reason} (ip#${ipTag(ip)})`);
}

/** Tylko testy: czyści zużyte znaczniki. */
export function __resetFormTokens(): void {
  usedNonces.clear();
}
