import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { AlertTriangle, Building2, CalendarX2, Repeat, Star, Users } from "lucide-react";
import type { CalendarEvent, CalendarEventStatus, CalendarEventType, WeatherBrief } from "@/lib/api";
import {
  EVENT_STATUS_META,
  EVENT_STATUS_ORDER,
  EVENT_TYPE_META,
  DEPARTMENT_TYPE_ORDER,
  eventTipAria,
  eventTipData,
  eventsCount,
  fmtRange,
  overdueTip,
  parseLocal,
  protocolBadgeKind,
  seriesShortLabel,
} from "@/lib/calendar-labels";
import { BillingBadge, ProtocolBadge, QuoteBadge, RealizationBadge } from "@/components/CalendarEventBadges";
import { WeatherMark } from "@/components/CalendarWeather";
import { tipAttrs } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { mineLabel } from "@/lib/calendar-config";
import { BOARD_NO_ASSIGNEE_KEY, boardAssigneeKey, buildAssigneeColumns } from "@/components/calendar/board-assignee";

/**
 * Grupowanie kolumn tablicy: wg statusu (domyślnie), wg typu albo wg przypisanych
 * („wg technika” / „wg handlowca” — zależnie od `CalendarConfig.assignees`).
 */
export type BoardGroupBy = "status" | "type" | "assignee";

/** Osoba przypisana do wydarzenia — technik albo handlowiec (inicjały na karcie). */
export interface BoardAssignee {
  id: number;
  firstName: string;
  lastName: string;
  active?: boolean;
}

interface CalendarBoardProps {
  events: CalendarEvent[];
  /** Skróty pogody po id wydarzenia (dolatują osobnym batchem — mogą być puste). */
  weather?: Record<number, WeatherBrief | null>;
  groupBy: BoardGroupBy;
  /** Uprawnienie edycji — bez niego karty nie są przeciągalne. */
  editable: boolean;
  loading?: boolean;
  onOpen: (ev: CalendarEvent) => void;
  onContextMenu: (ev: CalendarEvent, e: ReactMouseEvent) => void;
  /**
   * Drop karty do innej kolumny: `target` = klucz kolumny docelowej (status, typ
   * albo `a:<id>` / `a:none` przy `groupBy="assignee"`), `from` = klucz kolumny,
   * z której kartę wyciągnięto — w układzie wg przypisanych to jedna z kilku
   * kolumn tego samego wydarzenia (zamiana TEGO przypisanego, reszta zostaje).
   */
  onMove: (ev: CalendarEvent, target: string, from: string) => Promise<void> | void;
  /** CTA pustego stanu (np. „Nowe wydarzenie”) — pokazywane tylko, gdy cała tablica jest pusta. */
  onCreate?: () => void;
  /**
   * Kolumny tablicy; brak = domyślne (statusy albo typy działu technicznego).
   * Kalendarz handlowy podaje własne z `buildBoardColumns(groupBy, cfg.typeOrder, cfg.statusOrder)`.
   */
  columns?: BoardColumn[];
  /**
   * Znaczniki techniczne na kartach (rozliczenie, protokół, wycena, realizacja).
   * Domyślnie `true` — dział handlowy tych bytów nie ma.
   */
  showTechBadges?: boolean;
  /** Przypisani do wydarzenia; domyślnie technicy (`ev.technicians`). */
  getAssignees?: (ev: CalendarEvent) => BoardAssignee[];
  /** Teksty dymka przy inicjałach: „Technicy” / „Handlowcy”; `none` = nagłówek kolumny „Bez technika”. */
  assigneeLabels?: { one: string; many: string; none?: string };
  /**
   * Układ wg przypisanych: dodatkowe kolumny dla osób bez wydarzeń w zakresie
   * (cel przeciągnięcia). Kolumny z wydarzeniami powstają z samych wydarzeń.
   */
  assigneeOptions?: BoardAssignee[];
  /** Układ wg przypisanych: czy karta da się przeciągnąć (np. kafelek notatki — nie). */
  canReassign?: (ev: CalendarEvent) => boolean;
  /** Dodatkowy wiersz na karcie (dział handlowy: tytuł szansy). */
  renderCardMeta?: (ev: CalendarEvent) => ReactNode;
  /**
   * Zalogowana osoba w polu przypisanych działu („twoje wydarzenie”): ★ przed
   * tytułem karty, mój awatar pierwszy, „(Ty)” w dymku, ★ w nagłówku mojej kolumny
   * układu wg przypisanych (kolejność kolumn bez zmian). Brak = bez oznaczeń.
   */
  me?: { field: "technicians" | "salespeople"; id: number } | null;
}

export interface BoardColumn {
  key: string;
  label: string;
  /** Klasy nagłówka (kolor statusu / chip typu). */
  headClass: string;
  /** Kolor akcentu (CSS) dla paska kolumny. */
  accent?: string;
  icon?: typeof Building2;
  /** Krótkie wyjaśnienie do tooltipa nagłówka („termin wstępny — czeka na potwierdzenie”). */
  hint?: string;
}

const STATUS_ACCENT: Record<CalendarEventStatus, string> = {
  planned: "hsl(var(--cal-serwis))",
  confirmed: "hsl(var(--cal-montaz))",
  done: "hsl(var(--cal-biuro))",
  cancelled: "hsl(var(--cal-overdue))",
};

/** Kolor typu — ta sama zmienna co w Calendar.css (`--cal-<typ>`). */
const typeColor = (t: CalendarEventType) => `hsl(var(${EVENT_TYPE_META[t]?.cssVar ?? "--cal-biuro"}))`;

const DRAG_MIME = "application/x-alfa-calendar-event";

/** Wydarzenie zaplanowane, którego koniec już minął. */
export function isOverdue(ev: CalendarEvent, now: Date): boolean {
  if (ev.status !== "planned" || ev.deletedAt) return false;
  const end = parseLocal(ev.endAt);
  return !Number.isNaN(end.getTime()) && end.getTime() < now.getTime();
}

const initials = (t: { firstName: string; lastName: string }) =>
  `${t.firstName[0] ?? ""}${t.lastName[0] ?? ""}`.toUpperCase();

/**
 * Kolumny tablicy dla działu: statusy albo typy w kolejności z `CalendarConfig`.
 * Bez argumentów daje dokładnie to, co tablica techniczna miała przed refaktorem.
 */
export function buildBoardColumns(
  groupBy: BoardGroupBy,
  typeOrder: CalendarEventType[] = DEPARTMENT_TYPE_ORDER.technical,
  statusOrder: CalendarEventStatus[] = EVENT_STATUS_ORDER
): BoardColumn[] {
  if (groupBy === "status") {
    return statusOrder.map((s) => ({
      key: s,
      label: EVENT_STATUS_META[s].label,
      headClass: EVENT_STATUS_META[s].badge,
      accent: STATUS_ACCENT[s],
      hint: EVENT_STATUS_META[s].hint,
    }));
  }
  return typeOrder.map((t) => ({
    key: t,
    label: EVENT_TYPE_META[t].label,
    headClass: cn("border bg-background", EVENT_TYPE_META[t].chip),
    accent: typeColor(t),
    icon: EVENT_TYPE_META[t].icon,
  }));
}

const defaultAssignees = (ev: CalendarEvent): BoardAssignee[] => ev.technicians ?? [];

export function CalendarBoard({
  events,
  weather,
  groupBy,
  editable,
  loading,
  onOpen,
  onContextMenu,
  onMove,
  onCreate,
  columns: columnsProp,
  showTechBadges = true,
  getAssignees = defaultAssignees,
  assigneeLabels,
  renderCardMeta,
  assigneeOptions,
  canReassign,
  me = null,
}: CalendarBoardProps) {
  const [dragId, setDragId] = useState<number | null>(null);
  /** Kolumna, z której wyciągnięto kartę (w układzie wg przypisanych karta bywa w kilku). */
  const [dragFrom, setDragFrom] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const byAssignee = groupBy === "assignee";

  const columns = useMemo<BoardColumn[]>(
    () =>
      byAssignee
        ? buildAssigneeColumns(events, getAssignees, assigneeLabels?.none, assigneeOptions)
        : (columnsProp ?? buildBoardColumns(groupBy)),
    [byAssignee, events, getAssignees, assigneeLabels?.none, assigneeOptions, columnsProp, groupBy]
  );

  /** Klucze kolumn, w których leży wydarzenie (wg przypisanych: po jednej na osobę). */
  const keysOf = useCallback(
    (ev: CalendarEvent): string[] => {
      if (groupBy === "status") return [ev.status];
      if (groupBy === "type") return [ev.type];
      const list = getAssignees(ev);
      return list.length ? list.map((a) => boardAssigneeKey(a.id)) : [BOARD_NO_ASSIGNEE_KEY];
    },
    [groupBy, getAssignees]
  );
  const cardDraggable = (ev: CalendarEvent) => editable && (!byAssignee || (canReassign?.(ev) ?? true));

  const grouped = useMemo(() => {
    const now = new Date();
    const map = new Map<string, CalendarEvent[]>();
    for (const c of columns) map.set(c.key, []);
    const sorted = [...events]
      .filter((e) => !e.deletedAt)
      .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id - b.id);
    let total = 0;
    for (const ev of sorted) {
      total++;
      for (const key of keysOf(ev)) {
        const arr = map.get(key);
        if (arr) arr.push(ev);
        else map.set(key, [ev]);
      }
    }
    const overdue = new Map<string, number>();
    for (const [k, arr] of map) overdue.set(k, arr.filter((e) => isOverdue(e, now)).length);
    return { map, now, total, overdue };
  }, [events, columns, keysOf]);

  const handleDragStart = (ev: CalendarEvent, fromKey: string) => (e: DragEvent<HTMLDivElement>) => {
    if (!cardDraggable(ev)) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData(DRAG_MIME, String(ev.id));
    e.dataTransfer.setData("text/plain", ev.title);
    e.dataTransfer.effectAllowed = "move";
    setDragId(ev.id);
    setDragFrom(fromKey);
  };

  const handleDragEnd = () => {
    setDragId(null);
    setDragFrom(null);
    setOverKey(null);
  };

  const handleDragOver = (col: BoardColumn) => (e: DragEvent<HTMLDivElement>) => {
    if (!editable || dragId === null) return;
    const dragged = events.find((x) => x.id === dragId);
    if (!dragged || keysOf(dragged).includes(col.key)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (overKey !== col.key) setOverKey(col.key);
  };

  const handleDragLeave = (col: BoardColumn) => (e: DragEvent<HTMLDivElement>) => {
    // Ignoruj przejścia między dziećmi tej samej kolumny.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    if (overKey === col.key) setOverKey(null);
  };

  const handleDrop = (col: BoardColumn) => async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setOverKey(null);
    const raw = e.dataTransfer.getData(DRAG_MIME);
    const id = raw ? Number(raw) : dragId;
    const from = dragFrom;
    setDragId(null);
    setDragFrom(null);
    if (!editable || !id) return;
    const ev = events.find((x) => x.id === id);
    if (!ev || keysOf(ev).includes(col.key)) return;
    setBusyId(ev.id);
    try {
      await onMove(ev, col.key, from ?? keysOf(ev)[0]);
    } finally {
      setBusyId(null);
    }
  };

  const dragging = dragId !== null;

  // Auto-przewijanie w poziomie przy przeciąganiu blisko krawędzi tablicy.
  // HTML5 DnD nie przewija kontenerów overflow sam (Chrome robi to słabo/wcale),
  // więc pętla rAF przesuwa `scrollLeft` z prędkością zależną od odległości od krawędzi.
  const boardRef = useRef<HTMLDivElement | null>(null);
  const scrollVel = useRef(0);
  const scrollRaf = useRef<number | null>(null);
  const stopAutoScroll = useCallback(() => {
    scrollVel.current = 0;
    if (scrollRaf.current != null) cancelAnimationFrame(scrollRaf.current);
    scrollRaf.current = null;
  }, []);
  useEffect(() => {
    if (!dragging) stopAutoScroll();
    return stopAutoScroll;
  }, [dragging, stopAutoScroll]);
  const handleBoardDragOver = (e: DragEvent<HTMLDivElement>) => {
    const el = boardRef.current;
    if (!el || dragId === null || el.scrollWidth <= el.clientWidth) return;
    const r = el.getBoundingClientRect();
    const edge = Math.min(96, r.width / 4);
    const left = e.clientX - r.left;
    const right = r.right - e.clientX;
    const v =
      left < edge ? -Math.ceil(((edge - left) / edge) * 18) : right < edge ? Math.ceil(((edge - right) / edge) * 18) : 0;
    scrollVel.current = v;
    if (v !== 0 && scrollRaf.current == null) {
      const step = () => {
        const b = boardRef.current;
        if (!b || scrollVel.current === 0) {
          scrollRaf.current = null;
          return;
        }
        b.scrollLeft += scrollVel.current;
        scrollRaf.current = requestAnimationFrame(step);
      };
      scrollRaf.current = requestAnimationFrame(step);
    }
  };
  const handleBoardDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    stopAutoScroll();
  };

  return (
    // min-h-0 + flex-1: w trybie pełnej wysokości (rodzic .alfa-calendar[data-fit])
    // tablica wypełnia okno, a przewijają się same kolumny.
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {grouped.total === 0 && !loading && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center">
          <CalendarX2 className="h-7 w-7 text-muted-foreground/60" aria-hidden />
          <p className="text-sm font-medium">Brak wydarzeń w tym miesiącu</p>
          <p className="text-xs text-muted-foreground">
            Zmień miesiąc strzałkami, wyczyść filtry albo dodaj pierwsze wydarzenie.
          </p>
          {onCreate && (
            <button
              type="button"
              onClick={onCreate}
              className="mt-1 inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              Nowe wydarzenie
            </button>
          )}
        </div>
      )}
      <div
        ref={boardRef}
        className={cn(
          // Jeden rząd kolumn przewijany w poziomie (wszystkie układy). Mobile:
          // snap do kolumny. Desktop: kolumny rosną do wolnego miejsca (4 statusy
          // wypełniają szerokość), bazowo 280 px, najwęższe 260 px — nadmiar przewija się na boki.
          "alfa-board flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto pb-2 md:snap-none",
          loading && "opacity-70"
        )}
        data-testid="calendar-board"
        aria-busy={loading || undefined}
        onDragOver={handleBoardDragOver}
        onDragLeave={handleBoardDragLeave}
        onDrop={stopAutoScroll}
      >
        {columns.map((col) => {
          const items = grouped.map.get(col.key) ?? [];
          const overdueCount = grouped.overdue.get(col.key) ?? 0;
          const ColIcon = col.icon;
          const isOver = overKey === col.key;
          const dragged = dragging ? events.find((x) => x.id === dragId) : undefined;
          const isDropTarget = dragged ? !keysOf(dragged).includes(col.key) : false;
          const myColumn = byAssignee && me != null && col.key === boardAssigneeKey(me.id);
          const isNone = col.key === BOARD_NO_ASSIGNEE_KEY;
          // Osoba bez wydarzeń: wąski pasek z nazwiskiem (przy wielu technikach puste
          // kolumny zaśmiecały tablicę); rozwija się, gdy przeciągana karta jest nad nim.
          if (byAssignee && !isNone && items.length === 0 && !isOver) {
            return (
              <section
                key={col.key}
                data-board-column={col.key}
                data-collapsed="true"
                aria-label={`${col.label} — ${eventsCount(0)}`}
                onDragOver={handleDragOver(col)}
                onDragEnter={handleDragOver(col)}
                onDragLeave={handleDragLeave(col)}
                onDrop={handleDrop(col)}
                className={cn(
                  "flex w-11 shrink-0 snap-start flex-col items-center gap-2 rounded-lg border bg-muted/30 py-2 transition-colors",
                  isDropTarget && "border-dashed border-primary/50 bg-primary/5"
                )}
                style={{ borderTopColor: col.accent, borderTopWidth: 3 }}
                {...tipAttrs({
                  title: `${col.label} — ${eventsCount(0)}`,
                  accent: col.accent,
                  text: col.hint,
                  hint: editable ? "Przeciągnij kartę tutaj, by przepisać ją na tę osobę" : undefined,
                })}
              >
                <span className="rounded-full bg-background px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                  0
                </span>
                {myColumn && (
                  <Star
                    className="h-3.5 w-3.5 shrink-0 fill-foreground stroke-background"
                    strokeWidth={1.5}
                    role="img"
                    aria-label="Twoja kolumna"
                    data-testid="board-my-column"
                  />
                )}
                <span className="min-h-0 truncate rotate-180 text-xs font-semibold text-muted-foreground [writing-mode:vertical-rl]">
                  {col.label}
                  {myColumn && " (Ty)"}
                </span>
              </section>
            );
          }
          // Pusta „Bez …” — węższa, ale zawsze widoczna jako pierwsza (cel „zdejmij osobę”).
          const narrow = byAssignee && isNone && items.length === 0 && !isOver;
          return (
            <section
              key={col.key}
              data-board-column={col.key}
              aria-label={`${col.label} — ${eventsCount(items.length)}`}
              onDragOver={handleDragOver(col)}
              onDragEnter={handleDragOver(col)}
              onDragLeave={handleDragLeave(col)}
              onDrop={handleDrop(col)}
              className={cn(
                "flex shrink-0 snap-start flex-col rounded-lg border bg-muted/30 transition-colors md:min-h-0",
                narrow
                  ? "w-40 md:w-44"
                  : "w-[78vw] max-w-[300px] md:w-auto md:min-w-[260px] md:max-w-[420px] md:flex-[1_1_280px]",
                isDropTarget && !isOver && "border-dashed border-primary/40",
                isOver && "border-primary bg-primary/5 ring-2 ring-primary/30"
              )}
              style={{ borderTopColor: col.accent, borderTopWidth: 3 }}
            >
              <header
                className="sticky top-0 z-[1] flex items-center justify-between gap-2 rounded-t-md bg-muted/60 px-3 py-2 backdrop-blur-sm"
                {...tipAttrs({
                  title: `${col.label} — ${eventsCount(items.length)}`,
                  accent: col.accent,
                  text: col.hint,
                  warnings: overdueCount > 0 ? [`W tym ${eventsCount(overdueCount)} po terminie`] : undefined,
                  hint: editable
                    ? byAssignee
                      ? col.key === BOARD_NO_ASSIGNEE_KEY
                        ? "Przeciągnij kartę tutaj, by zdjąć z niej tę osobę"
                        : "Przeciągnij kartę tutaj, by przepisać ją na tę osobę"
                      : "Przeciągnij kartę tutaj, by zmienić kolumnę"
                    : undefined,
                })}
              >
                <span
                  className={cn(
                    "inline-flex min-w-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold",
                    col.headClass
                  )}
                >
                  {ColIcon && <ColIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                  {myColumn && (
                    <Star
                      className="h-3.5 w-3.5 shrink-0 fill-foreground stroke-background"
                      strokeWidth={1.5}
                      role="img"
                      aria-label="Twoja kolumna"
                      data-testid="board-my-column"
                    />
                  )}
                  <span className="truncate">{col.label}</span>
                  {myColumn && <span className="shrink-0 font-normal text-muted-foreground">(Ty)</span>}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {overdueCount > 0 && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-red-700 dark:bg-red-500/20 dark:text-red-200"
                    >
                      <AlertTriangle className="h-3 w-3" aria-hidden />
                      {overdueCount}
                      <span className="sr-only"> po terminie</span>
                    </span>
                  )}
                  <span
                    className="rounded-full bg-background px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground"
                    aria-label={eventsCount(items.length)}
                  >
                    {items.length}
                  </span>
                </span>
              </header>
              <div className="alfa-board-col-body flex flex-1 flex-col gap-2 px-2 pb-2 pt-1">
                {items.length === 0 && (
                  <p
                    className={cn(
                      "flex min-h-[5rem] items-center justify-center rounded-md border border-dashed px-2 py-4 text-center text-xs text-muted-foreground transition-colors",
                      isOver && "border-primary bg-primary/5 font-medium text-primary"
                    )}
                  >
                    {isOver
                      ? "Upuść tutaj"
                      : dragging && isDropTarget
                        ? "Przeciągnij tutaj"
                        : narrow
                          ? "Wszystko przypisane — upuść tu, by zdjąć osobę"
                          : "Pusto"}
                  </p>
                )}
                {items.map((ev) => (
                  <BoardCard
                    key={ev.id}
                    ev={ev}
                    wx={weather?.[ev.id] ?? null}
                    overdue={isOverdue(ev, grouped.now)}
                    draggable={cardDraggable(ev)}
                    dragging={dragId === ev.id && (!byAssignee || dragFrom === col.key)}
                    busy={busyId === ev.id}
                    onDragStart={handleDragStart(ev, col.key)}
                    onDragEnd={handleDragEnd}
                    onOpen={() => onOpen(ev)}
                    onContextMenu={(e) => onContextMenu(ev, e)}
                    assignees={getAssignees(ev)}
                    me={me}
                    assigneeLabels={assigneeLabels}
                    showTechBadges={showTechBadges}
                    meta={renderCardMeta?.(ev)}
                  />
                ))}
                {items.length > 0 && isOver && (
                  <div className="rounded-md border-2 border-dashed border-primary/60 bg-primary/5 px-2 py-3 text-center text-xs font-medium text-primary">
                    Upuść tutaj
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

interface BoardCardProps {
  ev: CalendarEvent;
  /** Skrót pogody dla dnia wydarzenia (null = brak prognozy / jeszcze nie dojechała). */
  wx: WeatherBrief | null;
  overdue: boolean;
  draggable: boolean;
  dragging: boolean;
  busy: boolean;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onOpen: () => void;
  onContextMenu: (e: ReactMouseEvent) => void;
  /** Przypisani (technicy albo handlowcy) — inicjały w stopce karty. */
  assignees: BoardAssignee[];
  assigneeLabels?: { one: string; many: string };
  showTechBadges: boolean;
  /** Dodatkowy wiersz pod tytułem (np. tytuł szansy w dziale handlowym). */
  meta?: ReactNode;
  /** Zalogowana osoba w polu przypisanych działu (★ „twoje”, „(Ty)”). */
  me: { field: "technicians" | "salespeople"; id: number } | null;
}

function BoardCard({
  ev,
  wx,
  overdue,
  draggable,
  dragging,
  busy,
  onDragStart,
  onDragEnd,
  onOpen,
  onContextMenu,
  assignees,
  assigneeLabels,
  showTechBadges,
  meta: cardMeta,
  me,
}: BoardCardProps) {
  const meta = EVENT_TYPE_META[ev.type];
  const Icon = meta?.icon ?? Building2;
  const myId = me?.id ?? null;
  // Ja pierwszy (awatar z pierścieniem), reszta w kolejności z wydarzenia.
  const techs = myId != null ? [...assignees.filter((t) => t.id === myId), ...assignees.filter((t) => t.id !== myId)] : assignees;
  /** null = nie moje; liczba = ilu jeszcze przypisanych („+N”). */
  const mine = myId != null && assignees.some((t) => t.id === myId) ? assignees.length - 1 : null;
  const color = typeColor(ev.type);

  return (
    <div
      role="button"
      tabIndex={0}
      draggable={draggable}
      data-board-card={ev.id}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      onContextMenu={onContextMenu}
      aria-label={(mine != null ? `${mineLabel(mine)} · ` : "") + eventTipAria(ev)}
      data-mine={mine != null || undefined}
      {...tipAttrs(
        eventTipData(ev, {
          me,
          hint: draggable
            ? "Przeciągnij, by zmienić kolumnę · prawy przycisk: więcej akcji"
            : "Kliknij, by otworzyć szczegóły",
        })
      )}
      className={cn(
        "group relative rounded-md border bg-card py-2 pl-3 pr-2 text-left text-sm shadow-sm transition-[box-shadow,transform] hover:-translate-y-px hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
        dragging && "opacity-40 shadow-none",
        busy && "pointer-events-none opacity-60",
        ev.status === "cancelled" && "border-dashed opacity-70",
        ev.status === "done" && "opacity-80",
        overdue && "border-red-400/70 dark:border-red-400/50"
      )}
      style={{ borderLeftWidth: 3, borderLeftColor: color }}
    >
      <div className="flex items-start gap-1.5">
        <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color }} aria-label={meta?.label} />
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              "truncate font-medium leading-tight",
              ev.status === "done" && "font-normal text-muted-foreground",
              ev.status === "cancelled" && "font-normal line-through"
            )}
          >
            {ev.title}
          </div>
          <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">
            {fmtRange(ev.startAt, ev.endAt, ev.allDay)}
          </div>
          {cardMeta}
        </div>
        {/* ★ w prawym górnym rogu, w przepływie (shrink-0) — tytuł (truncate) ucina się przed nią. */}
        {mine != null && (
          <span
            className="mt-px inline-flex shrink-0 items-center gap-0.5 text-[10px] font-semibold leading-none text-muted-foreground"
            role="img"
            aria-label={mineLabel(mine)}
            data-testid="board-card-mine"
          >
            {mine > 0 && <span>+{mine}</span>}
            <Star className="h-3 w-3 shrink-0 fill-foreground stroke-background" strokeWidth={1.5} aria-hidden />
          </span>
        )}
      </div>

      {(ev.objectName ||
        techs.length > 0 ||
        ev.seriesId ||
        overdue ||
        (showTechBadges && (ev.billing || protocolBadgeKind(ev))) ||
        wx) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {ev.objectName && (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1">
              <Building2 className="h-3 w-3 shrink-0" aria-hidden />
              <span className="truncate">{ev.objectName}</span>
            </span>
          )}
          {techs.length > 0 && (
            <span
              className="inline-flex items-center gap-1"
              {...tipAttrs({
                title:
                  techs.length > 1
                    ? (assigneeLabels?.many ?? "Technicy")
                    : (assigneeLabels?.one ?? "Technik"),
                text: techs.map((t) => `${t.firstName} ${t.lastName}` + (t.id === myId ? " (Ty)" : "")).join("\n"),
              })}
            >
              <Users className="h-3 w-3 shrink-0" aria-hidden />
              {/* Bez nakładania (-space-x): każdy awatar ma własny okrąg (border-border), odstęp 4 px;
                  mój (zawsze pierwszy) ma pierścień z odsunięciem 1 px (ring-offset-card) — wystaje 2 px,
                  więc mieści się w odstępie i nie zasłania sąsiada. */}
              <span className="inline-flex items-center gap-1" data-testid="board-card-avatars">
                {techs.slice(0, 4).map((t) => (
                  <span
                    key={t.id}
                    className={cn(
                      "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-[9px] font-semibold leading-none tracking-tight text-foreground",
                      t.id === myId && "ring-1 ring-foreground ring-offset-1 ring-offset-card"
                    )}
                    data-mine-avatar={t.id === myId || undefined}
                  >
                    {initials(t)}
                  </span>
                ))}
                {techs.length > 4 && (
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-[9px] font-semibold leading-none">
                    +{techs.length - 4}
                  </span>
                )}
              </span>
            </span>
          )}
          {ev.seriesId && (
            <span
              className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium"
              {...tipAttrs({
                title: `Seria cykliczna${ev.series ? `: ${seriesShortLabel(ev.series.freq, ev.series.interval)}` : ""}`,
                text:
                  ev.seriesIndex != null && ev.seriesTotal != null
                    ? `Wystąpienie ${ev.seriesIndex} z ${ev.seriesTotal}`
                    : undefined,
              })}
            >
              <Repeat className="h-3 w-3" aria-hidden />
              {ev.series ? seriesShortLabel(ev.series.freq, ev.series.interval) : "seria"}
              {ev.seriesIndex != null && ev.seriesTotal != null && ` ${ev.seriesIndex}/${ev.seriesTotal}`}
            </span>
          )}
          {overdue && (
            <span
              className="inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-500/20 dark:text-red-200"
              {...tipAttrs({ title: "Po terminie", text: overdueTip(ev) })}
            >
              <AlertTriangle className="h-3 w-3" aria-hidden /> po terminie
            </span>
          )}
          <WeatherMark brief={wx} compact />
          {showTechBadges && (
            <>
              <BillingBadge billing={ev.billing} compact />
              <ProtocolBadge event={ev} compact />
              <QuoteBadge event={ev} compact />
              <RealizationBadge event={ev} compact />
            </>
          )}
        </div>
      )}
    </div>
  );
}
