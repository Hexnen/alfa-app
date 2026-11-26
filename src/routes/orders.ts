import { Hono } from "hono";
import { db, schema } from "../db/index.js";
import { eq, and, like, or, sql, asc, desc } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { OrderInput, ApiResponse } from "../types/index.js";
import {
  createOrderFromInput,
  ORDER_STATUSES,
  parseOrderInput,
  parseOrderPatch,
  parseOrderStatus,
} from "../services/orders.js";
import { isValidationError } from "../lib/validate.js";
import { buildOrderConfirmationMail, buildOrderInternalMail, resolveBaseUrl } from "../lib/order-mail.js";
import {
  getMailConfig,
  isEmail,
  isMailSendingReady,
  normalizeAddresses,
  parseAddressList,
} from "../lib/mail-config.js";
import { sendMail } from "../services/mail-sender.js";
import { logActivity } from "../lib/activity-log.js";
import { getUser } from "../middleware/auth.js";
import { readObjectServices, todayIso, withContractedServiceFlags } from "../lib/object-services.js";
import { normalizeServiceKey, type ServiceKey } from "../lib/service-registry.js";
import { canSeeLead } from "../lib/sales-scope.js";
import { canEdit, isAdmin } from "../lib/auth/permissions.js";
import {
  applyServiceChangesToObject,
  computeServiceChanges,
  objectServiceState,
  parseServiceChanges,
  rebaseServiceChanges,
  sameServiceState,
  serviceStateDiffLabels,
} from "../lib/lead-readiness.js";
import { createHash } from "node:crypto";
import { amountError, firstError, termDateError } from "../lib/term-limits.js";
import type { ServiceChanges, ServiceState } from "../lib/lead-readiness.js";

const app = new Hono();

/*
 * `resolveBaseUrl` (absolutny adres aplikacji dla logo i linków w mailu) mieszka
 * w src/lib/order-mail.ts — korzystają z niego także maile grup interwencyjnych.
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

  // Map results to include current contractor/object names
  const orders = results.map((r) => ({
    ...r.order,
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
app.get("/payer-objects/:contractorId", (c) => {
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
app.get("/object-services/:objectId", (c) => {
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

app.get("/:id", async (c) => {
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
      { success: false, error: "Order not found" },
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
  const serviceChanges = parseServiceChanges(row.order.serviceChanges);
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
  for (const [k, label] of lines) {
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
    out.push(`Koniec umowy wcześniej: ${b.expectedEndDate} → ${a.expectedEndDate}`);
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
  const snap = parseServiceChanges(order.serviceChanges);
  if (!snap || order.objectId == null || snap.empty) {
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
  if (snap.effectiveDate && snap.effectiveDate > today && body.confirmEarly !== true) {
    return c.json(
      {
        success: false,
        error: `Zmiana obowiązuje od ${snap.effectiveDate} — wprowadź ją do kartoteki w tym dniu albo później (dziś zmieniłaby kwoty i usługi przed terminem); wcześniejsze wprowadzenie wymaga potwierdzenia`,
        code: "APPLY_BEFORE_EFFECTIVE",
        effectiveDate: snap.effectiveDate,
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
      // I6: stan zakontraktowany z OKRESÓW (cache flag to stan „na dziś”).
      const current = objectServiceState(withContractedServiceFlags(tx, obj));
      const reasons: string[] = [];
      if (snap.objectId != null && snap.objectId !== objectId) {
        reasons.push(`Zlecenie wskazuje teraz inny obiekt niż przy wygranej („${obj.name}”)`);
      } else if (!sameServiceState(current, snap.before)) {
        reasons.push(...serviceStateDiffLabels(snap.before, current));
      }
      const changes = rebaseServiceChanges(snap, current, objectId, { sameObject: snap.objectId == null || snap.objectId === objectId });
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
      // D-7 (R3): `updated_at` — formularz zlecenia otwarty wcześniej dostanie 409 przy zapisie.
      tx.update(schema.orders).set({ appliedAt, appliedBy: user.id, updatedAt: appliedAt }).where(eq(schema.orders.id, id)).run();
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
          error: `Kartoteka obiektu zmieniła się od wygranej — sprawdź nową różnicę i potwierdź: ${result.reasons.join("; ")}`,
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
    if (st === 400 || st === 409) return c.json<ApiResponse<null>>({ success: false, error: (e as Error).message }, st);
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
app.get("/:id/mail-preview", async (c) => {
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
    return c.json<ApiResponse<null>>({ success: false, error: "Order not found" }, 404);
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
app.post("/:id/mail/send", async (c) => {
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
    return c.json<ApiResponse<null>>({ success: false, error: "Order not found" }, 404);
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
app.get("/:id/mail/log", (c) => {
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
      { success: false, error: "Failed to create order. Please try again." },
      500
    );
  }
});

// Update order
app.put("/:id", async (c) => {
  const id = parseInt(c.req.param("id"));
  const raw = await readJson(c);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowe dane" }, 400);
  }
  const { expectedUpdatedAt, ...rest } = raw as Record<string, unknown>;

  // Check if order exists
  const existing = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, id))
    .limit(1);

  if (existing.length === 0) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Order not found" },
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
        error: "Missing expectedUpdatedAt — reload the order and retry.",
      },
      428
    );
  }

  // Jawna lista pól + walidacja typów/enumów/FK — spread body do `.set()` pozwalał
  // nadpisać `id`, `orderNumber`, `createdAt` i wpisać dowolny tekst w `status`.
  // Flagi tworzenia (`createContractor`, `createObject`, `contractor*`, `object*`)
  // z formularza edycji są ignorowane — PUT nie zakłada nowych kartotek.
  let fields: ReturnType<typeof parseOrderPatch>;
  try {
    fields = parseOrderPatch(rest);
  } catch (err) {
    if (isValidationError(err)) {
      return c.json<ApiResponse<null>>({ success: false, error: err.message }, 400);
    }
    throw err;
  }

  /*
   * I1 (bughunt 2026-11): zlecenie „zmiana” jeszcze NIE wprowadzone do kartoteki — edycja kwoty,
   * kamer, zakresu usług, dzierżawy, długości umowy albo daty startu przelicza migawkę „było → będzie”
   * (inaczej „Wprowadź do kartoteki” wpisywało stan z wygranej, a zlecenie/mail mówiły co innego).
   * „Było” zostaje z migawki (stan obiektu przy wygranej/przyjęciu — reguły 409 SNAPSHOT_STALE bez
   * zmian); bez migawki (sprzedaż jednorazowa) — bieżący stan obiektu.
   */
  const cur = existing[0];
  const TERM_KEYS = ["monthlyAmount", "cameraCount", "objectServices", "rentalAmount", "contractLengthMonths", "serviceStartDate"] as const;
  /*
   * R7 (ADV2B-2/3): przeliczamy tylko przy REALNEJ zmianie wartości (OrderForm zawsze wysyła pełny
   * payload — sama obecność klucza to nie zmiana). Poprawka telefonu czy notatki nie rusza migawki.
   */
  const termNorm = (k: (typeof TERM_KEYS)[number], v: unknown): string => {
    if (v === undefined || v === null || v === "") return "null";
    if (k === "objectServices") {
      const arr = typeof v === "string" ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v;
      if (!Array.isArray(arr)) return "null";
      return JSON.stringify(
        (arr as { service?: unknown; startDate?: unknown; endDate?: unknown; cameraCount?: unknown }[]).map((p) => [
          p.service ?? null, p.startDate ?? null, p.endDate ?? null, p.cameraCount ?? null,
        ])
      );
    }
    if (typeof v === "number") return String(Math.round(v * 100) / 100);
    return String(v);
  };
  const changedTerms = new Set(
    TERM_KEYS.filter((k) => k in fields && termNorm(k, (fields as Record<string, unknown>)[k]) !== termNorm(k, (cur as Record<string, unknown>)[k]))
  );
  let recomputed: { serviceChanges: string | null } | null = null;
  if (cur.kind === "zmiana" && !cur.appliedAt && changedTerms.size > 0) {
    const merged = { ...cur, ...fields } as typeof cur;
    const objId = merged.objectId;
    const snap = parseServiceChanges(cur.serviceChanges);
    const obj = objId != null ? db.select().from(schema.objects).where(eq(schema.objects.id, objId)).get() : undefined;
    if (obj) {
      const before = snap?.before ?? objectServiceState(withContractedServiceFlags(db, obj));
      const rawSvc = typeof merged.objectServices === "string" ? JSON.parse(merged.objectServices) : merged.objectServices;
      const periods = Array.isArray(rawSvc) ? (rawSvc as { service: string; cameraCount?: number | null }[]) : [];
      const services = periods.map((p) => normalizeServiceKey(p.service)).filter((k): k is ServiceKey => !!k);
      let cams = merged.cameraCount ?? periods.find((p) => p.service === "kamery")?.cameraCount ?? snap?.after.cameraCount ?? null;
      // R7 (ADV2B-2): ta sama reguła co przy przyjęciu zlecenia (I3, `createOrderInTransactionSync`):
      // liczba kamer na zleceniu = łączny stan docelowy; mniejsza niż w kartotece („montaż 4 kamer”
      // na obiekcie z 8) = bez zmiany kamer, nie 400. Zmniejszenia robi się w kartotece obiektu.
      if (cams != null && before.services.includes("kamery") && before.cameraCount != null && cams < before.cameraCount) {
        cams = before.cameraCount;
      }
      // Linie GI/OFI ustalone przy wygranej (oferta z sekcjami „gi”/„ofi”) zostają; reszta kwoty → ZDW.
      const keepLine = (k: "monthlyGi" | "monthlyOfi") =>
        snap && (snap.before[k] ?? null) !== (snap.after[k] ?? null) ? snap.after[k] ?? null : null;
      const snapTotal = snap ? (snap.after.monthlyZdw ?? 0) + (snap.after.monthlyOfi ?? 0) + (snap.after.monthlyGi ?? 0) : null;
      /*
       * R7 (ADV2B-3): pola migawki, których wejścia się NIE zmieniły, zostają z migawki — także ręczne
       * poprawki biura z arkusza wygranej (dzierżawa, koniec umowy, linie). Przeliczamy tylko pola
       * pochodne od faktycznie zmienionych wejść.
       */
      const override: Partial<ServiceState> = {};
      if (snap) {
        const ch = (k: (typeof TERM_KEYS)[number]) => changedTerms.has(k);
        if (!ch("cameraCount") && !ch("objectServices")) {
          override.services = snap.after.services;
          override.cameraCount = snap.after.cameraCount;
        }
        if (!ch("monthlyAmount")) {
          override.monthlyZdw = snap.after.monthlyZdw;
          override.monthlyOfi = snap.after.monthlyOfi;
          override.monthlyGi = snap.after.monthlyGi;
        }
        if (!ch("rentalAmount")) override.monthlyRental = snap.after.monthlyRental;
        // Koniec umowy zależy od długości umowy i daty startu. Gdy migawka już go zmieniała (wyliczony
        // albo poprawiony ręcznie), a te wejścia stoją — zostaje z migawki.
        if (!ch("contractLengthMonths") && !ch("serviceStartDate") && (snap.after.expectedEndDate ?? null) !== (snap.before.expectedEndDate ?? null)) {
          override.expectedEndDate = snap.after.expectedEndDate;
        }
      }
      try {
        const ch = computeServiceChanges(before, {
          services,
          cameraCount: cams,
          monthlyTotal: merged.monthlyAmount ?? (snapTotal && snapTotal > 0 ? snapTotal : null),
          monthlyRental: merged.rentalAmount ?? null,
          contractMonths: merged.contractLengthMonths ?? null,
          effectiveDate: (changedTerms.has("serviceStartDate") ? merged.serviceStartDate : null) || snap?.effectiveDate || merged.serviceStartDate || todayIso(),
          lineTargets: { monthlyGi: keepLine("monthlyGi"), monthlyOfi: keepLine("monthlyOfi") },
          endDatePolicy: "withAbonament",
          override,
        });
        recomputed = { serviceChanges: ch.empty ? null : JSON.stringify({ ...ch, objectId: snap?.objectId ?? objId }) };
      } catch (err) {
        if ((err as { status?: unknown }).status === 400) {
          return c.json({ success: false, error: (err as Error).message, code: "CHANGES_INVALID" }, 400);
        }
        throw err;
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
        error: "Order was modified by someone else. Please reload and retry.",
      },
      409
    );
  }

  return c.json<ApiResponse<typeof result[0]>>({
    success: true,
    data: result[0],
    message: "Order updated successfully",
  });
});

// Delete order
app.delete("/:id", async (c) => {
  const id = parseInt(c.req.param("id"));

  // Check if order exists
  const existing = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, id))
    .limit(1);

  if (existing.length === 0) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Order not found" },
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
app.patch("/:id/status", async (c) => {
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
      { success: false, error: "Order not found" },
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
        error: "Missing expectedUpdatedAt — reload the order and retry.",
      },
      428
    );
  }

  const result = await db
    .update(schema.orders)
    .set({
      status,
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
        error: "Order was modified by someone else. Please reload and retry.",
      },
      409
    );
  }

  return c.json<ApiResponse<typeof result[0]>>({
    success: true,
    data: result[0],
    message: "Order status updated successfully",
  });
});

export default app;
