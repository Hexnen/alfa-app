/**
 * Granice warunków umowy (W3-3, R4 — docs/PIPELINE-FAZA-3-PRZEGLAD.md): jedno źródło
 * zakresów dla wszystkich wejść, którymi warunki trafiają do kartoteki — szansa
 * (`POST/PUT /leads`), oferta (`contract_months`), zlecenie (`POST/PUT /orders`),
 * wygrana (`POST /leads/:id/win` + `changes`) i „Wprowadź do kartoteki”.
 *
 * Wcześniej `contractLengthMonths: 1200` dawało koniec umowy w 2126 (i — przez
 * przedłużanie okresów — usługi do 2126), a kwoty nie miały sufitu.
 */
import { zonedNow } from "./tz.js";

/** Długość umowy / dzierżawy: 1–120 miesięcy (10 lat). */
export const MIN_CONTRACT_MONTHS = 1;
export const MAX_CONTRACT_MONTHS = 120;
/** Kwota miesięczna netto (abonament, linie ZDW/OFI/GI, dzierżawa) — sufit „literówki”, nie biznesu. */
export const MAX_MONTHLY_NET = 1_000_000;
/** Kwota jednorazowa netto (wdrożenie/montaż: oferta V-Tools, zlecenie — migracja 0128) — sufit „literówki”. */
export const MAX_SETUP_NET = 10_000_000;
/** Najwcześniejsza sensowna data warunków (start usługi, koniec umowy). */
export const MIN_TERM_DATE = "2000-01-01";
/** Start usługi najpóźniej tyle lat od dziś. */
export const MAX_START_YEARS_AHEAD = 3;
/** Koniec umowy najpóźniej tyle lat od dziś (120 mies. umowy + zapas na późny start). */
export const MAX_END_YEARS_AHEAD = 14;

function todayIso(): string {
  return zonedNow().slice(0, 10);
}

function plusYears(iso: string, years: number): string {
  const [y, rest] = [Number(iso.slice(0, 4)), iso.slice(4)];
  return `${String(y + years).padStart(4, "0")}${rest}`;
}

/** Prawdziwa data kalendarzowa RRRR-MM-DD (odrzuca 2026-02-31, 0000-00-00). */
export function isRealDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

export function maxStartDate(today = todayIso()): string {
  return plusYears(today, MAX_START_YEARS_AHEAD);
}

export function maxEndDate(today = todayIso()): string {
  return plusYears(today, MAX_END_YEARS_AHEAD);
}

/** Komunikat błędu albo null. `kind`: start (data rozpoczęcia) / end (koniec umowy). */
export function termDateError(v: unknown, label: string, kind: "start" | "end", today = todayIso()): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !isRealDate(v)) return `${label}: nieprawidłowa data (RRRR-MM-DD)`;
  const max = kind === "start" ? maxStartDate(today) : maxEndDate(today);
  if (v < MIN_TERM_DATE || v > max) return `${label}: data spoza zakresu ${MIN_TERM_DATE} – ${max}`;
  return null;
}

/**
 * D5-4 (R6): liczba z wejścia API bez rzutowania typów — `Number(true)` = 1, `Number([500])` = 500,
 * `Number("0x1F4")` = 500. Przyjmujemy wyłącznie `number` albo string dziesiętny (`"150"`, `"-1"`, `"12.5"`);
 * cała reszta → NaN (czyli błąd zakresu u wołającego).
 */
export function strictNumber(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return NaN;
}

export function monthsError(v: unknown, label: string): string | null {
  if (v === null || v === undefined || v === "") return null;
  const n = strictNumber(v);
  if (!Number.isInteger(n) || n < MIN_CONTRACT_MONTHS || n > MAX_CONTRACT_MONTHS) {
    return `${label}: ${MIN_CONTRACT_MONTHS}–${MAX_CONTRACT_MONTHS} miesięcy`;
  }
  return null;
}

export function amountError(v: unknown, label: string, max: number = MAX_MONTHLY_NET): string | null {
  if (v === null || v === undefined || v === "") return null;
  const n = strictNumber(v);
  if (!Number.isFinite(n) || n < 0) return `${label}: kwota nie może być ujemna`;
  if (n > max) return `${label}: maksymalnie ${max.toLocaleString("pl-PL")} zł`;
  return null;
}

/**
 * G3 (bughunt 2026-11): JEDNA reguła końca umowy — start + N miesięcy, dzień przycięty do
 * długości miesiąca docelowego (`2027-01-31` + 1 → `2027-02-28`, `2026-11-26` + 36 → `2029-11-26`),
 * BEZ odejmowania dnia. To konwencja formularza zleceń biura (obiekt ze zlecenia), a kartoteka
 * nie ma innych danych (0 obiektów z `expected_end_date` na kopii 2026-11-26). Używają jej:
 * nowy obiekt ze zlecenia (`services/orders.ts` `addMonths`), odnowienie i rozbudowa
 * (`computeServiceChanges`). `null` — nieprawidłowa data albo długość.
 */
export function contractEndDate(startIso: string, months: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso);
  if (!m || !Number.isFinite(months)) return null;
  const base = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  base.setUTCMonth(base.getUTCMonth() + Math.trunc(months));
  const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  base.setUTCDate(Math.min(Number(m[3]), lastDay));
  return base.toISOString().slice(0, 10);
}

/** Pierwszy błąd z listy (null = wszystko w zakresie). */
export function firstError(...errs: (string | null)[]): string | null {
  return errs.find((e) => e != null) ?? null;
}
