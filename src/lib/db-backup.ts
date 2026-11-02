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
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, statfsSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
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

/**
 * Losowa ścieżka w data/tmp — jedyne miejsce, gdzie lądują pliki pośrednie.
 * PID w nazwie: sprzątanie przy starcie (cleanupTmp) odróżnia resztki po martwym
 * procesie od plików, które właśnie pisze inny żywy proces na tym samym katalogu.
 */
export function tempPath(prefix: "download" | "restore"): string {
  ensureDir(TMP_DIR);
  return join(TMP_DIR, `${prefix}-p${process.pid}-${Date.now()}-${randomBytes(8).toString("hex")}.db`);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Usuwa pliki pośrednie (przerwane pobrania/wgrania, także `-wal/-shm/-journal`).
 *  - `startup: true` (start procesu): kasuje WSZYSTKO poza plikami innego ŻYWEGO
 *    procesu młodszymi niż `maxAgeMs` — po restarcie kontenera nic z poprzedniego
 *    procesu nie jest już pisane (PID bywa ten sam po restarcie, więc „własne”
 *    pliki przy starcie też są resztkami). Wcześniej kasowane były tylko pliki
 *    starsze niż 1 h, więc częściowy upload po ENOSPC dalej zapychał dysk
 *    (bughunt 2026-11-A #1).
 *  - bez `startup`: tylko pliki starsze niż `maxAgeMs`.
 */
export function cleanupTmp(opts: { startup?: boolean; maxAgeMs?: number } = {}): number {
  const maxAgeMs = opts.maxAgeMs ?? 60 * 60 * 1000;
  if (!existsSync(TMP_DIR)) return 0;
  const now = Date.now();
  let removed = 0;
  for (const name of readdirSync(TMP_DIR)) {
    if (!/^(download|restore)-/.test(name)) continue;
    const p = join(TMP_DIR, name);
    try {
      const age = now - statSync(p).mtimeMs;
      let remove = age > maxAgeMs;
      if (!remove && opts.startup) {
        const pid = Number(/^(?:download|restore)-p(\d+)-/.exec(name)?.[1] ?? NaN);
        remove = !(Number.isFinite(pid) && pid !== process.pid && pidAlive(pid));
      }
      if (remove) {
        rmSync(p, { force: true });
        removed++;
      }
    } catch {
      /* plik zniknął w międzyczasie */
    }
  }
  return removed;
}

/** Wolne miejsce (bajty) na systemie plików katalogu; null, gdy nie da się sprawdzić. */
export function freeBytes(dir: string = DATA_DIR): number | null {
  try {
    const st = statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

/**
 * Minimum miejsca na przywrócenie pliku o rozmiarze `uploadBytes`: plik roboczy
 * + kopia „przed przywróceniem” bieżącej bazy + WAL żywej bazy w trakcie podmiany
 * (~ rozmiar nowej). VACUUM przy innym page_size potrzebuje jeszcze trochę — to
 * ostrzeżenie zawczasu, nie gwarancja; błąd zapisu i tak jest obsłużony.
 */
export function requiredRestoreBytes(uploadBytes: number, liveBytes: number): number {
  return 2 * uploadBytes + liveBytes;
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

/**
 * Zapis strumienia (ciało żądania) do pliku z twardym limitem bajtów.
 *
 * `pipeline` zamiast ręcznej pętli write/drain: błąd zapisu (ENOSPC przy pełnym
 * volume, EACCES, ENOENT) odrzuca obietnicę zamiast emitować nieobsłużony `error`
 * na WriteStream, który kładł cały proces (bughunt 2026-11-A #1). Przy błędzie
 * pipeline niszczy wszystkie strumienie (także anuluje ciało żądania). Częściowy
 * plik sprząta wołający (`removeQuiet`).
 */
export async function streamToFile(body: ReadableStream<Uint8Array>, dest: string, maxBytes: number): Promise<number> {
  let total = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      total += chunk.length;
      if (total > maxBytes) cb(new RestoreValidationError([`Plik przekracza limit ${Math.round(maxBytes / MB)} MB.`]));
      else cb(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>),
    limiter,
    createWriteStream(dest, { mode: 0o600 })
  );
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

/**
 * Haki WYŁĄCZNIE dla scripts/test-maintenance.ts — symulacja awarii tuż przed / tuż
 * po commicie podmiany (inaczej nie do wywołania bez psucia pliku na dysku).
 */
export const restoreTestHooks: { beforeSwap?: () => void; afterSwap?: () => void } = {};

/**
 * Podmiana zawartości żywej bazy na kopię roboczą (patrz komentarz na górze pliku).
 * Rzuca TYLKO, gdy podmiana się nie odbyła (backup do celu to jedna transakcja —
 * przy błędzie żywa baza zostaje bez zmian). Wynik `quick_check` po podmianie jest
 * ZWRACANY, nie rzucany: baza jest już wtedy podmieniona, a wołający musi to wiedzieć,
 * żeby nie mówić adminowi „bieżąca baza bez zmian” (bughunt 2026-11-A #7).
 */
export async function swapIntoLive(preparedPath: string): Promise<{ quickCheck: string }> {
  restoreTestHooks.beforeSwap?.();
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
  let quickCheck: string;
  try {
    restoreTestHooks.afterSwap?.();
    quickCheck = String(sqliteRaw.pragma("quick_check", { simple: true }));
  } catch (e) {
    quickCheck = `błąd kontroli: ${(e as Error).message}`;
  }
  return { quickCheck };
}
