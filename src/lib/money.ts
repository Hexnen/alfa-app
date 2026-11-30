/**
 * Jeden parser kwot dla wszystkich tras z cenami (magazyn, cennik, usługi).
 *
 * Do tej pory każdy moduł miał własną kopię z INNĄ semantyką: cennik robił
 * `parseFloat("1 234,56")` = 1 zł (cicho ucinał po spacji), usługi to samo przez
 * `parseFloat`, a magazyn przez `Number()` odrzucał — ta sama wartość wpisana
 * przez tego samego użytkownika dawała trzy różne wyniki. Tu reguły są jedne:
 *
 *  - `""` / `null` / `undefined` → `null` („nie podano”; caller decyduje, czy
 *    to 0, NULL w bazie czy błąd „pole wymagane”),
 *  - liczba → zaokrąglona do grosza,
 *  - string → po `trim()` musi być CAŁY liczbą dziesiętną (kropka albo
 *    przecinek); spacja w środku, „abc”, „1.234,56” → błąd, nigdy cicha jedynka,
 *  - poniżej `min` → błąd (domyślnie `min: 0` — kwota ujemna nie ma sensu
 *    w żadnym z tych modułów; kto potrzebuje ujemnych, podaje `min: -Infinity`).
 */

const DECIMAL_RE = /^-?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;

/*
 * R6 (retest ankiety 2026-11-28): kwota przysłana jako STRING „1.500” jest niejednoznaczna — w Polsce kropka
 * bywa separatorem tysięcy (1500), a parser czytał ją jako kropkę dziesiętną (1,50). Reguła: kropka z DOKŁADNIE
 * trzema cyframi po niej, bez przecinka, przy 1–3 cyfrach przed nią (pierwsza nie-zero), opcjonalnie z grupami
 * tysięcy ze spacją przed kropką („1 500.000”). „1.5”, „1.50”, „1,500”, „0.125”, „1500”, „1.500,00” przechodzą;
 * liczby JSON (typ number) nie podlegają regule — tam nie ma czego zgadywać. Tylko dla KWOT — ilości i mnożniki
 * („1.500” m kabla) czytają się po staremu.
 *
 * TA SAMA DEFINICJA co front (`frontend/src/lib/ambiguousAmount.ts`: `ambiguousAmountError`, `numberFromText`):
 * reguła działa na tekście po TEJ SAMEJ normalizacji co parser (spacje/NBSP, „zł” na początku albo końcu) —
 * naprawa K2 z docs/RETEST-2026-11-30.md, gdzie „1.500 zł” omijało regułę i zapisywało się jako 1,5. Obie strony
 * sprawdza jedna tabela przypadków: scripts/test-amount-rule.ts.
 */
const CURRENCY_EDGE_RE = /^zł|zł$/gi;
const DOT_THOUSANDS_COMMA_RE = /^-?\d{1,3}(?:\.\d{3})+,\d+$/;
const CANONICAL_RE = /^-?\d+(?:\.\d+)?$/;
const AMBIGUOUS_THOUSANDS_RE = /^-?[1-9]\d{0,2}(?:\s\d{3})*\.\d{3}$/;

function stripSpacesAndCurrency(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(CURRENCY_EDGE_RE, "").trim();
}

/**
 * Komunikat błędu dla niejednoznacznej kwoty-stringu („Abonament: niejednoznaczne „1.500” — wpisz 1500 albo
 * 1,50”) albo `null`. Wariant dziesiętny bez zaokrąglania („1.125” → „1,125”, K6).
 */
export function ambiguousAmountError(raw: unknown, label: string): string | null {
  if (typeof raw !== "string") return null;
  const t = stripSpacesAndCurrency(raw);
  if (!AMBIGUOUS_THOUSANDS_RE.test(t)) return null;
  const digits = t.replace(/\s/g, "");
  const thousands = digits.replace(".", "");
  const [int, frac] = digits.split(".");
  return `${label}: niejednoznaczne „${raw.trim()}” — wpisz ${thousands} albo ${int},${frac.replace(/0$/, "")}`;
}

export interface ParseMoneyOptions {
  /** Dolna granica (włącznie). Domyślnie 0. */
  min?: number;
  /** Zaokrąglenie do grosza (domyślnie tak). `false` = surowa wartość. */
  round?: boolean;
  /**
   * Kwota (domyślnie tak) — string „1.500” to błąd (R6, `ambiguousAmountError`). `false` dla pól, które
   * nie są kwotą (np. stawka VAT).
   */
  amount?: boolean;
}

export type ParseMoneyResult =
  | { value: number | null; error?: undefined }
  | { value?: undefined; error: string };

export function parseMoney(
  raw: unknown,
  label: string,
  opts: ParseMoneyOptions = {}
): ParseMoneyResult {
  const min = opts.min ?? 0;
  const round = opts.round ?? true;

  if (raw === undefined || raw === null || raw === "") return { value: null };

  let n: number;
  if (typeof raw === "number") {
    n = raw;
  } else if (typeof raw === "string") {
    const t = raw.trim();
    if (!t) return { value: null };
    if (!DECIMAL_RE.test(t)) {
      return { error: `${label} musi być liczbą (np. 1234,56 — bez spacji)` };
    }
    const ambiguous = opts.amount === false ? null : ambiguousAmountError(t, label);
    if (ambiguous) return { error: ambiguous };
    n = Number(t.replace(",", "."));
  } else {
    return { error: `${label} musi być liczbą` };
  }

  if (!Number.isFinite(n)) return { error: `${label} musi być liczbą` };
  if (n < min) {
    return {
      error:
        min === 0
          ? `${label} musi być liczbą nieujemną`
          : `${label} nie może być mniejsza niż ${min}`,
    };
  }
  return { value: round ? Math.round(n * 100) / 100 : n };
}

/**
 * Tekst liczby z polskiego pola → liczba albo `NaN` (kwoty-reguła 2026-11-30). Spacje (także NBSP z Excela) to
 * separator tysięcy, przecinek albo kropka dziesiętna, dopisek „zł” na początku albo końcu pomijany:
 * „1 234,56 zł” → 1234.56; „1.500,00” (kropki tysięcy + przecinek) → 1500 (K5). Śmieci („abc”, „1.500.000”,
 * „0x10”, „1e3”, „12h”, „+1”, „1.”, „1zł5”) → `NaN`, nigdy prefiks. Pusty tekst → `NaN` (puste obsługuje wołający).
 * Bez R6 — przy kwotach wołający dokłada `ambiguousAmountError` (ilości i procenty jej nie potrzebują).
 * Lustro `numberFromText` z frontu (frontend/src/lib/ambiguousAmount.ts) — wspólna tabela w scripts/test-amount-rule.ts.
 */
export function decimalFromText(raw: string): number {
  let t = stripSpacesAndCurrency(raw).replace(/\s/g, "");
  if (DOT_THOUSANDS_COMMA_RE.test(t)) t = t.replace(/\./g, "");
  t = t.replace(",", ".");
  if (!CANONICAL_RE.test(t)) return NaN;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}
