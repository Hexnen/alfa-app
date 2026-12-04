/**
 * Pasek filtrów kalendarza (techniczny i handlowy — wspólny `CalendarPage`):
 *
 *  - `FiltersPopover` — jeden przycisk „Filtry” (licznik aktywnych) + panel pod nim
 *    ze WSZYSTKIMI grupami filtrów (desktop; na telefonie ten sam zestaw grup trafia
 *    do arkusza `FiltersSheet` w CalendarPage),
 *  - `AppliedFilters` — czipy wyłącznie faktycznie ustawionych filtrów („×” zdejmuje
 *    jeden, klik w czip otwiera panel); gdy nic nie ustawiono, rząd nie istnieje,
 *  - `CreatedByFilter` — filtr „Utworzył” (autorzy wydarzeń z licznikami w zakresie),
 *  - `FilterGroup` — nagłówek grupy w panelu / arkuszu.
 *
 * Stan filtrów żyje w CalendarPage (localStorage + zestawy) — tu tylko prezentacja.
 * Kontrakt: docs/KALENDARZ-PASEK-FILTRY.md.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Filter, FilterX, UserPen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Grupa filtrów (nagłówek + treść)
// ---------------------------------------------------------------------------

export function FilterGroup({
  label,
  children,
  className,
  testId,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section className={cn("min-w-0 space-y-1.5", className)} data-testid={testId}>
      <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</h4>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Przycisk „Filtry” + panel (desktop)
// ---------------------------------------------------------------------------

/** Szerokość panelu: dwie kolumny (chipy | listy osób). */
const PANEL_W = 720;

export function FiltersPopover({
  open,
  onOpenChange,
  count,
  onClear,
  left,
  right,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Liczba aktywnych grup filtrów (znaczek na przycisku). */
  count: number;
  onClear: () => void;
  /** Lewa kolumna panelu — grupy chipów (typ, status, rozliczenie…). */
  left: ReactNode;
  /** Prawa kolumna — listy osób (przypisani, „Utworzył”, szansa). */
  right: ReactNode;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  // Najświeższy callback w refie — nasłuchy nie muszą się przepinać przy każdym renderze.
  const onOpenChangeRef = useRef(onOpenChange);
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);

  // Pozycja: pod przyciskiem, dosunięta do krawędzi okna; wysokość do dołu ekranu.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const el = popRef.current;
      const btn = btnRef.current;
      if (!el || !btn) return;
      const r = btn.getBoundingClientRect();
      const w = Math.min(PANEL_W, window.innerWidth - 16);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
      el.style.width = `${w}px`;
      el.style.left = `${left}px`;
      el.style.top = `${r.bottom + 6}px`;
      el.style.maxHeight = `${Math.max(240, window.innerHeight - r.bottom - 16)}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  // Fokus do panelu po otwarciu (sam kontener — fokus na pierwszym chipie odpalałby dymek).
  useEffect(() => {
    if (open) popRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Klik poza panelem / Escape (fokus wraca na przycisk).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      // Czip w rzędzie zastosowanych sam otwiera panel — nie zamykaj go pod nim.
      if ((t as HTMLElement).closest?.("[data-filters-keep-open]")) return;
      onOpenChangeRef.current(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onOpenChangeRef.current(false);
      btnRef.current?.focus();
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <>
      <Button
        ref={btnRef}
        variant={count ? "secondary" : "outline"}
        size="sm"
        className="relative shrink-0 gap-1.5"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Filtry${count ? ` (aktywne: ${count})` : ""}`}
        onClick={() => onOpenChange(!open)}
        data-testid="filters-open"
        {...tip(count ? `Aktywne filtry: ${count} — kliknij, by zmienić` : "Filtruj wydarzenia: typ, osoby, status, autor…")}
      >
        <Filter className="h-4 w-4" aria-hidden />
        Filtry
        {count > 0 && (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
            {count}
          </span>
        )}
        <ChevronDown className={cn("h-3.5 w-3.5 opacity-60 transition-transform", open && "rotate-180")} aria-hidden />
      </Button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label="Filtry kalendarza"
            tabIndex={-1}
            className="alfa-pop fixed z-[60] flex flex-col overflow-hidden rounded-lg border bg-popover text-sm text-popover-foreground shadow-xl outline-none"
            data-testid="filters-panel"
          >
            <div className="flex items-center justify-between border-b px-4 py-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Filtry
                {count > 0 && <span className="ml-1 font-normal normal-case">· aktywne: {count}</span>}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => {
                  onOpenChange(false);
                  btnRef.current?.focus();
                }}
                aria-label="Zamknij filtry"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-x-6 gap-y-4 overflow-y-auto p-4 sm:grid-cols-[minmax(0,1fr)_17rem]">
              <div className="min-w-0 space-y-4">{left}</div>
              <div className="min-w-0 space-y-4">{right}</div>
            </div>
            <div className="flex items-center justify-between gap-2 border-t px-4 py-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={onClear}
                disabled={count === 0}
                data-testid="filters-clear-all"
              >
                <FilterX className="mr-1 h-4 w-4" aria-hidden /> Wyczyść wszystko
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  btnRef.current?.focus();
                }}
              >
                Gotowe
              </Button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Rząd zastosowanych filtrów
// ---------------------------------------------------------------------------

export interface AppliedFilterChip {
  /** Klucz filtra — trafia do `data-testid="filter-chip-<key>"`. */
  key: string;
  /** „Typ”, „Utworzył”… */
  label: string;
  /** „Serwis, Montaż” */
  value: string;
  onRemove: () => void;
}

export function AppliedFilters({
  chips,
  onOpen,
  onClear,
  mobile,
}: {
  chips: AppliedFilterChip[];
  onOpen: () => void;
  onClear: () => void;
  /** Telefon: jedna linia przewijana poziomo zamiast zawijania. */
  mobile?: boolean;
}) {
  if (!chips.length) return null;
  return (
    <div
      className={cn(
        "flex items-center gap-1.5",
        mobile ? "-mx-3 flex-nowrap overflow-x-auto px-3 [scrollbar-width:none]" : "flex-wrap"
      )}
      role="group"
      aria-label="Zastosowane filtry"
      data-testid="filters-applied"
    >
      {chips.map((c) => (
        <span
          key={c.key}
          className="inline-flex h-7 max-w-[22rem] shrink-0 items-center rounded-full border border-primary/30 bg-primary/5 text-xs text-foreground"
          data-testid={`filter-chip-${c.key}`}
        >
          <button
            type="button"
            onClick={onOpen}
            data-filters-keep-open
            className="inline-flex h-full min-w-0 items-center gap-1 rounded-l-full pl-2.5 pr-1 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            {...tip(`${c.label}: ${c.value}\nKliknij, by zmienić filtry`)}
          >
            <span className="shrink-0 text-muted-foreground">{c.label}:</span>
            <span className="min-w-0 truncate font-medium">{c.value}</span>
          </button>
          <button
            type="button"
            onClick={c.onRemove}
            aria-label={`Usuń filtr: ${c.label}`}
            data-testid={`filter-chip-${c.key}-remove`}
            className="inline-flex h-full w-6 shrink-0 items-center justify-center rounded-r-full text-muted-foreground hover:bg-primary/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </span>
      ))}
      <button
        type="button"
        onClick={onClear}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="filters-applied-clear"
      >
        <FilterX className="h-3.5 w-3.5" aria-hidden /> Wyczyść
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Filtr „Utworzył”
// ---------------------------------------------------------------------------

/** Id „bez autora” (created_by = NULL: konto usunięte, stare dane). */
export const NO_AUTHOR_ID = 0;

export interface CreatedByOption {
  /** Id użytkownika; `NO_AUTHOR_ID` = wydarzenia bez autora. */
  id: number;
  label: string;
  /** Wydarzenia tego autora w bieżącym zakresie (bez innych filtrów klienckich). */
  count: number;
  /** Zalogowany użytkownik — dopisek „(Ty)”. */
  me?: boolean;
}

export function CreatedByFilter({
  options,
  value,
  onChange,
  touch,
}: {
  options: CreatedByOption[];
  value: Set<number>;
  onChange: (next: Set<number>) => void;
  /** Arkusz mobilny — wyższe wiersze pod palec. */
  touch?: boolean;
}) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const list = needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  const toggle = (id: number) => {
    const n = new Set(value);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    onChange(n);
  };
  const selected = options.filter((o) => value.has(o.id));
  return (
    <div className="space-y-1.5" data-testid="filter-created-by">
      <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        <UserPen className="h-3.5 w-3.5" aria-hidden /> Utworzył
        {selected.length > 0 && (
          <span className="font-normal normal-case">· wybrano {selected.length}</span>
        )}
      </p>
      <div className="rounded-md border bg-background" role="group" aria-label="Filtr: kto utworzył wydarzenie">
        {options.length > 8 && (
          <div className="border-b p-2">
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Szukaj autora…"
              aria-label="Szukaj autora"
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        )}
        <ul className={cn("overflow-y-auto p-1", touch ? "max-h-64" : "max-h-44")}>
          {list.length === 0 && (
            <li className="px-2 py-3 text-center text-xs text-muted-foreground">
              {options.length === 0 ? "Brak wydarzeń w tym okresie" : "Nikt nie pasuje"}
            </li>
          )}
          {list.map((o) => {
            const checked = value.has(o.id);
            return (
              <li key={o.id}>
                <label
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-xs hover:bg-accent",
                    touch && "py-2.5"
                  )}
                  data-testid={`filter-created-by-${o.id}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(o.id)}
                    className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
                  />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      o.id === NO_AUTHOR_ID && "italic text-muted-foreground"
                    )}
                  >
                    {o.label}
                    {o.me && <span className="ml-1 text-muted-foreground">(Ty)</span>}
                  </span>
                  <span className="rounded-full bg-muted px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted-foreground">
                    {o.count}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        {value.size > 0 && (
          <div className="flex justify-end border-t px-2 py-1.5 text-xs">
            <button
              type="button"
              className="rounded px-1.5 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => onChange(new Set())}
            >
              Wyczyść
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
