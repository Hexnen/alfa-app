/**
 * Ekipa naprawcza T1 — zarzuty z testu na prawdziwej kartotece (docs/TEST-DEV-2026-11-T1.md): W1, Ś1–Ś5.
 * Każdy blok: przypadek, który padał przed zmianą, potem „legalna ścieżka nadal działa”.
 * Raport: docs/BUGHUNT-2026-11-NAPRAWY-2.md, sekcja „Ekipa T1”.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 TMPDIR=/tmp/claude-1000/ft1 \
 *     npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-t1.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __BH11T1__).
 *
 * Payload „Nowe zlecenie” odtworzony z `frontend/src/components/OrderForm.tsx` (T1-W1): na obiekcie z kartoteki
 * `objectServices` = STAN DOCELOWY = usługi obiektu (okresy z `/orders/object-services/:id`, z ich datą startu)
 * ∪ przełączniki (montaż kamer → kamery, wideo recepcja, grupa interwencyjna) ∪ dopisane chipy; kamery z liczbą
 * z pola „Ilość kamer” (puste → liczba z kartoteki). `monthlyGi`/`monthlyOfi` tylko, gdy formularz pokazuje pole.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import ordersRoutes from "../src/routes/orders.js";
import analyticsRoutes from "../src/routes/analytics.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { syncObjectServiceFlags, todayIso } from "../src/lib/object-services.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1400)}`}`);
  if (!cond) failures++;
}

const P = "__BH11T1__";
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
function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/orders", ordersRoutes);
  app.route("/api/analytics", analyticsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const res = await app.request(`/api${path}`, {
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

const SALES: PermissionMap = { "handlowy/leady": "edit", "handlowy/kontakty": "edit", "handlowy/pulpit": "edit" };
const uA = makeUser("A", SALES);
const uOff = makeUser("OFF", { orders: "edit", objects: "edit", contractors: "edit", "handlowy/leady": "edit", "handlowy/wszystkie": "edit" });
const uAdm = makeUser("ADM", {}, "admin");
const spA = db.insert(schema.salespeople).values({ firstName: "Tola", lastName: `${P}A`, userId: uA.id }).returning().get();
const A = clientFor(uA);
const OFF = clientFor(uOff);
const ADM = clientFor(uAdm);

const contractor = (label: string, extra: Partial<typeof schema.contractors.$inferInsert> = {}) =>
  db.insert(schema.contractors).values({ name: `${P} ${label}`, nip: nip(), salespersonId: spA.id, phone: "322000000", email: "b@x.invalid", ...extra }).returning().get();
function object(cid: number, label: string, periods: { service: string; cameraCount?: number }[], extra: Partial<typeof schema.objects.$inferInsert> = {}) {
  const o = db
    .insert(schema.objects)
    .values({ contractorId: cid, name: `${P} ${label}`, type: "monitoring", installationType: "new", status: "active", salespersonId: spA.id, address: "ul. X 1", city: "Katowice", ...extra })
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
const periodsOf = (id: number) => db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, id)).all();
const snapOf = (id: number) => {
  const s = orderRow(id).serviceChanges;
  return s ? JSON.parse(s) : null;
};
const person = { firstName: "Ola", lastName: "Testowa", phone: "601000111", email: "ola@x.invalid" };
const hasWarn = (r: Res, re: RegExp) => (r.warnings ?? r.data?.warnings ?? []).some((w: string) => re.test(w));

// ---------------------------------------------------------------------------------------------------------
// Payload „Nowe zlecenie” na obiekt z kartoteki — jak OrderForm.tsx po T1-W1 (handleSubmit + buildTargetPeriods).
// ---------------------------------------------------------------------------------------------------------
const REG = ["kamery", "sswin", "wideorecepcja", "wideoweryfikacja", "kd", "ofi", "gi"] as const;
type Key = (typeof REG)[number];
async function formCreatePayload(
  c: typeof schema.contractors.$inferSelect,
  o: typeof schema.objects.$inferSelect,
  opt: {
    isCameraInstallation?: boolean;
    videoReception?: boolean;
    interventionGroup?: boolean;
    added?: Key[];
    cameraCount?: number;
    monthlyAmount?: number;
    monthlyGi?: number;
    serviceStartDate?: string;
    contractLengthMonths?: number;
    notes?: string;
  } = {}
) {
  const svc = await OFF("GET", `/orders/object-services/${o.id}`);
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
  const showGi = target.includes("gi");
  return {
    requesterName: "Jan Biuro", requesterPhone: "600200300", requesterEmail: "jan@x.invalid", payerName: c.name, payerNip: c.nip, payerInvoiceEmail: "",
    payerContractorId: c.id, objectName: o.name, objectKind: "", objectAddress: o.address ?? "", objectCity: o.city ?? "", objectLocationUrl: "", objectId: o.id,
    contactPerson: "Jan Biuro", contactPhone: "600200300", contactEmail: "",
    isCameraInstallation: !!opt.isCameraInstallation, internetIncluded: false, interventionGroup: !!opt.interventionGroup, videoReception: !!opt.videoReception,
    ...(opt.cameraCount !== undefined ? { cameraCount: opt.cameraCount } : {}),
    ...(opt.monthlyAmount !== undefined ? { monthlyAmount: opt.monthlyAmount } : {}),
    ...(opt.contractLengthMonths !== undefined ? { contractLengthMonths: opt.contractLengthMonths } : {}),
    status: "new", serviceStartDate: opt.serviceStartDate ?? "", installationStartDate: "", notes: opt.notes ?? "",
    createContractor: false, createObject: false, contractorAddress: "", contractorCity: "", contractorPhone: "", contractorEmail: "", contractorContactPerson: "",
    objectServices,
    monthlyGi: showGi ? opt.monthlyGi : undefined,
    objectHasCameras: false, objectCameraCount: null, objectHasSswin: false, objectHasVideoreception: false, objectHasOfi: false,
    objectHasVideoverification: false, objectHasKd: false, objectHasGi: false, objectInstallationType: "new",
  };
}
/** Payload PUT jak OrderForm przy edycji (bez ruszania zakresu: `order.objectServices ?? derived`). */
function formEditPayload(ord: typeof schema.orders.$inferSelect, extra: Record<string, unknown> = {}) {
  const start = (ord.serviceStartDate || "").trim() || TODAY;
  const derived = [
    ...(ord.isCameraInstallation ? [{ service: "kamery", startDate: start, endDate: null, cameraCount: ord.cameraCount ?? null }] : []),
    ...(ord.videoReception ? [{ service: "wideorecepcja", startDate: start, endDate: null }] : []),
  ];
  const per = ord.objectServices as unknown[] | null;
  return {
    requesterName: ord.requesterName, requesterPhone: ord.requesterPhone, requesterEmail: ord.requesterEmail, payerContractorId: ord.payerContractorId, objectId: ord.objectId,
    objectName: ord.objectName, contactPerson: ord.contactPerson, contactPhone: ord.contactPhone, isCameraInstallation: ord.isCameraInstallation,
    interventionGroup: ord.interventionGroup, videoReception: ord.videoReception, cameraCount: ord.cameraCount ?? undefined,
    monthlyAmount: ord.monthlyAmount ?? undefined, rentalAmount: ord.rentalAmount ?? undefined, contractLengthMonths: ord.contractLengthMonths ?? undefined,
    serviceStartDate: ord.serviceStartDate ?? "", objectServices: per ?? derived, notes: ord.notes ?? "", status: ord.status, expectedUpdatedAt: ord.updatedAt, ...extra,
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
const mailText = async (id: number) => {
  const m = await OFF("GET", `/orders/${id}/mail-preview`);
  return JSON.stringify(m.data ?? m);
};

// ============================================================================
// W1 — dopisanie usługi zleceniem do obiektu z kartoteki
// ============================================================================
{
  // O3: obiekt bez kamer (SSWiN, 260 zł) → montaż 3 kamer, 500 zł.
  const c = contractor("W1a");
  const o = object(c.id, "W1a bez kamer", [{ service: "sswin" }], { monthlyZdw: 260 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { isCameraInstallation: true, cameraCount: 3, monthlyAmount: 500 }));
  const sn = z.status === 201 ? snapOf(z.data.id) : null;
  ok("W1a: obiekt bez kamer + „montaż kamer” 3 → migawka ma „Kamery — nowa (3)”, będzie: kamery 3, ZDW 500",
    z.status === 201 && !!sn && sn.after.services.includes("kamery") && sn.after.cameraCount === 3 && sn.labels.includes("Kamery — nowa (3)") && sn.after.monthlyZdw === 500,
    { st: z.status, err: z.error, labels: sn?.labels, after: sn?.after });
  const mail = z.status === 201 ? await mailText(z.data.id) : "";
  ok("W1a-mail: mail wymienia kamery (3 szt.)", /Kamery 3 szt\./.test(mail), mail.slice(0, 400));
  const ap = z.status === 201 ? await applyAll(z.data.id) : ({ status: 0 } as Res);
  const ob = objRow(o.id);
  const kp = periodsOf(o.id).filter((p) => p.service === "kamery");
  ok("W1a-apply: „Wprowadź” zakłada okres kamer 3 szt., obiekt 3 kamery i ZDW 500 (SSWiN zostaje)",
    ap.status === 200 && kp.length === 1 && kp[0].cameraCount === 3 && ob.cameraCount === 3 && ob.monthlyZdw === 500 && ob.hasSswin === true,
    { ap: [ap.status, ap.error], kp, cams: ob.cameraCount, zdw: ob.monthlyZdw });
  // Edycja 3 → 4 kamery po wprowadzeniu → korekta „Kamery 3 → 4”.
  const put = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { cameraCount: 4 }));
  const sn2 = snapOf(z.data?.id);
  ok("W1a-edit: zlecenie 3 → 4 kamery → korekta do wprowadzenia „Kamery 3 → 4 (+1)”",
    put.status === 200 && !orderRow(z.data.id).appliedAt && (sn2?.correction?.labels ?? []).includes("Kamery 3 → 4 (+1)"), { st: put.status, w: put.warnings, corr: sn2?.correction?.labels });

  // Stary kształt payloadu (pusty zakres + przełącznik) — ADV-L1/L2: bez dopisywania, ale z ostrzeżeniem zamiast ciszy.
  const o2 = object(c.id, "W1a2 bez kamer", [{ service: "sswin" }], { monthlyZdw: 260 });
  const z2 = await OFF("POST", "/orders", {
    requesterName: "Jan", requesterPhone: "600200300", requesterEmail: "j@x.invalid", payerContractorId: c.id, objectId: o2.id, objectName: o2.name,
    contactPerson: "Jan", contactPhone: "600200300", isCameraInstallation: true, cameraCount: 3, monthlyAmount: 500, objectServices: [],
  });
  ok("W1a-api: pusty zakres + „montaż kamer” na obiekcie bez kamer → warnings „nie ma zakresu usług”, zlecenie nie udaje kamer",
    z2.status === 201 && hasWarn(z2, /Zaznaczono „Kamery”.*nie ma zakresu usług/) && !(snapOf(z2.data.id)?.after?.services ?? []).includes("kamery"),
    { st: z2.status, w: z2.data?.warnings, labels: snapOf(z2.data?.id)?.labels });
}
{
  // O4: sama OFI 30 640 → + GI, łącznie 31 640 (bez kwoty „w tym GI”) — przyrost do linii GI, nie OFI.
  const c = contractor("W1b");
  const o = object(c.id, "W1b sama OFI", [{ service: "ofi" }], { monthlyOfi: 30640 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { interventionGroup: true, monthlyAmount: 31640 }));
  const sn = z.status === 201 ? snapOf(z.data.id) : null;
  ok("W1b: OFI + GI 31 640 → będzie: GI 1000, OFI 30 640 (przyrost w linii GI)",
    !!sn && sn.after.services.includes("gi") && sn.after.monthlyGi === 1000 && sn.after.monthlyOfi === 30640 && sn.labels.includes("Grupa interwencyjna — nowa"),
    { st: z.status, err: z.error, labels: sn?.labels, after: sn?.after });
  const mail = z.status === 201 ? await mailText(z.data.id) : "";
  ok("W1b-mail: mail wymienia grupę interwencyjną", /Grupa interwencyjna/.test(mail), mail.slice(0, 300));
  const ap = z.status === 201 ? await applyAll(z.data.id) : ({ status: 0 } as Res);
  const ob = objRow(o.id);
  ok("W1b-apply: okres GI w kartotece, GI 1000, OFI 30 640, flaga hasGi",
    ap.status === 200 && periodsOf(o.id).some((p) => p.service === "gi") && ob.monthlyGi === 1000 && ob.monthlyOfi === 30640 && ob.hasGi === true,
    { ap: [ap.status, ap.error], gi: ob.monthlyGi, ofi: ob.monthlyOfi });

  // GI obok rozbudowy kamer z kwotą „w tym GI” podaną osobno → właściwe linie.
  const o2 = object(c.id, "W1b2 kamery", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 1000 });
  const z2 = await OFF("POST", "/orders", await formCreatePayload(c, o2, { interventionGroup: true, cameraCount: 6, monthlyAmount: 1500, monthlyGi: 300 }));
  const s2 = z2.status === 201 ? snapOf(z2.data.id) : null;
  ok("W1b2: kamery 4 → 6 + GI z kwotą „w tym GI” 300, łącznie 1500 → ZDW 1200, GI 300, bez ostrzeżenia o linii",
    !!s2 && s2.after.monthlyZdw === 1200 && s2.after.monthlyGi === 300 && s2.after.cameraCount === 6 && !hasWarn(z2, /kwoty „w tym GI”/),
    { st: z2.status, err: z2.error, after: s2?.after, w: z2.data?.warnings });
  const z3 = await OFF("POST", "/orders", await formCreatePayload(c, o2, { interventionGroup: true, cameraCount: 6, monthlyAmount: 1500 }));
  ok("W1b3: to samo bez kwoty „w tym GI” → ostrzeżenie (przyrost trafi w jedną linię)", z3.status === 201 && hasWarn(z3, /w tym GI/), z3.data?.warnings);
}
{
  // O9: wideorecepcja na obiekcie z kamerami 904 → 1104.
  const c = contractor("W1c");
  const o = object(c.id, "W1c kamery", [{ service: "kamery", cameraCount: 4 }, { service: "sswin" }], { monthlyZdw: 904 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { videoReception: true, monthlyAmount: 1104 }));
  const sn = z.status === 201 ? snapOf(z.data.id) : null;
  ok("W1c: „Wideo recepcja” → migawka „Wideorecepcja — nowa”, ZDW 1104",
    !!sn && sn.after.services.includes("wideorecepcja") && sn.labels.includes("Wideorecepcja — nowa") && sn.after.monthlyZdw === 1104, { st: z.status, labels: sn?.labels });
  const ap = z.status === 201 ? await applyAll(z.data.id) : ({ status: 0 } as Res);
  ok("W1c-apply: okres wideorecepcji w kartotece", ap.status === 200 && periodsOf(o.id).some((p) => p.service === "wideorecepcja") && objRow(o.id).hasVideoreception === true, ap.error);
}
{
  // O10: GI bez kwoty, potem kwota 430 → 700 edycją zlecenia.
  const c = contractor("W1d");
  const o = object(c.id, "W1d kamery", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 430 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { interventionGroup: true }));
  const sn = z.status === 201 ? snapOf(z.data.id) : null;
  ok("W1d: GI bez kwoty → migawka „Grupa interwencyjna — nowa” (jest co wprowadzić)", !!sn && sn.labels.includes("Grupa interwencyjna — nowa"), { st: z.status, labels: sn?.labels });
  const put = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyAmount: 700 }));
  const s2 = snapOf(z.data?.id);
  ok("W1d-edit: kwota 700 → GI 270, ZDW 430 (GI nie ginie, przyrost w linii GI)",
    put.status === 200 && !!s2 && s2.after.services.includes("gi") && s2.after.monthlyGi === 270 && s2.after.monthlyZdw === 430, { st: put.status, after: s2?.after, labels: s2?.labels });
  const mail = await mailText(z.data?.id);
  const ap = await applyAll(z.data?.id);
  ok("W1d-zgodność: mail mówi GI, apply zakłada GI z kwotą 270",
    /Grupa interwencyjna/.test(mail) && ap.status === 200 && periodsOf(o.id).some((p) => p.service === "gi") && objRow(o.id).monthlyGi === 270 && objRow(o.id).monthlyZdw === 430,
    { ap: [ap.status, ap.error], gi: objRow(o.id).monthlyGi });
}
{
  // Zlecenie serwisowe bez zmian — nadal bez różnicy (ADV-L1/L2).
  const c = contractor("W1e");
  const o = object(c.id, "W1e serwis", [{ service: "kamery", cameraCount: 4 }, { service: "sswin" }], { monthlyZdw: 400 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { notes: "wymiana kamery" }));
  ok("W1e-ok: serwis bez zmian (pełny zakres z kartoteki) → kind=zmiana, brak migawki, bez ostrzeżeń",
    z.status === 201 && orderRow(z.data.id).kind === "zmiana" && orderRow(z.data.id).serviceChanges == null && (z.data.warnings ?? []).length === 0, { st: z.status, sc: orderRow(z.data?.id)?.serviceChanges, w: z.data?.warnings });
  const put = await OFF("PUT", `/orders/${z.data.id}`, formEditPayload(orderRow(z.data.id), { notes: "druga notatka" }));
  ok("W1e-ok2: PUT samej notatki → dalej brak migawki", put.status === 200 && orderRow(z.data.id).serviceChanges == null, { st: put.status, sc: orderRow(z.data.id).serviceChanges });
  // Stary kształt (pusty zakres, bez przełączników) — też bez różnicy.
  const z2 = await OFF("POST", "/orders", {
    requesterName: "Jan", requesterPhone: "600200300", requesterEmail: "j@x.invalid", payerContractorId: c.id, objectId: o.id, objectName: o.name,
    contactPerson: "Jan", contactPhone: "600200300", isCameraInstallation: false, objectServices: [],
  });
  ok("W1e-ok3: serwis starym kształtem (pusty zakres) → brak migawki", z2.status === 201 && orderRow(z2.data.id).serviceChanges == null, orderRow(z2.data?.id)?.serviceChanges);
  // PUT przełącza samą flagę GI (klient API) → GI w zakresie i migawce.
  const put2 = await OFF("PUT", `/orders/${z2.data.id}`, formEditPayload(orderRow(z2.data.id), { interventionGroup: true }));
  const s3 = snapOf(z2.data.id);
  ok("W1f: PUT „Grupa interwencyjna: Tak” na zleceniu bez zakresu → migawka „Grupa interwencyjna — nowa”",
    put2.status === 200 && !!s3 && s3.labels.includes("Grupa interwencyjna — nowa"), { st: put2.status, err: put2.error, labels: s3?.labels });
  // Zakres jawnie bez usługi obiektu → ostrzeżenie (zlecenie usług nie zdejmuje), kartoteka po wprowadzeniu bez zmian w SSWiN.
  const p3 = await formCreatePayload(c, o, { monthlyAmount: 450 });
  p3.objectServices = p3.objectServices.filter((s) => s.service !== "sswin");
  const z3 = await OFF("POST", "/orders", p3);
  ok("W1g: jawny zakres bez SSWiN → ostrzeżenie „nie zdejmuje usług”", z3.status === 201 && hasWarn(z3, /nie zdejmuje usług.*SSWiN/), z3.data?.warnings);
}

{
  // Payload STAREGO OrderForm (przed T1: `objectServices: []` dla obiektu z kartoteki + same przełączniki) — tak
  // wysyłał dialog w teście na kartotece (O3/O4/O9). Model ADV-L1/L2 zostaje (pusty zakres = bez dopisywania usług),
  // ale biuro dostaje ostrzeżenie zamiast ciszy; nowy formularz (bloki wyżej) wysyła pełny zakres i usługa wchodzi.
  const c = contractor("W1-old");
  const oldForm = (o: typeof schema.objects.$inferSelect, extra: Record<string, unknown>) => ({
    requesterName: "Jan", requesterPhone: "600200300", requesterEmail: "j@x.invalid", payerName: c.name, payerNip: c.nip, payerContractorId: c.id,
    objectId: o.id, objectName: o.name, contactPerson: "Jan", contactPhone: "600200300", createContractor: false, createObject: false,
    isCameraInstallation: false, interventionGroup: false, videoReception: false, internetIncluded: false, objectServices: [],
    objectHasCameras: false, objectCameraCount: null, objectHasSswin: false, objectHasVideoreception: false, objectHasOfi: false, ...extra,
  });
  const cases: [string, typeof schema.objects.$inferSelect, Record<string, unknown>, RegExp][] = [
    ["O3 kamery", object(c.id, "W1-old O3", [{ service: "sswin" }], { monthlyZdw: 260 }), { isCameraInstallation: true, cameraCount: 3, monthlyAmount: 500 }, /Zaznaczono „Kamery”/],
    ["O4 GI", object(c.id, "W1-old O4", [{ service: "ofi" }], { monthlyOfi: 30640 }), { interventionGroup: true, monthlyAmount: 31640 }, /Zaznaczono „Grupa interwencyjna”/],
    ["O9 wideorecepcja", object(c.id, "W1-old O9", [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 904 }), { videoReception: true, monthlyAmount: 1104 }, /Zaznaczono „Wideorecepcja”/],
  ];
  for (const [label, o, extra, re] of cases) {
    const z = await OFF("POST", "/orders", oldForm(o, extra));
    ok(`W1-old ${label}: stary payload formularza → 201 + ostrzeżenie „${re.source}… nie ma zakresu usług”`, z.status === 201 && hasWarn(z, re) && hasWarn(z, /nie ma zakresu usług/), { st: z.status, w: z.data?.warnings });
  }
  // Ten sam obiekt bez kamer — przełącznik na obiekcie, który usługę już ma, nie ostrzega (serwis).
  const oS = object(c.id, "W1-old serwis", [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 400 });
  const zS = await OFF("POST", "/orders", oldForm(oS, { isCameraInstallation: true, notes: "wymiana" }));
  ok("W1-old-ok: „montaż kamer” na obiekcie z kamerami (serwis, stary payload) → bez ostrzeżenia i bez migawki", zS.status === 201 && !hasWarn(zS, /nie ma zakresu usług/) && orderRow(zS.data.id).serviceChanges == null, zS.data?.warnings);
}

// ============================================================================
// Ś1 — mniej kamer na zleceniu niż w kartotece: ostrzeżenie zamiast ciszy
// ============================================================================
{
  const c = contractor("S1");
  const o = object(c.id, "S1 9 kamer", [{ service: "kamery", cameraCount: 9 }], { monthlyZdw: 3250 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { isCameraInstallation: true, cameraCount: 5, monthlyAmount: 3000 }));
  const sn = z.status === 201 ? snapOf(z.data.id) : null;
  ok("Ś1a: POST 5 kamer przy 9 w kartotece → warnings „mniejsza niż w kartotece — zlecenie nie zmniejsza”, migawka trzyma 9",
    z.status === 201 && hasWarn(z, /mniejsza niż w kartotece.*nie zmniejsza liczby kamer/) && (sn == null || sn.after.cameraCount === 9),
    { st: z.status, w: z.data?.warnings, after: sn?.after });
  const z2 = await OFF("POST", "/orders", await formCreatePayload(c, o, { notes: "bez kamer" }));
  const put = await OFF("PUT", `/orders/${z2.data.id}`, formEditPayload(orderRow(z2.data.id), { cameraCount: 5, monthlyAmount: 3300 }));
  ok("Ś1b: PUT 5 kamer (niewprowadzone) → to samo ostrzeżenie", put.status === 200 && hasWarn(put, /mniejsza niż w kartotece/), put.warnings);
  const z3 = await OFF("POST", "/orders", await formCreatePayload(c, o, { isCameraInstallation: true, cameraCount: 11, monthlyAmount: 3500 }));
  ok("Ś1-ok: 11 kamer przy 9 → bez ostrzeżenia o kamerach, „Kamery 9 → 11 (+2)”",
    z3.status === 201 && !hasWarn(z3, /mniejsza niż w kartotece/) && (snapOf(z3.data.id)?.labels ?? []).includes("Kamery 9 → 11 (+2)"), { w: z3.data?.warnings, labels: snapOf(z3.data?.id)?.labels });
}

// ============================================================================
// Ś2 — zmiana z datą w przyszłości: komunikat mówi, co faktycznie się stanie
// ============================================================================
{
  const c = contractor("S2");
  const o = object(c.id, "S2 1 kamera", [{ service: "kamery", cameraCount: 1 }], { monthlyZdw: 1480 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { isCameraInstallation: true, cameraCount: 3, monthlyAmount: 1880, contractLengthMonths: 12, serviceStartDate: plus(30) }));
  const a1 = await ADM("POST", `/orders/${z.data?.id}/apply-to-object`, {});
  ok("Ś2a: 409 APPLY_BEFORE_EFFECTIVE mówi prawdę — kwoty i koniec umowy od razu, usługi i kamery jako okresy od daty zmiany",
    a1.status === 409 && a1.code === "APPLY_BEFORE_EFFECTIVE" && /od razu kwoty abonamentu i koniec umowy/.test(a1.error ?? "") && /okresy od/.test(a1.error ?? ""), a1.error);
  const a2 = await ADM("POST", `/orders/${z.data?.id}/apply-to-object`, { confirmEarly: true });
  const ob = objRow(o.id);
  const fut = periodsOf(o.id).find((p) => p.service === "kamery" && p.startDate === plus(30));
  ok("Ś2b (zachowanie zgodne z tekstem): kwota 1880 od razu, okres +2 od daty zmiany, cache kamer na dziś = 1",
    a2.status === 200 && ob.monthlyZdw === 1880 && fut?.cameraCount === 2 && ob.cameraCount === 1, { st: a2.status, zdw: ob.monthlyZdw, fut, cams: ob.cameraCount });
}

// ============================================================================
// Ś3 — KPI „Wygrane”: pulpit/kanban i lejek analityki to samo po edycji zlecenia nowego obiektu
// ============================================================================
{
  const u = makeUser("S3", SALES);
  const sp = db.insert(schema.salespeople).values({ firstName: "Kpi", lastName: `${P}S3`, userId: u.id }).returning().get();
  const S = clientFor(u);
  const lead = db
    .insert(schema.leads)
    .values({
      title: `${P} S3 nowy`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} S3 sp. z o.o.`, prospectNip: nip(),
      prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Salon samochodowy", installationType: "new",
      address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 1500, salespersonId: sp.id, createdBy: u.id,
    } as typeof schema.leads.$inferInsert)
    .returning()
    .get();
  db.insert(schema.contacts).values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@x.invalid", createdBy: u.id }).run();
  const w = await S("POST", `/leads/${lead.id}/win`, { noOffer: true, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", monthlyAmount: 1500, cameraCount: 4, contractLengthMonths: 24, objectInstallationType: "new" });
  // Rozbudowa tego handlowca (przyrost +400) — sprawdza, że reguła istniejącego obiektu się nie zmieniła.
  const c = contractor("S3 klient", { salespersonId: sp.id });
  const o = object(c.id, "S3 obiekt", [{ service: "kamery", cameraCount: 7 }], { monthlyZdw: 2850, salespersonId: sp.id });
  const l2 = await ADM("POST", "/leads", { title: `${P} S3 rozb`, contractorId: c.id, objectId: o.id, kind: "rozbudowa", services: ["kamery"], contact: person, salespersonId: sp.id });
  const w2 = await ADM("POST", `/leads/${l2.data?.id}/win`, { noOffer: true, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 9, monthlyAmount: 3250, contractLengthMonths: 24 });
  ok("Ś3-0: fikstury — wygrana nowy obiekt 1500 i rozbudowa 2850 → 3250", w.status === 201 && w2.status === 201, [w.status, w.error, w2.status, w2.error]);
  const ordNew = orderRow(w.data?.orderId);
  const put = await OFF("PUT", `/orders/${ordNew.id}`, formEditPayload(ordNew, { monthlyAmount: 1600 }));
  const st = await ADM("GET", `/leads/stats/pipeline?salespersonId=${sp.id}`);
  const bd = await ADM("GET", `/leads/board?salespersonId=${sp.id}`);
  const lj = await ADM("GET", `/analytics/lejek?salespersonId=${sp.id}`);
  const wonCol = (bd.data?.columns ?? []).find((x: { stage: string }) => x.stage === "wygrany");
  ok("Ś3a: po edycji zlecenia nowego obiektu 1500 → 1600: pulpit = kanban = lejek = 1600 + 400 = 2000",
    put.status === 200 && st.data?.won?.monthly === 2000 && wonCol?.monthly === 2000 && lj.data?.won?.monthly === 2000,
    { put: put.status, pulpit: st.data?.won, kanban: wonCol && { c: wonCol.count, m: wonCol.monthly }, lejek: lj.data?.won ?? lj.error });
}

// ============================================================================
// Ś4 — edycja warunków zlecenia, które założyło obiekt: ostrzeżenie „kartoteka nie zmieniona”
// ============================================================================
{
  const c = contractor("S4");
  const z = await OFF("POST", "/orders", {
    requesterName: "Jan", requesterPhone: "600200300", requesterEmail: "j@x.invalid", payerContractorId: c.id, createObject: true, objectName: `${P} S4 nowy`,
    objectInstallationType: "new", contactPerson: "Jan", contactPhone: "600200300", isCameraInstallation: true, cameraCount: 4, monthlyAmount: 1500,
    serviceStartDate: TODAY, objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 4 }],
  });
  const oid = z.data?.objectId as number;
  const put = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyAmount: 1600 }));
  ok("Ś4a: zlecenie „nowy obiekt” 1500 → 1600 → warnings „Kartoteka obiektu nie została zmieniona”, obiekt dalej 1500",
    put.status === 200 && hasWarn(put, /Kartoteka obiektu nie została zmieniona.*abonament/) && objRow(oid).monthlyZdw === 1500, { st: put.status, w: put.warnings, zdw: objRow(oid)?.monthlyZdw });
  const put2 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { notes: "notatka" }));
  ok("Ś4-ok: sama notatka → bez ostrzeżenia", put2.status === 200 && (put2.warnings ?? []).length === 0, put2.warnings);
}

// ============================================================================
// Ś5 — obiekt nieaktywny / kontrahent w archiwum: ostrzeżenie (nie blokada)
// ============================================================================
{
  const c = contractor("S5");
  const o = object(c.id, "S5 nieaktywny", [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 450, status: "inactive" });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { monthlyAmount: 500 }));
  ok("Ś5a: obiekt nieaktywny → 201 + warnings „nieaktywny”", z.status === 201 && hasWarn(z, /jest nieaktywny/), { st: z.status, w: z.data?.warnings });
  const cArch = contractor("S5 archiwum", { active: false });
  const o2 = object(cArch.id, "S5 obiekt archiwalnego", [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 2500 });
  const z2 = await OFF("POST", "/orders", await formCreatePayload(cArch, o2, { monthlyAmount: 2600 }));
  ok("Ś5b: kontrahent w archiwum → 201 + warnings „w archiwum”, kontrahent nadal w archiwum",
    z2.status === 201 && hasWarn(z2, /jest w archiwum/) && db.select().from(schema.contractors).where(eq(schema.contractors.id, cArch.id)).get()?.active === false,
    { st: z2.status, w: z2.data?.warnings });
  const o3 = object(c.id, "S5 aktywny", [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 450 });
  const z3 = await OFF("POST", "/orders", await formCreatePayload(c, o3, { monthlyAmount: 500 }));
  ok("Ś5-ok: aktywny obiekt i kontrahent → bez tych ostrzeżeń", z3.status === 201 && !hasWarn(z3, /nieaktywny|w archiwum/), z3.data?.warnings);
}


// ============================================================================
// Ekipa S — zarzuty S-1, S-4, S-5, S-6 z testu T3-S (docs/TEST-DEV-2026-11-T3-S.md)
// ============================================================================
{
  // S-1: PUT /orders/:id zwraca ostrzeżenia w obiekcie zlecenia (`data.warnings`), jak POST
  const c = contractor("S-1");
  const z = await OFF("POST", "/orders", {
    requesterName: "Jan", requesterPhone: "600200300", requesterEmail: "j@x.invalid", payerContractorId: c.id, createObject: true, objectName: `${P} S-1 nowy`,
    objectInstallationType: "new", contactPerson: "Jan", contactPhone: "600200300", isCameraInstallation: true, cameraCount: 4, monthlyAmount: 420,
    serviceStartDate: TODAY, objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 4 }],
  });
  const put = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyAmount: 500 }));
  ok("S-1a: PUT zlecenia „nowy obiekt” 420 → 500 → `data.warnings` ma „Kartoteka obiektu nie została zmieniona” (front czyta res.data)",
    put.status === 200 && (put.data?.warnings ?? []).some((w: string) => /Kartoteka obiektu nie została zmieniona/.test(w)), { st: put.status, dw: put.data?.warnings, w: put.warnings });
  ok("S-1a-zgodność: ostrzeżenia nadal także na górze odpowiedzi", (put.warnings ?? []).length === (put.data?.warnings ?? []).length && (put.warnings ?? []).length > 0, put.warnings);
  const put2 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { notes: "x" }));
  ok("S-1a-ok: PUT samej notatki → `data.warnings` = []", put2.status === 200 && Array.isArray(put2.data?.warnings) && put2.data.warnings.length === 0, put2.data?.warnings);
  // PATCH statusu: przywrócenie z anulowanych z zaległą zmianą → `data.warnings`
  const o = object(c.id, "S-1 kamery", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 400 });
  const z2 = await OFF("POST", "/orders", await formCreatePayload(c, o, { isCameraInstallation: true, cameraCount: 6, monthlyAmount: 600 }));
  const ap = await applyAll(z2.data?.id);
  let r = orderRow(z2.data?.id);
  const pc = await OFF("PATCH", `/orders/${r.id}/status`, { status: "cancelled", expectedUpdatedAt: r.updatedAt });
  r = orderRow(r.id);
  const pu = await OFF("PUT", `/orders/${r.id}`, formEditPayload(r, { monthlyAmount: 700 }));
  r = orderRow(r.id);
  const pn = await OFF("PATCH", `/orders/${r.id}/status`, { status: "new", expectedUpdatedAt: r.updatedAt });
  ok("S-1b: PATCH „anulowane → nowe” z zaległą zmianą → `data.warnings` „przywrócone z anulowanych — zmiana do wprowadzenia”",
    ap.status === 200 && pc.status === 200 && pu.status === 200 && pn.status === 200 && (pn.data?.warnings ?? []).some((w: string) => /przywrócone z anulowanych/.test(w)),
    { ap: ap.status, pc: pc.status, pu: [pu.status, pu.data?.warnings], pn: [pn.status, pn.error, pn.data?.warnings] });
}
{
  // S-4: kwota „w tym GI” także w EDYCJI zlecenia — podniesiona kwota nie trafia po cichu do ZDW
  const c = contractor("S-4");
  const o = object(c.id, "S-4 kamery+SSWiN", [{ service: "kamery", cameraCount: 4 }, { service: "sswin" }], { monthlyZdw: 3374 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { interventionGroup: true, monthlyAmount: 3874, monthlyGi: 500 }));
  const s0 = snapOf(z.data?.id);
  ok("S-4 fikstura: GI dopisane zleceniem — ZDW 3374, GI 500", z.status === 201 && s0?.after?.monthlyZdw === 3374 && s0?.after?.monthlyGi === 500, { st: z.status, err: z.error, after: s0?.after });
  const p1 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyAmount: 3974, monthlyGi: 600 }));
  const s1 = snapOf(z.data?.id);
  ok("S-4a: edycja 3874 → 3974 z „w tym GI” 600 → ZDW 3374 (bez zmian), GI 600",
    p1.status === 200 && s1?.after?.monthlyZdw === 3374 && s1?.after?.monthlyGi === 600,
    { st: p1.status, err: p1.error, after: s1?.after, labels: s1?.labels });
  const p2 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyGi: 700 }));
  const s2 = snapOf(z.data?.id);
  ok("S-4b: sam podział (łącznie 3974 bez zmian, GI 600 → 700) → ZDW 3274, GI 700",
    p2.status === 200 && s2?.after?.monthlyZdw === 3274 && s2?.after?.monthlyGi === 700, { st: p2.status, err: p2.error, after: s2?.after });
  const p3 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyAmount: 4074, monthlyGi: 700 }));
  const s3 = snapOf(z.data?.id);
  ok("S-4-ok: kwota 4074 z GI bez zmian (700) → ZDW 3374, GI 700", p3.status === 200 && s3?.after?.monthlyZdw === 3374 && s3?.after?.monthlyGi === 700, { st: p3.status, after: s3?.after });
  const p4 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyGi: 5000 }));
  ok("S-4c: GI większe niż łączny abonament → 400, migawka bez zmian", p4.status === 400 && snapOf(z.data?.id)?.after?.monthlyGi === 700, { st: p4.status, err: p4.error });
  const p5 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { notes: "notatka", monthlyGi: 700 }));
  ok("S-4-ok2: notatka z tym samym GI → migawka bez zmian (GI 700, ZDW 3374)", p5.status === 200 && snapOf(z.data?.id)?.after?.monthlyGi === 700 && snapOf(z.data?.id)?.after?.monthlyZdw === 3374, snapOf(z.data?.id)?.after);
  const ap = await applyAll(z.data?.id);
  ok("S-4d: „Wprowadź” → kartoteka ZDW 3374, GI 700", ap.status === 200 && objRow(o.id).monthlyZdw === 3374 && objRow(o.id).monthlyGi === 700, { ap: [ap.status, ap.error], zdw: objRow(o.id).monthlyZdw, gi: objRow(o.id).monthlyGi });
  const p6 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyGi: 800 }));
  const s6 = snapOf(z.data?.id);
  ok("S-4e: po wprowadzeniu GI 700 → 800 (łącznie bez zmian) → do wprowadzenia, korekta ZDW 3374 → 3274 i GI 700 → 800",
    p6.status === 200 && orderRow(z.data?.id).appliedAt == null && (s6?.correction?.labels ?? []).some((l: string) => /Abonament GI 700 zł → 800 zł/.test(l)) && (s6?.correction?.labels ?? []).some((l: string) => /Abonament ZDW 3\s?374 zł → 3\s?274 zł/.test(l)),
    { st: p6.status, err: p6.error, corr: s6?.correction?.labels, w: p6.data?.warnings });
}
{
  // S-5 (backend, reguła L4 przez kształt payloadu z UI): wyczyszczona kwota wysłana jako null zdejmuje korektę
  const c = contractor("S-5");
  const o = object(c.id, "S-5 kamery", [{ service: "kamery", cameraCount: 1 }], { monthlyZdw: 7000 });
  const z = await OFF("POST", "/orders", await formCreatePayload(c, o, { notes: "serwis" }));
  const p0 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyAmount: 7493 }));
  const ap = await applyAll(z.data?.id);
  const p1 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyAmount: 7600 }));
  const corr = snapOf(z.data?.id)?.correction?.labels ?? [];
  const p2 = await OFF("PUT", `/orders/${z.data?.id}`, formEditPayload(orderRow(z.data?.id), { monthlyAmount: null }));
  ok("S-5-ok: wprowadzone 7000 → 7493, korekta „ZDW 7493 → 7600”, potem pole wyczyszczone (null jak z nowego formularza) → znów wprowadzone, bez korekty",
    p0.status === 200 && ap.status === 200 && objRow(o.id).monthlyZdw === 7493 && p1.status === 200 && corr.length > 0 && p2.status === 200 && orderRow(z.data?.id).appliedAt != null && (snapOf(z.data?.id)?.correction ?? null) === null,
    { p0: p0.status, ap: ap.status, corr, p2: [p2.status, p2.error], at: orderRow(z.data?.id).appliedAt, sc: snapOf(z.data?.id)?.correction });
}
{
  // S-6: komunikat SNAPSHOT_STALE zlecenia biura (bez szansy) nie mówi „od wygranej”; daty w oknach jako DD.MM.RRRR
  const c = contractor("S-6");
  const o = object(c.id, "S-6 dwa zlecenia", [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 500 });
  const za = await OFF("POST", "/orders", await formCreatePayload(c, o, { isCameraInstallation: true, cameraCount: 3, monthlyAmount: 600 }));
  const zb = await OFF("POST", "/orders", await formCreatePayload(c, o, { isCameraInstallation: true, cameraCount: 4, monthlyAmount: 700 }));
  const ab = await applyAll(zb.data?.id);
  const aa = await ADM("POST", `/orders/${za.data?.id}/apply-to-object`, {});
  ok("S-6a: „Wprowadź” starszego zlecenia biura po innym → 409 SNAPSHOT_STALE „od przyjęcia zlecenia”, bez „od wygranej”",
    ab.status === 200 && aa.status === 409 && aa.code === "SNAPSHOT_STALE" && /od przyjęcia zlecenia/.test(aa.error ?? "") && !/od wygranej/.test(aa.error ?? ""), [ab.status, aa.status, aa.code, aa.error]);
  const pl = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
  const o2 = object(c.id, "S-6 przyszłość", [{ service: "kamery", cameraCount: 1 }], { monthlyZdw: 1000, expectedEndDate: "2027-01-31" });
  const zf = await OFF("POST", "/orders", await formCreatePayload(c, o2, { isCameraInstallation: true, cameraCount: 2, monthlyAmount: 1200, contractLengthMonths: 12, serviceStartDate: plus(20) }));
  const af = await ADM("POST", `/orders/${zf.data?.id}/apply-to-object`, {});
  const lab = (snapOf(zf.data?.id)?.labels ?? []) as string[];
  ok("S-6b: 409 APPLY_BEFORE_EFFECTIVE — data w tekście DD.MM.RRRR; etykieta „Koniec umowy 31.01.2027 → DD.MM.RRRR”",
    af.status === 409 && (af.error ?? "").includes(`od ${pl(plus(20))}`) && !/\d{4}-\d{2}-\d{2}/.test(af.error ?? "") && lab.some((l) => /^Koniec umowy 31\.01\.2027 → \d{2}\.\d{2}\.\d{4}$/.test(l)),
    { st: af.status, err: af.error, lab });
}

console.log(failures ? `\n${failures} FAIL` : "\nWSZYSTKO OK");
process.exit(failures ? 1 : 0);
