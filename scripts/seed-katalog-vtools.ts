/**
 * Seed STARTOWEGO KATALOGU z ofert V-Tools — ŚCIEŻKA AWARYJNA (terminal).
 * Główna ścieżka: panel admina → Administracja → Katalog startowy.
 * Cała logika: src/lib/catalog-seed.ts (+ src/lib/catalog-seed-data.ts); dane:
 * src/lib/catalog-seed-data/ (towary.json, uslugi.json, pakiety.json). Analiza, z której pochodzą:
 * docs/OFERTY-VTOOLS-ANALIZA-SEED.md. Instrukcja dla właściciela:
 * docs/SEED-KATALOG-VTOOLS.md.
 *
 *   npx tsx scripts/seed-katalog-vtools.ts                 # NA SUCHO — tylko raport
 *   npx tsx scripts/seed-katalog-vtools.ts --apply         # zapis (najpierw kopia bazy)
 *   npx tsx scripts/seed-katalog-vtools.ts --db <ścieżka>  # inna baza niż ALFA_DB_PATH / ./data/alfa.db
 *   … --report-json <plik>                                 # podsumowanie maszynowe (dla testu)
 *
 * ZASADY:
 * - Domyślnie na sucho: ten sam przebieg co przy zapisie (te same INSERT-y,
 *   klucze obce i walidacje), ale na końcu ROLLBACK. Zapis tylko z `--apply`.
 * - Jedna transakcja — albo wszystko, albo nic.
 * - Idempotencja bez dotykania istniejących wierszy: NIGDY UPDATE ani DELETE.
 *   Towar pomijany przy tym samym SKU / kodzie producenta / nazwie (także
 *   zarchiwizowany), usługa i pakiet — przy tej samej nazwie. Pakiet o istniejącej
 *   nazwie pomijany w całości. Odwołania pakietów do pominiętego towaru/usługi
 *   wskazują na ISTNIEJĄCY wiersz (raport to wypisuje).
 * - Kształt wierszy jak z UI: POST /api/warehouse/items, POST /api/services,
 *   POST /api/offers/packages (te same domyślne wartości, `created_by`,
 *   `price_updated_at`, wpis `activity_log` przy pakiecie, walidacja pozycji
 *   pakietu jak `parsePackageItems` + `assertSlotRangesSane`).
 * - Nie zmienia ustawień (narzut domyślny, próg marży) — tylko o nich przypomina.
 * - Odmawia pracy, gdy baza nie istnieje albo ma niezastosowane migracje.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
// Bez `src/db` — ten moduł nie otwiera bazy (kontrola pliku i migracji idzie PRZED nim).
import { SeedError, assertMigrationsCurrent, fmtZl, loadSeedData } from "../src/lib/catalog-seed-data.js";

// ---------------------------------------------------------------------------
// Argumenty
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]) {
  const out = { apply: false, db: null as string | null, reportJson: null as string | null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") out.apply = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--db" || a === "--report-json") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw new SeedError(`Opcja ${a} wymaga ścieżki`);
      if (a === "--db") out.db = v;
      else out.reportJson = v;
    } else throw new SeedError(`Nieznana opcja: ${a} (dostępne: --apply, --db <ścieżka>, --report-json <plik>, --help)`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Główny przebieg
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]);
    return 0;
  }

  const dbPath = resolve(args.db ?? process.env.ALFA_DB_PATH ?? "./data/alfa.db");
  // Bez tego src/db/index.ts po cichu założyłby PUSTĄ bazę pod złą ścieżką.
  if (!existsSync(dbPath)) throw new SeedError(`Nie ma pliku bazy: ${dbPath} (podaj właściwą ścieżkę przez --db)`);

  // Dane: walidacja spójności, zanim dotkniemy bazy.
  loadSeedData();
  const mig = assertMigrationsCurrent(dbPath);

  // `db` czyta ścieżkę ze zmiennej środowiskowej przy imporcie — ustawiamy ją
  // PRZED dynamicznym importem, żeby `--db` działało jak w aplikacji.
  process.env.ALFA_DB_PATH = dbPath;
  const { planCatalogSeed, applyCatalogSeed } = await import("../src/lib/catalog-seed.js");
  const rep = args.apply ? await applyCatalogSeed({ dbPath }) : planCatalogSeed({ dbPath });

  printReport(rep, mig);
  if (args.reportJson) writeFileSync(args.reportJson, JSON.stringify(rep, null, 2));
  return 0;
}

function printReport(rep: import("../src/lib/catalog-seed.js").CatalogSeedReport, mig: { applied: number; inCode: number }) {
  const ctx = { ...rep.meta, mig };
  const dry = rep.mode === "dry-run";
  const L = (s = "") => console.log(s);
  L("════════════════════════════════════════════════════════════════════");
  L(` SEED KATALOGU V-TOOLS — ${dry ? "NA SUCHO (nic nie zapisano)" : "ZAPIS (--apply)"}`);
  L("════════════════════════════════════════════════════════════════════");
  L(`Baza:            ${rep.dbPath}`);
  L(`Migracje:        aktualne — brak oczekujących (wpisów w bazie ${ctx.mig.applied}, w kodzie ${ctx.mig.inCode})`);
  if (rep.backupPath) L(`Kopia bazy:      ${rep.backupPath}`);
  L(`Przed:           towary ${rep.before.towary}, usługi ${rep.before.uslugi}, pakiety ${rep.before.pakiety} (pozycji ${rep.before.pozycjePakietow})`);
  L(`Dane seeda:      towary ${ctx.data.towary}, usługi ${ctx.data.uslugi}, pakiety ${ctx.data.pakiety} (aktywne ${ctx.data.aktywne}, szkice ${ctx.data.szkice})`);
  L();
  L("ZALEŻNOŚCI");
  L("  Kategorie, producenci, jednostki: wolny tekst — nic do zakładania.");
  L("  Stawki VAT: moduł liczy netto — nic do zakładania.");
  L(`  Magazyny: ${ctx.warehousesCount} (seed nie tworzy stanów ani dokumentów PZ — magazyn niepotrzebny).`);
  L(`  Wiek cen: towary ${ctx.itemPriceStamp.slice(0, 10)}, usługi ${ctx.servicePriceStamp.slice(0, 10)} — żółta kropka „do odświeżenia” od pierwszego dnia.`);
  L();
  const verb = dry ? "DODAŁBY" : "DODANO";
  L(`TOWARY: ${verb} ${rep.towary.added.length}, pominięto ${rep.towary.skipped.length}`);
  for (const s of rep.towary.skipped) L(`  – pominięty ${s.klucz}: ${s.reason}`);
  L(`USŁUGI: ${verb} ${rep.uslugi.added.length}, pominięto ${rep.uslugi.skipped.length}`);
  for (const s of rep.uslugi.skipped) L(`  – pominięta ${s.klucz}: ${s.reason}`);
  L(`PAKIETY: ${verb} ${rep.pakiety.added.length}, pominięto ${rep.pakiety.skipped.length}`);
  for (const p of rep.pakiety.added) {
    const price = [p.oneTime ? `${fmtZl(p.oneTime)} jednorazowo` : "", p.monthly ? `${fmtZl(p.monthly)}/mies.` : ""].filter(Boolean).join(" + ");
    L(`  + ${p.active ? "[aktywny]  " : "[SZKIC]    "}${p.name}`);
    L(`      przy domyślnych: ${price}${p.cost !== null ? `, koszt ${fmtZl(p.cost)}` : ""}${p.match ? "  ✓ zgodne z analizą" : `  ✗ analiza: ${fmtZl(p.expected)}`}`);
  }
  for (const s of rep.pakiety.skipped) L(`  – pominięty ${s.key}: ${s.reason}`);
  L();
  if (rep.warnings.length) {
    L(`OSTRZEŻENIA (${rep.warnings.length})`);
    for (const w of rep.warnings) L(`  ! ${w}`);
    L();
  }
  if (rep.toVerify.length) {
    L(`DO WERYFIKACJI PRZEZ WŁAŚCICIELA (${rep.toVerify.length})`);
    for (const v of rep.toVerify) L(`  ? ${v}`);
    L();
  }
  L("USTAWIENIA (seed ich NIE zmienia)");
  L(`  Narzut domyślny na towary: ${ctx.company.warehouseMarkup}% — rekomendacja 30–35% (Ustawienia firmy).`);
  L(`  Próg ostrzeżenia marży:    ${ctx.company.minMarginPct}% — rekomendacja 20%.`);
  L();
  L(`Po: towary ${rep.after.towary}, usługi ${rep.after.uslugi}, pakiety ${rep.after.pakiety} (pozycji ${rep.after.pozycjePakietow})${dry ? " — tak BY BYŁO; transakcja wycofana" : ""}`);
  const nothing = !rep.towary.added.length && !rep.uslugi.added.length && !rep.pakiety.added.length;
  L(dry ? "Na sucho: nic nie zapisano. Zapis: dodaj --apply." : nothing ? "Nic do dodania — baza bez zmian, kopia niepotrzebna." : "Zapisano (jedna transakcja).");
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    if (e instanceof SeedError) console.error(`\nBŁĄD: ${e.message}`);
    else console.error("\nBŁĄD (nieoczekiwany) — nic nie zapisano:", e);
    process.exit(1);
  });
