/**
 * Pipeline leadów — Faza 2, agent R3: poprawki po 2. przeglądzie adwersarza
 * (docs/PIPELINE-FAZA-2-PRZEGLAD.md). Każdy blok = znalezisko z przeglądu (najpierw
 * odtworzenie, potem oczekiwane zachowanie). Trasy przez `app.request` z PRAWDZIWYM
 * `tabPermissionGuard`:
 *   K2-1 — zapis kartoteki z modułu handlowego tylko dla opiekuna albo biura
 *          (odnowienie, ręczne `changes`, PATCH object, contact-from-contractor, kontakty przy wygranej),
 *   W2-1 — „Wprowadź do kartoteki” liczy różnicę względem AKTUALNEGO obiektu (409 + potwierdzenie),
 *   W2-2 — wyścig dwóch wygranych odnowienia,
 *   W2-3 — odnowienie przedłuża okresy usług,
 *   W2-4 — abonament GI na własnej linii (oferta → zlecenie → obiekt → analityka),
 *   drobne: D-1 (pinezka), D-3 (technik a etap szansy), D-4 (data wstecz), D-5, D-7, D-8, D-9, D-10,
 *           D8 i D9 z 1. rundy.
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-pipeline-faza2-review.ts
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
import companiesRoutes from "../src/routes/companies.js";
import analyticsRoutes from "../src/routes/analytics.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { syncObjectServiceFlags } from "../src/lib/object-services.js";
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
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1200)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__PF2RV_TEST__";

function cleanup(): void {
  const leadIds = db.select({ id: schema.leads.id }).from(schema.leads).where(like(schema.leads.title, `%${PREFIX}%`)).all().map((r) => r.id);
  const contractorIds = db.select({ id: schema.contractors.id }).from(schema.contractors).where(like(schema.contractors.name, `%${PREFIX}%`)).all().map((r) => r.id);
  const offerConds = [like(schema.offers.number, `${PREFIX}%`), like(schema.offers.site, `%${PREFIX}%`)];
  if (leadIds.length) offerConds.push(inArray(schema.offers.leadId, leadIds));
  const offerIds = db.select({ id: schema.offers.id }).from(schema.offers).where(or(...offerConds)).all().map((r) => r.id);
  if (offerIds.length) {
    db.update(schema.offers).set({ orderId: null }).where(inArray(schema.offers.id, offerIds)).run();
    db.delete(schema.offerTextBlocks).where(inArray(schema.offerTextBlocks.offerId, offerIds)).run();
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

// ---------------------------------------------------------------------------
// Fikstury
// ---------------------------------------------------------------------------

function makeUser(suffix: string, permissions: PermissionMap, role: "user" | "admin" = "user"): User {
  return db
    .insert(schema.users)
    .values({ email: `${PREFIX}${suffix}@example.invalid`, passwordHash: "x", displayName: `${PREFIX}${suffix}`, role, permissions: JSON.stringify(permissions) })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; missing?: string[]; missingItems?: any[]; [k: string]: any };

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
  app.route("/api/companies", companiesRoutes);
  app.route("/api/analytics", analyticsRoutes);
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
const userB = makeUser("repB", SALES);
const mgr = makeUser("mgr", { ...SALES, "handlowy/wszystkie": "view" });
const mgrObj = makeUser("mgrobj", { ...SALES, "handlowy/wszystkie": "view", objects: "edit" });
const office = makeUser("office", { orders: "edit", objects: "edit" });
const tech = makeUser("tech", { "technical/oferty": "edit" });
const admin = makeUser("admin", {}, "admin");
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${PREFIX}A`, userId: userA.id }).returning().get();
const spB = db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${PREFIX}B`, userId: userB.id }).returning().get();
db.insert(schema.salespeople).values({ firstName: "Marek", lastName: `${PREFIX}M`, userId: mgr.id }).run();

const A = clientFor(userA);
const B = clientFor(userB);
const MGR = clientFor(mgr);
const MGRX = clientFor(mgrObj);
const OFFICE = clientFor(office);
const T = clientFor(tech);
const ADM = clientFor(admin);

function contractor(label: string, sp: number | null, extra: Partial<typeof schema.contractors.$inferInsert> = {}) {
  return db
    .insert(schema.contractors)
    .values({ name: `${PREFIX} ${label}`, nip: freshNip(), salespersonId: sp, phone: "322000000", email: "biuro@example.invalid", ...extra })
    .returning()
    .get();
}
function objectWith(
  contractorId: number,
  label: string,
  sp: number | null,
  periods: { service: string; cameraCount?: number; endDate?: string; startDate?: string }[],
  extra: Partial<typeof schema.objects.$inferInsert> = {}
) {
  const o = db
    .insert(schema.objects)
    .values({ contractorId, name: `${PREFIX} ${label}`, type: "monitoring", installationType: "new", salespersonId: sp, address: "ul. Testowa 1", ...extra })
    .returning()
    .get();
  for (const p of periods) {
    db.insert(schema.objectServices)
      .values({ objectId: o.id, service: p.service as "kamery", startDate: p.startDate ?? "2024-01-01", endDate: p.endDate ?? null, cameraCount: p.cameraCount ?? null })
      .run();
  }
  syncObjectServiceFlags(db, o.id);
  return db.select().from(schema.objects).where(eq(schema.objects.id, o.id)).get()!;
}
const objRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
/**
 * bughunt-11 I6 (Ekipa A2): cache flag (`has_*`, `camera_count`) to stan „na dziś” — zmiana od
 * 2027-01-01 wprowadzona wcześniej (`confirmEarly`) wchodzi do cache w dniu startu (sync dzienny).
 * `objAt` = obiekt po syncu z tego dnia (zmiana „dojrzała”).
 */
const objAt = (id: number, day = "2027-01-01") => {
  syncObjectServiceFlags(db, id, day);
  return objRow(id);
};
const leadDb = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const periodsOf = (id: number) => db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, id)).all();
const histOf = (id: number) => db.select().from(schema.objectHistory).where(eq(schema.objectHistory.objectId, id)).all();
const person = { firstName: "Ola", phone: "601000111", email: "ola@example.invalid" };
const PIN = "https://www.google.com/maps?q=50.26,19.02";

let offerSeq = 0;
/** Wysłana, ważna oferta przy szansie z sekcjami (kategoria → kwota miesięczna). */
function offerWith(leadId: number, lines: { category: string; monthly: number; cameras?: number }[], extra: Partial<typeof schema.offers.$inferInsert> = {}) {
  offerSeq++;
  const o = db
    .insert(schema.offers)
    .values({ number: `${PREFIX}-OF-${offerSeq}`, date: "2026-11-20", validUntil: "2027-12-31", status: "sent", leadId, contractMonths: 24, ...extra })
    .returning()
    .get();
  for (const l of lines) {
    const sec = db
      .insert(schema.offerSections)
      .values({ offerId: o.id, category: l.category as "cctv", title: `${PREFIX} ${l.category}`, params: JSON.stringify(l.cameras ? { cameras: l.cameras } : {}) })
      .returning()
      .get();
    db.insert(schema.offerItems)
      .values({ offerId: o.id, sectionId: sec.id, source: "manual", name: `${PREFIX} ${l.category}`, qty: 1, unitPrice: l.monthly, unitCost: 1, billing: "monthly", kind: "labour" })
      .run();
  }
  return o;
}

try {
  // =========================================================================
  // K2-1. Odnowienie na obiekcie spoza portfela
  // =========================================================================
  const cB = contractor("Klient B", spB.id, { contactPerson: "Ewa Bebe", phone: "322999888", email: "ewa@example.invalid" });
  const oB = objectWith(cB.id, "Obiekt B", spB.id, [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 900, expectedEndDate: "2027-06-30" });
  const renB = await A("POST", "/leads", {
    title: `${PREFIX} Odnowienie cudze`, contractorId: cB.id, contractorNip: cB.nip, objectId: oB.id, kind: "odnowienie", contact: person,
  });
  ok("K2-1a: szansę odnowienia u klienta B (po NIP-ie) założyć wolno → 201", renB.status === 201, renB);
  const renBPre = await A("GET", `/leads/${renB.data.id}/win-prefill?noOffer=1`);
  // [zm. R5, W4-1b] odnowienie zapisuje wyłącznie biuro — każde konto handlowe dostaje RENEWAL_NEEDS_OFFICE.
  ok("K2-1b [R5]: win-prefill: writeBlock RENEWAL_NEEDS_OFFICE z komunikatem", renBPre.data?.writeBlock?.code === "RENEWAL_NEEDS_OFFICE" && renBPre.data.writeBlock.message === "Zmianę warunków na obiekcie zatwierdza biuro — przekaż szansę do zatwierdzenia", renBPre.data?.writeBlock);
  const renBWin = await A("POST", `/leads/${renB.data.id}/win`, {
    noOffer: true, serviceStartDate: "2026-12-01", contractLengthMonths: 12, monthlyAmount: 900, changes: { monthlyZdw: 0, expectedEndDate: "2026-12-31" },
  });
  ok("K2-1c [R5]: A: wygrana odnowienia obiektu B → 403 RENEWAL_NEEDS_OFFICE", renBWin.status === 403 && renBWin.code === "RENEWAL_NEEDS_OFFICE" && renBWin.error === "Zmianę warunków na obiekcie zatwierdza biuro — przekaż szansę do zatwierdzenia", renBWin);
  ok("K2-1d: obiekt B bez zmian (ZDW 900, koniec 2027-06-30), szansa nie wygrana", objRow(oB.id).monthlyZdw === 900 && objRow(oB.id).expectedEndDate === "2027-06-30" && leadDb(renB.data.id).stage !== "wygrany" && !leadDb(renB.data.id).wonChanges, objRow(oB.id));

  // Klient „niczyj” (bez opiekuna) nie wystarcza do zapisu kartoteki.
  const cN = contractor("Klient niczyj", null);
  const oN = objectWith(cN.id, "Obiekt niczyj", null, [{ service: "sswin" }], { monthlyZdw: 200, expectedEndDate: "2026-12-31" });
  const renN = await A("POST", "/leads", { title: `${PREFIX} Odnowienie niczyje`, contractorId: cN.id, contractorNip: cN.nip, objectId: oN.id, kind: "odnowienie", contact: person });
  const renNWin = await A("POST", `/leads/${renN.data.id}/win`, { noOffer: true, serviceStartDate: "2027-01-01", contractLengthMonths: 12, monthlyAmount: 250 });
  ok("K2-1e: klient niczyj — szansa 201, wygrana-odnowienie 403, obiekt bez zmian", renN.status === 201 && renNWin.status === 403 && renNWin.code === "RENEWAL_NEEDS_OFFICE" && objRow(oN.id).monthlyZdw === 200, renNWin);

  // Kierownik (handlowy/wszystkie) — wolno; ręczne `changes` wymagają `objects: edit`.
  const renM = await MGR("POST", "/leads", { title: `${PREFIX} Odnowienie kierownik`, contractorId: cB.id, objectId: oB.id, kind: "odnowienie", contact: person });
  // [R5, W4-1b] Odnowienie bez `objects: edit` — zawsze 403 RENEWAL_NEEDS_OFFICE (dawne RENEWAL_NEEDS_OFFER usunięte).
  const renMOffer = offerWith(renM.data.id, [{ category: "cctv", monthly: 950 }], { contractMonths: 12 });
  const renMOv = await MGR("POST", `/leads/${renM.data.id}/win`, { offerId: renMOffer.id, serviceStartDate: "2026-12-01", changes: { monthlyZdw: 100 } });
  ok("K2-1f [R5]: kierownik bez `objects: edit`: ręczne changes → 403 RENEWAL_NEEDS_OFFICE", renMOv.status === 403 && renMOv.code === "RENEWAL_NEEDS_OFFICE" && objRow(oB.id).monthlyZdw === 900, renMOv);
  const renMNo = await MGR("POST", `/leads/${renM.data.id}/win`, { offerId: renMOffer.id, serviceStartDate: "2026-12-01", contractLengthMonths: 12, monthlyAmount: 950, changes: {} });
  ok("K2-1g [R5]: kierownik bez `objects: edit`, wartości z oferty → nadal 403 RENEWAL_NEEDS_OFFICE, ZDW 900", renMNo.status === 403 && renMNo.code === "RENEWAL_NEEDS_OFFICE" && objRow(oB.id).monthlyZdw === 900, renMNo);
  const renMOk = await ADM("POST", `/leads/${renM.data.id}/win`, { offerId: renMOffer.id, serviceStartDate: "2026-12-01", contractLengthMonths: 12, monthlyAmount: 950, changes: {} });
  ok("K2-1g2 [R5]: biuro (admin): odnowienie obiektu B (changes = wyliczenie) → 201, ZDW 950", renMOk.status === 201 && objRow(oB.id).monthlyZdw === 950, renMOk);

  // Opiekun A: ręczne obniżenie kwoty → 403; MGRX (objects: edit) → wolno.
  const cA = contractor("Klient A", spA.id, { contactPerson: "Adam Aaa" });
  db.insert(schema.contacts).values({ contractorId: cA.id, firstName: "Piotr", lastName: `${PREFIX}A`, phone: "602000000", email: "piotr@example.invalid", isPrimary: true }).run();
  const oA = objectWith(cA.id, "Obiekt A", spA.id, [{ service: "sswin" }], { monthlyZdw: 300, expectedEndDate: "2026-12-31" });
  const renA = await A("POST", "/leads", { title: `${PREFIX} Odnowienie A`, contractorId: cA.id, objectId: oA.id, kind: "odnowienie", contact: person });
  const renAPre = await A("GET", `/leads/${renA.data.id}/win-prefill?noOffer=1`);
  ok("K2-1h [R5]: opiekun: writeBlock RENEWAL_NEEDS_OFFICE, canEditChanges false", renAPre.data.writeBlock?.code === "RENEWAL_NEEDS_OFFICE" && renAPre.data.canEditChanges === false, renAPre.data?.writeBlock);
  const renAOffer = offerWith(renA.data.id, [{ category: "sswin", monthly: 330 }], { contractMonths: 12 });
  const renAOv = await A("POST", `/leads/${renA.data.id}/win`, { offerId: renAOffer.id, serviceStartDate: "2027-01-01", changes: { monthlyZdw: 0 } });
  ok("K2-1i: opiekun bez objects:edit — changes {monthlyZdw:0} → 403, obiekt bez zmian", renAOv.status === 403 && renAOv.code === "RENEWAL_NEEDS_OFFICE" && objRow(oA.id).monthlyZdw === 300, renAOv);
  const oX = objectWith(cA.id, "Obiekt X", spA.id, [{ service: "sswin" }], { monthlyZdw: 300 });
  const renX = await MGRX("POST", "/leads", { title: `${PREFIX} Odnowienie X`, contractorId: cA.id, objectId: oX.id, kind: "odnowienie", contact: person });
  const renXWin = await MGRX("POST", `/leads/${renX.data.id}/win`, { noOffer: true, serviceStartDate: "2027-01-01", contractLengthMonths: 12, monthlyAmount: 330, changes: { monthlyZdw: 280 } });
  ok("K2-1j: kierownik z objects:edit — ręczne changes → 201, ZDW 280", renXWin.status === 201 && objRow(oX.id).monthlyZdw === 280, renXWin);

  // PATCH /leads/:id/object na obiekcie spoza portfela → zapis NA SZANSIE.
  const oB2 = objectWith(cB.id, "Obiekt B2 pusty", spB.id, [{ service: "kamery", cameraCount: 2 }], { address: null });
  const roz = await A("POST", "/leads", { title: `${PREFIX} Rozbudowa cudza`, contractorId: cB.id, contractorNip: cB.nip, objectId: oB2.id, kind: "rozbudowa", services: ["kamery"], contact: person });
  const pObj = await A("PATCH", `/leads/${roz.data.id}/object`, { city: "Hakowo", objectKind: "Inne", mapsUrl: PIN });
  ok("K2-1k: PATCH object (obiekt B) → 200 savedOn=lead, kartoteka bez zmian", pObj.status === 200 && pObj.data.savedOn === "lead" && objRow(oB2.id).city === null && objRow(oB2.id).objectKind === null && objRow(oB2.id).mapsUrl === null, { pObj, obj: objRow(oB2.id) });
  ok("K2-1l: …dane na szansie, bramka „wizja” spełniona pinezką z szansy", leadDb(roz.data.id).mapsUrl === PIN && leadDb(roz.data.id).objectKind === "Inne" &&
    !pObj.data.lead.readiness.missing.some((m: { key: string }) => m.key === "objectPin"), pObj.data?.lead?.readiness);
  const fillOwn = await A("PATCH", `/leads/${renA.data.id}/object`, { objectKind: "Teren budowy" });
  ok("K2-1m: PATCH object na obiekcie własnym → kartoteka (savedOn=object)", fillOwn.status === 200 && fillOwn.data.savedOn === "object" && objRow(oA.id).objectKind === "Teren budowy", fillOwn);

  // contact-from-contractor u klienta B → osoba tylko na szansie.
  const cf = await A("POST", `/leads/${roz.data.id}/contact-from-contractor`);
  ok("K2-1n: contact-from-contractor (klient B) → kontakt bez contractorId (savedOn=lead)", cf.status === 201 && cf.data.savedOn === "lead" && cf.data.contact.contractorId === null && cf.data.contact.leadId === roz.data.id, cf);
  ok("K2-1o: kartoteka klienta B bez osób dopisanych przez A (ani z POST /leads, ani z automatu)",
    db.select().from(schema.contacts).where(and(eq(schema.contacts.contractorId, cB.id), eq(schema.contacts.createdBy, userA.id))).all().length === 0);

  // Wygrana w trybie zlecenia (rozbudowa obiektu B): kontakty szansy nie lądują w kartotece B.
  const rozW = await A("POST", `/leads/${roz.data.id}/win`, { noOffer: true, serviceStartDate: "2027-01-01", cameraCount: 4, monthlyAmount: 100, contractLengthMonths: 12 });
  ok("K2-1p: rozbudowa u klienta B → 201 (zlecenie), kartoteka obiektu bez zmian", rozW.status === 201 && rozW.data.mode === "order" && objRow(oB2.id).cameraCount === 2, rozW);
  ok("K2-1q: kontakty szansy nie przepięte do klienta B", db.select().from(schema.contacts).where(eq(schema.contacts.leadId, roz.data.id)).all().every((c) => c.contractorId === null && c.objectId === null));
  ok("K2-1r: handlowiec nie wprowadza do kartoteki (apply-to-object) → 403", (await A("POST", `/orders/${rozW.data.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */)).status === 403);

  // =========================================================================
  // D-1. Pinezka
  // =========================================================================
  const badLat = await A("PATCH", `/leads/${renA.data.id}/object`, { lat: 999, lng: -999 });
  ok("D-1a: PATCH object lat=999 → 400", badLat.status === 400 && objRow(oA.id).latitude === null, badLat);
  const badUrl = await A("PATCH", `/leads/${renA.data.id}/object`, { mapsUrl: "javascript:alert(1)" });
  ok("D-1b: PATCH object mapsUrl spoza Google Maps → 400", badUrl.status === 400 && objRow(oA.id).mapsUrl === null, badUrl);
  ok("D-1c: PUT /leads mapsUrl spoza Google Maps → 400", (await A("PUT", `/leads/${renA.data.id}`, { mapsUrl: "https://evil.example/x" })).status === 400);
  ok("D-1d: PUT /leads lng=200 → 400", (await A("PUT", `/leads/${renA.data.id}`, { lat: 50, lng: 200 })).status === 400);
  ok("D-1e: PUT /leads poprawna pinezka → 200", (await A("PUT", `/leads/${renA.data.id}`, { mapsUrl: PIN })).status === 200);

  // =========================================================================
  // W2-2. Wyścig dwóch wygranych odnowienia
  // =========================================================================
  const oR = objectWith(cA.id, "Obiekt wyścig", spA.id, [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
  const race = await A("POST", "/leads", { title: `${PREFIX} Wyścig`, contractorId: cA.id, objectId: oR.id, kind: "odnowienie", contact: person });
  // bughunt-11 G7: odnowienie nie zwiększa liczby kamer — wyścig na samej kwocie (8 kamer bez zmian).
  const mk = (n: number) => ({ noOffer: true, serviceStartDate: "2026-12-01", contractLengthMonths: 12, monthlyAmount: 400 + n, cameraCount: 8, objectServices: [{ service: "kamery", startDate: "2026-12-01", cameraCount: 8 }] });
  // [R4] Wartości spoza oferty → konto z `objects: edit` (MGRX widzi wszystkie szanse).
  const [r1, r2] = await Promise.all([MGRX("POST", `/leads/${race.data.id}/win`, mk(12)), MGRX("POST", `/leads/${race.data.id}/win`, mk(16))]);
  const st = [r1.status, r2.status].sort();
  const camSum = periodsOf(oR.id).filter((p) => p.service === "kamery").reduce((s, p) => s + (p.cameraCount ?? 0), 0);
  ok("W2-2a: dwie równoległe wygrane → 201 + 409", st[0] === 201 && st[1] === 409, [r1.status, r1.error, r2.status, r2.error]);
  ok("W2-2b: obiekt: jedna zmiana (ZDW 412 albo 416, kamery bez zmian), 1 wpis historii", (objRow(oR.id).monthlyZdw === 412 || objRow(oR.id).monthlyZdw === 416) && camSum === 8 && histOf(oR.id).length === 1, { camSum, zdw: objRow(oR.id).monthlyZdw, h: histOf(oR.id).length });

  // =========================================================================
  // W2-3. Odnowienie przedłuża okresy
  // =========================================================================
  const oE = objectWith(cA.id, "Obiekt z końcem", spA.id, [
    { service: "kamery", cameraCount: 4, endDate: "2026-12-31" },
    { service: "sswin", startDate: "2023-01-01", endDate: "2025-06-30" },
  ], { monthlyZdw: 300, expectedEndDate: "2026-12-31" });
  const renE = await A("POST", "/leads", { title: `${PREFIX} Odnowienie z końcem`, contractorId: cA.id, objectId: oE.id, kind: "odnowienie", contact: person });
  const renEWin = await MGRX("POST", `/leads/${renE.data.id}/win`, { noOffer: true, serviceStartDate: "2027-01-01", contractLengthMonths: 24, monthlyAmount: 350 });
  const pe = periodsOf(oE.id);
  // bughunt-11 G3: jedna reguła końca umowy (start + N mies., jak formularz zleceń) — 2027-01-01 + 24 = 2029-01-01.
  ok("W2-3a: odnowienie → 201, koniec umowy 2029-01-01", renEWin.status === 201 && objRow(oE.id).expectedEndDate === "2029-01-01", renEWin);
  ok("W2-3b: okres kamer przedłużony do nowego końca umowy", pe.some((p) => p.service === "kamery" && p.endDate === "2029-01-01"), pe);
  ok("W2-3c: okres zakończony wcześniej (SSWiN 2025-06-30) nietknięty", pe.some((p) => p.service === "sswin" && p.endDate === "2025-06-30"), pe);
  ok("W2-3d: historia obiektu wspomina przedłużenie", histOf(oE.id).some((h) => /przedłużone/.test(h.description ?? "")), histOf(oE.id).map((h) => h.description));

  // =========================================================================
  // W2-1. „Wprowadź do kartoteki” względem AKTUALNEGO obiektu
  // =========================================================================
  const rozWin = async (objectId: number, title: string, cams: number, monthly: number, extraSvc: string[] = []) => {
    const l = await A("POST", "/leads", {
      title: `${PREFIX} ${title}`, contractorId: cA.id, objectId, kind: "rozbudowa", services: ["kamery", ...extraSvc], cameraCount: cams,
      estimatedMonthly: monthly, contractMonths: 36, serviceStartDate: "2027-01-01", contact: person,
    });
    return A("POST", `/leads/${l.data.id}/win`, { noOffer: true });
  };
  // (a) dwie rozbudowy z KD przed jakimkolwiek wprowadzeniem
  const oW = objectWith(cA.id, "Obiekt 8 kamer", spA.id, [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
  const x1 = await rozWin(oW.id, "roz 12", 12, 550, ["kd"]);
  const x2 = await rozWin(oW.id, "roz 10", 10, 500, ["kd"]);
  ok("W2-1a0: obie wygrane → 201, migawka z objectId", x1.status === 201 && x2.status === 201 && x1.data.changes.objectId === oW.id, [x1.status, x2.status, x1.data?.changes?.objectId]);
  const a1 = await OFFICE("POST", `/orders/${x1.data.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  const oWtoday = objRow(oW.id);
  ok("W2-1a1-I6: [A2] dziś (przed 2027-01-01) cache bez zmian: 8 kamer, bez KD", oWtoday.cameraCount === 8 && oWtoday.hasKd === false, oWtoday);
  ok("W2-1a1: pierwsze wprowadzenie (migawka aktualna) → 200: 12 kamer, KD (od dnia startu)", a1.status === 200 && objAt(oW.id).cameraCount === 12 && objAt(oW.id).hasKd === true, a1);
  const a2 = await OFFICE("POST", `/orders/${x2.data.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  ok("W2-1a2: drugie → 409 SNAPSHOT_STALE z aktualnym stanem, nową różnicą i tokenem", a2.status === 409 && a2.code === "SNAPSHOT_STALE" && a2.current?.cameraCount === 12 && typeof a2.stateToken === "string" &&
    !a2.changes.ops.some((o: { op: string }) => o.op === "add" || o.op === "cameras") && a2.changes.after.monthlyZdw === 500, a2);
  const a2bad = await OFFICE("POST", `/orders/${x2.data.orderId}/apply-to-object`, { confirmEarly: true, confirmCurrent: true, stateToken: "0000" });
  ok("W2-1a3: potwierdzenie ze złym tokenem → 409, kartoteka bez zmian", a2bad.status === 409 && objRow(oW.id).monthlyZdw === 550, a2bad);
  // [R4, D3-9] ZDW 550 → 500 to obniżka — bez `confirmReductions` 409 REDUCTIONS_NEED_CONFIRM.
  const a2red = await OFFICE("POST", `/orders/${x2.data.orderId}/apply-to-object`, { confirmEarly: true, confirmCurrent: true, stateToken: a2.stateToken });
  ok("W2-1a3b: [R4] obniżka ZDW 550 → 500 → 409 REDUCTIONS_NEED_CONFIRM, kartoteka bez zmian", a2red.status === 409 && a2red.code === "REDUCTIONS_NEED_CONFIRM" && objRow(oW.id).monthlyZdw === 550, a2red);
  const a2ok = await OFFICE("POST", `/orders/${x2.data.orderId}/apply-to-object`, { confirmEarly: true, confirmCurrent: true, stateToken: a2.stateToken, confirmReductions: true });
  const kdCount = periodsOf(oW.id).filter((p) => p.service === "kd").length;
  ok("W2-1a4: potwierdzone → 200: 12 kamer (nie 14), jeden okres KD, ZDW 500", a2ok.status === 200 && objAt(oW.id).cameraCount === 12 && kdCount === 1 && objRow(oW.id).monthlyZdw === 500, { a2ok, cams: objRow(oW.id).cameraCount, kdCount });

  // (b) obiekt bez kamer, dwa zlecenia „dodaj kamery”: 4 i 6 → 6
  const oS = objectWith(cA.id, "Obiekt SSWiN", spA.id, [{ service: "sswin" }], { monthlyZdw: 200 });
  const y1 = await rozWin(oS.id, "kam4", 4, 300);
  const y2 = await rozWin(oS.id, "kam6", 6, 300);
  await OFFICE("POST", `/orders/${y1.data.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  const b2 = await OFFICE("POST", `/orders/${y2.data.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  const b2ok = await OFFICE("POST", `/orders/${y2.data.orderId}/apply-to-object`, { confirmEarly: true, confirmCurrent: true, stateToken: b2.stateToken });
  ok("W2-1b: 4 potem 6 kamer → 409, po potwierdzeniu +2 → 6 kamer (nie 10)", b2.status === 409 && b2ok.status === 200 && objAt(oS.id).cameraCount === 6, { b2: b2.status, cams: objRow(oS.id).cameraCount });

  // (c) ręczna zmiana biura (OFI, dzierżawa) między wygraną a wprowadzeniem
  const o3 = objectWith(cA.id, "Obiekt 3", spA.id, [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 100, monthlyOfi: 50 });
  const w3 = await rozWin(o3.id, "roz3", 4, 250);
  db.update(schema.objects).set({ monthlyOfi: 80, monthlyRental: 40 }).where(eq(schema.objects.id, o3.id)).run();
  const c3 = await OFFICE("POST", `/orders/${w3.data.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  const c3ok = await OFFICE("POST", `/orders/${w3.data.orderId}/apply-to-object`, { confirmEarly: true, confirmCurrent: true, stateToken: c3.stateToken });
  ok("W2-1c: ręczne OFI 80 i dzierżawa 40 zostają, zmienia się tylko linia ze zlecenia", c3.status === 409 && c3ok.status === 200 && objRow(o3.id).monthlyOfi === 80 && objRow(o3.id).monthlyRental === 40 &&
    objRow(o3.id).monthlyZdw === w3.data.changes.after.monthlyZdw && objAt(o3.id).cameraCount === 4, { c3: c3.status, obj: objRow(o3.id), after: w3.data?.changes?.after });

  // (d) PUT /orders zmienia obiekt po wygranej → 409, wprowadzenie dopiero po potwierdzeniu
  const o4 = objectWith(cA.id, "Obiekt 4", spA.id, [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 100 });
  const o5 = objectWith(cA.id, "Obiekt 5 inny", spA.id, [{ service: "sswin" }], { monthlyZdw: 999 });
  const w4 = await rozWin(o4.id, "roz4", 5, 150);
  const ord4 = db.select().from(schema.orders).where(eq(schema.orders.id, w4.data.orderId)).get()!;
  const put4 = await OFFICE("PUT", `/orders/${ord4.id}`, { objectId: o5.id, expectedUpdatedAt: ord4.updatedAt });
  const d4 = await OFFICE("POST", `/orders/${ord4.id}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  ok("W2-1d1: zlecenie przepięte na inny obiekt → apply 409 (powód: inny obiekt), obiekt 5 bez zmian", put4.status === 200 && d4.status === 409 && (d4.reasons ?? []).some((r: string) => /inny obiekt/.test(r)) &&
    objRow(o5.id).monthlyZdw === 999 && periodsOf(o5.id).length === 1, { put4: put4.status, d4 });
  const d4ok = await OFFICE("POST", `/orders/${ord4.id}/apply-to-object`, { confirmEarly: true, confirmCurrent: true, stateToken: d4.stateToken, confirmReductions: true });
  ok("W2-1d2: po potwierdzeniu — na AKTUALNY obiekt zlecenia", d4ok.status === 200 && d4ok.data.objectId === o5.id && objAt(o5.id).hasCameras === true, d4ok);
  ok("D-7: apply-to-object podbija orders.updated_at", db.select().from(schema.orders).where(eq(schema.orders.id, ord4.id)).get()!.updatedAt !== ord4.updatedAt);

  // =========================================================================
  // W2-4. GI na własnej linii
  // =========================================================================
  const gLead = await A("POST", "/leads", {
    title: `${PREFIX} GI nowy obiekt`, prospectName: `${PREFIX} Prospekt GI`, prospectNip: freshNip(), prospectPhone: "600999888", contact: person,
    services: ["kamery", "gi"], objectKind: "Inne", mapsUrl: PIN, address: "ul. Gi 1", city: "Katowice", installationType: "new", plannedObjectName: `${PREFIX} Obiekt GI`,
  });
  const gOffer = offerWith(gLead.data.id, [{ category: "cctv", monthly: 300, cameras: 4 }, { category: "gi", monthly: 200 }]);
  const gPre = await A("GET", `/leads/${gLead.data.id}/win-prefill?offerId=${gOffer.id}`);
  ok("W2-4a: prefill: monthlyAmount 500, monthlyGi 200 (z sekcji „gi”), źródło offer", gPre.data?.values?.monthlyAmount === 500 && gPre.data.values.monthlyGi === 200 && gPre.data.sources.monthlyGi === "offer", gPre.data?.values);
  const gWin = await A("POST", `/leads/${gLead.data.id}/win`, { offerId: gOffer.id, serviceStartDate: "2027-01-01" });
  const gObj = gWin.status === 201 ? objRow(gWin.data.objectId) : null;
  ok("W2-4b: wygrana → nowy obiekt: monthly_gi 200, ZDW 300, flaga GI", gWin.status === 201 && gObj?.monthlyGi === 200 && gObj?.monthlyZdw === 300 && gObj?.hasGi === true, { gWin, gObj });
  const objList = await OFFICE("GET", `/objects?search=${encodeURIComponent(PREFIX)}&pageSize=200`);
  ok("D-9(2): GET /objects zwraca totalMonthlyGi", typeof objList.data?.totalMonthlyGi === "number" || typeof objList.totalMonthlyGi === "number", Object.keys(objList.data ?? objList));
  const an = await ADM("GET", "/analytics/obiekty?service=gi&limit=500");
  ok("W2-4c: analityka, przekrój GI: obiekt z przychodem GI", an.status === 200 && JSON.stringify(an).includes(`${PREFIX} Obiekt GI`), { st: an.status, err: an.error });
  // Rozbudowa bez oferty: GI dopisana z kwotą linii z arkusza.
  const oG = objectWith(cA.id, "Obiekt + GI", spA.id, [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 400 });
  const gRoz = await A("POST", "/leads", { title: `${PREFIX} Rozbudowa o GI`, contractorId: cA.id, objectId: oG.id, kind: "rozbudowa", services: ["kamery", "gi"], cameraCount: 4, contractMonths: 12, serviceStartDate: "2027-01-01", contact: person });
  const gRozWin = await A("POST", `/leads/${gRoz.data.id}/win`, { noOffer: true, monthlyAmount: 600, monthlyGi: 200 });
  ok("W2-4d: rozbudowa o GI: było → będzie ZDW 400 (bez zmian), GI 200 (nie 600 na ZDW)", gRozWin.status === 201 && gRozWin.data.changes.after.monthlyZdw === 400 && gRozWin.data.changes.after.monthlyGi === 200, gRozWin.data?.changes ?? gRozWin);
  const gApply = await OFFICE("POST", `/orders/${gRozWin.data.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  ok("W2-4e: po wprowadzeniu: monthly_gi 200, okres gi", gApply.status === 200 && objRow(oG.id).monthlyGi === 200 && objAt(oG.id).hasGi === true, gApply);

  // =========================================================================
  // D-3. Technik bez handlowy/* a etap szansy / oferta innego klienta
  // =========================================================================
  const tLead = await A("POST", "/leads", {
    title: `${PREFIX} Wizja`, prospectName: `${PREFIX} P`, prospectNip: freshNip(), prospectPhone: "600111222", contact: person,
    services: ["sswin"], objectKind: "Inne", mapsUrl: PIN, address: "ul. W 1", installationType: "new",
  });
  await A("PATCH", `/leads/${tLead.data.id}/stage`, { stage: "wizja" });
  const tOff = await T("POST", "/offers", { leadId: tLead.data.id });
  ok("D-3a: technik zakłada ofertę przy szansie → 201, etap szansy stoi (wizja)", tOff.status === 201 && leadDb(tLead.data.id).stage === "wizja", { st: tOff.status, stage: leadDb(tLead.data.id).stage });
  const aOff = await A("POST", "/offers", { leadId: tLead.data.id });
  ok("D-3b: handlowiec prowadzący szansę → etap „oferta”", aOff.status === 201 && leadDb(tLead.data.id).stage === "oferta", leadDb(tLead.data.id).stage);
  const cT = contractor("Klient technika", null);
  const tOwn = await T("POST", "/offers", { contractorId: cT.id, clientNip: cT.nip, clientName: cT.name, site: `${PREFIX} oferta T` });
  const leadOfB = await B("POST", "/leads", { title: `${PREFIX} Szansa B`, prospectName: `${PREFIX} PB`, prospectNip: freshNip(), prospectPhone: "600100200" /* bughunt-11 G10 */ });
  const tMove = await T("PUT", `/offers/${tOwn.data.id}`, { leadId: leadOfB.data.id });
  ok("D-3c: przepięcie oferty klienta T na szansę innego klienta → 400", tOwn.status === 201 && tMove.status === 400, tMove);

  // =========================================================================
  // D-4, D-5
  // =========================================================================
  const oD4 = objectWith(cA.id, "Obiekt D4", spA.id, [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 100 });
  const d4l = await A("POST", "/leads", { title: `${PREFIX} D4`, contractorId: cA.id, objectId: oD4.id, kind: "rozbudowa", services: ["kamery"], cameraCount: 3, estimatedMonthly: 120, contractMonths: 12, serviceStartDate: "2020-01-01", contact: person });
  const d4w = await A("POST", `/leads/${d4l.data.id}/win`, { noOffer: true });
  ok("D-4: zmiana na istniejącym obiekcie z datą sprzed 30 dni → 400 START_TOO_EARLY", d4w.status === 400 && d4w.code === "START_TOO_EARLY", d4w);
  const d5 = await A("POST", "/leads", { title: `${PREFIX} D5`, contractorId: cA.id, kind: "odnowienie", contact: person });
  const d5item = (d5.data?.readiness?.missing ?? []).find((m: { key: string }) => m.key === "objectId");
  ok("D-5: odnowienie bez obiektu — brak „Obiekt z kartoteki” na etapie „kontakt”", d5item?.stage === "kontakt" && d5.data.readiness.nextStage === "kontakt", d5.data?.readiness);

  const kindList = await A("GET", `/leads?q=${encodeURIComponent(PREFIX)}&kind=odnowienie&includeClosed=1&pageSize=200`);
  const kindItems = (kindList.data?.items ?? []) as { kind: string }[];
  ok("F2b: GET /leads?kind=odnowienie — tylko odnowienia", kindList.status === 200 && kindItems.length > 0 && kindItems.every((i) => i.kind === "odnowienie"), kindItems.map((i) => i.kind));
  const kindBoard = await A("GET", `/leads/board?q=${encodeURIComponent(PREFIX)}&kind=rozbudowa`);
  const boardItems = (kindBoard.data?.columns ?? []).flatMap((col: { items: { kind: string }[] }) => col.items);
  ok("F2b: GET /leads/board?kind=rozbudowa — tylko rozbudowy", kindBoard.status === 200 && boardItems.every((i: { kind: string }) => i.kind === "rozbudowa"), boardItems.map((i: { kind: string }) => i.kind));

  // =========================================================================
  // D-8 (2. runda): ścieżka flagowa PUT /objects zakłada okresy
  // =========================================================================
  const oF = objectWith(cA.id, "Obiekt flagi", spA.id, [{ service: "sswin" }]);
  const pf = await OFFICE("PUT", `/objects/${oF.id}`, { hasGi: true, hasKd: true });
  const pfServices = periodsOf(oF.id).map((p) => p.service);
  ok("D-8(2): PUT /objects {hasGi,hasKd} → okresy gi i kd, flagi zostają", pf.status === 200 && pfServices.includes("gi") && pfServices.includes("kd") && objRow(oF.id).hasGi && objRow(oF.id).hasKd, { st: pf.status, err: pf.error, pfServices });

  // =========================================================================
  // D-10, D8, D9
  // =========================================================================
  ok("D-10: GET /contractors/pick/objects → 404", (await A("GET", "/contractors/pick/objects")).status === 404);
  const own = await ADM("PATCH", "/leads/owners", { contractorId: cN.id, salespersonId: spB.id });
  const ownLog = db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "contractor"), eq(schema.activityLog.entityId, cN.id))).all();
  ok("D8: zmiana opiekuna kontrahenta → wpis w activity_log", own.status === 200 && ownLog.some((e) => e.field === "salesperson_id" && e.newValue === String(spB.id)), { own, ownLog });
  const compA = await A("GET", "/companies");
  const leak = (compA.data ?? []).some((co: Record<string, unknown>) => Object.keys(co).some((k) => /markup|contractsCount|objectsCount|notes|shareCapital/i.test(k)));
  ok("D9: /companies dla handlowca — bez narzutów, liczników i danych do umów", compA.status === 200 && Array.isArray(compA.data) && !leak, compA.data?.[0]);
  const compO = await OFFICE("GET", "/companies");
  ok("D9: /companies dla biura (objects) — pełny rekord", compO.status === 200 && (compO.data?.length === 0 || "objectsCount" in (compO.data?.[0] ?? {})), compO.data?.[0]);
} catch (err) {
  console.error("WYJĄTEK", err);
  failures++;
} finally {
  cleanup();
}

console.log(failures ? `\n${failures} test(ów) nie przeszło` : "\nWszystkie testy przeszły.");
process.exit(failures ? 1 : 0);
