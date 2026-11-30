/**
 * Dane z CMA (Safestar) w kartotece obiektu — docs/OBIEKT-DANE-CMA.md.
 *   npx tsx scripts/test-on-copy.ts scripts/test-object-cma-data.ts
 *
 * Sprawdza:
 *   • parser wiersza eksportu (CRLF, „---”, numeracja 1..12, puste, linie bez numeru,
 *     nagłówki bez polskich znaków, daty, podział jawne/wrażliwe);
 *   • backfill migracji 0121 (na osobnej bazie w pamięci — SQL z pliku migracji)
 *     i spójność backfillu na kopii bazy;
 *   • upsertObjectCmaData: uzupełnianie pustych, odświeżanie wartości z importu,
 *     NIEnadpisywanie ręcznych zmian, overwrite, konflikt ID;
 *   • uprawnienia (Hono + prawdziwy tabPermissionGuard): maskowanie bez klucza
 *     `cma/dane-wrazliwe`, brak wycieku w liście/karcie/notes/object_history/
 *     activity_log, zmiana cma_external_id tylko z `cma/obiekty: edit`, 409 na duplikat;
 *   • lista: szukajka po ID CMA, filtr `cmaId`, sortowanie `cmaId`;
 *   • (jeśli jest plik) parser na prawdziwym eksporcie — same liczby, bez wartości.
 *
 * Sprząta po sobie (prefiks fikstur), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { existsSync, readFileSync } from "node:fs";
import { Hono } from "hono";
import Database from "better-sqlite3";
import XLSX from "xlsx";
import { eq, inArray, like } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import objectsRoutes from "../src/routes/objects.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";
import {
  CMA_HEADERS_HANDLED_ELSEWHERE,
  CMA_MASK,
  cleanCmaValue,
  normalizeHeader,
  mergeAuthorizedPersons,
  parseExportRow,
  parseNumberedList,
  upsertObjectCmaData,
} from "../src/lib/object-cma-data.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 400)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__CMADATA_TEST__";
const NIP = "9999999925";
// Unikalne „sekrety” fikstur — szukamy ich potem wszędzie, gdzie NIE mogą trafić.
const SECRETS = {
  person: "Zenon Sekretny-QX7",
  phone: "+48 600 111 Q22",
  password: "HASLO-Q7Z-tajne",
  duress: "PRZYMUS-Q9K-tajne",
  sim: "SIM-48500Q99",
  extra3: "login:admin pass:Q3-SEKRET",
};
const ID_A = 990_000_101;
const ID_B = 990_000_102;
const ID_C = 990_000_103;

// ---------------------------------------------------------------------------
// 1. Parser
// ---------------------------------------------------------------------------
{
  ok("cleanCmaValue: '---' = null", cleanCmaValue("---") === null);
  ok("cleanCmaValue: puste/białe = null", cleanCmaValue("  \r\n ") === null && cleanCmaValue(null) === null);
  ok("cleanCmaValue: CRLF → LF + trim", cleanCmaValue(" a\r\nb\rc ") === "a\nb\nc");

  const l = parseNumberedList("1. Jan\r\n2. ---\r\n3. Anna\r\n  ciąg dalszy\r\n10. Dziesiąty\r\n12. Dwunasty");
  ok("lista: 1, 2(null), 3 z kontynuacją, 10, 12", l.get(1) === "Jan" && l.get(2) === null && l.get(3) === "Anna\nciąg dalszy" && l.get(10) === "Dziesiąty" && l.get(12) === "Dwunasty" && l.size === 5, [...l]);
  ok("lista: bez numerów = jedna pozycja 1", parseNumberedList("tylko tekst").get(1) === "tylko tekst");
  ok("lista: '---' i puste = pusta", parseNumberedList("---").size === 0 && parseNumberedList("").size === 0 && parseNumberedList(null).size === 0);
  ok("lista: '1.' bez tekstu = null", parseNumberedList("1.\r\n2. x").get(1) === null);

  const persons = mergeAuthorizedPersons(
    "1. Jan (prezes)\r\n2. Anna\r\n3. ---",
    "1. 600 100 200\r\n2. ---\r\n3. ---",
    "1. ---\r\n2. tajne\r\n3. ---",
    "1. ---\r\n2. ---\r\n3. ---\r\n4. przymus"
  );
  ok("osoby: złożone po numerze, pusta pozycja 3 wypada, 4 z samym hasłem przymusu zostaje",
    persons.length === 3 &&
      persons[0].person === "Jan (prezes)" && persons[0].phone === "600 100 200" && persons[0].password === null &&
      persons[1].password === "tajne" && persons[1].phone === null &&
      persons[2].order === 4 && persons[2].duressPassword === "przymus" && persons[2].person === null,
    persons);

  const row = {
    "ID obiektu": "424579",
    Konto: "ALFA Group",
    "Nazwa obiektu": "Test",
    "Identyfikator 1": "OFI",
    "Identyfikator 2": "---",
    Adres: "ul. Testowa 1, 00-001 Warszawa",
    "Kod pocztowy": "00-001",
    Ulica: "ul. Testowa 1",
    "Opis obiektu": "x".repeat(1200) + "\r\nkoniec",
    "Urządzenia": "0776@visonic, abc@dahua",
    "Urządzenia wraz z kartą SIM": "0776@visonic (500600700)",
    "Rozpoczęcie monitorowania": "2024-06-24",
    "Zakończenie monitorowania": "26.03.2026",
    "Data dodania": "2023-01-02 10:11:12",
    "Dane dodatkowe 1": "1234",
    "Dane dodatkowe 3": "login: x",
    "Dane dodatkowe 5": "---",
    "Dane osób upoważnionych": "1. A\r\n2. B",
    "Nr kontaktowe osób upoważnionych": "1. 1\r\n2. 2",
    "Hasło osób upoważnionych": "1. ---\r\n2. h",
    "Hasła pod przymusem osób upoważnionych": "1. ---\r\n2. ---",
    "Karta Obiektu (EKZM)": "Tak",
    "Broń": null,
  };
  const p = parseExportRow(row);
  ok("wiersz: ID jako liczba", p.externalId === 424579 && p.public.cmaExternalId === 424579);
  ok("wiersz: pola jawne", p.public.cmaAccount === "ALFA Group" && p.public.cmaIdentifier1 === "OFI" && p.public.cmaIdentifier2 === null && p.public.cmaPostalCode === "00-001" && p.public.cmaCardEkzm === "Tak" && p.public.cmaWeapon === null && p.public.cmaExtraData1 === "1234");
  ok("wiersz: pełny opis bez ucinania, CRLF → LF", p.public.cmaObjectDescription?.length === 1200 + "\nkoniec".length);
  ok("wiersz: daty → ISO", p.public.cmaMonitoringStart === "2024-06-24" && p.public.cmaMonitoringEnd === "2026-03-26" && p.public.cmaAddedAt === "2023-01-02 10:11:12");
  ok("wiersz: urządzenia bez SIM jawne, z SIM wrażliwe", p.public.cmaDevices === "0776@visonic, abc@dahua" && p.secure.devicesWithSim === "0776@visonic (500600700)");
  ok("wiersz: Dane dodatkowe 3–5 tylko w sekcji wrażliwej", p.secure.extraData3 === "login: x" && p.secure.extraData5 === null && !("cmaExtraData3" in p.public));
  ok("wiersz: osoby", p.secure.authorizedPersons.length === 2 && p.secure.authorizedPersons[1].password === "h");
  ok("wiersz: nagłówki bez polskich znaków też działają", parseExportRow({ "Haslo osob upowaznionych": "1. z", "id obiektu": 5 }).secure.authorizedPersons[0]?.password === "z");
  ok("wiersz: nieczytelna data zostaje surowa + ostrzeżenie",
    (() => { const r = parseExportRow({ "Rozpoczęcie monitorowania": "10/26/18" }); return r.public.cmaMonitoringStart === "10/26/18" && r.warnings.length === 1; })());
  ok("wiersz: śmieciowe ID = null + ostrzeżenie", (() => { const r = parseExportRow({ "ID obiektu": "abc" }); return r.externalId === null && r.warnings.length === 1; })());
  ok("wiersz: Excel serial → data", parseExportRow({ "Rozpoczęcie monitorowania": 45467 }).public.cmaMonitoringStart === "2024-06-24");
}

// ---------------------------------------------------------------------------
// 2. Backfill migracji 0121 — SQL z pliku na bazie w pamięci
// ---------------------------------------------------------------------------
{
  const mem = new Database(":memory:");
  mem.exec(`
    CREATE TABLE users (id integer PRIMARY KEY);
    CREATE TABLE objects (id integer PRIMARY KEY, notes text);
    CREATE TABLE monitored_objects (id integer PRIMARY KEY, external_id integer NOT NULL, object_id integer);
  `);
  const ins = mem.prepare("INSERT INTO objects (id, notes) VALUES (?, ?)");
  ins.run(1, "Kategoria CMA: X\nID CMA: 111\nŹródło: eksport");
  ins.run(2, "ID CMA: 222\r\nreszta"); // CRLF
  ins.run(3, "Opis\nID CMA: 333"); // na końcu
  ins.run(4, "ID CMA: 444\n"); // duplikat…
  ins.run(5, "x\nID CMA: 444"); // …z obiektem 4 → oba NULL
  ins.run(6, "NIE-ID CMA: 666"); // nie na początku linii
  ins.run(7, "ID CMA: 77a"); // śmieci
  ins.run(8, "ID CMA: 801\nID CMA: 802"); // dwie linie → NULL
  ins.run(9, null); // z rejestru monitored_objects
  ins.run(10, null); // rejestr wskazuje ID już zajęte przez obiekt 1
  ins.run(11, null); // dwa wpisy rejestru z różnymi ID → NULL
  mem.prepare("INSERT INTO monitored_objects (external_id, object_id) VALUES (?, ?)").run(999, 9);
  mem.prepare("INSERT INTO monitored_objects (external_id, object_id) VALUES (?, ?)").run(111, 10);
  mem.prepare("INSERT INTO monitored_objects (external_id, object_id) VALUES (?, ?)").run(1101, 11);
  mem.prepare("INSERT INTO monitored_objects (external_id, object_id) VALUES (?, ?)").run(1102, 11);
  const sqlText = readFileSync("src/db/migrations/0121_object_cma_data.sql", "utf8");
  for (const stmt of sqlText.split("--> statement-breakpoint")) {
    if (stmt.replace(/--.*$/gm, "").trim()) mem.exec(stmt);
  }
  const got = Object.fromEntries(
    (mem.prepare("SELECT id, cma_external_id AS c FROM objects ORDER BY id").all() as { id: number; c: number | null }[]).map((r) => [r.id, r.c])
  );
  ok("backfill: zwykła, CRLF, na końcu notatki", got[1] === 111 && got[2] === 222 && got[3] === 333, got);
  ok("backfill: duplikat ID → oba NULL", got[4] === null && got[5] === null, got);
  ok("backfill: nie na początku linii / śmieci / dwie linie → NULL", got[6] === null && got[7] === null && got[8] === null, got);
  ok("backfill: z rejestru monitored_objects", got[9] === 999, got);
  ok("backfill: rejestr z zajętym ID / niejednoznaczny → NULL", got[10] === null && got[11] === null, got);
  let dupBlocked = false;
  try {
    mem.prepare("UPDATE objects SET cma_external_id = 111 WHERE id = 6").run();
  } catch {
    dupBlocked = true;
  }
  ok("indeks unikalny blokuje duplikat, wiele NULL-i wolno", dupBlocked);
  ok("tabela object_cma_secure powstała", !!mem.prepare("SELECT name FROM sqlite_master WHERE name = 'object_cma_secure'").get());
  mem.close();

  // Spójność na kopii bazy: każde przypisane ID odpowiada linii w notatce albo rejestrowi.
  const rows = db.select({ id: schema.objects.id, notes: schema.objects.notes, cid: schema.objects.cmaExternalId }).from(schema.objects).all();
  const reg = new Map(db.select({ oid: schema.monitoredObjects.objectId, ext: schema.monitoredObjects.externalId }).from(schema.monitoredObjects).all().map((r) => [r.oid, r.ext]));
  const bad = rows.filter((r) => r.cid !== null && !(r.notes ?? "").includes(`ID CMA: ${r.cid}`) && reg.get(r.id) !== r.cid && !(r.notes ?? "").startsWith(PREFIX));
  ok(`kopia bazy: ${rows.filter((r) => r.cid !== null).length}/${rows.length} obiektów z ID CMA, każde z notatki lub rejestru`, bad.length === 0, bad.map((b) => b.id));
}

// ---------------------------------------------------------------------------
// Fikstury
// ---------------------------------------------------------------------------
function cleanup() {
  const contractorIds = db.select({ id: schema.contractors.id }).from(schema.contractors).where(like(schema.contractors.name, `${PREFIX}%`)).all().map((r) => r.id);
  if (contractorIds.length) {
    const objectIds = db.select({ id: schema.objects.id }).from(schema.objects).where(inArray(schema.objects.contractorId, contractorIds)).all().map((r) => r.id);
    if (objectIds.length) {
      db.delete(schema.activityLog).where(inArray(schema.activityLog.objectId, objectIds)).run();
      db.delete(schema.objectHistory).where(inArray(schema.objectHistory.objectId, objectIds)).run();
      db.delete(schema.objectCmaSecure).where(inArray(schema.objectCmaSecure.objectId, objectIds)).run();
      db.delete(schema.objects).where(inArray(schema.objects.id, objectIds)).run();
    }
    db.delete(schema.contractors).where(inArray(schema.contractors.id, contractorIds)).run();
  }
  for (const u of db.select().from(schema.users).where(like(schema.users.email, `${PREFIX}%`)).all()) {
    db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id)).run();
  }
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();
}

function makeUser(suffix: string, permissions: PermissionMap): User {
  return db
    .insert(schema.users)
    .values({ email: `${PREFIX}${suffix}@example.invalid`, passwordHash: "x", displayName: `${PREFIX}${suffix}`, role: "user", permissions: JSON.stringify(permissions) })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: unknown; error?: string; raw: string; masked?: boolean };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/objects", objectsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    const raw = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(raw);
    } catch {
      /* nie-JSON */
    }
    return { status: res.status, ...json, raw } as Res;
  };
}

const leaks = (text: string) => Object.values(SECRETS).filter((s) => text.includes(s));

cleanup();
try {
  const contractor = db.insert(schema.contractors).values({ name: `${PREFIX}Klient`, nip: NIP }).returning().get();
  const mkObj = (name: string) =>
    db
      .insert(schema.objects)
      .values({ contractorId: contractor.id, name: `${PREFIX}${name}`, type: "monitoring", installationType: "new", notes: `${PREFIX} notatka` })
      .returning()
      .get();
  const objA = mkObj("A");
  const objB = mkObj("B");

  // -------------------------------------------------------------------------
  // 3. upsertObjectCmaData
  // -------------------------------------------------------------------------
  const exportRow = (over: Record<string, unknown> = {}) =>
    parseExportRow({
      "ID obiektu": String(ID_A),
      Konto: "ALFA Group",
      Grupy: "CMA, ZDW",
      Interwencje: "Patrol",
      "Opis obiektu": "Opis pełny\r\nlinia 2",
      "Urządzenia": "0776@visonic",
      "Urządzenia wraz z kartą SIM": SECRETS.sim,
      "Dane dodatkowe 3": SECRETS.extra3,
      "Dane osób upoważnionych": `1. ${SECRETS.person}\r\n2. Druga Osoba`,
      "Nr kontaktowe osób upoważnionych": `1. ${SECRETS.phone}\r\n2. ---`,
      "Hasło osób upoważnionych": `1. ${SECRETS.password}\r\n2. ---`,
      "Hasła pod przymusem osób upoważnionych": `1. ${SECRETS.duress}\r\n2. ---`,
      ...over,
    });

  const r1 = db.transaction((tx) => upsertObjectCmaData(tx, objA.id, exportRow()));
  const a1 = db.select().from(schema.objects).where(eq(schema.objects.id, objA.id)).get()!;
  ok("upsert #1: uzupełnia puste (ID, konto, grupy, opis)", r1.changed && a1.cmaExternalId === ID_A && a1.cmaGroups === "CMA, ZDW" && a1.cmaObjectDescription === "Opis pełny\nlinia 2" && r1.filled.includes("secure.authorizedPersons"), r1);
  ok("upsert #1: notes bez zmian", a1.notes === `${PREFIX} notatka`);

  const secA1 = db.select().from(schema.objectCmaSecure).where(eq(schema.objectCmaSecure.objectId, objA.id)).get();
  const r2 = db.transaction((tx) => upsertObjectCmaData(tx, objA.id, exportRow(), { now: "2099-01-01T00:00:00.000Z" }));
  ok("upsert #2 (te same dane): nic do zmiany", !r2.changed && r2.kept.length === 0, r2);
  // Faza 2: ponowny import nie pisze NIC (ani cma_synced_at, ani odcisków) — „drugi --apply = 0 zmian” importerów.
  const a2 = db.select().from(schema.objects).where(eq(schema.objects.id, objA.id)).get()!;
  const secA2 = db.select().from(schema.objectCmaSecure).where(eq(schema.objectCmaSecure.objectId, objA.id)).get();
  ok("upsert #2: wiersz obiektu i danych wrażliwych bit w bit bez zmian", JSON.stringify(a2) === JSON.stringify(a1) && JSON.stringify(secA2) === JSON.stringify(secA1));

  // Ręczna zmiana grup (API) + nowy eksport zmienia grupy i interwencje.
  const admin = makeUser("admin", {});
  db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, admin.id)).run();
  const asAdmin = clientFor({ ...admin, role: "admin" });
  const put = await asAdmin("PUT", `/objects/${objA.id}`, { cmaGroups: "RĘCZNIE" });
  ok("PUT cmaGroups (ręcznie) → 200", put.status === 200, put);
  const r3 = db.transaction((tx) => upsertObjectCmaData(tx, objA.id, exportRow({ Grupy: "CMA, NOWA", Interwencje: "Patrol 2", Konto: "---" })));
  const a3 = db.select().from(schema.objects).where(eq(schema.objects.id, objA.id)).get()!;
  ok("upsert #3: ręczna zmiana NIE nadpisana (kept manual)", a3.cmaGroups === "RĘCZNIE" && r3.kept.some((k) => k.field === "cmaGroups" && k.reason === "manual"), r3);
  ok("upsert #3: wartość z poprzedniego importu odświeżona", a3.cmaInterventions === "Patrol 2" && r3.refreshed.includes("cmaInterventions"), r3);
  ok("upsert #3: '---' w eksporcie nie czyści pola", a3.cmaAccount === "ALFA Group");

  // Ręczna zmiana danych wrażliwych, potem import z innym hasłem.
  const putSec = await asAdmin("PUT", `/objects/${objA.id}/cma-secure`, {
    authorizedPersons: [{ person: SECRETS.person, phone: SECRETS.phone, password: "ZMIENIONE-RECZNIE", duressPassword: SECRETS.duress }],
    devicesWithSim: SECRETS.sim,
    extraData3: SECRETS.extra3,
  });
  ok("PUT cma-secure (admin) → 200", putSec.status === 200, putSec.status);
  const r4 = db.transaction((tx) => upsertObjectCmaData(tx, objA.id, exportRow({ "Hasło osób upoważnionych": "1. INNE-Z-IMPORTU" })));
  const s4 = db.select().from(schema.objectCmaSecure).where(eq(schema.objectCmaSecure.objectId, objA.id)).get()!;
  ok("upsert #4: ręcznie zmienione osoby/hasła NIE nadpisane", (s4.authorizedPersons ?? "").includes("ZMIENIONE-RECZNIE") && r4.kept.some((k) => k.field === "secure.authorizedPersons"), r4);
  const r5 = db.transaction((tx) => upsertObjectCmaData(tx, objA.id, exportRow({ Grupy: "CMA, NOWA" }), { overwrite: true }));
  const a5 = db.select().from(schema.objects).where(eq(schema.objects.id, objA.id)).get()!;
  ok("upsert overwrite: wygrywa eksport", a5.cmaGroups === "CMA, NOWA" && r5.refreshed.includes("cmaGroups"), r5);

  const rB = db.transaction((tx) => upsertObjectCmaData(tx, objB.id, parseExportRow({ "ID obiektu": String(ID_A), Konto: "Hobus" })));
  const b1 = db.select().from(schema.objects).where(eq(schema.objects.id, objB.id)).get()!;
  ok("upsert: ID zajęte przez inny obiekt → id-conflict, reszta pól wchodzi", b1.cmaExternalId === null && b1.cmaAccount === "Hobus" && rB.kept.some((k) => k.reason === "id-conflict"), rB);
  db.transaction((tx) => upsertObjectCmaData(tx, objB.id, parseExportRow({ "ID obiektu": String(ID_B) })));
  const rB2 = db.transaction((tx) => upsertObjectCmaData(tx, objB.id, parseExportRow({ "ID obiektu": String(ID_C) })));
  ok("upsert: inne ID niż w kartotece → id-differs, bez zmiany", rB2.kept.some((k) => k.reason === "id-differs") && db.select().from(schema.objects).where(eq(schema.objects.id, objB.id)).get()!.cmaExternalId === ID_B, rB2);

  // -------------------------------------------------------------------------
  // 4. Uprawnienia i wycieki
  // -------------------------------------------------------------------------
  const objEdit = clientFor(makeUser("objedit", { objects: "edit" }));
  const secView = clientFor(makeUser("secview", { objects: "view", "cma/dane-wrazliwe": "view" }));
  const secEdit = clientFor(makeUser("secedit", { objects: "edit", "cma/dane-wrazliwe": "edit" }));
  const idEdit = clientFor(makeUser("idedit", { objects: "edit", "cma/obiekty": "edit" }));
  const noObj = clientFor(makeUser("noobj", { "cma/dane-wrazliwe": "edit" }));

  const gMasked = await objEdit("GET", `/objects/${objA.id}/cma-secure`);
  const md = gMasked.data as { masked: boolean; authorizedPersons: { password: string | null; person: string | null }[]; devicesWithSim: string | null } | null;
  ok("GET cma-secure bez klucza: 200, zamaskowane „••••”", gMasked.status === 200 && md?.masked === true && md.authorizedPersons[0].password === CMA_MASK && md.devicesWithSim === CMA_MASK, gMasked.status);
  ok("GET cma-secure bez klucza: żadnej wartości wrażliwej w odpowiedzi", leaks(gMasked.raw).length === 0, leaks(gMasked.raw));
  const gView = await secView("GET", `/objects/${objA.id}/cma-secure`);
  ok("GET cma-secure z kluczem view: jawne wartości", gView.status === 200 && gView.raw.includes(SECRETS.person) && gView.raw.includes(SECRETS.password) && (gView.data as { masked: boolean }).masked === false, gView.status);
  ok("GET cma-secure bez `objects` → 403 (guard)", (await noObj("GET", `/objects/${objA.id}/cma-secure`)).status === 403);

  ok("PUT cma-secure bez klucza → 403", (await objEdit("PUT", `/objects/${objA.id}/cma-secure`, { extraData4: "x" })).status === 403);
  ok("PUT cma-secure z kluczem view → 403", (await secView("PUT", `/objects/${objA.id}/cma-secure`, { extraData4: "x" })).status === 403);
  const pEdit = await secEdit("PUT", `/objects/${objA.id}/cma-secure`, { extraData4: "dane-4" });
  ok("PUT cma-secure z kluczem edit → 200", pEdit.status === 200, pEdit);
  ok("PUT cma-secure: śmieci → 400", (await secEdit("PUT", `/objects/${objA.id}/cma-secure`, { authorizedPersons: "x" })).status === 400);

  const card = await objEdit("GET", `/objects/${objA.id}`);
  const cd = card.data as Record<string, unknown> & { cmaSecure?: { canView: boolean; exists: boolean; personCount: number } };
  ok("GET /objects/:id: jawne pola CMA są, cmaImportHashes nie", cd.cmaExternalId === ID_A && cd.cmaGroups === "CMA, NOWA" && !("cmaImportHashes" in cd), Object.keys(cd));
  ok("GET /objects/:id: podsumowanie bez wartości, canView=false", cd.cmaSecure?.exists === true && cd.cmaSecure.personCount === 2 && cd.cmaSecure.canView === false, cd.cmaSecure);
  ok("GET /objects/:id: brak wycieku", leaks(card.raw).length === 0, leaks(card.raw));
  const cardV = await secView("GET", `/objects/${objA.id}`);
  ok("GET /objects/:id z kluczem: canView=true, ale wartości i tak nie ma", (cardV.data as typeof cd).cmaSecure?.canView === true && leaks(cardV.raw).length === 0);

  const list = await secView("GET", `/objects?search=${encodeURIComponent(PREFIX)}&pageSize=50`);
  ok("GET /objects (lista, nawet z kluczem): brak wycieku i cmaImportHashes", list.status === 200 && leaks(list.raw).length === 0 && !list.raw.includes("cmaImportHashes") && !list.raw.includes("authorizedPersons"), leaks(list.raw));

  // cma_external_id — uprawnienie i unikalność
  ok("PUT cmaExternalId bez `cma/obiekty` → 403", (await objEdit("PUT", `/objects/${objB.id}`, { cmaExternalId: ID_C })).status === 403);
  ok("PUT z niezmienionym cmaExternalId bez `cma/obiekty` → 200", (await objEdit("PUT", `/objects/${objB.id}`, { cmaExternalId: ID_B, cmaVin: "VIN1" })).status === 200);
  ok("PUT cmaExternalId z `cma/obiekty` → 200", (await idEdit("PUT", `/objects/${objB.id}`, { cmaExternalId: ID_C })).status === 200);
  ok("PUT cmaExternalId zajęte → 409", (await idEdit("PUT", `/objects/${objB.id}`, { cmaExternalId: ID_A })).status === 409);
  ok("PUT cmaExternalId śmieci → 400", (await idEdit("PUT", `/objects/${objB.id}`, { cmaExternalId: "12a" })).status === 400);
  ok("PUT cmaImportHashes ignorowane", (await objEdit("PUT", `/objects/${objB.id}`, { cmaImportHashes: "{}" })).status === 200 &&
    db.select().from(schema.objects).where(eq(schema.objects.id, objB.id)).get()!.cmaImportHashes !== "{}");
  const postNoPerm = await objEdit("POST", "/objects", { contractorId: contractor.id, name: `${PREFIX}C`, installationType: "new", cmaExternalId: 990_000_199 });
  ok("POST z cmaExternalId bez `cma/obiekty` → 403", postNoPerm.status === 403, postNoPerm.status);
  const postOk = await idEdit("POST", "/objects", { contractorId: contractor.id, name: `${PREFIX}D`, installationType: "new", cmaExternalId: 990_000_199, cmaAccount: "Konto D" });
  ok("POST z cmaExternalId i `cma/obiekty` → 201 z polami CMA", postOk.status === 201 && (postOk.data as Record<string, unknown>).cmaAccount === "Konto D", postOk.status);

  // Lista: szukajka, filtr, sort
  const byId = await objEdit("GET", `/objects?search=${ID_A}`);
  ok("lista: szukajka po ID CMA", Array.isArray(byId.data) && (byId.data as { id: number }[]).some((o) => o.id === objA.id), byId.data);
  const byFilter = await objEdit("GET", `/objects?cmaId=${ID_C}`);
  ok("lista: filtr ?cmaId=", Array.isArray(byFilter.data) && (byFilter.data as { id: number }[]).length === 1 && (byFilter.data as { id: number }[])[0].id === objB.id, byFilter.data);
  const sorted = await objEdit("GET", `/objects?search=${encodeURIComponent(PREFIX)}&sort=cmaId&dir=desc&pageSize=50`);
  const ids = (sorted.data as { cmaExternalId: number | null }[]).map((o) => o.cmaExternalId);
  ok("lista: sort=cmaId desc, NULL na końcu", sorted.status === 200 && (sorted as { sort?: string } & Res).raw.includes(`"sort":"cmaId"`) && ids[0] === 990_000_199 && ids[ids.length - 1] !== null, ids);

  // notes, object_history, activity_log — sekrety nigdzie
  const objIds = db.select({ id: schema.objects.id }).from(schema.objects).where(eq(schema.objects.contractorId, contractor.id)).all().map((r) => r.id);
  const notesText = JSON.stringify(db.select({ n: schema.objects.notes }).from(schema.objects).where(inArray(schema.objects.id, objIds)).all());
  const historyText = JSON.stringify(db.select().from(schema.objectHistory).where(inArray(schema.objectHistory.objectId, objIds)).all());
  const activityText = JSON.stringify(db.select().from(schema.activityLog).where(inArray(schema.activityLog.objectId, objIds)).all());
  ok("notes: brak wartości wrażliwych", leaks(notesText).length === 0);
  ok("object_history: brak wartości wrażliwych (także „ZMIENIONE-RECZNIE”)", leaks(historyText).length === 0 && !historyText.includes("ZMIENIONE-RECZNIE") && historyText.includes("cma_secure_updated") && historyText.includes("cma_sync"));
  ok("activity_log: brak wartości wrażliwych", leaks(activityText).length === 0 && !activityText.includes("ZMIENIONE-RECZNIE"));
  ok("objects (cały wiersz): brak wartości wrażliwych", leaks(JSON.stringify(db.select().from(schema.objects).where(inArray(schema.objects.id, objIds)).all())).length === 0);

  // Kasowanie obiektu zabiera dane wrażliwe (FK cascade).
  await asAdmin("DELETE", `/objects/${objA.id}`);
  ok("DELETE obiektu: object_cma_secure znika (cascade)", !db.select().from(schema.objectCmaSecure).where(eq(schema.objectCmaSecure.objectId, objA.id)).get());
} finally {
  cleanup();
}

// ---------------------------------------------------------------------------
// 5. Prawdziwy eksport (jeśli jest w repo) — tylko liczby
// ---------------------------------------------------------------------------
const EXPORT = "Obiekty - wypolerowane 2026-11-02.xlsx";
if (existsSync(EXPORT)) {
  const wb = XLSX.readFile(EXPORT);
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
  const parsed = rows.map(parseExportRow);
  const withId = parsed.filter((p) => p.externalId !== null).length;
  const withPersons = parsed.filter((p) => p.secure.authorizedPersons.length > 0).length;
  const maxDesc = Math.max(...parsed.map((p) => p.public.cmaObjectDescription?.length ?? 0));
  const recognized = (h: string) => {
    const r = parseExportRow({ [h]: "1" });
    return (
      Object.values(r.public).some((v) => v !== null) ||
      r.secure.authorizedPersons.length > 0 ||
      [r.secure.devicesWithSim, r.secure.extraData3, r.secure.extraData4, r.secure.extraData5].some((v) => v !== null)
    );
  };
  const unknownHeaders = Object.keys(rows[0] ?? {}).filter((h) => !recognized(h) && !CMA_HEADERS_HANDLED_ELSEWHERE.includes(normalizeHeader(h)));
  ok(`eksport: ${rows.length} wierszy, ${withId} z ID`, rows.length > 0 && withId === rows.length);
  ok(`eksport: ${withPersons} obiektów z osobami upoważnionymi, najdłuższy opis ${maxDesc} zn.`, withPersons > 0 && maxDesc > 300);
  ok("eksport: każda kolumna obsłużona (jawna, wrażliwa albo adresowa)", unknownHeaders.length === 0, unknownHeaders);
  ok("eksport: brak ostrzeżeń parsera", parsed.every((p) => p.warnings.length === 0), parsed.flatMap((p) => p.warnings).slice(0, 5));
} else {
  console.log("(pominięto test na prawdziwym eksporcie — brak pliku)");
}

console.log(failures === 0 ? "\nWszystkie asercje OK." : `\n${failures} asercji nie przeszło.`);
process.exit(failures === 0 ? 0 : 1);
