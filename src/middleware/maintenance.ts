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
 *
 * Każde przepuszczone żądanie jest rejestrowane jako „operacja w toku” (trackRequest),
 * żeby restore mógł przed podmianą poczekać na żądania przepuszczone tuż przed
 * włączeniem blokady (bughunt 2026-11-A #3).
 */
import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE, getSessionUser } from "../lib/auth/sessions.js";
import { isAdmin } from "../lib/auth/permissions.js";
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  beginWork,
  getMaintenance,
  isRestoreInProgress,
  registerLiveFeed,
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
  if (state.enabled && c.req.method !== "OPTIONS" && !isAlwaysAllowed(path) && !requestIsAdmin(c)) {
    return maintenanceResponse(c, state.message);
  }
  return trackRequest(c, next, path);
}

/**
 * Trasy, których restore NIE czeka: sam status i panel konserwacji (restore to
 * żądanie z tego panelu; pobranie kopii rejestruje fazę snapshotu samo).
 */
function isUntracked(path: string): boolean {
  return path === "/maintenance/status" || path === "/admin/maintenance" || path.startsWith("/admin/maintenance/");
}

/** Strumień SSE „na żywo” (tylko do odczytu, nie kończy się sam) — zamykany przy restore. */
function isLiveFeed(path: string, method: string): boolean {
  return method === "GET" && /\/live$/.test(path);
}

/**
 * Rejestruje żądanie jako operację w toku (src/lib/maintenance.ts) do czasu, aż
 * odpowiedź naprawdę wyjdzie: strumienie SSE — do końca strumienia (asystent),
 * reszta — do zamknięcia odpowiedzi Node (`outgoing` z @hono/node-server), a bez
 * niego (testy przez app.request) — do powrotu z handlera.
 */
async function trackRequest(c: Context, next: Next, path: string) {
  if (isUntracked(path)) return next();
  const release = beginWork(`${c.req.method} ${path}`);
  let handedOff = false;
  try {
    await next();
    const res = c.res;
    const isSse = (res.headers.get("content-type") ?? "").includes("text/event-stream");
    if (isSse && res.body) {
      c.res = wrapSse(res, isLiveFeed(path, c.req.method), release);
      handedOff = true;
      return;
    }
    const outgoing = (c.env as { outgoing?: NodeJS.EventEmitter & { writableFinished?: boolean; destroyed?: boolean } } | undefined)
      ?.outgoing;
    if (outgoing && typeof outgoing.once === "function" && !outgoing.writableFinished && !outgoing.destroyed) {
      outgoing.once("close", release);
      handedOff = true;
    }
  } finally {
    if (!handedOff) release();
  }
}

function wrapSse(res: Response, live: boolean, release: () => void): Response {
  const reader = res.body!.getReader();
  let finished = false;
  let unregister: (() => void) | null = null;
  const finish = () => {
    if (finished) return;
    finished = true;
    unregister?.();
    release();
  };
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
    },
    async pull(ctrl) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          ctrl.close();
        } else ctrl.enqueue(value);
      } catch (e) {
        finish();
        ctrl.error(e);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  });
  if (live) {
    // Strumień „na żywo” nie blokuje restore — zostaje zamknięty i zwolniony od razu.
    release(); // zwolnienie jest idempotentne — finish() zawoła je drugi raz bez skutku
    unregister = registerLiveFeed(() => {
      finish();
      try {
        controller?.close();
      } catch {
        /* już zamknięty */
      }
      void reader.cancel("maintenance").catch(() => {});
    });
  }
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}
