/**
 * Dostęp WIERSZOWY do projektów CCTV (`/monitoring`, designer) — Pipeline leadów Faza 3
 * (docs/PIPELINE-FAZA-3-KONTRAKT.md, „API (ustalone przez P3)” §1).
 *
 * Prefiks `/monitoring` w `API_TAB_MAP` wpuszcza dwa klucze: `technical/projekty` (rejestr
 * projektów działu technicznego) i `handlowy/leady` (handlowiec otwiera designer z karty
 * szansy). Sam prefiks jest więc tylko GRUBĄ bramką — właściwa kontrola jest TUTAJ i musi
 * być wołana z KAŻDEJ trasy routera `src/routes/monitoring.ts` (wzorzec calendar-scope).
 * Pominięta trasa = handlowiec czyta albo zmienia cudze projekty.
 *
 * TRYB PEŁNY: admin albo `technical/projekty` (view do odczytu, edit do zapisu) — bez zmian.
 * TRYB SZANSY: każde inne konto. Odczyt wymaga `handlowy/leady: view`, zapis `edit`;
 * projekt istnieje dla konta WYŁĄCZNIE, gdy ma `lead_id` nieusuniętej szansy, którą konto
 * widzi (`canSeeLead`, src/lib/sales-scope.ts). Inaczej 404 — po kodzie błędu nie da się
 * zgadywać, które id należą do innych.
 */
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import type { User } from "../db/schema.js";
import { canEdit, canView, isAdmin } from "./auth/permissions.js";
import { ApiError } from "./calendar-labels.js";
import { canSeeLead, leadVisibleSql, salesScope } from "./sales-scope.js";
import type { DbOrTx } from "./activity-log.js";

type ScopeUser = Pick<User, "id" | "role" | "permissions"> & { email?: string | null };

export type ProjectAccessMode = "view" | "edit";

export const PROJECTS_KEY = "technical/projekty";
export const LEADS_KEY = "handlowy/leady";

/** Tryb pełny: admin albo klucz Projektów na wymaganym poziomie. */
export function hasFullProjectAccess(user: ScopeUser | null | undefined, mode: ProjectAccessMode): boolean {
  if (!user) return false;
  if (isAdmin(user)) return true;
  return mode === "edit" ? canEdit(user, PROJECTS_KEY) : canView(user, PROJECTS_KEY);
}

/** Tryb szansy dozwolony (klucz Leady na wymaganym poziomie). */
function hasLeadProjectAccess(user: ScopeUser, mode: ProjectAccessMode): boolean {
  return mode === "edit" ? canEdit(user, LEADS_KEY) : canView(user, LEADS_KEY);
}

/**
 * Rzuca 403, gdy konto nie ma ANI trybu pełnego, ANI trybu szansy dla danego poziomu.
 * Zwraca `true` = tryb pełny, `false` = tryb szansy (trzeba zawężać wiersze).
 */
export function requireProjectMode(user: ScopeUser | null | undefined, mode: ProjectAccessMode): boolean {
  if (!user) throw new ApiError(403, "Wymagane logowanie");
  if (hasFullProjectAccess(user, mode)) return true;
  if (hasLeadProjectAccess(user, mode)) return false;
  throw new ApiError(
    403,
    mode === "edit" ? "Brak uprawnień do edycji projektów" : "Brak dostępu do projektów CCTV"
  );
}

/**
 * Warunek na `monitoring_projects` (bez aliasu) dla trybu szansy: projekt nieusuniętej,
 * widocznej szansy. `undefined` = tryb pełny, bez zawężenia.
 */
export function projectVisibleSql(user: ScopeUser | null | undefined, mode: ProjectAccessMode = "view"): SQL | undefined {
  if (requireProjectMode(user, mode)) return undefined;
  const cond = leadVisibleSql(salesScope(user));
  return cond
    ? sql`monitoring_projects.lead_id IN (SELECT leads.id FROM leads WHERE leads.deleted_at IS NULL AND ${cond})`
    : sql`monitoring_projects.lead_id IN (SELECT leads.id FROM leads WHERE leads.deleted_at IS NULL)`;
}

/** Czy szansa nadaje się na „właściciela” projektu dla konta (istnieje, nie w koszu, widoczna). */
export function leadOwnsProjectFor(user: ScopeUser, leadId: number | null | undefined, dbx: DbOrTx = db): boolean {
  if (leadId == null) return false;
  const lead = dbx
    .select({ id: schema.leads.id })
    .from(schema.leads)
    .where(and(eq(schema.leads.id, leadId), isNull(schema.leads.deletedAt)))
    .get();
  if (!lead) return false;
  return canSeeLead(user, leadId, dbx);
}

export interface ProjectAccessRow {
  id: number;
  leadId: number | null;
  objectId: number | null;
  /** Dostęp przyznany trybem pełnym (`true`) albo przez szansę (`false`). */
  full: boolean;
}

/**
 * Sprawdza dostęp do konkretnego projektu i go zwraca. 404 „Projekt nie istnieje” także
 * dla projektu spoza zasięgu konta w trybie szansy. Wołać w KAŻDEJ trasie z projektem
 * (także po id zdjęcia/planu/wersji/zadania DWG — po ustaleniu, do jakiego projektu należą).
 */
export function assertProjectAccess(
  user: ScopeUser | null | undefined,
  projectId: number,
  mode: ProjectAccessMode,
  dbx: DbOrTx = db
): ProjectAccessRow {
  const full = requireProjectMode(user, mode);
  if (!Number.isInteger(projectId) || projectId <= 0) throw new ApiError(404, "Projekt nie istnieje");
  const row = dbx
    .select({
      id: schema.monitoringProjects.id,
      leadId: schema.monitoringProjects.leadId,
      objectId: schema.monitoringProjects.objectId,
    })
    .from(schema.monitoringProjects)
    .where(eq(schema.monitoringProjects.id, projectId))
    .get();
  if (!row) throw new ApiError(404, "Projekt nie istnieje");
  if (!full && !leadOwnsProjectFor(user!, row.leadId, dbx)) throw new ApiError(404, "Projekt nie istnieje");
  return { ...row, full };
}

/** Ścisłe id z parametru ścieżki: wyłącznie cyfry, inaczej 404 (nie 400 — jak brak trasy). */
export function strictId(raw: string | undefined, what = "Projekt nie istnieje"): number {
  if (raw === undefined || !/^[0-9]+$/.test(raw)) throw new ApiError(404, what);
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw new ApiError(404, what);
  return n;
}
