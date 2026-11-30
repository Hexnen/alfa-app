/**
 * NAGŁÓWEK KARTY SZANSY (Paczka A, docs/KARTA-SZANSY-KONTRAKT.md).
 *
 * Odpowiada na „kto, ile, do kiedy, na jakim etapie, co teraz zrobić”:
 * — tytuł (pełny, zawijany po słowach), cicha linia „klient · adres · opiekun”,
 *   po prawej JEDNA wypełniona akcja główna, „Zaplanuj” i „⋯” — przewijają się
 *   ze stroną;
 * — lepka WĄSKA belka (od `md`, K1/K2 testu 2026-11-28): pojawia się dopiero,
 *   gdy tytuł zjedzie pod górną krawędź — tytuł w jednej linii z wielokropkiem
 *   (pełny w podpowiedzi) + akcja główna + „Zaplanuj” + „⋯”, ok. 52 px. Na
 *   tablecie (768–1023) przykleja się POD paskiem aplikacji (`top-16`), od `lg`
 *   do samej góry. Telefon ma zamiast niej dolny pasek strony;
 * — rząd faktów: abonament / wdrożenie / zamknięcie (na wygranej — zlecenie,
 *   na przegranej — powód) z cichymi etykietami i dopiskiem źródła kwoty;
 * — cienki pasek etapu z podpisami: odcinek klikalny (zmiana etapu przez
 *   `useLeadStageMove`, jak dawny stepper), kłódka z liczbą braków.
 *
 * Logika akcji głównej zostaje w stronie (`HandlowyLeadDetails`) — nagłówek
 * tylko ją rysuje, ten sam obiekt idzie też do dolnego paska na telefonie.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, CalendarPlus, Check, Lock, MoreHorizontal, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { tip } from "@/components/ui/tooltip";
import type { LeadDetail, LeadStage } from "@/lib/api";
import { blockedCount } from "@/lib/leadReadiness";
import { pillClass } from "@/lib/calendar-labels";
import {
  LEAD_KIND_META,
  LEAD_OPEN_STAGES,
  LEAD_STAGE_META,
  isClosedStage,
  lostReasonLabel,
  stagePillClass,
} from "@/lib/sales-labels";
import { LEAD_KIND_LABELS } from "@/lib/serviceRegistry";
import { cn, joinAddress } from "@/lib/utils";

/** Główna akcja karty — jedna na etap (logika w `HandlowyLeadDetails`). */
export interface LeadPrimaryAction {
  key: string;
  label: string;
  icon: LucideIcon;
  onClick?: () => void;
  href?: string;
  /** `win` = zielony (wygrana), reszta = kolor główny aplikacji. */
  tone?: "win";
  /** Krótsza etykieta do dolnego paska telefonu (pełna w dymku). */
  shortLabel?: string;
}

/** Drugorzędna akcja widoczna obok głównej (link-przycisk, bez wypełnienia). */
export interface LeadSecondaryAction {
  key: string;
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  testId: string;
  className?: string;
}

const WIN_CLS = "bg-emerald-600 text-white hover:bg-emerald-600/90 dark:bg-emerald-600 dark:hover:bg-emerald-500";

/** Wypełniony przycisk akcji głównej (`data-testid="lead-primary"`). */
export function LeadPrimaryButton({
  action,
  className,
  short,
  testId = "lead-primary",
}: {
  action: LeadPrimaryAction | null;
  className?: string;
  /** Dolny pasek telefonu: krótka etykieta, gdy akcja ją ma. */
  short?: boolean;
  /** Lepka belka ma własny identyfikator — `lead-primary` zostaje dla przycisku w nagłówku. */
  testId?: string;
}) {
  if (!action) return null;
  const cls = cn(action.tone === "win" && WIN_CLS, className);
  const label = short && action.shortLabel ? action.shortLabel : action.label;
  const body = (
    <>
      <action.icon className="mr-1.5 h-4 w-4 shrink-0" />
      <span className="truncate" title={label !== action.label ? action.label : undefined}>
        {label}
      </span>
    </>
  );
  if (action.href) {
    return (
      <Button asChild className={cls} data-testid={testId}>
        {action.href.startsWith("tel:") ? <a href={action.href}>{body}</a> : <Link to={action.href}>{body}</Link>}
      </Button>
    );
  }
  return (
    <Button className={cls} onClick={action.onClick} data-testid={testId}>
      {body}
    </Button>
  );
}

// --- kwoty i daty -------------------------------------------------------------

/**
 * „690 zł”, „9 900 zł”, „14 800 zł”, „1 234,50 zł” — całe złote bez groszy, grosze zawsze
 * dwiema cyframi, tysiące ZAWSZE rozdzielone (K10 testu 2026-11-28: `pl-PL` grupuje dopiero
 * od 5 cyfr, a „1234,5 zł” stało obok „12 500 zł”). Twarda spacja — kwota nie łamie się w środku.
 */
// eslint-disable-next-line react-refresh/only-export-components
export const fmtZl = (v: number): string => {
  const r = Math.round(v * 100) / 100;
  const whole = Number.isInteger(r);
  const [int, frac] = Math.abs(r).toFixed(whole ? 0 : 2).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  return `${r < 0 ? "-" : ""}${grouped}${frac ? `,${frac}` : ""}\u00a0zł`;
};

const MONTHS_GEN = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];

/** „18 grudnia” (+ rok, gdy inny niż bieżący). */
function fmtDayMonth(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return iso;
  const yr = y !== new Date().getFullYear() ? ` ${y}` : "";
  return `${d} ${MONTHS_GEN[m - 1]}${yr}`;
}

/** „za 20 dni” / „dziś” / „3 dni temu” — dni kalendarzowe od dziś. */
function fmtDaysFrom(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const now = new Date();
  const a = Date.UTC(y, m - 1, d);
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((a - b) / 86400000);
  if (diff === 0) return "dziś";
  if (diff === 1) return "jutro";
  if (diff === -1) return "wczoraj";
  return diff > 0 ? `za ${diff} dni` : `${-diff} dni temu`;
}

/** Szacunek szansy bywa zaokrąglony do złotówki — pół złotego tolerancji. */
const near = (a: number, b: number) => Math.abs(a - b) < 0.5;

/**
 * Skąd pochodzą kwoty w nagłówku (decyzja 4 kontraktu, U13). Przed pierwszą
 * wysłaną/przyjętą ofertą (CRM albo V-Tools) to szacunek szansy („ok. …”); potem —
 * wybrana oferta `lead.chosenOffer` (ta sama reguła co backend przy synchronizacji
 * kwot): „z oferty OF/…” albo „z oferty V-Tools nr …”. Gdy kwota szansy różni się od
 * kwoty wybranej oferty (wpisana ręcznie później) — „wartość szansy”.
 */
function amountSource(lead: LeadDetail, kind: "monthly" | "setup", value: number | null): { estimate: boolean; note: ReactNode } {
  const ext = lead.externalOffers ?? [];
  const hasReal =
    lead.offers.some((o) => o.status === "sent" || o.status === "accepted") ||
    ext.some((o) => o.status === "sent" || o.status === "accepted");
  if (!hasReal) return { estimate: true, note: "szacunek" };
  const chosen = lead.chosenOffer ?? null;
  // Kwoty wybranej oferty — te same pola, z których backend przepisuje kwoty szansy.
  let amounts: number[] = [];
  if (chosen?.source === "vtools") {
    const o = ext.find((x) => x.id === chosen.id);
    if (o) amounts = [(kind === "monthly" ? o.monthlyNet : o.setupNet) ?? 0];
  } else if (chosen?.source === "crm") {
    const o = lead.offers.find((x) => x.id === chosen.id);
    if (o?.totals) amounts = kind === "monthly" ? [o.totals.monthlyPriceNet, o.totals.monthlyTotal] : [o.totals.oneTimePayable];
  }
  const match = chosen && value != null && amounts.some((a) => near(a, value));
  if (!match) return { estimate: false, note: "wartość szansy" };
  const vtools = chosen.source === "vtools";
  return {
    estimate: false,
    // Na telefonie bez numeru — nie mieści się w jednej trzeciej szerokości.
    note: (
      <span data-testid={`lead-amount-source-${kind}`} data-source={chosen.source} {...tip(`Kwota z oferty ${chosen.label}`)}>
        <span className="md:hidden">{vtools ? "z V-Tools" : "z oferty"}</span>
        <span className="hidden md:inline">z oferty {chosen.label}</span>
      </span>
    ),
  };
}

function Fact({
  label,
  value,
  unit,
  note,
  muted,
  small,
  className,
  testId,
  wrapNote,
  title,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  note?: ReactNode;
  muted?: boolean;
  /** Mniejsza wartość (przegrana — szacunek nie jest już ważny). */
  small?: boolean;
  className?: string;
  testId?: string;
  /** Dopisek w kilku liniach zamiast obcięcia. */
  wrapNote?: boolean;
  /** Dymek nad całym faktem (np. notatka przegranej). */
  title?: string;
}) {
  return (
    <div className={cn("min-w-0", className)} data-testid={testId} {...(title ? tip(title) : {})}>
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      {/* K4 (test 2026-11-28): kwota nigdy nie jest ucinana — wartość się zawija, jednostka schodzi niżej. */}
      <p className={cn("break-words font-semibold tabular-nums leading-tight", small ? "text-base text-muted-foreground" : muted ? "text-lg text-muted-foreground md:text-xl" : "text-lg md:text-[22px]")}>
        {value}
        {unit && <span className="ml-1 inline-block whitespace-nowrap text-xs font-normal text-muted-foreground">{unit}</span>}
      </p>
      {note && <p className={cn("text-xs text-muted-foreground", wrapNote ? "line-clamp-3 max-w-[22rem]" : "truncate")}>{note}</p>}
    </div>
  );
}

// --- prowadzenie przez proces ------------------------------------------------------

/**
 * Układ v2 (prowadzenie): każdy etap opisany zwykłym językiem — „Krok 3 z 5 · Wizja lokalna”
 * + jedno zdanie, po co jest ten etap i co go kończy. Ten sam opis bierze panel „Teraz”
 * (potwierdzenie po zmianie etapu).
 */
// eslint-disable-next-line react-refresh/only-export-components
export const STAGE_GUIDE: Record<LeadStage, { name: string; what: string; next: string }> = {
  nowy: {
    name: "Nowe zgłoszenie",
    what: "Zadzwoń do klienta, poznaj potrzebę i zapisz osobę do kontaktu.",
    next: "Dalej: rozmowa i umówienie wizji lokalnej.",
  },
  kontakt: {
    name: "Po pierwszej rozmowie",
    what: "Umów wizję lokalną i zbierz podstawowe dane obiektu.",
    next: "Dalej: wizja lokalna na obiekcie.",
  },
  wizja: {
    name: "Wizja lokalna",
    what: "Obejrzyj obiekt, ustal zakres (w razie potrzeby poproś technika o projekt kamer) i przygotuj ofertę.",
    next: "Dalej: oferta dla klienta.",
  },
  oferta: {
    name: "Oferta",
    what: "Wyślij ofertę i dopilnuj odpowiedzi klienta.",
    next: "Klient się zgodzi — wygrana i zlecenie; chce rozmawiać o warunkach — negocjacje.",
  },
  negocjacje: {
    name: "Negocjacje",
    what: "Uzgodnij warunki i uzupełnij dane potrzebne do zlecenia.",
    next: "Na koniec: wygrana — powstaje zlecenie dla biura.",
  },
  wygrany: {
    name: "Wygrana",
    what: "Klient się zgodził — sprawa zamknięta.",
    next: "Dalsza praca toczy się w zleceniu.",
  },
  przegrany: {
    name: "Przegrana",
    what: "Klient nie skorzystał — sprawa zamknięta.",
    next: "Jeśli klient wróci, możesz ją wznowić („Wznów”).",
  },
};

/** „Krok 3 z 5” — odnowienie pomija wizję, więc ma 4 kroki. Zamknięte: null. */
// eslint-disable-next-line react-refresh/only-export-components
export function stageStep(lead: Pick<LeadDetail, "stage" | "kind">): { n: number; of: number } | null {
  const stages = LEAD_OPEN_STAGES.filter((s) => !(lead.kind === "odnowienie" && s === "wizja"));
  const i = stages.indexOf(lead.stage);
  return i < 0 ? null : { n: i + 1, of: stages.length };
}

/** Jedno zdanie prowadzenia pod paskiem etapu (wygrana bez zlecenia — inaczej). */
function guideText(lead: LeadDetail, editable: boolean): string {
  const g = STAGE_GUIDE[lead.stage];
  // T11 (test 2026-11-28): konto z podglądem nie ma „Wznów” — nie obiecujemy przycisku, którego nie widzi.
  if (lead.stage === "przegrany" && !editable) return `${g.what} Jeśli klient wróci, szansę wznowi jej opiekun.`;
  if (lead.stage === "wygrany" && lead.orderId == null && lead.kind !== "odnowienie") {
    return "Klient się zgodził, ale zlecenie jeszcze nie powstało — kliknij „Dokończ zlecenie”.";
  }
  if (lead.stage === "wygrany" && lead.kind === "odnowienie") return "Nowe warunki są zapisane na obiekcie — sprawa zamknięta.";
  return `${g.what} ${g.next}`;
}

// --- pasek etapu ----------------------------------------------------------------

const STAGE_BAR: Record<string, string> = {
  nowy: "bg-sky-500",
  kontakt: "bg-indigo-500",
  wizja: "bg-violet-500",
  oferta: "bg-amber-500",
  negocjacje: "bg-orange-600",
};

function StageBar({
  lead,
  editable,
  busy,
  onStage,
}: {
  lead: LeadDetail;
  editable: boolean;
  busy: boolean;
  onStage: (s: LeadStage) => void;
}) {
  const closed = isClosedStage(lead.stage);
  const hasOrder = lead.orderId != null;
  const stageIndex = LEAD_STAGE_META[lead.stage]?.order ?? 0;
  const step = stageStep(lead);
  return (
    <div className="min-w-0">
      {/* Prowadzenie (układ v2): „Krok 3 z 5 · Wizja lokalna” zamiast samego „Etap”. */}
      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5" data-testid="lead-stage-step">
        <p className="text-[13px] font-semibold">
          {step ? (
            <>
              <span className="text-muted-foreground">Krok {step.n} z {step.of} · </span>
              {STAGE_GUIDE[lead.stage].name}
            </>
          ) : (
            <span className="text-muted-foreground">Sprawa zakończona</span>
          )}
        </p>
        {closed && (
          <span className={stagePillClass(lead.stage, { compact: true })} data-testid="lead-stage-pill">
            {LEAD_STAGE_META[lead.stage].label}
          </span>
        )}
      </div>
      <div className="grid grid-cols-5 gap-1" data-testid="lead-stepper">
        {LEAD_OPEN_STAGES.map((s) => {
          const meta = LEAD_STAGE_META[s];
          const current = s === lead.stage;
          const done = !closed && meta.order < stageIndex;
          // Kłódka = etap naprzód, którego bramka jeszcze nie przepuści (liczba z backendu).
          // Na zamkniętej szansie kłódek nie ma (U10) — klik i tak prowadzi przez arkusz.
          const locked = !current && !closed && !hasOrder ? blockedCount(lead, s) ?? 0 : 0;
          const skipped = lead.kind === "odnowienie" && s === "wizja";
          const fill =
            lead.stage === "wygrany"
              ? "bg-emerald-500"
              : current
                ? STAGE_BAR[s]
                : done
                  ? "bg-muted-foreground/40"
                  : "bg-muted";
          return (
            <button
              key={s}
              type="button"
              disabled={!editable || busy || current || hasOrder}
              onClick={() => onStage(s)}
              data-testid={`lead-stage-${s}`}
              data-locked={locked > 0 ? locked : undefined}
              {...tip(
                locked > 0
                  ? `${meta.hint} — brakuje ${locked}; kliknij, by uzupełnić`
                  : skipped
                    ? "Odnowienie pomija wizję — można przejść od razu do oferty"
                    : current
                      ? meta.hint
                      : `${meta.hint}${editable && !hasOrder ? " — kliknij, by przenieść" : ""}`
              )}
              className={cn(
                "group flex min-w-0 flex-col gap-1 rounded py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-[44px] md:py-1",
                (!editable || hasOrder) && "cursor-default",
                current && "cursor-default"
              )}
            >
              <span
                className={cn(
                  "h-1.5 w-full rounded-full transition-colors",
                  fill,
                  editable && !current && !hasOrder && "group-hover:opacity-80"
                )}
              />
              <span
                className={cn(
                  "flex min-w-0 items-center gap-1 truncate text-[11px] leading-tight",
                  current ? "font-semibold text-foreground" : "text-muted-foreground"
                )}
              >
                {done && <Check className="h-3 w-3 shrink-0" aria-hidden />}
                <span
                  className={cn("truncate", skipped && "line-through decoration-muted-foreground/60")}
                  data-testid={current ? "lead-stage-pill" : undefined}
                >
                  {meta.label}
                </span>
                {locked > 0 && (
                  <span className="hidden shrink-0 items-center gap-0.5 tabular-nums md:inline-flex" aria-label={`brakuje ${locked}`}>
                    <Lock className="h-3 w-3" aria-hidden />
                    {locked}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-[13px] leading-snug text-muted-foreground" data-testid="lead-stage-guide">
        {guideText(lead, editable)}
        {!closed && editable && !hasOrder && LEAD_OPEN_STAGES.some((s) => s !== lead.stage && (blockedCount(lead, s) ?? 0) > 0) && (
          <span className="hidden text-xs md:inline"> (Kłódka z liczbą przy etapie = tyle jeszcze brakuje, żeby do niego przejść.)</span>
        )}
      </p>
    </div>
  );
}

// --- nagłówek --------------------------------------------------------------------

export function LeadHeader({
  lead,
  editable,
  primary,
  secondary = [],
  busyStage,
  canSeeContractors,
  canSeeOrders,
  onStage,
  onPlan,
  onMore,
  onSaveTitle,
}: {
  lead: LeadDetail;
  editable: boolean;
  primary: LeadPrimaryAction | null;
  /** Drugorzędne (link-przyciski) — np. „Przegrana” w negocjacjach (D3). */
  secondary?: LeadSecondaryAction[];
  busyStage: boolean;
  canSeeContractors: boolean;
  canSeeOrders: boolean;
  onStage: (s: LeadStage) => void;
  onPlan: () => void;
  onMore: () => void;
  onSaveTitle: (title: string) => Promise<void>;
}) {
  const [titleDraft, setTitleDraft] = useState<string | null>(null);

  /*
   * Lepka belka (K1/K2): kotwica `sticky` o zerowej wysokości stoi pod tytułem. Gdy jej
   * górna krawędź zrówna się z `top` (64 px pod paskiem aplikacji na tablecie, 0 od `lg`),
   * tytuł jest już poza ekranem i belka się pokazuje. Telefon (kotwica `hidden`) — nigdy.
   */
  const anchorRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    let raf = 0;
    const check = () => {
      raf = 0;
      const el = anchorRef.current;
      if (!el || el.offsetParent === null) return setStuck(false);
      const top = parseFloat(getComputedStyle(el).top) || 0;
      setStuck(el.getBoundingClientRect().top <= top + 0.5 && window.scrollY > 0);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(check);
    };
    check();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  const saveTitle = async () => {
    if (titleDraft === null) return;
    const next = titleDraft.trim();
    setTitleDraft(null);
    if (!next || next === lead.title) return;
    await onSaveTitle(next);
  };

  const address = lead.object ? joinAddress(lead.object.address, lead.object.city) : joinAddress(lead.address, lead.city);
  const clientName = lead.contractorId
    ? lead.contractorName ?? `Kontrahent #${lead.contractorId}`
    : lead.prospectName || lead.clientLabel || "Klient nieokreślony";

  // --- fakty ---
  const monthly = lead.estimatedMonthly;
  const setup = lead.estimatedSetup;
  const mSrc = amountSource(lead, "monthly", monthly);
  const sSrc = amountSource(lead, "setup", setup);
  // „ok.” tylko od md — na telefonie trzy fakty w rzędzie i tak ledwo się mieszczą (dopisek „szacunek” zostaje).
  const ok = (estimate: boolean) => (estimate ? <span className="hidden md:inline">ok. </span> : null);
  const closed = isClosedStage(lead.stage);

  const closeFact = (() => {
    if (lead.stage === "wygrany") {
      if (lead.orderId != null) {
        const label = lead.orderNumber ?? `#${lead.orderId}`;
        return (
          <Fact
            label="Zlecenie"
            value={
              canSeeOrders ? (
                <Link to={`/orders/${lead.orderId}`} className="text-primary hover:underline">
                  {label}
                </Link>
              ) : (
                label
              )
            }
            note={lead.wonAt ? `wygrana ${fmtDayMonth(lead.wonAt)}` : undefined}
          />
        );
      }
      return (
        <Fact
          label="Zlecenie"
          // Na telefonie trzy fakty w rzędzie — „nie powstało” się nie mieści (Paczka C).
          value={
            lead.kind === "odnowienie" ? (
              "nie dotyczy"
            ) : (
              <>
                <span className="md:hidden">brak</span>
                <span className="hidden md:inline">nie powstało</span>
              </>
            )
          }
          muted
          note={lead.kind === "odnowienie" ? "warunki zapisane na obiekcie" : undefined}
          testId={lead.kind === "odnowienie" ? undefined : "lead-resume-hint"}
        />
      );
    }
    if (lead.stage === "przegrany") {
      return (
        <Fact
          label="Przegrana"
          value={lostReasonLabel(lead.lostReason)}
          // Notatka przegranej — pełna linia pod faktami (Paczka C: dymek nie działa na telefonie).
          note={lead.lostAt ? fmtDayMonth(lead.lostAt) : undefined}
          testId="lead-lost-facts"
        />
      );
    }
    return (
      <Fact
        label="Planowane zamknięcie"
        value={lead.expectedCloseDate ? fmtDayMonth(lead.expectedCloseDate) : "—"}
        muted={!lead.expectedCloseDate}
        note={lead.expectedCloseDate ? fmtDaysFrom(lead.expectedCloseDate) : undefined}
      />
    );
  })();

  /*
   * Fragment, nie <header>: lepka belka musi być bezpośrednim dzieckiem wysokiego
   * kontenera strony — `sticky` wewnątrz niskiego <header> odjeżdża razem z nim.
   */
  return (
    <>
      <Link
        to="/handlowy/leady"
        className="inline-flex min-h-[44px] items-center gap-1 text-sm text-muted-foreground hover:text-foreground md:min-h-0"
      >
        <ArrowLeft className="h-4 w-4" /> Szanse sprzedaży
      </Link>

      {/* Tytuł + akcje — przewijają się ze stroną. Na telefonie akcje są w dolnym pasku. */}
      <div className="!mt-1 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        {/* `basis` = tytuł nie zostaje zgnieciony przez przyciski — przy braku miejsca akcje schodzą pod spód (K2). */}
        <div className="min-w-0 flex-1 basis-[18rem]">
          {titleDraft === null ? (
            <h1
              className={cn("break-words text-xl font-semibold leading-tight tracking-tight md:text-[26px]", editable && "cursor-text")}
              data-testid="lead-title"
              onDoubleClick={() => editable && setTitleDraft(lead.title)}
              {...(editable ? tip("Dwuklik — zmień tytuł") : {})}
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
                onBlur={() => void saveTitle()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void saveTitle();
                  if (e.key === "Escape") setTitleDraft(null);
                }}
                className="h-11 w-[32rem] max-w-full text-lg font-semibold md:h-10"
              />
              <Button size="sm" className="h-11 md:h-10" onMouseDown={(e) => e.preventDefault()} onClick={() => void saveTitle()} aria-label="Zapisz tytuł">
                <Check className="h-4 w-4" />
              </Button>
            </span>
          )}
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            {lead.contractorId && canSeeContractors ? (
              <Link to={`/contractors?contractorId=${lead.contractorId}`} className="min-w-0 break-words text-foreground/80 hover:text-primary hover:underline">
                {clientName}
              </Link>
            ) : (
              <span className="min-w-0 break-words text-foreground/80">{clientName}</span>
            )}
            {address && <span className="hidden md:inline">· {address}</span>}
            <span className="hidden md:inline">· {lead.salespersonName ? `opiekun: ${lead.salespersonName}` : "bez opiekuna"}</span>
            {lead.kind && lead.kind !== "nowy_obiekt" && (
              <span
                className={cn(pillClass(LEAD_KIND_META[lead.kind]?.tone ?? "muted", { compact: true }), "ml-0.5")}
                {...tip(LEAD_KIND_META[lead.kind]?.hint ?? "")}
                data-testid="lead-kind-pill"
              >
                {LEAD_KIND_LABELS[lead.kind] ?? lead.kind}
              </span>
            )}
          </p>
        </div>
        {editable && (
          <div className="hidden shrink-0 items-center gap-2 md:flex" data-testid="lead-actions">
            {/* Poniżej xl drugorzędne (Wygrana/Przegrana) są tylko w „⋯” — trzy przyciski, nie cztery. */}
            {secondary.map((s) => (
              <Button
                key={s.key}
                size="sm"
                variant="ghost"
                className={cn("hidden h-10 text-muted-foreground xl:inline-flex", s.className)}
                onClick={s.onClick}
                data-testid={s.testId}
              >
                <s.icon className="mr-1.5 h-4 w-4" />
                {s.label}
              </Button>
            ))}
            <LeadPrimaryButton action={primary} className="h-10" />
            <Button variant="outline" className="h-10" onClick={onPlan} data-testid="lead-plan-activity" {...tip("Zaplanuj aktywność przy tej szansie")}>
              <CalendarPlus className="mr-1.5 h-4 w-4" />
              Zaplanuj
            </Button>
            <Button variant="outline" size="icon" className="h-10 w-10" onClick={onMore} aria-label="Więcej akcji" data-testid="lead-more" {...tip("Więcej: przenieś, edytuj, przegrana, usuń")}>
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>

      {/*
       * Lepka WĄSKA belka (K1/K2). Kotwica ma zerową wysokość i stoi tuż pod tytułem:
       * gdy dojedzie do górnej krawędzi (pod paskiem aplikacji na tablecie), tytuł jest
       * już schowany — wtedy pokazujemy belkę. Zero wysokości = żadnego skoku treści.
       */}
      <div ref={anchorRef} className="sticky top-16 z-20 !mt-0 hidden h-0 md:block lg:top-0" aria-hidden={!stuck}>
        {stuck && (
          <div
            className="absolute inset-x-0 top-0 -mx-3 flex h-[52px] items-center gap-2 border-b border-border/60 bg-background/95 px-3 shadow-sm backdrop-blur lg:-mx-4 lg:px-4"
            data-testid="lead-sticky-bar"
          >
            <p className="min-w-0 flex-1 truncate text-base font-semibold" title={lead.title} data-testid="lead-sticky-title">
              {lead.title}
            </p>
            {editable && (
              <div className="flex shrink-0 items-center gap-2">
                {secondary.map((s) => (
                  <Button
                    key={s.key}
                    size="sm"
                    variant="ghost"
                    className={cn("hidden h-9 text-muted-foreground xl:inline-flex", s.className)}
                    onClick={s.onClick}
                    data-testid={`${s.testId}-sticky`}
                  >
                    <s.icon className="mr-1.5 h-4 w-4" />
                    {s.label}
                  </Button>
                ))}
                <LeadPrimaryButton action={primary} className="h-9 max-w-[18rem]" testId="lead-sticky-primary" />
                <Button variant="outline" className="h-9 px-2.5 xl:px-3" onClick={onPlan} data-testid="lead-sticky-plan" aria-label="Zaplanuj aktywność" {...tip("Zaplanuj aktywność przy tej szansie")}>
                  <CalendarPlus className="h-4 w-4 xl:mr-1.5" />
                  <span className="hidden xl:inline">Zaplanuj</span>
                </Button>
                <Button variant="outline" size="icon" className="h-9 w-9" onClick={onMore} aria-label="Więcej akcji" data-testid="lead-sticky-more">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Fakty + pasek etapu. Telefon: abonament i wdrożenie obok siebie, termin/zlecenie pod nimi (K4). */}
      {/* Od xl fakty i pasek etapu obok siebie; węziej pasek etapu pod faktami — pełne podpisy etapów i kwoty bez łamania. */}
      <div className="grid gap-x-8 gap-y-3 xl:grid-cols-[auto_minmax(16rem,1fr)] xl:items-end">
        <div className="grid grid-cols-2 gap-x-4 gap-y-2 md:flex md:gap-x-10" data-testid="lead-facts">
          <Fact
            label="Abonament"
            value={monthly != null ? <span className="whitespace-nowrap">{ok(mSrc.estimate)}{fmtZl(monthly)}</span> : "—"}
            unit={monthly != null ? "miesięcznie" : undefined}
            muted={monthly == null || (closed && lead.stage === "przegrany")}
            small={lead.stage === "przegrany" && monthly != null}
            note={monthly != null ? (mSrc.estimate ? "szacunek przed ofertą" : mSrc.note) : closed ? undefined : mSrc.estimate ? "uzupełni się z oferty" : "oferta bez abonamentu"}
          />
          <Fact
            label="Wdrożenie"
            value={setup != null ? <span className="whitespace-nowrap">{ok(sSrc.estimate)}{fmtZl(setup)}</span> : "—"}
            unit={setup != null ? "jednorazowo" : undefined}
            muted={setup == null || lead.stage === "przegrany"}
            small={lead.stage === "przegrany" && setup != null}
            note={setup != null ? (sSrc.estimate ? "szacunek przed ofertą" : sSrc.note) : closed ? undefined : sSrc.estimate ? "uzupełni się z oferty" : "oferta bez opłaty jednorazowej"}
          />
          <div className="col-span-2 min-w-0 md:contents">{closeFact}</div>
        </div>
        <StageBar lead={lead} editable={editable} busy={busyStage} onStage={onStage} />
      </div>
      {lead.stage === "przegrany" && lead.lostNote?.trim() && (
        <p className="!mt-2 border-l-2 border-muted-foreground/30 pl-2.5 text-sm text-muted-foreground" data-testid="lead-lost-note">
          <span className="sr-only">Notatka przegranej: </span>„{lead.lostNote.trim()}”
        </p>
      )}
    </>
  );
}
