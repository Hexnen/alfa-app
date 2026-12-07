/**
 * Lista aktywności handlowca — jeden wiersz na wydarzenie kalendarza działu
 * handlowego. Używa jej ekran „Aktywności" (cztery grupy) i „Agenda na dziś"
 * na pulpicie (wariant `compact`).
 *
 * Komponent sam wykonuje dwie mikroakcje, bo w obu miejscach znaczą to samo:
 *  - „Zrobione" = PUT z pełnym payloadem i `status: "done"` (backend nie ma
 *    endpointu na sam status — tak samo robi to menu kontekstowe kalendarza),
 *  - „Przełóż +1 dzień" = PATCH `/move` (ta sama ścieżka co drag&drop).
 * Po udanym zapisie woła `onDone` / `onPostpone`, żeby rodzic odświeżył dane;
 * brak handlera = przycisku nie ma (tak wyłącza się akcje w trybie do odczytu).
 */
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Check, Clock, Handshake, Loader2, Phone, Timer } from "lucide-react";
import {
  calendarApi,
  type CalendarEvent,
  type CalendarEventInput,
} from "@/lib/api";
import {
  EVENT_TYPE_META,
  EVENT_TYPE_UI,
  fmtRange,
  fmtRangeCompact,
  fmtRelative,
  initials,
  parseLocal,
  toDateStr,
  toDateTimeStr,
} from "@/lib/calendar-labels";
import { leadHref } from "@/lib/sales-labels";
import { tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Kubełek, w którym wiersz się znalazł — decyduje o formacie terminu i pustce. */
export type ActivityGroup = "overdue" | "today" | "upcoming" | "done";

const EMPTY_TEXT: Record<ActivityGroup, string> = {
  overdue: "Nic nie zalega — wszystkie terminy dopięte.",
  today: "Na dziś nie ma zaplanowanych aktywności.",
  upcoming: "Nic nie czeka w najbliższych dniach — zaplanuj następny krok.",
  done: "W tym okresie nic nie zostało wykonane.",
};

/**
 * `CalendarEvent` → pełny payload PUT. W przeciwieństwie do bliźniaka z
 * `CalendarPage` NIESIE dział, szansę i osobę kontaktową: bez `department`
 * backend przyjąłby domyślne `technical` i odrzucił zapis („nie można zmienić
 * działu"), a bez `leadId`/`contactId` cicho zerwałby powiązania aktywności.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function toSalesEventInput(ev: CalendarEvent): CalendarEventInput {
  return {
    type: ev.type,
    title: ev.title,
    description: ev.description,
    location: ev.location,
    startAt: ev.startAt,
    endAt: ev.endAt,
    allDay: ev.allDay,
    status: ev.status,
    objectId: ev.objectId,
    department: ev.department,
    technicianIds: [],
    salespersonIds: (ev.salespeople ?? []).map((s) => s.id),
    leadId: ev.leadId ?? null,
    contactId: ev.contactId ?? null,
    ...(ev.noteId != null ? { noteId: ev.noteId } : {}),
  };
}

/** Przesunięcie terminu o pełne dni z zachowaniem godziny (i formatu all-day). */
// eslint-disable-next-line react-refresh/only-export-components
export function shiftDays(v: string, days: number, allDay: boolean): string {
  const d = parseLocal(v);
  d.setDate(d.getDate() + days);
  return allDay ? toDateStr(d) : toDateTimeStr(d);
}

/** Termin w formacie właściwym dla grupy: zaległe i dzisiejsze czyta się względnie. */
function termLabel(ev: CalendarEvent, group: ActivityGroup): string {
  if (group === "overdue") return fmtRelative(ev.startAt);
  if (group === "today") {
    return ev.allDay ? "cały dzień" : fmtRangeCompact(ev.startAt, ev.endAt, ev.allDay) || "cały dzień";
  }
  return fmtRange(ev.startAt, ev.endAt, ev.allDay);
}

export interface ActivityListProps {
  events: CalendarEvent[];
  /** Klik w wiersz — rodzic otwiera `CalendarEventDialog`. */
  onOpen: (ev: CalendarEvent) => void;
  /** Wywołane PO udanym oznaczeniu jako wykonane (rodzic odświeża dane). */
  onDone?: (ev: CalendarEvent) => void;
  /** Wywołane PO udanym przełożeniu terminu. */
  onPostpone?: (ev: CalendarEvent) => void;
  grouping?: ActivityGroup;
  /** Gęstsza wersja — pulpit ma mało miejsca, więc bez opisów i drugiej linii. */
  compact?: boolean;
  /** Nadpisanie tekstu pustego stanu (np. „Brak aktywności tego typu"). */
  emptyText?: ReactNode;
  /** Prefiks `data-testid` — „aktywnosci" na ekranie listy, „pulpit" na pulpicie. */
  testIdPrefix?: string;
  className?: string;
}

export function ActivityList({
  events,
  onOpen,
  onDone,
  onPostpone,
  grouping = "upcoming",
  compact = false,
  emptyText,
  testIdPrefix = "aktywnosci",
  className,
}: ActivityListProps) {
  /** Id wiersza w trakcie zapisu — blokuje oba przyciski tylko w tym wierszu. */
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (ev: CalendarEvent, fn: () => Promise<unknown>, after?: (ev: CalendarEvent) => void) => {
    setBusyId(ev.id);
    setError(null);
    try {
      await fn();
      after?.(ev);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Nie udało się zapisać zmiany.");
    } finally {
      setBusyId(null);
    }
  };

  if (events.length === 0) {
    return (
      <p className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground" data-testid={`${testIdPrefix}-empty`}>
        {emptyText ?? EMPTY_TEXT[grouping]}
      </p>
    );
  }

  return (
    <div className={cn("space-y-1.5", className)}>
      {error && (
        <p className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <ul className="divide-y rounded-md border" data-testid={`${testIdPrefix}-list`}>
        {events.map((ev) => {
          const meta = EVENT_TYPE_META[ev.type];
          const Icon = meta?.icon ?? Clock;
          const busy = busyId === ev.id;
          const people = ev.salespeople ?? [];
          return (
            <li
              key={ev.id}
              data-testid={`${testIdPrefix}-row-${ev.id}`}
              className={cn(
                "flex items-center gap-2 px-2.5 hover:bg-muted/50",
                compact ? "py-1.5" : "py-2"
              )}
            >
              <span
                className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-md", EVENT_TYPE_UI[ev.type]?.soft)}
                {...tip(meta?.label ?? ev.type)}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden />
                <span className="sr-only">{meta?.label ?? ev.type}</span>
              </span>

              <span
                className={cn(
                  "shrink-0 truncate text-xs tabular-nums",
                  compact ? "w-24" : "w-32",
                  grouping === "overdue" ? "font-medium text-destructive" : "text-muted-foreground"
                )}
                {...tip(fmtRange(ev.startAt, ev.endAt, ev.allDay))}
              >
                {grouping === "overdue" && <AlertTriangle className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden />}
                {termLabel(ev, grouping)}
              </span>

              <button
                type="button"
                onClick={() => onOpen(ev)}
                data-testid={`${testIdPrefix}-open-${ev.id}`}
                className="min-w-[6rem] flex-1 basis-0 truncate rounded px-1 text-left text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className={cn(ev.status === "cancelled" && "line-through")}>{ev.title}</span>
                {!compact && ev.objectName && (
                  <span className="ml-2 text-xs text-muted-foreground">{ev.objectName}</span>
                )}
              </button>

              {ev.leadId != null && (
                <Link
                  to={leadHref(ev.leadId)}
                  {...tip(`Szansa: ${ev.leadTitle ?? `#${ev.leadId}`}`)}
                  className="hidden min-w-0 max-w-[10rem] shrink items-center gap-1 truncate text-xs text-muted-foreground hover:text-foreground hover:underline md:inline-flex"
                >
                  <Handshake className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{ev.leadTitle ?? `Szansa #${ev.leadId}`}</span>
                </Link>
              )}

              {compact ? null : ev.contactId != null && ev.contactPhone ? (
                <a
                  href={`tel:${ev.contactPhone.replace(/\s+/g, "")}`}
                  {...tip(`Zadzwoń: ${ev.contactName ?? ""} ${ev.contactPhone}`.trim())}
                  className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline lg:inline-flex"
                >
                  <Phone className="h-3.5 w-3.5" aria-hidden />
                  {ev.contactName ?? ev.contactPhone}
                </a>
              ) : ev.contactName ? (
                <span className="hidden shrink-0 text-xs text-muted-foreground lg:inline">{ev.contactName}</span>
              ) : null}

              {!compact && people.length > 0 && (
                <span
                  className="hidden shrink-0 text-xs font-medium text-muted-foreground sm:inline"
                  {...tip(
                    `${people.length > 1 ? "Handlowcy" : "Handlowiec"}: ${people
                      .map((s) => `${s.firstName} ${s.lastName}`.trim())
                      .join(", ")}`
                  )}
                >
                  {people.map((s) => initials(`${s.firstName} ${s.lastName}`.trim())).join(" ")}
                </span>
              )}

              <span className="flex shrink-0 items-center gap-1">
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />}
                {onDone && ev.status !== "done" && (
                  <button
                    type="button"
                    disabled={busy}
                    data-testid={`${testIdPrefix}-done-${ev.id}`}
                    {...tip("Oznacz jako wykonane")}
                    onClick={() =>
                      void run(
                        ev,
                        () =>
                          calendarApi.update(
                            ev.id,
                            { ...toSalesEventInput(ev), status: "done" },
                            ev.seriesId ? "this" : undefined
                          ),
                        onDone
                      )
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium hover:bg-muted disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden />
                    {/* Na telefonie same ikony — z etykietami wiersz nie mieścił się w 390 px. */}
                    <span className={compact ? "sr-only" : "sr-only sm:not-sr-only"}>Zrobione</span>
                  </button>
                )}
                {onPostpone && ev.status !== "done" && (
                  <button
                    type="button"
                    disabled={busy}
                    data-testid={`${testIdPrefix}-postpone-${ev.id}`}
                    {...tip("Przełóż termin o jeden dzień")}
                    onClick={() =>
                      void run(
                        ev,
                        () =>
                          calendarApi.move(ev.id, {
                            startAt: shiftDays(ev.startAt, 1, ev.allDay),
                            endAt: shiftDays(ev.endAt, 1, ev.allDay),
                            allDay: ev.allDay,
                          }),
                        onPostpone
                      )
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium hover:bg-muted disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Timer className="h-3.5 w-3.5" aria-hidden />
                    <span className="sr-only">Przełóż o dzień</span>
                    {!compact && <span aria-hidden className="hidden sm:inline">+1 dzień</span>}
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default ActivityList;

// ---------------------------------------------------------------------------
// Podział na kubełki — wspólny dla ekranu „Aktywności" i pulpitu
// ---------------------------------------------------------------------------

export interface ActivityBuckets {
  overdue: CalendarEvent[];
  today: CalendarEvent[];
  upcoming: CalendarEvent[];
  done: CalendarEvent[];
}

/**
 * Rozdziela pobrany zakres wydarzeń na cztery kubełki. Podział jest po stronie
 * klienta świadomie: jedno zapytanie o szeroki zakres wystarcza na wszystkie
 * sekcje, a granice („dziś", „7 dni") liczy się w strefie przeglądarki, czyli
 * tak, jak widzi je handlowiec.
 *
 * Odpada to, co nie jest robotą do zrobienia: odwołane i usunięte wydarzenia.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function splitActivities(
  events: CalendarEvent[],
  opts: { upcomingDays?: number; doneDays?: number; now?: Date } = {}
): ActivityBuckets {
  const now = opts.now ?? new Date();
  const upcomingDays = opts.upcomingDays ?? 7;
  const doneDays = opts.doneDays ?? 30;
  const todayStr = toDateStr(now);
  const horizon = new Date(now);
  horizon.setDate(horizon.getDate() + upcomingDays);
  const horizonStr = toDateStr(horizon);
  const doneFrom = new Date(now);
  doneFrom.setDate(doneFrom.getDate() - doneDays);
  const doneFromStr = toDateStr(doneFrom);

  const out: ActivityBuckets = { overdue: [], today: [], upcoming: [], done: [] };
  for (const ev of events) {
    if (ev.deletedAt || ev.status === "cancelled") continue;
    const day = toDateStr(parseLocal(ev.startAt));
    if (ev.status === "done") {
      if (day >= doneFromStr) out.done.push(ev);
      continue;
    }
    if (parseLocal(ev.endAt).getTime() < now.getTime()) out.overdue.push(ev);
    else if (day <= todayStr) out.today.push(ev);
    else if (day <= horizonStr) out.upcoming.push(ev);
  }
  const byStart = (a: CalendarEvent, b: CalendarEvent) => a.startAt.localeCompare(b.startAt);
  out.overdue.sort(byStart);
  out.today.sort(byStart);
  out.upcoming.sort(byStart);
  out.done.sort((a, b) => b.startAt.localeCompare(a.startAt));
  return out;
}

// ---------------------------------------------------------------------------
// Mikroakcje i wiersz „strumienia” (karta szansy — LeadNowPanel / LeadHistory)
// ---------------------------------------------------------------------------

/** „Zrobione” — ten sam zapis co przycisk w `ActivityList` (PUT z pełnym payloadem). */
// eslint-disable-next-line react-refresh/only-export-components
export function markActivityDone(ev: CalendarEvent) {
  return calendarApi.update(ev.id, { ...toSalesEventInput(ev), status: "done" }, ev.seriesId ? "this" : undefined);
}

/** Odwołanie zaplanowanej aktywności (status „Anulowane”) — T5: zamknięta szansa sprząta swoje terminy. */
// eslint-disable-next-line react-refresh/only-export-components
export function cancelActivity(ev: CalendarEvent) {
  return calendarApi.update(ev.id, { ...toSalesEventInput(ev), status: "cancelled" }, ev.seriesId ? "this" : undefined);
}

/**
 * Przełożenie na wskazany dzień z zachowaniem godziny i długości (PATCH `/move`,
 * ta sama ścieżka co „+1 dzień” i drag&drop w kalendarzu).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function moveActivityToDay(ev: CalendarEvent, day: string) {
  const from = toDateStr(parseLocal(ev.startAt));
  const days = Math.round((parseLocal(day).getTime() - parseLocal(from).getTime()) / 86_400_000);
  return calendarApi.move(ev.id, {
    startAt: shiftDays(ev.startAt, days, ev.allDay),
    endAt: shiftDays(ev.endAt, days, ev.allDay),
    allDay: ev.allDay,
  });
}

/**
 * Jeden wiersz aktywności w strumieniu karty szansy (makieta: ikona w kółku,
 * pogrubiony tytuł · typ, opis, kto; termin po prawej). Bez kolumny szansy —
 * na karcie szansy to zawsze ta sama szansa (audyt U6). `data-testid` jak
 * w `ActivityList`: `${prefix}-row|open|done|postpone-${id}`.
 */
export function ActivityStreamRow({
  ev,
  group,
  testIdPrefix,
  onOpen,
  onDone,
  onPostpone,
  compact = false,
  extra,
}: {
  ev: CalendarEvent;
  group: ActivityGroup;
  testIdPrefix: string;
  onOpen: (ev: CalendarEvent) => void;
  onDone?: (ev: CalendarEvent) => void;
  onPostpone?: (ev: CalendarEvent) => void;
  /**
   * Bugfixy po 1.26.2 (pkt 4): wiersz jednolinijkowy dla „Zaplanowanych” karty szansy —
   * tytuł · typ, termin i akcje „Zrobione” / „+1 dzień” w tej samej linii (opis w dymku).
   * Domyślnie false — pełny wiersz bez zmian.
   */
  compact?: boolean;
  /** Dodatkowa treść pod opisem (pełny wiersz) — np. miniatury załączników w Historii szansy. */
  extra?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const meta = EVENT_TYPE_META[ev.type];
  const Icon = meta?.icon ?? Clock;
  const people = (ev.salespeople ?? []).map((s) => `${s.firstName} ${s.lastName}`.trim()).filter(Boolean);
  const run = async (fn: () => Promise<unknown>, after?: (ev: CalendarEvent) => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      after?.(ev);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Nie udało się zapisać zmiany.");
    } finally {
      setBusy(false);
    }
  };
  const planned = ev.status !== "done";
  // Notatka szansy (K5) jest całodniowa — „kiedy” to chwila zapisu, nie północ (fmtRelative bierze UTC jak w dzienniku).
  const doneAt = ev.allDay && ev.type === "notatka" && ev.createdAt ? ev.createdAt : ev.startAt;
  const term = group === "done" ? fmtRelative(doneAt) : group === "overdue" ? `zaległe · ${fmtRelative(ev.startAt)}` : fmtRange(ev.startAt, ev.endAt, ev.allDay);
  const doneBtn = planned && onDone && (
    <button
      type="button"
      disabled={busy}
      data-testid={`${testIdPrefix}-done-${ev.id}`}
      onClick={() => void run(() => markActivityDone(ev), onDone)}
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-2 text-xs font-medium hover:bg-muted disabled:opacity-50",
        compact ? "h-9 md:h-6" : "h-9 md:h-7"
      )}
    >
      <Check className="h-3.5 w-3.5" aria-hidden /> Zrobione
    </button>
  );
  const postponeBtn = planned && onPostpone && (
    <button
      type="button"
      disabled={busy}
      data-testid={`${testIdPrefix}-postpone-${ev.id}`}
      {...tip("Przełóż termin o jeden dzień")}
      onClick={() =>
        void run(
          () =>
            calendarApi.move(ev.id, {
              startAt: shiftDays(ev.startAt, 1, ev.allDay),
              endAt: shiftDays(ev.endAt, 1, ev.allDay),
              allDay: ev.allDay,
            }),
          onPostpone
        )
      }
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50",
        compact ? "h-9 md:h-6" : "h-9 md:h-7"
      )}
    >
      <Timer className="h-3.5 w-3.5" aria-hidden /> +1 dzień
    </button>
  );
  if (compact) {
    const details = [ev.description, people.join(", "), ev.contactName, ev.location].filter(Boolean).join(" · ");
    return (
      <li data-testid={`${testIdPrefix}-row-${ev.id}`} data-compact="1" className="py-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-full", EVENT_TYPE_UI[ev.type]?.soft ?? "bg-muted")} aria-hidden>
            <Icon className="h-3 w-3" />
          </span>
          <button
            type="button"
            onClick={() => onOpen(ev)}
            data-testid={`${testIdPrefix}-open-${ev.id}`}
            className="min-w-0 flex-1 truncate rounded text-left text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            {...(details ? tip(details) : {})}
          >
            <span className={cn("font-medium", ev.status === "cancelled" && "line-through")}>{ev.title}</span>
            <span className="text-muted-foreground"> · {(meta?.label ?? ev.type).toLowerCase()}</span>
          </button>
          <span
            className={cn("shrink-0 whitespace-nowrap text-xs tabular-nums", group === "overdue" ? "font-medium text-destructive" : "text-muted-foreground")}
            {...tip(fmtRange(ev.startAt, ev.endAt, ev.allDay))}
          >
            {group === "overdue" && <AlertTriangle className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden />}
            {term}
          </span>
          {(doneBtn || postponeBtn) && (
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {doneBtn}
              {postponeBtn}
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />}
            </span>
          )}
        </div>
        {error && (
          <p className="pl-8 text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
      </li>
    );
  }
  return (
    <li data-testid={`${testIdPrefix}-row-${ev.id}`} className="flex gap-3 py-2.5">
      <span
        className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full", EVENT_TYPE_UI[ev.type]?.soft ?? "bg-muted")}
        aria-hidden
      >
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-start justify-between gap-3">
          <button
            type="button"
            onClick={() => onOpen(ev)}
            data-testid={`${testIdPrefix}-open-${ev.id}`}
            className="min-w-0 rounded text-left text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className={cn("font-semibold", ev.status === "cancelled" && "line-through")}>{ev.title}</span>
            <span className="text-muted-foreground"> · {(meta?.label ?? ev.type).toLowerCase()}</span>
          </button>
          <span
            className={cn(
              "shrink-0 whitespace-nowrap pt-0.5 text-xs tabular-nums",
              group === "overdue" ? "font-medium text-destructive" : "text-muted-foreground"
            )}
            {...tip(fmtRange(ev.startAt, ev.endAt, ev.allDay))}
          >
            {group === "overdue" && <AlertTriangle className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden />}
            {term}
          </span>
        </div>
        {ev.description && <p className="line-clamp-3 whitespace-pre-line text-sm text-muted-foreground">{ev.description}</p>}
        {extra}
        {(people.length > 0 || ev.contactName || ev.location) && (
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            {people.length > 0 && <span>{people.join(", ")}</span>}
            {ev.contactName && (
              <>
                {people.length > 0 && <span aria-hidden>·</span>}
                {ev.contactPhone ? (
                  <a href={`tel:${ev.contactPhone.replace(/\s+/g, "")}`} className="inline-flex items-center gap-1 hover:text-foreground hover:underline">
                    <Phone className="h-3 w-3" aria-hidden /> {ev.contactName}
                  </a>
                ) : (
                  <span>{ev.contactName}</span>
                )}
              </>
            )}
            {ev.location && (
              <>
                {(people.length > 0 || ev.contactName) && <span aria-hidden>·</span>}
                <span className="truncate">{ev.location}</span>
              </>
            )}
          </p>
        )}
        {planned && (onDone || onPostpone) && (
          <div className="flex items-center gap-1.5 pt-1">
            {doneBtn}
            {postponeBtn}
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />}
          </div>
        )}
        {error && (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}
