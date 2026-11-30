/**
 * Pipeline leadów — Faza 1 (docs/PIPELINE-FAZA-1-KONTRAKT.md): handlowiec pracuje z karty szansy.
 * Trasy Hono przez `app.request` z PRAWDZIWYM `tabPermissionGuard` — sprawdzamy bramki i
 * kontrolę wierszową „tylko swoje” każdej otwartej/nowej trasy:
 *   1. oferta w TRYBIE SZANSY (konto z `handlowy/leady` bez `technical/oferty`): tylko oferty
 *      widocznych szans, biblioteka tylko do odczytu, koszty wycięte, akceptacja → 409,
 *   2. `GET /leads/:id/win-prefill` + `POST /leads/:id/win` (A vs B, konto bez handlowy/*,
 *      konto z samym `technical/oferty`), zamknięcie pozostałych ofert, idempotencja,
 *   3. `GET /leads/object-options` (cudzy klient tylko po zgodnym NIP-ie, bez kwot),
 *   4. skrót obiektu w `GET /leads/:id`, opiekun w `nip-check`, `GET /leads/:id/offer-defaults`,
 *   5. `PATCH /leads/owners` (admin / `handlowy/wszystkie`),
 *   6. `GET /leads/by-object|by-contractor` (handlowiec swoje, biuro z `objects` wszystko),
 *   7. handlowiec NIE dostaje rejestru zleceń ani kartoteki (403 na `/orders`, `/objects`).
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-pipeline-faza1.ts
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import offersRoutes from "../src/routes/offers.js";
import ordersRoutes from "../src/routes/orders.js";
import servicesRoutes from "../src/routes/services.js";
import companiesRoutes from "../src/routes/companies.js";
import contractorsRoutes from "../src/routes/contractors.js";
import objectsRoutes from "../src/routes/objects.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 600)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__PF1_TEST__";

function cleanup(): void {
  const leadIds = db.select({ id: schema.leads.id }).from(schema.leads).where(like(schema.leads.title, `%${PREFIX}%`)).all().map((r) => r.id);
  const contractorIds = db
    .select({ id: schema.contractors.id })
    .from(schema.contractors)
    .where(like(schema.contractors.name, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  const offerConds = [like(schema.offers.site, `%${PREFIX}%`)];
  if (leadIds.length) offerConds.push(inArray(schema.offers.leadId, leadIds));
  if (contractorIds.length) offerConds.push(inArray(schema.offers.contractorId, contractorIds));
  const offerIds = db.select({ id: schema.offers.id }).from(schema.offers).where(or(...offerConds)).all().map((r) => r.id);
  if (offerIds.length) {
    db.update(schema.offers).set({ orderId: null }).where(inArray(schema.offers.id, offerIds)).run();
    db.delete(schema.offerTextBlocks).where(inArray(schema.offerTextBlocks.offerId, offerIds)).run();
    db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offerIds)).run();
    db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offerIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "offer"), inArray(schema.activityLog.entityId, offerIds))).run();
    db.delete(schema.offers).where(inArray(schema.offers.id, offerIds)).run();
  }
  if (leadIds.length) db.update(schema.leads).set({ orderId: null, objectId: null }).where(inArray(schema.leads.id, leadIds)).run();
  const orderConds = [like(schema.orders.objectName, `%${PREFIX}%`)];
  if (leadIds.length) orderConds.push(inArray(schema.orders.leadId, leadIds));
  if (contractorIds.length) orderConds.push(inArray(schema.orders.payerContractorId, contractorIds));
  const orderIds = db.select({ id: schema.orders.id }).from(schema.orders).where(or(...orderConds)).all().map((r) => r.id);
  if (orderIds.length) db.delete(schema.orders).where(inArray(schema.orders.id, orderIds)).run();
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
    .values({ email: `${PREFIX}${suffix}@example.invalid`, passwordHash: "x", displayName: `${PREFIX}${suffix}`, role, permissions: JSON.stringify(permissions) })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: any; error?: string; missing?: string[] };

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
  app.route("/api/services", servicesRoutes);
  app.route("/api/companies", companiesRoutes);
  app.route("/api/contractors", contractorsRoutes);
  app.route("/api/objects", objectsRoutes);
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

const SALES: PermissionMap = {
  "handlowy/pulpit": "edit",
  "handlowy/leady": "edit",
  "handlowy/kontakty": "edit",
  "handlowy/aktywnosci": "edit",
  "handlowy/kalendarz": "edit",
};
const admin = makeUser("admin", {}, "admin");
const userA = makeUser("repA", SALES);
const userB = makeUser("repB", SALES);
const boss = makeUser("boss", { ...SALES, "handlowy/wszystkie": "view" });
const noSales = makeUser("nosales", { "kadry/pracownicy": "view" });
const tech = makeUser("tech", { "technical/oferty": "edit" });
const office = makeUser("office", { objects: "view" });
// Mieszane: Oferty tylko do odczytu + Leady edit → zapis wyłącznie ofert szans.
const mixed = makeUser("mixed", { ...SALES, "technical/oferty": "view" });

const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${PREFIX}A`, userId: userA.id }).returning().get();
const spB = db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${PREFIX}B`, userId: userB.id }).returning().get();
const spMixed = db.insert(schema.salespeople).values({ firstName: "Mira", lastName: `${PREFIX}M`, userId: mixed.id }).returning().get();

function contractor(label: string, salespersonId: number | null) {
  return db.insert(schema.contractors).values({ name: `${PREFIX} ${label}`, nip: freshNip(), salespersonId, email: "biuro@example.invalid", phone: "322000000" }).returning().get();
}
function object(contractorId: number, label: string, extra: Partial<typeof schema.objects.$inferInsert> = {}) {
  return db
    .insert(schema.objects)
    .values({ contractorId, name: `${PREFIX} ${label}`, address: "ul. Obiektowa 1", type: "monitoring", installationType: "new", hasCameras: true, cameraCount: 6, monthlyZdw: 450, ...extra })
    .returning()
    .get();
}
function lead(label: string, extra: Partial<typeof schema.leads.$inferInsert>) {
  return db.insert(schema.leads).values({ title: `${PREFIX} ${label}`, stage: "oferta", ...extra }).returning().get();
}

const cA = contractor("Klient A", spA.id);
const cB = contractor("Klient B", spB.id);
const cFree = contractor("Klient niczyj", null);
// Faza 2: oferta podaje STAN DOCELOWY kamer (4) — obiekt ma dziś 2 (rozbudowa +2).
const oA = object(cA.id, "Obiekt A", { cameraCount: 2 });
const oB = object(cB.id, "Obiekt B");
// Faza 2: komplet do wygranej (usługa, termin startu, długość umowy — abonament z oferty).
const leadA = lead("Szansa A", { contractorId: cA.id, objectId: oA.id, salespersonId: spA.id, createdBy: userA.id, services: ["kamery"], serviceStartDate: "2026-12-01", contractMonths: 36 });
const leadB = lead("Szansa B", { contractorId: cB.id, objectId: oB.id, salespersonId: spB.id, createdBy: userB.id });
const leadM = lead("Szansa Mixed", { contractorId: cA.id, salespersonId: spMixed.id, createdBy: mixed.id });
db.insert(schema.contacts).values({ leadId: leadA.id, firstName: "Ola", lastName: `${PREFIX}Kontakt`, phone: "601000111", email: "ola@example.invalid" }).run();

const A = clientFor(userA);
const B = clientFor(userB);
const BOSS = clientFor(boss);
const NOS = clientFor(noSales);
const TECH = clientFor(tech);
const OFFICE = clientFor(office);
const MIX = clientFor(mixed);
const ADM = clientFor(admin);

function addManualItem(offerId: number, unitPrice: number, billing: "one_time" | "monthly" = "monthly") {
  const sec = db.insert(schema.offerSections).values({ offerId, category: "cctv", title: `${PREFIX} sekcja`, params: JSON.stringify({ cameras: 4 }) }).returning().get();
  db.insert(schema.offerItems).values({ offerId, sectionId: sec.id, source: "manual", name: `${PREFIX} poz`, qty: 1, unitPrice, unitCost: 10, billing, kind: "labour" }).run();
  return sec.id;
}

try {
  // =========================================================================
  // 1. Oferta w trybie szansy
  // =========================================================================
  const noLead = await A("POST", "/offers", { site: `${PREFIX} bez szansy` });
  ok("1a: tryb szansy — POST /offers bez leadId → 400", noLead.status === 400, noLead);
  const foreign = await A("POST", "/offers", { leadId: leadB.id, site: `${PREFIX} cudza` });
  ok("1b: POST /offers na cudzą szansę → 400", foreign.status === 400, foreign);
  const offA = await A("POST", "/offers", { leadId: leadA.id, salespersonId: spB.id });
  ok("1c: POST /offers na swoją szansę → 201", offA.status === 201, offA);
  ok("1c: oferta z szansy ma leadId i handlowca SZANSY (nie z body)", offA.data?.leadId === leadA.id && offA.data?.salespersonId === spA.id, offA.data);
  const offAId = offA.data.id as number;
  const secA = addManualItem(offAId, 500);

  const offB = await B("POST", "/offers", { leadId: leadB.id });
  ok("1d: handlowiec B zakłada ofertę swojej szansy → 201", offB.status === 201, offB);
  const offBId = offB.data.id as number;
  const techOff = await TECH("POST", "/offers", { site: `${PREFIX} techniczna`, salespersonId: spA.id });
  ok("1e: technik zakłada ofertę bez szansy → 201", techOff.status === 201, techOff);
  const techOffId = techOff.data.id as number;

  const getOwn = await A("GET", `/offers/${offAId}`);
  ok("1f: A czyta swoją ofertę → 200", getOwn.status === 200, getOwn);
  ok("1f: bez `technical/oferty-koszty` koszty wycięte", JSON.stringify(getOwn.data).includes("unitCost") === false, Object.keys(getOwn.data?.items?.[0] ?? {}));
  ok("1g: B nie czyta oferty A → 404", (await B("GET", `/offers/${offAId}`)).status === 404);
  ok("1g: B nie zmienia oferty A → 404", (await B("PUT", `/offers/${offAId}`, { notes: "x" })).status === 404);
  ok("1g: B nie dodaje sekcji do oferty A → 404", (await B("POST", `/offers/${offAId}/sections`, { category: "cctv", title: "x" })).status === 404);
  ok("1h: A nie czyta oferty bez szansy (nawet z sobą jako handlowcem) → 404", (await A("GET", `/offers/${techOffId}`)).status === 404);
  const numSlug = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, "");
  ok("1h: A nie czyta oferty bez szansy po numerze → 404", (await A("GET", `/offers/number/${numSlug(techOff.data.number)}`)).status === 404);
  ok("1h: A nie czyta oferty B po numerze → 404", (await A("GET", `/offers/number/${numSlug(offB.data.number)}`)).status === 404);
  const listA = await A("GET", "/offers");
  const listIds = (listA.data as { id: number }[]).map((o) => o.id);
  ok("1i: lista A = tylko oferty jego szans", listA.status === 200 && listIds.includes(offAId) && !listIds.includes(offBId) && !listIds.includes(techOffId), listIds);
  ok("1j: odpięcie szansy w trybie szansy → 400", (await A("PUT", `/offers/${offAId}`, { leadId: null })).status === 400);
  ok("1j: przepięcie na cudzą szansę → 400", (await A("PUT", `/offers/${offAId}`, { leadId: leadB.id })).status === 400);
  const putOk = await A("PUT", `/offers/${offAId}`, { notes: `${PREFIX} notatka`, discountPct: 0 });
  ok("1k: A edytuje nagłówek swojej oferty → 200", putOk.status === 200, putOk);

  // Biblioteka: odczyt tak, zapis nie.
  ok("1l: GET /offers/packages → 200", (await A("GET", "/offers/packages")).status === 200);
  ok("1l: GET /offers/texts → 200", (await A("GET", "/offers/texts")).status === 200);
  ok("1l: GET /offers/config → 200", (await A("GET", "/offers/config")).status === 200);
  const items = await A("GET", "/offers/catalog/items");
  ok("1l: katalog pozycji → 200 bez ceny zakupu", items.status === 200 && !JSON.stringify(items.data?.[0] ?? {}).includes("purchasePrice"), items.data?.[0]);
  ok("1m: POST /offers/packages → 403", (await A("POST", "/offers/packages", { name: "x" })).status === 403);
  ok("1m: PUT /offers/texts/1 → 403", (await A("PUT", "/offers/texts/1", { title: "x" })).status === 403);
  ok("1m: DELETE /offers/packages/1 → 403", (await A("DELETE", "/offers/packages/1")).status === 403);
  ok("1m: save-as-package → 403", (await A("POST", `/offers/${offAId}/sections/${secA}/save-as-package`, { name: "x" })).status === 403);
  ok("1m: from-monitoring → 403", (await A("POST", "/offers/from-monitoring/1", {})).status === 403);
  const techPkg = await TECH("POST", "/offers/packages", {});
  ok("1n: technik z kluczem Ofert NIE dostaje 403 na bibliotece", techPkg.status !== 403, techPkg);
  const svc = await A("GET", "/services");
  ok("1o: GET /services → 200 bez kosztu", svc.status === 200 && !(svc.data?.[0] && "cost" in svc.data[0]), svc.data?.[0]);
  ok("1o: POST /services → 403", (await A("POST", "/services", { name: "x" })).status === 403);
  ok("1p: GET /companies → 200", (await A("GET", "/companies")).status === 200);
  const pick = await A("GET", `/contractors/pick?q=${encodeURIComponent(PREFIX)}&limit=30`);
  const pickIds = (pick.data as { id: number }[] | undefined)?.map((r) => r.id) ?? [];
  ok("1q: /contractors/pick zawężony do moich klientów", pick.status === 200 && pickIds.includes(cA.id) && !pickIds.includes(cB.id), pickIds);

  // Akceptacja oferty z szansą → 409 (wygrana z karty).
  db.update(schema.offers).set({ status: "sent" }).where(eq(schema.offers.id, offAId)).run();
  const acc = await A("POST", `/offers/${offAId}/accept`, {});
  ok("1r: akceptacja oferty z szansą → 409 „z karty szansy”", acc.status === 409 && /karty szansy/.test(acc.error ?? ""), acc);
  ok("1r: GET oferty → acceptBlocker", /karty szansy/.test((await A("GET", `/offers/${offAId}`)).data?.offer?.acceptBlocker ?? ""));

  // Konta bez handlowy/*.
  ok("1s: konto bez handlowy/* i bez Ofert → /offers 403", (await NOS("GET", "/offers")).status === 403);
  ok("1s: konto bez handlowy/* → /leads/:id 403", (await NOS("GET", `/leads/${leadA.id}`)).status === 403);
  ok("1t: technik (Oferty, bez handlowy/*) czyta ofertę szansy → 200 (bez zmian)", (await TECH("GET", `/offers/${offAId}`)).status === 200);

  // Mieszane: Oferty view + Leady edit.
  db.update(schema.offers).set({ salespersonId: spMixed.id }).where(eq(schema.offers.id, techOffId)).run();
  ok("1u: mixed (Oferty view) czyta swoją ofertę bez szansy → 200", (await MIX("GET", `/offers/${techOffId}`)).status === 200);
  ok("1u: mixed NIE zmienia oferty bez szansy (zapis tylko ofert szans) → 404", (await MIX("PUT", `/offers/${techOffId}`, { notes: "x" })).status === 404);
  const offM = await MIX("POST", "/offers", { leadId: leadM.id });
  ok("1u: mixed zakłada ofertę swojej szansy → 201", offM.status === 201, offM);

  // =========================================================================
  // 1v. Przegląd Faz 0–1, K1: id oferty w innej postaci (731.0, 0x…, 731e0, +731)
  //     nie omija bramki „tylko swoje” / trybu szansy — każde 400 albo 404.
  // =========================================================================
  {
    const variants = (id: number) => [`${id}.0`, `0x${id.toString(16)}`, `${id}e0`, `+${id}`, `%2B${id}`, ` ${id}`.replace(" ", "%20")];
    const deny = (r: Res) => r.status === 400 || r.status === 404;
    for (const target of [techOffId, offBId]) {
      for (const v of variants(target)) {
        ok(`K1: GET /offers/${v} → 400/404`, deny(await A("GET", `/offers/${v}`)));
        ok(`K1: PUT /offers/${v} → 400/404`, deny(await A("PUT", `/offers/${v}`, { notes: "x" })));
        ok(`K1: POST /offers/${v}/share → 400/404`, deny(await A("POST", `/offers/${v}/share`)));
        ok(`K1: POST /offers/${v}/accept → 400/404`, deny(await A("POST", `/offers/${v}/accept`, {})));
        ok(`K1: POST /offers/${v}/sections → 400/404`, deny(await A("POST", `/offers/${v}/sections`, { category: "cctv", title: "x" })));
      }
    }
    for (const v of [`${secA}.0`, `0x${secA.toString(16)}`, `${secA}e0`, `+${secA}`]) {
      const r = await A("POST", `/offers/${offAId}/sections/${v}/save-as-package`, { name: "x" });
      ok(`K1: save-as-package z sid ${v} → 400/403/404`, r.status === 400 || r.status === 403 || r.status === 404, r);
    }
    ok("K1: notatka oferty B nietknięta", db.select().from(schema.offers).where(eq(schema.offers.id, offBId)).get()?.notes !== "x");
    ok("K1: brak zlecenia z oferty technika", db.select().from(schema.offers).where(eq(schema.offers.id, techOffId)).get()?.orderId == null);
    ok("K1: brak tokenu linku do oferty technika", db.select().from(schema.offers).where(eq(schema.offers.id, techOffId)).get()?.shareToken == null);
    ok("K1: kanoniczne id dalej działa (A: swoja oferta)", (await A("GET", `/offers/${offAId}`)).status === 200);
  }

  // =========================================================================
  // 2. Wygrana
  // =========================================================================
  const secondA = await A("POST", "/offers", { leadId: leadA.id });
  ok("2a: druga oferta (wariant) → 201", secondA.status === 201, secondA);
  const secondAId = secondA.data.id as number;
  ok("2b: B nie widzi prefillu szansy A → 404", (await B("GET", `/leads/${leadA.id}/win-prefill`)).status === 404);
  ok("2b: B nie wygrywa szansy A → 404", (await B("POST", `/leads/${leadA.id}/win`, { noOffer: true })).status === 404);
  ok("2c: konto bez handlowy/* → win 403", (await NOS("POST", `/leads/${leadA.id}/win`, { noOffer: true })).status === 403);
  ok("2c: technik z samym Oferty → win-prefill 403", (await TECH("GET", `/leads/${leadA.id}/win-prefill`)).status === 403);
  ok("2c: technik z samym Oferty → win 403", (await TECH("POST", `/leads/${leadA.id}/win`, { offerId: offAId })).status === 403);
  const pre = await A("GET", `/leads/${leadA.id}/win-prefill`);
  ok("2d: prefill → 200, domyślnie oferta „sent”", pre.status === 200 && pre.data.selectedOfferId === offAId, pre.data?.selectedOfferId);
  ok("2d: prefill: obie oferty szansy do wyboru", pre.data.offers.length === 2, pre.data.offers);
  ok("2d: prefill: abonament z oferty, źródło offer", pre.data.values.monthlyAmount === 500 && pre.data.sources.monthlyAmount === "offer", [pre.data.values.monthlyAmount, pre.data.sources.monthlyAmount]);
  ok("2d: prefill: obiekt z kartoteki (istniejący)", pre.data.object.mode === "existing" && pre.data.values.objectName === oA.name && pre.data.sources.objectName === "object", pre.data.object);
  ok("2d: prefill: zlecający z kontaktu szansy", pre.data.values.requesterName === `Ola ${PREFIX}Kontakt` && pre.data.sources.requesterName === "lead", pre.data.values.requesterName);
  ok("2d: prefill: kamery z oferty (params.cameras)", pre.data.values.cameraCount === 4 && pre.data.sources.cameraCount === "offer", pre.data.values.cameraCount);
  ok("2d: prefill: missing puste", Array.isArray(pre.data.missing) && pre.data.missing.length === 0, pre.data.missing);
  ok("2e: prefill z ofertą cudzej szansy → 400", (await A("GET", `/leads/${leadA.id}/win-prefill?offerId=${offBId}`)).status === 400);
  ok("2f: win bez offerId i noOffer → 400", (await A("POST", `/leads/${leadA.id}/win`, {})).status === 400);
  ok("2f: win z ofertą cudzej szansy → 400", (await A("POST", `/leads/${leadA.id}/win`, { offerId: offBId })).status === 400);
  // Przegląd W1: szkic nigdy niewysłany i oferta po terminie — nie do wygrania (jak /accept).
  const secondAId0 = secondA.data.id as number;
  const winDraft = await A("POST", `/leads/${leadA.id}/win`, { offerId: secondAId0 });
  ok("W1: win na szkicu → 400 „Najpierw wyślij ofertę”", winDraft.status === 400 && /wyślij/i.test(winDraft.error ?? ""), winDraft);
  db.update(schema.offers).set({ status: "sent", validUntil: "2020-01-01" }).where(eq(schema.offers.id, secondAId0)).run();
  const preExp = await A("GET", `/leads/${leadA.id}/win-prefill`);
  const expOpt = (preExp.data?.offers ?? []).find((o: { id: number }) => o.id === secondAId0);
  ok("W1: prefill — oferta po terminie niewybieralna", expOpt?.status === "expired" && expOpt?.selectable === false && /terminie/.test(expOpt?.reason ?? ""), expOpt);
  ok("W1: prefill domyślnie wybiera tylko wybieralną", preExp.data?.selectedOfferId === offAId, preExp.data?.selectedOfferId);
  const winExp = await A("POST", `/leads/${leadA.id}/win`, { offerId: secondAId0 });
  ok("W1: win na ofercie po terminie → 400", winExp.status === 400, winExp);
  db.update(schema.offers).set({ status: "draft", validUntil: null }).where(eq(schema.offers.id, secondAId0)).run();

  const ordersBefore = db.select().from(schema.orders).where(eq(schema.orders.leadId, leadA.id)).all().length;
  // Przegląd W2 (jawnie wyczyszczone pole zostaje puste) i D1 (nazwa płatnika z kartoteki, nie z body).
  const win = await A("POST", `/leads/${leadA.id}/win`, { offerId: offAId, notes: "", payerName: "Zupełnie Inna Firma SA" });
  ok("2g: A wygrywa swoją szansę z ofertą → 201", win.status === 201, win);
  if (win.status === 201) {
    ok("2g: istniejący obiekt, istniejący klient", win.data.createdObject === false && win.data.createdContractor === false && win.data.objectId === oA.id, win.data);
    ok("2g: szansa wygrany + zlecenie", win.data.lead.stage === "wygrany" && win.data.lead.orderId === win.data.orderId, win.data.lead);
    const o = db.select().from(schema.orders).where(eq(schema.orders.id, win.data.orderId)).get()!;
    ok("2g: zlecenie: handlowiec szansy, kwota oferty, szansa", o.salespersonId === spA.id && o.monthlyAmount === 500 && o.leadId === leadA.id, o);
    ok("W2: notes: \"\" w body → zlecenie BEZ notatki z oferty", !o.notes, o.notes);
    ok("D1: payerName z body ignorowane — nazwa z kartoteki", o.payerName === cA.name && o.payerContractorId === cA.id, o.payerName);
    ok("R2: zlecenie na istniejący obiekt = kind „zmiana” z „było → będzie”", o.kind === "zmiana" && !!o.serviceChanges, { kind: o.kind });
    ok("2g: wybrana oferta → accepted", db.select().from(schema.offers).where(eq(schema.offers.id, offAId)).get()?.status === "accepted");
    ok("2g: wariant → rejected (zamknięty)", db.select().from(schema.offers).where(eq(schema.offers.id, secondAId)).get()?.status === "rejected" && win.data.closedOfferIds.includes(secondAId), win.data.closedOfferIds);
    ok("2g: zlecenie jedno", db.select().from(schema.orders).where(eq(schema.orders.leadId, leadA.id)).all().length === ordersBefore + 1);
  }
  const again = await A("POST", `/leads/${leadA.id}/win`, { offerId: offAId });
  ok("2h: ponowna wygrana → 409", again.status === 409, again);
  // Handlowiec dalej nie ma rejestru zleceń ani kartoteki.
  ok("2i: handlowiec po wygranej: GET /orders → 403", (await A("GET", "/orders")).status === 403);
  ok("2i: handlowiec: GET /objects/:id → 403", (await A("GET", `/objects/${oA.id}`)).status === 403);
  ok("2i: handlowiec: GET /contractors/:id → 403", (await A("GET", `/contractors/${cA.id}`)).status === 403);

  // Prospekt bez oferty: nowy kontrahent + nowy obiekt; brak danych → 400 z listą.
  const prospectNip = freshNip();
  const leadP = lead("Prospekt", {
    prospectName: `${PREFIX} Prospekt sp. z o.o.`,
    prospectNip,
    salespersonId: spB.id,
    createdBy: userB.id,
    address: "ul. Nowa 1",
    city: "Gliwice",
    services: ["kamery", "sswin"],
  });
  const missing = await B("POST", `/leads/${leadP.id}/win`, { noOffer: true });
  ok("2j: wygrana bez danych kontaktowych → 400 z listą missing", missing.status === 400 && Array.isArray(missing.missing) && missing.missing.includes("requesterPhone"), missing);
  const winP = await B("POST", `/leads/${leadP.id}/win`, {
    noOffer: true,
    requesterName: "Jan Prospekt",
    requesterPhone: "600111222",
    requesterEmail: "jan@example.invalid",
    // Faza 2: bramka wygranej — dane nowego obiektu i zlecenia uzupełnione w arkuszu.
    objectKind: "Inne",
    objectLocationUrl: "https://www.google.com/maps?q=50.29,18.67",
    objectInstallationType: "new",
    payerInvoiceEmail: "faktury@example.invalid",
    cameraCount: 6,
    serviceStartDate: "2026-12-15",
    // Ekipa S (S-3) wymaga przy usłudze abonamentowej kwoty albo jawnego „bez abonamentu”. Od migracji 0128 (D4/A7)
    // „bez abonamentu” = sam montaż: nowy obiekt NIE dostaje usług abonamentowych — a 2k sprawdza okresy usług,
    // więc wygrana idzie z abonamentem.
    monthlyAmount: 450,
    contractLengthMonths: 24,
  });
  ok("2k: wygrana prospekta bez oferty → 201 (nowy klient i obiekt)", winP.status === 201 && winP.data.createdContractor && winP.data.createdObject, winP);
  if (winP.status === 201) {
    const c = db.select().from(schema.contractors).where(eq(schema.contractors.id, winP.data.contractorId)).get()!;
    const ob = db.select().from(schema.objects).where(eq(schema.objects.id, winP.data.objectId)).get()!;
    ok("2k: kontrahent z NIP-em prospekta, opiekun = handlowiec szansy", c.nip === prospectNip && c.salespersonId === spB.id, c);
    ok("2k: obiekt: opiekun = handlowiec szansy, usługi z szansy", ob.salespersonId === spB.id && ob.hasCameras && ob.hasSswin, ob);
    const svcRows = db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, ob.id)).all();
    ok("2k: okresy usług założone od terminu startu z arkusza", svcRows.length === 2 && svcRows.every((r) => !r.startEstimated && r.startDate === "2026-12-15"), svcRows);
  }

  // =========================================================================
  // 3. object-options
  // =========================================================================
  const optA = await A("GET", `/leads/object-options?contractorId=${cA.id}`);
  ok("3a: swój klient → 200 z jego obiektem", optA.status === 200 && optA.data.some((o: { id: number }) => o.id === oA.id), optA);
  ok("3a: bez kwot", !JSON.stringify(optA.data).includes("monthly"), optA.data?.[0]);
  ok("3b: cudzy klient bez NIP-u → 404", (await A("GET", `/leads/object-options?contractorId=${cB.id}`)).status === 404);
  ok("3b: cudzy klient ze złym NIP-em → 404", (await A("GET", `/leads/object-options?contractorId=${cB.id}&nip=${cA.nip}`)).status === 404);
  const optB = await A("GET", `/leads/object-options?contractorId=${cB.id}&nip=${cB.nip}`);
  ok("3c: cudzy klient po zgodnym NIP-ie → 200", optB.status === 200 && optB.data.some((o: { id: number }) => o.id === oB.id), optB);
  const ob = optB.data?.find((o: { id: number }) => o.id === oB.id);
  ok("3c: otwarta cudza szansa na obiekcie zamaskowana (id/tytuł null)", ob?.openLeads?.length === 1 && ob.openLeads[0].id === null && ob.openLeads[0].title === null && ob.openLeads[0].mine === false, ob?.openLeads);
  ok("3c: opiekun obiektu = opiekun klienta", ob?.salespersonName === `Bartek ${PREFIX}B`, ob?.salespersonName);
  ok("3d: samym NIP-em → 200", (await A("GET", `/leads/object-options?nip=${cB.nip}`)).status === 200);
  ok("3e: konto bez handlowy/* → 403", (await NOS("GET", `/leads/object-options?contractorId=${cA.id}`)).status === 403);

  // =========================================================================
  // 4. Karta szansy: obiekt, nip-check, offer-defaults
  // =========================================================================
  const card = await B("GET", `/leads/${leadB.id}`);
  ok("4a: GET /leads/:id niesie skrót obiektu", card.status === 200 && card.data.object?.id === oB.id && card.data.object.cameraCount === 6 && card.data.object.monthlyTotal === 450, card.data?.object);
  const nc = await A("GET", `/leads/nip-check/${cB.nip}`);
  ok("4b: nip-check: opiekun klienta", nc.status === 200 && nc.data.contractor.salespersonName === `Bartek ${PREFIX}B` && nc.data.contractor.salespersonId === spB.id, nc.data?.contractor);
  const ncFree = await A("GET", `/leads/nip-check/${cFree.nip}`);
  ok("4b: nip-check: klient niczyj → opiekun null", ncFree.data?.contractor?.salespersonId === null, ncFree.data?.contractor);
  const od = await B("GET", `/leads/${leadB.id}/offer-defaults`);
  ok("4c: offer-defaults → 200 z danymi szansy", od.status === 200 && od.data.contractorId === cB.id && od.data.salespersonId === spB.id && od.data.objectId === oB.id, od.data);
  ok("4c: offer-defaults cudzej szansy → 404", (await A("GET", `/leads/${leadB.id}/offer-defaults`)).status === 404);
  const offersBefore = db.select().from(schema.offers).where(eq(schema.offers.leadId, leadB.id)).all().length;
  ok("4c: offer-defaults nie zakłada szkicu", db.select().from(schema.offers).where(eq(schema.offers.leadId, leadB.id)).all().length === offersBefore);

  // =========================================================================
  // 5. PATCH /leads/owners
  // =========================================================================
  ok("5a: handlowiec → 403", (await A("PATCH", "/leads/owners", { contractorId: cFree.id, salespersonId: spA.id })).status === 403);
  ok("5a: konto bez handlowy/* → 403", (await NOS("PATCH", "/leads/owners", { contractorId: cFree.id, salespersonId: spA.id })).status === 403);
  const own1 = await BOSS("PATCH", "/leads/owners", { contractorId: cFree.id, salespersonId: spA.id });
  ok("5b: handlowy/wszystkie → 200", own1.status === 200, own1);
  ok("5b: opiekun kontrahenta zapisany", db.select().from(schema.contractors).where(eq(schema.contractors.id, cFree.id)).get()?.salespersonId === spA.id);
  const own2 = await ADM("PATCH", "/leads/owners", { objectId: oB.id, salespersonId: null });
  ok("5c: admin → 200 (odpięcie opiekuna obiektu)", own2.status === 200 && db.select().from(schema.objects).where(eq(schema.objects.id, oB.id)).get()?.salespersonId === null, own2);
  ok("5d: brak id → 400", (await BOSS("PATCH", "/leads/owners", { salespersonId: spA.id })).status === 400);
  ok("5d: nieistniejący handlowiec → 400", (await BOSS("PATCH", "/leads/owners", { contractorId: cFree.id, salespersonId: 999999999 })).status === 400);

  // =========================================================================
  // 6. Historia na karcie obiektu / kontrahenta
  // =========================================================================
  const hA = await A("GET", `/leads/by-object/${oA.id}`);
  ok("6a: A: historia swojego obiektu — szansa, oferty, zlecenie", hA.status === 200 && hA.data.leads.some((l: { id: number }) => l.id === leadA.id) && hA.data.offers.some((o: { id: number }) => o.id === offAId) && hA.data.orders.length === 1, hA.data);
  const hB = await B("GET", `/leads/by-object/${oA.id}`);
  ok("6b: B: obiekt A — nic z cudzego portfela", hB.status === 200 && hB.data.leads.length === 0 && hB.data.offers.length === 0 && hB.data.orders.length === 0, hB.data);
  const hOff = await OFFICE("GET", `/leads/by-object/${oA.id}`);
  ok("6c: biuro z `objects` widzi wszystko", hOff.status === 200 && hOff.data.leads.length >= 1 && hOff.data.orders.length === 1, hOff.data);
  ok("6c: bez kosztów", !JSON.stringify(hOff.data).includes("Cost"), hOff.data?.offers?.[0]);
  ok("6d: konto bez handlowy/* i bez kartoteki → 403", (await NOS("GET", `/leads/by-object/${oA.id}`)).status === 403);
  ok("6d: technik z samym Oferty → 403", (await TECH("GET", `/leads/by-contractor/${cA.id}`)).status === 403);
  const hcB = await B("GET", `/leads/by-contractor/${cB.id}`);
  ok("6e: by-contractor: B widzi swoją szansę", hcB.status === 200 && hcB.data.leads.some((l: { id: number }) => l.id === leadB.id), hcB.data);
  const hcA = await A("GET", `/leads/by-contractor/${cB.id}`);
  ok("6e: by-contractor: A nie widzi szansy B", hcA.status === 200 && hcA.data.leads.length === 0 && hcA.data.offers.length === 0, hcA.data);
  ok("6f: pulpit-only (bez leady) → POST /leads/by-object 404/405 (brak zapisu)", (await A("POST", `/leads/by-object/${oA.id}`, {})).status >= 400);
} finally {
  cleanup();
}

console.log(failures === 0 ? "\nWszystkie testy przeszły." : `\n${failures} test(ów) nie przeszło.`);
process.exit(failures === 0 ? 0 : 1);
