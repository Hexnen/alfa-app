/**
 * LEJEK SZANS — kanban z przeciąganiem kart między etapami.
 *
 * DnD jest własne (HTML5 drag&drop), przepisane z idiomu `CalendarBoard.tsx`:
 * ten sam zestaw zdarzeń, ta sama obsługa podświetlenia kolumny i ten sam
 * wzorzec „upuść tutaj”. Osobny komponent, bo kanban szans grupuje po ETAPIE
 * (kolumna = etap lejka), ma własne podsumowania kwotowe w nagłówkach i inne
 * karty — próba sparametryzowania tablicy kalendarza dołożyłaby jej pięć
 * propsów, których dział techniczny nigdy nie użyje.
 *
 * MIME `application/x-alfa-lead` jest inny niż w kalendarzu celowo: karty
 * z dwóch tablic nie mają się nawzajem przyjmować.
 *
 * Kolumny zamknięte (Wygrane/Przegrane) są ZWINIĘTE do wąskiego paska — to
 * archiwum ostatnich 30 dni, a nie kolejny krok pracy; rozwija się je klikiem,
 * ale karty da się na nie upuścić także zwinięte (drop = zamknięcie szansy).
 *
 * TELEFON (Faza 1): HTML5 DnD nie działa na dotyku, więc każda karta ma przycisk
 * „⋯” (i długie przytrzymanie 500 ms, jak w kalendarzu) otwierający „Przenieś
 * do…”, a kolumny Wygrane/Przegrane są na telefonie zwykłymi kolumnami na końcu
 * przewijanej tablicy (na desktopie zostaje wąski pasek po prawej).
 *
 * FAZA 2 (bramki): W TRAKCIE przeciągania kolumny, na które bramka jeszcze nie
 * przepuści karty, mają kłódkę i „brakuje N” (liczba z `lead.readiness`, liczona
 * przez backend). Upuszczenie na taką kolumnę nie cofa karty bez słowa — rodzic
 * otwiera arkusz braków z wyjściem „Przenieś tylko do …”.
 *
 * FAZA 3 (zaległość F2b): odnowienie pomija „Wizję” — przy przeciąganiu karty
 * odnowienia (i przy filtrze „Odnowienia”) kolumna Wizja jest wyszarzona
 * z podpisem i nie przyjmuje karty.
 */
import { useMemo, useRef, useState, type DragEvent } from "react";
import {
  AlertTriangle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Lock,
  MoreVertical,
  Plus,
  Users,
} from "lucide-react";
import type { Lead, LeadBoardColumn, LeadStage } from "@/lib/api";
import type { LeadKind } from "@/lib/serviceRegistry";
import {
  LEAD_OPEN_STAGES,
  LEAD_SERVICE_META,
  LEAD_STAGE_META,
  isClosedStage,
  rottingTip,
  fmtWhen,
  leadKindPill,
} from "@/lib/sales-labels";
import { blockedCount } from "@/lib/leadReadiness";
import { EVENT_TYPE_META, initials, pillClass } from "@/lib/calendar-labels";
import { tip, tipAttrs } from "@/components/ui/tooltip";
import { formatCurrency, formatDate, cn } from "@/lib/utils";

const DRAG_MIME = "application/x-alfa-lead";

/** Zamknięte etapy w kolejności — wąskie kolumny na końcu tablicy. */
const CLOSED_STAGES: LeadStage[] = ["wygrany", "przegrany"];

export interface LeadBoardProps {
  columns: LeadBoardColumn[];
  editable: boolean;
  loading?: boolean;
  /** Klik w kartę — karta szansy. */
  onOpen: (lead: Lead) => void;
  /**
   * Upuszczenie karty w innej kolumnie. Rodzic robi optymistyczną podmianę
   * i rollback, a dla `przegrany`/`wygrany` otwiera dialog (powód / arkusz wygranej).
   */
  onMove: (lead: Lead, stage: LeadStage) => Promise<void> | void;
  /** „+” w nagłówku kolumny — nowa szansa od razu na tym etapie. */
  onCreate?: (stage: LeadStage) => void;
  /** „Przenieś do…” z karty (dotyk: „⋯” albo długie przytrzymanie). */
  onMoveMenu?: (lead: Lead) => void;
  /** Filtr rodzaju nad tablicą — „odnowienie” wyszarza kolumnę Wizja. */
  kindFilter?: LeadKind | null;
}

/** Etap pomijany przez rodzaj szansy (odnowienie nie ma wizji). */
const skipsStage = (kind: string | null | undefined, stage: LeadStage) => kind === "odnowienie" && stage === "wizja";

export function LeadBoard({
  columns,
  editable,
  loading,
  onOpen,
  onMove,
  onCreate,
  onMoveMenu,
  kindFilter,
}: LeadBoardProps) {
  const [dragId, setDragId] = useState<number | null>(null);
  const [overStage, setOverStage] = useState<LeadStage | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);

  const byStage = useMemo(() => {
    const map = new Map<LeadStage, LeadBoardColumn>();
    for (const c of columns) map.set(c.stage, c);
    return map;
  }, [columns]);

  const allLeads = useMemo(() => columns.flatMap((c) => c.items), [columns]);
  const dragged = dragId == null ? null : allLeads.find((l) => l.id === dragId) ?? null;

  const column = (stage: LeadStage): LeadBoardColumn =>
    byStage.get(stage) ?? { stage, count: 0, monthly: 0, setup: 0, items: [] };

  const dragStart = (lead: Lead) => (e: DragEvent<HTMLDivElement>) => {
    if (!editable) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData(DRAG_MIME, String(lead.id));
    e.dataTransfer.setData("text/plain", lead.title);
    e.dataTransfer.effectAllowed = "move";
    setDragId(lead.id);
  };

  const dragEnd = () => {
    setDragId(null);
    setOverStage(null);
  };

  const dragOver = (stage: LeadStage) => (e: DragEvent<HTMLElement>) => {
    if (!editable || dragId === null) return;
    if (dragged?.stage === stage) return;
    // Odnowienie nie przechodzi przez wizję — kolumna nie przyjmuje karty.
    if (dragged && skipsStage(dragged.kind, stage)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (overStage !== stage) setOverStage(stage);
  };

  const dragLeave = (stage: LeadStage) => (e: DragEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    if (overStage === stage) setOverStage(null);
  };

  const drop = (stage: LeadStage) => async (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setOverStage(null);
    const raw = e.dataTransfer.getData(DRAG_MIME);
    const id = raw ? Number(raw) : dragId;
    setDragId(null);
    if (!editable || !id) return;
    const lead = allLeads.find((l) => l.id === id);
    if (!lead || lead.stage === stage || skipsStage(lead.kind, stage)) return;
    await onMove(lead, stage);
  };

  return (
    <div className="flex min-h-0 flex-1 gap-3" data-testid="lead-board">
      <div
        className={cn(
          "alfa-board flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto pb-2",
          "md:grid md:snap-none md:overflow-visible md:[grid-template-columns:repeat(5,minmax(200px,1fr))]",
          loading && "opacity-70"
        )}
        aria-busy={loading || undefined}
      >
        {[...LEAD_OPEN_STAGES, ...CLOSED_STAGES].map((stage) => {
          const col = column(stage);
          // Zamknięte kolumny w przewijanej tablicy tylko na telefonie —
          // desktop ma je w wąskim pasku po prawej.
          const mobileOnly = isClosedStage(stage);
          const meta = LEAD_STAGE_META[stage];
          const Icon = meta.icon;
          const isOver = overStage === stage;
          // Odnowienie pomija wizję: przy przeciąganiu karty odnowienia albo przy filtrze „Odnowienia”.
          const skipped = dragged ? skipsStage(dragged.kind, stage) : skipsStage(kindFilter, stage);
          const isTarget = dragged ? dragged.stage !== stage && !skipped : false;
          const locked = dragged && isTarget ? blockedCount(dragged, stage) ?? 0 : 0;
          const rotting = col.items.filter((l) => l.rotting).length;
          return (
            <section
              key={stage}
              data-lead-column={stage}
              aria-label={`${meta.label} — ${col.count}`}
              onDragOver={dragOver(stage)}
              onDragEnter={dragOver(stage)}
              onDragLeave={dragLeave(stage)}
              onDrop={drop(stage)}
              data-locked={locked > 0 ? locked : undefined}
              data-skipped={skipped ? "1" : undefined}
              className={cn(
                "flex w-[82vw] shrink-0 snap-start flex-col rounded-lg border bg-muted/30 transition-colors md:w-auto md:min-w-0",
                mobileOnly && "md:hidden",
                skipped && "border-dashed opacity-50 grayscale",
                isTarget && !isOver && locked === 0 && "border-dashed border-primary/40",
                isTarget && !isOver && locked > 0 && "border-dashed border-muted-foreground/40 bg-muted/60",
                isOver && locked === 0 && "border-primary bg-primary/5 ring-2 ring-primary/30",
                isOver && locked > 0 && "border-amber-500 bg-amber-50 ring-2 ring-amber-400/40 dark:bg-amber-950/30"
              )}
            >
              <header className="sticky top-0 z-[1] rounded-t-md bg-muted/60 px-2.5 py-2 backdrop-blur-sm">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={cn(pillClass(meta.tone), "min-w-0")}
                    {...tipAttrs({
                      title: meta.label,
                      text: meta.hint,
                      hint: editable ? "Przeciągnij kartę tutaj, by zmienić etap" : undefined,
                    })}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{meta.label}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {rotting > 0 && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-amber-800 dark:bg-amber-500/20 dark:text-amber-200"
                        {...tip(`${rotting} szans wymaga uwagi`)}
                      >
                        <AlertTriangle className="h-3 w-3" aria-hidden />
                        {rotting}
                      </span>
                    )}
                    <span className="rounded-full bg-background px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                      {col.count}
                    </span>
                    {/* „Wygrany” tylko przez arkusz wygranej — nowa szansa nie startuje jako wygrana. */}
                    {editable && onCreate && stage !== "wygrany" && (
                      <button
                        type="button"
                        onClick={() => onCreate(stage)}
                        {...tip(`Nowa szansa na etapie „${meta.label}”`)}
                        data-testid={`lead-board-add-${stage}`}
                        aria-label={`Nowa szansa: ${meta.label}`}
                        className="inline-flex h-10 w-10 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-auto md:w-auto md:p-0.5"
                      >
                        <Plus className="h-4 w-4 md:h-3.5 md:w-3.5" />
                      </button>
                    )}
                  </span>
                </div>
                {skipped ? (
                  <p className="mt-1 truncate text-[11px] font-medium text-muted-foreground" data-testid={`lead-board-skip-${stage}`}>
                    odnowienie pomija wizję
                  </p>
                ) : locked > 0 ? (
                  <p
                    className="mt-1 flex items-center gap-1 truncate text-[11px] font-medium text-amber-800 dark:text-amber-300"
                    data-testid={`lead-board-lock-${stage}`}
                  >
                    <Lock className="h-3 w-3 shrink-0" aria-hidden />
                    brakuje {locked}
                  </p>
                ) : (
                  <p className="mt-1 truncate text-[11px] tabular-nums text-muted-foreground">
                    {formatCurrency(col.monthly)}/mies.
                    {col.setup > 0 ? ` · wdrożenie ${formatCurrency(col.setup)}` : ""}
                  </p>
                )}
              </header>
              <div className="flex flex-1 flex-col gap-2 px-2 pb-2 pt-1">
                {col.items.length === 0 && (
                  <p
                    className={cn(
                      "flex min-h-[5rem] items-center justify-center rounded-md border border-dashed px-2 py-4 text-center text-xs text-muted-foreground transition-colors",
                      isOver && "border-primary bg-primary/5 font-medium text-primary"
                    )}
                  >
                    {isOver ? (locked > 0 ? `Brakuje ${locked} — upuść, by uzupełnić` : "Upuść tutaj") : dragged && isTarget ? "Przeciągnij tutaj" : "Pusto"}
                  </p>
                )}
                {col.items.map((lead) => (
                  <LeadCard
                    key={lead.id}
                    lead={lead}
                    draggable={editable}
                    dragging={dragId === lead.id}
                    onDragStart={dragStart(lead)}
                    onDragEnd={dragEnd}
                    onOpen={() => onOpen(lead)}
                    onMoveMenu={editable && onMoveMenu ? () => onMoveMenu(lead) : undefined}
                  />
                ))}
                {col.items.length > 0 && isOver && (
                  <div
                    className={cn(
                      "rounded-md border-2 border-dashed px-2 py-3 text-center text-xs font-medium",
                      locked > 0
                        ? "border-amber-500/70 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
                        : "border-primary/60 bg-primary/5 text-primary"
                    )}
                  >
                    {locked > 0 ? `Brakuje ${locked} — upuść, by uzupełnić` : "Upuść tutaj"}
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Zamknięcia: wąski pasek po prawej. Zwinięty przyjmuje drop tak samo,
          jak rozwinięty — przeciągnięcie karty NA „Wygrane” otwiera arkusz wygranej. */}
      <div
        className={cn(
          "hidden shrink-0 flex-col gap-2 transition-all md:flex",
          closedOpen ? "w-[420px]" : "w-[104px]"
        )}
      >
        <button
          type="button"
          onClick={() => setClosedOpen((o) => !o)}
          data-testid="lead-board-closed-toggle"
          className="inline-flex items-center justify-center gap-1 rounded-md border bg-background px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          {closedOpen ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
          Zamknięte (30 dni)
        </button>
        <div className={cn("flex min-h-0 flex-1 gap-2", closedOpen ? "flex-row" : "flex-col")}>
          {CLOSED_STAGES.map((stage) => {
            const col = column(stage);
            const meta = LEAD_STAGE_META[stage];
            const Icon = meta.icon;
            const isOver = overStage === stage;
            const isTarget = dragged ? dragged.stage !== stage : false;
            return (
              <section
                key={stage}
                data-lead-column={stage}
                aria-label={`${meta.label} — ${col.count}`}
                onDragOver={dragOver(stage)}
                onDragEnter={dragOver(stage)}
                onDragLeave={dragLeave(stage)}
                onDrop={drop(stage)}
                className={cn(
                  "flex min-w-0 flex-1 flex-col rounded-lg border bg-muted/30 p-2 transition-colors",
                  isTarget && !isOver && "border-dashed border-primary/40",
                  isOver && "border-primary bg-primary/5 ring-2 ring-primary/30"
                )}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className={cn(pillClass(meta.tone, { compact: true }), "min-w-0")}>
                    <Icon className="h-3 w-3 shrink-0" aria-hidden />
                    <span className="truncate">{meta.label}</span>
                  </span>
                  <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                    {col.count}
                  </span>
                </div>
                <p className="mt-1 text-[10px] tabular-nums text-muted-foreground">
                  {formatCurrency(col.monthly)}/mies.
                </p>
                {closedOpen ? (
                  <div className="mt-2 flex flex-1 flex-col gap-2 overflow-y-auto">
                    {col.items.length === 0 ? (
                      <p className="rounded-md border border-dashed px-2 py-3 text-center text-[11px] text-muted-foreground">
                        {isOver ? "Upuść tutaj" : "Pusto"}
                      </p>
                    ) : (
                      col.items.map((lead) => (
                        <LeadCard
                          key={lead.id}
                          lead={lead}
                          compact
                          draggable={editable}
                          dragging={dragId === lead.id}
                          onDragStart={dragStart(lead)}
                          onDragEnd={dragEnd}
                          onOpen={() => onOpen(lead)}
                        />
                      ))
                    )}
                  </div>
                ) : (
                  <p
                    className={cn(
                      "mt-2 flex flex-1 items-center justify-center rounded-md border border-dashed px-1 text-center text-[10px] text-muted-foreground",
                      isOver && "border-primary bg-primary/5 font-medium text-primary"
                    )}
                  >
                    {isOver ? "Upuść" : dragged && isTarget ? "Tutaj" : "—"}
                  </p>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Karta szansy. „Brak następnej aktywności” jest czerwony — to reguła modułu. */
function LeadCard({
  lead,
  draggable,
  dragging,
  compact,
  onDragStart,
  onDragEnd,
  onOpen,
  onMoveMenu,
}: {
  lead: Lead;
  draggable: boolean;
  dragging: boolean;
  compact?: boolean;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onOpen: () => void;
  onMoveMenu?: () => void;
}) {
  const rot = rottingTip(lead);
  /*
   * Długie przytrzymanie (500 ms, idiom kalendarza) = „Przenieś do…”. Ruch palca
   * > 10 px anuluje (to przewijanie), a klik po przytrzymaniu jest połykany,
   * żeby nie otwierać przy okazji karty szansy.
   */
  const press = useRef<{ t: number; x: number; y: number; fired: boolean } | null>(null);
  const startPress = (e: React.PointerEvent) => {
    if (!onMoveMenu || e.pointerType === "mouse") return;
    const x = e.clientX;
    const y = e.clientY;
    const t = window.setTimeout(() => {
      if (press.current) press.current.fired = true;
      onMoveMenu();
    }, 500);
    press.current = { t, x, y, fired: false };
  };
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.t);
  };
  const movePress = (e: React.PointerEvent) => {
    const p = press.current;
    if (p && (Math.abs(e.clientX - p.x) > 10 || Math.abs(e.clientY - p.y) > 10)) cancelPress();
  };
  const next = lead.nextActivity;
  const nextMeta = next ? EVENT_TYPE_META[next.type] : null;
  const NextIcon = nextMeta?.icon ?? CalendarClock;

  const tipProps = rot ? tipAttrs({ title: lead.title, warnings: [rot] }) : tip(lead.clientLabel || lead.title);
  const kindPill = leadKindPill(lead.kind);
  // Braki do następnego etapu (backend) — krótka linijka, bez czerwieni: to nie błąd.
  const r = lead.readiness;
  const toNext = !compact && r?.nextStage && r.missing.length > 0 && !isClosedStage(lead.stage) ? r : null;

  return (
    <div
      role="button"
      tabIndex={0}
      draggable={draggable}
      data-lead-card={lead.id}
      data-rotting={lead.rotting ? "1" : undefined}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      onPointerMove={movePress}
      onContextMenu={(e) => {
        // Długie przytrzymanie na Androidzie odpala też menu kontekstowe przeglądarki.
        if (onMoveMenu && press.current?.fired) e.preventDefault();
      }}
      onClick={() => {
        if (press.current?.fired) {
          press.current = null;
          return;
        }
        onOpen();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      {...tipProps}
      onPointerDown={(e) => {
        (tipProps as { onPointerDown?: () => void }).onPointerDown?.();
        startPress(e);
      }}
      className={cn(
        "cursor-pointer rounded-md border bg-background p-2 text-left shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        // Bursztynowa krawędź = szansa gnije. Powód liczy backend (`rotReason`).
        lead.rotting && "border-l-4 border-l-amber-500",
        dragging && "opacity-50"
      )}
    >
      <div className="flex items-start justify-between gap-1">
        <p className={cn("min-w-0 truncate font-medium", compact ? "text-xs" : "text-sm")}>{lead.title}</p>
        {onMoveMenu && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onMoveMenu();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            aria-label={`Przenieś „${lead.title}” do…`}
            data-testid={`lead-card-move-${lead.id}`}
            className="-mr-1 -mt-1 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted md:hidden"
          >
            <MoreVertical className="h-4 w-4" />
          </button>
        )}
      </div>
      <p className="truncate text-xs text-muted-foreground">{lead.clientLabel || "—"}</p>
      {kindPill && (
        <span className={cn(kindPill.className, "mt-1")} {...tip(kindPill.hint)} data-testid={`lead-card-kind-${lead.id}`}>
          {kindPill.label}
        </span>
      )}

      {!compact && lead.services?.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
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

      <div className="mt-1.5 flex items-baseline justify-between gap-2">
        <span className="text-sm font-semibold tabular-nums">
          {lead.estimatedMonthly != null ? `${formatCurrency(lead.estimatedMonthly)}/mies.` : "—"}
        </span>
      </div>
      {!compact && lead.estimatedSetup != null && lead.estimatedSetup > 0 && (
        <p className="text-[11px] tabular-nums text-muted-foreground">
          wdrożenie {formatCurrency(lead.estimatedSetup)}
        </p>
      )}

      {toNext && toNext.nextStage && (
        <p
          className="mt-1 flex items-center gap-1 truncate text-[11px] text-muted-foreground"
          data-testid={`lead-card-missing-${lead.id}`}
          {...tip(toNext.missing.map((m) => m.label).join(", "))}
        >
          <Lock className="h-3 w-3 shrink-0" aria-hidden />
          do {toNext.nextStage === "wygrany" ? "wygranej" : LEAD_STAGE_META[toNext.nextStage]?.label} brakuje {toNext.missing.length}
        </p>
      )}

      {!compact && (
        <div className="mt-1.5">
          {next ? (
            <span
              className={pillClass("sky", { compact: true })}
              data-testid={`lead-next-${lead.id}`}
            >
              <NextIcon className="h-2.5 w-2.5" aria-hidden />
              Następna: {fmtWhen(next.startAt)}
            </span>
          ) : !isClosedStage(lead.stage) ? (
            <span
              className={pillClass("red", { compact: true })}
              data-testid={`lead-no-next-${lead.id}`}
            >
              <AlertTriangle className="h-2.5 w-2.5" aria-hidden />
              Brak następnej aktywności
            </span>
          ) : null}
        </div>
      )}

      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="truncate text-[11px] text-muted-foreground">
          {lead.expectedCloseDate ? `zamknięcie ${formatDate(lead.expectedCloseDate)}` : ""}
        </span>
        {lead.salespersonName ? (
          <span
            {...tip(`Opiekun: ${lead.salespersonName}`)}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] font-semibold uppercase text-muted-foreground"
          >
            {initials(lead.salespersonName)}
          </span>
        ) : (
          <span
            {...tip("Szansa bez opiekuna")}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
          >
            <Users className="h-3 w-3" aria-hidden />
          </span>
        )}
      </div>
    </div>
  );
}

export default LeadBoard;
