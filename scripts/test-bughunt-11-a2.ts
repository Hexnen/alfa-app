/**
 * Bughunt 2026-11 — Ekipa A2 (backend, runda uzupełniająca): I5 (KPI „Wygrane” = przyrost),
 * I4 (ostrzeżenie: kwota GI/OFI bez osobnej linii), J11 (a/b/c: prośba o projekt ↔ zadanie
 * technika) i I6 (cache flag „na dziś”, porównania „było → będzie” ze stanu zakontraktowanego).
 * Każdy blok: najpierw zachowanie, które było błędne, potem „legalna ścieżka nadal działa”.
 * Raport: docs/BUGHUNT-2026-11-NAPRAWY.md, sekcja „Ekipa A2”.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 TMPDIR=/tmp/claude-1000/fa2 \
 *     npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-a2.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __BH11A2__).
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import ordersRoutes from "../src/routes/orders.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import analyticsRoutes from "../src/routes/analytics.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { flagsFromServices, syncObjectServiceFlags, todayIso } from "../src/lib/object-services.js";
import { wonMonthlyGain } from "../src/lib/abonament-split.js";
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

const P = "__BH11A2__";
const TODAY = todayIso();
const FUTURE = "2027-01-01";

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
  app.route("/api/monitoring", monitoringRoutes);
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
const uOff = makeUser("OFF", { orders: "edit", objects: "edit", contractors: "edit" });
const uAdm = makeUser("ADM", {}, "admin");
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${P}A`, userId: uA.id }).returning().get();
const spB = db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${P}B`, userId: uB.id }).returning().get();
const A = clientFor(uA);
const T = clientFor(uT);
const OFF = clientFor(uOff);
const ADM = clientFor(uAdm);

function contractor(label: string, sp: number | null) {
  return db
    .insert(schema.contractors)
    .values({ name: `${P} ${label}`, nip: nip(), salespersonId: sp, phone: "322000000", email: "b@x.invalid" })
    .returning()
    .get();
}
function object(cid: number, label: string, periods: { service: string; cameraCount?: number; startDate?: string }[], extra: Partial<typeof schema.objects.$inferInsert> = {}) {
  const o = db
    .insert(schema.objects)
    .values({ contractorId: cid, name: `${P} ${label}`, type: "monitoring", installationType: "new", status: "active", salespersonId: spA.id, address: "ul. X 1", city: "Katowice", ...extra })
    .returning()
    .get();
  for (const p of periods) {
    db.insert(schema.objectServices)
      .values({ objectId: o.id, service: p.service as "kamery", startDate: p.startDate ?? "2024-01-01", cameraCount: p.cameraCount ?? null })
      .run();
  }
  syncObjectServiceFlags(db, o.id);
  return db.select().from(schema.objects).where(eq(schema.objects.id, o.id)).get()!;
}
const objRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
const periodsOf = (id: number) => db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, id)).all();
const eventRow = (id: number) => db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, id)).get();
const requestRow = (id: number) => db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, id)).get();
const person = { firstName: "Ola", lastName: "Testowa", phone: "601000111", email: "ola@x.invalid" };
function readyLead(label: string, extra: Partial<typeof schema.leads.$inferInsert> = {}) {
  const lead = db
    .insert(schema.leads)
    .values({
      title: `${P} ${label}`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} ${label} sp. z o.o.`, prospectNip: nip(),
      prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Salon samochodowy", installationType: "new",
      address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 777, salespersonId: spA.id, createdBy: uA.id, ...extra,
    } as typeof schema.leads.$inferInsert)
    .returning()
    .get();
  db.insert(schema.contacts).values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@x.invalid", createdBy: uA.id }).run();
  return lead;
}

async function main() {
  // =========================================================================
  // I5 — „Wygrane” (pulpit /stats/pipeline, kanban) przy rozbudowie/odnowieniu = PRZYROST
  // =========================================================================
  {
    const c5 = contractor("Klient I5", spA.id);
    // Legalna ścieżka: wygrana NOWY OBIEKT (bez zlecenia) — pełna kwota szansy.
    db.insert(schema.leads)
      .values({ title: `${P} I5 nowy`, stage: "wygrany", kind: "nowy_obiekt", contractorId: c5.id, estimatedMonthly: 700, salespersonId: spA.id, createdBy: uA.id, wonAt: TODAY } as typeof schema.leads.$inferInsert)
      .run();
    // Rozbudowa: obiekt 4000 zł / 4 kamery → 4100 zł / 5 kamer (zlecenie „zmiana”).
    const o5 = object(c5.id, "Obiekt I5 4000", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 4000 });
    const l5 = await A("POST", "/leads", {
      title: `${P} I5 rozbudowa`, contractorId: c5.id, objectId: o5.id, kind: "rozbudowa", services: ["kamery"], cameraCount: 5,
      estimatedMonthly: 4100, contractMonths: 24, serviceStartDate: FUTURE, contact: person,
    });
    const w5 = await A("POST", `/leads/${l5.data?.id}/win`, { noOffer: true });
    ok("I5-0: fikstura — rozbudowa wygrana, zlecenie „zmiana” 4000 → 4100", l5.status === 201 && w5.status === 201 && w5.data?.changes?.after?.monthlyZdw === 4100, [l5.status, w5]);
    // Odnowienie (biuro/admin): ZDW 300 → 350.
    const oR = object(c5.id, "Obiekt I5 odnowienie", [{ service: "kamery", cameraCount: 2 }], { monthlyZdw: 300, expectedEndDate: "2026-12-31" });
    const lR = await ADM("POST", "/leads", { title: `${P} I5 odnowienie`, contractorId: c5.id, objectId: oR.id, kind: "odnowienie", salespersonId: spA.id, contact: person });
    const wR = await ADM("POST", `/leads/${lR.data?.id}/win`, { noOffer: true, serviceStartDate: FUTURE, contractLengthMonths: 24, monthlyAmount: 350 });
    ok("I5-0b: fikstura — odnowienie wygrane 300 → 350", lR.status === 201 && wR.status === 201, [lR.status, wR.status, wR.error]);

    const st = await ADM("GET", `/leads/stats/pipeline?salespersonId=${spA.id}`);
    ok("I5-1: /stats/pipeline won.monthly = 700 + 100 + 50 = 850 (nie 700 + 4100 + 350)", st.status === 200 && st.data?.won?.count === 3 && st.data?.won?.monthly === 850, st.data?.won);
    const bd = await ADM("GET", `/leads/board?salespersonId=${spA.id}`);
    const wonCol = (bd.data?.columns ?? []).find((c: { stage: string }) => c.stage === "wygrany");
    ok("I5-2: kanban — kolumna „Wygrane” 850", wonCol?.count === 3 && wonCol?.monthly === 850, wonCol && { count: wonCol.count, monthly: wonCol.monthly });
    const lj = await ADM("GET", `/analytics/lejek?salespersonId=${spA.id}`);
    ok("I5-3: ta sama reguła co lejek analityki (won.monthly 850)", lj.status === 200 && lj.data?.won?.monthly === 850, lj.data?.won ?? lj);
    ok("I5-4: wonMonthlyGain — zepsuta/niepełna migawka → null (wołający bierze kwotę szansy)",
      wonMonthlyGain("{") === null && wonMonthlyGain(JSON.stringify({ after: {} })) === null && wonMonthlyGain(JSON.stringify({ before: { monthlyZdw: 300 }, after: { monthlyZdw: 250 } })) === -50);
  }

  // =========================================================================
  // I4 — zlecenie biura: GI/OFI w zakresie obok innych linii bez kwoty linii → ostrzeżenie
  // =========================================================================
  {
    const c4 = contractor("Klient I4", spA.id);
    const base = (extra: Record<string, unknown>) => ({
      requesterName: "Jan Biuro", requesterPhone: "600200300", requesterEmail: "jan@x.invalid", payerContractorId: c4.id,
      contactPerson: "Jan Biuro", contactPhone: "600200300", isCameraInstallation: true, cameraCount: 4,
      contractLengthMonths: 24, serviceStartDate: TODAY, ...extra,
    });
    const newObj = (label: string, extra: Record<string, unknown>) =>
      OFF("POST", "/orders", base({ createObject: true, objectInstallationType: "new", objectName: `${P} ${label}`, ...extra }));
    const r1 = await newObj("I4 kamery+GI", {
      monthlyAmount: 1000,
      objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 4 }, { service: "kd", startDate: TODAY }, { service: "gi", startDate: TODAY }],
    });
    ok("I4-1: kamery + KD + GI, 1000 zł bez „w tym GI” → 201 z ostrzeżeniem o linii GI", r1.status === 201 && (r1.data?.warnings ?? []).some((w: string) => /grupę interwencyjną/.test(w)), r1.data?.warnings ?? r1);
    const r2 = await newObj("I4 OFI+kamery", {
      monthlyAmount: 5000,
      objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 4 }, { service: "ofi", startDate: TODAY }],
    });
    ok("I4-2: kamery + OFI bez „w tym OFI” → ostrzeżenie o linii OFI", r2.status === 201 && (r2.data?.warnings ?? []).some((w: string) => /OFI/.test(w)), r2.data?.warnings ?? r2);
    const r3 = await newObj("I4 z liniami", {
      monthlyAmount: 1000, monthlyGi: 200,
      objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 4 }, { service: "gi", startDate: TODAY }],
    });
    const o3 = r3.data?.objectId ? objRow(r3.data.objectId) : undefined;
    ok("I4-3: legalna ścieżka — podane „w tym GI” 200 → bez ostrzeżeń, ZDW 800 / GI 200", r3.status === 201 && (r3.data?.warnings ?? []).length === 0 && o3?.monthlyZdw === 800 && o3?.monthlyGi === 200, { w: r3.data?.warnings, o3 });
    const r4 = await newObj("I4 sama GI", { isCameraInstallation: false, cameraCount: undefined, monthlyAmount: 300, objectServices: [{ service: "gi", startDate: TODAY }] });
    ok("I4-4: legalna ścieżka — sama GI → bez ostrzeżeń (kwota w linii GI)", r4.status === 201 && (r4.data?.warnings ?? []).length === 0, r4.data?.warnings ?? r4);
    // Istniejący obiekt: dopisanie GI + KD naraz (różne linie) bez kwoty GI → ostrzeżenie; sama GI → nie.
    const oE = object(c4.id, "Obiekt I4 istn", [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 400 });
    const e1 = await OFF("POST", "/orders", base({
      objectId: oE.id, objectName: oE.name, monthlyAmount: 600,
      objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 4 }, { service: "kd", startDate: TODAY }, { service: "gi", startDate: TODAY }],
    }));
    ok("I4-5: istniejący obiekt + GI + KD, 400 → 600 bez „w tym GI” → ostrzeżenie", e1.status === 201 && (e1.data?.warnings ?? []).some((w: string) => /grupę interwencyjną/.test(w)), e1.data?.warnings ?? e1);
    const e2 = await OFF("POST", "/orders", base({
      objectId: oE.id, objectName: oE.name, monthlyAmount: 600,
      objectServices: [{ service: "kamery", startDate: TODAY, cameraCount: 4 }, { service: "gi", startDate: TODAY }],
    }));
    // Ankieta zlecenia 2026-11-28 (A11): e1 zostawił na tym obiekcie niewprowadzone zlecenie — to ostrzeżenie jest
    // zamierzone i nie dotyczy linii GI, więc nie liczy się do „bez ostrzeżeń” tej ścieżki.
    const e2w = ((e2.data?.warnings ?? []) as string[]).filter((w) => !/niewprowadzone do kartoteki zlecenie/.test(w));
    ok("I4-6: legalna ścieżka — istniejący obiekt + sama GI (przyrost do linii GI) → bez ostrzeżeń", e2.status === 201 && e2w.length === 0, e2.data?.warnings ?? e2);
  }

  // =========================================================================
  // J11 — prośba o projekt ↔ zadanie technika
  // =========================================================================
  {
    // (a) technik zakłada projekt z prośby → zadanie od razu „done”
    const la = readyLead("J11a");
    const rqa = await A("POST", `/leads/${la.id}/project-request`, { note: "proszę" });
    const rida = rqa.data?.request?.id as number;
    const evA = requestRow(rida)?.eventId ?? null;
    const t1 = await T("POST", `/monitoring/lead-requests/${rida}/project`, {});
    // K4 (ekipa K2): samo założenie projektu zostawia prośbę i zadanie otwarte; „gotowe” (…/done) zamyka oba od razu.
    const evOpen = evA != null ? eventRow(evA)?.status : null;
    const t1d = await T("POST", `/monitoring/lead-requests/${rida}/done`, { force: true });
    ok("J11a: projekt z prośby → pending i zadanie otwarte; „gotowe” → prośba done i zadanie technika od razu „done”", rqa.status === 201 && t1.status === 201 && t1.data?.request?.status === "pending" && evOpen !== "done" && t1d.status === 200 && t1d.data?.request?.status === "done" && evA != null && eventRow(evA)?.status === "done",
      { rq: rqa.status, t1: t1.status, evOpen, t1d: t1d.status, ev: evA != null ? eventRow(evA)?.status : null });

    // (b) zadanie anulowane w kalendarzu → lista technika nie pokazuje prośby jako „pending”
    const lb = readyLead("J11b");
    const rqb = await A("POST", `/leads/${lb.id}/project-request`, {});
    const ridb = rqb.data?.request?.id as number;
    db.update(schema.calendarEvents).set({ status: "cancelled" }).where(eq(schema.calendarEvents.id, requestRow(ridb)!.eventId!)).run();
    const list = await T("GET", "/monitoring/lead-requests");
    ok("J11b-1: GET /monitoring/lead-requests — prośba z anulowanym zadaniem nie jest „do zrobienia”, status cancelled",
      list.status === 200 && !(list.data?.items ?? []).some((i: { id: number }) => i.id === ridb) && requestRow(ridb)?.status === "cancelled", { st: list.status, req: requestRow(ridb)?.status });
    const lb2 = readyLead("J11b2");
    const rqb2 = await A("POST", `/leads/${lb2.id}/project-request`, {});
    const ridb2 = rqb2.data?.request?.id as number;
    // R7 (ADV2B-5): kalendarz usuwa MIĘKKO (`deleted_at`, jak `deleteEvent`), nie kasuje wiersza.
    db.update(schema.calendarEvents).set({ deletedAt: "2026-11-26 10:00:00" }).where(eq(schema.calendarEvents.id, requestRow(ridb2)!.eventId!)).run();
    const one = await T("GET", `/monitoring/lead-requests/${ridb2}`);
    ok("J11b-2: GET /monitoring/lead-requests/:rid — zadanie usunięte → prośba cancelled", one.status === 200 && one.data?.status === "cancelled", one.data ?? one);
    const lb3 = readyLead("J11b3");
    const rqb3 = await A("POST", `/leads/${lb3.id}/project-request`, {});
    const ridb3 = rqb3.data?.request?.id as number;
    const list3 = await T("GET", "/monitoring/lead-requests");
    ok("J11b-3: legalna ścieżka — prośba z żywym zadaniem dalej na liście jako pending",
      (list3.data?.items ?? []).some((i: { id: number; status: string }) => i.id === ridb3 && i.status === "pending") && eventRow(requestRow(ridb3)!.eventId!)?.status === "planned", list3.data?.items?.find((i: { id: number }) => i.id === ridb3));

    // (c) PUT /leads → tytuł, adres, opiekun docierają do otwartego zadania
    const lc = readyLead("J11c");
    const rqc = await A("POST", `/leads/${lc.id}/project-request`, {});
    const evC = requestRow(rqc.data?.request?.id)!.eventId!;
    const pc = await A("PUT", `/leads/${lc.id}`, { title: `${P} J11c nowy tytuł`, address: "ul. Inna 99", city: "Gliwice" });
    const e1 = eventRow(evC)!;
    ok("J11c-1: PUT /leads (tytuł, adres) → zadanie: nowy tytuł i lokalizacja", pc.status === 200 && e1.title === `Projekt CCTV: ${P} J11c nowy tytuł` && e1.location === "ul. Inna 99, Gliwice" && /ul\. Inna 99, Gliwice/.test(e1.description ?? ""),
      { st: pc.status, title: e1.title, loc: e1.location });
    const pc2 = await ADM("PUT", `/leads/${lc.id}`, { salespersonId: spB.id });
    const e2 = eventRow(evC)!;
    ok("J11c-2: zmiana opiekuna → opis zadania „Handlowiec: Bartek …”", pc2.status === 200 && /Handlowiec: Bartek/.test(e2.description ?? ""), { st: pc2.status, desc: e2.description });
    const logN = db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "calendar_event"), eq(schema.activityLog.entityId, evC))).all().length;
    await A("PUT", `/leads/${lc.id}`, { notes: "bez wpływu na zadanie" });
    const logN2 = db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "calendar_event"), eq(schema.activityLog.entityId, evC))).all().length;
    ok("J11c-3: zmiana bez wpływu na zadanie → brak wpisu w dzienniku wydarzenia", logN2 === logN, [logN, logN2]);
    // Legalna ścieżka: zadanie zrobione zostaje nietknięte.
    const ld = readyLead("J11d");
    const rqd = await A("POST", `/leads/${ld.id}/project-request`, {});
    const evD = requestRow(rqd.data?.request?.id)!.eventId!;
    db.update(schema.calendarEvents).set({ status: "done" }).where(eq(schema.calendarEvents.id, evD)).run();
    const before = eventRow(evD)!.title;
    await A("PUT", `/leads/${ld.id}`, { title: `${P} J11d zmiana` });
    ok("J11c-4: legalna ścieżka — zadanie „done” nie jest przepisywane", eventRow(evD)!.title === before, eventRow(evD)!.title);
  }

  // =========================================================================
  // I6 — okres z przyszłym startem: cache „na dziś”, porównania ze stanu zakontraktowanego
  // =========================================================================
  {
    const c6 = contractor("Klient I6", spA.id);
    const o6 = object(c6.id, "Obiekt I6 8 kamer", [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 400 });
    const order = (cams: number, monthly: number) =>
      OFF("POST", "/orders", {
        requesterName: "Jan Biuro", requesterPhone: "600200300", requesterEmail: "jan@x.invalid", payerContractorId: c6.id,
        objectId: o6.id, objectName: o6.name, contactPerson: "Jan Biuro", contactPhone: "600200300", isCameraInstallation: true,
        cameraCount: cams, monthlyAmount: monthly, contractLengthMonths: 36, serviceStartDate: FUTURE,
        objectServices: [{ service: "kamery", startDate: FUTURE, cameraCount: cams }, { service: "kd", startDate: FUTURE }],
      });
    const z1 = await order(12, 550);
    const ap0 = await OFF("POST", `/orders/${z1.data?.id}/apply-to-object`, {});
    ok("I6-0: blokada `APPLY_BEFORE_EFFECTIVE` zostaje (bez confirmEarly → 409)", ap0.status === 409 && ap0.code === "APPLY_BEFORE_EFFECTIVE", ap0);
    const ap1 = await OFF("POST", `/orders/${z1.data?.id}/apply-to-object`, { confirmEarly: true });
    const today6 = objRow(o6.id);
    ok("I6-1: wprowadzone z wyprzedzeniem → DZIŚ 8 kamer, bez KD (waga CMA bez zmian)", ap1.status === 200 && today6.cameraCount === 8 && today6.hasKd === false, { ap1: ap1.status, cams: today6.cameraCount, kd: today6.hasKd });
    ok("I6-2: okresy zapisane od daty zmiany (+4 kamery, KD), stan zakontraktowany 12 + KD",
      periodsOf(o6.id).some((p) => p.service === "kd" && p.startDate === FUTURE) && flagsFromServices(periodsOf(o6.id)).cameraCount === 12, periodsOf(o6.id));
    // Następne zlecenie z tym samym zakresem — „było” ze stanu zakontraktowanego: nic do dodania.
    const z2 = await order(12, 550);
    const z2row = db.select().from(schema.orders).where(eq(schema.orders.id, z2.data?.id)).get();
    ok("I6-3: kolejne zlecenie (12 + KD) po wprowadzeniu → bez migawki zmian (nie dokłada drugiego KD ani +4 kamer)",
      z2.status === 201 && z2row?.serviceChanges == null, { st: z2.status, sc: z2row?.serviceChanges });
    // Szansa rozbudowy na tym obiekcie: „było” w arkuszu = 12 kamer + KD.
    const l6 = await A("POST", "/leads", { title: `${P} I6 rozbudowa`, contractorId: c6.id, objectId: o6.id, kind: "rozbudowa", services: ["kamery"], cameraCount: 14, estimatedMonthly: 600, contractMonths: 24, serviceStartDate: FUTURE, contact: person });
    const pre = await A("GET", `/leads/${l6.data?.id}/win-prefill?noOffer=1`);
    ok("I6-4: win-prefill „było” = stan zakontraktowany (12 kamer, KD), przyrost +2",
      pre.status === 200 && pre.data?.changes?.before?.cameraCount === 12 && pre.data.changes.before.services.includes("kd") &&
        pre.data.changes.ops.some((o: { op: string; delta?: number }) => o.op === "cameras" && o.delta === 2) && !pre.data.changes.ops.some((o: { op: string }) => o.op === "add"),
      pre.data?.changes ?? pre);
    // Dzień startu — sync dzienny włącza zmianę.
    syncObjectServiceFlags(db, o6.id, FUTURE);
    ok("I6-5: w dniu startu cache = 12 kamer + KD", objRow(o6.id).cameraCount === 12 && objRow(o6.id).hasKd === true, objRow(o6.id));
    // Legalna ścieżka: nowy obiekt z przyszłym startem (bez trwającego okresu) — flagi od razu (D2).
    const oN = object(c6.id, "Obiekt I6 nowy", [{ service: "kamery", cameraCount: 3, startDate: FUTURE }]);
    ok("I6-6: legalna ścieżka — nowy obiekt przed startem ma flagi od razu (nie znika z listy)", oN.hasCameras === true && oN.cameraCount === 3, oN);
  }
}

try {
  await main();
} catch (e) {
  failures++;
  console.error("WYJĄTEK", e);
}
console.log(failures === 0 ? "\nWSZYSTKO OK" : `\n${failures} BŁĘDÓW`);
process.exit(failures === 0 ? 0 : 1);
