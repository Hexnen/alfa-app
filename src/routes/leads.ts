/**
 * Lejek handlowy (/api/leads) — szanse sprzedaży.
 *
 * Zasada modułu (activity-based selling): KAŻDA otwarta szansa ma zaplanowaną
 * następną aktywność. To backend rozstrzyga, czy szansa „gnije” (`rotting`,
 * `rotReason`) — front tylko maluje krawędź karty. Dzięki temu lista, kanban,
 * pulpit i filtr `?rotting=1` mówią zawsze to samo, bo liczy je jedno miejsce
 * (src/lib/sales-leads.ts + `ROTTING_SQL` niżej, ta sama definicja w dwóch
 * postaciach: JS dla pojedynczych wierszy, SQL dla filtrowania zbioru).
 *
 * Kształt JSON-a jest kontraktem z frontem (frontend/src/lib/api.ts: `Lead`,
 * `LeadDetail`, `LeadsResponse`, `LeadBoardColumn`, `LeadPipelineStats`,
 * `LeadOrderPrefill`) — klucze camelCase, kwoty NETTO.
 *
 * Kierunek jest jednostronny: szansa → zlecenie. Tu mieszka wyłącznie prefill
 * formularza (`GET /:id/order-prefill`); samo zlecenie zakłada `src/services/orders.ts`.
 */
import { Hono, type Context } from "hono";
import { and, asc, desc, eq, inArray, isNull, like, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { db, schema } from "../db/index.js";
import {
  LEAD_LOST_REASONS,
  LEAD_OPEN_STAGES,
  LEAD_SOURCES,
  LEAD_STAGES,
  type LeadLostReason,
  type LeadService,
  type LeadSource,
  type LeadStage,
  type OfferStatus,
  type User,
} from "../db/schema.js";
import { canEdit, canView, isAdmin } from "../lib/auth/permissions.js";
import { createOrderInTransactionSync, parseOrderInput } from "../services/orders.js";
import { scheduleOrderNotification } from "../services/order-notify.js";
import { isValidEmail, ValidationError } from "../lib/validate.js";
import { WON_ORDER_CHANGES_SQL, WON_ORDER_MONTHLY_SQL, wonLeadMonthly } from "../lib/abonament-split.js";
import { acceptOfferWithOrderSync, assertOfferFamilyAcceptableSync, chosenLeadOfferInfo, offerSupersededBySync, offerToOrderFields } from "./offers.js";
import { getUser } from "../middleware/auth.js";
import { canSeeOfferCosts, redactOfferCosts } from "../lib/offer-costs.js";
import { ApiError } from "../lib/calendar-labels.js";
import { logActivity, logFieldDiffs, type DbOrTx } from "../lib/activity-log.js";
import {
  SALES_ROT_DAYS,
  assertLeadRefs,
  loadLead,
  loadLeads,
  salespersonIdForUser,
  touchLead,
  type LeadJson,
} from "../lib/sales-leads.js";
import {
  legacyObjectType,
  syncObjectServiceFlags,
  todayIso,
  upsertServiceRowsFromFlags,
  withContractedServiceFlags,
} from "../lib/object-services.js";
import {
  SALES_ALL_KEY,
  assertLeadVisible,
  canWriteContractorRecord,
  canWriteObjectRecord,
  contractorVisibleSql,
  leadVisibleSql,
  objectVisibleSql,
  offerVisibleSql,
  restrictOffers,
  salesScope,
} from "../lib/sales-scope.js";
import { computeOffer, itemCounts, lineTotal } from "../lib/offer-calc.js";
import { getCompanyConfig } from "../lib/company-config.js";
import { OFFER_SECTION_CATEGORIES } from "../db/schema.js";
import { normalizeNIP, validateNIP } from "../utils/nip.js";
import { zonedNow } from "../lib/tz.js";
import {
  INSTALLATION_TYPES,
  LEAD_KINDS,
  SERVICE_BY_KEY,
  SERVICE_REGISTRY,
  normalizeServiceKey,
  OFFER_CATEGORY_TO_SERVICE,
  servicesFromObjectFlags,
  type InstallationType,
  type LeadKind,
  type ServiceKey,
} from "../lib/service-registry.js";
import { cleanAddressLine, joinAddress, mapsUrlFromCoords, parseMapsUrlInput, pinCoords, stripTrailingCity } from "../lib/maps-url.js";
import {
  GateError,
  STAGE_LABELS,
  applyServiceChangesToObject,
  zeroLinesOfEndingServices,
  assertStageTransition,
  computeServiceChanges,
  hasSubscription,
  leadReadiness,
  loadReadinessInput,
  missingMessage,
  objectServiceState,
  offerCameraCount,
  offerItemCategories,
  plDate,
  sameServiceState,
  type ReadinessItem,
  type ServiceChanges,
  type ServiceState,
  wonOnlyByWin,
} from "../lib/lead-readiness.js";
import { isMfError, lookupCompanyByNip } from "../lib/mf-whitelist.js";
import { closeLeadProjectRequests, leadProjectCameraCount, syncLeadProjectRequestEvents } from "../lib/lead-projects.js";
import { publishCalendarChange } from "../lib/calendar-live.js";
import { pickLeadOffer } from "../lib/lead-offer-choice.js";
import {
  externalOfferById,
  externalOfferLabel,
  externalOffersJson,
  externalOffersOf,
  mergeOfferCandidates,
  vtoolsOffersEnabled,
  type ExternalOfferRow,
} from "../lib/lead-external-offers.js";
import { leadNotesAttachmentsJson } from "../lib/lead-attachments.js";
import { amountError, firstError, monthsError, strictNumber, termDateError, MAX_CONTRACT_MONTHS, MAX_SETUP_NET } from "../lib/term-limits.js";
import { ambiguousAmountError, decimalFromText } from "../lib/money.js";

const app = new Hono();

/** Encja w `activity_log` — po niej karta szansy zbiera swoją oś czasu. */
const ENTITY = "lead";

/** Domyślna i maksymalna strona listy (jak w pozostałych listach CRM). */
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

/** Ile kart wchodzi do jednej kolumny kanbanu. */
const BOARD_LIMIT = 200;

/** Ile dni wstecz pokazują zwinięte kolumny „Wygrane” i „Przegrane”. */
const BOARD_CLOSED_DAYS = 30;

/**
 * Waga etapu (%) do „ważonego MRR” — zastępuje ręczne `probability`, które
 * zniknęło z UI 2026-11-02 (docs/HANDLOWY-NOWA-SZANSA.md). Kolumna `probability`
 * zostaje w bazie, ale nic jej już nie czyta. Lustro: `LEAD_STAGE_WEIGHT`
 * w frontend/src/lib/sales-labels.ts.
 */
export const LEAD_STAGE_WEIGHT: Record<LeadStage, number> = {
  nowy: 10,
  kontakt: 20,
  wizja: 40,
  oferta: 60,
  negocjacje: 80,
  wygrany: 100,
  przegrany: 0,
};

const STAGE_WEIGHT_SQL = sql.raw(
  `(CASE leads.stage ${Object.entries(LEAD_STAGE_WEIGHT)
    .map(([k, w]) => `WHEN '${k}' THEN ${w}`)
    .join(" ")} ELSE 0 END)`
);

// ---------------------------------------------------------------------------
// Drobne parsery (wzorzec: src/routes/objects.ts, src/routes/salespeople.ts)
// ---------------------------------------------------------------------------

function handleError(c: Context, error: unknown, what: string) {
  if (error instanceof GateError) {
    return c.json({ success: false, error: error.message, ...error.payload }, error.status);
  }
  if (error instanceof ApiError) {
    return c.json({ success: false, error: error.message }, error.status);
  }
  console.error(`Błąd ${what}:`, error);
  return c.json({ success: false, error: `Błąd ${what}` }, 500);
}

function idParam(c: Context, name = "id"): number {
  // L13 (bughunt 2026-11-L): same cyfry — `Number("1e1")` = 10 trafiałoby w cudzy wiersz.
  const raw = c.req.param(name) ?? "";
  if (!/^[0-9]+$/.test(raw)) throw new ApiError(400, "Nieprawidłowe id");
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, "Nieprawidłowe id");
  return id;
}

/** Lista liczb z parametru csv; śmieci są pomijane (literówka nie ma zwracać pustki). */
function parseIdList(raw: string | undefined): number[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0))];
}

/** Tekst z body: pusty / same spacje → null (kolumny opisowe trzymają NULL, nie ""). */
function optText(v: unknown, label: string, max = 500): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new ApiError(400, `Nieprawidłowe pole: ${label}`);
  const t = v.trim();
  if (!t) return null;
  if (t.length > max) throw new ApiError(400, `Pole ${label} jest za długie (maks. ${max} znaków)`);
  return t;
}

/*
 * Liczba z body (kwoty-reguła 2026-11-30). Wcześniej `Number(String(v).replace(",", "."))`: „1 234,56” → NaN,
 * „  ” → 0, „0x10” → 16, `true` → 1, a kwota „1.500” — cicho 1,5 zł. Teraz string musi być CAŁY liczbą dziesiętną
 * (przecinek albo kropka, spacje jako separator tysięcy); `amount` = etykieta pola KWOTOWEGO — wtedy „1.500” to
 * 400 z polem w komunikacie (R6, `ambiguousAmountError`). Liczby JSON bez zmian.
 */
function optNumber(v: unknown, label: string, amount?: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new ApiError(400, `Nieprawidłowa liczba: ${label}`);
    return v;
  }
  if (typeof v !== "string") throw new ApiError(400, `Nieprawidłowa liczba: ${label}`);
  if (v.trim() === "") return null;
  const n = decimalFromText(v);
  if (!Number.isFinite(n)) throw new ApiError(400, `Nieprawidłowa liczba: ${amount ?? label}`);
  const ambiguous = amount ? ambiguousAmountError(v, amount) : null;
  if (ambiguous) throw new GateError(400, ambiguous, { code: "AMBIGUOUS_AMOUNT", field: label });
  return n;
}

/**
 * Kwoty arkusza wygranej przysłane jako STRING (API, stary klient) — ta sama reguła co `optNumber` z `amount`:
 * „1 234,56” → 1234.56, „1.500” / „abc” → 400 wskazujące pole (`missing` — arkusz podświetla je jak brak).
 */
const WIN_AMOUNT_LABELS = {
  monthlyAmount: "Abonament",
  monthlyGi: "Abonament GI",
  monthlyOfi: "Abonament OFI",
  rentalAmount: "Dzierżawa",
  setupAmount: "Wdrożenie jednorazowo",
} as const;
function normalizeWinAmounts(values: Record<string, unknown>): void {
  for (const [k, label] of Object.entries(WIN_AMOUNT_LABELS)) {
    const raw = values[k];
    if (typeof raw !== "string") continue;
    if (raw.trim() === "") {
      values[k] = null;
      continue;
    }
    const n = decimalFromText(raw);
    const error = ambiguousAmountError(raw, label) ?? (Number.isFinite(n) ? null : `${label}: nieprawidłowa kwota — wpisz np. 1234,56`);
    if (error) {
      throw new GateError(400, error, {
        code: "WIN_MISSING",
        missing: [k],
        missingItems: [{ key: k, label: error, stage: "wygrany", where: "wygrana", field: k }],
      });
    }
    values[k] = n;
  }
}

function optInt(v: unknown, label: string): number | null {
  const n = optNumber(v, label);
  if (n === null) return null;
  if (!Number.isInteger(n)) throw new ApiError(400, `Nieprawidłowa liczba całkowita: ${label}`);
  return n;
}

/** Data YYYY-MM-DD albo null. */
/** Link pinezki — tylko Google Maps (jak kartoteka obiektu, `objects.ts`); R3 D-1. */
function optMapsUrl(v: unknown, label: string): string | null {
  try {
    return parseMapsUrlInput(v, label) ?? null;
  } catch (e) {
    if (e instanceof ValidationError) throw new ApiError(400, e.message);
    throw e;
  }
}

/** Współrzędna w zakresie (lat ±90, lng ±180); R3 D-1. */
function optCoord(v: unknown, label: string, max: number): number | null {
  const n = optNumber(v, label);
  if (n != null && (n < -max || n > max)) throw new ApiError(400, `Nieprawidłowa współrzędna ${label} (zakres ±${max})`);
  return n;
}

function optDate(v: unknown, label: string): string | null {
  const t = optText(v, label, 10);
  if (t === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new ApiError(400, `Pole ${label}: format YYYY-MM-DD`);
  return t;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], label: string): T | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    throw new ApiError(400, `Pole ${label}: dozwolone ${allowed.join(", ")}`);
  }
  return v as T;
}

/**
 * Zakres usług szansy — klucze rejestru usług (src/lib/service-registry.ts).
 * Nieznana wartość jest błędem, nie cichym pominięciem. Dawna „ochrona” (Faza 2:
 * rozdzielona na OFI i grupę interwencyjną) jest przyjmowana jako alias `ofi`.
 */
function parseServices(v: unknown): LeadService[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v)) throw new ApiError(400, "Nieprawidłowa lista usług");
  const out: LeadService[] = [];
  for (const raw of v) {
    const key = normalizeServiceKey(raw);
    if (!key) throw new ApiError(400, `Nieznana usługa: ${String(raw)}`);
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/** `?service=` listy/tablicy — klucz rejestru (z aliasem „ochrona” → `ofi`) albo null. */
function serviceFilter(raw: string | undefined): LeadService | null {
  return raw ? normalizeServiceKey(raw) : null;
}

/** Procent 0–100 albo null. */
function parseProbability(v: unknown): number | null {
  const n = optInt(v, "probability");
  if (n === null) return null;
  if (n < 0 || n > 100) throw new ApiError(400, "Prawdopodobieństwo musi mieścić się w 0–100");
  return n;
}

async function body(c: Context): Promise<Record<string, unknown>> {
  const raw = await c.req.json().catch(() => null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ApiError(400, "Nieprawidłowe dane");
  return raw as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Definicja „gnicia” w SQL — bliźniak `rottingOf` z src/lib/sales-leads.ts
// ---------------------------------------------------------------------------

/** Znacznik „teraz − N dni” w formacie kolumn czasowych bazy (UTC). */
function agoStamp(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
}

/** Podzapytanie: początek najbliższej OTWARTEJ przyszłej aktywności szansy (NULL = brak). */
function nextActivitySql(now: string): SQL {
  return sql`(select min(ce.start_at) from calendar_events ce
    where ce.lead_id = leads.id and ce.deleted_at is null
      and ce.status not in ('cancelled','done') and ce.end_at >= ${now})`;
}

/**
 * Warunek „szansa gnije”: otwarty etap i albo BRAK zaplanowanej aktywności,
 * albo cisza dłuższa niż `SALES_ROT_DAYS`. Musi znaczyć dokładnie to samo,
 * co `rottingOf` — inaczej filtr `?rotting=1` pokazywałby inne karty niż
 * bursztynowa krawędź na kanbanie.
 */
function rottingSql(now: string): SQL {
  const openList = sql.join(
    LEAD_OPEN_STAGES.map((s) => sql`${s}`),
    sql`, `
  );
  return sql`(leads.stage in (${openList}) and (
    not exists (select 1 from calendar_events ce
      where ce.lead_id = leads.id and ce.deleted_at is null
        and ce.status not in ('cancelled','done') and ce.end_at >= ${now})
    or coalesce(leads.last_activity_at, leads.created_at) < ${agoStamp(SALES_ROT_DAYS)}
  ))`;
}

// ---------------------------------------------------------------------------
// Sortowanie listy
// ---------------------------------------------------------------------------

/**
 * Kolumny sortowania. `stage` układamy CASE-em w kolejności lejka (alfabetycznie
 * „negocjacje” stałyby przed „nowy”), a `nextActivityAt` jest podzapytaniem —
 * dlatego każda pozycja to funkcja od `now`, a nie gotowy `SQL`.
 */
const SORT_COLUMNS = {
  title: () => sql`lower(leads.title)`,
  stage: () =>
    sql`case leads.stage when 'nowy' then 0 when 'kontakt' then 1 when 'wizja' then 2 when 'oferta' then 3 when 'negocjacje' then 4 when 'wygrany' then 5 when 'przegrany' then 6 else 7 end`,
  estimatedMonthly: () => sql`leads.estimated_monthly`,
  expectedCloseDate: () => sql`leads.expected_close_date`,
  lastActivityAt: () => sql`coalesce(leads.last_activity_at, leads.created_at)`,
  nextActivityAt: (now: string) => nextActivitySql(now),
  createdAt: () => sql`leads.created_at`,
} as const;

export type LeadSortKey = keyof typeof SORT_COLUMNS;

function isSortKey(v: string): v is LeadSortKey {
  return Object.prototype.hasOwnProperty.call(SORT_COLUMNS, v);
}

/**
 * Puste wartości ZAWSZE na końcu, niezależnie od kierunku: „bez terminu”,
 * „bez kwoty” i „bez następnej aktywności” to brak informacji, a nie zero.
 */
const NULLS_LAST: Partial<Record<LeadSortKey, (now: string) => SQL>> = {
  estimatedMonthly: () => sql`case when leads.estimated_monthly is null then 1 else 0 end`,
  expectedCloseDate: () => sql`case when leads.expected_close_date is null then 1 else 0 end`,
  nextActivityAt: (now) => sql`case when ${nextActivitySql(now)} is null then 1 else 0 end`,
};

// ---------------------------------------------------------------------------
// Filtry listy — wspólne dla GET /, GET /board i GET /stats/pipeline
// ---------------------------------------------------------------------------

interface ListFilters {
  conditions: SQL[];
  /** `true` = filtr „Moje” nie trafił w żadnego handlowca → pusty wynik. */
  empty: boolean;
}

/**
 * Filtr po handlowcu: lista id, `me` (konto → `salespeople.user_id`) albo `none`.
 * BRAK dopasowania przy `me` daje PUSTY zbiór — „moje szanse” kogoś, kto nie jest
 * handlowcem, to zero szans, a nie wszystkie (§5.11 planu).
 */
function salespersonCondition(raw: string | undefined, user: User): { cond?: SQL; empty: boolean } {
  const v = (raw || "").trim();
  if (!v) return { empty: false };
  if (v === "none") return { cond: isNull(schema.leads.salespersonId), empty: false };
  if (v === "me") {
    const sid = salespersonIdForUser(db, user?.id);
    if (sid == null) return { empty: true };
    return { cond: eq(schema.leads.salespersonId, sid), empty: false };
  }
  const ids = parseIdList(v);
  if (ids.length === 0) return { empty: false };
  return { cond: inArray(schema.leads.salespersonId, ids), empty: false };
}

function listFilters(c: Context, user: User, now: string): ListFilters {
  const conditions: SQL[] = [];
  let empty = false;

  // Handlowiec bez `handlowy/wszystkie` widzi wyłącznie SWOJE szanse (src/lib/sales-scope.ts).
  // Ten sam filtr niesie lista, picker i agregat pod listą.
  const own = leadVisibleSql(salesScope(user));
  if (own) conditions.push(own);

  if (c.req.query("includeDeleted") !== "1") conditions.push(isNull(schema.leads.deletedAt));

  const q = (c.req.query("q") || "").trim();
  if (q) {
    // identity-ok: to SZUKAJKA użytkownika (filtr listy), nigdy złączenie encji.
    const pattern = `%${q}%`;
    const cond = or(
      like(schema.leads.title, pattern), // identity-ok
      like(schema.leads.prospectName, pattern),
      like(schema.leads.city, pattern),
      like(schema.leads.address, pattern),
      sql`exists (select 1 from contractors ct where ct.id = leads.contractor_id and ct.name like ${pattern})`
    );
    if (cond) conditions.push(cond);
  }

  const stages = (c.req.query("stage") || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is LeadStage => (LEAD_STAGES as readonly string[]).includes(s));
  if (stages.length) {
    conditions.push(inArray(schema.leads.stage, stages));
  } else if (c.req.query("includeClosed") !== "1") {
    // Domyślnie lista pokazuje wyłącznie to, co jeszcze da się dowieźć.
    conditions.push(inArray(schema.leads.stage, [...LEAD_OPEN_STAGES]));
  }

  const sp = salespersonCondition(c.req.query("salespersonId"), user);
  if (sp.cond) conditions.push(sp.cond);
  if (sp.empty) empty = true;

  // [zm. R3] Rodzaj szansy (uwaga F2b): `?kind=odnowienie` albo lista po przecinku.
  const kinds = (c.req.query("kind") || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is LeadKind => (LEAD_KINDS as readonly string[]).includes(s));
  if (kinds.length) conditions.push(inArray(schema.leads.kind, kinds));

  const source = c.req.query("source");
  if (source && (LEAD_SOURCES as readonly string[]).includes(source)) {
    conditions.push(eq(schema.leads.source, source as LeadSource));
  }

  // Usługi siedzą w kolumnie JSON — filtrujemy przez `json_each`, żeby „kamery”
  // nie łapało przypadkiem innej wartości zawierającej ten tekst.
  const service = serviceFilter(c.req.query("service"));
  if (service) {
    conditions.push(
      sql`exists (select 1 from json_each(coalesce(leads.services, '[]')) je where je.value = ${service})`
    );
  }

  const contractorId = Number(c.req.query("contractorId"));
  if (Number.isInteger(contractorId) && contractorId > 0) {
    conditions.push(eq(schema.leads.contractorId, contractorId));
  }
  const objectId = Number(c.req.query("objectId"));
  if (Number.isInteger(objectId) && objectId > 0) {
    conditions.push(eq(schema.leads.objectId, objectId));
  }

  if (c.req.query("rotting") === "1") conditions.push(rottingSql(now));

  const closeFrom = c.req.query("closeFrom");
  const closeTo = c.req.query("closeTo");
  if (closeFrom) conditions.push(sql`leads.expected_close_date >= ${closeFrom}`);
  if (closeTo) conditions.push(sql`leads.expected_close_date <= ${closeTo}`);

  return { conditions, empty };
}

// ---------------------------------------------------------------------------
// GET /leads — lista z paginacją po stronie backendu
// ---------------------------------------------------------------------------

app.get("/", async (c) => {
  try {
    const user = getUser(c);
    const now = zonedNow();
    const { conditions, empty } = listFilters(c, user, now);
    const where = conditions.length ? and(...conditions) : undefined;

    const sortRaw = c.req.query("sort") || "lastActivityAt";
    const sort: LeadSortKey = isSortKey(sortRaw) ? sortRaw : "lastActivityAt";
    const dir = c.req.query("dir") === "asc" ? "asc" : "desc";
    const page = Math.max(1, parseInt(c.req.query("page") || "1", 10) || 1);
    const pageSize = Math.min(
      MAX_PAGE_SIZE,
      Math.max(1, parseInt(c.req.query("pageSize") || String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE)
    );

    if (empty) {
      return c.json({
        success: true,
        data: {
          items: [],
          total: 0,
          page,
          pageSize,
          summary: { count: 0, monthly: 0, setup: 0, weightedMonthly: 0 },
        },
      });
    }

    const direction = dir === "desc" ? desc : asc;
    const nulls = NULLS_LAST[sort];
    const orderBy: SQL[] = [
      ...(nulls ? [nulls(now)] : []),
      direction(SORT_COLUMNS[sort](now)) as unknown as SQL,
      desc(schema.leads.id) as unknown as SQL,
    ];

    const ids = db
      .select({ id: schema.leads.id })
      .from(schema.leads)
      .where(where)
      .orderBy(...orderBy)
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .all()
      .map((r) => r.id);

    // Podsumowanie liczone na CAŁYM zbiorze po filtrach (nie tylko na stronie) —
    // pod listą stoi „N szans · MRR · ważony MRR”, a nie „N na tej stronie”.
    const sum = db
      .select({
        count: sql<number>`count(*)`,
        monthly: sql<number | null>`sum(coalesce(leads.estimated_monthly, 0))`,
        setup: sql<number | null>`sum(coalesce(leads.estimated_setup, 0))`,
        weighted: sql<number | null>`sum(coalesce(leads.estimated_monthly, 0) * ${STAGE_WEIGHT_SQL} / 100.0)`,
      })
      .from(schema.leads)
      .where(where)
      .get();

    return c.json({
      success: true,
      data: {
        items: loadLeads(db, ids, now),
        total: Number(sum?.count ?? 0),
        page,
        pageSize,
        summary: {
          count: Number(sum?.count ?? 0),
          monthly: Number(sum?.monthly ?? 0),
          setup: Number(sum?.setup ?? 0),
          weightedMonthly: Number(sum?.weighted ?? 0),
        },
      },
    });
  } catch (error) {
    return handleError(c, error, "listy szans");
  }
});

// ---------------------------------------------------------------------------
// GET /leads/pick — wąska wyszukiwarka szans do pickerów
// ---------------------------------------------------------------------------

/**
 * Szanse do pickerów (kalendarz handlowy, dialog kontaktu, filtr szans) —
 * otwarte w API_TAB_MAP także dla kluczy bez listy szans (`handlowy/kalendarz`,
 * `handlowy/aktywnosci`, `handlowy/kontakty`; docs/AUDYT-UPRAWNIEN-B.md #4, #7).
 * Dlatego zwraca WYŁĄCZNIE identyfikację: bez wartości szans (`estimated*`,
 * `probability`), danych prospektu, notatek i ofert. Filtry jak lista
 * (`q`, `includeClosed=1`, `salespersonId`), limit `?limit=` (max 50, dom. 10);
 * `?id=` zwraca jedną szansę (dociągnięcie wybranej po id).
 */
app.get("/pick", async (c) => {
  try {
    const user = getUser(c);
    const now = zonedNow();
    const limit = Math.min(50, Math.max(1, parseInt(c.req.query("limit") || "10", 10) || 10));
    let ids: number[];
    const idRaw = c.req.query("id");
    if (idRaw != null && idRaw !== "") {
      const id = Number(idRaw);
      if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, "Nieprawidłowe id szansy");
      ids = db
        .select({ id: schema.leads.id })
        .from(schema.leads)
        .where(and(eq(schema.leads.id, id), isNull(schema.leads.deletedAt), leadVisibleSql(salesScope(user))))
        .all()
        .map((r) => r.id);
    } else {
      const { conditions, empty } = listFilters(c, user, now);
      if (empty) return c.json({ success: true, data: [] });
      ids = db
        .select({ id: schema.leads.id })
        .from(schema.leads)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(schema.leads.lastActivityAt), desc(schema.leads.id))
        .limit(limit)
        .all()
        .map((r) => r.id);
    }
    const data = loadLeads(db, ids, now).map((l) => ({
      id: l.id,
      title: l.title,
      stage: l.stage,
      clientLabel: l.clientLabel,
      contractorId: l.contractorId,
      objectId: l.objectId,
      salespersonId: l.salespersonId,
      salespersonName: l.salespersonName,
    }));
    return c.json({ success: true, data });
  } catch (error) {
    return handleError(c, error, "wyszukiwania szans");
  }
});

// ---------------------------------------------------------------------------
// GET /leads/board — kanban
// ---------------------------------------------------------------------------

/**
 * Kolumny lejka. Otwarte etapy pokazują wszystko, zamknięte (Wygrane/Przegrane)
 * tylko ostatnie 30 dni — kanban ma pokazywać bieżącą pracę, a nie archiwum.
 * Sortowanie w kolumnie: gnijące na górze, potem najbliższe zamknięcie.
 */
/**
 * I5 (bughunt 2026-11, Ekipa A2) + T1-Ś3: suma „Wygrane” (kanban, pulpit) — wygrana na ISTNIEJĄCYM
 * obiekcie liczy PRZYROST abonamentu z migawki „było → będzie”, nowy obiekt — abonament zlecenia
 * (bez zlecenia: abonament szansy). Jedna reguła z lejkiem analityki: `wonLeadMonthly`
 * (src/lib/abonament-split.ts).
 */
function wonMonthlySum(where: SQL | undefined): number {
  // T1-Ś3: ta sama funkcja i te same kolumny co lejek analityki (`wonLeadMonthly`, src/lib/abonament-split.ts).
  const rows = db
    .select({
      kind: schema.leads.kind,
      wonChanges: schema.leads.wonChanges,
      orderChanges: sql<string | null>`${WON_ORDER_CHANGES_SQL}`,
      orderMonthly: sql<number | null>`${WON_ORDER_MONTHLY_SQL}`,
      estimatedMonthly: schema.leads.estimatedMonthly,
    })
    .from(schema.leads)
    .where(where)
    .all();
  let sum = 0;
  for (const r of rows) sum += wonLeadMonthly(r);
  return Math.round(sum * 100) / 100;
}

app.get("/board", async (c) => {
  try {
    const user = getUser(c);
    const now = zonedNow();
    const base: SQL[] = [isNull(schema.leads.deletedAt)];
    const own = leadVisibleSql(salesScope(user));
    if (own) base.push(own);

    const sp = salespersonCondition(c.req.query("salespersonId"), user);
    if (sp.cond) base.push(sp.cond);
    const q = (c.req.query("q") || "").trim();
    if (q) {
      const pattern = `%${q}%`;
      const cond = or(
        like(schema.leads.title, pattern), // identity-ok: szukajka kanbanu
        like(schema.leads.prospectName, pattern),
        like(schema.leads.city, pattern),
        sql`exists (select 1 from contractors ct where ct.id = leads.contractor_id and ct.name like ${pattern})`
      );
      if (cond) base.push(cond);
    }
    const service = serviceFilter(c.req.query("service"));
    if (service) {
      base.push(sql`exists (select 1 from json_each(coalesce(leads.services, '[]')) je where je.value = ${service})`);
    }
    // [zm. R3] Rodzaj szansy (uwaga F2b) — jak w `GET /leads`.
    const kinds = (c.req.query("kind") || "")
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is LeadKind => (LEAD_KINDS as readonly string[]).includes(s));
    if (kinds.length) base.push(inArray(schema.leads.kind, kinds));

    const closedSince = agoStamp(BOARD_CLOSED_DAYS).slice(0, 10);
    const rot = rottingSql(now);
    const columns = LEAD_STAGES.map((stage) => {
      if (sp.empty) return { stage, count: 0, monthly: 0, setup: 0, items: [] as LeadJson[] };
      const conds: SQL[] = [...base, eq(schema.leads.stage, stage)];
      if (stage === "wygrany") conds.push(sql`coalesce(leads.won_at, leads.updated_at) >= ${closedSince}`);
      if (stage === "przegrany") conds.push(sql`coalesce(leads.lost_at, leads.updated_at) >= ${closedSince}`);
      const where = and(...conds);
      const agg = db
        .select({
          count: sql<number>`count(*)`,
          monthly: sql<number | null>`sum(coalesce(leads.estimated_monthly, 0))`,
          setup: sql<number | null>`sum(coalesce(leads.estimated_setup, 0))`,
        })
        .from(schema.leads)
        .where(where)
        .get();
      const ids = db
        .select({ id: schema.leads.id })
        .from(schema.leads)
        .where(where)
        .orderBy(
          desc(rot) as unknown as SQL,
          sql`case when leads.expected_close_date is null then 1 else 0 end`,
          asc(schema.leads.expectedCloseDate) as unknown as SQL,
          desc(schema.leads.id) as unknown as SQL
        )
        .limit(BOARD_LIMIT)
        .all()
        .map((r) => r.id);
      return {
        stage,
        count: Number(agg?.count ?? 0),
        // I5: „Wygrane” — przyrost abonamentu przy rozbudowie/odnowieniu (`wonMonthlySum`).
        monthly: stage === "wygrany" ? wonMonthlySum(where) : Number(agg?.monthly ?? 0),
        setup: Number(agg?.setup ?? 0),
        items: loadLeads(db, ids, now),
      };
    });

    return c.json({ success: true, data: { columns } });
  } catch (error) {
    return handleError(c, error, "tablicy szans");
  }
});

// ---------------------------------------------------------------------------
// GET /leads/stats/pipeline — dane pulpitu
// ---------------------------------------------------------------------------

app.get("/stats/pipeline", async (c) => {
  try {
    const user = getUser(c);
    const now = zonedNow();
    const conds: SQL[] = [isNull(schema.leads.deletedAt)];
    // Pulpit: agregaty liczone WYŁĄCZNIE z widocznych szans (src/lib/sales-scope.ts).
    const own = leadVisibleSql(salesScope(user));
    if (own) conds.push(own);
    const sp = salespersonCondition(c.req.query("salespersonId"), user);
    if (sp.cond) conds.push(sp.cond);

    // `from`/`to` zawężają WYNIKI (wygrane i przegrane po dacie zamknięcia);
    // otwarty lejek jest z definicji „na teraz” i dat nie filtruje.
    const from = c.req.query("from");
    const to = c.req.query("to");

    const empty = {
      byStage: LEAD_STAGES.map((stage) => ({ stage, count: 0, monthly: 0, setup: 0 })),
      won: { count: 0, monthly: 0, setup: 0 },
      lost: { count: 0, byReason: [] as { reason: LeadLostReason; count: number }[] },
      rotting: 0,
      noNextActivity: 0,
    };
    if (sp.empty) return c.json({ success: true, data: empty });

    const rows = db
      .select({
        stage: schema.leads.stage,
        count: sql<number>`count(*)`,
        monthly: sql<number | null>`sum(coalesce(leads.estimated_monthly, 0))`,
        setup: sql<number | null>`sum(coalesce(leads.estimated_setup, 0))`,
      })
      .from(schema.leads)
      .where(and(...conds))
      .groupBy(schema.leads.stage)
      .all();
    const byStageMap = new Map(rows.map((r) => [r.stage, r]));
    const byStage = LEAD_STAGES.map((stage) => {
      const r = byStageMap.get(stage);
      return {
        stage,
        count: Number(r?.count ?? 0),
        monthly: Number(r?.monthly ?? 0),
        setup: Number(r?.setup ?? 0),
      };
    });

    const closedRange = (col: "won_at" | "lost_at"): SQL[] => {
      const out: SQL[] = [];
      if (from) out.push(sql`coalesce(leads.${sql.raw(col)}, leads.updated_at) >= ${from}`);
      if (to) out.push(sql`coalesce(leads.${sql.raw(col)}, leads.updated_at) <= ${to} || ' 23:59:59'`);
      return out;
    };

    const wonWhere = and(...conds, eq(schema.leads.stage, "wygrany"), ...closedRange("won_at"));
    const won = db
      .select({
        count: sql<number>`count(*)`,
        setup: sql<number | null>`sum(coalesce(leads.estimated_setup, 0))`,
      })
      .from(schema.leads)
      .where(wonWhere)
      .get();
    // QA W5 (B5): wygrana = faktyczna kwota zlecenia (łącznie z GI/OFI), potem abonament szansy;
    // I5 (bughunt 2026-11): na istniejącym obiekcie — przyrost abonamentu (`wonMonthlySum`).
    const wonMonthlyTotal = wonMonthlySum(wonWhere);

    const lostConds = and(...conds, eq(schema.leads.stage, "przegrany"), ...closedRange("lost_at"));
    const lostTotal = db
      .select({ count: sql<number>`count(*)` })
      .from(schema.leads)
      .where(lostConds)
      .get();
    const byReason = db
      .select({ reason: schema.leads.lostReason, count: sql<number>`count(*)` })
      .from(schema.leads)
      .where(lostConds)
      .groupBy(schema.leads.lostReason)
      .all()
      .filter((r): r is { reason: LeadLostReason; count: number } => r.reason != null)
      .map((r) => ({ reason: r.reason, count: Number(r.count) }))
      .sort((a, b) => b.count - a.count);

    const rotting = db
      .select({ count: sql<number>`count(*)` })
      .from(schema.leads)
      .where(and(...conds, rottingSql(now)))
      .get();
    const noNext = db
      .select({ count: sql<number>`count(*)` })
      .from(schema.leads)
      .where(
        and(
          ...conds,
          inArray(schema.leads.stage, [...LEAD_OPEN_STAGES]),
          sql`${nextActivitySql(now)} is null`
        )
      )
      .get();

    return c.json({
      success: true,
      data: {
        byStage,
        won: {
          count: Number(won?.count ?? 0),
          monthly: wonMonthlyTotal,
          setup: Number(won?.setup ?? 0),
        },
        lost: { count: Number(lostTotal?.count ?? 0), byReason },
        rotting: Number(rotting?.count ?? 0),
        noNextActivity: Number(noNext?.count ?? 0),
      },
    });
  } catch (error) {
    return handleError(c, error, "statystyk lejka");
  }
});

// ---------------------------------------------------------------------------
// GET /leads/:id — karta szansy
// ---------------------------------------------------------------------------

/**
 * Wiersz szansy albo 404. `includeDeleted` czyta też szanse z kosza (przywracanie).
 * Cudza szansa (poza zasięgiem handlowca, src/lib/sales-scope.ts) = 404 jak nieistniejąca —
 * dlatego KAŻDA trasa `/:id…` idzie przez tę funkcję z userem.
 */
function leadRow(id: number, user: User, includeDeleted = false) {
  const row = db.select().from(schema.leads).where(eq(schema.leads.id, id)).get();
  if (!row || (!includeDeleted && row.deletedAt)) throw new ApiError(404, "Szansa nie istnieje");
  assertLeadVisible(user, id);
  return row;
}

const ACTIVITY_FIELDS = {
  id: schema.calendarEvents.id,
  type: schema.calendarEvents.type,
  title: schema.calendarEvents.title,
  startAt: schema.calendarEvents.startAt,
  endAt: schema.calendarEvents.endAt,
  allDay: schema.calendarEvents.allDay,
  status: schema.calendarEvents.status,
} as const;

// ---------------------------------------------------------------------------
// GET /leads/nip-check/:nip — „kto to jest” przy zakładaniu szansy po NIP-ie
// ---------------------------------------------------------------------------

/**
 * Sprawdza NIP przed założeniem szansy: czy klient jest już w kartotece i czy ktoś
 * nie prowadzi już z nim otwartej szansy (P2-1, duplikaty). Celowo PONAD
 * widocznością „tylko swoje” — handlowiec nie widzi w słownikach klientów, z którymi
 * nic go nie łączy, a właśnie wtedy musi się dowiedzieć, że klient istnieje.
 *
 * Dlatego zwraca MINIMUM:
 *  - kontrahent: id (żeby podpiąć szansę), nazwa i miasto (te same dane są
 *    publiczne w wykazie VAT MF) + `mine` — czy to już mój klient. Bez telefonów,
 *    e-maili, adresów, obiektów, umów, kontaktów.
 *  - otwarte szanse z tym NIP-em (kontrahent albo prospekt): etap i handlowiec.
 *    Tytuł i id — wyłącznie dla szans, które pytający i tak widzi.
 * `?excludeLeadId=` pomija edytowaną szansę (dialog edycji nie ostrzega sam przed sobą).
 */
app.get("/nip-check/:nip", async (c) => {
  try {
    const user = getUser(c);
    const nip = normalizeNIP(c.req.param("nip"));
    if (!validateNIP(nip)) throw new ApiError(400, "Nieprawidłowy NIP (błędna suma kontrolna)");
    const excludeRaw = Number(c.req.query("excludeLeadId"));
    const excludeId = Number.isInteger(excludeRaw) && excludeRaw > 0 ? excludeRaw : null;
    const scope = salesScope(user);

    // Kilka kartotek z tym samym NIP-em (stare duplikaty) — bierzemy aktywną, najstarszą.
    const contractorRow = db
      .select({
        id: schema.contractors.id,
        name: schema.contractors.name,
        city: schema.contractors.city,
        active: schema.contractors.active,
        salespersonId: schema.contractors.salespersonId,
        spFirst: schema.salespeople.firstName,
        spLast: schema.salespeople.lastName,
      })
      .from(schema.contractors)
      .leftJoin(schema.salespeople, eq(schema.salespeople.id, schema.contractors.salespersonId))
      .where(eq(schema.contractors.nip, nip))
      .orderBy(desc(schema.contractors.active), asc(schema.contractors.id))
      .get();

    // QA W4 (B5): dla konta widzącego cały dział `mine` = „jestem opiekunem” (nie „widzę”);
    // `reachable` = klienta można podpiąć bez NIP-u (dawne znaczenie `mine`).
    const ownSidNip = scope.all ? salespersonIdForUser(db, user?.id) : null;
    let mine = true;
    if (contractorRow && scope.all) {
      mine = ownSidNip != null && contractorRow.salespersonId === ownSidNip;
    }
    let reachable = true;
    if (contractorRow && !scope.all) {
      mine = !!db
        .select({ id: schema.contractors.id })
        .from(schema.contractors)
        .where(and(eq(schema.contractors.id, contractorRow.id), contractorVisibleSql(scope)))
        .get();
      reachable = mine;
    }

    const clientCond = contractorRow
      ? or(eq(schema.leads.prospectNip, nip), eq(schema.leads.contractorId, contractorRow.id))
      : eq(schema.leads.prospectNip, nip);
    const rows = db
      .select({
        id: schema.leads.id,
        title: schema.leads.title,
        stage: schema.leads.stage,
        salespersonId: schema.leads.salespersonId,
        spFirst: schema.salespeople.firstName,
        spLast: schema.salespeople.lastName,
      })
      .from(schema.leads)
      .leftJoin(schema.salespeople, eq(schema.salespeople.id, schema.leads.salespersonId))
      .where(
        and(
          clientCond,
          isNull(schema.leads.deletedAt),
          inArray(schema.leads.stage, [...LEAD_OPEN_STAGES]),
          excludeId ? sql`${schema.leads.id} <> ${excludeId}` : undefined
        )
      )
      .orderBy(desc(schema.leads.updatedAt))
      .limit(20)
      .all();
    const visibleIds = new Set(
      rows.length && !scope.all
        ? db
            .select({ id: schema.leads.id })
            .from(schema.leads)
            .where(and(inArray(schema.leads.id, rows.map((r) => r.id)), leadVisibleSql(scope)))
            .all()
            .map((r) => r.id)
        : rows.map((r) => r.id)
    );

    // Faza 2, pkt 4: `?registry=1` — dane firmy z wykazu VAT MF (publiczny rejestr;
    // nazwa i adres siedziby do nowego prospekta). Awaria MF = `null`, bez błędu.
    // Paczka C: `registryStatus` odróżnia „nie figuruje” od awarii MF; REGON/KRS tylko do odczytu.
    let registry: { name: string; address: string; postalCode: string; city: string; statusVat: string | null; regon: string | null; krs: string | null } | null = null;
    let registryStatus: "found" | "not_found" | "error" | null = null;
    if (c.req.query("registry") === "1") {
      const res = await lookupCompanyByNip(nip);
      registryStatus = isMfError(res) ? "error" : res.found && res.company ? "found" : "not_found";
      if (!isMfError(res) && res.found && res.company) {
        const co = res.company;
        registry = {
          name: co.name,
          address: co.address || co.rawAddress,
          postalCode: co.postalCode,
          city: co.city,
          statusVat: co.statusVat,
          regon: co.regon || null,
          krs: co.krs || null,
        };
      }
    }

    return c.json({
      success: true,
      data: {
        nip,
        registry,
        registryStatus,
        contractor: contractorRow
          ? {
              id: contractorRow.id,
              name: contractorRow.name,
              city: contractorRow.city ?? null,
              active: !!contractorRow.active,
              mine,
              reachable,
              // Opiekun klienta (Faza 1, pkt 6) — „niczyj” (null) = szansę może założyć każdy.
              salespersonId: contractorRow.salespersonId ?? null,
              salespersonName: [contractorRow.spFirst, contractorRow.spLast].filter(Boolean).join(" ") || null,
            }
          : null,
        openLeads: rows.map((r) => {
          const visible = visibleIds.has(r.id);
          return {
            id: visible ? r.id : null,
            title: visible ? r.title : null,
            stage: r.stage,
            salespersonName: [r.spFirst, r.spLast].filter(Boolean).join(" ") || null,
            // „prowadzisz Ty” — u konta widzącego wszystko tylko własne szanse (B5, W4).
            mine: scope.all ? ownSidNip != null && r.salespersonId === ownSidNip : visible,
          };
        }),
      },
    });
  } catch (error) {
    return handleError(c, error, "sprawdzania NIP-u");
  }
});

app.get("/:id{[0-9]+}", async (c) => {
  try {
    const id = idParam(c);
    const user = getUser(c);
    const now = zonedNow();
    /*
     * Domknięcie 2026-11-28 (pkt 3): szansa w koszu — 410 `LEAD_IN_TRASH` z minimum do ekranu
     * „Ta szansa jest w koszu” (nazwa, kto/kiedy usunął). Tylko dla konta, które i tak ją widzi
     * (`leadRow` z `includeDeleted` sprawdza zasięg — cudza = 404 jak dotąd, bez wycieku nazwy).
     * Przywraca ten, kto może `POST /:id/restore` (zapis `handlowy/leady` + zasięg) — front liczy
     * to z tych samych uprawnień.
     */
    const trashed = leadRow(id, user, true);
    if (trashed.deletedAt) {
      const del = db
        .select({ userLabel: schema.activityLog.userLabel, createdAt: schema.activityLog.createdAt })
        .from(schema.activityLog)
        .where(and(eq(schema.activityLog.entityType, ENTITY), eq(schema.activityLog.entityId, id), eq(schema.activityLog.action, "deleted")))
        .orderBy(desc(schema.activityLog.id))
        .get();
      // 410 jest „heurystycznie cache'owalne” — bez `no-store` przeglądarka po „Przywróć” podawała
      // z pamięci podręcznej starą odpowiedź „w koszu” (sprawdzone w Chromium).
      c.header("Cache-Control", "no-store");
      return c.json(
        {
          success: false,
          error: "Ta szansa jest w koszu",
          code: "LEAD_IN_TRASH",
          lead: { id, title: trashed.title, deletedAt: trashed.deletedAt, deletedBy: del?.userLabel ?? null },
        },
        410
      );
    }
    // `loadLeads` czyta po id i o soft delete nic nie wie (obsługuje też `includeDeleted=1`).
    const lead = loadLead(db, id, now);
    if (!lead) throw new ApiError(404, "Szansa nie istnieje");

    const contacts = db
      .select({ contact: schema.contacts, contractorName: schema.contractors.name })
      .from(schema.contacts)
      .leftJoin(schema.contractors, eq(schema.contractors.id, schema.contacts.contractorId))
      .where(
        lead.contractorId != null
          ? or(eq(schema.contacts.leadId, id), eq(schema.contacts.contractorId, lead.contractorId))
          : eq(schema.contacts.leadId, id)
      )
      // K1 (bughunt 2026-11-K): osoby TEJ szansy pierwsze; etykieta szansy tylko przy nich (kontakt
      // klienta z innej szansy nie udaje osoby tej szansy).
      .orderBy(
        sql`CASE WHEN ${schema.contacts.leadId} = ${id} THEN 0 ELSE 1 END`,
        desc(schema.contacts.isPrimary),
        asc(schema.contacts.lastName),
        asc(schema.contacts.firstName)
      )
      .all()
      .map((r) =>
        contactJson(r.contact, { contractorName: r.contractorName ?? null, leadTitle: r.contact.leadId === id ? lead.title : null })
      );

    // Oferty i zlecenia szansy: pełne wiersze (na karcie jest ich kilka, nie tysiące).
    // Sumy ofert niosą koszty i marżę — te same pola, które /offers przycina bez
    // klucza `technical/oferty-koszty` (docs/AUDYT-UPRAWNIEN-B.md #2).
    /*
     * Bugfixy po 1.26.2 (pkt 1): wersja ZASTĄPIONA (w rodzinie nowsza wysłana/zaakceptowana —
     * ta sama reguła co win-prefill i zakładka Oferty, `offerSupersededBySync`) ma na karcie
     * status `superseded` + `supersededBy`, jak w `/offers`. Wtedy wszystkie filtry karty
     * „wysłana” same ją pomijają (wyróżniona, akcja wygranej, „Wygrana z tą ofertą”).
     * Wyłącznie odpowiedź karty — `offerRows` (win-prefill, kwoty) bez zmian.
     */
    const offerList = offerRows(id).map((r) => {
      const supersededBy = offerSupersededBySync(db, r);
      return supersededBy ? { ...r, status: "superseded" as const, supersededBy } : { ...r, supersededBy: null };
    });
    const offers = canSeeOfferCosts(c) ? offerList : redactOfferCosts(offerList);
    const orders = db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.leadId, id))
      .orderBy(desc(schema.orders.id))
      .all()
      .map((o) => ({
        ...o,
        objectServices: typeof o.objectServices === "string" ? safeJson(o.objectServices) : (o.objectServices ?? null),
      }));

    const events = db
      .select(ACTIVITY_FIELDS)
      .from(schema.calendarEvents)
      .where(and(eq(schema.calendarEvents.leadId, id), isNull(schema.calendarEvents.deletedAt)))
      .orderBy(asc(schema.calendarEvents.startAt), asc(schema.calendarEvents.id))
      .all();
    const open = events.filter((e) => e.status !== "done" && e.status !== "cancelled");
    const activities = {
      overdue: open.filter((e) => e.endAt < now),
      upcoming: open.filter((e) => e.endAt >= now),
      done: events.filter((e) => e.status === "done").reverse().slice(0, 50),
    };

    // Oś czasu: dziennik samej szansy + dziennik JEJ wydarzeń kalendarza —
    // „zadzwoniono, przełożono, dopisano notatkę” to historia szansy, nie kalendarza.
    const eventIds = db
      .select({ id: schema.calendarEvents.id })
      .from(schema.calendarEvents)
      .where(eq(schema.calendarEvents.leadId, id))
      .all()
      .map((r) => r.id);
    const historyWhere = eventIds.length
      ? or(
          and(eq(schema.activityLog.entityType, ENTITY), eq(schema.activityLog.entityId, id)),
          and(eq(schema.activityLog.entityType, "calendar_event"), inArray(schema.activityLog.entityId, eventIds))
        )
      : and(eq(schema.activityLog.entityType, ENTITY), eq(schema.activityLog.entityId, id));
    const history = db
      .select()
      .from(schema.activityLog)
      .where(historyWhere)
      .orderBy(desc(schema.activityLog.createdAt), desc(schema.activityLog.id))
      .limit(500)
      .all();

    // Skrót obiektu z kartoteki (Faza 1, pkt 5) — karta szansy nie wymaga klucza `objects`.
    const object = lead.objectId != null ? objectSummary(lead.objectId) : null;

    // Paczka D: oferty przepisane z V-Tools (osobne pole — karta pokazuje je obok ofert CRM),
    // stan wyłącznika (front chowa „+ Oferta z V-Tools”) i wybrana oferta szansy (źródło kwot w nagłówku).
    const externalOffers = externalOffersJson(db, id);
    const externalOffersEnabled = vtoolsOffersEnabled();
    const chosenOffer = chosenLeadOfferInfo(db, id);
    // Pliki sekcji „Ustalenia” (migracja 0130, src/routes/lead-attachments.ts).
    const notesAttachments = leadNotesAttachmentsJson(db, id);

    return c.json({
      success: true,
      data: {
        ...lead,
        object,
        contacts,
        offers,
        orders,
        activities,
        history,
        externalOffers,
        externalOffersEnabled,
        chosenOffer,
        notesAttachments,
      },
    });
  } catch (error) {
    return handleError(c, error, "karty szansy");
  }
});

/**
 * Oferty szansy w kształcie `OfferListRow` (frontend/src/lib/api.ts) — z sumami
 * i zakresem, bo karta szansy pokazuje je tą samą kolumną, co lista Ofert.
 * Liczymy tu, a nie w /offers, bo szansa bywa widoczna dla kogoś bez klucza Ofert.
 */
function offerRows(leadId: number) {
  const rows = db
    .select()
    .from(schema.offers)
    .where(eq(schema.offers.leadId, leadId))
    .orderBy(desc(schema.offers.date), desc(schema.offers.id))
    .all();
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const allSections = db.select().from(schema.offerSections).where(inArray(schema.offerSections.offerId, ids)).all();
  const allItems = db.select().from(schema.offerItems).where(inArray(schema.offerItems.offerId, ids)).all();
  const { values } = getCompanyConfig();
  const salesById = new Map(
    db
      .select({ id: schema.salespeople.id, firstName: schema.salespeople.firstName, lastName: schema.salespeople.lastName })
      .from(schema.salespeople)
      .all()
      .map((sp) => [sp.id, `${sp.firstName} ${sp.lastName}`.trim()])
  );
  return rows.map((r) => {
    const sections = allSections.filter((s) => s.offerId === r.id);
    const items = allItems.filter((i) => i.offerId === r.id);
    const withItems = new Set(items.map((i) => i.sectionId));
    const tags = new Set(sections.filter((s) => withItems.has(s.id)).map((s) => s.category));
    if (items.some((i) => i.billing === "monthly")) tags.add("abonament");
    const scope: string[] = OFFER_SECTION_CATEGORIES.filter((cat) => tags.has(cat));
    // Dzierżawa na końcu — to sposób rozliczenia, nie system (jak w /offers).
    if (r.leaseMode !== "none" && (r.leaseAnnualRate ?? 0) > 0) scope.push("dzierzawa");
    return {
      ...r,
      scope,
      salespersonName: r.salespersonId == null ? null : (salesById.get(r.salespersonId) ?? null),
      createdByLabel: r.createdBy,
      totals: computeOffer(r, sections, items, values.minMarginPct),
    };
  });
}

function safeJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// POST /leads, PUT /leads/:id
// ---------------------------------------------------------------------------

interface LeadPatch {
  title?: string;
  stage?: LeadStage;
  source?: LeadSource | null;
  contractorId?: number | null;
  prospectName?: string | null;
  prospectNip?: string | null;
  prospectPhone?: string | null;
  prospectEmail?: string | null;
  objectKind?: string | null;
  address?: string | null;
  city?: string | null;
  mapsUrl?: string | null;
  lat?: number | null;
  lng?: number | null;
  services?: LeadService[];
  estimatedMonthly?: number | null;
  estimatedSetup?: number | null;
  probability?: number | null;
  expectedCloseDate?: string | null;
  salespersonId?: number | null;
  objectId?: number | null;
  notes?: string | null;
  // Faza 2 (docs/PIPELINE-FAZA-2-KONTRAKT.md, migracja 0123)
  kind?: LeadKind;
  plannedObjectName?: string | null;
  installationType?: InstallationType | null;
  invoiceEmail?: string | null;
  siteContactId?: number | null;
  serviceStartDate?: string | null;
  contractMonths?: number | null;
  cameraCount?: number | null;
  prospectAddress?: string | null;
  prospectPostalCode?: string | null;
  prospectCity?: string | null;
}

/** Klucze adresu prospekta — ich obecność w body wyłącza dociąganie z wykazu VAT. */
const PROSPECT_ADDRESS_KEYS = ["prospectAddress", "prospectPostalCode", "prospectCity"] as const;

/** Liczba całkowita w zakresie albo null. */
function optIntIn(v: unknown, label: string, min: number, max: number, msg: string): number | null {
  const n = optInt(v, label);
  if (n === null) return null;
  if (n < min || n > max) throw new ApiError(400, msg);
  return n;
}

/** Body → patch. `partial` (PUT) przepisuje wyłącznie klucze, które przyszły. */
function parseLeadInput(b: Record<string, unknown>, partial: boolean): LeadPatch {
  const out: LeadPatch = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);

  if (!partial || has("title")) {
    const title = optText(b.title, "title", 200);
    if (!title) throw new ApiError(400, "Tytuł szansy jest wymagany");
    out.title = title;
  }
  if (has("stage")) {
    const stage = oneOf(b.stage, LEAD_STAGES, "stage");
    if (stage) out.stage = stage;
  }
  if (has("source")) out.source = oneOf(b.source, LEAD_SOURCES, "source");
  if (has("contractorId")) out.contractorId = optInt(b.contractorId, "contractorId");
  if (has("prospectName")) out.prospectName = optText(b.prospectName, "prospectName", 200);
  if (has("prospectNip")) {
    const nip = optText(b.prospectNip, "prospectNip", 20);
    // G13 (bughunt 2026-11): po zdjęciu prefiksu „PL” i separatorów dokładnie 10 cyfr —
    // `normalizeNIP` obcina do 10, więc 11. cyfra po cichu dawała (czasem poprawny) cudzy NIP.
    if (nip) {
      const bare = nip.trim().replace(/^PL/i, "");
      if (/[^\d\s.\-]/.test(bare) || bare.replace(/\D/g, "").length !== 10) {
        throw new GateError(400, "NIP musi mieć dokładnie 10 cyfr (bez prefiksu kraju)", { code: "INVALID_NIP" });
      }
    }
    if (nip && !validateNIP(normalizeNIP(nip))) {
      throw new ApiError(400, "Nieprawidłowy NIP prospekta (błędna suma kontrolna)");
    }
    out.prospectNip = nip ? normalizeNIP(nip) : null;
  }
  if (has("prospectPhone")) {
    out.prospectPhone = optText(b.prospectPhone, "prospectPhone", 60);
    // G10 (bughunt 2026-11): łagodnie — co najmniej 7 cyfr (format dowolny: +48, spacje, myślniki).
    if (out.prospectPhone && out.prospectPhone.replace(/\D/g, "").length < 7) {
      throw new GateError(400, "Telefon klienta: podaj numer (co najmniej 7 cyfr)", { code: "INVALID_PHONE" });
    }
  }
  if (has("prospectEmail")) {
    out.prospectEmail = optText(b.prospectEmail, "prospectEmail", 200);
    // G10: zły e-mail wychodził dopiero przy wygranej („E-mail kontrahenta musi być adresem e-mail”).
    if (out.prospectEmail && !isValidEmail(out.prospectEmail)) {
      throw new GateError(400, "Nieprawidłowy e-mail klienta", { code: "INVALID_EMAIL" });
    }
  }
  if (has("objectKind")) out.objectKind = optText(b.objectKind, "objectKind", 100);
  // Adres bez końcowego „województwo …”/„Polska” (geokoder z frontu je dokleja).
  // QA W3 (B5): bez końcowego członu równego miastu („ul. X 7, Płock” + city „Płock”).
  if (has("address")) out.address = stripTrailingCity(cleanAddressLine(optText(b.address, "address", 300)), typeof b.city === "string" ? b.city : null);
  if (has("city")) out.city = optText(b.city, "city", 120);
  if (has("mapsUrl")) out.mapsUrl = optMapsUrl(b.mapsUrl, "Pinezka (link Google Maps)");
  if (has("lat")) out.lat = optCoord(b.lat, "lat", 90);
  if (has("lng")) out.lng = optCoord(b.lng, "lng", 180);
  if (has("services")) out.services = parseServices(b.services) ?? [];
  if (has("estimatedMonthly")) {
    out.estimatedMonthly = optNumber(b.estimatedMonthly, "estimatedMonthly", "Abonament (szacunek)");
    // W3-3 (R4): kwota w rozsądnym zakresie — szansa jest źródłem prefillu wygranej.
    const e = amountError(out.estimatedMonthly, "Abonament (szacunek)");
    if (e) throw new ApiError(400, e);
  }
  if (has("estimatedSetup")) out.estimatedSetup = optNumber(b.estimatedSetup, "estimatedSetup", "Wdrożenie (szacunek)");
  if (has("probability")) out.probability = parseProbability(b.probability);
  if (has("expectedCloseDate")) out.expectedCloseDate = optDate(b.expectedCloseDate, "expectedCloseDate");
  if (has("salespersonId")) out.salespersonId = optInt(b.salespersonId, "salespersonId");
  if (has("objectId")) out.objectId = optInt(b.objectId, "objectId");
  if (has("notes")) out.notes = optText(b.notes, "notes", 20000);
  if (has("kind")) out.kind = oneOf(b.kind, LEAD_KINDS, "kind") ?? "nowy_obiekt";
  if (has("plannedObjectName")) out.plannedObjectName = optText(b.plannedObjectName, "plannedObjectName", 200);
  if (has("installationType")) out.installationType = oneOf(b.installationType, INSTALLATION_TYPES, "installationType");
  if (has("invoiceEmail")) {
    const email = optText(b.invoiceEmail, "invoiceEmail", 200);
    if (email && !isValidEmail(email)) throw new ApiError(400, "Nieprawidłowy e-mail do faktur");
    out.invoiceEmail = email;
  }
  if (has("siteContactId")) out.siteContactId = optInt(b.siteContactId, "siteContactId");
  if (has("serviceStartDate")) {
    out.serviceStartDate = optDate(b.serviceStartDate, "serviceStartDate");
    const e = termDateError(out.serviceStartDate, "Start usługi", "start");
    if (e) throw new ApiError(400, e);
  }
  if (has("contractMonths")) {
    // W3-3 (R4): 1–120 (wcześniej 1–240) — jedna granica dla szansy, oferty, zlecenia i wygranej.
    out.contractMonths = optIntIn(b.contractMonths, "contractMonths", 1, MAX_CONTRACT_MONTHS, `Długość umowy: 1–${MAX_CONTRACT_MONTHS} miesięcy`);
  }
  if (has("cameraCount")) {
    out.cameraCount = optIntIn(b.cameraCount, "cameraCount", 0, 10000, "Liczba kamer: 0–10000");
  }
  if (has("prospectAddress")) out.prospectAddress = optText(b.prospectAddress, "prospectAddress", 300);
  if (has("prospectPostalCode")) out.prospectPostalCode = optText(b.prospectPostalCode, "prospectPostalCode", 20);
  if (has("prospectCity")) out.prospectCity = optText(b.prospectCity, "prospectCity", 120);
  return out;
}

/**
 * Osoba kontaktowa na obiekcie: kontakt TEJ szansy albo jej kontrahenta.
 * Cudzy kontakt (innej szansy/klienta) = 400 — inaczej przez id dałoby się
 * podejrzeć dane osoby spoza zasięgu na karcie szansy i w zleceniu.
 */
function assertSiteContact(contactId: number, leadId: number | null, contractorId: number | null | undefined): void {
  const row = db
    .select({ id: schema.contacts.id, leadId: schema.contacts.leadId, contractorId: schema.contacts.contractorId })
    .from(schema.contacts)
    .where(eq(schema.contacts.id, contactId))
    .get();
  const ok =
    !!row &&
    ((leadId != null && row.leadId === leadId) || (contractorId != null && row.contractorId === contractorId));
  if (!ok) throw new ApiError(400, "Osoba kontaktowa na obiekcie musi być kontaktem tej szansy albo jej klienta");
}

/**
 * NIP → adres (Faza 2, pkt 4): prospekt z NIP-em bez adresu siedziby dostaje go
 * z wykazu VAT MF (z cache'u modułu mf-whitelist). Błąd sieci/rejestru = cisza:
 * adres to wygoda, a nie warunek zapisu szansy. Zmienia `patch` w miejscu,
 * uzupełniając WYŁĄCZNIE puste pola (`current` = stan sprzed zapisu przy PUT).
 */
async function fillProspectAddress(
  patch: LeadPatch,
  b: Record<string, unknown>,
  current?: { prospectNip: string | null; contractorId: number | null; prospectAddress: string | null; prospectCity: string | null }
): Promise<void> {
  if (PROSPECT_ADDRESS_KEYS.some((k) => Object.prototype.hasOwnProperty.call(b, k))) return;
  const nip = patch.prospectNip !== undefined ? patch.prospectNip : current?.prospectNip ?? null;
  const contractorId = patch.contractorId !== undefined ? patch.contractorId : current?.contractorId ?? null;
  if (!nip || contractorId != null) return;
  const nipChanged = !current || (patch.prospectNip !== undefined && patch.prospectNip !== current.prospectNip);
  if (!nipChanged && (current?.prospectAddress || current?.prospectCity)) return;
  const res = await lookupCompanyByNip(nip);
  if (isMfError(res) || !res.found || !res.company) return;
  const co = res.company;
  patch.prospectAddress = co.address || co.rawAddress || null;
  patch.prospectPostalCode = co.postalCode || null;
  patch.prospectCity = co.city || null;
}

/** `contact` w `POST /leads` — pierwsza osoba kontaktowa (imię ALBO nazwisko + telefon/e-mail). */
function parseFirstContact(raw: unknown): { firstName: string; lastName: string; phone: string | null; email: string | null; role: string | null } | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ApiError(400, "Nieprawidłowe pole: contact");
  const r = raw as Record<string, unknown>;
  const firstName = optText(r.firstName, "contact.firstName", 120) ?? "";
  const lastName = optText(r.lastName, "contact.lastName", 120) ?? "";
  const phone = optText(r.phone, "contact.phone", 60);
  const email = optText(r.email, "contact.email", 200);
  if (!firstName && !lastName && !phone && !email) return null;
  if (!firstName && !lastName) throw new ApiError(400, "Podaj imię albo nazwisko osoby kontaktowej");
  if (email && !isValidEmail(email)) throw new ApiError(400, "Nieprawidłowy e-mail osoby kontaktowej");
  return { firstName, lastName, phone, email, role: optText(r.role, "contact.role", 120) };
}

/** Pola śledzone w dzienniku przy edycji (§3.1 planu). */
const DIFF_FIELDS = [
  { key: "title" as const, label: "tytuł" },
  { key: "stage" as const, label: "etap", action: "stage_changed" as const },
  { key: "source" as const, label: "źródło" },
  { key: "salespersonId" as const, label: "handlowca" },
  { key: "estimatedMonthly" as const, label: "abonament" },
  { key: "estimatedSetup" as const, label: "wdrożenie" },
  { key: "probability" as const, label: "prawdopodobieństwo" },
  { key: "expectedCloseDate" as const, label: "przewidywane zamknięcie" },
  { key: "contractorId" as const, label: "kontrahenta" },
  { key: "city" as const, label: "miasto" },
  { key: "services" as const, label: "usługi" },
  { key: "kind" as const, label: "rodzaj szansy" },
  { key: "cameraCount" as const, label: "liczbę kamer" },
  { key: "contractMonths" as const, label: "długość umowy" },
  { key: "serviceStartDate" as const, label: "start usługi" },
];

/** Rekord do porównania w `logFieldDiffs` (JSON usług jako tekst). */
function diffSnapshot(row: typeof schema.leads.$inferSelect): Record<string, unknown> {
  return {
    title: row.title,
    stage: row.stage,
    source: row.source,
    salespersonId: row.salespersonId,
    estimatedMonthly: row.estimatedMonthly,
    estimatedSetup: row.estimatedSetup,
    probability: row.probability,
    expectedCloseDate: row.expectedCloseDate,
    contractorId: row.contractorId,
    city: row.city,
    services: Array.isArray(row.services) ? (row.services as string[]).join(", ") : null,
    kind: row.kind,
    cameraCount: row.cameraCount,
    contractMonths: row.contractMonths,
    serviceStartDate: row.serviceStartDate,
  };
}

/**
 * Kontrahent podpinany do szansy przez konto zawężone (src/lib/sales-scope.ts):
 * jeśli to jeszcze nie „mój klient”, wolno go wskazać WYŁĄCZNIE po NIP-ie
 * (`contractorNip` w body = NIP z kartoteki). Inaczej handlowiec mógłby podpiąć
 * dowolne id i przez to „przejąć” widoczność cudzego klienta bez znajomości
 * nawet jego NIP-u. Konto widzące cały dział — bez ograniczeń.
 */
function assertContractorReachable(user: User, contractorId: number, b: Record<string, unknown>): void {
  const scope = salesScope(user);
  if (scope.all) return;
  const own = db
    .select({ id: schema.contractors.id })
    .from(schema.contractors)
    .where(and(eq(schema.contractors.id, contractorId), contractorVisibleSql(scope)))
    .get();
  if (own) return;
  const row = db
    .select({ nip: schema.contractors.nip })
    .from(schema.contractors)
    .where(eq(schema.contractors.id, contractorId))
    .get();
  const claimed = typeof b.contractorNip === "string" ? normalizeNIP(b.contractorNip) : "";
  if (!row?.nip || !claimed || normalizeNIP(row.nip) !== claimed) {
    throw new ApiError(400, "Klienta spoza Twojego portfela wskaż po NIP-ie");
  }
}

/**
 * Nowa szansa musi wskazywać klienta: kontrahenta z kartoteki ALBO prospekta
 * z NIP-em. Osób prywatnych (bez NIP-u) nie obsługujemy — decyzja właściciela
 * 2026-11-26 (Faza 1, pkt 7); dawne `privatePerson` w body jest ignorowane.
 */
function assertClient(patch: LeadPatch, _b: Record<string, unknown>): void {
  if (patch.contractorId != null) return;
  if (!patch.prospectNip) {
    throw new ApiError(400, "Podaj NIP klienta — szanse prowadzimy tylko dla firm z NIP-em");
  }
  if (!patch.prospectName) throw new ApiError(400, "Podaj nazwę klienta");
}

/**
 * Obiekt z kartoteki wskazany w szansie (rozbudowa u obecnego klienta). Jedna
 * szansa = jeden obiekt KLIENTA SZANSY: obiekt innego kontrahenta (albo przy
 * prospekcie bez kartoteki) to 400 — inaczej convert/zlecenie podpinałyby
 * szansę pod cudzy obiekt. Konto zawężone musi mieć obiekt w zasięgu: widzi go
 * (`objectVisibleSql`) albo widzi jego kontrahenta; `contractorChecked` = klient
 * przeszedł w tym żądaniu `assertContractorReachable` (np. wskazany po NIP-ie),
 * więc jego obiekty wolno podpiąć. Poza zasięgiem = 404 jak nieistniejący.
 */
function assertObjectForLead(
  user: User,
  objectId: number,
  contractorId: number | null | undefined,
  contractorChecked: boolean
): void {
  const obj = db
    .select({ id: schema.objects.id, contractorId: schema.objects.contractorId })
    .from(schema.objects)
    .where(eq(schema.objects.id, objectId))
    .get();
  if (!obj) throw new ApiError(400, `Obiekt #${objectId} nie istnieje`);
  if (contractorId == null) {
    throw new ApiError(400, "Obiekt z kartoteki można wskazać dopiero po wybraniu klienta z kartoteki");
  }
  if (obj.contractorId !== contractorId) {
    throw new ApiError(400, "Obiekt należy do innego klienta niż klient szansy — odepnij obiekt albo zmień klienta");
  }
  const scope = salesScope(user);
  if (scope.all || contractorChecked) return;
  const visible =
    db
      .select({ id: schema.objects.id })
      .from(schema.objects)
      .where(and(eq(schema.objects.id, objectId), objectVisibleSql(scope)))
      .get() ??
    db
      .select({ id: schema.contractors.id })
      .from(schema.contractors)
      .where(and(eq(schema.contractors.id, contractorId), contractorVisibleSql(scope)))
      .get();
  if (!visible) throw new ApiError(404, "Obiekt nie istnieje");
}

const LOST_NEEDS_REASON = "Etap „przegrany” wymaga podania powodu";

/** 400 z kodem — przegrana bez powodu. */
function lostNeedsReason(): GateError {
  return new GateError(400, LOST_NEEDS_REASON, { code: "LOST_NEEDS_REASON" });
}

/**
 * Znaczniki zamknięcia przy zmianie etapu przez POST/PUT — ta sama reguła, co
 * `PATCH /stage`: „wygrany” wyłącznie przez convert (inaczej szansa wygrana bez
 * obiektu i bez okresów usług), „przegrany” tylko z powodem, a wyjście z etapu
 * zamkniętego czyści znaczniki. `wonAt` zostaje nietknięte (nie da się tu wejść
 * na „wygrany”), dlatego zwracamy go tylko przy opuszczaniu tego etapu.
 */
function closingFields(
  stage: LeadStage,
  b: Record<string, unknown>,
  before?: { lostAt: string | null }
): { lostAt: string | null | SQL; lostReason: LeadLostReason | null; lostNote: string | null; wonAt?: null } {
  if (stage === "przegrany") {
    const lostReason = oneOf(b.lostReason, LEAD_LOST_REASONS, "lostReason");
    if (!lostReason) throw lostNeedsReason();
    return {
      lostAt: before?.lostAt ?? sql`(datetime('now'))`,
      lostReason,
      lostNote: optText(b.lostNote, "lostNote", 2000),
      wonAt: null,
    };
  }
  return { lostAt: null, lostReason: null, lostNote: null, wonAt: null };
}

/**
 * S2-5 (test S2): wygrana „bez abonamentu” zapisuje na szansie `estimated_monthly = 0`, a poprzedni szacunek trzyma we wpisie
 * `won` dziennika (`field = estimated_monthly`, `old_value`). Cofnięcie wygranej (etap wygrany → otwarty/przegrany, PATCH /stage
 * albo PUT) przywraca ten szacunek — o ile od wygranej nikt go nie zmienił (nadal 0). Zwraca przywróconą wartość albo `undefined`.
 */
const WON_ESTIMATE_FIELD = "estimated_monthly";
function restoreEstimateAfterUnwin(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  before: { id: number; stage: string; estimatedMonthly: number | null },
  stage: string,
  user: Parameters<typeof logActivity>[1]["user"]
): number | null | undefined {
  if (before.stage !== "wygrany" || stage === "wygrany" || before.estimatedMonthly !== 0) return undefined;
  const won = tx
    .select({ field: schema.activityLog.field, oldValue: schema.activityLog.oldValue })
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, ENTITY), eq(schema.activityLog.entityId, before.id), eq(schema.activityLog.action, "won")))
    .orderBy(desc(schema.activityLog.id))
    .limit(1)
    .get();
  if (!won || won.field !== WON_ESTIMATE_FIELD) return undefined;
  const prev = won.oldValue == null || won.oldValue === "" ? null : Number(won.oldValue);
  const value = prev != null && Number.isFinite(prev) ? prev : null;
  if (value === 0) return undefined;
  tx.update(schema.leads).set({ estimatedMonthly: value }).where(eq(schema.leads.id, before.id)).run();
  logActivity(tx, {
    entityType: ENTITY,
    entityId: before.id,
    user,
    action: "updated",
    field: WON_ESTIMATE_FIELD,
    oldValue: 0,
    newValue: value,
    summary: `Cofnięcie wygranej „bez abonamentu” — przywrócono szacunek abonamentu: ${value != null ? `${value} zł/mies.` : "puste"}`,
  });
  return value;
}

/** QA W5 (B5): łączny abonament stanu „po zmianie” (ZDW + OFI + GI); null = brak kwot. */
function wonMonthly(after: { monthlyZdw?: number | null; monthlyOfi?: number | null; monthlyGi?: number | null }): number | null {
  const parts = [after.monthlyZdw, after.monthlyOfi, after.monthlyGi].filter((v): v is number => typeof v === "number");
  if (!parts.length) return null;
  const sum = Math.round(parts.reduce((a, b) => a + b, 0) * 100) / 100;
  return sum > 0 ? sum : null;
}

/**
 * QA W4 (B5): domyślny handlowiec szansy zakładanej przez konto bez własnego handlowca
 * (biuro/admin) — opiekun obiektu (`objects.salesperson_id`), a bez niego opiekun
 * klienta (`contractors.salesperson_id`). `null` = szansa bez opiekuna.
 */
function defaultLeadOwner(objectId: number | null, contractorId: number | null): number | null {
  if (objectId != null) {
    const o = db
      .select({ sid: schema.objects.salespersonId, cid: schema.objects.contractorId })
      .from(schema.objects)
      .where(eq(schema.objects.id, objectId))
      .get();
    if (o?.sid != null) return o.sid;
    if (contractorId == null && o?.cid != null) contractorId = o.cid;
  }
  if (contractorId != null) {
    const ct = db
      .select({ sid: schema.contractors.salespersonId })
      .from(schema.contractors)
      .where(eq(schema.contractors.id, contractorId))
      .get();
    if (ct?.sid != null) return ct.sid;
  }
  return null;
}

/**
 * G2 (bughunt 2026-11): szansa wygrana ze zleceniem (albo z zapisaną zmianą warunków odnowienia)
 * ma klienta, obiekt, rodzaj, usługi i warunki „zamrożone” — źródłem prawdy jest zlecenie/kartoteka.
 * Blokuje tylko RÓŻNICĘ (front może odesłać cały formularz z niezmienionymi wartościami);
 * notatki, opiekun, kontakty, tytuł i reszta pól — edytowalne.
 */
const WON_FROZEN_FIELDS: { key: keyof LeadPatch; label: string }[] = [
  { key: "contractorId", label: "klient" },
  { key: "prospectNip", label: "NIP klienta" },
  { key: "objectId", label: "obiekt" },
  { key: "kind", label: "rodzaj szansy" },
  { key: "services", label: "usługi" },
  { key: "estimatedMonthly", label: "abonament" },
  { key: "estimatedSetup", label: "wdrożenie" },
  { key: "cameraCount", label: "liczba kamer" },
  { key: "contractMonths", label: "długość umowy" },
];

function assertWonLeadFrozen(before: typeof schema.leads.$inferSelect, patch: LeadPatch): void {
  if (before.orderId == null && before.wonChanges == null) return;
  const norm = (k: keyof LeadPatch, v: unknown): unknown => {
    if (k === "services") return Array.isArray(v) ? [...(v as string[])].sort().join(",") : "";
    if (typeof v === "number") return Math.round(v * 100) / 100;
    return v ?? null;
  };
  // R7 (ADV2B-1): pole zamrożone wysłane jako `null` (pusty) albo z wartością równą obecnej
  // to „bez zmiany” — okno „Edytuj szansę” historycznie wysyła `prospectNip: null` przy kliencie
  // z kartoteki i `objectId: null` przy szansie „nowy obiekt”. Takie klucze ZDEJMUJEMY z patcha,
  // żeby zapis nigdy po cichu nie zerował obiektu/NIP-u/warunków wygranej szansy.
  const changed: typeof WON_FROZEN_FIELDS = [];
  for (const f of WON_FROZEN_FIELDS) {
    const v = patch[f.key];
    if (v === undefined) continue;
    const empty = v === null || (f.key === "services" && Array.isArray(v) && v.length === 0);
    if (empty || norm(f.key, v) === norm(f.key, (before as Record<string, unknown>)[f.key])) {
      delete patch[f.key];
      continue;
    }
    changed.push(f);
  }
  if (!changed.length) return;
  const where = before.orderId != null
    ? "Szansa jest wygrana i ma zlecenie — zmiany warunków wprowadź na zleceniu"
    : "Szansa jest wygrana, a nowe warunki zapisano na obiekcie — zmiany wprowadź w kartotece obiektu";
  throw new GateError(409, `${where} (nie można zmienić: ${changed.map((f) => f.label).join(", ")})`, {
    code: "LEAD_WON_FROZEN",
    fields: changed.map((f) => f.key),
  });
}

app.post("/", async (c) => {
  try {
    const user = getUser(c);
    const b = await body(c);
    const patch = parseLeadInput(b, false);
    assertLeadRefs(db, patch);
    const scope = salesScope(user);
    // Opiekun nowej szansy: handlowiec zalogowanego konta. Wskazać innego może
    // tylko konto widzące cały dział (admin / `handlowy/wszystkie`); bez podanego
    // `salespersonId` także ono dostaje szansę na siebie.
    const ownSid = salespersonIdForUser(db, user?.id);
    // QA W4 (B5): konto bez własnego rekordu handlowca (biuro/admin), które nie wskazało
    // handlowca (brak klucza albo `null`) — opiekun obiektu, potem opiekun klienta; gdy
    // żadnego — bez handlowca (widzi ją kierownik, `noOwner` w odpowiedzi). Handlowiec — on sam.
    const explicitSp = scope.all && Object.prototype.hasOwnProperty.call(b, "salespersonId") && patch.salespersonId != null;
    if (!explicitSp) {
      patch.salespersonId = ownSid ?? (scope.all ? defaultLeadOwner(patch.objectId ?? null, patch.contractorId ?? null) : null);
    }
    assertClient(patch, b);
    if (patch.contractorId != null) {
      // Prospekt i kontrahent wykluczają się — dane klienta są w kartotece.
      assertContractorReachable(user, patch.contractorId, b);
    }
    if (patch.objectId != null) {
      assertObjectForLead(user, patch.objectId, patch.contractorId, patch.contractorId != null);
    }
    if (patch.siteContactId != null) assertSiteContact(patch.siteContactId, null, patch.contractorId);
    if (patch.stage === "wygrany") throw wonOnlyByWin();
    const firstContact = parseFirstContact(b.contact);
    const closing = closingFields(patch.stage ?? "nowy", b);
    await fillProspectAddress(patch, b);

    const id = db.transaction((tx) => {
      const row = tx
        .insert(schema.leads)
        .values({
          title: patch.title!,
          stage: patch.stage ?? "nowy",
          source: patch.source ?? null,
          contractorId: patch.contractorId ?? null,
          prospectName: patch.prospectName ?? null,
          prospectNip: patch.prospectNip ?? null,
          prospectPhone: patch.prospectPhone ?? null,
          prospectEmail: patch.prospectEmail ?? null,
          objectKind: patch.objectKind ?? null,
          address: patch.address ?? null,
          city: patch.city ?? null,
          mapsUrl: patch.mapsUrl ?? null,
          lat: patch.lat ?? null,
          lng: patch.lng ?? null,
          services: patch.services ?? [],
          estimatedMonthly: patch.estimatedMonthly ?? null,
          estimatedSetup: patch.estimatedSetup ?? null,
          probability: patch.probability ?? null,
          expectedCloseDate: patch.expectedCloseDate ?? null,
          salespersonId: patch.salespersonId ?? null,
          objectId: patch.objectId ?? null,
          kind: patch.kind ?? "nowy_obiekt",
          plannedObjectName: patch.plannedObjectName ?? null,
          installationType: patch.installationType ?? null,
          invoiceEmail: patch.invoiceEmail ?? null,
          siteContactId: patch.siteContactId ?? null,
          serviceStartDate: patch.serviceStartDate ?? null,
          contractMonths: patch.contractMonths ?? null,
          cameraCount: patch.cameraCount ?? null,
          prospectAddress: patch.prospectAddress ?? null,
          prospectPostalCode: patch.prospectPostalCode ?? null,
          prospectCity: patch.prospectCity ?? null,
          lostAt: closing.lostAt,
          lostReason: closing.lostReason,
          lostNote: closing.lostNote,
          // Świeża szansa nie gnije od pierwszej sekundy — znacznik startuje „teraz”.
          lastActivityAt: sql`(datetime('now'))`,
          notes: patch.notes ?? null,
          createdBy: user?.id ?? null,
          updatedBy: user?.id ?? null,
        })
        .returning({ id: schema.leads.id })
        .get();
      // Pierwsza osoba kontaktowa w tym samym zapisie (Faza 2, ADWERSARZ-2 W7): dialog
      // nie musi robić drugiego wywołania, a szansa od razu spełnia bramkę „kontakt”.
      if (firstContact) {
        tx.insert(schema.contacts)
          .values({
            ...firstContact,
            leadId: row.id,
            // K2-1 (R3): osoba trafia do kartoteki ISTNIEJĄCEGO klienta/obiektu tylko od
            // opiekuna albo biura — przy kliencie spoza portfela zostaje przy szansie.
            contractorId: patch.contractorId != null && canWriteContractorRecord(user, patch.contractorId, tx) ? patch.contractorId : null,
            objectId: patch.objectId != null && canWriteObjectRecord(user, patch.objectId, tx) ? patch.objectId : null,
            createdBy: user?.id ?? null,
          })
          .run();
      }
      // Bramka (Faza 2): szansa założona od razu na dalszym etapie musi mieć jego komplet.
      // Liczona na zapisanym wierszu (kontakty klienta itd.) — błąd wycofuje insert.
      if ((patch.stage ?? "nowy") !== "nowy") {
        assertStageTransition(loadReadinessInput(tx, row.id)!, "nowy", patch.stage!, true);
      }
      logActivity(tx, {
        entityType: ENTITY,
        entityId: row.id,
        user,
        action: "created",
        summary: `Utworzono szansę „${patch.title}”`,
      });
      return row.id;
    });

    return c.json({ success: true, data: loadLead(db, id) }, 201);
  } catch (error) {
    return handleError(c, error, "zapisu szansy");
  }
});

app.put("/:id{[0-9]+}", async (c) => {
  try {
    const user = getUser(c);
    const id = idParam(c);
    const before = leadRow(id, user);
    const b = await body(c);
    const patch = parseLeadInput(b, true);
    assertLeadRefs(db, patch);
    assertWonLeadFrozen(before, patch);
    const contractorChanged = patch.contractorId !== undefined && patch.contractorId !== before.contractorId;
    if (patch.contractorId != null && contractorChanged) {
      assertContractorReachable(user, patch.contractorId, b);
    }
    // Obiekt sprawdzamy, gdy zmienia się on albo klient — obiekt musi zostać
    // przy kliencie szansy (zmiana klienta przy starym obiekcie = 400).
    const nextObjectId = patch.objectId !== undefined ? patch.objectId : before.objectId;
    const nextContractorId = patch.contractorId !== undefined ? patch.contractorId : before.contractorId;
    if (nextObjectId != null && (patch.objectId !== undefined || contractorChanged)) {
      assertObjectForLead(user, nextObjectId, nextContractorId, contractorChanged && nextContractorId != null);
    }
    // Edycja nie może „zgubić” klienta: szansa, która miała kontrahenta albo NIP,
    // musi go mieć dalej (stare szanse bez NIP-u zapisują się jak dotąd).
    const merged = { ...before, ...patch };
    if ((before.contractorId != null || before.prospectNip) && merged.contractorId == null && !merged.prospectNip) {
      assertClient({ contractorId: merged.contractorId, prospectNip: merged.prospectNip, prospectName: merged.prospectName }, b);
    }
    // Bramka TYLKO przy zmianie etapu (Faza 2): zwykły zapis pól nigdy nie blokuje.
    // Liczona na stanie PO zapisie (w transakcji niżej), z regułami przejść jak `PATCH /stage`.
    // G11 (bughunt 2026-11): odnowienie nie ma „Wizji” — zmiana rodzaju na odnowienie przy szansie
    // stojącej na wizji cofa ją na „Kontakt” (wstecz, bez bramki). Jawny skok NA wizję łapie bramka.
    const nextKind = patch.kind ?? before.kind;
    if (nextKind === "odnowienie" && before.stage === "wizja" && (patch.stage === undefined || patch.stage === "wizja")) {
      patch.stage = "kontakt";
    }
    const stageChanged = patch.stage !== undefined && patch.stage !== before.stage;
    if (stageChanged && patch.stage === "wygrany") throw wonOnlyByWin();
    const closing = stageChanged ? closingFields(patch.stage!, b, before) : {};
    if (patch.siteContactId != null && (patch.siteContactId !== before.siteContactId || contractorChanged)) {
      assertSiteContact(patch.siteContactId, id, nextContractorId);
    }
    // G8 (bughunt 2026-11): zmiana klienta zeruje „kontakt na obiekcie”, który nie jest kontaktem
    // tej szansy ani nowego klienta (inaczej osoba poprzedniego klienta trafiała na zlecenie).
    if (contractorChanged && patch.siteContactId === undefined && before.siteContactId != null) {
      const sc = db
        .select({ leadId: schema.contacts.leadId, contractorId: schema.contacts.contractorId })
        .from(schema.contacts)
        .where(eq(schema.contacts.id, before.siteContactId))
        .get();
      const keep = !!sc && (sc.leadId === id || (nextContractorId != null && sc.contractorId === nextContractorId));
      if (!keep) patch.siteContactId = null;
    }
    await fillProspectAddress(patch, b, before);
    // QA W3 (B5): adres bez zdublowanego miasta także przy zapisie samego adresu albo samego miasta.
    if (patch.address !== undefined && patch.city === undefined) {
      patch.address = stripTrailingCity(patch.address, before.city);
    } else if (patch.city !== undefined && patch.address === undefined && before.address) {
      const stripped = stripTrailingCity(before.address, patch.city);
      if (stripped !== before.address) patch.address = stripped;
    }

    let closedEvents: number[] = [];
    db.transaction((tx) => {
      tx.update(schema.leads)
        .set({ ...patch, ...closing, updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
        .where(eq(schema.leads.id, id))
        .run();
      // Bez kontroli zasięgu: przepisanie szansy na kolegę jest dozwolone, a po nim
      // szansa wypada z zasięgu autora zmiany — nie wolno wtedy wycofać zapisu.
      const after = tx.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
      if (stageChanged) {
        const inp = loadReadinessInput(tx, id)!;
        // Reguła „cofnięcie z wygranej” patrzy na stan SPRZED zapisu (zlecenie/zmiana warunków).
        inp.lead = { ...inp.lead, orderId: before.orderId, wonChanges: before.wonChanges };
        assertStageTransition(inp, before.stage, after.stage);
      }
      logFieldDiffs(tx, {
        entityType: ENTITY,
        entityId: id,
        user,
        before: diffSnapshot(before),
        after: diffSnapshot(after),
        fields: DIFF_FIELDS,
      });
      // S2-5: cofnięcie wygranej „bez abonamentu” przez edycję — szacunek wraca, chyba że ta edycja podaje własny.
      if (stageChanged && patch.estimatedMonthly === undefined) restoreEstimateAfterUnwin(tx, before, after.stage, user);
      if (stageChanged && after.stage === "przegrany") {
        logActivity(tx, {
          entityType: ENTITY,
          entityId: id,
          user,
          action: "lost",
          field: "lost_reason",
          newValue: after.lostReason,
          summary: `Szansa przegrana (${after.lostReason})${after.lostNote ? `: ${after.lostNote}` : ""}`,
        });
        // D3-2 (R4): przegrana zamyka oczekującą prośbę o projekt i jej zadanie techniczne.
        closedEvents = closeLeadProjectRequests(tx, id, user, "Szansa przegrana — prośba o projekt zamknięta").eventIds;
      }
      // J11 (c) (bughunt 2026-11): tytuł/adres/obiekt/opiekun szansy → otwarte zadanie prośby o projekt.
      closedEvents.push(...syncLeadProjectRequestEvents(tx, id, user, before));
      // Edycja szansy to też ruch na szansie — inaczej „cisza > 7 dni” liczyłaby
      // się mimo tego, że handlowiec właśnie przy niej pracował.
      touchLead(tx, id);
    });
    if (closedEvents.length) {
      publishCalendarChange({ department: "technical", kind: "updated", eventIds: closedEvents, actorUserId: user?.id ?? null });
    }

    return c.json({ success: true, data: loadLead(db, id) });
  } catch (error) {
    return handleError(c, error, "zapisu szansy");
  }
});

// ---------------------------------------------------------------------------
// PATCH /leads/:id/stage — stepper na karcie i drag&drop kanbanu
// ---------------------------------------------------------------------------


app.patch("/:id{[0-9]+}/stage", async (c) => {
  try {
    const user = getUser(c);
    const id = idParam(c);
    const before = leadRow(id, user);
    const b = await body(c);
    const stage = oneOf(b.stage, LEAD_STAGES, "stage");
    if (!stage) throw new ApiError(400, "Etap jest wymagany");
    const lostReason = oneOf(b.lostReason, LEAD_LOST_REASONS, "lostReason");
    const lostNote = optText(b.lostNote, "lostNote", 2000);
    // Przegrana bez powodu jest bezużyteczna w statystykach — i tylko tu można
    // ją jeszcze wyegzekwować, bo potem nikt do tej szansy nie wróci.
    if (stage === "przegrany" && !lostReason) throw lostNeedsReason();
    // Bramka etapu docelowego + reguły przejść (Faza 2): „wygrany” tylko przez `win`.
    if (stage !== before.stage) assertStageTransition(loadReadinessInput(db, id)!, before.stage, stage);

    let closedEvents: number[] = [];
    db.transaction((tx) => {
      tx.update(schema.leads)
        .set({
          stage,
          // Znaczniki zamknięcia stawia i CZYŚCI backend — cofnięcie szansy do
          // otwartego etapu musi ją znów wpuścić do lejka.
          wonAt: stage === "wygrany" ? (before.wonAt ?? sql`(datetime('now'))`) : null,
          lostAt: stage === "przegrany" ? (before.lostAt ?? sql`(datetime('now'))`) : null,
          lostReason: stage === "przegrany" ? lostReason : null,
          lostNote: stage === "przegrany" ? lostNote : null,
          updatedBy: user?.id ?? null,
          updatedAt: sql`(datetime('now'))`,
        })
        .where(eq(schema.leads.id, id))
        .run();

      if (before.stage !== stage) {
        restoreEstimateAfterUnwin(tx, before, stage, user);   // S2-5
        logActivity(tx, {
          entityType: ENTITY,
          entityId: id,
          user,
          action: "stage_changed",
          field: "stage",
          oldValue: before.stage,
          newValue: stage,
          summary: `Etap: ${STAGE_LABELS[before.stage]} → ${STAGE_LABELS[stage]}`,
        });
        if (stage === "wygrany") {
          logActivity(tx, {
            entityType: ENTITY,
            entityId: id,
            user,
            action: "won",
            summary: `Szansa wygrana: „${before.title}”`,
          });
        }
        if (stage === "przegrany") {
          logActivity(tx, {
            entityType: ENTITY,
            entityId: id,
            user,
            action: "lost",
            field: "lost_reason",
            newValue: lostReason,
            summary: `Szansa przegrana (${lostReason})${lostNote ? `: ${lostNote}` : ""}`,
          });
          // D3-2 (R4): przegrana zamyka oczekującą prośbę o projekt i jej zadanie techniczne.
          closedEvents = closeLeadProjectRequests(tx, id, user, "Szansa przegrana — prośba o projekt zamknięta").eventIds;
        }
      }
      touchLead(tx, id);
    });
    if (closedEvents.length) {
      publishCalendarChange({ department: "technical", kind: "updated", eventIds: closedEvents, actorUserId: user?.id ?? null });
    }

    return c.json({ success: true, data: loadLead(db, id) });
  } catch (error) {
    return handleError(c, error, "zmiany etapu szansy");
  }
});

// ---------------------------------------------------------------------------
// POST /leads/:id/convert — USUNIĘTA (Faza 2, pkt 8): jedyne drzwi do wygranej to
// `POST /leads/:id/win` (zlecenie albo — przy odnowieniu — zmiana warunków obiektu).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// GET /leads/:id/order-prefill — stan formularza zlecenia (§3.4)
// ---------------------------------------------------------------------------

/**
 * Usługi szansy → usługi obiektu. Od Fazy 2 to TEN SAM słownik (rejestr usług),
 * więc mapowanie jest tożsamością; zostaje filtr na wypadek śmieci w JSON-ie
 * (stara „ochrona” → `ofi` dla wierszy sprzed migracji 0123).
 */
function leadServiceKeys(raw: unknown): ServiceKey[] {
  if (!Array.isArray(raw)) return [];
  const out: ServiceKey[] = [];
  for (const v of raw) {
    const k = normalizeServiceKey(v);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

app.get("/:id{[0-9]+}/order-prefill", async (c) => {
  try {
    const user = getUser(c);
    const id = idParam(c);
    const lead = leadRow(id, user);

    // Osoba kontaktowa: K1 (bughunt 2026-11-K, ekipa K2) — jak przy wygranej (`buildWinContext`): najpierw
    // osoba TEJ szansy (u stałego klienta każda budowa ma swoją), dopiero bez niej główny/najstarszy kontakt klienta.
    const contact = db
      .select()
      .from(schema.contacts)
      .where(
        lead.contractorId != null
          ? or(eq(schema.contacts.leadId, id), eq(schema.contacts.contractorId, lead.contractorId))
          : eq(schema.contacts.leadId, id)
      )
      .orderBy(
        sql`CASE WHEN ${schema.contacts.leadId} = ${id} THEN 0 ELSE 1 END`,
        desc(schema.contacts.isPrimary),
        asc(schema.contacts.id)
      )
      .get();
    const contractor = lead.contractorId
      ? db.select().from(schema.contractors).where(eq(schema.contractors.id, lead.contractorId)).get()
      : undefined;
    // Szansa po konwersji (albo podpięta ręcznie) ma już obiekt w kartotece —
    // pinezka z niego jest DOKŁADNIEJSZA niż to, co handlowiec wpisał w lejku.
    const object = lead.objectId
      ? db.select().from(schema.objects).where(eq(schema.objects.id, lead.objectId)).get()
      : undefined;

    /*
     * NAZWISKO DO FORMULARZA. Pierwsza jest osoba kontaktowa (encja `contacts`),
     * potem jednotekstowa `contractors.contact_person` z kartoteki, a na końcu
     * nazwa prospekta. Bez tej drabinki szansa na istniejącego kontrahenta bez
     * osobnego kontaktu dawała formularz z pustym „Osoba zlecająca” — polem
     * wymaganym, którego handlowiec i tak musiałby szukać w kartotece.
     */
    const contactName = contact
      ? `${contact.firstName} ${contact.lastName}`.trim()
      : contractor?.contactPerson || lead.prospectName || "";
    const services = leadServiceKeys(lead.services);
    const uniq = services;
    const today = zonedNow().slice(0, 10);

    /*
     * OBIEKT I LOKALIZACJA (Faza 0, pkt 6). Szansa z obiektem w kartotece
     * (wskazanym, ze zlecenia albo z konwersji): nazwa, adres, współrzędne
     * i link idą z OBIEKTU — to on jest prawdą o miejscu, a tytuł szansy to
     * etykieta handlowca („Biurowiec — kamery”). Pola, których obiekt nie ma,
     * uzupełnia szansa. Link: `objects.maps_url`, potem współrzędne obiektu,
     * potem pinezka szansy (link, a bez niego jej lat/lng).
     */
    const mapsFrom = (lat: number | null | undefined, lng: number | null | undefined) =>
      lat != null && lng != null ? `https://www.google.com/maps?q=${lat},${lng}` : "";
    const objectHasCoords = object?.latitude != null && object?.longitude != null;
    const objectMapsUrl = object?.mapsUrl || mapsFrom(object?.latitude, object?.longitude);
    const locationUrl = objectMapsUrl || lead.mapsUrl || mapsFrom(lead.lat, lead.lng);
    const lat = objectHasCoords ? object!.latitude : lead.lat;
    const lng = objectHasCoords ? object!.longitude : lead.lng;

    /*
     * A5 (ankieta zlecenia 2026-11-28): warunki handlowe z TEJ SAMEJ funkcji co arkusz wygranej (`buildWinContext`,
     * domyślnie wybrana oferta szansy — CRM albo V-Tools): kwoty i linie GI/OFI z oferty zamiast szacunku, długość
     * umowy, dzierżawa, liczba kamer, numer V-Tools, linia „Wdrożenie wg oferty …” w uwagach, kontakt na obiekcie,
     * termin startu i typ instalacji z szansy. Osoby, płatnik i lokalizacja zostają jak dotąd (niżej).
     * A4: `win` mówi formularzowi, czy wysłanie może zamknąć szansę wspólną ścieżką `POST /leads/:id/win`.
     */
    /*
     * R3 (retest ankiety 2026-11-28): `?offerId=` (ujemne = V-Tools, jak w arkuszu wygranej) — formularz z kilkoma
     * ofertami szansy daje wybór „Zlecenie wg oferty: …” i po zmianie pobiera warunki WYBRANEJ oferty. Bez parametru —
     * wybór domyślny arkusza (`pickLeadOffer`, ta sama reguła co `chosenOffer` karty szansy).
     */
    const rawOfferChoice = c.req.query("offerId");
    const offerChoice = rawOfferChoice ? optInt(rawOfferChoice, "offerId") ?? undefined : undefined;
    let winCtx: WinContext | null = null;
    try {
      winCtx = buildWinContext(user, lead, offerChoice);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      // Oferta spoza szansy (np. usunięta w międzyczasie) — 400 jak w arkuszu, a nie cichy wybór domyślny.
      if (offerChoice !== undefined) throw e;
    }
    const wv = winCtx?.prefill.values;
    const numStr = (v: number | null | undefined) => (v != null && Number.isFinite(v) ? String(v) : "");
    const selectedOffer = winCtx?.prefill.offers.find((o) => o.id === winCtx!.prefill.selectedOfferId) ?? null;
    const winBlock =
      lead.orderId != null
        ? "Szansa ma już zlecenie"
        : lead.wonChanges != null
          ? "Szansa jest już wygrana (odnowienie bez zlecenia)"
          : lead.stage === "przegrany"
            ? "Szansa jest przegrana"
            : lead.kind === "odnowienie"
              ? "Odnowienie zapisuje się wygraną na karcie szansy (bez zlecenia)"
              : !winCtx
                ? "Nie udało się przygotować wygranej"
                : null;
    // A10: kwoty obiektu szansy (jak karta szansy — obiekt szansy jest „mój” w sales-scope), bez klucza Obiektów.
    const objSum = lead.objectId != null ? objectSummary(lead.objectId) : null;
    const siteFromLead = lead.siteContactId != null && !!wv;

    return c.json({
      success: true,
      data: {
        leadId: lead.id,
        leadTitle: lead.title,
        leadStage: lead.stage,
        leadKind: lead.kind ?? null,
        // Szansa z już założonym zleceniem: formularz ma o tym powiedzieć ZANIM
        // ktoś wypełni siedem kroków — backend i tak odrzuci zapis (409).
        leadOrderId: lead.orderId,
        salespersonId: lead.salespersonId,
        payerContractorId: lead.contractorId,
        objectId: lead.objectId,
        requesterName: contactName,
        requesterPhone: contact?.phone ?? lead.prospectPhone ?? "",
        requesterEmail: contact?.email ?? lead.prospectEmail ?? "",
        payerName: contractor?.name ?? lead.prospectName ?? "",
        payerNip: contractor?.nip ?? lead.prospectNip ?? "",
        payerInvoiceEmail: lead.invoiceEmail || contractor?.email || lead.prospectEmail || "",
        objectName: object?.name || lead.plannedObjectName || lead.title,
        objectKind: object?.objectKind || lead.objectKind || "",
        objectAddress: object?.address || lead.address || "",
        objectCity: object?.city || lead.city || "",
        objectLocationUrl: locationUrl,
        // Współrzędne obiektu (albo szansy) — formularz zlecenia ich jeszcze nie
        // ma w stanie, ale prefill niesie je dla mapy/obliczeń dojazdu.
        objectLat: lat ?? null,
        objectLng: lng ?? null,
        contactPerson: contactName,
        contactPhone: contact?.phone ?? lead.prospectPhone ?? "",
        contactEmail: contact?.email ?? lead.prospectEmail ?? "",
        isCameraInstallation: services.includes("kamery"),
        videoReception: services.includes("wideorecepcja"),
        // Faza 2: OFI ≠ grupa interwencyjna — GI wyłącznie z chipu `gi`.
        interventionGroup: services.includes("gi"),
        monthlyAmount: lead.estimatedMonthly != null ? String(lead.estimatedMonthly) : "",
        objectServices: uniq.map((service) => ({ service, startDate: today, startEstimated: true })),
        ...(wv
          ? {
              isCameraInstallation: wv.isCameraInstallation || services.includes("kamery"),
              videoReception: wv.videoReception || services.includes("wideorecepcja"),
              interventionGroup: wv.interventionGroup || services.includes("gi"),
              monthlyAmount: numStr(wv.monthlyAmount),
              monthlyGi: numStr(wv.monthlyGi),
              monthlyOfi: numStr(wv.monthlyOfi),
              contractLengthMonths: numStr(wv.contractLengthMonths),
              rentalAmount: numStr(wv.rentalAmount),
              rentalLengthMonths: numStr(wv.rentalLengthMonths),
              // Migracja 0128 (D2): wdrożenie z wybranej oferty — pole formularza, nie linia w uwagach.
              setupAmount: numStr(wv.setupAmount),
              setupNote: wv.setupNote || "",
              cameraCount: numStr(wv.cameraCount),
              serviceStartDate: wv.serviceStartDate || "",
              invoiceIssuer: wv.invoiceIssuer || "",
              notes: wv.notes || "",
              vtoolsOfferNumber: winCtx?.ext?.number ?? "",
              objectInstallationType: wv.objectInstallationType,
              objectServices: wv.objectServices.length
                ? wv.objectServices
                : uniq.map((service) => ({ service, startDate: today, startEstimated: true })),
              ...(siteFromLead
                ? { contactPerson: wv.contactPerson, contactPhone: wv.contactPhone, contactEmail: wv.contactEmail }
                : {}),
            }
          : {}),
        /*
         * A8 + R5 (retest ankiety 2026-11-28): siedziba nowego kontrahenta WYŁĄCZNIE z danych prospekta (wykaz VAT
         * zapisany w szansie). Bez nich — puste: adres OBIEKTU nie jest siedzibą (arkusz wygranej ma własny
         * fallback na adres szansy, formularz go nie dziedziczy, bo podpisuje te dane „Siedziba z wykazu VAT”).
         */
        contractorAddress: lead.prospectAddress || "",
        contractorCity: lead.prospectAddress ? lead.prospectCity || "" : "",
        contractorPostalCode: lead.prospectAddress ? lead.prospectPostalCode || "" : "",
        offer: selectedOffer
          ? {
              id: selectedOffer.id,
              source: selectedOffer.source,
              label: selectedOffer.source === "vtools" ? selectedOffer.number : `oferta ${selectedOffer.number}`,
              monthlyNet: selectedOffer.monthlyNet,
              oneTimeNet: selectedOffer.oneTimeNet,
            }
          : null,
        /*
         * R3: oferty do wyboru — TA SAMA lista co arkusz wygranej (`winOfferOptions`), tylko te, które da się
         * wygrać. Więcej niż jedna = formularz pokazuje wybór i NIE wybiera sam po cichu.
         */
        offers: (winCtx?.prefill.offers ?? [])
          .filter((o) => o.selectable)
          .map((o) => ({
            id: o.id,
            source: o.source,
            label: o.source === "vtools" ? o.number : `oferta ${o.number}`,
            status: o.status,
            date: o.date,
            monthlyNet: o.monthlyNet,
            oneTimeNet: o.oneTimeNet,
            contractMonths: o.contractMonths,
          })),
        selectedOfferId: winCtx?.prefill.selectedOfferId ?? null,
        win: { possible: winBlock == null, reason: winBlock },
        objectAmounts: objSum
          ? {
              monthlyTotal: objSum.monthlyTotal,
              monthlyZdw: objSum.monthlyZdw,
              monthlyOfi: objSum.monthlyOfi,
              monthlyGi: objSum.monthlyGi,
              monthlyRental: objSum.monthlyRental,
              cameraCount: objSum.cameraCount,
            }
          : null,
      },
    });
  } catch (error) {
    return handleError(c, error, "prefillu zlecenia");
  }
});

// ---------------------------------------------------------------------------
// FAZA 1 (docs/PIPELINE-FAZA-1-KONTRAKT.md): handlowiec pracuje z karty szansy
// ---------------------------------------------------------------------------

type ObjectServiceKind = ServiceKey;

/** Aktywne usługi obiektu z flag `has_*` (cache okresów `object_services`) — rejestr usług. */
const servicesFromFlags = servicesFromObjectFlags;

const spName = (first: string | null | undefined, last: string | null | undefined) =>
  [first, last].filter(Boolean).join(" ") || null;

/**
 * Skrót obiektu do karty szansy (`GET /leads/:id` → `object`). Szansa jest widoczna,
 * a obiekt podpięty pod szansę jest „mój” w sensie sales-scope (`ownObjectIdsSub`),
 * więc kwoty abonamentu wolno pokazać bez klucza `objects`.
 */
function objectSummary(objectId: number) {
  const contractorSp = alias(schema.salespeople, "contractor_sp");
  const row = db
    .select({
      o: schema.objects,
      spFirst: schema.salespeople.firstName,
      spLast: schema.salespeople.lastName,
      cFirst: contractorSp.firstName,
      cLast: contractorSp.lastName,
    })
    .from(schema.objects)
    .leftJoin(schema.salespeople, eq(schema.salespeople.id, schema.objects.salespersonId))
    .leftJoin(schema.contractors, eq(schema.contractors.id, schema.objects.contractorId))
    .leftJoin(contractorSp, eq(contractorSp.id, schema.contractors.salespersonId))
    .where(eq(schema.objects.id, objectId))
    .get();
  if (!row) return null;
  const o = row.o;
  const parts = [o.monthlyZdw, o.monthlyOfi, o.monthlyGi, o.monthlyRental].filter((v): v is number => v != null);
  return {
    id: o.id,
    name: o.name,
    address: o.address ?? null,
    city: o.city ?? null,
    mapsUrl: o.mapsUrl ?? null,
    lat: o.latitude ?? null,
    lng: o.longitude ?? null,
    status: o.status,
    services: servicesFromFlags(o),
    cameraCount: o.cameraCount ?? null,
    monthlyZdw: o.monthlyZdw ?? null,
    monthlyOfi: o.monthlyOfi ?? null,
    monthlyGi: o.monthlyGi ?? null,
    monthlyRental: o.monthlyRental ?? null,
    objectKind: o.objectKind ?? null,
    monthlyTotal: parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) * 100) / 100 : null,
    salespersonName: spName(row.spFirst, row.spLast) ?? spName(row.cFirst, row.cLast),
  };
}

/**
 * Otwarte szanse na podane obiekty — z maskowaniem jak w `nip-check`: tytuł i id
 * tylko dla szans, które pytający widzi; etap i handlowiec zawsze (ostrzeżenie
 * „ktoś już prowadzi szansę na ten obiekt”).
 */
function openLeadsByObject(user: User, objectIds: number[], excludeId: number | null) {
  const out = new Map<number, { id: number | null; title: string | null; stage: LeadStage; salespersonName: string | null; mine: boolean }[]>();
  if (objectIds.length === 0) return out;
  const scope = salesScope(user);
  const rows = db
    .select({
      id: schema.leads.id,
      objectId: schema.leads.objectId,
      title: schema.leads.title,
      stage: schema.leads.stage,
      salespersonId: schema.leads.salespersonId,
      spFirst: schema.salespeople.firstName,
      spLast: schema.salespeople.lastName,
    })
    .from(schema.leads)
    .leftJoin(schema.salespeople, eq(schema.salespeople.id, schema.leads.salespersonId))
    .where(
      and(
        inArray(schema.leads.objectId, objectIds),
        isNull(schema.leads.deletedAt),
        inArray(schema.leads.stage, [...LEAD_OPEN_STAGES]),
        excludeId ? sql`${schema.leads.id} <> ${excludeId}` : undefined
      )
    )
    .orderBy(desc(schema.leads.updatedAt))
    .all();
  const visible = new Set(
    rows.length && !scope.all
      ? db
          .select({ id: schema.leads.id })
          .from(schema.leads)
          .where(and(inArray(schema.leads.id, rows.map((r) => r.id)), leadVisibleSql(scope)))
          .all()
          .map((r) => r.id)
      : rows.map((r) => r.id)
  );
  const ownSid = scope.all ? salespersonIdForUser(db, user?.id) : null;
  for (const r of rows) {
    const seen = visible.has(r.id);
    const list = out.get(r.objectId!) ?? [];
    list.push({
      id: seen ? r.id : null,
      title: seen ? r.title : null,
      stage: r.stage,
      salespersonName: spName(r.spFirst, r.spLast),
      // B5 (W4): „prowadzisz Ty” u konta widzącego wszystko tylko dla własnych szans.
      mine: scope.all ? ownSid != null && r.salespersonId === ownSid : seen,
    });
    out.set(r.objectId!, list);
  }
  return out;
}

// GET /leads/object-options?contractorId=&nip=&excludeLeadId= — obiekty klienta szansy
/**
 * Wybór „istniejący obiekt” w dialogu szansy (Faza 1, pkt 5). Jak `nip-check` —
 * PONAD zawężeniem „tylko swoje”, ale wyłącznie dla klienta wskazanego zgodnym
 * NIP-em (albo „mojego”). Minimum pól, bez kwot.
 */
app.get("/object-options", async (c) => {
  try {
    const user = getUser(c);
    const scope = salesScope(user);
    const cidRaw = Number(c.req.query("contractorId"));
    const nipRaw = c.req.query("nip");
    const nip = nipRaw ? normalizeNIP(nipRaw) : "";
    const excludeRaw = Number(c.req.query("excludeLeadId"));
    const excludeId = Number.isInteger(excludeRaw) && excludeRaw > 0 ? excludeRaw : null;

    let contractor: { id: number; nip: string } | undefined;
    if (Number.isInteger(cidRaw) && cidRaw > 0) {
      contractor = db
        .select({ id: schema.contractors.id, nip: schema.contractors.nip })
        .from(schema.contractors)
        .where(eq(schema.contractors.id, cidRaw))
        .get();
    } else if (nip) {
      if (!validateNIP(nip)) throw new ApiError(400, "Nieprawidłowy NIP (błędna suma kontrolna)");
      contractor = db
        .select({ id: schema.contractors.id, nip: schema.contractors.nip })
        .from(schema.contractors)
        .where(eq(schema.contractors.nip, nip))
        .orderBy(desc(schema.contractors.active), asc(schema.contractors.id))
        .get();
    } else {
      throw new ApiError(400, "Podaj contractorId albo nip");
    }
    if (!contractor) throw new ApiError(404, "Kontrahent nie istnieje");
    if (!scope.all) {
      const own = db
        .select({ id: schema.contractors.id })
        .from(schema.contractors)
        .where(and(eq(schema.contractors.id, contractor.id), contractorVisibleSql(scope)))
        .get();
      const nipOk = !!nip && !!contractor.nip && normalizeNIP(contractor.nip) === nip;
      if (!own && !nipOk) throw new ApiError(404, "Kontrahent nie istnieje");
    }

    const contractorSp = alias(schema.salespeople, "contractor_sp");
    const rows = db
      .select({
        o: {
          id: schema.objects.id,
          name: schema.objects.name,
          address: schema.objects.address,
          city: schema.objects.city,
          status: schema.objects.status,
          hasCameras: schema.objects.hasCameras,
          hasSswin: schema.objects.hasSswin,
          hasVideoreception: schema.objects.hasVideoreception,
          hasOfi: schema.objects.hasOfi,
          hasVideoverification: schema.objects.hasVideoverification,
          hasKd: schema.objects.hasKd,
          hasGi: schema.objects.hasGi,
          cameraCount: schema.objects.cameraCount,
          mapsUrl: schema.objects.mapsUrl,
          latitude: schema.objects.latitude,
          longitude: schema.objects.longitude,
          objectKind: schema.objects.objectKind,
          salespersonId: schema.objects.salespersonId,
          contractorSalespersonId: schema.contractors.salespersonId,
        },
        spFirst: schema.salespeople.firstName,
        spLast: schema.salespeople.lastName,
        cFirst: contractorSp.firstName,
        cLast: contractorSp.lastName,
      })
      .from(schema.objects)
      .leftJoin(schema.salespeople, eq(schema.salespeople.id, schema.objects.salespersonId))
      .leftJoin(schema.contractors, eq(schema.contractors.id, schema.objects.contractorId))
      .leftJoin(contractorSp, eq(contractorSp.id, schema.contractors.salespersonId))
      .where(eq(schema.objects.contractorId, contractor.id))
      .orderBy(asc(sql`lower(${schema.objects.name})`))
      .limit(500)
      .all();
    const open = openLeadsByObject(user, rows.map((r) => r.o.id), excludeId);
    return c.json({
      success: true,
      data: rows.map((r) => ({
        id: r.o.id,
        name: r.o.name,
        address: r.o.address ?? null,
        city: r.o.city ?? null,
        status: r.o.status,
        services: servicesFromFlags(r.o),
        cameraCount: r.o.cameraCount ?? null,
        salespersonName: spName(r.spFirst, r.spLast) ?? spName(r.cFirst, r.cLast),
        // QA D7 / W4 (B5): pinezka (link, a bez niego ze współrzędnych), rodzaj obiektu i id opiekuna.
        mapsUrl: r.o.mapsUrl || mapsUrlFromCoords(r.o.latitude, r.o.longitude),
        lat: r.o.latitude ?? null,
        lng: r.o.longitude ?? null,
        objectKind: r.o.objectKind ?? null,
        salespersonId: r.o.salespersonId ?? r.o.contractorSalespersonId ?? null,
        openLeads: open.get(r.o.id) ?? [],
      })),
    });
  } catch (error) {
    return handleError(c, error, "listy obiektów klienta");
  }
});

// GET /leads/:id/offer-defaults — nagłówek nowej oferty z szansy (bez zakładania szkicu)
app.get("/:id{[0-9]+}/offer-defaults", async (c) => {
  try {
    const user = getUser(c);
    const lead = leadRow(idParam(c), user);
    const contractor = lead.contractorId
      ? db
          .select({ name: schema.contractors.name, nip: schema.contractors.nip })
          .from(schema.contractors)
          .where(eq(schema.contractors.id, lead.contractorId))
          .get()
      : undefined;
    const sp = lead.salespersonId
      ? db
          .select({ f: schema.salespeople.firstName, l: schema.salespeople.lastName })
          .from(schema.salespeople)
          .where(eq(schema.salespeople.id, lead.salespersonId))
          .get()
      : undefined;
    // Te same reguły, co prefill w `POST /offers {leadId}` (src/routes/offers.ts).
    return c.json({
      success: true,
      data: {
        leadId: lead.id,
        leadTitle: lead.title,
        contractorId: lead.contractorId,
        clientName: contractor?.name ?? lead.prospectName ?? "",
        clientNip: contractor?.nip ?? lead.prospectNip ?? "",
        objectId: lead.objectId,
        site: lead.plannedObjectName || lead.title,
        // QA W3 (B5): bez dublowania miasta w starych zapisach.
        address: joinAddress(lead.address, lead.city),
        // QA D8 (B5): `POST /offers {leadId}` bez `kind` zakłada ten zakres.
        kind: lead.kind === "rozbudowa" ? "rozbudowa" : "montaz",
        salespersonId: lead.salespersonId,
        salespersonName: sp ? spName(sp.f, sp.l) : null,
      },
    });
  } catch (error) {
    return handleError(c, error, "danych nowej oferty");
  }
});

// ---------------------------------------------------------------------------
// WYGRANA: GET /leads/:id/win-prefill, POST /leads/:id/win
// ---------------------------------------------------------------------------

type WinSource = "offer" | "project" | "object" | "lead" | "contractor" | "default";

interface WinValues {
  requesterName: string;
  requesterPhone: string;
  requesterEmail: string;
  payerName: string;
  payerNip: string;
  payerInvoiceEmail: string;
  objectName: string;
  objectKind: string;
  objectAddress: string;
  objectCity: string;
  objectLocationUrl: string;
  contactPerson: string;
  contactPhone: string;
  contactEmail: string;
  isCameraInstallation: boolean;
  cameraCount: number | null;
  interventionGroup: boolean;
  videoReception: boolean;
  monthlyAmount: number | null;
  /** [zm. R3, W2-4] Część `monthlyAmount` na osobnej linii GI / OFI (z kategorii sekcji oferty). */
  monthlyGi: number | null;
  monthlyOfi: number | null;
  contractLengthMonths: number | null;
  rentalAmount: number | null;
  rentalLengthMonths: number | null;
  /**
   * Migracja 0128 (D2): kwota jednorazowa (wdrożenie/montaż) netto z wybranej oferty — trafia do POLA zlecenia
   * (`orders.setup_amount`), a nie jak dotąd (V3) linią „Wdrożenie wg oferty …” do uwag.
   */
  setupAmount: number | null;
  /** Źródło kwoty wdrożenia („wg oferty VT/2026/0012”) — `orders.setup_note`. */
  setupNote: string;
  invoiceIssuer: string;
  serviceStartDate: string;
  installationStartDate: string;
  notes: string;
  objectInstallationType: "new" | "takeover";
  objectServices: { service: ObjectServiceKind; startDate: string; startEstimated?: boolean; cameraCount?: number | null }[];
  contractorAddress: string;
  contractorCity: string;
  contractorPostalCode: string;
  contractorPhone: string;
  contractorEmail: string;
  /**
   * A4 (ankieta zlecenia 2026-11-28): pola formularza `/orders/formularz`, którego wysłanie z szansy idzie tą samą
   * ścieżką wygranej. Arkusz wygranej ich nie pokazuje (prefill ich nie niesie), ale zlecenie je ma.
   */
  megaphoneCount?: number | null;
  vtoolsOfferNumber?: string;
  internetIncluded?: boolean;
}

/** Pola, bez których zlecenie nie powstanie (NOT NULL w `orders`). */
const WIN_REQUIRED: (keyof WinValues)[] = [
  "requesterName",
  "requesterPhone",
  "requesterEmail",
  "payerName",
  "payerNip",
  "objectName",
  "contactPerson",
  "contactPhone",
];

/** Etykiety pól arkusza wygranej do komunikatów i `missingItems`. */
const WIN_LABELS: Partial<Record<keyof WinValues, string>> = {
  requesterName: "Osoba zlecająca",
  requesterPhone: "Telefon osoby zlecającej",
  requesterEmail: "E-mail osoby zlecającej",
  payerName: "Nazwa płatnika",
  payerNip: "NIP płatnika",
  payerInvoiceEmail: "E-mail do faktur",
  objectName: "Nazwa obiektu",
  contactPerson: "Kontakt na obiekcie — osoba",
  contactPhone: "Kontakt na obiekcie — telefon",
  objectAddress: "Wpisz adres obiektu — ulica i numer albo miejscowość",
  monthlyAmount: "Abonament (zł/mies.) — albo zaznacz „bez abonamentu”",
  serviceStartDate: "Termin startu usługi",
  cameraCount: "Liczba kamer",
  contractLengthMonths: "Długość umowy (mies.)",
};

type WinMode = "order" | "renewal";

/**
 * Bramka wygranej (Faza 2): wymagania wcześniejszych etapów (bez „oferta” — arkusz
 * ma „bez oferty”) + pola arkusza po automatach. Zależne od usług: kamery → liczba
 * kamer, abonament → długość umowy. Odnowienie (bez zlecenia) — tylko data zmiany
 * i długość umowy. Szansa „wygrana bez zlecenia” (dokończenie) — bez etapów.
 */
function winGate(
  lead: typeof schema.leads.$inferSelect,
  values: Record<string, unknown>,
  mode: WinMode,
  explicit: ReadonlySet<string> = new Set()
) {
  const blankV = (v: unknown) => v === null || v === undefined || (typeof v === "string" && !v.trim());
  /*
   * S-6 (test T3-S) + S2-2 (test S2): adres z samych znaków niewidocznych albo interpunkcji („\u200b”, „.”, „—”)
   * to brak adresu. Reguła: po usunięciu białych i niewidocznych znaków zostaje CO NAJMNIEJ JEDNA litera lub cyfra —
   * „12”, „7e”, „5/7”, „2a” (numer przy miejscowości-wsi), „Łódź” przechodzą. Wcześniejsze „≥ 3” odrzucało
   * legalne adresy wiejskie. Znaki niewidoczne (ZWSP, NBSP…) nie są ani literą, ani cyfrą, więc wystarczy test klasy.
   */
  const addressOk = (v: unknown) => typeof v === "string" && /[\p{L}\p{N}]/u.test(v);
  const items: ReadinessItem[] = [];
  const inp = loadReadinessInput(db, lead.id);
  if (lead.stage !== "wygrany") {
    // Braki wcześniejszych etapów, które arkusz wygranej sam niesie (osoba zlecająca
    // z telefonem i e-mailem, rodzaj/adres/pinezka nowego obiektu, usługi), nie blokują —
    // handlowiec uzupełnia je w arkuszu, nie musi wracać na kartę.
    const requesterOk = !blankV(values.requesterName) && !blankV(values.requesterPhone) && !blankV(values.requesterEmail);
    const coveredBySheet: Record<string, boolean> = {
      clientPhoneOrEmail: !blankV(values.requesterPhone) || !blankV(values.requesterEmail),
      contact: requesterOk,
      contactName: requesterOk,
      contactPhone: requesterOk,
      contactEmail: requesterOk,
      services: Array.isArray(values.objectServices) && values.objectServices.length > 0,
      objectKind: !blankV(values.objectKind),
      objectPin: !blankV(values.objectLocationUrl),
      objectAddress: addressOk(values.objectAddress),
      installationType: lead.installationType != null || explicit.has("objectInstallationType"),
    };
    if (inp) items.push(...leadReadiness(inp, "negocjacje", { skipOffer: true }).filter((i) => !coveredBySheet[i.key]));
  }
  const required: (keyof WinValues)[] = [];
  const services = Array.isArray(values.objectServices)
    ? (values.objectServices as { service: string }[]).map((r) => r.service as ServiceKey)
    : [];
  const monthly = Number(values.monthlyAmount) || 0;
  // Abonament: usługi arkusza/szansy, a przy obiekcie z kartoteki także jego usługi (odnowienie).
  const objectServices = inp?.object ? servicesFromObjectFlags(withContractedServiceFlags(db, inp.object)) : [];
  let subscription = hasSubscription([...services, ...leadServiceKeys(lead.services), ...objectServices], monthly);
  if (mode === "order" && inp?.object && subscription) {
    // G1 (bughunt 2026-11): zlecenie na ISTNIEJĄCYM obiekcie wymaga długości umowy tylko przy zmianie
    // abonamentu (inna łączna kwota albo nowa usługa abonamentowa) — sprzedaż jednorazowa jej nie ma.
    const o = inp.object;
    const current = Math.round(((o.monthlyZdw ?? 0) + (o.monthlyOfi ?? 0) + (o.monthlyGi ?? 0)) * 100) / 100;
    const newSub = [...services, ...leadServiceKeys(lead.services)].some(
      (k) => SERVICE_BY_KEY[k]?.subscription && !objectServices.includes(k)
    );
    subscription = Math.round(monthly * 100) / 100 !== current || newSub;
  }
  if (mode === "order") {
    // Migracja 0128 (D4/A7): „sam montaż, bez abonamentu” na NOWYM obiekcie nie zakłada usług — termin startu usługi
    // nie jest wtedy wymagany (był wymagany, choć usługi nie ma).
    const noSubNew = values.noSubscription === true && !inp?.object && !(monthly >= 0.01);
    required.push(...WIN_REQUIRED, "payerInvoiceEmail", ...(noSubNew ? [] : (["serviceStartDate"] as const)));
    if (values.isCameraInstallation === true || services.includes("kamery")) required.push("cameraCount");
    // T2-4 (ekipa T2): decyzja 2026-11-27 — „adres obiektu w arkuszu wygranej” jest twardy dla NOWEGO obiektu
    // (bramka „Wizja” przepuszcza samą pinezkę). Bez tego wygrana zakładała obiekt i zlecenie z address = null.
    if (!inp?.object) required.push("objectAddress");
  } else {
    required.push("serviceStartDate");
  }
  if (subscription) required.push("contractLengthMonths");
  const missingKeys = required.filter((k) => (k === "objectAddress" ? !addressOk(values[k]) : blankV(values[k])));
  // T2-7 (ekipa T2) + S-3 (test T3-S): nowy obiekt z usługą abonamentową (kamery, SSWiN, monitoring…), a kwota
  // w arkuszu pusta, 0 albo poniżej 1 grosza — np. wybrana oferta ma tylko pozycje zakupowe. Zlecenie nie może po
  // cichu powstać bez abonamentu: kwota w arkuszu albo jawne „bez abonamentu” (`noSubscription: true` w body POST /win).
  // S-3: także wtedy, gdy szansa NIE ma szacunku abonamentu (wcześniej bramka działała tylko przy `estimatedMonthly > 0`).
  // Bez pytania: obiekt z kartoteki (sprzedaż jednorazowa, rozbudowa — G1), odnowienie (tryb renewal), zakres bez
  // usług abonamentowych (sam montaż/sprzedaż sprzętu bez usługi).
  const subServices = [...services, ...leadServiceKeys(lead.services)].some((k) => SERVICE_BY_KEY[k]?.subscription);
  if (mode === "order" && !inp?.object && subServices && !(monthly >= 0.01) && values.noSubscription !== true) {
    if (!required.includes("monthlyAmount")) required.push("monthlyAmount");
    if (!missingKeys.includes("monthlyAmount")) missingKeys.push("monthlyAmount");
  }
  if (mode === "order" && !blankV(values.payerInvoiceEmail) && !isValidEmail(String(values.payerInvoiceEmail))) {
    missingKeys.push("payerInvoiceEmail");
  }
  for (const k of missingKeys) {
    items.push({
      key: k,
      label: k === "serviceStartDate" && mode === "renewal" ? "Od kiedy nowe warunki" : WIN_LABELS[k] ?? k,
      stage: "wygrany",
      where: "wygrana",
      field: k,
    });
  }
  // S2-1 (test S2): czy bramka abonamentu MOŻE zażądać kwoty (nowy obiekt + usługa abonamentowa) — arkusz pokazuje wtedy
  // „bez abonamentu” zawsze, niezależnie od kwoty w prefillu (użytkownik może ją wyczyścić albo wpisać 0).
  const subscriptionGate = mode === "order" && !inp?.object && subServices;
  return { required, missing: items.map((i) => i.key), missingItems: items, subscriptionGate };
}

const CHANGE_AMOUNT_LABEL = {
  monthlyZdw: "Abonament ZDW",
  monthlyOfi: "Abonament OFI",
  monthlyGi: "Abonament GI",
  monthlyRental: "Dzierżawa",
} as const;

/** `changes` z body `POST /win` (poprawki „po zmianie” z tabelki). */
function parseChangesOverride(raw: unknown): Partial<ServiceState> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ApiError(400, "Nieprawidłowe pole: changes");
  const r = raw as Record<string, unknown>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(r, k);
  const out: Partial<ServiceState> = {};
  if (has("services")) out.services = parseServices(r.services) ?? [];
  if (has("cameraCount")) out.cameraCount = optIntIn(r.cameraCount, "changes.cameraCount", 0, 10000, "Liczba kamer: 0–10000");
  for (const k of ["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental"] as const) {
    if (!has(k)) continue;
    const n = optNumber(r[k], `changes.${k}`, `${CHANGE_AMOUNT_LABEL[k]} po zmianie`);
    if (n != null && n < 0) throw new ApiError(400, "Kwota nie może być ujemna");
    const e = amountError(n, `changes.${k}`);
    if (e) throw new ApiError(400, e);
    out[k] = n;
  }
  if (has("expectedEndDate")) {
    out.expectedEndDate = optDate(r.expectedEndDate, "changes.expectedEndDate");
    const e = termDateError(out.expectedEndDate, "Koniec umowy", "end");
    if (e) throw new ApiError(400, e);
  }
  return out;
}

/** „Było → będzie” dla istniejącego obiektu z wartości arkusza. */
function winChanges(
  object: typeof schema.objects.$inferSelect,
  values: Record<string, unknown>,
  today: string,
  override: Partial<ServiceState> | undefined,
  mode: WinMode
): ServiceChanges {
  const services = Array.isArray(values.objectServices)
    ? (values.objectServices as { service: string }[]).map((r) => r.service).filter((k): k is ServiceKey => !!normalizeServiceKey(k))
    : [];
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const start = typeof values.serviceStartDate === "string" && values.serviceStartDate ? values.serviceStartDate : today;
  const lineGi = num(values.monthlyGi);
  const lineOfi = num(values.monthlyOfi);
  for (const [v, l] of [[lineGi, "GI"], [lineOfi, "OFI"]] as const) {
    if (v != null && (!Number.isFinite(v) || v < 0)) throw new ApiError(400, `Nieprawidłowy abonament ${l}`);
  }
  return {
    ...computeServiceChanges(objectServiceState(object), {
      services,
      cameraCount: num(values.cameraCount),
      monthlyTotal: num(values.monthlyAmount),
      monthlyRental: num(values.rentalAmount),
      contractMonths: num(values.contractLengthMonths),
      effectiveDate: start,
      override,
      lineTargets: { monthlyGi: lineGi, monthlyOfi: lineOfi },
      // G1: zlecenie (rozbudowa/sprzedaż) zmienia koniec umowy tylko razem z abonamentem; odnowienie — zawsze.
      endDatePolicy: mode === "renewal" ? "always" : "withAbonament",
    }),
    objectId: object.id,
  };
}

/**
 * Kwoty linii GI i OFI z wybranej oferty (W2-4): pozycje miesięczne liczone do sumy
 * (`itemCounts` — bez opcji i niewybranych wariantów) w sekcjach kategorii `gi`/`ofi`
 * (rejestr: `OFFER_CATEGORY_TO_SERVICE` → `abonamentLine`), po rabacie dokumentu.
 * Reszta abonamentu oferty to ZDW. `null` = oferta nie ma takiej linii.
 */
function offerMonthlyLines(
  offer: typeof schema.offers.$inferSelect,
  sections: (typeof schema.offerSections.$inferSelect)[],
  items: (typeof schema.offerItems.$inferSelect)[]
): { monthlyGi: number | null; monthlyOfi: number | null } {
  const byId = new Map(sections.map((s) => [s.id, s]));
  const factor = 1 - (offer.discountPct || 0) / 100;
  let gi = 0;
  let ofi = 0;
  for (const it of items) {
    if (it.billing !== "monthly") continue;
    const sec = byId.get(it.sectionId);
    if (!sec || !itemCounts(sec as Parameters<typeof itemCounts>[0], it as Parameters<typeof itemCounts>[1])) continue;
    const svc = OFFER_CATEGORY_TO_SERVICE[sec.category] ?? null;
    const line = svc ? SERVICE_BY_KEY[svc].abonamentLine : "zdw";
    const v = lineTotal(it as Parameters<typeof lineTotal>[0]);
    if (line === "gi") gi += v;
    else if (line === "ofi") ofi += v;
  }
  const r2 = (n: number) => Math.round(n * factor * 100) / 100;
  return { monthlyGi: gi > 0 ? r2(gi) : null, monthlyOfi: ofi > 0 ? r2(ofi) : null };
}

/** Komunikat K2-1 (R3): odnowienie na obiekcie, którego konto nie prowadzi. */
const OBJECT_OWNER_ONLY = "Zmianę warunków na tym obiekcie zatwierdza opiekun klienta lub biuro";

/** Kto może ręcznie poprawić „po zmianie” (body `changes`) ponad wybraną ofertę: admin / `objects: edit`. */
function canOverrideChanges(user: User | null | undefined): boolean {
  return !!user && (isAdmin(user) || canEdit(user, "objects"));
}

/**
 * W4-1 (R5): odnowienie zapisuje kartotekę od razu, a „wysłana” oferta to tylko deklaracja handlowca —
 * więc ODNOWIENIE wygrywa wyłącznie biuro (admin / `objects: edit`). Konto handlowca (także opiekun
 * klienta, z ofertą czy bez) dostaje 403 i NIC nie jest zapisywane. Tryb zlecenia bez zmian.
 */
const RENEWAL_NEEDS_OFFICE = "Zmianę warunków na obiekcie zatwierdza biuro — przekaż szansę do zatwierdzenia";

type WinWriteBlock = { code: "OBJECT_OWNER_ONLY" | "RENEWAL_NEEDS_OFFICE"; message: string };

/** Blokada zapisu kartoteki przy wygranej (dla `win-prefill` i `win`). */
function winWriteBlock(
  user: User,
  mode: WinMode,
  object: typeof schema.objects.$inferSelect | undefined
): WinWriteBlock | null {
  if (mode !== "renewal" || !object) return null;
  if (!canOverrideChanges(user)) return { code: "RENEWAL_NEEDS_OFFICE", message: RENEWAL_NEEDS_OFFICE };
  return canWriteObjectRecord(user, object.id) ? null : { code: "OBJECT_OWNER_ONLY", message: OBJECT_OWNER_ONLY };
}

/**
 * W4-1 (R5): stan „po zmianie” w granicach `term-limits` — dla KAŻDEGO konta (także admina) i obu
 * trybów. Kwoty linii nigdy ujemne (reszta ZDW z łącznej kwoty mogła wyjść poniżej zera), kamery
 * 0–10000, koniec umowy w oknie dat.
 */
function assertChangesInRange(ch: ServiceChanges): void {
  const a = ch.after;
  const err = firstError(
    amountError(a.monthlyZdw, "Abonament ZDW po zmianie"),
    amountError(a.monthlyOfi, "Abonament OFI po zmianie"),
    amountError(a.monthlyGi, "Abonament GI po zmianie"),
    amountError(a.monthlyRental, "Dzierżawa po zmianie"),
    termDateError(a.expectedEndDate, "Koniec umowy po zmianie", "end")
  );
  if (err) throw new GateError(400, err, { code: "CHANGES_OUT_OF_RANGE" });
  if (a.cameraCount != null && (!Number.isInteger(a.cameraCount) || a.cameraCount < 0 || a.cameraCount > 10000)) {
    throw new GateError(400, "Liczba kamer po zmianie: 0–10000", { code: "CHANGES_OUT_OF_RANGE" });
  }
}

/** Dzień `days` dni przed `iso` (YYYY-MM-DD). */
function isoMinusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** Najwcześniejsza data zmiany na istniejącym obiekcie dla handlowca (R3, D-4). */
const EARLIEST_CHANGE_DAYS = 30;

function offerEffectiveStatus(o: { status: OfferStatus; validUntil: string | null }, today: string): OfferStatus {
  if (o.status === "sent" && o.validUntil && o.validUntil < today) return "expired";
  return o.status;
}

/** Czy ofertę da się wybrać jako „tę wygraną” (zaakceptowane i odrzucone — nie). */
function offerSelectable(status: OfferStatus): { selectable: boolean; reason: string | null } {
  // Te same warunki, co `POST /offers/:id/accept` (przegląd Faz 0–1, W1): wygrywa
  // się wyłącznie ofertą WYSŁANĄ i ważną — szkic i oferta po terminie mają ceny,
  // których klient nie dostał albo które straciły ważność.
  if (status === "rejected") return { selectable: false, reason: "Oferta odrzucona" };
  if (status === "accepted") return { selectable: false, reason: "Oferta już zaakceptowana" };
  if (status === "draft") return { selectable: false, reason: "Najpierw wyślij ofertę klientowi" };
  if (status === "expired") return { selectable: false, reason: "Oferta po terminie — zrób nową wersję" };
  return { selectable: true, reason: null };
}

interface WinContext {
  lead: typeof schema.leads.$inferSelect;
  contractor: typeof schema.contractors.$inferSelect | undefined;
  contractorMode: "existing" | "new";
  object: typeof schema.objects.$inferSelect | undefined;
  offer: typeof schema.offers.$inferSelect | undefined;
  /** Paczka D: wybrana oferta przepisana z V-Tools (wtedy `offer` jest puste). */
  ext: ExternalOfferRow | undefined;
  prefill: {
    leadId: number;
    leadTitle: string;
    leadStage: LeadStage;
    leadOrderId: number | null;
    leadOrderNumber: string | null;
    resume: boolean;
    contractor: { mode: "existing" | "new"; id: number | null; name: string; nip: string };
    object: { mode: "existing" | "new"; id: number | null; name: string | null };
    offers: ReturnType<typeof winOfferOptions>;
    selectedOfferId: number | null;
    values: WinValues;
    sources: Partial<Record<keyof WinValues, WinSource>>;
    required: (keyof WinValues)[];
    missing: string[];
    missingItems: ReadinessItem[];
    mode: WinMode;
    changes: ServiceChanges | null;
    /**
     * [zm. R3, K2-1; zm. R5, W4-1] Zapis kartoteki zablokowany — `win` da 403 z tym kodem:
     * `RENEWAL_NEEDS_OFFICE` (odnowienie z konta bez admin / `objects: edit`), `OBJECT_OWNER_ONLY` (reszta).
     */
    writeBlock: WinWriteBlock | null;
    /** [zm. R3] Czy konto może ręcznie poprawić „po zmianie” (body `changes`) ponad wybraną ofertę. */
    canEditChanges: boolean;
    /** [zm. R3, D-4] Najwcześniejsza dozwolona data zmiany na istniejącym obiekcie (null = bez ograniczenia). */
    earliestChangeDate: string | null;
    /**
     * [zm. R4, W3-3] Warunki (kamery, abonament i jego linie, dzierżawa, długość umowy, usługi) na
     * ISTNIEJĄCYM obiekcie wolno wziąć tylko z prefillu (oferta > projekt > szansa) — konto bez
     * admin / `objects: edit`, przy odnowieniu albo przy wybranej ofercie. Front blokuje te pola;
     * inne wartości → 403 `CHANGES_NEED_OBJECTS_EDIT`. [zm. R5] Odnowienie z takiego konta = `writeBlock`
     * (`RENEWAL_NEEDS_OFFICE`), więc w praktyce dotyczy trybu zlecenia z wybraną ofertą.
     */
    termsLocked: boolean;
    /** S2-1: bramka abonamentu może zażądać kwoty (nowy obiekt + usługa abonamentowa) — arkusz pokazuje „bez abonamentu”. */
    subscriptionGate: boolean;
  };
}

/** Pozycja listy ofert arkusza wygranej (oferta CRM albo przepisana z V-Tools). */
type WinOfferOption = {
  id: number;
  number: string;
  status: OfferStatus;
  date: string;
  monthlyNet: number;
  leaseMonthlyNet: number;
  leaseMode: (typeof schema.offers.$inferSelect)["leaseMode"];
  leaseMonths: number | null;
  oneTimeNet: number;
  contractMonths: number | null;
  selectable: boolean;
  reason: string | null;
  /** R1 (retest Ofert 2026-11-28): nowsza wysłana/zaakceptowana wersja z rodziny (wtedy `selectable: false`). */
  supersededBy: { id: number; number: string } | null;
  /** Paczka D: `vtools` = oferta przepisana z V-Tools; jej `id` w tej liście jest UJEMNE (`-externalOfferId`). */
  source: "crm" | "vtools";
  externalOfferId: number | null;
  createdAt: string;
  validUntil: string | null;
};

function winOfferOptions(leadId: number, today: string): WinOfferOption[] {
  const crm: WinOfferOption[] = offerRows(leadId).map((r) => {
    const status = offerEffectiveStatus(r, today);
    /*
     * R1 (retest Ofert 2026-11-28): wersja ZASTĄPIONA (w rodzinie jest nowsza wysłana albo
     * zaakceptowana) nie jest do wygrania — ta sama reguła co `POST /offers/:id/accept`.
     * Status zostaje słownikowy (`sent`), powód mówi, którą wersję wybrać.
     */
    const sup = offerSupersededBySync(db, r);
    if (sup) {
      return {
        id: r.id,
        number: r.number,
        status,
        date: r.date,
        monthlyNet: r.totals.monthlyPriceNet,
        leaseMonthlyNet: r.totals.leaseMonthlyNet,
        leaseMode: r.leaseMode,
        leaseMonths: r.leaseMonths ?? null,
        oneTimeNet: r.totals.oneTimePayable,
        contractMonths: r.contractMonths ?? null,
        selectable: false,
        reason: `Zastąpiona wersją ${sup.number} — wybierz najnowszą wersję`,
        supersededBy: sup,
        source: "crm",
        externalOfferId: null,
        createdAt: r.createdAt,
        validUntil: r.validUntil ?? null,
      };
    }
    return {
      id: r.id,
      number: r.number,
      status,
      date: r.date,
      monthlyNet: r.totals.monthlyPriceNet,
      leaseMonthlyNet: r.totals.leaseMonthlyNet,
      leaseMode: r.leaseMode,
      leaseMonths: r.leaseMonths ?? null,
      oneTimeNet: r.totals.oneTimePayable,
      contractMonths: r.contractMonths ?? null,
      ...offerSelectable(status),
      supersededBy: null,
      source: "crm",
      externalOfferId: null,
      createdAt: r.createdAt,
      validUntil: r.validUntil ?? null,
    };
  });
  // Paczka D: oferta V-Tools „wysłana” albo „wybrana” jest do wygrania (nie ma szkicu ani terminu ważności).
  const ext = externalOffersOf(db, leadId);
  const byId = new Map<number, WinOfferOption>(crm.map((o) => [o.id, o]));
  const extOpts = new Map<number, WinOfferOption>(
    ext.map((r) => [
      r.id,
      {
        id: -r.id,
        number: externalOfferLabel(r),
        status: r.status,
        date: r.offerDate,
        monthlyNet: r.monthlyNet ?? 0,
        leaseMonthlyNet: 0,
        leaseMode: "none",
        leaseMonths: null,
        oneTimeNet: r.setupNet ?? 0,
        contractMonths: r.contractMonths ?? null,
        selectable: r.status !== "rejected",
        reason: r.status === "rejected" ? "Oferta odrzucona" : null,
        supersededBy: null,
        source: "vtools",
        externalOfferId: r.id,
        createdAt: r.createdAt,
        validUntil: null,
      },
    ])
  );
  return mergeOfferCandidates(
    crm.map((o) => ({ ...o, status: o.status as string })),
    ext
  ).map((c) => (c.source === "crm" ? byId.get(c.row.id)! : extOpts.get(c.row.id)!));
}

/**
 * G4 (bughunt 2026-11): „Dokończ zlecenie” szansy NOWY OBIEKT, której zlecenie usunięto
 * (FK `leads.order_id ON DELETE SET NULL`). Obiekt szansy powstał z tamtego zlecenia — to nie
 * „zmiana na istniejącym obiekcie”: bez „było → będzie”, zlecenie `kind = nowy_obiekt`.
 */
function resumesOwnObject(lead: typeof schema.leads.$inferSelect, object: unknown): boolean {
  if (!object || (lead.kind ?? "nowy_obiekt") !== "nowy_obiekt" || lead.orderId != null || lead.wonChanges != null) return false;
  if (lead.stage === "wygrany") return true;
  /*
   * L14 (bughunt 2026-11-L): etap cofnięty PO usunięciu zlecenia (`PATCH /stage`) — obiekt nadal jest
   * „własny”, jeśli założyła go wygrana TEJ szansy (wpis `won` w dzienniku szansy z tym obiektem
   * i dopiskiem „nowy obiekt”). Inaczej montaż nowego obiektu stawał się „zmianą” bez migawki.
   */
  const objectId = (object as { id?: unknown }).id;
  if (typeof objectId !== "number") return false;
  return !!db
    .select({ id: schema.activityLog.id })
    .from(schema.activityLog)
    .where(
      and(
        eq(schema.activityLog.entityType, ENTITY),
        eq(schema.activityLog.entityId, lead.id),
        eq(schema.activityLog.action, "won"),
        eq(schema.activityLog.objectId, objectId),
        like(schema.activityLog.summary, "%, nowy obiekt%")
      )
    )
    .get();
}

/**
 * Arkusz wygranej (Faza 1, pkt 3): wartości zlecenia z priorytetem
 * oferta > obiekt z kartoteki > szansa > kontrahent > domyślne, ze źródłem
 * każdego pola. Wyjątki (opisane w kontrakcie): nazwa/adres/miasto/pinezka przy
 * istniejącym obiekcie idą z obiektu (tożsamość), adres przy nowym — szansa przed
 * ofertą (oferta trzyma adres sklejony z miastem).
 *
 * `offerChoice`: id oferty, `null` = „bez oferty”, `undefined` = wybór domyślny.
 * Kontakty i dane kartoteki kontrahenta znalezionego wyłącznie po NIP-ie
 * prospekta, którego pytający nie ma w portfelu, NIE są używane (tylko nazwa
 * i NIP) — inaczej arkusz ujawniałby telefony cudzego klienta.
 */
/**
 * Migracja 0128 (D2): kwota jednorazowa wybranej oferty (wdrożenie/montaż) → pole zlecenia `setupAmount` + opis
 * źródła `setupNote`. Tylko kwota ≥ 0,005 zł, zaokrąglona do groszy. Zastępuje linię V3 „Wdrożenie wg oferty …: N zł
 * netto” dopisywaną do uwag (`withSetupLine`) — nowe zlecenia nie dublują już tej informacji w uwagach.
 */
function setupFor(label: string, amount: number | null | undefined): { amount: number; note: string } | null {
  if (amount == null || !Number.isFinite(amount) || amount < 0.005) return null;
  return { amount: Math.round(amount * 100) / 100, note: `wg oferty ${label}` };
}

function buildWinContext(user: User, lead: typeof schema.leads.$inferSelect, offerChoice: number | null | undefined): WinContext {
  const today = zonedNow().slice(0, 10);
  const scope = salesScope(user);

  let contractor: typeof schema.contractors.$inferSelect | undefined;
  let trusted = true;
  if (lead.contractorId != null) {
    contractor = db.select().from(schema.contractors).where(eq(schema.contractors.id, lead.contractorId)).get();
  } else if (lead.prospectNip) {
    contractor = db
      .select()
      .from(schema.contractors)
      .where(eq(schema.contractors.nip, normalizeNIP(lead.prospectNip)))
      .orderBy(desc(schema.contractors.active), asc(schema.contractors.id))
      .get();
    if (contractor && !scope.all) {
      trusted = !!db
        .select({ id: schema.contractors.id })
        .from(schema.contractors)
        .where(and(eq(schema.contractors.id, contractor.id), contractorVisibleSql(scope)))
        .get();
    }
  }
  const tc = trusted ? contractor : undefined;
  const object0 =
    lead.objectId != null ? db.select().from(schema.objects).where(eq(schema.objects.id, lead.objectId)).get() : undefined;
  // I6 (bughunt 2026-11): „było” arkusza = stan ZAKONTRAKTOWANY z okresów (cache flag to stan „na dziś”).
  const object = object0 && withContractedServiceFlags(db, object0);

  const offers = winOfferOptions(lead.id, today);
  let selectedOfferId: number | null = null;
  if (offerChoice != null) {
    if (!offers.some((o) => o.id === offerChoice)) {
      throw new ApiError(400, offerChoice < 0 ? `Oferta V-Tools #${-offerChoice} nie należy do tej szansy` : `Oferta #${offerChoice} nie należy do tej szansy`);
    }
    selectedOfferId = offerChoice;
  } else if (offerChoice === undefined) {
    // Domyślnie wyłącznie oferta, którą da się wygrać (wysłana i ważna). L8 (bughunt 2026-11-L): wybór
    // tą samą regułą co kwota szansy z oferty (H1, `pickLeadOffer`); zaakceptowana/szkic nie są do wygrania.
    const picked = pickLeadOffer(offers);
    selectedOfferId = picked?.selectable ? picked.id : offers.find((o) => o.selectable)?.id ?? null;
  }
  // Paczka D: ujemne id = oferta przepisana z V-Tools (`ext`), dodatnie = oferta CRM (`offer`).
  const ext = selectedOfferId != null && selectedOfferId < 0 ? externalOfferById(db, lead.id, -selectedOfferId) : undefined;
  const offer =
    selectedOfferId != null && selectedOfferId > 0
      ? db.select().from(schema.offers).where(eq(schema.offers.id, selectedOfferId)).get()
      : undefined;
  /** Wybrano JAKĄKOLWIEK ofertę (CRM albo V-Tools) — reguły „z ofertą” (G1, R4 W3-3) obowiązują tak samo. */
  const withOffer = !!offer || !!ext;
  const offerTotals = offer ? offerRows(lead.id).find((o) => o.id === offer.id)?.totals : undefined;
  const offerSections = offer
    ? db.select().from(schema.offerSections).where(eq(schema.offerSections.offerId, offer.id)).all()
    : [];
  const offerItems = offer ? db.select().from(schema.offerItems).where(eq(schema.offerItems.offerId, offer.id)).all() : [];
  const sectionsWithItems = new Set(offerItems.map((i) => i.sectionId));
  const offerCategories = new Set(offerSections.filter((s) => sectionsWithItems.has(s.id)).map((s) => s.category));
  // G9 (bughunt 2026-11): ta sama funkcja co readiness (`lead-readiness.ts`).
  const offerCameras = ext ? ext.cameraCount ?? 0 : offerCameraCount(offerSections, offerItems, offerItemCategories(db, offerItems));

  const sources: Partial<Record<keyof WinValues, WinSource>> = {};
  const pickVal = <K extends keyof WinValues>(key: K, ...cands: [WinValues[K] | null | undefined, WinSource][]): WinValues[K] => {
    for (const [v, src] of cands) {
      if (v === null || v === undefined || v === "") continue;
      sources[key] = src;
      return v as WinValues[K];
    }
    sources[key] = "default";
    return (cands.length ? (typeof cands[cands.length - 1][0] === "boolean" ? false : "") : "") as WinValues[K];
  };

  // Osoba kontaktowa: kontakty szansy i (zaufanego) kontrahenta. K1 (bughunt 2026-11-K): najpierw osoba
  // TEJ szansy (u stałego klienta każda budowa ma swoją), dopiero bez niej główny/najstarszy kontakt klienta.
  const contactConds: SQL[] = [eq(schema.contacts.leadId, lead.id)];
  if (tc) contactConds.push(eq(schema.contacts.contractorId, tc.id));
  const person = db
    .select()
    .from(schema.contacts)
    .where(and(eq(schema.contacts.active, true), or(...contactConds)))
    .orderBy(
      sql`CASE WHEN ${schema.contacts.leadId} = ${lead.id} THEN 0 ELSE 1 END`,
      desc(schema.contacts.isPrimary),
      asc(schema.contacts.id)
    )
    .get();
  const personSrc: WinSource = person?.leadId === lead.id ? "lead" : "contractor";
  const personName = person ? `${person.firstName} ${person.lastName}`.trim() : "";
  // Faza 2: osoba kontaktowa NA OBIEKCIE wskazana w szansie (kontakt szansy albo
  // jej klienta — pilnuje tego zapis szansy) ma pierwszeństwo przy „kontakt na obiekcie”.
  const site =
    lead.siteContactId != null
      ? db.select().from(schema.contacts).where(eq(schema.contacts.id, lead.siteContactId)).get()
      : undefined;
  const siteName = site ? `${site.firstName} ${site.lastName}`.trim() : "";

  const services = leadServiceKeys(lead.services);
  /** Usługi z kategorii sekcji oferty (rejestr: `OFFER_CATEGORY_TO_SERVICE`). */
  const offerServices = new Set(
    [...offerCategories].map((c) => OFFER_CATEGORY_TO_SERVICE[c] ?? null).filter((k): k is ServiceKey => k != null)
  );
  const offerMapped0 = offer && offerTotals
    ? offerToOrderFields(offer, offerTotals)
    : ext
      ? {
          // Paczka D: przepisane kwoty V-Tools — abonament 0/puste = bez abonamentu (jak oferta CRM bez pozycji miesięcznych).
          monthlyAmount: ext.monthlyNet != null && ext.monthlyNet > 0 ? ext.monthlyNet : null,
          contractLengthMonths: ext.contractMonths ?? null,
          rentalAmount: null,
          rentalLengthMonths: null,
          notes: `Z oferty ${externalOfferLabel(ext)}${ext.description ? ` — ${ext.description}` : ""}`,
        }
      : null;
  // Migracja 0128 (D2): wdrożenie z wybranej oferty → pole zlecenia (wcześniej, V3, linia w uwagach).
  const setup = ext
    ? setupFor(externalOfferLabel(ext), ext.setupNet)
    : offer && offerTotals
      ? setupFor(`nr ${offer.number}`, offerTotals.oneTimePayable)
      : null;
  const offerMapped = offerMapped0;
  const offerLines = offer ? offerMonthlyLines(offer, offerSections, offerItems) : { monthlyGi: null, monthlyOfi: null };
  const issuer =
    offer?.companyId != null
      ? db.select({ name: schema.companies.name }).from(schema.companies).where(eq(schema.companies.id, offer.companyId)).get()
      : undefined;
  const mapsFrom = (lat: number | null | undefined, lng: number | null | undefined) =>
    lat != null && lng != null ? `https://www.google.com/maps?q=${lat},${lng}` : "";

  /*
   * QA D4 (B5): ROZBUDOWA — oferta zawiera PRZYROST („+4 kamery”), a arkusz chce stanu
   * docelowego (decyzja: „handlowiec podaje stan docelowy”). Stan docelowy = kartoteka +
   * kamery z oferty, chyba że szansa podaje własny stan docelowy WIĘKSZY od obecnego
   * (dialog szansy wpisuje domyślnie stan obecny — ten nie jest jeszcze celem).
   */
  const objectCams = object?.cameraCount ?? 0;
  const leadTarget = lead.cameraCount != null && lead.cameraCount > objectCams ? lead.cameraCount : null;
  const expansion = lead.kind === "rozbudowa" && !!object;
  const expansionTarget = expansion && offerCameras > 0 && leadTarget == null ? objectCams + offerCameras : null;
  const cameraCount = pickVal(
    "cameraCount",
    [expansionTarget, "offer"],
    [!expansion && offerCameras > 0 ? offerCameras : null, "offer"],
    // Faza 3 (P3): oferta > projekt (najświeższy projekt szansy z kamerami) > szansa.
    [leadProjectCameraCount(db, lead.id), "project"],
    // Szansa podaje STAN DOCELOWY (rozbudowa: łączna liczba) — przed kartoteką.
    [lead.cameraCount ?? null, "lead"],
    [object?.cameraCount ?? null, "object"]
  );
  const values: WinValues = {
    requesterName: pickVal("requesterName", [personName, personSrc], [tc?.contactPerson, "contractor"], [lead.prospectName, "lead"]),
    requesterPhone: pickVal("requesterPhone", [person?.phone, personSrc], [tc?.phone, "contractor"], [lead.prospectPhone, "lead"]),
    requesterEmail: pickVal("requesterEmail", [person?.email, personSrc], [tc?.email, "contractor"], [lead.prospectEmail, "lead"]),
    payerName: pickVal("payerName", [contractor?.name, "contractor"], [lead.prospectName, "lead"]),
    payerNip: pickVal("payerNip", [contractor?.nip, "contractor"], [lead.prospectNip, "lead"]),
    payerInvoiceEmail: pickVal(
      "payerInvoiceEmail",
      [lead.invoiceEmail, "lead"],
      [tc?.email, "contractor"],
      // Plan v2: e-mail do faktur domyślnie = e-mail osoby kontaktowej.
      [person?.email, personSrc],
      [lead.prospectEmail, "lead"]
    ),
    // Nazwa przyszłego obiektu wpisana w szansie (Faza 2) jest jawną decyzją
    // handlowca — wygrywa z `offer.site`, które domyślnie jest kopią tytułu szansy.
    objectName: object
      ? pickVal("objectName", [object.name, "object"])
      : pickVal("objectName", [lead.plannedObjectName, "lead"], [offer?.site, "offer"], [lead.title, "lead"]),
    objectKind: pickVal("objectKind", [object?.objectKind, "object"], [lead.objectKind, "lead"]),
    objectAddress: object
      ? pickVal("objectAddress", [object.address, "object"], [lead.address, "lead"])
      : pickVal("objectAddress", [lead.address, "lead"], [offer?.address, "offer"]),
    objectCity: pickVal("objectCity", [object?.city, "object"], [lead.city, "lead"]),
    objectLocationUrl: pickVal(
      "objectLocationUrl",
      [object?.mapsUrl, "object"],
      [mapsFrom(object?.latitude, object?.longitude), "object"],
      [lead.mapsUrl, "lead"],
      [mapsFrom(lead.lat, lead.lng), "lead"]
    ),
    contactPerson: pickVal(
      "contactPerson",
      [siteName, "lead"],
      [personName, personSrc],
      [tc?.contactPerson, "contractor"],
      [lead.prospectName, "lead"]
    ),
    contactPhone: site
      ? pickVal("contactPhone", [site.phone, "lead"])
      : pickVal("contactPhone", [person?.phone, personSrc], [tc?.phone, "contractor"], [lead.prospectPhone, "lead"]),
    contactEmail: site
      ? pickVal("contactEmail", [site.email, "lead"])
      : pickVal("contactEmail", [person?.email, personSrc], [tc?.email, "contractor"], [lead.prospectEmail, "lead"]),
    isCameraInstallation: pickVal(
      "isCameraInstallation",
      [offerCategories.has("cctv") || (ext?.cameraCount ?? 0) > 0 ? true : null, "offer"],
      [services.includes("kamery") ? true : null, "lead"],
      [false, "default"]
    ),
    cameraCount,
    // Faza 2: grupa interwencyjna to osobna usługa `gi` (NIE „ofi”/„ochrona”).
    interventionGroup: pickVal(
      "interventionGroup",
      [offerServices.has("gi") ? true : null, "offer"],
      [services.includes("gi") ? true : null, "lead"],
      [false, "default"]
    ),
    videoReception: pickVal(
      "videoReception",
      [offerServices.has("wideorecepcja") ? true : null, "offer"],
      [services.includes("wideorecepcja") ? true : null, "lead"],
      [false, "default"]
    ),
    // G1 (bughunt 2026-11): szacunek z szansy tylko „bez oferty” — oferta bez pozycji miesięcznych
    // (sprzedaż jednorazowa) to brak abonamentu, a nie abonament z szansy.
    monthlyAmount: pickVal("monthlyAmount", [offerMapped?.monthlyAmount, "offer"], [withOffer ? null : lead.estimatedMonthly, "lead"]) || null,
    monthlyGi: pickVal("monthlyGi", [offerLines.monthlyGi, "offer"]) || null,
    monthlyOfi: pickVal("monthlyOfi", [offerLines.monthlyOfi, "offer"]) || null,
    contractLengthMonths:
      pickVal("contractLengthMonths", [offerMapped?.contractLengthMonths, "offer"], [lead.contractMonths, "lead"]) || null,
    rentalAmount: pickVal("rentalAmount", [offerMapped?.rentalAmount, "offer"]) || null,
    rentalLengthMonths: pickVal("rentalLengthMonths", [offerMapped?.rentalLengthMonths, "offer"]) || null,
    setupAmount: pickVal("setupAmount", [setup?.amount, "offer"]) || null,
    setupNote: setup?.note ?? "",
    invoiceIssuer: pickVal("invoiceIssuer", [issuer?.name, "offer"]),
    serviceStartDate: pickVal("serviceStartDate", [lead.serviceStartDate, "lead"]),
    installationStartDate: pickVal("installationStartDate"),
    notes: pickVal("notes", [offerMapped?.notes, "offer"]),
    objectInstallationType: lead.installationType ?? "new",
    objectServices: [],
    // Adres siedziby prospekta z wykazu VAT (Faza 2); bez niego — jak dotąd adres szansy.
    contractorAddress: pickVal("contractorAddress", [lead.prospectAddress, "lead"], [lead.address, "lead"]),
    contractorCity: lead.prospectAddress
      ? pickVal("contractorCity", [lead.prospectCity, "lead"])
      : pickVal("contractorCity", [lead.city, "lead"]),
    contractorPostalCode: pickVal("contractorPostalCode", [lead.prospectPostalCode, "lead"]),
    contractorPhone: pickVal("contractorPhone", [lead.prospectPhone, "lead"]),
    contractorEmail: pickVal("contractorEmail", [lead.prospectEmail, "lead"]),
  };
  if (values.cameraCount === ("" as unknown)) values.cameraCount = null;
  sources.objectInstallationType = lead.installationType ? "lead" : "default";

  // Usługi obiektu: z szansy (ten sam słownik — rejestr usług), uzupełnione
  // o usługi z kategorii sekcji oferty. Start: termin z szansy, inaczej „dziś” szacunkowo.
  const kinds = new Map<ObjectServiceKind, WinSource>();
  for (const k of services) if (!kinds.has(k)) kinds.set(k, "lead");
  for (const d of SERVICE_REGISTRY) {
    if (offerServices.has(d.key) && !kinds.has(d.key)) kinds.set(d.key, "offer");
  }
  const periodStart = lead.serviceStartDate ?? today;
  values.objectServices = [...kinds.keys()].map((service) => ({
    service,
    startDate: periodStart,
    startEstimated: !lead.serviceStartDate,
    ...(service === "kamery" ? { cameraCount: values.cameraCount } : {}),
  }));
  sources.objectServices = kinds.size ? ([...kinds.values()].includes("offer") ? "offer" : "lead") : "default";

  const mode: WinMode = lead.kind === "odnowienie" ? "renewal" : "order";
  const gate = winGate(lead, values as unknown as Record<string, unknown>, mode);
  // W4-1 (R5): stan „po zmianie” poza zakresem (np. ujemna linia) nie wywraca prefillu — arkusz się otwiera,
  // a ten sam błąd (400) dostanie dopiero zapis z tymi wartościami.
  let changes: ServiceChanges | null = null;
  if (object && !resumesOwnObject(lead, object)) {
    try {
      changes = winChanges(object, values as unknown as Record<string, unknown>, today, undefined, mode);
      // D4-7 (R5): podgląd tego, co zrobi zapis odnowienia — linia GI/OFI usługi kończącej się przed nowym końcem umowy → 0.
      if (mode === "renewal") zeroLinesOfEndingServices(db, object.id, changes, changes.after.expectedEndDate !== changes.before.expectedEndDate);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 400) throw e;
    }
  }
  const order =
    lead.orderId != null
      ? db.select({ n: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, lead.orderId)).get()
      : undefined;

  return {
    lead,
    contractor,
    contractorMode: contractor ? "existing" : "new",
    object,
    offer,
    ext,
    prefill: {
      leadId: lead.id,
      leadTitle: lead.title,
      leadStage: lead.stage,
      leadOrderId: lead.orderId,
      leadOrderNumber: order?.n ?? null,
      resume: lead.stage === "wygrany" && lead.orderId == null,
      contractor: {
        mode: contractor ? "existing" : "new",
        id: contractor?.id ?? null,
        name: contractor?.name ?? lead.prospectName ?? "",
        nip: contractor?.nip ?? lead.prospectNip ?? "",
      },
      object: { mode: object ? "existing" : "new", id: object?.id ?? null, name: object?.name ?? null },
      offers,
      selectedOfferId,
      values,
      sources,
      required: gate.required,
      missing: gate.missing,
      missingItems: gate.missingItems,
      subscriptionGate: gate.subscriptionGate,
      mode,
      changes,
      writeBlock: winWriteBlock(user, mode, object),
      canEditChanges: canOverrideChanges(user),
      earliestChangeDate: object && !canOverrideChanges(user) ? isoMinusDays(today, EARLIEST_CHANGE_DAYS) : null,
      termsLocked: !!object && !canOverrideChanges(user) && withOffer,
    },
  };
}

app.get("/:id{[0-9]+}/win-prefill", async (c) => {
  try {
    const user = getUser(c);
    const lead = leadRow(idParam(c), user);
    const rawOffer = c.req.query("offerId");
    // Paczka D: `externalOfferId=N` = oferta V-Tools (to samo co `offerId=-N`).
    const rawExt = c.req.query("externalOfferId");
    const extChoice = rawExt ? optInt(rawExt, "externalOfferId") : null;
    const choice =
      c.req.query("noOffer") === "1"
        ? null
        : extChoice != null
          ? -extChoice
          : rawOffer
            ? optInt(rawOffer, "offerId") ?? undefined
            : undefined;
    return c.json({ success: true, data: buildWinContext(user, lead, choice).prefill });
  } catch (error) {
    return handleError(c, error, "prefillu wygranej");
  }
});

/** Pola `WinValues`, które klient może nadpisać w `POST /win` (reszta = prefill). */
const WIN_INPUT_KEYS: (keyof WinValues)[] = [
  "requesterName",
  "requesterPhone",
  "requesterEmail",
  "payerName",
  "payerNip",
  "payerInvoiceEmail",
  "objectName",
  "objectKind",
  "objectAddress",
  "objectCity",
  "objectLocationUrl",
  "contactPerson",
  "contactPhone",
  "contactEmail",
  "isCameraInstallation",
  "cameraCount",
  "interventionGroup",
  "videoReception",
  "monthlyAmount",
  "monthlyGi",
  "monthlyOfi",
  "contractLengthMonths",
  "rentalAmount",
  "rentalLengthMonths",
  // Migracja 0128 (D2): kwota wdrożenia z arkusza/formularza (puste = bez kwoty); opis źródła liczy serwer (niżej).
  "setupAmount",
  "invoiceIssuer",
  "serviceStartDate",
  "installationStartDate",
  "notes",
  "objectInstallationType",
  "objectServices",
  "contractorAddress",
  "contractorCity",
  "contractorPostalCode",
  "contractorPhone",
  "contractorEmail",
  // A4 (ankieta zlecenia): formularz z szansy wysyła też te pola zlecenia (nr V-Tools z oferty V-Tools i tak wygrywa niżej).
  "megaphoneCount",
  "vtoolsOfferNumber",
  "internetIncluded",
];

/**
 * Paczka D: pozostałe oferty V-Tools szansy (wysłane / wybrane) → odrzucone po wygranej, z wpisem
 * w dzienniku szansy. `keepId` = wygrana oferta V-Tools (ona sama dostaje `accepted` u wołającego).
 */
function closeOtherExternalOffers(tx: DbOrTx, leadId: number, keepId: number | null, chosen: string, user: User): number[] {
  const others = tx
    .select()
    .from(schema.leadExternalOffers)
    .where(and(eq(schema.leadExternalOffers.leadId, leadId), inArray(schema.leadExternalOffers.status, ["sent", "accepted"])))
    .all()
    .filter((o) => o.id !== keepId);
  for (const o of others) {
    tx.update(schema.leadExternalOffers)
      .set({ status: "rejected", updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
      .where(eq(schema.leadExternalOffers.id, o.id))
      .run();
    logActivity(tx, {
      entityType: ENTITY,
      entityId: leadId,
      user,
      action: "status_changed",
      field: "vtools_offer",
      oldValue: o.status,
      newValue: "rejected",
      summary: `Oferta ${externalOfferLabel(o)} zamknięta po wygranej szansy (wybrano ${chosen})`,
    });
  }
  return others.map((o) => o.id);
}

/** Paczka D: wygrana oferta V-Tools → `accepted` (wpis w dzienniku szansy tylko przy zmianie statusu). */
function acceptExternalOffer(tx: DbOrTx, leadId: number, ext: ExternalOfferRow, user: User, suffix: string): void {
  if (ext.status === "accepted") return;
  tx.update(schema.leadExternalOffers)
    .set({ status: "accepted", updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
    .where(eq(schema.leadExternalOffers.id, ext.id))
    .run();
  logActivity(tx, {
    entityType: ENTITY,
    entityId: leadId,
    user,
    action: "status_changed",
    field: "vtools_offer",
    oldValue: ext.status,
    newValue: "accepted",
    summary: `Oferta ${externalOfferLabel(ext)} zaakceptowana${suffix}`,
  });
}

/** Pozostałe otwarte (draft/sent) oferty szansy → odrzucone z wpisem w dzienniku. */
function closeOtherOffers(tx: DbOrTx, leadId: number, keepId: number | null, chosen: string, user: User): number[] {
  const others = tx
    .select({ id: schema.offers.id, number: schema.offers.number, status: schema.offers.status, objectId: schema.offers.objectId })
    .from(schema.offers)
    .where(and(eq(schema.offers.leadId, leadId), inArray(schema.offers.status, ["draft", "sent"])))
    .all()
    .filter((o) => o.id !== keepId);
  for (const o of others) {
    tx.update(schema.offers)
      .set({ status: "rejected", shareToken: null, updatedAt: new Date().toISOString() })
      .where(eq(schema.offers.id, o.id))
      .run();
    logActivity(tx, {
      entityType: "offer",
      entityId: o.id,
      objectId: o.objectId,
      user,
      action: "status_changed",
      field: "status",
      oldValue: o.status,
      newValue: "rejected",
      summary: `Oferta ${o.number} zamknięta po wygranej szansy (wybrano ${chosen})`,
    });
  }
  return others.map((o) => o.id);
}

/** G6 (bughunt 2026-11): obiekt nadal należy do klienta szansy — inaczej 409 z nazwą obecnego właściciela. */
function assertObjectOwner(
  tx: DbOrTx,
  obj: typeof schema.objects.$inferSelect,
  contractorId: number,
  user: Parameters<typeof salesScope>[0]
): void {
  if (obj.contractorId === contractorId) return;
  // R7 (ADV2B-9): nazwę i id nowego właściciela widzi tylko konto bez zawężenia (biuro/admin) —
  // handlowiec „tylko swoje” nie może się tędy dowiedzieć, czyj jest cudzy klient.
  const full = salesScope(user, tx).all;
  const owner = full && obj.contractorId != null
    ? tx.select({ name: schema.contractors.name }).from(schema.contractors).where(eq(schema.contractors.id, obj.contractorId)).get()
    : undefined;
  throw new GateError(
    409,
    `Obiekt „${obj.name}” należy teraz do ${owner ? `„${owner.name}”` : "innego kontrahenta"} — popraw klienta szansy (albo obiekt) i spróbuj ponownie`,
    { code: "OBJECT_OWNER_CHANGED", objectId: obj.id, ...(full ? { ownerContractorId: obj.contractorId ?? null } : {}) }
  );
}

/**
 * W2-2 (R3): stan szansy sprawdzony PONOWNIE w transakcji wygranej (oba tryby). Druga
 * z dwóch równoległych wygranych dostaje 409, zanim cokolwiek zapisze.
 */
function assertLeadWinnable(tx: DbOrTx, leadId: number): void {
  const fresh = tx
    .select({ orderId: schema.leads.orderId, wonChanges: schema.leads.wonChanges, stage: schema.leads.stage, deletedAt: schema.leads.deletedAt })
    .from(schema.leads)
    .where(eq(schema.leads.id, leadId))
    .get();
  if (!fresh || fresh.deletedAt) throw new ApiError(404, "Szansa nie istnieje");
  if (fresh.orderId != null) throw new ApiError(409, "Szansa ma już zlecenie — wygrana jest zamknięta");
  if (fresh.wonChanges != null) throw new ApiError(409, "Szansa jest już wygrana — nowe warunki zapisano na obiekcie");
  if (fresh.stage === "przegrany") throw new ApiError(409, "Szansa została w międzyczasie oznaczona jako przegrana");
}

/**
 * JEDNE DRZWI DO WYGRANEJ (Faza 1, pkt 2). W jednej transakcji: kontrahent (z szansy,
 * z kartoteki po NIP-ie prospekta albo nowy), obiekt (z szansy albo nowy — raz),
 * okresy usług, zlecenie przez `createOrderInTransactionSync` z `lead_id`, szkic WZ
 * z wybranej oferty, szansa → `wygrany`, wybrana oferta → `accepted`, pozostałe
 * oferty szansy w `draft`/`sent` → `rejected`. Szansa ze zleceniem → 409; szansa
 * wygrana bez zlecenia (przerwane) → dokończenie na tym samym obiekcie.
 */
app.post("/:id{[0-9]+}/win", async (c) => {
  try {
    const user = getUser(c);
    const id = idParam(c);
    const lead = leadRow(id, user);
    const b = await body(c);

    if (lead.orderId != null) {
      const o = db.select({ n: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, lead.orderId)).get();
      // H1 (retest ankiety 2026-11-28): id i numer zlecenia w odpowiedzi — formularz po utraconej odpowiedzi
      // (ponowne „Wyślij”) prowadzi wprost do istniejącego zlecenia zamiast zostawiać ślepy błąd.
      throw new GateError(409, `Szansa ma już zlecenie ${o?.n ?? `#${lead.orderId}`} — wygrana jest zamknięta`, {
        code: "LEAD_HAS_ORDER",
        orderId: lead.orderId,
        orderNumber: o?.n ?? null,
      });
    }
    if (lead.wonChanges != null) {
      // Odnowienie wygrane bez zlecenia — zmiana warunków już zapisana na obiekcie.
      throw new ApiError(409, "Szansa jest już wygrana — nowe warunki zapisano na obiekcie");
    }
    if (lead.stage === "przegrany") {
      throw new ApiError(400, "Szansa jest przegrana — przenieś ją do otwartego etapu, zanim oznaczysz wygraną");
    }
    const noOffer = b.noOffer === true;
    // Paczka D: oferta V-Tools = `externalOfferId` albo (lista arkusza) `offerId` ujemne = `-externalOfferId`.
    const extIdIn = optInt(b.externalOfferId, "externalOfferId");
    if (extIdIn != null && b.offerId != null && b.offerId !== "") throw new ApiError(400, "Podaj offerId ALBO externalOfferId, nie oba naraz");
    const offerId = extIdIn != null ? -extIdIn : optInt(b.offerId, "offerId");
    if (offerId === 0) throw new ApiError(400, "Nieprawidłowe offerId");
    if (noOffer && offerId != null) throw new ApiError(400, "Wybierz ofertę ALBO „bez oferty”, nie oba naraz");
    if (!noOffer && offerId == null) throw new ApiError(400, "Wybierz ofertę, z której wygrałeś, albo zaznacz „bez oferty”");

    const ctx = buildWinContext(user, lead, noOffer ? null : offerId);
    const mode: WinMode = lead.kind === "odnowienie" ? "renewal" : "order";
    // K2-1 (R3): odnowienie zapisuje kartotekę od razu — tylko opiekun obiektu albo biuro.
    const block = winWriteBlock(user, mode, ctx.object);
    if (block) throw new GateError(403, block.message, { code: block.code });
    const selected = ctx.prefill.offers.find((o) => o.id === offerId);
    if (selected && !selected.selectable) throw new ApiError(400, `${selected.reason} — wybierz inną ofertę`);

    // Wartości: klucz obecny w body bije prefill — TAKŻE pusty (przegląd Faz 0–1, W2:
    // handlowiec, który w arkuszu wyczyścił pole, ma dostać puste pole, a nie po
    // cichu wartość z prefillu; wymagane łapie niżej `missing`). Brak klucza = prefill.
    const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
    const values: Record<string, unknown> = { ...ctx.prefill.values };
    for (const k of WIN_INPUT_KEYS) {
      if (has(k)) values[k] = b[k];
    }
    normalizeWinAmounts(values);
    // Migracja 0128: opis „wg oferty …” tylko przy kwocie wdrożenia równej kwocie z oferty — wpisana ręcznie nie jest „wg oferty”.
    {
      const pre = (ctx.prefill.values as unknown as Record<string, unknown>).setupAmount;
      const amt = values.setupAmount;
      if (amt == null || amt === "" || pre == null || Number(amt) !== Number(pre)) values.setupNote = "";
    }
    // Termin startu podany w arkuszu = start okresów usług (prefill liczył je z szansy albo „dziś” szacunkowo).
    if (has("serviceStartDate") && !has("objectServices") && typeof values.serviceStartDate === "string" && values.serviceStartDate) {
      const start = values.serviceStartDate;
      values.objectServices = (values.objectServices as WinValues["objectServices"]).map((r) => ({ ...r, startDate: start, startEstimated: false }));
    }
    // Płatnik z kartoteki: nazwa i NIP zawsze z kontrahenta (D1 przeglądu).
    if (ctx.contractor) {
      values.payerName = ctx.contractor.name;
      values.payerNip = ctx.contractor.nip;
    }
    // Kontakt na obiekcie = osoba zlecająca, gdy nie podano innego (jak dawna akceptacja
    // oferty) — tylko gdy klucza nie było w body; jawnie wyczyszczony zostaje pusty.
    const blank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && !v.trim());
    if (!has("contactPerson") && blank(values.contactPerson)) values.contactPerson = values.requesterName;
    if (!has("contactPhone") && blank(values.contactPhone)) values.contactPhone = values.requesterPhone;
    if (!has("contactEmail") && blank(values.contactEmail)) values.contactEmail = values.requesterEmail;
    // E-mail do faktur domyślnie = e-mail osoby kontaktowej/zlecającej (plan v2, „automat”).
    if (!has("payerInvoiceEmail") && blank(values.payerInvoiceEmail)) values.payerInvoiceEmail = values.requesterEmail;
    values.noSubscription = b.noSubscription === true;   // T2-7: jawne „bez abonamentu” (tylko do bramki)
    const gate = winGate(lead, values, mode, new Set(Object.keys(b)));
    if (gate.missing.length) {
      throw new GateError(400, missingMessage(mode === "renewal" ? "Uzupełnij przed zmianą warunków" : "Uzupełnij przed wygraną", gate.missingItems), {
        code: "WIN_MISSING",
        missing: gate.missing,
        missingItems: gate.missingItems,
      });
    }
    const today = zonedNow().slice(0, 10);
    // W3-3 (R4): zakresy warunków dla WSZYSTKICH kont (1–120 mies., kwoty 0–1 mln, daty w rozsądnym oknie).
    const rangeErr = firstError(
      monthsError(values.contractLengthMonths, "Długość umowy"),
      monthsError(values.rentalLengthMonths, "Długość dzierżawy"),
      amountError(values.monthlyAmount, "Abonament"),
      amountError(values.monthlyGi, "Abonament GI"),
      amountError(values.monthlyOfi, "Abonament OFI"),
      amountError(values.rentalAmount, "Dzierżawa"),
      amountError(values.setupAmount, "Wdrożenie jednorazowo", MAX_SETUP_NET),
      termDateError(values.serviceStartDate, "Termin startu usługi", "start", today),
      termDateError(values.installationStartDate, "Termin montażu", "start", today)
    );
    if (rangeErr) throw new ApiError(400, rangeErr);
    /*
     * S2-1/S2-6/S2-7 (test S2): kwota abonamentu poniżej 1 grosza NIGDY nie zapisuje się jako abonament.
     *  - „bez abonamentu” + kwota < 0,01 (puste, 0, 0,004) → zlecenie bez kwoty (wcześniej 0,004 trafiało do zlecenia i obiektu);
     *  - „bez abonamentu” + kwota ≥ 0,01 → wygrywa KWOTA (decyzja: wpisana liczba jest jawniejsza niż checkbox; arkusz i tak
     *    odznacza checkbox po wpisaniu kwoty, więc sprzeczność przychodzi tylko z API) — dziennik bez „bez abonamentu”;
     *  - bez „bez abonamentu”, kwota w (0; 0,01) → 400 z czytelnym tekstem (na nowym obiekcie bramkę wyżej zatrzymuje
     *    już `WIN_MISSING: monthlyAmount`; tu zostaje obiekt z kartoteki, gdzie 0,004 dawało „zmianę” abonamentu).
     */
    {
      const rawAmt = values.monthlyAmount;
      const amt = rawAmt === null || rawAmt === undefined || rawAmt === "" ? null : strictNumber(rawAmt);
      if (amt !== null && amt < 0.01) {
        if (values.noSubscription === true) values.monthlyAmount = null;
        else if (amt > 0) throw new ApiError(400, "Abonament: kwota poniżej 1 grosza — wpisz co najmniej 0,01 zł albo zostaw pole puste");
      }
    }
    if (values.cameraCount !== null && values.cameraCount !== undefined && values.cameraCount !== "") {
      const n = strictNumber(values.cameraCount);   // D5-4 (R6): `true` ≠ 1
      if (!Number.isInteger(n) || n < 0 || n > 10000) throw new ApiError(400, "Liczba kamer: 0–10000");
    }
    /*
     * L12 (bughunt 2026-11-L): liczba kamer z arkusza = liczba w okresie kamer zakresu usług (nowy obiekt
     * dostaje okresy z `objectServices`). Prefill budował okres z liczbą z szansy; body z samym
     * `cameraCount` go nie poprawiało (front maskował to, dosyłając `objectServices`). Jak `serviceStartDate` wyżej.
     */
    if (has("cameraCount") && !has("objectServices") && Array.isArray(values.objectServices)) {
      const rawCam = values.cameraCount;
      const cam = rawCam === null || rawCam === undefined || rawCam === "" ? null : strictNumber(rawCam);
      values.objectServices = (values.objectServices as WinValues["objectServices"]).map((r) =>
        r.service === "kamery" ? { ...r, cameraCount: cam } : r
      );
    }
    const override = parseChangesOverride(b.changes);
    const resumeOwn = resumesOwnObject(lead, ctx.object);
    const changes = ctx.object && !resumeOwn ? winChanges(ctx.object, values, today, override, mode) : null;
    if (changes) assertChangesInRange(changes);   // W4-1 (R5): wszyscy, oba tryby
    if (changes && ctx.object && !canOverrideChanges(user)) {
      // W4-1 (R5): odnowienie z konta handlowca zatrzymuje już `winWriteBlock` wyżej (RENEWAL_NEEDS_OFFICE),
      // więc dawne `RENEWAL_NEEDS_OFFER` (R4) jest martwe i zostało usunięte. Niżej: tryb zlecenia z ofertą.
      // K2-1 (R3) + W3-3 (R4): stan „po zmianie” ma wynikać WYŁĄCZNIE z prefillu (oferta > projekt >
      // szansa) — ani ręczne `changes`, ani pola arkusza (`monthlyAmount`, `monthlyGi`, `monthlyOfi`,
      // `cameraCount`, `contractLengthMonths`, dzierżawa, usługi) nie mogą go zmienić. Data zmiany
      // zostaje z arkusza (ma własne ograniczenie D-4 niżej). Reguła obowiązuje przy odnowieniu
      // (zapis od razu w kartotece) i przy WYBRANEJ ofercie w trybie zlecenia; zlecenie „zmiana”
      // bez oferty niesie wartości szansy, a do kartoteki trafia dopiero po kliknięciu biura
      // (obniżki wymagają tam jawnego potwierdzenia — D3-9). Ręczne `changes` — zawsze tylko biuro.
      // W5-2 (R6): stan z prefillu liczymy TYLKO w trybie ścisłym — bez oferty prefill niesie kwotę z szansy,
      // a ta (np. sam przyrost 1 zł przy GI 100) potrafi dać ujemny ZDW i 400, choć arkusz jest poprawny.
      const strict = mode === "renewal" || !!ctx.offer || !!ctx.ext;
      // R9 (ADV3-1): w trybie ZLECENIA (rozbudowa) długość umowy, której oferta ani szansa nie niosą
      // (prefill pusty), podaje handlowiec w arkuszu — to warunek zlecenia (do kartoteki trafia dopiero
      // „Wprowadź do kartoteki” biura), a nie zmiana warunków ponad ofertę. Wartość z oferty/szansy
      // nadal jest wiążąca; odnowienie (zapis od razu w kartotece) bez zmian — tylko z prefillu.
      const prefillMonths = (ctx.prefill.values as unknown as Record<string, unknown>).contractLengthMonths;
      const sheetMonths =
        mode === "order" && (prefillMonths === null || prefillMonths === undefined || prefillMonths === "")
          ? { contractLengthMonths: values.contractLengthMonths }
          : {};
      const reference = strict
        ? winChanges(
            ctx.object,
            { ...(ctx.prefill.values as unknown as Record<string, unknown>), serviceStartDate: values.serviceStartDate, ...sheetMonths },
            today,
            undefined,
            mode
          ).after
        : winChanges(ctx.object, values, today, undefined, mode).after;
      if (!sameServiceState(reference, changes.after)) {
        throw new GateError(
          403,
          ctx.offer || ctx.ext
            ? "Warunki inne niż w wybranej ofercie (kwoty, kamery, długość umowy, usługi) zatwierdza biuro (prawo edycji obiektów)"
            : "Zmianę warunków bez oferty zatwierdza biuro (prawo edycji obiektów) — podaj wartości z szansy albo wybierz ofertę",
          { code: "CHANGES_NEED_OBJECTS_EDIT", expected: reference }
        );
      }
      // D-4 (R3): zmiana na istniejącym obiekcie nie wcześniej niż 30 dni wstecz (historia startów w analityce).
      const earliest = isoMinusDays(today, EARLIEST_CHANGE_DAYS);
      if (changes.effectiveDate < earliest) {
        throw new GateError(400, `Data zmiany nie może być wcześniejsza niż ${earliest} — starszą zmianę wprowadza biuro w kartotece`, {
          code: "START_TOO_EARLY",
          missing: ["serviceStartDate"],
        });
      }
    }
    if (changes) {
      if (changes.ops.some((o) => o.op === "cameras" && o.delta < 0)) {
        throw new ApiError(400, "Zmniejszenie liczby kamer wprowadź w kartotece obiektu — tu podaj stan docelowy nie mniejszy niż obecny");
      }
      // G1 (bughunt 2026-11): w trybie ZLECENIA pusta różnica jest legalna — sprzedaż jednorazowa
      // (sprzęt bez zmiany abonamentu i kamer) daje zlecenie bez „było → będzie”. Odnowienie bez
      // zmiany warunków nadal nie ma sensu (nic by nie zapisało).
      if (changes.empty && mode === "renewal") {
        throw new GateError(400, "Nic się nie zmienia na obiekcie — wybierz ofertę albo popraw stan „po zmianie”", { code: "NO_CHANGES", changes });
      }
      // G7 (bughunt 2026-11): odnowienie = zmiana warunków ISTNIEJĄCYCH usług. Nowa usługa albo przyrost
      // kamer to rozbudowa — idzie przez zlecenie (montaż musi trafić do techników).
      if (mode === "renewal" && changes.ops.length) {
        throw new GateError(
          400,
          `Odnowienie nie dodaje usług ani kamer (${changes.labels.filter((l) => /nowa|Kamery/.test(l)).join("; ")}) — to rozbudowa: zmień rodzaj szansy na „Rozbudowa”, wygrana utworzy zlecenie`,
          { code: "RENEWAL_NO_EXPANSION", changes }
        );
      }
    }

    // ODNOWIENIE (decyzja właściciela): wygrana BEZ zlecenia — zmiana warunków od razu
    // na obiekcie (nowe okresy przyrostowe, kwoty, koniec umowy, historia obiektu).
    if (mode === "renewal") {
      if (!ctx.object || !changes) throw new ApiError(400, "Odnowienie wymaga obiektu z kartoteki — wskaż obiekt w szansie");
      if (lead.wonChanges) throw new ApiError(409, "Zmiana warunków z tej szansy jest już zapisana na obiekcie");
      // R4: próba (`dryRun`) nigdy nie zapisuje — także odnowienia (formularz zlecenia go nie wysyła, ale API przyjmie).
      if (b.dryRun === true && !(changes.effectiveDate > zonedNow().slice(0, 10) && b.confirmEarly !== true)) {
        return c.json({ success: true, data: { dryRun: true, ok: true, mode, offerId: ctx.offer?.id ?? (ctx.ext ? -ctx.ext.id : null) } });
      }
      /*
       * T1-Ś2 (ekipa L4): odnowienie z datą zmiany w przyszłości — to samo jawne potwierdzenie co „Wprowadź do
       * kartoteki” zlecenia (`APPLY_BEFORE_EFFECTIVE` + `confirmEarly: true`, src/routes/orders.ts). Kwoty obiektu
       * nie są okresowe: zapis dziś zmienia od razu kwoty abonamentu, koniec umowy i przedłuża okresy usług
       * (także w analityce). Nowych usług ani kamer odnowienie nie dodaje (G7, 400 RENEWAL_NO_EXPANSION wyżej).
       */
      if (changes.effectiveDate > today && b.confirmEarly !== true) {
        throw new GateError(
          409,
          `Nowe warunki obowiązują od ${plDate(changes.effectiveDate)} — zapisane dziś zmienią od razu kwoty abonamentu i koniec umowy w kartotece obiektu (także w analityce, przychód od dziś), a okresy usług (gdy przesuwa się koniec umowy) zostaną przedłużone już teraz; nowych usług ani kamer odnowienie nie dodaje. Zapisz odnowienie w tym dniu albo później — wcześniejszy zapis wymaga potwierdzenia`,
          { code: "APPLY_BEFORE_EFFECTIVE", effectiveDate: changes.effectiveDate, changes }
        );
      }
      const objectId = ctx.object.id;
      const rawMonths = values.contractLengthMonths;
      const monthsNum = rawMonths === null || rawMonths === undefined || rawMonths === "" ? null : strictNumber(rawMonths);
      const renewalMonths = monthsNum != null && Number.isInteger(monthsNum) && monthsNum > 0 ? monthsNum : null;
      const result = db.transaction((tx) => {
        // W2-2 (R3): stan szansy i obiektu ponownie W TRANSAKCJI — dwie równoległe wygrane
        // (dwa urządzenia, podwójny klik) przeszłyby kontrolę sprzed `await body(c)`.
        assertLeadWinnable(tx, lead.id);
        const objNow = tx.select().from(schema.objects).where(eq(schema.objects.id, objectId)).get();
        if (objNow && lead.contractorId != null) assertObjectOwner(tx, objNow, lead.contractorId, user);
        if (!objNow || !sameServiceState(objectServiceState(withContractedServiceFlags(tx, objNow)), changes.before)) {
          throw new ApiError(409, "Kartoteka obiektu zmieniła się w międzyczasie — odśwież arkusz i sprawdź „było → będzie”");
        }
        const periodIds = applyServiceChangesToObject(tx, objectId, changes, {
          user,
          note: `Odnowienie — szansa #${lead.id}`,
          description: `Zmiana warunków (odnowienie) z szansy „${lead.title}” od ${changes.effectiveDate}`,
          zeroEndingLines: true,
        });
        tx.update(schema.leads)
          .set({
            stage: "wygrany",
            wonAt: lead.wonAt ?? sql`(datetime('now'))`,
            lostAt: null,
            lostReason: null,
            lostNote: null,
            wonChanges: JSON.stringify(changes),
            // QA W5 (B5): wygrana kwota (stan „po zmianie” — łącznie z GI/OFI) zamiast szacunku.
            ...(wonMonthly(changes.after) != null ? { estimatedMonthly: wonMonthly(changes.after) } : {}),
            // L10 (bughunt 2026-11-L): R9 (ADV3-7) także przy odnowieniu — długość umowy z arkusza
            // zostaje na szansie, gdy była pusta (po wygranej pole jest zamrożone).
            ...(lead.contractMonths == null && renewalMonths != null ? { contractMonths: renewalMonths } : {}),
            updatedBy: user?.id ?? null,
            updatedAt: sql`(datetime('now'))`,
          })
          .where(eq(schema.leads.id, lead.id))
          .run();
        if (lead.stage !== "wygrany") {
          logActivity(tx, {
            entityType: ENTITY,
            entityId: lead.id,
            user,
            action: "stage_changed",
            field: "stage",
            oldValue: lead.stage,
            newValue: "wygrany",
            summary: `Etap: ${STAGE_LABELS[lead.stage]} → ${STAGE_LABELS.wygrany}`,
          });
        }
        logActivity(tx, {
          entityType: ENTITY,
          entityId: lead.id,
          objectId,
          user,
          action: "won",
          summary:
            `Szansa wygrana (odnowienie): „${lead.title}” — zmiana warunków od ${changes.effectiveDate}` +
            (ctx.offer ? ` (oferta ${ctx.offer.number})` : ctx.ext ? ` (oferta ${externalOfferLabel(ctx.ext)})` : " (bez oferty)") +
            (changes.labels.length ? `: ${changes.labels.join("; ")}` : ""),
        });
        let acceptedOfferId: number | null = null;
        if (ctx.offer && ctx.offer.status === "sent") {
          // R1 (retest Ofert 2026-11-28): odnowienie też nie akceptuje wersji zastąpionej ani drugiej w rodzinie.
          assertOfferFamilyAcceptableSync(tx, ctx.offer);
          tx.update(schema.offers)
            .set({ status: "accepted", updatedAt: new Date().toISOString() })
            .where(eq(schema.offers.id, ctx.offer.id))
            .run();
          logActivity(tx, {
            entityType: "offer",
            entityId: ctx.offer.id,
            objectId,
            user,
            action: "status_changed",
            field: "status",
            oldValue: ctx.offer.status,
            newValue: "accepted",
            summary: `Oferta ${ctx.offer.number} zaakceptowana — odnowienie z karty szansy (bez zlecenia)`,
          });
          acceptedOfferId = ctx.offer.id;
        }
        const chosenLabel = ctx.offer ? `ofertę ${ctx.offer.number}` : ctx.ext ? `ofertę ${externalOfferLabel(ctx.ext)}` : "odnowienie bez oferty";
        if (ctx.ext) acceptExternalOffer(tx, lead.id, ctx.ext, user, " — odnowienie z karty szansy (bez zlecenia)");
        const closedOfferIds = closeOtherOffers(tx, lead.id, acceptedOfferId, chosenLabel, user);
        const closedExternalOfferIds = closeOtherExternalOffers(tx, lead.id, ctx.ext?.id ?? null, chosenLabel, user);
        // R9 (ADV3-4): wygrana zamyka oczekującą prośbę o projekt i jej zadanie techniczne (jak przegrana/kosz).
        const closedEvents = closeLeadProjectRequests(tx, lead.id, user, "Szansa wygrana — prośba o projekt zamknięta").eventIds;
        touchLead(tx, lead.id);
        return { acceptedOfferId, closedOfferIds, closedExternalOfferIds, periodIds, closedEvents };
      });
      if (result.closedEvents.length) {
        publishCalendarChange({ department: "technical", kind: "updated", eventIds: result.closedEvents, actorUserId: user?.id ?? null });
      }
      return c.json(
        {
          success: true,
          data: {
            lead: loadLead(db, lead.id),
            mode,
            changes,
            orderId: null,
            orderNumber: null,
            contractorId: ctx.object.contractorId,
            objectId,
            createdContractor: false,
            createdObject: false,
            acceptedOfferId: result.acceptedOfferId,
            acceptedExternalOfferId: ctx.ext?.id ?? null,
            closedOfferIds: result.closedOfferIds,
            closedExternalOfferIds: result.closedExternalOfferIds,
            warehouseDocId: null,
            periodIds: result.periodIds,
          },
        },
        201
      );
    }

    // Wejście zlecenia: puste stringi znikają (walidatory traktują je jako brak).
    const raw: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      if (v === "" || v === null || v === undefined) continue;
      raw[k] = v;
    }
    if (ctx.contractor) {
      raw.payerContractorId = ctx.contractor.id;
    } else {
      raw.createContractor = true;
      // NIP nowego kontrahenta = NIP prospekta (klient tylko po NIP-ie).
      if (lead.prospectNip) raw.payerNip = lead.prospectNip;
    }
    if (ctx.object) {
      raw.objectId = ctx.object.id;
      delete raw.objectInstallationType;
    } else {
      raw.createObject = true;
    }
    raw.leadId = lead.id;
    // Paczka D: numer oferty V-Tools trafia do istniejącego pola zlecenia (formularz ZDW ma je od dawna).
    if (ctx.ext) raw.vtoolsOfferNumber = ctx.ext.number;
    if (lead.salespersonId != null) raw.salespersonId = lead.salespersonId;
    else delete raw.salespersonId;
    delete raw.status;

    let input: ReturnType<typeof parseOrderInput>;
    try {
      input = parseOrderInput(raw);
    } catch (err) {
      if (err instanceof ValidationError) throw new ApiError(400, err.message);
      throw err;
    }

    /*
     * R4 (retest ankiety 2026-11-28): `dryRun: true` = te same bramki co zapis (braki WIN_MISSING, zakresy, 403
     * CHANGES_NEED_OBJECTS_EDIT, walidacja zlecenia) BEZ transakcji — formularz `/orders/formularz` sprawdza wygraną
     * przed „Wyślij”, pokazuje braki przy polach i (przy odmowie, która nie jest błędem danych) zapisuje zlecenie starą
     * ścieżką zamiast kończyć ślepym błędem. Nic nie jest zapisywane.
     */
    if (b.dryRun === true) {
      return c.json({ success: true, data: { dryRun: true, ok: true, mode, offerId: ctx.offer?.id ?? (ctx.ext ? -ctx.ext.id : null) } });
    }

    const result = db.transaction((tx) => {
      assertLeadWinnable(tx, lead.id);
      // G6 (bughunt 2026-11): obiekt przepięty w kartotece do innego kontrahenta po założeniu szansy —
      // zlecenie z płatnikiem A i obiektem B to błąd danych; 409 z nazwą obecnego właściciela.
      if (ctx.object && ctx.contractor) {
        const objNow = tx.select().from(schema.objects).where(eq(schema.objects.id, ctx.object.id)).get();
        if (objNow) assertObjectOwner(tx, objNow, ctx.contractor.id, user);
      }
      const core = createOrderInTransactionSync(input, { user, skipServiceChanges: true });
      if (!core.ok) throw new GateError(core.status === 409 ? 409 : 400, core.error, core.code ? { code: core.code } : {});

      // „Było → będzie” na zleceniu (Faza 2): przy istniejącym obiekcie kartoteka NIE
      // zmienia się teraz — dopiero jawne „Wprowadź do kartoteki” na zleceniu.
      // G1: pusta różnica (sprzedaż jednorazowa) = zlecenie „zmiana” bez migawki; G4: dokończenie
      // szansy „nowy obiekt” po usunięciu zlecenia = znów `nowy_obiekt`.
      tx.update(schema.orders)
        .set({
          kind: core.createdObject || resumeOwn ? "nowy_obiekt" : "zmiana",
          serviceChanges: !core.createdObject && changes && !changes.empty ? JSON.stringify(changes) : null,
        })
        .where(eq(schema.orders.id, core.orderId))
        .run();

      // G5 (bughunt 2026-11): wygrana na kontrahenta z archiwum (nieaktywnego) przywraca go do bieżących.
      let reactivatedContractor = false;
      if (!core.createdContractor) {
        const ct = tx
          .select({ active: schema.contractors.active, name: schema.contractors.name, sp: schema.contractors.salespersonId })
          .from(schema.contractors)
          .where(eq(schema.contractors.id, core.contractorId))
          .get();
        // R7 (ADV2B-10): handlowiec przywraca z archiwum tylko SWOJEGO albo „niczyjego” klienta.
        // Klient innego opiekuna — decyzja biura (wygrana wycofana w całości, transakcja).
        if (ct && !ct.active && ct.sp != null && !canWriteContractorRecord(user, core.contractorId, tx)) {
          throw new GateError(
            409,
            "Klient jest w archiwum i ma innego opiekuna — poproś biuro o przywrócenie klienta (albo przekazanie go Tobie), potem oznacz szansę jako wygraną",
            { code: "CONTRACTOR_ARCHIVED_FOREIGN" }
          );
        }
        if (ct && !ct.active) {
          tx.update(schema.contractors)
            .set({ active: true, updatedAt: sql`(datetime('now'))` })
            .where(eq(schema.contractors.id, core.contractorId))
            .run();
          logActivity(tx, {
            entityType: "contractor",
            entityId: core.contractorId,
            user,
            action: "restored",
            field: "active",
            oldValue: false,
            newValue: true,
            summary: `Kontrahent „${ct.name}” przywrócony z archiwum — wygrana szansy „${lead.title}” (zlecenie ${core.orderNumber})`,
          });
          reactivatedContractor = true;
        }
      }

      // Opiekun nowego klienta / obiektu = handlowiec szansy (decyzja: handlowiec oryginalny).
      if (core.createdContractor && lead.salespersonId != null) {
        tx.update(schema.contractors).set({ salespersonId: lead.salespersonId }).where(eq(schema.contractors.id, core.contractorId)).run();
      }
      if (core.createdObject && lead.salespersonId != null) {
        tx.update(schema.objects).set({ salespersonId: lead.salespersonId }).where(eq(schema.objects.id, core.objectId)).run();
      }
      // Osoby kontaktowe szansy przechodzą do kartoteki klienta (jak w convert) — ale do
      // ISTNIEJĄCEGO klienta/obiektu spoza portfela tylko z prawem zapisu kartoteki (K2-1, R3);
      // inaczej zostają przy szansie (i tak są na zleceniu).
      const contactSet: { contractorId?: number; objectId?: number } = {};
      if (core.createdContractor || canWriteContractorRecord(user, core.contractorId, tx)) contactSet.contractorId = core.contractorId;
      if (core.createdObject || canWriteObjectRecord(user, core.objectId, tx)) contactSet.objectId = core.objectId;
      if (contactSet.contractorId != null || contactSet.objectId != null) {
        tx.update(schema.contacts)
          .set({ ...contactSet, updatedAt: sql`(datetime('now'))` })
          .where(and(eq(schema.contacts.leadId, lead.id), isNull(schema.contacts.contractorId)))
          .run();
      }

      const explicitNoSubscription = values.noSubscription === true && core.createdObject && !(Number(input.monthlyAmount) >= 0.01);
      tx.update(schema.leads)
        .set({
          stage: "wygrany",
          wonAt: lead.wonAt ?? sql`(datetime('now'))`,
          lostAt: null,
          lostReason: null,
          lostNote: null,
          contractorId: core.contractorId,
          objectId: core.objectId,
          // QA W5 (B5): abonament szansy = wygrana łączna kwota ze zlecenia (z GI/OFI) — KPI,
          // lejek i karta widzą kwotę wygranej, a nie szacunek (albo puste pole).
          ...(input.monthlyAmount != null && input.monthlyAmount > 0 ? { estimatedMonthly: input.monthlyAmount } : {}),
          // S-2 (test T3-S): jawne „bez abonamentu” na nowym obiekcie = wygrana abonamentu 0 (KPI „Wygrane”, lejek,
          // analityka handlowców) — szacunek szansy nie może się już liczyć jako wygrany abonament.
          ...(explicitNoSubscription ? { estimatedMonthly: 0 } : {}),
          // R9 (ADV3-7): długość umowy podana dopiero w arkuszu wygranej zostaje też na szansie
          // (pole jest po wygranej zamrożone — bez tego „Edytuj szansę” pokazywało puste).
          ...(lead.contractMonths == null && input.contractLengthMonths != null && input.contractLengthMonths > 0
            ? { contractMonths: input.contractLengthMonths }
            : {}),
          updatedBy: user?.id ?? null,
          updatedAt: sql`(datetime('now'))`,
        })
        .where(eq(schema.leads.id, lead.id))
        .run();
      if (lead.stage !== "wygrany") {
        logActivity(tx, {
          entityType: ENTITY,
          entityId: lead.id,
          user,
          action: "stage_changed",
          field: "stage",
          oldValue: lead.stage,
          newValue: "wygrany",
          summary: `Etap: ${STAGE_LABELS[lead.stage]} → ${STAGE_LABELS.wygrany}`,
        });
      }
      logActivity(tx, {
        entityType: ENTITY,
        entityId: lead.id,
        objectId: core.objectId,
        user,
        action: "won",
        // S2-5 (test S2): „bez abonamentu” zeruje szacunek szansy — poprzedni szacunek zostaje w TYM wpisie
        // (field/oldValue, bez migracji), żeby cofnięcie wygranej (`restoreEstimateAfterUnwin`) mogło go odtworzyć.
        ...(explicitNoSubscription
          ? { field: WON_ESTIMATE_FIELD, oldValue: lead.estimatedMonthly ?? null, newValue: 0 }
          : {}),
        summary:
          `Szansa wygrana: „${lead.title}” → zlecenie ${core.orderNumber}` +
          (ctx.offer ? ` (oferta ${ctx.offer.number})` : ctx.ext ? ` (oferta ${externalOfferLabel(ctx.ext)})` : " (bez oferty)") +
          (core.createdObject ? ", nowy obiekt" : ", istniejący obiekt") +
          (explicitNoSubscription ? ", bez abonamentu" : ""),
      });

      // Wybrana oferta → zaakceptowana (+ szkic WZ jak przy dawnej akceptacji).
      let acceptedOfferId: number | null = null;
      let warehouseDocId: number | null = null;
      if (ctx.offer) {
        const offer = tx.select().from(schema.offers).where(eq(schema.offers.id, ctx.offer.id)).get()!;
        if (offer.status === "draft" || offer.status === "sent") {
          const sections = tx.select().from(schema.offerSections).where(eq(schema.offerSections.offerId, offer.id)).all();
          const items = tx.select().from(schema.offerItems).where(eq(schema.offerItems.offerId, offer.id)).all();
          const r = acceptOfferWithOrderSync(tx, {
            offer,
            sections,
            items,
            orderId: core.orderId,
            orderNumber: core.orderNumber,
            objectId: core.objectId,
            contractorName: offer.clientName || ctx.contractor?.name || lead.prospectName || null,
            user,
            summarySuffix: " — wygrana z karty szansy",
          });
          acceptedOfferId = offer.id;
          warehouseDocId = r.docId;
        }
      }

      // Pozostałe otwarte oferty szansy — zamknięte (odrzucone): szansa wygrana jednym wariantem.
      const chosenLabel = ctx.offer ? `ofertę ${ctx.offer.number}` : ctx.ext ? `ofertę ${externalOfferLabel(ctx.ext)}` : "wygraną bez oferty";
      if (ctx.ext) acceptExternalOffer(tx, lead.id, ctx.ext, user, ` — wygrana z karty szansy (zlecenie ${core.orderNumber})`);
      const closedOfferIds = closeOtherOffers(tx, lead.id, acceptedOfferId, chosenLabel, user);
      const closedExternalOfferIds = closeOtherExternalOffers(tx, lead.id, ctx.ext?.id ?? null, chosenLabel, user);
      // R9 (ADV3-4): wygrana zamyka oczekującą prośbę o projekt i jej zadanie techniczne (jak przegrana/kosz).
      const closedEvents = closeLeadProjectRequests(tx, lead.id, user, "Szansa wygrana — prośba o projekt zamknięta").eventIds;
      touchLead(tx, lead.id);
      return {
        closedEvents,
        orderId: core.orderId,
        orderNumber: core.orderNumber,
        contractorId: core.contractorId,
        objectId: core.objectId,
        createdContractor: core.createdContractor,
        createdObject: core.createdObject,
        acceptedOfferId,
        acceptedExternalOfferId: ctx.ext?.id ?? null,
        closedOfferIds,
        closedExternalOfferIds,
        warehouseDocId,
        reactivatedContractor,
        // S-1 (test T3-S): ostrzeżenia z zakładania zlecenia (np. GI obok innych usług bez kwoty „w tym GI”) — arkusz je pokazuje.
        warnings: core.warnings,
      };
    });

    const { closedEvents: winClosedEvents, ...winResult } = result;
    // Powiadomienie o nowym zleceniu „z szansy” (src/services/order-notify.ts) — po COMMIT, asynchronicznie.
    scheduleOrderNotification(result.orderId, { origin: "lead" });
    if (winClosedEvents.length) {
      publishCalendarChange({ department: "technical", kind: "updated", eventIds: winClosedEvents, actorUserId: user?.id ?? null });
    }
    return c.json({ success: true, data: { lead: loadLead(db, lead.id), mode, changes, ...winResult } }, 201);
  } catch (error) {
    // `acceptOfferWithOrderSync` rzuca ApiError z src/routes/offers.ts (inna klasa).
    if (!(error instanceof ApiError) && error instanceof Error && typeof (error as { status?: unknown }).status === "number") {
      const st = (error as unknown as { status: number }).status;
      if (st === 400 || st === 404 || st === 409) return c.json({ success: false, error: error.message }, st);
    }
    return handleError(c, error, "wygranej szansy");
  }
});

// ---------------------------------------------------------------------------
// FAZA 2 (R2): automaty z kartoteki — kontakt i braki obiektu z karty szansy
// ---------------------------------------------------------------------------

/** „Jan Kowalski” → imię + nazwisko; jedno słowo = imię (kontakt wymaga imienia ALBO nazwiska). */
function splitPersonName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}

/**
 * POST /leads/:id/contact-from-contractor — „osoba z kartoteki klienta” (tekstowe
 * `contractors.contact_person` + telefon/e-mail) zapisana jako kontakt szansy i klienta
 * jednym wywołaniem (bramka „kontakt”, plan: „Kartoteka spełnia bramki”, pkt 2).
 * Idempotentna: ta sama osoba już jest kontaktem klienta/szansy → 200 z istniejącym.
 */
app.post("/:id{[0-9]+}/contact-from-contractor", async (c) => {
  try {
    const user = getUser(c);
    const id = idParam(c);
    const lead = leadRow(id, user);
    if (lead.contractorId == null) {
      throw new ApiError(400, "Szansa nie ma klienta z kartoteki — dodaj osobę kontaktową ręcznie");
    }
    const ctr = db.select().from(schema.contractors).where(eq(schema.contractors.id, lead.contractorId)).get();
    const person = ctr?.contactPerson?.trim();
    if (!ctr || !person) throw new ApiError(400, "W kartotece klienta nie ma osoby kontaktowej — dodaj ją ręcznie");
    const { firstName, lastName } = splitPersonName(person);
    // K2-1/D-2 (R3): do kartoteki ISTNIEJĄCEGO klienta dopisuje tylko opiekun albo biuro.
    // Klient spoza portfela (wskazany po NIP-ie, także „niczyj”) — osoba trafia tylko do szansy.
    const toRecord = canWriteContractorRecord(user, ctr.id);
    const existing = db
      .select()
      .from(schema.contacts)
      .where(
        and(
          toRecord ? or(eq(schema.contacts.contractorId, ctr.id), eq(schema.contacts.leadId, id)) : eq(schema.contacts.leadId, id),
          eq(schema.contacts.firstName, firstName),
          eq(schema.contacts.lastName, lastName),
          eq(schema.contacts.active, true)
        )
      )
      .get();
    const savedOn = toRecord ? "contractor" : "lead";
    if (existing) {
      return c.json({ success: true, data: { contact: contactJson(existing, { contractorName: ctr.name }), lead: loadLead(db, id), savedOn } });
    }
    const hasPrimary = !!db
      .select({ id: schema.contacts.id })
      .from(schema.contacts)
      .where(and(toRecord ? eq(schema.contacts.contractorId, ctr.id) : eq(schema.contacts.leadId, id), eq(schema.contacts.isPrimary, true)))
      .get();
    const row = db.transaction((tx) => {
      const r = tx
        .insert(schema.contacts)
        .values({
          contractorId: toRecord ? ctr.id : null,
          leadId: id,
          objectId: toRecord && lead.objectId != null && canWriteObjectRecord(user, lead.objectId) ? lead.objectId : null,
          firstName,
          lastName,
          phone: ctr.phone?.trim() || null,
          email: ctr.email?.trim() || null,
          role: "Osoba kontaktowa (z kartoteki)",
          isPrimary: !hasPrimary,
          createdBy: user?.id ?? null,
        })
        .returning()
        .get();
      logActivity(tx, {
        entityType: ENTITY,
        entityId: id,
        user,
        action: "updated",
        summary: `Osoba kontaktowa z kartoteki klienta: ${person}`,
      });
      touchLead(tx, id);
      return r;
    });
    return c.json({ success: true, data: { contact: contactJson(row, { contractorName: ctr.name }), lead: loadLead(db, id), savedOn } }, 201);
  } catch (error) {
    return handleError(c, error, "zapisu osoby kontaktowej z kartoteki");
  }
});

/**
 * PATCH /leads/:id/object — uzupełnienie BRAKUJĄCYCH danych obiektu z kartoteki z karty
 * szansy (rodzaj, adres, miasto, pinezka). Handlowiec nie ma klucza `objects`, a bramka
 * „wizja” czyta te pola z obiektu — wpisuje je raz i zostają w kartotece. Zajętego pola
 * nie nadpisuje (409 — poprawki w kartotece obiektu), wpis w historii obiektu.
 */
app.patch("/:id{[0-9]+}/object", async (c) => {
  try {
    const user = getUser(c);
    const id = idParam(c);
    const lead = leadRow(id, user);
    if (lead.objectId == null) throw new ApiError(400, "Szansa nie wskazuje obiektu z kartoteki");
    const obj = db.select().from(schema.objects).where(eq(schema.objects.id, lead.objectId)).get();
    if (!obj) throw new ApiError(404, "Obiekt nie istnieje");
    const b = await body(c);
    const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
    // D-1 (R3): pinezka jak w kartotece — tylko link Google Maps, współrzędne w zakresie.
    const vKind = has("objectKind") ? optText(b.objectKind, "objectKind", 100) : null;
    const vCity = has("city") ? optText(b.city, "city", 120) : null;
    // QA W3 (B5): adres bez członu równego miastu (miasto z body, obiektu albo szansy).
    const vAddress = has("address")
      ? stripTrailingCity(cleanAddressLine(optText(b.address, "address", 300)), vCity ?? obj.city ?? lead.city)
      : null;
    const vMaps = has("mapsUrl") ? optMapsUrl(b.mapsUrl, "Pinezka (link Google Maps)") : null;
    const lat = has("lat") ? optCoord(b.lat, "lat", 90) : null;
    const lng = has("lng") ? optCoord(b.lng, "lng", 180) : null;
    if ((lat == null) !== (lng == null)) throw new ApiError(400, "Podaj obie współrzędne pinezki (lat i lng)");
    // QA W3 (B5): sam link ze współrzędnymi też daje lat/lng (minimapa i dystanse ich potrzebują) —
    // tylko jako uzupełnienie pustych pól, nigdy jako konflikt z kartoteką.
    const derived = lat == null && vMaps ? pinCoords(vMaps, null, null) : null;

    // K2-1 (R3): obiekt spoza portfela (nie jestem opiekunem, nie biuro) — kartoteka bez
    // zmian, brakujące dane zapisują się NA SZANSIE (bramka „wizja” czyta oba miejsca).
    if (!canWriteObjectRecord(user, obj.id)) {
      const lset: Record<string, unknown> = {};
      if (vKind) lset.objectKind = vKind;
      if (vAddress) lset.address = vAddress;
      if (vCity) lset.city = vCity;
      if (vMaps) lset.mapsUrl = vMaps;
      if (lat != null) {
        lset.lat = lat;
        lset.lng = lng;
      } else if (derived) {
        lset.lat = derived.lat;
        lset.lng = derived.lng;
      }
      if (Object.keys(lset).length === 0) throw new ApiError(400, "Nic do uzupełnienia — podaj rodzaj, adres, miasto albo pinezkę");
      db.transaction((tx) => {
        tx.update(schema.leads)
          .set({ ...lset, updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
          .where(eq(schema.leads.id, id))
          .run();
        logActivity(tx, {
          entityType: ENTITY,
          entityId: id,
          user,
          action: "updated",
          summary: "Dane obiektu zapisane na szansie (obiekt prowadzi inny opiekun — kartoteka bez zmian)",
        });
        touchLead(tx, id);
      });
      return c.json({ success: true, data: { object: objectSummary(obj.id), lead: loadLead(db, id), savedOn: "lead" } });
    }

    const set: Record<string, unknown> = {};
    const taken: string[] = [];
    const fill = (key: string, col: keyof typeof obj, value: unknown, label: string) => {
      if (value === null || value === undefined || value === "") return;
      const cur = obj[col];
      if (cur !== null && cur !== undefined && cur !== "") {
        if (cur !== value) taken.push(label);
        return;
      }
      set[col as string] = value;
    };
    if (has("objectKind")) fill("objectKind", "objectKind", vKind, "rodzaj obiektu");
    if (has("address")) fill("address", "address", vAddress, "adres");
    if (has("city")) fill("city", "city", vCity, "miasto");
    if (has("mapsUrl")) fill("mapsUrl", "mapsUrl", vMaps, "pinezka");
    if (lat != null) {
      fill("lat", "latitude", lat, "pinezka");
      fill("lng", "longitude", lng, "pinezka");
    } else if (derived && obj.latitude == null && obj.longitude == null && !taken.includes("pinezka")) {
      set.latitude = derived.lat;
      set.longitude = derived.lng;
    }
    if (taken.length) {
      throw new ApiError(409, `Obiekt ma już w kartotece: ${[...new Set(taken)].join(", ")} — popraw w kartotece obiektu`);
    }
    if (Object.keys(set).length === 0) throw new ApiError(400, "Nic do uzupełnienia — podaj rodzaj, adres, miasto albo pinezkę");
    db.transaction((tx) => {
      tx.update(schema.objects)
        .set({ ...set, updatedAt: new Date().toISOString() })
        .where(eq(schema.objects.id, obj.id))
        .run();
      tx.insert(schema.objectHistory)
        .values({
          objectId: obj.id,
          action: "updated",
          description: `Uzupełniono z karty szansy „${lead.title}”`,
          oldValue: JSON.stringify(Object.fromEntries(Object.keys(set).map((k) => [k, null]))),
          newValue: JSON.stringify(set),
          changedBy: user?.email ?? null,
        })
        .run();
      touchLead(tx, id);
    });
    return c.json({ success: true, data: { object: objectSummary(obj.id), lead: loadLead(db, id), savedOn: "object" } });
  } catch (error) {
    return handleError(c, error, "uzupełnienia obiektu");
  }
});

// ---------------------------------------------------------------------------
// PATCH /leads/owners — opiekun kontrahenta / obiektu (admin, `handlowy/wszystkie`)
// ---------------------------------------------------------------------------

function spLabel(dbx: DbOrTx, id: number | null): string {
  if (id == null) return "brak";
  const r = dbx.select({ f: schema.salespeople.firstName, l: schema.salespeople.lastName }).from(schema.salespeople).where(eq(schema.salespeople.id, id)).get();
  return r ? `${r.f ?? ""} ${r.l ?? ""}`.trim() || `#${id}` : `#${id}`;
}

app.patch("/owners", async (c) => {
  try {
    const user = getUser(c);
    if (!user || !(isAdmin(user) || canView(user, SALES_ALL_KEY))) {
      throw new ApiError(403, "Opiekuna klienta przypisuje administrator albo kierownik handlowy");
    }
    const b = await body(c);
    const contractorId = optInt(b.contractorId, "contractorId");
    const objectId = optInt(b.objectId, "objectId");
    if (contractorId == null && objectId == null) throw new ApiError(400, "Podaj contractorId albo objectId");
    if (!Object.prototype.hasOwnProperty.call(b, "salespersonId")) throw new ApiError(400, "Podaj salespersonId (albo null)");
    const salespersonId = optInt(b.salespersonId, "salespersonId");
    if (salespersonId != null) {
      const sp = db.select({ id: schema.salespeople.id }).from(schema.salespeople).where(eq(schema.salespeople.id, salespersonId)).get();
      if (!sp) throw new ApiError(400, `Handlowiec #${salespersonId} nie istnieje`);
    }
    if (contractorId != null) {
      const row = db.select({ id: schema.contractors.id, sp: schema.contractors.salespersonId }).from(schema.contractors).where(eq(schema.contractors.id, contractorId)).get();
      if (!row) throw new ApiError(404, "Kontrahent nie istnieje");
    }
    if (objectId != null) {
      const row = db.select({ id: schema.objects.id }).from(schema.objects).where(eq(schema.objects.id, objectId)).get();
      if (!row) throw new ApiError(404, "Obiekt nie istnieje");
    }
    db.transaction((tx) => {
      if (contractorId != null) {
        const before = tx.select({ sp: schema.contractors.salespersonId }).from(schema.contractors).where(eq(schema.contractors.id, contractorId)).get();
        tx.update(schema.contractors)
          .set({ salespersonId, updatedAt: new Date().toISOString() })
          .where(eq(schema.contractors.id, contractorId))
          .run();
        // D8 (przegląd Faz 0–1, R3): zmiana opiekuna klienta zostawia ślad w dzienniku.
        if ((before?.sp ?? null) !== salespersonId) {
          logActivity(tx, {
            entityType: "contractor",
            entityId: contractorId,
            user,
            action: "updated",
            field: "salesperson_id",
            oldValue: before?.sp != null ? String(before.sp) : null,
            newValue: salespersonId != null ? String(salespersonId) : null,
            summary: `Zmiana opiekuna (handlowca) klienta: ${spLabel(tx, before?.sp ?? null)} → ${spLabel(tx, salespersonId)}`,
          });
        }
      }
      if (objectId != null) {
        const before = tx.select({ sp: schema.objects.salespersonId }).from(schema.objects).where(eq(schema.objects.id, objectId)).get();
        tx.update(schema.objects)
          .set({ salespersonId, updatedAt: new Date().toISOString() })
          .where(eq(schema.objects.id, objectId))
          .run();
        tx.insert(schema.objectHistory)
          .values({
            objectId,
            action: "updated",
            description: "Zmiana opiekuna (handlowca) obiektu",
            oldValue: JSON.stringify({ salespersonId: before?.sp ?? null }),
            newValue: JSON.stringify({ salespersonId }),
            changedBy: user?.email ?? null,
          })
          .run();
      }
    });
    return c.json({
      success: true,
      data: {
        ...(contractorId != null ? { contractorId } : {}),
        ...(objectId != null ? { objectId } : {}),
        salespersonId,
      },
    });
  } catch (error) {
    return handleError(c, error, "przypisania opiekuna");
  }
});

// ---------------------------------------------------------------------------
// GET /leads/by-object/:id, /leads/by-contractor/:id — historia na kartach kartoteki
// ---------------------------------------------------------------------------

function salesHistory(user: User, where: { objectId?: number; contractorId?: number }) {
  const scope = salesScope(user);
  const own = leadVisibleSql(scope);
  const leadCond =
    where.objectId != null ? eq(schema.leads.objectId, where.objectId) : eq(schema.leads.contractorId, where.contractorId!);
  const leads = db
    .select({
      id: schema.leads.id,
      title: schema.leads.title,
      stage: schema.leads.stage,
      estimatedMonthly: schema.leads.estimatedMonthly,
      wonAt: schema.leads.wonAt,
      lostAt: schema.leads.lostAt,
      orderId: schema.leads.orderId,
      createdAt: schema.leads.createdAt,
      spFirst: schema.salespeople.firstName,
      spLast: schema.salespeople.lastName,
    })
    .from(schema.leads)
    .leftJoin(schema.salespeople, eq(schema.salespeople.id, schema.leads.salespersonId))
    .where(and(leadCond, isNull(schema.leads.deletedAt), own))
    .orderBy(desc(schema.leads.createdAt), desc(schema.leads.id))
    .limit(200)
    .all()
    .map(({ spFirst, spLast, ...r }) => ({ ...r, salespersonName: spName(spFirst, spLast) }));

  const offerCond =
    where.objectId != null
      ? or(
          eq(schema.offers.objectId, where.objectId),
          sql`${schema.offers.leadId} IN (SELECT id FROM leads WHERE object_id = ${where.objectId})`
        )
      : or(
          eq(schema.offers.contractorId, where.contractorId!),
          sql`${schema.offers.leadId} IN (SELECT id FROM leads WHERE contractor_id = ${where.contractorId!})`
        );
  const offerRowsRaw = db
    .select()
    .from(schema.offers)
    .where(and(offerCond, restrictOffers(user) ? offerVisibleSql(scope) : undefined))
    .orderBy(desc(schema.offers.date), desc(schema.offers.id))
    .limit(200)
    .all();
  const today = zonedNow().slice(0, 10);
  const { values: cfg } = getCompanyConfig();
  const ids = offerRowsRaw.map((r) => r.id);
  const secs = ids.length ? db.select().from(schema.offerSections).where(inArray(schema.offerSections.offerId, ids)).all() : [];
  const its = ids.length ? db.select().from(schema.offerItems).where(inArray(schema.offerItems.offerId, ids)).all() : [];
  const spById = new Map(
    db
      .select({ id: schema.salespeople.id, f: schema.salespeople.firstName, l: schema.salespeople.lastName })
      .from(schema.salespeople)
      .all()
      .map((s) => [s.id, spName(s.f, s.l)])
  );
  const offers = offerRowsRaw.map((r) => {
    const t = computeOffer(
      r,
      secs.filter((s) => s.offerId === r.id),
      its.filter((i) => i.offerId === r.id),
      cfg.minMarginPct
    );
    return {
      id: r.id,
      number: r.number,
      status: offerEffectiveStatus(r, today),
      date: r.date,
      leadId: r.leadId,
      monthlyNet: t.monthlyPriceNet,
      oneTimeNet: t.oneTimePayable,
      salespersonName: r.salespersonId != null ? (spById.get(r.salespersonId) ?? null) : null,
    };
  });

  const orderWhere =
    where.objectId != null ? eq(schema.orders.objectId, where.objectId) : eq(schema.orders.payerContractorId, where.contractorId!);
  const orderScope = scope.all
    ? undefined
    : sql`(${schema.orders.salespersonId} = ${scope.salespersonId ?? -1}
        OR ${schema.orders.leadId} IN (SELECT leads.id FROM leads WHERE ${own}))`;
  const orders = db
    .select({
      id: schema.orders.id,
      orderNumber: schema.orders.orderNumber,
      status: schema.orders.status,
      createdAt: schema.orders.createdAt,
      leadId: schema.orders.leadId,
      monthlyAmount: schema.orders.monthlyAmount,
      objectName: schema.orders.objectName,
    })
    .from(schema.orders)
    .where(and(orderWhere, orderScope))
    .orderBy(desc(schema.orders.createdAt), desc(schema.orders.id))
    .limit(200)
    .all();
  return { leads, offers, orders };
}

app.get("/by-object/:objectId{[0-9]+}", async (c) => {
  try {
    const user = getUser(c);
    return c.json({ success: true, data: salesHistory(user, { objectId: idParam(c, "objectId") }) });
  } catch (error) {
    return handleError(c, error, "historii obiektu");
  }
});

app.get("/by-contractor/:contractorId{[0-9]+}", async (c) => {
  try {
    const user = getUser(c);
    return c.json({ success: true, data: salesHistory(user, { contractorId: idParam(c, "contractorId") }) });
  } catch (error) {
    return handleError(c, error, "historii kontrahenta");
  }
});

// ---------------------------------------------------------------------------
// DELETE /leads/:id (soft) + POST /leads/:id/restore
// ---------------------------------------------------------------------------

app.delete("/:id{[0-9]+}", async (c) => {
  try {
    const user = getUser(c);
    const id = idParam(c);
    const lead = leadRow(id, user);
    // G12 (bughunt 2026-11): wygrana ze zleceniem / zapisaną zmianą warunków nie idzie do kosza —
    // inaczej znika z KPI „Wygrane”, a zlecenie dalej wskazuje szansę z kosza.
    if (lead.orderId != null || lead.wonChanges != null) {
      throw new GateError(
        409,
        lead.orderId != null
          ? "Szansy ze zleceniem nie można usunąć — najpierw usuń zlecenie"
          : "Wygranej szansy z zapisaną zmianą warunków nie można usunąć",
        { code: "LEAD_HAS_ORDER" }
      );
    }
    const closed = db.transaction((tx) => {
      tx.update(schema.leads)
        .set({ deletedAt: sql`(datetime('now'))`, updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
        .where(eq(schema.leads.id, id))
        .run();
      logActivity(tx, {
        entityType: ENTITY,
        entityId: id,
        user,
        action: "deleted",
        summary: `Usunięto szansę „${lead.title}”`,
      });
      // D3-2 (R4): szansa w koszu nie zostawia technikowi zadania „zrób projekt”.
      return closeLeadProjectRequests(tx, id, user, "Szansa usunięta — prośba o projekt zamknięta");
    });
    if (closed.eventIds.length) {
      publishCalendarChange({ department: "technical", kind: "updated", eventIds: closed.eventIds, actorUserId: user?.id ?? null });
    }
    return c.json({ success: true, data: null });
  } catch (error) {
    return handleError(c, error, "usuwania szansy");
  }
});

app.post("/:id{[0-9]+}/restore", async (c) => {
  try {
    const user = getUser(c);
    const id = idParam(c);
    const lead = leadRow(id, user, true);
    if (!lead.deletedAt) throw new ApiError(409, "Szansa nie jest usunięta");
    db.transaction((tx) => {
      tx.update(schema.leads)
        .set({ deletedAt: null, updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
        .where(eq(schema.leads.id, id))
        .run();
      logActivity(tx, {
        entityType: ENTITY,
        entityId: id,
        user,
        action: "restored",
        summary: `Przywrócono szansę „${lead.title}”`,
      });
    });
    return c.json({ success: true, data: loadLead(db, id) });
  } catch (error) {
    return handleError(c, error, "przywracania szansy");
  }
});

// ---------------------------------------------------------------------------
// JSON osoby kontaktowej — współdzielony z /contacts (jeden kształt, jedno miejsce)
// ---------------------------------------------------------------------------

export interface ContactJson {
  id: number;
  contractorId: number | null;
  leadId: number | null;
  objectId: number | null;
  firstName: string;
  lastName: string;
  role: string | null;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
  notes: string | null;
  active: boolean;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  contractorName: string | null;
  leadTitle: string | null;
  objectName: string | null;
  fullName: string;
}

export function contactJson(
  row: typeof schema.contacts.$inferSelect,
  extra: { contractorName?: string | null; leadTitle?: string | null; objectName?: string | null } = {}
): ContactJson {
  return {
    id: row.id,
    contractorId: row.contractorId,
    leadId: row.leadId,
    objectId: row.objectId,
    firstName: row.firstName,
    lastName: row.lastName,
    role: row.role,
    phone: row.phone,
    email: row.email,
    isPrimary: row.isPrimary,
    notes: row.notes,
    active: row.active,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    contractorName: extra.contractorName ?? null,
    leadTitle: extra.leadTitle ?? null,
    objectName: extra.objectName ?? null,
    // Składane na backendzie, bo lista i pickery pokazują jedną etykietę,
    // a kolejność „Nazwisko Imię” bywa różna w różnych widokach.
    fullName: `${row.firstName} ${row.lastName}`.trim(),
  };
}

/** Re-eksport dla testów i routera kontaktów. */
export type { DbOrTx };

export default app;
