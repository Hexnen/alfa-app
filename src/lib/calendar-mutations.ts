/**
 * Mutacje kalendarza — walidacja wejścia (parseInput), tworzenie, pełna aktualizacja (z propagacją
 * na serię), przesunięcie, soft delete, przywrócenie + wpisy activity_log. Jedyne miejsce z tą
 * logiką: trasy (src/routes/calendar.ts) i asystent (POST /assistant/apply-changes) wołają te
 * funkcje wewnątrz własnej transakcji. `MutationCtx.summarySuffix` dopisuje „(przez asystenta)”
 * do KAŻDEGO wpisu activity_log wykonanej zmiany — bez duplikowania logiki logowania.
 *
 * better-sqlite3 jest synchroniczny — wszystkie funkcje są synchroniczne i rzucają ApiError.
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import {
  CALENDAR_EVENT_TYPES,
  CALENDAR_EVENT_STATUSES,
  CALENDAR_SERIES_FREQS,
  CALENDAR_BILLINGS,
  CALENDAR_DEPARTMENTS,
  DEPARTMENT_EVENT_TYPES,
  type CalendarBilling,
  type CalendarDepartment,
  type CalendarEvent as CalendarEventRow,
  type CalendarEventType,
  type CalendarEventStatus,
  type CalendarSeriesFreq,
  type CalendarEventNote as CalendarEventNoteRow,
  type CalendarNoteSource,
  CALENDAR_NOTE_MAX,
} from "../db/schema.js";
import { logActivity, logFieldDiffs, userLabelOf, type ActivityUser, type DbOrTx, type Tx } from "./activity-log.js";
import { onEventCreated, onEventDeleted, onEventRestored, onEventUpdated } from "./calendar-realizations.js";
import { briefTextOf, noteEventLinks, noteOfRow, noteWithAttachments, type Note } from "./calendar-queries.js";
import type { MsgMail } from "./outlook-msg.js";
import { attachmentOfRow, type AttachmentRowInput } from "./calendar-attachments.js";
import { expandOccurrences, describeRule, shiftLocal, diffMinutes, type RecurrenceRule } from "./calendar-recurrence.js";
import { ApiError, BILLING_HIDDEN_TYPES, BILLING_LABELS, PROTOCOL_TYPES, STATUS_LABELS, TECHNIK_PUSH_TYPES, TYPE_LABELS } from "./calendar-labels.js";
import { queueTechnicianPush, type PushCollapse } from "./push.js";
import { rememberEventTechnicians } from "./calendar-live.js";
import { mentionKeys } from "./note-mentions.js";
import { leadTitleById, touchLead } from "./sales-leads.js";
import { zonedParts, zonedToday } from "./tz.js";

export const CALENDAR_ENTITY = "calendar_event";

/** Kto i „czym” wykonuje zmianę (suffix trafia do summary każdego wpisu activity_log). */
export interface MutationCtx {
  user: ActivityUser & { id: number; role?: string | null };
  summarySuffix?: string | null;
  /**
   * Snapshot etykiety autora do `calendar_events.updated_by_label` (migracja 0119).
   * Ustawia go tylko zapis spod linku udostępnienia (`shareMutationCtx`): `user.id`
   * to wtedy twórca linku (FK), a autorem jest „<odbiorca> (link)”. Brak = `NULL`,
   * czyli etykieta z joinu po `updated_by` (zwykły użytkownik).
   */
  actorLabel?: string | null;
}

/**
 * Kolumny „kto zmienił” wydarzenia — ZAWSZE razem: `updated_by` i snapshot
 * `updated_by_label`. Zwykła zmiana zeruje snapshot, więc etykieta wraca do joinu.
 */
export function editorCols(ctx: MutationCtx): { updatedBy: number; updatedByLabel: string | null } {
  return { updatedBy: ctx.user.id, updatedByLabel: ctx.actorLabel ?? null };
}

/** ISO z „Z” albo z offsetem — chwila absolutna, nie lokalny zapis kalendarza. */
const ABSOLUTE_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/** "2026-09-12T08:00" → "12.09.2026 08:00"; "2026-09-12" → "12.09.2026". */
export function fmtDate(s: string | null | undefined): string {
  if (!s) return "—";
  // `started_at`/`finished_at` z panelu technika to ISO UTC, a nie lokalny zapis
  // kalendarza — obcięcie go tekstem pokazywało w dzienniku godzinę UTC
  // („rozpoczęcie prac: 11:33” zamiast 13:33). Przeliczamy do strefy firmy.
  if (ABSOLUTE_ISO_RE.test(s)) {
    const p = zonedParts(new Date(s));
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(p.d)}.${pad(p.m)}.${p.y} ${pad(p.hh)}:${pad(p.mm)}`;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(s);
  if (!m) return s;
  const d = `${m[3]}.${m[2]}.${m[1]}`;
  return m[4] ? `${d} ${m[4]}:${m[5]}` : d;
}

// ---------------------------------------------------------------------------
// Walidacja wejścia
// ---------------------------------------------------------------------------

export interface ParsedInput {
  /**
   * Dział wiersza — decyduje o dozwolonych typach, o tym, kogo się przypisuje
   * (technicy vs handlowcy), i o widoczności (src/lib/calendar-scope.ts).
   * Domyślnie „technical”; PUT nie może go zmienić.
   */
  department: CalendarDepartment;
  type: CalendarEventType;
  title: string;
  description: string | null;
  location: string | null;
  startAt: string;
  endAt: string;
  allDay: boolean;
  status: CalendarEventStatus;
  objectId: number | null;
  orderId: number | null;
  /**
   * Powiązana realizacja. `undefined` = pole NIE zostało przysłane — PUT zachowuje dotychczasowe
   * powiązanie (realizacja powstaje automatycznie po stronie serwera, więc brak pola w body nie
   * może jej odpinać); `null` = jawne odpięcie.
   */
  realizationId: number | null | undefined;
  /**
   * Jawne przełączenie „automatyczna realizacja” (opcjonalne pole `realizationOptout` w body).
   * `undefined` = wylicz z `realizationId`: ręczne odpięcie istniejącej realizacji ustawia opt-out,
   * ręczne podpięcie go zdejmuje.
   */
  realizationOptout: boolean | undefined;
  /** Rozliczenie (null = nie dotyczy); zawsze null dla typów z BILLING_HIDDEN_TYPES. */
  billing: CalendarBilling | null;
  /** Jawnie przypięty protokół (null = protokół realizacji / brak). */
  protocolId: number | null;
  /** Jawnie przypięta wycena (null = wycena realizacji / brak). */
  quoteId: number | null;
  technicianIds: number[];
  /** Przypisani handlowcy (tylko dział handlowy; techniczny ma zawsze pustą listę). */
  salespersonIds: number[];
  /** Szansa sprzedaży, do której należy aktywność (tylko dział handlowy). */
  leadId: number | null;
  /** Osoba kontaktowa (tylko dział handlowy; musi należeć do szansy lub jej kontrahenta). */
  contactId: number | null;
  recurrence: RecurrenceRule | null;
  /**
   * Tylko dla type = "notatka": notatka, na którą wskazuje kafelek (wymagana). Dla pozostałych
   * typów zawsze null — notatki-kafelka nie da się zrobić z „niczego”.
   */
  noteId: number | null;
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export function isValidCalendarDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(s);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1) return false;
  if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return false;
  if (m[4] && (+m[4] > 23 || +m[5] > 59)) return false;
  return true;
}

/** Normalizuje datę do formatu kontraktu (all-day: YYYY-MM-DD, inaczej YYYY-MM-DDTHH:MM). */
export function normDate(raw: unknown, allDay: boolean, field: string): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new ApiError(400, `Pole ${field} jest wymagane`);
  }
  let s = raw.trim();
  if (allDay) {
    s = s.slice(0, 10);
    if (!DATE_RE.test(s) || !isValidCalendarDate(s)) {
      throw new ApiError(400, `Pole ${field}: oczekiwano daty YYYY-MM-DD`);
    }
  } else {
    // Akceptujemy też "YYYY-MM-DDTHH:MM:SS" i "YYYY-MM-DD HH:MM" — ucinamy do minut.
    s = s.replace(" ", "T").slice(0, 16);
    if (DATE_RE.test(s)) s = `${s}T00:00`;
    if (!DATETIME_RE.test(s) || !isValidCalendarDate(s)) {
      throw new ApiError(400, `Pole ${field}: oczekiwano daty YYYY-MM-DDTHH:MM`);
    }
  }
  return s;
}

function optInt(raw: unknown, field: string): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new ApiError(400, `Pole ${field}: nieprawidłowy identyfikator`);
  return n;
}

/** Opcjonalny bool: pole nieprzysłane / null → undefined (bez zmian). */
function optBool(raw: unknown, field: string): boolean | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  if (raw === true || raw === 1 || raw === "1" || raw === "true") return true;
  if (raw === false || raw === 0 || raw === "0" || raw === "false") return false;
  throw new ApiError(400, `Pole ${field}: oczekiwano true/false`);
}

function optText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  return s === "" ? null : s;
}

function parseRecurrence(raw: unknown): RecurrenceRule | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") throw new ApiError(400, "Pole recurrence: nieprawidłowy format");
  const r = raw as Record<string, unknown>;
  if (!CALENDAR_SERIES_FREQS.includes(r.freq as CalendarSeriesFreq)) {
    throw new ApiError(400, `Pole recurrence.freq: dozwolone ${CALENDAR_SERIES_FREQS.join(", ")}`);
  }
  const interval = r.interval == null || r.interval === "" ? 1 : Number(r.interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > 52) {
    throw new ApiError(400, "Pole recurrence.interval: liczba całkowita 1–52");
  }
  let until: string | null = null;
  if (r.until != null && r.until !== "") {
    until = String(r.until).slice(0, 10);
    if (!DATE_RE.test(until) || !isValidCalendarDate(until)) {
      throw new ApiError(400, "Pole recurrence.until: oczekiwano daty YYYY-MM-DD");
    }
  }
  let count: number | null = null;
  if (r.count != null && r.count !== "") {
    count = Number(r.count);
    if (!Number.isInteger(count) || count < 1 || count > 200) {
      throw new ApiError(400, "Pole recurrence.count: liczba całkowita 1–200");
    }
  }
  if (until && count) throw new ApiError(400, "Pole recurrence: podaj until albo count, nie oba");
  return { freq: r.freq as CalendarSeriesFreq, interval, until, count };
}

/** Walidacja CalendarEventInput (bez sprawdzania istnienia referencji — to w transakcji: assertRefs).
 *  Reużywana 1:1 przez narzędzia asystenta (propose_event, propose_changes). */
export function parseInput(body: unknown): ParsedInput {
  if (!body || typeof body !== "object") throw new ApiError(400, "Nieprawidłowe dane wejściowe");
  const b = body as Record<string, unknown>;

  // Dział ustala resztę reguł, więc czytamy go PRZED typem.
  let department: CalendarDepartment = "technical";
  if (b.department != null && b.department !== "") {
    if (!CALENDAR_DEPARTMENTS.includes(b.department as CalendarDepartment)) {
      throw new ApiError(400, `Pole department: dozwolone ${CALENDAR_DEPARTMENTS.join(", ")}`);
    }
    department = b.department as CalendarDepartment;
  }
  const isSales = department === "handlowy";

  if (!CALENDAR_EVENT_TYPES.includes(b.type as CalendarEventType)) {
    throw new ApiError(400, `Pole type: dozwolone ${CALENDAR_EVENT_TYPES.join(", ")}`);
  }
  const type = b.type as CalendarEventType;
  // Typy są rozłączne per dział (poza wspólnymi wizja/urlop/notatka) — wydarzenie
  // handlowe „montaż” albo techniczne „telefon” to zawsze pomyłka klienta.
  if (!DEPARTMENT_EVENT_TYPES[department].includes(type)) {
    throw new ApiError(400, `Pole type: w dziale ${department} dozwolone ${DEPARTMENT_EVENT_TYPES[department].join(", ")}`);
  }
  const isUrlop = type === "urlop";
  // Kafelek notatki: tytuł, daty, technicy i reszta są WYMUSZANE (patrz niżej) — z ciała
  // liczą się tylko `noteId`, `startAt` i `status`.
  const isNote = type === "notatka";
  const noteId = isNote ? optInt(b.noteId, "noteId") : null;
  /*
   * NOTATKA SZANSY (K5 karty szansy, 2026-11-28): w dziale handlowym notatka bez `noteId`,
   * ale przypięta do szansy (`leadId`), jest SAMODZIELNYM wpisem — treść w tytule i opisie,
   * cały dzień, bez serii. Kompozytor „Co ustaliłeś?” na karcie szansy zapisuje tak typ
   * „Notatka” (dawniej jako wykonane „zadanie”). Poza tym przypadkiem notatka nadal musi
   * wskazywać istniejącą notatkę innego wydarzenia.
   */
  const leadNote = isNote && noteId == null && isSales && b.leadId != null && b.leadId !== "";
  const title = typeof b.title === "string" ? b.title.trim() : "";
  // Urlop/notatka: tytuł opcjonalny (generowany w transakcji — z nazwiska technika / treści notatki)
  if (!title && !isUrlop && (!isNote || leadNote)) throw new ApiError(400, "Tytuł jest wymagany");
  if (title.length > 300) throw new ApiError(400, "Tytuł jest za długi (max 300 znaków)");

  if (isNote && noteId == null && !leadNote) throw new ApiError(400, "Wydarzenie typu notatka wymaga wskazania notatki (pole noteId)");

  // Urlop: domyślnie cały dzień (chyba że klient jawnie poda allDay=false). Notatka: ZAWSZE cały dzień.
  const allDay = isNote
    ? true
    : isUrlop
      ? !(b.allDay === false || b.allDay === 0 || b.allDay === "0" || b.allDay === "false")
      : b.allDay === true || b.allDay === 1 || b.allDay === "1" || b.allDay === "true";
  const startAt = normDate(b.startAt, allDay, "startAt");
  let endAt = normDate(b.endAt ?? b.startAt, allDay, "endAt");
  // Notatka zajmuje dokładnie jeden dzień — koniec liczymy sami, cokolwiek przyszło w ciele.
  if (isNote) endAt = shiftLocal(startAt, 24 * 60, true);
  if (allDay) {
    // end EXCLUSIVE: 1-dniowy event = start 12.09, end 13.09
    if (endAt === startAt) endAt = shiftLocal(startAt, 24 * 60, true);
    if (endAt < startAt) throw new ApiError(400, "Data końca nie może być wcześniejsza niż początek");
  } else if (endAt <= startAt) {
    throw new ApiError(400, "Koniec musi być późniejszy niż początek");
  }

  let status: CalendarEventStatus = "planned";
  if (b.status != null && b.status !== "") {
    if (!CALENDAR_EVENT_STATUSES.includes(b.status as CalendarEventStatus)) {
      throw new ApiError(400, `Pole status: dozwolone ${CALENDAR_EVENT_STATUSES.join(", ")}`);
    }
    status = b.status as CalendarEventStatus;
  }

  // Przypisania są ROZŁĄCZNE wg działu: techniczny nie zna handlowców i odwrotnie.
  let technicianIds: number[] = [];
  if (b.technicianIds != null && !isNote && !isSales) {
    if (!Array.isArray(b.technicianIds)) throw new ApiError(400, "Pole technicianIds: oczekiwano tablicy");
    technicianIds = [...new Set(b.technicianIds.map((x) => optInt(x, "technicianIds")!))];
  }
  let salespersonIds: number[] = [];
  if (b.salespersonIds != null && (!isNote || leadNote) && isSales) {
    if (!Array.isArray(b.salespersonIds)) throw new ApiError(400, "Pole salespersonIds: oczekiwano tablicy");
    salespersonIds = [...new Set(b.salespersonIds.map((x) => optInt(x, "salespersonIds")!))];
  }
  // Urlop musi mieć KOGO dotyczyć — w każdym dziale swojego.
  if (isUrlop && isSales && salespersonIds.length === 0) throw new ApiError(400, "Urlop wymaga wskazania handlowca");
  if (isUrlop && !isSales && technicianIds.length === 0) throw new ApiError(400, "Urlop wymaga wskazania technika");

  let billing: CalendarBilling | null = null;
  // Dział handlowy niczego nie rozlicza — rozliczenie, protokół, wycena i realizacja
  // są tam bez sensu i lecą do kosza już na wejściu (patrz `return` niżej).
  if (b.billing != null && b.billing !== "" && !isSales && !BILLING_HIDDEN_TYPES.includes(type)) {
    if (!CALENDAR_BILLINGS.includes(b.billing as CalendarBilling)) {
      throw new ApiError(400, `Pole billing: dozwolone ${CALENDAR_BILLINGS.join(", ")} albo null`);
    }
    billing = b.billing as CalendarBilling;
  }

  // Notatka: obiekt/zlecenie kopiujemy ze źródłowego wydarzenia w transakcji, reszta odpada.
  // Notatka szansy nie ma źródła — jej szansa, kontakt i obiekt przychodzą z ciała.
  const noRefs = isUrlop || (isNote && !leadNote);
  return {
    department,
    type,
    title,
    description: isNote && !leadNote ? null : optText(b.description),
    // Urlop nie dotyczy obiektu ani lokalizacji — ignorujemy te pola
    location: noRefs ? null : optText(b.location),
    startAt,
    endAt,
    allDay,
    status,
    objectId: noRefs ? null : optInt(b.objectId, "objectId"),
    orderId: noRefs ? null : optInt(b.orderId, "orderId"),
    realizationId: noRefs || isSales ? null : "realizationId" in b ? optInt(b.realizationId, "realizationId") : undefined,
    realizationOptout: isNote || isSales ? undefined : optBool(b.realizationOptout, "realizationOptout"),
    billing,
    protocolId: noRefs || isSales ? null : optInt(b.protocolId, "protocolId"),
    quoteId: noRefs || isSales ? null : optInt(b.quoteId, "quoteId"),
    technicianIds,
    salespersonIds,
    // Szansa i kontakt istnieją WYŁĄCZNIE w dziale handlowym; urlop i kafelek notatki
    // ich nie dotyczą (kafelek dziedziczy je ze źródła w transakcji).
    leadId: isSales && !noRefs ? optInt(b.leadId, "leadId") : null,
    contactId: isSales && !noRefs ? optInt(b.contactId, "contactId") : null,
    recurrence: isNote ? null : parseRecurrence(b.recurrence),
    noteId,
  };
}

/**
 * Sprawdza istnienie referencji (obiekt, zlecenie, realizacja, technicy). Rzuca ApiError.
 * `excludeEventId` — edytowane wydarzenie (jego własna realizacja nie jest „zajęta”).
 */
export function assertRefs(tx: DbOrTx, input: ParsedInput, excludeEventId: number | null = null) {
  if (input.type === "notatka") {
    // Bez `noteId` wolno tylko notatce szansy (dział handlowy + szansa — patrz parseInput).
    if (input.noteId == null) {
      if (input.department !== "handlowy" || input.leadId == null) {
        throw new ApiError(400, "Wydarzenie typu notatka wymaga wskazania notatki (pole noteId)");
      }
    } else {
      // Rzuca 400, gdy notatka nie istnieje / jest skasowana / jej wydarzenie jest kafelkiem notatki.
      loadNoteSource(tx, input.noteId);
    }
  }
  if (input.objectId != null) {
    const o = tx.select({ id: schema.objects.id }).from(schema.objects).where(eq(schema.objects.id, input.objectId)).get();
    if (!o) throw new ApiError(400, `Obiekt #${input.objectId} nie istnieje`);
  }
  if (input.orderId != null) {
    const o = tx.select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.id, input.orderId)).get();
    if (!o) throw new ApiError(400, `Zlecenie #${input.orderId} nie istnieje`);
  }
  if (input.realizationId != null) {
    const r = tx.select({ id: schema.realizations.id }).from(schema.realizations).where(eq(schema.realizations.id, input.realizationId)).get();
    if (!r) throw new ApiError(400, `Realizacja #${input.realizationId} nie istnieje`);
    // Realizacja ↔ wydarzenie 1:1 (unikalny indeks częściowy) — czytelny 400 zamiast 500 z UNIQUE.
    const taken = tx
      .select({ id: schema.calendarEvents.id, title: schema.calendarEvents.title })
      .from(schema.calendarEvents)
      .where(
        excludeEventId != null
          ? and(eq(schema.calendarEvents.realizationId, input.realizationId), ne(schema.calendarEvents.id, excludeEventId))
          : eq(schema.calendarEvents.realizationId, input.realizationId)
      )
      .get();
    if (taken) throw new ApiError(400, `Realizacja #${input.realizationId} jest już podpięta do wydarzenia #${taken.id} („${taken.title}”)`);
  }
  if (input.protocolId != null) {
    const p = tx.select({ id: schema.protocols.id }).from(schema.protocols).where(eq(schema.protocols.id, input.protocolId)).get();
    if (!p) throw new ApiError(400, `Protokół #${input.protocolId} nie istnieje`);
  }
  if (input.quoteId != null) {
    const q = tx.select({ id: schema.quotes.id }).from(schema.quotes).where(eq(schema.quotes.id, input.quoteId)).get();
    if (!q) throw new ApiError(400, `Wycena #${input.quoteId} nie istnieje`);
  }
  if (input.technicianIds.length > 0) {
    const found = tx
      .select({ id: schema.technicians.id })
      .from(schema.technicians)
      .where(inArray(schema.technicians.id, input.technicianIds))
      .all()
      .map((t) => t.id);
    const missing = input.technicianIds.filter((id) => !found.includes(id));
    if (missing.length > 0) throw new ApiError(400, `Technik #${missing.join(", #")} nie istnieje`);
  }
  if (input.salespersonIds.length > 0) {
    const found = tx
      .select({ id: schema.salespeople.id })
      .from(schema.salespeople)
      .where(inArray(schema.salespeople.id, input.salespersonIds))
      .all()
      .map((s) => s.id);
    const missing = input.salespersonIds.filter((id) => !found.includes(id));
    if (missing.length > 0) throw new ApiError(400, `Handlowiec #${missing.join(", #")} nie istnieje`);
  }
  let lead: { id: number; contractorId: number | null; deletedAt: string | null } | undefined;
  if (input.leadId != null) {
    lead = tx
      .select({ id: schema.leads.id, contractorId: schema.leads.contractorId, deletedAt: schema.leads.deletedAt })
      .from(schema.leads)
      .where(eq(schema.leads.id, input.leadId))
      .get();
    if (!lead) throw new ApiError(400, `Szansa #${input.leadId} nie istnieje`);
    if (lead.deletedAt) throw new ApiError(400, `Szansa #${input.leadId} jest usunięta`);
  }
  if (input.contactId != null) {
    const contact = tx
      .select({ id: schema.contacts.id, contractorId: schema.contacts.contractorId, leadId: schema.contacts.leadId })
      .from(schema.contacts)
      .where(eq(schema.contacts.id, input.contactId))
      .get();
    if (!contact) throw new ApiError(400, `Osoba kontaktowa #${input.contactId} nie istnieje`);
    // Kontakt musi mieć cokolwiek wspólnego ze wskazaną szansą: albo wisi wprost przy
    // niej, albo przy jej kontrahencie. Inaczej wydarzenie zestawiałoby dane dwóch
    // różnych klientów i nikt by tego nie wyłapał.
    if (lead) {
      const belongs = contact.leadId === lead.id || (lead.contractorId != null && contact.contractorId === lead.contractorId);
      if (!belongs) {
        throw new ApiError(400, `Osoba kontaktowa #${input.contactId} nie należy do szansy #${lead.id} ani do jej kontrahenta`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Helpery domenowe (w transakcji)
// ---------------------------------------------------------------------------

/**
 * Dla urlopu bez tytułu generuje „Urlop — Jan Kowalski” (kilka osób: po przecinku).
 * Kogo wpisać, decyduje dział: techniczny bierze techników, handlowy handlowców.
 */
export function resolveTitle(dbx: DbOrTx, input: ParsedInput): string {
  if (input.title || input.type !== "urlop") return input.title;
  const names =
    input.department === "handlowy"
      ? input.salespersonIds.map((id) => salesNameById(dbx, id))
      : input.technicianIds.map((id) => techNameById(dbx, id));
  return `Urlop — ${names.join(", ")}`.slice(0, 300);
}

function techNameById(dbx: DbOrTx, id: number): string {
  const t = dbx
    .select({ firstName: schema.technicians.firstName, lastName: schema.technicians.lastName })
    .from(schema.technicians)
    .where(eq(schema.technicians.id, id))
    .get();
  return t ? `${t.firstName} ${t.lastName}`.trim() : `#${id}`;
}

function salesNameById(dbx: DbOrTx, id: number): string {
  const s = dbx
    .select({ firstName: schema.salespeople.firstName, lastName: schema.salespeople.lastName })
    .from(schema.salespeople)
    .where(eq(schema.salespeople.id, id))
    .get();
  return s ? `${s.firstName} ${s.lastName}`.trim() : `#${id}`;
}

/** Nazwa osoby kontaktowej do wpisu w dzienniku. */
function contactNameById(dbx: DbOrTx, id: number | null): string {
  if (id == null) return "—";
  // identity-ok: id → nazwisko (migawka na opis zmiany), nie nazwisko → id.
  const c = dbx
    .select({ firstName: schema.contacts.firstName, lastName: schema.contacts.lastName })
    .from(schema.contacts)
    .where(eq(schema.contacts.id, id))
    .get(); // identity-ok
  return c ? `${c.firstName} ${c.lastName}`.trim() || `#${id}` : `#${id}`;
}

/** Nazwa obiektu do wpisu w dzienniku — odczyt PO ID, nigdy odwrotnie. */
function objectNameById(dbx: DbOrTx, id: number | null): string {
  if (id == null) return "—";
  // identity-ok: id → nazwa (migawka na opis zmiany), nie nazwa → id.
  const o = dbx.select({ name: schema.objects.name }).from(schema.objects).where(eq(schema.objects.id, id)).get(); // identity-ok
  return o ? o.name : `#${id}`;
}

function protocolNumberById(dbx: DbOrTx, id: number | null): string {
  if (id == null) return "—";
  const p = dbx.select({ number: schema.protocols.number }).from(schema.protocols).where(eq(schema.protocols.id, id)).get();
  return p ? p.number : `#${id}`;
}

function quoteNumberById(dbx: DbOrTx, id: number | null): string {
  if (id == null) return "—";
  const q = dbx.select({ number: schema.quotes.number }).from(schema.quotes).where(eq(schema.quotes.id, id)).get();
  return q ? q.number : `#${id}`;
}

export function currentAssignees(dbx: DbOrTx, eventId: number): number[] {
  return dbx
    .select({ id: schema.calendarEventAssignees.technicianId })
    .from(schema.calendarEventAssignees)
    .where(eq(schema.calendarEventAssignees.eventId, eventId))
    .all()
    .map((r) => r.id);
}

/** Aktualnie przypisani handlowcy (dział handlowy). */
export function currentSalespeople(dbx: DbOrTx, eventId: number): number[] {
  return dbx
    .select({ id: schema.calendarEventSalespeople.salespersonId })
    .from(schema.calendarEventSalespeople)
    .where(eq(schema.calendarEventSalespeople.eventId, eventId))
    .all()
    .map((r) => r.id);
}

/** Ustawia zbiór techników wydarzenia; loguje assigned/unassigned per technik. */
function syncTechnicians(tx: Tx, ev: CalendarEventRow, technicianIds: number[], ctx: MutationCtx) {
  const before = currentAssignees(tx, ev.id);
  const toAdd = technicianIds.filter((id) => !before.includes(id));
  const toRemove = before.filter((id) => !technicianIds.includes(id));
  const base = { entityType: CALENDAR_ENTITY, entityId: ev.id, objectId: ev.objectId, user: ctx.user, summarySuffix: ctx.summarySuffix };
  // Kto BYŁ przypisany — sygnał „na żywo" leci dopiero po commicie, a wtedy wiersza
  // przypisania już nie ma i panel odpiętego technika nie miałby skąd wiedzieć, że
  // zlecenie ma zniknąć z jego listy (src/lib/calendar-live.ts).
  if (toRemove.length > 0) rememberEventTechnicians(ev.id, before);
  for (const id of toRemove) {
    tx.delete(schema.calendarEventAssignees)
      .where(and(eq(schema.calendarEventAssignees.eventId, ev.id), eq(schema.calendarEventAssignees.technicianId, id)))
      .run();
    logActivity(tx, { ...base, action: "unassigned", field: "technician", oldValue: id, newValue: null, summary: `Odpisano technika: ${techNameById(tx, id)}` });
  }
  for (const id of toAdd) {
    tx.insert(schema.calendarEventAssignees).values({ eventId: ev.id, technicianId: id }).run();
    logActivity(tx, { ...base, action: "assigned", field: "technician", oldValue: null, newValue: id, summary: `Przypisano technika: ${techNameById(tx, id)}` });
  }
  return { added: toAdd, removed: toRemove };
}

/** To samo dla handlowców — osobna tabela, ten sam dziennik (assigned/unassigned). */
function syncSalespeople(tx: Tx, ev: CalendarEventRow, salespersonIds: number[], ctx: MutationCtx) {
  const before = currentSalespeople(tx, ev.id);
  const toAdd = salespersonIds.filter((id) => !before.includes(id));
  const toRemove = before.filter((id) => !salespersonIds.includes(id));
  const base = { entityType: CALENDAR_ENTITY, entityId: ev.id, objectId: ev.objectId, user: ctx.user, summarySuffix: ctx.summarySuffix };
  for (const id of toRemove) {
    tx.delete(schema.calendarEventSalespeople)
      .where(and(eq(schema.calendarEventSalespeople.eventId, ev.id), eq(schema.calendarEventSalespeople.salespersonId, id)))
      .run();
    logActivity(tx, { ...base, action: "unassigned", field: "salesperson", oldValue: id, newValue: null, summary: `Odpisano handlowca: ${salesNameById(tx, id)}` });
  }
  for (const id of toAdd) {
    tx.insert(schema.calendarEventSalespeople).values({ eventId: ev.id, salespersonId: id }).run();
    logActivity(tx, { ...base, action: "assigned", field: "salesperson", oldValue: null, newValue: id, summary: `Przypisano handlowca: ${salesNameById(tx, id)}` });
  }
  return { added: toAdd.length, removed: toRemove.length };
}

/**
 * Przypisania obu rodzajów — wołane z jednego miejsca, żeby żadne nie umknęło.
 * Zwraca id DOPISANYCH techników: to oni dostaną push „Nowe zlecenie”.
 */
function syncAssignees(tx: Tx, ev: CalendarEventRow, input: Pick<ParsedInput, "technicianIds" | "salespersonIds">, ctx: MutationCtx): { addedTechnicianIds: number[] } {
  const tech = syncTechnicians(tx, ev, input.technicianIds, ctx);
  syncSalespeople(tx, ev, input.salespersonIds, ctx);
  return { addedTechnicianIds: tech.added };
}

/** Loguje diff pól (bez dat i bez statusu — te mają własne akcje) + moved + status_changed. */
function logEventDiff(tx: Tx, before: CalendarEventRow, after: CalendarEventRow, ctx: MutationCtx) {
  const base = { entityType: CALENDAR_ENTITY, entityId: after.id, objectId: after.objectId, user: ctx.user, summarySuffix: ctx.summarySuffix };
  // Przesunięcie / zmiana czasu
  if (before.startAt !== after.startAt || before.endAt !== after.endAt || before.allDay !== after.allDay) {
    const fromS = before.allDay ? `${fmtDate(before.startAt)} (cały dzień)` : `${fmtDate(before.startAt)}–${fmtDate(before.endAt)}`;
    const toS = after.allDay ? `${fmtDate(after.startAt)} (cały dzień)` : `${fmtDate(after.startAt)}–${fmtDate(after.endAt)}`;
    if (before.startAt !== after.startAt) {
      // Przesunięcie (drag&drop / zmiana daty) — jeden wpis z pełnym opisem
      logActivity(tx, { ...base, action: "moved", field: "start_at", oldValue: before.startAt, newValue: after.startAt, summary: `Przesunięto z ${fromS} na ${toS}` });
    } else {
      // Sam koniec (resize) — osobny wpis z czytelnym opisem
      logActivity(tx, { ...base, action: "moved", field: "end_at", oldValue: before.endAt, newValue: after.endAt, summary: `Zmieniono koniec z ${fmtDate(before.endAt)} na ${fmtDate(after.endAt)}` });
    }
    if (before.allDay !== after.allDay) {
      logActivity(tx, { ...base, action: "updated", field: "all_day", oldValue: before.allDay, newValue: after.allDay, summary: after.allDay ? "Ustawiono: cały dzień" : "Wyłączono: cały dzień" });
    }
  }
  // Status
  if (before.status !== after.status) {
    logActivity(tx, {
      ...base, action: "status_changed", field: "status", oldValue: before.status, newValue: after.status,
      summary: `Zmieniono status: ${STATUS_LABELS[before.status]} → ${STATUS_LABELS[after.status]}`,
    });
  }
  // Pozostałe pola
  logFieldDiffs(tx, {
    ...base,
    before: before as unknown as Record<string, unknown>,
    after: after as unknown as Record<string, unknown>,
    fields: [
      { key: "title", label: "tytuł" },
      { key: "type", label: "typ", format: (v) => TYPE_LABELS[v as CalendarEventType] ?? String(v) },
      { key: "location", label: "lokalizację" },
      { key: "description", label: "opis", format: (v) => (v ? String(v).slice(0, 60) + (String(v).length > 60 ? "…" : "") : "—") },
      { key: "objectId", label: "obiekt", format: (v) => objectNameById(tx, (v as number | null) ?? null) },
      { key: "orderId", label: "zlecenie", format: (v) => (v == null ? "—" : `#${v}`) },
      { key: "realizationId", label: "realizację", format: (v) => (v == null ? "—" : `#${v}`) },
      { key: "realizationOptout", label: "automatyczną realizację", format: (v) => (v ? "wyłączona (ręcznie odpięta)" : "włączona") },
      { key: "billing", label: "rozliczenie", format: (v) => (v == null ? "—" : (BILLING_LABELS[v as CalendarBilling] ?? String(v))) },
      { key: "protocolId", label: "protokół", format: (v) => protocolNumberById(tx, (v as number | null) ?? null) },
      { key: "quoteId", label: "wycenę", format: (v) => quoteNumberById(tx, (v as number | null) ?? null) },
      // Znaczniki z panelu technika — w dzienniku widać, o której ekipa weszła i wyszła.
      { key: "startedAt", label: "rozpoczęcie prac", format: (v) => fmtDate(v as string | null) },
      { key: "finishedAt", label: "zakończenie prac", format: (v) => fmtDate(v as string | null) },
      { key: "leadId", label: "szansę", format: (v) => leadTitleById(tx, (v as number | null) ?? null) },
      { key: "contactId", label: "osobę kontaktową", format: (v) => contactNameById(tx, (v as number | null) ?? null) },
    ],
  });
}

export function getEventRow(dbx: DbOrTx, id: number): CalendarEventRow | undefined {
  return dbx.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, id)).get();
}

// ---------------------------------------------------------------------------
// PUSH DO PANELU TECHNIKA
//
// Zlecenie dorzucone na dziś po południu ma dojść do technika, zanim on sam
// otworzy panel. Zgłoszenia idą przez `queueTechnicianPush` — synchronicznie,
// bez I/O, a faktyczna wysyłka leci dopiero po zamknięciu transakcji
// (src/lib/push.ts). Ani jeden z tych wywołań nie ma prawa opóźnić ani wywalić
// mutacji kalendarza.
//
// CO WYSYŁAMY. To, co technik widzi w panelu: dział techniczny i każdy typ
// poza urlopem (nieobecność, nie robota) oraz kafelkiem notatki. Dział
// handlowy — nigdy, bo panelu technika w ogóle nie dotyczy.
//
// KOMU NIE WYSYŁAMY. Osobie, która sama tę zmianę zrobiła: technik klikający
// „Zakończ" w panelu nie ma dostawać powiadomienia o własnym kliknięciu
// (`excludeUserId` = `ctx.user.id`).
// ---------------------------------------------------------------------------

/** Typy, które w panelu technika są „zleceniem” (TECHNIK_PUSH_TYPES = widoczne minus urlop). */
const PUSH_TYPES = TECHNIK_PUSH_TYPES;

/** Czy o tym wydarzeniu w ogóle powiadamiamy. */
function isPushableEvent(ev: Pick<CalendarEventRow, "department" | "type">): boolean {
  return ev.department === "technical" && PUSH_TYPES.includes(ev.type);
}

/**
 * „dziś 09:00" / „jutro 09:00" / „12.11 09:00". Powiadomienie czyta się z
 * ekranu blokady jednym rzutem oka — pełna data jest tam szumem, dopóki termin
 * mieści się w najbliższych dniach.
 */
function pushWhenLabel(startAt: string, allDay: boolean): string {
  const day = startAt.slice(0, 10);
  const today = zonedToday();
  const tomorrow = shiftLocal(`${today}T00:00`, 24 * 60, false).slice(0, 10);
  const dayLabel = day === today ? "dziś" : day === tomorrow ? "jutro" : fmtDate(day);
  return allDay ? `${dayLabel} (cały dzień)` : `${dayLabel} ${startAt.slice(11, 16)}`;
}

/** „Serwis — Magazyn Sp. z o.o., jutro 09:00” — treść powiadomienia bez tytułu. */
function pushBody(dbx: DbOrTx, ev: CalendarEventRow): string {
  const where = ev.objectId != null ? objectNameById(dbx, ev.objectId) : ev.location || ev.title;
  return `${TYPE_LABELS[ev.type]} — ${where}, ${pushWhenLabel(ev.startAt, ev.allDay)}`;
}

type PushKind = "new" | "moved" | "cancelled";

const PUSH_TITLES: Record<PushKind, string> = {
  new: "Nowe zlecenie",
  moved: "Zmiana terminu",
  cancelled: "Zlecenie odwołane",
};

/** Czasownik do zbiorczego powiadomienia o serii („10 terminów przesunięto”). */
const PUSH_SERIES_VERBS: Record<PushKind, string> = {
  new: "dodano",
  moved: "przesunięto",
  cancelled: "odwołano",
};

/**
 * Opis zwijania dla wydarzenia z serii — jedna operacja na całym cyklu ma
 * dowieźć JEDNO powiadomienie, a nie tyle, ile terminów. Wydarzenie bez serii
 * zwrotu nie dostaje (i leci pojedynczo, jak dotąd).
 */
function seriesCollapseOf(dbx: DbOrTx, kind: PushKind, ev: CalendarEventRow): PushCollapse | undefined {
  if (ev.seriesId == null) return undefined;
  const where = ev.objectId != null ? objectNameById(dbx, ev.objectId) : ev.location || ev.title;
  const label = `${TYPE_LABELS[ev.type]} — ${where}`;
  return {
    key: `series-${ev.seriesId}-${kind}`,
    summary: (count) =>
      `${label}: ${count} ${count === 1 ? "termin" : count < 5 ? "terminy" : "terminów"} ${PUSH_SERIES_VERBS[kind]}`,
  };
}

/**
 * Zgłasza jedno powiadomienie. `guard` sprawdza stan JUŻ PO commicie — gdyby
 * transakcja się wycofała, alert o nieistniejącej zmianie nigdy nie wyjdzie.
 */
function queueJobPush(
  dbx: DbOrTx,
  kind: PushKind,
  ev: CalendarEventRow,
  technicianIds: number[],
  ctx: MutationCtx
): void {
  if (technicianIds.length === 0 || !isPushableEvent(ev)) return;
  const body = pushBody(dbx, ev);
  const eventId = ev.id;
  queueTechnicianPush(
    technicianIds,
    {
      title: PUSH_TITLES[kind],
      body,
      url: `/technik/zlecenie/${eventId}`,
      // Jeden tag na zlecenie: kolejne zmiany terminu podmieniają poprzednie
      // powiadomienie zamiast dokładać nowe.
      tag: `job-${eventId}`,
    },
    {
      excludeUserId: ctx.user.id,
      kind,
      collapse: seriesCollapseOf(dbx, kind, ev),
      guard: () => {
        const row = getEventRow(db, eventId);
        if (!row) return false;
        return kind === "cancelled"
          ? row.deletedAt != null || row.status === "cancelled"
          : row.deletedAt == null && row.status !== "cancelled";
      },
    }
  );
}

/**
 * Wspólne rozstrzygnięcie „co się właściwie stało" dla ścieżek edycji
 * (PUT, drag&drop, Rozpocznij/Zakończ). Kolejność ma znaczenie: odwołanie
 * zjada wszystko inne — nikt nie chce dostać „Nowe zlecenie" o czymś, co tą
 * samą zmianą zostało anulowane.
 */
function queueEventChangePush(
  dbx: DbOrTx,
  before: CalendarEventRow,
  after: CalendarEventRow,
  addedTechnicianIds: number[],
  ctx: MutationCtx
): void {
  if (!isPushableEvent(after)) return;
  const assignees = currentAssignees(dbx, after.id);
  if (assignees.length === 0) return;

  if (after.status === "cancelled" && before.status !== "cancelled") {
    queueJobPush(dbx, "cancelled", after, assignees, ctx);
    return;
  }
  // Dopisani do zlecenia widzą je pierwszy raz — dla nich to nowe zlecenie,
  // niezależnie od tego, czy przy okazji ruszył się termin.
  queueJobPush(dbx, "new", after, addedTechnicianIds, ctx);
  if (before.startAt !== after.startAt) {
    const rest = assignees.filter((id) => !addedTechnicianIds.includes(id));
    queueJobPush(dbx, "moved", after, rest, ctx);
  }
}

// ---------------------------------------------------------------------------
// Kafelki typu „notatka” — wydarzenie WSKAZUJĄCE istniejącą notatkę.
//
// Kafelek powstaje wyłącznie (a) ręcznie z gotowej notatki (`note_mention` = NULL) albo
// (b) ze wzmianki daty w treści notatki (`note_mention` = klucz wzmianki, patrz
// src/lib/note-mentions.ts). Zawsze 1 dzień, allDay, bez techników, serii, rozliczenia,
// realizacji, protokołu i wyceny; `object_id`/`order_id` kopiowane ze źródła, żeby filtry
// po obiekcie działały tak samo jak dla wydarzenia, przy którym notatka wisi.
// ---------------------------------------------------------------------------

/** Ile znaków treści notatki wchodzi do tytułu kafelka. */
const NOTE_TITLE_TEXT_MAX = 60;

export interface NoteEventSource {
  note: CalendarEventNoteRow;
  /** Wydarzenie, przy którym wisi notatka (nigdy typu „notatka”). */
  event: CalendarEventRow;
}

/** Notatka + jej wydarzenie źródłowe albo null, gdy któregoś nie ma / jest skasowane. */
export function findNoteSource(dbx: DbOrTx, noteId: number): NoteEventSource | null {
  const note = getNoteRow(dbx, noteId);
  if (!note || note.deletedAt) return null;
  const event = getEventRow(dbx, note.eventId);
  if (!event || event.deletedAt || event.type === "notatka") return null;
  return { note, event };
}

/** Jak `findNoteSource`, ale z czytelnym 400 zamiast null (walidacja wejścia). */
export function loadNoteSource(dbx: DbOrTx, noteId: number): NoteEventSource {
  const note = getNoteRow(dbx, noteId);
  if (!note || note.deletedAt) throw new ApiError(400, `Notatka #${noteId} nie istnieje`);
  const event = getEventRow(dbx, note.eventId);
  if (!event || event.deletedAt) throw new ApiError(400, `Wydarzenie notatki #${noteId} nie istnieje lub jest usunięte`);
  if (event.type === "notatka") throw new ApiError(400, "Wydarzenie typu notatka nie może być źródłem kolejnej notatki");
  return { note, event };
}

/** Tytuł kafelka: „Notatka: <początek treści>”; pusta treść (sam załącznik) → tytuł źródła. */
export function noteEventTitle(note: Pick<CalendarEventNoteRow, "text">, source: Pick<CalendarEventRow, "title">): string {
  const t = note.text.replace(/\s+/g, " ").trim();
  const body = t ? (t.length > NOTE_TITLE_TEXT_MAX ? `${t.slice(0, NOTE_TITLE_TEXT_MAX - 1)}…` : t) : source.title;
  return `Notatka: ${body}`.slice(0, 300);
}

/** Wstawia kafelek notatki (1 dzień) + wpis „created” w activity_log. Zwraca id. */
function insertNoteEvent(
  tx: DbOrTx,
  p: { note: CalendarEventNoteRow; source: CalendarEventRow; startAt: string; mention: string | null; status?: CalendarEventStatus; ctx: MutationCtx }
): number {
  const ev = tx
    .insert(schema.calendarEvents)
    .values({
      type: "notatka",
      title: noteEventTitle(p.note, p.source),
      description: null,
      location: null,
      startAt: p.startAt,
      endAt: shiftLocal(p.startAt, 24 * 60, true),
      allDay: true,
      status: p.status ?? "planned",
      // Kafelek dziedziczy ze ŹRÓDŁA wszystko, co decyduje o tym, gdzie go widać:
      // dział, obiekt/zlecenie i (dla handlowych) szansę z osobą kontaktową.
      department: p.source.department,
      objectId: p.source.objectId,
      orderId: p.source.orderId,
      leadId: p.source.leadId,
      contactId: p.source.contactId,
      billing: null,
      noteId: p.note.id,
      noteMention: p.mention,
      createdBy: p.ctx.user.id,
      ...editorCols(p.ctx),
    })
    .returning()
    .get();
  logActivity(tx, {
    entityType: CALENDAR_ENTITY, entityId: ev.id, objectId: ev.objectId, user: p.ctx.user, summarySuffix: p.ctx.summarySuffix,
    action: "created",
    summary: p.mention
      ? `Utworzono kafelek notatki ze wzmianki „@${p.mention}” (${fmtDate(ev.startAt)})`
      : `Przypięto notatkę do kalendarza (${fmtDate(ev.startAt)})`,
  });
  return ev.id;
}

/** Soft delete wydarzenia + wpis „deleted” (wspólne dla kafelków notatek). */
function softDeleteEventRow(tx: DbOrTx, ev: CalendarEventRow, ctx: MutationCtx, summary: string): void {
  tx.update(schema.calendarEvents)
    .set({ deletedAt: sql`(datetime('now'))`, ...editorCols(ctx), updatedAt: sql`(datetime('now'))` })
    .where(eq(schema.calendarEvents.id, ev.id))
    .run();
  logActivity(tx, {
    entityType: CALENDAR_ENTITY, entityId: ev.id, objectId: ev.objectId, user: ctx.user, summarySuffix: ctx.summarySuffix,
    action: "deleted", summary,
  });
}

/** Kafelki wskazujące daną notatkę (żywe albo usunięte). */
function noteEventsOfNote(dbx: DbOrTx, noteId: number, deleted = false): CalendarEventRow[] {
  return dbx
    .select()
    .from(schema.calendarEvents)
    .where(
      and(
        eq(schema.calendarEvents.type, "notatka"),
        eq(schema.calendarEvents.noteId, noteId),
        deleted ? isNotNull(schema.calendarEvents.deletedAt) : isNull(schema.calendarEvents.deletedAt)
      )
    )
    .orderBy(asc(schema.calendarEvents.startAt), asc(schema.calendarEvents.id))
    .all();
}

/** Kafelki wskazujące którąkolwiek notatkę danego wydarzenia (żywe albo usunięte). */
function noteEventsOfEvent(dbx: DbOrTx, eventId: number, deleted = false): CalendarEventRow[] {
  return dbx
    .select()
    .from(schema.calendarEvents)
    .where(
      and(
        eq(schema.calendarEvents.type, "notatka"),
        deleted ? isNotNull(schema.calendarEvents.deletedAt) : isNull(schema.calendarEvents.deletedAt),
        sql`${schema.calendarEvents.noteId} IN (SELECT id FROM calendar_event_notes WHERE event_id = ${eventId})`
      )
    )
    .orderBy(asc(schema.calendarEvents.startAt), asc(schema.calendarEvents.id))
    .all();
}

/**
 * Doprowadza kafelki ze wzmianek do stanu zgodnego z treścią notatki (addNote/updateNote,
 * w tej samej transakcji). Kotwica `today` = dziś w strefie aplikacji (src/lib/tz.ts).
 *
 * Klucz nadal w tekście → kafelek ZOSTAJE bez zmiany daty (użytkownik mógł go przeciągnąć);
 * klucz zniknął → soft delete; nowy klucz → nowy kafelek. Kafelków podpiętych RĘCZNIE
 * (`note_mention IS NULL`) synchronizacja nie dotyka.
 */
export function syncNoteMentionEvents(
  tx: DbOrTx,
  note: CalendarEventNoteRow,
  source: CalendarEventRow,
  ctx: MutationCtx,
  today: string = zonedToday()
): { created: number[]; deleted: number[] } {
  const keys = mentionKeys(note.text, today);
  const created: number[] = [];
  const deleted: number[] = [];
  const kept = new Set<string>();
  for (const ev of noteEventsOfNote(tx, note.id).filter((e) => e.noteMention != null)) {
    const key = ev.noteMention!;
    if (keys.has(key)) {
      kept.add(key);
      continue;
    }
    softDeleteEventRow(tx, ev, ctx, `Usunięto kafelek notatki — wzmianka „@${key}” zniknęła z treści`);
    deleted.push(ev.id);
  }
  for (const [key, date] of keys) {
    if (kept.has(key)) continue;
    created.push(insertNoteEvent(tx, { note, source, startAt: date, mention: key, ctx }));
  }
  return { created, deleted };
}

/** Odświeża tytuły żywych kafelków notatki po zmianie jej treści (bez wpisów w dzienniku). */
function refreshNoteEventTitles(tx: DbOrTx, note: CalendarEventNoteRow, source: CalendarEventRow): void {
  const title = noteEventTitle(note, source);
  for (const ev of noteEventsOfNote(tx, note.id)) {
    if (ev.title === title) continue;
    tx.update(schema.calendarEvents)
      .set({ title, updatedAt: sql`(datetime('now'))` })
      .where(eq(schema.calendarEvents.id, ev.id))
      .run();
  }
}

export type Scope = "this" | "future" | "all";
export function parseScope(raw: string | undefined): Scope {
  if (raw === "future" || raw === "all") return raw;
  return "this";
}

/** Rodzeństwo z serii wg scope (bez samego eventu; nie usunięte). */
function seriesSiblings(dbx: DbOrTx, ev: CalendarEventRow, scope: Scope): CalendarEventRow[] {
  if (scope === "this" || ev.seriesId == null) return [];
  const conds = [
    eq(schema.calendarEvents.seriesId, ev.seriesId),
    ne(schema.calendarEvents.id, ev.id),
    isNull(schema.calendarEvents.deletedAt),
  ];
  if (scope === "future") conds.push(gt(schema.calendarEvents.startAt, ev.startAt));
  return dbx.select().from(schema.calendarEvents).where(and(...conds)).orderBy(asc(schema.calendarEvents.startAt)).all();
}

/**
 * Zastosowanie zmian z PUT do jednego wiersza (target lub sibling z deltą dat).
 * `realizationId` NIE propaguje się na rodzeństwo z serii (relacja 1:1 — każde wystąpienie
 * ma własną realizację); sibling zachowuje swoją.
 */
function applyUpdate(
  tx: Tx,
  row: CalendarEventRow,
  input: ParsedInput,
  dates: { startAt: string; endAt: string; allDay: boolean },
  ctx: MutationCtx,
  isTarget = true
): CalendarEventRow {
  // Ręczne „Odepnij” (jawny realizationId: null przy istniejącym powiązaniu) wyłącza automat;
  // ręczne podpięcie realizacji go włącza z powrotem. Jawne pole realizationOptout ma pierwszeństwo.
  const optout = !isTarget
    ? row.realizationOptout
    : input.realizationOptout !== undefined
      ? input.realizationOptout
      : input.realizationId === null && row.realizationId != null
        ? true
        : typeof input.realizationId === "number"
          ? false
          : row.realizationOptout;

  const after = tx
    .update(schema.calendarEvents)
    .set({
      type: input.type,
      title: resolveTitle(tx, input),
      description: input.description,
      location: input.location,
      startAt: dates.startAt,
      endAt: dates.endAt,
      allDay: dates.allDay,
      status: input.status,
      objectId: input.objectId,
      orderId: input.orderId,
      realizationId: isTarget && input.realizationId !== undefined ? input.realizationId : row.realizationId,
      realizationOptout: optout,
      billing: input.billing,
      protocolId: input.protocolId,
      quoteId: input.quoteId,
      leadId: input.leadId,
      contactId: input.contactId,
      ...editorCols(ctx),
      updatedAt: sql`(datetime('now'))`,
    })
    .where(eq(schema.calendarEvents.id, row.id))
    .returning()
    .get();
  logEventDiff(tx, row, after, ctx);
  const { addedTechnicianIds } = syncAssignees(tx, after, input, ctx);
  // Push do panelu technika: nowo dopisani, przesunięty termin, odwołanie.
  queueEventChangePush(tx, row, after, addedTechnicianIds, ctx);
  // Realizacje: utworzenie / synchronizacja / odpięcie wg ustawień (calendar-realizations.ts).
  // `row` (stan sprzed) pozwala wykryć przejście statusu na „wykonane” → wstępne podliczenie.
  onEventUpdated(tx, after, ctx, row);
  if (row.status === "cancelled" && after.status !== "cancelled") reopenProjectRequestOfEvent(tx, after, ctx);   // L5 (J11)
  // Znacznik ruchu na szansie — także na tej, od której wydarzenie właśnie odpięto.
  touchLead(tx, row.leadId);
  touchLead(tx, after.leadId);
  return after;
}

/** Daty siblinga po zastosowaniu delty (start/end osobno) i ewentualnej zmiany allDay. */
function shiftedDates(sib: CalendarEventRow, deltaStart: number, deltaEnd: number, allDay: boolean): { startAt: string; endAt: string; allDay: boolean } {
  let startAt = shiftLocal(sib.startAt, deltaStart, allDay);
  let endAt = shiftLocal(sib.endAt, deltaEnd, allDay);
  if (allDay) {
    if (endAt <= startAt) endAt = shiftLocal(startAt, 24 * 60, true);
  } else if (endAt <= startAt) {
    // zabezpieczenie: zachowaj dotychczasowe trwanie siblinga
    const dur = Math.max(30, diffMinutes(sib.startAt, sib.endAt));
    endAt = shiftLocal(startAt, dur, false);
  }
  return { startAt, endAt, allDay };
}

// ---------------------------------------------------------------------------
// Operacje (wołane WEWNĄTRZ db.transaction przez trasy / asystenta)
// ---------------------------------------------------------------------------

/** Tworzy wydarzenie (opcjonalnie serię). Zwraca id pierwszego, id serii i liczbę wystąpień. */
export function createEvent(tx: Tx, input: ParsedInput, ctx: MutationCtx): { firstId: number; seriesId: number | null; occurrencesCount: number } {
  assertRefs(tx, input);

  // Kafelek notatki: bez serii, techników i realizacji — wszystko bierze się z notatki źródłowej.
  // Notatka szansy (bez `noteId`) idzie zwykłą ścieżką niżej (seria i tak jest null).
  if (input.type === "notatka" && input.noteId != null) {
    const src = loadNoteSource(tx, input.noteId!);
    const firstId = insertNoteEvent(tx, { note: src.note, source: src.event, startAt: input.startAt, mention: null, status: input.status, ctx });
    return { firstId, seriesId: null, occurrencesCount: 1 };
  }

  let seriesId: number | null = null;
  let occurrences = [{ startAt: input.startAt, endAt: input.endAt }];
  let seriesLabel = "";
  if (input.recurrence) {
    occurrences = expandOccurrences(input.startAt, input.endAt, input.allDay, input.recurrence);
    const series = tx
      .insert(schema.calendarSeries)
      .values({
        freq: input.recurrence.freq,
        interval: input.recurrence.interval ?? 1,
        until: input.recurrence.until ?? null,
        count: input.recurrence.count ?? null,
        createdBy: ctx.user.id,
      })
      .returning()
      .get();
    seriesId = series.id;
    seriesLabel = describeRule(input.recurrence);
  }

  const ids: number[] = [];
  for (const occ of occurrences) {
    const ev = tx
      .insert(schema.calendarEvents)
      .values({
        type: input.type,
        title: resolveTitle(tx, input),
        description: input.description,
        location: input.location,
        startAt: occ.startAt,
        endAt: occ.endAt,
        allDay: input.allDay,
        status: input.status,
        department: input.department,
        objectId: input.objectId,
        orderId: input.orderId,
        realizationId: input.realizationId ?? null,
        realizationOptout: input.realizationOptout ?? false,
        billing: input.billing,
        protocolId: input.protocolId,
        quoteId: input.quoteId,
        leadId: input.leadId,
        contactId: input.contactId,
        seriesId,
        createdBy: ctx.user.id,
        ...editorCols(ctx),
      })
      .returning()
      .get();
    for (const tid of input.technicianIds) {
      tx.insert(schema.calendarEventAssignees).values({ eventId: ev.id, technicianId: tid }).run();
    }
    for (const sid of input.salespersonIds) {
      tx.insert(schema.calendarEventSalespeople).values({ eventId: ev.id, salespersonId: sid }).run();
    }
    logActivity(tx, {
      entityType: CALENDAR_ENTITY, entityId: ev.id, objectId: ev.objectId, user: ctx.user, summarySuffix: ctx.summarySuffix,
      action: "created",
      summary: seriesId != null
        ? `Utworzono w ramach serii #${seriesId} (${seriesLabel})`
        : `Utworzono wydarzenie „${ev.title}” (${TYPE_LABELS[ev.type]}, ${fmtDate(ev.startAt)})`,
    });
    // Realizacja + protokół dla typów objętych (wg ustawień calendar.*).
    onEventCreated(tx, ev, ctx);
    // Push „Nowe zlecenie" do przypisanych techników (poza autorem zmiany).
    queueJobPush(tx, "new", ev, input.technicianIds, ctx);
    // Zaplanowana aktywność to ruch na szansie — reguła „zawsze następna aktywność”.
    touchLead(tx, ev.leadId);
    ids.push(ev.id);
  }
  return { firstId: ids[0], seriesId, occurrencesCount: ids.length };
}

/** Pełna aktualizacja (PUT) z propagacją na serię wg scope. Zwraca id zaktualizowanych wydarzeń. */
export function updateEvent(tx: Tx, id: number, input: ParsedInput, scope: Scope, ctx: MutationCtx): number[] {
  const row = getEventRow(tx, id);
  if (!row) throw new ApiError(404, "Wydarzenie nie istnieje");
  if (row.deletedAt) throw new ApiError(409, "Wydarzenie jest usunięte — najpierw je przywróć");
  // Działu nie da się przełączyć edycją: wydarzenie ma inne pola, innych przypisanych
  // i innych odbiorców. Przekazanie sprawy drugiemu działowi = nowe wydarzenie.
  if (row.department !== input.department) {
    throw new ApiError(400, "Nie można zmienić działu wydarzenia — utwórz nowe wydarzenie w docelowym dziale");
  }
  // Typ „notatka” to inny byt niż zwykłe wydarzenie — konwersji w żadną stronę nie ma.
  if ((row.type === "notatka") !== (input.type === "notatka")) {
    throw new ApiError(400, "Nie można zmienić typu wydarzenia na „notatka” ani z „notatka” na inny");
  }
  if (row.type === "notatka") {
    updateNoteEvent(tx, row, input, ctx);
    return [id];
  }
  assertRefs(tx, input, id);

  const updatedIds = [id];
  applyUpdate(tx, row, input, { startAt: input.startAt, endAt: input.endAt, allDay: input.allDay }, ctx);

  // Delta dat do propagacji na rodzeństwo (zachowują własne daty + ta sama delta)
  const deltaStart = diffMinutes(row.startAt, input.startAt);
  const deltaEnd = diffMinutes(row.endAt, input.endAt);
  for (const sib of seriesSiblings(tx, row, scope)) {
    applyUpdate(tx, sib, input, shiftedDates(sib, deltaStart, deltaEnd, input.allDay), ctx, false);
    updatedIds.push(sib.id);
  }
  return updatedIds;
}

/**
 * PUT na kafelku notatki: wolno zmienić WYŁĄCZNIE dzień i status. Notatka źródłowa,
 * obiekt i zlecenie zostają, tytuł odświeżamy z aktualnej treści notatki.
 */
function updateNoteEvent(tx: Tx, row: CalendarEventRow, input: ParsedInput, ctx: MutationCtx): CalendarEventRow {
  // Notatka szansy (bez `noteId`): treść zostaje taka, jak ją zapisano — okno wydarzenia
  // zmienia w kafelku notatki wyłącznie dzień i status (tak jak dla kafelków ze źródłem).
  const src = row.noteId != null ? findNoteSource(tx, row.noteId) : null;
  const after = tx
    .update(schema.calendarEvents)
    .set({
      title: src ? noteEventTitle(src.note, src.event) : row.title,
      startAt: input.startAt,
      endAt: shiftLocal(input.startAt, 24 * 60, true),
      allDay: true,
      status: input.status,
      ...editorCols(ctx),
      updatedAt: sql`(datetime('now'))`,
    })
    .where(eq(schema.calendarEvents.id, row.id))
    .returning()
    .get();
  logEventDiff(tx, row, after, ctx);
  return after;
}

/** Przesunięcie / zmiana czasu (drag&drop, resize) — tylko daty i allDay. */
export function moveEvent(tx: Tx, id: number, body: Record<string, unknown>, ctx: MutationCtx): CalendarEventRow {
  const row = getEventRow(tx, id);
  if (!row) throw new ApiError(404, "Wydarzenie nie istnieje");
  if (row.deletedAt) throw new ApiError(409, "Wydarzenie jest usunięte");

  // Kafelek notatki zostaje całodniowy i jednodniowy — drag zmienia wyłącznie dzień.
  const isNote = row.type === "notatka";
  const allDay = isNote ? true : body.allDay == null ? row.allDay : body.allDay === true || body.allDay === 1 || body.allDay === "true";
  const startAt = normDate(body.startAt ?? row.startAt, allDay, "startAt");
  let endAt = isNote
    ? shiftLocal(startAt, 24 * 60, true)
    : normDate(body.endAt ?? (allDay ? startAt : shiftLocal(startAt, Math.max(30, diffMinutes(row.startAt, row.endAt)), false)), allDay, "endAt");
  if (allDay) {
    if (endAt <= startAt) endAt = shiftLocal(startAt, 24 * 60, true);
  } else if (endAt <= startAt) {
    throw new ApiError(400, "Koniec musi być późniejszy niż początek");
  }

  const after = tx
    .update(schema.calendarEvents)
    .set({ startAt, endAt, allDay, ...editorCols(ctx), updatedAt: sql`(datetime('now'))` })
    .where(eq(schema.calendarEvents.id, id))
    .returning()
    .get();
  logEventDiff(tx, row, after, ctx);
  // Drag&drop w kalendarzu biura = „Zmiana terminu" na tablecie technika.
  queueEventChangePush(tx, row, after, [], ctx);
  onEventUpdated(tx, after, ctx, row);
  touchLead(tx, after.leadId);
  return after;
}

/** Co ustawia `setEventProgress` — każde pole opcjonalne, pomijane zostaje bez zmian. */
export interface EventProgressInput {
  status?: CalendarEventStatus;
  /** Znacznik „Rozpocznij” (ISO); `null` czyści. */
  startedAt?: string | null;
  /** Znacznik „Zakończ” (ISO); `null` czyści. */
  finishedAt?: string | null;
}

/**
 * Postęp prac z panelu technika: Rozpocznij / Zakończ.
 *
 * Celowany UPDATE zamiast pełnego `updateEvent` — technik nie przysyła całego
 * wydarzenia (nie zna ani rozliczenia, ani przypisań), a pełna ścieżka
 * wymagałaby od niego kompletnego `ParsedInput` i przy okazji pozwoliłaby
 * nadpisać pola, których nie ma prawa dotykać.
 *
 * Reszta jak w `moveEvent`: `logEventDiff` (wpis do dziennika), `onEventUpdated`
 * (to STĄD bierze się realizacja i protokół przy statusie „wykonane” — surowy
 * UPDATE zostawiłby zlecenie bez dokumentów) i `touchLead`. Sygnał dla otwartych
 * kart (`publishCalendarChange`) woła się PO commicie, czyli w trasie.
 */
export function setEventProgress(
  tx: Tx,
  id: number,
  input: EventProgressInput,
  ctx: MutationCtx
): CalendarEventRow {
  const row = getEventRow(tx, id);
  if (!row) throw new ApiError(404, "Wydarzenie nie istnieje");
  if (row.deletedAt) throw new ApiError(409, "Wydarzenie jest usunięte");

  const patch: Partial<CalendarEventRow> = {};
  if (input.status !== undefined) {
    if (!CALENDAR_EVENT_STATUSES.includes(input.status)) {
      throw new ApiError(400, `Status: dozwolone ${CALENDAR_EVENT_STATUSES.join(", ")}`);
    }
    patch.status = input.status;
  }
  if (input.startedAt !== undefined) patch.startedAt = input.startedAt;
  if (input.finishedAt !== undefined) patch.finishedAt = input.finishedAt;
  if (Object.keys(patch).length === 0) return row;

  const after = tx
    .update(schema.calendarEvents)
    .set({ ...patch, ...editorCols(ctx), updatedAt: sql`(datetime('now'))` })
    .where(eq(schema.calendarEvents.id, id))
    .returning()
    .get();
  logEventDiff(tx, row, after, ctx);
  // Praktycznie zawsze to sam technik z panelu (a jego `excludeUserId` odcina),
  // ale odwołanie zlecenia z tej ścieżki ma dojść do POZOSTAŁYCH z ekipy.
  queueEventChangePush(tx, row, after, [], ctx);
  onEventUpdated(tx, after, ctx, row);
  if (row.status === "cancelled" && after.status !== "cancelled") reopenProjectRequestOfEvent(tx, after, ctx);   // L5 (J11)
  touchLead(tx, after.leadId);
  return after;
}

/**
 * L5 (bughunt 2026-11-L, J11): zadanie „prośba o projekt” wraca do życia (przywrócenie po usunięciu
 * albo zmiana statusu z „anulowane” na otwarty) — ruch odwrotny do haka w `deleteEvent` i do
 * uzgodnienia `reconcileLeadProjectRequests`. Prośba zamknięta PRZEZ ZADANIE (`done_by IS NULL`)
 * wraca do `pending`, jeśli szansa jest nadal otwarta i nie ma innej oczekującej prośby. W każdym
 * innym wypadku (nowa prośba już czeka, szansa wygrana/przegrana/w koszu, prośbę wycofał handlowiec)
 * zadania nie przywracamy — 409: jedna szansa nigdy nie ma dwóch otwartych zadań „przygotowanie”,
 * a technik nie pracuje nad zadaniem, do którego nie da się podpiąć projektu.
 */
function reopenProjectRequestOfEvent(tx: Tx, ev: CalendarEventRow, ctx: MutationCtx): void {
  // ADV-L6 (bughunt 2026-11-ADV-L): wznawiamy albo blokujemy TYLKO zadanie, które po operacji jest
  // otwarte (`planned`/`confirmed`). Przywrócone zadanie ZROBIONE (`done`, np. „Przywróć” w toaście
  // po pomyłkowym usunięciu) nie otwiera żadnej pracy — prośby nie ruszamy i nie blokujemy (200).
  if (ev.deletedAt || (ev.status !== "planned" && ev.status !== "confirmed")) return;
  const rq = tx
    .select()
    .from(schema.leadProjectRequests)
    .where(eq(schema.leadProjectRequests.eventId, ev.id))
    .orderBy(sql`${schema.leadProjectRequests.id} desc`)
    .get();
  if (!rq || rq.status !== "cancelled") return;
  const lead = tx
    .select({ stage: schema.leads.stage, orderId: schema.leads.orderId, wonChanges: schema.leads.wonChanges, deletedAt: schema.leads.deletedAt })
    .from(schema.leads)
    .where(eq(schema.leads.id, rq.leadId))
    .get();
  const why = (m: string) => new ApiError(409, `${m} — zadania prośby o projekt nie przywrócono`);
  if (!lead || lead.deletedAt || lead.stage === "wygrany" || lead.stage === "przegrany" || lead.orderId != null || lead.wonChanges != null) {
    throw why("Szansa jest zamknięta (wygrana, przegrana albo w koszu)");
  }
  if (rq.doneBy != null) throw why("Prośbę wycofał handlowiec albo zamknięto ją przy zamknięciu szansy; nowy projekt = nowa prośba");
  const other = tx
    .select({ id: schema.leadProjectRequests.id })
    .from(schema.leadProjectRequests)
    .where(and(eq(schema.leadProjectRequests.leadId, rq.leadId), eq(schema.leadProjectRequests.status, "pending"), ne(schema.leadProjectRequests.id, rq.id)))
    .get();
  if (other) throw why("Szansa ma już nową prośbę o projekt (osobne zadanie w kalendarzu)");
  tx.update(schema.leadProjectRequests)
    .set({ status: "pending", doneBy: null, doneAt: null })
    .where(eq(schema.leadProjectRequests.id, rq.id))
    .run();
  logActivity(tx, {
    entityType: "lead", entityId: rq.leadId, user: ctx.user, action: "updated", field: "project_request",
    oldValue: "cancelled", newValue: "pending",
    summary: "Prośba o projekt CCTV otwarta ponownie — zadanie w kalendarzu technicznym przywrócono",
  });
}

/** Soft delete (z propagacją na serię wg scope). Zwraca id usuniętych. */
export function deleteEvent(tx: Tx, id: number, scope: Scope, ctx: MutationCtx): number[] {
  const row = getEventRow(tx, id);
  if (!row) throw new ApiError(404, "Wydarzenie nie istnieje");
  if (row.deletedAt) throw new ApiError(409, "Wydarzenie jest już usunięte");
  const targets = [row, ...seriesSiblings(tx, row, scope)];
  for (const t of targets) {
    tx.update(schema.calendarEvents)
      .set({ deletedAt: sql`(datetime('now'))`, ...editorCols(ctx), updatedAt: sql`(datetime('now'))` })
      .where(eq(schema.calendarEvents.id, t.id))
      .run();
    logActivity(tx, {
      entityType: CALENDAR_ENTITY, entityId: t.id, objectId: t.objectId, user: ctx.user, summarySuffix: ctx.summarySuffix, action: "deleted",
      summary: `Usunięto wydarzenie „${t.title}” (${fmtDate(t.startAt)})${scope !== "this" ? ` — zakres: ${scope === "all" ? "cała seria" : "to i kolejne"}` : ""}`,
    });
    // Push „Zlecenie odwołane" — usunięcie z kalendarza biura wygląda z tabletu
    // dokładnie tak samo jak odwołanie i musi dojść zanim ekipa wyjedzie.
    queueJobPush(tx, "cancelled", t, currentAssignees(tx, t.id), ctx);
    // Realizacja „nietknięta” znika razem z wydarzeniem; z kwotami/podpisem zostaje z adnotacją.
    onEventDeleted(tx, t, ctx);
    // R7 (ADV2B-5, J11): usunięte zadanie „prośba o projekt” zamyka oczekującą prośbę od razu —
    // technik nie widzi jej już jako „do zrobienia”, a handlowiec może poprosić ponownie.
    // (Leniwe uzgodnienie przy odczycie: `reconcileLeadProjectRequests` też patrzy na `deleted_at`.)
    for (const rq of tx
      .select({ id: schema.leadProjectRequests.id, leadId: schema.leadProjectRequests.leadId })
      .from(schema.leadProjectRequests)
      .where(and(eq(schema.leadProjectRequests.eventId, t.id), eq(schema.leadProjectRequests.status, "pending")))
      .all()) {
      tx.update(schema.leadProjectRequests)
        .set({ status: "cancelled", doneBy: null, doneAt: new Date().toISOString() })
        .where(eq(schema.leadProjectRequests.id, rq.id))
        .run();
      logActivity(tx, {
        entityType: "lead", entityId: rq.leadId, user: ctx.user, action: "updated", field: "project_request",
        oldValue: "pending", newValue: "cancelled",
        summary: "Prośba o projekt CCTV zamknięta — zadanie usunięto z kalendarza technicznego",
      });
    }
    // Skasowanie jedynej przyszłej aktywności zapala szansie „Brak następnej aktywności”.
    touchLead(tx, t.leadId);
    // Kafelki notatek tego wydarzenia nie mają już czego pokazywać — znikają razem z nim
    // (restoreEvent je przywraca). Same kafelki notatek żadnych notatek nie mają.
    if (t.type !== "notatka") {
      for (const tile of noteEventsOfEvent(tx, t.id)) {
        softDeleteEventRow(tx, tile, ctx, `Usunięto kafelek notatki — wydarzenie źródłowe „${t.title}” zostało usunięte`);
      }
    }
  }
  return targets.map((t) => t.id);
}

/** Przywrócenie usuniętego wydarzenia. */
export function restoreEvent(tx: Tx, id: number, ctx: MutationCtx): CalendarEventRow {
  const row = getEventRow(tx, id);
  if (!row) throw new ApiError(404, "Wydarzenie nie istnieje");
  if (!row.deletedAt) throw new ApiError(409, "Wydarzenie nie jest usunięte");
  const after = tx
    .update(schema.calendarEvents)
    .set({ deletedAt: null, ...editorCols(ctx), updatedAt: sql`(datetime('now'))` })
    .where(eq(schema.calendarEvents.id, id))
    .returning()
    .get();
  logActivity(tx, {
    entityType: CALENDAR_ENTITY, entityId: id, objectId: row.objectId, user: ctx.user, summarySuffix: ctx.summarySuffix, action: "restored",
    summary: `Przywrócono wydarzenie „${row.title}” (${fmtDate(row.startAt)})`,
  });
  onEventRestored(tx, after, ctx);
  reopenProjectRequestOfEvent(tx, after, ctx);   // L5 (J11)
  touchLead(tx, after.leadId);
  // Kafelki notatek wracają razem z wydarzeniem — ale tylko te, które POWINNY istnieć:
  // notatka nadal żyje, a kafelek jest ręczny albo jego wzmianka wciąż jest w treści
  // (kafelek po skasowanej wzmiance i tak zniknąłby przy najbliższej synchronizacji).
  if (after.type !== "notatka") {
    const today = zonedToday();
    // Jeden kafelek na wzmiankę: klucze zajęte przez żywe kafelki (i te już przywrócone).
    const taken = new Set<string>();
    for (const tile of noteEventsOfEvent(tx, id)) if (tile.noteMention) taken.add(`${tile.noteId}:${tile.noteMention}`);
    for (const tile of noteEventsOfEvent(tx, id, true)) {
      if (tile.noteId == null) continue;
      const note = getNoteRow(tx, tile.noteId);
      if (!note || note.deletedAt) continue;
      if (tile.noteMention != null) {
        const key = `${tile.noteId}:${tile.noteMention}`;
        if (taken.has(key) || !mentionKeys(note.text, today).has(tile.noteMention)) continue;
        taken.add(key);
      }
      tx.update(schema.calendarEvents)
        .set({ deletedAt: null, ...editorCols(ctx), updatedAt: sql`(datetime('now'))` })
        .where(eq(schema.calendarEvents.id, tile.id))
        .run();
      logActivity(tx, {
        entityType: CALENDAR_ENTITY, entityId: tile.id, objectId: tile.objectId, user: ctx.user, summarySuffix: ctx.summarySuffix,
        action: "restored", summary: `Przywrócono kafelek notatki (${fmtDate(tile.startAt)})`,
      });
    }
  }
  return after;
}

// ---------------------------------------------------------------------------
// Notatki (dziennik wydarzenia) — osobna tabela calendar_event_notes, soft delete,
// każda operacja loguje note_added / note_updated / note_deleted do activity_log.
// ---------------------------------------------------------------------------

/** Skrót notatki do summary activity_log (pierwsze 120 znaków, bez nowych linii). */
/** Skrót treści notatki do wpisu w dzienniku (activity_log) — wspólny z notatkami obiektu. */
export function noteSummary(text: string, max = 120): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * Walidacja treści notatki (trim, 1–CALENDAR_NOTE_MAX znaków). Rzuca ApiError.
 * `allowEmpty` — notatka z samymi załącznikami może mieć pustą treść.
 */
export function parseNoteText(raw: unknown, allowEmpty = false): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s && !allowEmpty) throw new ApiError(400, "Treść notatki jest wymagana");
  if (s.length > CALENDAR_NOTE_MAX) throw new ApiError(400, `Notatka jest za długa (max ${CALENDAR_NOTE_MAX} znaków)`);
  return s;
}

export function getNoteRow(dbx: DbOrTx, id: number): CalendarEventNoteRow | undefined {
  return dbx.select().from(schema.calendarEventNotes).where(eq(schema.calendarEventNotes.id, id)).get();
}

/** Autor notatki albo admin może ją edytować/usuwać. */
export function canManageNote(note: Pick<CalendarEventNoteRow, "userId">, user: { id: number; role?: string | null }): boolean {
  return note.userId === user.id || user.role === "admin";
}

export interface AddNoteInput {
  eventId: number;
  text: string;
  ctx: MutationCtx;
  /**
   * Nagłówek maila z Outlooka — obecny robi z wpisu notatkę `kind='email'`
   * (migracja 0094). W `text` idzie wtedy SAMA treść maila; nagłówek renderuje UI.
   */
  mail?: MsgMail | null;
  /** Domyślnie "user"; asystent → "assistant" (etykieta „Asystent (kto zatwierdził)”). */
  source?: CalendarNoteSource;
  /**
   * Pliki już zapisane na dysku (src/lib/calendar-attachments.ts storeUploads) — tu tylko wiersze.
   * `origin` odróżnia upload ręczny od załącznika wypakowanego z maila (domyślnie „upload”),
   * a kolumny `takenAt…metaJson` niosą metadane zdjęcia (migracja 0113) — jedno i drugie
   * składa `attachmentRows`.
   */
  attachments?: AttachmentRowInput[];
  /**
   * Notatka spod udostępnionego linku „do pracy” (calendar_event_notes.share_id,
   * migracja 0118) — odbiorca linku widzi i rusza wyłącznie notatki z tym id.
   */
  shareId?: number | null;
}

/**
 * „Na tym zleceniu coś doszło” — podbicie `updated_at`/`updated_by` wydarzenia
 * po wpisie w jego dzienniku.
 *
 * Panel technika liczy z tego żółtą plakietkę „zmiany” (licznik `changedToday`
 * w src/routes/technik.ts), więc dotyczy KAŻDEJ zmiany dziennika ręką człowieka:
 * dopisania notatki, jej poprawienia i usunięcia. Notatki systemowe
 * (Rozpocznij/Zakończ, streszczenie protokołu) świadomie NIE podbijają — to
 * echo zmian, które technik właśnie sam zrobił.
 */
function touchEventForNote(
  tx: DbOrTx,
  ev: CalendarEventRow | null | undefined,
  source: CalendarNoteSource,
  ctx: MutationCtx
): void {
  if (!ev || ev.deletedAt || source === "system") return;
  tx.update(schema.calendarEvents)
    .set({ ...editorCols(ctx), updatedAt: sql`(datetime('now'))` })
    .where(eq(schema.calendarEvents.id, ev.id))
    .run();
}

/** Dodaje notatkę do wydarzenia (event musi istnieć i nie być usunięty). */
/**
 * NOTATKA SZANSY (typ „notatka” bez `noteId`, dział handlowy, przypięta do szansy —
 * patrz parseInput). W odróżnieniu od kafelka notatki NIE wskazuje cudzej notatki,
 * więc może mieć własny dziennik — przez niego kompozytor karty szansy dokłada
 * zdjęcia i pliki (docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md). Kafelek nadal nie.
 */
export function isLeadNoteEvent(ev: Pick<CalendarEventRow, "type" | "noteId" | "department" | "leadId">): boolean {
  return ev.type === "notatka" && ev.noteId == null && ev.department === "handlowy" && ev.leadId != null;
}

export function addNote(tx: DbOrTx, input: AddNoteInput): Note {
  const ev = getEventRow(tx, input.eventId);
  if (!ev) throw new ApiError(404, "Wydarzenie nie istnieje");
  if (ev.deletedAt) throw new ApiError(409, "Wydarzenie jest usunięte — najpierw je przywróć");
  // Kafelek notatki tylko WSKAZUJE cudzą notatkę — własnego dziennika nie ma (brak rekurencji).
  if (ev.type === "notatka" && !isLeadNoteEvent(ev))
    throw new ApiError(400, "Wydarzenie typu notatka nie może mieć własnych notatek");
  const attachments = input.attachments ?? [];
  const mail = input.mail ?? null;
  // Mail bez treści jest sensowny (samo „FYI" w temacie + załącznik), więc
  // nagłówek liczy się jak załącznik: pusty `text` przechodzi.
  const text = parseNoteText(input.text, attachments.length > 0 || !!mail);
  const source = input.source ?? "user";
  const who = userLabelOf(input.ctx.user);
  const userLabel = source === "assistant" ? `Asystent${who ? ` (${who})` : ""}` : source === "system" ? "System" : who;
  const row = tx
    .insert(schema.calendarEventNotes)
    .values({
      eventId: ev.id,
      userId: input.ctx.user.id,
      userLabel,
      source,
      text,
      kind: mail ? "email" : "text",
      mailSubject: mail?.subject ?? null,
      mailFrom: mail?.from ?? null,
      // Listy odbiorców jako JSON — SQLite nie ma typu tablicowego.
      mailTo: mail ? JSON.stringify(mail.to) : null,
      mailCc: mail ? JSON.stringify(mail.cc) : null,
      mailSentAt: mail?.sentAt ?? null,
      // Nazwy załączników maila — snapshot wiersza „Załączniki:” (migracja 0096).
      mailAttachments: mail ? JSON.stringify(mail.attachments ?? []) : null,
      shareId: input.shareId ?? null,
    })
    .returning()
    .get();
  const attRows = attachments.length
    ? tx.insert(schema.calendarNoteAttachments).values(attachments.map((a) => ({ ...a, noteId: row.id }))).returning().all()
    : [];
  const attInfo = attachments.length ? `${text ? " " : ""}(załączniki: ${attachments.length})` : "";
  logActivity(tx, {
    entityType: CALENDAR_ENTITY, entityId: ev.id, objectId: ev.objectId, user: input.ctx.user, summarySuffix: input.ctx.summarySuffix,
    action: "note_added", field: "note", newValue: row.id,
    summary: `Dodano ${mail ? "mail" : "notatkę"}: ${noteSummary(briefTextOf(row))}${attInfo}`,
  });
  // Wpis od CZŁOWIEKA (biuro, technik, asystent) to zmiana na wydarzeniu.
  touchEventForNote(tx, ev, source, input.ctx);
  // Wzmianki dat w treści (@piątek, @15.09) → kafelki w kalendarzu, w tej samej transakcji.
  syncNoteMentionEvents(tx, row, ev, input.ctx);
  // Notatka przy aktywności handlowej to kontakt z klientem — szansa przestaje „gnić”.
  touchLead(tx, ev.leadId);
  return noteOfRow(row, attRows.map(attachmentOfRow), noteEventLinks(tx, [row.id]).get(row.id));
}

/** Edycja treści notatki (autor lub admin). */
export function updateNote(tx: DbOrTx, noteId: number, rawText: unknown, ctx: MutationCtx): Note {
  const note = getNoteRow(tx, noteId);
  if (!note || note.deletedAt) throw new ApiError(404, "Notatka nie istnieje");
  if (!canManageNote(note, ctx.user)) throw new ApiError(403, "Tylko autor notatki lub administrator może ją edytować");
  const current = noteWithAttachments(tx, note);
  const text = parseNoteText(rawText, current.attachments.length > 0);
  if (text === note.text) return current;
  const ev = getEventRow(tx, note.eventId);
  const after = tx
    .update(schema.calendarEventNotes)
    .set({ text, updatedAt: sql`(datetime('now'))` })
    .where(eq(schema.calendarEventNotes.id, noteId))
    .returning()
    .get();
  logActivity(tx, {
    entityType: CALENDAR_ENTITY, entityId: note.eventId, objectId: ev?.objectId ?? null, user: ctx.user, summarySuffix: ctx.summarySuffix,
    action: "note_updated", field: "note", oldValue: noteSummary(note.text), newValue: noteSummary(text), summary: `Zmieniono notatkę: ${noteSummary(text)}`,
  });
  // Tak samo jak przy `addNote`: POPRAWIONA notatka biura to nadal zmiana na
  // zleceniu i musi zapalić technikowi żółtą plakietkę. Bez tego wystarczyło
  // dopisać do wcześniejszego wpisu („…jednak o 8:00”), żeby zmiana nie
  // dotarła do nikogo — plakietka liczy się z `calendar_events.updated_at`.
  touchEventForNote(tx, ev, note.source, ctx);
  // Wzmianki: nowe → kafelki, usunięte → soft delete; pozostałe kafelki dostają nowy tytuł.
  if (ev && ev.type !== "notatka" && !ev.deletedAt) {
    syncNoteMentionEvents(tx, after, ev, ctx);
    refreshNoteEventTitles(tx, after, ev);
  }
  return noteOfRow(after, current.attachments, noteEventLinks(tx, [after.id]).get(after.id));
}

/** Soft delete notatki (autor lub admin). */
export function deleteNote(tx: DbOrTx, noteId: number, ctx: MutationCtx): void {
  const note = getNoteRow(tx, noteId);
  if (!note || note.deletedAt) throw new ApiError(404, "Notatka nie istnieje");
  if (!canManageNote(note, ctx.user)) throw new ApiError(403, "Tylko autor notatki lub administrator może ją usunąć");
  const ev = getEventRow(tx, note.eventId);
  tx.update(schema.calendarEventNotes)
    .set({ deletedAt: sql`(datetime('now'))`, updatedAt: sql`(datetime('now'))` })
    .where(eq(schema.calendarEventNotes.id, noteId))
    .run();
  logActivity(tx, {
    entityType: CALENDAR_ENTITY, entityId: note.eventId, objectId: ev?.objectId ?? null, user: ctx.user, summarySuffix: ctx.summarySuffix,
    action: "note_deleted", field: "note", oldValue: noteSummary(note.text), summary: `Usunięto notatkę: ${noteSummary(note.text)}`,
  });
  // Zniknięcie wpisu to też zmiana, o której technik ma się dowiedzieć.
  touchEventForNote(tx, ev, note.source, ctx);
  // Kafelki wskazujące tę notatkę nie mają już czego pokazywać — także te podpięte ręcznie.
  for (const tile of noteEventsOfNote(tx, noteId)) {
    softDeleteEventRow(tx, tile, ctx, `Usunięto kafelek notatki — notatka „${noteSummary(note.text, 60)}” została usunięta`);
  }
}
