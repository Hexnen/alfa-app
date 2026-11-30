/**
 * Test strażnika uprawnień Analityki na żywym backendzie uruchomionym na KOPII bazy (instrukcja niżej):
 *   ALFA_DB_PATH=<kopia> ALFA_TEST_API=http://127.0.0.1:<port>/api npx tsx scripts/test-analytics-perms.ts
 * Zakłada tymczasowe konto __ZZ_PERM__ z JEDNYM uprawnieniem `analityka/obiekty`
 * (poziom "view") i sprawdza, że API_TAB_MAP rozdziela trzy widoki osobno:
 * własny widok 200, dwa pozostałe 403. Wspólny wpis `{ prefix: "/analytics" }`
 * przepuściłby wszystkie trzy, bo maxLevel() bierze najwyższy poziom z listy.
 * Kasuje konto i sesję HARD, także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { db, schema } from "../src/db/index.js";
import { eq, like } from "drizzle-orm";
import { createSession, SESSION_COOKIE } from "../src/lib/auth/sessions.js";
import { resolve } from "node:path";

/*
 * TYLKO NA KOPII BAZY (retest 2026-11-30). Test zakłada konta i sesje przez ŻYWY backend. Dawniej szedł na serwer
 * dev (port 4001 → data/alfa.db) i pisał do prawdziwej bazy deweloperskiej (test-offers-perms zostawiał w dzienniku
 * wpisy „__ZZ_OFPERM___costs” — 22 sztuki z 31.08–26.11). Teraz wymaga backendu uruchomionego na KOPII i tej samej
 * kopii w `ALFA_DB_PATH` (sesja zakładana w kopii musi być widoczna dla serwera):
 *   ALFA_DB_PATH=/tmp/k/alfa.db PORT=4135 npx tsx src/index.ts &
 *   ALFA_DB_PATH=/tmp/k/alfa.db ALFA_TEST_API=http://127.0.0.1:4135/api npx tsx scripts/test-analytics-perms.ts
 * (`test-on-copy.ts` tu nie pasuje — robi własną kopię, której żaden serwer nie czyta).
 */
const DB_COPY = process.env.ALFA_DB_PATH;
const BASE = process.env.ALFA_TEST_API ?? "";
if (!DB_COPY || resolve(DB_COPY) === resolve("./data/alfa.db") || !BASE) {
  console.error(
    "Ten test pisze przez żywy backend — tylko na KOPII bazy. Ustaw ALFA_DB_PATH (kopia, nie ./data/alfa.db)\n" +
      "i ALFA_TEST_API (backend uruchomiony na tej samej kopii), np. http://127.0.0.1:4135/api."
  );
  process.exit(1);
}
const EMAIL = "__ZZ_PERM__@example.invalid";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (!cond) failures++;
}

function cleanup() {
  const u = db.select().from(schema.users).where(eq(schema.users.email, EMAIL)).get();
  if (u) db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id)).run();
  db.delete(schema.users).where(like(schema.users.email, "__ZZ_PERM__%")).run();
}

async function status(path: string, token: string) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
  });
  return res.status;
}

async function main() {
  cleanup();

  const [user] = db
    .insert(schema.users)
    .values({
      email: EMAIL,
      passwordHash: "x", // konto nigdy się nie loguje — sesję tworzymy wprost
      displayName: "__ZZ_PERM__",
      role: "user",
      permissions: JSON.stringify({ "analityka/obiekty": "view" }),
    })
    .returning()
    .all();

  const { token } = createSession(user.id);

  ok("bez sesji → 401", (await (await fetch(`${BASE}/analytics/obiekty`)).status) === 401);

  const obiekty = await status("/analytics/obiekty", token);
  const kontrahenci = await status("/analytics/kontrahenci", token);
  const handlowcy = await status("/analytics/handlowcy", token);

  ok("nadany widok Obiekty → 200", obiekty === 200, obiekty);
  ok("nienadany widok Kontrahenci → 403", kontrahenci === 403, kontrahenci);
  ok("nienadany widok Handlowcy → 403", handlowcy === 403, handlowcy);

  // Trasa jest zamontowana (a nie 404) — inaczej strażnik nie miałby czego chronić.
  ok("trasa /analytics zamontowana pod strażnikiem", obiekty !== 404, obiekty);
}

try {
  await main();
} catch (err) {
  console.error("BŁĄD:", err);
  failures++;
} finally {
  cleanup();
  console.log(failures === 0 ? "\nWszystko OK" : `\n${failures} nieudanych asercji`);
  process.exit(failures === 0 ? 0 : 1);
}
