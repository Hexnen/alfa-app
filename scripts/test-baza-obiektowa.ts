/**
 * Sprawdzenie kartoteki po imporcie bazy obiektowej (scripts/import-baza-obiektowa.ts):
 *   npx tsx scripts/test-on-copy.ts scripts/test-baza-obiektowa.ts     # na kopii bazy
 *   ALFA_DB_PATH=… npx tsx scripts/test-baza-obiektowa.ts              # wprost na wskazanej bazie
 *
 * Test jest CZYSTO ODCZYTOWY — niczego nie zapisuje, więc można go puścić także na kopii
 * produkcyjnej bazy zaraz po imporcie. Porównuje stan bazy z plikami mapowań: każda decyzja
 * „nip”, dla której znamy kontrahenta, ma mieć obiekt i dowiązaną pozycję rejestru CMA,
 * a żadne hasło z rejestru nie ma prawa wylądować w notatce obiektu.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { db, schema } from "../src/db/index.js";
import { CMA_PUBLIC_TEXT_FIELDS, CMA_SECURE_TEXT_FIELDS, serializePersons } from "../src/lib/object-cma-data.js";
import { zonedToday } from "../src/lib/tz.js";
import { normalizeNIP, validateNIP } from "../src/utils/nip.js";
import {
  exportStatus,
  findDuplicateTargets,
  indexCmaExport,
  legacyStreetFrom,
  localDate,
  newObjectPeriod,
  parseExportDate,
  PHONE_RE,
  planServicePeriods,
  readCmaExportRows,
  reportPathFor,
  sanitize,
  SECRET_RE as IMPORT_SECRET_RE,
  servicesFor,
  streetFrom,
  type PeriodLike,
} from "./import-obiekty-2026-11.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAP = join(ROOT, "scripts", "data", "mapowanie-obiektow");

function readJson<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
}

interface CmaDecision {
  externalId: number;
  cmaName: string;
  decision: string;
  nip: string | null;
  contractorName: string | null;
}
interface HrDecision {
  hrName: string;
  decision: string;
  nip: string | null;
  cmaExternalId: number | null;
}

const cma: CmaDecision[] = [];
for (const n of [1, 2, 3]) cma.push(...(readJson<CmaDecision[]>(join(MAP, `cma-${n}.json`)) ?? []));
const hr = readJson<HrDecision[]>(join(MAP, "hr.json")) ?? [];
/** Decyzje dla obiektów z eksportu CMA 2026-11-02 (scripts/import-obiekty-2026-11.ts) — trzecie źródło obiektów. */
const nov = readJson<CmaDecision[]>(join(MAP, "2026-11-nowe.json")) ?? [];

const contractors = db.select().from(schema.contractors).all();
const objects = db.select().from(schema.objects).all();
const monitored = db.select().from(schema.monitoredObjects).all();
const hrObjects = db.select().from(schema.hrObjects).all();
const companies = db.select().from(schema.companies).all();
/** Okresy usług — od migracji 0084 to ONE są źródłem prawdy dla flag `has_*`. */
const services = db.select().from(schema.objectServices).all();
const servicesByObject = new Map<number, typeof services>();
for (const s of services) {
  const list = servicesByObject.get(s.objectId);
  if (list) list.push(s);
  else servicesByObject.set(s.objectId, [s]);
}

const contractorById = new Map(contractors.map((c) => [c.id, c]));
const contractorByNip = new Map(contractors.map((c) => [normalizeNIP(c.nip), c]));
const objectById = new Map(objects.map((o) => [o.id, o]));
const moByExternal = new Map(monitored.map((m) => [m.externalId, m]));
const companyIds = new Set(companies.map((c) => c.id));
/** Obiekt po znaczniku „ID CMA: <id>” w notatce — tak import 2026-11 oznacza obiekty bez pozycji w monitored_objects. */
const objectByCmaNote = new Map<number, (typeof objects)[number]>();
for (const o of objects)
  for (const m of (o.notes ?? "").matchAll(/(?:^|\n)ID CMA: (\d+)(?=\n|$)/g))
    if (!objectByCmaNote.has(Number(m[1]))) objectByCmaNote.set(Number(m[1]), o);
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("pl-PL");

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    passed++;
    console.log(`  OK   ${name}`);
  } else {
    failed++;
    console.log(`  BŁĄD ${name}${detail ? `\n       ${detail}` : ""}`);
  }
}
/** Pierwsze kilka przykładów — cała lista w błędzie jest nieczytelna. */
const sample = (items: string[], n = 8) =>
  `${items.length} szt.: ${items.slice(0, n).join(" | ")}${items.length > n ? " …" : ""}`;

console.log(`Baza: ${process.env.ALFA_DB_PATH ?? "./data/alfa.db"}`);
console.log(`Kontrahentów ${contractors.length}, obiektów ${objects.length}, pozycji CMA ${monitored.length}, pozycji kadr ${hrObjects.length}\n`);

// 1. Każdy obiekt ma istniejącego kontrahenta.
{
  const orphans = objects.filter((o) => !contractorById.has(o.contractorId));
  check("każdy obiekt ma kontrahenta", orphans.length === 0, sample(orphans.map((o) => `${o.id} ${o.name}`)));
}

// 2. Każdy NIP w kartotece przechodzi walidację sumą kontrolną i jest unikalny.
{
  const bad = contractors.filter((c) => !validateNIP(c.nip));
  check("każdy NIP kontrahenta przechodzi validateNIP", bad.length === 0, sample(bad.map((c) => `${c.name} (${c.nip})`)));
  const dup = contractors.length - new Set(contractors.map((c) => normalizeNIP(c.nip))).size;
  check("NIP-y kontrahentów bez duplikatów", dup === 0, `duplikatów: ${dup}`);
}

// 3. Każda decyzja „nip”, dla której kontrahent jest w bazie, ma obiekt i dowiązaną pozycję CMA
//    — i to obiekt TEGO płatnika (rejestr CMA ma pierwszeństwo przed kadrami i arkuszem SK).
{
  const expected = cma.filter((d) => d.decision === "nip" && d.nip && contractorByNip.has(normalizeNIP(d.nip)));
  const unlinked: string[] = [];
  const wrongOwner: string[] = [];
  for (const d of expected) {
    const mo = moByExternal.get(d.externalId);
    if (!mo || mo.objectId === null) {
      unlinked.push(`${d.externalId} ${d.cmaName}`);
      continue;
    }
    const obj = objectById.get(mo.objectId);
    const owner = obj ? contractorById.get(obj.contractorId) : undefined;
    if (!owner || normalizeNIP(owner.nip) !== normalizeNIP(d.nip ?? "")) {
      wrongOwner.push(`${d.externalId} ${d.cmaName} → ${owner?.nip ?? "brak"} (oczekiwano ${d.nip})`);
    }
  }
  check(`decyzje „nip” mają obiekt i powiązanie CMA (${expected.length})`, unlinked.length === 0, sample(unlinked));
  check("płatnik obiektu zgodny z decyzją z cma-*.json", wrongOwner.length === 0, sample(wrongOwner));
}

// 4. Pozycje wewnętrzne/testowe zostają niezmapowane (nie ma ich w kartotece klientów).
{
  const internal = cma.filter((d) => d.decision === "internal");
  const linked = internal.filter((d) => moByExternal.get(d.externalId)?.objectId != null);
  check(`pozycje wewnętrzne CMA nie mają obiektu (${internal.length})`, linked.length === 0, sample(linked.map((d) => `${d.externalId} ${d.cmaName}`)));
}

// 4b. Eksport CMA 2026-11: decyzje „nip” mają obiekt właściwego płatnika, „test”/„review”/„missing”/„linked” — nie (własnego).
//     (Sprawdzane tylko, gdy import 2026-11 był uruchomiony — inaczej baza sprzed importu też przechodzi.)
const novImported = nov.some((d) => objectByCmaNote.has(d.externalId));
if (novImported) {
  const wanted = nov.filter((d) => d.decision === "nip" && d.nip && contractorByNip.has(normalizeNIP(d.nip)));
  const missing = wanted.filter((d) => !objectByCmaNote.has(d.externalId));
  check(`eksport 2026-11: decyzje „nip” mają obiekt (${wanted.length})`, missing.length === 0, sample(missing.map((d) => `${d.externalId} ${d.cmaName}`)));
  const wrong = wanted.filter((d) => {
    const o = objectByCmaNote.get(d.externalId);
    return o && normalizeNIP(contractorById.get(o.contractorId)?.nip ?? "") !== normalizeNIP(d.nip ?? "");
  });
  check("eksport 2026-11: płatnik obiektu zgodny z 2026-11-nowe.json", wrong.length === 0, sample(wrong.map((d) => `${d.externalId} ${d.cmaName}`)));
  const notImported = nov.filter((d) => d.decision !== "nip" && objectByCmaNote.has(d.externalId));
  check(
    "eksport 2026-11: pozycje test/review/missing/linked nie mają własnego obiektu",
    notImported.length === 0,
    sample(notImported.map((d) => `${d.externalId} ${d.cmaName} (${d.decision})`))
  );
  // „linked” = ten sam obiekt co istniejący w kartotece (decyzja użytkownika): powiązany w rejestrze CMA
  // obiekt ma płatnika z decyzji (płatnik istniejącego obiektu), a duplikatu z „ID CMA” brak (sprawdzone wyżej).
  const linkedDecisions = nov.filter((d) => d.decision === "linked");
  const linkedWrong = linkedDecisions.filter((d) => {
    const objectId = moByExternal.get(d.externalId)?.objectId;
    const o = objectId != null ? objectById.get(objectId) : undefined;
    return o !== undefined && normalizeNIP(contractorById.get(o.contractorId)?.nip ?? "") !== normalizeNIP(d.nip ?? "");
  });
  check(
    `eksport 2026-11: pozycje „linked” powiązane z obiektem właściwego płatnika (${linkedDecisions.length})`,
    linkedWrong.length === 0,
    sample(linkedWrong.map((d) => `${d.externalId} ${d.cmaName}`))
  );
}

// 5. Każdy obiekt ma źródło: pozycję w rejestrze CMA, posterunek OFI z kadr albo eksport CMA 2026-11.
{
  const linkedObjectIds = new Set(monitored.filter((m) => m.objectId !== null).map((m) => m.objectId as number));
  const hrLinkedIds = new Set(hrObjects.filter((h) => h.objectId !== null).map((h) => h.objectId as number));
  const novIds = new Set(nov.filter((d) => d.decision === "nip").map((d) => objectByCmaNote.get(d.externalId)?.id).filter((x): x is number => x !== undefined));
  const stray = objects.filter((o) => !linkedObjectIds.has(o.id) && !hrLinkedIds.has(o.id) && !novIds.has(o.id));
  check("każdy obiekt pochodzi z CMA, z kadr albo z eksportu 2026-11", stray.length === 0, sample(stray.map((o) => `${o.id} ${o.name}`)));
  const ofiOnly = objects.filter((o) => !linkedObjectIds.has(o.id) && hrLinkedIds.has(o.id));
  check(
    `posterunki bez CMA mają usługę OFI (${ofiOnly.length})`,
    ofiOnly.every((o) => o.hasOfi),
    sample(ofiOnly.filter((o) => !o.hasOfi).map((o) => o.name))
  );
  // Usługa bez OKRESU nie istnieje: od migracji 0084 flagi `has_*` są cache'em
  // przeliczanym z `object_services`, więc obiekt z zapaloną flagą i bez wiersza
  // zgasłby przy pierwszej synchronizacji (start backendu).
  const withoutPeriod = ofiOnly.filter(
    (o) => !(servicesByObject.get(o.id) ?? []).some((s) => s.service === "ofi")
  );
  check(
    "posterunki OFI mają okres usługi w object_services",
    withoutPeriod.length === 0,
    sample(withoutPeriod.map((o) => `${o.id} ${o.name}`))
  );
}

// 5b. Flagi usług zgodne z okresami — cache nie może się rozjechać ze źródłem.
{
  const missing = objects.filter((o) => {
    const rows = servicesByObject.get(o.id) ?? [];
    const has = (s: string) => rows.some((r) => r.service === s);
    return (
      (o.hasCameras && !has("kamery")) ||
      (o.hasSswin && !has("sswin")) ||
      (o.hasVideoreception && !has("wideorecepcja")) ||
      (o.hasOfi && !has("ofi"))
    );
  });
  check(
    "każda zapalona flaga usługi ma okres w object_services",
    missing.length === 0,
    sample(missing.map((o) => `${o.id} ${o.name}`))
  );

  const badDates = services.filter((s) => !/^\d{4}-\d{2}-\d{2}$/.test(s.startDate));
  check(
    "daty rozpoczęcia okresów w formacie RRRR-MM-DD",
    badDates.length === 0,
    sample(badDates.map((s) => `${s.objectId}: ${s.startDate}`))
  );

  const badCameraPeriods = services.filter((s) => s.service !== "kamery" && s.cameraCount !== null);
  check(
    "liczba kamer wpisana wyłącznie przy usłudze „kamery”",
    badCameraPeriods.length === 0,
    sample(badCameraPeriods.map((s) => `${s.objectId}: ${s.service}=${s.cameraCount}`))
  );
}

// 6. Do notatek nie przeciekły hasła, loginy ani adresy urządzeń z rejestru CMA.
{
  const SECRET = /(has[łl]o|has[łl]a|rtsp:|admin\s*[:/]|login|\bpassword\b|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/i;
  const leaking = objects.filter((o) => SECRET.test(o.notes ?? ""));
  check(
    "notatki obiektów bez haseł/loginów/adresów IP",
    leaking.length === 0,
    sample(leaking.map((o) => `${o.id} ${o.name}: ${(o.notes ?? "").match(SECRET)?.[0]}`))
  );
}

// 7. Ten sam kontrahent nie ma dwóch obiektów o tej samej nazwie.
{
  const seen = new Map<string, number>();
  const dups: string[] = [];
  for (const o of objects) {
    const key = `${o.contractorId}:${norm(o.name)}`;
    if (seen.has(key)) dups.push(`${o.name} (kontrahent ${o.contractorId})`);
    else seen.set(key, o.id);
  }
  check("brak duplikatów (kontrahent, nazwa obiektu)", dups.length === 0, sample(dups));
}

// 8. Kadry: posterunki z ustalonym płatnikiem są dowiązane, wspólnoty bez NIP-u zostają puste.
{
  const hrByName = new Map(hrObjects.map((h) => [norm(h.name), h]));
  const shouldLink = hr.filter((h) => h.decision === "nip" && h.nip && contractorByNip.has(normalizeNIP(h.nip)));
  const missing = shouldLink.filter((h) => {
    const row = hrByName.get(norm(h.hrName));
    return !row || row.objectId === null;
  });
  check(`posterunki kadr z decyzją „nip” są dowiązane (${shouldLink.length})`, missing.length === 0, sample(missing.map((h) => h.hrName)));

  // „new” = kadry nie znają płatnika. Posterunek bywa mimo to zmapowany, gdy ten sam obiekt
  // ma płatnika w rejestrze CMA — wtedy powiązanie jest w porządku i nie liczy się do testu.
  const shouldStayEmpty = hr.filter(
    (h) => h.decision === "new" && !(h.cmaExternalId !== null && moByExternal.get(h.cmaExternalId)?.objectId != null)
  );
  const wronglyLinked = shouldStayEmpty.filter((h) => hrByName.get(norm(h.hrName))?.objectId != null);
  check(
    `posterunki bez ustalonego płatnika zostają niezmapowane (${shouldStayEmpty.length})`,
    wronglyLinked.length === 0,
    sample(wronglyLinked.map((h) => h.hrName))
  );
}

// 9. Spójność pól, które czyta Analityka: spółka musi istnieć, kwoty i współrzędne mieć sens.
{
  const badCompany = objects.filter((o) => o.companyId !== null && !companyIds.has(o.companyId));
  check("company_id wskazuje istniejącą spółkę", badCompany.length === 0, sample(badCompany.map((o) => o.name)));

  // Abonament jest ROZBITY na linie (migracja 0082) — sprawdzamy obie osobno,
  // bo zero w jednej z nich znaczyłoby „tę usługę świadczymy za darmo".
  const badMoney = objects.filter(
    (o) => (o.monthlyZdw !== null && !(o.monthlyZdw > 0)) || (o.monthlyOfi !== null && !(o.monthlyOfi > 0))
  );
  check(
    "abonament (ZDW / OFI), jeśli jest, jest dodatni",
    badMoney.length === 0,
    sample(badMoney.map((o) => `: zdw= ofi=`))
  );

  // Po rozbiciu  `monthly_value` nie może być JEDYNYM nośnikiem kwoty:
  // obiekt z abonamentem musi mieć wypełnioną którąś z linii.
  const unsplit = objects.filter((o) => o.monthlyValue !== null && o.monthlyZdw === null && o.monthlyOfi === null);
  check(
    "każdy abonament jest rozbity na ZDW / OFI",
    unsplit.length === 0,
    sample(unsplit.map((o) => `: `))
  );

  const badCoords = objects.filter(
    (o) =>
      (o.latitude === null) !== (o.longitude === null) ||
      (o.latitude !== null && (o.latitude < 47 || o.latitude > 56)) ||
      (o.longitude !== null && (o.longitude < 13 || o.longitude > 25))
  );
  check("współrzędne kompletne i w granicach Polski", badCoords.length === 0, sample(badCoords.map((o) => `${o.name}: ${o.latitude},${o.longitude}`)));

  const badCameras = objects.filter((o) => o.cameraCount !== null && o.cameraCount <= 0);
  check("liczba kamer nigdy nie jest zerem (NULL = nie policzono)", badCameras.length === 0, sample(badCameras.map((o) => o.name)));

  // Liczba kamer na obiekcie to SUMA po aktywnych okresach kamer (a NULL, gdy
  // któryś okres jej nie zna) — rozjazd znaczy, że ktoś zapisał kolumnę z pominięciem synca.
  const today = zonedToday();
  const cameraMismatch = objects.filter((o) => {
    const active = (servicesByObject.get(o.id) ?? []).filter(
      (s) => s.service === "kamery" && (s.endDate === null || s.endDate >= today)
    );
    if (active.length === 0) return false; // obiekt bez aktywnych kamer — patrz test flag wyżej
    const expected = active.some((s) => s.cameraCount === null)
      ? null
      : active.reduce((sum, s) => sum + (s.cameraCount ?? 0), 0);
    return o.cameraCount !== expected;
  });
  check(
    "liczba kamer na obiekcie zgodna z sumą z aktywnych okresów",
    cameraMismatch.length === 0,
    sample(cameraMismatch.map((o) => `${o.id} ${o.name}: ${o.cameraCount}`))
  );
}

// 10. Kartoteka nie jest już demonstracyjna — dane z seeda musiały zniknąć.
{
  const demo = contractors.filter((c) => (c.notes ?? "").includes("Umowa monitoringu na dwa magazyny") || c.name === "Nowak Logistyka Sp. z o.o.");
  check("po przebudowie nie ma kontrahentów z seed-demo-data", demo.length === 0, sample(demo.map((c) => c.name)));
}

// 11. Okresy usług — spójność, której pilnuje API (bughunt 2026-11 B: S1, W1, S2).
{
  const today = zonedToday();
  // S1/N8: okres z końcem przed startem — walidator API (object-services-validate) odrzuca cały formularz obiektu.
  const reversed = services.filter((s) => s.endDate !== null && s.endDate < s.startDate);
  check(
    "okresy usług: koniec nie wcześniejszy niż start",
    reversed.length === 0,
    sample(reversed.map((s) => `#${s.objectId} ${s.service} ${s.startDate}…${s.endDate}`))
  );
  // Wznowienie usługi = nowy okres; dwa okresy tej samej usługi nie mogą na siebie zachodzić.
  const overlaps: string[] = [];
  for (const [objectId, list] of servicesByObject) {
    const by = new Map<string, typeof list>();
    for (const s of list) by.set(s.service, [...(by.get(s.service) ?? []), s]);
    for (const [service, rows] of by) {
      const sorted = [...rows].sort((a, b) => a.startDate.localeCompare(b.startDate));
      for (let i = 1; i < sorted.length; i++) {
        const prevEnd = sorted[i - 1].endDate;
        if (prevEnd === null || prevEnd >= sorted[i].startDate) overlaps.push(`#${objectId} ${service} ${sorted[i - 1].startDate}/${sorted[i].startDate}`);
      }
    }
  }
  check("okresy tej samej usługi nie nachodzą na siebie", overlaps.length === 0, sample(overlaps));

  // W1: prawdziwa (nieszacowana) historia usług nie może zaczynać się PÓŹNIEJ niż start z rejestru CMA —
  // odświeżenie z eksportu przesuwało start w przód i kasowało lata usług (#1389, #1252).
  const lostHistory: string[] = [];
  for (const m of monitored) {
    const ms = parseExportDate(m.monitoringStart).date;
    if (m.objectId === null || !ms) continue;
    const by = new Map<string, string>();
    for (const s of servicesByObject.get(m.objectId) ?? []) {
      if (s.startEstimated) continue;
      const cur = by.get(s.service);
      if (!cur || s.startDate < cur) by.set(s.service, s.startDate);
    }
    for (const [service, min] of by) if (min > ms) lostHistory.push(`#${m.objectId} ${service}: najwcześniejszy ${min} > rejestr ${ms}`);
  }
  check("historia usług nie zaczyna się później niż start z rejestru CMA", lostHistory.length === 0, sample(lostHistory));

  // S2: obiekt aktywny, który ma okresy, ma co najmniej jeden trwający — --close-periods nie gasi usług
  // obiektowi, któremu ktoś ręcznie przywrócił status.
  const activeNoService = objects.filter((o) => {
    const rows = servicesByObject.get(o.id) ?? [];
    return o.status === "active" && rows.length > 0 && !rows.some((s) => s.endDate === null || s.endDate >= today);
  });
  check(
    "obiekt aktywny z okresami ma co najmniej jedną trwającą usługę",
    activeNoService.length === 0,
    sample(activeNoService.map((o) => `${o.id} ${o.name}`))
  );
}

// 12. Notatki obiektów z eksportu 2026-11: pełny filtr sekretów importu (N8 — wcześniej test był węższy) i bez telefonów (N1).
//     Stare notatki sprzed importu mają znane kody (docs/IMPORT-OBIEKTY-2026-11.md) — ich pilnuje test 6.
{
  const fromExport = objects.filter((o) => (o.notes ?? "").includes("Źródło: eksport CMA 2026-11-02"));
  const leaking = fromExport.filter((o) => IMPORT_SECRET_RE.test(o.notes ?? ""));
  check(
    `eksport 2026-11: notatki bez kodów/PIN-ów/haseł (${fromExport.length})`,
    leaking.length === 0,
    sample(leaking.map((o) => `${o.id} ${o.name}: ${(o.notes ?? "").match(IMPORT_SECRET_RE)?.[0]}`))
  );
  const phones = fromExport.filter((o) => PHONE_RE.test(o.notes ?? ""));
  check("eksport 2026-11: notatki bez numerów telefonów", phones.length === 0, sample(phones.map((o) => `${o.id} ${o.name}: ${(o.notes ?? "").match(PHONE_RE)?.[0]}`)));
}

// 13. Logika importu 2026-11 (czyste funkcje, bez bazy) — każdy bug z docs/BUGHUNT-2026-11-B.md jako asercja.
{
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const P = (id: number, service: string, startDate: string, endDate: string | null, startEstimated = false): PeriodLike => ({
    id,
    service,
    startDate,
    endDate,
    startEstimated,
    cameraCount: service === "kamery" ? 1 : null,
  });

  // W1 #1389: wieża przestawiona, prawdziwy start 2023-12-13, eksport 2026-10-02, brak końca → nic się nie zmienia.
  {
    const svc = [P(146, "kamery", "2023-12-13", null), P(443, "sswin", "2023-12-13", null)];
    const plan = planServicePeriods(svc, { oldStart: "2023-12-13", oldEnd: null, newStart: "2026-10-02", newEnd: null, allowEnds: true });
    check(
      "W1: późniejszy start z eksportu nie przesuwa prawdziwej daty (#1389)",
      plan.starts.length === 0 && plan.inserts.length === 0 && plan.closes.length === 0 && plan.kept.length === 2,
      JSON.stringify(plan)
    );
  }
  // W1 #1252: zakończony w rejestrze 2026-03-12, wznowiony 2026-08-06 → stary domknięty + nowy okres; drugi przebieg = nic.
  {
    const ctx = { oldStart: "2024-06-24", oldEnd: "2026-03-12", newStart: "2026-08-06", newEnd: null, allowEnds: true };
    const plan = planServicePeriods([P(32, "kamery", "2024-06-24", null)], ctx);
    check(
      "W1: wznowiona usługa zachowuje wcześniejszy okres (#1252)",
      eq(plan.closes, [{ serviceId: 32, service: "kamery", to: "2026-03-12" }]) &&
        eq(plan.inserts, [{ service: "kamery", startDate: "2026-08-06", cameraCount: 1 }]) &&
        plan.starts.length === 0,
      JSON.stringify(plan)
    );
    const again = planServicePeriods([P(32, "kamery", "2024-06-24", "2026-03-12"), P(99, "kamery", "2026-08-06", null)], ctx);
    check("W1: wznowienie idempotentne (drugi przebieg bez zmian)", again.starts.length + again.closes.length + again.inserts.length + again.kept.length === 0, JSON.stringify(again));
  }
  // W1 — okres zakończony przed nowym startem → nowy okres, stary nietknięty.
  {
    const plan = planServicePeriods([P(1, "sswin", "2020-01-01", "2024-01-01")], { oldStart: "2020-01-01", oldEnd: "2024-01-01", newStart: "2025-05-05", newEnd: null, allowEnds: true });
    check("W1: start po zakończonym okresie = nowy okres", plan.starts.length === 0 && plan.inserts.length === 1 && plan.closes.length === 0, JSON.stringify(plan));
  }
  // Szacowany start nadal dostaje prawdziwą datę (także późniejszą); doprecyzowanie wstecz tylko gdy data = rejestr.
  {
    const est = planServicePeriods([P(1, "kamery", "2026-09-07", null, true)], { oldStart: null, oldEnd: null, newStart: "2026-10-02", newEnd: null, allowEnds: true });
    check("szacowany start → data z eksportu", est.starts.length === 1 && est.starts[0].to === "2026-10-02" && est.starts[0].wasEstimated, JSON.stringify(est));
    const back = planServicePeriods([P(1, "kamery", "2024-05-01", null)], { oldStart: "2024-05-01", oldEnd: null, newStart: "2024-03-01", newEnd: null, allowEnds: true });
    check("prawdziwy start z rejestru doprecyzowany wstecz", back.starts.length === 1 && back.starts[0].to === "2024-03-01", JSON.stringify(back));
    const manual = planServicePeriods([P(1, "kamery", "2024-05-02", null)], { oldStart: "2024-05-01", oldEnd: null, newStart: "2024-03-01", newEnd: null, allowEnds: true });
    check("ręcznie zmieniony start nie jest nadpisywany (także wstecz)", manual.starts.length === 0 && manual.kept.length === 1, JSON.stringify(manual));
  }
  // S2: obiekt z ręcznym statusem „active” — allowEnds=false → zero okresów do domknięcia.
  {
    const svc = [P(618, "ofi", "2023-06-26", null)];
    const blocked = planServicePeriods(svc, { oldStart: "2023-06-26", oldEnd: "2024-01-01", newStart: "2023-06-26", newEnd: "2024-01-01", allowEnds: false });
    const allowed = planServicePeriods(svc, { oldStart: "2023-06-26", oldEnd: "2024-01-01", newStart: "2023-06-26", newEnd: "2024-01-01", allowEnds: true });
    check("S2: okresy obiektu z ręcznym statusem nie są domykane (#1553 Direx)", blocked.ends.length === 0 && allowed.ends.length === 1, JSON.stringify({ blocked, allowed }));
  }
  // S1: brak startu + koniec → start ≤ koniec (szacowany); oba, ale odwrócone → start = koniec.
  {
    const a = newObjectPeriod(null, "2026-10-13", "2026-08-01", "2026-11-02");
    const b = newObjectPeriod(null, "2026-10-13", null, "2026-11-02");
    const c = newObjectPeriod("2026-11-01", "2026-10-13", null, "2026-11-02");
    check(
      "S1: okres nowego obiektu bez startu, z końcem — koniec nie przed startem (CMA 425455)",
      a.start === "2026-08-01" && a.estimated && b.start === "2026-10-13" && b.end === "2026-10-13" && c.start <= (c.end ?? c.start) && c.warning !== null,
      JSON.stringify({ a, b, c })
    );
  }
  // S3: e-mail konta aplikacji (@hobus.pl@sgo, @arimax.pl@sgo) to nie centrala; prawdziwe sufiksy nadal działają.
  {
    const arek = servicesFor({ devices: "arkadiusz.lipski@hobus.pl@sgo", groups: "Wszystkie obiekty, MONITOROWANE Hobus", identifier1: null });
    const eloe = servicesFor({ devices: "eloe@arimax.pl@sgo", groups: null, identifier1: null });
    const panel = servicesFor({ devices: "0776@visonic, 12@pulson\n55@satel", groups: null, identifier1: null });
    const cam = servicesFor({ devices: "x@dahua, y@hikvision", groups: null, identifier1: null });
    check(
      "S3: urządzenia rozpoznawane po sufiksie, e-mail @sgo nie daje SSWiN (CMA 366743)",
      !arek.hasSswin && !eloe.hasSswin && panel.hasSswin && cam.hasCameras && cam.cameraCount === 2,
      JSON.stringify({ arek, eloe, panel, cam })
    );
    const p = nov.find((d) => d.externalId === 366743);
    check("S3: CMA 366743 „Arkadiusz” (konto aplikacji Hobus) ma decyzję „test”", p?.decision === "test", JSON.stringify(p));
  }
  // N1: telefon w polu opisowym → pole wypada.
  check(
    "N1: pola z numerem telefonu nie trafiają do notatki",
    ["kierownik Marcin X, tel. 660 757 093", "dyżurka: 535615984", "tel. +48 600-061-516", "biuro (22) 123 45 67"].every((v) => sanitize(v) === null) &&
      sanitize("GPS: 50.909699, 18.341478, wjazd od ul. Komorowskiego 12") !== null &&
      sanitize("NIP 5213462106") !== null
  );
  // N2: przyszła data końca = nadal aktywny.
  check(
    "N2: przyszła data końca nie wygasza obiektu",
    exportStatus({ monitoringEnd: "2027-03-31", monitoringEndUnreadable: false }, "2026-11-02") === "active" &&
      exportStatus({ monitoringEnd: "2026-10-13", monitoringEndUnreadable: false }, "2026-11-02") === "inactive" &&
      exportStatus({ monitoringEnd: null, monitoringEndUnreadable: false }, "2026-11-02") === "active" &&
      exportStatus({ monitoringEnd: null, monitoringEndUnreadable: true }, "2026-11-02") === null
  );
  // N3: dziury w filtrze sekretów (każdy przykład z raportu łowcy) + brak fałszywych trafień na typowym opisie.
  {
    const secrets = [
      "Kod na bramę 1234#",
      "kod klatki 4321",
      "Kod drzwi 4455",
      "kod otwierający bramę: 99",
      "Kłódka: 1234",
      "furtka 5678#",
      "Brama: 1234*",
      "Domofon 12*3456",
      "Pinem 1234 rozbrajamy",
      "Alarm 4321 uzbrojenie",
      "konto root AlfaGroup2025#",
    ];
    const leaked = secrets.filter((s) => sanitize(s) !== null);
    check("N3: filtr sekretów łapie kody bram/klatek/kłódek/PIN-y", leaked.length === 0, sample(leaked));
    const harmless = ["Wspólnota mieszkaniowa, 4 klatki, brama wjazdowa od ul. Lekkiej", "kod pocztowy 05-850 Ożarów", "Budowa DK61, maszt z kamerami", "Salon samochodowy z serwisem"];
    const false_ = harmless.filter((s) => sanitize(s) === null);
    check("N3: filtr sekretów nie wycina zwykłych opisów", false_.length === 0, sample(false_));
  }
  // N4: dwa wiersze eksportu → ten sam obiekt.
  {
    const d = findDuplicateTargets([
      { externalId: 390639, objectId: 1233 },
      { externalId: 376590, objectId: 1233 },
      { externalId: 1, objectId: 7 },
    ]);
    check("N4: dwa wiersze eksportu na jeden obiekt są wykrywane", d.size === 1 && eq(d.get(1233), [390639, 376590]), JSON.stringify([...d]));
  }
  // N5: „dziś” w Europe/Warsaw, nie w UTC.
  check(
    "N5: data lokalna (00:30 czasu PL to już nowy dzień)",
    localDate(new Date("2026-11-03T00:30:00+01:00")) === "2026-11-03" && localDate(new Date("2026-07-01T23:30:00Z")) === "2026-07-02"
  );
  // N6: daty w innych formatach nie giną po cichu.
  {
    const cases: Array<[unknown, string | null, boolean]> = [
      ["2018-10-26", "2018-10-26", false],
      ["2018-10-26 14:19:42", "2018-10-26", false],
      ["02.10.2025", "2025-10-02", false],
      [new Date(2018, 9, 26), "2018-10-26", false],
      [43399, "2018-10-26", false],
      ["10/26/18", null, true],
      ["31.02.2025", null, true],
      ["", null, false],
      [null, null, false],
    ];
    const bad = cases.filter(([v, date, isBad]) => {
      const r = parseExportDate(v);
      return r.date !== date || r.bad !== isBad;
    });
    check("N6: daty ISO/DD.MM.RRRR/komórka-data/numer seryjny parsowane, nieczytelne zgłaszane", bad.length === 0, sample(bad.map(([v]) => String(v))));
  }
  // N7: przebieg na kopii / suchy nie nadpisuje raportu w repo.
  {
    const root = "/repo";
    const repoReport = "/repo/obiekty/RAPORT-import-2026-11.md";
    const copyDry = reportPathFor({ reportArg: null, dbPathEnv: "/tmp/x/kopia.db", apply: false, root, cwd: root });
    const copyApply = reportPathFor({ reportArg: null, dbPathEnv: "/tmp/x/kopia.db", apply: true, root, cwd: root });
    const prodDry = reportPathFor({ reportArg: null, dbPathEnv: undefined, apply: false, root, cwd: root });
    const prodApply = reportPathFor({ reportArg: null, dbPathEnv: undefined, apply: true, root, cwd: root });
    const flag = reportPathFor({ reportArg: "/tmp/r.md", dbPathEnv: "/tmp/x/kopia.db", apply: true, root, cwd: root });
    check(
      "N7: raport w repo tylko przy --apply na bazie domyślnej (kopia → obok kopii, --report → wskazana ścieżka)",
      copyDry !== repoReport && copyApply !== repoReport && copyApply.startsWith("/tmp/x/") && prodDry !== repoReport && prodApply === repoReport && flag === "/tmp/r.md",
      JSON.stringify({ copyDry, copyApply, prodDry, prodApply, flag })
    );
  }
}

// 14. Adres: numer budynku nie jest doklejany drugi raz (plik „wypolerowany” ma go już w „Ulicy”).
{
  const S = (street: string | null, houseNumber: string | null, address: string | null = null) => streetFrom({ street, houseNumber, address });
  const cases: Array<[string | null, string | null, string | null]> = [
    ["ul. Hoserów 15C", "15 C", "ul. Hoserów 15C"],
    ["ul. Relaksowa 10A", "10a", "ul. Relaksowa 10A"],
    ["ul. Pląsy 29 m. 6", "29 m 6", "ul. Pląsy 29 m. 6"],
    ["al. Wilanowska 366A m. 7", "366A m7", "al. Wilanowska 366A m. 7"],
    ["al. Niepodległości 19 lok. 13", "19 LOK 13", "al. Niepodległości 19 lok. 13"],
    ["ul. Bluszczańska 32-40", "32,34,36,38,40", "ul. Bluszczańska 32-40"],
    ["ul. Niska 1", "05-200", "ul. Niska 1"],
    ["ul. 3 Maja", "3", "ul. 3 Maja 3"],
    ["ul. 11 Listopada", "5A", "ul. 11 Listopada 5A"],
    ["Kluki", "88", "Kluki 88"],
    ["ul. Koniczynowa", null, "ul. Koniczynowa"],
  ];
  const bad = cases.filter(([st, nr, want]) => S(st, nr) !== want).map(([st, nr, want]) => `${st} + ${nr} → ${S(st, nr)} (oczekiwano ${want})`);
  check("adres: numer budynku z „Ulicy” nie jest dublowany (regresja „ul. Hoserów 15C 15 C”)", bad.length === 0, sample(bad));
}

// 15. Dane z CMA w kartotece (faza 2: objects.cma_* + object_cma_secure z pliku eksportu po ID obiektu).
const EXPORT_FILE = join(ROOT, "Obiekty - wypolerowane 2026-11-02.xlsx");
const hasCmaColumns = objects.length === 0 || "cmaExternalId" in objects[0];
const cmaSynced = hasCmaColumns && objects.some((o) => o.cmaImportHashes !== null);
if (!existsSync(EXPORT_FILE) || !cmaSynced) {
  console.log(`  —    dane CMA: pominięte (${!existsSync(EXPORT_FILE) ? "brak pliku eksportu" : "baza przed synchronizacją danych CMA"})`);
} else {
  const exportRows = readCmaExportRows(EXPORT_FILE);
  const { byId } = indexCmaExport(exportRows);
  const fp = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 16);
  const hashesOf = (raw: string | null) => (raw ? (JSON.parse(raw) as Record<string, string>) : {});
  const secureRows = db.select().from(schema.objectCmaSecure).all();
  const secureByObject = new Map(secureRows.map((r) => [r.objectId, r]));

  // a) cma_external_id unikalne
  const ids = objects.filter((o) => o.cmaExternalId !== null).map((o) => o.cmaExternalId as number);
  check(`cma_external_id unikalne (${ids.length} obiektów z ID)`, new Set(ids).size === ids.length, `duplikatów: ${ids.length - new Set(ids).size}`);

  // b) każdy obiekt zaimportowany z CMA (znacznik „ID CMA:” w notatce albo powiązanie w rejestrze) z wierszem w eksporcie ma to ID w kolumnie
  const imported = new Map<number, (typeof objects)[number]>();
  for (const [ext] of byId) {
    const o = objectByCmaNote.get(ext) ?? (moByExternal.get(ext)?.objectId ? objectById.get(moByExternal.get(ext)!.objectId!) : undefined);
    if (o) imported.set(ext, o);
  }
  const noId = [...imported].filter(([ext, o]) => o.cmaExternalId !== ext).map(([ext, o]) => `#${o.id} ${o.name}: ${o.cmaExternalId ?? "NULL"} ≠ ${ext}`);
  check(`obiekty z eksportu mają uzupełnione cma_external_id (${imported.size})`, noId.length === 0, sample(noId));

  // c) komplet pól jawnych: każda niepusta wartość eksportu jest w kartotece (równa albo zachowana ręczna zmiana z odciskiem importu)
  const withRow = objects.filter((o) => o.cmaExternalId !== null && byId.has(o.cmaExternalId));
  const missingPub: string[] = [];
  const missingSec: string[] = [];
  let manual = 0;
  for (const o of withRow) {
    const parsed = byId.get(o.cmaExternalId as number)!;
    const h = hashesOf(o.cmaImportHashes);
    for (const f of CMA_PUBLIC_TEXT_FIELDS) {
      const want = parsed.public[f];
      if (want === null) continue;
      const cur = o[f];
      if (cur === want) continue;
      if (cur !== null && h[f] === fp(want)) manual++;
      else missingPub.push(`#${o.id} ${f}`);
    }
    const sec = secureByObject.get(o.id);
    const want: Record<string, string | null> = { authorizedPersons: serializePersons(parsed.secure.authorizedPersons) };
    for (const f of CMA_SECURE_TEXT_FIELDS) want[f] = parsed.secure[f];
    const sh = hashesOf(sec?.importHashes ?? null);
    for (const [f, v] of Object.entries(want)) {
      if (v === null) continue;
      const cur = sec ? (sec as Record<string, unknown>)[f] : null;
      if (cur === v) continue;
      if (cur !== null && cur !== undefined && sh[f] === fp(v)) manual++;
      else missingSec.push(`#${o.id} secure.${f}`);
    }
  }
  check(`dane CMA: komplet pól jawnych po imporcie (${withRow.length} obiektów; ręcznie zmienionych pól ${manual})`, missingPub.length === 0, sample(missingPub));
  check(`dane CMA: komplet danych wrażliwych (${secureRows.length} rekordów object_cma_secure)`, missingSec.length === 0, sample(missingSec));

  // d) wartości wrażliwe NIGDY w notes / object_history / activity_log. Szukamy całych haseł (≥ 6 znaków)
  //    z cyfrą lub znakiem specjalnym i tokenów z cyframi (≥ 6 znaków) z „Dane dodatkowe 3–5” i „Urządzenia wraz z kartą SIM”.
  //    (Telefony osób upoważnionych w starszych notatkach to świadoma decyzja scripts/uzupelnij-kontakty.ts —
  //    notatki z eksportu 2026-11 pilnuje PHONE_RE w teście 12.)
  const secrets = new Set<string>();
  for (const parsed of byId.values()) {
    for (const p of parsed.secure.authorizedPersons)
      // Hasła-słowa („Warszawa”, nazwisko) występują w zwykłym tekście — szukamy tylko haseł z cyfrą/znakiem.
      // Hasło „123 456” (grupy cyfr) trafia w fragmenty telefonów z sekcji „Osoby upoważnione (CMA)” starszych notatek — pomijamy.
      for (const v of [p.password, p.duressPassword])
        if (v && v.trim().length >= 6 && /[^\p{L}\s]/u.test(v) && !/^\d+(\s\d+)+$/.test(v.trim())) secrets.add(v.trim());
    for (const f of ["extraData3", "extraData4", "extraData5", "devicesWithSim"] as const)
      for (const t of (parsed.secure[f] ?? "").split(/[\s,;]+/)) if (t.length >= 6 && /\d/.test(t) && !/@/.test(t)) secrets.add(t);
  }
  const notesAll = objects.map((o) => `#${o.id}\n${o.notes ?? ""}`).join("\n");
  const history = JSON.stringify(db.select().from(schema.objectHistory).all());
  const activity = JSON.stringify(db.select().from(schema.activityLog).all());
  const leaks = [...secrets].flatMap((t) => [
    ...(notesAll.includes(t) ? ["notes"] : []),
    ...(history.includes(t) ? ["object_history"] : []),
    ...(activity.includes(t) ? ["activity_log"] : []),
  ]);
  const leakObjects = objects.filter((o) => [...secrets].some((t) => (o.notes ?? "").includes(t))).map((o) => `#${o.id}`);
  check(
    `dane wrażliwe CMA nie wyciekają do notes/object_history/activity_log (${secrets.size} wartości)`,
    leaks.length === 0,
    `trafień: ${leaks.length} (${[...new Set(leaks)].join(", ")}; notatki obiektów: ${leakObjects.join(", ") || "—"}) — wartości celowo nie wypisane`
  );
  // e) adresy nie mają zdublowanego numeru (obiekty z eksportu)
  const rawById = new Map(exportRows.map((r) => [Number(r["ID obiektu"]), r]));
  const doubled = withRow.filter((o) => {
    const r = rawById.get(o.cmaExternalId as number);
    if (!r) return false;
    const mo = { street: (r["Ulica"] as string | null) ?? null, houseNumber: (r["Numer budynku"] as string | null) ?? null, address: (r["Adres"] as string | null) ?? null };
    const legacy = legacyStreetFrom(mo);
    return legacy !== null && legacy !== streetFrom(mo) && norm(o.address ?? "") === norm(legacy);
  });
  check("adresy obiektów z eksportu bez zdublowanego numeru budynku", doubled.length === 0, sample(doubled.map((o) => `#${o.id} ${o.address}`)));
}

console.log(`\nZaliczone: ${passed}, nieudane: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
