/**
 * Analityka → Obiekty: „które obiekty dokładamy”.
 *
 * Obiekt jest tu jednostką rozliczeniową: abonament minus koszt miesięczny,
 * plus jednorazowy nakład na instalację. Kluczowe pytanie tej zakładki brzmi
 * „co jest DUŻE i jednocześnie CIENKIE” — na to odpowiada tylko wykres
 * rozrzutu, bo żaden ranking nie pokazuje dwóch wymiarów naraz.
 */
import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import {
  cn,
  formatDate,
  isServicePeriodEnded,
  objectServiceLabels,
  objectServiceKeys,
  objectServicesLabel,
  objectServicesOf,
  servicePeriodLabel,
  statusLabels,
  todayIsoLocal,
} from "@/lib/utils";
import { SERVICE_REGISTRY } from "@/lib/serviceRegistry";
import {
  getAnalyticsObjects,
  type AnalyticsObjectRow,
  type AnalyticsObjectsData,
  type AnalyticsScope,
  type AnalyticsService,
  type CostWindow,
  type ObjectService,
} from "@/lib/api";
import {
  ChartCard,
  COLOR_COST,
  COLOR_LOSS,
  COLOR_PROFIT,
  COLOR_REVENUE,
  DASH,
  KpiRow,
  KpiTile,
  MarginGauge,
  RankBar,
  RankBarDiverging,
  SCATTER_MIN_ROWS,
  ScatterQuadrant,
  ServiceTimelineChart,
  ShareBar,
  monthsLabel,
  nf,
  pct,
  plnFull,
  serviceTag,
} from "@/components/analytics";
import {
  aggregate,
  cmpNullLast,
  cmpText,
  costSplitLabel,
  matches,
  spLabel,
  tintOf,
  useAnalyticsResource,
  type AnalyticsViewProps,
} from "./shared";
import {
  NoCostEmpty,
  PersonnelFootnote,
  ResourceNotice,
  SortHeader,
} from "./parts";

const load = (
  scope: AnalyticsScope,
  costWindow: CostWindow,
  service: AnalyticsService
) => getAnalyticsObjects({ scope, costWindow, service });

/**
 * Usługi wiersza analityki w kształcie, jakim posługuje się reszta frontu.
 * Analityka nazywa je zwięźle (`services.cameras`), kartoteka po kolumnach bazy
 * (`hasCameras`) — helpery etykiet mówią językiem kartoteki, więc tłumaczymy tu.
 */
const servicesOfRow = (r: AnalyticsObjectRow) => ({
  cameraCount: r.services?.cameraCount,
  ...Object.fromEntries(SERVICE_REGISTRY.map((d) => [d.flag, r.services?.[d.analyticsField]])),
});

type SortKey =
  | "name"
  | "contractor"
  | "services"
  | "expectedEnd"
  | "status"
  | "salesperson"
  | "revenue"
  | "cost"
  | "profit"
  | "margin"
  | "setup"
  | "payback";

const DEFAULT_DIR: Record<SortKey, "asc" | "desc"> = {
  name: "asc",
  contractor: "asc",
  services: "asc",
  // Najbliższe zakończenie najpierw — kolumna istnieje po to, żeby zobaczyć,
  // co trzeba przedłużyć, a nie co się kończy za trzy lata.
  expectedEnd: "asc",
  status: "asc",
  salesperson: "asc",
  revenue: "desc",
  cost: "desc",
  profit: "asc",
  margin: "asc",
  setup: "desc",
  payback: "asc",
};

/** Filtr rentowności nad tabelą (ostatni chip: horyzont zakończeń). */
type Chip = "all" | "profitable" | "unprofitable" | "nocost" | "endingsoon";

const CHIP_KEYS: Chip[] = [
  "all",
  "profitable",
  "unprofitable",
  "nocost",
  "endingsoon",
];

function chipLabel(chip: Chip, horizonDays: number): string {
  switch (chip) {
    case "all":
      return "Wszystkie";
    case "profitable":
      return "Rentowne";
    case "unprofitable":
      return "Nierentowne";
    case "nocost":
      return "Bez danych kosztowych";
    case "endingsoon":
      return `Kończące się ≤ ${horizonDays} dni`;
  }
}

/** Domyślny horyzont „kończy się wkrótce" — ten sam, co `?endingIn=` na liście. */
const ENDING_SOON_DEFAULT_DAYS = 90;

/** Data przesunięta o N dni w formacie kolumn (`YYYY-MM-DD`). */
function isoPlusDays(today: string, days: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * „Obiekt kończy się w ciągu N dni" — PRZEPISANY 1:1 z backendu
 * (`isEndingSoon` w src/lib/object-services.ts). Dwa niezależne powody:
 *
 *  1. wpisane wprost `expectedEndDate` w horyzoncie,
 *  2. obiekt ma ≥1 NIEZAKOŃCZONY okres usługi i KAŻDY z nich kończy się
 *     w horyzoncie — po tej dacie nie zostaje ani jedna usługa.
 *
 * Warunek „≥1 niezakończony okres" nie jest kosmetyczny: bez niego obiekt,
 * któremu wszystkie okresy już minęły, spełniałby drugi warunek pusto i wpadał
 * do zestawienia. Obiekt, który już się skończył, dopiero się nie kończy.
 *
 * Liczymy to na froncie, a nie bierzemy `data.endingSoon` wprost, bo kafelek,
 * chip i tabela muszą mówić o TYM SAMYM zbiorze — czyli o wierszach po szukajce.
 * Z API bierzemy wyłącznie horyzont, żeby obie strony liczyły to samo „wkrótce".
 */
function isEndingSoonRow(
  row: AnalyticsObjectRow,
  today: string,
  horizonDays: number
): boolean {
  const limitDate = isoPlusDays(today, horizonDays);
  if (row.expectedEndDate && row.expectedEndDate <= limitDate) return true;
  const periods = row.servicePeriods ?? [];
  const notEnded = periods.filter((p) => !isServicePeriodEnded(p, today));
  if (notEnded.length === 0) return false;
  return notEnded.every((p) => !!p.endDate && p.endDate <= limitDate);
}

/**
 * Przypis o okresach z ZGADYWANĄ datą startu. Polska liczba mnoga jest
 * trójdzielna („1 usługa ma", „2 usługi mają", „5 usług ma"), a zdanie z tym
 * przypisem czyta się tuż pod wykresem — złe formy rzucają się w oczy bardziej
 * niż sama liczba.
 */
function estimatedStartsNote(n: number): string {
  const few = n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14);
  if (n === 1) {
    return "usługa z importu ma szacowaną datę startu — nie liczy się jako rozpoczęcie.";
  }
  if (few) {
    return "usługi z importu mają szacowaną datę startu — nie liczą się jako rozpoczęcia.";
  }
  return "usług z importu ma szacowaną datę startu — nie liczą się jako rozpoczęcia.";
}

/** „2026-03" → „03.2026" — miesiąc w bliźniaku tabelarycznym serii czasowej. */
function monthCell(month: string): string {
  return `${month.slice(5, 7)}.${month.slice(0, 4)}`;
}

/**
 * Data jako liczba porównywalna — `cmpNullLast` operuje na liczbach, a daty
 * ISO są porządkowo równoważne swojemu zapisowi bez myślników.
 */
function dateSortValue(iso: string | null | undefined): number | null {
  return iso ? Number(iso.replace(/-/g, "")) : null;
}

/**
 * Druga linia komórki „Usługi": zakresy dat AKTYWNYCH okresów.
 *
 * Same zakresy, bez powtarzania nazw usług — te stoją już w pierwszej linii.
 * Identyczne zakresy sklejamy w jeden napis (kamery i SSWiN od tej samej daty
 * to jedna informacja, nie dwie), a pełne rozbicie z nazwami niesie `title`.
 */
function activePeriodRanges(
  periods: readonly ObjectService[],
  today: string
): string[] {
  const out: string[] = [];
  for (const p of periods) {
    if (isServicePeriodEnded(p, today)) continue;
    const range = p.endDate
      ? `${formatDate(p.startDate)} – ${formatDate(p.endDate)}`
      : `od ${formatDate(p.startDate)}`;
    // Data startu z importu bywa ZGADYWANA (kartoteka nie miała dat) — bez tego
    // dopisku wygląda jak fakt i trafia do wniosków o rotacji usług.
    const text = p.startEstimated ? `${range} (szacowana)` : range;
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

/**
 * Pasma zwrotu z instalacji. Granice są umowne, ale muszą być stałe —
 * inaczej „dobry zwrot” znaczy co innego na każdym ekranie.
 */
function paybackBand(months: number): { color: string; label: string } {
  if (months <= 12) return { color: COLOR_PROFIT, label: "do roku" };
  if (months <= 24) return { color: COLOR_COST, label: "1–2 lata" };
  return { color: COLOR_LOSS, label: "ponad 2 lata" };
}

export function ObiektyView({
  scope,
  costWindow,
  service,
  search,
  reloadKey,
}: AnalyticsViewProps) {
  const navigate = useNavigate();
  const { data, state } = useAnalyticsResource<AnalyticsObjectsData>(
    load,
    scope,
    costWindow,
    service,
    reloadKey
  );
  const [sort, setSort] = useState<SortKey>("revenue");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [chip, setChip] = useState<Chip>("all");
  // Dzisiejsza data w strefie PRZEGLĄDARKI, policzona raz na montaż: wszystkie
  // porównania okresów są kalendarzowe, a `new Date().toISOString()` po polskiej
  // 22:00 pokazywałby już jutro.
  const today = useMemo(() => todayIsoLocal(), []);

  const toggleSort = useCallback((key: string) => {
    const k = key as SortKey;
    setSort((prev) => {
      if (prev === k) {
        setDir((d) => (d === "asc" ? "desc" : "asc"));
        return prev;
      }
      setDir(DEFAULT_DIR[k]);
      return k;
    });
  }, []);

  /** Wiersze po szukajce — podstawa WSZYSTKICH liczb na tej zakładce. */
  const rows = useMemo(
    () =>
      (data?.rows ?? []).filter((r) =>
        matches(
          search,
          r.name,
          r.city,
          r.contractorName,
          r.companyName,
          spLabel(r.salesperson)
        )
      ),
    [data, search]
  );

  const agg = useMemo(
    () =>
      aggregate(
        rows.map((r) => ({
          objects: 1,
          withCost: r.hasCost ? 1 : 0,
          revenue: r.revenue,
          // Koszt i zysk idą wprost z API — dla obiektu bez kosztu backend liczy
          // koszt jako 0, więc zysk równa się przychodowi. Wycinanie takich
          // wierszy z zysku (a zostawianie ich w przychodzie) rozjeżdżało kafelki:
          // „przychód − koszt" przestawało się zgadzać z pokazanym zyskiem.
          // Uczciwość niesie `coverage`, nie okrojona suma.
          cost: r.cost,
          personnelCost: r.personnelCost,
          otherCost: r.otherCost,
          profit: r.profit,
          setupCost: r.setupCost,
        }))
      ),
    [rows]
  );

  const hasCostData = agg.objectsWithCost > 0;
  const coverageProps = {
    known: agg.objectsWithCost,
    total: agg.objects,
    noun: "obiektów",
    href: "/objects?hasCost=0",
  };

  /** Średni zwrot z nakładu — tylko z obiektów, które w ogóle się zwracają. */
  const avgPayback = useMemo(() => {
    const known = rows
      .map((r) => r.payback)
      .filter((p): p is number => p !== null && Number.isFinite(p));
    if (known.length === 0) return null;
    return known.reduce((s, p) => s + p, 0) / known.length;
  }, [rows]);

  /** Punkty rozrzutu — tylko obiekty z policzalną marżą. */
  const scatterRows = useMemo(
    () =>
      rows
        .filter((r) => r.margin !== null)
        .map((r) => ({
          id: String(r.id),
          label: r.name,
          revenue: r.revenue,
          marginPct: r.margin,
          setupCost: r.setupCost > 0 ? r.setupCost : null,
        })),
    [rows]
  );

  /** Dziesięć najsłabszych — rosnąco po zysku, bez wierszy bez kosztu. */
  const worstRows = useMemo(
    () =>
      rows
        .filter((r) => r.hasCost)
        .sort((a, b) => a.profit - b.profit)
        .slice(0, 10),
    [rows]
  );
  const worstAbsMax = useMemo(
    () => worstRows.reduce((m, r) => Math.max(m, Math.abs(r.profit)), 0),
    [worstRows]
  );

  /** Zwrot z instalacji — obiekty, w które faktycznie coś włożyliśmy. */
  const payback = useMemo(() => {
    const withSetup = rows.filter((r) => r.setupCost > 0);
    const entries = withSetup.map((r) => {
      // „Nigdy” to nie to samo co „nie wiemy”: zysk <= 0 przy poniesionym
      // nakładzie znaczy, że ten obiekt się nie zwróci przy obecnych stawkach.
      const never = r.hasCost && r.profit <= 0;
      return { row: r, never, months: r.payback };
    });
    const known = entries
      .map((e) => e.months)
      .filter((m): m is number => m !== null && Number.isFinite(m));
    const axisMax = Math.max(12, ...known);
    const counts = {
      fast: known.filter((m) => m <= 12).length,
      mid: known.filter((m) => m > 12 && m <= 24).length,
      slow: known.filter((m) => m > 24).length,
      never: entries.filter((e) => e.never).length,
    };
    const sorted = [...entries].sort((a, b) => {
      // Kolejność: najszybszy zwrot → najwolniejszy → „nigdy” → brak danych.
      const rank = (e: (typeof entries)[number]) =>
        e.months !== null ? 0 : e.never ? 1 : 2;
      const d = rank(a) - rank(b);
      if (d !== 0) return d;
      return (a.months ?? 0) - (b.months ?? 0);
    });
    return { entries: sorted, axisMax, counts, total: withSetup.length };
  }, [rows]);

  /**
   * Struktura wg USŁUG — liczona z widocznych wierszy, nie z API.
   *
   * Usługi nie są rozłączne: obiekt z kamerami i SSWiN-em wchodzi do OBU kubełków
   * z pełnym przychodem i kosztem, więc udziały nie zsumują się do 100%. To nie
   * błąd, tylko jedyny uczciwy sposób pokazania „ile pieniędzy przechodzi przez
   * kamery” obok „ile przez SSWiN”; mówi o tym podpis wykresu.
   *
   * Obiekty bez ani jednej usługi mają własny kubełek — inaczej ich przychód
   * zniknąłby z wykresu zamiast pokazać lukę w kartotece.
   */
  const byService = useMemo(() => {
    const map = new Map<string, { label: string; revenue: number; cost: number; withCost: number; count: number }>();
    for (const r of rows) {
      const keys = objectServicesOf(servicesOfRow(r));
      const buckets: { key: string; label: string }[] =
        keys.length > 0
          ? keys.map((k) => ({ key: k, label: objectServiceLabels[k] }))
          : [{ key: "none", label: "Brak usług" }];
      for (const b of buckets) {
        const cur = map.get(b.key) ?? { label: b.label, revenue: 0, cost: 0, withCost: 0, count: 0 };
        cur.revenue += r.revenue;
        cur.cost += r.hasCost ? r.cost : 0;
        cur.withCost += r.hasCost ? 1 : 0;
        cur.count += 1;
        map.set(b.key, cur);
      }
    }
    return [...map.entries()]
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => b.revenue - a.revenue);
  }, [rows]);

  /**
   * Zestawienie „kończy się wkrótce" liczone z WIDOCZNYCH wierszy. Z API bierzemy
   * tylko horyzont (`endingSoon.horizonDays`), żeby kafelek, chip i tabela mówiły
   * o jednym zbiorze — a link do listy obiektów o tych samych dniach.
   */
  const endingSoon = useMemo(() => {
    const horizonDays = data?.endingSoon?.horizonDays ?? ENDING_SOON_DEFAULT_DAYS;
    const ids = new Set<number>();
    let revenue = 0;
    for (const r of rows) {
      if (!isEndingSoonRow(r, today, horizonDays)) continue;
      ids.add(r.id);
      revenue += r.revenue;
    }
    return { horizonDays, ids, count: ids.size, revenue };
  }, [rows, data, today]);

  const chipCounts = useMemo(
    () => ({
      all: rows.length,
      profitable: rows.filter((r) => r.hasCost && r.profit > 0).length,
      unprofitable: rows.filter((r) => r.hasCost && r.profit <= 0).length,
      nocost: rows.filter((r) => !r.hasCost).length,
      endingsoon: endingSoon.count,
    }),
    [rows, endingSoon]
  );

  const tableRows = useMemo(() => {
    const filtered = rows.filter((r) => {
      if (chip === "profitable") return r.hasCost && r.profit > 0;
      if (chip === "unprofitable") return r.hasCost && r.profit <= 0;
      if (chip === "nocost") return !r.hasCost;
      if (chip === "endingsoon") return endingSoon.ids.has(r.id);
      return true;
    });
    const out = [...filtered];
    out.sort((a, b) => {
      switch (sort) {
        case "name":
          return cmpText(a.name, b.name, dir);
        case "contractor":
          return cmpText(a.contractorName ?? "￿", b.contractorName ?? "￿", dir);
        case "services":
          return cmpText(
            objectServicesLabel(servicesOfRow(a)),
            objectServicesLabel(servicesOfRow(b)),
            dir
          );
        case "expectedEnd":
          // Puste na końcu w OBU kierunkach: „bezterminowo" to nie jest data
          // najdalsza w przyszłości, tylko brak planu zakończenia.
          return cmpNullLast(
            dateSortValue(a.expectedEndDate),
            dateSortValue(b.expectedEndDate),
            dir
          );
        case "status":
          return cmpText(
            statusLabels[a.status] ?? a.status,
            statusLabels[b.status] ?? b.status,
            dir
          );
        case "salesperson":
          return cmpText(
            spLabel(a.salesperson) ?? "￿",
            spLabel(b.salesperson) ?? "￿",
            dir
          );
        case "revenue":
          return dir === "asc" ? a.revenue - b.revenue : b.revenue - a.revenue;
        case "setup":
          return dir === "asc" ? a.setupCost - b.setupCost : b.setupCost - a.setupCost;
        case "cost":
          return cmpNullLast(a.hasCost ? a.cost : null, b.hasCost ? b.cost : null, dir);
        case "profit":
          return cmpNullLast(
            a.hasCost ? a.profit : null,
            b.hasCost ? b.profit : null,
            dir
          );
        case "margin":
          return cmpNullLast(a.margin, b.margin, dir);
        case "payback":
          return cmpNullLast(a.payback, b.payback, dir);
        default:
          return 0;
      }
    });
    return out;
  }, [rows, chip, sort, dir, endingSoon]);

  if (state !== "ready" || !data) {
    return <ResourceNotice state={state === "ready" ? "error" : state} />;
  }

  const timeline = data.timeline ?? [];
  // Ile okresów przepadło serii czasowej, bo import zgadł im datę startu.
  // Sumujemy po widocznych miesiącach, nie po całej kartotece.
  const estimatedStarts = timeline.reduce(
    (s, p) => s + (p.startedEstimated ?? 0),
    0
  );

  return (
    <div className="space-y-3">
      {/* Siedem kafelków: na `xl` układają się 6 + 1, od `2xl` mieszczą się
          w jednym rzędzie. Zawijanie jest tu lepsze niż ściśnięcie do sześciu —
          „kończące się" to osobne pytanie, a nie wariant przychodu. */}
      <KpiRow className="2xl:grid-cols-7">
        <KpiTile
          label={`Przychód mies.${serviceTag(service)}`}
          value={plnFull(agg.revenue)}
          sub={`${agg.objects} ${agg.objects === 1 ? "obiekt" : "obiektów"}`}
          tip="Suma abonamentów miesięcznych widocznych obiektów"
        />
        <KpiTile
          label={`Koszt mies.${serviceTag(service)}`}
          value={hasCostData ? plnFull(agg.cost) : DASH}
          // Rozbicie w podpisie, bo suma sama w sobie nie mówi, czy obiekt
          // kosztuje ludźmi, czy sprzętem — a to inne dźwignie.
          sub={
            hasCostData
              ? costSplitLabel(agg.personnelCost, agg.otherCost)
              : "koszty nieuzupełnione"
          }
          tip="Koszt osobowy z Kadr + koszt pozostały z kartoteki obiektu. Obiekt bez kosztu wchodzi do sumy jako zero — patrz pokrycie."
          coverage={coverageProps}
        />
        <KpiTile
          label={`Zysk mies.${serviceTag(service)}`}
          value={hasCostData ? plnFull(agg.profit) : DASH}
          tone={!hasCostData ? "neutral" : agg.profit >= 0 ? "good" : "bad"}
          sub={hasCostData ? "przychód − koszt" : "uzupełnij koszty, żeby policzyć"}
          tip="Przychód minus koszt miesięczny obiektów"
          coverage={coverageProps}
        />
        <KpiTile
          label={`Marża${serviceTag(service)}`}
          value={<MarginGauge value={hasCostData ? agg.margin : null} size="lg" />}
          sub={hasCostData ? "zysk / przychód" : "nieznana bez kosztów"}
          tip="Zysk podzielony przez przychód. Bez kosztów marża jest nieznana, a nie stuprocentowa."
          coverage={coverageProps}
        />
        <KpiTile
          label="ARPO"
          value={plnFull(agg.arpo)}
          sub="średni przychód na obiekt"
          tip="Average Revenue Per Object — przychód miesięczny podzielony przez liczbę obiektów"
        />
        <KpiTile
          label="Nakłady jednorazowe"
          value={plnFull(agg.setupCost)}
          sub={
            avgPayback !== null
              ? `średni zwrot ${monthsLabel(avgPayback)}`
              : "zwrot nieznany bez kosztów"
          }
          tip="Suma kosztów instalacji. Zwrot liczy się z miesięcznego zysku obiektu."
        />
        <KpiTile
          data-testid="analytics-objects-ending-soon"
          label={`Kończące się ≤ ${endingSoon.horizonDays} dni`}
          value={nf(endingSoon.count)}
          // Zero to WYNIK, a nie awaria — ale tylko wtedy, gdy ktoś te daty
          // w ogóle wpisał. W kartotece bez dat zakończenia zero znaczy „nie
          // wiemy" i podpis musi to powiedzieć, zamiast udawać spokój.
          tone={endingSoon.count > 0 ? "warn" : "neutral"}
          sub={
            endingSoon.count > 0
              ? `${plnFull(endingSoon.revenue)}/mies. zagrożone`
              : "brak dat zakończenia"
          }
          tip={`Obiekty, które w ciągu ${endingSoon.horizonDays} dni zostaną bez ani jednej usługi: wpisane przewidywane zakończenie obiektu w horyzoncie ALBO wszystkie niezakończone okresy usług kończące się w horyzoncie. Kliknij, żeby zobaczyć je na liście obiektów.`}
          onClick={() => navigate(`/objects?endingIn=${endingSoon.horizonDays}`)}
        />
      </KpiRow>

      <PersonnelFootnote personnel={data.personnel} service={service} />

      <div className="grid gap-3 xl:grid-cols-2">
        <ChartCard
          title="Przychód vs marża"
          description="Oś pozioma: przychód miesięczny. Oś pionowa: marża. Wielkość bąbla: nakład na instalację."
          tableData={{
            headers: ["Obiekt", "Przychód", "Marża", "Nakład"],
            rows: scatterRows.map((r) => [
              r.label,
              plnFull(r.revenue),
              pct(r.marginPct),
              plnFull(r.setupCost),
            ]),
          }}
          isEmpty={scatterRows.length < SCATTER_MIN_ROWS}
          empty={
            hasCostData ? (
              <p className="py-8 text-center text-sm text-slate-500">
                Marżę zna {scatterRows.length} z {agg.objects} obiektów — na wykres
                rozrzutu potrzeba co najmniej {SCATTER_MIN_ROWS}. Do tego czasu
                korzystaj z tabeli poniżej.
              </p>
            ) : (
              <NoCostEmpty what="marży obiektów" />
            )
          }
        >
          <ScatterQuadrant
            rows={scatterRows}
            ariaLabel="Rozrzut obiektów: przychód miesięczny na osi poziomej, marża na osi pionowej, wielkość bąbla to nakład na instalację"
            onPointClick={(p) => navigate(`/objects/${p.id}`)}
          />
        </ChartCard>

        <ChartCard
          title="Zysk mies. — 10 najsłabszych obiektów"
          description="Rosnąco: na górze te, które kosztują więcej, niż przynoszą."
          tableData={{
            headers: ["Obiekt", "Przychód", "Koszt", "Zysk", "Marża"],
            rows: worstRows.map((r) => [
              r.name,
              plnFull(r.revenue),
              plnFull(r.cost),
              plnFull(r.profit),
              pct(r.margin),
            ]),
          }}
          isEmpty={!hasCostData || worstRows.length === 0}
          empty={
            hasCostData ? (
              <p className="py-8 text-center text-sm text-slate-500">
                Brak obiektów z policzonym zyskiem w tym zakresie.
              </p>
            ) : (
              <NoCostEmpty what="zysku obiektów" />
            )
          }
        >
          <div className="space-y-1">
            {worstRows.map((r) => (
              <RankBarDiverging
                key={r.id}
                label={r.name}
                subLabel={r.contractorName ?? undefined}
                value={r.profit}
                absMax={worstAbsMax}
                valueLabel={plnFull(r.profit)}
                detail={pct(r.margin)}
                onClick={() => navigate(`/objects/${r.id}`)}
              />
            ))}
          </div>
        </ChartCard>
      </div>

      <ChartCard
        title="Zwrot z instalacji"
        description="Po ilu miesiącach miesięczny zysk pokryje jednorazowy nakład."
        tableData={{
          headers: ["Obiekt", "Nakład", "Zysk mies.", "Zwrot"],
          rows: payback.entries.map((e) => [
            e.row.name,
            plnFull(e.row.setupCost),
            e.row.hasCost ? plnFull(e.row.profit) : DASH,
            e.never ? "nigdy" : monthsLabel(e.months),
          ]),
        }}
        isEmpty={payback.total === 0}
        empty={
          <p className="py-8 text-center text-sm text-slate-500">
            Żaden obiekt w tym zakresie nie ma zapisanego kosztu instalacji.
          </p>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-4 text-sm">
            <Counter color={COLOR_PROFIT} label="do roku" value={payback.counts.fast} />
            <Counter color={COLOR_COST} label="1–2 lata" value={payback.counts.mid} />
            <Counter color={COLOR_LOSS} label="ponad 2 lata" value={payback.counts.slow} />
            <Counter color={COLOR_LOSS} label="nigdy" value={payback.counts.never} dim />
          </div>
          <div className="space-y-1">
            {payback.entries.map((e) => {
              const band =
                e.months !== null
                  ? paybackBand(e.months)
                  : { color: COLOR_LOSS, label: "nie zwraca się" };
              return (
                <RankBar
                  key={e.row.id}
                  label={e.row.name}
                  subLabel={e.row.contractorName ?? undefined}
                  // „Nigdy” dostaje pełną długość osi: to najgorszy możliwy
                  // wynik, a nie brak danych. Brak danych zostaje `null` i
                  // rysuje się szrafurą.
                  value={e.months ?? (e.never ? payback.axisMax : null)}
                  max={payback.axisMax}
                  valueLabel={e.never ? "nigdy" : monthsLabel(e.months)}
                  detail={
                    e.never ? band.label : `nakład ${plnFull(e.row.setupCost)}`
                  }
                  color={band.color}
                  onClick={() => navigate(`/objects/${e.row.id}`)}
                />
              );
            })}
          </div>
        </div>
      </ChartCard>

      <ChartCard
        title="Struktura wg usług"
        description="Ten sam podział dwa razy: górny pasek to przychód, dolny koszt. Segment szerszy na dole niż na górze zjada marżę. UWAGA: usługi nie są rozłączne — obiekt z kamerami i SSWiN-em liczy się w obu segmentach, więc udziały nie sumują się do 100%."
        tableData={{
          headers: ["Usługa", "Obiekty", "Przychód", "Koszt", "Marża"],
          rows: byService.map((t) => [
            t.label,
            t.count,
            plnFull(t.revenue),
            t.withCost > 0 ? plnFull(t.cost) : DASH,
            t.withCost > 0 && t.revenue > 0
              ? pct(((t.revenue - t.cost) / t.revenue) * 100)
              : DASH,
          ]),
        }}
        empty={
          <p className="py-8 text-center text-sm text-slate-500">
            Brak obiektów w tym zakresie.
          </p>
        }
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              Przychód
            </p>
            <ShareBar
              segments={byService.map((t, i) => ({
                key: t.key,
                label: t.label,
                value: t.revenue,
                color: tintOf(COLOR_REVENUE, i, byService.length),
              }))}
              formatValue={plnFull}
              ariaLabel="Udział usług w miesięcznym przychodzie"
            />
          </div>
          <div className="space-y-2">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              Koszt
            </p>
            <ShareBar
              segments={byService.map((t, i) => ({
                key: t.key,
                label: t.label,
                value: t.cost,
                color: tintOf(COLOR_COST, i, byService.length),
              }))}
              formatValue={plnFull}
              ariaLabel="Udział usług w miesięcznym koszcie"
              emptyLabel="koszty nieuzupełnione"
            />
          </div>
        </div>
      </ChartCard>

      {/* Karta nie renderuje się wcale, gdy backend nie odsyła serii (starsze
          wdrożenie): pusty wykres z dwunastoma zerami wyglądałby jak zapaść
          firmy, a nie jak brak danych. */}
      {timeline.length > 0 && (
        <ChartCard
          title="Usługi w czasie (12 mies.)"
          description="Aktywne obiekty i rozpoczęte/zakończone usługi wg okresów; kwoty bieżące (abonamenty nie mają historii cen)."
          tableData={{
            headers: [
              "Miesiąc",
              "Aktywne obiekty",
              ...objectServiceKeys.map((k) => objectServiceLabels[k]),
              "Rozpoczęte",
              "Zakończone",
              "Przychód",
            ],
            rows: timeline.map((p) => [
              monthCell(p.month),
              nf(p.activeObjects),
              ...objectServiceKeys.map((k) => nf(p.activeUnits[k] ?? 0)),
              nf(p.started),
              nf(p.ended),
              plnFull(p.revenue),
            ]),
          }}
        >
          <div className="space-y-2">
            <ServiceTimelineChart
              points={timeline}
              ariaLabel="Seria czasowa usług: górny panel to rozpoczęte (w górę) i zakończone (w dół) okresy usług w kolejnych miesiącach, dolny panel to liczba aktywnych obiektów"
            />
            <p className="text-xs text-muted-foreground">
              Przychód w tabeli to dzisiejsze stawki obiektów aktywnych w danym
              miesiącu — kartoteka trzyma jeden komplet kwot, bez historii cen.
              To odpowiedź na „ile dzisiejszymi stawkami warte były wtedy
              dozorowane obiekty”, a nie „ile wtedy zafakturowano”.
            </p>
            {estimatedStarts > 0 && (
              <p className="text-xs text-amber-600">
                {estimatedStarts} {estimatedStartsNote(estimatedStarts)}
              </p>
            )}
          </div>
        </ChartCard>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {CHIP_KEYS.map((c) => (
          <button
            key={c}
            type="button"
            data-testid={`analytics-objects-chip-${c}`}
            onClick={() => setChip(c)}
            className={cn(
              "rounded-full border px-3 py-1 text-sm transition-colors",
              chip === c
                ? "border-slate-800 bg-slate-800 text-white"
                : "border-slate-200 text-slate-600 hover:bg-slate-50"
            )}
          >
            {chipLabel(c, endingSoon.horizonDays)}
            <span
              className={cn(
                "ml-1.5 tabular-nums",
                chip === c ? "text-slate-300" : "text-slate-400"
              )}
            >
              {chipCounts[c]}
            </span>
          </button>
        ))}
      </div>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full min-w-[1440px] text-sm">
            <thead className="border-b bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <SortHeader label="Obiekt" sortKey="name" active={sort === "name"} dir={dir} onToggle={toggleSort} />
                <SortHeader label="Kontrahent" sortKey="contractor" active={sort === "contractor"} dir={dir} onToggle={toggleSort} />
                <SortHeader
                  label="Usługi"
                  sortKey="services"
                  active={sort === "services"}
                  dir={dir}
                  onToggle={toggleSort}
                  tip="Usługi (kamery, SSWiN, wideorecepcja, wideoweryfikacja, kontrola dostępu, OFI, grupa interwencyjna) są niezależne — obiekt może mieć kilka naraz. Druga linia: okresy AKTYWNYCH usług"
                />
                <SortHeader
                  label="Przew. zakończenie"
                  sortKey="expectedEnd"
                  active={sort === "expectedEnd"}
                  dir={dir}
                  onToggle={toggleSort}
                  tip="Planowy koniec obsługi CAŁEGO obiektu z kartoteki. „—” = bezterminowo (nie: „nie wiadomo kiedy”); data w przeszłości jest wyróżniona"
                />
                <SortHeader label="Status" sortKey="status" active={sort === "status"} dir={dir} onToggle={toggleSort} />
                <SortHeader
                  label="Handlowiec"
                  sortKey="salesperson"
                  active={sort === "salesperson"}
                  dir={dir}
                  onToggle={toggleSort}
                  tip="Kursywą — opiekun odziedziczony po kontrahencie"
                />
                <SortHeader label="Przychód" sortKey="revenue" align="right" active={sort === "revenue"} dir={dir} onToggle={toggleSort} />
                <SortHeader
                  label="Koszt"
                  sortKey="cost"
                  align="right"
                  active={sort === "cost"}
                  dir={dir}
                  onToggle={toggleSort}
                  tip="Koszt osobowy (z Kadr) + pozostały (kartoteka obiektu); „—” = koszt nieuzupełniony, a nie zero"
                />
                <SortHeader label="Zysk" sortKey="profit" align="right" active={sort === "profit"} dir={dir} onToggle={toggleSort} />
                <SortHeader label="Marża" sortKey="margin" active={sort === "margin"} dir={dir} onToggle={toggleSort} />
                <SortHeader label="Nakład" sortKey="setup" align="right" active={sort === "setup"} dir={dir} onToggle={toggleSort} />
                <SortHeader label="Zwrot" sortKey="payback" align="right" active={sort === "payback"} dir={dir} onToggle={toggleSort} />
              </tr>
            </thead>
            <tbody>
              {tableRows.map((r) => (
                <ObjectRow
                  key={r.id}
                  row={r}
                  today={today}
                  onClick={() => navigate(`/objects/${r.id}`)}
                />
              ))}
              {tableRows.length === 0 && (
                <tr>
                  <td colSpan={12} className="py-10 text-center text-sm text-muted-foreground">
                    Brak obiektów spełniających kryteria.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

function Counter({
  color,
  label,
  value,
  dim,
}: {
  color: string;
  label: string;
  value: number;
  dim?: boolean;
}) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span
        className={cn("inline-block h-2.5 w-2.5 rounded-[3px]", dim && "opacity-50")}
        style={{ backgroundColor: color }}
      />
      <span className="font-semibold tabular-nums text-slate-900">{value}</span>
      <span className="text-muted-foreground">{label}</span>
    </span>
  );
}

function ObjectRow({
  row,
  today,
  onClick,
}: {
  row: AnalyticsObjectRow;
  today: string;
  onClick: () => void;
}) {
  const never = row.hasCost && row.setupCost > 0 && row.profit <= 0;
  const sp = spLabel(row.salesperson);
  const periods = row.servicePeriods ?? [];
  const ranges = activePeriodRanges(periods, today);
  // Przeterminowane, czyli plan zakończenia minął, a obiekt wciąż jest w
  // kartotece — albo umowa została przedłużona i nikt tego nie zapisał, albo
  // obiekt powinien być już zamknięty. Jedno i drugie warto zobaczyć.
  const overdue = !!row.expectedEndDate && row.expectedEndDate < today;

  return (
    <tr
      onClick={onClick}
      className="cursor-pointer border-b transition-colors last:border-0 hover:bg-muted/40"
    >
      <td className="px-2 py-2">
        <div className="font-medium text-slate-800">{row.name}</div>
        {row.city && <div className="text-xs text-muted-foreground">{row.city}</div>}
      </td>
      <td className="px-2 py-2 text-muted-foreground">{row.contractorName ?? DASH}</td>
      {/* Druga linia to OKRESY aktywnych usług. Pierwsza mówi CO świadczymy,
          druga OD KIEDY — bez tego „Kamery 8" wygląda tak samo w obiekcie
          obsługiwanym od dekady i w takim, który ruszył w zeszłym tygodniu. */}
      <td className="px-2 py-2" data-testid="analytics-object-services">
        {objectServicesLabel(servicesOfRow(row), DASH)}
        {ranges.length > 0 && (
          <span
            className="block text-xs text-muted-foreground"
            title={periods
              .filter((p) => !isServicePeriodEnded(p, today))
              .map((p) => servicePeriodLabel(p))
              .join("\n")}
          >
            {/* Każdy zakres jako osobny `whitespace-nowrap`: kolumna może się
                zawinąć MIĘDZY zakresami, ale nigdy w środku daty — „01.01.2024 –
                31.12.2026" złamane na trzy linie przestaje być datą. */}
            {ranges.slice(0, 3).map((r, i) => (
              <span key={r} className="whitespace-nowrap">
                {i > 0 && " · "}
                {r}
              </span>
            ))}
            {ranges.length > 3 && (
              <span className="whitespace-nowrap"> · +{ranges.length - 3}</span>
            )}
          </span>
        )}
      </td>
      <td
        className={cn(
          "whitespace-nowrap px-2 py-2 tabular-nums",
          overdue ? "text-amber-600" : "text-muted-foreground"
        )}
        data-testid="analytics-object-expected-end"
        title={
          overdue
            ? "Przewidywane zakończenie już minęło — obiekt nadal jest w kartotece"
            : undefined
        }
      >
        {row.expectedEndDate ? formatDate(row.expectedEndDate) : DASH}
      </td>
      <td className="px-2 py-2 text-muted-foreground">
        {statusLabels[row.status] ?? row.status}
      </td>
      <td className="px-2 py-2 text-muted-foreground">
        {sp ? (
          // Opiekun odziedziczony po kontrahencie nie jest przypisany do
          // obiektu — kursywa mówi, że to domysł, a nie decyzja.
          <span className={cn(row.salesperson?.inherited && "italic")}>{sp}</span>
        ) : (
          DASH
        )}
      </td>
      <td className="px-2 py-2 text-right tabular-nums">{plnFull(row.revenue)}</td>
      {/* Rozbicie idzie DRUGĄ LINIĄ w tej samej komórce, a nie osobną kolumną:
          tabela ma już jedenaście kolumn i 1200 px minimalnej szerokości, więc
          dwie kolejne kosztowałyby czytelność bardziej, niż dają. Gdy koszt
          osobowy wynosi zero (brak mapowania w Kadrach), linia w ogóle się nie
          pojawia — nie ma czego rozbijać. */}
      <td
        className="px-2 py-2 text-right tabular-nums"
        title={
          row.hasCost
            ? `Koszt osobowy (z Kadr): ${plnFull(row.personnelCost)} · koszt pozostały (kartoteka obiektu): ${plnFull(row.otherCost)}`
            : "Koszt nieuzupełniony — ani z Kadr, ani ręcznie"
        }
      >
        {row.hasCost ? (
          <>
            {plnFull(row.cost)}
            {row.personnelCost > 0 && (
              <span className="block text-xs font-normal text-muted-foreground">
                os. {plnFull(row.personnelCost)} · poz. {plnFull(row.otherCost)}
              </span>
            )}
          </>
        ) : (
          <span className="text-slate-400">{DASH}</span>
        )}
      </td>
      <td
        className={cn(
          "px-2 py-2 text-right font-medium tabular-nums",
          row.hasCost && row.profit < 0 && "text-red-600"
        )}
      >
        {row.hasCost ? plnFull(row.profit) : <span className="text-slate-400">{DASH}</span>}
      </td>
      <td className="px-2 py-2">
        <MarginGauge value={row.margin} size="sm" />
      </td>
      <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
        {row.setupCost > 0 ? plnFull(row.setupCost) : DASH}
      </td>
      <td className="px-2 py-2 text-right tabular-nums">
        {never ? <span style={{ color: COLOR_LOSS }}>nigdy</span> : monthsLabel(row.payback)}
      </td>
    </tr>
  );
}
