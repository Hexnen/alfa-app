/**
 * Test parsera raportu obiektów CMA (`src/utils/object-report-csv.ts`) — bez bazy:
 *   npx tsx scripts/test-object-report-csv.ts
 *
 * Regresja 2026-11-02: eksport Safestar „Obiekty - wypolerowane 2026-11-02.xlsx” ma nagłówek
 * „ID obiektu” (małe „o”), a parser szukał dokładnie „ID Obiektu” → „Nie znaleziono nagłówka”.
 * Nagłówki porównujemy teraz bez względu na wielkość liter i nadmiarowe spacje.
 * Gdy plik eksportu leży w katalogu repo, test sprawdza też jego liczbę obiektów (617).
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import { ObjectReportParseError, parseObjectReportCsv } from "../src/utils/object-report-csv.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (!cond) failures++;
}

function xlsxBuffer(rows: unknown[][]): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Worksheet");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

// 1. Klasyczny raport dzienny (CSV, „ID Obiektu”) — bez zmian w zachowaniu.
{
  const csv = [
    "ID Obiektu;Nazwa obiektu;Konto;Miasto;Typ usługi",
    "101;Biuro;ALFA Group;Warszawa;Monitoring Wizyjny",
    "101;Biuro;ALFA Group;Warszawa;SSWiN",
    "102;Magazyn;ALFA Group;Łódź;---",
  ].join("\n");
  const parsed = parseObjectReportCsv(Buffer.from(csv, "utf8"), "raport.csv");
  ok("CSV „ID Obiektu”: 2 obiekty po scaleniu", parsed.objects.length === 2, parsed.objects.length);
  const o101 = parsed.objects.find((o) => o.externalId === 101);
  ok("CSV: wiersze scalone, wartości połączone", o101?.serviceTypes === "Monitoring Wizyjny; SSWiN", o101?.serviceTypes);
  ok("CSV: polskie znaki w UTF-8", parsed.objects.find((o) => o.externalId === 102)?.city === "Łódź");
}

// 2. Eksport XLSX z „ID obiektu” i innymi nagłówkami w innej wielkości liter.
{
  const buf = xlsxBuffer([
    ["ID obiektu", "Konto", "NAZWA OBIEKTU", "kategoria obiektu", "  Miasto ", "Hasło osób upoważnionych", "Kolumna nieznana"],
    [5001, "Hobus sp. z o.o.", "Sklep", "KLT", "Radom", "tajne123", "x"],
    [5002, "ALFA Group", "Dom", null, "Płock", null, "y"],
  ]);
  let parsed: ReturnType<typeof parseObjectReportCsv> | null = null;
  try {
    parsed = parseObjectReportCsv(buf, "Obiekty.xlsx");
  } catch (e) {
    ok("XLSX „ID obiektu” (małe o) jest rozpoznany", false, String(e));
  }
  if (parsed) {
    ok("XLSX „ID obiektu” (małe o) jest rozpoznany", parsed.objects.length === 2, parsed.objects.length);
    const o = parsed.objects.find((x) => x.externalId === 5001);
    ok("nazwa z „NAZWA OBIEKTU”", o?.name === "Sklep", o?.name);
    ok("kategoria z „kategoria obiektu”", o?.category === "KLT", o?.category);
    ok("miasto z nagłówka ze spacjami", o?.city === "Radom", o?.city);
    ok("konto zmapowane", o?.account === "Hobus sp. z o.o.", o?.account);
    // Hasła lądują wyłącznie w swojej kolumnie rejestru (authorized_passwords) — nigdzie indziej.
    ok("hasło tylko w authorizedPasswords", o?.authorizedPasswords === "tajne123", o?.authorizedPasswords);
    const elsewhere = Object.entries(o ?? {}).filter(([k, v]) => k !== "authorizedPasswords" && String(v).includes("tajne123"));
    ok("hasło nie przecieka do innych pól", elsewhere.length === 0, elsewhere);
  }
}

// 3. Brak kolumny ID → czytelny błąd (nie ciche „0 obiektów”).
{
  const buf = xlsxBuffer([["Identyfikator", "Nazwa obiektu"], [1, "A"]]);
  let error: unknown = null;
  try {
    parseObjectReportCsv(buf, "zly.xlsx");
  } catch (e) {
    error = e;
  }
  ok("brak „ID obiektu” → ObjectReportParseError", error instanceof ObjectReportParseError, String(error));
}

// 4. Prawdziwy eksport 2026-11-02, jeśli jest pod ręką (plik poza gitem).
{
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const path = join(ROOT, "Obiekty - wypolerowane 2026-11-02.xlsx");
  if (existsSync(path)) {
    const parsed = parseObjectReportCsv(readFileSync(path), "Obiekty - wypolerowane 2026-11-02.xlsx");
    ok("eksport 2026-11-02: 617 obiektów", parsed.objects.length === 617, parsed.objects.length);
    ok("eksport 2026-11-02: każdy ma nazwę i konto", parsed.objects.every((o) => o.name && o.account));
  } else {
    console.log("SKIP eksport 2026-11-02 — brak pliku w katalogu repo");
  }
}

console.log(failures === 0 ? "\nWszystkie asercje OK" : `\n${failures} asercji nie przeszło`);
process.exit(failures === 0 ? 0 : 1);
