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
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { schema } from "../db/index.js";
import type { LeadProjectRequest, MonitoringProject, User } from "../db/schema.js";
import { logActivity, type DbOrTx } from "./activity-log.js";
import { ApiError } from "./calendar-labels.js";
import { GateError, leadReadiness, loadReadinessInput, missingMessage, type ReadinessItem } from "./lead-readiness.js";
import { normalizeServiceKey, SERVICE_LABELS, type ServiceKey } from "./service-registry.js";
import { parseGoogleMapsUrl } from "./maps-url.js";
import { canSeeLead } from "./sales-scope.js";
import {
  expandPackage,
  normalizeParams,
  parsePackageParams,
  pickSlotVariants,
  qtyFor,
  type ExpandResult,
  type PriceSource,
} from "./offer-packages.js";
import type { OfferPackage, OfferPackageItem } from "../db/schema.js";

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
/**
 * K5 (bughunt 2026-11-K): odmiana „1 kamera / 2–4 kamery / 5 kamer” (22 kamery, 12 kamer) — wspólna dla
 * tekstów widocznych dla klienta (uwagi oferty z projektu). Implementacja w `./pl-plural.ts` (bez zależności,
 * żeby renderer oferty monitoringu i maile nie ciągnęły bazy). Lustro `camerasCount` na froncie.
 */
export { camerasPl } from "./pl-plural.js";

/**
 * K11 (bughunt 2026-11-K): znaczniki czasu projektu zawsze w ISO (`…T…Z`). Wiersze założone przed
 * poprawką mają format SQLite („2026-11-26 20:21:20”, UTC) — w odpowiedziach zamieniamy go na ISO,
 * żeby klient nie porównywał/nie parsował dwóch formatów (przeglądarka czyta format SQLite jako czas lokalny).
 */
export function isoStamp(s: string): string;
export function isoStamp(s: string | null): string | null;
export function isoStamp(s: string | null): string | null {
  if (s == null) return s;
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(" ", "T")}Z` : s;
}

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
    createdAt: isoStamp(p.createdAt),
    updatedAt: isoStamp(p.updatedAt),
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
  const now = new Date().toISOString();
  return tx
    .insert(schema.monitoringProjects)
    .values({
      name,
      address: pre.address,
      notes: (opts.notes ?? "").slice(0, 20000),
      objectId: pre.objectId,
      leadId: lead.id,
      createdBy: user.id,
      updatedBy: user.id,
      data: pre.data,
      // K11: ISO jak każdy późniejszy zapis (domyślne `datetime('now')` dawało inny format)
      createdAt: now,
      updatedAt: now,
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
  /**
   * T2-6 (ekipa T2): dlaczego prośba jest `cancelled` — handlowiec ma to widzieć, a nie ciche „cancelled”.
   * `task_deleted` / `task_cancelled`: technik (kalendarz techniczny) usunął albo anulował zadanie prośby
   * (zamyka je kalendarz/reconcile, `done_by` puste); `withdrawn`: zamknął ją użytkownik (wycofanie handlowca,
   * wygrana szansy). Dla innych statusów `null`.
   */
  cancelReason: "task_deleted" | "task_cancelled" | "withdrawn" | null;
}

/** T2-6: powód zamknięcia anulowanej prośby (patrz `LeadProjectRequestJson.cancelReason`). */
function requestCancelReason(dbx: DbOrTx, r: LeadProjectRequest): LeadProjectRequestJson["cancelReason"] {
  if (r.status !== "cancelled") return null;
  if (r.doneBy != null) return "withdrawn";
  if (r.eventId == null) return "task_deleted";
  const ev = dbx
    .select({ deletedAt: schema.calendarEvents.deletedAt, status: schema.calendarEvents.status })
    .from(schema.calendarEvents)
    .where(eq(schema.calendarEvents.id, r.eventId))
    .get();
  if (!ev || ev.deletedAt != null) return "task_deleted";
  return ev.status === "cancelled" ? "task_cancelled" : "task_deleted";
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
    cancelReason: requestCancelReason(dbx, r),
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

// ---------------------------------------------------------------------------
// J4 (bughunt 2026-11): pakiet rozwijany wartościami z PROJEKTU — bez cichego ucinania
// ---------------------------------------------------------------------------

/**
 * Rozwinięcie pakietu parametrami z projektu (karta szansy i `from-monitoring`).
 *
 * `expandPackage` przycina parametry do widełek pakietu (`min`/`max`) — dla sprzętu to
 * celowe (pakiet „do 16 kamer” ma rejestrator 16-kanałowy i tyle portów), ale po cichu
 * zaniżało też ABONAMENT (projekt 20 kamer → „Monitoring kamery / mies.” × 16). Tu:
 *  - pozycje sprzętu/robocizny zostają policzone dla wartości przyciętej (jak dotąd),
 *  - pozycje ABONAMENTOWE (`billing = monthly`) skalowane przyciętym parametrem dostają
 *    ilość dla RZECZYWISTEJ wartości z projektu,
 *  - każda wartość spoza widełek daje jawne ostrzeżenie w `warnings` (front je pokazuje).
 * Wartości PONIŻEJ `min` (np. 0 kamer przy `min: 1`) wołający obsługuje sam — projekt bez
 * kamer nie rozwija pakietu CCTV w ogóle.
 */
export function expandProjectPackage(
  pkg: Pick<OfferPackage, "mode" | "params" | "name">,
  items: OfferPackageItem[],
  raw: Record<string, number>,
  priceSource: PriceSource
): ExpandResult & { warnings: string[] } {
  const res = expandPackage(pkg, items, raw, priceSource);
  if (pkg.mode === "fixed") return { ...res, warnings: [] };
  const defs = parsePackageParams(pkg.params);
  const clamped = normalizeParams(defs, raw);
  const over = defs.filter((d) => Number.isFinite(raw[d.key]) && raw[d.key] !== clamped[d.key]);
  if (over.length === 0) return { ...res, warnings: [] };

  const warnings = over.map((d) => {
    const range = d.min !== undefined && d.max !== undefined ? `${d.min}–${d.max}` : d.max !== undefined ? `maks. ${d.max}` : `min. ${d.min}`;
    return `${d.label || d.key}: projekt ma ${raw[d.key]}, pakiet „${pkg.name}” obsługuje ${range} — sprzęt policzono dla ${clamped[d.key]}; dobierz pozycje na różnicę ręcznie albo wybierz większy pakiet`;
  });

  // Te same pozycje i ta sama kolejność, co w `expandPackage` (sloty po wartości
  // przyciętej, pominięte ilości ≤ 0) — draft i jego pozycja pakietu idą parami.
  const produced = pickSlotVariants(items, clamped, defs, pkg.mode).filter((it) => qtyFor(it, clamped) > 0);
  if (produced.length === res.drafts.length) {
    const actual = { ...clamped };
    for (const d of over) actual[d.key] = raw[d.key];
    let adjusted = false;
    produced.forEach((it, i) => {
      if (it.billing !== "monthly" || !it.paramKey || !over.some((d) => d.key === it.paramKey)) return;
      const q = qtyFor(it, actual);
      if (q > 0 && q !== res.drafts[i].qty) {
        res.drafts[i] = { ...res.drafts[i], qty: q };
        adjusted = true;
      }
    });
    if (adjusted) warnings.push("Abonament policzono dla rzeczywistej liczby z projektu (ponad widełki pakietu)");
  }
  return { ...res, warnings };
}

// ---------------------------------------------------------------------------
// J11 (bughunt 2026-11): prośba o projekt ↔ zadanie w kalendarzu technicznym
// ---------------------------------------------------------------------------

/**
 * Uzgadnia prośby szansy z ich zadaniami `przygotowanie` w kalendarzu technicznym:
 *  - prośba `pending`, której zadanie ANULOWANO albo USUNIĘTO (FK `event_id` → NULL albo
 *    wiersz zniknął) → `cancelled` — inaczej wisiała „na zawsze”, a nowa prośba dostawała
 *    409 `REQUEST_PENDING`, choć nikt jej nie zrobi,
 *  - prośba `done` (technik założył/podpiął projekt), której zadanie dalej jest
 *    zaplanowane → zadanie `done` (z wpisem w dzienniku wydarzenia).
 *
 * Wołane PRZY ODCZYCIE i PRZED nową prośbą (trasy karty szansy, src/routes/lead-projects.ts)
 * — kod kalendarza (anulowanie/usunięcie zadania) i trasa technika (src/routes/monitoring.ts)
 * są poza tym modułem, więc uzgodnienie jest leniwe. Zwraca id wydarzeń zamkniętych (do SSE
 * po commicie).
 */
export function reconcileLeadProjectRequests(
  tx: DbOrTx,
  leadId: number,
  user: User | null | undefined
): { cancelledRequestIds: number[]; doneEventIds: number[] } {
  const rows = tx
    .select()
    .from(schema.leadProjectRequests)
    .where(and(eq(schema.leadProjectRequests.leadId, leadId), inArray(schema.leadProjectRequests.status, ["pending", "done"])))
    .all();
  const cancelledRequestIds: number[] = [];
  const doneEventIds: number[] = [];
  const now = new Date().toISOString();
  for (const req of rows) {
    const ev =
      req.eventId != null
        ? tx
            .select({
              id: schema.calendarEvents.id,
              status: schema.calendarEvents.status,
              objectId: schema.calendarEvents.objectId,
              deletedAt: schema.calendarEvents.deletedAt,
            })
            .from(schema.calendarEvents)
            .where(eq(schema.calendarEvents.id, req.eventId))
            .get()
        : undefined;
    // R7 (ADV2B-5): kalendarz usuwa wydarzenie MIĘKKO (`deleted_at`) — to też „zadanie usunięte”.
    const evGone = !ev || ev.deletedAt != null;
    if (req.status === "pending") {
      // K4 (bughunt 2026-11-K): prośba z podpiętym projektem czeka na „Gotowe” technika. Zamknięcie jej
      // zadania w kalendarzu („zrobione”) to też jawne oznaczenie — prośba przechodzi w `done`.
      if (!evGone && ev!.status === "done" && req.projectId != null) {
        tx.update(schema.leadProjectRequests)
          .set({ status: "done", doneAt: now })
          .where(eq(schema.leadProjectRequests.id, req.id))
          .run();
        logActivity(tx, {
          entityType: "lead",
          entityId: leadId,
          user: null,
          action: "updated",
          field: "project_request",
          oldValue: "pending",
          newValue: "done",
          summary: "Projekt CCTV gotowy — technik zamknął zadanie w kalendarzu technicznym",
        });
        continue;
      }
      if (!evGone && ev!.status !== "cancelled") continue;
      tx.update(schema.leadProjectRequests)
        .set({ status: "cancelled", doneBy: null, doneAt: now })
        .where(eq(schema.leadProjectRequests.id, req.id))
        .run();
      logActivity(tx, {
        entityType: "lead",
        entityId: leadId,
        user: null,
        action: "updated",
        field: "project_request",
        oldValue: "pending",
        newValue: "cancelled",
        summary: !evGone
          ? "Prośba o projekt CCTV zamknięta — dział techniczny anulował zadanie"
          : "Prośba o projekt CCTV zamknięta — zadanie usunięto z kalendarza technicznego",
      });
      cancelledRequestIds.push(req.id);
      continue;
    }
    // done
    if (evGone || ev!.status === "done" || ev!.status === "cancelled") continue;
    // R7 (ADV2B-12): domykamy zadanie tylko RAZ po oznaczeniu prośby jako zrobionej. Jeśli po `doneAt`
    // zadanie już raz przeszło w `done` (dziennik wydarzenia), a teraz jest otwarte — technik świadomie
    // otworzył je ponownie (poprawki projektu); odczyt karty/listy nie może go zamykać na siłę.
    // L7 (bughunt 2026-11-L): KAŻDA zmiana statusu zadania po `doneAt` (także ponowne otwarcie zadania,
    // które technik zamknął PRZED podpięciem projektu) to stan nowszy niż oznaczenie prośby — nie nadpisujemy.
    const doneSince = (req.doneAt ?? "").replace("T", " ").slice(0, 19);
    const closedOnce = tx
      .select({ id: schema.activityLog.id })
      .from(schema.activityLog)
      .where(
        and(
          eq(schema.activityLog.entityType, "calendar_event"),
          eq(schema.activityLog.entityId, ev!.id),
          eq(schema.activityLog.field, "status"),
          gte(schema.activityLog.createdAt, doneSince)
        )
      )
      .get();
    if (closedOnce) continue;
    const evOpen = ev!;
    tx.update(schema.calendarEvents)
      .set({ status: "done", updatedBy: user?.id ?? null, updatedByLabel: null, updatedAt: now })
      .where(eq(schema.calendarEvents.id, evOpen.id))
      .run();
    logActivity(tx, {
      entityType: "calendar_event",
      entityId: evOpen.id,
      objectId: evOpen.objectId,
      user: user ?? null,
      action: "updated",
      field: "status",
      oldValue: evOpen.status,
      newValue: "done",
      summary: `Prośba o projekt zrealizowana (szansa #${leadId}) — zadanie wykonane`,
    });
    doneEventIds.push(evOpen.id);
  }
  return { cancelledRequestIds, doneEventIds };
}

/**
 * Opis zadania „przygotowanie” prośby o projekt (kalendarz techniczny) — z bieżących danych
 * szansy. Wspólny dla założenia prośby (`POST /leads/:id/project-request`) i dla J11 (c):
 * odświeżenia zadania po zmianie szansy (`syncLeadProjectRequestEvents`).
 */
export function projectRequestDescription(dbx: DbOrTx, lead: LeadRow, requestId: number, note: string | null): string {
  const b = leadBrief(dbx, lead);
  const where = [b.address, b.city].filter(Boolean).join(", ");
  const services = b.services.map((s) => SERVICE_LABELS[s as ServiceKey] ?? s).join(", ");
  return [
    `Prośba o projekt CCTV #${requestId} — szansa #${lead.id} „${lead.title}”.`,
    b.clientName ? `Klient: ${b.clientName}${b.clientNip ? ` (NIP ${b.clientNip})` : ""}` : null,
    b.objectName ? `Obiekt: ${b.objectName}` : null,
    where ? `Adres: ${where}` : null,
    b.mapsUrl ? `Mapa: ${b.mapsUrl}` : null,
    services ? `Usługi: ${services}` : null,
    b.cameraCount != null ? `Kamery (szacunek handlowca): ${b.cameraCount}` : null,
    b.salespersonName ? `Handlowiec: ${b.salespersonName}` : null,
    note ? `\nNotatka: ${note}` : null,
    `\nProjekt zakłada się w Projektach CCTV → „Prośby o projekt”.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Tytuł/lokalizacja zadania prośby — jedna reguła dla założenia i odświeżenia. */
export function projectRequestEventFields(dbx: DbOrTx, lead: LeadRow): { title: string; location: string | null } {
  const b = leadBrief(dbx, lead);
  return {
    title: `Projekt CCTV: ${lead.title}`.slice(0, 300),
    location: [b.address, b.city].filter(Boolean).join(", ") || null,
  };
}

/**
 * J11 (c) (bughunt 2026-11, Ekipa A2): zmiana szansy (tytuł, adres/miasto, obiekt, klient,
 * opiekun, usługi, kamery) po prośbie o projekt dociera do OTWARTEGO zadania technika — tytuł,
 * lokalizacja, opis i obiekt zadania prośby `pending` liczone od nowa z bieżącej szansy.
 * Zadanie zrobione/anulowane zostaje (historia). Wpis w dzienniku wydarzenia tylko przy realnej
 * różnicy. Przegraną i kosz obsługuje `closeLeadProjectRequests` (anulowanie). Zwraca id
 * zmienionych wydarzeń (do SSE po commicie).
 */
export function syncLeadProjectRequestEvents(
  tx: DbOrTx,
  leadId: number,
  user: User | null | undefined,
  /** Szansa SPRZED zapisu — z niej liczymy, co zadanie dostało poprzednio „z szansy” (R7, ADV2B-6). */
  beforeLead: LeadRow
): number[] {
  const lead = tx.select().from(schema.leads).where(eq(schema.leads.id, leadId)).get();
  if (!lead || lead.deletedAt) return [];
  const pending = tx
    .select()
    .from(schema.leadProjectRequests)
    .where(and(eq(schema.leadProjectRequests.leadId, leadId), eq(schema.leadProjectRequests.status, "pending")))
    .all();
  const out: number[] = [];
  const now = new Date().toISOString();
  for (const req of pending) {
    if (req.eventId == null) continue;
    const ev = tx.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, req.eventId)).get();
    if (!ev || ev.deletedAt != null || ev.status === "done" || ev.status === "cancelled") continue;
    const gen = (l: LeadRow) => {
      const f = projectRequestEventFields(tx, l);
      return {
        title: f.title,
        location: f.location,
        description: projectRequestDescription(tx, l, req.id, req.note ?? null),
        objectId: l.objectId ?? null,
      };
    };
    const next = gen(lead);
    const prev = gen(beforeLead);
    /*
     * R7 (ADV2B-6): pole zadania aktualizujemy tylko wtedy, gdy (1) jego źródło w szansie się zmieniło
     * (wartość wygenerowana przed i po zapisie się różni) i (2) zadanie nadal ma POPRZEDNIĄ wartość
     * wygenerowaną — czyli technik go nie poprawiał. Ręczny tytuł/opis technika zostaje.
     */
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
      (k) => prev[k] !== next[k] && (ev[k] ?? null) === prev[k] && (ev[k] ?? null) !== next[k]
    );
    if (changed.length === 0) continue;
    const patch = Object.fromEntries(changed.map((k) => [k, next[k]])) as Partial<typeof next>;
    tx.update(schema.calendarEvents)
      .set({ ...patch, updatedBy: user?.id ?? null, updatedByLabel: null, updatedAt: now })
      .where(eq(schema.calendarEvents.id, ev.id))
      .run();
    logActivity(tx, {
      entityType: "calendar_event",
      entityId: ev.id,
      objectId: changed.includes("objectId") ? next.objectId : ev.objectId,
      user: user ?? null,
      action: "updated",
      summary: `Zadanie zaktualizowane po zmianie szansy #${leadId}${changed.includes("title") ? ` — „${next.title}”` : ""}${
        changed.includes("location") ? ` (${next.location ?? "bez adresu"})` : ""
      }`,
    });
    out.push(ev.id);
  }
  return out;
}
