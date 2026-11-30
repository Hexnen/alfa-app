/**
 * Bughunt 2026-11-J — ekipa naprawcza D (designer monitoringu, backend autozapisu). Na KOPII bazy:
 *   npx tsx scripts/test-on-copy.ts scripts/test-bughunt-11-d.ts
 *
 * Sprawdza PUT /monitoring/:id/data:
 *  - J2: GET /:id zwraca `dataVersion`; PUT z `?base=` starszej wersji → 409 VERSION_CONFLICT z aktualnym
 *    znacznikiem i `updatedAt`, stan na serwerze nietknięty; PUT z bieżącym `base` → 200 z nowym znacznikiem;
 *    PUT bez `base` (stary klient) → 200 (zgodność wsteczna); śmieciowy `base` traktowany jak brak.
 *  - J3: PUT stanu identycznego z zapisanym (także przed normalizacją) → 200 `unchanged`, `updated_at` bez zmian,
 *    nawet z NIEAKTUALNYM `base` (nic się nie nadpisuje, więc nie ma konfliktu).
 *  - J14: `info` ponad TEXT_LIMITS.info → 400 INFO_TOO_LONG, stan bez zmian; dokładnie limit → 200 bez cięcia.
 *  - Kopia bazy: żaden istniejący projekt nie ma `info` dłuższego niż limit (400 nie psuje istniejących).
 *
 * Sprząta po sobie (prefiks nazwy), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import { sanitizeProjectStateJson, TEXT_LIMITS } from "../src/lib/monitoring-state.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 400)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__BH11D_TEST__";
const admin = db.select().from(schema.users).where(eq(schema.users.role, "admin")).limit(1).get() as User;
if (!admin) throw new Error("Test wymaga admina w bazie");

function cleanup() {
  db.delete(schema.monitoringProjects).where(like(schema.monitoringProjects.name, `${PREFIX}%`)).run();
}
cleanup();

const app = new Hono();
app.use("*", async (c, next) => {
  c.set("user" as never, admin as never);
  return next();
});
app.route("/monitoring", monitoringRoutes);

type J = { success: boolean; data?: Record<string, unknown>; error?: string; code?: string; dataVersion?: string; updatedAt?: string; unchanged?: boolean; limit?: number };
async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/monitoring${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
  const text = await res.text();
  let json: J;
  try {
    json = JSON.parse(text);
  } catch {
    json = { success: false, error: text };
  }
  return { status: res.status, json };
}
const row = (id: number) =>
  db.select({ data: schema.monitoringProjects.data, updatedAt: schema.monitoringProjects.updatedAt }).from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, id)).get()!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cam = (id: string, n: number) => ({ id, num: n, name: `K${n}`, type: "bullet", lat: 52.2 + n / 1000, lng: 21.0, az: 90, fov: 60, range: 30, height: 4 });

try {
  // --- kopia bazy: maksymalna długość `info` w istniejących projektach
  let maxInfo = 0;
  for (const r of db.select({ data: schema.monitoringProjects.data }).from(schema.monitoringProjects).all()) {
    try {
      const d = JSON.parse(r.data || "{}");
      if (typeof d.info === "string") maxInfo = Math.max(maxInfo, d.info.length);
    } catch {
      /* uszkodzony JSON — nie dotyczy */
    }
  }
  console.log(`     (kopia: najdłuższe info = ${maxInfo} znaków, limit ${TEXT_LIMITS.info})`);
  ok("J14: żaden istniejący projekt nie przekracza limitu info", maxInfo <= TEXT_LIMITS.info, maxInfo);

  const [p] = db.insert(schema.monitoringProjects).values({ name: `${PREFIX} projekt` }).returning({ id: schema.monitoringProjects.id }).all();
  const pid = p.id;

  // --- J2: znacznik wersji w GET
  const g0 = await call("GET", `/${pid}`);
  const v0 = g0.json.data?.dataVersion as string;
  ok("J2: GET /:id zwraca dataVersion (16 hex)", g0.status === 200 && /^[0-9a-f]{16}$/.test(v0 ?? ""), g0.json.data?.dataVersion);

  const stateA = { info: "A", cameras: [cam("c1", 1)] };
  const pA = await call("PUT", `/${pid}/data?base=${v0}`, stateA);
  const vA = pA.json.dataVersion!;
  ok("J2: PUT z bieżącym base → 200 + nowy dataVersion", pA.status === 200 && !!vA && vA !== v0, pA);
  const gA = await call("GET", `/${pid}`);
  ok("J2: GET po zapisie zwraca ten sam znacznik co PUT", gA.json.data?.dataVersion === vA, { get: gA.json.data?.dataVersion, put: vA });

  // druga karta (B) pracowała na v0 — jej zapis ma się odbić
  const stateB = { info: "B zmienia opis", cameras: [] };
  const before = row(pid);
  const pB = await call("PUT", `/${pid}/data?base=${v0}`, stateB);
  ok("J2: PUT ze starym base → 409 VERSION_CONFLICT", pB.status === 409 && pB.json.code === "VERSION_CONFLICT", pB);
  ok("J2: 409 niesie aktualny dataVersion i updatedAt", pB.json.dataVersion === vA && pB.json.updatedAt === before.updatedAt, pB.json);
  const afterB = row(pid);
  ok("J2: po 409 stan na serwerze nietknięty", afterB.data === before.data && afterB.updatedAt === before.updatedAt, afterB);

  // „Nadpisz moją” = ponowienie z base z odpowiedzi 409
  const pB2 = await call("PUT", `/${pid}/data?base=${pB.json.dataVersion}`, stateB);
  ok("J2: „Nadpisz” (base z 409) → 200", pB2.status === 200 && JSON.parse(row(pid).data!).info === "B zmienia opis", pB2);
  const vB = pB2.json.dataVersion!;

  // stary klient bez base — przyjęty
  const pOld = await call("PUT", `/${pid}/data`, { info: "stary klient", cameras: [cam("c1", 1), cam("c2", 2)] });
  ok("J2: PUT bez base (stary klient) → 200", pOld.status === 200 && JSON.parse(row(pid).data!).cameras.length === 2, pOld);
  const pJunk = await call("PUT", `/${pid}/data?base=xyz`, { info: "śmieciowy base", cameras: [] });
  ok("J2: nieprawidłowy base traktowany jak brak → 200", pJunk.status === 200, pJunk);
  ok("J2: base z nagłówka x-data-version też działa", await (async () => {
    const res = await app.request(`/monitoring/${pid}/data`, {
      method: "PUT",
      body: JSON.stringify({ info: "nagłówek", cameras: [] }),
      headers: { "Content-Type": "application/json", "x-data-version": vB },
    });
    return res.status === 409;
  })());

  // --- J3: brak zmian = brak zapisu
  const cur = row(pid);
  const vCur = (await call("GET", `/${pid}`)).json.data?.dataVersion as string;
  await sleep(15);
  const same = await call("PUT", `/${pid}/data?base=${vCur}`, JSON.parse(cur.data!));
  ok("J3: PUT identycznego stanu → 200 unchanged", same.status === 200 && same.json.unchanged === true && same.json.dataVersion === vCur, same);
  ok("J3: updated_at bez zmian", row(pid).updatedAt === cur.updatedAt, { before: cur.updatedAt, after: row(pid).updatedAt });
  // ten sam stan PRZED normalizacją (liczby jako tekst, nieznany klucz) — po sanitizacji identyczny
  const raw = JSON.parse(cur.data!);
  raw.__unknown = 1;
  await sleep(15);
  const same2 = await call("PUT", `/${pid}/data?base=${vA}` /* nieaktualny base */, raw);
  ok("J3: stan równy po normalizacji, nawet z nieaktualnym base → 200 unchanged (bez 409)", same2.status === 200 && same2.json.unchanged === true, same2);
  ok("J3: updated_at nadal bez zmian", row(pid).updatedAt === cur.updatedAt);
  // lista projektów sortuje po updated_at — samo „otwarcie” (PUT tego samego) nie zmienia kolejności
  const [p2] = db.insert(schema.monitoringProjects).values({ name: `${PREFIX} drugi` }).returning({ id: schema.monitoringProjects.id }).all();
  await call("PUT", `/${p2.id}/data`, { info: "drugi", cameras: [] });
  const order = () =>
    db.select({ id: schema.monitoringProjects.id }).from(schema.monitoringProjects).where(like(schema.monitoringProjects.name, `${PREFIX}%`)).all()
      .map((r) => ({ id: r.id, u: row(r.id).updatedAt }))
      .sort((a, b) => (a.u < b.u ? 1 : -1))
      .map((r) => r.id);
  const o1 = order();
  await sleep(15);
  await call("PUT", `/${pid}/data`, JSON.parse(row(pid).data!));
  ok("J3: „otwarcie” starszego wariantu nie zmienia kolejności po updated_at", JSON.stringify(order()) === JSON.stringify(o1), { o1, o2: order() });

  // --- J14: opis ponad limit
  const before14 = row(pid);
  const vNow = (await call("GET", `/${pid}`)).json.data?.dataVersion as string;
  const long = await call("PUT", `/${pid}/data?base=${vNow}`, { info: "x".repeat(TEXT_LIMITS.info + 1), cameras: [] });
  ok("J14: info > limit → 400 INFO_TOO_LONG z limitem", long.status === 400 && long.json.code === "INFO_TOO_LONG" && long.json.limit === TEXT_LIMITS.info, long.json);
  ok("J14: komunikat po polsku z liczbami", /maksymalnie 50\s000 znaków/.test(long.json.error ?? ""), long.json.error);
  ok("J14: po 400 stan bez zmian", row(pid).data === before14.data && row(pid).updatedAt === before14.updatedAt);
  const exact = await call("PUT", `/${pid}/data?base=${vNow}`, { info: "y".repeat(TEXT_LIMITS.info), cameras: [] });
  ok("J14: info == limit → 200, bez obcięcia", exact.status === 200 && JSON.parse(row(pid).data!).info.length === TEXT_LIMITS.info, exact);

  // --- ADV2-D1/D7 (R8): widok mapy (center/zoom/base, zwinięcia listy) to nie zmiana projektu
  {
    const g = await call("GET", `/${pid}`);
    const v1 = g.json.data?.dataVersion as string;
    const base0 = JSON.parse(row(pid).data!);
    const r0 = row(pid);
    await sleep(15);
    const viewA = { ...base0, center: [50.06, 19.94], zoom: 15, base: "Satelita" };
    const pv = await call("PUT", `/${pid}/data?base=${v1}`, viewA);
    ok("D1: PUT różniący się tylko widokiem → 200 unchanged", pv.status === 200 && pv.json.unchanged === true, pv);
    ok("D1: … dataVersion bez zmian", pv.json.dataVersion === v1, { put: pv.json.dataVersion, v1 });
    ok("D1: … updated_at i kolumna data bez zmian", row(pid).updatedAt === r0.updatedAt && row(pid).data === r0.data, row(pid).updatedAt);
    // dwie osoby na tej samej wersji, obie tylko przesuwają mapę → zero 409
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const who = { ...base0, center: [52 + i / 100, 21 - i / 100], zoom: 10 + i, base: i % 2 ? "OSM" : "Satelita", camNoneCollapsed: i % 2 === 1 };
      statuses.push((await call("PUT", `/${pid}/data?base=${v1}`, who)).status);
    }
    ok("D1: A i B naprzemiennie zmieniają tylko widok (6 PUT) → zero 409", statuses.every((s) => s === 200), statuses);
    ok("D1: … updated_at nadal bez zmian", row(pid).updatedAt === r0.updatedAt, row(pid).updatedAt);
    // zwinięcie grupy kamer = widok
    const withGrp = { ...base0, camGroups: [{ id: "g1", name: "Wjazd", color: "#22d3ee", collapsed: false }] };
    const pg = await call("PUT", `/${pid}/data?base=${v1}`, withGrp);
    ok("D1: dodanie grupy (treść) → 200 z NOWĄ wersją", pg.status === 200 && !pg.json.unchanged && pg.json.dataVersion !== v1, pg);
    const vg = pg.json.dataVersion!;
    const rg = row(pid);
    await sleep(15);
    const pc = await call("PUT", `/${pid}/data?base=${vg}`, { ...withGrp, camGroups: [{ ...withGrp.camGroups[0], collapsed: true }], center: [49.1, 20.1] });
    ok("D1: samo zwinięcie grupy + kadr → unchanged, wersja i updated_at bez zmian", pc.status === 200 && pc.json.unchanged === true && pc.json.dataVersion === vg && row(pid).updatedAt === rg.updatedAt, pc);
    // prawdziwa zmiana na bazie wersji sprzed cudzych „widokowych” PUT-ów → 200 (nie 409), widok idzie razem z nią
    const real = await call("PUT", `/${pid}/data?base=${vg}`, { ...withGrp, info: "prawdziwa zmiana", center: [49.5, 20.5], zoom: 17 });
    const saved = JSON.parse(row(pid).data!);
    ok("D1: prawdziwa zmiana po widokowych PUT-ach → 200, widok zapisany razem z nią", real.status === 200 && saved.info === "prawdziwa zmiana" && saved.zoom === 17 && saved.center[0] === 49.5, { real, saved: { info: saved.info, zoom: saved.zoom } });
    const gReal = await call("GET", `/${pid}`);
    ok("D1: GET po zapisie: ten sam dataVersion co PUT", gReal.json.data?.dataVersion === real.json.dataVersion, gReal.json.data?.dataVersion);
    // znacznik nie zależy od widoku: ta sama treść z innym widokiem w bazie → ta sama wersja
    const vReal = real.json.dataVersion!;
    db.update(schema.monitoringProjects).set({ data: JSON.stringify({ ...saved, center: [1, 2], zoom: 3, base: "OSM" }) }).where(eq(schema.monitoringProjects.id, pid)).run();
    ok("D1: dataVersion liczony bez widoku (inny kadr w bazie → ta sama wersja)", (await call("GET", `/${pid}`)).json.data?.dataVersion === vReal);
    // zgodność: karta sprzed wdrożenia R8 wysyła znacznik = sha1 całej kolumny
    const { createHash } = await import("node:crypto");
    const legacy = createHash("sha1").update(row(pid).data ?? "").digest("hex").slice(0, 16);
    const pl = await call("PUT", `/${pid}/data?base=${legacy}`, { ...saved, info: "stara karta" });
    ok("D1: base w starym formacie (sha1 kolumny) aktualny → 200, nie 409", pl.status === 200, pl);
    const pl2 = await call("PUT", `/${pid}/data?base=${legacy}`, { ...saved, info: "stara karta 2" });
    ok("D1: base w starym formacie nieaktualny → 409", pl2.status === 409 && pl2.json.code === "VERSION_CONFLICT", pl2);
  }

  // --- kopia bazy: każdy projekt — PUT tego samego stanu z innym kadrem = unchanged (bez zapisu)
  {
    let n = 0;
    let skipped = 0;
    const bad: unknown[] = [];
    for (const r of db.select({ id: schema.monitoringProjects.id, data: schema.monitoringProjects.data, updatedAt: schema.monitoringProjects.updatedAt }).from(schema.monitoringProjects).all()) {
      if (!r.data || !r.data.trim()) continue;
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(r.data);
      } catch {
        continue;
      }
      // tylko stany już znormalizowane (zapisane przez designer po R5) — starszy zapis pierwszy PUT i tak normalizuje
      if (sanitizeProjectStateJson(r.data) !== r.data) {
        skipped++;
        continue;
      }
      n++;
      const g = await call("GET", `/${r.id}`);
      const v = g.json.data?.dataVersion as string;
      const res = await call("PUT", `/${r.id}/data?base=${v}`, { ...d, center: [51.1, 17.03], zoom: 13.5, base: "OSM" });
      const after = row(r.id);
      if (!(res.status === 200 && res.json.unchanged === true && after.updatedAt === r.updatedAt && after.data === r.data)) bad.push({ id: r.id, status: res.status, j: res.json });
    }
    console.log(`     (kopia: ${n} projektów sprawdzonych pod kątem samego widoku, ${skipped} jeszcze nieznormalizowanych pominiętych)`);
    ok("D1: kopia — sam widok nie zapisuje w żadnym projekcie", bad.length === 0, bad);
  }

  // --- D3 (T3-7): kopie automatyczne rozpoznawane po znaczniku w `data`, nie po prefiksie nazwy
  {
    const [sp] = db.insert(schema.monitoringProjects).values({ name: `${PREFIX} wersje D3` }).returning({ id: schema.monitoringProjects.id }).all();
    const sid = sp.id;
    const data = JSON.stringify({ info: "stan D3", cameras: [cam("c1", 1)] });
    const manual = await call("POST", `/${sid}/snapshots`, { name: "Moja wersja przed scaleniem — WAŻNA, nie kasować", data });
    ok("D3 T3-7: ręczna wersja z nazwą jak kopia → 201, auto=false", manual.status === 201 && (manual.json.data as { auto?: boolean })?.auto === false, manual);
    const manualId = (manual.json.data as { id: number }).id;
    const autoIds: number[] = [];
    for (let i = 0; i < 23; i++) {
      const r = await call("POST", `/${sid}/snapshots`, { name: `Moja wersja przed scaleniem (${i})`, data, auto: true });
      autoIds.push((r.json.data as { id: number })?.id);
    }
    const list = await call("GET", `/${sid}/snapshots`);
    const rows = (list.json.data ?? []) as unknown as { id: number; name: string; auto: boolean }[];
    ok("D3 T3-7: po 23 kopiach automatycznych ręczna „jak kopia” nadal jest", rows.some((r) => r.id === manualId), rows.length);
    ok("D3 T3-7: … i lista nie oznacza jej jako automatycznej", rows.find((r) => r.id === manualId)?.auto === false);
    ok("D3 T3-7: automatycznych 20 (rotacja), najstarsze 3 usunięte", rows.filter((r) => r.auto).length === 20 && !autoIds.slice(0, 3).some((id) => rows.some((r) => r.id === id)), rows.filter((r) => r.auto).length);
    const full = await call("GET", `/snapshots/${autoIds[22]}`);
    const fd = full.json.data as { data: string; auto?: boolean };
    ok("D3 T3-7: GET kopii zwraca stan BEZ znacznika (identyczny z zapisanym)", fd?.data === sanitizeProjectStateJson(data) && fd?.auto === true, fd?.data?.slice(0, 80));
    const raw = db.select({ data: schema.monitoringSnapshots.data }).from(schema.monitoringSnapshots).where(eq(schema.monitoringSnapshots.id, autoIds[22])).get()!;
    ok("D3 T3-7: w bazie znacznik na początku `data`", raw.data.startsWith('{"__autoSnapshot":1,'), raw.data.slice(0, 40));
    const ren = await call("PUT", `/snapshots/${autoIds[22]}`, { name: "Po spotkaniu" });
    const list2 = (await call("GET", `/${sid}/snapshots`)).json.data as unknown as { id: number; auto: boolean }[];
    const raw2 = db.select({ data: schema.monitoringSnapshots.data }).from(schema.monitoringSnapshots).where(eq(schema.monitoringSnapshots.id, autoIds[22])).get()!;
    ok("D3 T3-7: zmiana nazwy kopii → wersja ręczna (znacznik zdjęty, treść ta sama)", ren.status === 200 && list2.find((r) => r.id === autoIds[22])?.auto === false && raw2.data === sanitizeProjectStateJson(data), raw2.data.slice(0, 40));
    const empty = await call("POST", `/${sid}/snapshots`, { name: "Wersja innej osoby sprzed nadpisania (pusta)", data: "{}", auto: true });
    const fe = (await call("GET", `/snapshots/${(empty.json.data as { id: number }).id}`)).json.data as { data: string };
    ok("D3 T3-7: pusty stan z kopią automatyczną → GET zwraca zapisany stan", empty.status === 201 && fe?.data === sanitizeProjectStateJson("{}"), fe?.data);
    db.delete(schema.monitoringSnapshots).where(eq(schema.monitoringSnapshots.projectId, sid)).run();
  }

  // --- dostęp bez zmian: nieistniejący projekt
  const nf = await call("PUT", `/999999999/data?base=${vNow}`, { info: "x" });
  ok("PUT na nieistniejący projekt → 404", nf.status === 404, nf);
} finally {
  cleanup();
}

console.log(failures ? `\n${failures} FAIL` : "\nWSZYSTKO OK");
process.exit(failures ? 1 : 0);
