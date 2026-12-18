/**
 * Etykiety, tony i formatery modułu Ofert — w konwencji `warehouseShared.ts`.
 */
import type { PillTone } from "@/lib/calendar-labels";
import { SERVICE_REGISTRY } from "@/lib/serviceRegistry";
import { fieldToNum, isNumFieldValid } from "@/components/kadry/shared";
import { ambiguousAmountError } from "@/lib/ambiguousAmount";
import type {
  OfferDetail,
  OfferItemBilling,
  OfferItemKind,
  OfferKind,
  OfferPackageMode,
  OfferQtyRounding,
  OfferSectionCategory,
  OfferStatus,
} from "@/lib/api";

export const OFFER_STATUS_META: Record<OfferStatus, { label: string; tone: PillTone }> = {
  draft: { label: "Szkic", tone: "muted" },
  sent: { label: "Wysłana", tone: "sky" },
  accepted: { label: "Zaakceptowana", tone: "emerald" },
  rejected: { label: "Odrzucona", tone: "rose" },
  expired: { label: "Wygasła", tone: "amber" },
  // O1: wysłana wersja, którą zastąpiła nowsza — bez akcji akceptacji.
  superseded: { label: "Zastąpiona", tone: "neutral" },
};

/** Numer wersji z numeru oferty: „OF/2026/11/008-w3” → 3, bez sufiksu → 1. */
export const versionOfNumber = (number: string): number => {
  const m = /-w(\d+)$/.exec(number);
  return m ? Number(m[1]) : 1;
};

/**
 * Etykieta statusu z dopiskiem dla zastąpionej wersji (O1): „Zastąpiona wersją 3”.
 * Sam „Zastąpiona” nie mówi, gdzie szukać aktualnego dokumentu.
 */
export function offerStatusLabel(o: {
  status: OfferStatus;
  supersededBy?: { id: number; number: string } | null;
}): string {
  if (o.status === "superseded" && o.supersededBy)
    return `Zastąpiona wersją ${versionOfNumber(o.supersededBy.number)}`;
  return OFFER_STATUS_META[o.status].label;
}

export const OFFER_KIND_LABEL: Record<OfferKind, string> = {
  rozbudowa: "Rozbudowa",
  montaz: "Montaż i uruchomienie",
  serwis: "Serwis",
};

/**
 * Kategorie sekcji oferty. Te, które sprzedają usługę obiektu, biorą etykietę
 * i ton z rejestru usług (`@/lib/serviceRegistry`, `offerCategory`) — ta sama
 * usługa ma ten sam kolor w ofercie, szansie i kartotece. Wyjątek: `cctv`
 * zostaje „CCTV” (oferta mówi językiem systemów, nie usług).
 */
const SERVICE_CATEGORY_META = Object.fromEntries(
  SERVICE_REGISTRY.map((d) => [d.offerCategory, { label: d.label, tone: d.tone }])
) as Record<string, { label: string; tone: PillTone }>;

export const OFFER_CATEGORY_META: Record<
  OfferSectionCategory,
  { label: string; tone: PillTone }
> = {
  cctv: { label: "CCTV", tone: SERVICE_CATEGORY_META.cctv.tone },
  sswin: SERVICE_CATEGORY_META.sswin,
  kd: SERVICE_CATEGORY_META.kd,
  wideoweryfikacja: SERVICE_CATEGORY_META.wideoweryfikacja,
  wideorecepcja: SERVICE_CATEGORY_META.wideorecepcja,
  ofi: SERVICE_CATEGORY_META.ofi,
  gi: SERVICE_CATEGORY_META.gi,
  abonament: { label: "Abonament", tone: "orange" },
  inne: { label: "Inne", tone: "muted" },
};

/** Klasy Tailwind per ton — pełne literały, żeby JIT je znalazł. */
const TONE_UI: Partial<Record<PillTone, { bar: string; soft: string }>> = {
  sky: { bar: "bg-sky-500", soft: "bg-sky-500/15 text-sky-700 dark:text-sky-300" },
  amber: { bar: "bg-amber-500", soft: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  violet: { bar: "bg-violet-500", soft: "bg-violet-500/15 text-violet-700 dark:text-violet-300" },
  indigo: { bar: "bg-indigo-500", soft: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300" },
  teal: { bar: "bg-teal-500", soft: "bg-teal-500/15 text-teal-700 dark:text-teal-300" },
  emerald: { bar: "bg-emerald-500", soft: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  rose: { bar: "bg-rose-500", soft: "bg-rose-500/15 text-rose-700 dark:text-rose-300" },
  orange: { bar: "bg-orange-500", soft: "bg-orange-500/15 text-orange-700 dark:text-orange-300" },
  muted: { bar: "bg-slate-500", soft: "bg-slate-500/15 text-slate-700 dark:text-slate-300" },
};

/**
 * Kolory kategorii jako klasy Tailwind — pasek i kafel ikony w nagłówku dialogu,
 * dokładnie tak, jak `EVENT_TYPE_UI` robi to dla typów wydarzeń w kalendarzu.
 * Abonament ma własny ton („orange”) — „emerald” należy teraz do OFI.
 */
export const OFFER_CATEGORY_UI: Record<OfferSectionCategory, { bar: string; soft: string }> =
  Object.fromEntries(
    (Object.keys(OFFER_CATEGORY_META) as OfferSectionCategory[]).map((c) => [
      c,
      TONE_UI[OFFER_CATEGORY_META[c].tone] ?? TONE_UI.muted!,
    ])
  ) as Record<OfferSectionCategory, { bar: string; soft: string }>;

export const OFFER_ITEM_KIND_LABEL: Record<OfferItemKind, string> = {
  material: "Sprzęt",
  labour: "Robocizna",
  subscription: "Abonament",
  other: "Inne",
};

export const OFFER_BILLING_LABEL: Record<OfferItemBilling, string> = {
  one_time: "jednorazowo",
  monthly: "miesięcznie",
};

/**
 * Rozliczenie WYNIKA z rodzaju (lustro `src/lib/offer-item-billing.ts`):
 * Sprzęt i Robocizna — jednorazowo, Abonament — miesięcznie, Inne — wybór.
 * `null` = wolny wybór. Backend odrzuca sprzeczną parę przy zapisie.
 */
const FORCED_BILLING: Record<OfferItemKind, OfferItemBilling | null> = {
  material: "one_time",
  labour: "one_time",
  subscription: "monthly",
  other: null,
};

export function forcedBilling(kind: OfferItemKind): OfferItemBilling | null {
  return FORCED_BILLING[kind] ?? null;
}

/** Pozycja sprzed reguły z rozliczeniem sprzecznym z rodzajem (np. „Robocizna, miesięcznie”). */
export function billingMismatch(kind: OfferItemKind, billing: OfferItemBilling): boolean {
  const f = forcedBilling(kind);
  return f !== null && f !== billing;
}

/**
 * Etykiety znaczników zakresu na liście ofert — krótkie, bo to druga linia
 * w wąskiej kolumnie. „Kontrola dostępu" skraca się do „KD", żeby wiersz nie
 * puchł, gdy oferta obejmuje cztery systemy naraz.
 */
export const OFFER_SCOPE_LABEL: Record<string, string> = {
  cctv: "CCTV",
  sswin: "SSWiN",
  kd: "KD",
  wideoweryfikacja: "wideoweryfikacja",
  wideorecepcja: "wideorecepcja",
  ofi: "OFI",
  gi: "GI",
  abonament: "abonament",
  inne: "inne",
  dzierzawa: "dzierżawa",
};

/** Nazwa znacznika zakresu; nieznany klucz pokazujemy dosłownie, nie gubimy go. */
export const scopeLabel = (tag: string): string => OFFER_SCOPE_LABEL[tag] ?? tag;

/**
 * Kategorie pokazywane jako przyciski „+ …" nad edytorem. `abonament` i `inne`
 * są wśród nich celowo: pierwsza to osobny strumień pieniędzy, druga to furtka
 * na pozycje spoza katalogu.
 */
export const OFFER_QUICK_CATEGORIES: OfferSectionCategory[] = [
  "cctv",
  "sswin",
  "kd",
  "wideoweryfikacja",
  "wideorecepcja",
  "ofi",
  "gi",
  "abonament",
];

/**
 * Adres oferty w URL-u: „OF/2026/08/014" → „of202608014".
 *
 * Numer, nie id — to jego klient widzi na wydruku i po nim szuka. Backend
 * odwzorowuje tę samą regułę w SQL (`GET /offers/number/:slug`).
 */
export const offerSlug = (number: string): string =>
  number.toLowerCase().replace(/[^a-z0-9]/g, "");

const plnFormat = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN" });

export const fmtPln = (v: number | null | undefined): string =>
  plnFormat.format(Number(v || 0));

/** Kwota, której może nie być — kreska zamiast udawanego zera. */
export const fmtPlnOrDash = (v: number | null | undefined): string =>
  v === null || v === undefined ? "—" : plnFormat.format(v);

export const fmtPct = (v: number | null | undefined): string =>
  v === null || v === undefined
    ? "—"
    : `${v.toLocaleString("pl-PL", { maximumFractionDigits: 1 })}%`;

const qtyFormat = new Intl.NumberFormat("pl-PL", { maximumFractionDigits: 3 });
export const fmtQty = (v: number | null | undefined): string =>
  qtyFormat.format(Number(v || 0));

/**
 * Sekcje, w których pozycja usługowa/ręczna jest domyślnie MIESIĘCZNA (QA W1):
 * abonament monitoringu i dwie osobne linie abonamentu — OFI i grupa
 * interwencyjna. Towar z magazynu zawsze zostaje jednorazowy.
 */
const MONTHLY_CATEGORIES = new Set<OfferSectionCategory>(["abonament", "ofi", "gi"]);

/** Domyślny cykl nowej pozycji usługowej/ręcznej: sekcja abonamentowa albo „abonament” w nazwie. */
export function defaultMonthly(category: OfferSectionCategory, name: string): boolean {
  return MONTHLY_CATEGORIES.has(category) || /abonament/i.test(name);
}

// --- pola liczbowe (bughunt O7) ---

export interface DecimalRules {
  min?: number;
  max?: number;
  /** true = tylko liczby całkowite; napis = własny komunikat (np. o jednostce „szt”). */
  integer?: boolean | string;
  /** Puste pole: `null` (dozwolone „brak”), liczba (np. 0 dla rabatu) albo błąd (domyślnie). */
  empty?: "error" | "null" | number;
  /**
   * Pole KWOTOWE (cena, koszt, abonament) — R6: „1.500” to błąd pola („wpisz 1500 albo 1,50”), nie cicha 1,5.
   * Ilości, mnożniki i procenty bez tej flagi (tam „1.500” bywa poprawne).
   */
  amount?: boolean;
}

const fmtRule = (n: number) => n.toLocaleString("pl-PL", { maximumFractionDigits: 4 });

/** Tekst pola → liczba / null albo komunikat błędu. Czysta funkcja — do testów i do filtrów. */
export function parseDecimalField(
  raw: string,
  rules: DecimalRules = {}
): { ok: true; value: number | null } | { ok: false; error: string } {
  const t = raw.trim();
  if (t === "") {
    const e = rules.empty ?? "error";
    if (e === "error") return { ok: false, error: "Wpisz liczbę" };
    return { ok: true, value: e === "null" ? null : e };
  }
  if (!isNumFieldValid(t)) {
    return { ok: false, error: "Nieprawidłowa liczba — wpisz np. 1,5 albo 1 234,56" };
  }
  const n = fieldToNum(t) as number;
  if (rules.integer && !Number.isInteger(n)) {
    return {
      ok: false,
      error: typeof rules.integer === "string" ? rules.integer : "Tylko liczba całkowita",
    };
  }
  if (rules.min !== undefined && n < rules.min) {
    return {
      ok: false,
      error: rules.min === 0 ? "Liczba nie może być ujemna" : `Najmniej ${fmtRule(rules.min)}`,
    };
  }
  if (rules.max !== undefined && n > rules.max) {
    return { ok: false, error: `Najwięcej ${fmtRule(rules.max)}` };
  }
  const ambiguous = rules.amount ? ambiguousAmountError(t) : null;
  if (ambiguous) return { ok: false, error: ambiguous };
  return { ok: true, value: n };
}


/**
 * NOWA OFERTA Z LISTY bez zakładania szkicu (O11, bugfixy po 1.26.2): dokument
 * z `id = 0`, który powstaje w bazie (i dostaje numer) dopiero przy pierwszej
 * treści — sekcji, pakiecie albo opisie. Porzucenie takiej oferty nie zostawia
 * szkicu ani luki w numeracji. Ten sam mechanizm co „nowa oferta” z karty szansy
 * (`HandlowyOferta.tsx`, `ensureOfferId` w `OfferEditor`).
 */
export function blankOfferDetail(date: string, kind: OfferKind = "montaz"): OfferDetail {
  const now = new Date().toISOString();
  return {
    offer: {
      id: 0,
      number: "",
      parentId: null,
      version: 1,
      date,
      validUntil: null,
      sentAt: null,
      kind,
      status: "draft",
      contractorId: null,
      clientName: "",
      clientNip: "",
      objectId: null,
      site: "",
      address: "",
      salespersonId: null,
      companyId: null,
      discountPct: 0,
      contractMonths: null,
      leaseMode: "none",
      leaseMonths: null,
      leaseAnnualRate: null,
      leaseIncludeLabour: false,
      orderId: null,
      leadId: null,
      leadTitle: null,
      leadStage: null,
      acceptBlocker: null,
      warehouseDocId: null,
      notes: null,
      clientNotes: null,
      shareToken: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    sections: [],
    items: [],
    totals: {
      oneTimePrice: 0,
      monthlyPrice: 0,
      leaseBase: 0,
      leaseMonthly: 0,
      equipmentValue: 0,
      oneTimePayable: 0,
      leaseMonthlyNet: 0,
      monthlyPriceNet: 0,
      monthlyTotal: 0,
      optionsOneTime: 0,
      optionsMonthly: 0,
      marginHorizonMonths: 12,
      horizonSource: "default",
      horizonRevenue: 0,
    },
    texts: [],
  };
}

/** Pozycja pakietu w kształcie potrzebnym do sprawdzenia ułamków (edytor pakietu). */
export interface FractionCheckRow {
  source: string;
  name: string;
  unit: string;
  qtyBase: number | null | undefined;
  qtyPerParam: number | null | undefined;
  qtyRound: OfferQtyRounding | null | undefined;
  slot: string | null;
  paramMin: number | null;
  paramMax: number | null;
}

const plNum = (n: number) => String(Math.round(n * 1e6) / 1e6).replace(".", ",");

/**
 * R7 (bugfixy po 1.26.2): lustro `packageFractionWarnings` z src/lib/offer-packages.ts.
 * Pozycja w jednostce niepodzielnej (szt, kpl…) bez zaokrąglenia „w górę”, która przy
 * jakiejś liczbie parametru (1…64, w zakresie slotu) daje ułamek — z przykładem.
 * `isWholeUnit` mówi, czy jednostka TOWARU z kartoteki jest niepodzielna.
 */
export function packageFractionWarnings(
  mode: OfferPackageMode,
  paramLabel: string,
  rows: FractionCheckRow[],
  isWholeUnit: (row: FractionCheckRow) => boolean
): string[] {
  const out: string[] = [];
  const label = (paramLabel.trim() || "parametr").toLowerCase();
  for (const r of rows) {
    if (r.source !== "warehouse" || r.qtyRound === "up" || !isWholeUnit(r)) continue;
    const unit = r.unit || "szt";
    if (mode === "fixed") {
      const q = Math.round((r.qtyBase ?? 0) * 100) / 100;
      if (!Number.isInteger(q))
        out.push(`„${r.name}”: ilość ${plNum(q)} ${unit}, a towar w „${unit}” jest niepodzielny — na ofercie zaokrąglimy w górę do ${Math.ceil(q)} ${unit}. Wpisz całą liczbę.`);
      continue;
    }
    for (let v = 1; v <= 64; v++) {
      if (r.slot && ((r.paramMin !== null && v < r.paramMin - 1e-9) || (r.paramMax !== null && v > r.paramMax + 1e-9))) continue;
      const q = Math.round(((r.qtyBase ?? 0) + (r.qtyPerParam ?? 0) * v) * 1e6) / 1e6;
      if (q > 0 && !Number.isInteger(q)) {
        out.push(
          `„${r.name}”: przy ${label} = ${v} wyjdzie ${plNum(q)} ${unit}, a towar w „${unit}” jest niepodzielny — na ofercie zaokrąglimy w górę do ${Math.ceil(q)} ${unit}. Ustaw zaokrąglenie „w górę” albo mnożnik dający całe sztuki.`
        );
        break;
      }
    }
  }
  return out;
}
