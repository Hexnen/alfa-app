// Klucze usług obiektu mają jedno źródło prawdy — słownik etykiet w utils.
// (utils nic z api nie importuje, więc zależność jest jednokierunkowa.)
import type { ObjectServiceKey } from "./utils";
import type { InstallationType, LeadKind, ServiceKey } from "./serviceRegistry";
// Prefill formularza zlecenia z szansy zwraca DOKŁADNIE stan tego formularza —
// import wyłącznie typu (kasowany przy budowie), więc cyklu w runtime nie ma.
import type { OrderIntakeFormState } from "./orderIntakeSteps";
// Metadane zdjęcia (EXIF) — typy i odczyt siedzą w `photo-meta.ts`, bo
// korzysta z nich i panel technika, i kalendarz biura. Import TYLKO typów.
import type { AttachmentMeta, PhotoMetaInput } from "./photo-meta";

export type { AttachmentMeta, PhotoMetaInput };

const API_BASE = "/api";

/**
 * Identyfikator TEJ KARTY przeglądarki. Losowany raz na załadowanie modułu i trzymany
 * WYŁĄCZNIE w pamięci — świadomie NIE w localStorage, bo tam byłby wspólny dla wszystkich
 * kart tej samej przeglądarki, a chodzi dokładnie o ich rozróżnienie.
 *
 * Backend odsyła go w sygnale SSE jako `actorClientId` (nagłówek `X-Alfa-Client`), dzięki
 * czemu kalendarz „na żywo" pomija sygnał tylko w karcie, która sama zapisała — drugie okno
 * i telefon tej samej osoby odświeżają się normalnie. Filtrowanie po id UŻYTKOWNIKA byłoby
 * tu błędem: gasiłoby odświeżanie właśnie w tych kartach.
 */
export const CLIENT_ID: string =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `c${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

const CLIENT_ID_HEADER = "X-Alfa-Client";

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

interface PaginatedResponse<T> {
  success: boolean;
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * H17 (bughunt 2026-11): zerwane połączenie dawało w UI surowe angielskie „Failed to
 * fetch” (TypeError z `fetch`). Zamieniamy je na polski komunikat; przerwanie przez
 * `AbortController` (AbortError) przechodzi bez zmian — wołający je rozpoznają.
 */
async function fetchOrOffline(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err) {
    if (err instanceof TypeError) {
      throw Object.assign(new Error("Brak połączenia z serwerem — sprawdź internet i spróbuj ponownie."), {
        status: 0,
        code: "NETWORK",
      });
    }
    throw err;
  }
}

/*
 * K2 + kontrakt ekipy L (bughunt 2026-11-K): JEDNO miejsce, które zamienia błąd API na czytelny polski
 * komunikat. Zasada: konkretny polski komunikat z serwera wygrywa (mówi, co się stało z TYM rekordem);
 * tabela kodów działa, gdy serwer nie dał komunikatu albo dał go po angielsku (stare ścieżki zlecenia),
 * a znane angielskie zdania mają polskie odpowiedniki. Nieznane angielskie zdanie nie trafia do UI —
 * dostaje ogólny polski komunikat z kodem/statusem (oryginał zostaje w `rawMessage` błędu).
 */
export const API_ERROR_TEXT: Record<string, string> = {
  ORDER_PAYER_NOT_OWNER:
    "Płatnik zlecenia musi być właścicielem obiektu — zmień płatnika i obiekt razem albo wybierz obiekt tego płatnika.",
  LEAD_CLOSED: "Szansa jest już zamknięta (wygrana albo przegrana) — tej akcji nie wykonuje się na zamkniętej szansie.",
  CONTRACTOR_NIP_EXISTS:
    "Kontrahent z tym NIP-em jest już w kartotece — wybierz go przyciskiem „Użyj tego” przy polu NIP.",
  ORDER_CANCELLED: "Zlecenie jest anulowane — jego zmian nie wprowadza się do kartoteki.",
  VERSION_CONFLICT: "Ktoś inny zmienił ten rekord w międzyczasie — odśwież i wprowadź zmianę ponownie.",
  REQUEST_CANCELLED: "Prośba o projekt jest już zamknięta.",
  REQUEST_DONE: "Prośba o projekt jest już zrealizowana.",
  REQUEST_HAS_PROJECT: "Do tej prośby jest już podpięty projekt — otwórz go albo oznacz jako gotowy.",
  REQUEST_NO_PROJECT: "Najpierw załóż albo podepnij projekt — dopiero wtedy można go oznaczyć jako gotowy.",
  PROJECT_EMPTY: "Projekt jest pusty (bez kamer i elementów) — dorysuj go albo potwierdź, że ma zostać przekazany pusty.",
  NETWORK: "Brak połączenia z serwerem — sprawdź internet i spróbuj ponownie.",
  // Oferty (bugfixy po 1.26.2) — zapas, gdy serwer nie poda zdania (backend daje
  // konkretny polski komunikat z numerem oferty i ten wygrywa, patrz `apiErrorMessage`).
  OFFER_FAMILY_ACCEPTED:
    "W tej rodzinie wersji jest już zaakceptowana oferta i zlecenie — drugiej wersji nie da się zaakceptować. Otwórz zaakceptowaną wersję.",
  OFFER_FAMILY_HAS_DRAFT:
    "W tej rodzinie jest już szkic nowej wersji — popraw go zamiast tworzyć kolejną wersję.",
  OFFER_QTY_NOT_INTEGER:
    "Towar w sztukach/kompletach musi mieć całą ilość — popraw ilość przy zaznaczonej pozycji.",
  OFFER_SEND_INCOMPLETE:
    "Oferty nie da się wysłać — uzupełnij klienta i ceny pozycji (kwota nie może wynosić 0 zł).",
  LEAD_IN_TRASH:
    "Szansa tej oferty jest w koszu — przywróć ją na karcie szansy, żeby zmieniać, wysyłać albo akceptować ofertę.",
  OFFER_SUPERSEDED:
    "Ta wersja oferty została zastąpiona nowszą wysłaną wersją — otwórz i udostępnij najnowszą wersję.",
};

const API_ERROR_ENGLISH: [RegExp, string][] = [
  [/^Contractor with this NIP already exists/i, API_ERROR_TEXT.CONTRACTOR_NIP_EXISTS],
  [/^Either select an existing contractor or create a new one/i, "Wybierz kontrahenta z kartoteki albo zaznacz założenie nowego."],
  [/^Either select an existing object or create a new one/i, "Wybierz obiekt z kartoteki albo zaznacz założenie nowego."],
  [/^Installation type is required/i, "Przy zakładaniu obiektu podaj typ instalacji (nowa albo przejęcie)."],
  [/^Contractor ID is required/i, "Wybierz kontrahenta (płatnika) z kartoteki."],
  [/^Selected contractor not found/i, "Wybrany kontrahent nie istnieje (mógł zostać usunięty) — wybierz go ponownie."],
  [/^Object ID is required/i, "Wybierz obiekt z kartoteki."],
  [/^Selected object not found/i, "Wybrany obiekt nie istnieje (mógł zostać usunięty) — wybierz go ponownie."],
  [/^Order not found/i, "Zlecenie nie istnieje (mogło zostać usunięte) — odśwież listę."],
  [/^Failed to create order/i, "Nie udało się utworzyć zlecenia — spróbuj ponownie za chwilę."],
  [/^Missing expectedUpdatedAt/i, "Brak znacznika wersji zlecenia — odśwież zlecenie i spróbuj ponownie."],
  [/^Order was modified by someone else/i, "Zlecenie zostało w międzyczasie zmienione przez kogoś innego — odśwież i wprowadź zmianę ponownie."],
  [/^Could not generate a unique order number/i, "Nie udało się nadać numeru zlecenia — spróbuj ponownie."],
  [/^Failed to fetch/i, API_ERROR_TEXT.NETWORK],
];

/** Zdanie po angielsku: same znaki ASCII i typowe angielskie słowa (polskie komunikaty ich nie mają). */
function looksEnglish(msg: string): boolean {
  return (
    /^[\x20-\x7E]+$/.test(msg) &&
    /\b(the|is|are|was|not|with|already|required|failed|invalid|found|please|must|cannot|could|either|selected|missing|error|unauthorized|forbidden|internal|server)\b/i.test(msg)
  );
}

/** Polski komunikat błędu API (patrz komentarz przy `API_ERROR_TEXT`). */
export function apiErrorMessage(message: string | null | undefined, code?: string | null, status?: number | null): string {
  const m = (message ?? "").trim();
  if (m) {
    for (const [re, pl] of API_ERROR_ENGLISH) if (re.test(m)) return pl;
    if (!looksEnglish(m)) return m;
  }
  if (code && API_ERROR_TEXT[code]) return API_ERROR_TEXT[code];
  const tag = code ? ` (kod ${code})` : status ? ` (HTTP ${status})` : "";
  return m ? `Operacja nie powiodła się${tag} — spróbuj ponownie, a jeśli błąd wraca, zgłoś go.` : `Błąd serwera${tag} — spróbuj ponownie.`;
}

/** Komunikat do pokazania z dowolnego błędu (`request` już tłumaczy; tu też zwykłe `Error`). */
export function apiErrorText(err: unknown, fallback = "Coś poszło nie tak — spróbuj ponownie."): string {
  if (!(err instanceof Error)) return fallback;
  return apiErrorMessage(err.message, apiErrorCode(err), apiErrorStatus(err)) || fallback;
}

async function request<T>(
  endpoint: string,
  options?: RequestInit
): Promise<T> {
  const response = await fetchOrOffline(`${API_BASE}${endpoint}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      [CLIENT_ID_HEADER]: CLIENT_ID,
      ...options?.headers,
    },
  });

  // Bezpieczny parse — błąd (np. 401 "Wymagane logowanie") ma dać czytelny
  // Error zamiast wykładać aplikację na nie-JSON-owej odpowiedzi.
  const data = await response.json().catch(() => ({}));

  if (!response.ok || !data.success) {
    // `status` pozwala UI odróżnić „endpointu jeszcze nie ma" (404) albo brak
    // uprawnień (403) od zwykłego błędu walidacji — bez parsowania komunikatu.
    const code = typeof data.code === "string" ? (data.code as string) : undefined;
    throw Object.assign(new Error(apiErrorMessage(typeof data.error === "string" ? data.error : null, code, response.status)), {
      status: response.status,
      rawMessage: typeof data.error === "string" ? data.error : undefined,
      // Klucze pól z błędu walidacji (np. `POST /leads/:id/win` → `missing`) —
      // formularz podświetla konkretne pola zamiast sklejonego zdania.
      missing: Array.isArray(data.missing) ? (data.missing as string[]) : undefined,
      // Faza 2 (R2): bramki etapu i wygranej — `code` (STAGE_GATE, WIN_MISSING,
      // NO_CHANGES, WON_ONLY_BY_WIN, LOST_NEEDS_REASON, REOPEN_BLOCKED…),
      // etap docelowy i pełne pozycje braków (etykieta, gdzie uzupełnić, pole).
      code: typeof data.code === "string" ? (data.code as string) : undefined,
      targetStage: typeof data.targetStage === "string" ? (data.targetStage as string) : undefined,
      missingItems: Array.isArray(data.missingItems) ? (data.missingItems as unknown[]) : undefined,
      // Całe ciało błędu — dla odpowiedzi z dodatkowymi danymi (np. 409 SNAPSHOT_STALE
      // z `current`/`changes`/`stateToken`, 400 PROJECT_NOT_READY z `missingItems`).
      body: data as Record<string, unknown>,
    });
  }

  return data;
}

/** Całe ciało odpowiedzi błędu (np. 409 `SNAPSHOT_STALE` niesie `current`, `changes`, `stateToken`). */
export function apiErrorBody(err: unknown): Record<string, unknown> | null {
  const b = (err as { body?: unknown } | null)?.body;
  return b && typeof b === "object" ? (b as Record<string, unknown>) : null;
}

/** Kod błędu z ciała odpowiedzi (`code`, np. `STAGE_GATE`), jeśli backend go podał. */
export function apiErrorCode(err: unknown): string | null {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === "string" ? c : null;
}

/** Pozycje braków (`missingItems`) z błędu bramki etapu albo wygranej. */
export function apiErrorMissingItems(err: unknown): ReadinessItem[] {
  const m = (err as { missingItems?: unknown } | null)?.missingItems;
  return Array.isArray(m) ? (m as ReadinessItem[]) : [];
}

/** Etap docelowy z błędu `STAGE_GATE`. */
export function apiErrorTargetStage(err: unknown): LeadStage | null {
  const s = (err as { targetStage?: unknown } | null)?.targetStage;
  return typeof s === "string" ? (s as LeadStage) : null;
}

/** Klucze brakujących pól z błędu API (`missing` w ciele 400), jeśli backend je podał. */
export function apiErrorMissing(err: unknown): string[] {
  const m = (err as { missing?: unknown } | null)?.missing;
  return Array.isArray(m) ? (m as string[]) : [];
}

/** Status HTTP z błędu `request` (404 = brak trasy/wiersza, 409 = konflikt). */
export function apiErrorStatus(err: unknown): number | null {
  const st = (err as { status?: unknown } | null)?.status;
  return typeof st === "number" ? st : null;
}

/**
 * Wariant `request` dla multipart/form-data — bez ręcznego Content-Type
 * (przeglądarka sama dopisuje boundary). Ten sam format błędu co `request`.
 */
async function requestMultipart<T>(
  endpoint: string,
  body: FormData,
  method = "POST",
  init?: Pick<RequestInit, "credentials" | "referrerPolicy" | "cache">
): Promise<T> {
  // Bez Content-Type (boundary dokłada przeglądarka), ale identyfikator karty musi być —
  // notatka z załącznikami też ma odświeżyć kalendarz w innych kartach.
  const response = await fetchOrOffline(`${API_BASE}${endpoint}`, {
    ...init,
    method,
    body,
    headers: { [CLIENT_ID_HEADER]: CLIENT_ID },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    const code = typeof data.code === "string" ? (data.code as string) : undefined;
    throw Object.assign(new Error(apiErrorMessage(data.error || data.message || null, code, response.status)), {
      status: response.status,
      code,
    });
  }
  return data;
}

// Stats
export async function getStats() {
  return request<ApiResponse<{
    contractors: number;
    objects: number;
    contracts: number;
    objectsByStatus: { pending: number; inProgress: number; active: number };
    objectsByDepartment: { sales: number; technical: number; accounting: number };
    monthlyRevenue: number;
  }>>("/stats");
}

// Contractors
/** Klucze sortowania listy kontrahentów — te same, co SORT_COLUMNS w src/routes/contractors.ts. */
export type ContractorSortKey =
  | "name"
  | "city"
  | "salesperson"
  | "objects"
  | "value"
  | "cost"
  | "profit"
  | "created";

export async function getContractors(params?: {
  search?: string;
  /** Zakładka: "1" = aktualni, "0" = archiwalni, brak = wszyscy. */
  active?: "1" | "0";
  /** Id handlowca albo "none" = kontrahenci bez opiekuna. */
  salespersonId?: number | "none";
  /** Id spółki albo "none" = kontrahenci bez spółki. */
  companyId?: number | "none";
  /** Widełki SUMY abonamentów portfela (kontrahent bez żadnej kwoty nigdy w nie nie wpada). */
  minValue?: number;
  maxValue?: number;
  /** "1" = tylko z abonamentem, "0" = tylko bez. */
  hasValue?: "1" | "0";
  /** "1" = ma choć jeden obiekt z uzupełnionym kosztem, "0" = nie ma żadnego. */
  hasCost?: "1" | "0";
  sort?: ContractorSortKey;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}) {
  const searchParams = new URLSearchParams();
  if (params?.search) searchParams.set("search", params.search);
  if (params?.active) searchParams.set("active", params.active);
  if (params?.salespersonId !== undefined) searchParams.set("salespersonId", String(params.salespersonId));
  if (params?.companyId !== undefined) searchParams.set("companyId", String(params.companyId));
  if (params?.minValue !== undefined) searchParams.set("minValue", String(params.minValue));
  if (params?.maxValue !== undefined) searchParams.set("maxValue", String(params.maxValue));
  if (params?.hasValue) searchParams.set("hasValue", params.hasValue);
  if (params?.hasCost) searchParams.set("hasCost", params.hasCost);
  if (params?.sort) searchParams.set("sort", params.sort);
  if (params?.dir) searchParams.set("dir", params.dir);
  if (params?.page) searchParams.set("page", String(params.page));
  if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

  const query = searchParams.toString();
  return request<ContractorsResponse>(`/contractors${query ? `?${query}` : ""}`);
}

/** Pozycja listy wyboru kontrahenta — tyle, ile potrzebuje select (GET /contractors/catalog). */
export interface ContractorCatalogEntry {
  id: number;
  name: string;
  nip: string;
  active: boolean;
}

/**
 * Komplet kontrahentów do list rozwijanych — bez paginacji i bez agregatów.
 * Listy filtrów muszą pokazywać całą kartotekę, a nie pierwszą stronę.
 */
export async function getContractorCatalog() {
  return request<ApiResponse<ContractorCatalogEntry[]>>("/contractors/catalog");
}

export async function getContractor(id: number) {
  return request<ApiResponse<Contractor>>(`/contractors/${id}`);
}

export async function createContractor(data: ContractorInput) {
  return request<ApiResponse<Contractor>>("/contractors", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateContractor(id: number, data: Partial<ContractorInput>) {
  return request<ApiResponse<Contractor>>(`/contractors/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteContractor(id: number) {
  return request<ApiResponse<null>>(`/contractors/${id}`, {
    method: "DELETE",
  });
}

// Objects
/** Klucze sortowania listy obiektów — te same, co CASE-y w src/routes/objects.ts. */
export type ObjectSortKey =
  | "name"
  | "contractor"
  | "city"
  | "status"
  | "department"
  | "salesperson"
  | "company"
  | "value"
  | "cost"
  | "profit"
  /** Przewidywane zakończenie obiektu; puste daty na końcu w OBU kierunkach. */
  | "expectedEnd"
  /** ID obiektu w Safestarze (CMA); obiekty bez ID na końcu w OBU kierunkach. */
  | "cmaId"
  | "created";

/**
 * USŁUGI OBIEKTU JAKO OKRESY — lustro `src/types/index.ts`.
 *
 * Te same klucze co `objectServiceLabels` w ./utils (`ObjectServiceKey`), bo jeden
 * słownik obsługuje etykiety, filtr listy i wykresy analityki.
 */
export type ObjectServiceKind = ServiceKey;

/**
 * Jeden okres świadczenia usługi. Ta sama usługa może wystąpić wiele razy (kamery
 * 2020–2022 i znów od 2024), dlatego osobne wiersze zamiast flag — historia ma
 * zostać widoczna po zakończeniu usługi.
 *
 * Okres ZAKOŃCZONY (`endDate` w przeszłości) nie liczy się do flag `hasX`, filtra
 * `?service=` ani analityki, ale nadal wraca z API (kartoteka pokazuje go szarym).
 */
export interface ObjectService {
  id: number;
  objectId: number;
  service: ObjectServiceKind;
  /** YYYY-MM-DD, wymagana. Start w przyszłości = „zaplanowana” (nadal aktywna). */
  startDate: string;
  /** YYYY-MM-DD albo null = usługa trwa bezterminowo. */
  endDate: string | null;
  /**
   * `true` = daty startu NIE ZNAMY: wstawił ją backfill migracji 0084 z daty
   * założenia kartoteki (albo import z dnia uruchomienia). Usługa jest aktywna
   * jak każda inna, ale nie liczy się jako „rozpoczęcie” w serii czasowej —
   * przy dacie należy napisać „data szacowana”. Wpisanie daty w formularzu gasi
   * flagę (decyduje o tym backend, po zmianie samej `startDate`).
   *
   * Opcjonalne, bo starsze odpowiedzi API tego pola nie mają.
   */
  startEstimated?: boolean;
  /** Tylko kamery. null = „usługa jest, ale kamer nikt nie policzył” — to NIE zero. */
  cameraCount: number | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Okres w body zapisu. Brak `id` = nowy wiersz; obecność `services` w body to PEŁNA
 * PODMIANA listy (wiersze spoza niej backend kasuje) — inaczej usunięcie okresu
 * w formularzu nie miałoby jak dojechać na serwer.
 */
export interface ObjectServiceInput {
  id?: number;
  service: ObjectServiceKind;
  /** YYYY-MM-DD, wymagana. */
  startDate: string;
  endDate?: string | null;
  /**
   * Odsyłany do backendu TAKI, JAKI PRZYSZEDŁ — edycja liczby kamer czy uwag
   * nie może udawać, że nagle znamy datę startu. Flagę gasi backend, gdy sama
   * `startDate` różni się od zapisanej.
   */
  startEstimated?: boolean;
  /** Tylko kamery; null = nie policzono (≠ 0). */
  cameraCount?: number | null;
  notes?: string | null;
}

/** Lista obiektów + podsumowanie CAŁEGO wyniku filtrowania (nie tylko strony). */
export interface ObjectsResponse extends PaginatedResponse<ObjectWithContractor> {
  sort: ObjectSortKey;
  dir: "asc" | "desc";
  scope: "current" | "archived" | "all";
  /** Liczniki zakładek przy bieżących filtrach. */
  currentCount: number;
  archivedCount: number;
  /** Suma przychodów miesięcznych obiektów spełniających filtry (oba abonamenty + dzierżawa). */
  totalMonthlyValue: number;
  /** Rozbicie tej sumy na linie — starszy backend ich nie odsyła (stąd `?`). */
  totalMonthlyZdw?: number;
  totalMonthlyOfi?: number;
  /** Faza 2 — abonament GI (backend jeszcze nie odsyła; suma i tak jest w `totalMonthlyValue`). */
  totalMonthlyGi?: number;
  totalMonthlyRental?: number;
  /** Ile z nich ma niezerowy abonament. */
  withMonthlyValue: number;
  /** Suma kosztów miesięcznych (puste liczone jak 0 — patrz withMonthlyCost). */
  totalMonthlyCost: number;
  /** Ile obiektów ma UZUPEŁNIONY koszt. Puste ≠ 0 zł, więc bez tej liczby marża kłamie. */
  withMonthlyCost: number;
  /** Suma jednorazowych kosztów instalacji. */
  totalSetupCost: number;
  /**
   * Obiekty „kończące się” w horyzoncie filtra `endingIn` (domyślnie 90 dni):
   * przewidywane zakończenie w horyzoncie ALBO wszystkie aktywne okresy usług
   * z końcem w horyzoncie. Starszy backend ich nie odsyła (stąd `?`).
   */
  endingSoonCount?: number;
  /** Przychód miesięczny zagrożony wygaśnięciem — suma po obiektach z licznika wyżej. */
  endingSoonRevenue?: number;
}

/**
 * Pozycja wąskiego słownika obiektów (`GET /objects/catalog`) — bez kwot i kosztów.
 * `contractor` ma ten sam kształt co w `ObjectWithContractor`, więc pickery czytają
 * `o.contractor?.name` niezależnie od źródła. Otwarty dla kalendarzy, umów, zleceń,
 * realizacji i kontrahentów (docs/AUDYT-UPRAWNIEN-A.md).
 */
export interface ObjectCatalogItem {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
  status: string;
  contractorId: number;
  contractor: { id: number; name: string } | null;
}

export async function getObjectCatalog(params: { contractorId?: number } = {}) {
  const q = params.contractorId != null ? `?contractorId=${params.contractorId}` : "";
  return request<ApiResponse<ObjectCatalogItem[]>>(`/objects/catalog${q}`);
}

export async function getObjects(params?: {
  search?: string;
  status?: string;
  department?: string;
  /**
   * Filtr po USŁUDZE: obiekty MAJĄCE daną usługę. Podział nie jest rozłączny —
   * obiekt z kamerami i SSWiN-em wpada do obu filtrów.
   */
  service?: ObjectServiceKey;
  contractorId?: number;
  /** Widełki wartości miesięcznej (obiekt bez kwoty nigdy w nie nie wpada). */
  minValue?: number;
  maxValue?: number;
  /** "1" = tylko z abonamentem, "0" = tylko bez. */
  hasValue?: "1" | "0";
  /** Widełki kosztu miesięcznego (obiekt bez kosztu nigdy w nie nie wpada). */
  minCost?: number;
  maxCost?: number;
  /** "1" = tylko z uzupełnionym kosztem, "0" = tylko nieuzupełnione. */
  hasCost?: "1" | "0";
  /**
   * Tylko obiekty kończące się w najbliższych N dniach (przewidywane zakończenie
   * albo wszystkie aktywne okresy usług z końcem w horyzoncie). Wejście z kafelka
   * „Kończące się ≤ 90 dni” w analityce.
   */
  endingIn?: number;
  /** Zakładka: bieżące (wszystko poza „nieaktywny”) albo archiwalne. */
  scope?: "current" | "archived";
  /** Id handlowca albo "none" = obiekty bez opiekuna. */
  salespersonId?: number | "none";
  /** Id spółki albo "none" = obiekty bez przypisanej spółki. */
  companyId?: number | "none";
  /** Dokładne ID obiektu w CMA; "none" = bez ID, "any" = z ID. */
  cmaId?: number | "none" | "any";
  sort?: ObjectSortKey;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}) {
  const searchParams = new URLSearchParams();
  if (params?.search) searchParams.set("search", params.search);
  if (params?.status) searchParams.set("status", params.status);
  if (params?.department) searchParams.set("department", params.department);
  if (params?.service) searchParams.set("service", params.service);
  if (params?.contractorId) searchParams.set("contractorId", String(params.contractorId));
  if (params?.minValue !== undefined) searchParams.set("minValue", String(params.minValue));
  if (params?.maxValue !== undefined) searchParams.set("maxValue", String(params.maxValue));
  if (params?.hasValue) searchParams.set("hasValue", params.hasValue);
  if (params?.minCost !== undefined) searchParams.set("minCost", String(params.minCost));
  if (params?.maxCost !== undefined) searchParams.set("maxCost", String(params.maxCost));
  if (params?.hasCost) searchParams.set("hasCost", params.hasCost);
  if (params?.endingIn !== undefined) searchParams.set("endingIn", String(params.endingIn));
  if (params?.scope) searchParams.set("scope", params.scope);
  if (params?.salespersonId !== undefined) searchParams.set("salespersonId", String(params.salespersonId));
  if (params?.companyId !== undefined) searchParams.set("companyId", String(params.companyId));
  if (params?.cmaId !== undefined) searchParams.set("cmaId", String(params.cmaId));
  if (params?.sort) searchParams.set("sort", params.sort);
  if (params?.dir) searchParams.set("dir", params.dir);
  if (params?.page) searchParams.set("page", String(params.page));
  if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

  const query = searchParams.toString();
  return request<ObjectsResponse>(`/objects${query ? `?${query}` : ""}`);
}

export async function getObject(id: number) {
  return request<ApiResponse<ObjectWithDetails>>(`/objects/${id}`);
}

export async function createObject(data: ObjectInput) {
  return request<ApiResponse<ObjectRecord>>("/objects", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateObject(id: number, data: Partial<ObjectInput>) {
  return request<ApiResponse<ObjectRecord>>(`/objects/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function transitionObject(id: number, data: WorkflowTransition) {
  return request<ApiResponse<ObjectRecord>>(`/objects/${id}/transition`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function deleteObject(id: number) {
  return request<ApiResponse<null>>(`/objects/${id}`, {
    method: "DELETE",
  });
}

// --- Notatki kartoteki obiektu (`object_notes`) ---------------------------

/**
 * Skąd wzięła się notatka obiektu. `null` = wpisana wprost w kartotece;
 * uzupełnione = kopia notatki wydarzenia kalendarza („Zapisz też w obiekcie”).
 * Kopia jest niezależna — późniejsza edycja notatki w kalendarzu jej nie zmienia.
 */
export interface ObjectNoteSource {
  eventId: number;
  /** Notatka źródłowa; `null`, gdy w kalendarzu została już usunięta. */
  noteId: number | null;
  eventTitle: string;
  eventType: CalendarEventType;
  eventStartAt: string;
  /** Dział wydarzenia — decyduje, do którego kalendarza prowadzi link. */
  eventDepartment: CalendarDepartment;
}

/** Notatka w kartotece obiektu — autor, treść, ewentualne źródło w kalendarzu. */
export interface ObjectNote {
  id: number;
  objectId: number;
  userId: number | null;
  /** Snapshot nazwy autora z chwili zapisu (jak w notatkach kalendarza). */
  userLabel: string | null;
  text: string;
  createdAt: string;
  updatedAt: string;
  source: ObjectNoteSource | null;
  /**
   * Zdjęcia i pliki notatki (migracja 0129) — kształt jak `CalendarNoteAttachment`
   * + `downloadUrl`. BRAK POLA = starszy backend (traktuj jak pustą listę).
   */
  attachments?: ObjectNoteAttachment[];
}

/** Załącznik notatki obiektu: `/api/objects/notes/attachments/:id` (`?download=1` = pobranie). */
export interface ObjectNoteAttachment {
  id: number;
  fileName: string;
  mime: string;
  size: number;
  kind: "image" | "file";
  width: number | null;
  height: number | null;
  url: string;
  downloadUrl: string;
  meta?: AttachmentMeta | null;
}

/** Multipart notatki z plikami — te same pola co w kalendarzu (`text`, `files`, `photoMeta`). */
function noteFilesForm(text: string, files: File[], photoMeta?: (PhotoMetaInput | null)[]): FormData {
  const fd = new FormData();
  fd.append("text", text);
  for (const f of files) fd.append("files", f, f.name);
  if (photoMeta?.some((m) => m != null)) fd.append("photoMeta", JSON.stringify(photoMeta));
  return fd;
}

/**
 * Notatki kartoteki obiektu. Uprawnienie: klucz `objects` (view do odczytu,
 * edit do zapisu); edycja i usunięcie dodatkowo tylko dla autora albo admina.
 */
export const objectsApi = {
  /** Żywe notatki obiektu, najnowsze pierwsze. */
  async notes(objectId: number) {
    return request<ApiResponse<ObjectNote[]>>(`/objects/${objectId}/notes`);
  },

  async addNote(objectId: number, text: string) {
    return request<ApiResponse<ObjectNote>>(`/objects/${objectId}/notes`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  },

  /** Autor albo admin. */
  async updateNote(noteId: number, text: string) {
    return request<ApiResponse<ObjectNote>>(`/objects/notes/${noteId}`, {
      method: "PUT",
      body: JSON.stringify({ text }),
    });
  },

  /** Soft delete; autor albo admin. */
  async deleteNote(noteId: number) {
    return request<ApiResponse<null>>(`/objects/notes/${noteId}`, { method: "DELETE" });
  },

  /** Notatka ze zdjęciami/plikami (multipart). Treść może być pusta, gdy są pliki. */
  async addNoteWithFiles(objectId: number, text: string, files: File[], opts?: { photoMeta?: (PhotoMetaInput | null)[] }) {
    return requestMultipart<ApiResponse<ObjectNote>>(`/objects/${objectId}/notes`, noteFilesForm(text, files, opts?.photoMeta));
  },

  /** Dokłada pliki do istniejącej notatki (autor albo admin); zwraca pełną listę załączników. */
  async addNoteAttachments(noteId: number, files: File[], opts?: { photoMeta?: (PhotoMetaInput | null)[] }) {
    return requestMultipart<ApiResponse<ObjectNoteAttachment[]>>(
      `/objects/notes/${noteId}/attachments`,
      noteFilesForm("", files, opts?.photoMeta)
    );
  },

  /** Usuwa załącznik notatki obiektu (autor albo admin). */
  async deleteNoteAttachment(attachmentId: number) {
    return request<ApiResponse<{ id: number; noteId: number }>>(`/objects/notes/attachments/${attachmentId}`, {
      method: "DELETE",
    });
  },

  /**
   * Dane wrażliwe CMA (osoby upoważnione, hasła, SIM, Dane dodatkowe 3–5).
   * Bez klucza `cma/dane-wrazliwe` backend odsyła „••••” (`masked: true`).
   * `data: null` = obiekt nie ma takich danych.
   */
  async cmaSecure(objectId: number) {
    return request<ApiResponse<CmaSecureView | null> & { masked?: boolean }>(`/objects/${objectId}/cma-secure`);
  },

  /** Zapis (klucz `cma/dane-wrazliwe: edit`); pola nieobecne = bez zmian. */
  async updateCmaSecure(objectId: number, data: CmaSecureInput) {
    return request<ApiResponse<CmaSecureView | null>>(`/objects/${objectId}/cma-secure`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },
};

/** Osoba upoważniona z CMA — lustro `CmaAuthorizedPerson` z src/lib/object-cma-data.ts. */
export interface CmaAuthorizedPerson {
  order: number;
  person: string | null;
  phone: string | null;
  password: string | null;
  duressPassword: string | null;
}

export interface CmaSecureView {
  masked: boolean;
  authorizedPersons: CmaAuthorizedPerson[];
  devicesWithSim: string | null;
  extraData3: string | null;
  extraData4: string | null;
  extraData5: string | null;
  updatedAt: string | null;
}

export interface CmaSecureInput {
  authorizedPersons?: Omit<CmaAuthorizedPerson, "order">[];
  devicesWithSim?: string | null;
  extraData3?: string | null;
  extraData4?: string | null;
  extraData5?: string | null;
}

/**
 * JAWNE pola z eksportu CMA (Safestar) na obiekcie — kolumny `objects.cma_*`
 * (docs/OBIEKT-DANE-CMA.md). Opcjonalne, bo starszy backend ich nie zwraca.
 */
export interface ObjectCmaFields {
  /** „ID obiektu” w Safestarze; zmiana wymaga `cma/obiekty: edit`. */
  cmaExternalId?: number | null;
  cmaAccount?: string | null;
  cmaName?: string | null;
  cmaCategory?: string | null;
  cmaIdentifier1?: string | null;
  cmaIdentifier2?: string | null;
  cmaIdentifier3?: string | null;
  cmaAddress?: string | null;
  cmaPostalCode?: string | null;
  cmaDevices?: string | null;
  cmaInterventions?: string | null;
  cmaGroups?: string | null;
  cmaMonitoringStart?: string | null;
  cmaMonitoringEnd?: string | null;
  cmaAddedAt?: string | null;
  cmaExtraData1?: string | null;
  cmaExtraData2?: string | null;
  cmaExternalRef?: string | null;
  cmaCardEkzm?: string | null;
  cmaCardEkt?: string | null;
  cmaLocationDescription?: string | null;
  cmaObjectDescription?: string | null;
  cmaRegistrationNumber?: string | null;
  cmaVin?: string | null;
  cmaWeapon?: string | null;
  /** Ostatni import CMA (ISO); null = obiekt nigdy nie był synchronizowany. */
  cmaSyncedAt?: string | null;
}

// Contracts
/** Klucze sortowania listy umów — te same, co SORT_COLUMNS w src/routes/contracts.ts. */
export type ContractSortKey =
  | "number"
  | "object"
  | "contractor"
  | "start"
  | "end"
  | "value"
  | "status"
  | "created";

/** Lista umów + podsumowanie CAŁEGO wyniku filtrowania (nie tylko strony). */
export interface ContractsResponse extends PaginatedResponse<ContractWithDetails> {
  sort: ContractSortKey;
  dir: "asc" | "desc";
  /** Suma wartości umów spełniających filtry (puste liczone jak 0 — patrz withValue). */
  totalValue: number;
  /** Ile z nich ma UZUPEŁNIONĄ wartość. Puste ≠ 0 zł, więc bez tej liczby suma kłamie. */
  withValue: number;
}

export async function getContracts(params?: {
  search?: string;
  status?: string;
  objectId?: number;
  /** Kontrahent umowy = kontrahent jej obiektu (umowa nie ma własnego pola). */
  contractorId?: number;
  /** Widełki wartości umowy (umowa bez kwoty nigdy w nie nie wpada). */
  minValue?: number;
  maxValue?: number;
  /** "1" = tylko z wpisaną wartością, "0" = tylko bez. */
  hasValue?: "1" | "0";
  /**
   * Zakres obowiązywania: umowy, których okres ZACHODZI na przedział `activeFrom`–`activeTo`
   * („YYYY-MM-DD"). Umowa bez daty końca trwa do odwołania, więc zawsze łapie koniec zakresu.
   */
  activeFrom?: string;
  activeTo?: string;
  sort?: ContractSortKey;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}) {
  const searchParams = new URLSearchParams();
  if (params?.search) searchParams.set("search", params.search);
  if (params?.status) searchParams.set("status", params.status);
  if (params?.objectId) searchParams.set("objectId", String(params.objectId));
  if (params?.contractorId) searchParams.set("contractorId", String(params.contractorId));
  if (params?.minValue !== undefined) searchParams.set("minValue", String(params.minValue));
  if (params?.maxValue !== undefined) searchParams.set("maxValue", String(params.maxValue));
  if (params?.hasValue) searchParams.set("hasValue", params.hasValue);
  if (params?.activeFrom) searchParams.set("activeFrom", params.activeFrom);
  if (params?.activeTo) searchParams.set("activeTo", params.activeTo);
  if (params?.sort) searchParams.set("sort", params.sort);
  if (params?.dir) searchParams.set("dir", params.dir);
  if (params?.page) searchParams.set("page", String(params.page));
  if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

  const query = searchParams.toString();
  return request<ContractsResponse>(`/contracts${query ? `?${query}` : ""}`);
}

export async function getContract(id: number) {
  return request<ApiResponse<ContractWithDetails>>(`/contracts/${id}`);
}

export async function createContract(data: ContractInput) {
  return request<ApiResponse<Contract>>("/contracts", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateContract(id: number, data: Partial<ContractInput>) {
  return request<ApiResponse<Contract>>(`/contracts/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteContract(id: number) {
  return request<ApiResponse<null>>(`/contracts/${id}`, {
    method: "DELETE",
  });
}

/**
 * Własny dokument wpisu w rejestrze (PDF): skan podpisanej umowy albo umowa,
 * która nigdy nie przeszła przez generator. Jeden plik na umowę — wgranie
 * kolejnego podmienia poprzedni.
 */
export async function uploadContractDocument(id: number, file: File) {
  const fd = new FormData();
  fd.append("file", file, file.name);
  return requestMultipart<ApiResponse<Contract & ContractFileUrls>>(`/contracts/${id}/document`, fd);
}

export async function deleteContractDocument(id: number) {
  return request<ApiResponse<{ id: number }>>(`/contracts/${id}/document`, { method: "DELETE" });
}

/**
 * Adres dokumentu umowy. Pobieranie idzie zwykłym `<a href>` — sesja siedzi
 * w ciasteczku, więc przeglądarka poradzi sobie sama (tak samo jak przy DOCX-ie
 * draftu).
 */
export function contractDocumentUrl(id: number, inline = false): string {
  return `${API_BASE}/contracts/${id}/document${inline ? "?inline=1" : ""}`;
}

// History
export async function getObjectHistory(objectId: number, params?: {
  page?: number;
  pageSize?: number;
}) {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set("page", String(params.page));
  if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

  const query = searchParams.toString();
  return request<PaginatedResponse<ObjectHistoryRecord>>(
    `/history/object/${objectId}${query ? `?${query}` : ""}`
  );
}

export async function getRecentHistory(limit?: number) {
  const query = limit ? `?limit=${limit}` : "";
  return request<ApiResponse<HistoryWithDetails[]>>(`/history/recent${query}`);
}

// Types
export interface Contractor {
  id: number;
  name: string;
  nip: string;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  phone: string | null;
  email: string | null;
  contactPerson: string | null;
  notes: string | null;
  // Dane z wykazu VAT MF (wyszukiwarka firm po NIP).
  regon?: string | null;
  krs?: string | null;
  vatStatus?: string | null;
  vatCheckedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Kontrahent bieżący (true) albo archiwalny (false). */
  active: boolean;
  /** Opiekun handlowy (null = nieprzypisany). */
  salespersonId?: number | null;
  salesperson?: SalespersonRef | null;
  // Podsumowanie obiektów kontrahenta (liczy je GET /contractors; brak = starsze API).
  objectsCount?: number;
  activeObjectsCount?: number;
  /** Suma wartości miesięcznych obiektów tego kontrahenta. */
  objectsMonthlyValue?: number;
  /** Suma kosztów miesięcznych jego obiektów (puste liczone jak 0). */
  objectsMonthlyCost?: number;
  /** Suma jednorazowych kosztów instalacji jego obiektów. */
  objectsSetupCost?: number;
}

/** Lista kontrahentów + podsumowanie całego wyniku filtrowania. */
export interface ContractorsResponse extends PaginatedResponse<Contractor> {
  sort: ContractorSortKey;
  dir: "asc" | "desc";
  totalObjects: number;
  totalMonthlyValue: number;
  totalMonthlyCost: number;
  totalSetupCost: number;
  /** Liczniki zakładek „Aktualni” / „Archiwalni” przy bieżącej szukajce. */
  activeCount: number;
  archivedCount: number;
}

export interface ContractorInput {
  name: string;
  nip: string;
  address?: string;
  city?: string;
  postalCode?: string;
  phone?: string;
  email?: string;
  contactPerson?: string;
  notes?: string;
  regon?: string;
  krs?: string;
  vatStatus?: string;
  vatCheckedAt?: string;
  active?: boolean;
  salespersonId?: number | null;
}

export interface ObjectRecord extends ObjectCmaFields {
  id: number;
  contractorId: number;
  name: string;
  address: string | null;
  city: string | null;
  /**
   * @deprecated Zastąpione rozdzielnymi usługami (`hasCameras` + `cameraCount`,
   * `hasSswin`, `hasVideoreception`, `hasOfi`). Backend jeszcze je zwraca, ale
   * front go NIE czyta — kolumna zniknie z bazy osobną migracją.
   */
  type: "monitoring" | "physical" | "alarm" | "mixed";
  /**
   * USŁUGI ŚWIADCZONE NA OBIEKCIE — niezależne, dowolny mix. Decydują o tym,
   * którym kluczem liczy się koszt osobowy: OFI z godzin pracowników obiektu,
   * reszta udziałem w koszcie centrum monitorowania.
   */
  hasCameras: boolean;
  /** null przy `hasCameras` = usługa jest, ale nikt nie policzył kamer — to NIE zero. */
  cameraCount: number | null;
  hasSswin: boolean;
  hasVideoreception: boolean;
  /** Faza 2 — wideoweryfikacja, kontrola dostępu, grupa interwencyjna (cache okresów). */
  hasVideoverification?: boolean;
  hasKd?: boolean;
  hasOfi: boolean;
  hasGi?: boolean;
  /** Rodzaj obiektu (słownik `OBJECT_KINDS`, wartość wolnotekstowa). */
  objectKind?: string | null;
  installationType: "new" | "takeover";
  status: "pending" | "in_progress" | "active" | "inactive";
  department: "sales" | "technical" | "accounting";
  /**
   * SUMA abonamentów (`monthlyZdw + monthlyOfi`) — pole WYLICZANE przez backend,
   * nie kolumna. null = nie uzupełniono ŻADNEJ z linii. Do zapisu używaj
   * rozbicia; ta wartość jest wyłącznie do wyświetlania.
   */
  monthlyValue: number | null;
  /** Abonament za zdalny dozór wizyjny (kamery / SSWiN / wideorecepcja). */
  monthlyZdw: number | null;
  /** Abonament za ochronę fizyczną. */
  monthlyOfi: number | null;
  /** Abonament grupy interwencyjnej — osobna linia (wliczona w `monthlyValue`). */
  monthlyGi?: number | null;
  /**
   * Dzierżawa sprzętu (zł netto/mies.) — trzecia część miesięcznego przychodu
   * obok obu abonamentów. Przychód obiektu to SUMA wszystkich trzech pozycji.
   * W Analityce dzierżawa liczy się do linii ZDV (to sprzęt monitoringu).
   */
  monthlyRental: number | null;
  /** Miesięczny koszt obsługi. null = NIEUZUPEŁNIONY, co nie znaczy 0 zł. */
  monthlyCost: number | null;
  /** Jednorazowy koszt instalacji / wdrożenia. */
  setupCost: number | null;
  notes: string | null;
  /**
   * Współrzędne obiektu (kalkulacja dystansu biuro → obiekt). Uzupełniane
   * leniwie geokoderem; brak pola = starszy backend, `null` = jeszcze nieznane.
   */
  latitude?: number | null;
  longitude?: number | null;
  /** Handlowiec przypisany wprost do obiektu (null = dziedziczy po kontrahencie). */
  salespersonId?: number | null;
  /** Spółka grupy obsługująca obiekt. */
  companyId?: number | null;
  /**
   * Przewidywane zakończenie obsługi CAŁEGO obiektu (YYYY-MM-DD). Plan biznesowy,
   * niezależny od końców pojedynczych okresów usług; null = bezterminowo.
   */
  expectedEndDate: string | null;
  /** Link do pinezki w Google Maps (tylko domeny Google). null = brak. */
  mapsUrl: string | null;
  /**
   * OKRESY USŁUG — źródło prawdy dla flag `hasX`/`cameraCount` wyżej. Zawiera też
   * okresy ZAKOŃCZONE (do historii w kartotece), więc do „co obiekt ma dziś”
   * filtruj po dacie albo czytaj flagi. `?`, bo starszy backend ich nie odsyła
   * (ta sama umowa co `totalMonthlyZdw?` w `ObjectsResponse`).
   */
  services?: ObjectService[];
  createdAt: string;
  updatedAt: string;
}

export interface ObjectWithContractor extends ObjectRecord {
  contractor: Contractor | null;
  /** Handlowiec obiektu, a gdy go nie ma — opiekun kontrahenta (`inherited: true`). */
  salesperson?: SalespersonRef | null;
  company?: CompanyRef | null;
}

export interface ObjectWithDetails extends ObjectWithContractor {
  contracts: Contract[];
  /** Czy obiekt ma dane wrażliwe CMA i co wolno z nimi zrobić — BEZ wartości. */
  cmaSecure?: { exists: boolean; personCount: number; canView: boolean; canEdit: boolean };
}

export interface ObjectInput extends Omit<ObjectCmaFields, "cmaSyncedAt"> {
  contractorId: number;
  name: string;
  address?: string;
  city?: string;
  /** Link do pinezki w Google Maps; null czyści wartość. Backend waliduje host. */
  mapsUrl?: string | null;
  /**
   * OKRESY USŁUG — źródło prawdy. Obecność pola w body to PEŁNA PODMIANA listy;
   * flagi `hasX`/`cameraCount` backend wtedy WYLICZA z okresów aktywnych (jak
   * `monthlyValue` z rozbicia abonamentu), a przysłane — ignoruje.
   */
  services?: ObjectServiceInput[];
  /**
   * Usługi obiektu; backend dolicza z nich sposób liczenia kosztu osobowego.
   * @deprecated Gdy w body jest `services`, flaga jest wyliczana z okresów
   * i to pole jest ignorowane.
   */
  hasCameras?: boolean;
  /**
   * null = „usługa jest, ale kamer nikt nie policzył” (a nie zero kamer).
   * @deprecated Jak `hasCameras` — przy `services` suma z aktywnych okresów kamer.
   */
  cameraCount?: number | null;
  /** @deprecated Jak `hasCameras` — wyliczane z `services`, gdy te są w body. */
  hasSswin?: boolean;
  /** @deprecated Jak `hasCameras` — wyliczane z `services`, gdy te są w body. */
  hasVideoreception?: boolean;
  /** @deprecated Jak `hasCameras` — wyliczane z `services`, gdy te są w body. */
  hasOfi?: boolean;
  hasVideoverification?: boolean;
  hasKd?: boolean;
  hasGi?: boolean;
  /** Rodzaj obiektu; null czyści. */
  objectKind?: string | null;
  /**
   * Przewidywane zakończenie obsługi całego obiektu (YYYY-MM-DD);
   * null / "" czyści wartość („bezterminowo”).
   */
  expectedEndDate?: string | null;
  installationType: "new" | "takeover";
  status?: "pending" | "in_progress" | "active" | "inactive";
  department?: "sales" | "technical" | "accounting";
  /**
   * @deprecated Wysyłaj `monthlyZdw` / `monthlyOfi`. Gdy przyjdzie samo, backend
   * rozdzieli je po usługach obiektu (src/lib/abonament-split.ts); gdy przyjdzie
   * razem z rozbiciem — jest ignorowane.
   */
  monthlyValue?: number | null;
  /**
   * Abonament za zdalny dozór wizyjny; null czyści wartość („bez abonamentu ZDW”).
   * Bez `| null` wyczyszczone pole w ogóle nie docierało do backendu: `undefined`
   * wypada z JSON-a, a PUT /objects/:id robi `.set({ ...body })` — użytkownik
   * kasował kwotę, zapisywał i wracała stara. Ta sama umowa co przy
   * `monthlyCost` i `setupCost` niżej.
   */
  monthlyZdw?: number | null;
  /** Abonament za ochronę fizyczną; null czyści wartość. */
  monthlyOfi?: number | null;
  /** Abonament grupy interwencyjnej (osobna linia); null czyści wartość. */
  monthlyGi?: number | null;
  /** Dzierżawa sprzętu (zł netto/mies.); null czyści wartość. */
  monthlyRental?: number | null;
  /** Koszt miesięczny; null czyści wartość („nieuzupełniony”). */
  monthlyCost?: number | null;
  /** Jednorazowy koszt instalacji; null czyści wartość. */
  setupCost?: number | null;
  notes?: string;
  /** Ignorowane przez starszy backend — bezpieczne do wysłania zawsze. */
  latitude?: number | null;
  longitude?: number | null;
  /** Handlowiec obiektu; null = dziedziczy opiekuna kontrahenta. */
  salespersonId?: number | null;
  /** Spółka grupy obsługująca obiekt. */
  companyId?: number | null;
}

export interface WorkflowTransition {
  newStatus: "pending" | "in_progress" | "active" | "inactive";
  newDepartment: "sales" | "technical" | "accounting";
  description?: string;
}

export interface Contract {
  id: number;
  objectId: number;
  contractNumber: string;
  startDate: string;
  endDate: string | null;
  value: number | null;
  filePath: string | null;
  /**
   * Draft (dokument DOCX), z którego powstał wpis — nadaje go „Przenieś do
   * rejestru”. `null` = umowa dodana ręcznie, bez pliku.
   */
  draftId: number | null;
  /** Nazwa własnego dokumentu wpisu (PDF) albo null — patrz `ContractFileUrls`. */
  documentName: string | null;
  documentUploadedAt: string | null;
  documentUploadedBy: number | null;
  status: "draft" | "active" | "expired" | "terminated";
  createdAt: string;
}

/**
 * Adresy dokumentu umowy policzone przez backend — front nie składa ścieżek
 * plików sam.
 *
 * `fileUrl` to TEN dokument, który ma zobaczyć użytkownik: własny plik wpisu
 * (podpisany skan) wygrywa z plikiem draftu, bo to on jest dowodem. `fileKind`
 * mówi, czym on jest (DOCX z generatora czy PDF), a `fileSource` — skąd
 * pochodzi. `draftFileUrl` zostaje osobno: dokument draftu jest dostępny nawet
 * wtedy, gdy w podglądzie wygrał wgrany PDF.
 */
export interface ContractFileUrls {
  fileUrl: string | null;
  fileKind: "docx" | "pdf" | null;
  fileSource: "document" | "draft" | null;
  draftFileUrl: string | null;
}

export interface ContractWithDetails extends Contract, ContractFileUrls {
  object: ObjectRecord | null;
  contractor: Contractor | null;
}

export interface ContractInput {
  objectId: number;
  contractNumber: string;
  startDate: string;
  endDate?: string;
  value?: number;
  filePath?: string;
  status?: "draft" | "active" | "expired" | "terminated";
}

export interface ObjectHistoryRecord {
  id: number;
  objectId: number;
  action: string;
  description: string | null;
  oldValue: string | null;
  newValue: string | null;
  changedBy: string | null;
  createdAt: string;
}

export interface HistoryWithDetails extends ObjectHistoryRecord {
  object: ObjectRecord | null;
  contractor: Contractor | null;
}

// Orders
export interface Order {
  id: number;
  orderNumber: string;
  requesterName: string;
  requesterPhone: string;
  requesterEmail: string;
  payerName: string;
  payerNip: string;
  payerInvoiceEmail: string | null;
  payerContractorId: number | null;
  objectName: string;
  objectKind: string | null;
  objectAddress: string | null;
  objectCity: string | null;
  objectLocationUrl: string | null;
  objectId: number | null;
  contactPerson: string;
  contactPhone: string;
  contactEmail: string | null;
  isCameraInstallation: boolean;
  internetIncluded: boolean | null;
  interventionGroup: boolean | null;
  videoReception: boolean | null;
  cameraCount: number | null;
  megaphoneCount: number | null;
  vtoolsOfferNumber: string | null;
  monthlyAmount: number | null;
  contractLengthMonths: number | null;
  rentalAmount: number | null;
  rentalLengthMonths: number | null;
  /** Migracja 0128 (D2): wdrożenie / montaż jednorazowo netto (zł). `?` — starszy backend pola nie odsyła. */
  setupAmount?: number | null;
  /** Źródło kwoty wdrożenia („wg oferty VT/2026/0012”). */
  setupNote?: string | null;
  /** Migracja 0128 (D4): jawne „sam montaż / jednorazowo — bez abonamentu”. */
  noSubscription?: boolean;
  invoiceIssuer: string | null;
  status: "new" | "in_progress" | "completed" | "cancelled";
  serviceStartDate: string | null;
  installationStartDate: string | null;
  notes: string | null;
  /**
   * Okresy usług zakładanego obiektu, zapamiętane NA ZLECENIU (kolumna JSON) —
   * dzięki temu przeżywają edycję zlecenia i widzi je mail. null = zlecenie
   * sprzed tej zmiany albo bez usług; `?` bo starszy backend pola nie odsyła.
   */
  objectServices?: ObjectServiceInput[] | null;
  /** Szansa sprzedaży, z której zlecenie powstało (kierunek: szansa → zlecenie). */
  leadId?: number | null;
  /** Handlowiec prowadzący; domyślnie właściciel szansy. */
  salespersonId?: number | null;
  /** Nazwa handlowca rozwiązana przez backend (kartoteka jest za innym kluczem). */
  salespersonName?: string | null;
  /** Tytuł powiązanej szansy — etykieta linku „Szansa" na karcie zlecenia. */
  leadTitle?: string | null;
  /**
   * Formularz publiczny 2026-11-30: zgłoszenie klienta ze strony („firma” / „osoba” prywatna) — kwoty i warunki
   * uzupełnia biuro. null = zlecenie biura/z szansy. `?` bo starszy backend pola nie odsyła.
   */
  publicIntake?: "firma" | "osoba" | null;
  /** Retest P4: numer wcześniejszego, podobnego zgłoszenia ze strony (to samo miejsce i klient w 24 h) — tylko karta. */
  publicIntakePossibleDuplicateOf?: string | null;
  // --- Faza 2 (R2): zlecenie na istniejącym obiekcie ---
  /** `zmiana` = rozbudowa/dosprzedaż istniejącego obiektu (kartoteka zmienia się dopiero „Wprowadź do kartoteki”). */
  kind?: "nowy_obiekt" | "zmiana" | null;
  serviceChanges?: ServiceChanges | null;
  /** Kiedy zmiany weszły do kartoteki (null = jeszcze nie). */
  appliedAt?: string | null;
  appliedBy?: number | null;
  appliedByLabel?: string | null;
  createdAt: string;
  updatedAt: string;
  // Joined data from backend
  contractor?: Contractor | null;
  object?: ObjectRecord | null;
}

export interface OrderInput {
  requesterName: string;
  requesterPhone: string;
  requesterEmail: string;
  payerName: string;
  payerNip: string;
  payerInvoiceEmail?: string;
  payerContractorId?: number;
  objectName: string;
  objectKind?: string;
  objectAddress?: string;
  objectCity?: string;
  objectLocationUrl?: string;
  objectId?: number;
  contactPerson: string;
  contactPhone: string;
  contactEmail?: string;
  isCameraInstallation?: boolean;
  cameraCount?: number;
  megaphoneCount?: number;
  vtoolsOfferNumber?: string;
  monthlyAmount?: number;
  /** I4 (bughunt 2026-11): część abonamentu na osobnej linii GI / OFI — backend liczy ZDW = łączny − GI − OFI (nowy obiekt). */
  monthlyGi?: number;
  monthlyOfi?: number;
  contractLengthMonths?: number;
  rentalAmount?: number;
  rentalLengthMonths?: number;
  /** Migracja 0128 (D2): wdrożenie jednorazowo netto; `null` w PUT czyści kwotę (i opis). */
  setupAmount?: number | null;
  setupNote?: string | null;
  /** Migracja 0128 (D4): „sam montaż / jednorazowo — bez abonamentu”. */
  noSubscription?: boolean;
  invoiceIssuer?: string;
  status?: "new" | "in_progress" | "completed" | "cancelled";
  serviceStartDate?: string;
  notes?: string;
  internetIncluded?: boolean;
  interventionGroup?: boolean;
  videoReception?: boolean;
  installationStartDate?: string;
  /**
   * Szansa, z której powstaje zlecenie. Backend linkuje w obie strony i odrzuca
   * drugie zlecenie z tej samej szansy (409). Formularz publiczny pole ignoruje.
   */
  leadId?: number | null;
  /** Handlowiec prowadzący; brak = właściciel szansy z `leadId`. */
  salespersonId?: number | null;
  // Flags for auto-creating contractor and object
  createContractor?: boolean;
  createObject?: boolean;
  // Additional contractor data when creating new
  contractorAddress?: string;
  contractorCity?: string;
  contractorPostalCode?: string;
  contractorPhone?: string;
  contractorEmail?: string;
  contractorContactPerson?: string;
  // Additional object data when creating new
  /**
   * OKRESY USŁUG zakładanego obiektu — zapisywane też na samym zleceniu, żeby PUT,
   * szczegóły i mail je widziały. Gdy brak, backend buduje listę z flag `objectHas*`
   * (start: `serviceStartDate` → `installationStartDate` → dziś).
   */
  objectServices?: ObjectServiceInput[];
  /**
   * Usługi zakładanego obiektu (zamiast dawnego jednego „typu ochrony”).
   * @deprecated Fallback dla publicznego formularza i starszych klientów; nowy kod
   * wysyła `objectServices` (z flagi nie da się odtworzyć daty startu usługi).
   */
  objectHasCameras?: boolean;
  /**
   * null/undefined = usługa jest, ale kamer nikt nie policzył.
   * @deprecated Jak `objectHasCameras` — używaj `objectServices[].cameraCount`.
   */
  objectCameraCount?: number | null;
  /** @deprecated Jak `objectHasCameras` — używaj `objectServices`. */
  objectHasSswin?: boolean;
  /** @deprecated Jak `objectHasCameras` — używaj `objectServices`. */
  objectHasVideoreception?: boolean;
  /** @deprecated Jak `objectHasCameras` — używaj `objectServices`. */
  objectHasOfi?: boolean;
  /** Faza 2 — @deprecated jak wyżej (formularze wysyłają `objectServices`). */
  objectHasVideoverification?: boolean;
  objectHasKd?: boolean;
  objectHasGi?: boolean;
  objectInstallationType?: "new" | "takeover";
}

// --- Wyszukiwarka firm (wykaz podatników VAT MF) ---

/** Dane firmy pobrane z wykazu MF po NIP. */
export interface CompanyData {
  nip: string;
  name: string;
  address: string;
  postalCode: string;
  city: string;
  regon: string;
  krs: string;
  /** "Czynny" | "Zwolniony" | "Niezarejestrowany" | null (MF nie podał). */
  statusVat: "Czynny" | "Zwolniony" | "Niezarejestrowany" | null;
  accountNumbers: string[];
  rawAddress: string;
  /** Dzień, na który MF zwrócił dane ("YYYY-MM-DD"). */
  date: string;
}

/**
 * Szuka firmy po NIP w wykazie VAT MF. Rzuca Error ze `status` 502, gdy rejestr
 * nie odpowiada — UI ma wtedy pokazać ostrzeżenie, a nie blokować formularza.
 */
export async function lookupCompanyByNip(nip: string, refresh = false) {
  const query = refresh ? "?refresh=1" : "";
  return request<ApiResponse<{ found: boolean; company: CompanyData | null; cached: boolean; source: string }>>(
    `/company-lookup/nip/${nip}${query}`
  );
}

// Check contractor by NIP
export async function checkContractorByNIP(nip: string) {
  return request<ApiResponse<{ exists: boolean; normalizedNip: string } & Partial<Contractor>>>(`/contractors/by-nip/${nip}`);
}

// Get contractor objects with history
export async function getContractorObjects(contractorId: number) {
  return request<ApiResponse<Array<ObjectRecord & { latestAction: ObjectHistoryRecord | null }>>>(`/contractors/${contractorId}/objects`);
}

/** Obiekt płatnika w formularzu zlecenia (`GET /orders/payer-objects/:id`) — bez kwot. */
export interface OrderPayerObject {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
  status: ObjectRecord["status"];
  contractorId: number;
}

/** Obiekty płatnika dla formularza zlecenia — wystarczy klucz „orders”. */
export async function getOrderPayerObjects(contractorId: number) {
  return request<ApiResponse<OrderPayerObject[]>>(`/orders/payer-objects/${contractorId}`);
}

/** Okresy usług obiektu (podgląd w formularzu zlecenia) — wystarczy klucz „orders”. */
export async function getOrderObjectServices(objectId: number) {
  return request<ApiResponse<ObjectService[]>>(`/orders/object-services/${objectId}`);
}

/** Kontrahent z wyszukiwarki dokumentów (`GET /contractors/pick`) — dane rejestrowe. */
export interface ContractorPick {
  id: number;
  name: string;
  nip: string;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  active: boolean;
}

/** Wyszukiwarka kontrahentów dla Ofert/Protokołów/Wycen (od 2 znaków). */
export async function pickContractors(q: string, limit = 8) {
  const params = new URLSearchParams({ q, limit: String(limit) });
  return request<ApiResponse<ContractorPick[]>>(`/contractors/pick?${params}`);
}

/** Klucze sortowania listy zleceń — te same, co SORT_COLUMNS w src/routes/orders.ts. */
export type OrderSortKey =
  | "number"
  | "status"
  | "requester"
  | "object"
  | "payer"
  | "salesperson"
  | "created";

/** Lista zleceń + rozkład statusów CAŁEGO wyniku filtrowania (nie tylko strony). */
export interface OrdersResponse extends PaginatedResponse<Order> {
  sort: OrderSortKey;
  dir: "asc" | "desc";
  /** Liczba zleceń przy filtrach BEZ statusu — suma czterech liczników niżej. */
  statusTotal: number;
  /** Rozkład statusów przy tych samych filtrach (bez samego filtra statusu). */
  statusCounts: {
    new: number;
    in_progress: number;
    completed: number;
    cancelled: number;
  };
}

export async function getOrders(params?: {
  search?: string;
  status?: string;
  /** Id płatnika z kartoteki albo "none" = zlecenia od klienta spoza bazy. */
  payerContractorId?: number | "none";
  /** "1" = tylko montaże kamer, "0" = tylko pozostałe. */
  camera?: "1" | "0";
  /** Id handlowca prowadzącego albo "none" = zlecenia bez opiekuna. */
  salespersonId?: number | "none";
  /** Zlecenia z jednej szansy sprzedaży. */
  leadId?: number;
  /** Zakres daty przyjęcia zlecenia („YYYY-MM-DD"). */
  createdFrom?: string;
  createdTo?: string;
  sort?: OrderSortKey;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}) {
  const searchParams = new URLSearchParams();
  if (params?.search) searchParams.set("search", params.search);
  if (params?.status) searchParams.set("status", params.status);
  if (params?.payerContractorId !== undefined) {
    searchParams.set("payerContractorId", String(params.payerContractorId));
  }
  if (params?.camera) searchParams.set("camera", params.camera);
  if (params?.salespersonId !== undefined) {
    searchParams.set("salespersonId", String(params.salespersonId));
  }
  if (params?.leadId) searchParams.set("leadId", String(params.leadId));
  if (params?.createdFrom) searchParams.set("createdFrom", params.createdFrom);
  if (params?.createdTo) searchParams.set("createdTo", params.createdTo);
  if (params?.sort) searchParams.set("sort", params.sort);
  if (params?.dir) searchParams.set("dir", params.dir);
  if (params?.page) searchParams.set("page", String(params.page));
  if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

  const query = searchParams.toString();
  return request<OrdersResponse>(`/orders${query ? `?${query}` : ""}`);
}

export async function getOrder(id: number) {
  return request<ApiResponse<Order>>(`/orders/${id}`);
}

/** „Wprowadź do kartoteki” — różnica „było → będzie” zlecenia trafia do obiektu (jawnie, raz). */
/**
 * [zm. R3] 409 `SNAPSHOT_STALE` — kartoteka obiektu zmieniła się od wygranej:
 * aktualny stan, NOWA różnica i token stanu; zapis po świadomym potwierdzeniu
 * (`confirmCurrent: true` + `stateToken`). Odczyt: `apiErrorBody(e)` → `OrderApplyStale`.
 */
export interface OrderApplyStale {
  code: "SNAPSHOT_STALE";
  error: string;
  objectId: number;
  current: ServiceState;
  changes: ServiceChanges;
  stateToken: string;
  reasons: string[];
}

/**
 * [zm. R4, D3-9] 409 `REDUCTIONS_NEED_CONFIRM`: różnica obniża warunki (niższa linia abonamentu,
 * mniej kamer, usunięta usługa, wcześniejszy koniec umowy) — ponowić z `confirmReductions: true`.
 */
export interface OrderApplyReductions {
  code: "REDUCTIONS_NEED_CONFIRM";
  error: string;
  objectId: number;
  reductions: string[];
  current: ServiceState;
  changes: ServiceChanges;
  stateToken: string;
}

export async function applyOrderToObject(
  id: number,
  /** `confirmEarly` (I6, bughunt 2026-11): świadome wprowadzenie przed datą zmiany (po 409 `APPLY_BEFORE_EFFECTIVE`). */
  confirm?: { confirmCurrent?: true; stateToken?: string; confirmReductions?: true; confirmEarly?: true }
) {
  return request<
    ApiResponse<{ orderId: number; objectId: number; appliedAt: string; periodIds: number[]; changes?: ServiceChanges }>
  >(`/orders/${id}/apply-to-object`, { method: "POST", body: JSON.stringify(confirm ?? {}) });
}

/**
 * `data.warnings` (I4, ekipa A2): zlecenie powstało, ale coś warto sprawdzić (np. kwota „w tym GI”
 * nie podana — cały abonament poszedł do jednej linii). Pokazać po zapisie: `warningsOf` + `WarningsList`.
 */
export async function createOrder(data: OrderInput) {
  return request<ApiResponse<Order & { warnings?: string[] }>>("/orders", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateOrder(
  id: number,
  data: Partial<OrderInput>,
  // Backend wymaga optymistycznej blokady: znacznik updatedAt wersji, którą
  // użytkownik miał na ekranie (bez niego PUT kończy się 428, przy cudzej
  // zmianie w międzyczasie — 409).
  expectedUpdatedAt: string
) {
  // Kontrakt ekipy L: `warnings[]` zawsze; `appliedAt: null` po zmianie warunków zlecenia już wprowadzonego.
  // S-1 (Ekipa S): ostrzeżenia w `data.warnings` (ten sam kształt co POST); kopia na górze odpowiedzi dla zgodności.
  // `monthlyGi`/`monthlyOfi` (S-4) — kwoty „w tym” przy edycji zlecenia na obiekcie z kartoteki (tylko migawka).
  return request<ApiResponse<Order & { warnings?: string[] }> & { warnings?: string[] }>(`/orders/${id}`, {
    method: "PUT",
    body: JSON.stringify({ ...data, expectedUpdatedAt }),
  });
}

export async function updateOrderStatus(
  id: number,
  status: string,
  // Ta sama blokada co w `updateOrder` — PATCH statusu też wymaga tokenu.
  expectedUpdatedAt: string
) {
  return request<ApiResponse<Order & { warnings?: string[] }>>(`/orders/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status, expectedUpdatedAt }),
  });
}

export async function deleteOrder(id: number) {
  return request<ApiResponse<null>>(`/orders/${id}`, {
    method: "DELETE",
  });
}

/** Gotowy mail zlecenia — szablon składa backend (src/lib/order-mail.ts). */
export interface OrderMailPreview {
  subject: string;
  html: string;
  text: string;
  /**
   * Adresat główny. Wariant „client” — e-mail osoby zlecającej; wariant
   * „internal” — skrzynka zespołu z ORDER_INTERNAL_MAIL_TO (pusty string,
   * gdy zmienna nie jest ustawiona).
   */
  to: string;
  /** Kopia do osoby kontaktowej na obiekcie, o ile to inny adres (tylko wariant „client”). */
  cc: string | null;
  /**
   * Stała kopia ukryta z ustawień Administracja → Poczta (`orderClientBcc`).
   * Opcjonalne: starszy backend tego pola nie zwraca.
   */
  bcc?: string | null;
  /**
   * Czy wysyłka jest w ogóle możliwa — decyduje BACKEND (wyłączony przełącznik
   * wysyłki, brak SMTP, brak adresata). `reason` to gotowy komunikat po polsku,
   * który front pokazuje przy zablokowanym przycisku „Wyślij”.
   */
  sending?: { ready: boolean; reason?: string };
}

/**
 * Wariant szablonu:
 *   • `client` — potwierdzenie przyjęcia zlecenia DLA KLIENTA (tylko wypełnione pola),
 *   • `internal` — komplet danych DLA ZESPOŁU (braki jako „—”).
 */
export type OrderMailVariant = "client" | "internal";

export async function getOrderMailPreview(id: number, variant: OrderMailVariant = "client") {
  return request<ApiResponse<OrderMailPreview>>(
    `/orders/${id}/mail-preview?variant=${encodeURIComponent(variant)}`
  );
}

// Public order intake — formularz zgłoszeń na stronie (`/formularz/zlecenie`, bez logowania).
// Formularz publiczny 2026-11-30 (docs/FORMULARZ-PUBLICZNY-2026-11-30.md): tylko to, co klient wie i ma podać.
// Kwoty, długość umowy, dzierżawa, nr oferty V-Tools, wystawca faktury, megafony i okresy usług to pola
// WEWNĘTRZNE — backend je odrzuca (src/routes/public.ts `PUBLIC_INTERNAL_FIELDS`), uzupełnia je biuro.
export interface PublicOrderIntakeInput {
  /** „firma” (z NIP-em) albo „osoba” prywatna (bez NIP-u — biuro zakłada kartotekę ręcznie). */
  customerType: "firma" | "osoba";
  requesterName: string;
  requesterPhone: string;
  requesterEmail: string;
  isCameraInstallation?: boolean;
  payerName: string;
  payerNip: string;
  payerInvoiceEmail?: string;
  cameraCount?: number;
  objectName: string;
  objectKind?: string;
  objectAddress?: string;
  objectCity: string;
  objectLocationUrl?: string;
  contactPerson: string;
  contactPhone: string;
  contactEmail?: string;
  serviceStartDate?: string;
  notes?: string;
  interventionGroup?: boolean;
  videoReception?: boolean;
  /** A8 (ankieta 2026-11-28): siedziba z wykazu VAT — tylko dla NOWEGO kontrahenta. */
  contractorAddress?: string;
  contractorCity?: string;
  contractorPostalCode?: string;
  /** Antyspam: znacznik z `GET /public/order-intake/start` (jednorazowy, ważny ograniczony czas). */
  formToken: string;
  /** Pole-pułapka — człowiek go nie widzi, wysyłamy puste. */
  website: string;
  /** Potwierdzenie zapoznania się z klauzulą RODO + wersja treści, którą klient widział. */
  rodoConsent: boolean;
  rodoVersion?: string;
}

/** Otwarcie formularza publicznego: znacznik antyspamowy, nazwa firmy do nagłówka i klauzula RODO. */
export interface PublicOrderIntakeStart {
  token: string;
  tokenTtlMs: number;
  company: { name: string; phone: string | null; email?: string | null };
  rodo: { text: string; version: string };
  /** Retest runda 2 (R8): próg linków w uwagach z serwera (env `PUBLIC_FORM_MAX_LINKS_IN_NOTES`). */
  maxLinksInNotes?: number;
}

export async function startPublicOrderIntake() {
  return request<ApiResponse<PublicOrderIntakeStart>>("/public/order-intake/start");
}

/** Retest runda 3 (S1): czy formularz publiczny przyjmuje zgłoszenia (biuro sprawdza przed skopiowaniem linku). */
export async function publicOrderIntakeStatus() {
  return request<ApiResponse<{ available: boolean }>>("/public/order-intake/status");
}

/** Dane firmy dostępne dla formularza publicznego (węższe niż w panelu). */
export interface PublicCompanyData {
  nip: string;
  name: string;
  address: string;
  postalCode: string;
  city: string;
  statusVat: "Czynny" | "Zwolniony" | "Niezarejestrowany" | null;
  date: string;
}

/**
 * Wyszukiwarka firm dla anonimowego formularza ZDW. Trasa jest ostro limitowana
 * (5 zapytań na 5 minut z jednego adresu), więc wołamy ją tylko na żądanie
 * użytkownika — nigdy automatycznie przy pisaniu.
 */
export async function lookupPublicCompanyByNip(nip: string) {
  return request<ApiResponse<{ found: boolean; company: PublicCompanyData | null }>>(
    `/public/company-lookup/nip/${nip}`
  );
}

export async function submitPublicOrderIntake(data: PublicOrderIntakeInput) {
  return request<ApiResponse<{ orderNumber: string }>>("/public/order-intake", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// CMA (camera monitoring reports)
export interface CmaReport {
  id: number;
  fileName: string;
  title: string;
  dateFrom: string | null;
  dateTo: string | null;
  entryCount: number;
  importedAt: string;
}

export interface CmaReportEntry {
  id: number;
  reportId: number;
  objectCategory: string | null;
  objectName: string;
  address: string | null;
  identifier1: string | null;
  identifier2: string | null;
  identifier3: string | null;
  generatedAt: string | null;
  patrolName: string | null;
  startedAt: string | null;
  endedAt: string | null;
  endType: string | null;
  description: string | null;
  videoDevice: string | null;
  videoChannel: string | null;
  userName: string | null;
}

export interface CmaReportStats {
  entryCount: number;
  objectCount: number;
  userCount: number;
  operatorHandled: number;
  byEndType: { endType: string | null; count: number }[];
  byObject: { objectName: string; count: number }[];
  byUser: { userName: string; count: number }[];
}

export interface CmaCameraIssueCamera {
  videoChannel: string | null;
  videoDevice: string | null;
  count: number;
  firstAt: string | null;
  lastAt: string | null;
}

export interface CmaCameraIssueObject {
  objectName: string;
  address: string | null;
  totalCount: number;
  cameras: CmaCameraIssueCamera[];
}

export interface CmaCameraIssues {
  classifications: { classification: string; count: number }[];
  classification: string;
  issues: CmaCameraIssueObject[];
}

/** Klucze sortowania listy raportów CMA — te same, co REPORT_SORT_COLUMNS w src/routes/cma.ts. */
export type CmaReportSortKey =
  | "title"
  | "fileName"
  | "dateFrom"
  | "dateTo"
  | "entryCount"
  | "importedAt";

/** Klucze sortowania listy zdarzeń raportu — te same, co ENTRY_SORT_COLUMNS w src/routes/cma.ts. */
export type CmaEntrySortKey =
  | "generatedAt"
  | "objectName"
  | "patrolName"
  | "endType"
  | "userName"
  | "videoChannel"
  | "startedAt"
  | "endedAt";

/** Odpowiedź listy zdarzeń: poza stroną wyników niesie użyte sortowanie i opcje selecta kanałów. */
export interface CmaReportEntriesResponse
  extends PaginatedResponse<CmaReportEntry> {
  sort: CmaEntrySortKey;
  dir: "asc" | "desc";
  /** Kanały wideo pasujące do pozostałych filtrów (bez filtra kanału) — opcje selecta. */
  channels: string[];
}

export const cmaApi = {
  async getReports(params?: {
    /** Szukajka po tytule raportu i nazwie pliku. */
    search?: string;
    /** Zakres dat raportu („YYYY-MM-DD"): raport ZACHODZI na podany przedział. */
    dateFrom?: string;
    dateTo?: string;
    /** Widełki liczby zdarzeń w raporcie. */
    minEntries?: number;
    maxEntries?: number;
    sort?: CmaReportSortKey;
    dir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  }) {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set("search", params.search);
    if (params?.dateFrom) searchParams.set("dateFrom", params.dateFrom);
    if (params?.dateTo) searchParams.set("dateTo", params.dateTo);
    if (params?.minEntries !== undefined) {
      searchParams.set("minEntries", String(params.minEntries));
    }
    if (params?.maxEntries !== undefined) {
      searchParams.set("maxEntries", String(params.maxEntries));
    }
    if (params?.sort) searchParams.set("sort", params.sort);
    if (params?.dir) searchParams.set("dir", params.dir);
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

    const query = searchParams.toString();
    return request<PaginatedResponse<CmaReport>>(
      `/cma/reports${query ? `?${query}` : ""}`
    );
  },

  async getReport(id: number) {
    return request<ApiResponse<{ report: CmaReport; stats: CmaReportStats }>>(
      `/cma/reports/${id}`
    );
  },

  async getReportEntries(
    id: number,
    params?: {
      /** Szukajka po obiekcie, adresie, obchodzie, opisie, kanale i operatorze. */
      search?: string;
      objectName?: string;
      /** Rodzaj zakończenia; "__none__" = zdarzenia bez rodzaju (zamknięte automatycznie). */
      endType?: string;
      /** Operator, który zamknął zdarzenie; "__none__" = zdarzenia bez operatora. */
      userName?: string;
      videoChannel?: string;
      /** "operator" = zamknięte przez operatora, "auto" = bez operatora. */
      handled?: "operator" | "auto";
      sort?: CmaEntrySortKey;
      dir?: "asc" | "desc";
      page?: number;
      pageSize?: number;
    }
  ) {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set("search", params.search);
    if (params?.objectName) searchParams.set("objectName", params.objectName);
    if (params?.endType) searchParams.set("endType", params.endType);
    if (params?.userName) searchParams.set("userName", params.userName);
    if (params?.videoChannel) {
      searchParams.set("videoChannel", params.videoChannel);
    }
    if (params?.handled) searchParams.set("handled", params.handled);
    if (params?.sort) searchParams.set("sort", params.sort);
    if (params?.dir) searchParams.set("dir", params.dir);
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

    const query = searchParams.toString();
    return request<CmaReportEntriesResponse>(
      `/cma/reports/${id}/entries${query ? `?${query}` : ""}`
    );
  },

  async getCameraIssues(id: number, classification?: string) {
    const searchParams = new URLSearchParams();
    if (classification) searchParams.set("classification", classification);

    const query = searchParams.toString();
    return request<ApiResponse<CmaCameraIssues>>(
      `/cma/reports/${id}/camera-issues${query ? `?${query}` : ""}`
    );
  },

  async importReport(file: File) {
    const formData = new FormData();
    formData.append("file", file);

    // No manual Content-Type header - the browser sets the multipart boundary.
    const response = await fetch(`${API_BASE}/cma/reports/import`, {
      method: "POST",
      body: formData,
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(apiErrorMessage(data.error || null, data.code ?? null, null) || "Import nie powiódł się");
    }

    return data as ApiResponse<CmaReport>;
  },

  async deleteReport(id: number) {
    return request<ApiResponse<null>>(`/cma/reports/${id}`, {
      method: "DELETE",
    });
  },

  async getTrends() {
    return request<ApiResponse<CmaTrends>>("/cma/trends");
  },

  async getCameraOutages() {
    return request<ApiResponse<CmaCameraOutages | null>>(
      "/cma/camera-outages/current"
    );
  },
};

// CMA camera outages (aktualne braki obrazu vs poprzedni raport)
export interface CmaOutageReportRef {
  id: number;
  title: string;
  dateFrom: string | null;
  dateTo: string | null;
}

export interface CmaOutageCamera {
  videoChannel: string | null;
  status: "new" | "still";
  occurrences: number;
  firstAt: string | null;
  lastAt: string | null;
}

export interface CmaOutageObject {
  objectName: string;
  address: string | null;
  camerasOutCount: number;
  /** Szacunek: distinct kanały wideo obiektu z całej historii zdarzeń */
  totalKnownCameras: number;
  allOut: boolean;
  cameras: CmaOutageCamera[];
  /** Kamery z brakiem w poprzednim raporcie, które już wróciły */
  resolved: { videoChannel: string | null }[];
}

export interface CmaCameraOutages {
  latestReport: CmaOutageReportRef;
  previousReport: CmaOutageReportRef | null;
  summary: {
    objectsWithOutages: number;
    camerasOut: number;
    newCameras: number;
    resolvedCameras: number;
    allOutObjects: number;
  };
  objects: CmaOutageObject[];
}

// CMA mail (auto-import from mailbox + sending camera issue lists)
export interface CmaMailSettings {
  id: number;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  email: string | null;
  hasPassword: boolean;
  folder: string;
  subjectFilter: string | null;
  fromFilter: string | null;
  pollMinutes: number;
  importEnabled: boolean;
  sendEnabled: boolean;
  recipients: string | null;
  /** Deprecated — zastąpione przez sendMode */
  autoSendAfterImport: boolean;
  sendMode: "after_import" | "scheduled";
  sendTimes: string | null;
  lastScheduledSendKey: string | null;
  lastCheckAt: string | null;
  lastCheckStatus: string | null;
  lastCheckError: string | null;
  // Raporty z podjazdów — własne ustawienia skanu (migracja 0116)
  patrolEnabled: boolean;
  /** Foldery po przecinku; '' = te same co raporty kamer (`folder`). */
  patrolFolder: string;
  patrolSubjectFilter: string | null;
  patrolFromFilter: string | null;
  patrolLookbackDays: number;
  patrolLastCheckAt: string | null;
  patrolLastCheckStatus: string | null;
  patrolLastCheckError: string | null;
  updatedAt: string;
}

export interface CmaMailSettingsInput {
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  email?: string;
  // Send only when the user typed a new password (empty = keep current).
  password?: string;
  folder?: string;
  subjectFilter?: string;
  fromFilter?: string;
  pollMinutes?: number;
  importEnabled?: boolean;
  sendEnabled?: boolean;
  recipients?: string;
  sendMode?: "after_import" | "scheduled";
  sendTimes?: string;
  patrolEnabled?: boolean;
  patrolFolder?: string;
  patrolSubjectFilter?: string;
  patrolFromFilter?: string;
  patrolLookbackDays?: number;
}

export interface CmaMailFolderMatch {
  folder: string;
  matched: number;
  error?: string;
}

export interface CmaMailTestImapResult {
  folders: string[];
  /** Suma dopasowań ze wszystkich skonfigurowanych folderów */
  matchedInFolder: number;
  matchedPerFolder: CmaMailFolderMatch[];
}

export interface CmaMailPatrolCounts {
  matched: number;
  imported: number;
  skipped: number;
  errors: number;
}

export interface CmaMailCheckNowResult {
  checked: number;
  matched: number;
  imported: number;
  skipped: number;
  errors: number;
  /** Część dotycząca raportów z podjazdów (wliczona też w pola ogólne). */
  patrol?: CmaMailPatrolCounts;
}

export interface CmaMailPatrolFolderScan {
  folder: string;
  scanned: number;
  matched: number;
  error?: string;
}

export interface CmaMailPatrolPreviewMessage {
  folder: string;
  uid: number;
  subject: string;
  from: string;
  date: string | null;
  attachments: string[];
  seen: boolean;
  /** imported = już w bazie; poller = nieprzeczytany, weźmie go najbliższe sprawdzenie; fetch = tylko „Pobierz teraz”. */
  status: "imported" | "poller" | "fetch";
}

export interface CmaMailPatrolPreview {
  days: number;
  since: string;
  folders: CmaMailPatrolFolderScan[];
  matched: number;
  alreadyImported: number;
  withoutAttachment: number;
  messages: CmaMailPatrolPreviewMessage[];
}

export interface CmaMailPatrolFetchResult extends CmaMailPatrolCounts {
  days: number;
  folders: CmaMailPatrolFolderScan[];
  alreadyImported: number;
}

export interface CmaMailPatrolStatus {
  lastReport: {
    id: number;
    fileName: string;
    source: "mail" | "upload";
    receivedAt: string;
    eventsTotal: number;
    createdAt: string;
  } | null;
  recent: {
    id: number;
    subject: string | null;
    fileName: string | null;
    status: "ok" | "skipped" | "error";
    detail: string | null;
    createdAt: string;
  }[];
}

/** Niezapisane filtry z formularza do podglądu skrzynki. */
export interface CmaMailPatrolPreviewInput {
  patrolFolder?: string;
  patrolSubjectFilter?: string;
  patrolFromFilter?: string;
  days?: number;
}

export interface CmaMailLogEntry {
  id: number;
  direction: "import" | "send";
  messageUid: number | null;
  subject: string | null;
  fileName: string | null;
  reportId: number | null;
  status: "ok" | "skipped" | "error";
  detail: string | null;
  createdAt: string;
}

/** Klucze sortowania historii poczty — te same, co LOG_SORT_COLUMNS w src/routes/cma-mail.ts. */
export type CmaMailLogSortKey = "createdAt" | "status" | "direction" | "subject";

export const cmaMailApi = {
  async getSettings() {
    return request<ApiResponse<CmaMailSettings>>("/cma/mail/settings");
  },

  async saveSettings(data: CmaMailSettingsInput) {
    return request<ApiResponse<CmaMailSettings>>("/cma/mail/settings", {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  async testImap() {
    return request<ApiResponse<CmaMailTestImapResult>>(
      "/cma/mail/test-imap",
      { method: "POST" }
    );
  },

  async testSmtp(to?: string) {
    return request<ApiResponse<null>>("/cma/mail/test-smtp", {
      method: "POST",
      body: JSON.stringify(to ? { to } : {}),
    });
  },

  async checkNow() {
    return request<ApiResponse<CmaMailCheckNowResult>>(
      "/cma/mail/check-now",
      { method: "POST" }
    );
  },

  async getLog(params?: {
    /** Szukajka po temacie wiadomości i nazwie pliku. */
    search?: string;
    status?: CmaMailLogEntry["status"];
    direction?: CmaMailLogEntry["direction"];
    sort?: CmaMailLogSortKey;
    dir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  }) {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set("search", params.search);
    if (params?.status) searchParams.set("status", params.status);
    if (params?.direction) searchParams.set("direction", params.direction);
    if (params?.sort) searchParams.set("sort", params.sort);
    if (params?.dir) searchParams.set("dir", params.dir);
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

    const query = searchParams.toString();
    return request<PaginatedResponse<CmaMailLogEntry>>(
      `/cma/mail/log${query ? `?${query}` : ""}`
    );
  },

  async sendIssues(
    reportId: number,
    data?: { classification?: string; to?: string }
  ) {
    return request<ApiResponse<null>>(`/cma/mail/send-issues/${reportId}`, {
      method: "POST",
      body: JSON.stringify(data ?? {}),
    });
  },

  async sendLatest() {
    return request<ApiResponse<null>>("/cma/mail/send-latest", {
      method: "POST",
    });
  },

  /** Podjazdy: podgląd skrzynki (read-only) — można podać niezapisane filtry. */
  async patrolPreview(data?: CmaMailPatrolPreviewInput) {
    return request<ApiResponse<CmaMailPatrolPreview>>("/cma/mail/patrol-preview", {
      method: "POST",
      body: JSON.stringify(data ?? {}),
    });
  },

  /** Podjazdy: import wsteczny z zapisanymi filtrami. */
  async patrolFetch(days?: number) {
    return request<ApiResponse<CmaMailPatrolFetchResult>>("/cma/mail/patrol-fetch", {
      method: "POST",
      body: JSON.stringify(days ? { days } : {}),
    });
  },

  async patrolStatus() {
    return request<ApiResponse<CmaMailPatrolStatus>>("/cma/mail/patrol-status");
  },
};

// CMA trends (dashboard trendów po wszystkich zaimportowanych raportach)
export interface CmaTrendDay {
  date: string;
  entries: number;
  noImage: number;
  noImageObjects: number;
  noImageCameras: number;
  operatorHandled: number;
}

export interface CmaTrendObject {
  objectName: string;
  noImage: number;
  entries: number;
}

export interface CmaTrendCamera {
  objectName: string;
  videoChannel: string | null;
  noImage: number;
  firstDate: string | null;
  lastDate: string | null;
}

export interface CmaTrends {
  range: { from: string | null; to: string | null };
  reportCount: number;
  entryCountTotal: number;
  perDay: CmaTrendDay[];
  topObjects: CmaTrendObject[];
  topCameras: CmaTrendCamera[];
}

// ---------------------------------------------------------------------------
// Realizacje (dział Techniczny) — rejestr serwisów i montaży
// ---------------------------------------------------------------------------

/**
 * Pole ZGODNOŚCIOWE — stary, jednowymiarowy „rodzaj”, dziś wyliczany przez backend
 * z pary (`workType`, `billing`). Czytają go protokoły i starsze widoki; UI realizacji
 * pokazuje i wysyła wyłącznie nową parę.
 */
export type RealizationKind = "service" | "warranty" | "installation";

/** Rodzaj prac (CO robiono) — ten sam słownik co typ wydarzenia kalendarza + „inne”. */
export type RealizationWorkType =
  | "serwis"
  | "montaz"
  | "wizja"
  | "demontaz"
  | "konserwacja"
  | "inne";

export const REALIZATION_WORK_TYPES: RealizationWorkType[] = [
  "serwis",
  "montaz",
  "wizja",
  "demontaz",
  "konserwacja",
  "inne",
];

/** Typ rozliczenia (ZA ILE) — jak `billing` wydarzenia, ale bez „nie dotyczy”. */
export type RealizationBilling = "paid" | "warranty" | "free";

export const REALIZATION_BILLINGS: RealizationBilling[] = ["paid", "warranty", "free"];

/** Skrót protokołu dołączany do realizacji (badge + deep-link w tabeli). */
export interface RealizationProtocol {
  id: number;
  number: string;
  status: "draft" | "final";
  signedAt: string | null;
}

/**
 * Obiekt powiązany z realizacją — pinezka na mapie miesiąca. Backend bierze go
 * WYŁĄCZNIE z klucza obcego: `realizations.object_id` (`source: "realizacja"`),
 * a gdy go nie ma — z obiektu wpiętego wydarzenia (`source: "kalendarz"`).
 * Dopasowania po nazwie `site` już nie ma: mylilo się w 29 z 289 realizacji, bo
 * kilkanaście obiektów w kartotece nazywa się tak samo. `lat`/`lng` null = obiekt
 * bez współrzędnych (realizacja trafia do licznika „bez lokalizacji”, nie na mapę).
 */
export interface RealizationLocation {
  objectId: number;
  name: string;
  address: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  source: "realizacja" | "kalendarz";
}

/** Adres i współrzędne biura — znacznik na mapie (GET /company/office). */
export interface CompanyOffice {
  address: string;
  city: string;
  lat: number | null;
  lng: number | null;
}

/** Dojazd biuro → obiekt, w jedną stronę (GET /company/travel). */
export interface CompanyTravel {
  objectId: number;
  km: number | null;
  minutes: number | null;
  method: "route" | "straight" | null;
  /** true = czas ze średniej prędkości, nie z trasy OSRM. */
  minutesEstimated: boolean;
  cached: boolean;
  /** true = wynik tymczasowy, trasa dolicza się w tle — warto zapytać ponownie. */
  pending: boolean;
  from: { lat: number; lng: number; label: string } | null;
  to: { lat: number; lng: number; label: string } | null;
  /** Komunikat PL (brak adresu, tryb ręczny, brak sieci) — wtedy km/minutes są null. */
  error: string | null;
}

/** Dlaczego wydarzenie nie weszło na trasę planera. */
export type DayRouteSkip = "no-object" | "no-coords" | "all-day" | "off-site" | "cancelled" | "limit";

/** Punkt na trasie dnia: biuro albo obiekt. */
export interface DayRoutePoint {
  /** "office" albo "obj:<id>" — spina punkt z macierzą i z wydarzeniami. */
  key: string;
  kind: "office" | "object";
  objectId: number | null;
  label: string;
  address: string | null;
  city: string | null;
  lat: number;
  lng: number;
}

export interface DayRouteEventRef {
  eventId: number;
  /** Klucz punktu; null zawsze razem z `skip`. */
  pointKey: string | null;
  skip: DayRouteSkip | null;
  skipMessage: string | null;
}

/** Macierz odległości dnia — ASYMETRYCZNA (jednokierunkowe, zakazy skrętu). */
export interface DayRouteMatrix {
  keys: string[];
  km: number[][];
  minutes: number[][];
  method: ("route" | "straight")[][];
}

/**
 * Surowce planera trasy (GET /calendar/day-route). Celowo BEZ danych kosztowych —
 * stawki zostają w panelu admina (patrz komentarz w src/routes/company.ts).
 */
export interface DayRoute {
  date: string;
  office: DayRoutePoint | null;
  officeError: string | null;
  points: DayRoutePoint[];
  events: DayRouteEventRef[];
  matrix: DayRouteMatrix | null;
  /** true = część par to jeszcze linia prosta; trasy doliczają się w tle. */
  pending: boolean;
  truncated: number;
  notes: string[];
}

/** Ślad automatu przy pojedynczym polu realizacji (kolumna `autofill`). */
export interface AutofillMark {
  source?: string;
  detail?: string;
  /** ISO timestamp zapisu. */
  at?: string;
}

export interface Realization {
  id: number;
  date: string; // YYYY-MM-DD
  /**
   * Obiekt z kartoteki — KLUCZ tożsamości realizacji. `null` = wpis ręczny sprzed
   * powiązania z kartoteką. Brak pola = starszy backend.
   */
  objectId?: number | null;
  /** Nazwa obiektu w chwili prac — MIGAWKA na dokument, nie klucz (patrz `objectId`). */
  site: string;
  /** Rodzaj prac. Brak pola = starszy backend (przed rozdzieleniem `kind`). */
  workType: RealizationWorkType;
  /** Typ rozliczenia. Brak pola = starszy backend. */
  billing: RealizationBilling;
  /** Pole zgodnościowe, TYLKO do odczytu — backend wylicza je z `workType` + `billing`. */
  readonly kind: RealizationKind;
  amountHours: number;
  amountMaterial: number;
  amountKm: number;
  discount: number;
  note: string | null;
  invoiced: boolean;
  invoicedAt: string | null;
  caretaker: string | null;
  contractor1: string | null;
  contractor2: string | null;
  actualHours: number;
  actualKm: number;
  hourlyCost: number;
  subtotal: number; // suma bez rabatu (liczona w API)
  total: number; // suma netto (liczona w API)
  labourCost: number; // koszt roboczogodzin (liczony w API)
  /**
   * Wydarzenie kalendarza, z którego powstała realizacja (LEFT JOIN po
   * `calendar_events.realization_id`). Brak pola = starszy backend.
   */
  calendarEventId?: number | null;
  /**
   * Protokół realizacji (LEFT JOIN po `protocols.realization_id`).
   * `null` = realizacja bez protokołu, brak pola = starszy backend.
   */
  protocol?: RealizationProtocol | null;
  /**
   * Obiekt powiązany z realizacją — źródło pinezki na mapie miesiąca.
   * `null` = nie udało się powiązać, brak pola = starszy backend.
   */
  location?: RealizationLocation | null;
  /**
   * Pola uzupełnione automatem (badge „auto" w tabeli). Backend zapisuje mapę
   * `{ pole: { source, detail, at } }` jako JSON w kolumnie; akceptujemy też
   * samą listę pól. Brak kolumny → UI schodzi do lokalnych znaczników z
   * ostatniego zapisu (`components/realization/autofill-marks.ts`).
   */
  autofill?: string[] | Record<string, AutofillMark> | string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RealizationInput {
  date: string;
  /**
   * Obiekt z kartoteki — jedyne, co wiąże realizację z obiektem. Pominięcie pola
   * zostawia powiązanie bez zmian (PUT), `null` je zdejmuje. Nazwa z `site` NIE
   * służy do odszukania obiektu.
   */
  objectId?: number | null;
  /** Nazwa obiektu na dokument (migawka) — wypełniana z wybranego obiektu. */
  site: string;
  workType: RealizationWorkType;
  billing: RealizationBilling;
  amountHours: number | string;
  amountMaterial: number | string;
  amountKm: number | string;
  discount: number | string;
  note?: string;
  invoiced: boolean;
  invoicedAt?: string | null;
  caretaker?: string;
  contractor1?: string;
  contractor2?: string;
  actualHours: number | string;
  actualKm: number | string;
  hourlyCost: number | string;
}

export interface RealizationSummary {
  paidServices: number;
  installations: number;
  revenue: number;
  freePotential: number;
  freeCost: number;
  grandTotal: number;
  /**
   * Kubełki pieniędzy w starym kształcie: `service` = płatne prace inne niż montaż,
   * `installation` = płatne montaże, `warranty` = wszystko bezpłatne (gwarancja + darmowe).
   */
  counts: { service: number; warranty: number; installation: number };
  /** Rozbicie po nowych wymiarach; brak pola = starszy backend. */
  byWorkType?: Record<RealizationWorkType, number>;
  byBilling?: Record<RealizationBilling, number>;
  uninvoicedCount: number;
  months: { month: number; revenue: number; loss: number }[];
}

/**
 * `source` — filtr pochodzenia, `protocol` — filtr obecności protokołu
 * (oba opcjonalne; starszy backend je ignoruje).
 */
export async function getRealizations(
  year: number,
  month: number,
  opts?: { source?: "calendar" | "manual"; protocol?: "with" | "without" }
) {
  const params = new URLSearchParams({ year: String(year), month: String(month) });
  if (opts?.source) params.set("source", opts.source);
  if (opts?.protocol) params.set("protocol", opts.protocol);
  return request<ApiResponse<Realization[]>>(`/realizations?${params.toString()}`);
}

/** Nazwiska aktywnych techników (podpowiedzi formularza realizacji) — klucz Realizacji. */
export async function getRealizationTechnicianNames() {
  return request<ApiResponse<string[]>>("/realizations/technician-names");
}

export async function getRealizationSummary(year: number, month: number) {
  return request<ApiResponse<RealizationSummary>>(
    `/realizations/summary?year=${year}&month=${month}`
  );
}

/**
 * Adres biura dla znacznika na mapie. Lekki odczyt dla każdego zalogowanego —
 * pełne ustawienia firmy (`/admin/company/settings`) wymagają admina.
 */
export async function getCompanyOffice() {
  return request<ApiResponse<CompanyOffice>>("/company/office");
}

/**
 * Dystans i przewidywany czas dojazdu z biura do obiektu. `null` = starszy backend
 * bez tej trasy albo błąd sieci — pole „Dojazd” jest informacyjne i nie może niczego blokować.
 */
export async function getCompanyTravel(objectId: number): Promise<CompanyTravel | null> {
  try {
    const res = await request<ApiResponse<CompanyTravel>>(`/company/travel?objectId=${objectId}`);
    return res.data ?? null;
  } catch {
    return null;
  }
}

/**
 * Dojazd dla wielu obiektów naraz — dymki kalendarza pytają o cały widok jednym zapytaniem.
 * Pusta tablica = starszy backend bez trybu zbiorczego albo błąd; wołający ponowi przy
 * następnym odświeżeniu widoku.
 */
export async function getCompanyTravelBatch(objectIds: number[]): Promise<CompanyTravel[]> {
  if (objectIds.length === 0) return [];
  // Backend przyjmuje 200 id na raz (COMPANY_TRAVEL_BATCH_LIMIT) — dzielimy, żeby wołający
  // nie musiał pilnować limitu.
  const chunks: number[][] = [];
  for (let i = 0; i < objectIds.length; i += 200) chunks.push(objectIds.slice(i, i + 200));
  try {
    const results = await Promise.all(
      chunks.map((chunk) =>
        request<ApiResponse<CompanyTravel[]>>(`/company/travel?objectIds=${chunk.join(",")}`)
      )
    );
    return results.flatMap((r) => r.data ?? []);
  } catch {
    return [];
  }
}

export async function createRealization(data: RealizationInput) {
  return request<ApiResponse<Realization>>("/realizations", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateRealization(
  id: number,
  data: RealizationInput,
  // Backend wymaga optymistycznej blokady: znacznik updatedAt wersji, którą
  // użytkownik miał na ekranie (bez niego PUT kończy się 428).
  expectedUpdatedAt: string
) {
  return request<ApiResponse<Realization>>(`/realizations/${id}`, {
    method: "PUT",
    body: JSON.stringify({ ...data, expectedUpdatedAt }),
  });
}

export async function deleteRealization(id: number) {
  return request<ApiResponse<null>>(`/realizations/${id}`, {
    method: "DELETE",
  });
}

/**
 * Tworzy protokół dla pojedynczej realizacji (starsze wpisy bez protokołu).
 * 409 „Realizacja ma już protokół” trafia do `request` jako wyjątek.
 */
export async function createRealizationProtocol(id: number) {
  return request<ApiResponse<{ protocol: RealizationProtocol }>>(
    `/realizations/${id}/protocol`,
    { method: "POST" }
  );
}

// ---------------------------------------------------------------------------
// Technicy (serwisanci) — słownik wykonawców dla realizacji
// ---------------------------------------------------------------------------

export type TechnicianType = "internal" | "external";

/** Technik w słowniku Cennika (`GET /pricelist/technicians`). */
export type PriceListTechnician = Pick<
  Technician,
  "id" | "firstName" | "lastName" | "company" | "active" | "priceListId"
>;

export interface Technician {
  id: number;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  company: string | null;
  nip: string | null;
  type: TechnicianType;
  notes: string | null;
  active: boolean;
  /** Cennik przypisany technikowi; null = korzysta z cennika głównego. */
  priceListId: number | null;
  /** Ta sama osoba w kartotece kadrowej; null = technik spoza listy płac. */
  employeeId: number | null;
  /** Nazwisko z Kadr doklejane przez API (null = brak powiązania). */
  employeeName?: string | null;
  /** Baza technika: miasto (geokodowane) albo pinezka; null = brak bazy (wtedy base_* = null). */
  baseKind: TechnicianBaseKind | null;
  /** Czytelna etykieta bazy — miasto („Kielce”) albo adres z pinezki. */
  baseLabel: string | null;
  baseLat: number | null;
  baseLng: number | null;
  /** Zakres obszaru — kody województw z `@/lib/voivodeships` (`properties.nazwa` GeoJSON). */
  regions: string[];
  createdAt: string;
  updatedAt: string;
}

export type TechnicianBaseKind = "city" | "pin";

export interface TechnicianInput {
  firstName: string;
  lastName: string;
  phone?: string;
  email?: string;
  company?: string;
  nip?: string;
  type: TechnicianType;
  notes?: string;
  active?: boolean;
  /** null / brak = cennik główny. */
  priceListId?: number | null;
  /** Powiązanie z kartoteką kadrową; null czyści powiązanie. */
  employeeId?: number | null;
  /** Brak bazy = baseKind null (backend zeruje wszystkie base_*); baseKind wymaga lat+lng. */
  baseKind?: TechnicianBaseKind | null;
  baseLabel?: string | null;
  baseLat?: number | null;
  baseLng?: number | null;
  /** Kody województw; duplikaty i nieznane kody backend odrzuca/zdejmuje. */
  regions?: string[];
}

/** Wynik `GET /technicians/geocode` — `voivodeship` = kod z listy albo null. */
export interface TechnicianGeocodeResult {
  label: string;
  lat: number;
  lng: number;
  voivodeship: string | null;
}

/** Wynik `GET /technicians/reverse`. */
export interface TechnicianReverseResult {
  label: string;
  voivodeship: string | null;
}

/** Geokodowanie miasta bazy po stronie serwera (Nominatim + cache). */
export async function geocodeTechnicianBase(q: string) {
  return request<ApiResponse<TechnicianGeocodeResult | null>>(
    `/technicians/geocode?q=${encodeURIComponent(q)}`
  );
}

/** Adres pinezki bazy (reverse geocoding po stronie serwera). */
export async function reverseTechnicianBase(lat: number, lng: number) {
  return request<ApiResponse<TechnicianReverseResult | null>>(
    `/technicians/reverse?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`
  );
}

/** Czas dojazdu baza → obiekt (Etap 3): OSRM albo szacunek z linii prostej („straight”). */
export interface TechnicianTravelItem {
  technicianId: number;
  minutes: number;
  km: number;
  source: "osrm" | "straight";
}

/**
 * `GET /technicians/travel` — GET, bo to odczyt (wystarcza `technical/kalendarz: view`).
 * `pending: true` = backend nie zdążył w budżecie, liczy w tle — warto zapytać ponownie.
 */
export async function getTechnicianTravel(lat: number, lng: number, ids?: readonly number[]) {
  const q = `lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`;
  return request<ApiResponse<TechnicianTravelItem[]> & { pending?: boolean }>(
    `/technicians/travel?${q}${ids?.length ? `&ids=${ids.join(",")}` : ""}`
  );
}

export async function getTechnicians(onlyActive = false) {
  return request<ApiResponse<Technician[]>>(
    `/technicians${onlyActive ? "?active=true" : ""}`
  );
}

export async function createTechnician(data: TechnicianInput) {
  return request<ApiResponse<Technician>>("/technicians", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateTechnician(id: number, data: TechnicianInput) {
  return request<ApiResponse<Technician>>(`/technicians/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteTechnician(id: number) {
  return request<ApiResponse<null>>(`/technicians/${id}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// Handlowcy (opiekunowie kontrahentów i obiektów)
// ---------------------------------------------------------------------------

export interface Salesperson {
  id: number;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  region: string | null;
  /** Ile handlowiec kosztuje firmę miesięcznie. null = nieuzupełniony. */
  monthlyCost: number | null;
  /** Prowizja w % od przychodu portfela (0–100). null = brak prowizji. */
  commissionRate: number | null;
  /**
   * Ta sama osoba w kartotece kadrowej; null = handlowiec spoza listy płac.
   * Gdy jest ustawiona, koszt własny bierze się z wypłat, a `monthlyCost`
   * jest ignorowany — inaczej ten sam człowiek kosztowałby firmę dwa razy.
   */
  employeeId: number | null;
  /** Nazwisko z Kadr doklejane przez API (null = brak powiązania). */
  employeeName?: string | null;
  /**
   * Konto użytkownika tej osoby — po nim działa „Moje / Wszyscy" i filtr
   * `salespersonId=me`. null = handlowiec bez konta w systemie.
   */
  userId?: number | null;
  /** Dane konta doklejane przez API (null = brak powiązania). */
  userEmail?: string | null;
  userDisplayName?: string | null;
  notes: string | null;
  active: boolean;
  /** Liczone przez API: ilu kontrahentów i ile obiektów prowadzi. */
  contractorsCount?: number;
  objectsCount?: number;
  /**
   * Portfel handlowca: obiekty przypisane wprost ORAZ odziedziczone po kontrahencie —
   * ta sama reguła, co na liście obiektów i w Analityce.
   */
  objectsMonthlyValue?: number;
  objectsMonthlyCost?: number;
  objectsSetupCost?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SalespersonInput {
  firstName: string;
  lastName: string;
  phone?: string;
  email?: string;
  region?: string;
  /** Koszt miesięczny handlowca; null czyści wartość. */
  monthlyCost?: number | null;
  /** Prowizja w % (0–100); null czyści wartość. Backend odrzuca spoza zakresu. */
  commissionRate?: number | null;
  /** Powiązanie z kartoteką kadrową; null czyści powiązanie. */
  employeeId?: number | null;
  /**
   * Konto użytkownika handlowca; null odpina. Backend odrzuca konto już
   * przypięte do innego handlowca (409) — jedno konto = jeden portfel.
   */
  userId?: number | null;
  notes?: string;
  active?: boolean;
}

/** Skrót handlowca dołączany do kontrahenta i obiektu. */
export interface SalespersonRef {
  id: number;
  firstName: string;
  lastName: string;
  active: boolean;
  /** Tylko przy obiekcie: true = handlowiec odziedziczony po kontrahencie. */
  inherited?: boolean;
}

export function salespersonName(
  s: SalespersonRef | Salesperson | SalespersonCatalogEntry | null | undefined
): string {
  if (!s) return "—";
  return `${s.firstName} ${s.lastName}`.trim();
}

/** Słownik handlowców (`GET /salespeople/catalog`) — same nazwiska, bez prowizji i portfela. */
export interface SalespersonCatalogEntry {
  id: number;
  firstName: string;
  lastName: string;
  active: boolean;
  userId: number | null;
}

/**
 * Lista handlowców do selectów i filtrów. Pełne `getSalespeople()` (prowizje,
 * koszt, portfel) jest wyłącznie dla zakładki „Handlowcy” (klucz `handlowcy`).
 */
export async function getSalespeopleCatalog(onlyActive = false) {
  return request<ApiResponse<SalespersonCatalogEntry[]>>(
    `/salespeople/catalog${onlyActive ? "?active=true" : ""}`
  );
}

export async function getSalespeople(onlyActive = false) {
  return request<ApiResponse<Salesperson[]>>(
    `/salespeople${onlyActive ? "?active=true" : ""}`
  );
}

export async function createSalesperson(data: SalespersonInput) {
  return request<ApiResponse<Salesperson>>("/salespeople", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateSalesperson(id: number, data: Partial<SalespersonInput>) {
  return request<ApiResponse<Salesperson>>(`/salespeople/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteSalesperson(id: number) {
  return request<ApiResponse<null>>(`/salespeople/${id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Spółki grupy (słownik wspólny z kadrami)
// ---------------------------------------------------------------------------

export interface Company {
  id: number;
  /** Skrót używany w kadrach („ALFA S”, „GUARD 21”) — klucz zgodności z arkuszem WYNAGRODZENIA. */
  name: string;
  fullName: string | null;
  nip: string | null;
  // Dane z wykazu VAT MF (uzupełniane wyszukiwarką po NIP).
  regon: string | null;
  krs: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  vatStatus: string | null;
  vatCheckedAt: string | null;
  notes: string | null;
  active: boolean;
  // Nadpisania narzutów składek pracodawcy dla tej spółki. NULL = bierzemy
  // wartość globalną z Ustawień firmy (Administracja → Firma → Składki pracodawcy).
  employerMarkupUop: number | null;
  employerMarkupZlecenieZua: number | null;
  employerMarkupZlecenieZza: number | null;
  // --- Dane do umów (moduł „Drafty umów”) ---
  /** Kod do numeracji umów, np. „ZDW” → numer `12/ZDW/2026`. */
  contractCode: string | null;
  /** Nazwa używana W TREŚCI umowy — `fullName` jest z KRS, czyli wersalikami. */
  contractName: string | null;
  /** Reprezentant w dopełniaczu: „Sławomira Jaworskiego - Prezesa Zarządu”. */
  representativeLine: string | null;
  /** Kapitał zakładowy jako gotowy tekst do umowy: „50 000,00 zł”. */
  shareCapital: string | null;
  /** Liczone przez API. */
  objectsCount?: number;
  objectsMonthlyValue?: number;
  /** Ile umów w kadrach wskazuje na tę spółkę (po nazwie). */
  contractsCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyInput {
  name: string;
  fullName?: string;
  nip?: string;
  regon?: string;
  krs?: string;
  address?: string;
  postalCode?: string;
  city?: string;
  vatStatus?: string;
  vatCheckedAt?: string;
  notes?: string;
  active?: boolean;
  /** null = wyczyść nadpisanie i wróć do wartości globalnej. */
  employerMarkupUop?: number | null;
  employerMarkupZlecenieZua?: number | null;
  employerMarkupZlecenieZza?: number | null;
  // --- Dane do umów (sekcja „Dane do umów” w formularzu spółki) ---
  contractCode?: string | null;
  contractName?: string | null;
  representativeLine?: string | null;
  shareCapital?: string | null;
}

/** Skrót spółki dołączany do obiektu. */
export interface CompanyRef {
  id: number;
  name: string;
  active: boolean;
}

export async function getCompanies(onlyActive = false) {
  return request<ApiResponse<Company[]>>(`/companies${onlyActive ? "?active=true" : ""}`);
}

export async function createCompany(data: CompanyInput) {
  return request<ApiResponse<Company>>("/companies", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateCompany(id: number, data: Partial<CompanyInput>) {
  return request<ApiResponse<Company>>(`/companies/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

/** Sprawdzenie spółki w wykazie VAT MF po jej NIP-ie i zapis pobranych danych. */
export async function lookupCompanyInMf(id: number, refresh = false) {
  return request<ApiResponse<Company> & { message?: string }>(
    `/companies/${id}/lookup${refresh ? "?refresh=1" : ""}`,
    { method: "POST" }
  );
}

export async function deleteCompany(id: number) {
  return request<ApiResponse<null>>(`/companies/${id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Cennik usług serwisowych
// ---------------------------------------------------------------------------

/**
 * Rodzaj pozycji cennika. Materiały dopasowują się do pozycji protokołu przy
 * automatycznym wyliczaniu realizacji, usługi dają stawkę RBH / KM.
 * Starszy backend nie zwraca `kind` — UI traktuje brak jako „usługa".
 */
export type PriceItemKind = "service" | "material";

/** Rodzaj pozycji z bezpiecznym domyślnym („usługa"), gdy backend go nie zwraca. */
export const priceItemKind = (item: { kind?: string | null }): PriceItemKind =>
  item.kind === "material" ? "material" : "service";

export const PRICE_ITEM_KIND_LABEL: Record<PriceItemKind, string> = {
  service: "Usługa",
  material: "Materiał",
};

export interface PriceItem {
  id: number;
  /** Cennik, do którego należy pozycja. */
  priceListId: number;
  name: string;
  unit: string;
  price: number;
  position: number;
  active: boolean;
  /** Brak pola = starszy backend (czytaj przez `priceItemKind`). */
  kind?: PriceItemKind;
  createdAt: string;
  updatedAt: string;
}

export interface PriceItemInput {
  name: string;
  unit: string;
  price: number | string;
  position?: number;
  active?: boolean;
  /** Pomijane przez starszy backend — bezpieczne do wysłania zawsze. */
  kind?: PriceItemKind;
  /** Brak = cennik główny (POST) / bez zmiany (PUT). */
  priceListId?: number;
}

/** Cennik (grupa pozycji) wraz z licznikami z `GET /pricelist/lists`. */
export interface PriceListGroup {
  id: number;
  name: string;
  description: string;
  /** Cennik główny — dokładnie jeden w bazie. */
  isDefault: boolean;
  active: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
  technicianCount: number;
}

export interface PriceListGroupInput {
  name: string;
  description?: string;
  active?: boolean;
  position?: number;
}

/** Bez `listId` backend zwraca pozycje cennika głównego (zgodność wsteczna). */
/**
 * Pozycje cennika. `kind` zawęża wynik po stronie backendu (usługi / materiały);
 * starszy backend parametr ignoruje, więc filtr trzeba i tak zastosować w UI.
 */
export async function getPriceList(listId?: number, kind?: PriceItemKind) {
  const qs = new URLSearchParams();
  if (listId) qs.set("listId", String(listId));
  if (kind) qs.set("kind", kind);
  const q = qs.toString();
  return request<ApiResponse<PriceItem[]>>(`/pricelist${q ? `?${q}` : ""}`);
}

/** Cenniki: CRUD grup, cennik główny, duplikacja, przypisania, kopiowanie pozycji. */
export const priceListsApi = {
  list: () => request<ApiResponse<PriceListGroup[]>>("/pricelist/lists"),

  create: (data: PriceListGroupInput) =>
    request<ApiResponse<PriceListGroup>>("/pricelist/lists", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  update: (id: number, data: PriceListGroupInput) =>
    request<ApiResponse<PriceListGroup>>(`/pricelist/lists/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  /** `force` przenosi pozycje do cennika głównego i zdejmuje przypisania techników. */
  remove: (id: number, force = false) =>
    request<ApiResponse<null>>(
      `/pricelist/lists/${id}${force ? "?force=1" : ""}`,
      { method: "DELETE" }
    ),

  setDefault: (id: number) =>
    request<ApiResponse<PriceListGroup>>(`/pricelist/lists/${id}/default`, {
      method: "POST",
    }),

  duplicate: (id: number, data?: { name?: string; description?: string }) =>
    request<ApiResponse<PriceListGroup>>(`/pricelist/lists/${id}/duplicate`, {
      method: "POST",
      body: JSON.stringify(data ?? {}),
    }),

  technicians: (id: number) =>
    request<ApiResponse<Technician[]>>(`/pricelist/lists/${id}/technicians`),

  /** Słownik techników pod kluczem Cennika (bez danych kontaktowych). */
  allTechnicians: () => request<ApiResponse<PriceListTechnician[]>>("/pricelist/technicians"),

  /** Ustawia dokładny zbiór techników korzystających z cennika. */
  setTechnicians: (id: number, technicianIds: number[]) =>
    request<ApiResponse<Technician[]>>(`/pricelist/lists/${id}/technicians`, {
      method: "PUT",
      body: JSON.stringify({ technicianIds }),
    }),

  /** Kopiuje pozycje (wszystkie lub wskazane) do innego cennika. */
  copyItems: (fromListId: number, toListId: number, itemIds?: number[]) =>
    request<ApiResponse<PriceItem[]>>("/pricelist/copy", {
      method: "POST",
      body: JSON.stringify({ fromListId, toListId, itemIds }),
    }),
};

export async function createPriceItem(data: PriceItemInput) {
  return request<ApiResponse<PriceItem>>("/pricelist", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updatePriceItem(id: number, data: PriceItemInput) {
  return request<ApiResponse<PriceItem>>(`/pricelist/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deletePriceItem(id: number) {
  return request<ApiResponse<null>>(`/pricelist/${id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Szablony kamer (standardowe modele kamer i ich parametry)
// ---------------------------------------------------------------------------

export type CameraModelType = "bullet" | "dome" | "ptz" | "pano" | "lpr";

export interface CameraModel {
  id: number;
  name: string;
  manufacturer: string;
  type: CameraModelType;
  resolution: string;
  lens: string;
  irRange: string;
  power: string;
  interface: string;
  protocol: string;
  fov: number;
  range: number;
  height: number;
  color: string;
  notes: string;
  position: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CameraModelInput {
  name: string;
  manufacturer?: string;
  type?: CameraModelType;
  resolution?: string;
  lens?: string;
  irRange?: string;
  power?: string;
  interface?: string;
  protocol?: string;
  fov?: number | string;
  range?: number | string;
  height?: number | string;
  color?: string;
  notes?: string;
  position?: number;
  active?: boolean;
}

export async function getCameraModels() {
  return request<ApiResponse<CameraModel[]>>("/camera-models");
}

export async function createCameraModel(data: CameraModelInput) {
  return request<ApiResponse<CameraModel>>("/camera-models", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateCameraModel(id: number, data: CameraModelInput) {
  return request<ApiResponse<CameraModel>>(`/camera-models/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteCameraModel(id: number) {
  return request<ApiResponse<null>>(`/camera-models/${id}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// Protokoły końcowe (generowane automatycznie z realizacji)
// ---------------------------------------------------------------------------

export type ProtocolWorkType = "serwis" | "montaz" | "wizja" | "inne";

export interface ProtocolItem {
  name: string;
  serial: string;
  unit: string;
  qty: string;
}

export interface Protocol {
  id: number;
  realizationId: number;
  number: string;
  workDate: string;
  workType: ProtocolWorkType;
  actualHours: number;
  actualKm: number;
  contractor: string | null;
  salesperson: string | null;
  clientName: string | null;
  clientNip: string | null;
  clientCity: string | null;
  installationAddress: string | null;
  contact: string | null;
  activities: string | null;
  items: ProtocolItem[];
  status: "draft" | "final";
  signaturePng?: string | null;
  signerName?: string | null;
  signedAt?: string | null;
  contentHash?: string | null;
  site?: string | null; // obiekt z powiązanej realizacji
  kind?: RealizationKind | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProtocolInput {
  workDate: string;
  workType: ProtocolWorkType;
  actualHours: number | string;
  actualKm: number | string;
  contractor?: string;
  salesperson?: string;
  clientName?: string;
  clientNip?: string;
  clientCity?: string;
  installationAddress?: string;
  contact?: string;
  activities?: string;
  items: ProtocolItem[];
  status: "draft" | "final";
}

export async function getProtocols(year?: number, month?: number, opts?: { q?: string; limit?: number }) {
  const params = new URLSearchParams();
  if (year) params.set("year", String(year));
  if (month) params.set("month", String(month));
  if (opts?.q) params.set("q", opts.q);
  if (opts?.limit) params.set("limit", String(opts.limit));
  const query = params.toString();
  return request<ApiResponse<Protocol[]>>(
    `/protocols${query ? `?${query}` : ""}`
  );
}

export async function syncProtocols() {
  return request<ApiResponse<{ created: number }>>("/protocols/sync", {
    method: "POST",
  });
}

/**
 * Zapis protokołu z biura. `expectedUpdatedAt` to znacznik wersji dokumentu,
 * który dialog miał wczytany — bez niego zapis po cichu nadpisywał to, co
 * technik wpisał u klienta minutę wcześniej (backend odpowiada wtedy 409).
 */
export async function updateProtocol(
  id: number,
  data: ProtocolInput,
  expectedUpdatedAt?: string
) {
  return request<ApiResponse<Protocol>>(`/protocols/${id}`, {
    method: "PUT",
    body: JSON.stringify({ ...data, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) }),
  });
}

export async function deleteProtocol(id: number) {
  return request<ApiResponse<null>>(`/protocols/${id}`, { method: "DELETE" });
}

// --- Uzupełnianie protokołu z danych, które system już zna ------------------
// Backend: src/lib/protocol-prefill.ts (wydarzenie → obiekt → kontrahent → cennik).
// Podgląd nic nie zapisuje; zapis obejmuje wyłącznie wskazane pola. Protokół
// podpisany albo zatwierdzony → 400 (przycisk jest wtedy ukryty).

/** Pola protokołu objęte uzupełnianiem (kolejność = kolejność w dialogu). */
export const PROTOCOL_PREFILL_FIELDS = [
  "workDate",
  "workType",
  "actualHours",
  "actualKm",
  "contractor",
  "salesperson",
  "clientName",
  "clientNip",
  "clientCity",
  "installationAddress",
  "contact",
  "activities",
  "items",
] as const;
export type ProtocolPrefillField = (typeof PROTOCOL_PREFILL_FIELDS)[number];

/** Kształt jak `AutofillSuggestion` w realizacjach — ta sama konwencja pól. */
export interface ProtocolSuggestion {
  field: ProtocolPrefillField | string;
  label: string;
  current: string | number | null;
  suggested: string | number;
  /** „kalendarz" | „obiekt" | „kontrahent" | „cennik" | „realizacja". */
  source: string;
  detail: string;
  /** true = pole puste, można podstawić bez pytania; false = nadpisze wartość albo jest szacunkiem. */
  confident: boolean;
  /** true = wartość szacowana (norma dnia dla wydarzenia całodniowego) — zawsze do potwierdzenia. */
  assumed?: boolean;
}

export interface ProtocolPrefillContext {
  realizationId: number;
  event: { id: number; type: string; title: string; startAt: string } | null;
  object: { id: number; name: string } | null;
  contractor: { id: number; name: string } | null;
  priceList: { id: number; name: string; via: "technik" | "domyślny"; technician: string | null } | null;
  materialCount: number;
}

export interface ProtocolPrefillPreview {
  suggestions: ProtocolSuggestion[];
  context: ProtocolPrefillContext | null;
}

export interface ProtocolPrefillApplied extends Protocol {
  applied: string[];
  skipped: { field: string; reason: string }[];
}

export const protocolPrefillApi = {
  /** Podgląd sugestii „obecnie → proponowane" — bez zapisu. */
  async preview(id: number): Promise<ProtocolPrefillPreview> {
    const r = await request<ApiResponse<ProtocolPrefillPreview>>(`/protocols/${id}/prefill`);
    const d = r.data;
    return {
      suggestions: Array.isArray(d?.suggestions) ? d.suggestions : [],
      context: d?.context ?? null,
    };
  },

  /** Zapisuje wskazane pola i zwraca zaktualizowany protokół. */
  async apply(id: number, fields: string[]): Promise<ProtocolPrefillApplied> {
    const r = await request<ApiResponse<ProtocolPrefillApplied>>(`/protocols/${id}/prefill`, {
      method: "POST",
      body: JSON.stringify({ fields }),
    });
    return r.data as ProtocolPrefillApplied;
  },
};

// ---------------------------------------------------------------------------
// Usługi — katalog robocizny i abonamentów dla ofert (koszt własny + cena).
// Osobny byt od Cennika (`priceListsApi`), który obsługuje wyceny powykonawcze
// i nie zna kosztów.
// ---------------------------------------------------------------------------

export const SERVICE_CATEGORIES = [
  "montaz",
  "uruchomienie",
  "konfiguracja",
  "serwis",
  "projekt",
  "abonament",
  "inne",
] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

export const SERVICE_SYSTEMS = [
  "cctv",
  "sswin",
  "kd",
  "ppoz",
  "sieci",
  "inne",
] as const;
export type ServiceSystem = (typeof SERVICE_SYSTEMS)[number];

export interface Service {
  id: number;
  name: string;
  category: ServiceCategory;
  /** null = usługa uniwersalna, niezwiązana z konkretnym systemem. */
  system: ServiceSystem | null;
  unit: string;
  /** Koszt własny netto (robocizna). */
  cost: number;
  /** Cena sprzedaży netto. */
  price: number;
  description: string | null;
  active: boolean;
  position: number;
  /** Login (email) osoby, która założyła pozycję katalogu. */
  createdBy: string | null;
  /** Login (email) osoby, która ostatnia zapisała pozycję. */
  updatedBy: string | null;
  /**
   * Kiedy ostatnio zmieniła się stawka — `cost` albo `price` (nie kiedy
   * ktokolwiek dotknął rekordu; od tego jest `updatedAt`). null = nie wiadomo,
   * co reguła z `lib/price-age.ts` traktuje jak stawkę przeterminowaną.
   */
  priceUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Nazwa autora rozwiązana przez backend; surowy login, gdy konta już nie ma. */
  createdByLabel?: string | null;
  /** Nazwa ostatniego edytora — jak `createdByLabel`. */
  updatedByLabel?: string | null;
  // --- wyliczane przez backend (src/lib/margin.ts) ---
  marginAmount: number | null;
  marginPct: number | null;
  markupPct: number | null;
}

export interface ServiceInput {
  name: string;
  category: ServiceCategory;
  system?: ServiceSystem | "";
  unit: string;
  cost?: number | string;
  price?: number | string;
  description?: string;
  active?: boolean;
  position?: number;
}

export const servicesApi = {
  async list(opts: {
    includeInactive?: boolean;
    category?: ServiceCategory;
    system?: ServiceSystem;
  } = {}) {
    const params = new URLSearchParams();
    if (opts.includeInactive) params.set("includeInactive", "1");
    if (opts.category) params.set("category", opts.category);
    if (opts.system) params.set("system", opts.system);
    const q = params.toString();
    return request<ApiResponse<Service[]>>(`/services${q ? `?${q}` : ""}`);
  },

  async create(data: ServiceInput) {
    return request<ApiResponse<Service>>("/services", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** PUT = pełna podmiana pozycji (backend waliduje komplet pól). */
  async update(id: number, data: ServiceInput) {
    return request<ApiResponse<Service>>(`/services/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  /** DELETE = archiwizacja (active=false); oferty nadal wskazują na tę pozycję. */
  async archive(id: number) {
    return request<ApiResponse<null>>(`/services/${id}`, { method: "DELETE" });
  },

  /** „Cena aktualna — potwierdź”: odświeża datę stawki bez zmiany kwot (wpis w dzienniku). */
  async confirmPrice(id: number) {
    return request<ApiResponse<Service>>(`/services/${id}/confirm-price`, { method: "POST" });
  },
};

// ---------------------------------------------------------------------------
// Oferty — dokument handlowy dla klienta (inny byt niż „Wyceny" niżej, które są
// powykonawcze). Model i słownik pojęć: src/db/schema.ts, sekcja OFERTY.
//
// UWAGA: pola kosztowe (`unitCost`, `lineCost`, `oneTimeCost`, `monthlyCost`,
// `margin`, `belowMinMargin`) backend WYCINA z odpowiedzi użytkownikom bez
// uprawnienia `technical/oferty-koszty` — dlatego są opcjonalne w typach.
// ---------------------------------------------------------------------------

export const OFFER_KINDS = ["rozbudowa", "montaz", "serwis"] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

/**
 * „superseded” (bughunt O1) jest WYLICZANY przez backend: wysłana wersja, dla której
 * w rodzinie jest nowsza wersja WYSŁANA albo ZAAKCEPTOWANA (retest R3/R4: sam szkic
 * i wersja odrzucona nie zastępują). W bazie dalej stoi `sent`.
 */
export const OFFER_STATUSES = ["draft", "sent", "accepted", "rejected", "expired", "superseded"] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const OFFER_LEASE_MODES = ["none", "y1", "y2", "custom"] as const;
export type OfferLeaseMode = (typeof OFFER_LEASE_MODES)[number];

/** Lustro `OFFER_SECTION_CATEGORIES` z `src/db/schema.ts` (Faza 2: + wideorecepcja, ofi, gi). */
export const OFFER_SECTION_CATEGORIES = [
  "cctv",
  "sswin",
  "kd",
  "wideoweryfikacja",
  "wideorecepcja",
  "ofi",
  "gi",
  "abonament",
  "inne",
] as const;
export type OfferSectionCategory = (typeof OFFER_SECTION_CATEGORIES)[number];

export const OFFER_ITEM_SOURCES = ["warehouse", "service", "manual"] as const;
export type OfferItemSource = (typeof OFFER_ITEM_SOURCES)[number];

export const OFFER_ITEM_KINDS = ["material", "labour", "subscription", "other"] as const;
export type OfferItemKind = (typeof OFFER_ITEM_KINDS)[number];

export const OFFER_ITEM_BILLINGS = ["one_time", "monthly"] as const;
export type OfferItemBilling = (typeof OFFER_ITEM_BILLINGS)[number];

export const OFFER_PACKAGE_MODES = ["parametric", "fixed"] as const;
export type OfferPackageMode = (typeof OFFER_PACKAGE_MODES)[number];

export const OFFER_QTY_ROUNDINGS = ["none", "up"] as const;
export type OfferQtyRounding = (typeof OFFER_QTY_ROUNDINGS)[number];

export interface Offer {
  id: number;
  number: string;
  parentId: number | null;
  version: number;
  date: string;
  validUntil: string | null;
  sentAt: string | null;
  kind: OfferKind;
  status: OfferStatus;
  contractorId: number | null;
  clientName: string;
  clientNip: string;
  objectId: number | null;
  site: string;
  address: string;
  salespersonId: number | null;
  companyId: number | null;
  discountPct: number;
  /** Przewidywany czas kontraktu (mies.) — okres, na którym liczy się marża. */
  contractMonths: number | null;
  leaseMode: OfferLeaseMode;
  leaseMonths: number | null;
  leaseAnnualRate: number | null;
  leaseIncludeLabour: boolean;
  orderId: number | null;
  /** Szansa sprzedaży, z której powstała oferta (null = oferta bez szansy). */
  leadId?: number | null;
  /** Tytuł tej szansy — rozwiązany przez backend (lista i szczegóły oferty). */
  leadTitle?: string | null;
  /** Etap tej szansy (tylko szczegóły oferty) — po co podpowiadać „wygrana”, gdy już jest. */
  leadStage?: LeadStage | null;
  /**
   * Czemu akceptacja nie założy zlecenia (prospekt bez klienta, szansa z istniejącym
   * zleceniem) — ten sam komunikat, co 400/409 z `POST /offers/:id/accept`. Tylko szczegóły.
   */
  acceptBlocker?: string | null;
  warehouseDocId: number | null;
  /** Uwagi wewnętrzne — nie wychodzą do klienta. */
  notes: string | null;
  /** Uwagi dla klienta — drukowane na ofercie (prosty markdown). */
  clientNotes: string | null;
  /** Token linku dla klienta; null = oferta nieudostępniona. */
  shareToken: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** Liczba miesięcy wynikająca z trybu dzierżawy (12 / 24 / własna). */
  leaseMonthsEffective?: number | null;
  /** Kto wykonał ofertę: handlowiec prowadzący, a bez niego autor dokumentu. */
  preparedBy?: string | null;
  /**
   * O1 / R3–R4: najnowsza wersja rodziny, która zastąpiła tę wysłaną (status `superseded`).
   * Zastępuje WYŁĄCZNIE nowsza wersja wysłana albo zaakceptowana — sam szkic ani wersja
   * odrzucona nie.
   */
  supersededBy?: { id: number; number: string } | null;
  /** R3: zaakceptowana INNA wersja rodziny — ta da się wysłać jako korekta, ale nie zaakceptować. Tylko szczegóły. */
  familyAccepted?: { id: number; number: string } | null;
  /** R5: szansa oferty jest w koszu — oferta tylko do odczytu (da się ją odpiąć). Tylko szczegóły. */
  leadInTrash?: boolean;
  /** O9: migawka sprzedawcy z chwili wysłania — wydruk bierze spółkę stąd, gdy jest. */
  sellerSnapshot?: OfferSellerSnapshot | null;
}

/** Dane sprzedawcy zamrożone przy wysłaniu oferty (bughunt O9). */
export interface OfferSellerSnapshot {
  company: {
    name: string;
    fullName: string | null;
    nip: string | null;
    regon: string | null;
    krs: string | null;
    address: string | null;
    postalCode: string | null;
    city: string | null;
  } | null;
  preparedBy: string | null;
  preparedByPublic: string | null;
}

export interface OfferSection {
  id: number;
  offerId: number;
  position: number;
  category: OfferSectionCategory;
  title: string;
  packageId: number | null;
  params: string;
  isOptional: boolean;
  variantGroup: string | null;
  variantSelected: boolean;
  notes: string | null;
}

export interface OfferItem {
  id: number;
  offerId: number;
  sectionId: number;
  position: number;
  source: OfferItemSource;
  warehouseItemId: number | null;
  serviceId: number | null;
  name: string;
  unit: string;
  qty: number;
  kind: OfferItemKind;
  billing: OfferItemBilling;
  unitPrice: number;
  discountPct: number;
  isOptional: boolean;
  lineTotal: number;
  /** O14: cena po rabacie pozycji zaokrąglona do groszy; `lineTotal = round2(effectiveUnitPrice × qty)`. */
  effectiveUnitPrice?: number;
  /** Stan magazynowy towaru; null dla pozycji nietowarowych. */
  stock: number | null;
  /** Aktualna cena w kartotece, gdy odjechała od migawki. null = zgodna. */
  priceDrift: number | null;
  /**
   * Kiedy w kartotece źródła (towar albo usługa) ostatnio zmieniła się cena.
   * Wiek liczy `lib/price-age.ts` — próg zależy od `source`. null dla pozycji
   * wpisanych ręcznie, bez źródła.
   */
  priceUpdatedAt?: string | null;
  // --- widoczne tylko z uprawnieniem do kosztów ---
  unitCost?: number | null;
  lineCost?: number | null;
}

/**
 * Pozycja, którą ruszy „Aktualizuj" — ceny „przed" i „po" wprost z backendu,
 * żeby modal pokazywał dokładnie to, co zapisze zatwierdzenie.
 */
export interface OfferRepriceChange {
  itemId: number;
  sectionTitle: string;
  name: string;
  unit: string;
  qty: number;
  oldUnitPrice: number;
  newUnitPrice: number;
  /** Widoczne tylko z uprawnieniem do kosztów. */
  oldUnitCost?: number | null;
  newUnitCost?: number | null;
}

export interface OfferMargin {
  amount: number;
  marginPct: number;
  markupPct: number;
}

export interface OfferTotals {
  oneTimePrice: number;
  monthlyPrice: number;
  leaseBase: number;
  leaseMonthly: number;
  equipmentValue: number;
  oneTimePayable: number;
  /** Rata i abonament PO rabacie — te liczby sumują się do `monthlyTotal`. */
  leaseMonthlyNet: number;
  monthlyPriceNet: number;
  monthlyTotal: number;
  /** Opcje dodatkowe, rozdzielone na strumienie (poza kwotą do zapłaty). */
  optionsOneTime: number;
  optionsMonthly: number;
  /** Okres, na którym liczona jest marża: czas kontraktu, dzierżawy albo 12 mies. */
  marginHorizonMonths: number;
  /** Skąd wziął się ten okres — ekran ma powiedzieć wprost, czym jest liczba. */
  horizonSource?: "contract" | "lease" | "default";
  horizonRevenue: number;
  // --- widoczne tylko z uprawnieniem do kosztów ---
  /** Koszt wdrożenia: co firma wykłada na starcie (sprzęt + robocizna). */
  oneTimeCost?: number | null;
  oneTimeCostMaterial?: number | null;
  oneTimeCostLabour?: number | null;
  monthlyCost?: number | null;
  /** Koszt w okresie `marginHorizonMonths` — podstawa marży. */
  horizonCost?: number | null;
  margin?: OfferMargin | null;
  belowMinMargin?: boolean;
  /** Stawka prowizji handlowca z oferty (%); null = brak handlowca albo stawki. */
  salesCommissionPct?: number | null;
  /** Prowizja handlowca w kwocie, w okresie `marginHorizonMonths`. */
  salesCommission?: number | null;
  /** Zysk firmy po odjęciu prowizji. */
  companyProfit?: number | null;
  /** Ten zysk jako procent przychodu w okresie. */
  companyProfitPct?: number | null;
  /**
   * O3: część wliczanych pozycji nie ma kosztu — koszt, marża, zysk i prowizja
   * liczone są wtedy WYŁĄCZNIE z pozycji o znanym koszcie.
   */
  marginIncomplete?: boolean;
  /** O3: ile wliczanych pozycji nie ma kosztu. */
  missingCostCount?: number;
  /** O3: przychód w okresie marży z pozycji o znanym koszcie (pełne dane = `horizonRevenue`). */
  marginRevenue?: number;
  /**
   * R8: próg minimalnej marży — `ok`, `below`, `unverified` (marża z pozycji o znanym koszcie
   * spełnia próg, ale część pozycji nie ma kosztu — nie mówimy „OK”), `none` (brak kosztów).
   */
  minMarginCheck?: "ok" | "below" | "unverified" | "none";
}

/** Znacznik zakresu spoza kategorii sekcji — dzierżawa jest parametrem oferty. */
export const OFFER_SCOPE_LEASE = "dzierzawa";

/** Wiersz listy ofert — nagłówek z policzonymi sumami i faktycznym zakresem. */
export interface OfferListRow extends Offer {
  totals: OfferTotals;
  /** Handlowiec prowadzący — rozwiązany na backendzie, bo kartoteka jest za osobnym kluczem. */
  salespersonName?: string | null;
  /** Autor dokumentu: nazwa użytkownika, a gdy konta już nie ma — jego login. */
  createdByLabel?: string | null;
  /**
   * Czego oferta NAPRAWDĘ dotyczy: kategorie sekcji z pozycjami + „abonament"
   * przy pozycjach miesięcznych + „dzierzawa" przy aktywnej dzierżawie.
   * Liczone na backendzie (`scopeOf`), żeby lista i dokument mówiły to samo.
   */
  scope: string[];
}

/** Pełna oferta z sekcjami, pozycjami i sumami. */
export interface OfferDetail {
  offer: Offer;
  sections: OfferSection[];
  items: OfferItem[];
  totals: OfferTotals;
  /** Bloki opisowe doklejone do dokumentu — drukują się pod Uwagami. */
  texts: OfferTextBlock[];
  /** Wypełniane tylko przez akceptację. */
  created?: { orderId: number; orderNumber: string; warehouseDocId: number | null };
}

/**
 * Oferta widziana przez klienta spod linku — lustro białej listy z backendu
 * (`src/routes/offers.ts`). Świadomie NIE zawiera kosztów, marży, uwag
 * wewnętrznych, handlowca, autora ani niewybranych wariantów: te pola nie
 * opuszczają serwera, więc nie ma ich nawet w JSON-ie w narzędziach przeglądarki.
 */
export interface PublicOfferDetail {
  offer: {
    number: string;
    version: number;
    date: string;
    validUntil: string | null;
    kind: OfferKind;
    clientName: string;
    clientNip: string;
    site: string;
    address: string;
    discountPct: number;
    leaseMode: OfferLeaseMode;
    leaseMonthsEffective: number | null;
    preparedBy: string | null;
    clientNotes?: string | null;
  };
  company: {
    name: string;
    fullName: string | null;
    nip: string | null;
    regon: string | null;
    krs: string | null;
    address: string | null;
    postalCode: string | null;
    city: string | null;
  } | null;
  sections: { id: number; title: string; position: number; isOptional: boolean }[];
  items: {
    sectionId: number;
    position: number;
    name: string;
    unit: string;
    qty: number;
    unitPrice: number;
    discountPct: number;
    isOptional: boolean;
    billing: OfferItemBilling;
    lineTotal: number;
    /** O14: cena po rabacie pozycji, zaokrąglona do groszy. */
    effectiveUnitPrice?: number;
  }[];
  texts: { title: string; body: string }[];
  totals: {
    oneTimePayable: number;
    equipmentValue: number;
    leaseMonthly: number;
    leaseMonthlyNet: number;
    monthlyPrice: number;
    monthlyPriceNet: number;
    monthlyTotal: number;
    optionsOneTime: number;
    optionsMonthly: number;
  };
  isExpired: boolean;
}

/**
 * Adres oferty dla klienta.
 *
 * Składany W PRZEGLĄDARCE, bo tylko ona zna adres, którego naprawdę używa
 * człowiek. Serwer widzi origin żądania wewnętrznego: w dev vite proxuje `/api`
 * na `localhost:4001` z `changeOrigin`, a na produkcji przed aplikacją stoi
 * reverse proxy — w obu przypadkach wyszedłby link działający tylko lokalnie.
 */
export function offerShareUrl(token: string): string {
  return `${window.location.origin}/oferta/${token}`;
}

/** Oferta spod linku dla klienta — trasa BEZ autoryzacji. */
export async function fetchPublicOffer(token: string) {
  return request<ApiResponse<PublicOfferDetail>>(
    `/public-offer/${encodeURIComponent(token)}`
  );
}

export interface OfferInput {
  date: string;
  validUntil?: string | null;
  kind?: OfferKind;
  contractorId?: number | null;
  clientName?: string;
  clientNip?: string;
  objectId?: number | null;
  site?: string;
  address?: string;
  salespersonId?: number | null;
  companyId?: number | null;
  discountPct?: number;
  contractMonths?: number | null;
  leaseMode?: OfferLeaseMode;
  leaseMonths?: number | null;
  leaseAnnualRate?: number | null;
  leaseIncludeLabour?: boolean;
  /** Powiązanie z szansą sprzedaży; null odpina. */
  leadId?: number | null;
  notes?: string;
  clientNotes?: string;
}

export interface OfferPackageParam {
  key: string;
  label: string;
  default?: number;
  min?: number;
  max?: number;
}

export interface OfferPackage {
  id: number;
  name: string;
  category: OfferSectionCategory;
  manufacturer: string | null;
  description: string | null;
  mode: OfferPackageMode;
  /** JSON z definicją parametrów — parsuj przez `parsePackageParams`. */
  params: string;
  active: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
  itemCount?: number;
}

export interface OfferPackageItem {
  id: number;
  packageId: number;
  position: number;
  source: OfferItemSource;
  warehouseItemId: number | null;
  serviceId: number | null;
  name: string;
  unit: string;
  kind: OfferItemKind;
  billing: OfferItemBilling;
  qtyBase: number;
  qtyPerParam: number;
  paramKey: string | null;
  qtyRound: OfferQtyRounding;
  /** Slot wariantów („Rejestrator"); null = pozycja wchodzi zawsze. */
  slot: string | null;
  /** Zakres parametru, przy którym ten wariant wygrywa slot; null = strona otwarta. */
  paramMin: number | null;
  paramMax: number | null;
  unitPriceOverride: number | null;
}

export interface OfferPackageDetail extends OfferPackage {
  items: OfferPackageItem[];
}

export interface OfferPackageItemInput {
  source: OfferItemSource;
  warehouseItemId?: number | null;
  serviceId?: number | null;
  name?: string;
  unit?: string;
  kind?: OfferItemKind;
  billing?: OfferItemBilling;
  qtyBase?: number;
  qtyPerParam?: number;
  paramKey?: string | null;
  qtyRound?: OfferQtyRounding;
  slot?: string | null;
  paramMin?: number | null;
  paramMax?: number | null;
  unitPriceOverride?: number | null;
}

export interface OfferPackageInput {
  name: string;
  category?: OfferSectionCategory;
  manufacturer?: string;
  description?: string;
  mode?: OfferPackageMode;
  params?: OfferPackageParam[];
  active?: boolean;
  items?: OfferPackageItemInput[];
}

/**
 * Wzorzec opisu z biblioteki — powtarzalny blok tekstu (warunki gwarancji,
 * zakres wsparcia), który handlowiec dokleja do oferty. Treść w markdownie,
 * renderowana przez `lib/markdownLite.ts`.
 */
export interface OfferText {
  id: number;
  name: string;
  category: OfferSectionCategory;
  title: string;
  body: string;
  isDefault: boolean;
  active: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Wzorzec opisu — payload POST i PUT (pełny zapis, nie patch). `title` i `body`
 * są WYMAGANE: pominięcie któregoś kasowało treść wzorca po stronie serwera, a
 * TS to przepuszczał. Edytor zawsze wysyła komplet (pusty `title` to legalne
 * „bez nagłówka", pusty `body` odrzuca walidacja formularza).
 */
export interface OfferTextInput {
  name: string;
  category?: OfferSectionCategory;
  title: string;
  body: string;
  isDefault?: boolean;
  active?: boolean;
  position?: number;
}

/** Opis DOŁĄCZONY do oferty — kopia treści wzorca, nie referencja. */
export interface OfferTextBlock {
  id: number;
  offerId: number;
  /** Ślad pochodzenia; null dla opisu własnego albo po skasowaniu wzorca. */
  textId: number | null;
  title: string;
  body: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

/** Bezpieczny parse definicji parametrów pakietu (lustro backendu). */
export function parsePackageParams(raw: string): OfferPackageParam[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as OfferPackageParam[]).filter((p) => p && p.key) : [];
  } catch {
    return [];
  }
}

export const offersApi = {
  async list(
    opts: { status?: OfferStatus; kind?: OfferKind; year?: number; q?: string; leadId?: number } = {}
  ) {
    const params = new URLSearchParams();
    if (opts.status) params.set("status", opts.status);
    if (opts.kind) params.set("kind", opts.kind);
    if (opts.year) params.set("year", String(opts.year));
    if (opts.q) params.set("q", opts.q);
    if (opts.leadId) params.set("leadId", String(opts.leadId));
    const q = params.toString();
    return request<ApiResponse<OfferListRow[]>>(`/offers${q ? `?${q}` : ""}`);
  },

  async get(id: number) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}`);
  },

  /** Oferta spod adresu strony („of202608014") — do wejścia z linku i po odświeżeniu. */
  async getByNumber(slug: string) {
    return request<ApiResponse<OfferDetail>>(`/offers/number/${encodeURIComponent(slug)}`);
  },

  /**
   * Parametry edytora: próg ostrzeżenia o marży i domyślny procent dzierżawy.
   * Pod kluczem OFERT — `/warehouse/pricing-config` jest za `technical/magazyn`,
   * którego handlowiec mieć nie musi.
   */
  async config() {
    return request<ApiResponse<{ minMarginPct: number; leaseAnnualRate: number }>>(
      "/offers/config"
    );
  },

  /** Towary do wyszukiwarki pozycji — pod kluczem ofert, bez cen zakupu. */
  async catalogItems() {
    return request<ApiResponse<OfferCatalogItem[]>>("/offers/catalog/items");
  },

  /** Stany zsumowane po towarze — pod kluczem ofert. */
  async catalogStock() {
    return request<ApiResponse<OfferCatalogStock[]>>("/offers/catalog/stock");
  },

  /** `origin: "nowa"` — oferta z „Nowa oferta” w module Ofert (wolno ją sprzątnąć, gdy zostanie pusta). */
  async create(data: Partial<OfferInput> & { origin?: "nowa" } = {}) {
    return request<ApiResponse<Offer>>("/offers", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /**
   * Sprzątanie porzuconych PUSTYCH ofert z „Nowa oferta” tego konta (T1/T2).
   * Z `ids` — tylko te; bez — wszystkie oznaczone (wejście na listę). Decyduje serwer.
   */
  async discardEmpty(ids?: number[]) {
    return request<ApiResponse<{ deleted: string[] }>>("/offers/discard-empty", {
      method: "POST",
      body: JSON.stringify(ids ? { ids } : {}),
    });
  },

  /** Zapis CZĄSTKOWY: pominięte pole zostaje bez zmian (patrz parseOfferHead). */
  async update(id: number, data: Partial<OfferInput> | Record<string, unknown>) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  async remove(id: number) {
    return request<ApiResponse<null>>(`/offers/${id}`, { method: "DELETE" });
  },

  /** Nowa wersja zamkniętej oferty — jedyny sposób na zmianę tego, co poszło do klienta. */
  async newVersion(id: number) {
    return request<ApiResponse<Offer>>(`/offers/${id}/version`, { method: "POST" });
  },

  async send(id: number) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/send`, { method: "POST" });
  },

  async reject(id: number) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/reject`, { method: "POST" });
  },

  /**
   * Wystawia token linku dla klienta (albo zwraca już istniejący). Działa też
   * na ofercie wysłanej — zamrożenie chroni kwoty, nie sposób dostarczenia.
   *
   * Zwraca SAM TOKEN; pełny adres składa `offerShareUrl()`, bo serwer za proxy
   * nie zna adresu, pod którym ktoś naprawdę używa aplikacji.
   */
  async share(id: number) {
    return request<ApiResponse<{ token: string }>>(`/offers/${id}/share`, {
      method: "POST",
    });
  },

  /** Cofa dostęp — stary link natychmiast przestaje działać. */
  async unshare(id: number) {
    return request<ApiResponse<null>>(`/offers/${id}/share`, { method: "DELETE" });
  },

  /** Akceptacja: tworzy zlecenie i szkic WZ w jednej transakcji. */
  async accept(
    id: number,
    contact: {
      requesterName?: string;
      requesterPhone?: string;
      requesterEmail?: string;
      contactPerson?: string;
      contactPhone?: string;
      contactEmail?: string;
    } = {}
  ) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/accept`, {
      method: "POST",
      body: JSON.stringify(contact),
    });
  },

  /** Podgląd aktualizacji cen — co i z czego na co się zmieni, bez zapisu. */
  async repricePreview(id: number) {
    return request<ApiResponse<OfferRepriceChange[]>>(`/offers/${id}/reprice-preview`);
  },

  /** Bez `itemIds` aktualizuje wszystkie pozycje; z listą — tylko wskazane. */
  async reprice(id: number, itemIds?: number[]) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/reprice`, {
      method: "POST",
      body: JSON.stringify(itemIds ? { itemIds } : {}),
    });
  },

  async addSection(
    id: number,
    data: {
      packageId?: number | null;
      params?: Record<string, number>;
      category?: OfferSectionCategory;
      title?: string;
      variantGroup?: string;
      isOptional?: boolean;
    }
  ) {
    // `warnings` (R7): ilości towaru z pakietu zaokrąglone w górę do całych sztuk.
    return request<ApiResponse<OfferDetail> & { warnings?: string[] }>(`/offers/${id}/sections`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateSection(
    id: number,
    sectionId: number,
    data: {
      title?: string;
      category?: OfferSectionCategory;
      isOptional?: boolean;
      variantGroup?: string | null;
      variantSelected?: boolean;
      notes?: string;
    }
  ) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/sections/${sectionId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  /**
   * Przeliczenie sekcji dla nowej wartości parametru — podmienia WSZYSTKIE
   * pozycje sekcji zgodnie z przepisem pakietu (ręczne zmiany przepadają).
   */
  async reexpandSection(id: number, sectionId: number, params: Record<string, number>) {
    return request<ApiResponse<OfferDetail> & { warnings?: string[] }>(`/offers/${id}/sections/${sectionId}/reexpand`, {
      method: "POST",
      body: JSON.stringify({ params }),
    });
  },

  async removeSection(id: number, sectionId: number) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/sections/${sectionId}`, {
      method: "DELETE",
    });
  },

  async saveSectionAsPackage(id: number, sectionId: number, data: { name: string; manufacturer?: string }) {
    return request<ApiResponse<OfferPackage>>(
      `/offers/${id}/sections/${sectionId}/save-as-package`,
      { method: "POST", body: JSON.stringify(data) }
    );
  },

  async addItem(
    id: number,
    data: {
      sectionId: number;
      source: OfferItemSource;
      warehouseItemId?: number | null;
      serviceId?: number | null;
      name?: string;
      unit?: string;
      qty?: number;
      kind?: OfferItemKind;
      billing?: OfferItemBilling;
      unitCost?: number | null;
      unitPrice?: number;
    }
  ) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/items`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateItem(
    id: number,
    itemId: number,
    data: {
      name?: string;
      unit?: string;
      qty?: number;
      kind?: OfferItemKind;
      billing?: OfferItemBilling;
      unitCost?: number | null;
      unitPrice?: number;
      discountPct?: number;
      isOptional?: boolean;
    }
  ) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/items/${itemId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  async removeItem(id: number, itemId: number) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/items/${itemId}`, {
      method: "DELETE",
    });
  },

  /**
   * Doklejenie opisu do dokumentu. Z `textId` backend kopiuje treść wzorca,
   * bez niego (albo z własnym `title`/`body`) powstaje opis jednorazowy —
   * późniejsza edycja wzorca NIE rusza ofert, które już poszły do klienta.
   */
  async addTextBlock(id: number, data: { textId?: number | null; title?: string; body?: string }) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/texts`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateTextBlock(
    id: number,
    blockId: number,
    data: { title?: string; body?: string }
  ) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/texts/${blockId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  async removeTextBlock(id: number, blockId: number) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/texts/${blockId}`, {
      method: "DELETE",
    });
  },

  /** Nowa kolejność wydruku — `ids` w docelowej kolejności, od góry. */
  async reorderTextBlocks(id: number, ids: number[]) {
    return request<ApiResponse<OfferDetail>>(`/offers/${id}/texts/reorder`, {
      method: "POST",
      body: JSON.stringify({ ids }),
    });
  },

  // --- Biblioteka pakietów ---
  async listPackages(opts: { includeInactive?: boolean; category?: OfferSectionCategory } = {}) {
    const params = new URLSearchParams();
    if (opts.includeInactive) params.set("includeInactive", "1");
    if (opts.category) params.set("category", opts.category);
    const q = params.toString();
    return request<ApiResponse<OfferPackage[]>>(`/offers/packages${q ? `?${q}` : ""}`);
  },

  async getPackage(id: number) {
    return request<ApiResponse<OfferPackageDetail>>(`/offers/packages/${id}`);
  },

  async createPackage(data: OfferPackageInput) {
    return request<ApiResponse<OfferPackage> & { warnings?: string[] }>("/offers/packages", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updatePackage(id: number, data: OfferPackageInput) {
    return request<ApiResponse<OfferPackage> & { warnings?: string[] }>(`/offers/packages/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  async archivePackage(id: number) {
    return request<ApiResponse<null>>(`/offers/packages/${id}`, { method: "DELETE" });
  },

  // --- Biblioteka opisów ---
  async listTexts(opts: { includeInactive?: boolean; category?: OfferSectionCategory } = {}) {
    const params = new URLSearchParams();
    if (opts.includeInactive) params.set("includeInactive", "1");
    if (opts.category) params.set("category", opts.category);
    const q = params.toString();
    return request<ApiResponse<OfferText[]>>(`/offers/texts${q ? `?${q}` : ""}`);
  },

  async getText(id: number) {
    return request<ApiResponse<OfferText>>(`/offers/texts/${id}`);
  },

  async createText(data: OfferTextInput) {
    return request<ApiResponse<OfferText>>("/offers/texts", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async updateText(id: number, data: OfferTextInput) {
    return request<ApiResponse<OfferText>>(`/offers/texts/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  /** DELETE = archiwizacja (active=false) — opisy wpięte w oferty zostają nietknięte. */
  async archiveText(id: number) {
    return request<ApiResponse<null>>(`/offers/texts/${id}`, { method: "DELETE" });
  },

  /** Oferta z projektu CCTV — liczba kamer bierze się z planu w designerze. */
  async fromMonitoring(
    projectId: number,
    data: { packageId?: number | null; contractorId?: number | null; objectId?: number | null } = {}
  ) {
    // J4/J5 (bughunt 2026-11): `data.warnings` — widełki pakietu i liczba kamer spoza zakresu.
    return request<ApiResponse<Offer & { warnings?: string[] }>>(`/offers/from-monitoring/${projectId}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
};

// ---------------------------------------------------------------------------
// Wyceny usług serwisowych
// ---------------------------------------------------------------------------

export interface QuoteItem {
  name: string;
  qty: string;
  unit: string;
  price: string;
}

export interface Quote {
  id: number;
  number: string;
  date: string;
  site: string;
  address: string;
  items: QuoteItem[];
  total: number;
  /** Realizacja, z której powstała wycena (null = wycena wolnostojąca). */
  realizationId?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface QuoteInput {
  date: string;
  site: string;
  address: string;
  items?: QuoteItem[];
}

export async function getQuotes(
  year?: number,
  month?: number,
  opts: { q?: string; limit?: number } = {}
) {
  const params = new URLSearchParams();
  if (year) params.set("year", String(year));
  if (month) params.set("month", String(month));
  if (opts.q) params.set("q", opts.q);
  if (opts.limit) params.set("limit", String(opts.limit));
  const query = params.toString();
  return request<ApiResponse<Quote[]>>(`/quotes${query ? `?${query}` : ""}`);
}

/**
 * Nowa wycena. Bez `items` backend prefilluje ją pozycjami cennika: wskazanego
 * przez `priceListId`, cennika technika (`technicianId`) albo — domyślnie —
 * cennika głównego.
 */
export async function createQuote(
  data: Partial<QuoteInput> & { priceListId?: number; technicianId?: number } = {}
) {
  return request<ApiResponse<Quote>>("/quotes", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateQuote(id: number, data: QuoteInput) {
  return request<ApiResponse<Quote>>(`/quotes/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteQuote(id: number) {
  return request<ApiResponse<null>>(`/quotes/${id}`, { method: "DELETE" });
}

// --- Podpisywanie protokołów ---

/**
 * Podpis protokołu z biura. `expectedUpdatedAt` jest po stronie serwera
 * WYMAGANY: podpis poświadcza konkretną treść, więc musi wskazać, którą.
 */
export async function signProtocol(
  id: number,
  data: { signaturePng: string; signerName: string; expectedUpdatedAt: string }
) {
  return request<ApiResponse<Protocol>>(`/protocols/${id}/sign`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function unsignProtocol(id: number) {
  return request<ApiResponse<Protocol>>(`/protocols/${id}/unsign`, {
    method: "POST",
  });
}

// ---------------------------------------------------------------------------
// Projekty monitoringu (designer CCTV na mapie)
// ---------------------------------------------------------------------------

/** Obiekt z kartoteki podpięty pod projekt — tyle, ile zwraca JOIN w backendzie. */
export interface MonitoringProjectObject {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
}

export interface MonitoringProject {
  id: number;
  name: string;
  address: string;
  notes: string;
  /** Obiekt z kartoteki; `null` = projekt jeszcze niepodpięty (np. na zapytanie ofertowe). */
  objectId: number | null;
  object: MonitoringProjectObject | null;
  cameras: number;
  points: number;
  zones: number;
  cables: number;
  pinAddress: string;
  createdAt: string;
  updatedAt: string;
  /** Faza 3: projekt szansy (`null` = projekt działu technicznego). */
  leadId?: number | null;
  createdBy?: number | null;
  /** Kto ostatnio zmienił projekt (migracja 0127); `null` = nieznany albo konto usunięte. */
  updatedBy?: number | null;
  /** Lista / karta obiektu: autor i ostatnio edytujący z nazwą (`null` = „—”). */
  createdByUser?: MonitoringProjectUser | null;
  updatedByUser?: MonitoringProjectUser | null;
  /** Szansa projektu (tytuł + klient) — tylko gdy `leadId` jest ustawione. */
  lead?: MonitoringProjectLead | null;
  /** Ile ofert powstało z projektu (wycena z listy / z karty szansy). */
  offersCount?: number;
}

export interface MonitoringProjectUser {
  id: number;
  name: string;
}

export interface MonitoringProjectLead {
  id: number;
  title: string;
  clientName: string | null;
  /** Szansa w koszu — powiązanie zostaje, ale link prowadziłby do 404. */
  deleted: boolean;
}

export interface MonitoringProjectInput {
  name: string;
  address?: string;
  notes?: string;
  /** `null` odpina projekt od obiektu; pominięcie pola zostawia powiązanie bez zmian. */
  objectId?: number | null;
}

export async function getMonitoringProjects() {
  return request<ApiResponse<MonitoringProject[]>>("/monitoring");
}

/** Projekty JEDNEGO obiektu — sekcja „Projekty CCTV" na karcie obiektu. */
export async function getMonitoringProjectsByObject(objectId: number) {
  return request<ApiResponse<{ items: MonitoringProject[] }>>(
    `/monitoring/by-object/${objectId}`
  );
}

/**
 * Podpowiedzi obiektów do pickera w formularzu projektu — własny endpoint
 * modułu, więc działa bez uprawnień do kartoteki obiektów.
 */
export async function pickMonitoringObjects(q: string) {
  return request<ApiResponse<{ items: InterventionPickObject[] }>>(
    `/monitoring/pick/objects${q ? `?q=${encodeURIComponent(q)}` : ""}`
  );
}

export async function createMonitoringProject(data: MonitoringProjectInput) {
  return request<ApiResponse<MonitoringProject>>("/monitoring", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateMonitoringProject(
  id: number,
  data: Partial<MonitoringProjectInput>
) {
  return request<ApiResponse<MonitoringProject>>(`/monitoring/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteMonitoringProject(id: number) {
  return request<ApiResponse<null>>(`/monitoring/${id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Projekt CCTV z karty szansy (Pipeline leadów, Faza 3 — docs/PIPELINE-FAZA-3-KONTRAKT.md „API P3”)
// ---------------------------------------------------------------------------

export type LeadProjectCameraType = "bullet" | "dome" | "ptz" | "pano" | "lpr" | "inne";

/** Skrót projektu szansy (lista na karcie, wynik „Nowy projekt”). */
export interface LeadProjectSummary {
  id: number;
  name: string;
  address: string;
  objectId: number | null;
  leadId: number;
  cameras: number;
  camerasByType: Partial<Record<LeadProjectCameraType, number>>;
  /** Słupy/maszty — heurystyka: unikalne pozycje kamer. */
  poles: number;
  cableM: number;
  points: { nvr: number; szlaban: number; budka: number };
  /** → `<img src="/api/monitoring/:id/thumbnail">` (pierwsze zdjęcie z wizji). */
  hasThumbnail: boolean;
  /** "/monitoring/designer.html?id=N" */
  designerUrl: string;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: number; name: string } | null;
  offers: { id: number; number: string; status: string }[];
}

export type LeadProjectRequestStatus = "pending" | "done" | "cancelled";

/** Prośba handlowca o projekt (zadanie w kalendarzu technicznym). */
export interface LeadProjectRequest {
  id: number;
  leadId: number;
  status: LeadProjectRequestStatus;
  note: string | null;
  dueDate: string | null;
  eventId: number | null;
  projectId: number | null;
  requestedBy: { id: number; name: string } | null;
  createdAt: string;
  doneAt: string | null;
}

/** Aktywny pakiet CCTV do „Zrób ofertę z projektu”. */
export interface LeadProjectPackage {
  id: number;
  name: string;
  category: string;
  params: { key: string; label: string }[];
}

/** `GET /leads/:id/projects`. */
export interface LeadProjectsResponse {
  projects: LeadProjectSummary[];
  /** Komplet „wizji” — bez niego projekt jest wyszarzony z listą braków. */
  readiness: { ready: boolean; missing: string[]; missingItems: ReadinessItem[] };
  /** Ostatnia prośba o projekt (null = nie było). */
  request: LeadProjectRequest | null;
  packages: LeadProjectPackage[];
  catalogEmpty: boolean;
}

export interface LeadOfferFromProjectResult {
  offer: { id: number; number: string };
  params: Record<string, number>;
  /** Np. „Brak pakietów CCTV w katalogu — pozycje i ceny uzupełnia dział techniczny”. */
  warning: string | null;
  /** J4 (bughunt 2026-11): PEŁNA lista ostrzeżeń (widełki pakietu, abonament liczony dla rzeczywistej liczby…); `warning` = pierwsze. */
  warnings?: string[];
}

/**
 * Wszystkie ostrzeżenia z odpowiedzi API (nowe `warnings[]` albo stare pojedyncze `warning`) —
 * oferta z projektu, zlecenie (`POST /orders`). Wyświetla je wspólny `components/ui/warnings-list`.
 */
export function warningsOf(d: { warning?: string | null; warnings?: string[] | null } | null | undefined): string[] {
  if (!d) return [];
  if (Array.isArray(d.warnings) && d.warnings.length) return d.warnings.filter((w) => typeof w === "string" && w.trim());
  return d.warning ? [d.warning] : [];
}
/** Ostrzeżenia oferty z projektu — ta sama reguła co `warningsOf`. */
export const offerWarningsOf = warningsOf;

/** Technik: prośba o projekt z minimum danych szansy (bez kwot). */
export interface LeadRequestBrief extends LeadProjectRequest {
  lead: {
    id: number;
    title: string;
    stage: string;
    kind: string;
    clientName: string;
    clientNip: string;
    objectId: number | null;
    objectName: string | null;
    address: string | null;
    city: string | null;
    mapsUrl: string | null;
    lat: number | null;
    lng: number | null;
    objectKind: string | null;
    services: string[];
    cameraCount: number | null;
    salespersonName: string | null;
  };
  /** Projekty już podpięte pod tę szansę. */
  projects: { id: number; name: string; cameras: number }[];
}

/** Adres designera z powrotem na kartę szansy (`?back=` — przycisk „← Szansa” w nagłówku designera). */
export function leadDesignerHref(projectId: number, leadId: number): string {
  return `/monitoring/designer.html?id=${projectId}&back=${encodeURIComponent(`/handlowy/leady/${leadId}`)}`;
}

export const leadProjectsApi = {
  async list(leadId: number) {
    return request<ApiResponse<LeadProjectsResponse>>(`/leads/${leadId}/projects`);
  },
  /** 400 `PROJECT_NOT_READY` (+ `missingItems`) / `LEAD_CLOSED`. */
  async create(leadId: number, data: { name?: string; notes?: string } = {}) {
    return request<ApiResponse<{ project: LeadProjectSummary }>>(`/leads/${leadId}/project`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  /** 409 `REQUEST_PENDING` — prośba już czeka. */
  async request(leadId: number, data: { note?: string; dueDate?: string }) {
    return request<ApiResponse<{ request: LeadProjectRequest }>>(`/leads/${leadId}/project-request`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async cancelRequest(leadId: number) {
    return request<ApiResponse<{ request: LeadProjectRequest }>>(`/leads/${leadId}/project-request`, { method: "DELETE" });
  },
  /** 400 `CATALOG_INCOMPLETE` (brak ceny w kartotece), 404 — projekt spoza szansy / pakiet. */
  async offerFromProject(leadId: number, data: { projectId: number; packageId?: number | null }) {
    return request<ApiResponse<LeadOfferFromProjectResult>>(`/leads/${leadId}/offer-from-project`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
};

/** Technik (`technical/projekty`): prośby handlowców o projekt. */
export const leadRequestsApi = {
  async list(params: { status?: "pending" | "all"; eventId?: number } = {}) {
    const sp = new URLSearchParams();
    if (params.status) sp.set("status", params.status);
    if (params.eventId != null) sp.set("eventId", String(params.eventId));
    const q = sp.toString();
    return request<ApiResponse<{ items: LeadRequestBrief[] }>>(`/monitoring/lead-requests${q ? `?${q}` : ""}`);
  },
  async get(rid: number) {
    return request<ApiResponse<LeadRequestBrief>>(`/monitoring/lead-requests/${rid}`);
  },
  /**
   * Bez `projectId` — nowy projekt z prefillem szansy; z `projectId` — podpięcie istniejącego.
   * K4 (bughunt 2026-11-K, ekipa K2): prośba zostaje `pending` z podpiętym projektem, a zadanie w kalendarzu
   * otwarte, dopóki technik nie oznaczy projektu jako gotowego (`markDone`). Backend ignoruje dawną flagę `keepOpen`.
   */
  async createProject(rid: number, data: { projectId?: number; name?: string } = {}) {
    return request<ApiResponse<{ project: LeadProjectSummary; request: LeadProjectRequest }>>(
      `/monitoring/lead-requests/${rid}/project`,
      { method: "POST", body: JSON.stringify(data) }
    );
  },
  /** K4: technik oznacza projekt jako gotowy → prośba `done`, zadanie zamknięte. 409 `PROJECT_EMPTY` — ponowić z `force`. */
  async markDone(rid: number, data: { force?: boolean } = {}) {
    return request<ApiResponse<{ project: LeadProjectSummary | null; request: LeadProjectRequest }>>(
      `/monitoring/lead-requests/${rid}/done`,
      { method: "POST", body: JSON.stringify(data) }
    );
  },
};

// --- Rejestr obiektów monitorowanych (Techniczny -> Obiekty, CMA -> Obiekty) ---

/**
 * Obiekt z kartoteki w formie pozycji listy wyboru przy mapowaniu rejestrów.
 * Miasto i kontrahent są częścią identyfikacji, a nie ozdobą — kartoteka ma
 * obiekty o bliźniaczych nazwach u różnych klientów.
 */
export interface ObjectCatalogEntry {
  id: number;
  name: string;
  city: string | null;
  contractorName: string;
}

export interface MonitoredObject {
  id: number;
  /**
   * Obiekt z kartoteki, któremu odpowiada ta pozycja rejestru monitoringu.
   * null = niezmapowana. Rejestr powstał niezależnie od kartoteki i nie
   * pokrywa się z nią ani po nazwie, ani po adresie, więc powiązanie ustawia
   * ręcznie człowiek (CMA → Obiekty).
   */
  objectId: number | null;
  /** Rozwinięcie `objectId` doklejane przez API (null = brak mapowania). */
  object: ObjectCatalogEntry | null;
  externalId: number;
  account: string | null;
  category: string | null;
  name: string;
  identifier1: string | null;
  identifier2: string | null;
  identifier3: string | null;
  extraData1: string | null;
  extraData2: string | null;
  extraData3: string | null;
  extraData4: string | null;
  extraData5: string | null;
  address: string | null;
  street: string | null;
  houseNumber: string | null;
  postalCode: string | null;
  city: string | null;
  latitude: string | null;
  longitude: string | null;
  locationDescription: string | null;
  objectDescription: string | null;
  phones: string | null;
  devices: string | null;
  defaultCrew: string | null;
  allCrews: string | null;
  groups: string | null;
  monitoringStart: string | null;
  monitoringEnd: string | null;
  objectStatus: string | null;
  addedAt: string | null;
  authorizedPersons: string | null;
  authorizedPhones: string | null;
  authorizedPasswords: string | null;
  duressPasswords: string | null;
  dayArrivalTime: string | null;
  nightArrivalTime: string | null;
  relatedObjects: string | null;
  serviceTypes: string | null;
  serviceMonitoringFrom: string | null;
  serviceMonitoringTo: string | null;
  active: boolean;
  firstImportId: number | null;
  lastImportId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ObjectImport {
  id: number;
  fileName: string;
  totalCount: number;
  newCount: number;
  changedCount: number;
  removedCount: number;
  restoredCount: number;
  importedAt: string;
}

export interface MonitoredObjectChange {
  id: number;
  objectId: number;
  importId: number | null;
  changeType: "created" | "updated" | "removed" | "restored";
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
  importFileName?: string | null;
  importedAt?: string | null;
  objectName?: string;
  objectExternalId?: number;
}

export const monitoredObjectsApi = {
  async getObjects(params?: {
    search?: string;
    active?: "1" | "0";
    page?: number;
    pageSize?: number;
  }) {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set("search", params.search);
    if (params?.active) searchParams.set("active", params.active);
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

    const query = searchParams.toString();
    return request<PaginatedResponse<MonitoredObject>>(
      `/monitored-objects${query ? `?${query}` : ""}`
    );
  },

  async getObject(id: number) {
    return request<
      ApiResponse<{ object: MonitoredObject; changes: MonitoredObjectChange[] }>
    >(`/monitored-objects/${id}`);
  },

  async getImports(params?: { page?: number; pageSize?: number }) {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

    const query = searchParams.toString();
    return request<PaginatedResponse<ObjectImport>>(
      `/monitored-objects/imports${query ? `?${query}` : ""}`
    );
  },

  async getChanges(params?: {
    importId?: number;
    page?: number;
    pageSize?: number;
  }) {
    const searchParams = new URLSearchParams();
    if (params?.importId) searchParams.set("importId", String(params.importId));
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.pageSize) searchParams.set("pageSize", String(params.pageSize));

    const query = searchParams.toString();
    return request<PaginatedResponse<MonitoredObjectChange>>(
      `/monitored-objects/changes${query ? `?${query}` : ""}`
    );
  },

  async importReport(file: File) {
    const formData = new FormData();
    formData.append("file", file);

    // No manual Content-Type header - the browser sets the multipart boundary.
    const response = await fetch(`${API_BASE}/monitored-objects/import`, {
      method: "POST",
      body: formData,
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(apiErrorMessage(data.error || null, data.code ?? null, null) || "Import nie powiódł się");
    }

    return data as ApiResponse<ObjectImport>;
  },

  /**
   * Ręczne przypisanie pozycji rejestru do obiektu z kartoteki
   * (null = zdejmij mapowanie). Osobny endpoint, żeby zapis reszty danych
   * pozycji nie czyścił powiązania.
   */
  async setMapping(id: number, objectId: number | null) {
    return request<ApiResponse<MonitoredObject>>(
      `/monitored-objects/${id}/mapping`,
      { method: "PUT", body: JSON.stringify({ objectId }) }
    );
  },

  /** Kartoteka obiektów do listy wyboru w mapowaniu (bez modułu Obiekty). */
  async getObjectCatalog() {
    return request<ApiResponse<ObjectCatalogEntry[]>>(
      "/monitored-objects/object-catalog"
    );
  },
};

// --- Oferta monitoringu (zdjęcia + pola tekstowe + generowanie HTML) ---

export interface MonitoringOfferFields {
  kicker: string;
  subtitle: string;
  visitDate: string;
  purpose: string;
  contact: string;
  summary: string;
  calloutTitle: string;
  callout: string;
  existing: string;
}

export interface MonitoringProjectFull extends Omit<
    MonitoringProject,
    "cameras" | "points" | "zones" | "cables"
  > {
  data: string;
  offer: string;
}

export interface MonitoringPhoto {
  id: number;
  projectId: number;
  caption: string;
  attention: boolean;
  sortOrder: number;
  data: string;
  createdAt: string;
}

export async function getMonitoringProject(id: number) {
  return request<ApiResponse<MonitoringProjectFull>>(`/monitoring/${id}`);
}

export async function saveMonitoringOffer(
  id: number,
  offer: MonitoringOfferFields
) {
  return request<ApiResponse<MonitoringProject>>(`/monitoring/${id}`, {
    method: "PUT",
    body: JSON.stringify({ offer }),
  });
}

export async function getMonitoringPhotos(projectId: number) {
  return request<ApiResponse<MonitoringPhoto[]>>(
    `/monitoring/${projectId}/photos`
  );
}

export async function addMonitoringPhoto(
  projectId: number,
  photo: { caption: string; attention?: boolean; data: string }
) {
  return request<ApiResponse<MonitoringPhoto>>(
    `/monitoring/${projectId}/photos`,
    { method: "POST", body: JSON.stringify(photo) }
  );
}

export async function updateMonitoringPhoto(
  photoId: number,
  updates: { caption?: string; attention?: boolean; sortOrder?: number }
) {
  return request<ApiResponse<MonitoringPhoto>>(`/monitoring/photos/${photoId}`, {
    method: "PUT",
    body: JSON.stringify(updates),
  });
}

export async function deleteMonitoringPhoto(photoId: number) {
  return request<ApiResponse<null>>(`/monitoring/photos/${photoId}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// Kadry — pracownicy, obiekty, normy, godziny, umowy, wynagrodzenia, biuro
// ---------------------------------------------------------------------------

/** Rodzaj rozliczenia pracownika: ochrona = umowy kadrowe, biuro = zestawienie biura. */
export type HrEmployeeKind = "ochrona" | "biuro";

export interface HrEmployee {
  id: number;
  fullName: string;
  code: string;
  kind: HrEmployeeKind;
  /** Spółki z rozliczeń biura (cała historia) — liczone przez API. */
  officeCompanies?: string[];
  /** Macierzysty dział z kartoteki (null = brak przypisania). */
  departmentId: number | null;
  /**
   * Etykieta działu gotowa do wyświetlenia (`ALFA GROUP:Handlowy`), sklejona na
   * serwerze — pusty string, gdy pracownik nie ma działu. Front jej nie składa,
   * bo nazwa firmy siedzi w ustawieniach za `requireAdmin`.
   */
  departmentName: string;
  active: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface HrEmployeeInput {
  fullName: string;
  code?: string;
  kind?: HrEmployeeKind;
  /**
   * Dział pracownika; `null` kasuje przypisanie, POMINIĘCIE klucza zostawia
   * bieżący (PUT nie jest już pełnym nadpisaniem — backend dopełnia z wiersza).
   */
  departmentId?: number | null;
  active?: boolean;
  notes?: string;
}

/** Obiekt z kartoteki w formie pozycji listy wyboru przy mapowaniu. */
/** Pozycja kartoteki w liście wyboru — ten sam kształt co w mapowaniu CMA. */
export type HrObjectRef = ObjectCatalogEntry;

export interface HrObject {
  id: number;
  name: string;
  active: boolean;
  /**
   * Obiekt z kartoteki, którego dotyczą godziny tej pozycji. null = niezmapowana
   * (stan domyślny — słownik kadrowy powstał niezależnie od kartoteki i nazwy się
   * nie pokrywają). Bez tego ogniwa wynagrodzenia nie trafią do Analityki obiektu.
   */
  objectId: number | null;
  /** Rozwinięcie `objectId` doklejane przez API (null = brak mapowania). */
  object: HrObjectRef | null;
  /** Suma godzin z CAŁEJ historii — waga pozycji przy mapowaniu. */
  hoursTotal: number;
  /** Ilu różnych pracowników kiedykolwiek księgowało godziny na tej pozycji. */
  employeesCount: number;
}

/**
 * Dział firmy — rodzeństwo pozycji kadrowej, nie jej odmiana. Wiersz godzin
 * wskazuje obiekt ALBO dział; dział nie mapuje się na kartotekę, bo z definicji
 * dotyczy całej firmy, a nie jednego klienta.
 */
export interface HrDepartment {
  id: number;
  /** Surowa nazwa działu — to ona idzie do edycji i do POST/PUT. */
  name: string;
  /**
   * Etykieta gotowa do wyświetlenia (`ALFA GROUP:Handlowy`), złożona na
   * serwerze. Front NIE skleja jej sam: nazwa firmy siedzi w ustawieniach za
   * `requireAdmin`, więc Kadry nie mają jak jej przeczytać.
   */
  label: string;
  /**
   * Dział-pula: jego koszt rozdziela się na wszystkie dozorowane obiekty
   * (centrum monitorowania obsługuje wszystkich klientów naraz). Backend
   * pilnuje, żeby taki dział był co najwyżej jeden.
   */
  isCmaPool: boolean;
  /**
   * Dział OBIEKTOWY (w praktyce OFI): wpis godzin może wskazać obiekt tylko
   * w takim dziale. Pracownicy obiektowi należą do niego, więc godzina na
   * posterunku to godzina tego działu rozliczona na konkretnym obiekcie.
   */
  hasObjects: boolean;
  /**
   * Kolor pigułki działu — nazwa tonu z palety kalendarza (`PillTone`:
   * sky/violet/emerald/…), nie kod HEX. Dzięki temu dział wygląda wszędzie tak
   * samo i ma gotowy wariant ciemny. `null` = bez koloru (neutralna pigułka).
   */
  color: string | null;
  /**
   * PORTAL DZIAŁOWY (`hr_departments.portal`) — sekcja Kadr, która wypełnia
   * swoje godziny sama (np. `ofi`). Rezerwacja listy idzie po tej wartości:
   * wiersze działu, którego portal trzyma ktoś inny, są w tabeli wyszarzone
   * i nie da się ich zapisać. `null` = dział bez portalu (tylko pełne Kadry).
   */
  portal: string | null;
  sortOrder: number;
  active: boolean;
  /** Suma godzin z CAŁEJ historii — waga działu w zestawieniu. */
  hoursTotal: number;
  /**
   * Osoby przypisane do działu w KARTOTECE (`hr_employees.department_id`).
   * Dla działów biura to jedyna więź — biuro nie księguje godzin.
   */
  employeesCount: number;
  /** Ilu różnych pracowników kiedykolwiek księgowało godziny na tym dziale. */
  hoursEmployeesCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Ciało POST/PUT działu — PUT przyjmuje dowolny podzbiór pól. */
export interface HrDepartmentInput {
  name?: string;
  isCmaPool?: boolean;
  hasObjects?: boolean;
  /** Ton pigułki (`PillTone`) albo `null` = bez koloru. Backend waliduje listę. */
  color?: string | null;
  /**
   * Sekcja z własną mini-wersją Kadr („Godziny działu”): `cma`, `ofi`,
   * `handlowy`, `technical` albo `null` = dział wyłącznie dla pełnych Kadr.
   * Backend waliduje listę (src/lib/hr-scope.ts).
   */
  portal?: HrPortalKey | null;
  sortOrder?: number;
  active?: boolean;
}

/** Pracownik kadr w wersji do listy wyboru (bez danych płacowych). */
export interface HrEmployeeRef {
  id: number;
  fullName: string;
  kind: HrEmployeeKind;
  active: boolean;
  /** KOD z listy pracowników (Emeryt / Student…) — po nim też szuka picker. */
  code?: string;
}

export interface HrMonthNorm {
  id: number;
  year: number;
  month: number;
  workNorm: number;
  contractNorm: number;
}

/**
 * Godziny TEJ SAMEJ osoby na TYM SAMYM przypisaniu (dział + obiekt) w miesiącu
 * poprzednim — kolumna „pop.” w tabeli Godzin i źródło dla „Skopiuj
 * z poprzedniego miesiąca”. `null`, gdy takiego wiersza wtedy nie było.
 */
export interface HrHoursPrev {
  workedHours: number | null;
  uwHours: number | null;
  l4Hours: number | null;
  nightHours: number | null;
}

export interface HrHoursEntry {
  id: number;
  employeeId: number;
  objectId: number | null;
  /**
   * Dział, którego dotyczą godziny. Rozłączny z `objectId` — wpis wskazuje
   * obiekt ALBO dział ALBO nic; wysłanie obu naraz backend odrzuca (400).
   */
  departmentId: number | null;
  objectUncertain: boolean;
  year: number;
  month: number;
  nightHours: number | null;
  workedHours: number | null;
  uwHours: number | null;
  l4Hours: number | null;
  maxHours: number | null;
  deductions: number | null;
  bonuses: number | null;
  notes: string;
  employeeName: string;
  objectName: string;
  /** Gotowa etykieta działu z prefiksem firmy; pusty string, gdy brak działu. */
  departmentName: string;
  // Znacznik ostatniego zapisu — edycja inline odsyła go jako
  // `expectedUpdatedAt`, żeby nie nadpisać zmiany zrobionej w innej karcie (409).
  updatedAt: string;
  /** Poprzedni miesiąc tej samej pary (pracownik, przypisanie) — patrz `HrHoursPrev`. */
  prev?: HrHoursPrev | null;
}

export interface HrHoursInput {
  employeeId: number | string;
  objectId?: number | string | null;
  /** Rozłączny z `objectId` — oba niepuste naraz to 400 z backendu. */
  departmentId?: number | string | null;
  year: number;
  month: number;
  nightHours?: number | string | null;
  workedHours?: number | string | null;
  uwHours?: number | string | null;
  l4Hours?: number | string | null;
  maxHours?: number | string | null;
  deductions?: number | string | null;
  bonuses?: number | string | null;
  notes?: string;
}

export type HrContractType = "praca" | "zlecenie";
export type HrChannel = "przelew" | "gotowka";
export type HrBonusType =
  | "brak"
  | "gotowka"
  | "delegacja_przelew"
  | "delegacja_gotowka";

/**
 * Status umowy liczony przez SERWER względem dnia dzisiejszego (migracja 0112).
 * „nieaktywna” to ręczny wyłącznik i ma pierwszeństwo przed datami.
 */
export type HrContractStatus =
  | "przyszła"
  | "aktywna"
  | "zakończona"
  | "nieaktywna";

export interface HrContract {
  id: number;
  employeeId: number;
  company: string;
  contractType: HrContractType;
  chor: boolean;
  zua: string;
  zza: string;
  zwua: string;
  objectName: string;
  mainChannel: HrChannel;
  bonusType: HrBonusType;
  /** Okres obowiązywania „RRRR-MM-DD”; null = bezterminowo z tej strony. */
  validFrom: string | null;
  validTo: string | null;
  active: boolean;
  notes: string;
  employeeName: string;
  status: HrContractStatus;
}

export interface HrContractInput {
  employeeId: number | string;
  company: string;
  contractType: HrContractType;
  chor?: boolean;
  zua?: string;
  zza?: string;
  zwua?: string;
  objectName?: string;
  mainChannel: HrChannel;
  bonusType: HrBonusType;
  /** Puste pole = bezterminowo (backend zapisuje NULL). */
  validFrom?: string | null;
  validTo?: string | null;
  active?: boolean;
  notes?: string;
}

/** Wiersz listy „umowy do przedłużenia” (`GET /hr/contracts/expiring`). */
export interface HrExpiringContract extends HrContract {
  /** Dni do końca umowy; ujemne = skończyła się tyle dni temu. */
  daysLeft: number;
  /** `konczaca` = kończy się w oknie N dni, `zakonczona` = już po terminie. */
  reason: "konczaca" | "zakonczona";
  hasSuccessor: boolean;
  /** Okres słownie: „od 15.09.2026 do 31.12.2026”. */
  periodLabel: string;
}

export interface HrExpiringMeta {
  days: number;
  today: string;
  konczace: number;
  zakonczone: number;
}

export interface HrPayrollInputs {
  mainAmount: number | null;
  bonusRate: number | null;
  bonusRatePending: boolean;
  rateAdjustment: number | null;
  maxHoursOverride: number | null;
  actualHoursOverride: number | null;
  bonusAmountOverride: number | null;
  notes: string;
}

export interface HrPayrollRow {
  contractId: number;
  employeeId: number;
  employeeName: string;
  company: string;
  contractType: HrContractType;
  chor: boolean;
  zua: string;
  zza: string;
  objectName: string;
  mainChannel: HrChannel;
  bonusType: HrBonusType;
  contractActive: boolean;
  registration: "zua" | "zza" | null;
  maxHoursSource: "override" | "individual" | "norm";
  maksGodziny: number;
  faktGodziny: number | null;
  /**
   * Wartości SPRZED ręcznego nadpisania (`src/utils/hr-calc.ts`). Tabela wypłat
   * koloruje nadpisaną liczbę i podaje w dymku obie: „nadpisane ręcznie: 168 h ·
   * wyliczone: 176 h (norma miesiąca)”. Bez nich front musiałby powtarzać
   * u siebie reguły płacowe, żeby zgadnąć wartość wyliczoną.
   */
  computedMaksGodziny: number;
  computedMaxHoursSource: "individual" | "norm";
  computedFaktGodziny: number | null;
  computedKwotaDodatku: number | null;
  godzinyDodatek: number;
  stawkaNetto: number | null;
  kwotaGlowna: number | null;
  kwotaWyrownania: number | null;
  kwotaDodatku: number | null;
  bonusPending: boolean;
  premiaPotracenie: number | null;
  dodatekFinalny: number | null;
  przelew: number;
  gotowka: number;
  wyplata: number;
  warnings: string[];
  inputs: HrPayrollInputs;
}

export interface HrPayrollSaveInput extends Partial<HrPayrollInputs> {
  contractId: number;
  year: number;
  month: number;
}

export interface HrOfficeRow {
  id: number;
  employeeId: number;
  employeeName: string;
  year: number;
  month: number;
  company: string;
  etatHours: number | null;
  uwL4: number | null;
  deductions: number | null;
  bonuses: number | null;
  hoursForAccounting: number | null;
  rate: number | null;
  amount: number | null;
  rorBase: number | null;
  cashOverride: number | null;
  notes: string;
  amountComputed: number | null;
  cash: number | null;
  total: number;
  /** Znacznik wersji wiersza — wraca w `expectedUpdatedAt` przy zapisie. */
  updatedAt: string;
}

export interface HrOfficeInput {
  employeeId: number | string;
  year: number;
  month: number;
  /**
   * Optymistyczna kontrola współbieżności (jak w godzinach): `updatedAt`
   * wiersza sprzed edycji. Backend zapisuje tylko, gdy wiersz od tego czasu się
   * nie zmienił — inaczej 409. Rezerwacja listy jest per UŻYTKOWNIK, więc bez
   * tego dwie karty tej samej osoby nadpisywały się nawzajem.
   */
  expectedUpdatedAt?: string;
  company?: string;
  etatHours?: number | string | null;
  uwL4?: number | string | null;
  deductions?: number | string | null;
  bonuses?: number | string | null;
  hoursForAccounting?: number | string | null;
  rate?: number | string | null;
  amount?: number | string | null;
  rorBase?: number | string | null;
  cashOverride?: number | string | null;
  notes?: string;
}

export interface HrSummary {
  year: number;
  month: number;
  employeesWithHours: number;
  hoursEntries: number;
  totalHours: number;
  contractsCount: number;
  przelew: number;
  gotowka: number;
  wyplaty: number;
  missingMain: number;
  pendingBonus: number;
  /** Wiersze z którymkolwiek brakiem — umowa z oboma liczona raz. */
  gaps: number;
  officeTotal: number;
  officeCount: number;
  /** Lista kontrolna miesiąca — to samo, co zwraca `getHrMonthStatus`. */
  checklist?: HrMonthChecklist;
}

/**
 * Sumy POPRZEDNIEGO miesiąca — punkt odniesienia dla różnicy pod kaflem.
 * Bez listy kontrolnej: z zeszłego miesiąca liczą się sumy, nie braki.
 */
export interface HrPrevSummary {
  year: number;
  month: number;
  employeesWithHours: number;
  hoursEntries: number;
  totalHours: number;
  contractsCount: number;
  przelew: number;
  gotowka: number;
  wyplaty: number;
  officeTotal: number;
  officeCount: number;
  /**
   * Czy poprzedni miesiąc ma czego szukać — osobno dla godzin, wypłat i biura.
   * Miesiąc z godzinami, ale bez ani jednej kwoty od księgowości, dałby przy
   * kaflu „Przelewy" spadek o 100%; to nie spadek, tylko miesiąc nierozliczony,
   * i tak się go nazywa („brak danych za lipiec").
   */
  hasHours: boolean;
  hasPayroll: boolean;
  hasOffice: boolean;
  /**
   * Czy księgowość podała za tamten miesiąc choć jedną kwotę główną. Bez tego
   * wypłaty są samymi premiami i wyrównaniami — porównanie ma sens, ale trzeba
   * przy nim napisać, na czym stoi.
   */
  payrollSettled: boolean;
}

/** Wypłata poprzedniego miesiąca per umowa — dla „Największych zmian". */
export interface HrPrevPayrollRow {
  contractId: number;
  employeeId: number;
  employeeName: string;
  company: string;
  wyplata: number;
}

export const getHrEmployees = (onlyActive = false) =>
  request<ApiResponse<HrEmployee[]>>(
    `/hr/employees${onlyActive ? "?active=true" : ""}`,
  );
export const createHrEmployee = (data: HrEmployeeInput) =>
  request<ApiResponse<HrEmployee>>("/hr/employees", {
    method: "POST",
    body: JSON.stringify(data),
  });
export const updateHrEmployee = (id: number, data: HrEmployeeInput) =>
  request<ApiResponse<HrEmployee>>(`/hr/employees/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
export const deleteHrEmployee = (id: number) =>
  request<ApiResponse<null>>(`/hr/employees/${id}`, { method: "DELETE" });

export const getHrObjects = (onlyActive = false, portal?: HrPortalKey | null) =>
  request<ApiResponse<HrObject[]>>(
    `/hr/objects${onlyActive ? "?active=true" : ""}${portalQuery(portal, onlyActive ? "&" : "?")}`,
  );
export const createHrObject = (data: { name: string; active?: boolean }) =>
  request<ApiResponse<HrObject>>("/hr/objects", {
    method: "POST",
    body: JSON.stringify(data),
  });
export const updateHrObject = (
  id: number,
  data: { name: string; active?: boolean },
) =>
  request<ApiResponse<HrObject>>(`/hr/objects/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
export const deleteHrObject = (id: number) =>
  request<ApiResponse<null>>(`/hr/objects/${id}`, { method: "DELETE" });

export const getHrDepartments = (onlyActive = false, portal?: HrPortalKey | null) =>
  request<ApiResponse<HrDepartment[]>>(
    `/hr/departments${onlyActive ? "?active=true" : ""}${portalQuery(portal, onlyActive ? "&" : "?")}`,
  );
export const createHrDepartment = (data: HrDepartmentInput) =>
  request<ApiResponse<HrDepartment>>("/hr/departments", {
    method: "POST",
    body: JSON.stringify(data),
  });
export const updateHrDepartment = (id: number, data: HrDepartmentInput) =>
  request<ApiResponse<HrDepartment>>(`/hr/departments/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
/**
 * Usunięcie działu. Bez `force` backend odmawia (409), gdy na dziale wiszą
 * godziny — kasowanie ma być decyzją świadomą, a nie skutkiem ubocznym
 * `ON DELETE SET NULL`, po którym wiersze cicho tracą przypisanie.
 */
export const deleteHrDepartment = (id: number, force = false) =>
  request<ApiResponse<null>>(
    `/hr/departments/${id}${force ? "?force=1" : ""}`,
    { method: "DELETE" },
  );

/**
 * Ustawia (albo zdejmuje przy `null`) mapowanie pozycji kadrowej na obiekt
 * z kartoteki. Osobny endpoint od zapisu nazwy, żeby edycja nazwy nie czyściła
 * przypadkiem powiązania.
 */
export const setHrObjectMapping = (id: number, objectId: number | null) =>
  request<ApiResponse<HrObject>>(`/hr/objects/${id}/mapping`, {
    method: "PUT",
    body: JSON.stringify({ objectId }),
  });

/** Kartoteka obiektów do listy wyboru w mapowaniu (pod /hr — bez modułu Obiekty). */
export const getHrObjectCatalog = () =>
  request<ApiResponse<HrObjectRef[]>>("/hr/object-catalog");

/** Skrócona lista pracowników kadr — do powiązania handlowca / technika z listą płac. */
export const getHrEmployeeDirectory = (onlyActive = false, portal?: HrPortalKey | null) =>
  request<ApiResponse<HrEmployeeRef[]>>(
    `/hr/directory/employees${onlyActive ? "?active=true" : ""}${portalQuery(portal, onlyActive ? "&" : "?")}`,
  );

export const getHrNorms = (year: number) =>
  request<ApiResponse<HrMonthNorm[]>>(`/hr/norms?year=${year}`);
export const saveHrNorm = (data: {
  year: number;
  month: number;
  workNorm: number | string;
  contractNorm: number | string;
}) =>
  request<ApiResponse<HrMonthNorm>>("/hr/norms", {
    method: "PUT",
    body: JSON.stringify(data),
  });

// --- Normy z Kodeksu pracy + słownik dni wolnych (backend: src/routes/hr-norms.ts) ---

/**
 * Dzień ustawowo wolny. `source` odróżnia wpisy z ustawy (zasiane algorytmem
 * przy pierwszym otwarciu roku) od dopisanych ręcznie — kasować wolno tylko te
 * drugie. `reduces` = false wyłącznie dla świąt wypadających w niedzielę: one
 * nie obniżają wymiaru czasu pracy (art. 130 § 2 k.p.).
 */
export interface HrHoliday {
  id: number;
  /** „2026-12-24”. */
  date: string;
  name: string;
  source: "statutory" | "custom";
  /** 0 = niedziela … 6 = sobota. */
  dayOfWeek: number;
  dayName: string;
  reduces: boolean;
}

/** Jeden miesiąc porównania „wpisana norma vs wymiar z Kodeksu pracy”. */
export interface HrComputedNormRow {
  month: number;
  computed: number;
  /** Norma zapisana w bazie albo null — miesiąc leci wtedy na domyślnych 160 h. */
  current: number | null;
  diff: number | null;
  /** Jest co zapisać (inna wartość albo brak wiersza). */
  differs: boolean;
  /** Miesiąc zamknięty — zapis go pominie. */
  closed: boolean;
  fullWeeks: number;
  extraWorkdays: number;
  /** 40 h × tygodnie + 8 h × dni wystające, jeszcze przed odjęciem świąt. */
  baseHours: number;
  /** Daty świąt, które obniżyły wymiar tego miesiąca. */
  holidays: string[];
}

export interface HrComputedNorms {
  year: number;
  months: HrComputedNormRow[];
  holidays: HrHoliday[];
}

/** Odpowiedź zapisu — to samo porównanie, już po zmianie, plus co się stało. */
export interface HrAppliedNorms extends HrComputedNorms {
  saved: number[];
  skippedClosed: number[];
  unchanged: number[];
}

/** Rok bez ani jednego wpisu backend zasiewa świętami ustawowymi i od razu je zwraca. */
export const getHrHolidays = (year: number) =>
  request<ApiResponse<HrHoliday[]>>(`/hr/holidays?year=${year}`);
export const createHrHoliday = (data: { date: string; name: string }) =>
  request<ApiResponse<HrHoliday>>("/hr/holidays", {
    method: "POST",
    body: JSON.stringify(data),
  });
export const deleteHrHoliday = (id: number) =>
  request<ApiResponse<null>>(`/hr/holidays/${id}`, { method: "DELETE" });

export const getHrComputedNorms = (year: number) =>
  request<ApiResponse<HrComputedNorms>>(`/hr/norms/computed?year=${year}`);
/** Brak `months` = zapisz wszystkie miesiące, które się różnią. Norma zlecenia zostaje nietknięta. */
export const applyHrComputedNorms = (data: { year: number; months?: number[] }) =>
  request<ApiResponse<HrAppliedNorms>>("/hr/norms/apply-computed", {
    method: "POST",
    body: JSON.stringify(data),
  });

/**
 * SEKCJA DZIAŁOWA („Godziny działu”, backend: src/lib/hr-scope.ts).
 *
 * `portal` = klucz sekcji sidebara (`cma`, `ofi`, `handlowy`, `technical`)
 * albo `null` dla pełnych Kadr. Leci w query stringu przy KAŻDEJ trasie godzin
 * — także przy zapisach, bo to on rozstrzyga, w czyim imieniu piszemy (konto
 * sekcji bez tego parametru dostaje 403, a nie cichą całość).
 */
export type HrPortalKey = "cma" | "ofi" | "handlowy" | "technical";

/** `?portal=cma` albo pusty ogon — jedno miejsce zamiast dziesięciu sklejek. */
const portalQuery = (portal?: HrPortalKey | null, sep: "?" | "&" = "?"): string =>
  portal ? `${sep}portal=${portal}` : "";

export const getHrHours = (year: number, month: number, portal?: HrPortalKey | null) =>
  request<ApiResponse<HrHoursEntry[]>>(
    `/hr/hours?year=${year}&month=${month}${portalQuery(portal, "&")}`,
  );
export const createHrHours = (data: HrHoursInput, portal?: HrPortalKey | null) =>
  request<ApiResponse<HrHoursEntry>>(`/hr/hours${portalQuery(portal)}`, {
    method: "POST",
    body: JSON.stringify(data),
  });
// `expectedUpdatedAt` (opcjonalny) — optymistyczna kontrola współbieżności:
// backend zapisze wpis tylko wtedy, gdy od odczytu nikt go nie zmienił.
export const updateHrHours = (
  id: number,
  data: HrHoursInput & { expectedUpdatedAt?: string },
  portal?: HrPortalKey | null,
) =>
  request<ApiResponse<HrHoursEntry>>(`/hr/hours/${id}${portalQuery(portal)}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
export const deleteHrHours = (id: number, portal?: HrPortalKey | null) =>
  request<ApiResponse<null>>(`/hr/hours/${id}${portalQuery(portal)}`, { method: "DELETE" });
// Przeniesienie aktywnych pracowników z poprzedniego miesiąca (puste wpisy
// z flagą objectUncertain); idempotentne — zwraca liczbę dodanych wierszy
export const carryOverHrHours = (
  year: number,
  month: number,
  portal?: HrPortalKey | null,
) =>
  request<ApiResponse<{ inserted: number }>>(
    `/hr/hours/carry-over${portalQuery(portal)}`,
    { method: "POST", body: JSON.stringify({ year, month }) },
  );

/**
 * ZBIORCZY ZAPIS GODZIN — „Skopiuj z poprzedniego miesiąca” i „Wklej z arkusza”.
 * Jedna transakcja, maks. 500 wierszy. Pole pominięte w wierszu zostaje
 * nietknięte (wklejka z samą kolumną „wypracowane” nie czyści urlopu i L4).
 * `expected` (id → `updatedAt`) działa jak `expectedUpdatedAt` przy zapisie
 * pojedynczym, tyle że na całą paczkę: rozjazd na jednym wierszu odrzuca całość.
 */
export const bulkSaveHrHours = (
  data: {
    year: number;
    month: number;
    rows: Array<{
      id: number;
      workedHours?: number | null;
      uwHours?: number | null;
      l4Hours?: number | null;
      nightHours?: number | null;
    }>;
    expected?: Record<number, string>;
  },
  portal?: HrPortalKey | null,
) =>
  request<ApiResponse<{ saved: number }>>(`/hr/hours/bulk${portalQuery(portal)}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });

export const getHrContracts = (onlyActive = false) =>
  request<ApiResponse<HrContract[]>>(
    `/hr/contracts${onlyActive ? "?active=true" : ""}`,
  );
export const createHrContract = (data: HrContractInput) =>
  request<ApiResponse<HrContract>>("/hr/contracts", {
    method: "POST",
    body: JSON.stringify(data),
  });
export const updateHrContract = (id: number, data: HrContractInput) =>
  request<ApiResponse<HrContract>>(`/hr/contracts/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
export const deleteHrContract = (id: number) =>
  request<ApiResponse<null>>(`/hr/contracts/${id}`, { method: "DELETE" });
/**
 * Umowy do przedłużenia: kończące się w ciągu `days` dni + już zakończone,
 * którym nikt nie podpisał następnej (ta sama osoba i spółka).
 */
export const getHrExpiringContracts = (days = 30) =>
  request<ApiResponse<HrExpiringContract[]> & { meta: HrExpiringMeta }>(
    `/hr/contracts/expiring?days=${days}`,
  );
/**
 * Zmiana warunków: bieżąca umowa dostaje `valid_to` = dzień przed `validFrom`,
 * nowa powstaje z jej danymi (nadpisanymi tym, co w `data`). Jedna transakcja,
 * dwa wpisy w dzienniku.
 */
export const supersedeHrContract = (
  id: number,
  data: HrContractInput & { validFrom: string },
) =>
  request<ApiResponse<{ previous: HrContract; created: HrContract }>>(
    `/hr/contracts/${id}/supersede`,
    { method: "POST", body: JSON.stringify(data) },
  );

export const getHrPayroll = (year: number, month: number) =>
  request<ApiResponse<HrPayrollRow[]>>(
    `/hr/payroll?year=${year}&month=${month}`,
  );
/**
 * Zapis wejść płacowych umowy. Odpowiedzią jest PRZELICZONY wiersz (ten sam
 * kształt, co w `getHrPayroll`) — tabela wypłat wpisuje kwoty komórka po
 * komórce i podmienia wiersz na miejscu, zamiast ciągnąć cały miesiąc.
 */
export const saveHrPayroll = (data: HrPayrollSaveInput) =>
  request<ApiResponse<HrPayrollRow>>("/hr/payroll", {
    method: "PUT",
    body: JSON.stringify(data),
  });

/**
 * Zbiorczy zapis kwot głównych („Wklej z arkusza”). Dotyka wyłącznie kwoty
 * głównej wskazanych umów; w odpowiedzi wraca przeliczony cały miesiąc.
 */
export const bulkSaveHrPayroll = (data: {
  year: number;
  month: number;
  rows: Array<{ contractId: number; mainAmount: number | null }>;
}) =>
  request<ApiResponse<{ saved: number; rows: HrPayrollRow[] }>>(
    "/hr/payroll/bulk",
    { method: "PUT", body: JSON.stringify(data) },
  );

/**
 * Podgląd kalkulacji BEZ zapisu — dialog wypłaty pokazuje wyliczoną stawkę
 * netto i szacowaną wypłatę w trakcie wpisywania kwoty. Liczy backend tą samą
 * funkcją, co przy zapisie, więc podgląd nie rozjeżdża się z wynikiem.
 */
export const previewHrPayroll = (data: HrPayrollSaveInput) =>
  request<ApiResponse<HrPayrollRow>>("/hr/payroll/preview", {
    method: "POST",
    body: JSON.stringify(data),
  });

/**
 * Zbiorcze potwierdzenie przypisań przeniesionych przez carry-over godzin
 * (zdejmuje pytajnik „?" z obiektu/działu). Idempotentne — zwraca liczbę
 * wierszy, które faktycznie zmieniły stan.
 */
export const confirmHrHoursAssignments = (
  ids: number[],
  portal?: HrPortalKey | null,
) =>
  request<ApiResponse<{ confirmed: number }>>(
    `/hr/hours/confirm-assignments${portalQuery(portal)}`,
    { method: "POST", body: JSON.stringify({ ids }) },
  );

export const getHrOffice = (year: number, month: number) =>
  request<ApiResponse<HrOfficeRow[]>>(`/hr/office?year=${year}&month=${month}`);
export const createHrOffice = (data: HrOfficeInput) =>
  request<ApiResponse<HrOfficeRow>>("/hr/office", {
    method: "POST",
    body: JSON.stringify(data),
  });
export const updateHrOffice = (id: number, data: HrOfficeInput) =>
  request<ApiResponse<HrOfficeRow>>(`/hr/office/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
export const deleteHrOffice = (id: number) =>
  request<ApiResponse<null>>(`/hr/office/${id}`, { method: "DELETE" });
/**
 * Przeniesienie szkieletu wpisów biura z poprzedniego miesiąca (pracownik,
 * spółka, etat, stawka — bez kwot). Idempotentne: para (pracownik, spółka)
 * obecna już w miesiącu jest pomijana.
 */
export const carryOverHrOffice = (year: number, month: number) =>
  request<ApiResponse<{ inserted: number }>>("/hr/office/carry-over", {
    method: "POST",
    body: JSON.stringify({ year, month }),
  });

export const getHrSummary = (year: number, month: number) =>
  request<ApiResponse<HrSummary>>(`/hr/summary?year=${year}&month=${month}`);

// ---------------------------------------------------------------------------
// Kadry -> stan miesiąca (zamknięcie okresu; backend: src/routes/hr-month.ts)
// ---------------------------------------------------------------------------

/** Lista kontrolna miesiąca — te same liczby, co pasek „Postęp miesiąca". */
export interface HrMonthChecklist {
  hoursEntries: number;
  hoursFilled: number;
  uncertainAssignments: number;
  contractsWithHours: number;
  contractsWithAmount: number;
  pendingBonus: number;
  missingMain: number;
  officeEntries: number;
  /** Wpisy biura w POPRZEDNIM miesiącu — punkt odniesienia dla pustego biura. */
  prevOfficeEntries: number;
}

export interface HrMonthStatus {
  year: number;
  month: number;
  status: "open" | "closed";
  /** Data ostatniego zamknięcia — zostaje też po ponownym otwarciu. */
  closedAt: string | null;
  closedBy: string | null;
  /** Ostatni powód ponownego otwarcia (historia — w dzienniku zmian). */
  reopenReason: string | null;
  checklist: HrMonthChecklist;
}

export const getHrMonthStatus = (year: number, month: number) =>
  request<ApiResponse<HrMonthStatus>>(
    `/hr/month-status?year=${year}&month=${month}`,
  );

/**
 * KOMPLET DANYCH MIESIĄCA jednym żądaniem (backend: `GET /hr/month`).
 *
 * Ekran Kadr potrzebuje sześciu rzeczy naraz, a wołane osobno kosztowały trzy
 * pełne przebiegi kalkulacji płac (kafle liczą je od nowa, poprzedni miesiąc —
 * jeszcze raz). Tutaj backend liczy je RAZ. Stare, pojedyncze endpointy
 * zostają — używają ich wydruki i dialogi.
 */
export interface HrMonthBundle {
  summary: HrSummary;
  payroll: HrPayrollRow[];
  hours: HrHoursEntry[];
  office: HrOfficeRow[];
  monthStatus: HrMonthStatus;
  /** Kwoty główne poprzedniego miesiąca (podpowiedź „jak ostatnio"). */
  prevAmounts: { contractId: number; mainAmount: number }[];
  /** Sumy poprzedniego miesiąca — różnica pod wartością na kaflach. */
  prevSummary: HrPrevSummary;
  /** Wypłaty poprzedniego miesiąca per umowa — sekcja „Największe zmiany". */
  prevPayroll: HrPrevPayrollRow[];
}

export const getHrMonth = (year: number, month: number) =>
  request<ApiResponse<HrMonthBundle>>(`/hr/month?year=${year}&month=${month}`);

/**
 * Zamknięcie miesiąca. Bez `force` backend odmawia (409), gdy zostały braki
 * (umowy bez kwoty, niepotwierdzone przypisania) — komunikat błędu je wylicza.
 */
export const closeHrMonth = (year: number, month: number, force = false) =>
  request<ApiResponse<HrMonthStatus>>("/hr/month-status/close", {
    method: "POST",
    body: JSON.stringify({ year, month, force }),
  });

/** Ponowne otwarcie — powód jest wymagany i ląduje w dzienniku zmian. */
export const reopenHrMonth = (year: number, month: number, reason: string) =>
  request<ApiResponse<HrMonthStatus>>("/hr/month-status/reopen", {
    method: "POST",
    body: JSON.stringify({ year, month, reason }),
  });

// ---------------------------------------------------------------------------
// Kadry -> Historia (dziennik zmian; backend: src/routes/hr-activity.ts)
// ---------------------------------------------------------------------------

/** Typ encji kadrowej w dzienniku — ten sam zestaw, co `HR_ENTITY_TYPES`. */
export type HrActivityEntityType =
  | "hr_employee"
  | "hr_contract"
  | "hr_hours"
  | "hr_payroll"
  | "hr_office"
  | "hr_object"
  | "hr_department"
  | "hr_norm"
  /** Zamknięcie / ponowne otwarcie miesiąca (entityId = rok*100 + miesiąc). */
  | "hr_month"
  /** Dzień ustawowo wolny; wpis zasiewu całego roku ma entityId = rok. */
  | "hr_holiday";

/** Wpis dziennika Kadr = wpis activity_log + pracownik i okres rozwiązane na serwerze. */
export interface HrActivityEntry extends ActivityEntry {
  /** Pracownik, którego dotyczy wpis (null dla słowników i wierszy już usuniętych). */
  employee: { id: number; fullName: string } | null;
  /** Okres danych miesięcznych w formacie „2026-09” (null dla danych bezokresowych). */
  period: string | null;
}

export interface HrActivityPage {
  items: HrActivityEntry[];
  /** Kursor następnej strony (`created_at|id`) albo null — to już koniec. */
  nextCursor: string | null;
}

export interface HrActivityParams {
  limit?: number;
  cursor?: string | null;
  entityType?: HrActivityEntityType | "";
  userId?: number | null;
  employeeId?: number | null;
  q?: string;
  /** Daty w formacie „2026-09-01”. */
  from?: string;
  to?: string;
}

function hrActivityQuery(p: HrActivityParams): string {
  const qs = new URLSearchParams();
  if (p.limit) qs.set("limit", String(p.limit));
  if (p.cursor) qs.set("cursor", p.cursor);
  if (p.entityType) qs.set("entityType", p.entityType);
  if (p.userId) qs.set("userId", String(p.userId));
  if (p.employeeId) qs.set("employeeId", String(p.employeeId));
  if (p.q?.trim()) qs.set("q", p.q.trim());
  if (p.from) qs.set("from", p.from);
  if (p.to) qs.set("to", p.to);
  const s = qs.toString();
  return s ? `?${s}` : "";
}

/** Oś czasu całego modułu Kadry (strona + kursor). */
export const getHrActivity = (params: HrActivityParams = {}) =>
  request<ApiResponse<HrActivityPage>>(`/hr/activity${hrActivityQuery(params)}`);

/** Autorzy obecni w dzienniku — do selecta filtra „użytkownik”. */
export const getHrActivityUsers = () =>
  request<ApiResponse<{ id: number; label: string }[]>>("/hr/activity/users");

/** Historia jednego pracownika (jego umowy, godziny, wypłaty i wpisy biura). */
export const getHrEmployeeActivity = (id: number, limit = 100) =>
  request<ApiResponse<HrActivityPage>>(`/hr/employees/${id}/activity?limit=${limit}`);

/**
 * Historia pracownika WIDZIANA Z SEKCJI („Godziny działu”): wyłącznie jego
 * wpisy godzin z działów tej sekcji — bez umów, wypłat i biura. Osobny adres
 * od kartotekowego wyżej, bo to inny zakres i inne uprawnienie.
 */
export const getHrPortalEmployeeActivity = (
  id: number,
  portal: HrPortalKey,
  limit = 100,
) =>
  request<ApiResponse<HrActivityPage>>(
    `/hr/activity/employee/${id}?portal=${portal}&limit=${limit}`,
  );

/**
 * Historia JEDNEGO wpisu — pod ikonę „Historia zmian” w wierszu tabeli i sekcję
 * w dialogu edycji. `period` („2026-09”) zawęża do miesiąca; potrzebne dla
 * wypłat, gdzie entityId to umowa, a wpisy są per miesiąc.
 */
export const getHrEntityActivity = (
  entityType: HrActivityEntityType,
  entityId: number,
  opts: {
    period?: string | null;
    limit?: number;
    cursor?: string | null;
    /** Sekcja działowa — bez niej konto „Godzin działu” dostanie 403. */
    portal?: HrPortalKey | null;
  } = {},
) => {
  const qs = new URLSearchParams();
  qs.set("limit", String(opts.limit ?? 100));
  if (opts.period) qs.set("period", opts.period);
  if (opts.portal) qs.set("portal", opts.portal);
  // Kolejna strona („Pokaż więcej") — przy filtrze okresu serwer przewija
  // dziennik dalej, więc kursor jest jedyną drogą do starszych wpisów.
  if (opts.cursor) qs.set("cursor", opts.cursor);
  return request<ApiResponse<HrActivityPage>>(
    `/hr/activity/entity/${entityType}/${entityId}?${qs.toString()}`,
  );
};

// ---------------------------------------------------------------------------
// Magazyn (Techniczny -> Magazyn) — towary, magazyny, dokumenty, ruchy
// ---------------------------------------------------------------------------

export interface WarehouseItem {
  id: number;
  sku: string | null;
  name: string;
  category: string | null;
  /** Producent (Dahua, Hikvision, Satel…) — wolny tekst. */
  manufacturer: string | null;
  unit: string;
  description: string | null;
  /** Cena zakupu netto = koszt własny. null = nikt jej nie podał. */
  purchasePrice: number | null;
  /** Własna cena sprzedaży netto. null = liczona z narzutu firmowego. */
  salePrice: number | null;
  /**
   * Zdjęcie jako data-URL. UWAGA: `GET /items` go NIE niesie (lista z pięcioma
   * zdjęciami ważyła megabajty) — tam przychodzi tylko `hasPhoto`, a samo
   * zdjęcie doczytuje formularz z `GET /items/:id/photo`.
   */
  photoData?: string | null;
  /** Czy kartoteka ma zdjęcie (jedyna informacja o zdjęciu na liście). */
  hasPhoto?: boolean;
  minStock: number | null;
  isAsset: boolean;
  barcode: string | null;
  /**
   * Symbol producenta (MPN). W przeciwieństwie do kodu u dostawcy jest ten sam
   * we wszystkich sklepach, więc to po nim import rozpoznaje „ten towar już mamy”.
   */
  manufacturerCode: string | null;
  isArchived: boolean;
  /** Login (email) osoby, która założyła kartotekę. */
  createdBy: string | null;
  /** Login (email) osoby, która ostatnia zapisała kartotekę. */
  updatedBy: string | null;
  /**
   * Kiedy ostatnio zmieniła się CENA (zakupu albo sprzedaży) — nie kiedy
   * ktokolwiek dotknął rekordu (od tego jest `updatedAt`). null = nie wiadomo,
   * co reguła z `lib/price-age.ts` traktuje jak cenę przeterminowaną.
   */
  priceUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Nazwa autora rozwiązana przez backend; surowy login, gdy konta już nie ma. */
  createdByLabel?: string | null;
  /** Nazwa ostatniego edytora — jak `createdByLabel`. */
  updatedByLabel?: string | null;
  // --- pola wyliczane przez backend (src/lib/margin.ts), tylko do odczytu ---
  /** Cena sprzedaży użyta w praktyce: własna albo z narzutu. */
  effectiveSalePrice: number | null;
  /** Czy `effectiveSalePrice` pochodzi z automatu. */
  salePriceAuto: boolean;
  /** Zysk na jednostce (zł). null = nie da się policzyć (brak ceny zakupu). */
  marginAmount: number | null;
  /** Marża: udział zysku w cenie (%). */
  marginPct: number | null;
  /** Narzut: o ile procent cena przewyższa koszt (%). */
  markupPct: number | null;
  /**
   * Liczba sklepów dostawców przypiętych do towaru — dokładana TYLKO przez
   * `GET /items` (badge „🛒 n” w tabeli). Odpowiedź POST/PUT jej nie niesie,
   * dlatego pole jest opcjonalne.
   */
  sourcesCount?: number;
  /** Nazwy sklepów do dymka przy badge'u — jak `sourcesCount`, tylko z listy. */
  sourceShops?: string[];
}

export interface WarehouseItemInput {
  name: string;
  unit: string;
  sku?: string;
  category?: string;
  manufacturer?: string;
  description?: string;
  /** Pusty string = wyczyść cenę (NULL w bazie), nie zero. */
  purchasePrice?: number | string | null;
  /** Pusty string = wróć do ceny z narzutu firmowego. */
  salePrice?: number | string | null;
  minStock?: number | null;
  isAsset?: boolean;
  barcode?: string;
  /** Symbol producenta (MPN). */
  manufacturerCode?: string;
  photoData?: string | null;
  /** false = przywrócenie towaru z archiwum */
  isArchived?: boolean;
  /**
   * Źródła (sklepy dostawców). `undefined` = NIE RUSZAJ istniejących źródeł
   * (formularz, który ich nie doczytał, nie może ich skasować); tablica =
   * pełna podmiana zbioru — upsert po `shop`, reszta wierszy znika.
   * Powtórzony `shop` w tablicy backend odrzuca (400).
   */
  sources?: WarehouseItemSourceInput[];
}

/** Parametry cenowe firmy używane przez kartotekę magazynu. */
export interface WarehousePricingConfig {
  /** Narzut (%), z którego liczy się cena sprzedaży towaru bez własnej ceny. */
  warehouseMarkup: number;
  /** Próg marży (%) do ostrzeżeń. 0 = wyłączone. */
  minMarginPct: number;
}

/** Ostatnie zatwierdzone przyjęcie towaru — podpowiedź ceny zakupu. */
export interface WarehouseLastPurchase {
  unitPrice: number | null;
  docNumber: string | null;
  confirmedAt: string | null;
  issuedAt: string;
}

export type WarehouseType = "main" | "vehicle" | "employee" | "site" | "other";

export interface WarehouseDef {
  id: number;
  name: string;
  code: string | null;
  type: WarehouseType;
  parentId: number | null;
  isArchived: boolean;
  createdAt: string;
}

export interface WarehouseDefInput {
  name: string;
  code?: string;
  type: WarehouseType;
  parentId?: number | null;
  /** false = przywrócenie magazynu z archiwum */
  isArchived?: boolean;
}

export interface StockEntry {
  itemId: number;
  warehouseId: number;
  quantity: number;
}

/** Towar w słowniku edytora ofert (`GET /offers/catalog/items`) — bez cen zakupu. */
export type OfferCatalogItem = Pick<
  WarehouseItem,
  "id" | "sku" | "name" | "category" | "manufacturer" | "unit" | "isArchived" | "effectiveSalePrice"
>;

/** Stan towaru zsumowany po magazynach (`GET /offers/catalog/stock`). */
export type OfferCatalogStock = Pick<StockEntry, "itemId" | "quantity">;

export type WarehouseDocType = "PZ" | "WZ" | "RW" | "MM";
export type WarehouseDocStatus = "draft" | "confirmed" | "cancelled";

export interface WarehouseDocumentItem {
  id: number;
  documentId: number;
  itemId: number;
  itemName?: string;
  itemUnit?: string;
  quantity: number;
  unitPrice: number | null;
  positionNo: number;
}

export interface WarehouseDocument {
  id: number;
  docType: WarehouseDocType;
  docNumber: string | null;
  status: WarehouseDocStatus;
  warehouseFromId: number | null;
  warehouseToId: number | null;
  contractorName: string | null;
  invoiceNumber: string | null;
  invoiceFileName: string | null;
  hasInvoiceFile?: boolean;
  issuedAt: string;
  confirmedAt: string | null;
  notes: string | null;
  createdBy: string | null;
  itemCount?: number;
  warehouseFromName?: string | null;
  warehouseToName?: string | null;
  items?: WarehouseDocumentItem[];
}

export interface WarehouseDocumentItemInput {
  itemId: number;
  quantity: number;
  unitPrice?: number | null;
}

/**
 * Body dokumentu (POST i PUT). PUT szkicu = pełna podmiana nagłówka jak POST:
 * brak/null pola opcjonalnego czyści wartość — dlatego pola tekstowe wysyłamy
 * jawnie (`wartość || null`), nigdy przez pominięcie.
 */
export interface WarehouseDocumentInput {
  docType: WarehouseDocType;
  warehouseFromId?: number | null;
  warehouseToId?: number | null;
  contractorName?: string | null;
  invoiceNumber?: string | null;
  /** Wyjątek od pełnej podmiany: undefined = zachowaj załącznik (bez zmian),
   *  null = usuń istniejący, string = podmień. */
  invoiceFileName?: string | null;
  invoiceFileData?: string | null;
  issuedAt?: string;
  notes?: string | null;
  items: WarehouseDocumentItemInput[];
  /** true = zapisz i od razu zatwierdź atomowo (nadaje numer, księguje ruchy) */
  confirm?: boolean;
}

export interface WarehouseMovement {
  id: number;
  itemId: number;
  itemName: string;
  itemUnit: string;
  warehouseId: number;
  warehouseName: string;
  quantityDelta: number;
  documentId: number;
  docNumber: string | null;
  docType: WarehouseDocType | null;
  createdAt: string;
  createdBy: string | null;
}

// ---------------------------------------------------------------------------
// Import towaru z zapisanej strony sklepu dostawcy
//
// Typy PRZEPISANE 1:1 z `src/lib/shop-import/types.ts` i `src/routes/warehouse.ts`
// — front świadomie nie importuje z backendu, więc każda zmiana pola po tamtej
// stronie musi trafić także tutaj (kontrakt opisany w planie, sekcja 4).
// ---------------------------------------------------------------------------

/** Parser dedykowany sklepu; „generic” = tylko dane z JSON-LD/og/microdata. */
export type ShopParserId = "samal" | "janex" | "eltrox" | "grodno" | "generic";

/**
 * Co właściwie znaczy znaleziona cena. „unknown” = jedna cena bez etykiety →
 * backend NIE proponuje ceny zakupu, człowiek wskazuje netto/brutto w panelu.
 */
export type ShopPriceKind = "net" | "gross" | "both" | "unknown";

/** Skąd wzięliśmy adres produktu (i tym samym domenę sklepu). */
export type ShopDetectedBy =
  | "urlHint"
  | "savedFrom"
  | "canonical"
  | "ogUrl"
  | "jsonLd"
  | "hiddenInput"
  | "linkHost"
  | "none";

export interface ParsedAttribute {
  name: string;
  value: string;
}

export interface ShopParseDiagnostics {
  /** Pola, które parser wypełnił. */
  recognized: string[];
  /** Pola, których nie znalazł — to lista do kalibracji parsera. */
  missing: string[];
  warnings: string[];
  shopDetectedBy: ShopDetectedBy;
  parserUsed: ShopParserId;
  parserVersion: string;
  htmlBytes: number;
  charset: string;
}

export interface ParsedProduct {
  /** Domena sklepu bez „www.”. Może być PUSTA (`shopDetectedBy: "none"`). */
  shop: string;
  shopLabel: string;
  url: string | null;
  name: string | null;
  supplierCode: string | null;
  supplierProductId: string | null;
  manufacturer: string | null;
  manufacturerCode: string | null;
  ean: string | null;
  priceNet: number | null;
  priceGross: number | null;
  priceKind: ShopPriceKind;
  vatRate: number | null;
  currency: string;
  stock: number | null;
  stockText: string | null;
  unit: string | null;
  category: string | null;
  descriptionText: string | null;
  attributes: ParsedAttribute[];
  loggedIn: boolean;
  /** PRZESŁANKI (także negatywne!) — nie „dowody zalogowania”. */
  loginSignals: string[];
  accountLabel: string | null;
  imageUrl: string | null;
  diagnostics: ShopParseDiagnostics;
}

/** Propozycja pól kartoteki towaru (człowiek zatwierdza w panelu). */
export interface ShopImportSuggestedItem {
  name: string | null;
  /** Nasz indeks nadaje człowiek — sklep nigdy go nie zna, więc zawsze null. */
  sku: string | null;
  category: string | null;
  manufacturer: string | null;
  manufacturerCode: string | null;
  barcode: string | null;
  unit: string | null;
  purchasePrice: number | null;
  description: string | null;
}

/** Powód dopasowania — kolejność = malejąca pewność. */
export type ShopImportMatchReason =
  | "source"
  | "ean"
  | "manufacturerCode"
  | "sku"
  | "name";

/** „Ten towar już mamy” — pytanie zadawane PRZED zapisem, żeby nie robić duplikatu. */
export interface ShopImportMatch {
  id: number;
  name: string;
  sku: string | null;
  manufacturer: string | null;
  manufacturerCode: string | null;
  barcode: string | null;
  purchasePrice: number | null;
  salePrice: number | null;
  unit: string;
  isArchived: boolean;
  reason: ShopImportMatchReason;
  confidence: "exact" | "likely";
}

export interface ShopImportParseResult {
  parsed: ParsedProduct;
  suggestedItem: ShopImportSuggestedItem;
  suggestedSource: WarehouseItemSourceInput;
  matches: ShopImportMatch[];
  /** Zdjęcie pobrane z og:image, już przeskalowane (data-URL) albo null. */
  photoData: string | null;
  photoWarning: string | null;
}

/** Źródło towaru = „ten towar kupujemy w tym sklepie, pod tym kodem, ostatnio za tyle”. */
export interface WarehouseItemSource {
  id: number;
  itemId: number;
  /** Domena sklepu bez „www.” — klucz tożsamości (UNIQUE z itemId). */
  shop: string;
  shopLabel: string | null;
  productUrl: string | null;
  supplierCode: string | null;
  supplierProductId: string | null;
  lastPriceNet: number | null;
  lastPriceGross: number | null;
  vatRate: number | null;
  currency: string;
  lastStock: number | null;
  /** Czy strona, z której wzięliśmy dane, była zapisana PO ZALOGOWANIU. */
  loggedIn: boolean;
  fetchedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Tylko z `GET /items/:id/sources?raw=1` — zrzut z parsera. */
  raw?: unknown;
}

/**
 * Body źródła. Pole NIEPRZYSŁANE = null (nie „zostaw jak było”): źródło jest
 * spójnym zestawem z jednego odczytu, więc scalanie po polach dałoby cenę
 * z dziś i stan z zeszłego miesiąca. Wyjątek: `fetchedAt` = „odczytano teraz”.
 */
export interface WarehouseItemSourceInput {
  shop: string;
  shopLabel?: string | null;
  productUrl?: string | null;
  supplierCode?: string | null;
  supplierProductId?: string | null;
  lastPriceNet?: number | string | null;
  lastPriceGross?: number | string | null;
  vatRate?: number | string | null;
  currency?: string | null;
  lastStock?: number | null;
  loggedIn?: boolean;
  raw?: unknown;
  fetchedAt?: string;
}

/**
 * Wiersz kolejki „Do dodania z wtyczki” (`GET /warehouse/import/inbox`).
 *
 * Lista jest ŚWIADOMIE lekka: bez `parsed` i bez zdjęcia (do 1 MB base64 na
 * wpis) — pełną propozycję ściąga `getImportInboxEntry` dopiero przy otwarciu
 * formularza. `matchItemId` to „ten produkt już mamy w kartotece” wyliczone
 * przy zapisie wiersza po stronie serwera, nie w panelu.
 */
export interface PluginInboxEntry {
  id: number;
  /** `queued` = jeszcze nietknięty, `opened` = ktoś go już otwierał. */
  status: "queued" | "opened";
  /** `open` = klik „Dodaj do towarów Alfa”, `queue` = „Dodaj do kolejki”. */
  mode: "open" | "queue";
  shop: string;
  shopLabel: string | null;
  name: string | null;
  pageTitle: string | null;
  productUrl: string | null;
  priceNet: number | null;
  matchCount: number;
  matchItemId: number | null;
  hasPhoto: boolean;
  createdAt: string;
  expiresAt: string;
}

/** Pełna propozycja z kolejki = odpowiedź `/import/parse` + skąd przyszła. */
export type PluginInboxDetail = ShopImportParseResult & {
  inboxId: number;
  matchItemId: number | null;
};

/**
 * Stan tokenu wtyczki. `masked` („abcd…wxyz”) wystarcza, żeby po rotacji
 * poznać, że token się zmienił — pełny sekret opuszcza serwer WYŁĄCZNIE
 * w `config.js` w strumieniu ZIP.
 */
export interface PluginTokenInfo {
  hasToken: boolean;
  masked: string | null;
  createdAt: string | null;
  /**
   * Adres aplikacji, który serwer WPISZE do paczki (`config.js`). Panel go
   * pokazuje, bo przy osobnym devie i produkcji ZIP wygląda identycznie,
   * a wskazuje inne środowisko — i bez tej informacji nie da się tego poznać.
   */
  baseUrl: string;
}

/** Sklep obsługiwany przez wtyczkę; `calibrated=false` = parser do kalibracji. */
export interface PluginShopInfo {
  shop: string;
  label: string;
  parser: string;
  calibrated: boolean;
}

export const warehouseApi = {
  // Towary (kartoteka)
  async getItems(includeArchived = false) {
    return request<ApiResponse<WarehouseItem[]>>(
      `/warehouse/items${includeArchived ? "?includeArchived=1" : ""}`
    );
  },

  async createItem(data: WarehouseItemInput) {
    return request<ApiResponse<WarehouseItem>>("/warehouse/items", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** PUT = pełna podmiana kartoteki (backend waliduje komplet pól). */
  async updateItem(id: number, data: WarehouseItemInput) {
    return request<ApiResponse<WarehouseItem>>(`/warehouse/items/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  /** „Cena aktualna — potwierdź”: odświeża datę ceny bez zmiany kwot (wpis w dzienniku). */
  async confirmItemPrice(id: number) {
    return request<ApiResponse<WarehouseItem>>(`/warehouse/items/${id}/confirm-price`, { method: "POST" });
  },

  /** DELETE = archiwizacja towaru (nie usuwa historii) */
  async archiveItem(id: number) {
    return request<ApiResponse<null>>(`/warehouse/items/${id}`, {
      method: "DELETE",
    });
  },

  /**
   * Przywrócenie z archiwum. Lustro DELETE — przestawia WYŁĄCZNIE flagę.
   * Nie wolno tego robić PUT-em: pełna podmiana kartoteki z body odtworzonego
   * z listy gubi ceny, producenta i zdjęcie (lista ich nie niesie).
   */
  async restoreItem(id: number) {
    return request<ApiResponse<WarehouseItem>>(
      `/warehouse/items/${id}/restore`,
      { method: "POST" }
    );
  },

  /** Zdjęcie towaru (data-URL) — lista go nie niesie, formularz doczytuje osobno. */
  async getItemPhoto(id: number) {
    return request<ApiResponse<{ photoData: string }>>(
      `/warehouse/items/${id}/photo`
    );
  },

  /** Cena z ostatniego zatwierdzonego PZ (null = towar nigdy nie był przyjęty z ceną). */
  async getLastPurchase(id: number) {
    return request<ApiResponse<WarehouseLastPurchase | null>>(
      `/warehouse/items/${id}/last-purchase`
    );
  },

  /** Narzut firmowy i próg marży — do liczenia cen na żywo w formularzu magazynu. */
  async getPricingConfig() {
    return request<ApiResponse<WarehousePricingConfig>>(
      "/warehouse/pricing-config"
    );
  },

  // --- Źródła towaru (sklepy dostawców) ---

  /** Źródła towaru; `raw` = dołóż zrzut z parsera (bywa dziesiątki KB). */
  async getItemSources(id: number, raw = false) {
    return request<ApiResponse<WarehouseItemSource[]>>(
      `/warehouse/items/${id}/sources${raw ? "?raw=1" : ""}`
    );
  },

  /**
   * Zapis JEDNEGO źródła („Odśwież z pliku” przy istniejącym towarze).
   * Sklep jest w adresie, bo to on identyfikuje wiersz — PUT jest idempotentny.
   * Ciało to PEŁNA podmiana pól źródła (pominięte pole = null).
   */
  async upsertItemSource(
    id: number,
    shop: string,
    data: Omit<WarehouseItemSourceInput, "shop">
  ) {
    return request<ApiResponse<WarehouseItemSource>>(
      `/warehouse/items/${id}/sources/${encodeURIComponent(shop)}`,
      { method: "PUT", body: JSON.stringify(data) }
    );
  },

  async deleteItemSource(id: number, sourceId: number) {
    return request<ApiResponse<{ id: number }>>(
      `/warehouse/items/${id}/sources/${sourceId}`,
      { method: "DELETE" }
    );
  },

  // --- Import z zapisanej strony sklepu (nic nie zapisuje) ---

  /**
   * Zapisana strona produktu (Ctrl+S → „Strona sieci Web, kompletna”) → propozycja
   * kartoteki. `url` przydaje się, gdy parser nie umiał wyprowadzić adresu ze
   * strony; `fetchImage: false` pomija pobieranie zdjęcia z sklepu.
   */
  async parseShopPage(
    file: File,
    url?: string,
    opts?: { fetchImage?: boolean }
  ) {
    const fd = new FormData();
    fd.append("file", file);
    if (url) fd.append("url", url);
    return requestMultipart<ApiResponse<ShopImportParseResult>>(
      `/warehouse/import/parse${opts?.fetchImage === false ? "?fetchImage=0" : ""}`,
      fd
    );
  },

  /**
   * To samo z gołym HTML-em. Wtyczka przeglądarki NIE woła tej trasy — ma
   * własną, tokenową (`POST /api/plugin/import`, bez cookie sesji). Ten wariant
   * został dla panelu i testów.
   */
  async parseShopHtml(
    html: string,
    url?: string,
    opts?: { fetchImage?: boolean }
  ) {
    return request<ApiResponse<ShopImportParseResult>>(
      `/warehouse/import/parse${opts?.fetchImage === false ? "?fetchImage=0" : ""}`,
      { method: "POST", body: JSON.stringify({ html, url }) }
    );
  },

  // --- Kolejka propozycji z wtyczki przeglądarki ---

  /** „Do dodania z wtyczki” — moje wiersze `queued` + `opened`, nieprzeterminowane. */
  async getImportInbox() {
    return request<ApiResponse<PluginInboxEntry[]>>("/warehouse/import/inbox");
  },

  /** Sam licznik — bez ciągnięcia listy. */
  async getImportInboxCount() {
    return request<ApiResponse<{ queued: number }>>(
      "/warehouse/import/inbox/count"
    );
  },

  /**
   * Pełna propozycja do formularza towaru (kształt 1:1 z `/import/parse`).
   * UWAGA: odczyt PRZESTAWIA status wiersza na `opened`, więc nie wołamy tego
   * „na wszelki wypadek” przy renderowaniu listy.
   */
  async getImportInboxEntry(id: number) {
    return request<ApiResponse<PluginInboxDetail>>(
      `/warehouse/import/inbox/${id}`
    );
  },

  /** „Nie chcę tego” — wiersz znika z listy i nie wraca przy kolejnym kliku w sklepie. */
  async discardImportInbox(id: number) {
    return request<ApiResponse<{ id: number; status: string }>>(
      `/warehouse/import/inbox/${id}/discard`,
      { method: "POST" }
    );
  },

  /** Wołane PO udanym zapisie kartoteki z tej propozycji. */
  async markImportInboxDone(id: number) {
    return request<ApiResponse<{ id: number; status: string }>>(
      `/warehouse/import/inbox/${id}/done`,
      { method: "POST" }
    );
  },

  // --- Wtyczka: token, obsługiwane sklepy, paczka ---

  async getPluginToken() {
    return request<ApiResponse<PluginTokenInfo>>("/warehouse/plugin/token");
  },

  /** Nowy token = wszystkie wcześniej pobrane paczki przestają działać. */
  async rotatePluginToken() {
    return request<ApiResponse<PluginTokenInfo>>(
      "/warehouse/plugin/token/rotate",
      { method: "POST" }
    );
  },

  async revokePluginToken() {
    return request<ApiResponse<PluginTokenInfo>>("/warehouse/plugin/token", {
      method: "DELETE",
    });
  },

  async getPluginShops() {
    return request<ApiResponse<PluginShopInfo[]>>("/warehouse/plugin/shops");
  },

  /**
   * Pobranie paczki ZIP. Świadomie NIE przez `request`: odpowiedź to plik
   * binarny, a nie `{success,data}`, więc `response.json()` wyłożyłoby się na
   * pierwszym bajcie. Błąd serwera JEST JSON-em — dlatego przy `!res.ok`
   * wyciągamy z niego komunikat, zamiast pokazywać „Request failed”.
   *
   * Klik w link robimy sami (`<a download>` + `revokeObjectURL`), a nie
   * `window.location`: dzięki temu żądanie leci fetchem z nagłówkiem
   * identyfikatora karty jak każde inne i można obsłużyć błąd.
   */
  async downloadPlugin(): Promise<void> {
    const res = await fetch(`${API_BASE}/warehouse/plugin/download`, {
      headers: { [CLIENT_ID_HEADER]: CLIENT_ID },
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw Object.assign(
        new Error(
          data.error || `Nie udało się pobrać paczki wtyczki (${res.status})`
        ),
        { status: res.status }
      );
    }
    const url = URL.createObjectURL(await res.blob());
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = "alfa-magazyn-wtyczka.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      // Zwolnienie zaraz po kliknięciu jest bezpieczne: przeglądarka trzyma
      // własną referencję do bloba na czas zapisywania pliku.
      URL.revokeObjectURL(url);
    }
  },

  // Magazyny
  async getWarehouses() {
    return request<ApiResponse<WarehouseDef[]>>("/warehouse/warehouses");
  },

  async createWarehouse(data: WarehouseDefInput) {
    return request<ApiResponse<WarehouseDef>>("/warehouse/warehouses", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** PUT = pełna podmiana definicji magazynu (backend waliduje komplet pól). */
  async updateWarehouse(id: number, data: WarehouseDefInput) {
    return request<ApiResponse<WarehouseDef>>(`/warehouse/warehouses/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  /** DELETE = archiwizacja magazynu (400 przy niezerowym stanie) */
  async archiveWarehouse(id: number) {
    return request<ApiResponse<null>>(`/warehouse/warehouses/${id}`, {
      method: "DELETE",
    });
  },

  // Stany (tylko niezerowe wpisy)
  async getStock() {
    return request<ApiResponse<StockEntry[]>>("/warehouse/stock");
  },

  // Dokumenty
  async getDocuments(params?: {
    type?: string;
    status?: string;
    /** Maks. liczba dokumentów (backend domyślnie 500). */
    limit?: number;
  }) {
    const searchParams = new URLSearchParams();
    if (params?.type) searchParams.set("type", params.type);
    if (params?.status) searchParams.set("status", params.status);
    if (params?.limit) searchParams.set("limit", String(params.limit));
    const query = searchParams.toString();
    return request<ApiResponse<WarehouseDocument[]>>(
      `/warehouse/documents${query ? `?${query}` : ""}`
    );
  },

  async getDocument(id: number) {
    return request<ApiResponse<WarehouseDocument>>(`/warehouse/documents/${id}`);
  },

  async getDocumentInvoice(id: number) {
    return request<ApiResponse<{ fileName: string; data: string }>>(
      `/warehouse/documents/${id}/invoice`
    );
  },

  async createDocument(data: WarehouseDocumentInput) {
    return request<ApiResponse<WarehouseDocument>>("/warehouse/documents", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /**
   * PUT szkicu = pełna podmiana nagłówka i pozycji; `confirm: true` = zapisz
   * i zatwierdź atomowo w jednej transakcji (błąd stanu → nic nie zapisane).
   */
  async updateDocument(id: number, data: WarehouseDocumentInput) {
    return request<ApiResponse<WarehouseDocument>>(
      `/warehouse/documents/${id}`,
      { method: "PUT", body: JSON.stringify(data) }
    );
  },

  async confirmDocument(id: number) {
    return request<ApiResponse<WarehouseDocument>>(
      `/warehouse/documents/${id}/confirm`,
      { method: "POST" }
    );
  },

  /** Storno zatwierdzonego dokumentu */
  async cancelDocument(id: number) {
    return request<ApiResponse<WarehouseDocument>>(
      `/warehouse/documents/${id}/cancel`,
      { method: "POST" }
    );
  },

  /** Usuwanie tylko szkiców */
  async deleteDocument(id: number) {
    return request<ApiResponse<null>>(`/warehouse/documents/${id}`, {
      method: "DELETE",
    });
  },

  // Ruchy magazynowe
  async getMovements(params?: {
    itemId?: number;
    warehouseId?: number;
    limit?: number;
  }) {
    const searchParams = new URLSearchParams();
    if (params?.itemId) searchParams.set("itemId", String(params.itemId));
    if (params?.warehouseId)
      searchParams.set("warehouseId", String(params.warehouseId));
    if (params?.limit) searchParams.set("limit", String(params.limit));
    const query = searchParams.toString();
    return request<ApiResponse<WarehouseMovement[]>>(
      `/warehouse/movements${query ? `?${query}` : ""}`
    );
  },
};

// --- ADMIN: zarządzanie użytkownikami ---

/**
 * Rola konta. `technik` to nie „user z dodatkiem”, tylko konto zamknięte
 * w panelu `/technik` (podwykonawcy) — backend odcina mu resztę API.
 */
export type AdminUserRole = "user" | "admin" | "technik";

export interface AdminUser {
  id: number;
  email: string;
  displayName: string;
  role: AdminUserRole;
  permissions: Record<string, "view" | "edit">;
  /**
   * Technik z kartoteki powiązany z tym kontem (`technicians.user_id`), albo
   * `null`. Poza `version` — powiązanie to kolumna w kartotece techników, nie
   * pole konta, więc nie podlega optimistic lockowi.
   */
  technicianId: number | null;
  /**
   * Czy powiązany technik jest AKTYWNY (`null` = konto bez powiązania).
   * Dezaktywacja w kartotece odcina panel technika, ale powiązania nie zdejmuje
   * — bez tej flagi lista kont pokazywała „powiązany”, a sam technik czytał
   * „konto nie jest powiązane z technikiem”. Panel dopisuje „(nieaktywny)”.
   */
  technicianActive: boolean | null;
  version: number;
  createdAt?: string;
}

export interface AdminTabDef {
  key: string;
  label: string;
  group: string;
}

/** Technik do selecta „Powiązany technik” — wąski wycinek kartoteki. */
export interface AdminTechnicianLite {
  id: number;
  firstName: string;
  lastName: string;
  company: string | null;
  /** `internal` = pracownik, `external` = podwykonawca. */
  type: "internal" | "external";
  active: boolean;
  /** Konto, do którego technik jest już podpięty (`null` = wolny). */
  userId: number | null;
}

export const getAdminTabs = () =>
  request<ApiResponse<AdminTabDef[]>>("/admin/tabs");

export const getAdminUsers = () =>
  request<ApiResponse<AdminUser[]>>("/admin/users");

export const getAdminTechniciansLite = () =>
  request<ApiResponse<AdminTechnicianLite[]>>("/admin/technicians-lite");

export interface AdminCreateUserInput {
  email: string;
  password: string;
  displayName?: string;
  role?: AdminUserRole;
  permissions?: Record<string, "view" | "edit">;
  /** `null` = bez powiązania; pominięcie pola = backend niczego nie rusza. */
  technicianId?: number | null;
}

export const createAdminUser = (data: AdminCreateUserInput) =>
  request<ApiResponse<AdminUser>>("/admin/users", {
    method: "POST",
    body: JSON.stringify(data),
  });

export interface AdminUpdateUserInput {
  displayName?: string;
  role?: AdminUserRole;
  permissions?: Record<string, "view" | "edit">;
  /** `null` = zdejmij powiązanie; pominięcie pola = zostaw jak było. */
  technicianId?: number | null;
  /** Wersja wczytana przez klienta — backend odrzuci zapis (409), jeśli w
   *  międzyczasie ktoś inny zmienił tego użytkownika (optimistic concurrency). */
  expectedVersion?: number;
}

export const updateAdminUser = (id: number, data: AdminUpdateUserInput) =>
  request<ApiResponse<AdminUser>>(`/admin/users/${id}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });

export const setAdminUserPassword = (id: number, password: string) =>
  request<ApiResponse<null>>(`/admin/users/${id}/password`, {
    method: "PUT",
    body: JSON.stringify({ password }),
  });

export const deleteAdminUser = (id: number) =>
  request<ApiResponse<null>>(`/admin/users/${id}`, { method: "DELETE" });

// ---------------------------------------------------------------------------
// Kalendarz (dział techniczny) + globalny activity_log
// ---------------------------------------------------------------------------

/**
 * Dział, do którego należy wiersz `calendar_events`. Jeden silnik kalendarza,
 * dwie konfiguracje (patrz `@/lib/calendar-config`); backend filtruje wierszowo.
 */
export type CalendarDepartment = "technical" | "handlowy";

export type CalendarEventType =
  | "serwis"
  | "montaz"
  | "wizja"
  | "demontaz"
  | "biuro"
  | "przygotowanie"
  | "konserwacja"
  /** Wyjazd po nagrania z monitoringu (zgranie materiału / przegląd CCTV na obiekcie). */
  | "nagranie"
  | "urlop"
  /** Kafelek wskazujący na istniejącą notatkę (ręcznie albo ze wzmianki daty w treści). */
  | "notatka"
  // --- Typy działu handlowego (`department = "handlowy"`). `wizja`, `urlop`
  // i `notatka` są wspólne dla obu działów — patrz DEPARTMENT_TYPE_ORDER.
  | "spotkanie"
  | "telefon"
  | "email"
  | "zadanie"
  | "prezentacja"
  /** Termin bez czynności: deadline oferty, decyzja klienta, przetarg. */
  | "termin";

export type CalendarEventStatus = "planned" | "confirmed" | "done" | "cancelled";

/** Rozliczenie wydarzenia (null = nie dotyczy). */
export type CalendarBilling = "warranty" | "free" | "paid";

/** Skrót protokołu przypiętego do wydarzenia (jawnie `protocolId` albo protokół realizacji). */
export interface CalendarEventProtocol {
  id: number;
  number: string;
  status: "draft" | "final";
  signedAt: string | null;
  workDate?: string;
}

/**
 * Skrót realizacji powiązanej z wydarzeniem (`calendar_events.realization_id`).
 * Brak pola w odpowiedzi = starszy backend (traktujemy jak `null`).
 */
export interface CalendarEventRealization {
  id: number;
  /** YYYY-MM-DD */
  date: string;
  site: string;
  kind: RealizationKind;
  invoiced: boolean;
  /** Suma netto (amountHours + amountMaterial + amountKm - discount). */
  total: number;
}

/**
 * Skrót wyceny przypiętej do wydarzenia (jawnie `quoteId` albo wycena realizacji).
 * Powstaje automatycznie dla prac PŁATNYCH — patrz src/lib/calendar-realizations.ts.
 */
export interface CalendarEventQuote {
  id: number;
  number: string;
  /** YYYY-MM-DD */
  date: string;
  /** Suma netto pozycji (ilość × cena). */
  total: number;
  /** Liczba pozycji z wpisaną ilością — 0 = wycena pusta (szkic z cennika). */
  filledItems: number;
}

export type CalendarSeriesFreq =
  | "weekly"
  | "monthly"
  | "quarterly"
  | "semiannual"
  | "yearly";

export interface CalendarSeries {
  id: number;
  freq: CalendarSeriesFreq;
  interval: number;
  until: string | null;
  count: number | null;
}

export interface CalendarRecurrenceInput {
  freq: CalendarSeriesFreq;
  interval?: number;
  until?: string | null;
  count?: number | null;
}

export interface CalendarEventTechnician {
  id: number;
  firstName: string;
  lastName: string;
}

/** Handlowiec przypisany do wydarzenia handlowego (`calendar_event_salespeople`). */
export interface CalendarEventSalesperson {
  id: number;
  firstName: string;
  lastName: string;
}

export interface CalendarEvent {
  id: number;
  type: CalendarEventType;
  title: string;
  description: string | null;
  location: string | null;
  /** ISO lokalny bez strefy: "YYYY-MM-DDTHH:MM" (all-day: "YYYY-MM-DD"). */
  startAt: string;
  /** Dla all-day koniec jest EXCLUSIVE (jak w FullCalendar). */
  endAt: string;
  allDay: boolean;
  status: CalendarEventStatus;
  department: CalendarDepartment;
  objectId: number | null;
  objectName: string | null;
  orderId: number | null;
  realizationId: number | null;
  /** Rozliczenie: warranty | free | paid | null. Brak = null (starszy backend). */
  billing?: CalendarBilling | null;
  /** Jawnie przypięty protokół (null → protokół realizacji, jeśli jest). */
  protocolId?: number | null;
  /** Wyliczone przez backend: protokół z `protocolId` albo z realizacji. */
  protocol?: CalendarEventProtocol | null;
  /** Skrót realizacji z `realizationId`. Brak pola = starszy backend. */
  realization?: CalendarEventRealization | null;
  /** Jawnie przypięta wycena (null → wycena realizacji, jeśli jest). */
  quoteId?: number | null;
  /** Wyliczone przez backend: wycena z `quoteId` albo z realizacji. */
  quote?: CalendarEventQuote | null;
  /** `true` = realizacja została ręcznie odpięta; automat jej nie odtworzy. */
  realizationOptout: boolean;
  /** Znaczniki z panelu technika (ISO UTC): rozpoczęte i niezakończone = „w toku”. */
  startedAt?: string | null;
  finishedAt?: string | null;
  technicians: CalendarEventTechnician[];
  /**
   * Przypisani handlowcy (`department = "handlowy"`). Odpowiednik `technicians`
   * dla drugiego działu — celowo osobne pole, nie polimorficzne `assignees`;
   * most nad różnicą robi `assigneesOf()` z `@/lib/calendar-config`.
   */
  salespeople?: CalendarEventSalesperson[];
  /** Szansa sprzedaży, do której wydarzenie należy (tylko dział handlowy). */
  leadId?: number | null;
  leadTitle?: string | null;
  leadStage?: LeadStage | null;
  /** Osoba kontaktowa, z którą jest spotkanie / telefon. */
  contactId?: number | null;
  contactName?: string | null;
  /** Telefon osoby kontaktowej — lista aktywności robi z niego link `tel:`. */
  contactPhone?: string | null;
  createdBy: number | null;
  createdByLabel: string | null;
  updatedBy: number | null;
  updatedByLabel: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  seriesId: number | null;
  series?: CalendarSeries | null;
  /** Opcjonalnie od backendu: pozycja wystąpienia w serii (badge "5/8"). */
  seriesIndex?: number;
  seriesTotal?: number;
  /** Tylko w odpowiedzi POST z recurrence. */
  occurrencesCount?: number;
  /** Liczba notatek (lista + szczegóły). Brak = 0 (starszy backend). */
  notesCount?: number;
  /** Notatki — tylko w GET /calendar/events/:id. */
  notes?: CalendarNote[];
  /** Typ `notatka`: notatka, na którą wskazuje kafelek. Brak pola = starszy backend. */
  noteId?: number | null;
  /** Klucz wzmianki, z której powstał kafelek (`null` = podpięty ręcznie). */
  noteMention?: string | null;
  /** Skrót notatki źródłowej — tylko dla `type === "notatka"`. */
  sourceNote?: CalendarNoteRef | null;
}

/**
 * Skrót notatki wraz z jej wydarzeniem źródłowym — używany przez wyszukiwarkę
 * notatek (`calendarApi.searchNotes`) i przez `sourceNote` kafelka typu `notatka`.
 */
export interface CalendarNoteRef {
  id: number;
  eventId: number;
  eventTitle: string;
  eventStartAt: string;
  eventType: CalendarEventType;
  text: string;
  userLabel: string | null;
  createdAt: string;
  attachmentsCount: number;
  /** Tylko w `sourceNote`; wyszukiwarka pola nie zwraca. */
  source?: CalendarNoteSource;
  /** Rodzaj wpisu; dla maila `text` ma już prefiks „📧 temat”. Brak = starszy backend. */
  kind?: CalendarNoteKind;
}

export type CalendarNoteSource = "user" | "assistant" | "system";
/** „text” = zwykły wpis dziennika, „email” = mail z Outlooka (pole `mail`). */
export type CalendarNoteKind = "text" | "email";

/** Załącznik notatki (obrazki serwer konwertuje do WebP — `fileName` może różnić się od oryginału). */
export interface CalendarNoteAttachment {
  id: number;
  fileName: string;
  mime: string;
  size: number;
  kind: "image" | "file";
  /**
   * „upload” = plik dodany ręcznie, „msg” = wypakowany z maila .msg przy zapisie
   * notatki (migracja 0096). Brak = starszy backend — traktuj jak „upload”.
   */
  origin?: "upload" | "msg";
  width: number | null;
  height: number | null;
  /** Ścieżka względem origin (`/api/calendar/attachments/:id`); `?download=1` wymusza pobranie. */
  url: string;
  /**
   * Metadane zdjęcia: data wykonania, pinezka, aparat, parametry oryginału.
   * `null` = zdjęcie ich nie miało; BRAK POLA = starszy backend (traktuj jak `null`).
   */
  meta?: AttachmentMeta | null;
}

/** Limity załączników notatki — zgodne z backendem (walidacja po stronie klienta). */
export const CALENDAR_ATTACHMENT_MAX_FILES = 15;
export const CALENDAR_ATTACHMENT_MAX_SIZE = 5 * 1024 * 1024;
export const CALENDAR_ATTACHMENT_ACCEPT =
  "image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.csv,.txt,.rtf,.msg,.eml";

/**
 * Nagłówek maila w notatce `kind === "email"` — dokładnie te pola, które
 * backend trzyma w kolumnach `mail_*` (migracja 0094).
 */
export interface CalendarNoteMailHeader {
  subject: string;
  /** „Jan Kowalski <jan@x.pl>” albo sam adres. */
  from: string;
  to: string[];
  cc: string[];
  /** ISO 8601 albo null. */
  sentAt: string | null;
  /**
   * NAZWY załączników maila — także tych, których nie dało się wypakować
   * (nieobsługiwany typ, >5 MB). Brak = starszy backend / zwykła notatka.
   */
  attachments?: string[];
}

/** Obiekt podpowiedziany po adresach z maila (src/lib/mail-object-match.ts). */
export interface MailObjectSuggestion {
  objectId: number;
  objectName: string;
  contractorName: string | null;
  /** Adresy z maila, które doprowadziły do tego obiektu. */
  matchedEmails: string[];
  /** „object_contact” = kontakt przypięty do obiektu (mocna przesłanka). */
  via: "object_contact" | "contractor";
}

/** Metadane załącznika maila BEZ bajtów — chipy w szkicu notatki (przed zapisem). */
export interface ParsedMsgAttachmentMeta {
  name: string;
  /** MIME z maila; bywa pusty — wtedy typ rozstrzyga rozszerzenie. */
  mime: string;
  size: number;
  isImage: boolean;
}

/** Mail `.msg` z Outlooka rozłożony przez backend (src/lib/outlook-msg.ts). */
export interface ParsedOutlookMsg {
  subject: string;
  from: string;
  to: string[];
  cc: string[];
  /** ISO 8601 albo null, gdy plik nie niósł daty. */
  sentAt: string | null;
  bodyText: string;
  /** Same nazwy załączników maila (z mailami zagnieżdżonymi włącznie). */
  attachments: string[];
  /** Załączniki z treścią — bez bajtów. Brak = starszy backend. */
  attachmentsMeta?: ParsedMsgAttachmentMeta[];
}

/**
 * Odpowiedź `POST /calendar/events/:id/notes`. `skippedAttachments` (tylko przy
 * wypakowywaniu z maila) to nazwy załączników, których backend NIE zapisał —
 * nieobsługiwany typ, ponad 5 MB albo limit 15 plików.
 */
export type CalendarAddNoteResponse = ApiResponse<CalendarNote> & { skippedAttachments?: string[] };

/** Odpowiedź `POST /calendar/msg/parse` — nic jeszcze nie zapisano. */
export interface CalendarMsgParseResult {
  parsed: ParsedOutlookMsg;
  /** Nagłówek do zapisania przy notatce (`kind='email'`). */
  mail: CalendarNoteMailHeader;
  /** SAMA treść maila — nagłówek renderuje karta notatki, nie tekst. */
  noteText: string;
  /** Temat bez „RE:/FW:/ODP.:”, przycięty do 200 znaków. */
  suggestedTitle: string;
  /** Obiekty podpowiedziane po adresach (posortowane: kontakt obiektu → liczba trafień). */
  objectSuggestions: MailObjectSuggestion[];
}

/** Notatka do wydarzenia (dziennik) — osobna od `description` (stały opis). */
export interface CalendarNote {
  id: number;
  eventId: number;
  userId: number | null;
  userLabel: string | null;
  source: CalendarNoteSource;
  /** Brak = starszy backend (traktuj jak „text”). */
  kind?: CalendarNoteKind;
  /** Dla maila: SAMA treść (body) — nagłówek renderuje UI z pola `mail`. */
  text: string;
  /** Nagłówek maila; null/brak dla zwykłej notatki. */
  mail?: CalendarNoteMailHeader | null;
  createdAt: string;
  updatedAt: string;
  /** Brak = starszy backend bez załączników. */
  attachments?: CalendarNoteAttachment[];
  /** Wzmianki dat w treści (`@piątek`, `@15.09`…). Brak = starszy backend. */
  mentions?: CalendarNoteMention[];
  /** Wszystkie żywe kafelki `notatka` tej notatki (także podpięte ręcznie). */
  linkedEventIds?: number[];
  /**
   * Id żywej kopii tej notatki w kartotece obiektu (`object_notes`) albo `null`.
   * Front pokazuje wtedy chip „w obiekcie” zamiast przycisku „Do obiektu”.
   */
  objectNoteId: number | null;
}

/** Wzmianka daty w treści notatki (parser: `@/lib/note-mentions`). */
export interface CalendarNoteMention {
  /** Dokładny fragment tekstu, np. „@piątek”. */
  raw: string;
  /** Klucz znormalizowany („piatek”, „jutro”, „2026-09-15”). */
  key: string;
  /** Rozstrzygnięta data „YYYY-MM-DD”. */
  date: string;
  /** Etykieta, np. „piątek 11.09”. */
  label: string;
  /** Kafelek `notatka` powstały z tej wzmianki (null = jeszcze nie ma / usunięty). */
  eventId: number | null;
}

export interface CalendarEventWithHistory extends CalendarEvent {
  history: ActivityEntry[];
}

export interface CalendarEventInput {
  type: CalendarEventType;
  title: string;
  description?: string | null;
  location?: string | null;
  startAt: string;
  endAt: string;
  allDay: boolean;
  status?: CalendarEventStatus;
  objectId?: number | null;
  orderId?: number | null;
  /** Ręczne podpięcie (id realizacji) / odpięcie (`null`). */
  realizationId?: number | null;
  /** `true` = nie twórz realizacji automatem (ustawiane przez „Odepnij”); `false` = włącz automat. */
  realizationOptout?: boolean;
  /** Rozliczenie (null = nie dotyczy; ignorowane dla urlop/biuro/przygotowanie). */
  billing?: CalendarBilling | null;
  /** Jawnie przypięty protokół (null = odepnij → protokół realizacji / brak). */
  protocolId?: number | null;
  /** Jawnie przypięta wycena (null = odepnij → wycena realizacji / brak). */
  quoteId?: number | null;
  technicianIds: number[];
  /**
   * Dział wiersza. Brak = `"technical"` (backend przyjmuje domyślną wartość),
   * a `PUT` działu już nie zmienia — przekazanie innego kończy się 400.
   */
  department?: CalendarDepartment;
  /** Przypisani handlowcy — odpowiednik `technicianIds` dla działu handlowego. */
  salespersonIds?: number[];
  /** Szansa sprzedaży (tylko dział handlowy; techniczny dostaje `null`). */
  leadId?: number | null;
  /** Osoba kontaktowa — musi należeć do szansy albo jej kontrahenta. */
  contactId?: number | null;
  recurrence?: CalendarRecurrenceInput | null;
  /** Tylko dla `type === "notatka"`: notatka, na którą wskazuje kafelek. */
  noteId?: number | null;
}

export interface CalendarMoveInput {
  startAt: string;
  endAt: string;
  allDay: boolean;
}

/** Zakres operacji na wystąpieniu serii. */
export type CalendarSeriesScope = "this" | "future" | "all";

export type ActivityAction =
  | "created"
  | "updated"
  | "deleted"
  | "restored"
  | "shared"
  | "unshared"
  | "moved"
  | "assigned"
  | "unassigned"
  | "status_changed"
  | "note_added"
  | "note_updated"
  | "note_deleted";

export interface ActivityEventRef {
  id: number;
  title: string;
  type: CalendarEventType;
  startAt: string;
  endAt: string;
  allDay: boolean;
  status: CalendarEventStatus;
  deletedAt: string | null;
}

export interface ActivityEntry {
  id: number;
  entityType: string;
  entityId: number;
  objectId: number | null;
  userId: number | null;
  userLabel: string | null;
  action: ActivityAction | string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  summary: string | null;
  createdAt: string;
  event?: ActivityEventRef | null;
}

export interface CalendarEventsQuery {
  from: string;
  to: string;
  type?: CalendarEventType[];
  /** Jeden technik albo lista (backend przyjmuje "1,2,3"). */
  technicianId?: number | number[];
  objectId?: number;
  status?: CalendarEventStatus | CalendarEventStatus[];
  /** Rozliczenie; "none" = bez rozliczenia (NULL). */
  billing?: (CalendarBilling | "none")[];
  /** "with" = z protokołem, "without" = wykonane prace bez protokołu. */
  protocol?: "with" | "without";
  includeDeleted?: boolean;
  /** Dział; brak = wszystkie widoczne dla użytkownika (backend zawęża wierszowo). */
  department?: CalendarDepartment;
  /** Handlowcy (backend przyjmuje "1,2,3"); "me" = handlowiec zalogowanego konta. */
  salespersonId?: number[] | "me";
  /** Wydarzenia jednej szansy sprzedaży. */
  leadId?: number;
  /** Wydarzenia z jedną osobą kontaktową. */
  contactId?: number;
}

export interface CalendarConflictsQuery {
  /** Kolizje techników (dział techniczny). Pusta lista / brak = pytamy o handlowców. */
  technicianIds?: number[];
  /** Kolizje handlowców — dla wydarzeń działu handlowego (zamiast techników). */
  salespersonIds?: number[];
  startAt: string;
  endAt: string;
  excludeId?: number;
}

/** Kolizja z GET /calendar/conflicts — `conflictKind: "urlop"` = technik na urlopie. */
export interface CalendarConflict extends CalendarEvent {
  conflictKind: "urlop" | "event";
}

/** Urlopy technika w zakresie (GET /calendar/availability). */
export interface TechnicianLeave {
  eventId: number;
  title: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  status: CalendarEventStatus;
}

export interface TechnicianAvailability {
  technicianId: number;
  firstName: string;
  lastName: string;
  leaves: TechnicianLeave[];
}

/** To samo dla handlowców (`GET /calendar/availability?department=handlowy`). */
export interface SalespersonAvailability {
  salespersonId: number;
  firstName: string;
  lastName: string;
  leaves: TechnicianLeave[];
}

/** Wiersz dostępności niezależnie od działu — id czyta `availabilityAssigneeId`. */
export type CalendarAvailability = TechnicianAvailability | SalespersonAvailability;

export const availabilityAssigneeId = (row: CalendarAvailability): number =>
  "technicianId" in row ? row.technicianId : row.salespersonId;

// --- Pogoda przy wydarzeniach (Open-Meteo + ostrzeżenia IMGW) -------------
// Kształty 1:1 z `src/lib/weather.ts` na backendzie.

/** Ostrzeżenie meteorologiczne IMGW obowiązujące w dniu wydarzenia. */
export interface WeatherWarning {
  /** Nazwa zjawiska, np. „Silny wiatr”. */
  event: string;
  /** Stopień IMGW: 1 żółty, 2 pomarańczowy, 3 czerwony. */
  level: 1 | 2 | 3;
  from: string;
  to: string;
  text: string;
}

/** Skrót pogody dla wydarzenia — do znaczników na kafelkach/kartach. */
export interface WeatherBrief {
  /** YYYY-MM-DD dnia wydarzenia. */
  date: string;
  /** Reprezentatywny kod WMO okna wydarzenia (z godziną: [start, koniec); all-day: 07–18). */
  code: number;
  /** Średnia temperatura okna wydarzenia. */
  tempC: number;
  /** Z godziną: min/max okna. All-day: min/max doby. */
  tempMinC: number;
  tempMaxC: number;
  /** Suma opadów w oknie. */
  precipMm: number;
  /** Maks. prawdopodobieństwo opadu w oknie. */
  precipProb: number | null;
  /** Maks. wiatr w oknie. */
  windKmh: number;
  /** Maks. stopień ostrzeżeń IMGW w dniu wydarzenia (0 = brak). */
  warningLevel: 0 | 1 | 2 | 3;
  /** Okno („HH:MM”), z którego policzono prognozę — tylko dla wydarzeń z godziną. */
  window: { from: string; to: string } | null;
  /** Punkt prognozy; `label` mówi skąd (adres / obiekt / biuro). */
  point: { lat: number; lng: number; label: string | null };
}

export interface WeatherHour {
  time: string;
  tempC: number;
  code: number;
  precipProb: number | null;
  precipMm: number;
  windKmh: number;
}

export interface WeatherDay {
  date: string;
  code: number;
  tempMinC: number;
  tempMaxC: number;
  precipMm: number;
  precipProb: number | null;
  windKmh: number;
}

/** Pełna prognoza dla wydarzenia — godziny dnia, 7 dni, ostrzeżenia, linki. */
export interface WeatherDetail extends WeatherBrief {
  hourly: WeatherHour[];
  daily: WeatherDay[];
  warnings: WeatherWarning[];
  county: string | null;
  links: { windy: string; imgw: string };
  fetchedAt: string;
}

/** Maks. liczba id w jednym zapytaniu `calendarApi.weather` (limit backendu). */
export const WEATHER_BATCH_MAX = 200;

const scopeQuery = (scope?: CalendarSeriesScope) =>
  scope && scope !== "this" ? `?scope=${scope}` : "";

/** Protokół w kształcie pickera kalendarza (`GET /calendar/pick/protocols`). */
export interface CalendarPickProtocol {
  id: number;
  number: string;
  status: "draft" | "final";
  signedAt: string | null;
  workDate: string;
  clientName: string | null;
  clientCity: string | null;
  site: string | null;
}

/** Wycena w kształcie pickera kalendarza (`GET /calendar/pick/quotes`). */
export interface CalendarPickQuote {
  id: number;
  number: string;
  date: string;
  site: string | null;
  address: string | null;
  total: number;
  filledItems: number;
}

/** Realizacja w kształcie pickera kalendarza (`GET /calendar/pick/realizations`). */
export interface CalendarPickRealization {
  id: number;
  date: string;
  site: string;
  kind: RealizationKind;
  invoiced: boolean;
  total: number;
  note: string | null;
}

export const calendarApi = {
  /**
   * Kontakty szansy i jej kontrahenta do pickera w dialogu wydarzenia handlowego
   * (`/contacts` jest zamknięty dla samego kalendarza handlowego).
   */
  async pickContacts(leadId: number) {
    return request<ApiResponse<CalendarPickContact[]>>(`/calendar/pick/contacts?leadId=${leadId}`);
  },

  /**
   * Pickery „podepnij protokół / wycenę / realizację” w dialogu kalendarza
   * technicznego — wąskie skróty pod `/calendar`, bo pełne `/protocols`, `/quotes`
   * i `/realizations` wymagają kluczy tych modułów (i niosą koszty).
   */
  async pickProtocols(params: { q?: string; limit?: number } = {}) {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.limit) sp.set("limit", String(params.limit));
    const q = sp.toString();
    return request<ApiResponse<CalendarPickProtocol[]>>(`/calendar/pick/protocols${q ? `?${q}` : ""}`);
  },

  async pickQuotes(params: { q?: string; limit?: number } = {}) {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.limit) sp.set("limit", String(params.limit));
    const q = sp.toString();
    return request<ApiResponse<CalendarPickQuote[]>>(`/calendar/pick/quotes${q ? `?${q}` : ""}`);
  },

  async pickRealizations(year: number, month: number) {
    return request<ApiResponse<CalendarPickRealization[]>>(
      `/calendar/pick/realizations?year=${year}&month=${month}`
    );
  },

  async getEvents(params: CalendarEventsQuery) {
    const sp = new URLSearchParams();
    sp.set("from", params.from);
    sp.set("to", params.to);
    if (params.type?.length) sp.set("type", params.type.join(","));
    const techs = Array.isArray(params.technicianId) ? params.technicianId : params.technicianId ? [params.technicianId] : [];
    if (techs.length) sp.set("technicianId", techs.join(","));
    if (params.objectId) sp.set("objectId", String(params.objectId));
    const statuses = Array.isArray(params.status) ? params.status : params.status ? [params.status] : [];
    if (statuses.length) sp.set("status", statuses.join(","));
    if (params.billing?.length) sp.set("billing", params.billing.join(","));
    if (params.protocol) sp.set("protocol", params.protocol);
    if (params.includeDeleted) sp.set("includeDeleted", "1");
    if (params.department) sp.set("department", params.department);
    // "me" idzie dosłownie — backend podmienia je na handlowca zalogowanego konta
    // (a bez dopasowania zwraca pusty zbiór, nie „wszystko").
    if (params.salespersonId === "me") sp.set("salespersonId", "me");
    else if (params.salespersonId?.length) sp.set("salespersonId", params.salespersonId.join(","));
    if (params.leadId) sp.set("leadId", String(params.leadId));
    if (params.contactId) sp.set("contactId", String(params.contactId));
    return request<ApiResponse<CalendarEvent[]>>(
      `/calendar/events?${sp.toString()}`
    );
  },

  async getEvent(id: number) {
    return request<ApiResponse<CalendarEventWithHistory>>(
      `/calendar/events/${id}`
    );
  },

  /**
   * Punkty i macierz odległości dla planera trasy. Backend odpowiada z cache'u,
   * więc `pending: true` znaczy „trasa dolicza się w tle” — warto dopytać za chwilę.
   * `eventIds` zawęża plan do wydarzeń widocznych po filtrach widoku.
   */
  async getDayRoute(date: string, eventIds?: number[]) {
    const sp = new URLSearchParams({ date });
    if (eventIds?.length) sp.set("eventIds", eventIds.join(","));
    return request<ApiResponse<DayRoute>>(`/calendar/day-route?${sp.toString()}`);
  },

  async create(data: CalendarEventInput) {
    return request<ApiResponse<CalendarEvent>>("/calendar/events", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** PUT = pełna aktualizacja; `scope` tylko dla wystąpień serii. */
  async update(id: number, data: CalendarEventInput, scope?: CalendarSeriesScope) {
    return request<ApiResponse<CalendarEvent>>(
      `/calendar/events/${id}${scopeQuery(scope)}`,
      { method: "PUT", body: JSON.stringify(data) }
    );
  },

  /** Drag&drop / resize w kalendarzu. */
  async move(id: number, data: CalendarMoveInput) {
    return request<ApiResponse<CalendarEvent>>(`/calendar/events/${id}/move`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Soft delete; `scope` tylko dla wystąpień serii. */
  async remove(id: number, scope?: CalendarSeriesScope) {
    return request<ApiResponse<null>>(
      `/calendar/events/${id}${scopeQuery(scope)}`,
      { method: "DELETE" }
    );
  },

  async restore(id: number) {
    return request<ApiResponse<CalendarEvent>>(
      `/calendar/events/${id}/restore`,
      { method: "POST" }
    );
  },

  /** Kolizje terminów techników albo handlowców (ostrzeżenie, nie blokada). */
  async conflicts(params: CalendarConflictsQuery) {
    const sp = new URLSearchParams();
    if (params.technicianIds?.length) sp.set("technicianIds", params.technicianIds.join(","));
    if (params.salespersonIds?.length) sp.set("salespersonIds", params.salespersonIds.join(","));
    sp.set("startAt", params.startAt);
    sp.set("endAt", params.endAt);
    if (params.excludeId) sp.set("excludeId", String(params.excludeId));
    return request<ApiResponse<CalendarConflict[]>>(
      `/calendar/conflicts?${sp.toString()}`
    );
  },

  /**
   * Urlopy przypisanych nachodzące na zakres [from, to) — do oznaczania w dialogu.
   * Bez `department` (dotychczasowe wywołania) wiersze są per technik; z
   * `department: "handlowy"` per handlowiec, stąd typ zwrotny zależny od argumentu.
   */
  async availability<D extends CalendarDepartment | undefined = undefined>(
    from: string,
    to: string,
    department?: D
  ): Promise<
    ApiResponse<D extends "handlowy" ? SalespersonAvailability[] : TechnicianAvailability[]>
  > {
    const sp = new URLSearchParams({ from, to });
    if (department) sp.set("department", department);
    return request<
      ApiResponse<D extends "handlowy" ? SalespersonAvailability[] : TechnicianAvailability[]>
    >(`/calendar/availability?${sp.toString()}`);
  },

  async objectEvents(objectId: number) {
    return request<ApiResponse<CalendarEvent[]>>(
      `/calendar/objects/${objectId}/events`
    );
  },

  // --- Pogoda ---

  /**
   * Skróty pogody dla wielu wydarzeń naraz (jeden request na widok).
   * Klucze `items` to id jako stringi; `null` = brak prognozy. Maks. 200 id.
   *
   * `retry` to id, dla których `null` jest TYMCZASOWE (brak sieci, brak danych dla dnia,
   * wyczerpany limit świeżych geokodowań w batchu) — warto o nie spytać jeszcze raz.
   * Id spoza `retry` z `null` nie mają pogody z definicji: urlop, dzień poza oknem
   * [dziś-2, dziś+15], brak możliwego do ustalenia punktu. Starszy backend `retry` nie zwraca.
   */
  async weather(ids: number[]) {
    return request<ApiResponse<{ items: Record<string, WeatherBrief | null>; retry?: number[] }>>(
      `/calendar/weather?ids=${ids.join(",")}`
    );
  },

  /** Pełna prognoza dla jednego wydarzenia; `null` = brak prognozy. */
  async eventWeather(id: number) {
    return request<ApiResponse<WeatherDetail | null>>(
      `/calendar/events/${id}/weather`
    );
  },

  // --- Notatki (dziennik wydarzenia) — zapisywane od razu, niezależnie od formularza ---

  async notes(eventId: number) {
    return request<ApiResponse<CalendarNote[]>>(`/calendar/events/${eventId}/notes`);
  },

  /**
   * Wyszukiwarka notatek do podpięcia kafelka typu `notatka` — nieskasowane notatki
   * nieskasowanych wydarzeń typu ≠ notatka, od najnowszych. `q` szuka w treści notatki
   * i w tytule wydarzenia; limit maks. 50.
   */
  async searchNotes(q?: string, limit = 20) {
    const sp = new URLSearchParams();
    if (q?.trim()) sp.set("q", q.trim());
    sp.set("limit", String(Math.min(Math.max(1, limit), 50)));
    return request<ApiResponse<CalendarNoteRef[]>>(`/calendar/notes/search?${sp.toString()}`);
  },

  /**
   * `copyToObject` = zapisz kopię notatki także w kartotece obiektu wydarzenia.
   * Wymaga wydarzenia z obiektem, uprawnienia edit do klucza `objects`
   * i NIEPUSTEJ treści (same załączniki backend odrzuca komunikatem).
   */
  async addNote(eventId: number, text: string, opts?: { copyToObject?: boolean }) {
    return request<ApiResponse<CalendarNote>>(`/calendar/events/${eventId}/notes`, {
      method: "POST",
      body: JSON.stringify(opts?.copyToObject ? { text, copyToObject: true } : { text }),
    });
  },

  /**
   * Notatka z załącznikami — multipart (`text` + wiele pól `files`). Tekst może
   * być pusty, gdy są pliki albo gdy jedzie nagłówek maila (`mail`) — wtedy
   * backend zapisuje wpis jako `kind='email'`.
   */
  async addNoteWithFiles(
    eventId: number,
    text: string,
    files: File[],
    opts?: {
      copyToObject?: boolean;
      mail?: CalendarNoteMailHeader | null;
      extractMsgAttachments?: boolean;
      /** Metadane zdjęć, wyrównane indeksami z `files` (`null` = plik bez nich). */
      photoMeta?: (PhotoMetaInput | null)[];
    }
  ) {
    const formData = new FormData();
    formData.append("text", text);
    for (const f of files) formData.append("files", f, f.name);
    // Bez tego pola zdjęcie BEZ EXIF-u nie ma w odpowiedzi żadnych metadanych —
    // a „Wgrany plik” i wymiary oryginału warto pokazać także przy zrzucie ekranu.
    if (opts?.photoMeta?.some((m) => m != null)) {
      formData.append("photoMeta", JSON.stringify(opts.photoMeta));
    }
    // Multipart nie zna booleanów — backend czyta „1”.
    if (opts?.copyToObject) formData.append("copyToObject", "1");
    // Nagłówek maila jako JSON w jednym polu (backend: parseMailField).
    if (opts?.mail) formData.append("mail", JSON.stringify(opts.mail));
    // Wypakowanie załączników z jadącego obok pliku .msg (backend pomija te, których nie wolno zapisać).
    if (opts?.extractMsgAttachments) formData.append("extractMsgAttachments", "1");
    return requestMultipart<CalendarAddNoteResponse>(`/calendar/events/${eventId}/notes`, formData);
  },

  /**
   * Kopiuje ISTNIEJĄCĄ notatkę wydarzenia do kartoteki jego obiektu.
   * Idempotentne — przy istniejącej kopii zwraca ją bez tworzenia drugiej.
   */
  async copyNoteToObject(noteId: number) {
    return request<ApiResponse<ObjectNote>>(`/calendar/notes/${noteId}/copy-to-object`, {
      method: "POST",
    });
  },

  /** Usuwa załącznik notatki; autor lub admin. */
  async deleteNoteAttachment(attachmentId: number) {
    return request<ApiResponse<null>>(`/calendar/attachments/${attachmentId}`, { method: "DELETE" });
  },

  /** Autor lub admin. */
  async updateNote(noteId: number, text: string) {
    return request<ApiResponse<CalendarNote>>(`/calendar/notes/${noteId}`, {
      method: "PUT",
      body: JSON.stringify({ text }),
    });
  },

  /** Soft delete; autor lub admin. */
  async deleteNote(noteId: number) {
    return request<ApiResponse<null>>(`/calendar/notes/${noteId}`, { method: "DELETE" });
  },

  /**
   * Czyta mail `.msg` upuszczony na kalendarz — NIC nie zapisuje. Zwraca gotowy
   * tytuł wydarzenia i tekst pierwszej notatki; sam plik front dokłada potem
   * jako załącznik notatki (`addNoteWithFiles`).
   */
  async parseMsg(file: File, department: CalendarDepartment) {
    const fd = new FormData();
    fd.append("file", file, file.name);
    // Dział idzie i w polu, i w query — backend czyta oba, a proxy bywa wybredne.
    fd.append("department", department);
    return requestMultipart<ApiResponse<CalendarMsgParseResult>>(
      `/calendar/msg/parse?department=${encodeURIComponent(department)}`,
      fd
    );
  },

  /** Bieżący token ICS (null, jeśli jeszcze nie wygenerowano) — bez rotacji. */
  async getFeedToken() {
    return request<ApiResponse<{ token: string; url: string } | null>>(
      "/calendar/feed-token"
    );
  },

  /** Generuje / rotuje token subskrypcji ICS dla zalogowanego użytkownika. */
  async feedToken() {
    return request<ApiResponse<{ token: string; url: string }>>(
      "/calendar/feed-token",
      { method: "POST" }
    );
  },
};

// ---------------------------------------------------------------------------
// Kalendarz „na żywo" — SSE /calendar/live
// ---------------------------------------------------------------------------

/** Rodzaj zmiany w sygnale SSE (src/lib/calendar-live.ts po stronie backendu). */
export type CalendarChangeKind =
  | "created"
  | "updated"
  | "moved"
  | "deleted"
  | "restored"
  | "notes";

export interface CalendarLiveChange {
  department: CalendarDepartment;
  kind: CalendarChangeKind;
  /** Id wydarzeń objętych zmianą (może być puste — sygnał „przeładuj"). */
  ids: number[];
  /** Kto zmienił — informacyjnie (etykieta, logi). NIE służy do pomijania sygnału. */
  actorUserId: number | null;
  /**
   * Która KARTA zmieniła (`CLIENT_ID`). Pomijamy sygnał tylko dla własnej karty — inne
   * karty i urządzenia tej samej osoby mają się odświeżyć. `null` = zapis spoza przeglądarki.
   */
  actorClientId: string | null;
  ts: number;
}

/**
 * Subskrypcja sygnałów o zmianach w kalendarzu. Zwraca funkcję sprzątającą.
 *
 * EventSource NIE wysyła nagłówków ani ciała — autoryzacja idzie wyłącznie z cookie
 * `alfa_session` (żądanie same-origin, w dev przez proxy Vite). Ponowne łączenie po
 * zerwaniu robi sama przeglądarka wg `retry:` przysłanego przez serwer, więc nie ma tu
 * własnej pętli — wystarczy zamknąć strumień w cleanupie.
 *
 * Sygnał NIE niesie danych wydarzenia: odbiorca po nim woła zwykłe `getEvents()`, które
 * nadal pilnuje uprawnień. Backend wysyła wyłącznie działy, które wolno oglądać.
 */
export function subscribeCalendarLive(
  onChange: (change: CalendarLiveChange) => void,
  opts?: {
    department?: CalendarDepartment;
    onError?: (e: Event) => void;
    /**
     * Wołane po WZNOWIENIU strumienia (drugie i kolejne `ready`): sygnały
     * z przerwy (restart backendu, uśpiona karta) przepadają, bo broker nie ma
     * powtórki — odbiorca ma wtedy sam dociągnąć stan.
     */
    onReconnect?: () => void;
  }
): () => void {
  // Brak EventSource (stary webview, test w node) = po prostu bez odświeżania na żywo.
  if (typeof window === "undefined" || typeof window.EventSource === "undefined") return () => {};
  const qs = opts?.department ? `?department=${encodeURIComponent(opts.department)}` : "";
  const es = new EventSource(`${API_BASE}/calendar/live${qs}`, { withCredentials: true });
  const onMessage = (e: MessageEvent<string>) => {
    try {
      onChange(JSON.parse(e.data) as CalendarLiveChange);
    } catch {
      /* uszkodzona ramka — ignoruj, następna i tak przyjdzie */
    }
  };
  es.addEventListener("calendar", onMessage as EventListener);
  let everReady = false;
  const onReady = () => {
    if (everReady) opts?.onReconnect?.();
    everReady = true;
  };
  es.addEventListener("ready", onReady);
  if (opts?.onError) es.addEventListener("error", opts.onError);
  return () => {
    es.removeEventListener("ready", onReady);
    es.removeEventListener("calendar", onMessage as EventListener);
    if (opts?.onError) es.removeEventListener("error", opts.onError);
    es.close();
  };
}

// ---------------------------------------------------------------------------
// Zapisane zestawy filtrów kalendarza (per użytkownik) — /calendar/filter-sets
// ---------------------------------------------------------------------------

/**
 * Filtry zapisane w zestawie — te same klucze, co localStorage `alfa.calendar.filters`,
 * plus opcjonalnie widok i weekendy (zapisywane tylko gdy user zaznaczy checkbox).
 * Backend waliduje białą listą i wycina nieznane klucze/wartości.
 */
export interface CalendarFilterSetFilters {
  types: CalendarEventType[];
  statuses: CalendarEventStatus[];
  billings: (CalendarBilling | "none")[];
  technicianIds: number[];
  protocol: "" | "with" | "without";
  realization: "" | "with" | "without";
  /**
   * Filtr „Utworzył” (id użytkowników; 0 = wydarzenia bez autora). Opcjonalne —
   * zestawy zapisane przed wprowadzeniem filtra nie mają tego pola.
   */
  createdByIds?: number[];
  /** "dayGridMonth" | "timeGridWeek" | "timeGridDay" | "listWeek" | "board" */
  view?: string;
  weekends?: boolean;
}

export interface CalendarFilterSet {
  id: number;
  name: string;
  filters: CalendarFilterSetFilters;
  isDefault: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

/** Limit zestawów na użytkownika (musi zgadzać się z MAX_FILTER_SETS na backendzie). */
export const CALENDAR_FILTER_SET_LIMIT = 20;
/** Maksymalna długość nazwy zestawu (backend: FILTER_SET_NAME_MAX). */
export const CALENDAR_FILTER_SET_NAME_MAX = 60;

export const calendarFilterSetsApi = {
  async list() {
    return request<ApiResponse<CalendarFilterSet[]>>("/calendar/filter-sets");
  },

  async create(payload: { name: string; filters: CalendarFilterSetFilters; isDefault?: boolean }) {
    return request<ApiResponse<CalendarFilterSet>>("/calendar/filter-sets", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** Częściowa aktualizacja: nazwa (zmiana nazwy) i/lub filters (nadpisanie bieżącymi). */
  async update(
    id: number,
    payload: { name?: string; filters?: CalendarFilterSetFilters; isDefault?: boolean; sortOrder?: number }
  ) {
    return request<ApiResponse<CalendarFilterSet>>(`/calendar/filter-sets/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  async remove(id: number) {
    return request<ApiResponse<{ id: number }>>(`/calendar/filter-sets/${id}`, { method: "DELETE" });
  },

  /** Ustawia zestaw jako domyślny (odznacza pozostałe); zwraca całą, świeżą listę. */
  async setDefault(id: number) {
    return request<ApiResponse<CalendarFilterSet[]>>(`/calendar/filter-sets/${id}/default`, {
      method: "POST",
    });
  },
};

export const activityApi = {
  async object(objectId: number, limit = 100) {
    return request<ApiResponse<ActivityEntry[]>>(
      `/activity/object/${objectId}?limit=${limit}`
    );
  },

  /** Ostatnie wpisy wydarzeń kalendarza; `department` zawęża do jednego działu. */
  async recent(limit = 50, department?: string) {
    const dep = department ? `&department=${encodeURIComponent(department)}` : "";
    return request<ApiResponse<ActivityEntry[]>>(
      `/activity/recent?limit=${limit}${dep}`
    );
  },
};

// ---------------------------------------------------------------------------
// Asystent kalendarza (admin-only) — kontrakt: scratchpad/ASSISTANT_CONTRACT.md
// ---------------------------------------------------------------------------

export interface AssistantStatus {
  configured: boolean;
  model: string;
  keySource: "env" | "file" | "db" | null;
  /** Czy asystent jest włączony w ustawieniach administracyjnych. */
  enabled?: boolean;
  /** Czy bieżący użytkownik ma dostęp do asystenta (admin lub edytor kalendarza wg `access`). */
  allowed?: boolean;
  /** Czytelny powód, gdy `configured === false` lub `enabled === false`. */
  reason?: string;
  persona?: { name: string; greeting: string; suggestions: string[] };
  access?: "admins" | "calendar_editors";
  /** Limit kroków narzędzi w jednej turze (do wiersza „Krok n/max”); brak → front zakłada 8. */
  maxSteps?: number;
  /** Maksymalna długość wiadomości użytkownika (znaki); brak → 4000. */
  messageMaxChars?: number;
  turnTimeoutMs?: number;
  /** Technik dopasowany do bieżącego użytkownika (imię i nazwisko) — „Przypisz mnie”; null gdy brak. */
  technicianId?: number | null;
}

export interface AssistantChat {
  id: number;
  title: string | null;
  updatedAt: string;
}

/** Wynik `propose_event` (output tool-parta) — NIE zapisany event, tylko propozycja. */
export interface AssistantProposal extends CalendarEventInput {
  objectName?: string | null;
  technicianNames?: string[];
  /** Liczba notatek istniejącego wydarzenia (propozycje edycji); brak = 0. */
  notesCount?: number;
}

export interface AssistantProposalOutput {
  proposal?: AssistantProposal;
  needsConfirmation?: boolean;
  error?: string;
}

/** Opcja pytania `ask_choice` — przycisk w karcie wyboru. */
export interface AssistantChoiceOption {
  label: string;
  /** Tekst wysyłany jako odpowiedź (domyślnie label). */
  value?: string;
  /** Drobny opis pod etykietą (dla obiektów: adres, miasto). */
  hint?: string;
  /** Id obiektu z find_object — podgląd karty obiektu. */
  objectId?: number;
  /** Id technika (opcja „wybierz technika”). */
  technicianId?: number;
  /** Zakres slotu (opcje z find_free_slots) — front podświetla termin na siatce. */
  startAt?: string;
  endAt?: string;
  /**
   * Gotowa akcja (kontrakt ASSISTANT_CHOICE_ACTION_CONTRACT.md): klik wystawia kartę
   * zmiany/propozycji od razu przez POST /choose, bez drugiej tury modelu.
   */
  action?: AssistantChoiceAction;
  /** Podgląd wyniku akcji (change → resolved[0]; event → proposal) — do skrótu pod etykietą. */
  actionPreview?: AssistantResolvedChange | AssistantProposal;
  /** Akcja odrzucona przez backend (opcja zachowuje się jak zwykła). */
  actionError?: string;
}

/** Akcja przypięta do opcji `ask_choice`. */
export type AssistantChoiceAction =
  | { kind: "change"; change: AssistantChange }
  | { kind: "event"; event: CalendarEventInput };

/** Wiadomość UI (ai@7 UIMessage) zwracana przez backend — typ luźny, jak w `messages()`. */
export interface AssistantUIMessage {
  id: string;
  role: "user" | "assistant" | "system";
  parts: unknown[];
}

/** Odpowiedź POST /assistant/chats/:id/choose. */
export type AssistantChooseResult =
  | { fallback: true }
  | { fallback?: false; userMessage: AssistantUIMessage; assistantMessage: AssistantUIMessage };

/** Wynik `show_events` — karta listy wydarzeń (elementy w kształcie `AssistantBriefEvent`, jak list_events/search_events). */
export interface AssistantShowEventsOutput {
  events: AssistantBriefEvent[];
  title: string | null;
  note: string | null;
  count: number;
  suggestActions: boolean;
  /** Id z wejścia, których nie znaleziono. */
  missing?: number[];
  /** Zestawienie: sekcje karty (null = płaska lista). */
  groupBy?: AssistantShowEventsGroupBy | null;
  /** Zakres zestawienia do nagłówka (`to` exclusive). */
  range?: { from: string; to: string } | null;
}

export type AssistantShowEventsGroupBy = "day" | "technician" | "object" | "type";

/** Szybka akcja z karty listy wydarzeń (POST /assistant/chats/:id/quick-change). `assign_me` = dopisz mnie do techników. */
export type AssistantQuickChangeKind = "done" | "cancel" | "confirm" | "restore" | "delete" | "assign_me";

export interface AssistantQuickChangeBody {
  eventId: number;
  kind: AssistantQuickChangeKind;
  note?: string;
  fromToolCallId?: string;
}

/** Błąd API asystenta z kodem z backendu (`forbidden` / `invalid` / `busy`). */
export class AssistantApiError extends Error {
  code?: string;
  status: number;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "AssistantApiError";
    this.status = status;
    this.code = code;
  }
}

/** Wynik `ask_choice` — karta pytania z przyciskami. */
export interface AssistantChoiceOutput {
  awaitingUserChoice?: boolean;
  question: string;
  options: AssistantChoiceOption[];
  allowCustom?: boolean;
  multi?: boolean;
}

/** Wynik `check_conflicts` — ostrzeżenia przy karcie propozycji. */
export interface AssistantConflict {
  id: number;
  title: string;
  type: string;
  startAt: string;
  endAt: string;
  kind: "event" | "urlop";
  technicians?: string[] | { id: number; name: string }[];
}

// --- Modyfikacje istniejących wydarzeń (`propose_changes`) — kontrakt: ASSISTANT_UPDATES_CONTRACT.md ---

/** Skrót wydarzenia w wyniku `propose_changes` (before/after). Pola opcjonalne — kodujemy defensywnie. */
export interface AssistantBriefEvent {
  id?: number;
  title?: string;
  type?: string;
  startAt?: string;
  endAt?: string;
  allDay?: boolean;
  status?: string;
  objectId?: number | null;
  objectName?: string | null;
  location?: string | null;
  description?: string | null;
  technicianIds?: number[];
  /** Backend: `technicians: {id,name}[]`; starsze kształty: `technicianNames`. */
  technicians?: { id: number; name: string }[];
  technicianNames?: string[];
  seriesId?: number | null;
  deleted?: boolean;
  deletedAt?: string | null;
  /** Liczba notatek (brak = 0). */
  notesCount?: number;
  /** Rozliczenie (warranty | free | paid | null). */
  billing?: CalendarBilling | null;
  /** Skrót protokołu (list_events/get_event: `signed` boolean; propose_changes: `signedAt`). */
  protocol?: { id: number; number: string; status: "draft" | "final"; signedAt?: string | null; signed?: boolean } | null;
}

export type AssistantChangeKind = "update" | "status" | "cancel" | "delete" | "restore" | "create" | "note";

export interface AssistantChangePatch {
  title?: string;
  type?: string;
  startAt?: string;
  endAt?: string;
  allDay?: boolean;
  objectId?: number | null;
  location?: string | null;
  description?: string | null;
  technicianIds?: number[];
  status?: string;
  billing?: CalendarBilling | null;
}

/** Surowa zmiana (wejście narzędzia `propose_changes`; po edycji — override do apply-changes). */
export type AssistantChange =
  | { kind: "update"; eventId: number; patch: AssistantChangePatch; reason?: string }
  | { kind: "status"; eventId: number; status: "confirmed" | "done" | "cancelled"; actualStartAt?: string; actualEndAt?: string; note?: string; reason?: string }
  | { kind: "cancel"; eventId: number; reason?: string }
  | { kind: "delete"; eventId: number; reason?: string }
  | { kind: "restore"; eventId: number }
  | { kind: "note"; eventId: number; text: string }
  | { kind: "create"; event: CalendarEventInput & { objectName?: string | null; technicianNames?: string[] }; reason?: string };

export interface AssistantChangeDiff {
  field: string;
  from?: string | number | boolean | null;
  to?: string | number | boolean | null;
}

/** Zmiana po walidacji backendu (output `propose_changes.changes[]`). */
export interface AssistantResolvedChange {
  index: number;
  kind: AssistantChangeKind;
  eventId?: number | null;
  before?: AssistantBriefEvent | null;
  after?: AssistantBriefEvent | null;
  diff?: AssistantChangeDiff[];
  summary?: string;
  warnings?: string[];
  error?: string | null;
  /** Surowa zmiana (jeśli backend ją odsyła — do „Edytuj”/override). */
  change?: AssistantChange;
  reason?: string;
  note?: string;
}

export interface AssistantChangesOutput {
  needsConfirmation?: boolean;
  changes?: AssistantResolvedChange[];
  note?: string;
  error?: string;
}

export interface AssistantApplyResult {
  index: number;
  ok: boolean;
  event?: CalendarEvent;
  error?: string;
}

/** Decyzja użytkownika wobec karty propozycji (POST /assistant/chats/:id/system). */
export interface AssistantSystemNote {
  kind: "saved" | "rejected" | "edited" | "applied";
  eventId?: number;
  title?: string;
  /** toolCallId karty propozycji — jednoznaczne dopasowanie decyzji do karty. */
  toolCallId?: string;
  /** Indeks pozycji w karcie zmian (`propose_changes`). */
  changeIndex?: number;
  /** Gotowy tekst (fallback dla starszego backendu; nowy buduje go sam). */
  text?: string;
}

/** Tekst notatki systemowej w formacie, który rozumie także starszy backend/front. */
export function systemNoteText(n: AssistantSystemNote): string {
  const t = n.title?.trim() ?? "";
  if (n.kind === "rejected") return n.changeIndex != null ? `Użytkownik odrzucił zmianę${t ? `: ${t}` : ""}` : `Użytkownik odrzucił propozycję${t ? `: ${t}` : ""}`;
  if (n.kind === "applied") return `Zmiana zastosowana${n.eventId != null ? ` (#${n.eventId})` : ""}${t ? `: ${t}` : ""}`;
  if (n.kind === "edited" && n.changeIndex != null) return `Wydarzenie ${n.eventId != null ? `#${n.eventId} ` : ""}zmienione po edycji${t ? `: ${t}` : ""}`;
  const ev = n.eventId != null ? `#${n.eventId} ` : "";
  return `Wydarzenie ${ev}zapisane${n.kind === "edited" ? " po edycji" : ""}${t ? `: ${t}` : ""}`;
}

/**
 * Tolerancyjny request: backend asystenta może zwracać `{ success, data }`
 * (konwencja alfa) albo goły obiekt/tablicę (konwencja AI SDK). Obsługujemy oba.
 */
async function assistantRequest<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      apiErrorMessage((body && typeof body === "object" && (body.error || body.message)) || null, null, response.status)
    );
  }
  if (body && typeof body === "object" && !Array.isArray(body) && "success" in body) {
    if (!body.success) throw new Error(apiErrorMessage(body.error || null, body.code ?? null, null));
    return body.data as T;
  }
  return body as T;
}

export const assistantApi = {
  /** Ścieżka streamu dla `DefaultChatTransport` (useChat). */
  messageUrl(chatId: number) {
    return `${API_BASE}/assistant/chats/${chatId}/message`;
  },
  async status() {
    return assistantRequest<AssistantStatus>("/assistant/status");
  },
  async listChats() {
    const r = await assistantRequest<AssistantChat[] | { chats: AssistantChat[] }>("/assistant/chats");
    return Array.isArray(r) ? r : r.chats ?? [];
  },
  async createChat(title?: string) {
    return assistantRequest<AssistantChat>("/assistant/chats", {
      method: "POST",
      body: JSON.stringify(title ? { title } : {}),
    });
  },
  async deleteChat(id: number) {
    return assistantRequest<unknown>(`/assistant/chats/${id}`, { method: "DELETE" });
  },
  /** Przerwanie tury po stronie serwera (obok `stop()` z useChat, który tylko zrywa stream). */
  async stop(chatId: number) {
    return assistantRequest<unknown>(`/assistant/chats/${chatId}/stop`, { method: "POST", body: "{}" }).catch(() => undefined);
  },
  /** UIMessage[] (z parts) — typ luźny, bo `ai` definiuje go generycznie. */
  async messages(chatId: number) {
    const r = await assistantRequest<unknown[] | { messages: unknown[] }>(`/assistant/chats/${chatId}/messages`);
    return Array.isArray(r) ? r : r.messages ?? [];
  },
  /**
   * Dopisuje notatkę systemową o decyzji użytkownika (Zatwierdź / Edytuj→Zapisz / Odrzuć).
   * Nowy kontrakt: `{ kind, eventId?, title? }` — serwer sam buduje tekst i part `data-system`.
   * Dla zgodności ze starszym backendem wysyłamy też gotowy `text`.
   */
  async system(chatId: number, note: AssistantSystemNote) {
    return assistantRequest<unknown>(`/assistant/chats/${chatId}/system`, {
      method: "POST",
      body: JSON.stringify({ ...note, text: note.text ?? systemNoteText(note) }),
    });
  },
  /**
   * Zatwierdzenie pozycji z karty `propose_changes` — backend wykonuje zmiany przez logikę
   * kalendarza (każda w osobnej transakcji) i dopisuje notatki `data-system {kind:"applied"}`.
   */
  async applyChanges(chatId: number, toolCallId: string, indexes: number[], overrides?: Record<number, AssistantChange>): Promise<AssistantApplyResult[]> {
    const r = await assistantRequest<{ results?: AssistantApplyResult[] } | AssistantApplyResult[]>(`/assistant/apply-changes`, {
      method: "POST",
      body: JSON.stringify({ chatId, toolCallId, indexes, ...(overrides && Object.keys(overrides).length ? { overrides } : {}) }),
    });
    const results = Array.isArray(r) ? r : Array.isArray(r?.results) ? r.results : [];
    return results.map((x, i) => ({ index: typeof x?.index === "number" ? x.index : indexes[i], ok: Boolean(x?.ok), event: x?.event, error: x?.error }));
  },
  /**
   * Wybór opcji `ask_choice` z gotową `action` — backend bez modelu dopisuje wiadomość
   * użytkownika i asystenta z kartą (`tool-propose_changes` / `tool-propose_event`,
   * toolCallId `local_*`). `{ fallback: true }` → wyślij wybór zwykłą ścieżką (sendMessage).
   */
  async choose(chatId: number, toolCallId: string, optionIndex: number, optionLabel?: string): Promise<AssistantChooseResult> {
    const r = await assistantRequest<AssistantChooseResult | null>(`/assistant/chats/${chatId}/choose`, {
      method: "POST",
      body: JSON.stringify({ toolCallId, optionIndex, ...(optionLabel ? { optionLabel } : {}) }),
    });
    return normalizeChooseResult(r);
  },
  /**
   * Szybka akcja z karty listy wydarzeń („Wykonane” / „Anuluj”) — backend bez modelu dopisuje
   * wiadomość użytkownika i asystenta z kartą `propose_changes` (jak /choose). `{ fallback: true }`
   * → wyślij polecenie zwykłą ścieżką. Błędy: `AssistantApiError` z `code` (forbidden / invalid / busy).
   */
  async quickChange(chatId: number, body: AssistantQuickChangeBody): Promise<AssistantChooseResult> {
    const response = await fetch(`${API_BASE}/assistant/chats/${chatId}/quick-change`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const raw: unknown = await response.json().catch(() => null);
    const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    const codeOf = (o: Record<string, unknown> | null) => (o && typeof o.code === "string" ? o.code : undefined);
    if (!response.ok) {
      const msg = (obj && (typeof obj.error === "string" ? obj.error : typeof obj.message === "string" ? obj.message : "")) || `Request failed (${response.status})`;
      throw new AssistantApiError(msg, response.status, codeOf(obj));
    }
    if (obj && "success" in obj) {
      if (!obj.success) throw new AssistantApiError(typeof obj.error === "string" ? obj.error : "Request failed", response.status, codeOf(obj));
      return normalizeChooseResult(obj.data as AssistantChooseResult | null);
    }
    return normalizeChooseResult(raw as AssistantChooseResult | null);
  },
};

/** Odpowiedź /choose i /quick-change → para wiadomości albo `{ fallback: true }`. */
function normalizeChooseResult(r: AssistantChooseResult | null | undefined): AssistantChooseResult {
  if (!r || typeof r !== "object") return { fallback: true };
  if ("fallback" in r && r.fallback) return { fallback: true };
  const ok = r as { userMessage?: AssistantUIMessage; assistantMessage?: AssistantUIMessage };
  if (!ok.userMessage || !ok.assistantMessage) return { fallback: true };
  return {
    userMessage: { ...ok.userMessage, id: String(ok.userMessage.id) },
    assistantMessage: { ...ok.assistantMessage, id: String(ok.assistantMessage.id) },
  };
}

// ---------------------------------------------------------------------------
// Administracja asystenta AI (admin-only) — kontrakt v2:
// scratchpad/ADMIN_ASSISTANT_CONTRACT.md. Precedencja: DB → env → domyślne.
// ---------------------------------------------------------------------------

export type AssistantSettingSource = "db" | "env" | "default";
export type AssistantProviderSort = "latency" | "price" | "throughput" | "";
export type AssistantReasoningEffort = "" | "low" | "medium" | "high";
export type AssistantAccess = "admins" | "calendar_editors";

/** Wszystkie konfigurowalne pola (bez klucza API). */
export interface AssistantSettingsValues {
  // Dostawca i model
  enabled: boolean;
  baseUrl: string;
  providerLabel: string;
  model: string;
  providerSort: AssistantProviderSort;
  // Generowanie
  temperature: number;
  maxOutputTokens: number;
  maxSteps: number;
  historyTokenBudget: number;
  reasoningEffort: AssistantReasoningEffort;
  // Prompt i osobowość
  customInstructions: string;
  personaName: string;
  greeting: string;
  suggestions: string[];
  // Reguły kalendarza
  workStart: string;
  workEnd: string;
  defaultDurationHours: number;
  allDayTypes: string[];
  defaultStatus: "planned" | "confirmed";
  allowRecurrence: boolean;
  maxHorizonDays: number;
  // Narzędzia
  disabledTools: string[];
  /** Modyfikowanie istniejących wydarzeń (`propose_changes`, `get_event`). Domyślnie true. */
  allowModifications: boolean;
  /** Status nadawany wydarzeniom z „Podsumowania dnia” (domyślnie done). */
  daySummaryDefaultStatus: "done" | "confirmed";
  // Dostęp i limity
  access: AssistantAccess;
  retentionDays: number;
  dailyTurnLimit: number;
}

export type AssistantSettingsField = keyof AssistantSettingsValues;

export interface AdminAssistantToolMeta {
  name: string;
  label: string;
  description: string;
  required: boolean;
}

export interface AdminAssistantSettings {
  values: AssistantSettingsValues;
  sources: Record<AssistantSettingsField, AssistantSettingSource>;
  defaults: AssistantSettingsValues;
  apiKey: { set: boolean; source: "db" | "env" | "file" | null; masked: string | null };
  isOpenRouter: boolean;
  env: {
    OPENROUTER_API_KEY: boolean;
    OPENROUTER_KEY_FILE: string | null;
    keyFileExists: boolean;
    OPENROUTER_MODEL: string | null;
    OPENROUTER_PROVIDER_SORT: string | null;
    OPENROUTER_BASE_URL: string | null;
  };
  meta: {
    eventTypes: string[];
    statuses: string[];
    tools: AdminAssistantToolMeta[];
    reasoningEfforts: AssistantReasoningEffort[];
    providerSorts: AssistantProviderSort[];
  };
}

/**
 * PUT: dowolny podzbiór `values` + `apiKey`. Pole pominięte = bez zmian;
 * `null` = usuń z bazy (powrót do env/domyślnego); apiKey "" = bez zmian.
 */
export type AdminAssistantSettingsUpdate = {
  [K in AssistantSettingsField]?: AssistantSettingsValues[K] | null;
} & { apiKey?: string | null };

export interface AdminAssistantModel {
  id: string;
  name: string;
  contextLength: number | null;
  promptPer1M: number | null;
  completionPer1M: number | null;
}

export interface AdminAssistantModels {
  models: AdminAssistantModel[];
  fetchedAt: string;
  error: string | null;
  source?: "openrouter" | "custom";
}

export interface AdminAssistantTestResult {
  ok: boolean;
  latencyMs: number;
  reply?: string;
  model: string;
  error?: string;
  /** Kod błędu z classifyError (np. "auth", "timeout") — tylko gdy ok=false. */
  code?: string;
}

export interface AdminAssistantPromptPreview {
  prompt: string;
  tokensEstimate: number;
  tools: string[];
}

export interface AdminAssistantUsage {
  days: number;
  turns: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  toolCalls: number;
  avgMs: number;
  estimatedCostUsd: number | null;
  /** Udział tur z policzonym kosztem (0..1). */
  costCoverage: number;
  byModel: { model: string; turns: number; promptTokens: number; completionTokens: number; costUsd: number | null }[];
  topUsers: { userId: number; label: string; turns: number; promptTokens: number; completionTokens: number }[];
  daily: { date: string; turns: number; promptTokens: number; completionTokens: number }[];
}

export interface AdminAssistantTurn {
  id: number;
  createdAt: string;
  userId: number;
  userLabel: string;
  chatId: number | null;
  chatTitle: string | null;
  model: string;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  costUsd: number | null;
  ms: number;
  steps: number;
  toolCalls: number;
  finishReason: string | null;
}

export interface AdminAssistantTurns {
  items: AdminAssistantTurn[];
  total: number;
  page: number;
  pageSize: number;
}

export const adminAssistantApi = {
  async settings() {
    const r = await request<ApiResponse<AdminAssistantSettings>>("/admin/assistant/settings");
    return r.data as AdminAssistantSettings;
  },
  async updateSettings(body: AdminAssistantSettingsUpdate) {
    const r = await request<ApiResponse<AdminAssistantSettings>>("/admin/assistant/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    return r.data as AdminAssistantSettings;
  },
  async models(refresh?: boolean) {
    const r = await request<ApiResponse<AdminAssistantModels>>(
      `/admin/assistant/models${refresh ? "?refresh=1" : ""}`
    );
    return r.data as AdminAssistantModels;
  },
  async test(body: { model?: string; apiKey?: string; baseUrl?: string }) {
    const r = await request<ApiResponse<AdminAssistantTestResult>>("/admin/assistant/test", {
      method: "POST",
      body: JSON.stringify(body),
    });
    return r.data as AdminAssistantTestResult;
  },
  async promptPreview() {
    const r = await request<ApiResponse<AdminAssistantPromptPreview>>("/admin/assistant/prompt-preview");
    return r.data as AdminAssistantPromptPreview;
  },
  async usage(days: 7 | 30 | 90) {
    const r = await request<ApiResponse<AdminAssistantUsage>>(`/admin/assistant/usage?days=${days}`);
    return r.data as AdminAssistantUsage;
  },
  async turns(params: { days: number; page: number; pageSize: number }) {
    const q = new URLSearchParams({
      days: String(params.days),
      page: String(params.page),
      pageSize: String(params.pageSize),
    });
    const r = await request<ApiResponse<AdminAssistantTurns>>(`/admin/assistant/turns?${q}`);
    return r.data as AdminAssistantTurns;
  },
  async deleteAllChats() {
    const r = await request<ApiResponse<{ deleted: number }>>("/admin/assistant/chats", { method: "DELETE" });
    return r.data as { deleted: number };
  },
};

// ---------------------------------------------------------------------------
// Administracja kalendarza (admin-only) — realizacje z wydarzeń.
// Kontrakt: scratchpad/REALIZATIONS_CONTRACT.md §1 i §4. Precedencja wartości
// jak w asystencie: DB → env → domyślne (`sources` per pole).
// ---------------------------------------------------------------------------

/** Kiedy wydarzenie ma tworzyć realizację. */
export type CalendarAutoRealization = "on_create" | "on_done" | "off";

export interface CalendarSettingsValues {
  autoRealization: CalendarAutoRealization;
  /** Typy wydarzeń objęte automatem (np. serwis, montaz, wizja, demontaz, konserwacja). */
  realizationTypes: string[];
  /** Czy edycja wydarzenia aktualizuje powiązaną realizację. */
  realizationSync: boolean;
  /** Czy dla płatnego wydarzenia powstaje wycena (razem z realizacją i protokołem). */
  autoQuote: boolean;
}

export type CalendarSettingsField = keyof CalendarSettingsValues;

export interface AdminCalendarSettings {
  values: CalendarSettingsValues;
  /** Może nie przyjść ze starszego backendu — UI radzi sobie bez tego. */
  sources?: Partial<Record<CalendarSettingsField, AssistantSettingSource>>;
  defaults?: CalendarSettingsValues;
  meta?: {
    /** Typy, które wolno objąć automatem (urlop nigdy). */
    allowedTypes?: CalendarEventType[];
    forbiddenTypes?: CalendarEventType[];
    defaultTypes?: CalendarEventType[];
    autoRealizationModes?: { value: CalendarAutoRealization; label: string }[];
  };
}

/** PUT: dowolny podzbiór; `null` = usuń z bazy (powrót do env/domyślnego). */
export type AdminCalendarSettingsUpdate = {
  [K in CalendarSettingsField]?: CalendarSettingsValues[K] | null;
};

export interface AdminCalendarBackfillCandidate {
  eventId: number;
  title: string;
  startAt: string;
  type: CalendarEventType | string;
  /** Obiekt realizacji wyliczony z wydarzenia. */
  site: string;
}
export interface AdminCalendarBackfillCreated {
  eventId: number;
  realizationId: number;
  protocolNumber: string | null;
  /** Numer wyceny — tylko prace płatne (null = wycena nie powstała). */
  quoteNumber?: string | null;
}
export interface AdminCalendarBackfillSkipped {
  eventId: number;
  reason: string;
}

/**
 * Wynik backfillu. Backend zwraca listy; akceptujemy też same liczby, gdyby
 * kiedyś odchudził odpowiedź (UI liczy `backfillCount`).
 */
export interface AdminCalendarBackfillResult {
  /** Wydarzenia kwalifikujące się do utworzenia realizacji. */
  candidates: AdminCalendarBackfillCandidate[] | number;
  /** Faktycznie utworzone (brak w trybie `dryRun`). */
  created?: AdminCalendarBackfillCreated[] | number;
  /** Pominięte (mają już realizację / typ nieobjęty / błąd). */
  skipped: AdminCalendarBackfillSkipped[] | number;
  /** Płatne wydarzenia z realizacją, ale bez wyceny (starszy backend nie zwraca pola). */
  quoteCandidates?: number;
  /** Wyceny faktycznie utworzone (brak w trybie `dryRun`). */
  quotesCreated?: number;
}

/** Liczność pola wyniku backfillu — lista albo gotowa liczba. */
export const backfillCount = (v: unknown[] | number | undefined): number =>
  Array.isArray(v) ? v.length : typeof v === "number" ? v : 0;

export const adminCalendarApi = {
  async settings() {
    const r = await request<ApiResponse<AdminCalendarSettings>>("/admin/calendar/settings");
    return r.data as AdminCalendarSettings;
  },
  async updateSettings(body: AdminCalendarSettingsUpdate) {
    const r = await request<ApiResponse<AdminCalendarSettings>>("/admin/calendar/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    return r.data as AdminCalendarSettings;
  },
  async backfillRealizations(body: { dryRun: boolean; from?: string }) {
    const r = await request<ApiResponse<AdminCalendarBackfillResult>>(
      "/admin/calendar/backfill-realizations",
      { method: "POST", body: JSON.stringify(body) }
    );
    return r.data as AdminCalendarBackfillResult;
  },
};

// ---------------------------------------------------------------------------
// Administracja → Panel technika (/api/admin/technik/*)
// Słownik czynności podpowiadanych technikowi w protokole (app_settings,
// klucz `technik.activities`). Technicy czytają go przez GET /technik/activities.
// ---------------------------------------------------------------------------

export interface AdminTechnikActivities {
  values: { activities: string[] };
  /** Skąd pochodzi wartość: wpis w bazie czy słownik domyślny. */
  sources?: { activities?: AssistantSettingSource };
  defaults?: { activities: string[] };
  meta?: { maxItems?: number; maxLength?: number };
}

export const adminTechnikApi = {
  async activities() {
    const r = await request<ApiResponse<AdminTechnikActivities>>("/admin/technik/activities");
    return r.data as AdminTechnikActivities;
  },
  /** `null` = przywróć słownik domyślny; pusta tablica = „nie podpowiadaj nic”. */
  async updateActivities(activities: string[] | null) {
    const r = await request<ApiResponse<AdminTechnikActivities>>("/admin/technik/activities", {
      method: "PUT",
      body: JSON.stringify({ activities }),
    });
    return r.data as AdminTechnikActivities;
  },
};

// ---------------------------------------------------------------------------
// Automatyczne uzupełnianie realizacji (kontrakt AUTOFILL §3–§4)
// Podgląd nie zapisuje niczego; zapis obejmuje wyłącznie wskazane pola.
// ---------------------------------------------------------------------------

/** Pola realizacji objęte automatem (kolejność = kolejność w dialogu). */
export const AUTOFILL_FIELDS = [
  "actualHours",
  "amountHours",
  "amountMaterial",
  "actualKm",
  "amountKm",
  "hourlyCost",
  "caretaker",
] as const;
export type AutofillField = (typeof AUTOFILL_FIELDS)[number];

export const AUTOFILL_FIELD_LABEL: Record<string, string> = {
  actualHours: "Faktyczne godziny",
  amountHours: "Kwota za godziny",
  amountMaterial: "Materiały",
  actualKm: "Faktyczne KM",
  amountKm: "Kwota za KM",
  hourlyCost: "Koszt godzinowy",
  caretaker: "Opiekun",
};

/** Pola kwotowe — formatowane jako złotówki w dialogu i adnotacjach. */
export const AUTOFILL_MONEY_FIELDS = new Set<string>([
  "amountHours",
  "amountMaterial",
  "amountKm",
  "hourlyCost",
]);

/**
 * Pojedyncza propozycja automatu. `confident` = pole jest puste/zerowe, więc
 * wartość można podstawić bez pytania; `false` = konflikt z tym, co już jest.
 */
export interface AutofillSuggestion {
  field: AutofillField | string;
  current: number | string | null;
  suggested: number | string | null;
  /** „kalendarz" | „protokół" | „kalkulacja" | „cennik" | „ustawienia". */
  source: string;
  detail: string;
  confident: boolean;
  /** Etykieta pola z backendu; brak → słownik `AUTOFILL_FIELD_LABEL`. */
  label?: string;
}

export interface AutofillPreview {
  suggestions: AutofillSuggestion[];
  warnings: string[];
}

/** Wynik masowego uzupełniania (pętla po realizacjach — bez endpointu bulk). */
export interface AutofillBulkRow {
  id: number;
  site: string;
  fields: AutofillField[] | string[];
  suggestions: AutofillSuggestion[];
  error?: string;
}

const emptyPreview = (): AutofillPreview => ({ suggestions: [], warnings: [] });

export const realizationAutofillApi = {
  /** Podgląd sugestii — bez zapisu. */
  async preview(id: number): Promise<AutofillPreview> {
    const r = await request<ApiResponse<AutofillPreview>>(`/realizations/${id}/autofill`);
    const d = r.data ?? emptyPreview();
    return {
      suggestions: Array.isArray(d.suggestions) ? d.suggestions : [],
      warnings: Array.isArray(d.warnings) ? d.warnings : [],
    };
  },

  /** Zapisuje wskazane pola i zwraca zaktualizowaną realizację. */
  async apply(id: number, fields: string[]): Promise<Realization> {
    const r = await request<ApiResponse<Realization>>(`/realizations/${id}/autofill`, {
      method: "POST",
      body: JSON.stringify({ fields }),
    });
    return r.data as Realization;
  },

  /**
   * Masowy podgląd: pobiera sugestie po kolei (backend nie ma endpointu bulk —
   * pętla po stronie klienta trzyma 1 request naraz, żeby nie zalać geokodera).
   * Zwraca tylko wiersze, dla których automat coś proponuje.
   */
  async bulkPreview(
    rows: { id: number; site: string }[],
    opts?: { confidentOnly?: boolean }
  ): Promise<AutofillBulkRow[]> {
    const out: AutofillBulkRow[] = [];
    for (const row of rows) {
      try {
        const preview = await realizationAutofillApi.preview(row.id);
        const picked = preview.suggestions.filter((s) => !opts?.confidentOnly || s.confident);
        if (picked.length > 0) {
          out.push({ id: row.id, site: row.site, fields: picked.map((s) => s.field), suggestions: picked });
        }
      } catch (e) {
        out.push({
          id: row.id,
          site: row.site,
          fields: [],
          suggestions: [],
          error: e instanceof Error ? e.message : "Błąd podglądu",
        });
      }
    }
    return out;
  },

  /** Masowy zapis — po jednej realizacji, żeby błąd jednej nie ubił reszty. */
  async bulkApply(rows: AutofillBulkRow[]): Promise<{ applied: number; failed: { id: number; error: string }[] }> {
    let applied = 0;
    const failed: { id: number; error: string }[] = [];
    for (const row of rows) {
      if (row.fields.length === 0) continue;
      try {
        await realizationAutofillApi.apply(row.id, row.fields as string[]);
        applied += 1;
      } catch (e) {
        failed.push({ id: row.id, error: e instanceof Error ? e.message : "Błąd zapisu" });
      }
    }
    return { applied, failed };
  },
};

// ---------------------------------------------------------------------------
// Administracja → Firma (kontrakt AUTOFILL §1): adres biura, stawki, automat
// ---------------------------------------------------------------------------

/** Skąd brać dystans biuro → obiekt. */
export type CompanyKmSource = "route" | "straight" | "manual";

export const KM_SOURCE_LABEL: Record<CompanyKmSource, string> = {
  route: "Trasa drogowa (OSRM)",
  straight: "Linia prosta × 1,3",
  manual: "Ręcznie (bez kalkulacji)",
};

export interface CompanySettingsValues {
  /**
   * Nazwa firmy. Poza nagłówkami wydruków steruje prefiksem etykiet działów
   * w Kadrach (`ALFA GROUP:Handlowy`) — pusta wartość znaczy „bez prefiksu”.
   */
  companyName: string;
  officeAddress: string;
  officeCity: string;
  officePostcode: string;
  /** null = współrzędne nieustalone (geokoder ich jeszcze nie policzył). */
  officeLat: number | null;
  officeLng: number | null;
  /** Norma dnia roboczego (godz.) — szacunek godzin dla wydarzenia całodniowego. */
  workDayHours: number;
  /** Stawka sprzedaży za roboczogodzinę (netto). */
  rateHour: number;
  /** Koszt wewnętrzny roboczogodziny. */
  hourlyCost: number;
  /** Stawka za kilometr. */
  rateKm: number;
  /** Dystans liczony w obie strony (×2). */
  kmRoundTrip: boolean;
  kmSource: CompanyKmSource;
  /** Narzut procentowy na materiały z protokołu. */
  materialMarkup: number;
  /** Narzut na towary z magazynu — źródło ceny sprzedaży, gdy towar nie ma własnej. */
  warehouseMarkup: number;
  /** Próg marży (%); poniżej niego oferta świeci na czerwono. 0 = bez ostrzeżeń. */
  minMarginPct: number;
  /** Domyślny procent ROCZNY dzierżawy — rata = wartość sprzętu × procent ÷ 12. */
  leaseAnnualRate: number;
  // Narzuty składek pracodawcy. Wypłaty w kadrach są netto „na rękę”, więc żeby
  // pokazać realny koszt zatrudnienia, mnożymy je przez współczynnik zależny od
  // formy zatrudnienia. Spółka może mieć własne wartości (Company.employerMarkup*).
  /** Umowa o pracę (ZUA) — pełne składki pracodawcy. */
  employerMarkupUop: number;
  /** Zlecenie ze zgłoszeniem ZUA — te same składki, bez chorobowego. */
  employerMarkupZlecenieZua: number;
  /** Zlecenie ze zgłoszeniem ZZA — tylko zdrowotne po stronie pracownika. */
  employerMarkupZlecenieZza: number;
  /** Wiersze wynagrodzeń biura bez dopasowanej umowy — formy nie da się odczytać. */
  employerMarkupOfficeDefault: number;
  autofillEnabled: boolean;
  autofillFields: string[];
  /** Czy realizacja podlicza się wstępnie już po oznaczeniu wydarzenia jako „wykonane”. */
  autofillOnEventDone: boolean;
  /** Paczka D: czy wolno dodawać na szansie ofertę przepisaną z V-Tools (istniejące działają zawsze). */
  vtoolsOffersEnabled: boolean;
  /** Formularz na stronie: spółka-administrator (skrót z kartoteki Spółek), telefon, e-mail w sprawach danych, własna klauzula RODO. */
  publicFormControllerCompany: string;
  publicFormPhone: string;
  publicFormPrivacyEmail: string;
  /** Retest P3: e-mail biura dla klientów (odmowa z limitu); pusty = e-mail w sprawach danych. */
  publicFormContactEmail: string;
  publicFormRodoClause: string;
}

export type CompanySettingsField = keyof CompanySettingsValues;

export interface AdminCompanySettings {
  values: CompanySettingsValues;
  sources?: Partial<Record<CompanySettingsField, AssistantSettingSource>>;
  defaults?: Partial<CompanySettingsValues>;
  meta?: {
    autofillFields?: { value: string; label: string }[];
    kmSources?: { value: CompanyKmSource; label: string }[];
  };
}

/** PUT: dowolny podzbiór; `null` = usuń z bazy (powrót do domyślnego). */
export type AdminCompanySettingsUpdate = {
  [K in CompanySettingsField]?: CompanySettingsValues[K] | null;
};

export interface GeocodeResult {
  lat: number;
  lng: number;
  display?: string;
}

/**
 * Wynik „Testuj kalkulację” — dystans biuro → obiekt i kwoty z niego wynikające.
 * Backend nie zwraca 500 przy braku adresu/sieci: wtedy `distance` = null,
 * a powód siedzi w `error` (200), żeby panel mógł go pokazać obok pól.
 */
export interface CompanyDistanceTest {
  object?: { id: number; name: string; address?: string | null; city?: string | null } | null;
  distance: {
    /** Dystans w jedną stronę. */
    km: number;
    /** Po uwzględnieniu round tripu — to trafia do `actualKm`. */
    totalKm: number;
    roundTrip: boolean;
    method?: "route" | "straight" | string;
    cached?: boolean;
    /** Punkty z etykietami („Marszałkowska 1, 00-001 Warszawa" → nazwa obiektu). */
    from?: { lat: number; lng: number; label?: string } | null;
    to?: { lat: number; lng: number; label?: string } | null;
  } | null;
  amounts: {
    actualKm: number;
    amountKm: number | null;
    rate: number | null;
    /** „cennik: …” albo „stawka firmowa”. */
    rateSource: string | null;
    hourlyCost: number;
    rateHour: number;
  } | null;
  /** Gotowe podsumowanie wyliczenia („12,4 km × 2 × 1,20 zł = 29,76 zł”). */
  summary?: string;
  error?: string | null;
}

/** Domyślne wartości używane, dopóki backend nie zwróci swoich. */
export const COMPANY_FALLBACK_VALUES: CompanySettingsValues = {
  companyName: "",
  officeAddress: "",
  officeCity: "",
  officePostcode: "",
  officeLat: null,
  officeLng: null,
  workDayHours: 8,
  rateHour: 0,
  hourlyCost: 0,
  rateKm: 0,
  kmRoundTrip: true,
  kmSource: "route",
  materialMarkup: 0,
  warehouseMarkup: 0,
  minMarginPct: 0,
  leaseAnnualRate: 117,
  employerMarkupUop: 1.65,
  employerMarkupZlecenieZua: 1.59,
  employerMarkupZlecenieZza: 1.22,
  employerMarkupOfficeDefault: 1.65,
  autofillEnabled: true,
  autofillFields: [...AUTOFILL_FIELDS],
  autofillOnEventDone: true,
  vtoolsOffersEnabled: true,
  publicFormControllerCompany: "",
  publicFormPhone: "",
  publicFormPrivacyEmail: "",
  publicFormContactEmail: "",
  publicFormRodoClause: "",
};

/**
 * Normalizacja kluczy z backendu: akceptujemy camelCase (`officeLat`) i wariant
 * z podkreśleniami (`office_lat`), żeby panel działał niezależnie od tego,
 * którą konwencję ostatecznie zwróci API.
 */
function normalizeKeyed<T>(raw: unknown): Partial<Record<CompanySettingsField, T>> {
  if (!raw || typeof raw !== "object") return {};
  const byLower = new Map<string, unknown>();
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    byLower.set(k.replace(/_/g, "").toLowerCase(), v);
  }
  const out: Partial<Record<CompanySettingsField, T>> = {};
  for (const field of Object.keys(COMPANY_FALLBACK_VALUES) as CompanySettingsField[]) {
    const v = byLower.get(field.toLowerCase());
    if (v !== undefined) out[field] = v as T;
  }
  return out;
}

const asStr = (v: unknown, fb: string) => (typeof v === "string" ? v : v == null ? fb : String(v));
const asNum = (v: unknown, fb: number) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v.replace(",", ".")) : NaN;
  return Number.isFinite(n) ? n : fb;
};
const asNumOrNull = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = asNum(v, NaN);
  return Number.isFinite(n) ? n : null;
};
const asBool = (v: unknown, fb: boolean) =>
  typeof v === "boolean" ? v : v === "true" || v === 1 ? true : v === "false" || v === 0 ? false : fb;

/** Wartości z backendu → typy UI (liczby mogą przyjść jako tekst z app_settings). */
function coerceCompanyValues(raw: unknown): CompanySettingsValues {
  const v = normalizeKeyed<unknown>(raw);
  const fb = COMPANY_FALLBACK_VALUES;
  const kmSource = asStr(v.kmSource, fb.kmSource);
  return {
    companyName: asStr(v.companyName, fb.companyName),
    officeAddress: asStr(v.officeAddress, fb.officeAddress),
    officeCity: asStr(v.officeCity, fb.officeCity),
    officePostcode: asStr(v.officePostcode, fb.officePostcode),
    officeLat: asNumOrNull(v.officeLat),
    officeLng: asNumOrNull(v.officeLng),
    workDayHours: asNum(v.workDayHours, fb.workDayHours),
    rateHour: asNum(v.rateHour, fb.rateHour),
    hourlyCost: asNum(v.hourlyCost, fb.hourlyCost),
    rateKm: asNum(v.rateKm, fb.rateKm),
    kmRoundTrip: asBool(v.kmRoundTrip, fb.kmRoundTrip),
    kmSource: (["route", "straight", "manual"] as string[]).includes(kmSource)
      ? (kmSource as CompanyKmSource)
      : fb.kmSource,
    materialMarkup: asNum(v.materialMarkup, fb.materialMarkup),
    warehouseMarkup: asNum(v.warehouseMarkup, fb.warehouseMarkup),
    minMarginPct: asNum(v.minMarginPct, fb.minMarginPct),
    leaseAnnualRate: asNum(v.leaseAnnualRate, fb.leaseAnnualRate),
    employerMarkupUop: asNum(v.employerMarkupUop, fb.employerMarkupUop),
    employerMarkupZlecenieZua: asNum(v.employerMarkupZlecenieZua, fb.employerMarkupZlecenieZua),
    employerMarkupZlecenieZza: asNum(v.employerMarkupZlecenieZza, fb.employerMarkupZlecenieZza),
    employerMarkupOfficeDefault: asNum(v.employerMarkupOfficeDefault, fb.employerMarkupOfficeDefault),
    autofillEnabled: asBool(v.autofillEnabled, fb.autofillEnabled),
    autofillFields: Array.isArray(v.autofillFields) ? v.autofillFields.map(String) : fb.autofillFields,
    autofillOnEventDone: asBool(v.autofillOnEventDone, fb.autofillOnEventDone),
    vtoolsOffersEnabled: asBool(v.vtoolsOffersEnabled, fb.vtoolsOffersEnabled),
    publicFormControllerCompany: asStr(v.publicFormControllerCompany, fb.publicFormControllerCompany),
    publicFormPhone: asStr(v.publicFormPhone, fb.publicFormPhone),
    publicFormPrivacyEmail: asStr(v.publicFormPrivacyEmail, fb.publicFormPrivacyEmail),
    publicFormContactEmail: asStr(v.publicFormContactEmail, fb.publicFormContactEmail),
    publicFormRodoClause: asStr(v.publicFormRodoClause, fb.publicFormRodoClause),
  };
}

function normalizeCompanySettings(raw: unknown): AdminCompanySettings {
  const src = (raw ?? {}) as Record<string, unknown>;
  return {
    values: coerceCompanyValues(src.values),
    sources: normalizeKeyed<AssistantSettingSource>(src.sources),
    defaults: src.defaults ? coerceCompanyValues(src.defaults) : undefined,
    meta: (src.meta as AdminCompanySettings["meta"]) ?? undefined,
  };
}

/** Retest P3/P5: podgląd formularza na stronie w panelu admina (`POST /admin/company/public-form-preview`). */
/** Retest runda 2 (R2): stan administratora danych — `snapshot`/`missing`/`none` = ostrzeżenie dla admina. */
export type PublicFormControllerStatus = "ok" | "default" | "snapshot" | "missing" | "none" | "unselected";

export interface PublicFormPreview {
  companies: { id: number; name: string; fullName: string | null; nip: string | null; active: boolean }[];
  controller: {
    requested: string;
    matched: boolean;
    name: string | null;
    id: number | null;
    status: PublicFormControllerStatus;
    warning: string | null;
    legalName: string;
    address: string;
    nip: string | null;
    krs: string | null;
  };
  /** Stan ZAPISANEGO ustawienia (pasek ostrzeżeń panelu), niezależnie od szkicu. */
  savedController: { status: PublicFormControllerStatus; warning: string | null; id: number | null };
  /** Retest runda 2 (R6): brak telefonu i e-maila biura — klient przy odmowie nie dostaje kontaktu. */
  contactWarning: string | null;
  header: { name: string; phone: string | null; email: string | null };
  rodo: { text: string; version: string };
  load: { caution: boolean; limits: Record<string, number> };
  warnings: { at: string; kind: string | null; summary: string | null }[];
}

export const adminCompanyApi = {
  async publicFormPreview(body: {
    controller?: string;
    phone?: string;
    privacyEmail?: string;
    contactEmail?: string;
    clause?: string;
  }): Promise<PublicFormPreview> {
    const r = await request<ApiResponse<PublicFormPreview>>("/admin/company/public-form-preview", {
      method: "POST",
      body: JSON.stringify(body),
    });
    return r.data as PublicFormPreview;
  },

  async settings(): Promise<AdminCompanySettings> {
    const r = await request<ApiResponse<AdminCompanySettings>>("/admin/company/settings");
    return normalizeCompanySettings(r.data);
  },

  async updateSettings(body: AdminCompanySettingsUpdate): Promise<AdminCompanySettings> {
    const r = await request<ApiResponse<AdminCompanySettings>>("/admin/company/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    return normalizeCompanySettings(r.data);
  },

  /**
   * Geokodowanie adresu (Nominatim po stronie backendu, z cache w `geo_cache`).
   * Bez pól backend bierze aktualny adres biura; `query` nadpisuje wszystko.
   */
  async geocode(body: {
    address?: string;
    city?: string;
    postcode?: string;
    query?: string;
  }): Promise<GeocodeResult> {
    const r = await request<ApiResponse<GeocodeResult>>("/admin/company/geocode", {
      method: "POST",
      body: JSON.stringify(body),
    });
    return r.data as GeocodeResult;
  },

  /** Kalkulacja dystansu do wskazanego obiektu (podgląd ustawień w praktyce). */
  async testDistance(objectId: number): Promise<CompanyDistanceTest> {
    const r = await request<ApiResponse<CompanyDistanceTest>>("/admin/company/test-distance", {
      method: "POST",
      body: JSON.stringify({ objectId }),
    });
    return r.data as CompanyDistanceTest;
  },
};

// ---------------------------------------------------------------------------
// Administracja → Katalog startowy (src/routes/admin-catalog-seed.ts)
// ---------------------------------------------------------------------------

export interface CatalogSeedPackageLine {
  name: string;
  unit: string;
  qty: number;
  unitPrice: number;
  billing: string;
  rule: string;
}

export interface CatalogSeedReport {
  mode: "dry-run" | "apply";
  before: { towary: number; uslugi: number; pakiety: number; pozycjePakietow: number };
  after: { towary: number; uslugi: number; pakiety: number; pozycjePakietow: number };
  towary: {
    added: { klucz: string; id: number; name: string; sku: string | null; category: string | null; unit: string; purchasePrice: number | null; salePrice: number | null }[];
    skipped: { klucz: string; reason: string; existingId: number; name: string; deleted?: boolean }[];
  };
  uslugi: {
    added: { klucz: string; id: number; name: string; unit: string; cost: number; price: number; billing: "one_time" | "monthly" }[];
    skipped: { klucz: string; reason: string; existingId: number; name: string; deleted?: boolean }[];
  };
  pakiety: {
    added: {
      key: string;
      id: number;
      name: string;
      active: boolean;
      description: string | null;
      params: { key: string; label: string; default: number }[];
      lines: CatalogSeedPackageLine[];
      oneTime: number;
      monthly: number;
      cost: number | null;
      expected: number;
      match: boolean;
    }[];
    /** `deleted` — zasiany wcześniej i usunięty ręcznie: pominięty, nie wskrzeszany (T3). */
    skipped: { key: string; reason: string; name: string; deleted?: boolean }[];
  };
  warnings: string[];
  toVerify: string[];
  backupFile: string | null;
  meta: {
    data: { towary: number; uslugi: number; pakiety: number; aktywne: number; szkice: number };
    company: { warehouseMarkup: number; minMarginPct: number };
  };
}

export interface CatalogReviewEntry {
  type: "item" | "service";
  id: number;
  name: string;
  link: string;
  problems: string[];
  confirmOnly: boolean;
  note: string | null;
  purchasePrice?: number | null;
  salePrice?: number | null;
  cost?: number;
  price?: number;
  unit: string;
}

export interface CatalogReview {
  total: number;
  seeded: number;
  open: CatalogReviewEntry[];
  marginThreshold: number;
}

export interface CatalogSeedStatus {
  /** backupFile = kopia sprzed tego zasiania, o ile nadal jest na serwerze (do pobrania). */
  lastRun: { at: string; by: string | null; summary: string; backupFile: string | null } | null;
  seededRows: { towary: number; uslugi: number };
  running: boolean;
}

export interface CatalogSeedSettings {
  warehouseMarkup: number;
  minMarginPct: number;
  recommended: { warehouseMarkup: string; minMarginPct: number };
}

export const adminCatalogSeedApi = {
  async plan() {
    const r = await request<
      ApiResponse<{ plan: CatalogSeedReport; status: CatalogSeedStatus; review: CatalogReview; settings: CatalogSeedSettings }>
    >("/admin/catalog-seed/plan");
    return r.data!;
  },
  async review() {
    const r = await request<ApiResponse<{ review: CatalogReview; settings: CatalogSeedSettings }>>("/admin/catalog-seed/review");
    return r.data!;
  },
  async apply() {
    const r = await request<
      ApiResponse<{ report: CatalogSeedReport; status: CatalogSeedStatus; review: CatalogReview; settings: CatalogSeedSettings }>
    >("/admin/catalog-seed/apply", { method: "POST", body: JSON.stringify({ confirm: true }) });
    return r.data!;
  },
};

// ---------------------------------------------------------------------------
// Administracja → Poczta (SMTP, nadawca, adresaci maili ze zleceń)
// ---------------------------------------------------------------------------
//
// Ten sam kształt kontraktu co `/admin/company/settings`: `{ values, sources,
// defaults, meta }`, PUT przyjmuje podzbiór pól, a `null` znaczy „usuń z bazy,
// wróć do domyślnego”. Jedyny wyjątek to hasło SMTP — NIGDY nie wraca z
// backendu (jest tylko flaga `hasPassword`), a w PUT wysyłamy `smtpPassword`
// wyłącznie wtedy, gdy człowiek faktycznie wpisał nowe. Puste pole hasła =
// „zostaw jak było”, a nie „skasuj hasło”.

/**
 * Wariant wysłanej wiadomości. `test` to sprawdzian połączenia z panelu;
 * `rfq`/`termination` należą do Grup interwencyjnych (zapytanie o ofertę i
 * wypowiedzenie obiektu) — dziennik `mail_log` jest wspólny dla całej aplikacji.
 */
export type MailVariant = "client" | "internal" | "test" | "rfq" | "termination" | "notify";

/**
 * Wpis dziennika wysyłek. Powstaje TAK SAMO przy sukcesie i przy porażce
 * (`status`), bo „mail nie doszedł" jest informacją równie ważną co „doszedł" —
 * przy błędzie backend zwraca ten sam wpis obok komunikatu 502.
 */
export interface MailLogEntry {
  id: number;
  /** Czego dotyczy wpis („order”, „test”…) — dziennik jest wspólny dla całej aplikacji. */
  entityType: string;
  entityId: number | null;
  variant: MailVariant;
  toAddr: string;
  ccAddr: string | null;
  bccAddr: string | null;
  subject: string;
  status: "sent" | "failed";
  error: string | null;
  messageId: string | null;
  userId: number | null;
  /** Gotowa etykieta („Marcin Sajdak”) — front nie dociąga użytkowników osobno. */
  userLabel: string | null;
  createdAt: string;
}

export interface MailSettingsValues {
  smtpHost: string;
  smtpPort: number;
  /** SSL/TLS od pierwszego bajtu (465). Wyłączone = STARTTLS na 587. */
  smtpSecure: boolean;
  smtpUser: string;
  /** Czy hasło jest zapisane w bazie. Samego hasła backend nie zwraca. */
  hasPassword: boolean;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  /** Odbiorcy wariantu wewnętrznego — kilka adresów po przecinku. */
  orderInternalTo: string;
  /** Stała kopia ukryta maila do klienta (np. archiwum sekretariatu). */
  orderClientBcc: string;
  /** Ręczna wysyłka maili ze zleceń: wyłączone = podgląd działa, „Wyślij” nie. */
  sendEnabled: boolean;
  /** Powiadomienie o każdym nowym zleceniu na jeden adres (własny włącznik, niezależny od ręcznej wysyłki). */
  orderNotifyEnabled: boolean;
  /** Adres powiadomień — jedna skrzynka. */
  orderNotifyTo: string;
  /** „all” = wszystkie nowe zlecenia, „public” = tylko zgłoszenia od klientów z formularza na stronie. */
  orderNotifyScope: "all" | "public";
  /** Adres aplikacji („https://crm.firma.pl”) — źródło linków i logo w powiadomieniach. Pusty = bez linków. */
  appUrl: string;
}

/** Gotowość z backendu: `ready` + powód po polsku, gdy czegoś brakuje. */
export interface MailReadiness {
  ready: boolean;
  reason?: string;
}

/** Ostatnie „Sprawdź połączenie” / wiadomość testowa (pasek stanu na /admin/poczta). */
export interface MailLastCheck {
  at: string;
  ok: boolean;
  kind: "verify" | "test" | "notify-test" | "order-test";
  message: string;
  detail: string | null;
  /** Test dotyczył innej konfiguracji skrzynki niż obecna („Nie testowano po zmianie”). */
  stale: boolean;
}

export type MailSettingsField = keyof MailSettingsValues;

/** Opis pola z backendu — etykieta i podpowiedź mogą przyjść z serwera. */
export interface MailSettingsMetaField {
  label?: string;
  help?: string;
  type?: string;
  secret?: boolean;
}

export interface AdminMailSettings {
  values: MailSettingsValues;
  sources?: Partial<Record<MailSettingsField, AssistantSettingSource>>;
  defaults?: Partial<MailSettingsValues>;
  meta?: Partial<Record<MailSettingsField, MailSettingsMetaField>>;
  /** Ręczna wysyłka gotowa (włącznik + konto). */
  sending?: MailReadiness;
  /** Samo konto SMTP kompletne (bez włącznika) — od tego zależą test i powiadomienia. */
  smtp?: MailReadiness;
  lastCheck?: MailLastCheck | null;
  /** Adres bazowy, z którego powstają linki w powiadomieniach (pusty = maile bez linków). */
  appBaseUrl?: string;
}

/** Testowe zlecenie z /admin/poczta (część B) — warianty jak w src/services/order-notify.ts. */
export type TestOrderVariant = "internal" | "public" | "lead";
export interface TestOrderPreview {
  variant: TestOrderVariant;
  subject: string;
  html: string;
  text: string;
  defaultTo: string | null;
  appBaseUrl: string;
}

/**
 * PUT: dowolny podzbiór; `null` = przywróć domyślne. `hasPassword` jest tylko
 * do odczytu (to flaga, nie wartość) — zapisuje się `smtpPassword`.
 */
export type AdminMailSettingsUpdate = {
  [K in Exclude<MailSettingsField, "hasPassword">]?: MailSettingsValues[K] | null;
} & {
  /** Nowe hasło SMTP. Pomiń, żeby zostawić dotychczasowe; `null` kasuje. */
  smtpPassword?: string | null;
};

/** Wartości pokazywane, dopóki backend nie zwróci swoich (albo gdy go nie ma). */
export const MAIL_FALLBACK_VALUES: MailSettingsValues = {
  smtpHost: "",
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: "",
  hasPassword: false,
  fromName: "",
  fromAddress: "",
  replyTo: "",
  orderInternalTo: "",
  orderClientBcc: "",
  sendEnabled: false,
  orderNotifyEnabled: false,
  orderNotifyTo: "",
  orderNotifyScope: "all",
  appUrl: "",
};

/** Klucze z backendu bywają `smtp_host` — dopuszczamy obie konwencje. */
function normalizeMailKeyed<T>(raw: unknown): Partial<Record<MailSettingsField, T>> {
  if (!raw || typeof raw !== "object") return {};
  const byLower = new Map<string, unknown>();
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    byLower.set(k.replace(/_/g, "").toLowerCase(), v);
  }
  const out: Partial<Record<MailSettingsField, T>> = {};
  for (const field of Object.keys(MAIL_FALLBACK_VALUES) as MailSettingsField[]) {
    const v = byLower.get(field.toLowerCase());
    if (v !== undefined) out[field] = v as T;
  }
  return out;
}

function coerceMailValues(raw: unknown): MailSettingsValues {
  const v = normalizeMailKeyed<unknown>(raw);
  const fb = MAIL_FALLBACK_VALUES;
  return {
    smtpHost: asStr(v.smtpHost, fb.smtpHost),
    smtpPort: asNum(v.smtpPort, fb.smtpPort),
    smtpSecure: asBool(v.smtpSecure, fb.smtpSecure),
    smtpUser: asStr(v.smtpUser, fb.smtpUser),
    hasPassword: asBool(v.hasPassword, fb.hasPassword),
    fromName: asStr(v.fromName, fb.fromName),
    fromAddress: asStr(v.fromAddress, fb.fromAddress),
    replyTo: asStr(v.replyTo, fb.replyTo),
    orderInternalTo: asStr(v.orderInternalTo, fb.orderInternalTo),
    orderClientBcc: asStr(v.orderClientBcc, fb.orderClientBcc),
    sendEnabled: asBool(v.sendEnabled, fb.sendEnabled),
    orderNotifyEnabled: asBool(v.orderNotifyEnabled, fb.orderNotifyEnabled),
    orderNotifyTo: asStr(v.orderNotifyTo, fb.orderNotifyTo),
    orderNotifyScope: v.orderNotifyScope === "public" ? "public" : "all",
    appUrl: asStr(v.appUrl, fb.appUrl),
  };
}

/**
 * Opis pól z backendu przychodzi jako LISTA (`meta.fields: [{ name, label, … }]`),
 * a UI pyta o pojedyncze pole — przekładamy więc na słownik po nazwie. Wariant
 * już-słownikowy też przepuszczamy, żeby zmiana po stronie API nic nie zepsuła.
 */
function normalizeMailMeta(raw: unknown): AdminMailSettings["meta"] {
  if (!raw || typeof raw !== "object") return undefined;
  const src = raw as Record<string, unknown>;
  const known = new Set(Object.keys(MAIL_FALLBACK_VALUES));
  const out: Partial<Record<MailSettingsField, MailSettingsMetaField>> = {};

  const fields = Array.isArray(src.fields) ? src.fields : Array.isArray(src) ? src : null;
  if (fields) {
    for (const f of fields) {
      const item = (f ?? {}) as Record<string, unknown>;
      const name = typeof item.name === "string" ? item.name : "";
      if (!known.has(name)) continue;
      out[name as MailSettingsField] = {
        label: typeof item.label === "string" ? item.label : undefined,
        help: typeof item.help === "string" ? item.help : undefined,
        type: typeof item.type === "string" ? item.type : undefined,
        secret: typeof item.secret === "boolean" ? item.secret : undefined,
      };
    }
  } else {
    for (const [k, v] of Object.entries(src)) {
      if (known.has(k) && v && typeof v === "object") {
        out[k as MailSettingsField] = v as MailSettingsMetaField;
      }
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeMailSettings(raw: unknown): AdminMailSettings {
  const src = (raw ?? {}) as Record<string, unknown>;
  // Niektóre odpowiedzi (import z CMA) opakowują ustawienia w `settings`.
  const body = (src.values || src.sources ? src : ((src.settings as Record<string, unknown>) ?? src)) as Record<
    string,
    unknown
  >;
  return {
    values: coerceMailValues(body.values ?? body),
    sources: normalizeMailKeyed<AssistantSettingSource>(body.sources),
    defaults: body.defaults ? coerceMailValues(body.defaults) : undefined,
    meta: normalizeMailMeta(body.meta),
    sending: normalizeReadiness(body.sending),
    smtp: normalizeReadiness(body.smtp),
    lastCheck: normalizeLastCheck(body.lastCheck),
    appBaseUrl: typeof body.appBaseUrl === "string" ? body.appBaseUrl : undefined,
  };
}

function normalizeReadiness(raw: unknown): MailReadiness | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  return { ready: r.ready === true, reason: typeof r.reason === "string" ? r.reason : undefined };
}

function normalizeLastCheck(raw: unknown): MailLastCheck | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.at !== "string" || typeof r.ok !== "boolean") return null;
  const kind = r.kind === "test" || r.kind === "notify-test" || r.kind === "order-test" ? r.kind : "verify";
  return {
    at: r.at,
    ok: r.ok,
    kind,
    message: typeof r.message === "string" ? r.message : "",
    detail: typeof r.detail === "string" ? r.detail : null,
    stale: r.stale === true,
  };
}

/** Błąd z backendu poczty: komunikat po ludzku + surowy tekst serwera (do „Szczegóły”). */
export function mailErrorDetail(e: unknown): string | null {
  const body = (e as { body?: Record<string, unknown> } | null)?.body;
  return body && typeof body.detail === "string" && body.detail ? body.detail : null;
}

const MAIL_VARIANTS: MailVariant[] = ["client", "internal", "test", "rfq", "termination", "notify"];

/** Wpis dziennika — pola tekstowe bywają `null`, id bywa stringiem z SQLite. */
function normalizeMailLogEntry(raw: unknown): MailLogEntry {
  const r = (raw ?? {}) as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const k of keys) if (r[k] !== undefined && r[k] !== null) return r[k];
    return undefined;
  };
  const orNull = (v: unknown) => (v == null || v === "" ? null : String(v));
  const variant = asStr(pick("variant"), "client");
  return {
    id: asNum(pick("id"), 0),
    entityType: asStr(pick("entityType", "entity_type"), ""),
    entityId: asNumOrNull(pick("entityId", "entity_id")),
    variant: (MAIL_VARIANTS as string[]).includes(variant) ? (variant as MailVariant) : "client",
    toAddr: asStr(pick("toAddr", "to_addr", "to"), ""),
    ccAddr: orNull(pick("ccAddr", "cc_addr", "cc")),
    bccAddr: orNull(pick("bccAddr", "bcc_addr", "bcc")),
    subject: asStr(pick("subject"), ""),
    status: asStr(pick("status"), "sent") === "failed" ? "failed" : "sent",
    error: orNull(pick("error")),
    messageId: orNull(pick("messageId", "message_id")),
    userId: asNumOrNull(pick("userId", "user_id")),
    userLabel: orNull(pick("userLabel", "user_label", "userName", "user_name")),
    createdAt: asStr(pick("createdAt", "created_at"), ""),
  };
}

/** Lista wpisów z dowolnego kształtu odpowiedzi (`items` albo goła tablica). */
function normalizeMailLogList(raw: unknown): { items: MailLogEntry[]; total: number } {
  const src = (raw ?? {}) as Record<string, unknown>;
  const arr = Array.isArray(src) ? src : Array.isArray(src.items) ? src.items : [];
  const items = arr.map(normalizeMailLogEntry);
  const total = asNum(src.total, items.length);
  return { items, total };
}

export const adminMailApi = {
  async settings(): Promise<AdminMailSettings> {
    const r = await request<ApiResponse<AdminMailSettings>>("/admin/mail/settings");
    return normalizeMailSettings(r.data);
  },

  async updateSettings(body: AdminMailSettingsUpdate): Promise<AdminMailSettings> {
    const r = await request<ApiResponse<AdminMailSettings>>("/admin/mail/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    return normalizeMailSettings(r.data);
  },

  /** Przepisuje konfigurację SMTP z ustawień CMA (/cma/ustawienia). */
  async importCma(): Promise<AdminMailSettings> {
    const r = await request<ApiResponse<AdminMailSettings>>("/admin/mail/import-cma", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return normalizeMailSettings(r.data);
  },

  /** Wiadomość testowa; bez `to` backend wysyła na adres nadawcy. */
  async testSmtp(to?: string): Promise<{ messageId: string | null }> {
    const r = await request<ApiResponse<{ messageId?: string | null }>>("/admin/mail/test-smtp", {
      method: "POST",
      body: JSON.stringify(to ? { to } : {}),
    });
    return { messageId: r.data?.messageId ?? null };
  },

  /** „Sprawdź połączenie” — łączy się i loguje, nic nie wysyła. Zwraca komunikat i ostatni test. */
  async verifySmtp(): Promise<{ message: string; lastCheck: MailLastCheck | null }> {
    const r = await request<ApiResponse<{ lastCheck?: unknown }> & { message?: string }>("/admin/mail/verify-smtp", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return { message: r.message ?? "Połączenie działa.", lastCheck: normalizeLastCheck(r.data?.lastCheck) };
  },

  /** Testowe zlecenie — podgląd HTML (nic nie wysyła, działa bez skrzynki). */
  async testOrderPreview(variant: TestOrderVariant): Promise<TestOrderPreview> {
    const r = await request<ApiResponse<TestOrderPreview>>("/admin/mail/test-order/preview", {
      method: "POST",
      body: JSON.stringify({ variant }),
    });
    const d = (r.data ?? {}) as Partial<TestOrderPreview>;
    return {
      variant: d.variant ?? variant,
      subject: d.subject ?? "",
      html: d.html ?? "",
      text: d.text ?? "",
      defaultTo: d.defaultTo ?? null,
      appBaseUrl: d.appBaseUrl ?? "",
    };
  },

  /** Testowe zlecenie — wysyłka na jeden adres (pusty = adres powiadomień, potem adres admina). */
  async testOrderSend(variant: TestOrderVariant, to?: string): Promise<{ message: string; to: string }> {
    const r = await request<ApiResponse<{ to?: string }> & { message?: string }>("/admin/mail/test-order/send", {
      method: "POST",
      body: JSON.stringify(to ? { variant, to } : { variant }),
    });
    return { message: r.message ?? "Wysłano testowe zlecenie.", to: r.data?.to ?? to ?? "" };
  },

  /** Przykładowe powiadomienie o nowym zleceniu na zapisany adres powiadomień. */
  async testNotify(): Promise<{ message: string }> {
    const r = await request<ApiResponse<{ to?: string }> & { message?: string }>("/admin/mail/test-notify", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return { message: r.message ?? "Wysłano testowe powiadomienie." };
  },

  async log(params?: {
    limit?: number;
    offset?: number;
    entityType?: string;
    entityId?: number;
  }): Promise<{ items: MailLogEntry[]; total: number }> {
    const qs = new URLSearchParams();
    if (params?.limit != null) qs.set("limit", String(params.limit));
    if (params?.offset != null) qs.set("offset", String(params.offset));
    if (params?.entityType) qs.set("entityType", params.entityType);
    if (params?.entityId != null) qs.set("entityId", String(params.entityId));
    const q = qs.toString();
    const r = await request<ApiResponse<{ items: MailLogEntry[]; total: number }>>(
      `/admin/mail/log${q ? `?${q}` : ""}`
    );
    return normalizeMailLogList(r.data);
  },
};

/**
 * Wynik wysyłki maila zlecenia.
 *
 * Nie rzucamy wyjątkiem, bo backend przy porażce SMTP zwraca 502 RAZEM z
 * wpisem dziennika (`data`) — a `request()` przy błędzie odrzuca całe ciało
 * odpowiedzi. Tu chcemy i komunikat, i wpis, żeby historia w oknie od razu
 * pokazała nieudaną próbę.
 */
export interface OrderMailSendResult {
  ok: boolean;
  entry: MailLogEntry | null;
  error?: string;
  status: number;
}

export async function sendOrderMail(
  id: number,
  body: { variant: OrderMailVariant; to: string[]; cc?: string[]; bcc?: string[] }
): Promise<OrderMailSendResult> {
  const response = await fetch(`${API_BASE}/orders/${id}/mail/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const raw = (await response.json().catch(() => ({}))) as ApiResponse<unknown>;
  const entry = raw.data ? normalizeMailLogEntry(raw.data) : null;
  if (response.ok && raw.success) return { ok: true, entry, status: response.status };
  return {
    ok: false,
    entry,
    error:
      raw.error ||
      (response.status === 404
        ? "Backend nie obsługuje jeszcze wysyłki maili."
        : `Nie udało się wysłać maila (HTTP ${response.status}).`),
    status: response.status,
  };
}

/** Historia wysyłek konkretnego zlecenia (ten sam dziennik, zawężony). */
/** Powiadomienie o nowym zleceniu (src/services/order-notify.ts) — stan na karcie zlecenia. */
export interface OrderNotifyRecord {
  /** `pending` = wysyłka w toku (wpis powstaje przed wysyłką). */
  status: "sent" | "failed" | "pending";
  to: string;
  origin: "internal" | "public" | "lead" | "offer";
  message: string | null;
  detail: string | null;
  /** UTC „RRRR-MM-DD GG:MM:SS”. */
  at: string;
  userLabel: string | null;
  /** Wysyłka przerwana (np. restart serwera) — wynik nieznany. */
  interrupted?: boolean;
}
export interface OrderNotifyStatus {
  last: OrderNotifyRecord | null;
  inFlight: boolean;
  enabled: boolean;
  configuredTo: string | null;
  /** Dlaczego „Ponów” jest niedostępne (np. powiadomienia wyłączone); null = dostępne. */
  retryBlocked: string | null;
}

export async function getOrderNotifyStatus(id: number): Promise<OrderNotifyStatus> {
  const r = await request<ApiResponse<OrderNotifyStatus>>(`/orders/${id}/notify`);
  const d = (r.data ?? {}) as Partial<OrderNotifyStatus>;
  return {
    last: d.last ?? null,
    inFlight: d.inFlight === true,
    enabled: d.enabled === true,
    configuredTo: d.configuredTo ?? null,
    retryBlocked: typeof d.retryBlocked === "string" ? d.retryBlocked : null,
  };
}

/** Ponowienie nieudanego powiadomienia. Błąd SMTP = wyjątek z `body.detail` i `body.data.last`. */
export async function retryOrderNotify(id: number): Promise<OrderNotifyRecord | null> {
  const r = await request<ApiResponse<{ last: OrderNotifyRecord | null }>>(`/orders/${id}/notify/retry`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  return r.data?.last ?? null;
}

export async function getOrderMailLog(id: number): Promise<MailLogEntry[]> {
  const r = await request<ApiResponse<{ items: MailLogEntry[] }>>(`/orders/${id}/mail/log`);
  return normalizeMailLogList(r.data).items;
}

/** Status błędu z `request` (404 = endpointu jeszcze nie ma, 403 = brak uprawnień). */
export const errStatus = (e: unknown): number | undefined =>
  typeof e === "object" && e !== null && "status" in e && typeof (e as { status: unknown }).status === "number"
    ? (e as { status: number }).status
    : undefined;

/** Czy błąd oznacza „backend nie ma jeszcze tego endpointu". */
export const isMissingEndpoint = (e: unknown): boolean => errStatus(e) === 404;

// ---------------------------------------------------------------------------
// Analityka — przychód / koszt / zysk w trzech przekrojach
// ---------------------------------------------------------------------------
//
// Wszystkie trzy widoki mówią tym samym słownikiem faktów, liczonym w
// src/routes/analytics.ts:
//   revenue = coalesce(monthly_zdw,0) + coalesce(monthly_ofi,0) + coalesce(monthly_rental,0)
//             — abonament ZDW PLUS abonament OFI PLUS dzierżawa sprzętu
//   cost    = personnelCost + otherCost      ← KOSZT SKŁADA SIĘ Z DWÓCH CZĘŚCI
//   profit  = revenue - cost                 margin = profit / revenue * 100
// gdzie `personnelCost` to koszt osobowy policzony z wypłat kadrowych (mapowanie
// hr_objects.object_id → obiekt), a `otherCost` to ręczne `objects.monthly_cost`
// (monitoring, sprzęt, abonamenty). Nigdy jedno ZAMIAST drugiego — podmiana
// zaniżyłaby koszt obiektów fizycznej ochrony o całą pensję załogi.
// Kluczowe rozróżnienie: koszt NULL znaczy „nieuzupełniony”, a nie 0 zł.
// Sumy traktują go jak zero, ale `objectsWithCost` / `coverage` mówią, na ilu
// obiektach ta arytmetyka w ogóle się opiera — bez tego marża kłamie.
//
// KWOTY SĄ NETTO, ale w DWÓCH różnych znaczeniach. Strona handlowa (abonamenty,
// koszty pozostałe, nakłady) jest netto „bez VAT". Koszt osobowy pochodzi z wypłat,
// a następnie mnożony przez narzut składek pracodawcy, czyli jest SZACOWANYM pełnym kosztem
// zatrudnienia — mnożnik jest jednak PRZYBLIŻENIEM, bo składki liczy się od brutto,
// a aplikacja zna tylko netto. `personnel.employer` niesie użyte narzuty i strukturę
// form zatrudnienia, żeby UI mogło pokazać, skąd liczba się wzięła.

/** Zakres danych: bieżące (bez archiwum), tylko aktywne, albo wszystko. */
export type AnalyticsScope = "current" | "active" | "all";

/**
 * Linia usługowa, po której zawężona jest CAŁA analityka (filtr działa przed
 * agregacją, więc kontrahenci i handlowcy też liczą się z zawężonego zbioru):
 *   zdv = zdalny dozór wizyjny (kamery / SSWiN / wideorecepcja),
 *   ofi = ochrona fizyczna,
 *   all = obie linie razem (domyślnie).
 *
 * ZBIÓR OBIEKTÓW NIE JEST ROZŁĄCZNY: obiekt z OFI i kamerami POLICZY SIĘ w obu
 * przekrojach, więc suma `objects` przekracza liczbę obiektów. PRZYCHÓD JUŻ TAK:
 * do „zdv" wchodzi abonament ZDW plus dzierżawa, do „ofi" abonament OFI, więc
 * przychód „zdv" plus „ofi" jest DOKŁADNIE równy „all".
 *
 * Różnica dotyczy też kosztu osobowego: w „ofi" liczą się tylko godziny ludzi na
 * obiekcie, w „zdv" tylko udział w puli centrum monitorowania, w „all" oba.
 * Koszt pozostały zostaje w całości po obu stronach — kartoteka ma jedną kwotę
 * kosztu na obiekt, bez rozbicia na linie.
 */
export type AnalyticsService = "zdv" | "ofi" | "gi" | "all";

/**
 * Okno uśredniania KOSZTU OSOBOWEGO: ostatni pełny miesiąc / średnia z 3 / z 12.
 * Jeden miesiąc bywa wystrzałowy (premie, wyrównania), dwanaście rozmywa sezon —
 * stąd domyślna trójka po stronie backendu (`DEFAULT_COST_WINDOW`).
 */
export type CostWindow = 1 | 3 | 12;

/**
 * Skąd wziął się koszt osobowy — blok informacyjny, z którego UI robi przypis.
 *
 * Bez niego „koszt osobowy 0 zł" jest nie do odróżnienia od „nikt nie zmapował
 * pozycji kadrowych na obiekty", a to dwie zupełnie różne historie: pierwsza to
 * wynik, druga to milcząca dziura w danych.
 */
export interface PersonnelInfo {
  costWindow: CostWindow;
  /** Ile miesięcy FAKTYCZNIE weszło do średniej — bywa mniej niż `costWindow`. */
  monthsUsed: number;
  /** Które to miesiące, od najstarszego. */
  months: Array<{ year: number; month: number }>;
  /**
   * Miesiące pominięte w średniej, bo mają wiersze płacowe bez kwot — czekają
   * na księgową. Wymień je w przypisie: sam licznik „dane za 2 z 3" wygląda na
   * awarię, a to brak rozliczenia konkretnego miesiąca.
   */
  skippedMonths: Array<{ year: number; month: number }>;
  /** Ile pozycji słownika kadrowego ma mapowanie na kartotekę obiektów. */
  mappedObjects: number;
  /** Ile pozycji kadrowych jest w ogóle — do przypisu „12 z 44". */
  hrObjectsTotal: number;
  /** 0..1 — jaka część godzin poszła w koszt ogólny firmy zamiast na obiekt. */
  unmappedHoursShare: number;
  /**
   * Podstawa kwoty kosztu osobowego. "employerCost" = wypłata netto przemnożona
   * przez narzut składek pracodawcy (Administracja → Firma), czyli SZACOWANY pełny
   * koszt zatrudnienia. Zastąpiło dawne `net: true` — po doliczeniu składek zdanie
   * „bez składek pracodawcy" przestało być prawdziwe.
   */
  costBasis: "employerCost";
  /** Skąd wzięła się kwota — do przypisu i do obrony liczby przed księgową. */
  employer: EmployerCostInfo;
  /**
   * Druga ścieżka kosztu osobowego: udział w puli centrum monitorowania.
   * Backend wysyła to od początku, a typ milczał — więc i przypis milczał,
   * choć chodzi o blisko połowę całego kosztu osobowego.
   */
  cma: CmaAllocationInfo;
}

/**
 * Audyt podziału kosztu centrum monitorowania (`src/lib/object-personnel-cost.ts`).
 * Ta sama intencja co przy `employer`: liczba ma dać się OBRONIĆ („obiekt dostał
 * 3 jednostki × 439 zł"), a braki danych mają być widoczne, a nie po cichu
 * zaniżać koszt.
 */
export interface CmaAllocationInfo {
  /** Koszt puli CMA w zł/mies. po narzucie składkowym. 0 = mechanizm nieaktywny. */
  pool: number;
  /** Mianownik — suma jednostek dozoru wszystkich obiektów firmy. */
  units: number;
  /** `pool / units` — ile kosztuje jedna dozorowana jednostka. */
  perUnit: number;
  /** Ile obiektów faktycznie weszło do mianownika (jednostki > 0). */
  objectsInDenominator: number;
  /** Obiekty z usługą kamer, ale bez podanej ilości — mają ZANIŻONY udział. */
  objectsMissingCameraCount: number;
  /** Ile pozycji kadrowych oznaczono jako pula (0 = mechanizm nieaktywny). */
  poolPositions: number;
}

/** Rozliczenie narzutu składek: ile wierszy poszło którą formą i jakim mnożnikiem. */
export interface EmployerCostInfo {
  applied: true;
  /** Ile wypłat użyło narzutu danej formy zatrudnienia. */
  byForm: {
    uop: number;
    zlecenieZua: number;
    zlecenieZza: number;
    /** Rozliczenia biura bez dopasowanej umowy — narzut domyślny. */
    officeFallback: number;
  };
  /** Globalne wartości narzutów (spółka może mieć własne). */
  markups: { uop: number; zlecenieZua: number; zlecenieZza: number; officeDefault: number };
  /** Ile spółek ma własne narzuty zamiast globalnych. */
  companyOverrides: number;
  /** Koszt łączny / wypłaty netto łącznie — jedna liczba do pokazania w UI. */
  effectiveMarkup: number;
}

export interface AnalyticsTotals {
  objects: number;
  /** Ile obiektów ma UZUPEŁNIONY koszt (monthly_cost IS NOT NULL). */
  objectsWithCost: number;
  /** objectsWithCost / objects, 0..1 — „na ilu obiektach opiera się marża”. */
  coverage: number;
  revenue: number;
  /** Koszt CAŁKOWITY: `personnelCost + otherCost`. */
  cost: number;
  /** Część osobowa — z wypłat kadrowych, netto „na rękę". */
  personnelCost: number;
  /** Część pozostała — ręczne `objects.monthly_cost` (monitoring, sprzęt). */
  otherCost: number;
  profit: number;
  /** Procent; null gdy przychód = 0 (marża byłaby dzieleniem przez zero). */
  margin: number | null;
  setupCost: number;
  /** Średni przychód na obiekt; null gdy brak obiektów. */
  arpo: number | null;
  /** Obiekty z uzupełnionym kosztem i ujemnym zyskiem. */
  unprofitable: number;
  noRevenue: number;
  personnel: PersonnelInfo;
}

/** Kubełek zestawienia (wg typu, statusu, spółki, przedziału marży). */
export interface AnalyticsBucket {
  key: string;
  /** Gotowa etykieta z backendu; brak = front zna własną (label mapy z utils). */
  label?: string;
  count: number;
  revenue: number;
  cost: number;
  profit: number;
}

/** Wspólna koperta odpowiedzi wszystkich trzech widoków. */
interface AnalyticsEnvelope {
  scope: AnalyticsScope;
  /** Echo parametru zapytania — linia usługowa, do której zawężono dane. */
  service: AnalyticsService;
  /** Echo parametru zapytania — okno, z którego policzono koszt osobowy. */
  costWindow: CostWindow;
  generatedAt: string;
  totals: AnalyticsTotals;
  personnel: PersonnelInfo;
}

export interface AnalyticsContractorRow {
  id: number;
  name: string;
  city: string | null;
  active: boolean;
  salesperson: { id: number; firstName: string; lastName: string } | null;
  objectsCount: number;
  activeObjectsCount: number;
  objectsWithCost: number;
  revenue: number;
  cost: number;
  /** Rozbicie kosztu: osobowy z Kadr + pozostały z kartotek obiektów. */
  personnelCost: number;
  otherCost: number;
  profit: number;
  margin: number | null;
  setupCost: number;
  /** Miesiące zwrotu z instalacji; null = brak nakładu albo zysk <= 0. */
  payback: number | null;
  arpo: number | null;
}

export interface AnalyticsContractorsData extends AnalyticsEnvelope {
  rows: AnalyticsContractorRow[];
  /** Kontrahenci bez ani jednego obiektu — poza rankingami, ale warto o nich wiedzieć. */
  contractorsWithoutObjects: number;
}

export interface AnalyticsObjectRow {
  id: number;
  name: string;
  city: string | null;
  /**
   * Usługi obiektu — z nich składa się kolumna „Usługi” i przekrój po usługach.
   * Analityka ma własne, zwięzłe nazwy pól (src/routes/analytics.ts →
   * `ObjectServicesInfo`); kartoteka trzyma je jako `hasCameras` itd.
   */
  services?: {
    sswin: boolean;
    cameras: boolean;
    /** null przy `cameras` = usługa jest, ale kamer nikt nie policzył (≠ zero). */
    cameraCount: number | null;
    ofi: boolean;
    videoreception: boolean;
    /** Faza 2 — `?`, bo starszy backend ich nie odsyła. */
    videoverification?: boolean;
    kd?: boolean;
    gi?: boolean;
  };
  /**
   * OKRESY usług tego obiektu — pełna lista, także zakończone (z nich bierze się
   * druga linia w kolumnie „Usługi” i mianownik CMA per miesiąc). `?` bo starszy
   * backend ich nie odsyła; wtedy zostaje samo `services` wyżej (stan na dziś).
   */
  servicePeriods?: ObjectService[];
  /** Przewidywane zakończenie obiektu (YYYY-MM-DD); null = bezterminowo. */
  expectedEndDate?: string | null;
  /** Waga obiektu w podziale kosztu centrum monitorowania (SSWiN + wideorecepcja + kamery). */
  serviceUnits?: number;
  status: "pending" | "in_progress" | "active" | "inactive";
  contractorId: number;
  contractorName: string | null;
  companyName: string | null;
  salesperson: {
    id: number;
    firstName: string;
    lastName: string;
    /** true = opiekun kontrahenta, obiekt nie ma własnego handlowca. */
    inherited: boolean;
  } | null;
  revenue: number;
  cost: number;
  /** Rozbicie kosztu: osobowy z Kadr + pozostały z pola `monthly_cost`. */
  personnelCost: number;
  otherCost: number;
  profit: number;
  margin: number | null;
  setupCost: number;
  payback: number | null;
  /** false = koszt nieuzupełniony; marża i zysk są wtedy nieznane, nie zerowe. */
  hasCost: boolean;
}

export interface AnalyticsObjectsData extends AnalyticsEnvelope {
  rows: AnalyticsObjectRow[];
  /**
   * Przekrój po usługach. NIE SUMUJE SIĘ do całości: obiekt z kamerami i SSWiN-em
   * wchodzi do obu kubełków, a obiekt bez ani jednej usługi — do żadnego.
   */
  byService: AnalyticsBucket[];
  byStatus: AnalyticsBucket[];
  byCompany: AnalyticsBucket[];
  /** Zawsze 6 pozycji: „<0%”, „0–20”, „20–40”, „40–60”, „60%+”, „brak danych”. */
  marginBuckets: AnalyticsBucket[];
  /**
   * Obiekty kończące się w horyzoncie (domyślnie 90 dni): przewidywane zakończenie
   * w horyzoncie ALBO wszystkie aktywne okresy usług z końcem w horyzoncie.
   * `revenue` = miesięczny przychód zagrożony. `?` bo starszy backend nie liczy.
   */
  endingSoon?: { count: number; revenue: number; horizonDays: number };
  /** Ostatnie 12 miesięcy — patrz `AnalyticsTimelinePoint`. `?` jak wyżej. */
  timeline?: AnalyticsTimelinePoint[];
}

/**
 * Jeden miesiąc serii czasowej usług. Liczony z OKRESÓW, ale kwoty są BIEŻĄCE
 * (`monthly_zdw/ofi/rental` z kartoteki) — historii cen nie mamy, więc `revenue`
 * odpowiada na „ile dzisiejszymi stawkami warte były wtedy aktywne obiekty”,
 * a nie „ile wtedy zafakturowano”. Karta musi to mówić w `CoverageNote`.
 */
export interface AnalyticsTimelinePoint {
  /** YYYY-MM */
  month: string;
  /** Obiekty z ≥1 usługą aktywną w tym miesiącu. */
  activeObjects: number;
  /** Jednostki usług aktywnych w miesiącu, per rodzaj (kamery = suma sztuk). */
  activeUnits: Record<ObjectServiceKind, number>;
  /** Okresy zaczęte w tym miesiącu — TYLKO te ze znaną datą startu. */
  started: number;
  /**
   * Okresy z datą startu SZACOWANĄ (`startEstimated`), które wypadły w tym
   * miesiącu i NIE weszły do `started`. Do dopisania przy punkcie wykresu
   * („+147 z datą szacowaną”), żeby miesiąc importu kartoteki nie wyglądał na
   * miesiąc bez ani jednego pozyskania. Opcjonalne — starsze API tego nie ma.
   */
  startedEstimated?: number;
  /** Okresy zakończone w tym miesiącu. */
  ended: number;
  revenue: number;
}

export interface AnalyticsSalespersonRow {
  id: number;
  firstName: string;
  lastName: string;
  region: string | null;
  active: boolean;
  /** Powiązanie z kartoteką kadrową; null = osoba spoza listy płac. */
  employeeId: number | null;
  contractorsCount: number;
  objectsCount: number;
  objectsWithCost: number;
  unprofitableObjects: number;
  revenue: number;
  objectsCost: number;
  /** Rozbicie kosztu obiektów portfela: osobowy z Kadr + pozostały. */
  objectsPersonnelCost: number;
  objectsOtherCost: number;
  setupCost: number;
  /** Koszt własny handlowca (wynagrodzenie, auto, telefon). */
  ownCost: number;
  /**
   * Skąd `ownCost`: „kadry" = z wypłat powiązanego pracownika (pole ręczne jest
   * wtedy IGNOROWANE, inaczej ten sam człowiek kosztowałby firmę dwa razy),
   * „reczny" = z pola `salespeople.monthly_cost`.
   */
  ownCostSource: "kadry" | "reczny";
  /** Kwota z pola ręcznego; przy źródle „kadry" NIE wchodzi do wyniku. */
  manualMonthlyCost: number | null;
  commissionRate: number | null;
  commission: number;
  /** Marża portfela PRZED kosztem handlowca: revenue - objectsCost. */
  contribution: number;
  /** contribution - ownCost - commission. */
  profit: number;
  margin: number | null;
  /** Ile złotych przychodu na złotówkę kosztu handlowca; < 1 = nie zarabia na siebie. */
  roi: number | null;
}

/** Portfel bez opiekuna — przychód, którego nikt nie prowadzi. */
export interface AnalyticsUnassigned {
  objectsCount: number;
  objectsWithCost: number;
  unprofitableObjects: number;
  revenue: number;
  objectsCost: number;
  objectsPersonnelCost: number;
  objectsOtherCost: number;
  setupCost: number;
  profit: number;
  margin: number | null;
}

export interface AnalyticsSalespeopleData extends AnalyticsEnvelope {
  totals: AnalyticsTotals & {
    salespeopleCost: number;
    commission: number;
    netProfit: number;
    unassignedRevenue: number;
    salespeopleWithCost: number;
  };
  rows: AnalyticsSalespersonRow[];
  unassigned: AnalyticsUnassigned;
}

function analyticsQuery(params?: {
  scope?: AnalyticsScope;
  limit?: number;
  costWindow?: CostWindow;
  service?: AnalyticsService;
}) {
  const sp = new URLSearchParams();
  if (params?.scope) sp.set("scope", params.scope);
  if (params?.limit) sp.set("limit", String(params.limit));
  // Brak wartości = nie wysyłamy parametru: domyślne okno (3 mies.) zna backend
  // i nie ma powodu, żeby front trzymał drugą kopię tej decyzji.
  if (params?.costWindow) sp.set("costWindow", String(params.costWindow));
  // Tak samo z przekrojem usługowym: brak parametru = „oba" po stronie backendu.
  if (params?.service && params.service !== "all") sp.set("service", params.service);
  const q = sp.toString();
  return q ? `?${q}` : "";
}

export async function getAnalyticsContractors(params?: {
  scope?: AnalyticsScope;
  limit?: number;
  costWindow?: CostWindow;
  service?: AnalyticsService;
}) {
  return request<ApiResponse<AnalyticsContractorsData>>(
    `/analytics/kontrahenci${analyticsQuery(params)}`
  );
}

export async function getAnalyticsObjects(params?: {
  scope?: AnalyticsScope;
  limit?: number;
  costWindow?: CostWindow;
  service?: AnalyticsService;
}) {
  return request<ApiResponse<AnalyticsObjectsData>>(
    `/analytics/obiekty${analyticsQuery(params)}`
  );
}

export async function getAnalyticsSalespeople(params?: {
  scope?: AnalyticsScope;
  limit?: number;
  costWindow?: CostWindow;
  service?: AnalyticsService;
}) {
  return request<ApiResponse<AnalyticsSalespeopleData>>(
    `/analytics/handlowcy${analyticsQuery(params)}`
  );
}

/**
 * Lejek sprzedaży (`GET /analytics/lejek`) — drugi, niezależny od rentowności
 * przekrój zakładki „Handlowcy”: droga szansy przez etapy zamiast pieniędzy
 * z obiektów. Wszystkie liczby (poza `rotting`/`openNow`, które są stanem NA
 * TERAZ) dotyczą jednej KOHORTY: szans utworzonych między `from` a `to`.
 *
 * Kształt jest gotowy do rysowania — front nie liczy tu niczego poza
 * formatowaniem; etykiety etapów i powodów przegranej bierze z
 * `@/lib/sales-labels` (jedno źródło nazw dla całego modułu handlowego).
 */
export interface AnalyticsFunnelStage {
  stage: LeadStage;
  /** Ile szans kohorty KIEDYKOLWIEK dotarło do tego etapu (cofnięcie nie odbiera dotarcia). */
  reached: number;
  /** Ile stoi na nim dziś. */
  current: number;
  /** Konwersja do następnego etapu w % (null: ostatni etap albo `reached = 0`). */
  conversion: number | null;
  /** Średni czas ZAKOŃCZONEGO pobytu w etapie (dni); null = brak próbek. */
  avgDays: number | null;
  avgDaysSamples: number;
  /** Wartość szans, które dotarły do etapu (MRR netto / wdrożenie netto). */
  monthly: number;
  setup: number;
}

export interface AnalyticsFunnelSalesperson {
  /** null = szanse bez opiekuna. */
  salespersonId: number | null;
  name: string;
  leads: number;
  won: number;
  lost: number;
  open: number;
  winRate: number | null;
  wonMonthly: number;
  wonSetup: number;
  avgDaysToWin: number | null;
}

export interface AnalyticsFunnelData {
  /** Zakres kohorty (YYYY-MM-DD, `to` włącznie). */
  from: string;
  to: string;
  salespersonId: number | "none" | null;
  generatedAt: string;
  /** Liczność kohorty. */
  leads: number;
  /** Etapy otwarte + „wygrany” na końcu. */
  funnel: AnalyticsFunnelStage[];
  won: { count: number; monthly: number; setup: number; medianDaysToWin: number | null };
  /** `reason: null` = przegrana bez podanego powodu. */
  lost: { count: number; byReason: { reason: LeadLostReason | null; count: number }[] };
  /** 0..100; null gdy w kohorcie nic jeszcze się nie zamknęło. */
  winRate: number | null;
  bySalesperson: AnalyticsFunnelSalesperson[];
  /** STAN NA TERAZ (nie kohorta): otwarte szanse i ile z nich gnije. */
  rotting: number;
  openNow: number;
  /** Ile szans kohorty ma w dzienniku choć jedną zmianę etapu — bez tego „0 dni” to nie wynik. */
  coverage: { leadsWithHistory: number; leads: number };
}

export async function getAnalyticsFunnel(params?: {
  from?: string;
  to?: string;
  salespersonId?: number | "none";
}) {
  const sp = new URLSearchParams();
  if (params?.from) sp.set("from", params.from);
  if (params?.to) sp.set("to", params.to);
  if (params?.salespersonId != null) sp.set("salespersonId", String(params.salespersonId));
  const q = sp.toString();
  return request<ApiResponse<AnalyticsFunnelData>>(`/analytics/lejek${q ? `?${q}` : ""}`);
}

// ---------------------------------------------------------------------------
// Manuale (Techniczny → /technical/manuale)
// Biblioteka instrukcji z załącznikami (jak notatki kalendarza) i powiązaniami
// z towarami magazynu / usługami. Backend: src/routes/manuals.ts.
// ---------------------------------------------------------------------------

/** Załącznik manuala — obrazki backend konwertuje do WebP, więc `fileName` może różnić się od oryginału. */
export interface ManualAttachment {
  id: number;
  fileName: string;
  mime: string;
  size: number;
  kind: "image" | "file";
  width: number | null;
  height: number | null;
  /** Ścieżka względem origin: `/api/manuals/attachments/:id`. */
  url: string;
  /** To samo z `?download=1` (Content-Disposition: attachment). */
  downloadUrl?: string;
  createdAt?: string;
  /** Punkt, do którego plik należy; null = plik „luzem” („Pozostałe pliki”). */
  sectionId: number | null;
  /** Kolejność w obrębie punktu (albo wśród plików bez punktu). */
  position: number;
}

/**
 * Punkt („1.”) albo podpunkt („1.1”) manuala — maksymalnie dwa poziomy.
 * `children` jest wypełnione tylko dla punktów poziomu 1; wszystko posortowane po `position`.
 */
export interface ManualSection {
  id: number;
  parentId: number | null;
  position: number;
  title: string | null;
  body: string | null;
  attachments: ManualAttachment[];
  children: ManualSection[];
}

/**
 * Węzeł wejścia `PUT /manuals/:id/sections`. `id` = punkt istniejący (update),
 * brak `id` = nowy punkt — wtedy `key` wraca w `keyMap` z nadanym id, żeby dało
 * się dograć do niego pliki.
 */
export interface ManualSectionInput {
  id?: number;
  key?: string;
  title?: string | null;
  body?: string | null;
  /** Załączniki punktu w kolejności wyświetlania; niewymienione tracą przypisanie. */
  attachmentIds?: number[];
  children?: ManualSectionInput[];
}

/** Odpowiedź `PUT /manuals/:id/sections`: manual po zapisie + mapowanie `key` → nadane id. */
export interface ManualSectionsResult {
  manual: Manual;
  keyMap: Record<string, number>;
}

/** Powiązanie manuala z towarem magazynu albo usługą. */
export interface ManualLink {
  id: number;
  kind: "item" | "service";
  /** Id towaru (`warehouse_items`) albo usługi (`services`). */
  refId: number;
  name: string;
  /** SKU/producent dla towaru, kategoria/jednostka dla usługi. */
  meta: string | null;
}

export interface Manual {
  id: number;
  title: string;
  description: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
  attachmentsCount: number;
  /** WSZYSTKIE załączniki manuala, płasko — również te przypisane do punktów. */
  attachments: ManualAttachment[];
  links: ManualLink[];
  /** Struktura treści: punkty poziomu 1 z podpunktami w `children`. */
  sections: ManualSection[];
  /** Załączniki bez punktu (`sectionId === null`) — w podglądzie „Pozostałe pliki”. */
  unassignedAttachments: ManualAttachment[];
}

/** Wynik wyszukiwarki towarów w pickerze powiązań. */
export interface ManualPickItem {
  id: number;
  name: string;
  sku: string | null;
  manufacturer: string | null;
  category: string | null;
}

/** Wynik wyszukiwarki usług w pickerze powiązań. */
export interface ManualPickService {
  id: number;
  name: string;
  category: string | null;
  unit: string | null;
}

/** Limity załączników manuala — te same, co przy notatkach kalendarza. */
export const MANUAL_ATTACHMENT_MAX_FILES = 15;
export const MANUAL_ATTACHMENT_MAX_SIZE = 5 * 1024 * 1024;
export const MANUAL_ATTACHMENT_ACCEPT = CALENDAR_ATTACHMENT_ACCEPT;

/** Klucze sortowania listy manuali (backend: title|updatedAt|createdAt|attachmentsCount). */
export type ManualSortKey = "title" | "updatedAt" | "createdAt" | "attachmentsCount";

export const manualsApi = {
  /** Cała lista (paginacja i filtry docelowo po stronie klienta — zbiór jest mały). */
  async list(params?: {
    q?: string;
    itemId?: number;
    serviceId?: number;
    sort?: ManualSortKey;
    dir?: "asc" | "desc";
  }) {
    const sp = new URLSearchParams();
    if (params?.q?.trim()) sp.set("q", params.q.trim());
    if (params?.itemId !== undefined) sp.set("itemId", String(params.itemId));
    if (params?.serviceId !== undefined) sp.set("serviceId", String(params.serviceId));
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.dir) sp.set("dir", params.dir);
    const q = sp.toString();
    return request<ApiResponse<Manual[]>>(`/manuals${q ? `?${q}` : ""}`);
  },

  async get(id: number) {
    return request<ApiResponse<Manual>>(`/manuals/${id}`);
  },

  /**
   * Nowy manual — multipart, bo od razu przyjmuje pliki. Powiązania jadą jako
   * JSON-owe tablice w polach formularza (`itemIds`, `serviceIds`).
   */
  async create(input: {
    title: string;
    description?: string;
    files?: File[];
    itemIds?: number[];
    serviceIds?: number[];
  }) {
    const fd = new FormData();
    fd.append("title", input.title);
    fd.append("description", input.description ?? "");
    if (input.itemIds?.length) fd.append("itemIds", JSON.stringify(input.itemIds));
    if (input.serviceIds?.length) fd.append("serviceIds", JSON.stringify(input.serviceIds));
    for (const f of input.files ?? []) fd.append("files", f, f.name);
    return requestMultipart<ApiResponse<Manual>>("/manuals", fd);
  },

  async update(id: number, input: { title?: string; description?: string | null }) {
    return request<ApiResponse<Manual>>(`/manuals/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  async remove(id: number) {
    return request<ApiResponse<null>>(`/manuals/${id}`, { method: "DELETE" });
  },

  /**
   * Dokłada pliki do istniejącego manuala (limit liczony łącznie — backend zwróci 400).
   * `sectionId` = punkt docelowy (pliki lądują na jego końcu); bez niego plik jest „luzem”.
   */
  async addAttachments(id: number, files: File[], sectionId?: number | null) {
    const fd = new FormData();
    for (const f of files) fd.append("files", f, f.name);
    if (sectionId != null) fd.append("sectionId", String(sectionId));
    return requestMultipart<ApiResponse<Manual>>(`/manuals/${id}/attachments`, fd);
  },

  /**
   * Zastępuje CAŁĄ strukturę punktów manuala oraz przypisanie załączników do nich.
   * Punkty nieobecne w wejściu są kasowane (ich pliki wracają do „Pozostałych”, nie giną).
   */
  async setSections(id: number, sections: ManualSectionInput[]) {
    return request<ApiResponse<ManualSectionsResult>>(`/manuals/${id}/sections`, {
      method: "PUT",
      body: JSON.stringify({ sections }),
    });
  },

  async deleteAttachment(attachmentId: number) {
    return request<ApiResponse<null>>(`/manuals/attachments/${attachmentId}`, { method: "DELETE" });
  },

  /** Zastępuje CAŁY zbiór powiązań manuala. */
  async setLinks(id: number, links: { itemIds: number[]; serviceIds: number[] }) {
    return request<ApiResponse<Manual>>(`/manuals/${id}/links`, {
      method: "PUT",
      body: JSON.stringify(links),
    });
  },

  /** Wyszukiwarka towarów do pickera — własny endpoint manuali (bez uprawnień do magazynu). */
  async pickItems(q: string) {
    const sp = new URLSearchParams();
    if (q.trim()) sp.set("q", q.trim());
    const s = sp.toString();
    return request<ApiResponse<ManualPickItem[]>>(`/manuals/pick/items${s ? `?${s}` : ""}`);
  },

  /** Wyszukiwarka usług do pickera. */
  async pickServices(q: string) {
    const sp = new URLSearchParams();
    if (q.trim()) sp.set("q", q.trim());
    const s = sp.toString();
    return request<ApiResponse<ManualPickService[]>>(`/manuals/pick/services${s ? `?${s}` : ""}`);
  },
};

// ---------------------------------------------------------------------------
// CMA → Grupy interwencyjne (/cma/grupy-interwencyjne)
// Firmy świadczące usługę grupy interwencyjnej, warunki per obiekt (historia
// wierszy) i rejestr podjazdów z rozliczeniem. Backend:
// src/routes/intervention-groups.ts, prefiks /api/cma/intervention-groups.
// ---------------------------------------------------------------------------

/** Załącznik firmy / warunków / interwencji — obrazki backend konwertuje do WebP. */
export interface InterventionAttachment {
  id: number;
  fileName: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  width: number | null;
  height: number | null;
  url: string;
  /** To samo z dyspozycją `attachment`. */
  downloadUrl?: string;
  createdAt?: string;
}

/** Firma interwencyjna (podwykonawca dojeżdżający na alarm). */
export interface InterventionCompany {
  id: number;
  name: string;
  /** Obszar działania (miasta, województwa) — tekst z kartoteki. */
  area: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  active: boolean;
  /** Ile obiektów ma warunki z tą firmą (wszystkie wiersze, także zakończone). */
  objectsCount: number;
  /** Ile z nich obowiązuje na dziś. */
  activeTermsCount: number;
  /** Umowy ramowe. */
  attachments: InterventionAttachment[];
  createdAt: string;
  updatedAt: string;
}

export interface InterventionCompanyInput {
  name: string;
  area?: string | null;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  active?: boolean;
}

/**
 * Warunki grupy interwencyjnej na obiekcie. Obiekt może mieć WIELE wierszy —
 * to historia zmian firm, a nie jedno ustawienie. Kwoty są złotówkowe netto,
 * a `null` znaczy „nikt nie uzupełnił”, nie 0 zł.
 */
export interface InterventionTerm {
  id: number;
  objectId: number;
  companyId: number;
  companyName: string;
  objectName: string;
  objectAddress: string | null;
  objectCity: string | null;
  contractorName: string | null;
  /** YYYY-MM-DD. */
  startDate: string;
  /** YYYY-MM-DD albo null = obowiązuje bezterminowo. */
  endDate: string | null;
  /** Kwota jednego podjazdu poza pulą darmowych. */
  calloutFee: number | null;
  subscriptionFee: number | null;
  /** Ile podjazdów w miesiącu wchodzi w abonament. */
  freeCallouts: number | null;
  hourlyStandbyFee: number | null;
  notes: string | null;
  /** `end_date IS NULL OR end_date >= dziś` — liczone przez backend. */
  isCurrent: boolean;
  /** Umowa na obiekt. */
  attachments: InterventionAttachment[];
  createdAt: string;
  updatedAt: string;
}

export interface InterventionTermInput {
  /** Tylko przy tworzeniu — PUT nie przenosi warunków na inny obiekt. */
  objectId?: number;
  companyId: number;
  startDate: string;
  endDate?: string | null;
  calloutFee?: number | null;
  subscriptionFee?: number | null;
  freeCallouts?: number | null;
  hourlyStandbyFee?: number | null;
  notes?: string | null;
}

/**
 * Jeden podjazd. Rozliczenie (`seqInMonth`, `isFree`, koszty) liczy backend PRZY
 * ODCZYCIE z warunków obowiązujących w dniu zdarzenia — edycja warunków
 * przelicza historię wstecz, więc front tych liczb nie cache'uje.
 */
export interface Intervention {
  id: number;
  objectId: number;
  objectName: string;
  objectCity: string | null;
  companyId: number;
  companyName: string;
  termId: number;
  /** ISO z godziną (`YYYY-MM-DDTHH:mm`). */
  happenedAt: string;
  reason: string | null;
  reportedBy: string | null;
  standbyHours: number | null;
  notes: string | null;
  /** Numer podjazdu w miesiącu kalendarzowym dla pary (obiekt, warunki). */
  seqInMonth: number;
  /** `seqInMonth <= freeCallouts` — podjazd w ramach abonamentu. */
  isFree: boolean;
  calloutCost: number | null;
  standbyCost: number | null;
  totalCost: number | null;
  attachments: InterventionAttachment[];
  createdAt: string;
  updatedAt: string;
}

/** Stopka listy interwencji — sumy z NIE-nullowych składników. */
export interface InterventionSummary {
  count: number;
  freeCount: number;
  calloutCost: number;
  standbyCost: number;
  totalCost: number;
}

export interface InterventionInput {
  /** Wymagane przy tworzeniu; przy PUT zmiana obiektu ponownie rozwiązuje warunki. */
  objectId?: number;
  /** `YYYY-MM-DDTHH:mm` — bez sekund, tak jak daje `<input type="datetime-local">`. */
  happenedAt: string;
  reason?: string | null;
  reportedBy?: string | null;
  standbyHours?: number | null;
  notes?: string | null;
}

/**
 * Wynik wyszukiwarki obiektów — własny endpoint, bez uprawnień do kartoteki.
 *
 * Ten sam kształt obsługuje `ObjectPicker` w innych modułach (drafty umów mają
 * własny `/contracts/drafts/pick/objects`), dlatego spółka jest OPCJONALNA:
 * interwencje jej nie zwracają, a umowy tak (`ContractDraftPickObject`).
 */
export interface InterventionPickObject {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
  contractorName: string | null;
  companyId?: number | null;
  companyName?: string | null;
}

/** Szablony maili: zapytanie o ofertę i wypowiedzenie obiektu. */
export type InterventionMailKind = "rfq" | "termination";

export interface InterventionMailTemplate {
  kind: InterventionMailKind;
  label: string;
  subject: string;
  body: string;
  subjectDefault: string;
  bodyDefault: string;
  /** Czy treść jest wciąż domyślna (nikt jej nie nadpisał w ustawieniach). */
  isDefault: boolean;
  updatedAt: string | null;
}

export interface InterventionMailPlaceholder {
  token: string;
  label: string;
  /** W których szablonach placeholder ma sens. */
  kinds: InterventionMailKind[];
}

export interface InterventionMailPreview {
  subject: string;
  html: string;
  text: string;
  to: string;
  /** Tokeny bez danych — front pokazuje je jako ostrzeżenie nad podglądem. */
  missing: string[];
  sending: { ready: boolean; reason?: string };
}

export interface InterventionMailSendResult {
  ok: boolean;
  /** Wpis dziennika powstaje TAKŻE przy porażce (502) — historia ma to pokazać. */
  logEntry: MailLogEntry | null;
  error?: string;
  status: number;
}

const IG_BASE = "/cma/intervention-groups";

/** Buduje query string, pomijając puste wartości (Radix nie zna pustych stringów). */
function igQuery(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s) sp.set(k, s);
  }
  const q = sp.toString();
  return q ? `?${q}` : "";
}

const igFormData = (files: File[]): FormData => {
  const fd = new FormData();
  for (const f of files) fd.append("files", f, f.name);
  return fd;
};

export const interventionsApi = {
  // --- Firmy ---
  async listCompanies(params?: { q?: string; status?: "all" | "active" | "archived" }) {
    return request<ApiResponse<{ items: InterventionCompany[] }>>(
      `${IG_BASE}/companies${igQuery({ q: params?.q, status: params?.status })}`
    );
  },

  async createCompany(input: InterventionCompanyInput) {
    return request<ApiResponse<InterventionCompany>>(`${IG_BASE}/companies`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  /** Pełny body albo skrót `{ active }` (archiwizacja bez otwierania formularza). */
  async updateCompany(id: number, input: Partial<InterventionCompanyInput>) {
    return request<ApiResponse<InterventionCompany>>(`${IG_BASE}/companies/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  /** Sukces zwraca `{ id }` — katalog załączników kasuje backend. */
  async deleteCompany(id: number) {
    return request<ApiResponse<{ id: number }>>(`${IG_BASE}/companies/${id}`, { method: "DELETE" });
  },

  async addCompanyAttachments(id: number, files: File[]) {
    return requestMultipart<ApiResponse<InterventionCompany>>(
      `${IG_BASE}/companies/${id}/attachments`,
      igFormData(files)
    );
  },

  async deleteCompanyAttachment(id: number, attachmentId: number) {
    return request<ApiResponse<{ id: number; companyId: number }>>(
      `${IG_BASE}/companies/${id}/attachments/${attachmentId}`,
      { method: "DELETE" }
    );
  },

  // --- Warunki ---
  async listTerms(params?: { companyId?: number; status?: "all" | "current" | "ended"; q?: string }) {
    return request<ApiResponse<{ items: InterventionTerm[] }>>(
      `${IG_BASE}/terms${igQuery({ companyId: params?.companyId, status: params?.status, q: params?.q })}`
    );
  },

  /** Warunki jednego obiektu, malejąco po dacie startu (karta obiektu). */
  async listObjectTerms(objectId: number) {
    return request<ApiResponse<{ items: InterventionTerm[] }>>(`${IG_BASE}/objects/${objectId}/terms`);
  },

  async createTerm(input: InterventionTermInput) {
    return request<ApiResponse<InterventionTerm>>(`${IG_BASE}/terms`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async updateTerm(id: number, input: InterventionTermInput) {
    return request<ApiResponse<InterventionTerm>>(`${IG_BASE}/terms/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  async deleteTerm(id: number) {
    return request<ApiResponse<{ id: number }>>(`${IG_BASE}/terms/${id}`, { method: "DELETE" });
  },

  async addTermAttachments(id: number, files: File[]) {
    return requestMultipart<ApiResponse<InterventionTerm>>(
      `${IG_BASE}/terms/${id}/attachments`,
      igFormData(files)
    );
  },

  async deleteTermAttachment(id: number, attachmentId: number) {
    return request<ApiResponse<{ id: number; termId: number }>>(
      `${IG_BASE}/terms/${id}/attachments/${attachmentId}`,
      { method: "DELETE" }
    );
  },

  // --- Interwencje ---
  async listInterventions(params?: {
    objectId?: number;
    companyId?: number;
    /** YYYY-MM; bez parametru backend bierze bieżący miesiąc. */
    month?: string;
    q?: string;
  }) {
    return request<ApiResponse<{ items: Intervention[]; summary: InterventionSummary }>>(
      `${IG_BASE}/interventions${igQuery({
        objectId: params?.objectId,
        companyId: params?.companyId,
        month: params?.month,
        q: params?.q,
      })}`
    );
  },

  /** Interwencje jednego obiektu; bez `month` — cała historia. */
  async listObjectInterventions(objectId: number, month?: string) {
    return request<ApiResponse<{ items: Intervention[]; summary: InterventionSummary }>>(
      `${IG_BASE}/objects/${objectId}/interventions${igQuery({ month })}`
    );
  },

  async createIntervention(input: InterventionInput) {
    return request<ApiResponse<Intervention>>(`${IG_BASE}/interventions`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async updateIntervention(id: number, input: InterventionInput) {
    return request<ApiResponse<Intervention>>(`${IG_BASE}/interventions/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  async deleteIntervention(id: number) {
    return request<ApiResponse<{ id: number }>>(`${IG_BASE}/interventions/${id}`, { method: "DELETE" });
  },

  async addInterventionAttachments(id: number, files: File[]) {
    return requestMultipart<ApiResponse<Intervention>>(
      `${IG_BASE}/interventions/${id}/attachments`,
      igFormData(files)
    );
  },

  async deleteInterventionAttachment(id: number, attachmentId: number) {
    return request<ApiResponse<{ id: number; interventionId: number }>>(
      `${IG_BASE}/interventions/${id}/attachments/${attachmentId}`,
      { method: "DELETE" }
    );
  },

  // --- Picker obiektów (własny endpoint modułu, limit 30) ---
  async pickObjects(q: string) {
    return request<ApiResponse<{ items: InterventionPickObject[] }>>(
      `${IG_BASE}/pick/objects${igQuery({ q })}`
    );
  },

  // --- Szablony maili ---
  async mailTemplates() {
    return request<
      ApiResponse<{ items: InterventionMailTemplate[]; placeholders: InterventionMailPlaceholder[] }>
    >(`${IG_BASE}/mail/templates`);
  },

  async saveMailTemplate(kind: InterventionMailKind, input: { subject: string; body: string }) {
    return request<ApiResponse<InterventionMailTemplate>>(`${IG_BASE}/mail/templates/${kind}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  /** Przywraca treść domyślną (kasuje nadpisanie w `app_settings`). */
  async resetMailTemplate(kind: InterventionMailKind) {
    return request<ApiResponse<InterventionMailTemplate>>(`${IG_BASE}/mail/templates/${kind}`, {
      method: "DELETE",
    });
  },

  async mailPreview(input: {
    kind: InterventionMailKind;
    companyId: number;
    objectId?: number;
    termId?: number;
  }) {
    return request<ApiResponse<InterventionMailPreview>>(`${IG_BASE}/mail/preview`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  /**
   * Wysyłka. Nie rzuca przy 502 — backend zwraca wtedy komunikat RAZEM z wpisem
   * dziennika, a okno ma pokazać jedno i drugie (jak przy mailach zleceń).
   */
  async sendMail(input: {
    kind: InterventionMailKind;
    companyId: number;
    objectId?: number;
    termId?: number;
    to: string[];
    cc?: string[];
    bcc?: string[];
  }): Promise<InterventionMailSendResult> {
    const response = await fetch(`${API_BASE}${IG_BASE}/mail/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const raw = (await response.json().catch(() => ({}))) as ApiResponse<{ logEntry?: unknown }>;
    const rawEntry = raw.data?.logEntry;
    const logEntry = rawEntry ? normalizeMailLogEntry(rawEntry) : null;
    if (response.ok && raw.success) return { ok: true, logEntry, status: response.status };
    return {
      ok: false,
      logEntry,
      error:
        raw.error ||
        (response.status === 404
          ? "Backend nie obsługuje jeszcze wysyłki maili grup interwencyjnych."
          : `Nie udało się wysłać maila (HTTP ${response.status}).`),
      status: response.status,
    };
  },

  /** Historia wysyłek modułu (`entity_type = 'intervention_group'`). */
  async mailLog(params?: { companyId?: number; limit?: number }): Promise<MailLogEntry[]> {
    const r = await request<ApiResponse<{ items: MailLogEntry[] }>>(
      `${IG_BASE}/mail/log${igQuery({ companyId: params?.companyId, limit: params?.limit })}`
    );
    return normalizeMailLogList(r.data).items;
  },
};

// ---------------------------------------------------------------------------
// Handlowy — szanse sprzedaży (`/leads`) i osoby kontaktowe (`/contacts`)
//
// Cały kontrakt modułu handlowego powstaje TUTAJ, w jednym miejscu na końcu
// pliku: ekrany fal 1–3 tylko go używają. Wartości enumów są lustrem
// `src/db/schema.ts` (LEAD_STAGES, LEAD_SOURCES, LEAD_SERVICES,
// LEAD_LOST_REASONS); etykiety PL mieszkają w `@/lib/sales-labels`.
// ---------------------------------------------------------------------------

/** Etapy lejka. Kolejność jak w schemacie — `wygrany`/`przegrany` zamykają szansę. */
export type LeadStage =
  | "nowy"
  | "kontakt"
  | "wizja"
  | "oferta"
  | "negocjacje"
  | "wygrany"
  | "przegrany";

export type LeadSource = "polecenie" | "www" | "formularz" | "telefon" | "targi" | "inne";

/**
 * Usługi, o które szansa zabiega — klucze rejestru usług (`./serviceRegistry`).
 * Od Fazy 2 bez „ochrona” (OFI i grupa interwencyjna to osobne chipy).
 */
export type LeadService = ServiceKey;

export type LeadLostReason =
  | "cena"
  | "konkurencja"
  | "brak_decyzji"
  | "brak_potrzeby"
  | "brak_kontaktu"
  | "inne";

/**
 * Powód „gnicia" szansy liczony przez backend (`SALES_ROT_DAYS = 7`):
 * `no_activity` = brak zaplanowanej następnej aktywności, `idle` = cisza > 7 dni.
 * Front go nie wylicza — tylko pokazuje (patrz `rottingTip`).
 */
export type LeadRotReason = "no_activity" | "idle";

/** Skrót wydarzenia kalendarza pokazywany na karcie i liście szans. */
export interface LeadActivityBrief {
  id: number;
  type: CalendarEventType;
  title: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  status: CalendarEventStatus;
}

/** Szansa sprzedaży — odpowiedź `LeadJson` z `src/routes/leads.ts`. */
export interface Lead {
  id: number;
  title: string;
  stage: LeadStage;
  source: LeadSource | null;
  contractorId: number | null;
  /** Prospekt: klient jeszcze bez kartoteki (kontrahent powstaje przy wygranej — `POST /leads/:id/win`). */
  prospectName: string | null;
  prospectNip: string | null;
  prospectPhone: string | null;
  prospectEmail: string | null;
  /** Rodzaj obiektu — wartości z `OBJECT_KINDS` (`@/lib/orderIntakeSteps`). */
  objectKind: string | null;
  address: string | null;
  city: string | null;
  mapsUrl: string | null;
  lat: number | null;
  lng: number | null;
  services: LeadService[];
  // --- Faza 2 (docs/PIPELINE-FAZA-2-KONTRAKT.md, API S2) ---
  /** Rodzaj szansy; domyślnie `nowy_obiekt`. */
  kind: LeadKind;
  /** Planowana nazwa obiektu (kolumna `object_name`; `objectName` = obiekt z kartoteki). */
  plannedObjectName: string | null;
  installationType: InstallationType | null;
  invoiceEmail: string | null;
  /** Kontakt na obiekcie — kontakt tej szansy albo jej kontrahenta. */
  siteContactId: number | null;
  siteContactName: string | null;
  /** YYYY-MM-DD */
  serviceStartDate: string | null;
  contractMonths: number | null;
  cameraCount: number | null;
  /** Adres siedziby prospekta (z wykazu VAT albo ręcznie). */
  prospectAddress: string | null;
  prospectPostalCode: string | null;
  prospectCity: string | null;
  /** MRR netto — abonament miesięczny, główna metryka lejka. */
  estimatedMonthly: number | null;
  /** Jednorazowe wdrożenie (montaż, sprzęt). */
  estimatedSetup: number | null;
  /** Dawne „Szansa (%)” — kolumna została w bazie, UI jej nie pokazuje ani nie wysyła. */
  probability: number | null;
  /** YYYY-MM-DD */
  expectedCloseDate: string | null;
  salespersonId: number | null;
  /** QA W4 (B5): szansa bez handlowca (widzi ją kierownik) — „bez opiekuna”. */
  noOwner?: boolean;
  objectId: number | null;
  orderId: number | null;
  wonAt: string | null;
  lostAt: string | null;
  lostReason: LeadLostReason | null;
  lostNote: string | null;
  /** Denormalizacja: ostatni kontakt (aktywność, notatka, zmiana etapu). */
  lastActivityAt: string | null;
  notes: string | null;
  createdBy: number | null;
  createdByLabel: string | null;
  updatedBy: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  // --- pola doklejane przez backend ---
  contractorName: string | null;
  /** Nazwa klienta do pokazania: kontrahent albo prospekt. */
  clientLabel: string;
  salespersonName: string | null;
  objectName: string | null;
  orderNumber: string | null;
  offersCount: number;
  contactsCount: number;
  /** Najbliższa zaplanowana aktywność (null = szansa bez następnego kroku). */
  nextActivity: LeadActivityBrief | null;
  /** Ile aktywności jest po terminie. */
  overdueCount: number;
  rotting: boolean;
  rotReason: LeadRotReason | null;
  /**
   * Gotowość do etapów (R2) — liczy BACKEND; front tylko pokazuje (panel
   * „Co dalej”, kłódki kanbanu). `?` — starszy backend pola nie odsyła.
   */
  readiness?: LeadReadiness | null;
}

// --- Gotowość i bramki (Faza 2, API R2: docs/PIPELINE-FAZA-2-KONTRAKT.md) ---

/** Gdzie uzupełnia się brak: pole szansy, obiekt z kartoteki, kontakt, oferta, arkusz wygranej. */
export type ReadinessWhere = "szansa" | "obiekt" | "kontakt" | "oferta" | "wygrana";

export interface ReadinessItem {
  /** Stały klucz braku (`client`, `contact`, `objectPin`, `invoiceEmail`…). */
  key: string;
  /** Po polsku, gotowe do wyświetlenia. */
  label: string;
  /** Etap, który tego wymaga. */
  stage: LeadStage;
  where: ReadinessWhere;
  /** Pole do edycji w miejscu (szansa → klucz `LeadInput`, obiekt → pole `PATCH /leads/:id/object`, kontakt → pole kontaktu). */
  field: string | null;
  /** where=kontakt: który kontakt uzupełnić; null = dodać nowy. */
  contactId?: number | null;
  objectId?: number | null;
  action?: { kind: "contactFromContractor" | "addContact" | "createOffer" | "pickObject"; label: string } | null;
  hint?: string | null;
}

export interface LeadReadiness {
  stage: LeadStage;
  /** Następny etap lejka dla rodzaju szansy (odnowienie pomija wizję); negocjacje → „wygrany”. */
  nextStage: LeadStage | null;
  /** Braki do `nextStage` (kumulatywnie). */
  missing: ReadinessItem[];
  done: number;
  total: number;
  /** Najdalszy otwarty etap spełniony bez dopisywania. */
  maxStage: LeadStage | null;
  /** Liczba braków per etap docelowy (0 = wolno) — kłódki. */
  blocked: Partial<Record<LeadStage, number>>;
  /** Podpowiedzi nieblokujące. */
  hints: ReadinessItem[];
}

/** Stan usług obiektu (kartoteka „było” albo stan docelowy „będzie”). */
export interface ServiceState {
  services: ServiceKey[];
  cameraCount: number | null;
  monthlyZdw: number | null;
  monthlyOfi: number | null;
  monthlyGi: number | null;
  monthlyRental: number | null;
  expectedEndDate: string | null;
}

export type ServiceChangeOp =
  | { op: "add"; service: ServiceKey; cameraCount?: number | null }
  | { op: "cameras"; delta: number };

/** Różnica „było → będzie” (wygrana na istniejącym obiekcie, zlecenie `kind=zmiana`). */
export interface ServiceChanges {
  effectiveDate: string;
  /** [zm. R3] Obiekt, którego dotyczy różnica. */
  objectId?: number | null;
  before: ServiceState;
  after: ServiceState;
  ops: ServiceChangeOp[];
  changeKind: "dosprzedaz" | "rozbudowa" | "zmiana_warunkow" | "brak";
  labels: string[];
  empty: boolean;
  /**
   * Ekipa L2 (ADV-L, migawka zlecenia z historią wprowadzeń) — pola opcjonalne, tylko w `order.serviceChanges`.
   * `before`/`after`/`labels` to wtedy pierwotne „było” (wygrana, KPI) → bieżące warunki.
   * `applied` — ostatnie wprowadzenie do kartoteki; `correction` — różnica „ostatnio wprowadzone → bieżące”
   * (to wejdzie do kartoteki, gdy `appliedAt == null`); `manualEnd` — ręczny koniec umowy z arkusza wygranej.
   */
  applied?: { target: ServiceState; state: ServiceState; effectiveDate: string; at: string; by: number | null } | null;
  correction?: ServiceChanges | null;
  manualEnd?: { date: string | null; months: number | null; start: string | null } | null;
}

/** `PATCH /leads/:id/object` — tylko PUSTE pola obiektu z kartoteki (zajęte = 409). */
export interface LeadObjectPatch {
  objectKind?: string | null;
  address?: string | null;
  city?: string | null;
  mapsUrl?: string | null;
  lat?: number | null;
  lng?: number | null;
}

/** Karta szansy: `GET /leads/:id`. */
export interface LeadDetail extends Lead {
  contacts: Contact[];
  offers: OfferListRow[];
  orders: Order[];
  activities: {
    overdue: LeadActivityBrief[];
    upcoming: LeadActivityBrief[];
    done: LeadActivityBrief[];
  };
  /** Oś czasu: `activity_log` szansy + jej wydarzeń kalendarza (desc, limit 500). */
  history: ActivityEntry[];
  /** Skrót obiektu z kartoteki (Faza 1) — karta nie potrzebuje klucza `objects`. */
  object?: LeadObjectSummary | null;
  /** Paczka D: oferty przepisane z V-Tools (osobno od `offers` z CRM). */
  externalOffers?: LeadExternalOffer[];
  /** Paczka D: czy wolno DODAĆ nową ofertę z V-Tools (wyłącznik w Administracja → Firma). */
  externalOffersEnabled?: boolean;
  /** Pliki sekcji „Ustalenia” (migracja 0130). BRAK POLA = starszy backend (pusta lista). */
  notesAttachments?: LeadAttachment[];
  /**
   * Paczka D: wybrana oferta szansy (wspólna reguła dla CRM i V-Tools) — z niej pochodzą kwoty szansy.
   * `label` = numer oferty CRM albo „V-Tools nr …”. `null` = szansa bez oferty (kwoty to szacunek).
   */
  chosenOffer?: LeadChosenOffer | null;
}

/** Paczka D: status oferty V-Tools — wysłana / wybrana / odrzucona (podzbiór statusów ofert CRM). */
export type LeadExternalOfferStatus = "sent" | "accepted" | "rejected";

/** Paczka D: oferta zrobiona w V-Tools (system legacy), przepisana ręcznie na szansę. */
export interface LeadExternalOffer {
  id: number;
  leadId: number;
  /** Numer w V-Tools. */
  number: string;
  /** „V-Tools nr …”. */
  label: string;
  /** RRRR-MM-DD. */
  offerDate: string;
  monthlyNet: number | null;
  setupNet: number | null;
  contractMonths: number | null;
  cameraCount: number | null;
  description: string | null;
  status: LeadExternalOfferStatus;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedBy: number | null;
  updatedByName: string | null;
  updatedAt: string;
  /** PDF oferty / zrzuty (migracja 0130). BRAK POLA = starszy backend (pusta lista). */
  attachments?: LeadAttachment[];
}

/**
 * Plik na karcie szansy (migracja 0130): `externalOfferId` = oferta z V-Tools, `null` = „Ustalenia”.
 * Plik: `/api/leads/:leadId/attachments/:id` (`?download=1` = pobranie).
 */
export interface LeadAttachment {
  id: number;
  leadId: number;
  externalOfferId: number | null;
  fileName: string;
  mime: string;
  size: number;
  kind: "image" | "file";
  width: number | null;
  height: number | null;
  url: string;
  downloadUrl: string;
  meta?: AttachmentMeta | null;
  createdBy: number | null;
  createdAt: string;
}

/** Pliki na karcie szansy — oferty V-Tools i „Ustalenia” (src/routes/lead-attachments.ts). */
export const leadAttachmentsApi = {
  /** Wgrywa pliki do „Ustaleń” (bez `offerId`) albo do oferty V-Tools; zwraca pełną listę tego miejsca. */
  async upload(leadId: number, files: File[], opts?: { offerId?: number | null; photoMeta?: (PhotoMetaInput | null)[] }) {
    const fd = new FormData();
    if (opts?.offerId != null) fd.append("offerId", String(opts.offerId));
    for (const f of files) fd.append("files", f, f.name);
    if (opts?.photoMeta?.some((m) => m != null)) fd.append("photoMeta", JSON.stringify(opts.photoMeta));
    return requestMultipart<ApiResponse<LeadAttachment[]>>(`/leads/${leadId}/attachments`, fd);
  },
  /** Usuwa plik; zwraca pozostałe pliki tego miejsca. */
  async remove(leadId: number, attachmentId: number) {
    return request<ApiResponse<LeadAttachment[]>>(`/leads/${leadId}/attachments/${attachmentId}`, { method: "DELETE" });
  },
};

export interface LeadChosenOffer {
  source: "crm" | "vtools";
  /** Id oferty CRM albo oferty V-Tools (osobne przestrzenie id). */
  id: number;
  label: string;
  status: string;
}

/** Zapis oferty V-Tools. Kwoty jako liczby (front parsuje „1 234,50”); puste = null. */
export interface LeadExternalOfferInput {
  number: string;
  offerDate: string;
  monthlyNet: number;
  setupNet?: number | null;
  contractMonths?: number | null;
  cameraCount?: number | null;
  description?: string | null;
}

export interface LeadExternalOffersPayload {
  item: LeadExternalOffer | null;
  items: LeadExternalOffer[];
  enabled: boolean;
  chosenOffer: LeadChosenOffer | null;
}

/** Paczka D: CRUD ofert z V-Tools przy szansie (`/leads/:id/external-offers`). */
export const leadExternalOffersApi = {
  async list(leadId: number) {
    return request<ApiResponse<LeadExternalOffersPayload>>(`/leads/${leadId}/external-offers`);
  },
  async create(leadId: number, data: LeadExternalOfferInput) {
    return request<ApiResponse<LeadExternalOffersPayload>>(`/leads/${leadId}/external-offers`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  /** Także zmiana statusu wysłana ↔ odrzucona (`status`). Wybór — `choose`. */
  async update(leadId: number, offerId: number, data: Partial<LeadExternalOfferInput> & { status?: "sent" | "rejected" }) {
    return request<ApiResponse<LeadExternalOffersPayload>>(`/leads/${leadId}/external-offers/${offerId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },
  async choose(leadId: number, offerId: number) {
    return request<ApiResponse<LeadExternalOffersPayload>>(`/leads/${leadId}/external-offers/${offerId}/choose`, {
      method: "POST",
    });
  },
  async remove(leadId: number, offerId: number) {
    return request<ApiResponse<LeadExternalOffersPayload>>(`/leads/${leadId}/external-offers/${offerId}`, {
      method: "DELETE",
    });
  },
};

/** `GET /leads/:id` → `object`: obiekt z kartoteki, na który idzie szansa. */
export interface LeadObjectSummary {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
  mapsUrl: string | null;
  lat: number | null;
  lng: number | null;
  status: string;
  services: ServiceKey[];
  cameraCount: number | null;
  /** Faza 2: rodzaj obiektu z kartoteki. */
  objectKind?: string | null;
  monthlyZdw: number | null;
  monthlyOfi: number | null;
  /** Abonament GI — wliczony w `monthlyTotal`. */
  monthlyGi?: number | null;
  monthlyRental: number | null;
  monthlyTotal: number | null;
  salespersonName: string | null;
}

/** `GET /leads/object-options` — obiekty klienta do wskazania w szansie (bez kwot). */
export interface LeadObjectOption {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
  status: string;
  services: ServiceKey[];
  cameraCount: number | null;
  salespersonName: string | null;
  openLeads: { id: number | null; title: string | null; stage: LeadStage; salespersonName: string | null; mine: boolean }[];
  /** Pinezka obiektu — prośba F1 do B1 (uwagi w raporcie); front kopiuje ją do szansy, gdy jest. */
  mapsUrl?: string | null;
  /** Rodzaj obiektu z kartoteki — prośba F4 do backendu (QA D7); front podpowiada go w nowej szansie. */
  objectKind?: string | null;
  /** B5: współrzędne obiektu i id opiekuna (obiektu, a bez niego klienta). */
  lat?: number | null;
  lng?: number | null;
  salespersonId?: number | null;
}

/** `GET /leads/:id/offer-defaults` — to, co `POST /offers {leadId}` sam wpisze. */
export interface LeadOfferDefaults {
  leadId: number;
  leadTitle: string;
  contractorId: number | null;
  clientName: string;
  clientNip: string;
  objectId: number | null;
  site: string;
  address: string;
  /** B5 (QA D8): zakres oferty, który `POST /offers {leadId}` przyjmie bez `kind`. */
  kind?: "rozbudowa" | "montaz";
  salespersonId: number | null;
  salespersonName: string | null;
}

/** Skąd przyszła wartość arkusza wygranej (priorytet: oferta > obiekt > szansa > kontrahent). */
/** Faza 3: `project` — liczba kamer z projektu CCTV szansy (gdy brak oferty). */
export type WinSource = "offer" | "project" | "object" | "lead" | "contractor" | "default";

export interface LeadWinOfferOption {
  id: number;
  number: string;
  /** Efektywny, z „expired”. */
  status: OfferStatus;
  date: string;
  /** Abonament po rabacie. */
  monthlyNet: number;
  leaseMonthlyNet: number;
  leaseMode: OfferLeaseMode;
  leaseMonths: number | null;
  /** Jednorazowo po rabacie (`oneTimePayable`). */
  oneTimeNet: number;
  contractMonths: number | null;
  selectable: boolean;
  /** Czemu nie da się wybrać (np. „odrzucona”, „zastąpiona wersją …”). */
  reason: string | null;
  /** R1: nowsza wysłana/zaakceptowana wersja z rodziny — ta jest zastąpiona i nie do wygrania. */
  supersededBy?: { id: number; number: string } | null;
  /** Paczka D: `vtools` = oferta przepisana z V-Tools — wtedy `id` jest UJEMNE (`-externalOfferId`), a `number` = „V-Tools nr …”. */
  source?: "crm" | "vtools";
  externalOfferId?: number | null;
}

export type WinObjectService = ServiceKey;

/** Pola arkusza wygranej — te same nazwy co `POST /orders`. */
export interface LeadWinValues {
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
  contractLengthMonths: number | null;
  rentalAmount: number | null;
  rentalLengthMonths: number | null;
  /** Migracja 0128 (D2): wdrożenie jednorazowo netto z wybranej oferty → pole zlecenia (nie linia w uwagach). */
  setupAmount?: number | null;
  /** Źródło kwoty wdrożenia („wg oferty VT/…”) — liczy serwer. */
  setupNote?: string;
  /** [zm. R3] Część `monthlyAmount` na osobnej linii GI / OFI (null = brak linii). */
  monthlyGi?: number | null;
  monthlyOfi?: number | null;
  invoiceIssuer: string;
  serviceStartDate: string;
  installationStartDate: string;
  notes: string;
  /** Tylko przy nowym obiekcie. */
  objectInstallationType: "new" | "takeover";
  objectServices: { service: WinObjectService; startDate: string; startEstimated?: boolean; cameraCount?: number | null }[];
  // dane NOWEGO kontrahenta (gdy klient to prospekt)
  contractorAddress: string;
  contractorCity: string;
  contractorPostalCode: string;
  contractorPhone: string;
  contractorEmail: string;
  /** A4 (ankieta zlecenia): pola formularza `/orders/formularz` wysyłanego przez wspólną ścieżkę wygranej. */
  megaphoneCount?: number | null;
  vtoolsOfferNumber?: string;
  internetIncluded?: boolean;
}

export interface LeadWinPrefill {
  leadId: number;
  leadTitle: string;
  leadStage: LeadStage;
  /** != null → szansa ma już zlecenie, `win` zwróci 409. */
  leadOrderId: number | null;
  leadOrderNumber: string | null;
  /** Szansa „wygrany”, ale bez zlecenia → akcja „Dokończ zlecenie”. */
  resume: boolean;
  contractor: { mode: "existing" | "new"; id: number | null; name: string; nip: string };
  object: { mode: "existing" | "new"; id: number | null; name: string | null };
  offers: LeadWinOfferOption[];
  /** `?offerId=` albo najnowsza wysłana, potem najnowszy szkic; null = brak ofert. */
  selectedOfferId: number | null;
  values: LeadWinValues;
  sources: Partial<Record<keyof LeadWinValues, WinSource>>;
  required: (keyof LeadWinValues)[];
  missing: (keyof LeadWinValues)[];
  // --- Faza 2 (R2) ---
  /** `renewal` = odnowienie: wygrana BEZ zlecenia (zmiana warunków na obiekcie). */
  mode?: "order" | "renewal";
  /** „Było → będzie” przy istniejącym obiekcie; null przy nowym. */
  changes?: ServiceChanges | null;
  /** Braki z bramki wygranej (łącznie z wcześniejszymi etapami). */
  missingItems?: ReadinessItem[];
  // --- [zm. R3] ---
  /** Odnowienie na obiekcie spoza portfela — zapis zablokowany, pokazać `message`. */
  writeBlock?: { code: "OBJECT_OWNER_ONLY" | "RENEWAL_NEEDS_OFFICE"; message: string } | null;
  /** Czy wolno ręcznie poprawiać kolumnę „po zmianie” (admin / `objects: edit`). */
  canEditChanges?: boolean;
  /** Najwcześniejsza data zmiany na istniejącym obiekcie dla tego konta; null = bez ograniczenia. */
  earliestChangeDate?: string | null;
  /**
   * [zm. R4, W3-3] Warunki na istniejącym obiekcie (kamery, abonament i linie GI/OFI, dzierżawa,
   * długość umowy) tylko z prefillu — przy odnowieniu albo wybranej ofercie, konto bez
   * admin / `objects: edit`. Inne wartości → 403 `CHANGES_NEED_OBJECTS_EDIT`;
   * odnowienie bez oferty → 403 `RENEWAL_NEEDS_OFFER`.
   */
  termsLocked?: boolean;
  /**
   * S2-1 (test S2): bramka abonamentu może zażądać kwoty (nowy obiekt + usługa abonamentowa w szansie/arkuszu) —
   * arkusz pokazuje wtedy „bez abonamentu” zawsze, niezależnie od kwoty w prefillu. Starszy backend: brak pola.
   */
  subscriptionGate?: boolean;
}

export type LeadWinInput = Partial<LeadWinValues> & {
  /** Poprawki stanu DOCELOWEGO z tabelki „było → będzie” (przyrost liczy serwer). */
  changes?: Partial<ServiceState>;
  // Paczka D: `offerId` ujemne = oferta V-Tools (`-externalOfferId`, jak w `LeadWinPrefill.offers`).
} & ({ offerId: number; noOffer?: never } | { noOffer: true; offerId?: never });

export interface LeadWinResult {
  lead: Lead;
  /** null w trybie odnowienia (bez zlecenia). */
  orderId: number | null;
  orderNumber: string | null;
  mode?: "order" | "renewal";
  changes?: ServiceChanges | null;
  contractorId: number;
  objectId: number;
  createdContractor: boolean;
  /** G5 (bughunt 2026-11): kontrahent był zarchiwizowany — wygrana przywróciła go (`active=true`). */
  reactivatedContractor?: boolean;
  createdObject: boolean;
  acceptedOfferId: number | null;
  closedOfferIds: number[];
  warehouseDocId: number | null;
  /** S-1 (Ekipa S): ostrzeżenia z zakładania zlecenia (np. GI obok innych usług bez kwoty „w tym GI”). */
  warnings?: string[];
}

/** `GET /leads/by-object/:id` i `/leads/by-contractor/:id` — historia sprzedaży. */
export interface SalesHistory {
  leads: {
    id: number;
    title: string;
    stage: LeadStage;
    salespersonName: string | null;
    estimatedMonthly: number | null;
    wonAt: string | null;
    lostAt: string | null;
    orderId: number | null;
    createdAt: string;
  }[];
  offers: {
    id: number;
    number: string;
    status: OfferStatus;
    date: string;
    leadId: number | null;
    monthlyNet: number;
    oneTimeNet: number;
    salespersonName: string | null;
  }[];
  orders: {
    id: number;
    orderNumber: string;
    status: string;
    createdAt: string;
    leadId: number | null;
    monthlyAmount: number | null;
    objectName: string;
  }[];
}

/** Klucze sortowania listy szans — te same, co `SORT_COLUMNS` w `src/routes/leads.ts`. */
export type LeadSortKey =
  | "title"
  | "stage"
  | "estimatedMonthly"
  | "expectedCloseDate"
  | "lastActivityAt"
  | "nextActivityAt"
  | "createdAt";

export interface LeadsQuery {
  q?: string;
  stage?: LeadStage[];
  /** Lista id, "me" = handlowiec zalogowanego konta, "none" = bez opiekuna. */
  salespersonId?: number[] | "me" | "none";
  source?: LeadSource;
  service?: LeadService;
  /** Rodzaj szansy (Faza 2) — filtr po stronie serwera ([zm. R3]). */
  kind?: LeadKind;
  contractorId?: number;
  objectId?: number;
  /** Tylko szanse „gnijące" (brak następnej aktywności albo cisza > 7 dni). */
  rotting?: boolean;
  /** Domyślnie lista pokazuje tylko otwarte etapy. */
  includeClosed?: boolean;
  includeDeleted?: boolean;
  /** Widełki przewidywanego zamknięcia (YYYY-MM-DD). */
  closeFrom?: string;
  closeTo?: string;
  sort?: LeadSortKey;
  dir?: "asc" | "desc";
  page?: number;
  /** Domyślnie 50, maks. 200. */
  pageSize?: number;
}

/** Podsumowanie nad listą — liczone przez backend na CAŁYM zbiorze po filtrach. */
export interface LeadsSummary {
  count: number;
  monthly: number;
  setup: number;
  /** MRR przemnożony przez wagę etapu (`LEAD_STAGE_WEIGHT`). */
  weightedMonthly: number;
}

export interface LeadsResponse {
  items: Lead[];
  total: number;
  page: number;
  pageSize: number;
  summary: LeadsSummary;
}

/** Kolumna kanbanu (`GET /leads/board`) — po 200 kart na kolumnę. */
export interface LeadBoardColumn {
  stage: LeadStage;
  count: number;
  monthly: number;
  setup: number;
  items: Lead[];
}

export interface LeadInput {
  title: string;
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
  /** NIP kontrahenta — dowód przy podpinaniu klienta spoza własnego portfela (nie zapisywany). */
  contractorNip?: string | null;
  // --- Faza 2 (wszystkie opcjonalne, null czyści) ---
  kind?: LeadKind;
  plannedObjectName?: string | null;
  installationType?: InstallationType | null;
  invoiceEmail?: string | null;
  siteContactId?: number | null;
  serviceStartDate?: string | null;
  /** 1–240 */
  contractMonths?: number | null;
  /** 0–10000 */
  cameraCount?: number | null;
  prospectAddress?: string | null;
  prospectPostalCode?: string | null;
  prospectCity?: string | null;
  /** Tylko `POST /leads` (R2 [zm. 1]): pierwsza osoba kontaktowa w tym samym zapisie. */
  contact?: { firstName?: string; lastName?: string; phone?: string | null; email?: string | null; role?: string | null };
}

/** `GET /leads/nip-check/:nip` — minimum o kliencie z tym NIP-em (ponad widocznością). */
export interface LeadNipCheck {
  nip: string;
  contractor: {
    id: number;
    name: string;
    city: string | null;
    active: boolean;
    /** B5 (W4): konto widzące cały dział — „jestem opiekunem”; konto zawężone — klient w portfelu. */
    mine: boolean;
    /** B5: klienta można podpiąć bez NIP-u (dawne znaczenie `mine`). */
    reachable?: boolean;
    /** Opiekun klienta (`contractors.salesperson_id`); null = klient „niczyj”. */
    salespersonId?: number | null;
    salespersonName?: string | null;
  } | null;
  /** Otwarte szanse z tym klientem; `id`/`title` tylko dla widocznych pytającemu. */
  openLeads: { id: number | null; title: string | null; stage: LeadStage; salespersonName: string | null; mine: boolean }[];
  /** Wykaz VAT (tylko z `?registry=1`); null przy braku wpisu lub awarii MF. */
  registry?: {
    name: string;
    address: string | null;
    postalCode: string | null;
    city: string | null;
    statusVat: string | null;
    /** Paczka C: tylko do odczytu (nie zapisywane). */
    regon?: string | null;
    krs?: string | null;
  } | null;
  /** Paczka C: stan zapytania do wykazu (`?registry=1`); `error` = MF niedostępne. */
  registryStatus?: "found" | "not_found" | "error" | null;
}

/**
 * `PATCH /leads/:id/stage` — to jest drag&drop kanbanu. Etap `przegrany`
 * wymaga powodu; backend ustawia i czyści `wonAt`/`lostAt` sam.
 */
export interface LeadStageInput {
  stage: LeadStage;
  lostReason?: LeadLostReason | null;
  lostNote?: string | null;
}

/** `GET /leads/stats/pipeline` — dane pulpitu i wykresu lejka. */
export interface LeadPipelineStats {
  byStage: { stage: LeadStage; count: number; monthly: number; setup: number }[];
  won: { count: number; monthly: number; setup: number };
  lost: {
    count: number;
    byReason: { reason: LeadLostReason; count: number }[];
  };
  /** Ile szans gnije i ile nie ma zaplanowanej następnej aktywności. */
  rotting: number;
  noNextActivity: number;
}

/**
 * `GET /leads/:id/order-prefill` — gotowy stan formularza zlecenia. Kierunek
 * jest jednostronny (szansa → zlecenie); formularz publiczny pól nie przyjmuje.
 */
/** R3: pozycja wyboru „Zlecenie wg oferty: …” w formularzu zlecenia (`id` ujemne = V-Tools). */
export interface LeadOrderPrefillOffer {
  id: number;
  source: "crm" | "vtools";
  label: string;
  status: string;
  date: string;
  monthlyNet: number;
  oneTimeNet: number;
  contractMonths: number | null;
}

export interface LeadOrderPrefill extends Partial<OrderIntakeFormState> {
  leadId: number;
  leadTitle: string;
  leadStage?: LeadStage;
  leadKind?: LeadKind | null;
  /** A5: wybrana oferta szansy (ta sama co w arkuszu wygranej); `id` ujemne = oferta V-Tools. */
  offer?: { id: number; source: "crm" | "vtools"; label: string; monthlyNet: number; oneTimeNet: number } | null;
  /** R3 (retest ankiety): oferty szansy możliwe do wygrania — ta sama lista co arkusz wygranej (`offers` w win-prefill). */
  offers?: LeadOrderPrefillOffer[];
  /** R3: oferta wybrana domyślnie (albo wskazana `?offerId=`); `null` = bez oferty. */
  selectedOfferId?: number | null;
  /** A4: czy wysłanie formularza zamknie szansę jako wygraną (`POST /leads/:id/win`) — a jeśli nie, dlaczego. */
  win?: { possible: boolean; reason: string | null };
  /** A10: kwoty obiektu szansy (widoczne bez klucza Obiektów, jak na karcie szansy). */
  objectAmounts?: {
    monthlyTotal: number | null;
    monthlyZdw: number | null;
    monthlyOfi: number | null;
    monthlyGi: number | null;
    monthlyRental: number | null;
    cameraCount: number | null;
  } | null;
  /** A8: dane nowego kontrahenta z szansy (adres z wykazu VAT). */
  contractorAddress?: string;
  contractorCity?: string;
  contractorPostalCode?: string;
  /**
   * Zlecenie, które ta szansa JUŻ ma. Formularz mówi o tym od razu, zamiast
   * pozwolić wypełnić siedem kroków i dostać 409 przy zapisie.
   */
  leadOrderId: number | null;
  salespersonId: number | null;
  payerContractorId: number | null;
  objectId: number | null;
  /** Współrzędne obiektu (z kartoteki), a bez nich — pinezka szansy. */
  objectLat?: number | null;
  objectLng?: number | null;
}

const leadsQuery = (p: LeadsQuery = {}): string => {
  const sp = new URLSearchParams();
  if (p.q) sp.set("q", p.q);
  if (p.stage?.length) sp.set("stage", p.stage.join(","));
  if (p.salespersonId === "me" || p.salespersonId === "none") sp.set("salespersonId", p.salespersonId);
  else if (p.salespersonId?.length) sp.set("salespersonId", p.salespersonId.join(","));
  if (p.source) sp.set("source", p.source);
  if (p.service) sp.set("service", p.service);
  if (p.kind) sp.set("kind", p.kind);
  if (p.contractorId) sp.set("contractorId", String(p.contractorId));
  if (p.objectId) sp.set("objectId", String(p.objectId));
  if (p.rotting) sp.set("rotting", "1");
  if (p.includeClosed) sp.set("includeClosed", "1");
  if (p.includeDeleted) sp.set("includeDeleted", "1");
  if (p.closeFrom) sp.set("closeFrom", p.closeFrom);
  if (p.closeTo) sp.set("closeTo", p.closeTo);
  if (p.sort) sp.set("sort", p.sort);
  if (p.dir) sp.set("dir", p.dir);
  if (p.page) sp.set("page", String(p.page));
  if (p.pageSize) sp.set("pageSize", String(p.pageSize));
  const q = sp.toString();
  return q ? `?${q}` : "";
};

/** Szansa w kształcie pickera (`GET /leads/pick`). */
export interface LeadPickItem {
  id: number;
  title: string;
  stage: LeadStage;
  clientLabel: string | null;
  contractorId: number | null;
  objectId: number | null;
  salespersonId: number | null;
  salespersonName: string | null;
}

/** Osoba kontaktowa w kształcie pickera kalendarza (`GET /calendar/pick/contacts`). */
export interface CalendarPickContact {
  id: number;
  firstName: string;
  lastName: string;
  fullName: string;
  role: string | null;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
  active: boolean;
  leadId: number | null;
  contractorId: number | null;
}

export const leadsApi = {
  /** Lista z paginacją po stronie backendu (wzorzec `Objects.tsx`). */
  async list(params: LeadsQuery = {}) {
    return request<ApiResponse<LeadsResponse>>(`/leads${leadsQuery(params)}`);
  },

  /** Kanban: kolumny etapów z podsumowaniami (200 kart na kolumnę). */
  async board(params: { salespersonId?: number[] | "me"; q?: string; service?: LeadService; kind?: LeadKind } = {}) {
    const sp = new URLSearchParams();
    if (params.salespersonId === "me") sp.set("salespersonId", "me");
    else if (params.salespersonId?.length) sp.set("salespersonId", params.salespersonId.join(","));
    if (params.q) sp.set("q", params.q);
    if (params.service) sp.set("service", params.service);
    if (params.kind) sp.set("kind", params.kind);
    const q = sp.toString();
    return request<ApiResponse<{ columns: LeadBoardColumn[] }>>(`/leads/board${q ? `?${q}` : ""}`);
  },

  async get(id: number) {
    return request<ApiResponse<LeadDetail>>(`/leads/${id}`);
  },

  /**
   * Wąska wyszukiwarka szans do pickerów (`GET /leads/pick`) — bez wartości
   * szans i ofert; otwarta też dla kalendarza handlowego, Aktywności i Kontaktów.
   * `id` = dociągnięcie jednej szansy po id.
   */
  async pick(params: { q?: string; includeClosed?: boolean; limit?: number; id?: number } = {}) {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.includeClosed) sp.set("includeClosed", "1");
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.id != null) sp.set("id", String(params.id));
    const q = sp.toString();
    return request<ApiResponse<LeadPickItem[]>>(`/leads/pick${q ? `?${q}` : ""}`);
  },

  async create(data: LeadInput) {
    return request<ApiResponse<Lead>>("/leads", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /** Kto to jest po NIP-ie: kontrahent w kartotece + otwarte szanse (duplikaty). */
  async nipCheck(nip: string, excludeLeadId?: number, opts: { registry?: boolean } = {}) {
    const p = new URLSearchParams();
    if (excludeLeadId) p.set("excludeLeadId", String(excludeLeadId));
    if (opts.registry) p.set("registry", "1");
    const q = p.toString() ? `?${p}` : "";
    return request<ApiResponse<LeadNipCheck>>(`/leads/nip-check/${nip}${q}`);
  },

  async update(id: number, data: Partial<LeadInput>) {
    return request<ApiResponse<Lead>>(`/leads/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  /** Zmiana etapu (stepper na karcie i DnD kanbanu). */
  async setStage(id: number, data: LeadStageInput) {
    return request<ApiResponse<Lead>>(`/leads/${id}/stage`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Stan formularza zlecenia wyliczony z szansy (`/orders/formularz?leadId=`). */
  async orderPrefill(id: number, offerId?: number | null) {
    // R3: `?offerId=` — warunki wskazanej oferty (ujemne = V-Tools); bez — wybór domyślny arkusza wygranej.
    const q = offerId != null ? `?offerId=${offerId}` : "";
    return request<ApiResponse<LeadOrderPrefill>>(`/leads/${id}/order-prefill${q}`);
  },

  /**
   * R4 (retest ankiety): próba wygranej — te same bramki co `win` (WIN_MISSING, 403, walidacja), bez zapisu.
   * Rzuca tym samym błędem co `win`; sukces = wygrana z tymi danymi przejdzie.
   */
  async winCheck(id: number, data: LeadWinInput) {
    return request<ApiResponse<{ dryRun: true; ok: true; mode: string; offerId: number | null }>>(`/leads/${id}/win`, {
      method: "POST",
      body: JSON.stringify({ ...data, dryRun: true }),
    });
  },

  /** Wartości nowej oferty z szansy — front pokazuje je, a `POST /offers` woła dopiero przy zapisie. */
  async offerDefaults(id: number) {
    return request<ApiResponse<LeadOfferDefaults>>(`/leads/${id}/offer-defaults`);
  },

  /** Arkusz „Wygrana — utwórz zlecenie”: wartości z oferty/obiektu/szansy + źródła i braki. */
  async winPrefill(id: number, offerId?: number | null, noOffer = false) {
    // [zm. 1] `?noOffer=1` = prefill „bez oferty” (bez wyboru domyślnej oferty).
    const q = noOffer ? "?noOffer=1" : offerId ? `?offerId=${offerId}` : "";
    return request<ApiResponse<LeadWinPrefill>>(`/leads/${id}/win-prefill${q}`);
  },

  /** Jedne drzwi do wygranej: kontrahent, obiekt, zlecenie, oferty — jedna transakcja. */
  async win(id: number, data: LeadWinInput) {
    return request<ApiResponse<LeadWinResult>>(`/leads/${id}/win`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  /**
   * „Osoba z kartoteki klienta” jako kontakt szansy i klienta — jednym kliknięciem
   * (bramka „kontakt”). 201 nowy / 200 już był.
   */
  async contactFromContractor(id: number) {
    // [zm. R3] `savedOn: "lead"` — klient spoza portfela: osoba zapisana tylko przy szansie.
    return request<ApiResponse<{ contact: Contact; lead: Lead; savedOn?: "contractor" | "lead" }>>(`/leads/${id}/contact-from-contractor`, {
      method: "POST",
    });
  },

  /** Uzupełnienie PUSTYCH pól obiektu z kartoteki z karty szansy (zajęte = 409). */
  async patchObject(id: number, data: LeadObjectPatch) {
    // [zm. R3] `savedOn: "lead"` — obiekt spoza portfela: kartoteka bez zmian, wartości na szansie.
    return request<ApiResponse<{ object: LeadObjectSummary; lead: Lead; savedOn?: "object" | "lead" }>>(`/leads/${id}/object`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  /** Obiekty klienta szansy do wskazania (cudzy klient tylko po zgodnym NIP-ie). */
  async objectOptions(params: { contractorId: number; nip?: string | null; excludeLeadId?: number | null }) {
    const sp = new URLSearchParams({ contractorId: String(params.contractorId) });
    if (params.nip) sp.set("nip", params.nip);
    if (params.excludeLeadId) sp.set("excludeLeadId", String(params.excludeLeadId));
    return request<ApiResponse<LeadObjectOption[]>>(`/leads/object-options?${sp.toString()}`);
  },

  /** Opiekun klienta/obiektu (admin albo `handlowy/wszystkie`). */
  async setOwners(data: { contractorId?: number; objectId?: number; salespersonId: number | null }) {
    return request<ApiResponse<{ contractorId?: number; objectId?: number; salespersonId: number | null }>>(
      "/leads/owners",
      { method: "PATCH", body: JSON.stringify(data) }
    );
  },

  /** Szanse, oferty i zlecenia obiektu (handlowiec: tylko swoje). */
  async byObject(objectId: number) {
    return request<ApiResponse<SalesHistory>>(`/leads/by-object/${objectId}`);
  },

  async byContractor(contractorId: number) {
    return request<ApiResponse<SalesHistory>>(`/leads/by-contractor/${contractorId}`);
  },

  /** Soft delete — szansa zostaje w koszu i da się ją przywrócić. */
  async remove(id: number) {
    return request<ApiResponse<null>>(`/leads/${id}`, { method: "DELETE" });
  },

  async restore(id: number) {
    return request<ApiResponse<Lead>>(`/leads/${id}/restore`, { method: "POST" });
  },

  async pipeline(params: { salespersonId?: number[] | "me"; from?: string; to?: string } = {}) {
    const sp = new URLSearchParams();
    if (params.salespersonId === "me") sp.set("salespersonId", "me");
    else if (params.salespersonId?.length) sp.set("salespersonId", params.salespersonId.join(","));
    if (params.from) sp.set("from", params.from);
    if (params.to) sp.set("to", params.to);
    const q = sp.toString();
    return request<ApiResponse<LeadPipelineStats>>(`/leads/stats/pipeline${q ? `?${q}` : ""}`);
  },
};

// --- Osoby kontaktowe ------------------------------------------------------

/**
 * Osoba kontaktowa. Osobny byt od `contractors.contact_person` (jeden tekst) —
 * migracja starego pola jest poza zakresem v1, oba żyją równolegle.
 */
export interface Contact {
  id: number;
  contractorId: number | null;
  leadId: number | null;
  objectId: number | null;
  firstName: string;
  lastName: string;
  role: string | null;
  phone: string | null;
  email: string | null;
  /** Główna osoba u kontrahenta — najwyżej jedna (częściowy unique w bazie). */
  isPrimary: boolean;
  notes: string | null;
  active: boolean;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  // --- doklejane przez backend ---
  contractorName?: string | null;
  leadTitle?: string | null;
  objectName?: string | null;
  /** Pełne imię i nazwisko złożone przez backend (tylko do wyświetlenia). */
  fullName?: string;
  /** Tylko `GET /contacts/:id`: wydarzenia z tą osobą. */
  events?: CalendarEvent[];
}

export interface ContactInput {
  contractorId?: number | null;
  leadId?: number | null;
  objectId?: number | null;
  firstName?: string;
  /** Backend wymaga imienia ALBO nazwiska (Faza 2) — puste nazwisko = "". */
  lastName: string;
  role?: string | null;
  phone?: string | null;
  email?: string | null;
  /** `true` zdejmuje flagę pozostałym kontaktom kontrahenta (transakcja). */
  isPrimary?: boolean;
  notes?: string | null;
  active?: boolean;
}

export type ContactSortKey = "lastName" | "role" | "contractor" | "createdAt";

export interface ContactsQuery {
  q?: string;
  contractorId?: number;
  leadId?: number;
  objectId?: number;
  /** Brak = wszystkie; `true`/`false` zawęża do (nie)aktywnych. */
  active?: boolean;
  sort?: ContactSortKey;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

export type ContactsResponse = PaginatedResponse<Contact>;

export const contactsApi = {
  async list(params: ContactsQuery = {}) {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.contractorId) sp.set("contractorId", String(params.contractorId));
    if (params.leadId) sp.set("leadId", String(params.leadId));
    if (params.objectId) sp.set("objectId", String(params.objectId));
    if (params.active !== undefined) sp.set("active", params.active ? "1" : "0");
    if (params.sort) sp.set("sort", params.sort);
    if (params.dir) sp.set("dir", params.dir);
    if (params.page) sp.set("page", String(params.page));
    if (params.pageSize) sp.set("pageSize", String(params.pageSize));
    const q = sp.toString();
    return request<ContactsResponse>(`/contacts${q ? `?${q}` : ""}`);
  },

  async get(id: number) {
    return request<ApiResponse<Contact>>(`/contacts/${id}`);
  },

  async create(data: ContactInput) {
    return request<ApiResponse<Contact>>("/contacts", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  async update(id: number, data: Partial<ContactInput>) {
    return request<ApiResponse<Contact>>(`/contacts/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },

  /**
   * Usuwa kontakt. Backend odpowiada 409, gdy wskazuje na niego
   * `calendar_events.contact_id` — wtedy UI proponuje „ustaw nieaktywny".
   */
  async remove(id: number) {
    return request<ApiResponse<null>>(`/contacts/${id}`, { method: "DELETE" });
  },
};

// ---------------------------------------------------------------------------
// Umowy → Drafty umów (/contracts?panel=drafty)
// Generator umów z szablonu Worda: rejestr draftów, prefill z CRM, numeracja
// per spółka i rok, wygenerowany DOCX + załączniki (np. skan podpisanej umowy).
// Backend: src/routes/contract-drafts.ts, prefiks /api/contracts/drafts
// (router montowany PRZED /contracts). Uprawnienia: klucz zakładki `contracts`.
// ---------------------------------------------------------------------------

export type ContractDraftStatus = "draft" | "sent" | "signed" | "rejected" | "archived";

/** Skąd wziął się dokument draftu — kolumna `contract_drafts.source`. */
export type ContractDraftSource = "template" | "external";

/**
 * Klucz szablonu draftów spoza generatora (`EXTERNAL_TEMPLATE_KEY` w
 * src/lib/contract-templates/registry.ts). W rejestrze wzorów go NIE MA, więc
 * filtr listy dokłada tę pozycję sam.
 */
export const EXTERNAL_TEMPLATE_KEY = "external-pdf";
export const EXTERNAL_TEMPLATE_LABEL = "Wgrany PDF";

/** Etykiety statusów — jedno źródło dla listy, badge'ów i selecta. */
export const CONTRACT_DRAFT_STATUS_LABELS: Record<ContractDraftStatus, string> = {
  draft: "Szkic",
  sent: "Wysłana do klienta",
  signed: "Podpisana",
  rejected: "Odrzucona",
  archived: "Archiwalna",
};

/** Załącznik draftu — kształt identyczny z załącznikami grup interwencyjnych. */
export interface ContractDraftAttachment {
  id: number;
  fileName: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  width: number | null;
  height: number | null;
  url: string;
  downloadUrl: string;
  createdAt: string;
}

/** Definicja jednego pola formularza umowy (przychodzi z rejestru szablonów). */
export interface ContractDraftFieldDef {
  key: string;
  label: string;
  /** Nazwa sekcji formularza — musi być jedną z `ContractTemplate.groups`. */
  group: string;
  type: "text" | "textarea" | "email" | "money" | "date" | "select";
  options?: { value: string; label: string }[];
  required: boolean;
  /** Np. numer umowy — nadaje go backend, front tylko pokazuje. */
  readOnly: boolean;
  hint: string | null;
  /** Co wpisać do DOCX, gdy pole zostanie puste (np. kropkowany placeholder). */
  emptyPlaceholder: string | null;
  /** Klucz pola nadrzędnego — wartość liczona (kwota → „słownie”). */
  derivedFrom: string | null;
}

/** Szablon umowy: nagłówek/stopka są przywiązane do konkretnej spółki. */
export interface ContractTemplate {
  key: string;
  label: string;
  description: string;
  companyId: number | null;
  companyName: string;
  /** Spółka obiektu zgadza się ze spółką szablonu (true, gdy pytamy bez obiektu). */
  available: boolean;
  /** Pełne zdanie po polsku, gdy `available === false`. */
  warning: string | null;
  /** Kolejność sekcji formularza. */
  groups: string[];
  fields: ContractDraftFieldDef[];
  /** Skąd wzięty wzór — oryginalny plik Worda i data wydania. */
  sourceNote: string;
  /**
   * Stały kod serii numeracji wzoru (np. `RODO`) albo null, gdy numer bierze
   * kod ze spółki (`ZDW`). Każda seria ma własny licznik.
   */
  numberCode: string | null;
  /** Nazwa otagowanego pliku w `templates/umowy/`. */
  fileName: string;
  /** Rozmiar tego pliku w bajtach (0 = pliku nie ma na dysku serwera). */
  fileSize: number;
  /** `fields.length` — bez rozwijania listy pól. */
  fieldCount: number;
  /** Ile draftów powstało z tego wzoru (cała baza, bez filtrów). */
  draftCount: number;
}

/** Draft umowy w rejestrze (lista, karta obiektu, odpowiedź po zapisie). */
export interface ContractDraft {
  id: number;
  objectId: number;
  objectName: string;
  objectAddress: string | null;
  objectCity: string | null;
  contractorId: number | null;
  contractorName: string | null;
  companyId: number;
  companyName: string;
  /**
   * `template` = dokument złożony z wzoru Worda, `external` = wgrany PDF (skan
   * podpisanej umowy, umowa od klienta). Od tego zależy podgląd, formularz
   * edycji i to, czy w ogóle jest co generować.
   */
  source: ContractDraftSource;
  templateKey: string;
  /** Nazwa wzoru albo „Wgrany PDF”. */
  templateLabel: string;
  /** Czym jest plik pod `fileUrl` — DOCX z generatora czy wgrany PDF. */
  fileKind: "docx" | "pdf";
  contractNumber: string;
  seq: number;
  year: number;
  /** YYYY-MM-DD. */
  contractDate: string;
  status: ContractDraftStatus;
  statusLabel: string;
  fields: Record<string, string>;
  notes: string | null;
  generatedFileName: string | null;
  generatedAt: string | null;
  /** `/api/contracts/drafts/:id/file` albo null, gdy pliku nie ma. */
  fileUrl: string | null;
  /** Pola zmieniły się po ostatniej generacji — plik jest nieaktualny. */
  stale: boolean;
  /**
   * Id wiersza w rejestrze umów, jeśli draft już tam trafił („Przenieś do
   * rejestru”); `null` = jeszcze nie.
   */
  registryContractId: number | null;
  attachments: ContractDraftAttachment[];
  createdBy: number | null;
  createdByLabel: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Wynik wyszukiwarki obiektów draftów — dodatkowo niesie spółkę obiektu. */
export interface ContractDraftPickObject {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
  contractorName: string | null;
  companyId: number | null;
  companyName: string | null;
}

/** Wstępne wypełnienie formularza danymi z CRM. */
export interface ContractDraftPrefill {
  template: ContractTemplate;
  fields: Record<string, string>;
  /** Skąd wzięła się wartość: „obiekt”, „kontrahent”, „spółka”, „wyliczone”… */
  sources: Record<string, string>;
  /** Czego zabrakło w kartotece — pełne zdania po polsku. */
  warnings: string[];
  /** Podgląd numeru; ostateczny nadaje POST (licznik w transakcji). */
  numberPreview: string;
  companyId: number | null;
  companyName: string | null;
  contractorId: number | null;
  contractorName: string | null;
  objectName: string;
  /** Domyślnie dziś, YYYY-MM-DD. */
  contractDate: string;
}

export interface ContractDraftCreateInput {
  objectId: number;
  templateKey: string;
  contractDate?: string;
  fields: Record<string, string>;
  notes?: string | null;
  status?: ContractDraftStatus;
}

/**
 * PUT nie przenosi draftu na inny obiekt/szablon i nie zmienia numeru —
 * z jednym wyjątkiem: numer WGRANEGO PDF-a wolno poprawić, bo bierze się
 * z papieru, a nie z licznika (pusty = nadaj kolejny z serii spółki).
 */
export interface ContractDraftUpdateInput {
  fields?: Record<string, string>;
  contractDate?: string;
  status?: ContractDraftStatus;
  notes?: string | null;
  /** Tylko dla `source: "external"`. */
  contractNumber?: string;
}

/** Formularz „Dodaj PDF” — umowa, która nie wyszła z generatora. */
export interface ContractDraftExternalInput {
  objectId: number;
  file: File;
  /** Puste = numer z serii spółki (jak przy umowie ZDW). */
  contractNumber?: string;
  /** YYYY-MM-DD; puste = dziś. */
  contractDate?: string;
  status?: ContractDraftStatus;
  notes?: string | null;
}

const CD_BASE = "/contracts/drafts";

export const contractDraftsApi = {
  /** Rejestr draftów. Sortowanie zostawiamy klientowi (lista jest krótka). */
  async list(params?: {
    objectId?: number;
    companyId?: number;
    status?: ContractDraftStatus;
    templateKey?: string;
    q?: string;
    sort?: "number" | "date" | "object" | "contractor" | "status" | "created";
    dir?: "asc" | "desc";
  }) {
    return request<ApiResponse<{ items: ContractDraft[] }>>(
      `${CD_BASE}${igQuery({
        objectId: params?.objectId,
        companyId: params?.companyId,
        status: params?.status,
        templateKey: params?.templateKey,
        q: params?.q,
        sort: params?.sort,
        dir: params?.dir,
      })}`
    );
  },

  /** Wyszukiwarka obiektów modułu (limit 30) — bez uprawnień do kartoteki. */
  async pickObjects(q: string) {
    return request<ApiResponse<{ items: ContractDraftPickObject[] }>>(
      `${CD_BASE}/pick/objects${igQuery({ q })}`
    );
  },

  /** Rejestr szablonów; z `objectId` dostajemy `available`/`warning` per szablon. */
  async templates(objectId?: number) {
    return request<ApiResponse<{ items: ContractTemplate[] }>>(
      `${CD_BASE}/templates${igQuery({ objectId })}`
    );
  },

  async prefill(objectId: number, template: string) {
    return request<ApiResponse<ContractDraftPrefill>>(
      `${CD_BASE}/prefill${igQuery({ objectId, template })}`
    );
  },

  /** Drafty jednego obiektu (sekcja na karcie obiektu). */
  async listByObject(objectId: number) {
    return request<ApiResponse<{ items: ContractDraft[] }>>(`${CD_BASE}/objects/${objectId}`);
  },

  async get(id: number) {
    return request<ApiResponse<ContractDraft>>(`${CD_BASE}/${id}`);
  },

  /** POST nadaje numer i od razu generuje DOCX. */
  async create(input: ContractDraftCreateInput) {
    return request<ApiResponse<ContractDraft>>(CD_BASE, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  /**
   * „Dodaj PDF” — umowa spoza generatora. Multipart, bo plik i pola jadą razem:
   * wiersz bez dokumentu nie miałby po co powstać, a numer z licznika już by
   * poszedł.
   */
  async createExternal(input: ContractDraftExternalInput) {
    const fd = new FormData();
    fd.append("file", input.file, input.file.name);
    fd.append("objectId", String(input.objectId));
    if (input.contractNumber) fd.append("contractNumber", input.contractNumber);
    if (input.contractDate) fd.append("contractDate", input.contractDate);
    if (input.status) fd.append("status", input.status);
    if (input.notes) fd.append("notes", input.notes);
    return requestMultipart<ApiResponse<ContractDraft>>(`${CD_BASE}/external`, fd);
  },

  /** Podmiana wgranego PDF-a (tylko `source: "external"`). */
  async replaceFile(id: number, file: File) {
    const fd = new FormData();
    fd.append("file", file, file.name);
    return requestMultipart<ApiResponse<ContractDraft>>(`${CD_BASE}/${id}/file`, fd);
  },

  /** PUT nie regeneruje pliku — draft wraca ze `stale: true`. */
  async update(id: number, input: ContractDraftUpdateInput) {
    return request<ApiResponse<ContractDraft>>(`${CD_BASE}/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  /** Ponowna generacja DOCX z aktualnych pól (kasuje poprzedni plik). */
  async generate(id: number) {
    return request<ApiResponse<ContractDraft>>(`${CD_BASE}/${id}/generate`, { method: "POST" });
  },

  async remove(id: number) {
    return request<ApiResponse<{ id: number }>>(`${CD_BASE}/${id}`, { method: "DELETE" });
  },

  /**
   * „Przenieś do rejestru” — z draftu (dokumentu) robi wiersz w rejestrze umów.
   * 409, gdy draft już tam jest albo numer zajmuje inna umowa.
   */
  async promote(id: number) {
    // Sam wiersz rejestru (bez dołączonego obiektu i kontrahenta) + adresy pliku.
    return request<ApiResponse<{ contract: Contract & ContractFileUrls; draft: ContractDraft }>>(
      `${CD_BASE}/${id}/promote`,
      { method: "POST" }
    );
  },

  async addAttachments(id: number, files: File[]) {
    return requestMultipart<ApiResponse<ContractDraft>>(
      `${CD_BASE}/${id}/attachments`,
      igFormData(files)
    );
  },

  async deleteAttachment(id: number, attachmentId: number) {
    return request<ApiResponse<{ id: number; draftId: number }>>(
      `${CD_BASE}/${id}/attachments/${attachmentId}`,
      { method: "DELETE" }
    );
  },

  /**
   * Adres wygenerowanego DOCX. Pobieranie idzie zwykłym `<a href>`, a nie
   * `fetch`-em: sesja siedzi w ciasteczku, więc przeglądarka poradzi sobie sama
   * (i nie musimy trzymać blobów w pamięci).
   *
   * `inline = true` daje wariant `?inline=1` — dla podglądu w przeglądarce
   * (DocxPreview), gdzie plik ma się otworzyć, a nie ściągnąć.
   */
  fileUrl(id: number, inline = false): string {
    return `${API_BASE}${CD_BASE}/${id}/file${inline ? "?inline=1" : ""}`;
  },

  /**
   * Ten sam adres z `&preview=1` — wariant KOLOROWANY (żółte pola do
   * uzupełnienia, zielone wypełnione), liczony przez serwer w pamięci.
   *
   * Doklejamy go WYŁĄCZNIE pod `DocxPreview`. „Otwórz w nowej karcie”
   * i „Pobierz” mają dawać plik czysty — kolory są pomocą przy sprawdzaniu
   * umowy, a nie jej częścią.
   */
  previewUrl(url: string | null | undefined): string | null {
    if (!url) return null;
    return `${url}${url.includes("?") ? "&" : "?"}preview=1`;
  },

  /**
   * Adres pliku WZORU (panel „Wzory umów”). `blank` to pusty dokument
   * z kropkami w miejsce pól — dokładnie to, co wyjdzie z generatora przed
   * wypełnieniem; `tagged` to surowy plik z `{tagami}` (dla administratora).
   */
  templateFileUrl(key: string, mode: "blank" | "tagged" = "blank"): string {
    return `${API_BASE}${CD_BASE}/templates/${encodeURIComponent(key)}/file${mode === "blank" ? "" : `?mode=${mode}`}`;
  },
};

/**
 * Aliasy nazw z zamrożonego kontraktu API (backend nazywa te kształty `…Json`).
 * W kodzie frontu używamy krótszych nazw — jak przy interwencjach — ale te
 * pozwalają cytować kontrakt jeden do jednego.
 */
export type ContractDraftJson = ContractDraft;
export type ContractTemplateJson = ContractTemplate;
export type ContractDraftFieldDefJson = ContractDraftFieldDef;
export type ContractDraftPrefillJson = ContractDraftPrefill;
export type ContractDraftAttachmentJson = ContractDraftAttachment;

// ---------------------------------------------------------------------------
// Podgląd linków (unfurl) — karty pod adresami wpisanymi w notatkach
// ---------------------------------------------------------------------------

/**
 * Metadane cudzej strony. `status: "error"` znaczy „nie udało się pobrać” —
 * wypełnione są wtedy tylko `url`, `host` i zastępczy `favicon`, a front i tak
 * pokazuje klikalny link z domeną.
 */
/** Punkt mini-mapy — wypełniony wyłącznie dla linków Google Maps. */
export interface LinkPreviewMap {
  lat: number;
  lng: number;
  zoom: number;
  label: string | null;
}

export interface LinkPreview {
  url: string;
  finalUrl: string;
  host: string;
  title: string | null;
  description: string | null;
  image: string | null;
  favicon: string | null;
  siteName: string | null;
  /** Link do Map Google → karta z mini-mapą zamiast zwykłego podglądu strony. */
  map: LinkPreviewMap | null;
  status: "ok" | "error";
  error: string | null;
  fetchedAt: string;
}

/** Dystans do punktu z karty mapy (w jedną stronę). */
export interface LinkDistance {
  km: number;
  minutes: number;
  method: "route" | "straight";
  /** Tylko dla `object` — nazwa obiektu z kartoteki. */
  objectName?: string;
}

export interface LinkDistances {
  office: LinkDistance | null;
  object: LinkDistance | null;
  /** Ile pinezkę dzieli od drogi, do której liczona jest trasa (km; 0 = na drodze). */
  snapKm?: number;
}

export const linksApi = {
  /** GET /links/preview?url=… — wynik jest cache'owany po stronie serwera (7 dni). */
  async preview(url: string) {
    return request<ApiResponse<LinkPreview>>(`/links/preview?url=${encodeURIComponent(url)}`);
  },
  /** GET /links/distances — „od biura" i „od obiektu" dla pinezki wklejonej w notatce. */
  async distances(lat: number, lng: number, objectId?: number | null) {
    const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    if (objectId) params.set("objectId", String(objectId));
    return request<ApiResponse<LinkDistances>>(`/links/distances?${params.toString()}`);
  },
};

// ---------------------------------------------------------------------------
// Panel technika (/technik) — router `src/routes/technik.ts`
// ---------------------------------------------------------------------------
// Osobny, WĄSKI kontrakt: technik (także podwykonawca) widzi wyłącznie własne
// zlecenia z działu technicznego i nie dostaje kwot, billingu ani wycen.
// Dlatego `TechnikJob` jest własnym typem, a nie okrojonym `CalendarEvent` —
// gdyby dziedziczył, każde nowe pole kalendarza wyciekałoby tu samo z siebie.

/** Technik z kartoteki powiązany z zalogowanym kontem (`technicians.user_id`). */
export interface TechnikTechnician {
  id: number;
  firstName: string;
  lastName: string;
  /**
   * Wartości z bazy (`technicians.type`): `internal` = pracownik na miejscu,
   * `external` = podwykonawca. Polskie etykiety robi UI — w danych zostaje
   * enum bazy, żeby porównanie nie zależało od tłumaczenia.
   */
  type: "internal" | "external";
  /** Firma podwykonawcy; `null` dla technika wewnętrznego. */
  company: string | null;
  phone: string | null;
}

export interface TechnikMe {
  /** Zegar serwera (ISO) — do korekty znaczników „widziałem” liczonych na tablecie. */
  now?: string;
  technician: TechnikTechnician | null;
  /** `false` = konto bez wpisu w kartotece Technicy; lista jest wtedy pusta. */
  linked: boolean;
  /**
   * Prawo zapisu policzone przez BACKEND (`canEdit(user, "technik")`) — to samo,
   * którym broni się każda mutacja. Front bierze je jako źródło prawdy, żeby
   * nie pokazywać przycisków, które i tak skończą się 403.
   */
  canEdit: boolean;
  counts: {
    /** Zlecenia na dziś. */
    today: number;
    /** Rozpoczęte i jeszcze niezakończone. */
    inProgress: number;
    /** Najbliższe 14 dni OD JUTRA — dzisiejsze liczy `today`. */
    upcoming: number;
    /**
     * Ile zleceń w oknie zmieniło się od `seenToday` / `seenUpcoming` (nowe
     * przypisanie, przesunięcie…) cudzą ręką — plakietka na tab barze robi
     * się od tego żółta. 0, gdy technik jeszcze nie zaglądał.
     */
    changedToday: number;
    changedUpcoming: number;
  };
  /**
   * Współrzędne biura na mapę panelu (`GET /company/office` jest dla roli
   * `technik` zamknięte). `null` = biuro nie ma ustawionej pinezki; starszy
   * backend tego pola nie odsyła, więc front traktuje brak jak `null`.
   */
  office?: { lat: number; lng: number } | null;
}

/** Znaczniki „ostatnio widziane” zakładek (ISO) — trzymane w localStorage panelu. */
export interface TechnikSeen {
  seenToday?: string | null;
  seenUpcoming?: string | null;
}

/** Skrót protokołu przypiętego do zlecenia. */
export interface TechnikJobProtocol {
  id: number;
  number: string;
  signed: boolean;
}

/** Wiersz listy zleceń — dokładnie tyle, ile pokazuje karta na agendzie. */
export interface TechnikJob {
  id: number;
  /**
   * Typ wydarzenia kalendarza. Panel pokazuje KAŻDY typ działu technicznego
   * przypisany technikowi (serwis, montaż, demontaż, konserwacja, wizja, ale
   * też nagranie, biuro, przygotowanie czy urlop), więc front nie może zakładać
   * zamkniętej listy: nieznany typ dostaje etykietę z `typeLabel` i domyślne
   * kolory (`lib/jobs.ts`).
   */
  type: string;
  /** Etykieta typu po polsku — liczona przez backend, front jej nie tłumaczy. */
  typeLabel: string;
  title: string;
  /** Lokalny ISO bez strefy: „YYYY-MM-DDTHH:MM” (całodniowe: „YYYY-MM-DD”). */
  startAt: string;
  /** Dla całodniowych koniec jest EXCLUSIVE (konwencja FullCalendar). */
  endAt: string | null;
  allDay: boolean;
  /** Status wydarzenia: planned | confirmed | done | cancelled. */
  status: string;
  /** Znacznik „Rozpocznij” (null = jeszcze nie ruszyło). */
  startedAt: string | null;
  /** Znacznik „Zakończ”. */
  finishedAt: string | null;
  objectId: number | null;
  objectName: string | null;
  /** Adres obiektu („ulica, miasto”) albo `location` wydarzenia — jeden string. */
  address: string | null;
  /** Gotowy link do Map Google, jeśli obiekt go ma. */
  mapsUrl: string | null;
  /**
   * Pinezka obiektu dla zakładki „Mapa”. `null` = obiekt bez współrzędnych
   * albo zlecenie bez obiektu — takie zlecenia mapa pokazuje na liście
   * „bez lokalizacji”, a nie zgaduje ich położenia z adresu.
   */
  lat: number | null;
  lng: number | null;
  contactPerson: string | null;
  contactPhone: string | null;
  description: string | null;
  notesCount: number;
  /** Czasy cudzych, nie-systemowych notatek (SQLite UTC), najnowsze pierwsze — do „x nowych notatek”. */
  foreignNotesAt?: string[];
  protocol: TechnikJobProtocol | null;
  /**
   * Czy dla tego zlecenia w ogóle istnieje protokół (typ objęty realizacją
   * w ustawieniach kalendarza albo papier już jest). `false` — np. „nagranie”,
   * „biuro”, urlop — chowa całą kartę protokołu: backend odpowiedziałby 409.
   * Starszy backend pola nie odsyła (`undefined` = zachowaj się jak dotąd).
   */
  canProtocol?: boolean;
  /** Czy mają sens „Rozpocznij”/„Zakończ”/„Wznów” (`false` dla urlopu). */
  canProgress?: boolean;
  /** Imiona i nazwiska pozostałych techników z tego zlecenia. */
  coTechnicians: string[];
}

/**
 * Strona historii zleceń. `nextCursor` to nieprzejrzysty znacznik ostatniego
 * oddanego wiersza — front go nie parsuje, tylko oddaje z powrotem;
 * `null` znaczy „dalej już nic nie ma”.
 */
export interface TechnikJobsPage {
  items: TechnikJob[];
  nextCursor: string | null;
}

/**
 * Notatka zlecenia — wiersz `calendar_event_notes`. Załączniki są te same, co
 * w kalendarzu, ale ich `url` wskazuje na trasę panelu
 * (`/api/technik/attachments/:id`): rola `technik` nie ma wstępu do
 * `/api/calendar/*`.
 */
export interface TechnikJobNote {
  id: number;
  text: string;
  /** Podpis autora; `null` dla wpisów automatu. */
  userLabel: string | null;
  /** `system` = wpis automatu („Rozpoczęto o 10:12”), reszta = ręczna notatka. */
  source: string;
  createdAt: string;
  /** `true` = notatka zalogowanego (tylko przy takich panel pokazuje „Usuń”). */
  mine?: boolean;
  /** Zdjęcia i pliki przy notatce; starszy backend nie odsyła tego pola. */
  attachments?: CalendarNoteAttachment[];
}

/**
 * Szczegóły zlecenia = `JobJson` + notatki. Backend NIE zagnieżdża obiektu ani
 * kontaktu — adres, `mapsUrl` i dane kontaktowe są płaskie, złożone już po
 * stronie serwera z obiektu i kontrahenta.
 */
/** Jedna osoba z listy „do kogo zadzwonić” (kontakty z telefonem, bez duplikatów numerów). */
export interface TechnikJobContact {
  name: string;
  role: string | null;
  phone: string;
  source: "event" | "contractor" | "contact";
}

export interface TechnikJobDetails extends TechnikJob {
  notes: TechnikJobNote[];
  /** Wszystkie kontakty do zlecenia; pierwszy = ten z `contactPerson`/`contactPhone`. */
  contacts?: TechnikJobContact[];
}

/** Protokół panelu = protokół biurowy + id zlecenia, z którego się wszedł. */
export interface TechnikProtocol extends Protocol {
  jobId?: number;
}

/**
 * Błąd 409 z `POST /technik/jobs/:id/protocol`. Backend odsyła w `data.protocol`
 * istniejący protokół, gdy ten po prostu już jest — wtedy UI nie pokazuje
 * błędu, tylko go otwiera. `protocol: null` = realizacja zablokowana (optout)
 * i wtedy zostaje komunikat.
 */
export interface TechnikProtocolConflict extends Error {
  status: number;
  protocol?: TechnikJobProtocol | null;
}

/**
 * Odległość biuro → obiekt zlecenia dla pola „Kilometry” w protokole.
 * `km` to JEDNA strona, `suggestedKm` to wartość do wpisania (uwzględnia
 * firmowe ustawienie „w obie strony”). `km: null` + `reason` = nie da się
 * policzyć (brak obiektu, brak adresu, tryb ręczny, martwy geokoder).
 */
export interface TechnikJobDistance {
  km: number | null;
  roundTripKm?: number;
  suggestedKm?: number;
  roundTrip?: boolean;
  /** Czas przejazdu w JEDNĄ stronę (minuty) — z tej samej trasy co `km`. */
  minutes?: number;
  /** `true` = czas z szacunku (trasa prosta / stary wpis cache'u), nie z routera. */
  minutesEstimated?: boolean;
  method?: string;
  from?: string;
  to?: string;
  reason?: string;
}

/** Odpowiedź `GET /technik/push/config` — stan powiadomień push po stronie serwera. */
export interface TechnikPushConfig {
  /** `false` = brak kluczy VAPID w env; przełącznik w „Więcej" się nie pokazuje. */
  enabled: boolean;
  /** Klucz publiczny VAPID (Base64URL) do `pushManager.subscribe()`; `null` gdy wyłączone. */
  publicKey: string | null;
}

export const technikApi = {
  /** Kim jestem w kartotece techników + liczniki na pigułki „Dziś”. */
  async me(seen: TechnikSeen = {}): Promise<TechnikMe> {
    const params = new URLSearchParams();
    if (seen.seenToday) params.set("seenToday", seen.seenToday);
    if (seen.seenUpcoming) params.set("seenUpcoming", seen.seenUpcoming);
    const qs = params.toString();
    const r = await request<ApiResponse<TechnikMe>>(`/technik/me${qs ? `?${qs}` : ""}`);
    return (
      r.data ?? {
        technician: null,
        linked: false,
        canEdit: false,
        counts: { today: 0, inProgress: 0, upcoming: 0, changedToday: 0, changedUpcoming: 0 },
        office: null,
      }
    );
  },

  /**
   * Moje zlecenia w oknie dat. Konwencja jak w API kalendarza: `endAt > from`
   * i `startAt < to`, czyli **`to` jest WYŁĄCZNE**. Jeden dzień to
   * `from = dzień`, `to = dzień + 1` — wydarzenie całodniowe ma wtedy
   * `endAt` równe jutru i też się łapie.
   */
  async jobs(from: string, to: string): Promise<TechnikJob[]> {
    const params = new URLSearchParams({ from, to });
    const r = await request<ApiResponse<TechnikJob[]>>(`/technik/jobs?${params.toString()}`);
    return Array.isArray(r.data) ? r.data : [];
  },

  /**
   * HISTORIA — zlecenia, które technik ma już za sobą, od najnowszego.
   *
   * „Za sobą” liczy backend (termin minął ALBO status `done`/`cancelled`),
   * bo to on zna strefę czasową aplikacji; tablet potrafi mieć zegar
   * przesunięty o kwadrans. Odwołane są tu widoczne — historia mówi, co się
   * ze zleceniem stało, a odwołanie jest właśnie odpowiedzią.
   *
   * Strona po 50; `nextCursor` z odpowiedzi wraca jako `cursor` następnego
   * zapytania, `null` = koniec listy.
   */
  async history(cursor?: string | null, limit?: number): Promise<TechnikJobsPage> {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    if (limit) params.set("limit", String(limit));
    const qs = params.toString();
    const r = await request<ApiResponse<TechnikJobsPage>>(`/technik/jobs/history${qs ? `?${qs}` : ""}`);
    const data = r.data as TechnikJobsPage | undefined;
    return { items: Array.isArray(data?.items) ? data.items : [], nextCursor: data?.nextCursor ?? null };
  },

  /**
   * Słownik czynności do chipów nad polem „Wykonane czynności”. Pusta lista
   * (albo błąd) = rząd chipów się nie renderuje, protokół działa jak dotąd.
   */
  async activities(): Promise<string[]> {
    const r = await request<ApiResponse<string[]>>("/technik/activities");
    return Array.isArray(r.data) ? r.data : [];
  },

  /**
   * Pogoda dla zleceń (batch) — panel ma własną trasę, bo rola `technik` nie
   * ma dostępu do `/api/calendar`. Kształt i semantyka `retry` dokładnie jak
   * w `calendarApi.weather`: `null` spoza `retry` = pogody nie będzie,
   * `null` w `retry` = warto spytać jeszcze raz. Cudze id nie wracają wcale.
   */
  async weather(ids: number[]) {
    return request<ApiResponse<{ items: Record<string, WeatherBrief | null>; retry?: number[] }>>(
      `/technik/jobs/weather?ids=${ids.join(",")}`
    );
  },

  /** Odległość biuro → obiekt zlecenia (do podpowiedzi kilometrów w protokole). */
  async jobDistance(id: number): Promise<TechnikJobDistance> {
    const r = await request<ApiResponse<TechnikJobDistance>>(`/technik/jobs/${id}/distance`);
    return (r.data as TechnikJobDistance) ?? { km: null };
  },

  /** Szczegóły jednego zlecenia; cudze → 404. */
  async job(id: number): Promise<TechnikJobDetails> {
    const r = await request<ApiResponse<TechnikJobDetails>>(`/technik/jobs/${id}`);
    return r.data as TechnikJobDetails;
  },

  /**
   * „Rozpocznij” — idempotentne, zwraca zlecenie po zmianie. `at` to lokalna
   * chwila `RRRR-MM-DDTGG:MM` (opcja „Inna godzina”); brak = teraz.
   */
  async start(id: number, at?: string): Promise<TechnikJob> {
    const r = await request<ApiResponse<TechnikJob>>(`/technik/jobs/${id}/start`, {
      method: "POST",
      body: JSON.stringify(at ? { at } : {}),
    });
    return r.data as TechnikJob;
  },

  /** „Zakończ” — ustawia `finishedAt` i status `done`; notatka i godzina opcjonalne. */
  async finish(id: number, opts: { note?: string; at?: string } = {}): Promise<TechnikJob> {
    const r = await request<ApiResponse<TechnikJob>>(`/technik/jobs/${id}/finish`, {
      method: "POST",
      body: JSON.stringify({
        ...(opts.note ? { note: opts.note } : {}),
        ...(opts.at ? { at: opts.at } : {}),
      }),
    });
    return r.data as TechnikJob;
  },

  /**
   * „Wznów” po omyłkowym „Zakończ” — czyści `finishedAt`, wraca do statusu
   * „potwierdzone” i zostawia w dzienniku notatkę „Wznowiono o HH:MM”.
   * Wolno to zrobić do doby od zakończenia; później backend oddaje 409
   * (wznowienie starszego zlecenia zgłasza się do biura).
   */
  async reopen(id: number): Promise<TechnikJob> {
    const r = await request<ApiResponse<TechnikJob>>(`/technik/jobs/${id}/reopen`, {
      method: "POST",
    });
    return r.data as TechnikJob;
  },

  /** Dopisanie notatki do zlecenia (`{text}` → 201 z gotowym wierszem). */
  async addNote(id: number, text: string): Promise<TechnikJobNote> {
    const r = await request<ApiResponse<TechnikJobNote>>(`/technik/jobs/${id}/notes`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    return r.data as TechnikJobNote;
  },

  /**
   * Notatka ze zdjęciami — multipart (`text` + wiele pól `files`), ta sama
   * trasa co zwykła notatka. Tekst może być pusty, gdy lecą pliki: zdjęcie
   * z obiektu samo w sobie jest treścią wpisu. Serwer przyjmuje max 15 plików
   * po 5 MB (po kompresji w przeglądarce, patrz technik/lib/image.ts).
   */
  async addNoteWithFiles(
    id: number,
    payload: { text?: string; files: File[]; photoMeta?: (PhotoMetaInput | null)[] }
  ): Promise<TechnikJobNote> {
    const fd = new FormData();
    fd.append("text", payload.text ?? "");
    for (const f of payload.files) fd.append("files", f, f.name);
    // EXIF oryginału, odczytany PRZED kompresją (canvas go kasuje). Tablica
    // wyrównana indeksami z `files`; `null` = plik bez metadanych. Starszy
    // backend pole po prostu zignoruje.
    if (payload.photoMeta?.some((m) => m != null)) {
      fd.append("photoMeta", JSON.stringify(payload.photoMeta));
    }
    const r = await requestMultipart<ApiResponse<TechnikJobNote>>(`/technik/jobs/${id}/notes`, fd);
    return r.data as TechnikJobNote;
  },

  /** Usuwa załącznik notatki zlecenia; tylko autor notatki i tylko w trybie edycji. */
  async deleteAttachment(attachmentId: number): Promise<void> {
    await request<ApiResponse<{ id: number; noteId: number }>>(
      `/technik/attachments/${attachmentId}`,
      { method: "DELETE" }
    );
  },

  /**
   * Utworzenie protokołu dla zlecenia. Odpowiedź (i 201, i 409) niesie
   * `data.protocol`: przy 409 z protokołem znaczy to „już jest” i UI go
   * otwiera, przy 409 z `protocol: null` realizacja jest zablokowana i zostaje
   * komunikat z `error`.
   *
   * Nie idzie przez `request()`, bo ten gubi ciało odpowiedzi błędu, a właśnie
   * w nim siedzi protokół potrzebny do nawigacji.
   */
  async createProtocol(jobId: number): Promise<TechnikJobProtocol> {
    const res = await fetch(`${API_BASE}/technik/jobs/${jobId}/protocol`, {
      method: "POST",
      headers: { "Content-Type": "application/json", [CLIENT_ID_HEADER]: CLIENT_ID },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      throw Object.assign(new Error(apiErrorMessage(data.error || null, data.code ?? null, res.status)), {
        status: res.status,
        protocol: (data.data?.protocol ?? null) as TechnikJobProtocol | null,
      }) as TechnikProtocolConflict;
    }
    return data.data.protocol as TechnikJobProtocol;
  },

  /** Protokół w kształcie biurowym (`Protocol`), ale bez kwot i wyceny. */
  async protocol(id: number): Promise<TechnikProtocol> {
    const r = await request<ApiResponse<TechnikProtocol>>(`/technik/protocols/${id}`);
    return r.data as TechnikProtocol;
  },

  /**
   * Zapis protokołu. `expectedUpdatedAt` to optymistyczna kontrola
   * współbieżności — biuro mogło zapisać ten sam protokół z desktopa (409).
   *
   * `keepalive` jest dla zapisu w chwili ZAMYKANIA karty (`pagehide`):
   * zwykły fetch ginie razem z dokumentem, a ten dojeżdża na serwer już bez
   * strony. Body protokołu to kilka kilobajtów, więc mieści się w limicie
   * 64 kB, który przeglądarki nakładają na takie żądania.
   */
  async updateProtocol(
    id: number,
    data: ProtocolInput,
    expectedUpdatedAt: string,
    opts: { keepalive?: boolean } = {},
  ): Promise<TechnikProtocol> {
    const r = await request<ApiResponse<TechnikProtocol>>(`/technik/protocols/${id}`, {
      method: "PUT",
      body: JSON.stringify({ ...data, expectedUpdatedAt }),
      ...(opts.keepalive ? { keepalive: true } : {}),
    });
    return r.data as TechnikProtocol;
  },

  /**
   * Podpis klienta — po nim protokół jest `final` i niezmienny.
   * `expectedUpdatedAt` idzie tu tak samo jak przy PUT: podpis to też zapis,
   * a biuro mogło w międzyczasie ruszyć ten protokół z desktopa.
   */
  async signProtocol(
    id: number,
    data: { signaturePng: string; signerName: string; expectedUpdatedAt?: string },
  ): Promise<TechnikProtocol> {
    const r = await request<ApiResponse<TechnikProtocol>>(`/technik/protocols/${id}/sign`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    return r.data as TechnikProtocol;
  },

  /**
   * Czy serwer w ogóle umie wysyłać push (klucze VAPID w env) i jaki jest klucz
   * publiczny do `pushManager.subscribe()`. `enabled: false` = front chowa
   * przełącznik zamiast pokazywać opcję, która nic nie zrobi.
   */
  async pushConfig(): Promise<TechnikPushConfig> {
    const r = await request<ApiResponse<TechnikPushConfig>>("/technik/push/config");
    return r.data ?? { enabled: false, publicKey: null };
  },

  /**
   * Czy TEN endpoint jest w bazie zapisany na ZALOGOWANE konto.
   *
   * Sama subskrypcja w przeglądarce niczego nie dowodzi: na tablecie brygady
   * zostaje po poprzednim techniku i wiersz w bazie należy do niego — panel
   * pokazywałby „powiadomienia włączone”, a leciałyby one pod cudze konto.
   * Serwer odpowiada `subscribed: true` tylko dla własnego wiersza; przy
   * `false` przełącznik stoi na „wyłączone”, a włączenie robi POST, który
   * przepisuje właściciela.
   */
  async pushStatus(endpoint: string): Promise<boolean> {
    const r = await request<ApiResponse<{ subscribed: boolean }>>(
      `/technik/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`,
    );
    return r.data?.subscribed === true;
  },

  /** Zapis subskrypcji (upsert po `endpoint` — ponowne włączenie to ten sam wiersz). */
  async pushSubscribe(subscription: PushSubscriptionJSON): Promise<void> {
    await request<ApiResponse<{ id: number }>>("/technik/push/subscribe", {
      method: "POST",
      body: JSON.stringify(subscription),
    });
  },

  /** Wypisanie po adresie endpointu; cudzego nie da się skasować. */
  async pushUnsubscribe(endpoint: string): Promise<void> {
    await request<ApiResponse<{ removed: boolean }>>("/technik/push/subscribe", {
      method: "DELETE",
      body: JSON.stringify({ endpoint }),
    });
  },
};

// ============================================================================
// Udostępnianie wydarzeń linkiem (kontrakt: docs/UDOSTEPNIANIE-WYDARZEN.md)
// ============================================================================

/** Ważność nowego linku: 24 h od teraz, 7 dni po zakończeniu wydarzenia, 30 dni od teraz. */
export type EventShareExpiresIn = "24h" | "event+7d" | "30d";

/** Jeden link udostępnienia wydarzenia. Token i jego hash nigdy tu nie wracają. */
export interface EventShareRow {
  id: number;
  eventId: number;
  /** Technik z kartoteki; `null` = gość wpisany ręcznie. */
  technicianId: number | null;
  recipientName: string;
  createdByLabel: string | null;
  createdAt: string;
  /** ISO UTC. */
  expiresAt: string;
  revokedAt: string | null;
  openCount: number;
  lastOpenedAt: string | null;
  status: "active" | "expired" | "revoked";
  /**
   * Etap 2: `true` = odbiorca może rozpocząć/zakończyć zlecenie i prowadzić
   * własne notatki; `false` = tylko podgląd. Linki sprzed etapu 2 (i starszy
   * backend bez tego pola) traktujemy jak „tylko podgląd”.
   */
  canWork?: boolean;
  /**
   * Migracja 0120, niezależne od `canWork`: `true` = odbiorca widzi WSZYSTKIE
   * notatki wydarzenia (biuro, technicy, inne linki), zmienia tylko własne
   * (i tylko przy `canWork`). Brak = tylko własne.
   */
  seeAllNotes?: boolean;
}

/** PATCH uprawnień linku — co najmniej jedno pole. */
export interface EventShareFlagsPatch {
  canWork?: boolean;
  seeAllNotes?: boolean;
}

export interface EventShareCreateInput {
  technicianId?: number;
  recipientName?: string;
  expiresIn: EventShareExpiresIn;
  /** Uprawnienia linku; brak = backend przyjmuje `false` (tylko podgląd). */
  canWork?: boolean;
  /** Brak = backend przyjmuje `false` (tylko własne notatki). */
  seeAllNotes?: boolean;
}

/** Wynik utworzenia linku — `token`/`url` widać TYLKO w tej odpowiedzi. */
export interface EventShareCreated {
  share: EventShareRow;
  url: string;
  token: string;
}

/**
 * Zlecenie widziane z publicznego linku: `JobJson` panelu technika BEZ notatek
 * i bez protokołu. Pola, których backend może nie odesłać, są opcjonalne —
 * widok i tak normalizuje je do pustych wartości.
 */
/** Wynik Rozpocznij/Zakończ spod linku: zlecenie + aktualne notatki widoczne dla linku. */
export interface SharedProgressResult {
  job: SharedJob;
  notes: TechnikJobNote[] | null;
}

export type SharedJob = Omit<TechnikJob, "protocol" | "notesCount" | "foreignNotesAt" | "coTechnicians"> & {
  protocol?: null;
  notesCount?: number;
  coTechnicians?: string[];
  contacts?: TechnikJobContact[];
};

export interface SharedJobView {
  job: SharedJob;
  share: { recipientName: string; expiresAt: string };
  canProtocol: false;
  /** Rozpocznij/Zakończ: `can_work` linku ORAZ typ wydarzenia na to pozwala. */
  canProgress: boolean;
  /** Etap 2 — link „do pracy”. Starszy backend nie odsyła → tylko podgląd. */
  canWork?: boolean;
  /** Dodawanie/edycja własnych notatek (dziś = `canWork`). */
  canNotes?: boolean;
  /** Link widzi wszystkie notatki wydarzenia (niezależnie od `canWork`). */
  seeAllNotes?: boolean;
  /**
   * Notatki widoczne dla linku: wszystkie (`seeAllNotes`), tylko dodane tym linkiem
   * (`canWork`) albo `[]`. `mine` = dodana tym linkiem — tylko takie wolno zmieniać.
   */
  notes?: TechnikJobNote[];
}

/** Opcje fetch dla `/api/share/*` — link sam jest uprawnieniem: bez ciasteczek, bez Referera. */
const SHARE_FETCH: Pick<RequestInit, "credentials" | "referrerPolicy" | "cache"> = {
  credentials: "omit",
  referrerPolicy: "no-referrer",
  cache: "no-store",
};
const sharePublicPath = (token: string, rest = "") => `/share/${encodeURIComponent(token)}${rest}`;

const sharesPath = (eventId: number) => `/calendar/events/${eventId}/shares`;

export const eventSharesApi = {
  async list(eventId: number): Promise<EventShareRow[]> {
    const r = await request<ApiResponse<EventShareRow[]>>(sharesPath(eventId));
    return r.data ?? [];
  },
  async create(eventId: number, input: EventShareCreateInput): Promise<EventShareCreated> {
    const r = await request<ApiResponse<EventShareCreated>>(sharesPath(eventId), {
      method: "POST",
      body: JSON.stringify(input),
    });
    return r.data as EventShareCreated;
  },
  /**
   * Zmiana uprawnień istniejącego (aktywnego) linku bez generowania nowego —
   * `PATCH …/shares/:shareId {canWork?, seeAllNotes?}` → `ShareRow`. Nieaktywny link = 409.
   */
  async setFlags(eventId: number, shareId: number, patch: EventShareFlagsPatch): Promise<EventShareRow> {
    const r = await request<ApiResponse<EventShareRow>>(`${sharesPath(eventId)}/${shareId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    return r.data as EventShareRow;
  },
  async setCanWork(eventId: number, shareId: number, canWork: boolean): Promise<EventShareRow> {
    return eventSharesApi.setFlags(eventId, shareId, { canWork });
  },
  async revoke(eventId: number, shareId: number): Promise<void> {
    await request<ApiResponse<unknown>>(`${sharesPath(eventId)}/${shareId}`, { method: "DELETE" });
  },
  /**
   * Publiczny podgląd (`/u/:token`). Bez ciasteczek i bez Referera — link sam
   * jest uprawnieniem, a sesja ewentualnie zalogowanego biura nie ma tu nic do
   * rzeczy. Każdy nieważny token = 404 (`status` na błędzie).
   */
  async publicView(token: string): Promise<SharedJobView> {
    const r = await request<ApiResponse<SharedJobView>>(sharePublicPath(token), SHARE_FETCH);
    return r.data as SharedJobView;
  },

  // --- Etap 2: link „do pracy” (te same semantyki co /technik/jobs/:id/*) ---
  // Każdy nieważny link (także `can_work = 0`) = 404 „Link nieaktywny”.

  /** „Rozpocznij” — `at` lokalne `RRRR-MM-DDTGG:MM` (opcja „Inna godzina”); brak = teraz. */
  /** `notes` = notatki linku po zapisie (z systemową „Rozpoczęto …”); `null` = starszy backend. */
  async publicStart(token: string, at?: string): Promise<SharedProgressResult> {
    const r = await request<ApiResponse<SharedJob> & { notes?: TechnikJobNote[] }>(sharePublicPath(token, "/start"), {
      ...SHARE_FETCH,
      method: "POST",
      body: JSON.stringify(at ? { at } : {}),
    });
    return { job: r.data as SharedJob, notes: Array.isArray(r.notes) ? r.notes : null };
  },
  /** `notes` = notatki linku po zapisie (z systemową „Zakończono …”); `null` = starszy backend. */
  async publicFinish(token: string, at?: string): Promise<SharedProgressResult> {
    const r = await request<ApiResponse<SharedJob> & { notes?: TechnikJobNote[] }>(sharePublicPath(token, "/finish"), {
      ...SHARE_FETCH,
      method: "POST",
      body: JSON.stringify(at ? { at } : {}),
    });
    return { job: r.data as SharedJob, notes: Array.isArray(r.notes) ? r.notes : null };
  },
  async publicAddNote(token: string, text: string): Promise<TechnikJobNote> {
    const r = await request<ApiResponse<TechnikJobNote>>(sharePublicPath(token, "/notes"), {
      ...SHARE_FETCH,
      method: "POST",
      body: JSON.stringify({ text }),
    });
    return r.data as TechnikJobNote;
  },
  /** Multipart jak `technikApi.addNoteWithFiles` (`text`, `files`, `photoMeta`). */
  async publicAddNoteWithFiles(
    token: string,
    payload: { text?: string; files: File[]; photoMeta?: (PhotoMetaInput | null)[] }
  ): Promise<TechnikJobNote> {
    const fd = new FormData();
    fd.append("text", payload.text ?? "");
    for (const f of payload.files) fd.append("files", f, f.name);
    if (payload.photoMeta?.some((m) => m != null)) {
      fd.append("photoMeta", JSON.stringify(payload.photoMeta));
    }
    const r = await requestMultipart<ApiResponse<TechnikJobNote>>(
      sharePublicPath(token, "/notes"),
      fd,
      "POST",
      SHARE_FETCH
    );
    return r.data as TechnikJobNote;
  },
  async publicUpdateNote(token: string, noteId: number, text: string): Promise<TechnikJobNote> {
    const r = await request<ApiResponse<TechnikJobNote>>(sharePublicPath(token, `/notes/${noteId}`), {
      ...SHARE_FETCH,
      method: "PUT",
      body: JSON.stringify({ text }),
    });
    return r.data as TechnikJobNote;
  },
  async publicDeleteNote(token: string, noteId: number): Promise<void> {
    await request<ApiResponse<unknown>>(sharePublicPath(token, `/notes/${noteId}`), {
      ...SHARE_FETCH,
      method: "DELETE",
    });
  },
  async publicDeleteAttachment(token: string, attachmentId: number): Promise<void> {
    await request<ApiResponse<unknown>>(sharePublicPath(token, `/attachments/${attachmentId}`), {
      ...SHARE_FETCH,
      method: "DELETE",
    });
  },
};

// ============================================================================
// CMA → Podjazdy (raporty z podjazdów z systemu monitoringu)
// Kontrakt: docs/PODJAZDY-RAPORTY.md, backend src/routes/patrol-events.ts,
// prefiks /api/cma/podjazdy, klucz uprawnień `cma/podjazdy`.
// ============================================================================

/** Rodzaj kroku obsługi — wnioskowany przez backend z treści wiersza „Obsługa”. */
export type PatrolStepKind =
  | "start"
  | "dispatch"
  | "arrived"
  | "left"
  | "contact"
  | "ai"
  | "note"
  | "end";

/**
 * Rodzaj zdarzenia (backend v2, migracja 0115): `patrol` — podjazd z danych
 * (Załoga / „Wysłano PI”), `patrol_hint` — możliwy podjazd (wzmianka w notatce
 * operatora, NIE dane), `video_patrol` — automatyczny wideopatrol AI, `alarm` —
 * reszta (bez wyjazdu).
 */
export type PatrolEventKind = "patrol" | "patrol_hint" | "video_patrol" | "alarm";

export const PATROL_EVENT_KINDS: PatrolEventKind[] = ["patrol", "patrol_hint", "alarm", "video_patrol"];

/** Jedno zdarzenie z raportu (podjazd albo zdarzenie „bez wyjazdu”). Daty ISO `YYYY-MM-DDTHH:MM:SS`. */
export interface PatrolEventRow {
  id: number;
  eventRef: string;
  reportId: number | null;
  objectId: number | null;
  /** Nazwa obiektu Z RAPORTU (nie z kartoteki — ta siedzi w `object` szczegółów). */
  objectName: string | null;
  /** Nazwa dopasowanego obiektu z kartoteki, jeśli backend ją dołącza do wiersza. */
  linkedObjectName?: string | null;
  street: string | null;
  no: string | null;
  postal: string | null;
  city: string | null;
  groups: string | null;
  alarmText: string | null;
  classification: string | null;
  eventType: string | null;
  manual: number | boolean | null;
  serviceType: string | null;
  startedAt: string | null;
  endedAt: string | null;
  dayPart: string | null;
  hasPatrol: number | boolean;
  crew: string | null;
  departedAt: string | null;
  arrivedAt: string | null;
  leftAt: string | null;
  maxTravelMin: number | null;
  travelMin: number | null;
  delayMin: number | null;
  travelStatus: string | null;
  delayBucket: string | null;
  /** Werdykt backendu (spóźnienie z raportu albo wyliczone z dojazdu vs limit). */
  late?: boolean;
  operator: string | null;
  anomalies: string[];
  interventionId: number | null;
  createdAt?: string;
  updatedAt?: string;
  /** Rodzaj zdarzenia (v2). Brak = stary backend → wyliczamy z `hasPatrol`. */
  eventKind?: PatrolEventKind;
  /** Załoga wspomniana w notatce operatora (domysł, nie dane). */
  hintCrew?: string | null;
  /** Przyjazd wg notatki (ISO), tylko gdy `arrivedAt` puste. */
  hintArrivedAt?: string | null;
  /** Zdanie źródłowe z notatki, z którego wzięła się podpowiedź. */
  hintText?: string | null;
}

/** Inne zdarzenie na tym samym obiekcie w oknie ±90 min (burze alarmów). */
export interface PatrolRelatedEvent {
  id: number;
  eventRef: string;
  startedAt: string | null;
  endedAt: string | null;
  eventType: string | null;
  eventKind: PatrolEventKind;
  hasPatrol: boolean | number;
  stepsCount: number;
  /** Opis alarmu (Zdarzenie). */
  alarmText?: string | null;
  /** Start względem bieżącego zdarzenia w minutach (ujemna = wcześniej). */
  offsetMin?: number | null;
  crew?: string | null;
}

export interface PatrolEventStep {
  id: number;
  at: string | null;
  text: string;
  operator: string | null;
  kind: PatrolStepKind;
  seq: number;
}

export interface PatrolEventDetail extends PatrolEventRow {
  steps: PatrolEventStep[];
  report: { id: number; fileName: string; receivedAt: string | null; source?: "mail" | "upload" } | null;
  object: { id: number; name: string } | null;
  /** Inne zdarzenia na obiekcie ±90 min (najbliższe pierwsze, max 30). */
  related?: PatrolRelatedEvent[];
}

export interface PatrolStats {
  count: number;
  late: number;
  avgTravelMin: number | null;
  crews: { crew: string; count: number }[];
  /** Liczniki per rodzaj (v2) — backend wysyła `stats.byKind`, liczone BEZ filtra `kind`
   *  (chip pokazuje, ile czeka w niezaznaczonym rodzaju); `list()` przepisuje je tutaj. */
  kinds?: Partial<Record<PatrolEventKind, number>>;
}

export interface PatrolListResponse {
  items: PatrolEventRow[];
  total: number;
  stats: PatrolStats;
}

export interface PatrolImportResult {
  reportId: number;
  eventsTotal: number;
  eventsNew: number;
  eventsUpdated: number;
  patrols: number;
}

export interface PatrolReportImport {
  id: number;
  source: "mail" | "upload" | string;
  fileName: string;
  receivedAt: string | null;
  eventsTotal: number;
  eventsNew: number;
  eventsUpdated: number;
  createdAt: string;
}

/** Klucze sortowania listy podjazdów — lustro SORT_COLUMNS w src/routes/patrol-events.ts. */
export type PatrolSortKey =
  | "startedAt"
  | "objectName"
  | "crew"
  | "travelMin"
  | "delayMin"
  | "arrivedAt"
  | "city"
  | "operator";

export interface PatrolListParams {
  from?: string;
  to?: string;
  q?: string;
  objectId?: number;
  crew?: string;
  status?: "all" | "late" | "ontime";
  withoutPatrol?: boolean;
  /** Rodzaje zdarzeń (v2, `kind=a,b`); domyślnie backend daje patrol,patrol_hint. */
  kinds?: PatrolEventKind[];
  matched?: "all" | "yes" | "no";
  sort?: PatrolSortKey;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

const PATROL_BASE = "/cma/podjazdy";

/**
 * Backend zwraca `{ success, data: {...} }`; gdyby pola wyszły na wierzch
 * (`{ success, items, total }`), też je weźmiemy — kontrakt powstawał równolegle.
 */
function patrolUnwrap<T>(res: ApiResponse<T> & Partial<T>): T {
  return (res.data ?? (res as unknown as T)) as T;
}

/** Liczniki per rodzaj: przyjmujemy obiekt `{patrol: 3}` albo listę `[{kind, count}]`. */
function patrolKindCounts(raw: unknown): Partial<Record<PatrolEventKind, number>> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  if (Array.isArray(raw)) {
    const out: Partial<Record<PatrolEventKind, number>> = {};
    for (const it of raw as { kind?: string; eventKind?: string; count?: number }[]) {
      const k = (it.kind ?? it.eventKind) as PatrolEventKind | undefined;
      if (k) out[k] = Number(it.count) || 0;
    }
    return out;
  }
  return raw as Partial<Record<PatrolEventKind, number>>;
}

export const patrolsApi = {
  async list(params: PatrolListParams): Promise<PatrolListResponse> {
    const res = await request<ApiResponse<PatrolListResponse> & Partial<PatrolListResponse>>(
      `${PATROL_BASE}${igQuery({
        from: params.from,
        to: params.to,
        q: params.q,
        objectId: params.objectId,
        crew: params.crew,
        status: params.status && params.status !== "all" ? params.status : undefined,
        withoutPatrol: params.withoutPatrol ? 1 : undefined,
        kind: params.kinds?.length ? params.kinds.join(",") : undefined,
        matched: params.matched && params.matched !== "all" ? params.matched : undefined,
        sort: params.sort,
        dir: params.dir,
        page: params.page,
        pageSize: params.pageSize,
      })}`
    );
    const data = patrolUnwrap(res);
    const stats = data.stats ?? { count: 0, late: 0, avgTravelMin: null, crews: [] };
    const rawStats = stats as PatrolStats & { byKind?: unknown };
    return {
      items: data.items ?? [],
      total: data.total ?? 0,
      stats: { ...stats, kinds: patrolKindCounts(rawStats.kinds ?? rawStats.byKind) },
    };
  },

  async get(id: number): Promise<PatrolEventDetail> {
    const res = await request<ApiResponse<PatrolEventDetail> & Partial<PatrolEventDetail>>(
      `${PATROL_BASE}/${id}`
    );
    return patrolUnwrap(res);
  },

  async assignObject(id: number, objectId: number | null) {
    return request<ApiResponse<PatrolEventRow>>(`${PATROL_BASE}/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ objectId }),
    });
  },

  async importFile(file: File): Promise<PatrolImportResult> {
    const fd = new FormData();
    fd.append("file", file);
    const res = await requestMultipart<ApiResponse<PatrolImportResult> & Partial<PatrolImportResult>>(
      `${PATROL_BASE}/import`,
      fd
    );
    return patrolUnwrap(res);
  },

  async reports(): Promise<PatrolReportImport[]> {
    const res = await request<
      ApiResponse<{ items: PatrolReportImport[] } | PatrolReportImport[]> & { items?: PatrolReportImport[] }
    >(`${PATROL_BASE}/reports`);
    const data = res.data ?? res.items ?? [];
    return Array.isArray(data) ? data : (data.items ?? []);
  },

  async createIntervention(id: number) {
    return request<ApiResponse<{ interventionId: number }>>(`${PATROL_BASE}/${id}/intervention`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  },

  /** Picker obiektów modułu (własny endpoint — nie wymaga dostępu do kartoteki). */
  async pickObjects(q: string): Promise<InterventionPickObject[]> {
    const res = await request<ApiResponse<{ items: InterventionPickObject[] }>>(
      `${PATROL_BASE}/pick/objects${igQuery({ q })}`
    );
    return res.data?.items ?? [];
  },
};
