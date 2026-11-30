/**
 * Test działów firmy (Kadry → Działy) i ich roli w ewidencji godzin:
 *   npx tsx scripts/test-on-copy.ts scripts/test-hr-departments.ts
 *
 * Do tej pory tras `/hr/hours` nie pilnował ŻADEN test, a carry-over jest jedyną
 * logiką w module, która sama tworzy wiersze godzin — po rozdzieleniu obiektów
 * i działów przenosi teraz dwa rodzaje przypisania naraz.
 *
 * Sprawdza:
 *  1. CRUD działów: zakładanie, duplikat nazwy, edycja częściowa, etykieta z nazwą firmy.
 *  2. Niezmiennik puli: zaznaczenie `is_cma_pool` zdejmuje flagę z pozostałych działów.
 *  3. Przypisanie obiekt ↔ dział (od v1.17.0, c330f8c — dawna „rozłączność” zastąpiona celowo, patrz
 *     komentarz przy `hrHours.objectId` w schemacie): obiekt NALEŻY do działu obiektowego (OFI), więc
 *     obiekt + dział OFI to poprawny wpis (oba id zapisane), obiekt + dział bez obiektów → 400 z regułą OFI,
 *     obiekt bez działu dostaje dział OFI, a przepięcie obiekt → dział bez obiektów zeruje `object_id`.
 *  4. Carry-over przenosi parę (pracownik, dział) i nie dubluje przy drugim wywołaniu.
 *  5. MIANOWNIK ALOKACJI — godziny działowe zostają w `entry.total`, więc pracownik
 *     z połową godzin na dziale oddaje obiektowi dokładnie połowę swojego kosztu.
 *     To asercja pilnująca jednej linii w `object-personnel-cost.ts`: gdyby wiersz
 *     działowy pomijać PRZED inkrementacją sumy, obiekty wchłonęłyby koszt Handlowego
 *     i Księgowości — cicho, bez błędu, z zawyżonym kosztem obiektu.
 *  6. Usunięcie działu z godzinami wymaga potwierdzenia (409 → `?force=1`).
 *  7. Usunięcie działu BEZ godzin, ale z pracownikami w kartotece, też wymaga
 *     potwierdzenia — to jedyna konfiguracja realnie występująca dla działów biura
 *     (Handlowy, Księgowość, Zarząd, Operacyjny): biuro nie ma wierszy w `hr_hours`,
 *     więc guard liczący tylko godziny kasował je bez pytania.
 *  8. PUT pracownika bez klucza `departmentId` NIE kasuje działu (pominięte = zostaw);
 *     jawny `null` kasuje.
 *  9. Działu-puli CMA nie da się usunąć — 409 bez obejścia przez `?force=1`; flaga
 *     i wpisy godzin zostają nietknięte.
 * 10. Walidacja liczb: `toNum` czyta tylko zapis dziesiętny ("0x10", "1e1" → 400),
 *     nieparsowalne pole godzin ("12h") → 400 z nazwą pola zamiast cichego null,
 *     `kind: null` / `active: null` → 400 (pola nienullowalne).
 *
 * Sprząta po sobie HARD, także przy błędzie — łącznie z flagą puli: test zakłada
 * własne działy-pule, a niezmiennik „pula jest jedna" zdejmuje wtedy flagę z
 * PRAWDZIWEGO działu CMA. `cleanup()` przywraca ją na zapamiętany id, inaczej
 * kopia bazy kończyłaby test z `cma.pool = 0` i wyłączoną alokacją kosztów centrum.
 *
 * Nie ma tu frameworka testowego — to konwencja z pozostałych scripts/test-*.ts.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import hrApp from "../src/routes/hr.js";
import { acquireLock, HR_LOCK_SCOPES } from "../src/lib/hr-locks.js";
import {
  clearPersonnelCostCache,
  computeObjectPersonnelCost,
  fullMonths,
} from "../src/lib/object-personnel-cost.js";
import { COMPANY_FIELDS } from "../src/lib/company-config.js";
import { deleteSetting, getSetting, setSetting } from "../src/lib/settings.js";

/**
 * BLOKADA: test podmienia GLOBALNE ustawienie `company.name` (żeby sprawdzić prefiks
 * etykiety) i zakłada dział z flagą puli, która wpływa na koszt CAŁEJ firmy.
 * Odtworzenie wisi na `finally`, więc przerwany proces zostawiłby produkcyjną bazę
 * z cudzą nazwą firmy. Dlatego wymagamy jawnie wskazanej bazy.
 */
if (!process.env.ALFA_DB_PATH) {
  console.error(
    "Ten test zmienia ustawienia globalne, więc nie uruchamia się na domyślnej bazie.\n" +
      "Użyj:  npx tsx scripts/test-on-copy.ts scripts/test-hr-departments.ts"
  );
  process.exit(1);
}

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (!cond) failures++;
}
const near = (a: number | null | undefined, b: number, eps = 0.01) =>
  a !== null && a !== undefined && Math.abs(a - b) < eps;

const PREFIX = "__ZZ_DEPT__";
const COMPANY_NAME = "ZZ TEST SP. Z O.O.";
const NAME_KEY = COMPANY_FIELDS.companyName.dbKey;

/** Stan sprzed testu: wartość albo null („wpisu nie było") — to dwa różne stany. */
let savedCompanyName: string | null = null;
let companyNameStashed = false;

/** Id produkcyjnego działu z flagą puli sprzed testu (null = puli nie było). */
let savedPoolId: number | null = null;

/**
 * Flaga puli wraca na zapamiętany dział. Działy testowe (PREFIX) są już wtedy
 * skasowane, więc nie ma z kim kolidować i niezmiennik „jedna pula" trzyma.
 */
function restorePoolFlag() {
  if (savedPoolId == null) return;
  db.update(schema.hrDepartments)
    .set({ isCmaPool: true })
    .where(eq(schema.hrDepartments.id, savedPoolId))
    .run();
}

function restoreCompanyName() {
  if (!companyNameStashed) return;
  if (savedCompanyName === null) deleteSetting(NAME_KEY);
  else setSetting(NAME_KEY, savedCompanyName, null);
  companyNameStashed = false;
}

/*
 * Trasy godzin czytają zakres zapisu z zalogowanego konta (`hoursWriteScope` → `isAdmin(user)`), więc goły
 * `hrApp.request` kończył się 500 („reading 'role'”) i test padał przed sekcją rozłączności. Podstawiamy konto
 * admina testu (jak `requireAuth` w produkcji) — strażnik zakładek nadal pominięty, jak dotąd.
 */
let testUser: typeof schema.users.$inferSelect | null = null;
let wrapped: Hono | null = null;
function testApp(): Hono {
  if (wrapped) return wrapped;
  testUser = db
    .insert(schema.users)
    .values({ email: `${PREFIX.toLowerCase()}admin@example.invalid`, passwordHash: "x", displayName: `${PREFIX}admin`, role: "admin" })
    .returning()
    .get();
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user" as never, testUser as never);
    // Zapis Kadr wymaga rezerwacji listy (423 bez niej) — test bierze całość listy miesiąca, jak „Edycja” w UI.
    if (c.req.method !== "GET" && (c.req.header("content-type") ?? "").includes("json")) {
      const b = (await c.req.json().catch(() => null)) as { year?: unknown; month?: unknown } | null;
      if (b && typeof b.year === "number" && typeof b.month === "number") {
        for (const scope of HR_LOCK_SCOPES) acquireLock({ user: testUser!, scope, year: b.year, month: b.month, clientId: null });
      }
    }
    return next();
  });
  app.route("/", hrApp);
  wrapped = app;
  return app;
}

/** Wywołanie trasy `/hr/*` z pominięciem strażnika zakładek — jak w pozostałych testach (z kontem admina). */
async function call(
  path: string,
  init?: { method?: string; body?: unknown }
): Promise<{ status: number; body: any }> {
  const res = await testApp().request(path, {
    method: init?.method ?? "GET",
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

function cleanup() {
  restoreCompanyName();
  if (testUser) {
    db.delete(schema.hrEditLocks).where(eq(schema.hrEditLocks.userId, testUser.id)).run();
    db.delete(schema.activityLog).where(eq(schema.activityLog.userId, testUser.id)).run();
    db.delete(schema.users).where(eq(schema.users.id, testUser.id)).run();
    testUser = null;
    wrapped = null;
  }
  const empIds = db
    .select({ id: schema.hrEmployees.id })
    .from(schema.hrEmployees)
    .where(like(schema.hrEmployees.fullName, `${PREFIX}%`))
    .all()
    .map((r) => r.id);
  for (const id of empIds) {
    const contractIds = db
      .select({ id: schema.hrContracts.id })
      .from(schema.hrContracts)
      .where(eq(schema.hrContracts.employeeId, id))
      .all()
      .map((r) => r.id);
    for (const cid of contractIds) {
      db.delete(schema.hrPayroll).where(eq(schema.hrPayroll.contractId, cid)).run();
    }
    db.delete(schema.hrContracts).where(eq(schema.hrContracts.employeeId, id)).run();
    db.delete(schema.hrHours).where(eq(schema.hrHours.employeeId, id)).run();
    db.delete(schema.hrEmployees).where(eq(schema.hrEmployees.id, id)).run();
  }
  db.delete(schema.hrDepartments).where(like(schema.hrDepartments.name, `${PREFIX}%`)).run();
  restorePoolFlag();
  db.delete(schema.hrObjects).where(like(schema.hrObjects.name, `${PREFIX}%`)).run();
  db.delete(schema.objects).where(like(schema.objects.name, `${PREFIX}%`)).run();
  db.delete(schema.contractors).where(like(schema.contractors.name, `${PREFIX}%`)).run();
  clearPersonnelCostCache();
}

async function main() {
  cleanup();

  const [m1] = fullMonths(1);

  console.log("\n— CRUD działów —");

  savedCompanyName = getSetting(NAME_KEY);
  companyNameStashed = true;
  setSetting(NAME_KEY, COMPANY_NAME, null);

  const created = await call("/departments", {
    method: "POST",
    body: { name: `${PREFIX}Handlowy` },
  });
  ok("POST /departments zakłada dział", created.status === 201 && created.body?.success === true, created);
  const depHandlowy = created.body?.data;
  ok(
    "etykieta niesie prefiks z nazwy firmy z ustawień",
    depHandlowy?.label === `${COMPANY_NAME}:${PREFIX}Handlowy`,
    depHandlowy?.label
  );

  const dup = await call("/departments", { method: "POST", body: { name: `${PREFIX}handlowy` } });
  ok("duplikat nazwy (bez względu na wielkość liter) → 409", dup.status === 409, dup);

  const empty = await call("/departments", { method: "POST", body: { name: "   " } });
  ok("pusta nazwa → 400", empty.status === 400, empty);

  const renamed = await call(`/departments/${depHandlowy.id}`, {
    method: "PUT",
    body: { sortOrder: 25 },
  });
  ok(
    "PUT częściowy zmienia tylko podane pola",
    renamed.status === 200 &&
      renamed.body?.data?.sortOrder === 25 &&
      renamed.body?.data?.name === `${PREFIX}Handlowy`,
    renamed.body?.data
  );

  const missing = await call("/departments/99999999", { method: "PUT", body: { name: "x" } });
  ok("PUT nieistniejącego działu → 404", missing.status === 404, missing);

  console.log("\n— niezmiennik puli —");

  // Zapamiętane PRZED założeniem własnych pul — od tej chwili flaga produkcyjnego
  // CMA jest zdjęta aż do `cleanup()`.
  savedPoolId =
    db
      .select({ id: schema.hrDepartments.id })
      .from(schema.hrDepartments)
      .where(eq(schema.hrDepartments.isCmaPool, true))
      .get()?.id ?? null;

  const poolA = await call("/departments", {
    method: "POST",
    body: { name: `${PREFIX}CMA_A`, isCmaPool: true },
  });
  const poolB = await call("/departments", {
    method: "POST",
    body: { name: `${PREFIX}CMA_B`, isCmaPool: true },
  });
  const poolCount = db
    .select({ id: schema.hrDepartments.id })
    .from(schema.hrDepartments)
    .where(eq(schema.hrDepartments.isCmaPool, true))
    .all().length;
  ok(
    "drugi dział z pulą zdejmuje flagę pierwszemu — pula jest jedna w całej bazie",
    poolCount === 1 && poolB.body?.data?.isCmaPool === true,
    { poolCount, a: poolA.body?.data?.isCmaPool, b: poolB.body?.data?.isCmaPool }
  );

  console.log("\n— przypisanie obiekt ↔ dział (reguła OFI) —");

  const [contractor] = db
    .insert(schema.contractors)
    .values({ name: `${PREFIX}Kontrahent`, nip: `${PREFIX}1` })
    .returning()
    .all();
  const mkObject = (name: string) =>
    db
      .insert(schema.objects)
      .values({
        contractorId: contractor.id,
        name: `${PREFIX}${name}`,
        type: "monitoring",
        installationType: "new",
        status: "active",
      })
      .returning()
      .all()[0];
  const oSolo = mkObject("SOLO");
  const oHalf = mkObject("POLOWA");

  const mkPosition = (name: string, objectId: number) =>
    db
      .insert(schema.hrObjects)
      .values({ name: `${PREFIX}${name}`, objectId })
      .returning()
      .all()[0];
  const posSolo = mkPosition("POS_SOLO", oSolo.id);
  const posHalf = mkPosition("POS_POLOWA", oHalf.id);

  const [empSwitch] = db
    .insert(schema.hrEmployees)
    .values({ fullName: `${PREFIX}Przepinany`, kind: "ochrona", active: true })
    .returning()
    .all();

  const bothIds = await call("/hours", {
    method: "POST",
    body: {
      employeeId: empSwitch.id,
      objectId: posSolo.id,
      departmentId: depHandlowy.id,
      year: m1.year,
      month: m1.month,
      workedHours: 100,
    },
  });
  const OFI_RULE = /tylko w dziale obiektowym \(OFI\)/;
  ok(
    "POST /hours z obiektem i działem BEZ obiektów (Handlowy) → 400 z reguły OFI",
    bothIds.status === 400 && OFI_RULE.test(String(bothIds.body?.error)),
    bothIds
  );
  // Dział obiektowy kopii (`has_objects`). Wpis z samym obiektem dostaje go automatycznie tylko przy JEDNYM
  // takim dziale — tak jest w bazie firmy (OFI); inaczej poniższe asercje padną z czytelnym powodem.
  const ofiIds = db
    .select({ id: schema.hrDepartments.id })
    .from(schema.hrDepartments)
    .where(eq(schema.hrDepartments.hasObjects, true))
    .all()
    .map((r) => r.id);
  ok("w kopii jest dokładnie jeden dział obiektowy (OFI)", ofiIds.length === 1, ofiIds);
  const ofiId = ofiIds[0];

  const onObject = await call("/hours", {
    method: "POST",
    body: {
      employeeId: empSwitch.id,
      objectId: posSolo.id,
      year: m1.year,
      month: m1.month,
      workedHours: 100,
    },
  });
  ok("POST /hours na obiekcie przechodzi", onObject.status === 201 || onObject.status === 200, onObject);
  const hoursRow = onObject.body?.data;
  ok(
    "wpis z samym obiektem dostaje dział obiektowy (OFI)",
    hoursRow?.departmentId === ofiId && hoursRow?.objectId === posSolo.id,
    hoursRow
  );

  // PUT zastępuje CAŁY wiersz (front wysyła komplet pól), więc ciała są pełne.
  // Gdyby brakowało pracownika albo miesiąca, 400 przyszłoby z innego powodu
  // i asercja o regule OFI przechodziłaby, nie sprawdzając niczego.
  const hoursBase = { employeeId: empSwitch.id, year: m1.year, month: m1.month, workedHours: 100 };

  // Oba id naraz przy dziale OFI to POPRAWNY wpis (dawna „rozłączność” nie obowiązuje od v1.17.0) —
  // dane, które nie wpadają w regułę OFI, mają przejść i zapisać OBA id.
  const bothOk = await call(`/hours/${hoursRow.id}`, {
    method: "PUT",
    body: { ...hoursBase, objectId: posSolo.id, departmentId: ofiId },
  });
  const afterBoth = db.select().from(schema.hrHours).where(eq(schema.hrHours.id, hoursRow.id)).get();
  ok(
    "PUT /hours z obiektem i działem OFI → 200, zapisane oba id",
    bothOk.status === 200 && afterBoth?.objectId === posSolo.id && afterBoth?.departmentId === ofiId,
    { status: bothOk.status, error: bothOk.body?.error, row: afterBoth }
  );

  const badPut = await call(`/hours/${hoursRow.id}`, {
    method: "PUT",
    body: { ...hoursBase, objectId: posSolo.id, departmentId: depHandlowy.id },
  });
  const afterBad = db.select().from(schema.hrHours).where(eq(schema.hrHours.id, hoursRow.id)).get();
  ok(
    "PUT /hours z obiektem i działem bez obiektów → 400 z reguły OFI (nie z braku pól), wiersz nietknięty",
    badPut.status === 400 && OFI_RULE.test(String(badPut.body?.error)) && afterBad?.departmentId === ofiId,
    { status: badPut.status, error: badPut.body?.error, row: afterBad }
  );

  const toDept = await call(`/hours/${hoursRow.id}`, {
    method: "PUT",
    body: { ...hoursBase, objectId: null, departmentId: depHandlowy.id },
  });
  const afterSwitch = db
    .select()
    .from(schema.hrHours)
    .where(eq(schema.hrHours.id, hoursRow.id))
    .get();
  ok(
    "przepięcie obiekt → dział zeruje object_id",
    toDept.status === 200 && afterSwitch?.departmentId === depHandlowy.id && afterSwitch?.objectId === null,
    { status: toDept.status, error: toDept.body?.error, row: afterSwitch }
  );

  // Kwoty-reguła 2026-11-30 (R6): potrącenia/dodatki to KWOTY — string „1.500” = 400 z polem; godziny „7.500” = 7,5
  // (ilość, bez reguły); „1 200,50” (spacja tysięcy jak z pola Kadr) — poprawne.
  {
    const dept = { ...hoursBase, objectId: null, departmentId: depHandlowy.id };
    const amb = await call(`/hours/${hoursRow.id}`, { method: "PUT", body: { ...dept, deductions: "1.500" } });
    ok(
      "R6: PUT /hours potrącenia „1.500” → 400 „wpisz 1500 albo 1,50”",
      amb.status === 400 && /Potrącenia: niejednoznaczne „1\.500” — wpisz 1500 albo 1,50/.test(String(amb.body?.error)),
      amb
    );
    const hrsOk = await call(`/hours/${hoursRow.id}`, { method: "PUT", body: { ...dept, workedHours: "7.500", bonuses: "1 200,50" } });
    const r6row = db.select().from(schema.hrHours).where(eq(schema.hrHours.id, hoursRow.id)).get();
    ok(
      "R6: godziny „7.500” → 7,5 (ilość), dodatki „1 200,50” → 1200,5",
      hrsOk.status === 200 && r6row?.workedHours === 7.5 && r6row?.bonuses === 1200.5,
      { status: hrsOk.status, error: hrsOk.body?.error, row: r6row }
    );
    // K2/K1/K5 (retest 2026-11-30): waluta i minus nie omijają reguły; „1.500,00” (kropki tysięcy + przecinek) = 1500.
    for (const amb of ["1.500 zł", "zł 1.500", "-1.500"]) {
      const res = await call(`/hours/${hoursRow.id}`, { method: "PUT", body: { ...dept, deductions: amb } });
      ok(
        `R6: PUT /hours potrącenia „${amb}” → 400 (nie cicha 1,5)`,
        res.status === 400 && /^Potrącenia: niejednoznaczne/.test(String(res.body?.error)),
        res
      );
    }
    const k5 = await call(`/hours/${hoursRow.id}`, { method: "PUT", body: { ...dept, bonuses: "1.500,00", deductions: "-1 500,5 zł" } });
    const k5row = db.select().from(schema.hrHours).where(eq(schema.hrHours.id, hoursRow.id)).get();
    ok(
      "K5: dodatki „1.500,00” → 1500, potrącenia „-1 500,5 zł” → −1500,5",
      k5.status === 200 && k5row?.bonuses === 1500 && k5row?.deductions === -1500.5,
      { status: k5.status, error: k5.body?.error, row: k5row }
    );
    await call(`/hours/${hoursRow.id}`, { method: "PUT", body: dept });
  }

  console.log("\n— carry-over —");

  const next = m1.month === 12 ? { year: m1.year + 1, month: 1 } : { year: m1.year, month: m1.month + 1 };
  db.delete(schema.hrHours)
    .where(
      and(
        eq(schema.hrHours.employeeId, empSwitch.id),
        eq(schema.hrHours.year, next.year),
        eq(schema.hrHours.month, next.month)
      )
    )
    .run();

  const carry1 = await call("/hours/carry-over", { method: "POST", body: { ...next } });
  const carried = db
    .select()
    .from(schema.hrHours)
    .where(
      and(
        eq(schema.hrHours.employeeId, empSwitch.id),
        eq(schema.hrHours.year, next.year),
        eq(schema.hrHours.month, next.month)
      )
    )
    .all();
  ok(
    "carry-over przenosi parę (pracownik, dział) — nie gubi przypisania",
    carry1.status === 200 &&
      carried.length === 1 &&
      carried[0].departmentId === depHandlowy.id &&
      carried[0].objectId === null,
    carried
  );
  ok("przeniesiony wpis jest oznaczony do potwierdzenia", carried[0]?.objectUncertain === true, carried[0]);

  await call("/hours/carry-over", { method: "POST", body: { ...next } });
  const carriedTwice = db
    .select({ id: schema.hrHours.id })
    .from(schema.hrHours)
    .where(
      and(
        eq(schema.hrHours.employeeId, empSwitch.id),
        eq(schema.hrHours.year, next.year),
        eq(schema.hrHours.month, next.month)
      )
    )
    .all();
  ok("drugie wywołanie carry-over niczego nie dubluje", carriedTwice.length === 1, carriedTwice);

  console.log("\n— mianownik alokacji kosztu —");

  /**
   * Dwaj pracownicy z IDENTYCZNĄ wypłatą. Pierwszy ma wszystkie godziny na posterunku
   * zmapowanym na SOLO, drugi połowę na posterunku zmapowanym na POŁOWA, a połowę
   * na dziale spoza puli. Porównujemy STOSUNEK, nie kwoty — dzięki temu asercja nie
   * zależy od narzutu składkowego ustawionego w bazie.
   */
  const mkEmployee = (name: string, amount: number) => {
    const [e] = db
      .insert(schema.hrEmployees)
      .values({ fullName: `${PREFIX}${name}`, kind: "ochrona", active: true })
      .returning()
      .all();
    const [ct] = db
      .insert(schema.hrContracts)
      .values({
        employeeId: e.id,
        company: `${PREFIX}SP`,
        contractType: "zlecenie",
        zua: "tak",
        mainChannel: "przelew",
        bonusType: "brak",
        active: true,
      })
      .returning()
      .all();
    db.insert(schema.hrPayroll)
      .values({ contractId: ct.id, year: m1.year, month: m1.month, mainAmount: amount })
      .run();
    return e;
  };

  const empSolo = mkEmployee("Solo", 3000);

  // K4 (retest 2026-11-30): wklejka kwot `PUT /payroll/bulk` — string „1.500” był cichą 1,5 (brak R6), a „1.500 zł”
  // omijało regułę także w pozostałych trasach (K2). Wartość kontrolna „3 000,00” = kwota już zapisana (3000),
  // więc kolejne asercje kosztu się nie zmieniają.
  {
    const soloContract = db
      .select({ id: schema.hrContracts.id })
      .from(schema.hrContracts)
      .where(eq(schema.hrContracts.employeeId, empSolo.id))
      .get()!;
    const bulk = (mainAmount: unknown) =>
      call("/payroll/bulk", { method: "PUT", body: { year: m1.year, month: m1.month, rows: [{ contractId: soloContract.id, mainAmount }] } });
    const mainOf = () =>
      db.select().from(schema.hrPayroll).where(eq(schema.hrPayroll.contractId, soloContract.id)).get()?.mainAmount;
    for (const amb of ["1.500", "1.500 zł", "-1.500"]) {
      const res = await bulk(amb);
      ok(
        `K4/R6: PUT /payroll/bulk kwota „${amb}” → 400 z polem, kwota nietknięta`,
        res.status === 400 && /^Kwota główna: niejednoznaczne/.test(String(res.body?.error)) && mainOf() === 3000,
        { status: res.status, error: res.body?.error, main: mainOf() }
      );
    }
    const fine = await bulk("3 000,00");
    ok("PUT /payroll/bulk „3 000,00” → 200, 3000", fine.status === 200 && mainOf() === 3000, { status: fine.status, error: fine.body?.error, main: mainOf() });
  }
  db.insert(schema.hrHours)
    .values({
      employeeId: empSolo.id,
      objectId: posSolo.id,
      year: m1.year,
      month: m1.month,
      workedHours: 100,
    })
    .run();

  const empHalf = mkEmployee("Polowa", 3000);
  db.insert(schema.hrHours)
    .values({
      employeeId: empHalf.id,
      objectId: posHalf.id,
      year: m1.year,
      month: m1.month,
      workedHours: 100,
    })
    .run();
  db.insert(schema.hrHours)
    .values({
      employeeId: empHalf.id,
      departmentId: depHandlowy.id,
      year: m1.year,
      month: m1.month,
      workedHours: 100,
    })
    .run();

  clearPersonnelCostCache();
  const cost = computeObjectPersonnelCost(1);
  const costSolo = cost.directByObjectId.get(oSolo.id) ?? 0;
  const costHalf = cost.directByObjectId.get(oHalf.id) ?? 0;

  ok("kontrola: obiekt z pełnym etatem ma koszt > 0", costSolo > 0, { costSolo });
  ok(
    "pracownik z połową godzin na dziale oddaje obiektowi DOKŁADNIE połowę kosztu",
    near(costHalf, costSolo / 2),
    { costSolo, costHalf, iloraz: costSolo === 0 ? null : costHalf / costSolo }
  );
  ok(
    "godziny działowe nie znikają z mianownika — obiekt nie wchłania kosztu działu",
    !near(costHalf, costSolo),
    { costSolo, costHalf }
  );
  ok(
    "godziny działowe liczą się jako nierozdzielone",
    cost.unmappedHoursShare > 0,
    cost.unmappedHoursShare
  );

  console.log("\n— dział w kartotece pracownika —");

  /**
   * `hr_employees.department_id` to STAŁE miejsce pracy osoby — pole niezależne od
   * `hr_hours.department_id` (tam dział mówi, czego dotyczył pojedynczy wpis godzin).
   * Bez niego pracownik biura nie miałby działu w ogóle: rozlicza się przez
   * `hr_office_payroll`, więc nie ma ani jednego wiersza godzin.
   */
  const empDept = await call("/employees", {
    method: "POST",
    body: { fullName: `${PREFIX}Kartotekowy`, kind: "biuro", departmentId: depHandlowy.id },
  });
  ok(
    "POST /employees zapisuje dział kartoteki",
    empDept.status === 201 && empDept.body?.data?.departmentId === depHandlowy.id,
    empDept.body?.data
  );

  const listed = await call("/employees");
  const listedEmp = (listed.body?.data ?? []).find(
    (e: any) => e.fullName === `${PREFIX}Kartotekowy`
  );
  ok(
    "GET /employees zwraca GOTOWĄ etykietę działu (z nazwą firmy z ustawień)",
    listedEmp?.departmentId === depHandlowy.id &&
      listedEmp?.departmentName === `${COMPANY_NAME}:${PREFIX}Handlowy`,
    listedEmp
  );
  const noDept = (listed.body?.data ?? []).find(
    (e: any) => e.fullName === `${PREFIX}Przepinany`
  );
  ok(
    "osoba bez działu zostaje na liście z pustą etykietą (LEFT JOIN, nie INNER)",
    noDept != null && noDept.departmentId === null && noDept.departmentName === "",
    noDept
  );

  const badDept = await call("/employees", {
    method: "POST",
    body: { fullName: `${PREFIX}ZlyDzial`, departmentId: 99999999 },
  });
  ok(
    "departmentId wskazujące nieistniejący dział → 400",
    badDept.status === 400 && /dział/i.test(String(badDept.body?.error)),
    badDept
  );

  const clearDept = await call(`/employees/${empDept.body?.data?.id}`, {
    method: "PUT",
    body: { fullName: `${PREFIX}Kartotekowy`, kind: "biuro", departmentId: null },
  });
  ok(
    "PUT z departmentId = null zdejmuje przypisanie",
    clearDept.status === 200 &&
      clearDept.body?.data?.departmentId === null &&
      clearDept.body?.data?.departmentName === "",
    clearDept.body?.data
  );
  await call(`/employees/${empDept.body?.data?.id}`, {
    method: "PUT",
    body: { fullName: `${PREFIX}Kartotekowy`, kind: "biuro", departmentId: depHandlowy.id },
  });

  // Pominięty klucz ≠ null. Wcześniej PUT był pełnym nadpisaniem i każdy klient
  // wysyłający sam `fullName` zerował dział po cichu.
  const keepDept = await call(`/employees/${empDept.body?.data?.id}`, {
    method: "PUT",
    body: { fullName: `${PREFIX}Kartotekowy`, notes: "bez klucza departmentId" },
  });
  ok(
    "PUT bez klucza departmentId zostawia dział (i kind) bez zmian",
    keepDept.status === 200 &&
      keepDept.body?.data?.departmentId === depHandlowy.id &&
      keepDept.body?.data?.kind === "biuro" &&
      keepDept.body?.data?.notes === "bez klucza departmentId",
    keepDept.body?.data
  );
  const garbageDept = await call(`/employees/${empDept.body?.data?.id}`, {
    method: "PUT",
    body: { fullName: `${PREFIX}Kartotekowy`, departmentId: "abc" },
  });
  ok("PUT z departmentId nieparsowalnym → 400, nie ciche wyczyszczenie", garbageDept.status === 400, garbageDept);

  const badSort = await call(`/departments/${depHandlowy.id}`, {
    method: "PUT",
    body: { sortOrder: "3abc" },
  });
  ok("sortOrder \"3abc\" → 400 (toNum nie czyta prefiksu jak parseFloat)", badSort.status === 400, badSort);

  console.log("\n— walidacja liczb —");

  // Druga strona `toNum`: `Number()` przepuszczał zapis szesnastkowy i wykładniczy.
  const hexSort = await call(`/departments/${depHandlowy.id}`, {
    method: "PUT",
    body: { sortOrder: "0x10" },
  });
  ok("sortOrder \"0x10\" → 400 (nie 16)", hexSort.status === 400, hexSort);
  const expSort = await call(`/departments/${depHandlowy.id}`, {
    method: "PUT",
    body: { sortOrder: "1e1" },
  });
  ok("sortOrder \"1e1\" → 400 (nie 10)", expSort.status === 400, expSort);

  const hoursBody = { employeeId: empSwitch.id, departmentId: depHandlowy.id, year: m1.year, month: m1.month };
  const badHours = await call("/hours", { method: "POST", body: { ...hoursBody, workedHours: "12h" } });
  ok(
    "workedHours \"12h\" → 400 z nazwą pola, nie 201 z cichym null",
    badHours.status === 400 && /Godziny: nieprawidłowa liczba/.test(String(badHours.body?.error)),
    badHours
  );
  const numHours = await call("/hours", { method: "POST", body: { ...hoursBody, workedHours: 7.5 } });
  ok("workedHours 7.5 (liczba) przechodzi", numHours.status === 201 && numHours.body?.data?.workedHours === 7.5, numHours);
  const commaHours = await call("/hours", { method: "POST", body: { ...hoursBody, workedHours: "7,5", bonuses: "" } });
  ok(
    "workedHours \"7,5\" (string z przecinkiem) przechodzi, a \"\" → null",
    commaHours.status === 201 && commaHours.body?.data?.workedHours === 7.5 && commaHours.body?.data?.bonuses === null,
    commaHours
  );
  // Dwa wpisy dodane wyżej zdublowałyby licznik „Z godzin"? Nie — ten sam
  // pracownik (distinct), ale przesuwają hoursTotal; sprzątamy, żeby asercje
  // liczników niżej nie zależały od tej sekcji.
  for (const r of [numHours, commaHours]) {
    if (r.body?.data?.id) db.delete(schema.hrHours).where(eq(schema.hrHours.id, r.body.data.id)).run();
  }

  const nullKind = await call(`/employees/${empDept.body?.data?.id}`, {
    method: "PUT",
    body: { fullName: `${PREFIX}Kartotekowy`, kind: null },
  });
  ok(
    "PUT kind: null → 400 (nie cichy reset do „ochrona”)",
    nullKind.status === 400 && /kind nie może być puste/.test(String(nullKind.body?.error)),
    nullKind
  );
  const nullActive = await call(`/employees/${empDept.body?.data?.id}`, {
    method: "PUT",
    body: { fullName: `${PREFIX}Kartotekowy`, active: null },
  });
  ok("PUT active: null → 400 (nie ciche `false`)", nullActive.status === 400, nullActive);
  const untouched = db
    .select({ kind: schema.hrEmployees.kind, active: schema.hrEmployees.active })
    .from(schema.hrEmployees)
    .where(eq(schema.hrEmployees.id, empDept.body?.data?.id))
    .get();
  ok("po obu 400 kind = biuro i active = true bez zmian", untouched?.kind === "biuro" && untouched?.active === true, untouched);

  const withCounts = (await call("/departments")).body?.data?.find(
    (d: any) => d.id === depHandlowy.id
  );
  ok(
    "GET /departments niesie oba liczniki: 1 z kartoteki, 2 z godzin",
    withCounts?.employeesCount === 1 && withCounts?.hoursEmployeesCount === 2,
    withCounts
  );

  console.log("\n— usuwanie działu-puli CMA —");

  // Pula to w tej chwili `poolB` (test niezmiennika). Wieszamy na niej wpis
  // godzin, żeby sprawdzić, że 409 nie zostawia po sobie NULL-i (FK SET NULL).
  const poolId = poolB.body?.data?.id as number;
  const [poolHours] = db
    .insert(schema.hrHours)
    .values({ employeeId: empSolo.id, departmentId: poolId, year: m1.year, month: m1.month, workedHours: 10 })
    .returning()
    .all();
  const delPool = await call(`/departments/${poolId}`, { method: "DELETE" });
  ok(
    "DELETE działu-puli bez force → 409 z komunikatem o puli",
    delPool.status === 409 && /pulą centrum monitorowania/.test(String(delPool.body?.error)),
    delPool
  );
  const delPoolForced = await call(`/departments/${poolId}?force=1`, { method: "DELETE" });
  ok("DELETE działu-puli z ?force=1 → nadal 409 (bez obejścia)", delPoolForced.status === 409, delPoolForced);
  const poolAfter = db
    .select({ isCmaPool: schema.hrDepartments.isCmaPool })
    .from(schema.hrDepartments)
    .where(eq(schema.hrDepartments.id, poolId))
    .get();
  const poolHoursAfter = db
    .select({ departmentId: schema.hrHours.departmentId })
    .from(schema.hrHours)
    .where(eq(schema.hrHours.id, poolHours.id))
    .get();
  ok(
    "po obu 409 dział istnieje, flaga puli i przypisanie wpisu nietknięte",
    poolAfter?.isCmaPool === true && poolHoursAfter?.departmentId === poolId,
    { poolAfter, poolHoursAfter }
  );
  db.delete(schema.hrHours).where(eq(schema.hrHours.id, poolHours.id)).run();

  console.log("\n— usuwanie działu —");

  const delBlocked = await call(`/departments/${depHandlowy.id}`, { method: "DELETE" });
  ok("usunięcie działu z godzinami → 409 z liczbą wpisów", delBlocked.status === 409, delBlocked);

  const delForced = await call(`/departments/${depHandlowy.id}?force=1`, { method: "DELETE" });
  const orphan = db
    .select({ id: schema.hrHours.id })
    .from(schema.hrHours)
    .where(eq(schema.hrHours.departmentId, depHandlowy.id))
    .all();
  ok(
    "?force=1 usuwa dział i odpina godziny (FK SET NULL), nie kasując ich",
    delForced.status === 200 && orphan.length === 0,
    { status: delForced.status, orphan: orphan.length }
  );

  // Ten sam FK SET NULL stoi na kartotece: skasowanie działu ma zdjąć przypisanie,
  // a nie usunąć człowieka razem z jego umowami i wypłatami.
  const afterDelete = db
    .select()
    .from(schema.hrEmployees)
    .where(eq(schema.hrEmployees.id, empDept.body?.data?.id))
    .get();
  ok(
    "usunięcie działu zeruje department_id pracownika, nie kasując osoby",
    afterDelete != null && afterDelete.departmentId === null,
    afterDelete
  );

  console.log("\n— usuwanie działu biurowego (kartoteka, zero godzin) —");

  // Konfiguracja Handlowego/Księgowości/Zarządu na produkcji: ludzie w kartotece,
  // ANI JEDNEGO wpisu w hr_hours. Dawny guard widział tu 0 i kasował bez 409.
  const officeDept = (await call("/departments", { method: "POST", body: { name: `${PREFIX}Biurowy` } }))
    .body?.data;
  await call("/employees", {
    method: "POST",
    body: { fullName: `${PREFIX}Biuro1`, kind: "biuro", departmentId: officeDept.id },
  });
  await call("/employees", {
    method: "POST",
    body: { fullName: `${PREFIX}Biuro2`, kind: "biuro", departmentId: officeDept.id },
  });
  const officeRow = (await call("/departments")).body?.data?.find((d: any) => d.id === officeDept.id);
  ok(
    "dział biurowy: employeesCount = 2, hoursEmployeesCount = 0, hoursTotal = 0",
    officeRow?.employeesCount === 2 && officeRow?.hoursEmployeesCount === 0 && officeRow?.hoursTotal === 0,
    officeRow
  );

  const officeBlocked = await call(`/departments/${officeDept.id}`, { method: "DELETE" });
  ok(
    "usunięcie działu z pracownikami w kartotece i bez godzin → 409",
    officeBlocked.status === 409,
    officeBlocked
  );
  ok(
    "komunikat 409 mówi o kartotece (2) i NIE wspomina godzin",
    /kartotece \(2\)/.test(String(officeBlocked.body?.error)) &&
      !/godzin/.test(String(officeBlocked.body?.error)),
    officeBlocked.body?.error
  );
  const stillThere = db
    .select({ id: schema.hrDepartments.id })
    .from(schema.hrDepartments)
    .where(eq(schema.hrDepartments.id, officeDept.id))
    .get();
  ok("po 409 dział nadal istnieje", stillThere != null, stillThere);

  const officeForced = await call(`/departments/${officeDept.id}?force=1`, { method: "DELETE" });
  const officeStaff = db
    .select({ departmentId: schema.hrEmployees.departmentId })
    .from(schema.hrEmployees)
    .where(like(schema.hrEmployees.fullName, `${PREFIX}Biuro%`))
    .all();
  ok(
    "?force=1 usuwa dział biurowy; obie osoby zostają z department_id = null",
    officeForced.status === 200 &&
      officeStaff.length === 2 &&
      officeStaff.every((e) => e.departmentId === null),
    { status: officeForced.status, officeStaff }
  );
}

try {
  await main();
} finally {
  cleanup();
}

// Sprzątanie sprawdzamy tak samo, jak resztę: flaga puli ma wrócić na dział,
// który ją miał przed testem — inaczej nagłówek „sprząta po sobie" byłby fałszem.
if (savedPoolId != null) {
  const restored = db
    .select({ isCmaPool: schema.hrDepartments.isCmaPool })
    .from(schema.hrDepartments)
    .where(eq(schema.hrDepartments.id, savedPoolId))
    .get();
  ok("cleanup przywrócił flagę puli na produkcyjny dział CMA", restored?.isCmaPool === true, restored);
}

console.log(failures === 0 ? "\nWszystko OK" : `\n${failures} niepowodzeń`);
process.exit(failures === 0 ? 0 : 1);
