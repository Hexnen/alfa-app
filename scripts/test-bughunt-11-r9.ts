/**
 * Bughunt 2026-11 — Ekipa R9: zarzuty z klikania na żywym serwerze (docs/BUGHUNT-2026-11-ADV3-UI.md),
 * część backendowa: ADV3-4 (wygrana zamyka prośbę o projekt), ADV3-1 (długość umowy z arkusza
 * przy rozbudowie z ofertą bez długości — konto handlowca), ADV3-7 (długość umowy zostaje na szansie).
 * Raport: docs/BUGHUNT-2026-11-NAPRAWY.md, sekcja „Ekipa R9”.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 TMPDIR=/tmp/claude-1000/r9 \
 *     npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-r9.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __BH11R9__).
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import ordersRoutes from "../src/routes/orders.js";
import offersRoutes from "../src/routes/offers.js";
import monitoringRoutes from "../src/routes/monitoring.js";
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

const P = "__BH11R9__";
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
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${P}A`, userId: uA.id }).returning().get();
const A = clientFor(uA);
const T = clientFor(uT);
const OFF = clientFor(uOff);

const contractor = (label: string, sp: number | null) =>
  db.insert(schema.contractors).values({ name: `${P} ${label}`, nip: nip(), salespersonId: sp, phone: "322000000", email: "b@x.invalid" }).returning().get();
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
const leadRow = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const orderRow = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get()!;
const eventRow = (id: number) => db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, id)).get();
const requestRow = (id: number) => db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, id)).get();
const person = { firstName: "Ola", lastName: "Testowa", phone: "601000111", email: "ola@x.invalid" };
const winBase = { serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid" };

function readyLead(label: string, extra: Partial<typeof schema.leads.$inferInsert> = {}) {
  const lead = db
    .insert(schema.leads)
    .values({
      title: `${P} ${label}`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} ${label} sp. z o.o.`, prospectNip: nip(),
      prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Salon samochodowy", installationType: "new",
      address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 777, salespersonId: spA.id, createdBy: uA.id,
      ...extra,
    } as typeof schema.leads.$inferInsert)
    .returning()
    .get();
  db.insert(schema.contacts).values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@x.invalid", createdBy: uA.id }).run();
  return lead;
}

let seq = 0;
/** Wysłana oferta rozbudowy: abonament miesięczny `monthly`, opcjonalnie z długością umowy. */
function sentOffer(leadId: number, monthly: number, contractMonths: number | null) {
  seq++;
  const of = db
    .insert(schema.offers)
    .values({ number: `${P}-OF-${seq}`, date: TODAY, validUntil: "2027-12-31", status: "sent", leadId, contractMonths })
    .returning()
    .get();
  const sec = db.insert(schema.offerSections).values({ offerId: of.id, category: "cctv" as "cctv", title: `${P} cctv`, params: "{}" }).returning().get();
  db.insert(schema.offerItems)
    .values({ offerId: of.id, sectionId: sec.id, source: "manual", name: "Abonament monitoringu", qty: 1, unitPrice: monthly, unitCost: 0, billing: "monthly", kind: "service", isOptional: false })
    .run();
  return of;
}

async function main() {
  // =========================================================================
  // ADV3-4 — wygrana zamyka oczekującą prośbę o projekt i zadanie technika
  // =========================================================================
  {
    // (a) nowy obiekt, wygrana handlowca bez oferty
    const l = readyLead("R9-4 nowy");
    const rq = await A("POST", `/leads/${l.id}/project-request`, { note: "proszę o projekt" });
    const rid = rq.data?.request?.id as number;
    const evId = rid ? requestRow(rid)?.eventId ?? null : null;
    ok("ADV3-4 fikstura: prośba 201 z zadaniem", rq.status === 201 && evId != null, [rq.status, rq.error]);
    const w = await A("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: 4, contractLengthMonths: 24, objectInstallationType: "new" });
    ok("ADV3-4 fikstura: wygrana 201", w.status === 201, [w.status, w.error, w.missing]);
    ok("ADV3-4a: po wygranej prośba → cancelled", requestRow(rid)?.status === "cancelled", requestRow(rid)?.status);
    ok("ADV3-4b: po wygranej zadanie technika → cancelled", evId != null && eventRow(evId)?.status === "cancelled", evId != null ? eventRow(evId)?.status : null);
    const lst = await T("GET", "/monitoring/lead-requests");
    ok("ADV3-4c: lista technika nie pokazuje prośby jako „do zrobienia”", lst.status === 200 && !(lst.data?.items ?? []).some((i: { id: number; status?: string }) => i.id === rid && i.status === "pending"), lst.status);

    // (b) zadanie już zrobione — nie ruszamy go (ta sama reguła co przegrana/kosz)
    const l2 = readyLead("R9-4 done");
    const rq2 = await A("POST", `/leads/${l2.id}/project-request`, {});
    const ev2 = requestRow(rq2.data.request.id)!.eventId!;
    db.update(schema.calendarEvents).set({ status: "done" }).where(eq(schema.calendarEvents.id, ev2)).run();
    const w2 = await A("POST", `/leads/${l2.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, cameraCount: 4, contractLengthMonths: 24, objectInstallationType: "new" });
    ok("ADV3-4d: wygrana 201, zadanie „zrobione” zostaje done", w2.status === 201 && eventRow(ev2)?.status === "done", [w2.status, w2.error, eventRow(ev2)?.status]);

    // (c) odnowienie (biuro) — wygrana bez zlecenia też zamyka prośbę
    const c3 = contractor("R9-4 odn", spA.id);
    const o3 = object(c3.id, "R9-4 odn obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 300, expectedEndDate: "2027-06-30" });
    const l3 = await OFF("POST", "/leads", { title: `${P} R9-4 odnowienie`, contractorId: c3.id, objectId: o3.id, kind: "odnowienie", services: ["kamery"], contact: person, salespersonId: spA.id });
    const rq3 = await OFF("POST", `/leads/${l3.data?.id}/project-request`, {});
    const rid3 = rq3.data?.request?.id as number | undefined;
    if (rq3.status === 201 && rid3) {
      const ev3 = requestRow(rid3)!.eventId!;
      const w3 = await OFF("POST", `/leads/${l3.data.id}/win`, { noOffer: true, serviceStartDate: TODAY, contractLengthMonths: 12, monthlyAmount: 350, cameraCount: 8 });
      ok("ADV3-4e: odnowienie (biuro) 201 → prośba i zadanie cancelled", w3.status === 201 && requestRow(rid3)?.status === "cancelled" && eventRow(ev3)?.status === "cancelled", [w3.status, w3.error, requestRow(rid3)?.status, eventRow(ev3)?.status]);
    } else {
      ok("ADV3-4e: prośba o projekt przy odnowieniu (fikstura)", false, [rq3.status, rq3.error, l3.status, l3.error]);
    }

    // (d) regresja: przegrana dalej zamyka
    const l4 = readyLead("R9-4 lost");
    const rq4 = await A("POST", `/leads/${l4.id}/project-request`, {});
    const p4 = await A("PATCH", `/leads/${l4.id}/stage`, { stage: "przegrany", lostReason: "cena" });
    ok("ADV3-4f: przegrana nadal zamyka prośbę", p4.status === 200 && requestRow(rq4.data.request.id)?.status === "cancelled", [p4.status, p4.error]);
  }

  // =========================================================================
  // ADV3-1 — rozbudowa z ofertą BEZ długości umowy: handlowiec podaje ją w arkuszu
  // =========================================================================
  {
    const c = contractor("R9-1", spA.id);
    const o = object(c.id, "R9-1 obiekt 8 kamer", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 4000, expectedEndDate: "2027-06-30" });
    const l = await A("POST", "/leads", { title: `${P} R9-1 rozbudowa`, contractorId: c.id, objectId: o.id, kind: "rozbudowa", services: ["kamery"], contact: person, cameraCount: 8 });
    const of = sentOffer(l.data.id, 4400, null);
    const pre = await A("GET", `/leads/${l.data.id}/win-prefill?offerId=${of.id}`);
    ok("ADV3-1 fikstura: prefill — warunki zablokowane, długość umowy pusta", pre.status === 200 && pre.data?.termsLocked === true && pre.data?.values?.contractLengthMonths == null, [pre.status, pre.data?.termsLocked, pre.data?.values?.contractLengthMonths]);
    const w = await A("POST", `/leads/${l.data.id}/win`, { offerId: of.id, ...winBase, contractLengthMonths: 12 });
    const ord = w.data?.orderId ? orderRow(w.data.orderId) : null;
    const snap = ord?.serviceChanges ? JSON.parse(ord.serviceChanges) : null;
    ok("ADV3-1a: handlowiec, oferta bez długości + 12 mies. w arkuszu → 201 (nie 403 CHANGES_NEED_OBJECTS_EDIT)", w.status === 201 && ord?.kind === "zmiana", [w.status, w.code, w.error]);
    ok("ADV3-1b: migawka zlecenia — koniec umowy = start + 12 mies.", snap?.after?.expectedEndDate === contractEndDate(TODAY, 12), snap?.after);
    ok("ADV3-1c: zlecenie ma długość umowy 12", ord?.contractLengthMonths === 12, ord?.contractLengthMonths);
    ok("ADV3-7: długość umowy zapisana też na szansie (contractMonths = 12)", leadRow(l.data.id).contractMonths === 12, leadRow(l.data.id).contractMonths);

    // Oferta Z długością — nadal wiążąca: inna wartość z konta handlowca → 403.
    const c2 = contractor("R9-1b", spA.id);
    const o2 = object(c2.id, "R9-1b obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 4000, expectedEndDate: "2027-06-30" });
    const l2 = await A("POST", "/leads", { title: `${P} R9-1b rozbudowa`, contractorId: c2.id, objectId: o2.id, kind: "rozbudowa", services: ["kamery"], contact: person, cameraCount: 8 });
    const of2 = sentOffer(l2.data.id, 4400, 24);
    const w2 = await A("POST", `/leads/${l2.data.id}/win`, { offerId: of2.id, ...winBase, contractLengthMonths: 12 });
    ok("ADV3-1d: oferta z 24 mies. — handlowiec nie zmieni na 12 (403 CHANGES_NEED_OBJECTS_EDIT)", w2.status === 403 && w2.code === "CHANGES_NEED_OBJECTS_EDIT", [w2.status, w2.code]);
    const w2b = await A("POST", `/leads/${l2.data.id}/win`, { offerId: of2.id, ...winBase });
    ok("ADV3-1e: legalna ścieżka — 24 z oferty → 201", w2b.status === 201, [w2b.status, w2b.error]);

    // Szansa z długością (karta szansy) i oferta bez — wartość szansy wiąże (nie arkusz).
    const c3 = contractor("R9-1c", spA.id);
    const o3 = object(c3.id, "R9-1c obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 4000, expectedEndDate: "2027-06-30" });
    const l3 = await A("POST", "/leads", { title: `${P} R9-1c rozbudowa`, contractorId: c3.id, objectId: o3.id, kind: "rozbudowa", services: ["kamery"], contact: person, cameraCount: 8, contractMonths: 36 });
    const of3 = sentOffer(l3.data.id, 4400, null);
    const w3 = await A("POST", `/leads/${l3.data.id}/win`, { offerId: of3.id, ...winBase, contractLengthMonths: 12 });
    ok("ADV3-1f: długość z karty szansy (36) nadal wiąże — 12 z arkusza → 403", w3.status === 403 && w3.code === "CHANGES_NEED_OBJECTS_EDIT", [w3.status, w3.code]);

    // Odnowienie z konta handlowca — bez zmian: zapisuje tylko biuro.
    const c4 = contractor("R9-1d", spA.id);
    const o4 = object(c4.id, "R9-1d obiekt", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 300, expectedEndDate: "2027-06-30" });
    const l4 = await A("POST", "/leads", { title: `${P} R9-1d odnowienie`, contractorId: c4.id, objectId: o4.id, kind: "odnowienie", services: ["kamery"], contact: person, cameraCount: 8 });
    const of4 = sentOffer(l4.data.id, 350, null);
    const w4 = await A("POST", `/leads/${l4.data.id}/win`, { offerId: of4.id, ...winBase, contractLengthMonths: 12 });
    ok("ADV3-1g: odnowienie handlowca nadal 403 RENEWAL_NEEDS_OFFICE", w4.status === 403 && w4.code === "RENEWAL_NEEDS_OFFICE", [w4.status, w4.code]);
  }

  console.log(failures === 0 ? "\nWSZYSTKO OK" : `\n${failures} FAIL`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
