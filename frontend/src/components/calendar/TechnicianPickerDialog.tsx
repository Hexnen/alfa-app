/**
 * Zaawansowany wybór techników („Więcej” przy liście w dialogu wydarzenia).
 *
 * Trzy kolumny: mapa (obiekt, bazy, województwa) | lista wszystkich aktywnych
 * (filtr „tylko w zasięgu”, szukajka, checkboxy, sort po dystansie) | szczegóły
 * podświetlonego technika (kontakt, baza, województwa, dystans, zajętość w dniu).
 * Mobile: kolumny w pionie. Zaznaczenie jest robocze — do formularza trafia
 * dopiero po „Zastosuj”.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Building2, CalendarClock, Car, MapPin, Phone, Search, TreePalm, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { calendarApi, type CalendarConflict, type Technician } from "@/lib/api";
import { eventTypeLabel, fmtRangeCompact } from "@/lib/calendar-labels";
import {
  TECH_TAB_LABEL,
  fmtRangeKm,
  fmtTravel,
  matchesTab,
  mergePickerSelection,
  pickerDefaultOnlyInRange,
  pickerEmptyText,
  pickerRowKeyAction,
  rangeBadgeParts,
  rangeFallbackText,
  rangeListMode,
  rangeReasonLabel,
  type PickerTab,
  type TechnicianRangeInfo,
  type TravelInfo,
} from "@/lib/technician-range";
import type { TechnicianRangeState } from "@/lib/use-technician-range";
import { cn } from "@/lib/utils";
import { TechnicianRangeMap } from "@/components/calendar/TechnicianRangeMap";

const TYPE_LABEL: Record<Technician["type"], string> = {
  internal: "Wewnętrzny",
  external: "Zewnętrzny",
};

export interface TechnicianPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  range: TechnicianRangeState;
  selectedIds: readonly number[];
  /** Bughunt F2: „lepcy” z sekcji „Kto” (wybrani w tej sesji dialogu) — też nie znikają z listy. */
  stickyIds?: readonly number[];
  onApply: (ids: number[]) => void;
  /** Urlop technika w terminie wydarzenia (tekst do pokazania) albo null. */
  leaveText?: (id: number) => string | null;
  /** Dzień wydarzenia „YYYY-MM-DD” — do zajętości; null = nie pokazujemy. */
  day: string | null;
  /** Edytowane wydarzenie — nie liczy się jako zajętość. */
  excludeEventId?: number;
}

const nextDay = (day: string): string => {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(y, m - 1, d + 1);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
};

export function TechnicianPickerDialog(props: TechnicianPickerDialogProps) {
  const { open, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="tech-picker-dialog"
        className="flex max-h-[94vh] w-[calc(100vw-1rem)] max-w-6xl flex-col gap-3 overflow-hidden p-4 sm:p-5"
      >
        {open && <PickerBody {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function PickerBody({
  onOpenChange,
  range,
  selectedIds,
  stickyIds,
  onApply,
  leaveText,
  day,
  excludeEventId,
}: TechnicianPickerDialogProps) {
  const target = range.target;
  const [selected, setSelected] = useState<Set<number>>(() => new Set(selectedIds));
  // Bughunt D1: przy 0 w zasięgu filtr startuje wyłączony (lista nie może być pusta na start).
  const [onlyInRange, setOnlyInRange] = useState(() => pickerDefaultOnlyInRange(range.ranked));
  const [query, setQuery] = useState("");
  // Etap 3 (korekta użytkownika): Wszyscy | Wew | Zew, domyślnie Wszyscy.
  const [tab, setTab] = useState<PickerTab>("all");
  // Bughunt F2: wybrani przy otwarciu i każdy kliknięty w tej sesji zostają na liście
  // także po odznaczeniu (filtr „Tylko w zasięgu” ich nie chowa).
  const [sticky, setSticky] = useState<Set<number>>(() => new Set([...selectedIds, ...(stickyIds ?? [])]));
  const [highlightedId, setHighlightedId] = useState<number | null>(
    () => selectedIds[0] ?? range.ranked.find((r) => r.info.inRange)?.t.id ?? null
  );

  const toggle = (id: number) => {
    setSticky((s) => (s.has(id) ? s : new Set(s).add(id)));
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
    setHighlightedId(id);
  };

  const inRangeCount = range.ranked.filter((r) => r.info.inRange).length;
  const tabRanked = useMemo(() => range.ranked.filter((r) => matchesTab(r.t.type, tab)), [range.ranked, tab]);
  const tabInRange = tabRanked.filter((r) => r.info.inRange).length;
  const fallbackText = rangeFallbackText(rangeListMode(tabRanked));
  const tabCounts: Record<PickerTab, number> = {
    all: range.ranked.length,
    internal: range.ranked.filter((r) => r.t.type === "internal").length,
    external: range.ranked.filter((r) => r.t.type === "external").length,
  };
  const visible = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("pl");
    return tabRanked.filter(({ t, info }) => {
      if (onlyInRange && !info.inRange && !selected.has(t.id) && !sticky.has(t.id)) return false;
      if (!q) return true;
      const hay = [t.firstName, t.lastName, t.company, t.baseLabel, t.phone, ...(t.regions ?? [])]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase("pl");
      return hay.includes(q);
    });
  }, [tabRanked, onlyInRange, query, selected, sticky]);

  const highlighted = range.ranked.find((r) => r.t.id === highlightedId) ?? null;

  if (!target) return null;
  return (
    <>
      <DialogHeader className="pr-6">
        <DialogTitle>Wybór techników</DialogTitle>
        <DialogDescription>
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5 text-rose-600" aria-hidden />
            {target.label || "Obiekt"}
          </span>
          {target.voivodeship && <> · woj. {target.voivodeship}</>} · w zasięgu: {inRangeCount} z{" "}
          {range.ranked.length}
          {range.travelLoading && <span data-testid="tech-picker-travel-loading"> · czas dojazdu: liczę…</span>}
        </DialogDescription>
      </DialogHeader>

      <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_17rem] lg:overflow-hidden">
        {/* Mapa */}
        <TechnicianRangeMap
          className="h-64 sm:h-80 lg:h-auto lg:min-h-[28rem]"
          target={target}
          items={range.ranked}
          selected={selected}
          highlightedId={highlightedId}
          onPinClick={toggle}
        />

        {/* Lista */}
        <div className="flex flex-col gap-2 lg:min-h-0">
          <div
            role="tablist"
            aria-label="Rodzaj technika"
            data-testid="tech-picker-tabs"
            className="grid grid-cols-3 rounded-md border bg-muted/40 p-0.5 text-sm"
          >
            {(["all", "internal", "external"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                data-testid={`tech-picker-tab-${k}`}
                onClick={() => setTab(k)}
                className={cn(
                  "rounded px-2 py-1 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  tab === k ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                )}
              >
                {TECH_TAB_LABEL[k]} <span className="tabular-nums opacity-70">{tabCounts[k]}</span>
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              data-testid="tech-picker-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Szukaj: nazwisko, firma, miasto, województwo…"
              className="h-9 pl-8"
            />
          </div>
          <label className="flex cursor-pointer select-none items-center gap-2 text-sm">
            <Checkbox
              data-testid="tech-picker-only-range"
              checked={onlyInRange}
              onCheckedChange={(v) => setOnlyInRange(v === true)}
            />
            Tylko w zasięgu
            {fallbackText && (
              <span data-testid="tech-picker-fallback" className="text-xs text-muted-foreground">
                · {fallbackText}
              </span>
            )}
            <span className="ml-auto text-xs text-muted-foreground">wybrano: {selected.size}</span>
          </label>
          <ul
            data-testid="tech-picker-list"
            className="max-h-72 min-h-[6rem] divide-y overflow-y-auto rounded-md border lg:max-h-none lg:min-h-0 lg:flex-1"
          >
            {visible.length === 0 && (
              <li data-testid="tech-picker-empty" className="p-3 text-sm text-muted-foreground">
                {pickerEmptyText({ onlyInRange, query, inRangeCount: tabInRange, tabCount: tabRanked.length, tab })}
              </li>
            )}
            {visible.map(({ t, info }) => {
              const checked = selected.has(t.id);
              const leave = leaveText?.(t.id);
              return (
                <li
                  key={t.id}
                  data-testid={`tech-picker-item-${t.id}`}
                  tabIndex={0}
                  aria-current={t.id === highlightedId ? "true" : undefined}
                  aria-label={`${t.firstName} ${t.lastName} — szczegóły (Enter), zaznacz (spacja)`}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 px-2.5 py-2 text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    t.id === highlightedId && "bg-muted"
                  )}
                  onClick={() => setHighlightedId(t.id)}
                  onKeyDown={(e) => {
                    // Klawisze z checkboxa w środku wiersza obsługuje sam checkbox.
                    if (e.target !== e.currentTarget) return;
                    const action = pickerRowKeyAction(e.key);
                    if (!action) return;
                    e.preventDefault();
                    if (action === "highlight") setHighlightedId(t.id);
                    else toggle(t.id);
                  }}
                >
                  <Checkbox
                    tabIndex={-1}
                    checked={checked}
                    aria-label={`${checked ? "Odznacz" : "Zaznacz"} ${t.firstName} ${t.lastName}`}
                    onClick={(e) => e.stopPropagation()}
                    onCheckedChange={() => toggle(t.id)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">
                        {t.firstName} {t.lastName}
                      </span>
                      {leave && (
                        <TreePalm className="h-3.5 w-3.5 shrink-0 text-rose-600" aria-label="urlop w tym terminie" />
                      )}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {[t.baseLabel, t.company].filter(Boolean).join(" · ") || "—"}
                    </div>
                  </div>
                  <RangeBadge info={info} voivodeship={target.voivodeship} travel={range.travel.get(t.id)} />
                </li>
              );
            })}
          </ul>
        </div>

        {/* Szczegóły */}
        <div data-testid="tech-picker-details" className="rounded-md border p-3 text-sm">
          {highlighted ? (
            <TechnicianDetails
              key={highlighted.t.id}
              t={highlighted.t}
              info={highlighted.info}
              voivodeship={target.voivodeship}
              travel={range.travel.get(highlighted.t.id) ?? null}
              travelLoading={range.travelLoading}
              checked={selected.has(highlighted.t.id)}
              onToggle={() => toggle(highlighted.t.id)}
              leave={leaveText?.(highlighted.t.id) ?? null}
              day={day}
              excludeEventId={excludeEventId}
            />
          ) : (
            <p className="text-muted-foreground">Kliknij technika na liście albo pinezkę na mapie.</p>
          )}
        </div>
      </div>

      <DialogFooter className="gap-2 sm:gap-2">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          Anuluj
        </Button>
        <Button
          type="button"
          data-testid="tech-picker-apply"
          onClick={() => {
            // Bez zmian zestawu → ta sama tablica (formularz się nie brudzi); nowi doklejani po dystansie.
            onApply(mergePickerSelection(selectedIds, selected, range.ranked.map((r) => r.t.id)));
            onOpenChange(false);
          }}
        >
          Zastosuj ({selected.size})
        </Button>
      </DialogFooter>
    </>
  );
}

export function RangeBadge({
  info,
  voivodeship,
  travel,
  className,
}: {
  info: TechnicianRangeInfo;
  voivodeship: string | null;
  /** Etap 3: czas dojazdu (krótko: „~1 h 05 min”, szacunek z dopiskiem „szac.”). */
  travel?: TravelInfo | null;
  className?: string;
}) {
  const { km, label } = rangeBadgeParts(info, voivodeship);
  const time = info.distanceKm != null ? fmtTravel(travel) : "";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 flex-col items-end text-right text-[11px] leading-tight",
        info.inRange ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground",
        className
      )}
    >
      {(time || km) && (
        <span className="font-medium tabular-nums">
          {time && (
            <span data-testid="tech-travel" className={cn(travel?.source === "straight" && "italic")}>
              {time}
            </span>
          )}
          {time && km && " · "}
          {km}
        </span>
      )}
      <span className={cn(info.noArea && "italic")}>{label}</span>
    </span>
  );
}

function TechnicianDetails({
  t,
  info,
  voivodeship,
  travel,
  travelLoading,
  checked,
  onToggle,
  leave,
  day,
  excludeEventId,
}: {
  t: Technician;
  info: TechnicianRangeInfo;
  voivodeship: string | null;
  travel: TravelInfo | null;
  travelLoading: boolean;
  checked: boolean;
  onToggle: () => void;
  leave: string | null;
  day: string | null;
  excludeEventId?: number;
}) {
  // Zajętość w dniu wydarzenia — ten sam endpoint co kolizje w formularzu, zakres = cały dzień.
  const [busy, setBusy] = useState<CalendarConflict[] | null>(null);
  useEffect(() => {
    if (!day) return;
    let cancelled = false;
    calendarApi
      .conflicts({ technicianIds: [t.id], startAt: day, endAt: nextDay(day), excludeId: excludeEventId })
      .then((res) => {
        if (!cancelled) setBusy((res.data ?? []).filter((c) => c.conflictKind !== "urlop"));
      })
      .catch(() => {
        if (!cancelled) setBusy([]);
      });
    return () => {
      cancelled = true;
    };
  }, [t.id, day, excludeEventId]);

  const km = fmtRangeKm(info.distanceKm);
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-base font-semibold">
            {t.firstName} {t.lastName}
          </div>
          <div className="text-xs text-muted-foreground">{TYPE_LABEL[t.type] ?? t.type}</div>
        </div>
        <Button
          type="button"
          size="sm"
          variant={checked ? "secondary" : "default"}
          data-testid="tech-picker-toggle"
          onClick={onToggle}
        >
          {checked ? (
            <>
              <X className="mr-1 h-3.5 w-3.5" /> Odznacz
            </>
          ) : (
            "Wybierz"
          )}
        </Button>
      </div>

      <div className="space-y-1.5 text-sm">
        {t.phone && (
          <Row icon={Phone}>
            <a className="hover:underline" href={`tel:${t.phone.replace(/\s+/g, "")}`}>
              {t.phone}
            </a>
          </Row>
        )}
        {t.company && <Row icon={Building2}>{t.company}</Row>}
        <Row icon={MapPin}>
          {t.baseLabel ? (
            <>
              {t.baseLabel}
              {km && <span className="text-muted-foreground"> · {km} od obiektu</span>}
            </>
          ) : (
            <span className="text-muted-foreground">bez bazy</span>
          )}
        </Row>
        {info.distanceKm != null && (
          <Row icon={Car}>
            <span data-testid="tech-picker-travel">
              {travel ? (
                <>
                  Dojazd: {fmtTravel(travel, true)}
                  {travelLoading && travel.source === "straight" && <span className="text-muted-foreground"> · liczę trasę…</span>}
                </>
              ) : travelLoading ? (
                <span className="text-muted-foreground">Dojazd: liczę…</span>
              ) : (
                <span className="text-muted-foreground">Dojazd: brak danych</span>
              )}
            </span>
          </Row>
        )}
      </div>

      <div>
        <div className="mb-1 text-xs font-medium text-muted-foreground">Zakres</div>
        {t.regions?.length ? (
          <div className="flex flex-wrap gap-1">
            {t.regions.map((r) => (
              <span
                key={r}
                className={cn(
                  "rounded-full border px-1.5 py-px text-[11px]",
                  r === voivodeship && "border-emerald-500/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                )}
              >
                {r}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Bez województw — liczy się odległość bazy.</p>
        )}
        <p
          className={cn(
            "mt-1.5 text-xs",
            info.inRange ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"
          )}
        >
          {info.inRange ? `W zasięgu: ${rangeReasonLabel(info, voivodeship)}` : `Poza zasięgiem — ${rangeReasonLabel(info, voivodeship)}`}
        </p>
      </div>

      {(leave || day) && (
        <div>
          <div className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <CalendarClock className="h-3.5 w-3.5" /> Tego dnia
          </div>
          {leave && (
            <p className="mb-1 flex items-start gap-1 text-xs text-rose-700 dark:text-rose-300">
              <TreePalm className="mt-px h-3.5 w-3.5 shrink-0" /> {leave}
            </p>
          )}
          {day &&
            (busy == null ? (
              <p className="text-xs text-muted-foreground">sprawdzam…</p>
            ) : busy.length === 0 ? (
              <p className="text-xs text-muted-foreground">Brak innych wydarzeń.</p>
            ) : (
              <ul data-testid="tech-picker-busy" className="space-y-0.5 text-xs">
                {busy.map((c) => (
                  <li key={c.id} className="truncate">
                    <span className="tabular-nums">{fmtRangeCompact(c.startAt, c.endAt, c.allDay) || "cały dzień"}</span>{" "}
                    · {eventTypeLabel(c.type)} — {c.title}
                  </li>
                ))}
              </ul>
            ))}
        </div>
      )}
    </div>
  );
}

function Row({ icon: Icon, children }: { icon: typeof Phone; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}
