/**
 * Import eksportu obiektów z CMA (Safestar) z 2026-11-02 do KARTOTEKI CRM (contractors + objects):
 *   npx tsx scripts/import-obiekty-2026-11.ts                    # suchy przebieg — raport, nic nie zapisuje
 *   npx tsx scripts/import-obiekty-2026-11.ts --apply            # zapis (przyrostowy, idempotentny)
 *   npx tsx scripts/import-obiekty-2026-11.ts --apply --close-periods
 *        # dodatkowo DOMYKA otwarte okresy usług (object_services.end_date) obiektów,
 *        # którym eksport podaje „Zakończenie monitorowania” — patrz niżej
 *   --file <ścieżka.xlsx>   inny plik eksportu (domyślnie „Obiekty - wypolerowane 2026-11-02.xlsx” w katalogu repo)
 *   --report <ścieżka.md>   gdzie zapisać raport (domyślnie patrz `reportPathFor`)
 *
 * Honoruje ALFA_DB_PATH (src/db/index.ts). Pierwsze przebiegi z --apply WYŁĄCZNIE na kopii bazy.
 * Opis decyzji i pułapek: docs/IMPORT-OBIEKTY-2026-11.md. Raport „produkcyjny”
 * obiekty/RAPORT-import-2026-11.md powstaje TYLKO przy --apply na bazie domyślnej; przebieg na
 * kopii pisze raport obok kopii, suchy przebieg na bazie domyślnej — do RAPORT-import-2026-11-suchy.md.
 *
 * CO ROBI.
 *  1. Wiersze, które mają decyzję we wrześniowych mapowaniach (cma-1..3.json, 415 pozycji) —
 *     tylko ODŚWIEŻA obiekt już istniejący w kartotece: adres, miasto, współrzędne, status,
 *     linie „Monitoring od/do” w notatce i daty startu okresów usług (patrz `planServicePeriods`).
 *     Pole zmienia się tylko wtedy, gdy obecna wartość jest pusta albo RÓWNA temu, co wrześniowy
 *     import wyprowadził z rejestru CMA (`monitored_objects`) — czyli nikt jej ręcznie nie ruszał.
 *     Wartość różna od wrześniowej = edycja ręczna → nie nadpisujemy, idzie do raportu.
 *  2. Wiersze bez wrześniowej decyzji (202) — decyzje płatnika czyta z
 *     scripts/data/mapowanie-obiektow/2026-11-nowe.json. Obiekt powstaje tylko dla decyzji „nip”
 *     (pewne dopasowanie albo zatwierdzone przez użytkownika). „review” = do zatwierdzenia,
 *     „missing” = brak płatnika (do uzupełnienia), „test” = wiersz testowy (pomijany),
 *     „linked” = obiekt JUŻ jest w kartotece (decyzja użytkownika: ten sam obiekt pod inną nazwą/
 *     adresem) — nigdy nie tworzy nowego; odświeża obiekt wskazany powiązaniem w rejestrze CMA
 *     (`monitored_objects.object_id`) lub `cma_external_id`, a bez powiązania trafia do
 *     „Do uzupełnienia” z prośbą o powiązanie w module CMA. `nip` = płatnik istniejącego obiektu
 *     (tylko informacyjnie — płatnika obiektu import nie zmienia).
 *     Żeby zatwierdzić propozycję: w JSON zmień `decision` z „review” na „nip” (ew. popraw `nip`)
 *     i uruchom ponownie z --apply.
 *
 *  3. DANE Z CMA (faza 2, docs/OBIEKT-DANE-CMA.md): każdy nowy i odświeżany obiekt dostaje komplet
 *     kolumn `objects.cma_*` i rekord `object_cma_secure` (`upsertObjectCmaData`, overwrite: false —
 *     ręczne zmiany zostają). Raport/konsola podają wyłącznie NAZWY pól i liczby.
 *
 * CZEGO NIE ROBI. Nie dotyka `monitored_objects` (rejestr CMA ma własny import w module CMA).
 * Obiekty rozpoznaje przy kolejnych przebiegach po `objects.cma_external_id`, potem po linii
 * „ID CMA: <id>” w notatce (konwencja importu wrześniowego) — tej linii nadal nie usuwamy.
 * Nie zmienia nazw, abonamentów, usług (flag) ani płatników obiektów już istniejących.
 * NIGDY nie przesuwa w przód prawdziwej (nieszacowanej) daty startu okresu — późniejszy start
 * w eksporcie to wznowienie albo przestawienie wieży, nie poprawka daty (bughunt 2026-11 B, W1).
 *
 * DOMYKANIE OKRESÓW. Migracja 0084 celowo zostawiła wszystkie okresy otwarte („domknięcie to
 * osobna, świadoma decyzja”), więc dla ISTNIEJĄCYCH obiektów skrypt domyka okresy tylko z
 * flagą --close-periods — i nigdy obiektowi, który mimo minionej daty końca ma status
 * aktywny (ręczna decyzja). Nowe obiekty dostają koniec okresu z eksportu od razu.
 *
 * BEZPIECZEŃSTWO. Do notatek nie trafiają kolumny z sekretami i identyfikatorami urządzeń
 * (osoby upoważnione + hasła + hasła przymusu, Urządzenia, Dane dodatkowe 3–5, Identyfikator 2/3).
 * Pola opisowe przechodzą przez `sanitize()` (kopia filtra z import-baza-obiektowa.ts, poszerzona
 * o kody dostępu/szyfry/PIN-y i numery telefonów) — pole wyglądające na sekret albo zawierające
 * numer telefonu (dane osobowe) wypada w całości.
 *
 * Moduł eksportuje czyste funkcje (sanitize, servicesFor, planServicePeriods…) dla
 * scripts/test-baza-obiektowa.ts; właściwy import rusza tylko przy uruchomieniu wprost.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, isNotNull } from "drizzle-orm";
import * as XLSX from "xlsx";
import { db, schema } from "../src/db/index.js";
import { splitAbonament } from "../src/lib/abonament-split.js";
import type { DbOrTx } from "../src/lib/activity-log.js";
import { parseExportRow, upsertObjectCmaData, type ParsedCmaRow, type UpsertCmaResult } from "../src/lib/object-cma-data.js";
import {
  legacyObjectType,
  readObjectServices,
  syncObjectServiceFlags,
  upsertServiceRowsFromFlags,
} from "../src/lib/object-services.js";
import { zonedToday } from "../src/lib/tz.js";
import { normalizeNIP, validateNIP } from "../src/utils/nip.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "scripts", "data");
const MAP = join(DATA, "mapowanie-obiektow");
const OUT_DIR = join(ROOT, "obiekty");
const PROPOSAL_PATH = join(MAP, "2026-11-nowe.json");
const REPORT_NAME = "RAPORT-import-2026-11.md";
/** Domyślna (produkcyjna) baza — ta sama wartość co w src/db/index.ts. */
const DEFAULT_DB = "./data/alfa.db";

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

type ProposalDecision = "nip" | "review" | "missing" | "test" | "linked";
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
export interface ExportRow {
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
  /** RRRR-MM-DD albo null (pusta albo nieczytelna — nieczytelna ma ostrzeżenie). */
  monitoringStart: string | null;
  monitoringEnd: string | null;
  /** Niepusta, ale nieczytelna data startu/końca — nie kasujemy przez nią linii notatki; status przy końcu jest nieznany. */
  monitoringStartUnreadable: boolean;
  monitoringEndUnreadable: boolean;
  /** „Data dodania” (RRRR-MM-DD) — tylko jako przybliżenie startu, gdy eksport go nie podaje. */
  addedAt: string | null;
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
// Czyste narzędzia (eksportowane dla testu kartoteki)
// ---------------------------------------------------------------------------
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("pl-PL");
const cell = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\r\n?/g, "\n").trim();
  return s === "" ? null : s;
};

/** „Dziś” w strefie Europe/Warsaw (nie UTC — przebieg tuż po północy liczyłby wczorajszą datę). */
export function localDate(now = new Date()): string {
  return zonedToday(now);
}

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

const PL = "ąćęłńóśźżĄĆĘŁŃÓŚŹŻ";
const W = `[\\w${PL}]*`;
/**
 * Filtr sekretów — kopia z import-baza-obiektowa.ts (tamten skrypt ma efekty uboczne przy imporcie,
 * więc nie da się z niego importować) POSZERZONA o kody dostępu, szyfry, PIN-y, kłódki i „kod + cyfry”
 * w dowolnym szyku (bughunt 2026-11 B, N3). Zwraca null, gdy pole wygląda na sekret.
 */
export const SECRET_RE = new RegExp(
  [
    String.raw`has[łl]o|has[łl]a|hasel|login|użytkownik\s*:|uzytkownik\s*:|admin\s*[:/]|rtsp:|https?:\/\/|\bpassword\b|\bpass\b`,
    String.raw`\bip\s*[:=]|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|szyfr`,
    String.raw`\bkod(em|y|u)?\s*(dost[ęe]p|do\s|bram|alarm|wej[śs]|furt|domof|:|=|\d)`,
    // „kod klatki 4321”, „Kod drzwi 4455”, „kod otwierający bramę: 99” — kod + cyfry w obrębie zdania (bez „kod pocztowy”).
    String.raw`\bkod(?!\s*poczt)${W}[^.\n]{0,30}?\d{2,}`,
    String.raw`k[łl][óo]dk${W}\s*[:\-=]?\s*\d`,
    String.raw`\bpin(em|u|y|ie)?\b`,
    // „1234#”, „Brama: 1234*”, „Domofon 12*3456”
    String.raw`\d{3,}\s*[#*]|[#*]\s*\d{3,}`,
    // „Alarm 4321 uzbrojenie”, „furtka 5678”, „Kłódka: 1234” — słowo-klucz i zaraz po nim ≥4 cyfry
    String.raw`\b(alarm|uzbr|rozbr|bram|furt|domof|drzwi|klat|sejf|szlaban|wej[śs]|centra)${W}\s*[:\-=]?\s*\d{4,}`,
  ].join("|"),
  "i"
);
/** Numer telefonu (komórka 3-3-3, stacjonarny 2-3-2-2, opcjonalnie +48) — dane osobowe, nie do notatek (N1). */
export const PHONE_RE = /(?:\+48[\s-]?)?(?<![\d.,])\d{3}[\s-]?\d{3}[\s-]?\d{3}(?![\d.,]?\d)|(?<![\d.,])\(?\d{2}\)?[\s-]\d{3}[\s-]\d{2}[\s-]\d{2}(?!\d)/;
export function sanitize(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (SECRET_RE.test(v)) return null;
  if (PHONE_RE.test(v)) return null;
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

/**
 * Czy „Ulica” już kończy się numerem budynku z kolumny „Numer budynku”. Plik „wypolerowany”
 * ma numer (i lokal) w samej ulicy („ul. Hoserów 15C” + „15 C”, „ul. Pląsy 29 m. 6” + „29 m 6”,
 * „ul. Bluszczańska 32-40” + „32,34,36,38,40”) — doklejenie dawało „ul. Hoserów 15C 15 C”.
 * Sprawdzamy KOŃCÓWKĘ ulicy: „ul. 3 Maja” + „3” to nadal „ul. 3 Maja 3”.
 */
export function streetHasHouseNumber(street: string, houseNumber: string): boolean {
  const digits = /^\d+/.exec(houseNumber.trim())?.[0];
  if (!digits) return false;
  return new RegExp(String.raw`\s${digits}\s*[a-z${PL}]?(?:\s*(?:m\.?|lok\.?|/|-|,)\s*\d.*)?$`, "i").test(street);
}

/**
 * Ulica z numerem (eksport CMA / rejestr `monitored_objects`). Numer budynku doklejany tylko,
 * gdy ulica go jeszcze nie zawiera; „Numer budynku” w formie kodu pocztowego (CMA 369241:
 * „05-200”) jest pomijany. Używane także przez scripts/import-baza-obiektowa.ts.
 */
export function streetFrom(mo: { address: string | null; street: string | null; houseNumber: string | null }): string | null {
  const street = (mo.street ?? "").trim();
  if (street) {
    const nr = (mo.houseNumber ?? "").trim();
    if (!nr || /^\d{2}-\d{3}$/.test(nr) || streetHasHouseNumber(street, nr)) return street;
    return `${street} ${nr}`;
  }
  const first = (mo.address ?? "").split(",")[0]?.trim() ?? "";
  if (!first) return null;
  if (/^\d{2}-\d{3}$/.test(first)) return null;
  return first;
}

/**
 * Adres w postaci, którą zapisywały przebiegi sprzed poprawki (ulica + numer zawsze doklejony).
 * Odświeżenie traktuje go jak wartość z importu (nie edycję ręczną), więc kolejny przebieg
 * naprawia zdublowane numery w obiektach założonych starym skryptem.
 */
export function legacyStreetFrom(mo: { address: string | null; street: string | null; houseNumber: string | null }): string | null {
  const street = (mo.street ?? "").trim();
  if (!street) return null;
  const nr = (mo.houseNumber ?? "").trim();
  return nr ? `${street} ${nr}` : street;
}

// ---------------------------------------------------------------------------
// Dane z CMA w kartotece (objects.cma_* + object_cma_secure) — wspólne dla obu importerów
// ---------------------------------------------------------------------------

/** Wiersze eksportu w formie dla `parseExportRow` (komórki surowe, daty jako Date). */
export function readCmaExportRows(path: string): Record<string, unknown>[] {
  const wb = XLSX.read(readFileSync(path), { type: "buffer", cellDates: true });
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
}

/**
 * Wiersze eksportu → dane CMA po „ID obiektu”. ID powtórzone w pliku wypada w całości (nie zgadujemy,
 * który wiersz jest właściwy). Ostrzeżenia parsera zawierają tylko nazwę kolumny i powód — bez wartości.
 */
export function indexCmaExport(rows: Record<string, unknown>[]): { byId: Map<number, ParsedCmaRow>; duplicateIds: number[]; warnings: string[] } {
  const byId = new Map<number, ParsedCmaRow>();
  const dup = new Set<number>();
  const warnings: string[] = [];
  for (const row of rows) {
    const parsed = parseExportRow(row);
    if (parsed.externalId === null) continue;
    for (const w of parsed.warnings) warnings.push(`CMA ${parsed.externalId}: ${w}`);
    if (byId.has(parsed.externalId)) dup.add(parsed.externalId);
    byId.set(parsed.externalId, parsed);
  }
  for (const id of dup) byId.delete(id);
  return { byId, duplicateIds: [...dup], warnings };
}

export interface CmaSyncStats {
  /** Obiekty, dla których wywołano zapis danych CMA. */
  objects: number;
  /** Obiekty, w których cokolwiek się zmieniło. */
  changed: number;
  /** Pole → liczba obiektów (same NAZWY pól, nigdy wartości). */
  filled: Record<string, number>;
  refreshed: Record<string, number>;
  kept: Array<{ externalId: number; objectId: number; field: string; reason: string }>;
}
export const newCmaSyncStats = (): CmaSyncStats => ({ objects: 0, changed: 0, filled: {}, refreshed: {}, kept: [] });

/** Zapis danych CMA przy obiekcie (`overwrite: false` — ręczne zmiany zostają) + zliczenie do raportu. */
export function syncObjectCma(tx: DbOrTx, objectId: number, parsed: ParsedCmaRow, stats: CmaSyncStats): UpsertCmaResult {
  const res = upsertObjectCmaData(tx, objectId, parsed, { overwrite: false });
  stats.objects++;
  if (res.changed || res.filled.includes("cmaExternalId") || res.refreshed.includes("cmaExternalId")) stats.changed++;
  for (const f of res.filled) stats.filled[f] = (stats.filled[f] ?? 0) + 1;
  for (const f of res.refreshed) stats.refreshed[f] = (stats.refreshed[f] ?? 0) + 1;
  for (const k of res.kept) stats.kept.push({ externalId: parsed.externalId ?? 0, objectId, field: k.field, reason: k.reason });
  return res;
}

const ROLLBACK = Symbol("dry-run rollback");
/** Suchy przebieg: wykonuje zapis w transakcji i ją wycofuje — liczby w raporcie są te same, co przy --apply. */
export function simulateInTransaction(fn: (tx: DbOrTx) => void): void {
  try {
    db.transaction((tx) => {
      fn(tx);
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
}

/** Sekcja raportu o danych CMA — wyłącznie nazwy pól i liczby, nigdy wartości (dane wrażliwe!). */
export function cmaSyncReport(stats: CmaSyncStats, opts: { apply: boolean; secureRows: number; withId: number; objectsTotal: number; duplicateIds: number[]; missingFile?: string | null }): string[] {
  const md: string[] = [];
  md.push(`## Dane z CMA w kartotece (kolumny \`cma_*\`, tabela \`object_cma_secure\`)`);
  md.push("");
  if (opts.missingFile) {
    md.push(`Brak pliku eksportu \`${opts.missingFile}\` — danych CMA nie zapisano.`);
    md.push("");
    return md;
  }
  const list = (r: Record<string, number>) =>
    Object.entries(r)
      .sort((a, b) => b[1] - a[1])
      .map(([f, n]) => `${f} ${n}`)
      .join(", ") || "—";
  md.push("| Pozycja | Liczba |");
  md.push("| --- | --- |");
  md.push(`| Obiekty ${opts.apply ? "zsynchronizowane" : "do synchronizacji"} z eksportem (po ID obiektu) | ${stats.objects} |`);
  md.push(`| — w tym ze zmianą | ${stats.changed} |`);
  md.push(`| Obiekty z \`cma_external_id\` / wszystkie (stan po przebiegu) | ${opts.withId} / ${opts.objectsTotal} |`);
  md.push(`| Rekordy \`object_cma_secure\` (stan po przebiegu) | ${opts.secureRows} |`);
  md.push(`| Pola NIE nadpisane (ręczna zmiana / konflikt ID) | ${stats.kept.length} |`);
  md.push(`| ID powtórzone w pliku eksportu (pominięte) | ${opts.duplicateIds.length ? opts.duplicateIds.join(", ") : "—"} |`);
  md.push("");
  md.push(`Uzupełnione pola (pole → liczba obiektów): ${list(stats.filled)}`);
  md.push("");
  md.push(`Odświeżone pola: ${list(stats.refreshed)}`);
  md.push("");
  if (stats.kept.length > 0) {
    md.push("Pola z inną wartością w kartotece — zostały (nazwy pól, bez wartości):");
    md.push("");
    md.push("| ID CMA | Obiekt | Pole | Powód |");
    md.push("| --- | --- | --- | --- |");
    for (const k of stats.kept) md.push(`| ${k.externalId} | #${k.objectId} | ${k.field} | ${k.reason} |`);
    md.push("");
  }
  return md;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
function validYmd(y: number, m: number, d: number): string | null {
  if (!(y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/**
 * Data z komórki eksportu → RRRR-MM-DD. Obsługuje tekst ISO (z godziną albo bez), polskie
 * DD.MM.RRRR / DD-MM-RRRR, komórkę-datę (Date przy `cellDates`) i numer seryjny Excela.
 * `bad` = komórka niepusta, ale nieczytelna (np. „10/26/18”) — wołający ma ostrzec, nie zgadywać (N6).
 */
export function parseExportDate(v: unknown): { date: string | null; bad: boolean } {
  if (v === null || v === undefined) return { date: null, bad: false };
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return { date: null, bad: true };
    // SheetJS buduje Date w strefie lokalnej (TZ procesu = Europe/Warsaw z src/lib/tz.ts);
    // +1 min chroni przed dryfem sekund przy konwersji z numeru seryjnego.
    const t = new Date(v.getTime() + 60_000);
    const iso = validYmd(t.getFullYear(), t.getMonth() + 1, t.getDate());
    return { date: iso, bad: iso === null };
  }
  if (typeof v === "number") {
    // Numer seryjny Excela (system 1900; dni od 1899-12-30, poprawne od 1900-03-01).
    const d = Number.isFinite(v) && v > 60 ? new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86_400_000) : null;
    const iso = d ? validYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) : null;
    return { date: iso, bad: iso === null };
  }
  const s = String(v).trim();
  if (!s) return { date: null, bad: false };
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/);
  if (m) {
    const iso = validYmd(+m[1], +m[2], +m[3]);
    return { date: iso, bad: iso === null };
  }
  m = s.match(/^(\d{1,2})[.-](\d{1,2})[.-](\d{4})(?:\s.*)?$/);
  if (m) {
    const iso = validYmd(+m[3], +m[2], +m[1]);
    return { date: iso, bad: iso === null };
  }
  return { date: null, bad: true };
}

// Usługi — reguły z import-baza-obiektowa.ts (buildPlanFromCma) + centrale alarmowe (patrz docs).
// Typ urządzenia to SUFIKS identyfikatora („0776@visonic”) — dopasowanie na końcu, inaczej
// e-mail konta aplikacji („jan@hobus.pl@sgo”) udaje centralę (bughunt 2026-11 B, S3).
const CAMERA_GROUP_RE = /(CMA|ZDW|Budowy|SAFETOWER|GLOK|WIEŻA|WIEZE|WIEŻE|AITower)/i;
const CAMERA_DEV_RE = /@(dahua|hikvision|vdev)$/i;
const SSWIN_DEV_RE = /@(sai|ebs|stationary)$/i;
/**
 * Centrale/komunikatory alarmowe, których wrześniowy rejestr prawie nie znał (konto Hobus:
 * Pulson, Visonic, Satel, nadajniki SMS). Bez tego obiekty Hobus — czysty monitoring
 * alarmowy — wpadłyby do kartoteki bez żadnej usługi. Stosowane TYLKO do nowych obiektów.
 * „hobus”/„arimax” to NIE są typy urządzeń (w eksporcie występują wyłącznie w e-mailach kont @sgo).
 */
const ALARM_PANEL_DEV_RE = /@(satel|pulson|visonic|sms)$/i;

function deviceList(devices: string | null): string[] {
  return (devices ?? "")
    .split(/[,\n;]+/)
    .map((d) => d.trim())
    .filter(Boolean);
}

export function servicesFor(row: Pick<ExportRow, "devices" | "groups" | "identifier1">) {
  const devices = deviceList(row.devices);
  const groups = row.groups ?? "";
  const hasOfi = /OFI/i.test(groups) || (row.identifier1 ?? "").trim().toUpperCase() === "OFI";
  const hasCameras = CAMERA_GROUP_RE.test(groups) || devices.some((d) => CAMERA_DEV_RE.test(d));
  const hasSswin = devices.some((d) => SSWIN_DEV_RE.test(d) || ALARM_PANEL_DEV_RE.test(d));
  const cameras = devices.filter((d) => CAMERA_DEV_RE.test(d)).length;
  return { hasOfi, hasCameras, hasSswin, cameraCount: cameras > 0 ? cameras : null };
}

/**
 * Status z eksportu: data końca w PRZESZŁOŚCI → `inactive`; przyszła data końca (zaplanowany
 * koniec umowy) → nadal `active` (N2). Niepusta, nieczytelna data końca → null = nie wiadomo.
 */
export function exportStatus(
  row: Pick<ExportRow, "monitoringEnd" | "monitoringEndUnreadable">,
  today: string
): "active" | "inactive" | null {
  if (row.monitoringEnd) return row.monitoringEnd < today ? "inactive" : "active";
  if (row.monitoringEndUnreadable) return null;
  return "active";
}

/**
 * Okres usług NOWEGO obiektu. Brak startu → szacowany (dziś; przy znanym końcu —
 * min(„Data dodania”, koniec), żeby nie powstał okres z końcem przed startem, którego API
 * potem nie przyjmie — bughunt 2026-11 B, S1). Koniec przed startem przy obu datach → start = koniec + ostrzeżenie.
 */
export function newObjectPeriod(
  start: string | null,
  end: string | null,
  addedAt: string | null,
  today: string
): { start: string; end: string | null; estimated: boolean; warning: string | null } {
  if (start && end && end < start)
    return { start: end, end, estimated: true, warning: `koniec monitorowania ${end} przed startem ${start} — start okresu = koniec (szacowany)` };
  if (start) return { start, end, estimated: false, warning: null };
  if (end) {
    const base = addedAt ?? today;
    return { start: base < end ? base : end, end, estimated: true, warning: null };
  }
  return { start: today, end: null, estimated: true, warning: null };
}

export interface PeriodLike {
  id: number;
  service: string;
  startDate: string;
  endDate: string | null;
  startEstimated: boolean;
  cameraCount: number | null;
}
export interface KeptField {
  field: string;
  current: string | number | null;
  export: string | number | null;
  why: string;
}
export interface PeriodPlan {
  /** Przestawienie startu istniejącego okresu (szacowany → prawdziwy albo doprecyzowanie WSTECZ). */
  starts: Array<{ serviceId: number; service: string; from: string; to: string; wasEstimated: boolean }>;
  /** Domknięcie starego okresu datą końca z rejestru lipcowego — przed wstawieniem wznowionego. */
  closes: Array<{ serviceId: number; service: string; to: string }>;
  /** Nowy okres wznowionej usługi (stary zostaje jako historia). */
  inserts: Array<{ service: string; startDate: string; cameraCount: number | null }>;
  /** Kandydaci do domknięcia datą końca z eksportu (tylko z --close-periods). serviceId null = okres z `inserts`. */
  ends: Array<{ serviceId: number | null; service: string; to: string }>;
  kept: KeptField[];
}

/**
 * Plan zmian okresów usług ISTNIEJĄCEGO obiektu (bughunt 2026-11 B, W1). Zasady, osobno dla każdej usługi:
 *  - okres z datą równą startowi z eksportu już jest → nic;
 *  - ostatni okres ma start SZACOWANY → start = data z eksportu (jak dotąd);
 *  - eksport podaje start WCZEŚNIEJSZY niż jedyny okres, a ten ma datę z rejestru lipcowego → doprecyzowanie wstecz;
 *  - eksport podaje start PÓŹNIEJSZY niż prawdziwy start:
 *      · ostatni okres zakończony przed nowym startem → nowy okres (wznowienie), stary zostaje;
 *      · ostatni okres otwarty, a rejestr lipcowy znał koniec przed nowym startem → stary domknięty
 *        tą datą + nowy okres (np. #1252: 2024-06-24…2026-03-12 i od 2026-08-06);
 *      · inaczej (np. #1389 — przestawiona wieża bez daty końca) → NIC, pozycja do „Pola NIE nadpisane”.
 *    Prawdziwa data startu nigdy nie rośnie, a historia nie znika.
 *  - `allowEnds`: czy okresy wolno (z --close-periods) domknąć datą końca z eksportu.
 */
export function planServicePeriods(
  services: PeriodLike[],
  ctx: { oldStart: string | null; oldEnd: string | null; newStart: string | null; newEnd: string | null; allowEnds: boolean }
): PeriodPlan {
  const plan: PeriodPlan = { starts: [], closes: [], inserts: [], ends: [], kept: [] };
  const { oldStart, oldEnd, newStart, newEnd } = ctx;
  const byService = new Map<string, PeriodLike[]>();
  for (const s of services) byService.set(s.service, [...(byService.get(s.service) ?? []), s]);

  for (const [service, list] of byService) {
    list.sort((a, b) => a.startDate.localeCompare(b.startDate));
    const last = list[list.length - 1];
    const prev = list.length > 1 ? list[list.length - 2] : null;
    if (!newStart || list.some((s) => s.startDate === newStart)) continue;

    if (last.startEstimated) {
      if (last.endDate && newStart > last.endDate) continue; // start po końcu — nie psujemy okresu
      if (prev && (prev.endDate === null || newStart <= prev.endDate)) {
        plan.kept.push({ field: `okres ${service}`, current: last.startDate, export: newStart, why: "nowy start nachodzi na wcześniejszy okres — decyzja ręczna" });
        continue;
      }
      plan.starts.push({ serviceId: last.id, service, from: last.startDate, to: newStart, wasEstimated: true });
      continue;
    }

    if (newStart < last.startDate) {
      if (list.length === 1 && oldStart && last.startDate === oldStart && !(last.endDate && newStart > last.endDate)) {
        plan.starts.push({ serviceId: last.id, service, from: last.startDate, to: newStart, wasEstimated: false });
      } else
        plan.kept.push({
          field: `okres ${service}`,
          current: last.startDate,
          export: newStart,
          why: "eksport podaje wcześniejszy start niż okres w kartotece (data zmieniona ręcznie albo kilka okresów)",
        });
      continue;
    }

    // newStart > last.startDate (prawdziwa data) — nigdy nie przesuwamy jej w przód.
    if (last.endDate !== null && last.endDate < newStart) {
      plan.inserts.push({ service, startDate: newStart, cameraCount: last.cameraCount });
    } else if (last.endDate === null && oldEnd && oldEnd >= last.startDate && oldEnd < newStart) {
      plan.closes.push({ serviceId: last.id, service, to: oldEnd });
      plan.inserts.push({ service, startDate: newStart, cameraCount: last.cameraCount });
    } else {
      plan.kept.push({
        field: `okres ${service}`,
        current: last.startDate,
        export: newStart,
        why: "eksport podaje PÓŹNIEJSZY start niż prawdziwa data w kartotece (przestawienie / wznowienie bez daty końca) — okresu nie zmieniono, decyzja ręczna",
      });
    }
  }

  if (newEnd && ctx.allowEnds) {
    const closed = new Set(plan.closes.map((c) => c.serviceId));
    for (const s of services) {
      if (s.endDate !== null || closed.has(s.id)) continue;
      const start = plan.starts.find((x) => x.serviceId === s.id)?.to ?? s.startDate;
      if (newEnd < start) continue;
      plan.ends.push({ serviceId: s.id, service: s.service, to: newEnd });
    }
    for (const ins of plan.inserts) if (newEnd >= ins.startDate) plan.ends.push({ serviceId: null, service: ins.service, to: newEnd });
  }
  return plan;
}

/** Obiekty, na które wskazuje więcej niż jeden wiersz eksportu (N4) — objectId → externalId[]. */
export function findDuplicateTargets(entries: Array<{ externalId: number; objectId: number }>): Map<number, number[]> {
  const by = new Map<number, number[]>();
  for (const e of entries) by.set(e.objectId, [...(by.get(e.objectId) ?? []), e.externalId]);
  for (const [k, v] of by) if (v.length < 2) by.delete(k);
  return by;
}

/**
 * Gdzie zapisać raport (N7). Kolejność: `--report` → kopia bazy (ALFA_DB_PATH ≠ domyślna): plik
 * obok kopii → baza domyślna z --apply: obiekty/RAPORT-import-2026-11.md → suchy przebieg na bazie
 * domyślnej: obiekty/RAPORT-import-2026-11-suchy.md. Raport „produkcyjny” w repo nadpisuje więc
 * tylko prawdziwy zapis na prawdziwej bazie.
 */
export function reportPathFor(o: { reportArg: string | null; dbPathEnv: string | undefined; apply: boolean; root: string; cwd: string }): string {
  if (o.reportArg) return resolve(o.cwd, o.reportArg);
  const dbPath = resolve(o.cwd, o.dbPathEnv ?? DEFAULT_DB);
  const isDefault = dbPath === resolve(o.cwd, DEFAULT_DB) || dbPath === resolve(o.root, "data", "alfa.db");
  if (!isDefault) return join(dirname(dbPath), `${basename(dbPath)}.${REPORT_NAME}`);
  return join(o.root, "obiekty", o.apply ? REPORT_NAME : REPORT_NAME.replace(/\.md$/, "-suchy.md"));
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------
function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const closePeriods = args.includes("--close-periods");
  const argValue = (flag: string) => {
    const i = args.indexOf(flag);
    if (i < 0) return null;
    const v = args[i + 1];
    if (!v || v.startsWith("--")) {
      console.error(`Flaga ${flag} wymaga ścieżki.`);
      process.exit(1);
    }
    return v;
  };
  const fileArg = argValue("--file");
  const XLSX_PATH = fileArg ? resolve(fileArg) : join(ROOT, "Obiekty - wypolerowane 2026-11-02.xlsx");
  const REPORT_PATH = reportPathFor({ reportArg: argValue("--report"), dbPathEnv: process.env.ALFA_DB_PATH, apply, root: ROOT, cwd: process.cwd() });
  const TODAY = localDate();

  // -------------------------------------------------------------------------
  // Wejścia
  // -------------------------------------------------------------------------
  if (!existsSync(XLSX_PATH)) {
    console.error(`Brak pliku eksportu: ${XLSX_PATH}`);
    process.exit(1);
  }
  const wb = XLSX.read(readFileSync(XLSX_PATH), { type: "buffer", cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null, raw: false });
  // Daty czytane osobno w wersji „surowej”: komórka-data daje Date, a nie tekst w formacie
  // zależnym od ustawień Excela (raw:false zwróciłby „10/26/18”).
  const dateRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null, raw: true });
  const REQUIRED = ["ID obiektu", "Konto", "Nazwa obiektu", "Ulica", "Miasto", "Grupy", "Zakończenie monitorowania"];
  for (const col of REQUIRED) {
    if (rawRows.length > 0 && !(col in rawRows[0])) {
      console.error(`Eksport nie ma kolumny „${col}” — to nie ten format pliku.`);
      process.exit(1);
    }
  }
  const rows: ExportRow[] = rawRows.map((r, i) => {
    const raw = dateRows[i] ?? {};
    const id = Number(r["ID obiektu"]);
    const name = cell(r["Nazwa obiektu"]) ?? cell(r["Nazwa obiektu z kategorią"]) ?? "";
    const date = (col: string) => {
      const p = parseExportDate(raw[col] ?? r[col]);
      if (p.bad) warn(`CMA ${id} „${name}”: nieczytelna data w kolumnie „${col}”: „${String(r[col] ?? raw[col])}” — pominięta`);
      return p;
    };
    const start = date("Rozpoczęcie monitorowania");
    const end = date("Zakończenie monitorowania");
    return {
      externalId: id,
      account: cell(r["Konto"]) ?? "",
      name,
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
      monitoringStart: start.date,
      monitoringStartUnreadable: start.bad,
      monitoringEnd: end.date,
      monitoringEndUnreadable: end.bad,
      addedAt: "Data dodania" in r ? date("Data dodania").date : null,
      extraData1: cell(r["Dane dodatkowe 1"]),
      extraData2: cell(r["Dane dodatkowe 2"]),
    };
  });
  for (const r of rows) if (!Number.isInteger(r.externalId) || r.externalId <= 0) warn(`wiersz bez poprawnego „ID obiektu”: ${r.name}`);
  // Komplet danych CMA (jawne → objects.cma_*, wrażliwe → object_cma_secure) — po „ID obiektu”.
  const cmaExport = indexCmaExport(dateRows);
  for (const w of cmaExport.warnings) warn(w);
  for (const id of cmaExport.duplicateIds) warn(`CMA ${id}: ID powtórzone w pliku eksportu — danych CMA nie zapisano`);
  const cmaStats = newCmaSyncStats();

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

  // -------------------------------------------------------------------------
  // Stan bazy
  // -------------------------------------------------------------------------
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
  /** `objects.cma_external_id` (migracja 0121) — źródło prawdy powiązania; potem rejestr i znacznik w notatce. */
  const objectIdByCmaId = new Map<number, number>();
  for (const o of objectRows) if (o.cmaExternalId !== null) objectIdByCmaId.set(o.cmaExternalId, o.id);

  function findExistingObject(externalId: number): number | null {
    const byId = objectIdByCmaId.get(externalId);
    if (byId !== undefined) return byId;
    const mo = moByExternal.get(externalId);
    if (mo?.objectId && objectById.has(mo.objectId)) return mo.objectId;
    return objectIdByCmaNote.get(externalId) ?? null;
  }

  // -------------------------------------------------------------------------
  // Plan
  // -------------------------------------------------------------------------
  type Field = "address" | "city" | "latitude" | "longitude" | "status" | "notes";
  interface FieldChange {
    field: Field;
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
    kept: KeptField[];
    periods: PeriodPlan;
    /** Okresy, które dałoby się domknąć, gdyby nie ręczny status „active” (S2) — tylko do raportu. */
    endsBlocked: boolean;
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
    period: ReturnType<typeof newObjectPeriod>;
  }

  const refreshPlans: RefreshPlan[] = [];
  const createPlans: CreatePlan[] = [];
  const skippedTests: Array<{ row: ExportRow; why: string }> = [];
  const toReview: Array<{ row: ExportRow; p: Proposal }> = [];
  const toComplete: Array<{ row: ExportRow; why: string; p?: Proposal }> = [];
  const mappedWithoutObject: Array<{ row: ExportRow; d: CmaDecision }> = [];
  /** Nowe z decyzją „nip”, których obiekt powstał już we wcześniejszym przebiegu. */
  const alreadyImported: Array<{ row: ExportRow; p: Proposal; nip: string }> = [];
  /** Decyzja „linked”: ten sam obiekt co istniejący w kartotece — tylko odświeżenie, nigdy tworzenie. */
  const linkedExisting: Array<{ row: ExportRow; p: Proposal; objectId: number }> = [];
  /** Kilka wierszy eksportu wskazuje ten sam obiekt — żaden nie jest stosowany (N4). */
  const duplicateTargets: Array<{ objectId: number; rows: ExportRow[] }> = [];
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
    if (row.monitoringStart) notes.push(`Monitoring od: ${row.monitoringStart}`);
    if (row.monitoringEnd) notes.push(`Monitoring do: ${row.monitoringEnd}`);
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
    // Adres zapisany przez przebieg sprzed poprawki numeru budynku („ul. X 15C 15 C”) też jest „z importu”.
    // (Także zdublowany adres z TEGO eksportu — tak odświeżenie sprzed poprawki nadpisywało adresy z rejestru.)
    const legacyAddress = [mo ? legacyStreetFrom(mo) : null, legacyStreetFrom(row)].filter((x): x is string => x !== null);
    const oldCity = mo ? titleCaseCity(mo.city) : titleCaseCity(row.city);
    const oldLat = mo ? parseCoord(mo.latitude, "lat") : parseCoord(row.latitude, "lat");
    const oldLon = mo ? parseCoord(mo.longitude, "lon") : parseCoord(row.longitude, "lon");
    const oldStart = mo ? parseExportDate(mo.monitoringStart).date : row.monitoringStart;
    const oldEnd = mo ? parseExportDate(mo.monitoringEnd).date : row.monitoringEnd;
    const oldStatus: "active" | "inactive" | null = mo
      ? mo.objectStatus === "1" && !(oldEnd && oldEnd < TODAY)
        ? "active"
        : "inactive"
      : exportStatus(row, TODAY);

    const newAddress = streetFrom(row);
    const newCity = titleCaseCity(row.city);
    const newLat = parseCoord(row.latitude, "lat");
    const newLon = parseCoord(row.longitude, "lon");
    const newStart = row.monitoringStart;
    const newEnd = row.monitoringEnd;
    const newStatus = exportStatus(row, TODAY);

    const plan: RefreshPlan = {
      externalId: row.externalId,
      objectId,
      name: obj.name,
      contractor: contractorById.get(obj.contractorId)?.name ?? "?",
      set: {},
      changes: [],
      kept: [],
      periods: { starts: [], closes: [], inserts: [], ends: [], kept: [] },
      endsBlocked: false,
    };

    const textField = (field: "address" | "city", current: string | null, oldV: string | null, newV: string | null, legacyV: string[] = []) => {
      if (newV === null || sameText(current, newV)) return; // eksport bez wartości niczego nie kasuje
      if (current === null || sameText(current, oldV) || legacyV.some((l) => sameText(current, l))) {
        plan.set[field] = newV;
        plan.changes.push({ field, from: current, to: newV });
      } else plan.kept.push({ field, current, export: newV, why: "wartość różna od wrześniowej (edycja ręczna)" });
    };
    textField("address", obj.address, oldAddress, newAddress, legacyAddress);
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

    if (newStatus === null) {
      plan.kept.push({ field: "status", current: obj.status, export: "?", why: "nieczytelna data końca w eksporcie — status bez zmian" });
    } else if (obj.status !== newStatus) {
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
    for (const [prefix, oldV, newV, unreadable] of [
      ["Monitoring od:", oldStart, newStart, row.monitoringStartUnreadable],
      ["Monitoring do:", oldEnd, newEnd, row.monitoringEndUnreadable],
    ] as const) {
      if (newV === null && unreadable) continue; // nieczytelna data nie kasuje linii
      const res = updateNoteLine(notes, prefix, oldV, newV);
      if (res.changed) {
        plan.changes.push({ field: "notes", from: `${prefix} ${oldV ?? "—"}`, to: `${prefix} ${newV ?? "—"}` });
        notes = res.notes;
      } else if (res.manual) plan.kept.push({ field: `notatka „${prefix}”`, current: "(inna wartość)", export: newV, why: "linia zmieniona ręcznie" });
    }
    if (notes !== (obj.notes ?? "")) plan.set.notes = notes;

    // Okresy usług. Domknięcie (--close-periods) datą z przeszłości tylko obiektowi, który po
    // tym przebiegu będzie nieaktywny — aktywny mimo minionego końca = decyzja człowieka (S2).
    const finalStatus = (plan.set.status as string | undefined) ?? obj.status;
    const endsBlocked = !!newEnd && newEnd < TODAY && finalStatus === "active";
    const services = readObjectServices(db, objectId);
    plan.periods = planServicePeriods(services, { oldStart, oldEnd, newStart, newEnd, allowEnds: !endsBlocked });
    plan.kept.push(...plan.periods.kept);
    if (endsBlocked && planServicePeriods(services, { oldStart, oldEnd, newStart, newEnd, allowEnds: true }).ends.length > 0) {
      plan.endsBlocked = true;
      plan.kept.push({
        field: "okresy usług",
        current: `status ${obj.status}`,
        export: `koniec ${newEnd}`,
        why: "obiekt aktywny mimo minionej daty końca (status ustawiony ręcznie) — okresów NIE domykamy",
      });
    }

    const pp = plan.periods;
    if (plan.changes.length === 0 && pp.starts.length + pp.closes.length + pp.inserts.length + pp.ends.length === 0 && plan.kept.length === 0) {
      refreshUnchanged++;
      return;
    }
    refreshPlans.push(plan);
  }

  // Najpierw ustalamy cel odświeżenia każdego wiersza, żeby wyłapać dwa wiersze → jeden obiekt (N4).
  const refreshTargets: Array<{ row: ExportRow; objectId: number }> = [];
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
      refreshTargets.push({ row, objectId });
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
    if (p.decision === "linked") {
      const objectId = findExistingObject(row.externalId);
      if (objectId === null) {
        toComplete.push({ row, why: "decyzja „linked” (obiekt jest już w kartotece), ale brak powiązania — powiąż pozycję z obiektem w module CMA (monitored_objects.object_id)", p });
        continue;
      }
      linkedExisting.push({ row, p, objectId });
      refreshTargets.push({ row, objectId });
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
      refreshTargets.push({ row, objectId: existingObjectId });
      continue;
    }

    const lat = parseCoord(row.latitude, "lat");
    const lon = parseCoord(row.longitude, "lon");
    if ((row.latitude || row.longitude) && (lat === null || lon === null)) warn(`CMA ${row.externalId} „${row.name}”: współrzędne ${row.latitude},${row.longitude} odrzucone (poza Polską/niepełne)`);
    const period = newObjectPeriod(row.monitoringStart, row.monitoringEnd, row.addedAt, TODAY);
    if (period.warning) warn(`CMA ${row.externalId} „${row.name}”: ${period.warning}`);
    createPlans.push({
      row,
      proposal: p,
      nip,
      contractorExists: !!existingContractor,
      contractorInactive: existingContractor ? !existingContractor.active : false,
      services: servicesFor(row),
      // Nieczytelna data końca → ostrożnie „inactive” (eksport coś tam wpisał), z ostrzeżeniem wyżej.
      status: exportStatus(row, TODAY) ?? "inactive",
      address: streetFrom(row),
      city: titleCaseCity(row.city),
      latitude: lat !== null && lon !== null ? lat : null,
      longitude: lat !== null && lon !== null ? lon : null,
      monthlyValue: parseMoney(row.extraData1),
      notes: buildNotes(row),
      period,
    });
  }

  const dups = findDuplicateTargets(refreshTargets.map((t) => ({ externalId: t.row.externalId, objectId: t.objectId })));
  for (const [objectId] of dups) duplicateTargets.push({ objectId, rows: refreshTargets.filter((t) => t.objectId === objectId).map((t) => t.row) });
  for (const t of refreshTargets) if (!dups.has(t.objectId)) planRefresh(t.row, t.objectId);
  /** Istniejące obiekty, którym zapisujemy dane CMA (bez celów wskazanych przez kilka wierszy — N4). */
  const cmaTargets = refreshTargets.filter((t) => !dups.has(t.objectId) && cmaExport.byId.has(t.row.externalId));
  for (const d of duplicateTargets) warn(`obiekt #${d.objectId} wskazują ${d.rows.length} wiersze eksportu (${d.rows.map((r) => r.externalId).join(", ")}) — pominięte, popraw mapowanie w module CMA`);

  // Pozycje rejestru CMA, których nie ma w eksporcie (do wiadomości — nic z nimi nie robimy).
  const exportIds = new Set(rows.map((r) => r.externalId));
  const missingFromExport = monitored.filter((m) => !exportIds.has(m.externalId));

  // -------------------------------------------------------------------------
  // Zapis
  // -------------------------------------------------------------------------
  const stats = {
    contractorsCreated: 0,
    contractorsActivated: 0,
    objectsCreated: 0,
    servicesInserted: 0,
    objectsRefreshed: 0,
    fieldUpdates: 0,
    serviceStartsFixed: 0,
    servicePeriodsResumed: 0,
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
            // I12: linia GI z reguły „sama GI” (import nie ustawia hasGi — zabezpieczenie).
            monthlyGi: split.monthlyGi ?? null,
            notes: plan.notes,
            latitude: plan.latitude,
            longitude: plan.longitude,
            companyId: null,
          })
          .returning({ id: schema.objects.id })
          .get();
        stats.objectsCreated++;
        // Okresy usług — jak import wrześniowy: start z eksportu (albo szacowany, patrz newObjectPeriod),
        // koniec z eksportu, bo obiekt powstaje od zera. Potem flagi z okresów (cache).
        stats.servicesInserted += upsertServiceRowsFromFlags(
          tx,
          inserted.id,
          { hasCameras: s.hasCameras, hasSswin: s.hasSswin, hasOfi: s.hasOfi, cameraCount: s.cameraCount },
          plan.period.start,
          { endDate: plan.period.end, startEstimated: plan.period.estimated }
        );
        syncObjectServiceFlags(tx, inserted.id, TODAY);
        const parsed = cmaExport.byId.get(plan.row.externalId);
        if (parsed) syncObjectCma(tx, inserted.id, parsed, cmaStats);
      }

      for (const plan of refreshPlans) {
        let touched = false;
        let periodsChanged = false;
        if (Object.keys(plan.set).length > 0) {
          tx.update(schema.objects)
            .set({ ...plan.set, updatedAt: new Date().toISOString().replace("T", " ").slice(0, 19) } as Record<string, unknown>)
            .where(eq(schema.objects.id, plan.objectId))
            .run();
          stats.fieldUpdates += plan.changes.length;
          touched = true;
        }
        const pp = plan.periods;
        for (const s of pp.starts) {
          tx.update(schema.objectServices).set({ startDate: s.to, startEstimated: false }).where(eq(schema.objectServices.id, s.serviceId)).run();
          stats.serviceStartsFixed++;
          touched = periodsChanged = true;
        }
        // Wznowienie: stary okres domknięty datą z rejestru, nowy wstawiony — historia zostaje.
        for (const c of pp.closes) {
          tx.update(schema.objectServices).set({ endDate: c.to }).where(eq(schema.objectServices.id, c.serviceId)).run();
          touched = periodsChanged = true;
        }
        for (const ins of pp.inserts) {
          const end = closePeriods ? (pp.ends.find((e) => e.serviceId === null && e.service === ins.service)?.to ?? null) : null;
          tx.insert(schema.objectServices)
            .values({
              objectId: plan.objectId,
              service: ins.service as "kamery" | "sswin" | "wideorecepcja" | "ofi",
              startDate: ins.startDate,
              endDate: end,
              startEstimated: false,
              cameraCount: ins.service === "kamery" ? ins.cameraCount : null,
              notes: "Wznowienie wg eksportu CMA 2026-11-02",
            })
            .run();
          if (end) stats.servicePeriodsClosed++;
          stats.servicePeriodsResumed++;
          touched = periodsChanged = true;
        }
        if (closePeriods) {
          for (const e of pp.ends) {
            if (e.serviceId === null) continue; // wstawione wyżej od razu z końcem
            tx.update(schema.objectServices).set({ endDate: e.to }).where(eq(schema.objectServices.id, e.serviceId)).run();
            stats.servicePeriodsClosed++;
            touched = periodsChanged = true;
          }
        }
        if (periodsChanged) syncObjectServiceFlags(tx, plan.objectId, TODAY);
        if (touched) stats.objectsRefreshed++;
      }

      for (const t of cmaTargets) syncObjectCma(tx, t.objectId, cmaExport.byId.get(t.row.externalId)!, cmaStats);
    });
  } else {
    // Suchy przebieg: zapis danych CMA istniejących obiektów w wycofywanej transakcji (te same liczby co --apply).
    simulateInTransaction((tx) => {
      for (const t of cmaTargets) syncObjectCma(tx, t.objectId, cmaExport.byId.get(t.row.externalId)!, cmaStats);
    });
  }
  const cmaPendingNew = apply ? 0 : createPlans.filter((p) => cmaExport.byId.has(p.row.externalId)).length;

  // -------------------------------------------------------------------------
  // Raport
  // -------------------------------------------------------------------------
  const esc = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v)).replace(/\|/g, "/").replace(/\n/g, " ");
  const after = {
    contractors: db.select().from(schema.contractors).all().length,
    objects: db.select().from(schema.objects).all().length,
    withCmaId: db.select({ id: schema.objects.id }).from(schema.objects).where(isNotNull(schema.objects.cmaExternalId)).all().length,
    secureRows: db.select({ id: schema.objectCmaSecure.objectId }).from(schema.objectCmaSecure).all().length,
  };
  const createdHobus = createPlans.filter((p) => p.row.account === HOBUS_ACCOUNT);
  const createdOther = createPlans.filter((p) => p.row.account !== HOBUS_ACCOUNT);
  const periodWork = (p: RefreshPlan) => p.periods.starts.length + p.periods.closes.length + p.periods.inserts.length;
  const withChanges = refreshPlans.filter((p) => p.changes.length > 0 || periodWork(p) > 0);
  const withKept = refreshPlans.filter((p) => p.kept.length > 0);
  const withEnds = refreshPlans.filter((p) => p.periods.ends.length > 0);
  const changeCount = (f: string) => refreshPlans.reduce((n, p) => n + p.changes.filter((c) => c.field === f).length, 0);
  const sum = (f: (p: RefreshPlan) => number) => refreshPlans.reduce((n, p) => n + f(p), 0);

  const md: string[] = [];
  md.push(`# Import obiektów z eksportu CMA 2026-11-02 — raport ${TODAY}`);
  md.push("");
  md.push(`Tryb: **${apply ? "ZAPIS (--apply)" : "suchy przebieg — nic nie zapisano"}${closePeriods ? " + domykanie okresów (--close-periods)" : ""}**  `);
  md.push(`Baza: \`${process.env.ALFA_DB_PATH ?? DEFAULT_DB}\` · plik: \`${XLSX_PATH.replace(ROOT + "/", "")}\` (${rows.length} wierszy)`);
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
  md.push(
    `| — zmiany: adres ${changeCount("address")}, miasto ${changeCount("city")}, współrzędne ${changeCount("latitude")}, status ${changeCount("status")}, linie notatki ${changeCount("notes")}, start okresu usług ${sum((p) => p.periods.starts.length)}, wznowione okresy ${sum((p) => p.periods.inserts.length)} (domknięte stare ${sum((p) => p.periods.closes.length)}) | |`
  );
  md.push(`| Obiekty bez zmian | ${refreshUnchanged} |`);
  md.push(`| Pola NIE nadpisane (edycja ręczna / niepewne) | ${withKept.reduce((n, p) => n + p.kept.length, 0)} w ${withKept.length} obiektach |`);
  md.push(
    `| Otwarte okresy usług z datą końca w eksporcie | ${withEnds.reduce((n, p) => n + p.periods.ends.length, 0)} okresów w ${withEnds.length} obiektach — ${closePeriods ? "domknięte" : "NIE domknięte (wymaga --close-periods)"}; zablokowane ręcznym statusem: ${refreshPlans.filter((p) => p.endsBlocked).length} obiektów |`
  );
  md.push(`| Wiersze wskazujące ten sam obiekt (pominięte) | ${duplicateTargets.reduce((n, d) => n + d.rows.length, 0)} |`);
  md.push(`| Powiązane z obiektami już w kartotece (decyzja „linked”, bez tworzenia) | ${linkedExisting.length} |`);
  md.push(`| Do zatwierdzenia (niska/średnia pewność płatnika) | **${toReview.length}** |`);
  md.push(`| Do uzupełnienia (brak płatnika / NIP-u) | **${toComplete.length}** |`);
  md.push(`| Wrześniowe pozycje bez obiektu w kartotece (bez zmian) | ${mappedWithoutObject.length} |`);
  md.push(`| Pominięte: testowe / wewnętrzne | ${skippedTests.length} |`);
  md.push(`| Pozycje rejestru CMA spoza eksportu | ${missingFromExport.length} |`);
  md.push(`| Kontrahenci utworzeni / przywróceni do aktywnych | ${stats.contractorsCreated} / ${apply ? stats.contractorsActivated : createPlans.filter((p) => p.contractorInactive).length} |`);
  md.push(`| Stan po przebiegu: kontrahentów / obiektów | ${after.contractors} / ${after.objects} |`);
  md.push("");
  md.push(
    ...cmaSyncReport(cmaStats, {
      apply,
      secureRows: after.secureRows,
      withId: after.withCmaId,
      objectsTotal: after.objects,
      duplicateIds: cmaExport.duplicateIds,
    })
  );
  if (cmaPendingNew > 0) {
    md.push(`Nowe obiekty dostaną komplet danych CMA przy utworzeniu: ${cmaPendingNew}.`);
    md.push("");
  }

  md.push(`## Dopasowania płatników nowych obiektów`);
  md.push("");
  const certain = [...createPlans.map((c) => ({ row: c.row, p: c.proposal, nip: c.nip })), ...alreadyImported];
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
  md.push(`### Powiązane z istniejącymi obiektami — ${linkedExisting.length} (decyzja „linked”, obiekt NIE powstaje)`);
  md.push("");
  md.push("Ten sam obiekt jest już w kartotece pod inną nazwą/adresem (decyzja użytkownika). Import tylko uzupełnia puste pola i dane CMA; ręczne nazwy, adresy i płatnik zostają.");
  md.push("");
  for (const { row, p, objectId } of linkedExisting) {
    const o = objectById.get(objectId);
    md.push(`- ${row.externalId} ${esc(row.name)} → obiekt #${objectId}${o ? ` „${esc(o.name)}”` : ""}${p.contractorName ? ` (płatnik ${esc(p.contractorName)})` : ""}`);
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
  for (const { row, why } of toComplete) md.push(`| ${row.externalId} | ${esc(row.name)} | ${esc(row.address)} | ${esc(row.groups)} | ${exportStatus(row, TODAY) ?? "?"} | ${esc(why)} |`);
  md.push("");

  md.push(`## Pominięte wiersze testowe / wewnętrzne (${skippedTests.length})`);
  md.push("");
  for (const { row, why } of skippedTests) md.push(`- ${row.externalId} ${esc(row.name)} — ${esc(why)}`);
  md.push("");

  if (duplicateTargets.length > 0) {
    md.push(`## Wiersze eksportu wskazujące ten sam obiekt (${duplicateTargets.length}) — NIE odświeżone`);
    md.push("");
    md.push("Mapowanie `monitored_objects.object_id` w module CMA nie pilnuje unikalności. Popraw mapowanie i uruchom ponownie.");
    md.push("");
    for (const d of duplicateTargets) md.push(`- obiekt #${d.objectId} ${esc(objectById.get(d.objectId)?.name)} ← ${d.rows.map((r) => `${r.externalId} ${esc(r.name)}`).join("; ")}`);
    md.push("");
  }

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
    for (const s of p.periods.starts) parts.push(`start ${s.service}: ${s.from}${s.wasEstimated ? " (szac.)" : ""} → ${s.to}`);
    for (const c of p.periods.closes) parts.push(`okres ${c.service} domknięty ${c.to} (koniec z rejestru lipcowego)`);
    for (const i of p.periods.inserts) parts.push(`nowy okres ${i.service} od ${i.startDate} (wznowienie)`);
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
      "Domknięcie wyłącza obiekt z flag usług, podziału kosztu CMA i filtrów „aktywne usługi” w Analityce. " +
      "Obiekty aktywne mimo minionej daty końca (status ustawiony ręcznie) są tu pominięte — patrz „Pola NIE nadpisane”."
  );
  md.push("");
  for (const p of withEnds) md.push(`- ${p.externalId} ${esc(p.name)} — ${p.periods.ends.map((s) => `${s.service}${s.serviceId === null ? " (wznowiony)" : ""} do ${s.to}`).join(", ")}`);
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

  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, md.join("\n") + "\n", "utf8");

  console.log(`\nTryb: ${apply ? "ZAPIS" : "suchy przebieg"}${closePeriods ? " + --close-periods" : ""}`);
  console.log(
    `Nowe: ${createPlans.length} (już w kartotece ${alreadyImported.length}, powiązane „linked” ${linkedExisting.length}; Hobus ${createdHobus.length}, inne ${createdOther.length}); do zatwierdzenia ${toReview.length}; do uzupełnienia ${toComplete.length}; testowe/wewnętrzne ${skippedTests.length}`
  );
  console.log(
    `Odświeżenie: ze zmianami ${withChanges.length}, bez zmian ${refreshUnchanged}, z polami nienadpisanymi ${withKept.length}; okresy do domknięcia ${withEnds.length}; wrześniowe bez obiektu ${mappedWithoutObject.length}; duplikaty celu ${duplicateTargets.length}`
  );
  if (apply) console.log("Zapisano:", stats);
  console.log(
    `Dane CMA: obiekty ${cmaStats.objects} (ze zmianą ${cmaStats.changed}${cmaPendingNew ? `, nowe do utworzenia ${cmaPendingNew}` : ""}), pola nienadpisane ${cmaStats.kept.length}; z cma_external_id ${after.withCmaId}/${after.objects}, object_cma_secure ${after.secureRows}`
  );
  console.log(`Kontrahentów ${after.contractors}, obiektów ${after.objects}`);
  console.log(`Raport: ${REPORT_PATH.replace(ROOT + "/", "")}`);
  if (!apply) console.log("Suchy przebieg — w bazie nic nie zmieniono. Zapis: --apply (najpierw na kopii, ALFA_DB_PATH).");
}

const invokedDirectly = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) main();
