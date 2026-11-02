/**
 * Kopia i przywracanie bazy z panelu admina (docs/MAINTENANCE-I-BACKUP.md).
 *
 * KOPIA: `backup()` better-sqlite3 (online backup API SQLite) do pliku tymczasowego
 * w `data/tmp/`, a dopiero ten plik idzie do przeglądarki. Surowy `alfa.db` przy
 * włączonym WAL bywa niekompletny (świeże zapisy siedzą w `-wal`). `VACUUM INTO`
 * też dałby spójną kopię, ale blokuje pętlę zdarzeń na cały czas kopiowania —
 * `backup()` idzie krokami i oddaje sterowanie między nimi.
 *
 * PRZYWRACANIE (bez restartu procesu):
 *   1. plik wgrany strumieniowo do `data/tmp/restore-<losowe>.db` (nazwa NIE pochodzi
 *      od użytkownika → brak path traversal; katalog poza `frontend/dist`),
 *   2. walidacja: nagłówek SQLite, `integrity_check`, kluczowe tabele, tabela migracji
 *      drizzle, brak migracji nieznanych kodowi / nowszych niż kod,
 *   3. brakujące migracje dociągane NA KOPII ROBOCZEJ (runMigrations(tempPath)),
 *   4. obowiązkowa kopia bieżącej bazy do `data/backups/alfa-…-przed-przywroceniem.db`,
 *   5. podmiana: `backup()` z kopii roboczej DO pliku żywej bazy. To jedna transakcja
 *      zapisu po stronie celu — czytelnicy (połączenie aplikacji) do jej końca widzą
 *      starą zawartość, a po commicie od razu nową (SQLite wykrywa zmianę schematu
 *      i sam przygotowuje zapytania od nowa). Dzięki temu NIE trzeba otwierać od nowa
 *      połączenia `db`, które importuje pół aplikacji, ani restartować procesu
 *      (w dev `tsx watch` po exit nie wstaje sam).
 */
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, DB_PATH, sqliteRaw } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";

export const TMP_DIR = join(DATA_DIR, "tmp");
export const BACKUPS_DIR = join(DATA_DIR, "backups");

const MB = 1024 * 1024;
/** Sufit wgrywanej bazy (env ALFA_DB_UPLOAD_MAX_MB, domyślnie 1024 MB). */
export function maxUploadBytes(): number {
  const n = Number(process.env.ALFA_DB_UPLOAD_MAX_MB);
  return (Number.isFinite(n) && n > 0 ? n : 1024) * MB;
}

/** Tabele, bez których plik nie jest bazą tej aplikacji. */
export const REQUIRED_TABLES = [
  "__drizzle_migrations",
  "users",
  "sessions",
  "objects",
  "contractors",
  "orders",
  "activity_log",
  "app_settings",
];

const SQLITE_MAGIC = Buffer.from("SQLite format 3\0", "latin1");

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** `YYYY-MM-DD-HHmm` w czasie lokalnym procesu (Europe/Warsaw, src/lib/tz.ts). */
export function stamp(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function downloadFileName(d = new Date()): string {
  return `alfa-${stamp(d)}.db`;
}

/** Losowa ścieżka w data/tmp — jedyne miejsce, gdzie lądują pliki pośrednie. */
export function tempPath(prefix: "download" | "restore"): string {
  ensureDir(TMP_DIR);
  return join(TMP_DIR, `${prefix}-${Date.now()}-${randomBytes(8).toString("hex")}.db`);
}

/** Usuwa pliki pośrednie starsze niż `maxAgeMs` (przerwane pobrania/wgrania). */
export function cleanupTmp(maxAgeMs = 60 * 60 * 1000): void {
  if (!existsSync(TMP_DIR)) return;
  const now = Date.now();
  for (const name of readdirSync(TMP_DIR)) {
    if (!/^(download|restore)-/.test(name)) continue;
    const p = join(TMP_DIR, name);
    try {
      if (now - statSync(p).mtimeMs > maxAgeMs) rmSync(p, { force: true });
    } catch {
      /* plik zniknął w międzyczasie */
    }
  }
}

export function removeQuiet(path: string): void {
  for (const p of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
    try {
      rmSync(p, { force: true });
    } catch {
      /* nic */
    }
  }
}

/** Spójna kopia żywej bazy do wskazanego pliku (online backup, WAL-safe). */
export async function snapshotTo(dest: string): Promise<number> {
  await sqliteRaw.backup(dest);
  return statSync(dest).size;
}

/** Kopia bezpieczeństwa przed podmianą — `data/backups/alfa-YYYY-MM-DD-HHmm-<etykieta>.db`. */
export async function backupCurrent(label = "przed-przywroceniem"): Promise<string> {
  ensureDir(BACKUPS_DIR);
  let path = join(BACKUPS_DIR, `alfa-${stamp()}-${label}.db`);
  for (let i = 2; existsSync(path); i++) path = join(BACKUPS_DIR, `alfa-${stamp()}-${label}-${i}.db`);
  await snapshotTo(path);
  return path;
}

export function listBackups(): { name: string; size: number; mtime: string }[] {
  if (!existsSync(BACKUPS_DIR)) return [];
  return readdirSync(BACKUPS_DIR)
    .filter((n) => n.endsWith(".db"))
    .map((name) => {
      const st = statSync(join(BACKUPS_DIR, name));
      return { name, size: st.size, mtime: st.mtime.toISOString() };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime));
}

/** Migracje znane kodowi (`when` z journala drizzle). */
export function codeMigrations(): { count: number; maxWhen: number; whens: Set<number> } {
  const journal = JSON.parse(readFileSync("./src/db/migrations/meta/_journal.json", "utf8")) as {
    entries: { when: number }[];
  };
  const whens = new Set(journal.entries.map((e) => Number(e.when)));
  return { count: journal.entries.length, maxWhen: Math.max(...whens), whens };
}

export interface DbMigrationInfo {
  applied: number;
  lastAppliedAt: number | null;
}

export function migrationInfo(conn: Database.Database): DbMigrationInfo {
  const row = conn
    .prepare("SELECT count(*) AS n, max(created_at) AS m FROM __drizzle_migrations")
    .get() as { n: number; m: number | null };
  return { applied: Number(row.n), lastAppliedAt: row.m === null ? null : Number(row.m) };
}

export function liveDbInfo() {
  const size = existsSync(DB_PATH) ? statSync(DB_PATH).size : 0;
  const walPath = `${DB_PATH}-wal`;
  const walSize = existsSync(walPath) ? statSync(walPath).size : 0;
  return { size, walSize, migrations: migrationInfo(sqliteRaw), code: { count: codeMigrations().count } };
}

export class RestoreValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(problems.join(" "));
  }
}

export interface ValidationResult {
  pageSize: number;
  migrations: DbMigrationInfo;
  pendingMigrations: number;
  tables: number;
}

/**
 * Sprawdza wgrany plik. Rzuca RestoreValidationError z listą problemów (po polsku).
 * Otwiera plik TYLKO do odczytu — sama walidacja niczego w nim nie zmienia.
 */
export function validateUploadedDb(path: string): ValidationResult {
  const size = statSync(path).size;
  if (size < 512) throw new RestoreValidationError(["Plik jest za mały, żeby był bazą SQLite."]);

  const head = Buffer.alloc(16);
  const fd = openSync(path, "r");
  try {
    readSync(fd, head, 0, 16, 0);
  } finally {
    closeSync(fd);
  }
  if (!head.equals(SQLITE_MAGIC)) {
    throw new RestoreValidationError(["To nie jest plik bazy SQLite (zły nagłówek)."]);
  }

  let conn: Database.Database;
  try {
    conn = new Database(path, { readonly: true, fileMustExist: true });
  } catch (e) {
    throw new RestoreValidationError([`Nie da się otworzyć bazy: ${(e as Error).message}`]);
  }
  try {
    const problems: string[] = [];
    let integrity: string[];
    try {
      integrity = (conn.pragma("integrity_check(20)") as { integrity_check: string }[]).map((r) => r.integrity_check);
    } catch (e) {
      throw new RestoreValidationError([`Kontrola spójności nie powiodła się: ${(e as Error).message}`]);
    }
    if (!(integrity.length === 1 && integrity[0] === "ok")) {
      throw new RestoreValidationError([`Baza jest uszkodzona (integrity_check): ${integrity.slice(0, 3).join("; ")}`]);
    }

    const tables = new Set(
      (conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
    );
    const missing = REQUIRED_TABLES.filter((t) => !tables.has(t));
    if (missing.length) problems.push(`Brak kluczowych tabel: ${missing.join(", ")} — to nie jest baza Alfa App.`);
    if (problems.length) throw new RestoreValidationError(problems);

    const info = migrationInfo(conn);
    const code = codeMigrations();
    const rows = conn.prepare("SELECT created_at FROM __drizzle_migrations").all() as { created_at: number }[];
    const unknown = rows.filter((r) => !code.whens.has(Number(r.created_at)));
    if (unknown.length) {
      problems.push(
        `Baza zawiera ${unknown.length} migracji nieznanych tej wersji aplikacji (nowsza wersja albo inna gałąź) — najpierw wdroż kod, z którego pochodzi kopia.`
      );
    }
    if (info.lastAppliedAt !== null && info.lastAppliedAt > code.maxWhen) {
      problems.push("Ostatnia migracja bazy jest nowsza niż najnowsza migracja w kodzie.");
    }
    if (problems.length) throw new RestoreValidationError(problems);

    const pending = [...code.whens].filter((w) => info.lastAppliedAt === null || w > info.lastAppliedAt).length;
    const pageSize = Number(conn.pragma("page_size", { simple: true }));
    return { pageSize, migrations: info, pendingMigrations: pending, tables: tables.size };
  } finally {
    conn.close();
  }
}

/** Zapis strumienia (ciało żądania) do pliku z twardym limitem bajtów. */
export async function streamToFile(body: ReadableStream<Uint8Array>, dest: string, maxBytes: number): Promise<number> {
  const out = createWriteStream(dest, { mode: 0o600 });
  let total = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new RestoreValidationError([`Plik przekracza limit ${Math.round(maxBytes / MB)} MB.`]);
      }
      if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
  }
  return total;
}

export interface PreparedRestore {
  validation: ValidationResult;
  migrationsApplied: number;
}

/**
 * Przygotowanie kopii roboczej: tryb dziennika DELETE (bez pliku -wal obok kopii),
 * rozmiar strony zgodny z żywą bazą (backup do bazy w WAL wymaga tego samego
 * page_size), brakujące migracje.
 */
export function prepareRestoreCopy(path: string): PreparedRestore {
  const validation = validateUploadedDb(path);
  const livePageSize = Number(sqliteRaw.pragma("page_size", { simple: true }));
  {
    const conn = new Database(path);
    try {
      conn.pragma("journal_mode = DELETE");
      if (Number(conn.pragma("page_size", { simple: true })) !== livePageSize) {
        conn.pragma(`page_size = ${livePageSize}`);
        conn.exec("VACUUM");
      }
    } finally {
      conn.close();
    }
  }
  const before = validation.migrations.applied;
  runMigrations(path);
  const conn = new Database(path, { readonly: true });
  try {
    return { validation, migrationsApplied: migrationInfo(conn).applied - before };
  } finally {
    conn.close();
  }
}

/**
 * Przenosi sesję bieżącego admina do kopii roboczej, żeby po podmianie nie został
 * wylogowany w trakcie prac. Tylko gdy w kopii istnieje TO SAMO konto (id + login)
 * z rolą admina — inaczej nie dopisujemy nic (sesja obcego konta byłaby furtką).
 */
export function carryAdminSession(
  path: string,
  session: { token: string; userId: number; expiresAt: number; email: string } | null
): boolean {
  if (!session) return false;
  const conn = new Database(path);
  try {
    const u = conn.prepare("SELECT id, email, role FROM users WHERE id = ?").get(session.userId) as
      | { id: number; email: string; role: string }
      | undefined;
    if (!u || u.role !== "admin" || u.email.toLowerCase() !== session.email.toLowerCase()) return false;
    conn
      .prepare("INSERT OR REPLACE INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)")
      .run(session.token, session.userId, session.expiresAt);
    return true;
  } finally {
    conn.close();
  }
}

/** Podmiana zawartości żywej bazy na kopię roboczą (patrz komentarz na górze pliku). */
export async function swapIntoLive(preparedPath: string): Promise<void> {
  const src = new Database(preparedPath, { readonly: true, fileMustExist: true });
  try {
    // Duży krok = cała kopia w możliwie małej liczbie kroków (krótsze okno blokady zapisu).
    await src.backup(DB_PATH, { progress: () => 1 << 20 });
  } finally {
    src.close();
  }
  try {
    sqliteRaw.pragma("wal_checkpoint(TRUNCATE)");
  } catch (e) {
    console.warn("[db-restore] checkpoint po podmianie nie przeszedł (niegroźne):", e);
  }
  const check = sqliteRaw.pragma("quick_check", { simple: true });
  if (check !== "ok") throw new Error(`Po podmianie quick_check zwrócił: ${String(check)}`);
}
