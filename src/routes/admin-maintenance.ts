/**
 * Panel admina → Konserwacja: tryb maintenance, pobranie i przywrócenie bazy.
 * Montowane pod /api/admin/maintenance (src/routes/index.ts), WYŁĄCZNIE dla admina.
 * Opis i pułapki: docs/MAINTENANCE-I-BACKUP.md.
 */
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { db } from "../db/index.js";
import { requireAdmin, getUser } from "../middleware/auth.js";
import { SESSION_COOKIE } from "../lib/auth/sessions.js";
import { logActivity, userLabelOf } from "../lib/activity-log.js";
import {
  MAINTENANCE_MESSAGE_MAX,
  getMaintenance,
  isRestoreInProgress,
  setMaintenance,
  setRestoreInProgress,
} from "../lib/maintenance.js";
import {
  RestoreValidationError,
  backupCurrent,
  carryAdminSession,
  cleanupTmp,
  downloadFileName,
  listBackups,
  liveDbInfo,
  maxUploadBytes,
  prepareRestoreCopy,
  removeQuiet,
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

// Przy starcie modułu: sprzątanie po przerwanych pobraniach/wgraniach.
cleanupTmp();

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
  const tmp = tempPath("download");
  let size: number;
  try {
    size = await snapshotTo(tmp);
  } catch (e) {
    removeQuiet(tmp);
    console.error("[maintenance] kopia do pobrania nie powiodła się:", e);
    return c.json({ success: false, error: "Nie udało się przygotować kopii bazy." }, 500);
  }
  const name = downloadFileName();
  audit(getUser(c), "created", `Pobrano kopię bazy (${name}, ${(size / 1024 / 1024).toFixed(1)} MB)`);
  const stream = createReadStream(tmp);
  // Plik pośredni znika po wysłaniu (także po zerwanym pobraniu); resztki sprząta cleanupTmp().
  stream.on("close", () => removeQuiet(tmp));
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
 * Przywrócenie bazy z wgranego pliku. Ciało = surowy plik (application/octet-stream),
 * potwierdzenie w `?confirm=PRZYWRÓĆ`. Gdy tryb maintenance jest wyłączony — włącza
 * go i ZOSTAWIA włączonym po przywróceniu (admin sprawdza dane, potem sam wyłącza).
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
    return c.json({ success: false, error: `Plik przekracza limit ${Math.round(max / 1024 / 1024)} MB.` }, 413);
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
  try {
    size = await streamToFile(body, tmp, max);
    validateUploadedDb(tmp);
  } catch (e) {
    removeQuiet(tmp);
    if (e instanceof RestoreValidationError) {
      return c.json({ success: false, error: e.message, problems: e.problems }, 400);
    }
    console.error("[maintenance] wgranie bazy nie powiodło się:", e);
    return c.json({ success: false, error: "Nie udało się odebrać pliku." }, 500);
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
  try {
    const prepared = prepareRestoreCopy(tmp);

    // Sesja admina z żywej bazy (cookie) → do kopii, jeśli konto istnieje w obu.
    const token = getCookie(c, SESSION_COOKIE);
    const sess = token ? db.select().from(sessions).where(eq(sessions.token, token)).get() : undefined;
    const sessionKept = carryAdminSession(
      tmp,
      sess ? { token: sess.token, userId: sess.userId, expiresAt: sess.expiresAt, email: user.email } : null
    );

    const backupPath = await backupCurrent("przed-przywroceniem");
    console.log(`[maintenance] kopia przed przywróceniem: ${backupPath}`);
    await swapIntoLive(tmp);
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
      `Przywrócono bazę z pliku (${(size / 1024 / 1024).toFixed(1)} MB, dociągnięte migracje: ${prepared.migrationsApplied}); kopia poprzedniej: ${backupPath.split("/").pop()}`
    );
    return c.json({
      success: true,
      data: {
        sizeBytes: size,
        backupFile: backupPath.split("/").pop(),
        migrationsApplied: prepared.migrationsApplied,
        sessionKept,
        maintenanceAutoEnabled,
      },
    });
  } catch (e) {
    console.error("[maintenance] przywracanie nie powiodło się:", e);
    if (e instanceof RestoreValidationError) {
      return c.json({ success: false, error: e.message, problems: e.problems }, 400);
    }
    return c.json(
      { success: false, error: `Przywracanie nie powiodło się — bieżąca baza bez zmian. ${(e as Error).message}` },
      500
    );
  } finally {
    setRestoreInProgress(false);
    removeQuiet(tmp);
  }
});

export default app;
