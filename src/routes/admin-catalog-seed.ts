/**
 * Panel admina → Katalog startowy: zasianie towarów, usług i pakietów z ofert V-Tools
 * bez terminala. Montowane pod /api/admin/catalog-seed (src/routes/index.ts), WYŁĄCZNIE
 * dla administratora. Logika: src/lib/catalog-seed.ts. Opis: docs/SEED-KATALOG-VTOOLS.md.
 *
 *  GET  /plan   — plan „na sucho” (pełny przebieg + ROLLBACK, nic nie zapisuje),
 *                 stan (ostatnie zasianie), lista „do przejrzenia” na żywo, ustawienia.
 *  GET  /review — sama lista „do przejrzenia” (odświeżanie po powrocie z edycji).
 *  POST /apply  — `{ "confirm": true }`: kopia bazy → jedna transakcja; idempotentne.
 *
 * Żadnej trasy usuwającej dane — cofnięcie to przywrócenie kopii (Konserwacja).
 */
import { Hono } from "hono";
import { requireAdmin, getUser } from "../middleware/auth.js";
import { beginWork, isRestoreInProgress } from "../lib/maintenance.js";
import { getCompanyConfig } from "../lib/company-config.js";
import {
  SeedBusyError,
  SeedError,
  applyCatalogSeed,
  catalogReview,
  catalogSeedStatus,
  isCatalogSeedRunning,
  planCatalogSeed,
} from "../lib/catalog-seed.js";
import { listBackups } from "../lib/db-backup.js";
import { crossSiteReason } from "./admin-maintenance.js";

const app = new Hono();
app.use("*", requireAdmin);

/** Te same zasady co w Konserwacji: zapis tylko z panelu aplikacji, nie z obcej strony. */
app.use("*", async (c, next) => {
  if (c.req.method === "GET") return next();
  const reason = crossSiteReason({ get: (n) => c.req.header(n) });
  if (reason) return c.json({ success: false, error: "Ta operacja jest dostępna tylko z panelu aplikacji." }, 403);
  return next();
});

/** Raport bez ścieżek serwera — panel pokazuje tylko nazwę pliku kopii. */
function publicReport(rep: ReturnType<typeof planCatalogSeed>) {
  const { dbPath: _dbPath, backupPath, ...rest } = rep;
  return { ...rest, backupFile: backupPath ? backupPath.split("/").pop() ?? null : null };
}

/**
 * Stan + nazwa kopii sprzed OSTATNIEGO zasiania (z wpisu w dzienniku), o ile ten plik
 * nadal leży w data/backups — panel daje przycisk „Pobierz kopię sprzed zasiania”
 * (GET /api/admin/maintenance/backups/download?name=…).
 */
function status() {
  const st = catalogSeedStatus();
  if (!st.lastRun) return { ...st, lastRun: null };
  const m = /kopia bazy przed zasianiem: (\S+?\.db)\b/.exec(st.lastRun.summary);
  const name = m?.[1] ?? null;
  const backupFile = name && listBackups().some((b) => b.name === name) ? name : null;
  return { ...st, lastRun: { ...st.lastRun, backupFile } };
}

function settings() {
  const { values } = getCompanyConfig();
  return {
    warehouseMarkup: values.warehouseMarkup,
    minMarginPct: values.minMarginPct,
    recommended: { warehouseMarkup: "30–35", minMarginPct: 20 },
  };
}

function seedErrorResponse(e: unknown) {
  if (e instanceof SeedError) return { status: 422 as const, error: e.message };
  console.error("[catalog-seed] błąd:", e);
  return { status: 500 as const, error: "Nie udało się przygotować katalogu startowego — nic nie zapisano." };
}

app.get("/plan", (c) => {
  try {
    const plan = planCatalogSeed();
    return c.json({
      success: true,
      data: {
        plan: publicReport(plan),
        status: status(),
        review: catalogReview(),
        settings: settings(),
      },
    });
  } catch (e) {
    const r = seedErrorResponse(e);
    return c.json({ success: false, error: r.error }, r.status);
  }
});

app.get("/review", (c) => {
  try {
    return c.json({ success: true, data: { review: catalogReview(), settings: settings() } });
  } catch (e) {
    const r = seedErrorResponse(e);
    return c.json({ success: false, error: r.error }, r.status);
  }
});

app.post("/apply", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { confirm?: unknown } | null;
  if (!body || body.confirm !== true) {
    return c.json({ success: false, error: "Potwierdź zasianie katalogu (confirm: true)." }, 400);
  }
  if (isRestoreInProgress()) {
    return c.json({ success: false, error: "Trwa przywracanie bazy — spróbuj po jego zakończeniu." }, 409);
  }
  if (isCatalogSeedRunning()) {
    return c.json({ success: false, error: "Zasiewanie katalogu już trwa — poczekaj na jego koniec." }, 409);
  }
  const user = getUser(c);
  // Przywracanie bazy poczeka, aż skończymy (kopia + transakcja).
  const done = beginWork("zasianie katalogu startowego");
  try {
    const rep = await applyCatalogSeed({ user });
    console.log(
      `[catalog-seed] zasiane przez ${user?.email}: towary ${rep.towary.added.length}, usługi ${rep.uslugi.added.length}, pakiety ${rep.pakiety.added.length}` +
        (rep.backupPath ? `, kopia ${rep.backupPath}` : "")
    );
    return c.json({
      success: true,
      data: { report: publicReport(rep), status: status(), review: catalogReview(), settings: settings() },
    });
  } catch (e) {
    if (e instanceof SeedBusyError) return c.json({ success: false, error: e.message }, 409);
    const r = seedErrorResponse(e);
    return c.json({ success: false, error: r.error }, r.status);
  } finally {
    done();
  }
});

export default app;
