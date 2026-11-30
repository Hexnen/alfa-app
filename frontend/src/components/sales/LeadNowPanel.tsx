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
  NotebookPen,
  Phone,
  Trophy,
  Wrench,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { tip } from "@/components/ui/tooltip";
import { leadProjectsApi, type CalendarEvent, type LeadDetail, type LeadProjectRequest, type LeadStage, type ReadinessItem } from "@/lib/api";
import { EVENT_TYPE_META, parseLocal, parseTimestamp, pluralPl, toDateStr } from "@/lib/calendar-labels";
import { STAGE_GUIDE } from "./LeadHeader";
import { LEAD_SERVICE_META, LEAD_STAGE_META } from "@/lib/sales-labels";
import { STAGE_INDEX } from "@/lib/leadReadiness";
import { formatNIP } from "@/lib/nip";
import { serviceLabel } from "@/lib/serviceRegistry";
import { cn, formatDate, installationTypeLabels, joinAddress } from "@/lib/utils";
import { cancelActivity, markActivityDone, moveActivityToDay, type ActivityGroup } from "./ActivityList";
import { LeadDialog } from "./LeadDialog";
import { ReadinessField } from "./ReadinessField";
import { Composer, isLiveLeadEvent, pickNextStep, useLeadEventDialog, useLeadEvents } from "./LeadHistory";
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

/** T6: oferta-szkic w wierszu „Oferta” mówi wprost, że klient jej nie dostał. */
function offerValue(lead: LeadDetail, fallback: string | null, fallbackStatus?: string): string | null {
  const chosen = lead.chosenOffer ?? null;
  const label = chosen?.label ?? fallback;
  const status = chosen ? chosen.status : fallbackStatus;
  if (!label) return null;
  return status === "draft" ? `${label} — szkic, niewysłana` : label;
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
        { key: "services", label: "Usługi", value: lead.services.map((s) => LEAD_SERVICE_META[s]?.label ?? serviceLabel(s)).join(", ") || null },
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
      return [{ key: "offer", label: "Oferta przy szansie", value: offerValue(lead, o?.number ?? vt?.label ?? null, o?.status) }];
    }
    case "wygrany": {
      const o = lead.offers.find((x) => x.status === "sent") ?? lead.offers.find((x) => x.status === "draft") ?? null;
      const rows: ReqRow[] = [{ key: "offer", label: "Oferta", value: offerValue(lead, o?.number ?? null, o?.status) }];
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
  const out: ReadinessItem[] = ownRequirements(lead, "wygrany")
    .filter((r) => r.key !== "offer" && r.value == null)
    .map((r) => ({ key: r.key, label: r.label, stage: "wygrany" as LeadStage, where: "szansa" as const, field: r.key === "siteContact" ? "siteContactId" : r.key }));
  if (lead.kind === "odnowienie") return out;
  // T8 (test 2026-11-28): to, czego zażąda arkusz wygranej, a lustro wyżej nie zna (backend: `stageChecks` „wygrany”).
  if (lead.objectId == null && !/[\p{L}\p{N}]/u.test(lead.address ?? "")) {
    out.push({ key: "objectAddress", label: "Adres obiektu (ulica i numer albo miejscowość)", stage: "wygrany", where: "szansa", field: "address" });
  }
  const c = bestContact(lead);
  if (!c?.email && !lead.prospectEmail) {
    out.push({ key: "requesterEmail", label: "E-mail osoby zlecającej", stage: "wygrany", where: "kontakt", field: "email", contactId: c?.id ?? null });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Komponent
// ---------------------------------------------------------------------------

export function LeadNowPanel({
  lead,
  canEdit,
  onChanged,
  onAddExternalOffer,
  onWin,
  notice,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onChanged: () => void;
  /** Paczka D: „Mam ofertę z V-Tools” przy braku oferty (okno trzyma strona). Brak = wyłącznik. */
  onAddExternalOffer?: () => void;
  /** Układ v2: „Wygrana — utwórz zlecenie” z ostatniego kroku listy (ten sam arkusz co akcja główna). */
  onWin?: () => void;
  /** T11: potwierdzenie z akcji strony (np. „Umów wizję” w nagłówku) — nowy `nonce` = nowy pasek. */
  notice?: { text: string; nonce: number } | null;
}) {
  const navigate = useNavigate();
  const { buckets, events, loading, refresh } = useLeadEvents(lead);
  /** Układ v2: krótkie potwierdzenie „co się zmieniło i co dalej” po wykonaniu kroku. */
  const [flash, setFlash] = useState<string | null>(null);
  const changed = (msg?: string) => {
    void refresh();
    onChanged();
    if (msg) setFlash(msg);
  };
  // T11: zaplanowanie z panelu (okno „nowa aktywność”) kończy się tym samym potwierdzeniem co inne kroki.
  const planning = useRef(false);
  const dlg = useLeadEventDialog(lead, canEdit, () => {
    const planned = planning.current;
    planning.current = false;
    changed(planned ? PLANNED_MSG : undefined);
  });
  const planStep: typeof dlg.plan = (extra) => {
    planning.current = true;
    dlg.plan(extra);
  };
  const [seenNotice, setSeenNotice] = useState(notice?.nonce ?? 0);
  if (notice && notice.nonce !== seenNotice) {
    setSeenNotice(notice.nonce);
    setFlash(notice.text);
  }
  const [editOpen, setEditOpen] = useState(false);
  const [plannedOpen, setPlannedOpen] = useState(false);
  /** T11: długa lista „Kolejne zaplanowane” pokazuje najpierw kilka pozycji (dawne K7 w nowym miejscu). */
  const [plannedAll, setPlannedAll] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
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

  // Zmiana etapu (z panelu, paska etapu albo „Przenieś do…”) — potwierdzenie z opisem nowego etapu.
  const [seenStage, setSeenStage] = useState(lead.stage);
  if (seenStage !== lead.stage) {
    setSeenStage(lead.stage);
    setFlash(`Szansa jest teraz na etapie „${LEAD_STAGE_META[lead.stage]?.label ?? lead.stage}”. ${STAGE_GUIDE[lead.stage].what}`);
  }
  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 9000);
    return () => window.clearTimeout(t);
  }, [flash]);

  // Prośba o projekt (pas informacji) i liczba projektów (krok „projekt kamer”) — jedno lekkie zapytanie.
  const [projectReq, setRequest] = useState<LeadProjectRequest | null>(null);
  const [projectCount, setProjectCount] = useState(0);
  useEffect(() => {
    let alive = true;
    if (lead.stage === "wygrany" || lead.stage === "przegrany") return;
    leadProjectsApi
      .list(lead.id)
      .then((r) => {
        if (!alive) return;
        setRequest(r.data?.request ?? null);
        setProjectCount(r.data?.projects.length ?? 0);
      })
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

  /** Kolejne zaplanowane (poza „Następnym krokiem”) — osiągalne bez rozwijania Historii. */
  const others = useMemo(() => {
    const rows: { ev: CalendarEvent; group: ActivityGroup }[] = [
      ...buckets.overdue.map((ev) => ({ ev, group: "overdue" as const })),
      ...buckets.today.map((ev) => ({ ev, group: "today" as const })),
      ...buckets.upcoming.map((ev) => ({ ev, group: "upcoming" as const })),
    ];
    return rows.filter((r) => r.ev.id !== next?.ev.id);
  }, [buckets, next?.ev.id]);

  // --- pas informacji ---
  const notes: { key: string; tone: "red" | "amber" | "info"; icon: typeof Info; text: ReactNode }[] = [];
  if (lead.stage === "wygrany" && lead.orderId == null && lead.kind !== "odnowienie") {
    notes.push({ key: "resume", tone: "amber", icon: Trophy, text: "Szansa wygrana, ale zlecenie nie powstało — „Dokończ zlecenie” wypełni je z oferty i szansy." });
  }
  if (!closed && buckets.overdue.length > 1) {
    notes.push({
      key: "overdue",
      tone: "red",
      icon: AlertTriangle,
      text: `${pluralPl(buckets.overdue.length, "zaległa aktywność", "zaległe aktywności", "zaległych aktywności")} — najstarsza wyżej, pozostałe pod „Kolejne zaplanowane”.`,
    });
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
        "powstanie zlecenie dla biura",
        open > 1 ? `pozostałe otwarte oferty (${open - 1}) zamkną się same` : null,
        !lead.contractorId ? "klient trafi do kartoteki" : null,
        lead.objectId == null ? `obiekt „${lead.plannedObjectName || lead.title}” trafi do kartoteki` : null,
      ].filter(Boolean);
      notes.push({ key: "win", tone: "info", icon: Info, text: `Co się stanie przy wygranej: ${parts.join(", ")}.` });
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
              {n.tone === "red" && <span className="sr-only">Pilne: </span>}
              {n.tone === "amber" && <span className="sr-only">Uwaga: </span>}
              {n.text}
            </span>
          </li>
        ))}
      </ul>
    ) : null;

  const flashBar = flash ? (
    <p
      role="status"
      className="flex items-start gap-2 border-b bg-emerald-50 px-4 py-2 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
      data-testid="lead-now-flash"
    >
      <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{flash}</span>
      <button type="button" className="shrink-0 text-xs underline underline-offset-2 opacity-80 hover:opacity-100" onClick={() => setFlash(null)}>
        OK
      </button>
    </p>
  ) : null;

  /*
   * Bugfixy po 1.26.2 (pkt 5): na telefonie notatka jest zwinięta do przycisku „Zapisz ustalenie”,
   * który otwiera pole (z kursorem) — karta nie wydłuża się o formularz. Od `md` pole widać jak dotąd.
   * Kompozytor zostaje w DOM (ukryty klasą), więc stan i `data-testid` się nie zmieniają.
   */
  const composer = canEdit ? (
    <>
      {!composerOpen && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 w-full justify-start text-muted-foreground md:hidden"
          onClick={() => {
            setComposerOpen(true);
            window.setTimeout(() => composerRef.current?.focus(), 0);
          }}
          data-testid="lead-now-composer-open"
        >
          <NotebookPen className="mr-2 h-4 w-4" aria-hidden /> Zapisz ustalenie z klientem…
        </Button>
      )}
      <div className={cn(!composerOpen && "hidden md:block")}>
        <Composer
          lead={lead}
          compact
          textareaRef={composerRef}
          onSaved={(planNext) => {
            setComposerOpen(false);
            changed(planNext ? "Zapisano w historii. Zaplanuj teraz następny krok — okno już się otwiera." : "Zapisano w historii szansy.");
            if (planNext) planStep();
          }}
        />
      </div>
    </>
  ) : null;

  /*
   * Stany zamknięte: panel zwija się do minimum. Datę, powód i notatkę przegranej
   * oraz zlecenie wygranej pokazuje rząd faktów nagłówka (Paczka A) — tu zostaje
   * pas informacji (np. „zlecenie nie powstało”) i zwarta notatka (dopisanie po zamknięciu).
   */
  if (closed) {
    /*
     * T5 (test 2026-11-28): zamknięta szansa z zaplanowanymi aktywnościami — mówimy o nich wprost
     * (wiszą w kalendarzu handlowca, zaległe świecą w pulpicie) i dajemy „Zrobione” / „Odwołaj” w miejscu.
     */
    const closedPlanned = [...buckets.overdue, ...buckets.today, ...buckets.upcoming];
    if (!strip && !composer && !flashBar && closedPlanned.length === 0) return null;
    return (
      <Card className="overflow-hidden [&>ul]:border-t-0" data-testid="lead-now-panel" data-state={lead.stage}>
        {flashBar}
        {closedPlanned.length > 0 && (
          <ClosedPlanned events={closedPlanned} canEdit={canEdit} onOpen={(ev) => dlg.openEvent(ev)} onChanged={changed} />
        )}
        {strip}
        {composer && <div className={cn("p-3", (strip || closedPlanned.length > 0) && "border-t")}>{composer}</div>}
        {dlg.dialog}
      </Card>
    );
  }

  /** Kroki-czynności (prowadzenie): rozmowa, wizja, projekt, wysłanie oferty — liczone z aktywności. */
  // T4: odwołana wizja/rozmowa nie liczy się jako umówiona/odbyta (ta sama definicja co nagłówek karty).
  const evs = (events ?? []).filter(isLiveLeadEvent);
  const lastTalk = evs
    .filter((e) => e.status === "done" && (e.type === "telefon" || e.type === "spotkanie" || e.type === "email" || e.type === "wizja"))
    .sort((a, b) => parseLocal(b.startAt).getTime() - parseLocal(a.startAt).getTime())[0];
  const visit = evs.filter((e) => e.type === "wizja").sort((a, b) => parseLocal(b.startAt).getTime() - parseLocal(a.startAt).getTime())[0];
  const draftOffer = lead.offers.find((o) => o.status === "draft") ?? null;
  const hasSent =
    lead.offers.some((o) => o.status === "sent" || o.status === "accepted") ||
    (lead.externalOffers ?? []).some((o) => o.status === "sent" || o.status === "accepted");
  const scrollTo = (testId: string, click?: string) => {
    const el = document.querySelector(`[data-testid="${testId}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (click) (document.querySelector(`[data-testid="${click}"]`) as HTMLButtonElement | null)?.click();
  };

  const activitySteps: GuideStep[] = [];
  const afterSteps: GuideStep[] = [];
  if (lead.stage === "nowy") {
    // Bez telefonu klienta najpierw brak „Telefon lub e-mail”, dopiero potem rozmowa.
    (phone ? activitySteps : afterSteps).push({
      key: "talk",
      label: "Porozmawiaj z klientem",
      recommended: true,
      done: !!lastTalk,
      value: lastTalk ? `${EVENT_TYPE_META[lastTalk.type]?.label ?? "rozmowa"} ${shortDay(lastTalk.startAt)}` : null,
      body: (
        <div className="space-y-1.5">
          {phone ? (
            <Button asChild size="sm" variant="outline" className="h-10 md:h-8">
              <a href={`tel:${phone.replace(/\s+/g, "")}`} data-testid="lead-guide-call">
                <Phone className="mr-1.5 h-3.5 w-3.5" /> Zadzwoń: {phone}
              </a>
            </Button>
          ) : (
            canEdit && (
              <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => planStep({ type: "telefon" })} data-testid="lead-guide-plan-call">
                <CalendarPlus className="mr-1.5 h-3.5 w-3.5" /> Zaplanuj telefon
              </Button>
            )
          )}
          {canEdit && <p className="text-xs text-muted-foreground">Po rozmowie zapisz, co ustaliłeś — pole „Zapisz ustalenie” po lewej.</p>}
        </div>
      ),
    });
  }
  if (lead.stage === "kontakt") {
    activitySteps.push({
      key: "visit",
      label: "Umów wizję lokalną na obiekcie",
      recommended: true,
      done: !!visit,
      value: visit ? `${visit.status === "done" ? "była" : "umówiona na"} ${shortDay(visit.startAt)}` : null,
      body: canEdit ? (
        <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => planStep({ type: "wizja" })} data-testid="lead-guide-plan-visit">
          <MapPin className="mr-1.5 h-3.5 w-3.5" /> Umów wizję
        </Button>
      ) : null,
    });
  }
  if (lead.stage === "wizja") {
    activitySteps.push({
      key: "visit-done",
      label: "Wizja lokalna",
      optional: true,
      done: visit?.status === "done",
      value: visit ? `${visit.status === "done" ? "była" : "umówiona na"} ${shortDay(visit.startAt)}` : null,
      quick:
        !visit && canEdit ? (
          <button type="button" className={QUICK} onClick={() => planStep({ type: "wizja" })} data-testid="lead-guide-plan-visit">
            Umów wizję
          </button>
        ) : visit && visit.status !== "done" ? (
          <span className="text-xs text-muted-foreground">umówiona na {shortDay(visit.startAt)} — po wizji kliknij „Zrobione”</span>
        ) : undefined,
    });
    activitySteps.push({
      key: "project",
      label: "Projekt kamer na planie obiektu",
      optional: true,
      done: projectCount > 0 || request?.status === "pending",
      value: projectCount > 0 ? pluralPl(projectCount, "projekt", "projekty", "projektów") : request?.status === "pending" ? "prośba wysłana do technika" : null,
      quick: canEdit ? (
        <button type="button" className={QUICK} onClick={() => scrollTo("lead-project", "lead-project-request")} data-testid="lead-guide-project">
          Poproś technika o projekt
        </button>
      ) : undefined,
    });
  }
  /*
   * T6 (test 2026-11-28): Negocjacje z samym szkicem oferty — arkusz wygranej przyjmuje tylko
   * ofertę WYSŁANĄ, więc bieżącym krokiem jest wysłanie szkicu (przed „Zamknij sprzedaż”).
   * Bramka etapu zostaje jak w decyzjach (oferta = dowolna oferta przy szansie) — poprawiamy prowadzenie.
   */
  const draftOnly = !!draftOffer && !hasSent;
  if (lead.stage === "negocjacje" && draftOnly && draftOffer) {
    activitySteps.push({
      key: "send",
      label: `Wyślij ofertę klientowi — ${draftOffer.number} to jeszcze szkic`,
      recommended: true,
      done: false,
      testId: "lead-next-send-draft",
      hint: "Wygraną zamyka się ofertą wysłaną. Jeśli klient zgodził się bez oferty z CRM — w oknie wygranej wybierz „Bez oferty”.",
      body: (
        <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => navigate(`/handlowy/leady/${lead.id}/oferta/${draftOffer.id}`)} data-testid="lead-guide-finish-offer">
          Dokończ i wyślij ofertę {draftOffer.number}
        </Button>
      ),
    });
  }
  if (lead.stage === "oferta" && (lead.offers.length > 0 || (lead.externalOffers ?? []).length > 0)) {
    afterSteps.push({
      key: "send",
      label: "Wyślij ofertę klientowi",
      recommended: true,
      done: hasSent,
      value: hasSent ? "wysłana" : null,
      body: draftOffer ? (
        <div className="space-y-1.5">
          <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => navigate(`/handlowy/leady/${lead.id}/oferta/${draftOffer.id}`)} data-testid="lead-guide-finish-offer">
            Dokończ ofertę {draftOffer.number}
          </Button>
          <p className="text-xs text-muted-foreground">Gdy klient ją dostanie, w edytorze oferty oznacz ją jako wysłaną.</p>
        </div>
      ) : null,
    });
  }

  return (
    <Card className="overflow-hidden" data-testid="lead-now-panel" data-state="open">
      {flashBar}
      <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        {/* --- LEWA: następny krok + kolejne zaplanowane + szybka notatka --- */}
        <section className="min-w-0 space-y-2 p-4" aria-label="Następny krok" data-testid="lead-now-next">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <Clock className="h-3.5 w-3.5" aria-hidden /> Następny krok w kalendarzu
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
                Nic nie jest zaplanowane
              </p>
              <p className="text-xs text-muted-foreground">Zaplanuj telefon, spotkanie albo wizję — wtedy szansa nie utknie, a termin trafi do kalendarza.</p>
              {canEdit && (
                <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => dlg.plan()} data-testid="lead-plan-next">
                  <CalendarPlus className="mr-1.5 h-4 w-4" /> Zaplanuj następny krok
                </Button>
              )}
            </div>
          )}

          {others.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setPlannedOpen((o) => !o)}
                aria-expanded={plannedOpen}
                className="flex min-h-[40px] items-center gap-1.5 text-left text-xs text-muted-foreground hover:text-foreground md:min-h-0"
                data-testid="lead-now-planned-toggle"
              >
                {plannedOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                Kolejne zaplanowane: {others.length}
                {others.some((o) => o.group === "overdue") && <span className="font-medium text-destructive">(w tym zaległe)</span>}
              </button>
              {plannedOpen && (
                <ul className="mt-1 divide-y rounded-md border text-sm" data-testid="lead-now-planned-list">
                  {(plannedAll ? others : others.slice(0, PLANNED_SHOWN)).map(({ ev, group }) => (
                    <li key={ev.id}>
                      <button
                        type="button"
                        onClick={() => dlg.openEvent(ev)}
                        className="flex min-h-[40px] w-full items-baseline gap-2 px-2.5 py-1.5 text-left hover:bg-muted/50 md:min-h-0"
                        data-testid={`lead-now-planned-${ev.id}`}
                      >
                        <span className="min-w-0 flex-1 truncate">{typedTitle(EVENT_TYPE_META[ev.type]?.label, ev.title)}</span>
                        <span className={cn("shrink-0 text-xs tabular-nums", group === "overdue" ? "font-medium text-destructive" : "text-muted-foreground")}>
                          {group === "overdue" ? "zaległe · " : ""}
                          {shortWhen(ev)}
                        </span>
                      </button>
                    </li>
                  ))}
                  {!plannedAll && others.length > PLANNED_SHOWN && (
                    <li>
                      <button
                        type="button"
                        onClick={() => setPlannedAll(true)}
                        className="flex min-h-[40px] w-full items-center px-2.5 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground md:min-h-0"
                        data-testid="lead-now-planned-more"
                      >
                        Pokaż wszystkie ({others.length})
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}

          {composer && (
            <div className="space-y-1.5 border-t pt-3" data-testid="lead-now-composer">
              <p className={cn("text-[11px] font-semibold uppercase tracking-wider text-muted-foreground", !composerOpen && "hidden md:block")}>Zapisz ustalenie</p>
              {composer}
            </div>
          )}
        </section>

        {/* --- PRAWA: co zrobić, żeby przejść dalej (kroki po kolei) --- */}
        <section className="min-w-0 border-t p-4 md:border-l md:border-t-0" aria-label="Co zrobić, żeby przejść dalej">
          <Guide
            lead={lead}
            canEdit={canEdit}
            onChanged={(msg) => changed(msg)}
            onAction={onAction}
            onAdvance={(s) => void stageMove.move(lead, s)}
            busy={stageMove.busy}
            onAddExternalOffer={onAddExternalOffer}
            onWin={onWin}
            before={activitySteps}
            after={afterSteps}
            hasSent={hasSent}
            draftNumber={draftOnly ? draftOffer?.number ?? null : null}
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
  /** Po zapisie — z krótkim potwierdzeniem dla panelu „Teraz”. */
  onChanged: (msg?: string) => void;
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

  const run = async (key: string, fn: () => Promise<unknown>, msg?: string) => {
    setBusy(key);
    setError(null);
    setMenu(false);
    try {
      await fn();
      onChanged(msg);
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
            onClick={() => void run("done", () => markActivityDone(ev), `Oznaczono jako zrobione: „${ev.title}”. Jeśli trzeba, zaplanuj kolejny krok.`)}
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
                    onClick={() => void run("move", () => moveActivityToDay(ev, o.day), `Przełożono „${ev.title}” na ${short(o.day)}.`)}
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

/** Mały link-przycisk przy kroku, który nie jest bieżący. */
const QUICK =
  "inline-flex min-h-[40px] shrink-0 items-center gap-1 text-xs font-medium text-primary hover:underline disabled:opacity-50 md:min-h-0";

/** Ile pozycji „Kolejne zaplanowane” widać przed „Pokaż wszystkie”. */
const PLANNED_SHOWN = 5;
/** Potwierdzenie po zaplanowaniu z panelu albo z akcji głównej (T11). */
const PLANNED_MSG = "Zaplanowano — termin jest w kalendarzu i w „Następny krok”.";

/** „28 lis 10:00” — dzień z godziną (całodniowe bez godziny), żeby dwa wpisy z tego samego dnia się różniły. */
function shortWhen(ev: CalendarEvent): string {
  if (ev.allDay) return shortDay(ev.startAt);
  const d = parseLocal(ev.startAt);
  return `${shortDay(ev.startAt)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * T5 (test 2026-11-28): zaplanowane aktywności na ZAMKNIĘTEJ szansie — jawna lista z „Zrobione”
 * i „Odwołaj” (dawniej tylko licznik w zwiniętej historii, a zadania wisiały w kalendarzu).
 */
function ClosedPlanned({
  events,
  canEdit,
  onOpen,
  onChanged,
}: {
  events: CalendarEvent[];
  canEdit: boolean;
  onOpen: (ev: CalendarEvent) => void;
  onChanged: (msg?: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const run = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      onChanged(msg);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Nie udało się zapisać.");
    } finally {
      setBusy(null);
    }
  };
  const shown = all ? events : events.slice(0, PLANNED_SHOWN);
  return (
    <div className="space-y-2 p-3" data-testid="lead-now-closed-planned">
      <p className="flex items-start gap-2 text-sm">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden />
        <span>
          <span className="font-medium">
            Zostały zaplanowane aktywności ({events.length})
          </span>{" "}
          <span className="text-muted-foreground">
            — sprawa jest zamknięta, a one dalej wiszą w kalendarzu.{canEdit ? " Oznacz je jako zrobione albo odwołaj." : ""}
          </span>
        </span>
      </p>
      <ul className="divide-y rounded-md border text-sm" data-testid="lead-now-planned-list">
        {shown.map((ev) => (
          <li key={ev.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5" data-testid={`lead-now-planned-${ev.id}`}>
            <button type="button" onClick={() => onOpen(ev)} className="min-w-0 flex-1 truncate text-left hover:underline">
              {typedTitle(EVENT_TYPE_META[ev.type]?.label, ev.title)}
            </button>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{shortWhen(ev)}</span>
            {canEdit && (
              <span className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  className={QUICK}
                  disabled={busy !== null}
                  onClick={() => void run(`done-${ev.id}`, () => markActivityDone(ev), "Oznaczono jako zrobione.")}
                  data-testid={`lead-now-planned-done-${ev.id}`}
                >
                  {busy === `done-${ev.id}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} Zrobione
                </button>
                <button
                  type="button"
                  className={cn(QUICK, "text-muted-foreground hover:text-destructive")}
                  disabled={busy !== null}
                  onClick={() => void run(`cancel-${ev.id}`, () => cancelActivity(ev), "Odwołano — zniknie z kalendarza handlowca.")}
                  data-testid={`lead-now-planned-cancel-${ev.id}`}
                >
                  {busy === `cancel-${ev.id}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />} Odwołaj
                </button>
              </span>
            )}
          </li>
        ))}
        {!all && events.length > PLANNED_SHOWN && (
          <li>
            <button
              type="button"
              onClick={() => setAll(true)}
              className="flex min-h-[40px] w-full items-center px-2.5 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground md:min-h-0"
            >
              Pokaż wszystkie ({events.length})
            </button>
          </li>
        )}
      </ul>
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** „1 gru” — krótki dzień do wartości kroku i listy zaplanowanych. */
function shortDay(v: string): string {
  const d = parseLocal(v);
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()].slice(0, 3)}`;
}

/** Krok listy „Co zrobić, żeby przejść dalej”. */
interface GuideStep {
  key: string;
  label: string;
  /** Zrobione: co jest wpisane / kiedy. */
  value?: string | null;
  done: boolean;
  /** Nie blokuje przejścia — nigdy nie jest „bieżący”, pokazany przygaszony z cichą akcją. */
  optional?: boolean;
  /**
   * Bugfixy po 1.26.2 (pkt 3): krok-czynność ZALECANY (rozmowa, wizja, wysłanie oferty) — może być
   * bieżący (to naturalna kolejna czynność i akcja główna nagłówka), ale NIE blokuje: nie wchodzi
   * do licznika „wymaganych”, ma plakietkę „zalecane · nie blokuje”, a „Gotowe — możesz przejść”
   * zależy wyłącznie od wymagań z backendu.
   */
  recommended?: boolean;
  /** Krok-akcja (np. „Zamknij sprzedaż: kliknij Wygrana”) — bieżący, poza licznikiem, bez plakietki. */
  action?: boolean;
  hint?: string | null;
  /** Treść kroku bieżącego (pole do uzupełnienia, przycisk). */
  body?: ReactNode;
  /** Cicha akcja przy kroku niebieżącym (gdy nie ma — „Uzupełnij” rozwija `body`). */
  quick?: ReactNode;
  /** `data-testid` wiersza (braki z backendu: `lead-next-item-*`, spełnione: `lead-next-ok-*`). */
  testId?: string;
}

/** Skutek przejścia do etapu — jedno zdanie przy „Gotowe — możesz przejść do…”. */
function advanceEffect(target: LeadStage): string {
  return `Po przejściu: ${STAGE_GUIDE[target].what.charAt(0).toLowerCase()}${STAGE_GUIDE[target].what.slice(1)}`;
}

/**
 * „CO ZROBIĆ, ŻEBY PRZEJŚĆ DALEJ” (układ v2 — prowadzenie przez proces).
 *
 * Jedna ponumerowana lista w kolejności wykonywania: zrobione (✓, przygaszone, z wartością),
 * bieżący krok (wyróżniony, z polem albo przyciskiem), kolejne (przygaszone, z cichym
 * „Uzupełnij”). Kroki to: czynności etapu liczone z aktywności (rozmowa, wizja, projekt,
 * wysłanie oferty — nie blokują, tylko prowadzą) + wymagania etapu z backendu
 * (`lead.readiness` — czy brak jest spełniony, mówi WYŁĄCZNIE backend). Na końcu wyraźne
 * „Gotowe — możesz przejść do: …” z akcją i jednym zdaniem o skutku.
 */
function Guide({
  lead,
  canEdit,
  onChanged,
  onAction,
  onAdvance,
  busy,
  onAddExternalOffer,
  onWin,
  before,
  after,
  hasSent,
  draftNumber,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onChanged: (msg?: string) => void;
  onAction: (kind: "createOffer" | "edit") => void;
  onAdvance: (s: LeadStage) => void;
  busy: boolean;
  onAddExternalOffer?: () => void;
  onWin?: () => void;
  before: GuideStep[];
  after: GuideStep[];
  hasSent: boolean;
  /** T6: numer szkicu, gdy przy szansie jest tylko szkic (żadnej oferty wysłanej). */
  draftNumber: string | null;
}) {
  const r = lead.readiness ?? null;
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const [fillOpen, setFillOpen] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [laterOpen, setLaterOpen] = useState(false);
  const [hintsOpen, setHintsOpen] = useState(false);
  /**
   * Domknięcie 2026-11-28 (pkt 5): telefon (<768) — bieżący krok w całości, reszta (pozostałe
   * i zrobione) zwinięta do jednej linii „Jeszcze N kroków — pokaż”. Wiersze zostają w DOM
   * (ukryte klasą `max-md:hidden`), od `md` lista bez zmian.
   */
  const [phoneAllOpen, setPhoneAllOpen] = useState(false);
  /*
   * Braki uzupełnione w tej sesji, których backend już nie zwraca, a lustro „spełnionych”
   * (`ownRequirements`) ich nie zna (np. rodzaj obiektu na etapie Negocjacje) — zostają na liście
   * jako ✓, żeby krok nie znikał, a licznik „n z m” nie zmieniał mianownika. Reset przy zmianie etapu.
   */
  const [resolved, setResolved] = useState<{ stage: LeadStage; rows: Map<string, string> }>({ stage: lead.stage, rows: new Map() });
  if (resolved.stage !== lead.stage) setResolved({ stage: lead.stage, rows: new Map() });
  // Nowe `readiness` z backendu zastępuje lokalne lustro zapisanych pól (jak w LeadNextPanel).
  const stamp = `${lead.updatedAt}|${r?.missing.map((m) => m.key).join(",") ?? ""}`;
  const [prevStamp, setPrevStamp] = useState(stamp);
  if (prevStamp !== stamp) {
    setPrevStamp(stamp);
    setSavedKeys(new Set());
    setActiveKey(null);
  }

  if (!r || !r.nextStage) {
    return <p className="text-sm text-muted-foreground">Nie udało się sprawdzić, czego brakuje do następnego etapu — odśwież stronę.</p>;
  }

  const next = r.nextStage;
  const toWin = next === "wygrany";
  const nextLabel = LEAD_STAGE_META[next]?.label ?? next;
  const missing = r.missing;
  const open = missing.filter((m) => !savedKeys.has(m.key));
  const complete = open.length === 0;
  const missingKeys = new Set(missing.map((m) => m.key));
  const contactMissing = missing.some((m) => m.where === "kontakt");
  // Spełnione: wymagania bieżącego i następnego etapu (wcześniejsze są za nami); przed wygraną — „do zlecenia”.
  const shownStages: LeadStage[] = toWin ? ["wygrany"] : lead.stage === next ? [next] : [lead.stage, next];
  const satisfied = shownStages.flatMap((s) => ownRequirements(lead, s)).filter(
    (row) => !missingKeys.has(row.key) && !(row.key === "contact" && contactMissing) && row.value != null
  );
  const hints = r.hints ?? [];

  const laterCount = toWin ? 0 : Math.max(0, (r.blocked?.wygrany ?? 0) - missing.filter((m) => m.key !== "offer").length);
  const later = toWin ? [] : laterItems(lead);

  const jump =
    complete && r.maxStage && r.maxStage !== "wygrany" && r.maxStage !== "przegrany" && STAGE_INDEX[r.maxStage] > STAGE_INDEX[next] ? r.maxStage : null;
  const advanceTo = jump ?? next;

  const markSaved = (key: string, label: string) => {
    setSavedKeys((s) => new Set(s).add(key));
    setResolved((r) => ({ stage: r.stage, rows: new Map(r.rows).set(key, label) }));
    setActiveKey(null);
    onChanged(`Zapisano: ${label}.`);
  };

  // --- kroki ---
  const reqDone: GuideStep[] = satisfied.map((s) => ({ key: s.key, label: s.label, value: s.value, done: true, testId: `lead-next-ok-${s.key}` }));
  const knownKeys = new Set([...satisfied.map((x) => x.key), ...missing.map((m) => m.key)]);
  for (const [key, label] of resolved.rows) {
    if (resolved.stage === lead.stage && !knownKeys.has(key)) reqDone.push({ key, label, value: "uzupełniono", done: true, testId: `lead-next-ok-${key}` });
  }
  const reqTodo: GuideStep[] = missing.map((m) => {
    const ok = savedKeys.has(m.key);
    return {
      key: m.key,
      label: m.label,
      hint: m.hint ?? null,
      done: ok,
      testId: `lead-next-item-${m.key}`,
      body: canEdit ? (
        <div className="space-y-1.5">
          <div className="max-w-md">
            <ReadinessField item={m} lead={lead} mode="instant" onSaved={() => markSaved(m.key, m.label)} onAction={onAction} />
          </div>
          {/* Paczka D: oferta zrobiona w V-Tools to pełnoprawna alternatywa dla oferty z CRM. */}
          {m.key === "offer" && onAddExternalOffer && (
            <button
              type="button"
              onClick={onAddExternalOffer}
              className="inline-flex min-h-[40px] items-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground md:min-h-0"
              data-testid="lead-now-vtools"
            >
              Mam już ofertę z V-Tools — wpisz numer i kwoty
            </button>
          )}
        </div>
      ) : null,
    };
  });
  // Na ofercie z wysłaną ofertą lista kończy się decyzją klienta, nie samym „Negocjacje”.
  const awaitingDecision = lead.stage === "oferta" && hasSent && !toWin;
  const winLabel = lead.kind === "odnowienie" ? "Wygrana — zmień warunki" : "Wygrana — utwórz zlecenie";
  /*
   * Bugfixy po 1.26.2 (pkt 2): gdy akcją główną karty jest wygrana (Negocjacje, Oferta z wysłaną
   * ofertą), a są braki — bieżący krok listy to TA SAMA wygrana (arkusz sam zbiera braki).
   * Braki zostają niżej jako „Uzupełnij” — można je wpisać w miejscu, ale nie trzeba.
   */
  const winNow = !!onWin && canEdit && !complete && (toWin || awaitingDecision);
  const winStep: GuideStep[] = winNow
    ? [
        {
          key: "win",
          label: `Zamknij sprzedaż: kliknij „${winLabel}”`,
          action: true,
          done: false,
          testId: "lead-next-win-step",
          hint: `Brakujące dane (${open.length}) uzupełnisz w następnym oknie — albo wpisz je niżej już teraz.`,
          body: (
            <Button size="sm" variant="outline" className="h-10 border-emerald-600/50 md:h-8" onClick={onWin} data-testid="lead-guide-win">
              <Trophy className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
              {winLabel}
            </Button>
          ),
        },
      ]
    : [];
  const doneSteps = [...before.filter((s) => s.done), ...reqDone, ...after.filter((s) => s.done)];
  /*
   * Kolejność „do zrobienia”: czynności etapu (np. wysłanie szkicu na Negocjacjach — T6) → krok-akcja
   * wygranej → braki → czynności „po” → na końcu NIEOBOWIĄZKOWE (T9: wizja i projekt na etapie Wizja
   * nie mogą stać przed bieżącym krokiem, bo czyta się je jako „najpierw to”).
   */
  const todoSteps = [
    ...before.filter((s) => !s.done && !s.optional),
    ...winStep,
    ...reqTodo,
    ...after.filter((s) => !s.done),
    ...before.filter((s) => !s.done && s.optional),
  ];
  const firstTodo = todoSteps.find((s) => !s.optional && !s.done) ?? null;
  const currentKey = activeKey && todoSteps.some((s) => s.key === activeKey && !s.done) ? activeKey : firstTodo?.key ?? null;
  // Licznik: tylko WYMAGANE (backend) — zalecane i kroki-akcje nie blokują, więc się nie liczą.
  const required = [...doneSteps, ...todoSteps].filter((s) => !s.optional && !s.recommended && !s.action);
  const doneCount = required.filter((s) => s.done).length;
  const pct = required.length ? Math.round((doneCount / required.length) * 100) : 100;
  /** Zalecane, jeszcze niezrobione — wymienione przy „Gotowe”, żeby było jasne, że nie blokują. */
  const pendingRecommended = todoSteps.filter((s) => s.recommended && !s.done);

  // Pkt 5: na telefonie zwinięte wszystko poza bieżącym krokiem (chyba że rozwinięte albo „Pokaż wszystkie pola”).
  const phoneCollapsed = !phoneAllOpen && !fillOpen;
  const phoneOtherTodo = todoSteps.filter((s) => s.key !== currentKey).length;
  const phoneHidden = phoneOtherTodo + doneSteps.length;
  const phoneMoreLabel =
    phoneOtherTodo > 0
      ? `Jeszcze ${pluralPl(phoneOtherTodo, "krok", "kroki", "kroków")}${doneSteps.length ? ` (i ${pluralPl(doneSteps.length, "zrobiony", "zrobione", "zrobionych")})` : ""} — pokaż`
      : `Zrobione kroki (${doneSteps.length}) — pokaż`;

  const row = (s: GuideStep, n: number) => {
    const current = s.key === currentKey;
    const showBody = !s.done && !!s.body && (current || fillOpen);
    return (
      <li
        key={s.key}
        className={cn(
          "flex gap-2.5 rounded-md",
          current && "-mx-2 bg-primary/5 px-2 py-2 ring-1 ring-primary/20",
          phoneCollapsed && !current && "max-md:hidden"
        )}
        data-testid={s.testId}
        data-current={current ? "1" : undefined}
        data-done={s.done ? "1" : undefined}
      >
        <span
          className={cn(
            "mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums",
            s.done
              ? "bg-emerald-600 text-white dark:bg-emerald-500"
              : current
                ? "bg-primary text-primary-foreground"
                : cn("border border-muted-foreground/40 text-muted-foreground", (s.recommended || s.optional) && "border-dashed")
          )}
          aria-hidden
        >
          {s.done ? <Check className="h-3 w-3" /> : s.action ? <Trophy className="h-3 w-3" /> : n}
        </span>
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="sr-only">{s.done ? "Zrobione: " : current ? "Teraz: " : s.optional ? "W międzyczasie: " : "Potem: "}</span>
            <span className={cn(s.done ? "text-muted-foreground" : current ? "font-semibold" : "text-muted-foreground")}>{s.label}</span>
            {(s.optional || s.recommended) && !s.done && (
              <span
                className="rounded-full border border-dashed px-1.5 text-[10.5px] leading-4 text-muted-foreground"
                data-testid={`lead-next-recommended-${s.key}`}
                {...tip("Pomaga, ale nie blokuje przejścia do następnego etapu")}
              >
                zalecane · nie blokuje
              </span>
            )}
            {s.done && s.value && (
              <span className="ml-auto min-w-0 max-w-full truncate text-right text-foreground/80" title={s.value}>
                {s.value}
              </span>
            )}
            {!s.done && !current && !s.action && (s.quick ?? (s.body && !fillOpen && canEdit ? (
              <button type="button" className={cn(QUICK, "ml-auto")} onClick={() => setActiveKey(s.key)} data-testid={`lead-next-edit-${s.key}`}>
                Uzupełnij
              </button>
            ) : null))}
          </p>
          {!s.done && current && s.hint && <p className="text-xs text-muted-foreground">{s.hint}</p>}
          {!s.done && current && s.quick && <div>{s.quick}</div>}
          {showBody && <div className={cn(!current && "pl-0")}>{s.body}</div>}
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-3" data-testid="lead-next-panel" data-slot="lead-co-dalej">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {toWin ? "Co zrobić, żeby utworzyć zlecenie" : `Co zrobić, żeby przejść do etapu „${nextLabel}”`}
        </p>
        <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground" data-testid="lead-next-progress">
          {doneCount} z {required.length} {required.length === 1 ? "wymaganego" : "wymaganych"}
          <span className="relative hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:block" aria-hidden>
            <span className={cn("absolute inset-y-0 left-0 rounded-full", complete ? "bg-emerald-500" : "bg-primary")} style={{ width: `${pct}%` }} />
          </span>
        </span>
      </div>
      {!complete && (
        <p className="sr-only" data-testid="lead-next-summary">
          Brakuje {open.length}
        </p>
      )}

      {doneSteps.length > 0 && (
        <ol className={cn("space-y-1.5", phoneCollapsed && "max-md:hidden")} data-testid="lead-next-done-list">
          {doneSteps.map((s, i) => row(s, i + 1))}
        </ol>
      )}
      {todoSteps.length > 0 && (
        <ol className="space-y-1.5" data-testid={missing.length > 0 ? "lead-next-list" : "lead-guide-todo"}>
          {/* Krok-akcja (wygrana) ma ikonę zamiast numeru — numeracja idzie po krokach do zrobienia. */}
          {todoSteps.map((s, i) => row(s, doneSteps.length + todoSteps.slice(0, i).filter((x) => !x.action).length + 1))}
        </ol>
      )}
      {phoneHidden > 0 && !fillOpen && (
        <button
          type="button"
          onClick={() => setPhoneAllOpen((o) => !o)}
          className="flex min-h-[44px] w-full items-center gap-1.5 text-left text-sm text-muted-foreground hover:text-foreground md:hidden"
          aria-expanded={phoneAllOpen}
          data-testid="lead-next-phone-more"
        >
          {phoneAllOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
          {phoneAllOpen ? "Zwiń pozostałe kroki" : phoneMoreLabel}
        </button>
      )}
      {canEdit && open.length > 1 && !fillOpen && !open.every((m) => m.key === "offer" || m.action?.kind === "createOffer") && (
        <Button size="sm" variant="ghost" className="h-10 w-full text-muted-foreground md:hidden" onClick={() => setFillOpen(true)} data-testid="lead-next-fill">
          Pokaż wszystkie pola do uzupełnienia ({open.length})
        </Button>
      )}

      {/* --- Koniec listy: gotowe → przejście / decyzja klienta / wygrana --- */}
      {complete && (
        <div className="rounded-md border border-emerald-600/30 bg-emerald-50/60 p-3 dark:bg-emerald-950/30" data-testid="lead-next-complete">
          {toWin ? (
            <>
              <p className="flex items-center gap-2 text-sm font-semibold text-emerald-800 dark:text-emerald-300">
                <Check className="h-4 w-4" /> Gotowe — wszystko do zlecenia jest uzupełnione.
              </p>
              {draftNumber && (
                <p className="mt-1 text-xs font-medium text-amber-800 dark:text-amber-300" data-testid="lead-next-complete-draft">
                  Najpierw wyślij ofertę {draftNumber} (to szkic) — albo w oknie wygranej wybierz „Bez oferty”.
                </p>
              )}
              {canEdit && (
                <p className="mt-1 text-xs text-muted-foreground" data-testid="lead-next-win-hint">
                  Wszystko gotowe — „{winLabel}” (zielony przycisk na karcie
                  {onWin ? " albo tutaj" : ""}).
                </p>
              )}
              {canEdit && onWin && (
                <Button size="sm" variant="outline" className="mt-2 h-10 border-emerald-600/50 md:h-8" onClick={onWin} data-testid="lead-guide-win">
                  <Trophy className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
                  {winLabel}
                </Button>
              )}
            </>
          ) : awaitingDecision ? (
            <>
              <p className="text-sm font-semibold">Czekasz na decyzję klienta</p>
              <ul className="mt-1 space-y-1 text-[13px] text-muted-foreground">
                <li>
                  Klient się zgodził → <span className="font-medium text-foreground">„Wygrana — utwórz zlecenie”</span> (zielony przycisk na karcie).
                </li>
                <li className="flex flex-wrap items-center gap-x-1.5">
                  Chce rozmawiać o cenie lub zakresie →
                  {canEdit ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onAdvance(advanceTo)}
                      className="inline-flex min-h-[40px] items-center gap-1 font-medium text-primary hover:underline disabled:opacity-50 md:min-h-0"
                      data-testid="lead-next-main"
                    >
                      przejdź do „{LEAD_STAGE_META[advanceTo]?.label ?? advanceTo}” <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <span>etap „{LEAD_STAGE_META[advanceTo]?.label}”</span>
                  )}
                </li>
                <li>Odmówił → „Przegrana” (obok akcji głównej albo w „⋯”; podasz powód).</li>
              </ul>
            </>
          ) : (
            <>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-emerald-800 dark:text-emerald-300">
                <Check className="h-4 w-4" /> Gotowe — możesz przejść do etapu „{LEAD_STAGE_META[advanceTo]?.label ?? advanceTo}”.
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">{advanceEffect(advanceTo)}</p>
              {draftNumber && (
                <p className="mt-1 text-xs font-medium text-amber-800 dark:text-amber-300" data-testid="lead-next-complete-draft">
                  Oferta {draftNumber} to jeszcze szkic — klient jej nie dostał. Wyślij ją przed negocjacjami: wygraną zamyka się ofertą
                  wysłaną (albo „Bez oferty” w oknie wygranej).
                </p>
              )}
              {pendingRecommended.length > 0 && (
                <p className="mt-1 text-xs text-muted-foreground" data-testid="lead-next-complete-recommended">
                  Zalecane wcześniej (nie blokuje): {pendingRecommended.map((x) => x.label.toLocaleLowerCase("pl")).join(", ")}.
                </p>
              )}
              {canEdit && (
                <Button size="sm" variant="outline" className="mt-2 h-10 md:h-8" disabled={busy} onClick={() => onAdvance(advanceTo)} data-testid="lead-next-main">
                  {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  Przejdź do „{LEAD_STAGE_META[advanceTo]?.label ?? advanceTo}” <ArrowRight className="ml-1 h-3.5 w-3.5" />
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {toWin && !complete && canEdit && !winNow && (
        <p className="text-xs text-muted-foreground" data-testid="lead-next-win-hint">
          Te pola uzupełnisz też w okienku wygranej — „{winLabel}” (zielony przycisk na karcie).
        </p>
      )}

      {/* Nie blokuje przejścia — zwinięte, z tytułem mówiącym, co jest w środku. */}
      {(laterCount > 0 || hints.length > 0) && (
        <div className="space-y-1 border-t pt-2">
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
                Na później, do zlecenia: {polaPl(laterCount)} (nie blokuje; część przyjdzie z oferty)
              </button>
              {laterOpen && (
                <ul className="mt-2 space-y-2.5 pl-5" data-testid="lead-next-later-list">
                  {later.length === 0 && <li className="text-xs text-muted-foreground">Uzupełnisz je po drodze, w kolejnych etapach.</li>}
                  {later.map((it) => (
                    <li key={it.key} className="space-y-1">
                      <p className="text-sm">{it.label}</p>
                      {canEdit && (
                        <div className="max-w-md">
                          <ReadinessField item={it} lead={lead} mode="instant" onSaved={() => onChanged(`Zapisano: ${it.label}.`)} onAction={onAction} />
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
                <Lightbulb className="h-3.5 w-3.5" /> Dobrze uzupełnić: {hints.map((h) => h.label.toLocaleLowerCase("pl")).join(", ")} (nie blokuje)
              </button>
              {hintsOpen && (
                <ul className="mt-2 space-y-2.5 pl-5">
                  {hints.map((h) => (
                    <li key={h.key} className="space-y-1">
                      <p className="text-sm">{h.label}</p>
                      {h.hint && <p className="text-[11px] text-muted-foreground">{h.hint}</p>}
                      {canEdit && (
                        <div className="max-w-md">
                          <ReadinessField item={h} lead={lead} mode="instant" onSaved={() => onChanged(`Zapisano: ${h.label}.`)} onAction={onAction} />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default LeadNowPanel;
