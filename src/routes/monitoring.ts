import { Hono, type Context } from "hono";
import { db, schema } from "../db/index.js";
import { eq, desc, asc, or, sql, and, inArray, type SQL } from "drizzle-orm";
import type {
  MonitoringProject,
  NewMonitoringProject,
  NewMonitoringPhoto,
  NewMonitoringOverlay,
} from "../db/schema.js";
import { renderOffer } from "../lib/monitoring-offer.js";
import {
  cancelDwgJob,
  createDwgJob,
  getDwgJob,
} from "../services/dwg-import.js";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { bodyLimit } from "hono/body-limit";
import { getUser } from "../middleware/auth.js";
import { ApiError } from "../lib/calendar-labels.js";
import { GateError } from "../lib/lead-readiness.js";
import {
  assertProjectAccess,
  hasFullProjectAccess,
  projectVisibleSql,
  requireProjectMode,
  strictId,
  type ProjectAccessMode,
} from "../lib/monitoring-scope.js";
import {
  createProjectForLead,
  leadBrief,
  leadProjects,
  projectSummaryById,
  projectStats,
  requestJsons,
  liveLead,
  reconcileLeadProjectRequests,
  isoStamp,
} from "../lib/lead-projects.js";
import { publishCalendarChange } from "../lib/calendar-live.js";
import { projectContent, projectContentKey, sanitizeProjectState, sanitizeProjectStateJson, TEXT_LIMITS } from "../lib/monitoring-state.js";
import { DEFAULT_OFFER, parseOffer } from "../lib/monitoring-offer.js";

const app = new Hono();

/*
 * DOSTĘP WIERSZOWY (Pipeline leadów Faza 3, docs/PIPELINE-FAZA-3-KONTRAKT.md §1).
 *
 * `/monitoring` w API_TAB_MAP wpuszcza `technical/projekty` ORAZ `handlowy/leady`.
 * Konto bez klucza Projektów („tryb szansy”) widzi i zmienia WYŁĄCZNIE projekty
 * swoich widocznych szans — KAŻDA trasa niżej woła `assertProjectAccess` (trasy po id
 * zdjęcia/planu/wersji/zadania DWG — po ustaleniu projektu) albo `projectVisibleSql`
 * (listy). Id w ścieżce: wyłącznie cyfry (`{[0-9]+}` + `strictId`), a każdy pierwszy
 * segment, który nie jest cyframi ani słowem trasy, kończy się 404 tutaj.
 */
const ROUTE_WORDS = new Set(["by-object", "pick", "photos", "overlays", "dwg-import", "snapshots", "lead-requests"]);

app.use("*", async (c, next) => {
  const m = /\/monitoring\/([^/]+)/.exec(c.req.path);
  const seg = m?.[1];
  if (seg !== undefined && !/^[0-9]+$/.test(seg) && !ROUTE_WORDS.has(seg)) {
    return c.json({ success: false, error: "Nie znaleziono" }, 404);
  }
  return next();
});

/** Błędy dostępu/walidacji → JSON; reszta → 500 z komunikatem. */
function fail(c: Context, error: unknown) {
  if (error instanceof GateError) {
    return c.json({ success: false, error: error.message, ...error.payload }, error.status);
  }
  if (error instanceof ApiError) return c.json({ success: false, error: error.message }, error.status);
  console.error("Błąd /monitoring:", error);
  return c.json({ success: false, error: "Błąd projektu CCTV" }, 500);
}

const isWrite = (c: Context) => !["GET", "HEAD", "OPTIONS"].includes(c.req.method.toUpperCase());
const modeOf = (c: Context): ProjectAccessMode => (isWrite(c) ? "edit" : "view");

/** Id projektu z `:id` (same cyfry) + kontrola dostępu do wiersza. */
function projectFrom(c: Context, param = "id") {
  return assertProjectAccess(getUser(c), strictId(c.req.param(param)), modeOf(c));
}

/** Projekt, do którego należy wiersz podrzędny (zdjęcie/plan/wersja) + kontrola dostępu. */
function projectOfChild(c: Context, projectId: number | null | undefined, notFound: string) {
  if (projectId == null) throw new ApiError(404, notFound);
  try {
    return assertProjectAccess(getUser(c), projectId, modeOf(c));
  } catch (e) {
    // Wiersz podrzędny cudzego projektu = „nie istnieje” (ten sam komunikat, co brak wiersza).
    if (e instanceof ApiError && e.status === 404) throw new ApiError(404, notFound);
    throw e;
  }
}

/**
 * Sufit dla ciał stanu projektu (autozapis designera i snapshoty): stan niesie
 * zdjęcia/podkłady w base64, więc 2 MB z globalnego limitu (src/routes/index.ts)
 * to za mało — ale bez sufitu jeden PUT zapisywał do bazy dowolną ilość danych.
 * Globalny limiter wpuszcza te trasy do klasy 30 MB; ten jest jawnym
 * ograniczeniem na miejscu, żeby przestawienie tamtego nie otworzyło ich bez limitu.
 */
const STATE_MAX_BYTES = 30 * 1024 * 1024;
const stateBodyLimit = bodyLimit({
  maxSize: STATE_MAX_BYTES,
  onError: (c) => c.json({ success: false, error: "Stan projektu jest za duży (limit 30 MB)" }, 413),
});

/**
 * D3-6 (R4): sufit objętości JEDNEGO projektu — stan + zdjęcia + plany + wersje. Od Fazy 3
 * projekt szansy pisze każdy handlowiec, a limit na żądanie (30 MB) × liczba zdjęć/planów/
 * wersji dawał ≈1 GB+ na projekt. Największy projekt na produkcji ma dziś ~3 MB.
 */
const PROJECT_MAX_BYTES = 80 * 1024 * 1024;

/**
 * D4-3 (R5): objętość liczona od CAŁEGO ładunku projektu — także pola tekstowe (nazwa, adres, notatki,
 * oferta, podpisy zdjęć, nazwy/meta planów, nazwy wersji), nie tylko kolumny `data`.
 * `skip` pomija kolumny, które właśnie są nadpisywane (ich nowa długość idzie w `addBytes`).
 */
function projectBytes(projectId: number, opts: { skipData?: boolean; skipMeta?: boolean } = {}): number {
  const row = db.get<{ n: number | null }>(sql`SELECT
      coalesce((SELECT ${opts.skipData ? sql`0` : sql`length(coalesce(data,''))`}
                     + ${opts.skipMeta ? sql`0` : sql`length(coalesce(name,'')) + length(coalesce(address,'')) + length(coalesce(notes,'')) + length(coalesce(offer,''))`}
                FROM monitoring_projects WHERE id = ${projectId}), 0)
      + coalesce((SELECT sum(length(data) + length(coalesce(caption,''))) FROM monitoring_photos WHERE project_id = ${projectId}), 0)
      + coalesce((SELECT sum(length(data) + length(coalesce(name,'')) + length(coalesce(meta,''))) FROM monitoring_overlays WHERE project_id = ${projectId}), 0)
      + coalesce((SELECT sum(length(data) + length(coalesce(name,''))) FROM monitoring_snapshots WHERE project_id = ${projectId}), 0) AS n`);
  return Number(row?.n ?? 0);
}

/** 400 `PROJECT_TOO_LARGE`, gdy zapis przekroczyłby sufit projektu. */
function assertProjectVolume(projectId: number, addBytes: number, opts: { replacingData?: boolean; replacingMeta?: boolean } = {}): void {
  const total = projectBytes(projectId, { skipData: opts.replacingData, skipMeta: opts.replacingMeta }) + addBytes;
  if (total > PROJECT_MAX_BYTES) {
    throw new GateError(
      400,
      `Projekt przekroczyłby limit ${Math.round(PROJECT_MAX_BYTES / 1024 / 1024)} MB (stan, zdjęcia, plany i wersje razem) — usuń stare wersje albo zbędne zdjęcia/plany`,
      { code: "PROJECT_TOO_LARGE" }
    );
  }
}


/**
 * D4-4 (R5): w trybie szansy USUWANIE (projektu, wersji, zdjęć, planów) tylko na projekcie, który konto
 * samo założyło (`created_by`). Projekt technika podpięty do szansy handlowiec czyta i edytuje (zapis
 * stanu zostaje — tego wymaga współpraca), ale nie kasuje jego wersji (jedyna droga przywrócenia),
 * zdjęć ani planów. Projekt bez `created_by` (sprzed migracji 0125) — fail-closed.
 */
function assertOwnProjectForDelete(c: Context, projectId: number | null | undefined, full?: boolean): void {
  const user = getUser(c);
  if (full ?? hasFullProjectAccess(user, "edit")) return;
  const row =
    projectId == null
      ? undefined
      : db.select({ createdBy: schema.monitoringProjects.createdBy }).from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, projectId)).get();
  if (!row || row.createdBy == null || row.createdBy !== user?.id) {
    throw new GateError(403, "Ten projekt założył ktoś inny (np. dział techniczny) — usunąć z niego wersje, zdjęcia i plany może autor albo dział techniczny", {
      code: "PROJECT_NOT_OWN",
    });
  }
}
const childProjectId = (table: "photos" | "overlays" | "snapshots", childId: number): number | null => {
  const t = table === "photos" ? schema.monitoringPhotos : table === "overlays" ? schema.monitoringOverlays : schema.monitoringSnapshots;
  return db.select({ projectId: t.projectId }).from(t).where(eq(t.id, childId)).get()?.projectId ?? null;
};

/**
 * Obiekt z kartoteki podpięty pod projekt — tyle, ile potrzebuje lista projektów
 * i sekcja na karcie obiektu (reszta kartoteki siedzi za kluczem `objects`).
 */
type ProjectObject = { id: number; name: string; address: string | null; city: string | null };

/** Ile podpowiedzi obiektów wraca do pickera (jak w draftach umów). */
const PICK_LIMIT = 30;

/** Kolumny obiektu do JOIN-a — jedno miejsce, żeby lista i detal zwracały to samo. */
const OBJECT_COLUMNS = {
  id: schema.objects.id,
  name: schema.objects.name,
  address: schema.objects.address,
  city: schema.objects.city,
} as const;

/**
 * LEFT JOIN bez dopasowania daje w drizzle komplet kolumn z NULL-ami, a nie
 * `null` w miejscu całego obiektu — front chce jednego albo drugiego, więc
 * spłaszczamy to tutaj.
 */
function joinedObject(row: { [K in keyof ProjectObject]: ProjectObject[K] | null } | null): ProjectObject | null {
  if (!row || row.id === null || row.name === null) return null;
  return { id: row.id, name: row.name, address: row.address, city: row.city };
}

/**
 * AUTORSTWO (docs/PROJEKTY-LISTA-PORZADKI.md): `updated_by` + `updated_at` ustawiamy przy KAŻDYM zapisie, który
 * zmienia projekt — stan z designera (w tym przywrócenie wersji i scalenie zmian, bo obie idą przez PUT /:id/data),
 * metadane/oferta/obiekt (PUT /:id), podpięcie do szansy, zdjęcia i plany. NIE ruszają ich: odczyty, zapis
 * identycznego stanu (`unchanged`), wersje i kopie automatyczne (POST/PUT/DELETE /snapshots), import DWG (sam job).
 */
function touchedBy(c: Context): { updatedAt: string; updatedBy: number | null } {
  return { updatedAt: new Date().toISOString(), updatedBy: getUser(c)?.id ?? null };
}
function touchProject(c: Context, projectId: number | null | undefined): void {
  if (projectId == null) return;
  db.update(schema.monitoringProjects).set(touchedBy(c)).where(eq(schema.monitoringProjects.id, projectId)).run();
}

type UserRef = { id: number; name: string } | null;
type ProjectLead = { id: number; title: string; clientName: string | null; deleted: boolean };

/**
 * Dane do listy, których nie ma w samym wierszu: nazwy autora i ostatnio edytującego, szansa (tytuł + klient)
 * i liczba ofert z projektu. Jedno zapytanie na rodzaj (16–kilkaset projektów — bez stronicowania).
 * Usunięty użytkownik: FK `ON DELETE SET NULL` → `null` (front pokazuje „—”).
 */
function listExtras(projects: MonitoringProject[]) {
  const uniq = (xs: (number | null | undefined)[]) => [...new Set(xs.filter((n): n is number => typeof n === "number"))];
  const userIds = uniq(projects.flatMap((p) => [p.createdBy, p.updatedBy]));
  const users = new Map<number, string>(
    userIds.length
      ? db
          .select({ id: schema.users.id, name: schema.users.displayName, email: schema.users.email })
          .from(schema.users)
          .where(inArray(schema.users.id, userIds))
          .all()
          .map((u) => [u.id, u.name?.trim() || u.email] as const)
      : []
  );
  const leadIds = uniq(projects.map((p) => p.leadId));
  const leads = new Map<number, ProjectLead>(
    leadIds.length
      ? db
          .select({
            id: schema.leads.id,
            title: schema.leads.title,
            prospectName: schema.leads.prospectName,
            contractorName: schema.contractors.name,
            deletedAt: schema.leads.deletedAt,
          })
          .from(schema.leads)
          .leftJoin(schema.contractors, eq(schema.leads.contractorId, schema.contractors.id))
          .where(inArray(schema.leads.id, leadIds))
          .all()
          // P4 (test 2026-11-28): szansa w KOSZU — bez tytułu i klienta (front dopisuje „(w koszu)”). Żywa szansa:
          // tytuł i klient widoczne także dla kont bez kluczy handlowych — świadoma decyzja, patrz PROJEKTY-LISTA-PORZADKI.md.
          .map((l) =>
            l.deletedAt != null
              ? ([l.id, { id: l.id, title: "Szansa usunięta", clientName: null, deleted: true }] as const)
              : ([l.id, { id: l.id, title: l.title, clientName: l.contractorName ?? l.prospectName ?? null, deleted: false }] as const)
          )
      : []
  );
  const ids = projects.map((p) => p.id);
  const offers = new Map<number, number>(
    ids.length
      ? db
          .select({ pid: schema.offers.monitoringProjectId, n: sql<number>`count(*)` })
          .from(schema.offers)
          .where(inArray(schema.offers.monitoringProjectId, ids))
          .groupBy(schema.offers.monitoringProjectId)
          .all()
          .filter((r): r is { pid: number; n: number } => r.pid != null)
          .map((r) => [r.pid, Number(r.n)] as const)
      : []
  );
  const ref = (id: number | null | undefined): UserRef => (id != null && users.has(id) ? { id, name: users.get(id)! } : null);
  return (p: MonitoringProject) => {
    // Projekt nigdy nie edytowany (np. założony z karty szansy, gdzie `updated_by` zostaje puste) — ostatnio „edytował” autor.
    const editorId = p.updatedBy ?? (p.updatedAt === p.createdAt ? p.createdBy : null);
    return {
      createdByUser: ref(p.createdBy),
      updatedByUser: ref(editorId),
      lead: p.leadId != null ? leads.get(p.leadId) ?? null : null,
      offersCount: offers.get(p.id) ?? 0,
    };
  };
}

// Podsumowanie stanu projektu do listy (bez odsyłania pełnego JSON-a)
function withCounts(p: MonitoringProject, object: ProjectObject | null = null) {
  let cameras = 0,
    points = 0,
    zones = 0,
    cables = 0,
    pinAddress = "";
  try {
    const d = JSON.parse(p.data);
    cameras = Array.isArray(d.cameras) ? d.cameras.length : 0;
    points = Array.isArray(d.points) ? d.points.length : 0;
    zones = Array.isArray(d.zones) ? d.zones.length : 0;
    cables = Array.isArray(d.cables) ? d.cables.length : 0;
    pinAddress = d.objPin && typeof d.objPin.address === "string" ? d.objPin.address : "";
  } catch {
    /* pusty/uszkodzony stan — zostają zera */
  }
  const { data: _data, offer: _offer, ...rest } = p;
  // K11 (bughunt 2026-11-K): znaczniki w jednym formacie (ISO) — także dla wierszy sprzed poprawki
  return { ...rest, createdAt: isoStamp(rest.createdAt), updatedAt: isoStamp(rest.updatedAt), object, cameras, points, zones, cables, pinAddress };
}

/**
 * `objectId` z ciała żądania: liczba = podpięcie pod obiekt z kartoteki,
 * `null` (albo pusty string z formularza) = odpięcie, BRAK klucza = bez zmian.
 * Rozróżnienie null/undefined jest tu istotne, bo PUT zapisuje tylko te pola,
 * które przyszły — inaczej każda edycja nazwy odpinałaby projekt od obiektu.
 */
async function parseObjectId(
  body: Record<string, unknown>
): Promise<{ value?: number | null; error?: string }> {
  if (!(body && typeof body === "object" && "objectId" in body)) return {};
  const raw = body.objectId;
  if (raw === null || raw === "") return { value: null };
  const id = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return { error: "Nieprawidłowy identyfikator obiektu" };
  }
  const [object] = await db
    .select({ id: schema.objects.id })
    .from(schema.objects)
    .where(eq(schema.objects.id, id));
  if (!object) return { error: "Obiekt nie istnieje" };
  return { value: id };
}

/** Ciało JSON albo 400 (zamiast 500 na śmieciach). */
async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const b = await c.req.json();
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("not object");
    return b as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "Nieprawidłowy JSON");
  }
}

/** Kolumny projektu bez ciężkiego stanu — dla list. */
function listWhere(c: Context, extra?: SQL): SQL | undefined {
  const scope = projectVisibleSql(getUser(c), "view");
  if (scope && extra) return and(scope, extra);
  return scope ?? extra;
}

// Lista projektów (tryb szansy: tylko projekty widocznych szans)
app.get("/", async (c) => {
  try {
    const rows = await db
      .select({ project: schema.monitoringProjects, object: OBJECT_COLUMNS })
      .from(schema.monitoringProjects)
      .leftJoin(schema.objects, eq(schema.monitoringProjects.objectId, schema.objects.id))
      .where(listWhere(c))
      .orderBy(desc(schema.monitoringProjects.updatedAt));
    const extras = listExtras(rows.map((r) => r.project));
    return c.json({
      success: true,
      data: rows.map((r) => ({ ...withCounts(r.project, joinedObject(r.object)), ...extras(r.project) })),
    });
  } catch (error) {
    return fail(c, error);
  }
});

/**
 * Projekty JEDNEGO obiektu — sekcja „Projekty CCTV" na karcie obiektu.
 * Stoi PRZED trasami z gołym `/:id`, żeby czytelnie było widać, że `by-object`
 * to stały człon ścieżki, a nie identyfikator projektu. Tryb szansy: zawężone.
 */
app.get("/by-object/:objectId{[0-9]+}", async (c) => {
  try {
    // Trasa przyjmuje same cyfry (`{[0-9]+}`); 0 = 400 jak dotąd.
    const objectId = Number(c.req.param("objectId"));
    if (!Number.isSafeInteger(objectId) || objectId <= 0) {
      throw new ApiError(400, "Nieprawidłowy identyfikator obiektu");
    }
    const rows = await db
      .select({ project: schema.monitoringProjects, object: OBJECT_COLUMNS })
      .from(schema.monitoringProjects)
      .leftJoin(schema.objects, eq(schema.monitoringProjects.objectId, schema.objects.id))
      .where(listWhere(c, eq(schema.monitoringProjects.objectId, objectId)))
      .orderBy(desc(schema.monitoringProjects.updatedAt));
    const extras = listExtras(rows.map((r) => r.project));
    return c.json({
      success: true,
      data: { items: rows.map((r) => ({ ...withCounts(r.project, joinedObject(r.object)), ...extras(r.project) })) },
    });
  } catch (error) {
    return fail(c, error);
  }
});

/**
 * Wyszukiwarka obiektów do pickera w formularzu projektu (wzór
 * `/contracts/drafts/pick/objects`): własny lekki endpoint pod prefiksem
 * `/monitoring` znaczy, że projektant z samym kluczem `technical/projekty`
 * podepnie projekt pod obiekt, nie mając dostępu do całej kartoteki.
 * Tryb szansy: 403 — to cała kartoteka obiektów, a obiekt projektu szansy
 * bierze się z szansy.
 */
app.get("/pick/objects", async (c) => {
  try {
    if (!requireProjectMode(getUser(c), "view")) {
      throw new ApiError(403, "Wybór obiektu z kartoteki — tylko z kluczem Projekty");
    }
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const pattern = `%${q}%`;
    const rows = await db
      .select({ ...OBJECT_COLUMNS, contractorName: schema.contractors.name })
      .from(schema.objects)
      .leftJoin(schema.contractors, eq(schema.objects.contractorId, schema.contractors.id))
      .where(
        q
          ? or(
              sql`lower(${schema.objects.name}) like ${pattern}`,
              sql`lower(coalesce(${schema.objects.address}, '')) like ${pattern}`,
              sql`lower(coalesce(${schema.objects.city}, '')) like ${pattern}`,
              sql`lower(coalesce(${schema.contractors.name}, '')) like ${pattern}`
            )
          : undefined
      )
      .orderBy(asc(sql`lower(${schema.objects.name})`))
      .limit(PICK_LIMIT);
    return c.json({ success: true, data: { items: rows } });
  } catch (error) {
    return fail(c, error);
  }
});

// ---------------------------------------------------------------------------
// Prośby handlowców o projekt (technik; tryb pełny). §3 kontraktu Fazy 3.
// ---------------------------------------------------------------------------

/** Tylko tryb pełny (`technical/projekty`) — handlowiec ma swoje trasy pod `/leads`. */
function requireTechnical(c: Context, mode: ProjectAccessMode): void {
  if (!hasFullProjectAccess(getUser(c), mode)) {
    requireProjectMode(getUser(c), mode); // 403 „brak dostępu”, gdy konto nie ma żadnego trybu
    throw new ApiError(403, "Prośby o projekt obsługuje dział techniczny (klucz Projekty)");
  }
}

function requestBrief(r: typeof schema.leadProjectRequests.$inferSelect) {
  const lead = db.select().from(schema.leads).where(eq(schema.leads.id, r.leadId)).get();
  const [json] = requestJsons(db, [r]);
  return {
    ...json,
    lead: lead ? leadBrief(db, lead) : null,
    projects: lead
      ? leadProjects(db, lead.id).map((p) => ({ id: p.id, name: p.name, cameras: projectStats(p.data).cameras }))
      : [],
  };
}

/**
 * J11 (bughunt 2026-11, Ekipa A2): uzgodnienie prośby z zadaniem technika PRZED odczytem listy —
 * prośba `pending`, której zadanie anulowano/usunięto, przechodzi w `cancelled` (technik nie widzi
 * jej jako „do zrobienia”), a prośba `done` zamyka wiszące zadanie. Tylko szanse z rozjazdem
 * (jedno zapytanie), sygnał SSE dla zamkniętych zadań po commicie.
 */
function reconcileRequests(c: Context, leadIds?: number[]): void {
  const ids =
    leadIds ??
    db
      .all<{ leadId: number }>(
        sql`SELECT DISTINCT r.lead_id AS leadId
              FROM lead_project_requests r
              JOIN leads l ON l.id = r.lead_id AND l.deleted_at IS NULL
              LEFT JOIN calendar_events e ON e.id = r.event_id
             WHERE (r.status = 'pending' AND (e.id IS NULL OR e.status = 'cancelled' OR e.deleted_at IS NOT NULL
                    OR (e.status = 'done' AND r.project_id IS NOT NULL)))
                OR (r.status = 'done' AND e.id IS NOT NULL AND e.status NOT IN ('done', 'cancelled'))`
      )
      .map((r) => r.leadId);
  if (ids.length === 0) return;
  const user = getUser(c);
  const doneEventIds = db.transaction((tx) => ids.flatMap((id) => reconcileLeadProjectRequests(tx, id, user).doneEventIds));
  if (doneEventIds.length) {
    publishCalendarChange({ department: "technical", kind: "updated", eventIds: doneEventIds, actorUserId: user?.id ?? null });
  }
}

app.get("/lead-requests", async (c) => {
  try {
    requireTechnical(c, "view");
    reconcileRequests(c);
    const status = c.req.query("status") ?? "pending";
    if (!["pending", "all"].includes(status)) throw new ApiError(400, "Parametr status: pending albo all");
    const conds: SQL[] = [];
    if (status === "pending") conds.push(eq(schema.leadProjectRequests.status, "pending"));
    const ev = c.req.query("eventId");
    if (ev !== undefined) {
      if (!/^[0-9]+$/.test(ev)) throw new ApiError(400, "Parametr eventId: liczba");
      conds.push(eq(schema.leadProjectRequests.eventId, Number(ev)));
    }
    // Szanse w koszu nie wracają (prośba „wisi”, ale nie ma czego projektować).
    conds.push(
      inArray(
        schema.leadProjectRequests.leadId,
        db.select({ id: schema.leads.id }).from(schema.leads).where(sql`${schema.leads.deletedAt} IS NULL`)
      )
    );
    const rows = db
      .select()
      .from(schema.leadProjectRequests)
      .where(and(...conds))
      .orderBy(desc(schema.leadProjectRequests.id))
      .limit(200)
      .all();
    return c.json({ success: true, data: { items: rows.map(requestBrief) } });
  } catch (error) {
    return fail(c, error);
  }
});

function requestRow(c: Context) {
  const rid = strictId(c.req.param("rid"), "Prośba nie istnieje");
  const r = db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, rid)).get();
  if (!r) throw new ApiError(404, "Prośba nie istnieje");
  return r;
}

app.get("/lead-requests/:rid{[0-9]+}", async (c) => {
  try {
    requireTechnical(c, "view");
    const r0 = requestRow(c);
    liveLead(db, r0.leadId); // szansa w koszu = 404
    reconcileRequests(c, [r0.leadId]); // J11: stan prośby/zadania uzgodniony przed odczytem
    const r = db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, r0.id)).get() ?? r0;
    return c.json({ success: true, data: requestBrief(r) });
  } catch (error) {
    return fail(c, error);
  }
});

/**
 * Technik zakłada projekt dla szansy z prośby (bez `projectId`) albo podpina istniejący
 * projekt (bez szansy albo już tej szansy). Prośba zostaje `pending` do POST …/done (K4). Bez prośby technik NIE
 * podepnie projektu pod szansę — inaczej dowolny projekt trafiałby do cudzego lejka.
 */
app.post("/lead-requests/:rid{[0-9]+}/project", async (c) => {
  try {
    requireTechnical(c, "edit");
    const user = getUser(c);
    const r0 = requestRow(c);
    const body = await jsonBody(c).catch(() => ({}) as Record<string, unknown>);
    let attachId: number | null = null;
    if (body.projectId !== undefined && body.projectId !== null && body.projectId !== "") {
      if (typeof body.projectId !== "number" || !Number.isSafeInteger(body.projectId) || body.projectId <= 0) {
        throw new ApiError(400, "Nieprawidłowy identyfikator projektu");
      }
      attachId = body.projectId;
    }
    const name = typeof body.name === "string" ? body.name : null;
    /*
     * K4 (bughunt 2026-11-K, ekipa K2): założenie / podpięcie projektu NIE zamyka prośby ani zadania. Projekt
     * zostaje podpięty, prośba zostaje `pending` („w przygotowaniu” u handlowca), a zadanie technika otwarte,
     * dopóki technik nie oznaczy projektu jako gotowego (POST …/done) albo nie zamknie zadania w kalendarzu.
     * Wcześniej samo założenie PUSTEGO projektu oznaczało prośbę jako gotową, zamykało zadanie i handlowiec
     * widział „Technik przygotował projekt … 0 kamer”. Dawna flaga `keepOpen` jest IGNOROWANA (zachowanie
     * „zostaw otwartą” jest teraz jedynym) — stare karty, które ją wysyłają, działają bez zmian.
     */
    const result = db.transaction((tx) => {
      // Ponowny odczyt w transakcji — równoległe „Załóż projekt” nie zrobią dwóch zmian statusu po cichu.
      const r = tx.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, r0.id)).get();
      if (!r) throw new ApiError(404, "Prośba nie istnieje");
      // L5 (bughunt 2026-11-L): prośbę zamyka nie tylko handlowiec — także usunięcie/anulowanie zadania
      // (wtedy `done_by` jest puste) i wygrana/przegrana/kosz szansy. Komunikat mówi, co się stało.
      if (r.status === "cancelled") {
        throw new GateError(
          409,
          r.doneBy == null
            ? "Prośba o projekt jest zamknięta, bo jej zadanie anulowano albo usunięto z kalendarza technicznego — przywróć zadanie albo poproś handlowca o nową prośbę"
            : "Prośba o projekt jest zamknięta (wycofana przez handlowca albo szansa została zamknięta) — kolejny projekt handlowiec zamawia nową prośbą",
          { code: "REQUEST_CANCELLED" }
        );
      }
      // W3-1 (R4): prośba zrealizowana nie przyjmuje kolejnych projektów — inaczej jedna stara
      // prośba na stałe otwierała podpinanie dowolnych projektów pod szansę. Wyjątek: ponowne
      // podpięcie TEGO SAMEGO projektu (podwójny klik) — idempotentnie, bez zmian.
      if (r.status === "done") {
        if (attachId != null && attachId === r.projectId) return { projectId: attachId, changed: false };
        throw new GateError(409, "Prośba jest już zrealizowana — kolejny projekt handlowiec zamawia nową prośbą", {
          code: "REQUEST_DONE",
        });
      }
      // K4: prośba w toku z już podpiętym projektem — ponowne „Załóż” / podpięcie tego samego = ten sam projekt
      // (podwójny klik, druga karta); inny projekt → 409 (jeden projekt na prośbę, jak przy `done`).
      if (r.projectId != null) {
        if (attachId == null || attachId === r.projectId) return { projectId: r.projectId, changed: false };
        throw new GateError(409, "Do tej prośby jest już podpięty projekt — otwórz go i oznacz jako gotowy", {
          code: "REQUEST_HAS_PROJECT",
        });
      }
      const lead = liveLead(tx, r.leadId);
      // D3-2 (R4): przegrana szansa = zamknięta (prośbę zamyka też sama przegrana).
      if (lead.stage === "przegrany") {
        throw new GateError(409, "Szansa jest przegrana — projekt nie jest już potrzebny", { code: "LEAD_CLOSED" });
      }
      let projectId: number;
      if (attachId != null) {
        const p = tx.select().from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, attachId)).get();
        if (!p) throw new ApiError(404, "Projekt nie istnieje");
        if (p.leadId != null && p.leadId !== lead.id) {
          throw new GateError(409, "Projekt należy już do innej szansy", { code: "PROJECT_OF_OTHER_LEAD" });
        }
        // W3-1 (R4): wyłącznie projekt bez obiektu albo projekt TEGO SAMEGO obiektu co szansa —
        // projekt cudzego obiektu dałby handlowcowi wgląd (i zapis) w dane obiektu spoza portfela.
        if (p.objectId != null && p.objectId !== lead.objectId) {
          throw new GateError(409, "Projekt dotyczy innego obiektu niż szansa — podepnij projekt bez obiektu albo tego samego obiektu", {
            code: "PROJECT_OF_OTHER_OBJECT",
          });
        }
        // D4-6 (R5): projekt BEZ obiektu i bez szansy (luźny projekt techniczny — może dotyczyć innego klienta)
        // wolno podpiąć tylko, gdy założył go ten technik albo powstał po prośbie (czyli dla niej).
        if (p.objectId == null && p.leadId == null && p.createdBy !== user.id) {
          const fresh = tx.get<{ ok: number }>(
            sql`SELECT julianday(${p.createdAt}) >= julianday(${r.createdAt}) AS ok`
          );
          if (!fresh?.ok) {
            throw new GateError(409, "Ten projekt bez obiektu założył ktoś inny przed prośbą — podepnij projekt tego obiektu, własny albo załóż nowy", {
              code: "PROJECT_NOT_ATTACHABLE",
            });
          }
        }
        tx.update(schema.monitoringProjects)
          .set({
            leadId: lead.id,
            objectId: p.objectId ?? lead.objectId ?? null,
            ...touchedBy(c),
          })
          .where(eq(schema.monitoringProjects.id, p.id))
          .run();
        projectId = p.id;
      } else {
        projectId = createProjectForLead(tx, lead, user, { name }).id;
      }
      tx.update(schema.leadProjectRequests).set({ projectId }).where(eq(schema.leadProjectRequests.id, r.id)).run();
      // Zadanie zamknięte w kalendarzu jeszcze przed podpięciem projektu = technik już skończył — uzgodnienie
      // (J11/K4) przeniesie wtedy prośbę w `done`; przy otwartym zadaniu nic nie zmienia.
      const { doneEventIds } = reconcileLeadProjectRequests(tx, lead.id, user);
      return { projectId, changed: true, doneEventIds };
    });
    if ("doneEventIds" in result && result.doneEventIds?.length) {
      publishCalendarChange({ department: "technical", kind: "updated", eventIds: result.doneEventIds, actorUserId: user.id });
    }
    const r = db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, r0.id)).get()!;
    return c.json(
      { success: true, data: { project: projectSummaryById(db, result.projectId), request: requestJsons(db, [r])[0] } },
      result.changed ? 201 : 200
    );
  } catch (error) {
    return fail(c, error);
  }
});

/** K4: projekt ma jakąkolwiek treść (kamery, punkty, obszary, kable) — inaczej „Gotowe” pyta o potwierdzenie. */
function projectHasContent(raw: string | null | undefined): boolean {
  try {
    const d = JSON.parse(raw ?? "") as Record<string, unknown> | null;
    if (!d || typeof d !== "object") return false;
    return ["cameras", "points", "zones", "cables"].some((k) => Array.isArray(d[k]) && (d[k] as unknown[]).length > 0);
  } catch {
    return false;
  }
}

/**
 * K4 (bughunt 2026-11-K): technik oznacza projekt prośby jako gotowy → prośba `done`, zadanie w kalendarzu
 * technicznym zamknięte (to samo uzgodnienie co przy J11). Pusty projekt (bez kamer i elementów) → 409
 * `PROJECT_EMPTY`, chyba że `force: true` (świadome przekazanie pustego). Prośba bez projektu → 409
 * `REQUEST_NO_PROJECT`. Prośba już zrobiona → 200 bez zmian (podwójny klik).
 */
app.post("/lead-requests/:rid{[0-9]+}/done", async (c) => {
  try {
    requireTechnical(c, "edit");
    const user = getUser(c);
    const r0 = requestRow(c);
    const body = await jsonBody(c).catch(() => ({}) as Record<string, unknown>);
    const force = body.force === true;
    const result = db.transaction((tx) => {
      const r = tx.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, r0.id)).get();
      if (!r) throw new ApiError(404, "Prośba nie istnieje");
      if (r.status === "done") return { changed: false as const };
      if (r.status === "cancelled") {
        throw new GateError(409, "Prośba o projekt jest już zamknięta — nie można jej oznaczyć jako gotowej", { code: "REQUEST_CANCELLED" });
      }
      liveLead(tx, r.leadId); // szansa w koszu = 404
      if (r.projectId == null) {
        throw new GateError(409, "Najpierw załóż albo podepnij projekt — dopiero wtedy można go oznaczyć jako gotowy", {
          code: "REQUEST_NO_PROJECT",
        });
      }
      const p = tx.select({ data: schema.monitoringProjects.data }).from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, r.projectId)).get();
      if (!force && !projectHasContent(p?.data)) {
        throw new GateError(409, "Projekt jest pusty (bez kamer i elementów) — dorysuj go albo potwierdź przekazanie pustego", {
          code: "PROJECT_EMPTY",
        });
      }
      tx.update(schema.leadProjectRequests)
        .set({ status: "done", doneBy: user.id, doneAt: new Date().toISOString() })
        .where(eq(schema.leadProjectRequests.id, r.id))
        .run();
      const { doneEventIds } = reconcileLeadProjectRequests(tx, r.leadId, user);
      return { changed: true as const, doneEventIds };
    });
    if (result.changed && result.doneEventIds.length) {
      publishCalendarChange({ department: "technical", kind: "updated", eventIds: result.doneEventIds, actorUserId: user.id });
    }
    const r = db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, r0.id)).get()!;
    return c.json({
      success: true,
      data: { project: r.projectId != null ? projectSummaryById(db, r.projectId) : null, request: requestJsons(db, [r])[0] },
    });
  } catch (error) {
    return fail(c, error);
  }
});

// Nowy projekt (tryb pełny; projekt szansy zakłada się z karty szansy)
app.post("/", async (c) => {
  try {
    const user = getUser(c);
    if (!requireProjectMode(user, "edit")) {
      throw new ApiError(403, "Projekt szansy zakłada się z karty szansy");
    }
    const body = await jsonBody(c);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      return c.json({ success: false, error: "Nazwa jest wymagana" }, 400);
    }
    const objectId = await parseObjectId(body);
    if (objectId.error) {
      return c.json({ success: false, error: objectId.error }, 400);
    }
    // `leadId` z ciała jest IGNOROWANY — szansę podpinają trasy prośby / karty szansy.
    const nowIso = new Date().toISOString();
    const [project] = await db
      .insert(schema.monitoringProjects)
      .values({
        name,
        address: typeof body.address === "string" ? body.address.trim() : "",
        notes: typeof body.notes === "string" ? body.notes : "",
        objectId: objectId.value ?? null,
        createdBy: user.id,
        updatedBy: user.id,
        // K11: ISO od założenia (domyślne `datetime('now')` dawało inny format niż każdy zapis)
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning();
    return c.json({ success: true, data: withCounts(project, await loadObject(project.objectId)) }, 201);
  } catch (error) {
    return fail(c, error);
  }
});

/** Obiekt podpięty pod projekt — dociągany po zapisie, żeby odpowiedź była pełna. */
async function loadObject(objectId: number | null): Promise<ProjectObject | null> {
  if (!objectId) return null;
  const [object] = await db.select(OBJECT_COLUMNS).from(schema.objects).where(eq(schema.objects.id, objectId));
  return joinedObject(object ?? null);
}

// Pojedynczy projekt (z pełnym stanem — dla designera)
app.get("/:id{[0-9]+}", async (c) => {
  try {
    const { id } = projectFrom(c);
    const [row] = await db
      .select({ project: schema.monitoringProjects, object: OBJECT_COLUMNS })
      .from(schema.monitoringProjects)
      .leftJoin(schema.objects, eq(schema.monitoringProjects.objectId, schema.objects.id))
      .where(eq(schema.monitoringProjects.id, id));
    if (!row) {
      return c.json({ success: false, error: "Projekt nie istnieje" }, 404);
    }
    const ver = stateVersion(row.project.data);
    versionCache.set(id, { updatedAt: row.project.updatedAt, dataVersion: ver });
    return c.json({
      success: true,
      data: {
        ...row.project,
        createdAt: isoStamp(row.project.createdAt),
        updatedAt: isoStamp(row.project.updatedAt),
        object: joinedObject(row.object),
        dataVersion: ver,
        // Cichy podpis w designerze („zapis z 12:30 — Jan Kowalski”); usunięty użytkownik / brak = null.
        updatedByName: listExtras([row.project])(row.project).updatedByUser?.name ?? null,
        ...dataSaveSignature(row.project),
      },
    });
  } catch (error) {
    return fail(c, error);
  }
});

/**
 * K3 (bughunt 2026-11-K): LEKKI odczyt wersji stanu — designer pyta co ~20 s (i przy powrocie do karty),
 * czy ktoś inny nie zapisał projektu; przy czystym stanie lokalnym wczytuje nową wersję po cichu.
 * Bez kolumny `data` w odpowiedzi. Skrót treści liczymy raz na zmianę `updated_at` (cache w pamięci) —
 * każdy zapis stanu zmienia `updated_at` (PUT /:id/data, PUT /:id, podpięcie do szansy), więc wpis
 * z tym samym `updated_at` jest aktualny. Ta sama kontrola dostępu co GET /:id.
 */
const versionCache = new Map<number, { updatedAt: string; dataVersion: string }>();

/**
 * P3 (test 2026-11-28): kto i kiedy ostatnio zapisał STAN (PUT /:id/data) — do komunikatu designera „Wczytano
 * zmiany innej osoby”. `updated_by` przestawia też zdjęcie/plan/metadane, więc podpis z niego potrafił wskazać
 * osobę, która tylko dodała zdjęcie. Bez migracji: znacznik w pamięci, ważny wyłącznie gdy jego `updatedAt` = bieżące
 * `updated_at` projektu (ostatnie dotknięcie BYŁO zapisem stanu). Inaczej (późniejsze zdjęcie, restart serwera)
 * → null i designer pokazuje komunikat bez nazwiska i godziny — lepiej brak podpisu niż błędny.
 */
const lastDataSave = new Map<number, { updatedAt: string; updatedBy: number | null }>();
function dataSaveSignature(p: MonitoringProject): { dataSavedAt: string | null; dataSavedByName: string | null } {
  const hit = lastDataSave.get(p.id);
  if (!hit || hit.updatedAt !== p.updatedAt) return { dataSavedAt: null, dataSavedByName: null };
  const u =
    hit.updatedBy != null
      ? db.select({ name: schema.users.displayName, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, hit.updatedBy)).get()
      : undefined;
  return { dataSavedAt: isoStamp(p.updatedAt), dataSavedByName: u ? u.name?.trim() || u.email : null };
}
app.get("/:id{[0-9]+}/version", async (c) => {
  try {
    const { id } = projectFrom(c);
    const head = db
      .select({ updatedAt: schema.monitoringProjects.updatedAt })
      .from(schema.monitoringProjects)
      .where(eq(schema.monitoringProjects.id, id))
      .get();
    if (!head) return c.json({ success: false, error: "Projekt nie istnieje" }, 404);
    let hit = versionCache.get(id);
    if (!hit || hit.updatedAt !== head.updatedAt) {
      const row = db
        .select({ data: schema.monitoringProjects.data, updatedAt: schema.monitoringProjects.updatedAt })
        .from(schema.monitoringProjects)
        .where(eq(schema.monitoringProjects.id, id))
        .get();
      if (!row) return c.json({ success: false, error: "Projekt nie istnieje" }, 404);
      hit = { updatedAt: row.updatedAt, dataVersion: stateVersion(row.data) };
      if (versionCache.size > 2000) versionCache.clear();
      versionCache.set(id, hit);
    }
    c.header("Cache-Control", "no-store");
    return c.json({ success: true, data: { id, dataVersion: hit.dataVersion, updatedAt: isoStamp(hit.updatedAt) } });
  } catch (error) {
    return fail(c, error);
  }
});

/**
 * J2 (bughunt 2026-11-J): znacznik wersji STANU projektu (kolumna `data`) do optymistycznej kontroli
 * współbieżności autozapisu — bez migracji: skrót treści, a nie `updated_at` (ten zmienia też edycja nazwy/
 * adresu w PUT /:id, która nie koliduje ze stanem designera). Ten sam stan = ten sam znacznik.
 */
function stateVersion(data: string | null | undefined): string {
  // ADV2-D1 (R8): skrót TREŚCI — bez pól widokowych (kadr mapy, podkład, zwinięcia listy; `projectContent`).
  // Samo przesunięcie mapy nie zmienia wersji, więc nie wywołuje konfliktu u drugiej osoby.
  return contentVersion(projectContentKey(data));
}
function contentVersion(contentKey: string): string {
  return createHash("sha1").update(contentKey).digest("hex").slice(0, 16);
}
/** Znacznik sprzed R8 (sha1 całej kolumny) — karty otwarte przed wdrożeniem wysyłają jeszcze taki `base`. */
function legacyStateVersion(data: string | null | undefined): string {
  return createHash("sha1").update(data ?? "").digest("hex").slice(0, 16);
}

// Edycja metadanych (nazwa / adres / notatki)
app.put("/:id{[0-9]+}", async (c) => {
  try {
    const access = projectFrom(c);
    const id = access.id;
    const body = await jsonBody(c);
    const updates: Partial<NewMonitoringProject> = {};
    // D4-3 (R5): limity długości pól tekstowych (wcześniej 20 MB notatek i 10 MB oferty przechodziło).
    const tooLong = (v: string, max: number, label: string) => {
      if (v.length > max) throw new ApiError(400, `${label}: maksymalnie ${max.toLocaleString("pl-PL")} znaków`);
      return v;
    };
    if (typeof body.name === "string" && body.name.trim()) {
      updates.name = tooLong(body.name.trim(), TEXT_LIMITS.short, "Nazwa projektu");
    }
    if (typeof body.address === "string") updates.address = tooLong(body.address.trim(), TEXT_LIMITS.short, "Adres");
    if (typeof body.notes === "string") updates.notes = tooLong(body.notes, TEXT_LIMITS.notes, "Notatki");
    if (body.offer !== undefined) {
      // D4-1 (R5): oferta = tylko znane pola tekstowe (liczba/obiekt w polu → 400 zamiast późniejszego 500 na GET /offer).
      if (typeof body.offer !== "object" || body.offer === null || Array.isArray(body.offer)) {
        throw new ApiError(400, "Nieprawidłowe pole: offer");
      }
      const raw = body.offer as Record<string, unknown>;
      const offer: Record<string, string> = {};
      for (const k of Object.keys(DEFAULT_OFFER)) {
        const v = raw[k];
        if (v === undefined || v === null) continue;
        if (typeof v !== "string") throw new ApiError(400, `Nieprawidłowe pole oferty: ${k} (oczekiwany tekst)`);
        offer[k] = tooLong(v, TEXT_LIMITS.offerField, `Oferta — ${k}`);
      }
      updates.offer = tooLong(JSON.stringify(offer), TEXT_LIMITS.offer, "Oferta");
    }
    const cur = db
      .select({
        name: schema.monitoringProjects.name,
        address: schema.monitoringProjects.address,
        notes: schema.monitoringProjects.notes,
        offer: schema.monitoringProjects.offer,
        objectId: schema.monitoringProjects.objectId,
      })
      .from(schema.monitoringProjects)
      .where(eq(schema.monitoringProjects.id, id))
      .get();
    if (updates.name !== undefined || updates.address !== undefined || updates.notes !== undefined || updates.offer !== undefined) {
      const len = (v: string | null | undefined) => (v ?? "").length;
      const metaLen =
        len(updates.name ?? cur?.name) + len(updates.address ?? cur?.address) + len(updates.notes ?? cur?.notes) + len(updates.offer ?? cur?.offer);
      assertProjectVolume(id, metaLen, { replacingMeta: true });
    }
    const objectId = await parseObjectId(body);
    if (objectId.error) {
      return c.json({ success: false, error: objectId.error }, 400);
    }
    if (objectId.value !== undefined) {
      // Tryb szansy: obiekt projektu bierze się z szansy — podpięcie dowolnego obiektu
      // z kartoteki odsłaniałoby w odpowiedzi jego nazwę i adres (IDOR).
      if (!access.full && objectId.value !== access.objectId) {
        throw new ApiError(403, "Obiekt projektu szansy zmienia się na szansie");
      }
      updates.objectId = objectId.value;
    }
    // `leadId` z ciała jest IGNOROWANY (patrz POST /).
    // Autorstwo: zapis bez faktycznej zmiany (np. formularz zapisany bez edycji) nie przestawia „ostatnio edytował”
    // ani daty zmiany — inaczej samo otwarcie i zamknięcie okna oferty robiłoby z czytelnika edytującego.
    // P1 (test 2026-11-28): ofertę porównujemy PO normalizacji (`parseOffer`: '' / null / brak pola = domyślne) —
    // „Generuj ofertę” na projekcie bez zapisanej oferty wysyła domyślne pola i to nie jest edycja.
    if (cur && updates.offer !== undefined && JSON.stringify(parseOffer(updates.offer)) === JSON.stringify(parseOffer(cur.offer))) {
      delete updates.offer;
    }
    const changed =
      !cur || (Object.keys(updates) as (keyof typeof updates)[]).some((k) => (updates[k] ?? null) !== ((cur as Record<string, unknown>)[k] ?? null));
    const [project] = changed
      ? await db
          .update(schema.monitoringProjects)
          .set({ ...updates, ...touchedBy(c) })
          .where(eq(schema.monitoringProjects.id, id))
          .returning()
      : await db.select().from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, id));
    if (!project) {
      return c.json({ success: false, error: "Projekt nie istnieje" }, 404);
    }
    return c.json({ success: true, data: withCounts(project, await loadObject(project.objectId)) });
  } catch (error) {
    return fail(c, error);
  }
});

// Autozapis stanu z designera — body to pełny obiekt stanu (JSON)
//
// J2: `?base=<dataVersion>` (z GET /:id albo poprzedniej odpowiedzi PUT) = wersja, na której designer pracował.
// Rozjazd z bieżącą → 409 `VERSION_CONFLICT` z aktualnym znacznikiem (designer pyta: wczytaj / nadpisz).
// Brak `base` (stare karty sprzed poprawki, skrypty) → przyjęte jak dotąd (zgodność wsteczna).
// J3: stan identyczny z zapisanym (po normalizacji) → 200 bez zapisu i bez ruszania `updated_at`.
// ADV2-D1 (R8): „identyczny” = ta sama TREŚĆ (bez pól widokowych) — PUT różniący się tylko kadrem/podkładem
// nic nie zapisuje (ani `updated_at`, ani `dataVersion`) i nigdy nie daje 409. Widok trafia do bazy przy okazji
// prawdziwej zmiany (designer pamięta go też lokalnie per projekt).
// J14: `info` ponad limit → 400 `INFO_TOO_LONG` zamiast cichego obcięcia przez sanitizer.
app.put("/:id{[0-9]+}/data", stateBodyLimit, async (c) => {
  try {
    const { id } = projectFrom(c);
    let state: unknown;
    try {
      state = await c.req.json();
    } catch {
      return c.json({ success: false, error: "Nieprawidłowy JSON" }, 400);
    }
    if (typeof state !== "object" || state === null || Array.isArray(state)) {
      return c.json({ success: false, error: "Nieprawidłowy stan projektu" }, 400);
    }
    const info = (state as Record<string, unknown>).info;
    if (typeof info === "string" && info.length > TEXT_LIMITS.info) {
      return c.json(
        {
          success: false,
          code: "INFO_TOO_LONG",
          limit: TEXT_LIMITS.info,
          error: `Opis obiektu: maksymalnie ${TEXT_LIMITS.info.toLocaleString("pl-PL")} znaków (jest ${info.length.toLocaleString("pl-PL")}) — skróć opis`,
        },
        400
      );
    }
    const baseRaw = c.req.query("base") ?? c.req.header("x-data-version");
    const base = typeof baseRaw === "string" && /^[0-9a-f]{16}$/.test(baseRaw) ? baseRaw : null;
    // K4-1 (R5): typy pól (liczby, id, kolory, znane klucze) normalizowane na serwerze — każde konto, każdy tryb.
    const clean = sanitizeProjectState(state);
    const dataJson = JSON.stringify(clean);
    const newKey = JSON.stringify(projectContent(clean));
    // Odczyt bieżącej wersji i zapis bez `await` pomiędzy — better-sqlite3 jest synchroniczny, więc dwa
    // równoległe PUT-y nie przeplotą się między sprawdzeniem a zapisem.
    const cur = db
      .select({ data: schema.monitoringProjects.data, updatedAt: schema.monitoringProjects.updatedAt })
      .from(schema.monitoringProjects)
      .where(eq(schema.monitoringProjects.id, id))
      .get();
    if (!cur) {
      return c.json({ success: false, error: "Projekt nie istnieje" }, 404);
    }
    const curKey = projectContentKey(cur.data);
    const curVersion = contentVersion(curKey);
    if (cur.data === dataJson || curKey === newKey) {
      return c.json({ success: true, dataVersion: curVersion, updatedAt: isoStamp(cur.updatedAt), unchanged: true });
    }
    if (base && base !== curVersion && base !== legacyStateVersion(cur.data)) {
      return c.json(
        {
          success: false,
          code: "VERSION_CONFLICT",
          error: "Projekt został w międzyczasie zmieniony w innej karcie albo przez inną osobę",
          dataVersion: curVersion,
          updatedAt: isoStamp(cur.updatedAt),
        },
        409
      );
    }
    assertProjectVolume(id, dataJson.length, { replacingData: true });
    const { updatedAt, updatedBy } = touchedBy(c);
    const project = db
      .update(schema.monitoringProjects)
      .set({ data: dataJson, updatedAt, updatedBy })
      .where(eq(schema.monitoringProjects.id, id))
      .returning({ id: schema.monitoringProjects.id })
      .get();
    if (!project) {
      return c.json({ success: false, error: "Projekt nie istnieje" }, 404);
    }
    versionCache.set(id, { updatedAt, dataVersion: contentVersion(newKey) });
    if (lastDataSave.size > 2000) lastDataSave.clear();
    lastDataSave.set(id, { updatedAt, updatedBy });
    return c.json({ success: true, dataVersion: contentVersion(newKey), updatedAt });
  } catch (error) {
    return fail(c, error);
  }
});

// Gotowa oferta HTML — otwierana w nowej karcie; ?download=1 wymusza pobranie
app.get("/:id{[0-9]+}/offer", async (c) => {
  try {
    const { id } = projectFrom(c);
    const [project] = await db
      .select()
      .from(schema.monitoringProjects)
      .where(eq(schema.monitoringProjects.id, id));
    if (!project) {
      return c.json({ success: false, error: "Projekt nie istnieje" }, 404);
    }
    const photos = await db
      .select()
      .from(schema.monitoringPhotos)
      .where(eq(schema.monitoringPhotos.projectId, id))
      .orderBy(
        asc(schema.monitoringPhotos.sortOrder),
        asc(schema.monitoringPhotos.id)
      );
    const html = renderOffer(project, photos);
    if (c.req.query("download")) {
      const slug =
        project.name
          .toLowerCase()
          .replace(/[^a-z0-9ąćęłńóśźż]+/gi, "-")
          .replace(/^-|-$/g, "") || "projekt";
      c.header(
        "Content-Disposition",
        `attachment; filename="oferta-${encodeURIComponent(slug)}.html"`
      );
    }
    return c.html(html);
  } catch (error) {
    return fail(c, error);
  }
});

/**
 * Miniatura projektu = pierwsze zdjęcie z wizji (designer nie robi zrzutów mapy).
 * Bajty obrazu z data-URL; 404, gdy projekt nie ma zdjęć.
 */
app.get("/:id{[0-9]+}/thumbnail", async (c) => {
  try {
    const { id } = projectFrom(c);
    const photo = db
      .select({ data: schema.monitoringPhotos.data })
      .from(schema.monitoringPhotos)
      .where(eq(schema.monitoringPhotos.projectId, id))
      .orderBy(asc(schema.monitoringPhotos.sortOrder), asc(schema.monitoringPhotos.id))
      .limit(1)
      .get();
    const m = photo ? /^data:(image\/(?:jpeg|png|webp));base64,(.*)$/s.exec(photo.data) : null;
    if (!m) return c.json({ success: false, error: "Brak miniatury" }, 404);
    c.header("Content-Type", m[1]);
    c.header("Cache-Control", "private, max-age=300");
    c.header("X-Content-Type-Options", "nosniff");
    return c.body(new Uint8Array(Buffer.from(m[2], "base64")));
  } catch (error) {
    return fail(c, error);
  }
});

// --- Zdjęcia z wizji (do galerii w ofercie) ---

app.get("/:id{[0-9]+}/photos", async (c) => {
  try {
    const { id } = projectFrom(c);
    const photos = await db
      .select()
      .from(schema.monitoringPhotos)
      .where(eq(schema.monitoringPhotos.projectId, id))
      .orderBy(
        asc(schema.monitoringPhotos.sortOrder),
        asc(schema.monitoringPhotos.id)
      );
    return c.json({ success: true, data: photos });
  } catch (error) {
    return fail(c, error);
  }
});

app.post("/:id{[0-9]+}/photos", async (c) => {
  try {
    const { id } = projectFrom(c);
    const body = await jsonBody(c);
    const data = typeof body.data === "string" ? body.data : "";
    // D3-10 (R4): sygnatura bajtów jak przy planach — nagłówek data-URL nie wystarcza.
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data) || !overlayImageSignatureOk(data)) {
      return c.json({ success: false, error: "Nieprawidłowe zdjęcie" }, 400);
    }
    if (data.length > 4_000_000) {
      return c.json(
        { success: false, error: "Zdjęcie za duże (max ~3 MB po kompresji)" },
        400
      );
    }
    assertProjectVolume(id, data.length);
    // Compute the next sort_order inside the INSERT so the read-modify-write
    // is a single atomic statement — concurrent uploads can't collide on it.
    const [photo] = await db
      .insert(schema.monitoringPhotos)
      .values({
        projectId: id,
        caption: typeof body.caption === "string" ? body.caption.trim().slice(0, TEXT_LIMITS.short) : "",
        attention: body.attention === true,
        sortOrder: sql<number>`(SELECT COALESCE(max(sort_order), 0) + 1 FROM monitoring_photos WHERE project_id = ${id})`,
        data,
      })
      .returning();
    touchProject(c, id);
    return c.json({ success: true, data: photo }, 201);
  } catch (error) {
    return fail(c, error);
  }
});

function photoProject(c: Context): number {
  const photoId = strictId(c.req.param("photoId"), "Zdjęcie nie istnieje");
  const row = db
    .select({ projectId: schema.monitoringPhotos.projectId })
    .from(schema.monitoringPhotos)
    .where(eq(schema.monitoringPhotos.id, photoId))
    .get();
  projectOfChild(c, row?.projectId, "Zdjęcie nie istnieje");
  return photoId;
}

app.put("/photos/:photoId{[0-9]+}", async (c) => {
  try {
    const photoId = photoProject(c);
    const body = await jsonBody(c);
    const updates: Partial<NewMonitoringPhoto> = {};
    if (typeof body.caption === "string") {
      // D4-3 (R5): podpis ≤ 500 znaków (było 10 MB × liczba zdjęć).
      if (body.caption.trim().length > TEXT_LIMITS.short) throw new ApiError(400, `Podpis: maksymalnie ${TEXT_LIMITS.short} znaków`);
      updates.caption = body.caption.trim();
    }
    if (typeof body.attention === "boolean") updates.attention = body.attention;
    if (typeof body.sortOrder === "number") updates.sortOrder = body.sortOrder;
    if (Object.keys(updates).length === 0) {
      return c.json({ success: false, error: "Brak zmian" }, 400);
    }
    // P2 (test 2026-11-28): zapis bez zmiany treści (ten sam podpis / „uwaga” / kolejność) nie rusza wiersza
    // ani autorstwa projektu.
    const before = db.select().from(schema.monitoringPhotos).where(eq(schema.monitoringPhotos.id, photoId)).get();
    if (!before) {
      return c.json({ success: false, error: "Zdjęcie nie istnieje" }, 404);
    }
    const photoChanged = (Object.keys(updates) as (keyof typeof updates)[]).some((k) => updates[k] !== before[k]);
    if (!photoChanged) return c.json({ success: true, data: before });
    const [photo] = await db
      .update(schema.monitoringPhotos)
      .set(updates)
      .where(eq(schema.monitoringPhotos.id, photoId))
      .returning();
    if (!photo) {
      return c.json({ success: false, error: "Zdjęcie nie istnieje" }, 404);
    }
    touchProject(c, photo.projectId);
    return c.json({ success: true, data: photo });
  } catch (error) {
    return fail(c, error);
  }
});

app.delete("/photos/:photoId{[0-9]+}", async (c) => {
  try {
    const photoId = photoProject(c);
    const photoProjectId = childProjectId("photos", photoId);
    assertOwnProjectForDelete(c, photoProjectId);
    const [photo] = await db
      .delete(schema.monitoringPhotos)
      .where(eq(schema.monitoringPhotos.id, photoId))
      .returning({ id: schema.monitoringPhotos.id });
    if (!photo) {
      return c.json({ success: false, error: "Zdjęcie nie istnieje" }, 404);
    }
    touchProject(c, photoProjectId);
    return c.json({ success: true, data: null });
  } catch (error) {
    return fail(c, error);
  }
});

app.get("/:id{[0-9]+}/overlays", async (c) => {
  try {
    const { id } = projectFrom(c);
    const overlays = await db
      .select()
      .from(schema.monitoringOverlays)
      .where(eq(schema.monitoringOverlays.projectId, id))
      .orderBy(
        asc(schema.monitoringOverlays.sortOrder),
        asc(schema.monitoringOverlays.id)
      );
    return c.json({ success: true, data: overlays });
  } catch (error) {
    return fail(c, error);
  }
});

/**
 * Plan (podkład) to data-URL obrazu. Sam regex sprawdza tylko nagłówek — tu
 * dodatkowo: zdekodowane pierwsze bajty muszą mieć sygnaturę zadeklarowanego
 * typu (JPEG FF D8 FF, PNG 89 50 4E 47, WebP RIFF....WEBP). Front zawsze
 * wysyła WebP (docs/PROJEKTY-PLANY-GRAFICZNE.md).
 */
function overlayImageSignatureOk(dataUrl: string): boolean {
  const m = /^data:image\/(jpeg|png|webp);base64,/.exec(dataUrl);
  if (!m) return false;
  const head = Buffer.from(dataUrl.slice(m[0].length, m[0].length + 24), "base64");
  if (m[1] === "jpeg") return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  if (m[1] === "png")
    return head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  return (
    head.length >= 12 &&
    head.toString("latin1", 0, 4) === "RIFF" &&
    head.toString("latin1", 8, 12) === "WEBP"
  );
}

app.post("/:id{[0-9]+}/overlays", async (c) => {
  try {
    const { id } = projectFrom(c);
    const body = await jsonBody(c);
    const data = typeof body.data === "string" ? body.data : "";
    if (
      !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data) ||
      !overlayImageSignatureOk(data)
    ) {
      return c.json({ success: false, error: "Nieprawidłowy plan" }, 400);
    }
    if (data.length > 8_000_000) {
      return c.json({ success: false, error: "Plan za duży (max ~6 MB)" }, 400);
    }
    assertProjectVolume(id, data.length);
    const swLat = body.swLat;
    const swLng = body.swLng;
    const neLat = body.neLat;
    const neLng = body.neLng;
    if (
      typeof swLat !== "number" || !Number.isFinite(swLat) ||
      typeof swLng !== "number" || !Number.isFinite(swLng) ||
      typeof neLat !== "number" || !Number.isFinite(neLat) ||
      typeof neLng !== "number" || !Number.isFinite(neLng)
    ) {
      return c.json({ success: false, error: "Brak współrzędnych planu" }, 400);
    }
    // Compute the next sort_order inside the INSERT so the read-modify-write
    // is a single atomic statement — concurrent uploads can't collide on it.
    const [overlay] = await db
      .insert(schema.monitoringOverlays)
      .values({
        projectId: id,
        name: typeof body.name === "string" ? body.name.trim().slice(0, TEXT_LIMITS.short) : "",
        data,
        swLat,
        swLng,
        neLat,
        neLng,
        rotation: typeof body.rotation === "number" ? body.rotation : 0,
        opacity: typeof body.opacity === "number" ? body.opacity : 0.7,
        meta:
          typeof body.meta === "string" && body.meta.length <= 2000
            ? body.meta
            : null,
        visible: true,
        locked: body.locked === true,
        sortOrder: sql<number>`(SELECT COALESCE(max(sort_order), 0) + 1 FROM monitoring_overlays WHERE project_id = ${id})`,
      })
      .returning();
    touchProject(c, id);
    return c.json({ success: true, data: overlay }, 201);
  } catch (error) {
    return fail(c, error);
  }
});

/** P2: pola planu będące stanem widoku — ich zmiana nie robi z nikogo „ostatnio edytującego” projekt. */
const OVERLAY_VIEW_FIELDS = new Set<string>(["visible", "opacity"]);

function overlayProject(c: Context): number {
  const overlayId = strictId(c.req.param("overlayId"), "Plan nie istnieje");
  const row = db
    .select({ projectId: schema.monitoringOverlays.projectId })
    .from(schema.monitoringOverlays)
    .where(eq(schema.monitoringOverlays.id, overlayId))
    .get();
  projectOfChild(c, row?.projectId, "Plan nie istnieje");
  return overlayId;
}

app.put("/overlays/:overlayId{[0-9]+}", async (c) => {
  try {
    const overlayId = overlayProject(c);
    const body = await jsonBody(c);
    const updates: Partial<NewMonitoringOverlay> = {};
    const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
    if (typeof body.name === "string") {
      if (body.name.trim().length > TEXT_LIMITS.short) throw new ApiError(400, `Nazwa planu: maksymalnie ${TEXT_LIMITS.short} znaków`);
      updates.name = body.name.trim();
    }
    if (fin(body.swLat)) updates.swLat = body.swLat;
    if (fin(body.swLng)) updates.swLng = body.swLng;
    if (fin(body.neLat)) updates.neLat = body.neLat;
    if (fin(body.neLng)) updates.neLng = body.neLng;
    if (typeof body.rotation === "number") updates.rotation = body.rotation;
    if (typeof body.opacity === "number")
      updates.opacity = Math.min(1, Math.max(0, body.opacity));
    if (typeof body.visible === "boolean") updates.visible = body.visible;
    if (typeof body.locked === "boolean") updates.locked = body.locked;
    if (typeof body.sortOrder === "number") updates.sortOrder = body.sortOrder;
    if (body.meta === null) updates.meta = null;
    else if (typeof body.meta === "string" && body.meta.length <= 2000)
      updates.meta = body.meta;
    if (Object.keys(updates).length === 0) {
      return c.json({ success: false, error: "Brak zmian" }, 400);
    }
    /*
     * P2 (test 2026-11-28): autorstwo projektu (`touchProject`) tylko przy zmianie TREŚCI planu — położenie, obrót,
     * nazwa, kolejność, blokada, metadane kalibracji. `visible` (oczko na liście planów) i `opacity` (suwak
     * przezroczystości) to stan widoku: designer zapisuje je w wierszu planu (wspólne dla wszystkich), ale ukrycie
     * planu, żeby lepiej widzieć mapę, nie jest edycją projektu. Zapis identycznych wartości — bez UPDATE.
     */
    const before = db.select().from(schema.monitoringOverlays).where(eq(schema.monitoringOverlays.id, overlayId)).get();
    if (!before) {
      return c.json({ success: false, error: "Plan nie istnieje" }, 404);
    }
    const diff = (Object.keys(updates) as (keyof typeof updates)[]).filter((k) => updates[k] !== before[k]);
    if (!diff.length) return c.json({ success: true, data: before });
    const [overlay] = await db
      .update(schema.monitoringOverlays)
      .set(updates)
      .where(eq(schema.monitoringOverlays.id, overlayId))
      .returning();
    if (!overlay) {
      return c.json({ success: false, error: "Plan nie istnieje" }, 404);
    }
    if (diff.some((k) => !OVERLAY_VIEW_FIELDS.has(k))) touchProject(c, overlay.projectId);
    return c.json({ success: true, data: overlay });
  } catch (error) {
    return fail(c, error);
  }
});

// --- Import DWG: asynchroniczny job konwersji (LibreDWG + ezdxf + resvg) ---

const DWG_MAX_BYTES = 30 * 1024 * 1024;

app.post("/:id{[0-9]+}/dwg-import", async (c) => {
  try {
    const { id } = projectFrom(c);
    const len = parseInt(c.req.header("content-length") || "0");
    if (len > DWG_MAX_BYTES + 64 * 1024) {
      return c.json({ success: false, error: "Plik za duży (max 30 MB)" }, 413);
    }
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File) || !/\.dwg$/i.test(file.name)) {
      return c.json({ success: false, error: "Prześlij plik .dwg (pole 'file')" }, 400);
    }
    if (file.size > DWG_MAX_BYTES) {
      return c.json({ success: false, error: "Plik za duży (max 30 MB)" }, 413);
    }
    const buf = Buffer.from(await file.arrayBuffer());
    // sygnatura DWG: "AC10xx"
    if (!buf.subarray(0, 2).equals(Buffer.from("AC"))) {
      return c.json({ success: false, error: "To nie wygląda na plik DWG" }, 400);
    }
    const job = createDwgJob(id, file.name, buf);
    return c.json({ success: true, data: { jobId: job.id } }, 201);
  } catch (error) {
    return fail(c, error);
  }
});

/**
 * Zadanie DWG należy do projektu (`job.projectId`) — dostęp liczy się z projektu.
 * Cudze / nieznane / wygasłe zadanie = 404 „Zadanie nie istnieje”.
 */
function dwgJobFor(c: Context) {
  const job = getDwgJob(c.req.param("jobId") ?? "");
  if (!job) throw new ApiError(404, "Zadanie nie istnieje");
  projectOfChild(c, job.projectId, "Zadanie nie istnieje");
  return job;
}

app.get("/dwg-import/:jobId", (c) => {
  try {
    const job = dwgJobFor(c);
    return c.json({
      success: true,
      data: {
        stage: job.stage,
        stageLabel: job.stageLabel,
        progress: job.progress,
        error: job.error ?? null,
        result: job.result
          ? { meta: job.result.meta, pngBytes: job.result.pngBytes }
          : null,
      },
    });
  } catch (error) {
    return fail(c, error);
  }
});

app.get("/dwg-import/:jobId/image", async (c) => {
  try {
    const job = dwgJobFor(c);
    if (!job.result) {
      return c.json({ success: false, error: "Obraz nie jest gotowy" }, 404);
    }
    try {
      const png = await readFile(job.result.pngPath);
      c.header("Content-Type", "image/png");
      c.header("Cache-Control", "no-store");
      return c.body(new Uint8Array(png)); // PNG ~1-4 MB — bufor zamiast streamu (prostota)
    } catch {
      return c.json({ success: false, error: "Obraz wygasł" }, 410);
    }
  } catch (error) {
    return fail(c, error);
  }
});

app.delete("/dwg-import/:jobId", (c) => {
  try {
    const job = dwgJobFor(c);
    cancelDwgJob(job.id);
    return c.json({ success: true, data: null });
  } catch (error) {
    return fail(c, error);
  }
});

app.delete("/overlays/:overlayId{[0-9]+}", async (c) => {
  try {
    const overlayId = overlayProject(c);
    const overlayProjectId = childProjectId("overlays", overlayId);
    assertOwnProjectForDelete(c, overlayProjectId);
    const [overlay] = await db
      .delete(schema.monitoringOverlays)
      .where(eq(schema.monitoringOverlays.id, overlayId))
      .returning({ id: schema.monitoringOverlays.id });
    if (!overlay) {
      return c.json({ success: false, error: "Plan nie istnieje" }, 404);
    }
    touchProject(c, overlayProjectId);
    return c.json({ success: true, data: null });
  } catch (error) {
    return fail(c, error);
  }
});

// --- Nazwane wersje (snapshoty) stanu projektu ---

const MAX_SNAPSHOTS_PER_PROJECT = 30;
/**
 * T2-2 (ekipa T2): wersje AUTOMATYCZNE — kopie odkładane przez designer przy rozstrzyganiu konfliktu („Moja wersja przed
 * wczytaniem cudzej…”, „Wersja innej osoby sprzed nadpisania…”). Nie liczą się do limitu wersji nazwanych ręcznie
 * (MAX_SNAPSHOTS_PER_PROJECT) i mają własny limit z ROTACJĄ: przy pełnej puli usuwana jest najstarsza automatyczna —
 * kopia konfliktowa nigdy nie przestaje się zapisywać po cichu, a ręcznie nazwane wersje są nietykalne.
 * Rozpoznanie bez migracji: `auto:true` w POST i nazwa z jednym z prefiksów; wersja przemianowana przez użytkownika
 * (inna nazwa) staje się zwykłą wersją ręczną i wypada z rotacji.
 */
export const MAX_AUTO_SNAPSHOTS_PER_PROJECT = 20;
export const AUTO_SNAPSHOT_PREFIXES = [
  "Moja wersja przed wczytaniem cudzej",
  "Wersja innej osoby sprzed nadpisania",
  "Moja wersja przed scaleniem",
] as const;
export const isAutoSnapshotName = (name: string | null | undefined): boolean =>
  typeof name === "string" && AUTO_SNAPSHOT_PREFIXES.some((p) => name.startsWith(p));
/**
 * D3 (T3-7): kopię automatyczną rozpoznaje ZNACZNIK zapisany na początku kolumny `data` (bez migracji), a nie sama nazwa —
 * ręczna wersja nazwana jak kopia („Moja wersja przed scaleniem — WAŻNA”) nie jest rotowana ani oznaczana jako automatyczna.
 * Znacznik to pierwszy klucz obiektu JSON (`{"__autoSnapshot":1,…}`), więc rozpoznanie to porównanie prefiksu (SQL `substr`),
 * bez parsowania dużych stanów. Przy odczycie (GET wersji) znacznik jest zdejmowany — designer dostaje dokładnie zapisany stan.
 * Zmiana nazwy kopii zdejmuje znacznik (staje się wersją ręczną — jak w T2).
 */
export const AUTO_SNAPSHOT_MARK = '{"__autoSnapshot":1';
export function markAutoSnapshotData(data: string): string {
  if (data.startsWith(AUTO_SNAPSHOT_MARK) || !data.startsWith("{")) return data;
  const rest = data.slice(1).trimStart();
  return rest.startsWith("}") ? `${AUTO_SNAPSHOT_MARK}}` : `${AUTO_SNAPSHOT_MARK},${rest}`;
}
export function unmarkAutoSnapshotData(data: string): string {
  if (!data.startsWith(AUTO_SNAPSHOT_MARK)) return data;
  const rest = data.slice(AUTO_SNAPSHOT_MARK.length);
  return rest.startsWith(",") ? `{${rest.slice(1)}` : `{${rest.trimStart()}`;
}
const autoMarkSql = sql<number>`substr(${schema.monitoringSnapshots.data}, 1, ${AUTO_SNAPSHOT_MARK.length}) = ${AUTO_SNAPSHOT_MARK}`;

// Lekka lista — bez pola data (pełny stan bywa duży)
app.get("/:id{[0-9]+}/snapshots", async (c) => {
  try {
    const { id } = projectFrom(c);
    const snapshots = await db
      .select({
        id: schema.monitoringSnapshots.id,
        name: schema.monitoringSnapshots.name,
        createdAt: schema.monitoringSnapshots.createdAt,
        autoMark: autoMarkSql,
      })
      .from(schema.monitoringSnapshots)
      .where(eq(schema.monitoringSnapshots.projectId, id))
      .orderBy(
        desc(schema.monitoringSnapshots.createdAt),
        desc(schema.monitoringSnapshots.id)
      );
    return c.json({ success: true, data: snapshots.map(({ autoMark, ...s }) => ({ ...s, auto: !!autoMark })) });
  } catch (error) {
    return fail(c, error);
  }
});

function snapshotProject(c: Context): number {
  const snapshotId = strictId(c.req.param("snapshotId"), "Wersja nie istnieje");
  const row = db
    .select({ projectId: schema.monitoringSnapshots.projectId })
    .from(schema.monitoringSnapshots)
    .where(eq(schema.monitoringSnapshots.id, snapshotId))
    .get();
  projectOfChild(c, row?.projectId, "Wersja nie istnieje");
  return snapshotId;
}

// Pełny rekord z data — do przywrócenia stanu w designerze
app.get("/snapshots/:snapshotId{[0-9]+}", async (c) => {
  try {
    const snapshotId = snapshotProject(c);
    const [snapshot] = await db
      .select()
      .from(schema.monitoringSnapshots)
      .where(eq(schema.monitoringSnapshots.id, snapshotId));
    if (!snapshot) {
      return c.json({ success: false, error: "Wersja nie istnieje" }, 404);
    }
    const auto = snapshot.data.startsWith(AUTO_SNAPSHOT_MARK);
    return c.json({ success: true, data: { ...snapshot, data: unmarkAutoSnapshotData(snapshot.data), auto } });
  } catch (error) {
    return fail(c, error);
  }
});

app.post("/:id{[0-9]+}/snapshots", async (c) => {
  try {
    const { id } = projectFrom(c);
    const body = await jsonBody(c);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      return c.json({ success: false, error: "Nazwa wersji jest wymagana" }, 400);
    }
    if (name.length > TEXT_LIMITS.short) {
      return c.json({ success: false, error: `Nazwa wersji: maksymalnie ${TEXT_LIMITS.short} znaków` }, 400);
    }
    // data: JSON stanu projektu — jako string albo obiekt (jak PUT /:id/data); K4-1 (R5): normalizowany jak stan.
    let data: string | null = "";
    if (typeof body.data === "string" && body.data) {
      data = sanitizeProjectStateJson(body.data);
    } else if (typeof body.data === "object" && body.data !== null && !Array.isArray(body.data)) {
      data = JSON.stringify(sanitizeProjectState(body.data));
    }
    if (data === null) {
      return c.json({ success: false, error: "Nieprawidłowy stan projektu (data)" }, 400);
    }
    if (!data) {
      return c.json({ success: false, error: "Brak stanu projektu (data)" }, 400);
    }
    const isAuto = body.auto === true && isAutoSnapshotName(name);
    const existing = db
      .select({ id: schema.monitoringSnapshots.id, autoMark: autoMarkSql })
      .from(schema.monitoringSnapshots)
      .where(eq(schema.monitoringSnapshots.projectId, id))
      .orderBy(asc(schema.monitoringSnapshots.createdAt), asc(schema.monitoringSnapshots.id))
      .all();
    const autoRows = existing.filter((r) => !!r.autoMark);   // D3 (T3-7): po znaczniku, nie po nazwie
    const manualCount = existing.length - autoRows.length;
    if (!isAuto && manualCount >= MAX_SNAPSHOTS_PER_PROJECT) {
      return c.json(
        {
          success: false,
          code: "SNAPSHOT_LIMIT",
          error: `Osiągnięto limit ${MAX_SNAPSHOTS_PER_PROJECT} wersji dla projektu — usuń starsze wersje, aby zapisać nową`,
        },
        400
      );
    }
    // T2-2: rotacja najstarszych automatycznych (w jednej transakcji z zapisem — przy błędzie limitu MB nic nie znika)
    const drop = isAuto ? autoRows.slice(0, Math.max(0, autoRows.length - MAX_AUTO_SNAPSHOTS_PER_PROJECT + 1)).map((r) => r.id) : [];
    const snapshot = db.transaction((tx) => {
      if (drop.length) tx.delete(schema.monitoringSnapshots).where(inArray(schema.monitoringSnapshots.id, drop)).run();
      const stored = isAuto ? markAutoSnapshotData(data) : data;
      assertProjectVolume(id, stored.length + name.length);
      return tx
        .insert(schema.monitoringSnapshots)
        .values({ projectId: id, name, data: stored })
        .returning({
          id: schema.monitoringSnapshots.id,
          name: schema.monitoringSnapshots.name,
          createdAt: schema.monitoringSnapshots.createdAt,
        })
        .get();
    });
    return c.json({ success: true, data: { ...snapshot, auto: isAuto, rotated: drop } }, 201);
  } catch (error) {
    return fail(c, error);
  }
});

// Zmiana nazwy wersji
app.put("/snapshots/:snapshotId{[0-9]+}", async (c) => {
  try {
    const snapshotId = snapshotProject(c);
    const body = await jsonBody(c);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      return c.json({ success: false, error: "Nazwa wersji jest wymagana" }, 400);
    }
    if (name.length > TEXT_LIMITS.short) {
      return c.json({ success: false, error: `Nazwa wersji: maksymalnie ${TEXT_LIMITS.short} znaków` }, 400);
    }
    const D = schema.monitoringSnapshots.data, L = AUTO_SNAPSHOT_MARK.length;
    const [snapshot] = await db
      .update(schema.monitoringSnapshots)
      // D3 (T3-7): przemianowana kopia automatyczna staje się wersją ręczną — znacznik zdejmowany w tym samym UPDATE
      .set({
        name,
        data: sql`CASE WHEN ${D} = ${AUTO_SNAPSHOT_MARK + "}"} THEN '{}' WHEN substr(${D}, 1, ${L + 1}) = ${AUTO_SNAPSHOT_MARK + ","} THEN '{' || substr(${D}, ${L + 2}) ELSE ${D} END`,
      })
      .where(eq(schema.monitoringSnapshots.id, snapshotId))
      .returning({
        id: schema.monitoringSnapshots.id,
        name: schema.monitoringSnapshots.name,
        createdAt: schema.monitoringSnapshots.createdAt,
      });
    if (!snapshot) {
      return c.json({ success: false, error: "Wersja nie istnieje" }, 404);
    }
    return c.json({ success: true, data: snapshot });
  } catch (error) {
    return fail(c, error);
  }
});

app.delete("/snapshots/:snapshotId{[0-9]+}", async (c) => {
  try {
    const snapshotId = snapshotProject(c);
    assertOwnProjectForDelete(c, childProjectId("snapshots", snapshotId));
    const [snapshot] = await db
      .delete(schema.monitoringSnapshots)
      .where(eq(schema.monitoringSnapshots.id, snapshotId))
      .returning({ id: schema.monitoringSnapshots.id });
    if (!snapshot) {
      return c.json({ success: false, error: "Wersja nie istnieje" }, 404);
    }
    return c.json({ success: true, data: null });
  } catch (error) {
    return fail(c, error);
  }
});

app.delete("/:id{[0-9]+}", async (c) => {
  try {
    const { id, full } = projectFrom(c);
    // W3-1/D3-7 (R4) + D4-4 (R5): w trybie szansy usuwa tylko autor projektu.
    assertOwnProjectForDelete(c, id, full);
    const [project] = await db
      .delete(schema.monitoringProjects)
      .where(eq(schema.monitoringProjects.id, id))
      .returning({ id: schema.monitoringProjects.id });
    if (!project) {
      return c.json({ success: false, error: "Projekt nie istnieje" }, 404);
    }
    return c.json({ success: true, data: null });
  } catch (error) {
    return fail(c, error);
  }
});

export default app;
