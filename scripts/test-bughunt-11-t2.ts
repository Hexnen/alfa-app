/**
 * Bughunt 2026-11 — Ekipa T2: zarzuty z testu designera i ścieżki handlowca (docs/TEST-DEV-2026-11-T2.md).
 * Backendowa część: T2-4 (adres nowego obiektu przy wygranej), T2-7 (abonament przy ofercie tylko z zakupem),
 * T2-6 (powód zamknięcia prośby, gdy technik usunął zadanie), T2-2 (kopie automatyczne poza limitem 30 wersji, z rotacją).
 * Raport: docs/BUGHUNT-2026-11-NAPRAWY-2.md, sekcja „Ekipa T2”.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 TMPDIR=/tmp/claude-1000/ft2 \
 *     npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-t2.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __BH11T2__).
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import calendarRoutes from "../src/routes/calendar.js";
import analyticsRoutes from "../src/routes/analytics.js";
import ordersRoutes from "../src/routes/orders.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { todayIso } from "../src/lib/object-services.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1400)}`}`);
  if (!cond) failures++;
}

const P = "__BH11T2__";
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
  app.route("/api/monitoring", monitoringRoutes);
  app.route("/api/calendar", calendarRoutes);
  app.route("/api/analytics", analyticsRoutes);
  app.route("/api/orders", ordersRoutes);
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
const uT = makeUser("T", { "technical/projekty": "edit", "technical/kalendarz": "edit" });
const uAdm = makeUser("ADM", {}, "admin");
const T = clientFor(uT);
const ADM = clientFor(uAdm);

const orderRow = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get()!;
const objectRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
const requestRow = (id: number) => db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, id)).get();

function sales(tag: string) {
  const u = makeUser(tag, SALES);
  const sp = db.insert(schema.salespeople).values({ firstName: tag, lastName: `${P}${tag}`, userId: u.id }).returning().get();
  return { C: clientFor(u), sp, u };
}
function lead(label: string, s: { sp: { id: number }; u: User }, extra: Partial<typeof schema.leads.$inferInsert> = {}) {
  const l = db
    .insert(schema.leads)
    .values({
      title: `${P} ${label}`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} ${label} sp. z o.o.`, prospectNip: nip(),
      prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Salon samochodowy", installationType: "new",
      address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 420, salespersonId: s.sp.id, createdBy: s.u.id, ...extra,
    } as typeof schema.leads.$inferInsert)
    .returning()
    .get();
  db.insert(schema.contacts).values({ leadId: l.id, firstName: "Kasia", lastName: "Test", phone: "601000111", email: "kasia@x.invalid", createdBy: s.u.id }).run();
  return l;
}
let seq = 0;
/** Wysłana oferta TYLKO z zakupem (bez pozycji miesięcznych). */
function purchaseOffer(leadId: number) {
  seq++;
  const of = db
    .insert(schema.offers)
    .values({ number: `${P}-OF-${seq}`, date: TODAY, validUntil: "2027-12-31", status: "sent", leadId, contractMonths: null })
    .returning()
    .get();
  const sec = db.insert(schema.offerSections).values({ offerId: of.id, category: "cctv" as "cctv", title: `${P} cctv`, params: "{}" }).returning().get();
  db.insert(schema.offerItems)
    .values({ offerId: of.id, sectionId: sec.id, source: "manual", name: "Kamera 4 Mpx (zakup)", qty: 2, unitPrice: 900, unitCost: 0, billing: "one_time", kind: "material", isOptional: false })
    .run();
  return of;
}
const winBase = { serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 2, objectInstallationType: "new" };

async function main() {
  // =========================================================================
  // T2-4 — wygrana szansy z samą pinezką: bez adresu nie powstaje obiekt ani zlecenie
  // =========================================================================
  {
    const S = sales("A4");
    const l = lead("T2-4 pinezka", S, { address: null, city: null, lat: 51.3905, lng: 21.1612 });
    const pre = await S.C("GET", `/leads/${l.id}/win-prefill`);
    ok("T2-4a: prefill — adres obiektu wymagany dla nowego obiektu", pre.status === 200 && (pre.data?.required ?? []).includes("objectAddress"), [pre.status, pre.data?.required]);
    ok("T2-4b: prefill — brak adresu na liście braków (arkusz pokaże go od razu)", (pre.data?.missing ?? []).includes("objectAddress"), pre.data?.missing);
    const ordersBefore = db.select().from(schema.orders).all().length;
    const objectsBefore = db.select().from(schema.objects).all().length;
    const w0 = await S.C("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 12 });
    ok("T2-4c: wygrana bez adresu → 400 WIN_MISSING z objectAddress", w0.status === 400 && w0.code === "WIN_MISSING" && (w0.missing ?? []).includes("objectAddress"), [w0.status, w0.code, w0.missing, w0.error]);
    ok("T2-4d: … komunikat po polsku wymienia „Adres obiektu”", /adres obiektu/i.test(w0.error ?? ""), w0.error);
    ok("T2-4e: … nie powstało zlecenie ani obiekt", db.select().from(schema.orders).all().length === ordersBefore && db.select().from(schema.objects).all().length === objectsBefore);
    const w1 = await S.C("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 12, objectAddress: "ul. Pinezkowa 5", objectCity: "Radom" });
    ok("T2-4f: z adresem wpisanym w arkuszu → 201", w1.status === 201, [w1.status, w1.error, w1.missing]);
    const oid = w1.data?.order?.id ?? w1.data?.orderId;
    const ord = oid ? orderRow(oid) : null;
    const obj = ord?.objectId ? objectRow(ord.objectId) : null;
    ok("T2-4g: obiekt ma adres i pinezkę", !!obj && obj.address === "ul. Pinezkowa 5" && (obj.latitude != null || !!obj.mapsUrl), obj && { address: obj.address, city: obj.city, lat: obj.latitude, maps: obj.mapsUrl });
    // legalna ścieżka: szansa z adresem przechodzi bez zmian
    const l2 = lead("T2-4 adres", S);
    const pre2 = await S.C("GET", `/leads/${l2.id}/win-prefill`);
    ok("T2-4h: szansa z adresem — adres z szansy w prefillu, brak braku", pre2.data?.values?.objectAddress === "ul. Testowa 1" && !(pre2.data?.missing ?? []).includes("objectAddress"), [pre2.data?.values?.objectAddress, pre2.data?.missing]);
    const w2 = await S.C("POST", `/leads/${l2.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 12 });
    ok("T2-4i: … wygrana 201", w2.status === 201, [w2.status, w2.error, w2.missing]);
  }

  // =========================================================================
  // T2-7 — oferta tylko z zakupem przy usługach abonamentowych: abonament albo jawne „bez abonamentu”
  // =========================================================================
  {
    const S = sales("A7");
    const l = lead("T2-7 zakup", S);
    const of = purchaseOffer(l.id);
    const pre = await S.C("GET", `/leads/${l.id}/win-prefill?offerId=${of.id}`);
    ok("T2-7a: prefill z ofertą zakupową — abonament wymagany", pre.status === 200 && (pre.data?.required ?? []).includes("monthlyAmount") && (pre.data?.missing ?? []).includes("monthlyAmount"), [pre.status, pre.data?.required, pre.data?.missing, pre.data?.values?.monthlyAmount]);
    const before = db.select().from(schema.orders).all().length;
    const w0 = await S.C("POST", `/leads/${l.id}/win`, { offerId: of.id, ...winBase });
    ok("T2-7b: wygrana bez kwoty abonamentu → 400 WIN_MISSING monthlyAmount", w0.status === 400 && (w0.missing ?? []).includes("monthlyAmount"), [w0.status, w0.code, w0.missing, w0.error]);
    const w0b = await S.C("POST", `/leads/${l.id}/win`, { offerId: of.id, ...winBase, monthlyAmount: 0 });
    ok("T2-7c: abonament 0 bez potwierdzenia → nadal 400 monthlyAmount", w0b.status === 400 && (w0b.missing ?? []).includes("monthlyAmount"), [w0b.status, w0b.missing]);
    ok("T2-7d: … zlecenie nie powstało", db.select().from(schema.orders).all().length === before);
    const w1 = await S.C("POST", `/leads/${l.id}/win`, { offerId: of.id, ...winBase, noSubscription: true });
    ok("T2-7e: jawne „bez abonamentu” → 201, zlecenie bez abonamentu", w1.status === 201, [w1.status, w1.error, w1.missing]);
    const oid1 = w1.data?.order?.id ?? w1.data?.orderId;
    ok("T2-7f: … monthlyAmount zlecenia puste", !!oid1 && orderRow(oid1).monthlyAmount == null, oid1 && orderRow(oid1).monthlyAmount);
    const l2 = lead("T2-7 zakup+abo", S);
    const of2 = purchaseOffer(l2.id);
    const w2 = await S.C("POST", `/leads/${l2.id}/win`, { offerId: of2.id, ...winBase, monthlyAmount: 420, contractLengthMonths: 24 });
    ok("T2-7g: oferta zakupowa + abonament wpisany w arkuszu → 201", w2.status === 201, [w2.status, w2.error, w2.missing]);
    const oid2 = w2.data?.order?.id ?? w2.data?.orderId;
    ok("T2-7h: … zlecenie ma abonament 420", !!oid2 && Number(orderRow(oid2).monthlyAmount) === 420, oid2 && orderRow(oid2).monthlyAmount);
    // Ekipa S (S-3, decyzja: „pytać zawsze”): szansa BEZ szacunku abonamentu z usługą „Kamery” i ofertą tylko z zakupem
    // też wymaga kwoty albo jawnego „bez abonamentu” (T2-7i/j oczekiwały wcześniej 201 bez pytania — zawężenie T2 cofnięte).
    const l3 = lead("T2-7 sam montaż", S, { estimatedMonthly: null });
    const of3 = purchaseOffer(l3.id);
    const pre3 = await S.C("GET", `/leads/${l3.id}/win-prefill?offerId=${of3.id}`);
    ok("T2-7i (S-3): szansa bez szacunku, usługa abonamentowa — abonament wymagany w prefillu", (pre3.data?.required ?? []).includes("monthlyAmount"), pre3.data?.required);
    const w3 = await S.C("POST", `/leads/${l3.id}/win`, { offerId: of3.id, ...winBase, noSubscription: true });
    ok("T2-7j (S-3): … wygrana z ofertą zakupową z jawnym „bez abonamentu” → 201 (jedno kliknięcie)", w3.status === 201, [w3.status, w3.error, w3.missing]);
  }

  // =========================================================================
  // T2-6 — technik usuwa zadanie prośby → handlowiec dostaje powód, nie ciche „cancelled”
  // =========================================================================
  {
    const S = sales("A6");
    const l = lead("T2-6 prośba", S, { stage: "wizja" });
    const rq = await S.C("POST", `/leads/${l.id}/project-request`, {});
    const rid = rq.data?.request?.id as number;
    const ev = rid ? requestRow(rid)?.eventId ?? null : null;
    ok("T2-6 fikstura: prośba 201 z zadaniem", rq.status === 201 && ev != null, [rq.status, rq.error]);
    const g0 = await S.C("GET", `/leads/${l.id}/projects`);
    ok("T2-6a: oczekująca prośba — cancelReason null", g0.data?.request?.status === "pending" && g0.data?.request?.cancelReason === null, g0.data?.request);
    const d = await T("DELETE", `/calendar/events/${ev}`);
    ok("T2-6 fikstura: technik usuwa zadanie (200)", d.status === 200, [d.status, d.error]);
    const g1 = await S.C("GET", `/leads/${l.id}/projects`);
    ok("T2-6b: karta szansy — prośba cancelled z powodem task_deleted", g1.data?.request?.status === "cancelled" && g1.data?.request?.cancelReason === "task_deleted", g1.data?.request);
    // handlowiec może poprosić ponownie
    const rq2 = await S.C("POST", `/leads/${l.id}/project-request`, {});
    ok("T2-6c: ponowna prośba po usunięciu zadania → 201, pending", rq2.status === 201 && rq2.data?.request?.status === "pending", [rq2.status, rq2.error]);
    // wycofanie handlowca → withdrawn (inny komunikat niż „technik usunął”)
    const del = await S.C("DELETE", `/leads/${l.id}/project-request`);
    ok("T2-6 fikstura: wycofanie 200", del.status === 200, [del.status, del.error]);
    const g2 = await S.C("GET", `/leads/${l.id}/projects`);
    ok("T2-6d: wycofana przez handlowca → cancelReason withdrawn", g2.data?.request?.status === "cancelled" && g2.data?.request?.cancelReason === "withdrawn", g2.data?.request);
  }

  // =========================================================================
  // T2-2 — kopie automatyczne (rozstrzyganie konfliktu) poza limitem 30 wersji, z rotacją
  // =========================================================================
  {
    const proj = db.insert(schema.monitoringProjects).values({ name: `${P} wersje`, createdBy: uAdm.id, data: JSON.stringify({ cameras: [] }) }).returning().get();
    const data = JSON.stringify({ cameras: [], info: "x" });
    for (let i = 0; i < 30; i++) await ADM("POST", `/monitoring/${proj.id}/snapshots`, { name: `Ręczna ${i + 1}`, data });
    const m31 = await ADM("POST", `/monitoring/${proj.id}/snapshots`, { name: "Ręczna 31", data });
    ok("T2-2a: 31. wersja ręczna → 400 SNAPSHOT_LIMIT (limit 30 bez zmian)", m31.status === 400 && m31.code === "SNAPSHOT_LIMIT", [m31.status, m31.code]);
    const a1 = await ADM("POST", `/monitoring/${proj.id}/snapshots`, { name: "Moja wersja przed wczytaniem cudzej (1)", data, auto: true });
    ok("T2-2b: kopia automatyczna przy 30 ręcznych → 201 (nie znika po cichu)", a1.status === 201 && a1.data?.auto === true, [a1.status, a1.error]);
    const fake = await ADM("POST", `/monitoring/${proj.id}/snapshots`, { name: "Dowolna nazwa", data, auto: true });
    ok("T2-2c: `auto:true` z nazwą spoza listy = zwykła wersja → 400 limit", fake.status === 400, [fake.status]);
    const ids: number[] = [a1.data?.id];
    for (let i = 2; i <= 21; i++) {
      const r = await ADM("POST", `/monitoring/${proj.id}/snapshots`, { name: `Wersja innej osoby sprzed nadpisania (${i})`, data, auto: true });
      if (r.status !== 201) ok(`T2-2 kopia ${i} → 201`, false, [r.status, r.error]);
      ids.push(r.data?.id);
    }
    const list = await ADM("GET", `/monitoring/${proj.id}/snapshots`);
    const rows = (list.data ?? []) as { id: number; name: string; auto: boolean }[];
    const autos = rows.filter((r) => r.auto), manual = rows.filter((r) => !r.auto);
    ok("T2-2d: po 21 kopiach automatycznych jest ich 20 (rotacja), ręcznych nadal 30", autos.length === 20 && manual.length === 30, { autos: autos.length, manual: manual.length });
    ok("T2-2e: zrotowana najstarsza automatyczna, najnowsza jest", !rows.some((r) => r.id === ids[0]) && rows.some((r) => r.id === ids[20]), { first: ids[0], last: ids[20] });
    // przemianowana kopia staje się ręczną (nie znika w rotacji); przy pełnych 30 ręcznych PUT nazwy i tak działa
    const ren = await ADM("PUT", `/monitoring/snapshots/${ids[20]}`, { name: "Ważna — po spotkaniu" });
    ok("T2-2f: zmiana nazwy kopii automatycznej → 200 i wypada z rotacji", ren.status === 200, [ren.status]);
    const list2 = await ADM("GET", `/monitoring/${proj.id}/snapshots`);
    ok("T2-2g: … lista oznacza ją jako ręczną", ((list2.data ?? []) as { id: number; auto: boolean }[]).find((r) => r.id === ids[20])?.auto === false);
  }


  // =========================================================================
  // Ekipa S — zarzuty S-2, S-3, S-6 z testu T3-S (docs/TEST-DEV-2026-11-T3-S.md)
  // =========================================================================
  {
    // S-3: bramka abonamentu niezależna od szacunku szansy
    const S = sales("S3");
    for (const [label, est] of [["szacunek null", null], ["szacunek 0", 0]] as const) {
      const l = lead(`S-3 ${label}`, S, { estimatedMonthly: est });
      const of = purchaseOffer(l.id);
      const before = db.select().from(schema.orders).all().length;
      const w0 = await S.C("POST", `/leads/${l.id}/win`, { offerId: of.id, ...winBase });
      ok(`S-3a (${label}): oferta tylko z zakupem, kamery, brak kwoty → 400 WIN_MISSING monthlyAmount, bez zlecenia`,
        w0.status === 400 && (w0.missing ?? []).includes("monthlyAmount") && db.select().from(schema.orders).all().length === before, [w0.status, w0.missing, w0.error]);
    }
    const lb = lead("S-3 bez oferty", S, { estimatedMonthly: null });
    const wb = await S.C("POST", `/leads/${lb.id}/win`, { noOffer: true, ...winBase, contractLengthMonths: 12 });
    ok("S-3b: bez oferty, bez szacunku, bez kwoty → 400 monthlyAmount", wb.status === 400 && (wb.missing ?? []).includes("monthlyAmount"), [wb.status, wb.missing]);
    const lc = lead("S-3 grosze", S, { estimatedMonthly: null });
    const ofc = purchaseOffer(lc.id);
    const wc = await S.C("POST", `/leads/${lc.id}/win`, { offerId: ofc.id, ...winBase, monthlyAmount: 0.004, contractLengthMonths: 12 });
    ok("S-3c: kwota 0,004 zł (< 1 gr) = brak kwoty → 400 monthlyAmount", wc.status === 400 && (wc.missing ?? []).includes("monthlyAmount"), [wc.status, wc.missing]);
    const wc2 = await S.C("POST", `/leads/${lc.id}/win`, { offerId: ofc.id, ...winBase, monthlyAmount: 0.01, contractLengthMonths: 12 });
    ok("S-3c-ok: kwota 0,01 zł → 201", wc2.status === 201, [wc2.status, wc2.error, wc2.missing]);
    const ld = lead("S-3 ok kwota", S, { estimatedMonthly: null });
    const wd = await S.C("POST", `/leads/${ld.id}/win`, { offerId: purchaseOffer(ld.id).id, ...winBase, monthlyAmount: 350, contractLengthMonths: 24 });
    ok("S-3-ok: kwota wpisana w arkuszu → 201", wd.status === 201, [wd.status, wd.error, wd.missing]);
    // nie blokuje: obiekt z kartoteki (sprzedaż jednorazowa) — szansa rozbudowy na istniejącym obiekcie, oferta tylko z zakupem
    const ct = db.insert(schema.contractors).values({ name: `${P} S-3 klient`, nip: nip(), salespersonId: S.sp.id }).returning().get();
    const ob = db
      .insert(schema.objects)
      .values({ contractorId: ct.id, name: `${P} S-3 obiekt`, type: "monitoring", installationType: "new", status: "active", salespersonId: S.sp.id, address: "ul. Obiektowa 2", city: "Katowice", monthlyZdw: 500, hasCameras: true, cameraCount: 2 })
      .returning()
      .get();
    db.insert(schema.objectServices).values({ objectId: ob.id, service: "kamery", startDate: "2024-01-01", cameraCount: 2 }).run();
    const le = lead("S-3 istniejący", S, { estimatedMonthly: null, kind: "rozbudowa", contractorId: ct.id, objectId: ob.id, prospectName: null, prospectNip: null });
    const ofe = purchaseOffer(le.id);
    const we = await ADM("POST", `/leads/${le.id}/win`, { offerId: ofe.id, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 2, monthlyAmount: 500 });
    ok("S-3-ok2: sprzedaż jednorazowa na obiekcie z kartoteki (kwota = bieżąca) → 201 bez „bez abonamentu”", we.status === 201, [we.status, we.error, we.missing]);
  }
  {
    // S-2: jawne „bez abonamentu” nie liczy szacunku szansy do KPI „Wygrane”
    const S = sales("S2");
    const l = lead("S-2 bez abonamentu", S, { estimatedMonthly: 420 });
    const of = purchaseOffer(l.id);
    const w = await S.C("POST", `/leads/${l.id}/win`, { offerId: of.id, ...winBase, noSubscription: true });
    ok("S-2 fikstura: wygrana „bez abonamentu” → 201", w.status === 201, [w.status, w.error, w.missing]);
    const l2 = lead("S-2 z abonamentem", S, { estimatedMonthly: 999 });
    const w2 = await S.C("POST", `/leads/${l2.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 24 });
    ok("S-2 fikstura: druga wygrana 300 zł → 201", w2.status === 201, [w2.status, w2.error]);
    const st = await ADM("GET", `/leads/stats/pipeline?salespersonId=${S.sp.id}`);
    const bd = await ADM("GET", `/leads/board?salespersonId=${S.sp.id}`);
    const lj = await ADM("GET", `/analytics/lejek?salespersonId=${S.sp.id}`);
    const wonCol = (bd.data?.columns ?? []).find((x: { stage: string }) => x.stage === "wygrany");
    ok("S-2a: KPI „Wygrane” pulpit = kanban = lejek = 2 szanse / 300 zł (bez 420 z szacunku szansy „bez abonamentu”)",
      st.data?.won?.count === 2 && st.data?.won?.monthly === 300 && wonCol?.monthly === 300 && lj.data?.won?.monthly === 300,
      { pulpit: st.data?.won, kanban: wonCol && { c: wonCol.count, m: wonCol.monthly }, lejek: lj.data?.won ?? lj.error });
    const lr = db.select().from(schema.leads).where(eq(schema.leads.id, l.id)).get();
    ok("S-2b: szansa „bez abonamentu” ma po wygranej abonament 0 (utrwalone), zlecenie bez kwoty", lr?.estimatedMonthly === 0 && orderRow(w.data?.orderId).monthlyAmount == null, { est: lr?.estimatedMonthly });
    const l3 = lead("S-2 kwota mimo checkboxa", S, { estimatedMonthly: 420 });
    const w3 = await S.C("POST", `/leads/${l3.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 250, contractLengthMonths: 24, noSubscription: true });
    ok("S-2-ok: kwota podana razem z „bez abonamentu” → liczy się kwota (szansa 250)",
      w3.status === 201 && db.select().from(schema.leads).where(eq(schema.leads.id, l3.id)).get()?.estimatedMonthly === 250, [w3.status, w3.error]);
  }
  {
    // S-6: adres z samych znaków niewidocznych / interpunkcji
    const S = sales("S6");
    for (const bad of ["​", ".", " - ", "​​."]) {
      const l = lead(`S-6 adres ${JSON.stringify(bad)}`, S, { address: null });
      const w = await S.C("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 12, objectAddress: bad });
      ok(`S-6a: adres ${JSON.stringify(bad)} → 400 WIN_MISSING objectAddress`, w.status === 400 && (w.missing ?? []).includes("objectAddress"), [w.status, w.missing, w.error]);
    }
    const lp = lead("S-6 prefill kropka", S, { address: "." });
    const pre = await S.C("GET", `/leads/${lp.id}/win-prefill`);
    ok("S-6b: szansa z adresem „.” — prefill zgłasza brak adresu", (pre.data?.missing ?? []).includes("objectAddress"), pre.data?.missing);
    const lk = lead("S-6 ok", S, { address: null });
    const wk = await S.C("POST", `/leads/${lk.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 12, objectAddress: "ul. A 1", objectCity: "Radom" });
    ok("S-6-ok: krótki prawdziwy adres „ul. A 1” → 201", wk.status === 201, [wk.status, wk.error, wk.missing]);
    // S-1 (arkusz wygranej): ostrzeżenia zakładania zlecenia wracają w odpowiedzi wygranej
    const lg = lead("S-1 GI bez linii", S, { services: ["kamery", "gi"] });
    const wg = await S.C("POST", `/leads/${lg.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 900, contractLengthMonths: 12 });
    ok("S-1w: wygrana z kamerami + GI bez kwoty „w tym GI” → 201 i `data.warnings` z ostrzeżeniem o linii GI",
      wg.status === 201 && (wg.data?.warnings ?? []).some((x: string) => /w tym GI/.test(x)), [wg.status, wg.error, wg.data?.warnings]);
    const wk2 = wk.data?.warnings;
    ok("S-1w-ok: zwykła wygrana → `data.warnings` puste", Array.isArray(wk2) && wk2.length === 0, wk2);
  }
  {
    // S-6: daty w oknie odnowienia z datą przyszłą — DD.MM.RRRR
    const ct = db.insert(schema.contractors).values({ name: `${P} S-6 odn`, nip: nip() }).returning().get();
    const ob = db
      .insert(schema.objects)
      .values({ contractorId: ct.id, name: `${P} S-6 odn obiekt`, type: "monitoring", installationType: "new", status: "active", address: "ul. Odn 1", city: "Katowice", monthlyZdw: 800, expectedEndDate: "2027-06-30", hasCameras: true, cameraCount: 2 })
      .returning()
      .get();
    db.insert(schema.objectServices).values({ objectId: ob.id, service: "kamery", startDate: "2024-01-01", cameraCount: 2 }).run();
    const fut = (() => { const t = new Date(`${TODAY}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 12); return t.toISOString().slice(0, 10); })();
    const pl = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
    const l = await ADM("POST", "/leads", { title: `${P} S-6 odn`, contractorId: ct.id, objectId: ob.id, kind: "odnowienie", services: ["kamery"], contact: { firstName: "A", lastName: "B", phone: "600100200", email: "a@x.invalid" } });
    const w = await ADM("POST", `/leads/${l.data?.id}/win`, { noOffer: true, serviceStartDate: fut, monthlyAmount: 900, contractLengthMonths: 12 });
    const labels: string[] = w.changes?.labels ?? [];
    ok("S-6c: 409 odnowienia — data w tekście i w „Koniec umowy” jako DD.MM.RRRR (bez ISO)",
      w.status === 409 && (w.error ?? "").includes(`od ${pl(fut)}`) && !/\d{4}-\d{2}-\d{2}/.test(w.error ?? "") && labels.some((x) => /^Koniec umowy 30\.06\.2027 → \d{2}\.\d{2}\.\d{4}$/.test(x)),
      [w.status, w.error, labels]);
  }

  // =========================================================================
  // Ekipa S3 — zarzuty S2-1, S2-2, S2-4, S2-5, S2-6/7, S2-8 z testu S2 (docs/TEST-DEV-2026-11-S2.md)
  // =========================================================================
  const leadRow = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
  const orderIdOf = (r: Res) => (r.data?.order?.id ?? r.data?.orderId) as number | undefined;
  {
    // S2-1: „bez abonamentu” musi być dostępne zawsze, gdy bramka MOŻE zażądać kwoty (nie tylko przy pustej kwocie w prefillu)
    const S = sales("S31");
    const l = lead("S3-1 szacunek 420", S, { estimatedMonthly: 420 });
    const pre = await S.C("GET", `/leads/${l.id}/win-prefill?noOffer=1`);
    ok("S3-1a: prefill z kwotą 420 (nowy obiekt, kamery) — `subscriptionGate: true` (arkusz pokaże „bez abonamentu” mimo kwoty)",
      pre.status === 200 && pre.data?.subscriptionGate === true && Number(pre.data?.values?.monthlyAmount) === 420, [pre.status, pre.data?.subscriptionGate, pre.data?.values?.monthlyAmount]);
    const w0 = await S.C("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 0, contractLengthMonths: 12 });
    ok("S3-1b: kwota zmieniona na 0 → 400 monthlyAmount (komunikat o „bez abonamentu” — pole jest w arkuszu)",
      w0.status === 400 && (w0.missing ?? []).includes("monthlyAmount") && /bez abonamentu/.test(w0.error ?? ""), [w0.status, w0.missing, w0.error]);
    const w1 = await S.C("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 0.004, contractLengthMonths: 12, noSubscription: true });
    const o1 = orderIdOf(w1);
    const ord1 = o1 ? orderRow(o1) : null;
    const obj1 = ord1?.objectId ? objectRow(ord1.objectId) : null;
    ok("S3-1c (S2-6): „bez abonamentu” + 0,004 zł → 201, zlecenie i obiekt BEZ abonamentu (0,004 nie zapisuje się), szansa 0",
      w1.status === 201 && ord1?.monthlyAmount == null && !(Number(obj1?.monthlyZdw ?? 0) > 0) && leadRow(l.id).estimatedMonthly === 0,
      [w1.status, w1.error, ord1?.monthlyAmount, obj1?.monthlyZdw, leadRow(l.id).estimatedMonthly]);
    // sprzeczność z API: „bez abonamentu” + kwota ≥ 0,01 → wygrywa kwota, dziennik bez „bez abonamentu”
    const l2 = lead("S3-1 sprzeczność", S, { estimatedMonthly: 420 });
    const w2 = await S.C("POST", `/leads/${l2.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 500, contractLengthMonths: 12, noSubscription: true });
    const o2 = orderIdOf(w2);
    const log2 = db.select().from(schema.activityLog).where(eq(schema.activityLog.entityId, l2.id)).all().filter((r) => r.entityType === "lead" && r.action === "won");
    ok("S3-1d (S2-7): „bez abonamentu” + 500 → kwota wygrywa: zlecenie 500, szansa 500, dziennik bez „bez abonamentu”",
      w2.status === 201 && !!o2 && Number(orderRow(o2).monthlyAmount) === 500 && leadRow(l2.id).estimatedMonthly === 500 && log2.length === 1 && !/bez abonamentu/.test(log2[0].summary ?? ""),
      [w2.status, w2.error, o2 && orderRow(o2).monthlyAmount, leadRow(l2.id).estimatedMonthly, log2.map((r) => r.summary)]);
    // obiekt z kartoteki: kwota 0,004 bez „bez abonamentu” → 400 (wcześniej 0,004 szło do zlecenia „zmiana”)
    const ct = db.insert(schema.contractors).values({ name: `${P} S3-1 klient`, nip: nip(), salespersonId: S.sp.id }).returning().get();
    const ob = db
      .insert(schema.objects)
      .values({ contractorId: ct.id, name: `${P} S3-1 obiekt`, type: "monitoring", installationType: "new", status: "active", salespersonId: S.sp.id, address: "ul. Obiektowa 3", city: "Katowice", monthlyZdw: 500, hasCameras: true, cameraCount: 2 })
      .returning()
      .get();
    db.insert(schema.objectServices).values({ objectId: ob.id, service: "kamery", startDate: "2024-01-01", cameraCount: 2 }).run();
    const le = lead("S3-1 istniejący", S, { estimatedMonthly: null, kind: "rozbudowa", contractorId: ct.id, objectId: ob.id, prospectName: null, prospectNip: null });
    const preE = await ADM("GET", `/leads/${le.id}/win-prefill?noOffer=1`);
    ok("S3-1e: obiekt z kartoteki — `subscriptionGate: false` (bez checkboxa)", preE.status === 200 && preE.data?.subscriptionGate === false, [preE.status, preE.data?.subscriptionGate]);
    const we = await ADM("POST", `/leads/${le.id}/win`, { noOffer: true, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 2, monthlyAmount: 0.004, contractLengthMonths: 12 });
    ok("S3-1f (S2-6): obiekt z kartoteki, kwota 0,004 zł → 400 „poniżej 1 grosza”, bez zlecenia", we.status === 400 && /1 grosza/.test(we.error ?? "") && leadRow(le.id).orderId == null, [we.status, we.error]);
  }
  {
    // S2-2: adres — co najmniej jedna litera lub cyfra
    const S = sales("S32");
    for (const good of ["12", "7e", "5/7", "2a", "Łódź"]) {
      const l = lead(`S3-2 adres ${good}`, S, { address: null });
      const w = await S.C("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 12, objectAddress: good, objectCity: "Łęki" });
      const oid = orderIdOf(w);
      const obj = oid && orderRow(oid).objectId ? objectRow(orderRow(oid).objectId!) : null;
      ok(`S3-2a: adres ${JSON.stringify(good)} → 201, obiekt z tym adresem`, w.status === 201 && obj?.address === good, [w.status, w.error, w.missing, obj?.address]);
    }
    for (const bad of [".", "\u200b", "—", " \u00a0 "]) {
      const l = lead(`S3-2 zły ${JSON.stringify(bad)}`, S, { address: null });
      const w = await S.C("POST", `/leads/${l.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 12, objectAddress: bad });
      ok(`S3-2b: adres ${JSON.stringify(bad)} → 400 objectAddress z tekstem „wpisz adres obiektu — ulica i numer albo miejscowość”`,
        w.status === 400 && (w.missing ?? []).includes("objectAddress") && /wpisz adres obiektu — ulica i numer albo miejscowość/i.test(w.error ?? ""), [w.status, w.missing, w.error]);
    }
    const lp = lead("S3-2 prefill 12", S, { address: "12", city: "Łęki" });
    const pre = await S.C("GET", `/leads/${lp.id}/win-prefill`);
    ok("S3-2c: szansa z adresem „12” — prefill bez braku adresu", pre.status === 200 && !(pre.data?.missing ?? []).includes("objectAddress"), pre.data?.missing);
  }
  {
    // S2-5: cofnięcie wygranej „bez abonamentu” przywraca szacunek szansy
    const S = sales("S35");
    const l = lead("S3-5 cofnięcie", S, { estimatedMonthly: 420 });
    const w = await S.C("POST", `/leads/${l.id}/win`, { offerId: purchaseOffer(l.id).id, ...winBase, noSubscription: true });
    ok("S3-5 fikstura: wygrana „bez abonamentu” → 201, szacunek 0", w.status === 201 && leadRow(l.id).estimatedMonthly === 0, [w.status, w.error]);
    // cofnięcie: zlecenie usunięte (FK set null) → etap Negocjacje
    db.update(schema.leads).set({ orderId: null }).where(eq(schema.leads.id, l.id)).run();
    const back = await S.C("PATCH", `/leads/${l.id}/stage`, { stage: "negocjacje" });
    ok("S3-5a: cofnięcie do Negocjacji → szacunek wraca do 420", back.status === 200 && leadRow(l.id).estimatedMonthly === 420, [back.status, back.error, leadRow(l.id).estimatedMonthly]);
    // szansa bez szacunku: po cofnięciu wraca do pustego (nie zostaje 0)
    const l2 = lead("S3-5 bez szacunku", S, { estimatedMonthly: null });
    const w2 = await S.C("POST", `/leads/${l2.id}/win`, { offerId: purchaseOffer(l2.id).id, ...winBase, noSubscription: true });
    db.update(schema.leads).set({ orderId: null }).where(eq(schema.leads.id, l2.id)).run();
    const back2 = await S.C("PATCH", `/leads/${l2.id}/stage`, { stage: "negocjacje" });
    ok("S3-5b: szansa bez szacunku — po cofnięciu szacunek pusty (nie 0)", w2.status === 201 && back2.status === 200 && leadRow(l2.id).estimatedMonthly == null, [w2.status, back2.status, back2.error, leadRow(l2.id).estimatedMonthly]);
    // zwykła wygrana z kwotą — cofnięcie nie rusza szacunku (wzorzec QA W5 bez zmian)
    const l3 = lead("S3-5 z kwotą", S, { estimatedMonthly: 420 });
    const w3 = await S.C("POST", `/leads/${l3.id}/win`, { noOffer: true, ...winBase, monthlyAmount: 300, contractLengthMonths: 12 });
    db.update(schema.leads).set({ orderId: null }).where(eq(schema.leads.id, l3.id)).run();
    const back3 = await S.C("PATCH", `/leads/${l3.id}/stage`, { stage: "negocjacje" });
    ok("S3-5c: wygrana z kwotą 300 → cofnięcie zostawia 300 (bez zmian)", w3.status === 201 && back3.status === 200 && leadRow(l3.id).estimatedMonthly === 300, [w3.status, back3.status, leadRow(l3.id).estimatedMonthly]);
  }
  {
    // S2-8: przesunięcie kwoty ZDW → GI przy tej samej sumie nie jest „obniżką”
    const S = sales("S38");
    const mk = (label: string) => {
      const ct = db.insert(schema.contractors).values({ name: `${P} S3-8 ${label}`, nip: nip(), salespersonId: S.sp.id }).returning().get();
      const ob = db
        .insert(schema.objects)
        .values({ contractorId: ct.id, name: `${P} S3-8 ${label}`, type: "monitoring", installationType: "new", status: "active", salespersonId: S.sp.id, address: "ul. GI 1", city: "Katowice", monthlyZdw: 3374, monthlyGi: 500, hasCameras: true, cameraCount: 4, hasInterventionGroup: true, contractLengthMonths: 24, expectedEndDate: "2028-12-31" } as typeof schema.objects.$inferInsert)
        .returning()
        .get();
      db.insert(schema.objectServices).values({ objectId: ob.id, service: "kamery", startDate: "2024-01-01", cameraCount: 4 }).run();
      db.insert(schema.objectServices).values({ objectId: ob.id, service: "gi", startDate: "2024-01-01" }).run();
      return lead(`S3-8 ${label}`, S, { estimatedMonthly: null, kind: "rozbudowa", services: ["kamery", "gi"], contractorId: ct.id, objectId: ob.id, prospectName: null, prospectNip: null });
    };
    const apply = async (orderId: number) => {
      let r = await ADM("POST", `/orders/${orderId}/apply-to-object`, {});
      if (r.status === 409 && r.code === "APPLY_BEFORE_EFFECTIVE") r = await ADM("POST", `/orders/${orderId}/apply-to-object`, { confirmEarly: true });
      return r;
    };
    const lA = mk("ta sama suma");
    const wA = await ADM("POST", `/leads/${lA.id}/win`, { noOffer: true, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 4, monthlyAmount: 3874, monthlyGi: 700, contractLengthMonths: 36 });
    const aA = wA.status === 201 ? await apply(orderIdOf(wA)!) : wA;
    ok("S3-8a: GI 500 → 700, ZDW 3374 → 3174, suma 3874 bez zmian → „Wprowadź” bez pytania o obniżkę (200)",
      aA.status === 200, [wA.status, wA.error, aA.status, aA.code, aA.reductions ?? aA.error]);
    const lB = mk("niższa suma");
    const wB = await ADM("POST", `/leads/${lB.id}/win`, { noOffer: true, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 4, monthlyAmount: 3800, monthlyGi: 700, contractLengthMonths: 36 });
    const aB = wB.status === 201 ? await apply(orderIdOf(wB)!) : wB;
    ok("S3-8b: suma spada 3874 → 3800 → nadal 409 REDUCTIONS_NEED_CONFIRM z linią ZDW",
      aB.status === 409 && aB.code === "REDUCTIONS_NEED_CONFIRM" && (aB.reductions ?? []).some((x: string) => /ZDW/.test(x)), [wB.status, wB.error, aB.status, aB.code, aB.reductions]);
  }
  {
    // S2-4: „Pusta liczba kamer … zostaje N” — N ze stanu docelowego migawki, nie z kolumny zlecenia
    const S = sales("S34");
    const ct = db.insert(schema.contractors).values({ name: `${P} S3-4`, nip: nip(), salespersonId: S.sp.id }).returning().get();
    const ob = db
      .insert(schema.objects)
      .values({ contractorId: ct.id, name: `${P} S3-4 obiekt`, type: "monitoring", installationType: "new", status: "active", salespersonId: S.sp.id, address: "ul. Kamer 4", city: "Katowice", monthlyZdw: 500, hasCameras: true, cameraCount: 4 })
      .returning()
      .get();
    db.insert(schema.objectServices).values({ objectId: ob.id, service: "kamery", startDate: "2024-01-01", cameraCount: 4 }).run();
    const l = lead("S3-4", S, { estimatedMonthly: null, kind: "rozbudowa", contractorId: ct.id, objectId: ob.id, prospectName: null, prospectNip: null });
    const w = await ADM("POST", `/leads/${l.id}/win`, { noOffer: true, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", cameraCount: 4, monthlyAmount: 600, contractLengthMonths: 24 });
    const oid = orderIdOf(w);
    if (oid) db.update(schema.orders).set({ cameraCount: 2 }).where(eq(schema.orders.id, oid)).run();   // stan z S2-4: zlecenie 2, migawka 4
    const cur = oid ? orderRow(oid) : null;
    const put = cur ? await ADM("PUT", `/orders/${oid}`, { cameraCount: null, expectedUpdatedAt: cur.updatedAt }) : w;
    const warns: string[] = put.data?.warnings ?? put.warnings ?? [];
    ok("S3-4: wyczyszczona liczba kamer → ostrzeżenie „zostaje 4” (stan docelowy z migawki), nie „zostaje 2”",
      put.status === 200 && warns.some((x) => /zostaje 4 \(łączny stan docelowy/.test(x)), [w.status, w.error, put.status, put.error, warns]);
  }

  console.log(failures ? `\n${failures} FAIL` : "\nWSZYSTKO OK");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
