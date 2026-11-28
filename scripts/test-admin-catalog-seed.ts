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
  ok(`[${tag}] apply: dziennik = wpis na pakiet + wpis „kto zasiał”`, s1.activity - s0.activity === pakietyN + 1, { s0, s1 });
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

  // UPS zapisany bez zmian → potwierdzony, znika.
  const upsRow = (await call("admin", "GET", "/warehouse/items")).data.find((i: { id: number }) => i.id === ups?.id);
  const { photoData: _u, ...upsBody } = upsRow ?? {};
  const putUps = await call("admin", "PUT", `/warehouse/items/${ups?.id}`, upsBody);
  const r3v = await rv();
  ok(`[${tag}] UPS zapisany (potwierdzony) znika (19)`, putUps.status === 200 && r3v?.open.length === 19 && !find(r3v, "UPS"), [putUps.status, putUps.error, r3v?.open.length]);

  // Próg marży 5% → HDW2449 nie ma już twardego problemu, ale czeka na potwierdzenie.
  await call("admin", "PUT", "/admin/company/settings", { minMarginPct: 5 });
  const r4v = await rv();
  const hdw4 = find(r4v, "HDW2449");
  ok(`[${tag}] próg 5%: kamera HDW2449 bez problemu marży, „do potwierdzenia”`, !!hdw4 && hdw4.problems.length === 0 && hdw4.confirmOnly && r4v.marginThreshold === 5, hdw4);
  const tooLow = r4v?.open.find((e: E) => e.name.includes("PFA13G"));
  ok(`[${tag}] próg 5%: adapter PFA13G (3,2%) dalej z niską marżą`, !!tooLow && tooLow.problems.some((p: string) => p.startsWith("Marża 3,2%")), tooLow);
  raw.close();
}
