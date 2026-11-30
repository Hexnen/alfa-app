/**
 * PIPELINE LEADÓW — Faza 0, „Agent O”: oferty i zlecenia
 * (kontrakt: docs/PIPELINE-FAZA-0-KONTRAKT.md, dowody: docs/PIPELINE-LEADOW-ADWERSARZ-1.md).
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-pipeline-faza0-orders.ts
 *
 * Routery `/offers` i `/orders` przez `app.request`, z podstawionym userem i PRAWDZIWYM
 * `tabPermissionGuard`. Każdy blok to regresja jednego punktu kontraktu:
 *   1. akceptacja: kwoty PO rabacie dokumentu, czas kontraktu z `contract_months`,
 *      mapowanie oferta → zlecenie w jednej funkcji (`offerToOrderFields`),
 *   2. szansa z istniejącym zleceniem → 409, bez drugiego zlecenia,
 *   3. prospekt (brak kontrahenta) → 400 z podpowiedzią, szansa nie blokuje się;
 *      kontakty szansy jako źródło osoby zlecającej,
 *   4. kontrahent i obiekt z AKTUALNEGO stanu szansy (po konwersji), nie z migawki oferty,
 *   5. `GET /offers/number/:slug` — „tylko swoje” jak po id,
 *   6. `POST`/`PUT /offers` — kontrahent i obiekt w zasięgu (cudzy tylko po NIP-ie),
 *   7. `from-monitoring` — obiekt i kontrahent projektu przechodzą na ofertę,
 *   8. `POST /orders {leadId}` — cudza szansa = 404; zlecenie nie przepina szansy na
 *      obiekt innego klienta,
 *   9. `createOrderFromInput` zapisuje `start_estimated`.
 *
 * Sprząta po sobie HARD (prefiks __PF0O__), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import ordersRoutes from "../src/routes/orders.js";
import leadsRoutes from "../src/routes/leads.js";
import offersRoutes, * as offersModule from "../src/routes/offers.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { Offer, User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  const got = cond ? "" : `\n     got: ${(JSON.stringify(extra) ?? "undefined").slice(0, 400)}`;
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${got}`);
  if (!cond) failures++;
}

const PREFIX = "__PF0O__";

// ---------------------------------------------------------------------------
// Sprzątanie
// ---------------------------------------------------------------------------

function cleanup(): void {
  const leadIds = db
    .select({ id: schema.leads.id })
    .from(schema.leads)
    .where(like(schema.leads.title, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  const contractorIds = db
    .select({ id: schema.contractors.id })
    .from(schema.contractors)
    .where(like(schema.contractors.name, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);

  const offerConds = [like(schema.offers.site, `%${PREFIX}%`), like(schema.offers.notes, `%${PREFIX}%`)];
  if (leadIds.length) offerConds.push(inArray(schema.offers.leadId, leadIds));
  if (contractorIds.length) offerConds.push(inArray(schema.offers.contractorId, contractorIds));
  const offerIds = db
    .select({ id: schema.offers.id })
    .from(schema.offers)
    .where(or(...offerConds))
    .all()
    .map((r) => r.id);
  if (offerIds.length) {
    db.update(schema.offers).set({ orderId: null }).where(inArray(schema.offers.id, offerIds)).run();
    db.delete(schema.offerTextBlocks).where(inArray(schema.offerTextBlocks.offerId, offerIds)).run();
    db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offerIds)).run();
    db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offerIds)).run();
    db.delete(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "offer"), inArray(schema.activityLog.entityId, offerIds)))
      .run();
    db.delete(schema.offers).where(inArray(schema.offers.id, offerIds)).run();
  }

  if (leadIds.length) {
    db.update(schema.leads).set({ orderId: null, objectId: null }).where(inArray(schema.leads.id, leadIds)).run();
  }
  const orderConds = [like(schema.orders.objectName, `%${PREFIX}%`)];
  if (leadIds.length) orderConds.push(inArray(schema.orders.leadId, leadIds));
  if (contractorIds.length) orderConds.push(inArray(schema.orders.payerContractorId, contractorIds));
  const orderIds = db
    .select({ id: schema.orders.id })
    .from(schema.orders)
    .where(or(...orderConds))
    .all()
    .map((r) => r.id);
  if (orderIds.length) {
    db.delete(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "order"), inArray(schema.activityLog.entityId, orderIds)))
      .run();
    db.delete(schema.orders).where(inArray(schema.orders.id, orderIds)).run();
  }
  if (leadIds.length) {
    db.delete(schema.contacts).where(inArray(schema.contacts.leadId, leadIds)).run();
    db.delete(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "lead"), inArray(schema.activityLog.entityId, leadIds)))
      .run();
    db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
  }
  db.delete(schema.monitoringProjects).where(like(schema.monitoringProjects.name, `%${PREFIX}%`)).run();
  if (contractorIds.length) {
    const objIds = db
      .select({ id: schema.objects.id })
      .from(schema.objects)
      .where(inArray(schema.objects.contractorId, contractorIds))
      .all()
      .map((r) => r.id);
    if (objIds.length) {
      db.delete(schema.activityLog).where(inArray(schema.activityLog.objectId, objIds)).run();
      db.delete(schema.objectHistory).where(inArray(schema.objectHistory.objectId, objIds)).run();
      db.delete(schema.objectServices).where(inArray(schema.objectServices.objectId, objIds)).run();
      db.delete(schema.objects).where(inArray(schema.objects.id, objIds)).run();
    }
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
    .values({
      email: `${PREFIX}${suffix}@example.invalid`,
      passwordHash: "x",
      displayName: `${PREFIX}${suffix}`,
      role,
      permissions: JSON.stringify(permissions),
    })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: any; error?: string; message?: string };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/orders", ordersRoutes);
  app.route("/api/offers", offersRoutes);
  app.route("/api/leads", leadsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    const json = (await res.json().catch(() => null)) as Omit<Res, "status"> | null;
    return { status: res.status, ...(json ?? {}) };
  };
}

const usedNips = new Set<string>();
function freshNip(): string {
  for (let base = 1_000_600_00; base < 1_001_200_00; base++) {
    for (let check = 0; check <= 9; check++) {
      const nip = `${base}${check}`;
      if (nip.length !== 10 || !validateNIP(nip) || usedNips.has(nip)) continue;
      const exists = db.select({ id: schema.contractors.id }).from(schema.contractors).where(eq(schema.contractors.nip, nip)).get();
      if (!exists) {
        usedNips.add(nip);
        return nip;
      }
    }
  }
  throw new Error("Nie udało się wygenerować wolnego NIP-u");
}

const SALES_PERMS: PermissionMap = {
  "handlowy/leady": "edit",
  "handlowy/kontakty": "edit",
  orders: "edit",
  "technical/oferty": "edit",
};

const admin = makeUser("admin", {}, "admin");
const userA = makeUser("a", SALES_PERMS);
const userB = makeUser("b", SALES_PERMS);
const ADM = clientFor(admin);
const A = clientFor(userA);
const B = clientFor(userB);

const spA = db.insert(schema.salespeople).values({ firstName: "Adam", lastName: `${PREFIX}A`, userId: userA.id }).returning().get();
const spB = db.insert(schema.salespeople).values({ firstName: "Beata", lastName: `${PREFIX}B`, userId: userB.id }).returning().get();

function makeContractor(label: string, extra: Partial<typeof schema.contractors.$inferInsert> = {}) {
  return db
    .insert(schema.contractors)
    .values({
      name: `${PREFIX} ${label}`,
      nip: freshNip(),
      contactPerson: "Jan Zlecający",
      phone: "500100200",
      email: "jan@example.invalid",
      ...extra,
    })
    .returning()
    .get();
}
function makeObject(contractorId: number, label: string) {
  return db
    .insert(schema.objects)
    .values({
      contractorId,
      name: `${PREFIX} ${label}`,
      type: "monitoring",
      installationType: "new",
    })
    .returning()
    .get();
}
function makeLead(label: string, extra: Partial<typeof schema.leads.$inferInsert> = {}) {
  return db
    .insert(schema.leads)
    .values({ title: `${PREFIX} ${label}`, stage: "oferta", createdBy: admin.id, ...extra })
    .returning()
    .get();
}
// Faza 2: szansa z kompletem do wygranej (bramka) — usługa, nowy obiekt, termin, umowa, kamery.
const ready = {
  services: ["kamery"],
  objectKind: "Inne",
  mapsUrl: "https://www.google.com/maps?q=50.1,19.1",
  address: "ul. Gotowa 1",
  installationType: "new" as const,
  serviceStartDate: "2026-12-01",
  contractMonths: 24,
  cameraCount: 4,
};
function leadRow(id: number) {
  return db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
}
function offerRow(id: number) {
  return db.select().from(schema.offers).where(eq(schema.offers.id, id)).get()!;
}
function orderRow(id: number) {
  return db.select().from(schema.orders).where(eq(schema.orders.id, id)).get()!;
}

/** Pozycje oferty wprost w bazie: abonament miesięczny i sprzęt (ręczny, bez WZ). */
function addItems(offerId: number, monthly: number, hardware: number) {
  const section = db
    .insert(schema.offerSections)
    .values({ offerId, position: 1, category: "cctv", title: `${PREFIX} sekcja` })
    .returning()
    .get();
  if (monthly) {
    db.insert(schema.offerItems)
      .values({ offerId, sectionId: section.id, position: 1, name: `${PREFIX} abonament`, kind: "other", billing: "monthly", qty: 1, unitPrice: monthly })
      .run();
  }
  if (hardware) {
    db.insert(schema.offerItems)
      .values({ offerId, sectionId: section.id, position: 2, name: `${PREFIX} kamera`, kind: "material", billing: "one_time", qty: 1, unitPrice: hardware })
      .run();
  }
}
/** Oferta „wysłana” — status wprost w bazie (wysyłka ma własne testy). */
function markSent(offerId: number) {
  db.update(schema.offers).set({ status: "sent", validUntil: null }).where(eq(schema.offers.id, offerId)).run();
}

const cA = makeContractor("Klient A", { salespersonId: spA.id });
const cB = makeContractor("Klient B", { salespersonId: spB.id });
const cNoContact = makeContractor("Klient bez kontaktu", { contactPerson: null, phone: null, email: null });
const oA = makeObject(cA.id, "Obiekt A");
const oB = makeObject(cB.id, "Obiekt B");
const oNoContact = makeObject(cNoContact.id, "Obiekt bez kontaktu");

try {
  // =========================================================================
  // 1. Kwoty po rabacie dokumentu + czas kontraktu z oferty
  // =========================================================================
  {
    const created = await ADM("POST", "/offers", {
      site: `${PREFIX} P1 obiekt`,
      contractorId: cA.id,
      discountPct: 10,
      contractMonths: 36,
      leaseMode: "y1",
      leaseAnnualRate: 12,
    });
    ok("P1: oferta utworzona", created.status === 201, created);
    const offerId = created.data.id as number;
    addItems(offerId, 1000, 12000);
    markSent(offerId);
    const detail = await ADM("GET", `/offers/${offerId}`);
    ok("P1: rabat działa w totals (900 / 108)", detail.data.totals.monthlyPriceNet === 900 && detail.data.totals.leaseMonthlyNet === 108, detail.data.totals);

    const acc = await ADM("POST", `/offers/${offerId}/accept`);
    ok("P1: akceptacja → 200", acc.status === 200, acc);
    const order = orderRow(acc.data.created.orderId);
    ok("P1: abonament PO rabacie (900)", order.monthlyAmount === 900, order.monthlyAmount);
    ok("P1: rata dzierżawy PO rabacie (108)", order.rentalAmount === 108, order.rentalAmount);
    ok("P1: czas kontraktu z contract_months (36), nie z dzierżawy", order.contractLengthMonths === 36, order.contractLengthMonths);
    ok("P1: okres dzierżawy y1 = 12", order.rentalLengthMonths === 12, order.rentalLengthMonths);

    // Bez dzierżawy
    const noLease = await ADM("POST", "/offers", { site: `${PREFIX} P1b`, contractorId: cA.id, contractMonths: 24 });
    addItems(noLease.data.id, 500, 0);
    markSent(noLease.data.id);
    const acc2 = await ADM("POST", `/offers/${noLease.data.id}/accept`);
    ok("P1b: akceptacja bez dzierżawy → 200", acc2.status === 200, acc2);
    const order2 = orderRow(acc2.data.created.orderId);
    ok("P1b: czas kontraktu 24 bez dzierżawy", order2.contractLengthMonths === 24, order2.contractLengthMonths);
    ok("P1b: bez dzierżawy → brak raty i okresu najmu", order2.rentalAmount === null && order2.rentalLengthMonths === null, order2);

    // Funkcja mapująca — wariant „własny okres”
    const mapFn = (offersModule as Record<string, unknown>).offerToOrderFields as typeof offersModule.offerToOrderFields | undefined;
    ok("P1c: istnieje wspólna funkcja offerToOrderFields", typeof mapFn === "function", typeof mapFn);
    const fields = (mapFn ?? (() => ({}) as never))(
      { leaseMode: "custom", leaseMonths: 18, contractMonths: 30, site: "S", address: "", salespersonId: null, number: "OF/X" } as unknown as Offer,
      { monthlyPrice: 100, monthlyPriceNet: 80, leaseMonthly: 50, leaseMonthlyNet: 40 } as never
    );
    ok(
      "P1c: offerToOrderFields — custom: kontrakt 30, najem 18, kwoty Net",
      fields.contractLengthMonths === 30 && fields.rentalLengthMonths === 18 && fields.monthlyAmount === 80 && fields.rentalAmount === 40,
      fields
    );
  }

  // =========================================================================
  // 2. Szansa ma już zlecenie → 409
  // =========================================================================
  {
    const lead = makeLead("P2 szansa ze zleceniem", { contractorId: cA.id, objectId: oA.id });
    const orderRes = await ADM("POST", "/orders", {
      requesterName: "Jan",
      requesterPhone: "500100200",
      requesterEmail: "jan@example.invalid",
      payerName: cA.name,
      payerNip: cA.nip,
      payerContractorId: cA.id,
      createContractor: false,
      objectName: `${PREFIX} P2 obiekt`,
      objectId: oA.id,
      createObject: false,
      contactPerson: "Jan",
      contactPhone: "500100200",
      leadId: lead.id,
    });
    ok("P2: zlecenie z szansy → 201", orderRes.status === 201, orderRes);
    const firstOrderId = orderRes.data.id as number;
    const offer = await ADM("POST", "/offers", { leadId: lead.id, site: `${PREFIX} P2 oferta` });
    addItems(offer.data.id, 300, 0);
    markSent(offer.data.id);
    const before = db.select().from(schema.orders).where(eq(schema.orders.payerContractorId, cA.id)).all().length;
    const acc = await ADM("POST", `/offers/${offer.data.id}/accept`);
    ok("P2: akceptacja przy szansie ze zleceniem → 409", acc.status === 409, acc);
    // Faza 1: oferta z szansą nie zakłada zlecenia akceptacją; drzwi do wygranej to /leads/:id/win.
    ok("P2: akceptacja kieruje na kartę szansy", /karty szansy/.test(acc.error ?? ""), acc.error);
    const win = await ADM("POST", `/leads/${lead.id}/win`, { offerId: offer.data.id });
    ok("P2: wygrana przy szansie ze zleceniem → 409", win.status === 409, win);
    ok("P2: komunikat wskazuje istniejące zlecenie", (win.error ?? "").includes(orderRes.data.orderNumber), win.error);
    const after = db.select().from(schema.orders).where(eq(schema.orders.payerContractorId, cA.id)).all().length;
    ok("P2: nie powstało drugie zlecenie", after === before, { before, after });
    ok("P2: oferta dalej „wysłana”", offerRow(offer.data.id).status === "sent", offerRow(offer.data.id).status);
    ok("P2: szansa dalej wskazuje pierwsze zlecenie", leadRow(lead.id).orderId === firstOrderId, leadRow(lead.id));
  }

  // =========================================================================
  // 3. Prospekt → 400, szansa nie blokuje się; kontakty szansy
  // =========================================================================
  {
    const lead = makeLead("P3 prospekt", { prospectName: `${PREFIX} Prospekt`, prospectNip: freshNip(), ...ready });
    const offer = await ADM("POST", "/offers", { leadId: lead.id, site: `${PREFIX} P3 oferta` });
    ok("P3: oferta prospekta bez kontrahenta", offer.data.contractorId === null, offer.data);
    addItems(offer.data.id, 300, 0);
    markSent(offer.data.id);
    const detail = await ADM("GET", `/offers/${offer.data.id}`);
    ok("P3: szczegóły oferty niosą blokadę akceptacji (UI)", typeof detail.data.offer.acceptBlocker === "string" && detail.data.offer.acceptBlocker.length > 0, detail.data.offer.acceptBlocker);
    const acc = await ADM("POST", `/offers/${offer.data.id}/accept`, {
      requesterName: "Ktoś",
      requesterPhone: "600600600",
      requesterEmail: "k@example.invalid",
    });
    ok("P3: akceptacja oferty z szansą (Faza 1) → 409", acc.status === 409, acc);
    ok("P3: komunikat każe zrobić wygraną z karty szansy", /wygran/i.test(acc.error ?? ""), acc.error);
    ok("P3: szansa NIE dostała zlecenia (nie jest zablokowana)", leadRow(lead.id).orderId === null, leadRow(lead.id));
    const orphan = db.select().from(schema.orders).where(eq(schema.orders.leadId, lead.id)).all();
    ok("P3: brak zlecenia bez kontrahenta", orphan.length === 0, orphan);
    // Wygrana prospekta: kontrahent zakładany z NIP-u prospekta, nowy obiekt, zlecenie — jedna transakcja.
    const win3 = await ADM("POST", `/leads/${lead.id}/win`, {
      offerId: offer.data.id,
      requesterName: "Ktoś",
      requesterPhone: "600600600",
      requesterEmail: "k@example.invalid",
    });
    ok("P3: wygrana prospekta z ofertą → 201", win3.status === 201 && win3.data.createdContractor === true && win3.data.createdObject === true, win3);
    if (win3.status === 201) {
      const o = orderRow(win3.data.orderId);
      const cNew = db.select().from(schema.contractors).where(eq(schema.contractors.id, win3.data.contractorId)).get();
      ok("P3: nowy kontrahent z NIP-em prospekta", cNew?.nip === lead.prospectNip && o.payerNip === lead.prospectNip, { cNew, o });
      ok("P3: zlecenie: abonament z oferty po rabacie", o.monthlyAmount === 300, o);
      ok("P3: szansa wygrana, z klientem i obiektem zlecenia", leadRow(lead.id).stage === "wygrany" && leadRow(lead.id).contractorId === cNew?.id && leadRow(lead.id).objectId === o.objectId, leadRow(lead.id));
      ok("P3: oferta → accepted", offerRow(offer.data.id).status === "accepted", offerRow(offer.data.id));
    }

    // Oferta bez szansy i bez kontrahenta — też 400
    const bare = await ADM("POST", "/offers", { site: `${PREFIX} P3b`, clientName: "X", clientNip: "1234563218" });
    addItems(bare.data.id, 100, 0);
    markSent(bare.data.id);
    const accBare = await ADM("POST", `/offers/${bare.data.id}/accept`, {
      requesterName: "Ktoś",
      requesterPhone: "600600600",
      requesterEmail: "k@example.invalid",
    });
    ok("P3b: oferta bez kontrahenta (bez szansy) → 400", accBare.status === 400, accBare);

    // Kontakty szansy: kontrahent bez danych kontaktowych, osoba podpięta pod szansę
    const lead2 = makeLead("P3c szansa z kontaktem", { contractorId: cNoContact.id, objectId: oNoContact.id, stage: "wygrany", ...ready });
    db.insert(schema.contacts)
      .values({ leadId: lead2.id, firstName: "Maria", lastName: `${PREFIX}Kontakt`, phone: "601202303", email: "maria@example.invalid" })
      .run();
    const offer2 = await ADM("POST", "/offers", { leadId: lead2.id, site: `${PREFIX} P3c oferta` });
    addItems(offer2.data.id, 200, 0);
    markSent(offer2.data.id);
    // Szansa „wygrany” bez zlecenia (przerwane) → win DOKAŃCZA na tym samym obiekcie.
    const pre2 = await ADM("GET", `/leads/${lead2.id}/win-prefill`);
    ok("P3c: prefill: resume + istniejący obiekt", pre2.status === 200 && pre2.data.resume === true && pre2.data.object.mode === "existing", pre2);
    const acc2 = await ADM("POST", `/leads/${lead2.id}/win`, { offerId: offer2.data.id });
    ok("P3c: wygrana z kontaktem szansy → 201", acc2.status === 201 && acc2.data.createdObject === false && acc2.data.objectId === oNoContact.id, acc2);
    if (acc2.status === 201) {
      const o = orderRow(acc2.data.orderId);
      ok("P3c: zlecający z kontaktu szansy", o.requesterName === `Maria ${PREFIX}Kontakt` && o.requesterPhone === "601202303", o);
    }
  }

  // =========================================================================
  // 4. Kontrahent/obiekt z aktualnego stanu szansy (po konwersji)
  // =========================================================================
  {
    const lead = makeLead("P4 przed konwersją", { prospectName: `${PREFIX} Prospekt 4`, prospectNip: cA.nip, ...ready });
    const offer = await ADM("POST", "/offers", { leadId: lead.id, site: `${PREFIX} P4 oferta` });
    ok("P4: migawka oferty bez kontrahenta i obiektu", offer.data.contractorId === null && offer.data.objectId === null, offer.data);
    addItems(offer.data.id, 400, 0);
    markSent(offer.data.id);
    // Faza 1: prospekt z NIP-em kontrahenta z kartoteki → wygrana bierze ISTNIEJĄCEGO kontrahenta
    // (bez duplikatu), a zlecenie idzie z aktualnego stanu szansy, nie z migawki oferty.
    const contractorsBefore = db.select().from(schema.contractors).where(eq(schema.contractors.nip, cA.nip)).all().length;
    const acc = await ADM("POST", `/leads/${lead.id}/win`, {
      offerId: offer.data.id,
      requesterName: "Jan",
      requesterPhone: "500100200",
      requesterEmail: "jan@example.invalid",
    });
    ok("P4: wygrana prospekta z NIP-em z kartoteki → 201", acc.status === 201 && acc.data.createdContractor === false, acc);
    if (acc.status === 201) {
      const o = orderRow(acc.data.orderId);
      ok("P4: zlecenie na kontrahenta z kartoteki (po NIP-ie)", o.payerContractorId === cA.id && o.payerNip === cA.nip, o);
      ok("P4: brak duplikatu kontrahenta", db.select().from(schema.contractors).where(eq(schema.contractors.nip, cA.nip)).all().length === contractorsBefore, contractorsBefore);
      ok("P4: zlecenie podpięte pod szansę", o.leadId === lead.id && leadRow(lead.id).orderId === o.id, { o, lead: leadRow(lead.id) });
      const again = await ADM("POST", `/leads/${lead.id}/win`, { offerId: offer.data.id });
      ok("P4: ponowna wygrana → 409 (idempotencja)", again.status === 409, again);
    }
  }

  // =========================================================================
  // 5. GET /offers/number/:slug — tylko swoje
  // =========================================================================
  {
    const offB = await B("POST", "/offers", { site: `${PREFIX} P5 oferta B`, salespersonId: spB.id });
    ok("P5: B tworzy ofertę", offB.status === 201, offB);
    const slug = String(offB.data.number).toLowerCase().replace(/[^a-z0-9]/g, "");
    const byIdA = await A("GET", `/offers/${offB.data.id}`);
    ok("P5: A po id → 404", byIdA.status === 404, byIdA.status);
    const bySlugA = await A("GET", `/offers/number/${slug}`);
    ok("P5: A po numerze → 404", bySlugA.status === 404, bySlugA.status);
    const bySlugB = await B("GET", `/offers/number/${slug}`);
    ok("P5: B po numerze → 200", bySlugB.status === 200, bySlugB.status);
  }

  // =========================================================================
  // 6. POST/PUT /offers — kontrahent i obiekt w zasięgu
  // =========================================================================
  {
    const own = await A("POST", "/offers", { site: `${PREFIX} P6 własny`, contractorId: cA.id, objectId: oA.id });
    ok("P6: A — własny klient i obiekt → 201", own.status === 201, own);
    const foreign = await A("POST", "/offers", { site: `${PREFIX} P6 cudzy`, contractorId: cB.id });
    ok("P6: A — cudzy kontrahent bez NIP-u → 400", foreign.status === 400, foreign);
    const foreignObj = await A("POST", "/offers", { site: `${PREFIX} P6 cudzy obiekt`, objectId: oB.id });
    ok("P6: A — cudzy obiekt → 400", foreignObj.status === 400, foreignObj);
    const byNip = await A("POST", "/offers", { site: `${PREFIX} P6 po NIP`, contractorId: cB.id, clientNip: cB.nip });
    ok("P6: A — cudzy kontrahent po zgodnym NIP-ie → 201", byNip.status === 201, byNip);

    const ownId = own.data.id as number;
    const putForeign = await A("PUT", `/offers/${ownId}`, { contractorId: cB.id });
    ok("P6: PUT — cudzy kontrahent bez NIP-u → 400", putForeign.status === 400, putForeign);
    const putForeignObj = await A("PUT", `/offers/${ownId}`, { objectId: oB.id });
    ok("P6: PUT — cudzy obiekt → 400", putForeignObj.status === 400, putForeignObj);
    ok("P6: oferta nietknięta po odrzuconym PUT", offerRow(ownId).contractorId === cA.id && offerRow(ownId).objectId === oA.id, offerRow(ownId));
    const putByNip = await A("PUT", `/offers/${ownId}`, { contractorId: cB.id, clientNip: cB.nip, objectId: oB.id });
    ok("P6: PUT — klient po NIP-ie razem z jego obiektem → 200", putByNip.status === 200, putByNip);
    const putSame = await A("PUT", `/offers/${ownId}`, { notes: `${PREFIX} bez zmiany powiązań` });
    ok("P6: PUT bez zmiany powiązań → 200", putSame.status === 200, putSame);
    const admForeign = await ADM("POST", "/offers", { site: `${PREFIX} P6 admin`, contractorId: cB.id, objectId: oB.id });
    ok("P6: admin — bez ograniczeń → 201", admForeign.status === 201, admForeign);
  }

  // =========================================================================
  // 7. from-monitoring — obiekt i kontrahent projektu
  // =========================================================================
  {
    const project = db
      .insert(schema.monitoringProjects)
      .values({ name: `${PREFIX} P7 projekt`, address: "ul. Projektowa 1", objectId: oA.id, data: JSON.stringify({ cameras: [{}, {}] }) })
      .returning()
      .get();
    const res = await ADM("POST", `/offers/from-monitoring/${project.id}`, { packageId: null });
    ok("P7: oferta z projektu → 201", res.status === 201, res);
    ok("P7: obiekt projektu na ofercie", res.data?.objectId === oA.id, res.data);
    ok("P7: kontrahent obiektu na ofercie", res.data?.contractorId === cA.id, res.data);
    ok("P7: dane płatnika z kartoteki", res.data?.clientNip === cA.nip && res.data?.clientName === cA.name, res.data);
  }

  // =========================================================================
  // 8. POST /orders {leadId} — cudza szansa
  // =========================================================================
  {
    const leadB = makeLead("P8 szansa B", { contractorId: cB.id, salespersonId: spB.id, createdBy: userB.id });
    const body = {
      requesterName: "Jan",
      requesterPhone: "500100200",
      requesterEmail: "jan@example.invalid",
      payerName: cA.name,
      payerNip: cA.nip,
      payerContractorId: cA.id,
      createContractor: false,
      objectName: `${PREFIX} P8 obiekt`,
      createObject: true,
      objectInstallationType: "new",
      contactPerson: "Jan",
      contactPhone: "500100200",
      leadId: leadB.id,
    };
    const res = await A("POST", "/orders", body);
    ok("P8: A — zlecenie z cudzą szansą → 404", res.status === 404, res);
    const lb = leadRow(leadB.id);
    ok("P8: szansa B nietknięta", lb.orderId === null && lb.objectId === null && lb.contractorId === cB.id, lb);
    const leaked = db.select().from(schema.orders).where(eq(schema.orders.objectName, `${PREFIX} P8 obiekt`)).all();
    ok("P8: zlecenie nie powstało", leaked.length === 0, leaked);

    // Szansa na klienta B, zlecenie na klienta A (konto widzące wszystko) — szansa
    // nie może dostać obiektu innego kontrahenta niż jej własny.
    const resAdm = await ADM("POST", "/orders", { ...body, objectName: `${PREFIX} P8b obiekt` });
    ok("P8b: admin — zlecenie powstaje", resAdm.status === 201, resAdm);
    const lb2 = leadRow(leadB.id);
    ok("P8b: szansa NIE dostała obiektu innego klienta", lb2.objectId === null && lb2.contractorId === cB.id, lb2);
  }

  // =========================================================================
  // 9. start_estimated z wejścia
  // =========================================================================
  {
    const today = new Date().toISOString().slice(0, 10);
    const res = await ADM("POST", "/orders", {
      requesterName: "Jan",
      requesterPhone: "500100200",
      requesterEmail: "jan@example.invalid",
      payerName: cA.name,
      payerNip: cA.nip,
      payerContractorId: cA.id,
      createContractor: false,
      objectName: `${PREFIX} P9 obiekt`,
      createObject: true,
      objectInstallationType: "new",
      contactPerson: "Jan",
      contactPhone: "500100200",
      objectServices: [{ service: "kamery", startDate: today, cameraCount: 4, startEstimated: true }],
    });
    ok("P9: zlecenie → 201", res.status === 201, res);
    const svc = db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, res.data?.objectId ?? -1)).all();
    ok("P9: okres kamer zapisany", svc.length === 1 && svc[0].cameraCount === 4, svc);
    ok("P9: start_estimated = true", svc[0]?.startEstimated === true, svc);
  }
} catch (err) {
  failures++;
  console.error("WYJĄTEK:", err);
} finally {
  cleanup();
}

console.log(failures === 0 ? "\nWszystkie testy OK" : `\n${failures} test(ów) nie przeszło`);
process.exit(failures === 0 ? 0 : 1);
