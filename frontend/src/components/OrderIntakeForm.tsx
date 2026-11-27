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
} from "lucide-react";
import {
  createOrder,
  getContractorCatalog,
  getObject,
  getObjectCatalog,
  leadsApi,
  warningsOf,
  type ContractorCatalogEntry,
  type LeadOrderPrefill,
  type ObjectCatalogItem,
  type ObjectServiceInput,
  type ObjectWithDetails,
  type OrderInput,
} from "@/lib/api";
import { usePerms } from "@/auth/permissions";
import { LeadPicker, type LeadRef } from "./sales/LeadPicker";
import { normalizeNIP, validateNIP } from "@/lib/nip";
import {
  INVOICE_ISSUERS,
  OBJECT_KINDS,
  applyDefaultServiceStart,
  emptyIntakeState,
  servicesFromAnswers,
  useOrderIntakeDraft,
  useOrderIntakeWizard,
  validateStep,
  type OrderIntakeFormState,
} from "@/lib/orderIntakeSteps";
import { activeServiceFlagsOf, formatCurrency, statusLabels, todayIsoLocal } from "@/lib/utils";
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

const num = (v: string): number | undefined =>
  v.trim() === "" ? undefined : Number(v);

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

/** Tryb i obiekt żyją obok szkicu kreatora (`orderIntakeDraft` ma kształt wspólny z formularzem publicznym). */
const EXPAND_DRAFT_KEY = "orderIntakeExpandDraft";

interface ExpandDraft {
  mode: IntakeMode;
  object: ExpandObject | null;
  /** F2-2: kontekst (`"new"` / `"obj:<id>"`), w którym wpisano kwoty i kamery — patrz `useAmountsContextGuard`. */
  amountsCtx: string | null;
}

function readExpandDraft(): ExpandDraft {
  try {
    const raw = localStorage.getItem(EXPAND_DRAFT_KEY);
    if (raw) {
      const v = JSON.parse(raw) as { mode?: unknown; object?: ExpandObject | null; amountsCtx?: unknown };
      const amountsCtx = typeof v.amountsCtx === "string" ? v.amountsCtx : null;
      if (v.mode === "expand") {
        return { mode: "expand", object: v.object && typeof v.object.id === "number" ? v.object : null, amountsCtx };
      }
      return { mode: "new", object: null, amountsCtx };
    }
  } catch {
    /* brak/uszkodzony storage — tryb domyślny */
  }
  return { mode: "new", object: null, amountsCtx: null };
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
  const [form, setForm, clearDraft] = useOrderIntakeDraft("orderIntakeDraft");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /*
   * I4 (bughunt 2026-11): „w tym GI / w tym OFI” — osobne linie abonamentu (decyzja:
   * GI liczona niezależnie). Bez nich backend rozbijał jedną kwotę po swojemu i GI
   * lądowała w ZDW. Stan lokalny, nie w `OrderIntakeFormState` — prefill z szansy
   * (backend) zwraca dokładnie tamten kształt i tych pól nie zna.
   */
  const [monthlyGi, setMonthlyGi] = useState("");
  const [monthlyOfi, setMonthlyOfi] = useState("");
  const [createdNumber, setCreatedNumber] = useState<string | null>(null);
  /** Id zapisanego zlecenia — link „Otwórz zlecenie" na ekranie potwierdzenia. */
  const [createdId, setCreatedId] = useState<number | null>(null);
  /** R9 (ADV3-3): `warnings[]` z `POST /orders` — zostają na ekranie potwierdzenia. */
  const [createdWarnings, setCreatedWarnings] = useState<string[]>([]);

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { canView } = usePerms();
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
  /** F2-3: szansa wskazywała obiekt z kartoteki, ale użytkownik ręcznie wrócił na „Nowy obiekt” (zły obiekt w szansie). */
  const [leadObjectDropped, setLeadObjectDropped] = useState<{ id: number; name: string } | null>(null);

  // --- Ekipa F: tryb „Nowy obiekt” / „Rozszerzenie usługi na istniejącym obiekcie” ---
  const [initialDraft] = useState(readExpandDraft);
  const [mode, setMode] = useState<IntakeMode>(initialDraft.mode);
  const [expandObj, setExpandObj] = useState<ExpandObject | null>(initialDraft.object);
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
  const draftCtx =
    initialDraft.mode === "expand" ? (initialDraft.object ? `obj:${initialDraft.object.id}` : null) : "new";
  const draftHasAmounts = [form.cameraCount, form.monthlyAmount, form.rentalAmount].some((v) => v.trim() !== "");
  const amountsGuard = useAmountsContextGuard(amountsCtxKey, initialDraft.amountsCtx ?? (draftHasAmounts ? draftCtx : null));

  useEffect(() => {
    try {
      if (mode === "new" && !expandObj && amountsGuard.amountsCtx == null) localStorage.removeItem(EXPAND_DRAFT_KEY);
      else localStorage.setItem(EXPAND_DRAFT_KEY, JSON.stringify({ mode, object: expandObj, amountsCtx: amountsGuard.amountsCtx }));
    } catch {
      /* ignore */
    }
  }, [mode, expandObj, amountsGuard.amountsCtx]);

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
  ) => setForm((prev) => ({ ...prev, [key]: value }));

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
  const numOrNull = (raw: string): number | null => {
    const t = raw.trim();
    if (t === "" || !Number.isFinite(Number(t))) return null;
    return Number(t);
  };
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

  /** Walidacja kroku z regułami trybu rozszerzenia (dane płatnika/obiektu z kartoteki, bez pinezki). */
  const validateCurrentStep = (): { ok: boolean; message?: string } => {
    if (!expanding) return wizard.validateCurrent();
    if (!expandObj) {
      return { ok: false, message: "Wybierz obiekt z kartoteki (wyszukiwarka u góry formularza) albo przełącz na „Nowy obiekt”." };
    }
    const id = wizard.currentStep.id;
    if (id === "payer") {
      if (!form.payerInvoiceEmail.trim()) return { ok: false, message: "Uzupełnij pole: Mail do faktur płatnika." };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.payerInvoiceEmail.trim())) {
        return { ok: false, message: "Podaj prawidłowy mail do faktur płatnika." };
      }
      return { ok: true };
    }
    // Adres i pinezka są w kartotece; data zmiany pusta = od dziś (jak w dialogu „Nowe zlecenie”).
    if (id === "location" || id === "terms") return { ok: true };
    // F2-1: nazwa obiektu i płatnik pochodzą z kartoteki (`expandObj`), nie ze szkicu trybu „Nowy obiekt”.
    return validateStep(wizard.currentStep, {
      ...form,
      objectName: expandObj.name,
      payerName: expandObj.contractorName,
      payerNip: expandObj.contractorNip,
    });
  };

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
  const applyPrefill = useCallback(
    (p: LeadOrderPrefill, kind: LeadKind | null) => {
      const expandFromLead = p.objectId != null && kind != null && kind !== "odnowienie";
      setLead({ id: p.leadId, title: p.leadTitle });
      setLeadKind(kind);
      setLeadObjectDropped(null);
      setLeadContractorId(p.payerContractorId);
      setLeadObjectId(p.objectId);
      setLeadSalespersonId(p.salespersonId);
      setLeadNotice(
        p.leadOrderId
          ? "Ta szansa ma już zlecenie — zapis zostanie odrzucony. Otwórz istniejące zlecenie z karty szansy."
          : null
      );
      setForm((prev) => {
        const next = { ...prev };
        for (const key of PREFILL_TEXT_FIELDS) {
          // F2-1: przy rozszerzeniu dane obiektu są w kartotece — nie wpisujemy ich w pola trybu „Nowy obiekt”.
          if (expandFromLead && OBJECT_PREFILL_FIELDS.has(key)) continue;
          const value = p[key];
          if (typeof value === "string" && value.trim() && !prev[key].trim()) {
            next[key] = value;
          }
        }
        for (const key of PREFILL_FLAG_FIELDS) {
          if (p[key] === true && prev[key] === false) next[key] = true;
        }
        if (p.objectServices?.length && prev.objectServices.length === 0) {
          next.objectServices = p.objectServices;
        }
        return next;
      });
      // F2-2: kwota z szansy dotyczy obiektu szansy (albo nowego obiektu) — kontekst kwot, jeśli jeszcze nieznany.
      if (typeof p.monthlyAmount === "string" && p.monthlyAmount.trim()) {
        amountsGuard.claim(expandFromLead ? `obj:${p.objectId}` : "new");
      }
      if (!expandFromLead) return;
      const added = (p.objectServices ?? [])
        .map((s) => s.service as ServiceKey)
        .filter((k, i, all) => !!SERVICE_BY_KEY[k] && !(k in FLAG_OF_SERVICE) && all.indexOf(k) === i);
      void ensureCatalog().then(({ objects, contractors }) => {
        const o = objects.find((x) => x.id === p.objectId);
        // Obiektu nie ma w słowniku (np. błąd wczytania) — zostajemy przy „Nowy obiekt” z podpiętym obiektem szansy.
        if (o) pickExpandObject(o, contractors, added);
      });
    },
    // pickExpandObject/amountsGuard to funkcje renderu — wołane po wczytaniu słownika (aktualny stan przez settery).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setForm, ensureCatalog]
  );

  const loadPrefill = useCallback(
    async (id: number) => {
      try {
        // Rodzaj szansy z karty szansy (ten sam klucz „handlowy/leady”, co prefill); bez niego — po staremu.
        const [res, detail] = await Promise.all([
          leadsApi.orderPrefill(id),
          leadsApi.get(id).catch(() => null),
        ]);
        if (res.data) applyPrefill(res.data, detail?.data?.kind ?? null);
      } catch (err) {
        setError(
          err instanceof Error
            ? `Nie udało się wczytać danych szansy: ${err.message}`
            : "Nie udało się wczytać danych szansy."
        );
      }
    },
    [applyPrefill]
  );

  /*
   * `?leadId=` z karty szansy — jednorazowo, przy wejściu. Ref pilnuje, żeby
   * ponowny render (albo powrót z kroku wstecz) nie doładował prefillu drugi raz
   * i nie wskrzesił pola, które handlowiec właśnie wyczyścił.
   */
  const prefilledFor = useRef<number | null>(null);
  useEffect(() => {
    const raw = Number(searchParams.get("leadId"));
    if (!Number.isInteger(raw) || raw <= 0) return;
    if (prefilledFor.current === raw) return;
    prefilledFor.current = raw;
    void loadPrefill(raw);
  }, [searchParams, loadPrefill]);

  const resetForm = () => {
    setForm(emptyIntakeState);
    setCreatedNumber(null);
    setCreatedId(null);
    setCreatedWarnings([]);
    setError(null);
    setServicesValid(true);
    setLead(null);
    setLeadContractorId(null);
    setExistingPayer(null);
    setLeadObjectId(null);
    setLeadSalespersonId(null);
    setLeadNotice(null);
    setLeadKind(null);
    setLeadObjectDropped(null);
    setMode("new");
    setExpandObj(null);
    setObjectQuery("");
    scope.setAddedKeys([]);
    setMonthlyGi("");
    setMonthlyOfi("");
    amountsGuard.reset(null);
    prefilledFor.current = null;
    wizard.reset();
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

  /** F2-2: kwoty i kamery wpisane dla innego obiektu (albo w drugim trybie) — zapis zablokowany do decyzji. */
  const amountValues: { label: string; value: string }[] = [
    { label: "kamery", value: form.cameraCount },
    { label: "abonament", value: form.monthlyAmount },
    { label: "w tym GI", value: monthlyGi },
    { label: "w tym OFI", value: monthlyOfi },
    { label: "dzierżawa", value: form.rentalAmount },
  ].filter((v) => v.value.trim() !== "");
  const amountsStale = amountsGuard.isStale(amountValues.length > 0);
  /** Edycja kwoty przypisuje kwoty bieżącemu obiektowi — ale nie „po cichu” zatwierdza ramki F2-2 (tylko jej przyciski). */
  const touchAmounts = () => {
    if (!amountsStale) amountsGuard.touch();
  };
  const clearAmounts = () => {
    setForm((prev) => ({ ...prev, cameraCount: "", monthlyAmount: "", rentalAmount: "" }));
    setMonthlyGi("");
    setMonthlyOfi("");
    amountsGuard.reset(null);
  };
  /** F2-4/F2-5: świeże okresy WYBRANEGO obiektu jeszcze się wczytują — zapis niedostępny. */
  const scopeLoading = expanding && !!expandObj && scope.linkedLoading;

  const handleNext = () => {
    const result = validateCurrentStep();
    if (!result.ok) {
      setError(result.message ?? "Uzupełnij wymagane pola.");
      return;
    }
    if (wizard.currentStep.id === "scope" && servicesError) {
      setError(servicesError);
      return;
    }
    setError(null);
    wizard.next();
  };

  const handleBack = () => {
    setError(null);
    wizard.back();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // If not on the last step, "Enter" acts as Dalej.
    if (!wizard.isLast) {
      handleNext();
      return;
    }

    const result = validateCurrentStep();
    if (!result.ok) {
      setError(result.message ?? "Uzupełnij wymagane pola.");
      return;
    }
    if (!expanding && !validateNIP(form.payerNip)) {
      setError("Podaj prawidłowy NIP płatnika (10 cyfr).");
      return;
    }
    if (servicesError) {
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
        setError("Abonament łączny jest mniejszy niż suma „w tym GI” i „w tym OFI” — popraw kwoty.");
        return;
      }
    }
    setError(null);

    // Flagi `objectHas*` zostają w payloadzie dla zgodności (starszy backend nie
    // zna okresów), ale liczymy je z listy — nie odwrotnie. Źródłem prawdy są
    // okresy, flagi to ich stan „na dziś” (`activeServiceFlagsOf` = lustro
    // `flagsFromServices` z backendu).
    const flags = activeServiceFlagsOf(
      form.objectServices.filter((s) => !!s.startDate)
    );

    // K2: szansa > „Użyj tego” (tylko gdy NIP w polu to nadal NIP tego kontrahenta).
    const payerContractorId =
      leadContractorId ??
      (existingPayer && normalizeNIP(existingPayer.nip) === normalizeNIP(form.payerNip) ? existingPayer.id : null);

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
      vtoolsOfferNumber: form.isCameraInstallation
        ? form.vtoolsOfferNumber || undefined
        : undefined,
      monthlyAmount: num(form.monthlyAmount),
      monthlyGi: hasGiLine ? num(monthlyGi) : undefined,
      monthlyOfi: hasOfiLine ? num(monthlyOfi) : undefined,
      contractLengthMonths: num(form.contractLengthMonths),
      rentalAmount: num(form.rentalAmount),
      rentalLengthMonths: num(form.rentalLengthMonths),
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
      // Usługi obiektu jako OKRESY — handlowiec ułożył je w kroku „Zakres”
      // (podpowiedziane z odpowiedzi o montaż kamer i wideorecepcję).
      objectServices: form.objectServices,
      objectHasCameras: !!flags.hasCameras,
      objectCameraCount: flags.cameraCount,
      objectHasSswin: !!flags.hasSswin,
      objectHasVideoreception: !!flags.hasVideoreception,
      objectHasOfi: !!flags.hasOfi,
      objectHasVideoverification: !!flags.hasVideoverification,
      objectHasKd: !!flags.hasKd,
      objectHasGi: !!flags.hasGi,
      objectInstallationType: "new",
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

    setLoading(true);
    try {
      const res = await createOrder(payload);
      clearDraft();
      onCreated?.();
      /*
       * Zlecenie z szansy wraca NA KARTĘ ZLECENIA: handlowiec przyszedł tu
       * z lejka po konkretny dokument i chce zobaczyć jego numer, powiązania
       * i przyciski maila, a nie pusty kreator „dodaj kolejne".
       */
      const warns = warningsOf(res.data);
      // R9 (ADV3-3): z ostrzeżeniami zostajemy na ekranie potwierdzenia (z „Otwórz zlecenie”) —
      // przejście na kartę zlecenia zgubiłoby je, zanim ktoś je przeczyta.
      if (lead && res.data?.id && warns.length === 0) {
        navigate(`/orders/${res.data.id}`);
        return;
      }
      setCreatedWarnings(warns);
      setCreatedNumber(res.data?.orderNumber ?? "");
      setCreatedId(res.data?.id ?? null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Wystąpił błąd podczas tworzenia zlecenia."
      );
    } finally {
      setLoading(false);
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
            <Button
              onClick={resetForm}
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              <Plus className="mr-2 h-4 w-4" />
              Dodaj kolejne zlecenie
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const { currentStep, stepIndex, totalSteps, isFirst, isLast } = wizard;
  const progress = ((stepIndex + 1) / totalSteps) * 100;

  return (
    <Card>
      <CardContent className="p-6">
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
              <AlertDescription>{error}</AlertDescription>
            </Alert>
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
                    onPick={(picked) => void loadPrefill(picked.id)}
                    onClear={() => {
                      // Odpięcie szansy NIE czyści pól: to, co już wpisane,
                      // jest teraz treścią zlecenia, a nie kopią szansy.
                      setLead(null);
                      setLeadContractorId(null);
                      setLeadObjectId(null);
                      setLeadSalespersonId(null);
                      setLeadNotice(null);
                      setLeadKind(null);
                      setLeadObjectDropped(null);
                    }}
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
                    value={form.requesterName}
                    onChange={handleInput("requesterName")}
                    className={inputCls}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="requesterPhone" className="text-slate-700">
                    Telefon <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="requesterPhone"
                      type="tel"
                      value={form.requesterPhone}
                      onChange={handleInput("requesterPhone")}
                      className={`pl-10 ${inputCls}`}
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="requesterEmail" className="text-slate-700">
                    Email <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="requesterEmail"
                      type="email"
                      value={form.requesterEmail}
                      onChange={handleInput("requesterEmail")}
                      className={`pl-10 ${inputCls}`}
                    />
                  </div>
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
                onCompanyFound={(company) => {
                  if (company.name) set("payerName", company.name);
                }}
                label="NIP Płatnika"
                id="payerNip"
              />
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
                  value={form.payerName}
                  onChange={handleInput("payerName")}
                  className={inputCls}
                />
              </div>
              </>)}
              <div className="space-y-2 md:max-w-md">
                <Label htmlFor="payerInvoiceEmail" className="text-slate-700">
                  Mail do faktur płatnika <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="payerInvoiceEmail"
                  type="email"
                  value={form.payerInvoiceEmail}
                  onChange={handleInput("payerInvoiceEmail")}
                  placeholder="faktury@firma.pl"
                  className={inputCls}
                />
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
              <LocationPicker
                variant="light"
                value={form.objectLocationUrl}
                initialAddress={form.objectAddress}
                onChange={(url) => set("objectLocationUrl", url)}
                onAddress={(address, city) => {
                  set("objectAddress", address);
                  set("objectCity", city);
                }}
              />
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
                    value={expanding ? expandObj?.name ?? "" : form.objectName}
                    onChange={handleInput("objectName")}
                    readOnly={expanding}
                    className={expanding ? `${inputCls} bg-slate-100 text-slate-600` : inputCls}
                  />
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
                    value={form.contactPerson}
                    onChange={handleInput("contactPerson")}
                    className={inputCls}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contactPhone" className="text-slate-700">
                    Telefon <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="contactPhone"
                      type="tel"
                      value={form.contactPhone}
                      onChange={handleInput("contactPhone")}
                      className={`pl-10 ${inputCls}`}
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contactEmail" className="text-slate-700">
                    Adres mailowy
                  </Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="contactEmail"
                      type="email"
                      value={form.contactEmail}
                      onChange={handleInput("contactEmail")}
                      className={`pl-10 ${inputCls}`}
                    />
                  </div>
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
                  value={form.vtoolsOfferNumber}
                  onChange={handleInput("vtoolsOfferNumber")}
                  className={inputCls}
                />
              </div>
            </section>
          )}

          {/* Step 7: Zakres i warunki usługi */}
          {currentStep.id === "scope" && (
            <section className="space-y-4">
              <SectionHeader icon={Wallet}>
                Zakres i warunki usługi
              </SectionHeader>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="cameraCount" className="text-slate-700">
                    <Camera className="mr-1 inline h-3 w-3" />
                    {expanding ? "Ilość kamer (łącznie po zmianie)" : "Ilość kamer"}
                  </Label>
                  <Input
                    id="cameraCount"
                    type="number"
                    min="0"
                    value={form.cameraCount}
                    onChange={(e) => {
                      touchAmounts();
                      setCameraCount(e.target.value);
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
                </div>
                <div className="space-y-2">
                  <Label htmlFor="megaphoneCount" className="text-slate-700">
                    <Megaphone className="mr-1 inline h-3 w-3" />
                    Ilość megafonów
                  </Label>
                  <Input
                    id="megaphoneCount"
                    type="number"
                    min="0"
                    value={form.megaphoneCount}
                    onChange={handleInput("megaphoneCount")}
                    className={inputCls}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="monthlyAmount" className="text-slate-700">
                    {expanding ? "Abonament łącznie po zmianie (zł netto)" : "Abonament (zł netto)"}
                  </Label>
                  <Input
                    id="monthlyAmount"
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.monthlyAmount}
                    onChange={(e) => {
                      touchAmounts();
                      set("monthlyAmount", e.target.value);
                    }}
                    className={inputCls}
                  />
                  {expanding && (
                    <p className="text-xs text-slate-500" data-testid="intake-monthly-hint">
                      Nowa łączna kwota abonamentu obiektu (przyrost policzy system). Puste = kwota bez zmiany.
                    </p>
                  )}
                </div>
                {hasGiLine && (
                  <div className="space-y-2">
                    <Label htmlFor="monthlyGi" className="text-slate-700">
                      w tym grupa interwencyjna (zł netto)
                    </Label>
                    <Input
                      id="monthlyGi"
                      type="number"
                      step="0.01"
                      min="0"
                      value={monthlyGi}
                      onChange={(e) => {
                        touchAmounts();
                        setMonthlyGi(e.target.value);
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
                    <Input
                      id="monthlyOfi"
                      type="number"
                      step="0.01"
                      min="0"
                      value={monthlyOfi}
                      onChange={(e) => {
                        touchAmounts();
                        setMonthlyOfi(e.target.value);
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
                  <Input
                    id="rentalAmount"
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.rentalAmount}
                    onChange={(e) => {
                      touchAmounts();
                      set("rentalAmount", e.target.value);
                    }}
                    className={inputCls}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contractLengthMonths" className="text-slate-700">
                    Długość kontraktu (mies.)
                  </Label>
                  <Input
                    id="contractLengthMonths"
                    type="number"
                    min="0"
                    value={form.contractLengthMonths}
                    onChange={handleInput("contractLengthMonths")}
                    className={inputCls}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="rentalLengthMonths" className="text-slate-700">
                    Długość dzierżawy (mies.)
                  </Label>
                  <Input
                    id="rentalLengthMonths"
                    type="number"
                    min="0"
                    value={form.rentalLengthMonths}
                    onChange={handleInput("rentalLengthMonths")}
                    className={inputCls}
                  />
                </div>
              </div>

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
                      type="date"
                      value={form.installationStartDate}
                      onChange={handleInput("installationStartDate")}
                      className={inputCls}
                    />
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
                    type="date"
                    value={form.serviceStartDate}
                    onChange={handleInput("serviceStartDate")}
                    className={inputCls}
                  />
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
                  className={inputCls}
                />
              </div>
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
