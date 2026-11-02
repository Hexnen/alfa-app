/**
 * Strażnik trybu konserwacji — montowany NA SAMEJ GÓRZE routera API
 * (src/routes/index.ts), przed /auth, /public, /share, /plugin i requireAuth.
 * Hono nie obejmuje middlewarem tras zarejestrowanych wcześniej, więc każda trasa
 * zamontowana nad nim byłaby furtką omijającą blokadę.
 *
 * Przepuszcza zawsze: /auth/* (logowanie, /auth/me, wylogowanie), /maintenance/status
 * i /admin/* (te mają własne requireAdmin). Zalogowany admin przechodzi wszędzie —
 * nie da się sam zablokować. Reszta dostaje 503 + `code: "MAINTENANCE"` +
 * nagłówek `X-Alfa-Maintenance: 1`, po którym front pokazuje stronę „Prace serwisowe”.
 *
 * W trakcie samej podmiany bazy (restore) 503 dostają wszyscy poza statusem —
 * baza ma wtedy założoną blokadę zapisu, a odpowiedzi z niej byłyby mylące.
 */
import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE, getSessionUser } from "../lib/auth/sessions.js";
import { isAdmin } from "../lib/auth/permissions.js";
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  getMaintenance,
  isRestoreInProgress,
} from "../lib/maintenance.js";

export const MAINTENANCE_HEADER = "X-Alfa-Maintenance";

function isAlwaysAllowed(path: string): boolean {
  return (
    path === "/maintenance/status" ||
    path === "/auth" ||
    path.startsWith("/auth/") ||
    path === "/admin" ||
    path.startsWith("/admin/")
  );
}

/** Czy żądanie pochodzi od zalogowanego admina (cookie sesji). */
export function requestIsAdmin(c: Context): boolean {
  try {
    const user = getSessionUser(getCookie(c, SESSION_COOKIE));
    return !!user && isAdmin(user);
  } catch {
    return false;
  }
}

export function maintenanceResponse(c: Context, message?: string) {
  c.header(MAINTENANCE_HEADER, "1");
  c.header("Retry-After", "30");
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      success: false,
      code: "MAINTENANCE",
      error: "Trwają prace serwisowe",
      message: message || DEFAULT_MAINTENANCE_MESSAGE,
    },
    503
  );
}

export async function maintenanceGuard(c: Context, next: Next) {
  const path = c.req.path.replace(/^\/api/, "");
  if (isRestoreInProgress()) {
    if (path === "/maintenance/status") return next();
    return maintenanceResponse(c, "Trwa przywracanie bazy danych — to potrwa chwilę.");
  }
  const state = getMaintenance();
  if (!state.enabled) return next();
  if (c.req.method === "OPTIONS") return next();
  if (isAlwaysAllowed(path)) return next();
  if (requestIsAdmin(c)) return next();
  return maintenanceResponse(c, state.message);
}
