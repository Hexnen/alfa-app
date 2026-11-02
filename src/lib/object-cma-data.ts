/**
 * DANE Z CMA (Safestar) W KARTOTECE OBIEKTU — parser wiersza eksportu i zapis
 * „bez nadpisywania ręcznych zmian”. Opis decyzji: docs/OBIEKT-DANE-CMA.md.
 *
 * Podział:
 *   • pola JAWNE → kolumny `objects.cma_*` (lista obiektów, historia, karta);
 *   • pola WRAŻLIWE → `object_cma_secure` (1:1): osoby upoważnione z telefonami,
 *     hasła, hasła pod przymusem, „Urządzenia wraz z kartą SIM”, Dane dodatkowe 3–5.
 *     Czyta je wyłącznie klucz `cma/dane-wrazliwe`; reszta dostaje „••••”.
 *
 * Plik NIE otwiera bazy (żadnego importu `db/index`) — parser jest czysty, a
 * funkcje zapisu dostają `db` albo `tx` z zewnątrz (better-sqlite3 jest
 * synchroniczny, więc wszystko działa w transakcji wołającego).
 *
 * BEZPIECZEŃSTWO: żadna funkcja tutaj nie loguje wartości (console, activity_log,
 * object_history). Do historii trafiają wyłącznie NAZWY zmienionych pól.
 */
import { createHash } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { objects, objectCmaSecure, objectHistory } from "../db/schema.js";
import type { DbOrTx } from "./activity-log.js";

/** Klucz uprawnień do danych wrażliwych (view = odczyt jawnym tekstem, edit = zapis). */
export const CMA_SECURE_PERMISSION = "cma/dane-wrazliwe";
/** Klucz uprawnień, bez którego nie da się zmienić `cma_external_id` (mapowanie rejestru CMA). */
export const CMA_ID_PERMISSION = "cma/obiekty";
/** Zamiennik wartości wrażliwej w odpowiedziach bez uprawnienia. */
export const CMA_MASK = "••••";

// ---------------------------------------------------------------------------
// Typy
// ---------------------------------------------------------------------------

/** Jedna osoba upoważniona — pozycja `order` czterech numerowanych list eksportu. */
export interface CmaAuthorizedPerson {
  order: number;
  /** „Dane osób upoważnionych” — imię, nazwisko, rola w nawiasie. */
  person: string | null;
  phone: string | null;
  password: string | null;
  duressPassword: string | null;
}

/** Jawne pola tekstowe (klucze == nazwy pól drizzle w `objects`). */
export const CMA_PUBLIC_TEXT_FIELDS = [
  "cmaAccount",
  "cmaName",
  "cmaCategory",
  "cmaIdentifier1",
  "cmaIdentifier2",
  "cmaIdentifier3",
  "cmaAddress",
  "cmaPostalCode",
  "cmaDevices",
  "cmaInterventions",
  "cmaGroups",
  "cmaMonitoringStart",
  "cmaMonitoringEnd",
  "cmaAddedAt",
  "cmaExtraData1",
  "cmaExtraData2",
  "cmaExternalRef",
  "cmaCardEkzm",
  "cmaCardEkt",
  "cmaLocationDescription",
  "cmaObjectDescription",
  "cmaRegistrationNumber",
  "cmaVin",
  "cmaWeapon",
] as const;
export type CmaPublicTextField = (typeof CMA_PUBLIC_TEXT_FIELDS)[number];

export type CmaPublicFields = { cmaExternalId: number | null } & Record<CmaPublicTextField, string | null>;

/** Pola wrażliwe tekstowe (klucze == pola drizzle w `object_cma_secure`). */
export const CMA_SECURE_TEXT_FIELDS = ["devicesWithSim", "extraData3", "extraData4", "extraData5"] as const;
export type CmaSecureTextField = (typeof CMA_SECURE_TEXT_FIELDS)[number];

export type CmaSecureFields = { authorizedPersons: CmaAuthorizedPerson[] } & Record<CmaSecureTextField, string | null>;

export interface ParsedCmaRow {
  /** = `public.cmaExternalId` (wygoda dla importera). */
  externalId: number | null;
  public: CmaPublicFields;
  secure: CmaSecureFields;
  /** Ostrzeżenia BEZ wartości wrażliwych (nazwa kolumny + powód). */
  warnings: string[];
}

/** Widok danych wrażliwych w API — `masked: true` = każda wartość zamieniona na „••••”. */
export interface CmaSecureView extends CmaSecureFields {
  masked: boolean;
  updatedAt: string | null;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/** Normalizacja nagłówka: małe litery, bez polskich znaków, tylko [a-z0-9 ]. */
export function normalizeHeader(h: string): string {
  return h
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "L")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Nagłówek eksportu (znormalizowany) → pole jawne. */
const PUBLIC_HEADERS: Record<string, CmaPublicTextField | "cmaExternalId"> = {
  "id obiektu": "cmaExternalId",
  konto: "cmaAccount",
  "nazwa obiektu": "cmaName",
  "kategoria obiektu": "cmaCategory",
  "identyfikator 1": "cmaIdentifier1",
  "identyfikator 2": "cmaIdentifier2",
  "identyfikator 3": "cmaIdentifier3",
  adres: "cmaAddress",
  "kod pocztowy": "cmaPostalCode",
  urzadzenia: "cmaDevices",
  interwencje: "cmaInterventions",
  grupy: "cmaGroups",
  "rozpoczecie monitorowania": "cmaMonitoringStart",
  "zakonczenie monitorowania": "cmaMonitoringEnd",
  "data dodania": "cmaAddedAt",
  "dane dodatkowe 1": "cmaExtraData1",
  "dane dodatkowe 2": "cmaExtraData2",
  "id zewnetrzny": "cmaExternalRef",
  "karta obiektu ekzm": "cmaCardEkzm",
  "karta techniczna ekt": "cmaCardEkt",
  "opis lokalizacji": "cmaLocationDescription",
  "opis obiektu": "cmaObjectDescription",
  "numer rejestracyjny": "cmaRegistrationNumber",
  "numer vin": "cmaVin",
  bron: "cmaWeapon",
};

const SECURE_HEADERS: Record<string, CmaSecureTextField | "persons" | "phones" | "passwords" | "duress"> = {
  "urzadzenia wraz z karta sim": "devicesWithSim",
  "dane dodatkowe 3": "extraData3",
  "dane dodatkowe 4": "extraData4",
  "dane dodatkowe 5": "extraData5",
  "dane osob upowaznionych": "persons",
  "nr kontaktowe osob upowaznionych": "phones",
  "haslo osob upowaznionych": "passwords",
  "hasla pod przymusem osob upowaznionych": "duress",
};

/** Kolumny eksportu, które celowo NIE trafiają do tej biblioteki (mają swoje kolumny `objects`). */
export const CMA_HEADERS_HANDLED_ELSEWHERE = [
  "nazwa obiektu z kategoria",
  "ulica",
  "numer budynku",
  "miasto",
  "szerokosc geograficzna",
  "dlugosc geograficzna",
];

/**
 * Wartość komórki → tekst albo null. Puste, same białe znaki i „---” (CMA tak
 * zapisuje brak) = null. Końce linii CRLF/CR → LF, białe znaki na końcach obcięte.
 */
export function cleanCmaValue(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : formatDateTime(v);
  const s = String(v).replace(/\r\n?/g, "\n").trim();
  if (s === "" || /^-{2,}$/.test(s)) return null;
  return s;
}

const pad = (n: number) => String(n).padStart(2, "0");

function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDateTime(d: Date): string {
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return time === "00:00:00" ? formatDate(d) : `${formatDate(d)} ${time}`;
}

/**
 * Data monitorowania → YYYY-MM-DD. Przyjmuje tekst ISO (z godziną lub bez),
 * DD.MM.RRRR, komórkę-datę i numer seryjny Excela. Nieczytelna, niepusta
 * wartość zostaje SUROWA (nic nie ginie) + ostrzeżenie.
 */
export function cmaDateValue(v: unknown, warn?: (msg: string) => void, column = "data"): string | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 100000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : formatDate(v);
  const s = cleanCmaValue(v);
  if (s === null) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
  warn?.(`${column}: nieczytelna data — zapisana bez zmian`);
  return s;
}

/** „ID obiektu” → dodatnia liczba całkowita albo null. */
export function parseCmaExternalId(v: unknown): number | null {
  if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
  const s = cleanCmaValue(v);
  if (s === null || !/^\d{1,12}$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Numerowana lista CMA („1. Jan Kowalski\r\n2. ---\r\n10. …”) → pozycje po numerze.
 *  - linia „N. tekst” zaczyna pozycję N (tekst „---”/pusty = null);
 *  - linia bez numeru dokleja się (po \n) do poprzedniej pozycji — opis
 *    rozbity na kilka linii nie ginie; przed pierwszym numerem → pozycja 0;
 *  - tekst bez ani jednego numeru = jedna pozycja nr 1;
 *  - powtórzony numer dokleja się do istniejącej pozycji.
 */
export function parseNumberedList(raw: unknown): Map<number, string | null> {
  const out = new Map<number, string | null>();
  const text = cleanCmaValue(raw);
  if (text === null) return out;
  const lines = text.split("\n");
  if (!lines.some((l) => /^\s*\d{1,3}\.(\s|$)/.test(l))) {
    out.set(1, text);
    return out;
  }
  let current: number | null = null;
  const append = (n: number, value: string | null) => {
    if (!out.has(n)) {
      out.set(n, value);
      return;
    }
    const prev = out.get(n) ?? null;
    if (value === null) return;
    out.set(n, prev === null ? value : `${prev}\n${value}`);
  };
  for (const line of lines) {
    const m = /^\s*(\d{1,3})\.(?:\s+(.*))?$/.exec(line);
    if (m) {
      current = Number(m[1]);
      append(current, cleanCmaValue(m[2] ?? ""));
    } else {
      const v = cleanCmaValue(line);
      if (v === null) continue;
      if (current === null) current = 0;
      append(current, v);
    }
  }
  return out;
}

/**
 * Cztery numerowane listy → osoby upoważnione, złożone PO NUMERZE pozycji
 * (nie po kolejności linii — w eksporcie numeracja jest wspólna). Pozycja,
 * w której wszystkie cztery pola są puste, wypada.
 */
export function mergeAuthorizedPersons(
  persons: unknown,
  phones: unknown,
  passwords: unknown,
  duress: unknown
): CmaAuthorizedPerson[] {
  const lists = [persons, phones, passwords, duress].map(parseNumberedList);
  const orders = [...new Set(lists.flatMap((l) => [...l.keys()]))].sort((a, b) => a - b);
  const out: CmaAuthorizedPerson[] = [];
  for (const order of orders) {
    const p: CmaAuthorizedPerson = {
      order,
      person: lists[0].get(order) ?? null,
      phone: lists[1].get(order) ?? null,
      password: lists[2].get(order) ?? null,
      duressPassword: lists[3].get(order) ?? null,
    };
    if (p.person === null && p.phone === null && p.password === null && p.duressPassword === null) continue;
    out.push(p);
  }
  return out;
}

function emptyPublic(): CmaPublicFields {
  const pub = { cmaExternalId: null } as CmaPublicFields;
  for (const f of CMA_PUBLIC_TEXT_FIELDS) pub[f] = null;
  return pub;
}

function emptySecure(): CmaSecureFields {
  return { authorizedPersons: [], devicesWithSim: null, extraData3: null, extraData4: null, extraData5: null };
}

/**
 * Wiersz eksportu (np. `XLSX.utils.sheet_to_json(ws, { defval: null })`, klucze =
 * nagłówki z pliku) → pola jawne + sekcja wrażliwa. Nagłówki dopasowywane bez
 * wielkości liter i polskich znaków. Kolumny adresowe/współrzędne zostają dla
 * importera (`CMA_HEADERS_HANDLED_ELSEWHERE`).
 */
export function parseExportRow(row: Record<string, unknown>): ParsedCmaRow {
  const pub = emptyPublic();
  const secure = emptySecure();
  const warnings: string[] = [];
  const lists: Partial<Record<"persons" | "phones" | "passwords" | "duress", unknown>> = {};

  for (const [rawKey, value] of Object.entries(row)) {
    const key = normalizeHeader(rawKey);
    const pf = PUBLIC_HEADERS[key];
    if (pf === "cmaExternalId") {
      pub.cmaExternalId = parseCmaExternalId(value);
      if (pub.cmaExternalId === null && cleanCmaValue(value) !== null) {
        warnings.push(`${rawKey}: nie jest liczbą — pominięte`);
      }
      continue;
    }
    if (pf === "cmaMonitoringStart" || pf === "cmaMonitoringEnd") {
      pub[pf] = cmaDateValue(value, (m) => warnings.push(m), rawKey);
      continue;
    }
    if (pf) {
      pub[pf] = cleanCmaValue(value);
      continue;
    }
    const sf = SECURE_HEADERS[key];
    if (sf === "persons" || sf === "phones" || sf === "passwords" || sf === "duress") {
      lists[sf] = value;
      continue;
    }
    if (sf) secure[sf] = cleanCmaValue(value);
  }

  secure.authorizedPersons = mergeAuthorizedPersons(lists.persons, lists.phones, lists.passwords, lists.duress);
  return { externalId: pub.cmaExternalId, public: pub, secure, warnings };
}

// ---------------------------------------------------------------------------
// Zapis
// ---------------------------------------------------------------------------

/** Odcisk wartości do porównania „czy to wciąż wartość z importu”. */
function fp(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function parseHashes(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function sameHashes(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/** Kanoniczny JSON listy osób (null = brak osób). */
export function serializePersons(list: CmaAuthorizedPerson[] | null | undefined): string | null {
  if (!list || list.length === 0) return null;
  return JSON.stringify(
    list.map((p) => ({
      order: p.order,
      person: p.person ?? null,
      phone: p.phone ?? null,
      password: p.password ?? null,
      duressPassword: p.duressPassword ?? null,
    }))
  );
}

export function deserializePersons(raw: string | null | undefined): CmaAuthorizedPerson[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as CmaAuthorizedPerson[]) : [];
  } catch {
    return [];
  }
}

export interface UpsertCmaOptions {
  /** true = wartości z eksportu wygrywają także z ręcznymi zmianami (nigdy nie czyści pola nullem). */
  overwrite?: boolean;
  /** Znacznik czasu zapisu (ISO); domyślnie teraz. */
  now?: string;
}

export interface UpsertCmaResult {
  objectId: number;
  /** Pola, które były puste i zostały uzupełnione (nazwy, bez wartości). */
  filled: string[];
  /** Pola z wartością z poprzedniego importu, odświeżone (albo nadpisane przy `overwrite`). */
  refreshed: string[];
  /** Pola NIE zmienione mimo innej wartości w eksporcie. */
  kept: { field: string; reason: "manual" | "id-conflict" | "id-differs" }[];
  /** Czy cokolwiek zapisano w wartościach (nie licząc odcisków i `cma_synced_at`). */
  changed: boolean;
}

type FieldDecision = "fill" | "refresh" | "same" | "keep";

function decide(cur: string | null, incoming: string, prevHash: string | undefined, overwrite: boolean): FieldDecision {
  if (cur === null || cur.trim() === "") return "fill";
  if (cur === incoming) return "same";
  if (overwrite) return "refresh";
  // Obecna wartość = to, co wstawił poprzedni import → nikt jej nie ruszał.
  if (prevHash !== undefined && prevHash === fp(cur)) return "refresh";
  return "keep";
}

/**
 * Zapisuje dane z CMA przy obiekcie. Reguła (domyślnie `overwrite: false`):
 *  - wartość pusta w eksporcie NIGDY nie czyści pola;
 *  - pole puste w kartotece → uzupełnione;
 *  - pole równe wartości z POPRZEDNIEGO importu (odcisk w `*_import_hashes`) →
 *    odświeżone (nikt go ręcznie nie zmieniał);
 *  - pole zmienione ręcznie → zostaje, trafia do `kept` (do raportu importera);
 *  - `cma_external_id`: ustawiany tylko, gdy pusty i nie zajęty przez inny
 *    obiekt; inna wartość → `kept` („id-differs”) nawet przy `overwrite`, gdy
 *    ID jest zajęte („id-conflict”).
 * Dopisuje wpis `object_history` (action `cma_sync`) z NAZWAMI pól — nigdy z wartościami.
 * Rzuca, gdy obiekt nie istnieje.
 */
export function upsertObjectCmaData(
  dbx: DbOrTx,
  objectId: number,
  parsed: Pick<ParsedCmaRow, "public" | "secure">,
  opts: UpsertCmaOptions = {}
): UpsertCmaResult {
  const overwrite = opts.overwrite ?? false;
  const now = opts.now ?? new Date().toISOString();
  const obj = dbx.select().from(objects).where(eq(objects.id, objectId)).get();
  if (!obj) throw new Error(`upsertObjectCmaData: brak obiektu #${objectId}`);

  const result: UpsertCmaResult = { objectId, filled: [], refreshed: [], kept: [], changed: false };

  // --- ID Safestara ---------------------------------------------------------
  const patch: Partial<typeof objects.$inferInsert> = {};
  const incomingId = parsed.public.cmaExternalId;
  if (incomingId !== null && obj.cmaExternalId !== incomingId) {
    const taken = dbx
      .select({ id: objects.id })
      .from(objects)
      .where(and(eq(objects.cmaExternalId, incomingId), ne(objects.id, objectId)))
      .get();
    if (taken) {
      result.kept.push({ field: "cmaExternalId", reason: "id-conflict" });
    } else if (obj.cmaExternalId === null) {
      patch.cmaExternalId = incomingId;
      result.filled.push("cmaExternalId");
    } else if (overwrite) {
      patch.cmaExternalId = incomingId;
      result.refreshed.push("cmaExternalId");
    } else {
      result.kept.push({ field: "cmaExternalId", reason: "id-differs" });
    }
  }

  // --- pola jawne -----------------------------------------------------------
  const prevHashes = parseHashes(obj.cmaImportHashes);
  const nextHashes: Record<string, string> = { ...prevHashes };
  for (const f of CMA_PUBLIC_TEXT_FIELDS) {
    const incoming = parsed.public[f];
    if (incoming === null || incoming === undefined) continue;
    nextHashes[f] = fp(incoming);
    const d = decide(obj[f], incoming, prevHashes[f], overwrite);
    if (d === "fill" || d === "refresh") {
      patch[f] = incoming;
      (d === "fill" ? result.filled : result.refreshed).push(f);
    } else if (d === "keep") {
      result.kept.push({ field: f, reason: "manual" });
    }
  }
  const publicChanged = Object.keys(patch).length > 0;
  // Ponowny import tych samych danych NIE pisze nic (ani odcisków, ani `cma_synced_at`) —
  // importery sprawdzają idempotencję („drugi --apply = 0 zmian”) porównaniem całych wierszy.
  if (publicChanged || !sameHashes(prevHashes, nextHashes)) {
    dbx
      .update(objects)
      .set({
        ...patch,
        cmaImportHashes: JSON.stringify(nextHashes),
        cmaSyncedAt: now,
        ...(publicChanged ? { updatedAt: now } : {}),
      })
      .where(eq(objects.id, objectId))
      .run();
  }

  // --- pola wrażliwe --------------------------------------------------------
  const existing = dbx.select().from(objectCmaSecure).where(eq(objectCmaSecure.objectId, objectId)).get();
  const incomingSecure: Record<"authorizedPersons" | CmaSecureTextField, string | null> = {
    authorizedPersons: serializePersons(parsed.secure.authorizedPersons),
    devicesWithSim: parsed.secure.devicesWithSim,
    extraData3: parsed.secure.extraData3,
    extraData4: parsed.secure.extraData4,
    extraData5: parsed.secure.extraData5,
  };
  const prevSecureHashes = parseHashes(existing?.importHashes);
  const nextSecureHashes: Record<string, string> = { ...prevSecureHashes };
  const securePatch: Partial<typeof objectCmaSecure.$inferInsert> = {};
  for (const [f, incoming] of Object.entries(incomingSecure) as [keyof typeof incomingSecure, string | null][]) {
    if (incoming === null) continue;
    nextSecureHashes[f] = fp(incoming);
    const d = decide(existing ? existing[f] : null, incoming, prevSecureHashes[f], overwrite);
    if (d === "fill" || d === "refresh") {
      securePatch[f] = incoming;
      (d === "fill" ? result.filled : result.refreshed).push(`secure.${f}`);
    } else if (d === "keep") {
      result.kept.push({ field: `secure.${f}`, reason: "manual" });
    }
  }
  const secureChanged = Object.keys(securePatch).length > 0;
  if (!existing) {
    if (secureChanged) {
      dbx
        .insert(objectCmaSecure)
        .values({ objectId, ...securePatch, importHashes: JSON.stringify(nextSecureHashes), createdAt: now, updatedAt: now })
        .run();
    }
  } else if (secureChanged || !sameHashes(prevSecureHashes, nextSecureHashes)) {
    dbx
      .update(objectCmaSecure)
      .set({
        ...securePatch,
        importHashes: JSON.stringify(nextSecureHashes),
        ...(secureChanged ? { updatedAt: now, updatedBy: null } : {}),
      })
      .where(eq(objectCmaSecure.objectId, objectId))
      .run();
  }

  result.changed = publicChanged || secureChanged;
  if (result.changed) {
    dbx
      .insert(objectHistory)
      .values({
        objectId,
        action: "cma_sync",
        description: `Dane z CMA: uzupełniono ${result.filled.length}, odświeżono ${result.refreshed.length} pól`,
        // Tylko NAZWY pól — wartości wrażliwe nie mogą trafić do historii.
        newValue: JSON.stringify({ filled: result.filled, refreshed: result.refreshed, kept: result.kept.map((k) => k.field) }),
        changedBy: "import CMA",
      })
      .run();
  }
  return result;
}

// ---------------------------------------------------------------------------
// Odczyt / ręczny zapis danych wrażliwych (API)
// ---------------------------------------------------------------------------

const mask = (v: string | null | undefined) => (v === null || v === undefined || v === "" ? null : CMA_MASK);

/** Dane wrażliwe obiektu; `reveal: false` → każda niepusta wartość = „••••”. Brak wiersza → null. */
export function readObjectCmaSecure(dbx: DbOrTx, objectId: number, reveal: boolean): CmaSecureView | null {
  const row = dbx.select().from(objectCmaSecure).where(eq(objectCmaSecure.objectId, objectId)).get();
  if (!row) return null;
  const persons = deserializePersons(row.authorizedPersons);
  if (reveal) {
    return {
      masked: false,
      authorizedPersons: persons,
      devicesWithSim: row.devicesWithSim,
      extraData3: row.extraData3,
      extraData4: row.extraData4,
      extraData5: row.extraData5,
      updatedAt: row.updatedAt,
    };
  }
  return {
    masked: true,
    authorizedPersons: persons.map((p) => ({
      order: p.order,
      person: mask(p.person),
      phone: mask(p.phone),
      password: mask(p.password),
      duressPassword: mask(p.duressPassword),
    })),
    devicesWithSim: mask(row.devicesWithSim),
    extraData3: mask(row.extraData3),
    extraData4: mask(row.extraData4),
    extraData5: mask(row.extraData5),
    updatedAt: row.updatedAt,
  };
}

/** Krótkie podsumowanie do `GET /objects/:id` — bez żadnych wartości. */
export function cmaSecureSummary(dbx: DbOrTx, objectId: number): { exists: boolean; personCount: number } {
  const row = dbx
    .select({ persons: objectCmaSecure.authorizedPersons })
    .from(objectCmaSecure)
    .where(eq(objectCmaSecure.objectId, objectId))
    .get();
  return { exists: !!row, personCount: row ? deserializePersons(row.persons).length : 0 };
}

export class CmaInputError extends Error {}

const MAX_TEXT = 20000;

function inputText(v: unknown, label: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new CmaInputError(`${label}: oczekiwano tekstu`);
  if (v.length > MAX_TEXT) throw new CmaInputError(`${label}: za długie (max ${MAX_TEXT} znaków)`);
  const s = v.replace(/\r\n?/g, "\n").trim();
  return s === "" ? null : s;
}

/**
 * Walidacja body `PUT /objects/:id/cma-secure`. Pola nieobecne w body → bez
 * zmian (undefined); `null`/"" → czyści. Rzuca `CmaInputError` (400).
 */
export function parseCmaSecureInput(body: unknown): Partial<CmaSecureFields> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new CmaInputError("Nieprawidłowe dane");
  const b = body as Record<string, unknown>;
  const out: Partial<CmaSecureFields> = {};
  if (b.authorizedPersons !== undefined) {
    if (b.authorizedPersons === null) out.authorizedPersons = [];
    else if (!Array.isArray(b.authorizedPersons)) throw new CmaInputError("Osoby upoważnione: oczekiwano listy");
    else if (b.authorizedPersons.length > 200) throw new CmaInputError("Osoby upoważnione: za dużo pozycji");
    else {
      const list: CmaAuthorizedPerson[] = [];
      b.authorizedPersons.forEach((raw, i) => {
        if (!raw || typeof raw !== "object") throw new CmaInputError(`Osoba ${i + 1}: nieprawidłowa pozycja`);
        const r = raw as Record<string, unknown>;
        const p: CmaAuthorizedPerson = {
          order: i + 1,
          person: inputText(r.person, `Osoba ${i + 1}`),
          phone: inputText(r.phone, `Telefon ${i + 1}`),
          password: inputText(r.password, `Hasło ${i + 1}`),
          duressPassword: inputText(r.duressPassword, `Hasło pod przymusem ${i + 1}`),
        };
        if (p.person || p.phone || p.password || p.duressPassword) list.push(p);
      });
      // Kolejność z formularza = nowa numeracja (bez dziur).
      out.authorizedPersons = list.map((p, i) => ({ ...p, order: i + 1 }));
    }
  }
  const labels: Record<CmaSecureTextField, string> = {
    devicesWithSim: "Urządzenia z kartą SIM",
    extraData3: "Dane dodatkowe 3",
    extraData4: "Dane dodatkowe 4",
    extraData5: "Dane dodatkowe 5",
  };
  for (const f of CMA_SECURE_TEXT_FIELDS) {
    if (b[f] !== undefined) out[f] = inputText(b[f], labels[f]);
  }
  return out;
}

/**
 * Ręczny zapis danych wrażliwych (z formularza). Nie rusza odcisków importu —
 * dzięki temu kolejny import rozpozna zmianę jako ręczną i jej nie nadpisze.
 * Historia: wpis `cma_secure_updated` z NAZWAMI pól, bez wartości.
 * Zwraca listę zmienionych pól.
 */
export function writeObjectCmaSecure(
  dbx: DbOrTx,
  objectId: number,
  input: Partial<CmaSecureFields>,
  user: { id: number; displayName?: string | null; email?: string | null } | null
): string[] {
  const existing = dbx.select().from(objectCmaSecure).where(eq(objectCmaSecure.objectId, objectId)).get();
  const patch: Partial<typeof objectCmaSecure.$inferInsert> = {};
  const changed: string[] = [];
  if (input.authorizedPersons !== undefined) {
    const v = serializePersons(input.authorizedPersons);
    if (v !== (existing?.authorizedPersons ?? null)) {
      patch.authorizedPersons = v;
      changed.push("authorizedPersons");
    }
  }
  for (const f of CMA_SECURE_TEXT_FIELDS) {
    const v = input[f];
    if (v === undefined) continue;
    if (v !== (existing?.[f] ?? null)) {
      patch[f] = v;
      changed.push(f);
    }
  }
  if (changed.length === 0) return changed;
  const now = new Date().toISOString();
  if (existing) {
    dbx
      .update(objectCmaSecure)
      .set({ ...patch, updatedAt: now, updatedBy: user?.id ?? null })
      .where(eq(objectCmaSecure.objectId, objectId))
      .run();
  } else {
    dbx
      .insert(objectCmaSecure)
      .values({ objectId, ...patch, updatedBy: user?.id ?? null, createdAt: now, updatedAt: now })
      .run();
  }
  dbx
    .insert(objectHistory)
    .values({
      objectId,
      action: "cma_secure_updated",
      description: "Zmieniono dane wrażliwe CMA (osoby upoważnione / hasła)",
      newValue: JSON.stringify({ fields: changed }),
      changedBy: user ? user.displayName || user.email || `#${user.id}` : null,
    })
    .run();
  return changed;
}

/** Usuwa z wiersza obiektu pola techniczne, których API nie wystawia. */
export function stripCmaInternal<T extends { cmaImportHashes?: unknown }>(row: T): Omit<T, "cmaImportHashes"> {
  const { cmaImportHashes: _h, ...rest } = row;
  return rest;
}
