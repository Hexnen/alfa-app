import { useEffect, useMemo, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { validateNIP } from "./nip";
import { todayIsoLocal } from "./utils";
import type { ObjectServiceInput } from "./api";
import { AMOUNT_RULES, COUNT_RULES, MONTHS_RULES, SETUP_AMOUNT_RULES, numberFieldError, numberFieldValue, type DecimalRules } from "./numberField";
import { SERVICE_BY_KEY, type ServiceKey } from "./serviceRegistry";

/**
 * Shared 8-step config for BOTH order-intake forms (internal
 * `OrderIntakeForm` app-themed + external `PublicOrderForm` blue-themed).
 * Keeps field grouping + per-step validation in one place; each form renders
 * its own themed inputs per step but shares the flow / validation logic.
 */

export const INVOICE_ISSUERS = [
  "ALFA GROUP SP Z O.O.",
  "ALFA GROUP S SP Z O.O.",
] as const;

/** Rodzaje obiektów oferowane w kroku „Dane obiektu" (pole opcjonalne) — słownik z rejestru usług. */
export { OBJECT_KINDS } from "./serviceRegistry";

/** Single form state shape used by both forms (text inputs kept as strings). */
export interface OrderIntakeFormState {
  // 1. Osoba zlecająca
  requesterName: string;
  requesterPhone: string;
  requesterEmail: string;
  // 2. Kontrahent (płatnik)
  payerName: string;
  payerNip: string;
  payerInvoiceEmail: string;
  invoiceIssuer: string;
  // 3. Pytania (gating booleans)
  isCameraInstallation: boolean;
  internetIncluded: boolean;
  interventionGroup: boolean;
  // 4. Dane obiektu
  objectName: string;
  objectKind: string;
  objectAddress: string;
  objectCity: string;
  objectLocationUrl: string;
  /** A13: typ instalacji zakładanego obiektu (`new` / `takeover`) — dotąd wysyłany na sztywno jako „new”. */
  objectInstallationType: string;
  contactPerson: string;
  contactPhone: string;
  contactEmail: string;
  // 5. Montaż (only when isCameraInstallation)
  vtoolsOfferNumber: string;
  // 6. Zakres i warunki usługi
  cameraCount: string;
  videoReception: boolean;
  megaphoneCount: string;
  monthlyAmount: string;
  /** I4: „w tym GI / w tym OFI” — osobne linie abonamentu (tylko formularz wewnętrzny). Tekst pola (A1). */
  monthlyGi: string;
  monthlyOfi: string;
  contractLengthMonths: string;
  rentalAmount: string;
  rentalLengthMonths: string;
  /**
   * Migracja 0128 (D2): wdrożenie / montaż jednorazowo netto — tekst pola (A1). Tylko formularz wewnętrzny;
   * publiczny go nie pokazuje ani nie wysyła (kwoty ustala biuro).
   */
  setupAmount: string;
  /** Źródło kwoty wdrożenia z prefillu oferty („wg oferty VT/…”) — bez pola na ekranie, idzie z kwotą. */
  setupNote: string;
  /**
   * Migracja 0128 (D4, błąd A7): jawne „sam montaż / jednorazowo — bez abonamentu”. Bez abonamentu (puste/0) i bez tego
   * zaznaczenia formularz wewnętrzny nie wyśle zlecenia. Nowy obiekt „sam montaż” nie dostaje okresów usług abonamentowych.
   */
  noSubscription: boolean;
  // 7. Terminy
  installationStartDate: string;
  serviceStartDate: string;
  notes: string;
  /**
   * OKRESY USŁUG ZAKŁADANEGO OBIEKTU (Część 3 planu). Zlecenie zakłada obiekt,
   * a obiekt opisuje usługi okresami, nie flagami — więc lista musi powstać już
   * tutaj, razem ze zleceniem.
   *
   * Wewnętrzny wizard edytuje ją wprost (`ObjectServicesEditor` w kroku
   * „Zakres”); publiczny formularz jej NIE pokazuje — klient odpowiada tylko na
   * pytania o montaż kamer i wideorecepcję, a okresy powstają z tych odpowiedzi
   * dopiero w payloadzie (i tak samo, awaryjnie, na backendzie —
   * src/routes/public.ts:240).
   */
  objectServices: ObjectServiceInput[];
}

export const emptyIntakeState: OrderIntakeFormState = {
  requesterName: "",
  requesterPhone: "",
  requesterEmail: "",
  payerName: "",
  payerNip: "",
  payerInvoiceEmail: "",
  invoiceIssuer: INVOICE_ISSUERS[0],
  isCameraInstallation: false,
  internetIncluded: false,
  interventionGroup: false,
  objectName: "",
  objectKind: "",
  objectAddress: "",
  objectCity: "",
  objectLocationUrl: "",
  objectInstallationType: "new",
  contactPerson: "",
  contactPhone: "",
  contactEmail: "",
  vtoolsOfferNumber: "",
  cameraCount: "",
  videoReception: false,
  megaphoneCount: "",
  monthlyAmount: "",
  monthlyGi: "",
  monthlyOfi: "",
  contractLengthMonths: "",
  rentalAmount: "",
  rentalLengthMonths: "",
  setupAmount: "",
  setupNote: "",
  noSubscription: false,
  installationStartDate: "",
  serviceStartDate: "",
  notes: "",
  objectServices: [],
};

/**
 * Okresy usług wyprowadzone z odpowiedzi formularza (montaż kamer +
 * wideorecepcja). SSWiN-u i ochrony fizycznej nie zgadujemy: formularz o nie nie
 * pyta, a usługa wpisana „na wszelki wypadek” jest gorsza niż jej brak.
 *
 * Publiczny formularz buduje tym payload (klient nie widzi edytora okresów),
 * a wewnętrzny wizard — prefill listy, zanim ktokolwiek dotknie edytora.
 */
export function servicesFromAnswers(
  form: Pick<
    OrderIntakeFormState,
    "isCameraInstallation" | "cameraCount" | "videoReception" | "serviceStartDate"
  >
): ObjectServiceInput[] {
  const startDate = form.serviceStartDate.trim() || todayIsoLocal();
  // A1: tekst pola („2”, „2,0”) przez wspólny parser — `Number("2,0")` dawało NaN, a „1,5”→15 w polach number.
  const cameras = numberFieldValue(form.cameraCount) ?? null;
  const out: ObjectServiceInput[] = [];
  if (form.isCameraInstallation) {
    out.push({ service: "kamery", startDate, endDate: null, cameraCount: cameras });
  }
  if (form.videoReception) {
    out.push({ service: "wideorecepcja", startDate, endDate: null });
  }
  return out;
}

/** Migracja 0128 (D4): okresy bez usług abonamentowych — zakres nowego obiektu „sam montaż, bez abonamentu”. */
export function withoutSubscriptionServices(services: ObjectServiceInput[]): ObjectServiceInput[] {
  return services.filter((s) => !SERVICE_BY_KEY[s.service as ServiceKey]?.subscription);
}

/** Kwota abonamentu z tekstu pola ≥ 1 grosz (pusta, 0, 0,004 = brak abonamentu — jak backend i arkusz wygranej). */
export function hasSubscriptionAmount(raw: string): boolean {
  const n = numberFieldValue(raw);
  return n != null && n >= 0.01;
}

/**
 * Przestawienie startu w wierszach, które nadal trzymają STARĄ podpowiedź.
 *
 * „Początek usługi” z sekcji Terminy jest domyślnym startem okresów, ale ludzie
 * wypełniają formularz w dowolnej kolejności: najpierw dodają usługi (start =
 * dziś), potem wpisują właściwą datę. Wiersz zmieniony ręcznie ma inną datę niż
 * poprzednia podpowiedź, więc zostaje nietknięty.
 */
export function applyDefaultServiceStart(
  services: ObjectServiceInput[],
  prevDefault: string,
  nextDefault: string
): ObjectServiceInput[] {
  if (prevDefault === nextDefault) return services;
  let changed = false;
  const next = services.map((s) => {
    if (s.startDate !== prevDefault) return s;
    changed = true;
    return { ...s, startDate: nextDefault };
  });
  return changed ? next : services;
}

/** A required text field within a step, with a human label for error messages. */
export interface StepRequiredField {
  key: keyof OrderIntakeFormState;
  label: string;
}

export interface OrderIntakeStep {
  id:
    | "requester"
    | "payer"
    | "questions"
    | "location"
    | "object"
    | "installation"
    | "scope"
    | "terms"
    | "summary";
  title: string;
  /** Required (non-empty) text fields for this step. */
  required: StepRequiredField[];
  /** Shown only when isCameraInstallation === true (the Montaż step). */
  onlyIfInstallation?: boolean;
}

/** Ordered 8-step spec (same order + fields for both forms). */
export const ORDER_INTAKE_STEPS: OrderIntakeStep[] = [
  {
    id: "requester",
    title: "Osoba zlecająca",
    required: [
      { key: "requesterName", label: "Osoba zlecająca" },
      { key: "requesterPhone", label: "Telefon" },
      { key: "requesterEmail", label: "Email" },
    ],
  },
  {
    id: "payer",
    title: "Kontrahent (płatnik)",
    required: [
      { key: "payerName", label: "Nazwa płatnika" },
      { key: "payerInvoiceEmail", label: "Mail do faktur płatnika" },
    ],
  },
  {
    id: "questions",
    title: "Pytania",
    required: [],
  },
  {
    id: "location",
    title: "Lokalizacja obiektu",
    required: [
      { key: "objectLocationUrl", label: "Pinezka obiektu na mapie" },
    ],
  },
  {
    id: "object",
    title: "Dane obiektu",
    required: [
      { key: "objectName", label: "Nazwa obiektu w SAFESTAR" },
      { key: "contactPerson", label: "Osoba kontaktowa" },
      { key: "contactPhone", label: "Telefon (osoba kontaktowa)" },
    ],
  },
  {
    id: "installation",
    title: "Montaż",
    required: [],
    onlyIfInstallation: true,
  },
  {
    id: "scope",
    title: "Zakres i warunki usługi",
    required: [],
  },
  {
    id: "terms",
    title: "Terminy",
    // `serviceStartDate` jest wymagane WARUNKOWO — dopiero gdy zlecenie zakłada
    // obiektowi jakąkolwiek usługę. `required` opisuje pola wymagane zawsze,
    // więc reguła siedzi w `validateStep` niżej, nie tutaj.
    required: [],
  },
  {
    // Ankieta zlecenia 2026-11-28 (U2): zestawienie całości przed „Wyślij” z „Zmień” do kroku.
    id: "summary",
    title: "Sprawdź i wyślij",
    required: [],
  },
];

/** Steps actually shown for the current form state (Montaż skipped if false). */
export function getVisibleSteps(form: OrderIntakeFormState): OrderIntakeStep[] {
  return ORDER_INTAKE_STEPS.filter(
    (step) => !step.onlyIfInstallation || form.isCameraInstallation
  );
}

export interface StepValidation {
  ok: boolean;
  /** Human message about the first missing/invalid field (when !ok). */
  message?: string;
  /** A9/U3: pole, którego dotyczy błąd — formularz je podświetla i przewija do niego. */
  field?: keyof OrderIntakeFormState;
  /** Krok z błędem (walidacja całości na podsumowaniu). */
  stepId?: OrderIntakeStep["id"];
}

/*
 * A9 (ankieta 2026-11-28): format i długości sprawdzamy JUŻ W KROKU, tymi samymi regułami co backend
 * (`src/lib/validate.ts`: STR.*, `isValidPhone`, `isValidEmail`; `src/services/orders.ts`: liczby) — wcześniej
 * kroki 1–7 przepuszczały „abc” w telefonie i 18 000 znaków uwag, a serwer zwracał błędy po jednym na końcu.
 */
export const FIELD_MAX = { NAME: 200, SHORT: 100, ADDRESS: 300, EMAIL: 254, PHONE: 40, NOTES: 5000 } as const;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Lustro `isValidPhone` z backendu: cyfry, spacje, +, -, nawiasy, kropki; co najmniej 3 cyfry. */
export function isValidPhone(v: string): boolean {
  const t = v.trim();
  return t.length <= FIELD_MAX.PHONE && /^[+\d\s().-]+$/.test(t) && (t.match(/\d/g) ?? []).length >= 3;
}
export function isValidEmail(v: string): boolean {
  const t = v.trim();
  return t.length <= FIELD_MAX.EMAIL && EMAIL_RE.test(t);
}

/** Pola liczbowe kroku „Zakres” z regułami (A1). */
export const NUMBER_FIELDS: { key: keyof OrderIntakeFormState; label: string; rules: DecimalRules }[] = [
  { key: "cameraCount", label: "Ilość kamer", rules: COUNT_RULES },
  { key: "megaphoneCount", label: "Ilość megafonów", rules: COUNT_RULES },
  { key: "monthlyAmount", label: "Abonament", rules: AMOUNT_RULES },
  { key: "monthlyGi", label: "w tym grupa interwencyjna", rules: AMOUNT_RULES },
  { key: "monthlyOfi", label: "w tym ochrona fizyczna", rules: AMOUNT_RULES },
  { key: "rentalAmount", label: "Dzierżawa", rules: AMOUNT_RULES },
  { key: "setupAmount", label: "Wdrożenie / montaż jednorazowo", rules: SETUP_AMOUNT_RULES },
  { key: "contractLengthMonths", label: "Długość kontraktu", rules: MONTHS_RULES },
  { key: "rentalLengthMonths", label: "Długość dzierżawy", rules: MONTHS_RULES },
];
export const NUMBER_RULES: Partial<Record<keyof OrderIntakeFormState, DecimalRules>> = Object.fromEntries(
  NUMBER_FIELDS.map((f) => [f.key, f.rules])
);

type TextCheck = { key: keyof OrderIntakeFormState; label: string; max: number; kind?: "phone" | "email" };
const STEP_TEXT_CHECKS: Partial<Record<OrderIntakeStep["id"], TextCheck[]>> = {
  requester: [
    { key: "requesterName", label: "Osoba zlecająca", max: FIELD_MAX.NAME },
    { key: "requesterPhone", label: "Telefon", max: FIELD_MAX.PHONE, kind: "phone" },
    { key: "requesterEmail", label: "Email", max: FIELD_MAX.EMAIL, kind: "email" },
  ],
  payer: [{ key: "payerName", label: "Nazwa płatnika", max: FIELD_MAX.NAME }],
  object: [
    { key: "objectName", label: "Nazwa obiektu", max: FIELD_MAX.NAME },
    { key: "objectAddress", label: "Adres", max: FIELD_MAX.ADDRESS },
    { key: "objectCity", label: "Miejscowość", max: FIELD_MAX.SHORT },
    { key: "contactPerson", label: "Osoba kontaktowa", max: FIELD_MAX.NAME },
    { key: "contactPhone", label: "Telefon (osoba kontaktowa)", max: FIELD_MAX.PHONE, kind: "phone" },
    { key: "contactEmail", label: "Adres mailowy (osoba kontaktowa)", max: FIELD_MAX.EMAIL, kind: "email" },
  ],
  installation: [{ key: "vtoolsOfferNumber", label: "Nr oferty V-Tools", max: FIELD_MAX.SHORT }],
  terms: [{ key: "notes", label: "Uwagi", max: FIELD_MAX.NOTES }],
};

/** Krok, w którym jest pole (mapowanie błędu serwera / bramki wygranej na krok). */
export const FIELD_STEP: Partial<Record<keyof OrderIntakeFormState, OrderIntakeStep["id"]>> = {
  requesterName: "requester",
  requesterPhone: "requester",
  requesterEmail: "requester",
  payerName: "payer",
  payerNip: "payer",
  payerInvoiceEmail: "payer",
  invoiceIssuer: "payer",
  objectLocationUrl: "location",
  objectName: "object",
  objectKind: "object",
  objectAddress: "object",
  objectCity: "object",
  objectInstallationType: "object",
  contactPerson: "object",
  contactPhone: "object",
  contactEmail: "object",
  vtoolsOfferNumber: "installation",
  cameraCount: "scope",
  megaphoneCount: "scope",
  monthlyAmount: "scope",
  monthlyGi: "scope",
  monthlyOfi: "scope",
  contractLengthMonths: "scope",
  rentalAmount: "scope",
  rentalLengthMonths: "scope",
  setupAmount: "scope",
  noSubscription: "scope",
  objectServices: "scope",
  installationStartDate: "terms",
  serviceStartDate: "terms",
  notes: "terms",
};

/**
 * Błąd serwera („Pole „Telefon zlecającego” musi być…”, bramka wygranej `missing: ["cameraCount"]`) → pole formularza.
 * Etykiety = `parseOrderFields` (src/services/orders.ts) i `WIN_LABELS` (src/routes/leads.ts).
 */
const SERVER_LABEL_FIELD: [RegExp, keyof OrderIntakeFormState][] = [
  [/Osoba zlecająca/, "requesterName"],
  [/Telefon zlecającego/, "requesterPhone"],
  [/E-mail zlecającego/, "requesterEmail"],
  [/Nazwa płatnika/, "payerName"],
  [/NIP/, "payerNip"],
  [/E-mail do faktur|mail do faktur/i, "payerInvoiceEmail"],
  [/Nazwa obiektu/, "objectName"],
  [/Adres obiektu/, "objectAddress"],
  [/Miejscowość obiektu/, "objectCity"],
  [/Link do lokalizacji/, "objectLocationUrl"],
  [/Telefon kontaktowy/, "contactPhone"],
  [/E-mail kontaktowy/, "contactEmail"],
  [/Osoba kontaktowa/, "contactPerson"],
  [/Liczba kamer/, "cameraCount"],
  [/Liczba megafonów/, "megaphoneCount"],
  [/oferty vTools/i, "vtoolsOfferNumber"],
  [/Abonament GI/, "monthlyGi"],
  [/Abonament OFI/, "monthlyOfi"],
  [/Abonament/, "monthlyAmount"],
  [/Długość umowy/, "contractLengthMonths"],
  [/Długość dzierżawy/, "rentalLengthMonths"],
  [/Dzierżawa/, "rentalAmount"],
  [/Wdrożenie/, "setupAmount"],
  [/bez abonamentu|Sam montaż/i, "noSubscription"],
  [/rozpoczęcia montażu|Termin montażu/, "installationStartDate"],
  [/rozpoczęcia usługi|startu usługi|Data zmiany/, "serviceStartDate"],
  [/Uwagi/, "notes"],
];
export function fieldFromServerError(message: string | null | undefined, missing?: string[] | null): keyof OrderIntakeFormState | null {
  for (const m of missing ?? []) if (m in FIELD_STEP) return m as keyof OrderIntakeFormState;
  if (!message) return null;
  for (const [re, key] of SERVER_LABEL_FIELD) if (re.test(message)) return key;
  return null;
}

/** Start usługi najpóźniej tyle lat od dziś (lustro `MAX_START_YEARS_AHEAD`). */
const MAX_START_YEARS = 3;
function dateError(v: string, label: string): string | null {
  const t = v.trim();
  if (!t) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return `${label}: nieprawidłowa data.`;
  const today = todayIsoLocal();
  const max = `${Number(today.slice(0, 4)) + MAX_START_YEARS}${today.slice(4)}`;
  const pl = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
  if (t < "2000-01-01" || t > max) return `${label}: data spoza zakresu 01.01.2000 – ${pl(max)}.`;
  return null;
}

/** A12: start usługi ponad 30 dni wstecz — ostrzeżenie (nie blokada) pod polem. */
export function startDateWarning(v: string): string | null {
  const t = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(`${todayIsoLocal()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 30);
  return t < d.toISOString().slice(0, 10)
    ? "Ta data jest ponad 30 dni wstecz — od niej liczą się okresy usług i koniec umowy. Sprawdź, czy to nie pomyłka."
    : null;
}

/** Validate a single step: required fields, formats and lengths (A9), numbers (A1), NIP checksum. */
export function validateStep(
  step: OrderIntakeStep,
  form: OrderIntakeFormState,
  /** Pola liczbowe sprawdzane w kroku „Zakres” (publiczny formularz nie ma linii GI/OFI). */
  numberKeys: (keyof OrderIntakeFormState)[] = NUMBER_FIELDS.map((f) => f.key)
): StepValidation {
  const fail = (field: keyof OrderIntakeFormState, message: string): StepValidation => ({ ok: false, field, message, stepId: step.id });
  for (const field of step.required) {
    const value = form[field.key];
    if (typeof value === "string" && value.trim() === "") {
      return fail(field.key, `Uzupełnij pole: ${field.label}.`);
    }
  }
  if (step.id === "payer" && !validateNIP(form.payerNip)) {
    return fail("payerNip", "Podaj prawidłowy NIP płatnika (10 cyfr).");
  }
  for (const c of STEP_TEXT_CHECKS[step.id] ?? []) {
    const v = String(form[c.key] ?? "").trim();
    if (!v) continue;
    if (v.length > c.max) return fail(c.key, `Pole „${c.label}” — maks. ${c.max} znaków (jest ${v.length}).`);
    if (c.kind === "phone" && !isValidPhone(v)) return fail(c.key, `Pole „${c.label}” — wpisz numer telefonu (cyfry, spacje, +, -, nawiasy).`);
    if (c.kind === "email" && !isValidEmail(v)) return fail(c.key, `Pole „${c.label}” — wpisz poprawny adres e-mail (np. jan@firma.pl).`);
  }
  if (step.id === "scope") {
    for (const f of NUMBER_FIELDS) {
      if (!numberKeys.includes(f.key)) continue;
      const e = numberFieldError(String(form[f.key] ?? ""), f.rules);
      if (e) return fail(f.key, `${f.label}: ${e}.`);
    }
  }
  if (step.id === "terms") {
    /*
     * Okres usługi bez daty startu nie istnieje (backend odrzuci go 400), a start
     * podpowiadany jest właśnie z tego pola — więc gdy zlecenie zakłada obiektowi
     * jakąkolwiek usługę, „Początek usługi” przestaje być opcjonalny. Warunek
     * łapie oba formularze: wewnętrzny ma jawną listę okresów, publiczny tylko
     * odpowiedzi, z których ta lista dopiero powstanie (`servicesFromAnswers`).
     */
    // Migracja 0128 (D4/A7): „sam montaż, bez abonamentu” nie zakłada usług abonamentowych — bez wymaganej daty startu.
    const needsStart = form.noSubscription
      ? withoutSubscriptionServices(form.objectServices).length > 0
      : form.objectServices.length > 0 || form.isCameraInstallation || form.videoReception;
    if (needsStart && form.serviceStartDate.trim() === "") {
      return fail(
        "serviceStartDate",
        "Podaj przewidywany termin rozpoczęcia usługi — od tej daty liczą się okresy usług obiektu."
      );
    }
    const ds = dateError(form.serviceStartDate, "Termin rozpoczęcia usługi");
    if (ds) return fail("serviceStartDate", ds);
    const di = form.isCameraInstallation ? dateError(form.installationStartDate, "Termin rozpoczęcia montażu") : null;
    if (di) return fail("installationStartDate", di);
  }
  if (step.id === "payer" && !isValidEmail(form.payerInvoiceEmail)) {
    return fail("payerInvoiceEmail", "Podaj prawidłowy mail do faktur płatnika.");
  }
  return { ok: true };
}

/** Pierwszy błąd we wszystkich krokach przed podsumowaniem (U2: „Wyślij” sprawdza całość i wraca do kroku z błędem). */
export function validateSteps(
  steps: OrderIntakeStep[],
  form: OrderIntakeFormState,
  validate: (step: OrderIntakeStep, form: OrderIntakeFormState) => StepValidation = validateStep
): StepValidation {
  for (const step of steps) {
    if (step.id === "summary") continue;
    const r = validate(step, form);
    if (!r.ok) return { ...r, stepId: step.id };
  }
  return { ok: true };
}

export interface WizardApi {
  visibleSteps: OrderIntakeStep[];
  stepIndex: number;
  currentStep: OrderIntakeStep;
  totalSteps: number;
  isFirst: boolean;
  isLast: boolean;
  /** Validate the currently visible step against the current form. */
  validateCurrent: () => StepValidation;
  next: () => void;
  back: () => void;
  reset: () => void;
  /** Przejście do kroku (podsumowanie „Zmień”, błąd z innego kroku). */
  goTo: (id: OrderIntakeStep["id"]) => void;
}

/**
 * Minimal wizard helper: tracks the current index into the *visible* steps.
 * Because the Montaż step is filtered out of `visibleSteps` when montaż=false,
 * next()/back() move through visible steps only — the conditional step is
 * skipped in both directions and the counter reflects only visible steps.
 */
export function useOrderIntakeWizard(form: OrderIntakeFormState): WizardApi {
  const [stepIndex, setStepIndex] = useState(0);

  const visibleSteps = useMemo(
    () => getVisibleSteps(form),
    // Only the montaż flag changes which steps are visible.
    [form.isCameraInstallation]
  );

  const clampedIndex = Math.min(stepIndex, visibleSteps.length - 1);
  const currentStep = visibleSteps[clampedIndex];
  const isFirst = clampedIndex === 0;
  const isLast = clampedIndex === visibleSteps.length - 1;

  const next = () =>
    setStepIndex((i) => Math.min(i + 1, visibleSteps.length - 1));
  const back = () => setStepIndex((i) => Math.max(0, i - 1));
  const reset = () => setStepIndex(0);
  const goTo = (id: OrderIntakeStep["id"]) => {
    const i = visibleSteps.findIndex((s) => s.id === id);
    if (i >= 0) setStepIndex(i);
  };

  return {
    visibleSteps,
    stepIndex: clampedIndex,
    currentStep,
    totalSteps: visibleSteps.length,
    isFirst,
    isLast,
    validateCurrent: () => validateStep(currentStep, form),
    next,
    back,
    reset,
    goTo,
  };
}

/**
 * Form state that autosaves to localStorage on every change and restores it on
 * mount — so a half-filled intake survives a reload/navigation. The draft is
 * kept until the caller invokes `clearDraft()` (do this after a successful
 * submit). Reaching the empty state also clears the stored draft.
 */
export function useOrderIntakeDraft(
  storageKey: string
): [
  OrderIntakeFormState,
  Dispatch<SetStateAction<OrderIntakeFormState>>,
  () => void
] {
  const [form, setForm] = useState<OrderIntakeFormState>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) return { ...emptyIntakeState, ...JSON.parse(raw) };
    } catch {
      /* corrupt/unavailable storage — fall back to a clean form */
    }
    return emptyIntakeState;
  });

  useEffect(() => {
    try {
      const serialized = JSON.stringify(form);
      if (serialized === JSON.stringify(emptyIntakeState)) {
        localStorage.removeItem(storageKey);
      } else {
        localStorage.setItem(storageKey, serialized);
      }
    } catch {
      /* ignore quota / unavailable storage */
    }
  }, [storageKey, form]);

  const clearDraft = () => {
    try {
      localStorage.removeItem(storageKey);
    } catch {
      /* ignore */
    }
  };

  return [form, setForm, clearDraft];
}
