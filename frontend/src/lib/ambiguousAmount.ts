/*
 * R6 (retest ankiety 2026-11-28): „1.500” w KWOCIE jest niejednoznaczne — w Polsce kropka bywa separatorem
 * tysięcy („1.500 zł” = 1500), a `fieldToNum` czyta ją jako przecinek dziesiętny (1,50 zł). Reguła: kropka
 * z DOKŁADNIE trzema cyframi po niej, bez przecinka, przy 1–3 cyfrach przed nią (pierwsza nie-zero) = błąd pola
 * z obiema możliwościami. „1.5”, „1.50”, „1,5”, „0.125” (zero z przodu nie bywa tysiącami) i „1 500” działają
 * jak dotąd. Tylko dla pól kwotowych — w ilościach i mnożnikach „1.500” (1,5 m kabla) jest poprawne.
 *
 * Naprawy 2026-11-30 (docs/RETEST-2026-11-30.md, K1/K2/K5/K6): reguła działa na tekście PO tej samej normalizacji
 * co parser (`normalizeNumberText` — spacje/NBSP i „zł” na początku albo końcu), także z minusem („-1.500”),
 * i obejmuje grupy tysięcy ze spacją przed kropką („1 500.000” — 1500000 czy 1500,000?). „1.500,00” (kropka
 * tysięcy + przecinek) jest jednoznaczne i czyta się jako 1500. Podpowiedź nie zaokrągla („1.125” → „1,125”).
 *
 * TA SAMA DEFINICJA co backend (`ambiguousAmountError` / `decimalFromText` w src/lib/money.ts) — obie strony
 * sprawdza jedna tabela przypadków w scripts/test-amount-rule.ts. Moduł bez importów — testowany wprost ze skryptu.
 */

/** Dopisek waluty na początku albo końcu („1 500 zł”, „zł 1500”); w środku liczby („1zł500”) to śmieć. */
const CURRENCY_EDGE_RE = /^zł|zł$/gi;
/** Kropki tysięcy z przecinkiem dziesiętnym: „1.500,00”, „-12.345.678,9” (K5). */
const DOT_THOUSANDS_COMMA_RE = /^-?\d{1,3}(?:\.\d{3})+,\d+$/;
/** Liczba PO normalizacji: opcjonalny minus, cyfry, opcjonalna część dziesiętna (bez „+”, „1e3”, „0x10”, „1.”). */
const CANONICAL_RE = /^-?\d+(?:\.\d+)?$/;
/**
 * R6 na tekście bez waluty (spacje jeszcze są): 1–3 cyfry (pierwsza nie-zero), opcjonalnie grupy „ 000”,
 * kropka i DOKŁADNIE trzy cyfry, bez przecinka. „1.500”, „-12.000”, „1 500.000”.
 */
const AMBIGUOUS_THOUSANDS_RE = /^-?[1-9]\d{0,2}(?:\s\d{3})*\.\d{3}$/;

/** Bez białych znaków (`\s` obejmuje NBSP i wąską spację z Excela) i bez „zł” na brzegach. */
function stripSpacesAndCurrency(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(CURRENCY_EDGE_RE, "").trim();
}

/**
 * Tekst pola → kanoniczny zapis liczby („-1234.56”) albo inny tekst (śmieć — `CANONICAL_RE` go odrzuci).
 * Spacje to separator tysięcy, przecinek albo kropka dziesiętna, „1.500,00” to tysiące z przecinkiem.
 */
export function normalizeNumberText(text: string): string {
  let t = stripSpacesAndCurrency(text).replace(/\s/g, "");
  if (DOT_THOUSANDS_COMMA_RE.test(t)) t = t.replace(/\./g, "");
  return t.replace(",", ".");
}

/** Tekst pola → liczba albo `null` (puste LUB niepoprawne). Wspólny rdzeń `fieldToNum` (components/kadry/shared.ts). */
export function numberFromText(text: string): number | null {
  if (text.trim() === "") return null;
  const t = normalizeNumberText(text);
  if (!CANONICAL_RE.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null; // 400 cyfr → Infinity — śmieć, nie liczba
}

/** Wariant dziesiętny podpowiedzi bez zaokrąglania: „1.500” → „1,50”, „1.125” → „1,125”, „12.000” → „12,00”. */
function decimalHint(digits: string): string {
  const [int, frac] = digits.split(".");
  return `${int},${frac.replace(/0$/, "")}`;
}

/** R6: komunikat dla „1.500” w kwocie („… wpisz 1500 albo 1,50”) albo `null`. */
export function ambiguousAmountError(text: string | null | undefined): string | null {
  const t = stripSpacesAndCurrency(text ?? "");
  if (!AMBIGUOUS_THOUSANDS_RE.test(t)) return null;
  const digits = t.replace(/\s/g, "");
  const thousands = digits.replace(".", "");
  return `Niejednoznaczne „${text?.trim()}” — wpisz ${thousands} albo ${decimalHint(digits)}`;
}
