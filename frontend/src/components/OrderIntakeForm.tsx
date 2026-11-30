import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Card, CardContent } from "./ui/card";
import { Alert, AlertDescription } from "./ui/alert";
import {
  User,
  Phone,
  Mail,
  Building2,
  MapPin,
  Camera,
  Megaphone,
  Wallet,
  FileText,
  Calendar,
  Check,
  AlertCircle,
  Plus,
  HelpCircle,
  ChevronLeft,
  ChevronRight,
  Send,
  Handshake,
  ExternalLink,
  Search,
  Layers,
  Pencil,
  Trophy,
} from "lucide-react";
import {
  apiErrorBody,
  apiErrorCode,
  apiErrorMissing,
  apiErrorStatus,
  createOrder,
  getContractorCatalog,
  getObject,
  getObjectCatalog,
  getOrder,
  leadsApi,
  warningsOf,
  type CompanyData,
  type ContractorCatalogEntry,
  type LeadOrderPrefill,
  type LeadOrderPrefillOffer,
  type LeadWinInput,
  type ObjectCatalogItem,
  type ObjectServiceInput,
  type ObjectWithDetails,
  type Order,
  type OrderInput,
} from "@/lib/api";
import { usePerms } from "@/auth/permissions";
import { useAuth } from "@/auth/AuthProvider";
import { LeadPicker, type LeadRef } from "./sales/LeadPicker";
import { normalizeNIP, validateNIP } from "@/lib/nip";
import {
  FIELD_STEP,
  INVOICE_ISSUERS,
  NUMBER_RULES,
  OBJECT_KINDS,
  applyDefaultServiceStart,
  emptyIntakeState,
  fieldFromServerError,
  hasSubscriptionAmount,
  isValidEmail,
  servicesFromAnswers,
  startDateWarning,
  useOrderIntakeWizard,
  validateStep,
  validateSteps,
  withoutSubscriptionServices,
  type OrderIntakeFormState,
  type OrderIntakeStep,
  type StepValidation,
} from "@/lib/orderIntakeSteps";
import { AMOUNT_RULES, COUNT_RULES, MONTHS_RULES, SETUP_AMOUNT_RULES, numberFieldValue, numericTextToField } from "@/lib/numberField";
import { DecimalField } from "./DecimalField";
import { OrderMailPreviewDialog } from "./OrderMailPreviewDialog";
import { activeServiceFlagsOf, formatCurrency, installationTypeLabels, objectServiceLabels, statusLabels, todayIsoLocal } from "@/lib/utils";
import { FLAG_OF_SERVICE, abonamentLinesOf, useAmountsContextGuard, useOrderTargetScope } from "@/lib/orderTargetScope";
import { SERVICE_BY_KEY, type LeadKind, type ServiceKey } from "@/lib/serviceRegistry";
import { OrderTargetScopePanel } from "./OrderTargetScope";
import { LocationPicker } from "./LocationPicker";
import { NIPField } from "./NIPField";
import { WarningsList } from "./ui/warnings-list";
import { ObjectServicesEditor } from "./ObjectServicesEditor";

interface OrderIntakeFormProps {
  /** Wywoływane po utworzeniu zlecenia — pozwala odświeżyć listę zleceń. */
  onCreated?: () => void;
}

/** A1: tekst pola → liczba przez wspólny parser (przecinek, spacje); puste/niepoprawne → undefined (krok i tak blokuje). */
const num = (v: string): number | undefined => numberFieldValue(v);

/*
 * PREFILL Z SZANSY UZUPEŁNIA WYŁĄCZNIE PUSTE POLA. Formularz bywa zaczęty
 * (kreator trzyma szkic w localStorage), a szansa jest źródłem podpowiedzi,
 * nie prawdy — nadpisanie tego, co handlowiec zdążył wpisać, byłoby kradzieżą
 * jego pracy. Stąd dwie listy kluczy zamiast ślepego `{...form, ...prefill}`.
 */
type IntakeStrKey = {
  [K in keyof OrderIntakeFormState]: OrderIntakeFormState[K] extends string ? K : never;
}[keyof OrderIntakeFormState];

type IntakeBoolKey = {
  [K in keyof OrderIntakeFormState]: OrderIntakeFormState[K] extends boolean ? K : never;
}[keyof OrderIntakeFormState];

const PREFILL_TEXT_FIELDS: IntakeStrKey[] = [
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
  "monthlyAmount",
  // A5 (ankieta 2026-11-28): warunki z wybranej oferty szansy (ta sama funkcja co arkusz wygranej).
  "monthlyGi",
  "monthlyOfi",
  "contractLengthMonths",
  "rentalAmount",
  "rentalLengthMonths",
  // Migracja 0128 (D2): wdrożenie z wybranej oferty — pole, nie linia w uwagach.
  "setupAmount",
  "setupNote",
  "cameraCount",
  "vtoolsOfferNumber",
  "serviceStartDate",
  "notes",
];

/**
 * Odpowiedzi „Tak/Nie" prefill może tylko WŁĄCZYĆ. „Nie" jest w tym formularzu
 * wartością domyślną, a nie decyzją — ale odznaczone świadomie „Nie" też tak
 * wygląda, więc gaszenie flagi na podstawie szansy skasowałoby czyjś wybór.
 */
const PREFILL_FLAG_FIELDS: IntakeBoolKey[] = [
  "isCameraInstallation",
  "videoReception",
  "interventionGroup",
];

/** F2-3: pola obiektu z prefillu — przy rozszerzeniu z szansy zostają w kartotece, nie w polach „Nowego obiektu”. */
const OBJECT_PREFILL_FIELDS: ReadonlySet<IntakeStrKey> = new Set<IntakeStrKey>([
  "objectName",
  "objectKind",
  "objectAddress",
  "objectCity",
  "objectLocationUrl",
]);

/** Pola liczbowe prefillu — tekst z serwera („1850.5”) trafia do pola w zapisie polskim („1850,5”). */
const NUMERIC_PREFILL_FIELDS: ReadonlySet<IntakeStrKey> = new Set<IntakeStrKey>([
  "monthlyAmount",
  "monthlyGi",
  "monthlyOfi",
  "contractLengthMonths",
  "rentalAmount",
  "rentalLengthMonths",
  "setupAmount",
  "cameraCount",
]);

/** R3: warunki oferty podmieniane przy zmianie oferty („Podmień kwoty”) — puste w ofercie = puste w polu. */
const OFFER_TERMS_FIELDS: IntakeStrKey[] = [
  "monthlyAmount",
  "monthlyGi",
  "monthlyOfi",
  "contractLengthMonths",
  "rentalAmount",
  "rentalLengthMonths",
  "setupAmount",
  "setupNote",
  "cameraCount",
  "vtoolsOfferNumber",
];

/** `?leadId=` z adresu (dodatnia liczba całkowita) albo `null`. */
const urlLeadOf = (sp: URLSearchParams): number | null => {
  const raw = Number(sp.get("leadId"));
  return Number.isInteger(raw) && raw > 0 ? raw : null;
};

/** R4: pola formularza, które bramka wygranej może zgłosić jako brak (`missing` z WIN_MISSING) — z etykietą. */
const WIN_FIELD_LABELS: Partial<Record<keyof OrderIntakeFormState, string>> = {
  requesterName: "Osoba zlecająca",
  requesterPhone: "Telefon osoby zlecającej",
  requesterEmail: "E-mail osoby zlecającej",
  payerName: "Nazwa płatnika",
  payerNip: "NIP płatnika",
  payerInvoiceEmail: "Mail do faktur",
  objectName: "Nazwa obiektu",
  objectAddress: "Adres obiektu",
  objectKind: "Rodzaj obiektu",
  objectLocationUrl: "Pinezka obiektu",
  contactPerson: "Kontakt na obiekcie — osoba",
  contactPhone: "Kontakt na obiekcie — telefon",
  monthlyAmount: "Abonament",
  setupAmount: "Wdrożenie / montaż jednorazowo",
  cameraCount: "Liczba kamer",
  contractLengthMonths: "Długość kontraktu (mies.)",
  serviceStartDate: "Początek usługi",
};

const inputCls =
  "bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500";

/*
 * EKIPA F (decyzja właściciela 2026-11-27, docs/PIPELINE-LEADOW-DECYZJE.md pkt 3): formularz wewnętrzny umie też
 * ROZSZERZENIE USŁUGI NA ISTNIEJĄCYM OBIEKCIE. Tryb „expand” = obiekt z kartoteki (wąski słownik `/objects/catalog`
 * + NIP z `/contractors/catalog` — oba otwarte dla klucza „orders”, bez kwot), dane kontrahenta/obiektu tylko do
 * odczytu, a „Zakres po zmianie” liczy wspólny `useOrderTargetScope` — ten sam, co dialog „Nowe zlecenie”, więc
 * zapis wysyła identyczny payload (`createObject:false`, `objectId`, `objectServices` = stan docelowy).
 * Wersja publiczna (`PublicOrderForm`) tego trybu nie ma i nie może mieć (backend i tak odrzuca `objectId`).
 */
type IntakeMode = "new" | "expand";

/** Obiekt z kartoteki wybrany w trybie rozszerzenia (słownik bez kwot + NIP płatnika). */
interface ExpandObject {
  id: number;
  name: string;
  address: string | null;
  city: string | null;
  status: string;
  contractorId: number;
  contractorName: string;
  contractorNip: string;
}

/** Dane nowego kontrahenta z wykazu VAT (A8) — idą do `contractorAddress/City/PostalCode`. */
interface PayerRegistry {
  nip: string;
  address: string;
  city: string;
  postalCode: string;
  /** R5: skąd adres — „Wstaw dane” z wykazu VAT (`vat`) czy dane prospekta z szansy (`lead`); podpis pod NIP-em. */
  source?: "vat" | "lead";
}

/*
 * R1/R2/R7 (retest ankiety 2026-11-28): SZKIC = JEDEN REKORD. Dotąd pola (`orderIntakeDraft`) i kontekst
 * (`orderIntakeExpandDraft.lead`) były w dwóch kluczach zapisywanych w różnych chwilach — dwie karty albo kolejność
 * efektów rozjeżdżały je i szkic klienta A wracał pod szansą B (R2), „Wczytaj szkic” dociągał prefill innej szansy
 * (R1), a szkic przeżywał zmianę konta (R7). Teraz:
 *  - klucz = `orderIntakeDraft:v2:u<id użytkownika>:<lead<id> | bez-szansy>` — osobny szkic per szansa i osobny
 *    „bez szansy”, osobno dla każdego konta; formularz czyta WYŁĄCZNIE klucz swojego kontekstu, więc szkic innej
 *    szansy albo innego konta fizycznie nie może się wczytać;
 *  - rekord niesie pola RAZEM z kontekstem (szansa, tryb, obiekt, kwoty, wykaz VAT, oferta) i jest zapisywany jednym
 *    `setItem`; przy odczycie kontekst z rekordu musi zgadzać się z kluczem (inaczej rekord jest odrzucany);
 *  - kontekst zmienia się WYŁĄCZNIE w handlerach (wejście z adresu, picker, „Wczytaj szkic” / „Zacznij od nowa”,
 *    zapis) razem ze stanem formularza; odpowiedź prefillu dla innej szansy niż bieżący kontekst jest ignorowana;
 *  - stare klucze (`orderIntakeDraft`, `orderIntakeExpandDraft`) są usuwane bez wczytywania; wylogowanie czyści
 *    wszystkie szkice (`AuthProvider.logout`).
 */
const DRAFT_PREFIX = "orderIntakeDraft:v2";
const LEGACY_DRAFT_KEYS = ["orderIntakeDraft", "orderIntakeExpandDraft"];

interface DraftRecord {
  v: 2;
  userId: number;
  /** Kontekst szkicu: szansa (`null` = zlecenie bez szansy). */
  leadId: number | null;
  leadTitle: string | null;
  savedAt: string;
  form: OrderIntakeFormState;
  mode: IntakeMode;
  object: ExpandObject | null;
  /** F2-2: kontekst (`"new"` / `"obj:<id>"`), w którym wpisano kwoty i kamery — patrz `useAmountsContextGuard`. */
  amountsCtx: string | null;
  /** A8: dane z wykazu VAT dla nowego kontrahenta. */
  registry: PayerRegistry | null;
  /** R3: oferta szansy, wg której jest zlecenie (`null` = domyślna/bez oferty). */
  offerId: number | null;
}

const draftKey = (userId: number, leadId: number | null) =>
  `${DRAFT_PREFIX}:u${userId}:${leadId == null ? "bez-szansy" : `lead${leadId}`}`;

function purgeLegacyDrafts() {
  try {
    for (const k of LEGACY_DRAFT_KEYS) localStorage.removeItem(k);
  } catch {
    /* storage niedostępny */
  }
}

function parseDraft(raw: string | null, userId: number, leadId: number | null): DraftRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<DraftRecord> | null;
    // Kontekst rekordu MUSI zgadzać się z kluczem (konto i szansa) — inaczej odrzucamy (nie „naprawiamy”).
    if (!v || v.v !== 2 || v.userId !== userId || (v.leadId ?? null) !== leadId || !v.form || typeof v.form !== "object") return null;
    const object = v.mode === "expand" && v.object && typeof v.object.id === "number" ? v.object : null;
    const r = v.registry;
    return {
      v: 2,
      userId,
      leadId,
      leadTitle: typeof v.leadTitle === "string" ? v.leadTitle : null,
      savedAt: typeof v.savedAt === "string" ? v.savedAt : "",
      form: { ...emptyIntakeState, ...v.form },
      mode: v.mode === "expand" ? "expand" : "new",
      object,
      amountsCtx: typeof v.amountsCtx === "string" ? v.amountsCtx : null,
      registry: r && typeof r.nip === "string" ? r : null,
      offerId: typeof v.offerId === "number" ? v.offerId : null,
    };
  } catch {
    return null;
  }
}

function readDraft(userId: number | null, leadId: number | null): DraftRecord | null {
  if (userId == null) return null;
  try {
    const d = parseDraft(localStorage.getItem(draftKey(userId, leadId)), userId, leadId);
    return d && draftRecordHasContent(d) ? d : null;
  } catch {
    return null;
  }
}

/** Szkice użytkownika z treścią (inne konteksty niż `except`), najnowszy pierwszy. */
function otherDrafts(userId: number | null, except: number | null): DraftRecord[] {
  if (userId == null) return [];
  const out: DraftRecord[] = [];
  try {
    const prefix = `${DRAFT_PREFIX}:u${userId}:`;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const tail = k.slice(prefix.length);
      const leadId = tail === "bez-szansy" ? null : /^lead\d+$/.test(tail) ? Number(tail.slice(4)) : undefined;
      if (leadId === undefined || leadId === except) continue;
      const d = parseDraft(localStorage.getItem(k), userId, leadId);
      if (d && draftRecordHasContent(d)) out.push(d);
    }
  } catch {
    /* storage niedostępny */
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

function removeDraft(userId: number | null, leadId: number | null) {
  if (userId == null) return;
  try {
    localStorage.removeItem(draftKey(userId, leadId));
  } catch {
    /* ignore */
  }
}

function draftRecordHasContent(d: Pick<DraftRecord, "form" | "mode" | "object">): boolean {
  return draftHasContent(d.form) || d.mode === "expand" || d.object != null;
}

/** A2: czy szkic formularza ma jakąkolwiek treść (pusty szkic nie wymaga pytania). */
function draftHasContent(f: OrderIntakeFormState): boolean {
  return JSON.stringify({ ...f, invoiceIssuer: "", objectInstallationType: "" }) !==
    JSON.stringify({ ...emptyIntakeState, invoiceIssuer: "", objectInstallationType: "" });
}

/** Opis szkicu do pytania A2: szansa albo płatnik/obiekt/zlecający. */
function draftLabel(f: OrderIntakeFormState, lead: { title: string } | null): string {
  if (lead) return `szansy „${lead.title}”`;
  const who = f.payerName.trim() || f.objectName.trim() || f.requesterName.trim();
  return who ? `„${who}”` : "zlecenia bez szansy";
}

/** Tekst do porównań: małe litery, bez ogonków i znaków interpunkcyjnych. */
const normText = (v: string | null | undefined): string =>
  (v ?? "")
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/*
 * F2-6 (Ekipa F3): REGUŁA PODPOWIEDZI DUPLIKATU. Było: zawieranie nazwy (≥ 5 znaków) i adresu bez miasta — u agencji
 * każdy prefiks „SAFETOWER (NOW-BUD) …” łapał wszystkie jej obiekty, a „Akacjowa 12, Opole” trafiała w wrocławską
 * „Akacjową”. Jest:
 *  - adres = ulica + NUMER + miejscowość (sama ulica bez numeru albo bez miasta niczego nie dowodzi), z pominięciem
 *    przedrostków „ul.”, „al.”, „os.”… i miasta dopisanego na końcu adresu;
 *  - nazwa = równość CAŁEJ znormalizowanej nazwy (bez zawierania i wspólnych prefiksów).
 * Sam NIP kontrahenta daje tylko notkę „ten kontrahent ma już N obiektów — pokaż/wybierz”, nie „taki obiekt już jest”.
 * Kopia reguły (strażnik zgodności): scripts/test-order-intake-expansion.ts, sekcja F6.
 */
const STREET_PREFIXES = new Set(["ul", "ulica", "al", "aleja", "aleje", "os", "osiedle", "pl", "plac"]);

/** Klucz adresu „ulica numer|miasto” albo `null`, gdy brakuje numeru lub miejscowości. */
function addressKey(address: string | null | undefined, city: string | null | undefined): string | null {
  const cityN = normText(city);
  let tokens = normText(address).split(" ").filter(Boolean);
  while (tokens.length > 0 && STREET_PREFIXES.has(tokens[0])) tokens = tokens.slice(1);
  const cityTokens = cityN.split(" ").filter(Boolean);
  // Miasto dopisane w polu adresu („Akacjowa 12, Opole”) — zdejmujemy je z końca.
  if (cityTokens.length > 0 && tokens.length > cityTokens.length && tokens.slice(-cityTokens.length).join(" ") === cityN) {
    tokens = tokens.slice(0, -cityTokens.length);
  }
  const street = tokens.filter((t) => !STREET_PREFIXES.has(t)).join(" ");
  if (!cityN || !/\d/.test(street) || !/[a-z]/.test(street)) return null;
  return `${street}|${cityN}`;
}

/** Czy obiekt z kartoteki wygląda na ten wpisywany — ten sam adres z miastem albo identyczna cała nazwa. */
function objectLooksSame(o: ObjectCatalogItem, name: string, address: string, city: string): boolean {
  const mine = addressKey(address, city);
  const addrHit = mine != null && mine === addressKey(o.address, o.city);
  const nameN = normText(name);
  const nameHit = nameN.length >= 3 && normText(o.name) === nameN;
  return addrHit || nameHit;
}

/** Small yes/no segmented toggle in the app's slate/indigo theme. */
function YesNoToggle({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  const base =
    "rounded-md px-4 py-1.5 text-sm font-medium transition-colors border";
  return (
    <div className="inline-flex gap-2">
      <button
        type="button"
        onClick={() => onChange(true)}
        className={`${base} ${
          value
            ? "bg-indigo-600 border-indigo-600 text-white"
            : "bg-white border-slate-300 text-slate-600 hover:bg-slate-50"
        }`}
      >
        Tak
      </button>
      <button
        type="button"
        onClick={() => onChange(false)}
        className={`${base} ${
          !value
            ? "bg-indigo-600 border-indigo-600 text-white"
            : "bg-white border-slate-300 text-slate-600 hover:bg-slate-50"
        }`}
      >
        Nie
      </button>
    </div>
  );
}

function SectionHeader({
  icon: Icon,
  children,
}: {
  icon: typeof User;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 text-slate-700">
      <Icon className="h-4 w-4" />
      <h3 className="text-sm font-semibold uppercase tracking-wide">
        {children}
      </h3>
    </div>
  );
}

export function OrderIntakeForm({ onCreated }: OrderIntakeFormProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user: authUser } = useAuth();
  /** R7: szkic należy do konta — id użytkownika jest w kluczu (bez konta nic nie czytamy ani nie zapisujemy). */
  const uid = authUser?.id ?? null;
  const urlLead = urlLeadOf(searchParams);
  /*
   * R1/R2: start = szkic BIEŻĄCEGO kontekstu (szansa z adresu albo „bez szansy”) — tylko jego klucz. Szkic innego
   * kontekstu nigdy nie wczytuje się sam: jest tylko pytanie A2 („wczytać / zacząć od nowa”).
   */
  const [boot] = useState(() => {
    purgeLegacyDrafts();
    const own = readDraft(uid, urlLead);
    const other = own ? null : otherDrafts(uid, urlLead)[0] ?? null;
    return { own, other };
  });
  const [form, setForm] = useState<OrderIntakeFormState>(() => boot.own?.form ?? emptyIntakeState);
  /** Kontekst szkicu (szansa albo `null` = bez szansy) — zmieniany WYŁĄCZNIE w handlerach, razem ze stanem formularza. */
  const [ctxLead, setCtxLeadState] = useState<number | null>(urlLead);
  const ctxLeadRef = useRef<number | null>(urlLead);
  const setCtxLead = (id: number | null) => {
    ctxLeadRef.current = id;
    setCtxLeadState(id);
  };
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /*
   * I4 (bughunt 2026-11): „w tym GI / w tym OFI” — osobne linie abonamentu (decyzja: GI liczona niezależnie).
   * Ankieta 2026-11-28: przeniesione do stanu formularza (szkic) — dotąd ginęły po odświeżeniu, a prefill z oferty
   * (A5) niesie je w tym samym kształcie.
   */
  const monthlyGi = form.monthlyGi;
  const monthlyOfi = form.monthlyOfi;
  const setMonthlyGi = (v: string) => set("monthlyGi", v);
  const setMonthlyOfi = (v: string) => set("monthlyOfi", v);
  /** A9/U3: pole z błędem (walidacja kroku, całości albo serwera) — podświetlone i z komunikatem pod spodem. */
  const [fieldError, setFieldError] = useState<{ field: keyof OrderIntakeFormState; message: string } | null>(null);
  const [createdNumber, setCreatedNumber] = useState<string | null>(null);
  /** Id zapisanego zlecenia — link „Otwórz zlecenie" na ekranie potwierdzenia. */
  const [createdId, setCreatedId] = useState<number | null>(null);
  /** R9 (ADV3-3): `warnings[]` z `POST /orders` — zostają na ekranie potwierdzenia. */
  const [createdWarnings, setCreatedWarnings] = useState<string[]>([]);
  /** U10: obiekt zlecenia (link „Otwórz obiekt”) i zlecenie do podglądu maila na ekranie potwierdzenia. */
  const [createdObjectId, setCreatedObjectId] = useState<number | null>(null);
  const [mailOrder, setMailOrder] = useState<Order | null>(null);
  const [mailLoading, setMailLoading] = useState(false);
  /** A4: co stało się z szansą przy zapisie (wygrana wspólną ścieżką albo zostawiona — z powodem). */
  const [createdLead, setCreatedLead] = useState<{ id: number; title: string; won: boolean; reason: string | null } | null>(null);

  const navigate = useNavigate();
  const { canView, canEdit } = usePerms();
  /*
   * SZANSA SPRZEDAŻY. Wchodzi dwiema drogami: z karty szansy („Utwórz zlecenie"
   * → `?leadId=`) albo z pickera w kroku 1. Obie kończą się tym samym: pobraniem
   * `GET /leads/:id/order-prefill` i uzupełnieniem PUSTYCH pól formularza.
   */
  const [lead, setLead] = useState<LeadRef | null>(null);
  /** Kontrahent i obiekt z kartoteki wskazane przez szansę (zamiast zakładania nowych). */
  const [leadContractorId, setLeadContractorId] = useState<number | null>(null);
  /**
   * K2 (bughunt 2026-11-K): kontrahent z kartoteki wskazany w kroku „Płatnik” przyciskiem
   * „Użyj tego” (formularz bez szansy). Podpinamy go zamiast zakładać duplikat po tym samym
   * NIP-ie. Ważny tylko, dopóki NIP w polu jest jego NIP-em.
   */
  const [existingPayer, setExistingPayer] = useState<{ id: number; name: string; nip: string } | null>(null);
  const [leadObjectId, setLeadObjectId] = useState<number | null>(null);
  const [leadSalespersonId, setLeadSalespersonId] = useState<number | null>(null);
  /** Ostrzeżenie o szansie, która ma już zlecenie (backend odrzuci drugie). */
  const [leadNotice, setLeadNotice] = useState<string | null>(null);

  /** F2-3: rodzaj szansy (`GET /leads/:id`) — odnowienie NIE przechodzi w rozszerzenie (ma własną ścieżkę: wygrana). */
  const [leadKind, setLeadKind] = useState<LeadKind | null>(null);
  /**
   * A4/A5 (ankieta 2026-11-28): wybrana oferta szansy (źródło kwot w prefillu), możliwość wygranej i NIP płatnika
   * z szansy — formularz z szansy zapisuje się przez `POST /leads/:id/win`, gdy dotyczy tego samego klienta i obiektu.
   */
  const [leadOffer, setLeadOffer] = useState<LeadOrderPrefill["offer"]>(null);
  const [leadWin, setLeadWin] = useState<{ possible: boolean; reason: string | null } | null>(null);
  const [leadPayerNip, setLeadPayerNip] = useState<string>("");
  /** A10: kwoty obiektu szansy z prefillu (bez klucza Obiektów). */
  const [leadObjectAmounts, setLeadObjectAmounts] = useState<LeadOrderPrefill["objectAmounts"]>(null);
  /** F2-3: szansa wskazywała obiekt z kartoteki, ale użytkownik ręcznie wrócił na „Nowy obiekt” (zły obiekt w szansie). */
  const [leadObjectDropped, setLeadObjectDropped] = useState<{ id: number; name: string } | null>(null);
  /** R9: etap szansy z prefillu — przegranej nie wiążemy ze zleceniem (backend odmawia 409 LEAD_LOST). */
  const [leadStage, setLeadStage] = useState<string | null>(null);
  /**
   * R3 (retest ankiety): oferty szansy do wyboru (ta sama lista co arkusz wygranej) i wybrana — z nią idzie wygrana.
   * `offerSwap` = wybór innej oferty czeka na decyzję „podmienić kwoty?”.
   */
  const [leadOffers, setLeadOffers] = useState<LeadOrderPrefillOffer[]>([]);
  const [selectedOfferId, setSelectedOfferId] = useState<number | null>(() => boot.own?.offerId ?? null);
  const [offerSwap, setOfferSwap] = useState<LeadOrderPrefillOffer | null>(null);
  const [offerSwapBusy, setOfferSwapBusy] = useState(false);
  /** R3: uwagi wpisane przez prefill wybranej oferty („Z oferty …”, linia wdrożenia) — podmieniane przy zmianie oferty. */
  const offerNotesRef = useRef<string>("");
  /**
   * R4 (retest ankiety): próba wygranej (`POST /leads/:id/win` z `dryRun`) przed „Wyślij”. `data` = braki w polach
   * formularza (uzupełnisz albo zapiszesz bez zamykania szansy), `blocked` = odmowa, która nie jest błędem danych
   * (403, braki z wcześniejszych etapów) — wtedy zapis idzie starą ścieżką z jasną informacją.
   */
  const [winCheck, setWinCheck] = useState<
    | { state: "idle" | "checking" | "ok" }
    | { state: "data"; message: string; fields: { field: keyof OrderIntakeFormState; label: string }[] }
    | { state: "blocked"; message: string }
  >({ state: "idle" });
  /** R4: użytkownik wybrał „Zapisz zlecenie bez zamykania szansy”. */
  const [skipWin, setSkipWin] = useState(false);
  /** H1: szansa ma już zlecenie (np. utracona odpowiedź poprzedniego „Wyślij”) — link do niego zamiast ślepego błędu. */
  const [errorOrder, setErrorOrder] = useState<{ id: number; number: string | null } | null>(null);

  // --- Ekipa F: tryb „Nowy obiekt” / „Rozszerzenie usługi na istniejącym obiekcie” ---
  /** A8: dane z wykazu VAT dla nowego kontrahenta (ważne, dopóki NIP w polu jest tym NIP-em). */
  const [registry, setRegistry] = useState<PayerRegistry | null>(() => boot.own?.registry ?? null);
  /** A6: adres z pinezki, gdy pola adresu są już wypełnione — podpowiedź „Użyj adresu z mapy”, nie nadpisanie. */
  const [geoAddress, setGeoAddress] = useState<{ address: string; city: string } | null>(null);
  /**
   * A2: szkic z INNEGO kontekstu przy wejściu (`?leadId=` innej szansy, wejście bez szansy przy szkicu z szansy,
   * wybór innej szansy w pickerze) — pytanie, zanim cokolwiek się zmiesza. `targetLeadId` = kontekst, do którego
   * wchodzimy (null = bez szansy); `other` = szkic, który „Wczytaj szkic” wczyta RAZEM ze swoim kontekstem.
   */
  const [draftConflict, setDraftConflict] = useState<{
    targetLeadId: number | null;
    label: string;
    other: DraftRecord | null;
    /** Wybór innej szansy w pickerze kroku 1 (zamiast wejścia z adresu) — „Wczytaj szkic” = zostań przy bieżącym. */
    fromPicker?: boolean;
  } | null>(() =>
    boot.other
      ? {
          targetLeadId: urlLead,
          label: draftLabel(boot.other.form, boot.other.leadId != null ? { title: boot.other.leadTitle ?? `#${boot.other.leadId}` } : null),
          other: boot.other,
        }
      : null
  );
  const [mode, setMode] = useState<IntakeMode>(() => boot.own?.mode ?? "new");
  const [expandObj, setExpandObj] = useState<ExpandObject | null>(() => boot.own?.object ?? null);
  const [objectQuery, setObjectQuery] = useState("");
  /** Wąskie słowniki (bez kwot) — do wyszukiwarki obiektu i podpowiedzi duplikatu; ładowane leniwie, raz. */
  const [objCatalog, setObjCatalog] = useState<ObjectCatalogItem[] | null>(null);
  const [ctrCatalog, setCtrCatalog] = useState<ContractorCatalogEntry[] | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  /** Kwoty obiektu — tylko z kluczem Obiektów (pełne `/objects/:id`); bez niego ich nie pokazujemy. */
  const [expandDetails, setExpandDetails] = useState<{ id: number; data: ObjectWithDetails | null } | null>(null);
  const expanding = mode === "expand";

  /** F2-2: kontekst kwot — `"new"` w trybie nowego obiektu, `"obj:<id>"` na wybranym obiekcie z kartoteki. */
  const amountsCtxKey = expanding ? (expandObj ? `obj:${expandObj.id}` : null) : "new";
  // Szkic bez zapisanego kontekstu (sprzed F3), ale z kwotami — należą do trybu/obiektu, w którym go zostawiono.
  const [bootAmountsCtx] = useState<string | null>(() => {
    const d = boot.own;
    if (!d) return null;
    if (d.amountsCtx) return d.amountsCtx;
    const hasAmounts = [d.form.cameraCount, d.form.monthlyAmount, d.form.rentalAmount].some((v) => v.trim() !== "");
    return hasAmounts ? (d.mode === "expand" ? (d.object ? `obj:${d.object.id}` : null) : "new") : null;
  });
  const amountsGuard = useAmountsContextGuard(amountsCtxKey, bootAmountsCtx);

  /*
   * R1/R2: JEDEN zapis szkicu — pola razem z kontekstem (konto, szansa, tryb, obiekt, kwoty, wykaz VAT, oferta) pod
   * kluczem tego kontekstu. Stan w pamięci JEST szkicem bieżącego kontekstu (handlery zmieniają kontekst i stan
   * razem), więc pusty stan usuwa tylko własny klucz. Dopóki wisi pytanie A2 — nic nie zapisujemy.
   */
  const draftTitle = lead && lead.id === ctxLead ? lead.title : null;
  const draftTitleRef = useRef<string | null>(boot.own?.leadTitle ?? null);
  useEffect(() => {
    if (draftConflict || uid == null) return;
    if (draftTitle) draftTitleRef.current = draftTitle;
    const rec: DraftRecord = {
      v: 2,
      userId: uid,
      leadId: ctxLead,
      leadTitle: ctxLead != null ? draftTitleRef.current : null,
      savedAt: new Date().toISOString(),
      form,
      mode,
      object: expandObj,
      amountsCtx: amountsGuard.amountsCtx,
      registry,
      offerId: selectedOfferId,
    };
    try {
      if (!draftRecordHasContent(rec)) localStorage.removeItem(draftKey(uid, ctxLead));
      else localStorage.setItem(draftKey(uid, ctxLead), JSON.stringify(rec));
    } catch {
      /* quota / storage niedostępny */
    }
  }, [uid, ctxLead, form, mode, expandObj, amountsGuard.amountsCtx, registry, selectedOfferId, draftTitle, draftConflict]);

  const needCatalog =
    expanding || validateNIP(form.payerNip) || normText(form.payerName).length >= 3 || existingPayer !== null;
  /** Słowniki wczytywane raz (wspólna obietnica — wyszukiwarka, podpowiedź duplikatu i obiekt z szansy). */
  const catalogPromise = useRef<Promise<{ objects: ObjectCatalogItem[]; contractors: ContractorCatalogEntry[] }> | null>(null);
  const ensureCatalog = useCallback(() => {
    if (!catalogPromise.current) {
      catalogPromise.current = Promise.all([getObjectCatalog(), getContractorCatalog()])
        .then(([o, c]) => {
          const objects = o.data ?? [];
          const contractors = c.data ?? [];
          setObjCatalog(objects);
          setCtrCatalog(contractors);
          return { objects, contractors };
        })
        .catch((err) => {
          setObjCatalog([]);
          setCtrCatalog([]);
          setCatalogError(err instanceof Error ? err.message : "Nie udało się wczytać kartoteki obiektów.");
          return { objects: [], contractors: [] };
        });
    }
    return catalogPromise.current;
  }, []);
  useEffect(() => {
    if (needCatalog) void ensureCatalog();
  }, [needCatalog, ensureCatalog]);

  const canSeeAmounts = canView("objects");
  useEffect(() => {
    if (!expanding || !expandObj || !canSeeAmounts) return;
    let cancelled = false;
    const id = expandObj.id;
    getObject(id)
      .then((res) => {
        if (!cancelled) setExpandDetails({ id, data: res.data ?? null });
      })
      .catch(() => {
        if (!cancelled) setExpandDetails({ id, data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [expanding, expandObj, canSeeAmounts]);
  const objectDetails = expandObj && expandDetails?.id === expandObj.id ? expandDetails.data : null;

  const wizard = useOrderIntakeWizard(form);

  const set = <K extends keyof OrderIntakeFormState>(
    key: K,
    value: OrderIntakeFormState[K]
  ) => {
    // Edycja pola z błędem gasi jego podświetlenie (nowy błąd pokaże następna walidacja).
    setFieldError((cur) => (cur?.field === key ? null : cur));
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleInput =
    (key: keyof OrderIntakeFormState) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      set(key, e.target.value as OrderIntakeFormState[typeof key]);

  // --- Usługi zakładanego obiektu -------------------------------------------
  //
  // Okresy usług są własnym polem formularza, ale nie żyją w oderwaniu od
  // odpowiedzi: „Potrzebny montaż?” i „Wideo recepcja?” DOPISUJĄ brakujący okres,
  // a „Początek usługi” z sekcji Terminy jest jego domyślnym startem. W drugą
  // stronę nic się nie dzieje — odznaczenie pytania nie kasuje wiersza, bo
  // kartoteka obiektu ma pamiętać także usługi, których to zlecenie nie dotyczy.

  const [servicesValid, setServicesValid] = useState(true);

  const setServices = useCallback(
    (next: ObjectServiceInput[]) =>
      setForm((prev) => ({ ...prev, objectServices: next })),
    [setForm]
  );

  /** Start podpowiadany nowym okresom: „Początek usługi” albo dziś. */
  const defaultServiceStart = form.serviceStartDate.trim() || todayIsoLocal();
  const prevDefaultStart = useRef(defaultServiceStart);
  useEffect(() => {
    const prev = prevDefaultStart.current;
    if (prev === defaultServiceStart) return;
    prevDefaultStart.current = defaultServiceStart;
    setForm((f) => ({
      ...f,
      objectServices: applyDefaultServiceStart(
        f.objectServices,
        prev,
        defaultServiceStart
      ),
    }));
  }, [defaultServiceStart, setForm]);

  /** Odpowiedź „Tak” dopisuje odpowiadający jej okres, jeśli jeszcze go nie ma. */
  const setAnswer = (
    key: "isCameraInstallation" | "internetIncluded" | "interventionGroup" | "videoReception",
    value: boolean
  ) =>
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      // Rozszerzenie: zakres liczy `useOrderTargetScope` (stan docelowy), okresów nowego obiektu nie dopisujemy.
      if (!value || expanding) return next;
      const kind =
        key === "isCameraInstallation"
          ? "kamery"
          : key === "videoReception"
            ? "wideorecepcja"
            : null;
      if (!kind || next.objectServices.some((s) => s.service === kind)) return next;
      const [row] = servicesFromAnswers({
        isCameraInstallation: kind === "kamery",
        videoReception: kind === "wideorecepcja",
        cameraCount: next.cameraCount,
        serviceStartDate: next.serviceStartDate,
      });
      return row ? { ...next, objectServices: [...next.objectServices, row] } : next;
    });

  /**
   * Liczba kamer ze zlecenia przepisuje się do JEDYNEGO okresu kamer, dopóki
   * nikt nie zmienił jej w samym okresie (ta sama zasada, co przy dacie startu).
   * Zlecenie mówi, ile kamer się montuje; kartoteka — ile ich na obiekcie działa,
   * więc ręczna poprawka w wierszu wygrywa.
   */
  const numOrNull = (raw: string): number | null => numberFieldValue(raw) ?? null;
  const setCameraCount = (raw: string) =>
    setForm((prev) => {
      const cams = prev.objectServices.filter((s) => s.service === "kamery");
      if (cams.length !== 1) return { ...prev, cameraCount: raw };
      const only = cams[0];
      if ((only.cameraCount ?? null) !== numOrNull(prev.cameraCount)) {
        return { ...prev, cameraCount: raw };
      }
      return {
        ...prev,
        cameraCount: raw,
        objectServices: prev.objectServices.map((s) =>
          s === only ? { ...s, cameraCount: numOrNull(raw) } : s
        ),
      };
    });

  /** Zakres po zmianie na obiekcie z kartoteki — wspólny z dialogiem „Nowe zlecenie” (OrderForm). */
  const scope = useOrderTargetScope({
    active: expanding,
    objectId: expanding ? expandObj?.id ?? null : null,
    flags: form,
    onFlagChange: (field, on) => setAnswer(field, on),
    targetCams: numOrNull(form.cameraCount),
    defaultServiceStart,
  });

  /**
   * Wybór obiektu z kartoteki → tryb rozszerzenia; dane kontrahenta i obiektu z kartoteki (tylko do odczytu).
   * F2-1 (Ekipa F3): dane kartoteki żyją WYŁĄCZNIE w `expandObj` — szkic (`form`) trzyma pola trybu „Nowy obiekt”
   * (NIP, nazwa płatnika, nazwa/adres obiektu) i wybór obiektu ich nie nadpisuje. Powrót na „Nowy obiekt” zastaje
   * to, co użytkownik tam wpisał, a payload rozszerzenia bierze płatnika i obiekt z `expandObj`.
   * `added` — usługi spoza przełączników dopisywane od razu (z szansy).
   */
  const pickExpandObject = (o: ObjectCatalogItem, contractors: ContractorCatalogEntry[] | null = ctrCatalog, added: ServiceKey[] = []) => {
    const ctr = contractors?.find((c) => c.id === o.contractorId);
    const picked: ExpandObject = {
      id: o.id,
      name: o.name,
      address: o.address,
      city: o.city,
      status: o.status,
      contractorId: o.contractorId,
      contractorName: ctr?.name ?? o.contractor?.name ?? "",
      contractorNip: ctr?.nip ?? "",
    };
    setMode("expand");
    setExpandObj(picked);
    setObjectQuery("");
    // F2-2: usługi dopisane chipami dotyczyły poprzedniego obiektu — zakres liczy się od nowa dla tego.
    scope.setAddedKeys(added);
    setError(null);
  };

  const switchMode = (next: IntakeMode) => {
    if (next === mode) return;
    setError(null);
    setMode(next);
    if (next === "new") {
      // F2-3: obiekt z szansy odrzucony ręcznie (np. szansa wskazuje zły obiekt) — zapis założy NOWY obiekt,
      // szansa zostaje powiązana ze zleceniem (`leadId`), ale nie podpinamy jej obiektu.
      if (expandObj && leadObjectId != null && expandObj.id === leadObjectId) {
        setLeadObjectDropped({ id: expandObj.id, name: expandObj.name });
        setLeadObjectId(null);
      }
      // Powrót do nowego obiektu: okresy nowego obiektu odtwarzamy z odpowiedzi (jak przy „Tak” w pytaniach).
      setExpandObj(null);
      scope.setAddedKeys([]);
      setForm((prev) =>
        prev.objectServices.length > 0
          ? prev
          : {
              ...prev,
              objectServices: servicesFromAnswers({
                isCameraInstallation: prev.isCameraInstallation,
                videoReception: prev.videoReception,
                cameraCount: prev.cameraCount,
                serviceStartDate: prev.serviceStartDate,
              }),
            }
      );
    }
  };

  /** Wyniki wyszukiwarki obiektu: wszystkie słowa w nazwie / adresie / mieście / kontrahencie / NIP-ie. */
  const objectHits = (() => {
    const tokens = normText(objectQuery).split(" ").filter(Boolean);
    if (!objCatalog || tokens.length === 0) return [];
    const nipOf = new Map((ctrCatalog ?? []).map((c) => [c.id, c.nip]));
    const out: ObjectCatalogItem[] = [];
    for (const o of objCatalog) {
      const hay = normText(`${o.name} ${o.address ?? ""} ${o.city ?? ""} ${o.contractor?.name ?? ""} ${nipOf.get(o.contractorId) ?? ""}`);
      if (tokens.every((t) => hay.includes(t))) out.push(o);
      if (out.length >= 8) break;
    }
    return out;
  })();

  /**
   * Podpowiedź duplikatu (tryb „Nowy obiekt”, nieblokująca): kontrahent rozpoznany po NIP-ie (albo „Użyj tego” /
   * szansie / identycznej nazwie) ma w kartotece obiekt o pasującym adresie albo nazwie.
   */
  const payerMatchIds = (() => {
    if (expanding || !ctrCatalog) return new Set<number>();
    const nipN = normalizeNIP(form.payerNip);
    const nameN = normText(form.payerName);
    // F2-6: poprawny NIP rozstrzyga — dopasowania po samej nazwie (inna firma o tej nazwie) wtedy nie dokładamy.
    const nipOk = nipN.length === 10 && validateNIP(nipN);
    const ids = new Set<number>();
    for (const c of ctrCatalog) {
      if (nipOk ? normalizeNIP(c.nip) === nipN : nameN.length >= 3 && normText(c.name) === nameN) ids.add(c.id);
    }
    if (existingPayer && normalizeNIP(existingPayer.nip) === nipN) ids.add(existingPayer.id);
    if (leadContractorId != null) ids.add(leadContractorId);
    return ids;
  })();
  const payerObjects = objCatalog && payerMatchIds.size > 0 ? objCatalog.filter((o) => payerMatchIds.has(o.contractorId)) : [];
  const duplicateHits = (() => {
    if (expanding || leadObjectId != null) return [];
    return payerObjects.filter((o) => objectLooksSame(o, form.objectName, form.objectAddress, form.objectCity)).slice(0, 3);
  })();
  /** Notka „ten kontrahent ma już N obiektów” — rozwijana lista z wyborem obiektu do rozszerzenia. */
  const [payerObjectsOpen, setPayerObjectsOpen] = useState(false);

  /**
   * Walidacja kroku (A9: format, długości, liczby — ta sama, co backend) z regułami trybu rozszerzenia (dane płatnika
   * i obiektu z kartoteki, bez pinezki). Zwraca też POLE z błędem — formularz je podświetla.
   */
  const validateIntakeStep = (step: OrderIntakeStep, f: OrderIntakeFormState = form): StepValidation => {
    // Linie „w tym GI/OFI” sprawdzamy tylko wtedy, gdy są na ekranie.
    const numberKeys = (Object.keys(NUMBER_RULES) as (keyof OrderIntakeFormState)[]).filter(
      (k) => (k !== "monthlyGi" || hasGiLine) && (k !== "monthlyOfi" || hasOfiLine)
    );
    if (!expanding) {
      const base = validateStep(step, f, numberKeys);
      /*
       * Migracja 0128 (D4, błąd A7): nowy obiekt bez abonamentu (puste, 0, < 1 gr) NIE idzie „po cichu” — trzeba jawnie
       * zaznaczyć „Sam montaż / jednorazowo — bez abonamentu” (jak w arkuszu wygranej). Rozszerzenie: puste = bez zmiany.
       */
      if (base.ok && step.id === "scope" && !f.noSubscription && !hasSubscriptionAmount(f.monthlyAmount)) {
        return {
          ok: false,
          stepId: step.id,
          field: "noSubscription",
          message: "Abonament jest pusty — wpisz kwotę abonamentu albo zaznacz „Sam montaż / jednorazowo — bez abonamentu”.",
        };
      }
      return base;
    }
    if (!expandObj) {
      return {
        ok: false,
        stepId: step.id,
        message: "Wybierz obiekt z kartoteki (wyszukiwarka u góry formularza) albo przełącz na „Nowy obiekt”.",
      };
    }
    if (step.id === "payer") {
      if (!f.payerInvoiceEmail.trim()) return { ok: false, stepId: step.id, field: "payerInvoiceEmail", message: "Uzupełnij pole: Mail do faktur płatnika." };
      if (!isValidEmail(f.payerInvoiceEmail)) {
        return { ok: false, stepId: step.id, field: "payerInvoiceEmail", message: "Podaj prawidłowy mail do faktur płatnika." };
      }
      return { ok: true };
    }
    // Adres i pinezka są w kartotece.
    if (step.id === "location") return { ok: true };
    // F2-1: nazwa obiektu i płatnik pochodzą z kartoteki (`expandObj`), nie ze szkicu trybu „Nowy obiekt”.
    // Data zmiany pusta = od dziś (jak w dialogu „Nowe zlecenie”) — bez wymogu daty startu nowego obiektu.
    return validateStep(
      step,
      {
        ...f,
        objectName: expandObj.name,
        objectAddress: expandObj.address ?? "",
        objectCity: expandObj.city ?? "",
        payerName: expandObj.contractorName,
        payerNip: expandObj.contractorNip,
        ...(step.id === "terms" ? { objectServices: [], isCameraInstallation: false, videoReception: false } : {}),
      },
      numberKeys
    );
  };
  const validateCurrentStep = (): StepValidation => validateIntakeStep(wizard.currentStep);

  /** A9/U3: błąd przy polu — komunikat u góry, pole podświetlone, przejście do kroku z błędem i fokus na polu. */
  const showStepError = (r: StepValidation) => {
    setError(r.message ?? "Uzupełnij wymagane pola.");
    setErrorLeadLink(false);
    setFieldError(r.field ? { field: r.field, message: r.message ?? "" } : null);
    if (r.stepId && r.stepId !== wizard.currentStep.id) wizard.goTo(r.stepId);
    if (r.field) {
      const id = String(r.field);
      window.setTimeout(() => {
        const el = document.getElementById(id);
        el?.scrollIntoView({ block: "center", behavior: "smooth" });
        (el as HTMLInputElement | null)?.focus?.();
      }, 80);
    }
  };
  /** Komunikat pola (pod polem) i klasa ramki dla pola z błędem. */
  const fieldMsg = (k: keyof OrderIntakeFormState) => (fieldError?.field === k ? fieldError.message : null);
  const errCls = (k: keyof OrderIntakeFormState) => (fieldError?.field === k ? " border-red-500 focus:border-red-500 focus:ring-red-500" : "");
  const fieldMsgEl = (k: keyof OrderIntakeFormState) =>
    fieldMsg(k) ? (
      <p className="text-xs text-red-600" role="alert" data-testid={`intake-field-error-${k}`}>
        {fieldMsg(k)}
      </p>
    ) : null;
  /** Błąd zapisu dotyczy szansy (braki z wcześniejszych etapów) — pod komunikatem link do karty szansy. */
  const [errorLeadLink, setErrorLeadLink] = useState(false);

  /*
   * F2-3 (DECYZJA WŁAŚCICIELA 2026-11-27: „dlaczego nie zmienia się na rozszerzenie, jeśli już mamy obiekt?”):
   * szansa wskazująca obiekt z kartoteki otwiera formularz OD RAZU w trybie „Rozszerzenie usługi” z tym obiektem —
   * dane kontrahenta/obiektu tylko do odczytu, zakres z kartoteki, a usługi i kwota z szansy podstawione jako zmiana
   * (przełączniki z „Pytań” + chipy pozostałych usług; abonament szansy = „łącznie po zmianie”, bo rozbudowa podaje
   * stan docelowy). Szansa bez obiektu → „Nowy obiekt” jak dotąd. ODNOWIENIE (`kind=odnowienie`) ma własną ścieżkę
   * (wygrana na karcie szansy zmienia warunki, nie dodaje usług) — formularz zostaje dla niego po staremu.
   * Użytkownik może ręcznie wrócić na „Nowy obiekt” (`switchMode`) — wtedy obiekt szansy przestaje być podpinany.
   */
  /** Prefill → stan formularza; nadpisujemy WYŁĄCZNIE puste pola (patrz wyżej). */
  /*
   * `fill: false` (R1, „Wczytaj szkic” i powrót do własnego szkicu) — tylko DANE SZANSY (oferta, możliwość wygranej,
   * kontrahent/obiekt z kartoteki, etap); pola, tryb i obiekt zostają ze szkicu. `draft` — rekord, z którego wczytano
   * stan (do rozpoznania obiektu szansy odrzuconego ręcznie i chipów usług rozszerzenia).
   */
  const applyPrefill = (p: LeadOrderPrefill, kind: LeadKind | null, fill: boolean, draft: DraftRecord | null = null) => {
    const expandFromLead = p.objectId != null && kind != null && kind !== "odnowienie";
    setLead({ id: p.leadId, title: p.leadTitle });
    setLeadKind(kind);
    setLeadStage(p.leadStage ?? null);
    setLeadObjectDropped(null);
    setLeadContractorId(p.payerContractorId);
    setLeadObjectId(p.objectId);
    setLeadSalespersonId(p.salespersonId);
    setLeadNotice(
      p.leadOrderId
        ? "Ta szansa ma już zlecenie — zapis zostanie odrzucony. Otwórz istniejące zlecenie z karty szansy."
        : null
    );
    setLeadOffer(p.offer ?? null);
    setLeadOffers(p.offers ?? []);
    setSelectedOfferId(p.selectedOfferId ?? p.offer?.id ?? null);
    offerNotesRef.current = typeof p.notes === "string" ? p.notes : "";
    setLeadWin(p.win ?? null);
    setLeadPayerNip(normalizeNIP(p.payerNip ?? ""));
    setLeadObjectAmounts(p.objectAmounts ?? null);
    setWinCheck({ state: "idle" });
    setSkipWin(false);
    const added = (p.objectServices ?? [])
      .map((s) => s.service as ServiceKey)
      .filter((k, i, all) => !!SERVICE_BY_KEY[k] && !(k in FLAG_OF_SERVICE) && all.indexOf(k) === i);
    if (!fill) {
      if (expandFromLead && draft) {
        if (draft.mode === "expand" && draft.object?.id === p.objectId) scope.setAddedKeys(added);
        else if (draft.mode === "new") {
          // Szkic zapisany po ręcznym powrocie na „Nowy obiekt” (switchMode) — obiekt szansy nie jest podpinany.
          setLeadObjectDropped({ id: p.objectId!, name: p.objectName ?? `#${p.objectId}` });
          setLeadObjectId(null);
        }
      }
      return;
    }
    // A8 + R5: siedziba z danych prospekta zapisanych w szansie (wykaz VAT) — nigdy adres obiektu.
    if (p.payerContractorId == null && p.payerNip && (p.contractorAddress || p.contractorCity || p.contractorPostalCode)) {
      setRegistry((cur) =>
        cur && normalizeNIP(cur.nip) === normalizeNIP(p.payerNip ?? "")
          ? cur
          : {
              nip: normalizeNIP(p.payerNip ?? ""),
              address: p.contractorAddress ?? "",
              city: p.contractorCity ?? "",
              postalCode: p.contractorPostalCode ?? "",
              source: "lead",
            }
      );
    }
    setForm((prev) => {
      const next = { ...prev };
      for (const key of PREFILL_TEXT_FIELDS) {
        // F2-1: przy rozszerzeniu dane obiektu są w kartotece — nie wpisujemy ich w pola trybu „Nowy obiekt”.
        if (expandFromLead && OBJECT_PREFILL_FIELDS.has(key)) continue;
        const value = p[key];
        if (typeof value === "string" && value.trim() && !prev[key].trim()) {
          // Kwoty z serwera („1850.5”) w zapisie polskim pola („1850,5”) — spójnie z parserem (R6).
          next[key] = NUMERIC_PREFILL_FIELDS.has(key) ? numericTextToField(value) : value;
        }
      }
      for (const key of PREFILL_FLAG_FIELDS) {
        if (p[key] === true && prev[key] === false) next[key] = true;
      }
      if (p.objectServices?.length && prev.objectServices.length === 0) {
        next.objectServices = p.objectServices;
      }
      // A13: typ instalacji z szansy („przejęcie”) — domyślne „new” nie jest decyzją, więc tylko je zastępujemy.
      if (p.objectInstallationType && p.objectInstallationType !== "new" && prev.objectInstallationType === "new") {
        next.objectInstallationType = p.objectInstallationType;
      }
      return next;
    });
    // F2-2: kwota z szansy dotyczy obiektu szansy (albo nowego obiektu) — kontekst kwot, jeśli jeszcze nieznany.
    if (typeof p.monthlyAmount === "string" && p.monthlyAmount.trim()) {
      amountsGuard.claim(expandFromLead ? `obj:${p.objectId}` : "new");
    }
    if (!expandFromLead) return;
    void ensureCatalog().then(({ objects, contractors }) => {
      if (ctxLeadRef.current !== p.leadId) return;
      const o = objects.find((x) => x.id === p.objectId);
      // Obiektu nie ma w słowniku (np. błąd wczytania) — zostajemy przy „Nowy obiekt” z podpiętym obiektem szansy.
      if (o) pickExpandObject(o, contractors, added);
    });
  };

  /*
   * Prefill szansy. R1/R2: odpowiedź dla szansy innej niż BIEŻĄCY kontekst (użytkownik zdążył przejść gdzie indziej,
   * wczytał inny szkic) jest odrzucana — prefill nigdy nie wlewa danych w szkic innego kontekstu.
   */
  const loadPrefill = async (id: number, opts: { fill: boolean; offerId?: number | null; draft?: DraftRecord | null }) => {
    try {
      // Rodzaj szansy z karty szansy (ten sam klucz „handlowy/leady”, co prefill); bez niego — po staremu.
      const [res, detail] = await Promise.all([
        leadsApi.orderPrefill(id, opts.offerId ?? null).catch((e) => {
          // Oferta ze szkicu zniknęła (usunięta, odrzucona) — wybór domyślny zamiast błędu.
          if (opts.offerId != null && apiErrorStatus(e) === 400) return leadsApi.orderPrefill(id);
          throw e;
        }),
        leadsApi.get(id).catch(() => null),
      ]);
      if (ctxLeadRef.current !== id) return;
      if (res.data) applyPrefill(res.data, detail?.data?.kind ?? null, opts.fill, opts.draft ?? null);
    } catch (err) {
      if (ctxLeadRef.current !== id) return;
      if (apiErrorStatus(err) === 404) {
        // Szansa w koszu / niewidoczna — formularz zostaje bez powiązania (szkic przechodzi do „bez szansy”).
        removeDraft(uid, id);
        setCtxLead(null);
        syncUrlLead(null);
        setError(`Szansa #${id} nie istnieje albo jest w koszu — formularz nie jest z nią powiązany. Przywróć szansę z kosza, jeśli zlecenie ma do niej należeć.`);
        return;
      }
      setError(
        err instanceof Error
          ? `Nie udało się wczytać danych szansy: ${err.message}`
          : "Nie udało się wczytać danych szansy."
      );
    }
  };

  /** Adres strony zawsze wskazuje kontekst szkicu (odświeżenie wraca do tego samego szkicu). */
  const syncUrlLead = (id: number | null) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id != null) next.set("leadId", String(id));
        else next.delete("leadId");
        return next;
      },
      { replace: true }
    );

  /** Dane szansy w stanie formularza — czyszczone razem (odpięcie szansy, zmiana kontekstu). */
  const clearLeadState = () => {
    setLead(null);
    setLeadContractorId(null);
    setLeadObjectId(null);
    setLeadSalespersonId(null);
    setLeadNotice(null);
    setLeadKind(null);
    setLeadStage(null);
    setLeadObjectDropped(null);
    setLeadOffer(null);
    setLeadOffers([]);
    setOfferSwap(null);
    offerNotesRef.current = "";
    setLeadWin(null);
    setLeadPayerNip("");
    setLeadObjectAmounts(null);
    setWinCheck({ state: "idle" });
    setSkipWin(false);
  };

  /*
   * A3 (ankieta 2026-11-28): stan formularza (pola, tryb, obiekt z kartoteki, szansa, kwoty) ustawiany RAZEM.
   * R1/R2: `rec` = szkic, który wczytujemy (albo `null` = pusty formularz) — pamięć to zawsze szkic bieżącego
   * kontekstu, a kontekst ustawia wołający (`setCtxLead`) w tym samym handlerze.
   */
  const loadState = (rec: DraftRecord | null) => {
    setForm(rec?.form ?? emptyIntakeState);
    setFieldError(null);
    clearLeadState();
    setSelectedOfferId(rec?.offerId ?? null);
    setRegistry(rec?.registry ?? null);
    setGeoAddress(null);
    setServicesValid(true);
    setExistingPayer(null);
    setMode(rec?.mode ?? "new");
    setExpandObj(rec?.object ?? null);
    setObjectQuery("");
    scope.setAddedKeys([]);
    amountsGuard.reset(rec?.amountsCtx ?? null);
    draftTitleRef.current = rec?.leadTitle ?? null;
    setErrorOrder(null);
    wizard.reset();
  };

  /** Wejście w kontekst (szansa z adresu albo bez szansy): własny szkic, pytanie A2 o szkic innego kontekstu, albo prefill. */
  const enterContext = (target: number | null) => {
    const own = readDraft(uid, target);
    setError(null);
    if (own) {
      loadState(own);
      setCtxLead(target);
      if (target != null) void loadPrefill(target, { fill: false, offerId: own.offerId, draft: own });
      return;
    }
    const other = otherDrafts(uid, target)[0] ?? null;
    loadState(null);
    setCtxLead(target);
    if (other) {
      setDraftConflict({
        targetLeadId: target,
        label: draftLabel(other.form, other.leadId != null ? { title: other.leadTitle ?? `#${other.leadId}` } : null),
        other,
      });
      return;
    }
    if (target != null) void loadPrefill(target, { fill: true });
  };

  // Pierwsze wejście: szkic własnego kontekstu → tylko dane szansy; bez szkicu → prefill (o ile nie wisi pytanie A2).
  useEffect(() => {
    if (boot.other || urlLead == null) return;
    void loadPrefill(urlLead, boot.own ? { fill: false, offerId: boot.own.offerId, draft: boot.own } : { fill: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Zmiana `?leadId=` z ZEWNĄTRZ (link do formularza, menu) przy otwartym formularzu — jak nowe wejście.
  // Własne zmiany kontekstu ustawiają `ctxLeadRef` przed adresem, więc tu ich nie widać.
  useEffect(() => {
    if (urlLead === ctxLeadRef.current) return;
    enterContext(urlLead);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlLead]);

  /** Po zapisie / „Dodaj kolejne”: szkic zapisanego zlecenia znika, formularz wraca do kontekstu „bez szansy”. */
  const resetFormState = () => {
    removeDraft(uid, ctxLeadRef.current);
    const wasLead = ctxLeadRef.current != null;
    // Szkic „bez szansy” zostawiony wcześniej wraca (to inne zlecenie niż właśnie zapisane).
    loadState(wasLead ? readDraft(uid, null) : null);
    setCtxLead(null);
    if (wasLead) syncUrlLead(null);
  };

  const resetForm = () => {
    resetFormState();
    setCreatedNumber(null);
    setCreatedId(null);
    setCreatedWarnings([]);
    setCreatedObjectId(null);
    setCreatedLead(null);
    setMailOrder(null);
    setError(null);
  };

  /** A2: „Zacznij od nowa” — szkic, o który pytaliśmy, jest usuwany; nowy kontekst dostaje prefill swojej szansy. */
  const startFresh = () => {
    const c = draftConflict;
    if (!c) return;
    removeDraft(uid, c.fromPicker ? ctxLeadRef.current : c.other?.leadId ?? null);
    const target = c.targetLeadId;
    loadState(null);
    setCtxLead(target);
    setError(null);
    setDraftConflict(null);
    if (c.fromPicker) syncUrlLead(target);
    if (target != null) void loadPrefill(target, { fill: true });
  };
  /**
   * A2/R1: „Wczytaj szkic” wczytuje WYŁĄCZNIE szkic, razem z JEGO kontekstem (adres strony przechodzi na szansę szkicu
   * albo traci `leadId`). Prefill szansy z adresu się nie uruchamia — jej dane nie trafiają do cudzego szkicu.
   */
  const keepDraft = () => {
    const c = draftConflict;
    setDraftConflict(null);
    if (!c || c.fromPicker || !c.other) return;
    const rec = c.other;
    loadState(rec);
    setCtxLead(rec.leadId);
    syncUrlLead(rec.leadId);
    if (rec.leadId != null) void loadPrefill(rec.leadId, { fill: false, offerId: rec.offerId, draft: rec });
  };

  /** Picker szansy w kroku 1 (bez pytania A2): wpisane dane przechodzą do kontekstu wybranej szansy. */
  const pickLead = (picked: { id: number; title: string }) => {
    if (lead && lead.id !== picked.id && draftHasContent(form)) {
      setDraftConflict({ targetLeadId: picked.id, label: draftLabel(form, lead), other: null, fromPicker: true });
      return;
    }
    // Szkic bieżącego kontekstu staje się szkicem tej szansy (stary klucz znika, żeby nie wrócił jako drugi szkic).
    removeDraft(uid, ctxLeadRef.current);
    if (lead && lead.id !== picked.id) loadState(null);
    setCtxLead(picked.id);
    syncUrlLead(picked.id);
    void loadPrefill(picked.id, { fill: true });
  };
  /** Odpięcie szansy NIE czyści pól — to, co wpisane, jest treścią zlecenia „bez szansy”. */
  const unlinkLead = () => {
    removeDraft(uid, ctxLeadRef.current);
    clearLeadState();
    setSelectedOfferId(null);
    draftTitleRef.current = null;
    setCtxLead(null);
    syncUrlLead(null);
  };

  /*
   * R3: zmiana oferty, wg której jest zlecenie. „Podmień kwoty” = warunki z WYBRANEJ oferty (ten sam prefill co
   * arkusz wygranej, `?offerId=`) nadpisują kwoty, kamery, długości, nr V-Tools i linie „Z oferty …” w uwagach;
   * „Zostaw moje kwoty” = zmienia się tylko oferta, z którą pójdzie wygrana.
   */
  const applyOfferSwap = async (replaceAmounts: boolean) => {
    const target = offerSwap;
    if (!target || !lead) return;
    if (!replaceAmounts) {
      setSelectedOfferId(target.id);
      setLeadOffer({ id: target.id, source: target.source, label: target.label, monthlyNet: target.monthlyNet, oneTimeNet: target.oneTimeNet });
      setOfferSwap(null);
      setWinCheck({ state: "idle" });
      return;
    }
    const leadId = lead.id;
    setOfferSwapBusy(true);
    try {
      const res = await leadsApi.orderPrefill(leadId, target.id);
      if (ctxLeadRef.current !== leadId || !res.data) return;
      const p = res.data;
      const prevNotes = offerNotesRef.current;
      const newNotes = typeof p.notes === "string" ? p.notes : "";
      setForm((prev) => {
        const next = { ...prev };
        for (const key of OFFER_TERMS_FIELDS) {
          const v = p[key];
          next[key] = typeof v === "string" ? (NUMERIC_PREFILL_FIELDS.has(key) ? numericTextToField(v) : v) : "";
        }
        if (prevNotes && prev.notes.includes(prevNotes)) next.notes = prev.notes.replace(prevNotes, newNotes);
        else if (!prev.notes.trim()) next.notes = newNotes;
        // Jedyny okres kamer niesie liczbę kamer zlecenia (jak `setCameraCount`), dopóki nikt jej tam nie zmienił.
        const cams = prev.objectServices.filter((r) => r.service === "kamery");
        if (cams.length === 1 && (cams[0].cameraCount ?? null) === numOrNull(prev.cameraCount)) {
          next.objectServices = prev.objectServices.map((r) => (r === cams[0] ? { ...r, cameraCount: numOrNull(next.cameraCount) } : r));
        }
        return next;
      });
      offerNotesRef.current = newNotes;
      setLeadOffer(p.offer ?? null);
      setLeadOffers(p.offers ?? leadOffers);
      setSelectedOfferId(p.selectedOfferId ?? target.id);
      setLeadWin(p.win ?? null);
      setFieldError(null);
      setWinCheck({ state: "idle" });
      setOfferSwap(null);
    } catch (err) {
      setError(err instanceof Error ? `Nie udało się wczytać oferty: ${err.message}` : "Nie udało się wczytać oferty.");
    } finally {
      setOfferSwapBusy(false);
    }
  };

  /** Błąd edytora okresów (zła data, ujemna liczba kamer) blokuje krok „Zakres”. */
  /** I4: pola „w tym GI/OFI” tylko przy tych usługach (GI także z przełącznika „Grupa interwencyjna”). */
  // Rozszerzenie: linie jak w dialogu „Nowe zlecenie” na obiekcie z kartoteki (z zakresu docelowego).
  const expandLines = abonamentLinesOf(scope.targetKeys);
  const hasGiLine = expanding ? expandLines.gi : form.interventionGroup || form.objectServices.some((s) => s.service === "gi");
  const hasOfiLine = expanding ? expandLines.ofi : form.objectServices.some((s) => s.service === "ofi");
  const servicesError = servicesValid || expanding
    ? null
    : "Popraw okresy usług obiektu — sprawdź daty i liczbę kamer.";
  /** Migracja 0128 (D4): „sam montaż” liczy się tylko bez kwoty abonamentu (kwota ≥ 0,01 zł wygrywa — jak backend). */
  const noSubscriptionOn = form.noSubscription && !hasSubscriptionAmount(form.monthlyAmount);
  /** D4/A7: nowy obiekt „sam montaż” nie dostaje okresów usług abonamentowych (dotąd montaż zakładał „Kamery” bez kwoty). */
  const newObjectServices = noSubscriptionOn && !expanding ? withoutSubscriptionServices(form.objectServices) : form.objectServices;

  /** F2-2: kwoty i kamery wpisane dla innego obiektu (albo w drugim trybie) — zapis zablokowany do decyzji. */
  const amountValues: { label: string; value: string }[] = [
    { label: "kamery", value: form.cameraCount },
    { label: "abonament", value: form.monthlyAmount },
    { label: "w tym GI", value: monthlyGi },
    { label: "w tym OFI", value: monthlyOfi },
    { label: "dzierżawa", value: form.rentalAmount },
    { label: "wdrożenie", value: form.setupAmount },
  ].filter((v) => v.value.trim() !== "");
  const amountsStale = amountsGuard.isStale(amountValues.length > 0);
  /** Edycja kwoty przypisuje kwoty bieżącemu obiektowi — ale nie „po cichu” zatwierdza ramki F2-2 (tylko jej przyciski). */
  const touchAmounts = () => {
    if (!amountsStale) amountsGuard.touch();
  };
  const clearAmounts = () => {
    setForm((prev) => ({ ...prev, cameraCount: "", monthlyAmount: "", rentalAmount: "", setupAmount: "", setupNote: "" }));
    setMonthlyGi("");
    setMonthlyOfi("");
    amountsGuard.reset(null);
  };
  /** F2-4/F2-5: świeże okresy WYBRANEGO obiektu jeszcze się wczytują — zapis niedostępny. */
  const scopeLoading = expanding && !!expandObj && scope.linkedLoading;

  const handleNext = () => {
    const result = validateCurrentStep();
    if (!result.ok) {
      showStepError(result);
      return;
    }
    if (wizard.currentStep.id === "scope" && servicesError) {
      setError(servicesError);
      return;
    }
    if (wizard.currentStep.id === "scope") {
      const total = num(form.monthlyAmount) ?? 0;
      const lines = (hasGiLine ? num(monthlyGi) ?? 0 : 0) + (hasOfiLine ? num(monthlyOfi) ?? 0 : 0);
      if (lines > total) {
        showStepError({ ok: false, field: "monthlyAmount", message: "Abonament łączny jest mniejszy niż suma „w tym GI” i „w tym OFI” — popraw kwoty." });
        return;
      }
    }
    setError(null);
    setFieldError(null);
    wizard.next();
  };

  const handleBack = () => {
    setError(null);
    setFieldError(null);
    wizard.back();
  };

  /**
   * A4 (ankieta 2026-11-28): czy wysłanie formularza z szansy może zamknąć ją jako wygraną WSPÓLNĄ ścieżką
   * `POST /leads/:id/win` (ta sama transakcja co arkusz „Wygrana — utwórz zlecenie”: etap „wygrany”, wybrana oferta
   * zaakceptowana, pozostałe zamknięte, zlecenie powiązane, wpis na osi czasu). Tylko gdy formularz dotyczy TEGO
   * SAMEGO klienta i obiektu co szansa — inaczej wygrana założyłaby zlecenie na obiekt szansy, nie na ten z formularza.
   * Wtedy zapis idzie po staremu (`POST /orders` z `leadId`), a ekran potwierdzenia mówi, dlaczego szansa została.
   */
  const winTarget = ((): { ok: true } | { ok: false; reason: string } => {
    if (!lead) return { ok: false, reason: "" };
    if (!leadWin?.possible) return { ok: false, reason: leadWin?.reason ?? "Szansy nie da się teraz oznaczyć jako wygranej" };
    if (!canEdit("handlowy/leady")) return { ok: false, reason: "Nie masz prawa edycji szans — szansę zamknie jej handlowiec na karcie szansy" };
    if (leadObjectDropped) return { ok: false, reason: "Zlecenie zakłada nowy obiekt, a szansa wskazuje obiekt z kartoteki" };
    if (expanding) {
      if (!expandObj || expandObj.id !== leadObjectId) return { ok: false, reason: "Wybrano inny obiekt z kartoteki niż wskazany w szansie" };
    } else {
      if (leadObjectId != null) return { ok: false, reason: "Szansa wskazuje obiekt z kartoteki, a zlecenie zakłada nowy" };
      if (leadContractorId == null && leadPayerNip && normalizeNIP(form.payerNip) !== leadPayerNip) {
        return { ok: false, reason: "NIP płatnika w zleceniu jest inny niż w szansie" };
      }
    }
    // R4: próba wygranej odmówiła z powodu, którego formularz nie naprawi (403, braki wcześniejszych etapów).
    if (winCheck.state === "blocked") return { ok: false, reason: winCheck.message };
    if (skipWin) return { ok: false, reason: "wybrano zapis bez zamykania szansy" };
    return { ok: true };
  })();
  /** R9: szansa przegrana — zlecenia nie wiążemy (backend: 409 LEAD_LOST); wyjście: wznów szansę albo zapisz bez powiązania. */
  const leadLost = !!lead && leadStage === "przegrany";
  /** R3: ofert do wyboru więcej niż jedna — formularz pokazuje wybór, a wygrana zamknie pozostałe. */
  const offerChoice = !!lead && leadOffers.length > 1;

  /** Payload `POST /orders` z bieżącego stanu (także baza body wygranej i próby R4). */
  const buildPayload = (): OrderInput => {
    // Flagi `objectHas*` zostają w payloadzie dla zgodności (starszy backend nie
    // zna okresów), ale liczymy je z listy — nie odwrotnie. Źródłem prawdy są
    // okresy, flagi to ich stan „na dziś” (`activeServiceFlagsOf` = lustro
    // `flagsFromServices` z backendu).
    const flags = activeServiceFlagsOf(
      newObjectServices.filter((s) => !!s.startDate)
    );

    // K2: szansa > „Użyj tego” (tylko gdy NIP w polu to nadal NIP tego kontrahenta).
    const payerContractorId =
      leadContractorId ??
      (existingPayer && normalizeNIP(existingPayer.nip) === normalizeNIP(form.payerNip) ? existingPayer.id : null);
    // A8: dane z wykazu VAT (gdy dotyczą wpisanego NIP-u) i mail do faktur — u NOWEGO kontrahenta.
    const reg = registry && normalizeNIP(registry.nip) === normalizeNIP(form.payerNip) ? registry : null;

    const payload: OrderInput = {
      requesterName: form.requesterName,
      requesterPhone: form.requesterPhone,
      requesterEmail: form.requesterEmail,
      payerName: form.payerName,
      payerNip: normalizeNIP(form.payerNip),
      payerInvoiceEmail: form.payerInvoiceEmail || undefined,
      objectName: form.objectName,
      objectKind: form.objectKind || undefined,
      objectAddress: form.objectAddress || undefined,
      objectCity: form.objectCity || undefined,
      objectLocationUrl: form.objectLocationUrl || undefined,
      contactPerson: form.contactPerson,
      contactPhone: form.contactPhone,
      contactEmail: form.contactEmail || undefined,
      isCameraInstallation: form.isCameraInstallation,
      cameraCount: num(form.cameraCount),
      megaphoneCount: num(form.megaphoneCount),
      // U5: nr V-Tools bywa też przy samym abonamencie — wysyłamy, jeśli jest wpisany (z oferty albo ręcznie).
      vtoolsOfferNumber: form.vtoolsOfferNumber.trim() || undefined,
      monthlyAmount: num(form.monthlyAmount),
      monthlyGi: hasGiLine ? num(monthlyGi) : undefined,
      monthlyOfi: hasOfiLine ? num(monthlyOfi) : undefined,
      contractLengthMonths: num(form.contractLengthMonths),
      rentalAmount: num(form.rentalAmount),
      rentalLengthMonths: num(form.rentalLengthMonths),
      // Migracja 0128 (D2/D4): wdrożenie jednorazowo (+ źródło z oferty) i jawne „sam montaż, bez abonamentu”.
      setupAmount: num(form.setupAmount),
      setupNote: num(form.setupAmount) != null ? form.setupNote.trim() || undefined : undefined,
      noSubscription: noSubscriptionOn,
      invoiceIssuer: form.invoiceIssuer || undefined,
      serviceStartDate: form.serviceStartDate || undefined,
      notes: form.notes || undefined,
      internetIncluded: form.internetIncluded,
      interventionGroup: form.interventionGroup,
      videoReception: form.videoReception,
      installationStartDate: form.isCameraInstallation
        ? form.installationStartDate || undefined
        : undefined,
      status: "new",
      /*
       * Szansa wskazująca kontrahenta albo obiekt z kartoteki PODPINA je, zamiast
       * zakładać kopię: `createContractor` na istniejącym NIP-ie kończy się 409,
       * a drugi obiekt pod tym samym adresem rozdwaja historię. Bez szansy
       * formularz działa jak dotąd — zakłada jedno i drugie.
       */
      leadId: lead?.id,
      salespersonId: leadSalespersonId ?? undefined,
      payerContractorId: payerContractorId ?? undefined,
      objectId: leadObjectId ?? undefined,
      createContractor: payerContractorId === null,
      createObject: leadObjectId === null,
      ...(payerContractorId === null
        ? {
            contractorAddress: reg?.address || undefined,
            contractorCity: reg?.city || undefined,
            contractorPostalCode: reg?.postalCode || undefined,
            contractorEmail: form.payerInvoiceEmail.trim() || undefined,
          }
        : {}),
      // Usługi obiektu jako OKRESY — handlowiec ułożył je w kroku „Zakres”
      // (podpowiedziane z odpowiedzi o montaż kamer i wideorecepcję). D4/A7: „sam montaż” — bez usług abonamentowych.
      objectServices: newObjectServices,
      objectHasCameras: !!flags.hasCameras,
      objectCameraCount: flags.cameraCount,
      objectHasSswin: !!flags.hasSswin,
      objectHasVideoreception: !!flags.hasVideoreception,
      objectHasOfi: !!flags.hasOfi,
      objectHasVideoverification: !!flags.hasVideoverification,
      objectHasKd: !!flags.hasKd,
      objectHasGi: !!flags.hasGi,
      // A13: typ instalacji z formularza (dotąd na sztywno „new”).
      objectInstallationType: form.objectInstallationType === "takeover" ? "takeover" : "new",
    };
    if (expanding && expandObj) {
      /*
       * Rozszerzenie = ten sam payload, co dialog „Nowe zlecenie” na obiekcie z kartoteki (OrderForm): płatnik i obiekt
       * z kartoteki, `objectServices` = pełny stan docelowy (usługi obiektu ∪ przełączniki ∪ dopisane chipy), flagi
       * `objectHas*` puste (liczone z okresów zakładanego obiektu, którego tu nie ma). Kartoteka zmieni się dopiero
       * po „Wprowadź do kartoteki” na karcie zlecenia.
       */
      Object.assign(payload, {
        payerName: expandObj.contractorName || form.payerName,
        payerNip: normalizeNIP(expandObj.contractorNip || form.payerNip),
        payerContractorId: expandObj.contractorId,
        createContractor: false,
        contractorAddress: undefined,
        contractorCity: undefined,
        contractorPostalCode: undefined,
        contractorEmail: undefined,
        objectId: expandObj.id,
        createObject: false,
        objectName: expandObj.name,
        objectAddress: expandObj.address ?? undefined,
        objectCity: expandObj.city ?? undefined,
        objectKind: undefined,
        objectLocationUrl: undefined,
        objectServices: scope.buildTargetPeriods(),
        // F2-2: liczba kamer bez usługi kamer w zakresie docelowym nic nie znaczy — nie wysyłamy jej.
        cameraCount: scope.targetKeys.includes("kamery") ? num(form.cameraCount) : undefined,
        objectHasCameras: false,
        objectCameraCount: null,
        objectHasSswin: false,
        objectHasVideoreception: false,
        objectHasOfi: false,
        objectHasVideoverification: false,
        objectHasKd: false,
        objectHasGi: false,
      } satisfies Partial<OrderInput>);
    }

    return payload;
  };

  /** R4: braki z bramki wygranej → pola formularza (tylko te, które formularz ma w widocznych krokach). */
  const winFieldsOf = (missing: string[]) =>
    missing
      .filter((m): m is keyof OrderIntakeFormState => m in WIN_FIELD_LABELS && m in FIELD_STEP)
      .filter((m) => wizard.visibleSteps.some((st) => st.id === FIELD_STEP[m]))
      .map((m) => ({ field: m, label: WIN_FIELD_LABELS[m] ?? String(m) }));

  /**
   * R4: klasyfikacja odmowy wygranej. `data` = braki/błędy pól formularza (pokazujemy przy polach; użytkownik
   * uzupełni albo jawnie zapisze bez zamykania szansy); `blocked` = wszystko inne (403, braki etapów spoza
   * formularza, reguły kartoteki) — zapis idzie starą ścieżką `POST /orders` z `leadId`, jak przed naprawą A4.
   */
  const classifyWinError = (err: unknown):
    | { kind: "data"; message: string; fields: { field: keyof OrderIntakeFormState; label: string }[] }
    | { kind: "blocked"; message: string }
    | { kind: "has-order"; message: string; orderId: number; orderNumber: string | null } => {
    const message = err instanceof Error ? err.message : "Wygrana szansy nie przeszła";
    const raw = (err as { rawMessage?: string })?.rawMessage ?? message;
    const code = apiErrorCode(err);
    const body = apiErrorBody(err);
    if (code === "LEAD_HAS_ORDER" && typeof body?.orderId === "number") {
      return { kind: "has-order", message: raw, orderId: body.orderId, orderNumber: typeof body.orderNumber === "string" ? body.orderNumber : null };
    }
    if (apiErrorStatus(err) === 403) return { kind: "blocked", message: raw };
    const missing = apiErrorMissing(err);
    if (code === "WIN_MISSING") {
      const fields = winFieldsOf(missing);
      // Brak, którego nie ma w formularzu (wcześniejsze etapy szansy), blokuje wygraną, ale nie zapis zlecenia.
      if (fields.length === missing.length && fields.length > 0) return { kind: "data", message: raw, fields };
      return { kind: "blocked", message: raw };
    }
    const field = fieldFromServerError(raw, missing);
    if (field && FIELD_STEP[field] && wizard.visibleSteps.some((st) => st.id === FIELD_STEP[field])) {
      return { kind: "data", message: raw, fields: [{ field, label: WIN_FIELD_LABELS[field] ?? String(field) }] };
    }
    return { kind: "blocked", message: raw };
  };

  /*
   * R4 (a): próba wygranej przed „Wyślij” — na kroku podsumowania (i po każdej zmianie danych na nim) formularz pyta
   * `POST /leads/:id/win` z `dryRun`. Braki pokazuje przy polach i w podsumowaniu, zanim ktoś kliknie „Wyślij”.
   */
  const winPossible = !!lead && !!leadWin?.possible && canEdit("handlowy/leady") && !leadObjectDropped && !leadLost;
  const checkSeq = useRef(0);
  const onSummary = wizard.currentStep.id === "summary";
  const formSig = JSON.stringify(form) + `|${mode}|${expandObj?.id ?? ""}|${selectedOfferId ?? ""}|${scope.targetKeys.join(",")}`;
  useEffect(() => {
    if (!onSummary || !winPossible || !lead || skipWin) return;
    if (expanding && (!expandObj || expandObj.id !== leadObjectId)) return;
    if (!expanding && leadContractorId == null && leadPayerNip && normalizeNIP(form.payerNip) !== leadPayerNip) return;
    const seq = ++checkSeq.current;
    const leadId = lead.id;
    setWinCheck({ state: "checking" });
    const t = window.setTimeout(() => {
      leadsApi
        .winCheck(leadId, buildWinBody(buildPayload()))
        .then(() => {
          if (checkSeq.current === seq) setWinCheck({ state: "ok" });
        })
        .catch((err) => {
          if (checkSeq.current !== seq) return;
          const r = classifyWinError(err);
          if (r.kind === "data") setWinCheck({ state: "data", message: r.message, fields: r.fields });
          else if (r.kind === "blocked") setWinCheck({ state: "blocked", message: r.message });
          else setWinCheck({ state: "idle" });
        });
    }, 350);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onSummary, winPossible, lead?.id, formSig, skipWin]);
  /** R4: braki wygranej przy polu (bursztynowa notka; nie blokuje „Dalej” — zapis bez wygranej jest możliwy). */
  const winHint = (k: keyof OrderIntakeFormState) =>
    winCheck.state === "data" && !skipWin && !fieldMsg(k) && winCheck.fields.some((f) => f.field === k) ? (
      <p className="text-xs text-amber-700" data-testid={`intake-win-hint-${k}`}>
        Wymagane, żeby wysłanie zamknęło szansę jako wygraną.
      </p>
    ) : null;
  const winMissingInStep = (stepId: OrderIntakeStep["id"]) =>
    winCheck.state === "data" && !skipWin ? winCheck.fields.filter((f) => FIELD_STEP[f.field] === stepId) : [];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // If not on the last step, "Enter" acts as Dalej.
    if (!wizard.isLast) {
      handleNext();
      return;
    }

    // U2: „Wyślij” sprawdza CAŁOŚĆ — błąd z wcześniejszego kroku przenosi do tego kroku i podświetla pole.
    const result = validateSteps(wizard.visibleSteps, form, validateIntakeStep);
    if (!result.ok) {
      showStepError(result);
      return;
    }
    if (!expanding && !validateNIP(form.payerNip)) {
      showStepError({ ok: false, stepId: "payer", field: "payerNip", message: "Podaj prawidłowy NIP płatnika (10 cyfr)." });
      return;
    }
    if (servicesError) {
      wizard.goTo("scope");
      setError(servicesError);
      return;
    }
    if (scopeLoading) {
      setError("Wczytuję usługi obiektu — zapis będzie możliwy za chwilę.");
      return;
    }
    if (amountsStale) {
      setError("Zmieniono obiekt — sprawdź zakres i kwoty: wyczyść je albo potwierdź „Zostaw” w ramce u góry formularza.");
      return;
    }
    {
      const total = num(form.monthlyAmount) ?? 0;
      const lines = (hasGiLine ? num(monthlyGi) ?? 0 : 0) + (hasOfiLine ? num(monthlyOfi) ?? 0 : 0);
      if (lines > total) {
        showStepError({ ok: false, stepId: "scope", field: "monthlyAmount", message: "Abonament łączny jest mniejszy niż suma „w tym GI” i „w tym OFI” — popraw kwoty." });
        return;
      }
    }
    // R9: przegranej szansy nie wiążemy — jasna droga wyjścia zamiast zapisu, który i tak zostanie odrzucony.
    if (leadLost) {
      setError(`Szansa „${lead?.title}” jest przegrana — zlecenia nie można z nią powiązać. Wznów szansę na jej karcie albo zapisz zlecenie bez powiązania z szansą (przyciski w podsumowaniu).`);
      return;
    }
    setError(null);
    setFieldError(null);
    setErrorLeadLink(false);
    setErrorOrder(null);

    const payload = buildPayload();

    setLoading(true);
    try {
      let orderId: number | null = null;
      let orderNumber = "";
      let objectId: number | null = null;
      let warns: string[] = [];
      let leadOutcome: { id: number; title: string; won: boolean; reason: string | null } | null = null;
      /** R4 (b): powód, dla którego wygrana nie przeszła, a zlecenie poszło starą ścieżką. */
      let fallbackReason: string | null = null;
      if (lead && winTarget.ok) {
        // A4: wspólna ścieżka wygranej z danymi formularza (bez własnych reguł — bramki i transakcja są tam).
        try {
          const res = await leadsApi.win(lead.id, buildWinBody(payload));
          orderId = res.data?.orderId ?? null;
          orderNumber = res.data?.orderNumber ?? "";
          objectId = res.data?.objectId ?? null;
          warns = warningsOf(res.data);
          leadOutcome = { id: lead.id, title: lead.title, won: true, reason: null };
        } catch (err) {
          const r = classifyWinError(err);
          if (r.kind !== "blocked") throw err;
          // R4 (b): odmowa, która nie jest błędem danych formularza — zapis jak przed A4 (`POST /orders` z `leadId`).
          fallbackReason = r.message;
          setWinCheck({ state: "blocked", message: r.message });
        }
      }
      if (orderId == null && !orderNumber) {
        const res = await createOrder(payload);
        orderId = res.data?.id ?? null;
        orderNumber = res.data?.orderNumber ?? "";
        objectId = res.data?.objectId ?? null;
        warns = warningsOf(res.data);
        if (lead) {
          leadOutcome = {
            id: lead.id,
            title: lead.title,
            won: false,
            reason: fallbackReason ?? (winTarget.ok ? null : winTarget.reason),
          };
        }
      }
      // A3: po udanym zapisie czyścimy CAŁY stan (pola, tryb, obiekt, szansa) i `?leadId=` z adresu.
      resetFormState();
      onCreated?.();
      /*
       * Zlecenie z szansy, która została WYGRANA, wraca NA KARTĘ ZLECENIA: handlowiec przyszedł tu z lejka po
       * konkretny dokument. R9 (ADV3-3): z ostrzeżeniami zostajemy na ekranie potwierdzenia (z „Otwórz zlecenie”).
       * A4: szansa NIE zamknięta — ekran potwierdzenia mówi dlaczego i prowadzi do karty szansy.
       */
      if (leadOutcome?.won && orderId && warns.length === 0) {
        navigate(`/orders/${orderId}`);
        return;
      }
      setCreatedWarnings(warns);
      setCreatedNumber(orderNumber);
      setCreatedId(orderId);
      setCreatedObjectId(objectId);
      setCreatedLead(leadOutcome);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Wystąpił błąd podczas tworzenia zlecenia.";
      const code = apiErrorCode(err);
      const body = apiErrorBody(err);
      // H1: szansa ma już zlecenie (np. poprzednie „Wyślij” zapisało, a odpowiedź nie dotarła) — prowadzimy do niego.
      if (code === "LEAD_HAS_ORDER" && typeof body?.orderId === "number") {
        setErrorOrder({ id: body.orderId, number: typeof body.orderNumber === "string" ? body.orderNumber : null });
        setError(`${(err as { rawMessage?: string })?.rawMessage ?? message}. Jeśli to Twoje poprzednie wysłanie — zlecenie jest zapisane.`);
        return;
      }
      // R9: szansa przegrana / w koszu (zmieniona w międzyczasie) — komunikat serwera ma drogę wyjścia.
      if (code === "LEAD_LOST" || code === "LEAD_DELETED") {
        if (code === "LEAD_LOST") setLeadStage("przegrany");
        setError((err as { rawMessage?: string })?.rawMessage ?? message);
        return;
      }
      // A9/U3: błąd serwera przypisany do pola → przejście do jego kroku i podświetlenie.
      const field = fieldFromServerError((err as { rawMessage?: string })?.rawMessage ?? message, apiErrorMissing(err));
      const missing = apiErrorMissing(err);
      let msg = message;
      if (code === "WIN_MISSING") {
        // R4 (a): braki wygranej w polach formularza — przy polach, z wyborem „Zapisz bez zamykania szansy”.
        const fields = winFieldsOf(missing);
        setWinCheck({ state: "data", message: (err as { rawMessage?: string })?.rawMessage ?? message, fields });
        msg = `${message}. Uzupełnij pola (zaznaczone w krokach) albo w podsumowaniu wybierz „Zapisz zlecenie bez zamykania szansy”.`;
      }
      const stepId = field ? FIELD_STEP[field] : undefined;
      if (field && stepId && wizard.visibleSteps.some((st) => st.id === stepId)) {
        showStepError({ ok: false, field, stepId, message: msg });
      } else {
        setError(msg);
      }
      // Braki z wcześniejszych etapów szansy (bramka wygranej) uzupełnia się na karcie szansy.
      setErrorLeadLink(!!lead && missing.some((m) => !(m in FIELD_STEP)));
    } finally {
      setLoading(false);
    }
  };

  /** A4: payload formularza → body `POST /leads/:id/win` (te same nazwy pól; puste = jawnie puste). */
  const buildWinBody = (p: OrderInput): LeadWinInput => {
    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const body: Partial<LeadWinInput> & Record<string, unknown> = {
      requesterName: p.requesterName,
      requesterPhone: p.requesterPhone,
      requesterEmail: p.requesterEmail,
      payerName: p.payerName,
      payerNip: p.payerNip,
      payerInvoiceEmail: form.payerInvoiceEmail,
      objectName: p.objectName,
      ...(expanding ? {} : { objectKind: form.objectKind, objectAddress: form.objectAddress, objectCity: form.objectCity, objectLocationUrl: form.objectLocationUrl }),
      contactPerson: p.contactPerson,
      contactPhone: p.contactPhone,
      contactEmail: form.contactEmail,
      isCameraInstallation: p.isCameraInstallation ?? false,
      cameraCount: p.cameraCount ?? null,
      megaphoneCount: p.megaphoneCount ?? null,
      internetIncluded: p.internetIncluded ?? false,
      interventionGroup: p.interventionGroup ?? false,
      videoReception: p.videoReception ?? false,
      vtoolsOfferNumber: form.vtoolsOfferNumber,
      monthlyAmount: p.monthlyAmount ?? null,
      monthlyGi: p.monthlyGi ?? null,
      monthlyOfi: p.monthlyOfi ?? null,
      contractLengthMonths: p.contractLengthMonths ?? null,
      rentalAmount: p.rentalAmount ?? null,
      rentalLengthMonths: p.rentalLengthMonths ?? null,
      // Migracja 0128: wdrożenie do POLA zlecenia (opis „wg oferty” liczy serwer) i jawne „bez abonamentu” (bramka wygranej).
      setupAmount: p.setupAmount ?? null,
      ...(p.noSubscription ? { noSubscription: true } : {}),
      invoiceIssuer: form.invoiceIssuer,
      // Rozszerzenie: „puste = od dziś” (jak przy `POST /orders`) — wygrana wymaga jawnej daty.
      serviceStartDate: form.serviceStartDate || (expanding ? todayIso : ""),
      installationStartDate: form.isCameraInstallation ? form.installationStartDate : "",
      notes: form.notes,
      objectServices: (p.objectServices ?? []) as LeadWinInput["objectServices"],
      ...(expanding ? {} : { objectInstallationType: p.objectInstallationType === "takeover" ? "takeover" : "new" }),
      ...(p.createContractor
        ? {
            contractorAddress: p.contractorAddress ?? "",
            contractorCity: p.contractorCity ?? "",
            contractorPostalCode: p.contractorPostalCode ?? "",
            contractorEmail: p.contractorEmail ?? "",
          }
        : {}),
    };
    // R3: wygrana z ofertą WYBRANĄ w formularzu (domyślnie ta, którą wskazuje szansa); bez oferty — „bez oferty”.
    return (selectedOfferId != null ? { ...body, offerId: selectedOfferId } : { ...body, noOffer: true }) as LeadWinInput;
  };

  /** U10: podgląd maila do klienta z ekranu potwierdzenia (ten sam dialog co ikona na liście zleceń). */
  const openMailPreview = async () => {
    if (createdId == null) return;
    setMailLoading(true);
    try {
      const res = await getOrder(createdId);
      if (res.data) setMailOrder(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Nie udało się wczytać zlecenia do podglądu maila.");
    } finally {
      setMailLoading(false);
    }
  };

  if (createdNumber !== null) {
    return (
      <Card className="max-w-2xl">
        <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
          <div className="rounded-full bg-green-100 p-3">
            <Check className="h-8 w-8 text-green-600" />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-slate-900">
              Utworzono zlecenie {createdNumber}
            </h3>
            <p className="mt-1 text-sm text-slate-500">
              Zlecenie zostało zapisane i pojawi się na liście zleceń.
            </p>
          </div>
          {createdLead && (
            <div
              className={`w-full rounded-md border px-3 py-2 text-left text-sm ${
                createdLead.won ? "border-green-200 bg-green-50 text-green-900" : "border-amber-300 bg-amber-50 text-amber-900"
              }`}
              data-testid="order-created-lead"
            >
              {createdLead.won ? (
                <p className="flex items-start gap-2">
                  <Trophy className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Szansa{" "}
                    <Link to={`/handlowy/leady/${createdLead.id}`} className="font-semibold underline underline-offset-2">
                      {createdLead.title}
                    </Link>{" "}
                    oznaczona jako <strong>wygrana</strong> — oferta zaakceptowana, pozostałe zamknięte.
                  </span>
                </p>
              ) : (
                <p className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Zlecenie powiązano z szansą{" "}
                    <Link to={`/handlowy/leady/${createdLead.id}`} className="font-semibold underline underline-offset-2">
                      {createdLead.title}
                    </Link>
                    , ale <strong>szansa nie zmieniła etapu</strong>
                    {createdLead.reason ? ` (${createdLead.reason})` : ""}. Jeśli sprzedaż jest domknięta, oznacz ją na
                    karcie szansy.
                  </span>
                </p>
              )}
            </div>
          )}
          <WarningsList
            warnings={createdWarnings}
            title="Zlecenie zapisane — sprawdź przed dalszą pracą:"
            className="w-full text-left"
            testId="order-created-warnings"
          />
          <div className="flex flex-wrap items-center justify-center gap-2">
            {createdId !== null && (
              <Button variant="outline" onClick={() => navigate(`/orders/${createdId}`)}>
                <ExternalLink className="mr-2 h-4 w-4" />
                Otwórz zlecenie
              </Button>
            )}
            {createdObjectId !== null && canView("objects") && (
              <Button variant="outline" onClick={() => navigate(`/objects/${createdObjectId}`)} data-testid="order-created-object">
                <Building2 className="mr-2 h-4 w-4" />
                Otwórz obiekt
              </Button>
            )}
            {createdId !== null && (
              <Button variant="outline" onClick={() => void openMailPreview()} disabled={mailLoading} data-testid="order-created-mail">
                <Mail className="mr-2 h-4 w-4" />
                {mailLoading ? "Wczytuję…" : "Podgląd maila do klienta"}
              </Button>
            )}
            <Button
              onClick={resetForm}
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              <Plus className="mr-2 h-4 w-4" />
              Dodaj kolejne zlecenie
            </Button>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <OrderMailPreviewDialog
            order={mailOrder}
            open={mailOrder !== null}
            onClose={() => setMailOrder(null)}
            canSend={canEdit("orders")}
          />
        </CardContent>
      </Card>
    );
  }

  // A2: szkic z innego kontekstu — pytanie, zanim cokolwiek się zmiesza.
  if (draftConflict) {
    return (
      <Card>
        <CardContent className="space-y-4 p-6" data-testid="intake-draft-conflict">
          <div className="flex items-start gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="space-y-1">
              <p className="font-semibold">Masz niedokończony szkic dla {draftConflict.label} — wczytać czy zacząć od nowa?</p>
              <p className="text-sm">
                {draftConflict.fromPicker
                  ? "Wybrałeś inną szansę, a formularz jest wypełniony danymi poprzedniej — nie mieszamy danych dwóch klientów."
                  : draftConflict.targetLeadId != null
                    ? "Otwierasz formularz dla innej szansy. Szkic jej nie dotyczy — nie mieszamy danych dwóch klientów."
                    : "Otwierasz formularz bez szansy, a szkic dotyczy innego zlecenia."}{" "}
                {draftConflict.fromPicker
                  ? "„Zacznij od nowa” usuwa wpisane dane i wczytuje wybraną szansę."
                  : "„Wczytaj szkic” wraca do szkicu (bez danych z innej szansy), „Zacznij od nowa” usuwa szkic."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={keepDraft} data-testid="intake-draft-keep">
              {draftConflict.fromPicker
                ? "Zostań przy wpisanych danych"
                : `Wczytaj szkic${draftConflict.other?.leadId != null ? ` (szansa „${draftConflict.other.leadTitle ?? `#${draftConflict.other.leadId}`}”)` : ""}`}
            </Button>
            <Button onClick={startFresh} className="bg-indigo-600 text-white hover:bg-indigo-700" data-testid="intake-draft-fresh">
              Zacznij od nowa
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const { currentStep, stepIndex, totalSteps, isFirst, isLast } = wizard;
  const progress = ((stepIndex + 1) / totalSteps) * 100;

  /** U2: wiersze podsumowania (etykieta, wartość) per krok — tylko kroki widoczne w tym przebiegu. */
  const yn = (b: boolean) => (b ? "Tak" : "Nie");
  const zl = (t: string) => {
    const n = num(t);
    return n == null ? "" : formatCurrency(n);
  };
  const plDate = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso);
  const summaryGroups: { step: OrderIntakeStep["id"]; title: string; rows: [string, string][] }[] = [
    { step: "requester" as const, title: "Osoba zlecająca", rows: [["Osoba", form.requesterName], ["Telefon", form.requesterPhone], ["Email", form.requesterEmail]] as [string, string][] },
    {
      step: "payer" as const,
      title: "Płatnik",
      rows: [
        ["Nazwa", expanding ? expandObj?.contractorName ?? "" : form.payerName],
        ["NIP", expanding ? expandObj?.contractorNip ?? "" : form.payerNip],
        ["Mail do faktur", form.payerInvoiceEmail],
        ["Faktury wystawia", form.invoiceIssuer],
      ] as [string, string][],
    },
    {
      step: "questions" as const,
      title: "Pytania",
      rows: [
        ["Montaż", yn(form.isCameraInstallation)],
        ["Internet", yn(form.internetIncluded)],
        ["Grupa interwencyjna", yn(form.interventionGroup)],
        ["Wideo recepcja", yn(form.videoReception)],
      ] as [string, string][],
    },
    {
      step: (expanding ? "location" : "object") as OrderIntakeStep["id"],
      title: "Obiekt",
      rows: [
        ["Nazwa", expanding ? expandObj?.name ?? "" : form.objectName],
        ["Adres", expanding ? [expandObj?.address, expandObj?.city].filter(Boolean).join(", ") : [form.objectAddress, form.objectCity].filter(Boolean).join(", ")],
        ...(expanding
          ? []
          : ([
              ["Pinezka", form.objectLocationUrl ? "ustawiona" : ""],
              ["Rodzaj", form.objectKind],
              ["Typ instalacji", installationTypeLabels[form.objectInstallationType] ?? form.objectInstallationType],
            ] as [string, string][])),
        ["Kontakt na miejscu", [form.contactPerson, form.contactPhone, form.contactEmail].filter(Boolean).join(" · ")],
      ] as [string, string][],
    },
    {
      step: "scope" as const,
      title: "Zakres i warunki",
      rows: [
        ["Nr oferty V-Tools", form.vtoolsOfferNumber],
        ["Kamery / megafony", [form.cameraCount, form.megaphoneCount].map((v) => v.trim() || "—").join(" / ")],
        [
          expanding ? "Abonament łącznie po zmianie" : "Abonament",
          noSubscriptionOn ? "bez abonamentu — sam montaż / jednorazowo" : zl(form.monthlyAmount),
        ],
        ...(hasGiLine && monthlyGi.trim() ? ([["w tym GI", zl(monthlyGi)]] as [string, string][]) : []),
        ...(hasOfiLine && monthlyOfi.trim() ? ([["w tym OFI", zl(monthlyOfi)]] as [string, string][]) : []),
        ["Dzierżawa", form.rentalAmount.trim() ? `${zl(form.rentalAmount)}${form.rentalLengthMonths.trim() ? ` · ${form.rentalLengthMonths} mies.` : ""}` : ""],
        ["Kontrakt", form.contractLengthMonths.trim() ? `${form.contractLengthMonths} mies.` : ""],
        ["Wdrożenie jednorazowo", form.setupAmount.trim() ? `${zl(form.setupAmount)}${form.setupNote.trim() ? ` (${form.setupNote.trim()})` : ""}` : ""],
        [
          "Usługi",
          (expanding ? scope.targetKeys.map((k) => objectServiceLabels[k] ?? String(k)) : newObjectServices.map((sv) => `${objectServiceLabels[sv.service] ?? sv.service} od ${plDate(sv.startDate)}${sv.endDate ? ` do ${plDate(sv.endDate)}` : ""}`)).join(", "),
        ],
      ] as [string, string][],
    },
    {
      step: "terms" as const,
      title: "Terminy i uwagi",
      rows: [
        ...(form.isCameraInstallation ? ([["Montaż od", plDate(form.installationStartDate)]] as [string, string][]) : []),
        [expanding ? "Data zmiany" : "Start usługi", plDate(form.serviceStartDate) || (expanding ? "od dziś" : "")],
        ["Uwagi", form.notes.length > 200 ? `${form.notes.slice(0, 200)}…` : form.notes],
      ] as [string, string][],
    },
  ];

  /** R3: wybór oferty, wg której jest zlecenie (krok „Zakres” i podsumowanie). */
  const offerChoiceEl = offerChoice ? (
    <div className="space-y-2 rounded-md border border-indigo-200 bg-indigo-50/60 p-3" data-testid="intake-offer-choice">
      <Label htmlFor="intake-offer-select" className="text-slate-700">
        Zlecenie wg oferty
      </Label>
      <select
        id="intake-offer-select"
        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
        value={offerSwap?.id ?? selectedOfferId ?? ""}
        disabled={offerSwapBusy}
        onChange={(e) => {
          const id = Number(e.target.value);
          const o = leadOffers.find((x) => x.id === id) ?? null;
          setOfferSwap(o && o.id !== selectedOfferId ? o : null);
        }}
        data-testid="intake-offer-select"
      >
        {selectedOfferId == null && <option value="">— wybierz ofertę —</option>}
        {leadOffers.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
            {o.monthlyNet ? ` · abonament ${formatCurrency(o.monthlyNet)}` : ""}
            {o.oneTimeNet ? ` · jednorazowo ${formatCurrency(o.oneTimeNet)}` : ""}
            {o.contractMonths ? ` · ${o.contractMonths} mies.` : ""}
          </option>
        ))}
      </select>
      {offerSwap ? (
        <div className="space-y-2 text-sm text-slate-800" data-testid="intake-offer-swap">
          <p>Podmienić kwoty na wartości z oferty {offerSwap.label}? (abonament, kamery, długość umowy, dzierżawa, nr V-Tools i linia „Z oferty …” w uwagach)</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => void applyOfferSwap(true)} disabled={offerSwapBusy} className="bg-indigo-600 text-white hover:bg-indigo-700" data-testid="intake-offer-swap-yes">
              {offerSwapBusy ? "Wczytuję…" : "Podmień kwoty"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void applyOfferSwap(false)} disabled={offerSwapBusy} data-testid="intake-offer-swap-keep">
              Zostaw moje kwoty
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOfferSwap(null)} disabled={offerSwapBusy}>
              Anuluj
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-slate-600">
          Szansa ma {leadOffers.length} oferty do wyboru. Wygrana zaakceptuje wybraną, a pozostałe zostaną oznaczone jako
          odrzucone.
        </p>
      )}
    </div>
  ) : null;

  /** R9: szansa przegrana — droga wyjścia zamiast zapisu, który backend odrzuci. */
  const leadLostEl = leadLost && lead ? (
    <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="intake-lead-lost">
      <p>
        Szansa „{lead.title}” jest <strong>przegrana</strong> — zlecenia nie można z nią powiązać. Jeśli klient wrócił,
        wznów szansę na jej karcie („Wznów”) i otwórz formularz ponownie; jeśli to inne zlecenie — zapisz je bez powiązania.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/handlowy/leady/${lead.id}`)} data-testid="intake-lead-lost-open">
          <Handshake className="mr-2 h-4 w-4" />
          Wznów szansę (karta szansy)
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => { unlinkLead(); setError(null); }} data-testid="intake-lead-lost-unlink">
          Zapisz bez powiązania z szansą
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <Card>
      <CardContent className="p-6">
        {/* U1 (ankieta 2026-11-28): co to za formularz i co się stanie po wysłaniu. */}
        <p className="mb-4 text-sm text-slate-600" data-testid="intake-intro">
          Ankieta przyjęcia zlecenia: przejdź kroki, sprawdź podsumowanie i wyślij. Zapis zakłada zlecenie (status „Nowe”)
          {expanding ? " na obiekcie z kartoteki" : ", a w razie potrzeby kontrahenta i obiekt w kartotece"} — usługi
          i kwoty obiektu zmieniają się dopiero po „Wprowadź do kartoteki” na karcie zlecenia. Szkic zapisuje się sam na tym
          urządzeniu.
        </p>
        {/* Pochodzenie zlecenia — widoczne w KAŻDYM kroku, bo decyduje o tym,
            skąd wzięły się wypełnione pola i dokąd wróci zapis. */}
        {lead && (
          <div
            className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-900"
            data-testid="zlecenie-lead-banner"
          >
            <Handshake className="h-4 w-4 shrink-0" />
            <span>
              Zlecenie z szansy:{" "}
              <Link
                to={`/handlowy/leady/${lead.id}`}
                className="font-semibold underline underline-offset-2"
                data-testid="zlecenie-lead-link"
              >
                {lead.title}
              </Link>
            </span>
            {leadNotice && (
              <span className="w-full text-xs font-medium text-amber-700">{leadNotice}</span>
            )}
            {leadOffer && (
              <span className="w-full text-xs text-indigo-800" data-testid="zlecenie-lead-offer">
                {offerChoice ? "Zlecenie wg oferty (do zmiany w kroku „Zakres”): " : "Kwoty i warunki z oferty: "}
                <strong>{leadOffer.label}</strong>
                {leadOffer.monthlyNet ? ` · abonament ${formatCurrency(leadOffer.monthlyNet)}` : ""}
                {leadOffer.oneTimeNet ? ` · jednorazowo ${formatCurrency(leadOffer.oneTimeNet)}` : ""}
              </span>
            )}
            {!leadNotice && !leadLost && (
              <span className="w-full text-xs text-indigo-800" data-testid="zlecenie-lead-win">
                {winTarget.ok
                  ? winCheck.state === "data"
                    ? "Wysłanie zamknie szansę jako wygraną po uzupełnieniu braków (lista w podsumowaniu) — albo zapiszesz zlecenie bez zamykania szansy."
                    : "Wysłanie zamknie szansę jako wygraną (oferta zaakceptowana, pozostałe zamknięte)."
                  : `Wysłanie NIE zmieni etapu szansy${"reason" in winTarget && winTarget.reason ? ` — ${winTarget.reason}` : ""}.`}
              </span>
            )}
            {leadObjectDropped && !expanding && (
              <span className="w-full text-xs text-indigo-800" data-testid="zlecenie-lead-object-dropped">
                Szansa wskazuje obiekt „{leadObjectDropped.name}” — przełączono na „Nowy obiekt”, więc zapis założy NOWY
                obiekt (szansa zostanie powiązana ze zleceniem).
              </span>
            )}
            {leadKind === "odnowienie" && (
              <span className="w-full text-xs text-indigo-800" data-testid="zlecenie-lead-renewal">
                Szansa „odnowienie / zmiana warunków” — zmianę warunków zapisuje wygrana na karcie szansy (bez zlecenia).
                Formularz nie przełącza się sam na rozszerzenie.
              </span>
            )}
          </div>
        )}
        {leadLostEl && <div className="mb-4">{leadLostEl}</div>}

        {/* Ekipa F: co przyjmujemy — nowy obiekt czy rozszerzenie usługi na obiekcie z kartoteki. */}
        <div className="mb-4 space-y-3" data-testid="intake-mode">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Rodzaj zlecenia">
            {(
              [
                { id: "new", label: "Nowy obiekt", hint: "Zakładamy kontrahenta (jeśli go nie ma) i nowy obiekt", Icon: Plus },
                { id: "expand", label: "Rozszerzenie usługi na istniejącym obiekcie", hint: "Obiekt z kartoteki — dopisujesz usługi, kamery, kwotę", Icon: Layers },
              ] as const
            ).map(({ id, label, hint, Icon }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={mode === id}
                onClick={() => switchMode(id)}
                data-testid={`intake-mode-${id}`}
                className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
                  mode === id
                    ? "border-indigo-500 bg-indigo-50 text-indigo-900"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  <span className="block text-sm font-semibold">{label}</span>
                  <span className="block text-xs text-slate-500">{hint}</span>
                </span>
              </button>
            ))}
          </div>

          {expanding && (
            <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3" data-testid="intake-expand">
              {expandObj ? (
                <div className="space-y-2" data-testid="intake-expand-object">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">
                        {expandObj.name}{" "}
                        <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                          {statusLabels[expandObj.status] ?? expandObj.status}
                        </span>
                      </p>
                      <p className="text-xs text-slate-600">
                        {[expandObj.address, expandObj.city].filter(Boolean).join(", ") || "bez adresu w kartotece"}
                      </p>
                      <p className="text-xs text-slate-600">
                        Kontrahent: <strong>{expandObj.contractorName}</strong>
                        {expandObj.contractorNip ? ` · NIP ${expandObj.contractorNip}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <a
                        href={`/objects/${expandObj.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline"
                      >
                        Kartoteka <ExternalLink className="h-3 w-3" aria-hidden />
                      </a>
                      <button
                        type="button"
                        className="text-xs text-slate-500 underline hover:text-slate-700"
                        onClick={() => setExpandObj(null)}
                        data-testid="intake-expand-change"
                      >
                        Zmień obiekt
                      </button>
                    </div>
                  </div>
                  {canSeeAmounts ? (
                    objectDetails && (
                      <p className="text-xs text-slate-700" data-testid="intake-object-amounts">
                        Obecnie: abonament{" "}
                        <strong>
                          {formatCurrency((objectDetails.monthlyZdw ?? 0) + (objectDetails.monthlyOfi ?? 0) + (objectDetails.monthlyGi ?? 0))}
                        </strong>{" "}
                        (ZDW {formatCurrency(objectDetails.monthlyZdw ?? 0)}
                        {objectDetails.monthlyOfi ? `, OFI ${formatCurrency(objectDetails.monthlyOfi)}` : ""}
                        {objectDetails.monthlyGi ? `, GI ${formatCurrency(objectDetails.monthlyGi)}` : ""})
                        {objectDetails.monthlyRental ? ` · dzierżawa ${formatCurrency(objectDetails.monthlyRental)}` : ""}
                        {objectDetails.cameraCount != null ? ` · kamery ${objectDetails.cameraCount}` : ""}
                        {objectDetails.expectedEndDate
                          ? ` · koniec umowy ${objectDetails.expectedEndDate.slice(8, 10)}.${objectDetails.expectedEndDate.slice(5, 7)}.${objectDetails.expectedEndDate.slice(0, 4)}`
                          : ""}
                      </p>
                    )
                  ) : leadObjectAmounts && expandObj.id === leadObjectId ? (
                    <p className="text-xs text-slate-700" data-testid="intake-object-amounts-lead">
                      Obecnie (z szansy): abonament <strong>{formatCurrency(leadObjectAmounts.monthlyTotal ?? 0)}</strong>
                      {leadObjectAmounts.monthlyGi ? ` (GI ${formatCurrency(leadObjectAmounts.monthlyGi)})` : ""}
                      {leadObjectAmounts.monthlyRental ? ` · dzierżawa ${formatCurrency(leadObjectAmounts.monthlyRental)}` : ""}
                      {leadObjectAmounts.cameraCount != null ? ` · kamery ${leadObjectAmounts.cameraCount}` : ""}
                    </p>
                  ) : (
                    <p className="text-xs text-slate-500" data-testid="intake-object-amounts-hidden">
                      Kwot obiektu nie pokazujemy bez dostępu do kartoteki Obiektów — zmianę kwot zobaczysz na karcie
                      zlecenia po zapisie.
                    </p>
                  )}
                  <p className="text-xs text-slate-500">
                    Dane kontrahenta i obiektu pochodzą z kartoteki (tylko do odczytu). Usługi, kamery i kwoty po zmianie
                    ustawisz w kroku „Zakres i warunki usługi”.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="intake-object-search" className="text-slate-700">
                    Obiekt z kartoteki
                  </Label>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="intake-object-search"
                      value={objectQuery}
                      onChange={(e) => setObjectQuery(e.target.value)}
                      placeholder="Nazwa obiektu, adres, miasto, kontrahent albo NIP…"
                      className={`pl-10 ${inputCls}`}
                      data-testid="intake-object-search"
                      autoComplete="off"
                    />
                  </div>
                  {catalogError ? (
                    <p className="text-sm text-red-600">{catalogError}</p>
                  ) : objCatalog === null ? (
                    <p className="text-sm text-slate-500">Wczytywanie kartoteki…</p>
                  ) : objectQuery.trim() === "" ? (
                    <p className="text-xs text-slate-500">Wpisz co najmniej fragment nazwy, adresu albo NIP-u kontrahenta.</p>
                  ) : objectHits.length === 0 ? (
                    <p className="text-sm text-slate-500" data-testid="intake-object-none">
                      Nie ma takiego obiektu w kartotece — sprawdź pisownię albo wybierz „Nowy obiekt”.
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-100 overflow-hidden rounded-md border border-slate-200 bg-white">
                      {objectHits.map((o) => (
                        <li key={o.id}>
                          <button
                            type="button"
                            onClick={() => pickExpandObject(o)}
                            className="w-full px-3 py-2 text-left hover:bg-indigo-50"
                            data-testid="intake-object-hit"
                            data-object-id={o.id}
                          >
                            <span className="block text-sm font-medium text-slate-900">{o.name}</span>
                            <span className="block text-xs text-slate-500">
                              {[o.address, o.city].filter(Boolean).join(", ") || "bez adresu"} · {o.contractor?.name ?? "—"} ·{" "}
                              {statusLabels[o.status] ?? o.status}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {duplicateHits.length > 0 && (
            <div
              className="space-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              data-testid="intake-duplicate-hint"
            >
              <p className="font-medium">Taki obiekt już jest w kartotece:</p>
              {duplicateHits.map((o) => (
                <div key={o.id} className="flex flex-wrap items-center gap-2">
                  <span>
                    <strong>{o.name}</strong>
                    {o.address || o.city ? ` — ${[o.address, o.city].filter(Boolean).join(", ")}` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => pickExpandObject(o)}
                    className="rounded border border-amber-400 bg-white px-2 py-0.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                    data-testid="intake-duplicate-switch"
                  >
                    Przełącz na rozszerzenie
                  </button>
                </div>
              ))}
              <p className="text-xs text-amber-800">
                Jeśli to naprawdę osobny obiekt, kontynuuj — zapis założy nowy obiekt.
              </p>
            </div>
          )}

          {/* F2-6: sam NIP (kontrahent z kartoteki) to nie „taki obiekt już jest” — tylko informacja z wyborem. */}
          {!expanding && payerObjects.length > 0 && duplicateHits.length === 0 && (
            <div
              className="space-y-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700"
              data-testid="intake-payer-objects-note"
            >
              <p className="flex flex-wrap items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  Ten kontrahent ma już w kartotece {payerObjects.length}{" "}
                  {payerObjects.length === 1
                    ? "obiekt"
                    : payerObjects.length % 10 >= 2 &&
                        payerObjects.length % 10 <= 4 &&
                        (payerObjects.length % 100 < 12 || payerObjects.length % 100 > 14)
                      ? "obiekty"
                      : "obiektów"}
                  .
                </span>
                <button
                  type="button"
                  className="text-xs font-medium text-indigo-600 underline hover:text-indigo-800"
                  onClick={() => setPayerObjectsOpen((v) => !v)}
                  data-testid="intake-payer-objects-toggle"
                >
                  {payerObjectsOpen ? "Ukryj" : "Pokaż / wybierz"}
                </button>
              </p>
              {payerObjectsOpen && (
                <ul className="max-h-56 divide-y divide-slate-100 overflow-auto rounded-md border border-slate-200 bg-white">
                  {payerObjects.map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-900">{o.name}</span>
                        <span className="block text-xs text-slate-500">
                          {[o.address, o.city].filter(Boolean).join(", ") || "bez adresu"} · {statusLabels[o.status] ?? o.status}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => pickExpandObject(o)}
                        className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        data-testid="intake-payer-object-pick"
                        data-object-id={o.id}
                      >
                        Rozszerz usługę na tym obiekcie
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-slate-500">
                Jeśli zlecenie dotyczy nowego miejsca, kontynuuj — zapis założy nowy obiekt.
              </p>
            </div>
          )}

          {/* F2-2: kwoty/kamery wpisane dla innego obiektu (albo w drugim trybie) — nigdy cichy zapis. */}
          {amountsStale && (
            <div
              className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              data-testid="intake-object-changed"
              role="alert"
            >
              <p className="font-medium">Zmieniono obiekt — sprawdź zakres i kwoty.</p>
              <p className="text-xs">
                Te wartości wpisano dla {amountsGuard.amountsCtx === "new" ? "nowego obiektu" : "poprzedniego obiektu"}:{" "}
                <strong>{amountValues.map((v) => `${v.label} ${v.value}`).join(", ")}</strong>.
                {expanding
                  ? " Zakres usług i podgląd „było → będzie” przeliczyliśmy dla wybranego obiektu (krok „Zakres”) — kwoty i liczba kamer to „łącznie po zmianie” na TYM obiekcie."
                  : " W trybie „Nowy obiekt” to kwoty i kamery zakładanego obiektu."}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={clearAmounts}
                  className="rounded border border-amber-400 bg-white px-2 py-0.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                  data-testid="intake-object-changed-clear"
                >
                  Wyczyść kwoty i kamery
                </button>
                <button
                  type="button"
                  onClick={() => amountsGuard.reset(amountsCtxKey)}
                  className="rounded border border-amber-400 bg-white px-2 py-0.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                  data-testid="intake-object-changed-keep"
                >
                  Zostaw — sprawdziłem, dotyczą tego obiektu
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Step indicator */}
        <div className="mb-6 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-indigo-600">
              Krok {stepIndex + 1} z {totalSteps}
            </span>
            <span className="text-sm font-semibold text-slate-900">
              {expanding && currentStep.id === "location" ? "Obiekt z kartoteki" : currentStep.title}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-indigo-600 transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-8">
          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                {error}
                {errorOrder && (
                  <span className="mt-2 block">
                    <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/orders/${errorOrder.id}`)} data-testid="intake-error-open-order">
                      <ExternalLink className="mr-2 h-4 w-4" />
                      Otwórz zlecenie {errorOrder.number ?? ""}
                    </Button>
                  </span>
                )}
              </AlertDescription>
            </Alert>
          )}
          {/* R4: braki wygranej z tego kroku (po próbie w podsumowaniu) — nie blokują „Dalej”. */}
          {currentStep.id !== "summary" && winMissingInStep(currentStep.id).length > 0 && (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="intake-win-missing-step">
              Żeby wysłanie zamknęło szansę jako wygraną, uzupełnij tu: {winMissingInStep(currentStep.id).map((f) => f.label).join(", ")}.
            </p>
          )}

          {/* Step 1: Osoba zlecająca */}
          {currentStep.id === "requester" && (
            <section className="space-y-4">
              {/* Powiązanie z lejkiem — tylko dla kogoś, kto szanse w ogóle
                  widzi; bez uprawnienia picker odpytywałby /leads na 403. */}
              {canView("handlowy/leady") && (
                <div className="space-y-2">
                  <Label htmlFor="order-lead" className="text-slate-700">
                    Powiązana szansa
                  </Label>
                  <LeadPicker
                    inputId="order-lead"
                    value={lead}
                    includeClosed
                    placeholder="Szukaj szansy sprzedaży…"
                    onPick={(picked) => pickLead(picked)}
                    // Odpięcie szansy NIE czyści pól: to, co już wpisane, jest teraz treścią zlecenia bez szansy.
                    onClear={unlinkLead}
                  />
                  <p className="text-xs text-slate-500">
                    Uzupełni tylko puste pola formularza; po zapisie szansa dostanie
                    numer zlecenia.
                  </p>
                </div>
              )}
              <SectionHeader icon={User}>Osoba zlecająca</SectionHeader>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="requesterName" className="text-slate-700">
                    Osoba zlecająca <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="requesterName"
                    aria-invalid={fieldError?.field === "requesterName" || undefined}
                    value={form.requesterName}
                    onChange={handleInput("requesterName")}
                    className={inputCls + errCls("requesterName")}
                  />
                  {fieldMsgEl("requesterName")}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="requesterPhone" className="text-slate-700">
                    Telefon <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="requesterPhone"
                      aria-invalid={fieldError?.field === "requesterPhone" || undefined}
                      type="tel"
                      value={form.requesterPhone}
                      onChange={handleInput("requesterPhone")}
                      className={`pl-10 ${inputCls}${errCls("requesterPhone")}`}
                    />
                  </div>
                    {fieldMsgEl("requesterPhone")}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="requesterEmail" className="text-slate-700">
                    Email <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="requesterEmail"
                      aria-invalid={fieldError?.field === "requesterEmail" || undefined}
                      type="email"
                      value={form.requesterEmail}
                      onChange={handleInput("requesterEmail")}
                      className={`pl-10 ${inputCls}${errCls("requesterEmail")}`}
                    />
                  </div>
                    {fieldMsgEl("requesterEmail")}
                </div>
              </div>
            </section>
          )}

          {/* Step 2: Kontrahent (płatnik) */}
          {currentStep.id === "payer" && expanding && (
            <section className="space-y-4">
              <SectionHeader icon={Building2}>Kontrahent (płatnik)</SectionHeader>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm md:max-w-md" data-testid="intake-expand-payer">
                <p className="text-slate-900">
                  <strong>{expandObj?.contractorName || "—"}</strong>
                </p>
                <p className="text-slate-600">NIP: {expandObj?.contractorNip || "—"}</p>
                <p className="mt-1 text-xs text-slate-500">
                  Płatnik obiektu z kartoteki — zlecenie zostanie podpięte pod tego kontrahenta.
                </p>
              </div>
            </section>
          )}
          {currentStep.id === "payer" && (
            <section className="space-y-4">
              {!expanding && (<>
              <SectionHeader icon={Building2}>Kontrahent (płatnik)</SectionHeader>
              {/* NIP z walidacją sumy kontrolnej + wyszukiwarką firm w wykazie MF —
                  „Wstaw dane” uzupełnia nazwę płatnika. */}
              <NIPField
                value={form.payerNip}
                onChange={(nip) => set("payerNip", nip)}
                onUseExisting={(contractor) => {
                  setExistingPayer({ id: contractor.id, name: contractor.name, nip: contractor.nip });
                  set("payerName", contractor.name);
                }}
                onCompanyFound={(company: CompanyData) => {
                  if (company.name) set("payerName", company.name);
                  // A8: adres siedziby z wykazu VAT trafi do NOWEGO kontrahenta (dotąd ginął).
                  setRegistry({
                    nip: normalizeNIP(company.nip || form.payerNip),
                    address: company.address ?? "",
                    city: company.city ?? "",
                    postalCode: company.postalCode ?? "",
                    source: "vat",
                  });
                }}
                label="NIP Płatnika"
                id="payerNip"
              />
              {registry &&
                normalizeNIP(registry.nip) === normalizeNIP(form.payerNip) &&
                leadContractorId === null &&
                !(existingPayer && normalizeNIP(existingPayer.nip) === normalizeNIP(form.payerNip)) &&
                (registry.address || registry.city) && (
                  <p className="text-xs text-slate-600 md:max-w-md" data-testid="intake-payer-registry">
                    {registry.source === "lead" ? "Siedziba z danych klienta w szansie" : "Siedziba z wykazu VAT"}:{" "}
                    {[registry.address, [registry.postalCode, registry.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")}{" "}
                    — zapiszemy ją u nowego kontrahenta razem z mailem do faktur.
                  </p>
                )}
              {leadContractorId === null &&
                existingPayer &&
                normalizeNIP(existingPayer.nip) === normalizeNIP(form.payerNip) && (
                  <p
                    className="flex flex-wrap items-center gap-2 text-sm text-green-800 md:max-w-md"
                    data-testid="intake-existing-payer"
                  >
                    <Check className="h-4 w-4 shrink-0" />
                    <span>
                      Zlecenie zostanie podpięte pod kontrahenta z kartoteki: <strong>{existingPayer.name}</strong>
                    </span>
                    <button
                      type="button"
                      className="text-xs text-slate-500 underline hover:text-slate-700"
                      onClick={() => setExistingPayer(null)}
                    >
                      Odepnij
                    </button>
                  </p>
                )}
              <div className="space-y-2 md:max-w-md">
                <Label htmlFor="payerName" className="text-slate-700">
                  Nazwa płatnika <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="payerName"
                  aria-invalid={fieldError?.field === "payerName" || undefined}
                  value={form.payerName}
                  onChange={handleInput("payerName")}
                  className={inputCls + errCls("payerName")}
                />
                {fieldMsgEl("payerName")}
              </div>
              </>)}
              <div className="space-y-2 md:max-w-md">
                <Label htmlFor="payerInvoiceEmail" className="text-slate-700">
                  Mail do faktur płatnika <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="payerInvoiceEmail"
                  aria-invalid={fieldError?.field === "payerInvoiceEmail" || undefined}
                  type="email"
                  value={form.payerInvoiceEmail}
                  onChange={handleInput("payerInvoiceEmail")}
                  placeholder="faktury@firma.pl"
                  className={inputCls + errCls("payerInvoiceEmail")}
                />
                {fieldMsgEl("payerInvoiceEmail")}
              </div>
              <div className="space-y-2 md:max-w-md">
                <Label htmlFor="invoiceIssuer" className="text-slate-700">
                  Faktury wystawia
                </Label>
                <Select
                  value={form.invoiceIssuer}
                  onValueChange={(value) => set("invoiceIssuer", value)}
                >
                  <SelectTrigger className="bg-white border-slate-300">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INVOICE_ISSUERS.map((issuer) => (
                      <SelectItem key={issuer} value={issuer}>
                        {issuer}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </section>
          )}

          {/* Step 3: Pytania */}
          {currentStep.id === "questions" && (
            <section className="space-y-4">
              <SectionHeader icon={HelpCircle}>Pytania</SectionHeader>
              <div className="space-y-3">
                {[
                  {
                    key: "isCameraInstallation" as const,
                    label: "Potrzebny montaż?",
                  },
                  { key: "internetIncluded" as const, label: "Internet?" },
                  {
                    key: "interventionGroup" as const,
                    label: "Grupa interwencyjna?",
                  },
                  { key: "videoReception" as const, label: "Wideo recepcja?" },
                ].map((q) => (
                  <div
                    key={q.key}
                    className="flex items-center justify-between rounded-lg border border-slate-200 bg-white p-3"
                  >
                    <Label className="text-sm font-medium text-slate-700">
                      {q.label}
                    </Label>
                    <YesNoToggle
                      value={form[q.key]}
                      onChange={(v) => setAnswer(q.key, v)}
                    />
                  </div>
                ))}
              </div>
              <p className="text-xs text-slate-500">
                {expanding
                  ? "Odpowiedzi „Tak” przy montażu kamer, wideorecepcji i grupie interwencyjnej dopisują usługę do zakresu po zmianie — sprawdzisz go w kroku „Zakres”."
                  : "Odpowiedzi „Tak” przy montażu kamer i wideorecepcji dopisują usługę zakładanemu obiektowi — okresy poprawisz w kroku „Zakres”."}
              </p>
            </section>
          )}

          {/* Step 4: Lokalizacja obiektu */}
          {currentStep.id === "location" && expanding && (
            <section className="space-y-4">
              <SectionHeader icon={MapPin}>Obiekt z kartoteki</SectionHeader>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm" data-testid="intake-expand-location">
                <p className="font-semibold text-slate-900">{expandObj?.name}</p>
                <p className="text-slate-600">
                  {[expandObj?.address, expandObj?.city].filter(Boolean).join(", ") || "bez adresu w kartotece"}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Adres i pinezka zostają jak w kartotece obiektu — zmienisz je w kartotece, nie zleceniem.
                </p>
              </div>
            </section>
          )}
          {currentStep.id === "location" && !expanding && (
            <section className="space-y-4">
              <SectionHeader icon={MapPin}>Lokalizacja obiektu</SectionHeader>
              {/* A14/U4: jak postawić pinezkę — wyszukiwarka, link albo klik na mapie. */}
              <p className="text-sm text-slate-600" data-testid="intake-location-help">
                Wpisz adres i wybierz podpowiedź (albo Enter), wklej link z Google Maps lub współrzędne — albo kliknij miejsce
                obiektu na mapie. Pinezka jest wymagana; adres i miejscowość poprawisz w następnym kroku.
              </p>
              <LocationPicker
                variant="light"
                value={form.objectLocationUrl}
                initialAddress={form.objectAddress}
                onChange={(url) => set("objectLocationUrl", url)}
                onAddress={(address, city) => {
                  // A6: adres z pinezki wypełnia tylko PUSTE pola — wpisany ręcznie nie znika bez pytania.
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
              {fieldMsgEl("objectLocationUrl")}
              {geoAddress && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm" data-testid="intake-geo-address">
                  <span>
                    Adres z pinezki: <strong>{[geoAddress.address, geoAddress.city].filter(Boolean).join(", ")}</strong> — w formularzu
                    jest „{[form.objectAddress, form.objectCity].filter(Boolean).join(", ")}”.
                  </span>
                  <button
                    type="button"
                    className="text-xs font-medium text-indigo-600 underline"
                    onClick={() => {
                      setForm((prev) => ({ ...prev, objectAddress: geoAddress.address, objectCity: geoAddress.city }));
                      setGeoAddress(null);
                    }}
                    data-testid="intake-geo-address-use"
                  >
                    Użyj adresu z mapy
                  </button>
                  <button type="button" className="text-xs text-slate-500 underline" onClick={() => setGeoAddress(null)}>
                    Zostaw mój
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Step 5: Dane obiektu */}
          {currentStep.id === "object" && (
            <section className="space-y-4">
              <SectionHeader icon={Building2}>Dane obiektu</SectionHeader>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="objectName" className="text-slate-700">
                    Nazwa obiektu w SAFESTAR{" "}
                    <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="objectName"
                    aria-invalid={fieldError?.field === "objectName" || undefined}
                    value={expanding ? expandObj?.name ?? "" : form.objectName}
                    onChange={handleInput("objectName")}
                    readOnly={expanding}
                    className={(expanding ? `${inputCls} bg-slate-100 text-slate-600` : inputCls) + errCls("objectName")}
                  />
                  {fieldMsgEl("objectName")}
                  {expanding && <p className="text-xs text-slate-500">Nazwa z kartoteki obiektu (tylko do odczytu).</p>}
                </div>
                {!expanding && (
                <div className="space-y-2">
                  <Label htmlFor="objectKind" className="text-slate-700">
                    Rodzaj obiektu
                  </Label>
                  <Select
                    value={form.objectKind || undefined}
                    onValueChange={(value) => set("objectKind", value)}
                  >
                    <SelectTrigger id="objectKind" className="bg-white border-slate-300">
                      <SelectValue placeholder="— wybierz —" />
                    </SelectTrigger>
                    <SelectContent>
                      {OBJECT_KINDS.map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {kind}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                )}
                {!expanding && (
                  <>
                    {/* A6: adres i miejscowość edytowalne (dotąd tylko z pinezki, bez możliwości poprawki). */}
                    <div className="space-y-2">
                      <Label htmlFor="objectAddress" className="text-slate-700">
                        Adres (ulica i numer)
                      </Label>
                      <Input
                        id="objectAddress"
                        aria-invalid={fieldError?.field === "objectAddress" || undefined}
                        value={form.objectAddress}
                        onChange={handleInput("objectAddress")}
                        placeholder="np. ul. Długa 5"
                        className={inputCls + errCls("objectAddress")}
                        data-testid="intake-object-address"
                      />
                      {fieldMsgEl("objectAddress")}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="objectCity" className="text-slate-700">
                        Miejscowość
                      </Label>
                      <Input
                        id="objectCity"
                        aria-invalid={fieldError?.field === "objectCity" || undefined}
                        value={form.objectCity}
                        onChange={handleInput("objectCity")}
                        className={inputCls + errCls("objectCity")}
                        data-testid="intake-object-city"
                      />
                      {fieldMsgEl("objectCity")}
                    </div>
                    {/* A13: typ instalacji — dotąd zawsze „nowa”. */}
                    <div className="space-y-2">
                      <Label htmlFor="objectInstallationType" className="text-slate-700">
                        Typ instalacji
                      </Label>
                      <Select
                        value={form.objectInstallationType === "takeover" ? "takeover" : "new"}
                        onValueChange={(value) => set("objectInstallationType", value)}
                      >
                        <SelectTrigger id="objectInstallationType" className="bg-white border-slate-300" data-testid="intake-installation-type">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="new">{installationTypeLabels.new}</SelectItem>
                          <SelectItem value="takeover">{installationTypeLabels.takeover} (instalacja po innej firmie)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </>
                )}
              </div>

              <div className="pt-2">
                <SectionHeader icon={User}>
                  Osoba kontaktowa na miejscu
                </SectionHeader>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="contactPerson" className="text-slate-700">
                    Osoba kontaktowa <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="contactPerson"
                    aria-invalid={fieldError?.field === "contactPerson" || undefined}
                    value={form.contactPerson}
                    onChange={handleInput("contactPerson")}
                    className={inputCls + errCls("contactPerson")}
                  />
                  {fieldMsgEl("contactPerson")}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contactPhone" className="text-slate-700">
                    Telefon <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="contactPhone"
                      aria-invalid={fieldError?.field === "contactPhone" || undefined}
                      type="tel"
                      value={form.contactPhone}
                      onChange={handleInput("contactPhone")}
                      className={`pl-10 ${inputCls}${errCls("contactPhone")}`}
                    />
                  </div>
                    {fieldMsgEl("contactPhone")}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contactEmail" className="text-slate-700">
                    Adres mailowy
                  </Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="contactEmail"
                      aria-invalid={fieldError?.field === "contactEmail" || undefined}
                      type="email"
                      value={form.contactEmail}
                      onChange={handleInput("contactEmail")}
                      className={`pl-10 ${inputCls}${errCls("contactEmail")}`}
                    />
                  </div>
                    {fieldMsgEl("contactEmail")}
                </div>
              </div>
            </section>
          )}

          {/* Step 6: Montaż (only when isCameraInstallation) */}
          {currentStep.id === "installation" && (
            <section className="space-y-4">
              <SectionHeader icon={Camera}>Montaż</SectionHeader>
              <div className="space-y-2 md:max-w-md">
                <Label htmlFor="vtoolsOfferNumber" className="text-slate-700">
                  <FileText className="mr-1 inline h-3 w-3" />
                  Nr oferty Vtools
                </Label>
                <Input
                  id="vtoolsOfferNumber"
                  aria-invalid={fieldError?.field === "vtoolsOfferNumber" || undefined}
                  value={form.vtoolsOfferNumber}
                  onChange={handleInput("vtoolsOfferNumber")}
                  className={inputCls + errCls("vtoolsOfferNumber")}
                />
                {fieldMsgEl("vtoolsOfferNumber")}
              </div>
            </section>
          )}

          {/* Step 7: Zakres i warunki usługi */}
          {currentStep.id === "scope" && (
            <section className="space-y-4">
              <SectionHeader icon={Wallet}>
                Zakres i warunki usługi
              </SectionHeader>
              {offerChoiceEl}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="cameraCount" className="text-slate-700">
                    <Camera className="mr-1 inline h-3 w-3" />
                    {expanding ? "Ilość kamer (łącznie po zmianie)" : "Ilość kamer"}
                  </Label>
                  <DecimalField
                    id="cameraCount"
                    integer
                    rules={COUNT_RULES}
                    error={fieldMsg("cameraCount")}
                    value={form.cameraCount}
                    onChange={(v) => {
                      touchAmounts();
                      setFieldError((cur) => (cur?.field === "cameraCount" ? null : cur));
                      setCameraCount(v);
                    }}
                    placeholder={
                      expanding && scope.linkedState.cameraCount != null
                        ? `w kartotece: ${scope.linkedState.cameraCount}`
                        : undefined
                    }
                    className={inputCls}
                  />
                  {expanding && (
                    <p className="text-xs text-slate-500" data-testid="intake-camera-hint">
                      Łączna liczba kamer po zleceniu (puste = bez zmiany).
                    </p>
                  )}
                  {winHint("cameraCount")}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="megaphoneCount" className="text-slate-700">
                    <Megaphone className="mr-1 inline h-3 w-3" />
                    Ilość megafonów
                  </Label>
                  <DecimalField
                    id="megaphoneCount"
                    integer
                    rules={COUNT_RULES}
                    error={fieldMsg("megaphoneCount")}
                    value={form.megaphoneCount}
                    onChange={(v) => set("megaphoneCount", v)}
                    className={inputCls}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="monthlyAmount" className="text-slate-700">
                    {expanding ? "Abonament łącznie po zmianie (zł netto)" : "Abonament (zł netto)"}
                  </Label>
                  <DecimalField
                    id="monthlyAmount"
                    rules={AMOUNT_RULES}
                    error={fieldMsg("monthlyAmount")}
                    value={form.monthlyAmount}
                    onChange={(v) => {
                      touchAmounts();
                      set("monthlyAmount", v);
                      // D4: wpisana kwota ≥ 1 gr odznacza „sam montaż” (jak arkusz wygranej) — bez sprzeczności „bez abonamentu + 500”.
                      if (hasSubscriptionAmount(v) && form.noSubscription) set("noSubscription", false);
                    }}
                    disabled={form.noSubscription}
                    placeholder={form.noSubscription ? "bez abonamentu" : "np. 1 234,56"}
                    className={inputCls}
                  />
                  {expanding && (
                    <p className="text-xs text-slate-500" data-testid="intake-monthly-hint">
                      Nowa łączna kwota abonamentu obiektu (przyrost policzy system). Puste = kwota bez zmiany.
                    </p>
                  )}
                  {winHint("monthlyAmount")}
                  {/* R4 (b): odmowa wygranej (np. kwota inna niż w ofercie — zatwierdza biuro) widoczna przed „Wyślij”. */}
                  {lead && winCheck.state === "blocked" && (
                    <p className="text-xs text-amber-700" data-testid="intake-win-blocked-hint">
                      Wygrana szansy z tymi warunkami nie przejdzie: {winCheck.message}. Zlecenie zapisze się bez zamykania
                      szansy — albo wróć do wartości z oferty.
                    </p>
                  )}
                </div>
                {hasGiLine && (
                  <div className="space-y-2">
                    <Label htmlFor="monthlyGi" className="text-slate-700">
                      w tym grupa interwencyjna (zł netto)
                    </Label>
                    <DecimalField
                      id="monthlyGi"
                      rules={AMOUNT_RULES}
                      error={fieldMsg("monthlyGi")}
                      value={monthlyGi}
                      onChange={(v) => {
                        touchAmounts();
                        setMonthlyGi(v);
                      }}
                      className={inputCls}
                      data-testid="intake-monthly-gi"
                    />
                    <p className="text-xs text-slate-500">
                      {monthlyGi.trim()
                        ? "Osobna linia GI — reszta abonamentu idzie do ZDW."
                        : // R9 (ADV3-9): przy istniejącym obiekcie serwer przypisuje przyrost do linii dopisywanej usługi (GI).
                          "Puste: nowy obiekt — cała kwota w jednej linii; istniejący obiekt — przyrost abonamentu trafia do linii dopisywanej usługi. GI liczymy osobno — najpewniej podaj jej część."}
                    </p>
                  </div>
                )}
                {hasOfiLine && (
                  <div className="space-y-2">
                    <Label htmlFor="monthlyOfi" className="text-slate-700">
                      w tym ochrona fizyczna (zł netto)
                    </Label>
                    <DecimalField
                      id="monthlyOfi"
                      rules={AMOUNT_RULES}
                      error={fieldMsg("monthlyOfi")}
                      value={monthlyOfi}
                      onChange={(v) => {
                        touchAmounts();
                        setMonthlyOfi(v);
                      }}
                      className={inputCls}
                      data-testid="intake-monthly-ofi"
                    />
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="rentalAmount" className="text-slate-700">
                    Dzierżawa (zł netto)
                  </Label>
                  <DecimalField
                    id="rentalAmount"
                    rules={AMOUNT_RULES}
                    error={fieldMsg("rentalAmount")}
                    value={form.rentalAmount}
                    onChange={(v) => {
                      touchAmounts();
                      set("rentalAmount", v);
                    }}
                    className={inputCls}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contractLengthMonths" className="text-slate-700">
                    Długość kontraktu (mies.)
                  </Label>
                  <DecimalField
                    id="contractLengthMonths"
                    integer
                    rules={MONTHS_RULES}
                    error={fieldMsg("contractLengthMonths")}
                    value={form.contractLengthMonths}
                    onChange={(v) => set("contractLengthMonths", v)}
                    className={inputCls}
                  />
                  {winHint("contractLengthMonths")}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="rentalLengthMonths" className="text-slate-700">
                    Długość dzierżawy (mies.)
                  </Label>
                  <DecimalField
                    id="rentalLengthMonths"
                    integer
                    rules={MONTHS_RULES}
                    error={fieldMsg("rentalLengthMonths")}
                    value={form.rentalLengthMonths}
                    onChange={(v) => set("rentalLengthMonths", v)}
                    className={inputCls}
                  />
                </div>
              </div>

              {/* Migracja 0128: D2 — wdrożenie jako pole zlecenia; D4 — jawne „sam montaż, bez abonamentu”. */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="setupAmount" className="text-slate-700">
                    Wdrożenie / montaż jednorazowo (zł netto)
                  </Label>
                  <DecimalField
                    id="setupAmount"
                    rules={SETUP_AMOUNT_RULES}
                    error={fieldMsg("setupAmount")}
                    value={form.setupAmount}
                    onChange={(v) => {
                      touchAmounts();
                      // Ręcznie zmieniona kwota nie jest już „wg oferty …”.
                      setForm((prev) => ({ ...prev, setupAmount: v, setupNote: v.trim() ? prev.setupNote : "" }));
                      setFieldError((cur) => (cur?.field === "setupAmount" ? null : cur));
                    }}
                    placeholder="np. 4 500"
                    className={inputCls}
                    data-testid="intake-setup-amount"
                  />
                  <p className="text-xs text-slate-500" data-testid="intake-setup-hint">
                    {form.setupNote.trim() && form.setupAmount.trim()
                      ? `Z oferty: ${form.setupNote.trim()}. Kwota jednorazowa — nie wchodzi do abonamentu.`
                      : "Kwota jednorazowa (sprzęt, montaż, uruchomienie) — nie wchodzi do abonamentu."}
                  </p>
                </div>
                <div
                  className={`space-y-1 rounded-lg border p-3 ${fieldMsg("noSubscription") ? "border-red-500 bg-red-50" : form.noSubscription ? "border-indigo-300 bg-indigo-50" : "border-slate-200 bg-white"}`}
                  data-testid="intake-no-subscription-box"
                >
                  <label className="flex min-h-11 cursor-pointer items-start gap-2 text-sm text-slate-800 sm:min-h-0">
                    <input
                      id="noSubscription"
                      type="checkbox"
                      className="mt-0.5 h-4 w-4"
                      data-testid="intake-no-subscription"
                      checked={form.noSubscription}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setFieldError((cur) => (cur?.field === "noSubscription" || cur?.field === "monthlyAmount" ? null : cur));
                        // Zaznaczenie czyści kwotę abonamentu (pole zablokowane) — „bez abonamentu + 500” nie da się wysłać.
                        setForm((prev) => ({ ...prev, noSubscription: on, ...(on ? { monthlyAmount: "", monthlyGi: "", monthlyOfi: "" } : {}) }));
                      }}
                    />
                    <span>
                      <span className="font-medium">Sam montaż / jednorazowo — bez abonamentu</span>
                      <span className="block text-xs text-slate-500">
                        {expanding
                          ? "Zlecenie bez zmiany abonamentu obiektu (sprzedaż/montaż jednorazowy)."
                          : "Obiekt nie dostanie usług abonamentowych (np. „Kamery”), a termin startu usługi nie jest wymagany."}
                      </span>
                    </span>
                  </label>
                  {fieldMsgEl("noSubscription")}
                </div>
              </div>

              {!form.isCameraInstallation && (
                <div className="space-y-2 md:max-w-md">
                  <Label htmlFor="vtoolsOfferNumber" className="text-slate-700">
                    <FileText className="mr-1 inline h-3 w-3" />
                    Nr oferty V-Tools (jeśli jest)
                  </Label>
                  <Input
                    id="vtoolsOfferNumber"
                    value={form.vtoolsOfferNumber}
                    onChange={handleInput("vtoolsOfferNumber")}
                    className={inputCls}
                    maxLength={100}
                  />
                </div>
              )}

              {/* Usługi zakładanego obiektu — ten sam edytor, co w kartotece
                  (`ObjectServicesEditor`), tylko w trybie kompaktowym. Kamery
                  i wideorecepcja są już dopisane z odpowiedzi z kroku „Pytania”;
                  SSWiN i ochronę fizyczną handlowiec dokłada tu ręcznie. */}
              {expanding && expandObj && (
                <OrderTargetScopePanel scope={scope} objectId={expandObj.id} amountTyped={!!form.monthlyAmount.trim()} />
              )}
              {!expanding && (
              <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Label className="text-slate-700">Usługi na zakładanym obiekcie</Label>
                  <span className="text-xs text-slate-500">
                    Start podpowiadamy z „Początku usługi” (krok Terminy)
                  </span>
                </div>
                <ObjectServicesEditor
                  compact
                  value={form.objectServices}
                  onChange={setServices}
                  defaultStartDate={defaultServiceStart}
                  onValidityChange={setServicesValid}
                />
                {noSubscriptionOn && form.objectServices.length > newObjectServices.length && (
                  <p className="text-xs text-amber-700" data-testid="intake-no-subscription-services">
                    Sam montaż: usługi abonamentowe z listy nie zostaną założone na obiekcie (zlecenie bez abonamentu).
                  </p>
                )}
              </div>
              )}

              {/* Read-only recap of step-3 answers */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <span>
                    Internet:{" "}
                    <strong className="text-slate-900">
                      {form.internetIncluded ? "Tak" : "Nie"}
                    </strong>
                  </span>
                  <span>
                    Grupa interwencyjna:{" "}
                    <strong className="text-slate-900">
                      {form.interventionGroup ? "Tak" : "Nie"}
                    </strong>
                  </span>
                  <span>
                    Wideo recepcja:{" "}
                    <strong className="text-slate-900">
                      {form.videoReception ? "Tak" : "Nie"}
                    </strong>
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* Step 8: Terminy */}
          {currentStep.id === "terms" && (
            <section className="space-y-4">
              <SectionHeader icon={Calendar}>Terminy</SectionHeader>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {form.isCameraInstallation && (
                  <div className="space-y-2">
                    <Label
                      htmlFor="installationStartDate"
                      className="text-slate-700"
                    >
                      Przewidywany termin rozpoczęcia montażu
                    </Label>
                    <Input
                      id="installationStartDate"
                      aria-invalid={fieldError?.field === "installationStartDate" || undefined}
                      type="date"
                      value={form.installationStartDate}
                      onChange={handleInput("installationStartDate")}
                      className={inputCls + errCls("installationStartDate")}
                    />
                    {fieldMsgEl("installationStartDate")}
                  </div>
                )}
                <div className="space-y-2">
                  {/* Gwiazdka pojawia się wtedy, kiedy pole naprawdę jest
                      wymagane — od tej daty liczą się okresy usług obiektu. */}
                  <Label htmlFor="serviceStartDate" className="text-slate-700">
                    {expanding ? "Data zmiany (od kiedy obowiązuje rozszerzenie)" : "Przewidywany termin rozpoczęcia usługi"}
                    {!expanding && form.objectServices.length > 0 && (
                      <span className="text-red-500"> *</span>
                    )}
                  </Label>
                  <Input
                    id="serviceStartDate"
                    aria-invalid={fieldError?.field === "serviceStartDate" || undefined}
                    type="date"
                    value={form.serviceStartDate}
                    onChange={handleInput("serviceStartDate")}
                    className={inputCls + errCls("serviceStartDate")}
                  />
                  {fieldMsgEl("serviceStartDate")}
                  {winHint("serviceStartDate")}
                  {!fieldMsg("serviceStartDate") && startDateWarning(form.serviceStartDate) && (
                    <p className="text-xs text-amber-700" data-testid="intake-start-date-warning">
                      {startDateWarning(form.serviceStartDate)}
                    </p>
                  )}
                  {expanding && <p className="text-xs text-slate-500">Puste = od dziś.</p>}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="notes" className="text-slate-700">
                  Uwagi
                </Label>
                <Textarea
                  id="notes"
                  value={form.notes}
                  onChange={handleInput("notes")}
                  rows={4}
                  aria-invalid={fieldError?.field === "notes" || undefined}
                  className={inputCls + errCls("notes")}
                />
                {fieldMsgEl("notes")}
              </div>
            </section>
          )}

          {/* U2 (ankieta 2026-11-28): podsumowanie całości przed „Wyślij”, z „Zmień” do kroku. */}
          {currentStep.id === "summary" && (
            <section className="space-y-3" data-testid="intake-summary">
              <SectionHeader icon={Check}>Sprawdź i wyślij</SectionHeader>
              {summaryGroups.map((g) => (
                <div key={g.step} className="rounded-lg border border-slate-200 bg-white p-3" data-testid={`intake-summary-${g.step}`}>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-slate-900">{g.title}</h4>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                      onClick={() => {
                        setError(null);
                        setFieldError(null);
                        wizard.goTo(g.step);
                      }}
                      data-testid={`intake-summary-edit-${g.step}`}
                    >
                      <Pencil className="h-3 w-3" /> Zmień
                    </button>
                  </div>
                  <dl className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[minmax(0,12rem)_1fr]">
                    {g.rows.map(([label, value]) => (
                      <div key={label} className="contents">
                        <dt className="text-slate-500">{label}</dt>
                        <dd className="break-words text-slate-900">{value || "—"}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
              {offerChoiceEl}
              {leadLostEl}
              {lead && !leadLost && (
                <p
                  className={`rounded-md border px-3 py-2 text-sm ${winTarget.ok && winCheck.state !== "data" ? "border-green-200 bg-green-50 text-green-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}
                  data-testid="intake-summary-lead"
                >
                  {winTarget.ok
                    ? winCheck.state === "data"
                      ? `Szansa „${lead.title}” nie zostanie zamknięta jako wygrana, dopóki nie uzupełnisz pól poniżej.`
                      : `Wysłanie zamknie szansę „${lead.title}” jako wygraną${leadOffer ? ` (oferta ${leadOffer.label})` : ""}.${
                          offerChoice ? ` Pozostałe oferty (${leadOffers.length - 1}) zostaną oznaczone jako odrzucone.` : ""
                        }${winCheck.state === "checking" ? " Sprawdzam warunki wygranej…" : ""}`
                    : `Zlecenie zostanie zapisane i powiązane z szansą „${lead.title}”, ale jej etap się nie zmieni${"reason" in winTarget && winTarget.reason ? ` — ${winTarget.reason}` : ""}. Szansę zamkniesz potem na jej karcie.`}
                </p>
              )}
              {/* R4 (a): braki wygranej z próby — przy polach (Zmień) albo zapis bez zamykania szansy. */}
              {lead && !leadLost && winTarget.ok && winCheck.state === "data" && (
                <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="intake-win-missing">
                  <p>Do zamknięcia szansy jako wygranej brakuje:</p>
                  <ul className="list-disc pl-5">
                    {winCheck.fields.map((f) => (
                      <li key={f.field}>
                        {f.label}{" "}
                        <button
                          type="button"
                          className="text-xs font-medium text-indigo-700 underline"
                          onClick={() => {
                            // Do kroku z polem i fokus — bursztynowa notka przy polu mówi, czego brakuje (bez czerwonego błędu).
                            setError(null);
                            setFieldError(null);
                            const stepId = FIELD_STEP[f.field];
                            if (stepId) wizard.goTo(stepId);
                            window.setTimeout(() => {
                              const el = document.getElementById(String(f.field));
                              el?.scrollIntoView({ block: "center", behavior: "smooth" });
                              (el as HTMLInputElement | null)?.focus?.();
                            }, 80);
                          }}
                          data-testid={`intake-win-missing-go-${f.field}`}
                        >
                          Zmień
                        </button>
                      </li>
                    ))}
                  </ul>
                  <Button type="button" size="sm" variant="outline" onClick={() => setSkipWin(true)} data-testid="intake-skip-win">
                    Zapisz zlecenie bez zamykania szansy
                  </Button>
                </div>
              )}
              {lead && !leadLost && skipWin && (
                <p className="text-xs text-slate-600">
                  Zlecenie zapisze się bez zamykania szansy.{" "}
                  <button type="button" className="font-medium text-indigo-700 underline" onClick={() => setSkipWin(false)} data-testid="intake-skip-win-undo">
                    Jednak zamknij szansę
                  </button>
                </p>
              )}
              {errorLeadLink && lead && (
                <p className="text-sm">
                  Braki z wcześniejszych etapów uzupełnisz na{" "}
                  <Link to={`/handlowy/leady/${lead.id}`} className="font-medium text-indigo-600 underline">
                    karcie szansy
                  </Link>
                  .
                </p>
              )}
            </section>
          )}

          {/* Wizard controls */}
          <div className="flex items-center justify-between border-t border-slate-200 pt-6">
            <Button
              type="button"
              variant="outline"
              onClick={handleBack}
              disabled={isFirst}
              className="border-slate-300"
            >
              <ChevronLeft className="mr-1 h-4 w-4" />
              Wstecz
            </Button>
            {isLast ? (
              <Button
                key="submit"
                type="submit"
                disabled={loading || scopeLoading}
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
                data-testid="intake-submit"
              >
                <Send className="mr-2 h-4 w-4" />
                {loading ? "Tworzenie..." : scopeLoading ? "Wczytuję usługi obiektu…" : "Wyślij zlecenie"}
              </Button>
            ) : (
              <Button
                key="next"
                type="button"
                onClick={handleNext}
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                Dalej
                <ChevronRight className="ml-1 h-4 w-4" />
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
