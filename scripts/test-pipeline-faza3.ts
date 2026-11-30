/**
 * Pipeline leadów — Faza 3, agent P3 (docs/PIPELINE-FAZA-3-KONTRAKT.md, „API (ustalone przez P3)”):
 * projekt CCTV z karty szansy, dostęp wierszowy do designera, prośba o projekt, oferta z projektu,
 * prefill wygranej. Trasy Hono przez `app.request` z PRAWDZIWYM `tabPermissionGuard`:
 *   1. projekt z karty szansy (bramka „wizja”, warianty, A vs B, konto tylko do odczytu),
 *   2. KAŻDA trasa designera: handlowiec A na projekcie swojej szansy / szansy B / projekcie bez szansy
 *      / szansy w koszu (odczyt i zapis), warianty id nie-cyfrowe, trasy bez id projektu,
 *   3. konta bez kluczy, sam pulpit, technik (view/edit), konto mieszane, szablony kamer,
 *   4. prośba o projekt → kalendarz techniczny → technik zakłada/podpina projekt,
 *   5. oferta z projektu (bez pakietu, z pakietem bez ceny, z pakietem z ceną), from-monitoring,
 *   6. win-prefill: liczba kamer z projektu (źródło `project`).
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-pipeline-faza3.ts
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import offersRoutes from "../src/routes/offers.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import cameraModelsRoutes from "../src/routes/camera-models.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { cancelDwgJob } from "../src/services/dwg-import.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 900)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__PF3_TEST__";

function cleanup(): void {
  const leadIds = db.select({ id: schema.leads.id }).from(schema.leads).where(like(schema.leads.title, `%${PREFIX}%`)).all().map((r) => r.id);
  const projIds = db
    .select({ id: schema.monitoringProjects.id })
    .from(schema.monitoringProjects)
    .where(
      leadIds.length
        ? or(like(schema.monitoringProjects.name, `%${PREFIX}%`), inArray(schema.monitoringProjects.leadId, leadIds))
        : like(schema.monitoringProjects.name, `%${PREFIX}%`)
    )
    .all()
    .map((r) => r.id);
  const offerConds = [like(schema.offers.site, `%${PREFIX}%`), like(schema.offers.notes, `%${PREFIX}%`)];
  if (leadIds.length) offerConds.push(inArray(schema.offers.leadId, leadIds));
  if (projIds.length) offerConds.push(inArray(schema.offers.monitoringProjectId, projIds));
  const offerIds = db.select({ id: schema.offers.id }).from(schema.offers).where(or(...offerConds)).all().map((r) => r.id);
  if (offerIds.length) {
    db.delete(schema.offerTextBlocks).where(inArray(schema.offerTextBlocks.offerId, offerIds)).run();
    db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offerIds)).run();
    db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offerIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "offer"), inArray(schema.activityLog.entityId, offerIds))).run();
    db.delete(schema.offers).where(inArray(schema.offers.id, offerIds)).run();
  }
  const pkgIds = db.select({ id: schema.offerPackages.id }).from(schema.offerPackages).where(like(schema.offerPackages.name, `${PREFIX}%`)).all().map((r) => r.id);
  if (pkgIds.length) {
    db.delete(schema.offerPackageItems).where(inArray(schema.offerPackageItems.packageId, pkgIds)).run();
    db.delete(schema.offerPackages).where(inArray(schema.offerPackages.id, pkgIds)).run();
  }
  if (leadIds.length) {
    const evIds = db
      .select({ id: schema.leadProjectRequests.eventId })
      .from(schema.leadProjectRequests)
      .where(inArray(schema.leadProjectRequests.leadId, leadIds))
      .all()
      .map((r) => r.id)
      .filter((x): x is number => x != null);
    db.delete(schema.leadProjectRequests).where(inArray(schema.leadProjectRequests.leadId, leadIds)).run();
    if (evIds.length) {
      db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "calendar_event"), inArray(schema.activityLog.entityId, evIds))).run();
      db.delete(schema.calendarEvents).where(inArray(schema.calendarEvents.id, evIds)).run();
    }
  }
  if (projIds.length) db.delete(schema.monitoringProjects).where(inArray(schema.monitoringProjects.id, projIds)).run();
  if (leadIds.length) {
    db.delete(schema.contacts).where(inArray(schema.contacts.leadId, leadIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "lead"), inArray(schema.activityLog.entityId, leadIds))).run();
    db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
  }
  const objIds = db.select({ id: schema.objects.id }).from(schema.objects).where(like(schema.objects.name, `${PREFIX}%`)).all().map((r) => r.id);
  if (objIds.length) {
    db.delete(schema.activityLog).where(inArray(schema.activityLog.objectId, objIds)).run();
    db.delete(schema.objects).where(inArray(schema.objects.id, objIds)).run();
  }
  db.delete(schema.contractors).where(like(schema.contractors.name, `${PREFIX}%`)).run();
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

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; missing?: string[]; missingItems?: any[]; raw?: string };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadProjectsRoutes);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/offers", offersRoutes);
  app.route("/api/monitoring", monitoringRoutes);
  app.route("/api/camera-models", cameraModelsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const init: RequestInit = { method };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { "Content-Type": "application/json" };
    }
    const res = await app.request(`/api${path}`, init);
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, ...(json ?? {}), raw: json ? undefined : text.slice(0, 200) } as Res;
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
const userV = makeUser("viewer", { "handlowy/leady": "view", "handlowy/wszystkie": "view" });
const userNO = makeUser("nokeys", { objects: "edit", contractors: "edit" });
const userPUL = makeUser("pulpit", { "handlowy/pulpit": "edit" });
const userT = makeUser("tech", { "technical/projekty": "edit", "technical/kalendarz": "edit" });
const userTV = makeUser("techview", { "technical/projekty": "view" });
const userTOFF = makeUser("techoff", { "technical/oferty": "edit", "technical/projekty": "view" });
const userMIX = makeUser("mixed", { "technical/projekty": "view", "handlowy/leady": "edit" });
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${PREFIX}A`, userId: userA.id }).returning().get();
const spB = db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${PREFIX}B`, userId: userB.id }).returning().get();

const A = clientFor(userA);
const B = clientFor(userB);
const V = clientFor(userV);
const NO = clientFor(userNO);
const PUL = clientFor(userPUL);
const T = clientFor(userT);
const TV = clientFor(userTV);
const TOFF = clientFor(userTOFF);
const MIX = clientFor(userMIX);

/** Szansa z kompletem „wizji” (prospekt, osoba kontaktowa, usługa, nowy obiekt z adresem i pinezką). */
function readyLead(label: string, sp: { id: number }, owner: User, extra: Partial<typeof schema.leads.$inferInsert> = {}) {
  const lead = db
    .insert(schema.leads)
    .values({
      title: `${PREFIX} ${label}`,
      stage: "wizja",
      kind: "nowy_obiekt",
      prospectName: `${PREFIX} ${label} sp. z o.o.`,
      prospectNip: freshNip(),
      prospectPhone: "600100200",
      prospectEmail: "klient@example.invalid",
      services: ["kamery"],
      objectKind: "Salon samochodowy",
      installationType: "new",
      address: "ul. Testowa 1",
      city: "Katowice",
      lat: 50.26,
      lng: 19.02,
      estimatedMonthly: 777,
      salespersonId: sp.id,
      createdBy: owner.id,
      ...extra,
    })
    .returning()
    .get();
  db.insert(schema.contacts)
    .values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@example.invalid", createdBy: owner.id })
    .run();
  return lead;
}
const leadRowOf = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const projRow = (id: number) => db.select().from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, id)).get();

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(8)]);
const pngUrl = `data:image/png;base64,${PNG.toString("base64")}`;
const webpUrl = `data:image/webp;base64,${WEBP.toString("base64")}`;
const geom = { swLat: 52.2, swLng: 21.0, neLat: 52.21, neLng: 21.02 };
const PLAN_DATA = JSON.stringify({
  center: [50.26, 19.02],
  zoom: 18,
  slack: 10,
  cameras: [
    { id: "c1", type: "bullet", lat: 50.1, lng: 19.1 },
    { id: "c2", type: "bullet", lat: 50.1, lng: 19.1 },
    { id: "c3", type: "bullet", lat: 50.2, lng: 19.2 },
    { id: "c4", type: "dome", lat: 50.3, lng: 19.3 },
  ],
  // R5: kształt jak z designera (odcinki z `pts`, punkty z pozycją) — serwer normalizuje stan (K4-1)
  // i odrzuca odcinki bez geometrii / punkty bez współrzędnych.
  cables: [
    { id: "k1", len: 100, pts: [[50.1, 19.1], [50.101, 19.1]] },
    { id: "k2", len: 50, pts: [[50.2, 19.2], [50.2005, 19.2]] },
  ],
  points: [
    { id: "p1", type: "nvr", lat: 50.1, lng: 19.1 },
    { id: "p2", type: "szlaban", lat: 50.2, lng: 19.2 },
  ],
});

let dwgJobs: string[] = [];

try {
  const leadA = readyLead("Szansa A", spA, userA);
  const leadB = readyLead("Szansa B", spB, userB);
  const leadA2 = readyLead("Szansa A niekompletna", spA, userA, { address: null, lat: null, lng: null, mapsUrl: null });
  const leadAdel = readyLead("Szansa A w koszu", spA, userA);
  const leadLost = readyLead("Szansa A przegrana", spA, userA, { stage: "przegrany", lostReason: "cena" as never, lostAt: "2026-11-01" });

  // =========================================================================
  // 1. Projekt z karty szansy
  // =========================================================================
  const p1 = await A("POST", `/leads/${leadA.id}/project`, {});
  ok("1a: A zakłada projekt swojej szansy → 201", p1.status === 201, p1);
  const PA = p1.data?.project?.id as number;
  const pa = projRow(PA)!;
  ok("1b: projekt ma lead_id, created_by, nazwę i adres z szansy", pa.leadId === leadA.id && pa.createdBy === userA.id && pa.name === leadA.title && pa.address === "ul. Testowa 1, Katowice", pa);
  ok("1c: stan designera z pinezką szansy (center + objPin)", (() => { const d = JSON.parse(pa.data); return d.center?.[0] === 50.26 && d.objPin?.lng === 19.02; })(), pa.data);
  const p1b = await A("POST", `/leads/${leadA.id}/project`, {});
  ok("1d: drugi projekt tej szansy = wariant 2", p1b.status === 201 && /— wariant 2$/.test(p1b.data.project.name), p1b.data?.project?.name);
  const PA2 = p1b.data.project.id as number;
  const np = await A("POST", `/leads/${leadA2.id}/project`, {});
  ok("1e: szansa bez adresu/pinezki → 400 PROJECT_NOT_READY z listą braków", np.status === 400 && np.code === "PROJECT_NOT_READY" && (np.missing ?? []).includes("objectPin"), np);
  const lost = await A("POST", `/leads/${leadLost.id}/project`, {});
  ok("1f: szansa przegrana → 400 LEAD_CLOSED", lost.status === 400 && lost.code === "LEAD_CLOSED", lost);
  const bx = await B("POST", `/leads/${leadA.id}/project`, {});
  ok("1g: B na szansie A → 404", bx.status === 404, bx);
  const bg = await B("GET", `/leads/${leadA.id}/projects`);
  ok("1h: B: GET projekty szansy A → 404", bg.status === 404, bg);
  const vp = await V("POST", `/leads/${leadA.id}/project`, {});
  ok("1i: konto Leady: view → POST 403", vp.status === 403, vp);
  const nop = await NO("GET", `/leads/${leadA.id}/projects`);
  ok("1j: konto bez kluczy handlowych → GET /leads/:id/projects 403", nop.status === 403, nop);
  for (const v of [`${leadA.id}.0`, `0x${leadA.id.toString(16)}`, `+${leadA.id}`, `${leadA.id}e0`]) {
    const r = await A("GET", `/leads/${v}/projects`);
    ok(`1k: GET /leads/${v}/projects → 404`, r.status === 404, r.status);
  }
  const pb = await B("POST", `/leads/${leadB.id}/project`, {});
  const PB = pb.data?.project?.id as number;
  ok("1l: B zakłada projekt swojej szansy", pb.status === 201 && !!PB, pb);
  const pdel = await A("POST", `/leads/${leadAdel.id}/project`, {});
  const PDEL = pdel.data?.project?.id as number;
  db.update(schema.leads).set({ deletedAt: "2026-11-20 10:00:00" }).where(eq(schema.leads.id, leadAdel.id)).run();
  const tp = await T("POST", "/monitoring", { name: `${PREFIX} projekt technika`, leadId: leadA.id });
  const PT = tp.data?.id as number;
  ok("1m: technik zakłada projekt bez szansy (leadId z ciała ignorowany)", tp.status === 201 && projRow(PT)?.leadId === null && projRow(PT)?.createdBy === userT.id, tp);

  // =========================================================================
  // 2. Designer — każda trasa, A na projektach: swoim (PA), B (PB), bez szansy (PT), szansy w koszu (PDEL)
  // =========================================================================
  db.update(schema.monitoringProjects).set({ data: PLAN_DATA }).where(eq(schema.monitoringProjects.id, PA)).run();
  // Wiersze podrzędne na każdym projekcie — przez technika (tryb pełny).
  const child: Record<number, { photo: number; overlay: number; snap: number }> = {};
  for (const pid of [PA, PB, PT, PDEL]) {
    const ph = await T("POST", `/monitoring/${pid}/photos`, { data: pngUrl, caption: "x" });
    const ov = await T("POST", `/monitoring/${pid}/overlays`, { name: "plan", data: webpUrl, ...geom });
    const sn = await T("POST", `/monitoring/${pid}/snapshots`, { name: "v1", data: { cameras: [] } });
    ok(`2-prep: technik dodaje zdjęcie/plan/wersję do #${pid}`, ph.status === 201 && ov.status === 201 && sn.status === 201, [ph.status, ov.status, sn.status, ph.error, ov.error, sn.error]);
    child[pid] = { photo: ph.data?.id, overlay: ov.data?.id, snap: sn.data?.id };
  }
  const dwgForm = () => {
    const f = new FormData();
    f.append("file", new File([Buffer.from("AC1032 test")], "plan.dwg"));
    return f;
  };

  type Route = { name: string; method: string; path: (pid: number) => string; body?: () => unknown; write: boolean; okStatus: number[] };
  const routes: Route[] = [
    { name: "GET /:id", method: "GET", path: (p) => `/monitoring/${p}`, write: false, okStatus: [200] },
    { name: "GET /:id/offer", method: "GET", path: (p) => `/monitoring/${p}/offer`, write: false, okStatus: [200] },
    { name: "GET /:id/thumbnail", method: "GET", path: (p) => `/monitoring/${p}/thumbnail`, write: false, okStatus: [200] },
    { name: "GET /:id/photos", method: "GET", path: (p) => `/monitoring/${p}/photos`, write: false, okStatus: [200] },
    { name: "GET /:id/overlays", method: "GET", path: (p) => `/monitoring/${p}/overlays`, write: false, okStatus: [200] },
    { name: "GET /:id/snapshots", method: "GET", path: (p) => `/monitoring/${p}/snapshots`, write: false, okStatus: [200] },
    { name: "GET /snapshots/:sid", method: "GET", path: (p) => `/monitoring/snapshots/${child[p].snap}`, write: false, okStatus: [200] },
    { name: "PUT /:id", method: "PUT", path: (p) => `/monitoring/${p}`, body: () => ({ notes: "zmiana A" }), write: true, okStatus: [200] },
    { name: "PUT /:id/data", method: "PUT", path: (p) => `/monitoring/${p}/data`, body: () => JSON.parse(PLAN_DATA), write: true, okStatus: [200] },
    { name: "POST /:id/photos", method: "POST", path: (p) => `/monitoring/${p}/photos`, body: () => ({ data: pngUrl }), write: true, okStatus: [201] },
    { name: "PUT /photos/:pid", method: "PUT", path: (p) => `/monitoring/photos/${child[p].photo}`, body: () => ({ caption: "zmiana A" }), write: true, okStatus: [200] },
    { name: "POST /:id/overlays", method: "POST", path: (p) => `/monitoring/${p}/overlays`, body: () => ({ data: webpUrl, ...geom }), write: true, okStatus: [201] },
    { name: "PUT /overlays/:oid", method: "PUT", path: (p) => `/monitoring/overlays/${child[p].overlay}`, body: () => ({ name: "zmiana A" }), write: true, okStatus: [200] },
    { name: "POST /:id/snapshots", method: "POST", path: (p) => `/monitoring/${p}/snapshots`, body: () => ({ name: "A", data: "{}" }), write: true, okStatus: [201] },
    { name: "PUT /snapshots/:sid", method: "PUT", path: (p) => `/monitoring/snapshots/${child[p].snap}`, body: () => ({ name: "zmiana A" }), write: true, okStatus: [200] },
    { name: "POST /:id/dwg-import", method: "POST", path: (p) => `/monitoring/${p}/dwg-import`, body: dwgForm, write: true, okStatus: [201] },
  ];

  for (const r of routes) {
    const own = await A(r.method, r.path(PA), r.body?.());
    ok(`2a: A ${r.name} na projekcie swojej szansy → ${r.okStatus.join("/")}`, r.okStatus.includes(own.status), own);
    if (r.name === "POST /:id/dwg-import" && own.data?.jobId) dwgJobs.push(own.data.jobId);
    for (const [label, pid] of [["szansy B", PB], ["bez szansy", PT], ["szansy w koszu", PDEL]] as const) {
      const res = await A(r.method, r.path(pid), r.body?.());
      ok(`2b: A ${r.name} na projekcie ${label} → 404`, res.status === 404, res.status);
    }
    // Konto tylko do odczytu (Leady: view + wszystkie) czyta, nie zapisuje.
    const v = await V(r.method, r.path(PA), r.body?.());
    ok(`2c: V (Leady: view) ${r.name} → ${r.write ? "403" : "200"}`, r.write ? v.status === 403 : r.okStatus.includes(v.status), v.status);
    if (r.name === "POST /:id/dwg-import" && v.data?.jobId) dwgJobs.push(v.data.jobId);
  }
  // Zapisy na cudzych wierszach nic nie zmieniły.
  ok("2d: projekt B nietknięty (notatki, stan)", projRow(PB)?.notes === "" && projRow(PB)?.data !== PLAN_DATA, projRow(PB));
  ok("2e: zdjęcie/plan/wersja B nietknięte",
    db.select().from(schema.monitoringPhotos).where(eq(schema.monitoringPhotos.id, child[PB].photo)).get()?.caption === "x" &&
      db.select().from(schema.monitoringOverlays).where(eq(schema.monitoringOverlays.id, child[PB].overlay)).get()?.name === "plan" &&
      db.select().from(schema.monitoringSnapshots).where(eq(schema.monitoringSnapshots.id, child[PB].snap)).get()?.name === "v1");

  // Zadania DWG: technik zakłada import na projekcie B, A go nie widzi ani nie anuluje.
  const tj = await T("POST", `/monitoring/${PB}/dwg-import`, dwgForm());
  ok("2f: technik: POST dwg-import → 201", tj.status === 201 && !!tj.data?.jobId, tj);
  const jobB = tj.data?.jobId as string;
  if (jobB) dwgJobs.push(jobB);
  for (const [m, suf] of [["GET", ""], ["GET", "/image"], ["DELETE", ""]] as const) {
    const r = await A(m, `/monitoring/dwg-import/${jobB}${suf}`);
    ok(`2g: A ${m} /dwg-import/<zadanie B>${suf} → 404`, r.status === 404, r.status);
  }
  const tjGet = await T("GET", `/monitoring/dwg-import/${jobB}`);
  ok("2h: technik widzi swoje zadanie DWG (zadanie wciąż istnieje po próbie A)", tjGet.status === 200, tjGet);
  const ownJob = dwgJobs[0];
  if (ownJob) {
    const r = await A("GET", `/monitoring/dwg-import/${ownJob}`);
    ok("2i: A GET zadanie DWG swojego projektu → 200", r.status === 200, r);
    const d = await A("DELETE", `/monitoring/dwg-import/${ownJob}`);
    ok("2j: A DELETE zadanie DWG swojego projektu → 200", d.status === 200, d);
  }

  // Usuwanie podrzędnych i projektu: cudze → 404, swoje → 200.
  for (const [name, path] of [
    ["DELETE /photos/:pid", (p: number) => `/monitoring/photos/${child[p].photo}`],
    ["DELETE /overlays/:oid", (p: number) => `/monitoring/overlays/${child[p].overlay}`],
    ["DELETE /snapshots/:sid", (p: number) => `/monitoring/snapshots/${child[p].snap}`],
    ["DELETE /:id", (p: number) => `/monitoring/${p}`],
  ] as const) {
    for (const pid of [PB, PT, PDEL]) {
      const r = await A("DELETE", path(pid));
      ok(`2k: A ${name} na cudzym projekcie #${pid} → 404`, r.status === 404, r.status);
    }
    const v = await V("DELETE", path(PA));
    ok(`2l: V ${name} → 403`, v.status === 403, v.status);
  }
  ok("2m: projekty B / technika / kosza nadal istnieją", !!projRow(PB) && !!projRow(PT) && !!projRow(PDEL));
  ok("2n: zdjęcie B nadal istnieje", !!db.select().from(schema.monitoringPhotos).where(eq(schema.monitoringPhotos.id, child[PB].photo)).get());
  const delOwnPhoto = await A("DELETE", `/monitoring/photos/${child[PA].photo}`);
  ok("2o: A usuwa zdjęcie swojego projektu → 200", delOwnPhoto.status === 200, delOwnPhoto);
  const delOwn = await A("DELETE", `/monitoring/${PA2}`);
  ok("2p: A usuwa swój projekt (wariant 2) → 200", delOwn.status === 200 && !projRow(PA2), delOwn);

  // Warianty id nie-cyfrowe — każda trasa z id (także na WŁASNYM projekcie) → 404, także dla technika.
  const variants = (id: number) => [`${id}.0`, `0x${id.toString(16)}`, `${id}e0`, `+${id}`, `%20${id}`, `${id}%20`, `${id};a`, `-${id}`, `${id}a`];
  const varRoutes: [string, (s: string) => string][] = [
    ["GET", (s) => `/monitoring/${s}`],
    ["PUT", (s) => `/monitoring/${s}`],
    ["PUT", (s) => `/monitoring/${s}/data`],
    ["GET", (s) => `/monitoring/${s}/photos`],
    ["POST", (s) => `/monitoring/${s}/overlays`],
    ["GET", (s) => `/monitoring/${s}/offer`],
    ["DELETE", (s) => `/monitoring/${s}`],
    ["GET", (s) => `/monitoring/snapshots/${s}`],
    ["PUT", (s) => `/monitoring/photos/${s}`],
    ["DELETE", (s) => `/monitoring/overlays/${s}`],
  ];
  let variantBad: string[] = [];
  for (const [who, cl, pid] of [["A→B", A, PB], ["A→A", A, PA], ["T→B", T, PB]] as const) {
    for (const v of variants(pid)) {
      for (const [m, path] of varRoutes) {
        const r = await cl(m, path(v), m === "GET" || m === "DELETE" ? undefined : { name: "x", data: webpUrl, ...geom });
        if (r.status !== 404) variantBad.push(`${who} ${m} ${path(v)} → ${r.status}`);
      }
    }
  }
  ok("2q: warianty id (.0, 0x, e0, +, %20, ;a, -, a) na każdej trasie → 404", variantBad.length === 0, variantBad.slice(0, 10));
  ok("2r: projekt B po wariantach nietknięty", !!projRow(PB) && projRow(PB)?.notes === "", projRow(PB)?.notes);

  // Trasy bez id projektu.
  const listA = await A("GET", "/monitoring");
  const idsA = (listA.data ?? []).map((p: { id: number }) => p.id);
  ok("2s: A: GET /monitoring = tylko projekty jego szans", listA.status === 200 && idsA.includes(PA) && !idsA.includes(PB) && !idsA.includes(PT) && !idsA.includes(PDEL), idsA);
  ok("2t: lista niesie leadId", (listA.data ?? []).find((p: { id: number }) => p.id === PA)?.leadId === leadA.id);
  const pick = await A("GET", "/monitoring/pick/objects?q=a");
  ok("2u: A: /monitoring/pick/objects → 403", pick.status === 403, pick.status);
  const create = await A("POST", "/monitoring", { name: `${PREFIX} ręczny` });
  ok("2v: A: POST /monitoring → 403", create.status === 403, create.status);
  const lr = await A("GET", "/monitoring/lead-requests");
  ok("2w: A: /monitoring/lead-requests → 403", lr.status === 403, lr.status);
  // by-object: projekt B podpięty pod obiekt — A nie widzi go w zestawieniu obiektu.
  const kontr = db.insert(schema.contractors).values({ name: `${PREFIX} Kontrahent`, nip: freshNip() }).returning().get();
  const obj = db.insert(schema.objects).values({ contractorId: kontr.id, name: `${PREFIX} Obiekt`, type: "monitoring", installationType: "new" }).returning().get();
  db.update(schema.monitoringProjects).set({ objectId: obj.id }).where(inArray(schema.monitoringProjects.id, [PB, PT])).run();
  const byObjA = await A("GET", `/monitoring/by-object/${obj.id}`);
  ok("2x: A: by-object obiektu z projektami B/technika → pusta lista", byObjA.status === 200 && byObjA.data?.items?.length === 0, byObjA);
  const byObjT = await T("GET", `/monitoring/by-object/${obj.id}`);
  ok("2y: technik: by-object → 2 projekty", byObjT.status === 200 && byObjT.data?.items?.length === 2, byObjT.data?.items?.length);
  const putObj = await A("PUT", `/monitoring/${PA}`, { objectId: obj.id });
  ok("2z: A: PUT projektu szansy z obcym objectId → 403 (i bez zmian)", putObj.status === 403 && projRow(PA)?.objectId == null, putObj);
  const putLead = await T("PUT", `/monitoring/${PT}`, { leadId: leadA.id, notes: "t" });
  ok("2z2: technik: PUT z leadId → leadId ignorowany", putLead.status === 200 && projRow(PT)?.leadId === null, putLead);
  const thumbNone = await A("GET", `/monitoring/${PA}/thumbnail`);
  ok("2z3: miniatura po usunięciu zdjęć → 200 (zdjęcie z 2a) albo 404", [200, 404].includes(thumbNone.status), thumbNone.status);

  // =========================================================================
  // 3. Inne konta
  // =========================================================================
  for (const [label, cl] of [["bez kluczy handlowych (objects/contractors)", NO], ["sam pulpit", PUL]] as const) {
    const r1 = await cl("GET", "/monitoring");
    const r2 = await cl("GET", `/monitoring/${PA}`);
    const r3 = await cl("PUT", `/monitoring/${PA}/data`, {});
    ok(`3a: konto ${label}: GET lista / GET projekt / PUT data → 403`, r1.status === 403 && r2.status === 403 && r3.status === 403, [r1.status, r2.status, r3.status]);
  }
  const tl = await T("GET", "/monitoring");
  const tIds = (tl.data ?? []).map((p: { id: number }) => p.id);
  ok("3b: technik: lista zawiera wszystkie (A, B, bez szansy, kosz)", [PA, PB, PT, PDEL].every((id) => tIds.includes(id)), tIds.length);
  const tg = await T("GET", `/monitoring/${PB}`);
  const tput = await T("PUT", `/monitoring/${PB}`, { notes: "technik" });
  ok("3c: technik: GET/PUT dowolnego projektu → 200", tg.status === 200 && tput.status === 200, [tg.status, tput.status]);
  const tpick = await T("GET", "/monitoring/pick/objects?q=");
  ok("3d: technik: pick/objects → 200", tpick.status === 200, tpick.status);
  const tvput = await TV("PUT", `/monitoring/${PB}`, { notes: "x" });
  const tvget = await TV("GET", `/monitoring/${PB}`);
  ok("3e: technik view: GET 200, PUT 403", tvget.status === 200 && tvput.status === 403, [tvget.status, tvput.status]);
  const mg = await MIX("GET", `/monitoring/${PB}`);
  const mp = await MIX("PUT", `/monitoring/${PB}`, { notes: "mix" });
  const ml = await MIX("GET", "/monitoring");
  ok("3f: konto mieszane (Projekty: view + Leady: edit): czyta wszystko, zapis cudzego → 404", mg.status === 200 && mp.status === 404 && (ml.data ?? []).length >= 3, [mg.status, mp.status]);
  const cmA = await A("GET", "/camera-models");
  const cmAw = await A("POST", "/camera-models", { name: `${PREFIX} kamera` });
  ok("3g: A: GET /camera-models 200, POST 403", cmA.status === 200 && cmAw.status === 403, [cmA.status, cmAw.status]);
  const cmPut = await A("PUT", "/camera-models/1", { name: "x" });
  const cmDel = await A("DELETE", "/camera-models/1");
  ok("3h: A: PUT/DELETE /camera-models → 403", cmPut.status === 403 && cmDel.status === 403, [cmPut.status, cmDel.status]);
  const cmNO = await NO("GET", "/camera-models");
  ok("3i: konto bez kluczy: /camera-models → 403", cmNO.status === 403, cmNO.status);

  // =========================================================================
  // 4. Prośba o projekt
  // =========================================================================
  const leadR = readyLead("Szansa A prośba", spA, userA);
  const rq = await A("POST", `/leads/${leadR.id}/project-request`, { note: "Proszę o 8 kamer na parkingu", dueDate: "2026-12-03" });
  ok("4a: A: prośba o projekt → 201 pending", rq.status === 201 && rq.data?.request?.status === "pending" && !!rq.data?.request?.eventId, rq);
  const reqId = rq.data?.request?.id as number;
  const ev = db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, rq.data?.request?.eventId)).get();
  ok("4b: wydarzenie: kalendarz techniczny, typ przygotowanie, cały dzień 03.12, bez lead_id, bez techników",
    ev?.department === "technical" && ev?.type === "przygotowanie" && ev?.allDay === true && ev?.startAt === "2026-12-03" && ev?.leadId == null &&
      db.select().from(schema.calendarEventAssignees).where(eq(schema.calendarEventAssignees.eventId, ev!.id)).all().length === 0,
    ev);
  ok("4c: opis wydarzenia: szansa, klient, adres, notatka — bez kwot", !!ev?.description && ev.description.includes(`szansa #${leadR.id}`) && ev.description.includes("parkingu") && !ev.description.includes("777"), ev?.description);
  const rq2 = await A("POST", `/leads/${leadR.id}/project-request`, {});
  ok("4d: druga prośba przy oczekującej → 409 REQUEST_PENDING", rq2.status === 409 && rq2.code === "REQUEST_PENDING", rq2);
  const rqBad = await A("POST", `/leads/${leadA2.id}/project-request`, {});
  ok("4e: prośba dla szansy bez kompletu wizji → 400 PROJECT_NOT_READY", rqBad.status === 400 && rqBad.code === "PROJECT_NOT_READY", rqBad);
  const rqB = await B("POST", `/leads/${leadR.id}/project-request`, {});
  ok("4f: B: prośba na szansie A → 404", rqB.status === 404, rqB);
  const rqDate = await A("POST", `/leads/${leadA.id}/project-request`, { dueDate: "03.12.2026" });
  ok("4g: zły format terminu → 400", rqDate.status === 400, rqDate);
  const gp = await A("GET", `/leads/${leadR.id}/projects`);
  ok("4h: GET projekty szansy: request pending, readiness.ready", gp.status === 200 && gp.data?.request?.status === "pending" && gp.data?.readiness?.ready === true, gp.data);
  const tlist = await T("GET", "/monitoring/lead-requests");
  const brief = (tlist.data?.items ?? []).find((i: { id: number }) => i.id === reqId);
  ok("4i: technik: lista oczekujących próśb zawiera prośbę z danymi szansy", tlist.status === 200 && brief?.lead?.id === leadR.id && brief.lead.address === "ul. Testowa 1", brief);
  const briefJson = JSON.stringify(brief ?? {});
  ok("4j: dane dla technika bez kwot i kontaktów", !/estimatedMonthly|estimatedSetup|777|ola@example|601000111/.test(briefJson), briefJson.slice(0, 300));
  const byEv = await T("GET", `/monitoring/lead-requests?eventId=${ev?.id}&status=all`);
  ok("4k: technik: prośba po eventId", byEv.status === 200 && byEv.data?.items?.length === 1 && byEv.data.items[0].id === reqId, byEv.data);
  const one = await T("GET", `/monitoring/lead-requests/${reqId}`);
  ok("4l: technik: GET prośby", one.status === 200 && one.data?.lead?.title === leadR.title, one);
  const tvReq = await TV("POST", `/monitoring/lead-requests/${reqId}/project`, {});
  ok("4m: technik view: założenie projektu z prośby → 403", tvReq.status === 403, tvReq.status);
  const aReq = await A("POST", `/monitoring/lead-requests/${reqId}/project`, {});
  ok("4n: A: założenie projektu z prośby (trasa technika) → 403", aReq.status === 403, aReq.status);
  const attachOther = await T("POST", `/monitoring/lead-requests/${reqId}/project`, { projectId: PB });
  ok("4o: technik: podpięcie projektu innej szansy → 409 PROJECT_OF_OTHER_LEAD", attachOther.status === 409 && attachOther.code === "PROJECT_OF_OTHER_LEAD", attachOther);
  const made = await T("POST", `/monitoring/lead-requests/${reqId}/project`, {});
  // K4 (ekipa K2): założenie projektu nie zamyka prośby — prośba `pending` z projektem do jawnego „gotowe” (…/done).
  ok("4p: technik zakłada projekt z prośby → 201, prośba pending z projektem (K4)", made.status === 201 && made.data?.request?.status === "pending" && made.data?.request?.projectId === made.data?.project?.id && made.data?.project?.leadId === leadR.id, made);
  const PR = made.data?.project?.id as number;
  const markDone = await T("POST", `/monitoring/lead-requests/${reqId}/done`, { force: true });
  ok("4p2: technik oznacza (pusty) projekt jako gotowy (force) → 200, prośba done", markDone.status === 200 && markDone.data?.request?.status === "done", markDone);
  ok("4q: projekt z prośby: created_by = technik", projRow(PR)?.createdBy === userT.id);
  const gp2 = await A("GET", `/leads/${leadR.id}/projects`);
  ok("4r: karta szansy: prośba done + projekt technika na liście (A ma do niego dostęp)",
    gp2.data?.request?.status === "done" && gp2.data?.request?.projectId === PR && gp2.data?.projects?.some((p: { id: number }) => p.id === PR),
    gp2.data);
  const aOpen = await A("GET", `/monitoring/${PR}`);
  ok("4s: A otwiera projekt technika w designerze → 200", aOpen.status === 200, aOpen.status);
  // [R4, W3-1] Prośba zrealizowana nie przyjmuje kolejnych projektów (wcześniej: 201 bez końca).
  const attachT = await T("POST", `/monitoring/lead-requests/${reqId}/project`, { projectId: PT });
  ok("4t: [R4] technik dopina kolejny projekt do prośby już zrealizowanej → 409 REQUEST_DONE, projekt bez szansy", attachT.status === 409 && attachT.code === "REQUEST_DONE" && projRow(PT)?.leadId == null, attachT);
  const del0 = await A("DELETE", `/leads/${leadR.id}/project-request`);
  ok("4u: wycofanie bez oczekującej prośby → 404", del0.status === 404, del0);
  const rq3 = await A("POST", `/leads/${leadR.id}/project-request`, {});
  const del1 = await A("DELETE", `/leads/${leadR.id}/project-request`);
  const ev3 = db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, rq3.data?.request?.eventId)).get();
  ok("4v: wycofanie oczekującej prośby → cancelled, wydarzenie anulowane", del1.status === 200 && del1.data?.request?.status === "cancelled" && ev3?.status === "cancelled", [del1, ev3?.status]);
  const afterCancel = await T("POST", `/monitoring/lead-requests/${rq3.data?.request?.id}/project`, {});
  ok("4w: technik: projekt z wycofanej prośby → 409", afterCancel.status === 409, afterCancel);
  const vReq = await V("POST", `/leads/${leadR.id}/project-request`, {});
  ok("4x: V (Leady: view): prośba → 403", vReq.status === 403, vReq.status);

  // =========================================================================
  // 5. Oferta z projektu
  // =========================================================================
  ok("5-prep: szansa A bez liczby kamer", leadRowOf(leadA.id).cameraCount == null);
  const of1 = await A("POST", `/leads/${leadA.id}/offer-from-project`, { projectId: PA });
  ok("5a: A: oferta z projektu bez pakietu → 201 z ostrzeżeniem", of1.status === 201 && !!of1.data?.warning, of1);
  const offer1 = db.select().from(schema.offers).where(eq(schema.offers.id, of1.data?.offer?.id)).get();
  ok("5b: oferta: szansa, handlowiec, klient (prospekt), projekt", offer1?.leadId === leadA.id && offer1?.salespersonId === spA.id && offer1?.clientNip === leadA.prospectNip && offer1?.monitoringProjectId === PA, offer1);
  const sec1 = db.select().from(schema.offerSections).where(eq(schema.offerSections.offerId, offer1!.id)).all();
  ok("5c: sekcja CCTV z liczbą kamer z planu (4)", sec1.length === 1 && sec1[0].category === "cctv" && JSON.parse(sec1[0].params).cameras === 4, sec1);
  ok("5d: parametry planu: kamery wg typu, słupy (unikalne pozycje), kabel z zapasem, NVR, szlaban",
    of1.data?.params?.cameras_bullet === 3 && of1.data?.params?.cameras_dome === 1 && of1.data?.params?.poles === 3 && of1.data?.params?.cable_m === 165 && of1.data?.params?.nvr_points === 1 && of1.data?.params?.barriers === 1,
    of1.data?.params);
  ok("5e: liczba kamer trafiła na szansę (była pusta)", leadRowOf(leadA.id).cameraCount === 4, leadRowOf(leadA.id).cameraCount);
  const ofB = await A("POST", `/leads/${leadA.id}/offer-from-project`, { projectId: PB });
  ok("5f: A: oferta z projektu B na swojej szansie → 404", ofB.status === 404, ofB);
  const ofBB = await B("POST", `/leads/${leadA.id}/offer-from-project`, { projectId: PA });
  ok("5g: B: oferta z projektu na szansie A → 404", ofBB.status === 404, ofBB);
  const ofV = await V("POST", `/leads/${leadA.id}/offer-from-project`, { projectId: PA });
  ok("5h: V: oferta z projektu → 403", ofV.status === 403, ofV.status);
  const ofNoId = await A("POST", `/leads/${leadA.id}/offer-from-project`, { projectId: "1" });
  ok("5i: projectId jako tekst → 400", ofNoId.status === 400, ofNoId);
  // Pakiet bez ceny → czytelny błąd; pakiet z ceną → pozycje.
  const pkg = db
    .insert(schema.offerPackages)
    .values({ name: `${PREFIX} CCTV`, category: "cctv", mode: "parametric", params: JSON.stringify([{ key: "cameras", label: "Kamery" }, { key: "poles", label: "Słupy" }]) })
    .returning()
    .get();
  db.insert(schema.offerPackageItems)
    .values({ packageId: pkg.id, source: "manual", name: "Kamera", qtyPerParam: 1, paramKey: "cameras" })
    .run();
  const ofNoPrice = await A("POST", `/leads/${leadA.id}/offer-from-project`, { projectId: PA, packageId: pkg.id });
  ok("5j: pakiet z pozycją bez ceny → 400 CATALOG_INCOMPLETE (czytelny)", ofNoPrice.status === 400 && ofNoPrice.code === "CATALOG_INCOMPLETE" && /dział techniczny/.test(ofNoPrice.error ?? ""), ofNoPrice);
  db.update(schema.offerPackageItems).set({ unitPriceOverride: 500 }).where(eq(schema.offerPackageItems.packageId, pkg.id)).run();
  db.insert(schema.offerPackageItems)
    .values({ packageId: pkg.id, source: "manual", name: "Słup", qtyPerParam: 1, paramKey: "poles", unitPriceOverride: 900 })
    .run();
  const ofPkg = await A("POST", `/leads/${leadA.id}/offer-from-project`, { projectId: PA, packageId: pkg.id });
  const items = ofPkg.data?.offer?.id ? db.select().from(schema.offerItems).where(eq(schema.offerItems.offerId, ofPkg.data.offer.id)).all() : [];
  ok("5k: pakiet z cenami → pozycje: 4 kamery, 3 słupy", ofPkg.status === 201 && items.find((i) => i.name === "Kamera")?.qty === 4 && items.find((i) => i.name === "Słup")?.qty === 3, [ofPkg.status, ofPkg.error, items.map((i) => [i.name, i.qty])]);
  const gpo = await A("GET", `/leads/${leadA.id}/projects`);
  const paSum = gpo.data?.projects?.find((p: { id: number }) => p.id === PA);
  ok("5l: skrót projektu: kamery wg typu, oferty z projektu, pakiety w odpowiedzi",
    paSum?.cameras === 4 && paSum?.camerasByType?.bullet === 3 && paSum?.offers?.length === 2 && gpo.data?.packages?.some((p: { id: number }) => p.id === pkg.id) && gpo.data?.catalogEmpty === false,
    paSum);
  ok("5m: skrót projektu: autor + adres designera", paSum?.createdBy?.id === userA.id && paSum?.designerUrl === `/monitoring/designer.html?id=${PA}`, paSum);
  // from-monitoring (technik z ofertami) na projekcie szansy → oferta szansy.
  const fm = await TOFF("POST", `/offers/from-monitoring/${PA}`, {});
  const fmOffer = fm.data?.id ? db.select().from(schema.offers).where(eq(schema.offers.id, fm.data.id)).get() : undefined;
  ok("5n: from-monitoring na projekcie szansy: leadId, handlowiec, klient szansy, monitoring_project_id",
    fm.status === 201 && fmOffer?.leadId === leadA.id && fmOffer?.salespersonId === spA.id && fmOffer?.clientNip === leadA.prospectNip && fmOffer?.monitoringProjectId === PA,
    [fm.status, fm.error, fmOffer]);
  const fmA = await A("POST", `/offers/from-monitoring/${PA}`, {});
  ok("5o: A (tryb szansy w ofertach): from-monitoring → 403", fmA.status === 403, fmA.status);
  const fmT = await TOFF("POST", `/offers/from-monitoring/${PT}`, {});
  const fmTOffer = fmT.data?.id ? db.select().from(schema.offers).where(eq(schema.offers.id, fmT.data.id)).get() : undefined;
  ok("5p: from-monitoring na projekcie bez szansy: bez leadId, z monitoring_project_id", fmT.status === 201 && fmTOffer?.leadId == null && fmTOffer?.monitoringProjectId === PT, fmTOffer);

  // =========================================================================
  // 6. win-prefill: liczba kamer z projektu
  // =========================================================================
  const leadW = readyLead("Szansa A wygrana z projektu", spA, userA, { stage: "negocjacje" });
  const pw = await A("POST", `/leads/${leadW.id}/project`, {});
  db.update(schema.monitoringProjects).set({ data: PLAN_DATA }).where(eq(schema.monitoringProjects.id, pw.data?.project?.id)).run();
  const wp = await A("GET", `/leads/${leadW.id}/win-prefill`);
  ok("6a: win-prefill: cameraCount z projektu (4), źródło project", wp.status === 200 && wp.data?.values?.cameraCount === 4 && wp.data?.sources?.cameraCount === "project", [wp.status, wp.error, wp.data?.values?.cameraCount, wp.data?.sources?.cameraCount]);
  db.update(schema.leads).set({ cameraCount: 9 }).where(eq(schema.leads.id, leadW.id)).run();
  const wp2 = await A("GET", `/leads/${leadW.id}/win-prefill`);
  ok("6b: projekt ma pierwszeństwo przed szansą (oferta > projekt > szansa)", wp2.data?.values?.cameraCount === 4 && wp2.data?.sources?.cameraCount === "project", wp2.data?.sources);
  // Oferta wysłana i ważna (tylko taka jest wybierana do wygranej) wygrywa z projektem.
  db.update(schema.offers)
    .set({ status: "sent", sentAt: "2026-11-25 10:00:00", validUntil: "2099-12-31" })
    .where(eq(schema.offers.id, of1.data.offer.id))
    .run();
  const wpA = await A("GET", `/leads/${leadA.id}/win-prefill`);
  ok("6c: szansa z ofertą: źródło offer", wpA.status === 200 && wpA.data?.sources?.cameraCount === "offer", wpA.data?.sources?.cameraCount);
} catch (err) {
  failures++;
  console.error("WYJĄTEK:", err);
} finally {
  for (const j of dwgJobs) cancelDwgJob(j);
  cleanup();
}

console.log(failures === 0 ? "\nWSZYSTKO OK" : `\nBŁĘDY: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
