/**
 * Bughunt 2026-11 — Ekipa R7: regresje wykryte przez adwersarza drugiej fali
 * (docs/BUGHUNT-2026-11-ADV2-B.md, ADV2B-1…13). Każdy blok: najpierw przypadek, który padał
 * przed zmianą, potem „legalna ścieżka nadal działa”. Raport: docs/BUGHUNT-2026-11-NAPRAWY.md,
 * sekcja „Ekipa R7”.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 TMPDIR=/tmp/claude-1000/r7 \
 *     npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-r7.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __BH11R7__).
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import ordersRoutes from "../src/routes/orders.js";
import offersRoutes from "../src/routes/offers.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import analyticsRoutes from "../src/routes/analytics.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { syncObjectServiceFlags, todayIso } from "../src/lib/object-services.js";
import { deleteEvent } from "../src/lib/calendar-mutations.js";
import { contractEndDate } from "../src/lib/term-limits.js";
import { servicesSyncDue } from "../src/lib/object-services-sync.js";
import { endDateFor as frontEndDateFor, targetFromWinValues } from "../frontend/src/lib/leadReadiness.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1400)}`}`);
  if (!cond) failures++;
}

const P = "__BH11R7__";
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
const uB = makeUser("B", SALES);
const uT = makeUser("T", { "technical/projekty": "edit", "technical/kalendarz": "edit" });
const uOff = makeUser("OFF", { orders: "edit", objects: "edit", contractors: "edit", "handlowy/leady": "edit", "handlowy/wszystkie": "edit" });
const uAdm = makeUser("ADM", {}, "admin");
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${P}A`, userId: uA.id }).returning().get();
const spB = db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${P}B`, userId: uB.id }).returning().get();
const A = clientFor(uA);
const T = clientFor(uT);
const OFF = clientFor(uOff);
const ADM = clientFor(uAdm);

const contractor = (label: string, sp: number | null, extra: Partial<typeof schema.contractors.$inferInsert> = {}) =>
  db.insert(schema.contractors).values({ name: `${P} ${label}`, nip: nip(), salespersonId: sp, phone: "322000000", email: "b@x.invalid", ...extra }).returning().get();
function object(cid: number, label: string, periods: { service: string; cameraCount?: number; startDate?: string }[], extra: Partial<typeof schema.objects.$inferInsert> = {}) {
  const o = db
    .insert(schema.objects)
    .values({ contractorId: cid, name: `${P} ${label}`, type: "monitoring", installationType: "new", status: "active", salespersonId: spA.id, address: "ul. X 1", city: "Katowice", ...extra })
    .returning()
    .get();
  for (const p of periods) {
    db.insert(schema.objectServices).values({ objectId: o.id, service: p.service as "kamery", startDate: p.startDate ?? "2024-01-01", cameraCount: p.cameraCount ?? null }).run();
  }
  syncObjectServiceFlags(db, o.id);
  return db.select().from(schema.objects).where(eq(schema.objects.id, o.id)).get()!;
}
const leadRow = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const orderRow = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get()!;
const eventRow = (id: number) => db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, id)).get();
const requestRow = (id: number) => db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, id)).get();
const ctrRow = (id: number) => db.select().from(schema.contractors).where(eq(schema.contractors.id, id)).get()!;
const person = { firstName: "Ola", lastName: "Testowa", phone: "601000111", email: "ola@x.invalid" };
const winBase = { serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid" };
function newLeadBody(title: string, n: string, extra: Record<string, unknown> = {}) {
  return {
    title: `${P} ${title}`, prospectName: `${P} Firma ${title}`, prospectNip: n, prospectPhone: "600100200", prospectEmail: "firma@x.invalid",
    prospectAddress: "ul. Siedziby 1", prospectPostalCode: "09-400", prospectCity: "Płock", services: ["kamery"], objectKind: "Magazyn", installationType: "new",
    address: "ul. Nowa 5", city: "Płock", mapsUrl: "https://www.google.com/maps?q=52.5,19.7", contact: person, ...extra,
  };
}

/**
 * Payload okna „Edytuj szansę” w wersji SPRZED R7 (frontend/src/components/sales/LeadDialog.tsx,
 * `submit`): pełny formularz, przy kliencie z kartoteki `prospect*: null`, przy „Nowy obiekt”
 * `objectId: null`. Tak wysyłają stare karty przeglądarki — backend musi to przyjąć.
 */
function legacyDialogPayload(lr: typeof schema.leads.$inferSelect, existingObject: boolean, notes: string) {
  const contractor = lr.contractorId != null;
  return {
    title: lr.title, stage: lr.stage, source: lr.source ?? null,
    contractorId: lr.contractorId, contractorNip: null,
    prospectName: contractor ? null : lr.prospectName, prospectNip: contractor ? null : lr.prospectNip,
    prospectPhone: lr.prospectPhone, prospectEmail: lr.prospectEmail,
    objectId: existingObject ? lr.objectId : null,
    objectKind: lr.objectKind, address: lr.address, city: lr.city, mapsUrl: lr.mapsUrl, lat: lr.lat, lng: lr.lng,
    services: lr.services, estimatedMonthly: lr.estimatedMonthly, estimatedSetup: lr.estimatedSetup, expectedCloseDate: null, notes,
    kind: lr.kind, plannedObjectName: existingObject ? null : lr.plannedObjectName, installationType: existingObject ? null : lr.installationType,
    cameraCount: lr.cameraCount, contractMonths: lr.contractMonths, serviceStartDate: lr.serviceStartDate, invoiceEmail: lr.invoiceEmail,
    prospectAddress: contractor ? null : lr.prospectAddress, prospectPostalCode: contractor ? null : lr.prospectPostalCode, prospectCity: contractor ? null : lr.prospectCity,
    salespersonId: lr.salespersonId,
  };
}
/** Payload po R7: przy `wonFrozen` front zdejmuje pola zamrożone (lista z LeadDialog.tsx). */
const FROZEN_FRONT = [
  "contractorId", "contractorNip", "prospectName", "prospectNip", "objectId", "kind", "services",
  "estimatedMonthly", "estimatedSetup", "cameraCount", "contractMonths",
  "plannedObjectName", "installationType", "prospectAddress", "prospectPostalCode", "prospectCity",
];
function newDialogPayload(lr: typeof schema.leads.$inferSelect, existingObject: boolean, notes: string) {
  const p: Record<string, unknown> = legacyDialogPayload(lr, existingObject, notes);
  for (const k of FROZEN_FRONT) delete p[k];
  return p;
}
const frozenSnap = (lr: typeof schema.leads.$inferSelect) =>
  JSON.stringify([lr.contractorId, lr.prospectNip, lr.objectId, lr.kind, [...(lr.services ?? [])].sort(), lr.estimatedMonthly, lr.estimatedSetup, lr.cameraCount, lr.contractMonths]);

let seq = 0;

async function main() {
  // =========================================================================
  // ADV2B-1 — „Edytuj szansę” na wygranej ze zleceniem zapisuje legalne zmiany
  // =========================================================================
  {
    // (1) nowy klient + nowy obiekt (najczęstszy przypadek)
    const l = await A("POST", "/leads", newLeadBody("R7-1 nowy", nip(), { estimatedMonthly: 500, cameraCount: 4, contractMonths: 24 }));
    const w = await ADM("POST", `/leads/${l.data?.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: 4, contractLengthMonths: 24 });
    const lr0 = leadRow(l.data.id);
    ok("ADV2B-1 fikstura: wygrana nowego obiektu → zlecenie, obiekt, NIP zostaje", w.status === 201 && lr0.orderId != null && lr0.objectId != null && !!lr0.prospectNip, [w.status, w.error]);
    const p1 = await A("PUT", `/leads/${l.data.id}`, legacyDialogPayload(lr0, false, "notatka (stary front)"));
    const lr1 = leadRow(l.data.id);
    ok("ADV2B-1a: stary payload LeadDialog (prospectNip/objectId: null) → 200, notatka zapisana", p1.status === 200 && lr1.notes === "notatka (stary front)", [p1.status, p1.code, p1.fields]);
    ok("ADV2B-1a: pola zamrożone bez zmian (obiekt i NIP NIE wyzerowane)", frozenSnap(lr1) === frozenSnap(lr0) && lr1.objectId === lr0.objectId, [frozenSnap(lr0), frozenSnap(lr1)]);
    const p2 = await A("PUT", `/leads/${l.data.id}`, { ...newDialogPayload(lr1, false, "notatka (nowy front)"), expectedCloseDate: "2026-12-31" });
    const lr2 = leadRow(l.data.id);
    ok("ADV2B-1b: payload LeadDialog po R7 (bez pól zamrożonych) → 200, notatka i data", p2.status === 200 && lr2.notes === "notatka (nowy front)" && lr2.expectedCloseDate === "2026-12-31" && frozenSnap(lr2) === frozenSnap(lr0), [p2.status, p2.code]);
    const p3 = await ADM("PUT", `/leads/${l.data.id}`, { ...legacyDialogPayload(lr2, false, "zmiana opiekuna"), salespersonId: spB.id });
    ok("ADV2B-1c: zmiana opiekuna z pełnym payloadem → 200", p3.status === 200 && leadRow(l.data.id).salespersonId === spB.id && frozenSnap(leadRow(l.data.id)) === frozenSnap(lr0), [p3.status, p3.code]);
    const p4 = await ADM("PUT", `/leads/${l.data.id}`, { ...legacyDialogPayload(leadRow(l.data.id), false, "x"), estimatedMonthly: 999 });
    ok("ADV2B-1d: faktyczna próba zmiany pola zamrożonego → 409 LEAD_WON_FROZEN [estimatedMonthly]", p4.status === 409 && p4.code === "LEAD_WON_FROZEN" && JSON.stringify(p4.fields) === '["estimatedMonthly"]', [p4.status, p4.fields]);

    // (2) istniejący klient + istniejący obiekt (rozbudowa)
    const c2 = contractor("R7-1 rozb", spA.id);
    const o2 = object(c2.id, "R7-1 obiekt rozb", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const l2 = await A("POST", "/leads", { title: `${P} R7-1 rozbudowa`, contractorId: c2.id, objectId: o2.id, kind: "rozbudowa", services: ["kamery"], cameraCount: 12, estimatedMonthly: 600, contractMonths: 24, contact: person });
    const w2 = await ADM("POST", `/leads/${l2.data?.id}/win`, { noOffer: true, ...winBase, cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24 });
    const r2 = leadRow(l2.data.id);
    const q2 = await A("PUT", `/leads/${l2.data.id}`, legacyDialogPayload(r2, true, "notatka rozbudowy"));
    ok("ADV2B-1e: rozbudowa (istniejący obiekt) — pełny payload → 200, bez zmian zamrożonych", w2.status === 201 && q2.status === 200 && leadRow(l2.data.id).notes === "notatka rozbudowy" && frozenSnap(leadRow(l2.data.id)) === frozenSnap(r2), [w2.status, w2.error, q2.status, q2.code, q2.fields]);
    const q2b = await A("PUT", `/leads/${l2.data.id}`, newDialogPayload(leadRow(l2.data.id), true, "nowy front rozbudowa"));
    ok("ADV2B-1f: rozbudowa — payload po R7 → 200", q2b.status === 200 && frozenSnap(leadRow(l2.data.id)) === frozenSnap(r2), [q2b.status, q2b.code]);

    // (3) odnowienie (bez zlecenia, `won_changes`)
    const o3 = object(c2.id, "R7-1 obiekt odnow", [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 300, expectedEndDate: "2026-12-31" });
    const l3 = await ADM("POST", "/leads", { title: `${P} R7-1 odnowienie`, contractorId: c2.id, objectId: o3.id, kind: "odnowienie", salespersonId: spA.id, services: ["kamery"], contact: person });
    const w3 = await ADM("POST", `/leads/${l3.data?.id}/win`, { noOffer: true, serviceStartDate: TODAY, contractLengthMonths: 24, monthlyAmount: 350 });
    const r3 = leadRow(l3.data.id);
    const q3 = await A("PUT", `/leads/${l3.data.id}`, legacyDialogPayload(r3, true, "notatka odnowienia"));
    ok("ADV2B-1g: odnowienie (won_changes) — pełny payload → 200, bez zmian zamrożonych", w3.status === 201 && r3.wonChanges != null && q3.status === 200 && frozenSnap(leadRow(l3.data.id)) === frozenSnap(r3), [w3.status, w3.error, q3.status, q3.code, q3.fields]);
    const q3b = await A("PUT", `/leads/${l3.data.id}`, newDialogPayload(leadRow(l3.data.id), true, "nowy front odnowienie"));
    ok("ADV2B-1h: odnowienie — payload po R7 → 200", q3b.status === 200, [q3b.status, q3b.code]);

    // (4) legalna ścieżka: szansa NIE wygrana — zmiana obiektu/NIP-u działa jak dotąd
    const l4 = await A("POST", "/leads", newLeadBody("R7-1 otwarta", nip(), { estimatedMonthly: 300 }));
    const q4 = await A("PUT", `/leads/${l4.data.id}`, { estimatedMonthly: 350 });
    ok("ADV2B-1i: legalna ścieżka — otwarta szansa zmienia abonament", q4.status === 200 && leadRow(l4.data.id).estimatedMonthly === 350, q4.status);
  }

  // =========================================================================
  // ADV2B-2 — edycja zlecenia biura na istniejący obiekt (telefon) nie przelicza i nie daje 400
  // =========================================================================
  {
    const c = contractor("R7-2", spA.id);
    const o = object(c.id, "R7-2 obiekt 8 kamer", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const body = {
      requesterName: "Jan Biuro", requesterPhone: "600200300", requesterEmail: "jan@x.invalid", payerContractorId: c.id, objectId: o.id, objectName: o.name,
      contactPerson: "Jan Biuro", contactPhone: "600200300", isCameraInstallation: true, cameraCount: 4, monthlyAmount: 500, contractLengthMonths: 24,
      serviceStartDate: TODAY, objectServices: [],
    };
    const z = await OFF("POST", "/orders", body);
    const or0 = orderRow(z.data.id);
    ok("ADV2B-2 fikstura: „montaż 4 kamer” na obiekcie z 8 → 201 kind=zmiana, kamery bez zmiany", z.status === 201 && or0.kind === "zmiana" && JSON.parse(or0.serviceChanges!).after.cameraCount === 8, [z.status, z.error]);
    const put1 = await OFF("PUT", `/orders/${or0.id}`, { ...body, contactPhone: "600200301", expectedUpdatedAt: or0.updatedAt });
    const or1 = orderRow(or0.id);
    ok("ADV2B-2a: PUT pełnym payloadem (tylko telefon) → 200, migawka nietknięta", put1.status === 200 && or1.contactPhone === "600200301" && or1.serviceChanges === or0.serviceChanges, [put1.status, put1.code, put1.error]);
    const put2 = await OFF("PUT", `/orders/${or0.id}`, { ...body, contactPhone: "600200301", cameraCount: 6, expectedUpdatedAt: or1.updatedAt });
    const or2 = orderRow(or0.id);
    ok("ADV2B-2b: zmiana kamer 4 → 6 (dalej < 8 w kartotece) → 200 jak przy przyjęciu (bez zmiany kamer), nie 400", put2.status === 200 && JSON.parse(or2.serviceChanges!).after.cameraCount === 8, [put2.status, put2.code, put2.error]);
    const put3 = await OFF("PUT", `/orders/${or0.id}`, { ...body, contactPhone: "600200301", cameraCount: 12, monthlyAmount: 650, expectedUpdatedAt: or2.updatedAt });
    const sc3 = JSON.parse(orderRow(or0.id).serviceChanges!);
    ok("ADV2B-2c: legalna ścieżka — realna zmiana (12 kamer, 650 zł) przelicza migawkę", put3.status === 200 && sc3.after.cameraCount === 12 && sc3.after.monthlyZdw === 650, [put3.status, sc3.after]);
  }

  // =========================================================================
  // ADV2B-3 — edycja zlecenia „zmiana” nie kasuje ręcznych poprawek z arkusza wygranej
  // =========================================================================
  {
    const c = contractor("R7-3", spA.id);
    const o = object(c.id, "R7-3 obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400, expectedEndDate: "2028-05-31" });
    const l = await OFF("POST", "/leads", { title: `${P} R7-3 rozb`, contractorId: c.id, objectId: o.id, kind: "rozbudowa", services: ["kamery"], contact: person, salespersonId: spA.id });
    const w = await ADM("POST", `/leads/${l.data?.id}/win`, {
      noOffer: true, ...winBase, cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24, changes: { expectedEndDate: "2029-06-30", monthlyRental: 50 },
    });
    const ord = orderRow(w.data.orderId);
    const sc0 = JSON.parse(ord.serviceChanges!);
    ok("ADV2B-3 fikstura: wygrana z ręczną poprawką (dzierżawa 50, koniec 2029-06-30)", w.status === 201 && sc0.after.monthlyRental === 50 && sc0.after.expectedEndDate === "2029-06-30", [w.status, w.error, sc0.after]);
    const full = (o2: typeof ord) => ({
      requesterName: o2.requesterName, requesterPhone: o2.requesterPhone, requesterEmail: o2.requesterEmail, payerContractorId: o2.payerContractorId, objectId: o2.objectId,
      objectName: o2.objectName, contactPerson: o2.contactPerson, contactPhone: o2.contactPhone, isCameraInstallation: o2.isCameraInstallation, cameraCount: o2.cameraCount,
      monthlyAmount: o2.monthlyAmount, rentalAmount: o2.rentalAmount, contractLengthMonths: o2.contractLengthMonths, serviceStartDate: o2.serviceStartDate,
      objectServices: typeof o2.objectServices === "string" ? JSON.parse(o2.objectServices) : (o2.objectServices ?? []), notes: o2.notes,
    });
    const p1 = await OFF("PUT", `/orders/${ord.id}`, { ...full(ord), contactPhone: "600999888", notes: "poprawka literówki", expectedUpdatedAt: ord.updatedAt });
    const sc1 = JSON.parse(orderRow(ord.id).serviceChanges!);
    ok("ADV2B-3a: PUT (telefon + notatka) → dzierżawa 50 i koniec 2029-06-30 zostają", p1.status === 200 && sc1.after.monthlyRental === 50 && sc1.after.expectedEndDate === "2029-06-30" && sc1.after.monthlyZdw === 600, [p1.status, p1.code, sc1.after]);
    const ord1 = orderRow(ord.id);
    const p2 = await OFF("PUT", `/orders/${ord.id}`, { ...full(ord1), monthlyAmount: 700, expectedUpdatedAt: ord1.updatedAt });
    const sc2 = JSON.parse(orderRow(ord.id).serviceChanges!);
    ok("ADV2B-3b: PUT kwoty ZDW 600 → 700 → ZDW 700, a dzierżawa 50 i koniec 2029-06-30 zostają", p2.status === 200 && sc2.after.monthlyZdw === 700 && sc2.after.monthlyRental === 50 && sc2.after.expectedEndDate === "2029-06-30" && sc2.after.cameraCount === 12, [p2.status, p2.code, sc2.after]);
    const ord2 = orderRow(ord.id);
    const p3 = await OFF("PUT", `/orders/${ord.id}`, { ...full(ord2), contractLengthMonths: 36, expectedUpdatedAt: ord2.updatedAt });
    const sc3 = JSON.parse(orderRow(ord.id).serviceChanges!);
    ok("ADV2B-3c: legalna ścieżka — zmiana długości umowy 24 → 36 przelicza koniec umowy (start + 36)", p3.status === 200 && sc3.after.expectedEndDate === contractEndDate(sc3.effectiveDate, 36) && sc3.after.monthlyRental === 50, [p3.status, sc3.after]);
    const ord3 = orderRow(ord.id);
    const p4 = await OFF("PUT", `/orders/${ord.id}`, { ...full(ord3), rentalAmount: 80, expectedUpdatedAt: ord3.updatedAt });
    const sc4 = JSON.parse(orderRow(ord.id).serviceChanges!);
    ok("ADV2B-3d: legalna ścieżka — zmiana dzierżawy na zleceniu → 80", p4.status === 200 && sc4.after.monthlyRental === 80, [p4.status, sc4.after]);
  }

  // =========================================================================
  // ADV2B-4 — KPI „Wygrane”: sprzedaż jednorazowa na istniejącym obiekcie = przyrost 0
  // =========================================================================
  {
    const c = contractor("R7-4", spA.id);
    const o = object(c.id, "R7-4 obiekt 4000", [{ service: "kamery", cameraCount: 16 }], { monthlyZdw: 4000, expectedEndDate: "2028-01-31" });
    const st0 = await ADM("GET", `/leads/stats/pipeline?salespersonId=${spA.id}`);
    const lj0 = await ADM("GET", `/analytics/lejek?salespersonId=${spA.id}`);
    const l = await A("POST", "/leads", { title: `${P} R7-4 NVR`, contractorId: c.id, objectId: o.id, kind: "rozbudowa", services: ["kamery"], contact: person, estimatedMonthly: 4000, cameraCount: 16 });
    seq++;
    const of = db.insert(schema.offers).values({ number: `${P}-OF-${seq}`, date: TODAY, validUntil: "2027-12-31", status: "sent", leadId: l.data.id, contractMonths: 24 }).returning().get();
    const sec = db.insert(schema.offerSections).values({ offerId: of.id, category: "cctv" as "cctv", title: `${P} cctv`, params: "{}" }).returning().get();
    db.insert(schema.offerItems).values({ offerId: of.id, sectionId: sec.id, source: "manual", name: "Rejestrator NVR", qty: 1, unitPrice: 2500, unitCost: 1, billing: "one_time", kind: "material", isOptional: false }).run();
    const w = await A("POST", `/leads/${l.data.id}/win`, { offerId: of.id, ...winBase });
    const ord = w.data?.orderId ? orderRow(w.data.orderId) : null;
    const st1 = await ADM("GET", `/leads/stats/pipeline?salespersonId=${spA.id}`);
    const lj1 = await ADM("GET", `/analytics/lejek?salespersonId=${spA.id}`);
    ok("ADV2B-4 fikstura: wygrana ofertą jednorazową → zlecenie „zmiana” bez migawki", w.status === 201 && ord?.kind === "zmiana" && ord?.serviceChanges == null, [w.status, w.error, ord?.kind]);
    ok("ADV2B-4a: /stats/pipeline won.monthly bez zmian (+0, nie +4000), count +1",
      st1.data?.won?.count === (st0.data?.won?.count ?? 0) + 1 && st1.data?.won?.monthly === st0.data?.won?.monthly, [st0.data?.won, st1.data?.won]);
    ok("ADV2B-4b: lejek analityki — ta sama reguła (+0)", lj1.data?.won?.monthly === lj0.data?.won?.monthly, [lj0.data?.won, lj1.data?.won]);
  }

  // =========================================================================
  // ADV2B-5 — J11: MIĘKKIE usunięcie zadania (jak kalendarz) zamyka prośbę
  // =========================================================================
  function readyLead(label: string) {
    const lead = db
      .insert(schema.leads)
      .values({
        title: `${P} ${label}`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} ${label} sp. z o.o.`, prospectNip: nip(),
        prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Salon samochodowy", installationType: "new",
        address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 777, salespersonId: spA.id, createdBy: uA.id,
      } as typeof schema.leads.$inferInsert)
      .returning()
      .get();
    db.insert(schema.contacts).values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@x.invalid", createdBy: uA.id }).run();
    return lead;
  }
  {
    const l = readyLead("R7-5 deleteEvent");
    const rq = await A("POST", `/leads/${l.id}/project-request`, { note: "proszę" });
    const rid = rq.data?.request?.id as number;
    const evId = requestRow(rid)!.eventId!;
    db.transaction((tx) => deleteEvent(tx, evId, "this", { user: uT }));
    ok("ADV2B-5a: deleteEvent (kalendarz, deleted_at) → prośba od razu cancelled", eventRow(evId)?.deletedAt != null && requestRow(rid)?.status === "cancelled", requestRow(rid)?.status);
    const lst = await T("GET", "/monitoring/lead-requests");
    ok("ADV2B-5b: lista technika nie pokazuje jej jako „do zrobienia”", lst.status === 200 && !(lst.data?.items ?? []).some((i: { id: number }) => i.id === rid), lst.status);
    const again = await A("POST", `/leads/${l.id}/project-request`, { note: "jeszcze raz" });
    ok("ADV2B-5c: ponowna prośba → 201 (nie 409 REQUEST_PENDING)", again.status === 201, [again.status, again.code]);

    // Leniwe uzgodnienie: deleted_at ustawione poza deleteEvent (np. starsze dane) — GET karty zamyka prośbę.
    const l2 = readyLead("R7-5 lazy");
    const rq2 = await A("POST", `/leads/${l2.id}/project-request`, {});
    const rid2 = rq2.data?.request?.id as number;
    db.update(schema.calendarEvents).set({ deletedAt: "2026-11-26 10:00:00" }).where(eq(schema.calendarEvents.id, requestRow(rid2)!.eventId!)).run();
    const g = await A("GET", `/leads/${l2.id}/projects`);
    const again2 = await A("POST", `/leads/${l2.id}/project-request`, {});
    ok("ADV2B-5d: soft delete + GET karty szansy → cancelled, nowa prośba 201", g.status === 200 && requestRow(rid2)?.status === "cancelled" && again2.status === 201, [requestRow(rid2)?.status, again2.status, again2.code]);

    const l3 = readyLead("R7-5 legal");
    const rq3 = await A("POST", `/leads/${l3.id}/project-request`, {});
    await A("GET", `/leads/${l3.id}/projects`);
    ok("ADV2B-5e: legalna ścieżka — żywe zadanie, prośba dalej pending", requestRow(rq3.data.request.id)?.status === "pending");
  }

  // =========================================================================
  // ADV2B-6 — J11 (c): PUT /leads nie nadpisuje tytułu/opisu zmienionego przez technika
  // =========================================================================
  {
    const l = readyLead("R7-6 desc");
    const rq = await A("POST", `/leads/${l.id}/project-request`, {});
    const ev = requestRow(rq.data.request.id)!.eventId!;
    const locBefore = eventRow(ev)!.location;
    db.update(schema.calendarEvents).set({ description: "TECHNIK: klient prosi o kontakt po 15:00, brama od podwórza", title: "Projekt CCTV — pilne" }).where(eq(schema.calendarEvents.id, ev)).run();
    const p1 = await A("PUT", `/leads/${l.id}`, { notes: "notatka handlowca" });
    let e = eventRow(ev)!;
    ok("ADV2B-6a: PUT /leads {notes} → tytuł i opis technika zostają", p1.status === 200 && e.title === "Projekt CCTV — pilne" && /TECHNIK/.test(e.description ?? ""), { title: e.title, desc: e.description });
    const p2 = await A("PUT", `/leads/${l.id}`, { title: `${P} R7-6 nowy tytuł`, address: "ul. Inna 7", city: "Gliwice" });
    e = eventRow(ev)!;
    ok("ADV2B-6b: zmiana tytułu i adresu szansy → ręczny tytuł/opis zostają, lokalizacja (nietknięta przez technika) się zmienia",
      p2.status === 200 && e.title === "Projekt CCTV — pilne" && /TECHNIK/.test(e.description ?? "") && e.location === "ul. Inna 7, Gliwice" && e.location !== locBefore, { title: e.title, loc: e.location });
  }

  // =========================================================================
  // ADV2B-12 — prośba „done” nie zamyka zadania ponownie otwartego przez technika
  // =========================================================================
  {
    const l = readyLead("R7-12 reopen");
    const rq = await A("POST", `/leads/${l.id}/project-request`, {});
    const rid = rq.data.request.id as number;
    const t1 = await T("POST", `/monitoring/lead-requests/${rid}/project`, {});
    // K4 (ekipa K2): prośbę i zadanie zamyka dopiero jawne „gotowe” (…/done), nie samo założenie projektu.
    const t1d = await T("POST", `/monitoring/lead-requests/${rid}/done`, { force: true });
    const ev = requestRow(rid)!.eventId!;
    ok("ADV2B-12 fikstura: projekt z prośby + „gotowe” → zadanie done (domknięcie raz)", t1.status === 201 && t1d.status === 200 && eventRow(ev)?.status === "done", [t1.status, t1d.status, eventRow(ev)?.status]);
    db.update(schema.calendarEvents).set({ status: "in_progress" as "planned" }).where(eq(schema.calendarEvents.id, ev)).run();
    await A("GET", `/leads/${l.id}/projects`);
    await T("GET", "/monitoring/lead-requests");
    ok("ADV2B-12a: technik otworzył zadanie ponownie → GET karty i listy go nie zamykają", eventRow(ev)?.status === "in_progress", eventRow(ev)?.status);
    // Legalna ścieżka: prośba done, zadanie nigdy nie domknięte (np. sprzed J11) → GET domyka.
    const l2 = readyLead("R7-12 legacy");
    const rq2 = await A("POST", `/leads/${l2.id}/project-request`, {});
    const rid2 = rq2.data.request.id as number;
    db.update(schema.leadProjectRequests).set({ status: "done", doneAt: new Date().toISOString() }).where(eq(schema.leadProjectRequests.id, rid2)).run();
    await A("GET", `/leads/${l2.id}/projects`);
    ok("ADV2B-12b: legalna ścieżka — prośba done z niedomkniętym zadaniem → GET domyka (raz)", eventRow(requestRow(rid2)!.eventId!)?.status === "done", eventRow(requestRow(rid2)!.eventId!)?.status);
  }

  // =========================================================================
  // ADV2B-7 / ADV2B-11 — H1: kwota szansy z oferty tylko przy zmianie kwot/wyboru
  // =========================================================================
  {
    const section = async (offerId: number): Promise<number> => {
      const r = await A("POST", `/offers/${offerId}/sections`, { category: "cctv", title: "Sekcja" });
      return r.data.sections[r.data.sections.length - 1].id;
    };
    const item = (offerId: number, sectionId: number, name: string, unitPrice: number, billing: "monthly" | "one_time") =>
      A("POST", `/offers/${offerId}/items`, { sectionId, source: "manual", name, qty: 1, unitPrice, billing, kind: billing === "monthly" ? "subscription" : "labour" });
    const mk = async (label: string, n = nip()) => {
      const l = await A("POST", "/leads", newLeadBody(label, n));
      const o = await A("POST", "/offers", { leadId: l.data.id, notes: P });
      const s = await section(o.data.id);
      return { leadId: l.data.id as number, offerId: o.data.id as number, sectionId: s };
    };
    const est = (id: number) => leadRow(id).estimatedMonthly;

    const x = await mk("R7-7 manual");
    await item(x.offerId, x.sectionId, "Abonament", 400, "monthly");
    ok("H1 fikstura: oferta 400 → szansa 400", est(x.leadId) === 400, est(x.leadId));
    await A("PUT", `/leads/${x.leadId}`, { estimatedMonthly: 460 });
    const tr = await A("POST", `/offers/${x.offerId}/texts/reorder`, { ids: [] });
    ok("ADV2B-7a: ręczne 460, potem texts/reorder → 460 zostaje", est(x.leadId) === 460, [tr.status, est(x.leadId)]);
    const ph = await A("PUT", `/offers/${x.offerId}`, { notes: P });
    ok("ADV2B-7b: PUT nagłówka bez zmiany kwot → 460 zostaje", ph.status === 200 && est(x.leadId) === 460, [ph.status, est(x.leadId)]);
    const sh = await A("POST", `/offers/${x.offerId}/send`, {});
    ok("ADV2B-7c: wysyłka oferty → 460 zostaje", sh.status === 200 && est(x.leadId) === 460, [sh.status, sh.error, est(x.leadId)]);
    const vv = await A("POST", `/offers/${x.offerId}/version`, {});
    ok("ADV2B-7d: nowa wersja-kopia (te same kwoty) → 460 zostaje", vv.status === 201 && est(x.leadId) === 460, [vv.status, vv.error, est(x.leadId)]);
    // Legalna ścieżka: realna zmiana kwoty w (nowej, wybranej) wersji → nadpisuje ręczną.
    const nv = vv.data?.id as number;
    const nvSec = db.select().from(schema.offerSections).where(eq(schema.offerSections.offerId, nv)).all()[0];
    const add = nvSec ? await item(nv, nvSec.id, "Dopłata", 50, "monthly") : null;
    // L8 (bughunt 2026-11-L): wersja-kopia jest szkicem obok WYSŁANEJ oferty — kwotę szansy bierze
    // wysłana (ta sama reguła co arkusz wygranej). Nowa kwota wchodzi z wysyłką nowej wersji.
    ok("ADV2B-7e0 (L8): szkic nowej wersji 450 obok wysłanej 400 → szansa bez zmian (460)", add?.status === 201 && est(x.leadId) === 460, [add?.status, add?.error, est(x.leadId)]);
    const snv = await A("POST", `/offers/${nv}/send`, {});
    ok("ADV2B-7e: legalna ścieżka — wysłana nowa wersja z inną kwotą (400 → 450) → szansa 450", snv.status === 200 && est(x.leadId) === 450, [snv.status, snv.error, est(x.leadId)]);

    // ADV2B-11 a: oferta przerobiona na jednorazową (przez API) — kwota „z oferty” znika.
    const y = await mk("R7-11 jednorazowa");
    const it = await item(y.offerId, y.sectionId, "Abonament", 800, "monthly");
    await item(y.offerId, y.sectionId, "Kamera", 1000, "one_time");
    ok("H1 fikstura: oferta 800 → szansa 800", est(y.leadId) === 800, est(y.leadId));
    const itemId = (it.data?.items ?? []).find((i: { name: string }) => i.name === "Abonament")?.id
      ?? db.select().from(schema.offerItems).where(and(eq(schema.offerItems.offerId, y.offerId), eq(schema.offerItems.name, "Abonament"))).get()?.id;
    const pu = await A("PUT", `/offers/${y.offerId}/items/${itemId}`, { billing: "one_time", kind: "labour" });
    ok("ADV2B-11a: oferta bez abonamentu → kwota z oferty wyczyszczona (nie 800)", pu.status === 200 && est(y.leadId) == null, [pu.status, pu.error, est(y.leadId)]);

    // ADV2B-11 b: przepięcie oferty do innej szansy.
    const zNip = nip();
    const z = await mk("R7-11 przepiecie A", zNip);
    await item(z.offerId, z.sectionId, "Abonament", 650, "monthly");
    const lB = await A("POST", "/leads", newLeadBody("R7-11 przepiecie B", zNip));
    const mv = await A("PUT", `/offers/${z.offerId}`, { leadId: lB.data.id });
    ok("ADV2B-11b: przepięcie A → B (ten sam klient): A bez kwoty z oferty, B 650", lB.status === 201 && mv.status === 200 && est(z.leadId) == null && est(lB.data.id) === 650, [lB.status, lB.error, mv.status, mv.error, est(z.leadId), est(lB.data?.id)]);
    // Usunięcie jedynej oferty — kwota z oferty znika.
    const d = await mk("R7-11 usuniecie");
    await item(d.offerId, d.sectionId, "Abonament", 550, "monthly");
    const del = await A("DELETE", `/offers/${d.offerId}`);
    ok("ADV2B-11c: usunięcie jedynej oferty → kwota z oferty wyczyszczona", del.status === 200 && est(d.leadId) == null, [del.status, del.error, est(d.leadId)]);

    // Legalna ścieżka: kwota ręczna przy szansie bez oferty z abonamentem zostaje.
    const m = await mk("R7-11 reczna");
    await A("PUT", `/leads/${m.leadId}`, { estimatedMonthly: 300 });
    await item(m.offerId, m.sectionId, "Kamera", 1000, "one_time");
    ok("ADV2B-11d: legalna ścieżka — oferta jednorazowa nie kasuje kwoty wpisanej ręcznie (300)", est(m.leadId) === 300, est(m.leadId));
  }

  // =========================================================================
  // ADV2B-8 — front liczy koniec umowy tą samą regułą co backend
  // =========================================================================
  {
    const cases: [string, number][] = [["2027-01-31", 1], ["2026-11-26", 36], ["2026-12-31", 2], ["2028-02-29", 12], ["2027-01-01", 24], ["2026-08-31", 6], ["2026-11-30", 3], ["2026-12-01", 120]];
    const diff = cases.filter(([s, n]) => frontEndDateFor(s, n) !== contractEndDate(s, n)).map(([s, n]) => [s, n, frontEndDateFor(s, n), contractEndDate(s, n)]);
    ok("ADV2B-8a: endDateFor (front) ≡ contractEndDate (backend) dla 8 przypadków (31.01 + 1, 29.02 + 12…)", diff.length === 0, diff);
    const before = { services: ["kamery" as const], cameraCount: 8, monthlyZdw: 400, monthlyOfi: null, monthlyGi: null, monthlyRental: null, expectedEndDate: "2028-01-31" };
    const oneTime = targetFromWinValues(before, { services: ["kamery"], cameraCount: 8, monthlyTotal: null, monthlyRental: null, contractMonths: 24, effectiveDate: TODAY, endDatePolicy: "withAbonament" });
    const withSub = targetFromWinValues(before, { services: ["kamery"], cameraCount: 12, monthlyTotal: 600, monthlyRental: null, contractMonths: 24, effectiveDate: "2027-01-31", endDatePolicy: "withAbonament" });
    ok("ADV2B-8b: podgląd arkusza (zlecenie) — sprzedaż jednorazowa nie rusza końca umowy, zmiana abonamentu → start + N",
      oneTime.expectedEndDate === "2028-01-31" && withSub.expectedEndDate === contractEndDate("2027-01-31", 24), [oneTime.expectedEndDate, withSub.expectedEndDate]);
  }

  // =========================================================================
  // ADV2B-9 — komunikat OBJECT_OWNER_CHANGED nie ujawnia cudzego klienta handlowcowi
  // =========================================================================
  {
    const cA = contractor("R7-9 klient A", spA.id);
    const cB = contractor("R7-9 TAJNY klient B", spB.id);
    const o = object(cA.id, "R7-9 obiekt", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 200 });
    const l = await A("POST", "/leads", { title: `${P} R7-9`, contractorId: cA.id, objectId: o.id, kind: "rozbudowa", services: ["kamery"], contact: person });
    db.update(schema.objects).set({ contractorId: cB.id }).where(eq(schema.objects.id, o.id)).run();
    const w = await A("POST", `/leads/${l.data?.id}/win`, { noOffer: true, ...winBase, cameraCount: 6, monthlyAmount: 300, contractLengthMonths: 24 });
    ok("ADV2B-9a: handlowiec „tylko swoje” — 409 bez nazwy i id cudzego klienta",
      w.status === 409 && w.code === "OBJECT_OWNER_CHANGED" && !/TAJNY/.test(w.error ?? "") && w.ownerContractorId === undefined, [w.status, w.code, w.error, w.ownerContractorId]);
    const w2 = await ADM("POST", `/leads/${l.data?.id}/win`, { noOffer: true, ...winBase, cameraCount: 6, monthlyAmount: 300, contractLengthMonths: 24 });
    ok("ADV2B-9b: legalna ścieżka — biuro/admin widzi nazwę i id właściciela", w2.status === 409 && /TAJNY/.test(w2.error ?? "") && w2.ownerContractorId === cB.id, [w2.status, w2.error, w2.ownerContractorId]);
  }

  // =========================================================================
  // ADV2B-10 — reaktywacja archiwalnego kontrahenta tylko „swojego” albo niczyjego
  // =========================================================================
  {
    const cB = contractor("R7-10 archiwalny B", spB.id, { active: false });
    const l = await A("POST", "/leads", newLeadBody("R7-10 cudzy", cB.nip));
    const w = await A("POST", `/leads/${l.data?.id}/win`, { noOffer: true, ...winBase, cameraCount: 4, monthlyAmount: 300, contractLengthMonths: 24 });
    ok("ADV2B-10a: handlowiec A, archiwalny klient handlowca B → 409 CONTRACTOR_ARCHIVED_FOREIGN, nic nie zapisane",
      w.status === 409 && w.code === "CONTRACTOR_ARCHIVED_FOREIGN" && ctrRow(cB.id).active === false && leadRow(l.data.id).orderId == null, [w.status, w.code, w.error, ctrRow(cB.id).active]);
    const cN = contractor("R7-10 archiwalny niczyj", null, { active: false });
    const l2 = await A("POST", "/leads", newLeadBody("R7-10 niczyj", cN.nip));
    const w2 = await A("POST", `/leads/${l2.data?.id}/win`, { noOffer: true, ...winBase, cameraCount: 4, monthlyAmount: 300, contractLengthMonths: 24 });
    ok("ADV2B-10b: legalna ścieżka — archiwalny „niczyj” → 201, przywrócony", w2.status === 201 && w2.data?.reactivatedContractor === true && ctrRow(cN.id).active === true, [w2.status, w2.code, w2.error]);
    const cO = contractor("R7-10 archiwalny swój", spA.id, { active: false });
    const l3 = await A("POST", "/leads", newLeadBody("R7-10 swoj", cO.nip));
    const w3 = await A("POST", `/leads/${l3.data?.id}/win`, { noOffer: true, ...winBase, cameraCount: 4, monthlyAmount: 300, contractLengthMonths: 24 });
    ok("ADV2B-10c: legalna ścieżka — własny archiwalny → 201, przywrócony", w3.status === 201 && ctrRow(cO.id).active === true, [w3.status, w3.code, w3.error]);
    const cB2 = contractor("R7-10 archiwalny B (biuro)", spB.id, { active: false });
    const l4 = await OFF("POST", "/leads", newLeadBody("R7-10 biuro", cB2.nip, { salespersonId: spA.id }));
    const w4 = await ADM("POST", `/leads/${l4.data?.id}/win`, { noOffer: true, ...winBase, cameraCount: 4, monthlyAmount: 300, contractLengthMonths: 24 });
    ok("ADV2B-10d: legalna ścieżka — biuro/admin przywraca cudzego archiwalnego → 201", w4.status === 201 && ctrRow(cB2.id).active === true, [l4.status, l4.error, w4.status, w4.code, w4.error]);
  }

  // =========================================================================
  // ADV2B-13 — okres zaplanowany „dojrzewa” wg daty lokalnej Europe/Warsaw
  // =========================================================================
  {
    // 2026-11-26 23:30 UTC = 2026-11-27 00:30 w Warszawie (CET, UTC+1).
    ok("ADV2B-13a: po północy w Warszawie (23:30 UTC) sync się należy", servicesSyncDue("2026-11-26", new Date("2026-11-26T23:30:00Z")) === true);
    ok("ADV2B-13b: 22:30 UTC (23:30 w Warszawie) — ten sam dzień, bez syncu", servicesSyncDue("2026-11-26", new Date("2026-11-26T22:30:00Z")) === false);
    ok("ADV2B-13c: pierwszy przebieg (start procesu) zawsze", servicesSyncDue(null) === true);
  }

  console.log(failures === 0 ? "\nWSZYSTKO OK" : `\n${failures} FAIL`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
