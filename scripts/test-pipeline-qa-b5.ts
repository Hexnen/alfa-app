/**
 * Pipeline leadów — agent B5: backend po raporcie QA (docs/PIPELINE-QA-RAPORT.md,
 * lista „Dla backendu” w docs/PIPELINE-QA-POPRAWKI.md). Każdy blok = znalezisko:
 *   W3 — współrzędne obiektu z wygranej (także pinezka = same lat/lng), adres bez zdublowanego miasta
 *        (szansa POST/PUT, PATCH object, obiekt POST/PUT, zlecenie/wygrana, offer-defaults, oferta z szansy),
 *   W4 — domyślny handlowiec szansy zakładanej przez biuro (opiekun obiektu → klienta → bez opiekuna, `noOwner`),
 *        `nip-check`/`object-options`: `mine` = „jestem opiekunem” u konta widzącego wszystko,
 *   W5 — `estimatedMonthly` = wygrana kwota, KPI „Wygrane” z kwoty zlecenia,
 *   D4 — kamery w `win-prefill` z pozycji oferty, rozbudowa = kartoteka + przyrost,
 *   D7 — `mapsUrl`/`objectKind` w `object-options`, D8 — oferta „rozbudowa” z szansy-rozbudowy,
 *   D9 — 409 apply-to-object z datą po polsku, D10 — linie GI/OFI w `GET /orders/:id`, D13 — POST /objects → 400.
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-pipeline-qa-b5.ts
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
import { joinAddress, pinCoords, stripTrailingCity } from "../src/lib/maps-url.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1200)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__PQAB5_TEST__";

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
  db.delete(schema.warehouseItems).where(like(schema.warehouseItems.name, `${PREFIX}%`)).run();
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
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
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
const office = makeUser("office", { ...SALES, "handlowy/wszystkie": "view", orders: "edit", objects: "edit", contractors: "edit", "technical/oferty": "edit" });
const admin = makeUser("admin", {}, "admin");
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${PREFIX}A`, userId: userA.id }).returning().get();
const spB = db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${PREFIX}B`, userId: userB.id }).returning().get();
db.insert(schema.salespeople).values({ firstName: "Marek", lastName: `${PREFIX}M`, userId: mgr.id }).run();

const A = clientFor(userA);
const MGR = clientFor(mgr);
const OFFICE = clientFor(office);
const ADM = clientFor(admin);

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
    .values({ contractorId, name: `${PREFIX} ${label}`, type: "monitoring", installationType: "new", salespersonId: sp, address: "ul. Testowa 1", city: "Płock", ...extra })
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
const person = { firstName: "Ola", lastName: "Testowa", phone: "601000111", email: "ola@example.invalid" };
const today = new Date().toISOString().slice(0, 10);

let offerSeq = 0;
type ItemSpec = { name: string; qty?: number; monthly?: number; price?: number; warehouseItemId?: number; isOptional?: boolean; kind?: "material" | "labour" };
/** Wysłana, ważna oferta przy szansie: sekcje (kategoria, parametry, pozycje). */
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
          source: it.warehouseItemId != null ? "warehouse" : "manual",
          warehouseItemId: it.warehouseItemId ?? null,
          name: it.name,
          qty: it.qty ?? 1,
          unitPrice: it.monthly ?? it.price ?? 100,
          unitCost: 1,
          billing: it.monthly != null ? "monthly" : "one_time",
          kind: it.kind ?? (it.monthly != null ? "labour" : "material"),
          isOptional: it.isOptional ?? false,
        })
        .run();
    }
  }
  return o;
}

/** Komplet szansy „nowy obiekt” gotowej do wygranej (bramki do negocjacji spełnione). */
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
    contact: person,
    ...extra,
  };
}
const winBody = { serviceStartDate: today, contractLengthMonths: 36, cameraCount: 6, payerInvoiceEmail: "faktury@example.invalid", noSubscription: true };   // Ekipa S (S-3): bez kwoty → jawne „bez abonamentu”

try {
  // =========================================================================
  // W3 — adres bez zdublowanego miasta (helper)
  // =========================================================================
  ok("W3-h1: „ul. Chemików 7, Płock” + Płock → „ul. Chemików 7”", stripTrailingCity("ul. Chemików 7, Płock", "Płock") === "ul. Chemików 7");
  ok("W3-h2: „…, Warszawa, Warszawa” + warszawa → ulica", stripTrailingCity("ul. KOR 43, Warszawa, Warszawa", "warszawa") === "ul. KOR 43");
  ok("W3-h3: „ul. Y 2, 09-400 Płock, Polska” → „ul. Y 2”", stripTrailingCity("ul. Y 2, 09-400 Płock, Polska", "Płock") === "ul. Y 2");
  ok("W3-h4: sam „Płock” zostaje; „ul. Płocka 1” zostaje; inne miasto zostaje",
    stripTrailingCity("Płock", "Płock") === "Płock" && stripTrailingCity("ul. Płocka 1", "Płock") === "ul. Płocka 1" && stripTrailingCity("ul. A 1, Gdańsk", "Płock") === "ul. A 1, Gdańsk");
  ok("W3-h5: joinAddress bez dublowania; null/brak miasta", joinAddress("ul. A 1, Płock", "Płock") === "ul. A 1, Płock" && joinAddress(null, "Płock") === "Płock" && joinAddress("ul. A 1", null) === "ul. A 1");
  ok("W3-h6: pinCoords z linku @lat,lng / ?q= / same współrzędne / krótki link → null",
    pinCoords("https://www.google.com/maps/place/X/@52.54,19.70,17z", null, null)?.lat === 52.54 &&
    pinCoords("https://www.google.com/maps?q=52.5,19.7", null, null)?.lng === 19.7 &&
    pinCoords(null, 52.1, 19.1)?.lat === 52.1 &&
    pinCoords("https://maps.app.goo.gl/abcdef", null, null) === null);

  // =========================================================================
  // W3 — wygrana: współrzędne i adres obiektu
  // =========================================================================
  const SHORT = "https://maps.app.goo.gl/QaB5Pinezka";
  const l1 = await A("POST", "/leads", newLeadBody("Chemików", freshNip(), { address: "ul. Chemików 7, Płock", city: "Płock", mapsUrl: SHORT, lat: 52.5463, lng: 19.7065 }));
  ok("W3-1a: szansa: adres zapisany bez miasta", l1.status === 201 && l1.data.address === "ul. Chemików 7" && l1.data.city === "Płock", l1);
  const w1 = await A("POST", `/leads/${l1.data.id}/win`, { noOffer: true, ...winBody });
  ok("W3-1b: wygrana (krótki link + lat/lng szansy) → 201, nowy obiekt", w1.status === 201 && w1.data.createdObject === true, w1);
  const o1 = w1.data?.objectId ? objRow(w1.data.objectId) : null;
  ok("W3-1c: obiekt z wygranej ma latitude/longitude z szansy i link pinezki", o1?.latitude === 52.5463 && o1?.longitude === 19.7065 && o1?.mapsUrl === SHORT, o1);
  ok("W3-1d: obiekt: adres „ul. Chemików 7”, miasto „Płock”", o1?.address === "ul. Chemików 7" && o1?.city === "Płock", o1);

  const l2 = await A("POST", "/leads", newLeadBody("Same współrzędne", freshNip(), { address: "ul. Lipowa 3", city: "Płock", lat: 52.55, lng: 19.71 }));
  const w2 = await A("POST", `/leads/${l2.data.id}/win`, { noOffer: true, ...winBody });
  const o2 = w2.data?.objectId ? objRow(w2.data.objectId) : null;
  ok("W3-2: pinezka = same współrzędne → obiekt ma lat/lng i link ?q=", w2.status === 201 && o2?.latitude === 52.55 && o2?.longitude === 19.71 && /q=52\.55,19\.71/.test(o2?.mapsUrl ?? ""), { w2, o2 });

  const l3 = await A("POST", "/leads", newLeadBody("Link z @", freshNip(), { address: "ul. Długa 9", city: "Płock", mapsUrl: "https://www.google.com/maps/place/X/@52.531,19.689,17z" }));
  const w3 = await A("POST", `/leads/${l3.data.id}/win`, { noOffer: true, ...winBody, objectAddress: "ul. Długa 9, Płock" });
  const o3 = w3.data?.objectId ? objRow(w3.data.objectId) : null;
  ok("W3-3: link z @lat,lng bez lat/lng szansy → obiekt ma współrzędne; adres z arkusza bez miasta", w3.status === 201 && o3?.latitude === 52.531 && o3?.longitude === 19.689 && o3?.address === "ul. Długa 9", { w3, o3 });
  const ord3 = w3.data?.orderId ? db.select().from(schema.orders).where(eq(schema.orders.id, w3.data.orderId)).get() : null;
  ok("W3-3b: zlecenie: objectAddress bez miasta", ord3?.objectAddress === "ul. Długa 9" && ord3?.objectCity === "Płock", ord3);

  // PUT szansy: sam adres (miasto z zapisu) i samo miasto (stary adres z miastem).
  const put1 = await A("PUT", `/leads/${l2.data.id}`, { address: "ul. Lipowa 5, Płock" });
  ok("W3-4a: PUT samego adresu „…, Płock” → bez miasta (miasto z szansy)", put1.status === 200 && put1.data.address === "ul. Lipowa 5", put1);
  db.update(schema.leads).set({ address: "ul. Stara 1, Gdańsk", city: null }).where(eq(schema.leads.id, l2.data.id)).run();
  const put2 = await A("PUT", `/leads/${l2.data.id}`, { city: "Gdańsk" });
  ok("W3-4b: PUT samego miasta przy starym adresie z miastem → adres oczyszczony", put2.status === 200 && put2.data.address === "ul. Stara 1" && put2.data.city === "Gdańsk", put2);

  // offer-defaults i POST /offers ze starym rekordem (adres z miastem w bazie).
  db.update(schema.leads).set({ address: "ul. Stara 1, Gdańsk", city: "Gdańsk" }).where(eq(schema.leads.id, l2.data.id)).run();
  const od = await A("GET", `/leads/${l2.data.id}/offer-defaults`);
  ok("W3-5a: offer-defaults.address bez dublowania („ul. Stara 1, Gdańsk”)", od.status === 200 && od.data.address === "ul. Stara 1, Gdańsk", od);

  // Obiekty: POST / PUT.
  const cO = contractor("Klient obiekty", null);
  const po = await OFFICE("POST", "/objects", { contractorId: cO.id, name: `${PREFIX} Obiekt POST`, address: "ul. Y 2, 09-400 Płock", city: "Płock", installationType: "new" });
  ok("W3-6a: POST /objects: adres bez „09-400 Płock”", po.status === 201 && po.data.address === "ul. Y 2", po);
  const pu = await OFFICE("PUT", `/objects/${po.data.id}`, { address: "ul. Y 3, Płock" });
  ok("W3-6b: PUT /objects samego adresu → miasto z kartoteki obcięte", pu.status === 200 && objRow(po.data.id).address === "ul. Y 3", { pu, row: objRow(po.data.id) });

  // PATCH /leads/:id/object: link ze współrzędnymi uzupełnia lat/lng obiektu.
  const cP = contractor("Klient pinezka", spA.id);
  const oP = objectWith(cP.id, "Obiekt bez pinezki", spA.id, 2, { address: null, city: "Płock" });
  const lP = await A("POST", "/leads", { title: `${PREFIX} Rozbudowa pinezka`, contractorId: cP.id, objectId: oP.id, kind: "rozbudowa", contact: person });
  const pp = await A("PATCH", `/leads/${lP.data.id}/object`, { address: "ul. Nowa 4, Płock", mapsUrl: "https://www.google.com/maps?q=52.5,19.7" });
  ok("W3-7: PATCH object: adres bez miasta + lat/lng z linku", pp.status === 200 && pp.data.savedOn === "object" && objRow(oP.id).address === "ul. Nowa 4" && objRow(oP.id).latitude === 52.5 && objRow(oP.id).longitude === 19.7, { pp, row: objRow(oP.id) });

  // =========================================================================
  // W4 — domyślny handlowiec szansy zakładanej przez biuro
  // =========================================================================
  const cW = contractor("Klient opiekun B", spB.id);
  const oWA = objectWith(cW.id, "Obiekt opiekun A", spA.id, 4);
  const oWN = objectWith(cW.id, "Obiekt bez opiekuna", null, 4);
  const cN = contractor("Klient niczyj", null);
  const oNN = objectWith(cN.id, "Obiekt niczyj", null, 4);
  const w4a = await OFFICE("POST", "/leads", { title: `${PREFIX} W4 obiekt A`, contractorId: cW.id, objectId: oWA.id, kind: "rozbudowa", contact: person });
  ok("W4a: biuro, obiekt z opiekunem A → handlowiec A, noOwner=false", w4a.status === 201 && w4a.data.salespersonId === spA.id && w4a.data.noOwner === false, w4a);
  ok("W4a2: opiekun A widzi szansę (200)", (await A("GET", `/leads/${w4a.data.id}`)).status === 200);
  const w4b = await OFFICE("POST", "/leads", { title: `${PREFIX} W4 obiekt bez`, contractorId: cW.id, objectId: oWN.id, kind: "rozbudowa", contact: person, salespersonId: null });
  ok("W4b: obiekt bez opiekuna, klient z opiekunem B (salespersonId: null w body) → B", w4b.status === 201 && w4b.data.salespersonId === spB.id, w4b);
  const w4c = await OFFICE("POST", "/leads", { title: `${PREFIX} W4 niczyj`, contractorId: cN.id, objectId: oNN.id, kind: "rozbudowa", contact: person });
  ok("W4c: brak opiekunów → bez handlowca, noOwner=true", w4c.status === 201 && w4c.data.salespersonId === null && w4c.data.noOwner === true, w4c);
  ok("W4c2: kierownik widzi szansę bez opiekuna, handlowiec A nie (404)", (await MGR("GET", `/leads/${w4c.data.id}`)).status === 200 && (await A("GET", `/leads/${w4c.data.id}`)).status === 404);
  const w4d = await A("POST", "/leads", { title: `${PREFIX} W4 handlowiec`, contractorId: cW.id, contractorNip: cW.nip, objectId: oWA.id, kind: "rozbudowa", contact: person });
  ok("W4d: handlowiec zakłada → on sam (A)", w4d.status === 201 && w4d.data.salespersonId === spA.id, w4d);
  const w4e = await OFFICE("POST", "/leads", { title: `${PREFIX} W4 jawny`, contractorId: cW.id, objectId: oWA.id, kind: "rozbudowa", contact: person, salespersonId: spB.id });
  ok("W4e: biuro wskazuje handlowca jawnie → B", w4e.status === 201 && w4e.data.salespersonId === spB.id, w4e);
  const w4f = await MGR("POST", "/leads", { title: `${PREFIX} W4 kierownik`, contractorId: cW.id, objectId: oWA.id, kind: "rozbudowa", contact: person });
  ok("W4f: kierownik z własnym rekordem handlowca → on sam (jak dotąd)", w4f.status === 201 && w4f.data.salespersonId !== spA.id && w4f.data.salespersonId != null, w4f);
  const nipOff = await OFFICE("GET", `/leads/nip-check/${cW.nip}`);
  ok("W4g: nip-check biura: contractor.mine=false (nie opiekun), reachable=true, otwarte szanse nie „prowadzisz Ty”",
    nipOff.status === 200 && nipOff.data.contractor.mine === false && nipOff.data.contractor.reachable === true && nipOff.data.openLeads.every((l: { mine: boolean; id: number | null }) => l.mine === false && l.id != null), nipOff.data);
  const nipB = await clientFor(userB)("GET", `/leads/nip-check/${cW.nip}`);
  ok("W4h: nip-check opiekuna B: mine=true", nipB.status === 200 && nipB.data.contractor.mine === true && nipB.data.contractor.reachable === true, nipB.data?.contractor);

  // =========================================================================
  // D7 — object-options: pinezka, rodzaj, opiekun
  // =========================================================================
  db.update(schema.objects).set({ latitude: 52.1, longitude: 19.2, objectKind: "Magazyn" }).where(eq(schema.objects.id, oWA.id)).run();
  const oo = await OFFICE("GET", `/leads/object-options?contractorId=${cW.id}`);
  const ooA = oo.data?.find((r: { id: number }) => r.id === oWA.id);
  const ooN = oo.data?.find((r: { id: number }) => r.id === oWN.id);
  ok("D7a: object-options: mapsUrl ze współrzędnych, lat/lng, objectKind, salespersonId", oo.status === 200 && /q=52\.1,19\.2/.test(ooA?.mapsUrl ?? "") && ooA?.lat === 52.1 && ooA?.objectKind === "Magazyn" && ooA?.salespersonId === spA.id, ooA);
  ok("D7b: obiekt bez opiekuna → salespersonId opiekuna klienta (B)", ooN?.salespersonId === spB.id && ooN?.mapsUrl === null, ooN);
  ok("D7c: openLeads u biura: mine=false (biuro nie prowadzi)", (ooA?.openLeads ?? []).length > 0 && ooA.openLeads.every((l: { mine: boolean }) => l.mine === false), ooA?.openLeads);

  // =========================================================================
  // D4 — kamery z pozycji oferty
  // =========================================================================
  const camItem = db.insert(schema.warehouseItems).values({ name: `${PREFIX} Kamera IP Dahua`, category: "Kamery" }).returning().get();
  const holder = db.insert(schema.warehouseItems).values({ name: `${PREFIX} Uchwyt słupowy do kamer`, category: "Akcesoria" }).returning().get();
  const l4 = await A("POST", "/leads", newLeadBody("Kamery z pozycji", freshNip(), { address: "ul. Kamerowa 1", city: "Płock", lat: 52.5, lng: 19.7 }));
  const of4 = offerWith(l4.data.id, [
    {
      category: "cctv",
      items: [
        { name: `${PREFIX} Kamera IP Dahua`, qty: 6, warehouseItemId: camItem.id },
        { name: `${PREFIX} Uchwyt słupowy do kamer`, qty: 6, warehouseItemId: holder.id },
        { name: "Kamera zapasowa", qty: 2, isOptional: true },
        { name: "Montaż kamer", qty: 6, kind: "labour" },
      ],
    },
    { category: "abonament", items: [{ name: "Abonament monitoring", monthly: 450 }] },
  ]);
  const pre4 = await A("GET", `/leads/${l4.data.id}/win-prefill?offerId=${of4.id}`);
  ok("D4a: kamery = 6 z pozycji (bez uchwytów, opcji, montażu), źródło offer, bez braku", pre4.status === 200 && pre4.data.values.cameraCount === 6 && pre4.data.sources.cameraCount === "offer" && !pre4.data.missing.includes("cameraCount"), { v: pre4.data?.values?.cameraCount, s: pre4.data?.sources?.cameraCount, m: pre4.data?.missing });
  const of4b = offerWith(l4.data.id, [
    { category: "cctv", params: { cameras: 8 }, items: [{ name: "Kamera IP 4Mpx", qty: 8 }] },
    { category: "cctv", items: [{ name: "Kamery wariant B", qty: 3 }], },
  ]);
  db.update(schema.offerSections).set({ variantGroup: "v", variantSelected: false }).where(and(eq(schema.offerSections.offerId, of4b.id), like(schema.offerSections.title, "%cctv%"))).run();
  const secs = db.select().from(schema.offerSections).where(eq(schema.offerSections.offerId, of4b.id)).all();
  db.update(schema.offerSections).set({ variantSelected: true }).where(eq(schema.offerSections.id, secs[0].id)).run();
  const pre4b = await A("GET", `/leads/${l4.data.id}/win-prefill?offerId=${of4b.id}`);
  ok("D4b: pakiet z parametrem 8 i 8 pozycjami → 8 (bez podwójnego liczenia, bez niewybranego wariantu)", pre4b.data?.values?.cameraCount === 8, pre4b.data?.values?.cameraCount);

  // Rozbudowa: kartoteka 6 + oferta +4 = 10; stan docelowy z szansy > obecnego wygrywa.
  const cR = contractor("Klient rozbudowa", spA.id);
  const oR = objectWith(cR.id, "Obiekt rozbudowa", spA.id, 6, { monthlyZdw: 450 });
  const lR = await A("POST", "/leads", { title: `${PREFIX} Rozbudowa +4`, contractorId: cR.id, objectId: oR.id, kind: "rozbudowa", services: ["kamery"], cameraCount: 6, contact: person });
  const ofR = offerWith(lR.data.id, [{ category: "cctv", items: [{ name: "Kamera IP 4Mpx tuba", qty: 4 }] }, { category: "abonament", items: [{ name: "Abonament", monthly: 700 }] }]);
  const preR = await A("GET", `/leads/${lR.data.id}/win-prefill?offerId=${ofR.id}`);
  ok("D4c: rozbudowa: kamery = 6 (kartoteka) + 4 (oferta) = 10, źródło offer; „było → będzie” 6 → 10",
    preR.data?.values?.cameraCount === 10 && preR.data.sources.cameraCount === "offer" && preR.data.changes?.after?.cameraCount === 10, { v: preR.data?.values?.cameraCount, ch: preR.data?.changes?.after });
  db.update(schema.leads).set({ cameraCount: 12 }).where(eq(schema.leads.id, lR.data.id)).run();
  const preR2 = await A("GET", `/leads/${lR.data.id}/win-prefill?offerId=${ofR.id}`);
  ok("D4d: rozbudowa ze stanem docelowym z szansy (12 > 6) → 12, źródło lead", preR2.data?.values?.cameraCount === 12 && preR2.data.sources.cameraCount === "lead", preR2.data?.values?.cameraCount);

  // =========================================================================
  // D8 — oferta z szansy-rozbudowy
  // =========================================================================
  const odR = await A("GET", `/leads/${lR.data.id}/offer-defaults`);
  ok("D8a: offer-defaults.kind = rozbudowa", odR.data?.kind === "rozbudowa", odR.data);
  const offR = await A("POST", "/offers", { leadId: lR.data.id });
  ok("D8b: POST /offers {leadId} bez kind → kind=rozbudowa", (offR.status === 201 || offR.status === 200) && offR.data?.kind === "rozbudowa", { st: offR.status, kind: offR.data?.kind, err: offR.error });
  const offM = await A("POST", "/offers", { leadId: lR.data.id, kind: "serwis" });
  ok("D8c: jawny kind z body wygrywa (serwis)", offM.data?.kind === "serwis", offM.data?.kind);
  const offN = await A("POST", "/offers", { leadId: l4.data.id });
  ok("D8d: szansa „nowy obiekt” → montaz (jak dotąd)", offN.data?.kind === "montaz", offN.data?.kind);

  // =========================================================================
  // W5 — estimatedMonthly = wygrana kwota; KPI „Wygrane”
  // =========================================================================
  const statsBefore = await OFFICE("GET", `/leads/stats/pipeline?from=${today}`);
  // W5e porównuje kolumnę „wygrany” PRZED i PO wygranej: suma bezwzględna zależy od stanu bazy (wygrane z innych
  // skryptów w tym samym przebiegu `test-on-copy` — jedna kopia na wywołanie — zaniżały ją, np. faza3-review → 177).
  const wonColOf = (b: { data?: { columns?: Array<{ stage: string; monthly: number }> } }) =>
    b.data?.columns?.find((c) => c.stage === "wygrany");
  const boardBefore = await OFFICE("GET", `/leads/board`);
  const l5 = await A("POST", "/leads", newLeadBody("Wygrana z GI", freshNip(), { address: "ul. Gi 1", city: "Płock", lat: 52.5, lng: 19.7, services: ["kamery", "gi"], estimatedMonthly: 100 }));
  const of5 = offerWith(l5.data.id, [
    { category: "cctv", items: [{ name: "Kamera IP", qty: 6 }, { name: "Abonament monitoring", monthly: 450 }] },
    { category: "gi", items: [{ name: "Grupa interwencyjna", monthly: 270 }] },
  ]);
  const w5 = await A("POST", `/leads/${l5.data.id}/win`, { offerId: of5.id, serviceStartDate: today, payerInvoiceEmail: "faktury@example.invalid" });
  ok("W5a: wygrana z oferty (450 + GI 270) → 201", w5.status === 201, w5);
  ok("W5b: szansa: estimatedMonthly = 720 (kwota wygrana z GI), było 100", leadDb(l5.data.id).estimatedMonthly === 720, leadDb(l5.data.id).estimatedMonthly);
  const statsAfter = await OFFICE("GET", `/leads/stats/pipeline?from=${today}`);
  const wonDelta = (statsAfter.data?.won?.monthly ?? 0) - (statsBefore.data?.won?.monthly ?? 0);
  ok("W5c: KPI „Wygrane” (od dziś) wzrosło o kwoty wygranych w tym teście (≥ 720)", statsAfter.status === 200 && wonDelta >= 720, { wonDelta, before: statsBefore.data?.won, after: statsAfter.data?.won });
  // Kwota zlecenia bije szacunek: szacunek w bazie cofnięty do 100 → KPI dalej liczy 720.
  db.update(schema.leads).set({ estimatedMonthly: 100 }).where(eq(schema.leads.id, l5.data.id)).run();
  const statsAfter2 = await OFFICE("GET", `/leads/stats/pipeline?from=${today}`);
  ok("W5d: KPI liczy kwotę zlecenia, nie szacunek szansy", statsAfter2.data?.won?.monthly === statsAfter.data?.won?.monthly, { a: statsAfter.data?.won, b: statsAfter2.data?.won });
  const board = await OFFICE("GET", `/leads/board`);
  const wonColBefore = wonColOf(boardBefore);
  const wonCol = wonColOf(board);
  const wonColDelta = wonCol && wonColBefore ? wonCol.monthly - wonColBefore.monthly : NaN;
  ok(
    "W5e: kanban: kolumna „wygrany” rośnie o kwotę zlecenia (720, nie szacunek 100)",
    Math.abs(wonColDelta - 720) < 0.01,
    { wonColDelta, before: wonColBefore?.monthly, after: wonCol?.monthly }
  );

  // =========================================================================
  // D10 — linie GI/OFI w GET /orders/:id
  // =========================================================================
  const ord5 = await OFFICE("GET", `/orders/${w5.data.orderId}`);
  ok("D10: GET /orders/:id: monthlyGi 270, abonamentLines z obiektu (ZDW 450)", ord5.status === 200 && ord5.data.monthlyGi === 270 && ord5.data.abonamentLines?.monthlyZdw === 450 && ord5.data.abonamentLines?.source === "object", ord5.data?.abonamentLines);

  // =========================================================================
  // D9 — 409 apply-to-object: data po polsku + ISO osobno
  // =========================================================================
  const wR = await ADM("POST", `/leads/${lR.data.id}/win`, { offerId: ofR.id, serviceStartDate: today, payerInvoiceEmail: "faktury@example.invalid" });
  ok("D9a: wygrana rozbudowy (admin) → zlecenie „zmiana”", wR.status === 201 && wR.data.createdObject === false && wR.data.orderId != null, wR);
  ok("D10b: zlecenie „zmiana”: abonamentLines z „po zmianie”", (await OFFICE("GET", `/orders/${wR.data.orderId}`)).data?.abonamentLines?.source === "changes");
  db.update(schema.orders).set({ appliedAt: "2026-11-26T11:09:02.269Z" }).where(eq(schema.orders.id, wR.data.orderId)).run();
  const ap = await ADM("POST", `/orders/${wR.data.orderId}/apply-to-object`, {});
  ok("D9b: 409 „wprowadzono już 26.11.2026, 12:09” bez surowego ISO, `appliedAt` osobno", ap.status === 409 && ap.error === "Zmiany z tego zlecenia wprowadzono już 26.11.2026, 12:09" && ap.appliedAt === "2026-11-26T11:09:02.269Z", ap);

  // =========================================================================
  // D13 — POST /objects bez typu instalacji
  // =========================================================================
  const d13 = await OFFICE("POST", "/objects", { contractorId: cO.id, name: `${PREFIX} Bez typu` });
  ok("D13: POST /objects bez installationType → 400 (nie 500)", d13.status === 400 && /typ instalacji/i.test(d13.error ?? ""), d13);
} finally {
  cleanup();
}
console.log(failures ? `\n${failures} FAIL` : "\nWSZYSTKO OK");
process.exit(failures ? 1 : 0);
