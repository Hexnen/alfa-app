import { db, schema } from "../db/index.js";
import { eq } from "drizzle-orm";
import type { ObjectServiceInput, OrderInput, OrderStatus } from "../types/index.js";
import { normalizeNIP, validateNIP } from "../utils/nip.js";
import {
  flagsFromServices,
  legacyObjectType,
  syncObjectServiceFlags,
  todayIso,
  withContractedServiceFlags,
} from "../lib/object-services.js";
import { parseObjectServices } from "../lib/object-services-validate.js";
import { logActivity, type ActivityUser } from "../lib/activity-log.js";
import { splitAbonament } from "../lib/abonament-split.js";
import {
  asRecord,
  compact,
  parseBool,
  parseDate,
  parseEmail,
  parseEnum,
  parseFk,
  parseHttpUrl,
  parseId,
  parseNumber,
  parsePhone,
  parseString,
  rejectReadonlyFields,
  requireString,
  STR,
  ValidationError,
} from "../lib/validate.js";
import Database from "better-sqlite3";
import { MAX_CONTRACT_MONTHS, MAX_MONTHLY_NET, MAX_SETUP_NET, contractEndDate, termDateError } from "../lib/term-limits.js";
import { mapsUrlFromCoords, pinCoords, stripTrailingCity } from "../lib/maps-url.js";
import { computeServiceChanges, objectServiceState } from "../lib/lead-readiness.js";
import { normalizeServiceKey, SERVICE_BY_KEY, SERVICE_REGISTRY, type ServiceKey } from "../lib/service-registry.js";

/** W3-3 (R4): data warunków w rozsądnym zakresie (te same granice co szansa/wygrana). */
/** „2026-11-28” → „28.11.2026” (komunikaty dla użytkownika formularza). */
function plDateText(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

function termDate(v: string | null | undefined, label: string): string | null | undefined {
  const e = termDateError(v, label, "start");
  // A12 (ankieta 2026-11-28): zakres w komunikacie po polsku („01.01.2000 – 28.11.2029”), nie w ISO.
  if (e) throw new ValidationError(e.replace(/\d{4}-\d{2}-\d{2}/g, (d) => plDateText(d)));
  return v;
}

/** A12: start usługi ponad tyle dni wstecz — ostrzeżenie w odpowiedzi (formularz publiczny ma własny twardy limit). */
const START_WARN_DAYS = 30;

// Get raw SQLite instance for transactions
const sqlite = (db as any).$client as Database.Database;

// Generate order number (format: ZL-YYYY-XXXXX)
export function generateOrderNumber(): string {
  const year = new Date().getFullYear();
  const random = Math.floor(10000 + Math.random() * 90000);
  return `ZL-${year}-${random}`;
}

export const ORDER_STATUSES = ["new", "in_progress", "completed", "cancelled"] as const;
const OBJECT_TYPES = ["monitoring", "physical", "alarm", "mixed"] as const;
const INSTALLATION_TYPES = ["new", "takeover"] as const;

/**
 * Pola zlecenia, które klient może ustawić — zarówno przy tworzeniu, jak i w PUT.
 * Każde przechodzi przez walidator typu i długości; wszystko poza tą listą jest
 * IGNOROWANE (formularz publiczny próbował `status`, `objectId`, `payerContractorId`).
 *
 * `undefined` = pola nie było w body (PUT: bez zmian). Rzuca `ValidationError`.
 */
export function parseOrderFields(raw: unknown) {
  const b = asRecord(raw);
  return {
    requesterName: parseString(b.requesterName, { label: "Osoba zlecająca", max: STR.NAME }),
    requesterPhone: parsePhone(b.requesterPhone, "Telefon zlecającego"),
    requesterEmail: parseEmail(b.requesterEmail, "E-mail zlecającego"),
    payerName: parseString(b.payerName, { label: "Nazwa płatnika", max: STR.NAME }),
    payerNip: parseString(b.payerNip, { label: "NIP płatnika", max: 20 }),
    payerInvoiceEmail: parseEmail(b.payerInvoiceEmail, "E-mail do faktur"),
    objectName: parseString(b.objectName, { label: "Nazwa obiektu", max: STR.NAME }),
    objectKind: parseString(b.objectKind, { label: "Rodzaj obiektu", max: STR.SHORT }),
    // QA W3 (B5): adres bez końcowego członu równego miastu („ul. X 7, Płock” + „Płock”).
    objectAddress: stripTrailingCity(
      parseString(b.objectAddress, { label: "Adres obiektu", max: STR.ADDRESS }),
      typeof b.objectCity === "string" ? b.objectCity : null
    ),
    objectCity: parseString(b.objectCity, { label: "Miejscowość obiektu", max: STR.SHORT }),
    objectLocationUrl: parseHttpUrl(b.objectLocationUrl, "Link do lokalizacji"),
    contactPerson: parseString(b.contactPerson, { label: "Osoba kontaktowa", max: STR.NAME }),
    contactPhone: parsePhone(b.contactPhone, "Telefon kontaktowy"),
    contactEmail: parseEmail(b.contactEmail, "E-mail kontaktowy"),
    isCameraInstallation: parseBool(b.isCameraInstallation, "Montaż kamer"),
    cameraCount: parseNumber(b.cameraCount, { label: "Liczba kamer", integer: true, max: 10_000 }),
    megaphoneCount: parseNumber(b.megaphoneCount, { label: "Liczba megafonów", integer: true, max: 10_000 }),
    vtoolsOfferNumber: parseString(b.vtoolsOfferNumber, { label: "Numer oferty vTools", max: STR.SHORT }),
    internetIncluded: parseBool(b.internetIncluded, "Internet w cenie"),
    interventionGroup: parseBool(b.interventionGroup, "Grupa interwencyjna"),
    videoReception: parseBool(b.videoReception, "Wideorecepcja"),
    // W3-3 (R4): wspólne granice warunków (src/lib/term-limits.ts) — wcześniej 1200 mies. i 10 mln.
    monthlyAmount: parseNumber(b.monthlyAmount, { label: "Abonament miesięczny", max: MAX_MONTHLY_NET, amount: true }),
    contractLengthMonths: parseNumber(b.contractLengthMonths, { label: "Długość umowy (mies.)", integer: true, max: MAX_CONTRACT_MONTHS }),
    rentalAmount: parseNumber(b.rentalAmount, { label: "Dzierżawa", max: MAX_MONTHLY_NET, amount: true }),
    rentalLengthMonths: parseNumber(b.rentalLengthMonths, { label: "Długość dzierżawy (mies.)", integer: true, max: MAX_CONTRACT_MONTHS }),
    // Migracja 0128 (D2): wdrożenie jednorazowo netto — ta sama reguła kwot („1.500” odrzucone), sufit jak oferty V-Tools.
    setupAmount: parseNumber(b.setupAmount, { label: "Wdrożenie jednorazowo", max: MAX_SETUP_NET, amount: true }),
    setupNote: parseString(b.setupNote, { label: "Opis wdrożenia", max: STR.SHORT }),
    // Migracja 0128 (D4): jawne „sam montaż, bez abonamentu”.
    noSubscription: parseBool(b.noSubscription, "Sam montaż (bez abonamentu)"),
    invoiceIssuer: parseString(b.invoiceIssuer, { label: "Wystawca faktury", max: STR.NAME }),
    status: parseEnum(b.status, ORDER_STATUSES, "Status"),
    // Okresy usług zakładanego obiektu — zapisywane NA ZLECENIU (kolumna
    // `orders.object_services`), a nie tylko zużywane przy konwersji.
    objectServices: parseObjectServices(b.objectServices, "Usługi obiektu"),
    serviceStartDate: termDate(parseDate(b.serviceStartDate, "Data rozpoczęcia usługi"), "Data rozpoczęcia usługi"),
    installationStartDate: termDate(parseDate(b.installationStartDate, "Data rozpoczęcia montażu"), "Data rozpoczęcia montażu"),
    notes: parseString(b.notes, { label: "Uwagi", max: STR.NOTES, keepWhitespace: true }),
  };
}

/**
 * Pełne wejście `POST /orders` (także publiczny ZDW, który podaje już wymuszone
 * flagi polityki). Pola wymagane (NOT NULL w tabeli) muszą być niepuste; flagi
 * tworzenia kontrahenta/obiektu i ich dodatkowe dane przechodzą przez te same
 * walidatory. Rzuca `ValidationError`.
 */
export function parseOrderInput(raw: unknown): OrderInput {
  const b = asRecord(raw);
  const f = parseOrderFields(b);
  const createContractor = parseBool(b.createContractor, "createContractor") ?? false;
  const createObject = parseBool(b.createObject, "createObject") ?? false;

  // Kontrahent istniejący: NIP i nazwa płatnika przepisują się z kartoteki
  // (createOrderFromInput), więc tu wymagamy ich tylko przy zakładaniu nowego.
  const payerContractorId = parseId(b.payerContractorId, "Kontrahent") ?? undefined;
  const fromCatalog = !createContractor && payerContractorId !== undefined;
  const payerNip = fromCatalog ? f.payerNip ?? "" : requireString(f.payerNip, "NIP płatnika", 20);
  const payerName = fromCatalog ? f.payerName ?? "" : requireString(f.payerName, "Nazwa płatnika");

  return {
    requesterName: requireString(f.requesterName, "Osoba zlecająca"),
    requesterPhone: requireString(f.requesterPhone, "Telefon zlecającego", STR.PHONE),
    requesterEmail: requireString(f.requesterEmail, "E-mail zlecającego", STR.EMAIL),
    payerName,
    payerNip,
    payerInvoiceEmail: f.payerInvoiceEmail ?? undefined,
    payerContractorId,
    objectName: requireString(f.objectName, "Nazwa obiektu"),
    objectKind: f.objectKind ?? undefined,
    objectAddress: f.objectAddress ?? undefined,
    objectCity: f.objectCity ?? undefined,
    objectLocationUrl: f.objectLocationUrl ?? undefined,
    objectId: parseId(b.objectId, "Obiekt") ?? undefined,
    contactPerson: requireString(f.contactPerson, "Osoba kontaktowa"),
    contactPhone: requireString(f.contactPhone, "Telefon kontaktowy", STR.PHONE),
    contactEmail: f.contactEmail ?? undefined,
    isCameraInstallation: f.isCameraInstallation,
    cameraCount: f.cameraCount ?? undefined,
    megaphoneCount: f.megaphoneCount ?? undefined,
    vtoolsOfferNumber: f.vtoolsOfferNumber ?? undefined,
    internetIncluded: f.internetIncluded,
    interventionGroup: f.interventionGroup,
    videoReception: f.videoReception,
    monthlyAmount: f.monthlyAmount ?? undefined,
    monthlyGi: parseNumber(b.monthlyGi, { label: "Abonament GI", max: MAX_MONTHLY_NET, amount: true }) ?? undefined,
    monthlyOfi: parseNumber(b.monthlyOfi, { label: "Abonament OFI", max: MAX_MONTHLY_NET, amount: true }) ?? undefined,
    contractLengthMonths: f.contractLengthMonths ?? undefined,
    rentalAmount: f.rentalAmount ?? undefined,
    rentalLengthMonths: f.rentalLengthMonths ?? undefined,
    setupAmount: f.setupAmount ?? undefined,
    setupNote: f.setupNote ?? undefined,
    noSubscription: f.noSubscription ?? undefined,
    invoiceIssuer: f.invoiceIssuer ?? undefined,
    status: f.status,
    objectServices: f.objectServices,
    serviceStartDate: f.serviceStartDate ?? undefined,
    installationStartDate: f.installationStartDate ?? undefined,
    notes: f.notes ?? undefined,
    // Powiązanie z lejkiem handlowym. Istnienie szansy sprawdza dopiero
    // `createOrderFromInput` — razem z regułą „jedna szansa = jedno zlecenie”,
    // która musi paść w tej samej transakcji, co INSERT zlecenia.
    leadId: parseId(b.leadId, "Szansa") ?? undefined,
    salespersonId: parseFk(b.salespersonId, "salespeople", "Handlowiec") ?? undefined,
    createContractor,
    createObject,
    contractorAddress: parseString(b.contractorAddress, { label: "Adres kontrahenta", max: STR.ADDRESS }) ?? undefined,
    contractorCity: parseString(b.contractorCity, { label: "Miejscowość kontrahenta", max: STR.SHORT }) ?? undefined,
    contractorPostalCode: parseString(b.contractorPostalCode, { label: "Kod pocztowy", max: 12 }) ?? undefined,
    contractorPhone: parsePhone(b.contractorPhone, "Telefon kontrahenta") ?? undefined,
    contractorEmail: parseEmail(b.contractorEmail, "E-mail kontrahenta") ?? undefined,
    contractorContactPerson: parseString(b.contractorContactPerson, { label: "Osoba kontaktowa kontrahenta", max: STR.NAME }) ?? undefined,
    objectType: parseEnum(b.objectType, OBJECT_TYPES, "Typ obiektu"),
    objectHasCameras: parseBool(b.objectHasCameras, "Kamery"),
    objectCameraCount: parseNumber(b.objectCameraCount, { label: "Liczba kamer obiektu", integer: true, max: 10_000 }),
    objectHasSswin: parseBool(b.objectHasSswin, "SSWiN"),
    objectHasVideoreception: parseBool(b.objectHasVideoreception, "Wideorecepcja obiektu"),
    objectHasOfi: parseBool(b.objectHasOfi, "OFI"),
    objectHasVideoverification: parseBool(b.objectHasVideoverification, "Wideoweryfikacja obiektu"),
    objectHasKd: parseBool(b.objectHasKd, "Kontrola dostępu obiektu"),
    objectHasGi: parseBool(b.objectHasGi, "Grupa interwencyjna obiektu"),
    objectInstallationType: parseEnum(b.objectInstallationType, INSTALLATION_TYPES, "Typ instalacji"),
  };
}

/**
 * Łatka `PUT /orders/:id`: jawna lista pól (bez `id`, `orderNumber`, `createdAt`,
 * flag tworzenia). Klucze obce muszą istnieć. Puste body → 400.
 */
/** Kolumny NOT NULL tabeli `orders` — PUT nie może ich wyczyścić jawnym `null`. */
const ORDER_REQUIRED_FIELDS = [
  ["requesterName", "Osoba zlecająca"],
  ["requesterPhone", "Telefon zlecającego"],
  ["requesterEmail", "E-mail zlecającego"],
  ["payerName", "Nazwa płatnika"],
  ["payerNip", "NIP płatnika"],
  ["objectName", "Nazwa obiektu"],
  ["contactPerson", "Osoba kontaktowa"],
  ["contactPhone", "Telefon kontaktowy"],
] as const;

type OrderRequiredField = (typeof ORDER_REQUIRED_FIELDS)[number][0];

/**
 * Wynik `parseOrderFields` PO sprawdzeniu pól NOT NULL: `null` jest z nich
 * wykluczony. Bez tego zawężenia `.set()` drizzle nie przyjmuje łatki (kolumna
 * NOT NULL nie ma typu `null`), a pętla niżej i tak nie wypuszcza takiej wartości.
 */
type OrderPatchFields = Omit<ReturnType<typeof parseOrderFields>, OrderRequiredField> & {
  [K in OrderRequiredField]?: Exclude<ReturnType<typeof parseOrderFields>[K], null>;
};

export function parseOrderPatch(raw: unknown) {
  const b = asRecord(raw);
  rejectReadonlyFields(b, ["orderNumber"]);
  const f = parseOrderFields(b);
  // Pola NOT NULL nie mogą zostać wyczyszczone jawnym `null`.
  for (const [key, label] of ORDER_REQUIRED_FIELDS) {
    if (f[key] === null) throw new ValidationError(`Pole „${label}” nie może być puste`);
  }
  if (f.payerNip) {
    const nip = normalizeNIP(f.payerNip);
    if (!validateNIP(nip)) throw new ValidationError("Nieprawidłowy NIP (błędna suma kontrolna)");
    f.payerNip = nip;
  }
  const patch = compact({
    ...(f as OrderPatchFields),
    payerContractorId: parseFk(b.payerContractorId, "contractors", "Kontrahent"),
    objectId: parseFk(b.objectId, "objects", "Obiekt"),
    // Handlowiec prowadzący da się zmienić z karty zlecenia (`null` odpina).
    // `leadId` NIE — powiązanie z szansą powstaje raz, przy tworzeniu zlecenia,
    // i przepięcie go łatką rozjechałoby `leads.order_id` z `orders.lead_id`.
    salespersonId: parseFk(b.salespersonId, "salespeople", "Handlowiec"),
  });
  if (Object.keys(patch).length === 0) throw new ValidationError("Brak pól do zmiany");
  return patch;
}

/**
 * Okresy usług zakładanego obiektu: albo wprost ze zlecenia, albo — dla
 * publicznego formularza i starszych klientów — odtworzone z flag `objectHas*`.
 *
 * Start okresu: `serviceStartDate` (kiedy usługa ma ruszyć) → `installationStartDate`
 * (kiedy wchodzi montaż) → dziś. Nigdy pusty: `start_date` jest NOT NULL, a data
 * „nie wiadomo” fałszowałaby historię obiektu bardziej niż data przyjęcia zlecenia.
 */
export function orderObjectServices(body: OrderInput): ObjectServiceInput[] {
  if (body.objectServices !== undefined) return body.objectServices;
  const startDate = body.serviceStartDate || body.installationStartDate || todayIso();
  const out: ObjectServiceInput[] = [];
  if (body.objectHasCameras) {
    out.push({ service: "kamery", startDate, endDate: null, cameraCount: body.objectCameraCount ?? null });
  }
  if (body.objectHasSswin) out.push({ service: "sswin", startDate, endDate: null });
  if (body.objectHasVideoreception) out.push({ service: "wideorecepcja", startDate, endDate: null });
  if (body.objectHasVideoverification) out.push({ service: "wideoweryfikacja", startDate, endDate: null });
  if (body.objectHasKd) out.push({ service: "kd", startDate, endDate: null });
  if (body.objectHasOfi) out.push({ service: "ofi", startDate, endDate: null });
  // Grupa interwencyjna jako usługa obiektu WYŁĄCZNIE z jawnej flagi — samo
  // „Grupa interwencyjna? Tak” z formularza publicznego jej nie zakłada
  // (zgadywanie usługi gorsze niż jej brak, src/routes/public.ts; pyt. 8 D2).
  if (body.objectHasGi) out.push({ service: "gi", startDate, endDate: null });
  return out;
}

/**
 * T1-W1: usługi wynikające z przełączników zlecenia (montaż kamer → kamery, wideo recepcja → wideorecepcja,
 * grupa interwencyjna → GI). Dla zlecenia na ISTNIEJĄCY obiekt to część stanu docelowego (patrz
 * `createOrderInTransactionSync`); `PUT /orders` używa tej samej mapy przy przełączeniu flagi.
 */
export function orderFlagServices(f: { isCameraInstallation?: boolean | null; videoReception?: boolean | null; interventionGroup?: boolean | null }): ServiceKey[] {
  return [
    ...(f.isCameraInstallation ? (["kamery"] as const) : []),
    ...(f.videoReception ? (["wideorecepcja"] as const) : []),
    ...(f.interventionGroup ? (["gi"] as const) : []),
  ];
}

/**
 * Data przesunięta o N miesięcy (`2026-01-31` + 1 mies. → `2026-02-28`).
 * Przewidywane zakończenie obiektu ze zlecenia to start usługi + długość umowy.
 */
export function addMonths(dateIso: string, months: number): string | null {
  // G3 (bughunt 2026-11): jedna reguła końca umowy dla nowego obiektu i zmiany warunków.
  return contractEndDate(dateIso, months);
}

/** Status z `PATCH /orders/:id/status` — tylko wartości ze słownika. */
export function parseOrderStatus(raw: unknown): OrderStatus {
  return parseEnum(raw, ORDER_STATUSES, "Status", { required: true }) as OrderStatus;
}

type CreatedOrder = Awaited<ReturnType<typeof fetchOrder>>;

async function fetchOrder(orderId: number) {
  const createdOrder = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, orderId))
    .limit(1);
  return createdOrder[0];
}

export type CreateOrderResult =
  | {
      ok: true;
      order: CreatedOrder;
      orderNumber: string;
      createdContractor: boolean;
      createdObject: boolean;
      /** I4 (bughunt 2026-11): ostrzeżenia dla biura (np. kwota GI/OFI bez osobnej linii). */
      warnings: string[];
    }
  | { ok: false; status: number; error: string; code?: string };

export type CreateOrderCoreResult =
  | {
      ok: true;
      orderId: number;
      orderNumber: string;
      contractorId: number;
      objectId: number;
      createdContractor: boolean;
      createdObject: boolean;
      /** I4 (bughunt 2026-11): ostrzeżenia dla biura (np. kwota GI/OFI bez osobnej linii). */
      warnings: string[];
    }
  | { ok: false; status: number; error: string; code?: string };

/**
 * I4 (bughunt 2026-11, Ekipa A2): zakres z grupą interwencyjną (albo OFI) OBOK usług innej linii
 * abonamentu, a zlecenie nie podało kwoty tej linii (`monthlyGi`/`monthlyOfi`) — serwer nie wie,
 * ile z łącznej kwoty to GI/OFI, więc całość ląduje w jednej linii (ZDW). Decyzja właściciela:
 * „GI liczona niezależnie — osobna linia”, więc zamiast cichego przypisania zwracamy ostrzeżenie
 * (zlecenie i tak powstaje — rozbicie da się poprawić w kartotece). Zapis kwoty GI NA zleceniu
 * wymaga migracji (`orders` nie ma `monthly_gi`) — poza zakresem.
 *
 * `lines` — linie abonamentu usług docelowych; `amountChanged` — czy kwota w ogóle trafia na
 * obiekt (0 / brak kwoty / brak zmiany łącznej = nic do rozbicia).
 */
export function abonamentLineWarnings(
  lines: ReadonlySet<"zdw" | "ofi" | "gi">,
  given: { monthlyGi?: number | null; monthlyOfi?: number | null },
  amount: number | null,
  where: string
): string[] {
  if (!amount || amount <= 0) return [];
  const out: string[] = [];
  const zl = `${Math.round(amount * 100) / 100} zł`;
  if (lines.has("gi") && (lines.has("zdw") || lines.has("ofi")) && given.monthlyGi == null) {
    out.push(
      `Zakres ma grupę interwencyjną obok innych usług, a nie podano kwoty „w tym GI” — abonament ${zl} ${where} bez osobnej linii GI; popraw podział (ZDW/OFI/GI) w kartotece obiektu`
    );
  }
  if (lines.has("ofi") && lines.has("zdw") && given.monthlyOfi == null) {
    out.push(
      `Zakres ma ochronę fizyczną (OFI) obok usług ZDW, a nie podano kwoty „w tym OFI” — abonament ${zl} ${where} bez osobnej linii OFI; popraw podział w kartotece obiektu`
    );
  }
  return out;
}

/**
 * Rdzeń zakładania zlecenia BEZ własnej transakcji — wołający MUSI ją otworzyć
 * (`createOrderFromInput` niżej albo `db.transaction` w `POST /leads/:id/win`, które
 * w tej samej transakcji zmienia też szansę i oferty). Ten sam better-sqlite3 pod
 * spodem (`(db as any).$client`), więc surowe `sqlite.prepare` i drizzle widzą jedno
 * połączenie. Porażka walidacji wraca jako `{ ok: false }` — rollback należy do
 * wołającego. Wyjątki lecą wyżej.
 */
export function createOrderInTransactionSync(
  body: OrderInput,
  /**
   * `skipServiceChanges`: wołający sam zapisze `kind`/`service_changes` (wygrana z szansy liczy
   * „było → będzie” z arkusza, z poprawkami i liniami oferty) — rdzeń nie liczy własnej migawki.
   */
  options: { source?: "internal" | "public"; user?: ActivityUser; skipServiceChanges?: boolean } = {}
): CreateOrderCoreResult {
  const source = options.source ?? "internal";

  /*
   * LEJEK HANDLOWY NIE ISTNIEJE DLA FORMULARZA PUBLICZNEGO. Kierunek jest
   * jednostronny (szansa → zlecenie), a zgłoszenie z internetu nie ma prawa
   * wskazać cudzej szansy ani przypisać sobie handlowca. Whitelist w
   * `src/routes/public.ts` i tak tych pól nie przepuszcza — to druga bramka,
   * na wypadek gdyby ktoś dopisał je kiedyś do listy pól publicznych.
   */
  const leadId = source === "public" ? undefined : body.leadId;
  let salespersonId = source === "public" ? undefined : body.salespersonId;

  // NIP z body sprawdzamy tylko wtedy, gdy ma zostać zapisany: przy wskazanym
  // kontrahencie NIP i nazwa płatnika przepisują się z kartoteki (niżej), więc
  // klient nie może złożyć zlecenia „na kontrahenta A z NIP-em firmy B".
  let normalizedNip = normalizeNIP(body.payerNip ?? "");
  if ((body.createContractor || !body.payerContractorId) && !validateNIP(normalizedNip)) {
    return { ok: false, status: 400, error: "Nieprawidłowy NIP (błędna suma kontrolna)" };
  }

  // Validate that we have either contractorId or createContractor flag
  if (!body.payerContractorId && !body.createContractor) {
    return {
      ok: false,
      status: 400,
      error: "Wybierz kontrahenta z kartoteki albo zaznacz założenie nowego",
    };
  }

  // Validate that we have either objectId or createObject flag
  if (!body.objectId && !body.createObject) {
    return {
      ok: false,
      status: 400,
      error: "Wybierz obiekt z kartoteki albo zaznacz założenie nowego",
    };
  }

  // Typ instalacji jest wymagany przy zakładaniu obiektu. Usług NIE wymagamy:
  // zlecenie bywa składane, zanim ktokolwiek wie, co finalnie na obiekcie stanie,
  // a pusty zestaw usług jest widoczną luką w kartotece (lepszą niż zgadnięta usługa).
  if (body.createObject && !body.objectInstallationType) {
    return {
      ok: false,
      status: 400,
      error: "Przy zakładaniu obiektu podaj typ instalacji (nowa albo przejęcie)",
    };
  }

  // Zakres usług zlecenia: lista z body albo odtworzona z flag `objectHas*`.
  // Liczona RAZ — trafia i na zlecenie (JSON), i do zakładanego obiektu, więc
  // dwa wyliczenia mogłyby się rozjechać na dacie „dziś” o północy.
  let orderPeriods = orderObjectServices(body);
  /*
   * T1-W1 (test na kartotece 2026-11-26): zlecenie biura na ISTNIEJĄCY obiekt z JAWNYM zakresem usług (OrderForm
   * wysyła pełny stan docelowy: usługi obiektu ∪ dopisane) — przełączniki „montaż kamer”, „wideo recepcja”
   * i „grupa interwencyjna” należą do tego zakresu; gdy klient ich nie przysłał jako okresów, dopisujemy je —
   * zlecenie, mail, migawka „było → będzie” i „Wprowadź do kartoteki” mówią wtedy to samo.
   * PUSTY zakres (`[]`/brak — stary kształt formularza i klienci API) zostaje bez dopisywania: model ADV-L1/L2
   * („przełącznik na zleceniu serwisowym to nie zmiana usług”) — zamiast ciszy ostrzeżenie niżej.
   * Nowy obiekt (zakres = okresy zakładanego obiektu) i wygrana z szansy (własna migawka) bez zmian.
   */
  if (!body.createObject && source === "internal" && !options.skipServiceChanges && orderPeriods.length > 0) {
    const extra = orderFlagServices(body).filter((k) => !orderPeriods.some((p) => normalizeServiceKey(p.service) === k));
    if (extra.length) {
      const startDate = body.serviceStartDate || body.installationStartDate || todayIso();
      orderPeriods = [
        ...orderPeriods,
        ...extra.map((k) =>
          k === "kamery"
            ? { service: k, startDate, endDate: null, cameraCount: body.cameraCount ?? null }
            : { service: k, startDate, endDate: null }
        ),
      ];
    }
  }
  /*
   * Migracja 0128 (D4, błąd A7): jawne „sam montaż / jednorazowo — bez abonamentu”. Wpisana kwota abonamentu
   * (≥ 0,01 zł) wygrywa z zaznaczeniem — ta sama reguła co arkusz wygranej (S2-1/S2-7). Nowy obiekt „sam montaż”
   * nie dostaje okresów usług ABONAMENTOWYCH (dotąd montaż zakładał mu „Kamery” bez kwoty od daty startu).
   */
  const noSubscription = body.noSubscription === true && !(Number(body.monthlyAmount) >= 0.01);
  if (noSubscription && body.createObject) {
    orderPeriods = orderPeriods.filter((p) => !SERVICE_BY_KEY[normalizeServiceKey(p.service) as ServiceKey]?.subscription);
  }
  const orderServicesJson = orderPeriods.length > 0 ? JSON.stringify(orderPeriods) : null;

  let contractorId: number;
  let objectId: number;
  let createdContractor = false;
  let createdObject = false;
  let orderId: number;
  /** I3: migawka „było → będzie” zlecenia biura na istniejący obiekt (JSON) albo null. */
  let pendingChanges: string | null = null;
  // I4: ostrzeżenia dla biura (zwracane w odpowiedzi `POST /orders`, zlecenie i tak powstaje).
  const warnings: string[] = [];
  /** Pinezka szansy (QA W3, B5) — współrzędne dla zakładanego obiektu, gdy link ich nie niesie. */
  let leadPin: { mapsUrl: string | null; lat: number | null; lng: number | null } | null = null;

  /*
   * Step 0: SZANSA SPRZEDAŻY. Sprawdzamy ją W TRANSAKCJI, bo reguła „jedna
   * szansa = jedno zlecenie” jest wyścigiem: dwa równoległe kliknięcia
   * „Utwórz zlecenie” z tej samej karty przeszłyby kontrolę poza transakcją.
   */
  if (leadId !== undefined) {
    const lead = sqlite
      .prepare("SELECT id, title, stage, order_id, salesperson_id, deleted_at, maps_url, lat, lng FROM leads WHERE id = ? LIMIT 1")
      .get(leadId) as
      | {
          id: number;
          title: string;
          stage: string;
          order_id: number | null;
          salesperson_id: number | null;
          deleted_at: string | null;
          maps_url: string | null;
          lat: number | null;
          lng: number | null;
        }
      | undefined;

    if (!lead) {
      return { ok: false, status: 400, error: "Szansa sprzedaży nie istnieje" };
    }
    /*
     * R9 (retest ankiety 2026-11-28): zlecenie NIE przypina się do szansy w koszu ani przegranej — karta szansy
     * pokazywałaby przegraną ze zleceniem (a kosz: ukrytą). Droga wyjścia w komunikacie: przywrócić / wznowić
     * szansę albo zapisać zlecenie bez powiązania. Ścieżka wygranej (`POST /leads/:id/win`) ma własną bramkę
     * przed tą (przegrana → 400), więc tu trafia tylko zwykłe `POST /orders` z `leadId`.
     */
    if (lead.deleted_at) {
      return {
        ok: false,
        status: 409,
        code: "LEAD_DELETED",
        error: `Szansa „${lead.title}” jest w koszu — przywróć ją na liście szans albo zapisz zlecenie bez powiązania z szansą`,
      };
    }
    if (lead.stage === "przegrany") {
      return {
        ok: false,
        status: 409,
        code: "LEAD_LOST",
        error: `Szansa „${lead.title}” jest przegrana — wznów ją na karcie szansy („Wznów”) albo zapisz zlecenie bez powiązania z szansą`,
      };
    }
    if (lead.order_id !== null) {
      return {
        ok: false,
        status: 409,
        error: `Szansa „${lead.title}” ma już zlecenie — otwórz istniejące zamiast zakładać drugie`,
      };
    }
    // Handlowiec ze zlecenia ma pierwszeństwo; bez niego dziedziczy się
    // właściciel szansy (to on ten lejek prowadzi).
    if (salespersonId === undefined && lead.salesperson_id !== null) {
      salespersonId = lead.salesperson_id;
    }
    leadPin = { mapsUrl: lead.maps_url, lat: lead.lat, lng: lead.lng };
  }

  // Step 1: Handle contractor (create new or use existing)
  // K2 (bughunt 2026-11-K): NIP z kartoteki przy `createContractor` — biuro (źródło wewnętrzne)
  // PODPINA istniejącego kontrahenta zamiast 409 po wypełnieniu całego formularza (jak „Użyj tego”).
  // Formularz publiczny dostaje 409 z kodem — jego trasa sama wybiera istniejącego (src/routes/public.ts).
  let reuseByNip: { id: number } | undefined;
  if (body.createContractor) {
    reuseByNip = sqlite
      .prepare("SELECT id FROM contractors WHERE nip = ? ORDER BY active DESC, id ASC LIMIT 1")
      .get(normalizedNip) as { id: number } | undefined;
    if (reuseByNip && source !== "internal") {
      return {
        ok: false,
        status: 409,
        code: "CONTRACTOR_NIP_EXISTS",
        error: "Kontrahent z tym NIP-em jest już w kartotece — wybierz istniejącego zamiast zakładać nowego",
      };
    }
  }
  if (body.createContractor && !reuseByNip) {

    // Create new contractor using raw SQL for transaction support
    const insertContractorStmt = sqlite.prepare(`
      INSERT INTO contractors (name, nip, address, city, postal_code, phone, email, contact_person, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `);

    const contractorInsert = insertContractorStmt.run(
      body.payerName,
      normalizedNip,
      body.contractorAddress || null,
      body.contractorCity || null,
      body.contractorPostalCode || null,
      body.contractorPhone || null,
      body.contractorEmail || null,
      body.contractorContactPerson || null
    );

    contractorId = Number(contractorInsert.lastInsertRowid);
    createdContractor = true;
  } else {
    // Use existing contractor
    if (reuseByNip) {
      body.payerContractorId = reuseByNip.id;
      // A15 (ankieta 2026-11-28): NIP już w kartotece, a nikt nie kliknął „Użyj tego” — zlecenie dostaje
      // nazwę płatnika z kartoteki (K2, celowo), ale już nie po cichu.
      const known = sqlite.prepare("SELECT name FROM contractors WHERE id = ?").get(reuseByNip.id) as { name: string } | undefined;
      const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      if (known && norm(known.name) !== norm(body.payerName)) {
        warnings.push(
          `NIP ${normalizedNip} jest już w kartotece — zlecenie podpięto pod kontrahenta „${known.name}” (nazwa z kartoteki zamiast wpisanej „${body.payerName}”)`
        );
      }
    }
    if (!body.payerContractorId) {
      return {
        ok: false,
        status: 400,
        error: "Wybierz kontrahenta (płatnika) z kartoteki albo zaznacz założenie nowego",
      };
    }

    // Verify contractor exists
    const checkContractorStmt = sqlite.prepare(
      "SELECT id, nip, name, active FROM contractors WHERE id = ? LIMIT 1"
    );
    const contractor = checkContractorStmt.get(body.payerContractorId) as
      | { id: number; nip: string; name: string; active: number }
      | undefined;

    if (!contractor) {
      return {
        ok: false,
        status: 400,
        error: "Wybrany kontrahent nie istnieje (mógł zostać usunięty) — wybierz go ponownie",
      };
    }

    contractorId = body.payerContractorId;
    // Migawka płatnika na zleceniu = dane WYBRANEGO kontrahenta, nie to, co
    // przyszło w body — inaczej zlecenie nosiło NIP innej firmy niż jego FK.
    normalizedNip = contractor.nip;
    // Nazwa też z kartoteki (przegląd Faz 0–1, D1): inna nazwa przy FK klienta A
    // dawała zlecenie „Zupełnie Inna Firma SA” z NIP-em i FK klienta A.
    body.payerName = contractor.name;
    // T1-Ś5: kontrahent w archiwum — ostrzeżenie, nie blokada (zlecenie go nie reaktywuje).
    if (source === "internal" && !options.skipServiceChanges && !contractor.active) {
      warnings.push(
        `Kontrahent „${contractor.name}” jest w archiwum — zlecenie go nie przywraca; jeśli wraca do współpracy, przywróć go w kartotece kontrahentów`
      );
    }
  }

  // Step 2: Handle object (create new or use existing)
  if (body.createObject) {
    // Create new object
    // Usługi obiektu przepisujemy ze zlecenia JAKO OKRESY (`object_services`),
    // a flagi `has_*` i `type` są z nich WYLICZANE — dokładnie tak, jak przy
    // zapisie z kartoteki. Jawny `objectType` ze starszych klientów API ma
    // pierwszeństwo tylko dla @deprecated kolumny `type`.
    const periods = orderPeriods;
    const objectServices = flagsFromServices(periods);
    const objectCameraCount = objectServices.cameraCount;

    /*
     * WSPÓŁRZĘDNE (QA W3, B5): obiekt z wygranej/zlecenia dostaje `latitude/longitude`
     * — z linku pinezki (`@lat,lng`, `?q=lat,lng`), a gdy link ich nie niesie (krótki
     * `maps.app.goo.gl`) albo pinezka szansy to same współrzędne — z szansy. Pinezkę
     * szansy bierzemy tylko wtedy, gdy zlecenie nie wskazało innej lokalizacji.
     */
    let coords = pinCoords(body.objectLocationUrl, null, null);
    if (!coords && leadPin && (!body.objectLocationUrl || body.objectLocationUrl === leadPin.mapsUrl)) {
      coords = pinCoords(leadPin.mapsUrl, leadPin.lat, leadPin.lng);
    }
    const objectMapsUrl = body.objectLocationUrl || mapsUrlFromCoords(coords?.lat, coords?.lng);

    const insertObjectStmt = sqlite.prepare(`
      INSERT INTO objects (contractor_id, name, address, city, maps_url, latitude, longitude, expected_end_date, type, has_cameras, camera_count, has_sswin, has_videoreception, has_ofi, has_videoverification, has_kd, has_gi, object_kind, installation_type, status, department, monthly_zdw, monthly_ofi, monthly_gi, monthly_rental, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `);

    /*
     * ROZBICIE ABONAMENTU ZE ZLECENIA. Zlecenie niesie JEDNĄ kwotę
     * (`monthlyAmount`), a obiekt trzyma abonament rozbity na ZDW i OFI, więc
     * kwotę trzeba przypisać do linii — tą samą regułą, co migracja 0082
     * (src/lib/abonament-split.ts): decydują usługi zaznaczone na zleceniu.
     *
     * TODO: formularz zlecenia nie rozróżnia, ile z kwoty idzie za dozór, a ile
     * za ochronę fizyczną. Zlecenie mieszane (OFI + kamery) trafia więc w
     * całości na ZDW — do rozstrzygnięcia przez handlowca w kartotece. Docelowo
     * formularz powinien przyjmować dwie kwoty; wtedy to miejsce znika.
     */
    let abonament = splitAbonament({
      monthlyValue: body.monthlyAmount || null,
      hasOfi: objectServices.hasOfi,
      hasCameras: objectServices.hasCameras,
      hasSswin: objectServices.hasSswin,
      hasVideoreception: objectServices.hasVideoreception,
      hasVideoverification: objectServices.hasVideoverification,
      hasKd: objectServices.hasKd,
      hasGi: objectServices.hasGi,
    });
    // W2-4 (R3): linie GI/OFI podane wprost (wygrana z oferty z sekcjami „gi”/„ofi”,
    // formularz z osobną kwotą) — GI liczona niezależnie, ZDW = reszta łącznej kwoty.
    if (body.monthlyGi != null || body.monthlyOfi != null) {
      const gi = body.monthlyGi != null && body.monthlyGi > 0 ? body.monthlyGi : null;
      const ofi = body.monthlyOfi != null && body.monthlyOfi > 0 ? body.monthlyOfi : null;
      const rest = Math.round(((body.monthlyAmount ?? 0) - (gi ?? 0) - (ofi ?? 0)) * 100) / 100;
      if (rest < 0) {
        return { ok: false, status: 400, error: "Abonament łączny jest mniejszy niż suma linii GI i OFI" };
      }
      abonament = { ...abonament, monthlyZdw: rest > 0 ? rest : null, monthlyOfi: ofi, monthlyGi: gi };
    }
    // I4 (bughunt 2026-11): mieszany zakres z GI/OFI bez kwoty tej linii — ostrzeżenie zamiast ciszy.
    warnings.push(
      ...abonamentLineWarnings(
        new Set(SERVICE_REGISTRY.filter((d) => objectServices[d.flag]).map((d) => d.abonamentLine)),
        { monthlyGi: body.monthlyGi, monthlyOfi: body.monthlyOfi },
        body.monthlyAmount ?? null,
        "zapisano na nowym obiekcie"
      )
    );

    /*
     * PRZEWIDYWANE ZAKOŃCZENIE OBIEKTU = start usługi + długość umowy. Liczymy
     * je tylko wtedy, gdy zlecenie niesie OBA składniki — data wzięta z samej
     * długości umowy (od „dziś”) byłaby zmyślona, a puste pole jest uczciwe.
     */
    const expectedEndDate =
      body.serviceStartDate && body.contractLengthMonths
        ? addMonths(body.serviceStartDate, body.contractLengthMonths)
        : null;

    const objectInsert = insertObjectStmt.run(
      contractorId,
      body.objectName,
      body.objectAddress || null,
      body.objectCity || null,
      // Pinezka ze zlecenia trafia do kartoteki — dotąd link zostawał na
      // zleceniu, a obiekt nie miał jak pokazać „Otwórz w Google Maps”.
      objectMapsUrl || null,
      coords?.lat ?? null,
      coords?.lng ?? null,
      expectedEndDate,
      body.objectType ?? legacyObjectType(objectServices),
      objectServices.hasCameras ? 1 : 0,
      objectCameraCount,
      objectServices.hasSswin ? 1 : 0,
      objectServices.hasVideoreception ? 1 : 0,
      objectServices.hasOfi ? 1 : 0,
      objectServices.hasVideoverification ? 1 : 0,
      objectServices.hasKd ? 1 : 0,
      objectServices.hasGi ? 1 : 0,
      // Rodzaj obiektu ze zlecenia (ten sam słownik, co szansa) trafia do kartoteki (Faza 2).
      body.objectKind || null,
      body.objectInstallationType,
      "pending",
      "technical",
      abonament.monthlyZdw,
      abonament.monthlyOfi,
      abonament.monthlyGi ?? null,
      // Dzierżawa to trzecia część miesięcznego przychodu obiektu. Bez tej
      // linii kwota ze zlecenia zostawała wyłącznie na zleceniu, a Analityka
      // pokazywała zaniżony przychód obiektów ze sprzętem w najmie.
      body.rentalAmount || null,
      body.notes || null
    );

    objectId = Number(objectInsert.lastInsertRowid);
    createdObject = true;

    /*
     * OKRESY USŁUG w tej samej transakcji, co obiekt. Blok chodzi na surowym
     * better-sqlite3 (`sqlite.exec("BEGIN")` wyżej), ale drizzle dzieli z nim
     * TO SAMO połączenie (`(db as any).$client`), więc sync flag niżej też
     * jest objęty tą transakcją — obiekt bez okresów nie zdąży się pokazać.
     */
    const insertServiceStmt = sqlite.prepare(`
      INSERT INTO object_services (object_id, service, start_date, start_estimated, end_date, camera_count, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `);
    for (const p of periods) {
      insertServiceStmt.run(
        objectId,
        p.service,
        p.startDate,
        // „Dziś (szacunkowo)” z szansy zostaje szacunkiem — analityka liczy takie
        // starty osobno (Faza 0, pkt 9; wcześniej flaga ginęła i default 0 udawał datę realną).
        p.startEstimated ? 1 : 0,
        p.endDate ?? null,
        p.service === "kamery" ? p.cameraCount ?? null : null,
        p.notes ?? null
      );
    }
    // Flagi policzyliśmy już przy INSERT-cie; sync jest jedynym miejscem, które
    // zna regułę cache'u, więc przechodzimy przez nie także tutaj.
    if (periods.length > 0) syncObjectServiceFlags(db, objectId);

    // Add history entry for the new object
    const objectData = JSON.stringify({
      id: objectId,
      contractorId,
      name: body.objectName,
      hasCameras: objectServices.hasCameras,
      hasSswin: objectServices.hasSswin,
      hasVideoreception: objectServices.hasVideoreception,
      hasOfi: objectServices.hasOfi,
      hasVideoverification: objectServices.hasVideoverification,
      hasKd: objectServices.hasKd,
      hasGi: objectServices.hasGi,
      objectKind: body.objectKind || null,
      cameraCount: objectCameraCount,
      expectedEndDate,
      services: periods.map((p) => ({
        service: p.service,
        startDate: p.startDate,
        endDate: p.endDate ?? null,
        cameraCount: p.service === "kamery" ? p.cameraCount ?? null : null,
      })),
      status: "pending",
      department: "technical",
    });

    const insertHistoryStmt = sqlite.prepare(`
      INSERT INTO object_history (object_id, action, description, new_value, created_at)
      VALUES (?, ?, ?, ?, datetime('now'))
    `);

    // Opis zdradza pochodzenie: obiekt z anonimowego formularza ZDW czeka na
    // weryfikację (status `pending`, dział techniczny) i handlowiec ma to widzieć.
    insertHistoryStmt.run(
      objectId,
      "created",
      source === "public"
        ? "Utworzono ze zgłoszenia klienta z formularza na stronie (do weryfikacji — kwoty i warunki uzupełnia biuro)"
        : "Utworzono z zlecenia montażu",
      objectData
    );
  } else {
    // Use existing object
    if (!body.objectId) {
      return {
        ok: false,
        status: 400,
        error: "Wybierz obiekt z kartoteki albo zaznacz założenie nowego",
      };
    }

    // Verify object exists
    const object = db.select().from(schema.objects).where(eq(schema.objects.id, body.objectId)).get();

    if (!object) {
      return {
        ok: false,
        status: 400,
        error: "Wybrany obiekt nie istnieje (mógł zostać usunięty) — wybierz go ponownie",
      };
    }

    /*
     * I3 (bughunt 2026-11, luka E9 z ANALIZA-D2): płatnik zlecenia = kontrahent obiektu z kartoteki
     * (decyzja: „klient szansy = kontrahent-płatnik obiektu”, agencje bez osobnej obsługi). Zlecenie
     * z płatnikiem A na obiekt kontrahenta B rozjeżdża fakturę, historię i opiekuna — 400.
     */
    if (object.contractorId !== contractorId) {
      const owner = object.contractorId != null
        ? (sqlite.prepare("SELECT name FROM contractors WHERE id = ?").get(object.contractorId) as { name: string } | undefined)
        : undefined;
      return {
        ok: false,
        status: 400,
        code: "ORDER_PAYER_NOT_OWNER",
        error: `Obiekt „${object.name}” należy do ${owner ? `„${owner.name}”` : "innego kontrahenta"} — płatnikiem zlecenia na ten obiekt jest jego kontrahent`,
      };
    }

    objectId = body.objectId;

    /*
     * A11 (ankieta 2026-11-28): drugie zlecenie na tym samym obiekcie, zanim poprzednie „wprowadzono do kartoteki”.
     * Każde liczy „było” od tego samego stanu kartoteki — nie blokujemy (bywa celowe), ale mówimy to wprost.
     */
    if (source === "internal") {
      const pending = sqlite
        .prepare(
          `SELECT order_number FROM orders
            WHERE object_id = ? AND service_changes IS NOT NULL AND applied_at IS NULL AND status <> 'cancelled'
            ORDER BY id`
        )
        .all(objectId) as { order_number: string }[];
      if (pending.length) {
        warnings.push(
          `Obiekt „${object.name}” ma niewprowadzone do kartoteki ${pending.length === 1 ? "zlecenie" : "zlecenia"} ${pending
            .map((p) => p.order_number)
            .join(", ")} — „było” tego zlecenia liczy się od kartoteki bez tamtych zmian; wprowadź je najpierw albo sprawdź „było → będzie”`
        );
      }
    }

    // T1-Ś5: obiekt nieaktywny — ostrzeżenie, nie blokada (zlecenie ani „Wprowadź do kartoteki” nie zmieniają statusu).
    if (source === "internal" && !options.skipServiceChanges && object.status === "inactive") {
      warnings.push(
        `Obiekt „${object.name}” jest nieaktywny — zlecenie ani „Wprowadź do kartoteki” nie zmieniają jego statusu (analityka go nie liczy); jeśli wraca do obsługi, zmień status w kartotece obiektu`
      );
    }

    /*
     * I3 (bughunt 2026-11): zlecenie biura na ISTNIEJĄCY obiekt niesie „było → będzie” jak zlecenie
     * z wygranej — ten sam przycisk „Wprowadź do kartoteki” (kartoteka NIE zmienia się teraz).
     * Zakres zlecenia = stan docelowy (usługi dopisywane, łączna liczba kamer, łączna kwota).
     * Mniejsza liczba kamer niż w kartotece = bez zmiany kamer (zmniejszenia robi się w kartotece).
     */
    if (!options.skipServiceChanges && source === "internal") {
      // I6: stan zakontraktowany z OKRESÓW (cache flag to stan „na dziś”).
      const before = objectServiceState(withContractedServiceFlags(db, object));
      // T1-W1: zakres = okresy zlecenia ∪ przełączniki (orderPeriods ma już dopisane usługi z przełączników).
      const services = [
        ...new Set(orderPeriods.map((p) => normalizeServiceKey(p.service)).filter((k): k is ServiceKey => !!k)),
      ];
      const kameryPeriod = orderPeriods.find((p) => p.service === "kamery");
      let cams = body.cameraCount ?? kameryPeriod?.cameraCount ?? null;
      if (cams != null && before.services.includes("kamery") && before.cameraCount != null && cams < before.cameraCount) {
        // T1-Ś1: reguła „stan docelowy, mniej = bez zmiany” zostaje, ale już nie po cichu.
        warnings.push(
          `Liczba kamer na zleceniu (${cams}) jest mniejsza niż w kartotece (${before.cameraCount}) — zlecenie nie zmniejsza liczby kamer; zmniejszenie zrób w kartotece obiektu (zakończ okres)`
        );
        cams = before.cameraCount;
      }
      // T1-W1: pusty zakres + przełącznik usługi, której obiekt nie ma — nic nie dopisujemy (ADV-L1/L2), ale mówimy to.
      if (!body.objectServices?.length) {
        const ignored = orderFlagServices(body).filter((k) => !before.services.includes(k));
        if (ignored.length) {
          warnings.push(
            `Zaznaczono ${ignored.map((k) => `„${SERVICE_BY_KEY[k]?.label ?? k}”`).join(", ")}, ale zlecenie nie ma zakresu usług — usługa nie trafi do kartoteki przez „Wprowadź do kartoteki”; dopisz ją w zakresie zlecenia (odśwież formularz) albo w kartotece obiektu`
          );
        }
      }
      // T1-W1: jawny zakres usług bez usługi, którą obiekt ma — zlecenie usług nie zdejmuje (jak ADV-L2-4).
      if (body.objectServices && body.objectServices.length > 0) {
        const dropped = before.services.filter((s) => !services.includes(s));
        if (dropped.length) {
          warnings.push(
            `Zlecenie nie zdejmuje usług z kartoteki (zakończ okres w kartotece obiektu): ${dropped.map((s) => SERVICE_BY_KEY[s]?.label ?? s).join(", ")}`
          );
        }
      }
      try {
        const ch = computeServiceChanges(before, {
          services,
          cameraCount: cams,
          monthlyTotal: body.monthlyAmount ?? null,
          monthlyRental: body.rentalAmount ?? null,
          contractMonths: body.contractLengthMonths ?? null,
          effectiveDate: body.serviceStartDate || body.installationStartDate || todayIso(),
          lineTargets: { monthlyGi: body.monthlyGi ?? null, monthlyOfi: body.monthlyOfi ?? null },
          endDatePolicy: "withAbonament",
        });
        if (!ch.empty) pendingChanges = JSON.stringify({ ...ch, objectId });
        // I4: dopisywane usługi z RÓŻNYCH linii (np. GI + KD) bez kwoty linii — przyrost idzie do
        // jednej linii (`computeServiceChanges`), więc biuro dostaje ostrzeżenie.
        const total = (st: typeof ch.before) => (st.monthlyZdw ?? 0) + (st.monthlyOfi ?? 0) + (st.monthlyGi ?? 0);
        const delta = Math.round((total(ch.after) - total(ch.before)) * 100) / 100;
        const changedLines = new Set(
          ch.ops.map((o) => (o.op === "add" ? SERVICE_BY_KEY[o.service].abonamentLine : "zdw"))
        );
        warnings.push(
          ...abonamentLineWarnings(
            changedLines,
            { monthlyGi: body.monthlyGi, monthlyOfi: body.monthlyOfi },
            delta > 0 ? delta : null,
            "(przyrost) trafi przy wprowadzeniu do kartoteki w jedną linię,"
          )
        );
      } catch (err) {
        if ((err as { status?: unknown }).status === 400) return { ok: false, status: 400, error: (err as Error).message };
        throw err;
      }
    }
  }

  // A12 (ankieta 2026-11-28): start usługi sprzed ponad 30 dni — formularz wewnętrzny przyjmuje, ale ostrzega.
  if (source === "internal" && body.serviceStartDate) {
    const limit = new Date(`${todayIso()}T12:00:00Z`);
    limit.setUTCDate(limit.getUTCDate() - START_WARN_DAYS);
    if (body.serviceStartDate < limit.toISOString().slice(0, 10)) {
      warnings.push(
        `Termin rozpoczęcia usługi (${plDateText(body.serviceStartDate)}) jest ponad ${START_WARN_DAYS} dni wstecz — sprawdź datę (od niej liczą się okresy usług i koniec umowy)`
      );
    }
  }

  // Step 3: Create the order
  const insertOrderStmt = sqlite.prepare(`
    INSERT INTO orders (
      order_number, requester_name, requester_phone, requester_email,
      payer_name, payer_nip, payer_invoice_email, payer_contractor_id,
      object_name, object_kind, object_address, object_city, object_location_url, object_id,
      contact_person, contact_phone, contact_email,
      is_camera_installation, camera_count, megaphone_count, vtools_offer_number,
      internet_included, intervention_group, video_reception,
      monthly_amount, contract_length_months, rental_amount, rental_length_months, invoice_issuer,
      setup_amount, setup_note, no_subscription,
      object_services,
      lead_id, salesperson_id,
      status, service_start_date, installation_start_date, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
  `);

  // generateOrderNumber() draws a random suffix, so two concurrent creates in
  // the same year can collide on the orders.order_number UNIQUE constraint.
  // Regenerate and retry a bounded number of times before giving up, so a
  // birthday-paradox collision no longer surfaces as a 500 / rolled-back order.
  let orderInsert: Database.RunResult | undefined;
  // Numer, który faktycznie wszedł do bazy — potrzebny do wpisu w dzienniku
  // szansy („Utworzono zlecenie ZL-… z szansy”).
  let insertedNumber = "";
  for (let attempt = 0; attempt < 10; attempt++) {
    const orderNumber = generateOrderNumber();
    try {
      orderInsert = insertOrderStmt.run(
        orderNumber,
        body.requesterName,
        body.requesterPhone,
        body.requesterEmail,
        body.payerName,
        normalizedNip,
        body.payerInvoiceEmail || null,
        contractorId,
        body.objectName,
        body.objectKind ?? null,
        body.objectAddress || null,
        body.objectCity || null,
        body.objectLocationUrl || null,
        objectId,
        body.contactPerson,
        body.contactPhone,
        body.contactEmail || null,
        body.isCameraInstallation ? 1 : 0,
        // ADV-L11 (bughunt 2026-11-ADV-L): 0 kamer (arkusz wygranej) = 0 także na zleceniu — obiekt i okres
        // dostają 0, a `|| null` gubiło zero. Puste pole formularza przychodzi jako null/undefined.
        body.cameraCount ?? null,
        body.megaphoneCount || null,
        body.vtoolsOfferNumber || null,
        body.internetIncluded ? 1 : 0,
        // Flagi zlecenia są też POCHODNĄ okresów (Faza 2, D2 M5): okres `gi`
        // / `wideorecepcja` w zakresie usług zapala je, nawet gdy formularz ich nie wysłał.
        body.interventionGroup || orderPeriods.some((p) => p.service === "gi") ? 1 : 0,
        body.videoReception || orderPeriods.some((p) => p.service === "wideorecepcja") ? 1 : 0,
        body.monthlyAmount || null,
        body.contractLengthMonths || null,
        body.rentalAmount || null,
        body.rentalLengthMonths || null,
        body.invoiceIssuer || null,
        // Migracja 0128: wdrożenie jednorazowo (0 = brak kwoty, jak dzierżawa) i „sam montaż”.
        body.setupAmount || null,
        body.setupAmount ? body.setupNote || null : null,
        noSubscription ? 1 : 0,
        // Zakres usług ZOSTAJE NA ZLECENIU (JSON) — niezależnie od tego, czy
        // powstał z niego obiekt. Bez tego edycja zlecenia, jego szczegóły
        // i mail nie mają skąd wziąć „Kamery 8 szt., od 2026-10-01”.
        orderServicesJson,
        leadId ?? null,
        salespersonId ?? null,
        body.status || "new",
        body.serviceStartDate || null,
        body.installationStartDate || null,
        body.notes || null
      );
      insertedNumber = orderNumber;
      break;
    } catch (err) {
      // A constraint violation aborts only this statement, not the
      // surrounding transaction, so retrying with a fresh number is safe.
      const code = (err as { code?: string }).code;
      if (attempt < 9 && code === "SQLITE_CONSTRAINT_UNIQUE") {
        continue;
      }
      throw err;
    }
  }

  if (!orderInsert) {
    throw new Error("Nie udało się nadać unikalnego numeru zlecenia — spróbuj ponownie");
  }

  orderId = Number(orderInsert.lastInsertRowid);
  if (!options.skipServiceChanges) {
    /*
     * I3: zlecenie „zmiana” na istniejącym obiekcie z migawką do „Wprowadź do kartoteki”.
     * L3 (bughunt 2026-11-L): rodzaj ZAWSZE jawny — `zmiana` przy istniejącym obiekcie (także gdy przy
     * przyjęciu nic się nie zmienia; późniejsza edycja w `PUT /orders` policzy wtedy „było → będzie”),
     * `nowy_obiekt` przy obiekcie założonym z tego zlecenia. `NULL` zostaje tylko w starych wierszach.
     * Wygrana z szansy (`skipServiceChanges`) ustawia rodzaj sama.
     */
    const kind = createdObject ? "nowy_obiekt" : source === "internal" ? "zmiana" : null;
    if (kind) sqlite.prepare("UPDATE orders SET kind = ?, service_changes = ? WHERE id = ?").run(kind, pendingChanges, orderId);
  }

  /*
   * Step 4: LINK W DRUGĄ STRONĘ. Szansa dostaje numer zlecenia, a przy okazji
   * kontrahenta i obiekt, jeśli ich jeszcze nie miała (`COALESCE` — zlecenie
   * nie przepina szansy, która wskazuje już inną kartotekę). `last_activity_at`
   * przesuwamy, bo założenie zlecenia to najmocniejsza aktywność, jaka się
   * szansie może przydarzyć — inaczej lejek zaraz po wygranej zaczyna „gnić”.
   */
  if (leadId !== undefined) {
    /*
     * Obiekt dopinamy tylko wtedy, gdy szansa nie ma jeszcze klienta albo ma TEGO
     * SAMEGO, co zlecenie (Faza 0, pkt 8). Szansa klienta B nie może dostać obiektu
     * założonego pod kontrahentem A — 1 szansa = 1 obiekt jej własnego klienta.
     */
    sqlite
      .prepare(
        `UPDATE leads
            SET order_id = ?,
                object_id = CASE
                  WHEN object_id IS NULL AND (contractor_id IS NULL OR contractor_id = ?) THEN ?
                  ELSE object_id
                END,
                contractor_id = COALESCE(contractor_id, ?),
                last_activity_at = datetime('now'),
                updated_at = datetime('now')
          WHERE id = ?`
      )
      .run(orderId, contractorId, objectId, contractorId, leadId);

    /*
     * Oś czasu szansy. `logActivity` chodzi po drizzle, ale drizzle dzieli
     * z tym blokiem TO SAMO połączenie better-sqlite3 (`(db as any).$client`),
     * więc wpis jest objęty tą samą transakcją, co zlecenie.
     */
    logActivity(db, {
      entityType: "lead",
      entityId: leadId,
      objectId,
      user: options.user ?? null,
      action: "linked",
      field: "order_id",
      newValue: String(orderId),
      summary: `Utworzono zlecenie ${insertedNumber} z szansy`,
    });
  }

  return { ok: true, orderId, orderNumber: insertedNumber, contractorId, objectId, createdContractor, createdObject, warnings };
}

/**
 * Zgłoszenie OSOBY PRYWATNEJ z formularza na stronie (docs/FORMULARZ-PUBLICZNY-2026-11-30.md).
 *
 * Kartoteka kontrahentów wymaga NIP-u (`contractors.nip` NOT NULL UNIQUE), a szanse obsługują tylko firmy
 * (decyzja 2026-11-26) — więc zgłoszenie bez NIP-u NIE zakłada kontrahenta ani obiektu. Powstaje samo zlecenie
 * (`payer_nip = ''`, bez `payer_contractor_id`/`object_id`, okresy usług tylko na zleceniu), które biuro
 * obsługuje ręcznie: oddzwania, ustala formę umowy i dopiero wtedy zakłada kartotekę. Bez migracji.
 */
export function createPublicPrivatePersonOrder(body: OrderInput): { ok: true; orderId: number; orderNumber: string } {
  const periods = orderObjectServices(body);
  const insert = sqlite.prepare(`
    INSERT INTO orders (
      order_number, requester_name, requester_phone, requester_email,
      payer_name, payer_nip, payer_invoice_email, payer_contractor_id,
      object_name, object_kind, object_address, object_city, object_location_url, object_id,
      contact_person, contact_phone, contact_email,
      is_camera_installation, camera_count, intervention_group, video_reception,
      object_services, status, service_start_date, installation_start_date, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, '', ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, datetime('now'), datetime('now'))
  `);
  for (let attempt = 0; attempt < 10; attempt++) {
    const orderNumber = generateOrderNumber();
    try {
      const r = insert.run(
        orderNumber,
        body.requesterName,
        body.requesterPhone,
        body.requesterEmail,
        body.payerName,
        body.payerInvoiceEmail || null,
        body.objectName,
        body.objectKind ?? null,
        body.objectAddress || null,
        body.objectCity || null,
        body.objectLocationUrl || null,
        body.contactPerson,
        body.contactPhone,
        body.contactEmail || null,
        body.isCameraInstallation ? 1 : 0,
        body.cameraCount ?? null,
        body.interventionGroup ? 1 : 0,
        body.videoReception || periods.some((p) => p.service === "wideorecepcja") ? 1 : 0,
        periods.length > 0 ? JSON.stringify(periods) : null,
        body.serviceStartDate || null,
        body.installationStartDate || null,
        body.notes || null
      );
      return { ok: true, orderId: Number(r.lastInsertRowid), orderNumber };
    } catch (err) {
      if (attempt < 9 && (err as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") continue;
      throw err;
    }
  }
  throw new Error("Nie udało się nadać unikalnego numeru zlecenia — spróbuj ponownie");
}

/**
 * Core order-creation logic shared by the authenticated CRM route and the
 * public order-intake endpoint. Performs the same atomic transaction:
 *   1. create or reuse a contractor (by NIP),
 *   2. create or reuse an object (+ object_history row when created),
 *   3. insert the order with a generated ZL-YYYY-XXXXX number.
 *
 * Returns a discriminated result so callers can translate it into their own
 * response shape without leaking transaction details.
 */
export async function createOrderFromInput(
  body: OrderInput,
  options: {
    source?: "internal" | "public";
    user?: ActivityUser;
    /**
     * Retest 2026-11-30 runda 2 (R10): dodatkowe zapisy W TEJ SAMEJ transakcji co zlecenie (formularz publiczny:
     * oznaczenie zgłoszenia, dowód zgody RODO, skrót znacznika). Wyjątek = ROLLBACK całości.
     */
    afterCreate?: (orderId: number, objectId: number | null) => void;
  } = {}
): Promise<CreateOrderResult> {
  let core: CreateOrderCoreResult;
  sqlite.exec("BEGIN TRANSACTION");
  try {
    core = createOrderInTransactionSync(body, options);
    if (!core.ok) {
      sqlite.exec("ROLLBACK");
      return core;
    }
    options.afterCreate?.(core.orderId, core.objectId ?? null);
    sqlite.exec("COMMIT");
  } catch (error) {
    // Rollback on any error
    sqlite.exec("ROLLBACK");
    throw error;
  }

  // Fetch the created order using Drizzle for consistency (outside transaction)
  const order = await fetchOrder(core.orderId);

  return {
    ok: true,
    order,
    orderNumber: order.orderNumber,
    createdContractor: core.createdContractor,
    createdObject: core.createdObject,
    warnings: core.warnings,
  };
}
