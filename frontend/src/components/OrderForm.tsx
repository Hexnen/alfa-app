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
  ExternalLink,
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
  ObjectService,
  ObjectServiceInput,
} from "@/lib/api";
import { getOrderObjectServices, getOrderPayerObjects, type OrderPayerObject } from "@/lib/api";
import { applyDefaultServiceStart, OBJECT_KINDS } from "@/lib/orderIntakeSteps";
import { normalizeNIP, validateNIP } from "@/lib/nip";
import {
  activeServiceFlagsOf,
  installationTypeLabels,
  isServicePeriodEnded,
  servicePeriodLabel,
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

  /**
   * Okresy obiektu JUŻ ISTNIEJĄCEGO, tylko do odczytu. Zlecenie podpięte do
   * obiektu z kartoteki niczego w nim nie zmienia (decyzja: kartoteka jest
   * źródłem prawdy), ale handlowiec musi widzieć, co ten obiekt ma dziś.
   */
  const [linkedServices, setLinkedServices] = useState<ObjectService[] | null>(null);
  const [linkedLoading, setLinkedLoading] = useState(false);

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

  // Reset form when dialog opens/closes
  useEffect(() => {
    if (open) {
      const hasOrder = !!order;
      const hasContractor = hasOrder && order.payerContractorId != null;
      const hasObject = hasOrder && order.objectId != null;
      
      setContractorNIP(order?.payerNip || "");
      setSelectedContractor(order?.contractor || null);
      setCreateContractor(!hasContractor);
      setShowContractorForm(!hasContractor);
      setCreateObject(!hasObject);
      setSelectedObject(order?.object || null);
      setError(null);
      setServicesValid(true);
      setLocationNote(null);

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
        contractLengthMonths: order?.contractLengthMonths ?? undefined,
        rentalAmount: order?.rentalAmount ?? undefined,
        rentalLengthMonths: order?.rentalLengthMonths ?? undefined,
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
  }, [open, order]);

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

  const handleNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value === "" ? undefined : Number(value),
    }));
  };

  /**
   * Okresy podpiętego obiektu — tylko do odczytu. Wiersz z listy kontrahenta
   * usług nie niesie, więc dociągamy okresy wąską trasą `/orders/object-services`
   * (pełna kartoteka `/objects/:id` wymaga klucza Obiektów i niesie kwoty).
   */
  const linkedObjectId = createObject ? null : formData.objectId ?? null;
  useEffect(() => {
    if (!open || linkedObjectId == null) {
      setLinkedServices(null);
      return;
    }
    let cancelled = false;
    setLinkedLoading(true);
    getOrderObjectServices(linkedObjectId)
      .then((res) => {
        if (!cancelled) setLinkedServices(res.data ?? []);
      })
      .catch(() => {
        // Brak usług w podglądzie nie może blokować zapisu zlecenia.
        if (!cancelled) setLinkedServices([]);
      })
      .finally(() => {
        if (!cancelled) setLinkedLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, linkedObjectId]);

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

  /** Start podpowiadany nowym okresom: „Początek usługi” albo dziś. */
  const defaultServiceStart =
    (formData.serviceStartDate || "").trim() || todayIsoLocal();

  /** Stan usług „na dziś” policzony z okresów — to samo, co zrobi backend. */
  const serviceFlags = useMemo(
    () => activeServiceFlagsOf(objectServices.filter((s) => !!s.startDate)),
    [objectServices]
  );

  /** Czy pokazujemy edytor okresów (tylko przy zakładaniu nowego obiektu). */
  const showServicesEditor = createObject && !order;

  const handleSelectObject = (obj: OrderPayerObject) => {
    setSelectedObject(obj);
    setCreateObject(false);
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
    
    // Validation
    if (!formData.payerNip || !validateNIP(formData.payerNip)) {
      setError("Podaj prawidłowy NIP");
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

    setLoading(true);
    try {
      await onSubmit({
        ...formData,
        payerNip: normalizeNIP(formData.payerNip),
        createContractor,
        createObject,
        // Okresy usług zakładanego obiektu; flagi `objectHas*` jadą obok tylko
        // dla zgodności i są z nich WYLICZONE (`activeServiceFlagsOf`).
        objectServices,
        objectHasCameras: !!serviceFlags.hasCameras,
        objectCameraCount: serviceFlags.cameraCount,
        objectHasSswin: !!serviceFlags.hasSswin,
        objectHasVideoreception: !!serviceFlags.hasVideoreception,
        objectHasOfi: !!serviceFlags.hasOfi,
        objectHasVideoverification: !!serviceFlags.hasVideoverification,
        objectHasKd: !!serviceFlags.hasKd,
        objectHasGi: !!serviceFlags.hasGi,
      });
      onClose();
    } catch (err: any) {
      console.error("Error submitting form:", err);
      setError(err.message || "Wystąpił błąd podczas zapisywania");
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

              {/* NIP Field */}
              <NIPField
                value={contractorNIP}
                onChange={handleNIPChange}
                onUseExisting={handleUseExistingContractor}
                onCompanyFound={handleCompanyFound}
                disabled={isEditing}
              />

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

              {/* Usługi obiektu JUŻ ISTNIEJĄCEGO — tylko do odczytu. Zlecenie
                  podpięte do kartoteki niczego w niej nie zmienia (kartoteka
                  jest źródłem prawdy), więc pokazujemy stan, zamiast pozwalać
                  edytować go w dwóch miejscach naraz. */}
              {linkedObjectId != null && (
                <div
                  className="rounded-lg border border-slate-200 bg-white p-3 space-y-2"
                  data-testid="order-object-services"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-slate-700">
                      <ShieldCheck className="h-4 w-4 text-indigo-500" />
                      Usługi tego obiektu
                    </span>
                    <a
                      href={`/objects/${linkedObjectId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline"
                      data-testid="order-object-link"
                    >
                      Kartoteka obiektu
                      <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  </div>
                  {linkedLoading ? (
                    <p className="text-sm text-slate-500">Wczytywanie usług…</p>
                  ) : linkedServices && linkedServices.length > 0 ? (
                    <ul className="space-y-1 text-sm">
                      {linkedServices.map((s) => (
                        <li
                          key={s.id}
                          className={
                            isServicePeriodEnded(s)
                              ? "text-slate-400 line-through"
                              : "text-slate-700"
                          }
                        >
                          {servicePeriodLabel(s)}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-slate-500">
                      Ten obiekt nie ma jeszcze zapisanych okresów usług.
                    </p>
                  )}
                  <p className="text-xs text-slate-500">
                    Usługi zmienisz w kartotece obiektu — zlecenie ich nie nadpisuje.
                  </p>
                </div>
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
                  onCheckedChange={(checked) =>
                    setFormData((prev) => ({
                      ...prev,
                      isCameraInstallation: checked as boolean,
                    }))
                  }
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
                      onCheckedChange={(checked) =>
                        setFormData((prev) => ({
                          ...prev,
                          interventionGroup: checked as boolean,
                        }))
                      }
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
                      onCheckedChange={(checked) =>
                        setFormData((prev) => ({
                          ...prev,
                          videoReception: checked as boolean,
                        }))
                      }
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
                    id="cameraCount"
                    name="cameraCount"
                    type="number"
                    min="0"
                    value={formData.cameraCount || ""}
                    onChange={handleNumberChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="megaphoneCount" className="text-slate-700">
                    <Megaphone className="w-3 h-3 inline mr-1" />
                    Ilość megafonów
                  </Label>
                  <Input
                    id="megaphoneCount"
                    name="megaphoneCount"
                    type="number"
                    min="0"
                    value={formData.megaphoneCount || ""}
                    onChange={handleNumberChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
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
                    id="monthlyAmount"
                    name="monthlyAmount"
                    type="number"
                    step="0.01"
                    min="0"
                    value={formData.monthlyAmount || ""}
                    onChange={handleNumberChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="contractLengthMonths" className="text-slate-700">
                    Długość kontraktu (mies.)
                  </Label>
                  <Input
                    id="contractLengthMonths"
                    name="contractLengthMonths"
                    type="number"
                    min="0"
                    value={formData.contractLengthMonths ?? ""}
                    onChange={handleNumberChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="rentalAmount" className="text-slate-700">
                    Kwota dzierżawy (zł netto)
                  </Label>
                  <Input
                    id="rentalAmount"
                    name="rentalAmount"
                    type="number"
                    step="0.01"
                    min="0"
                    value={formData.rentalAmount || ""}
                    onChange={handleNumberChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="rentalLengthMonths" className="text-slate-700">
                    Długość dzierżawy (mies.)
                  </Label>
                  <Input
                    id="rentalLengthMonths"
                    name="rentalLengthMonths"
                    type="number"
                    min="0"
                    value={formData.rentalLengthMonths ?? ""}
                    onChange={handleNumberChange}
                    className="bg-white border-slate-300 focus:border-indigo-500 focus:ring-indigo-500"
                  />
                </div>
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
            disabled={loading}
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            {loading ? "Zapisywanie..." : order ? "Zapisz zmiany" : "Utwórz zlecenie"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
