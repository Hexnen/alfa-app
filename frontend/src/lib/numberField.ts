/**
 * Pola liczbowe formularzy zlecenia (ankieta `/orders/formularz`, publiczny `/formularz/zlecenie`,
 * dialog/edycja zlecenia `OrderForm`) — A1 z docs/ANKIETA-ZLECENIA-TEST-I-AUDYT.md.
 *
 * DLACZEGO TEKST, NIE `type="number"`. Chromium z polskim locale w polu liczbowym połykał przecinek:
 * „1,5” zapisywało się jako 15, „1 234,56” jako 123456 — bez słowa. Ten sam błąd naprawiono w ofertach
 * (bughunt O7, `components/offers/DecimalInput.tsx`). Tu stan formularza trzyma TEKST pola (szkic
 * w localStorage pamięta dokładnie to, co wpisano), a czyta go ten sam parser co oferty i Kadry
 * (`parseDecimalField` → `fieldToNum`): przecinek albo kropka dziesiętna, spacje jako separator tysięcy,
 * dopisek „zł”. Śmieci („abc”, „1.234,56”, „12h”) to błąd przy polu — nic nie idzie do serwera.
 *
 * Granice = backend (`src/services/orders.ts` → `parseNumber`, `src/lib/term-limits.ts`).
 */
import { parseDecimalField, type DecimalRules } from "@/components/offers/offersShared";
import { fieldToNum } from "@/components/kadry/shared";

export type { DecimalRules };
/*
 * R6 (retest ankiety 2026-11-28): „1.500” w kwocie jest NIEJEDNOZNACZNE (1500 czy 1,50?) — błąd pola z obiema
 * możliwościami. Reguła i komunikat żyją w jednym miejscu (`ambiguousAmountError` w lib/ambiguousAmount.ts),
 * a `parseDecimalField` stosuje je przy `amount: true` — tak samo w ofertach
 * (`DecimalInput amount`). Pola sztuk/miesięcy już odrzucają ułamki, więc tam reguła nie jest potrzebna.
 */
export { ambiguousAmountError } from "./ambiguousAmount";

/** Reguły pola KWOTOWEGO — `amount: true` włącza R6 (kropka jako możliwy separator tysięcy). */
export type AmountRules = DecimalRules;

/** Kwota miesięczna netto (abonament, linie GI/OFI, dzierżawa) — sufit „literówki” jak `MAX_MONTHLY_NET`. */
export const AMOUNT_RULES: AmountRules = { min: 0, max: 1_000_000, empty: "null", amount: true };
/** Kwota jednorazowa (wdrożenie/montaż — migracja 0128): sufit jak backend `MAX_SETUP_NET` (10 mln). */
export const SETUP_AMOUNT_RULES: AmountRules = { ...AMOUNT_RULES, max: 10_000_000 };
/** Sztuki (kamery, megafony). */
export const COUNT_RULES: DecimalRules = {
  min: 0,
  max: 10_000,
  integer: "Podaj liczbę całkowitą (sztuki)",
  empty: "null",
};
/** Miesiące umowy / dzierżawy — `MAX_CONTRACT_MONTHS`. */
export const MONTHS_RULES: DecimalRules = {
  min: 0,
  max: 120,
  integer: "Podaj pełne miesiące (liczba całkowita)",
  empty: "null",
};

/** Komunikat błędu pola albo `null` (puste = brak wartości, dozwolone). */
export function numberFieldError(text: string | null | undefined, rules: DecimalRules): string | null {
  const r = parseDecimalField(text ?? "", rules);
  return r.ok ? null : r.error;
}

/**
 * Komunikat pola z etykietą: „Wartość umowy: niejednoznaczne „1.500” — …” (mała litera po dwukropku — K7, retest
 * 2026-11-30; dawniej „Wartość umowy: Niejednoznaczne …”). Brzmienie jak komunikaty backendu.
 */
export function labeledFieldError(label: string, message: string): string {
  return `${label}: ${message.charAt(0).toLocaleLowerCase("pl")}${message.slice(1)}`;
}

/** Wartość pola do payloadu: liczba albo `undefined` (puste lub niepoprawne — sprawdź `numberFieldError` przed wysyłką). */
export function numberFieldValue(text: string | null | undefined): number | undefined {
  return fieldToNum(text ?? "") ?? undefined;
}

/** Liczba → tekst pola w polskim zapisie („1850,5”) — prefill, wartości z serwera. */
export function numberToField(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? "" : String(v).replace(".", ",");
}

/**
 * Tekst liczby z serwera („1850.5”) → zapis polski pola („1850,5”); inny tekst bez zmian. Prefill formularza
 * zlecenia z szansy — spójnie z parserem (przecinek), bez fałszywego alarmu R6 dla kwot w rodzaju „1.500” z API.
 */
export function numericTextToField(v: string | null | undefined): string {
  const t = (v ?? "").trim();
  return /^-?\d+(\.\d+)?$/.test(t) ? numberToField(Number(t)) : v ?? "";
}

/**
 * Wartość pola wg reguł: liczba / `null` (puste, gdy `empty: "null"`) albo `undefined`, gdy wpis jest błędny
 * (komunikat: `numberFieldError`). Dla pól, które zapisują liczbę na bieżąco (arkusz wygranej, karta szansy,
 * kartoteki) — błędny wpis nie zmienia wartości, zamiast stać się cichym zerem albo ucięciem z `parseFloat`.
 */
export function parseDecimalFieldValue(text: string | null | undefined, rules: DecimalRules): number | null | undefined {
  const r = parseDecimalField(text ?? "", rules);
  return r.ok ? r.value : undefined;
}

/**
 * Filtr listy „od–do” (nie zapis): przecinek i spacje jak w polach, bez R6 („1.500” w filtrze czyta się jak 1,5 —
 * filtr niczego nie zapisuje). Puste albo śmieci → `undefined` = bez ograniczenia (jak dotąd przy `parseFloat` → NaN).
 */
export function filterNumber(text: string | null | undefined): number | undefined {
  return fieldToNum(text ?? "") ?? undefined;
}
