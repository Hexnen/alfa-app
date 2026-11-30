/**
 * Powiadomienie o NOWYM zleceniu na jeden dedykowany adres (docs/POCZTA-POWIADOMIENIA-2026-11-30.md).
 *
 * Decyzja właściciela (2026-11-30): „na razie tylko żeby szły na maila jednego, dedykowanego”.
 * Treść = wewnętrzna wersja maila zlecenia (`buildOrderInternalMail`, z odnośnikiem do karty),
 * temat mówi, skąd zlecenie przyszło. Do KLIENTA nic nie wychodzi automatycznie.
 *
 * Gdzie wpięte (każda droga tworzenia zlecenia woła `scheduleOrderNotification` PO zatwierdzeniu
 * transakcji — wywołanie jest synchroniczne i nic nie czeka na sieć):
 *   - `POST /api/orders`                         (origin "internal"; formularz wewnętrzny i „Nowe zlecenie”)
 *   - `POST /api/public/order-intake`            (origin "public"; firma i osoba prywatna)
 *   - `POST /api/leads/:id/win`                  (origin "lead"; wygrana z karty szansy)
 *   - `POST /api/offers/:id/accept`              (origin "offer"; akceptacja oferty w Ofertach)
 * Skrypty seedujące/importy wstawiają wiersze bezpośrednio do bazy i tej funkcji nie wołają.
 *
 * Gwarancje:
 *   - nie blokuje zapisu: wysyłka rusza w `setImmediate` po odpowiedzi, każdy błąd jest złapany;
 *   - wynik (wysłano / błąd z treścią) w dzienniku zlecenia: `activity_log` (entity_type=order,
 *     action=note_added, field=order_notify, new_value = JSON {status,to,origin,message,detail}),
 *     a technicznie także w `mail_log` (variant=notify);
 *   - DOKŁADNIE JEDNA automatyczna próba na zlecenie: zlecenie z jakimkolwiek wpisem `order_notify`
 *     (albo w trakcie wysyłki) jest pomijane; ponowienie z karty tylko, gdy ostatnia próba się nie udała
 *     (albo została przerwana), przy włączonych powiadomieniach i w ich zakresie (M4);
 *   - ŚLAD PRZED WYSYŁKĄ (M2): wpis „w toku” (`status: "pending"`) powstaje synchronicznie, zanim
 *     cokolwiek pójdzie do sieci; wynik nadpisuje TEN SAM wiersz. Gdy proces padnie w trakcie
 *     (redeploy), wpis zostaje „w toku” — przy pierwszym odczycie po restarcie (leniwie: karta
 *     zlecenia, pierwsze użycie modułu; `src/index.ts` jest poza zakresem tej poprawki) zamienia
 *     się w „nie wysłano — przerwane”, więc karta pokazuje „Ponów”;
 *   - adres bazowy linków i logo WYŁĄCZNIE z konfiguracji (`appBaseUrl`, M1) — nigdy z nagłówków
 *     żądania, które utworzyło zlecenie (formularz publiczny jest anonimowy).
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, like } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { logActivity, userLabelOf, type ActivityUser } from "../lib/activity-log.js";
import { appBaseUrl, getMailConfig, isEmail, isSmtpConfigured, type MailSettingsValues } from "../lib/mail-config.js";
import { buildOrderInternalMail, type OrderMailInput, type OrderMailOptions } from "../lib/order-mail.js";
import { sendMail } from "./mail-sender.js";

export type OrderNotifyOrigin = "internal" | "public" | "lead" | "offer";

export const ORDER_NOTIFY_FIELD = "order_notify";

export interface OrderNotifyRecord {
  /** `pending` = wysyłka w toku (wpis powstaje PRZED wysyłką, M2). */
  status: "sent" | "failed" | "pending";
  to: string;
  origin: OrderNotifyOrigin;
  /** Błąd po ludzku (tylko przy `failed`). */
  message: string | null;
  /** Surowy tekst błędu (tylko przy `failed`). */
  detail: string | null;
  /** Czas wpisu w dzienniku (UTC, „RRRR-MM-DD GG:MM:SS”). */
  at: string;
  userLabel: string | null;
  /** `true` = wysyłka nie dokończyła się (np. restart serwera) — wynik nieznany. */
  interrupted?: boolean;
}

export type OrderNotifyOutcome =
  | { ok: true; to: string }
  | { ok: false; to: string; message: string; detail: string | null };

/** Prefiks tematu — „skąd zlecenie”. */
export function notifySubjectPrefix(origin: OrderNotifyOrigin): string {
  if (origin === "public") return "Zgłoszenie od klienta";
  if (origin === "lead") return "Nowe zlecenie z szansy";
  return "Nowe zlecenie";
}

const KIND_LABEL: Record<string, string> = {
  nowy_obiekt: "nowy obiekt",
  zmiana: "zmiana usług na istniejącym obiekcie",
};

/** Akapit „skąd zlecenie” na początku powiadomienia — ten sam dla prawdziwych i testowych. */
function originNotices(order: OrderMailInput, origin: OrderNotifyOrigin): NonNullable<OrderMailOptions["notices"]> {
  if (origin === "public") {
    return [
      {
        tone: "info",
        text: "Zgłoszenie od klienta z formularza na stronie — dane wpisał klient, kwoty są do ustalenia. Sprawdź je przed realizacją.",
      },
    ];
  }
  if (origin === "lead") {
    const kind = KIND_LABEL[(order as { kind?: string | null }).kind ?? ""] ?? null;
    const offer = (order.vtoolsOfferNumber || "").trim();
    return [
      {
        tone: "info",
        text: `Zlecenie z wygranej szansy sprzedaży${kind ? ` — wdrożenie: ${kind}` : ""}${offer ? ` · oferta V-Tools ${offer}` : ""}.`,
      },
    ];
  }
  if (origin === "offer") {
    return [{ tone: "info", text: "Zlecenie z zaakceptowanej oferty." }];
  }
  return [];
}

/**
 * Treść powiadomienia — JEDYNY builder, z którego korzystają prawdziwe powiadomienia, ich
 * ponowienie i „Testowe zlecenie” z panelu admina (część B). `baseUrl` = `appBaseUrl()`;
 * pusty = mail bez linków i bez zdalnego logo (`standalone`).
 */
export function buildOrderNotifyMail(
  order: OrderMailInput,
  origin: OrderNotifyOrigin,
  baseUrl?: string,
  opts: { test?: boolean } = {}
) {
  const notices = originNotices(order, origin);
  if (opts.test) {
    notices.unshift({
      tone: "warn",
      text: "TEST — przykładowe zlecenie wysłane z Administracja → Poczta, żeby sprawdzić wygląd powiadomienia. Dane są fikcyjne, w CRM nic nie powstało.",
    });
  }
  const mail = buildOrderInternalMail(order, {
    baseUrl: baseUrl || undefined,
    standalone: true,
    notices,
    amountPlaceholder: origin === "public" ? "do ustalenia" : undefined,
    // Testowe zlecenie nie ma karty — link prowadzi do listy zleceń.
    orderPath: opts.test ? "/orders" : undefined,
  });
  const number = (order.orderNumber || "").trim();
  return {
    ...mail,
    subject: `${opts.test ? "[TEST] " : ""}${notifySubjectPrefix(origin)}${number ? ` ${number}` : ""} — ${mail.subject}`,
  };
}

// ---------------------------------------------------------------------------
// Dziennik: wpis „w toku” i jego leniwe domykanie po restarcie (M2)
// ---------------------------------------------------------------------------

/** Identyfikator tego procesu — wpis „w toku” z innym (sprzed restartu) jest na pewno osierocony. */
const BOOT_ID = randomUUID().slice(0, 8);
/** Wpis „w toku” starszy niż to — przerwany, nawet w tym samym procesie (limity SMTP to ~60 s). */
export const PENDING_STALE_MS = 3 * 60_000;
export const INTERRUPTED_MESSAGE =
  "Wysyłka została przerwana (np. restart serwera) i nie wiadomo, czy mail wyszedł — sprawdź skrzynkę albo kliknij „Ponów”.";

/** Wysyłki w toku (zlecenie → obietnica). Jeden proces backendu = jedna mapa. */
const inFlight = new Map<number, Promise<OrderNotifyOutcome | null>>();

type StoredRecord = Partial<Omit<OrderNotifyRecord, "at" | "userLabel">> & { boot?: string };

function parseStored(raw: string | null): StoredRecord {
  try {
    const v = JSON.parse(raw ?? "{}") as StoredRecord;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** „2026-11-30 10:00:00” (UTC z SQLite) → ms. */
function sqliteUtcMs(at: string): number {
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2} /.test(at) ? `${at.replace(" ", "T")}Z` : at);
  return Number.isNaN(ms) ? 0 : ms;
}

function isOrphan(orderId: number, rec: StoredRecord, createdAt: string): boolean {
  if (rec.status !== "pending" || inFlight.has(orderId)) return false;
  return rec.boot !== BOOT_ID || Date.now() - sqliteUtcMs(createdAt) > PENDING_STALE_MS;
}

/** Osierocony wpis „w toku” → „nie wysłano — przerwane” (ten sam wiersz). */
function markInterrupted(rowId: number, rec: StoredRecord, createdAt: string): void {
  const next = {
    status: "failed",
    to: rec.to ?? "",
    origin: rec.origin ?? "internal",
    message: INTERRUPTED_MESSAGE,
    detail: `Wpis „w toku” z ${createdAt} UTC bez wyniku wysyłki.`,
    interrupted: true,
  };
  db.update(schema.activityLog)
    .set({
      newValue: JSON.stringify(next),
      summary: `Nie wysłano powiadomienia o nowym zleceniu${next.to ? ` do ${next.to}` : ""}: wysyłka przerwana`,
    })
    .where(eq(schema.activityLog.id, rowId))
    .run();
}

let swept = false;
/**
 * Jednorazowo na proces: wszystkie osierocone wpisy „w toku” (sprzed restartu) → „przerwane”.
 * Wołane leniwie przy pierwszym użyciu modułu (odczyt stanu, zaplanowanie, ponowienie).
 */
export function sweepInterruptedOrderNotifications(force = false): number {
  if (swept && !force) return 0;
  swept = true;
  let n = 0;
  try {
    const rows = db
      .select()
      .from(schema.activityLog)
      .where(
        and(
          eq(schema.activityLog.entityType, "order"),
          eq(schema.activityLog.field, ORDER_NOTIFY_FIELD),
          like(schema.activityLog.newValue, '%"status":"pending"%')
        )
      )
      .all();
    for (const row of rows) {
      const rec = parseStored(row.newValue);
      if (isOrphan(row.entityId, rec, row.createdAt)) {
        markInterrupted(row.id, rec, row.createdAt);
        n++;
      }
    }
  } catch (err) {
    console.error("[order-notify] nie udało się domknąć przerwanych wysyłek", err);
  }
  return n;
}

/** Ostatni wpis powiadomienia w dzienniku zlecenia (null = nigdy nie próbowano). */
export function lastOrderNotify(orderId: number): OrderNotifyRecord | null {
  sweepInterruptedOrderNotifications();
  const row = db
    .select()
    .from(schema.activityLog)
    .where(
      and(
        eq(schema.activityLog.entityType, "order"),
        eq(schema.activityLog.entityId, orderId),
        eq(schema.activityLog.field, ORDER_NOTIFY_FIELD)
      )
    )
    .orderBy(desc(schema.activityLog.id))
    .limit(1)
    .get();
  if (!row) return null;
  let parsed = parseStored(row.newValue);
  if (isOrphan(orderId, parsed, row.createdAt)) {
    try {
      markInterrupted(row.id, parsed, row.createdAt);
    } catch (err) {
      console.error("[order-notify] nie udało się oznaczyć przerwanej wysyłki", orderId, err);
    }
    parsed = parseStored(
      db.select({ v: schema.activityLog.newValue }).from(schema.activityLog).where(eq(schema.activityLog.id, row.id)).get()?.v ?? null
    );
    if (parsed.status === "pending") parsed = { ...parsed, status: "failed", message: INTERRUPTED_MESSAGE, interrupted: true };
  }
  return {
    status: parsed.status === "sent" ? "sent" : parsed.status === "pending" ? "pending" : "failed",
    to: typeof parsed.to === "string" ? parsed.to : "",
    origin: (parsed.origin as OrderNotifyOrigin) ?? "internal",
    message: typeof parsed.message === "string" ? parsed.message : null,
    detail: typeof parsed.detail === "string" ? parsed.detail : null,
    at: row.createdAt,
    userLabel: row.userLabel ?? null,
    ...(parsed.interrupted ? { interrupted: true } : {}),
  };
}

/** Skąd zlecenie — dla ponowienia (pierwsza próba dostaje origin od wołającego). */
export function inferOrderOrigin(orderId: number, leadId: number | null | undefined): OrderNotifyOrigin {
  const pub = db
    .select({ id: schema.activityLog.id })
    .from(schema.activityLog)
    .where(
      and(
        eq(schema.activityLog.entityType, "order"),
        eq(schema.activityLog.entityId, orderId),
        eq(schema.activityLog.field, "public_intake")
      )
    )
    .limit(1)
    .get();
  if (pub) return "public";
  return leadId != null ? "lead" : "internal";
}

export function isOrderNotifyInFlight(orderId: number): boolean {
  return inFlight.has(orderId);
}

/** Wpis „w toku” — PRZED wysyłką, synchronicznie (M2). Zwraca id wiersza do nadpisania wynikiem. */
function writePending(orderId: number, objectId: number | null, to: string, origin: OrderNotifyOrigin, user: ActivityUser): number {
  return logActivity(db, {
    entityType: "order",
    entityId: orderId,
    objectId,
    user: user ?? null,
    action: "note_added",
    field: ORDER_NOTIFY_FIELD,
    newValue: JSON.stringify({ status: "pending", to, origin, message: null, detail: null, boot: BOOT_ID }),
    summary: `Wysyłam powiadomienie o nowym zleceniu${to ? ` do ${to}` : ""}…`,
  });
}

/** Właściwa wysyłka + wynik w TYM SAMYM wierszu dziennika co wpis „w toku”. Nigdy nie rzuca. */
async function deliver(
  orderId: number,
  opts: { origin: OrderNotifyOrigin; user?: ActivityUser; values?: MailSettingsValues; rowId: number }
): Promise<OrderNotifyOutcome | null> {
  const order = db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).get();
  if (!order) {
    // Zlecenie zniknęło między zapisem a wysyłką — wpis „w toku” nie może wisieć.
    try {
      db.delete(schema.activityLog).where(eq(schema.activityLog.id, opts.rowId)).run();
    } catch {
      /* wiersz i tak nie ma już czego opisywać */
    }
    return null;
  }

  const values = opts.values ?? getMailConfig().values;
  const to = (values.orderNotifyTo || "").trim();
  let outcome: OrderNotifyOutcome;

  if (!isEmail(to)) {
    outcome = { ok: false, to, message: "Nie ustawiono adresu powiadomień w Administracja → Poczta.", detail: null };
  } else {
    const smtp = isSmtpConfigured(values);
    const mail = buildOrderNotifyMail(order, opts.origin, appBaseUrl());
    const result = await sendMail({
      to: [to],
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      entityType: "order",
      entityId: orderId,
      variant: "notify",
      user: opts.user,
      ignoreSendSwitch: true,
    });
    outcome = result.ok
      ? { ok: true, to }
      : {
          ok: false,
          to,
          message: smtp.ready ? result.errorInfo.message : `Skrzynka nadawcza nie jest skonfigurowana: ${smtp.reason}.`,
          detail: result.errorInfo.detail,
        };
  }

  const record = {
    status: outcome.ok ? "sent" : "failed",
    to: outcome.to,
    origin: opts.origin,
    message: outcome.ok ? null : outcome.message,
    detail: outcome.ok ? null : outcome.detail,
  };
  try {
    db.update(schema.activityLog)
      .set({
        newValue: JSON.stringify(record),
        summary: outcome.ok
          ? `Powiadomienie o nowym zleceniu wysłane do ${outcome.to}`
          : `Nie wysłano powiadomienia o nowym zleceniu${outcome.to ? ` do ${outcome.to}` : ""}: ${outcome.message}`,
        // Wynik należy do tego, kto kliknął „Ponów” (wpis „w toku” już go ma) — tu tylko pewność.
        userId: opts.user?.id ?? null,
        userLabel: userLabelOf(opts.user ?? null),
      })
      .where(eq(schema.activityLog.id, opts.rowId))
      .run();
  } catch (err) {
    console.error("[order-notify] nie udało się zapisać wyniku w dzienniku zlecenia", orderId, err);
  }
  return outcome;
}

/**
 * Wołane przez KAŻDĄ drogę tworzenia zlecenia, po zatwierdzeniu transakcji. Synchronicznie
 * sprawdza włącznik, zakres i duplikaty i zapisuje wpis „w toku”, a wysyłkę odkłada
 * (`setImmediate`) — zapis zlecenia i odpowiedź HTTP na nic nie czekają. Zwraca obietnicę
 * (testy na nią czekają) albo null, gdy nic nie zostało zaplanowane. NIGDY nie rzuca.
 *
 * Adresu bazowego nie przyjmuje — bierze go sam z konfiguracji (M1).
 */
export function scheduleOrderNotification(
  orderId: number,
  opts: { origin: OrderNotifyOrigin }
): Promise<OrderNotifyOutcome | null> | null {
  try {
    const { values } = getMailConfig();
    if (!values.orderNotifyEnabled) return null;
    if (values.orderNotifyScope === "public" && opts.origin !== "public") return null;
    if (inFlight.has(orderId) || lastOrderNotify(orderId)) return null;
    const order = db
      .select({ id: schema.orders.id, objectId: schema.orders.objectId })
      .from(schema.orders)
      .where(eq(schema.orders.id, orderId))
      .get();
    if (!order) return null;

    const rowId = writePending(orderId, order.objectId ?? null, (values.orderNotifyTo || "").trim(), opts.origin, null);
    const p: Promise<OrderNotifyOutcome | null> = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => deliver(orderId, { origin: opts.origin, user: null, rowId }))
      .catch((err) => {
        console.error("[order-notify] błąd powiadomienia o zleceniu", orderId, err);
        return null;
      })
      .finally(() => inFlight.delete(orderId));
    inFlight.set(orderId, p);
    return p;
  } catch (err) {
    console.error("[order-notify] nie udało się zaplanować powiadomienia", orderId, err);
    return null;
  }
}

/**
 * Dlaczego „Ponów” jest niedostępne (null = można ponowić). M4: tylko zlecenie, które MIAŁO próbę
 * zakończoną niepowodzeniem albo przerwaną, przy włączonych powiadomieniach i w ich zakresie —
 * „Ponów” nie jest furtką do wysyłania powiadomień dla dowolnych starych zleceń.
 */
export function orderNotifyRetryBlock(
  orderId: number,
  last: OrderNotifyRecord | null,
  values: MailSettingsValues
): { status: 409 | 400; error: string } | null {
  if (inFlight.has(orderId) || last?.status === "pending") {
    return { status: 409, error: "Powiadomienie jest właśnie wysyłane — odśwież za chwilę" };
  }
  if (!last) return { status: 409, error: "Dla tego zlecenia nie było powiadomienia — nie ma czego ponawiać" };
  if (last.status === "sent") return { status: 409, error: `Powiadomienie już wysłano do ${last.to}` };
  if (!values.orderNotifyEnabled) {
    return { status: 409, error: "Powiadomienia o nowych zleceniach są wyłączone (Administracja → Poczta)" };
  }
  if (values.orderNotifyScope === "public" && last.origin !== "public") {
    return { status: 409, error: "Powiadomienia obejmują teraz tylko zgłoszenia od klientów — to zlecenie nie jest w zakresie" };
  }
  if (!isEmail((values.orderNotifyTo || "").trim())) {
    return { status: 400, error: "Nie ustawiono adresu powiadomień w Administracja → Poczta" };
  }
  return null;
}

/** Stan dla karty zlecenia (GET /orders/:id/notify). */
export function orderNotifyState(orderId: number) {
  const { values } = getMailConfig();
  const last = lastOrderNotify(orderId);
  const block = orderNotifyRetryBlock(orderId, last, values);
  return {
    last,
    inFlight: inFlight.has(orderId) || last?.status === "pending",
    enabled: values.orderNotifyEnabled,
    configuredTo: (values.orderNotifyTo || "").trim() || null,
    /** Powód, dla którego „Ponów” jest niedostępne (null = dostępne albo nie dotyczy). */
    retryBlocked: last?.status === "failed" ? block?.error ?? null : null,
  };
}

export type RetryResult =
  | { ok: true; outcome: OrderNotifyOutcome }
  | { ok: false; status: 404 | 409 | 400; error: string };

/**
 * Ponowienie z karty zlecenia („Nie wysłano — ponów”). Czeka na wynik (człowiek kliknął i chce
 * wiedzieć). Warunki: `orderNotifyRetryBlock`. Adres bazowy — z konfiguracji, jak pierwsza próba.
 */
export async function retryOrderNotification(orderId: number, opts: { user?: ActivityUser }): Promise<RetryResult> {
  const order = db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).get();
  if (!order) return { ok: false, status: 404, error: "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież stronę" };
  const { values } = getMailConfig();
  const last = lastOrderNotify(orderId);
  const block = orderNotifyRetryBlock(orderId, last, values);
  if (block) return { ok: false, ...block };

  const origin = last?.origin ?? inferOrderOrigin(orderId, order.leadId);
  const rowId = writePending(orderId, order.objectId ?? null, (values.orderNotifyTo || "").trim(), origin, opts.user ?? null);
  const p = deliver(orderId, { origin, user: opts.user, values, rowId })
    .catch((err) => {
      console.error("[order-notify] błąd ponowienia", orderId, err);
      return null;
    })
    .finally(() => inFlight.delete(orderId));
  inFlight.set(orderId, p);
  const outcome = await p;
  if (!outcome) return { ok: false, status: 404, error: "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież stronę" };
  return { ok: true, outcome };
}

/** TYLKO DLA TESTÓW: czeka, aż skończą się wszystkie zaplanowane wysyłki. */
export async function __waitForOrderNotifications(): Promise<void> {
  // Pętla: wysyłka może się zacząć dopiero w `setImmediate`, a w międzyczasie dojść nowe.
  for (let i = 0; i < 20 && inFlight.size > 0; i++) {
    await Promise.allSettled([...inFlight.values()]);
  }
}

/** TYLKO DLA TESTÓW: identyfikator procesu zapisywany we wpisach „w toku”. */
export const __ORDER_NOTIFY_BOOT_ID = BOOT_ID;

// ---------------------------------------------------------------------------
// Testowe zlecenie (Administracja → Poczta, część B) — zbudowane W PAMIĘCI, nic nie trafia do bazy
// ---------------------------------------------------------------------------

export const TEST_ORDER_VARIANTS = ["internal", "public", "lead"] as const;
export type TestOrderVariant = (typeof TEST_ORDER_VARIANTS)[number];

export const TEST_ORDER_VARIANT_LABELS: Record<TestOrderVariant, string> = {
  internal: "Zlecenie z biura",
  public: "Zgłoszenie od klienta",
  lead: "Zlecenie z szansy",
};

/** „RRRR-MM-DD” w czasie Warszawy, przesunięte o `days`. */
function isoDay(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Teraz w formacie SQLite (UTC) — jak `created_at` prawdziwego zlecenia. */
function sqliteNow(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

/**
 * W pełni wypełnione, WYRAŹNIE fikcyjne zlecenie (bez `id`, `objectId`, `payerContractorId` —
 * linki do kart nie prowadzą do cudzych rekordów). NIP 123-456-32-18 jest poprawny formalnie
 * (suma kontrolna), ale to powszechnie znany numer przykładowy.
 */
export function sampleTestOrder(variant: TestOrderVariant): OrderMailInput {
  const start = isoDay(14);
  const end = isoDay(14 + 3 * 365);
  const now = sqliteNow();
  const base: OrderMailInput = {
    orderNumber: "ZL-TEST-0001",
    status: "new",
    requesterName: "Jan Przykładowy",
    requesterPhone: "+48 500 000 001",
    requesterEmail: "jan.przykladowy@example.com",
    payerName: "Przykładowa Firma Sp. z o.o.",
    payerNip: "1234563218",
    payerInvoiceEmail: "faktury@przykladowa-firma.example",
    invoiceIssuer: "ALFA GROUP Sp. z o.o.",
    objectName: "Magazyn Przykładowy (TEST)",
    objectKind: "Magazyn",
    objectAddress: "ul. Przykładowa 1",
    objectCity: "Warszawa",
    objectLocationUrl: "https://www.google.com/maps?q=52.2297,21.0122",
    contactPerson: "Anna Testowa",
    contactPhone: "+48 500 000 002",
    contactEmail: "anna.testowa@example.com",
    isCameraInstallation: true,
    cameraCount: 8,
    megaphoneCount: 2,
    vtoolsOfferNumber: "VT/TEST/0001",
    internetIncluded: true,
    interventionGroup: true,
    videoReception: true,
    monthlyAmount: 1290,
    contractLengthMonths: 36,
    rentalAmount: 350,
    rentalLengthMonths: 36,
    // Migracja 0128 (D2): przykładowe wdrożenie jednorazowe — widać wiersz „Wdrożenie jednorazowo” i jego udział w sumie.
    setupAmount: 4500,
    setupNote: "wg oferty VT/TEST/0001",
    noSubscription: false,
    objectServices: [
      { service: "kamery", startDate: start, endDate: end, cameraCount: 8 },
      { service: "gi", startDate: start, endDate: end, cameraCount: null },
      { service: "wideorecepcja", startDate: start, endDate: end, cameraCount: null },
    ] as unknown as OrderMailInput["objectServices"],
    serviceStartDate: start,
    installationStartDate: isoDay(7),
    notes:
      "To jest PRZYKŁADOWE zlecenie wysłane z Administracja → Poczta, żeby sprawdzić, jak wygląda powiadomienie.\n" +
      "Montaż w godzinach 8–16, wjazd od strony rampy. Dane klienta i obiektu są fikcyjne.",
    createdAt: now,
    updatedAt: now,
  };
  if (variant === "public") {
    // Formularz publiczny nie zna kwot ani oferty — biuro uzupełnia je po rozmowie.
    return {
      ...base,
      monthlyAmount: null,
      contractLengthMonths: null,
      rentalAmount: null,
      rentalLengthMonths: null,
      setupAmount: null,
      setupNote: null,
      vtoolsOfferNumber: null,
      invoiceIssuer: null,
      megaphoneCount: null,
      installationStartDate: null,
      notes: "Proszę o kontakt w sprawie montażu kamer na magazynie. (Przykładowe zgłoszenie — dane fikcyjne.)",
    };
  }
  if (variant === "lead") {
    return { ...base, kind: "nowy_obiekt" } as OrderMailInput;
  }
  return base;
}

/** Temat + HTML + tekst testowego zlecenia — TEN SAM builder co prawdziwe powiadomienie. */
export function buildTestOrderMail(variant: TestOrderVariant) {
  return buildOrderNotifyMail(sampleTestOrder(variant), variant, appBaseUrl(), { test: true });
}
