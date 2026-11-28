/**
 * PANEL „TERAZ” KARTY SZANSY (Paczka B przebudowy — docs/KARTA-SZANSY-KONTRAKT.md,
 * makieta docs/makiety/karta-szansy-makieta.html: karta pod nagłówkiem).
 *
 * Jedna karta, dwie komórki i pas informacji:
 * — LEWA „Następny krok”: najpierw ZALEGŁY (czerwono, „zaległe od …”), potem
 *   dzisiejszy, potem najbliższy (audyt U4 — dawna karta pomijała zaległe);
 *   tytuł, termin, „za N dni”, telefon; „Zrobione” i „Przełóż” (jutro / pojutrze /
 *   za tydzień / inny termin). Brak kroku = czerwona kropka + „Zaplanuj”.
 * — PRAWA „Do etapu «X»” (w Negocjacjach „Do zlecenia”): licznik z backendu
 *   (`lead.readiness` — front braków NIE liczy), braki z edycją w miejscu
 *   (`ReadinessField`, zapis od razu), spełnione wymagania jako ciche wiersze
 *   z wartością, wymagania „na później” zwinięte w jedną linię.
 * — PAS INFORMACJI: jedyne miejsce na ostrzeżenia tej karty (gnicie, zaległe,
 *   prośba o projekt, skutki wygranej, wygrana bez zlecenia).
 * Wygrana / przegrana: panel zwija się do jednej linii podsumowania.
 *
 * Sygnatura z kontraktu: `{ lead, canEdit, onChanged }` — aktywności, projekty
 * i okna (wydarzenie, edycja szansy, arkusz braków) komponent trzyma sam.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  CalendarPlus,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Info,
  Lightbulb,
  Loader2,
  MapPin,
  Phone,
  Trophy,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { leadProjectsApi, type CalendarEvent, type LeadDetail, type LeadProjectRequest, type LeadStage, type ReadinessItem } from "@/lib/api";
import { EVENT_TYPE_META, parseLocal, parseTimestamp, pluralPl, toDateStr } from "@/lib/calendar-labels";
import { LEAD_SERVICE_META, LEAD_STAGE_META } from "@/lib/sales-labels";
import { STAGE_INDEX } from "@/lib/leadReadiness";
import { formatNIP } from "@/lib/nip";
import { cn, formatDate, installationTypeLabels, joinAddress } from "@/lib/utils";
import { markActivityDone, moveActivityToDay, type ActivityGroup } from "./ActivityList";
import { LeadDialog } from "./LeadDialog";
import { ReadinessField } from "./ReadinessField";
import { pickNextStep, useLeadEventDialog, useLeadEvents } from "./LeadHistory";
import { useLeadStageMove } from "./useLeadStageMove";

// ---------------------------------------------------------------------------
// Daty po ludzku
// ---------------------------------------------------------------------------

const WD = ["niedz.", "pon.", "wt.", "śr.", "czw.", "pt.", "sob."];
const MONTHS_GEN = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];
const pad = (n: number) => String(n).padStart(2, "0");

/** „pon. 30 listopada, 10:00” (all-day bez godziny). */
function longTerm(ev: CalendarEvent): string {
  const d = parseLocal(ev.startAt);
  const day = `${WD[d.getDay()]} ${d.getDate()} ${MONTHS_GEN[d.getMonth()]}`;
  return ev.allDay ? day : `${day}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Różnica w dniach kalendarzowych: dzień wydarzenia − dziś. */
function dayDiff(v: string, now = new Date()): number {
  const a = parseLocal(toDateStr(parseLocal(v))).getTime();
  const b = parseLocal(toDateStr(now)).getTime();
  return Math.round((a - b) / 86_400_000);
}

function dniPl(n: number): string {
  return n === 1 ? "1 dzień" : `${n} dni`;
}

/** „1 pole / 2 pola / 5 pól”. */
function polaPl(n: number): string {
  const f = new Intl.PluralRules("pl-PL").select(n);
  return `${n} ${f === "one" ? "pole" : f === "few" ? "pola" : "pól"}`;
}

function relTerm(ev: CalendarEvent, group: ActivityGroup): string {
  const n = dayDiff(ev.startAt);
  if (group === "overdue") {
    const d = parseLocal(ev.startAt);
    return n === 0 ? "zaległe od dziś" : `zaległe od ${pad(d.getDate())}.${pad(d.getMonth() + 1)} · ${dniPl(-n)}`;
  }
  if (n <= 0) return "dziś";
  if (n === 1) return "jutro";
  return `za ${n} dni`;
}

function addDays(base: Date, n: number): string {
  const d = new Date(base);
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}

// ---------------------------------------------------------------------------
// Wymagania: etykiety i wartości spełnionych (tylko do wyświetlenia)
// ---------------------------------------------------------------------------

/**
 * Wartość pola, które bramka już uznała za spełnione — tylko podpis do cichego
 * wiersza. Czy wymaganie jest spełnione, mówi WYŁĄCZNIE backend (`missing`);
 * tu dobieramy, co pokazać obok etykiety.
 */
function bestContact(lead: LeadDetail) {
  const named = lead.contacts.filter((c) => c.firstName || c.lastName);
  return named.find((c) => c.isPrimary && (c.phone || c.email)) ?? named.find((c) => c.phone || c.email) ?? named[0] ?? null;
}
const personName = (c: { firstName?: string | null; lastName?: string | null }) => `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim();

interface ReqRow {
  key: string;
  label: string;
  value: string | null;
}

/** Własne wymagania etapu docelowego (lustro `stageChecks` z backendu, tylko podpisy). */
function ownRequirements(lead: LeadDetail, target: LeadStage): ReqRow[] {
  const c = bestContact(lead);
  const kind = lead.kind ?? "nowy_obiekt";
  const addr = joinAddress(lead.address, lead.city) || (lead.object ? joinAddress(lead.object.address, lead.object.city) : "");
  switch (target) {
    case "nowy":
      return [
        { key: "client", label: "Klient (NIP)", value: lead.contractorName ?? (lead.prospectNip ? `NIP ${formatNIP(lead.prospectNip)}` : null) },
        { key: "clientPhoneOrEmail", label: "Telefon lub e-mail klienta", value: lead.prospectPhone ?? lead.prospectEmail ?? c?.phone ?? c?.email ?? null },
      ];
    case "kontakt":
      return [
        { key: "contact", label: "Osoba kontaktowa", value: c ? [personName(c), c.phone ?? c.email].filter(Boolean).join(", ") : null },
        { key: "services", label: "Usługi", value: lead.services.map((s) => LEAD_SERVICE_META[s]?.label ?? s).join(", ") || null },
      ];
    case "wizja":
      if (kind === "rozbudowa" && lead.objectId == null) return [{ key: "objectId", label: "Obiekt z kartoteki", value: null }];
      if (lead.objectId != null) return [{ key: "objectPin", label: "Adres albo pinezka obiektu", value: addr || (lead.mapsUrl ? "pinezka" : null) }];
      return [
        { key: "objectKind", label: "Rodzaj obiektu", value: lead.objectKind ?? null },
        { key: "objectPin", label: "Pinezka albo adres obiektu", value: addr || (lead.mapsUrl ? "pinezka na mapie" : null) },
        { key: "installationType", label: "Typ instalacji", value: lead.installationType ? installationTypeLabels[lead.installationType] ?? lead.installationType : null },
      ];
    case "oferta": {
      // Paczka D: wybrana oferta (CRM albo V-Tools) — ta sama reguła co backend.
      const o = lead.offers.find((x) => x.status === "sent") ?? lead.offers[0];
      const vt = lead.externalOffers?.[0];
      return [{ key: "offer", label: "Oferta przy szansie", value: lead.chosenOffer?.label ?? o?.number ?? vt?.label ?? null }];
    }
    case "wygrany": {
      const o = lead.offers.find((x) => x.status === "sent") ?? lead.offers.find((x) => x.status === "draft") ?? null;
      const rows: ReqRow[] = [{ key: "offer", label: "Oferta", value: lead.chosenOffer?.label ?? o?.number ?? null }];
      if (kind === "odnowienie") {
        rows.push({ key: "serviceStartDate", label: "Od kiedy nowe warunki", value: lead.serviceStartDate ? formatDate(lead.serviceStartDate) : null });
        rows.push({ key: "contractMonths", label: "Długość umowy", value: lead.contractMonths ? `${lead.contractMonths} mies.` : null });
        return rows;
      }
      const site = lead.siteContactId != null ? lead.contacts.find((x) => x.id === lead.siteContactId) : null;
      rows.push({ key: "serviceStartDate", label: "Start usługi", value: lead.serviceStartDate ? formatDate(lead.serviceStartDate) : null });
      if (lead.services.includes("kamery")) rows.push({ key: "cameraCount", label: "Liczba kamer", value: lead.cameraCount != null ? String(lead.cameraCount) : null });
      rows.push({ key: "contractMonths", label: "Długość umowy", value: lead.contractMonths ? `${lead.contractMonths} mies.` : null });
      rows.push({
        key: "siteContact",
        label: "Kontakt na obiekcie",
        value: site ? [personName(site), site.phone].filter(Boolean).join(", ") : c?.phone ? [personName(c), c.phone].filter(Boolean).join(", ") : lead.siteContactName ?? null,
      });
      rows.push({ key: "invoiceEmail", label: "E-mail do faktur", value: lead.invoiceEmail ?? c?.email ?? lead.prospectEmail ?? null });
      return rows;
    }
    default:
      return [];
  }
}

/** Pozycje „do zlecenia” do uzupełnienia z wyprzedzeniem (zwinięta linia na wcześniejszych etapach). */
function laterItems(lead: LeadDetail): ReadinessItem[] {
  return ownRequirements(lead, "wygrany")
    .filter((r) => r.key !== "offer" && r.value == null)
    .map((r) => ({ key: r.key, label: r.label, stage: "wygrany" as LeadStage, where: "szansa" as const, field: r.key === "siteContact" ? "siteContactId" : r.key }));
}

// ---------------------------------------------------------------------------
// Komponent
// ---------------------------------------------------------------------------

export function LeadNowPanel({
  lead,
  canEdit,
  onChanged,
  onAddExternalOffer,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onChanged: () => void;
  /** Paczka D: „Mam ofertę z V-Tools” przy braku oferty (okno trzyma strona). Brak = wyłącznik. */
  onAddExternalOffer?: () => void;
}) {
  const navigate = useNavigate();
  const { buckets, loading, refresh } = useLeadEvents(lead);
  const changed = () => {
    void refresh();
    onChanged();
  };
  const dlg = useLeadEventDialog(lead, canEdit, changed);
  const [editOpen, setEditOpen] = useState(false);
  const newOffer = () => navigate(`/handlowy/leady/${lead.id}/oferta/nowa`);
  const onAction = (kind: "createOffer" | "edit") => (kind === "createOffer" ? newOffer() : setEditOpen(true));
  const stageMove = useLeadStageMove({
    detail: lead,
    onChanged: () => onChanged(),
    // Panel przenosi tylko na otwarte etapy; wygraną i przegraną prowadzi nagłówek karty.
    onWin: () => undefined,
    onLost: () => undefined,
    onAction: (_l, kind) => onAction(kind),
  });

  // Prośba o projekt (pas informacji) — jedno lekkie zapytanie, odświeżane z kartą.
  const [projectReq, setRequest] = useState<LeadProjectRequest | null>(null);
  useEffect(() => {
    let alive = true;
    if (lead.stage === "wygrany" || lead.stage === "przegrany") return;
    leadProjectsApi
      .list(lead.id)
      .then((r) => alive && setRequest(r.data?.request ?? null))
      .catch(() => alive && setRequest(null));
    return () => {
      alive = false;
    };
  }, [lead]);

  const next = pickNextStep(buckets);
  const closed = lead.stage === "wygrany" || lead.stage === "przegrany";
  const request = closed ? null : projectReq;

  /** Telefon „do klienta” — ta sama kolejność co nagłówek karty (K1). */
  const phone = useMemo(() => {
    const withPhone = lead.contacts.filter((c) => c.phone);
    const own = withPhone.filter((c) => c.leadId === lead.id);
    const site = lead.siteContactId != null ? withPhone.find((c) => c.id === lead.siteContactId) : undefined;
    return (own.find((c) => c.isPrimary) ?? own[0] ?? site)?.phone ?? lead.prospectPhone ?? (withPhone.find((c) => c.isPrimary) ?? withPhone[0])?.phone ?? null;
  }, [lead]);

  // --- pas informacji ---
  const notes: { key: string; tone: "red" | "amber" | "info"; icon: typeof Info; text: ReactNode }[] = [];
  if (lead.stage === "wygrany" && lead.orderId == null && lead.kind !== "odnowienie") {
    notes.push({ key: "resume", tone: "amber", icon: Trophy, text: "Szansa wygrana, ale zlecenie nie powstało — „Dokończ zlecenie” wypełni je z oferty i szansy." });
  }
  if (!closed && buckets.overdue.length > 1) {
    notes.push({ key: "overdue", tone: "red", icon: AlertTriangle, text: `${pluralPl(buckets.overdue.length, "zaległa aktywność", "zaległe aktywności", "zaległych aktywności")} — najstarsza wyżej, pozostałe w Historii.` });
  }
  if (!closed && lead.rotting && lead.rotReason === "idle") {
    notes.push({ key: "rot", tone: "amber", icon: Clock, text: "Długo bez kontaktu z klientem — czas się odezwać." });
  }
  if (!closed && request && request.status === "pending") {
    const since = Math.max(0, -dayDiff(toDateStr(parseTimestamp(request.createdAt))));
    notes.push({
      key: "request",
      tone: "info",
      icon: Wrench,
      text: (
        <>
          Prośba do technika o projekt CCTV czeka {since === 0 ? "od dziś" : `od ${dniPl(since)}`}
          {request.dueDate ? `, termin ${formatDate(request.dueDate)}` : ""}.{" "}
          <button
            type="button"
            className="font-medium underline underline-offset-2 hover:text-foreground"
            onClick={() => document.querySelector('[data-testid="lead-project"]')?.scrollIntoView({ behavior: "smooth", block: "center" })}
          >
            Pokaż
          </button>
        </>
      ),
    });
  }
  const r = lead.readiness ?? null;
  const vtOpen = (lead.externalOffers ?? []).filter((o) => o.status !== "rejected");
  const sentOffer = lead.offers.find((o) => o.status === "sent") ?? vtOpen[0] ?? null;
  if (!closed && (r?.nextStage === "wygrany" || (lead.stage === "oferta" && sentOffer))) {
    if (lead.kind === "odnowienie") {
      notes.push({ key: "win", tone: "info", icon: Info, text: "Odnowienie nie tworzy zlecenia — wygrana zapisze nowe warunki prosto na obiekcie." });
    } else {
      const open = lead.offers.filter((o) => o.status === "draft" || o.status === "sent").length + vtOpen.length;
      const parts = [
        open > 1 ? `pozostałe otwarte oferty (${open - 1}) zamkną się same` : null,
        !lead.contractorId ? "klient trafi do kartoteki" : null,
        lead.objectId == null ? `obiekt „${lead.plannedObjectName || lead.title}” powstanie razem ze zleceniem` : null,
      ].filter(Boolean);
      if (parts.length) notes.push({ key: "win", tone: "info", icon: Info, text: `Przy wygranej ${parts.join(", ")}.` });
    }
  }

  const strip =
    notes.length > 0 ? (
      <ul className="divide-y border-t bg-muted/30 text-sm" data-testid="lead-now-notes">
        {notes.map((n) => (
          <li key={n.key} className="flex items-start gap-2 px-4 py-2" data-testid={`lead-now-note-${n.key}`}>
            {n.tone === "red" ? (
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-destructive" aria-hidden />
            ) : n.tone === "amber" ? (
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden />
            ) : (
              <n.icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            {/* `lead-rotting` — ID z listy audytu (testy/skrypty), na treści komunikatu o ciszy. */}
            <span className="min-w-0" data-testid={n.key === "rot" ? "lead-rotting" : undefined}>
              {n.text}
            </span>
          </li>
        ))}
      </ul>
    ) : null;

  /*
   * Stany zamknięte: panel zwija się do minimum. Datę, powód i notatkę przegranej
   * oraz zlecenie wygranej pokazuje rząd faktów nagłówka (Paczka A) — tu zostaje
   * tylko pas informacji (np. „zlecenie nie powstało”), a bez niego nic.
   */
  if (closed) {
    if (!strip) return null;
    return (
      <Card className="overflow-hidden [&>ul]:border-t-0" data-testid="lead-now-panel" data-state={lead.stage}>
        {strip}
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden" data-testid="lead-now-panel" data-state="open">
      <div className="grid md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        {/* --- LEWA: następny krok --- */}
        <section className="min-w-0 space-y-2 p-4" aria-label="Następny krok" data-testid="lead-now-next">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <Clock className="h-3.5 w-3.5" aria-hidden /> Następny krok
          </p>
          {loading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Sprawdzam terminy…
            </p>
          ) : next ? (
            <NextStep
              ev={next.ev}
              group={next.group}
              phone={next.ev.contactPhone ?? phone}
              canEdit={canEdit}
              onOpen={() => dlg.openEvent(next.ev)}
              onChanged={changed}
            />
          ) : (
            <div className="space-y-2" data-testid="lead-no-next">
              <p className="flex items-center gap-2 text-base font-semibold">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-destructive" aria-hidden />
                Brak następnego kroku
              </p>
              <p className="text-xs text-muted-foreground">Każda otwarta szansa ma mieć zaplanowany krok.</p>
              {canEdit && (
                <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => dlg.plan()} data-testid="lead-plan-next">
                  <CalendarPlus className="mr-1.5 h-4 w-4" /> Zaplanuj
                </Button>
              )}
            </div>
          )}
        </section>

        {/* --- PRAWA: braki do następnego etapu --- */}
        <section className="min-w-0 border-t p-4 md:border-l md:border-t-0" aria-label="Wymagania etapu">
          <Readiness
            lead={lead}
            canEdit={canEdit}
            onChanged={onChanged}
            onAction={onAction}
            onAdvance={(s) => void stageMove.move(lead, s)}
            busy={stageMove.busy}
            onAddExternalOffer={onAddExternalOffer}
          />
          {stageMove.error && (
            <p className="mt-2 text-xs text-destructive" role="alert">
              {stageMove.error}
            </p>
          )}
        </section>
      </div>
      {strip}

      {dlg.dialog}
      {stageMove.sheet}
      {editOpen && <LeadDialog open mode="edit" lead={lead} onClose={() => setEditOpen(false)} onSaved={() => onChanged()} />}
    </Card>
  );
}

// ---------------------------------------------------------------------------

/** „Telefon: …” — bez prefiksu, gdy tytuł już zaczyna się od nazwy typu („Telefon — czy oferta dotarła”). */
function typedTitle(label: string | undefined, title: string): string {
  if (!label) return title;
  const t = title.trim();
  return t.toLocaleLowerCase("pl").startsWith(label.toLocaleLowerCase("pl")) ? t : `${label}: ${t}`;
}

function NextStep({
  ev,
  group,
  phone,
  canEdit,
  onOpen,
  onChanged,
}: {
  ev: CalendarEvent;
  group: ActivityGroup;
  phone: string | null;
  canEdit: boolean;
  onOpen: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const overdue = group === "overdue";
  const meta = EVENT_TYPE_META[ev.type];

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    setMenu(false);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Nie udało się zapisać zmiany.");
    } finally {
      setBusy(null);
    }
  };

  // Przełożenie liczymy od dziś, gdy krok jest zaległy (inaczej „jutro” byłoby dalej w przeszłości).
  const base = overdue || dayDiff(ev.startAt) < 0 ? new Date() : parseLocal(ev.startAt);
  const options: { key: string; label: string; day: string }[] = [
    { key: "1d", label: overdue ? "Na jutro" : "O 1 dzień", day: addDays(base, 1) },
    { key: "2d", label: overdue ? "Na pojutrze" : "O 2 dni", day: addDays(base, 2) },
    { key: "7d", label: overdue ? "Za tydzień" : "O tydzień", day: addDays(base, 7) },
  ];
  const short = (day: string) => {
    const d = parseLocal(day);
    return `${WD[d.getDay()]} ${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
  };

  return (
    <div className="space-y-2" data-testid={`lead-next-row-${ev.id}`} data-overdue={overdue ? "1" : undefined}>
      <button
        type="button"
        onClick={onOpen}
        className="block text-left text-base font-semibold leading-snug hover:underline md:text-[17px]"
        data-testid={`lead-next-open-${ev.id}`}
      >
        {typedTitle(meta?.label, ev.title)}
      </button>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <span className={cn("font-semibold", overdue && "text-destructive")}>{longTerm(ev)}</span>
        <span className={cn("text-xs", overdue ? "font-medium text-destructive" : "text-muted-foreground")} data-testid="lead-next-when">
          {overdue && <AlertTriangle className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden />}
          {relTerm(ev, group)}
        </span>
        {phone && (
          <a href={`tel:${phone.replace(/\s+/g, "")}`} className="inline-flex min-h-[32px] items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
            <Phone className="h-3 w-3" aria-hidden /> {phone}
          </a>
        )}
        {ev.location && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <MapPin className="h-3 w-3" aria-hidden /> {ev.location}
          </span>
        )}
      </p>
      {canEdit && ev.status !== "done" && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <Button
            size="sm"
            variant="outline"
            className="h-10 md:h-8"
            disabled={!!busy}
            onClick={() => void run("done", () => markActivityDone(ev))}
            data-testid={`lead-next-done-${ev.id}`}
          >
            {busy === "done" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}
            Zrobione
          </Button>
          <div className="relative" ref={menuRef}>
            <Button
              size="sm"
              variant="ghost"
              className="h-10 md:h-8"
              disabled={!!busy}
              aria-expanded={menu}
              aria-haspopup="menu"
              onClick={() => setMenu((m) => !m)}
              data-testid={`lead-next-postpone-${ev.id}`}
            >
              {busy === "move" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Przełóż <ChevronDown className="ml-1 h-3.5 w-3.5" />
            </Button>
            {menu && (
              <div role="menu" className="absolute left-0 top-full z-30 mt-1 w-56 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md" data-testid="lead-next-postpone-menu">
                {options.map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    role="menuitem"
                    className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded px-2 text-left hover:bg-muted md:min-h-[32px]"
                    onClick={() => void run("move", () => moveActivityToDay(ev, o.day))}
                    data-testid={`lead-next-postpone-${o.key}`}
                  >
                    {o.label}
                    <span className="text-xs tabular-nums text-muted-foreground">{short(o.day)}</span>
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  className="flex min-h-[44px] w-full items-center rounded px-2 text-left hover:bg-muted md:min-h-[32px]"
                  onClick={() => {
                    setMenu(false);
                    onOpen();
                  }}
                  data-testid="lead-next-postpone-pick"
                >
                  Inny termin…
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Readiness({
  lead,
  canEdit,
  onChanged,
  onAction,
  onAdvance,
  busy,
  onAddExternalOffer,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onChanged: () => void;
  onAction: (kind: "createOffer" | "edit") => void;
  onAdvance: (s: LeadStage) => void;
  busy: boolean;
  onAddExternalOffer?: () => void;
}) {
  const r = lead.readiness ?? null;
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const [fillOpen, setFillOpen] = useState(false);
  const [laterOpen, setLaterOpen] = useState(false);
  const [hintsOpen, setHintsOpen] = useState(false);
  // Nowe `readiness` z backendu zastępuje lokalne lustro zapisanych pól (jak w LeadNextPanel).
  const stamp = `${lead.updatedAt}|${r?.missing.map((m) => m.key).join(",") ?? ""}`;
  const [prevStamp, setPrevStamp] = useState(stamp);
  if (prevStamp !== stamp) {
    setPrevStamp(stamp);
    setSavedKeys(new Set());
  }

  if (!r || !r.nextStage) {
    return <p className="text-sm text-muted-foreground">Brak danych o gotowości etapu.</p>;
  }

  const next = r.nextStage;
  const toWin = next === "wygrany";
  const nextLabel = LEAD_STAGE_META[next]?.label ?? next;
  const missing = r.missing;
  const open = missing.filter((m) => !savedKeys.has(m.key));
  const complete = open.length === 0;
  const missingKeys = new Set(missing.map((m) => m.key));
  const contactMissing = missing.some((m) => m.where === "kontakt");
  // Ciche wiersze: wymagania bieżącego i następnego etapu (wcześniejsze są za nami);
  // przed wygraną — tylko lista „do zlecenia”.
  const shownStages: LeadStage[] = toWin ? ["wygrany"] : lead.stage === next ? [next] : [lead.stage, next];
  const satisfied = shownStages.flatMap((s) => ownRequirements(lead, s)).filter(
    (row) => !missingKeys.has(row.key) && !(row.key === "contact" && contactMissing) && row.value != null
  );
  const hints = r.hints ?? [];
  /*
   * K10 (test 2026-11-28): licznik „n z m” liczy WIERSZE, które widać (braki + spełnione),
   * a nie `r.total` z backendu — tamten liczy wymagania inaczej niż lista i mianownik
   * skakał w trakcie uzupełniania („1 z 4” → „5 z 5” przy czterech wierszach).
   */
  const shownDone = satisfied.length + (missing.length - open.length);
  const shownTotal = shownDone + open.length;
  const shownPct = shownTotal > 0 ? Math.round((shownDone / shownTotal) * 100) : 100;

  // Wymagania „na później” (do zlecenia), zanim szansa dojdzie do negocjacji.
  const laterCount = toWin ? 0 : Math.max(0, (r.blocked?.wygrany ?? 0) - missing.filter((m) => m.key !== "offer").length);
  const later = toWin ? [] : laterItems(lead);

  const jump =
    complete && r.maxStage && r.maxStage !== "wygrany" && r.maxStage !== "przegrany" && STAGE_INDEX[r.maxStage] > STAGE_INDEX[next] ? r.maxStage : null;
  const advanceTo = jump ?? next;

  const markSaved = (key: string) => {
    setSavedKeys((s) => new Set(s).add(key));
    onChanged();
  };

  return (
    <div className="space-y-2.5" data-testid="lead-next-panel" data-slot="lead-co-dalej">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {toWin ? "Do zlecenia" : `Do etapu „${nextLabel}”`}
        </p>
        <span className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground" data-testid="lead-next-progress">
          {shownDone} z {shownTotal}
          <span className="relative h-1.5 w-20 overflow-hidden rounded-full bg-muted" aria-hidden>
            <span className={cn("absolute inset-y-0 left-0 rounded-full", complete ? "bg-emerald-500" : "bg-primary")} style={{ width: `${shownPct}%` }} />
          </span>
        </span>
      </div>

      {complete && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-emerald-700 dark:text-emerald-400" data-testid="lead-next-complete">
          <Check className="h-4 w-4" />
          {toWin ? "Komplet do zlecenia." : `Komplet do „${LEAD_STAGE_META[advanceTo]?.label ?? advanceTo}”.`}
          {!toWin && canEdit && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onAdvance(advanceTo)}
              className="inline-flex min-h-[40px] items-center gap-1 font-medium text-primary hover:underline disabled:opacity-50 md:min-h-0"
              data-testid="lead-next-main"
            >
              Przejdź dalej <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </p>
      )}
      {!complete && (
        <p className="sr-only" data-testid="lead-next-summary">
          Brakuje {open.length}
        </p>
      )}

      {/* Braki: telefon — lista + „Uzupełnij (n)” rozwija edycję; desktop — edycja od razu. */}
      {missing.length > 0 && (
        <ul className="space-y-2.5" data-testid="lead-next-list">
          {missing.map((m) => {
            const ok = savedKeys.has(m.key);
            return (
              <li key={`${m.key}-${m.contactId ?? ""}`} className="space-y-1.5" data-testid={`lead-next-item-${m.key}`}>
                <p className="flex items-start gap-2 text-sm">
                  {ok ? (
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden />
                  ) : (
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-destructive" aria-hidden />
                  )}
                  <span className="min-w-0">
                    <span className={cn("font-semibold", ok && "text-muted-foreground line-through")}>{m.label}</span>
                    {m.hint && <span className="ml-2 text-xs text-muted-foreground">{m.hint}</span>}
                  </span>
                </p>
                {canEdit && !ok && (
                  <div className={cn("pl-4", !fillOpen && "hidden md:block")}>
                    <div className="max-w-md">
                      <ReadinessField item={m} lead={lead} mode="instant" onSaved={() => markSaved(m.key)} onAction={onAction} />
                    </div>
                  </div>
                )}
                {/* Paczka D: ofertowanie w CRM ma alternatywę — oferta zrobiona w V-Tools (widoczne też na telefonie,
                    gdzie „Zrób ofertę” jest w dolnym pasku). */}
                {canEdit && !ok && m.key === "offer" && onAddExternalOffer && (
                  <p className="pl-4">
                    <button
                      type="button"
                      onClick={onAddExternalOffer}
                      className="inline-flex min-h-[40px] items-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground md:min-h-0"
                      data-testid="lead-now-vtools"
                    >
                      Mam już ofertę z V-Tools — wpisz numer i kwoty
                    </button>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && open.length > 0 && !fillOpen && !open.every((m) => m.key === "offer" || m.action?.kind === "createOffer") && (
        <Button size="sm" variant="outline" className="h-11 w-full md:hidden" onClick={() => setFillOpen(true)} data-testid="lead-next-fill">
          Uzupełnij ({open.length})
        </Button>
      )}

      {/* Spełnione — ciche wiersze z wartością. */}
      {satisfied.length > 0 && (
        <ul className="space-y-1" data-testid="lead-next-done-list">
          {satisfied.map((s) => (
            <li key={s.key} className="flex items-baseline gap-2 text-sm" data-testid={`lead-next-ok-${s.key}`}>
              <span className="h-2 w-2 shrink-0 self-center rounded-full bg-emerald-500" aria-hidden />
              <span className="text-muted-foreground">{s.label}</span>
              <span className="ml-auto min-w-0 truncate text-right" title={s.value ?? undefined}>
                {s.value}
              </span>
            </li>
          ))}
        </ul>
      )}

      {toWin && canEdit && (
        <p className="text-xs text-muted-foreground" data-testid="lead-next-win-hint">
          {complete ? "Wszystko gotowe — " : "Te pola uzupełnisz też w arkuszu — "}
          „{lead.kind === "odnowienie" ? "Wygrana — zmień warunki" : "Wygrana — utwórz zlecenie"}” (główny przycisk karty).
        </p>
      )}

      {/* Później, do zlecenia — zwinięte. */}
      {laterCount > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setLaterOpen((o) => !o)}
            className="flex min-h-[40px] items-center gap-1.5 text-left text-xs text-muted-foreground hover:text-foreground md:min-h-0"
            aria-expanded={laterOpen}
            data-testid="lead-next-later-toggle"
          >
            {laterOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            Później, do zlecenia: {polaPl(laterCount)} — część uzupełni się z oferty
          </button>
          {laterOpen && (
            <ul className="mt-2 space-y-2.5 pl-5" data-testid="lead-next-later-list">
              {later.length === 0 && <li className="text-xs text-muted-foreground">Uzupełnisz je po drodze, w kolejnych etapach.</li>}
              {later.map((it) => (
                <li key={it.key} className="space-y-1">
                  <p className="text-sm">{it.label}</p>
                  {canEdit && (
                    <div className="max-w-md">
                      <ReadinessField item={it} lead={lead} mode="instant" onSaved={() => onChanged()} onAction={onAction} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {hints.length > 0 && (
        <div>
          <button
            type="button"
            className="flex min-h-[40px] items-center gap-1.5 text-left text-xs text-muted-foreground hover:text-foreground md:min-h-0"
            onClick={() => setHintsOpen((o) => !o)}
            aria-expanded={hintsOpen}
            data-testid="lead-next-hints-toggle"
          >
            {hintsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <Lightbulb className="h-3.5 w-3.5" /> Warto uzupełnić ({hints.length}) — nie blokuje
          </button>
          {hintsOpen && (
            <ul className="mt-2 space-y-2.5 pl-5">
              {hints.map((h) => (
                <li key={h.key} className="space-y-1">
                  <p className="text-sm">{h.label}</p>
                  {h.hint && <p className="text-[11px] text-muted-foreground">{h.hint}</p>}
                  {canEdit && (
                    <div className="max-w-md">
                      <ReadinessField item={h} lead={lead} mode="instant" onSaved={() => onChanged()} onAction={onAction} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export default LeadNowPanel;
