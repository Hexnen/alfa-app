/**
 * STRAŻNIK SKRYPTÓW TESTOWYCH (docs/ZLECENIA-WDROZENIE-SAM-MONTAZ-2026-11-30.md, pkt 4).
 *
 * Importowany jako PIERWSZY import każdego `scripts/test-*.ts` (poza samym `test-on-copy.ts`):
 *
 *   import "./lib/require-copy.js";
 *
 * Importy ESM wykonują się po kolei, więc ten moduł rusza, ZANIM `src/db/index.ts` otworzy bazę. Przerywa skrypt
 * (kod 2, czytelny komunikat), gdy:
 *   - `ALFA_DB_PATH` nie jest ustawione — `src/db/index.ts` wziąłby wtedy domyślne `./data/alfa.db` (baza dev),
 *   - `ALFA_DB_PATH` wskazuje na bazę dev (`data/alfa.db` repozytorium albo bieżącego katalogu) — porównanie po
 *     ŚCIEŻCE RZECZYWISTEJ (dowiązania, `./data/../data/alfa.db` itp.),
 *   - adres API testu HTTP (`ALFA_TEST_API`) wskazuje port serwera dev (4001, albo `ALFA_DEV_PORT`).
 *
 * Jedyna droga uruchamiania testów: `npx tsx scripts/test-on-copy.ts scripts/test-<nazwa>.ts` (kopia bazy z wyczyszczoną
 * pocztą). Testy HTTP z własnym backendem — backend na KOPII i na innym porcie (np. 4135).
 */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Port serwera dev (`./alfa start` → `tsx watch src/index.ts`, PORT=4001). */
const DEV_PORT = Number(process.env.ALFA_DEV_PORT) || 4001;

const script = basename(process.argv[1] ?? "skrypt testowy");

function fail(reason: string): never {
  console.error(
    `\n[require-copy] ${script}: ${reason}\n` +
      "Uruchom test na KOPII bazy: npx tsx scripts/test-on-copy.ts scripts/" + script + "\n" +
      "(testy HTTP: backend na tej samej kopii i na innym porcie niż serwer dev, np. ALFA_TEST_API=http://127.0.0.1:4135/api).\n"
  );
  process.exit(2);
}

/** Ścieżka rzeczywista także dla pliku, którego (jeszcze) nie ma — rozwiązujemy katalog nadrzędny. */
function realPath(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    const dir = dirname(abs);
    try {
      return resolve(existsSync(dir) ? realpathSync(dir) : dir, basename(abs));
    } catch {
      return abs;
    }
  }
}

/** Czy adres wskazuje port serwera dev. Nieparsowalny adres też odrzucamy — nie wiadomo, dokąd by poszedł. */
export function isDevServerUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  return port === DEV_PORT;
}

/** Dla skryptów, które same składają adres backendu — przerywa, gdy to serwer dev. */
export function assertNotDevServer(url: string): void {
  if (isDevServerUrl(url)) fail(`adres API ${url} wskazuje serwer dev (port ${DEV_PORT}) — test nie może uderzać w żywy serwer na bazie dev.`);
}

const repoDevDb = realPath(fileURLToPath(new URL("../../data/alfa.db", import.meta.url)));
const cwdDevDb = realPath("./data/alfa.db");
const dbPath = process.env.ALFA_DB_PATH?.trim();

if (!dbPath) {
  fail("ALFA_DB_PATH nie jest ustawione — skrypt pisałby do bazy dev (data/alfa.db).");
}
const target = realPath(dbPath);
if (target === repoDevDb || target === cwdDevDb) {
  fail(`ALFA_DB_PATH (${dbPath}) wskazuje na bazę dev (${target}).`);
}
const api = process.env.ALFA_TEST_API?.trim();
if (api) assertNotDevServer(api);
