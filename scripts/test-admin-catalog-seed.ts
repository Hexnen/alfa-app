/**
 * Test zasiania katalogu startowego Z PANELU ADMINA (src/routes/admin-catalog-seed.ts).
 * Uruchamiać WYŁĄCZNIE przez kopię bazy:
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-admin-catalog-seed.ts
 *
 * Dwie bazy, każda w osobnym procesie potomnym (moduł `src/db` wiąże się z bazą przy imporcie):
 *  (a) KOPIA bazy dev (z test-on-copy) — kopia do katalogu tymczasowego,
 *  (b) ŚWIEŻA PUSTA baza po samych migracjach.
 * Na każdej: zwykły użytkownik i użytkownik z samym kluczem magazynu → 403;
 * plan nic nie zapisuje; apply bez potwierdzenia → 400; równoczesne apply → 409;
 * apply dodaje dokładne liczby i robi kopię (obok bazy testowej, NIE w data/ repo);
 * drugie apply dodaje 0 i nie robi kopii; plan po zasianiu = „nic do dodania” + kto zasiał;
 * lista „do przejrzenia” maleje po poprawieniu pozycji (cena, koszt, zapis, próg marży).
 * Pobranie kopii sprzed zasiania z panelu (GET /admin/maintenance/backups/download?name=…):
 * admin dostaje dokładnie plik (+ wpis w dzienniku), nie-admin 403, nazwy z `..`, `/`,
 * ścieżki bezwzględne, spoza listy i dowiązanie do pliku poza katalogiem kopii → 400/404.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";

const DATA = "src/lib/catalog-seed-data";
let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 600)}`}`);
  if (!cond) failures++;
}

const towaryN = (JSON.parse(readFileSync(join(DATA, "towary.json"), "utf8")).towary as unknown[]).length;
const uslugiN = (JSON.parse(readFileSync(join(DATA, "uslugi.json"), "utf8")).uslugi as unknown[]).length;
const pakiety = JSON.parse(readFileSync(join(DATA, "pakiety.json"), "utf8")).pakiety as { items: unknown[] }[];
const pakietyN = pakiety.length;
const pozycjeN = pakiety.reduce((s, p) => s + p.items.length, 0);

if (process.argv.includes("--child")) await child();
else await main();
process.exit(failures === 0 ? 0 : 1);

// ---------------------------------------------------------------------------

async function main() {
  const source = process.env.ALFA_DB_PATH;
  if (!source || resolve(source) === resolve("data/alfa.db")) {
    console.error("Ten test zapisuje do bazy — uruchom go przez scripts/test-on-copy.ts (ALFA_DB_PATH = kopia).");
    process.exit(1);
  }
  // Rozliczenie wynika z rodzaju (docs/PAKIETY-ROZLICZENIE-2026-11-30.md) — katalog startowy zgodny z regułą.
  {
    const { billingRuleError } = await import("../src/lib/offer-item-billing.js");
    const items = (pakiety as { name: string; items: { kind: string; billing: string; ref?: string }[] }[]).flatMap((p) =>
      p.items.map((it) => ({ pkg: p.name, ref: it.ref, err: billingRuleError(it.kind as never, it.billing as never) }))
    );
    const bad = items.filter((i) => i.err);
    ok(`RB: katalog startowy — wszystkie ${items.length} pozycji pakietów mają rozliczenie zgodne z rodzajem`, bad.length === 0, bad);
    ok("RB: reguła odrzuca „Robocizna, miesięcznie” i „Abonament, jednorazowo”, „Inne” — wolny wybór",
      !!billingRuleError("labour", "monthly") && !!billingRuleError("subscription", "one_time") && !!billingRuleError("material", "monthly") &&
        billingRuleError("other", "monthly") === null && billingRuleError("other", "one_time") === null);
    const seedSrc = readFileSync("src/lib/catalog-seed.ts", "utf8");
    ok("RB: walidacja seeda (enumChecks) stosuje regułę → SeedError", /billingRuleError\(it\.kind[\s\S]{0,120}throw new SeedError\(ruleErr\)/.test(seedSrc));
  }
  const repoBackups = existsSync("data/backups") ? readdirSync("data/backups").length : 0;
  const work = mkdtempSync(join(tmpdir(), "admin-seed-"));
  try {
    console.log("\n--- (a) kopia bazy dev ---");
    const copy = join(work, "copy", "alfa.db");
    mkdirSync(dirname(copy), { recursive: true });
    {
      const src = new Database(source, { readonly: true });
      await src.backup(copy);
      src.close();
    }
    runChild(copy, "kopia");

    console.log("\n--- (b) świeża pusta baza po migracjach ---");
    const fresh = join(work, "fresh", "alfa.db");
    const mig = spawnSync("npx", ["tsx", "src/db/migrate.ts"], { encoding: "utf8", env: { ...process.env, ALFA_DB_PATH: fresh } });
    ok("[pusta] migracje na świeżej bazie", mig.status === 0, mig.stderr);
    runChild(fresh, "pusta");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const after = existsSync("data/backups") ? readdirSync("data/backups").length : 0;
  ok("kopie z testu NIE trafiły do data/backups repo", after === repoBackups, { before: repoBackups, after });
  console.log(failures === 0 ? "\nWszystkie sprawdzenia przeszły." : `\n${failures} sprawdzeń nie przeszło.`);
}

function runChild(dbPath: string, tag: string) {
  const r = spawnSync("npx", ["tsx", "scripts/test-admin-catalog-seed.ts", "--child"], {
    stdio: "inherit",
    env: { ...process.env, ALFA_DB_PATH: dbPath, SEED_TEST_TAG: tag },
  });
  ok(`[${tag}] proces z trasami przeszedł`, r.status === 0, r.status);
}

function basenameOf(p: string) {
  return p.split("/").pop() ?? p;
}

// ---------------------------------------------------------------------------
// Proces potomny: trasy Hono na wskazanej bazie
// ---------------------------------------------------------------------------

async function child() {
  const tag = process.env.SEED_TEST_TAG ?? "?";
  const dbPath = process.env.ALFA_DB_PATH!;
  const { Hono } = await import("hono");
  const { db, schema } = await import("../src/db/index.js");
  const seedRoutes = (await import("../src/routes/admin-catalog-seed.js")).default;
  const companyRoutes = (await import("../src/routes/admin-company.js")).default;
  const warehouse = (await import("../src/routes/warehouse.js")).default;
  const services = (await import("../src/routes/services.js")).default;
  const maintenance = (await import("../src/routes/admin-maintenance.js")).default;

  const uid = db.select({ id: schema.users.id }).from(schema.users).all()[0]?.id ?? null;
  const users = {
    admin: { id: uid, email: "admin-seed-test@example.com", displayName: "Admin Testowy", role: "admin", permissions: "{}" },
    user: { id: uid, email: "user@example.com", displayName: "Zwykły", role: "user", permissions: "{}" },
    magazyn: {
      id: uid,
      email: "mag@example.com",
      displayName: "Magazynier",
      role: "user",
      permissions: JSON.stringify({ "technical/magazyn": "edit", "technical/uslugi": "edit" }),
    },
  } as const;
  let who: keyof typeof users = "admin";
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user" as never, users[who] as never);
    await next();
  });
  app.route("/admin/catalog-seed", seedRoutes);
  app.route("/admin/company", companyRoutes);
  app.route("/warehouse", warehouse);
  app.route("/services", services);
  app.route("/admin/maintenance", maintenance);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (as: keyof typeof users, method: string, path: string, body?: unknown): Promise<any> => {
    who = as;
    const res = await app.request(path, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    return { status: res.status, ...((await res.json().catch(() => null)) ?? {}) };
  };

  const raw = new Database(dbPath, { readonly: true });
  const one = (q: string) => (raw.prepare(q).get() as { n: number }).n;
  const snap = () => ({
    items: one("SELECT count(*) n FROM warehouse_items"),
    services: one("SELECT count(*) n FROM services"),
    packages: one("SELECT count(*) n FROM offer_packages"),
    packageItems: one("SELECT count(*) n FROM offer_package_items"),
    activity: one("SELECT count(*) n FROM activity_log"),
    stock: one("SELECT count(*) n FROM warehouse_stock"),
  });
  const backupsDir = join(dirname(dbPath), "backups");
  const backups = () => (existsSync(backupsDir) ? readdirSync(backupsDir).filter((n) => n.includes("przed-seed-vtools") && n.endsWith(".db")) : []);

  // --- Uprawnienia --------------------------------------------------------------
  for (const as of ["user", "magazyn"] as const) {
    const p = await call(as, "GET", "/admin/catalog-seed/plan");
    const r = await call(as, "GET", "/admin/catalog-seed/review");
    const a = await call(as, "POST", "/admin/catalog-seed/apply", { confirm: true });
    ok(`[${tag}] ${as}: plan/review/apply → 403`, p.status === 403 && r.status === 403 && a.status === 403, [p.status, r.status, a.status]);
  }
  ok(`[${tag}] odmowy niczego nie zapisały`, snap().packages === one("SELECT count(*) n FROM offer_packages") && backups().length === 0);

  // --- Plan (na sucho) ------------------------------------------------------------
  const s0 = snap();
  const plan = await call("admin", "GET", "/admin/catalog-seed/plan");
  ok(`[${tag}] plan: 200`, plan.status === 200, plan.error);
  ok(`[${tag}] plan: nic nie zapisał i bez kopii`, JSON.stringify(snap()) === JSON.stringify(s0) && backups().length === 0, { s0, s1: snap() });
  const pd = plan.data?.plan;
  ok(
    `[${tag}] plan: ${towaryN}/${uslugiN}/${pakietyN} do dodania, ceny pakietów zgodne z analizą`,
    pd?.towary.added.length === towaryN && pd?.uslugi.added.length === uslugiN && pd?.pakiety.added.length === pakietyN &&
      pd.pakiety.added.every((p: { match: boolean }) => p.match),
    pd && [pd.towary.added.length, pd.uslugi.added.length, pd.pakiety.added.length]
  );
  ok(`[${tag}] plan: bez ścieżek serwera w odpowiedzi`, !JSON.stringify(plan.data).includes(dbPath), null);
  ok(`[${tag}] plan: pakiet ma skład i cenę (CCTV Kenik 12 417 zł)`, pd?.pakiety.added[0]?.lines.length > 0 && pd?.pakiety.added[0]?.oneTime === 12417, pd?.pakiety.added[0]);
  // T12: dwie linie „Montaż…” (kamery 8, megafony 1) — każda ze swoją regułą.
  const montaz = (pd?.pakiety.added[0]?.lines ?? []).filter((l: { name: string }) => l.name.startsWith("Montaż"));
  ok(`[${tag}] T12: reguła drugiej linii tej samej usługi (megafony) ≠ kamery`,
    montaz.length === 2 && /kamer/i.test(montaz.find((l: { qty: number }) => l.qty === 8)?.rule ?? "") && /megafon/i.test(montaz.find((l: { qty: number }) => l.qty === 1)?.rule ?? ""),
    montaz);
  ok(`[${tag}] przed zasianiem: lista „do przejrzenia” pusta (22 czekają)`, plan.data?.review.seeded === 0 && plan.data?.review.total === 22, plan.data?.review);
  ok(`[${tag}] przed zasianiem: brak „ostatniego zasiania”`, plan.data?.status.lastRun === null, plan.data?.status);

  // --- Apply bez potwierdzenia ------------------------------------------------------
  const noConfirm = await call("admin", "POST", "/admin/catalog-seed/apply", {});
  const badConfirm = await call("admin", "POST", "/admin/catalog-seed/apply", { confirm: "true" });
  ok(`[${tag}] apply bez potwierdzenia → 400 (oba warianty)`, noConfirm.status === 400 && badConfirm.status === 400, [noConfirm.status, badConfirm.status]);
  ok(`[${tag}] apply bez potwierdzenia: nic nie zapisano`, JSON.stringify(snap()) === JSON.stringify(s0) && backups().length === 0);

  // --- Apply (równolegle dwa — drugie odbija się od blokady) -------------------------
  const [r1, r2] = await Promise.all([
    call("admin", "POST", "/admin/catalog-seed/apply", { confirm: true }),
    call("admin", "POST", "/admin/catalog-seed/apply", { confirm: true }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  ok(`[${tag}] równoczesne apply: jedno 200, drugie 409`, statuses[0] === 200 && statuses[1] === 409, [r1.status, r1.error, r2.status, r2.error]);
  const ap = r1.status === 200 ? r1 : r2;
  const s1 = snap();
  ok(
    `[${tag}] apply: +${towaryN} towarów, +${uslugiN} usług, +${pakietyN} pakietów, +${pozycjeN} pozycji, bez stanów`,
    s1.items - s0.items === towaryN && s1.services - s0.services === uslugiN && s1.packages - s0.packages === pakietyN &&
      s1.packageItems - s0.packageItems === pozycjeN && s1.stock === s0.stock,
    { s0, s1 }
  );
  ok(`[${tag}] apply: dziennik = wpis na pakiet + mapa zasianych pozycji + wpis „kto zasiał”`, s1.activity - s0.activity === pakietyN + 2, { s0, s1 });
  {
    // Bugfixy po 1.26.2: trwała mapa klucz → id (lista „do przejrzenia” po zmianie nazwy/SKU).
    const m = raw.prepare("SELECT field, new_value FROM activity_log WHERE entity_type='catalog_seed' ORDER BY id DESC LIMIT 1").get() as { field: string; new_value: string } | undefined;
    const map = m ? (JSON.parse(m.new_value) as { towary: Record<string, number>; uslugi: Record<string, number> }) : null;
    ok(`[${tag}] mapa zasianych pozycji: ${towaryN} towarów, ${uslugiN} usług`, m?.field === "seed_map" && Object.keys(map?.towary ?? {}).length === towaryN && Object.keys(map?.uslugi ?? {}).length === uslugiN, m);
  }
  const logRow = raw.prepare("SELECT user_label, summary FROM activity_log WHERE entity_type='database' ORDER BY id DESC LIMIT 1").get() as { user_label: string; summary: string } | undefined;
  ok(`[${tag}] dziennik: kto zasiał (Admin Testowy) i nazwa kopii`, logRow?.user_label === "Admin Testowy" && logRow.summary.startsWith("Zasiano katalog startowy") && logRow.summary.includes("przed-seed-vtools"), logRow);
  const b1 = backups();
  ok(`[${tag}] apply: jedna kopia bazy obok bazy testowej, nazwa w raporcie`, b1.length === 1 && ap.data?.report.backupFile === b1[0], { b1, f: ap.data?.report.backupFile });
  if (b1.length) {
    const c = new Database(join(backupsDir, b1[0]), { readonly: true });
    const n = (c.prepare("SELECT count(*) n FROM warehouse_items").get() as { n: number }).n;
    c.close();
    ok(`[${tag}] kopia ma stan sprzed zasiania`, n === s0.items, n);
  }

  // --- Drugie apply ---------------------------------------------------------------
  const again = await call("admin", "POST", "/admin/catalog-seed/apply", { confirm: true });
  const rr = again.data?.report;
  ok(`[${tag}] drugie apply: 200, dodaje 0, bez nowej kopii`, again.status === 200 && rr?.towary.added.length === 0 && rr?.uslugi.added.length === 0 && rr?.pakiety.added.length === 0 && backups().length === 1, [again.status, again.error, backups()]);
  ok(`[${tag}] drugie apply: baza bez zmian`, JSON.stringify(snap()) === JSON.stringify(s1), { s1, s2: snap() });

  const plan2 = await call("admin", "GET", "/admin/catalog-seed/plan");
  const p2 = plan2.data?.plan;
  ok(`[${tag}] plan po zasianiu: nic do dodania`, p2?.towary.added.length === 0 && p2?.uslugi.added.length === 0 && p2?.pakiety.added.length === 0, p2 && [p2.towary.added.length, p2.uslugi.added.length, p2.pakiety.added.length]);
  ok(`[${tag}] plan po zasianiu: kto i kiedy zasiał`, plan2.data?.status.lastRun?.by === "Admin Testowy" && !!plan2.data?.status.lastRun?.at, plan2.data?.status);

  // --- Pobranie kopii sprzed zasiania z panelu -------------------------------------------
  const backupName = b1[0];
  ok(`[${tag}] stan: lastRun.backupFile = kopia sprzed zasiania`, plan2.data?.status.lastRun?.backupFile === backupName, plan2.data?.status.lastRun);
  const dl = async (as: keyof typeof users, name: string) => {
    who = as;
    const res = await app.request(`/admin/maintenance/backups/download?name=${encodeURIComponent(name)}`);
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buf };
  };
  const listed = (await call("admin", "GET", "/admin/maintenance")).data?.backups as { name: string }[] | undefined;
  ok(`[${tag}] lista kopii w Konserwacji zawiera kopię sprzed zasiania`, !!listed?.some((b) => b.name === backupName), listed);
  const actBefore = one("SELECT count(*) n FROM activity_log");
  const good = await dl("admin", backupName);
  const fileBuf = readFileSync(join(backupsDir, backupName));
  ok(`[${tag}] admin pobiera kopię: 200 i zawartość = plik`, good.status === 200 && good.buf.equals(fileBuf), [good.status, good.buf.length, fileBuf.length]);
  ok(
    `[${tag}] nagłówki pobierania (attachment z nazwą, Content-Length, no-store)`,
    good.headers.get("content-disposition") === `attachment; filename="${backupName}"` &&
      good.headers.get("content-length") === String(fileBuf.length) &&
      good.headers.get("cache-control") === "no-store",
    Object.fromEntries(good.headers)
  );
  const dlLog = raw.prepare("SELECT user_label, summary FROM activity_log WHERE entity_type='database' ORDER BY id DESC LIMIT 1").get() as { user_label: string; summary: string } | undefined;
  ok(`[${tag}] dziennik: kto pobrał którą kopię`, one("SELECT count(*) n FROM activity_log") === actBefore + 1 && dlLog?.user_label === "Admin Testowy" && dlLog.summary.includes(backupName) && dlLog.summary.startsWith("Pobrano kopię bazy z serwera"), dlLog);
  for (const as of ["user", "magazyn"] as const) {
    const r = await dl(as, backupName);
    ok(`[${tag}] ${as}: pobranie kopii → 403`, r.status === 403, r.status);
  }
  // Plik poza katalogiem kopii: obok bazy testowej + dowiązanie do niego wewnątrz katalogu kopii.
  const outside = join(dirname(dbPath), "poza-katalogiem.db");
  writeFileSync(outside, "SEKRET");
  const link = join(backupsDir, "dowiazanie-poza.db");
  symlinkSync(outside, link);
  const bad: [string, number[]][] = [
    [`../${basenameOf(dbPath)}`, [400]],
    ["../poza-katalogiem.db", [400]],
    [`..${"\\"}${backupName}`, [400]],
    [`sub/${backupName}`, [400]],
    [`./${backupName}`, [400]],
    [join(backupsDir, backupName), [400]],
    [outside, [400]],
    ["", [400]],
    ["..", [400]],
    [`${backupName}\0.txt`, [400]],
    ["alfa-2000-01-01-0000-nie-istnieje.db", [404]],
    [basenameOf(dbPath), [404]],
    ["dowiazanie-poza.db", [404]],
  ];
  for (const [name, codes] of bad) {
    const r = await dl("admin", name);
    ok(`[${tag}] nazwa ${JSON.stringify(name).slice(0, 60)} → ${codes.join("/")}`, codes.includes(r.status) && !r.buf.includes("SEKRET"), [r.status, r.buf.toString().slice(0, 120)]);
  }
  rmSync(link, { force: true });
  rmSync(outside, { force: true });
  ok(`[${tag}] odmowy nie dopisały nic do dziennika`, one("SELECT count(*) n FROM activity_log") === actBefore + 1);

  // --- Lista „do przejrzenia” ---------------------------------------------------------
  // Próg z ustawień firmy — ustawiamy znany (20%), żeby liczby były deterministyczne.
  const set20 = await call("admin", "PUT", "/admin/company/settings", { minMarginPct: 20 });
  ok(`[${tag}] próg marży 20% zapisany`, set20.status === 200, set20.error);
  const rv = async () => (await call("admin", "GET", "/admin/catalog-seed/review")).data?.review;
  const r0 = await rv();
  ok(`[${tag}] do przejrzenia: 22 z 22 po zasianiu`, r0?.total === 22 && r0?.seeded === 22 && r0?.open.length === 22, r0 && { t: r0.total, s: r0.seeded, o: r0.open.length });
  type E = { type: string; id: number; name: string; link: string; problems: string[]; confirmOnly: boolean };
  const find = (r: { open: E[] }, part: string) => r.open.find((e) => e.name.includes(part));
  const wd = find(r0, "1 TB");
  ok(`[${tag}] dysk 1 TB: brak cen, odnośnik do edycji towaru`, !!wd && wd.problems.includes("Brak ceny sprzedaży") && wd.problems.includes("Brak ceny zakupu") && wd.link === `/technical/magazyn?item=${wd.id}`, wd);
  const lte = find(r0, "internet LTE");
  ok(`[${tag}] LTE: koszt 0, odnośnik do edycji usługi`, !!lte && lte.problems[0]?.startsWith("Koszt własny 0") && lte.link === `/technical/uslugi?edit=${lte.id}`, lte);
  const hdw = find(r0, "HDW2449");
  ok(`[${tag}] kamera HDW2449: marża 10,8% poniżej progu`, !!hdw && hdw.problems.some((p) => p.startsWith("Marża 10,8%")), hdw);
  const ups = find(r0, "UPS");
  ok(`[${tag}] UPS: tylko do potwierdzenia`, !!ups && ups.confirmOnly && ups.problems.length === 0, ups);

  // Poprawa ceny dysku → znika.
  const wdRow = (await call("admin", "GET", "/warehouse/items")).data.find((i: { id: number }) => i.id === wd?.id);
  const { photoData: _p, ...wdBody } = wdRow ?? {};
  const putWd = await call("admin", "PUT", `/warehouse/items/${wd?.id}`, { ...wdBody, purchasePrice: 250, salePrice: 380 });
  ok(`[${tag}] edycja ceny dysku przez magazyn: 200`, putWd.status === 200, putWd.error);
  const r1v = await rv();
  ok(`[${tag}] po poprawie ceny dysk znika (21)`, r1v?.open.length === 21 && !r1v.open.some((e: E) => e.id === wd?.id && e.type === "item"), r1v?.open.length);

  // Koszt LTE → znika.
  const lteRow = (await call("admin", "GET", "/services")).data.find((s: { id: number }) => s.id === lte?.id);
  const putLte = await call("admin", "PUT", `/services/${lte?.id}`, { ...lteRow, cost: 40 });
  ok(`[${tag}] edycja kosztu LTE: 200`, putLte.status === 200, putLte.error);
  const r2v = await rv();
  ok(`[${tag}] po wpisaniu kosztu LTE znika (20)`, r2v?.open.length === 20 && !find(r2v, "internet LTE"), r2v?.open.length);

  // H1 (test 2026-11-28): UPS zapisany bez zmiany ceny (tu: sama nazwa) NIE jest potwierdzeniem — zostaje.
  const upsRow = (await call("admin", "GET", "/warehouse/items")).data.find((i: { id: number }) => i.id === ups?.id);
  const { photoData: _u, ...upsBody } = upsRow ?? {};
  const putUps = await call("admin", "PUT", `/warehouse/items/${ups?.id}`, { ...upsBody, name: `${upsBody.name} (opis)` });
  const r3a = await rv();
  ok(`[${tag}] H1: UPS po zmianie samej nazwy dalej „do potwierdzenia” (20)`, putUps.status === 200 && r3a?.open.length === 20 && !!r3a.open.find((e: E) => e.id === ups?.id && e.confirmOnly), [putUps.status, putUps.error, r3a?.open.length]);
  const putUps2 = await call("admin", "PUT", `/warehouse/items/${ups?.id}`, { ...upsBody, salePrice: (upsBody.salePrice ?? 0) + 1 });
  const r3v = await rv();
  ok(`[${tag}] UPS ze zmienioną ceną znika (19)`, putUps2.status === 200 && r3v?.open.length === 19 && !find(r3v, "UPS"), [putUps2.status, putUps2.error, r3v?.open.length]);

  // Próg marży 5% → HDW2449 nie ma już twardego problemu, ale czeka na potwierdzenie.
  await call("admin", "PUT", "/admin/company/settings", { minMarginPct: 5 });
  const r4v = await rv();
  const hdw4 = find(r4v, "HDW2449");
  ok(`[${tag}] próg 5%: kamera HDW2449 bez problemu marży, „do potwierdzenia”`, !!hdw4 && hdw4.problems.length === 0 && hdw4.confirmOnly && r4v.marginThreshold === 5, hdw4);
  const tooLow = r4v?.open.find((e: E) => e.name.includes("PFA13G"));
  ok(`[${tag}] próg 5%: adapter PFA13G (3,2%) dalej z niską marżą`, !!tooLow && tooLow.problems.some((p: string) => p.startsWith("Marża 3,2%")), tooLow);

  // --- Bugfixy po 1.26.2: „Potwierdź” na miejscu i przemianowany towar bez SKU ---
  // „Potwierdź” z listy = akcja „Cena aktualna — potwierdź” (magazyn / usługi): znika z listy.
  const n4 = r4v.open.length;
  const conf = await call("admin", "POST", `/warehouse/items/${hdw4?.id}/confirm-price`);
  const r5v = await rv();
  ok(`[${tag}] „Potwierdź” kamery HDW2449: 200 i znika z listy (${n4 - 1})`, conf.status === 200 && r5v?.open.length === n4 - 1 && !find(r5v, "HDW2449"), [conf.status, conf.error, r5v?.open.length]);
  const obchody = find(r5v, "obchody");
  ok(`[${tag}] abonament obchodów: tylko do potwierdzenia`, !!obchody && obchody.confirmOnly && obchody.type === "service", obchody);
  const confS = await call("admin", "POST", `/services/${obchody?.id}/confirm-price`);
  const r6v = await rv();
  ok(`[${tag}] „Potwierdź” usługi: 200 i znika (${n4 - 2})`, confS.status === 200 && r6v?.open.length === n4 - 2 && !find(r6v, "obchody"), [confS.status, confS.error, r6v?.open.length]);
  const confLog = raw.prepare("SELECT count(*) n FROM activity_log WHERE field='price_confirmed' AND user_label='Admin Testowy'").get() as { n: number };
  ok(`[${tag}] potwierdzenia w dzienniku z podpisem`, confLog.n === 2, confLog);
  // Słup z kantówki (brak ceny zakupu = twardy problem) przemianowany, bez SKU → dalej na liście.
  const kant = find(r6v, "kantówki");
  ok(`[${tag}] słup z kantówki na liście (brak ceny zakupu)`, !!kant && kant.problems.includes("Brak ceny zakupu"), kant);
  const kRow = (await call("admin", "GET", "/warehouse/items")).data.find((i: { id: number }) => i.id === kant?.id);
  const { photoData: _k, ...kBody } = kRow ?? {};
  const renamed = await call("admin", "PUT", `/warehouse/items/${kant?.id}`, { ...kBody, name: "Słup drewniany 4 m (przemianowany)", sku: null, manufacturerCode: null });
  const r7v = await rv();
  const kant2 = r7v?.open.find((e: E) => e.id === kant?.id);
  ok(`[${tag}] przemianowany towar bez SKU zostaje na liście (mapa z dziennika)`, renamed.status === 200 && !!kant2 && kant2.name.includes("przemianowany") && kant2.problems.includes("Brak ceny zakupu") && r7v.seeded === 22, [renamed.status, renamed.error, kant2, r7v?.seeded]);
  // H2: potwierdzenie ceny towaru nie zapisuje ceny zakupu w dzienniku (jak usługi).
  const confItemLog = raw.prepare("SELECT summary FROM activity_log WHERE field='price_confirmed' AND entity_type='warehouse_item' ORDER BY id DESC LIMIT 1").get() as { summary: string } | undefined;
  ok(`[${tag}] H2: wpis potwierdzenia towaru bez ceny zakupu`, !!confItemLog && !/zakup/.test(confItemLog.summary) && /sprzedaż/.test(confItemLog.summary), confItemLog);

  // --- T3 (test 2026-11-28): ponowne zasianie po zmianie nazwy — mapa przed nazwą ---
  {
    const svcCount = () => one("SELECT count(*) n FROM services");
    const pkgCount = () => one("SELECT count(*) n FROM offer_packages");
    const dojazd = raw.prepare("SELECT id, name FROM services WHERE name = 'Dojazd na obiekt'").get() as { id: number; name: string } | undefined;
    const kenik = raw.prepare("SELECT id, name FROM offer_packages WHERE name LIKE 'CCTV Kenik%'").get() as { id: number; name: string } | undefined;
    const rwT3 = new Database(dbPath);
    rwT3.prepare("UPDATE services SET name = 'Dojazd na obiekt (km)' WHERE id = ?").run(dojazd?.id);
    rwT3.prepare("UPDATE offer_packages SET name = 'Kenik — wersja handlowca' WHERE id = ?").run(kenik?.id);
    // Stare zasianie (sprzed mapy pakietów): mapa pakietów dopisana tak, jak zrobiłby to nowy zasiew.
    rwT3.prepare("INSERT INTO activity_log (entity_type, entity_id, action, field, new_value, summary) VALUES ('catalog_seed', 0, 'created', 'seed_map', ?, 'test T3')")
      .run(JSON.stringify({ pakiety: { "cctv-kenik": kenik?.id } }));
    const s3 = { svc: svcCount(), pkg: pkgCount() };
    const pT3 = (await call("admin", "GET", "/admin/catalog-seed/plan")).data?.plan;
    ok(`[${tag}] T3: plan po zmianie nazwy usługi i pakietu — nic do dodania`,
      pT3?.uslugi.added.length === 0 && pT3?.pakiety.added.length === 0 && pT3?.towary.added.length === 0,
      pT3 && { u: pT3.uslugi.added, p: pT3.pakiety.added.map((x: { name: string }) => x.name) });
    const skD = pT3?.uslugi.skipped.find((x: { klucz: string }) => x.klucz === "u-dojazd-km");
    ok(`[${tag}] T3: „Dojazd na obiekt” pominięta jako zasiana wcześniej (#${dojazd?.id} pod nową nazwą)`,
      !!skD && skD.existingId === dojazd?.id && /zasiana wcześniej/.test(skD.reason) && skD.reason.includes("(km)"), skD);
    const apT3 = await call("admin", "POST", "/admin/catalog-seed/apply", { confirm: true });
    ok(`[${tag}] T3: ponowne zasianie nie dubluje usługi ani pakietu`, apT3.status === 200 && svcCount() === s3.svc && pkgCount() === s3.pkg, [apT3.status, apT3.error, svcCount(), s3]);
    // Duplikat z dawnych czasów (późniejszy wpis mapy tego samego klucza) nie przejmuje klucza.
    rwT3.prepare("INSERT INTO activity_log (entity_type, entity_id, action, field, new_value, summary) VALUES ('catalog_seed', 0, 'created', 'seed_map', ?, 'test T3 duplikat')")
      .run(JSON.stringify({ uslugi: { "u-dojazd-km": 999999 } }));
    const pT3b = (await call("admin", "GET", "/admin/catalog-seed/plan")).data?.plan;
    const skD2 = pT3b?.uslugi.skipped.find((x: { klucz: string }) => x.klucz === "u-dojazd-km");
    ok(`[${tag}] T3: pierwszy wpis mapy wygrywa (oryginał #${dojazd?.id})`, skD2?.existingId === dojazd?.id && !skD2?.deleted, skD2);
    // Pakiet usunięty ręcznie po zasianiu → „usunięty ręcznie — pominięty”, bez wskrzeszania.
    rwT3.prepare("DELETE FROM offer_package_items WHERE package_id = ?").run(kenik?.id);
    rwT3.prepare("DELETE FROM offer_packages WHERE id = ?").run(kenik?.id);
    const pT3c = (await call("admin", "GET", "/admin/catalog-seed/plan")).data?.plan;
    const skK = pT3c?.pakiety.skipped.find((x: { key: string }) => x.key === "cctv-kenik");
    ok(`[${tag}] T3: usunięty ręcznie pakiet — pominięty, nie wskrzeszany`,
      !!skK && skK.deleted === true && /usunięty ręcznie/.test(skK.reason) && pT3c?.pakiety.added.length === 0, skK);
    rwT3.close();
  }

  // Zasianie sprzed mapy (stare wdrożenie): bez wpisu `seed_map` — dopasowanie po kolejności wstawiania.
  const rw = new Database(dbPath);
  rw.prepare("DELETE FROM activity_log WHERE entity_type='catalog_seed'").run();
  rw.close();
  const r8v = await rv();
  ok(`[${tag}] bez mapy (stare zasianie): przemianowany dalej na liście (kolejność wstawiania)`, !!r8v?.open.find((e: E) => e.id === kant?.id) && r8v.open.length === r7v.open.length && r8v.seeded === 22, [r8v?.open.length, r7v?.open.length, r8v?.seeded]);
  // T3 dla zasiania sprzed mapy: przemianowana usługa i pakiet nie wracają jako drugie.
  {
    const rwOld = new Database(dbPath);
    const svcN = one("SELECT count(*) n FROM services");
    const pkgN = one("SELECT count(*) n FROM offer_packages");
    rwOld.prepare("UPDATE services SET name = 'Nocleg ekipy (doba)' WHERE name = 'Nocleg ekipy montażowej'").run();
    rwOld.prepare("UPDATE offer_packages SET name = 'Hikvision — mój wariant' WHERE name LIKE 'CCTV Hikvision%'").run();
    rwOld.close();
    const pOld = (await call("admin", "GET", "/admin/catalog-seed/plan")).data?.plan;
    ok(`[${tag}] T3 bez mapy: przemianowana usługa i pakiet — nic do dodania`,
      pOld?.uslugi.added.length === 0 && pOld?.pakiety.added.length === 0 && pOld?.towary.added.length === 0,
      pOld && { u: pOld.uslugi.added.map((x: { name: string }) => x.name), p: pOld.pakiety.added.map((x: { name: string }) => x.name) });
    const hik = pOld?.pakiety.skipped.find((x: { key: string }) => x.key === "cctv-hikvision");
    ok(`[${tag}] T3 bez mapy: pakiet rozpoznany po nazwie z dziennika utworzenia`, !!hik && /dziś „Hikvision — mój wariant”/.test(hik.reason), hik);
    ok(`[${tag}] T3 bez mapy: liczby usług i pakietów bez zmian`, one("SELECT count(*) n FROM services") === svcN && one("SELECT count(*) n FROM offer_packages") === pkgN);
  }
  raw.close();
}
