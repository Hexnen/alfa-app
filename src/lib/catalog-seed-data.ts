/**
 * Dane STARTOWEGO KATALOGU z ofert V-Tools (towary, usługi, pakiety) i rzeczy,
 * które da się sprawdzić BEZ otwierania bazy aplikacji: wczytanie i walidacja
 * plików, kontrola migracji (osobne połączenie tylko do odczytu).
 *
 * Moduł świadomie NIE importuje `src/db` — skrypt `scripts/seed-katalog-vtools.ts`
 * musi sprawdzić plik bazy i migracje, ZANIM `src/db/index.ts` otworzy (albo po
 * cichu założy) bazę pod ścieżką z ALFA_DB_PATH.
 *
 * Dane leżą obok, w `src/lib/catalog-seed-data/*.json` — w katalogu `src/`, który
 * trafia do obrazu produkcyjnego (Dockerfile: `COPY src ./src`, serwer chodzi przez
 * tsx ze źródeł), więc panel admina i skrypt czytają ten sam plik i w dev, i na
 * produkcji. Ścieżka liczona od TEGO pliku, nie od katalogu roboczego.
 *
 * Logika zapisu: src/lib/catalog-seed.ts. Opis: docs/SEED-KATALOG-VTOOLS.md.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

export const SEED_DATA_DIR = fileURLToPath(new URL("./catalog-seed-data/", import.meta.url));
const JOURNAL = fileURLToPath(new URL("../db/migrations/meta/_journal.json", import.meta.url));

/** Login wpisywany w `created_by` zasianych wierszy — po nim poznajemy „nasze” pozycje. */
export const SEED_LOGIN = "seed:vtools-2026-11";
/** Rekomendowany próg marży (P6) — do ostrzeżeń, gdy w ustawieniach firmy próg = 0. */
export const MARGIN_WARN_PCT = 20;

/** Błąd „dla człowieka” — komunikat idzie wprost do raportu / panelu. */
export class SeedError extends Error {}

export interface SeedTowar {
  klucz: string;
  sku: string | null;
  nazwa: string;
  kategoria: string | null;
  producent: string | null;
  kodProducenta: string | null;
  jm: string;
  cenaZakupu: number | null;
  cenaSprzedazy: number | null;
  pewnosc: string;
  oferty: string;
  uwagi: string | null;
  doWeryfikacji: string | null;
}
export interface SeedUsluga {
  klucz: string;
  nazwa: string;
  kategoria: string;
  system: string | null;
  jm: string;
  rozliczenie: "one_time" | "monthly";
  koszt: number;
  cena: number;
  pewnosc: string;
  oferty: string;
  uwagi: string | null;
  doWeryfikacji: string | null;
}
export interface SeedPakietItem {
  ref: string;
  source: "warehouse" | "service";
  kind: string;
  billing: string;
  qtyBase: number;
  qtyPerParam: number;
  paramKey: string | null;
  qtyRound: string;
  slot: string | null;
  paramMin: number | null;
  paramMax: number | null;
  unitPriceOverride: number | null;
}
export interface SeedPakiet {
  key: string;
  name: string;
  category: string;
  manufacturer: string | null;
  mode: string;
  params: { key: string; label: string; default: number; min: number; max?: number }[];
  active: boolean;
  position: number;
  description: string | null;
  kontrola: { cenaPrzyDomyslnych: number; pewnosc: string; oferty: string[] };
  items: SeedPakietItem[];
}
export interface SeedData {
  towary: SeedTowar[];
  uslugi: SeedUsluga[];
  pakiety: SeedPakiet[];
}

function loadJson<T>(file: string, key: string): T[] {
  const path = SEED_DATA_DIR + file;
  if (!existsSync(path)) throw new SeedError(`Brak pliku danych: ${path}`);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new SeedError(`Plik ${path} nie jest poprawnym JSON-em: ${(e as Error).message}`);
  }
  const arr = parsed[key];
  if (!Array.isArray(arr)) throw new SeedError(`Plik ${path}: brak tablicy „${key}”`);
  return arr as T[];
}

/** Wczytuje i waliduje dane seeda (spójność, bez bazy). Rzuca SeedError. */
export function loadSeedData(): SeedData {
  const data = {
    towary: loadJson<SeedTowar>("towary.json", "towary"),
    uslugi: loadJson<SeedUsluga>("uslugi.json", "uslugi"),
    pakiety: loadJson<SeedPakiet>("pakiety.json", "pakiety"),
  };
  validateData(data.towary, data.uslugi, data.pakiety);
  return data;
}

// ---------------------------------------------------------------------------
// Normalizacja do dopasowań
// ---------------------------------------------------------------------------

export const normName = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
export const normSku = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
export const normCode = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, "");

export const fmtZl = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "—"
    : n.toLocaleString("pl-PL", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + " zł";

/** Data `months` miesięcy kalendarzowych i `days` dni wstecz (jak monthsAgo w price-age.ts). */
export function backdate(now: Date, months: number, days: number): string {
  const d = new Date(now.getTime());
  d.setMonth(d.getMonth() - months);
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

export function describeItem(t: SeedTowar): string {
  const parts = ["Kartoteka startowa z ofert V-Tools (XI 2026)."];
  if (t.doWeryfikacji) parts.push(`DO WERYFIKACJI: ${t.doWeryfikacji}`);
  if (t.uwagi) parts.push(t.uwagi);
  return parts.join(" ");
}
export function describeService(u: SeedUsluga): string {
  const parts = ["Katalog startowy z ofert V-Tools (XI 2026)."];
  if (u.doWeryfikacji) parts.push(`DO WERYFIKACJI: ${u.doWeryfikacji}`);
  if (u.uwagi) parts.push(u.uwagi);
  return parts.join(" ");
}

// ---------------------------------------------------------------------------
// Kontrola migracji (surowe połączenie tylko do odczytu, PRZED otwarciem `db`)
// ---------------------------------------------------------------------------

export function assertMigrationsCurrent(dbPath: string) {
  const journal = JSON.parse(readFileSync(JOURNAL, "utf8")) as { entries: { when: number; tag: string }[] };
  const whens = journal.entries.map((e) => Number(e.when));
  const maxWhen = Math.max(...whens);

  let conn: Database.Database;
  try {
    conn = new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch (e) {
    throw new SeedError(`Nie da się otworzyć bazy ${dbPath}: ${(e as Error).message}`);
  }
  try {
    const hasTable = conn
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'")
      .get();
    if (!hasTable)
      throw new SeedError(
        `Baza ${dbPath} nie ma tabeli migracji — to nie jest zmigrowana baza Alfa App. Uruchom aplikację (migruje się przy starcie) albo „npx tsx src/db/migrate.ts”.`
      );
    const rows = conn.prepare("SELECT created_at FROM __drizzle_migrations").all() as { created_at: number }[];
    const last = rows.length ? Math.max(...rows.map((r) => Number(r.created_at))) : null;
    const pending = journal.entries.filter((e) => last === null || Number(e.when) > last);
    if (pending.length)
      throw new SeedError(
        `Baza ma ${pending.length} niezastosowanych migracji (np. ${pending[0].tag}). ` +
          "Seed pracuje tylko na aktualnym schemacie: wdroż/uruchom aplikację (migruje się przy starcie) albo „npx tsx src/db/migrate.ts”, potem ponów."
      );
    if (last !== null && last > maxWhen)
      throw new SeedError(
        "Baza ma migracje nowsze niż ten kod (inna wersja aplikacji) — uruchom seed z kodu, który odpowiada bazie."
      );
    return { applied: rows.length, inCode: whens.length };
  } finally {
    conn.close();
  }
}

// ---------------------------------------------------------------------------
// Walidacja danych
// ---------------------------------------------------------------------------

export function validateData(towary: SeedTowar[], uslugi: SeedUsluga[], pakiety: SeedPakiet[]) {
  const problems: string[] = [];
  const dup = <T>(arr: T[], key: (x: T) => string, what: string) => {
    const seen = new Set<string>();
    for (const x of arr) {
      const k = key(x);
      if (!k) continue;
      if (seen.has(k)) problems.push(`Powtórzony ${what}: „${k}”`);
      seen.add(k);
    }
  };
  dup(towary, (t) => t.klucz, "klucz towaru");
  dup(towary, (t) => normSku(t.sku), "SKU");
  dup(towary, (t) => normCode(t.kodProducenta), "kod producenta");
  dup(towary, (t) => normName(t.nazwa), "nazwa towaru");
  dup(uslugi, (u) => u.klucz, "klucz usługi");
  dup(uslugi, (u) => normName(u.nazwa), "nazwa usługi");
  dup(pakiety, (p) => p.key, "klucz pakietu");
  dup(pakiety, (p) => normName(p.name), "nazwa pakietu");
  const money = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);
  for (const t of towary) {
    if (!t.nazwa?.trim()) problems.push(`Towar ${t.klucz}: brak nazwy`);
    if (!money(t.cenaZakupu) || !money(t.cenaSprzedazy)) problems.push(`Towar ${t.klucz}: cena musi być liczbą ≥ 0 albo null`);
  }
  for (const u of uslugi) {
    if (!u.nazwa?.trim() || u.nazwa.length > 200) problems.push(`Usługa ${u.klucz}: brak nazwy albo dłuższa niż 200 znaków`);
    if (!money(u.koszt) || !money(u.cena) || u.koszt === null || u.cena === null) problems.push(`Usługa ${u.klucz}: koszt i cena muszą być liczbami ≥ 0`);
  }
  const tk = new Set(towary.map((t) => t.klucz));
  const uk = new Set(uslugi.map((u) => u.klucz));
  for (const p of pakiety) {
    const keys = new Set(p.params.map((d) => d.key));
    if (p.mode === "parametric" && p.params.some((d) => !d.key)) problems.push(`Pakiet ${p.key}: parametr bez klucza`);
    p.items.forEach((it, i) => {
      const w = `Pakiet ${p.key}, pozycja ${i + 1}`;
      if (it.source === "warehouse" ? !tk.has(it.ref) : it.source === "service" ? !uk.has(it.ref) : true)
        problems.push(`${w}: ref „${it.ref}” nie wskazuje ${it.source === "service" ? "usługi" : "towaru"} z danych seeda`);
      if (p.mode === "parametric" && it.paramKey && !keys.has(it.paramKey)) problems.push(`${w}: parametr „${it.paramKey}” nie jest zdefiniowany w pakiecie`);
      for (const [n, v] of [["qtyBase", it.qtyBase], ["qtyPerParam", it.qtyPerParam]] as const)
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0) problems.push(`${w}: ${n} musi być liczbą ≥ 0`);
      if (it.unitPriceOverride !== null && !money(it.unitPriceOverride)) problems.push(`${w}: cena narzucona musi być liczbą ≥ 0`);
      // Reguły parsePackageItems: zakres tylko ze slotem, zakres niepusty.
      if (!it.slot && (it.paramMin !== null || it.paramMax !== null)) problems.push(`${w}: zakres działa tylko w slocie`);
      if (it.paramMin !== null && it.paramMax !== null && it.paramMin > it.paramMax) problems.push(`${w}: pusty zakres`);
    });
    // assertSlotRangesSane: zakresy w jednym slocie rozłączne.
    const bySlot = new Map<string, { i: number; it: SeedPakietItem }[]>();
    p.items.forEach((it, i) => {
      if (!it.slot) return;
      bySlot.set(it.slot, [...(bySlot.get(it.slot) ?? []), { i, it }]);
    });
    for (const [slot, g] of bySlot)
      for (let a = 0; a < g.length; a++)
        for (let b = a + 1; b < g.length; b++) {
          const x = g[a].it, y = g[b].it;
          const disjoint =
            (x.paramMax !== null && y.paramMin !== null && x.paramMax < y.paramMin) ||
            (y.paramMax !== null && x.paramMin !== null && y.paramMax < x.paramMin);
          if (!disjoint) problems.push(`Pakiet ${p.key}: slot „${slot}” — zakresy pozycji ${g[a].i + 1} i ${g[b].i + 1} nachodzą na siebie`);
        }
  }
  if (problems.length) throw new SeedError(`Dane seeda są niespójne:\n  - ${problems.join("\n  - ")}`);
}
