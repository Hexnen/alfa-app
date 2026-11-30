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
 * bywa separatorem tysięcy (1500), a parser czytał ją jako kropkę dziesiętną (1,50). Reguła jak na froncie
 * (`ambiguousAmountError` w frontend/src/components/kadry/shared.ts): kropka z DOKŁADNIE trzema cyframi po niej,
 * bez przecinka, przy 1–3 cyfrach przed nią (pierwsza nie-zero). „1.5”, „1.50”, „1,500”, „0.125”, „1500”
 * przechodzą jak dotąd; liczby JSON (typ number) nie podlegają regule — tam nie ma czego zgadywać.
 * Tylko dla KWOT — ilości i mnożniki („1.500” m kabla) czytają się po staremu.
 */
const AMBIGUOUS_THOUSANDS_RE = /^-?[1-9]\d{0,2}\.\d{3}$/;

/**
 * Komunikat błędu dla niejednoznacznej kwoty-stringu („Abonament: niejednoznaczne „1.500” — wpisz 1500 albo
 * 1,50”) albo `null`. Białe znaki są pomijane (parsery tras i tak je zdejmują).
 */
export function ambiguousAmountError(raw: unknown, label: string): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(/\s/g, "");
  if (!AMBIGUOUS_THOUSANDS_RE.test(t)) return null;
  const thousands = t.replace(".", "");
  const decimal = Number(t).toFixed(2).replace(".", ",");
  return `${label}: niejednoznaczne „${raw.trim()}” — wpisz ${thousands} albo ${decimal}`;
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
