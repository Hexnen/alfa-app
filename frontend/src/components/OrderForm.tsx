/**
 * FORMULARZ ZLECENIA — usługi zakładanego obiektu jako OKRESY.
 *
 * Do września 2026 zlecenie opisywało usługi czterema checkboxami `objectHas*`,
 * z których backend robił obiekt „od zawsze i na zawsze”. Kartoteka obiektu
 * mówi dziś okresami (start wymagany, koniec opcjonalny), więc zlecenie —
 * jedyne miejsce, gdzie obiekt powstaje automatycznie — musi umieć powiedzieć
 * to samo. Stąd ten sam `ObjectServicesEditor`, co w kartotece, tylko `compact`.
 *
 * Flagi `objectHas*`/`objectCameraCount` nadal jadą w payloadzie (zgodność ze
 * starszym backendem), ale są WYLICZANE z okresów przez `activeServiceFlagsOf` —
 * nikt ich już nie klika.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Badge } from "./ui/badge";
import { Separator } from "./ui/separator";
import { ScrollArea } from "./ui/scroll-area";
import { Alert, AlertDescription } from "./ui/alert";
import { NIPField } from "./NIPField";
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
  ClipboardList,
  Check,
  AlertCircle,
  Home,
  Link2,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import type {
  Order,
  OrderInput,
  Contractor,
  CompanyData,
  ObjectRecord,
  ObjectServiceInput,
  ServiceChanges,
} from "@/lib/api";
import { getOrderPayerObjects, type OrderPayerObject } from "@/lib/api";
import { applyDefaultServiceStart, OBJECT_KINDS } from "@/lib/orderIntakeSteps";
import { normalizeNIP, validateNIP } from "@/lib/nip";
import {
  activeServiceFlagsOf,
  formatCurrency,
  installationTypeLabels,
  statusLabels,
  todayIsoLocal,
} from "@/lib/utils";
import {
  isDirectInput,
  isGoogleMapsUrl,
  parseCoords,
  resolveMapsLink,
  toMapsUrl,
} from "@/lib/maps-url";
import { ObjectServicesEditor } from "./ObjectServicesEditor";
import { OrderTargetScopePanel } from "./OrderTargetScope";
import { abonamentLinesOf, useAmountsContextGuard, useOrderTargetScope } from "@/lib/orderTargetScope";
import { SERVICE_REGISTRY, type ServiceKey } from "@/lib/serviceRegistry";
import { AMOUNT_RULES, COUNT_RULES, MONTHS_RULES, SETUP_AMOUNT_RULES, numberFieldError, numberFieldValue, numberToField, type DecimalRules } from "@/lib/numberField";

/** A1: pola liczbowe zlecenia (tekst → wspólny parser) z regułami jak backend. */
const NUM_FIELDS = [
  "cameraCount",
  "megaphoneCount",
  "monthlyAmount",
  "monthlyGi",
  "monthlyOfi",
  "contractLengthMonths",
  "rentalAmount",
  "rentalLengthMonths",
  "setupAmount",
] as const;
type NumField = (typeof NUM_FIELDS)[number];
const NUM_RULES: Record<NumField, DecimalRules> = {
  cameraCount: COUNT_RULES,
  megaphoneCount: COUNT_RULES,
  monthlyAmount: AMOUNT_RULES,
  monthlyGi: AMOUNT_RULES,
  monthlyOfi: AMOUNT_RULES,
  contractLengthMonths: MONTHS_RULES,
  rentalAmount: AMOUNT_RULES,
  rentalLengthMonths: MONTHS_RULES,
  setupAmount: SETUP_AMOUNT_RULES,
};
const NUM_LABELS: Record<NumField, string> = {
  cameraCount: "Ilość kamer",
  megaphoneCount: "Ilość megafonów",
  monthlyAmount: "Kwota abonamentu",
  monthlyGi: "W tym grupa interwencyjna",
  monthlyOfi: "W tym ochrona fizyczna",
  contractLengthMonths: "Długość kontraktu",
  rentalAmount: "Kwota dzierżawy",
  rentalLengthMonths: "Długość dzierżawy",
  setupAmount: "Wdrożenie / montaż jednorazowo",
};

/**
 * Migawka zlecenia (`serviceChanges`). Lista `GET /orders` oddaje ją jako tekst JSON (karta `GET /orders/:id` — sparsowaną),
 * a formularz edycji dostaje wiersz z listy — czytamy oba kształty (Ekipa S: S-4/S-5).
 */
function snapshotOf(order: Order | null | undefined): ServiceChanges | null {
  const sc = order?.serviceChanges as unknown;
  if (typeof sc === "string") {
    try {
      const v = JSON.parse(sc) as ServiceChanges | null;
      return v && typeof v === "object" && v.before && v.after ? v : null;
    } catch {
      return null;
    }
  }
  return (sc as ServiceChanges | null | undefined) ?? null;
}

interface OrderFormProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (data: OrderInput) => Promise<void>;
  order?: Order | null;
}

const orderStatuses = [
  { value: "new", label: "Nowe", color: "bg-blue-500" },
  { value: "in_progress", label: "W trakcie", color: "bg-yellow-500" },
  { value: "completed", label: "Zakończone", color: "bg-green-500" },
  { value: "cancelled", label: "Anulowane", color: "bg-red-500" },
];

export function OrderForm({ open, onClose, onSubmit, order }: OrderFormProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  // Contractor state
  const [contractorNIP, setContractorNIP] = useState(order?.payerNip || "");
  const [selectedContractor, setSelectedContractor] = useState<Contractor | null>(null);
  const [createContractor, setCreateContractor] = useState(!order);
  const [showContractorForm, setShowContractorForm] = useState(!order);
  /*
   * Retest P1 (2026-11-30): zlecenie BEZ kontrahenta w kartotece (zgłoszenie osoby prywatnej ze strony) — w edycji biuro
   * wybiera: „Osoba prywatna (bez NIP-u)” albo „Firma — uzupełnij NIP”. Kartoteka kontrahentów wymaga NIP-u, więc osoba
   * zostaje zleceniem bez kontrahenta; NIP z kartoteki backend podpina do kontrahenta (PUT /orders/:id).
   */
  const [payerKind, setPayerKind] = useState<"osoba" | "firma">(order && order.payerNip === "" ? "osoba" : "firma");
  
  // Object state
  // Wąski słownik `/orders/payer-objects` (bez kwot) — wystarcza klucz „orders”,
  // pełne `/contractors/:id/objects` wymagało Kontrahentów.
  const [contractorObjects, setContractorObjects] = useState<OrderPayerObject[]>([]);
  const [createObject, setCreateObject] = useState(!order);
  const [selectedObject, setSelectedObject] = useState<Pick<ObjectRecord, "id" | "name"> | null>(null);

  /** Okresy usług zakładanego obiektu (pole `objectServices` zlecenia). */
  const [objectServices, setObjectServices] = useState<ObjectServiceInput[]>([]);
  const [servicesValid, setServicesValid] = useState(true);
  /** Podpowiedź startu ostatnio rozdana wierszom — patrz `handleChange`. */
  const prevDefaultStart = useRef(todayIsoLocal());

  // Lokalizacja: nota pod polem linku + zajętość przycisku „Sprawdź link”.
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [locationBusy, setLocationBusy] = useState(false);

  // Form data
  const [formData, setFormData] = useState<OrderInput>({
    requesterName: "",
    requesterPhone: "",
    requesterEmail: "",
    payerName: "",
    payerNip: "",
    payerInvoiceEmail: "",
    objectName: "",
    objectKind: "",
    objectAddress: "",
    objectCity: "",
    objectLocationUrl: "",
    contactPerson: "",
    contactPhone: "",
    contactEmail: "",
    isCameraInstallation: false,
    internetIncluded: false,
    interventionGroup: false,
    videoReception: false,
    status: "new",
    serviceStartDate: "",
    installationStartDate: "",
    notes: "",
    // New fields
    createContractor: true,
    createObject: true,
    contractorAddress: "",
    contractorCity: "",
    contractorPhone: "",
    contractorEmail: "",
    contractorContactPerson: "",
    objectHasCameras: false,
    objectCameraCount: null,
    objectHasSswin: false,
    objectHasVideoreception: false,
    objectHasOfi: false,
    objectInstallationType: "new",
  });

  /** Obiekt z kartoteki, na który idzie zlecenie (`null` = zakładanie nowego obiektu). */
  const linkedObjectId = createObject ? null : formData.objectId ?? null;
  /** Start podpowiadany nowym okresom: „Początek usługi” albo dziś. */
  const defaultServiceStart =
    (formData.serviceStartDate || "").trim() || todayIsoLocal();

  /*
   * T1-W1: zakres zlecenia na obiekcie z kartoteki (stan docelowy) — wspólny z kreatorem `/orders/formularz`
   * (tryb „Rozszerzenie usługi”), patrz `OrderTargetScope.tsx`.
   */
  const scope = useOrderTargetScope({
    active: open,
    objectId: linkedObjectId,
    flags: formData,
    onFlagChange: (field, on) => setFormData((prev) => ({ ...prev, [field]: on })),
    targetCams: formData.cameraCount ?? null,
    defaultServiceStart,
    prevPeriods: order ? objectServices : [],
  });
  const { linkedState, targetKeys, setAddedKeys, svcTouched, setSvcTouched, setServiceFlag, buildTargetPeriods } = scope;

  /*
   * F2-2 (Ekipa F3): kwoty i kamery wpisane dla obiektu A nie jadą po cichu do zlecenia na obiekcie B (ani z „nowego
   * obiektu” na obiekt z kartoteki) — ramka „Zmieniono obiekt — sprawdź zakres i kwoty” + blokada zapisu do decyzji.
   * Wcześniej (także w HEAD) `handleSelectObject` zostawiał kwoty poprzedniego obiektu bez słowa.
   */
  const amountsCtxKey = createObject ? "new" : formData.objectId != null ? `obj:${formData.objectId}` : null;
  const amountsGuard = useAmountsContextGuard(amountsCtxKey);
  const { reset: resetAmountsCtx } = amountsGuard;
  const AMOUNT_FIELDS = ["cameraCount", "monthlyAmount", "monthlyGi", "monthlyOfi", "rentalAmount"] as const;
  const amountLabels: Record<(typeof AMOUNT_FIELDS)[number], string> = {
    cameraCount: "kamery",
    monthlyAmount: "abonament",
    monthlyGi: "w tym GI",
    monthlyOfi: "w tym OFI",
    rentalAmount: "dzierżawa",
  };
  const amountValues = AMOUNT_FIELDS.filter((k) => formData[k] != null).map((k) => `${amountLabels[k]} ${formData[k]}`);
  const amountsStale = !order && amountsGuard.isStale(amountValues.length > 0);
  const clearAmounts = () => {
    setFormData((prev) => ({ ...prev, cameraCount: undefined, monthlyAmount: undefined, monthlyGi: undefined, monthlyOfi: undefined, rentalAmount: undefined }));
    setNumText((prev) => ({ ...prev, cameraCount: undefined, monthlyAmount: undefined, monthlyGi: undefined, monthlyOfi: undefined, rentalAmount: undefined }));
    resetAmountsCtx(null);
  };
  /** F2-4/F2-5: świeże okresy wybranego obiektu jeszcze się wczytują — zapis niedostępny. */
  const scopeLoading = linkedObjectId != null && scope.linkedLoading;

  // Reset form when dialog opens/closes
  useEffect(() => {
    if (open) {
      const hasOrder = !!order;
      const hasContractor = hasOrder && order.payerContractorId != null;
      const hasObject = hasOrder && order.objectId != null;
      
      setContractorNIP(order?.payerNip || "");
      setPayerKind(order && order.payerNip === "" ? "osoba" : "firma");
      setSelectedContractor(order?.contractor || null);
      setCreateContractor(!hasContractor);
      setShowContractorForm(!hasContractor);
      setCreateObject(!hasObject);
      setSelectedObject(order?.object || null);
      setError(null);
      setServicesValid(true);
      setLocationNote(null);
      resetAmountsCtx(null);

      /*
       * Okresy usług: przy edycji bierzemy to, co zapamiętało zlecenie, a gdy
       * pola jeszcze nie ma (zlecenie sprzed tej zmiany) — odtwarzamy je z
       * odpowiedzi „montaż kamer” i „wideo recepcja”, dokładnie tak, jak zrobiłby
       * to backend w fallbacku. SSWiN-u i ochrony fizycznej nie zgadujemy.
       */
      const defaultStart = (order?.serviceStartDate || "").trim() || todayIsoLocal();
      prevDefaultStart.current = defaultStart;
      const derived: ObjectServiceInput[] = [];
      if (order?.isCameraInstallation) {
        derived.push({
          service: "kamery",
          startDate: defaultStart,
          endDate: null,
          cameraCount: order.cameraCount ?? null,
        });
      }
      if (order?.videoReception) {
        derived.push({
          service: "wideorecepcja",
          startDate: defaultStart,
          endDate: null,
        });
      }
      setObjectServices(order?.objectServices ?? derived);
      setAddedKeys(
        (order?.objectServices ?? derived)
          .map((p) => p.service as ServiceKey)
          .filter((k, i, all) => SERVICE_REGISTRY.some((d) => d.key === k) && all.indexOf(k) === i)
      );
      setSvcTouched(false);
      setNumText({});

      setFormData({
        requesterName: order?.requesterName || "",
        requesterPhone: order?.requesterPhone || "",
        requesterEmail: order?.requesterEmail || "",
        payerName: order?.payerName || "",
        payerNip: order?.payerNip || "",
        payerInvoiceEmail: order?.payerInvoiceEmail || "",
        payerContractorId: order?.payerContractorId ?? undefined,
        objectName: order?.objectName || "",
        objectKind: order?.objectKind || "",
        objectAddress: order?.objectAddress || "",
        objectCity: order?.objectCity || "",
        objectLocationUrl: order?.objectLocationUrl || "",
        objectId: order?.objectId ?? undefined,
        contactPerson: order?.contactPerson || "",
        contactPhone: order?.contactPhone || "",
        contactEmail: order?.contactEmail || "",
        isCameraInstallation: order?.isCameraInstallation || false,
        internetIncluded: order?.internetIncluded || false,
        interventionGroup: order?.interventionGroup || false,
        videoReception: order?.videoReception || false,
        cameraCount: order?.cameraCount ?? undefined,
        megaphoneCount: order?.megaphoneCount ?? undefined,
        vtoolsOfferNumber: order?.vtoolsOfferNumber || "",
        monthlyAmount: order?.monthlyAmount ?? undefined,
        // S-4 (Ekipa S): kwoty „w tym GI/OFI” przy edycji — bieżące linie z migawki zlecenia (kolumn linii zlecenie nie ma).
        monthlyGi: snapshotOf(order)?.after?.monthlyGi ?? undefined,
        monthlyOfi: snapshotOf(order)?.after?.monthlyOfi ?? undefined,
        contractLengthMonths: order?.contractLengthMonths ?? undefined,
        rentalAmount: order?.rentalAmount ?? undefined,
        rentalLengthMonths: order?.rentalLengthMonths ?? undefined,
        // Migracja 0128: wdrożenie jednorazowo i „sam montaż, bez abonamentu”.
        setupAmount: order?.setupAmount ?? undefined,
        noSubscription: order?.noSubscription ?? false,
        invoiceIssuer: order?.invoiceIssuer || "",
        status: order?.status || "new",
        serviceStartDate: order?.serviceStartDate || "",
        installationStartDate: order?.installationStartDate || "",
        notes: order?.notes || "",
        createContractor: !hasContractor,
        createObject: !hasObject,
        contractorAddress: "",
        contractorCity: "",
        contractorPhone: "",
        contractorEmail: "",
        contractorContactPerson: "",
        // Usługi zakładanego obiektu podpowiadamy z samego zlecenia: montaż
        // kamer i wideorecepcja są już w formularzu, więc nie każemy wpisywać
        // tego drugi raz. SSWiN i OFI zlecenie ZDW opisuje, więc zostają puste.
        objectHasCameras: order?.isCameraInstallation || false,
        objectCameraCount: order?.cameraCount ?? null,
        objectHasSswin: false,
        objectHasVideoreception: order?.videoReception || false,
        objectHasOfi: false,
        objectInstallationType: "new",
      });
      
      if (order?.payerContractorId) {
        loadContractorObjects(order.payerContractorId);
      }
    }
  }, [open, order, setAddedKeys, setSvcTouched, resetAmountsCtx]);

  const loadContractorObjects = async (contractorId: number) => {
    try {
      const response = await getOrderPayerObjects(contractorId);
      setContractorObjects(response.data || []);
    } catch (err) {
      console.error("Error loading contractor objects:", err);
    }
  };

  const handleNIPChange = useCallback((nip: string, contractor: Contractor | null) => {
    setContractorNIP(nip);
    setFormData((prev) => ({
      ...prev,
      payerNip: nip,
    }));
    
    if (contractor) {
      // NIP exists - contractor found
      setSelectedContractor(contractor);
      setCreateContractor(false);
      setShowContractorForm(false);
      setFormData((prev) => ({
        ...prev,
        payerName: contractor.name,
        payerContractorId: contractor.id,
        createContractor: false,
      }));
      // Load contractor's objects
      loadContractorObjects(contractor.id);
    } else if (nip.length === 10 && validateNIP(nip)) {
      // NIP is valid but doesn't exist - show form to create new contractor
      setSelectedContractor(null);
      setCreateContractor(true);
      setShowContractorForm(true);
      setFormData((prev) => ({
        ...prev,
        payerContractorId: undefined,
        createContractor: true,
      }));
      setContractorObjects([]);
    }
  }, []);

  /** Dane z wykazu VAT MF → pola nowego kontrahenta (telefon i mail zostają ręczne). */
  const handleCompanyFound = useCallback((company: CompanyData) => {
    setFormData((prev) => ({
      ...prev,
      payerName: company.name || prev.payerName,
      contractorAddress: company.address || prev.contractorAddress,
      contractorCity: company.city || prev.contractorCity,
    }));
  }, []);

  const handleUseExistingContractor = useCallback((contractor: Contractor) => {
    setSelectedContractor(contractor);
    setCreateContractor(false);
    setShowContractorForm(false);
    setFormData((prev) => ({
      ...prev,
      payerName: contractor.name,
      payerContractorId: contractor.id,
      createContractor: false,
    }));
    loadContractorObjects(contractor.id);
  }, []);

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    /*
     * „Początek usługi” jest domyślnym startem okresów, ale ludzie wypełniają
     * formularz w dowolnej kolejności: najpierw dodają usługi (start = dziś),
     * potem wpisują właściwą datę. Przestawiamy więc TYLKO te wiersze, które
     * nadal trzymają poprzednią podpowiedź — ręczna poprawka zostaje.
     */
    if (name === "serviceStartDate") {
      const prev = prevDefaultStart.current;
      const next = value.trim() || todayIsoLocal();
      prevDefaultStart.current = next;
      setObjectServices((rows) => applyDefaultServiceStart(rows, prev, next));
    }
  };

  /*
   * A1 (ankieta zlecenia 2026-11-28): pola liczbowe są TEKSTOWE — `type="number"` w Chromium z polskim locale
   * połykał przecinek („1,5” → 15). Tekst pola trzyma `numText` (tylko pola ruszone przez użytkownika), a do
   * `formData` trafia liczba ze wspólnego parsera (`@/lib/numberField`), gdy tekst jest poprawny. Błędny tekst
   * zostaje w polu z komunikatem i blokuje zapis.
   */
  const [numText, setNumText] = useState<Partial<Record<NumField, string>>>({});
  const numDisplay = (name: NumField) => numText[name] ?? numberToField(formData[name] as number | null | undefined);
  const numError = (name: NumField) => (numText[name] != null ? numberFieldError(numText[name], NUM_RULES[name]) : null);
  const handleNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    const key = name as NumField;
    // F2-2: kwota/kamery należą do bieżącego obiektu (ramki „Zmieniono obiekt” nie zatwierdza się edycją pola).
    if ((AMOUNT_FIELDS as readonly string[]).includes(name) && !amountsStale) amountsGuard.touch();
    setNumText((prev) => ({ ...prev, [key]: value }));
    if (numberFieldError(value, NUM_RULES[key])) return;
    const n = numberFieldValue(value);
    setFormData((prev) => ({
      ...prev,
      [name]: n,
      // D4: wpisany abonament ≥ 1 gr zdejmuje „sam montaż” (kwota wygrywa — jak backend i arkusz wygranej).
      ...(key === "monthlyAmount" && n != null && n >= 0.01 ? { noSubscription: false } : {}),
    }));
    if (key === "monthlyAmount" || key === "setupAmount") setSubError(null);
  };
  const numFieldProps = (name: NumField) => ({
    id: name,
    name,
    type: "text" as const,
    inputMode: (NUM_RULES[name].integer ? "numeric" : "decimal") as "numeric" | "decimal",
    autoComplete: "off",
    value: numDisplay(name),
    onChange: handleNumberChange,
    "aria-invalid": numError(name) ? true : undefined,
  });
  const numErrorEl = (name: NumField) =>
    numError(name) ? (
      <p className="text-xs text-red-600" role="alert" data-testid="decimal-field-error">
        {numError(name)}
      </p>
    ) : null;

  // --- Lokalizacja: link Google Maps ------------------------------------------

  const locationUrl = (formData.objectLocationUrl || "").trim();
  /** Link spoza domen Google nie zapisze się później na obiekcie (`objects.maps_url`). */
  const locationSuspicious = locationUrl !== "" && !isGoogleMapsUrl(locationUrl);

  /**
   * To, co człowiek wkleił w pole linku: gołe „szer, dł” zamieniamy na kanoniczny
   * link Google (tak samo, jak robi to `LocationPicker`), link zostawiamy jak
   * jest — od odczytania pinezki jest osobny przycisk.
   */
  const handleLocationInput = useCallback((raw: string) => {
    const value = raw.trim();
    if (!value) return;
    const coords = parseCoords(value);
    if (coords && !/^https?:\/\//i.test(value)) {
      setFormData((prev) => ({
        ...prev,
        objectLocationUrl: toMapsUrl(coords.lat, coords.lng),
      }));
      setLocationNote(`Współrzędne: ${coords.lat}, ${coords.lng}`);
      return;
    }
    setFormData((prev) => ({ ...prev, objectLocationUrl: value }));
    if (coords) setLocationNote(`Współrzędne z linku: ${coords.lat}, ${coords.lng}`);
  }, []);

  /**
   * „Sprawdź link” — parser, a gdy w tekście współrzędnych nie ma, prośba do
   * serwera o rozwinięcie krótkiego linku (`maps.app.goo.gl`; przeglądarka nie
   * pójdzie za tym przekierowaniem przez CORS).
   */
  const checkLocationLink = useCallback(async (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    setLocationBusy(true);
    setLocationNote(null);
    try {
      const hit = await resolveMapsLink(value);
      setLocationNote(
        `${hit.source === "resolved" ? "Krótki link rozwinięty" : "Odczytano z linku"}: ${hit.lat}, ${hit.lng}`
      );
    } catch (e) {
      setLocationNote(
        e instanceof Error ? e.message : "Nie udało się odczytać pinezki z tego linku."
      );
    } finally {
      setLocationBusy(false);
    }
  }, []);

  // --- Usługi zakładanego obiektu ---------------------------------------------

  /** Stan usług „na dziś” policzony z okresów — to samo, co zrobi backend. */
  const serviceFlags = useMemo(
    () => activeServiceFlagsOf(objectServices.filter((s) => !!s.startDate)),
    [objectServices]
  );

  /** Czy pokazujemy edytor okresów (tylko przy zakładaniu nowego obiektu). */
  const showServicesEditor = createObject && !order;

  /** Linie abonamentu, dla których formularz pyta o kwotę „w tym” (GI liczona niezależnie). */
  const lineKeys: ServiceKey[] = linkedObjectId != null ? targetKeys : SERVICE_REGISTRY.filter((d) => serviceFlags[d.flag]).map((d) => d.key);
  /** Edycja zlecenia, które założyło obiekt — zakres i kwoty zmienia się w kartotece (T1-Ś4). */
  const createdObjectOrder = order?.kind === "nowy_obiekt";
  /*
   * S-4 (Ekipa S): pola „w tym GI/OFI” także w EDYCJI zlecenia na obiekcie z kartoteki (backend przyjmuje je w PUT i liczy
   * linie migawki) — bez nich podniesiona kwota szła po cichu do ZDW. Zlecenie, które założyło obiekt — nie (T1-Ś4).
   */
  const linesEditable = !order || (!createdObjectOrder && linkedObjectId != null);
  const showGiLine = linesEditable && lineKeys.includes("gi");
  const showOfiLine = linesEditable && abonamentLinesOf(lineKeys).ofi;

  /*
   * S-5 (Ekipa S): wyczyszczony warunek zlecenia „zmiana” = zlecenie nie zmienia tej wartości (reguła L4 backendu: wartość
   * z ostatnio wprowadzonych warunków, bez wprowadzenia — ze stanu przy wygranej/przyjęciu). Formularz pokazuje ją przy
   * pustym polu (podpowiedź + podgląd), zamiast udawać, że pole jest puste. Zlecenie serwisowe/nowy obiekt — czyszczenie wprost.
   */
  const keepRule = order?.kind === "zmiana" && !createdObjectOrder;
  const orderSnap = useMemo(() => snapshotOf(order), [order]);
  const keepBase = orderSnap ? orderSnap.applied?.target ?? orderSnap.before : null;
  const keepSource = orderSnap?.applied ? "ostatnio wprowadzone do kartoteki" : "stan przy przyjęciu/wygranej";
  const plDate = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : d ?? "");
  const keepHint = (k: "monthlyAmount" | "rentalAmount" | "contractLengthMonths" | "cameraCount"): string | null => {
    if (!keepRule || formData[k] != null) return null;
    if (k === "cameraCount") {
      // S2-4 (test S2): stan docelowy = kamery z migawki (`after`), nie kolumna zlecenia (po edycji 2, a migawka 4).
      const keepCams = orderSnap?.after?.cameraCount ?? order?.cameraCount;
      return orderSnap && order?.cameraCount != null ? `Puste = bez zmiany — zostaje ${keepCams} (łączny stan docelowy).` : null;
    }
    if (!keepBase) {
      return k === "contractLengthMonths"
        ? "Puste = bez nowego końca umowy (zostaje jak w kartotece)."
        : `Puste = zlecenie nie zmienia ${k === "monthlyAmount" ? "abonamentu" : "dzierżawy"} (zostaje jak w kartotece).`;
    }
    if (k === "monthlyAmount") {
      const total = (keepBase.monthlyZdw ?? 0) + (keepBase.monthlyOfi ?? 0) + (keepBase.monthlyGi ?? 0);
      return `Puste = zlecenie nie zmienia abonamentu — obowiązuje ${formatCurrency(total)} (${keepSource}).`;
    }
    if (k === "rentalAmount") {
      return `Puste = zlecenie nie zmienia dzierżawy — obowiązuje ${keepBase.monthlyRental != null ? formatCurrency(keepBase.monthlyRental) : "brak"} (${keepSource}).`;
    }
    return `Puste = bez nowego końca umowy — zostaje ${keepBase.expectedEndDate ? plDate(keepBase.expectedEndDate) : "bez daty"} (${keepSource}).`;
  };
  const keepPlaceholder = (k: "monthlyAmount" | "rentalAmount"): string | undefined => {
    if (!keepRule || !keepBase) return undefined;
    const v = k === "monthlyAmount" ? (keepBase.monthlyZdw ?? 0) + (keepBase.monthlyOfi ?? 0) + (keepBase.monthlyGi ?? 0) : keepBase.monthlyRental;
    return v != null ? `obowiązuje ${v}` : undefined;
  };
  /**
   * S2-9 (test S2): wyczyszczone „w tym GI/OFI” w edycji = linia bez zmiany (backend zostawia linię z migawki `after`, reszta
   * łącznej kwoty idzie do ZDW). Pokazujemy ją jak pozostałe pola: podpowiedź + placeholder „obowiązuje …”.
   */
  const lineKeep = (k: "monthlyGi" | "monthlyOfi"): number | null => {
    if (!order || !keepRule || formData[k] != null) return null;
    const v = orderSnap?.after?.[k];
    return v != null ? v : null;
  };
  /** Podgląd edycji: co zrobią wyczyszczone pola i podział GI/OFI (S-4/S-5). */
  const termsPreview = useMemo(() => {
    if (!order || !keepRule) return [] as { text: string; warn?: boolean }[];
    const out: { text: string; warn?: boolean }[] = [];
    const labels = { monthlyAmount: "Abonament", rentalAmount: "Dzierżawa", contractLengthMonths: "Długość umowy", cameraCount: "Liczba kamer" } as const;
    for (const k of ["monthlyAmount", "rentalAmount", "contractLengthMonths", "cameraCount"] as const) {
      if (order[k] != null && formData[k] == null) {
        const h = keepHint(k);
        if (h) out.push({ text: `${labels[k]} — pole wyczyszczone: ${h.replace(/^Puste = /, "")}` });
      }
    }
    const total = formData.monthlyAmount ?? null;
    const giTyped = showGiLine ? formData.monthlyGi ?? null : null;
    const ofiTyped = showOfiLine ? formData.monthlyOfi ?? null : null;
    // S2-9: pole wyczyszczone → linia z migawki (bez zmian), jak liczy backend.
    const giKeep = showGiLine ? lineKeep("monthlyGi") : null;
    const ofiKeep = showOfiLine ? lineKeep("monthlyOfi") : null;
    const gi = giTyped ?? giKeep;
    const ofi = ofiTyped ?? ofiKeep;
    if (giTyped != null && giTyped < 0) out.push({ text: `Kwota „w tym GI” nie może być ujemna (${formatCurrency(giTyped)}) — popraw.`, warn: true });
    if (ofiTyped != null && ofiTyped < 0) out.push({ text: `Kwota „w tym OFI” nie może być ujemna (${formatCurrency(ofiTyped)}) — popraw.`, warn: true });
    if (total != null && (gi != null || ofi != null) && !((giTyped ?? 0) < 0 || (ofiTyped ?? 0) < 0)) {
      const zdw = Math.round((total - (gi ?? 0) - (ofi ?? 0)) * 100) / 100;
      out.push(
        zdw < 0
          ? { text: `Linie GI/OFI (${formatCurrency((gi ?? 0) + (ofi ?? 0))}) są większe niż łączny abonament ${formatCurrency(total)} — popraw kwoty.`, warn: true }
          : {
              text: `Abonament łącznie ${formatCurrency(total)}: ${gi != null ? `GI ${formatCurrency(gi)}${giTyped == null ? " (bez zmian)" : ""}, ` : ""}${
                ofi != null ? `OFI ${formatCurrency(ofi)}${ofiTyped == null ? " (bez zmian)" : ""}, ` : ""
              }ZDW ${formatCurrency(zdw)}${ofi == null && orderSnap?.after?.monthlyOfi ? ` (+ OFI bez zmian)` : ""}.`,
            }
      );
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, orderSnap, keepRule, keepBase, formData, showGiLine, showOfiLine]);

  /** Migracja 0128 (D4): „sam montaż” — tylko bez kwoty abonamentu (kwota ≥ 0,01 zł wygrywa). */
  const noSubscriptionOn = !!formData.noSubscription && !((formData.monthlyAmount ?? 0) >= 0.01);
  const subscriptionMissing = (() => {
    if (formData.noSubscription || (formData.monthlyAmount ?? 0) >= 0.01) return false;
    if (!order) return createObject;
    return !keepRule && (order.monthlyAmount ?? 0) >= 0.01;
  })();
  const [subError, setSubError] = useState<string | null>(null);

  const handleSelectObject = (obj: OrderPayerObject) => {
    setSelectedObject(obj);
    setCreateObject(false);
    setAddedKeys([]);
    setSvcTouched(false);
    setFormData((prev) => ({
      ...prev,
      objectId: obj.id,
      objectName: obj.name,
      objectAddress: obj.address || prev.objectAddress,
      objectCity: obj.city || prev.objectCity,
      createObject: false,
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // A1: niepoprawny tekst w polu liczbowym (np. „abc”, „1.234,56”) — nic nie idzie do serwera.
    const badNum = NUM_FIELDS.find((k) => numError(k));
    if (badNum) {
      setError(`${NUM_LABELS[badNum]}: ${numError(badNum)}.`);
      document.getElementById(badNum)?.focus();
      return;
    }
    
    // Validation
    const noContractorEdit = !!order && order.payerContractorId == null;
    const privatePayer = noContractorEdit && payerKind === "osoba";
    if (!privatePayer && (!formData.payerNip || !validateNIP(formData.payerNip))) {
      setError(noContractorEdit ? "Podaj prawidłowy NIP firmy albo wybierz „Osoba prywatna (bez NIP-u)”." : "Podaj prawidłowy NIP");
      if (noContractorEdit) document.getElementById("payerNipEdit")?.focus();
      return;
    }
    
    if (!formData.payerName) {
      setError("Podaj nazwę płatnika");
      return;
    }
    
    if (createContractor && !formData.payerContractorId) {
      // Creating new contractor - validate required fields
      if (!formData.payerName) {
        setError("Podaj nazwę kontrahenta");
        return;
      }
    } else if (!formData.payerContractorId) {
      setError("Wybierz lub utwórz kontrahenta");
      return;
    }
    
    if (createObject) {
      // Creating new object - validate required fields
      if (!formData.objectName) {
        setError("Podaj nazwę obiektu");
        return;
      }
      if (!formData.objectInstallationType) {
        setError("Wybierz typ instalacji");
        return;
      }
      if (!servicesValid) {
        setError("Popraw okresy usług obiektu — sprawdź daty i liczbę kamer.");
        return;
      }
    } else if (!formData.objectId) {
      setError("Wybierz lub utwórz obiekt");
      return;
    }
    if (scopeLoading) {
      setError("Wczytuję usługi obiektu — zapis będzie możliwy za chwilę.");
      return;
    }
    if (amountsStale) {
      setError("Zmieniono obiekt — sprawdź zakres i kwoty: wyczyść je albo potwierdź „Zostaw” w ramce przy danych obiektu.");
      return;
    }
    /*
     * Migracja 0128 (D4, błąd A7): zlecenie bez abonamentu nie idzie „po cichu”. Nowe zlecenie zakładające obiekt — kwota
     * abonamentu albo jawne „Sam montaż / jednorazowo — bez abonamentu”. Edycja — tylko gdy ktoś WYCZYŚCIŁ abonament
     * (zlecenie „zmiana”: puste = bez zmiany; stare zlecenia bez kwot dalej zapisują się jak dotąd).
     */
    if (subscriptionMissing) {
      const msg = "Abonament jest pusty — wpisz kwotę abonamentu albo zaznacz „Sam montaż / jednorazowo — bez abonamentu”.";
      setError(msg);
      setSubError(msg);
      document.getElementById("noSubscription")?.focus();
      return;
    }

    setLoading(true);
    try {
      /*
       * T1-W1: obiekt z kartoteki — zakres zlecenia = pełny STAN DOCELOWY (usługi obiektu ∪ dopisane), a nie
       * pusta lista. Przy edycji bez ruszania zakresu odsyłamy zakres zlecenia bez zmian (ADV-L1/L2).
       */
      const existingTarget = !createObject && linkedObjectId != null && (!order || (svcTouched && !createdObjectOrder));
      /*
       * S-5 (Ekipa S): pole liczbowe wyczyszczone w edycji jedzie jako `null` (wcześniej `undefined` znikało z body PUT,
       * a backend czytał brak klucza jako „bez zmiany” — reguła L4 działała tylko przez API).
       */
      const cleared: Partial<Record<keyof OrderInput, null>> = {};
      if (order) {
        for (const k of ["cameraCount", "megaphoneCount", "monthlyAmount", "contractLengthMonths", "rentalAmount", "rentalLengthMonths", "setupAmount"] as const) {
          if (formData[k] == null && order[k] != null) cleared[k] = null;
        }
      }
      await onSubmit({
        ...formData,
        payerNip: privatePayer ? "" : normalizeNIP(formData.payerNip),
        createContractor,
        createObject,
        // Okresy usług zakładanego obiektu; flagi `objectHas*` jadą obok tylko
        // dla zgodności i są z nich WYLICZONE (`activeServiceFlagsOf`).
        objectServices: existingTarget ? buildTargetPeriods() : objectServices,
        // Linie GI/OFI tylko przy przyjęciu (PUT ich nie zna — zlecenie nie ma kolumn linii).
        monthlyGi: showGiLine ? formData.monthlyGi : undefined,
        monthlyOfi: showOfiLine ? formData.monthlyOfi : undefined,
        objectHasCameras: !!serviceFlags.hasCameras,
        objectCameraCount: serviceFlags.cameraCount,
        objectHasSswin: !!serviceFlags.hasSswin,
        objectHasVideoreception: !!serviceFlags.hasVideoreception,
        objectHasOfi: !!serviceFlags.hasOfi,
        objectHasVideoverification: !!serviceFlags.hasVideoverification,
        objectHasKd: !!serviceFlags.hasKd,
        objectHasGi: !!serviceFlags.hasGi,
        // Migracja 0128: „sam montaż” liczy się tylko bez kwoty abonamentu; opis „wg oferty” zostaje przy niezmienionej kwocie.
        noSubscription: noSubscriptionOn,
        setupNote: formData.setupAmount != null && order?.setupAmount === formData.setupAmount ? order?.setupNote ?? undefined : order?.setupNote ? null : undefined,
        ...(cleared as Partial<OrderInput>),
      });
      onClose();
    } catch (err) {
      console.error("Error submitting form:", err);
      setError((err instanceof Error && err.message) || "Wystąpił błąd podczas zapisywania");
    } finally {
      setLoading(false);
    }
  };

  const getStatusLabel = (status: string) => {
    return orderStatuses.find((s) => s.value === status)?.label || status;
  };

  const isEditing = !!order;

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-4xl max-h-[95vh] p-0 overflow-hidden bg-slate-50">
        <DialogHeader className="px-6 py-4 bg-white border-b border-slate-200">
          <DialogTitle className="flex items-center gap-3 text-xl font-semibold text-slate-800">
            <div className="p-2 bg-indigo-100 rounded-lg">
              <ClipboardList className="w-5 h-5 text-indigo-600" />
            </div>
            {order ? `Zlecenie ${order.orderNumber}` : "Nowe zlecenie montażu"}
          </DialogTitle>
          {/* R9 (ADV3-14): opis dla czytników ekranu — bez niego Radix ostrzega „Missing Description”. */}
          <DialogDescription className="sr-only">
            {order ? "Edycja danych zlecenia montażu." : "Formularz nowego zlecenia montażu."}
          </DialogDescription>
          {order && (
            <div className="flex items-center gap-2 mt-2">
              <Badge
                variant="secondary"
                className={`${
                  orderStatuses.find((s) => s.value === formData.status)
                    ?.color || "bg-gray-500"
                } text-white`}
              >
                {getStatusLabel(formData.status || "new")}
              </Badge>
              <span className="text-sm text-slate-500">
                Utworzono: {new Date(order.createdAt).toLocaleDateString("pl-PL")}
              </span>
            </div>
          )}
        </DialogHeader>

        <ScrollArea className="max-h-[calc(95vh-140px)]">
          <form onSubmit={handleSubmit} className="p-6 space-y-8">
            {error && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {/* Osoba zlecająca */}
            <section className="space-y-4">
              <div className="flex items-center gap-2 text-slate-700">
                <User className="w-4 h-4" />
                <h3 className="font-semibold uppercase tracking-wide text-sm">
                  Osoba zlecająca
                </h3>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="requesterName" className="text-slate-700">
                    Imię i nazwisko <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="requesterName"
                    name="requesterName"
                    value={formData.requesterName}
                    onChange={handleChange}
                    required
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="requesterPhone" className="text-slate-700">
                    Telefon <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <Input
                      id="requesterPhone"
                      name="requesterPhone"
                      type="tel"
                      value={formData.requesterPhone}
                      onChange={handleChange}
                      required
                      className="pl-10 bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="requesterEmail" className="text-slate-700">
                    Email <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <Input
                      id="requesterEmail"
                      name="requesterEmail"
                      type="email"
                      value={formData.requesterEmail}
                      onChange={handleChange}
                      required
                      className="pl-10 bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                    />
                  </div>
                </div>
              </div>
            </section>

            <Separator className="bg-slate-200" />

            {/* Dane płatnika */}
            <section className="space-y-4">
              <div className="flex items-center gap-2 text-slate-700">
                <Building2 className="w-4 h-4" />
                <h3 className="font-semibold uppercase tracking-wide text-sm">
                  Dane płatnika
                </h3>
              </div>

              {/* Retest P1: edycja zlecenia bez kontrahenta — osoba prywatna albo firma z NIP-em do uzupełnienia. */}
              {isEditing && order?.payerContractorId == null ? (
                <div className="p-4 bg-white border border-slate-200 rounded-lg space-y-3" data-testid="order-payer-kind">
                  <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Kto jest płatnikiem">
                    {(
                      [
                        ["osoba", "Osoba prywatna (bez NIP-u)"],
                        ["firma", "Firma — uzupełnij NIP"],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={payerKind === k}
                        data-testid={`order-payer-kind-${k}`}
                        onClick={() => {
                          setPayerKind(k);
                          setError(null);
                        }}
                        className={
                          "rounded-md border px-3 py-1.5 text-sm font-medium " +
                          (payerKind === k ? "border-indigo-500 bg-indigo-50 text-indigo-800" : "border-slate-300 bg-white text-slate-700")
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-slate-500">
                    {payerKind === "osoba"
                      ? "Kartoteka kontrahentów wymaga NIP-u, więc osoba prywatna zostaje zleceniem bez kontrahenta i obiektu w kartotece — kwoty, warunki i status uzupełniasz tutaj."
                      : "NIP firmy z kartoteki podepnie jej kontrahenta do zlecenia. Firmy spoza kartoteki najpierw dodaj w Kontrahentach."}
                  </p>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {payerKind === "firma" && (
                      <div className="space-y-2">
                        <Label htmlFor="payerNipEdit">
                          NIP firmy <span className="text-red-500">*</span>
                        </Label>
                        <Input
                          id="payerNipEdit"
                          data-testid="order-payer-nip-edit"
                          value={formData.payerNip}
                          inputMode="numeric"
                          placeholder="10 cyfr"
                          onChange={(e) => setFormData((prev) => ({ ...prev, payerNip: e.target.value }))}
                          className="bg-white"
                        />
                      </div>
                    )}
                    <div className="space-y-2">
                      <Label htmlFor="payerNameEdit">
                        {payerKind === "osoba" ? "Płatnik (imię i nazwisko)" : "Nazwa firmy"} <span className="text-red-500">*</span>
                      </Label>
                      <Input
                        id="payerNameEdit"
                        name="payerName"
                        data-testid="order-payer-name-edit"
                        value={formData.payerName}
                        onChange={handleChange}
                        className="bg-white"
                      />
                    </div>
                  </div>
                </div>
              ) : (
              <NIPField
                value={contractorNIP}
                onChange={handleNIPChange}
                onUseExisting={handleUseExistingContractor}
                onCompanyFound={handleCompanyFound}
                disabled={isEditing}
              />
              )}

              {/* New Contractor Form */}
              {showContractorForm && createContractor && !isEditing && (
                <div className="p-4 bg-white border border-slate-200 rounded-lg space-y-4">
                  <h4 className="font-medium text-slate-700 flex items-center gap-2">
                    <Check className="w-4 h-4 text-green-500" />
                    Tworzenie nowego kontrahenta
                  </h4>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="payerName">
                        Nazwa kontrahenta <span className="text-red-500">*</span>
                      </Label>
                      <Input
                        id="payerName"
                        name="payerName"
                        value={formData.payerName}
                        onChange={handleChange}
                        placeholder="Nazwa firmy"
                        required
                        className="bg-white"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="contractorPhone">Telefon</Label>
                      <Input
                        id="contractorPhone"
                        name="contractorPhone"
                        value={formData.contractorPhone || ""}
                        onChange={handleChange}
                        placeholder="Opcjonalnie"
                        className="bg-white"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="contractorEmail">Email</Label>
                      <Input
                        id="contractorEmail"
                        name="contractorEmail"
                        type="email"
                        value={formData.contractorEmail || ""}
                        onChange={handleChange}
                        placeholder="Opcjonalnie"
                        className="bg-white"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="contractorContactPerson">Osoba kontaktowa</Label>
                      <Input
                        id="contractorContactPerson"
                        name="contractorContactPerson"
                        value={formData.contractorContactPerson || ""}
                        onChange={handleChange}
                        placeholder="Opcjonalnie"
                        className="bg-white"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="contractorAddress">Adres</Label>
                      <Input
                        id="contractorAddress"
                        name="contractorAddress"
                        value={formData.contractorAddress || ""}
                        onChange={handleChange}
                        placeholder="Ulica i numer"
                        className="bg-white"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="contractorCity">Miasto</Label>
                      <Input
                        id="contractorCity"
                        name="contractorCity"
                        value={formData.contractorCity || ""}
                        onChange={handleChange}
                        placeholder="Miasto"
                        className="bg-white"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Selected Contractor Info (when editing or using existing) */}
              {(selectedContractor || isEditing) && !createContractor && (
                <div className="p-4 bg-green-50 border border-green-200 rounded-lg">
                  <div className="flex items-center gap-2 text-green-800">
                    <Check className="w-5 h-5" />
                    <span className="font-medium">
                      Wybrany kontrahent: {formData.payerName}
                    </span>
                  </div>
                  <p className="text-sm text-green-700 mt-1">
                    NIP: {formData.payerNip}
                  </p>
                </div>
              )}
            </section>

            <Separator className="bg-slate-200" />

            {/* Dane obiektu */}
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-slate-700">
                  <MapPin className="w-4 h-4" />
                  <h3 className="font-semibold uppercase tracking-wide text-sm">
                    Dane obiektu
                  </h3>
                </div>
                {!isEditing && (
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="createObject"
                      checked={createObject}
                      onCheckedChange={(checked) => {
                        setCreateObject(checked as boolean);
                        setSelectedObject(null);
                        setFormData((prev) => ({
                          ...prev,
                          createObject: checked as boolean,
                          objectId: checked ? undefined : prev.objectId,
                        }));
                      }}
                    />
                    <Label htmlFor="createObject" className="text-sm font-medium cursor-pointer">
                      Utwórz nowy obiekt
                    </Label>
                  </div>
                )}
              </div>

              {/* Existing Objects List */}
              {!createObject && !isEditing && selectedContractor && (
                <div className="space-y-2">
                  <Label className="text-slate-700">Wybierz obiekt kontrahenta:</Label>
                  {contractorObjects.length === 0 ? (
                    <p className="text-sm text-slate-500">
                      Ten kontrahent nie ma jeszcze obiektów. Zaznacz "Utwórz nowy obiekt".
                    </p>
                  ) : (
                    <div className="grid gap-2">
                      {contractorObjects.map((obj) => (
                        <button
                          key={obj.id}
                          type="button"
                          onClick={() => handleSelectObject(obj)}
                          className={`p-3 text-left border rounded-lg transition-colors ${
                            selectedObject?.id === obj.id
                              ? "border-indigo-500 bg-indigo-50"
                              : "border-slate-200 hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-medium">{obj.name}</span>
                            {selectedObject?.id === obj.id && (
                              <Check className="w-4 h-4 text-indigo-600" />
                            )}
                          </div>
                          <p className="text-sm text-slate-500">
                            {obj.city} {obj.address}
                          </p>
                          <Badge variant="secondary" className="mt-1 text-xs">
                            {statusLabels[obj.status] || obj.status}
                          </Badge>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Usługi obiektu JUŻ ISTNIEJĄCEGO + zakres zlecenia jako STAN DOCELOWY
                  (T1-W1). Zapis zlecenia kartoteki nie zmienia — zmiana trafia do
                  niej dopiero przez „Wprowadź do kartoteki” na karcie zlecenia. */}
              {amountsStale && (
                <div
                  className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
                  data-testid="order-object-changed"
                  role="alert"
                >
                  <p className="font-medium">Zmieniono obiekt — sprawdź zakres i kwoty.</p>
                  <p className="text-xs">
                    Te wartości wpisano dla {amountsGuard.amountsCtx === "new" ? "nowego obiektu" : "poprzedniego obiektu"}:{" "}
                    <strong>{amountValues.join(", ")}</strong>. Zakres i podgląd „było → będzie” poniżej są już dla
                    wybranego obiektu.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={clearAmounts}
                      className="rounded border border-amber-400 bg-white px-2 py-0.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                      data-testid="order-object-changed-clear"
                    >
                      Wyczyść kwoty i kamery
                    </button>
                    <button
                      type="button"
                      onClick={() => resetAmountsCtx(amountsCtxKey)}
                      className="rounded border border-amber-400 bg-white px-2 py-0.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                      data-testid="order-object-changed-keep"
                    >
                      Zostaw — sprawdziłem, dotyczą tego obiektu
                    </button>
                  </div>
                </div>
              )}

              {linkedObjectId != null && (
                <OrderTargetScopePanel
                  scope={scope}
                  objectId={linkedObjectId}
                  createdObjectOrder={createdObjectOrder}
                  amountTyped={!!formData.monthlyAmount}
                />
              )}

              {/* New Object Form */}
              {(createObject || isEditing) && (
                <div className="p-4 bg-white border border-slate-200 rounded-lg space-y-4">
                  {createObject && !isEditing && (
                    <h4 className="font-medium text-slate-700 flex items-center gap-2">
                      <Home className="w-4 h-4 text-indigo-500" />
                      Nowy obiekt
                    </h4>
                  )}
                  
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="objectName">
                        Nazwa obiektu <span className="text-red-500">*</span>
                      </Label>
                      <Input
                        id="objectName"
                        name="objectName"
                        value={formData.objectName}
                        onChange={handleChange}
                        placeholder="Np. Siedziba firmy"
                        required
                        className="bg-white"
                      />
                    </div>
                    {/* Link do pinezki — przy zakładaniu obiektu ląduje w
                        `objects.maps_url`, więc rozpoznajemy go tak samo, jak
                        kartoteka: wklejone „szer, dł” zamieniamy na kanoniczny
                        link, a domenę spoza Google sygnalizujemy przed zapisem. */}
                    <div className="space-y-2">
                      <Label htmlFor="objectLocationUrl">Lokalizacja Google (URL)</Label>
                      <div className="flex items-center gap-2">
                        <div className="relative min-w-0 flex-1">
                          <Link2
                            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                            aria-hidden
                          />
                          <Input
                            id="objectLocationUrl"
                            name="objectLocationUrl"
                            data-testid="order-location-url"
                            value={formData.objectLocationUrl}
                            onChange={handleChange}
                            onPaste={(e) => {
                              const text = e.clipboardData.getData("text");
                              if (!isDirectInput(text)) return;
                              e.preventDefault();
                              handleLocationInput(text);
                            }}
                            // Druga furtka: wpisane ręcznie albo wklejone przez
                            // menu kontekstowe (wtedy `onPaste` nie leci przez React).
                            onBlur={(e) => {
                              const v = e.target.value;
                              if (isDirectInput(v)) handleLocationInput(v);
                            }}
                            placeholder="https://maps.app.goo.gl/… albo „szer, dł”"
                            className="bg-white pl-7"
                          />
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="order-location-resolve"
                          disabled={locationBusy || locationUrl === ""}
                          onClick={() => void checkLocationLink(locationUrl)}
                          title="Odczytaj współrzędne z linku — krótkie linki rozwija serwer."
                        >
                          {locationBusy ? (
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                          ) : (
                            <MapPin className="h-4 w-4" aria-hidden />
                          )}
                          <span className="ml-1">Sprawdź link</span>
                        </Button>
                      </div>
                      {locationSuspicious && (
                        <p className="text-xs text-amber-600">
                          To nie wygląda na link Google Maps — kartoteka obiektu
                          przyjmie tylko google.com, google.pl, maps.app.goo.gl
                          albo g.co.
                        </p>
                      )}
                      {locationNote && (
                        <p
                          className="text-xs text-slate-500"
                          data-testid="order-location-note"
                        >
                          {locationNote}
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="objectKind">Rodzaj obiektu</Label>
                      <Select
                        value={formData.objectKind || ""}
                        onValueChange={(value) =>
                          setFormData((prev) => ({ ...prev, objectKind: value }))
                        }
                      >
                        <SelectTrigger className="bg-white">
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
                  </div>
                  
                  {showServicesEditor && (
                    <div className="grid grid-cols-1 gap-4">
                      {/* Usługi zakładanego obiektu jako OKRESY — ten sam edytor,
                          co w kartotece, tylko kompaktowy. Zlecenie opisuje
                          montaż, kartoteka to, co na obiekcie działa, więc
                          handlowiec może tu dołożyć SSWiN albo ochronę fizyczną,
                          o które zlecenie w ogóle nie pyta. */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <Label className="flex items-center gap-1.5">
                            <ShieldCheck className="h-4 w-4 text-indigo-500" />
                            Usługi na obiekcie
                          </Label>
                          <span className="text-xs text-slate-500">
                            Start podpowiadamy z „Początku usługi” ({defaultServiceStart})
                          </span>
                        </div>
                        <ObjectServicesEditor
                          compact
                          value={objectServices}
                          onChange={setObjectServices}
                          defaultStartDate={defaultServiceStart}
                          onValidityChange={setServicesValid}
                        />
                      </div>
                      <div className="space-y-2 sm:max-w-xs">
                        <Label>
                          Typ instalacji <span className="text-red-500">*</span>
                        </Label>
                        <Select
                          value={formData.objectInstallationType}
                          onValueChange={(value) =>
                            setFormData((prev) => ({ ...prev, objectInstallationType: value as OrderInput["objectInstallationType"] }))
                          }
                        >
                          <SelectTrigger className="bg-white">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {Object.entries(installationTypeLabels).map(([value, label]) => (
                              <SelectItem key={value} value={value}>
                                {label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  )}
                  
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="objectAddress">Adres</Label>
                      <Input
                        id="objectAddress"
                        name="objectAddress"
                        value={formData.objectAddress}
                        onChange={handleChange}
                        placeholder="Ulica i numer"
                        className="bg-white"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="objectCity">Miasto</Label>
                      <Input
                        id="objectCity"
                        name="objectCity"
                        value={formData.objectCity}
                        onChange={handleChange}
                        placeholder="Miasto"
                        className="bg-white"
                      />
                    </div>
                  </div>
                </div>
              )}
            </section>

            <Separator className="bg-slate-200" />

            {/* Osoba kontaktowa na miejscu */}
            <section className="space-y-4">
              <div className="flex items-center gap-2 text-slate-700">
                <User className="w-4 h-4" />
                <h3 className="font-semibold uppercase tracking-wide text-sm">
                  Osoba kontaktowa na miejscu
                </h3>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="contactPerson" className="text-slate-700">
                    Imię i nazwisko <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="contactPerson"
                    name="contactPerson"
                    value={formData.contactPerson}
                    onChange={handleChange}
                    required
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contactPhone" className="text-slate-700">
                    Telefon <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <Input
                      id="contactPhone"
                      name="contactPhone"
                      type="tel"
                      value={formData.contactPhone}
                      onChange={handleChange}
                      required
                      className="pl-10 bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contactEmail" className="text-slate-700">
                    Email
                  </Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <Input
                      id="contactEmail"
                      name="contactEmail"
                      type="email"
                      value={formData.contactEmail}
                      onChange={handleChange}
                      className="pl-10 bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                    />
                  </div>
                </div>
              </div>
            </section>

            <Separator className="bg-slate-200" />

            {/* Szczegóły techniczne */}
            <section className="space-y-4">
              <div className="flex items-center gap-2 text-slate-700">
                <Camera className="w-4 h-4" />
                <h3 className="font-semibold uppercase tracking-wide text-sm">
                  Szczegóły techniczne
                </h3>
              </div>
              <div className="flex items-center space-x-2 p-3 bg-white border border-slate-200 rounded-lg">
                <Checkbox
                  id="isCameraInstallation"
                  checked={formData.isCameraInstallation}
                  onCheckedChange={(checked) => setServiceFlag("kamery", checked === true)}
                />
                <Label
                  htmlFor="isCameraInstallation"
                  className="text-sm font-medium cursor-pointer"
                >
                  Czy montaż kamer?
                </Label>
              </div>
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Zakres usługi
                </h4>
                <div className="grid grid-cols-3 gap-4">
                  <div className="flex items-center space-x-2 p-3 bg-white border border-slate-200 rounded-lg">
                    <Checkbox
                      id="internetIncluded"
                      checked={formData.internetIncluded}
                      onCheckedChange={(checked) =>
                        setFormData((prev) => ({
                          ...prev,
                          internetIncluded: checked as boolean,
                        }))
                      }
                    />
                    <Label
                      htmlFor="internetIncluded"
                      className="text-sm font-medium cursor-pointer"
                    >
                      Internet
                    </Label>
                  </div>
                  <div className="flex items-center space-x-2 p-3 bg-white border border-slate-200 rounded-lg">
                    <Checkbox
                      id="interventionGroup"
                      checked={formData.interventionGroup}
                      onCheckedChange={(checked) => setServiceFlag("gi", checked === true)}
                    />
                    <Label
                      htmlFor="interventionGroup"
                      className="text-sm font-medium cursor-pointer"
                    >
                      Grupa interwencyjna
                    </Label>
                  </div>
                  <div className="flex items-center space-x-2 p-3 bg-white border border-slate-200 rounded-lg">
                    <Checkbox
                      id="videoReception"
                      checked={formData.videoReception}
                      onCheckedChange={(checked) => setServiceFlag("wideorecepcja", checked === true)}
                    />
                    <Label
                      htmlFor="videoReception"
                      className="text-sm font-medium cursor-pointer"
                    >
                      Wideo recepcja
                    </Label>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="cameraCount" className="text-slate-700">
                    <Camera className="w-3 h-3 inline mr-1" />
                    Ilość kamer
                  </Label>
                  <Input
                    {...numFieldProps("cameraCount")}
                    placeholder={
                      linkedObjectId != null && linkedState.cameraCount != null
                        ? `w kartotece: ${linkedState.cameraCount}`
                        : undefined
                    }
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                  {numErrorEl("cameraCount")}
                  {linkedObjectId != null && !createdObjectOrder && (
                    <p className="text-xs text-slate-500" data-testid="order-camera-hint">
                      {keepHint("cameraCount") ?? "Łączna liczba kamer po zleceniu (puste = bez zmiany)."}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="megaphoneCount" className="text-slate-700">
                    <Megaphone className="w-3 h-3 inline mr-1" />
                    Ilość megafonów
                  </Label>
                  <Input
                    {...numFieldProps("megaphoneCount")}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                  {numErrorEl("megaphoneCount")}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="vtoolsOfferNumber" className="text-slate-700">
                    <FileText className="w-3 h-3 inline mr-1" />
                    Nr oferty Vtools
                  </Label>
                  <Input
                    id="vtoolsOfferNumber"
                    name="vtoolsOfferNumber"
                    value={formData.vtoolsOfferNumber}
                    onChange={handleChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
              </div>
            </section>

            <Separator className="bg-slate-200" />

            {/* Dane finansowe */}
            <section className="space-y-4">
              <div className="flex items-center gap-2 text-slate-700">
                <Wallet className="w-4 h-4" />
                <h3 className="font-semibold uppercase tracking-wide text-sm">
                  Dane finansowe
                </h3>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="monthlyAmount" className="text-slate-700">
                    Ustalona kwota abonamentu (zł netto)
                  </Label>
                  <Input
                    {...numFieldProps("monthlyAmount")}
                    placeholder={keepPlaceholder("monthlyAmount")}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                  {numErrorEl("monthlyAmount")}
                  {keepHint("monthlyAmount") && (
                    <p className="text-xs text-slate-500" data-testid="order-term-keep-monthlyAmount">{keepHint("monthlyAmount")}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contractLengthMonths" className="text-slate-700">
                    Długość kontraktu (mies.)
                  </Label>
                  <Input
                    {...numFieldProps("contractLengthMonths")}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                  {numErrorEl("contractLengthMonths")}
                  {keepHint("contractLengthMonths") && (
                    <p className="text-xs text-slate-500" data-testid="order-term-keep-contractLengthMonths">{keepHint("contractLengthMonths")}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="rentalAmount" className="text-slate-700">
                    Kwota dzierżawy (zł netto)
                  </Label>
                  <Input
                    {...numFieldProps("rentalAmount")}
                    placeholder={keepPlaceholder("rentalAmount")}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                  {numErrorEl("rentalAmount")}
                  {keepHint("rentalAmount") && (
                    <p className="text-xs text-slate-500" data-testid="order-term-keep-rentalAmount">{keepHint("rentalAmount")}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="rentalLengthMonths" className="text-slate-700">
                    Długość dzierżawy (mies.)
                  </Label>
                  <Input
                    {...numFieldProps("rentalLengthMonths")}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                  {numErrorEl("rentalLengthMonths")}
                </div>
                {showGiLine && (
                  <div className="space-y-2">
                    <Label htmlFor="monthlyGi" className="text-slate-700">
                      W tym grupa interwencyjna (zł netto)
                    </Label>
                    <Input
                      {...numFieldProps("monthlyGi")}
                      data-testid="order-monthly-gi"
                      placeholder={lineKeep("monthlyGi") != null ? `obowiązuje ${lineKeep("monthlyGi")}` : undefined}
                      className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                    />
                    {numErrorEl("monthlyGi")}
                    {lineKeep("monthlyGi") != null ? (
                      <p className="text-xs text-slate-500" data-testid="order-term-keep-monthlyGi">
                        Puste = linia GI bez zmian — obowiązuje {formatCurrency(lineKeep("monthlyGi")!)}; reszta abonamentu idzie do ZDW.
                      </p>
                    ) : (
                      <p className="text-xs text-slate-500">
                        Kwota linii GI {linkedObjectId != null ? "po zmianie" : ""} — liczona osobno; puste = przyrost abonamentu trafi do jednej linii.
                      </p>
                    )}
                  </div>
                )}
                {showOfiLine && (
                  <div className="space-y-2">
                    <Label htmlFor="monthlyOfi" className="text-slate-700">
                      W tym ochrona fizyczna (zł netto)
                    </Label>
                    <Input
                      {...numFieldProps("monthlyOfi")}
                      data-testid="order-monthly-ofi"
                      placeholder={lineKeep("monthlyOfi") != null ? `obowiązuje ${lineKeep("monthlyOfi")}` : undefined}
                      className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                    />
                    {numErrorEl("monthlyOfi")}
                    {lineKeep("monthlyOfi") != null && (
                      <p className="text-xs text-slate-500" data-testid="order-term-keep-monthlyOfi">
                        Puste = linia OFI bez zmian — obowiązuje {formatCurrency(lineKeep("monthlyOfi")!)}; reszta abonamentu idzie do ZDW.
                      </p>
                    )}
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="setupAmount" className="text-slate-700">
                    Wdrożenie / montaż jednorazowo (zł netto)
                  </Label>
                  <Input
                    {...numFieldProps("setupAmount")}
                    data-testid="order-setup-amount"
                    placeholder="np. 4 500"
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                  {numErrorEl("setupAmount")}
                  <p className="text-xs text-slate-500">
                    {order?.setupNote && order.setupAmount != null && order.setupAmount === formData.setupAmount
                      ? `Z oferty: ${order.setupNote}. `
                      : ""}
                    Kwota jednorazowa — nie wchodzi do abonamentu.
                  </p>
                </div>
                <div
                  className={`col-span-2 space-y-1 rounded-lg border p-3 ${subError ? "border-red-500 bg-red-50" : formData.noSubscription ? "border-indigo-300 bg-indigo-50" : "border-slate-200 bg-white"}`}
                  data-testid="order-no-subscription-box"
                >
                  <div className="flex items-start gap-2">
                    <Checkbox
                      id="noSubscription"
                      data-testid="order-no-subscription"
                      checked={!!formData.noSubscription}
                      onCheckedChange={(checked) => {
                        const on = checked === true;
                        setSubError(null);
                        // Zaznaczenie czyści kwotę abonamentu — „bez abonamentu + 500” nie da się wysłać.
                        setFormData((prev) => ({ ...prev, noSubscription: on, ...(on ? { monthlyAmount: undefined, monthlyGi: undefined, monthlyOfi: undefined } : {}) }));
                        if (on) setNumText((prev) => ({ ...prev, monthlyAmount: undefined, monthlyGi: undefined, monthlyOfi: undefined }));
                      }}
                    />
                    <Label htmlFor="noSubscription" className="cursor-pointer text-sm text-slate-800">
                      <span className="font-medium">Sam montaż / jednorazowo — bez abonamentu</span>
                      <span className="block text-xs font-normal text-slate-500">
                        {createObject && !order
                          ? "Nowy obiekt nie dostanie usług abonamentowych (np. „Kamery”)."
                          : "Zlecenie oznaczone jako jednorazowe — bez kwoty abonamentu."}
                      </span>
                    </Label>
                  </div>
                  {subError && (
                    <p className="text-xs text-red-600" role="alert" data-testid="order-no-subscription-error">
                      {subError}
                    </p>
                  )}
                </div>
                {termsPreview.length > 0 && (
                  <div className="col-span-3 rounded-md bg-slate-50 px-2.5 py-2 text-xs" data-testid="order-terms-preview">
                    <p className="font-medium text-slate-600">Po zapisie (kwoty i warunki):</p>
                    <ul className="space-y-0.5">
                      {termsPreview.map((l) => (
                        <li key={l.text} className={l.warn ? "text-amber-700" : "text-indigo-700"} data-testid="order-terms-preview-line">
                          {l.warn ? "⚠ " : "• "}
                          {l.text}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="payerInvoiceEmail" className="text-slate-700">
                    Mail do faktur płatnika
                  </Label>
                  <Input
                    id="payerInvoiceEmail"
                    name="payerInvoiceEmail"
                    type="email"
                    value={formData.payerInvoiceEmail || ""}
                    onChange={handleChange}
                    placeholder="faktury@firma.pl"
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="invoiceIssuer" className="text-slate-700">
                    Faktury wystawia
                  </Label>
                  <Input
                    id="invoiceIssuer"
                    name="invoiceIssuer"
                    value={formData.invoiceIssuer}
                    onChange={handleChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
              </div>
            </section>

            <Separator className="bg-slate-200" />

            {/* Status i daty */}
            <section className="space-y-4">
              <div className="flex items-center gap-2 text-slate-700">
                <Calendar className="w-4 h-4" />
                <h3 className="font-semibold uppercase tracking-wide text-sm">
                  Status i daty
                </h3>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="status" className="text-slate-700">
                    Status zlecenia
                  </Label>
                  <Select
                    value={formData.status}
                    onValueChange={(value) =>
                      setFormData((prev) => ({ ...prev, status: value as OrderInput["status"] }))
                    }
                  >
                    <SelectTrigger className="bg-white border-slate-300">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {orderStatuses.map((s) => (
                        <SelectItem key={s.value} value={s.value}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="serviceStartDate" className="text-slate-700">
                    Początek usługi
                  </Label>
                  <Input
                    id="serviceStartDate"
                    name="serviceStartDate"
                    type="date"
                    value={formData.serviceStartDate}
                    onChange={handleChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="installationStartDate" className="text-slate-700">
                    Przewidywany termin rozpoczęcia montażu
                  </Label>
                  <Input
                    id="installationStartDate"
                    name="installationStartDate"
                    type="date"
                    value={formData.installationStartDate}
                    onChange={handleChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
              </div>
            </section>

            <Separator className="bg-slate-200" />

            {/* Uwagi */}
            <section className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="notes" className="text-slate-700">
                  Uwagi
                </Label>
                <Textarea
                  id="notes"
                  name="notes"
                  value={formData.notes}
                  onChange={handleChange}
                  rows={4}
                  className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                />
              </div>
            </section>
          </form>
        </ScrollArea>

        <DialogFooter className="px-6 py-4 bg-white border-t border-slate-200">
          <Button type="button" variant="outline" onClick={onClose}>
            Anuluj
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={loading || scopeLoading}
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
            data-testid="order-form-submit"
          >
            {loading ? "Zapisywanie..." : scopeLoading ? "Wczytuję usługi obiektu…" : order ? "Zapisz zmiany" : "Utwórz zlecenie"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
