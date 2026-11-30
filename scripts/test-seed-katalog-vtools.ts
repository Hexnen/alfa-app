/**
 * Test seeda startowego katalogu V-Tools (scripts/seed-katalog-vtools.ts).
 * Uruchamiać WYŁĄCZNIE przez kopię bazy:
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-seed-katalog-vtools.ts
 *
 * Dwie bazy:
 *  (a) KOPIA bazy dev (ALFA_DB_PATH z test-on-copy) z dwiema fiksturami: towar
 *      o tym samym SKU (inną wielkością liter) i usługa o tej samej nazwie, co
 *      w danych seeda — mają zostać pominięte i NIETKNIĘTE;
 *  (b) ŚWIEŻA PUSTA baza po samych migracjach (odwzorowanie produkcji).
 *
 * Na każdej: na sucho nic nie zapisuje → `--apply` dodaje dokładnie zadeklarowane
 * liczby (+ kopia bazy) → drugie `--apply` dodaje 0 → przez trasy Hono (proces
 * potomny z tą bazą): wyszukanie towaru, oferta z pakietu 1 przy parametrach
 * oferty 1093 = 12 417 zł co do złotówki, pakiet 5 (abonament za kamerę) dla N
 * kamer, pakiety 6–10 nieaktywne, ilości całkowite, wysyłka oferty.
 * Dodatkowo: odmowa przy nieaktualnych migracjach i przy nieistniejącej bazie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, copyFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import Database from "better-sqlite3";

const SEED = "scripts/seed-katalog-vtools.ts";
const PREFIX = "__SEED_VTOOLS_TEST__";
const DATA = "src/lib/catalog-seed-data";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 600)}`}`);
  if (!cond) failures++;
}

const towaryN = (JSON.parse(readFileSync(join(DATA, "towary.json"), "utf8")).towary as unknown[]).length;
const uslugiN = (JSON.parse(readFileSync(join(DATA, "uslugi.json"), "utf8")).uslugi as unknown[]).length;
const pakietyData = JSON.parse(readFileSync(join(DATA, "pakiety.json"), "utf8")).pakiety as {
  name: string;
  active: boolean;
  items: unknown[];
}[];
const pakietyN = pakietyData.length;
const pozycjeN = pakietyData.reduce((s, p) => s + p.items.length, 0);

if (process.argv.includes("--api-check")) {
  await apiCheck();
} else {
  await main();
}
process.exit(failures === 0 ? 0 : 1);

// ---------------------------------------------------------------------------

function runSeed(dbPath: string, extra: string[] = [], reportPath?: string) {
  const args = ["tsx", SEED, "--db", dbPath, ...extra, ...(reportPath ? ["--report-json", reportPath] : [])];
  const r = spawnSync("npx", args, { encoding: "utf8", env: { ...process.env, ALFA_DB_PATH: "/nonexistent/do-not-use.db" } });
  const report = reportPath && existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null;
  if (reportPath) rmSync(reportPath, { force: true });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", report };
}

function snapshot(dbPath: string) {
  const c = new Database(dbPath, { readonly: true });
  const one = (q: string) => (c.prepare(q).get() as { n: number }).n;
  const s = {
    items: one("SELECT count(*) n FROM warehouse_items"),
    itemsMax: one("SELECT coalesce(max(id),0) n FROM warehouse_items"),
    services: one("SELECT count(*) n FROM services"),
    packages: one("SELECT count(*) n FROM offer_packages"),
    packageItems: one("SELECT count(*) n FROM offer_package_items"),
    activity: one("SELECT count(*) n FROM activity_log"),
    stock: one("SELECT count(*) n FROM warehouse_stock"),
    docs: one("SELECT count(*) n FROM warehouse_documents"),
  };
  c.close();
  return s;
}

function backupsIn(dbPath: string): string[] {
  const dir = join(dirname(dbPath), "backups");
  return existsSync(dir) ? readdirSync(dir).filter((n) => n.includes("przed-seed-vtools")).map((n) => join(dir, n)) : [];
}

function runApiCheck(dbPath: string, fresh: boolean) {
  const r = spawnSync("npx", ["tsx", "scripts/test-seed-katalog-vtools.ts", "--api-check"], {
    stdio: "inherit",
    env: { ...process.env, ALFA_DB_PATH: dbPath, SEED_TEST_FRESH: fresh ? "1" : "0" },
  });
  ok(`[${fresh ? "pusta" : "kopia"}] sprawdzenia przez API przeszły`, r.status === 0, r.status);
}

/** Pełny cykl: sucho → apply → apply ponownie. Zwraca nic; liczy porażki. */
function cycle(tag: string, dbPath: string, expected: { towary: number; uslugi: number; pakiety: number }, skippedKeys: string[]) {
  const rep = (n: string) => join(dirname(dbPath), `${n}.json`);

  // --- Na sucho -------------------------------------------------------------
  const s0 = snapshot(dbPath);
  const b0 = backupsIn(dbPath).length;
  const dry = runSeed(dbPath, [], rep("dry"));
  ok(`[${tag}] na sucho: kod wyjścia 0`, dry.status === 0, dry.stderr);
  ok(`[${tag}] na sucho: raport mówi „NA SUCHO”`, dry.stdout.includes("NA SUCHO (nic nie zapisano)"), dry.stdout.slice(0, 300));
  ok(`[${tag}] na sucho: baza bez zmian`, JSON.stringify(snapshot(dbPath)) === JSON.stringify(s0), { before: s0, after: snapshot(dbPath) });
  ok(`[${tag}] na sucho: bez kopii bazy`, backupsIn(dbPath).length === b0);
  ok(
    `[${tag}] na sucho: plan ${expected.towary}/${expected.uslugi}/${expected.pakiety}`,
    dry.report?.towary.added.length === expected.towary &&
      dry.report?.uslugi.added.length === expected.uslugi &&
      dry.report?.pakiety.added.length === expected.pakiety,
    dry.report && { t: dry.report.towary.added.length, u: dry.report.uslugi.added.length, p: dry.report.pakiety.added.length }
  );
  const skipped = [...(dry.report?.towary.skipped ?? []), ...(dry.report?.uslugi.skipped ?? [])].map((s: { klucz: string }) => s.klucz).sort();
  ok(`[${tag}] na sucho: pomija dokładnie ${JSON.stringify(skippedKeys)}`, JSON.stringify(skipped) === JSON.stringify([...skippedKeys].sort()), skipped);
  ok(
    `[${tag}] na sucho: ceny wszystkich pakietów zgodne z analizą`,
    (dry.report?.pakiety.added ?? []).every((p: { match: boolean }) => p.match),
    dry.report?.pakiety.added.filter((p: { match: boolean }) => !p.match)
  );

  // --- Zapis ----------------------------------------------------------------
  const ap = runSeed(dbPath, ["--apply"], rep("apply"));
  ok(`[${tag}] --apply: kod wyjścia 0`, ap.status === 0, ap.stderr);
  const s1 = snapshot(dbPath);
  ok(
    `[${tag}] --apply: +${expected.towary} towarów, +${expected.uslugi} usług, +${expected.pakiety} pakietów, +${pozycjeN} pozycji`,
    s1.items - s0.items === expected.towary &&
      s1.services - s0.services === expected.uslugi &&
      s1.packages - s0.packages === expected.pakiety &&
      s1.packageItems - s0.packageItems === pozycjeN,
    { s0, s1 }
  );
  // + jeden wpis z mapą zasianych pozycji (bugfixy po 1.26.2: trwały identyfikator dla listy „do przejrzenia”).
  ok(`[${tag}] --apply: wpis activity_log na każdy pakiet + mapa zasianych pozycji`, s1.activity - s0.activity === expected.pakiety + 1, { s0, s1 });
  ok(`[${tag}] --apply: bez stanów i dokumentów magazynowych`, s1.stock === s0.stock && s1.docs === s0.docs, { s0, s1 });
  const backups = backupsIn(dbPath);
  ok(`[${tag}] --apply: kopia bazy założona i wypisana`, backups.length === b0 + 1 && ap.stdout.includes(backups[backups.length - 1] ?? "∅"), backups);
  if (backups.length) {
    const c = new Database(backups[backups.length - 1], { readonly: true });
    const n = (c.prepare("SELECT count(*) n FROM warehouse_items").get() as { n: number }).n;
    c.close();
    ok(`[${tag}] kopia bazy ma stan sprzed seeda`, n === s0.items, n);
    for (const b of backups) rmSync(b, { force: true });
  }

  // --- Drugi raz ------------------------------------------------------------
  const again = runSeed(dbPath, ["--apply"], rep("again"));
  ok(`[${tag}] drugie --apply: kod wyjścia 0`, again.status === 0, again.stderr);
  ok(
    `[${tag}] drugie --apply: dodaje 0`,
    again.report?.towary.added.length === 0 && again.report?.uslugi.added.length === 0 && again.report?.pakiety.added.length === 0,
    again.report && { t: again.report.towary.added.length, u: again.report.uslugi.added.length, p: again.report.pakiety.added.length }
  );
  const s2 = snapshot(dbPath);
  ok(`[${tag}] drugie --apply: liczności bez zmian`, s2.items === s1.items && s2.services === s1.services && s2.packages === s1.packages && s2.packageItems === s1.packageItems, { s1, s2 });
  for (const b of backupsIn(dbPath)) rmSync(b, { force: true });
}

async function main() {
  const source = process.env.ALFA_DB_PATH;
  if (!source || resolve(source) === resolve("data/alfa.db")) {
    console.error("Ten test zapisuje do bazy — uruchom go przez scripts/test-on-copy.ts (ALFA_DB_PATH = kopia).");
    process.exit(1);
  }
  const work = mkdtempSync(join(tmpdir(), "seed-vtools-"));
  try {
    // ===== (a) KOPIA bazy dev =====
    console.log("\n--- (a) kopia bazy dev ---");
    const copy = join(work, "copy", "alfa.db");
    mkdirSync(dirname(copy), { recursive: true });
    {
      const src = new Database(source, { readonly: true });
      await src.backup(copy);
      src.close();
    }
    // Fikstury: istniejący towar o SKU z danych seeda (inna wielkość liter)
    // i usługa o nazwie z danych seeda — mają zostać pominięte i nietknięte.
    const fx = new Database(copy);
    fx.prepare(
      "INSERT INTO warehouse_items (sku, name, unit, purchase_price, sale_price, description) VALUES ('nvr-dahua-2104', ?, 'szt', 1, 999, ?)"
    ).run(`${PREFIX} istniejący rejestrator`, PREFIX);
    fx.prepare("INSERT INTO services (name, category, unit, cost, price, description) VALUES ('nocleg ekipy MONTAŻOWEJ', 'inne', 'szt', 5, 777, ?)").run(PREFIX);
    const fxItem = JSON.stringify(fx.prepare("SELECT * FROM warehouse_items WHERE sku = 'nvr-dahua-2104'").get());
    const fxSvc = JSON.stringify(fx.prepare("SELECT * FROM services WHERE description = ?").get(PREFIX));
    fx.close();

    cycle("kopia", copy, { towary: towaryN - 1, uslugi: uslugiN - 1, pakiety: pakietyN }, ["nvr-dahua-2104", "u-nocleg"]);
    {
      const c = new Database(copy, { readonly: true });
      ok("[kopia] istniejący towar o tym samym SKU nie zmieniony", JSON.stringify(c.prepare("SELECT * FROM warehouse_items WHERE sku = 'nvr-dahua-2104'").get()) === fxItem);
      ok("[kopia] istniejąca usługa o tej samej nazwie nie zmieniona", JSON.stringify(c.prepare("SELECT * FROM services WHERE description = ?").get(PREFIX)) === fxSvc);
      const dupSku = (c.prepare("SELECT count(*) n FROM warehouse_items WHERE lower(sku) = 'nvr-dahua-2104'").get() as { n: number }).n;
      ok("[kopia] brak duplikatu SKU", dupSku === 1, dupSku);
      c.close();
    }
    runApiCheck(copy, false);

    // ===== (b) ŚWIEŻA PUSTA baza po migracjach =====
    console.log("\n--- (b) świeża pusta baza po migracjach ---");
    const fresh = join(work, "fresh", "alfa.db");
    const mig = spawnSync("npx", ["tsx", "src/db/migrate.ts"], { encoding: "utf8", env: { ...process.env, ALFA_DB_PATH: fresh } });
    ok("[pusta] migracje na świeżej bazie", mig.status === 0, mig.stderr);
    const empty = snapshot(fresh);
    ok("[pusta] katalog pusty przed seedem", empty.items === 0 && empty.services === 0 && empty.packages === 0, empty);

    // Odmowa przy nieaktualnych migracjach — na kopii pustej bazy z usuniętą ostatnią migracją.
    const stale = join(work, "stale", "alfa.db");
    mkdirSync(dirname(stale), { recursive: true });
    copyFileSync(fresh, stale);
    {
      const c = new Database(stale);
      c.prepare("DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)").run();
      c.close();
    }
    const st = runSeed(stale, ["--apply"]);
    ok("[stara] odmowa przy niezastosowanych migracjach (kod ≠ 0)", st.status !== 0 && st.stderr.includes("niezastosowanych migracji"), st.stderr);
    ok("[stara] nic nie zapisano i bez kopii", snapshot(stale).items === 0 && backupsIn(stale).length === 0);

    const missing = join(work, "nie-ma", "alfa.db");
    const ms = runSeed(missing);
    ok("[brak pliku] odmowa (kod ≠ 0) i nie zakłada bazy", ms.status !== 0 && !existsSync(missing), ms.stderr);

    cycle("pusta", fresh, { towary: towaryN, uslugi: uslugiN, pakiety: pakietyN }, []);
    runApiCheck(fresh, true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(failures === 0 ? "\nWszystkie sprawdzenia seeda przeszły." : `\n${failures} sprawdzeń nie przeszło.`);
}

// ---------------------------------------------------------------------------
// Proces potomny: trasy Hono na wskazanej bazie (ALFA_DB_PATH)
// ---------------------------------------------------------------------------

async function apiCheck() {
  const tag = process.env.SEED_TEST_FRESH === "1" ? "pusta/API" : "kopia/API";
  const { Hono } = await import("hono");
  const { db, schema } = await import("../src/db/index.js");
  const offers = (await import("../src/routes/offers.js")).default;
  const warehouse = (await import("../src/routes/warehouse.js")).default;
  const services = (await import("../src/routes/services.js")).default;
  const { isIntegerUnit } = await import("../src/routes/warehouse.js");

  const realUserId = db.select({ id: schema.users.id }).from(schema.users).all()[0]?.id ?? null;
  const user = {
    id: realUserId,
    email: "seed-test@example.com",
    displayName: "Seed test",
    role: "user",
    permissions: JSON.stringify({
      "technical/oferty": "edit",
      "technical/oferty-koszty": "edit",
      "technical/magazyn": "edit",
      "technical/uslugi": "edit",
    }),
  };
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user" as never, user as never);
    await next();
  });
  app.route("/offers", offers);
  app.route("/warehouse", warehouse);
  app.route("/services", services);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: string, path: string, body?: unknown): Promise<any> => {
    const res = await app.request(path, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    return { status: res.status, ...((await res.json().catch(() => null)) ?? {}) };
  };

  // --- Wyszukanie towaru (jak wyszukiwarka pozycji oferty i lista magazynu) ---
  const cat = await call("GET", "/offers/catalog/items");
  const kenik = (cat.data ?? []).find((i: { name: string }) => i.name.toLowerCase().includes("kg-4430tas-il"));
  ok(`[${tag}] katalog ofert: wyszukanie „KG-4430TAS-IL”`, !!kenik && kenik.effectiveSalePrice === 280 && kenik.sku === "KAM-KENIK-4430", kenik);
  const wh = await call("GET", "/warehouse/items");
  const whKenik = (wh.data ?? []).find((i: { sku: string | null }) => i.sku === "KAM-KENIK-4430");
  ok(`[${tag}] magazyn: towar z ceną zakupu i sprzedaży, stan 0`, !!whKenik && whKenik.purchasePrice === 215 && whKenik.salePrice === 280, whKenik);
  if (whKenik) {
    const age = (Date.now() - new Date(whKenik.priceUpdatedAt).getTime()) / 86400000;
    ok(`[${tag}] wiek ceny towaru: tuż za progiem 6 mies. (żółty)`, age > 182 && age < 190, whKenik.priceUpdatedAt);
  }
  const wd = (wh.data ?? []).find((i: { sku: string | null }) => i.sku === "HDD-WD-1TB");
  ok(`[${tag}] dysk WD 1 TB zasiany bez cen`, !!wd && wd.purchasePrice === null && wd.salePrice === null && wd.priceUpdatedAt === null, wd);
  const svc = await call("GET", "/services");
  const obchody = (svc.data ?? []).find((s: { name: string }) => s.name.startsWith("Abonament: wideo obchody"));
  ok(`[${tag}] usługa abonamentowa 30 zł, koszt 10 zł`, !!obchody && obchody.price === 30 && obchody.cost === 10, obchody);

  // --- Pakiety ---------------------------------------------------------------
  const names = new Set(pakietyData.map((p) => p.name));
  const activeList = ((await call("GET", "/offers/packages")).data ?? []).filter((p: { name: string }) => names.has(p.name));
  const allList = ((await call("GET", "/offers/packages?includeInactive=1")).data ?? []).filter((p: { name: string }) => names.has(p.name));
  ok(`[${tag}] 5 pakietów aktywnych`, activeList.length === 5, activeList.map((p: { name: string }) => p.name));
  ok(`[${tag}] 10 pakietów razem, 6–10 nieaktywne`, allList.length === 10 && pakietyData.slice(5).every((d) => allList.find((p: { name: string; active: boolean }) => p.name === d.name)?.active === false), allList.map((p: { name: string; active: boolean }) => [p.name, p.active]));
  const pkgId = (i: number) => allList.find((p: { name: string }) => p.name === pakietyData[i].name)?.id;

  // --- Oferta z pakietu 1 przy parametrach 1093 (8 kamer, 1 megafon) ----------
  const offerA = await call("POST", "/offers", { clientName: `${PREFIX} Klient`, site: `${PREFIX} Obiekt`, notes: PREFIX });
  ok(`[${tag}] oferta utworzona`, offerA.status === 201, offerA);
  const idA = offerA.data?.id;
  const s1 = await call("POST", `/offers/${idA}/sections`, { packageId: pkgId(0), params: { kamery: 8, megafony: 1 } });
  ok(`[${tag}] sekcja z pakietu 1 (CCTV Kenik) dodana`, s1.status === 201, s1.error);
  ok(`[${tag}] pakiet 1 przy 8 kamerach i 1 megafonie = 12 417 zł (oferta 1093)`, s1.data?.totals?.oneTimePrice === 12417, s1.data?.totals);
  const s5 = await call("POST", `/offers/${idA}/sections`, { packageId: pkgId(4), params: { kamery: 8 } });
  ok(`[${tag}] pakiet 5 (ZDW) przy 8 kamerach = 1000 zł/mies. (oferta 1093)`, s5.status === 201 && s5.data?.totals?.monthlyTotal === 1000, s5.data?.totals ?? s5.error);
  const intOk = (items: { qty: number; unit: string; source: string }[]) =>
    items.every((it) => it.source !== "warehouse" || !isIntegerUnit(it.unit) || Number.isInteger(it.qty));
  ok(`[${tag}] oferta A: ilości towarów w jednostkach niepodzielnych są całkowite`, intOk(s5.data?.items ?? []), s5.data?.items);
  const sent = await call("POST", `/offers/${idA}/send`);
  ok(`[${tag}] oferta z zasianych pozycji przechodzi wysyłkę`, sent.status === 200 && (sent.data?.offer?.status ?? sent.data?.status) === "sent", sent.error ?? sent.data);

  // --- Oferta B: pakiet 1 przy 19 kamerach (32 kan.) + pakiet 5 dla N = 19 -----
  const offerB = await call("POST", "/offers", { clientName: `${PREFIX} Klient B`, notes: PREFIX });
  const idB = offerB.data?.id;
  const b1 = await call("POST", `/offers/${idB}/sections`, { packageId: pkgId(0), params: { kamery: 19, megafony: 2 } });
  ok(`[${tag}] pakiet 1 przy 19 kamerach i 2 megafonach = 26 425 zł (analiza)`, b1.data?.totals?.oneTimePrice === 26425, b1.data?.totals ?? b1.error);
  const names19 = (b1.data?.items ?? []).map((i: { name: string; qty: number }) => `${i.qty}× ${i.name}`);
  ok(
    `[${tag}] przy 19 kamerach slot wybiera rejestrator 32 kan. i 2 dyski, 5 switchy Pulsar`,
    names19.some((n: string) => n.startsWith("1× Rejestrator IP Kenik KG-NVR60232")) &&
      names19.some((n: string) => n.startsWith("2× Dysk HDD 6 TB")) &&
      names19.some((n: string) => n.startsWith("5× Switch PoE Pulsar")) &&
      !names19.some((n: string) => n.includes("KG-NVR40116")),
    names19
  );
  const N = 19;
  const b5 = await call("POST", `/offers/${idB}/sections`, { packageId: pkgId(4), params: { kamery: N } });
  ok(`[${tag}] pakiet 5 (ZDW) dla ${N} kamer = ${N}×(30+70) + 100 + 100 = ${N * 100 + 200} zł/mies.`, b5.data?.totals?.monthlyTotal === N * 100 + 200, b5.data?.totals ?? b5.error);
  const b7 = await call("POST", `/offers/${idB}/sections`, { packageId: pkgId(0), params: { kamery: 7, megafony: 0 } });
  ok(`[${tag}] pakiet 1 przy 7 kamerach: switch Pulsar ⌈7/4⌉ = 2 (bez ułamków)`, b7.status === 201 && intOk(b7.data?.items ?? []), b7.error ?? b7.data?.items);
  const sentB = await call("POST", `/offers/${idB}/send`);
  ok(`[${tag}] oferta B przechodzi wysyłkę`, sentB.status === 200 && (sentB.data?.offer?.status ?? sentB.data?.status) === "sent", sentB.error ?? sentB.data);
}
