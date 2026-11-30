import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { db, schema, sqliteRaw } from "../db/index.js";
import { and, eq, gte, sql } from "drizzle-orm";
import type { ObjectServiceInput, OrderInput, ApiResponse } from "../types/index.js";
import { normalizeNIP, validateNIP } from "../utils/nip.js";
import { createOrderFromInput, createPublicPrivatePersonOrder, parseOrderInput } from "../services/orders.js";
import { lookupCompanyByNip, isMfError } from "../lib/mf-whitelist.js";
import { createRateLimiter, clientIp } from "../lib/rate-limit.js";
import { isValidationError } from "../lib/validate.js";
import { parseAllowedMapsUrl, publicLocationUrl } from "../lib/maps-url.js";
import { flagsFromServices, isoPlusDays, legacyObjectType, todayIso } from "../lib/object-services.js";
import { maxStartDate } from "../lib/term-limits.js";
import { plDate } from "../lib/lead-readiness.js";
import { logActivity } from "../lib/activity-log.js";
import {
  HARD_BOT_TOKEN_REASONS,
  HONEYPOT_FIELD,
  MIN_FILL_MS,
  PUBLIC_FORM_LIMITS,
  PUBLIC_INTAKE_REJECTED_CODE,
  PUBLIC_INTAKE_TOO_EARLY_CODE,
  PUBLIC_INTAKE_TOO_EARLY_MESSAGE,
  TOKEN_TTL_MS,
  __resetFormTokens,
  checkFormToken,
  consumeFormToken,
  contentTag,
  ipTag,
  issueFormToken,
  junkReason,
  logRejection,
  nonceTag,
  notesLinksError,
  rejectionMessage,
} from "../lib/public-intake-guard.js";
import { publicFormCompany, publicFormRodo } from "../lib/public-form-rodo.js";
import { scheduleOrderNotification } from "../services/order-notify.js";

const app = new Hono();

/**
 * Limit ciała dla CAŁEGO /public: formularz ZDW z uwagami to kilka KB, link do
 * mapy — kilkaset bajtów. 64 KB to zapas z dużym marginesem, a bez sufitu anonim
 * mógł wysyłać megabajty JSON-u do sparsowania. 413 zamiast domyślnego tekstu.
 */
app.use(
  "*",
  bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) =>
      c.json<ApiResponse<null>>(
        { success: false, error: "Dane formularza są zbyt duże" },
        413
      ),
  })
);

/**
 * Pola przyjmowane z formularza na stronie (anonimowego). Podzbiór `OrderInput` — WYŁĄCZNIE to, co klient wie
 * i ma podać: kim jest (firma z NIP-em albo osoba), kontakt, adres obiektu, czego potrzebuje (montaż kamer
 * z orientacyjną liczbą, wideorecepcja, grupa interwencyjna), od kiedy, uwagi i mail do faktur.
 *
 * Formularz publiczny 2026-11-30 (decyzja D3, docs/FORMULARZ-PUBLICZNY-2026-11-30.md): pola WEWNĘTRZNE
 * (`PUBLIC_INTERNAL_FIELDS` niżej — kwoty, długość umowy, dzierżawa, nr oferty V-Tools, wystawca faktury,
 * megafony, „internet w cenie”, okresy usług) wypadły z listy. Wysłane wprost (curl) lądują w koszu PRZED
 * walidacją — nie trafią ani do zlecenia, ani do obiektu, ani do kontrahenta. Uzupełnia je biuro w karcie zlecenia.
 * Polityka powiązania z CRM (status, tworzenie obiektu, kontrahent) jest WYMUSZANA po stronie serwera.
 */
const PUBLIC_INTAKE_FIELDS = [
  "requesterName",
  "requesterPhone",
  "requesterEmail",
  "payerName",
  "payerNip",
  "payerInvoiceEmail",
  "isCameraInstallation",
  "interventionGroup",
  "videoReception",
  "cameraCount",
  "objectName",
  "objectKind",
  "objectAddress",
  "objectCity",
  "objectLocationUrl",
  "contactPerson",
  "contactPhone",
  "contactEmail",
  "serviceStartDate",
  "installationStartDate",
  "notes",
  // A8 (ankieta 2026-11-28): siedziba z wykazu VAT — trafia WYŁĄCZNIE do nowo zakładanego kontrahenta
  // (istniejący NIP jest podpinany niżej bez zmian w kartotece). Mail kontrahenta = mail do faktur (serwer).
  "contractorAddress",
  "contractorCity",
  "contractorPostalCode",
] as const;

/** Pola wewnętrzne (wiedza i decyzje biura) — z formularza publicznego zawsze ignorowane. Lista do testów i dokumentacji. */
export const PUBLIC_INTERNAL_FIELDS = [
  "monthlyAmount",
  "monthlyGi",
  "monthlyOfi",
  "contractLengthMonths",
  "rentalAmount",
  "rentalLengthMonths",
  // Migracja 0128: wdrożenie jednorazowo i „sam montaż, bez abonamentu” — ustala biuro.
  "setupAmount",
  "setupNote",
  "noSubscription",
  "vtoolsOfferNumber",
  "invoiceIssuer",
  "megaphoneCount",
  "internetIncluded",
  "objectServices",
  "contractorEmail",
  "contractorPhone",
  "contractorContactPerson",
  "salespersonId",
  "leadId",
  "status",
  "objectId",
  "payerContractorId",
  "createObject",
  "createContractor",
  "objectInstallationType",
] as const;

/**
 * I10 (bughunt 2026-11): usługi, o które formularz publiczny PYTA (montaż kamer z liczbą,
 * wideorecepcja). Reszta słownika (SSWiN, OFI, GI, KD, wideoweryfikacja) to decyzja
 * biura po weryfikacji, nie anonimowego zgłoszenia — inaczej obiekt `pending` dostawał
 * GI/OFI z kwotą w złej linii.
 */
const PUBLIC_SERVICE_KEYS = new Set(["kamery", "wideorecepcja"]);

/**
 * I10: najdalej tyle dni WSTECZ może sięgać data startu w zgłoszeniu publicznym. Klient
 * zgłaszający usługę „od tygodnia” (montaż już był, papiery idą po fakcie) to normalna
 * sytuacja; start sprzed miesiąca i więcej to literówka albo nadużycie — 400.
 */
const PUBLIC_START_MAX_DAYS_BACK = 30;

/** Retest runda 2 (R3): komunikat mówi, CO wkleić (link z Map albo współrzędne), a nie tylko „zły link”. */
const PUBLIC_LOCATION_ERROR =
  "Link do lokalizacji: wklej link z Map Google (Udostępnij → Kopiuj link) albo współrzędne (np. 52.2297, 21.0122) — możesz też zostawić pole puste";

/** I10: walidacja dat i usług zgłoszenia publicznego — komunikat błędu z kodem albo null. */
function publicIntakeError(input: OrderInput, today = todayIso()): { error: string; code: string } | null {
  const minStart = isoPlusDays(today, -PUBLIC_START_MAX_DAYS_BACK);
  const maxStart = maxStartDate(today);
  const dateErr = (v: string | null | undefined, label: string) => {
    if (!v) return null;
    if (v < minStart) {
      // R8 (retest ankiety 2026-11-28): data w komunikacie po polsku (dd.mm.rrrr) — front blokuje tym samym brzmieniem.
      return { error: `${label}: najwcześniej ${plDate(minStart)} (maks. ${PUBLIC_START_MAX_DAYS_BACK} dni wstecz)`, code: "PUBLIC_DATE_OUT_OF_RANGE" };
    }
    if (v > maxStart) return { error: `${label}: najpóźniej ${plDate(maxStart)}`, code: "PUBLIC_DATE_OUT_OF_RANGE" };
    return null;
  };
  const head = dateErr(input.serviceStartDate, "Data rozpoczęcia usługi") ?? dateErr(input.installationStartDate, "Data rozpoczęcia montażu");
  if (head) return head;
  /*
   * Hipoteza retestu 2026-11-30: link do lokalizacji ze strony przyjmował dowolny `https://` (np. obcą stronę, która
   * potem wisi jako link na karcie obiektu). Formularz publiczny daje pinezkę Map Google — tylko takie linki.
   */
  // Retest runda 2 (R3): wąska reguła (host + ścieżka Map) — `publicLocationUrl`; wartość jest już znormalizowana w trasie.
  if (input.objectLocationUrl && !publicLocationUrl(input.objectLocationUrl)) {
    return { error: PUBLIC_LOCATION_ERROR, code: "PUBLIC_LOCATION_URL" };
  }
  // Retest P2: za dużo linków w uwagach — błąd pola, nie odmowa antyspamowa.
  const linksErr = notesLinksError(input.notes);
  if (linksErr) return { error: linksErr, code: "PUBLIC_NOTES_LINKS" };
  for (const p of input.objectServices ?? []) {
    if (!PUBLIC_SERVICE_KEYS.has(p.service)) {
      return { error: "Formularz przyjmuje wyłącznie usługi: kamery i wideorecepcja — resztę ustala biuro", code: "PUBLIC_SERVICE_NOT_ALLOWED" };
    }
    if (p.endDate) return { error: "Okres usługi w zgłoszeniu nie może mieć daty końca", code: "PUBLIC_DATE_OUT_OF_RANGE" };
    const e = dateErr(p.startDate, "Start usługi");
    if (e) return e;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Wyszukiwarka firm dla formularza publicznego
// ---------------------------------------------------------------------------

/**
 * Limit per IP: 5 zapytań na 5 minut. Wypełniając formularz, człowiek sprawdza
 * jeden NIP (rzadziej dwa) — pięć prób z zapasem starcza, a bot nie zdąży
 * przemielić wykazu MF spod naszego adresu.
 */
const publicLookupPerIp = createRateLimiter({ limit: 5, windowMs: 5 * 60_000 });

/**
 * Limit globalny dla całej trasy. `X-Forwarded-For` da się podrobić, więc sam
 * limit per IP nie zatrzymałby uporczywego bota — ten sufit zatrzyma.
 */
const publicLookupGlobal = createRateLimiter({ limit: 120, windowMs: 5 * 60_000 });

// Dane firmy po NIP z wykazu VAT MF — dla anonimowego formularza ZDW.
// Bez autoryzacji (trasa montowana przed requireAuth), więc mocno limitowana.
app.get("/company-lookup/nip/:nip", async (c) => {
  const nip = normalizeNIP(c.req.param("nip"));

  // Walidacja przed limitem: literówka w NIP-ie nie może zjadać puli zapytań.
  if (!validateNIP(nip)) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nieprawidłowy NIP (błędna suma kontrolna)" },
      400
    );
  }

  if (!publicLookupPerIp.check(clientIp(c)) || !publicLookupGlobal.check("all")) {
    return c.json<ApiResponse<null>>(
      {
        success: false,
        error: "Za dużo zapytań do wykazu firm — spróbuj ponownie za kilka minut",
      },
      429
    );
  }

  const result = await lookupCompanyByNip(nip);

  if (isMfError(result)) {
    return c.json<ApiResponse<null>>({ success: false, error: result.error }, 502);
  }

  // Formularz publiczny dostaje tylko to, co potrzebne do wypełnienia pól —
  // rachunków bankowych i danych rejestrowych nie ma po co wystawiać anonimowo.
  const company = result.company
    ? {
        nip: result.company.nip,
        name: result.company.name,
        address: result.company.address,
        postalCode: result.company.postalCode,
        city: result.company.city,
        statusVat: result.company.statusVat,
        date: result.company.date,
      }
    : null;

  return c.json<ApiResponse<{ found: boolean; company: typeof company }>>({
    success: true,
    data: { found: result.found, company },
  });
});

// ---------------------------------------------------------------------------
// Przyjęcie zlecenia z publicznego formularza ZDW
// ---------------------------------------------------------------------------

/**
 * LIMITY (retest P3, 2026-11-30; progi z env — `PUBLIC_FORM_LIMITS`, docs/FORMULARZ-PUBLICZNY-2026-11-30.md).
 *
 *  - Per IP (domyślnie 10/h) — GŁÓWNY hamulec. Liczą się przyjęte zgłoszenia i odmowy ewidentnie botowe
 *    (pułapka, znacznik, link w nazwie); błąd walidacji danych NIE zjada limitu.
 *  - Globalny NIE wyłącza formularza wszystkim: po `cautionPerHour` przyjętych zgłoszeniach na godzinę włącza się
 *    „podwyższona ostrożność” (minimalny czas wypełniania `cautionMinFillMs` zamiast 8 s) i ostrzeżenie dla admina.
 *    Twardy sufit `hardPerHour` (domyślnie 2000/h) chroni bazę przed zalewem z botnetu — odmowa z kontaktem do biura.
 *  - Wydanie znacznika — tylko per IP (30 / 10 min); limit globalny znaczników zniknął (wydanie HMAC jest tanie,
 *    a globalny sufit pozwalał ~34 adresom zablokować otwieranie formularza wszystkim).
 */
const HOUR_MS = 60 * 60_000;
/** Progi w użyciu — `PUBLIC_FORM_LIMITS` z env; testy podmieniają je przez `__setPublicIntakeLimits`. */
let LIM: { -readonly [K in keyof typeof PUBLIC_FORM_LIMITS]: number } = { ...PUBLIC_FORM_LIMITS };
let intakePerIp = createRateLimiter({ limit: LIM.perIpPerHour, windowMs: HOUR_MS });
let intakeCaution = createRateLimiter({ limit: LIM.cautionPerHour, windowMs: HOUR_MS });
let intakeHard = createRateLimiter({ limit: LIM.hardPerHour, windowMs: HOUR_MS });
let startPerIp = createRateLimiter({ limit: LIM.startPerIpPer10Min, windowMs: 10 * 60_000 });
/** Retest runda 2 (R7): luźny limit „szumu” per IP (błędy walidacji, duplikaty, „za wcześnie”, wygasły znacznik). */
let intakeNoise = createRateLimiter({ limit: LIM.noisePerIpPer10Min, windowMs: 10 * 60_000 });

/** Tylko testy: inne progi limitów (i wyzerowane liczniki); bez argumentu — progi z env. */
export function __setPublicIntakeLimits(over: Partial<typeof LIM> = {}): void {
  LIM = { ...PUBLIC_FORM_LIMITS, ...over };
  intakePerIp = createRateLimiter({ limit: LIM.perIpPerHour, windowMs: HOUR_MS });
  intakeCaution = createRateLimiter({ limit: LIM.cautionPerHour, windowMs: HOUR_MS });
  intakeHard = createRateLimiter({ limit: LIM.hardPerHour, windowMs: HOUR_MS });
  startPerIp = createRateLimiter({ limit: LIM.startPerIpPer10Min, windowMs: 10 * 60_000 });
  intakeNoise = createRateLimiter({ limit: LIM.noisePerIpPer10Min, windowMs: 10 * 60_000 });
  warnState.clear();
}

/** Tryb podwyższonej ostrożności: globalna liczba przyjętych zgłoszeń w tej godzinie przekroczyła próg. */
function cautionActive(): boolean {
  return intakeCaution.remaining("all") === 0;
}

/** Stan obciążenia formularza dla panelu admina (Administracja → Firma → „Formularz zgłoszeń na stronie”). */
export function publicIntakeLoad() {
  return {
    caution: cautionActive(),
    limits: { ...LIM, minFillMs: MIN_FILL_MS },
  };
}

/*
 * OSTRZEŻENIA DLA ADMINA (retest P3) — bez nowych tabel: wpis w `activity_log` (`entity_type = public_form`),
 * czytany przez `GET /admin/company/public-form-status`. Najwyżej jeden wpis danego rodzaju na 15 minut (bot nie
 * zaleje dziennika); liczba pominiętych zdarzeń trafia do następnego wpisu.
 */
const WARN_EVERY_MS = 15 * 60_000;
const warnState = new Map<string, { at: number; suppressed: number }>();
function publicFormWarning(kind: string, summary: string): void {
  const now = Date.now();
  const st = warnState.get(kind);
  if (st && now - st.at < WARN_EVERY_MS) {
    st.suppressed++;
    return;
  }
  const extra = st && st.suppressed > 0 ? ` (od poprzedniego wpisu jeszcze ${st.suppressed} takich zdarzeń)` : "";
  warnState.set(kind, { at: now, suppressed: 0 });
  console.warn(`[public-intake] OSTRZEŻENIE ${kind}: ${summary}`);
  try {
    logActivity(db, { entityType: "public_form", entityId: 0, user: null, action: "created", field: kind, summary: summary + extra });
  } catch (err) {
    console.error("[public-intake] nie udało się zapisać ostrzeżenia:", err);
  }
}

/** Tylko testy: zeruje liczniki limitów zgłoszeń, zużyte znaczniki (w pamięci) i dławik ostrzeżeń. */
export function __resetPublicIntakeLimits(): void {
  intakePerIp.reset();
  intakeCaution.reset();
  intakeHard.reset();
  startPerIp.reset();
  intakeNoise.reset();
  warnState.clear();
  inflight.clear();
  __resetFormTokens();
}

/** Klucz porównania nazwy obiektu: bez wielkości liter i nadmiarowych odstępów. */
function dedupObjectKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * MOŻLIWY duplikat (retest P4): to samo miejsce od tej samej firmy (NIP) albo osoby (telefon/e-mail) w ciągu 24 h.
 * Od 2026-11-30 to TYLKO adnotacja w dzienniku nowego zlecenia dla biura — zgłoszenie o innej treści zawsze tworzy
 * nowe zlecenie, a odpowiedź publiczna nigdy nie zwraca numeru innego zgłoszenia.
 */
function findPossibleDuplicate(nip: string, objectName: string, person?: { phone: string; email: string }) {
  const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString().replace("T", " ").slice(0, 19);
  const rows = db
    .select({
      id: schema.orders.id,
      orderNumber: schema.orders.orderNumber,
      objectName: schema.orders.objectName,
      requesterPhone: schema.orders.requesterPhone,
      requesterEmail: schema.orders.requesterEmail,
    })
    .from(schema.orders)
    .where(
      and(
        eq(schema.orders.payerNip, nip),
        // `created_at` to `datetime('now')` (UTC, „YYYY-MM-DD HH:MM:SS") — porównanie tekstowe działa.
        gte(schema.orders.createdAt, since),
        sql`${schema.orders.status} <> 'cancelled'`
      )
    )
    .all();
  const key = dedupObjectKey(objectName);
  const digits = (v: string) => v.replace(/\D/g, "");
  return (
    rows.find(
      (r) =>
        dedupObjectKey(r.objectName) === key &&
        (!person ||
          (digits(r.requesterPhone) !== "" && digits(r.requesterPhone) === digits(person.phone)) ||
          r.requesterEmail.trim().toLowerCase() === person.email.trim().toLowerCase())
    ) ?? null
  );
}

/*
 * PONOWIENIE TEGO SAMEGO ZGŁOSZENIA (retest P4 + P9). Każde przyjęte zgłoszenie zapisuje w dzienniku zlecenia wpis
 * `field = public_intake_token`, `new_value = "n:<skrót znacznika>;c:<skrót treści>"`. Na tej podstawie:
 *  - ten sam znacznik + ta sama treść (podwójne kliknięcie, ponowienie po błędzie sieci) → 200 i numer TEGO zgłoszenia;
 *  - ten sam znacznik + INNA treść → ogólna odmowa (znacznik jednorazowy — także po restarcie serwera, P9);
 *  - nowy znacznik + identyczna treść w ciągu `SAME_CONTENT_WINDOW_MS` (odświeżenie po wysłaniu) → numer tego zgłoszenia.
 * Numer wraca wyłącznie do kogoś, kto wysłał identyczną treść albo ma ten sam znacznik — nic cudzego nie wycieka.
 */
const TOKEN_LOG_FIELD = "public_intake_token";
const SAME_CONTENT_WINDOW_MS = 15 * 60_000;

/*
 * Retest runda 2 (R7): zapytanie MUSI iść indeksem `activity_log_created_at_idx` (okno czasowe), a nie
 * `activity_log_entity_idx (entity_type)` — ten drugi skanował CAŁY dziennik zleceń (213 ms przy 500 tys. wpisów,
 * synchronicznie, przy KAŻDYM zgłoszeniu ×2). Jednoargumentowy `+` przy `entity_type`/`field` wyłącza ich indeksy
 * w planerze SQLite, więc zostaje tylko zakres po `created_at` (25 h dla znacznika, 15 min dla treści).
 * Plan i pomiar: docs/RETEST-2026-11-30-RUNDA2.md, „Naprawy”, R7. Bez nowego indeksu (= bez migracji).
 */
const findIntakeByTagStmt = sqliteRaw.prepare(
  `SELECT entity_id AS orderId, new_value AS value FROM activity_log
    WHERE created_at >= ? AND +entity_type = 'order' AND +field = ? AND new_value LIKE ?
    ORDER BY id DESC LIMIT 1`
);
function findIntakeByTag(kind: "n" | "c", tag: string, windowMs: number): { orderId: number; value: string } | null {
  const since = new Date(Date.now() - windowMs).toISOString().replace("T", " ").slice(0, 19);
  const row = findIntakeByTagStmt.get(since, TOKEN_LOG_FIELD, `%${kind}:${tag}%`) as { orderId: number; value: string | null } | undefined;
  return row ? { orderId: row.orderId, value: row.value ?? "" } : null;
}

/** Retest runda 2 (R5): czy zlecenie `orderId` zapisało tę samą treść zgłoszenia (skrót `c:` we wpisie znacznika). */
function sameContentAs(orderId: number, cTag: string): boolean {
  const row = db
    .select({ v: schema.activityLog.newValue })
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, "order"), eq(schema.activityLog.entityId, orderId), eq(schema.activityLog.field, TOKEN_LOG_FIELD)))
    .get();
  return !!row?.v && row.v.includes(`c:${cTag}`);
}

const orderNumberOf = (id: number) =>
  db.select({ n: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, id)).get()?.n ?? null;

/**
 * Zgłoszenia w trakcie zapisu (klucz: `nonce`) — wyścig równoległych żądań z tym samym znacznikiem: drugie czeka na
 * pierwsze i dostaje jego numer (ta sama treść) albo odmowę (inna treść). Wpis znika po zapisie.
 */
const inflight = new Map<string, { cTag: string; done: Promise<string | null> }>();

/** Telefon i e-mail biura z ustawień formularza (puste = null). */
function officeContact(): { phone: string | null; email: string | null } {
  const company = publicFormCompany();
  return { phone: company.phone || null, email: company.contactEmail || null };
}

/**
 * Ogólna odmowa (antyspam) — ten sam komunikat dla każdej reguły; powód tylko w logu serwera.
 * Retest runda 2 (R6): telefon/e-mail biura raz, w treści; bez nich — bez „zadzwoń do nas” bez numeru.
 */
function rejected(status: 400 | 429) {
  const contact = officeContact();
  return new Response(
    JSON.stringify({ success: false, error: rejectionMessage("za chwilę", contact), code: PUBLIC_INTAKE_REJECTED_CODE, contact }),
    { status, headers: { "Content-Type": "application/json; charset=UTF-8" } }
  );
}

/**
 * Odmowa z LIMITU (retest P3): klient dostaje drogę wyjścia — telefon i e-mail biura z ustawień
 * (Administracja → Firma → „Formularz zgłoszeń na stronie”), także w polu `contact` dla frontu.
 * Retest runda 2 (R6): „…spróbuj ponownie za godzinę albo zadzwoń: X lub napisz: Y.” — bez kontaktu sam termin.
 */
function rateLimited(when = "za godzinę") {
  const contact = officeContact();
  return new Response(
    JSON.stringify({ success: false, error: rejectionMessage(when, contact), code: PUBLIC_INTAKE_REJECTED_CODE, contact }),
    { status: 429, headers: { "Content-Type": "application/json; charset=UTF-8" } }
  );
}

/**
 * Retest runda 3 (S1): formularz bez jawnie wybranego administratora danych (kilka aktywnych spółek albo żadna) NIE
 * przyjmuje zgłoszeń — klient dostaje kontakt do biura, bez przyczyny; admin widzi ostrzeżenie w Administracja → Firma.
 */
export const PUBLIC_FORM_UNAVAILABLE_CODE = "PUBLIC_FORM_UNAVAILABLE";
export function publicFormUnavailableMessage(contact: { phone: string | null; email: string | null }): string {
  const parts = [contact.phone ? `telefon ${contact.phone}` : "", contact.email ? `e-mail ${contact.email}` : ""].filter(Boolean);
  return parts.length
    ? `Formularz jest chwilowo niedostępny — skontaktuj się z nami: ${parts.join(", ")}.`
    : "Formularz jest chwilowo niedostępny — skontaktuj się z nami telefonicznie lub mailowo.";
}
function formUnavailable(company: { phone: string; contactEmail: string; controllerWarning: string | null }) {
  const contact = { phone: company.phone || null, email: company.contactEmail || null };
  if (company.controllerWarning) publicFormWarning("controller_unselected", company.controllerWarning);
  return new Response(
    JSON.stringify({ success: false, error: publicFormUnavailableMessage(contact), code: PUBLIC_FORM_UNAVAILABLE_CODE, contact }),
    { status: 503, headers: { "Content-Type": "application/json; charset=UTF-8" } }
  );
}

/**
 * Retest runda 2 (R1): zgłoszenie wysłane przed minimalnym czasem wypełniania (liczonym od WYDANIA znacznika).
 * To nie odmowa: 425 z `retryAfterSeconds` (i nagłówkiem `Retry-After`), front pokazuje „Wysyłamy zgłoszenie…”,
 * odczekuje i ponawia TYM SAMYM znacznikiem. Reguła widoczna z zachowania i tak — nic ponad to nie zdradzamy.
 */
function tooEarly(waitMs: number) {
  const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
  return new Response(
    JSON.stringify({ success: false, error: PUBLIC_INTAKE_TOO_EARLY_MESSAGE, code: PUBLIC_INTAKE_TOO_EARLY_CODE, retryAfterSeconds }),
    { status: 425, headers: { "Content-Type": "application/json; charset=UTF-8", "Retry-After": String(retryAfterSeconds) } }
  );
}

/**
 * Retest runda 3 (S1): czy formularz przyjmuje zgłoszenia — dla biura przed skopiowaniem linku klientowi
 * (Zlecenia → Formularz). Bez znacznika i bez limitu otwarć; przyczyny nie zdradza (widzi ją admin w panelu Firma).
 */
app.get("/order-intake/status", (c) => c.json({ success: true, data: { available: publicFormCompany().formAvailable } }));

/**
 * Otwarcie formularza: znacznik (antyspam), dane firmy do nagłówka i klauzula RODO z wersją.
 * Front woła to przy każdym wejściu na formularz (i po długiej przerwie — znacznik ma ograniczoną ważność).
 */
app.get("/order-intake/start", (c) => {
  const ip = clientIp(c);
  if (!startPerIp.check(ip)) {
    logRejection("start_rate_limit", ip);
    publicFormWarning("start_rate_limit", `Formularz na stronie: adres ip#${ipTag(ip)} przekroczył limit otwarć formularza (${LIM.startPerIpPer10Min} / 10 min) — klient z tego adresu dostał odmowę z telefonem biura`);
    return rateLimited("za kilka minut");
  }
  const company = publicFormCompany();
  if (!company.formAvailable) return formUnavailable(company);
  const rodo = publicFormRodo(company);
  return c.json({
    success: true,
    data: {
      token: issueFormToken(),
      tokenTtlMs: TOKEN_TTL_MS,
      company: { name: company.displayName, phone: company.phone || null, email: company.contactEmail || null },
      rodo,
      // Retest runda 2 (R8): próg linków w uwagach z env — front sprawdza ten sam, zamiast trzymać własną liczbę.
      maxLinksInNotes: PUBLIC_FORM_LIMITS.maxLinksInNotes,
    },
  });
});

// Public order intake — creates a real CRM order from an external form.
// No authentication (mounted before requireAuth). CRM-linking policy is
// forced server-side; the client is never trusted for it.
app.post(
  "/order-intake",
  // Najdłuższe prawdziwe zgłoszenie (uwagi 5000 znaków z polskimi literami + pola) to ok. 12 KB.
  bodyLimit({
    maxSize: 24 * 1024,
    onError: (c) => c.json<ApiResponse<null>>({ success: false, error: "Dane formularza są zbyt duże" }, 413),
  }),
  async (c) => {
  try {
    const ip = clientIp(c);
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json<ApiResponse<null>>(
        { success: false, error: "Nieprawidłowe dane formularza" },
        400
      );
    }
    if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
      return c.json<ApiResponse<null>>(
        { success: false, error: "Nieprawidłowe dane formularza" },
        400
      );
    }
    const body = rawBody as Record<string, unknown>;

    // Retest runda 3 (S1): bez jawnie wybranego administratora danych nie przyjmujemy zgód (nic się nie zapisuje).
    {
      const company = publicFormCompany();
      if (!company.formAvailable) return formUnavailable(company);
    }

    /*
     * ANTYSPAM (src/lib/public-intake-guard.ts) — PRZED walidacją pól, żeby automat nie dostawał
     * podpowiedzi „pole X jest złe”. Każda odmowa: ten sam komunikat, powód w logu, licznik IP w górę.
     */
    if (intakePerIp.remaining(ip) === 0) {
      logRejection("ip_rate_limit", ip);
      publicFormWarning("ip_rate_limit", `Formularz na stronie: adres ip#${ipTag(ip)} wyczerpał limit ${LIM.perIpPerHour} zgłoszeń na godzinę — kolejne zgłoszenie odrzucone (${officeContact().phone || officeContact().email ? "klient dostał telefon/e-mail biura" : "klient NIE dostał kontaktu — telefon i e-mail biura nie są ustawione"})`);
      return rateLimited();
    }
    // Retest runda 2 (R7): luźny limit „szumu” — błędy walidacji i powtórki duplikatu nie mogą lecieć w pętli bez końca.
    if (intakeNoise.remaining(ip) === 0) {
      logRejection("noise_rate_limit", ip);
      publicFormWarning("noise_rate_limit", `Formularz na stronie: adres ip#${ipTag(ip)} wysłał ponad ${LIM.noisePerIpPer10Min} odrzuconych/powtórzonych zgłoszeń w 10 minut — kolejne dostają odmowę na kilka minut`);
      return rateLimited("za kilka minut");
    }
    const noise = () => intakeNoise.check(ip);
    /*
     * Retest runda 2 (R1): limit IP (10/h) liczy tylko przyjęte zgłoszenia i TWARDE sygnały automatu (pułapka,
     * brak/podrobiony znacznik, link w nazwie). Wygasły / powtórzony znacznik to zwykle człowiek — liczy się do szumu.
     */
    const reject = (reason: string, hardBot: boolean) => {
      logRejection(reason, ip);
      if (hardBot) intakePerIp.check(ip);
      else noise();
      return rejected(400);
    };
    const trap = body[HONEYPOT_FIELD];
    if (trap !== undefined && trap !== null && !(typeof trap === "string" && trap.trim() === "")) return reject("honeypot", true);
    // Retest P3: przy podwyższonej ostrożności (dużo zgłoszeń w tej godzinie) dłuższy minimalny czas wypełniania.
    const caution = cautionActive();
    const token = checkFormToken(body.formToken, Date.now(), caution ? LIM.cautionMinFillMs : MIN_FILL_MS);
    if (!token.ok) {
      // Retest runda 2 (R1): „za wcześnie” to nie odmowa — 425 z czasem do odczekania, bez zjadania limitu IP.
      if (token.reason === "too_fast") {
        logRejection("token_too_fast", ip);
        noise();
        return tooEarly(token.waitMs);
      }
      return reject(`token_${token.reason}`, HARD_BOT_TOKEN_REASONS.has(token.reason));
    }
    const junk = junkReason(body);
    if (junk) return reject(junk, true);

    // RODO: bez potwierdzenia zapoznania się z klauzulą zgłoszenia nie przyjmujemy (to nie spam — komunikat wprost).
    if (body.rodoConsent !== true) {
      noise();
      return c.json(
        {
          success: false,
          error: "Potwierdź, że zapoznałeś się z informacją o przetwarzaniu danych osobowych (pole na końcu formularza).",
          code: "RODO_CONSENT_REQUIRED",
        },
        400
      );
    }
    const isPerson = body.customerType === "osoba";

    // Whitelist PRZED walidacją: pola wewnętrzne, `status`, `objectId`, `payerContractorId`,
    // `createObject` z body lądują w koszu, a nie w zleceniu.
    const picked: Record<string, unknown> = {};
    for (const key of PUBLIC_INTAKE_FIELDS) {
      if (key in body) picked[key] = body[key];
    }
    const droppedInternal = PUBLIC_INTERNAL_FIELDS.filter((k) => k in body && body[k] !== null && body[k] !== "" && body[k] !== undefined);
    if (droppedInternal.length) console.warn(`[public-intake] pominięto pola wewnętrzne: ${droppedInternal.join(", ")} (ip#${ipTag(ip)})`);

    /*
     * LEJEK HANDLOWY JEST POZA ZASIĘGIEM FORMULARZA PUBLICZNEGO. Kierunek jest
     * jednostronny (szansa → zlecenie), więc anonimowe zgłoszenie nie może
     * wskazać cudzej szansy ani przypisać sobie handlowca. `leadId`
     * i `salespersonId` nie stoją na whiteliście wyżej, a poniższe `delete` jest
     * bramką na wypadek, gdyby ktoś kiedyś dopisał je do listy pól publicznych;
     * druga bramka siedzi w `createOrderFromInput` (`source === "public"`).
     */
    delete picked.leadId;
    delete picked.salespersonId;

    // Osoba prywatna: bez NIP-u i siedziby z wykazu; płatnik = zgłaszający (gdy nie podał innej nazwy).
    if (isPerson) {
      delete picked.contractorAddress;
      delete picked.contractorCity;
      delete picked.contractorPostalCode;
      const payer = typeof picked.payerName === "string" ? picked.payerName.trim() : "";
      picked.payerName = payer || picked.requesterName;
      picked.payerNip = "osoba"; // tylko na czas walidacji (pole wymagane) — niżej zamieniane na pusty
    }

    /*
     * Retest P11: „22 123 45 67 wew. 12” — numer wewnętrzny nie przechodził walidacji telefonu (400). Odcinamy go
     * z pola telefonu i dopisujemy do uwag, żeby biuro go miało.
     */
    {
      const extNotes: string[] = [];
      // Retest runda 3 (S6): „Kontakt na miejscu = ja” kopiuje telefon zgłaszającego — ten sam numer z tym samym
      // wewnętrznym nie trafia do uwag drugi raz.
      const seen = new Set<string>();
      for (const [k, label] of [["requesterPhone", "Telefon zgłaszającego"], ["contactPhone", "Telefon osoby na miejscu"]] as const) {
        const v = picked[k];
        if (typeof v !== "string") continue;
        const m = /^(.*\d)[\s,;]*(?:wew\.?|wewn\.?|w\.|ext\.?)\s*(\d{1,6})\s*$/i.exec(v.trim());
        if (m) {
          picked[k] = m[1].trim();
          const key = `${m[1].replace(/\D/g, "")}#${m[2]}`;
          if (seen.has(key)) continue;
          seen.add(key);
          extNotes.push(`${label}: numer wewnętrzny ${m[2]}`);
        }
      }
      if (extNotes.length) {
        const prev = typeof picked.notes === "string" ? picked.notes.trim() : "";
        picked.notes = [prev, ...extNotes].filter(Boolean).join("\n");
      }
    }

    /*
     * Retest runda 2 (R3): link do lokalizacji — tylko prawdziwe adresy Map (host + ścieżka) albo współrzędne tekstem;
     * zapisujemy postać znormalizowaną (`https://…`, współrzędne → `https://www.google.com/maps?q=lat,lng`).
     */
    if (typeof picked.objectLocationUrl === "string" && picked.objectLocationUrl.trim() !== "") {
      const loc = publicLocationUrl(picked.objectLocationUrl);
      if (!loc) {
        noise();
        return c.json({ success: false, error: PUBLIC_LOCATION_ERROR, code: "PUBLIC_LOCATION_URL" }, 400);
      }
      picked.objectLocationUrl = loc;
    }

    // Wymuszona polityka CRM — nigdy z klienta.
    picked.status = "new";
    picked.createObject = true;
    picked.objectInstallationType = "new";
    picked.createContractor = true;

    let input: OrderInput;
    try {
      input = parseOrderInput(picked);
    } catch (err) {
      if (isValidationError(err)) {
        noise();
        return c.json<ApiResponse<null>>({ success: false, error: err.message }, 400);
      }
      throw err;
    }

    const intakeErr = publicIntakeError(input);
    if (intakeErr) {
      noise();
      return c.json({ success: false, error: intakeErr.error, code: intakeErr.code }, 400);
    }

    /*
     * USŁUGI OBIEKTU Z ODPOWIEDZI FORMULARZA. Klient nie dostaje edytora okresów (`objectServices` z body
     * jest polem wewnętrznym — kosz), więc okresy budujemy z odpowiedzi: montaż kamer (z liczbą) i wideorecepcja.
     * SSWiN, OFI i GI to decyzja biura (I10) — „grupa interwencyjna” zostaje flagą zlecenia, bez okresu.
     */
    {
      const startDate = input.serviceStartDate || input.installationStartDate || todayIso();
      const services: ObjectServiceInput[] = [];
      if (input.isCameraInstallation || (input.cameraCount ?? 0) > 0) {
        services.push({
          service: "kamery",
          startDate,
          endDate: null,
          cameraCount: input.cameraCount ?? null,
        });
      }
      if (input.videoReception) {
        services.push({ service: "wideorecepcja", startDate, endDate: null });
      }
      input.objectServices = services;
    }
    // @deprecated kolumna `objects.type` jest wciąż NOT NULL — wyliczamy ją
    // z usług, zamiast wpisywać na sztywno „monitoring”.
    input.objectType = legacyObjectType(flagsFromServices(input.objectServices));

    let normalizedNip = "";
    if (!isPerson) {
      // NIP przed limitem: literówka w NIP-ie nie zjada puli zgłoszeń.
      normalizedNip = normalizeNIP(input.payerNip);
      if (!validateNIP(normalizedNip)) {
        noise();
        return c.json<ApiResponse<null>>(
          { success: false, error: "Nieprawidłowy NIP" },
          400
        );
      }
    }
    input.payerNip = normalizedNip;

    /*
     * Retest P4/P9: ponowienie TEGO SAMEGO zgłoszenia (ten sam znacznik albo identyczna treść w krótkim oknie) dostaje
     * numer tego zgłoszenia; ten sam znacznik z INNĄ treścią → odmowa. Inne zgłoszenia zawsze tworzą nowe zlecenie.
     */
    const nTag = nonceTag(token.nonce);
    const cTag = contentTag(body);
    const sameRetry = (orderNumber: string | null) => {
      if (!orderNumber) return null;
      noise(); // R7: powtórki duplikatu też liczą się do luźnego limitu szumu
      return c.json<ApiResponse<{ orderNumber: string; duplicate: true }>>({ success: true, data: { orderNumber, duplicate: true } }, 200);
    };
    const running = inflight.get(token.nonce);
    if (running) {
      if (running.cTag !== cTag) return reject("token_reused", false);
      const r = sameRetry(await running.done);
      if (r) return r;
    }
    const byToken = findIntakeByTag("n", nTag, TOKEN_TTL_MS + 60 * 60_000);
    if (byToken) {
      if (!byToken.value.includes(`c:${cTag}`)) return reject("token_reused", false);
      const r = sameRetry(orderNumberOf(byToken.orderId));
      if (r) return r;
    }
    const byContent = findIntakeByTag("c", cTag, SAME_CONTENT_WINDOW_MS);
    if (byContent) {
      const r = sameRetry(orderNumberOf(byContent.orderId));
      if (r) return r;
    }

    // Twardy sufit globalny (ochrona bazy) — odmowa z kontaktem i ostrzeżenie dla admina.
    if (intakeHard.remaining("all") === 0) {
      logRejection("hard_global_limit", ip);
      publicFormWarning("hard_global_limit", `Formularz na stronie: osiągnięto twardy sufit ${LIM.hardPerHour} zgłoszeń na godzinę — kolejne zgłoszenia są odrzucane (klienci dostają telefon/e-mail biura). Sprawdź listę zleceń pod kątem zalewu spamu`);
      return rateLimited();
    }

    const possibleDup = findPossibleDuplicate(
      normalizedNip,
      input.objectName,
      isPerson ? { phone: input.requesterPhone, email: input.requesterEmail } : undefined
    );

    let resolveDone: (n: string | null) => void = () => undefined;
    inflight.set(token.nonce, { cTag, done: new Promise<string | null>((r) => (resolveDone = r)) });
    let createdNumber: string | null = null;
    try {
    let orderId: number;
    let orderNumber: string;

    /*
     * OZNACZENIE I ZGODA (bez migracji — dziennik aktywności zlecenia). `field = public_intake` czyta lista
     * i karta zlecenia (plakietka „Od klienta — do uzupełnienia”); `field = rodo_consent` to dowód akceptacji
     * klauzuli: czas (UTC) i wersja treści, którą klient widział.
     * Retest runda 2 (R10): wpisy powstają W TEJ SAMEJ TRANSAKCJI co zlecenie (`afterCreate` / `db.transaction`) —
     * błąd zapisu wpisu wycofuje zlecenie; nie ma zlecenia bez plakietki, dowodu zgody i skrótu znacznika.
     */
    const rodo = publicFormRodo();
    const clientVersion = typeof body.rodoVersion === "string" ? body.rodoVersion.slice(0, 40) : null;
    // Retest runda 2 (R5): adnotacja mówi, czy możliwy duplikat ma IDENTYCZNĄ treść (kopia 1:1 po oknie ponowienia).
    const dupSame = possibleDup ? sameContentAs(possibleDup.id, cTag) : false;
    const writeIntakeLogs = (newOrderId: number, objectId: number | null) => {
      const at = new Date().toISOString().replace("T", " ").slice(0, 19);
      logActivity(db, {
        entityType: "order",
        entityId: newOrderId,
        objectId,
        user: null,
        action: "created",
        field: "public_intake",
        newValue: isPerson ? "osoba" : "firma",
        summary: isPerson
          ? "Zgłoszenie klienta (osoba prywatna) z formularza na stronie — bez kontrahenta i obiektu w kartotece; kwoty, warunki i wystawcę faktury uzupełnia biuro"
          : "Zgłoszenie klienta z formularza na stronie — kwoty, warunki umowy i wystawcę faktury uzupełnia biuro",
      });
      logActivity(db, {
        entityType: "order",
        entityId: newOrderId,
        objectId,
        user: null,
        action: "created",
        field: "rodo_consent",
        newValue: JSON.stringify({ at, version: rodo.version, clientVersion }),
        summary:
          `Klient potwierdził zapoznanie się z informacją o przetwarzaniu danych osobowych (RODO): ${at} UTC, wersja treści ${clientVersion ?? rodo.version}` +
          (clientVersion && clientVersion !== rodo.version ? ` (bieżąca wersja ${rodo.version} — treść zmieniła się w trakcie wypełniania)` : ""),
      });
      // Trwała jednorazowość znacznika i rozpoznanie ponowienia (retest P4/P9) — skróty, bez treści zgłoszenia.
      logActivity(db, {
        entityType: "order",
        entityId: newOrderId,
        objectId,
        user: null,
        action: "created",
        field: TOKEN_LOG_FIELD,
        newValue: `n:${nTag};c:${cTag}`,
        summary: "Znacznik formularza na stronie (ochrona przed podwójnym wysłaniem tego samego zgłoszenia)",
      });
      if (possibleDup) {
        logActivity(db, {
          entityType: "order",
          entityId: newOrderId,
          objectId,
          user: null,
          action: "created",
          field: "public_intake_possible_duplicate",
          newValue: possibleDup.orderNumber,
          summary: `Możliwy duplikat zgłoszenia ${possibleDup.orderNumber} (to samo miejsce od tego samego klienta w ciągu 24 h, ${dupSame ? "identyczna treść — kopia po oknie ponowienia" : "inna treść"}) — sprawdź przed obsługą`,
        });
      }
    };

    if (isPerson) {
      const r = db.transaction(() => {
        const created = createPublicPrivatePersonOrder(input);
        writeIntakeLogs(created.orderId, null);
        return created;
      });
      orderId = r.orderId;
      orderNumber = r.orderNumber;
    } else {
      // Contractor-reuse policy: if a contractor with this NIP already exists,
      // reuse it (anonymous returning customers must NOT hit a 409). Otherwise
      // create a fresh contractor. Obiekt trafia do portfela istniejącego
      // kontrahenta ze statusem `pending` i wpisem w historii „ze zgłoszenia klienta
      // (do weryfikacji)" — biuro widzi, że to zgłoszenie z zewnątrz.
      const existing = await db
        .select({ id: schema.contractors.id })
        .from(schema.contractors)
        .where(eq(schema.contractors.nip, normalizedNip))
        .limit(1);

      const reuseContractor = existing.length > 0;
      input.createContractor = !reuseContractor;
      input.payerContractorId = reuseContractor ? existing[0].id : undefined;
      // Mail do faktur trafia do NOWEGO kontrahenta jako jego e-mail (A8) — ustawia serwer, nie klient.
      input.contractorEmail = input.payerInvoiceEmail || undefined;

      let result = await createOrderFromInput(input, { source: "public", afterCreate: writeIntakeLogs });

      // Race guard: our SELECT above and the transaction's own NIP re-check
      // straddle await points, so two concurrent same-NIP intakes can both
      // pick createContractor=true. The first commits the contractor; the
      // second's transaction then re-checks, finds it and returns 409. Per
      // policy, returning/duplicate-NIP intakes must REUSE the contractor,
      // not fail — so on that 409 re-select the now-existing contractor and
      // retry once as a reuse.
      if (!result.ok && result.status === 409) {
        const nowExisting = await db
          .select({ id: schema.contractors.id })
          .from(schema.contractors)
          .where(eq(schema.contractors.nip, normalizedNip))
          .limit(1);
        if (nowExisting.length > 0) {
          input.createContractor = false;
          input.payerContractorId = nowExisting[0].id;
          result = await createOrderFromInput(input, { source: "public", afterCreate: writeIntakeLogs });
        }
      }

      if (!result.ok) {
        return c.json<ApiResponse<null>>(
          { success: false, error: "Nie udało się utworzyć zlecenia" },
          500
        );
      }
      orderId = result.order.id;
      orderNumber = result.orderNumber;
    }

    consumeFormToken(token.nonce);
    createdNumber = orderNumber;
    intakePerIp.check(ip);
    if (!intakeCaution.check("all")) {
      publicFormWarning("caution", `Formularz na stronie: ponad ${LIM.cautionPerHour} przyjętych zgłoszeń w ciągu godziny — włączona podwyższona ostrożność (minimalny czas wypełniania ${Math.round(LIM.cautionMinFillMs / 1000)} s). Sprawdź listę zleceń pod kątem spamu`);
    }
    intakeHard.check("all");

    // Powiadomienie biura (po zapisie i oznaczeniu `public_intake`; asynchronicznie, bez wpływu na odpowiedź).
    // Adres bazowy linków w mailu bierze się WYŁĄCZNIE z konfiguracji, nigdy z nagłówków tego
    // anonimowego żądania (M1, docs/TEST-2026-11-30-POCZTA.md).
    scheduleOrderNotification(orderId, { origin: "public" });

    return c.json<ApiResponse<{ orderNumber: string }>>(
      { success: true, data: { orderNumber } },
      201
    );
    } finally {
      inflight.delete(token.nonce);
      resolveDone(createdNumber);
    }
  } catch (error) {
    console.error("Error in public order intake:", error);
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie udało się utworzyć zlecenia" },
      500
    );
  }
});

// ---------------------------------------------------------------------------
// Rozwiązywanie skróconych linków Google Maps
// ---------------------------------------------------------------------------

/**
 * Extract lat/lng from a Google Maps URL or HTML body. Covers the shapes a
 * resolved short link can land on: @lat,lng · !3d..!4d.. · ?q=/ll=/center=lat,lng.
 */
function extractCoords(text: string): { lat: number; lng: number } | null {
  const inRange = (lat: number, lng: number) =>
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180;

  const patterns = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    // /maps/search/<lat>,+<lng> · /place/<lat>,<lng> · /dir/<lat>,<lng>
    /\/(?:search|place|dir)\/(-?\d+(?:\.\d+)?),\+?\s*(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|ll|center|destination|query)=(?:loc:)?(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) {
      const lat = parseFloat(m[1]);
      const lng = parseFloat(m[2]);
      if (inRange(lat, lng)) return { lat, lng };
    }
  }
  return null;
}

// Allowlista hostów i parser adresu Google Maps: src/lib/maps-url.ts (ten sam
// filtr chroni pole `objects.maps_url` w kartotece obiektu).

const RESOLVE_TIMEOUT_MS = 5_000;
const RESOLVE_MAX_HOPS = 3;
const RESOLVE_MAX_BYTES = 512 * 1024;

/**
 * Czyta ciało odpowiedzi do limitu bajtów — strona Google Maps waży megabajty,
 * a współrzędne siedzą w pierwszych kilkuset KB (meta/og:image/URL kanoniczny).
 */
async function readBodyLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const merged = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const ch of chunks) {
    const slice = ch.subarray(0, Math.max(0, merged.length - offset));
    merged.set(slice, offset);
    offset += slice.length;
    if (offset >= merged.length) break;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

/**
 * Limit per IP na rozwiązywanie linków: 30 na 5 minut — człowiek wkleja jeden,
 * może poprawi dwa razy; każde wywołanie to wyjście serwera do sieci.
 */
const resolvePerIp = createRateLimiter({ limit: 30, windowMs: 5 * 60_000 });
const resolveGlobal = createRateLimiter({ limit: 300, windowMs: 5 * 60_000 });

// Resolve a Google Maps short link (maps.app.goo.gl / goo.gl/maps / g.co) into
// coordinates by following the redirect server-side (browsers can't — CORS).
// Host-allowlisted to Google domains to avoid SSRF. No auth (public form).
app.get("/resolve-location", async (c) => {
  const url = c.req.query("url");
  if (!url || url.length > 2000) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Podaj prawidłowy link" },
      400
    );
  }

  const start = parseAllowedMapsUrl(url);
  if (!start) {
    // Rozróżniamy niepoprawny URL od poprawnego, ale spoza Google — komunikat
    // dla użytkownika jest wtedy konkretniejszy.
    let parses = false;
    try {
      new URL(url);
      parses = true;
    } catch {
      parses = false;
    }
    return c.json<ApiResponse<null>>(
      {
        success: false,
        error: parses ? "Obsługiwane są tylko linki Google Maps" : "Podaj prawidłowy link",
      },
      400
    );
  }

  if (!resolvePerIp.check(clientIp(c)) || !resolveGlobal.check("all")) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Za dużo zapytań — spróbuj ponownie za kilka minut" },
      429
    );
  }

  try {
    const headers = {
      // A real UA — goo.gl serves a bare redirect stub to bots otherwise.
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      "Accept-Language": "pl,en;q=0.9",
    };

    // Przekierowania śledzimy RĘCZNIE: każdy skok sprawdzamy na allowliście, bo
    // skrócony link może wskazywać dokądkolwiek — w tym na adresy prywatne.
    let current = start;
    let res: Response | null = null;
    for (let hop = 0; hop <= RESOLVE_MAX_HOPS; hop++) {
      // Współrzędne bywają już w samym adresie po przekierowaniu — bez pobierania ciała.
      const fromUrl = extractCoords(current.href);
      if (fromUrl && hop > 0) {
        return c.json<ApiResponse<{ lat: number; lng: number }>>({ success: true, data: fromUrl });
      }

      res = await fetch(current, {
        redirect: "manual",
        headers,
        signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
      });

      const location = res.headers.get("location");
      const isRedirect = res.status >= 300 && res.status < 400 && location;
      if (!isRedirect) break;

      await res.body?.cancel().catch(() => undefined);
      if (hop === RESOLVE_MAX_HOPS) {
        return c.json<ApiResponse<null>>(
          { success: false, error: "Link ma zbyt wiele przekierowań" },
          422
        );
      }
      const next = parseAllowedMapsUrl(new URL(location, current).href);
      if (!next) {
        return c.json<ApiResponse<null>>(
          { success: false, error: "Link prowadzi poza Google Maps" },
          400
        );
      }
      current = next;
    }

    let coords = extractCoords(current.href);
    if (!coords && res) {
      const body = await readBodyLimited(res, RESOLVE_MAX_BYTES);
      coords = extractCoords(body);
    }

    if (!coords) {
      return c.json<ApiResponse<null>>(
        { success: false, error: "Nie udało się odczytać współrzędnych z linku" },
        422
      );
    }

    return c.json<ApiResponse<{ lat: number; lng: number }>>({
      success: true,
      data: coords,
    });
  } catch (error) {
    console.error("Error resolving location link:", error);
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie udało się rozpoznać linku" },
      502
    );
  }
});

export default app;
