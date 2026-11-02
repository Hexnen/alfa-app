/**
 * Tryb konserwacji + pobranie/przywrócenie bazy (docs/MAINTENANCE-I-BACKUP.md):
 *   npx tsx scripts/test-on-copy.ts scripts/test-maintenance.ts   # TYLKO na kopii bazy
 *
 * Skrypt odmawia pracy na data/alfa.db — przywracanie podmienia całą bazę.
 * Idzie przez CAŁY router API (src/routes/index.ts) zamontowany pod /api, z cookie
 * sesji wstawionej wprost do tabeli `sessions`.
 *
 * Sprawdza:
 *   • status publiczny (enabled/bypass), 503 + code MAINTENANCE + X-Alfa-Maintenance
 *     dla zwykłego usera i anonima na trasach zalogowanych i publicznych
 *     (/public, /share, /plugin, feed ICS, /technik, /stats),
 *   • przepuszczane: /auth/me, /maintenance/status, admin wszędzie, /admin/* dla nie-admina = 403,
 *   • stan w pliku data/maintenance.json (przeżywa „restart” = wyczyszczenie pamięci),
 *   • pobranie: tylko admin, nazwa alfa-YYYY-MM-DD-HHmm.db, nagłówek SQLite, integrity ok,
 *   • upload: brak potwierdzenia, śmieć, SQLite bez tabel, baza z obcą migracją → 400,
 *     baza bez zmian i maintenance nie włączony po odrzuceniu,
 *   • upload poprawnej STARSZEJ bazy: kopia w data/backups, dociągnięta migracja,
 *     marker widoczny przez żywe połączenie `db`, sesja admina zachowana,
 *     maintenance włączony automatycznie, wpis „restored” w activity_log.
 */
import { Hono } from "hono";
import Database from "better-sqlite3";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { db, schema, DB_PATH, DATA_DIR } from "../src/db/index.js";
import api from "../src/routes/index.js";
import { maintenanceFilePath, resetMaintenanceForTests, setMaintenance, getMaintenance } from "../src/lib/maintenance.js";
import { BACKUPS_DIR, TMP_DIR } from "../src/lib/db-backup.js";

if (resolve(DB_PATH) === resolve("./data/alfa.db")) {
  console.error("Ten test podmienia bazę — uruchom go przez scripts/test-on-copy.ts (ALFA_DB_PATH na kopię).");
  process.exit(1);
}

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 600)}`}`);
  if (!cond) failures++;
}

const app = new Hono();
app.route("/api", api);

const PREFIX = "testmaint";
const stampTok = () => `${PREFIX}${randomBytes(16).toString("hex")}`;

// Fikstury: admin + zwykły user z sesjami.
const adminUser = db
  .insert(schema.users)
  .values({ email: `${PREFIX}-admin`, passwordHash: "x", displayName: "Test Admin", role: "admin" })
  .returning()
  .get();
const plainUser = db
  .insert(schema.users)
  .values({ email: `${PREFIX}-user`, passwordHash: "x", displayName: "Test User", role: "user", permissions: JSON.stringify({ objects: "edit" }) as never })
  .returning()
  .get();
const adminTok = stampTok();
const userTok = stampTok();
const exp = Date.now() + 3600_000;
db.insert(schema.sessions).values([
  { token: adminTok, userId: adminUser.id, expiresAt: exp },
  { token: userTok, userId: plainUser.id, expiresAt: exp },
]).run();

const asAdmin = { cookie: `alfa_session=${adminTok}` };
const asUser = { cookie: `alfa_session=${userTok}` };

async function req(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const res = await app.request(`/api${path}`, init);
  let json: Record<string, unknown> = {};
  const ct = res.headers.get("content-type") ?? "";
  let buf: Buffer | null = null;
  if (ct.includes("json")) json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  else buf = Buffer.from(await res.arrayBuffer());
  return { res, json, buf };
}

try {
  resetMaintenanceForTests(true);

  // --- wyłączony ---
  {
    const s = await req("/maintenance/status");
    ok("status: wyłączony", s.res.status === 200 && (s.json.data as { enabled: boolean }).enabled === false, s.json);
    const st = await req("/stats", { headers: asUser });
    ok("wyłączony: zwykły user dostaje /stats", st.res.status === 200, st.json);
  }

  // --- uprawnienia panelu ---
  {
    const r = await req("/admin/maintenance", { headers: asUser });
    ok("GET /admin/maintenance dla nie-admina → 403", r.res.status === 403, r.json);
    const p = await req("/admin/maintenance", {
      method: "PUT",
      headers: { ...asUser, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    ok("PUT /admin/maintenance dla nie-admina → 403", p.res.status === 403, p.json);
    const anon = await req("/admin/maintenance/download");
    ok("download bez sesji → 401", anon.res.status === 401, anon.json);
    const d = await req("/admin/maintenance/download", { headers: asUser });
    ok("download dla nie-admina → 403", d.res.status === 403, d.json);
    const bad = await req("/admin/maintenance", {
      method: "PUT",
      headers: { ...asAdmin, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: "tak" }),
    });
    ok("PUT z enabled nie-boolean → 400", bad.res.status === 400, bad.json);
  }

  // --- włączenie ---
  {
    const p = await req("/admin/maintenance", {
      method: "PUT",
      headers: { ...asAdmin, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, message: "Wracamy o 15:00" }),
    });
    ok("admin włącza maintenance", p.res.status === 200 && (p.json.data as { enabled: boolean }).enabled, p.json);
    ok("stan zapisany w pliku data/maintenance.json", existsSync(maintenanceFilePath()) && maintenanceFilePath().startsWith(DATA_DIR));
    resetMaintenanceForTests(false); // „restart” procesu — stan wraca z pliku
    ok("stan przeżywa restart (odczyt z pliku)", getMaintenance().enabled && getMaintenance().message === "Wracamy o 15:00");
    const log = db.select().from(schema.activityLog).where(eq(schema.activityLog.entityType, "database")).all();
    ok("wpis w activity_log po włączeniu", log.some((l) => /Włączono tryb/.test(l.summary ?? "")), log.slice(-2));
  }

  // --- blokada ---
  {
    const cases: [string, RequestInit & { headers?: Record<string, string> }][] = [
      ["/stats", { headers: asUser }],
      ["/objects", { headers: asUser }],
      ["/stats", {}],
      ["/public/company-lookup/nip/1234567890", {}],
      ["/public/order-intake", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
      [`/share/${"a".repeat(43)}`, {}],
      ["/plugin/me", { headers: { Authorization: "Bearer xyz" } }],
      ["/calendar/feed.ics?token=abc", {}],
      ["/technik/jobs", { headers: asUser }],
      ["/calendar/live", { headers: asUser }],
    ];
    for (const [path, init] of cases) {
      const r = await req(path, init);
      ok(
        `maintenance: ${init.method ?? "GET"} ${path} (${init.headers?.cookie ? "user" : "anonim"}) → 503 MAINTENANCE`,
        r.res.status === 503 && r.json.code === "MAINTENANCE" && r.res.headers.get("X-Alfa-Maintenance") === "1",
        { status: r.res.status, json: r.json }
      );
    }
    const blocked = await req("/stats", { headers: asUser });
    ok("503 niesie komunikat admina", blocked.json.message === "Wracamy o 15:00", blocked.json);

    const me = await req("/auth/me", { headers: asUser });
    ok("/auth/me przepuszczone dla zwykłego usera", me.res.status === 200, me.json);
    const s = await req("/maintenance/status", { headers: asUser });
    const sd = s.json.data as { enabled: boolean; bypass: boolean; message: string };
    ok("status dla usera: enabled, bypass=false, komunikat", sd.enabled && !sd.bypass && sd.message === "Wracamy o 15:00", sd);
    const sa = await req("/maintenance/status", { headers: asAdmin });
    ok("status dla admina: bypass=true", (sa.json.data as { bypass: boolean }).bypass === true, sa.json);
    const st = await req("/stats", { headers: asAdmin });
    ok("admin dalej pracuje (/stats 200)", st.res.status === 200, st.json);
    const adm = await req("/admin/users", { headers: asUser });
    ok("/admin/* dla nie-admina → 403 (nie 503)", adm.res.status === 403, adm.json);
  }

  // --- pobranie ---
  let downloaded: Buffer;
  {
    const d = await req("/admin/maintenance/download", { headers: asAdmin });
    const cd = d.res.headers.get("content-disposition") ?? "";
    ok("download 200", d.res.status === 200, { status: d.res.status, json: d.json });
    ok("nazwa alfa-YYYY-MM-DD-HHmm.db", /attachment; filename="alfa-\d{4}-\d{2}-\d{2}-\d{4}\.db"/.test(cd), cd);
    downloaded = d.buf ?? Buffer.alloc(0);
    ok("plik zaczyna się nagłówkiem SQLite", downloaded.subarray(0, 16).toString("latin1") === "SQLite format 3\0");
    const p = join(DATA_DIR, "test-maint-download.db");
    writeFileSync(p, downloaded);
    const conn = new Database(p, { readonly: true });
    ok("pobrana kopia: integrity_check ok", conn.pragma("integrity_check", { simple: true }) === "ok");
    ok(
      "pobrana kopia zawiera świeże zapisy (sesja testowa)",
      !!conn.prepare("SELECT 1 FROM sessions WHERE token = ?").get(adminTok)
    );
    conn.close();
    // plik pośredni po pobraniu znika
    await new Promise((r) => setTimeout(r, 100));
    const left = existsSync(TMP_DIR) ? readdirSync(TMP_DIR).filter((n) => n.startsWith("download-")) : [];
    ok("plik pośredni pobrania sprzątnięty", left.length === 0, left);
  }

  // --- upload: odrzucenia ---
  const usersBefore = db.select().from(schema.users).all().length;
  setMaintenance({ enabled: false, by: "test" });
  {
    const post = (body: BodyInit, confirm = "PRZYWRÓĆ") =>
      req(`/admin/maintenance/restore?confirm=${encodeURIComponent(confirm)}`, {
        method: "POST",
        headers: { ...asAdmin, "Content-Type": "application/octet-stream" },
        body,
      });
    const noConfirm = await post(Buffer.from(downloaded), "tak");
    ok("upload bez słowa potwierdzenia → 400", noConfirm.res.status === 400, noConfirm.json);
    const userTry = await req(`/admin/maintenance/restore?confirm=${encodeURIComponent("PRZYWRÓĆ")}`, {
      method: "POST",
      headers: { ...asUser, "Content-Type": "application/octet-stream" },
      body: Buffer.from(downloaded),
    });
    ok("upload przez nie-admina → 403", userTry.res.status === 403, userTry.json);
    const junk = await post(Buffer.from("to nie jest baza ".repeat(100)));
    ok("upload śmieciowego pliku → 400 (zły nagłówek)", junk.res.status === 400 && /nagłówek/.test(String(junk.json.error)), junk.json);
    const fake = Buffer.concat([Buffer.from("SQLite format 3\0", "latin1"), randomBytes(8192)]);
    const fakeR = await post(fake);
    ok("upload pliku z nagłówkiem SQLite i śmieciem → 400", fakeR.res.status === 400, fakeR.json);

    const emptyPath = join(DATA_DIR, "test-maint-empty.db");
    const e = new Database(emptyPath);
    e.exec("CREATE TABLE foo (a); INSERT INTO foo VALUES (1);");
    e.close();
    const emptyR = await post(readFileSync(emptyPath));
    ok("upload obcej bazy SQLite → 400 brak tabel", emptyR.res.status === 400 && /Brak kluczowych tabel/.test(String(emptyR.json.error)), emptyR.json);

    const futurePath = join(DATA_DIR, "test-maint-future.db");
    writeFileSync(futurePath, downloaded);
    const f = new Database(futurePath);
    f.prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('x', ?)").run(9_999_999_999_999);
    f.close();
    const futureR = await post(readFileSync(futurePath));
    ok("upload bazy z migracją nowszą niż kod → 400", futureR.res.status === 400 && /nieznanych|nowsza/.test(String(futureR.json.error)), futureR.json);

    ok("po odrzuceniach maintenance dalej wyłączony", getMaintenance().enabled === false);
    ok("po odrzuceniach baza bez zmian", db.select().from(schema.users).all().length === usersBefore);
    const left = existsSync(TMP_DIR) ? readdirSync(TMP_DIR).filter((n) => n.startsWith("restore-")) : [];
    ok("pliki pośrednie uploadu sprzątnięte", left.length === 0, left);
  }

  // --- upload: poprawna, starsza baza ---
  {
    const oldPath = join(DATA_DIR, "test-maint-old.db");
    writeFileSync(oldPath, downloaded);
    const o = new Database(oldPath);
    // „Starsza” baza: cofamy ostatnią migrację (0120: kolumna see_all_notes) + znacznik.
    // `id` w __drizzle_migrations bywa NULL (SERIAL nie jest aliasem rowid w SQLite) — kasujemy po created_at.
    const last = o.prepare("SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1").get() as { created_at: number };
    o.exec("ALTER TABLE calendar_event_shares DROP COLUMN see_all_notes");
    o.prepare("DELETE FROM __drizzle_migrations WHERE created_at = ?").run(last.created_at);
    o.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?)").run(`${PREFIX}.marker`, "z-kopii");
    o.close();

    // Ślad w żywej bazie, którego NIE ma w kopii — po przywróceniu ma zniknąć.
    db.insert(schema.appSettings).values({ key: `${PREFIX}.live-only`, value: "1" }).run();

    const backupsBefore = existsSync(BACKUPS_DIR) ? readdirSync(BACKUPS_DIR).length : 0;
    const r = await req(`/admin/maintenance/restore?confirm=${encodeURIComponent("przywróć")}`, {
      method: "POST",
      headers: { ...asAdmin, "Content-Type": "application/octet-stream" },
      body: readFileSync(oldPath),
    });
    const d = r.json.data as { migrationsApplied: number; sessionKept: boolean; maintenanceAutoEnabled: boolean; backupFile: string };
    ok("restore 200", r.res.status === 200, r.json);
    ok("dociągnięta 1 migracja", d?.migrationsApplied === 1, d);
    ok("sesja admina zachowana", d?.sessionKept === true, d);
    ok("maintenance włączony automatycznie", d?.maintenanceAutoEnabled === true && getMaintenance().enabled, d);
    const backupsAfter = readdirSync(BACKUPS_DIR);
    ok(
      "kopia bieżącej bazy w data/backups (alfa-…-przed-przywroceniem.db)",
      backupsAfter.length === backupsBefore + 1 && backupsAfter.some((n) => /^alfa-\d{4}-\d{2}-\d{2}-\d{4}-przed-przywroceniem(-\d+)?\.db$/.test(n)),
      backupsAfter
    );
    const marker = db.select().from(schema.appSettings).where(eq(schema.appSettings.key, `${PREFIX}.marker`)).get();
    ok("żywe połączenie widzi dane z przywróconej kopii", marker?.value === "z-kopii", marker);
    const liveOnly = db.select().from(schema.appSettings).where(eq(schema.appSettings.key, `${PREFIX}.live-only`)).get();
    ok("dane spoza kopii zniknęły", !liveOnly, liveOnly);
    const cols = (db.$client.prepare("PRAGMA table_info(calendar_event_shares)").all() as { name: string }[]).map((c) => c.name);
    ok("migracja 0120 zastosowana po przywróceniu (see_all_notes)", cols.includes("see_all_notes"), cols);
    ok("integrity_check po przywróceniu", db.$client.pragma("integrity_check", { simple: true }) === "ok");
    const panel = await req("/admin/maintenance", { headers: asAdmin });
    ok("admin dalej zalogowany po przywróceniu", panel.res.status === 200, panel.json);
    const log = db.select().from(schema.activityLog).where(eq(schema.activityLog.entityType, "database")).all();
    ok("wpis „restored” w activity_log nowej bazy", log.some((l) => l.action === "restored"), log.slice(-2));
    const st = await req("/stats", { headers: asUser });
    ok("zwykły user nadal zablokowany po przywróceniu", st.res.status === 503, st.json);
  }
} finally {
  resetMaintenanceForTests(true);
  db.delete(schema.sessions).where(like(schema.sessions.token, `${PREFIX}%`)).run();
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}-%`)).run();
  db.delete(schema.appSettings).where(like(schema.appSettings.key, `${PREFIX}.%`)).run();
}

console.log(failures === 0 ? "\nWszystkie asercje przeszły." : `\n${failures} asercji nie przeszło.`);
process.exit(failures === 0 ? 0 : 1);
