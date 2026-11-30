/**
 * Formularz szansy sprzedaży — jeden dialog dla „nowej” i „edycji”
 * (kontrakt: docs/HANDLOWY-NOWA-SZANSA.md, 2026-11-02).
 *
 * Na wierzchu tylko to, co handlowiec wpisuje zawsze: KLIENT PO NIP-IE → etap,
 * usługi, abonament → rodzaj obiektu i pinezka (wymagane od wizji wzwyż). Reszta
 * (tytuł, źródło, adres, wdrożenie, termin, opiekun, notatka) siedzi w zwiniętej
 * sekcji „Więcej szczegółów”.
 *
 * Klient:
 *  - NIP → wykaz VAT MF (`NIPField`, ten sam mechanizm co kontrahenci/zlecenia)
 *    podpowiada nazwę, a `GET /leads/nip-check/:nip` mówi, czy klient jest już
 *    w kartotece (wtedy szansa idzie do niego, zamiast dublować prospekta) i czy
 *    ktoś nie prowadzi już z nim otwartej szansy (duplikaty, P2-1). Ten endpoint
 *    działa PONAD widocznością „tylko swoje” i oddaje minimum (id, nazwa, miasto,
 *    opiekun klienta).
 *  - Klient TYLKO po NIP-ie (decyzja 2026-11-26) — „Osoba prywatna” zniknęła.
 *
 * Obiekt (Faza 1): klient z kartoteki → wybór „Nowy obiekt / Istniejący obiekt”
 * (lista z `GET /leads/object-options`, z ostrzeżeniem o otwartej szansie na
 * ten sam obiekt). Szansa na istniejący obiekt przy wygranej nie zakłada nowego.
 *
 * Opiekun nowej szansy = handlowiec zalogowanego konta; wskazać innego może tylko
 * kierownik/admin (`handlowy/wszystkie`). Backend wymusza to samo.
 *
 * „Szansa (%)” zniknęło — ważony MRR liczy się z wagi etapu (`LEAD_STAGE_WEIGHT`).
 *
 * Faza 2 (docs/PIPELINE-FAZA-2-KONTRAKT.md): usługi z rejestru (`@/lib/serviceRegistry`),
 * rodzaj szansy wynika z wyboru obiektu (nowy → „nowy obiekt”, istniejący →
 * „rozbudowa”/„odnowienie”), liczba kamer tylko przy kamerach, siedziba prospekta
 * z wykazu VAT (`nip-check?registry=1`), a ustalenia pod zlecenie (typ instalacji,
 * start, umowa, kontakt na obiekcie, e-mail do faktur) w zwiniętej sekcji „Do zlecenia”.
 * Żadne z tych pól nie jest tu wymagane — braki pokaże panel „Co dalej” (bramki R2).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Building2, Camera, ClipboardList, Handshake, Loader2, Lock, MapPin, Pencil, Plus, SlidersHorizontal, UserRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Section } from "@/components/ui/section";
import { LocationPicker } from "@/components/LocationPicker";
import { NIPField } from "@/components/NIPField";
import { useSalesScope } from "@/components/sales/SalesScopeToggle";
import {
  getSalespeopleCatalog,
  leadsApi,
  salespersonName,
  type CompanyData,
  type Contact,
  type Lead,
  type LeadInput,
  type LeadLostReason,
  type LeadNipCheck,
  type LeadObjectOption,
  type LeadService,
  type LeadSource,
  type LeadStage,
  type SalespersonCatalogEntry,
  type ReadinessItem,
} from "@/lib/api";
import { leadFieldErrorOf, stageGateOf } from "@/lib/leadReadiness";
import { parseCoords } from "@/lib/maps-url";
import { normalizeNIP, validateNIP } from "@/lib/nip";
import { OBJECT_KINDS } from "@/lib/orderIntakeSteps";
import {
  LEAD_LOCATION_REQUIRED_STAGES,
  LEAD_SERVICES,
  LEAD_SERVICE_META,
  LEAD_SOURCE_LABELS,
  LEAD_STAGES,
  LEAD_STAGE_META,
  LOST_REASONS,
  LOST_REASON_LABELS,
} from "@/lib/sales-labels";
import { pillClass } from "@/lib/calendar-labels";
import { DecimalField } from "@/components/DecimalField";
import { AMOUNT_RULES, labeledFieldError, numberFieldError, numberToField, parseDecimalFieldValue } from "@/lib/numberField";
import { cn, joinAddress } from "@/lib/utils";
import {
  LEAD_KIND_LABELS,
  SERVICE_BY_KEY,
  serviceLabel,
  type InstallationType,
  type LeadKind,
} from "@/lib/serviceRegistry";

export type LeadDialogMode = "create" | "edit";

const SOURCES: LeadSource[] = ["polecenie", "www", "formularz", "telefon", "targi", "inne"];

/*
 * Kwoty szacunkowe szansy (abonament, wdrożenie) — wspólny parser pól liczbowych (`lib/numberField`): przecinek
 * i spacje jak w Excelu, „1.500” to błąd pola (R6, wartości przechodzą do zlecenia), śmieci — błąd, nie cicha 1.
 */
const LEAD_MONTHLY_RULES = AMOUNT_RULES;
/** Wdrożenie to kwota jednorazowa — bez sufitu „miesięcznego” 1 mln (backend też go nie ma). */
const LEAD_SETUP_RULES = { ...AMOUNT_RULES, max: undefined };

const Req = () => <span className="text-red-500">*</span>;

const intOrNull = (v: string): number | null => {
  const t = v.trim();
  if (!t) return null;
  // Wspólny parser (przecinek, spacje) — „0x10”, „1e3” to już nie liczba; ułamek → NaN jak dotąd.
  const n = parseDecimalFieldValue(t, { empty: "null" });
  return n != null && Number.isInteger(n) ? n : NaN;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Dane z góry dla „Nowa szansa” z karty obiektu/kontrahenta. */
export interface LeadDialogPrefill {
  contractor?: { id: number; name: string; nip?: string | null; city?: string | null };
  objectId?: number | null;
  title?: string;
}

/** Limit tekstu tytułu i nazwy klienta w `POST/PUT /leads` (`optText(..., 200)`). */
const LEAD_TEXT_MAX = 200;

export function LeadDialog({
  open,
  mode,
  lead,
  defaultStage,
  stageOverride,
  defaultSalespersonId,
  prefill,
  onClose,
  onSaved,
}: {
  open: boolean;
  mode: LeadDialogMode;
  /** Szansa do edycji; null = nowa. */
  lead: Lead | null;
  /** Etap kolumny, z której wołano „+” na kanbanie. */
  defaultStage?: LeadStage;
  /**
   * Edycja otwarta z próby zmiany etapu (kanban/stepper), której zabrakło rodzaju
   * obiektu albo pinezki — dialog startuje od docelowego etapu.
   */
  stageOverride?: LeadStage;
  /** Handlowiec zalogowanego konta — nowa szansa trafia do niego. */
  defaultSalespersonId?: number | null;
  /** Klient (i obiekt) wypełnione z góry — wejście z karty obiektu albo kontrahenta. */
  prefill?: LeadDialogPrefill;
  onClose: () => void;
  onSaved: (lead: Lead) => void;
}) {
  const { seesAll, salespersonId: mySalespersonId } = useSalesScope();
  const ownSid = mySalespersonId ?? defaultSalespersonId ?? null;

  const [title, setTitle] = useState(lead?.title ?? prefill?.title ?? "");
  const [stage, setStage] = useState<LeadStage>(() => {
    const initial = stageOverride ?? lead?.stage ?? defaultStage ?? "nowy";
    // „Wygrany” tylko przez arkusz wygranej — dialog nigdy na nim nie startuje dla szansy otwartej.
    return initial === "wygrany" && lead?.stage !== "wygrany" ? "nowy" : initial;
  });
  const [source, setSource] = useState<LeadSource | "none">(lead?.source ?? "none");
  /*
   * Etapy w selekcie: „Wygrany” ustawia wyłącznie przycisk „Wygrana” (arkusz wygranej
   * zakłada/podpina obiekt), więc w edycji go nie ma — chyba że szansa już na nim
   * jest (zapis bez zmiany etapu). „Przegrany” wymaga powodu, jak w PATCH /stage.
   */
  const stageOptions = LEAD_STAGES.filter((s) => s !== "wygrany" || lead?.stage === "wygrany");
  const [lostReason, setLostReason] = useState<LeadLostReason | "">("");
  const [lostNote, setLostNote] = useState("");
  const needsLostReason = stage === "przegrany" && lead?.stage !== "przegrany";

  // --- klient -----------------------------------------------------------------
  /** Kontrahent z kartoteki, pod który idzie szansa (z edycji albo z NIP-u). */
  const [contractor, setContractor] = useState<{ id: number; name: string; city: string | null } | null>(
    lead?.contractorId
      ? { id: lead.contractorId, name: lead.contractorName ?? lead.clientLabel, city: null }
      : prefill?.contractor
        ? { id: prefill.contractor.id, name: prefill.contractor.name, city: prefill.contractor.city ?? null }
        : null
  );
  const [nip, setNip] = useState(lead?.prospectNip ?? prefill?.contractor?.nip ?? "");
  const [prospectName, setProspectName] = useState(lead?.prospectName ?? "");
  const [prospectPhone, setProspectPhone] = useState(lead?.prospectPhone ?? "");
  const [prospectEmail, setProspectEmail] = useState(lead?.prospectEmail ?? "");
  /** Nowa szansa: „z kim rozmawiasz” — od razu osoba kontaktowa (R2 [zm. 1], UX W4). */
  const [contactName, setContactName] = useState("");
  const [nipCheck, setNipCheck] = useState<LeadNipCheck | null>(null);
  const [nipChecking, setNipChecking] = useState(false);

  // --- obiekt z kartoteki (Faza 1) ---------------------------------------------
  const initialObjectId = lead?.objectId ?? prefill?.objectId ?? null;
  const [objectMode, setObjectMode] = useState<"new" | "existing">(initialObjectId ? "existing" : "new");
  const [objectId, setObjectId] = useState<number | null>(initialObjectId);
  const [objectOptions, setObjectOptions] = useState<LeadObjectOption[] | null>(null);
  const [objectOptionsError, setObjectOptionsError] = useState<string | null>(null);

  // --- obiekt i wartość ---------------------------------------------------------
  const [objectKind, setObjectKind] = useState(lead?.objectKind ?? "");
  const [address, setAddress] = useState(lead?.address ?? "");
  const [city, setCity] = useState(lead?.city ?? "");
  const [mapsUrl, setMapsUrl] = useState(lead?.mapsUrl ?? "");
  const [services, setServices] = useState<LeadService[]>(lead?.services ?? []);
  const [monthly, setMonthly] = useState(numberToField(lead?.estimatedMonthly));
  const [setup, setSetup] = useState(numberToField(lead?.estimatedSetup));
  const [closeDate, setCloseDate] = useState(lead?.expectedCloseDate ?? "");
  const [salespersonId, setSalespersonId] = useState<number | null>(
    mode === "edit" && lead ? lead.salespersonId : ownSid
  );
  const [notes, setNotes] = useState(lead?.notes ?? "");

  // --- Faza 2: rodzaj szansy i ustalenia pod zlecenie ----------------------------
  /** Rodzaj przy istniejącym obiekcie; przy nowym zawsze „nowy_obiekt”. */
  const [existingKind, setExistingKind] = useState<Exclude<LeadKind, "nowy_obiekt">>(
    lead?.kind === "odnowienie" ? "odnowienie" : "rozbudowa"
  );
  const [plannedObjectName, setPlannedObjectName] = useState(lead?.plannedObjectName ?? "");
  const [cameraCount, setCameraCount] = useState(lead?.cameraCount != null ? String(lead.cameraCount) : "");
  const [installationType, setInstallationType] = useState<InstallationType | "">(lead?.installationType ?? "");
  const [serviceStartDate, setServiceStartDate] = useState(lead?.serviceStartDate ?? "");
  const [contractMonths, setContractMonths] = useState(lead?.contractMonths != null ? String(lead.contractMonths) : "");
  const [invoiceEmail, setInvoiceEmail] = useState(lead?.invoiceEmail ?? "");
  const [siteContactId, setSiteContactId] = useState<number | null>(lead?.siteContactId ?? null);
  const [orderOpen, setOrderOpen] = useState(false);
  /** Kontakty szansy i jej klienta — są tylko w edycji z karty (`LeadDetail.contacts`). */
  const leadContacts: Contact[] | null =
    lead && "contacts" in lead && Array.isArray((lead as { contacts?: unknown }).contacts)
      ? ((lead as { contacts: Contact[] }).contacts ?? []).filter((c) => c.active !== false)
      : null;
  // Siedziba prospekta (wykaz VAT albo ręcznie) — backend i tak dociągnie ją sam, gdy pusta.
  const [prospectAddress, setProspectAddress] = useState(lead?.prospectAddress ?? "");
  const [prospectPostalCode, setProspectPostalCode] = useState(lead?.prospectPostalCode ?? "");
  const [prospectCity, setProspectCity] = useState(lead?.prospectCity ?? "");
  const [hqEdit, setHqEdit] = useState(false);

  const locationRequired = LEAD_LOCATION_REQUIRED_STAGES.includes(stage);
  const [mapOpen, setMapOpen] = useState(locationRequired && !lead?.mapsUrl);
  const [moreOpen, setMoreOpen] = useState(false);

  const [salespeople, setSalespeople] = useState<SalespersonCatalogEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * H7 (bughunt 2026-11): błąd KONKRETNEGO pola (za długa nazwa, zły NIP/telefon/e-mail)
   * — komunikat pod polem, przewinięcie do niego i fokus; nigdy klucz techniczny („title”).
   */
  const [fieldErr, setFieldErr] = useState<{ field: string; message: string } | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  /** Braki z odmowy bramki (400 STAGE_GATE) — lista pól zamiast jednego zdania. */
  const [gateItems, setGateItems] = useState<ReadinessItem[] | null>(null);

  // Wybór opiekuna: kierownik/admin zawsze, zwykły handlowiec tylko w edycji
  // (przekazanie szansy koledze) — nowa szansa zawsze idzie na niego.
  const canPickSalesperson = seesAll || mode === "edit";
  useEffect(() => {
    if (!open || !canPickSalesperson) return;
    getSalespeopleCatalog(true)
      .then((res) => setSalespeople(res.data ?? []))
      .catch(() => setSalespeople([]));
  }, [open, canPickSalesperson]);

  // Konto dolatuje z /auth/me po pierwszym renderze — nowa szansa dostaje opiekuna, gdy się pojawi.
  useEffect(() => {
    if (mode === "create" && salespersonId == null && ownSid != null) setSalespersonId(ownSid);
  }, [mode, ownSid, salespersonId]);

  // NIP → kartoteka + otwarte szanse (ponad widocznością, minimum danych).
  const normalizedNip = normalizeNIP(nip);
  const nipValid = validateNIP(normalizedNip);
  useEffect(() => {
    if (!open || !nipValid) {
      setNipCheck(null);
      setNipChecking(false);
      return;
    }
    let cancelled = false;
    setNipChecking(true);
    const t = setTimeout(() => {
      leadsApi
        .nipCheck(normalizedNip, lead?.id, { registry: true })
        .then((res) => {
          if (cancelled) return;
          const data = res.data ?? null;
          setNipCheck(data);
          // Klient jest w kartotece → szansa idzie do niego (bez dublowania prospekta).
          if (data?.contractor) {
            setContractor({ id: data.contractor.id, name: data.contractor.name, city: data.contractor.city });
          } else if (data?.registry) {
            // Prospekt: nazwa i siedziba z wykazu VAT — tylko w puste pola (nie nadpisujemy ręcznych).
            const reg = data.registry;
            setProspectName((n) => (n.trim() ? n : reg.name));
            setProspectAddress((a) => (a.trim() ? a : reg.address ?? ""));
            setProspectPostalCode((pc) => (pc.trim() ? pc : reg.postalCode ?? ""));
            setProspectCity((c) => (c.trim() ? c : reg.city ?? ""));
          }
        })
        .catch(() => !cancelled && setNipCheck(null))
        .finally(() => !cancelled && setNipChecking(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [open, nipValid, normalizedNip, lead?.id]);

  // Klient z kartoteki → jego obiekty do wyboru (cudzy klient tylko po zgodnym NIP-ie).
  const contractorId = contractor?.id ?? null;
  useEffect(() => {
    if (!open || contractorId == null) {
      setObjectOptions(null);
      setObjectOptionsError(null);
      return;
    }
    let cancelled = false;
    leadsApi
      .objectOptions({ contractorId, nip: nipValid ? normalizedNip : null, excludeLeadId: lead?.id ?? null })
      .then((res) => {
        if (cancelled) return;
        setObjectOptions(res.data ?? []);
        setObjectOptionsError(null);
      })
      .catch((e) => {
        if (cancelled) return;
        setObjectOptions(null);
        setObjectOptionsError(
          e instanceof Error && (e as { status?: number }).status !== 404
            ? e.message
            : "Nie udało się pobrać obiektów klienta."
        );
      });
    return () => {
      cancelled = true;
    };
  }, [open, contractorId, nipValid, normalizedNip, lead?.id]);

  const toggleService = (s: LeadService) =>
    setServices((list) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]));

  const coords = useMemo(() => (mapsUrl ? parseCoords(mapsUrl) : null), [mapsUrl]);
  const hasPin = !!mapsUrl.trim();

  const clientName = contractor ? contractor.name : prospectName.trim();

  const clearContractor = () => {
    setContractor(null);
    setNip("");
    setNipCheck(null);
    setObjectMode("new");
    setObjectId(null);
  };

  const selectedObject = objectOptions?.find((o) => o.id === objectId) ?? null;
  const existingObject = contractor != null && objectMode === "existing";
  /*
   * H18 (bughunt 2026-11): 1 szansa = 1 obiekt. Ostrzeżenie „klient ma już otwartą
   * szansę” tylko o tych, które mogą dotyczyć TEGO obiektu: przy obiekcie z kartoteki
   * mówi o nim plakietka na liście obiektów, a szanse podpięte pod inne obiekty
   * klienta to inny temat. Zostają szanse bez obiektu z kartoteki (przy „Nowy obiekt”).
   */
  const leadsOnObjects = new Set(
    (objectOptions ?? []).flatMap((o) => o.openLeads.map((l) => l.id)).filter((id): id is number => id != null)
  );
  const otherOpenLeads = existingObject
    ? []
    : (nipCheck?.openLeads ?? []).filter((d) => d.id == null || !leadsOnObjects.has(d.id));
  const pickObject = (o: LeadObjectOption) => {
    setObjectId(o.id);
    // Adres z kartoteki obiektu — handlowiec nie przepisuje tego, co już jest.
    if (!address.trim() && o.address) setAddress(o.address);
    if (!city.trim() && o.city) setCity(o.city);
    // Pinezka z kartoteki (gdy backend ją podaje) — bez ponownego klikania w mapę.
    if (!mapsUrl.trim() && o.mapsUrl) setMapsUrl(o.mapsUrl);
    if (!title.trim() && mode === "create") setTitle(o.name);
    if (mode === "create") {
      // Rozbudowa/odnowienie zaczyna od tego, co obiekt już ma (QA D7): usługi
      // z kartoteki, kamery „łącznie” = stan dzisiejszy, rodzaj obiektu.
      if (services.length === 0 && o.services.length) setServices(o.services as LeadService[]);
      if (!cameraCount.trim() && o.cameraCount != null) setCameraCount(String(o.cameraCount));
      if (!objectKind && o.objectKind) setObjectKind(o.objectKind);
    }
  };
  /*
   * Biuro (bez własnego rekordu handlowca) zakłada szansę na obiekcie z opiekunem —
   * domyślnie idzie na opiekuna obiektu/klienta, nie „bez handlowca” (QA W4).
   * Lista handlowców przychodzi asynchronicznie, więc dopasowanie w efekcie.
   */
  useEffect(() => {
    if (mode !== "create" || !canPickSalesperson || salespersonId != null || !selectedObject?.salespersonName) return;
    const want = selectedObject.salespersonName.trim().toLocaleLowerCase("pl");
    const hit = salespeople.find((sp) => `${sp.firstName} ${sp.lastName}`.trim().toLocaleLowerCase("pl") === want);
    if (hit) setSalespersonId(hit.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, canPickSalesperson, selectedObject?.id, salespeople]);
  /*
   * „Nowa szansa” z karty obiektu przychodzi z gotowym `objectId` — wybór nie
   * przechodził przez `pickObject`, więc chipy usług, rodzaj i pinezka zostawały
   * puste (QA D7). Raz, gdy dojdzie lista obiektów klienta.
   */
  const prefillApplied = useRef(false);
  useEffect(() => {
    if (prefillApplied.current || mode !== "create" || !prefill?.objectId || !objectOptions) return;
    const o = objectOptions.find((x) => x.id === prefill.objectId);
    if (!o) return;
    prefillApplied.current = true;
    pickObject(o);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [objectOptions, mode, prefill?.objectId]);
  const ownerName = nipCheck?.contractor?.salespersonName ?? null;

  const fillFromRegistry = (company: CompanyData) => {
    setProspectName(company.name);
    setProspectAddress(company.address ?? "");
    setProspectPostalCode(company.postalCode ?? "");
    setProspectCity(company.city ?? "");
  };

  const kind: LeadKind = existingObject ? existingKind : "nowy_obiekt";
  /*
   * G2 (bughunt 2026-11, ekipa A): wygrana ze zleceniem (albo odnowienie zapisane na
   * obiekcie) ma zamrożone warunki — backend odpowiada 409 `LEAD_WON_FROZEN` na każdą
   * ich zmianę. Pola wyszarzamy z podpowiedzią, gdzie się je zmienia. (`wonChanges`
   * nie wychodzi w API szansy — wygrane odnowienie rozpoznajemy po rodzaju i etapie.)
   */
  const wonFrozen = mode === "edit" && !!lead && lead.stage === "wygrany" && (lead.orderId != null || lead.kind === "odnowienie");
  const frozenHint = wonFrozen
    ? lead?.orderId != null
      ? `Zmień na zleceniu${lead.orderNumber ? ` ${lead.orderNumber}` : ""} — szansa jest wygrana`
      : "Zmień w kartotece obiektu — nowe warunki są już zapisane na obiekcie"
    : undefined;
  const hasCameras = services.includes("kamery");
  const hasSubscription = services.some((s) => SERVICE_BY_KEY[s]?.subscription);
  const hqLine = [prospectAddress.trim(), [prospectPostalCode.trim(), prospectCity.trim()].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  const siteContactLabel = (c: Contact) =>
    c.fullName || [c.firstName, c.lastName].filter(Boolean).join(" ") || `Kontakt #${c.id}`;
  const orderSummary =
    [
      !existingObject && installationType ? (installationType === "new" ? "nowa instalacja" : "przejęcie") : null,
      serviceStartDate ? `start ${serviceStartDate}` : null,
      hasSubscription && contractMonths.trim() ? `umowa ${contractMonths.trim()} mies.` : null,
      siteContactId != null ? "kontakt na obiekcie" : null,
      invoiceEmail.trim() ? "e-mail do faktur" : null,
    ]
      .filter(Boolean)
      .join(", ") || "typ instalacji, start usługi, umowa, kontakt na obiekcie, e-mail do faktur";

  /** Pole formularza (klucz API szansy) → id inputu, do przewinięcia i fokusu. */
  const FIELD_INPUT_ID: Record<string, string> = {
    title: "lead-title",
    prospectName: "lead-prospect-name",
    prospectNip: "lead-nip",
    prospectPhone: "lead-prospect-phone",
    prospectEmail: "lead-prospect-email",
    prospectAddress: "lead-hq-address",
    prospectPostalCode: "lead-hq-postal",
    prospectCity: "lead-hq-city",
    plannedObjectName: "lead-planned-object-name",
    address: "lead-address",
    city: "lead-city",
    invoiceEmail: "lead-invoice-email",
    notes: "lead-notes",
    estimatedMonthly: "lead-monthly",
    estimatedSetup: "lead-setup",
  };
  const showFieldError = (field: string, message: string) => {
    // Tytuł domyślny bierze się z nazwy klienta — handlowiec nie widział pola „Tytuł”.
    const f = field === "title" && !title.trim() ? "prospectName" : field;
    if (["title", "address", "city", "notes", "estimatedSetup"].includes(f)) setMoreOpen(true);
    if (f === "invoiceEmail") setOrderOpen(true);
    if (["prospectAddress", "prospectPostalCode", "prospectCity"].includes(f)) setHqEdit(true);
    setFieldErr({ field: f, message: f === "prospectName" && field === "title" ? message.replace(/^Tytuł szansy/, "Nazwa klienta (z niej powstaje tytuł szansy)") : message });
    setError(null);
    window.setTimeout(() => {
      const el = document.getElementById(FIELD_INPUT_ID[f] ?? "");
      if (el) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        el.focus({ preventScroll: true });
      } else {
        // Pole niewidoczne (np. zwinięte) — komunikat i tak trafia na dół, przewijamy do niego.
        setError(message);
      }
    }, 50);
  };
  /** Komunikat pod polem `f` (H7). */
  const fieldErrorAt = (f: string) =>
    fieldErr?.field === f ? (
      <p className="text-xs text-destructive" role="alert" data-testid={`lead-form-field-error-${f}`}>
        {fieldErr.message}
      </p>
    ) : null;

  /** Front blokuje to samo, co backend — z komunikatem, który mówi, czego brakuje. */
  const validate = (): string | null => {
    if (needsLostReason && !lostReason) return "Etap „Przegrany” wymaga powodu — wybierz go poniżej etapu.";
    if (!contractor) {
      if (!normalizedNip) return "Podaj NIP klienta — szanse prowadzimy tylko dla firm z NIP-em (po nim sprawdzimy kartotekę i wykaz VAT).";
      if (!nipValid) return "NIP ma błędną sumę kontrolną.";
      if (!prospectName.trim()) return "Podaj nazwę klienta (albo wstaw ją z wykazu VAT).";
    }
    if (existingObject && objectId == null) return "Wybierz obiekt z listy albo zaznacz „Nowy obiekt”.";
    if (hasCameras) {
      const n = intOrNull(cameraCount);
      if (n != null && (Number.isNaN(n) || n < 0 || n > 10000)) return "Liczba kamer to liczba całkowita 0–10000.";
    }
    if (hasSubscription) {
      const m = intOrNull(contractMonths);
      if (m != null && (Number.isNaN(m) || m < 1 || m > 240)) return "Długość umowy to liczba miesięcy 1–240.";
    }
    if (invoiceEmail.trim() && !EMAIL_RE.test(invoiceEmail.trim())) return "E-mail do faktur ma zły format.";
    // Wymagania etapów liczy backend (bramka R2) i TYLKO przy zmianie etapu —
    // zwykły zapis (ten sam etap) nigdy nie jest blokowany. Odmowę pokazujemy
    // niżej z listą braków i wyjściem „zapisz bez zmiany etapu”.
    return null;
  };

  const submit = async (forceStage?: LeadStage) => {
    setFieldErr(null);
    if (!contractor && prospectName.trim().length > LEAD_TEXT_MAX) {
      showFieldError("prospectName", `Nazwa klienta: za długa — maks. ${LEAD_TEXT_MAX} znaków (teraz ${prospectName.trim().length}). Skróć ją, np. formę prawną zapisz skrótem („sp. z o.o. sp.k.”).`);
      return;
    }
    // R9 (ADV3-11): zły e-mail od razu przy polu — bez rundy do serwera (telefon sprawdza serwer).
    if (prospectEmail.trim() && !EMAIL_RE.test(prospectEmail.trim())) {
      showFieldError("prospectEmail", "E-mail ma zły format — np. jan.kowalski@firma.pl.");
      return;
    }
    // Kwoty: błąd przy polu („1.500”, „abc”) — nic nie idzie do serwera.
    for (const [field, label, text, rules] of [
      ["estimatedMonthly", "Abonament", monthly, LEAD_MONTHLY_RULES],
      ["estimatedSetup", "Wdrożenie", setup, LEAD_SETUP_RULES],
    ] as const) {
      const e = wonFrozen ? null : numberFieldError(text, rules);   // zamrożone pola nie idą w payloadzie
      if (e) {
        showFieldError(field, labeledFieldError(label, e));
        return;
      }
    }
    const problem = validate();
    if (problem) {
      setError(problem);
      window.setTimeout(() => errorRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 0);
      return;
    }
    setGateItems(null);
    // Tytuł jest opcjonalny w UI — domyślnie „klient — rodzaj obiektu”.
    // Tytuł domyślny przycinamy do limitu backendu (200) — długie nazwy z wykazu VAT
    // (spółki komandytowe) nie mogą blokować zapisu polem, którego handlowiec nie widział (H7).
    const finalTitle = (
      title.trim() ||
      (existingObject && selectedObject ? selectedObject.name : "") ||
      [clientName, objectKind].filter(Boolean).join(" — ") ||
      "Nowa szansa"
    ).slice(0, LEAD_TEXT_MAX);
    setBusy(true);
    setError(null);
    // Powód przegranej nie jest częścią `LeadInput` — backend czyta go z body
    // tylko przy zmianie etapu na „przegrany”.
    const payload: LeadInput & { lostReason?: LeadLostReason; lostNote?: string | null } = {
      title: finalTitle,
      stage: forceStage ?? stage,
      source: source === "none" ? null : source,
      // Prospekt i kontrahent wykluczają się wzajemnie — zapis czyści drugą stronę,
      // żeby karta nie pokazywała dwóch różnych klientów naraz.
      contractorId: contractor ? contractor.id : null,
      contractorNip: contractor && nipValid ? normalizedNip : null,
      prospectName: contractor ? null : prospectName.trim() || null,
      prospectNip: contractor ? null : normalizedNip || null,
      // Telefon i e-mail do klienta zostają także przy kliencie z kartoteki —
      // to numer z rozmowy, nie dane kartoteki (nie zerujemy go przy podpięciu).
      prospectPhone: prospectPhone.trim() || null,
      prospectEmail: prospectEmail.trim() || null,
      objectId: existingObject ? objectId : null,
      objectKind: objectKind || null,
      address: address.trim() || null,
      city: city.trim() || null,
      mapsUrl: mapsUrl.trim() || null,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
      services,
      estimatedMonthly: parseDecimalFieldValue(monthly, LEAD_MONTHLY_RULES) ?? null,
      estimatedSetup: parseDecimalFieldValue(setup, LEAD_SETUP_RULES) ?? null,
      expectedCloseDate: closeDate || null,
      notes: notes.trim() || null,
      // Faza 2
      kind,
      plannedObjectName: existingObject ? null : plannedObjectName.trim() || null,
      installationType: existingObject ? null : installationType || null,
      cameraCount: hasCameras ? intOrNull(cameraCount) : null,
      contractMonths: hasSubscription ? intOrNull(contractMonths) : null,
      serviceStartDate: serviceStartDate || null,
      invoiceEmail: invoiceEmail.trim() || null,
      prospectAddress: contractor ? null : prospectAddress.trim() || null,
      prospectPostalCode: contractor ? null : prospectPostalCode.trim() || null,
      prospectCity: contractor ? null : prospectCity.trim() || null,
    };
    // R7 (ADV2B-1): przy wygranej ze zleceniem (albo zapisanym odnowieniu) pola zamrożone są
    // wyszarzone — nie wysyłamy ich wcale. Inaczej `prospectNip: null` / `objectId: null`
    // (klient z kartoteki, szansa „nowy obiekt”) wyglądały na zmianę i każdy zapis notatki
    // kończył się 409. Pola klienta-prospekta i nowego obiektu też zostają nietknięte.
    if (wonFrozen) {
      for (const k of [
        "contractorId", "contractorNip", "prospectName", "prospectNip", "objectId", "kind", "services",
        "estimatedMonthly", "estimatedSetup", "cameraCount", "contractMonths",
        "plannedObjectName", "installationType", "prospectAddress", "prospectPostalCode", "prospectCity",
      ] as const) {
        delete (payload as unknown as Record<string, unknown>)[k];
      }
    }
    if (mode === "create" && contactName.trim()) {
      const parts = contactName.trim().split(/\s+/);
      payload.contact = {
        firstName: parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0],
        lastName: parts.length > 1 ? parts[parts.length - 1] : "",
        phone: prospectPhone.trim() || null,
        email: prospectEmail.trim() || null,
      };
    }
    // Kontakt na obiekcie wybieramy tylko z listy kontaktów karty — bez niej nie ruszamy pola.
    if (leadContacts) payload.siteContactId = siteContactId;
    // Opiekuna wysyła tylko ten, kto może go wybrać — inaczej decyduje backend (= ja).
    if (canPickSalesperson) payload.salespersonId = salespersonId;
    if (needsLostReason && lostReason) {
      payload.lostReason = lostReason;
      payload.lostNote = lostNote.trim() || null;
    }
    try {
      const res =
        mode === "create" || !lead ? await leadsApi.create(payload) : await leadsApi.update(lead.id, payload);
      if (!res.data) throw new Error("Backend nie zwrócił zapisanej szansy.");
      onSaved(res.data);
      onClose();
    } catch (e) {
      const gate = stageGateOf(e);
      if (gate) {
        setGateItems(gate.items);
        setError(gate.message);
        if (gate.items.some((i) => i.key === "objectPin")) setMapOpen(true);
      } else {
        const fe = leadFieldErrorOf(e);
        if (fe) showFieldError(fe.field, fe.message);
        else {
          setError(e instanceof Error ? e.message : "Nie udało się zapisać szansy.");
          window.setTimeout(() => errorRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 0);
        }
      }
    } finally {
      setBusy(false);
    }
  };
  /** Etap, na którym zapis przejdzie bez bramki: obecny (edycja) albo „Nowy” (nowa szansa). */
  const safeStage: LeadStage = mode === "edit" && lead ? lead.stage : "nowy";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl" data-testid="lead-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Handshake className="h-4 w-4" aria-hidden />
            {mode === "create" ? "Nowa szansa" : "Edycja szansy"}
          </DialogTitle>
          <DialogDescription>Klient po NIP-ie, etap i wartość. Kwoty netto.</DialogDescription>
        </DialogHeader>

        {/* min-w-0: DialogContent to grid — bez tego niełamliwe podsumowanie zwiniętej
            sekcji („— tytuł, źródło, …”) rozpychało kolumnę i na telefonie (390 px)
            dialog przewijał się w bok. */}
        <div className="min-w-0 space-y-4">
          {wonFrozen && (
            <div
              className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
              role="status"
              data-testid="lead-form-won-frozen"
            >
              <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>
                <span className="block font-medium">Szansa jest wygrana — klienta, obiektu, rodzaju, usług, kwot, liczby kamer i długości umowy tu nie zmienisz.</span>
                <span className="block text-xs opacity-90">
                  {lead?.orderId != null
                    ? `Zmień je na zleceniu${lead.orderNumber ? ` ${lead.orderNumber}` : ""}. Tytuł, notatkę, kontakt i opiekuna możesz edytować dalej.`
                    : "Nowe warunki są już zapisane na obiekcie — zmiany wprowadza biuro w kartotece obiektu. Tytuł, notatkę i kontakt możesz edytować dalej."}
                </span>
              </span>
            </div>
          )}
          {/* ---------------- Klient ---------------- */}
          <div className="space-y-3 rounded-lg border p-3" data-testid="lead-form-client">
            {contractor ? (
              <div
                className="flex items-start gap-3 rounded-md border border-green-200 bg-green-50 p-3 dark:border-green-900 dark:bg-green-950/40"
                data-testid="lead-form-contractor"
              >
                <Building2 className="mt-0.5 h-5 w-5 shrink-0 text-green-600" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">{contractor.name}</p>
                  <p className="text-sm text-muted-foreground">
                    Klient z kartoteki{contractor.city ? ` · ${contractor.city}` : ""}
                    {normalizedNip ? ` · NIP ${normalizedNip}` : ""}
                  </p>
                  {nipCheck?.contractor && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground" data-testid="lead-form-owner">
                      <UserRound className="h-3 w-3 shrink-0" aria-hidden />
                      {/* „Twój klient” tylko dla opiekuna — biuro (widzi wszystko, `mine`)
                          dostaje nazwisko opiekuna albo „bez opiekuna” (QA W4). */}
                      {(nipCheck.contractor.salespersonId != null && nipCheck.contractor.salespersonId === ownSid) ||
                      (nipCheck.contractor.mine && !seesAll && !ownerName)
                        ? "Twój klient"
                        : ownerName
                          ? `Opiekun klienta: ${ownerName}`
                          : "Klient bez opiekuna — szansę może prowadzić każdy handlowiec"}
                    </p>
                  )}
                  {nipCheck?.contractor && !nipCheck.contractor.mine && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Klient jest już w kartotece firmy — szansa zostanie podpięta pod niego.
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-10 sm:h-9"
                  onClick={clearContractor}
                  disabled={wonFrozen}
                  data-testid="lead-form-contractor-clear"
                  title={frozenHint ?? "Zmień klienta"}
                >
                  <X className="h-4 w-4" aria-hidden />
                  <span className="ml-1 hidden sm:inline">Zmień</span>
                </Button>
              </div>
            ) : (
              <>
                <NIPField
                  id="lead-nip"
                  label="NIP klienta"
                  value={nip}
                  onChange={(v) => setNip(v)}
                  onCompanyFound={fillFromRegistry}
                  checkExisting={false}
                  required
                />
                {fieldErrorAt("prospectNip")}
                {nipChecking && (
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Sprawdzam kartotekę…
                  </p>
                )}
                {(nipValid || mode === "edit") && (
                  <div className="space-y-1.5">
                    <Label htmlFor="lead-prospect-name">
                      Nazwa klienta <Req />
                    </Label>
                    <Input
                      id="lead-prospect-name"
                      data-testid="lead-form-prospect-name"
                      value={prospectName}
                      maxLength={LEAD_TEXT_MAX}
                      aria-invalid={fieldErr?.field === "prospectName" || undefined}
                      className={cn(fieldErr?.field === "prospectName" && "border-destructive")}
                      onChange={(e) => setProspectName(e.target.value)}
                    />
                    {fieldErrorAt("prospectName")}
                  </div>
                )}
                {(nipValid || mode === "edit") &&
                  (hqEdit ? (
                    <div className="grid gap-2 sm:grid-cols-[1fr_7rem_1fr]" data-testid="lead-form-hq">
                      <div className="space-y-1">
                        <Label htmlFor="lead-hq-address" className="text-xs">Siedziba — ulica i numer</Label>
                        <Input id="lead-hq-address" value={prospectAddress} onChange={(e) => setProspectAddress(e.target.value)} />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="lead-hq-postal" className="text-xs">Kod</Label>
                        <Input
                          id="lead-hq-postal"
                          inputMode="numeric"
                          value={prospectPostalCode}
                          onChange={(e) => setProspectPostalCode(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="lead-hq-city" className="text-xs">Miejscowość</Label>
                        <Input id="lead-hq-city" value={prospectCity} onChange={(e) => setProspectCity(e.target.value)} />
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="lead-form-hq">
                      <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 break-words">
                        {/* H17: bez obietnicy „uzupełni się” — gdy wykaz VAT nic nie dał, nic już nie przyjdzie. */}
                        {hqLine ? `Siedziba: ${hqLine}` : "Siedziba — brak danych z wykazu VAT (możesz wpisać ręcznie)"}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-9 shrink-0 px-2 text-xs"
                        onClick={() => setHqEdit(true)}
                        data-testid="lead-form-hq-edit"
                      >
                        <Pencil className="mr-1 h-3 w-3" aria-hidden />
                        {hqLine ? "Zmień" : "Wpisz"}
                      </Button>
                    </div>
                  ))}
              </>
            )}

            {/* Telefon i e-mail z rozmowy — widoczne zawsze, także przy kliencie
                z kartoteki (nie chowamy i nie zerujemy tego, co handlowiec wpisał). */}
            {(contractor || nipValid || mode === "edit") && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {mode === "create" && (
                      <div className="space-y-1.5 sm:col-span-2">
                        <Label htmlFor="lead-contact-name">Z kim rozmawiasz</Label>
                        <Input
                          id="lead-contact-name"
                          autoComplete="name"
                          placeholder="np. Anna Nowak albo „Pan Marek”"
                          value={contactName}
                          onChange={(e) => setContactName(e.target.value)}
                          data-testid="lead-form-contact-name"
                        />
                        <p className="text-[11px] text-muted-foreground">
                          Zapiszemy jako osobę kontaktową razem z telefonem i e-mailem poniżej — bez drugiego formularza.
                        </p>
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <Label htmlFor="lead-prospect-phone">Telefon</Label>
                      <Input
                        id="lead-prospect-phone"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        value={prospectPhone}
                        aria-invalid={fieldErr?.field === "prospectPhone" || undefined}
                        className={cn(fieldErr?.field === "prospectPhone" && "border-destructive")}
                        onChange={(e) => setProspectPhone(e.target.value)}
                      />
                      {fieldErrorAt("prospectPhone")}
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="lead-prospect-email">E-mail</Label>
                      <Input
                        id="lead-prospect-email"
                        type="email"
                        inputMode="email"
                        value={prospectEmail}
                        aria-invalid={fieldErr?.field === "prospectEmail" || undefined}
                        className={cn(fieldErr?.field === "prospectEmail" && "border-destructive")}
                        onChange={(e) => setProspectEmail(e.target.value)}
                      />
                      {fieldErrorAt("prospectEmail")}
                    </div>
                  </div>
            )}

            {/* ---- Obiekt klienta z kartoteki: nowy albo istniejący ---- */}
            {contractor && (
              <div className="space-y-2" data-testid="lead-form-object-mode">
                <Label>Obiekt</Label>
                <div className="grid grid-cols-2 gap-2">
                  {(["new", "existing"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={objectMode === m}
                      disabled={wonFrozen}
                      title={frozenHint}
                      onClick={() => setObjectMode(m)}
                      data-testid={`lead-form-object-${m}`}
                      className={cn(
                        "inline-flex h-11 items-center justify-center gap-1.5 rounded-md border px-2 text-sm disabled:cursor-not-allowed disabled:opacity-60 sm:h-9",
                        objectMode === m ? "border-primary bg-primary/10 font-medium text-primary" : "hover:bg-muted"
                      )}
                    >
                      {m === "new" ? <Plus className="h-4 w-4" aria-hidden /> : <Building2 className="h-4 w-4" aria-hidden />}
                      {m === "new" ? "Nowy obiekt" : `Istniejący${objectOptions ? ` (${objectOptions.length})` : ""}`}
                    </button>
                  ))}
                </div>
                {objectMode === "existing" && (
                  <div className="space-y-1" data-testid="lead-form-kind">
                    <div className="grid grid-cols-2 gap-2">
                      {(["rozbudowa", "odnowienie"] as const).map((k) => (
                        <button
                          key={k}
                          type="button"
                          aria-pressed={existingKind === k}
                          disabled={wonFrozen}
                          title={frozenHint}
                          onClick={() => setExistingKind(k)}
                          data-testid={`lead-form-kind-${k}`}
                          className={cn(
                            "inline-flex h-11 items-center justify-center rounded-md border px-2 text-sm disabled:cursor-not-allowed disabled:opacity-60 sm:h-9",
                            existingKind === k ? "border-primary bg-primary/10 font-medium text-primary" : "hover:bg-muted"
                          )}
                        >
                          {k === "rozbudowa" ? "Rozbudowa" : "Odnowienie"}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {existingKind === "rozbudowa"
                        ? "Dokładamy usługi lub sprzęt — kwoty i liczbę kamer podaj łącznie, po rozbudowie."
                        : `${LEAD_KIND_LABELS.odnowienie}: nowe warunki na obiekcie, bez nowego zlecenia.`}
                    </p>
                  </div>
                )}
                {objectMode === "existing" && (
                  <div className="space-y-1.5" data-testid="lead-form-object-list">
                    {objectOptionsError && <p className="text-xs text-destructive">{objectOptionsError}</p>}
                    {objectOptions == null && !objectOptionsError && (
                      <p className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Wczytuję obiekty klienta…
                      </p>
                    )}
                    {objectOptions?.length === 0 && (
                      <p className="text-xs text-muted-foreground">
                        Klient nie ma jeszcze obiektów w kartotece — zostaw „Nowy obiekt”.
                      </p>
                    )}
                    <div className="max-h-56 space-y-1.5 overflow-y-auto">
                      {objectOptions?.map((o) => {
                        const on = objectId === o.id;
                        return (
                          <button
                            key={o.id}
                            type="button"
                            onClick={() => pickObject(o)}
                            disabled={wonFrozen}
                            title={frozenHint}
                            aria-pressed={on}
                            data-testid={`lead-form-object-option-${o.id}`}
                            className={cn(
                              "flex min-h-[44px] w-full flex-col items-start rounded-md border px-3 py-2 text-left text-sm",
                              on ? "border-primary bg-primary/5" : "hover:bg-muted"
                            )}
                          >
                            <span className="flex w-full items-center justify-between gap-2">
                              <span className="truncate font-medium">{o.name}</span>
                              {o.openLeads.length > 0 && (
                                <span className={pillClass("amber", { compact: true })}>
                                  <AlertTriangle className="h-2.5 w-2.5" aria-hidden /> otwarta szansa
                                </span>
                              )}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {joinAddress(o.address, o.city) || "bez adresu"}
                            </span>
                            <span className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                              {o.services.length > 0 && <span>{o.services.map((x) => serviceLabel(x)).join(", ")}</span>}
                              {o.cameraCount != null && o.cameraCount > 0 && (
                                <span className="inline-flex items-center gap-0.5">
                                  <Camera className="h-3 w-3" aria-hidden /> {o.cameraCount}
                                </span>
                              )}
                              {o.salespersonName && <span>opiekun: {o.salespersonName}</span>}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {selectedObject && selectedObject.openLeads.length > 0 && (
                      <div
                        className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                        role="status"
                        data-testid="lead-form-object-open-leads"
                      >
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                        <div>
                          <p className="font-medium">Na ten obiekt jest już otwarta szansa:</p>
                          <ul className="mt-0.5 space-y-0.5">
                            {selectedObject.openLeads.map((d, i) => (
                              <li key={d.id ?? `o${i}`}>
                                {d.title ? `„${d.title}” — ` : ""}
                                {d.mine ? "prowadzisz Ty" : d.salespersonName ? `prowadzi ${d.salespersonName}` : "bez opiekuna"}, etap{" "}
                                {LEAD_STAGE_META[d.stage]?.label ?? d.stage}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {otherOpenLeads.length > 0 && (
              <div
                className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                role="status"
                data-testid="lead-form-duplicates"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <div>
                  <p className="font-medium">Ten klient ma już otwartą szansę:</p>
                  <ul className="mt-0.5 space-y-0.5">
                    {otherOpenLeads.map((d, i) => (
                      <li key={d.id ?? `x${i}`}>
                        {d.title ? `„${d.title}” — ` : ""}
                        {d.mine ? "prowadzisz Ty" : d.salespersonName ? `prowadzi ${d.salespersonName}` : "bez opiekuna"}, etap{" "}
                        {LEAD_STAGE_META[d.stage]?.label ?? d.stage}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs opacity-80">
                    {otherOpenLeads.every((d) => d.mine)
                      ? "Może wystarczy zaktualizować istniejącą szansę zamiast zakładać nową."
                      : "Upewnij się, że nie dublujesz tematu kolegi."}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* ---------------- Etap, usługi, abonament ---------------- */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="lead-stage">Etap</Label>
              {/* R9 (ADV3-7): wygranej ze zleceniem / zapisanym odnowieniem nie da się cofnąć (backend: REOPEN_BLOCKED). */}
              <Select value={stage} onValueChange={(v) => setStage(v as LeadStage)} disabled={wonFrozen}>
                <SelectTrigger id="lead-stage" data-testid="lead-form-stage" title={wonFrozen ? "Wygranej szansy nie da się cofnąć — zmiany robi się na zleceniu / obiekcie" : undefined}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stageOptions.map((s) => (
                    <SelectItem key={s} value={s}>
                      {LEAD_STAGE_META[s].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {needsLostReason && (
                <div className="space-y-1.5 pt-1" data-testid="lead-form-lost">
                  <Label htmlFor="lead-lost-reason-inline">
                    Powód przegranej <Req />
                  </Label>
                  <Select value={lostReason} onValueChange={(v) => setLostReason(v as LeadLostReason)}>
                    <SelectTrigger
                      id="lead-lost-reason-inline"
                      data-testid="lead-form-lost-reason"
                      className={cn(!lostReason && "border-red-400")}
                    >
                      <SelectValue placeholder="Wybierz powód…" />
                    </SelectTrigger>
                    <SelectContent>
                      {LOST_REASONS.map((r) => (
                        <SelectItem key={r} value={r}>
                          {LOST_REASON_LABELS[r]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    data-testid="lead-form-lost-note"
                    placeholder="Notatka (opcjonalnie)"
                    value={lostNote}
                    onChange={(e) => setLostNote(e.target.value)}
                  />
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-monthly">Abonament (zł/mies.)</Label>
              <DecimalField
                id="lead-monthly"
                data-testid="lead-form-monthly"
                rules={LEAD_MONTHLY_RULES}
                error={fieldErr?.field === "estimatedMonthly" ? fieldErr.message : undefined}
                errorClassName="text-xs text-destructive"
                value={monthly}
                disabled={wonFrozen}
                title={frozenHint}
                onChange={(t) => {
                  setMonthly(t);
                  // Poprawiany wpis — komunikat z próby zapisu ustępuje własnemu komunikatowi pola.
                  if (fieldErr?.field === "estimatedMonthly") setFieldErr(null);
                }}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label>Usługi</Label>
            <div className="flex flex-wrap gap-1.5">
              {LEAD_SERVICES.map((s) => {
                const meta = LEAD_SERVICE_META[s];
                const on = services.includes(s);
                const Icon = meta.icon;
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => toggleService(s)}
                    disabled={wonFrozen}
                    title={frozenHint}
                    aria-pressed={on}
                    data-testid={`lead-form-service-${s}`}
                    className={cn(
                      pillClass(on ? meta.tone : "muted"),
                      "border transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                      on ? "border-transparent" : "border-dashed opacity-70 hover:opacity-100"
                    )}
                  >
                    <Icon className="h-3 w-3" aria-hidden />
                    {meta.label}
                  </button>
                );
              })}
            </div>
            {hasCameras && (
              <div className="flex items-center gap-2" data-testid="lead-form-camera-row">
                <Label htmlFor="lead-camera-count" className="shrink-0 text-sm font-normal">
                  <Camera className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  Liczba kamer{kind === "rozbudowa" ? " (łącznie)" : ""}
                </Label>
                <Input
                  id="lead-camera-count"
                  data-testid="lead-form-camera-count"
                  inputMode="numeric"
                  className="h-10 w-24 tabular-nums"
                  value={cameraCount}
                  disabled={wonFrozen}
                  title={frozenHint}
                  onChange={(e) => setCameraCount(e.target.value.replace(/[^\d]/g, ""))}
                />
              </div>
            )}
          </div>

          {/* ---------------- Obiekt + pinezka ---------------- */}
          <div className={cn("grid gap-3", !existingObject && "sm:grid-cols-2")}>
          {!existingObject && (
            <div className="space-y-1.5">
              <Label htmlFor="lead-planned-object-name">Nazwa obiektu</Label>
              <Input
                id="lead-planned-object-name"
                data-testid="lead-form-planned-object-name"
                value={plannedObjectName}
                onChange={(e) => setPlannedObjectName(e.target.value)}
                placeholder="np. Salon Toyota Rzeszów"
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="lead-object-kind">
              Rodzaj obiektu {locationRequired && <Req />}
            </Label>
            <Select value={objectKind || "none"} onValueChange={(v) => setObjectKind(v === "none" ? "" : v)}>
              <SelectTrigger id="lead-object-kind" data-testid="lead-form-object-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Nieokreślony</SelectItem>
                {OBJECT_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {k}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          </div>

          {/* Mapa montuje się dopiero po rozwinięciu — Leaflet w zamkniętej sekcji
              kosztowałby tyle samo, a nikt by go nie oglądał. Przy obiekcie
              z kartoteki z pinezką nie pytamy drugi raz. */}
          {existingObject && hasPin ? (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="lead-form-object-pin-note">
              <MapPin className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
              Adres i pinezka z kartoteki obiektu{selectedObject ? ` „${selectedObject.name}”` : ""}.
            </p>
          ) : (
          <Section
            icon={MapPin}
            title={locationRequired ? "Pinezka *" : "Pinezka"}
            id="lead-form-map"
            open={mapOpen}
            onToggle={() => setMapOpen((o) => !o)}
            summary={hasPin ? joinAddress(address, city) || "ustawiona" : locationRequired ? "wymagana od wizji" : "brak"}
          >
            <LocationPicker
              value={mapsUrl}
              initialAddress={address}
              onChange={(url) => setMapsUrl(url)}
              onAddress={(addr, cityName) => {
                setAddress(addr);
                if (cityName) setCity(cityName);
              }}
            />
          </Section>
          )}

          {/* ---------------- Do zlecenia: zwinięte (Faza 2) ---------------- */}
          <Section
            icon={ClipboardList}
            title="Do zlecenia"
            id="lead-form-order"
            open={orderOpen}
            onToggle={() => setOrderOpen((o) => !o)}
            summary={orderSummary}
          >
            <div className="grid gap-3 sm:grid-cols-2" data-testid="lead-form-order-fields">
              {!existingObject && (
                <div className="space-y-1.5">
                  <Label htmlFor="lead-installation-type">Typ instalacji</Label>
                  <Select
                    value={installationType || "none"}
                    onValueChange={(v) => setInstallationType(v === "none" ? "" : (v as InstallationType))}
                  >
                    <SelectTrigger id="lead-installation-type" data-testid="lead-form-installation-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Nieustalony</SelectItem>
                      <SelectItem value="new">Nowa instalacja</SelectItem>
                      <SelectItem value="takeover">Przejęcie</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="lead-service-start">Start usługi</Label>
                <Input
                  id="lead-service-start"
                  data-testid="lead-form-service-start"
                  type="date"
                  value={serviceStartDate}
                  onChange={(e) => setServiceStartDate(e.target.value)}
                />
              </div>
              {hasSubscription && (
                <div className="space-y-1.5">
                  <Label htmlFor="lead-contract-months">Długość umowy (mies.)</Label>
                  <Input
                    id="lead-contract-months"
                    data-testid="lead-form-contract-months"
                    inputMode="numeric"
                    className="tabular-nums"
                    value={contractMonths}
                    disabled={wonFrozen}
                    title={frozenHint}
                    onChange={(e) => setContractMonths(e.target.value.replace(/[^\d]/g, ""))}
                    placeholder="np. 36"
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="lead-invoice-email">E-mail do faktur</Label>
                <Input
                  id="lead-invoice-email"
                  data-testid="lead-form-invoice-email"
                  type="email"
                  inputMode="email"
                  value={invoiceEmail}
                  onChange={(e) => setInvoiceEmail(e.target.value)}
                />
                {fieldErrorAt("invoiceEmail")}
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="lead-site-contact">Kontakt na obiekcie</Label>
                {leadContacts && leadContacts.length > 0 ? (
                  <Select
                    value={siteContactId == null ? "none" : String(siteContactId)}
                    onValueChange={(v) => setSiteContactId(v === "none" ? null : Number(v))}
                  >
                    <SelectTrigger id="lead-site-contact" data-testid="lead-form-site-contact">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Nie wskazano</SelectItem>
                      {leadContacts.map((c) => (
                        <SelectItem key={c.id} value={String(c.id)}>
                          {siteContactLabel(c)}
                          {c.role ? ` · ${c.role}` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="text-xs text-muted-foreground" data-testid="lead-form-site-contact-hint">
                    {lead?.siteContactName
                      ? `${lead.siteContactName} — zmienisz na karcie szansy.`
                      : "Wybierzesz z osób kontaktowych na karcie szansy — dodaj je tam."}
                  </p>
                )}
              </div>
            </div>
          </Section>

          {/* ---------------- Reszta: zwinięta ---------------- */}
          <Section
            icon={SlidersHorizontal}
            title="Więcej szczegółów"
            id="lead-form-more"
            open={moreOpen}
            onToggle={() => setMoreOpen((o) => !o)}
            summary="tytuł, źródło, adres, wdrożenie, termin, opiekun, notatka"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="lead-title">Tytuł</Label>
                <Input
                  id="lead-title"
                  data-testid="lead-form-title"
                  value={title}
                  maxLength={LEAD_TEXT_MAX}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={[clientName, objectKind].filter(Boolean).join(" — ") || "Domyślnie: klient — rodzaj obiektu"}
                />
                {fieldErrorAt("title")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lead-source">Źródło</Label>
                <Select value={source} onValueChange={(v) => setSource(v as LeadSource | "none")}>
                  <SelectTrigger id="lead-source" data-testid="lead-form-source">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Nieznane</SelectItem>
                    {SOURCES.map((s) => (
                      <SelectItem key={s} value={s}>
                        {LEAD_SOURCE_LABELS[s]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lead-salesperson">Opiekun</Label>
                {canPickSalesperson ? (
                  <Select
                    value={salespersonId == null ? "none" : String(salespersonId)}
                    onValueChange={(v) => setSalespersonId(v === "none" ? null : Number(v))}
                  >
                    <SelectTrigger id="lead-salesperson" data-testid="lead-form-salesperson">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Bez opiekuna</SelectItem>
                      {salespeople.map((sp) => (
                        <SelectItem key={sp.id} value={String(sp.id)}>
                          {salespersonName(sp)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="flex h-10 items-center text-sm text-muted-foreground" data-testid="lead-form-salesperson-me">
                    Ty — nowa szansa trafia do Twojego portfela
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lead-city">Miasto</Label>
                <Input id="lead-city" data-testid="lead-form-city" value={city} onChange={(e) => setCity(e.target.value)} />
                {fieldErrorAt("city")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lead-address">Adres obiektu</Label>
                <Input
                  id="lead-address"
                  data-testid="lead-form-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
                {fieldErrorAt("address")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lead-setup">Wdrożenie (zł)</Label>
                <DecimalField
                  id="lead-setup"
                  data-testid="lead-form-setup"
                  rules={LEAD_MONTHLY_RULES}
                  error={fieldErr?.field === "estimatedSetup" ? fieldErr.message : undefined}
                  errorClassName="text-xs text-destructive"
                  value={setup}
                  disabled={wonFrozen}
                  title={frozenHint}
                  onChange={(t) => {
                  setSetup(t);
                  // Poprawiany wpis — komunikat z próby zapisu ustępuje własnemu komunikatowi pola.
                  if (fieldErr?.field === "estimatedSetup") setFieldErr(null);
                }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lead-close">Przewidywane zamknięcie</Label>
                <Input
                  id="lead-close"
                  data-testid="lead-form-close"
                  type="date"
                  value={closeDate}
                  onChange={(e) => setCloseDate(e.target.value)}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="lead-notes">Notatka</Label>
                <Textarea
                  id="lead-notes"
                  rows={3}
                  data-testid="lead-form-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ustalenia, potrzeby klienta, konkurencja… (obsługiwany prosty markdown)"
                />
                {fieldErrorAt("notes")}
              </div>
            </div>
          </Section>

          {error && !gateItems && (
            <p ref={errorRef} className="text-sm text-destructive" role="alert" data-testid="lead-form-error">
              {error}
            </p>
          )}
          {gateItems && (
            <div
              className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
              role="alert"
              data-testid="lead-form-gate"
            >
              <p className="font-medium text-destructive">
                Do etapu „{LEAD_STAGE_META[stage]?.label ?? stage}” brakuje:
              </p>
              <ul className="space-y-0.5 text-destructive">
                {gateItems.map((i) => (
                  <li key={`${i.key}-${i.contactId ?? ""}`} className="flex items-start gap-1.5">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-destructive" aria-hidden />
                    {i.label}
                  </li>
                ))}
              </ul>
              {stage !== safeStage && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 sm:h-9"
                  disabled={busy}
                  onClick={() => {
                    setStage(safeStage);
                    void submit(safeStage);
                  }}
                  data-testid="lead-form-save-safe"
                >
                  {mode === "edit" ? `Zapisz bez zmiany etapu (zostaje „${LEAD_STAGE_META[safeStage].label}”)` : "Zapisz na etapie „Nowy” — braki uzupełnisz na karcie"}
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Stopka przyklejona do dołu przewijanego dialogu — „Zapisz” nie chowa
            się pod mapą i „Więcej szczegółów” (telefon, ADWERSARZ-3-UX §1b). */}
        <DialogFooter className="sticky -bottom-6 z-10 -mx-6 -mb-6 gap-2 border-t bg-background px-6 py-3">
          <Button variant="outline" className="h-11 sm:h-10" onClick={onClose} disabled={busy}>
            Anuluj
          </Button>
          <Button className="h-11 sm:h-10" onClick={() => void submit()} disabled={busy} data-testid="lead-form-submit">
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Zapisz
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default LeadDialog;
