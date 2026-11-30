/**
 * Bughunt 2026-11 — Ekipa B (backend): H1 (docs/BUGHUNT-2026-11-H.md), I4–I12 (docs/BUGHUNT-2026-11-I.md),
 * J4, J5, J11 (docs/BUGHUNT-2026-11-J.md). Każdy blok = zarzut: najpierw zachowanie, które było błędne,
 * potem „legalna ścieżka nadal działa”. Raport: docs/BUGHUNT-2026-11-NAPRAWY.md, sekcja „Ekipa B”.
 *
 *   MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-b.ts
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import offersRoutes from "../src/routes/offers.js";
import objectsRoutes from "../src/routes/objects.js";
import analyticsRoutes from "../src/routes/analytics.js";
import publicRoutes from "../src/routes/public.js";
import { ensurePublicFormController } from "./lib/public-form-controller.js";
import { issueFormToken } from "../src/lib/public-intake-guard.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import {
  cacheFlagsFromServices,
  isoPlusDays,
  syncAllObjectServiceFlags,
  syncObjectServiceFlags,
  todayIso,
} from "../src/lib/object-services.js";
import { monthlyValueOf } from "../src/lib/abonament-split.js";
import { buildOrderConfirmationMail } from "../src/lib/order-mail.js";
import { pendingRequest } from "../src/lib/lead-projects.js";
import { createEvent, parseInput } from "../src/lib/calendar-mutations.js";
import type { User } from "../src/db/schema.js";

// Retest runda 3 (S1): formularz publiczny wymaga jawnie wybranego administratora danych (inaczej 503).
ensurePublicFormController();

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1400)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__BH11B_TEST__";

function cleanup(): void {
  const leadIds = db.select({ id: schema.leads.id }).from(schema.leads).where(like(schema.leads.title, `%${PREFIX}%`)).all().map((r) => r.id);
  const contractorIds = db.select({ id: schema.contractors.id }).from(schema.contractors).where(like(schema.contractors.name, `%${PREFIX}%`)).all().map((r) => r.id);
  const projectIds = db.select({ id: schema.monitoringProjects.id }).from(schema.monitoringProjects).where(like(schema.monitoringProjects.name, `%${PREFIX}%`)).all().map((r) => r.id);
  const offerConds = [like(schema.offers.notes, `%${PREFIX}%`), like(schema.offers.site, `%${PREFIX}%`)];
  if (leadIds.length) offerConds.push(inArray(schema.offers.leadId, leadIds));
  if (projectIds.length) offerConds.push(inArray(schema.offers.monitoringProjectId, projectIds));
  const offerIds = db.select({ id: schema.offers.id }).from(schema.offers).where(or(...offerConds)).all().map((r) => r.id);
  if (offerIds.length) {
    db.update(schema.offers).set({ parentId: null }).where(inArray(schema.offers.parentId, offerIds)).run();
    db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offerIds)).run();
    db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offerIds)).run();
    db.delete(schema.offerTextBlocks).where(inArray(schema.offerTextBlocks.offerId, offerIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "offer"), inArray(schema.activityLog.entityId, offerIds))).run();
    db.delete(schema.offers).where(inArray(schema.offers.id, offerIds)).run();
  }
  const pkgIds = db.select({ id: schema.offerPackages.id }).from(schema.offerPackages).where(like(schema.offerPackages.name, `%${PREFIX}%`)).all().map((r) => r.id);
  if (pkgIds.length) {
    db.delete(schema.offerPackageItems).where(inArray(schema.offerPackageItems.packageId, pkgIds)).run();
    db.delete(schema.offerPackages).where(inArray(schema.offerPackages.id, pkgIds)).run();
  }
  if (leadIds.length) {
    const reqs = db.select().from(schema.leadProjectRequests).where(inArray(schema.leadProjectRequests.leadId, leadIds)).all();
    const evIds = reqs.map((r) => r.eventId).filter((v): v is number => v != null);
    db.delete(schema.leadProjectRequests).where(inArray(schema.leadProjectRequests.leadId, leadIds)).run();
    if (evIds.length) {
      db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "calendar_event"), inArray(schema.activityLog.entityId, evIds))).run();
      db.delete(schema.calendarEvents).where(inArray(schema.calendarEvents.id, evIds)).run();
    }
  }
  const evByTitle = db.select({ id: schema.calendarEvents.id }).from(schema.calendarEvents).where(like(schema.calendarEvents.title, `%${PREFIX}%`)).all().map((r) => r.id);
  if (evByTitle.length) {
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "calendar_event"), inArray(schema.activityLog.entityId, evByTitle))).run();
    db.delete(schema.calendarEvents).where(inArray(schema.calendarEvents.id, evByTitle)).run();
  }
  if (projectIds.length) db.delete(schema.monitoringProjects).where(inArray(schema.monitoringProjects.id, projectIds)).run();
  const orderIds = db.select({ id: schema.orders.id }).from(schema.orders).where(like(schema.orders.objectName, `%${PREFIX}%`)).all().map((r) => r.id);
  if (orderIds.length) {
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "order"), inArray(schema.activityLog.entityId, orderIds))).run();
    db.delete(schema.orders).where(inArray(schema.orders.id, orderIds)).run();
  }
  if (leadIds.length) {
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "lead"), inArray(schema.activityLog.entityId, leadIds))).run();
    db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
  }
  const objIds = db.select({ id: schema.objects.id }).from(schema.objects).where(like(schema.objects.name, `%${PREFIX}%`)).all().map((r) => r.id);
  if (objIds.length) {
    db.delete(schema.activityLog).where(inArray(schema.activityLog.objectId, objIds)).run();
    db.delete(schema.objectHistory).where(inArray(schema.objectHistory.objectId, objIds)).run();
    db.delete(schema.objectServices).where(inArray(schema.objectServices.objectId, objIds)).run();
    db.delete(schema.objects).where(inArray(schema.objects.id, objIds)).run();
  }
  if (contractorIds.length) {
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

const admin = db
  .insert(schema.users)
  .values({ email: `${PREFIX}admin@example.invalid`, passwordHash: "x", displayName: `${PREFIX}admin`, role: "admin", permissions: "{}" })
  .returning()
  .get() as User;

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; [k: string]: any };

const app = new Hono();
app.use("/api/public/*", async (_c, next) => next());
app.route("/api/public", publicRoutes);
const authed = new Hono();
authed.use("*", async (c, next) => {
  c.set("user", admin);
  return next();
});
authed.use("*", tabPermissionGuard);
authed.route("/api/offers", offersRoutes);
authed.route("/api/objects", objectsRoutes);
authed.route("/api/analytics", analyticsRoutes);
authed.route("/api/leads", leadProjectsRoutes);
let ipSeq = 0;
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const target = path.startsWith("/public/") ? app : authed;
  const res = await target.request(`/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.11.${Math.floor(++ipSeq / 200)}.${ipSeq % 200}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, ...(json ?? {}) } as Res;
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

const sp = db.insert(schema.salespeople).values({ firstName: "Bea", lastName: `${PREFIX}B` }).returning().get();
const ctr = db
  .insert(schema.contractors)
  .values({ name: `${PREFIX} Klient`, nip: freshNip(), phone: "322000000", email: "biuro@example.invalid" })
  .returning()
  .get();
function object(label: string, extra: Partial<typeof schema.objects.$inferInsert> = {}) {
  return db
    .insert(schema.objects)
    .values({ contractorId: ctr.id, name: `${PREFIX} ${label}`, type: "monitoring", installationType: "new", status: "active", address: "ul. Testowa 1", city: "Płock", ...extra })
    .returning()
    .get();
}
function period(objectId: number, service: string, startDate: string, extra: Partial<typeof schema.objectServices.$inferInsert> = {}) {
  db.insert(schema.objectServices).values({ objectId, service: service as "kamery", startDate, ...extra }).run();
}
const objRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
const leadRow = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
function lead(label: string, extra: Partial<typeof schema.leads.$inferInsert> = {}) {
  return db
    .insert(schema.leads)
    .values({ title: `${PREFIX} ${label}`, stage: "kontakt", salespersonId: sp.id, contractorId: ctr.id, ...extra })
    .returning()
    .get();
}
const today = todayIso();

async function main() {
  // =========================================================================
  // H1 — kwota z oferty zasila wartość szansy (lejek, MRR, „Ważony”)
  // =========================================================================
  {
    const L = lead("H1");
    const section = async (offerId: number): Promise<number> => {
      const r = await call("POST", `/offers/${offerId}/sections`, { category: "cctv", title: "Sekcja" });
      return r.data.sections[r.data.sections.length - 1].id;
    };
    const item = (offerId: number, sectionId: number, name: string, unitPrice: number, billing: "monthly" | "one_time") =>
      call("POST", `/offers/${offerId}/items`, { sectionId, source: "manual", name, qty: 1, unitPrice, billing, kind: billing === "monthly" ? "subscription" : "labour" });
    const o1 = await call("POST", "/offers", { leadId: L.id, notes: PREFIX });
    ok("H1 setup: oferta 1 dla szansy → 201", o1.status === 201, o1);
    const s1 = await section(o1.data.id);
    const it1 = await item(o1.data.id, s1, "Monitoring", 500, "monthly");
    const it1b = await item(o1.data.id, s1, "Montaż", 300, "one_time");
    ok("H1 setup: pozycje oferty 1 → 201", it1.status === 201 && it1b.status === 201, [it1, it1b]);
    let l = leadRow(L.id);
    ok("H1a: abonament szansy = 500 z oferty (było: NULL do wygranej)", l.estimatedMonthly === 500, l.estimatedMonthly);
    ok("H1a: wdrożenie szansy = 300 z oferty", l.estimatedSetup === 300, l.estimatedSetup);

    const o2 = await call("POST", "/offers", { leadId: L.id, notes: PREFIX });
    const s2 = await section(o2.data.id);
    await item(o2.data.id, s2, "Monitoring+", 700, "monthly");
    l = leadRow(L.id);
    ok("H1b: kilka ofert → najnowsza nieodrzucona (700)", l.estimatedMonthly === 700, l.estimatedMonthly);

    // Ręczna kwota (jak PUT /leads: wpis dziennika `estimated_monthly`) — nowsza niż zmiana oferty 2.
    db.update(schema.leads).set({ estimatedMonthly: 650 }).where(eq(schema.leads.id, L.id)).run();
    db.insert(schema.activityLog)
      .values({ entityType: "lead", entityId: L.id, userId: admin.id, action: "updated", field: "estimated_monthly", oldValue: "700", newValue: "650", summary: "Zmieniono abonament: 700 → 650", createdAt: sql`datetime('now', '+2 seconds')` })
      .run();
    const put1 = await call("PUT", `/offers/${o1.data.id}`, { notes: `${PREFIX} zmiana starszej` });
    l = leadRow(L.id);
    ok("H1c: zmiana NIE wybranej oferty nie nadpisuje kwoty wpisanej ręcznie (650)", put1.status === 200 && l.estimatedMonthly === 650, [put1.status, put1.error, l.estimatedMonthly]);
    await item(o2.data.id, s2, "Dopłata", 50, "monthly");
    l = leadRow(L.id);
    ok("H1d: zmiana wybranej oferty po ręcznym wpisie → kwota z oferty (750)", l.estimatedMonthly === 750, l.estimatedMonthly);

    const sent = await call("POST", `/offers/${o2.data.id}/send`, {});
    const rej = await call("POST", `/offers/${o2.data.id}/reject`, {});
    l = leadRow(L.id);
    ok("H1e: odrzucenie najnowszej → wraca oferta 1 (500)", sent.status === 200 && rej.status === 200 && l.estimatedMonthly === 500, [sent.status, rej.status, rej.error, l.estimatedMonthly]);

    const logRow = db
      .select()
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "lead"), eq(schema.activityLog.entityId, L.id), like(schema.activityLog.summary, "Z oferty%")))
      .all();
    ok("H1f: zmiana kwoty z oferty jest w dzienniku szansy", logRow.length >= 3, logRow.length);

    // Szansa wygrana — kwota zamrożona, oferta jej nie rusza.
    db.update(schema.leads).set({ stage: "wygrany" }).where(eq(schema.leads.id, L.id)).run();
    await item(o1.data.id, s1, "Po wygranej", 99, "monthly");
    ok("H1g: legalna ścieżka — szansa wygrana nie dostaje kwot z oferty", leadRow(L.id).estimatedMonthly === 500, leadRow(L.id).estimatedMonthly);
  }

  // =========================================================================
  // I5 — lejek: „Wygrane” przy rozbudowie liczy przyrost abonamentu
  // =========================================================================
  {
    const sp5 = db.insert(schema.salespeople).values({ firstName: "Iza", lastName: `${PREFIX}I5` }).returning().get();
    const changes = {
      effectiveDate: today,
      before: { services: ["kamery"], cameraCount: 8, monthlyZdw: 4000, monthlyOfi: null, monthlyGi: null, monthlyRental: null, expectedEndDate: null },
      after: { services: ["kamery"], cameraCount: 9, monthlyZdw: 4100, monthlyOfi: null, monthlyGi: null, monthlyRental: null, expectedEndDate: null },
      ops: [{ op: "cameras", delta: 1 }],
      changeKind: "rozbudowa",
      labels: [],
      empty: false,
    };
    lead("I5 odnowienie", { stage: "wygrany", kind: "odnowienie", salespersonId: sp5.id, estimatedMonthly: 4100, wonChanges: JSON.stringify(changes), wonAt: today });
    lead("I5 nowy", { stage: "wygrany", kind: "nowy_obiekt", salespersonId: sp5.id, estimatedMonthly: 900, wonAt: today });
    const r = await call("GET", `/analytics/lejek?salespersonId=${sp5.id}`);
    ok("I5: lejek won.monthly = 900 (nowy) + 100 (przyrost), a nie 900 + 4100", r.status === 200 && r.data?.won?.monthly === 1000, r.data?.won ?? r);
    ok("I5: legalna ścieżka — liczba wygranych bez zmian (2)", r.data?.won?.count === 2, r.data?.won);
  }

  // =========================================================================
  // I8 — kwoty obiektu: walidacja zapisu i odporność analityki
  // =========================================================================
  {
    const o = object("I8", { monthlyZdw: 200 });
    period(o.id, "kamery", "2024-01-01", { cameraCount: 4 });
    syncObjectServiceFlags(db, o.id);
    const bad: [string, Record<string, unknown>][] = [
      ["monthlyZdw: \"abc\"", { monthlyZdw: "abc" }],
      ["monthlyZdw: -250", { monthlyZdw: -250 }],
      ["monthlyOfi: 1e12", { monthlyOfi: 1e12 }],
      ["monthlyGi: 1e12", { monthlyGi: 1e12 }],
      ["monthlyRental: \"x\"", { monthlyRental: "x" }],
      ["monthlyCost: -5", { monthlyCost: -5 }],
      // Kwoty-reguła 2026-11-30 (R6): „1.500” w kwocie — 1500 czy 1,50? Dawniej cicho 1,5 zł.
      ["monthlyZdw: \"1.500\" (R6)", { monthlyZdw: "1.500" }],
      ["setupCost: \"12.000\" (R6)", { setupCost: "12.000" }],
      // K2 (retest 2026-11-30): waluta zdejmowana PRZED regułą — „1.500 zł” było cichą 1,5.
      ["monthlyCost: \"1.500 zł\" (R6, K2)", { monthlyCost: "1.500 zł" }],
      ["monthlyZdw: \"zł 12.000\" (R6, K2)", { monthlyZdw: "zł 12.000" }],
      ["monthlyRental: \"0x10\"", { monthlyRental: "0x10" }],
    ];
    for (const [label, body] of bad) {
      const r = await call("PUT", `/objects/${o.id}`, body);
      ok(`I8: PUT ${label} → 400 INVALID_AMOUNT`, r.status === 400 && r.code === "INVALID_AMOUNT", r);
    }
    const post = await call("POST", "/objects", { name: `${PREFIX} I8 nowy`, installationType: "new", contractorId: ctr.id, monthlyZdw: -100 });
    ok("I8: POST {monthlyZdw: -100} → 400", post.status === 400 && post.code === "INVALID_AMOUNT", post);
    ok("I8: obiekt po odrzuconych zapisach bez zmian (ZDW 200)", objRow(o.id).monthlyZdw === 200, objRow(o.id).monthlyZdw);
    {
      const amb = await call("PUT", `/objects/${o.id}`, { monthlyZdw: "1.500" });
      ok("R6: komunikat wskazuje pole i obie możliwości", /Abonament ZDW: niejednoznaczne „1\.500” — wpisz 1500 albo 1,50/.test(amb.error ?? ""), amb);
      const spaced = await call("PUT", `/objects/${o.id}`, { monthlyCost: "1 234,56" });
      ok("R6: koszt „1 234,56” → 200 i 1234,56 (spacja tysięcy, przecinek)", spaced.status === 200 && objRow(o.id).monthlyCost === 1234.56, [spaced.status, spaced.error, objRow(o.id).monthlyCost]);
    }
    const good = await call("PUT", `/objects/${o.id}`, { monthlyZdw: "300.50", monthlyRental: 40, monthlyCost: "" });
    const row = objRow(o.id);
    ok("I8: legalna ścieżka — kwota tekstem liczbowym → liczba 300.5, dzierżawa 40", good.status === 200 && row.monthlyZdw === 300.5 && row.monthlyRental === 40 && row.monthlyCost === null, [good.status, good.error, row.monthlyZdw, row.monthlyRental]);

    // Śmieci już w bazie (sprzed walidacji): analityka liczy je jak 0 i nie skleja napisów.
    db.run(sql`update objects set monthly_ofi = 'abc' where id = ${o.id}`);
    const an = await call("GET", "/analytics/obiekty?scope=all&limit=5000");
    ok("I8: /analytics/obiekty — totals.revenue jest liczbą mimo tekstu w kolumnie", an.status === 200 && typeof an.data?.totals?.revenue === "number", typeof an.data?.totals?.revenue);
    const rowAn = (an.data?.rows ?? []).find((x: any) => x.id === o.id);
    ok("I8: wiersz obiektu ze śmieciem: przychód 340.5 (śmieć = 0)", rowAn?.revenue === 340.5, rowAn?.revenue);
    const kon = await call("GET", "/analytics/kontrahenci?scope=all&limit=5000");
    ok("I8: /analytics/kontrahenci — totals.revenue liczbą", typeof kon.data?.totals?.revenue === "number", typeof kon.data?.totals?.revenue);
    ok("I8: monthlyValueOf ze śmieciem = suma liczb", monthlyValueOf(300.5, "abc" as unknown as number, null) === 300.5);
    db.run(sql`update objects set monthly_ofi = null where id = ${o.id}`);
  }

  // =========================================================================
  // I7 — przekroje ZDW + OFI + GI = wszystko
  // =========================================================================
  {
    const giOnly = object("I7 sama GI", { monthlyGi: 200, monthlyRental: 40 });
    period(giOnly.id, "gi", "2024-01-01");
    syncObjectServiceFlags(db, giOnly.id);
    const giLeft = object("I7 GI zdjęta", { monthlyZdw: 300, monthlyGi: 150 });
    period(giLeft.id, "kamery", "2024-01-01", { cameraCount: 2 });
    syncObjectServiceFlags(db, giLeft.id);
    const tot = async (svc: string) => (await call("GET", `/analytics/obiekty?scope=all&service=${svc}&limit=5000`)).data;
    const [all, zdv, ofi, gi] = [await tot("all"), await tot("zdv"), await tot("ofi"), await tot("gi")];
    const sum = Math.round((zdv.totals.revenue + ofi.totals.revenue + gi.totals.revenue) * 100) / 100;
    ok("I7: zdv + ofi + gi = all (przychód)", Math.abs(sum - Math.round(all.totals.revenue * 100) / 100) < 0.01, { sum, all: all.totals.revenue });
    const giRow = gi.rows.find((x: any) => x.id === giOnly.id);
    ok("I7: sama GI — dzierżawa 40 idzie do GI (przekrój gi: 240)", giRow?.revenue === 240, giRow?.revenue);
    ok("I7: sama GI — obiekt nie wchodzi do zdv", !zdv.rows.some((x: any) => x.id === giOnly.id));
    const leftGi = gi.rows.find((x: any) => x.id === giLeft.id);
    const leftZdv = zdv.rows.find((x: any) => x.id === giLeft.id);
    ok("I7: kwota GI bez okresu zostaje w przekroju gi (150) i zdv (300)", leftGi?.revenue === 150 && leftZdv?.revenue === 300, [leftGi?.revenue, leftZdv?.revenue]);
    const list = await call("GET", `/objects?service=gi&search=${encodeURIComponent(PREFIX)}&pageSize=100`);
    const ids = (list.data ?? []).map((x: any) => x.id);
    ok("I7: GET /objects?service=gi łapie obiekt z kwotą GI bez okresu", ids.includes(giLeft.id) && ids.includes(giOnly.id), ids);
    const kam = await call("GET", `/objects?service=kamery&search=${encodeURIComponent(PREFIX)}&pageSize=100`);
    ok("I7: legalna ścieżka — filtr kamery bez zmian (obiekt z GI-only poza nim)", !(kam.data ?? []).some((x: any) => x.id === giOnly.id));
  }

  // =========================================================================
  // I11 — ścieżka flagowa `hasX: false` kończy okresy
  // =========================================================================
  {
    const o = object("I11");
    period(o.id, "kamery", "2024-01-01", { cameraCount: 3 });
    period(o.id, "kd", "2024-01-01");
    period(o.id, "gi", isoPlusDays(today, 10));
    syncObjectServiceFlags(db, o.id);
    const r = await call("PUT", `/objects/${o.id}`, { hasKd: false, hasGi: false });
    const periods = db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, o.id)).all();
    const kd = periods.find((p) => p.service === "kd");
    ok("I11: PUT {hasKd:false} → 200, okres KD zakończony wczoraj", r.status === 200 && kd?.endDate === isoPlusDays(today, -1), [r.status, kd]);
    ok("I11: przyszły okres GI usunięty", !periods.some((p) => p.service === "gi"), periods);
    syncAllObjectServiceFlags();
    const row = objRow(o.id);
    ok("I11: po nocnym syncu has_kd = 0 (bez rozjazdu cache)", !row.hasKd && !row.hasGi && row.hasCameras, row);
    const back = await call("PUT", `/objects/${o.id}`, { hasKd: true });
    syncAllObjectServiceFlags();
    ok("I11: legalna ścieżka — ponowne {hasKd:true} zakłada nowy okres i flaga trwa", back.status === 200 && objRow(o.id).hasKd, [back.status, objRow(o.id).hasKd]);
  }

  // =========================================================================
  // I6 — „na dziś”: okres z przyszłym startem nie zmienia dzisiejszych flag (od Ekipy A2
  // podpięte pod sync; porównania „było → będzie” liczą stan zakontraktowany z okresów)
  // =========================================================================
  {
    const start = isoPlusDays(today, 90);
    const rows = [
      { service: "kamery" as const, startDate: "2024-01-01", endDate: null, cameraCount: 8 },
      { service: "kamery" as const, startDate: start, endDate: null, cameraCount: 4 },
      { service: "kd" as const, startDate: start, endDate: null },
    ];
    const now = cacheFlagsFromServices(rows, today);
    ok("I6: dziś 8 kamer i bez KD (rozbudowa od +90 dni)", now.cameraCount === 8 && !now.hasKd, now);
    const later = cacheFlagsFromServices(rows, start);
    ok("I6: w dniu startu stan dojrzewa: 12 kamer + KD", later.cameraCount === 12 && later.hasKd, later);
    const fresh = cacheFlagsFromServices([{ service: "kamery", startDate: start, endDate: null, cameraCount: 5 }], today);
    ok("I6: legalna ścieżka (D2) — nowy obiekt z samym przyszłym okresem ma flagi od razu", fresh.hasCameras && fresh.cameraCount === 5, fresh);
    // Ekipa A2: funkcja PODPIĘTA pod sync — cache obiektu „na dziś”, w dniu startu dojrzewa
    // („Wprowadź do kartoteki” liczy „było” z okresów: `withContractedServiceFlags`, test-bughunt-11-a2 I6).
    const o = object("I6");
    for (const r of rows) period(o.id, r.service, r.startDate, { cameraCount: r.cameraCount ?? null });
    syncObjectServiceFlags(db, o.id);
    const todayRow = { cams: objRow(o.id).cameraCount, kd: objRow(o.id).hasKd };
    syncObjectServiceFlags(db, o.id, start);
    ok("I6: sync obiektu „na dziś” (8 kamer, bez KD), w dniu startu 12 kamer + KD", todayRow.cams === 8 && !todayRow.kd && objRow(o.id).cameraCount === 12 && objRow(o.id).hasKd, todayRow);
  }

  // =========================================================================
  // I9 — mail zlecenia: jedna „Grupa interwencyjna”
  // =========================================================================
  {
    const base = {
      orderNumber: "ZDW/2026/9999",
      objectName: `${PREFIX} mail`,
      payerName: "Firma",
      interventionGroup: true,
      objectServices: [
        { service: "kamery", startDate: "2026-12-01", endDate: null, cameraCount: 4 },
        { service: "gi", startDate: "2026-12-01", endDate: null, cameraCount: null },
      ],
    };
    const html = buildOrderConfirmationMail(base as never).html;
    const n = (html.match(/Grupa interwencyjna/g) ?? []).length;
    ok("I9: okres GI + interventionGroup → „Grupa interwencyjna” raz", n === 1, n);
    const legacy = buildOrderConfirmationMail({ ...base, objectServices: [{ service: "kamery", startDate: "2026-12-01", endDate: null, cameraCount: 4 }] } as never).html;
    ok("I9: legalna ścieżka — GI bez okresu dalej wypisana", (legacy.match(/Grupa interwencyjna/g) ?? []).length === 1);
  }

  // =========================================================================
  // I10 — formularz publiczny: tylko kamery/wideorecepcja, daty nie wstecz
  // =========================================================================
  {
    const body = (extra: Record<string, unknown>) => ({
      requesterName: "Jan Test",
      requesterPhone: "600100200",
      requesterEmail: "jan@example.invalid",
      payerName: `${PREFIX} Płatnik`,
      payerNip: freshNip(),
      objectName: `${PREFIX} publiczny ${Math.random().toString(36).slice(2, 7)}`,
      objectAddress: "ul. Polna 1",
      objectCity: "Płock",
      monthlyAmount: 300,
      contactPerson: "Jan Test",
      contactPhone: "600100200",
      // Formularz publiczny 2026-11-30: znacznik antyspamowy („sprzed minuty”) i potwierdzenie klauzuli RODO.
      formToken: issueFormToken(Date.now() - 60_000),
      rodoConsent: true,
      ...extra,
    });
    /*
     * Formularz publiczny 2026-11-30 (D3): `objectServices` z body to pole WEWNĘTRZNE — publiczny endpoint je
     * ignoruje i buduje okresy wyłącznie z odpowiedzi (kamery, wideorecepcja). Intencja I10 („anonim nie zakłada
     * GI/OFI i nie cofa startu”) zostaje: GI z body nie trafia do obiektu, start sprzed 30 dni → 400.
     */
    const gi = await call("POST", "/public/order-intake", body({ isCameraInstallation: true, cameraCount: 2, serviceStartDate: today, objectServices: [{ service: "gi", startDate: today }, { service: "kamery", startDate: today, cameraCount: 2 }] }));
    const giOrder = gi.data?.orderNumber ? db.select().from(schema.orders).where(eq(schema.orders.orderNumber, gi.data.orderNumber)).get() : undefined;
    const giPeriods = giOrder?.objectId ? db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, giOrder.objectId)).all() : [];
    ok("I10: usługa GI w okresach z body → zignorowana (201, obiekt bez okresu GI, tylko kamery)", gi.status === 201 && giPeriods.length === 1 && giPeriods[0].service === "kamery", { gi, giPeriods });
    const old = await call("POST", "/public/order-intake", body({ isCameraInstallation: true, cameraCount: 2, serviceStartDate: "2020-01-01" }));
    ok("I10: start usługi 2020-01-01 → 400 (zakres dat)", old.status === 400, old);
    const oldHead = await call("POST", "/public/order-intake", body({ serviceStartDate: isoPlusDays(today, -60), isCameraInstallation: true, cameraCount: 2 }));
    ok("I10: serviceStartDate 60 dni wstecz → 400", oldHead.status === 400 && oldHead.code === "PUBLIC_DATE_OUT_OF_RANGE", oldHead);
    const okRes = await call("POST", "/public/order-intake", body({ serviceStartDate: isoPlusDays(today, -7), isCameraInstallation: true, cameraCount: 2, videoReception: true }));
    ok("I10: legalna ścieżka — kamery tydzień wstecz + wideorecepcja → 201", okRes.status === 201, okRes);
  }

  // =========================================================================
  // J4 / J5 — oferta z projektu: widełki pakietu, bramki from-monitoring
  // =========================================================================
  {
    const pkg = db
      .insert(schema.offerPackages)
      .values({ name: `${PREFIX} pakiet 16`, category: "cctv", mode: "parametric", params: JSON.stringify([{ key: "cameras", label: "Kamery", default: 4, min: 1, max: 16 }]), active: true })
      .returning()
      .get();
    db.insert(schema.offerPackageItems)
      .values([
        { packageId: pkg.id, position: 1, source: "manual", name: "Kamera", unit: "szt", kind: "material", billing: "one_time", qtyBase: 0, qtyPerParam: 1, paramKey: "cameras", unitPriceOverride: 400 },
        { packageId: pkg.id, position: 2, source: "manual", name: "Monitoring kamery / mies.", unit: "szt", kind: "labour", billing: "monthly", qtyBase: 0, qtyPerParam: 1, paramKey: "cameras", unitPriceOverride: 30 },
      ])
      .run();
    const inactive = db
      .insert(schema.offerPackages)
      .values({ name: `${PREFIX} pakiet stary`, category: "cctv", mode: "parametric", params: JSON.stringify([{ key: "cameras", label: "Kamery", default: 4 }]), active: false })
      .returning()
      .get();
    const cams = (n: number) => JSON.stringify({ cameras: Array.from({ length: n }, (_, i) => ({ type: "bullet", lat: 52 + i / 1000, lng: 19 })) });
    const L = lead("J4");
    const proj20 = db.insert(schema.monitoringProjects).values({ name: `${PREFIX} projekt 20`, data: cams(20), leadId: L.id }).returning().get();
    const proj0 = db.insert(schema.monitoringProjects).values({ name: `${PREFIX} projekt 0`, data: cams(0), leadId: L.id }).returning().get();

    const r = await call("POST", `/leads/${L.id}/offer-from-project`, { projectId: proj20.id, packageId: pkg.id });
    const items = r.data ? db.select().from(schema.offerItems).where(eq(schema.offerItems.offerId, r.data.offer.id)).all() : [];
    const mon = items.find((i) => i.billing === "monthly");
    const cam = items.find((i) => i.name === "Kamera");
    ok("J4a: 20 kamer, pakiet maks. 16 → abonament dla 20 (nie 16)", r.status === 201 && mon?.qty === 20, [r.status, r.error, mon?.qty]);
    ok("J4a: sprzęt dla 16 + jawne ostrzeżenie w warnings[]", cam?.qty === 16 && Array.isArray(r.data?.warnings) && r.data.warnings.some((w: string) => w.includes("16")), [cam?.qty, r.data?.warnings]);
    ok("J4a: H1 — oferta z projektu zasila wartość szansy (20 × 30 = 600)", leadRow(L.id).estimatedMonthly === 600, leadRow(L.id).estimatedMonthly);

    const z = await call("POST", `/leads/${L.id}/offer-from-project`, { projectId: proj0.id, packageId: pkg.id });
    const zItems = z.data ? db.select().from(schema.offerItems).where(eq(schema.offerItems.offerId, z.data.offer.id)).all() : [1];
    const zSec = z.data ? db.select().from(schema.offerSections).where(eq(schema.offerSections.offerId, z.data.offer.id)).all() : [1];
    ok("J4b: projekt 0 kamer + pakiet min 1 → bez pozycji i bez sekcji, ostrzeżenie zgodne z treścią", z.status === 201 && zItems.length === 0 && zSec.length === 0 && /bez sekcji CCTV/.test(z.data?.warning ?? ""), [z.status, zItems.length, zSec.length, z.data?.warning]);

    // from-monitoring: te same bramki.
    const fm = await call("POST", `/offers/from-monitoring/${proj20.id}`, { packageId: pkg.id });
    const fmMon = fm.data ? db.select().from(schema.offerItems).where(and(eq(schema.offerItems.offerId, fm.data.id), eq(schema.offerItems.billing, "monthly"))).get() : undefined;
    ok("J5 legalna ścieżka: from-monitoring otwartej szansy → 201, abonament 20, warnings", fm.status === 201 && fmMon?.qty === 20 && fm.data?.warnings?.length > 0, [fm.status, fm.error, fmMon?.qty, fm.data?.warnings]);
    const fmInactive = await call("POST", `/offers/from-monitoring/${proj20.id}`, { packageId: inactive.id });
    ok("J5: nieaktywny pakiet → 400 PACKAGE_INACTIVE", fmInactive.status === 400 && fmInactive.code === "PACKAGE_INACTIVE", fmInactive);
    const fmZero = await call("POST", `/offers/from-monitoring/${proj0.id}`, { packageId: pkg.id });
    ok("J5: projekt 0 kamer + pakiet → 201 z ostrzeżeniem (nie po cichu)", fmZero.status === 201 && fmZero.data?.warnings?.length === 1, fmZero.data?.warnings ?? fmZero);
    db.update(schema.leads).set({ stage: "przegrany" }).where(eq(schema.leads.id, L.id)).run();
    const fmLost = await call("POST", `/offers/from-monitoring/${proj20.id}`, { packageId: pkg.id });
    ok("J5: projekt szansy przegranej → 409 LEAD_CLOSED", fmLost.status === 409 && fmLost.code === "LEAD_CLOSED", fmLost);
    db.update(schema.leads).set({ stage: "kontakt", deletedAt: new Date().toISOString() }).where(eq(schema.leads.id, L.id)).run();
    const fmTrash = await call("POST", `/offers/from-monitoring/${proj20.id}`, {});
    ok("J5: projekt szansy w koszu → 409 LEAD_CLOSED", fmTrash.status === 409 && fmTrash.code === "LEAD_CLOSED", fmTrash);
    const loose = db.insert(schema.monitoringProjects).values({ name: `${PREFIX} projekt luźny`, data: cams(3) }).returning().get();
    const fmLoose = await call("POST", `/offers/from-monitoring/${loose.id}`, { packageId: pkg.id });
    ok("J5 legalna ścieżka: projekt bez szansy → 201, bez ostrzeżeń", fmLoose.status === 201 && fmLoose.data?.warnings?.length === 0, fmLoose);
  }

  // =========================================================================
  // J11 — prośba o projekt ↔ zadanie technika
  // =========================================================================
  {
    const L = lead("J11");
    const mkEvent = () =>
      createEvent(db as never, parseInput({ department: "technical", type: "przygotowanie", title: `${PREFIX} Projekt CCTV`, startAt: today, allDay: true }), { user: admin }).firstId;
    const ev1 = mkEvent();
    db.insert(schema.leadProjectRequests).values({ leadId: L.id, status: "pending", eventId: ev1, requestedBy: admin.id }).run();
    db.update(schema.calendarEvents).set({ status: "cancelled" }).where(eq(schema.calendarEvents.id, ev1)).run();
    const g1 = await call("GET", `/leads/${L.id}/projects`);
    ok("J11b: zadanie anulowane → prośba zamknięta (cancelled), nie blokuje nowej", g1.status === 200 && g1.data?.request?.status === "cancelled" && pendingRequest(db, L.id) === null, [g1.status, g1.error, g1.data?.request]);

    const ev2 = mkEvent();
    db.insert(schema.leadProjectRequests).values({ leadId: L.id, status: "pending", eventId: ev2, requestedBy: admin.id }).run();
    // R7 (ADV2B-5): kalendarz usuwa MIĘKKO (`deleted_at`, jak `deleteEvent`), nie kasuje wiersza.
    db.update(schema.calendarEvents).set({ deletedAt: "2026-11-26 10:00:00" }).where(eq(schema.calendarEvents.id, ev2)).run();
    const g2 = await call("GET", `/leads/${L.id}/projects`);
    ok("J11b: zadanie usunięte → prośba zamknięta", g2.data?.request?.status === "cancelled", g2.data?.request);

    const ev3 = mkEvent();
    db.insert(schema.leadProjectRequests).values({ leadId: L.id, status: "done", eventId: ev3, requestedBy: admin.id, doneAt: new Date().toISOString() }).run();
    await call("GET", `/leads/${L.id}/projects`);
    const e3 = db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, ev3)).get();
    ok("J11a: prośba zrealizowana → zadanie technika „done”", e3?.status === "done", e3?.status);

    const ev4 = mkEvent();
    db.insert(schema.leadProjectRequests).values({ leadId: L.id, status: "pending", eventId: ev4, requestedBy: admin.id }).run();
    const g4 = await call("GET", `/leads/${L.id}/projects`);
    const e4 = db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, ev4)).get();
    ok("J11 legalna ścieżka: prośba z żywym zadaniem dalej pending, zadanie planned", g4.data?.request?.status === "pending" && e4?.status === "planned", [g4.data?.request?.status, e4?.status]);
  }
}

try {
  await main();
} catch (e) {
  failures++;
  console.error("WYJĄTEK", e);
} finally {
  cleanup();
}
console.log(failures === 0 ? "\nWSZYSTKO OK" : `\n${failures} BŁĘDÓW`);
process.exit(failures === 0 ? 0 : 1);
