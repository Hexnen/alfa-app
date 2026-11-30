/**
 * Bughunt 2026-11 — Ekipa K: zarzuty z żywego serwera (docs/BUGHUNT-2026-11-K.md, K1…K11). Każdy blok:
 * najpierw przypadek, który padał przed zmianą, potem „legalna ścieżka nadal działa”.
 * Raport: docs/BUGHUNT-2026-11-NAPRAWY-2.md, sekcja „Ekipa K”.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 TMPDIR=/tmp/claude-1000/fk \
 *     npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-k.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __BH11K__).
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import ordersRoutes from "../src/routes/orders.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import calendarRoutes from "../src/routes/calendar.js";
import cameraModelsRoutes from "../src/routes/camera-models.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { todayIso } from "../src/lib/object-services.js";
import { createOrderFromInput } from "../src/services/orders.js";
import * as leadProjectsLib from "../src/lib/lead-projects.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";
import type { OrderInput } from "../src/types/index.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1400)}`}`);
  if (!cond) failures++;
}

const P = "__BH11K__";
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
  app.route("/api/monitoring", monitoringRoutes);
  app.route("/api/calendar", calendarRoutes);
  app.route("/api/camera-models", cameraModelsRoutes);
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

const leadRow = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const orderRow = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get()!;
const eventRow = (id: number) => db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, id)).get();
const requestRow = (id: number) => db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, id)).get();
const projRow = (id: number) => db.select().from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, id)).get();
const evBody = (id: number, patch: Record<string, unknown> = {}) => {
  const e = eventRow(id)!;
  return { department: "technical", type: e.type, title: e.title, startAt: e.startAt, endAt: e.endAt, allDay: !!e.allDay, status: e.status, description: e.description, location: e.location, objectId: e.objectId, technicianIds: [], ...patch };
};

/** Osobny handlowiec na blok — limit próśb o projekt na autora (D4-5). */
function sales(tag: string) {
  const u = makeUser(tag, SALES);
  const sp = db.insert(schema.salespeople).values({ firstName: tag, lastName: `${P}${tag}`, userId: u.id }).returning().get();
  return { C: clientFor(u), sp, u };
}
function readyLead(label: string, sp: { id: number }, u: User, extra: Partial<typeof schema.leads.$inferInsert> = {}, contact = true) {
  const lead = db
    .insert(schema.leads)
    .values({
      title: `${P} ${label}`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} ${label} sp. z o.o.`, prospectNip: nip(),
      prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Salon samochodowy", installationType: "new",
      address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 777, salespersonId: sp.id, createdBy: u.id, ...extra,
    } as typeof schema.leads.$inferInsert)
    .returning()
    .get();
  if (contact) db.insert(schema.contacts).values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@x.invalid", createdBy: u.id }).run();
  return lead;
}

// ============================================================================
// K1 — kontakt TEJ szansy na wygranej i w odpowiedzi szansy
// ============================================================================
{
  const c = db.insert(schema.contractors).values({ name: `${P} Stały klient`, nip: nip(), salespersonId: spA.id, phone: "322000000", email: "b@x.invalid" }).returning().get();
  const base = { contractorId: c.id, prospectNip: null, prospectName: null, prospectPhone: null, prospectEmail: null } as Partial<typeof schema.leads.$inferInsert>;
  const l1 = readyLead("K1 budowa 1", spA, uA, base, false);
  const l2 = readyLead("K1 budowa 2", spA, uA, base, false);
  const l3 = readyLead("K1 bez osoby", spA, uA, base, false);
  // Jan: najstarszy i główny kontakt klienta (z pierwszej szansy); Ewa: osoba drugiej szansy.
  const jan = db.insert(schema.contacts).values({ contractorId: c.id, leadId: l1.id, firstName: "Jan", lastName: "Pierwszy", phone: "600100200", email: "jan@x.invalid", isPrimary: true, createdBy: uA.id }).returning().get();
  const ewa = db.insert(schema.contacts).values({ contractorId: c.id, leadId: l2.id, firstName: "Ewa", lastName: "Druga", phone: "600300400", email: "ewa@x.invalid", createdBy: uA.id }).returning().get();

  const pre2 = await A("GET", `/leads/${l2.id}/win-prefill`);
  const v2 = pre2.data?.values ?? {};
  ok("K1a: arkusz wygranej szansy 2 → osoba zlecająca = Ewa (kontakt tej szansy)", pre2.status === 200 && v2.requesterName === "Ewa Druga" && v2.requesterPhone === "600300400", [pre2.status, v2.requesterName, v2.requesterPhone]);
  ok("K1b: kontakt na obiekcie = Ewa", v2.contactPerson === "Ewa Druga" && v2.contactPhone === "600300400", [v2.contactPerson, v2.contactPhone]);
  const w2 = await A("POST", `/leads/${l2.id}/win`, { noOffer: true, serviceStartDate: TODAY, payerInvoiceEmail: "f@x.invalid", monthlyAmount: 300, cameraCount: 2, contractLengthMonths: 12, objectInstallationType: "new" });
  const o2 = w2.data?.orderId ? orderRow(w2.data.orderId) : null;
  ok("K1c: zlecenie z wygranej szansy 2 → zlecający i kontakt Ewa", w2.status === 201 && o2?.requesterName === "Ewa Druga" && o2?.contactPerson === "Ewa Druga" && o2?.contactPhone === "600300400", [w2.status, w2.error, o2?.requesterName, o2?.contactPerson]);
  const g1 = await A("GET", `/leads/${l1.id}`);
  const cs = (g1.data?.contacts ?? []) as { id: number; leadId: number | null; leadTitle: string | null }[];
  ok("K1d: GET szansy 1 → pierwszy kontakt to osoba tej szansy (Jan)", cs[0]?.id === jan.id, cs.map((x) => x.id));
  const ewaRow = cs.find((x) => x.id === ewa.id);
  ok("K1e: kontakt innej szansy nie ma etykiety „tej” szansy", ewaRow != null && ewaRow.leadTitle !== l1.title, ewaRow);
  // Legalna ścieżka: szansa bez własnej osoby → główny (najstarszy) kontakt klienta.
  const pre3 = await A("GET", `/leads/${l3.id}/win-prefill`);
  ok("K1-ok1: szansa bez własnej osoby → główny kontakt klienta (Jan)", pre3.data?.values?.requesterName === "Jan Pierwszy", pre3.data?.values?.requesterName);
  // Legalna ścieżka: kontakt na obiekcie wskazany w szansie nadal ma pierwszeństwo przy „kontakt na obiekcie”.
  const l4 = readyLead("K1 site", spA, uA, { ...base, siteContactId: jan.id }, false);
  db.insert(schema.contacts).values({ contractorId: c.id, leadId: l4.id, firstName: "Iza", lastName: "Czwarta", phone: "600400500", email: "iza@x.invalid", createdBy: uA.id }).run();
  const pre4 = await A("GET", `/leads/${l4.id}/win-prefill`);
  ok("K1-ok2: siteContact = Jan (kontakt na obiekcie), zlecająca = Iza (osoba szansy)", pre4.data?.values?.contactPerson === "Jan Pierwszy" && pre4.data?.values?.requesterName === "Iza Czwarta", [pre4.data?.values?.contactPerson, pre4.data?.values?.requesterName]);
  // K1 (ekipa K2): formularz zlecenia z szansy (order-prefill) — ta sama kolejność co przy wygranej.
  const op2 = await A("GET", `/leads/${l2.id}/order-prefill`);
  const opv = (op2.data?.values ?? op2.data ?? {}) as Record<string, unknown>;
  ok("K1f: order-prefill szansy 2 → osoba zlecająca i kontakt = Ewa (kontakt tej szansy)", op2.status === 200 && opv.requesterName === "Ewa Druga" && opv.requesterPhone === "600300400" && opv.contactPerson === "Ewa Druga", [op2.status, opv.requesterName, opv.requesterPhone, opv.contactPerson]);
  const op3 = await A("GET", `/leads/${l3.id}/order-prefill`);
  const op3v = (op3.data?.values ?? op3.data ?? {}) as Record<string, unknown>;
  ok("K1-ok3: order-prefill szansy bez własnej osoby → główny kontakt klienta (Jan)", op3.status === 200 && op3v.requesterName === "Jan Pierwszy", [op3.status, op3v.requesterName]);
}

// ============================================================================
// K2 — formularz biura dla istniejącego klienta (NIP w kartotece)
// ============================================================================
{
  const c = db.insert(schema.contractors).values({ name: `${P} Istniejący`, nip: nip(), phone: "322000001", email: "i@x.invalid" }).returning().get();
  const before = db.select().from(schema.contractors).where(eq(schema.contractors.nip, c.nip)).all().length;
  const payload = {
    requesterName: "Jan Biuro", requesterPhone: "600200300", requesterEmail: "jan@x.invalid",
    payerName: "Inna nazwa z formularza", payerNip: c.nip, payerInvoiceEmail: "f@x.invalid",
    objectName: `${P} Obiekt K2`, objectAddress: "ul. K 2", objectCity: "Katowice", contactPerson: "Jan Biuro", contactPhone: "600200300",
    isCameraInstallation: false, status: "new", createContractor: true, createObject: true, objectInstallationType: "new",
    serviceStartDate: TODAY, objectServices: [],
  };
  const r = await OFF("POST", "/orders", payload);
  const after = db.select().from(schema.contractors).where(eq(schema.contractors.nip, c.nip)).all().length;
  ok("K2a: zlecenie biura z NIP-em istniejącego kontrahenta → 201 (bez 409 po angielsku)", r.status === 201, [r.status, r.error]);
  ok("K2b: podpięty istniejący kontrahent, bez duplikatu", r.data?.payerContractorId === c.id && r.data?.createdContractor === false && after === before, [r.data?.payerContractorId, c.id, r.data?.createdContractor, before, after]);
  ok("K2c: nazwa płatnika z kartoteki", r.data?.payerName === c.name, r.data?.payerName);
  // Legalna ścieżka: nowy NIP → nowy kontrahent.
  const n2 = nip();
  const r2 = await OFF("POST", "/orders", { ...payload, payerNip: n2, payerName: `${P} Nowy K2`, objectName: `${P} Obiekt K2b` });
  ok("K2-ok1: nowy NIP → nowy kontrahent", r2.status === 201 && r2.data?.createdContractor === true, [r2.status, r2.error, r2.data?.createdContractor]);
  // Legalna ścieżka: „Użyj tego” (payerContractorId) jak dotąd.
  const r3 = await OFF("POST", "/orders", { ...payload, createContractor: false, payerContractorId: c.id, objectName: `${P} Obiekt K2c` });
  ok("K2-ok2: payerContractorId → 201, ten sam kontrahent", r3.status === 201 && r3.data?.payerContractorId === c.id, [r3.status, r3.error]);
  // Formularz publiczny: dalej 409 (trasa publiczna sama wybiera istniejącego), ale po polsku i z kodem.
  const pub = await createOrderFromInput({ ...(payload as unknown as OrderInput), objectName: `${P} Obiekt K2pub` }, { source: "public" });
  ok("K2d: ścieżka publiczna z istniejącym NIP-em → 409 po polsku z kodem", !pub.ok && pub.status === 409 && pub.code === "CONTRACTOR_NIP_EXISTS" && /kartotece/.test(pub.error), pub);
}

// ============================================================================
// K3 — lekki odczyt wersji projektu
// ============================================================================
{
  const proj = await T("POST", "/monitoring", { name: `${P} K3` });
  const id = proj.data?.id as number;
  const full = await T("GET", `/monitoring/${id}`);
  const v0 = await T("GET", `/monitoring/${id}/version`);
  ok("K3a: GET /version → dataVersion jak w GET projektu, bez stanu", v0.status === 200 && v0.data?.dataVersion === full.data?.dataVersion && v0.data?.data === undefined, v0);
  const put = await T("PUT", `/monitoring/${id}/data?base=${v0.data?.dataVersion}`, { cameras: [{ id: "c1", lat: 50, lng: 19, type: "bullet" }] });
  const v1 = await T("GET", `/monitoring/${id}/version`);
  ok("K3b: po zapisie treści wersja się zmienia i = odpowiedź PUT", put.status === 200 && v1.data?.dataVersion === put.dataVersion && v1.data?.dataVersion !== v0.data?.dataVersion, [put.status, put.dataVersion, v1.data]);
  const view = await T("PUT", `/monitoring/${id}/data?base=${v1.data?.dataVersion}`, { cameras: [{ id: "c1", lat: 50, lng: 19, type: "bullet" }], center: [51, 20], zoom: 17 });
  const v2 = await T("GET", `/monitoring/${id}/version`);
  ok("K3c: sam widok nie zmienia wersji (D1 nietknięte)", view.status === 200 && v2.data?.dataVersion === v1.data?.dataVersion, [view, v2.data]);
  const foreign = await A("GET", `/monitoring/${id}/version`);
  ok("K3d: handlowiec bez dostępu do projektu → 404", foreign.status === 404, foreign.status);
}

// ============================================================================
// K4 — pusty projekt nie zamyka prośby; „Gotowe” jawnie
// ============================================================================
{
  const S = sales("K4");
  const l = readyLead("K4", S.sp, S.u);
  const rq = await S.C("POST", `/leads/${l.id}/project-request`, {});
  const rid = rq.data?.request?.id as number;
  const ev = requestRow(rid)!.eventId!;
  const made = await T("POST", `/monitoring/lead-requests/${rid}/project`, { keepOpen: true });
  const pid = made.data?.project?.id as number;
  ok("K4a: założenie projektu (keepOpen) → prośba pending z projektem, zadanie otwarte", made.status === 201 && requestRow(rid)?.status === "pending" && requestRow(rid)?.projectId === pid && eventRow(ev)?.status !== "done", [made.status, made.error, requestRow(rid)?.status, eventRow(ev)?.status]);
  const card = await S.C("GET", `/leads/${l.id}/projects`);
  ok("K4b: karta szansy po odczycie: prośba nadal pending (handlowiec nie widzi „przygotował”)", card.data?.request?.status === "pending" && eventRow(ev)?.status !== "done", [card.data?.request?.status, eventRow(ev)?.status]);
  const again = await T("POST", `/monitoring/lead-requests/${rid}/project`, { keepOpen: true });
  ok("K4c: drugie „Załóż projekt” → ten sam projekt (bez drugiego)", again.status === 200 && again.data?.project?.id === pid, [again.status, again.data?.project?.id]);
  const loose = db.insert(schema.monitoringProjects).values({ name: `${P} luźny K4`, address: "", data: "{}", createdBy: uT.id }).returning().get();
  const other = await T("POST", `/monitoring/lead-requests/${rid}/project`, { projectId: loose.id, keepOpen: true });
  ok("K4d: podpięcie innego projektu do prośby z projektem → 409 REQUEST_HAS_PROJECT", other.status === 409 && other.code === "REQUEST_HAS_PROJECT" && projRow(loose.id)?.leadId == null, other);
  const empty = await T("POST", `/monitoring/lead-requests/${rid}/done`, {});
  ok("K4e: „Gotowe” na pustym projekcie → 409 PROJECT_EMPTY, prośba pending", empty.status === 409 && empty.code === "PROJECT_EMPTY" && requestRow(rid)?.status === "pending", empty);
  const v = await T("GET", `/monitoring/${pid}/version`);
  await T("PUT", `/monitoring/${pid}/data?base=${v.data?.dataVersion}`, { cameras: [{ id: "a", lat: 50.26, lng: 19.02, type: "bullet" }, { id: "b", lat: 50.261, lng: 19.021, type: "dome" }] });
  const sales0 = await S.C("POST", `/monitoring/lead-requests/${rid}/done`, {});
  ok("K4f: handlowiec nie oznacza „Gotowe” (trasa technika) → 403", sales0.status === 403, sales0.status);
  const done = await T("POST", `/monitoring/lead-requests/${rid}/done`, {});
  ok("K4g: „Gotowe” z treścią → 200, prośba done, zadanie done", done.status === 200 && requestRow(rid)?.status === "done" && requestRow(rid)?.doneBy === uT.id && eventRow(ev)?.status === "done", [done.status, done.error, requestRow(rid)?.status, eventRow(ev)?.status]);
  const card2 = await S.C("GET", `/leads/${l.id}/projects`);
  ok("K4h: handlowiec widzi gotowy projekt z 2 kamerami", card2.data?.request?.status === "done" && card2.data?.projects?.find((p: { id: number }) => p.id === pid)?.cameras === 2, card2.data?.projects);

  // Pusty projekt świadomie przekazany (force).
  const S2 = sales("K4b");
  const l2 = readyLead("K4 force", S2.sp, S2.u);
  const rq2 = await S2.C("POST", `/leads/${l2.id}/project-request`, {});
  const rid2 = rq2.data?.request?.id as number;
  await T("POST", `/monitoring/lead-requests/${rid2}/project`, { keepOpen: true });
  const forced = await T("POST", `/monitoring/lead-requests/${rid2}/done`, { force: true });
  ok("K4i: „Gotowe” z force na pustym → 200 done", forced.status === 200 && requestRow(rid2)?.status === "done", forced);
  const twice = await T("POST", `/monitoring/lead-requests/${rid2}/done`, {});
  ok("K4j: ponowne „Gotowe” → 200 (idempotentnie)", twice.status === 200, twice);

  // Technik zamyka zadanie w kalendarzu → prośba z projektem staje się done.
  const S3 = sales("K4c");
  const l3 = readyLead("K4 kalendarz", S3.sp, S3.u);
  const rq3 = await S3.C("POST", `/leads/${l3.id}/project-request`, {});
  const rid3 = rq3.data?.request?.id as number;
  const ev3 = requestRow(rid3)!.eventId!;
  await T("POST", `/monitoring/lead-requests/${rid3}/project`, { keepOpen: true });
  const pe = await T("PUT", `/calendar/events/${ev3}`, evBody(ev3, { status: "done" }));
  const card3 = await S3.C("GET", `/leads/${l3.id}/projects`);
  ok("K4k: zadanie oznaczone „zrobione” w kalendarzu → prośba z projektem done", pe.status === 200 && card3.data?.request?.status === "done", [pe.status, pe.error, card3.data?.request?.status]);

  // „Gotowe” bez projektu → 409.
  const S4 = sales("K4d");
  const l4 = readyLead("K4 bez projektu", S4.sp, S4.u);
  const rq4 = await S4.C("POST", `/leads/${l4.id}/project-request`, {});
  const np = await T("POST", `/monitoring/lead-requests/${rq4.data?.request?.id}/done`, {});
  ok("K4l: „Gotowe” bez projektu → 409 REQUEST_NO_PROJECT", np.status === 409 && np.code === "REQUEST_NO_PROJECT", np);

  // K2 (odwrócenie domyślnego): bez `keepOpen` też NIE zamyka — prośba pending, zadanie otwarte (flaga ignorowana).
  const S5 = sales("K4e");
  const l5 = readyLead("K4 domyślnie", S5.sp, S5.u);
  const rq5 = await S5.C("POST", `/leads/${l5.id}/project-request`, {});
  const rid5 = rq5.data?.request?.id as number;
  const lg = await T("POST", `/monitoring/lead-requests/${rid5}/project`, {});
  ok("K4m: bez keepOpen → 201, prośba pending z projektem, zadanie otwarte (domyślnie nie zamyka)", lg.status === 201 && lg.data?.request?.status === "pending" && lg.data?.request?.projectId === lg.data?.project?.id && eventRow(requestRow(rid5)!.eventId!)?.status !== "done", [lg.status, lg.data?.request, eventRow(requestRow(rid5)!.eventId!)?.status]);
  const card5 = await S5.C("GET", `/leads/${l5.id}/projects`);
  ok("K4n: karta handlowca po samym założeniu → prośba pending („w przygotowaniu”)", card5.data?.request?.status === "pending", card5.data?.request);
  const lgFalse = await T("POST", `/monitoring/lead-requests/${rid5}/project`, { keepOpen: false });
  ok("K4o: keepOpen:false ignorowane — ten sam projekt, prośba nadal pending", lgFalse.status === 200 && requestRow(rid5)?.status === "pending", [lgFalse.status, requestRow(rid5)?.status]);
}

// ============================================================================
// K5 — odmiana „kamera / kamery / kamer”
// ============================================================================
{
  const f = (leadProjectsLib as unknown as { camerasPl?: (n: number) => string }).camerasPl;
  ok("K5a: helper camerasPl istnieje", typeof f === "function");
  if (f) {
    const got = [0, 1, 2, 4, 5, 12, 22, 25, 104].map(f);
    ok("K5b: 0 kamer, 1 kamera, 2/4/22/104 kamery, 5/12/25 kamer", JSON.stringify(got) === JSON.stringify(["0 kamer", "1 kamera", "2 kamery", "4 kamery", "5 kamer", "12 kamer", "22 kamery", "25 kamer", "104 kamery"]), got);
  }
}

// ============================================================================
// K6 — biblioteka szablonów kamer: odczyt dla `technical/projekty` (designer technika)
// ============================================================================
{
  const cm = await T("GET", "/camera-models");
  ok("K6a: konto z samym technical/projekty → GET /camera-models 200", cm.status === 200 && Array.isArray(cm.data), [cm.status, cm.error]);
  const cmPost = await T("POST", "/camera-models", { name: `${P} szablon`, type: "bullet" });
  ok("K6b: zapis szablonu bez technical/szablony → 403", cmPost.status === 403, cmPost.status);
  const uNone = makeUser("NONE", { "technical/kalendarz": "edit" });
  const cmNone = await clientFor(uNone)("GET", "/camera-models");
  ok("K6c: konto bez projektów/szablonów/leadów → 403", cmNone.status === 403, cmNone.status);
}

// ============================================================================
// K11 — jednolity format updatedAt projektu (ISO)
// ============================================================================
{
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  const p = await T("POST", "/monitoring", { name: `${P} K11` });
  ok("K11a: nowy projekt → updatedAt/createdAt w ISO", iso.test(p.data?.updatedAt ?? "") && iso.test(p.data?.createdAt ?? ""), [p.data?.updatedAt, p.data?.createdAt]);
  const old = db.insert(schema.monitoringProjects).values({ name: `${P} K11 stary`, address: "", data: "{}", createdBy: uT.id, createdAt: "2026-11-26 20:21:20", updatedAt: "2026-11-26 20:21:20" }).returning().get();
  const g = await T("GET", `/monitoring/${old.id}`);
  ok("K11b: stary wiersz (format sqlite) → GET zwraca ISO z Z", g.data?.updatedAt === "2026-11-26T20:21:20Z", g.data?.updatedAt);
  const v = await T("GET", `/monitoring/${old.id}/version`);
  const put = await T("PUT", `/monitoring/${old.id}/data?base=${v.data?.dataVersion}`, { cameras: [{ id: "x", lat: 50, lng: 19, type: "bullet" }] });
  ok("K11c: PUT danych → ISO, jak wcześniej", iso.test(put.updatedAt ?? ""), put.updatedAt);
}

console.log(failures ? `\n${failures} FAIL` : "\nwszystko OK");
process.exit(failures ? 1 : 0);
