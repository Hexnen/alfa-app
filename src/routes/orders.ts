import { Hono } from "hono";
import { db, schema } from "../db/index.js";
import { eq, and, like, or, sql, asc, desc, inArray } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { OrderInput, ApiResponse, ObjectServiceInput } from "../types/index.js";
import {
  createOrderFromInput,
  ORDER_STATUSES,
  parseOrderInput,
  parseOrderPatch,
  parseOrderStatus,
} from "../services/orders.js";
import { isValidationError, parseNumber } from "../lib/validate.js";
import { buildOrderConfirmationMail, buildOrderInternalMail } from "../lib/order-mail.js";
import { resolveBaseUrl } from "../lib/app-url.js";
import {
  getMailConfig,
  isEmail,
  isMailSendingReady,
  normalizeAddresses,
  parseAddressList,
} from "../lib/mail-config.js";
import { sendMail } from "../services/mail-sender.js";
import {
  lastOrderNotify,
  orderNotifyState,
  retryOrderNotification,
  scheduleOrderNotification,
} from "../services/order-notify.js";
import { logActivity } from "../lib/activity-log.js";
import { getUser } from "../middleware/auth.js";
import { readObjectServices, todayIso, withContractedServiceFlags } from "../lib/object-services.js";
import { normalizeServiceKey, SERVICE_BY_KEY, type ServiceKey } from "../lib/service-registry.js";
import { canSeeLead } from "../lib/sales-scope.js";
import { canEdit, isAdmin } from "../lib/auth/permissions.js";
import {
  abonamentChangedIn,
  applyServiceChangesToObject,
  computeServiceChanges,
  objectServiceState,
  rebaseServiceChanges,
  sameServiceState,
  plDate,
  serviceStateDiffLabels,
} from "../lib/lead-readiness.js";
import { createHash } from "node:crypto";
import { amountError, contractEndDate, firstError, MAX_MONTHLY_NET, termDateError } from "../lib/term-limits.js";
import type { ServiceChanges, ServiceState } from "../lib/lead-readiness.js";

const app = new Hono();

/*
 * `resolveBaseUrl` (absolutny adres aplikacji dla logo i linków w mailu) mieszka
 * w src/lib/app-url.ts — tylko dla tras za logowaniem (podgląd i ręczna wysyłka). Powiadomienia
 * biorą adres wyłącznie z konfiguracji (`appBaseUrl`, M1 w docs/TEST-2026-11-30-POCZTA.md).
 */

/** Body żądania → 400 z komunikatem, gdy JSON jest niepoprawny albo nie jest obiektem. */
async function readJson(c: { req: { json(): Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

/**
 * Sortowanie listy zleceń. `status` układamy CASE-em, bo alfabetyczne sortowanie
 * wartości z bazy ("cancelled", "completed"…) nie ma dla użytkownika sensu — status
 * ma naturalną kolejność obsługi (nowe → w trakcie → zakończone → anulowane).
 *
 * Płatnik i obiekt sortują się po tym, co lista POKAZUJE: aktualna nazwa z kartoteki,
 * a gdy zlecenie nie jest z nią powiązane — migawka wpisana przy przyjęciu zlecenia.
 *
 * Nie ma klucza po kolumnie „Techniczne": to zbiór znaczników (kamery, megafony),
 * a nie jedna wartość — nagłówek zostaje nieklikalny (jak „Usługi" na liście obiektów).
 */
const SORT_COLUMNS = {
  number: sql`lower(${schema.orders.orderNumber})`,
  status: sql`case ${schema.orders.status} when 'new' then 0 when 'in_progress' then 1 when 'completed' then 2 when 'cancelled' then 3 else 4 end`,
  requester: sql`lower(${schema.orders.requesterName})`,
  object: sql`lower(coalesce(${schema.objects.name}, ${schema.orders.objectName}, ''))`,
  payer: sql`lower(coalesce(${schema.contractors.name}, ${schema.orders.payerName}, ''))`,
  // Handlowiec prowadzący — „Nazwisko Imię”, jak w kartotece osób. Zlecenia bez
  // opiekuna mają pusty klucz, więc lądują na jednym końcu listy w obu kierunkach.
  salesperson: sql`lower(coalesce(${schema.salespeople.lastName} || ' ' || ${schema.salespeople.firstName}, ''))`,
  created: sql`${schema.orders.createdAt}`,
} as const;

export type OrderSortKey = keyof typeof SORT_COLUMNS;

function isSortKey(v: string): v is OrderSortKey {
  return Object.prototype.hasOwnProperty.call(SORT_COLUMNS, v);
}

/** Data „YYYY-MM-DD" z query stringa; cokolwiek innego → undefined (filtr się nie nakłada). */
function dateParam(raw: string | undefined): string | undefined {
  if (raw === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return undefined;
  return raw.trim();
}

// Get all orders with optional search (with joined contractor and object data)
/**
 * Formularz publiczny 2026-11-30 (docs/FORMULARZ-PUBLICZNY-2026-11-30.md): które zlecenia przyszły ze strony
 * jako zgłoszenie klienta — wpis `field = 'public_intake'` w dzienniku (src/routes/public.ts), wartość
 * „firma” / „osoba”. Bez migracji; jedno zapytanie na stronę listy.
 */
function publicIntakeKinds(ids: number[]): Map<number, "firma" | "osoba"> {
  const out = new Map<number, "firma" | "osoba">();
  if (ids.length === 0) return out;
  const rows = db
    .select({ id: schema.activityLog.entityId, v: schema.activityLog.newValue })
    .from(schema.activityLog)
    .where(
      and(
        eq(schema.activityLog.entityType, "order"),
        eq(schema.activityLog.field, "public_intake"),
        inArray(schema.activityLog.entityId, ids)
      )
    )
    .all();
  for (const r of rows) out.set(r.id, r.v === "osoba" ? "osoba" : "firma");
  return out;
}

app.get("/", async (c) => {
  const search = c.req.query("search");
  const statusRaw = c.req.query("status");
  // "none" = zlecenia bez płatnika z kartoteki (klient spoza bazy kontrahentów).
  const payerParam = c.req.query("payerContractorId");
  // "1" = tylko montaże kamer, "0" = tylko pozostałe; brak parametru = wszystkie.
  const camera = c.req.query("camera");
  // Lejek handlowy: „none" = zlecenia bez opiekuna, liczba = konkretny handlowiec.
  const salespersonParam = c.req.query("salespersonId");
  // Zlecenia z konkretnej szansy (karta szansy linkuje tu wprost).
  const leadParam = c.req.query("leadId");
  // Zakres daty przyjęcia zlecenia (kolumna „Data" na liście).
  const createdFrom = dateParam(c.req.query("createdFrom"));
  const createdTo = dateParam(c.req.query("createdTo"));
  const sortRaw = c.req.query("sort") || "created";
  const sort: OrderSortKey = isSortKey(sortRaw) ? sortRaw : "created";
  // Domyślnie najnowsze zlecenia na górze — lista dokumentów wpływających.
  const dir = c.req.query("dir") === "asc" ? "asc" : "desc";
  const page = Math.max(1, parseInt(c.req.query("page") || "1") || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(c.req.query("pageSize") || "20") || 20));
  const offset = (page - 1) * pageSize;

  // Warunki zbieramy do tablicy i składamy jednym `and(...)`: drugie `.where()`
  // w drizzle NADPISUJE pierwsze, więc `search+status` filtrowało tylko po statusie.
  // Warunki BEZ statusu trzymamy osobno — z nich liczymy kafelki „Nowe / W trakcie /
  // Zakończone", żeby pokazywały rozkład przy bieżących filtrach, a nie w całej bazie
  // (wzorzec liczników zakładek z listy obiektów).
  const baseConditions: SQL[] = [];
  if (search) {
    baseConditions.push(
      or(
        like(schema.orders.orderNumber, `%${search}%`),
        like(schema.orders.requesterName, `%${search}%`),
        // Migawka z formularza ORAZ aktualna nazwa z kartoteki — lista pokazuje tę
        // drugą, więc szukanie po niej musi działać (zlecenie powiązane z kontrahentem
        // wyświetlało „ASILI”, a szukajka znajdowała je tylko po „Płatnik Beta”).
        like(schema.orders.payerName, `%${search}%`),
        like(schema.orders.objectName, `%${search}%`),
        like(schema.contractors.name, `%${search}%`),
        like(schema.objects.name, `%${search}%`)
      )!
    );
  }
  if (payerParam === "none") {
    baseConditions.push(sql`${schema.orders.payerContractorId} is null`);
  } else if (payerParam) {
    const pid = parseInt(payerParam);
    if (Number.isInteger(pid)) baseConditions.push(eq(schema.orders.payerContractorId, pid));
  }
  if (camera === "1") {
    baseConditions.push(sql`${schema.orders.isCameraInstallation} = 1`);
  } else if (camera === "0") {
    baseConditions.push(sql`coalesce(${schema.orders.isCameraInstallation}, 0) = 0`);
  }
  if (salespersonParam === "none") {
    baseConditions.push(sql`${schema.orders.salespersonId} is null`);
  } else if (salespersonParam) {
    const sid = parseInt(salespersonParam);
    if (Number.isInteger(sid)) baseConditions.push(eq(schema.orders.salespersonId, sid));
  }
  if (leadParam) {
    const lid = parseInt(leadParam);
    if (Number.isInteger(lid)) baseConditions.push(eq(schema.orders.leadId, lid));
  }
  // `created_at` bywa zapisany dwojako: `datetime('now')` z domyślnej wartości kolumny
  // („YYYY-MM-DD HH:MM:SS") i `toISOString()` z aplikacji („YYYY-MM-DDTHH:MM:SS.sssZ").
  // Pierwsze 10 znaków to w obu przypadkach ta sama data, więc porównujemy je wprost,
  // zamiast liczyć na to, że `date()` przełknie każdy z formatów.
  if (createdFrom !== undefined) {
    baseConditions.push(sql`substr(${schema.orders.createdAt}, 1, 10) >= ${createdFrom}`);
  }
  if (createdTo !== undefined) {
    baseConditions.push(sql`substr(${schema.orders.createdAt}, 1, 10) <= ${createdTo}`);
  }
  const baseClause = baseConditions.length > 0 ? and(...baseConditions) : undefined;

  const conditions: SQL[] = [...baseConditions];
  // Nieznany status nie nakłada filtru (jak nieznany klucz sortowania w /objects).
  if (statusRaw && (ORDER_STATUSES as readonly string[]).includes(statusRaw)) {
    conditions.push(eq(schema.orders.status, statusRaw as (typeof ORDER_STATUSES)[number]));
  }
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const column = SORT_COLUMNS[sort];
  const direction = dir === "desc" ? desc : asc;
  // Tie-break po numerze zlecenia (jest unikalny), żeby kolejność była powtarzalna
  // między stronami paginacji — przy sortowaniu po dacie kilka zleceń z tego samego
  // dnia potrafi inaczej ułożyć się na każdej stronie.
  const numberTieBreak = asc(sql`lower(${schema.orders.orderNumber})`);
  const orderBy = [direction(column), numberTieBreak];

  const results = await db
    .select({
      order: schema.orders,
      contractor: schema.contractors,
      object: schema.objects,
      // Nazwy z lejka rozwiązuje backend: kartoteka handlowców i szanse stoją za
      // osobnymi uprawnieniami, więc front nie ma jak dołożyć ich sam.
      salespersonFirstName: schema.salespeople.firstName,
      salespersonLastName: schema.salespeople.lastName,
      leadTitle: schema.leads.title,
    })
    .from(schema.orders)
    .leftJoin(schema.contractors, eq(schema.orders.payerContractorId, schema.contractors.id))
    .leftJoin(schema.objects, eq(schema.orders.objectId, schema.objects.id))
    .leftJoin(schema.salespeople, eq(schema.orders.salespersonId, schema.salespeople.id))
    .leftJoin(schema.leads, eq(schema.orders.leadId, schema.leads.id))
    .where(whereClause)
    .orderBy(...orderBy)
    .limit(pageSize)
    .offset(offset);

  // `total` z TYM SAMYM where I TYMI SAMYMI złączeniami — inaczej paginacja po filtrze
  // pokazuje złą liczbę stron, a szukajka sięgająca kartoteki wywraca się na nieznanej
  // kolumnie. Złączenia są 1:1 (klucze główne), więc nie zmieniają liczby wierszy.
  const countResult = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.orders)
    .leftJoin(schema.contractors, eq(schema.orders.payerContractorId, schema.contractors.id))
    .leftJoin(schema.objects, eq(schema.orders.objectId, schema.objects.id))
    .where(whereClause);
  const total = countResult[0].count;

  // Rozkład statusów przy WSZYSTKICH filtrach poza samym statusem — kafelki nad listą
  // liczyły dotąd wyłącznie wczytaną stronę (10 pozycji), więc „Nowe: 3" znaczyło
  // „3 na tej stronie", a nie „3 w całym wyniku".
  const statusRows = await db
    .select({
      total: sql<number>`count(*)`,
      new: sql<number>`sum(case when ${schema.orders.status} = 'new' then 1 else 0 end)`,
      inProgress: sql<number>`sum(case when ${schema.orders.status} = 'in_progress' then 1 else 0 end)`,
      completed: sql<number>`sum(case when ${schema.orders.status} = 'completed' then 1 else 0 end)`,
      cancelled: sql<number>`sum(case when ${schema.orders.status} = 'cancelled' then 1 else 0 end)`,
    })
    .from(schema.orders)
    .leftJoin(schema.contractors, eq(schema.orders.payerContractorId, schema.contractors.id))
    .leftJoin(schema.objects, eq(schema.orders.objectId, schema.objects.id))
    .where(baseClause);

  // Formularz publiczny 2026-11-30: zgłoszenia klienta ze strony (wpis `public_intake` w dzienniku zlecenia, bez migracji).
  const publicIds = publicIntakeKinds(results.map((r) => r.order.id));

  // Map results to include current contractor/object names
  const orders = results.map((r) => ({
    ...r.order,
    publicIntake: publicIds.get(r.order.id) ?? null,
    // ADV-L2-6: migawka o nieoczekiwanym kształcie = brak migawki (jak karta zlecenia).
    serviceChanges: parseOrderSnapshot(r.order.serviceChanges) ? r.order.serviceChanges : null,
    // Use current contractor data if available, fallback to order snapshot
    payerName: r.contractor?.name || r.order.payerName,
    payerNip: r.contractor?.nip || r.order.payerNip,
    // Use current object data if available, fallback to order snapshot
    objectName: r.object?.name || r.order.objectName,
    objectAddress: r.object?.address || r.order.objectAddress,
    objectCity: r.object?.city || r.order.objectCity,
    // Include full objects for reference
    contractor: r.contractor,
    object: r.object,
    // Lejek handlowy: etykiety do kolumny „Handlowiec" i linku do szansy.
    salespersonName:
      r.salespersonLastName || r.salespersonFirstName
        ? `${r.salespersonFirstName ?? ""} ${r.salespersonLastName ?? ""}`.trim()
        : null,
    leadTitle: r.leadTitle ?? null,
  }));

  return c.json({
    success: true,
    data: orders,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
    sort,
    dir,
    // Liczby liczone BEZ filtra statusu — kafelki mają pokazywać rozkład zleceń
    // przy bieżącym zawężeniu listy, a `statusTotal` jest ich sumą.
    statusTotal: statusRows[0].total ?? 0,
    statusCounts: {
      new: statusRows[0].new ?? 0,
      in_progress: statusRows[0].inProgress ?? 0,
      completed: statusRows[0].completed ?? 0,
      cancelled: statusRows[0].cancelled ?? 0,
    },
  });
});

/*
 * Słowniki formularza zlecenia dla kogoś, kto ma klucz „orders”, ale NIE ma
 * „objects” (pełne `/objects` i `/contractors/:id/objects` niosą kwoty
 * abonamentów, koszty i wartości umów — tam kluczy nie dopisujemy).
 * Obie trasy MUSZĄ stać przed `GET /:id`.
 */

/** Obiekty płatnika do wyboru w formularzu: id, nazwa, adres, status. */
app.get("/payer-objects/:contractorId{[0-9]+}", (c) => {
  const contractorId = Number(c.req.param("contractorId"));
  if (!Number.isInteger(contractorId) || contractorId <= 0) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowy kontrahent" }, 400);
  }
  const rows = db
    .select({
      id: schema.objects.id,
      name: schema.objects.name,
      address: schema.objects.address,
      city: schema.objects.city,
      status: schema.objects.status,
      contractorId: schema.objects.contractorId,
    })
    .from(schema.objects)
    .where(eq(schema.objects.contractorId, contractorId))
    .orderBy(asc(sql`lower(${schema.objects.name})`))
    .all();
  return c.json({ success: true, data: rows });
});

/** Okresy usług obiektu (podgląd tylko do odczytu w formularzu) — bez kwot. */
app.get("/object-services/:objectId{[0-9]+}", (c) => {
  const objectId = Number(c.req.param("objectId"));
  if (!Number.isInteger(objectId) || objectId <= 0) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowy obiekt" }, 400);
  }
  return c.json({ success: true, data: readObjectServices(db, objectId) });
});

// Get order by ID
/** „26.11.2026, 12:09” (czas polski) ze znacznika ISO; niepoprawny → bez zmian. */
function formatStampPl(v: string): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString("pl-PL", {
    timeZone: "Europe/Warsaw",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

app.get("/:id{[0-9]+}", async (c) => {
  const id = parseInt(c.req.param("id"));

  // Handlowiec i tytuł szansy dochodzą złączeniem: karta zlecenia pokazuje
  // „Szansa: <tytuł>” z linkiem, a kartoteka szans stoi za innym uprawnieniem
  // niż zlecenia — front nie ma jak dociągnąć tych nazw sam.
  const order = await db
    .select({
      order: schema.orders,
      salespersonFirstName: schema.salespeople.firstName,
      salespersonLastName: schema.salespeople.lastName,
      leadTitle: schema.leads.title,
    })
    .from(schema.orders)
    .leftJoin(schema.salespeople, eq(schema.orders.salespersonId, schema.salespeople.id))
    .leftJoin(schema.leads, eq(schema.orders.leadId, schema.leads.id))
    .where(eq(schema.orders.id, id))
    .limit(1);

  if (order.length === 0) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież listę" },
      404
    );
  }

  const row = order[0];
  const appliedBy =
    row.order.appliedBy != null
      ? db
          .select({ label: sql<string | null>`coalesce(nullif(${schema.users.displayName}, ''), ${schema.users.email})` })
          .from(schema.users)
          .where(eq(schema.users.id, row.order.appliedBy))
          .get()
      : undefined;
  const serviceChanges = parseOrderSnapshot(row.order.serviceChanges);
  /*
   * QA D10 (B5): linie abonamentu zlecenia (ZDW / OFI / GI). Zlecenie trzyma jedną łączną
   * kwotę; rozbicie jest w „po zmianie” (zlecenie „zmiana”) albo na obiekcie założonym
   * z tego zlecenia (`nowy_obiekt` — stan kartoteki, `source: "object"`). Bez migracji.
   */
  let abonamentLines: { source: "changes" | "object"; monthlyZdw: number | null; monthlyOfi: number | null; monthlyGi: number | null } | null = null;
  if (serviceChanges && !serviceChanges.empty) {
    const a = serviceChanges.after;
    abonamentLines = { source: "changes", monthlyZdw: a.monthlyZdw ?? null, monthlyOfi: a.monthlyOfi ?? null, monthlyGi: a.monthlyGi ?? null };
  } else if (row.order.kind === "nowy_obiekt" && row.order.objectId != null) {
    const o = db
      .select({ zdw: schema.objects.monthlyZdw, ofi: schema.objects.monthlyOfi, gi: schema.objects.monthlyGi })
      .from(schema.objects)
      .where(eq(schema.objects.id, row.order.objectId))
      .get();
    if (o) abonamentLines = { source: "object", monthlyZdw: o.zdw ?? null, monthlyOfi: o.ofi ?? null, monthlyGi: o.gi ?? null };
  }
  const data = {
    ...row.order,
    // Formularz publiczny 2026-11-30: „firma” / „osoba” = zgłoszenie klienta ze strony (do uzupełnienia przez biuro).
    publicIntake: publicIntakeKinds([row.order.id]).get(row.order.id) ?? null,
    // Retest P4: zgłoszenie ze strony podobne do wcześniejszego (to samo miejsce, ten sam klient, 24 h) — numer do sprawdzenia.
    publicIntakePossibleDuplicateOf:
      db
        .select({ v: schema.activityLog.newValue })
        .from(schema.activityLog)
        .where(
          and(
            eq(schema.activityLog.entityType, "order"),
            eq(schema.activityLog.entityId, row.order.id),
            eq(schema.activityLog.field, "public_intake_possible_duplicate")
          )
        )
        .get()?.v ?? null,
    // „Było → będzie” (Faza 2): sparsowany JSON + kto wprowadził do kartoteki.
    serviceChanges,
    abonamentLines,
    monthlyGi: abonamentLines?.monthlyGi ?? null,
    monthlyOfi: abonamentLines?.monthlyOfi ?? null,
    appliedByLabel: appliedBy?.label ?? null,
    salespersonName:
      row.salespersonLastName || row.salespersonFirstName
        ? `${row.salespersonFirstName ?? ""} ${row.salespersonLastName ?? ""}`.trim()
        : null,
    leadTitle: row.leadTitle ?? null,
  };

  return c.json<ApiResponse<typeof data>>({
    success: true,
    data,
  });
});

/**
 * „Wprowadź do kartoteki” (Faza 2, R2): stosuje zapisaną na zleceniu różnicę „było →
 * będzie” do obiektu — nowe usługi i przyrost kamer jako OSOBNE okresy od daty zmiany
 * (stary okres zostaje: suma okresów = łączna liczba, bez podwajania — ANALIZA-D2 pkt 5),
 * kwoty i koniec umowy = stan „po”, sync flag, historia obiektu. Jawne kliknięcie
 * (decyzja właściciela), jednorazowe (409 przy ponownym), dla `orders` edit (bramka
 * zakładki) ORAZ admina albo `objects` edit.
 */
/**
 * „Wprowadź do kartoteki” (W2-1, R3). Różnica liczona względem AKTUALNEGO stanu obiektu
 * AKTUALNIE przypisanego do zlecenia; celem jest stan docelowy z migawki wygranej
 * (`rebaseServiceChanges`: przyrost kamer od stanu bieżącego, nowe usługi tylko gdy ich
 * nie ma, kwoty tylko w liniach, które zlecenie zmienia). Gdy obiekt różni się od migawki
 * „było” (inne zlecenie wprowadzone wcześniej, ręczna zmiana biura, inny obiekt po
 * `PUT /orders`) — 409 `SNAPSHOT_STALE` z aktualnym stanem, nową różnicą i `stateToken`;
 * ponowne wywołanie `{ confirmCurrent: true, stateToken }` zapisuje tę różnicę (token
 * pilnuje, by nie potwierdzić w ciemno stanu, który znów się zmienił).
 */
function stateToken(orderId: number, objectId: number, state: unknown, changes: ServiceChanges): string {
  // D3-8 (R4): token wiąże ZLECENIE i potwierdzaną różnicę, nie tylko stan obiektu — token z 409
  // zlecenia X nie potwierdzi różnicy zlecenia Y na tym samym obiekcie i stanie.
  return createHash("sha1")
    .update(JSON.stringify([orderId, objectId, state, changes.after, changes.ops, changes.effectiveDate]))
    .digest("hex")
    .slice(0, 16);
}

const fmtZl = (n: number | null) => (n == null ? "—" : `${n.toLocaleString("pl-PL")} zł`);

// ---------------------------------------------------------------------------
// ADV-L (bughunt 2026-11-ADV-L): warunki zlecenia i migawka „było → będzie” z historią wprowadzeń.
// Wszystko w JSON-ie `orders.service_changes` (bez migracji) — pola dodatkowe obok `ServiceChanges`.
// ---------------------------------------------------------------------------

/** Ostatnio WPROWADZONE do kartoteki warunki zlecenia (zapisuje „Wprowadź do kartoteki”). */
interface AppliedRecord {
  /** Stan docelowy zlecenia (`after` migawki) w chwili wprowadzenia — „ostatnio wprowadzone warunki”. */
  target: ServiceState;
  /** Stan kartoteki tuż po wprowadzeniu (do wykrycia ręcznych zmian kartoteki przed korektą). */
  state: ServiceState;
  effectiveDate: string;
  /** L4: data zmiany WARUNKÓW (`effectiveDate` migawki) w chwili wprowadzenia — do wyczyszczonego startu. Brak = sprzed L4. */
  termsEffectiveDate?: string;
  at: string;
  by: number | null;
}

/**
 * Migawka zlecenia. `before`/`after`/`labels` — pierwotne „było” (nienaruszalne, ADV-L3) → bieżące
 * warunki; z tego liczy się KPI „Wygrane”. `applied` — ostatnie wprowadzenie; `correction` — korekta
 * do ponownego wprowadzenia (ostatnio wprowadzone → bieżące, data = dzień edycji); `manualEnd` —
 * ręczny koniec umowy z arkusza wygranej (null = koniec wyliczany).
 */
type OrderSnapshot = ServiceChanges & {
  applied?: AppliedRecord;
  correction?: ServiceChanges | null;
  manualEnd?: { date: string | null; months: number | null; start: string | null } | null;
};

/*
 * ADV-L2-6 (bughunt 2026-11-ADV-L2): migawka o nieoczekiwanym kształcie (`[]`, `{}`, `"x"`, `{"before":{},"after":{}}`,
 * uszkodzony JSON) = BRAK migawki — karta, lista, PUT i apply nigdy nie dają 500. `applied`/`correction`/`manualEnd`
 * o złym kształcie odpadają osobno (reszta migawki zostaje).
 */
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isServiceStateLike = (x: unknown): x is ServiceState => isObj(x) && Array.isArray(x.services);
function sanitizeServiceChanges(x: unknown): ServiceChanges | null {
  if (!isObj(x) || !isServiceStateLike(x.before) || !isServiceStateLike(x.after) || typeof x.effectiveDate !== "string") return null;
  const labels = Array.isArray(x.labels) ? (x.labels as unknown[]).filter((l): l is string => typeof l === "string") : [];
  return {
    ...(x as unknown as ServiceChanges),
    ops: Array.isArray(x.ops) ? (x.ops as ServiceChanges["ops"]) : [],
    labels,
    empty: typeof x.empty === "boolean" ? x.empty : labels.length === 0,
  };
}
function parseOrderSnapshot(raw: string | null | undefined): OrderSnapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const base = sanitizeServiceChanges(parsed);
  if (!base) return null;
  const snap = base as OrderSnapshot;
  if ("applied" in snap) {
    const a = snap.applied as unknown;
    if (!isObj(a) || !isServiceStateLike(a.target) || !isServiceStateLike(a.state) || typeof a.at !== "string") delete snap.applied;
  }
  if ("correction" in snap) snap.correction = snap.correction == null ? null : sanitizeServiceChanges(snap.correction);
  if ("manualEnd" in snap && snap.manualEnd != null && !isObj(snap.manualEnd)) snap.manualEnd = null;
  return snap;
}

/** ADV-L2-5: koniec umowy liczony w v1.25.0 (ac87447, `addMonthsIso`: start + n mies. z przepełnieniem dnia, − 1 dzień). */
function legacyContractEndDate(startIso: string, months: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso);
  if (!m || !Number.isFinite(months)) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + months, Number(m[3])));
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Korekta „ostatnio wprowadzone → bieżące warunki” (ADV-L4) i to, co z niej faktycznie zmieni się w kartotece
 * (od stanu po ostatnim wprowadzeniu). Mniej kamer niż wprowadzono = bez zmiany kamer (zmniejszenia robi się
 * w kartotece obiektu). Jedna funkcja dla PUT (otwarte i anulowane zlecenie) i dla odanulowania (ADV-L2-1).
 */
function correctionFor(after: ServiceState, rec: AppliedRecord, corrDate: string, objId: number) {
  const tc = rec.target.cameraCount;
  const fewerCams = after.cameraCount != null && tc != null && rec.target.services.includes("kamery") && after.cameraCount < tc;
  const corrCams = fewerCams ? tc : after.cameraCount;
  const correction: ServiceChanges = {
    ...computeServiceChanges(rec.target, {
      services: after.services,
      cameraCount: corrCams,
      monthlyTotal: null,
      monthlyRental: null,
      contractMonths: null,
      effectiveDate: corrDate,
      override: {
        cameraCount: corrCams,
        monthlyZdw: after.monthlyZdw,
        monthlyOfi: after.monthlyOfi,
        monthlyGi: after.monthlyGi,
        monthlyRental: after.monthlyRental,
        expectedEndDate: after.expectedEndDate,
      },
    }),
    objectId: objId,
  };
  const effective = rebaseServiceChanges(correction, rec.state, objId);
  return { correction, effective, fewerCams };
}

/**
 * ADV-L2-1: zlecenie wraca ze statusu „anulowane” — stan wprowadzenia liczymy z bieżących warunków (`after`)
 * względem ostatnio wprowadzonych, tak jak PUT na otwartym zleceniu. `null` = nic do zmiany.
 */
function reconcileAfterUncancel(row: typeof schema.orders.$inferSelect): {
  set: { serviceChanges: string; appliedAt: string | null; appliedBy: number | null };
  log: { oldValue: string | null; newValue: string | null; summary: string } | null;
  pendingLabels: string[] | null;
} | null {
  const snap = parseOrderSnapshot(row.serviceChanges);
  if (!snap?.applied || row.objectId == null) return null;
  const rec = snap.applied;
  const corrDate = snap.correction?.effectiveDate ?? todayIso();
  const { correction, effective } = correctionFor(snap.after, rec, corrDate, row.objectId);
  const pending = !effective.empty;
  const appliedAt = pending ? null : rec.at;
  const appliedBy = pending ? null : rec.by ?? null;
  const set = { serviceChanges: JSON.stringify({ ...snap, applied: rec, correction: pending ? correction : null }), appliedAt, appliedBy };
  const log =
    (row.appliedAt ?? null) === appliedAt
      ? null
      : pending
        ? { oldValue: row.appliedAt ?? null, newValue: null, summary: `Zlecenie przywrócone z anulowanych — warunki różnią się od wprowadzonych, do ponownego wprowadzenia: ${correction.labels.join("; ")}` }
        : { oldValue: row.appliedAt ?? null, newValue: appliedAt, summary: "Zlecenie przywrócone z anulowanych — warunki jak wprowadzone do kartoteki, przywrócono stan „wprowadzone”" };
  return { set, log, pendingLabels: pending ? correction.labels : null };
}

const ORDER_TERM_KEYS = ["monthlyAmount", "cameraCount", "objectServices", "rentalAmount", "contractLengthMonths", "serviceStartDate"] as const;
type OrderTermKey = (typeof ORDER_TERM_KEYS)[number];

/** Okresy usług zlecenia z kolumny JSON (tekst albo tablica); `null` = brak listy. */
function orderPeriodsOf(raw: unknown): { service: string; cameraCount?: number | null }[] | null {
  const arr = typeof raw === "string" ? (() => { try { return JSON.parse(raw) as unknown; } catch { return null; } })() : raw;
  return Array.isArray(arr) ? (arr as { service: string; cameraCount?: number | null }[]) : null;
}

/**
 * Znormalizowana wartość warunku do porównania „przed PUT” vs „z body”. `row` = zlecenie PRZED zapisem:
 * pusta lista okresów (NULL albo `[]`) znaczy to samo, co okresy, które OrderForm odtwarza z checkboxów
 * tego zlecenia (`frontend/src/components/OrderForm.tsx`, `derived`: montaż kamer → kamery z liczbą
 * kamer zlecenia, wideo recepcja → wideorecepcja). Usługi porównujemy jako ZBIÓR (daty okresów to nie
 * warunek — datę zmiany niesie `serviceStartDate`), z liczbą kamer okresu kamer.
 */
function orderTermNorm(k: OrderTermKey, v: unknown, row: typeof schema.orders.$inferSelect): string {
  if (k === "objectServices") {
    let periods = orderPeriodsOf(v) ?? [];
    if (periods.length === 0) {
      periods = [
        ...(row.isCameraInstallation ? [{ service: "kamery", cameraCount: row.cameraCount ?? null }] : []),
        ...(row.videoReception ? [{ service: "wideorecepcja" }] : []),
      ];
    }
    const keys = new Map<string, string>();
    for (const p of periods) {
      const key = normalizeServiceKey(p.service) ?? String(p.service);
      keys.set(key, key === "kamery" ? `kamery:${p.cameraCount ?? ""}` : key);
    }
    return [...keys.values()].sort().join(",");
  }
  if (v === undefined || v === null || v === "") return "null";
  if (k === "serviceStartDate") return String(v).trim().slice(0, 10);
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : String(v);
}

/**
 * ADV-L5: czy koniec umowy migawki (z wygranej/przyjęcia) został WPISANY ręcznie — różni się od „było”
 * i od wyliczonego (start zmiany + długość umowy). Rozpoznajemy raz (pierwsze przeliczenie) i trzymamy
 * w migawce razem z długością i startem, przy których obowiązuje.
 */
function inferManualEnd(snap: OrderSnapshot | null, row: typeof schema.orders.$inferSelect): OrderSnapshot["manualEnd"] {
  if (!snap) return null;
  const a = snap.after.expectedEndDate ?? null;
  if (a === (snap.before.expectedEndDate ?? null)) return null;
  const computed = row.contractLengthMonths ? contractEndDate(snap.effectiveDate, row.contractLengthMonths) : null;
  if (a === computed) return null;
  // ADV-L2-5: migawka z v1.25.0 liczyła koniec „− 1 dzień” — to też wyliczony koniec, nie ręczny.
  if (row.contractLengthMonths && a === legacyContractEndDate(snap.effectiveDate, row.contractLengthMonths)) return null;
  return { date: a, months: row.contractLengthMonths ?? null, start: row.serviceStartDate ?? null };
}

/**
 * D3-9 (R4): obniżki i skrócenia w różnicy „było → będzie” — niższa linia abonamentu albo
 * dzierżawy, usunięta usługa, wcześniejszy koniec umowy, mniej kamer. „Wprowadź do kartoteki”
 * z obniżką wymaga jawnego `confirmReductions: true` (to jedyna kontrola wygranej spoza
 * portfela, K2-1 — biuro musi świadomie zobaczyć „ZDW 900 → 50”).
 */
function reductionLabels(ch: ServiceChanges): string[] {
  const out: string[] = [];
  const b = ch.before;
  const a = ch.after;
  const lines = [
    ["monthlyZdw", "Abonament ZDW"],
    ["monthlyOfi", "Abonament OFI"],
    ["monthlyGi", "Abonament GI"],
    ["monthlyRental", "Dzierżawa"],
  ] as const;
  /*
   * S2-8 (test S2): przesunięcie kwoty między liniami abonamentu (np. ZDW 3374 → 3200, GI 500 → 700) przy tej samej albo
   * wyższej SUMIE abonamentu to nie obniżka warunków — pytamy o linie ZDW/OFI/GI tylko wtedy, gdy łączny abonament spada.
   * Dzierżawa liczy się osobno.
   */
  const subCents = (s: typeof b) => Math.round(((s.monthlyZdw ?? 0) + (s.monthlyOfi ?? 0) + (s.monthlyGi ?? 0)) * 100);
  const subscriptionDown = subCents(a) < subCents(b);
  for (const [k, label] of lines) {
    if (k !== "monthlyRental" && !subscriptionDown) continue;
    const x = b[k] ?? 0;
    const y = a[k] ?? 0;
    if (Math.round(y * 100) < Math.round(x * 100)) out.push(`${label}: ${fmtZl(b[k])} → ${fmtZl(a[k])}`);
  }
  if (b.cameraCount != null && a.cameraCount != null && a.cameraCount < b.cameraCount) {
    out.push(`Kamery: ${b.cameraCount} → ${a.cameraCount}`);
  }
  const removed = b.services.filter((s) => !a.services.includes(s));
  if (removed.length) out.push(`Usługi usunięte: ${removed.join(", ")}`);
  if (b.expectedEndDate && a.expectedEndDate && a.expectedEndDate < b.expectedEndDate) {
    out.push(`Koniec umowy wcześniej: ${plDate(b.expectedEndDate)} → ${plDate(a.expectedEndDate)}`);
  }
  return out;
}

app.post("/:id{[0-9]+}/apply-to-object", async (c) => {
  const user = getUser(c);
  if (!user || !(isAdmin(user) || canEdit(user, "objects"))) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Do kartoteki obiektów wprowadza osoba z prawem edycji obiektów" },
      403
    );
  }
  const id = Number(c.req.param("id"));
  let body: Record<string, unknown> = {};
  try {
    const raw = await c.req.json();
    if (raw && typeof raw === "object" && !Array.isArray(raw)) body = raw as Record<string, unknown>;
  } catch {
    body = {};
  }
  const confirm = body.confirmCurrent === true;
  const confirmReductions = body.confirmReductions === true;
  const token = typeof body.stateToken === "string" ? body.stateToken : null;
  const order = db.select().from(schema.orders).where(eq(schema.orders.id, id)).get();
  if (!order) return c.json<ApiResponse<null>>({ success: false, error: "Nie znaleziono zlecenia" }, 404);
  if (order.appliedAt) {
    // QA D9 (B5): data po polsku w komunikacie, surowy ISO osobno (`appliedAt`) dla frontu.
    return c.json({ success: false, error: `Zmiany z tego zlecenia wprowadzono już ${formatStampPl(order.appliedAt)}`, appliedAt: order.appliedAt }, 409);
  }
  // I2 (bughunt 2026-11): anulowane zlecenie nie trafia do kartoteki (usunięte = 404 wyżej).
  if (order.status === "cancelled") {
    return c.json({ success: false, error: "Zlecenie jest anulowane — jego zmian nie wprowadza się do kartoteki", code: "ORDER_CANCELLED" }, 409);
  }
  const snap = parseOrderSnapshot(order.serviceChanges);
  /*
   * ADV-L4 (bughunt 2026-11-ADV-L): zlecenie już raz wprowadzone (`snap.applied`) wprowadza tylko KOREKTĘ
   * (ostatnio wprowadzone → bieżące warunki, od dnia edycji); pierwsze wprowadzenie — całą migawkę.
   */
  const base: ServiceChanges | null = snap?.applied ? snap.correction ?? null : snap;
  // Retest 2026-11-30 runda 2 (R9): bez obiektu w kartotece (np. zgłoszenie osoby prywatnej) prawdziwy powód, nie „brak zmian”.
  if (order.objectId == null) {
    return c.json(
      {
        success: false,
        error: "Zlecenie nie ma obiektu w kartotece (np. zgłoszenie osoby prywatnej) — załóż obiekt i kontrahenta, podepnij je w zleceniu, potem wprowadź zmiany",
        code: "ORDER_NO_OBJECT",
      },
      409
    );
  }
  if (!snap || !base || base.empty) {
    return c.json<ApiResponse<null>>({ success: false, error: "Zlecenie nie ma zmian do wprowadzenia do kartoteki" }, 409);
  }
  /*
   * I6 (bughunt 2026-11): zmiana z datą w przyszłości wprowadzona dziś działała od razu — kwoty obiektu
   * nie są okresowe (przepisałyby przychód już dziś i wstecz), a okres z przyszłym startem liczy się
   * do flag/wagi CMA od dziś (reguła D2 w object-services.ts). Do czasu okresowych kwot: wprowadzenie
   * dopiero od daty zmiany.
   */
  const today = todayIso();
  // Jawne `confirmEarly: true` (jak `confirmReductions`, D3-9) — biuro świadomie wprowadza wcześniej.
  if (base.effectiveDate && base.effectiveDate > today && body.confirmEarly !== true) {
    return c.json(
      {
        success: false,
        // T1-Ś2: tekst zgodny z faktycznym zachowaniem — kwoty (i koniec umowy) od razu, nowe usługi i kamery jako okresy od daty zmiany.
        error: `Zmiana obowiązuje od ${plDate(base.effectiveDate)} — wprowadzona dziś zmieni od razu kwoty abonamentu i koniec umowy (także w analityce), a nowe usługi i kamery wejdą jako okresy od ${plDate(base.effectiveDate)}; wprowadź ją w tym dniu albo później, wcześniejsze wprowadzenie wymaga potwierdzenia`,
        code: "APPLY_BEFORE_EFFECTIVE",
        effectiveDate: base.effectiveDate,
      },
      409
    );
  }
  const objectId = order.objectId;
  try {
    const result = db.transaction((tx) => {
      // Stan obiektu czytany W TRANSAKCJI — dwa kliknięcia / dwa zlecenia nie przeplotą się.
      const fresh = tx.select().from(schema.orders).where(eq(schema.orders.id, id)).get();
      if (!fresh || fresh.appliedAt) throw Object.assign(new Error("Zmiany z tego zlecenia wprowadzono już"), { status: 409 });
      const obj = tx.select().from(schema.objects).where(eq(schema.objects.id, objectId)).get();
      if (!obj) throw Object.assign(new Error("Obiekt zlecenia nie istnieje"), { status: 409 });
      /*
       * L1 (bughunt 2026-11-L, obrona w głąb): płatnik zlecenia = kontrahent obiektu (I3). Rozjazd
       * (stare dane, zapis poza `PUT /orders`) nie wpisuje warunków płatnika A na obiekt kontrahenta B —
       * także po `confirmCurrent`. Najpierw popraw płatnika albo obiekt zlecenia.
       */
      if (fresh.payerContractorId != null && obj.contractorId !== fresh.payerContractorId) {
        throw Object.assign(
          new Error(`Obiekt „${obj.name}” należy do innego kontrahenta niż płatnik zlecenia — popraw płatnika albo obiekt zlecenia przed wprowadzeniem do kartoteki`),
          { status: 409, code: "ORDER_PAYER_NOT_OWNER" }
        );
      }
      // I6: stan zakontraktowany z OKRESÓW (cache flag to stan „na dziś”).
      const current = objectServiceState(withContractedServiceFlags(tx, obj));
      const reasons: string[] = [];
      if (snap.objectId != null && snap.objectId !== objectId) {
        reasons.push(`Zlecenie wskazuje teraz inny obiekt niż przy wygranej („${obj.name}”)`);
      } else {
        // Oczekiwany stan kartoteki: „było” migawki albo — przy korekcie — stan tuż po ostatnim wprowadzeniu.
        const expected = snap.applied ? snap.applied.state : snap.before;
        if (!sameServiceState(current, expected)) reasons.push(...serviceStateDiffLabels(expected, current));
      }
      const changes = rebaseServiceChanges(base, current, objectId, { sameObject: snap.objectId == null || snap.objectId === objectId });
      const tok = stateToken(id, objectId, current, changes);
      if (reasons.length && !(confirm && token === tok)) {
        return { stale: true as const, current, changes, tok, reasons };
      }
      if (changes.empty) {
        if (!confirm) return { stale: true as const, current, changes, tok, reasons: ["Kartoteka ma już stan docelowy ze zlecenia"] };
      }
      // W3-3 (R4): zakresy jak przy wygranej (zlecenia sprzed limitów też nie wpiszą 2126 ani miliardów).
      const rangeErr = firstError(
        amountError(changes.after.monthlyZdw, "Abonament ZDW"),
        amountError(changes.after.monthlyOfi, "Abonament OFI"),
        amountError(changes.after.monthlyGi, "Abonament GI"),
        amountError(changes.after.monthlyRental, "Dzierżawa"),
        termDateError(changes.after.expectedEndDate, "Koniec umowy", "end"),
        termDateError(changes.effectiveDate, "Data zmiany", "start")
      );
      if (rangeErr) throw Object.assign(new Error(`${rangeErr} — popraw zlecenie przed wprowadzeniem`), { status: 400 });
      const reductions = changes.empty ? [] : reductionLabels(changes);
      if (reductions.length && !confirmReductions) {
        return { reductions, changes, tok, current } as const;
      }
      const periodIds = changes.empty
        ? []
        : applyServiceChangesToObject(tx, objectId, changes, {
            user,
            note: `Zlecenie ${order.orderNumber}`,
            description: `Zmiana ze zlecenia ${order.orderNumber} od ${changes.effectiveDate}`,
          });
      const appliedAt = new Date().toISOString();
      // ADV-L4: migawka zapamiętuje ostatnio wprowadzone warunki i stan kartoteki po wprowadzeniu.
      const objAfter = tx.select().from(schema.objects).where(eq(schema.objects.id, objectId)).get();
      /*
       * ADV-L2-3: „ostatnio wprowadzone” = stan po korekcie — mniejszej liczby kamer ani usuniętej usługi zlecenie
       * nie wprowadza (zostają w kartotece), więc target trzyma kamery/usługi poprzedniego wprowadzenia.
       */
      const prevT = snap.applied?.target;
      const keepCams =
        prevT != null && prevT.services.includes("kamery") && prevT.cameraCount != null && (snap.after.cameraCount == null || snap.after.cameraCount < prevT.cameraCount);
      const appliedTarget: ServiceState = prevT
        ? {
            ...snap.after,
            services: [...new Set([...snap.after.services, ...prevT.services])],
            cameraCount: keepCams ? prevT.cameraCount : snap.after.cameraCount,
          }
        : snap.after;
      const nextSnap: OrderSnapshot = {
        ...snap,
        applied: {
          target: appliedTarget,
          state: objAfter ? objectServiceState(withContractedServiceFlags(tx, objAfter)) : changes.after,
          effectiveDate: changes.effectiveDate,
          termsEffectiveDate: snap.effectiveDate,
          at: appliedAt,
          by: user.id,
        },
        correction: null,
      };
      // D-7 (R3): `updated_at` — formularz zlecenia otwarty wcześniej dostanie 409 przy zapisie.
      tx.update(schema.orders)
        .set({ appliedAt, appliedBy: user.id, serviceChanges: JSON.stringify(nextSnap), updatedAt: appliedAt })
        .where(eq(schema.orders.id, id))
        .run();
      logActivity(tx, {
        entityType: "order",
        entityId: id,
        objectId,
        user,
        action: "updated",
        summary: changes.empty
          ? "Oznaczono jako wprowadzone do kartoteki (kartoteka miała już stan docelowy)"
          : `Wprowadzono do kartoteki: ${changes.labels.join("; ")}${reasons.length ? " (po potwierdzeniu aktualnego stanu)" : ""}`,
      });
      return { stale: false as const, appliedAt, periodIds, changes };
    });
    if ("reductions" in result && result.reductions) {
      return c.json(
        {
          success: false,
          error: `Zlecenie obniża warunki na obiekcie — potwierdź: ${result.reductions.join("; ")}`,
          code: "REDUCTIONS_NEED_CONFIRM",
          objectId,
          reductions: result.reductions,
          current: result.current,
          changes: result.changes,
          stateToken: result.tok,
        },
        409
      );
    }
    if (result.stale) {
      return c.json(
        {
          success: false,
          error: `Kartoteka obiektu zmieniła się ${snap.applied ? "od ostatniego wprowadzenia zlecenia" : order.leadId != null ? "od wygranej" : "od przyjęcia zlecenia"} — sprawdź nową różnicę i potwierdź: ${result.reasons.join("; ")}`,
          code: "SNAPSHOT_STALE",
          objectId,
          current: result.current,
          changes: result.changes,
          stateToken: result.tok,
          reasons: result.reasons,
        },
        409
      );
    }
    return c.json({
      success: true,
      data: { orderId: id, objectId, appliedAt: result.appliedAt, periodIds: result.periodIds, changes: result.changes },
    });
  } catch (e) {
    const st = (e as { status?: unknown }).status;
    const code = (e as { code?: unknown }).code;
    if (st === 400 || st === 409) return c.json({ success: false, error: (e as Error).message, ...(typeof code === "string" ? { code } : {}) }, st);
    throw e;
  }
});

/**
 * Podgląd maila „potwierdzenie przyjęcia zlecenia” — gotowy HTML, temat, wersja
 * tekstowa i adresaci. NIC NIE WYSYŁA: front pokazuje to w dialogu, a ta sama
 * funkcja (src/lib/order-mail.ts) posłuży później wysyłce nodemailerem.
 *
 * Uprawnienia załatwia `tabPermissionGuard` (prefiks "/orders" → zakładka
 * "orders", GET = poziom "view"), więc trasa nie sprawdza ich po raz drugi.
 */
app.get("/:id{[0-9]+}/mail-preview", async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isInteger(id)) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowy identyfikator" }, 400);
  }

  // Dwa szablony: „client” — potwierdzenie DO KLIENTA (tylko wypełnione pola),
  // „internal” — komplet danych DLA ZESPOŁU (puste pola jako „—”).
  const variant = c.req.query("variant") ?? "client";
  if (variant !== "client" && variant !== "internal") {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nieprawidłowy wariant maila (dozwolone: client, internal)" },
      400
    );
  }

  const rows = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, id))
    .limit(1);

  if (rows.length === 0) {
    return c.json<ApiResponse<null>>({ success: false, error: "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież listę" }, 404);
  }
  const order = rows[0];

  // Logo w mailu musi być absolutne — klient pocztowy nie zna adresu aplikacji.
  // Kolejność: jawna konfiguracja wdrożenia → Origin żądania (dev: :4000, prod:
  // domena appki) → Host z nagłówka. Bez żadnego z nich zostaje ścieżka względna.
  const baseUrl = resolveBaseUrl(c);

  const mail =
    variant === "internal"
      ? buildOrderInternalMail(order, { baseUrl })
      : buildOrderConfirmationMail(order, { baseUrl });

  // Adresat wewnętrznego maila to skrzynka zespołu z konfiguracji wdrożenia.
  // Bez niej zwracamy pusty string — front pokaże, że adres nie jest ustawiony,
  // zamiast podstawić przypadkowo adres klienta.
  // Kopia do osoby kontaktowej na obiekcie tylko wtedy, gdy to KTOŚ INNY niż
  // zlecający — inaczej ta sama osoba dostałaby wiadomość dwa razy.
  const { values } = getMailConfig();
  const requester = (order.requesterEmail || "").trim();
  const contact = (order.contactEmail || "").trim();
  const to =
    variant === "internal" ? parseAddressList(values.orderInternalTo).join(", ") : requester;
  const cc =
    variant === "internal"
      ? null
      : contact && contact.toLowerCase() !== to.toLowerCase()
        ? contact
        : null;
  // Ukryta kopia dotyczy wyłącznie maila do KLIENTA (archiwum biura). Wewnętrzny
  // i tak idzie do zespołu, więc dokładanie mu BCC byłoby drugą kopią tej samej treści.
  const bcc = variant === "internal" ? "" : parseAddressList(values.orderClientBcc).join(", ");

  return c.json<
    ApiResponse<{
      subject: string;
      html: string;
      text: string;
      to: string;
      cc: string | null;
      bcc: string;
      sending: { ready: boolean; reason?: string };
    }>
  >({
    success: true,
    data: { ...mail, to, cc, bcc, sending: isMailSendingReady(values) },
  });
});

/**
 * Wysyłka maila zlecenia. Treść budujemy TU, na serwerze, z tego samego szablonu
 * co podgląd — front przysyła wyłącznie wariant i adresatów. Gdyby wysyłać HTML
 * z przeglądarki, każdy z prawem edycji zleceń mógłby wysłać z firmowej skrzynki
 * dowolną treść.
 *
 * Odpowiedź niesie wpis dziennika (`mail_log`) w OBU przypadkach — także przy
 * błędzie (502), bo front pokazuje wtedy w historii, że próba miała miejsce.
 * Uprawnienia załatwia `tabPermissionGuard` (POST → poziom "edit" zakładki "orders").
 */
app.post("/:id{[0-9]+}/mail/send", async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isInteger(id)) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowy identyfikator" }, 400);
  }

  const body = (await readJson(c)) as Record<string, unknown> | undefined;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowe body" }, 400);
  }

  const variant = typeof body.variant === "string" ? body.variant : "";
  if (variant !== "client" && variant !== "internal") {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nieprawidłowy wariant maila (dozwolone: client, internal)" },
      400
    );
  }

  const readList = (v: unknown): string[] =>
    Array.isArray(v) ? normalizeAddresses(v) : typeof v === "string" ? normalizeAddresses(v.split(/[,;\s]+/)) : [];

  const to = readList(body.to);
  const cc = readList(body.cc);
  const bcc = readList(body.bcc);

  const bad = [...to, ...cc, ...bcc].filter((a) => !isEmail(a));
  if (bad.length) {
    return c.json<ApiResponse<null>>(
      { success: false, error: `Nieprawidłowe adresy e-mail: ${bad.join(", ")}` },
      400
    );
  }
  if (!to.length) {
    return c.json<ApiResponse<null>>({ success: false, error: "Podaj co najmniej jednego adresata" }, 400);
  }

  const rows = await db.select().from(schema.orders).where(eq(schema.orders.id, id)).limit(1);
  if (rows.length === 0) {
    return c.json<ApiResponse<null>>({ success: false, error: "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież listę" }, 404);
  }
  const order = rows[0];

  const baseUrl = resolveBaseUrl(c);
  const mail =
    variant === "internal"
      ? buildOrderInternalMail(order, { baseUrl })
      : buildOrderConfirmationMail(order, { baseUrl });

  const user = getUser(c);
  const result = await sendMail({
    to,
    cc,
    bcc,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    entityType: "order",
    entityId: id,
    variant,
    user,
  });

  const label = variant === "internal" ? "wewnętrzny" : "do klienta";
  // Dziennik aktywności zlecenia dostaje NOTATKĘ o wysyłce („note_added” jest
  // jedyną akcją z ACTIVITY_ACTIONS opisującą dopisanie zdarzenia do encji;
  // pełne szczegóły techniczne i tak siedzą w mail_log).
  logActivity(db, {
    entityType: "order",
    entityId: id,
    user,
    action: "note_added",
    field: "mail",
    newValue: result.ok ? "sent" : "failed",
    summary: result.ok
      ? `Wysłano mail (${label}) do ${to.join(", ")}`
      : `Nieudana wysyłka maila (${label}) do ${to.join(", ")}: ${result.error}`,
  });

  if (!result.ok) {
    return c.json({ success: false, error: result.error, data: result.logEntry }, 502);
  }
  return c.json({ success: true, data: result.logEntry });
});

/** GET /:id/mail/log → { items } — ostatnie 50 prób wysyłki dla tego zlecenia. */
app.get("/:id{[0-9]+}/mail/log", (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isInteger(id)) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowy identyfikator" }, 400);
  }

  const items = db
    .select()
    .from(schema.mailLog)
    .where(and(eq(schema.mailLog.entityType, "order"), eq(schema.mailLog.entityId, id)))
    .orderBy(desc(schema.mailLog.id))
    .limit(50)
    .all();

  return c.json({ success: true, data: { items } });
});

/**
 * Stan powiadomienia o nowym zleceniu (src/services/order-notify.ts) dla karty zlecenia:
 * ostatnia próba z dziennika, czy wysyłka trwa i czy powiadomienia są w ogóle skonfigurowane.
 */
app.get("/:id{[0-9]+}/notify", (c) => {
  const id = parseInt(c.req.param("id"));
  // `orderNotifyState` domyka też leniwie wpis „w toku” sprzed restartu (→ „przerwane”, M2).
  return c.json({ success: true, data: orderNotifyState(id) });
});

/** Ponowienie nieudanego powiadomienia — uprawnienia jak ręczna wysyłka (POST → „edit” zakładki orders). */
app.post("/:id{[0-9]+}/notify/retry", async (c) => {
  const id = parseInt(c.req.param("id"));
  const r = await retryOrderNotification(id, { user: getUser(c) });
  if (!r.ok) return c.json({ success: false, error: r.error }, r.status);
  const last = lastOrderNotify(id);
  if (!r.outcome.ok) {
    // 422, nie 502: proxy (np. Cloudflare) potrafi podmienić treść odpowiedzi 5xx na swoją stronę
    // błędu — a karta ma pokazać „Serwer odrzucił login lub hasło” (H1, TEST-2026-11-30-POCZTA).
    return c.json({ success: false, error: r.outcome.message, detail: r.outcome.detail, data: { last } }, 422);
  }
  return c.json({ success: true, data: { last } });
});

// Create order with optional contractor and object creation (ATOMIC TRANSACTION)
app.post("/", async (c) => {
  // Ten sam walidator, co publiczny formularz ZDW: typy, długości, enumy.
  let body: OrderInput;
  try {
    body = parseOrderInput(await readJson(c));
  } catch (err) {
    if (isValidationError(err)) {
      return c.json<ApiResponse<null>>({ success: false, error: err.message }, 400);
    }
    throw err;
  }

  /*
   * CUDZA SZANSA = 404 (Faza 0, pkt 8; ADWERSARZ-1 §4a). Bez tej bramki konto z kluczem
   * `orders` znające samo id szansy kolegi podpinało pod nią swoje zlecenie — szansa
   * dostawała `order_id`, a przez `COALESCE` także obiekt innego klienta, i jej
   * „Utwórz zlecenie” było już na zawsze 409. Kod jak przy nieistniejącym wierszu,
   * żeby po odpowiedzi nie dało się zgadywać, które id należą do kolegów.
   */
  const user = getUser(c);
  if (body.leadId !== undefined && !canSeeLead(user, body.leadId)) {
    return c.json<ApiResponse<null>>({ success: false, error: "Szansa nie istnieje" }, 404);
  }

  try {
    // Autor trafia do wpisu w dzienniku szansy („Utworzono zlecenie … z szansy”).
    const result = await createOrderFromInput(body, { user });

    if (!result.ok) {
      return c.json(
        { success: false, error: result.error, ...(result.code ? { code: result.code } : {}) },
        result.status as 400 | 409
      );
    }

    const orderResult = result.order;
    // Powiadomienie o nowym zleceniu (po COMMIT, asynchronicznie — nie opóźnia odpowiedzi).
    scheduleOrderNotification(orderResult.id, {
      origin: orderResult.leadId != null ? "lead" : "internal",
    });

    return c.json<ApiResponse<typeof orderResult & { createdContractor: boolean; createdObject: boolean; warnings: string[] }>>(
      {
        success: true,
        data: {
          ...orderResult,
          createdContractor: result.createdContractor,
          createdObject: result.createdObject,
          // I4 (bughunt 2026-11): np. „kwota GI bez osobnej linii” — front pokazuje jako ostrzeżenie.
          warnings: result.warnings,
        },
        message: `Order created successfully${result.createdContractor ? ' (with new contractor)' : ''}${result.createdObject ? ' (with new object)' : ''}`,
      },
      201
    );
  } catch (error) {
    console.error("Error creating order:", error);
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie udało się utworzyć zlecenia — spróbuj ponownie za chwilę" },
      500
    );
  }
});

// Update order
app.put("/:id{[0-9]+}", async (c) => {
  const id = parseInt(c.req.param("id"));
  const raw = await readJson(c);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowe dane" }, 400);
  }
  const { expectedUpdatedAt, monthlyGi: rawGi, monthlyOfi: rawOfi, ...rest } = raw as Record<string, unknown>;
  /*
   * Retest P1 (2026-11-30): zlecenie OSOBY PRYWATNEJ (zgłoszenie ze strony) ma pusty NIP płatnika. Kartoteka
   * kontrahentów wymaga NIP-u (`contractors.nip` NOT NULL UNIQUE), więc osoba nie ma kontrahenta — ale biuro musi
   * móc uzupełnić kwoty i domknąć takie zlecenie. Pusty `payerNip` w PUT = „płatnik to osoba prywatna”, dozwolone
   * tylko gdy zlecenie nie ma kontrahenta (niżej). Niepusty NIP — jak dotąd (walidacja sumy kontrolnej).
   */
  const blankPayerNip = typeof rest.payerNip === "string" && rest.payerNip.trim() === "";
  if (blankPayerNip) delete rest.payerNip;

  // Check if order exists
  const existing = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, id))
    .limit(1);

  if (existing.length === 0) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież listę" },
      404
    );
  }

  // Optimistic concurrency: the client MUST echo the updatedAt it read as
  // expectedUpdatedAt. We only write if the row is unchanged, otherwise 409.
  // A missing token is rejected (428) instead of degrading to eq(id) — that
  // degrade path let two concurrent editors silently overwrite each other
  // (last-writer-wins), which is exactly the race this guard exists to close.
  if (typeof expectedUpdatedAt !== "string" || !expectedUpdatedAt) {
    return c.json<ApiResponse<null>>(
      {
        success: false,
        error: "Brak znacznika wersji zlecenia (expectedUpdatedAt) — odśwież zlecenie i spróbuj ponownie",
      },
      428
    );
  }

  // Jawna lista pól + walidacja typów/enumów/FK — spread body do `.set()` pozwalał
  // nadpisać `id`, `orderNumber`, `createdAt` i wpisać dowolny tekst w `status`.
  // Flagi tworzenia (`createContractor`, `createObject`, `contractor*`, `object*`)
  // z formularza edycji są ignorowane — PUT nie zakłada nowych kartotek.
  let fields: ReturnType<typeof parseOrderPatch>;
  /*
   * S-4 (test T3-S): kwoty linii „w tym GI” / „w tym OFI” także przy EDYCJI (jak przy przyjęciu, T1-W1). Zlecenie nie ma
   * kolumn linii — kwoty trafiają tylko do migawki (linie „po zmianie”), więc podniesiona kwota nie idzie po cichu do ZDW.
   * `undefined`/`null`/"" = bez zmiany podziału (linie z migawki, jak dotąd).
   */
  let lineIn: { monthlyGi: number | null; monthlyOfi: number | null } = { monthlyGi: null, monthlyOfi: null };
  try {
    lineIn = {
      monthlyGi: parseNumber(rawGi, { label: "Abonament GI", max: MAX_MONTHLY_NET, amount: true }) ?? null,
      monthlyOfi: parseNumber(rawOfi, { label: "Abonament OFI", max: MAX_MONTHLY_NET, amount: true }) ?? null,
    };
    // Retest P1: samo „osoba prywatna” (pusty NIP) to też zmiana — bez tego łatka byłaby „pusta”.
    fields = blankPayerNip && Object.keys(rest).length === 0 ? ({} as ReturnType<typeof parseOrderPatch>) : parseOrderPatch(rest);
  } catch (err) {
    if (isValidationError(err)) {
      return c.json<ApiResponse<null>>({ success: false, error: err.message }, 400);
    }
    throw err;
  }

  const cur = existing[0];
  /** Ostrzeżenia dla frontu (zapis się udał, ale biuro powinno coś zrobić) — `warnings: string[]`. */
  const warnings: string[] = [];

  // Retest P1: osoba prywatna (pusty NIP) i „Uzupełnij NIP (firma)” na zleceniu bez kontrahenta.
  {
    const f = fields as Record<string, unknown>;
    const payerAfter = ("payerContractorId" in f ? f.payerContractorId : cur.payerContractorId) as number | null | undefined;
    if (blankPayerNip) {
      /*
       * Retest 2026-11-30 runda 2 (R4): pusty NIP („osoba prywatna”) tylko dla zlecenia, które JEST osobą u źródła —
       * zgłoszenie osoby z formularza (`public_intake = osoba`) albo zlecenie już z pustym NIP-em — i które TERAZ nie ma
       * kontrahenta. Zlecenie firmy nie staje się osobą przez jednoczesne wyzerowanie NIP-u, płatnika i obiektu
       * (ani w dwóch krokach) — kartoteka `pending` nie zostaje sierotą po cichu.
       */
      const personAtSource = cur.payerNip.trim() === "" || publicIntakeKinds([cur.id]).get(cur.id) === "osoba";
      if (!personAtSource || cur.payerContractorId != null) {
        return c.json(
          {
            success: false,
            error: personAtSource
              ? "Zlecenie ma płatnika z kartoteki kontrahentów — osobą prywatną (bez NIP-u) może być tylko zlecenie bez kontrahenta, a kontrahenta nie da się odpiąć edycją zlecenia"
              : "To zlecenie firmy — NIP płatnika jest wymagany (osobą prywatną może być tylko zlecenie przyjęte jako zgłoszenie osoby prywatnej)",
            code: "PAYER_NIP_REQUIRED",
          },
          400
        );
      }
      if (payerAfter != null) {
        return c.json(
          {
            success: false,
            error: "Płatnik z kartoteki kontrahentów ma NIP — zlecenie bez NIP-u (osoba prywatna) nie może mieć kontrahenta",
            code: "PAYER_NIP_REQUIRED",
          },
          400
        );
      }
      f.payerNip = "";
    } else if (typeof f.payerNip === "string" && f.payerNip !== "" && payerAfter == null && !("payerContractorId" in f)) {
      // Zlecenie bez kontrahenta dostało NIP (np. zgłoszenie osoby okazało się firmą): NIP z kartoteki = podpinamy kontrahenta.
      const objAfter = ("objectId" in f ? f.objectId : cur.objectId) as number | null | undefined;
      const ctr = db
        .select({ id: schema.contractors.id, name: schema.contractors.name })
        .from(schema.contractors)
        .where(eq(schema.contractors.nip, f.payerNip))
        .get();
      if (ctr && objAfter == null) {
        f.payerContractorId = ctr.id;
        warnings.push(`Podpięto kontrahenta „${ctr.name}” z kartoteki (NIP ${f.payerNip})`);
      } else if (!ctr && f.payerNip !== cur.payerNip) {
        warnings.push(
          `Kontrahenta z NIP-em ${f.payerNip} nie ma w kartotece — dodaj go w Kontrahentach i zapisz zlecenie ponownie, wtedy zostanie podpięty`
        );
      }
    }
  }

  /*
   * R4 (retest 2026-11-30 runda 2, domknięcie): zlecenie z podpiętym kontrahentem albo obiektem NIE daje się od nich
   * odpiąć przez `null` w PUT — odpięcie zostawiało kartotekę `pending` (z formularza publicznego) jako sierotę, a UI
   * takiej akcji nie ma (dialog edycji odsyła te same id). Przepięcie na INNEGO kontrahenta/obiekt zostaje (API,
   * spójność płatnik = właściciel obiektu pilnuje L1 niżej); podpięcie zlecenia bez kartoteki — też (uzupełnienie NIP-u).
   */
  {
    const f = fields as Record<string, unknown>;
    const unlinkPayer = "payerContractorId" in f && f.payerContractorId == null && cur.payerContractorId != null;
    const unlinkObject = "objectId" in f && f.objectId == null && cur.objectId != null;
    if (unlinkPayer || unlinkObject) {
      const what = unlinkPayer && unlinkObject ? "kontrahenta i obiektu" : unlinkPayer ? "kontrahenta (płatnika)" : "obiektu";
      return c.json(
        {
          success: false,
          error: `Zlecenia nie można odpiąć od ${what} z kartoteki — można je przepiąć na inny wpis kartoteki albo usunąć zlecenie`,
          code: "ORDER_UNLINK_FORBIDDEN",
        },
        409
      );
    }
  }

  /*
   * Migracja 0128 (D2/D4): wdrożenie i „sam montaż”. Kwota abonamentu ≥ 0,01 zł wygrywa z „bez abonamentu” (jak przy
   * przyjęciu i w arkuszu wygranej) — wpisanie abonamentu zdejmuje oznaczenie; wyczyszczona kwota wdrożenia czyści opis.
   */
  {
    const f = fields as Record<string, unknown>;
    const monthlyAfter = ("monthlyAmount" in f ? f.monthlyAmount : cur.monthlyAmount) as number | null | undefined;
    const noSubAfter = ("noSubscription" in f ? f.noSubscription : cur.noSubscription) === true;
    if (noSubAfter && Number(monthlyAfter) >= 0.01) {
      f.noSubscription = false;
      if (!cur.noSubscription) delete f.noSubscription;
    }
    if ("setupAmount" in f && !f.setupAmount) {
      f.setupAmount = null;
      f.setupNote = null;
    }
  }

  /*
   * L1 (bughunt 2026-11-L): płatnik = kontrahent obiektu (I3) także przy EDYCJI — zmiana obiektu albo
   * płatnika przechodzi tę samą walidację co POST /orders. Sprawdzamy tylko, gdy jedno z pól faktycznie
   * się zmienia (stare zlecenie z rozjazdem nadal da się poprawić w innych polach; apply i tak odmówi).
   */
  {
    const f = fields as Record<string, unknown>;
    const objChanged = "objectId" in f && (f.objectId ?? null) !== (cur.objectId ?? null);
    const payerChanged = "payerContractorId" in f && (f.payerContractorId ?? null) !== (cur.payerContractorId ?? null);
    if (objChanged || payerChanged) {
      const objId = ("objectId" in f ? f.objectId : cur.objectId) as number | null | undefined;
      const payer = ("payerContractorId" in f ? f.payerContractorId : cur.payerContractorId) as number | null | undefined;
      const obj = objId != null ? db.select().from(schema.objects).where(eq(schema.objects.id, objId)).get() : undefined;
      if (obj && obj.contractorId !== (payer ?? null)) {
        const owner = obj.contractorId != null
          ? db.select({ name: schema.contractors.name }).from(schema.contractors).where(eq(schema.contractors.id, obj.contractorId)).get()
          : undefined;
        return c.json(
          {
            success: false,
            code: "ORDER_PAYER_NOT_OWNER",
            error: `Obiekt „${obj.name}” należy do ${owner ? `„${owner.name}”` : "innego kontrahenta"} — płatnikiem zlecenia na ten obiekt jest jego kontrahent (zmień płatnika i obiekt razem)`,
          },
          400
        );
      }
    }
  }

  /*
   * ADV-L (bughunt 2026-11-ADV-L) — MODEL „ZMIANY WARUNKÓW” ZLECENIA (jedna reguła zamiast łatek):
   *  1. Warunki = monthlyAmount, cameraCount, objectServices, rentalAmount, contractLengthMonths,
   *     serviceStartDate. „Zmiana” = inna WARTOŚĆ niż zapisana na zleceniu przed PUT, porównana po
   *     normalizacji (`orderTermsNorm`): kwoty liczbowo (grosze), daty jako daty, usługi jako ZBIÓR
   *     (+ liczba kamer okresu kamer), a puste `object_services` ≡ okresy, które OrderForm odtwarza
   *     z checkboxów „montaż kamer”/„wideo recepcja” (ADV-L1/L2). Pusta liczba kamer = brak informacji,
   *     nie zmiana (ADV-L10). Pola nieobecne w body — bez zmian.
   *  2. Tylko prawdziwa zmiana przelicza migawkę, i to wyłącznie w polach od zmienionych wejść
   *     (pozostałe zostają z migawki — także ręczne poprawki z arkusza wygranej).
   *  3. „Było” migawki jest NIENARUSZALNE (stan przy wygranej/przyjęciu, ADV-L3) — KPI „Wygrane”
   *     (`wonMonthlyGain`) liczy przyrost względem pierwotnego „było”.
   *  4. Po „Wprowadź do kartoteki” migawka pamięta OSTATNIO WPROWADZONE warunki (`applied`). Zlecenie jest
   *     „do wprowadzenia” wtedy i tylko wtedy, gdy bieżące warunki dają niepustą korektę względem nich
   *     (`correction`, data = dzień edycji, ADV-L8); powrót do wprowadzonych przywraca `applied_at`
   *     (ADV-L4). Zlecenie anulowane — stan wprowadzenia się nie zmienia.
   *  5. Ręczny koniec umowy z arkusza (`manualEnd`) przeżywa powrót kwot; wyliczony — liczy się od nowa
   *     (ADV-L5 vs L4).
   */
  const snapCur = parseOrderSnapshot(cur.serviceChanges);
  if (cur.kind === "zmiana" && "cameraCount" in fields && (fields as Record<string, unknown>).cameraCount == null && cur.cameraCount != null) {
    if (snapCur) {
      /*
       * L11 (bughunt 2026-11-L): na zleceniu ze ZMIANĄ (migawka z wygranej albo niepusta różnica przy
       * przyjęciu) liczba kamer to łączny STAN DOCELOWY — wyczyszczone pole = „bez zmiany”, rozbudowa nie
       * znika po cichu. ADV-L10: zlecenie bez migawki (serwis: „ile kamer wymienić”) — pole można wyczyścić.
       */
      delete (fields as Record<string, unknown>).cameraCount;
      // S2-4 (test S2): faktyczny stan docelowy to kamery z migawki (`after`), nie kolumna zlecenia — po wcześniejszej
      // edycji zlecenie trzymało 2, a migawka 4 (przycięta do kartoteki); tekst mówił „zostaje 2”.
      const keepCams = snapCur.after?.cameraCount ?? cur.cameraCount;
      warnings.push(`Pusta liczba kamer na zleceniu zmiany oznacza „bez zmiany” — zostaje ${keepCams} (łączny stan docelowy obiektu)`);
    }
  }

  /*
   * T1-W1: przełącznik usługi (grupa interwencyjna, wideo recepcja, montaż kamer) włączony albo wyłączony w PUT
   * zlecenia na istniejący obiekt zmienia zakres usług zlecenia tak samo jak przy przyjęciu (`orderFlagServices`).
   * Formularz wysyła już spójny zakres; to ścieżka dla klientów, które przełączają samą flagę. Bez przełączenia
   * nic się nie dzieje (ADV-L1/L2: odtworzone okresy nadal nie są zmianą).
   */
  if (cur.kind === "zmiana") {
    const f = fields as Record<string, unknown>;
    const flagOf = { gi: "interventionGroup", wideorecepcja: "videoReception", kamery: "isCameraInstallation" } as const;
    const toggled = (Object.keys(flagOf) as (keyof typeof flagOf)[]).filter(
      (k) => typeof f[flagOf[k]] === "boolean" && !!f[flagOf[k]] !== !!cur[flagOf[k]]
    );
    if (toggled.length) {
      const startDate = String((f.serviceStartDate as string | undefined) || cur.serviceStartDate || todayIso()).slice(0, 10);
      const base = orderPeriodsOf("objectServices" in f ? f.objectServices : cur.objectServices);
      let per: ObjectServiceInput[] = (base && base.length
        ? base
        : [
            ...(cur.isCameraInstallation ? [{ service: "kamery", startDate, endDate: null, cameraCount: cur.cameraCount ?? null }] : []),
            ...(cur.videoReception ? [{ service: "wideorecepcja", startDate, endDate: null }] : []),
          ]) as ObjectServiceInput[];
      for (const k of toggled) {
        const on = !!f[flagOf[k]];
        const has = per.some((p) => normalizeServiceKey(p.service) === k);
        if (on && !has) {
          per = [...per, (k === "kamery"
            ? { service: k, startDate, endDate: null, cameraCount: ((f.cameraCount as number | null | undefined) ?? cur.cameraCount) ?? null }
            : { service: k, startDate, endDate: null }) as ObjectServiceInput];
        } else if (!on && has && k !== "kamery") {
          // Wyłączony montaż kamer nie zdejmuje kamer (mogą być już na obiekcie); GI/wideorecepcja — tak.
          per = per.filter((p) => normalizeServiceKey(p.service) !== k);
        }
      }
      f.objectServices = per;
    }
  }

  const changedTerms = new Set(
    ORDER_TERM_KEYS.filter((k) => {
      if (!(k in fields)) return false;
      const v = (fields as Record<string, unknown>)[k];
      if (k === "cameraCount" && (v === null || v === undefined || v === "")) return false;   // ADV-L10
      return orderTermNorm(k, v, cur) !== orderTermNorm(k, (cur as Record<string, unknown>)[k], cur);
    })
  );
  // ADV-L1/L2: okresy odtworzone przez formularz z checkboxów przy pustym `object_services` — nie zapisujemy
  // ich (pole zostaje puste, jak przy przyjęciu), bo inaczej same zaczęłyby zakładać usługi w migawce.
  if ("objectServices" in fields && !changedTerms.has("objectServices") && cur.objectServices == null) {
    delete (fields as Record<string, unknown>).objectServices;
  }

  /*
   * S-4: podział GI/OFI zmieniony w edycji (inna kwota linii niż w bieżących warunkach zlecenia) to zmiana abonamentu —
   * przelicza migawkę jak zmiana kwoty (łączna kwota zostaje, ZDW = reszta). Ta sama kwota linii = bez zmiany.
   */
  let lineChanged = false;
  if (cur.kind === "zmiana" && cur.objectId != null && (lineIn.monthlyGi != null || lineIn.monthlyOfi != null)) {
    const objL = db.select().from(schema.objects).where(eq(schema.objects.id, cur.objectId)).get();
    const baseL = snapCur?.after ?? (objL ? objectServiceState(withContractedServiceFlags(db, objL)) : null);
    const r2 = (v: number | null | undefined) => Math.round((v ?? 0) * 100);
    lineChanged =
      !!baseL &&
      ((lineIn.monthlyGi != null && r2(lineIn.monthlyGi) !== r2(baseL.monthlyGi)) ||
        (lineIn.monthlyOfi != null && r2(lineIn.monthlyOfi) !== r2(baseL.monthlyOfi)));
    if (lineChanged) changedTerms.add("monthlyAmount");
  }

  let recomputed: { serviceChanges: string | null; appliedAt?: string | null; appliedBy?: number | null } | null = null;
  /** Wpis w dzienniku zlecenia o zmianie stanu „wprowadzone do kartoteki”. */
  let appliedLog: { oldValue: string | null; newValue: string | null; summary: string } | null = null;
  if (cur.kind === "zmiana" && changedTerms.size > 0) {
    const merged = { ...cur, ...fields } as typeof cur;
    const objId = merged.objectId;
    const snap = snapCur;
    const obj = objId != null ? db.select().from(schema.objects).where(eq(schema.objects.id, objId)).get() : undefined;
    if (obj) {
      const current = objectServiceState(withContractedServiceFlags(db, obj));
      // ADV-L3: „było” = migawka z wygranej/przyjęcia (nienaruszalne); bez migawki — bieżąca kartoteka.
      const before = snap?.before ?? current;
      const periods = orderPeriodsOf(merged.objectServices) ?? [];
      const services = periods.map((p) => normalizeServiceKey(p.service)).filter((k): k is ServiceKey => !!k);
      let cams = merged.cameraCount ?? periods.find((p) => p.service === "kamery")?.cameraCount ?? snap?.after.cameraCount ?? null;
      // R7 (ADV2B-2): liczba kamer = łączny stan docelowy; mniejsza niż „było” = bez zmiany kamer
      // (zmniejszenia robi się w kartotece obiektu) — ta sama reguła co przy przyjęciu zlecenia (I3).
      /** T1-Ś1: liczba kamer zlecenia mniejsza niż „było” — ostrzeżenie (gdy zlecenie nie było jeszcze wprowadzone). */
      let clampedCams: string | null = null;
      if (cams != null && before.services.includes("kamery") && before.cameraCount != null && cams < before.cameraCount) {
        if (changedTerms.has("cameraCount") || changedTerms.has("objectServices")) {
          clampedCams = `Liczba kamer na zleceniu (${cams}) jest mniejsza niż w kartotece (${before.cameraCount}) — zlecenie nie zmniejsza liczby kamer; zmniejszenie zrób w kartotece obiektu (zakończ okres)`;
        }
        cams = before.cameraCount;
      }
      const ch = (k: OrderTermKey) => changedTerms.has(k);
      // Linie GI/OFI ustalone przy wygranej (oferta z sekcjami „gi”/„ofi”) zostają; reszta kwoty → ZDW.
      const keepLine = (k: "monthlyGi" | "monthlyOfi") =>
        snap && (snap.before[k] ?? null) !== (snap.after[k] ?? null) ? snap.after[k] ?? null : null;
      const snapTotal = snap ? (snap.after.monthlyZdw ?? 0) + (snap.after.monthlyOfi ?? 0) + (snap.after.monthlyGi ?? 0) : null;
      // R7 (ADV2B-3): pola, których wejścia się NIE zmieniły, zostają z migawki (także ręczne poprawki z arkusza).
      const keep: ServiceState | null = snap?.after ?? null;
      const override: Partial<ServiceState> = {};
      if (keep) {
        if (!ch("cameraCount") && !ch("objectServices")) {
          override.services = keep.services;
          override.cameraCount = keep.cameraCount;
        }
        if (!ch("monthlyAmount")) {
          override.monthlyZdw = keep.monthlyZdw;
          override.monthlyOfi = keep.monthlyOfi;
          override.monthlyGi = keep.monthlyGi;
        }
        if (!ch("rentalAmount")) override.monthlyRental = keep.monthlyRental;
      }
      /*
       * Koniec umowy zmienia się przy zleceniu TYLKO razem z abonamentem (G1, `withAbonament`). Wyliczony
       * liczymy zawsze od nowa (L4: powrót kwot zdejmuje pochodne przedłużenie). ADV-L5: ręczny koniec
       * z arkusza wygranej (`manualEnd`, rozpoznany raz i trzymany w migawce) stosujemy, gdy abonament się
       * zmienia, a długość umowy i start są takie jak przy jego wpisaniu — powrót kwot go nie kasuje.
       */
      const pin = snap && "manualEnd" in snap ? snap.manualEnd ?? null : inferManualEnd(snap, cur);
      const pinApplies = !!pin && (pin.months ?? null) === (merged.contractLengthMonths ?? null) && (pin.start ?? null) === (merged.serviceStartDate ?? null);
      /*
       * Ostatnio wprowadzone warunki. ADV-L2-6: `applied_at` bez czytelnej migawki = zlecenie wprowadzone ze stanem
       * nieznanym — korekta liczy się od bieżącej kartoteki (a nie „nigdy niewprowadzone” z martwym `applied_at`).
       */
      const appliedRec: AppliedRecord | null =
        snap?.applied ??
        (cur.appliedAt
          ? snap
            ? { target: snap.after, state: snap.after, effectiveDate: snap.effectiveDate, at: cur.appliedAt, by: cur.appliedBy ?? null }
            : { target: current, state: current, effectiveDate: todayIso(), at: cur.appliedAt, by: cur.appliedBy ?? null }
          : null);
      /*
       * L4 (bughunt 2026-11, test własnościowy T1): warunek WYCZYSZCZONY na zleceniu (kwota, dzierżawa, długość umowy,
       * start → puste) = „zlecenie nie zmienia tej wartości” — tak jak pusta liczba kamer (ADV-L10). Wartość bierzemy
       * z ostatnio wprowadzonych warunków (bez wprowadzenia — z „było”), więc korekta nie niesie zmiany wyczyszczonego
       * pola, a powrót do wprowadzonych przywraca stan „wprowadzone”. Wcześniej pusta kwota brała łączną kwotę
       * z migawki (ostatnio wpisaną: korekta „400 → 1400” zostawała), a pusta dzierżawa / długość umowy — wartość
       * z „było” (korekta cofała wprowadzoną zmianę).
       */
      const unchangedBase = appliedRec?.target ?? before;
      if (ch("monthlyAmount") && merged.monthlyAmount == null && !(lineChanged && cur.monthlyAmount == null)) {
        override.monthlyZdw = unchangedBase.monthlyZdw;
        override.monthlyOfi = unchangedBase.monthlyOfi;
        override.monthlyGi = unchangedBase.monthlyGi;
      }
      if (ch("rentalAmount") && merged.rentalAmount == null) override.monthlyRental = unchangedBase.monthlyRental;
      // Bez długości umowy nie ma nowego końca umowy: zostaje ostatnio wprowadzony (bez wprowadzenia — „było”, jak dotąd).
      if (merged.contractLengthMonths == null && (ch("contractLengthMonths") || appliedRec)) override.expectedEndDate = unchangedBase.expectedEndDate;
      // Wyczyszczony start po wprowadzeniu: data zmiany wraca do tej, z którą warunki wprowadzono (koniec umowy jak wprowadzony).
      const clearedStartDate =
        ch("serviceStartDate") && !merged.serviceStartDate && appliedRec ? appliedRec.termsEffectiveDate ?? null : null;
      /*
       * ADV-L2-4: usługa już WPROWADZONA do kartoteki, której zlecenie nie ma — zlecenie jej nie wycofuje (okres
       * kończy się w kartotece obiektu, jak przy mniejszej liczbie kamer). Migawka zachowuje ją w „po zmianie”,
       * a użytkownik dostaje komunikat (to zmiana warunków, nie „powrót do wprowadzonych”).
       */
      const removedApplied =
        appliedRec && override.services === undefined
          ? appliedRec.target.services.filter((s) => !services.includes(s) && !before.services.includes(s))
          : [];
      if (removedApplied.length) services.push(...removedApplied);
      const removedLabel = removedApplied.map((s) => SERVICE_BY_KEY[s]?.label ?? s).join(", ");
      const removedWarning = removedApplied.length
        ? `Zlecenie było już wprowadzone do kartoteki — usługi wprowadzonej do kartoteki nie wycofuje się ze zlecenia (zakończ okres w kartotece obiektu): ${removedLabel}`
        : null;
      try {
        const target = {
          services,
          cameraCount: cams,
          monthlyTotal: merged.monthlyAmount ?? (snapTotal && snapTotal > 0 ? snapTotal : null),
          monthlyRental: merged.rentalAmount ?? null,
          contractMonths: merged.contractLengthMonths ?? null,
          effectiveDate: (ch("serviceStartDate") ? merged.serviceStartDate : null) || clearedStartDate || snap?.effectiveDate || merged.serviceStartDate || todayIso(),
          lineTargets: {
            monthlyGi: lineIn.monthlyGi ?? keepLine("monthlyGi"),
            monthlyOfi: lineIn.monthlyOfi ?? keepLine("monthlyOfi"),
          },
          endDatePolicy: "withAbonament" as const,
        };
        let next = computeServiceChanges(before, { ...target, override });
        if (pin && pinApplies && abonamentChangedIn(next)) {
          next = computeServiceChanges(before, { ...target, override: { ...override, expectedEndDate: pin.date } });
        }
        const base: OrderSnapshot = { ...next, objectId: snap?.objectId ?? objId, manualEnd: pin };
        // ADV-L8: korekta po wprowadzeniu obowiązuje od dnia edycji (albo od późniejszego nowego startu), nie wstecz.
        const today = todayIso();
        const corrDate = ch("serviceStartDate") && merged.serviceStartDate && merged.serviceStartDate > today ? merged.serviceStartDate : today;
        if (!appliedRec) {
          // Nigdy nie wprowadzone: pusta różnica = brak migawki (przycisk „Wprowadź” znika).
          recomputed = { serviceChanges: next.empty ? null : JSON.stringify(base) };
          if (clampedCams) warnings.push(clampedCams);
        } else if (merged.status === "cancelled") {
          /*
           * ADV-L4: anulowane zlecenie — warunki się zapisują, `applied_at` zostaje jaki był. ADV-L2-1: korektę liczymy
           * i zapisujemy jak na otwartym zleceniu; stan wprowadzenia wylicza się przy przywróceniu zlecenia
           * (`reconcileAfterUncancel`), więc zaległa zmiana nie ginie i nie zostaje martwy przycisk.
           */
          const { correction, effective } = correctionFor(next.after, appliedRec, corrDate, obj.id);
          recomputed = { serviceChanges: JSON.stringify({ ...base, applied: appliedRec, correction: effective.empty ? null : correction }) };
          warnings.push("Zlecenie jest anulowane — zmiana warunków nie zmienia stanu wprowadzenia do kartoteki");
          if (!effective.empty) warnings.push(`Po przywróceniu zlecenia zmiana będzie do wprowadzenia do kartoteki: ${correction.labels.join("; ")}`);
        } else {
          const { correction, effective, fewerCams } = correctionFor(next.after, appliedRec, corrDate, obj.id);
          if (effective.empty) {
            recomputed = {
              serviceChanges: JSON.stringify({ ...base, applied: appliedRec, correction: null }),
              appliedAt: appliedRec.at,
              appliedBy: appliedRec.by,
            };
            if (!cur.appliedAt) {
              warnings.push(
                correction.empty && !fewerCams && !removedWarning
                  ? "Warunki zlecenia wróciły do wprowadzonych do kartoteki — zlecenie znów jest oznaczone jako wprowadzone"
                  : "Bieżące warunki zlecenia niczego nie zmieniają w kartotece względem ostatniego wprowadzenia — zlecenie znów jest oznaczone jako wprowadzone"
              );
              if (removedWarning) warnings.push(removedWarning);
              appliedLog = {
                oldValue: null,
                newValue: appliedRec.at,
                summary: removedWarning
                  ? "Bieżące warunki zlecenia niczego nie zmieniają w kartotece względem ostatniego wprowadzenia — przywrócono stan „wprowadzone”"
                  : "Warunki zlecenia wróciły do wprowadzonych do kartoteki — przywrócono stan „wprowadzone”",
              };
            } else if (removedWarning) {
              warnings.push(removedWarning);
              if (fewerCams) warnings.push("Mniejszej liczby kamer nie wprowadza się ze zlecenia (zakończ okres w kartotece obiektu)");
            } else if (fewerCams) {
              warnings.push("Zlecenie było już wprowadzone do kartoteki — mniejszej liczby kamer nie wprowadza się ze zlecenia (zakończ okres w kartotece obiektu)");
            } else if (!correction.empty) {
              warnings.push(`Zlecenie było już wprowadzone do kartoteki — kartoteka ma już te warunki: ${correction.labels.join("; ")}`);
            } else if (ch("contractLengthMonths") || ch("serviceStartDate")) {
              // ADV-L9: nic nie zmniejszono — długość/start przestawiają koniec umowy tylko razem z abonamentem.
              warnings.push(
                "Zlecenie było już wprowadzone do kartoteki — długość umowy i data startu zmieniają koniec umowy w kartotece tylko razem ze zmianą abonamentu, więc kartoteka zostaje bez zmian"
              );
            }
          } else {
            recomputed = {
              serviceChanges: JSON.stringify({ ...base, applied: appliedRec, correction }),
              appliedAt: null,
              appliedBy: null,
            };
            warnings.push(`Zlecenie było już wprowadzone do kartoteki — wprowadź zmianę ponownie („Wprowadź do kartoteki”): ${correction.labels.join("; ")}`);
            if (fewerCams) warnings.push("Mniejszej liczby kamer nie wprowadza się ze zlecenia (zakończ okres w kartotece obiektu)");
            if (removedWarning) warnings.push(removedWarning);
            if (cur.appliedAt) {
              appliedLog = {
                oldValue: cur.appliedAt,
                newValue: null,
                summary: `Zmieniono warunki zlecenia po wprowadzeniu do kartoteki — do ponownego wprowadzenia: ${correction.labels.join("; ")}`,
              };
            }
          }
        }
      } catch (err) {
        if ((err as { status?: unknown }).status === 400) {
          return c.json({ success: false, error: (err as Error).message, code: "CHANGES_INVALID" }, 400);
        }
        throw err;
      }
    }
  }

  /*
   * T1-Ś4: zlecenie, które ZAŁOŻYŁO obiekt (`nowy_obiekt`), wpisało warunki do kartoteki raz, przy przyjęciu.
   * Późniejsza zmiana warunków zlecenia kartoteki nie zmienia (model L2 dotyczy zleceń `zmiana`; przebudowa
   * na „korektę do wprowadzenia” wymagałaby migawki dla nowego obiektu i zmiany KPI) — mówimy to wprost.
   */
  if (cur.kind === "nowy_obiekt" && cur.objectId != null && changedTerms.size > 0) {
    const what: Record<OrderTermKey, string> = {
      monthlyAmount: "abonament",
      cameraCount: "liczba kamer",
      objectServices: "usługi",
      rentalAmount: "dzierżawa",
      contractLengthMonths: "długość umowy",
      serviceStartDate: "start usługi",
    };
    warnings.push(
      `Kartoteka obiektu nie została zmieniona — obiekt założono z tego zlecenia przy przyjęciu, a zmiana na zleceniu (${[...changedTerms].map((k) => what[k]).join(", ")}) nie trafia do kartoteki; popraw ją w kartotece obiektu`
    );
  }

  // ADV-L2-1: przywrócenie z anulowanych bez zmiany warunków — stan wprowadzenia liczymy z bieżących warunków.
  {
    const nextStatus = (fields as Record<string, unknown>).status;
    if (!recomputed && cur.status === "cancelled" && typeof nextStatus === "string" && nextStatus !== "cancelled") {
      const rc = reconcileAfterUncancel({ ...cur, ...fields } as typeof cur);
      if (rc) {
        recomputed = rc.set;
        if (rc.log) appliedLog = rc.log;
        if (rc.pendingLabels) warnings.push(`Zlecenie przywrócone z anulowanych — zmiana do wprowadzenia do kartoteki („Wprowadź do kartoteki”): ${rc.pendingLabels.join("; ")}`);
      }
    }
  }

  const result = await db
    .update(schema.orders)
    .set({
      ...fields,
      ...(recomputed ?? {}),
      updatedAt: new Date().toISOString(),
    })
    .where(
      and(
        eq(schema.orders.id, id),
        eq(schema.orders.updatedAt, expectedUpdatedAt)
      )
    )
    .returning();

  if (result.length === 0) {
    return c.json<ApiResponse<null>>(
      {
        success: false,
        error: "Zlecenie zostało w międzyczasie zmienione przez kogoś innego — odśwież je i wprowadź zmianę ponownie",
      },
      409
    );
  }
  if (appliedLog) {
    logActivity(db, {
      entityType: "order",
      entityId: id,
      objectId: result[0].objectId ?? null,
      user: getUser(c) ?? null,
      action: "updated",
      field: "applied_at",
      oldValue: appliedLog.oldValue,
      newValue: appliedLog.newValue,
      summary: appliedLog.summary,
    });
  }

  return c.json({
    success: true,
    // S-1 (test T3-S): ostrzeżenia także W obiekcie zlecenia — ten sam kształt co POST /orders (`data.warnings`);
    // front czytał `res.data.warnings` i ostrzeżenia z edycji nie pokazywały się nigdy. Na górze zostają dla zgodności.
    data: { ...result[0], warnings },
    // L2/L11 (bughunt 2026-11-L): zawsze obecne, zwykle puste.
    warnings,
    message: "Order updated successfully",
  });
});

// Delete order
app.delete("/:id{[0-9]+}", async (c) => {
  const id = parseInt(c.req.param("id"));

  // Check if order exists
  const existing = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, id))
    .limit(1);

  if (existing.length === 0) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież listę" },
      404
    );
  }

  await db.delete(schema.orders).where(eq(schema.orders.id, id));

  return c.json<ApiResponse<null>>({
    success: true,
    message: "Order deleted successfully",
  });
});

// Update order status
app.patch("/:id{[0-9]+}/status", async (c) => {
  const id = parseInt(c.req.param("id"));
  const raw = await readJson(c);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowe dane" }, 400);
  }
  const { status: statusRaw, expectedUpdatedAt } = raw as Record<string, unknown>;

  const existing = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, id))
    .limit(1);

  if (existing.length === 0) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież listę" },
      404
    );
  }

  // Status tylko ze słownika — kolumna ma enum w schema.ts, ale SQLite go nie egzekwuje.
  let status: ReturnType<typeof parseOrderStatus>;
  try {
    status = parseOrderStatus(statusRaw);
  } catch (err) {
    if (isValidationError(err)) {
      return c.json<ApiResponse<null>>({ success: false, error: err.message }, 400);
    }
    throw err;
  }

  // Optimistic concurrency guard (see PUT /:id) — the client MUST send the
  // updatedAt it read; a missing token is rejected (428) instead of degrading
  // to eq(id), so the last-writer-wins path cannot be reached.
  if (typeof expectedUpdatedAt !== "string" || !expectedUpdatedAt) {
    return c.json<ApiResponse<null>>(
      {
        success: false,
        error: "Brak znacznika wersji zlecenia (expectedUpdatedAt) — odśwież zlecenie i spróbuj ponownie",
      },
      428
    );
  }

  // ADV-L2-1: przywrócenie z anulowanych — stan wprowadzenia z bieżących warunków zlecenia (korekta nie ginie).
  const cur = existing[0];
  const reconciled = cur.status === "cancelled" && status !== "cancelled" ? reconcileAfterUncancel({ ...cur, status }) : null;

  const result = await db
    .update(schema.orders)
    .set({
      status,
      ...(reconciled?.set ?? {}),
      updatedAt: new Date().toISOString(),
    })
    .where(
      and(
        eq(schema.orders.id, id),
        eq(schema.orders.updatedAt, expectedUpdatedAt)
      )
    )
    .returning();

  if (result.length === 0) {
    return c.json<ApiResponse<null>>(
      {
        success: false,
        error: "Zlecenie zostało w międzyczasie zmienione przez kogoś innego — odśwież je i wprowadź zmianę ponownie",
      },
      409
    );
  }

  if (reconciled?.log) {
    logActivity(db, {
      entityType: "order",
      entityId: id,
      objectId: result[0].objectId ?? null,
      user: getUser(c) ?? null,
      action: "updated",
      field: "applied_at",
      oldValue: reconciled.log.oldValue,
      newValue: reconciled.log.newValue,
      summary: reconciled.log.summary,
    });
  }

  // S-1: ten sam kształt co PUT — `data.warnings` (np. zaległa zmiana do wprowadzenia po przywróceniu z anulowanych).
  const statusWarnings = reconciled?.pendingLabels
    ? [`Zlecenie przywrócone z anulowanych — zmiana do wprowadzenia do kartoteki („Wprowadź do kartoteki”): ${reconciled.pendingLabels.join("; ")}`]
    : [];
  return c.json<ApiResponse<typeof result[0] & { warnings: string[] }>>({
    success: true,
    data: { ...result[0], warnings: statusWarnings },
    message: "Order status updated successfully",
  });
});

export default app;
