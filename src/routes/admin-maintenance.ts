/**
 * Panel admina → Konserwacja: tryb maintenance, pobranie i przywrócenie bazy.
 * Montowane pod /api/admin/maintenance (src/routes/index.ts), WYŁĄCZNIE dla admina.
 * Opis i pułapki: docs/MAINTENANCE-I-BACKUP.md.
 */
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { closeSync, createReadStream, fstatSync, openSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { db } from "../db/index.js";
import { requireAdmin, getUser } from "../middleware/auth.js";
import { SESSION_COOKIE } from "../lib/auth/sessions.js";
import { logActivity, userLabelOf } from "../lib/activity-log.js";
import {
  MAINTENANCE_MESSAGE_MAX,
  beginWork,
  closeLiveFeeds,
  getMaintenance,
  isRestoreInProgress,
  restoreDrainTimeoutMs,
  setMaintenance,
  setRestoreInProgress,
  waitForIdle,
} from "../lib/maintenance.js";
import {
  BACKUPS_DIR,
  RestoreValidationError,
  backupCurrent,
  carryAdminSession,
  cleanupTmp,
  downloadFileName,
  freeBytes,
  listBackups,
  liveDbInfo,
  maxUploadBytes,
  prepareRestoreCopy,
  removeQuiet,
  requiredRestoreBytes,
  snapshotTo,
  streamToFile,
  swapIntoLive,
  tempPath,
  validateUploadedDb,
} from "../lib/db-backup.js";
import { sessions } from "../db/schema.js";
import { eq } from "drizzle-orm";

const app = new Hono();
app.use("*", requireAdmin);

/**
 * Ochrona przed wywołaniem z obcej strony (bughunt 2026-11-A #6). Cookie sesji ma
 * SameSite=Lax, więc NAWIGACJA z obcej strony (link, window.open) niesie sesję
 * admina — a GET /download ma skutki uboczne (pełna kopia na dysk, wpis w
 * dzienniku). Przeglądarki podają `Sec-Fetch-Site`; bez niego (stare przeglądarki)
 * porównujemy host z `Origin`/`Referer`. Klienci spoza przeglądarki (curl) nie
 * wysyłają żadnego z nich i przechodzą — mają i tak tylko to, co daje ich cookie.
 */
export function crossSiteReason(headers: { get(name: string): string | null | undefined }): string | null {
  const sfs = (headers.get("sec-fetch-site") ?? "").toLowerCase();
  if (sfs) return sfs === "same-origin" || sfs === "none" ? null : `Sec-Fetch-Site: ${sfs}`;
  const hosts = new Set(
    [headers.get("host"), headers.get("x-forwarded-host")]
      .flatMap((h) => (h ?? "").split(","))
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean)
  );
  const from = headers.get("origin") ?? headers.get("referer");
  if (!from) return null;
  if (from === "null") return "Origin: null";
  let host: string;
  try {
    host = new URL(from).host.toLowerCase();
  } catch {
    return "nieczytelny Origin/Referer";
  }
  return hosts.size === 0 || hosts.has(host) ? null : `obcy Origin/Referer (${host})`;
}

app.use("*", async (c, next) => {
  const reason = crossSiteReason({ get: (n) => c.req.header(n) });
  if (reason) {
    console.warn(`[maintenance] odrzucone żądanie z obcej strony (${reason}): ${c.req.method} ${c.req.path}`);
    return c.json({ success: false, error: "Ta operacja jest dostępna tylko z panelu aplikacji." }, 403);
  }
  return next();
});

/** Najwyżej jedna kopia do pobrania naraz (każda to pełny plik bazy w data/tmp). */
let downloadActive = false;

/**
 * Domyślny `requestTimeout` serwera Node (300 s) liczy CAŁE żądanie razem z ciałem —
 * upload 48 MB przy 1 Mb/s (~6,5 min) kończył się 408 (bughunt 2026-11-A #4). Na czas
 * wgrywania bazy wyłączamy go na serwerze (licznik — kilka żądań naraz), potem
 * przywracamy. `headersTimeout` zostaje, więc ochrona przed wiszącymi nagłówkami
 * działa dalej. Bez `c.env.incoming` (testy przez app.request) — nic nie robi.
 */
let relaxedUploads = 0;
let savedRequestTimeout: number | null = null;
function relaxRequestTimeout(env: unknown): () => void {
  const server = (env as { incoming?: { socket?: { server?: { requestTimeout?: number } } } } | undefined)?.incoming?.socket
    ?.server;
  if (!server || typeof server.requestTimeout !== "number") return () => {};
  if (relaxedUploads++ === 0) {
    savedRequestTimeout = server.requestTimeout;
    server.requestTimeout = 0;
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--relaxedUploads === 0 && savedRequestTimeout !== null) {
      server.requestTimeout = savedRequestTimeout;
      savedRequestTimeout = null;
    }
  };
}

/** Słowo do przepisania w oknie potwierdzenia (front pokazuje to samo). */
export const RESTORE_CONFIRM_WORD = "PRZYWRÓĆ";

/** Wpis do activity_log — dziennik zmian systemowych (entity_type = "database"). */
function audit(user: Parameters<typeof logActivity>[1]["user"], action: "updated" | "created" | "restored", summary: string) {
  try {
    logActivity(db, { entityType: "database", entityId: 0, user, action, summary });
  } catch (e) {
    console.error("[maintenance] nie udało się zapisać wpisu w activity_log:", e);
  }
}

// Przy starcie modułu (= start procesu): sprzątanie WSZYSTKICH resztek po przerwanych
// pobraniach/wgraniach poprzedniego procesu (także częściowych plików po ENOSPC).
{
  const removed = cleanupTmp({ startup: true });
  if (removed) console.log(`[maintenance] usunięto ${removed} plików pośrednich z data/tmp`);
}

app.get("/", (c) => {
  return c.json({
    success: true,
    data: {
      maintenance: getMaintenance(),
      restoreInProgress: isRestoreInProgress(),
      db: liveDbInfo(),
      backups: listBackups().slice(0, 20),
      maxUploadMb: Math.round(maxUploadBytes() / (1024 * 1024)),
      confirmWord: RESTORE_CONFIRM_WORD,
    },
  });
});

app.put("/", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { enabled?: unknown; message?: unknown };
  if (typeof body.enabled !== "boolean") {
    return c.json({ success: false, error: "Pole „enabled” musi być true/false." }, 400);
  }
  if (body.message !== undefined && typeof body.message !== "string") {
    return c.json({ success: false, error: "Komunikat musi być tekstem." }, 400);
  }
  if (typeof body.message === "string" && body.message.trim().length > MAINTENANCE_MESSAGE_MAX) {
    return c.json({ success: false, error: `Komunikat: max ${MAINTENANCE_MESSAGE_MAX} znaków.` }, 400);
  }
  if (isRestoreInProgress() && body.enabled === false) {
    return c.json({ success: false, error: "Trwa przywracanie bazy — poczekaj na koniec." }, 409);
  }
  const user = getUser(c);
  const prev = getMaintenance();
  const state = setMaintenance({ enabled: body.enabled, message: body.message as string | undefined, by: userLabelOf(user) });
  if (prev.enabled !== state.enabled) {
    audit(user, "updated", state.enabled ? "Włączono tryb prac serwisowych" : "Wyłączono tryb prac serwisowych");
    console.log(`[maintenance] ${state.enabled ? "WŁĄCZONY" : "wyłączony"} przez ${state.by}`);
  }
  return c.json({ success: true, data: state });
});

/** Spójna kopia bazy (online backup) jako plik do pobrania. */
app.get("/download", async (c) => {
  if (isRestoreInProgress()) {
    return c.json({ success: false, error: "Trwa przywracanie bazy — pobierz kopię po jego zakończeniu." }, 409);
  }
  if (downloadActive) {
    return c.json({ success: false, error: "Kopia bazy jest już przygotowywana lub pobierana — poczekaj na koniec." }, 409);
  }
  downloadActive = true;
  const tmp = tempPath("download");
  let size: number;
  // Faza snapshotu czyta żywą bazę — restore na nią poczeka (bughunt #3).
  const snapshotDone = beginWork("pobranie kopii bazy");
  try {
    size = await snapshotTo(tmp);
  } catch (e) {
    removeQuiet(tmp);
    downloadActive = false;
    console.error("[maintenance] kopia do pobrania nie powiodła się:", e);
    return c.json({ success: false, error: "Nie udało się przygotować kopii bazy." }, 500);
  } finally {
    snapshotDone();
  }
  const name = downloadFileName();
  audit(getUser(c), "created", `Pobrano kopię bazy (${name}, ${(size / 1024 / 1024).toFixed(1)} MB)`);
  const stream = createReadStream(tmp);
  // Plik pośredni znika po wysłaniu (także po zerwanym pobraniu); resztki sprząta cleanupTmp().
  stream.on("close", () => {
    removeQuiet(tmp);
    downloadActive = false;
  });
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.sqlite3",
      "Content-Length": String(size),
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

/**
 * Pobranie wskazanej kopii z `data/backups` (lista w GET /). Przyjmuje NAZWĘ pliku,
 * nie ścieżkę: tylko nazwy faktycznie zwracane przez listBackups(), bez separatorów
 * i `..`; po rozwiązaniu dowiązań plik musi leżeć w katalogu kopii. Bez usuwania
 * i bez przywracania z serwera — przywraca się pobrany plik („Przywróć bazę z pliku”).
 */
const BACKUP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.db$/;
app.get("/backups/download", (c) => {
  const name = c.req.query("name") ?? "";
  if (!BACKUP_NAME_RE.test(name) || name.includes("..") || name !== basename(name)) {
    return c.json({ success: false, error: "Nieprawidłowa nazwa kopii." }, 400);
  }
  if (!listBackups().some((b) => b.name === name)) {
    return c.json({ success: false, error: "Nie ma takiej kopii na serwerze." }, 404);
  }
  let fd: number;
  let size: number;
  try {
    const dir = realpathSync(BACKUPS_DIR);
    const real = realpathSync(join(BACKUPS_DIR, name));
    if (dirname(real) !== dir) throw new Error(`poza katalogiem kopii: ${real}`);
    fd = openSync(real, "r");
    const st = fstatSync(fd);
    if (!st.isFile()) {
      closeSync(fd);
      throw new Error("to nie jest zwykły plik");
    }
    size = st.size;
  } catch (e) {
    console.warn(`[maintenance] odrzucone pobranie kopii ${name}: ${(e as Error).message}`);
    return c.json({ success: false, error: "Nie ma takiej kopii na serwerze." }, 404);
  }
  audit(getUser(c), "created", `Pobrano kopię bazy z serwera (${name}, ${(size / 1024 / 1024).toFixed(1)} MB)`);
  const stream = createReadStream("", { fd, autoClose: true });
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.sqlite3",
      "Content-Length": String(size),
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

const MB = 1024 * 1024;

/**
 * Przywrócenie bazy z wgranego pliku. Ciało = surowy plik (application/octet-stream),
 * potwierdzenie w `?confirm=PRZYWRÓĆ`. Gdy tryb maintenance jest wyłączony — włącza
 * go i ZOSTAWIA włączonym po przywróceniu (admin sprawdza dane, potem sam wyłącza).
 * Gdy przywrócenie się NIE odbyło — automatycznie włączony tryb jest cofany.
 */
app.post("/restore", async (c) => {
  const confirm = (c.req.query("confirm") ?? "").trim().toUpperCase();
  if (confirm !== RESTORE_CONFIRM_WORD) {
    return c.json({ success: false, error: `Potwierdź przywrócenie słowem ${RESTORE_CONFIRM_WORD}.` }, 400);
  }
  if (isRestoreInProgress()) {
    return c.json({ success: false, error: "Przywracanie już trwa." }, 409);
  }
  const max = maxUploadBytes();
  const declared = Number(c.req.header("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    return c.json({ success: false, error: `Plik przekracza limit ${Math.round(max / MB)} MB.` }, 413);
  }
  if (Number.isFinite(declared) && declared > 0) {
    const free = freeBytes();
    const need = requiredRestoreBytes(declared, liveDbInfo().size);
    if (free !== null && free < need) {
      return c.json(
        {
          success: false,
          error: `Za mało miejsca na dysku: wolne ${(free / MB).toFixed(0)} MB, potrzeba ok. ${(need / MB).toFixed(0)} MB (plik roboczy + kopia bieżącej bazy + WAL podmiany).`,
        },
        507
      );
    }
  }
  const body = c.req.raw.body;
  if (!body) return c.json({ success: false, error: "Brak pliku w żądaniu." }, 400);

  const user = getUser(c);
  const label = userLabelOf(user);
  const tmp = tempPath("restore");
  let maintenanceAutoEnabled = false;
  let size = 0;

  // Wgranie + walidacja PRZED zablokowaniem aplikacji — śmieciowy plik nie powinien
  // nikogo wyrzucać na stronę prac serwisowych.
  const restoreTimeout = relaxRequestTimeout(c.env);
  try {
    size = await streamToFile(body, tmp, max);
    validateUploadedDb(tmp);
  } catch (e) {
    removeQuiet(tmp);
    if (e instanceof RestoreValidationError) {
      return c.json({ success: false, error: e.message, problems: e.problems }, 400);
    }
    // Upload chunked (bez Content-Length) ponad limit: bodyLimit (src/routes/index.ts)
    // przerywa strumień własnym błędem, zanim zliczy go streamToFile (bughunt #5).
    if ((e as Error)?.name === "BodyLimitError") {
      return c.json({ success: false, error: `Plik przekracza limit ${Math.round(max / MB)} MB.` }, 413);
    }
    const code = (e as NodeJS.ErrnoException)?.code;
    console.error("[maintenance] wgranie bazy nie powiodło się:", e);
    if (code === "ENOSPC" || code === "EDQUOT") {
      return c.json({ success: false, error: "Za mało miejsca na dysku serwera — plik nie został zapisany." }, 507);
    }
    return c.json({ success: false, error: "Nie udało się odebrać pliku." }, 500);
  } finally {
    restoreTimeout();
  }

  if (isRestoreInProgress()) {
    removeQuiet(tmp);
    return c.json({ success: false, error: "Przywracanie już trwa." }, 409);
  }
  if (!getMaintenance().enabled) {
    setMaintenance({ enabled: true, by: label });
    maintenanceAutoEnabled = true;
    audit(user, "updated", "Włączono tryb prac serwisowych (automatycznie, przed przywróceniem bazy)");
  }
  setRestoreInProgress(true);

  /** Cofnięcie automatycznie włączonego trybu, gdy do podmiany NIE doszło (bughunt #2). */
  const revertAutoMaintenance = (): boolean => {
    if (!maintenanceAutoEnabled) return false;
    try {
      setMaintenance({ enabled: false, by: label });
      maintenanceAutoEnabled = false;
      audit(user, "updated", "Wyłączono tryb prac serwisowych (automatycznie — przywrócenie bazy się nie odbyło)");
      return true;
    } catch (e) {
      console.error("[maintenance] nie udało się cofnąć trybu po nieudanym przywróceniu:", e);
      return false;
    }
  };

  let swapped = false;
  let backupName: string | null = null;
  try {
    // Od tej chwili nowe żądania dostają 503 — czekamy na te już w toku (zapis po
    // podmianie trafiłby do nowej bazy z id ze starej) i zamykamy strumienie „na żywo”.
    closeLiveFeeds();
    const drain = await waitForIdle(restoreDrainTimeoutMs());
    if (!drain.ok) {
      revertAutoMaintenance();
      const pending = [...new Set(drain.pending)].slice(0, 5);
      console.warn("[maintenance] przywracanie przerwane — operacje w toku:", drain.pending);
      return c.json(
        {
          success: false,
          error: `Trwają operacje użytkowników albo zadania w tle (${pending.join(", ")}) — baza bez zmian, spróbuj ponownie za chwilę.`,
          pending,
          maintenanceEnabled: getMaintenance().enabled,
        },
        409
      );
    }

    const prepared = prepareRestoreCopy(tmp);

    // Sesja admina z żywej bazy (cookie) → do kopii, jeśli konto istnieje w obu.
    const token = getCookie(c, SESSION_COOKIE);
    const sess = token ? db.select().from(sessions).where(eq(sessions.token, token)).get() : undefined;
    const sessionKept = carryAdminSession(
      tmp,
      sess ? { token: sess.token, userId: sess.userId, expiresAt: sess.expiresAt, email: user.email } : null
    );

    const backupPath = await backupCurrent("przed-przywroceniem");
    backupName = backupPath.split("/").pop() ?? null;
    console.log(`[maintenance] kopia przed przywróceniem: ${backupPath}`);
    const swap = await swapIntoLive(tmp);
    swapped = true;
    console.log(`[maintenance] baza przywrócona przez ${label} (${size} B, migracje +${prepared.migrationsApplied})`);

    // Po podmianie: konto master-admina z env (jeśli skonfigurowane) i poller poczty
    // z ustawieniami z NOWEJ bazy.
    try {
      const { ensureMasterAdmin } = await import("../../scripts/bootstrap-admin.js");
      await ensureMasterAdmin();
    } catch (e) {
      console.error("[maintenance] ensureMasterAdmin po przywróceniu:", e);
    }
    try {
      const { startMailPoller } = await import("../services/cma-mail.js");
      void startMailPoller();
    } catch (e) {
      console.error("[maintenance] restart pollera poczty po przywróceniu:", e);
    }
    audit(
      user,
      "restored",
      `Przywrócono bazę z pliku (${(size / 1024 / 1024).toFixed(1)} MB, dociągnięte migracje: ${prepared.migrationsApplied}); kopia poprzedniej: ${backupName}` +
        (swap.quickCheck === "ok" ? "" : `; UWAGA quick_check: ${swap.quickCheck}`)
    );
    if (swap.quickCheck !== "ok") {
      console.error(`[maintenance] po podmianie quick_check: ${swap.quickCheck}`);
      return c.json(
        {
          success: false,
          swapped: true,
          backupFile: backupName,
          maintenanceEnabled: getMaintenance().enabled,
          error: `Baza ZOSTAŁA podmieniona, ale kontrola po podmianie zgłosiła problem (quick_check: ${swap.quickCheck}). Tryb maintenance zostaje włączony. Poprzednia baza jest w data/backups/${backupName} — w razie potrzeby przywróć ją tym samym panelem.`,
        },
        500
      );
    }
    return c.json({
      success: true,
      data: {
        sizeBytes: size,
        backupFile: backupName,
        migrationsApplied: prepared.migrationsApplied,
        sessionKept,
        maintenanceAutoEnabled,
      },
    });
  } catch (e) {
    console.error("[maintenance] przywracanie nie powiodło się:", e);
    if (swapped) {
      // Błąd PO commicie podmiany — baza jest już nowa, trybu nie cofamy (bughunt #7).
      return c.json(
        {
          success: false,
          swapped: true,
          backupFile: backupName,
          maintenanceEnabled: getMaintenance().enabled,
          error: `Baza ZOSTAŁA podmieniona, ale krok po podmianie się nie powiódł: ${(e as Error).message}. Tryb maintenance zostaje włączony. Poprzednia baza: data/backups/${backupName}.`,
        },
        500
      );
    }
    const reverted = revertAutoMaintenance();
    const maintenanceEnabled = getMaintenance().enabled;
    if (e instanceof RestoreValidationError) {
      return c.json({ success: false, error: e.message, problems: e.problems, maintenanceEnabled }, 400);
    }
    const code = (e as NodeJS.ErrnoException)?.code;
    const reason = code === "ENOSPC" || code === "SQLITE_FULL" ? "za mało miejsca na dysku" : (e as Error).message;
    return c.json(
      {
        success: false,
        swapped: false,
        maintenanceEnabled,
        error: `Przywracanie nie powiodło się — bieżąca baza bez zmian${reverted ? ", tryb maintenance wyłączony z powrotem" : ""}. ${reason}`,
      },
      500
    );
  } finally {
    setRestoreInProgress(false);
    removeQuiet(tmp);
  }
});

export default app;
