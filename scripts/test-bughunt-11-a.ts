/**
 * Bughunt 2026-11 — Ekipa A (backend): zarzuty G1–G13 (docs/BUGHUNT-2026-11-G.md) oraz I1, I2, I3, I6
 * (docs/BUGHUNT-2026-11-I.md). Każdy blok = zarzut: najpierw zachowanie, które było błędne, potem
 * „legalna ścieżka nadal działa”. Raport: docs/BUGHUNT-2026-11-NAPRAWY.md, sekcja „Ekipa A”.
 *
 *   MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-a.ts
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import offersRoutes from "../src/routes/offers.js";
import ordersRoutes from "../src/routes/orders.js";
import objectsRoutes from "../src/routes/objects.js";
import contractorsRoutes from "../src/routes/contractors.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { syncObjectServiceFlags } from "../src/lib/object-services.js";
import { computeServiceChanges, leadReadiness, loadReadinessInput } from "../src/lib/lead-readiness.js";
import { addMonths } from "../src/services/orders.js";
import * as termLimits from "../src/lib/term-limits.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

/**
 * Ekipa L4 (T1-Ś2): odnowienie z datą zmiany w przyszłości wymaga jawnego `confirmEarly: true` (409 APPLY_BEFORE_EFFECTIVE).
 * Fikstury tego pliku używają przyszłych dat startu — każdy POST …/win dostaje potwierdzenie (w trybie zlecenia pole jest ignorowane).
 */
function withConfirmEarly(method: string, path: string, body: unknown): unknown {
  return method === "POST" && /\/win$/.test(path) && body && typeof body === "object" && !Array.isArray(body) && !("confirmEarly" in body)
    ? { confirmEarly: true, ...(body as Record<string, unknown>) }
    : body;
}


let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1400)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__BH11A_TEST__";

function cleanup(): void {
  const leadIds = db.select({ id: schema.leads.id }).from(schema.leads).where(like(schema.leads.title, `%${PREFIX}%`)).all().map((r) => r.id);
  const contractorIds = db.select({ id: schema.contractors.id }).from(schema.contractors).where(like(schema.contractors.name, `%${PREFIX}%`)).all().map((r) => r.id);
  const offerConds = [like(schema.offers.number, `${PREFIX}%`)];
  if (leadIds.length) offerConds.push(inArray(schema.offers.leadId, leadIds));
  const offerIds = db.select({ id: schema.offers.id }).from(schema.offers).where(or(...offerConds)).all().map((r) => r.id);
  if (offerIds.length) {
    db.update(schema.offers).set({ orderId: null }).where(inArray(schema.offers.id, offerIds)).run();
    db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offerIds)).run();
    db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offerIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "offer"), inArray(schema.activityLog.entityId, offerIds))).run();
    db.delete(schema.offers).where(inArray(schema.offers.id, offerIds)).run();
  }
  if (leadIds.length) db.update(schema.leads).set({ orderId: null, objectId: null, siteContactId: null }).where(inArray(schema.leads.id, leadIds)).run();
  const orderConds = [like(schema.orders.objectName, `%${PREFIX}%`)];
  if (leadIds.length) orderConds.push(inArray(schema.orders.leadId, leadIds));
  if (contractorIds.length) orderConds.push(inArray(schema.orders.payerContractorId, contractorIds));
  const orderIds = db.select({ id: schema.orders.id }).from(schema.orders).where(or(...orderConds)).all().map((r) => r.id);
  if (orderIds.length) {
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "order"), inArray(schema.activityLog.entityId, orderIds))).run();
    db.delete(schema.orders).where(inArray(schema.orders.id, orderIds)).run();
  }
  if (leadIds.length) {
    db.delete(schema.contacts).where(inArray(schema.contacts.leadId, leadIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "lead"), inArray(schema.activityLog.entityId, leadIds))).run();
    db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
  }
  if (contractorIds.length) {
    const objIds = db.select({ id: schema.objects.id }).from(schema.objects).where(inArray(schema.objects.contractorId, contractorIds)).all().map((r) => r.id);
    if (objIds.length) {
      db.delete(schema.activityLog).where(inArray(schema.activityLog.objectId, objIds)).run();
      db.delete(schema.objectHistory).where(inArray(schema.objectHistory.objectId, objIds)).run();
      db.delete(schema.objectServices).where(inArray(schema.objectServices.objectId, objIds)).run();
      db.delete(schema.contacts).where(inArray(schema.contacts.objectId, objIds)).run();
      db.delete(schema.objects).where(inArray(schema.objects.id, objIds)).run();
    }
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "contractor"), inArray(schema.activityLog.entityId, contractorIds))).run();
    db.delete(schema.contacts).where(inArray(schema.contacts.contractorId, contractorIds)).run();
    db.delete(schema.contractors).where(inArray(schema.contractors.id, contractorIds)).run();
  }
  db.delete(schema.salespeople).where(like(schema.salespeople.lastName, `${PREFIX}%`)).run();
  for (const u of db.select().from(schema.users).where(like(schema.users.email, `${PREFIX}%`)).all()) {
    db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id)).run();
    db.delete(schema.activityLog).where(eq(schema.activityLog.userId, u.id)).run();
  }
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();
}
cleanup();

function makeUser(suffix: string, permissions: PermissionMap, role: "user" | "admin" = "user"): User {
  return db
    .insert(schema.users)
    .values({ email: `${PREFIX}${suffix}@example.invalid`, passwordHash: "x", displayName: `${PREFIX}${suffix}`, role, permissions: JSON.stringify(permissions) })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; missing?: string[]; [k: string]: any };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/offers", offersRoutes);
  app.route("/api/orders", ordersRoutes);
  app.route("/api/objects", objectsRoutes);
  app.route("/api/contractors", contractorsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(withConfirmEarly(method, path, body)), headers: { "Content-Type": "application/json" } } : {}),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, ...(json ?? {}) } as Res;
  };
}

const usedNips = new Set<string>();
function freshNip(): string {
  for (let i = 0; i < 100000; i++) {
    const base = String(Math.floor(100000000 + Math.random() * 899999999));
    for (let d = 0; d <= 9; d++) {
      const nip = `${base}${d}`;
      if (!validateNIP(nip) || usedNips.has(nip)) continue;
      if (db.select({ id: schema.contractors.id }).from(schema.contractors).where(eq(schema.contractors.nip, nip)).get()) continue;
      usedNips.add(nip);
      return nip;
    }
  }
  throw new Error("brak wolnego NIP-u");
}

const SALES: PermissionMap = { "handlowy/leady": "edit", "handlowy/kontakty": "edit", "handlowy/pulpit": "edit" };
const userA = makeUser("repA", SALES);
const admin = makeUser("admin", {}, "admin");
const office = makeUser("office", { orders: "edit", objects: "edit", contractors: "edit" });
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${PREFIX}A`, userId: userA.id }).returning().get();

const A = clientFor(userA);
const ADM = clientFor(admin);
const OFFICE = clientFor(office);

function contractor(label: string, sp: number | null, extra: Partial<typeof schema.contractors.$inferInsert> = {}) {
  return db
    .insert(schema.contractors)
    .values({ name: `${PREFIX} ${label}`, nip: freshNip(), salespersonId: sp, phone: "322000000", email: "biuro@example.invalid", ...extra })
    .returning()
    .get();
}
function objectWith(contractorId: number, label: string, sp: number | null, cameras: number | null, extra: Partial<typeof schema.objects.$inferInsert> = {}) {
  const o = db
    .insert(schema.objects)
    .values({ contractorId, name: `${PREFIX} ${label}`, type: "monitoring", installationType: "new", status: "active", salespersonId: sp, address: "ul. Testowa 1", city: "Płock", ...extra })
    .returning()
    .get();
  if (cameras != null) {
    db.insert(schema.objectServices).values({ objectId: o.id, service: "kamery", startDate: "2024-01-01", cameraCount: cameras }).run();
    syncObjectServiceFlags(db, o.id);
  }
  return db.select().from(schema.objects).where(eq(schema.objects.id, o.id)).get()!;
}
const objRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
const leadDb = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const orderDb = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get();
const periodsOf = (id: number) => db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, id)).all();
const person = { firstName: "Ola", lastName: "Testowa", phone: "601000111", email: "ola@example.invalid" };
const today = new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

let offerSeq = 0;
type ItemSpec = { name: string; qty?: number; monthly?: number; price?: number };
function offerWith(leadId: number, sections: { category: string; params?: Record<string, unknown>; items: ItemSpec[] }[], extra: Partial<typeof schema.offers.$inferInsert> = {}) {
  offerSeq++;
  const o = db
    .insert(schema.offers)
    .values({ number: `${PREFIX}-OF-${offerSeq}`, date: today, validUntil: "2027-12-31", status: "sent", leadId, contractMonths: 24, ...extra })
    .returning()
    .get();
  for (const s of sections) {
    const sec = db
      .insert(schema.offerSections)
      .values({ offerId: o.id, category: s.category as "cctv", title: `${PREFIX} ${s.category}`, params: JSON.stringify(s.params ?? {}) })
      .returning()
      .get();
    for (const it of s.items) {
      db.insert(schema.offerItems)
        .values({
          offerId: o.id,
          sectionId: sec.id,
          source: "manual",
          name: it.name,
          qty: it.qty ?? 1,
          unitPrice: it.monthly ?? it.price ?? 100,
          unitCost: 1,
          billing: it.monthly != null ? "monthly" : "one_time",
          kind: it.monthly != null ? "labour" : "material",
          isOptional: false,
        })
        .run();
    }
  }
  return o;
}

function newLeadBody(title: string, nip: string, extra: Record<string, unknown> = {}) {
  return {
    title: `${PREFIX} ${title}`,
    prospectName: `${PREFIX} Firma ${title}`,
    prospectNip: nip,
    prospectPhone: "600100200",
    prospectEmail: "firma@example.invalid",
    prospectAddress: "ul. Siedziby 1",
    prospectPostalCode: "09-400",
    prospectCity: "Płock",
    services: ["kamery"],
    objectKind: "Magazyn",
    installationType: "new",
    address: "ul. Nowa 5",
    city: "Płock",
    mapsUrl: "https://www.google.com/maps?q=52.5,19.7",
    contact: person,
    ...extra,
  };
}
/** Szansa na ISTNIEJĄCYM obiekcie (rozbudowa/odnowienie) gotowa do wygranej. */
function existingLeadBody(title: string, contractorId: number, objectId: number, extra: Record<string, unknown> = {}) {
  return { title: `${PREFIX} ${title}`, contractorId, objectId, kind: "rozbudowa", services: ["kamery"], contact: person, ...extra };
}
const winBase = { serviceStartDate: today, payerInvoiceEmail: "faktury@example.invalid" };

try {
  // =========================================================================
  // G3 — jedna reguła końca umowy (start + N mies., dzień przycięty do końca miesiąca)
  // =========================================================================
  const cEnd = (termLimits as Record<string, unknown>).contractEndDate as ((s: string, n: number) => string | null) | undefined;
  ok("G3-0: term-limits eksportuje contractEndDate", typeof cEnd === "function");
  const endCases: [string, number, string][] = [
    ["2027-01-31", 1, "2027-02-28"],
    ["2026-12-31", 2, "2027-02-28"],
    ["2028-01-31", 1, "2028-02-29"],
    ["2027-03-31", 11, "2028-02-29"],
    ["2026-11-30", 3, "2027-02-28"],
    ["2026-11-26", 36, "2029-11-26"],
  ];
  for (const [s, n, want] of endCases) {
    const viaChanges = computeServiceChanges(
      { services: ["kamery"], cameraCount: 4, monthlyZdw: 100, monthlyOfi: null, monthlyGi: null, monthlyRental: null, expectedEndDate: null },
      { services: ["kamery"], cameraCount: 4, monthlyTotal: 200, monthlyRental: null, contractMonths: n, effectiveDate: s }
    ).after.expectedEndDate;
    ok(`G3-1: ${s} + ${n} mies. → ${want} (zmiana warunków = formularz biura = contractEndDate)`,
      viaChanges === want && addMonths(s, n) === want && (cEnd ? cEnd(s, n) === want : false), { viaChanges, form: addMonths(s, n), cEnd: cEnd?.(s, n) });
  }

  // =========================================================================
  // G1 — sprzedaż jednorazowa na istniejącym obiekcie
  // =========================================================================
  const c1 = contractor("Klient G1", spA.id);
  const o1 = objectWith(c1.id, "Obiekt G1", spA.id, 8, { monthlyZdw: 400, expectedEndDate: "2028-01-31" });
  const l1 = await A("POST", "/leads", existingLeadBody("G1 rejestrator", c1.id, o1.id, { estimatedMonthly: 400, cameraCount: 8 }));
  ok("G1-0: szansa rozbudowy na obiekcie z kartoteki (handlowiec) → 201", l1.status === 201, l1);
  const of1 = offerWith(l1.data.id, [{ category: "cctv", items: [{ name: "Rejestrator NVR 16 kanałów", price: 2500 }] }]);
  const pf1 = await A("GET", `/leads/${l1.data.id}/win-prefill?offerId=${of1.id}`);
  ok("G1-1: prefill z oferty jednorazowej — bez abonamentu z szansy i bez wymogu długości umowy",
    pf1.status === 200 && pf1.data.values.monthlyAmount == null && !pf1.data.required.includes("contractLengthMonths") && !pf1.data.missing.includes("contractLengthMonths"),
    { values: pf1.data?.values, sources: pf1.data?.sources, required: pf1.data?.required, missing: pf1.data?.missing });
  const w1 = await A("POST", `/leads/${l1.data.id}/win`, { offerId: of1.id, ...winBase });
  ok("G1-2: handlowiec wygrywa sprzedaż jednorazową ofertą → 201, zlecenie na istniejącym obiekcie", w1.status === 201 && w1.data.orderId > 0 && w1.data.createdObject === false, w1);
  const ord1 = w1.data?.orderId ? orderDb(w1.data.orderId) : undefined;
  ok("G1-3: zlecenie bez zmian kartoteki (bez „Koniec umowy”), koniec umowy obiektu nietknięty",
    !!ord1 && !(ord1.serviceChanges ?? "").includes("Koniec umowy") && objRow(o1.id).expectedEndDate === "2028-01-31" && objRow(o1.id).monthlyZdw === 400,
    { sc: ord1?.serviceChanges, end: objRow(o1.id).expectedEndDate });

  const l1b = await ADM("POST", "/leads", existingLeadBody("G1 bez kwoty", c1.id, o1.id, { cameraCount: 8 }));
  const w1b = await ADM("POST", `/leads/${l1b.data.id}/win`, { noOffer: true, ...winBase });
  ok("G1-4: admin, szansa bez kwoty, bez oferty → 201 (wcześniej 400 NO_CHANGES)", w1b.status === 201 && w1b.data.orderId > 0, w1b);

  // legalnie: rozbudowa ze zmianą abonamentu nadal wymaga długości i ustawia nowy koniec umowy
  const o1c = objectWith(c1.id, "Obiekt G1 abonament", spA.id, 8, { monthlyZdw: 400, expectedEndDate: "2028-01-31" });
  const l1c = await ADM("POST", "/leads", existingLeadBody("G1 abonament", c1.id, o1c.id, { cameraCount: 12 }));
  const w1c0 = await ADM("POST", `/leads/${l1c.data.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 600, cameraCount: 12 });
  ok("G1-5: zmiana abonamentu bez długości umowy → 400 WIN_MISSING contractLengthMonths", w1c0.status === 400 && w1c0.code === "WIN_MISSING" && !!w1c0.missing?.includes("contractLengthMonths"), w1c0);
  const w1c = await ADM("POST", `/leads/${l1c.data.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 600, cameraCount: 12, contractLengthMonths: 36 });
  ok("G1-6: zmiana abonamentu z długością → 201, koniec umowy = start + 36 mies.", w1c.status === 201 && w1c.data.changes?.after?.expectedEndDate === addMonths(today, 36), w1c);

  // =========================================================================
  // G2 — wygrana ze zleceniem: klient/obiekt/rodzaj/usługi/kwoty zamrożone
  // =========================================================================
  const o2other = objectWith(c1.id, "Obiekt G2 inny", spA.id, 2);
  const g2a = await A("PUT", `/leads/${l1.data.id}`, { objectId: o2other.id });
  ok("G2-1: handlowiec PUT objectId na wygranej ze zleceniem → 409 LEAD_WON_FROZEN", g2a.status === 409 && g2a.code === "LEAD_WON_FROZEN" && leadDb(l1.data.id).objectId === o1.id, g2a);
  const c2 = contractor("Klient G2 inny", null);
  const g2b = await ADM("PUT", `/leads/${l1.data.id}`, { contractorId: c2.id, objectId: null });
  ok("G2-2: admin PUT contractorId → 409", g2b.status === 409 && g2b.code === "LEAD_WON_FROZEN" && leadDb(l1.data.id).contractorId === c1.id, g2b);
  const g2c = await ADM("PUT", `/leads/${l1.data.id}`, { kind: "odnowienie", estimatedMonthly: 1, services: [] });
  ok("G2-3: PUT kind/kwota/usługi → 409 z polskim komunikatem", g2c.status === 409 && /zleceni/i.test(g2c.error ?? "") && leadDb(l1.data.id).kind === "rozbudowa", g2c);
  const g2d = await A("PUT", `/leads/${l1.data.id}`, { notes: "po wygranej", objectId: o1.id, kind: "rozbudowa", contractorId: c1.id });
  ok("G2-4: legalnie — notatki (z niezmienionymi polami) → 200", g2d.status === 200 && leadDb(l1.data.id).notes === "po wygranej", g2d);

  // =========================================================================
  // G4 — „Dokończ zlecenie” po usunięciu zlecenia
  // =========================================================================
  const l4 = await A("POST", "/leads", newLeadBody("G4 abonament", freshNip(), { estimatedMonthly: 300 }));
  const w4 = await A("POST", `/leads/${l4.data.id}/win`, { noOffer: true, ...winBase, cameraCount: 6, monthlyAmount: 300, contractLengthMonths: 36 });
  ok("G4-0: wygrana nowego obiektu → 201", w4.status === 201 && w4.data.createdObject === true, w4);
  const obj4 = w4.data.objectId as number;
  const end4 = objRow(obj4).expectedEndDate;
  const d4 = await ADM("DELETE", `/orders/${w4.data.orderId}`);
  ok("G4-1: usunięcie zlecenia → szansa „wygrany” bez zlecenia", d4.status === 200 && leadDb(l4.data.id).orderId == null && leadDb(l4.data.id).stage === "wygrany", d4);
  const w4b = await A("POST", `/leads/${l4.data.id}/win`, { noOffer: true, ...winBase, cameraCount: 6, monthlyAmount: 300, contractLengthMonths: 36 });
  const ord4 = w4b.data?.orderId ? orderDb(w4b.data.orderId) : undefined;
  ok("G4-2: dokończenie → 201, zlecenie „nowy_obiekt” bez fałszywej zmiany końca umowy", w4b.status === 201 && ord4?.kind === "nowy_obiekt" && !(ord4?.serviceChanges ?? "").includes("Koniec umowy") && objRow(obj4).expectedEndDate === end4, { w4b, ord4 });
  const l4n = await A("POST", "/leads", newLeadBody("G4 bez abonamentu", freshNip()));
  const w4n = await A("POST", `/leads/${l4n.data.id}/win`, { noOffer: true, ...winBase, cameraCount: 3, noSubscription: true });   // Ekipa S (S-3)
  await ADM("DELETE", `/orders/${w4n.data.orderId}`);
  const w4n2 = await A("POST", `/leads/${l4n.data.id}/win`, { noOffer: true, ...winBase, cameraCount: 3, noSubscription: true });   // Ekipa S (S-3)
  ok("G4-3: dokończenie bez abonamentu → 201 (wcześniej 400 NO_CHANGES)", w4n2.status === 201 && w4n2.data.orderId > 0, w4n2);

  // =========================================================================
  // G5 — kontrahent nieaktywny reaktywowany przy wygranej
  // =========================================================================
  const c5 = contractor("Klient archiwalny G5", null, { active: false });
  const l5 = await ADM("POST", "/leads", newLeadBody("G5 powrót", c5.nip));
  const w5 = await ADM("POST", `/leads/${l5.data.id}/win`, { noOffer: true, ...winBase, cameraCount: 4, noSubscription: true });   // Ekipa S (S-3)
  const c5after = db.select().from(schema.contractors).where(eq(schema.contractors.id, c5.id)).get()!;
  const log5 = db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "contractor"), eq(schema.activityLog.entityId, c5.id))).all();
  ok("G5-1: wygrana na NIP kontrahenta nieaktywnego → kontrahent aktywny + wpis w dzienniku", w5.status === 201 && w5.data.createdContractor === false && c5after.active === true && log5.length > 0, { w5, active: c5after.active, log5 });

  // =========================================================================
  // G6 — obiekt przepięty do innego kontrahenta po założeniu szansy
  // =========================================================================
  const c6 = contractor("Klient G6", null);
  const c6b = contractor("Nowy właściciel G6", null);
  const o6 = objectWith(c6.id, "Obiekt G6", null, 4, { monthlyZdw: 200 });
  const l6 = await ADM("POST", "/leads", existingLeadBody("G6 przepięty", c6.id, o6.id, { cameraCount: 4 }));
  db.update(schema.objects).set({ contractorId: c6b.id }).where(eq(schema.objects.id, o6.id)).run();
  const w6 = await ADM("POST", `/leads/${l6.data.id}/win`, { noOffer: true, ...winBase });
  const ord6 = db.select().from(schema.orders).where(eq(schema.orders.leadId, l6.data.id)).all();
  ok("G6-1: wygrana → 409 OBJECT_OWNER_CHANGED z nazwą nowego właściciela, bez zlecenia",
    w6.status === 409 && w6.code === "OBJECT_OWNER_CHANGED" && (w6.error ?? "").includes("Nowy właściciel G6") && ord6.length === 0, { w6, ord6: ord6.length });

  // =========================================================================
  // G7 — odnowienie nie dopisuje usług ani kamer
  // =========================================================================
  const c7 = contractor("Klient G7", null);
  const o7 = objectWith(c7.id, "Obiekt G7", null, 8, { monthlyZdw: 400, expectedEndDate: "2027-01-31" });
  const l7 = await ADM("POST", "/leads", existingLeadBody("G7 odnowienie", c7.id, o7.id, { kind: "odnowienie", services: ["kamery", "gi"], cameraCount: 20 }));
  const per7 = periodsOf(o7.id).length;
  const w7 = await ADM("POST", `/leads/${l7.data.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, contractLengthMonths: 12 });
  ok("G7-1: odnowienie z nową usługą i +12 kamer → 400 RENEWAL_NO_EXPANSION, kartoteka bez zmian",
    w7.status === 400 && w7.code === "RENEWAL_NO_EXPANSION" && periodsOf(o7.id).length === per7 && objRow(o7.id).monthlyZdw === 400, w7);
  const l7b = await ADM("POST", "/leads", existingLeadBody("G7 odnowienie ok", c7.id, o7.id, { kind: "odnowienie", services: ["kamery"], cameraCount: 8 }));
  const w7b = await ADM("POST", `/leads/${l7b.data.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, contractLengthMonths: 12 });
  ok("G7-2: legalnie — odnowienie (kwota + umowa) → 201, ZDW 500, koniec = start + 12, bez nowych okresów",
    w7b.status === 201 && objRow(o7.id).monthlyZdw === 500 && objRow(o7.id).expectedEndDate === addMonths(today, 12) && periodsOf(o7.id).length === per7, { w7b, obj: objRow(o7.id) });

  // =========================================================================
  // G8 — zmiana klienta czyści kontakt na obiekcie poprzedniego klienta
  // =========================================================================
  const c8 = contractor("Klient G8", null);
  const c8b = contractor("Klient G8 nowy", null);
  const p8 = db.insert(schema.contacts).values({ firstName: "Obca", lastName: "Osoba", phone: "699000000", contractorId: c8.id }).returning().get();
  const l8 = await ADM("POST", "/leads", { title: `${PREFIX} G8`, contractorId: c8.id, contact: person, services: ["kamery"] });
  const s8 = await ADM("PUT", `/leads/${l8.data.id}`, { siteContactId: p8.id });
  ok("G8-0: kontakt klienta jako kontakt na obiekcie → 200", s8.status === 200 && leadDb(l8.data.id).siteContactId === p8.id, s8);
  const g8 = await ADM("PUT", `/leads/${l8.data.id}`, { contractorId: c8b.id });
  ok("G8-1: zmiana klienta → siteContactId wyczyszczony", g8.status === 200 && leadDb(l8.data.id).siteContactId == null, { g8, row: leadDb(l8.data.id).siteContactId });
  const own8 = db.select().from(schema.contacts).where(eq(schema.contacts.leadId, l8.data.id)).get()!;
  await ADM("PUT", `/leads/${l8.data.id}`, { siteContactId: own8.id });
  const g8b = await ADM("PUT", `/leads/${l8.data.id}`, { contractorId: c8.id });
  ok("G8-2: legalnie — kontakt SZANSY zostaje po zmianie klienta", g8b.status === 200 && leadDb(l8.data.id).siteContactId === own8.id, g8b);

  // =========================================================================
  // G9 — kamery z pozycji oferty w readiness (jak w arkuszu wygranej)
  // =========================================================================
  const l9 = await A("POST", "/leads", newLeadBody("G9 kamery", freshNip()));
  offerWith(l9.data.id, [{ category: "cctv", items: [{ name: "Kamera IP 4MP", qty: 5, price: 300 }] }]);
  const inp9 = loadReadinessInput(db, l9.data.id)!;
  const miss9 = leadReadiness(inp9, "wygrany", { skipOffer: true }).map((i) => i.key);
  const pf9 = await A("GET", `/leads/${l9.data.id}/win-prefill`);
  ok("G9-1: oferta z pozycją „Kamera IP 4MP ×5” — readiness bez braku cameraCount, prefill 5",
    !miss9.includes("cameraCount") && pf9.data?.values?.cameraCount === 5, { miss9, cams: pf9.data?.values?.cameraCount });

  // =========================================================================
  // G10 — e-mail i telefon prospekta
  // =========================================================================
  for (const [label, extra] of [
    ["e-mail „to nie jest mail”", { prospectEmail: "to nie jest mail" }],
    ["e-mail „x@@y”", { prospectEmail: "x@@y" }],
    ["telefon „---”", { prospectPhone: "---" }],
    ["telefon „abc”", { prospectPhone: "abc" }],
    ["telefon „12 34”", { prospectPhone: "12 34" }],
  ] as const) {
    const r = await A("POST", "/leads", newLeadBody(`G10 ${label}`, freshNip(), extra));
    ok(`G10-1: POST z ${label} → 400`, r.status === 400, r);
  }
  const l10 = await A("POST", "/leads", newLeadBody("G10 ok", freshNip(), { prospectPhone: "+48 600-100-200", prospectEmail: "" }));
  ok("G10-2: legalnie — telefon z +48 i myślnikami, pusty e-mail → 201", l10.status === 201, l10);
  const p10 = await A("PUT", `/leads/${l10.data.id}`, { prospectEmail: "zly@" });
  ok("G10-3: PUT z błędnym e-mailem → 400", p10.status === 400, p10);

  // =========================================================================
  // G11 — odnowienie nie ma etapu „Wizja”
  // =========================================================================
  const c11 = contractor("Klient G11", null);
  const o11 = objectWith(c11.id, "Obiekt G11", null, 4, { monthlyZdw: 100 });
  const l11 = await ADM("POST", "/leads", existingLeadBody("G11 odnowienie", c11.id, o11.id, { kind: "odnowienie", stage: "kontakt" }));
  ok("G11-0: odnowienie na „kontakt” → 201", l11.status === 201 && l11.data.stage === "kontakt", l11);
  const g11 = await ADM("PATCH", `/leads/${l11.data.id}/stage`, { stage: "wizja" });
  ok("G11-1: PATCH „wizja” dla odnowienia → 400 STAGE_NOT_IN_FLOW", g11.status === 400 && g11.code === "STAGE_NOT_IN_FLOW" && leadDb(l11.data.id).stage === "kontakt", g11);
  const l11b = await ADM("POST", "/leads", newLeadBody("G11 wizja", freshNip(), { stage: "wizja" }));
  ok("G11-2: legalnie — nowy obiekt na „wizja” → 201", l11b.status === 201 && l11b.data.stage === "wizja", l11b);
  const g11c = await ADM("PUT", `/leads/${l11b.data.id}`, { kind: "odnowienie" });
  ok("G11-3: PUT kind=odnowienie na „wizji” → etap cofnięty na „kontakt”", g11c.status === 200 && leadDb(l11b.data.id).stage === "kontakt", { g11c, stage: leadDb(l11b.data.id).stage });

  // =========================================================================
  // G12 — wygrana ze zleceniem nie idzie do kosza
  // =========================================================================
  const g12 = await A("DELETE", `/leads/${l1.data.id}`);
  ok("G12-1: DELETE wygranej ze zleceniem → 409 LEAD_HAS_ORDER", g12.status === 409 && g12.code === "LEAD_HAS_ORDER" && leadDb(l1.data.id).deletedAt == null, g12);
  const g12b = await A("DELETE", `/leads/${l10.data.id}`);
  ok("G12-2: legalnie — otwarta szansa do kosza → 200", g12b.status === 200 && leadDb(l10.data.id).deletedAt != null, g12b);

  // =========================================================================
  // G13 — NIP ≠ 10 cyfr
  // =========================================================================
  const nip13 = freshNip();
  const g13 = await A("POST", "/leads", newLeadBody("G13 za długi", "x", { prospectNip: `PL ${nip13.slice(0, 3)}-${nip13.slice(3, 6)}-${nip13.slice(6, 8)}-${nip13.slice(8)}-9` }));
  ok("G13-1: NIP z 11. cyfrą → 400 (bez obcinania)", g13.status === 400, g13);
  const g13b = await A("POST", "/leads", newLeadBody("G13 ok", "x", { prospectNip: `PL ${nip13.slice(0, 3)}-${nip13.slice(3, 6)}-${nip13.slice(6, 8)}-${nip13.slice(8)}` }));
  ok("G13-2: legalnie — „PL 123-456-78-90” → 201, NIP znormalizowany", g13b.status === 201 && g13b.data.prospectNip === nip13, g13b);

  // =========================================================================
  // I1 — „Wprowadź do kartoteki” po edycji zlecenia bierze aktualne dane
  // =========================================================================
  const ci = contractor("Klient I", null);
  const oi1 = objectWith(ci.id, "Obiekt I1", null, 8, { monthlyZdw: 400 });
  const li1 = await ADM("POST", "/leads", existingLeadBody("I1", ci.id, oi1.id, { cameraCount: 12 }));
  const wi1 = await ADM("POST", `/leads/${li1.data.id}/win`, { noOffer: true, ...winBase, cameraCount: 12, monthlyAmount: 600, contractLengthMonths: 24 });
  ok("I1-0: wygrana rozbudowy → zlecenie „zmiana”", wi1.status === 201 && orderDb(wi1.data.orderId)?.kind === "zmiana", wi1);
  const oI1 = orderDb(wi1.data.orderId)!;
  const putI1 = await OFFICE("PUT", `/orders/${oI1.id}`, {
    expectedUpdatedAt: oI1.updatedAt,
    monthlyAmount: 750,
    cameraCount: 16,
    objectServices: [
      { service: "kamery", startDate: today, cameraCount: 16 },
      { service: "sswin", startDate: today },
    ],
  });
  ok("I1-1: PUT /orders (750 zł, 16 kamer, +SSWiN) → 200", putI1.status === 200, putI1);
  const gI1 = await OFFICE("GET", `/orders/${oI1.id}`);
  const aft = gI1.data?.serviceChanges?.after;
  ok("I1-2: GET /orders: „po zmianie” = 16 kamer, ZDW 750, z SSWiN", aft?.cameraCount === 16 && aft?.monthlyZdw === 750 && aft?.services?.includes("sswin"), gI1.data?.serviceChanges);
  const apI1 = await OFFICE("POST", `/orders/${oI1.id}/apply-to-object`, {});
  const oi1a = objRow(oi1.id);
  ok("I1-3: apply → kartoteka 16 kamer, ZDW 750, SSWiN", apI1.status === 200 && oi1a.cameraCount === 16 && oi1a.monthlyZdw === 750 && oi1a.hasSswin === true, { apI1, oi1a });

  // =========================================================================
  // I2 — anulowane zlecenie nie wchodzi do kartoteki
  // =========================================================================
  const oi2 = objectWith(ci.id, "Obiekt I2", null, 4, { monthlyZdw: 200 });
  const li2 = await ADM("POST", "/leads", existingLeadBody("I2", ci.id, oi2.id, { cameraCount: 10 }));
  const wi2 = await ADM("POST", `/leads/${li2.data.id}/win`, { noOffer: true, ...winBase, cameraCount: 10, monthlyAmount: 500, contractLengthMonths: 12 });
  const oI2 = orderDb(wi2.data.orderId)!;
  const st2 = await OFFICE("PATCH", `/orders/${oI2.id}/status`, { status: "cancelled", expectedUpdatedAt: oI2.updatedAt });
  const apI2 = await OFFICE("POST", `/orders/${oI2.id}/apply-to-object`, {});
  ok("I2-1: apply anulowanego → 409 ORDER_CANCELLED, obiekt bez zmian", st2.status === 200 && apI2.status === 409 && apI2.code === "ORDER_CANCELLED" && objRow(oi2.id).cameraCount === 4 && objRow(oi2.id).monthlyZdw === 200, apI2);

  // =========================================================================
  // I3 — zlecenie biura na istniejący obiekt → „Wprowadź do kartoteki”
  // =========================================================================
  const oi3 = objectWith(ci.id, "Obiekt I3", null, 4, { monthlyZdw: 200 });
  const officeOrder = (extra: Record<string, unknown>) => ({
    requesterName: "Jan Biuro",
    requesterPhone: "600200300",
    requesterEmail: "jan@example.invalid",
    payerContractorId: ci.id,
    objectId: oi3.id,
    objectName: `${PREFIX} Obiekt I3`,
    contactPerson: "Jan Biuro",
    contactPhone: "600200300",
    isCameraInstallation: true,
    cameraCount: 12,
    monthlyAmount: 900,
    contractLengthMonths: 24,
    serviceStartDate: today,
    objectServices: [
      { service: "kamery", startDate: today, cameraCount: 12 },
      { service: "gi", startDate: today },
    ],
    ...extra,
  });
  const pI3 = await OFFICE("POST", "/orders", officeOrder({}));
  const oI3 = pI3.data?.id ? orderDb(pI3.data.id) : undefined;
  ok("I3-1: zlecenie biura na istniejący obiekt → 201, kind „zmiana” z migawką, obiekt bez zmian",
    pI3.status === 201 && oI3?.kind === "zmiana" && !!oI3?.serviceChanges && objRow(oi3.id).cameraCount === 4, { pI3, oI3 });
  const apI3 = await OFFICE("POST", `/orders/${pI3.data?.id}/apply-to-object`, {});
  ok("I3-2: apply → 12 kamer, GI w kartotece", apI3.status === 200 && objRow(oi3.id).cameraCount === 12 && objRow(oi3.id).hasGi === true, { apI3, obj: objRow(oi3.id) });
  const ci3b = contractor("Inny płatnik I3", null);
  const pI3b = await OFFICE("POST", "/orders", officeOrder({ payerContractorId: ci3b.id }));
  ok("I3-3: płatnik ≠ właściciel obiektu → 400 ORDER_PAYER_NOT_OWNER", pI3b.status === 400 && pI3b.code === "ORDER_PAYER_NOT_OWNER", pI3b);
  const pI3c = await OFFICE("POST", "/orders", officeOrder({ objectId: undefined, createObject: true, objectInstallationType: "new", objectName: `${PREFIX} Obiekt I3 nowy` }));
  ok("I3-4: legalnie — zlecenie biura z nowym obiektem → 201", pI3c.status === 201 && pI3c.createdObject !== false, pI3c);

  // =========================================================================
  // I6 — wprowadzenie z datą przyszłą nie zmienia dzisiejszego stanu
  // =========================================================================
  const oi6 = objectWith(ci.id, "Obiekt I6", null, 4, { monthlyZdw: 400 });
  const li6 = await ADM("POST", "/leads", existingLeadBody("I6", ci.id, oi6.id, { cameraCount: 12 }));
  const wi6 = await ADM("POST", `/leads/${li6.data.id}/win`, { noOffer: true, ...winBase, serviceStartDate: plusDays(90), cameraCount: 12, monthlyAmount: 700, contractLengthMonths: 12 });
  ok("I6-0: wygrana z datą zmiany za 90 dni → 201", wi6.status === 201, wi6);
  const apI6 = await OFFICE("POST", `/orders/${wi6.data?.orderId}/apply-to-object`, {});
  ok("I6-1: apply przed datą zmiany → 409 APPLY_BEFORE_EFFECTIVE, dziś bez zmian (kwota, kamery, okresy)",
    apI6.status === 409 && apI6.code === "APPLY_BEFORE_EFFECTIVE" && objRow(oi6.id).monthlyZdw === 400 && objRow(oi6.id).cameraCount === 4 && periodsOf(oi6.id).length === 1, apI6);
  const apI6b = await OFFICE("POST", `/orders/${wi6.data?.orderId}/apply-to-object`, { confirmEarly: true });
  ok("I6-2: legalnie — świadome wcześniejsze wprowadzenie (confirmEarly) → 200, okres od daty zmiany",
    apI6b.status === 200 && objRow(oi6.id).monthlyZdw === 700 && periodsOf(oi6.id).some((p) => p.startDate === plusDays(90)), apI6b);
} finally {
  cleanup();
}

console.log(failures === 0 ? "\nWSZYSTKO OK" : `\n${failures} BŁĘDÓW`);
process.exit(failures === 0 ? 0 : 1);
