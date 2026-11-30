/**
 * Formularz zgłoszeń na stronie (`/formularz/zlecenie`, bez logowania).
 *
 * Formularz publiczny 2026-11-30 (decyzja D3, docs/FORMULARZ-PUBLICZNY-2026-11-30.md): klient podaje tylko to,
 * co wie — kim jest (firma z NIP-em albo osoba prywatna), kontakt, adres obiektu, czego potrzebuje, od kiedy,
 * uwagi i mail do faktur. Kwoty, długość umowy, dzierżawa, nr oferty V-Tools, wystawca faktury, megafony
 * i „internet w cenie” to wiedza biura — nie ma ich tu, a backend i tak je odrzuca. Cztery kroki zamiast
 * dziewięciu, klauzula RODO z wymaganym potwierdzeniem i ochrona przed spamem (znacznik z serwera, pole-pułapka).
 *
 * Formularz WEWNĘTRZNY (`/orders/formularz`, `OrderIntakeForm`) jest osobnym komponentem i się nie zmienia.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiErrorBody,
  lookupPublicCompanyByNip,
  startPublicOrderIntake,
  submitPublicOrderIntake,
  type PublicCompanyData,
  type PublicOrderIntakeInput,
  type PublicOrderIntakeStart,
} from "@/lib/api";
import { autoFormatNIP, normalizeNIP, validateNIP } from "@/lib/nip";
import { FIELD_MAX, OBJECT_KINDS, isValidEmail, isValidPhone } from "@/lib/orderIntakeSteps";
import { COUNT_RULES, numberFieldError, numberFieldValue } from "@/lib/numberField";
import { LocationPicker } from "@/components/LocationPicker";
import { outsidePoland, parseCoords } from "@/lib/maps-url";
import { DecimalField } from "@/components/DecimalField";
import { todayIsoLocal } from "@/lib/utils";
import { useAuth } from "@/auth/AuthProvider";
import "./PublicOrderForm.css";

const LOGO_URL =
  "https://alfagroup.com.pl/wp-content/uploads/2023/07/alfagroup_logo_navbar.png";

const DRAFT_KEY = "zdwPublicOrderDraft:v2";
/** Szkic sprzed przebudowy (pola wewnętrzne) — usuwany przy wejściu. */
const LEGACY_DRAFT_KEY = "zdwPublicOrderDraft";
/**
 * Lustro `MIN_FILL_MS` z src/lib/public-intake-guard.ts (+1 s zapasu): gdy znacznik trzeba było pobrać od nowa
 * tuż przed wysłaniem (karta otwarta od wczoraj), czekamy, zamiast dostać odmowę „za szybko”.
 * Retest runda 2 (R1): w trybie podwyższonej ostrożności serwer wymaga dłużej — odpowiada wtedy 425
 * `PUBLIC_INTAKE_TOO_EARLY` z `retryAfterSeconds`; front czeka tyle i ponawia TYM SAMYM znacznikiem (raz).
 */
const MIN_WAIT_MS = 9_000;
/** Górna granica czekania na `retryAfterSeconds` (serwer i tak nie żąda więcej niż minimalny czas wypełniania). */
const MAX_RETRY_WAIT_MS = 120_000;

type CustomerType = "firma" | "osoba";

interface PublicFormState {
  customerType: CustomerType;
  payerNip: string;
  payerName: string;
  requesterName: string;
  requesterPhone: string;
  requesterEmail: string;
  payerInvoiceEmail: string;
  objectName: string;
  objectKind: string;
  objectAddress: string;
  objectCity: string;
  objectLocationUrl: string;
  /** Kontakt na miejscu = zgłaszający (domyślnie) — bez przepisywania tych samych danych drugi raz. */
  sameContact: boolean;
  contactPerson: string;
  contactPhone: string;
  contactEmail: string;
  isCameraInstallation: boolean;
  cameraCount: string;
  videoReception: boolean;
  interventionGroup: boolean;
  serviceStartDate: string;
  notes: string;
}
type Field = keyof PublicFormState | "rodoConsent";

const EMPTY: PublicFormState = {
  customerType: "firma",
  payerNip: "",
  payerName: "",
  requesterName: "",
  requesterPhone: "",
  requesterEmail: "",
  payerInvoiceEmail: "",
  objectName: "",
  objectKind: "",
  objectAddress: "",
  objectCity: "",
  objectLocationUrl: "",
  sameContact: true,
  contactPerson: "",
  contactPhone: "",
  contactEmail: "",
  isCameraInstallation: false,
  cameraCount: "",
  videoReception: false,
  interventionGroup: false,
  serviceStartDate: "",
  notes: "",
};

type StepId = "who" | "object" | "needs" | "summary";
const STEPS: { id: StepId; title: string; lead: string }[] = [
  { id: "who", title: "Kto zgłasza", lead: "Powiedz nam, kim jesteś i jak się z Tobą skontaktować." },
  { id: "object", title: "Gdzie", lead: "Podaj adres miejsca, którego dotyczy zgłoszenie." },
  { id: "needs", title: "Czego potrzebujesz", lead: "Zaznacz, co Cię interesuje — szczegóły i cenę ustalimy razem." },
  { id: "summary", title: "Sprawdź i wyślij", lead: "Sprawdź dane, potwierdź informację o danych osobowych i wyślij." },
];
const FIELD_STEP: Partial<Record<Field, StepId>> = {
  customerType: "who",
  payerNip: "who",
  payerName: "who",
  requesterName: "who",
  requesterPhone: "who",
  requesterEmail: "who",
  payerInvoiceEmail: "who",
  objectName: "object",
  objectKind: "object",
  objectAddress: "object",
  objectCity: "object",
  objectLocationUrl: "object",
  contactPerson: "object",
  contactPhone: "object",
  contactEmail: "object",
  cameraCount: "needs",
  serviceStartDate: "needs",
  notes: "needs",
  rodoConsent: "summary",
};
/** Błąd serwera („Pole „Telefon zlecającego” …”) → pole formularza. Etykiety = `parseOrderFields` (src/services/orders.ts). */
const SERVER_LABEL_FIELD: [RegExp, Field][] = [
  [/Osoba zlecająca/, "requesterName"],
  [/Telefon zlecającego/, "requesterPhone"],
  [/E-mail zlecającego/, "requesterEmail"],
  [/Nazwa płatnika/, "payerName"],
  [/NIP/, "payerNip"],
  [/E-mail do faktur/i, "payerInvoiceEmail"],
  [/Nazwa obiektu/, "objectName"],
  [/Adres obiektu/, "objectAddress"],
  [/Miejscowość obiektu/, "objectCity"],
  [/Link do lokalizacji/, "objectLocationUrl"],
  [/Telefon kontaktowy/, "contactPhone"],
  [/E-mail kontaktowy/, "contactEmail"],
  [/Osoba kontaktowa/, "contactPerson"],
  [/Liczba kamer/, "cameraCount"],
  [/rozpoczęcia usługi|Start usługi|rozpoczęcia montażu/, "serviceStartDate"],
  [/Uwagi/, "notes"],
];

/** Lustro `LINK_RE` z src/lib/public-intake-guard.ts — pokazane wprost przy polu, żeby człowiek nie dostał ogólnej odmowy. */
const LINK_RE = /(https?:\/\/|www\.|<\s*a\s|\[url)/i;
/**
 * Retest P2: lustro `countLinks`/`PUBLIC_FORM_MAX_LINKS_IN_NOTES` (src/lib/public-intake-guard.ts) — jeden adres =
 * jeden link („https://www.google.com/maps/…” to JEDEN), limit sprawdzany przed wysłaniem z komunikatem przy polu.
 * Retest runda 2 (R8): liczymy POCZĄTKI adresów (linki sklejone przecinkiem to osobne linki); próg przychodzi
 * z serwera (`maxLinksInNotes` z /start), 5 to tylko zapas, gdy znacznika jeszcze nie ma.
 */
const MAX_LINKS_IN_NOTES = 5;
const countLinks = (text: string) => (text.match(/(?:https?:\/\/(?:www\.)?|www\.)/gi) ?? []).length;
/** Retest P11: „22 123 45 67 wew. 12” — numer wewnętrzny serwer przenosi do uwag; walidujemy sam numer. */
const withoutExt = (v: string) => v.trim().replace(/^(.*\d)[\s,;]*(?:wew\.?|wewn\.?|w\.|ext\.?)\s*\d{1,6}\s*$/i, "$1");

/*
 * R8 (retest ankiety 2026-11-28): JEDNA reguła daty z serwerem — backend zgłoszenia publicznego odrzuca start
 * ponad 30 dni wstecz (`PUBLIC_START_MAX_DAYS_BACK` w src/routes/public.ts) i dalej niż 3 lata naprzód.
 */
const PUBLIC_START_MAX_DAYS_BACK = 30;
const plDate = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso);
function publicStartDateError(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return "Wybierz datę z kalendarza.";
  const d = new Date(`${todayIsoLocal()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - PUBLIC_START_MAX_DAYS_BACK);
  const min = d.toISOString().slice(0, 10);
  if (t < min) {
    return `Data rozpoczęcia usługi: najwcześniej ${plDate(min)} (maks. ${PUBLIC_START_MAX_DAYS_BACK} dni wstecz). Wcześniejszy start opisz w uwagach — ustali go biuro.`;
  }
  const today = todayIsoLocal();
  const max = `${Number(today.slice(0, 4)) + 3}${today.slice(4)}`;
  if (t > max) return `Data rozpoczęcia usługi: najpóźniej ${plDate(max)}.`;
  return null;
}

type Problem = { field: Field; message: string };

function validateStepFields(step: StepId, f: PublicFormState, rodoConsent: boolean, maxLinks = MAX_LINKS_IN_NOTES): Problem | null {
  const req = (field: Field, label: string): Problem | null =>
    String(f[field as keyof PublicFormState] ?? "").trim() === "" ? { field, message: `Uzupełnij pole: ${label}.` } : null;
  const len = (field: keyof PublicFormState, label: string, max: number): Problem | null => {
    const v = String(f[field] ?? "").trim();
    return v.length > max ? { field, message: `Pole „${label}” — maks. ${max} znaków (jest ${v.length}).` } : null;
  };
  const noLink = (field: keyof PublicFormState): Problem | null =>
    LINK_RE.test(String(f[field] ?? "")) ? { field, message: "Wpisz samą nazwę — bez adresu strony internetowej." } : null;
  const phone = (field: keyof PublicFormState): Problem | null =>
    !isValidPhone(withoutExt(String(f[field]))) ? { field, message: "Wpisz numer telefonu (cyfry, spacje, +, -, nawiasy; numer wewnętrzny jako „wew. 12”)." } : null;
  const email = (field: keyof PublicFormState): Problem | null =>
    !isValidEmail(String(f[field])) ? { field, message: "Wpisz poprawny adres e-mail (np. jan@firma.pl)." } : null;
  const first = (...xs: (Problem | null | false)[]) => (xs.find((x) => x) as Problem | undefined) ?? null;

  if (step === "who") {
    const firm = f.customerType === "firma";
    return first(
      firm && req("payerNip", "NIP firmy"),
      firm && !validateNIP(f.payerNip) && {
        field: "payerNip",
        // Retest P11: firma zagraniczna (VAT UE) nie ma polskiego NIP-u — mówimy, co zrobić, zamiast samego „błędny NIP”.
        message: /^\s*(?!pl)[a-z]{2}/i.test(f.payerNip)
          ? "Podaj polski NIP (10 cyfr). Firma spoza Polski? Wybierz „Osoba prywatna”, a nazwę firmy i numer VAT wpisz w uwagach — biuro to uzupełni."
          : "Podaj prawidłowy NIP firmy (10 cyfr).",
      },
      firm && req("payerName", "Nazwa firmy"),
      firm && len("payerName", "Nazwa firmy", FIELD_MAX.NAME),
      firm && noLink("payerName"),
      req("requesterName", "Imię i nazwisko"),
      len("requesterName", "Imię i nazwisko", FIELD_MAX.NAME),
      noLink("requesterName"),
      req("requesterPhone", "Telefon"),
      phone("requesterPhone"),
      req("requesterEmail", "E-mail"),
      email("requesterEmail"),
      firm && req("payerInvoiceEmail", "E-mail do faktur"),
      f.payerInvoiceEmail.trim() !== "" && email("payerInvoiceEmail")
    );
  }
  if (step === "object") {
    return first(
      req("objectName", "Nazwa miejsca"),
      len("objectName", "Nazwa miejsca", FIELD_MAX.NAME),
      noLink("objectName"),
      req("objectAddress", "Ulica i numer"),
      len("objectAddress", "Ulica i numer", FIELD_MAX.ADDRESS),
      req("objectCity", "Miejscowość"),
      len("objectCity", "Miejscowość", FIELD_MAX.SHORT),
      !f.sameContact && req("contactPerson", "Osoba na miejscu"),
      !f.sameContact && len("contactPerson", "Osoba na miejscu", FIELD_MAX.NAME),
      !f.sameContact && noLink("contactPerson"),
      !f.sameContact && req("contactPhone", "Telefon osoby na miejscu"),
      !f.sameContact && phone("contactPhone"),
      !f.sameContact && f.contactEmail.trim() !== "" && email("contactEmail")
    );
  }
  if (step === "needs") {
    const camErr = f.isCameraInstallation ? numberFieldError(f.cameraCount, COUNT_RULES) : null;
    const needsStart = f.isCameraInstallation || f.videoReception;
    const dateErr = publicStartDateError(f.serviceStartDate);
    return first(
      !!camErr && { field: "cameraCount", message: `Liczba kamer: ${camErr}.` },
      needsStart && f.serviceStartDate.trim() === "" && {
        field: "serviceStartDate",
        message: "Podaj, od kiedy (orientacyjnie) usługa ma działać — wystarczy przybliżona data.",
      },
      !!dateErr && { field: "serviceStartDate", message: dateErr },
      len("notes", "Uwagi", FIELD_MAX.NOTES),
      countLinks(f.notes) > maxLinks && {
        field: "notes",
        message: `W uwagach może być najwyżej ${maxLinks} linków (jest ${countLinks(f.notes)}) — usuń nadmiarowe adresy.`,
      }
    );
  }
  if (step === "summary" && !rodoConsent) {
    return { field: "rodoConsent", message: "Zaznacz, że zapoznałeś się z informacją o przetwarzaniu danych osobowych." };
  }
  return null;
}

function loadDraft(): PublicFormState {
  try {
    localStorage.removeItem(LEGACY_DRAFT_KEY);
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return { ...EMPTY, ...(JSON.parse(raw) as Partial<PublicFormState>) };
  } catch {
    /* brak dostępu do pamięci przeglądarki — czysty formularz */
  }
  return EMPTY;
}

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

export function PublicOrderForm() {
  const [form, setForm] = useState<PublicFormState>(loadDraft);
  const [stepIndex, setStepIndex] = useState(0);
  const [rodoConsent, setRodoConsent] = useState(false);
  const [rodoOpen, setRodoOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(() => form.objectLocationUrl !== "");
  const [loading, setLoading] = useState(false);
  /** Retest runda 2 (R1): „Wysyłamy zgłoszenie… jeszcze ok. N s” — gdy front czeka na minimalny czas wypełniania. */
  const [sendingNote, setSendingNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [done, setDone] = useState<{ orderNumber: string; email: string } | null>(null);
  /** A6: adres z pinezki przy ręcznie wpisanym adresie — propozycja zamiast nadpisania. */
  const [geoAddress, setGeoAddress] = useState<{ address: string; city: string } | null>(null);

  // Wyszukiwarka firm po NIP (wykaz VAT MF) — trasa publiczna jest ostro limitowana, więc tylko na kliknięcie.
  const [company, setCompany] = useState<PublicCompanyData | null>(null);
  const [companyLoading, setCompanyLoading] = useState(false);
  const [companyMsg, setCompanyMsg] = useState<string | null>(null);

  /** Otwarcie formularza: znacznik antyspamowy, nazwa firmy i klauzula RODO (GET /public/order-intake/start). */
  const [start, setStart] = useState<(PublicOrderIntakeStart & { at: number }) | null>(null);
  const startRef = useRef<(PublicOrderIntakeStart & { at: number }) | null>(null);
  const honeypotRef = useRef<HTMLInputElement>(null);

  /**
   * Retest runda 3 (S1): formularz zablokowany po stronie serwera (administrator danych nie jest wybrany) — 503
   * `PUBLIC_FORM_UNAVAILABLE` z gotowym komunikatem i kontaktem do biura. Zamiast formularza: sam komunikat.
   */
  const [unavailable, setUnavailable] = useState<string | null>(null);

  const fetchStart = useCallback(async () => {
    let res;
    try {
      res = await startPublicOrderIntake();
    } catch (err) {
      if ((err as { code?: string }).code === "PUBLIC_FORM_UNAVAILABLE") {
        const raw = (err as { rawMessage?: string }).rawMessage ?? (err instanceof Error ? err.message : "");
        setUnavailable(raw || "Formularz jest chwilowo niedostępny — skontaktuj się z nami telefonicznie lub mailowo.");
      }
      throw err;
    }
    setUnavailable(null);
    const s = res.data ? { ...res.data, at: Date.now() } : null;
    startRef.current = s;
    setStart(s);
    return s;
  }, []);

  useEffect(() => {
    fetchStart().catch(() => {
      /* bez znacznika formularz da się wypełnić — spróbujemy ponownie przy wysyłce */
    });
  }, [fetchStart]);

  // Szkic w przeglądarce: wypełniony w połowie formularz przetrwa odświeżenie i powrót po godzinie.
  useEffect(() => {
    try {
      if (JSON.stringify(form) === JSON.stringify(EMPTY)) localStorage.removeItem(DRAFT_KEY);
      else localStorage.setItem(DRAFT_KEY, JSON.stringify(form));
    } catch {
      /* pełna albo niedostępna pamięć — bez szkicu */
    }
  }, [form]);

  const step = STEPS[stepIndex];
  const companyName = start?.company.name || "Alfa Group";
  const phone = start?.company.phone || null;
  const officeEmail = start?.company.email || null;
  // Retest P6: pracownik zalogowany w CRM, który otworzył adres dla klientów — informacja i odnośnik do formularza wewnętrznego.
  const { user } = useAuth();
  const isFirm = form.customerType === "firma";
  const nipReady = validateNIP(form.payerNip);
  // Retest runda 2 (R6): „zadzwoń” tylko z numerem; bez telefonu i e-maila — samo „spróbuj ponownie za chwilę”.
  const contactTail = phone && officeEmail ? ` albo zadzwoń: ${phone} lub napisz: ${officeEmail}` : phone ? ` albo zadzwoń: ${phone}` : officeEmail ? ` albo napisz: ${officeEmail}` : "";
  const genericError = `Nie udało się wysłać zgłoszenia — spróbuj ponownie za chwilę${contactTail}. Wpisane dane zostają w formularzu.`;
  const maxLinks = start?.maxLinksInNotes ?? MAX_LINKS_IN_NOTES;

  const set = <K extends keyof PublicFormState>(key: K, value: PublicFormState[K]) => {
    // Poprawka pola z błędem gasi i komunikat przy polu, i baner nad formularzem.
    // Retest P8: zmiana „firma / osoba prywatna” zmienia zestaw pól — stary komunikat (np. o NIP-ie) nie ma sensu.
    if (problem?.field === key || key === "customerType") {
      setProblem(null);
      setError(null);
    }
    setForm((prev) => ({ ...prev, [key]: value }));
  };
  const text =
    (key: keyof PublicFormState) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      set(key, e.target.value as never);
  const inv = (k: Field) => (problem?.field === k ? " zdw-invalid" : "");
  const ariaInv = (k: Field) => (problem?.field === k ? true : undefined);
  const msgOf = (k: Field) => (problem?.field === k ? problem.message : null);
  const msg = (k: Field) =>
    msgOf(k) ? (
      <p className="zdw-field-error" role="alert" id={`zdw-${k}-error`} data-testid={`zdw-field-error-${k}`}>
        {msgOf(k)}
      </p>
    ) : null;
  const describedBy = (k: Field, hint?: string) => [problem?.field === k ? `zdw-${k}-error` : null, hint].filter(Boolean).join(" ") || undefined;

  const scrollToTop = () => window.scrollTo({ top: 0, behavior: "smooth" });

  const showProblem = (p: Problem) => {
    setError(p.message);
    setProblem(p);
    const target = FIELD_STEP[p.field];
    const idx = STEPS.findIndex((s) => s.id === target);
    if (idx >= 0 && idx !== stepIndex) setStepIndex(idx);
    if (p.field === "contactPerson" || p.field === "contactPhone" || p.field === "contactEmail") set("sameContact", false);
    window.setTimeout(() => {
      const el = document.getElementById(`zdw-${p.field}`);
      if (el) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        (el as HTMLInputElement).focus?.();
      } else scrollToTop();
    }, 80);
  };

  const handleCompanyLookup = async () => {
    if (!nipReady || companyLoading) return;
    setCompanyLoading(true);
    setCompany(null);
    setCompanyMsg(null);
    try {
      const res = await lookupPublicCompanyByNip(normalizeNIP(form.payerNip));
      if (res.data?.found && res.data.company) {
        const found = res.data.company;
        setCompany(found);
        if (found.name) set("payerName", found.name);
      } else {
        setCompanyMsg("Nie znaleźliśmy firmy o tym NIP w wykazie podatników VAT — wpisz nazwę ręcznie.");
      }
    } catch (err) {
      setCompanyMsg(err instanceof Error ? err.message : "Nie udało się pobrać danych firmy — wpisz nazwę ręcznie.");
    } finally {
      setCompanyLoading(false);
    }
  };

  const goNext = () => {
    const p = validateStepFields(step.id, form, rodoConsent, maxLinks);
    if (p) return showProblem(p);
    setError(null);
    setProblem(null);
    setStepIndex((i) => Math.min(i + 1, STEPS.length - 1));
    scrollToTop();
  };
  const goBack = () => {
    setError(null);
    setProblem(null);
    setStepIndex((i) => Math.max(0, i - 1));
    scrollToTop();
  };
  const goTo = (id: StepId) => {
    setError(null);
    setProblem(null);
    setStepIndex(STEPS.findIndex((s) => s.id === id));
    scrollToTop();
  };

  /** Retest runda 2 (R1): czekanie z widocznym „Wysyłamy zgłoszenie…” (klient wie, że coś się dzieje). */
  const waitWithNote = async (ms: number) => {
    const end = Date.now() + ms;
    for (let left = ms; left > 0; left = end - Date.now()) {
      setSendingNote(`Wysyłamy zgłoszenie… to potrwa jeszcze ok. ${Math.ceil(left / 1000)} s — nie zamykaj strony.`);
      await sleep(Math.min(1_000, left));
    }
  };

  /**
   * Ważny znacznik: pobrany niedawno (zapas 1 h przed końcem ważności), a jeśli świeży — odczekany minimalny czas.
   * Powrót po nocy (znacznik wygasły albo bliski wygaśnięcia): po cichu nowy znacznik — wpisane dane zostają.
   */
  const freshToken = async (forceNew = false) => {
    let s = startRef.current;
    if (forceNew || !s || Date.now() - s.at > s.tokenTtlMs - 3_600_000) s = await fetchStart();
    if (!s) throw new Error("no-token");
    await waitWithNote(s.at + MIN_WAIT_MS - Date.now());
    return s;
  };

  const buildPayload = (s: PublicOrderIntakeStart): PublicOrderIntakeInput => {
    // A8: siedziba z wykazu VAT tylko, gdy dotyczy wpisanego NIP-u (dla NOWEGO kontrahenta).
    const reg = isFirm && company && normalizeNIP(company.nip ?? "") === normalizeNIP(form.payerNip) ? company : null;
    const services = form.isCameraInstallation || form.videoReception;
    return {
      customerType: form.customerType,
      requesterName: form.requesterName.trim(),
      requesterPhone: form.requesterPhone.trim(),
      requesterEmail: form.requesterEmail.trim(),
      payerName: isFirm ? form.payerName.trim() : form.requesterName.trim(),
      payerNip: isFirm ? normalizeNIP(form.payerNip) : "",
      payerInvoiceEmail: (form.payerInvoiceEmail.trim() || (isFirm ? "" : form.requesterEmail.trim())) || undefined,
      objectName: form.objectName.trim(),
      objectKind: form.objectKind || undefined,
      objectAddress: form.objectAddress.trim() || undefined,
      objectCity: form.objectCity.trim(),
      objectLocationUrl: form.objectLocationUrl || undefined,
      contactPerson: form.sameContact ? form.requesterName.trim() : form.contactPerson.trim(),
      contactPhone: form.sameContact ? form.requesterPhone.trim() : form.contactPhone.trim(),
      contactEmail: (form.sameContact ? form.requesterEmail.trim() : form.contactEmail.trim()) || undefined,
      isCameraInstallation: form.isCameraInstallation,
      cameraCount: form.isCameraInstallation ? numberFieldValue(form.cameraCount) : undefined,
      videoReception: form.videoReception,
      interventionGroup: form.interventionGroup,
      serviceStartDate: (services || form.interventionGroup ? form.serviceStartDate : "") || undefined,
      notes: form.notes.trim() || undefined,
      contractorAddress: reg?.address || undefined,
      contractorCity: reg?.city || undefined,
      contractorPostalCode: reg?.postalCode || undefined,
      formToken: s.token,
      website: honeypotRef.current?.value ?? "",
      rodoConsent,
      rodoVersion: s.rodo.version,
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step.id !== "summary") return goNext();
    // „Wyślij” sprawdza wszystkie kroki — błąd z wcześniejszego przenosi do niego.
    for (const s of STEPS) {
      const p = validateStepFields(s.id, form, rodoConsent, maxLinks);
      if (p) return showProblem(p);
    }
    setError(null);
    setProblem(null);
    setLoading(true);
    try {
      /*
       * Retest runda 2 (R1): najwyżej po JEDNEJ cichej ponownej próbie z każdego powodu:
       *  - 425 „za wcześnie” → czekamy `retryAfterSeconds` i wysyłamy TYM SAMYM znacznikiem (czas liczy się od jego wydania);
       *  - 400 ogólna odmowa → nowy znacznik (np. zużyty / wygasły) i ponowienie.
       */
      let s = await freshToken();
      let retriedEarly = false;
      let retriedRejected = false;
      for (;;) {
        try {
          const res = await submitPublicOrderIntake(buildPayload(s));
          try {
            localStorage.removeItem(DRAFT_KEY);
          } catch {
            /* ignore */
          }
          setDone({ orderNumber: res.data?.orderNumber ?? "", email: form.requesterEmail.trim() });
          scrollToTop();
          return;
        } catch (err) {
          const code = (err as { code?: string }).code;
          if (code === "PUBLIC_INTAKE_TOO_EARLY" && !retriedEarly) {
            retriedEarly = true;
            const sec = Number(apiErrorBody(err)?.retryAfterSeconds);
            await waitWithNote(Math.min(Number.isFinite(sec) && sec > 0 ? sec * 1000 : MIN_WAIT_MS, MAX_RETRY_WAIT_MS) + 500);
            continue;
          }
          // Odmowa antyspamowa bywa skutkiem starego znacznika (np. drugi raz ten sam) — jedna cicha próba z nowym.
          if (code === "PUBLIC_INTAKE_REJECTED" && !retriedRejected && (err as { status?: number }).status === 400) {
            retriedRejected = true;
            s = await freshToken(true);
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      const code = (err as { code?: string }).code;
      const raw = (err as { rawMessage?: string }).rawMessage ?? (err instanceof Error ? err.message : "");
      if (code === "PUBLIC_FORM_UNAVAILABLE") {
        setUnavailable(raw || "Formularz jest chwilowo niedostępny — skontaktuj się z nami telefonicznie lub mailowo.");
        scrollToTop();
      } else if (code === "RODO_CONSENT_REQUIRED") {
        showProblem({ field: "rodoConsent", message: raw });
      } else if ((err as { status?: number }).status === 429 && raw) {
        // Retest P3: odmowa z limitu — serwer podaje telefon i e-mail biura (droga wyjścia), dane zostają.
        setError(`${raw} Wpisane dane zostają w formularzu.`);
      } else if (code === "PUBLIC_INTAKE_REJECTED" || code === "PUBLIC_INTAKE_TOO_EARLY" || (err instanceof Error && err.message === "no-token") || !raw) {
        setError(genericError);
      } else {
        const hit = SERVER_LABEL_FIELD.find(([re]) => re.test(raw));
        if (hit) showProblem({ field: hit[1], message: raw });
        else setError((err as { status?: number }).status && (err as { status: number }).status >= 500 ? genericError : raw);
      }
    } finally {
      setLoading(false);
      setSendingNote(null);
    }
  };

  const startAnother = () => {
    setForm({ ...EMPTY, customerType: form.customerType });
    setRodoConsent(false);
    setRodoOpen(false);
    setMapOpen(false);
    setCompany(null);
    setCompanyMsg(null);
    setStepIndex(0);
    setDone(null);
    fetchStart().catch(() => undefined);
    scrollToTop();
  };

  const header = (
    <div className="zdw-header">
      <img className="zdw-logo" src={LOGO_URL} alt={companyName} />
      <div className="zdw-titlewrap">
        <h1 className="zdw-title">Zgłoszenie usługi ochrony</h1>
        <p className="zdw-sub">{companyName}</p>
      </div>
    </div>
  );

  if (unavailable && !done) {
    return (
      <div className="zdw-page">
        <div className="zdw-wrap">
          {header}
          <div className="zdw-card" role="alert" data-testid="zdw-unavailable">
            <h1 className="zdw-step-title" style={{ marginBottom: 8, textAlign: "left" }}>Formularz chwilowo niedostępny</h1>
            <p>{unavailable}</p>
          </div>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="zdw-page">
        <div className="zdw-wrap">
          {header}
          <div className="zdw-card zdw-done" data-testid="zdw-done">
            <div className="zdw-done-ring">
              <svg width="42" height="42" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path className="zdw-check" d="M5 13l4 4L19 7" stroke="#4ade80" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <h1>Dziękujemy — zgłoszenie przyjęte</h1>
            <p>
              Numer zgłoszenia: <strong data-testid="zdw-order-number">{done.orderNumber}</strong>
            </p>
            <div className="zdw-next">
              <h2>Co dalej?</h2>
              <ol>
                <li>Twoje zgłoszenie trafiło do naszego biura.</li>
                <li>
                  Oddzwonimy albo odpiszemy{done.email ? <> na adres <strong>{done.email}</strong></> : null}, żeby
                  dopytać o szczegóły, ustalić termin i przygotować ofertę.
                </li>
                <li>Niczego nie płacisz i niczego nie podpisujesz, dopóki nie zaakceptujesz oferty.</li>
              </ol>
              <p className="zdw-next-note">
                Zachowaj numer zgłoszenia — przyda się w rozmowie z nami.
                {phone ? <> Pilna sprawa? Zadzwoń: <a href={`tel:${phone.replace(/[^\d+]/g, "")}`}>{phone}</a>.</> : null}
              </p>
            </div>
            <button type="button" className="zdw-btn zdw-btn-ghost" onClick={startAnother} data-testid="zdw-another">
              Wyślij kolejne zgłoszenie
            </button>
          </div>
        </div>
      </div>
    );
  }

  const progress = ((stepIndex + 1) / STEPS.length) * 100;
  const needsList = [
    form.isCameraInstallation ? `Monitoring z montażem kamer${form.cameraCount.trim() ? ` (ok. ${form.cameraCount.trim()} szt.)` : ""}` : "",
    form.videoReception ? "Wideorecepcja" : "",
    form.interventionGroup ? "Dojazd grupy interwencyjnej" : "",
  ].filter(Boolean);
  const summaryGroups: { step: StepId; title: string; rows: [string, string][] }[] = [
    {
      step: "who",
      title: "Kto zgłasza",
      rows: [
        ["Zgłaszam jako", isFirm ? "Firma" : "Osoba prywatna"],
        ...(isFirm ? ([["Firma", form.payerName], ["NIP", autoFormatNIP(form.payerNip)]] as [string, string][]) : []),
        ["Imię i nazwisko", form.requesterName],
        ["Telefon", form.requesterPhone],
        ["E-mail", form.requesterEmail],
        ["E-mail do faktur", form.payerInvoiceEmail || (isFirm ? "" : "jak wyżej")],
      ],
    },
    {
      step: "object",
      title: "Gdzie",
      rows: [
        ["Nazwa miejsca", form.objectName],
        ["Rodzaj", form.objectKind],
        ["Adres", [form.objectAddress, form.objectCity].filter(Boolean).join(", ")],
        ["Na mapie", form.objectLocationUrl ? "zaznaczone" : "nie zaznaczono"],
        ["Kontakt na miejscu", form.sameContact ? "ja (jak wyżej)" : [form.contactPerson, form.contactPhone, form.contactEmail].filter(Boolean).join(" · ")],
      ],
    },
    {
      step: "needs",
      title: "Czego potrzebujesz",
      rows: [
        ["Usługi", needsList.join(", ") || "jeszcze nie wiem — opisuję w uwagach"],
        ["Od kiedy", plDate(form.serviceStartDate)],
        ["Uwagi", form.notes.length > 200 ? `${form.notes.slice(0, 200)}…` : form.notes],
      ],
    },
  ];

  // Funkcja (nie komponent) — komponent zdefiniowany w renderze montowałby się od nowa i gubił fokus.
  const serviceOption = (k: "isCameraInstallation" | "videoReception" | "interventionGroup", title: string, desc: string) => (
    <label className={`zdw-option${form[k] ? " on" : ""}`} data-testid={`zdw-need-${k}`}>
      <input type="checkbox" checked={form[k]} onChange={(e) => set(k, e.target.checked)} />
      <span>
        <strong>{title}</strong>
        <small>{desc}</small>
      </span>
    </label>
  );

  return (
    <div className="zdw-page">
      <div className="zdw-wrap">
        {header}
        <p className="zdw-intro" data-testid="zdw-intro">
          Opisz, czego potrzebujesz — to zajmie około 3 minut. Nie musisz znać cen ani szczegółów technicznych. Po
          wysłaniu dostaniesz numer zgłoszenia, a my oddzwonimy albo odpiszemy mailem, żeby wszystko ustalić i
          przygotować ofertę.
          {phone ? (
            <>
              {" "}Wolisz porozmawiać? Zadzwoń: <a href={`tel:${phone.replace(/[^\d+]/g, "")}`}>{phone}</a>.
            </>
          ) : null}
        </p>

        {user && user.role !== "technik" && (
          <div className="zdw-staff" role="note" data-testid="zdw-staff-note">
            <strong>Jesteś zalogowany w CRM — to formularz dla klientów</strong> (bez kwot, z limitem zgłoszeń i ochroną
            przed spamem). Zlecenie przyjmowane w biurze wpisz w{" "}
            <a href="/orders/formularz/pelny-ekran" data-testid="zdw-staff-internal-link">
              formularzu wewnętrznym
            </a>
            .
          </div>
        )}

        <div className="zdw-card">
          <div style={{ marginBottom: 22 }}>
            <div className="zdw-prog-head">
              <span className="zdw-kicker">
                Krok {stepIndex + 1} z {STEPS.length}
              </span>
              <span className="zdw-step-title">{step.title}</span>
            </div>
            <div className="zdw-track" aria-hidden>
              <div className="zdw-fill" style={{ width: `${progress}%` }} />
            </div>
            <p className="zdw-lead">{step.lead}</p>
          </div>

          {error && (
            <div className="zdw-error" role="alert" style={{ marginBottom: 20 }} data-testid="zdw-error">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="zdw-form" noValidate>
            <div key={step.id} className="zdw-step zdw-form">
              {step.id === "who" && (
                <>
                  <div>
                    <span className="zdw-label" id="zdw-customerType-label">Zgłaszam jako</span>
                    <div className="zdw-seg zdw-seg-wide" role="radiogroup" aria-labelledby="zdw-customerType-label" id="zdw-customerType">
                      {(["firma", "osoba"] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          role="radio"
                          aria-checked={form.customerType === t}
                          className={`zdw-seg-btn${form.customerType === t ? " on" : ""}`}
                          onClick={() => set("customerType", t)}
                          data-testid={`zdw-customer-${t}`}
                        >
                          {t === "firma" ? "Firma" : "Osoba prywatna"}
                        </button>
                      ))}
                    </div>
                  </div>

                  {isFirm && (
                    <div className="zdw-grid2">
                      <div>
                        <label className="zdw-label" htmlFor="zdw-payerNip">
                          NIP firmy <span className="zdw-req">*</span>
                        </label>
                        <div className="zdw-lookup">
                          <input
                            id="zdw-payerNip"
                            className={"zdw-input" + inv("payerNip")}
                            aria-invalid={ariaInv("payerNip")}
                            aria-describedby={describedBy("payerNip")}
                            value={autoFormatNIP(form.payerNip)}
                            onChange={(e) => {
                              set("payerNip", normalizeNIP(e.target.value));
                              setCompany(null);
                              setCompanyMsg(null);
                            }}
                            placeholder="123-456-78-90"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={13}
                          />
                          <button
                            type="button"
                            className="zdw-lookup-btn"
                            onClick={handleCompanyLookup}
                            disabled={!nipReady || companyLoading}
                            title="Pobierz nazwę firmy z wykazu podatników VAT"
                          >
                            {companyLoading ? "Szukam…" : "Pobierz dane"}
                          </button>
                        </div>
                        {msg("payerNip")}
                        {company && (
                          <p className="zdw-lookup-note">
                            {[company.address, [company.postalCode, company.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")} — dane z
                            wykazu podatników VAT.
                          </p>
                        )}
                        {companyMsg && <p className="zdw-lookup-note warn">{companyMsg}</p>}
                      </div>
                      <div>
                        <label className="zdw-label" htmlFor="zdw-payerName">
                          Nazwa firmy <span className="zdw-req">*</span>
                        </label>
                        <input
                          id="zdw-payerName"
                          className={"zdw-input" + inv("payerName")}
                          aria-invalid={ariaInv("payerName")}
                          aria-describedby={describedBy("payerName")}
                          value={form.payerName}
                          onChange={text("payerName")}
                          autoComplete="organization"
                          maxLength={FIELD_MAX.NAME}
                        />
                        {msg("payerName")}
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="zdw-label" htmlFor="zdw-requesterName">
                      Imię i nazwisko <span className="zdw-req">*</span>
                    </label>
                    <input
                      id="zdw-requesterName"
                      className={"zdw-input" + inv("requesterName")}
                      aria-invalid={ariaInv("requesterName")}
                      aria-describedby={describedBy("requesterName")}
                      value={form.requesterName}
                      onChange={text("requesterName")}
                      autoComplete="name"
                      maxLength={FIELD_MAX.NAME}
                    />
                    {msg("requesterName")}
                  </div>
                  <div className="zdw-grid2">
                    <div>
                      <label className="zdw-label" htmlFor="zdw-requesterPhone">
                        Telefon <span className="zdw-req">*</span>
                      </label>
                      <input
                        id="zdw-requesterPhone"
                        className={"zdw-input" + inv("requesterPhone")}
                        aria-invalid={ariaInv("requesterPhone")}
                        aria-describedby={describedBy("requesterPhone")}
                        type="tel"
                        value={form.requesterPhone}
                        onChange={text("requesterPhone")}
                        autoComplete="tel"
                        maxLength={FIELD_MAX.PHONE}
                      />
                      {msg("requesterPhone")}
                    </div>
                    <div>
                      <label className="zdw-label" htmlFor="zdw-requesterEmail">
                        E-mail <span className="zdw-req">*</span>
                      </label>
                      <input
                        id="zdw-requesterEmail"
                        className={"zdw-input" + inv("requesterEmail")}
                        aria-invalid={ariaInv("requesterEmail")}
                        aria-describedby={describedBy("requesterEmail")}
                        type="email"
                        value={form.requesterEmail}
                        onChange={text("requesterEmail")}
                        autoComplete="email"
                        maxLength={FIELD_MAX.EMAIL}
                      />
                      {msg("requesterEmail")}
                    </div>
                  </div>
                  <div>
                    <label className="zdw-label" htmlFor="zdw-payerInvoiceEmail">
                      E-mail do faktur {isFirm ? <span className="zdw-req">*</span> : <span className="zdw-opt">(jeśli inny niż powyżej)</span>}
                    </label>
                    <input
                      id="zdw-payerInvoiceEmail"
                      className={"zdw-input" + inv("payerInvoiceEmail")}
                      aria-invalid={ariaInv("payerInvoiceEmail")}
                      aria-describedby={describedBy("payerInvoiceEmail")}
                      type="email"
                      value={form.payerInvoiceEmail}
                      onChange={text("payerInvoiceEmail")}
                      placeholder={isFirm ? "np. faktury@firma.pl" : ""}
                      maxLength={FIELD_MAX.EMAIL}
                    />
                    {msg("payerInvoiceEmail")}
                  </div>
                </>
              )}

              {step.id === "object" && (
                <>
                  <div>
                    <label className="zdw-label" htmlFor="zdw-objectName">
                      Nazwa miejsca <span className="zdw-req">*</span>
                    </label>
                    <input
                      id="zdw-objectName"
                      className={"zdw-input" + inv("objectName")}
                      aria-invalid={ariaInv("objectName")}
                      aria-describedby={describedBy("objectName", "zdw-objectName-hint")}
                      value={form.objectName}
                      onChange={text("objectName")}
                      placeholder="np. Magazyn Radom, Sklep przy Długiej, Dom"
                      maxLength={FIELD_MAX.NAME}
                    />
                    <p className="zdw-hint" id="zdw-objectName-hint">Tak będziemy nazywać to miejsce w rozmowach i dokumentach.</p>
                    {msg("objectName")}
                  </div>
                  <div className="zdw-grid2">
                    <div>
                      <label className="zdw-label" htmlFor="zdw-objectAddress">
                        Ulica i numer <span className="zdw-req">*</span>
                      </label>
                      <input
                        id="zdw-objectAddress"
                        className={"zdw-input" + inv("objectAddress")}
                        aria-invalid={ariaInv("objectAddress")}
                        aria-describedby={describedBy("objectAddress")}
                        value={form.objectAddress}
                        onChange={text("objectAddress")}
                        placeholder="np. ul. Długa 5"
                        autoComplete="street-address"
                        maxLength={FIELD_MAX.ADDRESS}
                      />
                      {msg("objectAddress")}
                    </div>
                    <div>
                      <label className="zdw-label" htmlFor="zdw-objectCity">
                        Miejscowość <span className="zdw-req">*</span>
                      </label>
                      <input
                        id="zdw-objectCity"
                        className={"zdw-input" + inv("objectCity")}
                        aria-invalid={ariaInv("objectCity")}
                        aria-describedby={describedBy("objectCity")}
                        value={form.objectCity}
                        onChange={text("objectCity")}
                        autoComplete="address-level2"
                        maxLength={FIELD_MAX.SHORT}
                      />
                      {msg("objectCity")}
                    </div>
                  </div>
                  <div>
                    <label className="zdw-label" htmlFor="zdw-objectKind">
                      Rodzaj miejsca <span className="zdw-opt">(opcjonalnie)</span>
                    </label>
                    <select id="zdw-objectKind" className="zdw-select" value={form.objectKind} onChange={text("objectKind")}>
                      <option value="">— wybierz —</option>
                      {OBJECT_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {kind}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    {!mapOpen ? (
                      <button type="button" className="zdw-linkbtn" onClick={() => setMapOpen(true)} data-testid="zdw-map-open">
                        Wskaż miejsce na mapie (opcjonalnie — pomoże technikowi trafić)
                      </button>
                    ) : (
                      <>
                        <p className="zdw-help" data-testid="zdw-location-help">
                          Opcjonalnie: kliknij miejsce na mapie, wklej link z Map Google (Udostępnij → Kopiuj link) albo współrzędne. Nie musisz — wystarczy adres powyżej.
                        </p>
                        <LocationPicker
                          variant="dark"
                          acceptCommaDecimals
                          value={form.objectLocationUrl}
                          initialAddress={[form.objectAddress, form.objectCity].filter(Boolean).join(", ")}
                          onChange={(url) => set("objectLocationUrl", url)}
                          onAddress={(address, city) => {
                            // A6: pinezka wypełnia tylko puste pola adresu — wpisany adres nie znika bez pytania.
                            const curA = form.objectAddress.trim();
                            const curC = form.objectCity.trim();
                            if ((!curA || curA === address) && (!curC || curC === city)) {
                              setForm((prev) => ({ ...prev, objectAddress: address || prev.objectAddress, objectCity: city || prev.objectCity }));
                              setGeoAddress(null);
                            } else {
                              setGeoAddress({ address, city });
                            }
                          }}
                        />
                        {msg("objectLocationUrl")}
                        {(() => {
                          // Retest runda 3 (S3): punkt poza Polską — najpewniej zamieniona kolejność współrzędnych.
                          const p = form.objectLocationUrl ? parseCoords(form.objectLocationUrl) : null;
                          return p && outsidePoland(p) ? (
                            <p className="zdw-help" role="note" data-testid="zdw-location-outside">
                              Zaznaczone miejsce leży poza Polską. Jeśli to pomyłka, sprawdź kolejność współrzędnych: najpierw
                              szerokość (ok. 49–55), potem długość (ok. 14–24).
                            </p>
                          ) : null;
                        })()}
                        {geoAddress && (
                          <div className="zdw-geo" data-testid="zdw-geo-address">
                            <span>
                              Adres z mapy: <strong>{[geoAddress.address, geoAddress.city].filter(Boolean).join(", ")}</strong> — wpisany: „
                              {[form.objectAddress, form.objectCity].filter(Boolean).join(", ")}”.
                            </span>
                            <button
                              type="button"
                              className="zdw-linkbtn"
                              onClick={() => {
                                setForm((prev) => ({ ...prev, objectAddress: geoAddress.address, objectCity: geoAddress.city }));
                                setGeoAddress(null);
                              }}
                            >
                              Użyj adresu z mapy
                            </button>
                            <button type="button" className="zdw-linkbtn" onClick={() => setGeoAddress(null)}>
                              Zostaw mój
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <div className="zdw-section">Kontakt na miejscu</div>
                  <label className="zdw-checkrow" data-testid="zdw-same-contact">
                    <input type="checkbox" checked={form.sameContact} onChange={(e) => set("sameContact", e.target.checked)} />
                    <span>Na miejscu kontaktujcie się ze mną (dane jak w kroku 1)</span>
                  </label>
                  {!form.sameContact && (
                    <>
                      <div>
                        <label className="zdw-label" htmlFor="zdw-contactPerson">
                          Osoba na miejscu <span className="zdw-req">*</span>
                        </label>
                        <input
                          id="zdw-contactPerson"
                          className={"zdw-input" + inv("contactPerson")}
                          aria-invalid={ariaInv("contactPerson")}
                          aria-describedby={describedBy("contactPerson")}
                          value={form.contactPerson}
                          onChange={text("contactPerson")}
                          maxLength={FIELD_MAX.NAME}
                        />
                        {msg("contactPerson")}
                      </div>
                      <div className="zdw-grid2">
                        <div>
                          <label className="zdw-label" htmlFor="zdw-contactPhone">
                            Telefon <span className="zdw-req">*</span>
                          </label>
                          <input
                            id="zdw-contactPhone"
                            className={"zdw-input" + inv("contactPhone")}
                            aria-invalid={ariaInv("contactPhone")}
                            aria-describedby={describedBy("contactPhone")}
                            type="tel"
                            value={form.contactPhone}
                            onChange={text("contactPhone")}
                            maxLength={FIELD_MAX.PHONE}
                          />
                          {msg("contactPhone")}
                        </div>
                        <div>
                          <label className="zdw-label" htmlFor="zdw-contactEmail">
                            E-mail <span className="zdw-opt">(opcjonalnie)</span>
                          </label>
                          <input
                            id="zdw-contactEmail"
                            className={"zdw-input" + inv("contactEmail")}
                            aria-invalid={ariaInv("contactEmail")}
                            aria-describedby={describedBy("contactEmail")}
                            type="email"
                            value={form.contactEmail}
                            onChange={text("contactEmail")}
                            maxLength={FIELD_MAX.EMAIL}
                          />
                          {msg("contactEmail")}
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}

              {step.id === "needs" && (
                <>
                  <div className="zdw-options" role="group" aria-label="Usługi">
                    {serviceOption("isCameraInstallation", "Monitoring z montażem kamer", "Dobierzemy i zamontujemy kamery, a obraz będzie obserwować nasze centrum monitoringu.")}
                    {form.isCameraInstallation && (
                      <div className="zdw-suboption">
                        <label className="zdw-label" htmlFor="zdw-cameraCount">
                          Ile kamer, mniej więcej? <span className="zdw-opt">(jeśli nie wiesz — zostaw puste, doradzimy)</span>
                        </label>
                        <DecimalField
                          variant="plain"
                          id="zdw-cameraCount"
                          className={"zdw-input zdw-input-short" + inv("cameraCount")}
                          errorClassName="zdw-field-error"
                          rules={COUNT_RULES}
                          integer
                          error={msgOf("cameraCount")}
                          value={form.cameraCount}
                          onChange={(v) => set("cameraCount", v)}
                          aria-label="Ile kamer, mniej więcej"
                        />
                      </div>
                    )}
                    {serviceOption("videoReception", "Wideorecepcja", "Zdalna recepcja: nasz operator przez kamerę i głośnik obsługuje osoby przy wejściu.")}
                    {serviceOption("interventionGroup", "Dojazd grupy interwencyjnej", "Gdy na obiekcie dzieje się coś niepokojącego, przyjeżdża patrol ochrony.")}
                  </div>
                  <p className="zdw-hint">Nie wiesz, co wybrać? Nie zaznaczaj nic i opisz sytuację w uwagach — doradzimy.</p>

                  <div>
                    <label className="zdw-label" htmlFor="zdw-serviceStartDate">
                      Od kiedy usługa ma działać? {form.isCameraInstallation || form.videoReception ? <span className="zdw-req">*</span> : <span className="zdw-opt">(opcjonalnie)</span>}
                    </label>
                    <input
                      id="zdw-serviceStartDate"
                      className={"zdw-input zdw-input-short" + inv("serviceStartDate")}
                      aria-invalid={ariaInv("serviceStartDate")}
                      aria-describedby={describedBy("serviceStartDate", "zdw-serviceStartDate-hint")}
                      type="date"
                      value={form.serviceStartDate}
                      onChange={text("serviceStartDate")}
                    />
                    <p className="zdw-hint" id="zdw-serviceStartDate-hint">Orientacyjnie — dokładny termin ustalimy razem.</p>
                    {msg("serviceStartDate")}
                  </div>
                  <div>
                    <label className="zdw-label" htmlFor="zdw-notes">
                      Uwagi <span className="zdw-opt">(opcjonalnie)</span>
                    </label>
                    <textarea
                      id="zdw-notes"
                      className={"zdw-textarea" + inv("notes")}
                      aria-invalid={ariaInv("notes")}
                      aria-describedby={describedBy("notes")}
                      value={form.notes}
                      onChange={text("notes")}
                      maxLength={FIELD_MAX.NOTES}
                      placeholder="Np. co chcesz chronić, godziny pracy, czy na miejscu jest internet, najlepsza pora na telefon."
                    />
                    {msg("notes")}
                  </div>
                </>
              )}

              {step.id === "summary" && (
                <>
                  <div className="zdw-summary" data-testid="zdw-summary">
                    {summaryGroups.map((g) => (
                      <div key={g.step} className="zdw-summary-group">
                        <div className="zdw-summary-head">
                          <span>{g.title}</span>
                          <button type="button" className="zdw-linkbtn" onClick={() => goTo(g.step)} data-testid={`zdw-summary-edit-${g.step}`}>
                            Zmień
                          </button>
                        </div>
                        <dl>
                          {g.rows.map(([label, value]) => (
                            <div key={label} className="zdw-summary-row">
                              <dt>{label}</dt>
                              <dd>{value || "—"}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    ))}
                  </div>

                  <div className={"zdw-rodo" + (problem?.field === "rodoConsent" ? " zdw-rodo-invalid" : "")} data-testid="zdw-rodo">
                    <label className="zdw-checkrow">
                      <input
                        id="zdw-rodoConsent"
                        type="checkbox"
                        checked={rodoConsent}
                        aria-invalid={ariaInv("rodoConsent")}
                        aria-describedby={describedBy("rodoConsent")}
                        onChange={(e) => {
                          setRodoConsent(e.target.checked);
                          if (e.target.checked && problem?.field === "rodoConsent") {
                            setProblem(null);
                            setError(null);
                          }
                        }}
                        data-testid="zdw-rodo-consent"
                      />
                      <span>
                        Zapoznałem(-am) się z informacją o przetwarzaniu danych osobowych przez {companyName.replace(/\.+$/, "")}.{" "}
                        <span className="zdw-req">*</span>
                      </span>
                    </label>
                    <button
                      type="button"
                      className="zdw-linkbtn"
                      aria-expanded={rodoOpen}
                      aria-controls="zdw-rodo-text"
                      onClick={() => setRodoOpen((v) => !v)}
                      data-testid="zdw-rodo-toggle"
                    >
                      {rodoOpen ? "Zwiń treść" : "Pokaż pełną treść"}
                    </button>
                    {rodoOpen && (
                      <div id="zdw-rodo-text" className="zdw-rodo-text" data-testid="zdw-rodo-text">
                        {start?.rodo.text ?? "Nie udało się wczytać treści — odśwież stronę albo zadzwoń do nas."}
                      </div>
                    )}
                    {msg("rodoConsent")}
                  </div>
                </>
              )}
            </div>

            {/* Pole-pułapka (antyspam): niewidoczne, poza kolejnością tabulacji i ukryte przed czytnikami ekranu.
                Poza blokiem kroku (`key={step.id}`) — inaczej przejście kroku montowałoby je od nowa i gubiło wartość. */}
            <div className="zdw-hp" aria-hidden="true">
              <label htmlFor="zdw-hp-field">Nie wypełniaj tego pola</label>
              {/* Hipoteza H1 (retest): nazwa bez „website/url” i znaczniki „ignoruj” menedżerów haseł/tożsamości — autouzupełnianie nie ma czego dopasować. */}
              <input
                ref={honeypotRef}
                id="zdw-hp-field"
                name="alfa_hp_ref_x"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                defaultValue=""
              />
            </div>

            <div className="zdw-nav">
              <button type="button" className="zdw-btn zdw-btn-ghost" onClick={goBack} disabled={stepIndex === 0}>
                Wstecz
              </button>
              {step.id === "summary" ? (
                <button key="submit" type="submit" className="zdw-btn zdw-btn-success" disabled={loading} data-testid="zdw-submit">
                  {loading ? "Wysyłamy zgłoszenie…" : "Wyślij zgłoszenie"}
                </button>
              ) : (
                <button key="next" type="button" className="zdw-btn zdw-btn-primary" onClick={goNext}>
                  Dalej
                </button>
              )}
            </div>
            {loading && sendingNote && (
              <p className="zdw-help" role="status" aria-live="polite" data-testid="zdw-sending" style={{ marginTop: 12 }}>
                {sendingNote}
              </p>
            )}
          </form>
        </div>
        <p className="zdw-foot">Pola oznaczone <span className="zdw-req">*</span> są wymagane.</p>
      </div>
    </div>
  );
}
