/**
 * KARTA SZANSY (`/handlowy/leady/:id`).
 *
 * Układ jak w kartotece obiektu: praca po lewej (następny krok, aktywności,
 * oś czasu), fakty po prawej (klient, kontakty, oferty, obiekt, wartość).
 * Kolejność nie jest przypadkowa — moduł stoi na zasadzie „każda otwarta szansa
 * ma zaplanowany następny krok”, więc TO jest pierwsza rzecz na ekranie, a brak
 * następnej aktywności krzyczy na czerwono zamiast chować się w tabelce.
 *
 * FAZA 1 (docs/PIPELINE-FAZA-1-KONTRAKT.md, makiety ADWERSARZ-3-UX §4):
 * — JEDNA główna akcja zależna od etapu (wypełniony przycisk), reszta jako
 *   drugorzędne albo w „⋯”; na telefonie ta sama akcja w przyklejonym dolnym
 *   pasku obok „Zadzwoń” i „Zaplanuj”;
 * — oferta z karty: „Nowa oferta” otwiera edytor pod trasą handlową
 *   (`/handlowy/leady/:id/oferta/nowa`), bez klucza `technical/oferty` i bez
 *   pustego szkicu po samym kliknięciu;
 * — wygrana tylko przez arkusz „Wygrana — utwórz zlecenie” (`LeadWinSheet`);
 *   `?win=<offerId>` otwiera go od razu (wejście z edytora oferty);
 * — „Przenieś do…” (`LeadMoveSheet`) — zmiana etapu na dotyku;
 * — miejsce na panel „Co dalej” (Faza 2) zaraz pod stepperem — `data-slot`.
 *
 * Aktywności to zwykłe wydarzenia kalendarza działu handlowego — karta używa
 * tego samego dialogu (`CalendarEventDialog` z `SALES_CALENDAR`), więc notatki,
 * załączniki, serie i historia działają tu za darmo.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Banknote,
  Building2,
  CalendarPlus,
  Camera,
  Check,
  ClipboardList,
  Clock,
  ExternalLink,
  FilePlus2,
  FileText,
  Handshake,
  History,
  Loader2,
  Lock,
  Mail,
  MapPin,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  PencilRuler,
  Phone,
  Plus,
  Star,
  Trash2,
  Trophy,
  UserPlus,
  Users,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Section } from "@/components/ui/section";
import { tip } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ReadOnlyBanner } from "@/components/ReadOnlyBanner";
import { EmptyState } from "@/components/analytics";
import { CalendarEventDialog, type CalendarDialogMode, type CalendarEventPrefill } from "@/components/CalendarEventDialog";
import { ActivityList, splitActivities, type ActivityGroup } from "@/components/sales/ActivityList";
import { LeadDialog } from "@/components/sales/LeadDialog";
import { LeadLostDialog } from "@/components/sales/LeadLostDialog";
import { LeadMoveSheet } from "@/components/sales/LeadMoveSheet";
import { LeadWinSheet } from "@/components/sales/LeadWinSheet";
import { LeadNextPanel } from "@/components/sales/LeadNextPanel";
import { LeadProjectSection } from "@/components/sales/LeadProjectSection";
import { SalesNoticeBar } from "@/components/sales/SalesNoticeBar";
import { useLeadStageMove } from "@/components/sales/useLeadStageMove";
import { blockedCount } from "@/lib/leadReadiness";
import { MdPreview } from "@/components/offers/TextEditor";
import { OFFER_STATUS_META } from "@/components/offers/offersShared";
import { usePerms } from "@/auth/permissions";
import {
  calendarApi,
  contactsApi,
  leadsApi,
  type CalendarEvent,
  type Contact,
  type LeadDetail,
  type LeadLostReason,
  type LeadStage,
  type OfferListRow,
} from "@/lib/api";
import { SALES_CALENDAR } from "@/lib/calendar-config";
import {
  activityIcon,
  describeActivity,
  fmtRange,
  fmtRelative,
  fmtTimestamp,
  camerasCount,
  initials,
  pillClass,
} from "@/lib/calendar-labels";
import {
  LEAD_OPEN_STAGES,
  LEAD_SERVICE_META,
  LEAD_STAGE_META,
  isClosedStage,
  leadSourceLabel,
  lostReasonLabel,
  rottingTip,
  stagePillClass,
  weightedValue,
  LEAD_STAGE_WEIGHT,
  LEAD_KIND_META,
} from "@/lib/sales-labels";
import { cn, formatCurrency, formatDate, installationTypeLabels, joinAddress } from "@/lib/utils";
import { LEAD_KIND_LABELS, serviceLabel } from "@/lib/serviceRegistry";

/**
 * Zakres pobierania aktywności szansy: dwa lata w tył i w przód. Kalendarz
 * pyta o okno, a karta szansy chce WSZYSTKIEGO, co przy niej zaplanowano —
 * przy jednej szansie to i tak kilka wierszy, więc szerokie okno nic nie kosztuje.
 */
const ACTIVITY_WINDOW_DAYS = 730;

const dayOffset = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Główna akcja karty — jedna na etap (ADWERSARZ-3-UX §4.2). */
interface PrimaryAction {
  key: string;
  label: string;
  icon: LucideIcon;
  onClick?: () => void;
  href?: string;
}

export function HandlowyLeadDetails() {
  const { id } = useParams<{ id: string }>();
  const leadId = Number(id);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { canEdit, canView } = usePerms();
  const editable = canEdit("handlowy/leady");
  const canSeeOrders = canView("orders");
  const canSeeObjects = canView("objects");

  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyStage, setBusyStage] = useState(false);

  // Nagłówek: tytuł edytowany na miejscu (reszta pól idzie przez dialog).
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState<string | null>(null);
  const [notesBusy, setNotesBusy] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [lostOpen, setLostOpen] = useState(false);
  /** Arkusz wygranej: `undefined` = zamknięty, `null` = bez wskazanej oferty. */
  const [winOffer, setWinOffer] = useState<number | null | undefined>(undefined);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [contactFormOpen, setContactFormOpen] = useState(false);

  // Dialog wydarzenia (aktywności): jedna instancja, trzy tryby.
  const [evOpen, setEvOpen] = useState(false);
  const [evMode, setEvMode] = useState<CalendarDialogMode>("create");
  const [evEvent, setEvEvent] = useState<CalendarEvent | null>(null);
  const [evPrefill, setEvPrefill] = useState<CalendarEventPrefill | null>(null);
  const [evNonce, setEvNonce] = useState(0);

  const load = useCallback(async () => {
    if (!Number.isFinite(leadId)) return;
    setLoading(true);
    try {
      // Karta i aktywności lecą równolegle: `GET /leads/:id` niesie skróty
      // terminów, ale `ActivityList` pracuje na pełnych wydarzeniach (zna
      // „Zrobione” i „Przełóż”), więc bierzemy je wprost z kalendarza.
      const [leadRes, evRes] = await Promise.all([
        leadsApi.get(leadId),
        calendarApi
          .getEvents({
            department: "handlowy",
            leadId,
            from: dayOffset(-ACTIVITY_WINDOW_DAYS),
            to: dayOffset(ACTIVITY_WINDOW_DAYS),
          })
          .catch(() => ({ data: [] as CalendarEvent[] })),
      ]);
      setLead(leadRes.data ?? null);
      setEvents(evRes.data ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się wczytać szansy.");
    } finally {
      setLoading(false);
    }
  }, [leadId]);

  useEffect(() => {
    void load();
  }, [load]);

  /*
   * `?win=<offerId>` — wejście z edytora oferty („Wygrana — utwórz zlecenie”).
   * Otwieramy arkusz z tą ofertą i czyścimy parametr, żeby odświeżenie albo
   * „wstecz” nie otwierały go ponownie.
   */
  useEffect(() => {
    const raw = searchParams.get("win");
    if (raw == null || !editable) return;
    const n = Number(raw);
    setWinOffer(Number.isInteger(n) && n > 0 ? n : null);
    const next = new URLSearchParams(searchParams);
    next.delete("win");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, editable]);

  const rot = lead ? rottingTip(lead) : null;

  // Telefon: stepper przewija się w bok — bieżący etap ma być widoczny od razu.
  const currentStage = lead?.stage;
  useEffect(() => {
    if (!currentStage) return;
    document
      .querySelector(`[data-testid="lead-stage-${currentStage}"]`)
      ?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [currentStage]);

  const openWin = (offerId: number | null = null) => setWinOffer(offerId);
  const newOffer = () => navigate(`/handlowy/leady/${leadId}/oferta/nowa`);
  const openOffer = (offerId: number) => navigate(`/handlowy/leady/${leadId}/oferta/${offerId}`);

  /*
   * Zmiana etapu (Faza 2): stepper, „Przenieś do…” i panel „Co dalej” wołają
   * `move` — odmowa bramki otwiera arkusz braków dla etapu docelowego, z którego
   * przeniesienie kończy się jednym zapisem. Zwykła edycja szansy bramki nie widzi.
   */
  const stageMove = useLeadStageMove({
    detail: lead,
    onChanged: async () => {
      setError(null);
      await load();
    },
    onWin: () => openWin(null),
    onLost: () => setLostOpen(true),
    onAction: (_l, kind) => (kind === "createOffer" ? newOffer() : setEditOpen(true)),
  });

  const setStage = async (stage: LeadStage) => {
    if (!lead || !editable || stage === lead.stage) return;
    setBusyStage(true);
    try {
      await stageMove.move(lead, stage);
    } finally {
      setBusyStage(false);
    }
  };

  const saveTitle = async () => {
    if (!lead || titleDraft === null) return;
    const next = titleDraft.trim();
    setTitleDraft(null);
    if (!next || next === lead.title) return;
    try {
      await leadsApi.update(lead.id, { title: next });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać tytułu.");
    }
  };

  const saveNotes = async () => {
    if (!lead || notesDraft === null) return;
    setNotesBusy(true);
    try {
      await leadsApi.update(lead.id, { notes: notesDraft.trim() || null });
      setNotesDraft(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać notatki.");
    } finally {
      setNotesBusy(false);
    }
  };

  const removeLead = async () => {
    if (!lead) return;
    if (!window.confirm(`Usunąć szansę „${lead.title}”? Trafi do kosza i da się ją przywrócić.`)) return;
    try {
      await leadsApi.remove(lead.id);
      navigate("/handlowy/leady");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się usunąć szansy.");
    }
  };

  /** Nowa aktywność: szansa i jej opiekun wchodzą do formularza z góry (+ typ, gdy akcja go zna). */
  const planActivity = (extra?: Partial<CalendarEventPrefill>) => {
    if (!lead) return;
    setEvMode("create");
    setEvEvent(null);
    setEvPrefill({
      leadId: lead.id,
      assigneeIds: lead.salespersonId != null ? [lead.salespersonId] : undefined,
      ...extra,
    });
    setEvNonce((n) => n + 1);
    setEvOpen(true);
  };

  const openActivity = (ev: CalendarEvent) => {
    setEvMode(editable && !ev.deletedAt ? "edit" : "view");
    setEvEvent(ev);
    setEvPrefill(null);
    setEvNonce((n) => n + 1);
    setEvOpen(true);
  };

  const weighted = lead ? weightedValue(lead) : 0;

  const stageIndex = lead ? LEAD_STAGE_META[lead.stage]?.order ?? 0 : 0;

  const history = useMemo(() => (lead?.history ?? []).slice(0, 100), [lead]);

  // Kubełki liczy `splitActivities` (wspólne z ekranem Aktywności i pulpitem);
  // horyzont rozciągamy na całe pobrane okno — karta szansy pokazuje WSZYSTKO,
  // co przy niej zaplanowano, a nie tylko najbliższy tydzień.
  const buckets = useMemo(
    () => splitActivities(events, { upcomingDays: ACTIVITY_WINDOW_DAYS, doneDays: ACTIVITY_WINDOW_DAYS }),
    [events]
  );
  /** Następny krok = najbliższa niewykonana aktywność (dziś przed przyszłymi). */
  const nextEvent = buckets.today[0] ?? buckets.upcoming[0] ?? null;
  const activityCount =
    buckets.overdue.length + buckets.today.length + buckets.upcoming.length + buckets.done.length;

  /**
   * Telefon „do klienta”. K1 (bughunt 2026-11-K): najpierw osoba TEJ szansy (kontakt z `leadId`
   * tej szansy — u stałego klienta każda budowa ma swoją), potem kontakt na obiekcie wskazany
   * w szansie i telefon wpisany w szansie, dopiero potem kontakty klienta: decydent (gwiazdka) → pierwszy z numerem.
   */
  const phone = useMemo(() => {
    if (!lead) return null;
    const withPhone = lead.contacts.filter((c) => c.phone);
    const own = withPhone.filter((c) => c.leadId === lead.id);
    const site = lead.siteContactId != null ? withPhone.find((c) => c.id === lead.siteContactId) : undefined;
    return (
      (own.find((c) => c.isPrimary) ?? own[0] ?? site)?.phone ??
      lead.prospectPhone ??
      (withPhone.find((c) => c.isPrimary) ?? withPhone[0])?.phone ??
      null
    );
  }, [lead]);

  if (loading && !lead) {
    return (
      <div className="py-10 text-center text-muted-foreground">
        <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
        Ładowanie szansy…
      </div>
    );
  }

  if (!lead) {
    return (
      <div className="space-y-4">
        <Link to="/handlowy/leady" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" /> Wróć do listy szans
        </Link>
        <EmptyState
          icon={Handshake}
          title="Nie znaleziono szansy"
          description={error ?? "Szansa mogła zostać usunięta albo nie masz do niej dostępu."}
          actionLabel="Lista szans"
          actionHref="/handlowy/leady"
        />
      </div>
    );
  }

  const StageIcon = LEAD_STAGE_META[lead.stage]?.icon ?? Handshake;
  const closed = isClosedStage(lead.stage);
  const hasOrder = lead.orderId != null;
  const openOffers = lead.offers.filter((o) => o.status === "draft" || o.status === "sent");
  // K7: główny „Wygrana” bierze ofertę wysłaną, a gdy otwarta jest dokładnie jedna — tę jedną.
  const sentOffer = lead.offers.find((o) => o.status === "sent") ?? null;
  const primaryWinOffer = sentOffer ?? (openOffers.length === 1 ? openOffers[0] : null);
  const draftOffer = lead.offers.find((o) => o.status === "draft") ?? null;
  /** Wygraną da się jeszcze zrobić: szansa otwarta albo wygrana bez zlecenia (dokończenie). */
  const canWin = editable && !hasOrder && lead.stage !== "przegrany";

  /*
   * GŁÓWNA AKCJA — jedna na etap. Wygrana ze zleceniem: pokazujemy zlecenie;
   * wygrana bez zlecenia (przerwane): „Dokończ zlecenie”.
   */
  const primary: PrimaryAction | null = (() => {
    if (lead.stage === "wygrany") {
      if (hasOrder) {
        return canSeeOrders
          ? { key: "order", label: `Zlecenie ${lead.orderNumber ?? ""}`.trim(), icon: ClipboardList, href: `/orders/${lead.orderId}` }
          : null;
      }
      return editable ? { key: "resume", label: "Dokończ zlecenie", icon: Trophy, onClick: () => openWin(null) } : null;
    }
    if (!editable || lead.stage === "przegrany") return null;
    if (lead.stage === "negocjacje" || (lead.stage === "oferta" && sentOffer)) {
      return { key: "win", label: lead.kind === "odnowienie" ? "Wygrana — zmień warunki" : "Wygrana — utwórz zlecenie", icon: Trophy, onClick: () => openWin(primaryWinOffer?.id ?? null) };
    }
    if (lead.stage === "oferta" && draftOffer) {
      return { key: "draft", label: "Dokończ ofertę", icon: FileText, onClick: () => openOffer(draftOffer.id) };
    }
    if (lead.stage === "wizja" || lead.stage === "oferta") {
      return { key: "offer", label: "Zrób ofertę", icon: FilePlus2, onClick: newOffer };
    }
    if (lead.stage === "kontakt") {
      return { key: "visit", label: "Umów wizję", icon: MapPin, onClick: () => planActivity({ type: "wizja" }) };
    }
    // Nowy: pierwsza rozmowa.
    return phone
      ? { key: "call", label: "Zadzwoń", icon: Phone, href: `tel:${phone}` }
      : { key: "plan", label: "Zaplanuj kontakt", icon: CalendarPlus, onClick: () => planActivity({ type: "telefon" }) };
  })();

  const primaryButton = (cls?: string) =>
    primary ? (
      primary.href ? (
        <Button asChild className={cls} data-testid="lead-primary">
          {primary.href.startsWith("tel:") ? (
            <a href={primary.href}>
              <primary.icon className="mr-1.5 h-4 w-4" />
              {primary.label}
            </a>
          ) : (
            <Link to={primary.href}>
              <primary.icon className="mr-1.5 h-4 w-4" />
              {primary.label}
            </Link>
          )}
        </Button>
      ) : (
        <Button className={cls} onClick={primary.onClick} data-testid="lead-primary">
          <primary.icon className="mr-1.5 h-4 w-4" />
          {primary.label}
        </Button>
      )
    ) : null;

  /** Pozycje „⋯” — na telefonie także to, czego nie zmieścił dolny pasek. */
  /*
   * G12 (bughunt 2026-11, ekipa A): wygranej ze zleceniem albo z zapisanymi na obiekcie
   * nowymi warunkami nie da się wyrzucić do kosza (409 `LEAD_HAS_ORDER`) — pozycja
   * zostaje, ale nieaktywna i z powodem, zamiast błędu po kliknięciu.
   */
  const deleteBlocked =
    hasOrder
      ? `Szansa ma zlecenie${lead.orderNumber ? ` ${lead.orderNumber}` : ""} — najpierw usuń zlecenie`
      : lead.stage === "wygrany" && lead.kind === "odnowienie"
        ? "Nowe warunki z tej szansy są zapisane na obiekcie — wygranej nie usuwa się"
        : null;
  const moreItems: { key: string; label: string; icon: LucideIcon; onClick: () => void; destructive?: boolean; mobileOnly?: boolean; disabledReason?: string | null }[] = [
    { key: "move", label: "Przenieś do…", icon: ArrowRightLeft, onClick: () => setMoveOpen(true) },
    ...(primary?.key !== "offer" ? [{ key: "offer", label: "Nowa oferta", icon: FilePlus2, onClick: newOffer, mobileOnly: true }] : []),
    ...(canWin && primary?.key !== "win" && primary?.key !== "resume"
      ? [{ key: "win", label: lead.kind === "odnowienie" ? "Wygrana — zmień warunki" : "Wygrana — utwórz zlecenie", icon: Trophy, onClick: () => openWin(primaryWinOffer?.id ?? null), mobileOnly: true }]
      : []),
    ...(!closed ? [{ key: "lost", label: "Przegrana…", icon: XCircle, onClick: () => setLostOpen(true), mobileOnly: true }] : []),
    { key: "edit", label: "Edytuj szansę", icon: Pencil, onClick: () => setEditOpen(true) },
    { key: "delete", label: "Usuń szansę (kosz)", icon: Trash2, onClick: () => void removeLead(), destructive: true, disabledReason: deleteBlocked },
  ];

  return (
    <div className="space-y-4 pb-24 md:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/handlowy/leady"
          className="inline-flex min-h-[44px] items-center gap-1 text-sm text-muted-foreground hover:text-foreground md:min-h-0"
        >
          <ArrowLeft className="h-4 w-4" /> Szanse sprzedaży
        </Link>
        {editable && (
          <div className="hidden flex-wrap items-center gap-2 md:flex" data-testid="lead-actions">
            {primaryButton("h-9")}
            <Button size="sm" variant="outline" onClick={() => planActivity()} data-testid="lead-plan-activity">
              <CalendarPlus className="mr-1.5 h-4 w-4" />
              Nowa aktywność
            </Button>
            {primary?.key !== "offer" && (
              <Button size="sm" variant="outline" onClick={newOffer} data-testid="lead-new-offer">
                <FilePlus2 className="mr-1.5 h-4 w-4" />
                Nowa oferta
              </Button>
            )}
            {canWin && primary?.key !== "win" && primary?.key !== "resume" && (
              <Button size="sm" variant="outline" onClick={() => openWin(primaryWinOffer?.id ?? null)} data-testid="lead-mark-won">
                <Trophy className="mr-1.5 h-4 w-4 text-emerald-600" />
                Wygrana
              </Button>
            )}
            {!closed && (
              <Button size="sm" variant="outline" onClick={() => setLostOpen(true)} data-testid="lead-mark-lost">
                <XCircle className="mr-1.5 h-4 w-4 text-red-600" />
                Przegrana
              </Button>
            )}
            {/* Edycja, przeniesienie i kosz w „⋯” — kosz nie stoi już tuż obok ołówka. */}
            <Button size="sm" variant="ghost" onClick={() => setMoreOpen(true)} aria-label="Więcej akcji" data-testid="lead-more" {...tip("Więcej: przenieś, edytuj, usuń")}>
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>

      {!editable && <ReadOnlyBanner />}

      <SalesNoticeBar />

      {(error || stageMove.error) && (
        <p
          className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
          data-testid="lead-error"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {error ?? stageMove.error}
        </p>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {titleDraft === null ? (
            <h1
              className="break-words text-2xl font-semibold tracking-tight"
              data-testid="lead-title"
              onDoubleClick={() => editable && setTitleDraft(lead.title)}
            >
              {lead.title}
            </h1>
          ) : (
            <span className="flex items-center gap-1.5">
              <Input
                autoFocus
                value={titleDraft}
                data-testid="lead-title-input"
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void saveTitle();
                  if (e.key === "Escape") setTitleDraft(null);
                }}
                className="h-11 w-[26rem] max-w-full text-lg font-semibold md:h-9"
              />
              <Button size="sm" className="h-11 md:h-9" onClick={() => void saveTitle()}>
                <Check className="h-4 w-4" />
              </Button>
            </span>
          )}
          <span className={stagePillClass(lead.stage)} data-testid="lead-stage-pill">
            <StageIcon className="h-3.5 w-3.5" aria-hidden />
            {LEAD_STAGE_META[lead.stage]?.label ?? lead.stage}
          </span>
          {lead.kind && lead.kind !== "nowy_obiekt" && (
            <span className={pillClass(LEAD_KIND_META[lead.kind]?.tone ?? "muted")} {...tip(LEAD_KIND_META[lead.kind]?.hint ?? "")} data-testid="lead-kind-pill">
              {LEAD_KIND_LABELS[lead.kind] ?? lead.kind}
            </span>
          )}
          {rot && (
            <span className={pillClass("amber")} {...tip(rot)} data-testid="lead-rotting">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
              Wymaga uwagi
            </span>
          )}
          {editable && titleDraft === null && (
            <button
              type="button"
              onClick={() => setTitleDraft(lead.title)}
              {...tip("Zmień tytuł")}
              className="inline-flex h-10 w-10 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground md:h-auto md:w-auto md:p-1"
              aria-label="Zmień tytuł"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {lead.clientLabel || "Klient nieokreślony"}
          {lead.salespersonName ? ` · opiekun: ${lead.salespersonName}` : " · bez opiekuna"}
          {lead.source ? ` · źródło: ${leadSourceLabel(lead.source)}` : ""}
        </p>

        {/* Stepper etapów: klik = PATCH. Zamknięcia stoją poza ścieżką — mają
            własne akcje (arkusz wygranej, powód przegranej). Na telefonie
            przewijany w bok, z celami 44 px. */}
        <div className="-mx-1 flex items-center gap-1 overflow-x-auto px-1 pb-1 md:flex-wrap md:overflow-visible md:pb-0" data-testid="lead-stepper">
          {LEAD_OPEN_STAGES.map((s) => {
            const meta = LEAD_STAGE_META[s];
            const Icon = meta.icon;
            const done = meta.order < stageIndex;
            const current = s === lead.stage;
            // Kłódka = etap naprzód, którego bramka jeszcze nie przepuści (liczba braków
            // z backendu). Klik i tak działa — otwiera arkusz braków tego etapu.
            const locked = !current && !hasOrder ? blockedCount(lead, s) ?? 0 : 0;
            const skipped = lead.kind === "odnowienie" && s === "wizja";
            return (
              <button
                key={s}
                type="button"
                disabled={!editable || busyStage || current || hasOrder}
                onClick={() => void setStage(s)}
                data-testid={`lead-stage-${s}`}
                data-locked={locked > 0 ? locked : undefined}
                {...tip(
                  locked > 0
                    ? `${meta.hint} — brakuje ${locked}; kliknij, by uzupełnić`
                    : skipped
                      ? "Odnowienie pomija wizję — można przejść od razu do oferty"
                      : meta.hint
                )}
                className={cn(
                  "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors md:h-8 md:px-2.5",
                  current && "border-primary bg-primary/10 text-primary",
                  !current && done && "bg-muted text-muted-foreground",
                  !current && !done && "text-muted-foreground hover:bg-muted",
                  !editable && "cursor-default"
                )}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden />
                <span className={cn(skipped && "line-through decoration-muted-foreground/60")}>{meta.label}</span>
                {locked > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] tabular-nums text-muted-foreground">
                    <Lock className="h-3 w-3" aria-label="zablokowany" />
                    {locked}
                  </span>
                )}
              </button>
            );
          })}
          {closed && (
            <span className={cn(stagePillClass(lead.stage), "ml-1 shrink-0")}>
              {LEAD_STAGE_META[lead.stage].label}
              {lead.lostReason ? ` — ${lostReasonLabel(lead.lostReason)}` : ""}
            </span>
          )}
        </div>
      </div>

      {/* PANEL „CO DALEJ” (Faza 2): braki do następnego etapu z backendu, edycja
          w miejscu, pasek kompletności, główna akcja przy komplecie. */}
      <LeadNextPanel
        lead={lead}
        editable={editable}
        onSaved={() => void load()}
        onAdvance={(s) => void setStage(s)}
        onWin={() => openWin(primaryWinOffer?.id ?? null)}
        onOpenSheet={(target, items) => stageMove.openGate(lead, target, items)}
        onAction={(kind) => (kind === "createOffer" ? newOffer() : setEditOpen(true))}
      />

      {lead.stage === "wygrany" && !hasOrder && editable && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
          data-testid="lead-resume-hint"
        >
          <span>Szansa jest wygrana, ale zlecenie nie powstało — dokończ je, dane są już wypełnione.</span>
          <Button size="sm" className="h-11 md:h-8" onClick={() => openWin(null)}>
            <Trophy className="mr-1.5 h-4 w-4" /> Dokończ zlecenie
          </Button>
        </div>
      )}

      {/*
        Siatka: na telefonie jedna kolumna w kolejności Następny krok → fakty
        (klient, kontakty, oferty, obiekt) → aktywności i oś czasu (W10). Na
        desktopie fakty stoją w prawej kolumnie przez oba wiersze; pierwszy
        wiersz ma wysokość „Następnego kroku” (auto), drugi bierze resztę (1fr),
        więc między następnym krokiem a aktywnościami nie powstaje dziura.
      */}
      <div className="grid gap-4 lg:grid-cols-3 lg:grid-rows-[auto_1fr]">
        <Card className="min-w-0 lg:col-span-2">
          <CardContent className="p-4">
            <Section icon={Clock} title="Następny krok" id="lead-next">
              {nextEvent ? (
                <ActivityList
                  events={[nextEvent]}
                  grouping={buckets.today.includes(nextEvent) ? "today" : "upcoming"}
                  testIdPrefix="lead-next"
                  onOpen={openActivity}
                  onDone={() => void load()}
                  onPostpone={() => void load()}
                />
              ) : closed ? (
                <p className="text-sm text-muted-foreground">
                  Szansa zamknięta — następny krok nie jest już potrzebny.
                </p>
              ) : (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-300 bg-red-50 px-3 py-3 dark:border-red-500/40 dark:bg-red-500/10"
                  data-testid="lead-no-next"
                >
                  <p className="text-sm font-medium text-red-700 dark:text-red-300">
                    Brak zaplanowanej następnej aktywności — szansa bez następnego kroku umiera po cichu.
                  </p>
                  {editable && (
                    <Button size="sm" className="h-11 md:h-8" onClick={() => planActivity()} data-testid="lead-plan-next">
                      <CalendarPlus className="mr-1.5 h-4 w-4" />
                      Zaplanuj następną aktywność
                    </Button>
                  )}
                </div>
              )}
            </Section>
          </CardContent>
        </Card>

        {/* --- Fakty (prawa kolumna na desktopie, druga sekcja na telefonie) --- */}
        <div className="min-w-0 space-y-4 lg:col-start-3 lg:row-span-2 lg:row-start-1">
          <Card>
            <CardContent className="space-y-4 p-4">
              <Section icon={Users} title="Klient" id="lead-client">
                <div className="space-y-1 text-sm">
                  {lead.contractorId ? (
                    <>
                      {canView("contractors") ? (
                        <Link
                          to={`/contractors?contractorId=${lead.contractorId}`}
                          className="font-medium text-primary hover:underline"
                        >
                          {lead.contractorName ?? `Kontrahent #${lead.contractorId}`}
                        </Link>
                      ) : (
                        <p className="font-medium">{lead.contractorName ?? `Kontrahent #${lead.contractorId}`}</p>
                      )}
                      <p className="text-xs text-muted-foreground">Kontrahent w kartotece</p>
                    </>
                  ) : (
                    <>
                      <p className="font-medium">{lead.prospectName ?? "Prospekt bez nazwy"}</p>
                      {lead.prospectNip && <p className="text-xs text-muted-foreground">NIP {lead.prospectNip}</p>}
                    </>
                  )}
                  {(lead.prospectPhone || lead.prospectEmail) && (
                    <p className="flex flex-wrap gap-x-3 text-xs">
                      {lead.prospectPhone && (
                        <a href={`tel:${lead.prospectPhone}`} className="inline-flex min-h-[32px] items-center gap-1 text-primary hover:underline max-md:min-h-[44px]">
                          <Phone className="h-3 w-3" /> {lead.prospectPhone}
                        </a>
                      )}
                      {lead.prospectEmail && (
                        <a href={`mailto:${lead.prospectEmail}`} className="inline-flex min-h-[32px] items-center gap-1 text-primary hover:underline max-md:min-h-[44px]">
                          <Mail className="h-3 w-3" /> {lead.prospectEmail}
                        </a>
                      )}
                    </p>
                  )}
                  {!lead.contractorId && (
                    <p className="text-xs text-muted-foreground">
                      Klient trafi do kartoteki przy wygranej („Wygrana — utwórz zlecenie”).
                    </p>
                  )}
                </div>
              </Section>

              <Section
                icon={UserPlus}
                title="Kontakty"
                id="lead-contacts"
                action={
                  editable ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-10 md:h-8"
                      onClick={() => setContactFormOpen((o) => !o)}
                      data-testid="lead-contact-add"
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      Dodaj
                    </Button>
                  ) : undefined
                }
              >
                <div className="space-y-2">
                  {lead.contacts.length === 0 && !contactFormOpen && (
                    <p className="text-sm text-muted-foreground">
                      Brak osób kontaktowych — bez nazwiska i telefonu szansa wisi w próżni.
                    </p>
                  )}
                  {lead.contacts.map((c) => (
                    <ContactRow key={c.id} contact={c} editable={editable} onChanged={load} />
                  ))}
                  {contactFormOpen && editable && (
                    <LeadContactForm
                      leadId={lead.id}
                      contractorId={lead.contractorId}
                      onCancel={() => setContactFormOpen(false)}
                      onSaved={async () => {
                        setContactFormOpen(false);
                        await load();
                      }}
                    />
                  )}
                </div>
              </Section>

              <Section
                icon={FileText}
                title={`Oferty${lead.offers.length ? ` (${lead.offers.length})` : ""}`}
                id="lead-offers"
                action={
                  editable && lead.offers.length > 0 ? (
                    <Button size="sm" variant="ghost" className="h-10 md:h-8" onClick={newOffer} data-testid="lead-offer-add">
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      {lead.offers.length ? "Wariant" : "Nowa"}
                    </Button>
                  ) : undefined
                }
              >
                {lead.offers.length === 0 ? (
                  <div className="space-y-2" data-testid="lead-offers-empty">
                    <p className="text-sm text-muted-foreground">Brak ofert.</p>
                    {editable && (
                      <Button size="sm" variant="outline" className="h-11 md:h-8" onClick={newOffer}>
                        <FilePlus2 className="mr-1.5 h-4 w-4" />
                        Zrób ofertę
                      </Button>
                    )}
                  </div>
                ) : (
                  <ul className="space-y-1.5" data-testid="lead-offer-list">
                    {lead.offers.map((o) => (
                      <OfferRow
                        key={o.id}
                        offer={o}
                        canWin={canWin && openOffers.length > 1 && (o.status === "draft" || o.status === "sent")} /* K7: przy jednej ofercie wystarcza główny „Wygrana” */
                        onOpen={() => openOffer(o.id)}
                        onWin={() => openWin(o.id)}
                      />
                    ))}
                  </ul>
                )}
                {openOffers.length > 1 && !closed && (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    Przy wygranej wybierzesz jedną — pozostałe otwarte zamkną się same.
                  </p>
                )}
              </Section>

              {/* Faza 3: projekt CCTV z karty szansy (opcjonalny, nigdy nie blokuje etapu). */}
              <Section icon={PencilRuler} title="Projekt CCTV" id="lead-project-section">
                <LeadProjectSection lead={lead} editable={editable} onLeadChanged={() => void load()} />
              </Section>

              <Section icon={Building2} title="Obiekt" id="lead-object">
                <ObjectFacts lead={lead} canSeeObjects={canSeeObjects} />
              </Section>

              <Section icon={Banknote} title="Wartość" id="lead-value">
                <dl className="space-y-1.5 text-sm">
                  <Row
                    label="Abonament"
                    value={lead.estimatedMonthly != null ? `${formatCurrency(lead.estimatedMonthly)}/mies.` : "—"}
                  />
                  <Row
                    label="Wdrożenie"
                    value={lead.estimatedSetup != null ? formatCurrency(lead.estimatedSetup) : "—"}
                  />
                  <Row
                    label={`Ważony abonament (etap ${LEAD_STAGE_WEIGHT[lead.stage]}%)`}
                    value={`${formatCurrency(weighted)}/mies.`}
                  />
                  <Row
                    label="Przewidywane zamknięcie"
                    value={lead.expectedCloseDate ? formatDate(lead.expectedCloseDate) : "—"}
                  />
                  <Row
                    label="Ostatni kontakt"
                    value={lead.lastActivityAt ? fmtRelative(lead.lastActivityAt) : "—"}
                  />
                </dl>
                {lead.services.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {lead.services.map((s) => {
                      const meta = LEAD_SERVICE_META[s];
                      if (!meta) return null;
                      const Icon = meta.icon;
                      return (
                        <span key={s} className={pillClass(meta.tone, { compact: true })}>
                          <Icon className="h-2.5 w-2.5" aria-hidden />
                          {meta.label}
                        </span>
                      );
                    })}
                  </div>
                )}
              </Section>

              <Section icon={ClipboardList} title="Zlecenie" id="lead-order">
                {lead.orders.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {/* H9 (bughunt 2026-11): odnowienie NIE tworzy zlecenia (decyzja właściciela). */}
                    {lead.kind === "odnowienie"
                      ? "Odnowienie nie tworzy zlecenia — wygrana zapisze nowe warunki prosto na obiekcie (wpis w historii obiektu)."
                      : closed
                        ? "Zlecenia nie ma."
                        : "Zlecenie powstaje razem z wygraną — „Wygrana — utwórz zlecenie” wypełni je z oferty i szansy."}
                  </p>
                ) : (
                  <ul className="space-y-1.5 text-sm">
                    {lead.orders.map((o) => (
                      <li key={o.id}>
                        {canSeeOrders ? (
                          <Link to={`/orders/${o.id}`} className="text-primary hover:underline">
                            {o.orderNumber}
                          </Link>
                        ) : (
                          <span className="font-medium">{o.orderNumber}</span>
                        )}
                        <span className="ml-2 text-xs text-muted-foreground">{o.objectName}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section icon={NotebookPen} title="Notatka" id="lead-notes">
                {notesDraft === null ? (
                  <div className="space-y-2">
                    {lead.notes ? (
                      <MdPreview body={lead.notes} />
                    ) : (
                      <p className="text-sm text-muted-foreground">Brak notatki.</p>
                    )}
                    {editable && (
                      <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => setNotesDraft(lead.notes ?? "")}>
                        <Pencil className="mr-1.5 h-3.5 w-3.5" />
                        {lead.notes ? "Edytuj notatkę" : "Dodaj notatkę"}
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Textarea
                      rows={6}
                      autoFocus
                      value={notesDraft}
                      data-testid="lead-notes-input"
                      onChange={(e) => setNotesDraft(e.target.value)}
                      placeholder="Ustalenia, potrzeby, konkurencja… (prosty markdown: **pogrubienie**, listy)"
                    />
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void saveNotes()} disabled={notesBusy}>
                        {notesBusy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                        Zapisz
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setNotesDraft(null)} disabled={notesBusy}>
                        Anuluj
                      </Button>
                    </div>
                  </div>
                )}
              </Section>
            </CardContent>
          </Card>
        </div>

        {/* --- Praca: aktywności i oś czasu --- */}
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Card>
            <CardContent className="p-4">
              <Section
                icon={CalendarPlus}
                title="Aktywności"
                id="lead-activities"
                action={
                  editable ? (
                    <Button size="sm" variant="ghost" className="h-10 md:h-8" onClick={() => planActivity()}>
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      Dodaj
                    </Button>
                  ) : undefined
                }
              >
                <div className="space-y-4" data-testid="lead-activity-list">
                  {activityCount === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      Nic jeszcze nie zaplanowano ani nie wykonano.
                    </p>
                  ) : (
                    (
                      [
                        ["Zaległe", "overdue", buckets.overdue],
                        ["Dziś", "today", buckets.today],
                        ["Nadchodzące", "upcoming", buckets.upcoming],
                        ["Wykonane", "done", buckets.done],
                      ] as [string, ActivityGroup, CalendarEvent[]][]
                    ).map(([label, group, list]) =>
                      list.length === 0 ? null : (
                        <div key={group} className="space-y-1.5">
                          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            <span
                              className={pillClass(
                                group === "overdue" ? "red" : group === "done" ? "muted" : "sky",
                                { compact: true }
                              )}
                            >
                              {list.length}
                            </span>
                            {label}
                          </p>
                          <ActivityList
                            events={list}
                            grouping={group}
                            testIdPrefix={`lead-${group}`}
                            onOpen={openActivity}
                            onDone={() => void load()}
                            onPostpone={() => void load()}
                          />
                        </div>
                      )
                    )
                  )}
                </div>
              </Section>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <Section icon={History} title="Oś czasu" id="lead-history">
                {history.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Brak historii dla tej szansy.</p>
                ) : (
                  <ol className="relative ml-3 border-l pl-5" data-testid="lead-timeline">
                    {history.map((entry) => {
                      const Icon = activityIcon(entry.action);
                      return (
                        <li key={`${entry.entityType}-${entry.id}`} className="relative pb-4 last:pb-0">
                          <span
                            aria-hidden
                            className="absolute -left-[1.6rem] top-1 flex h-4 w-4 items-center justify-center rounded-full bg-muted-foreground/60 ring-4 ring-background"
                          >
                            <Icon className="h-2.5 w-2.5 text-white" />
                          </span>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 space-y-0.5">
                              <p className="text-sm">{describeActivity(entry)}</p>
                              {entry.event && (
                                <p className="text-xs text-muted-foreground">
                                  {entry.event.title} ·{" "}
                                  {fmtRange(entry.event.startAt, entry.event.endAt, entry.event.allDay)}
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {entry.userLabel && (
                                <span
                                  {...tip(`Autor zmiany: ${entry.userLabel}`)}
                                  className="hidden h-5 w-5 items-center justify-center rounded-full bg-muted text-[9px] font-semibold uppercase text-muted-foreground sm:inline-flex"
                                >
                                  {initials(entry.userLabel)}
                                </span>
                              )}
                              <time
                                dateTime={entry.createdAt}
                                {...tip(fmtTimestamp(entry.createdAt))}
                                className="whitespace-nowrap text-xs text-muted-foreground"
                              >
                                {fmtRelative(entry.createdAt)}
                              </time>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </Section>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* --- Telefon: przyklejony dolny pasek z główną akcją (wzorzec AdminCompany) --- */}
      {editable && (
        <div
          className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden"
          data-testid="lead-bottom-bar"
        >
          <div className="flex items-center gap-2">
            {phone && primary?.key !== "call" && (
              <Button asChild variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label="Zadzwoń">
                <a href={`tel:${phone}`}>
                  <Phone className="h-4 w-4" />
                </a>
              </Button>
            )}
            <Button
              variant="outline"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => planActivity()}
              aria-label="Zaplanuj aktywność"
              data-testid="lead-bottom-plan"
            >
              <CalendarPlus className="h-4 w-4" />
            </Button>
            <div className="min-w-0 flex-1">
              {primaryButton("h-11 w-full") ?? (
                <Button variant="outline" className="h-11 w-full" onClick={() => setMoveOpen(true)}>
                  <ArrowRightLeft className="mr-1.5 h-4 w-4" /> Przenieś do…
                </Button>
              )}
            </div>
            <Button
              variant="outline"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => setMoreOpen(true)}
              aria-label="Więcej akcji"
              data-testid="lead-bottom-more"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* „⋯” — arkusz akcji z wierszami 48 px (telefon: od dołu). */}
      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent
          className="bottom-0 top-auto translate-y-0 gap-3 rounded-t-xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:bottom-auto sm:top-[50%] sm:max-w-sm sm:translate-y-[-50%] sm:rounded-lg"
          data-testid="lead-more-sheet"
        >
          <DialogHeader className="text-left">
            <DialogTitle>Akcje szansy</DialogTitle>
            <DialogDescription className="truncate">{lead.title}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            {moreItems.map((it) => (
              <button
                key={it.key}
                type="button"
                disabled={!!it.disabledReason}
                onClick={() => {
                  setMoreOpen(false);
                  it.onClick();
                }}
                data-testid={`lead-more-${it.key}`}
                className={cn(
                  "flex min-h-12 w-full items-center gap-3 rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent",
                  it.mobileOnly && "md:hidden",
                  it.destructive && "text-destructive"
                )}
              >
                <it.icon className="h-4 w-4 shrink-0" aria-hidden />
                <span className="min-w-0">
                  {it.label}
                  {it.disabledReason && (
                    <span className="block text-xs text-muted-foreground" data-testid={`lead-more-${it.key}-reason`}>
                      {it.disabledReason}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {moveOpen && (
        <LeadMoveSheet
          open
          title={lead.title}
          stage={lead.stage}
          hasOrder={hasOrder}
          readiness={lead.readiness}
          kind={lead.kind}
          onClose={() => setMoveOpen(false)}
          onPick={(s) => void setStage(s)}
        />
      )}

      {stageMove.sheet}

      {editOpen && (
        <LeadDialog
          open={editOpen}
          mode="edit"
          lead={lead}
          onClose={() => setEditOpen(false)}
          onSaved={() => void load()}
        />
      )}

      {lostOpen && (
        <LeadLostDialog
          open
          leadTitle={lead.title}
          onClose={() => setLostOpen(false)}
          onConfirm={async (reason: LeadLostReason, note) => {
            await leadsApi.setStage(lead.id, { stage: "przegrany", lostReason: reason, lostNote: note });
            await load();
          }}
        />
      )}

      {winOffer !== undefined && (
        <LeadWinSheet
          open
          leadId={lead.id}
          initialOfferId={winOffer}
          onClose={() => setWinOffer(undefined)}
          onWon={() => void load()}
        />
      )}

      {evOpen && (
        <CalendarEventDialog
          key={evNonce}
          config={SALES_CALENDAR}
          open={evOpen}
          mode={evMode}
          event={evEvent}
          prefill={evPrefill}
          onClose={() => setEvOpen(false)}
          onSaved={() => {
            setEvOpen(false);
            void load();
          }}
          onDeleted={() => {
            setEvOpen(false);
            void load();
          }}
          onEdit={editable ? () => setEvMode("edit") : undefined}
          onPlanNext={(prefill) => {
            // „Zaplanuj następną” z wykonanej aktywności: ten sam dialog, tryb create.
            setEvMode("create");
            setEvEvent(null);
            setEvPrefill({
              leadId: prefill.leadId ?? lead.id,
              assigneeIds: prefill.assigneeIds,
            });
            setEvNonce((n) => n + 1);
            setEvOpen(true);
          }}
        />
      )}
    </div>
  );
}

/** Wiersz oferty na karcie szansy: numer, status, kwoty i akcje (otwórz / wygrana). */
function OfferRow({
  offer,
  canWin,
  onOpen,
  onWin,
}: {
  offer: OfferListRow;
  canWin: boolean;
  onOpen: () => void;
  onWin: () => void;
}) {
  const meta = OFFER_STATUS_META[offer.status];
  const monthly = offer.totals?.monthlyTotal ?? 0;
  const oneTime = offer.totals?.oneTimePayable ?? 0;
  return (
    <li className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm" data-testid={`lead-offer-${offer.id}`}>
      <button type="button" onClick={onOpen} className="min-h-[40px] min-w-0 flex-1 text-left">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="truncate font-medium text-primary hover:underline">{offer.number}</span>
          {meta && <span className={pillClass(meta.tone, { compact: true })}>{meta.label}</span>}
        </span>
        <span className="block text-xs tabular-nums text-muted-foreground">
          {formatCurrency(monthly)}/mies.
          {oneTime > 0 ? ` · jednorazowo ${formatCurrency(oneTime)}` : ""}
        </span>
      </button>
      {canWin && (
        <Button
          size="sm"
          variant="ghost"
          className="h-10 shrink-0 px-2 md:h-8"
          onClick={onWin}
          data-testid={`lead-offer-win-${offer.id}`}
          {...tip("Wygrana z tą ofertą — utwórz zlecenie")}
        >
          <Trophy className="h-4 w-4 text-emerald-600" />
          <span className="ml-1 hidden sm:inline">Wygrana</span>
        </Button>
      )}
    </li>
  );
}

/** Obiekt szansy: skrót z kartoteki (Faza 1) albo dane z lejka (nowy obiekt). */
function ObjectFacts({ lead, canSeeObjects }: { lead: LeadDetail; canSeeObjects: boolean }): ReactNode {
  const o = lead.object ?? null;
  if (o) {
    const address = joinAddress(o.address, o.city);
    return (
      <div className="space-y-1 text-sm" data-testid="lead-object-summary">
        {canSeeObjects ? (
          <Link
            to={`/objects/${o.id}`}
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            data-testid="lead-object-link"
          >
            {o.name}
            <ExternalLink className="h-3 w-3" />
          </Link>
        ) : (
          <p className="font-medium">{o.name}</p>
        )}
        <p className="text-xs text-muted-foreground">Obiekt z kartoteki — wygrana nie założy nowego.</p>
        {o.objectKind && <p className="text-xs text-muted-foreground">{o.objectKind}</p>}
        {address && (
          <p className="flex items-start gap-1 text-xs text-muted-foreground">
            <MapPin className="mt-0.5 h-3 w-3 shrink-0" />
            {address}
          </p>
        )}
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {o.services.length > 0 && <span>{o.services.map((s) => serviceLabel(s)).join(", ")}</span>}
          {o.cameraCount != null && o.cameraCount > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <Camera className="h-3 w-3" /> {camerasCount(o.cameraCount)}
            </span>
          )}
          {o.monthlyTotal != null && o.monthlyTotal > 0 && <span>abonament {formatCurrency(o.monthlyTotal)}/mies.</span>}
          {o.salespersonName && <span>opiekun: {o.salespersonName}</span>}
        </p>
        <LeadPlanFacts lead={lead} />
        {(o.mapsUrl || (o.lat != null && o.lng != null)) && (
          <a
            href={o.mapsUrl ?? `https://www.google.com/maps?q=${o.lat},${o.lng}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-[44px] items-center gap-1 text-xs text-primary hover:underline sm:min-h-[32px]"
          >
            <MapPin className="h-3 w-3" /> Pokaż na mapie
          </a>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-1 text-sm">
      {lead.objectId ? (
        canSeeObjects ? (
          <Link
            to={`/objects/${lead.objectId}`}
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            data-testid="lead-object-link"
          >
            {lead.objectName ?? `Obiekt #${lead.objectId}`}
            <ExternalLink className="h-3 w-3" />
          </Link>
        ) : (
          <p className="font-medium">{lead.objectName ?? `Obiekt #${lead.objectId}`}</p>
        )
      ) : lead.plannedObjectName ? (
        <>
          <p className="font-medium">{lead.plannedObjectName}</p>
          <p className="text-xs text-muted-foreground">Nowy obiekt — powstanie przy wygranej.</p>
        </>
      ) : (
        <p className="text-muted-foreground">Nowy obiekt — powstanie przy wygranej.</p>
      )}
      {lead.objectKind && <p className="text-xs text-muted-foreground">{lead.objectKind}</p>}
      {(lead.address || lead.city) && (
        <p className="flex items-start gap-1 text-xs text-muted-foreground">
          <MapPin className="mt-0.5 h-3 w-3 shrink-0" />
          {joinAddress(lead.address, lead.city)}
        </p>
      )}
      {lead.mapsUrl && (
        <a
          href={lead.mapsUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-[44px] items-center gap-1 text-xs text-primary hover:underline sm:min-h-[32px]"
        >
          <MapPin className="h-3 w-3" /> Pokaż na mapie
        </a>
      )}
      <LeadPlanFacts lead={lead} />
    </div>
  );
}

/**
 * Ustalenia szansy pod zlecenie (Faza 2): typ instalacji, kamery, start, umowa,
 * kontakt na obiekcie, e-mail do faktur. Tylko te, które są wpisane — puste
 * pola pokaże panel „Co dalej” (osobny agent, po bramkach backendu).
 */
function LeadPlanFacts({ lead }: { lead: LeadDetail }): ReactNode {
  const items: [string, string][] = [];
  if (lead.kind && lead.kind !== "nowy_obiekt") items.push(["Rodzaj", LEAD_KIND_LABELS[lead.kind] ?? lead.kind]);
  if (lead.installationType) items.push(["Instalacja", installationTypeLabels[lead.installationType] ?? lead.installationType]);
  if (lead.cameraCount != null) items.push(["Kamery", String(lead.cameraCount)]);
  if (lead.serviceStartDate) items.push(["Start usługi", formatDate(lead.serviceStartDate)]);
  if (lead.contractMonths != null) items.push(["Umowa", `${lead.contractMonths} mies.`]);
  if (lead.siteContactName) items.push(["Kontakt na obiekcie", lead.siteContactName]);
  if (lead.invoiceEmail) items.push(["E-mail do faktur", lead.invoiceEmail]);
  if (items.length === 0) return null;
  return (
    <dl className="mt-1.5 space-y-0.5 text-xs" data-testid="lead-plan-facts">
      {items.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-2">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 truncate text-right">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Wiersz „etykieta — wartość” w kolumnie faktów. */
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
/** Osoba kontaktowa na karcie: gwiazdka = główna u kontrahenta. */
function ContactRow({
  contact,
  editable,
  onChanged,
}: {
  contact: Contact;
  editable: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const name = contact.fullName || `${contact.firstName} ${contact.lastName}`.trim();
  const togglePrimary = async () => {
    if (!editable || busy) return;
    setBusy(true);
    try {
      await contactsApi.update(contact.id, { isPrimary: !contact.isPrimary });
      await onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-start justify-between gap-2 rounded-md border px-2.5 py-2 text-sm">
      <div className="min-w-0">
        <p className="truncate font-medium">
          {name}
          {contact.role ? <span className="text-muted-foreground"> — {contact.role}</span> : null}
        </p>
        <p className="flex flex-wrap gap-2 text-xs">
          {contact.phone && (
            <a href={`tel:${contact.phone}`} className="inline-flex items-center gap-1 text-primary hover:underline max-md:min-h-[44px]">
              <Phone className="h-3 w-3" /> {contact.phone}
            </a>
          )}
          {contact.email && (
            <a href={`mailto:${contact.email}`} className="inline-flex items-center gap-1 text-primary hover:underline max-md:min-h-[44px]">
              <Mail className="h-3 w-3" /> {contact.email}
            </a>
          )}
          {!contact.active && <span className="text-muted-foreground">(nieaktywny)</span>}
        </p>
      </div>
      {editable && (
        <button
          type="button"
          onClick={() => void togglePrimary()}
          disabled={busy}
          {...tip(contact.isPrimary ? "Główna osoba kontaktowa" : "Ustaw jako główną")}
          aria-pressed={contact.isPrimary}
          className={cn(
            "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded hover:bg-muted md:h-auto md:w-auto md:p-1",
            contact.isPrimary ? "text-amber-500" : "text-muted-foreground"
          )}
        >
          <Star className={cn("h-4 w-4", contact.isPrimary && "fill-current")} />
        </button>
      )}
    </div>
  );
}

/**
 * Mały formularz osoby kontaktowej. Świadomie lokalny: pełny `ContactDialog`
 * powstaje w paczce P2.B, a karta szansy nie może na niego czekać — bez kontaktu
 * nie da się zaplanować telefonu ani wypełnić zlecenia.
 */
function LeadContactForm({
  leadId,
  contractorId,
  onCancel,
  onSaved,
}: {
  leadId: number;
  contractorId: number | null;
  onCancel: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [role, setRole] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [isPrimary, setIsPrimary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    // Wystarczy imię ALBO nazwisko („Pan Marek”) — tak samo jak backend (Faza 2).
    if (!lastName.trim() && !firstName.trim()) {
      setError("Podaj imię albo nazwisko.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await contactsApi.create({
        leadId,
        contractorId,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        role: role.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        // Flagę „główny” trzyma kontrahent — przy prospekcie nie ma jej gdzie zapisać.
        isPrimary: contractorId != null ? isPrimary : false,
      });
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać kontaktu.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border border-dashed p-2.5" data-testid="lead-contact-form">
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="lead-contact-first" className="text-xs">
            Imię
          </Label>
          <Input
            id="lead-contact-first"
            className="h-10 md:h-8"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="lead-contact-last" className="text-xs">
            Nazwisko
          </Label>
          <Input
            id="lead-contact-last"
            className="h-10 md:h-8"
            data-testid="lead-contact-lastname"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </div>
        <div className="space-y-1 col-span-2">
          <Label htmlFor="lead-contact-role" className="text-xs">
            Rola
          </Label>
          <Input
            id="lead-contact-role"
            className="h-10 md:h-8"
            placeholder="np. zarządca, prezes zarządu"
            value={role}
            onChange={(e) => setRole(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="lead-contact-phone" className="text-xs">
            Telefon
          </Label>
          <Input
            id="lead-contact-phone"
            className="h-10 md:h-8"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="lead-contact-email" className="text-xs">
            E-mail
          </Label>
          <Input
            id="lead-contact-email"
            className="h-10 md:h-8"
            type="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
      </div>
      {contractorId != null && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Checkbox checked={isPrimary} onCheckedChange={(v) => setIsPrimary(v === true)} />
          Główna osoba kontaktowa u kontrahenta
        </label>
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void submit()} disabled={busy} data-testid="lead-contact-save">
          {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
          Zapisz
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          Anuluj
        </Button>
      </div>
    </div>
  );
}

export default HandlowyLeadDetails;
