/**
 * Paczka D karty szansy — oferta z V-Tools przy szansie (docs/KARTA-SZANSY-KONTRAKT.md, „Paczka D — wdrożenie”).
 * Trasy Hono przez `app.request` z PRAWDZIWYM `tabPermissionGuard`:
 *   1. CRUD `/leads/:id/external-offers` + wpisy w dzienniku szansy + pole `externalOffers` w GET /leads/:id,
 *   2. walidacja (numer, kwoty, data, długość umowy, duplikat numeru),
 *   3. uprawnienia (cudza szansa = 404, konto bez handlowy/* = 403),
 *   4. bramka etapu „Oferta” + auto-przesunięcie jak przy ofercie CRM,
 *   5. wybór oferty i współistnienie z ofertą CRM (jedna wybrana, kwoty szansy),
 *   6. prefill arkusza wygranej (kwoty, kamery, umowa, źródło „offer”, ujemne id),
 *   7. wyłącznik `vtoolsOffersEnabled` (panel admina Firma),
 *   8. wygrana szansy opartej WYŁĄCZNIE na ofercie V-Tools → zlecenie z numerem V-Tools i kwotami,
 *   9. wygrana ofertą CRM zamyka oferty V-Tools; usunięcie oferty cofa kwotę.
 *
 *   MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts scripts/test-lead-external-offer.ts
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadExternalOffersRoutes from "../src/routes/lead-external-offers.js";
import offersRoutes from "../src/routes/offers.js";
import ordersRoutes from "../src/routes/orders.js";
import adminCompanyRoutes from "../src/routes/admin-company.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { getSetting, setSetting, deleteSetting } from "../src/lib/settings.js";
import { zonedNow } from "../src/lib/tz.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 900)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__VTOOLS_TEST__";
const TODAY = zonedNow().slice(0, 10);
const SETTING = "company.vtools_offers_enabled";
const settingBefore = getSetting(SETTING);

function cleanup(): void {
  const leadIds = db.select({ id: schema.leads.id }).from(schema.leads).where(like(schema.leads.title, `%${PREFIX}%`)).all().map((r) => r.id);
  const contractorIds = db
    .select({ id: schema.contractors.id })
    .from(schema.contractors)
    .where(like(schema.contractors.name, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  if (leadIds.length) db.delete(schema.leadExternalOffers).where(inArray(schema.leadExternalOffers.leadId, leadIds)).run();
  const offerConds = [like(schema.offers.site, `%${PREFIX}%`)];
  if (leadIds.length) offerConds.push(inArray(schema.offers.leadId, leadIds));
  const offerIds = db.select({ id: schema.offers.id }).from(schema.offers).where(or(...offerConds)).all().map((r) => r.id);
  if (offerIds.length) {
    db.update(schema.offers).set({ orderId: null }).where(inArray(schema.offers.id, offerIds)).run();
    db.delete(schema.offerTextBlocks).where(inArray(schema.offerTextBlocks.offerId, offerIds)).run();
    db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offerIds)).run();
    db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offerIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "offer"), inArray(schema.activityLog.entityId, offerIds))).run();
    const docIds = db
      .select({ d: schema.offers.warehouseDocId })
      .from(schema.offers)
      .where(inArray(schema.offers.id, offerIds))
      .all()
      .map((r) => r.d)
      .filter((v): v is number => v != null);
    db.update(schema.offers).set({ warehouseDocId: null }).where(inArray(schema.offers.id, offerIds)).run();
    if (docIds.length) {
      db.delete(schema.warehouseDocumentItems).where(inArray(schema.warehouseDocumentItems.documentId, docIds)).run();
      db.delete(schema.warehouseDocuments).where(inArray(schema.warehouseDocuments.id, docIds)).run();
    }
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
  const allContractors = db
    .select({ id: schema.contractors.id })
    .from(schema.contractors)
    .where(like(schema.contractors.name, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  if (allContractors.length) {
    const objIds = db.select({ id: schema.objects.id }).from(schema.objects).where(inArray(schema.objects.contractorId, allContractors)).all().map((r) => r.id);
    if (objIds.length) {
      db.delete(schema.activityLog).where(inArray(schema.activityLog.objectId, objIds)).run();
      db.delete(schema.objectHistory).where(inArray(schema.objectHistory.objectId, objIds)).run();
      db.delete(schema.objectServices).where(inArray(schema.objectServices.objectId, objIds)).run();
      db.delete(schema.contacts).where(inArray(schema.contacts.objectId, objIds)).run();
      db.delete(schema.orders).where(inArray(schema.orders.objectId, objIds)).run();
      db.delete(schema.objects).where(inArray(schema.objects.id, objIds)).run();
    }
    db.delete(schema.contacts).where(inArray(schema.contacts.contractorId, allContractors)).run();
    db.delete(schema.contractors).where(inArray(schema.contractors.id, allContractors)).run();
  }
  db.delete(schema.salespeople).where(like(schema.salespeople.lastName, `${PREFIX}%`)).run();
  for (const u of db.select().from(schema.users).where(like(schema.users.email, `${PREFIX}%`)).all()) {
    db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id)).run();
    db.delete(schema.activityLog).where(eq(schema.activityLog.userId, u.id)).run();
  }
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();
}

function restoreSetting(): void {
  if (settingBefore === null) deleteSetting(SETTING);
  else setSetting(SETTING, settingBefore, null);
}

cleanup();
deleteSetting(SETTING); // start: wartość domyślna (włączone)

function makeUser(suffix: string, permissions: PermissionMap, role: "user" | "admin" = "user"): User {
  return db
    .insert(schema.users)
    .values({ email: `${PREFIX}${suffix}@example.invalid`, passwordHash: "x", displayName: `${PREFIX}${suffix}`, role, permissions: JSON.stringify(permissions) })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; missing?: string[] };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadExternalOffersRoutes);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/offers", offersRoutes);
  app.route("/api/orders", ordersRoutes);
  app.route("/api/admin/company", adminCompanyRoutes);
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
const noSales = makeUser("nosales", { "kadry/pracownicy": "view" });
const admin = makeUser("admin", {}, "admin");
db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${PREFIX}A`, userId: userA.id }).run();
db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${PREFIX}B`, userId: userB.id }).run();
const A = clientFor(userA);
const B = clientFor(userB);
const NOS = clientFor(noSales);
const ADM = clientFor(admin);

const person = { firstName: "Ola", lastName: "Testowa", phone: "601000111", email: "ola@x.invalid" };
const leadRow = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const extRow = (id: number) => db.select().from(schema.leadExternalOffers).where(eq(schema.leadExternalOffers.id, id)).get();
const leadLog = (id: number) =>
  db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "lead"), eq(schema.activityLog.entityId, id))).all();

/** Szansa z kompletem do etapu „Oferta” (bez oferty), na „nowy”. */
async function newLead(label: string, extra: Record<string, unknown> = {}): Promise<number> {
  const r = await A("POST", "/leads", {
    title: `${PREFIX} ${label}`, prospectName: `${PREFIX} F ${label}`, prospectNip: freshNip(), prospectPhone: "600100200", prospectEmail: "f@x.invalid",
    prospectAddress: "ul. S 1", prospectPostalCode: "09-400", prospectCity: "Płock", services: ["kamery"], objectKind: "Magazyn", installationType: "new",
    address: "ul. N 5", city: "Płock", mapsUrl: "https://www.google.com/maps?q=52.5,19.7", contact: person, ...extra,
  });
  if (r.status !== 201) throw new Error(`newLead ${label}: ${JSON.stringify(r)}`);
  return r.data.id as number;
}

/** Oferta CRM z abonamentem, wysłana. */
async function crmOffer(leadId: number, monthly: number, months: number): Promise<number> {
  const o = await A("POST", "/offers", { leadId, notes: `crm ${monthly}` });
  const id = o.data.id as number;
  await A("PUT", `/offers/${id}`, { contractMonths: months, validUntil: "2099-12-31" });
  const sec = await A("POST", `/offers/${id}/sections`, { category: "cctv", title: "S" });
  const sid = sec.data.sections[sec.data.sections.length - 1].id as number;
  await A("POST", `/offers/${id}/items`, { sectionId: sid, source: "manual", name: "Abonament", qty: 1, unitPrice: monthly, billing: "monthly", kind: "subscription" });
  const s = await A("POST", `/offers/${id}/send`, {});
  if (s.status >= 300) throw new Error(`send: ${JSON.stringify(s)}`);
  return id;
}

const VALID = { number: "VT/2026/101", offerDate: TODAY, monthlyNet: 450, setupNet: 3200, contractMonths: 36, cameraCount: 6, description: "Wariant A" };

try {
  // =========================================================================
  // 1. CRUD + dziennik + szczegóły szansy
  // =========================================================================
  const l1 = await newLead("L1");
  ok("1a: szansa startuje na „nowy”", leadRow(l1).stage === "nowy");
  const c1 = await A("POST", `/leads/${l1}/external-offers`, VALID);
  ok("1b: POST oferta V-Tools → 201", c1.status === 201 && c1.data?.item?.number === "VT/2026/101" && c1.data.item.status === "sent", c1);
  const e1 = c1.data.item.id as number;
  ok("1c: etykieta „V-Tools nr …”", c1.data.item.label === "V-Tools nr VT/2026/101", c1.data.item);
  ok("1d: szansa przesunięta na „oferta” (jak po ofercie CRM)", leadRow(l1).stage === "oferta", leadRow(l1).stage);
  ok("1e: kwoty szansy z oferty V-Tools", leadRow(l1).estimatedMonthly === 450 && leadRow(l1).estimatedSetup === 3200, leadRow(l1));
  const log1 = leadLog(l1);
  ok("1f: dziennik: dodanie oferty (linked, vtools_offer)", log1.some((r) => r.action === "linked" && r.field === "vtools_offer" && /V-Tools nr VT\/2026\/101/.test(r.summary ?? "")), log1.map((r) => r.summary));
  ok("1g: dziennik: kwota „Z oferty V-Tools nr …”", log1.some((r) => r.field === "estimated_monthly" && /^Z oferty V-Tools nr VT\/2026\/101/.test(r.summary ?? "")), log1.map((r) => r.summary));
  ok("1h: dziennik: zmiana etapu", log1.some((r) => r.action === "stage_changed" && r.newValue === "oferta"));
  const d1 = await A("GET", `/leads/${l1}`);
  ok("1i: GET /leads/:id → externalOffers, externalOffersEnabled, chosenOffer",
    d1.data?.externalOffers?.length === 1 && d1.data.externalOffersEnabled === true && d1.data.chosenOffer?.source === "vtools" && d1.data.chosenOffer.id === e1 && d1.data.chosenOffer.label === "V-Tools nr VT/2026/101",
    { ext: d1.data?.externalOffers, en: d1.data?.externalOffersEnabled, ch: d1.data?.chosenOffer });
  ok("1j: autor oferty z nazwą", d1.data.externalOffers[0].createdByName === `${PREFIX}repA`, d1.data.externalOffers[0]);
  ok("1k: readiness — brak „oferta” w brakach", !(d1.data.readiness.missing ?? []).some((m: { key: string }) => m.key === "offer"), d1.data.readiness);
  const list1 = await A("GET", `/leads/${l1}/external-offers`);
  ok("1l: GET lista → items + enabled", list1.status === 200 && list1.data.items.length === 1 && list1.data.enabled === true, list1);
  const listing = await A("GET", `/leads?q=${encodeURIComponent(PREFIX)}`);
  ok("1m: lista szans: offersCount liczy ofertę V-Tools", (listing.data?.items ?? []).find((i: { id: number }) => i.id === l1)?.offersCount === 1, listing.data?.items?.[0]);

  const u1 = await A("PUT", `/leads/${l1}/external-offers/${e1}`, { monthlyNet: "500,00", description: "Wariant A po negocjacjach" });
  ok("1n: PUT zmiana kwoty (z przecinkiem) → 200", u1.status === 200 && u1.data.item.monthlyNet === 500, u1);
  ok("1o: kwota szansy idzie za ofertą", leadRow(l1).estimatedMonthly === 500, leadRow(l1).estimatedMonthly);
  ok("1p: dziennik: „Zmieniono ofertę …: abonament …”", leadLog(l1).some((r) => r.field === "vtools_offer" && r.action === "updated" && /abonament 450 zł → 500 zł/.test(r.summary ?? "")), leadLog(l1).map((r) => r.summary));

  // =========================================================================
  // 2. Walidacja
  // =========================================================================
  const v = async (body: Record<string, unknown>) => A("POST", `/leads/${l1}/external-offers`, { ...VALID, number: `X-${Math.random()}`, ...body });
  ok("2a: bez numeru → 400", (await v({ number: "  " })).status === 400);
  ok("2b: ujemny abonament → 400", (await v({ monthlyNet: -1 })).status === 400);
  ok("2c: brak abonamentu → 400", (await v({ monthlyNet: null })).status === 400);
  ok("2d: data z przyszłości → 400", (await v({ offerDate: "2099-01-01" })).status === 400);
  ok("2e: zła data → 400", (await v({ offerDate: "2026-02-30" })).status === 400);
  const zero = await v({ monthlyNet: 0, setupNet: 0 });
  ok("2f: same zera → 400 „bez kwot”", zero.status === 400 && /bez kwot/.test(zero.error ?? ""), zero);
  ok("2g: długość umowy 0 → 400", (await v({ contractMonths: 0 })).status === 400);
  ok("2h: kamery ułamek → 400", (await v({ cameraCount: 2.5 })).status === 400);
  ok("2i: śmieci w kwocie → 400", (await v({ monthlyNet: "abc" })).status === 400);
  const dup = await A("POST", `/leads/${l1}/external-offers`, { ...VALID, number: "vt/2026/101" });
  ok("2j: duplikat numeru na szansie (bez wielkości liter) → 409", dup.status === 409, dup);
  ok("2k: PUT bez kwot (abonament 0, wdrożenie puste) → 400", (await A("PUT", `/leads/${l1}/external-offers/${e1}`, { monthlyNet: 0, setupNet: null })).status === 400);
  ok("2l: PUT status „accepted” → 400 (wybór tylko przez choose)", (await A("PUT", `/leads/${l1}/external-offers/${e1}`, { status: "accepted" })).status === 400);
  // Kwoty-reguła 2026-11-30 (R6): kwota-string „1.500” to 400 z polem, nie cicha 1,5.
  const amb1 = await v({ monthlyNet: "1.500" });
  ok("2n: abonament „1.500” → 400 „wpisz 1500 albo 1,50”", amb1.status === 400 && /Abonament miesięczny netto: niejednoznaczne „1\.500” — wpisz 1500 albo 1,50/.test(amb1.error ?? ""), amb1);
  const amb2 = await v({ setupNet: "12.000" });
  ok("2o: wdrożenie „12.000” → 400 z polem", amb2.status === 400 && /Wdrożenie .*niejednoznaczne „12\.000”/.test(amb2.error ?? ""), amb2);
  ok("2m: nic nie dopisało się po błędach", db.select().from(schema.leadExternalOffers).where(eq(schema.leadExternalOffers.leadId, l1)).all().length === 1);
  {
    // Poprawne zapisy dalej przechodzą: „1.50”, „1 234,56”, liczba JSON 1.5 (reguła tylko dla stringów).
    const okA = await v({ monthlyNet: "1 234,56", setupNet: "1.50" });
    const okB = await v({ monthlyNet: 1.5 });
    const idA = okA.data?.item?.id as number | undefined;
    const rowA = idA ? db.select().from(schema.leadExternalOffers).where(eq(schema.leadExternalOffers.id, idA)).get() : null;
    ok("2p: „1 234,56” i „1.50” → 201 (1234,56 / 1,5)", okA.status === 201 && rowA?.monthlyNet === 1234.56 && rowA?.setupNet === 1.5, { okA, rowA });
    ok("2q: liczba JSON 1.5 → 201 (bez R6)", okB.status === 201, okB);
    // Sprzątanie przez trasę (jak użytkownik) — kwota szansy wraca do stanu sprzed testu.
    for (const r of [okA, okB]) if (r.data?.item?.id) await A("DELETE", `/leads/${l1}/external-offers/${r.data.item.id}`);
  }

  // =========================================================================
  // 3. Uprawnienia
  // =========================================================================
  ok("3a: B GET cudzej szansy → 404", (await B("GET", `/leads/${l1}/external-offers`)).status === 404);
  ok("3b: B POST → 404", (await B("POST", `/leads/${l1}/external-offers`, { ...VALID, number: "B-1" })).status === 404);
  ok("3c: B PUT → 404", (await B("PUT", `/leads/${l1}/external-offers/${e1}`, { monthlyNet: 1 })).status === 404);
  ok("3d: B choose → 404", (await B("POST", `/leads/${l1}/external-offers/${e1}/choose`)).status === 404);
  ok("3e: B DELETE → 404", (await B("DELETE", `/leads/${l1}/external-offers/${e1}`)).status === 404);
  ok("3f: konto bez handlowy/* → 403", (await NOS("GET", `/leads/${l1}/external-offers`)).status === 403);
  const l2 = await newLead("L2");
  ok("3g: oferta innej szansy przez ścieżkę L2 → 404", (await A("PUT", `/leads/${l2}/external-offers/${e1}`, { monthlyNet: 1 })).status === 404);
  ok("3h: oferta nietknięta", extRow(e1)?.monthlyNet === 500);

  // =========================================================================
  // 4. Bramka etapu „Oferta”
  // =========================================================================
  const g = await A("PATCH", `/leads/${l2}/stage`, { stage: "oferta" });
  ok("4a: bez oferty → 400 STAGE_GATE z brakiem „offer”", g.status === 400 && g.code === "STAGE_GATE" && (g.missing ?? []).includes("offer"), g);
  const c2 = await A("POST", `/leads/${l2}/external-offers`, { number: "VT-2", monthlyNet: 0, setupNet: 1500 });
  ok("4b: oferta tylko z wdrożeniem (abonament 0, data domyślna = dziś) → 201", c2.status === 201 && c2.data.item.offerDate === TODAY, c2);
  ok("4c: szansa sama przeszła na „oferta”", leadRow(l2).stage === "oferta");
  const l3 = (await A("POST", "/leads", { title: `${PREFIX} L3 goła`, prospectName: `${PREFIX} F L3`, prospectNip: freshNip(), prospectPhone: "600100200" })).data.id as number;
  const c3 = await A("POST", `/leads/${l3}/external-offers`, { number: "VT-3", monthlyNet: 100 });
  ok("4d: szansa bez kompletu: oferta powstaje, etap stoi", c3.status === 201 && leadRow(l3).stage === "nowy", { c3, stage: leadRow(l3).stage });

  // =========================================================================
  // 5. Wybór oferty, współistnienie z ofertą CRM
  // =========================================================================
  const crm1 = await crmOffer(l1, 700, 24);
  const d5 = await A("GET", `/leads/${l1}`);
  ok("5a: nowsza wysłana oferta CRM wygrywa z wysłaną V-Tools (ta sama data)", d5.data.chosenOffer?.source === "crm" && d5.data.chosenOffer.id === crm1, d5.data.chosenOffer);
  ok("5b: kwota szansy z oferty CRM", leadRow(l1).estimatedMonthly === 700, leadRow(l1).estimatedMonthly);
  const ch1 = await A("POST", `/leads/${l1}/external-offers/${e1}/choose`);
  ok("5c: „Wybierz tę ofertę” → 200, status accepted", ch1.status === 200 && ch1.data.item.status === "accepted" && ch1.data.chosenOffer?.source === "vtools", ch1);
  ok("5d: wybrana V-Tools bije wysłaną CRM — kwota szansy 500", leadRow(l1).estimatedMonthly === 500, leadRow(l1).estimatedMonthly);
  ok("5e: dziennik: „Wybrano ofertę V-Tools nr …”", leadLog(l1).some((r) => r.action === "status_changed" && r.field === "vtools_offer" && /^Wybrano ofertę V-Tools nr VT\/2026\/101/.test(r.summary ?? "")));
  const c5 = await A("POST", `/leads/${l1}/external-offers`, { number: "VT/2026/102", monthlyNet: 650, contractMonths: 48, cameraCount: 9 });
  const e2 = c5.data.item.id as number;
  ok("5f: druga oferta V-Tools (wysłana) nie zmienia wyboru", leadRow(l1).estimatedMonthly === 500 && extRow(e1)?.status === "accepted", leadRow(l1));
  const ch2 = await A("POST", `/leads/${l1}/external-offers/${e2}/choose`);
  ok("5g: wybór drugiej → pierwsza wraca na „wysłana” (jedna wybrana)", ch2.status === 200 && extRow(e2)?.status === "accepted" && extRow(e1)?.status === "sent", { e1: extRow(e1)?.status, e2: extRow(e2)?.status });
  ok("5h: kwota szansy z nowo wybranej (650)", leadRow(l1).estimatedMonthly === 650, leadRow(l1).estimatedMonthly);
  ok("5i: dziennik wyboru wymienia poprzednią", leadLog(l1).some((r) => /Wybrano ofertę V-Tools nr VT\/2026\/102 \(zamiast V-Tools nr VT\/2026\/101\)/.test(r.summary ?? "")));
  // Oferta CRM zaakceptowana blokuje wybór oferty V-Tools.
  const l4 = await newLead("L4");
  const crm4 = await crmOffer(l4, 300, 12);
  const c4 = await A("POST", `/leads/${l4}/external-offers`, { number: "VT-4", monthlyNet: 280 });
  db.update(schema.offers).set({ status: "accepted" }).where(eq(schema.offers.id, crm4)).run();
  const ch4 = await A("POST", `/leads/${l4}/external-offers/${c4.data.item.id}/choose`);
  ok("5j: zaakceptowana oferta CRM → wybór V-Tools 409 CRM_OFFER_ACCEPTED", ch4.status === 409 && ch4.code === "CRM_OFFER_ACCEPTED", ch4);
  db.update(schema.offers).set({ status: "sent" }).where(eq(schema.offers.id, crm4)).run();

  // =========================================================================
  // 6. Prefill arkusza wygranej
  // =========================================================================
  const p6 = await A("GET", `/leads/${l1}/win-prefill`);
  const opt = (p6.data?.offers ?? []).find((o: { id: number }) => o.id === -e2);
  ok("6a: lista ofert arkusza: V-Tools z ujemnym id, source=vtools, do wybrania", !!opt && opt.source === "vtools" && opt.externalOfferId === e2 && opt.selectable === true && opt.number === "V-Tools nr VT/2026/102", p6.data?.offers);
  ok("6b: domyślnie wybrana = wybrana oferta V-Tools", p6.data?.selectedOfferId === -e2, p6.data?.selectedOfferId);
  ok("6c: abonament, umowa i kamery z oferty V-Tools (źródło offer)",
    p6.data.values.monthlyAmount === 650 && p6.data.values.contractLengthMonths === 48 && p6.data.values.cameraCount === 9 && p6.data.sources.monthlyAmount === "offer" && p6.data.sources.cameraCount === "offer",
    { v: p6.data.values, s: p6.data.sources });
  ok("6d: uwagi zlecenia z numerem V-Tools", /Z oferty V-Tools nr VT\/2026\/102/.test(p6.data.values.notes ?? ""), p6.data.values.notes);
  const p6b = await A("GET", `/leads/${l1}/win-prefill?externalOfferId=${e1}`);
  ok("6e: ?externalOfferId= wybiera ofertę V-Tools (500, 36 mies., 6 kamer)",
    p6b.data?.selectedOfferId === -e1 && p6b.data.values.monthlyAmount === 500 && p6b.data.values.contractLengthMonths === 36 && p6b.data.values.cameraCount === 6, p6b.data?.values);
  const p6c = await A("GET", `/leads/${l1}/win-prefill?offerId=${-c2.data.item.id}`);
  ok("6f: oferta V-Tools innej szansy → 400", p6c.status === 400, p6c);
  const rej = await A("PUT", `/leads/${l1}/external-offers/${e1}`, { status: "rejected" });
  ok("6g: „Klient odrzucił” → rejected", rej.status === 200 && extRow(e1)?.status === "rejected", rej);
  const p6d = await A("GET", `/leads/${l1}/win-prefill`);
  ok("6h: odrzucona V-Tools w arkuszu niewybieralna", (p6d.data.offers ?? []).find((o: { id: number }) => o.id === -e1)?.selectable === false);
  const g6 = await A("GET", `/leads/${l2}/win-prefill`);
  ok("6i: oferta bez abonamentu (0 zł) → abonament pusty, nie szacunek szansy", g6.data.values.monthlyAmount === null && g6.data.selectedOfferId === -c2.data.item.id, g6.data.values);

  // =========================================================================
  // 7. Wyłącznik
  // =========================================================================
  ok("7a: konto bez admina nie zmieni ustawienia → 403", (await A("PUT", "/admin/company/settings", { vtoolsOffersEnabled: false })).status === 403);
  const off = await ADM("PUT", "/admin/company/settings", { vtoolsOffersEnabled: false });
  ok("7b: admin wyłącza (panel Firma) → 200", off.status === 200 && off.data?.values?.vtoolsOffersEnabled === false, off);
  const blocked = await A("POST", `/leads/${l1}/external-offers`, { number: "VT-OFF", monthlyNet: 10 });
  ok("7c: dodanie przy wyłączniku → 400 VTOOLS_DISABLED", blocked.status === 400 && blocked.code === "VTOOLS_DISABLED", blocked);
  const d7 = await A("GET", `/leads/${l1}`);
  ok("7d: szczegóły: enabled=false, istniejące widoczne", d7.data.externalOffersEnabled === false && d7.data.externalOffers.length === 2, { en: d7.data.externalOffersEnabled, n: d7.data.externalOffers?.length });
  const edit7 = await A("PUT", `/leads/${l1}/external-offers/${e2}`, { description: "poprawka przy wyłączniku" });
  ok("7e: edycja istniejącej przy wyłączniku → 200", edit7.status === 200, edit7);
  ok("7f: istniejąca dalej liczy się w lejku (kwota, bramka)", leadRow(l1).estimatedMonthly === 650 && !(d7.data.readiness.missing ?? []).some((m: { key: string }) => m.key === "offer"));
  {
    // Kwoty-reguła 2026-11-30 (R6): stawka w zł (panel Firma) przysłana jako „1.500” → 400, nie cicha 1,5 zł/km.
    const amb = await ADM("PUT", "/admin/company/settings", { rateKm: "1.500" });
    ok("R6: stawka za km „1.500” → 400 „wpisz 1500 albo 1,50”", amb.status === 400 && /Stawka za kilometr: niejednoznaczne „1\.500” — wpisz 1500 albo 1,50/.test(amb.error ?? ""), amb);
    // K2 (retest 2026-11-30): „1.500 zł” omijało regułę (cicha 1,5 zł/h).
    const ambZl = await ADM("PUT", "/admin/company/settings", { rateHour: "1.500 zł" });
    ok("R6/K2: stawka RBH „1.500 zł” → 400", ambZl.status === 400 && /niejednoznaczne „1\.500 zł”/.test(ambZl.error ?? ""), ambZl);
    const pct = await ADM("PUT", "/admin/company/settings", { minMarginPct: "12.500" });
    ok("R6: procent „12.500” → 200 (procent, bez reguły kwot)", pct.status === 200 && pct.data?.values?.minMarginPct === 12.5, pct);
    await ADM("PUT", "/admin/company/settings", { minMarginPct: null });
  }
  const on = await ADM("PUT", "/admin/company/settings", { vtoolsOffersEnabled: true });
  ok("7g: ponowne włączenie → 200", on.status === 200 && on.data?.values?.vtoolsOffersEnabled === true, on);

  // =========================================================================
  // 8. Wygrana szansy opartej WYŁĄCZNIE na ofercie V-Tools
  // =========================================================================
  const l5 = await newLead("L5 tylko V-Tools");
  const c8 = await A("POST", `/leads/${l5}/external-offers`, { number: "VT/2026/555", monthlyNet: 820, setupNet: 12000, contractMonths: 36, cameraCount: 10, description: "12 kamer, wideoweryfikacja" });
  const c8b = await A("POST", `/leads/${l5}/external-offers`, { number: "VT/2026/556", monthlyNet: 900 });
  const e8 = c8.data.item.id as number;
  const w8 = await A("POST", `/leads/${l5}/win`, { offerId: -e8, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid" });
  ok("8a: wygrana z ofertą V-Tools → 201 + zlecenie", w8.status === 201 && typeof w8.data?.orderId === "number", w8);
  if (w8.status === 201) {
    const ord = db.select().from(schema.orders).where(eq(schema.orders.id, w8.data.orderId)).get()!;
    ok("8b: zlecenie: numer V-Tools w polu vtoolsOfferNumber", ord.vtoolsOfferNumber === "VT/2026/555", ord.vtoolsOfferNumber);
    ok("8c: zlecenie: abonament, umowa, kamery z oferty V-Tools", ord.monthlyAmount === 820 && ord.contractLengthMonths === 36 && ord.cameraCount === 10, { m: ord.monthlyAmount, c: ord.contractLengthMonths, k: ord.cameraCount });
    ok("8d: zlecenie powiązane z szansą", ord.leadId === l5 && leadRow(l5).orderId === ord.id && leadRow(l5).stage === "wygrany");
    ok("8e: wygrana oferta V-Tools → accepted, druga → rejected", extRow(e8)?.status === "accepted" && extRow(c8b.data.item.id)?.status === "rejected", { a: extRow(e8)?.status, b: extRow(c8b.data.item.id)?.status });
    ok("8f: odpowiedź: acceptedExternalOfferId + closedExternalOfferIds", w8.data.acceptedExternalOfferId === e8 && (w8.data.closedExternalOfferIds ?? []).includes(c8b.data.item.id), w8.data);
    ok("8g: wpis „won” z numerem V-Tools", leadLog(l5).some((r) => r.action === "won" && /oferta V-Tools nr VT\/2026\/555/.test(r.summary ?? "")), leadLog(l5).map((r) => r.summary));
    const after = await A("POST", `/leads/${l5}/external-offers`, { number: "VT-PO", monthlyNet: 1 });
    ok("8h: po wygranej dodanie → 409 LEAD_CLOSED", after.status === 409 && after.code === "LEAD_CLOSED", after);
    ok("8i: po wygranej edycja → 409", (await A("PUT", `/leads/${l5}/external-offers/${e8}`, { monthlyNet: 1 })).status === 409);
  }
  // Wariant `externalOfferId` w body + konflikt z offerId.
  const l6 = await newLead("L6 externalOfferId");
  const c6 = await A("POST", `/leads/${l6}/external-offers`, { number: "VT-6", monthlyNet: 300, contractMonths: 24, cameraCount: 4 });
  const both = await A("POST", `/leads/${l6}/win`, { offerId: 5, externalOfferId: c6.data.item.id, serviceStartDate: TODAY });
  ok("8j: offerId + externalOfferId naraz → 400", both.status === 400, both);
  const w6 = await A("POST", `/leads/${l6}/win`, { externalOfferId: c6.data.item.id, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid" });
  ok("8k: wygrana przez externalOfferId → 201, numer w zleceniu", w6.status === 201 && db.select().from(schema.orders).where(eq(schema.orders.id, w6.data.orderId)).get()?.vtoolsOfferNumber === "VT-6", w6);

  // =========================================================================
  // 9. Wygrana ofertą CRM zamyka oferty V-Tools; usunięcie cofa kwotę
  // =========================================================================
  const w9 = await A("POST", `/leads/${l1}/win`, { offerId: crm1, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 5 });
  ok("9a: wygrana ofertą CRM → 201", w9.status === 201, w9);
  if (w9.status === 201) {
    ok("9b: otwarte oferty V-Tools (wybrana i wysłana) → rejected", extRow(e2)?.status === "rejected" && (w9.data.closedExternalOfferIds ?? []).includes(e2), { e2: extRow(e2)?.status, r: w9.data.closedExternalOfferIds });
    ok("9c: zlecenie bez numeru V-Tools", db.select().from(schema.orders).where(eq(schema.orders.id, w9.data.orderId)).get()?.vtoolsOfferNumber == null);
  }
  const est2Before = leadRow(l2).estimatedSetup;
  const del = await A("DELETE", `/leads/${l2}/external-offers/${c2.data.item.id}`);
  ok("9d: DELETE → 200, lista pusta", del.status === 200 && del.data.items.length === 0 && del.data.chosenOffer === null, del);
  ok("9e: kwota z oferty wraca do kwoty sprzed oferty (pusta)", est2Before === 1500 && leadRow(l2).estimatedSetup === null, { before: est2Before, after: leadRow(l2).estimatedSetup });
  ok("9f: dziennik: usunięcie (unlinked)", leadLog(l2).some((r) => r.action === "unlinked" && r.field === "vtools_offer"));
  ok("9g: DELETE drugi raz → 404", (await A("DELETE", `/leads/${l2}/external-offers/${c2.data.item.id}`)).status === 404);
  const g9 = await A("PATCH", `/leads/${l2}/stage`, { stage: "negocjacje" });
  ok("9h: bez oferty bramka „Oferta” znów blokuje dalszy etap", g9.status === 400 && (g9.missing ?? []).includes("offer"), g9);

  // =========================================================================
  // 10. Poprawki po teście adwersarskim 2026-11-28 (V1–V3)
  // =========================================================================
  // V1: PUT bez zmian nie przestawia „kto/kiedy zmieniał” i nie dopisuje wpisu na oś czasu.
  const l10 = await newLead("L10 V1");
  const c10 = await A("POST", `/leads/${l10}/external-offers`, { number: "VT-V1", monthlyNet: 300, setupNet: 1000, contractMonths: 24, cameraCount: 3, description: "opis" });
  const e10 = c10.data.item.id as number;
  db.update(schema.leadExternalOffers).set({ updatedAt: "2026-01-01 00:00:00" }).where(eq(schema.leadExternalOffers.id, e10)).run();
  const logN = () => leadLog(l10).filter((r) => r.field === "vtools_offer").length;
  const logBefore = logN();
  const leadUpdBefore = leadRow(l10).updatedAt;
  const v1a = await ADM("PUT", `/leads/${l10}/external-offers/${e10}`, {});
  ok("V1a: PUT {} (admin) → 200, updated_by/updated_at bez zmian", v1a.status === 200 && extRow(e10)?.updatedBy === userA.id && extRow(e10)?.updatedAt === "2026-01-01 00:00:00", { s: v1a.status, r: extRow(e10) });
  const v1b = await ADM("PUT", `/leads/${l10}/external-offers/${e10}`, { number: " VT-V1 ", monthlyNet: "300,00", setupNet: 1000, contractMonths: 24, cameraCount: 3, description: "opis ", status: "sent" });
  ok("V1b: PUT z identycznymi polami → 200, bez zmiany autora i daty", v1b.status === 200 && extRow(e10)?.updatedBy === userA.id && extRow(e10)?.updatedAt === "2026-01-01 00:00:00" && v1b.data?.item?.id === e10, { s: v1b.status, r: extRow(e10) });
  ok("V1c: brak nowego wpisu na osi czasu i bez touchLead", logN() === logBefore && leadRow(l10).updatedAt === leadUpdBefore, { before: logBefore, after: logN() });
  const v1d = await ADM("PUT", `/leads/${l10}/external-offers/${e10}`, { cameraCount: 4 });
  ok("V1d: faktyczna zmiana → updated_by = zmieniający + wpis", v1d.status === 200 && extRow(e10)?.updatedBy === admin.id && extRow(e10)?.updatedAt !== "2026-01-01 00:00:00" && logN() === logBefore + 1, { r: extRow(e10), n: logN() });

  // V2: duplikat numeru po normalizacji (polskie litery, znaki niewidoczne, NBSP); zapis bez znaków niewidocznych.
  const v2a = await A("POST", `/leads/${l10}/external-offers`, { number: "ŻÓŁW/1", monthlyNet: 10 });
  const v2b = await A("POST", `/leads/${l10}/external-offers`, { number: "żółw/1", monthlyNet: 10 });
  ok("V2a: ŻÓŁW/1 potem żółw/1 → 201, 409", v2a.status === 201 && v2b.status === 409, { a: v2a.status, b: v2b.status });
  const v2c = await A("POST", `/leads/${l10}/external-offers`, { number: "VT-V1\u200B", monthlyNet: 10 });
  ok("V2b: ten sam numer ze spacją zerowej szerokości → 409", v2c.status === 409, v2c);
  const v2d = await A("POST", `/leads/${l10}/external-offers`, { number: "\u200B\uFEFF", monthlyNet: 10 });
  ok("V2c: numer z samych znaków niewidocznych → 400", v2d.status === 400, v2d);
  const v2e = await A("POST", `/leads/${l10}/external-offers`, { number: "VT\u00A0 2026\u200D/9", monthlyNet: 10 });
  ok("V2d: zapisany numer oczyszczony (NBSP → spacja, bez zero-width, jedna spacja)", v2e.status === 201 && v2e.data.item.number === "VT 2026/9", v2e.data?.item?.number);
  const v2f = await A("POST", `/leads/${l10}/external-offers`, { number: "vt 2026/9", monthlyNet: 10 });
  ok("V2e: ten sam numer inną wielkością liter → 409", v2f.status === 409, v2f);
  const v2g = await A("POST", `/leads/${l10}/external-offers`, { number: "ZO\u0301ŁW/1", monthlyNet: 10 });
  ok("V2f: ZÓŁW/1 (Z bez kropki, Ó rozłożone) to inny numer niż ŻÓŁW/1 → 201", v2g.status === 201, v2g);
  const v2h = await A("POST", `/leads/${l10}/external-offers`, { number: "Z\u0307O\u0301\u0141W/1", monthlyNet: 10 });
  ok("V2g: Ż i Ó w postaci rozłożonej (NFD) → 409 jak ŻÓŁW/1", v2h.status === 409, v2h);
  const v2i = await A("PUT", `/leads/${l10}/external-offers/${v2a.data.item.id}`, { number: "Żółw/1" });
  ok("V2h: zmiana wielkości liter własnego numeru → 200 (to nie duplikat)", v2i.status === 200 && extRow(v2a.data.item.id)?.number === "Żółw/1", v2i);
  const v2j = await A("PUT", `/leads/${l10}/external-offers/${v2a.data.item.id}`, { number: "vt-v1" });
  ok("V2i: PUT na numer innej oferty szansy → 409", v2j.status === 409, v2j);

  // V3 → migracja 0128 (D2): kwota wdrożenia wybranej oferty trafia do POLA zlecenia (`setupAmount` + `setupNote`),
  // a nie linią „Wdrożenie wg oferty …” do uwag (V-Tools i CRM). Uwagi nowych zleceń nie dublują tej informacji.
  const ordRow = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get();
  const l11 = await newLead("L11 V3 V-Tools");
  const c11 = await A("POST", `/leads/${l11}/external-offers`, { number: "VT-15", monthlyNet: 0, setupNet: 25000, cameraCount: 8, description: "montaż" });
  const pre11 = await A("GET", `/leads/${l11}/win-prefill`);
  ok("V3a: prefill — wdrożenie w polu (25 000, „wg oferty V-Tools nr VT-15”), bez linii w uwagach",
    pre11.data?.values?.setupAmount === 25000 && pre11.data?.values?.setupNote === "wg oferty V-Tools nr VT-15" && !/Wdrożenie wg oferty/.test(pre11.data?.values?.notes ?? ""),
    pre11.data?.values);
  const w11 = await A("POST", `/leads/${l11}/win`, {
    offerId: -c11.data.item.id, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", noSubscription: true, notes: pre11.data.values.notes,
  });
  ok("V3b: wygrana → 201", w11.status === 201, w11);
  if (w11.status === 201) {
    const o11 = ordRow(w11.data.orderId);
    ok("V3c: zlecenie — setupAmount 25000 + opis, uwagi bez linii wdrożenia, „sam montaż” zapisany",
      o11?.setupAmount === 25000 && o11?.setupNote === "wg oferty V-Tools nr VT-15" && !/Wdrożenie wg oferty/.test(o11?.notes ?? "") &&
        /Z oferty V-Tools nr VT-15 — montaż/.test(o11?.notes ?? "") && o11?.noSubscription === true,
      o11);
    // D4/A7: „sam montaż” na nowym obiekcie nie zakłada abonamentowej usługi „Kamery”.
    const per11 = db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, o11!.objectId!)).all();
    ok("V3c2: obiekt „sam montaż” bez okresu Kamery (A7)", !per11.some((p) => p.service === "kamery"), per11);
  }
  // D4/A7: „sam montaż” na nowym obiekcie nie zakłada usług — pusty „Start usług” nie blokuje wygranej (dotąd WIN_MISSING).
  const l11b = await newLead("L11b V3 sam montaż bez startu");
  const c11b = await A("POST", `/leads/${l11b}/external-offers`, { number: "VT-15B", monthlyNet: 0, setupNet: 7000, cameraCount: 3 });
  const w11b = await A("POST", `/leads/${l11b}/win`, {
    offerId: -c11b.data.item.id, serviceStartDate: "", payerInvoiceEmail: "faktury@x.invalid", noSubscription: true,
  });
  ok("V3c3: „sam montaż” bez daty startu usług → 201, zlecenie bez abonamentu, wdrożenie 7000",
    w11b.status === 201 && ordRow(w11b.data.orderId)?.noSubscription === true && ordRow(w11b.data.orderId)?.setupAmount === 7000,
    w11b);
  const l11c = await newLead("L11c V3 abonament bez startu");
  const c11c = await A("POST", `/leads/${l11c}/external-offers`, { number: "VT-15C", monthlyNet: 300, setupNet: 7000, contractMonths: 24, cameraCount: 3 });
  const w11c = await A("POST", `/leads/${l11c}/win`, { offerId: -c11c.data.item.id, serviceStartDate: "", payerInvoiceEmail: "faktury@x.invalid" });
  ok("V3c4: z abonamentem pusty „Start usług” dalej blokuje wygraną (WIN_MISSING serviceStartDate)",
    w11c.status === 400 && JSON.stringify(w11c).includes("\"missing\":[\"serviceStartDate\"]"), w11c);
  // Arkusz przysłał własne uwagi → uwagi zostają jak są (bez dopisanej linii), kwota z oferty w polu.
  const l12 = await newLead("L12 V3 własne uwagi");
  const c12 = await A("POST", `/leads/${l12}/external-offers`, { number: "VT-16", monthlyNet: 200, setupNet: 999.5, contractMonths: 12, cameraCount: 2 });
  const w12 = await A("POST", `/leads/${l12}/win`, { offerId: -c12.data.item.id, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", notes: "Klient prosi o montaż w sobotę" });
  if (w12.status === 201) {
    const o12 = ordRow(w12.data.orderId);
    ok("V3d: własne uwagi bez dopisku, wdrożenie 999,50 w polu", o12?.notes === "Klient prosi o montaż w sobotę" && o12?.setupAmount === 999.5 && o12?.noSubscription === false, o12);
  } else ok("V3d: wygrana L12 → 201", false, w12);
  // Kwota wdrożenia zmieniona w arkuszu → wygrywa arkusz, opis „wg oferty” znika (to już nie kwota z oferty).
  const l13 = await newLead("L13 V3 zmiana kwoty");
  const c13 = await A("POST", `/leads/${l13}/external-offers`, { number: "VT-17", monthlyNet: 200, setupNet: 12500, contractMonths: 12, cameraCount: 2 });
  const w13 = await A("POST", `/leads/${l13}/win`, { offerId: -c13.data.item.id, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", setupAmount: "11 000,50" });
  if (w13.status === 201) {
    const o13 = ordRow(w13.data.orderId);
    ok("V3e: setupAmount z arkusza („11 000,50”) → 11000.5, bez opisu „wg oferty”", o13?.setupAmount === 11000.5 && o13?.setupNote == null, o13);
  } else ok("V3e: wygrana L13 → 201", false, w13);
  const l13b = await newLead("L13b V3 kwota niejednoznaczna");
  const c13b = await A("POST", `/leads/${l13b}/external-offers`, { number: "VT-17b", monthlyNet: 200, setupNet: 1500, contractMonths: 12, cameraCount: 2 });
  const w13b = await A("POST", `/leads/${l13b}/win`, { offerId: -c13b.data.item.id, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", setupAmount: "1.500" });
  ok("V3e2: setupAmount „1.500” (niejednoznaczne) → 400 wskazujące pole", w13b.status === 400 && (w13b.missing ?? []).includes("setupAmount"), w13b);
  // Bez kwoty wdrożenia — puste pole.
  const l14 = await newLead("L14 V3 bez wdrożenia");
  const c14 = await A("POST", `/leads/${l14}/external-offers`, { number: "VT-18", monthlyNet: 200, contractMonths: 12 });
  const pre14 = await A("GET", `/leads/${l14}/win-prefill`);
  ok("V3f: oferta bez wdrożenia → setupAmount null, bez linii w uwagach", pre14.data?.values?.setupAmount == null && !/Wdrożenie wg oferty/.test(pre14.data?.values?.notes ?? ""), pre14.data?.values);
  void c14;
  // Oferta CRM z pozycją jednorazową.
  const l15 = await newLead("L15 V3 CRM");
  const crm15 = await crmOffer(l15, 400, 24);
  {
    const o = await A("GET", `/offers/${crm15}`);
    const sid = o.data.sections[o.data.sections.length - 1].id as number;
    db.update(schema.offers).set({ status: "draft" }).where(eq(schema.offers.id, crm15)).run();
    await A("POST", `/offers/${crm15}/items`, { sectionId: sid, source: "manual", name: "Montaż", qty: 1, unitPrice: 12500, billing: "one_time", kind: "labour" });
    db.update(schema.offers).set({ status: "sent" }).where(eq(schema.offers.id, crm15)).run();
  }
  const num15 = db.select().from(schema.offers).where(eq(schema.offers.id, crm15)).get()!.number;
  const pre15 = await A("GET", `/leads/${l15}/win-prefill?offerId=${crm15}`);
  ok("V3g: oferta CRM z pozycją jednorazową → setupAmount 12500 w prefillu, bez linii w uwagach",
    pre15.data?.values?.setupAmount === 12500 && pre15.data?.values?.setupNote === `wg oferty nr ${num15}` && !/Wdrożenie wg oferty/.test(pre15.data?.values?.notes ?? ""),
    { v: pre15.data?.values, offers: pre15.data?.offers });
  const w15 = await A("POST", `/leads/${l15}/win`, { offerId: crm15, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 2 });
  if (w15.status === 201) {
    const o15 = ordRow(w15.data.orderId);
    ok("V3h: zlecenie z oferty CRM — wdrożenie w polu, uwagi bez linii", o15?.setupAmount === 12500 && o15?.setupNote === `wg oferty nr ${num15}` && !/Wdrożenie wg oferty/.test(o15?.notes ?? ""), o15);
  } else ok("V3h: wygrana L15 → 201", false, w15);
} catch (e) {
  failures++;
  console.error("FAIL wyjątek:", e);
} finally {
  cleanup();
  restoreSetting();
}

console.log(failures ? `\n${failures} błędów` : "\nWszystko OK");
process.exit(failures ? 1 : 0);
