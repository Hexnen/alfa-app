/**
 * Import eksportu obiektów z CMA (Safestar) z 2026-11-02 do KARTOTEKI CRM (contractors + objects):
 *   npx tsx scripts/import-obiekty-2026-11.ts                    # suchy przebieg — raport, nic nie zapisuje
 *   npx tsx scripts/import-obiekty-2026-11.ts --apply            # zapis (przyrostowy, idempotentny)
 *   npx tsx scripts/import-obiekty-2026-11.ts --apply --close-periods
 *        # dodatkowo DOMYKA otwarte okresy usług (object_services.end_date) obiektów,
 *        # którym eksport podaje „Zakończenie monitorowania” — patrz niżej
 *   --file <ścieżka.xlsx>   inny plik eksportu (domyślnie „Obiekty - wypolerowane 2026-11-02.xlsx” w katalogu repo)
 *
 * Honoruje ALFA_DB_PATH (src/db/index.ts). Pierwsze przebiegi z --apply WYŁĄCZNIE na kopii bazy.
 * Opis decyzji i pułapek: docs/IMPORT-OBIEKTY-2026-11.md. Raport: obiekty/RAPORT-import-2026-11.md.
 *
 * CO ROBI.
 *  1. Wiersze, które mają decyzję we wrześniowych mapowaniach (cma-1..3.json, 415 pozycji) —
 *     tylko ODŚWIEŻA obiekt już istniejący w kartotece: adres, miasto, współrzędne, status,
 *     linie „Monitoring od/do” w notatce i nieznane (szacowane) daty startu okresów usług.
 *     Pole zmienia się tylko wtedy, gdy obecna wartość jest pusta albo RÓWNA temu, co wrześniowy
 *     import wyprowadził z rejestru CMA (`monitored_objects`) — czyli nikt jej ręcznie nie ruszał.
 *     Wartość różna od wrześniowej = edycja ręczna → nie nadpisujemy, idzie do raportu.
 *  2. Wiersze bez wrześniowej decyzji (202) — decyzje płatnika czyta z
 *     scripts/data/mapowanie-obiektow/2026-11-nowe.json. Obiekt powstaje tylko dla decyzji „nip”
 *     (pewne dopasowanie albo zatwierdzone przez użytkownika). „review” = do zatwierdzenia,
 *     „missing” = brak płatnika (do uzupełnienia), „test” = wiersz testowy (pomijany).
 *     Żeby zatwierdzić propozycję: w JSON zmień `decision` z „review” na „nip” (ew. popraw `nip`)
 *     i uruchom ponownie z --apply.
 *
 * CZEGO NIE ROBI. Nie dotyka `monitored_objects` (rejestr CMA ma własny import w module CMA).
 * Nowe obiekty rozpoznaje przy kolejnych przebiegach po linii „ID CMA: <id>” w notatce
 * (ta sama konwencja co import wrześniowy) — dlatego tej linii nie wolno z notatek usuwać.
 * Nie zmienia nazw, abonamentów, usług (flag) ani płatników obiektów już istniejących.
 *
 * DOMYKANIE OKRESÓW. Migracja 0084 celowo zostawiła wszystkie okresy otwarte („domknięcie to
 * osobna, świadoma decyzja”), więc dla ISTNIEJĄCYCH obiektów skrypt domyka okresy tylko z
 * flagą --close-periods. Nowe obiekty dostają koniec okresu z eksportu od razu (jak wrześniowy
 * import, który budował kartotekę od zera).
 *
 * BEZPIECZEŃSTWO. Do notatek nie trafiają kolumny z sekretami i identyfikatorami urządzeń
 * (osoby upoważnione + hasła + hasła przymusu, Urządzenia, Dane dodatkowe 3–5, Identyfikator 2/3).
 * Pola opisowe przechodzą przez `sanitize()` (kopia filtra z import-baza-obiektowa.ts, poszerzona
 * o kody dostępu/szyfry) — pole wyglądające na sekret wypada w całości.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import * as XLSX from "xlsx";
import { db, schema } from "../src/db/index.js";
import { splitAbonament } from "../src/lib/abonament-split.js";
import {
  legacyObjectType,
  readObjectServices,
  syncObjectServiceFlags,
  upsertServiceRowsFromFlags,
} from "../src/lib/object-services.js";
import { normalizeNIP, validateNIP } from "../src/utils/nip.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "scripts", "data");
const MAP = join(DATA, "mapowanie-obiektow");
const OUT_DIR = join(ROOT, "obiekty");
const PROPOSAL_PATH = join(MAP, "2026-11-nowe.json");
const REPORT_PATH = join(OUT_DIR, "RAPORT-import-2026-11.md");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const closePeriods = args.includes("--close-periods");
const fileArgIdx = args.indexOf("--file");
const XLSX_PATH = fileArgIdx >= 0 ? resolve(args[fileArgIdx + 1]) : join(ROOT, "Obiekty - wypolerowane 2026-11-02.xlsx");

const TODAY = new Date().toISOString().slice(0, 10);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EXPORT_NOTE = "Źródło: eksport CMA 2026-11-02";
const HOBUS_ACCOUNT = "Hobus sp. z o.o.";

// ---------------------------------------------------------------------------
// Typy wejść
// ---------------------------------------------------------------------------
interface CmaDecision {
  externalId: number;
  cmaName: string;
  decision: "nip" | "new" | "noNip" | "internal" | "empty";
  nip: string | null;
  contractorName: string | null;
}

type ProposalDecision = "nip" | "review" | "missing" | "test";
interface ProposalCandidate {
  nip: string;
  name: string;
  why: string;
}
interface Proposal {
  externalId: number;
  cmaName: string;
  account: string;
  address: string | null;
  groups: string | null;
  decision: ProposalDecision;
  nip: string | null;
  contractorName: string | null;
  confidence: "high" | "medium" | "low" | null;
  candidates?: ProposalCandidate[];
  note?: string;
}

interface VerifiedContractor {
  nip: string;
  name: string;
  nameFromFile?: string;
  address?: string;
  postalCode?: string;
  city?: string;
  email?: string;
  phone?: string;
  regon?: string;
  krs?: string;
  vatStatus?: string;
  vatCheckedAt?: string;
}

/** Wiersz eksportu — tylko kolumny, których skrypt w ogóle dotyka. Reszta (hasła, osoby, urządzenia jako tekst) nie jest czytana. */
interface ExportRow {
  externalId: number;
  account: string;
  name: string;
  identifier1: string | null;
  address: string | null;
  street: string | null;
  houseNumber: string | null;
  city: string | null;
  latitude: string | null;
  longitude: string | null;
  locationDescription: string | null;
  objectDescription: string | null;
  /** Lista urządzeń — używana WYŁĄCZNIE do wykrycia rodzaju usługi (sufiks @dahua/@sai…), nigdy do notatek. */
  devices: string | null;
  crews: string | null;
  groups: string | null;
  monitoringStart: string | null;
  monitoringEnd: string | null;
  extraData1: string | null;
  extraData2: string | null;
}

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

const warnings: string[] = [];
function warn(msg: string) {
  warnings.push(msg);
  console.warn(`  UWAGA: ${msg}`);
}

// ---------------------------------------------------------------------------
// Narzędzia tekstowe (konwencje z import-baza-obiektowa.ts)
// ---------------------------------------------------------------------------
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("pl-PL");
const cell = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\r\n?/g, "\n").trim();
  return s === "" ? null : s;
};

function titleCaseCity(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (v !== v.toLocaleUpperCase("pl-PL")) return v;
  return v
    .toLocaleLowerCase("pl-PL")
    .split(/(\s+|-)/)
    .map((part) => (/^[\s-]+$/.test(part) ? part : part.charAt(0).toLocaleUpperCase("pl-PL") + part.slice(1)))
    .join("");
}

/**
 * Filtr sekretów — kopia z import-baza-obiektowa.ts (tamten skrypt ma efekty uboczne przy imporcie,
 * więc nie da się z niego importować) POSZERZONA o kody dostępu, szyfry i „pass”: eksport z
 * listopada ma w opisach np. „kodem dostępowym”. Zwraca null, gdy pole wygląda na sekret.
 */
const SECRET_RE =
  /(has[łl]o|has[łl]a|hasel|login|użytkownik\s*:|uzytkownik\s*:|admin\s*[:/]|rtsp:|https?:\/\/|\bpassword\b|\bpass\b|\bpin\b|\bip\s*[:=]|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|\bkod(em|y|u)?\s*(dost[ęe]p|do\s|bram|alarm|wej[śs]|furt|domof|:|=|\d)|szyfr)/i;
function sanitize(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (SECRET_RE.test(v)) return null;
  return v;
}

function parseMoney(value: string | null | undefined): number | null {
  const raw = (value ?? "").toString().trim();
  if (!raw) return null;
  const cleaned = raw
    .replace(/\s| /g, "")
    .replace(/z[łl]|netto|pln|\/mies\.?|miesi[ąa]c/gi, "")
    .replace(/,/g, ".");
  const m = cleaned.match(/-?\d+(\.\d+)?/);
  if (!m) return null;
  const n = Number.parseFloat(m[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Współrzędna albo null — także gdy wypada poza Polskę (test kartoteki tego pilnuje). */
function parseCoord(value: string | null | undefined, kind: "lat" | "lon"): number | null {
  const n = Number.parseFloat((value ?? "").toString().replace(",", "."));
  if (!Number.isFinite(n) || n === 0) return null;
  if (kind === "lat" && (n < 47 || n > 56)) return null;
  if (kind === "lon" && (n < 13 || n > 25)) return null;
  return n;
}

/** Ulica z numerem — ta sama reguła, co `streetFrom` we wrześniowym imporcie. */
function streetFrom(mo: { address: string | null; street: string | null; houseNumber: string | null }): string | null {
  const street = (mo.street ?? "").trim();
  if (street) {
    const nr = (mo.houseNumber ?? "").trim();
    return nr ? `${street} ${nr}` : street;
  }
  const first = (mo.address ?? "").split(",")[0]?.trim() ?? "";
  if (!first) return null;
  if (/^\d{2}-\d{3}$/.test(first)) return null;
  return first;
}

const isoOrNull = (v: string | null | undefined) => {
  const s = (v ?? "").trim().slice(0, 10);
  return ISO_DATE_RE.test(s) ? s : null;
};

// Usługi — reguły z import-baza-obiektowa.ts (buildPlanFromCma) + centrale alarmowe (patrz docs).
const CAMERA_GROUP_RE = /(CMA|ZDW|Budowy|SAFETOWER|GLOK|WIEŻA|WIEZE|WIEŻE|AITower)/i;
const CAMERA_DEV_RE = /@(dahua|hikvision|vdev)\b/i;
const SSWIN_DEV_RE = /@(sai|ebs|stationary)\b/i;
/**
 * Centrale/komunikatory alarmowe, których wrześniowy rejestr prawie nie znał (konto Hobus:
 * Pulson, Visonic, Satel, Arimax, nadajniki SMS). Bez tego 174 obiekty Hobus — czysty monitoring
 * alarmowy — wpadłyby do kartoteki bez żadnej usługi. Stosowane TYLKO do nowych obiektów.
 */
const ALARM_PANEL_DEV_RE = /@(satel|pulson|visonic|arimax|sms|hobus)\b/i;

function deviceList(devices: string | null): string[] {
  return (devices ?? "")
    .split(/[,\n;]+/)
    .map((d) => d.trim())
    .filter(Boolean);
}

function servicesFor(row: ExportRow) {
  const devices = deviceList(row.devices);
  const groups = row.groups ?? "";
  const hasOfi = /OFI/i.test(groups) || (row.identifier1 ?? "").trim().toUpperCase() === "OFI";
  const hasCameras = CAMERA_GROUP_RE.test(groups) || devices.some((d) => CAMERA_DEV_RE.test(d));
  const hasSswin = devices.some((d) => SSWIN_DEV_RE.test(d) || ALARM_PANEL_DEV_RE.test(d));
  const cameras = devices.filter((d) => CAMERA_DEV_RE.test(d)).length;
  return { hasOfi, hasCameras, hasSswin, cameraCount: cameras > 0 ? cameras : null };
}

const exportStatus = (row: ExportRow): "active" | "inactive" => (isoOrNull(row.monitoringEnd) || (row.monitoringEnd ?? "").trim() ? "inactive" : "active");

// ---------------------------------------------------------------------------
// Wejścia
// ---------------------------------------------------------------------------
if (!existsSync(XLSX_PATH)) {
  console.error(`Brak pliku eksportu: ${XLSX_PATH}`);
  process.exit(1);
}
const wb = XLSX.read(readFileSync(XLSX_PATH), { type: "buffer" });
const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: false });
const REQUIRED = ["ID obiektu", "Konto", "Nazwa obiektu", "Ulica", "Miasto", "Grupy", "Zakończenie monitorowania"];
for (const col of REQUIRED) {
  if (rawRows.length > 0 && !(col in rawRows[0])) {
    console.error(`Eksport nie ma kolumny „${col}” — to nie ten format pliku.`);
    process.exit(1);
  }
}
const rows: ExportRow[] = rawRows.map((r) => ({
  externalId: Number(r["ID obiektu"]),
  account: cell(r["Konto"]) ?? "",
  name: cell(r["Nazwa obiektu"]) ?? cell(r["Nazwa obiektu z kategorią"]) ?? "",
  identifier1: cell(r["Identyfikator 1"]),
  address: cell(r["Adres"]),
  street: cell(r["Ulica"]),
  houseNumber: cell(r["Numer budynku"]),
  city: cell(r["Miasto"]),
  latitude: cell(r["Szerokość geograficzna"]),
  longitude: cell(r["Długość geograficzna"]),
  locationDescription: cell(r["Opis lokalizacji"]),
  objectDescription: cell(r["Opis obiektu"]),
  devices: cell(r["Urządzenia"]),
  crews: cell(r["Interwencje"]),
  groups: cell(r["Grupy"]),
  monitoringStart: cell(r["Rozpoczęcie monitorowania"]),
  monitoringEnd: cell(r["Zakończenie monitorowania"]),
  extraData1: cell(r["Dane dodatkowe 1"]),
  extraData2: cell(r["Dane dodatkowe 2"]),
}));
for (const r of rows) if (!Number.isInteger(r.externalId) || r.externalId <= 0) warn(`wiersz bez poprawnego „ID obiektu”: ${r.name}`);

const cmaDecisions: CmaDecision[] = [];
for (const n of [1, 2, 3]) {
  const part = readJson<CmaDecision[]>(join(MAP, `cma-${n}.json`));
  if (!part) warn(`brak mapowania cma-${n}.json`);
  else cmaDecisions.push(...part);
}
const cmaByExternal = new Map(cmaDecisions.map((d) => [d.externalId, d]));
const proposals = readJson<Proposal[]>(PROPOSAL_PATH) ?? [];
if (proposals.length === 0) warn(`brak ${PROPOSAL_PATH} — nowe obiekty trafią do „do uzupełnienia”`);
const proposalByExternal = new Map(proposals.map((p) => [p.externalId, p]));

const verified = readJson<VerifiedContractor[]>(join(DATA, "kontrahenci-zweryfikowani.json")) ?? [];
const supplements = readJson<Array<VerifiedContractor & { matchCma?: number[] }>>(join(DATA, "kontrahenci-uzupelnienie.json")) ?? [];
const knownByNip = new Map<string, VerifiedContractor>();
for (const c of [...verified, ...supplements]) {
  const nip = normalizeNIP(c.nip ?? "");
  if (validateNIP(nip) && !knownByNip.has(nip)) knownByNip.set(nip, { ...c, nip });
}

// ---------------------------------------------------------------------------
// Stan bazy
// ---------------------------------------------------------------------------
const monitored = db.select().from(schema.monitoredObjects).all();
const moByExternal = new Map(monitored.map((m) => [m.externalId, m]));
const objectRows = db.select().from(schema.objects).all();
const objectById = new Map(objectRows.map((o) => [o.id, o]));
const contractorRows = db.select().from(schema.contractors).all();
const contractorByNip = new Map(contractorRows.map((c) => [normalizeNIP(c.nip), c]));
const contractorById = new Map(contractorRows.map((c) => [c.id, c]));

/** „ID CMA: 123” w notatce — znacznik pochodzenia obiektu (wrzesień + ten import). */
const objectIdByCmaNote = new Map<number, number>();
for (const o of objectRows) {
  for (const m of (o.notes ?? "").matchAll(/(?:^|\n)ID CMA: (\d+)(?=\n|$)/g)) {
    const ext = Number(m[1]);
    if (!objectIdByCmaNote.has(ext)) objectIdByCmaNote.set(ext, o.id);
  }
}
const objectIdByPair = new Map(objectRows.map((o) => [`${o.contractorId}:${norm(o.name)}`, o.id]));

function findExistingObject(externalId: number): number | null {
  const mo = moByExternal.get(externalId);
  if (mo?.objectId && objectById.has(mo.objectId)) return mo.objectId;
  return objectIdByCmaNote.get(externalId) ?? null;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------
type Field = "address" | "city" | "latitude" | "longitude" | "status" | "notes";
interface FieldChange {
  field: Field | "service-start" | "service-end";
  from: string | number | null;
  to: string | number | null;
}
interface RefreshPlan {
  externalId: number;
  objectId: number;
  name: string;
  contractor: string;
  set: Partial<Record<Field, string | number | null>>;
  changes: FieldChange[];
  kept: Array<{ field: string; current: string | number | null; export: string | number | null; why: string }>;
  serviceStarts: Array<{ serviceId: number; service: string; from: string; to: string; wasEstimated: boolean }>;
  serviceEnds: Array<{ serviceId: number; service: string; to: string }>;
}
interface CreatePlan {
  row: ExportRow;
  proposal: Proposal;
  nip: string;
  contractorExists: boolean;
  contractorInactive: boolean;
  services: ReturnType<typeof servicesFor>;
  status: "active" | "inactive";
  address: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  monthlyValue: number | null;
  notes: string;
  serviceStart: string | null;
  serviceEnd: string | null;
  existingObjectId: number | null;
}

const refreshPlans: RefreshPlan[] = [];
const createPlans: CreatePlan[] = [];
const skippedTests: Array<{ row: ExportRow; why: string }> = [];
const toReview: Array<{ row: ExportRow; p: Proposal }> = [];
const toComplete: Array<{ row: ExportRow; why: string; p?: Proposal }> = [];
const mappedWithoutObject: Array<{ row: ExportRow; d: CmaDecision }> = [];
/** Nowe z decyzją „nip”, których obiekt powstał już we wcześniejszym przebiegu. */
const alreadyImported: Array<{ row: ExportRow; p: Proposal; nip: string }> = [];
let refreshUnchanged = 0;

const sameText = (a: string | null | undefined, b: string | null | undefined) => norm(a ?? "") === norm(b ?? "");
const sameNum = (a: number | null | undefined, b: number | null | undefined) =>
  (a ?? null) === null || (b ?? null) === null ? (a ?? null) === (b ?? null) : Math.abs((a as number) - (b as number)) < 1e-6;

function buildNotes(row: ExportRow): string {
  const notes: string[] = [];
  const category = sanitize(row.identifier1);
  if (category) notes.push(`Kategoria CMA: ${category}`);
  const extra2 = sanitize(row.extraData2);
  if (extra2) notes.push(`Dopłaty: ${extra2}`);
  const crew = sanitize(row.crews);
  if (crew) notes.push(`Patrol: ${crew}`);
  const start = isoOrNull(row.monitoringStart);
  const end = (row.monitoringEnd ?? "").trim();
  if (start) notes.push(`Monitoring od: ${start}`);
  if (end) notes.push(`Monitoring do: ${end.slice(0, 10)}`);
  const loc = sanitize(row.locationDescription);
  if (loc) notes.push(`Lokalizacja: ${loc.replace(/\n+/g, " ").slice(0, 300)}`);
  const desc = sanitize(row.objectDescription);
  if (desc) notes.push(`Opis: ${desc.replace(/\n+/g, " ").slice(0, 300)}`);
  notes.push(`Konto CMA: ${row.account}`);
  notes.push(`ID CMA: ${row.externalId}`);
  notes.push(EXPORT_NOTE);
  return notes.join("\n");
}

/** Podmienia/wstawia/usuwa linię „<prefix> <wartość>” w notatce — tylko gdy stara wartość jest tą z rejestru. */
function updateNoteLine(notes: string, prefix: string, oldVal: string | null, newVal: string | null): { notes: string; changed: boolean; manual: boolean } {
  const lines = notes.split("\n");
  const idx = lines.findIndex((l) => l.startsWith(prefix));
  const current = idx >= 0 ? lines[idx].slice(prefix.length).trim() : null;
  if ((current ?? null) === (newVal ?? null)) return { notes, changed: false, manual: false };
  if ((current ?? null) !== (oldVal ?? null)) return { notes, changed: false, manual: true };
  if (newVal === null) lines.splice(idx, 1);
  else if (idx >= 0) lines[idx] = `${prefix} ${newVal}`;
  else {
    // Nowa linia przed „Lokalizacja/Opis/ID CMA” — tam, gdzie stawia ją import.
    let at = lines.findIndex((l) => /^(Monitoring do:|Lokalizacja:|Opis:|Fakturowanie|ID CMA:)/.test(l));
    if (prefix === "Monitoring do:") {
      const od = lines.findIndex((l) => l.startsWith("Monitoring od:"));
      if (od >= 0) at = od + 1;
    }
    lines.splice(at >= 0 ? at : lines.length, 0, `${prefix} ${newVal}`);
  }
  return { notes: lines.join("\n"), changed: true, manual: false };
}

function planRefresh(row: ExportRow, objectId: number) {
  const obj = objectById.get(objectId)!;
  const mo = moByExternal.get(row.externalId);
  // Baza porównania = to, co wrześniowy import wyprowadził z rejestru CMA. Bez pozycji w rejestrze
  // (obiekt założony przez ten skrypt we wcześniejszym przebiegu) bazą jest sam eksport — wtedy
  // każda różnica to edycja ręczna.
  const oldAddress = mo ? streetFrom(mo) : streetFrom(row);
  const oldCity = mo ? titleCaseCity(mo.city) : titleCaseCity(row.city);
  const oldLat = mo ? parseCoord(mo.latitude, "lat") : parseCoord(row.latitude, "lat");
  const oldLon = mo ? parseCoord(mo.longitude, "lon") : parseCoord(row.longitude, "lon");
  const oldStart = mo ? isoOrNull(mo.monitoringStart) : isoOrNull(row.monitoringStart);
  const oldEndRaw = mo ? (mo.monitoringEnd ?? "").trim() : (row.monitoringEnd ?? "").trim();
  const oldEnd = oldEndRaw ? oldEndRaw.slice(0, 10) : null;
  const oldStatus: "active" | "inactive" = mo
    ? mo.objectStatus === "1" && !(oldEnd && oldEnd < TODAY)
      ? "active"
      : "inactive"
    : exportStatus(row);

  const newAddress = streetFrom(row);
  const newCity = titleCaseCity(row.city);
  const newLat = parseCoord(row.latitude, "lat");
  const newLon = parseCoord(row.longitude, "lon");
  const newStart = isoOrNull(row.monitoringStart);
  const newEndRaw = (row.monitoringEnd ?? "").trim();
  const newEnd = newEndRaw ? newEndRaw.slice(0, 10) : null;
  const newStatus = exportStatus(row);

  const plan: RefreshPlan = {
    externalId: row.externalId,
    objectId,
    name: obj.name,
    contractor: contractorById.get(obj.contractorId)?.name ?? "?",
    set: {},
    changes: [],
    kept: [],
    serviceStarts: [],
    serviceEnds: [],
  };

  const textField = (field: "address" | "city", current: string | null, oldV: string | null, newV: string | null) => {
    if (newV === null || sameText(current, newV)) return; // eksport bez wartości niczego nie kasuje
    if (current === null || sameText(current, oldV)) {
      plan.set[field] = newV;
      plan.changes.push({ field, from: current, to: newV });
    } else plan.kept.push({ field, current, export: newV, why: "wartość różna od wrześniowej (edycja ręczna)" });
  };
  textField("address", obj.address, oldAddress, newAddress);
  textField("city", obj.city, oldCity, newCity);

  // Współrzędne zmieniamy parą — pół pary z eksportu i pół z geokodera to punkt w polu.
  if (newLat !== null && newLon !== null && !(sameNum(obj.latitude, newLat) && sameNum(obj.longitude, newLon))) {
    const untouched =
      (obj.latitude === null && obj.longitude === null) || (sameNum(obj.latitude, oldLat) && sameNum(obj.longitude, oldLon));
    if (untouched) {
      plan.set.latitude = newLat;
      plan.set.longitude = newLon;
      plan.changes.push({ field: "latitude", from: obj.latitude, to: newLat });
      plan.changes.push({ field: "longitude", from: obj.longitude, to: newLon });
    } else
      plan.kept.push({
        field: "współrzędne",
        current: `${obj.latitude},${obj.longitude}`,
        export: `${newLat},${newLon}`,
        why: "różne od wrześniowych z rejestru (ręcznie albo geokoder)",
      });
  }

  if (obj.status !== newStatus) {
    if (obj.status !== oldStatus) {
      plan.kept.push({ field: "status", current: obj.status, export: newStatus, why: `status różny od wrześniowego (${oldStatus}) — edycja ręczna` });
    } else if (newStatus === "active" && !oldEnd) {
      // Eksport nie ma kolumny statusu — brak daty końca nie dowodzi, że obiekt wrócił.
      plan.kept.push({
        field: "status",
        current: obj.status,
        export: newStatus,
        why: "w rejestrze lipcowym obiekt nieaktywny bez daty końca; eksport nie ma kolumny statusu",
      });
    } else {
      plan.set.status = newStatus;
      plan.changes.push({ field: "status", from: obj.status, to: newStatus });
    }
  }

  // Linie „Monitoring od/do” w notatce (zapisane przez import wrześniowy).
  let notes = obj.notes ?? "";
  for (const [prefix, oldV, newV] of [
    ["Monitoring od:", oldStart, newStart],
    ["Monitoring do:", oldEnd, newEnd],
  ] as const) {
    const res = updateNoteLine(notes, prefix, oldV, newV);
    if (res.changed) {
      plan.changes.push({ field: "notes", from: `${prefix} ${oldV ?? "—"}`, to: `${prefix} ${newV ?? "—"}` });
      notes = res.notes;
    } else if (res.manual) plan.kept.push({ field: `notatka „${prefix}”`, current: "(inna wartość)", export: newV, why: "linia zmieniona ręcznie" });
  }
  if (notes !== (obj.notes ?? "")) plan.set.notes = notes;

  // Okresy usług: data startu szacowana (data importu) → prawdziwa z eksportu; start równy
  // wrześniowemu monitoring_start → nowy. Koniec — tylko z --close-periods.
  const services = readObjectServices(db, objectId);
  if (newStart) {
    for (const s of services) {
      if (s.startDate === newStart) continue;
      if (s.startEstimated || (oldStart && s.startDate === oldStart)) {
        if (s.endDate && newStart > s.endDate) continue; // start po końcu — nie psujemy okresu
        plan.serviceStarts.push({ serviceId: s.id, service: s.service, from: s.startDate, to: newStart, wasEstimated: s.startEstimated });
      }
    }
  }
  if (newEnd) {
    for (const s of services) {
      if (s.endDate !== null) continue;
      const start = plan.serviceStarts.find((x) => x.serviceId === s.id)?.to ?? s.startDate;
      if (newEnd < start) continue;
      plan.serviceEnds.push({ serviceId: s.id, service: s.service, to: newEnd });
    }
  }

  if (plan.changes.length === 0 && plan.serviceStarts.length === 0 && plan.serviceEnds.length === 0 && plan.kept.length === 0) {
    refreshUnchanged++;
    return;
  }
  refreshPlans.push(plan);
}

for (const row of rows) {
  const decision = cmaByExternal.get(row.externalId);
  if (decision) {
    if (decision.decision === "internal") {
      skippedTests.push({ row, why: "wrześniowa decyzja „internal” (obiekt wewnętrzny/testowy)" });
      continue;
    }
    const objectId = findExistingObject(row.externalId);
    if (objectId === null) {
      mappedWithoutObject.push({ row, d: decision });
      continue;
    }
    planRefresh(row, objectId);
    continue;
  }

  const p = proposalByExternal.get(row.externalId);
  if (!p) {
    toComplete.push({ row, why: "brak wpisu w 2026-11-nowe.json" });
    continue;
  }
  if (p.decision === "test") {
    skippedTests.push({ row, why: p.note ?? "wiersz testowy" });
    continue;
  }
  if (p.decision === "review") {
    toReview.push({ row, p });
    continue;
  }
  if (p.decision === "missing") {
    toComplete.push({ row, why: p.note ?? "brak płatnika", p });
    continue;
  }
  const nip = normalizeNIP(p.nip ?? "");
  if (!validateNIP(nip)) {
    toComplete.push({ row, why: `decyzja „nip”, ale NIP „${p.nip ?? ""}” nie przechodzi walidacji`, p });
    continue;
  }
  const existingContractor = contractorByNip.get(nip);
  if (!existingContractor && !knownByNip.has(nip)) {
    toComplete.push({ row, why: `NIP ${nip} spoza kartoteki i spoza kontrahenci-zweryfikowani/uzupełnienie — dopisz do kontrahenci-uzupelnienie.json`, p });
    continue;
  }

  const existingObjectId =
    findExistingObject(row.externalId) ??
    (existingContractor ? (objectIdByPair.get(`${existingContractor.id}:${norm(row.name)}`) ?? null) : null);
  if (existingObjectId !== null) {
    // Kolejny przebieg: obiekt już jest — traktujemy jak odświeżenie (bazą jest sam eksport).
    alreadyImported.push({ row, p, nip });
    planRefresh(row, existingObjectId);
    continue;
  }

  const start = isoOrNull(row.monitoringStart);
  const endRaw = (row.monitoringEnd ?? "").trim();
  const lat = parseCoord(row.latitude, "lat");
  const lon = parseCoord(row.longitude, "lon");
  if ((row.latitude || row.longitude) && (lat === null || lon === null)) warn(`CMA ${row.externalId} „${row.name}”: współrzędne ${row.latitude},${row.longitude} odrzucone (poza Polską/niepełne)`);
  createPlans.push({
    row,
    proposal: p,
    nip,
    contractorExists: !!existingContractor,
    contractorInactive: existingContractor ? !existingContractor.active : false,
    services: servicesFor(row),
    status: exportStatus(row),
    address: streetFrom(row),
    city: titleCaseCity(row.city),
    latitude: lat !== null && lon !== null ? lat : null,
    longitude: lat !== null && lon !== null ? lon : null,
    monthlyValue: parseMoney(row.extraData1),
    notes: buildNotes(row),
    serviceStart: start,
    serviceEnd: ISO_DATE_RE.test(endRaw.slice(0, 10)) ? endRaw.slice(0, 10) : null,
    existingObjectId: null,
  });
}

// Pozycje rejestru CMA, których nie ma w eksporcie (do wiadomości — nic z nimi nie robimy).
const exportIds = new Set(rows.map((r) => r.externalId));
const missingFromExport = monitored.filter((m) => !exportIds.has(m.externalId));

// ---------------------------------------------------------------------------
// Zapis
// ---------------------------------------------------------------------------
const stats = {
  contractorsCreated: 0,
  contractorsActivated: 0,
  objectsCreated: 0,
  servicesInserted: 0,
  objectsRefreshed: 0,
  fieldUpdates: 0,
  serviceStartsFixed: 0,
  servicePeriodsClosed: 0,
};

if (apply) {
  db.transaction((tx) => {
    const contractorIdByNip = new Map(tx.select().from(schema.contractors).all().map((c) => [normalizeNIP(c.nip), c]));

    for (const plan of createPlans) {
      let contractor = contractorIdByNip.get(plan.nip);
      if (!contractor) {
        const k = knownByNip.get(plan.nip)!;
        contractor = tx
          .insert(schema.contractors)
          .values({
            name: k.name,
            nip: plan.nip,
            address: (k.address ?? "").trim() || null,
            city: (k.city ?? "").trim() || null,
            postalCode: (k.postalCode ?? "").trim() || null,
            phone: (k.phone ?? "").trim() || null,
            email: (k.email ?? "").trim() || null,
            notes: `Źródło: kontrahenci-zweryfikowani.json (import obiektów CMA 2026-11)`,
            regon: (k.regon ?? "").trim() || null,
            krs: (k.krs ?? "").trim() || null,
            vatStatus: (k.vatStatus ?? "").trim() || null,
            vatCheckedAt: (k.vatCheckedAt ?? "").trim() || null,
            active: true,
          })
          .returning()
          .get();
        contractorIdByNip.set(plan.nip, contractor);
        stats.contractorsCreated++;
      } else if (!contractor.active) {
        // Archiwalny kontrahent dostaje obiekt → wraca do „Aktualnych” (konwencja: active = ma obiekt).
        tx.update(schema.contractors).set({ active: true }).where(eq(schema.contractors.id, contractor.id)).run();
        contractor = { ...contractor, active: true };
        contractorIdByNip.set(plan.nip, contractor);
        stats.contractorsActivated++;
      }

      const s = plan.services;
      const split = splitAbonament({
        monthlyValue: plan.monthlyValue,
        hasOfi: s.hasOfi,
        hasCameras: s.hasCameras,
        hasSswin: s.hasSswin,
        hasVideoreception: false,
        notes: plan.notes,
        priceFromCma: true,
      });
      const inserted = tx
        .insert(schema.objects)
        .values({
          contractorId: contractor.id,
          name: plan.row.name,
          address: plan.address,
          city: plan.city,
          type: legacyObjectType({ hasCameras: s.hasCameras, hasSswin: s.hasSswin, hasOfi: s.hasOfi, hasVideoreception: false }),
          hasSswin: s.hasSswin,
          hasCameras: s.hasCameras,
          cameraCount: s.cameraCount,
          hasOfi: s.hasOfi,
          hasVideoreception: false,
          installationType: "takeover",
          status: plan.status,
          department: "technical",
          monthlyZdw: split.monthlyZdw,
          monthlyOfi: split.monthlyOfi,
          notes: plan.notes,
          latitude: plan.latitude,
          longitude: plan.longitude,
          companyId: null,
        })
        .returning({ id: schema.objects.id })
        .get();
      plan.existingObjectId = inserted.id;
      stats.objectsCreated++;
      // Okresy usług — jak import wrześniowy: start z eksportu (albo dziś jako „szacowany”),
      // koniec z eksportu, bo obiekt powstaje od zera. Potem flagi z okresów (cache).
      stats.servicesInserted += upsertServiceRowsFromFlags(
        tx,
        inserted.id,
        { hasCameras: s.hasCameras, hasSswin: s.hasSswin, hasOfi: s.hasOfi, cameraCount: s.cameraCount },
        plan.serviceStart ?? TODAY,
        { endDate: plan.serviceEnd, startEstimated: !plan.serviceStart }
      );
      syncObjectServiceFlags(tx, inserted.id, TODAY);
    }

    for (const plan of refreshPlans) {
      let touched = false;
      if (Object.keys(plan.set).length > 0) {
        tx.update(schema.objects)
          .set({ ...plan.set, updatedAt: new Date().toISOString().replace("T", " ").slice(0, 19) } as Record<string, unknown>)
          .where(eq(schema.objects.id, plan.objectId))
          .run();
        stats.fieldUpdates += plan.changes.length;
        touched = true;
      }
      for (const s of plan.serviceStarts) {
        tx.update(schema.objectServices)
          .set({ startDate: s.to, startEstimated: false })
          .where(eq(schema.objectServices.id, s.serviceId))
          .run();
        stats.serviceStartsFixed++;
        touched = true;
      }
      if (closePeriods && plan.serviceEnds.length > 0) {
        for (const s of plan.serviceEnds) {
          tx.update(schema.objectServices).set({ endDate: s.to }).where(eq(schema.objectServices.id, s.serviceId)).run();
          stats.servicePeriodsClosed++;
        }
        syncObjectServiceFlags(tx, plan.objectId, TODAY);
        touched = true;
      }
      if (touched) stats.objectsRefreshed++;
    }
  });
}

// ---------------------------------------------------------------------------
// Raport
// ---------------------------------------------------------------------------
const esc = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v)).replace(/\|/g, "/").replace(/\n/g, " ");
const after = {
  contractors: db.select().from(schema.contractors).all().length,
  objects: db.select().from(schema.objects).all().length,
};
const createdHobus = createPlans.filter((p) => p.row.account === HOBUS_ACCOUNT);
const createdOther = createPlans.filter((p) => p.row.account !== HOBUS_ACCOUNT);
const withChanges = refreshPlans.filter((p) => p.changes.length > 0 || p.serviceStarts.length > 0);
const withKept = refreshPlans.filter((p) => p.kept.length > 0);
const withEnds = refreshPlans.filter((p) => p.serviceEnds.length > 0);
const changeCount = (f: string) => refreshPlans.reduce((n, p) => n + p.changes.filter((c) => c.field === f).length, 0);

const md: string[] = [];
md.push(`# Import obiektów z eksportu CMA 2026-11-02 — raport ${TODAY}`);
md.push("");
md.push(
  `Tryb: **${apply ? "ZAPIS (--apply)" : "suchy przebieg — nic nie zapisano"}${closePeriods ? " + domykanie okresów (--close-periods)" : ""}**  `
);
md.push(`Baza: \`${process.env.ALFA_DB_PATH ?? "./data/alfa.db"}\` · plik: \`${XLSX_PATH.replace(ROOT + "/", "")}\` (${rows.length} wierszy)`);
md.push("");
md.push("## Podsumowanie");
md.push("");
md.push("| Pozycja | Liczba |");
md.push("| --- | --- |");
md.push(`| Wiersze eksportu | ${rows.length} |`);
md.push(`| — z wrześniową decyzją (cma-1..3.json) | ${rows.filter((r) => cmaByExternal.has(r.externalId)).length} |`);
md.push(`| — nowe (bez decyzji) | ${rows.filter((r) => !cmaByExternal.has(r.externalId)).length} |`);
md.push(`| Obiekty ${apply ? "utworzone" : "do utworzenia"} w tym przebiegu | **${createPlans.length}** (Hobus ${createdHobus.length}, ALFA Group ${createdOther.length}) |`);
md.push(`| Nowe obiekty utworzone we wcześniejszym przebiegu | ${alreadyImported.length} |`);
md.push(`| — w tym nieaktywne (wygaszone w eksporcie) | ${createPlans.filter((p) => p.status === "inactive").length} |`);
md.push(`| Obiekty ${apply ? "odświeżone" : "do odświeżenia"} (adres/współrzędne/status/daty) | **${withChanges.length}** |`);
md.push(`| — zmiany: adres ${changeCount("address")}, miasto ${changeCount("city")}, współrzędne ${changeCount("latitude")}, status ${changeCount("status")}, linie notatki ${changeCount("notes")}, start okresu usług ${refreshPlans.reduce((n, p) => n + p.serviceStarts.length, 0)} | |`);
md.push(`| Obiekty bez zmian | ${refreshUnchanged} |`);
md.push(`| Pola NIE nadpisane (edycja ręczna / niepewne) | ${withKept.reduce((n, p) => n + p.kept.length, 0)} w ${withKept.length} obiektach |`);
md.push(
  `| Otwarte okresy usług z datą końca w eksporcie | ${withEnds.reduce((n, p) => n + p.serviceEnds.length, 0)} okresów w ${withEnds.length} obiektach — ${closePeriods ? "domknięte" : "NIE domknięte (wymaga --close-periods)"} |`
);
md.push(`| Do zatwierdzenia (niska/średnia pewność płatnika) | **${toReview.length}** |`);
md.push(`| Do uzupełnienia (brak płatnika / NIP-u) | **${toComplete.length}** |`);
md.push(`| Wrześniowe pozycje bez obiektu w kartotece (bez zmian) | ${mappedWithoutObject.length} |`);
md.push(`| Pominięte: testowe / wewnętrzne | ${skippedTests.length} |`);
md.push(`| Pozycje rejestru CMA spoza eksportu | ${missingFromExport.length} |`);
md.push(`| Kontrahenci utworzeni / przywróceni do aktywnych | ${stats.contractorsCreated} / ${apply ? stats.contractorsActivated : createPlans.filter((p) => p.contractorInactive).length} |`);
md.push(`| Stan po przebiegu: kontrahentów / obiektów | ${after.contractors} / ${after.objects} |`);
md.push("");

md.push(`## Dopasowania płatników nowych obiektów`);
md.push("");
const certain = [
  ...createPlans.map((c) => ({ row: c.row, p: c.proposal, nip: c.nip })),
  ...alreadyImported,
];
const certainHobus = certain.filter((c) => c.row.account === HOBUS_ACCOUNT);
md.push(`### Pewne — ${certain.length} (importowane; w tym ${alreadyImported.length} już w kartotece)`);
md.push("");
md.push(`- **Hobus sp. z o.o. — ${certainHobus.length} obiektów** → HOBUS SPÓŁKA Z O.O., NIP 5213462106 (jest w KONTRAHENCI i w kartotece; MF: czynny VAT, sprawdzone 2026-09-07).`);
const byPayer = new Map<string, Array<{ row: ExportRow; p: Proposal; nip: string }>>();
for (const c of certain.filter((c) => c.row.account !== HOBUS_ACCOUNT)) byPayer.set(c.nip, [...(byPayer.get(c.nip) ?? []), c]);
for (const [nip, list] of byPayer) {
  md.push(`- **${esc(list[0].p.contractorName)}** (NIP ${nip}): ${list.map((c) => `${esc(c.row.name)} [${c.row.externalId}]`).join(", ")} — ${esc(list[0].p.note)}`);
}
md.push("");
md.push(`### Niepewne — ${toReview.length} (NIE importowane, do zatwierdzenia)`);
md.push("");
md.push("Zatwierdzenie: w `scripts/data/mapowanie-obiektow/2026-11-nowe.json` zmień `decision` z `review` na `nip` (i ewentualnie `nip`/`contractorName` na właściwego kandydata), potem `--apply`.");
md.push("");
md.push("| ID CMA | Obiekt | Adres | Propozycja | Pewność | Kandydaci | Uwagi |");
md.push("| --- | --- | --- | --- | --- | --- | --- |");
for (const { row, p } of toReview)
  md.push(
    `| ${row.externalId} | ${esc(row.name)} | ${esc(row.address)} | ${esc(p.contractorName)} (${esc(p.nip)}) | ${esc(p.confidence)} | ${esc((p.candidates ?? []).map((c) => `${c.name} ${c.nip}: ${c.why}`).join("; "))} | ${esc(p.note)} |`
  );
md.push("");
md.push(`### Do uzupełnienia — ${toComplete.length} (brak płatnika z NIP-em, obiekt nie powstaje)`);
md.push("");
md.push("Uzupełnienie: wpisz NIP w `2026-11-nowe.json` (`decision: \"nip\"`, `nip`); gdy NIP-u nie ma w kartotece ani w `kontrahenci-zweryfikowani.json`, dopisz go też do `scripts/data/kontrahenci-uzupelnienie.json`.");
md.push("");
md.push("| ID CMA | Obiekt | Adres | Grupy | Status | Dlaczego |");
md.push("| --- | --- | --- | --- | --- | --- |");
for (const { row, why } of toComplete) md.push(`| ${row.externalId} | ${esc(row.name)} | ${esc(row.address)} | ${esc(row.groups)} | ${exportStatus(row)} | ${esc(why)} |`);
md.push("");

md.push(`## Pominięte wiersze testowe / wewnętrzne (${skippedTests.length})`);
md.push("");
for (const { row, why } of skippedTests) md.push(`- ${row.externalId} ${esc(row.name)} — ${esc(why)}`);
md.push("");

md.push(`## Odświeżenie istniejących obiektów — zmiany (${withChanges.length})`);
md.push("");
md.push("| ID CMA | Obiekt | Kontrahent | Zmiany |");
md.push("| --- | --- | --- | --- |");
for (const p of withChanges) {
  const parts = p.changes
    .filter((c) => c.field !== "longitude")
    .map((c) =>
      c.field === "latitude"
        ? `współrzędne: ${esc(objectById.get(p.objectId)?.latitude)},${esc(objectById.get(p.objectId)?.longitude)} → ${esc(p.set.latitude)},${esc(p.set.longitude)}`
        : c.field === "notes"
          ? `notatka: „${esc(c.from)}” → „${esc(c.to)}”`
          : `${c.field}: ${esc(c.from)} → ${esc(c.to)}`
    );
  for (const s of p.serviceStarts) parts.push(`start ${s.service}: ${s.from}${s.wasEstimated ? " (szac.)" : ""} → ${s.to}`);
  md.push(`| ${p.externalId} | ${esc(p.name)} | ${esc(p.contractor)} | ${parts.join("; ")} |`);
}
md.push("");
md.push(`## Pola NIE nadpisane — do przejrzenia (${withKept.length} obiektów)`);
md.push("");
md.push("| ID CMA | Obiekt | Pole | W kartotece | W eksporcie | Powód |");
md.push("| --- | --- | --- | --- | --- | --- |");
for (const p of withKept) for (const k of p.kept) md.push(`| ${p.externalId} | ${esc(p.name)} | ${esc(k.field)} | ${esc(k.current)} | ${esc(k.export)} | ${esc(k.why)} |`);
md.push("");
md.push(`## Okresy usług do domknięcia (${withEnds.length} obiektów) — ${closePeriods ? "domknięte" : "czekają na decyzję (--close-periods)"}`);
md.push("");
md.push(
  "Eksport podaje datę zakończenia monitorowania, a okresy w `object_services` są otwarte (migracja 0084 celowo ich nie domykała). " +
    "Domknięcie wyłącza obiekt z flag usług, podziału kosztu CMA i filtrów „aktywne usługi” w Analityce."
);
md.push("");
for (const p of withEnds) md.push(`- ${p.externalId} ${esc(p.name)} — ${p.serviceEnds.map((s) => `${s.service} do ${s.to}`).join(", ")}`);
md.push("");
md.push(`## Wrześniowe pozycje bez obiektu w kartotece (${mappedWithoutObject.length}) — bez zmian`);
md.push("");
md.push("Decyzje „new”/„noNip”/brak NIP-u z września — nadal w `obiekty/RAPORT-do-uzupelnienia.md`; ten import ich nie tworzy.");
md.push("");
for (const { row, d } of mappedWithoutObject) md.push(`- ${row.externalId} ${esc(row.name)} — decyzja „${d.decision}”${d.contractorName ? `, ${esc(d.contractorName)}` : ""}`);
md.push("");
if (missingFromExport.length > 0) {
  md.push(`## Pozycje rejestru CMA (monitored_objects) nieobecne w eksporcie (${missingFromExport.length})`);
  md.push("");
  for (const m of missingFromExport) md.push(`- ${m.externalId} ${esc(m.name)}${m.objectId ? ` (obiekt #${m.objectId})` : ""}`);
  md.push("");
}
if (warnings.length > 0) {
  md.push(`## Ostrzeżenia (${warnings.length})`);
  md.push("");
  for (const w of [...new Set(warnings)]) md.push(`- ${w}`);
  md.push("");
}

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(REPORT_PATH, md.join("\n") + "\n", "utf8");

console.log(`\nTryb: ${apply ? "ZAPIS" : "suchy przebieg"}${closePeriods ? " + --close-periods" : ""}`);
console.log(
  `Nowe: ${createPlans.length} (już w kartotece ${alreadyImported.length}; Hobus ${createdHobus.length}, inne ${createdOther.length}); do zatwierdzenia ${toReview.length}; do uzupełnienia ${toComplete.length}; testowe/wewnętrzne ${skippedTests.length}`
);
console.log(
  `Odświeżenie: ze zmianami ${withChanges.length}, bez zmian ${refreshUnchanged}, z polami nienadpisanymi ${withKept.length}; okresy do domknięcia ${withEnds.length}; wrześniowe bez obiektu ${mappedWithoutObject.length}`
);
if (apply) console.log("Zapisano:", stats);
console.log(`Kontrahentów ${after.contractors}, obiektów ${after.objects}`);
console.log(`Raport: ${REPORT_PATH.replace(ROOT + "/", "")}`);
if (!apply) console.log("Suchy przebieg — w bazie nic nie zmieniono. Zapis: --apply (najpierw na kopii, ALFA_DB_PATH).");
