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
 *    działa PONAD widocznością „tylko swoje” i oddaje minimum (id, nazwa, miasto).
 *  - Osoba prywatna (np. dom prywatny) — bez NIP-u, tylko nazwa i telefon.
 *
 * Opiekun nowej szansy = handlowiec zalogowanego konta; wskazać innego może tylko
 * kierownik/admin (`handlowy/wszystkie`). Backend wymusza to samo.
 *
 * „Szansa (%)” zniknęło — ważony MRR liczy się z wagi etapu (`LEAD_STAGE_WEIGHT`).
 */
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Building2, Handshake, Loader2, MapPin, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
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
  type Lead,
  type LeadInput,
  type LeadNipCheck,
  type LeadService,
  type LeadSource,
  type LeadStage,
  type SalespersonCatalogEntry,
} from "@/lib/api";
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
} from "@/lib/sales-labels";
import { pillClass } from "@/lib/calendar-labels";
import { cn } from "@/lib/utils";

export type LeadDialogMode = "create" | "edit";

const SOURCES: LeadSource[] = ["polecenie", "www", "formularz", "telefon", "targi", "inne"];

const numOrNull = (v: string): number | null => {
  const n = parseFloat(v.replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

const Req = () => <span className="text-red-500">*</span>;

export function LeadDialog({
  open,
  mode,
  lead,
  defaultStage,
  stageOverride,
  defaultSalespersonId,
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
  onClose: () => void;
  onSaved: (lead: Lead) => void;
}) {
  const { seesAll, salespersonId: mySalespersonId } = useSalesScope();
  const ownSid = mySalespersonId ?? defaultSalespersonId ?? null;

  const [title, setTitle] = useState(lead?.title ?? "");
  const [stage, setStage] = useState<LeadStage>(stageOverride ?? lead?.stage ?? defaultStage ?? "nowy");
  const [source, setSource] = useState<LeadSource | "none">(lead?.source ?? "none");

  // --- klient -----------------------------------------------------------------
  /** Kontrahent z kartoteki, pod który idzie szansa (z edycji albo z NIP-u). */
  const [contractor, setContractor] = useState<{ id: number; name: string; city: string | null } | null>(
    lead?.contractorId ? { id: lead.contractorId, name: lead.contractorName ?? lead.clientLabel, city: null } : null
  );
  const [nip, setNip] = useState(lead?.prospectNip ?? "");
  const [privatePerson, setPrivatePerson] = useState(false);
  const [prospectName, setProspectName] = useState(lead?.prospectName ?? "");
  const [prospectPhone, setProspectPhone] = useState(lead?.prospectPhone ?? "");
  const [prospectEmail, setProspectEmail] = useState(lead?.prospectEmail ?? "");
  const [nipCheck, setNipCheck] = useState<LeadNipCheck | null>(null);
  const [nipChecking, setNipChecking] = useState(false);

  // --- obiekt i wartość ---------------------------------------------------------
  const [objectKind, setObjectKind] = useState(lead?.objectKind ?? "");
  const [address, setAddress] = useState(lead?.address ?? "");
  const [city, setCity] = useState(lead?.city ?? "");
  const [mapsUrl, setMapsUrl] = useState(lead?.mapsUrl ?? "");
  const [services, setServices] = useState<LeadService[]>(lead?.services ?? []);
  const [monthly, setMonthly] = useState(lead?.estimatedMonthly != null ? String(lead.estimatedMonthly) : "");
  const [setup, setSetup] = useState(lead?.estimatedSetup != null ? String(lead.estimatedSetup) : "");
  const [closeDate, setCloseDate] = useState(lead?.expectedCloseDate ?? "");
  const [salespersonId, setSalespersonId] = useState<number | null>(
    mode === "edit" && lead ? lead.salespersonId : ownSid
  );
  const [notes, setNotes] = useState(lead?.notes ?? "");

  const locationRequired = LEAD_LOCATION_REQUIRED_STAGES.includes(stage);
  const [mapOpen, setMapOpen] = useState(locationRequired && !lead?.mapsUrl);
  const [moreOpen, setMoreOpen] = useState(false);

  const [salespeople, setSalespeople] = useState<SalespersonCatalogEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    if (!open || privatePerson || !nipValid) {
      setNipCheck(null);
      setNipChecking(false);
      return;
    }
    let cancelled = false;
    setNipChecking(true);
    const t = setTimeout(() => {
      leadsApi
        .nipCheck(normalizedNip, lead?.id)
        .then((res) => {
          if (cancelled) return;
          const data = res.data ?? null;
          setNipCheck(data);
          // Klient jest w kartotece → szansa idzie do niego (bez dublowania prospekta).
          if (data?.contractor) {
            setContractor({ id: data.contractor.id, name: data.contractor.name, city: data.contractor.city });
          }
        })
        .catch(() => !cancelled && setNipCheck(null))
        .finally(() => !cancelled && setNipChecking(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [open, privatePerson, nipValid, normalizedNip, lead?.id]);

  const toggleService = (s: LeadService) =>
    setServices((list) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]));

  const coords = useMemo(() => (mapsUrl ? parseCoords(mapsUrl) : null), [mapsUrl]);
  const hasPin = !!mapsUrl.trim();

  const clientName = contractor ? contractor.name : prospectName.trim();
  const otherOpenLeads = nipCheck?.openLeads ?? [];

  const clearContractor = () => {
    setContractor(null);
    setNip("");
    setNipCheck(null);
  };

  const fillFromRegistry = (company: CompanyData) => {
    setProspectName(company.name);
  };

  /** Front blokuje to samo, co backend — z komunikatem, który mówi, czego brakuje. */
  const validate = (): string | null => {
    if (!contractor) {
      if (!privatePerson) {
        if (!normalizedNip && mode === "create") return "Podaj NIP klienta — po nim sprawdzimy kartotekę i wykaz VAT. Bez NIP-u zaznacz „Osoba prywatna”.";
        if (normalizedNip && !nipValid) return "NIP ma błędną sumę kontrolną.";
      }
      if (!prospectName.trim()) return privatePerson ? "Podaj imię i nazwisko klienta." : "Podaj nazwę klienta (albo wstaw ją z wykazu VAT).";
    }
    if (locationRequired) {
      const missing: string[] = [];
      if (!objectKind) missing.push("rodzaju obiektu");
      if (!hasPin) missing.push("pinezki na mapie");
      if (missing.length) {
        return `Etap „${LEAD_STAGE_META[stage].label}” wymaga ${missing.join(" i ")}. Uzupełnij albo zostaw szansę na etapie „Nowy”/„Kontakt”.`;
      }
    }
    return null;
  };

  const submit = async () => {
    const problem = validate();
    if (problem) {
      setError(problem);
      if (locationRequired && !hasPin) setMapOpen(true);
      return;
    }
    // Tytuł jest opcjonalny w UI — domyślnie „klient — rodzaj obiektu”.
    const finalTitle =
      title.trim() || [clientName, objectKind].filter(Boolean).join(" — ") || "Nowa szansa";
    setBusy(true);
    setError(null);
    const payload: LeadInput = {
      title: finalTitle,
      stage,
      source: source === "none" ? null : source,
      // Prospekt i kontrahent wykluczają się wzajemnie — zapis czyści drugą stronę,
      // żeby karta nie pokazywała dwóch różnych klientów naraz.
      contractorId: contractor ? contractor.id : null,
      contractorNip: contractor && nipValid ? normalizedNip : null,
      prospectName: contractor ? null : prospectName.trim() || null,
      prospectNip: contractor || privatePerson ? null : normalizedNip || null,
      prospectPhone: contractor ? null : prospectPhone.trim() || null,
      prospectEmail: contractor ? null : prospectEmail.trim() || null,
      privatePerson: !contractor && privatePerson,
      objectKind: objectKind || null,
      address: address.trim() || null,
      city: city.trim() || null,
      mapsUrl: mapsUrl.trim() || null,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
      services,
      estimatedMonthly: numOrNull(monthly),
      estimatedSetup: numOrNull(setup),
      expectedCloseDate: closeDate || null,
      notes: notes.trim() || null,
    };
    // Opiekuna wysyła tylko ten, kto może go wybrać — inaczej decyduje backend (= ja).
    if (canPickSalesperson) payload.salespersonId = salespersonId;
    try {
      const res =
        mode === "create" || !lead ? await leadsApi.create(payload) : await leadsApi.update(lead.id, payload);
      if (!res.data) throw new Error("Backend nie zwrócił zapisanej szansy.");
      onSaved(res.data);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać szansy.");
    } finally {
      setBusy(false);
    }
  };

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
                  onClick={clearContractor}
                  data-testid="lead-form-contractor-clear"
                  title="Zmień klienta"
                >
                  <X className="h-4 w-4" aria-hidden />
                  <span className="ml-1 hidden sm:inline">Zmień</span>
                </Button>
              </div>
            ) : (
              <>
                {!privatePerson && (
                  <NIPField
                    id="lead-nip"
                    label="NIP klienta"
                    value={nip}
                    onChange={(v) => setNip(v)}
                    onCompanyFound={fillFromRegistry}
                    checkExisting={false}
                    required={mode === "create"}
                  />
                )}
                {nipChecking && (
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Sprawdzam kartotekę…
                  </p>
                )}
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={privatePerson}
                    onCheckedChange={(v) => setPrivatePerson(v === true)}
                    data-testid="lead-form-private"
                  />
                  Osoba prywatna (bez NIP-u)
                </label>
                {(privatePerson || nipValid || mode === "edit") && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="lead-prospect-name">
                        {privatePerson ? "Imię i nazwisko" : "Nazwa klienta"} <Req />
                      </Label>
                      <Input
                        id="lead-prospect-name"
                        data-testid="lead-form-prospect-name"
                        value={prospectName}
                        onChange={(e) => setProspectName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="lead-prospect-phone">Telefon</Label>
                      <Input
                        id="lead-prospect-phone"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        value={prospectPhone}
                        onChange={(e) => setProspectPhone(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="lead-prospect-email">E-mail</Label>
                      <Input
                        id="lead-prospect-email"
                        type="email"
                        inputMode="email"
                        value={prospectEmail}
                        onChange={(e) => setProspectEmail(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </>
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
              <Select value={stage} onValueChange={(v) => setStage(v as LeadStage)}>
                <SelectTrigger id="lead-stage" data-testid="lead-form-stage">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LEAD_STAGES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {LEAD_STAGE_META[s].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-monthly">Abonament (zł/mies.)</Label>
              <Input
                id="lead-monthly"
                data-testid="lead-form-monthly"
                inputMode="decimal"
                className="tabular-nums"
                value={monthly}
                onChange={(e) => setMonthly(e.target.value)}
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
                    aria-pressed={on}
                    data-testid={`lead-form-service-${s}`}
                    className={cn(
                      pillClass(on ? meta.tone : "muted"),
                      "border transition-colors",
                      on ? "border-transparent" : "border-dashed opacity-70 hover:opacity-100"
                    )}
                  >
                    <Icon className="h-3 w-3" aria-hidden />
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* ---------------- Obiekt + pinezka ---------------- */}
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

          {/* Mapa montuje się dopiero po rozwinięciu — Leaflet w zamkniętej sekcji
              kosztowałby tyle samo, a nikt by go nie oglądał. */}
          <Section
            icon={MapPin}
            title={locationRequired ? "Pinezka *" : "Pinezka"}
            id="lead-form-map"
            open={mapOpen}
            onToggle={() => setMapOpen((o) => !o)}
            summary={hasPin ? [address, city].filter(Boolean).join(", ") || "ustawiona" : locationRequired ? "wymagana od wizji" : "brak"}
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
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={[clientName, objectKind].filter(Boolean).join(" — ") || "Domyślnie: klient — rodzaj obiektu"}
                />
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
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lead-address">Adres obiektu</Label>
                <Input
                  id="lead-address"
                  data-testid="lead-form-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lead-setup">Wdrożenie (zł)</Label>
                <Input
                  id="lead-setup"
                  data-testid="lead-form-setup"
                  inputMode="decimal"
                  className="tabular-nums"
                  value={setup}
                  onChange={(e) => setSetup(e.target.value)}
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
              </div>
            </div>
          </Section>

          {error && (
            <p className="text-sm text-destructive" role="alert" data-testid="lead-form-error">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Anuluj
          </Button>
          <Button onClick={submit} disabled={busy} data-testid="lead-form-submit">
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Zapisz
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default LeadDialog;
