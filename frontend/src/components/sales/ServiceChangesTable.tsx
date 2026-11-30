/**
 * TABELKA „BYŁO → BĘDZIE” (ANALIZA-D2 §6.2, decyzje właściciela 2026-11-26).
 *
 * Serce arkusza wygranej przy ISTNIEJĄCYM obiekcie (rozbudowa, odnowienie,
 * nowy_obiekt ze wskazanym obiektem) i podgląd na zleceniu przed „Wprowadź do
 * kartoteki”. Kolumna „dziś” = kartoteka (tylko do odczytu), kolumna „po
 * zmianie” = STAN DOCELOWY, który podaje handlowiec (łączna liczba kamer,
 * łączne kwoty) — przyrost („+4”) liczy system i pokazujemy go obok.
 *
 * Rozbudowa niczego nie kończy: usługi obecne zostają (bez przełącznika),
 * dodać można nowe. Wiersze bez zmian są zwinięte do jednej linii.
 * Telefon (~390 px): trzy wąskie kolumny (etykieta · dziś · po zmianie),
 * bez poziomego przewijania; pola 44 px, klawiatury numeryczne.
 */
import { useState, type ReactNode } from "react";
import { ArrowRight, Check, ChevronDown, ChevronRight, Lock, Minus, Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { DecimalInput } from "@/components/offers/DecimalInput";
import type { ServiceState } from "@/lib/api";
import { SERVICE_BY_KEY, SERVICE_KEYS, type ServiceKey } from "@/lib/serviceRegistry";
import { endDateFor, previewServiceChanges } from "@/lib/leadReadiness";
import { pillClass } from "@/lib/calendar-labels";
import { cn, formatCurrency, formatDate } from "@/lib/utils";

const FIELD_H = "h-11 sm:h-9";

const money = (n: number | null | undefined) => (n == null ? "—" : formatCurrency(n));
/*
 * Pola „po zmianie” — `DecimalInput` z ofert (kwoty-reguła 2026-11-30): tekst pola, zapis na blur/Enter. Wcześniej
 * `parseFloat` na każdym znaku: przecinka nie dało się wpisać, „1 234,56” → 1, wklejone „1.500” → 1,5 zł.
 * Kwoty z R6 („1.500” = błąd przy polu), kamery — liczba całkowita; błędny wpis nie zmienia stanu docelowego.
 */

type MoneyKey = "monthlyZdw" | "monthlyOfi" | "monthlyGi" | "monthlyRental";
const MONEY_ROWS: { key: MoneyKey; label: string }[] = [
  { key: "monthlyZdw", label: "Abonament ZDW" },
  { key: "monthlyOfi", label: "Abonament OFI" },
  { key: "monthlyGi", label: "Abonament GI" },
  { key: "monthlyRental", label: "Dzierżawa" },
];

export interface ServiceChangesTableProps {
  before: ServiceState;
  /** Stan docelowy (łączny). */
  after: ServiceState;
  /** Od kiedy zmiana (data startu) — nagłówek kolumny i koniec umowy. */
  effectiveDate: string | null;
  /** Edycja stanu docelowego (arkusz wygranej); bez — tylko podgląd (zlecenie). */
  onChange?: (next: ServiceState, changed: (keyof ServiceState)[]) => void;
  /** Długość umowy (mies.) do podpowiedzi „koniec umowy”. */
  contractMonths?: number | null;
  /** Czerwony komunikat „nic się nie zmienia” (400 NO_CHANGES). */
  emptyError?: boolean;
  /**
   * Tekst przy pustej różnicy. Domyślny prosi o wskazanie zmiany (odnowienie: 400
   * NO_CHANGES). Zlecenie na istniejącym obiekcie może legalnie nic nie zmieniać
   * (sprzedaż jednorazowa, G1 ekipy A) — wtedy arkusz podaje spokojny opis.
   */
  emptyText?: string;
  /**
   * Nagłówki kolumn (domyślnie „Dziś” / „Po zmianie”). Ekipa K2: na zleceniu po wcześniejszym wprowadzeniu
   * „było” migawki to stan z wygranej (nie dzisiejsza kartoteka), a korekta liczy się od ostatnio wprowadzonych.
   */
  beforeLabel?: string;
  afterLabel?: string;
  testId?: string;
}

export function ServiceChangesTable({
  before,
  after,
  effectiveDate,
  onChange,
  contractMonths,
  emptyError,
  emptyText,
  beforeLabel = "Dziś",
  afterLabel = "Po zmianie",
  testId = "service-changes",
}: ServiceChangesTableProps) {
  const editable = !!onChange;
  const [showSame, setShowSame] = useState(false);
  const preview = previewServiceChanges(before, after, effectiveDate ?? "");
  const shown = preview.after;

  const set = (patch: Partial<ServiceState>) => onChange?.({ ...after, ...patch }, Object.keys(patch) as (keyof ServiceState)[]);

  // --- wiersze ---
  interface Row {
    id: string;
    label: ReactNode;
    was: ReactNode;
    will: ReactNode;
    delta?: ReactNode;
    changed: boolean;
  }
  const rows: Row[] = [];

  for (const k of SERVICE_KEYS) {
    const def = SERVICE_BY_KEY[k];
    const had = before.services.includes(k);
    const will = shown.services.includes(k);
    if (!had && !will && !editable) continue;
    const Icon = def.icon;
    rows.push({
      id: `svc-${k}`,
      label: (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{def.label}</span>
        </span>
      ),
      was: had ? <Check className="h-4 w-4 text-emerald-600" aria-label="jest" /> : <span className="text-muted-foreground">—</span>,
      will: had ? (
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Lock className="h-3 w-3" aria-hidden /> zostaje
        </span>
      ) : editable ? (
        <button
          type="button"
          aria-pressed={will}
          onClick={() =>
            set({ services: will ? after.services.filter((s) => s !== k) : ([...after.services, k] as ServiceKey[]) })
          }
          className={cn(
            "inline-flex min-h-[44px] items-center gap-1 rounded-md border px-2.5 text-xs sm:min-h-[32px]",
            will ? "border-emerald-500 bg-emerald-50 font-medium text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200" : "hover:bg-muted"
          )}
          data-testid={`${testId}-add-${k}`}
        >
          {will ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {will ? "dodana" : "dodaj"}
        </button>
      ) : will ? (
        <Check className="h-4 w-4 text-emerald-600" aria-label="będzie" />
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
      delta: !had && will ? <span className={pillClass("emerald", { compact: true })}>nowa</span> : null,
      changed: !had && will,
    });
  }

  if (before.services.includes("kamery") || shown.services.includes("kamery")) {
    const was = before.cameraCount;
    const target = after.cameraCount;
    const delta = was != null && target != null ? target - was : null;
    rows.push({
      id: "cameras",
      label: "Liczba kamer (łącznie)",
      was: <span className="tabular-nums">{was ?? "—"}</span>,
      will: editable ? (
        <span className="inline-flex items-center gap-1">
          <button
            type="button"
            className="inline-flex h-11 w-11 items-center justify-center rounded-md border hover:bg-muted sm:h-9 sm:w-9"
            onClick={() => set({ cameraCount: Math.max(was ?? 0, (target ?? was ?? 0) - 1) })}
            aria-label="Mniej kamer"
          >
            <Minus className="h-4 w-4" />
          </button>
          <DecimalInput
            aria-label="Łączna liczba kamer po zmianie"
            className={cn(FIELD_H, "w-16 text-center")}
            value={target ?? null}
            min={0}
            max={10000}
            integer="Podaj liczbę całkowitą (sztuki)"
            empty="null"
            onCommit={(v) => set({ cameraCount: v })}
            data-testid={`${testId}-cameras`}
          />
          <button
            type="button"
            className="inline-flex h-11 w-11 items-center justify-center rounded-md border hover:bg-muted sm:h-9 sm:w-9"
            onClick={() => set({ cameraCount: (target ?? was ?? 0) + 1 })}
            aria-label="Więcej kamer"
          >
            <Plus className="h-4 w-4" />
          </button>
        </span>
      ) : (
        <span className="tabular-nums">{shown.cameraCount ?? "—"}</span>
      ),
      delta:
        delta != null && delta !== 0 ? (
          <span className={pillClass(delta > 0 ? "emerald" : "red", { compact: true })}>
            {delta > 0 ? "+" : ""}
            {delta}
          </span>
        ) : null,
      changed: delta != null && delta !== 0,
    });
  }

  for (const r of MONEY_ROWS) {
    const was = before[r.key];
    const will = after[r.key];
    const visible = was != null || will != null || (editable && (r.key === "monthlyZdw" || r.key === "monthlyRental"));
    if (!visible) continue;
    const delta = (will ?? 0) - (was ?? 0);
    const changed = (was ?? null) !== (will ?? null);
    rows.push({
      id: r.key,
      label: r.label,
      was: <span className="tabular-nums">{money(was)}</span>,
      will: editable ? (
        <DecimalInput
          aria-label={`${r.label} po zmianie (zł/mies.)`}
          className={cn(FIELD_H, "w-28")}
          value={will ?? null}
          placeholder="—"
          min={0}
          max={1_000_000}
          empty="null"
          amount
          onCommit={(v) => set({ [r.key]: v } as Partial<ServiceState>)}
          data-testid={`${testId}-${r.key}`}
        />
      ) : (
        <span className="tabular-nums">{money(will)}</span>
      ),
      delta: changed ? (
        <span className={pillClass(delta >= 0 ? "emerald" : "red", { compact: true })}>
          {was == null ? "nowa" : `${delta > 0 ? "+" : ""}${formatCurrency(delta)}`}
        </span>
      ) : null,
      changed,
    });
  }

  {
    const was = before.expectedEndDate;
    const will = after.expectedEndDate;
    const suggestion = effectiveDate && contractMonths ? endDateFor(effectiveDate, contractMonths) : null;
    rows.push({
      id: "end",
      label: "Koniec umowy",
      was: <span className="tabular-nums">{was ? formatDate(was) : "—"}</span>,
      will: editable ? (
        <span className="flex flex-col gap-0.5">
          <Input
            type="date"
            aria-label="Koniec umowy po zmianie"
            className={cn(FIELD_H, "w-auto")}
            value={will ?? ""}
            onChange={(e) => set({ expectedEndDate: e.target.value || null })}
          />
          {suggestion && suggestion !== will && (
            <button type="button" className="text-left text-[11px] text-primary hover:underline" onClick={() => set({ expectedEndDate: suggestion })}>
              {formatDate(suggestion)} ({contractMonths} mies. od startu)
            </button>
          )}
        </span>
      ) : (
        <span className="tabular-nums">{will ? formatDate(will) : "—"}</span>
      ),
      changed: (was ?? null) !== (will ?? null),
    });
  }

  const changedRows = rows.filter((r) => r.changed || (editable && !r.id.startsWith("svc-")) || (editable && r.id.startsWith("svc-") && !before.services.includes(r.id.slice(4) as ServiceKey)));
  const sameRows = rows.filter((r) => !changedRows.includes(r));
  const visibleRows = showSame ? rows : changedRows;

  return (
    <div className="space-y-2" data-testid={testId}>
      {/* Telefon + edycja: nazwa nad wierszem (stepper kamer i kwoty mają 44 px i nie mieszczą się w 3 kolumnach). */}
      <div
        className={cn(
          "grid items-center gap-x-2 gap-y-1.5 text-sm",
          editable ? "grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.4fr)]" : "grid-cols-[minmax(0,1fr)_auto_minmax(0,1.4fr)]"
        )}
      >
        <span className={cn("text-[11px] font-medium uppercase tracking-wide text-muted-foreground", editable && "hidden sm:block")}>Usługa</span>
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{beforeLabel}</span>
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {afterLabel}
          {effectiveDate ? ` (od ${formatDate(effectiveDate)})` : ""}
        </span>
        {visibleRows.map((r) => (
          <Fragment3 key={r.id} row={r} stacked={editable} />
        ))}
      </div>
      {sameRows.length > 0 && (
        <button
          type="button"
          onClick={() => setShowSame((s) => !s)}
          className="inline-flex min-h-[44px] items-center gap-1 text-xs text-muted-foreground hover:text-foreground sm:min-h-0"
        >
          {showSame ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          {showSame ? "Ukryj bez zmian" : `Bez zmian (${sameRows.length})`}
        </button>
      )}
      {preview.labels.length > 0 ? (
        <ul className="space-y-0.5 rounded-md bg-muted/40 p-2 text-xs" data-testid={`${testId}-labels`}>
          {preview.labels.map((l) => (
            <li key={l} className="flex items-start gap-1.5">
              <ArrowRight className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
              {l}
            </li>
          ))}
        </ul>
      ) : (
        <p
          className={cn("rounded-md p-2 text-xs", emptyError ? "border border-destructive/40 bg-destructive/10 text-destructive" : "bg-muted/40 text-muted-foreground")}
          data-testid={`${testId}-empty`}
        >
          {emptyText ?? "Nic się nie zmienia — wybierz ofertę albo zaznacz w kolumnie „po zmianie”, co się zmienia."}
        </p>
      )}
    </div>
  );
}

function Fragment3({
  row,
  stacked,
}: {
  row: { label: ReactNode; was: ReactNode; will: ReactNode; delta?: ReactNode; changed: boolean };
  stacked?: boolean;
}) {
  return (
    <>
      <span className={cn("min-w-0 truncate", row.changed && "font-medium", stacked && "col-span-2 -mb-1 pt-1.5 sm:col-span-1 sm:mb-0 sm:pt-0")}>{row.label}</span>
      <span className="flex items-center gap-1 text-muted-foreground">
        {row.was}
        <ArrowRight className="h-3 w-3 opacity-50" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        {row.will}
        {row.delta}
      </span>
    </>
  );
}

export default ServiceChangesTable;
