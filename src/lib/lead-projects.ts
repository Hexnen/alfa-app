/**
 * Projekty CCTV szansy (Pipeline leadów Faza 3, docs/PIPELINE-FAZA-3-KONTRAKT.md §0–§3).
 *
 * Wspólna logika dla tras karty szansy (`src/routes/lead-projects.ts`), tras technika
 * (`/monitoring/lead-requests`, src/routes/monitoring.ts) i prefillu wygranej:
 *  - statystyki planu z `monitoring_projects.data` (kamery wg typu, słupy, kable, punkty)
 *    → skrót na karcie szansy i parametry pakietu oferty,
 *  - zakładanie projektu z prefillem szansy (nazwa, adres, obiekt, pinezka),
 *  - „komplet wizji” (readiness do etapu „wizja”) jako bramka projektu,
 *  - JSON prośby o projekt i minimum danych szansy dla technika (BEZ kwot).
 *
 * Uprawnienia sprawdza WOŁAJĄCY (trasa) — tu nie ma żadnej kontroli dostępu.
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { schema } from "../db/index.js";
import type { LeadProjectRequest, MonitoringProject, User } from "../db/schema.js";
import { logActivity, type DbOrTx } from "./activity-log.js";
import { ApiError } from "./calendar-labels.js";
import { GateError, leadReadiness, loadReadinessInput, missingMessage, type ReadinessItem } from "./lead-readiness.js";
import { normalizeServiceKey } from "./service-registry.js";
import { parseGoogleMapsUrl } from "./maps-url.js";
import { canSeeLead } from "./sales-scope.js";

type LeadRow = typeof schema.leads.$inferSelect;

export const CAMERA_TYPES = ["bullet", "dome", "ptz", "pano", "lpr"] as const;
type CameraTypeKey = (typeof CAMERA_TYPES)[number] | "inne";

export interface ProjectStats {
  cameras: number;
  camerasByType: Partial<Record<CameraTypeKey, number>>;
  /** Heurystyka designera: unikalne pozycje kamer (dwie kamery w jednym punkcie = jeden maszt). */
  poles: number;
  /** Σ długości odcinków × (1 + zapas%/100), zaokrąglone do 1 m. */
  cableM: number;
  points: { nvr: number; szlaban: number; budka: number };
}

/** Statystyki planu ze stanu designera (pusty/uszkodzony stan = zera). */
export function projectStats(raw: string | null | undefined): ProjectStats {
  const out: ProjectStats = { cameras: 0, camerasByType: {}, poles: 0, cableM: 0, points: { nvr: 0, szlaban: 0, budka: 0 } };
  if (!raw || !raw.trim()) return out;
  let d: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return out;
    d = parsed as Record<string, unknown>;
  } catch {
    return out;
  }
  const cams = Array.isArray(d.cameras) ? (d.cameras as Record<string, unknown>[]) : [];
  out.cameras = cams.length;
  const positions = new Set<string>();
  for (const cam of cams) {
    const t = typeof cam?.type === "string" && (CAMERA_TYPES as readonly string[]).includes(cam.type) ? (cam.type as CameraTypeKey) : "inne";
    out.camerasByType[t] = (out.camerasByType[t] ?? 0) + 1;
    const lat = Number(cam?.lat);
    const lng = Number(cam?.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) positions.add(`${lat.toFixed(6)},${lng.toFixed(6)}`);
  }
  out.poles = positions.size;
  const slackRaw = Number(d.slack);
  const slack = Number.isFinite(slackRaw) && slackRaw >= 0 ? slackRaw : 10;
  const cables = Array.isArray(d.cables) ? (d.cables as Record<string, unknown>[]) : [];
  const len = cables.reduce((s, c) => {
    const n = Number(c?.len);
    return Number.isFinite(n) && n > 0 ? s + n : s;
  }, 0);
  out.cableM = Math.round(len * (1 + slack / 100));
  const pts = Array.isArray(d.points) ? (d.points as Record<string, unknown>[]) : [];
  const legacyNvrs = Array.isArray(d.nvrs) ? d.nvrs.length : 0;
  for (const p of pts) {
    if (p?.type === "nvr") out.points.nvr++;
    else if (p?.type === "szlaban") out.points.szlaban++;
    else if (p?.type === "budka") out.points.budka++;
  }
  out.points.nvr += legacyNvrs;
  return out;
}

/** Parametry pakietu oferty z planu — pakiet bierze te klucze, które ma zdefiniowane. */
export function projectPackageParams(s: ProjectStats): Record<string, number> {
  const p: Record<string, number> = {
    cameras: s.cameras,
    poles: s.poles,
    cable_m: s.cableM,
    nvr_points: s.points.nvr,
    barriers: s.points.szlaban,
    booths: s.points.budka,
  };
  for (const t of CAMERA_TYPES) p[`cameras_${t}`] = s.camerasByType[t] ?? 0;
  return p;
}

export interface LeadProjectSummary extends ProjectStats {
  id: number;
  name: string;
  address: string;
  objectId: number | null;
  leadId: number | null;
  hasThumbnail: boolean;
  designerUrl: string;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: number; name: string } | null;
  offers: { id: number; number: string; status: string }[];
}

function userLabels(dbx: DbOrTx, ids: (number | null | undefined)[]): Map<number, string> {
  const uniq = [...new Set(ids.filter((n): n is number => typeof n === "number"))];
  if (!uniq.length) return new Map();
  return new Map(
    dbx
      .select({ id: schema.users.id, name: schema.users.displayName, email: schema.users.email })
      .from(schema.users)
      .where(inArray(schema.users.id, uniq))
      .all()
      .map((u) => [u.id, u.name?.trim() || u.email] as const)
  );
}

/** Skróty projektów (kolejność wejścia zachowana). */
export function projectSummaries(dbx: DbOrTx, projects: MonitoringProject[]): LeadProjectSummary[] {
  if (!projects.length) return [];
  const ids = projects.map((p) => p.id);
  const withPhoto = new Set(
    dbx
      .selectDistinct({ pid: schema.monitoringPhotos.projectId })
      .from(schema.monitoringPhotos)
      .where(inArray(schema.monitoringPhotos.projectId, ids))
      .all()
      .map((r) => r.pid)
  );
  const offers = dbx
    .select({
      id: schema.offers.id,
      number: schema.offers.number,
      status: schema.offers.status,
      pid: schema.offers.monitoringProjectId,
    })
    .from(schema.offers)
    .where(inArray(schema.offers.monitoringProjectId, ids))
    .orderBy(desc(schema.offers.id))
    .all();
  const labels = userLabels(dbx, projects.map((p) => p.createdBy));
  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    address: p.address,
    objectId: p.objectId,
    leadId: p.leadId,
    ...projectStats(p.data),
    hasThumbnail: withPhoto.has(p.id),
    designerUrl: `/monitoring/designer.html?id=${p.id}`,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    createdBy: p.createdBy != null ? { id: p.createdBy, name: labels.get(p.createdBy) ?? `#${p.createdBy}` } : null,
    offers: offers.filter((o) => o.pid === p.id).map((o) => ({ id: o.id, number: o.number, status: o.status })),
  }));
}

export function projectSummaryById(dbx: DbOrTx, id: number): LeadProjectSummary {
  const p = dbx.select().from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, id)).get();
  if (!p) throw new ApiError(404, "Projekt nie istnieje");
  return projectSummaries(dbx, [p])[0];
}

/** Projekty szansy, najświeższe pierwsze. */
export function leadProjects(dbx: DbOrTx, leadId: number): MonitoringProject[] {
  return dbx
    .select()
    .from(schema.monitoringProjects)
    .where(eq(schema.monitoringProjects.leadId, leadId))
    .orderBy(desc(schema.monitoringProjects.updatedAt), desc(schema.monitoringProjects.id))
    .all();
}

/** Liczba kamer z najświeższego projektu szansy, który ma kamery (null = brak). Do win-prefill. */
export function leadProjectCameraCount(dbx: DbOrTx, leadId: number): number | null {
  for (const p of leadProjects(dbx, leadId)) {
    const n = projectStats(p.data).cameras;
    if (n > 0) return n;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Bramka „komplet wizji”
// ---------------------------------------------------------------------------

export interface ProjectReadiness {
  ready: boolean;
  missing: string[];
  missingItems: ReadinessItem[];
}

/** Readiness do etapu „wizja” (klient, kontakt, usługi, obiekt z adresem/pinezką). */
export function projectReadiness(dbx: DbOrTx, leadId: number): ProjectReadiness {
  const inp = loadReadinessInput(dbx, leadId);
  if (!inp) throw new ApiError(404, "Szansa nie istnieje");
  const items = leadReadiness(inp, "wizja");
  return { ready: items.length === 0, missing: items.map((i) => i.key), missingItems: items };
}

/** 400 PROJECT_NOT_READY / LEAD_CLOSED — wspólne dla projektu i prośby o projekt. */
export function assertLeadReadyForProject(dbx: DbOrTx, lead: LeadRow): void {
  if (lead.stage === "przegrany") {
    throw new GateError(400, "Szansa jest przegrana — wznów ją, zanim zrobisz projekt", { code: "LEAD_CLOSED" });
  }
  const r = projectReadiness(dbx, lead.id);
  if (!r.ready) {
    throw new GateError(400, missingMessage("Projekt wymaga kompletu danych wizji — brakuje", r.missingItems), {
      code: "PROJECT_NOT_READY",
      missing: r.missing,
      missingItems: r.missingItems,
    });
  }
}

// ---------------------------------------------------------------------------
// Zakładanie projektu z prefillem szansy
// ---------------------------------------------------------------------------

function blank(v: unknown): boolean {
  return v == null || (typeof v === "string" && !v.trim());
}

function finite(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** Pinezka obiektu szansy: szansa → obiekt z kartoteki → współrzędne z linku Google Maps. */
function leadPin(lead: LeadRow, object: typeof schema.objects.$inferSelect | undefined): { lat: number; lng: number } | null {
  const cands: [unknown, unknown][] = [
    [lead.lat, lead.lng],
    [object?.latitude, object?.longitude],
  ];
  for (const [la, ln] of cands) {
    const lat = finite(la);
    const lng = finite(ln);
    if (lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  }
  for (const url of [lead.mapsUrl, object?.mapsUrl]) {
    if (blank(url)) continue;
    const g = parseGoogleMapsUrl(String(url));
    if (g && g.lat != null && g.lng != null && Math.abs(g.lat) <= 90 && Math.abs(g.lng) <= 180) return { lat: g.lat, lng: g.lng };
  }
  return null;
}

/** Dane projektu wynikające z szansy (nazwa bazowa, adres, obiekt, stan designera). */
export function projectPrefill(dbx: DbOrTx, lead: LeadRow): { baseName: string; address: string; objectId: number | null; data: string } {
  const object =
    lead.objectId != null ? dbx.select().from(schema.objects).where(eq(schema.objects.id, lead.objectId)).get() : undefined;
  const baseName = (lead.plannedObjectName?.trim() || object?.name?.trim() || lead.title.trim()).slice(0, 200);
  const address = object && (!blank(object.address) || !blank(object.city))
    ? [object.address, object.city].filter((s) => !blank(s)).join(", ")
    : [lead.address, lead.city].filter((s) => !blank(s)).join(", ");
  const pin = leadPin(lead, object);
  const data = pin
    ? JSON.stringify({ center: [pin.lat, pin.lng], zoom: 18, objPin: { lat: pin.lat, lng: pin.lng, address } })
    : "";
  return { baseName, address, objectId: lead.objectId ?? null, data };
}

/**
 * Zakłada projekt szansy (wołać w transakcji). Kolejny projekt tej samej szansy dostaje
 * sufiks „— wariant N”, gdy nazwa nie została podana.
 */
export function createProjectForLead(
  tx: DbOrTx,
  lead: LeadRow,
  user: Pick<User, "id">,
  opts: { name?: string | null; notes?: string | null } = {}
): MonitoringProject {
  const pre = projectPrefill(tx, lead);
  let name = (opts.name ?? "").trim().slice(0, 200);
  if (!name) {
    const existing = tx
      .select({ id: schema.monitoringProjects.id })
      .from(schema.monitoringProjects)
      .where(eq(schema.monitoringProjects.leadId, lead.id))
      .all().length;
    name = existing > 0 ? `${pre.baseName} — wariant ${existing + 1}` : pre.baseName;
  }
  return tx
    .insert(schema.monitoringProjects)
    .values({
      name,
      address: pre.address,
      notes: (opts.notes ?? "").slice(0, 20000),
      objectId: pre.objectId,
      leadId: lead.id,
      createdBy: user.id,
      data: pre.data,
    })
    .returning()
    .get();
}

// ---------------------------------------------------------------------------
// Prośba o projekt
// ---------------------------------------------------------------------------

export interface LeadProjectRequestJson {
  id: number;
  leadId: number;
  status: LeadProjectRequest["status"];
  note: string | null;
  dueDate: string | null;
  eventId: number | null;
  projectId: number | null;
  requestedBy: { id: number; name: string } | null;
  createdAt: string;
  doneAt: string | null;
}

export function requestJsons(dbx: DbOrTx, rows: LeadProjectRequest[]): LeadProjectRequestJson[] {
  const labels = userLabels(dbx, rows.map((r) => r.requestedBy));
  return rows.map((r) => ({
    id: r.id,
    leadId: r.leadId,
    status: r.status,
    note: r.note,
    dueDate: r.dueDate,
    eventId: r.eventId,
    projectId: r.projectId,
    requestedBy: r.requestedBy != null ? { id: r.requestedBy, name: labels.get(r.requestedBy) ?? `#${r.requestedBy}` } : null,
    createdAt: r.createdAt,
    doneAt: r.doneAt,
  }));
}

/** Ostatnia prośba szansy (dowolny status) albo null. */
export function latestRequest(dbx: DbOrTx, leadId: number): LeadProjectRequest | null {
  return (
    dbx
      .select()
      .from(schema.leadProjectRequests)
      .where(eq(schema.leadProjectRequests.leadId, leadId))
      .orderBy(desc(schema.leadProjectRequests.id))
      .get() ?? null
  );
}

export function pendingRequest(dbx: DbOrTx, leadId: number): LeadProjectRequest | null {
  return (
    dbx
      .select()
      .from(schema.leadProjectRequests)
      .where(and(eq(schema.leadProjectRequests.leadId, leadId), eq(schema.leadProjectRequests.status, "pending")))
      .orderBy(desc(schema.leadProjectRequests.id))
      .get() ?? null
  );
}

/**
 * D3-2 (R4): oczekujące prośby o projekt szansy → `cancelled`, a ich zadania w kalendarzu
 * technicznym (jeszcze nie zrobione/anulowane) → `cancelled`, z wpisem w dzienniku. Woła
 * wycofanie prośby, kosz szansy i przegrana (wcześniej prośba „przeżywała” kosz/przegraną
 * i wisiała technikowi w kalendarzu). Zwraca id anulowanych wydarzeń (do SSE po commicie).
 */
export function closeLeadProjectRequests(
  tx: DbOrTx,
  leadId: number,
  user: User | null | undefined,
  why: string
): { requestIds: number[]; eventIds: number[] } {
  const pending = tx
    .select()
    .from(schema.leadProjectRequests)
    .where(and(eq(schema.leadProjectRequests.leadId, leadId), eq(schema.leadProjectRequests.status, "pending")))
    .all();
  const requestIds: number[] = [];
  const eventIds: number[] = [];
  const now = new Date().toISOString();
  for (const req of pending) {
    tx.update(schema.leadProjectRequests)
      .set({ status: "cancelled", doneBy: user?.id ?? null, doneAt: now })
      .where(eq(schema.leadProjectRequests.id, req.id))
      .run();
    requestIds.push(req.id);
    if (req.eventId == null) continue;
    const ev = tx
      .select({ id: schema.calendarEvents.id, status: schema.calendarEvents.status, objectId: schema.calendarEvents.objectId })
      .from(schema.calendarEvents)
      .where(eq(schema.calendarEvents.id, req.eventId))
      .get();
    if (!ev || ev.status === "done" || ev.status === "cancelled") continue;
    tx.update(schema.calendarEvents)
      .set({ status: "cancelled", updatedBy: user?.id ?? null, updatedByLabel: null, updatedAt: now })
      .where(eq(schema.calendarEvents.id, ev.id))
      .run();
    logActivity(tx, {
      entityType: "calendar_event",
      entityId: ev.id,
      objectId: ev.objectId,
      user: user ?? null,
      action: "updated",
      field: "status",
      oldValue: ev.status,
      newValue: "cancelled",
      summary: `${why} (szansa #${leadId}) — zadanie anulowane`,
    });
    eventIds.push(ev.id);
  }
  return { requestIds, eventIds };
}

/** Usługi szansy jako klucze słownika (aliasy, bez duplikatów). */
export function leadServiceKeys(raw: unknown): string[] {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    const k = normalizeServiceKey(x);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

export interface LeadBrief {
  id: number;
  title: string;
  stage: string;
  kind: string;
  clientName: string;
  clientNip: string;
  objectId: number | null;
  objectName: string | null;
  address: string | null;
  city: string | null;
  mapsUrl: string | null;
  lat: number | null;
  lng: number | null;
  objectKind: string | null;
  services: string[];
  cameraCount: number | null;
  salespersonName: string | null;
}

/** Minimum danych szansy potrzebne technikowi do projektu — BEZ kwot i kontaktów. */
export function leadBrief(dbx: DbOrTx, lead: LeadRow): LeadBrief {
  const contractor =
    lead.contractorId != null
      ? dbx
          .select({ name: schema.contractors.name, nip: schema.contractors.nip })
          .from(schema.contractors)
          .where(eq(schema.contractors.id, lead.contractorId))
          .get()
      : undefined;
  const object =
    lead.objectId != null ? dbx.select().from(schema.objects).where(eq(schema.objects.id, lead.objectId)).get() : undefined;
  const sp =
    lead.salespersonId != null
      ? dbx
          .select({ f: schema.salespeople.firstName, l: schema.salespeople.lastName })
          .from(schema.salespeople)
          .where(eq(schema.salespeople.id, lead.salespersonId))
          .get()
      : undefined;
  const useObj = object && (!blank(object.address) || !blank(object.city));
  const pin = leadPin(lead, object);
  return {
    id: lead.id,
    title: lead.title,
    stage: lead.stage,
    kind: lead.kind,
    clientName: contractor?.name ?? lead.prospectName ?? "",
    clientNip: contractor?.nip ?? lead.prospectNip ?? "",
    objectId: lead.objectId,
    objectName: object?.name ?? lead.plannedObjectName ?? null,
    address: (useObj ? object!.address : lead.address) ?? null,
    city: (useObj ? object!.city : lead.city) ?? null,
    mapsUrl: lead.mapsUrl ?? object?.mapsUrl ?? null,
    lat: pin?.lat ?? null,
    lng: pin?.lng ?? null,
    objectKind: lead.objectKind ?? object?.objectKind ?? null,
    services: leadServiceKeys(lead.services),
    cameraCount: lead.cameraCount ?? null,
    salespersonName: sp ? `${sp.f ?? ""} ${sp.l ?? ""}`.trim() || null : null,
  };
}

/** Szansa po id albo 404 (także szansa w koszu). Bez kontroli zasięgu — tę robi wołający. */
export function liveLead(dbx: DbOrTx, leadId: number): LeadRow {
  const lead = dbx
    .select()
    .from(schema.leads)
    .where(and(eq(schema.leads.id, leadId), isNull(schema.leads.deletedAt)))
    .get();
  if (!lead) throw new ApiError(404, "Szansa nie istnieje");
  return lead;
}


/**
 * Szansa projektu dla `POST /offers/from-monitoring` (biuro/technik): nieusunięta
 * i widoczna dla konta, inaczej `null` (oferta powstaje bez szansy, jak dotąd).
 */
export function projectLeadForOffer(
  dbx: DbOrTx,
  user: (Pick<User, "id" | "role" | "permissions"> & { email?: string | null }) | null | undefined,
  leadId: number | null | undefined
): LeadRow | null {
  if (leadId == null || !user) return null;
  const lead = dbx
    .select()
    .from(schema.leads)
    .where(and(eq(schema.leads.id, leadId), isNull(schema.leads.deletedAt)))
    .get();
  if (!lead || !canSeeLead(user, lead.id, dbx)) return null;
  return lead;
}
