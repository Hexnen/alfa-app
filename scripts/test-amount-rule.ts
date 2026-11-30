/**
 * Reguła niejednoznacznej kwoty (R6) i parser tekstu liczby — JEDNA definicja po obu stronach.
 *   npx tsx scripts/test-amount-rule.ts        (bez bazy, bez serwera)
 *
 * Ta sama tabela przypadków idzie przez front (`frontend/src/lib/ambiguousAmount.ts`: `ambiguousAmountError`,
 * `numberFromText` — rdzeń `fieldToNum` z Kadr, `parseDecimalField` ofert i pól kwot) i backend
 * (`src/lib/money.ts`: `ambiguousAmountError`, `decimalFromText`). Rozjazd = FAIL. Naprawy K1/K2/K5/K6
 * z docs/RETEST-2026-11-30.md: „-1.500” na froncie było cichą −1,5, „1.500 zł” na backendzie cichą 1,5,
 * „1.500,00” błędem, podpowiedź „1.125” zaokrąglała do „1,13”.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import {
  ambiguousAmountError as frontRule,
  numberFromText as frontNum,
} from "../frontend/src/lib/ambiguousAmount.js";
import { ambiguousAmountError as backRule, decimalFromText } from "../src/lib/money.js";

let failures = 0;
let passes = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (cond) passes++;
  else failures++;
}

/**
 * [wpis, liczba z parsera (null = błąd pola / NaN na backendzie), podpowiedź R6 („wpisz X albo Y”) albo null].
 * Parser NIE stosuje R6 — przy kwotach wołający sprawdza regułę przed parserem; dlatego „1.500” ma tu liczbę 1,5
 * (tak przeczyta je ilość) i jednocześnie podpowiedź R6 (tak zatrzyma je kwota).
 */
type Case = [input: string, value: number | null, hint: string | null];
const NBSP = " ";
const CASES: Case[] = [
  // podstawowa reguła
  ["1.500", 1.5, "wpisz 1500 albo 1,50"],
  ["12.000", 12, "wpisz 12000 albo 12,00"],
  ["999.999", 999.999, "wpisz 999999 albo 999,999"],
  // K1 — minus
  ["-1.500", -1.5, "wpisz -1500 albo -1,50"],
  ["-12.000 zł", -12, "wpisz -12000 albo -12,00"],
  // K2 — waluta i spacje przed regułą
  ["1.500 zł", 1.5, "wpisz 1500 albo 1,50"],
  ["1.500zł", 1.5, "wpisz 1500 albo 1,50"],
  ["zł 1.500", 1.5, "wpisz 1500 albo 1,50"],
  ["1.500 ZŁ", 1.5, "wpisz 1500 albo 1,50"],
  [`${NBSP}1.500${NBSP}zł `, 1.5, "wpisz 1500 albo 1,50"],
  // grupy tysięcy ze spacją przed kropką — kropka jako kolejny separator czy dziesiętna?
  ["1 500.000", 1500, "wpisz 1500000 albo 1500,00"],
  [`12${NBSP}345.678`, 12345.678, "wpisz 12345678 albo 12345,678"],
  // K6 — podpowiedź bez zaokrąglania
  ["1.125", 1.125, "wpisz 1125 albo 1,125"],
  ["1.120", 1.12, "wpisz 1120 albo 1,12"],
  // K5 — kropki tysięcy + przecinek dziesiętny: jednoznaczne
  ["1.500,00", 1500, null],
  ["-1.500,5", -1500.5, null],
  ["12.345.678,90", 12345678.9, null],
  ["1.500,00 zł", 1500, null],
  // jednoznaczne i poprawne
  ["1,5", 1.5, null],
  ["1.5", 1.5, null],
  ["1.50", 1.5, null],
  ["1,500", 1.5, null],
  ["0.125", 0.125, null],
  ["1500", 1500, null],
  ["1500.000", 1500, null], // 4 cyfry przed kropką — kropka nie jest separatorem tysięcy
  ["1 500", 1500, null],
  [`1${NBSP}234,56`, 1234.56, null],
  ["1 234,56 zł", 1234.56, null],
  ["zł 1500", 1500, null],
  ["01.500", 1.5, null], // zero z przodu nie bywa tysiącami (jak „0.125”)
  ["-0.500", -0.5, null],
  ["0", 0, null],
  // śmieci — błąd pola po obu stronach, nigdy cicha liczba
  ["+1.500", null, null],
  ["+15", null, null],
  ["1.500.000", null, null],
  ["1,500.00", null, null],
  ["1'500", null, null],
  ["1’500", null, null],
  ["1500.", null, null],
  ["1500,", null, null],
  [".5", null, null],
  ["1.500,-", null, null],
  ["1.500PLN", null, null],
  ["1e3", null, null],
  ["1.5e3", null, null],
  ["0x10", null, null],
  ["12h", null, null],
  ["abc", null, null],
  ["1zł500", null, null],
  ["zł", null, null],
  ["--1", null, null],
  ["9".repeat(400), null, null],
];

for (const [input, value, hint] of CASES) {
  const name = JSON.stringify(input.length > 20 ? `${input.slice(0, 12)}…(${input.length})` : input);
  const f = frontNum(input);
  const bRaw = decimalFromText(input);
  const b = Number.isNaN(bRaw) ? null : bRaw;
  ok(`parser ${name}: front = ${String(value)}`, f === value, f);
  ok(`parser ${name}: backend = front`, b === value, bRaw);

  const fr = frontRule(input);
  const br = backRule(input, "Kwota");
  if (hint === null) {
    ok(`R6 ${name}: front bez reguły`, fr === null, fr);
    ok(`R6 ${name}: backend bez reguły`, br === null, br);
  } else {
    ok(`R6 ${name}: front „${hint}”`, fr === `Niejednoznaczne „${input.trim()}” — ${hint}`, fr);
    ok(`R6 ${name}: backend „${hint}”`, br === `Kwota: niejednoznaczne „${input.trim()}” — ${hint}`, br);
  }
}

// Liczby JSON nie podlegają regule na backendzie (front i tak wysyła liczbę po swojej regule).
ok("R6 backend: liczba 1.5 (JSON) bez reguły", backRule(1.5, "Kwota") === null);
ok("R6: puste pole bez reguły (front)", frontRule("") === null && frontRule(null) === null && frontRule(undefined) === null);
ok("parser: puste pole → null (front) / NaN (backend)", frontNum("  ") === null && Number.isNaN(decimalFromText("  ")));

console.log(`\n${passes} OK, ${failures} FAIL`);
if (failures) process.exit(1);
