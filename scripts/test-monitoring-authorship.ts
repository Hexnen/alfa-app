/**
 * Test autorstwa projektów CCTV (migracja 0127 `monitoring_projects.updated_by`,
 * docs/PROJEKTY-LISTA-PORZADKI.md) — przez trasy Hono (app.request) z podstawionym
 * userem i strażnikiem uprawnień, na KOPII bazy:
 *   MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts scripts/test-monitoring-authorship.ts
 *
 * Sprawdza, że `updated_by` (+ `updated_at`) ustawia KAŻDA ścieżka zapisu zmieniająca projekt:
 * założenie, PUT /:id (nazwa/obiekt/oferta), PUT /:id/data (designer — także przywrócenie wersji
 * i scalenie, które idą tą samą trasą), zdjęcia, plany, podpięcie do szansy z prośby technika;
 * że NIE zmieniają go: odczyty (GET /:id, /version, lista), zapis identycznego stanu, PUT /:id
 * bez zmian, wersje i kopie automatyczne (POST/PUT /snapshots); że lista i /by-object zwracają
 * nazwy (utworzył / ostatnio edytował), usunięty użytkownik = null; oraz backfill z migracji.
 *
 * Sprząta po sobie (projekty, obiekt, szansa, prośba, użytkownik tymczasowy), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { eq, like } from "drizzle-orm";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { db, schema } from "../src/db/index.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__MONAUTH_TEST__";
const BASE = "/monitoring";

const admin = db.select().from(schema.users).where(eq(schema.users.role, "admin")).limit(1).get() as User;
const plain = db.select().from(schema.users).where(eq(schema.users.role, "user")).limit(1).get() as User;
if (!admin || !plain || admin.id === plain.id) throw new Error("Test wymaga admina i zwykłego użytkownika w bazie");
const adminName = admin.displayName?.trim() || admin.email;
const plainName = plain.displayName?.trim() || plain.email;

function cleanup() {
  db.delete(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.note, PREFIX)).run();
  db.delete(schema.monitoringProjects).where(like(schema.monitoringProjects.name, `${PREFIX}%`)).run();
  db.delete(schema.leads).where(like(schema.leads.title, `${PREFIX}%`)).run();
  db.delete(schema.objects).where(like(schema.objects.name, `${PREFIX}%`)).run();
  db.delete(schema.contractors).where(like(schema.contractors.name, `${PREFIX}%`)).run();
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX.toLowerCase()}%`)).run();
}
cleanup();

function appFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user" as never, user as never);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route(BASE, monitoringRoutes);
  return app;
}
const withPerms = (user: User, permissions: Record<string, "view" | "edit">): User => ({ ...user, role: "user", permissions: JSON.stringify(permissions) });

const asAdmin = appFor(admin);
const asEditor = appFor(withPerms(plain, { "technical/projekty": "edit" }));
const asViewer = appFor(withPerms(plain, { "technical/projekty": "view" }));

const url = (p: string) => (p === "/" ? BASE : BASE + p);
type Resp<T = any> = { status: number; json: { success: boolean; data?: T; error?: string; unchanged?: boolean; dataVersion?: string } };
async function call<T = any>(app: Hono, method: string, path: string, body?: unknown): Promise<Resp<T>> {
  const res = await app.request(url(path), {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = { success: false, error: text };
  }
  return { status: res.status, json };
}

const row = (id: number) => db.select().from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, id)).get()!;
/** Ustawia „ostatnio edytował” na znany stan (admin, stara data), żeby każda ścieżka miała co zmienić. */
const reset = (id: number) =>
  db.update(schema.monitoringProjects).set({ updatedBy: admin.id, updatedAt: "2026-01-01T00:00:00.000Z" }).where(eq(schema.monitoringProjects.id, id)).run();
const touchedByEditor = (id: number) => {
  const r = row(id);
  return r.updatedBy === plain.id && r.updatedAt > "2026-01-01T00:00:00.000Z";
};
const untouched = (id: number) => {
  const r = row(id);
  return r.updatedBy === admin.id && r.updatedAt === "2026-01-01T00:00:00.000Z";
};

const PNG = "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");

let tempUserId: number | null = null;
try {
  // ---------------------------------------------------------------------------
  // Backfill migracji 0127 na świeżej bazie w pamięci (bez ruszania kopii).
  // ---------------------------------------------------------------------------
  {
    const mem = new Database(":memory:");
    mem.exec(`CREATE TABLE users (id integer primary key);
      CREATE TABLE monitoring_projects (id integer primary key, created_by integer REFERENCES users(id) ON DELETE set null);
      INSERT INTO users VALUES (1),(2);
      INSERT INTO monitoring_projects VALUES (10, 1), (11, NULL), (12, 2);`);
    const sqlText = readFileSync("src/db/migrations/0127_monitoring_projects_updated_by.sql", "utf8");
    for (const stmt of sqlText.split("--> statement-breakpoint")) if (stmt.trim()) mem.exec(stmt);
    const got = mem.prepare("SELECT id, updated_by AS u FROM monitoring_projects ORDER BY id").all() as { id: number; u: number | null }[];
    ok("backfill: updated_by = created_by, brak autora = NULL", JSON.stringify(got) === JSON.stringify([{ id: 10, u: 1 }, { id: 11, u: null }, { id: 12, u: 2 }]), got);
    mem.close();
  }
  const cols = (db as any).$client.prepare("PRAGMA table_info(monitoring_projects)").all() as { name: string }[];
  ok("kolumna updated_by istnieje na kopii (migracja przeszła)", cols.some((c) => c.name === "updated_by"));

  // ---------------------------------------------------------------------------
  // Założenie
  // ---------------------------------------------------------------------------
  const created = await call(asEditor, "POST", "/", { name: `${PREFIX} A` });
  ok("POST / → 201", created.status === 201, created);
  const id: number = created.json.data.id;
  ok("POST /: created_by = updated_by = zakładający", row(id).createdBy === plain.id && row(id).updatedBy === plain.id, row(id));

  // ---------------------------------------------------------------------------
  // Odczyty nie zmieniają autorstwa
  // ---------------------------------------------------------------------------
  reset(id);
  await call(asEditor, "GET", `/${id}`);
  await call(asEditor, "GET", `/${id}/version`);
  await call(asEditor, "GET", "/");
  await call(asViewer, "GET", `/${id}/snapshots`);
  ok("odczyty (GET /:id, /version, lista, wersje) nie ruszają updated_by/updated_at", untouched(id), row(id));

  // ---------------------------------------------------------------------------
  // PUT /:id — metadane, obiekt, oferta; zapis bez zmian = bez śladu
  // ---------------------------------------------------------------------------
  reset(id);
  const same = await call(asEditor, "PUT", `/${id}`, { name: `${PREFIX} A`, address: "", notes: "" });
  ok("PUT /:id bez faktycznej zmiany → 200 i bez śladu", same.status === 200 && untouched(id), { s: same.status, r: row(id) });

  reset(id);
  const ren = await call(asEditor, "PUT", `/${id}`, { name: `${PREFIX} A2` });
  ok("PUT /:id zmiana nazwy → updated_by = edytujący", ren.status === 200 && touchedByEditor(id), row(id));

  const contractor = db.insert(schema.contractors).values({ name: `${PREFIX} Kontrahent`, nip: `${Date.now()}`.slice(-10) }).returning().get();
  const [obj] = db.insert(schema.objects).values({ contractorId: contractor.id, name: `${PREFIX} obiekt`, address: "Testowa 1", city: "Radom", type: "monitoring", installationType: "new" } as any).returning().all();
  reset(id);
  await call(asEditor, "PUT", `/${id}`, { objectId: obj.id });
  ok("PUT /:id podpięcie obiektu → updated_by = edytujący", touchedByEditor(id) && row(id).objectId === obj.id, row(id));

  // P1 (test 2026-11-28): „Generuj ofertę” bez edycji na projekcie bez zapisanej oferty (offer = '') wysyła
  // domyślne pola (EMPTY_OFFER w MonitoringOfferDialog) — to nie jest edycja.
  const DEFAULT_OFFER_BODY = {
    kicker: "Wizja — materiał do wyceny (dział techniczny)", subtitle: "", visitDate: "", purpose: "wycena kosztów przez dział techniczny",
    contact: "", summary: "", calloutTitle: "", callout: "", existing: "",
  };
  db.update(schema.monitoringProjects).set({ offer: "" }).where(eq(schema.monitoringProjects.id, id)).run();
  reset(id);
  const p1 = await call(asEditor, "PUT", `/${id}`, { offer: DEFAULT_OFFER_BODY });
  ok("P1: PUT oferty bez edycji (offer = '' → domyślne pola) → 200, bez śladu", p1.status === 200 && untouched(id) && row(id).offer === "", { s: p1.status, r: row(id) });
  const p1b = await call(asEditor, "PUT", `/${id}`, { offer: { kicker: DEFAULT_OFFER_BODY.kicker } });
  ok("P1: PUT oferty z samym domyślnym polem → bez śladu", p1b.status === 200 && untouched(id), row(id));
  const p1c = await call(asEditor, "PUT", `/${id}`, { name: `${PREFIX} A2`, offer: DEFAULT_OFFER_BODY });
  ok("P1: ta sama nazwa + domyślna oferta → bez śladu", p1c.status === 200 && untouched(id), row(id));

  reset(id);
  await call(asEditor, "PUT", `/${id}`, { offer: { ...DEFAULT_OFFER_BODY, summary: "4 kamery na parkingu" } });
  ok("PUT /:id oferta (dokument z wizji) z faktyczną zmianą → updated_by", touchedByEditor(id) && /4 kamery/.test(row(id).offer ?? ""), row(id));
  reset(id);
  await call(asEditor, "PUT", `/${id}`, { offer: { ...DEFAULT_OFFER_BODY, summary: "4 kamery na parkingu" } });
  ok("P1: ponowny zapis tej samej oferty → bez śladu", untouched(id), row(id));
  reset(id);
  await call(asEditor, "PUT", `/${id}`, { offer: { ...DEFAULT_OFFER_BODY, summary: "4 kamery na parkingu", kicker: "" } });
  ok("P1: wyczyszczenie pola z wartością domyślną to zmiana → updated_by", touchedByEditor(id), row(id));

  // ---------------------------------------------------------------------------
  // PUT /:id/data — designer (też przywrócenie wersji i scalenie: ta sama trasa)
  // ---------------------------------------------------------------------------
  reset(id);
  const state = { cameras: [{ id: "c1", lat: 52.2, lng: 21.0, type: "bullet" }], points: [], zones: [], cables: [] };
  const d1 = await call(asEditor, "PUT", `/${id}/data`, state);
  ok("PUT /:id/data (zapis designera) → updated_by = edytujący", d1.status === 200 && touchedByEditor(id), { d1, r: row(id) });

  reset(id);
  const d2 = await call(asEditor, "PUT", `/${id}/data`, { ...state, center: { lat: 1, lng: 2 }, zoom: 19 });
  ok("PUT /:id/data identyczna treść (tylko kadr) → unchanged, bez śladu", d2.json.unchanged === true && untouched(id), { d2: d2.json, r: row(id) });

  reset(id);
  const ver = (await call(asEditor, "GET", `/${id}`)).json.data.dataVersion;
  const restored = { cameras: [], points: [], zones: [], cables: [] }; // „przywróć wersję” = zapis starszego stanu z bazą bieżącą
  const d3 = await call(asEditor, "PUT", `/${id}/data?base=${ver}`, restored);
  ok("PUT /:id/data z ?base (przywrócenie wersji / scalenie) → updated_by", d3.status === 200 && touchedByEditor(id), { d3: d3.json, r: row(id) });

  // ---------------------------------------------------------------------------
  // Wersje i kopie automatyczne — bez śladu
  // ---------------------------------------------------------------------------
  reset(id);
  const s1 = await call(asEditor, "POST", `/${id}/snapshots`, { name: "Wariant A", data: state });
  const s2 = await call(asEditor, "POST", `/${id}/snapshots`, { name: "Moja wersja przed scaleniem (test)", data: state, auto: true });
  await call(asEditor, "PUT", `/snapshots/${s1.json.data.id}`, { name: "Wariant A2" });
  ok("wersje: zapis ręczny, kopia automatyczna, zmiana nazwy → bez śladu", s1.status === 201 && s2.status === 201 && untouched(id), { s1: s1.status, s2: s2.status, r: row(id) });

  // ---------------------------------------------------------------------------
  // Zdjęcia i plany — zmieniają projekt
  // ---------------------------------------------------------------------------
  reset(id);
  const ph = await call(asEditor, "POST", `/${id}/photos`, { data: PNG, caption: "fot" });
  ok("POST /:id/photos → updated_by", ph.status === 201 && touchedByEditor(id), { ph: ph.json, r: row(id) });
  reset(id);
  await call(asEditor, "PUT", `/photos/${ph.json.data.id}`, { caption: "fot 2" });
  ok("PUT /photos/:id → updated_by", touchedByEditor(id), row(id));
  reset(id);
  const ph2 = await call(asEditor, "PUT", `/photos/${ph.json.data.id}`, { caption: " fot 2 " });
  ok("P2: PUT /photos/:id z tym samym podpisem → 200, bez śladu", ph2.status === 200 && ph2.json.data?.caption === "fot 2" && untouched(id), { s: ph2.status, r: row(id) });
  const ph3 = await call(asEditor, "PUT", `/photos/${ph.json.data.id}`, { attention: true });
  ok("P2: PUT /photos/:id „uwaga” → updated_by", ph3.status === 200 && touchedByEditor(id), row(id));
  reset(id);
  await call(asEditor, "DELETE", `/photos/${ph.json.data.id}`);
  ok("DELETE /photos/:id → updated_by", touchedByEditor(id), row(id));

  reset(id);
  const ov = await call(asEditor, "POST", `/${id}/overlays`, { data: PNG, swLat: 52, swLng: 21, neLat: 52.01, neLng: 21.01 });
  ok("POST /:id/overlays → updated_by", ov.status === 201 && touchedByEditor(id), { ov: ov.json, r: row(id) });
  reset(id);
  await call(asEditor, "PUT", `/overlays/${ov.json.data.id}`, { rotation: 15 });
  ok("PUT /overlays/:id (obrót) → updated_by", touchedByEditor(id), row(id));
  reset(id);
  const ovSame = await call(asEditor, "PUT", `/overlays/${ov.json.data.id}`, { rotation: 15, name: "" });
  ok("P2: PUT /overlays/:id z tymi samymi wartościami → 200, bez śladu", ovSame.status === 200 && untouched(id), { s: ovSame.status, r: row(id) });
  const ovOp = await call(asEditor, "PUT", `/overlays/${ov.json.data.id}`, { opacity: 0.5 });
  const ovRow = () => db.select().from(schema.monitoringOverlays).where(eq(schema.monitoringOverlays.id, ov.json.data.id)).get()!;
  ok("P2: przezroczystość (stan widoku) → zapisana, bez śladu w autorstwie", ovOp.status === 200 && ovRow().opacity === 0.5 && untouched(id), { s: ovOp.status, o: ovRow().opacity, r: row(id) });
  const ovVis = await call(asEditor, "PUT", `/overlays/${ov.json.data.id}`, { visible: false });
  ok("P2: ukrycie planu (oczko) → zapisane, bez śladu w autorstwie", ovVis.status === 200 && ovRow().visible === false && untouched(id), { s: ovVis.status, v: ovRow().visible, r: row(id) });
  const ovMix = await call(asEditor, "PUT", `/overlays/${ov.json.data.id}`, { visible: true, name: "Parter" });
  ok("P2: widok + nazwa naraz → updated_by (nazwa to treść)", ovMix.status === 200 && touchedByEditor(id), row(id));
  reset(id);
  await call(asEditor, "DELETE", `/overlays/${ov.json.data.id}`);
  ok("DELETE /overlays/:id → updated_by", touchedByEditor(id), row(id));

  // ---------------------------------------------------------------------------
  // Podpięcie projektu do szansy z prośby technika
  // ---------------------------------------------------------------------------
  const [lead] = db.insert(schema.leads).values({ title: `${PREFIX} szansa`, stage: "wizja", prospectName: `${PREFIX} Klient` } as any).returning().all();
  const [req] = db.insert(schema.leadProjectRequests).values({ leadId: lead.id, note: PREFIX, requestedBy: admin.id }).returning().all();
  const fresh = await call(asEditor, "POST", "/", { name: `${PREFIX} B` });
  const idB: number = fresh.json.data.id;
  reset(idB);
  const att = await call(asEditor, "POST", `/lead-requests/${req.id}/project`, { projectId: idB });
  ok("podpięcie do szansy (prośba) → updated_by + lead_id", att.status === 201 && touchedByEditor(idB) && row(idB).leadId === lead.id, { att: att.json, r: row(idB) });

  // ---------------------------------------------------------------------------
  // Lista: nazwy, szansa, usunięty użytkownik = null
  // ---------------------------------------------------------------------------
  reset(id);
  db.update(schema.monitoringProjects).set({ updatedBy: plain.id }).where(eq(schema.monitoringProjects.id, id)).run();
  const list = await call<any[]>(asViewer, "GET", "/");
  const a = list.json.data!.find((p) => p.id === id);
  ok("lista: createdByUser / updatedByUser z nazwami", a?.createdByUser?.name === plainName && a?.updatedByUser?.name === plainName && a?.updatedByUser?.id === plain.id, a && { c: a.createdByUser, u: a.updatedByUser });
  const b = list.json.data!.find((p) => p.id === idB);
  ok("lista: szansa z tytułem i klientem", b?.lead?.id === lead.id && b?.lead?.title === `${PREFIX} szansa` && b?.lead?.clientName === `${PREFIX} Klient` && b?.lead?.deleted === false, b?.lead);
  ok("lista: offersCount liczbą", typeof a?.offersCount === "number", a?.offersCount);
  // P4: konto z samym technical/projekty widzi tytuł i klienta ŻYWEJ szansy (decyzja), szansy w koszu — nie.
  db.update(schema.leads).set({ deletedAt: new Date().toISOString() } as any).where(eq(schema.leads.id, lead.id)).run();
  const bDel = (await call<any[]>(asViewer, "GET", "/")).json.data!.find((p) => p.id === idB);
  ok("P4: szansa w koszu → bez tytułu i klienta, deleted = true",
    bDel?.lead?.id === lead.id && bDel.lead.deleted === true && bDel.lead.clientName === null && !String(bDel.lead.title).includes(PREFIX),
    bDel?.lead);
  db.update(schema.leads).set({ deletedAt: null } as any).where(eq(schema.leads.id, lead.id)).run();

  const byObj = await call<any>(asViewer, "GET", `/by-object/${obj.id}`);
  ok("by-object: też zwraca autorstwo", byObj.json.data?.items?.[0]?.updatedByUser?.name === plainName, byObj.json.data?.items?.[0]);

  const det = await call<any>(asViewer, "GET", `/${id}`);
  ok("GET /:id: updatedByName dla designera", det.json.data?.updatedByName === plainName, det.json.data?.updatedByName);

  // Admin edytuje → lista pokazuje admina jako edytującego, autor bez zmian
  await call(asAdmin, "PUT", `/${id}/data`, { ...state, cameras: [...state.cameras, { id: "c2", lat: 52.3, lng: 21.1, type: "dome" }] });
  const a2 = (await call<any[]>(asViewer, "GET", "/")).json.data!.find((p) => p.id === id);
  ok("lista po zapisie admina: edytował = admin, utworzył bez zmian", a2?.updatedByUser?.name === adminName && a2?.createdByUser?.id === plain.id, a2 && { c: a2.createdByUser, u: a2.updatedByUser });

  // P3: podpis komunikatu designera = kto zapisał STAN, nie kto później dodał zdjęcie.
  const p3a = (await call<any>(asViewer, "GET", `/${id}`)).json.data;
  ok("P3: po zapisie stanu przez admina: dataSavedByName = admin, dataSavedAt = updatedAt",
    p3a?.dataSavedByName === adminName && p3a?.dataSavedAt === p3a?.updatedAt, { n: p3a?.dataSavedByName, a: p3a?.dataSavedAt, u: p3a?.updatedAt });
  await new Promise((r) => setTimeout(r, 5));
  const phP3 = await call(asEditor, "POST", `/${id}/photos`, { data: PNG, caption: "po zapisie" });
  const p3b = (await call<any>(asViewer, "GET", `/${id}`)).json.data;
  ok("P3: zdjęcie dodane później przez inną osobę → bez nazwiska i godziny w podpisie stanu (null), updatedByName = dodający",
    phP3.status === 201 && p3b?.dataSavedByName === null && p3b?.dataSavedAt === null && p3b?.updatedByName === plainName,
    { n: p3b?.dataSavedByName, a: p3b?.dataSavedAt, u: p3b?.updatedByName });

  // Usunięty użytkownik
  const [tmp] = db.insert(schema.users).values({ email: `${PREFIX.toLowerCase()}tmp`, passwordHash: "x", displayName: "Tymczasowy", role: "user" } as any).returning().all();
  tempUserId = tmp.id;
  db.update(schema.monitoringProjects).set({ updatedBy: tmp.id }).where(eq(schema.monitoringProjects.id, idB)).run();
  db.delete(schema.users).where(eq(schema.users.id, tmp.id)).run();
  tempUserId = null;
  const b2 = (await call<any[]>(asViewer, "GET", "/")).json.data!.find((p) => p.id === idB);
  ok("usunięty użytkownik: updated_by → NULL, lista: updatedByUser = null", row(idB).updatedBy === null && b2?.updatedByUser === null, { r: row(idB).updatedBy, u: b2?.updatedByUser });

  // Projekt założony z karty szansy (updated_by puste, nigdy nieedytowany) → „edytował” = autor
  db.update(schema.monitoringProjects).set({ updatedBy: null, createdBy: plain.id, updatedAt: row(idB).createdAt }).where(eq(schema.monitoringProjects.id, idB)).run();
  const b3 = (await call<any[]>(asViewer, "GET", "/")).json.data!.find((p) => p.id === idB);
  ok("nigdy nieedytowany bez updated_by → edytował = autor", b3?.updatedByUser?.id === plain.id, b3?.updatedByUser);
} catch (e) {
  failures++;
  console.error("WYJĄTEK", e);
} finally {
  if (tempUserId != null) db.delete(schema.users).where(eq(schema.users.id, tempUserId)).run();
  cleanup();
}

console.log(failures ? `\n${failures} błędów` : "\nWszystko OK");
process.exit(failures ? 1 : 0);
