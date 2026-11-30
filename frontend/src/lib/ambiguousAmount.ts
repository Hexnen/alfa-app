/*
 * R6 (retest ankiety 2026-11-28): „1.500” w KWOCIE jest niejednoznaczne — w Polsce kropka bywa separatorem
 * tysięcy („1.500 zł” = 1500), a `fieldToNum` czyta ją jako przecinek dziesiętny (1,50 zł). Reguła: kropka
 * z DOKŁADNIE trzema cyframi po niej, bez przecinka, przy 1–3 cyfrach przed nią (pierwsza nie-zero) = błąd pola
 * z obiema możliwościami. „1.5”, „1.50”, „1,5”, „0.125” (zero z przodu nie bywa tysiącami) i „1 500” działają
 * jak dotąd. Tylko dla pól kwotowych — w ilościach i mnożnikach „1.500” (1,5 m kabla) jest poprawne.
 * Lustro backendu: `ambiguousAmountError` w src/lib/money.ts. Jedno źródło dla formularza zlecenia
 * (`lib/numberField.ts`) i ofert (`parseDecimalField` z `amount: true`). Moduł bez importów — testowany
 * wprost ze skryptu (scripts/test-offers.ts).
 */
const AMBIGUOUS_THOUSANDS_RE = /^[1-9]\d{0,2}\.\d{3}$/;

/** R6: komunikat dla „1.500” w kwocie („… wpisz 1500 albo 1,50”) albo `null`. */
export function ambiguousAmountError(text: string | null | undefined): string | null {
  const t = (text ?? "").replace(/\s/g, "").replace(/zł/gi, "");
  if (!AMBIGUOUS_THOUSANDS_RE.test(t)) return null;
  const thousands = t.replace(".", "");
  const decimal = Number(t).toFixed(2).replace(".", ",");
  return `Niejednoznaczne „${text?.trim()}” — wpisz ${thousands} albo ${decimal}`;
}
