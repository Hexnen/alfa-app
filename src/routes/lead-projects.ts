/**
 * Projekt CCTV z karty szansy — Pipeline leadów Faza 3
 * (docs/PIPELINE-FAZA-3-KONTRAKT.md, „API (ustalone przez P3)” §2).
 *
 * Router montowany pod `/leads` (src/routes/index.ts) PRZED głównym routerem szans,
 * więc stoi za tą samą bramką `API_TAB_MAP`: odczyt `handlowy/leady|pulpit`, zapis
 * `handlowy/leady: edit`. Każda trasa bierze szansę przez `leadFor` (nieusunięta +
 * widoczna dla konta, src/lib/sales-scope.ts) — cudza szansa = 404.
 *
 *   GET    /leads/:id/projects              projekty szansy + gotowość + prośba + pakiety
 *   POST   /leads/:id/project               projekt z prefillem szansy (bramka „wizja”)
 *   POST   /leads/:id/project-request       prośba o projekt → zadanie w kalendarzu technicznym
 *   DELETE /leads/:id/project-request       wycofanie oczekującej prośby
 *   POST   /leads/:id/offer-from-project    oferta szansy z planu projektu
 */
import { Hono, type Context } from "hono";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import type { NewOffer, User } from "../db/schema.js";
import { getUser } from "../middleware/auth.js";
import { ApiError } from "../lib/calendar-labels.js";
import { GateError, autoAdvanceToOffer } from "../lib/lead-readiness.js";
import { assertLeadVisible } from "../lib/sales-scope.js";
import { logActivity } from "../lib/activity-log.js";
import { touchLead } from "../lib/sales-leads.js";
import { zonedToday } from "../lib/tz.js";
import { getCompanyConfig } from "../lib/company-config.js";
import { parsePackageParams } from "../lib/offer-packages.js";
import { CALENDAR_ENTITY, createEvent, parseInput } from "../lib/calendar-mutations.js";
import { publishCalendarChange } from "../lib/calendar-live.js";
import { SERVICE_LABELS, type ServiceKey } from "../lib/service-registry.js";
import { isRealDate } from "../lib/term-limits.js";
import { attachDefaultTextsSync, nextOfferNumberSync, priceSourceSync, roundUpProjectDraftQtys, syncLeadEstimateFromOffers } from "./offers.js";
import {
  assertLeadReadyForProject,
  createProjectForLead,
  latestRequest,
  leadProjects,
  liveLead,
  pendingRequest,
  projectRequestDescription,
  projectRequestEventFields,
  reconcileLeadProjectRequests,
  camerasPl,
  expandProjectPackage,
  projectPackageParams,
  projectReadiness,
  projectStats,
  projectSummaries,
  projectSummaryById,
  requestJsons,
} from "../lib/lead-projects.js";

const app = new Hono();

function fail(c: Context, error: unknown, what: string) {
  if (error instanceof GateError) {
    return c.json({ success: false, error: error.message, ...error.payload }, error.status);
  }
  if (error instanceof ApiError) return c.json({ success: false, error: error.message }, error.status);
  console.error(`Błąd ${what}:`, error);
  return c.json({ success: false, error: `Błąd ${what}` }, 500);
}

/** Szansa z `:id` (same cyfry — trasy mają `{[0-9]+}`), nieusunięta i widoczna, inaczej 404. */
function leadFor(c: Context) {
  const raw = c.req.param("id") ?? "";
  if (!/^[0-9]+$/.test(raw)) throw new ApiError(404, "Szansa nie istnieje");
  const id = Number(raw);
  const lead = liveLead(db, id);
  assertLeadVisible(getUser(c), id);
  return lead;
}

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  try {
    const b = JSON.parse(text);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("not object");
    return b as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "Nieprawidłowy JSON");
  }
}

function optString(v: unknown, label: string, max: number): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new ApiError(400, `${label}: oczekiwano tekstu`);
  const t = v.trim();
  if (t.length > max) throw new ApiError(400, `${label}: maksymalnie ${max} znaków`);
  return t || null;
}

function optPositiveId(v: unknown, label: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) throw new ApiError(400, `Nieprawidłowy ${label}`);
  return v;
}

/** Aktywne pakiety CCTV (do „Zrób ofertę z projektu”) — bez cen i pozycji. */
function cctvPackages() {
  return db
    .select({
      id: schema.offerPackages.id,
      name: schema.offerPackages.name,
      category: schema.offerPackages.category,
      params: schema.offerPackages.params,
    })
    .from(schema.offerPackages)
    .where(and(eq(schema.offerPackages.active, true), eq(schema.offerPackages.category, "cctv")))
    .orderBy(asc(schema.offerPackages.position), asc(schema.offerPackages.name))
    .all()
    .map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      params: parsePackageParams(p.params).map((d) => ({ key: d.key, label: d.label })),
    }));
}

// ---------------------------------------------------------------------------
// GET /leads/:id/projects
// ---------------------------------------------------------------------------

app.get("/:id{[0-9]+}/projects", (c) => {
  try {
    const lead = leadFor(c);
    // J11 (bughunt 2026-11): prośba z anulowanym/usuniętym zadaniem → zamknięta, prośba
    // zrealizowana → zadanie „wykonane” (uzgodnienie leniwe — przy odczycie karty).
    const rec = db.transaction((tx) => reconcileLeadProjectRequests(tx, lead.id, getUser(c)));
    if (rec.doneEventIds.length) {
      publishCalendarChange({ department: "technical", kind: "updated", eventIds: rec.doneEventIds, actorUserId: getUser(c)?.id ?? null });
    }
    const req = latestRequest(db, lead.id);
    const packages = cctvPackages();
    return c.json({
      success: true,
      data: {
        projects: projectSummaries(db, leadProjects(db, lead.id)),
        readiness: projectReadiness(db, lead.id),
        request: req ? requestJsons(db, [req])[0] : null,
        packages,
        catalogEmpty: packages.length === 0,
      },
    });
  } catch (error) {
    return fail(c, error, "projektów szansy");
  }
});

// ---------------------------------------------------------------------------
// POST /leads/:id/project
// ---------------------------------------------------------------------------

app.post("/:id{[0-9]+}/project", async (c) => {
  try {
    const user = getUser(c);
    const lead0 = leadFor(c);
    const body = await jsonBody(c);
    const name = optString(body.name, "Nazwa projektu", 200);
    const notes = optString(body.notes, "Notatki", 20000);
    const projectId = db.transaction((tx) => {
      const lead = liveLead(tx, lead0.id);
      assertLeadReadyForProject(tx, lead);
      const p = createProjectForLead(tx, lead, user, { name, notes });
      logActivity(tx, {
        entityType: "lead",
        entityId: lead.id,
        objectId: lead.objectId,
        user,
        action: "linked",
        field: "project",
        newValue: p.name,
        summary: `Utworzono projekt CCTV „${p.name}”`,
      });
      touchLead(tx, lead.id);
      return p.id;
    });
    return c.json({ success: true, data: { project: projectSummaryById(db, projectId) } }, 201);
  } catch (error) {
    return fail(c, error, "zakładania projektu");
  }
});

// ---------------------------------------------------------------------------
// POST/DELETE /leads/:id/project-request
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** D3-5 (R4): termin prośby najpóźniej rok od dziś. */
const REQUEST_MAX_DAYS_AHEAD = 365;
/** D3-5 (R4): ile próśb (z wycofanymi) jedna szansa może złożyć w ciągu doby — każda to wydarzenie w kalendarzu technicznym. */
const REQUESTS_PER_DAY = 3;
/** D4-5 (R5): limit próśb o projekt na autora (handlowca) na dobę — niezależnie od liczby jego szans. */
const REQUESTS_PER_USER_PER_DAY = 10;

function isoPlusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

app.post("/:id{[0-9]+}/project-request", async (c) => {
  try {
    const user = getUser(c);
    const lead0 = leadFor(c);
    const body = await jsonBody(c);
    const note = optString(body.note, "Notatka", 2000);
    let dueDate: string | null = null;
    if (body.dueDate !== undefined && body.dueDate !== null && body.dueDate !== "") {
      if (typeof body.dueDate !== "string" || !DATE_RE.test(body.dueDate) || !isRealDate(body.dueDate)) {
        throw new ApiError(400, "Termin: format RRRR-MM-DD");
      }
      // D3-5 (R4): bez terminów wstecz i „na wieczność”.
      const today = zonedToday();
      if (body.dueDate < today) throw new GateError(400, "Termin nie może być w przeszłości", { code: "DUE_DATE_PAST" });
      const max = isoPlusDays(today, REQUEST_MAX_DAYS_AHEAD);
      if (body.dueDate > max) throw new GateError(400, `Termin najpóźniej ${max}`, { code: "DUE_DATE_TOO_FAR" });
      dueDate = body.dueDate;
    }
    const { requestId, eventId } = db.transaction((tx) => {
      const lead = liveLead(tx, lead0.id);
      /*
       * L6 (bughunt 2026-11-L): prośba o projekt tylko na OTWARTEJ szansie. Wygrana (R9 zamyka przy niej
       * prośby) i przegrana nie dostają nowego zadania „przygotowanie”, którego już nic by nie zamknęło
       * (jak D3-3 dla oferty z projektu). Szansa w koszu = 404 (`liveLead`).
       */
      if (lead.stage === "przegrany" || lead.stage === "wygrany" || lead.orderId != null || lead.wonChanges != null) {
        throw new GateError(
          409,
          lead.stage === "przegrany"
            ? "Szansa jest przegrana — wznów ją, zanim poprosisz o projekt"
            : "Szansa jest wygrana — prośby o projekt składa się do otwartej szansy (nowy projekt na obiekcie = nowa szansa)",
          { code: "LEAD_CLOSED" }
        );
      }
      assertLeadReadyForProject(tx, lead);
      // J11: prośba, której zadanie anulowano/usunięto, nie blokuje nowej (409 REQUEST_PENDING).
      reconcileLeadProjectRequests(tx, lead.id, user);
      if (pendingRequest(tx, lead.id)) {
        throw new GateError(409, "Prośba o projekt już czeka na dział techniczny", { code: "REQUEST_PENDING" });
      }
      // D3-5 (R4): prośba+wycofanie w kółko = seria anulowanych zadań w kalendarzu technicznym.
      // created_at = datetime('now') (UTC, „RRRR-MM-DD GG:MM:SS”) — porównanie w SQL, nie z ISO.
      const recent = tx
        .select({ n: sql<number>`count(*)` })
        .from(schema.leadProjectRequests)
        .where(and(eq(schema.leadProjectRequests.leadId, lead.id), sql`${schema.leadProjectRequests.createdAt} >= datetime('now', '-1 day')`))
        .get();
      if ((recent?.n ?? 0) >= REQUESTS_PER_DAY) {
        throw new GateError(409, `Ta szansa ma już ${REQUESTS_PER_DAY} prośby o projekt z ostatniej doby — napisz do działu technicznego albo spróbuj jutro`, {
          code: "REQUEST_LIMIT",
        });
      }
      // D4-5 (R5): limit także na AUTORA — nowe szanse nie dają nowych limitów (4 szanse × 3 = 12 zadań na dobę).
      const mine = tx
        .select({ n: sql<number>`count(*)` })
        .from(schema.leadProjectRequests)
        .where(and(eq(schema.leadProjectRequests.requestedBy, user.id), sql`${schema.leadProjectRequests.createdAt} >= datetime('now', '-1 day')`))
        .get();
      if ((mine?.n ?? 0) >= REQUESTS_PER_USER_PER_DAY) {
        throw new GateError(409, `Masz już ${REQUESTS_PER_USER_PER_DAY} próśb o projekt z ostatniej doby — kolejne uzgodnij z działem technicznym albo spróbuj jutro`, {
          code: "REQUEST_LIMIT",
        });
      }
      const req = tx
        .insert(schema.leadProjectRequests)
        .values({ leadId: lead.id, note, dueDate, status: "pending", requestedBy: user.id })
        .returning()
        .get();
      /*
       * Zadanie w kalendarzu TECHNICZNYM: typ `przygotowanie` (praca biurowa przed
       * wyjazdem — bez realizacji, protokołu i rozliczenia), cały dzień, BEZ technika
       * (rozdziela kierownik). `lead_id` zostaje puste — ta kolumna należy do działu
       * handlowego (calendar-mutations), a handlowiec nie ma wglądu w kalendarz techniczny.
       * `parseInput` + `createEvent` = te same reguły i dziennik, co POST /calendar/events.
       */
      const input = parseInput({
        department: "technical",
        type: "przygotowanie",
        ...projectRequestEventFields(tx, lead),
        description: projectRequestDescription(tx, lead, req.id, note),
        startAt: dueDate ?? zonedToday(),
        allDay: true,
        objectId: lead.objectId ?? null,
      });
      const ev = createEvent(tx as Parameters<typeof createEvent>[0], input, {
        user,
        summarySuffix: `prośba o projekt z szansy #${lead.id}`,
      });
      tx.update(schema.leadProjectRequests)
        .set({ eventId: ev.firstId })
        .where(eq(schema.leadProjectRequests.id, req.id))
        .run();
      logActivity(tx, {
        entityType: "lead",
        entityId: lead.id,
        objectId: lead.objectId,
        user,
        action: "linked",
        field: "project_request",
        newValue: dueDate ?? "",
        summary: `Poproszono dział techniczny o projekt CCTV${dueDate ? ` (termin ${dueDate})` : ""}`,
      });
      touchLead(tx, lead.id);
      return { requestId: req.id, eventId: ev.firstId };
    });
    publishCalendarChange({ department: "technical", kind: "created", eventIds: [eventId], actorUserId: user.id });
    const row = db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, requestId)).get()!;
    return c.json({ success: true, data: { request: requestJsons(db, [row])[0] } }, 201);
  } catch (error) {
    return fail(c, error, "prośby o projekt");
  }
});

app.delete("/:id{[0-9]+}/project-request", (c) => {
  try {
    const user = getUser(c);
    const lead0 = leadFor(c);
    const out = db.transaction((tx) => {
      const req = pendingRequest(tx, lead0.id);
      if (!req) throw new ApiError(404, "Brak oczekującej prośby o projekt");
      tx.update(schema.leadProjectRequests)
        .set({ status: "cancelled", doneBy: user.id, doneAt: new Date().toISOString() })
        .where(eq(schema.leadProjectRequests.id, req.id))
        .run();
      let eventId: number | null = null;
      if (req.eventId != null) {
        const ev = tx
          .select({ id: schema.calendarEvents.id, status: schema.calendarEvents.status, objectId: schema.calendarEvents.objectId })
          .from(schema.calendarEvents)
          .where(eq(schema.calendarEvents.id, req.eventId))
          .get();
        if (ev && ev.status !== "done" && ev.status !== "cancelled") {
          tx.update(schema.calendarEvents)
            .set({ status: "cancelled", updatedBy: user.id, updatedByLabel: null, updatedAt: new Date().toISOString() })
            .where(eq(schema.calendarEvents.id, ev.id))
            .run();
          logActivity(tx, {
            entityType: CALENDAR_ENTITY,
            entityId: ev.id,
            objectId: ev.objectId,
            user,
            action: "updated",
            field: "status",
            oldValue: ev.status,
            newValue: "cancelled",
            summary: `Handlowiec wycofał prośbę o projekt (szansa #${lead0.id}) — zadanie anulowane`,
          });
          eventId = ev.id;
        }
      }
      logActivity(tx, {
        entityType: "lead",
        entityId: lead0.id,
        objectId: lead0.objectId,
        user,
        action: "updated",
        field: "project_request",
        summary: "Wycofano prośbę o projekt CCTV",
      });
      return { requestId: req.id, eventId };
    });
    if (out.eventId != null) {
      publishCalendarChange({ department: "technical", kind: "updated", eventIds: [out.eventId], actorUserId: user.id });
    }
    const row = db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, out.requestId)).get()!;
    return c.json({ success: true, data: { request: requestJsons(db, [row])[0] } });
  } catch (error) {
    return fail(c, error, "wycofania prośby o projekt");
  }
});

// ---------------------------------------------------------------------------
// POST /leads/:id/offer-from-project
// ---------------------------------------------------------------------------

const NO_PACKAGES = "Brak pakietów CCTV w katalogu — pozycje i ceny uzupełnia dział techniczny; oferta ma na razie tylko liczbę kamer";
const NO_PACKAGE_CHOSEN = "Nie wybrano pakietu — sekcja ma tylko liczbę kamer z projektu";

app.post("/:id{[0-9]+}/offer-from-project", async (c) => {
  try {
    const user = getUser(c) as User;
    const lead0 = leadFor(c);
    const body = await jsonBody(c);
    const projectId = optPositiveId(body.projectId, "identyfikator projektu");
    if (projectId == null) throw new ApiError(400, "Wskaż projekt (projectId)");
    const packageId = optPositiveId(body.packageId, "identyfikator pakietu");

    const result = db.transaction((tx) => {
      const lead = liveLead(tx, lead0.id);
      // D3-3 (R4): oferta z projektu tylko na OTWARTEJ szansie (przegrana albo wygrana = zamknięta).
      if (lead.stage === "przegrany" || lead.stage === "wygrany" || lead.orderId != null || lead.wonChanges != null) {
        throw new GateError(409, "Szansa jest zamknięta — oferty z projektu robi się na otwartej szansie", { code: "LEAD_CLOSED" });
      }
      const project = tx.select().from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, projectId)).get();
      // Projekt innej szansy (albo bez szansy) = „nie istnieje” — handlowiec nie wycenia cudzych planów.
      if (!project || project.leadId !== lead.id) throw new ApiError(404, "Projekt nie istnieje");
      const stats = projectStats(project.data);
      const params = projectPackageParams(stats);
      const cameras = stats.cameras;

      const contractor =
        lead.contractorId != null
          ? tx
              .select({ name: schema.contractors.name, nip: schema.contractors.nip })
              .from(schema.contractors)
              .where(eq(schema.contractors.id, lead.contractorId))
              .get()
          : undefined;
      const date = zonedToday();
      const offer = tx
        .insert(schema.offers)
        .values({
          number: nextOfferNumberSync(tx, date),
          date,
          kind: "montaz",
          leadId: lead.id,
          salespersonId: lead.salespersonId,
          contractorId: lead.contractorId,
          clientName: contractor?.name ?? lead.prospectName ?? "",
          clientNip: contractor?.nip ?? lead.prospectNip ?? "",
          objectId: lead.objectId,
          site: lead.plannedObjectName || lead.title,
          address: [lead.address, lead.city].filter(Boolean).join(", ") || project.address || "",
          monitoringProjectId: project.id,
          notes: `Z projektu CCTV „${project.name}” (${camerasPl(cameras)} na planie)`, // K5: odmiana liczebnika
          createdBy: user.email ?? null,
        } as NewOffer)
        .returning()
        .get();
      attachDefaultTextsSync(tx, offer.id);

      let warning: string | null = null;
      const warnings: string[] = [];
      if (packageId != null && cameras === 0) {
        // J4 (bughunt 2026-11): projekt bez kamer NIE rozwija pakietu — `min: 1` dawał pozycje
        // (w tym abonament) dla 1 kamery, a odpowiedź twierdziła „oferta bez sekcji CCTV”.
        const pkg = tx.select().from(schema.offerPackages).where(eq(schema.offerPackages.id, packageId)).get();
        if (!pkg || !pkg.active) throw new ApiError(404, "Nie znaleziono pakietu");
        if (pkg.category !== "cctv") {
          throw new GateError(400, "Do oferty z projektu CCTV wybierz pakiet CCTV", { code: "PACKAGE_NOT_CCTV" });
        }
      } else if (packageId != null) {
        const pkg = tx.select().from(schema.offerPackages).where(eq(schema.offerPackages.id, packageId)).get();
        if (!pkg || !pkg.active) throw new ApiError(404, "Nie znaleziono pakietu");
        // D3-4 (R4): projekt CCTV → wyłącznie pakiet CCTV (lista `packages` w GET też jest tylko CCTV).
        if (pkg.category !== "cctv") {
          throw new GateError(400, "Do oferty z projektu CCTV wybierz pakiet CCTV", { code: "PACKAGE_NOT_CCTV" });
        }
        const pkgItems = tx
          .select()
          .from(schema.offerPackageItems)
          .where(eq(schema.offerPackageItems.packageId, packageId))
          .all();
        const { values } = getCompanyConfig();
        // J4: bez cichego ucinania widełek — abonament dla rzeczywistej liczby, ostrzeżenia w `warnings`.
        const expanded = expandProjectPackage(pkg, pkgItems, params, priceSourceSync(tx, values.warehouseMarkup));
        warnings.push(...expanded.warnings);
        if (expanded.missingPrices.length) {
          throw new GateError(
            400,
            `Brak ceny w kartotece: ${expanded.missingPrices.join(", ")} — uzupełnia dział techniczny`,
            { code: "CATALOG_INCOMPLETE", missingPrices: expanded.missingPrices }
          );
        }
        // W sekcji zostają parametry pakietu + zawsze liczba kamer (czyta ją win-prefill).
        const stored: Record<string, number> = {};
        for (const d of parsePackageParams(pkg.params)) stored[d.key] = params[d.key] ?? d.default ?? 0;
        stored.cameras = cameras;
        const section = tx
          .insert(schema.offerSections)
          .values({
            offerId: offer.id,
            position: 1,
            category: pkg.category,
            title: pkg.name,
            packageId,
            params: JSON.stringify(stored),
          })
          .returning()
          .get();
        // R7 (retest Ofert 2026-11-28): ułamek w jednostce niepodzielnej → w górę do całości + ostrzeżenie.
        for (const d of roundUpProjectDraftQtys(expanded.drafts, warnings)) {
          tx.insert(schema.offerItems).values({ ...d, offerId: offer.id, sectionId: section.id }).run();
        }
      } else {
        const anyPackage = tx
          .select({ id: schema.offerPackages.id })
          .from(schema.offerPackages)
          .where(and(eq(schema.offerPackages.active, true), eq(schema.offerPackages.category, "cctv")))
          .get();
        warning = anyPackage ? NO_PACKAGE_CHOSEN : NO_PACKAGES;
        if (cameras > 0) {
          tx.insert(schema.offerSections)
            .values({
              offerId: offer.id,
              position: 1,
              category: "cctv",
              title: "Kamery wg projektu",
              params: JSON.stringify({ cameras }),
            })
            .run();
        }
      }
      if (cameras === 0) warning = "Projekt nie ma jeszcze kamer — oferta powstała bez sekcji CCTV";
      if (warning) warnings.unshift(warning);

      // Liczba kamer na szansę — tylko gdy handlowiec jej jeszcze nie wpisał.
      if (cameras > 0 && lead.cameraCount == null) {
        tx.update(schema.leads)
          .set({ cameraCount: cameras, updatedBy: user.id, updatedAt: new Date().toISOString() })
          .where(eq(schema.leads.id, lead.id))
          .run();
        logActivity(tx, {
          entityType: "lead",
          entityId: lead.id,
          objectId: lead.objectId,
          user,
          action: "updated",
          field: "camera_count",
          newValue: String(cameras),
          summary: `Liczba kamer z projektu „${project.name}”: ${cameras}`,
        });
      }

      logActivity(tx, {
        entityType: "offer",
        entityId: offer.id,
        objectId: offer.objectId,
        user,
        action: "created",
        summary: `Utworzono ofertę ${offer.number} z projektu CCTV „${project.name}”`,
      });
      logActivity(tx, {
        entityType: "lead",
        entityId: lead.id,
        objectId: offer.objectId,
        user,
        action: "linked",
        field: "offer",
        newValue: offer.number,
        summary: `Utworzono ofertę ${offer.number} z projektu CCTV „${project.name}”`,
      });
      touchLead(tx, lead.id);
      // Jak POST /offers {leadId}: oferta przesuwa szansę na „oferta”, gdy bramka przechodzi.
      // Trasa jest za `handlowy/leady: edit`, a szansa jest widoczna (leadFor) — D-3 spełnione.
      autoAdvanceToOffer(tx, lead.id, user);
      // `warning` (pierwsze ostrzeżenie, zgodność z frontem Fazy 3) + pełna lista `warnings` (J4).
      return { offer: { id: offer.id, number: offer.number }, params, warning: warnings[0] ?? null, warnings };
    });
    // H1 (bughunt 2026-11): kwoty nowej oferty → wartość szansy (lejek, MRR).
    try {
      syncLeadEstimateFromOffers(db, lead0.id, { changedOfferIds: new Set([result.offer.id]), user });
    } catch (e) {
      console.error("[oferty] synchronizacja kwot szansy z oferty z projektu: błąd", e);
    }
    return c.json({ success: true, data: result }, 201);
  } catch (error) {
    return fail(c, error, "oferty z projektu");
  }
});

export default app;
