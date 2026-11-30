/**
 * Bughunt 2026-11 — Ekipa L: zarzuty łowcy L (docs/BUGHUNT-2026-11-L.md, L1…L14). Każdy blok:
 * najpierw przypadek, który padał przed zmianą, potem „legalna ścieżka nadal działa”.
 * Raport: docs/BUGHUNT-2026-11-NAPRAWY-2.md, sekcja „Ekipa L”.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 TMPDIR=/tmp/claude-1000/fl \
 *     npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-l.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __BH11L__).
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import ordersRoutes from "../src/routes/orders.js";
import offersRoutes from "../src/routes/offers.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import calendarRoutes from "../src/routes/calendar.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { syncObjectServiceFlags, todayIso } from "../src/lib/object-services.js";
import { contractEndDate } from "../src/lib/term-limits.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1400)}`}`);
  if (!cond) failures++;
}

const P = "__BH11L__";
const TODAY = todayIso();

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; [k: string]: any };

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
  app.route("/api/leads", leadProjectsRoutes);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/orders", ordersRoutes);
  app.route("/api/offers", offersRoutes);
  app.route("/api/monitoring", monitoringRoutes);
  app.route("/api/calendar", calendarRoutes);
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
const uT = makeUser("T", { "technical/projekty": "edit", "technical/kalendarz": "edit" });
const uOff = makeUser("OFF", { orders: "edit", objects: "edit", contractors: "edit", "handlowy/leady": "edit", "handlowy/wszystkie": "edit" });
const uAdm = makeUser("ADM", {}, "admin");
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${P}A`, userId: uA.id }).returning().get();
const A = clientFor(uA);
const T = clientFor(uT);
const OFF = clientFor(uOff);
const ADM = clientFor(uAdm);

const contractor = (label: string) =>
  db.insert(schema.contractors).values({ name: `${P} ${label}`, nip: nip(), salespersonId: spA.id, phone: "322000000", email: "b@x.invalid" }).returning().get();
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
const leadRow = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const orderRow = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get()!;
const eventRow = (id: number) => db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, id)).get();
const requestRow = (id: number) => db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, id)).get();
const periodsOf = (id: number) => db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, id)).all();
const snapOf = (id: number) => {
  const s = orderRow(id).serviceChanges;
  return s ? JSON.parse(s) : null;
};
const person = { firstName: "Ola", lastName: "Testowa", phone: "601000111", email: "ola@x.invalid" };
const winBase = { serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid" };

/** Osobny handlowiec na blok — limit próśb o projekt na autora (D4-5) to 10 na dobę. */
function sales(tag: string) {
  const u = makeUser(tag, SALES);
  const sp = db.insert(schema.salespeople).values({ firstName: tag, lastName: `${P}${tag}`, userId: u.id }).returning().get();
  return { C: clientFor(u), sp, u };
}
let cur = { sp: spA, u: uA };
function readyLead(label: string, extra: Partial<typeof schema.leads.$inferInsert> = {}) {
  const lead = db
    .insert(schema.leads)
    .values({
      title: `${P} ${label}`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} ${label} sp. z o.o.`, prospectNip: nip(),
      prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Salon samochodowy", installationType: "new",
      address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 777, salespersonId: cur.sp.id, createdBy: cur.u.id, ...extra,
    } as typeof schema.leads.$inferInsert)
    .returning()
    .get();
  db.insert(schema.contacts).values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@x.invalid", createdBy: cur.u.id }).run();
  return lead;
}
/** Pełny payload jak OrderForm (z wiersza zlecenia). */
function fullOrderPayload(ord: typeof schema.orders.$inferSelect, extra: Record<string, unknown> = {}) {
  return {
    requesterName: ord.requesterName, requesterPhone: ord.requesterPhone, requesterEmail: ord.requesterEmail, payerContractorId: ord.payerContractorId, objectId: ord.objectId,
    objectName: ord.objectName, contactPerson: ord.contactPerson, contactPhone: ord.contactPhone, isCameraInstallation: ord.isCameraInstallation, cameraCount: ord.cameraCount,
    monthlyAmount: ord.monthlyAmount, rentalAmount: ord.rentalAmount, contractLengthMonths: ord.contractLengthMonths, serviceStartDate: ord.serviceStartDate,
    objectServices: typeof ord.objectServices === "string" ? JSON.parse(ord.objectServices) : (ord.objectServices ?? []), notes: ord.notes, expectedUpdatedAt: ord.updatedAt, ...extra,
  };
}
/** Rozbudowa 8 → 12 kamer, ZDW 4000 → 4400, 24 mies. (wygrana biura bez oferty). */
async function rozbudowa(label: string, extraWin: Record<string, unknown> = {}) {
  const c = contractor(`${label}`);
  const o = object(c.id, `${label} obiekt`, [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 4000, expectedEndDate: "2027-06-30" });
  const l = await OFF("POST", "/leads", { title: `${P} ${label}`, contractorId: c.id, objectId: o.id, kind: "rozbudowa", services: ["kamery"], contact: person, salespersonId: spA.id });
  const w = await ADM("POST", `/leads/${l.data?.id}/win`, { noOffer: true, ...winBase, cameraCount: 12, monthlyAmount: 4400, contractLengthMonths: 24, ...extraWin });
  if (w.status !== 201) console.log("FIXTURE", label, l.status, l.error, w.status, w.error, w.code);
  return { c, o, leadId: l.data?.id as number, orderId: w.data?.orderId as number };
}
const officeOrder = (cid: number, o: typeof schema.objects.$inferSelect, extra: Record<string, unknown> = {}) => ({
  requesterName: "Jan Biuro", requesterPhone: "600200300", requesterEmail: "jan@x.invalid", payerContractorId: cid, objectId: o.id, objectName: o.name,
  contactPerson: "Jan Biuro", contactPhone: "600200300", isCameraInstallation: false, serviceStartDate: TODAY, objectServices: [], ...extra,
});
const evBody = (id: number, patch: Record<string, unknown> = {}) => {
  const e = eventRow(id)!;
  return { department: "technical", type: e.type, title: e.title, startAt: e.startAt, endAt: e.endAt, allDay: !!e.allDay, status: e.status, description: e.description, location: e.location, objectId: e.objectId, technicianIds: [], ...patch };
};
const openTasks = (leadId: number) =>
  db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.leadId, leadId)).all()
    .filter((r) => r.eventId != null)
    .map((r) => eventRow(r.eventId!))
    .filter((e) => e && !e.deletedAt && e.status !== "cancelled" && e.status !== "done").length;

// ============================================================================
// L1 — płatnik = właściciel obiektu także w PUT /orders i przy „Wprowadź do kartoteki”
// ============================================================================
{
  const cA = contractor("L1 płatnik A");
  const cB = contractor("L1 właściciel B");
  const oA = object(cA.id, "L1 obiekt A", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
  const oA2 = object(cA.id, "L1 obiekt A2", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
  const oB = object(cB.id, "L1 obiekt B", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 900 });
  const body = officeOrder(cA.id, oA, { isCameraInstallation: true, cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24 });
  const z = await OFF("POST", "/orders", body);
  const ord = orderRow(z.data.id);
  const putObj = await OFF("PUT", `/orders/${ord.id}`, fullOrderPayload(ord, { objectId: oB.id, objectName: oB.name }));
  ok("L1a: PUT objectId → obiekt cudzego kontrahenta → 400 ORDER_PAYER_NOT_OWNER", putObj.status === 400 && putObj.code === "ORDER_PAYER_NOT_OWNER" && orderRow(ord.id).objectId === oA.id, putObj);
  const putPayer = await OFF("PUT", `/orders/${ord.id}`, fullOrderPayload(orderRow(ord.id), { payerContractorId: cB.id, payerName: cB.name, payerNip: cB.nip }));
  ok("L1b: PUT payerContractorId ≠ właściciel obiektu → 400 ORDER_PAYER_NOT_OWNER", putPayer.status === 400 && putPayer.code === "ORDER_PAYER_NOT_OWNER" && orderRow(ord.id).payerContractorId === cA.id, putPayer);
  // Obrona w głąb: rozjazd zapisany poza trasą (stare dane, ręczny SQL) — apply odmawia, także po potwierdzeniu.
  const z2 = await OFF("POST", "/orders", body);
  db.update(schema.orders).set({ objectId: oB.id }).where(eq(schema.orders.id, z2.data.id)).run();
  const a1 = await ADM("POST", `/orders/${z2.data.id}/apply-to-object`, {});
  const a2 = await ADM("POST", `/orders/${z2.data.id}/apply-to-object`, { confirmCurrent: true, confirmReductions: true, confirmEarly: true, stateToken: a1.stateToken });
  ok("L1c: apply zlecenia płatnika A na obiekt B → 409 ORDER_PAYER_NOT_OWNER (także z potwierdzeniem), obiekt B nietknięty",
    a1.status === 409 && a1.code === "ORDER_PAYER_NOT_OWNER" && a2.status === 409 && a2.code === "ORDER_PAYER_NOT_OWNER" && objRow(oB.id).monthlyZdw === 900 && objRow(oB.id).cameraCount === 8 && !orderRow(z2.data.id).appliedAt,
    { a1: [a1.status, a1.code], a2: [a2.status, a2.code], zdw: objRow(oB.id).monthlyZdw });
  // Legalnie: inny obiekt tego samego płatnika; zmiana płatnika i obiektu razem (spójnie).
  const put3 = await OFF("PUT", `/orders/${ord.id}`, fullOrderPayload(orderRow(ord.id), { objectId: oA2.id, objectName: oA2.name }));
  ok("L1-ok1: PUT objectId → inny obiekt tego samego płatnika → 200", put3.status === 200 && orderRow(ord.id).objectId === oA2.id, put3);
  const put4 = await OFF("PUT", `/orders/${ord.id}`, fullOrderPayload(orderRow(ord.id), { objectId: oB.id, objectName: oB.name, payerContractorId: cB.id, payerName: cB.name, payerNip: cB.nip }));
  ok("L1-ok2: PUT płatnik B + obiekt B razem → 200", put4.status === 200 && orderRow(ord.id).payerContractorId === cB.id && orderRow(ord.id).objectId === oB.id, put4);
  const put5 = await OFF("PUT", `/orders/${ord.id}`, fullOrderPayload(orderRow(ord.id), { notes: "tylko notatka" }));
  ok("L1-ok3: PUT samej notatki → 200", put5.status === 200, put5);
  const z3 = await OFF("POST", "/orders", body);
  const a3 = await ADM("POST", `/orders/${z3.data.id}/apply-to-object`, {});
  ok("L1-ok4: apply zlecenia płatnika = właściciel → 200", a3.status === 200 && objRow(oA.id).cameraCount === 12, a3);
}

// ============================================================================
// L2 — edycja warunków po „Wprowadź do kartoteki”
// ============================================================================
{
  const r = await rozbudowa("L2 po apply");
  const ap = await ADM("POST", `/orders/${r.orderId}/apply-to-object`, {});
  const appliedAt = orderRow(r.orderId).appliedAt;
  const notes = await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { notes: "poprawka telefonu" }));
  ok("L2-ok1: po wprowadzeniu PUT samej notatki → 200, zlecenie nadal wprowadzone, bez ostrzeżeń",
    ap.status === 200 && notes.status === 200 && orderRow(r.orderId).appliedAt === appliedAt && (notes.warnings ?? []).length === 0, { ap: ap.status, notes: [notes.status, notes.warnings] });
  const put = await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { monthlyAmount: 5000, cameraCount: 16 }));
  const s = snapOf(r.orderId);
  ok("L2a: zmiana warunków po wprowadzeniu → zlecenie wraca do „do wprowadzenia” z warnings[]",
    put.status === 200 && orderRow(r.orderId).appliedAt == null && Array.isArray(put.warnings) && put.warnings.some((w: string) => /wprowadzone/.test(w)),
    { st: put.status, err: put.error, warnings: put.warnings, appliedAt: orderRow(r.orderId).appliedAt });
  // ADV-L3/L4 (ekipa L2): „było” migawki zostaje pierwotne (8 kamer, 4000 — KPI wygranej), a różnicę do ponownego
  // wprowadzenia niesie `correction`, liczona od OSTATNIO WPROWADZONYCH warunków (12 → 16, 4400 → 5000).
  ok("L2b: korekta od ostatnio wprowadzonych warunków (12 → 16 kamer, ZDW 4400 → 5000), „było” pierwotne",
    s?.correction?.before?.cameraCount === 12 && s?.correction?.after?.cameraCount === 16 && s?.correction?.before?.monthlyZdw === 4400 && s?.correction?.after?.monthlyZdw === 5000 &&
      s?.before?.cameraCount === 8 && s?.before?.monthlyZdw === 4000 && s?.after?.cameraCount === 16, s);
  const ap2 = await ADM("POST", `/orders/${r.orderId}/apply-to-object`, {});
  const camSum = periodsOf(r.o.id).filter((p) => p.service === "kamery").reduce((a, p) => a + (p.cameraCount ?? 0), 0);
  ok("L2c: ponowne „Wprowadź” → kartoteka = zlecenie (16 kamer, 5000 zł), okresy bez podwojenia",
    ap2.status === 200 && objRow(r.o.id).cameraCount === 16 && objRow(r.o.id).monthlyZdw === 5000 && camSum === 16, { ap2: [ap2.status, ap2.error, ap2.code], cam: objRow(r.o.id).cameraCount, zdw: objRow(r.o.id).monthlyZdw, camSum });
}

// ============================================================================
// L3 — zlecenie biura na istniejący obiekt przyjęte bez zmian, potem edycja
// ============================================================================
{
  const c = contractor("L3 pusty");
  const o = object(c.id, "L3 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
  const z = await OFF("POST", "/orders", officeOrder(c.id, o));
  const ord = orderRow(z.data.id);
  ok("L3a: przyjęcie bez zmian na istniejący obiekt → kind=zmiana (bez migawki)", z.status === 201 && ord.kind === "zmiana" && ord.serviceChanges == null, { st: z.status, kind: ord.kind });
  const put = await OFF("PUT", `/orders/${ord.id}`, fullOrderPayload(ord, { monthlyAmount: 700, cameraCount: 12, contractLengthMonths: 24 }));
  const s = snapOf(ord.id);
  ok("L3b: edycja dopisująca zmiany → migawka „było → będzie”", put.status === 200 && s && !s.empty && s.after.cameraCount === 12 && s.after.monthlyZdw === 700, { st: put.status, s });
  const ap = await ADM("POST", `/orders/${ord.id}/apply-to-object`, {});
  ok("L3c: zmiany dają się wprowadzić (12 kamer, ZDW 700)", ap.status === 200 && objRow(o.id).cameraCount === 12 && objRow(o.id).monthlyZdw === 700, { ap: [ap.status, ap.error] });
  // Legalnie: zlecenie zakładające nowy obiekt = nowy_obiekt (koniec niejednoznacznego NULL).
  const nz = await OFF("POST", "/orders", {
    requesterName: "Jan Biuro", requesterPhone: "600200300", requesterEmail: "jan@x.invalid", payerContractorId: c.id, createObject: true,
    objectName: `${P} L3 nowy obiekt`, objectAddress: "ul. Nowa 1", objectCity: "Katowice", objectInstallationType: "new", contactPerson: "Jan", contactPhone: "600200300",
    isCameraInstallation: true, cameraCount: 4, monthlyAmount: 300, contractLengthMonths: 24, serviceStartDate: TODAY, objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 4 }],
  });
  ok("L3-ok: zlecenie z nowym obiektem → kind=nowy_obiekt, bez migawki", nz.status === 201 && orderRow(nz.data.id).kind === "nowy_obiekt" && orderRow(nz.data.id).serviceChanges == null, { st: nz.status, err: nz.error, kind: nz.data && orderRow(nz.data.id).kind });
}

// ============================================================================
// L4 — powrót kwoty usuwa też pochodne przedłużenie umowy
// ============================================================================
{
  const r = await rozbudowa("L4 powrót");
  const put = await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { monthlyAmount: 4000 }));
  const s = snapOf(r.orderId);
  ok("L4a: kwota 4400 → 4000 (jak przed) → migawka bez zmiany końca umowy",
    put.status === 200 && s?.after?.expectedEndDate === "2027-06-30" && !(s?.labels ?? []).some((l: string) => /Koniec umowy/.test(l)), s?.labels);
  const ap = await ADM("POST", `/orders/${r.orderId}/apply-to-object`, {});
  ok("L4b: apply nie przedłuża umowy (koniec 2027-06-30), kamery 12", ap.status === 200 && objRow(r.o.id).expectedEndDate === "2027-06-30" && objRow(r.o.id).cameraCount === 12, { ap: [ap.status, ap.error], end: objRow(r.o.id).expectedEndDate });
  // ADV2B-3 nadal: ręczny koniec umowy z arkusza przy faktycznej zmianie abonamentu zostaje.
  const r2 = await rozbudowa("L4 ręczny", { changes: { expectedEndDate: "2029-06-30", monthlyRental: 50 } });
  const put2 = await OFF("PUT", `/orders/${r2.orderId}`, fullOrderPayload(orderRow(r2.orderId), { monthlyAmount: 4600 }));
  const s2 = snapOf(r2.orderId);
  ok("L4-ok1: ręczny koniec 2029-06-30 + zmiana abonamentu → koniec zostaje, dzierżawa 50", put2.status === 200 && s2?.after?.expectedEndDate === "2029-06-30" && s2?.after?.monthlyRental === 50 && s2?.after?.monthlyZdw === 4600, s2?.after);
  const r3 = await rozbudowa("L4 wyliczony");
  const put3 = await OFF("PUT", `/orders/${r3.orderId}`, fullOrderPayload(orderRow(r3.orderId), { monthlyAmount: 4500 }));
  const s3 = snapOf(r3.orderId);
  ok("L4-ok2: zmiana abonamentu 4400 → 4500 → koniec umowy wyliczony (start + 24)", put3.status === 200 && s3?.after?.expectedEndDate === contractEndDate(s3?.effectiveDate, 24), s3?.after);
  // Sekwencja: zmiana → powrót → znów zmiana (reguła po każdej sekwencji).
  const r4 = await rozbudowa("L4 sekwencja");
  await OFF("PUT", `/orders/${r4.orderId}`, fullOrderPayload(orderRow(r4.orderId), { monthlyAmount: 4000 }));
  await OFF("PUT", `/orders/${r4.orderId}`, fullOrderPayload(orderRow(r4.orderId), { cameraCount: 14 }));
  const s4 = snapOf(r4.orderId);
  ok("L4c: powrót kwoty, potem zmiana kamer → koniec umowy nadal bez zmian", s4?.after?.expectedEndDate === "2027-06-30" && s4?.after?.cameraCount === 14, s4?.labels);
}

// ============================================================================
// L5 — przywrócenie / odanulowanie zadania technika
// ============================================================================
{
  const S = sales("L5b"); cur = S; const A = S.C;
  const l = readyLead("L5 B");
  const rq = await A("POST", `/leads/${l.id}/project-request`, {});
  const rid = rq.data.request.id as number;
  const ev = requestRow(rid)!.eventId!;
  const d = await T("DELETE", `/calendar/events/${ev}`);
  const rs = await T("POST", `/calendar/events/${ev}/restore`, {});
  ok("L5a: usuń → przywróć zadanie → prośba znów pending", d.status === 200 && rs.status === 200 && requestRow(rid)?.status === "pending" && !eventRow(ev)?.deletedAt, { d: d.status, rs: [rs.status, rs.error], req: requestRow(rid)?.status });
  const lst = await T("GET", "/monitoring/lead-requests");
  ok("L5b: prośba wraca na listę technika", (lst.data?.items ?? lst.data ?? []).some?.((i: any) => i.id === rid && i.status === "pending"), lst.data);
  const rq2 = await A("POST", `/leads/${l.id}/project-request`, {});
  ok("L5c: druga prośba → 409 REQUEST_PENDING (jedno otwarte zadanie)", rq2.status === 409 && rq2.code === "REQUEST_PENDING" && openTasks(l.id) === 1, { rq2: [rq2.status, rq2.code], open: openTasks(l.id) });
  const pj = await T("POST", `/monitoring/lead-requests/${rid}/project`, { name: `${P} Projekt L5` });
  ok("L5d: technik robi projekt z przywróconego zadania → 200", pj.status === 200 || pj.status === 201, pj);
}
{
  const S = sales("L5c"); cur = S; const A = S.C;
  const l = readyLead("L5 C");
  const rq = await A("POST", `/leads/${l.id}/project-request`, {});
  const rid = rq.data.request.id as number;
  const ev = requestRow(rid)!.eventId!;
  await T("PUT", `/calendar/events/${ev}`, evBody(ev, { status: "cancelled" }));
  await A("GET", `/leads/${l.id}/projects`);
  const mid = requestRow(rid)?.status;
  const un = await T("PUT", `/calendar/events/${ev}`, evBody(ev, { status: "planned" }));
  await A("GET", `/leads/${l.id}/projects`);
  ok("L5e: anuluj → GET → cofnij anulowanie → prośba pending, zadanie planned", mid === "cancelled" && un.status === 200 && requestRow(rid)?.status === "pending" && eventRow(ev)?.status === "planned", { mid, un: [un.status, un.error], req: requestRow(rid)?.status });
}
{
  const S = sales("L5d"); cur = S; const A = S.C;
  const l = readyLead("L5 dwie");
  const rq = await A("POST", `/leads/${l.id}/project-request`, {});
  const ev = requestRow(rq.data.request.id)!.eventId!;
  await T("DELETE", `/calendar/events/${ev}`);
  const rq2 = await A("POST", `/leads/${l.id}/project-request`, {});
  const rs = await T("POST", `/calendar/events/${ev}/restore`, {});
  ok("L5f: nowa prośba po usunięciu, potem przywrócenie starego zadania → 409, jedno otwarte zadanie",
    rq2.status === 201 && rs.status === 409 && !!eventRow(ev)?.deletedAt && openTasks(l.id) === 1, { rq2: rq2.status, rs: [rs.status, rs.error], open: openTasks(l.id) });
  const S2 = sales("L5g"); cur = S2; const A2 = S2.C;
  // Wycofana przez handlowca → odanulowanie zadania nie otwiera drugiego wątku po cichu.
  const l2 = readyLead("L5 wycofana");
  const rq3 = await A2("POST", `/leads/${l2.id}/project-request`, {});
  const ev3 = requestRow(rq3.data.request.id)!.eventId!;
  await A2("DELETE", `/leads/${l2.id}/project-request`);
  const un3 = await T("PUT", `/calendar/events/${ev3}`, evBody(ev3, { status: "planned" }));
  ok("L5g: prośba wycofana przez handlowca → odanulowanie zadania 409, zadanie zostaje anulowane", un3.status === 409 && eventRow(ev3)?.status === "cancelled", { un3: [un3.status, un3.error] });
  // Legalnie: zwykła edycja zadania (bez zmiany statusu) działa.
  const l3 = readyLead("L5 edycja");
  const rq4 = await A2("POST", `/leads/${l3.id}/project-request`, {});
  const ev4 = requestRow(rq4.data.request.id)!.eventId!;
  const ed = await T("PUT", `/calendar/events/${ev4}`, evBody(ev4, { location: "inna lokalizacja" }));
  ok("L5-ok: edycja otwartego zadania prośby → 200", ed.status === 200 && requestRow(rq4.data.request.id)?.status === "pending", ed);
  // Komunikat technika przy prośbie zamkniętej przez usunięcie zadania — nie „wycofana przez handlowca”.
  const l4 = readyLead("L5 komunikat");
  const rq5 = await A2("POST", `/leads/${l4.id}/project-request`, {});
  const ev5 = requestRow(rq5.data.request.id)!.eventId!;
  await T("DELETE", `/calendar/events/${ev5}`);
  const pj5 = await T("POST", `/monitoring/lead-requests/${rq5.data.request.id}/project`, { name: `${P} x` });
  ok("L5h: projekt do prośby zamkniętej usunięciem zadania → 409 z komunikatem o zadaniu", pj5.status === 409 && pj5.code === "REQUEST_CANCELLED" && !/wycofana przez handlowca/.test(pj5.error ?? "") && /zadani/.test(pj5.error ?? ""), pj5);
}

// ============================================================================
// L6 — prośba o projekt na wygranej / przegranej szansie
// ============================================================================
{
  const S = sales("L6"); cur = S; const A = S.C;
  const l = readyLead("L6 wygrana");
  const w = await A("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: 4, contractLengthMonths: 24, objectInstallationType: "new" });
  const evBefore = db.select({ n: sql<number>`count(*)` }).from(schema.calendarEvents).get()!.n;
  const pr = await A("POST", `/leads/${l.id}/project-request`, {});
  const evAfter = db.select({ n: sql<number>`count(*)` }).from(schema.calendarEvents).get()!.n;
  ok("L6a: prośba o projekt na wygranej szansie → 409 LEAD_CLOSED, bez nowego zadania", w.status === 201 && pr.status === 409 && pr.code === "LEAD_CLOSED" && evAfter === evBefore, { w: w.status, pr: [pr.status, pr.code, pr.error] });
  const lLost = readyLead("L6 przegrana");
  db.update(schema.leads).set({ stage: "przegrany", lostReason: "cena", lostAt: TODAY }).where(eq(schema.leads.id, lLost.id)).run();
  const pl = await A("POST", `/leads/${lLost.id}/project-request`, {});
  ok("L6b: prośba na przegranej → 409 LEAD_CLOSED", pl.status === 409 && pl.code === "LEAD_CLOSED", pl);
  const lOpen = readyLead("L6 otwarta");
  const po = await A("POST", `/leads/${lOpen.id}/project-request`, {});
  ok("L6-ok: prośba na otwartej szansie → 201", po.status === 201, po);
}

// ============================================================================
// L7 — zadanie zamknięte przed oznaczeniem prośby, potem ponownie otwarte
// ============================================================================
{
  const S = sales("L7"); cur = S; const A = S.C;
  const l = readyLead("L7");
  const rq = await A("POST", `/leads/${l.id}/project-request`, {});
  const rid = rq.data.request.id as number;
  const ev = requestRow(rid)!.eventId!;
  await T("PUT", `/calendar/events/${ev}`, evBody(ev, { status: "done" }));
  db.run(sql`UPDATE activity_log SET created_at = datetime('now','-1 hour') WHERE entity_type='calendar_event' AND entity_id=${ev}`);
  const pj = await T("POST", `/monitoring/lead-requests/${rid}/project`, { name: `${P} Projekt L7` });
  const p2 = await T("PUT", `/calendar/events/${ev}`, evBody(ev, { status: "planned" }));
  await A("GET", `/leads/${l.id}/projects`);
  await T("GET", "/monitoring/lead-requests");
  ok("L7a: zadanie done(−1h) → prośba done → technik otwiera → GET nie zamyka", (pj.status === 200 || pj.status === 201) && p2.status === 200 && eventRow(ev)?.status === "planned", { pj: pj.status, p2: p2.status, ev: eventRow(ev)?.status });
  // Legalnie: prośba done z nigdy niedomkniętym zadaniem → GET domyka (ADV2B-12b).
  const l2 = readyLead("L7 ok");
  const rq2 = await A("POST", `/leads/${l2.id}/project-request`, {});
  const ev2 = requestRow(rq2.data.request.id)!.eventId!;
  db.update(schema.leadProjectRequests).set({ status: "done", doneAt: new Date().toISOString() }).where(eq(schema.leadProjectRequests.id, rq2.data.request.id)).run();
  await A("GET", `/leads/${l2.id}/projects`);
  ok("L7-ok: prośba done, zadanie nigdy nie domknięte → GET domyka", eventRow(ev2)?.status === "done", eventRow(ev2)?.status);
}

cur = { sp: spA, u: uA };
// ============================================================================
// L8, L9 — kwota szansy z oferty (H1)
// ============================================================================
{
  const newLead = async (label: string, extra: Record<string, unknown> = {}) => {
    const r = await A("POST", "/leads", {
      title: `${P} ${label}`, prospectName: `${P} F ${label}`, prospectNip: nip(), prospectPhone: "600100200", prospectEmail: "f@x.invalid",
      prospectAddress: "ul. S 1", prospectPostalCode: "09-400", prospectCity: "Płock", services: ["kamery"], objectKind: "Magazyn", installationType: "new",
      address: "ul. N 5", city: "Płock", mapsUrl: "https://www.google.com/maps?q=52.5,19.7", contact: person, ...extra,
    });
    return r.data.id as number;
  };
  const sec = async (offerId: number) => {
    const r = await A("POST", `/offers/${offerId}/sections`, { category: "cctv", title: "S" });
    return r.data.sections[r.data.sections.length - 1].id as number;
  };
  const item = (offerId: number, sid: number, name: string, unitPrice: number, billing: string) =>
    A("POST", `/offers/${offerId}/items`, { sectionId: sid, source: "manual", name, qty: 1, unitPrice, billing, kind: billing === "monthly" ? "subscription" : "labour" });
  const est = (id: number) => leadRow(id).estimatedMonthly;

  // L8: wysłana 400 + nowy szkic 250 → szansa 400 (jak arkusz wygranej)
  const ld = await newLead("L8 warianty");
  const o1 = await A("POST", "/offers", { leadId: ld, notes: "w1" });
  await item(o1.data.id, await sec(o1.data.id), "Abonament", 400, "monthly");
  await A("POST", `/offers/${o1.data.id}/send`, {});
  const o2 = await A("POST", "/offers", { leadId: ld, notes: "w2 tańszy" });
  await item(o2.data.id, await sec(o2.data.id), "Abonament", 250, "monthly");
  const pre = await A("GET", `/leads/${ld}/win-prefill`);
  ok("L8a: wysłana 400 + szkic 250 → kwota szansy 400 = prefill arkusza", est(ld) === 400 && pre.data?.values?.monthlyAmount === 400, { est: est(ld), prefill: pre.data?.values?.monthlyAmount });
  const ld2 = await newLead("L8 szkic");
  const o3 = await A("POST", "/offers", { leadId: ld2, notes: "szkic" });
  await item(o3.data.id, await sec(o3.data.id), "Abonament", 250, "monthly");
  ok("L8-ok: sam szkic 250 (bez wysłanych) → kwota szansy 250", est(ld2) === 250, est(ld2));

  // L9a: kwota z POST 777 → oferta 400 → pozycja jednorazowa → wraca 777
  const la = await newLead("L9 post 777", { estimatedMonthly: 777 });
  const oa = await A("POST", "/offers", { leadId: la, notes: "x" });
  await item(oa.data.id, await sec(oa.data.id), "Abonament", 400, "monthly");
  const e1 = est(la);
  const itemId = db.select().from(schema.offerItems).where(and(eq(schema.offerItems.offerId, oa.data.id), eq(schema.offerItems.name, "Abonament"))).get()?.id;
  await A("PUT", `/offers/${oa.data.id}/items/${itemId}`, { billing: "one_time", kind: "labour" });
  ok("L9a: 777 z POST → oferta 400 → oferta bez abonamentu → wraca 777", e1 === 400 && est(la) === 777, { e1, after: est(la) });
  // L9b: ręczne 650 → oferta 400 → usunięcie oferty → wraca 650
  const lb = await newLead("L9 put 650");
  await A("PUT", `/leads/${lb}`, { estimatedMonthly: 650 });
  const ob = await A("POST", "/offers", { leadId: lb, notes: "x" });
  await item(ob.data.id, await sec(ob.data.id), "Abonament", 400, "monthly");
  const e2 = est(lb);
  await A("DELETE", `/offers/${ob.data.id}`);
  ok("L9b: ręczne 650 → oferta 400 → usunięcie oferty → wraca 650", e2 === 400 && est(lb) === 650, { e2, after: est(lb) });
  // Legalnie (R7 ADV2B-11): bez kwoty sprzed oferty czyszczenie daje pustą kwotę.
  const lc = await newLead("L9 bez kwoty");
  const oc = await A("POST", "/offers", { leadId: lc, notes: "x" });
  await item(oc.data.id, await sec(oc.data.id), "Abonament", 400, "monthly");
  const e3 = est(lc);
  await A("DELETE", `/offers/${oc.data.id}`);
  ok("L9-ok: bez kwoty sprzed oferty → po usunięciu oferty pusto", e3 === 400 && est(lc) == null, { e3, after: est(lc) });
}

// ============================================================================
// L10 — odnowienie: długość umowy z arkusza trafia do szansy
// ============================================================================
{
  const c = contractor("L10 odn");
  const o = object(c.id, "L10 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 300, expectedEndDate: "2027-06-30" });
  const l = await OFF("POST", "/leads", { title: `${P} L10 odn`, contractorId: c.id, objectId: o.id, kind: "odnowienie", services: ["kamery"], contact: person, salespersonId: spA.id });
  const w = await OFF("POST", `/leads/${l.data.id}/win`, { noOffer: true, serviceStartDate: TODAY, contractLengthMonths: 12, monthlyAmount: 350, cameraCount: 8 });
  ok("L10a: odnowienie (biuro) 12 mies. z arkusza → szansa.contractMonths 12", w.status === 201 && leadRow(l.data.id).contractMonths === 12, { st: w.status, err: w.error, cm: leadRow(l.data.id).contractMonths });
  const l2 = await OFF("POST", "/leads", { title: `${P} L10 odn 36`, contractorId: c.id, objectId: o.id, kind: "odnowienie", services: ["kamery"], contact: person, salespersonId: spA.id, contractMonths: 36 });
  const w2 = await OFF("POST", `/leads/${l2.data.id}/win`, { noOffer: true, serviceStartDate: TODAY, contractLengthMonths: 12, monthlyAmount: 360, cameraCount: 8 });
  ok("L10-ok: szansa z własną długością 36 → nie nadpisana", w2.status === 201 && leadRow(l2.data.id).contractMonths === 36, { st: w2.status, err: w2.error, cm: leadRow(l2.data.id).contractMonths });
}

// ============================================================================
// L11 — wyczyszczona liczba kamer na zleceniu = bez zmiany
// ============================================================================
{
  const r = await rozbudowa("L11 null");
  const put = await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { cameraCount: null }));
  const s = snapOf(r.orderId);
  ok("L11a: cameraCount null → rozbudowa 8 → 12 zostaje", put.status === 200 && s?.after?.cameraCount === 12 && (s?.labels ?? []).some((l: string) => /Kamery 8 → 12/.test(l)), { st: put.status, labels: s?.labels });
  const r2 = await rozbudowa("L11 ok");
  const put2 = await OFF("PUT", `/orders/${r2.orderId}`, fullOrderPayload(orderRow(r2.orderId), { cameraCount: 14 }));
  ok("L11-ok: cameraCount 14 → migawka 8 → 14", put2.status === 200 && snapOf(r2.orderId)?.after?.cameraCount === 14, snapOf(r2.orderId)?.labels);
}

// ============================================================================
// L12 — liczba kamer z arkusza trafia do okresów nowego obiektu (samo API)
// ============================================================================
{
  for (const [label, leadCam, sheetCam] of [["L12 lead null / arkusz 4", null, 4], ["L12 lead 4 / arkusz 6", 4, 6]] as const) {
    const l = readyLead(label, { cameraCount: leadCam });
    const w = await A("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: sheetCam, contractLengthMonths: 24, objectInstallationType: "new" });
    const per = w.data ? periodsOf(w.data.objectId).find((p) => p.service === "kamery") : undefined;
    ok(`${label}: obiekt i okres kamer = ${sheetCam}`, w.status === 201 && objRow(w.data.objectId).cameraCount === sheetCam && per?.cameraCount === sheetCam, { st: w.status, err: w.error, obj: w.data && objRow(w.data.objectId).cameraCount, per: per?.cameraCount });
  }
  const l = readyLead("L12 bez arkusza", { cameraCount: 4 });
  const w = await A("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, contractLengthMonths: 24, objectInstallationType: "new" });
  ok("L12-ok: bez cameraCount w body → liczba z szansy (4)", w.status === 201 && objRow(w.data.objectId).cameraCount === 4, { st: w.status, err: w.error });
}

// ============================================================================
// L13 — id zlecenia wyłącznie cyfrowe
// ============================================================================
{
  const r = await rozbudowa("L13");
  const ord = orderRow(r.orderId);
  const put = await OFF("PUT", `/orders/${ord.id}abc`, fullOrderPayload(ord, { notes: "przez id z literami" }));
  const del = await ADM("DELETE", `/orders/${ord.id}abc`);
  const get = await OFF("GET", `/orders/${ord.id}abc`);
  const pat = await OFF("PATCH", `/orders/${ord.id}abc/status`, { status: "in_progress", expectedUpdatedAt: ord.updatedAt });
  const mail = await OFF("GET", `/orders/${ord.id}abc/mail-preview`);
  ok("L13a: PUT/DELETE/GET/PATCH/mail na /orders/<id>abc → 400/404, zlecenie nietknięte",
    [put, del, get, pat, mail].every((x) => x.status === 404 || x.status === 400) && orderRow(ord.id)?.notes !== "przez id z literami" && orderRow(ord.id)?.status === ord.status,
    [put.status, del.status, get.status, pat.status, mail.status]);
  const ok1 = await OFF("PUT", `/orders/${ord.id}`, fullOrderPayload(ord, { notes: "poprawnie" }));
  const g1 = await OFF("GET", `/orders/${ord.id}`);
  ok("L13-ok: PUT/GET /orders/<id> → 200", ok1.status === 200 && g1.status === 200 && orderRow(ord.id).notes === "poprawnie", [ok1.status, g1.status]);
}

// ============================================================================
// L14 — „Dokończ zlecenie” po cofnięciu etapu
// ============================================================================
{
  const l = readyLead("L14");
  const w = await A("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: 4, contractLengthMonths: 24, objectInstallationType: "new" });
  const objId = w.data?.objectId as number;
  const del = await ADM("DELETE", `/orders/${w.data?.orderId}`);
  const back = await A("PATCH", `/leads/${l.id}/stage`, { stage: "negocjacje" });
  const w2 = await A("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: 4, contractLengthMonths: 24 });
  const o2 = w2.data?.orderId ? orderRow(w2.data.orderId) : null;
  ok("L14a: wygrana → usuń zlecenie → cofnij etap → wygraj znów → zlecenie nowy_obiekt bez migawki",
    del.status === 200 && back.status === 200 && w2.status === 201 && o2?.kind === "nowy_obiekt" && o2?.serviceChanges == null && o2?.objectId === objId,
    { del: del.status, back: [back.status, back.code], w2: [w2.status, w2.error], kind: o2?.kind });
  // Legalnie: rozbudowa istniejącego obiektu po cofnięciu etapu nadal jest „zmianą”.
  const r = await rozbudowa("L14 rozbudowa");
  const delR = await ADM("DELETE", `/orders/${r.orderId}`);
  await OFF("PATCH", `/leads/${r.leadId}/stage`, { stage: "negocjacje" });
  const wr = await ADM("POST", `/leads/${r.leadId}/win`, { noOffer: true, ...winBase, cameraCount: 12, monthlyAmount: 4400, contractLengthMonths: 24 });
  ok("L14-ok: rozbudowa po cofnięciu etapu → zlecenie zmiana", delR.status === 200 && wr.status === 201 && orderRow(wr.data.orderId).kind === "zmiana", { wr: [wr.status, wr.error] });
}

// ============================================================================
// ADV-L — regresje poprawek L (docs/BUGHUNT-2026-11-ADV-L.md), ekipa L2
// ============================================================================
{
  const { wonMonthlyGain } = await import("../src/lib/abonament-split.js");
  const { loadReadinessInput } = await import("../src/lib/lead-readiness.js");
  const { sql: dsql } = await import("drizzle-orm");
  const gain = (id: number) => wonMonthlyGain(orderRow(id).serviceChanges);
  /** Zapis z OrderForm: wiersz z listy `GET /orders`, okresy `order.objectServices ?? derived` (OrderForm.tsx:203–219). */
  async function uiSave(id: number, patch: Record<string, unknown> = {}) {
    const list = await OFF("GET", `/orders?search=${encodeURIComponent(orderRow(id).orderNumber)}`);
    const order = (list.data ?? []).find((o: any) => o.id === id);
    const defaultStart = (order.serviceStartDate || "").trim() || TODAY;
    const derived: any[] = [];
    if (order.isCameraInstallation) derived.push({ service: "kamery", startDate: defaultStart, endDate: null, cameraCount: order.cameraCount ?? null });
    if (order.videoReception) derived.push({ service: "wideorecepcja", startDate: defaultStart, endDate: null });
    const body = {
      requesterName: order.requesterName, requesterPhone: order.requesterPhone, requesterEmail: order.requesterEmail, payerName: order.payerName, payerNip: order.payerNip,
      payerContractorId: order.payerContractorId, objectId: order.objectId, objectName: order.objectName, contactPerson: order.contactPerson, contactPhone: order.contactPhone,
      isCameraInstallation: order.isCameraInstallation, videoReception: order.videoReception, cameraCount: order.cameraCount ?? undefined, monthlyAmount: order.monthlyAmount ?? undefined,
      rentalAmount: order.rentalAmount ?? undefined, contractLengthMonths: order.contractLengthMonths ?? undefined, serviceStartDate: order.serviceStartDate, notes: order.notes,
      createContractor: false, createObject: false, objectServices: order.objectServices ?? derived, expectedUpdatedAt: order.updatedAt, ...patch,
    };
    return OFF("PUT", `/orders/${id}`, JSON.parse(JSON.stringify(body)));
  }
  const officeCam = (cid: number, o: typeof schema.objects.$inferSelect, extra: Record<string, unknown> = {}) => officeOrder(cid, o, { isCameraInstallation: true, ...extra });

  // ADV-L1: notatka z formularza (okresy odtworzone z checkboxów) po wprowadzeniu i ręcznej poprawce kartoteki 12 → 10
  {
    const c = contractor("ADVL1");
    const o = object(c.id, "ADVL1 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const z = await OFF("POST", "/orders", officeCam(c.id, o, { cameraCount: 12, monthlyAmount: 600 }));
    const id = z.data.id as number;
    await ADM("POST", `/orders/${id}/apply-to-object`, {});
    const appliedAt = orderRow(id).appliedAt;
    const s1 = await uiSave(id, { notes: "n1" });
    ok("ADV-L1a: notatka z formularza po wprowadzeniu → bez ostrzeżeń, nadal wprowadzone, object_services puste",
      s1.status === 200 && (s1.warnings ?? []).length === 0 && orderRow(id).appliedAt === appliedAt && orderRow(id).objectServices == null, { st: s1.status, w: s1.warnings, os: orderRow(id).objectServices });
  }
  {
    // Jak dowód U1e: ręczna poprawka kartoteki 12 → 10 PRZED pierwszym zapisem z formularza.
    const c = contractor("ADVL1e");
    const o = object(c.id, "ADVL1e obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const z = await OFF("POST", "/orders", officeCam(c.id, o, { cameraCount: 12, monthlyAmount: 600 }));
    const id = z.data.id as number;
    await ADM("POST", `/orders/${id}/apply-to-object`, {});
    const appliedAt = orderRow(id).appliedAt;
    const p4 = periodsOf(o.id).find((p) => p.cameraCount === 4)!;
    db.update(schema.objectServices).set({ cameraCount: 2 }).where(eq(schema.objectServices.id, p4.id)).run();
    syncObjectServiceFlags(db, o.id);
    const s2 = await uiSave(id, { notes: "n2" });
    const ap = await ADM("POST", `/orders/${id}/apply-to-object`, {});
    ok("ADV-L1b: po ręcznej poprawce kartoteki (10 kamer) notatka nie cofa „wprowadzone”, brak „Kamery 10 → 12”, apply 409, kartoteka 10",
      s2.status === 200 && (s2.warnings ?? []).length === 0 && orderRow(id).appliedAt === appliedAt && !(snapOf(id)?.labels ?? []).some((l: string) => /Kamery 10/.test(l)) && ap.status === 409 && objRow(o.id).cameraCount === 10,
      { w: s2.warnings, labels: snapOf(id)?.labels, ap: [ap.status, ap.error], cam: objRow(o.id).cameraCount });
    // Legalnie: prawdziwa zmiana kwoty po ręcznej poprawce → do wprowadzenia, apply 409 SNAPSHOT_STALE (ręczna zmiana
    // widoczna), a po potwierdzeniu wchodzi tylko kwota — ręczne 10 kamer zostaje.
    const s3 = await uiSave(id, { monthlyAmount: 650 });
    const pending = orderRow(id).appliedAt == null;
    const a1 = await ADM("POST", `/orders/${id}/apply-to-object`, {});
    const a2 = await ADM("POST", `/orders/${id}/apply-to-object`, { confirmCurrent: true, stateToken: a1.stateToken });
    ok("ADV-L1-ok: kwota 650 po ręcznej poprawce → 409 SNAPSHOT_STALE → potwierdzenie → ZDW 650, kamery nadal 10",
      s3.status === 200 && pending && a1.status === 409 && a1.code === "SNAPSHOT_STALE" && a2.status === 200 && objRow(o.id).monthlyZdw === 650 && objRow(o.id).cameraCount === 10,
      { s3: [s3.status, s3.warnings], a1: [a1.status, a1.code, a1.reasons], a2: [a2.status, a2.error], zdw: objRow(o.id).monthlyZdw, cam: objRow(o.id).cameraCount });
  }
  // ADV-L2: zlecenie serwisowe z checkboxem „wideo recepcja” — notatka nie dopisuje „Wideorecepcja — nowa”
  {
    const c = contractor("ADVL2");
    const o = object(c.id, "ADVL2 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const z = await OFF("POST", "/orders", officeOrder(c.id, o, { videoReception: true, notes: "serwis" }));
    const id = z.data.id as number;
    const s1 = await uiSave(id, { notes: "serwis 2" });
    ok("ADV-L2: notatka z formularza na zleceniu serwisowym → bez migawki (żadnej „— nowa”)", s1.status === 200 && orderRow(id).serviceChanges == null && orderRow(id).objectServices == null, { st: s1.status, sc: snapOf(id)?.labels });
    const s2 = await uiSave(id, { monthlyAmount: 450 });
    ok("ADV-L2-ok: prawdziwa zmiana kwoty → migawka bez usług z checkboxów (tylko ZDW 400 → 450)",
      s2.status === 200 && JSON.stringify(snapOf(id)?.labels) === JSON.stringify(["Abonament ZDW 400 zł → 450 zł"]), snapOf(id)?.labels);
  }
  // ADV-L3: KPI „Wygrane” liczony względem PIERWOTNEGO „było” także po edycji wprowadzonego zlecenia
  {
    const r = await rozbudowa("ADVL3");
    const g0 = gain(r.orderId);
    await ADM("POST", `/orders/${r.orderId}/apply-to-object`, {});
    await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { monthlyAmount: 4600 }));
    const g1 = gain(r.orderId);
    await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { notes: "notatka" }));
    const g2 = gain(r.orderId);
    ok("ADV-L3: wygrana +400 → apply → kwota 4600 → KPI +600 (od pierwotnego 4000) → notatka → bez zmian",
      g0 === 400 && g1 === 600 && g2 === 600 && snapOf(r.orderId)?.before?.monthlyZdw === 4000, { g0, g1, g2, before: snapOf(r.orderId)?.before });
  }
  // ADV-L4: powrót do wprowadzonych warunków przywraca „wprowadzone”; anulowane — edycja nie zmienia stanu
  {
    const c = contractor("ADVL4");
    const o = object(c.id, "ADVL4 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const z = await OFF("POST", "/orders", officeCam(c.id, o, { cameraCount: 12, monthlyAmount: 700, contractLengthMonths: 24 }));
    const id = z.data.id as number;
    await ADM("POST", `/orders/${id}/apply-to-object`, {});
    const { appliedAt, appliedBy } = orderRow(id);
    const p1 = await OFF("PUT", `/orders/${id}`, fullOrderPayload(orderRow(id), { monthlyAmount: 900 }));
    const mid = orderRow(id).appliedAt;
    const p2 = await OFF("PUT", `/orders/${id}`, fullOrderPayload(orderRow(id), { monthlyAmount: 700 }));
    const ap = await ADM("POST", `/orders/${id}/apply-to-object`, {});
    ok("ADV-L4a: 900 po wprowadzeniu (do wprowadzenia) → z powrotem 700 → znów wprowadzone (te same applied_at/by), apply 409",
      p1.status === 200 && mid == null && p2.status === 200 && orderRow(id).appliedAt === appliedAt && orderRow(id).appliedBy === appliedBy && ap.status === 409 && objRow(o.id).monthlyZdw === 700,
      { mid, after: orderRow(id).appliedAt, appliedAt, ap: [ap.status, ap.error], w: p2.warnings });
    const z2 = await OFF("POST", "/orders", officeCam(c.id, o, { cameraCount: 14, monthlyAmount: 800 }));
    const id2 = z2.data.id as number;
    await ADM("POST", `/orders/${id2}/apply-to-object`, {});
    const at2 = orderRow(id2).appliedAt;
    await OFF("PATCH", `/orders/${id2}/status`, { status: "cancelled", expectedUpdatedAt: orderRow(id2).updatedAt });
    const p3 = await OFF("PUT", `/orders/${id2}`, fullOrderPayload(orderRow(id2), { cameraCount: 16 }));
    ok("ADV-L4b: wprowadzone → anulowane → zmiana kamer → applied_at bez zmian", p3.status === 200 && orderRow(id2).appliedAt === at2 && at2 != null, { st: p3.status, err: p3.error, at: orderRow(id2).appliedAt });
  }
  // ADV-L5: ręczny koniec umowy z arkusza przeżywa chwilowy powrót kwoty
  {
    const r = await rozbudowa("ADVL5", { changes: { expectedEndDate: "2029-06-30" } });
    await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { monthlyAmount: 4000 }));
    const l1 = snapOf(r.orderId)?.labels ?? [];
    await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { monthlyAmount: 4500 }));
    const e2 = snapOf(r.orderId)?.after?.expectedEndDate;
    await OFF("PUT", `/orders/${r.orderId}`, fullOrderPayload(orderRow(r.orderId), { monthlyAmount: 4400 }));
    const e3 = snapOf(r.orderId)?.after?.expectedEndDate;
    ok("ADV-L5: ręczny koniec 2029-06-30 → kwota 4000 (bez końca umowy) → 4500 i 4400 → znów 2029-06-30",
      !l1.some((l: string) => /Koniec umowy/.test(l)) && e2 === "2029-06-30" && e3 === "2029-06-30", { l1, e2, e3 });
  }
  // ADV-L6: przywrócenie usuniętego ZROBIONEGO zadania prośby (prośba wycofana / szansa wygrana)
  {
    const S = sales("ADVL6"); cur = S; const A6 = S.C;
    for (const variant of ["wycofana", "wygrana"] as const) {
      const l = readyLead(`ADVL6 ${variant}`);
      const rq = await A6("POST", `/leads/${l.id}/project-request`, {});
      const rid = rq.data.request.id as number;
      db.run(dsql`update lead_project_requests set created_at = datetime('now', '-2 days') where id = ${rid}`);
      const ev = requestRow(rid)!.eventId!;
      const dn = await T("PUT", `/calendar/events/${ev}`, evBody(ev, { status: "done" }));
      const close = variant === "wycofana"
        ? await A6("DELETE", `/leads/${l.id}/project-request`)
        : await A6("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: 4, contractLengthMonths: 24, objectInstallationType: "new" });
      const d = await T("DELETE", `/calendar/events/${ev}`);
      const rs = await T("POST", `/calendar/events/${ev}/restore`, {});
      ok(`ADV-L6 (${variant}): zadanie zrobione → usunięte → „Przywróć” → 200, zadanie done, prośba nadal zamknięta`,
        dn.status === 200 && close.status < 300 && d.status === 200 && rs.status === 200 && !eventRow(ev)?.deletedAt && eventRow(ev)?.status === "done" && requestRow(rid)?.status !== "pending",
        { dn: dn.status, close: [close.status, close.error], d: d.status, rs: [rs.status, rs.error], req: requestRow(rid)?.status });
    }
    cur = { sp: spA, u: uA };
  }
  // ADV-L7: przeterminowana wysłana oferta nie wypiera nowszego szkicu; readiness = ta sama oferta
  {
    const sec = async (offerId: number) => {
      const r = await A("POST", `/offers/${offerId}/sections`, { category: "cctv", title: "S" });
      return r.data.sections[r.data.sections.length - 1].id as number;
    };
    const offer = async (leadId: number, monthly: number, months: number) => {
      const o = await A("POST", "/offers", { leadId, notes: `m${months}` });
      await A("PUT", `/offers/${o.data.id}`, { contractMonths: months });
      await A("POST", `/offers/${o.data.id}/items`, { sectionId: await sec(o.data.id), source: "manual", name: "Abonament", qty: 1, unitPrice: monthly, billing: "monthly", kind: "subscription" });
      return o.data.id as number;
    };
    const lr = await A("POST", "/leads", {
      title: `${P} ADVL7`, prospectName: `${P} F ADVL7`, prospectNip: nip(), prospectPhone: "600100200", prospectEmail: "f@x.invalid", prospectAddress: "ul. S 1", prospectPostalCode: "09-400",
      prospectCity: "Płock", services: ["kamery"], objectKind: "Magazyn", installationType: "new", address: "ul. N 5", city: "Płock", mapsUrl: "https://www.google.com/maps?q=52.5,19.7", contact: person,
    });
    const lid = lr.data.id as number;
    const a = await offer(lid, 400, 24);
    await A("POST", `/offers/${a}/send`, {});
    db.update(schema.offers).set({ validUntil: "2020-01-01" }).where(eq(schema.offers.id, a)).run();
    await offer(lid, 450, 36);
    const rd = loadReadinessInput(db, lid);
    ok("ADV-L7: wysłana po terminie 400/m24 + nowszy szkic 450/m36 → kwota szansy 450, readiness m36 (ta sama oferta)",
      leadRow(lid).estimatedMonthly === 450 && rd?.offer?.contractMonths === 36, { est: leadRow(lid).estimatedMonthly, rd: rd?.offer?.contractMonths });
  }
  // ADV-L8: korekta po wprowadzeniu obowiązuje od dnia edycji, nie od pierwotnej daty zmiany
  {
    const c = contractor("ADVL8");
    const o = object(c.id, "ADVL8 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const past = (() => { const d = new Date(`${TODAY}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 90); return d.toISOString().slice(0, 10); })();
    const z = await OFF("POST", "/orders", officeCam(c.id, o, { cameraCount: 12, monthlyAmount: 600, serviceStartDate: past }));
    const id = z.data.id as number;
    await ADM("POST", `/orders/${id}/apply-to-object`, {});
    await OFF("PUT", `/orders/${id}`, fullOrderPayload(orderRow(id), { cameraCount: 16 }));
    const ap = await ADM("POST", `/orders/${id}/apply-to-object`, {});
    const starts = periodsOf(o.id).filter((p) => p.service === "kamery").map((p) => [p.startDate, p.cameraCount]);
    ok("ADV-L8: start −90 dni → apply → 16 kamer dziś → apply → nowy okres +4 od dziś", ap.status === 200 && starts.some(([d, n]) => d === TODAY && n === 4) && starts.filter(([d]) => d === past).length === 1, starts);
  }
  // ADV-L9: zmiana samej długości umowy po wprowadzeniu (bez zmiany abonamentu) — komunikat bez „zmniejszeń”
  {
    const c = contractor("ADVL9");
    const o = object(c.id, "ADVL9 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400, expectedEndDate: "2027-06-30" });
    const z = await OFF("POST", "/orders", officeCam(c.id, o, { cameraCount: 12, contractLengthMonths: 24 }));
    const id = z.data.id as number;
    await ADM("POST", `/orders/${id}/apply-to-object`, {});
    const p = await OFF("PUT", `/orders/${id}`, fullOrderPayload(orderRow(id), { contractLengthMonths: 36 }));
    const w = (p.warnings ?? []).join(" ");
    ok("ADV-L9: długość 24 → 36 po wprowadzeniu (bez abonamentu) → zostaje wprowadzone, komunikat o długości, bez „zmniejszeń”",
      p.status === 200 && orderRow(id).appliedAt != null && /długość umowy/.test(w) && !/zmniejszeni/.test(w), p.warnings);
  }
  // ADV-L10: na zleceniu serwisowym (bez migawki) liczbę kamer da się wyczyścić
  {
    const c = contractor("ADVL10");
    const o = object(c.id, "ADVL10 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const z = await OFF("POST", "/orders", officeCam(c.id, o, { cameraCount: 2, notes: "wymiana 2 kamer" }));
    const id = z.data.id as number;
    const p = await OFF("PUT", `/orders/${id}`, fullOrderPayload(orderRow(id), { cameraCount: null }));
    ok("ADV-L10: serwis „wymiana 2 kamer” → cameraCount null → pole puste, bez migawki i ostrzeżeń",
      p.status === 200 && orderRow(id).cameraCount == null && orderRow(id).serviceChanges == null && (p.warnings ?? []).length === 0, { st: p.status, cam: orderRow(id).cameraCount, w: p.warnings });
  }
  // ADV-L11: 0 kamer z arkusza — obiekt, okres i zlecenie mówią to samo
  {
    const l = readyLead("ADVL11", { cameraCount: 4 });
    const w = await A("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: 0, contractLengthMonths: 24, objectInstallationType: "new" });
    const per = w.data ? periodsOf(w.data.objectId).find((p) => p.service === "kamery") : undefined;
    ok("ADV-L11: arkusz 0 kamer → obiekt 0, okres 0, zlecenie 0", w.status === 201 && objRow(w.data.objectId).cameraCount === 0 && per?.cameraCount === 0 && orderRow(w.data.orderId).cameraCount === 0,
      { st: w.status, err: w.error, obj: w.data && objRow(w.data.objectId).cameraCount, per: per?.cameraCount, ord: w.data && orderRow(w.data.orderId).cameraCount });
  }
}

// ============================================================================
// ADV-L2 — zarzuty adwersarza do modelu L2 (docs/BUGHUNT-2026-11-ADV-L2.md), ekipa L3
// ============================================================================
{
  const officeCam = (cid: number, o: typeof schema.objects.$inferSelect, extra: Record<string, unknown> = {}) => officeOrder(cid, o, { isCameraInstallation: true, ...extra });
  const put = (id: number, extra: Record<string, unknown>) => OFF("PUT", `/orders/${id}`, fullOrderPayload(orderRow(id), extra));
  const patchStatus = (id: number, status: string) => OFF("PATCH", `/orders/${id}/status`, { status, expectedUpdatedAt: orderRow(id).updatedAt });
  const setStatus = (id: number, status: string, how: "patch" | "put") => (how === "patch" ? patchStatus(id, status) : put(id, { status }));
  const apply = (id: number) => ADM("POST", `/orders/${id}/apply-to-object`, {});
  const office = async (label: string, extra: Record<string, unknown>, periods = [{ service: "kamery", cameraCount: 8 }]) => {
    const c = contractor(label);
    const o = object(c.id, `${label} obiekt`, periods, { monthlyZdw: 400 });
    const z = await OFF("POST", "/orders", officeCam(c.id, o, extra));
    if (z.status !== 201) console.log("FIXTURE", label, z.status, z.error);
    return { id: z.data.id as number, oid: o.id };
  };

  // ADV-L2-1: korekta czeka → anuluj → zmiana warunków na anulowanym → odanuluj → „Wprowadź” wprowadza zaległą zmianę
  for (const how of ["patch", "put"] as const) {
    const { id, oid } = await office(`ADVL2-1${how}`, { cameraCount: 12, monthlyAmount: 600 });
    await apply(id);
    await put(id, { cameraCount: 14 });
    await setStatus(id, "cancelled", how);
    const pc = await put(id, { monthlyAmount: 650 });
    const corrCancelled = snapOf(id)?.correction?.labels ?? null;
    const un = await setStatus(id, "new", how);
    const pending = orderRow(id).appliedAt == null;
    const corr: string[] = snapOf(id)?.correction?.labels ?? [];
    const ap = await apply(id);
    const ap2 = await apply(id);
    ok(`ADV-L2-1 (${how}): korekta → anuluj → kwota 650 → odanuluj → do wprowadzenia (Kamery 12 → 14, ZDW 600 → 650) → apply 200 → obiekt 14/650 → apply 409`,
      pc.status === 200 && un.status === 200 && pending && corr.includes("Kamery 12 → 14 (+2)") && corr.includes("Abonament ZDW 600 zł → 650 zł") && ap.status === 200 &&
        objRow(oid).cameraCount === 14 && objRow(oid).monthlyZdw === 650 && ap2.status === 409 && orderRow(id).appliedAt != null,
      { pc: [pc.status, pc.warnings], corrCancelled, un: un.status, pending, corr, ap: [ap.status, ap.error], obj: [objRow(oid).cameraCount, objRow(oid).monthlyZdw], ap2: ap2.status });
  }
  {
    // wprowadzone → anuluj → zmiana na anulowanym (applied_at bez zmian, ADV-L4b) → odanuluj → do wprowadzenia
    const { id, oid } = await office("ADVL2-1b", { cameraCount: 12, monthlyAmount: 600 });
    await apply(id);
    const at = orderRow(id).appliedAt;
    await patchStatus(id, "cancelled");
    await put(id, { monthlyAmount: 650 });
    const keptOnCancelled = orderRow(id).appliedAt === at && at != null;
    await patchStatus(id, "in_progress");
    const pending = orderRow(id).appliedAt == null;
    const ap = await apply(id);
    ok("ADV-L2-1b: wprowadzone → anuluj → 650 (applied_at bez zmian) → odanuluj → do wprowadzenia → apply → ZDW 650",
      keptOnCancelled && pending && ap.status === 200 && objRow(oid).monthlyZdw === 650 && objRow(oid).cameraCount === 12,
      { keptOnCancelled, pending, ap: [ap.status, ap.error], zdw: objRow(oid).monthlyZdw });
    // korekta czeka → anuluj → powrót do wprowadzonych na anulowanym → odanuluj → znów wprowadzone (te same applied_at)
    const z2 = await office("ADVL2-1c", { cameraCount: 12, monthlyAmount: 600 });
    await apply(z2.id);
    const at2 = orderRow(z2.id).appliedAt;
    await put(z2.id, { monthlyAmount: 650 });
    await patchStatus(z2.id, "cancelled");
    await put(z2.id, { monthlyAmount: 600 });
    await patchStatus(z2.id, "new");
    const ap3 = await apply(z2.id);
    ok("ADV-L2-1c: korekta → anuluj → powrót do 600 → odanuluj → znów wprowadzone (te same applied_at), apply 409",
      orderRow(z2.id).appliedAt === at2 && at2 != null && ap3.status === 409 && objRow(z2.oid).monthlyZdw === 600,
      { at: orderRow(z2.id).appliedAt, at2, ap3: [ap3.status, ap3.error] });
  }

  // ADV-L2-3: po zmniejszeniu kamer „ostatnio wprowadzone” trzyma kamery kartoteki (bez fantomowego „Kamery 11 → 12”)
  {
    const { id, oid } = await office("ADVL2-3", { cameraCount: 13, monthlyAmount: 600 });
    await apply(id);
    await put(id, { cameraCount: 11, monthlyAmount: 650 });
    await apply(id);
    const target = snapOf(id)?.applied?.target?.cameraCount;
    const p = await put(id, { cameraCount: 12, monthlyAmount: 700 });
    const w = (p.warnings ?? []).join(" ");
    const corr = snapOf(id)?.correction?.labels ?? null;
    const ap = await apply(id);
    ok("ADV-L2-3: 13 → apply → 11+650 → apply (target 13) → 12+700 → korekta tylko „ZDW 650 → 700”, bez „Kamery 11 → 12”",
      target === 13 && p.status === 200 && !/Kamery 11/.test(w) && JSON.stringify(corr) === JSON.stringify(["Abonament ZDW 650 zł → 700 zł"]) && ap.status === 200 && objRow(oid).cameraCount === 13,
      { target, w: p.warnings, corr, ap: [ap.status, ap.data?.changes?.labels], cam: objRow(oid).cameraCount });
  }

  // ADV-L2-4: usunięcie wprowadzonej usługi ze zlecenia — to zmiana warunków; migawka zachowuje wprowadzoną usługę
  {
    const per = [{ service: "kamery", startDate: TODAY, cameraCount: 12 }, { service: "wideorecepcja", startDate: TODAY }];
    const { id, oid } = await office("ADVL2-4", { cameraCount: 12, monthlyAmount: 600, objectServices: per });
    await apply(id);
    await put(id, { cameraCount: 14 });
    const p = await put(id, { cameraCount: 12, objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 12 }] });
    const w = (p.warnings ?? []).join(" ");
    const labels: string[] = snapOf(id)?.labels ?? [];
    const ap = await apply(id);
    ok("ADV-L2-4a: korekta czeka → 12 kamer bez wideorecepcji → bez „wróciły do wprowadzonych”, komunikat o usuniętej usłudze, migawka z „Wideorecepcja — nowa”, apply 409, okres wideorecepcji zostaje",
      p.status === 200 && !/wróciły do wprowadzonych/.test(w) && /Wideorecepcja/.test(w) && /zakończ okres/.test(w) && labels.includes("Wideorecepcja — nowa") &&
        ap.status === 409 && periodsOf(oid).some((x) => x.service === "wideorecepcja"),
      { w: p.warnings, labels, ap: [ap.status, ap.error] });
    const z2 = await office("ADVL2-4b", { cameraCount: 12, monthlyAmount: 600, objectServices: per });
    await apply(z2.id);
    const at = orderRow(z2.id).appliedAt;
    const p2 = await put(z2.id, { objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 12 }] });
    const w2 = (p2.warnings ?? []).join(" ");
    ok("ADV-L2-4b: wprowadzone → bez wideorecepcji → ostrzeżenie o usuniętej usłudze, nadal wprowadzone, migawka z „Wideorecepcja — nowa”",
      p2.status === 200 && /Wideorecepcja/.test(w2) && orderRow(z2.id).appliedAt === at && (snapOf(z2.id)?.labels ?? []).includes("Wideorecepcja — nowa"),
      { w: p2.warnings, labels: snapOf(z2.id)?.labels, at: orderRow(z2.id).appliedAt });
  }

  // ADV-L2-5: migawka z v1.25.0 (koniec umowy start + n mies. − 1 dzień) nie jest ręcznym końcem umowy
  {
    const r = await rozbudowa("ADVL2-5");
    const sc = snapOf(r.orderId);
    const end = contractEndDate(sc.effectiveDate, 24)!;
    const legacy = (() => { const d = new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
    delete sc.manualEnd;
    sc.after.expectedEndDate = legacy;
    sc.labels = (sc.labels as string[]).map((l) => (l.startsWith("Koniec umowy") ? `Koniec umowy ${sc.before.expectedEndDate} → ${legacy}` : l));
    db.update(schema.orders).set({ serviceChanges: JSON.stringify(sc) }).where(eq(schema.orders.id, r.orderId)).run();
    const p = await put(r.orderId, { monthlyAmount: 4500 });
    const s2 = snapOf(r.orderId);
    ok("ADV-L2-5: migawka ac87447 (koniec −1 dzień) → kwota 4500 → manualEnd null, koniec umowy wyliczony od nowa",
      p.status === 200 && s2?.manualEnd == null && s2?.after?.expectedEndDate === end, { st: p.status, manualEnd: s2?.manualEnd, end: s2?.after?.expectedEndDate, want: end });
  }

  // ADV-L2-6: migawka o nieoczekiwanym kształcie = brak migawki (nigdy 500)
  {
    const BROKEN: [string, string | null, boolean][] = [
      ["array", "[]", false], ["empty-object", "{}", false], ["json-string", '"x"', false], ["EMPTY_CHANGES_JSON", '{"before":{},"after":{}}', false],
      ["broken-json", "{", false], ["bad-applied", '{"before":{"services":[]},"after":{"services":[]},"applied":{},"correction":[]}', false],
      ["broken+applied", "{", true], ["null+applied", null, true],
    ];
    for (const [label, sc, applied] of BROKEN) {
      const { id, oid } = await office(`ADVL2-6 ${label}`, { cameraCount: 12, monthlyAmount: 600 });
      db.update(schema.orders).set({ serviceChanges: sc, appliedAt: applied ? "2026-11-01T10:00:00.000Z" : null }).where(eq(schema.orders.id, id)).run();
      const g = await OFF("GET", `/orders/${id}`);
      const l = await OFF("GET", `/orders?search=${encodeURIComponent(orderRow(id).orderNumber)}`);
      const lrow = (l.data ?? []).find((x: any) => x.id === id);
      const m = await OFF("GET", `/orders/${id}/mail-preview`);
      const pn = await put(id, { notes: "n" });
      const pc = await put(id, { cameraCount: 14 });
      const pendingOk = orderRow(id).appliedAt == null;
      const ap = await apply(id);
      ok(`ADV-L2-6 (${label}): karta/lista/mail 200 (migawka = null), PUT 200, „wprowadzone” bez migawki liczy korektę od kartoteki, apply 200 → 14 kamer`,
        g.status === 200 && g.data?.serviceChanges == null && l.status === 200 && lrow?.serviceChanges == null && m.status === 200 && pn.status === 200 && pc.status === 200 &&
          pendingOk && ap.status === 200 && objRow(oid).cameraCount === 14,
        { g: [g.status, g.error, g.data?.serviceChanges], l: [l.status, lrow?.serviceChanges], m: m.status, pn: [pn.status, pn.error], pc: [pc.status, pc.error, pc.warnings], pendingOk, ap: [ap.status, ap.error], cam: objRow(oid).cameraCount });
    }
  }
}

// ============================================================================
// L4 — wyczyszczenie warunku (wartość → puste) = „zlecenie nie zmienia tej wartości” (ekipa L4, test własnościowy T1)
// ============================================================================
{
  const put = (id: number, extra: Record<string, unknown>) => OFF("PUT", `/orders/${id}`, fullOrderPayload(orderRow(id), extra));
  const apply = (id: number) => ADM("POST", `/orders/${id}/apply-to-object`, { confirmEarly: true, confirmReductions: true });
  const dayPlus = (n: number) => { const d = new Date(`${TODAY}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const office = async (label: string, extra: Record<string, unknown>) => {
    const c = contractor(label);
    const o = object(c.id, `${label} obiekt`, [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400, expectedEndDate: "2027-06-30" });
    const z = await OFF("POST", "/orders", officeOrder(c.id, o, { isCameraInstallation: true, ...extra }));
    if (z.status !== 201) console.log("FIXTURE", label, z.status, z.error);
    return { id: z.data.id as number, oid: o.id };
  };
  const st = (id: number) => { const s = snapOf(id); return { appliedAt: orderRow(id).appliedAt, corr: s?.correction?.labels ?? null, labels: s?.labels ?? null }; };
  /** wprowadzone → (opcjonalnie zmiana → do wprowadzenia) → wyczyszczenie → znów „wprowadzone”, korekta null, drugie apply 409, kartoteka bez zmian. */
  async function clearCase(label: string, create: Record<string, unknown>, change: Record<string, unknown> | null, clear: Record<string, unknown>) {
    const { id, oid } = await office(`L4 ${label}`, create);
    const a = await apply(id);
    const at = orderRow(id).appliedAt;
    const objBefore = JSON.stringify([objRow(oid).cameraCount, objRow(oid).monthlyZdw, objRow(oid).monthlyRental, objRow(oid).expectedEndDate]);
    let pendingOk = true;
    let mid: unknown = null;
    if (change) {
      const pc = await put(id, change);
      mid = { st: pc.status, ...st(id) };
      pendingOk = pc.status === 200 && orderRow(id).appliedAt == null && (snapOf(id)?.correction?.labels ?? []).length > 0;
    }
    const p = await put(id, clear);
    const after = st(id);
    const a2 = await ADM("POST", `/orders/${id}/apply-to-object`, { confirmEarly: true, confirmReductions: true });
    const objAfter = JSON.stringify([objRow(oid).cameraCount, objRow(oid).monthlyZdw, objRow(oid).monthlyRental, objRow(oid).expectedEndDate]);
    ok(`L4 ${label}: wprowadzone${change ? ` → ${JSON.stringify(change)} (do wprowadzenia)` : ""} → ${JSON.stringify(clear)} → znów wprowadzone, korekta null, apply 409`,
      a.status === 200 && pendingOk && p.status === 200 && after.appliedAt === at && at != null && after.corr == null && a2.status === 409 && objAfter === objBefore &&
        !(p.warnings ?? []).some((w: string) => w.includes("wprowadź zmianę ponownie")),
      { a: [a.status, a.error], mid, p: [p.status, p.error, p.warnings], after, at, a2: [a2.status, a2.error], objBefore, objAfter });
  }

  // Repro T1 (seed 509264): serwis (stary kształt) → +wideorecepcja → apply → kwota 1400 → kwota null
  {
    const c = contractor("L4 repro");
    const o = object(c.id, "L4 repro obiekt", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 400 });
    const z = await OFF("POST", "/orders", officeOrder(c.id, o, { cameraCount: 2, serviceStartDate: undefined }));
    const id = z.data.id as number;
    const p1 = await put(id, { objectServices: [{ service: "wideorecepcja", startDate: TODAY, endDate: null }] });
    const a = await apply(id);
    const at = orderRow(id).appliedAt;
    const p2 = await put(id, { monthlyAmount: 1400 });
    const pending = orderRow(id).appliedAt == null;
    const p3 = await put(id, { monthlyAmount: null });
    const s = st(id);
    const a2 = await apply(id);
    ok("L4 repro T1: +wideorecepcja → apply → kwota 1400 (do wprowadzenia) → kwota pusta → znów wprowadzone, bez korekty „400 → 1400”, apply 409, ZDW 400",
      p1.status === 200 && a.status === 200 && p2.status === 200 && pending && p3.status === 200 && s.appliedAt === at && s.corr == null && a2.status === 409 && objRow(o.id).monthlyZdw === 400,
      { p1: p1.status, a: [a.status, a.error], p2: p2.status, pending, p3: [p3.status, p3.warnings], s, at, a2: [a2.status, a2.error], zdw: objRow(o.id).monthlyZdw });
  }

  // Kwota (ZDW) / OFI / GI
  await clearCase("kwota zmieniona→pusta", { cameraCount: 12 }, { monthlyAmount: 900 }, { monthlyAmount: null });
  await clearCase("kwota wprowadzona→pusta", { cameraCount: 12, monthlyAmount: 600 }, null, { monthlyAmount: null });
  await clearCase("kwota 600→900→pusta", { cameraCount: 12, monthlyAmount: 600 }, { monthlyAmount: 900 }, { monthlyAmount: null });
  await clearCase("GI wprowadzona→kwota pusta", { cameraCount: 12, monthlyAmount: 900, monthlyGi: 300, interventionGroup: true, objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 12 }, { service: "gi", startDate: TODAY, endDate: null }] }, { monthlyAmount: 1000 }, { monthlyAmount: null });
  await clearCase("OFI (wideorecepcja) wprowadzona→kwota pusta", { cameraCount: 12, monthlyAmount: 900, monthlyOfi: 200, objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 12 }, { service: "wideorecepcja", startDate: TODAY, endDate: null }] }, null, { monthlyAmount: null });
  // Dzierżawa
  await clearCase("dzierżawa 50→80→pusta", { cameraCount: 12, monthlyAmount: 600, rentalAmount: 50 }, { rentalAmount: 80 }, { rentalAmount: null });
  await clearCase("dzierżawa wprowadzona→pusta", { cameraCount: 12, monthlyAmount: 600, rentalAmount: 50 }, null, { rentalAmount: null });
  // Kamery
  await clearCase("kamery wprowadzone→puste", { cameraCount: 12, monthlyAmount: 600 }, null, { cameraCount: null });
  // Długość umowy / koniec umowy
  await clearCase("długość 24→36→pusta", { cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24 }, { contractLengthMonths: 36, monthlyAmount: 650 }, { contractLengthMonths: null, monthlyAmount: 600 });
  await clearCase("długość wprowadzona→pusta", { cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24 }, null, { contractLengthMonths: null });
  await clearCase("długość pusta, potem kwota tam i z powrotem", { cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24 }, { contractLengthMonths: null, monthlyAmount: 700 }, { monthlyAmount: 600 });
  // Start (data zmiany)
  await clearCase("start dziś→−10 dni→pusty", { cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24, serviceStartDate: TODAY }, { serviceStartDate: dayPlus(-10) }, { serviceStartDate: null });
  await clearCase("start wprowadzony→pusty", { cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24, serviceStartDate: TODAY }, null, { serviceStartDate: null });
  // Usługi → pusty zakres
  await clearCase("usługi +wideorecepcja→pusty zakres", { cameraCount: 12, monthlyAmount: 600, objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 12 }] },
    { objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 12 }, { service: "wideorecepcja", startDate: TODAY, endDate: null }] }, { objectServices: [] });
  await clearCase("usługi wprowadzone→pusty zakres", { cameraCount: 12, monthlyAmount: 600, objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 12 }, { service: "wideorecepcja", startDate: TODAY, endDate: null }] }, null, { objectServices: [] });

  // Nigdy niewprowadzone: kwota 600 → pusta = brak zmiany kwoty (migawka bez „Abonament”), kamery zostają.
  {
    const { id } = await office("L4 never", { cameraCount: 12, monthlyAmount: 600 });
    const p = await put(id, { monthlyAmount: null });
    const s = snapOf(id);
    ok("L4 nigdy niewprowadzone: kwota 600 → pusta → migawka bez zmiany abonamentu (zostaje „Kamery 8 → 12”), ZDW po zmianie 400",
      p.status === 200 && !!s && !(s.labels as string[]).some((l) => l.startsWith("Abonament")) && (s.labels as string[]).includes("Kamery 8 → 12 (+4)") && s.after.monthlyZdw === 400,
      { p: [p.status, p.error], labels: s?.labels, after: s?.after });
  }
  // T1-Ś2: odnowienie z datą zmiany w przyszłości — 409 APPLY_BEFORE_EFFECTIVE, kartoteka bez zmian; confirmEarly → 201.
  {
    const c = contractor("L4 odn");
    const o = object(c.id, "L4 odn obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 2000, expectedEndDate: "2027-06-30" });
    const l = await OFF("POST", "/leads", { title: `${P} L4 odn`, contractorId: c.id, objectId: o.id, kind: "odnowienie", services: ["kamery"], contact: person, salespersonId: spA.id });
    const winB = { noOffer: true, serviceStartDate: dayPlus(10), contractLengthMonths: 12, monthlyAmount: 2100, cameraCount: 8 };
    const w1 = await OFF("POST", `/leads/${l.data.id}/win`, winB);
    const untouched = objRow(o.id).monthlyZdw === 2000 && leadRow(l.data.id).stage !== "wygrany";
    const w2 = await OFF("POST", `/leads/${l.data.id}/win`, { ...winB, confirmEarly: true });
    ok("L4 odnowienie od +10 dni: bez potwierdzenia 409 APPLY_BEFORE_EFFECTIVE (tekst: kwoty od razu), kartoteka bez zmian; z confirmEarly → 201, ZDW 2100",
      w1.status === 409 && w1.code === "APPLY_BEFORE_EFFECTIVE" && w1.effectiveDate === dayPlus(10) && /od razu kwoty abonamentu/.test(w1.error ?? "") && untouched &&
        w2.status === 201 && objRow(o.id).monthlyZdw === 2100,
      { w1: [w1.status, w1.code, w1.error], untouched, w2: [w2.status, w2.error, w2.code], zdw: objRow(o.id).monthlyZdw });
    const l2 = await OFF("POST", "/leads", { title: `${P} L4 odn dziś`, contractorId: c.id, objectId: o.id, kind: "odnowienie", services: ["kamery"], contact: person, salespersonId: spA.id });
    const w3 = await OFF("POST", `/leads/${l2.data.id}/win`, { ...winB, serviceStartDate: TODAY, monthlyAmount: 2200 });
    ok("L4 odnowienie-ok: data dziś → 201 bez potwierdzenia", w3.status === 201 && objRow(o.id).monthlyZdw === 2200, { w3: [w3.status, w3.error, w3.code] });
  }
  // Legalna ścieżka: kwota zmieniona (nie wyczyszczona) po wprowadzeniu nadal daje korektę.
  {
    const { id } = await office("L4 ok", { cameraCount: 12, monthlyAmount: 600 });
    await apply(id);
    const p = await put(id, { monthlyAmount: 700 });
    ok("L4-ok: wprowadzone → kwota 700 → do wprowadzenia z korektą „ZDW 600 → 700”",
      p.status === 200 && orderRow(id).appliedAt == null && (snapOf(id)?.correction?.labels ?? []).includes("Abonament ZDW 600 zł → 700 zł"),
      { p: [p.status, p.warnings], s: st(id) });
  }
}

console.log(failures ? `\n${failures} FAIL` : "\nWSZYSTKO OK");
process.exit(failures ? 1 : 0);
