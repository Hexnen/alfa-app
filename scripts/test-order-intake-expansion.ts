/**
 * Ekipa F — formularz wewnętrzny `/orders/formularz`: tryb „Rozszerzenie usługi na istniejącym obiekcie”
 * (decyzja właściciela 2026-11-27, docs/PIPELINE-LEADOW-DECYZJE.md pkt 3; zarzut Ś6 z docs/TEST-DEV-2026-11-T1.md).
 * Raport: docs/BUGHUNT-2026-11-NAPRAWY-2.md, sekcja „Ekipa F”.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 TMPDIR=/tmp/claude-1000/ff \
 *     npx tsx scripts/test-on-copy.ts scripts/test-order-intake-expansion.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __F_INTAKE__).
 *
 * Sprawdza:
 *  F1  uprawnienia: użytkownik z samym kluczem „orders” (formularz) czyta wąskie słowniki pickera (`/objects/catalog`,
 *      `/contractors/catalog`, `/orders/object-services/:id`) BEZ kwot, a pełne `/objects/:id` (kwoty) dostaje 403;
 *  F2  payload kreatora w trybie rozszerzenia (OrderIntakeForm) = ten sam efekt co dialog „Nowe zlecenie” (OrderForm):
 *      zlecenie na obiekcie z kartoteki, bez nowego obiektu/kontrahenta, migawka z tym samym „będzie”;
 *  F3  „Wprowadź do kartoteki” na zleceniu z kreatora → kartoteka = podgląd (kamery, GI, ZDW);
 *  F4  formularz publiczny nie przyjmuje `objectId`/`payerContractorId`/`createObject:false` i nie zwraca danych obiektów;
 *  F5  oba formularze liczą zakres jednym hookiem (`useOrderTargetScope`) — strażnik przed rozjazdem logiki;
 *  F6  dopasowanie podpowiedzi duplikatu (kopia reguły z OrderIntakeForm `objectLooksSame`) na przypadku Ś6
 *      i fałszywych alarmach F2-6 (Ekipa F3: adres z miastem, równość całej nazwy);
 *  F7  Ekipa F3 / F2-3: rozszerzenie z `leadId` wiąże szansę ze zleceniem jak tryb nowego obiektu; ręczny powrót na
 *      „Nowy obiekt” nie przepina obiektu szansy;
 *  F8  strażnicy kodu F2-1…F2-5.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import ordersRoutes from "../src/routes/orders.js";
import objectsRoutes from "../src/routes/objects.js";
import contractorsRoutes from "../src/routes/contractors.js";
import publicRoutes from "../src/routes/public.js";
import { ensurePublicFormController } from "./lib/public-form-controller.js";
import { issueFormToken } from "../src/lib/public-intake-guard.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { syncObjectServiceFlags, todayIso } from "../src/lib/object-services.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

// Retest runda 3 (S1): formularz publiczny wymaga jawnie wybranego administratora danych (inaczej 503).
ensurePublicFormController();

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1400)}`}`);
  if (!cond) failures++;
}

const P = "__F_INTAKE__";
const TODAY = todayIso();
const plus = (d: number) => {
  const t = new Date(`${TODAY}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + d);
  return t.toISOString().slice(0, 10);
};

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; warnings?: string[]; [k: string]: any };

function makeUser(s: string, perms: PermissionMap, role: "user" | "admin" = "user"): User {
  return db
    .insert(schema.users)
    .values({ email: `${P}${s}${Date.now()}@x.invalid`, passwordHash: "x", displayName: `${P}${s}`, role, permissions: JSON.stringify(perms) })
    .returning()
    .get();
}
function clientFor(user: User | null) {
  const app = new Hono();
  app.route("/api/public", publicRoutes);
  const authed = new Hono();
  authed.use("*", async (c, next) => {
    c.set("user", user as User);
    return next();
  });
  authed.use("*", tabPermissionGuard);
  authed.route("/api/orders", ordersRoutes);
  authed.route("/api/objects", objectsRoutes);
  authed.route("/api/contractors", contractorsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const target = path.startsWith("/public/") ? app : authed;
    const res = await target.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, ...(json ?? {}) } as Res;
  };
}
const used = new Set<string>();
function nip(): string {
  for (;;) {
    const base = String(Math.floor(100000000 + Math.random() * 899999999));
    for (let d = 0; d <= 9; d++) {
      const n = `${base}${d}`;
      if (!validateNIP(n) || used.has(n)) continue;
      if (db.select().from(schema.contractors).where(eq(schema.contractors.nip, n)).get()) continue;
      used.add(n);
      return n;
    }
  }
}

const uForm = makeUser("FORM", { orders: "edit" });
const uAdm = makeUser("ADM", {}, "admin");
const FORM = clientFor(uForm);
const ADM = clientFor(uAdm);
const PUB = clientFor(null);
/**
 * Formularz publiczny 2026-11-30 (docs/FORMULARZ-PUBLICZNY-2026-11-30.md): zgłoszenie publiczne wymaga znacznika
 * z `GET /public/order-intake/start` (tu: podpisany „sprzed minuty”) i potwierdzenia klauzuli RODO.
 */
const pubGuard = () => ({ formToken: issueFormToken(Date.now() - 60_000), rodoConsent: true, website: "" });

const contractor = (label: string) =>
  db.insert(schema.contractors).values({ name: `${P} ${label}`, nip: nip(), phone: "322000000", email: "b@x.invalid" }).returning().get();
function object(cid: number, label: string, periods: { service: string; cameraCount?: number }[], extra: Partial<typeof schema.objects.$inferInsert> = {}) {
  const o = db
    .insert(schema.objects)
    .values({ contractorId: cid, name: `${P} ${label}`, type: "monitoring", installationType: "new", status: "active", address: "ul. Polna 12", city: "Katowice", ...extra })
    .returning()
    .get();
  for (const p of periods) {
    db.insert(schema.objectServices).values({ objectId: o.id, service: p.service as "kamery", startDate: "2024-01-01", cameraCount: p.cameraCount ?? null }).run();
  }
  syncObjectServiceFlags(db, o.id);
  return db.select().from(schema.objects).where(eq(schema.objects.id, o.id)).get()!;
}
const objRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
const orderRow = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get()!;
const snapOf = (id: number) => {
  const s = orderRow(id).serviceChanges;
  return s ? JSON.parse(s) : null;
};
const countObjects = () => db.select({ id: schema.objects.id }).from(schema.objects).all().length;
const countContractors = () => db.select({ id: schema.contractors.id }).from(schema.contractors).all().length;

// ---------------------------------------------------------------------------------------------------------
// Zakres docelowy — lustro `useOrderTargetScope().buildTargetPeriods` (frontend/src/lib/orderTargetScope.ts),
// wspólnego dla OrderForm i OrderIntakeForm (nowe zlecenie: brak `prevPeriods`).
// ---------------------------------------------------------------------------------------------------------
const REG = ["kamery", "sswin", "wideorecepcja", "wideoweryfikacja", "kd", "ofi", "gi"] as const;
type Key = (typeof REG)[number];
type Opt = { isCameraInstallation?: boolean; videoReception?: boolean; interventionGroup?: boolean; added?: Key[]; cameraCount?: number; monthlyAmount?: number; monthlyGi?: number; serviceStartDate?: string };
async function targetOf(objectId: number, opt: Opt, client = FORM) {
  const svc = await client("GET", `/orders/object-services/${objectId}`);
  const linked = ((svc.data ?? []) as { service: Key; startDate: string; endDate: string | null; cameraCount: number | null }[]).filter(
    (p) => p.endDate == null || p.endDate >= TODAY
  );
  const linkedKeys = REG.filter((k) => linked.some((p) => p.service === k));
  const cams = linked.filter((p) => p.service === "kamery");
  const linkedCams = cams.length === 0 || cams.some((p) => p.cameraCount == null) ? null : cams.reduce((s, p) => s + (p.cameraCount ?? 0), 0);
  const flagKeys: Key[] = [
    ...(opt.isCameraInstallation ? (["kamery"] as const) : []),
    ...(opt.videoReception ? (["wideorecepcja"] as const) : []),
    ...(opt.interventionGroup ? (["gi"] as const) : []),
  ];
  const target = REG.filter((k) => linkedKeys.includes(k) || flagKeys.includes(k) || (opt.added ?? []).includes(k));
  const defaultStart = opt.serviceStartDate || TODAY;
  const objectServices = target.map((k) => {
    const startDate = linked.filter((p) => p.service === k).map((p) => p.startDate).sort()[0] || defaultStart;
    if (k !== "kamery") return { service: k, startDate, endDate: null };
    return { service: k, startDate, endDate: null, cameraCount: opt.cameraCount ?? (linkedKeys.includes("kamery") ? linkedCams : null) ?? null };
  });
  const zdwKeys: Key[] = ["kamery", "sswin", "wideorecepcja", "wideoweryfikacja", "kd"];
  return { objectServices, showGi: target.includes("gi"), showOfi: target.includes("ofi") && target.some((k) => zdwKeys.includes(k)) };
}

/** Payload dialogu „Nowe zlecenie” (OrderForm.handleSubmit) na obiekcie z kartoteki. */
async function orderFormPayload(c: typeof schema.contractors.$inferSelect, o: typeof schema.objects.$inferSelect, opt: Opt) {
  const t = await targetOf(o.id, opt);
  return {
    requesterName: "Jan Biuro", requesterPhone: "600200300", requesterEmail: "jan@x.invalid", payerName: c.name, payerNip: c.nip, payerInvoiceEmail: "",
    payerContractorId: c.id, objectName: o.name, objectKind: "", objectAddress: o.address ?? "", objectCity: o.city ?? "", objectLocationUrl: "", objectId: o.id,
    contactPerson: "Jan Biuro", contactPhone: "600200300", contactEmail: "",
    isCameraInstallation: !!opt.isCameraInstallation, internetIncluded: false, interventionGroup: !!opt.interventionGroup, videoReception: !!opt.videoReception,
    ...(opt.cameraCount !== undefined ? { cameraCount: opt.cameraCount } : {}),
    ...(opt.monthlyAmount !== undefined ? { monthlyAmount: opt.monthlyAmount } : {}),
    status: "new", serviceStartDate: opt.serviceStartDate ?? "", installationStartDate: "", notes: "",
    createContractor: false, createObject: false, contractorAddress: "", contractorCity: "", contractorPhone: "", contractorEmail: "", contractorContactPerson: "",
    objectServices: t.objectServices,
    monthlyGi: t.showGi ? opt.monthlyGi : undefined,
    objectHasCameras: false, objectCameraCount: null, objectHasSswin: false, objectHasVideoreception: false, objectHasOfi: false,
    objectHasVideoverification: false, objectHasKd: false, objectHasGi: false, objectInstallationType: "new",
  };
}

/** Payload kreatora `/orders/formularz` w trybie rozszerzenia (OrderIntakeForm.handleSubmit + override `expanding`). */
async function intakePayload(c: { id: number; name: string; nip: string }, o: { id: number; name: string; address: string | null; city: string | null }, opt: Opt) {
  const t = await targetOf(o.id, opt);
  return {
    requesterName: "Ola Formularz", requesterPhone: "601000111", requesterEmail: "ola@x.invalid",
    payerName: c.name, payerNip: c.nip, payerInvoiceEmail: "faktury@x.invalid",
    objectName: o.name, objectKind: undefined, objectAddress: o.address ?? undefined, objectCity: o.city ?? undefined, objectLocationUrl: undefined,
    contactPerson: "Pan Kierownik", contactPhone: "602000222", contactEmail: undefined,
    isCameraInstallation: !!opt.isCameraInstallation,
    cameraCount: opt.cameraCount, megaphoneCount: undefined, vtoolsOfferNumber: undefined,
    monthlyAmount: opt.monthlyAmount,
    monthlyGi: t.showGi ? opt.monthlyGi : undefined,
    monthlyOfi: undefined,
    contractLengthMonths: undefined, rentalAmount: undefined, rentalLengthMonths: undefined,
    invoiceIssuer: "ALFA", serviceStartDate: opt.serviceStartDate || undefined, notes: undefined,
    internetIncluded: false, interventionGroup: !!opt.interventionGroup, videoReception: !!opt.videoReception,
    installationStartDate: undefined, status: "new",
    leadId: undefined, salespersonId: undefined,
    payerContractorId: c.id, objectId: o.id, createContractor: false, createObject: false,
    objectServices: t.objectServices,
    objectHasCameras: false, objectCameraCount: null, objectHasSswin: false, objectHasVideoreception: false, objectHasOfi: false,
    objectHasVideoverification: false, objectHasKd: false, objectHasGi: false, objectInstallationType: "new",
  };
}

async function applyAll(id: number) {
  let r = await ADM("POST", `/orders/${id}/apply-to-object`, {});
  const body: Record<string, unknown> = {};
  for (let i = 0; i < 3 && r.status === 409; i++) {
    if (r.code === "APPLY_BEFORE_EFFECTIVE") body.confirmEarly = true;
    else if (r.code === "REDUCTIONS_NEED_CONFIRM") body.confirmReductions = true;
    else break;
    r = await ADM("POST", `/orders/${id}/apply-to-object`, body);
  }
  return r;
}

const MONEY_KEYS = ["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyValue", "monthlyRental", "monthlyCost", "monthly_zdw", "contractValue"];
const hasMoney = (row: Record<string, unknown> | undefined) => !!row && MONEY_KEYS.some((k) => k in row);

// =========================================================================================================
// F1 — uprawnienia pickera (klucz „orders” = formularz)
// =========================================================================================================
{
  const c = contractor("F1 kontrahent");
  const o = object(c.id, "F1 obiekt", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 900 });
  const cat = await FORM("GET", "/objects/catalog");
  const row = (cat.data ?? []).find((r: { id: number }) => r.id === o.id);
  ok("F1a: /objects/catalog dla samego „orders” → 200, obiekt jest, bez kwot", cat.status === 200 && !!row && !hasMoney(row) && row.contractorId === c.id, { st: cat.status, row });
  const ctr = await FORM("GET", "/contractors/catalog");
  const crow = (ctr.data ?? []).find((r: { id: number }) => r.id === c.id);
  ok("F1b: /contractors/catalog → 200 z NIP-em płatnika (do podstawienia w formularzu)", ctr.status === 200 && crow?.nip === c.nip, { st: ctr.status, crow });
  const svc = await FORM("GET", `/orders/object-services/${o.id}`);
  ok("F1c: /orders/object-services/:id → 200, okresy bez kwot", svc.status === 200 && Array.isArray(svc.data) && svc.data.length === 1 && !hasMoney(svc.data[0]), svc);
  const full = await FORM("GET", `/objects/${o.id}`);
  ok("F1d: pełne /objects/:id (kwoty) bez klucza Obiektów → 403 (kreator kwot nie pokazuje)", full.status === 403, { st: full.status });
  const none = makeUser("NONE", { "handlowy/kontakty": "view" });
  const N = clientFor(none);
  const ncat = await N("GET", `/orders/object-services/${o.id}`);
  ok("F1e: bez klucza „orders” → okresy obiektu 403 (formularz i tak niedostępny)", ncat.status === 403, { st: ncat.status });
}

// =========================================================================================================
// F2/F3 — rozszerzenie z kreatora = dialog OrderForm; potem „Wprowadź do kartoteki”
// =========================================================================================================
{
  const c = contractor("F2 kontrahent");
  const oA = object(c.id, "F2 obiekt A", [{ service: "kamery", cameraCount: 4 }, { service: "sswin" }], { monthlyZdw: 1000 });
  const oB = object(c.id, "F2 obiekt B", [{ service: "kamery", cameraCount: 4 }, { service: "sswin" }], { monthlyZdw: 1000 });
  const opt: Opt = { isCameraInstallation: true, interventionGroup: true, cameraCount: 6, monthlyAmount: 1500, monthlyGi: 300, serviceStartDate: plus(3) };
  const objBefore = countObjects();
  const ctrBefore = countContractors();
  const z1 = await FORM("POST", "/orders", await intakePayload({ id: c.id, name: c.name, nip: c.nip }, oA, opt));
  const z2 = await FORM("POST", "/orders", await orderFormPayload(c, oB, opt));
  ok("F2a: kreator (rozszerzenie) → 201", z1.status === 201, z1);
  ok("F2b: dialog OrderForm → 201", z2.status === 201, z2);
  ok("F2c: bez nowego obiektu i kontrahenta", countObjects() === objBefore && countContractors() === ctrBefore, { objBefore, after: countObjects() });
  const r1 = orderRow(z1.data.id);
  ok("F2d: zlecenie podpięte pod obiekt i płatnika z kartoteki", r1.objectId === oA.id && r1.payerContractorId === c.id, { objectId: r1.objectId, payer: r1.payerContractorId });
  const s1 = snapOf(z1.data.id);
  const s2 = snapOf(z2.data.id);
  const strip = (s: any) => s && { after: s.after, before: s.before, labels: s.labels };
  ok(
    "F2e: migawka kreatora = migawka dialogu (to samo „było → będzie”)",
    !!s1 && JSON.stringify(strip(s1)) === JSON.stringify(strip(s2)),
    { s1: strip(s1), s2: strip(s2) }
  );
  ok(
    "F2f: „będzie”: kamery 6, GI 300, ZDW 1200, usługi + GI",
    !!s1 && s1.after.cameraCount === 6 && s1.after.monthlyGi === 300 && s1.after.monthlyZdw === 1200 && s1.after.services.includes("gi") && s1.after.services.includes("sswin"),
    s1?.after
  );
  ok("F2g: rodzaj zlecenia to zmiana na istniejącym obiekcie (nie nowy obiekt)", r1.kind !== "nowy_obiekt", { kind: r1.kind });
  ok("F2h: kartoteka po samym zapisie bez zmian (zmiana dopiero po „Wprowadź”)", objRow(oA.id).cameraCount === 4 && objRow(oA.id).monthlyZdw === 1000 && !objRow(oA.id).hasGi, objRow(oA.id));

  const ap = await applyAll(z1.data.id);
  const ob = objRow(oA.id);
  // Data zmiany za 3 dni: kwoty wchodzą od razu, usługi/kamery jako okresy od daty zmiany (cache flag liczy „na dziś”).
  const per = db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, oA.id)).all();
  const open = per.filter((p) => p.endDate == null || p.endDate >= TODAY);
  const camsTotal = open.filter((p) => p.service === "kamery").reduce((s, p) => s + (p.cameraCount ?? 0), 0);
  ok(
    "F3a: „Wprowadź do kartoteki” → kartoteka = podgląd (kamery 4+2 od daty zmiany, GI od daty zmiany, GI 300, ZDW 1200, SSWiN zostaje)",
    ap.status === 200 && camsTotal === 6 && open.some((p) => p.service === "gi" && p.startDate === plus(3)) &&
      open.some((p) => p.service === "kamery" && p.startDate === plus(3) && p.cameraCount === 2) &&
      ob.monthlyGi === 300 && ob.monthlyZdw === 1200 && ob.hasSswin === true,
    { ap: [ap.status, ap.error, ap.code], per: open.map((p) => [p.service, p.startDate, p.cameraCount]), gi: ob.monthlyGi, zdw: ob.monthlyZdw }
  );
  ok("F3b: zlecenie oznaczone jako wprowadzone", orderRow(z1.data.id).appliedAt != null, orderRow(z1.data.id).appliedAt);

  // Ostrzeżenie backendu widoczne na ekranie potwierdzenia (warnings w odpowiedzi POST): mniej kamer niż w kartotece.
  const oC = object(c.id, "F2 obiekt C", [{ service: "kamery", cameraCount: 9 }], { monthlyZdw: 800 });
  const z3 = await FORM("POST", "/orders", await intakePayload({ id: c.id, name: c.name, nip: c.nip }, oC, { isCameraInstallation: true, cameraCount: 5 }));
  const warns: string[] = z3.data?.warnings ?? z3.warnings ?? [];
  ok("F2i: kreator dostaje ostrzeżenia backendu (5 < 9 kamer) w odpowiedzi POST", z3.status === 201 && warns.some((w) => /mniejsza niż w kartotece/.test(w)), { st: z3.status, warns });

  // Payer ≠ właściciel obiektu → ta sama odmowa co w dialogu.
  const other = contractor("F2 inny");
  const bad = await FORM("POST", "/orders", await intakePayload({ id: other.id, name: other.name, nip: other.nip }, oC, { isCameraInstallation: true }));
  ok("F2j: płatnik ≠ właściciel obiektu → 400 ORDER_PAYER_NOT_OWNER (kreator podstawia płatnika z kartoteki)", bad.status === 400 && bad.code === "ORDER_PAYER_NOT_OWNER", bad);
}

// =========================================================================================================
// F4 — formularz publiczny bez zmian: nie przyjmuje obiektu z kartoteki i nie ujawnia jej danych
// =========================================================================================================
{
  const c = contractor("F4 kontrahent");
  const o = object(c.id, "F4 obiekt tajny", [{ service: "kamery", cameraCount: 3 }], { monthlyZdw: 4321 });
  const objBefore = countObjects();
  const res = await PUB("POST", "/public/order-intake", {
    requesterName: "Zewn", requesterPhone: "600111222", requesterEmail: "z@x.invalid",
    payerName: c.name, payerNip: c.nip, payerInvoiceEmail: "f@x.invalid",
    objectName: `${P} publiczny`, objectAddress: "ul. Polna 12", objectCity: "Katowice", objectLocationUrl: "https://www.google.com/maps?q=50.1,19.1",
    contactPerson: "K", contactPhone: "600333444",
    isCameraInstallation: true, cameraCount: 2, serviceStartDate: TODAY,
    // próby podpięcia się pod kartotekę — mają wylądować w koszu
    objectId: o.id, payerContractorId: c.id, createObject: false, createContractor: false, status: "completed",
    ...pubGuard(),
  });
  ok("F4a: publiczny → 201", res.status === 201, res);
  const text = JSON.stringify(res);
  ok("F4b: odpowiedź publiczna to tylko numer zlecenia (bez danych obiektu/kwot)", !!res.data?.orderNumber && Object.keys(res.data).length === 1 && !text.includes("4321") && !text.includes("tajny"), res);
  const created = db.select().from(schema.orders).where(eq(schema.orders.orderNumber, res.data?.orderNumber ?? "")).get();
  ok("F4c: publiczny ignoruje objectId → zakłada NOWY obiekt (nie podpina pod kartotekę)", !!created && created.objectId !== o.id && countObjects() === objBefore + 1, { objectId: created?.objectId, fixture: o.id });
  ok("F4d: publiczny ignoruje status z body", created?.status === "new", created?.status);
  const src = readFileSync("frontend/src/pages/PublicOrderForm.tsx", "utf8");
  ok("F4e: PublicOrderForm nie używa pickera/słowników kartoteki", !/getObjectCatalog|object-services|useOrderTargetScope|OrderTargetScope/.test(src));
}

// =========================================================================================================
// F5 — jedna logika zakresu dla obu formularzy
// =========================================================================================================
{
  const intake = readFileSync("frontend/src/components/OrderIntakeForm.tsx", "utf8");
  const form = readFileSync("frontend/src/components/OrderForm.tsx", "utf8");
  ok("F5a: OrderForm i OrderIntakeForm używają useOrderTargetScope + OrderTargetScopePanel", [intake, form].every((s) => s.includes("useOrderTargetScope(") && s.includes("<OrderTargetScopePanel")));
  ok("F5b: OrderForm nie ma już własnej kopii buildTargetPeriods/FLAG_OF_SERVICE", !/const buildTargetPeriods =|const FLAG_OF_SERVICE =/.test(form));
}

// =========================================================================================================
// F6 — reguła podpowiedzi duplikatu (kopia `normText`/`addressKey`/`objectLooksSame` z OrderIntakeForm, F2-6 Ekipy F3)
// =========================================================================================================
{
  const normText = (v: string | null | undefined): string =>
    (v ?? "").toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const STREET_PREFIXES = new Set(["ul", "ulica", "al", "aleja", "aleje", "os", "osiedle", "pl", "plac"]);
  const addressKey = (address: string | null | undefined, city: string | null | undefined): string | null => {
    const cityN = normText(city);
    let tokens = normText(address).split(" ").filter(Boolean);
    while (tokens.length > 0 && STREET_PREFIXES.has(tokens[0])) tokens = tokens.slice(1);
    const cityTokens = cityN.split(" ").filter(Boolean);
    if (cityTokens.length > 0 && tokens.length > cityTokens.length && tokens.slice(-cityTokens.length).join(" ") === cityN) {
      tokens = tokens.slice(0, -cityTokens.length);
    }
    const street = tokens.filter((t) => !STREET_PREFIXES.has(t)).join(" ");
    if (!cityN || !/\d/.test(street) || !/[a-z]/.test(street)) return null;
    return `${street}|${cityN}`;
  };
  type O = { name: string; address: string | null; city: string | null };
  const looksSame = (o: O, name: string, address: string, city: string) => {
    const mine = addressKey(address, city);
    const addrHit = mine != null && mine === addressKey(o.address, o.city);
    const nameN = normText(name);
    return addrHit || (nameN.length >= 3 && normText(o.name) === nameN);
  };
  ok("F6a: Ś6 „Bona-Agra” = „bona agra” (cała nazwa)", looksSame({ name: "Bona-Agra", address: null, city: null }, "bona agra", "", ""));
  ok("F6b: „ul. Polna 12”, Katowice = „Polna 12, Katowice” (ulica + numer + miasto)", looksSame({ name: "Magazyn", address: "ul. Polna 12", city: "Katowice" }, "Nowa hala", "Polna 12, Katowice", "Katowice"));
  ok("F6c: inny adres i nazwa → brak podpowiedzi", !looksSame({ name: "Magazyn", address: "ul. Polna 12", city: "Katowice" }, "Biuro", "ul. Leśna 7", "Katowice"));
  ok("F6d: krótka nazwa (2 znaki) nie łapie wszystkiego", !looksSame({ name: "AB", address: null, city: null }, "AB", "", ""));
  // F2-6: fałszywe alarmy z testu F2 na prawdziwej kartotece.
  ok("F6e: „SAFETOWER (NOW-BUD) Opole” ≠ „SAFETOWER (NOW-BUD) Wrocław” (wspólny prefiks agencji)", !looksSame({ name: "SAFETOWER (NOW-BUD) Wrocław Krzyki", address: null, city: "Wrocław" }, "SAFETOWER (NOW-BUD) Opole", "", "Opole"));
  ok("F6f: prefiks nazwy nie wystarcza („SAFETOWER (NOW-BUD)” ≠ „SAFETOWER (NOW-BUD) Opole”)", !looksSame({ name: "SAFETOWER (NOW-BUD) Opole", address: null, city: null }, "SAFETOWER (NOW-BUD)", "", ""));
  ok("F6g: część nazwy („Magazyn”) ≠ „Alfa Magazyn”", !looksSame({ name: "Alfa Magazyn", address: null, city: null }, "Magazyn", "", ""));
  ok("F6h: „Akacjowa 12, Opole” ≠ „Akacjowa” w Gałowie (sama ulica bez numeru i inne miasto)", !looksSame({ name: "GAŁÓW KOŁO WROCŁAWIA", address: "Akacjowa", city: "Gałów" }, "SAFETOWER Opole", "ul. Akacjowa 12, Opole", "Opole"));
  ok("F6i: „Plac Biały 1”, Rzeszów ≠ „Plac Biały 1”, Wrocław (inne miasto)", !looksSame({ name: "X", address: "Plac Biały 1", city: "Wrocław" }, "GLOK Rzeszów", "ul. Plac Biały 1", "Rzeszów"));
  ok("F6j: adres bez miasta po żadnej stronie nie daje trafienia", !looksSame({ name: "X", address: "ul. Polna 12", city: null }, "Y", "Polna 12", ""));
  const src = readFileSync("frontend/src/components/OrderIntakeForm.tsx", "utf8");
  ok(
    "F6k: reguła w OrderIntakeForm = ta kopia (adres z miastem, równość całej nazwy, NIP rozstrzyga)",
    src.includes("function addressKey(") && src.includes('normText(o.name) === nameN') && src.includes("const nipOk =") &&
      !/on\.includes\(name\)|name\.includes\(on\)/.test(src),
  );
}

// =========================================================================================================
// F7 — Ekipa F3, F2-3: szansa z obiektem z kartoteki → tryb rozszerzenia; leadId w payloadzie rozszerzenia
// =========================================================================================================
{
  const c = contractor("F7 kontrahent");
  const o = object(c.id, "F7 obiekt", [{ service: "kamery", cameraCount: 4 }, { service: "sswin" }], { monthlyZdw: 1000 });
  const lead = db
    .insert(schema.leads)
    .values({ title: `${P} F7 rozbudowa`, kind: "rozbudowa", stage: "negocjacje", contractorId: c.id, objectId: o.id, services: ["kamery", "gi"] as never, estimatedMonthly: 1600 })
    .returning()
    .get();
  const objBefore = countObjects();
  const body = { ...(await intakePayload({ id: c.id, name: c.name, nip: c.nip }, o, { isCameraInstallation: true, interventionGroup: true, cameraCount: 6, monthlyAmount: 1600, monthlyGi: 300 })), leadId: lead.id };
  const z = await FORM("POST", "/orders", body);
  ok("F7a: rozszerzenie z leadId → 201", z.status === 201, z);
  const r = z.data?.id ? orderRow(z.data.id) : null;
  ok("F7b: zlecenie zapisuje leadId, obiekt z kartoteki, bez nowego obiektu", !!r && r.leadId === lead.id && r.objectId === o.id && countObjects() === objBefore, { r: r && { leadId: r.leadId, objectId: r.objectId } });
  const l = db.select().from(schema.leads).where(eq(schema.leads.id, lead.id)).get()!;
  ok("F7c: szansa dostaje order_id, obiekt i kontrahent szansy bez zmian", l.orderId === z.data?.id && l.objectId === o.id && l.contractorId === c.id, { orderId: l.orderId, objectId: l.objectId });
  ok("F7d: rodzaj zlecenia „zmiana” (nie nowy obiekt)", r?.kind !== "nowy_obiekt", { kind: r?.kind });
  const again = await FORM("POST", "/orders", body);
  ok("F7e: drugie zlecenie z tej samej szansy → 409 (jak w trybie nowego obiektu)", again.status === 409, { st: again.status, e: again.error });

  // Szansa wskazuje zły obiekt → użytkownik wraca na „Nowy obiekt”: payload bez objectId, createObject:true.
  const lead2 = db
    .insert(schema.leads)
    .values({ title: `${P} F7 zły obiekt`, kind: "rozbudowa", stage: "negocjacje", contractorId: c.id, objectId: o.id, services: ["kamery"] as never })
    .returning()
    .get();
  const z2 = await FORM("POST", "/orders", {
    requesterName: "Ola", requesterPhone: "601000111", requesterEmail: "ola@x.invalid",
    payerName: c.name, payerNip: c.nip, payerInvoiceEmail: "f@x.invalid", objectName: `${P} F7 nowy obiekt`, objectAddress: "ul. Leśna 3", objectCity: "Gliwice",
    contactPerson: "K", contactPhone: "600333444", isCameraInstallation: true, status: "new",
    leadId: lead2.id, payerContractorId: c.id, createContractor: false, createObject: true, objectInstallationType: "new",
    objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 3 }],
  });
  const r2 = z2.data?.id ? orderRow(z2.data.id) : null;
  const l2 = db.select().from(schema.leads).where(eq(schema.leads.id, lead2.id)).get()!;
  ok("F7f: ręczny powrót na „Nowy obiekt” → nowy obiekt, szansa powiązana, jej obiekt nie przepięty", z2.status === 201 && !!r2 && r2.objectId !== o.id && r2.leadId === lead2.id && l2.orderId === r2.id && l2.objectId === o.id, { st: z2.status, e: z2.error, objectId: r2?.objectId, leadObj: l2.objectId });
}

// =========================================================================================================
// F8 — strażnicy kodu Ekipy F3 (F2-1…F2-5) — zachowanie sprawdza przeglądarka, tu pilnujemy, żeby nie zniknęło
// =========================================================================================================
{
  const intake = readFileSync("frontend/src/components/OrderIntakeForm.tsx", "utf8");
  const form = readFileSync("frontend/src/components/OrderForm.tsx", "utf8");
  const hook = readFileSync("frontend/src/lib/orderTargetScope.ts", "utf8");
  const pick = intake.slice(intake.indexOf("const pickExpandObject"), intake.indexOf("const switchMode"));
  ok("F8a (F2-1): wybór obiektu nie nadpisuje pól trybu „Nowy obiekt” (payerName/payerNip/objectName w szkicu)", pick.length > 0 && !/setForm\(/.test(pick), pick.slice(0, 300));
  ok("F8b (F2-3): prefill z obiektem przełącza na rozszerzenie, ale nie dla odnowienia", /expandFromLead = p\.objectId != null && kind != null && kind !== "odnowienie"/.test(intake));
  ok("F8c (F2-2): oba formularze używają strażnika kontekstu kwot", intake.includes("useAmountsContextGuard(") && form.includes("useAmountsContextGuard("));
  ok("F8d (F2-4/F2-5): zapis zablokowany, dopóki okresy nie są świeże", /disabled=\{loading \|\| scopeLoading\}/.test(intake) && /disabled=\{loading \|\| scopeLoading\}/.test(form) && intake.includes("Wczytuję usługi obiektu…"));
  ok("F8e (F2-4): hook liczy pokolenie wczytania (świeżość po ponownym otwarciu)", /fetched\.gen !== gen/.test(hook));
}

// =========================================================================================================
// ANKIETA ZLECENIA 2026-11-28 (docs/ANKIETA-ZLECENIA-TEST-I-AUDYT.md, „Naprawy”) — backend
//  A1  liczby z formularza: „1,5” / „1 234,56” jako tekst = poprawna wartość, śmieci i „1.234,56” → 400 (nic nie
//      powstaje), kamery „2,5” → 400; publiczny endpoint nie przyjmuje tekstu jako liczby;
//  A8  dane z wykazu VAT i mail do faktur zapisane u NOWEGO kontrahenta (wewnętrzny i publiczny);
//  A11 drugie zlecenie na obiekcie z niewprowadzonym poprzednim → ostrzeżenie z numerem;
//  A12 start usługi > 30 dni wstecz → ostrzeżenie; zakres dat w komunikacie po polsku;
//  A15 NIP z kartoteki bez „Użyj tego” → ostrzeżenie o nazwie płatnika z kartoteki.
// =========================================================================================================
{
  const pubBase = (label: string, extra: Record<string, unknown>) => ({
    requesterName: "Zewn", requesterPhone: "600111222", requesterEmail: "z@x.invalid",
    payerName: `${P} A1 ${label}`, payerNip: nip(), payerInvoiceEmail: "faktury@a1.invalid",
    objectName: `${P} A1 obiekt ${label}`, objectAddress: "ul. Polna 1", objectCity: "Opole", objectLocationUrl: "https://www.google.com/maps?q=50.6,17.9",
    contactPerson: "K", contactPhone: "600333444", serviceStartDate: TODAY,
    ...pubGuard(),
    ...extra,
  });
  /*
   * Formularz publiczny 2026-11-30 (decyzja D3): kwoty, umowa i dzierżawa to pola WEWNĘTRZNE — publiczny endpoint
   * je ignoruje, więc reguły parsera kwot (A1, R6) sprawdzamy teraz na formularzu wewnętrznym (`POST /orders`),
   * który je przyjmuje. Te same wejścia, te same oczekiwania.
   */
  const intA1 = (label: string, extra: Record<string, unknown>) => ({
    requesterName: "Jan", requesterPhone: "601000111", requesterEmail: "jan@x.invalid",
    payerName: `${P} A1 wewn ${label}`, payerNip: nip(), payerInvoiceEmail: "fv@a1.invalid",
    objectName: `${P} A1 wewn obiekt ${label}`, objectAddress: "ul. Polna 1", objectCity: "Opole",
    contactPerson: "K", contactPhone: "600333444", status: "new", serviceStartDate: TODAY,
    createContractor: true, createObject: true, objectInstallationType: "new",
    ...extra,
  });
  const ordersBefore = db.select({ id: schema.orders.id }).from(schema.orders).all().length;
  const bad = await FORM("POST", "/orders", intA1("abc", { monthlyAmount: "abc" }));
  ok("A1a: abonament „abc” → 400 z nazwą pola", bad.status === 400 && /Abonament/.test(bad.error ?? ""), bad);
  const badThousands = await FORM("POST", "/orders", intA1("kropka", { monthlyAmount: "1.234,56" }));
  ok("A1b: „1.234,56” (niejednoznaczne) → 400, nie 1,234", badThousands.status === 400, badThousands);
  // Parser kwot — ujednolicenie (R6): string „1.500” w kwocie to 1500 czy 1,50? → 400 z nazwą pola i obiema
  // możliwościami, zamiast cichego 1,5 zł. Liczba JSON 1.5 i „1.50” dalej przechodzą (A1e niżej, R6b).
  const ambig = await FORM("POST", "/orders", intA1("r6", { monthlyAmount: "1.500" }));
  ok("R6a: abonament „1.500” → 400 z polem i „1500 albo 1,50”",
    ambig.status === 400 && /Abonament/.test(ambig.error ?? "") && /1500 albo 1,50/.test(ambig.error ?? ""), ambig);
  const ambigRent = await FORM("POST", "/orders", intA1("r6r", { rentalAmount: "12.000" }));
  ok("R6a: dzierżawa „12.000” → 400", ambigRent.status === 400 && /Dzierżawa/.test(ambigRent.error ?? ""), ambigRent);
  const badCams = await PUB("POST", "/public/order-intake", pubBase("kamery", { cameraCount: "2,5", isCameraInstallation: true }));
  ok("A1c: publiczny — kamery „2,5” → 400 (liczba całkowita)", badCams.status === 400 && /całkowit/.test(badCams.error ?? ""), badCams);
  // R8 (retest ankiety 2026-11-28): publiczny formularz celowo odrzuca start > 30 dni wstecz — komunikat z datą
  // po polsku (dd.mm.rrrr), tym samym brzmieniem, którym front blokuje krok „Terminy”.
  const d40 = new Date(`${TODAY}T12:00:00Z`);
  d40.setUTCDate(d40.getUTCDate() - 40);
  const old40 = await PUB("POST", "/public/order-intake", pubBase("r8", { serviceStartDate: d40.toISOString().slice(0, 10) }));
  ok("R8: publiczny — start 40 dni wstecz → 400 „najwcześniej dd.mm.rrrr (maks. 30 dni wstecz)”",
    old40.status === 400 && /najwcześniej \d{2}\.\d{2}\.\d{4} \(maks\. 30 dni wstecz\)/.test(old40.error ?? "") && !/\d{4}-\d{2}-\d{2}/.test(old40.error ?? ""), old40);
  ok("A1d: po odrzuceniach nie powstało żadne zlecenie", db.select({ id: schema.orders.id }).from(schema.orders).all().length === ordersBefore);
  const goodInt = await FORM("POST", "/orders", intA1("dobre", { monthlyAmount: "1,5", rentalAmount: "1 234,56", contractLengthMonths: "36" }));
  const goodIntRow = goodInt.data?.id ? db.select().from(schema.orders).where(eq(schema.orders.id, goodInt.data.id)).get() : undefined;
  ok("A1e: „1,5” → 1.5, „1 234,56” → 1234.56 (bez zmiany rzędu wielkości)", goodInt.status === 201 && goodIntRow?.monthlyAmount === 1.5 && goodIntRow?.rentalAmount === 1234.56, { st: goodInt.status, e: goodInt.error, m: goodIntRow?.monthlyAmount, r: goodIntRow?.rentalAmount });
  const okDot = await FORM("POST", "/orders", intA1("r6ok", { monthlyAmount: "1.50", rentalAmount: 1.5 }));
  const okDotRow = okDot.data?.id ? db.select().from(schema.orders).where(eq(schema.orders.id, okDot.data.id)).get() : undefined;
  ok("R6b: „1.50” (string) i 1.5 (liczba JSON) przechodzą bez zmian", okDot.status === 201 && okDotRow?.monthlyAmount === 1.5 && okDotRow?.rentalAmount === 1.5, { st: okDot.status, e: okDot.error, m: okDotRow?.monthlyAmount, r: okDotRow?.rentalAmount });
  // Publiczny: kwoty z body (nawet śmieci) są ignorowane — zgłoszenie powstaje bez kwot (uzupełnia biuro).
  const good = await PUB(
    "POST",
    "/public/order-intake",
    pubBase("dobre", {
      monthlyAmount: "abc", rentalAmount: "1 234,56", contractLengthMonths: "36",
      contractorAddress: "ul. Wykazowa 7", contractorCity: "Opole", contractorPostalCode: "45-001", contractorEmail: "inny@a1.invalid",
    })
  );
  const goodRow = db.select().from(schema.orders).where(eq(schema.orders.orderNumber, good.data?.orderNumber ?? "")).get();
  ok("D3: publiczny — kwoty, umowa i dzierżawa z body ignorowane (201, w zleceniu puste)", good.status === 201 && goodRow?.monthlyAmount == null && goodRow?.rentalAmount == null && goodRow?.contractLengthMonths == null, { st: good.status, e: good.error, m: goodRow?.monthlyAmount, r: goodRow?.rentalAmount });
  const goodCtr = goodRow?.payerContractorId ? db.select().from(schema.contractors).where(eq(schema.contractors.id, goodRow.payerContractorId)).get() : undefined;
  ok("A8a: publiczny — nowy kontrahent z adresem z wykazu i mailem do faktur", goodCtr?.address === "ul. Wykazowa 7" && goodCtr?.postalCode === "45-001" && goodCtr?.city === "Opole" && goodCtr?.email === "faktury@a1.invalid", goodCtr);

  // Wewnętrzny (POST /orders) — A8, A12, A15.
  const intNip = nip();
  const intBody = (extra: Record<string, unknown>) => ({
    requesterName: "Jan", requesterPhone: "601000111", requesterEmail: "jan@x.invalid",
    payerName: `${P} A8 wewn`, payerNip: intNip, payerInvoiceEmail: "fv@a8.invalid",
    objectName: `${P} A8 obiekt ${Math.random()}`, objectAddress: "ul. Leśna 3", objectCity: "Gliwice",
    contactPerson: "K", contactPhone: "600333444", status: "new",
    createContractor: true, createObject: true, objectInstallationType: "new",
    ...extra,
  });
  const old = plus(-45);
  const i1 = await FORM("POST", "/orders", intBody({
    contractorAddress: "ul. Siedziby 1", contractorCity: "Gliwice", contractorPostalCode: "44-100", contractorEmail: "fv@a8.invalid",
    serviceStartDate: old, objectServices: [{ service: "kamery", startDate: old, endDate: null, cameraCount: 2 }],
  }));
  const i1Ctr = i1.data?.payerContractorId ? db.select().from(schema.contractors).where(eq(schema.contractors.id, i1.data.payerContractorId)).get() : undefined;
  ok("A8b: wewnętrzny — nowy kontrahent z adresem, kodem i mailem do faktur", i1.status === 201 && i1Ctr?.address === "ul. Siedziby 1" && i1Ctr?.postalCode === "44-100" && i1Ctr?.email === "fv@a8.invalid", { st: i1.status, e: i1.error, c: i1Ctr });
  const w1 = (i1.warnings ?? i1.data?.warnings ?? []) as string[];
  ok("A12a: start usługi 45 dni wstecz → ostrzeżenie z datą po polsku", w1.some((w) => /ponad 30 dni wstecz/.test(w) && /\d{2}\.\d{2}\.\d{4}/.test(w)), w1);
  const far = await FORM("POST", "/orders", intBody({ payerNip: nip(), serviceStartDate: "2099-01-01" }));
  ok("A12b: data spoza zakresu → 400 z zakresem po polsku (dd.mm.rrrr)", far.status === 400 && /01\.01\.2000 – \d{2}\.\d{2}\.\d{4}/.test(far.error ?? ""), far);
  const i2 = await FORM("POST", "/orders", intBody({ payerName: `${P} Inna nazwa wpisana`, serviceStartDate: TODAY }));
  const w2 = (i2.warnings ?? i2.data?.warnings ?? []) as string[];
  ok("A15: NIP z kartoteki bez „Użyj tego” → zlecenie powstaje z ostrzeżeniem o nazwie z kartoteki", i2.status === 201 && w2.some((w) => /jest już w kartotece/.test(w) && w.includes(`${P} A8 wewn`)), { st: i2.status, w: w2 });

  // A11 — dwa rozszerzenia tego samego obiektu, zanim pierwsze wprowadzono do kartoteki.
  const c11 = contractor("A11 klient");
  const o11 = object(c11.id, "A11 obiekt", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 1000 });
  const expBody = (cams: number) => ({
    requesterName: "Jan", requesterPhone: "601000111", requesterEmail: "jan@x.invalid",
    payerName: c11.name, payerNip: c11.nip, payerInvoiceEmail: "fv@a11.invalid", objectName: o11.name,
    contactPerson: "K", contactPhone: "600333444", status: "new", serviceStartDate: TODAY,
    payerContractorId: c11.id, createContractor: false, objectId: o11.id, createObject: false,
    cameraCount: cams, monthlyAmount: 1000 + cams * 50,
    objectServices: [{ service: "kamery", startDate: "2024-01-01", endDate: null, cameraCount: cams }],
  });
  const e1 = await FORM("POST", "/orders", expBody(6));
  const e1w = (e1.warnings ?? e1.data?.warnings ?? []) as string[];
  ok("A11a: pierwsze rozszerzenie — bez ostrzeżenia o niewprowadzonym", e1.status === 201 && !e1w.some((w) => /niewprowadzone/.test(w)), { st: e1.status, w: e1w });
  const e2 = await FORM("POST", "/orders", expBody(8));
  const e2w = (e2.warnings ?? e2.data?.warnings ?? []) as string[];
  ok("A11b: drugie rozszerzenie → ostrzeżenie z numerem pierwszego zlecenia", e2.status === 201 && e2w.some((w) => /niewprowadzone/.test(w) && w.includes(e1.data?.orderNumber ?? "??")), { st: e2.status, w: e2w });
}

// ---------------------------------------------------------------------------------------------------------
// Migracja 0128 (docs/ZLECENIA-WDROZENIE-SAM-MONTAZ-2026-11-30.md): D2 wdrożenie jako pole zlecenia, D4 „sam montaż,
// bez abonamentu” (A7) i R4 — blokada odpinania kontrahenta/obiektu w PUT.
// ---------------------------------------------------------------------------------------------------------
{
  const newBody = (extra: Record<string, unknown> = {}) => ({
    requesterName: "Ola", requesterPhone: "601000111", requesterEmail: "ola@x.invalid",
    payerName: `${P} D2 klient`, payerNip: nip(), payerInvoiceEmail: "fv@d2.invalid",
    objectName: `${P} D2 obiekt ${Math.random()}`, objectAddress: "ul. Leśna 3", objectCity: "Gliwice",
    contactPerson: "K", contactPhone: "600333444", status: "new", serviceStartDate: TODAY,
    createContractor: true, createObject: true, objectInstallationType: "new",
    isCameraInstallation: true, cameraCount: 6,
    objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 6 }],
    ...extra,
  });
  // D2 — kwota wdrożenia: reguła kwot jak abonament („1.500” odrzucone, „12 500,50” przyjęte).
  const amb = await FORM("POST", "/orders", newBody({ setupAmount: "1.500", monthlyAmount: 500 }));
  ok("D2a: POST /orders setupAmount „1.500” → 400 (niejednoznaczne)", amb.status === 400 && /Wdrożenie jednorazowo/.test(amb.error ?? ""), amb);
  const neg = await FORM("POST", "/orders", newBody({ setupAmount: -5, monthlyAmount: 500 }));
  ok("D2b: setupAmount ujemne → 400", neg.status === 400, neg);
  const d2 = await FORM("POST", "/orders", newBody({ setupAmount: "12 500,50", setupNote: "wg oferty VT/2026/9", monthlyAmount: 500, contractLengthMonths: 24 }));
  const d2row = d2.data?.id ? orderRow(d2.data.id) : undefined;
  ok("D2c: POST /orders — setupAmount 12500.5 + opis w kolumnach zlecenia, abonament osobno",
    d2.status === 201 && d2row?.setupAmount === 12500.5 && d2row?.setupNote === "wg oferty VT/2026/9" && d2row?.monthlyAmount === 500 && d2row?.noSubscription === false, { st: d2.status, e: d2.error, d2row });
  const d2obj = d2row?.objectId ? objRow(d2row.objectId) : undefined;
  ok("D2d: wdrożenie NIE trafia do abonamentu obiektu (ZDW = 500, nie 13000,5)", d2obj?.monthlyZdw === 500, d2obj?.monthlyZdw);
  // PUT: zmiana kwoty i wyczyszczenie (czyści też opis); GET karty zwraca pola.
  const put1 = await FORM("PUT", `/orders/${d2row!.id}`, { expectedUpdatedAt: d2row!.updatedAt, setupAmount: "800" });
  ok("D2e: PUT setupAmount „800” → 200, 800 w kolumnie", put1.status === 200 && orderRow(d2row!.id).setupAmount === 800, put1);
  const put2 = await FORM("PUT", `/orders/${d2row!.id}`, { expectedUpdatedAt: orderRow(d2row!.id).updatedAt, setupAmount: null });
  ok("D2f: PUT setupAmount null → kwota i opis wyczyszczone", put2.status === 200 && orderRow(d2row!.id).setupAmount == null && orderRow(d2row!.id).setupNote == null, orderRow(d2row!.id));
  const put3 = await FORM("PUT", `/orders/${d2row!.id}`, { expectedUpdatedAt: orderRow(d2row!.id).updatedAt, setupAmount: "2.000" });
  ok("D2g: PUT setupAmount „2.000” → 400", put3.status === 400, put3);
  const card = await FORM("GET", `/orders/${d2row!.id}`);
  ok("D2h: GET /orders/:id zwraca setupAmount/setupNote/noSubscription", card.status === 200 && "setupAmount" in (card.data ?? {}) && "noSubscription" in (card.data ?? {}), card.data);

  // D4 / A7 — „sam montaż, bez abonamentu” na nowym obiekcie: bez abonamentowego okresu „Kamery”.
  const d4 = await FORM("POST", "/orders", newBody({ noSubscription: true, setupAmount: 3000 }));
  const d4row = d4.data?.id ? orderRow(d4.data.id) : undefined;
  const d4per = d4row?.objectId ? db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, d4row.objectId)).all() : [];
  ok("D4a: „sam montaż” → zlecenie z noSubscription, bez abonamentu, wdrożenie 3000", d4.status === 201 && d4row?.noSubscription === true && d4row?.monthlyAmount == null && d4row?.setupAmount === 3000, { st: d4.status, e: d4.error, d4row });
  ok("D4b: obiekt „sam montaż” bez okresu Kamery i bez has_cameras (A7)", d4per.length === 0 && objRow(d4row!.objectId!).hasCameras === false && d4row?.objectServices == null, { d4per, os: d4row?.objectServices });
  const d4c = await FORM("POST", "/orders", newBody({ noSubscription: true, monthlyAmount: 450, contractLengthMonths: 12 }));
  const d4crow = d4c.data?.id ? orderRow(d4c.data.id) : undefined;
  ok("D4c: „bez abonamentu” + kwota ≥ 0,01 → wygrywa kwota (flaga false, okres Kamery zostaje)",
    d4c.status === 201 && d4crow?.noSubscription === false && d4crow?.monthlyAmount === 450 &&
      db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, d4crow!.objectId!)).all().some((p) => p.service === "kamery"),
    d4crow);
  const d4put = await FORM("PUT", `/orders/${d4row!.id}`, { expectedUpdatedAt: d4row!.updatedAt, monthlyAmount: 300 });
  ok("D4d: PUT abonamentu na zleceniu „sam montaż” → oznaczenie zdjęte", d4put.status === 200 && orderRow(d4row!.id).noSubscription === false && orderRow(d4row!.id).monthlyAmount === 300, orderRow(d4row!.id));
  const d4put2 = await FORM("PUT", `/orders/${d4row!.id}`, { expectedUpdatedAt: orderRow(d4row!.id).updatedAt, monthlyAmount: null, noSubscription: true });
  ok("D4e: PUT z powrotem na „sam montaż” (kwota null + flaga) → 200, flaga true", d4put2.status === 200 && orderRow(d4row!.id).noSubscription === true && orderRow(d4row!.id).monthlyAmount == null, orderRow(d4row!.id));

  // R4 — odpięcie kontrahenta/obiektu przez null → 409, nic się nie zmienia; przepięcie spójne nadal działa (L1).
  const r4 = orderRow(d2row!.id);
  const u1 = await FORM("PUT", `/orders/${r4.id}`, { expectedUpdatedAt: r4.updatedAt, payerContractorId: null });
  ok("R4a: PUT payerContractorId:null → 409 ORDER_UNLINK_FORBIDDEN, kontrahent zostaje", u1.status === 409 && u1.code === "ORDER_UNLINK_FORBIDDEN" && orderRow(r4.id).payerContractorId === r4.payerContractorId, u1);
  const u2 = await FORM("PUT", `/orders/${r4.id}`, { expectedUpdatedAt: r4.updatedAt, objectId: null });
  ok("R4b: PUT objectId:null → 409, obiekt zostaje", u2.status === 409 && u2.code === "ORDER_UNLINK_FORBIDDEN" && orderRow(r4.id).objectId === r4.objectId, u2);
  const u3 = await FORM("PUT", `/orders/${r4.id}`, { expectedUpdatedAt: r4.updatedAt, payerContractorId: null, objectId: null, notes: "x" });
  ok("R4c: PUT oba null (z inną zmianą) → 409, notatka niezapisana", u3.status === 409 && orderRow(r4.id).notes !== "x" && orderRow(r4.id).objectId === r4.objectId, u3);
  const u4 = await FORM("PUT", `/orders/${r4.id}`, { expectedUpdatedAt: r4.updatedAt, payerContractorId: r4.payerContractorId, objectId: r4.objectId, notes: "edycja dialogu" });
  ok("R4d: PUT z tymi samymi id (dialog edycji) → 200", u4.status === 200 && orderRow(r4.id).notes === "edycja dialogu", u4);
}

console.log(failures === 0 ? "\nWszystko OK" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
