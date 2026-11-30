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
 *   • regresje bughuntu 2026-11-A (docs/BUGHUNT-2026-11-A.md), sekcje „BUG #n”:
 *     #1 błąd zapisu w streamToFile nie kładzie procesu + sprzątanie data/tmp przy starcie,
 *     #2 nieudany restore cofa auto-włączony maintenance, #3 restore czeka na żądania
 *     w toku / tick w tle i zamyka SSE, #4 requestTimeout nie ucina wolnego uploadu
 *     (prawdziwy serve()), #5 chunked ponad limit → 413, #6 download cross-site → 403
 *     i jedna kopia naraz, #7 błąd po commicie podmiany ≠ „bez zmian”, #8 designer
 *     ładuje bramę maintenance.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import Database from "better-sqlite3";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import { serve } from "@hono/node-server";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { migrate as migrateDrizzle } from "drizzle-orm/better-sqlite3/migrator";
import { db, schema, DB_PATH, DATA_DIR } from "../src/db/index.js";
import api from "../src/routes/index.js";
import {
  activeWork,
  beginWork,
  getMaintenance,
  isRestoreInProgress,
  maintenanceFilePath,
  resetMaintenanceForTests,
  setMaintenance,
  trackBackgroundWork,
} from "../src/lib/maintenance.js";
import { BACKUPS_DIR, TMP_DIR, cleanupTmp, restoreTestHooks, streamToFile } from "../src/lib/db-backup.js";
import { crossSiteReason } from "../src/routes/admin-maintenance.js";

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

// Kopia nie może odebrać prawdziwej poczty (restore restartuje poller z ustawieniami bazy).
db.$client
  .prepare("UPDATE cma_mail_settings SET password = '', import_enabled = 0, patrol_enabled = 0, send_enabled = 0")
  .run();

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

  // ======================= REGRESJE BUGHUNT 2026-11-A =======================
  const CONFIRM = encodeURIComponent("PRZYWRÓĆ");
  const restorePost = (body: BodyInit, headers: Record<string, string> = {}) =>
    req(`/admin/maintenance/restore?confirm=${CONFIRM}`, {
      method: "POST",
      headers: { ...asAdmin, "Content-Type": "application/octet-stream", ...headers },
      body,
    });
  const objId = (db.$client.prepare("SELECT id FROM objects ORDER BY id LIMIT 1").get() as { id: number }).id;
  /** Żądanie z ciałem strumieniowym, które domykamy ręcznie (wolny klient). */
  function slowNote(text: string) {
    let push!: (s: string) => void;
    let end!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        push = (x) => ctrl.enqueue(new TextEncoder().encode(x));
        end = () => ctrl.close();
      },
    });
    push(`{"text":"${text}`);
    const pending = app.request(`/api/objects/${objId}/notes`, {
      method: "POST",
      headers: { ...asUser, "Content-Type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    return {
      finish: async () => {
        push('"}');
        end();
        return pending;
      },
    };
  }
  const noteRows = (text: string) => db.$client.prepare("SELECT id FROM object_notes WHERE text = ?").all(text) as { id: number }[];

  // --- BUG #1: błąd zapisu przy uploadzie nie kładzie procesu ---
  {
    const big = () =>
      new ReadableStream<Uint8Array>({
        start(ctrl) {
          for (let i = 0; i < 64; i++) ctrl.enqueue(new Uint8Array(256 * 1024));
          ctrl.close();
        },
      });
    let err: NodeJS.ErrnoException | null = null;
    if (existsSync("/dev/full")) {
      try {
        await streamToFile(big(), "/dev/full", 1024 * 1024 * 1024);
      } catch (e) {
        err = e as NodeJS.ErrnoException;
      }
      ok("BUG #1: streamToFile na /dev/full → odrzucona obietnica ENOSPC (proces żyje)", err?.code === "ENOSPC", err?.message);
    }
    err = null;
    try {
      await streamToFile(big(), join(DATA_DIR, "nie-ma-takiego-katalogu", "x.db"), 1024 * 1024 * 1024);
    } catch (e) {
      err = e as NodeJS.ErrnoException;
    }
    ok("BUG #1: streamToFile do nieistniejącego katalogu → odrzucona obietnica ENOENT", err?.code === "ENOENT", err?.message);

    // Sprzątanie przy starcie: resztki po martwym/tym samym procesie i stary format znikają,
    // plik innego ŻYWEGO procesu zostaje.
    const deadPid = 4_194_000 + Math.floor(Math.random() * 300);
    const mk = (name: string) => {
      writeFileSync(join(TMP_DIR, name), "x");
      return name;
    };
    const fDead = mk(`restore-p${deadPid}-${Date.now()}-aa.db`);
    const fDeadWal = mk(`restore-p${deadPid}-${Date.now()}-aa.db-wal`);
    const fOwn = mk(`restore-p${process.pid}-${Date.now()}-bb.db`);
    const fOld = mk(`download-${Date.now()}-cc.db`);
    const fAlive = mk(`restore-p${process.ppid}-${Date.now()}-dd.db`);
    cleanupTmp({ startup: true });
    const after = readdirSync(TMP_DIR);
    ok(
      "BUG #1: cleanupTmp przy starcie kasuje świeże resztki (martwy PID, własny PID, stary format, -wal)",
      ![fDead, fDeadWal, fOwn, fOld].some((n) => after.includes(n)),
      after
    );
    ok("BUG #1: cleanupTmp zostawia plik innego żywego procesu", after.includes(fAlive), after);
    rmSync(join(TMP_DIR, fAlive), { force: true });
    cleanupTmp();
  }

  // --- BUG #2: nieudany restore po walidacji cofa auto-włączony maintenance ---
  {
    const brokenPath = join(DATA_DIR, "test-maint-broken.db");
    writeFileSync(brokenPath, downloaded);
    const b = new Database(brokenPath);
    // Migracja „do dociągnięcia”, której kolumna już istnieje → runMigrations padnie na kopii.
    const last = b.prepare("SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1").get() as { created_at: number };
    b.prepare("DELETE FROM __drizzle_migrations WHERE created_at = ?").run(last.created_at);
    b.close();
    ok("BUG #2: przed próbą maintenance wyłączony", getMaintenance().enabled === false);
    const r = await restorePost(readFileSync(brokenPath));
    ok("BUG #2: nieudana migracja na kopii → 500 „bez zmian”", r.res.status === 500 && /bez zmian/.test(String(r.json.error)), r.json);
    ok("BUG #2: auto-włączony maintenance cofnięty", getMaintenance().enabled === false && r.json.maintenanceEnabled === false, r.json);
    ok("BUG #2: flaga restoreInProgress zgaszona", !isRestoreInProgress());
    const st = await req("/stats", { headers: asUser });
    ok("BUG #2: zwykły user pracuje po nieudanym restore", st.res.status === 200, st.json);

    // To samo, gdy awaria jest tuż przed commitem podmiany (np. pełny dysk przy backup()).
    restoreTestHooks.beforeSwap = () => {
      throw new Error("symulowana awaria przed podmianą");
    };
    const r2 = await restorePost(Buffer.from(downloaded));
    restoreTestHooks.beforeSwap = undefined;
    ok(
      "BUG #2: awaria przed commitem podmiany → 500 „bez zmian”, maintenance wyłączony",
      r2.res.status === 500 && /bez zmian/.test(String(r2.json.error)) && r2.json.swapped === false && !getMaintenance().enabled,
      r2.json
    );

    // Tryb włączony RĘCZNIE przed próbą — nieudany restore go nie wyłącza.
    setMaintenance({ enabled: true, by: "test" });
    const r3 = await restorePost(readFileSync(brokenPath));
    ok("BUG #2: ręcznie włączony tryb zostaje po nieudanym restore", r3.res.status === 500 && getMaintenance().enabled, r3.json);
    setMaintenance({ enabled: false, by: "test" });
  }

  // --- BUG #3: restore czeka na żądania w toku i pracę w tle ---
  {
    process.env.ALFA_RESTORE_DRAIN_MS = "400";
    // (a) żądanie w toku nie kończy się w limicie → 409, baza i tryb bez zmian
    const t1 = `${PREFIX}-NOTATKA-A-${Date.now()}`;
    const slow = slowNote(t1);
    await new Promise((r) => setTimeout(r, 30));
    ok("BUG #3: żądanie w toku zarejestrowane", activeWork().some((w) => /\/objects\/\d+\/notes/.test(w.label)), activeWork());
    const r = await restorePost(Buffer.from(downloaded));
    ok("BUG #3: restore przy żądaniu w toku → 409", r.res.status === 409 && Array.isArray(r.json.pending), r.json);
    ok("BUG #3: po 409 maintenance cofnięty i brak restoreInProgress", !getMaintenance().enabled && !isRestoreInProgress());
    const sr = await slow.finish();
    ok("BUG #3: żądanie usera kończy się normalnie (201) w niezmienionej bazie", sr.status === 201 && noteRows(t1).length === 1, sr.status);

    // (b) praca w tle (tick IMAP) blokuje podmianę do swojego końca
    const tickDone = beginWork("tick poczty IMAP (test)", "background");
    const rb = await restorePost(Buffer.from(downloaded));
    tickDone();
    ok(
      "BUG #3: restore w trakcie ticku w tle → 409 z nazwą operacji",
      rb.res.status === 409 && JSON.stringify(rb.json.pending).includes("tick poczty"),
      rb.json
    );
    let inside = 0;
    await trackBackgroundWork("x", async () => {
      inside = activeWork().filter((w) => w.kind === "background").length;
    });
    ok("BUG #3: trackBackgroundWork rejestruje i zwalnia", inside === 1 && activeWork().length === 0, activeWork());

    // (c) żądanie kończy się W TRAKCIE oczekiwania → restore przechodzi, zapis NIE trafia
    //     do przywróconej bazy (był przed podmianą — jest w kopii „przed przywróceniem”),
    //     a strumień SSE „na żywo” zostaje zamknięty.
    process.env.ALFA_RESTORE_DRAIN_MS = "10000";
    const live = await app.request("/api/calendar/live", { headers: asAdmin });
    const liveReader = live.body!.getReader();
    const first = await liveReader.read();
    ok("BUG #3: SSE /calendar/live otwarty (ramka ready)", live.status === 200 && !first.done, live.status);
    ok("BUG #3: SSE „na żywo” nie jest liczony jako operacja w toku", activeWork().length === 0, activeWork());
    const t2 = `${PREFIX}-NOTATKA-C-${Date.now()}`;
    const slow2 = slowNote(t2);
    await new Promise((r) => setTimeout(r, 30));
    const restoreP = restorePost(Buffer.from(downloaded));
    await new Promise((r) => setTimeout(r, 150));
    const userDuring = await req("/stats", { headers: asUser });
    ok("BUG #3: w trakcie oczekiwania nowe żądania dostają 503", userDuring.res.status === 503, userDuring.json);
    const sr2 = await slow2.finish();
    const rc = await restoreP;
    ok("BUG #3: restore po opróżnieniu → 200", rc.res.status === 200, rc.json);
    ok("BUG #3: żądanie z okna oczekiwania zakończone przed podmianą (201)", sr2.status === 201, sr2.status);
    ok("BUG #3: zapis z okna oczekiwania NIE trafił do przywróconej bazy", noteRows(t2).length === 0, noteRows(t2));
    const bk = new Database(join(BACKUPS_DIR, String((rc.json.data as { backupFile: string }).backupFile)), { readonly: true });
    ok(
      "BUG #3: zapis jest w kopii „przed przywróceniem”",
      !!bk.prepare("SELECT 1 FROM object_notes WHERE text = ?").get(t2)
    );
    bk.close();
    const endOfFeed = await Promise.race([
      liveReader.read().then((x) => x.done),
      new Promise<boolean>((r) => setTimeout(() => r(false), 2000)),
    ]);
    ok("BUG #3: strumień SSE „na żywo” zamknięty przy restore", endOfFeed === true);
    delete process.env.ALFA_RESTORE_DRAIN_MS;
    setMaintenance({ enabled: false, by: "test" });
  }

  // --- BUG #4: requestTimeout serwera nie ucina wolnego uploadu (prawdziwy serve()) ---
  {
    const server = serve({
      fetch: app.fetch,
      port: 0,
      hostname: "127.0.0.1",
      serverOptions: { requestTimeout: 1500, headersTimeout: 1000, connectionsCheckingInterval: 200 },
    }) as unknown as import("node:http").Server;
    await new Promise<void>((r) => (server.listening ? r() : server.once("listening", () => r())));
    const port = (server.address() as AddressInfo).port;
    const slowUpload = () =>
      new Promise<{ status: number; body: string; ms: number }>((resolve, reject) => {
        const t0 = Date.now();
        const rq = httpRequest(
          {
            host: "127.0.0.1",
            port,
            method: "POST",
            path: `/api/admin/maintenance/restore?confirm=${CONFIRM}`,
            headers: { ...asAdmin, "Content-Type": "application/octet-stream", "Transfer-Encoding": "chunked" },
          },
          (res) => {
            let b = "";
            res.on("data", (d) => (b += d));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, ms: Date.now() - t0 }));
          }
        );
        rq.on("error", reject);
        let i = 0;
        const iv = setInterval(() => {
          rq.write("to nie jest baza ".repeat(10));
          if (++i === 15) {
            clearInterval(iv);
            rq.end();
          }
        }, 200);
      });
    const up = await slowUpload();
    ok(
      "BUG #4: upload dłuższy niż requestTimeout serwera dochodzi do walidacji (400, nie 408)",
      up.status === 400 && /nagłówek/.test(up.body) && up.ms > 1500,
      up
    );
    ok("BUG #4: requestTimeout serwera przywrócony po uploadzie", server.requestTimeout === 1500, server.requestTimeout);
    // Rejestr żądań w toku na prawdziwym serwerze zwalnia się po zamknięciu odpowiedzi.
    await new Promise<void>((resolve) => {
      httpRequest({ host: "127.0.0.1", port, path: "/api/stats", headers: asUser }, (res) => {
        res.resume();
        res.on("end", () => resolve());
      }).end();
    });
    await new Promise((r) => setTimeout(r, 50));
    ok("BUG #3: serve() — żądanie zwolnione z rejestru po wysłaniu odpowiedzi", activeWork().length === 0, activeWork());
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }

  // --- BUG #5: chunked ponad limit → 413 ---
  {
    process.env.ALFA_DB_UPLOAD_MAX_MB = "1";
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (let i = 0; i < 12; i++) ctrl.enqueue(new Uint8Array(256 * 1024));
        ctrl.close();
      },
    });
    const r = await app.request(`/api/admin/maintenance/restore?confirm=${CONFIRM}`, {
      method: "POST",
      headers: { ...asAdmin, "Content-Type": "application/octet-stream" },
      body,
      duplex: "half",
    } as RequestInit);
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    delete process.env.ALFA_DB_UPLOAD_MAX_MB;
    ok("BUG #5: chunked ponad limit → 413 z limitem", r.status === 413 && /limit 1 MB/.test(String(j.error)), { status: r.status, j });
    const left = readdirSync(TMP_DIR).filter((n) => n.startsWith("restore-"));
    ok("BUG #5: brak resztek uploadu w data/tmp", left.length === 0, left);
  }

  // --- BUG #6: download z obcej strony i równoległe kopie ---
  {
    const logCount = () => db.select().from(schema.activityLog).where(eq(schema.activityLog.entityType, "database")).all().length;
    const before = logCount();
    const cross = await req("/admin/maintenance/download", {
      headers: { ...asAdmin, "Sec-Fetch-Site": "cross-site", Referer: "https://evil.example/" },
    });
    ok("BUG #6: download z Sec-Fetch-Site: cross-site → 403", cross.res.status === 403, cross.json);
    const sameSite = await req("/admin/maintenance/download", { headers: { ...asAdmin, "Sec-Fetch-Site": "same-site" } });
    ok("BUG #6: download z Sec-Fetch-Site: same-site → 403", sameSite.res.status === 403, sameSite.json);
    const ref = await req("/admin/maintenance/download", {
      headers: { ...asAdmin, Host: "alfa.example", Referer: "https://evil.example/x" },
    });
    ok("BUG #6: download z obcym Referer (bez Sec-Fetch-Site) → 403", ref.res.status === 403, ref.json);
    const restoreCross = await restorePost(Buffer.from("x"), { "Sec-Fetch-Site": "cross-site" });
    ok("BUG #6: restore z obcej strony → 403", restoreCross.res.status === 403, restoreCross.json);
    ok("BUG #6: odrzucone pobrania bez kopii na dysku i bez wpisów w dzienniku", logCount() === before && readdirSync(TMP_DIR).filter((n) => n.startsWith("download-")).length === 0);
    ok(
      "BUG #6: crossSiteReason przepuszcza same-origin / none / własny Origin",
      crossSiteReason(new Headers({ "sec-fetch-site": "same-origin" })) === null &&
        crossSiteReason(new Headers({ "sec-fetch-site": "none" })) === null &&
        crossSiteReason(new Headers({ host: "alfa.example", origin: "https://alfa.example" })) === null &&
        crossSiteReason(new Headers({})) === null
    );

    // Najwyżej jedna kopia naraz.
    const first = await app.request("/api/admin/maintenance/download", { headers: { ...asAdmin, "Sec-Fetch-Site": "same-origin" } });
    const second = await req("/admin/maintenance/download", { headers: asAdmin });
    ok("BUG #6: druga równoległa kopia → 409", first.status === 200 && second.res.status === 409, second.json);
    await first.arrayBuffer();
    await new Promise((r) => setTimeout(r, 100));
    const third = await req("/admin/maintenance/download", { headers: asAdmin });
    ok("BUG #6: po zakończeniu pobrania kolejna kopia → 200", third.res.status === 200, third.json);
    await new Promise((r) => setTimeout(r, 100));
  }

  // --- BUG #7: błąd PO commicie podmiany nie jest „bieżąca baza bez zmian” ---
  {
    restoreTestHooks.afterSwap = () => {
      throw new Error("symulowane uszkodzenie po podmianie");
    };
    db.insert(schema.appSettings).values({ key: `${PREFIX}.przed-7`, value: "1" }).run();
    const r = await restorePost(Buffer.from(downloaded));
    restoreTestHooks.afterSwap = undefined;
    ok(
      "BUG #7: błąd po podmianie → 500 „ZOSTAŁA podmieniona”, z plikiem kopii",
      r.res.status === 500 && r.json.swapped === true && /ZOSTAŁA podmieniona/.test(String(r.json.error)) && !/bez zmian/.test(String(r.json.error)) && typeof r.json.backupFile === "string",
      r.json
    );
    ok("BUG #7: baza faktycznie podmieniona (ślad sprzed restore zniknął)", !db.select().from(schema.appSettings).where(eq(schema.appSettings.key, `${PREFIX}.przed-7`)).get());
    ok("BUG #7: maintenance zostaje włączony po podmianie", getMaintenance().enabled && r.json.maintenanceEnabled === true, r.json);
    ok("BUG #7: restoreInProgress zgaszony", !isRestoreInProgress());
    setMaintenance({ enabled: false, by: "test" });
  }

  // --- BUG #8: designer ładuje bramę maintenance ---
  {
    const html = readFileSync("frontend/public/monitoring/designer.html", "utf8");
    const gate = readFileSync("frontend/public/monitoring/maintenance-gate.js", "utf8");
    const gateIdx = html.indexOf('<script src="maintenance-gate.js"></script>');
    const firstInline = html.indexOf("<script>");
    ok("BUG #8: designer.html ładuje maintenance-gate.js przed własnymi skryptami", gateIdx > 0 && gateIdx < firstInline);
    let parses = true;
    try {
      new Function(gate);
    } catch {
      parses = false;
    }
    ok("BUG #8: maintenance-gate.js reaguje na 503 + X-Alfa-Maintenance i status", parses && gate.includes("X-Alfa-Maintenance") && gate.includes("/api/maintenance/status"));
  }

  // --- upload: poprawna, STARSZA baza (kopia sprzed wdrożenia ostatnich OLD_K migracji) ---
  // Nie „cofamy” ręcznie konkretnej migracji (test pękał po każdej nowej migracji):
  // budujemy świeżą bazę migracjami tylko do N−OLD_K (journal przycięty w kopii katalogu
  // migracji), przelewamy do niej dane z pobranej kopii (wspólne tabele/kolumny) i dopiero
  // to przywracamy. Po przywróceniu schemat ma być identyczny z bieżącym.
  const OLD_K = 2;
  const MIGR_DIR = "./src/db/migrations";
  const journal = JSON.parse(readFileSync(join(MIGR_DIR, "meta/_journal.json"), "utf8")) as {
    entries: { tag: string; when: number }[];
  };
  /** Sygnatura schematu: tabele (bez wewnętrznych) → kolumny + indeksy, posortowane. */
  const schemaSig = (conn: Database.Database) => {
    const tables = (
      conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations' ORDER BY name")
        .all() as { name: string }[]
    ).map((t) => t.name);
    return JSON.stringify(
      tables.map((t) => ({
        t,
        cols: (conn.prepare(`PRAGMA table_xinfo("${t}")`).all() as Record<string, unknown>[])
          .map((c) => `${c.name}|${c.type}|${c.notnull}|${c.dflt_value}|${c.pk}|${c.hidden}`)
          .sort(),
        idx: (conn.prepare(`PRAGMA index_list("${t}")`).all() as { name: string; unique: number }[])
          .map((i) => `${i.name}|${i.unique}`)
          .sort(),
      }))
    );
  };
  /** Różnice sygnatur do komunikatu błędu: [tabela, tylko-w-a, tylko-w-b]. */
  const sigDiff = (a: string, b: string) => {
    type T = { t: string; cols: string[]; idx: string[] };
    const ma = new Map((JSON.parse(a) as T[]).map((x) => [x.t, [...x.cols, ...x.idx]]));
    const mb = new Map((JSON.parse(b) as T[]).map((x) => [x.t, [...x.cols, ...x.idx]]));
    const out: unknown[] = [];
    for (const t of new Set([...ma.keys(), ...mb.keys()])) {
      const xa = ma.get(t) ?? [];
      const xb = mb.get(t) ?? [];
      const onlyA = xa.filter((x) => !xb.includes(x));
      const onlyB = xb.filter((x) => !xa.includes(x));
      if (onlyA.length || onlyB.length || !ma.has(t) || !mb.has(t)) out.push([t, onlyA, onlyB]);
    }
    return out;
  };
  const currentSig = (() => {
    const p = join(DATA_DIR, "test-maint-download.db");
    const c = new Database(p, { readonly: true });
    try {
      return schemaSig(c);
    } finally {
      c.close();
    }
  })();
  // Wzorzec „pełny schemat” = świeża baza po WSZYSTKICH migracjach. Nie porównujemy z żywą
  // bazą: jej historia może odbiegać od migracji (np. dev z 2026-11 nie ma indeksu z 0078,
  // pominiętej przez `when` mniejszy od 0077 — patrz pułapka kolejności migracji po `when`).
  const freshFullSig = (() => {
    const p = join(DATA_DIR, "test-maint-fresh-full.db");
    rmSync(p, { force: true });
    const c = new Database(p);
    try {
      c.pragma("foreign_keys = OFF");
      migrateDrizzle(drizzleSqlite(c), { migrationsFolder: MIGR_DIR });
      return schemaSig(c);
    } finally {
      c.close();
      rmSync(p, { force: true });
    }
  })();
  {
    const oldMigrDir = join(DATA_DIR, "test-maint-migrations-old");
    const oldPath = join(DATA_DIR, "test-maint-old.db");
    rmSync(oldMigrDir, { recursive: true, force: true });
    rmSync(oldPath, { force: true });
    cpSync(MIGR_DIR, oldMigrDir, { recursive: true });
    const kept = journal.entries.slice(0, journal.entries.length - OLD_K);
    const dropped = journal.entries.slice(journal.entries.length - OLD_K);
    writeFileSync(join(oldMigrDir, "meta/_journal.json"), JSON.stringify({ ...journal, entries: kept }));

    const o = new Database(oldPath);
    o.pragma("foreign_keys = OFF");
    migrateDrizzle(drizzleSqlite(o), { migrationsFolder: oldMigrDir });
    const oldApplied = (o.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get() as { n: number }).n;
    ok(`starsza kopia: zastosowane migracje N−${OLD_K}`, oldApplied === journal.entries.length - OLD_K, { oldApplied, code: journal.entries.length });
    const ddl = dropped.map((e) => readFileSync(join(MIGR_DIR, `${e.tag}.sql`), "utf8")).join("\n");
    if (/\b(CREATE|ALTER|DROP)\b/i.test(ddl.replace(/--.*$/gm, ""))) {
      ok(`starsza kopia: schemat faktycznie sprzed ${dropped.map((e) => e.tag).join(", ")}`, schemaSig(o) !== freshFullSig);
    }

    // Dane z pobranej kopii (z kontem i sesją admina) → wspólne tabele/kolumny starszego schematu.
    o.exec(`ATTACH DATABASE '${join(DATA_DIR, "test-maint-download.db").replace(/'/g, "''")}' AS src`);
    const srcTables = new Set(
      (o.prepare("SELECT name FROM src.sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
    );
    const oldTables = (
      o
        .prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations'")
        .all() as { name: string }[]
    ).map((r) => r.name);
    o.transaction(() => {
      for (const t of oldTables) {
        if (!srcTables.has(t)) continue;
        o.prepare(`DELETE FROM main."${t}"`).run(); // ewentualne wiersze seedowane przez migracje
        // table_info pomija kolumny generowane — tych nie da się wstawiać.
        const srcCols = new Set((o.prepare(`PRAGMA src.table_info("${t}")`).all() as { name: string }[]).map((c) => c.name));
        const cols = (o.prepare(`PRAGMA main.table_info("${t}")`).all() as { name: string }[])
          .map((c) => c.name)
          .filter((c) => srcCols.has(c))
          .map((c) => `"${c}"`)
          .join(", ");
        o.exec(`INSERT INTO main."${t}" (${cols}) SELECT ${cols} FROM src."${t}"`);
      }
    })();
    o.exec("DETACH DATABASE src");
    o.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?)").run(`${PREFIX}.marker`, "z-kopii");
    ok("starsza kopia: integrity_check + brak naruszeń FK", o.pragma("integrity_check", { simple: true }) === "ok" && (o.pragma("foreign_key_check") as unknown[]).length === 0);
    o.close();
    rmSync(oldMigrDir, { recursive: true, force: true });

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
    ok(`dociągnięte ${OLD_K} migracje`, d?.migrationsApplied === OLD_K, d);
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
    ok(
      `schemat po przywróceniu = świeża baza po wszystkich migracjach (dociągnięte ${dropped.map((e) => e.tag).join(", ")})`,
      schemaSig(db.$client) === freshFullSig,
      sigDiff(schemaSig(db.$client), freshFullSig)
    );
    ok("integrity_check po przywróceniu", db.$client.pragma("integrity_check", { simple: true }) === "ok");
    const panel = await req("/admin/maintenance", { headers: asAdmin });
    ok("admin dalej zalogowany po przywróceniu", panel.res.status === 200, panel.json);
    const log = db.select().from(schema.activityLog).where(eq(schema.activityLog.entityType, "database")).all();
    ok("wpis „restored” w activity_log nowej bazy", log.some((l) => l.action === "restored"), log.slice(-2));
    const st = await req("/stats", { headers: asUser });
    ok("zwykły user nadal zablokowany po przywróceniu", st.res.status === 503, st.json);
  }

  // --- upload: kopia na AKTUALNYM schemacie (wszystkie migracje) → 0 migracji, dane z kopii ---
  {
    const curPath = join(DATA_DIR, "test-maint-current.db");
    writeFileSync(curPath, downloaded);
    const c = new Database(curPath);
    c.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?)").run(`${PREFIX}.marker-cur`, "z-kopii-biezacej");
    c.close();
    db.insert(schema.appSettings).values({ key: `${PREFIX}.live-only-cur`, value: "1" }).run();
    const r = await restorePost(readFileSync(curPath));
    const d = r.json.data as { migrationsApplied: number } | undefined;
    ok("bieżąca kopia: restore 200, 0 dociągniętych migracji", r.res.status === 200 && d?.migrationsApplied === 0, r.json);
    const m = db.select().from(schema.appSettings).where(eq(schema.appSettings.key, `${PREFIX}.marker-cur`)).get();
    const lo = db.select().from(schema.appSettings).where(eq(schema.appSettings.key, `${PREFIX}.live-only-cur`)).get();
    ok("bieżąca kopia: dane jak w kopii", m?.value === "z-kopii-biezacej" && !lo, { m, lo });
    ok("bieżąca kopia: schemat bez zmian", schemaSig(db.$client) === currentSig);
    const panel = await req("/admin/maintenance", { headers: asAdmin });
    ok("bieżąca kopia: admin pracuje dalej", panel.res.status === 200, panel.json);
    rmSync(curPath, { force: true });
  }
} finally {
  resetMaintenanceForTests(true);
  db.delete(schema.sessions).where(like(schema.sessions.token, `${PREFIX}%`)).run();
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}-%`)).run();
  db.delete(schema.appSettings).where(like(schema.appSettings.key, `${PREFIX}.%`)).run();
}

console.log(failures === 0 ? "\nWszystkie asercje przeszły." : `\n${failures} asercji nie przeszło.`);
process.exit(failures === 0 ? 0 : 1);
