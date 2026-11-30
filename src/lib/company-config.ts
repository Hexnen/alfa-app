/**
 * Ustawienia firmy (tabela app_settings, klucze `company.*`) — adres biura, stawki domyślne,
 * narzuty składek pracodawcy (src/lib/object-personnel-cost.ts) i konfiguracja automatu
 * uzupełniającego realizacje (src/lib/realization-autofill.ts).
 *
 * Precedencja: DB → wartość domyślna (bez env, tak jak w src/lib/calendar-config.ts).
 * Wartości czytane przy KAŻDEJ operacji (bez restartu backendu), z fallbackiem na domyślne,
 * gdy wpis w bazie jest uszkodzony. Panel admina: /admin/firma (src/routes/admin-company.ts).
 */
import { getSetting } from "./settings.js";
import { ambiguousAmountError, decimalFromText } from "./money.js";

// ---------------------------------------------------------------------------
// Słowniki
// ---------------------------------------------------------------------------

/** Skąd bierzemy dystans biuro → obiekt. */
export const KM_SOURCES = ["route", "straight", "manual"] as const;
export type KmSource = (typeof KM_SOURCES)[number];

export const KM_SOURCE_LABELS: Record<KmSource, string> = {
  route: "Trasa drogowa (OSRM)",
  straight: "Linia prosta × 1,3",
  manual: "Ręcznie (bez kalkulacji)",
};

/** Pola realizacji, które automat może wyliczyć. Kolejność = kolejność w panelu i w dialogu. */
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

export const AUTOFILL_FIELD_LABELS: Record<AutofillField, string> = {
  actualHours: "Faktyczne godziny",
  amountHours: "Kwota za godziny",
  amountMaterial: "Kwota za materiały",
  actualKm: "Faktyczne km",
  amountKm: "Kwota za km",
  hourlyCost: "Koszt godzinowy",
  caretaker: "Opiekun",
};

/** Krótkie „skąd to się bierze” — do opisów w panelu admina. */
export const AUTOFILL_FIELD_HINTS: Record<AutofillField, string> = {
  actualHours: "Suma długości wydarzeń kalendarza; protokół z własnymi godzinami wygrywa.",
  amountHours: "Godziny × stawka RBH z cennika technika (fallback: stawka firmowa).",
  amountMaterial: "Pozycje protokołu wycenione po cenniku (tylko pozycje rodzaju „materiał”) + narzut.",
  actualKm: "Dystans biuro → obiekt (trasa OSRM lub linia prosta), opcjonalnie ×2.",
  amountKm: "Km × stawka za km z cennika (pozycja usługowa KM) lub stawka firmowa.",
  hourlyCost: "Wewnętrzny koszt roboczogodziny z ustawień firmy.",
  caretaker: "Brak źródła w modelu danych (obiekt/umowa nie mają pola opiekuna) — pomijane.",
};

/**
 * Pola, których automat NIE potrafi wyliczyć przy obecnym modelu danych.
 * `caretaker`: ani `objects`, ani `contracts` nie mają pola „opiekun” (jest tylko
 * `contractors.contact_person` = osoba kontaktowa klienta, co znaczy co innego).
 * Zostaje w słowniku, żeby checkbox nie zniknął, gdy pole kiedyś powstanie.
 */
export const AUTOFILL_UNAVAILABLE_FIELDS: readonly AutofillField[] = ["caretaker"];

/** Domyślnie objęte automatem: wszystko, co da się policzyć. */
export const DEFAULT_AUTOFILL_FIELDS: AutofillField[] = AUTOFILL_FIELDS.filter(
  (f) => !AUTOFILL_UNAVAILABLE_FIELDS.includes(f)
);

// ---------------------------------------------------------------------------
// Model ustawień
// ---------------------------------------------------------------------------

export interface CompanySettingsValues {
  /**
   * Nazwa firmy — prefiks etykiety działu kadrowego („ALFA GROUP:Handlowy”).
   * Pusta = etykieta to sama nazwa działu. Patrz `departmentLabel()`.
   */
  companyName: string;
  /** Ulica i numer biura (punkt startowy kalkulacji km). */
  officeAddress: string;
  officeCity: string;
  officePostcode: string;
  /** Współrzędne biura; null = wyliczane geokoderem z adresu przy każdej kalkulacji. */
  officeLat: number | null;
  officeLng: number | null;
  /**
   * Norma dnia roboczego (godz.) — długość, jaką automat PROPONUJE dla wydarzenia całodniowego,
   * które nie ma godzin. Nigdy nie zapisuje się sama: wchodzi wyłącznie jako sugestia
   * w „Uzupełnij z danych” protokołu (src/lib/protocol-prefill.ts).
   */
  workDayHours: number;
  /** Stawka netto za roboczogodzinę (zł/RBH) — fallback, gdy cennik nie ma pozycji RBH. */
  rateHour: number;
  /** Wewnętrzny koszt roboczogodziny (zł/h) → realizations.hourlyCost. */
  hourlyCost: number;
  /** Stawka za kilometr (zł/km) — fallback, gdy cennik nie ma pozycji usługowej KM. */
  rateKm: number;
  /** Czy liczyć dystans w obie strony (×2). */
  kmRoundTrip: boolean;
  /** Źródło dystansu: trasa OSRM / linia prosta ×1,3 / ręcznie (bez kalkulacji). */
  kmSource: KmSource;
  /** Narzut procentowy na materiały z protokołu (0 = bez narzutu). */
  materialMarkup: number;
  /**
   * Narzut procentowy na towary z magazynu — z niego liczy się cena sprzedaży
   * towaru, który nie ma własnej (`warehouse_items.sale_price` = NULL).
   *
   * CELOWO OSOBNY od `materialMarkup`: tamten dotyczy materiałów przepisywanych
   * z protokołu na wycenę powykonawczą po cenach CENNIKA, ten — sprzedaży towaru
   * z kartoteki magazynu po cenie ZAKUPU. Sklejenie ich zmieniłoby po cichu
   * kwoty w działającym automacie protokół → wycena.
   */
  warehouseMarkup: number;
  /**
   * Próg marży (%) — poniżej niego oferta i jej pozycje są oznaczane na czerwono.
   * 0 = bez ostrzeżeń.
   */
  minMarginPct: number;
  /**
   * Domyślny procent ROCZNY dzierżawy sprzętu. Rata = wartość sprzętu × ten
   * procent ÷ 12, więc 117% znaczy, że w rok najem zwraca nieco więcej niż
   * wartość sprzętu — tak wycenia się dzierżawę z obsługą, a nie sprzedaż
   * ratalną. Podpowiadany przy włączaniu dzierżawy; na ofercie zawsze można
   * go nadpisać.
   */
  leaseAnnualRate: number;
  /*
   * NARZUTY SKŁADEK PRACODAWCY — współczynniki, przez które moduł kosztu osobowego
   * (src/lib/object-personnel-cost.ts) mnoży wypłatę NETTO, żeby dostać szacunkowy
   * koszt pracodawcy. Wartości globalne; spółka może mieć własne
   * (`companies.employer_markup_*`, NULL = bierzemy stąd).
   *
   * DLACZEGO MNOŻNIK OD NETTO, A NIE PROCENT OD BRUTTO: aplikacja nie zna kwot brutto.
   * Księgowość podaje do kadr wyłącznie kwoty „na rękę" (`hr_payroll.main_amount`),
   * a podstawy wymiaru składek nie ma w żadnej tabeli. Liczenie 20,48% od brutto
   * wymagałoby odtworzenia całej drabinki podatkowo-składkowej z netto — z ulgami,
   * progami i kosztami uzyskania — czyli budowy drugiego systemu płacowego.
   * Zamiast tego mnożymy netto przez jeden współczynnik na formę zatrudnienia.
   * To JAWNE PRZYBLIŻENIE i tak ma być opisane w UI.
   *
   * SKĄD DOMYŚLNE LICZBY (do zweryfikowania i podważenia przez księgową):
   *   składki po stronie pracodawcy ≈ 20,48% brutto
   *     = emerytalna 9,76 + rentowa 6,50 + wypadkowa ~1,67 + FP 2,45 + FGŚP 0,10;
   *   UoP:            netto/brutto ≈ 0,73 → koszt/netto ≈ 1,2048 / 0,73 ≈ 1,65
   *   zlecenie ZUA:   bez chorobowego pracownika, netto/brutto ≈ 0,76 →   ≈ 1,59
   *   zlecenie ZZA:   pracodawca nie dopłaca nic, netto/brutto ≈ 0,82 →   ≈ 1,22
   * Wypadkowa jest indywidualna dla płatnika (branża + wielkość), stąd nadpisania
   * per spółka. Liczby są ORIENTACYJNE — realne współczynniki podstawia księgowa
   * ze swoich list płac (koszt całkowity / suma wypłat netto za miesiąc).
   */
  /** Umowa o pracę (zawsze ZUA). */
  employerMarkupUop: number;
  /** Zlecenie zgłoszone na ZUA. */
  employerMarkupZlecenieZua: number;
  /** Zlecenie zgłoszone tylko na ZZA (samo zdrowotne). */
  employerMarkupZlecenieZza: number;
  /**
   * Rozliczenia biura (`hr_office_payroll`) bez odpowiadającej umowy w `hr_contracts`.
   * W praktyce dotyczy to większości wierszy biura — arkusz biura jest prowadzony
   * niezależnie od arkusza umów i nie da się z niego odczytać formy zatrudnienia.
   * Gdy umowa ISTNIEJE, wygrywa jej forma; ten narzut jest tylko awaryjny.
   */
  employerMarkupOfficeDefault: number;
  /** Główny włącznik automatu (dotyczy też haka po podpisaniu protokołu). */
  autofillEnabled: boolean;
  /** Pola objęte automatem. */
  autofillFields: AutofillField[];
  /**
   * Czy realizacja ma się wstępnie podliczać już po oznaczeniu wydarzenia jako „wykonane”
   * (bez czekania na podpis protokołu). Podrzędne wobec `autofillEnabled`.
   */
  autofillOnEventDone: boolean;
  /**
   * Paczka D (karta szansy): czy wolno DODAWAĆ na szansie ofertę przepisaną z V-Tools (system legacy).
   * Wyłączone: nowej nie da się dodać (400 `VTOOLS_DISABLED`), istniejące zostają widoczne, edytowalne
   * i dalej liczą się w lejku. Ścieżka przejściowa — docelowo wyłączona, gdy ofertowanie w CRM ruszy w całości.
   */
  vtoolsOffersEnabled: boolean;
  /*
   * FORMULARZ ZGŁOSZEŃ NA STRONIE (`/formularz/zlecenie`, docs/FORMULARZ-PUBLICZNY-2026-11-30.md).
   * Klauzula informacyjna RODO i dane w nagłówku formularza. Bez migracji — klucze `company.public_form_*`.
   */
  /**
   * Spółka-administrator danych z formularza: id spółki z kartoteki Spółek (`companies.id` jako tekst; retest runda 2
   * — R2: stary zapis skrótem `companies.name` zamieniany na id przy odczycie, src/lib/public-form-rodo.ts).
   * Z niej bierzemy pełną nazwę, adres, NIP i KRS do klauzuli i nagłówka. Pusta = pierwsza aktywna spółka z NIP-em.
   */
  publicFormControllerCompany: string;
  /** Telefon biura pokazywany w formularzu („zadzwoń”) i w klauzuli. Pusty = bez numeru. */
  publicFormPhone: string;
  /** E-mail w sprawach danych osobowych (klauzula RODO). Pusty = punkt bez adresu e-mail. */
  publicFormPrivacyEmail: string;
  /**
   * Retest P3: e-mail biura dla klientów — pokazywany, gdy formularz odmawia z limitu („napisz: …”), obok telefonu.
   * Pusty = e-mail w sprawach danych osobowych.
   */
  publicFormContactEmail: string;
  /**
   * Własna treść klauzuli informacyjnej. Pusta = treść domyślna (`DEFAULT_RODO_CLAUSE`,
   * src/lib/public-form-rodo.ts). Znaczniki {administrator}, {adres}, {nip}, {krs}, {email}, {telefon}
   * podstawiamy danymi spółki i ustawień.
   */
  publicFormRodoClause: string;
}

export type CompanySettingField = keyof CompanySettingsValues;
export type Source = "db" | "default";

export const COMPANY_DEFAULTS: CompanySettingsValues = {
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
  autofillFields: DEFAULT_AUTOFILL_FIELDS,
  autofillOnEventDone: true,
  vtoolsOffersEnabled: true,
  publicFormControllerCompany: "",
  publicFormPhone: "",
  publicFormPrivacyEmail: "",
  publicFormContactEmail: "",
  publicFormRodoClause: "",
};

export type CompanyFieldType =
  | "string"
  | "number"
  | "latitude"
  | "longitude"
  | "boolean"
  | "enum"
  | "stringArray";

export interface CompanyFieldDef<T> {
  /** Klucz w app_settings. */
  dbKey: string;
  /** Etykieta PL do summary w activity_log i do panelu admina. */
  label: string;
  type: CompanyFieldType;
  /** Walidacja wartości z API (już w typie docelowym); zwraca komunikat błędu albo null. */
  validate: (v: unknown) => string | null;
  /** Normalizacja surowej wartości z JSON-a (np. „12,5” → 12.5) przed walidacją. */
  coerce?: (v: unknown) => unknown;
  /** Tekst z DB → wartość; undefined = nieprawidłowy wpis (lecimy dalej w precedencji). */
  parse: (raw: string) => T | undefined;
  /** Wartość → tekst do DB. */
  serialize: (v: T) => string;
  /** Formatowanie do summary. */
  format: (v: T) => string;
}

// --- helpery pól -----------------------------------------------------------

const toNumber = (v: unknown): unknown => {
  if (typeof v === "string") {
    if (v.trim() === "") return null;
    // Wspólny parser (kwoty-reguła 2026-11-30): „0x10”, „1e3”, „Infinity” to już nie liczba (dawniej `Number`).
    const n = decimalFromText(v);
    return Number.isFinite(n) ? n : v;
  }
  return v;
};

function stringField(dbKey: string, label: string, maxLen = 200): CompanyFieldDef<string> {
  return {
    dbKey,
    label,
    type: "string",
    validate: (v) => {
      if (typeof v !== "string") return `${label}: oczekiwano tekstu`;
      if (v.length > maxLen) return `${label}: maks. ${maxLen} znaków`;
      return null;
    },
    coerce: (v) => (typeof v === "string" ? v.trim() : v),
    parse: (raw) => raw,
    serialize: (v) => v,
    format: (v) => v || "(brak)",
  };
}

/*
 * Retest P12: telefon i e-mail formularza na stronie trafiają do klauzuli RODO i nagłówka — walidacja jak w zleceniach
 * (src/lib/validate.ts: cyfry/spacje/+/-/nawiasy, min. 3 cyfry; e-mail z „@” i domeną). Pusty = brak (dozwolony).
 */
const PHONE_RE = /^[+\d\s().-]+$/;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
function contactField(dbKey: string, label: string, kind: "phone" | "email", maxLen: number): CompanyFieldDef<string> {
  const base = stringField(dbKey, label, maxLen);
  return {
    ...base,
    validate: (v) => {
      const err = base.validate(v);
      if (err || v === "") return err;
      const t = v as string;
      // Retest runda 2 (R12): numer wewnętrzny („wew. 5”) jak w formularzu klienta (P11) — sprawdzamy sam numer.
      const num = kind === "phone" ? t.replace(/^(.*\d)[\s,;]*(?:wew\.?|wewn\.?|w\.|ext\.?)\s*\d{1,6}\s*$/i, "$1") : t;
      if (kind === "phone" && (!PHONE_RE.test(num) || (num.match(/\d/g) ?? []).length < 3)) {
        return `${label}: wpisz numer telefonu (cyfry, spacje, +, -, nawiasy; numer wewnętrzny jako „wew. 12”)`;
      }
      if (kind === "email" && !EMAIL_RE.test(t)) return `${label}: wpisz poprawny adres e-mail (np. biuro@firma.pl)`;
      return null;
    },
  };
}

function numberField(
  dbKey: string,
  label: string,
  opts: { min: number; max: number; unit?: string; amount?: boolean }
): CompanyFieldDef<number> {
  return {
    dbKey,
    label,
    type: "number",
    validate: (v) => {
      // Stawka w zł (`amount`) przysłana jako „1.500” — R6, ten sam komunikat co reszta kwot.
      const ambiguous = opts.amount ? ambiguousAmountError(v, label) : null;
      if (ambiguous) return ambiguous;
      if (typeof v !== "number" || !Number.isFinite(v)) return `${label}: oczekiwano liczby`;
      if (v < opts.min || v > opts.max) return `${label}: dozwolony zakres ${opts.min}–${opts.max}`;
      return null;
    },
    coerce: (v) => (opts.amount && ambiguousAmountError(v, label) ? v : toNumber(v)),
    parse: (raw) => {
      const n = Number(raw.trim().replace(",", "."));
      return Number.isFinite(n) && n >= opts.min && n <= opts.max ? n : undefined;
    },
    serialize: (v) => String(v),
    format: (v) => `${v}${opts.unit ? ` ${opts.unit}` : ""}`,
  };
}

/**
 * Granice narzutu składkowego. Dolna to 1, bo mnożnik poniżej jedynki znaczyłby,
 * że pracodawcę kosztuje MNIEJ, niż wypłaca pracownikowi — składki nie bywają ujemne.
 * Górna 3 jest workiem na literówki (16,5 zamiast 1,65): nawet umowa o pracę
 * z maksymalną wypadkową nie zbliża się do trzykrotności kwoty netto.
 */
export const EMPLOYER_MARKUP_MIN = 1;
export const EMPLOYER_MARKUP_MAX = 3;

function markupField(dbKey: string, label: string): CompanyFieldDef<number> {
  const inRange = (n: number) => n >= EMPLOYER_MARKUP_MIN && n <= EMPLOYER_MARKUP_MAX;
  return {
    dbKey,
    label,
    type: "number",
    validate: (v) => {
      if (typeof v !== "number" || !Number.isFinite(v)) return `${label}: oczekiwano liczby`;
      if (v < EMPLOYER_MARKUP_MIN) {
        return `${label}: współczynnik nie może być mniejszy niż ${EMPLOYER_MARKUP_MIN} — koszt pracodawcy nigdy nie jest niższy od wypłaty netto`;
      }
      if (v > EMPLOYER_MARKUP_MAX) {
        return `${label}: współczynnik nie może przekraczać ${EMPLOYER_MARKUP_MAX} (np. 1,65 = koszt o 65% wyższy od kwoty na rękę)`;
      }
      return null;
    },
    coerce: toNumber,
    parse: (raw) => {
      const n = Number(raw.trim().replace(",", "."));
      return Number.isFinite(n) && inRange(n) ? n : undefined;
    },
    serialize: (v) => String(v),
    // „×1,65 (+65%)” — mnożnik jest tym, co siedzi w bazie, a procent tym,
    // co człowiek ma w głowie, mówiąc „składki to jakieś 20 procent".
    format: (v) => `×${v} (+${Math.round((v - 1) * 100)}%)`,
  };
}

function coordField(
  dbKey: string,
  label: string,
  type: "latitude" | "longitude",
  limit: number
): CompanyFieldDef<number | null> {
  return {
    dbKey,
    label,
    type,
    validate: (v) => {
      if (v === null) return null;
      if (typeof v !== "number" || !Number.isFinite(v)) return `${label}: oczekiwano liczby albo null`;
      if (v < -limit || v > limit) return `${label}: dozwolony zakres ${-limit}–${limit}`;
      return null;
    },
    coerce: toNumber,
    parse: (raw) => {
      const t = raw.trim();
      if (t === "" || t.toLowerCase() === "null") return null;
      const n = Number(t.replace(",", "."));
      return Number.isFinite(n) && n >= -limit && n <= limit ? n : undefined;
    },
    serialize: (v) => (v === null ? "" : String(v)),
    format: (v) => (v === null ? "(brak)" : v.toFixed(6)),
  };
}

function booleanField(dbKey: string, label: string): CompanyFieldDef<boolean> {
  return {
    dbKey,
    label,
    type: "boolean",
    validate: (v) => (typeof v === "boolean" ? null : `${label}: oczekiwano true/false`),
    parse: (raw) => {
      const v = raw.trim().toLowerCase();
      if (v === "1" || v === "true") return true;
      if (v === "0" || v === "false") return false;
      return undefined;
    },
    serialize: (v) => (v ? "1" : "0"),
    format: (v) => (v ? "tak" : "nie"),
  };
}

const kmSourceField: CompanyFieldDef<KmSource> = {
  dbKey: "company.km_source",
  label: "Źródło dystansu",
  type: "enum",
  validate: (v) =>
    typeof v === "string" && (KM_SOURCES as readonly string[]).includes(v)
      ? null
      : `Źródło dystansu: dozwolone ${KM_SOURCES.join(", ")}`,
  parse: (raw) => {
    const v = raw.trim().toLowerCase();
    return (KM_SOURCES as readonly string[]).includes(v) ? (v as KmSource) : undefined;
  },
  serialize: (v) => v,
  format: (v) => KM_SOURCE_LABELS[v],
};

function checkAutofillFields(arr: unknown): string | null {
  if (!Array.isArray(arr)) return "Pola automatu: oczekiwano tablicy";
  if (arr.length > AUTOFILL_FIELDS.length) return `Pola automatu: maks. ${AUTOFILL_FIELDS.length} elementów`;
  for (const it of arr) {
    if (typeof it !== "string" || !it.trim()) return "Pola automatu: elementy muszą być niepustym tekstem";
    if (!(AUTOFILL_FIELDS as readonly string[]).includes(it.trim())) {
      return `Pola automatu: niedozwolona wartość „${it}” (dozwolone: ${AUTOFILL_FIELDS.join(", ")})`;
    }
  }
  return null;
}

const autofillFieldsField: CompanyFieldDef<AutofillField[]> = {
  dbKey: "company.autofill_fields",
  label: "Pola automatu",
  type: "stringArray",
  validate: checkAutofillFields,
  parse: (raw) => {
    try {
      const arr = JSON.parse(raw) as unknown;
      if (checkAutofillFields(arr) !== null) return undefined;
      return [...new Set((arr as string[]).map((s) => s.trim() as AutofillField))];
    } catch {
      return undefined;
    }
  },
  serialize: (v) => JSON.stringify([...new Set(v)]),
  format: (v) => (v.length ? v.map((f) => AUTOFILL_FIELD_LABELS[f]).join(", ") : "(brak)"),
};

export const COMPANY_FIELDS: { [K in CompanySettingField]: CompanyFieldDef<CompanySettingsValues[K]> } = {
  companyName: stringField("company.name", "Nazwa firmy", 80),
  officeAddress: stringField("company.office_address", "Adres biura"),
  officeCity: stringField("company.office_city", "Miejscowość biura", 80),
  officePostcode: stringField("company.office_postcode", "Kod pocztowy biura", 12),
  officeLat: coordField("company.office_lat", "Szerokość geograficzna biura", "latitude", 90),
  officeLng: coordField("company.office_lng", "Długość geograficzna biura", "longitude", 180),
  workDayHours: numberField("company.work_day_hours", "Norma dnia roboczego", { min: 0, max: 24, unit: "godz./dzień" }),
  rateHour: numberField("company.rate_hour", "Stawka za roboczogodzinę", { min: 0, max: 100000, unit: "zł/RBH", amount: true }),
  hourlyCost: numberField("company.hourly_cost", "Koszt roboczogodziny", { min: 0, max: 100000, unit: "zł/h", amount: true }),
  rateKm: numberField("company.rate_km", "Stawka za kilometr", { min: 0, max: 1000, unit: "zł/km", amount: true }),
  kmRoundTrip: booleanField("company.km_round_trip", "Dystans w obie strony"),
  kmSource: kmSourceField,
  materialMarkup: numberField("company.material_markup", "Narzut na materiały", { min: -100, max: 1000, unit: "%" }),
  warehouseMarkup: numberField("company.warehouse_markup", "Narzut na towary z magazynu", { min: -100, max: 1000, unit: "%" }),
  minMarginPct: numberField("company.min_margin_pct", "Minimalna marża (ostrzeżenie)", { min: 0, max: 100, unit: "%" }),
  leaseAnnualRate: numberField("company.lease_annual_rate", "Dzierżawa — procent roczny", { min: 0, max: 1000, unit: "%" }),
  employerMarkupUop: markupField("company.employer_markup_uop", "Narzut składek — umowa o pracę"),
  employerMarkupZlecenieZua: markupField(
    "company.employer_markup_zlecenie_zua",
    "Narzut składek — zlecenie ZUA"
  ),
  employerMarkupZlecenieZza: markupField(
    "company.employer_markup_zlecenie_zza",
    "Narzut składek — zlecenie ZZA"
  ),
  employerMarkupOfficeDefault: markupField(
    "company.employer_markup_office_default",
    "Narzut składek — biuro (bez umowy)"
  ),
  autofillEnabled: booleanField("company.autofill_enabled", "Automat uzupełniania"),
  autofillFields: autofillFieldsField,
  autofillOnEventDone: booleanField(
    "company.autofill_on_event_done",
    "Podliczanie po oznaczeniu wydarzenia jako wykonane"
  ),
  vtoolsOffersEnabled: booleanField("company.vtools_offers_enabled", "Oferty z V-Tools na szansach"),
  publicFormControllerCompany: stringField("company.public_form_controller", "Formularz na stronie — spółka-administrator danych", 80),
  publicFormPhone: contactField("company.public_form_phone", "Formularz na stronie — telefon biura", "phone", 40),
  publicFormPrivacyEmail: contactField("company.public_form_privacy_email", "Formularz na stronie — e-mail w sprawach danych", "email", 254),
  publicFormContactEmail: contactField("company.public_form_contact_email", "Formularz na stronie — e-mail biura dla klientów", "email", 254),
  publicFormRodoClause: stringField("company.public_form_rodo_clause", "Formularz na stronie — klauzula RODO", 12000),
};

export const COMPANY_FIELD_NAMES = Object.keys(COMPANY_FIELDS) as CompanySettingField[];

/** Wartość efektywna jednego pola + źródło (DB → domyślna). */
export function resolveCompanyField<K extends CompanySettingField>(
  name: K
): { value: CompanySettingsValues[K]; source: Source } {
  const def = COMPANY_FIELDS[name] as CompanyFieldDef<CompanySettingsValues[K]>;
  const fromDb = getSetting(def.dbKey);
  if (fromDb !== null) {
    const v = def.parse(fromDb);
    if (v !== undefined) return { value: v, source: "db" };
  }
  return { value: COMPANY_DEFAULTS[name], source: "default" };
}

export interface CompanyConfig {
  values: CompanySettingsValues;
  sources: Record<CompanySettingField, Source>;
}

/** Wszystkie ustawienia firmy (tanie zapytania po PK — wołane przy każdej kalkulacji). */
export function getCompanyConfig(): CompanyConfig {
  const values = {} as CompanySettingsValues;
  const sources = {} as Record<CompanySettingField, Source>;
  for (const name of COMPANY_FIELD_NAMES) {
    const r = resolveCompanyField(name);
    (values as unknown as Record<string, unknown>)[name] = r.value;
    sources[name] = r.source;
  }
  return { values, sources };
}

/** Czy pole jest objęte automatem wg ustawień (i czy w ogóle da się je policzyć). */
export function isAutofillField(field: AutofillField, values: Pick<CompanySettingsValues, "autofillFields">): boolean {
  if (AUTOFILL_UNAVAILABLE_FIELDS.includes(field)) return false;
  return values.autofillFields.includes(field);
}

/** Pełny adres biura jednym stringiem (zapytanie do geokodera / etykieta punktu). */
export function officeAddressLine(values: Pick<CompanySettingsValues, "officeAddress" | "officeCity" | "officePostcode">): string {
  const tail = [values.officePostcode, values.officeCity].map((s) => s.trim()).filter(Boolean).join(" ");
  return [values.officeAddress.trim(), tail].filter(Boolean).join(", ");
}

/**
 * Etykieta działu kadrowego: „ALFA GROUP:Handlowy” (bez spacji wokół dwukropka).
 *
 * DLACZEGO SKŁADAMY JĄ NA SERWERZE, a nie w komponencie Kadr: `company.name` żyje
 * w `app_settings` za `requireAdmin` (src/routes/admin-company.ts), więc front Kadr
 * NIE MA JAK jej przeczytać — kadrowa nie jest adminem. Dorabianie publicznego
 * endpointu na jeden string byłoby drugą drogą do tych samych ustawień; zamiast tego
 * `GET /hr/departments` i `GET /hr/hours` zwracają etykietę gotową. Reguła istnieje
 * wtedy w jednym miejscu i ta sama etykieta wychodzi w godzinach, wydrukach
 * i eksportach — bez ryzyka, że któryś z nich zapisze dwukropek inaczej.
 */
export function departmentLabel(
  name: string,
  values: Pick<CompanySettingsValues, "companyName">,
): string {
  const company = values.companyName.trim();
  return company ? `${company}:${name}` : name;
}

/** Słowniki dla panelu admina (meta w GET /admin/company/settings). */
export function companySettingsMeta() {
  return {
    kmSources: KM_SOURCES.map((m) => ({ value: m, label: KM_SOURCE_LABELS[m] })),
    autofillFields: AUTOFILL_FIELDS.map((f) => ({
      value: f,
      label: AUTOFILL_FIELD_LABELS[f],
      hint: AUTOFILL_FIELD_HINTS[f],
      available: !AUTOFILL_UNAVAILABLE_FIELDS.includes(f),
    })),
    // Zakres suwaka/pola dla narzutów składkowych — front nie musi go zgadywać
    // ani duplikować (walidacja i tak stoi po stronie API).
    employerMarkupRange: { min: EMPLOYER_MARKUP_MIN, max: EMPLOYER_MARKUP_MAX },
    defaultAutofillFields: [...DEFAULT_AUTOFILL_FIELDS],
    unavailableAutofillFields: [...AUTOFILL_UNAVAILABLE_FIELDS],
    fieldTypes: Object.fromEntries(
      COMPANY_FIELD_NAMES.map((n) => [n, COMPANY_FIELDS[n].type])
    ) as Record<CompanySettingField, CompanyFieldType>,
    fieldLabels: Object.fromEntries(
      COMPANY_FIELD_NAMES.map((n) => [n, COMPANY_FIELDS[n].label])
    ) as Record<CompanySettingField, string>,
  };
}
