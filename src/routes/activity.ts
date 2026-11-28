/**
 * Globalny dziennik aktywności (activity_log) — odczyt.
 * Montowane pod /activity. Uprawnienia:
 *  - /activity/object/:id → wpis w API_TAB_MAP (zakładka `objects`): wpisy
 *    streszczają zmiany obiektu i jego wydarzenia, więc widzi je ten, kto
 *    widzi obiekty;
 *  - /activity/recent → własna bramka niżej: dowolny kalendarz, a w odpowiedzi
 *    wyłącznie wpisy wydarzeń z działów, które użytkownik ogląda.
 * Wpisy dotyczące kalendarza dostają dołączony skrót wydarzenia (`event`).
 */
import { Hono } from "hono";
import { db, schema } from "../db/index.js";
import { and, eq, desc, inArray, sql } from "drizzle-orm";
import type { ActivityLogEntry } from "../db/schema.js";
import { getUser } from "../middleware/auth.js";
import { viewableDepartments } from "../lib/calendar-scope.js";
import { eventVisibleSql, filterVisibleEventIds, salesScope } from "../lib/sales-scope.js";

const app = new Hono();

interface EventBrief {
  id: number;
  title: string;
  type: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  status: string;
  deletedAt: string | null;
  /** Dział wydarzenia — feed odsiewa po nim wpisy spoza wglądu użytkownika. */
  department: string;
}

/** Dołącza `event` do wpisów entity_type=calendar_event (jednym zapytaniem). */
function attachEvents(entries: ActivityLogEntry[]) {
  const ids = [...new Set(entries.filter((e) => e.entityType === "calendar_event").map((e) => e.entityId))];
  const byId = new Map<number, EventBrief>();
  if (ids.length > 0) {
    const rows = db
      .select({
        id: schema.calendarEvents.id,
        title: schema.calendarEvents.title,
        type: schema.calendarEvents.type,
        startAt: schema.calendarEvents.startAt,
        endAt: schema.calendarEvents.endAt,
        allDay: schema.calendarEvents.allDay,
        status: schema.calendarEvents.status,
        deletedAt: schema.calendarEvents.deletedAt,
        department: schema.calendarEvents.department,
      })
      .from(schema.calendarEvents)
      .where(inArray(schema.calendarEvents.id, ids))
      .all();
    for (const r of rows) byId.set(r.id, r);
  }
  return entries.map((e) => ({
    ...e,
    event: e.entityType === "calendar_event" ? (byId.get(e.entityId) ?? null) : null,
  }));
}

function parseLimit(raw: string | undefined, def: number, max: number): number {
  const n = raw ? Number(raw) : def;
  if (!Number.isInteger(n) || n < 1) return def;
  return Math.min(n, max);
}

// GET /activity/object/:objectId?limit=100 — historia obiektu (desc)
app.get("/object/:objectId", (c) => {
  const objectId = Number(c.req.param("objectId"));
  if (!Number.isInteger(objectId)) return c.json({ success: false, error: "Nieprawidłowe id obiektu" }, 400);
  const limit = parseLimit(c.req.query("limit"), 100, 1000);
  const entries = db
    .select()
    .from(schema.activityLog)
    // R2 (retest Ofert 2026-11-28): migawka sprzedawcy oferty (stawka prowizji = pole kosztowe)
    // nigdy nie trafia do historii obiektu — także stare wpisy z `objectId`.
    .where(and(eq(schema.activityLog.objectId, objectId), sql`coalesce(${schema.activityLog.field}, '') <> 'seller_snapshot'`))
    .orderBy(desc(schema.activityLog.createdAt), desc(schema.activityLog.id))
    .limit(limit)
    .all();
  // Wpisy CUDZYCH wydarzeń handlowych wypadają z historii obiektu dla handlowca
  // bez `handlowy/wszystkie` (src/lib/sales-scope.ts). Wpisy innych encji bez zmian.
  const user = getUser(c);
  const eventIds = [...new Set(entries.filter((e) => e.entityType === "calendar_event").map((e) => e.entityId))];
  const visible = new Set(filterVisibleEventIds(user, eventIds));
  const scoped = entries.filter((e) => e.entityType !== "calendar_event" || visible.has(e.entityId));
  return c.json({ success: true, data: attachEvents(scoped) });
});

// GET /activity/recent?limit=50&department=technical — ostatnie wpisy kalendarza
// (panel "Aktywność" w kalendarzu technicznym i handlowym).
//
// WYŁĄCZNIE wpisy `calendar_event` z działów, które użytkownik ogląda
// (src/lib/calendar-scope.ts). Do activity_log logują też Kadry (`hr_payroll`,
// `hr_contract` ze starymi/nowymi kwotami), Oferty, Zlecenia itd. — wcześniej
// feed oddawał je każdemu z kluczem kalendarza, a `?entityType=` pozwalał je
// wręcz wybrać (docs/AUDYT-UPRAWNIEN-B.md #8). Filtr idzie w SQL, żeby limit
// liczył się po odsianiu, a nie przed.
app.get("/recent", (c) => {
  const user = getUser(c);
  const viewable = viewableDepartments(user);
  if (viewable.length === 0) {
    return c.json({ success: false, error: "Brak dostępu do tej sekcji" }, 403);
  }
  const limit = parseLimit(c.req.query("limit"), 50, 500);
  const requested = c.req.query("department");
  const departments = requested
    ? viewable.filter((d) => d === requested)
    : viewable;
  if (departments.length === 0) {
    return c.json({ success: false, error: "Brak dostępu do kalendarza tego działu" }, 403);
  }
  const entries = db
    .select()
    .from(schema.activityLog)
    .where(
      and(
        eq(schema.activityLog.entityType, "calendar_event"),
        inArray(
          schema.activityLog.entityId,
          db
            .select({ id: schema.calendarEvents.id })
            .from(schema.calendarEvents)
            // Handlowiec: tylko wpisy SWOICH wydarzeń handlowych (src/lib/sales-scope.ts).
            .where(and(inArray(schema.calendarEvents.department, departments), eventVisibleSql(salesScope(user))))
        )
      )
    )
    .orderBy(desc(schema.activityLog.createdAt), desc(schema.activityLog.id))
    .limit(limit)
    .all();
  return c.json({ success: true, data: attachEvents(entries) });
});

export default app;
