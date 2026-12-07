import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import plLocale from "@fullcalendar/core/locales/pl";
import type {
  DateSelectArg,
  DatesSetArg,
  EventClickArg,
  EventContentArg,
  EventDropArg,
  EventInput,
  EventMountArg,
} from "@fullcalendar/core";
import type { CalendarOptions, MoreLinkArg } from "@fullcalendar/core";
import type { DateClickArg, EventReceiveArg, EventResizeDoneArg } from "@fullcalendar/interaction";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Banknote,
  Building2,
  CalendarDays,
  CalendarPlus,
  CalendarRange,
  CalendarX2,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  Copy,
  CopyPlus,
  ExternalLink,
  Eye,
  FileCheck2,
  Receipt,
  ReceiptText,
  FileText,
  FileX,
  Filter,
  FilterX,
  Handshake,
  HelpCircle,
  ListChecks,
  Loader2,
  Mail,
  MoreVertical,
  MousePointerClick,
  MoveRight,
  Pencil,
  Plus,
  RefreshCw,
  Repeat,
  Rss,
  Sparkles,
  Star,
  Tags,
  Trash2,
  Undo2,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/context-menu";
import { Card, CardContent } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePerms } from "@/auth/permissions";
import { ReadOnlyBanner } from "@/components/ReadOnlyBanner";
import {
  activityApi,
  assistantApi,
  availabilityAssigneeId,
  CALENDAR_ATTACHMENT_MAX_SIZE,
  calendarApi,
  CLIENT_ID,
  getCompanyTravelBatch,
  leadsApi,
  subscribeCalendarLive,
  type ActivityEntry,
  type AssistantStatus,
  type CalendarAvailability,
  type CalendarBilling,
  type CalendarEvent,
  type CalendarEventInput,
  type CalendarEventStatus,
  type CalendarEventType,
  type CalendarFilterSetFilters,
  type CalendarSeriesScope,
  type CompanyTravel,
  type LeadPickItem,
  type Technician,
  type WeatherBrief,
  WEATHER_BATCH_MAX,
  apiErrorText,
} from "@/lib/api";
import {
  assigneeIdsInput,
  assigneeQuery,
  assigneesOf,
  mineLabel,
  mineOthers,
  myAssigneeId,
  storageKey,
  type AssigneeRef,
  type CalendarConfig,
} from "@/lib/calendar-config";
import { useAuth } from "@/auth/AuthProvider";
import { SalesScopeToggle, SalesUnlinkedNotice, useSalesScope, type SalesScope } from "@/components/sales/SalesScopeToggle";
import {
  ACTIVITY_ACTION_META,
  ACTIVITY_FILTER_OPTIONS,
  BILLING_META,
  BILLING_ORDER,
  EVENT_STATUS_META,
  EVENT_TYPE_META,
  activityParts,
  billingApplies,
  eventTipAria,
  eventTipData,
  eventsCount,
  isNoteEvent,
  protocolBadgeKind,
  protocolHref,
  realizationApplies,
  realizationBadgeKind,
  realizationHref,
  realizationMoney,
  fmtDayHeading,
  fmtRange,
  fmtRelative,
  fmtShort,
  fmtTimestamp,
  parseLocal,
  techShort,
  timestampDayKey,
  toDateStr,
  toDateTimeStr,
  initials,
} from "@/lib/calendar-labels";
import {
  CalendarDeletePrompt,
  CalendarEventDialog,
  DEFAULT_DURATION_MIN,
  type CalendarDialogMode,
  type CalendarEventPrefill,
} from "@/components/CalendarEventDialog";
import { CalendarBoard, buildBoardColumns, isOverdue, type BoardGroupBy } from "@/components/CalendarBoard";
import { BOARD_NO_ASSIGNEE_KEY, boardAssigneeIdOf } from "@/components/calendar/board-assignee";
import { isRunning } from "@/lib/calendar-labels";
import {
  BillingBadge,
  BillingMark,
  ProtocolBadge,
  ProtocolMark,
  QuoteBadge,
  QuoteMark,
  RealizationBadge,
  RealizationMark,
} from "@/components/CalendarEventBadges";
import { WeatherMark } from "@/components/CalendarWeather";
import { FilterSets } from "@/components/calendar/FilterSets";
import {
  AppliedFilters,
  CreatedByFilter,
  FilterGroup,
  FiltersPopover,
  NO_AUTHOR_ID,
  type AppliedFilterChip,
  type CreatedByOption,
} from "@/components/calendar/CalendarFilterBar";
import { RoutePlanner } from "@/components/calendar/RoutePlanner";
import { applyTip, blockTooltips, hideTooltip, tip, type RichTip } from "@/components/ui/tooltip";
import { AssistantDrawer, type AssistantEventChangeKind, type AssistantPreview } from "@/components/assistant/AssistantDrawer";
import { departureAt, departureLine } from "@/lib/travel";
import { cn } from "@/lib/utils";
import "@/pages/Calendar.css";

type FcViewName = "dayGridMonth" | "timeGridWeek" | "timeGridDay" | "listWeek";
/**
 * "board" = Tablica (kanban wg statusu/typu), "route" = Planer trasy (mapa dnia).
 * Oba są POZA FullCalendarem — `calendarRef` jest wtedy odmontowany.
 */
type ViewName = FcViewName | "board" | "route";

// Skrócone etykiety zniknęły razem z segmented control na telefonie — wybór widoku
// jest tam `<select>`-em, który mieści pełne nazwy.
const VIEWS: { key: ViewName; label: string; keys: string[] }[] = [
  { key: "dayGridMonth", label: "Miesiąc", keys: ["m"] },
  { key: "timeGridWeek", label: "Tydzień", keys: ["w"] },
  { key: "timeGridDay", label: "Dzień", keys: ["d"] },
  { key: "listWeek", label: "Lista", keys: ["l", "a"] },
  { key: "board", label: "Tablica", keys: ["b"] },
  { key: "route", label: "Trasa", keys: ["r"] },
];

/**
 * Opcje widoków dla wąskich ekranów (`views` FullCalendara).
 *
 * Kolumna dnia ma na telefonie ~70 px (Tydzień) albo ~350 px (Dzień). Przy
 * `slotEventOverlap={false}` każde nachodzące wydarzenie zabiera z tego równą
 * część — dziewięć równoległych to paski po 7 px, czyli kolorowe kreski bez
 * treści. `eventMaxStack` ogranicza liczbę kolumn: reszta zwija się w „+N”,
 * a widoczne kafelki mają szerokość, w której mieści się godzina i tytuł.
 * Górna granica dnia jest wyższa, bo cała szerokość ekranu idzie na jedną kolumnę.
 *
 * `displayEventEnd: false` — w siatce wystarczy godzina początku (koniec widać
 * po wysokości kafelka); w Liście godzina końca zostaje, bo tam nie ma innego
 * nośnika długości wydarzenia.
 */
const MOBILE_VIEW_OPTIONS: CalendarOptions["views"] = {
  timeGridWeek: { eventMaxStack: 1, displayEventEnd: false },
  timeGridDay: { eventMaxStack: 3, displayEventEnd: false },
  // Tapnięcie w komórkę Miesiąca otwiera dzień (`dateClick`), więc zaznaczanie
  // musi zejść z drogi: bez tego jedno tapnięcie robiło dwie rzeczy naraz
  // (przejście do dnia + formularz nowego wydarzenia z zaznaczenia).
  dayGridMonth: { selectable: false },
};

/** Widoki dostępne w tej konfiguracji — „Trasa” tylko przy `features.routePlanner`. */
const viewsFor = (cfg: CalendarConfig) =>
  cfg.features.routePlanner ? VIEWS : VIEWS.filter((v) => v.key !== "route");

const isViewName = (v: unknown, views: typeof VIEWS = VIEWS): v is ViewName =>
  views.some((x) => x.key === v);

/** Ostatnio wybrany widok (localStorage) — „lepki” między wizytami. */
function readStoredView(cfg: CalendarConfig): ViewName | null {
  try {
    const v = window.localStorage.getItem(storageKey(cfg, "view"));
    return isViewName(v, viewsFor(cfg)) ? v : null;
  } catch {
    return null;
  }
}

function storeView(cfg: CalendarConfig, v: ViewName) {
  try {
    window.localStorage.setItem(storageKey(cfg, "view"), v);
  } catch {
    /* prywatny tryb / brak storage — ignoruj */
  }
}

function readStoredBoardGroup(cfg: CalendarConfig): BoardGroupBy {
  try {
    const v = window.localStorage.getItem(storageKey(cfg, "boardGroup"));
    return v === "type" || v === "assignee" ? v : "status";
  } catch {
    return "status";
  }
}

/** Weekendy domyślnie ukryte (5-dniowy tydzień = więcej miejsca na wydarzenia). */
function readStoredWeekends(cfg: CalendarConfig): boolean {
  try {
    return window.localStorage.getItem(storageKey(cfg, "weekends")) === "1";
  } catch {
    return false;
  }
}

function storeWeekends(cfg: CalendarConfig, on: boolean) {
  try {
    window.localStorage.setItem(storageKey(cfg, "weekends"), on ? "1" : "0");
  } catch {
    /* prywatny tryb / brak storage — ignoruj */
  }
}

/** Czy data (ISO lokalne) wypada w sobotę lub niedzielę. */
const isWeekendDay = (d: Date) => d.getDay() === 0 || d.getDay() === 6;

/** Polska odmiana rzeczownika „wydarzenie” przy liczebniku. */
const plEvents = (n: number) => {
  if (n === 1) return "wydarzenie";
  const t = n % 10;
  const h = n % 100;
  return t >= 2 && t <= 4 && (h < 12 || h > 14) ? "wydarzenia" : "wydarzeń";
};

/** Dymek kafelka + dyskretna linia „Utworzył: …” (filtr „Utworzył” musi mieć odbicie na wydarzeniu). */
const withAuthorRow = (t: RichTip, ev: CalendarEvent): RichTip =>
  ev.createdByLabel ? { ...t, rows: [...(t.rows ?? []), { label: "Utworzył", text: ev.createdByLabel }] } : t;

/** Nazwa autora do filtra „Utworzył” (z mapy znanych nazw albo zastępcza). */
const authorLabel = (id: number, names: Record<string, string>) =>
  id === NO_AUTHOR_ID ? "Bez autora (konto usunięte)" : (names[id] ?? `Użytkownik #${id}`);

/** Wartość chipa rozliczenia: konkretne rozliczenie albo „bez rozliczenia”. */
type BillingFilterValue = CalendarBilling | "none";
/** Filtr protokołu: „” = wszystkie. */
type ProtocolFilterValue = "" | "with" | "without";
/** Filtr realizacji: „” = wszystkie. */
type RealizationFilterValue = "" | "with" | "without";

interface StoredFilters {
  types: CalendarEventType[];
  /**
   * Identyfikatory przypisanych (technicy albo handlowcy). Nazwa pola została
   * z czasów kalendarza wyłącznie technicznego — NIE zmieniać: pod tym kluczem
   * siedzą zapisane filtry użytkowników (`alfa.calendar.filters`).
   */
  technicianIds: number[];
  statuses: CalendarEventStatus[];
  billings: BillingFilterValue[];
  protocol: ProtocolFilterValue;
  realization: RealizationFilterValue;
  /** Filtr „Utworzył” — id autorów; `NO_AUTHOR_ID` (0) = wydarzenia bez autora. */
  createdByIds: number[];
  /**
   * Ostatnio znane nazwy wybranych autorów — żeby czip „Utworzył: …” miał nazwę
   * także po odświeżeniu i w okresie, w którym ta osoba nic nie utworzyła.
   */
  createdByNames: Record<string, string>;
}
const isType = (v: unknown): v is CalendarEventType =>
  typeof v === "string" && v in EVENT_TYPE_META;
const isStatus = (v: unknown): v is CalendarEventStatus =>
  typeof v === "string" && v in EVENT_STATUS_META;
const isBilling = (v: unknown): v is BillingFilterValue =>
  v === "none" || (typeof v === "string" && v in BILLING_META);
const isProtocolFilter = (v: unknown): v is ProtocolFilterValue =>
  v === "with" || v === "without" || v === "";
const isRealizationFilter = (v: unknown): v is RealizationFilterValue =>
  v === "with" || v === "without" || v === "";

const EMPTY_FILTERS: StoredFilters = {
  types: [],
  technicianIds: [],
  statuses: [],
  billings: [],
  protocol: "",
  realization: "",
  createdByIds: [],
  createdByNames: {},
};

/** Filtry z localStorage (walidowane — nieznane wartości pomijamy). */
function readStoredFilters(cfg: CalendarConfig): StoredFilters {
  try {
    const raw = window.localStorage.getItem(storageKey(cfg, "filters"));
    if (!raw) return EMPTY_FILTERS;
    const j = JSON.parse(raw) as Partial<Record<keyof StoredFilters, unknown>>;
    return {
      // Typ spoza działu (np. „telefon” w technicznym) odpada — chipa i tak nie ma.
      types: Array.isArray(j.types)
        ? j.types.filter(isType).filter((t) => cfg.typeOrder.includes(t))
        : [],
      technicianIds: Array.isArray(j.technicianIds)
        ? j.technicianIds.filter((x): x is number => Number.isInteger(x) && (x as number) > 0)
        : [],
      statuses: Array.isArray(j.statuses) ? j.statuses.filter(isStatus) : [],
      billings: Array.isArray(j.billings) ? j.billings.filter(isBilling) : [],
      protocol: isProtocolFilter(j.protocol) ? j.protocol : "",
      realization: isRealizationFilter(j.realization) ? j.realization : "",
      createdByIds: Array.isArray(j.createdByIds)
        ? j.createdByIds.filter((x): x is number => Number.isInteger(x) && (x as number) >= 0)
        : [],
      createdByNames:
        j.createdByNames && typeof j.createdByNames === "object" && !Array.isArray(j.createdByNames)
          ? Object.fromEntries(
              Object.entries(j.createdByNames as Record<string, unknown>).filter(
                (e): e is [string, string] => typeof e[1] === "string"
              )
            )
          : {},
    };
  } catch {
    return EMPTY_FILTERS;
  }
}

function storeFilters(cfg: CalendarConfig, f: StoredFilters) {
  try {
    if (
      !f.types.length &&
      !f.technicianIds.length &&
      !f.statuses.length &&
      !f.billings.length &&
      !f.protocol &&
      !f.realization &&
      !f.createdByIds.length
    ) {
      window.localStorage.removeItem(storageKey(cfg, "filters"));
    } else {
      window.localStorage.setItem(storageKey(cfg, "filters"), JSON.stringify(f));
    }
  } catch {
    /* ignoruj */
  }
}

/** Wartość chipa rozliczenia dla wydarzenia; null = typ bez rozliczenia (urlop/biuro/przygotowanie). */
const billingFilterValue = (e: CalendarEvent): BillingFilterValue | null =>
  e.billing ? e.billing : billingApplies(e.type) ? "none" : null;

/** Pierwszy dzień miesiąca (lokalnie). */
const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);

/** Tytuł miesiąca dla Tablicy, np. „sierpień 2026” (jak FullCalendar pl). */
const monthTitle = (d: Date) =>
  new Intl.DateTimeFormat("pl-PL", { month: "long", year: "numeric" }).format(d);


// Kontrakt ekipy L: 409 przy przywracaniu/odanulowaniu zadania prośby o projekt — wspólne mapowanie błędów API.
const errMsg = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? apiErrorText(err, fallback) : fallback;

const isMobile = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(max-width: 767px)").matches;

/** Czy dopasowujemy wysokość kalendarza do okna (desktop = układ dwukolumnowy). */
const isFitViewport = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(min-width: 1024px)").matches;

const typeColor = (t: CalendarEventType) =>
  `hsl(var(${EVENT_TYPE_META[t]?.cssVar ?? "--cal-biuro"}))`;

// --- Pogoda ---------------------------------------------------------------
// Okno prognozy Open-Meteo używane przez backend: 2 dni wstecz, 15 dni w przód.
const WEATHER_PAST_DAYS = 2;
const WEATHER_FUTURE_DAYS = 15;

/** Data przesunięta o `days` dni od `base`, jako "YYYY-MM-DD" (czas lokalny). */
const shiftedDay = (base: Date, days: number): string => {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  return toDateStr(d);
};

/** Czy dzień startu wydarzenia mieści się w oknie prognozy (poza nim backend zwraca null). */
function inWeatherWindow(startAt: string, today: Date): boolean {
  const day = startAt.slice(0, 10);
  return day >= shiftedDay(today, -WEATHER_PAST_DAYS) && day <= shiftedDay(today, WEATHER_FUTURE_DAYS);
}

/** Wydarzenia, dla których w ogóle warto pytać o pogodę (urlop i notatka nigdy jej nie mają). */
const weatherApplies = (ev: CalendarEvent, today: Date): boolean =>
  ev.type !== "urlop" && !isNoteEvent(ev.type) && !ev.deletedAt && inWeatherWindow(ev.startAt, today);

/**
 * Sygnatura wydarzenia dla pogody: wszystko, co wpływa na prognozę (termin + miejsce).
 * Klucz musi być sygnaturą, a nie samym id — po przeniesieniu wydarzenia, zmianie
 * godzin, adresu albo obiektu stary brief opisuje NIEISTNIEJĄCY już termin i miejsce.
 */
const weatherSig = (ev: CalendarEvent): string =>
  `${ev.id}|${ev.startAt}|${ev.endAt}|${ev.allDay}|${ev.location ?? ""}|${ev.objectId ?? ""}`;

/** Ile razy ponawiamy batch dla tej samej sygnatury, zanim odpuścimy (offline itp.). */
const WEATHER_MAX_TRIES = 3;
/** Odstęp ponowienia po nieudanej próbie (jeden timer na cały kalendarz). */
const WEATHER_RETRY_MS = 60_000;

/** Wpis rejestru zapytań o pogodę — per wydarzenie. */
interface WeatherAsk {
  /** Sygnatura, dla której pytaliśmy; jej zmiana unieważnia brief. */
  sig: string;
  /** Ile razy poszło zapytanie dla tej sygnatury. */
  tries: number;
  /** Backend dał ostateczną odpowiedź (brief albo trwały brak) — nie pytamy więcej. */
  settled: boolean;
  /** Zapytanie w locie — nie dublujemy go przy kolejnym przeliczeniu listy. */
  inFlight: boolean;
}

/** Mapowanie CalendarEvent → EventInput FullCalendar. */
function toFcEvent(
  ev: CalendarEvent,
  now: Date,
  wx?: WeatherBrief | null,
  cfg?: CalendarConfig,
  myId: number | null = null
): EventInput {
  // „Twoje wydarzenie”: null = cudze; liczba = ilu jeszcze przypisanych (do „+N”).
  const mine = cfg ? mineOthers(ev, cfg, myId) : null;
  return {
    id: String(ev.id),
    title: ev.title,
    start: ev.startAt,
    end: ev.endAt,
    allDay: ev.allDay,
    classNames: [
      `cal-type-${ev.type}`,
      `cal-status-${ev.status}`,
      ev.deletedAt ? "cal-deleted" : "",
      isOverdue(ev, now) ? "cal-overdue" : "",
      // Technik jest u klienta: złota pulsująca poświata, żeby biuro widziało
      // to z drugiego końca ekranu (znika po „Zakończ” albo po odwołaniu).
      isRunning(ev) ? "cal-running" : "",
      // Kropka „twoje” na 9-px paskach mobilnego miesiąca (Calendar.css).
      mine != null ? "cal-mine" : "",
    ].filter(Boolean),
    // Usunięte nie do przesuwania; dla pozostałych NIE nadpisujemy — o DnD
    // decyduje globalne `editable` (uprawnienie edit), per-event true by je obeszło.
    // Klucz musi być NIEOBECNY: FullCalendar przepuszcza `editable: undefined` przez Boolean() → false.
    ...(ev.deletedAt ? { editable: false } : {}),
    // `wx` w danych zdarzenia (nie w domknięciu): pogoda dolatuje po wydarzeniach,
    // a FullCalendar odświeża treść kafelka dopiero, gdy zmienią się jego dane.
    // `mine` też w danych zdarzenia — FullCalendar recyklinguje DOM, więc gwiazdka
    // musi zależeć od danych, nie od domknięcia renderera.
    extendedProps: { ev, wx: wx ?? null, mine },
  };
}

/** CalendarEvent → pełny payload PUT (do punktowych zmian, np. statusu z menu). */
function toEventInput(ev: CalendarEvent, cfg: CalendarConfig): CalendarEventInput {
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
    orderId: ev.orderId,
    realizationId: ev.realizationId,
    // Dział MUSI iść w payloadzie: `parseInput` bez niego przyjmuje domyślne
    // `technical`, a `updateEvent` odrzuca zmianę działu (400) — bez tej linii
    // każda punktowa zmiana na wydarzeniu handlowym kończyła się błędem.
    department: cfg.department,
    // `technicianIds` jest w kontrakcie wymagane; dla działu handlowego backend
    // je ignoruje (liczą się `salespersonIds`), więc idzie pusta lista.
    technicianIds: [],
    ...assigneeIdsInput(assigneesOf(ev, cfg).map((t) => t.id), cfg),
    // Szansa i osoba kontaktowa: pominięte w PUT zostałyby wyczyszczone,
    // czyli zmiana statusu z menu zrywałaby powiązanie aktywności z szansą.
    ...(cfg.features.leadPicker ? { leadId: ev.leadId ?? null, contactId: ev.contactId ?? null } : {}),
    // Kafelek notatki musi zachować powiązanie z notatką przy każdym zapisie.
    ...(ev.noteId != null ? { noteId: ev.noteId } : {}),
  };
}

/** Stan menu kontekstowego: na wydarzeniu albo na pustym dniu/slocie. */
type CtxMenuState =
  | { kind: "event"; x: number; y: number; ev: CalendarEvent }
  | { kind: "slot"; x: number; y: number; startAt: string; endAt: string; allDay: boolean };

/** Podgląd wydarzenia (jeden klik) — zakotwiczony przy elemencie. */
/**
 * Pas dojazdu rysowany w siatce godzinowej na czas najechania na wydarzenie: od godziny
 * wyjazdu do początku wydarzenia, w kolumnie jego dnia. Współrzędne są w układzie okna
 * (`position: fixed`), bo siatka FullCalendara ma własne przewijanie.
 */
interface TravelBand {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Wyjazd przed początkiem widocznego zakresu — pas urwany u góry, etykieta pod linią. */
  clipped: boolean;
  label: string;
}

// ---------------------------------------------------------------------------
// Toasty (błędy + „Usunięto · Przywróć”)
// ---------------------------------------------------------------------------

export interface CalendarToast {
  id: number;
  kind: "error" | "info";
  message: ReactNode;
  action?: { label: string; icon?: typeof Undo2; onClick: () => void };
  /** ms; domyślnie 6 s dla błędów, 12 s dla info. */
  duration?: number;
}
export type CalendarNotify = (t: Omit<CalendarToast, "id">) => void;

/**
 * Treść wydarzenia w siatce: ikona typu + czas + tytuł (+ ✓ dla wykonanych).
 * Fabryka, nie stała — podpis pod kafelkiem pokazuje przypisanych z pola działu.
 */
const makeRenderEventContent = (cfg: CalendarConfig, myId: number | null) =>
  function renderEventContent(arg: EventContentArg) {
  const ev = arg.event.extendedProps.ev as CalendarEvent | undefined;
  const type = ev?.type ?? "biuro";
  const meta = EVENT_TYPE_META[type as CalendarEventType];
  const Icon = meta?.icon ?? Building2;
  const done = ev?.status === "done";
  const overdue = arg.event.classNames.includes("cal-overdue");
  // W wierszu „cały dzień” siatki godzinowej — układ kompaktowy jak w miesiącu.
  const isTimeGrid = arg.view.type.startsWith("timeGrid") && !arg.event.allDay;
  const isList = arg.view.type.startsWith("list");
  const mine = (arg.event.extendedProps.mine as number | null | undefined) ?? null;
  // Podpis przypisanych: ja pierwszy z dopiskiem „(Ty)”.
  const people = ev ? assigneesOf(ev, cfg) : [];
  const sub = [
    ev?.objectName,
    [...people.filter((t) => t.id === myId), ...people.filter((t) => t.id !== myId)]
      .map((t) => (t.id === myId ? `${techShort(t)} (Ty)` : techShort(t)))
      .join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
  // ★ w PRAWYM GÓRNYM rogu kafelka („+N ★”, licznik przed gwiazdką). W siatce
  // osobny element (tydzień/dzień: ostatni w pierwszym wierszu nagłówka, dosunięty
  // w prawo; miesiąc/cały dzień: ostatni element wiersza, za ikonkami dokumentów).
  // W liście zostaje przed tytułem, w środku spanu — nie rozbija siatki listy mobilnej.
  const mineMark = (withCount: boolean) =>
    mine != null ? (
      <span className="cal-mine-mark" role="img" aria-label={mineLabel(mine)} data-testid="cal-mine-mark">
        {withCount && mine > 0 && <span className="cal-mine-more">+{mine}</span>}
        <Star className="cal-mine-star" aria-hidden />
      </span>
    ) : null;
  const title = (inlineMine = false) => (
    <span className="cal-ev-title">
      {inlineMine && mineMark(true)}
      {arg.event.title}
    </span>
  );

  // Rozliczenie / protokół: w liście pełne pigułki, w siatce sama ikona z tooltipem
  // (kafelki bywają wąskie — tekst by się nie zmieścił).
  const protoKind = ev ? protocolBadgeKind(ev) : null;
  const realKind = ev ? realizationBadgeKind(ev) : null;
  /** Atrybuty pod stylowanie i testy E2E — na wrapperze treści (odświeżane z danymi). */
  const dataAttrs = {
    ...(ev?.billing ? { "data-billing": ev.billing } : {}),
    ...(protoKind ? { "data-protocol": protoKind } : {}),
    ...(realKind ? { "data-realization": realKind } : {}),
  };
  // Pogoda przychodzi osobnym batchem — siedzi w danych zdarzenia, więc kafelek
  // odświeża się sam, gdy prognoza dojedzie (FullCalendar recyklinguje DOM).
  const wx = (arg.event.extendedProps.wx as WeatherBrief | null | undefined) ?? null;
  const marks = ev ? (
    <>
      <BillingMark billing={ev.billing} className="cal-ev-mark" />
      <ProtocolMark event={ev} className="cal-ev-mark" />
      <QuoteMark event={ev} className="cal-ev-mark" />
      <RealizationMark event={ev} className="cal-ev-mark" />
      <WeatherMark brief={wx} compact className="cal-ev-weather" />
    </>
  ) : null;

  if (isList) {
    const status = ev ? EVENT_STATUS_META[ev.status] : null;
    return (
      <div className="cal-list-item" {...dataAttrs}>
        <Icon className="cal-ev-icon" aria-label={meta?.label} />
        {title(true)}
        {ev?.seriesId && <Repeat className="cal-ev-series" aria-label="Seria" />}
        {sub && <span className="cal-list-sub">{sub}</span>}
        {ev && (
          <span className="cal-list-badges">
            <WeatherMark brief={wx} className="cal-list-weather" />
            <BillingBadge billing={ev.billing} compact />
            <ProtocolBadge event={ev} compact />
            <QuoteBadge event={ev} compact />
            <RealizationBadge event={ev} compact />
          </span>
        )}
        {status && (
          <span className={cn("cal-list-status rounded-full px-2 py-0.5 text-[10px] font-semibold", status.badge)}>
            {status.label}
          </span>
        )}
      </div>
    );
  }
  if (isTimeGrid) {
    return (
      <div className="cal-ev" {...dataAttrs}>
        <div className="cal-ev-head">
          <Icon className="cal-ev-icon" aria-label={meta?.label} />
          {arg.timeText && <span className="cal-ev-time">{arg.timeText}</span>}
          {overdue && <AlertTriangle className="cal-ev-overdue" aria-label="Po terminie" />}
          {done && <Check className="cal-ev-check" aria-label="Wykonane" />}
          {marks}
          {mineMark(true)}
          {title()}
        </div>
        {sub && <div className="cal-ev-sub">{sub}</div>}
      </div>
    );
  }
  return (
    <div className="cal-ev" {...dataAttrs}>
      <Icon className="cal-ev-icon" aria-label={meta?.label} />
      {arg.timeText && <span className="cal-ev-time">{arg.timeText}</span>}
      {title()}
      {overdue && <AlertTriangle className="cal-ev-overdue" aria-label="Po terminie" />}
      {done && <Check className="cal-ev-check" aria-label="Wykonane" />}
      {marks}
      {mineMark(false)}
    </div>
  );
};

/** Czy fokus jest w polu edycyjnym (nie przechwytujemy skrótów). */
function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export interface CalendarPageProps {
  /** Konfiguracja działu — `TECHNICAL_CALENDAR` albo `SALES_CALENDAR`. */
  config: CalendarConfig;
}

/**
 * Jeden silnik kalendarza dla obu działów. Wszystko, co je różni (klucze
 * uprawnień i localStorage, lista typów, pole z przypisanymi, włączone funkcje),
 * przychodzi w `config` — patrz `@/lib/calendar-config`.
 */
export function CalendarPage({ config: cfg }: CalendarPageProps) {
  const { canEdit, isAdmin } = usePerms();
  const { user } = useAuth();
  const editable = cfg.editTabs.some((tab) => canEdit(tab));
  /** Dział handlowy: filtr szansy + przełącznik „Moje / Wszyscy”. */
  const isSales = cfg.department === "handlowy";
  const mySalespersonId = user?.salespersonId ?? null;
  const views = useMemo(() => viewsFor(cfg), [cfg]);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const calendarRef = useRef<FullCalendar>(null);
  /** Kontener siatki — po zmianie danych odświeżamy w nim dymki kafelków. */
  const gridRef = useRef<HTMLDivElement>(null);
  // Wariant mobilny musi nadążać za obrotem ekranu (i za zmianą szerokości okna
  // na desktopie) — stąd nasłuch `matchMedia`, a nie jednorazowy odczyt przy montowaniu.
  const [mobile, setMobile] = useState(isMobile);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setMobile(mq.matches);
    mq.addEventListener("change", on);
    on();
    return () => mq.removeEventListener("change", on);
  }, []);
  const [view, setView] = useState<ViewName>(
    () => readStoredView(cfg) ?? (mobile ? "listWeek" : "dayGridMonth")
  );
  const isBoard = view === "board";
  const isRoute = view === "route";
  /** Widok siatki FullCalendar — jedyny, w którym `calendarRef` jest zamontowany. */
  const isFc = !isBoard && !isRoute;
  const isFcRef = useRef(isFc);
  isFcRef.current = isFc;
  /** Data „kotwicy” — utrzymuje ciągłość nawigacji między siatką a Tablicą. */
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  /** Grupowanie kolumn Tablicy. */
  const [boardGroup, setBoardGroupState] = useState<BoardGroupBy>(() => readStoredBoardGroup(cfg));
  const setBoardGroup = (g: BoardGroupBy) => {
    setBoardGroupState(g);
    try {
      window.localStorage.setItem(storageKey(cfg, "boardGroup"), g);
    } catch {
      /* ignoruj */
    }
  };
  /** Sob./niedz. w siatce — domyślnie ukryte, stan „lepki” w localStorage. */
  const [weekends, setWeekendsState] = useState<boolean>(() => readStoredWeekends(cfg));
  const weekendsRef = useRef(weekends);
  weekendsRef.current = weekends;
  const setWeekends = useCallback(
    (on: boolean) => {
      setWeekendsState(on);
      storeWeekends(cfg, on);
    },
    [cfg]
  );
  const [title, setTitle] = useState("");
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);

  // Tablica: zakres = bieżący miesiąc kotwicy (FullCalendar jest wtedy odmontowany).
  useEffect(() => {
    if (!isBoard) return;
    const from = startOfMonth(anchorDate);
    const to = new Date(from.getFullYear(), from.getMonth() + 1, 1);
    setTitle(monthTitle(from));
    const f = toDateStr(from);
    const t = toDateStr(to);
    setRange((r) => (r && r.from === f && r.to === t ? r : { from: f, to: t }));
  }, [isBoard, anchorDate]);

  // Trasa: zakres = jeden dzień kotwicy (FullCalendar jest wtedy odmontowany).
  useEffect(() => {
    if (!isRoute) return;
    const from = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate());
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
    setTitle(
      new Intl.DateTimeFormat("pl-PL", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(from)
    );
    const f = toDateStr(from);
    const t = toDateStr(to);
    setRange((r) => (r && r.from === f && r.to === t ? r : { from: f, to: t }));
  }, [isRoute, anchorDate]);

  // --- Toasty + aria-live ---
  const [toasts, setToasts] = useState<CalendarToast[]>([]);
  const toastSeq = useRef(0);
  const dismissToast = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const notify = useCallback<CalendarNotify>((t) => {
    const id = ++toastSeq.current;
    setToasts((ts) => [...ts.slice(-2), { ...t, id }]);
    const ms = t.duration ?? (t.kind === "error" ? 7000 : 12000);
    window.setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), ms);
  }, []);
  const notifyError = useCallback(
    (err: unknown, fallback: string, retry?: () => void) =>
      notify({
        kind: "error",
        message: errMsg(err, fallback),
        action: retry ? { label: "Ponów", icon: RefreshCw, onClick: retry } : undefined,
      }),
    [notify]
  );
  const [announcement, setAnnouncement] = useState("");
  const announce = useCallback((msg: string) => {
    setAnnouncement("");
    window.setTimeout(() => setAnnouncement(msg), 30);
  }, []);

  // --- Filtry (zapamiętywane w localStorage) ---
  const stored = useMemo(() => readStoredFilters(cfg), [cfg]);
  const [typeFilter, setTypeFilter] = useState<Set<CalendarEventType>>(() => new Set(stored.types));
  const [assigneeFilter, setAssigneeFilter] = useState<Set<number>>(() => new Set(stored.technicianIds));
  const [statusFilter, setStatusFilter] = useState<Set<CalendarEventStatus>>(() => new Set(stored.statuses));
  const [billingFilter, setBillingFilter] = useState<Set<BillingFilterValue>>(() => new Set(stored.billings));
  const [protocolFilter, setProtocolFilter] = useState<ProtocolFilterValue>(() => stored.protocol);
  const [realizationFilter, setRealizationFilter] = useState<RealizationFilterValue>(() => stored.realization);
  /** Filtr „Utworzył” (po stronie klienta, jak status/rozliczenie). */
  const [createdByFilter, setCreatedByFilter] = useState<Set<number>>(() => new Set(stored.createdByIds));
  /**
   * Znane nazwy autorów (id → etykieta) — zbierane z każdego wczytania wydarzeń,
   * startowo z localStorage. Dzięki temu wybrany autor ma nazwę także w okresie,
   * w którym nic nie utworzył.
   */
  const [authorNames, setAuthorNames] = useState<Record<string, string>>(() => stored.createdByNames);
  const [assignees, setAssignees] = useState<AssigneeRef[]>([]);
  /** Filtr szansy sprzedaży (tylko dział handlowy). */
  const [leadFilter, setLeadFilter] = useState<LeadPickItem | null>(null);
  /**
   * „Moje / Wszyscy” (dział handlowy). „Moje” to po prostu filtr przypisanych
   * ustawiony na handlowca zalogowanego konta — backend i tak zawęża wierszowo.
   *
   * Zakres trzyma WSPÓLNY hook (`alfa.handlowy.scope`), a nie klucz per ekran:
   * handlowiec przełącza „Moje/Wszyscy” raz i to samo widzi na Pulpicie,
   * w Aktywnościach, na Leadach i w Kalendarzu (§5.11 planu).
   */
  const { scope, setScope: storeScope, hidden: scopeHidden, unlinked: scopeUnlinked } = useSalesScope();
  /**
   * „Twoje wydarzenie” (★ na kafelku): id konta w polu przypisanych działu.
   * Handlowiec bez wglądu w cały dział widzi wyłącznie swoje — gwiazdka byłaby
   * na każdym kafelku, więc wtedy (i dla konta niepowiązanego) nic nie oznaczamy.
   */
  const myId = isSales && scopeHidden ? null : myAssigneeId(user, cfg);
  /** Do dymka: „(Ty)” przy mnie na liście przypisanych. */
  const meTip = useMemo(() => (myId != null ? { field: cfg.assignees.field, id: myId } : null), [cfg, myId]);
  /** aria-label kafelka: „Twoje wydarzenie · …” na początku, gdy jestem przypisany. */
  const tileAria = useCallback(
    (ev: CalendarEvent) => {
      const m = mineOthers(ev, cfg, myId);
      return (m != null ? `${mineLabel(m)} · ` : "") + eventTipAria(ev);
    },
    [cfg, myId]
  );
  const setScope = useCallback(
    (next: SalesScope) => {
      storeScope(next);
      setAssigneeFilter(next === "mine" && mySalespersonId ? new Set([mySalespersonId]) : new Set());
    },
    [storeScope, mySalespersonId]
  );
  /** Start na „Moje”: jednorazowe domknięcie filtra po wczytaniu konta. */
  const scopeApplied = useRef(false);
  useEffect(() => {
    if (!isSales || !mySalespersonId || scopeApplied.current) return;
    scopeApplied.current = true;
    if (scope === "mine") setAssigneeFilter(new Set([mySalespersonId]));
  }, [isSales, mySalespersonId, scope]);
  const [filtersOpen, setFiltersOpen] = useState(false); // arkusz na mobile
  const activeFilterCount =
    (typeFilter.size > 0 ? 1 : 0) +
    (assigneeFilter.size > 0 ? 1 : 0) +
    (statusFilter.size > 0 ? 1 : 0) +
    (billingFilter.size > 0 ? 1 : 0) +
    (protocolFilter ? 1 : 0) +
    (realizationFilter ? 1 : 0) +
    (leadFilter ? 1 : 0) +
    (createdByFilter.size > 0 ? 1 : 0);
  const clearFilters = () => {
    setTypeFilter(new Set());
    setCreatedByFilter(new Set());
    setAssigneeFilter(new Set());
    setStatusFilter(new Set());
    setBillingFilter(new Set());
    setProtocolFilter("");
    setRealizationFilter("");
    setLeadFilter(null);
    if (isSales) setScope("all");
  };
  useEffect(() => {
    storeFilters(cfg, {
      types: Array.from(typeFilter),
      technicianIds: Array.from(assigneeFilter),
      statuses: Array.from(statusFilter),
      billings: Array.from(billingFilter),
      protocol: protocolFilter,
      realization: realizationFilter,
      createdByIds: Array.from(createdByFilter),
      createdByNames: Object.fromEntries(
        Array.from(createdByFilter)
          .filter((id) => authorNames[id] != null)
          .map((id) => [String(id), authorNames[id]])
      ),
    });
  }, [cfg, typeFilter, assigneeFilter, statusFilter, billingFilter, protocolFilter, realizationFilter, createdByFilter, authorNames]);

  useEffect(() => {
    let cancelled = false;
    cfg.assignees
      .load()
      .then((rows) => {
        if (!cancelled) setAssignees(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [cfg]);

  /** Przypisani na urlopie w bieżącym zakresie (badge w filtrze). */
  const [onLeave, setOnLeave] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!range) return;
    let cancelled = false;
    calendarApi
      .availability(range.from, range.to, cfg.department)
      .then((res) => {
        if (cancelled) return;
        const rows: CalendarAvailability[] = res.data ?? [];
        setOnLeave(new Set(rows.filter((t) => t.leaves.length > 0).map(availabilityAssigneeId)));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [range, cfg]);

  // --- Wydarzenia ---
  // Z API pobieramy z filtrem typu i techników; status filtrujemy po stronie
  // klienta — dzięki temu liczniki przy chipach statusów są zawsze pełne.
  const [allEvents, setAllEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadEvents = useCallback(async () => {
    if (!range) return;
    setLoading(true);
    try {
      const res = await calendarApi.getEvents({
        from: range.from,
        to: range.to,
        department: cfg.department,
        type: typeFilter.size ? Array.from(typeFilter) : undefined,
        ...assigneeQuery(Array.from(assigneeFilter), cfg),
        ...(leadFilter ? { leadId: leadFilter.id } : {}),
      });
      const rows = res.data || [];
      setAllEvents(rows);
      setAuthorNames((prev) => {
        let next: Record<string, string> | null = null;
        for (const e of rows) {
          if (e.createdBy == null || !e.createdByLabel || prev[e.createdBy] === e.createdByLabel) continue;
          next ??= { ...prev };
          next[e.createdBy] = e.createdByLabel;
        }
        return next ?? prev;
      });
      setLoadError(null);
    } catch (err) {
      setLoadError(errMsg(err, "Błąd wczytywania kalendarza"));
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }, [cfg, range, typeFilter, assigneeFilter, leadFilter]);

  const events = useMemo(() => {
    if (!statusFilter.size && !billingFilter.size && !protocolFilter && !realizationFilter && !createdByFilter.size)
      return allEvents;
    return allEvents.filter((e) => {
      if (statusFilter.size && !statusFilter.has(e.status)) return false;
      if (createdByFilter.size && !createdByFilter.has(e.createdBy ?? NO_AUTHOR_ID)) return false;
      if (billingFilter.size) {
        const b = billingFilterValue(e);
        if (b == null || !billingFilter.has(b)) return false;
      }
      if (protocolFilter === "with" && !e.protocol) return false;
      // „bez protokołu” = wykonane prace na obiekcie bez protokołu (badge „missing”).
      if (protocolFilter === "without" && protocolBadgeKind(e) !== "missing") return false;
      if (realizationFilter === "with" && !e.realization) return false;
      // „bez realizacji” = tylko typy objęte automatem (serwis/montaż/…).
      if (realizationFilter === "without" && (e.realization || !realizationApplies(e.type))) return false;
      return true;
    });
  }, [allEvents, statusFilter, billingFilter, protocolFilter, realizationFilter, createdByFilter]);
  /**
   * Opcje filtra „Utworzył”: autorzy wydarzeń w bieżącym zakresie z licznikami.
   * Wybrana osoba zostaje na liście (z zerem), nawet gdy w zakresie nic nie utworzyła.
   * Wydarzenia bez autora (`createdBy = NULL` — konto usunięte, stare dane) mają
   * osobną pozycję, tylko gdy występują albo są wybrane.
   */
  const createdByOptions = useMemo<CreatedByOption[]>(() => {
    const counts = new Map<number, number>();
    for (const e of allEvents) {
      if (e.deletedAt) continue;
      const id = e.createdBy ?? NO_AUTHOR_ID;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const id of createdByFilter) if (!counts.has(id)) counts.set(id, 0);
    const opts = Array.from(counts, ([id, count]) => ({
      id,
      count,
      label: authorLabel(id, authorNames),
      me: id !== NO_AUTHOR_ID && id === user?.id,
    }));
    return opts.sort(
      (a, b) =>
        Number(a.id === NO_AUTHOR_ID) - Number(b.id === NO_AUTHOR_ID) ||
        b.count - a.count ||
        a.label.localeCompare(b.label, "pl")
    );
  }, [allEvents, createdByFilter, authorNames, user?.id]);
  const statusCounts = useMemo(() => {
    const m: Record<CalendarEventStatus, number> = { planned: 0, confirmed: 0, done: 0, cancelled: 0 };
    for (const e of allEvents) if (!e.deletedAt) m[e.status] = (m[e.status] ?? 0) + 1;
    return m;
  }, [allEvents]);
  const billingCounts = useMemo(() => {
    const m: Record<BillingFilterValue, number> = { warranty: 0, free: 0, paid: 0, none: 0 };
    for (const e of allEvents) {
      if (e.deletedAt) continue;
      const b = billingFilterValue(e);
      if (b) m[b] += 1;
    }
    return m;
  }, [allEvents]);
  const protocolCounts = useMemo(() => {
    let withP = 0;
    let without = 0;
    for (const e of allEvents) {
      if (e.deletedAt) continue;
      if (e.protocol) withP += 1;
      else if (protocolBadgeKind(e) === "missing") without += 1;
    }
    return { with: withP, without };
  }, [allEvents]);
  const realizationCounts = useMemo(() => {
    let withR = 0;
    let without = 0;
    for (const e of allEvents) {
      if (e.deletedAt) continue;
      if (e.realization) withR += 1;
      else if (realizationApplies(e.type)) without += 1;
    }
    return { with: withR, without };
  }, [allEvents]);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  /**
   * Kalendarz „na żywo". `loadEvents` zmienia tożsamość przy KAŻDEJ zmianie filtrów
   * i zakresu, więc trzymamy go w ref — inaczej każde kliknięcie filtra zrywałoby
   * i otwierało na nowo połączenie SSE.
   */
  const loadEventsRef = useRef(loadEvents);
  loadEventsRef.current = loadEvents;

  useEffect(() => {
    let timer: number | null = null;
    /** Kilka zmian pod rząd (seria, „zapisz i zamknij") = jedno przeładowanie. */
    const refreshSoon = (announceIt: boolean) => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void loadEventsRef.current();
        // Tylko komunikat dla czytnika ekranu — bez toasta, żeby cudza zmiana
        // nie przykrywała ekranu osobie, która akurat coś wpisuje.
        if (announceIt) announce("Kalendarz zaktualizowany przez inną osobę");
      }, 300);
    };

    const unsubscribe = subscribeCalendarLive(
      (change) => {
        if (change.department !== cfg.department) return;
        // Pomijamy WYŁĄCZNIE własną kartę — ona odświeżyła się już po odpowiedzi API.
        // Po id użytkownika filtrować nie wolno: to wyciszyłoby drugie okno i telefon
        // tej samej osoby, czyli dokładnie te przypadki, dla których to powstało.
        if (change.actorClientId != null && change.actorClientId === CLIENT_ID) return;
        refreshSoon(true);
      },
      // Po wznowieniu strumienia dociągamy stan — zmiana zrobiona w przerwie
      // (np. technik wcisnął „Rozpocznij” w trakcie restartu backendu) inaczej
      // pokazywałaby się dopiero po odświeżeniu kalendarza.
      { department: cfg.department, onReconnect: () => refreshSoon(false) }
    );

    // Zapasowe odświeżenie po powrocie do karty: uśpiona karta bywa odcinana od
    // strumienia (proxy, oszczędzanie energii), a EventSource wznawia dopiero po chwili.
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshSoon(false);
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      if (timer != null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      unsubscribe();
    };
  }, [cfg.department, announce]);

  // --- Pogoda dla widocznych wydarzeń ---
  // Jeden batch na porcję nowych id (nie n zapytań na n kafelków). Kalendarz
  // renderuje się bez czekania — błąd batcha znaczy tylko „brak znaczników”.
  const [weather, setWeather] = useState<Record<number, WeatherBrief | null>>({});
  /**
   * Rejestr zapytań: id → { sygnatura, próby }. Kluczem stanu jest SYGNATURA, nie id —
   * po przesunięciu wydarzenia pytamy o nie ponownie, a stary brief znika od razu
   * (żeby nowy termin nie dostał pogody starego).
   */
  const weatherAskedRef = useRef<Map<number, WeatherAsk>>(new Map());
  /** Tik ponowienia — jeden wspólny timer, bez pętli (limit `WEATHER_MAX_TRIES` na sygnaturę). */
  const [weatherRetryTick, setWeatherRetryTick] = useState(0);
  const weatherTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleWeatherRetry = useCallback(() => {
    if (weatherTimerRef.current != null) return;
    weatherTimerRef.current = setTimeout(() => {
      weatherTimerRef.current = null;
      setWeatherRetryTick((n) => n + 1);
    }, WEATHER_RETRY_MS);
  }, []);
  useEffect(
    () => () => {
      if (weatherTimerRef.current != null) clearTimeout(weatherTimerRef.current);
      weatherTimerRef.current = null;
    },
    []
  );

  useEffect(() => {
    // Pogoda jest cechą działu technicznego (wyjazdy w teren) — w handlowym nie pytamy.
    if (!cfg.features.weather) return;
    const today = new Date();
    const asked = weatherAskedRef.current;
    const alive = new Set<number>();
    const ids: number[] = [];
    /** Wpisy w `weather`, które przestały opisywać swoje wydarzenie — do skasowania. */
    const stale: number[] = [];

    for (const e of allEvents) {
      alive.add(e.id);
      // Urlop / usunięte / poza oknem prognozy — pogody nie ma i mieć nie będzie.
      if (!weatherApplies(e, today)) {
        if (asked.delete(e.id)) stale.push(e.id);
        continue;
      }
      const sig = weatherSig(e);
      const cur = asked.get(e.id);
      if (!cur || cur.sig !== sig) {
        // Nowe wydarzenie albo zmieniony termin/miejsce — pytamy od nowa.
        asked.set(e.id, { sig, tries: 0, settled: false, inFlight: false });
        if (cur) stale.push(e.id);
        ids.push(e.id);
      } else if (!cur.settled && !cur.inFlight && cur.tries < WEATHER_MAX_TRIES) {
        ids.push(e.id); // poprzednia próba nie dała ostatecznej odpowiedzi
      }
    }
    // Wydarzenia, których nie ma już na liście (usunięte, poza zakresem/filtrem).
    for (const id of [...asked.keys()]) {
      if (!alive.has(id)) {
        asked.delete(id);
        stale.push(id);
      }
    }

    if (stale.length) {
      setWeather((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of stale) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
    if (!ids.length) return;

    const chunks: number[][] = [];
    for (let i = 0; i < ids.length; i += WEATHER_BATCH_MAX) {
      chunks.push(ids.slice(i, i + WEATHER_BATCH_MAX));
    }
    for (const chunk of chunks) {
      // Sygnatury z chwili wysyłki: odpowiedź na nieaktualną sygnaturę (wydarzenie
      // przeniesione w międzyczasie) jest w całości odrzucana.
      const sent = new Map<number, string>();
      for (const id of chunk) {
        const cur = asked.get(id);
        if (!cur) continue;
        cur.inFlight = true;
        cur.tries += 1;
        sent.set(id, cur.sig);
      }
      calendarApi
        .weather(chunk)
        .then((res) => {
          const items = res.data?.items ?? {};
          // Starszy backend nie zna `retry` — wtedy każda odpowiedź jest ostateczna.
          const retry = new Set(res.data?.retry ?? []);
          for (const [id, sig] of sent) {
            const cur = asked.get(id);
            if (!cur || cur.sig !== sig) continue;
            cur.inFlight = false;
            cur.settled = !retry.has(id);
          }
          setWeather((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const [key, brief] of Object.entries(items)) {
              const id = Number(key);
              if (retry.has(id)) continue; // wynik tymczasowy — nie zapisujemy „braku”
              if (asked.get(id)?.sig !== sent.get(id)) continue; // odpowiedź na stary termin
              next[id] = brief;
              changed = true;
            }
            return changed ? next : prev;
          });
          if (retry.size) scheduleWeatherRetry();
        })
        .catch(() => {
          // Endpointu jeszcze nie ma / offline — spróbujemy jeszcze raz (limit prób pilnuje `tries`).
          for (const [id, sig] of sent) {
            const cur = asked.get(id);
            if (cur && cur.sig === sig) cur.inFlight = false;
          }
          scheduleWeatherRetry();
        });
    }
  }, [cfg, allEvents, weatherRetryTick, scheduleWeatherRetry]);

  // Błąd ładowania → toast z „Ponów” (raz per błąd).
  const lastErrRef = useRef<string | null>(null);
  useEffect(() => {
    if (!loadError || lastErrRef.current === loadError) return;
    lastErrRef.current = loadError;
    notify({
      kind: "error",
      message: loadError,
      action: { label: "Ponów", icon: RefreshCw, onClick: () => void loadEvents() },
    });
  }, [loadError, notify, loadEvents]);
  useEffect(() => {
    if (!loadError) lastErrRef.current = null;
  }, [loadError]);

  const now = useMemo(() => new Date(), [events]); // eslint-disable-line react-hooks/exhaustive-deps
  // Widmo propozycji asystenta (karta / hover slotu): event tła + klasy konfliktów na siatce.
  const [assistantPreview, setAssistantPreview] = useState<AssistantPreview>(null);
  const fcEvents = useMemo(() => {
    const base = events.map((e) => toFcEvent(e, now, weather[e.id], cfg, myId));
    const g = assistantPreview;
    if (!g) return base;
    const conflict = new Set(g.conflictIds ?? []);
    if (conflict.size) {
      for (const ev of base) {
        if (conflict.has(Number(ev.id))) ev.classNames = [...(ev.classNames as string[]), "fc-event-conflict"];
      }
    }
    // Karta zmian: oryginał modyfikowanego wydarzenia wyciszony, poprzedni termin jako szare widmo.
    if (g.eventId != null) {
      for (const ev of base) {
        if (Number(ev.id) === g.eventId) ev.classNames = [...(ev.classNames as string[]), "fc-event-changing"];
      }
    }
    // Siatka godzinowa: event tła rozciągnięty na slot; miesiąc/lista: zwykły (nieedytowalny)
    // wpis z ramką przerywaną — FullCalendar nie rysuje timed background-eventów w dayGrid.
    const timeGrid = view.startsWith("timeGrid");
    if (g.before) {
      base.push({
        id: "assistant-ghost-before",
        title: `Było: ${g.title ?? ""}`.trim(),
        start: g.before.startAt,
        end: g.before.endAt,
        allDay: Boolean(g.before.allDay),
        display: timeGrid ? "background" : "block",
        classNames: ["fc-event-ghost-before"],
        editable: false,
        startEditable: false,
        durationEditable: false,
        overlap: true,
        extendedProps: { ghost: true },
      });
    }
    base.push({
      id: "assistant-ghost",
      title: g.type === "slot" ? "Wolny termin" : `${g.before ? "Nowy termin" : g.eventId != null ? "Podgląd" : "Propozycja"}: ${g.title ?? ""}`.trim(),
      start: g.startAt,
      end: g.endAt,
      allDay: Boolean(g.allDay),
      display: timeGrid ? "background" : "block",
      classNames: ["fc-event-ghost", g.type && g.type !== "slot" ? `cal-type-${g.type}` : ""].filter(Boolean),
      editable: false,
      startEditable: false,
      durationEditable: false,
      overlap: true,
      extendedProps: { ghost: true },
    });
    return base;
  }, [events, now, assistantPreview, view, weather, cfg, myId]);
  const visibleCount = useMemo(() => events.filter((e) => !e.deletedAt).length, [events]);
  /** Ile wydarzeń chowa 5-dniowy tydzień (start w sobotę/niedzielę). */
  const weekendHidden = useMemo(() => {
    if (weekends || !isFc) return 0;
    return events.filter((e) => !e.deletedAt && isWeekendDay(parseLocal(e.startAt))).length;
  }, [events, weekends, isFc]);

  // --- Dialog wydarzenia ---
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<CalendarDialogMode>("create");
  const [dialogEvent, setDialogEvent] = useState<CalendarEvent | null>(null);
  const [dialogPrefill, setDialogPrefill] = useState<CalendarEventPrefill | null>(null);
  const [dialogNonce, setDialogNonce] = useState(0);
  /**
   * Panel z prawej jest jedyną powłoką formularza w kalendarzu, więc jego stan trzymamy też
   * w refach: `openEvent` siedzi w zależnościach menu kontekstowego i `openEventById`, a
   * przebudowa tych callbacków przy każdym otwarciu panelu nic by nie dała.
   */
  const dialogOpenRef = useRef(false);
  dialogOpenRef.current = dialogOpen;
  const dialogModeRef = useRef<CalendarDialogMode>(dialogMode);
  dialogModeRef.current = dialogMode;
  const dialogEventRef = useRef<CalendarEvent | null>(dialogEvent);
  dialogEventRef.current = dialogEvent;
  /** Zgłaszane przez panel: brudny formularz albo niewysłany szkic notatki. */
  const dialogDirtyRef = useRef(false);
  /** Otwarcie odłożone do decyzji w pytaniu o porzucenie zmian. */
  const [pendingOpen, setPendingOpen] = useState<null | (() => void)>(null);
  /** Panel w edycji/tworzeniu przejmuje uwagę; w podglądzie kalendarz zostaje „na chodzie”. */
  const panelBusy = dialogOpen && dialogMode !== "view";

  /**
   * Podmiana zawartości panelu z niezapisanymi zmianami — pytamy, zamiast gubić po cichu.
   * Zwraca `true`, gdy otwarcie zostało odłożone; `next` otwiera już bez guarda, więc
   * potwierdzenie nie wraca do tego samego pytania.
   */
  const guardSwap = useCallback((next: () => void) => {
    if (!dialogOpenRef.current || !dialogDirtyRef.current) return false;
    setPendingOpen(() => next);
    return true;
  }, []);

  /** Otwarcie bez pytania o porzucenie zmian — dla ścieżek już sprawdzonych i po potwierdzeniu. */
  const doOpenCreate = useCallback((prefill?: CalendarEventPrefill) => {
    setDialogMode("create");
    setDialogEvent(null);
    setDialogPrefill(prefill ?? null);
    setDialogNonce((n) => n + 1);
    setDialogOpen(true);
  }, []);
  const openCreate = useCallback(
    (prefill?: CalendarEventPrefill) => {
      if (!editable) return;
      if (guardSwap(() => doOpenCreate(prefill))) return;
      doOpenCreate(prefill);
    },
    [editable, guardSwap, doOpenCreate]
  );

  // --- Drag&drop maila .msg z Outlooka na KONKRETNĄ komórkę kalendarza ---
  // Upuszczony mail nie zapisuje NICZEGO: backend tylko go czyta (POST /calendar/msg/parse),
  // a my otwieramy zwykły formularz tworzenia z gotowym tytułem i szkicem pierwszej notatki
  // (oryginalny plik jedzie jako jej załącznik). Reagujemy WYŁĄCZNIE na natywne przeciąganie
  // plików — wewnętrzny drag&drop kafelków FullCalendara (i `eventReceive`) ma zostać nietknięty.
  //
  // Celem jest KOMÓRKA pod kursorem, nie „gdzieś na kalendarzu”: dzień w miesiącu i w liście,
  // a w tygodniu/dniu kolumna dnia × slot godziny. Nasłuchy wiszą na wrapperze (przeżywają
  // przerysowania FullCalendara), ale cel liczymy przy każdym `dragover` z pozycji kursora.
  /** Trafiona komórka + wynikający z niej moment wydarzenia. */
  interface MsgDropTarget {
    /** Element, który podświetlamy (dzień, nagłówek dnia listy albo kolumna dnia). */
    cell: HTMLElement;
    /** Wiersz godziny w siatce godzinowej — podświetlany razem z kolumną (bez niego „komórki” nie widać). */
    lane: HTMLElement | null;
    date: string;
    /** „HH:MM” albo null dla całodniowego. */
    time: string | null;
  }
  const msgZoneRef = useRef<HTMLDivElement>(null);
  const msgCellRef = useRef<HTMLElement | null>(null);
  const msgLaneRef = useRef<HTMLElement | null>(null);
  /** Licznik enter/leave: bez niego podświetlenie gaśnie przy każdym dziecku pod kursorem. */
  const msgDragDepth = useRef(0);
  const [msgBusy, setMsgBusy] = useState(false);
  const hasFiles = (e: ReactDragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  /** Po rozszerzeniu, bo przy drag&drop z Outlooka przeglądarka daje pusty MIME albo octet-stream. */
  const isMsgFile = (f: File) => /\.msg$/i.test(f.name) || f.type === "application/vnd.ms-outlook";
  const isDayStr = (v: string | null | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

  /** Kolumna dnia pod kursorem — po X, gdy kursor jest nad tabelą slotów wspólną dla wszystkich dni. */
  const timedColAt = (x: number): HTMLElement | null => {
    const cols = msgZoneRef.current?.querySelectorAll<HTMLElement>(".fc-timegrid-col[data-date]") ?? [];
    for (const col of cols) {
      const r = col.getBoundingClientRect();
      if (r.width > 0 && x >= r.left && x < r.right) return col;
    }
    return null;
  };
  /** Wiersz godziny pod kursorem (`.fc-timegrid-slot-lane[data-time]`, czyli slot siatki). */
  const slotLaneAt = (y: number): HTMLElement | null => {
    const lanes = msgZoneRef.current?.querySelectorAll<HTMLElement>(".fc-timegrid-slot-lane[data-time]") ?? [];
    for (const lane of lanes) {
      const r = lane.getBoundingClientRect();
      if (r.height > 0 && y >= r.top && y < r.bottom) return lane;
    }
    return null;
  };

  /**
   * Komórka pod kursorem. Kolejność ma znaczenie: najpierw lista (wiersz wydarzenia należy
   * do nagłówka dnia wyżej), potem ciało siatki godzinowej (kolumna × slot), a na końcu
   * zwykła komórka dnia — tą samą ścieżką łapiemy pas „całodniowe” nad siatką godzinową.
   * Poza komórkami (nagłówki bez daty, Tablica, Trasa, marginesy) zwracamy null.
   */
  const msgDropTargetAt = (e: ReactDragEvent): MsgDropTarget | null => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el || !msgZoneRef.current?.contains(el)) return null;

    if (el.closest(".fc-list-table")) {
      const row = el.closest("tr");
      let day: Element | null = row?.classList.contains("fc-list-day") ? row : null;
      for (let prev = row?.previousElementSibling ?? null; !day && prev; prev = prev.previousElementSibling) {
        if (prev.classList.contains("fc-list-day")) day = prev;
      }
      const date = day?.getAttribute("data-date");
      return day && isDayStr(date) ? { cell: day as HTMLElement, lane: null, date, time: null } : null;
    }

    if (el.closest(".fc-timegrid-body")) {
      const col = el.closest<HTMLElement>(".fc-timegrid-col[data-date]") ?? timedColAt(e.clientX);
      const lane = slotLaneAt(e.clientY);
      const date = col?.getAttribute("data-date");
      const time = (lane?.getAttribute("data-time") ?? "").slice(0, 5);
      if (!col || !lane || !isDayStr(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
      return { cell: col, lane, date, time };
    }

    const dayCell = el.closest<HTMLElement>(".fc-daygrid-day[data-date]");
    const date = dayCell?.getAttribute("data-date");
    return dayCell && isDayStr(date) ? { cell: dayCell, lane: null, date, time: null } : null;
  };

  /** Komórka → wartości do formularza (całodniowe: bez `endAt`, dialog zrobi z tego jeden dzień). */
  const msgMomentOf = (t: MsgDropTarget): { startAt: string; endAt?: string; allDay: boolean } => {
    if (!t.time) return { startAt: t.date, allDay: true };
    const start = parseLocal(`${t.date}T${t.time}`);
    const end = new Date(start.getTime() + DEFAULT_DURATION_MIN * 60_000);
    return { startAt: toDateTimeStr(start), endAt: toDateTimeStr(end), allDay: false };
  };

  const clearMsgTarget = useCallback(() => {
    const cell = msgCellRef.current;
    if (cell) {
      cell.classList.remove("alfa-msg-drop-target");
      cell.removeAttribute("data-msg-drop-target");
      cell.removeAttribute("data-msg-drop-label");
    }
    msgCellRef.current = null;
    const lane = msgLaneRef.current;
    if (lane) {
      lane.classList.remove("alfa-msg-drop-lane");
      lane.removeAttribute("data-msg-drop-label");
    }
    msgLaneRef.current = null;
  }, []);
  // Podświetlenie żyje poza Reactem (elementy rysuje FullCalendar) — sprzątamy przy odmontowaniu.
  useEffect(() => clearMsgTarget, [clearMsgTarget]);

  const markMsgTarget = (t: MsgDropTarget) => {
    if (msgCellRef.current !== t.cell || msgLaneRef.current !== t.lane) clearMsgTarget();
    const label = t.time ? `Utwórz wydarzenie z maila · ${t.time}` : "Utwórz wydarzenie z maila · cały dzień";
    t.cell.classList.add("alfa-msg-drop-target");
    t.cell.setAttribute("data-msg-drop-target", "1");
    t.cell.setAttribute("data-msg-drop-label", label);
    msgCellRef.current = t.cell;
    if (t.lane) {
      t.lane.classList.add("alfa-msg-drop-lane");
      t.lane.setAttribute("data-msg-drop-label", label);
      msgLaneRef.current = t.lane;
    }
  };

  const onMsgDragEnter = (e: ReactDragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    msgDragDepth.current += 1;
  };
  const onMsgDragOver = (e: ReactDragEvent) => {
    if (!hasFiles(e)) return;
    // preventDefault jest konieczne, żeby przeglądarka w ogóle dopuściła upuszczenie;
    // brak celu sygnalizujemy kursorem „nie tutaj”, a sam drop wtedy nic nie zrobi.
    e.preventDefault();
    const t = msgDropTargetAt(e);
    if (!t) {
      clearMsgTarget();
      e.dataTransfer.dropEffect = "none";
      return;
    }
    e.dataTransfer.dropEffect = "copy";
    markMsgTarget(t);
  };
  const onMsgDragLeave = (e: ReactDragEvent) => {
    if (!hasFiles(e)) return;
    msgDragDepth.current = Math.max(0, msgDragDepth.current - 1);
    if (msgDragDepth.current === 0) clearMsgTarget();
  };
  const onMsgDrop = async (e: ReactDragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    msgDragDepth.current = 0;
    // Cel czytamy PRZED sprzątaniem i PRZED await — potem nie ma już ani kursora, ani klas.
    const target = msgDropTargetAt(e);
    clearMsgTarget();
    if (!target) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    const msg = files.find(isMsgFile);
    if (!msg) {
      notify({ kind: "error", message: "Obsługiwane są tylko pliki .msg z Outlooka" });
      return;
    }
    const when = msgMomentOf(target);
    setMsgBusy(true);
    try {
      const res = await calendarApi.parseMsg(msg, cfg.department);
      const parsed = res.data;
      if (!parsed) throw new Error("Pusta odpowiedź serwera");
      // Załączniki notatki mają twardszy limit niż sama trasa czytająca mail —
      // wtedy zostaje treść (najważniejsza), a o braku oryginału mówimy wprost.
      const tooBigForNote = msg.size > CALENDAR_ATTACHMENT_MAX_SIZE;
      if (tooBigForNote) {
        notify({
          kind: "info",
          message: "Mail przekracza 5 MB — treść trafi do notatki, ale oryginalny plik nie zostanie dołączony.",
        });
      }
      openCreate({
        ...when,
        title: parsed.suggestedTitle,
        // `noteText` to samo body — nagłówek jedzie w `mail` i zapisze się w polach notatki.
        noteDraft: {
          text: parsed.noteText,
          files: tooBigForNote ? [] : [msg],
          mail: parsed.mail,
          // Bez oryginalnego .msg nie ma z czego wypakowywać — chipy też odpadają.
          attachmentsMeta: tooBigForNote ? [] : (parsed.parsed.attachmentsMeta ?? []),
        },
        objectSuggestions: parsed.objectSuggestions,
      });
    } catch (err) {
      notifyError(err, "Nie udało się odczytać pliku .msg");
    } finally {
      setMsgBusy(false);
    }
  };
  /** Strefa aktywna tylko przy prawie edycji — bez niego nie ma czego tworzyć. */
  const msgDropProps = editable
    ? { onDragEnter: onMsgDragEnter, onDragOver: onMsgDragOver, onDragLeave: onMsgDragLeave, onDrop: onMsgDrop }
    : {};

  /** Jak `doOpenCreate`, tylko dla istniejącego wydarzenia — tryb przychodzi już rozstrzygnięty. */
  const doOpenEvent = useCallback((ev: CalendarEvent, mode: CalendarDialogMode) => {
    setDialogMode(mode);
    setDialogEvent(ev);
    setDialogPrefill(null);
    setDialogNonce((n) => n + 1);
    setDialogOpen(true);
  }, []);
  /**
   * Wejście w wydarzenie: domyślnie podgląd, edycja tylko gdy naprawdę wolno ją tknąć.
   * Powtórny klik w wydarzenie już otwarte w podglądzie zamyka panel (w edycji nie rusza nic).
   */
  const openEvent = useCallback(
    (ev: CalendarEvent, mode: CalendarDialogMode = "view") => {
      const m = mode === "edit" && editable && !ev.deletedAt ? "edit" : "view";
      if (
        dialogOpenRef.current &&
        dialogModeRef.current === "view" &&
        dialogEventRef.current?.id === ev.id &&
        m === "view"
      ) {
        // Szkic notatki w podglądzie też jest „niezapisany” — pytamy tak samo jak przy podmianie.
        if (guardSwap(() => setDialogOpen(false))) return;
        setDialogOpen(false);
        return;
      }
      if (guardSwap(() => doOpenEvent(ev, m))) return;
      doOpenEvent(ev, m);
    },
    [editable, guardSwap, doOpenEvent]
  );

  /** Przejście do daty: w siatce przez API FullCalendar, w Tablicy przez kotwicę miesiąca. */
  const gotoDateRef = useRef<(date: string) => void>(() => {});
  gotoDateRef.current = (date) => {
    if (isBoard) setAnchorDate(startOfMonth(new Date(`${date}T00:00`)));
    else if (isRoute) setAnchorDate(new Date(`${date}T00:00`));
    else calendarRef.current?.getApi().gotoDate(date);
  };

  /** Otwiera wydarzenie po ID (świeże dane z API) i przewija kalendarz do jego daty. */
  const openEventById = useCallback(
    async (id: number, gotoDate = true) => {
      try {
        const res = await calendarApi.getEvent(id);
        if (!res.data) return;
        if (gotoDate) gotoDateRef.current(res.data.startAt.slice(0, 10));
        openEvent(res.data);
      } catch (err) {
        notifyError(err, "Nie znaleziono wydarzenia");
      }
    },
    [openEvent, notifyError]
  );

  // --- Query params: ?event=ID&date=YYYY-MM-DD (linki z karty obiektu) ---
  const paramsHandled = useRef(false);
  useEffect(() => {
    if (paramsHandled.current) return;
    const ev = searchParams.get("event");
    const date = searchParams.get("date");
    if (!ev && !date) return;
    // Poczekaj aż FullCalendar się zamontuje. Flagę ustawiamy dopiero w
    // callbacku — w StrictMode (dev) efekt odpala się dwukrotnie i cleanup
    // kasuje pierwszy timeout; wcześniejsze ustawienie flagi gubiło otwarcie.
    const t = window.setTimeout(() => {
      paramsHandled.current = true;
      if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        gotoDateRef.current(date);
      }
      if (ev && /^\d+$/.test(ev)) void openEventById(Number(ev), !date);
      setSearchParams({}, { replace: true });
    }, 0);
    return () => window.clearTimeout(t);
  }, [searchParams, setSearchParams, openEventById]);

  /**
   * Świeżość panelu w podglądzie: po przeładowaniu listy (status z menu, SSE, zapis gdzie
   * indziej) panel pokazuje aktualny obiekt. Czytamy z `allEvents`, bo lista po filtrach
   * zgubiłaby wydarzenie przy zawężeniu widoku. Znikniętego wydarzenia nie zamykamy:
   * równie dobrze mogło wyjść poza zakres dat, a po usunięciu panel zamyka i tak sam
   * dialog. W edycji nie dotykamy nic — podmiana propa `event` przeładowałaby formularz
   * razem z wpisywanymi zmianami.
   *
   * Porównanie po WARTOŚCI, nie po referencji: `onNotesChanged` przepisuje wydarzenie na
   * liście przy każdym odczycie notatek, a nowa referencja wracająca do panelu wywołałaby
   * kolejny odczyt — i tak w kółko.
   */
  useEffect(() => {
    if (!dialogOpen || dialogMode !== "view" || !dialogEvent) return;
    const fresh = allEvents.find((e) => e.id === dialogEvent.id);
    if (!fresh || fresh === dialogEvent) return;
    if (JSON.stringify(fresh) === JSON.stringify(dialogEvent)) return;
    setDialogEvent(fresh);
  }, [allEvents, dialogOpen, dialogMode, dialogEvent]);

  // --- Menu kontekstowe (prawy przycisk) ---
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);
  const closeCtxMenu = useCallback(() => setCtxMenu(null), []);
  const [deleteTarget, setDeleteTarget] = useState<CalendarEvent | null>(null);
  /** Wydarzenie w oknie „Przenieś…” — zmiana terminu bez przeciągania (dotyk). */
  const [moveTarget, setMoveTarget] = useState<CalendarEvent | null>(null);

  /**
   * Najświeższe wydarzenia po id. FullCalendar recyklinguje elementy DOM (eventDidMount
   * nie powtarza się po zapisie), więc listenery i handlery muszą sięgać po aktualny
   * obiekt zamiast po ten domknięty w `extendedProps` przy montowaniu.
   */
  const eventsByIdRef = useRef<Map<number, CalendarEvent>>(new Map());
  eventsByIdRef.current = useMemo(() => new Map(allEvents.map((e) => [e.id, e])), [allEvents]);
  const freshEvent = useCallback((fcEvent: { id: string; extendedProps: Record<string, unknown> }) => {
    const fallback = fcEvent.extendedProps.ev as CalendarEvent | undefined;
    return eventsByIdRef.current.get(Number(fcEvent.id)) ?? fallback;
  }, []);

  /** Prawy klik / dwuklik na wydarzeniu — listenery natywne podpinane w eventDidMount. */
  const eventCtxRef = useRef<(ev: CalendarEvent, e: MouseEvent) => void>(() => {});
  eventCtxRef.current = (ev, e) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ kind: "event", x: e.clientX, y: e.clientY, ev });
  };
  const eventDblRef = useRef<(ev: CalendarEvent) => void>(() => {});
  eventDblRef.current = (ev) => openEvent(ev, "edit");
  /**
   * Długie przytrzymanie na kafelku = prawy przycisk myszy. Na dotyku `contextmenu`
   * bywa w ogóle nieodpalane (iOS Safari), a dwuklik to zoom — bez tego całe menu
   * (status, „Przenieś…”, duplikat, usuń) jest na telefonie niedostępne.
   */
  const eventLongPressRef = useRef<(ev: CalendarEvent, x: number, y: number) => void>(() => {});
  eventLongPressRef.current = (ev, x, y) => setCtxMenu({ kind: "event", x, y, ev });
  /** Ustawiane na czas długiego przytrzymania — tłumi klik otwierający panel. */
  const longPressRef = useRef(false);
  type ElWithHandlers = HTMLElement & {
    _alfaCtx?: (e: MouseEvent) => void;
    _alfaDbl?: (e: MouseEvent) => void;
    _alfaOver?: () => void;
    _alfaOut?: () => void;
    _alfaTouchStart?: (e: TouchEvent) => void;
    _alfaTouchMove?: (e: TouchEvent) => void;
    _alfaTouchEnd?: () => void;
  };
  /**
   * Dojazd per obiekt pod dymki w siatce. Dymki są atrybutami DOM (budowane synchronicznie),
   * więc dane muszą być pod ręką zawczasu — stąd jeden strzał na obiekt, nie na wydarzenie.
   * Backend odpowiada z cache'u, a wyniki wstępne (`pending`) odpytujemy jeszcze raz przy
   * kolejnym odświeżeniu listy wydarzeń.
   */
  const [travelByObject, setTravelByObject] = useState<Map<number, CompanyTravel>>(new Map());
  const travelAskedRef = useRef(new Set<number>());
  useEffect(() => {
    if (!cfg.features.weather) return; // dojazd i pogoda = ta sama, terenowa część kalendarza
    const ids = [
      ...new Set(
        events
          .filter((e) => e.type !== "urlop" && !isNoteEvent(e.type) && e.objectId && !travelAskedRef.current.has(e.objectId))
          .map((e) => e.objectId as number)
      ),
    ];
    if (ids.length === 0) return;
    let cancelled = false;
    for (const id of ids) travelAskedRef.current.add(id);
    void (async () => {
      // Jedno zapytanie na cały widok zamiast kilkudziesięciu równoległych; backend i tak
      // odpowiada z cache'u, a trasy, których jeszcze nie policzył, dolicza w tle.
      const list = await getCompanyTravelBatch(ids);
      if (cancelled) return;
      if (list.length === 0) {
        // Nic nie wróciło (błąd / starszy backend) — nie zostawiamy id jako zapytanych,
        // inaczej dojazd nie pojawiłby się już nigdy w tej sesji.
        for (const id of ids) travelAskedRef.current.delete(id);
        return;
      }
      const fresh = new Map<number, CompanyTravel>();
      for (const t of list) {
        if (t.pending) travelAskedRef.current.delete(t.objectId); // dolicza się w tle — spytamy ponownie
        if (t.error || t.km == null) continue;
        fresh.set(t.objectId, t);
      }
      if (fresh.size > 0) setTravelByObject((m) => new Map([...m, ...fresh]));
    })();
    return () => {
      cancelled = true;
    };
  }, [cfg, events]);

  /** Dojazd wydarzenia: pełna linia do dymka i skrót na kafelek. */
  const travelCtx = useCallback(
    (ev: CalendarEvent) => ({
      travel: ev.objectId ? (travelByObject.get(ev.objectId) ?? null) : null,
      ctx: { startAt: ev.startAt, allDay: ev.allDay },
    }),
    [travelByObject]
  );
  const departureFor = useCallback(
    (ev: CalendarEvent) => {
      const { travel, ctx } = travelCtx(ev);
      return departureLine(travel, ctx);
    },
    [travelCtx]
  );

  /** Pas dojazdu pod kursorem (tylko widoki z osią godzin). */
  const [band, setBand] = useState<TravelBand | null>(null);
  const travelRef = useRef(travelByObject);
  travelRef.current = travelByObject;
  const bandRef = useRef<(ev: CalendarEvent, el: HTMLElement) => void>(() => {});
  bandRef.current = (ev, el) => {
    // Sam kafelek daje skalę: jego wysokość to czas trwania wydarzenia, więc godzinę
    // wyjazdu odkładamy w pikselach bez sięgania do wewnętrznych wymiarów FullCalendara.
    const body = el.closest(".fc-timegrid-body") as HTMLElement | null;
    if (!body || ev.allDay) return;
    const travel = ev.objectId ? (travelRef.current.get(ev.objectId) ?? null) : null;
    const dep = departureAt(travel, { startAt: ev.startAt, allDay: ev.allDay });
    if (!dep || travel?.minutes == null) return;
    const minutes = (parseLocal(ev.endAt).getTime() - parseLocal(ev.startAt).getTime()) / 60_000;
    const r = el.getBoundingClientRect();
    if (minutes <= 0 || r.height <= 0) return;
    const col = (el.closest(".fc-timegrid-col") as HTMLElement | null) ?? el;
    const cr = col.getBoundingClientRect();
    // Przycinamy do widocznej części siatki (scroller), a nie do całej tabeli — inaczej pas
    // wychodzi na nagłówki dni, gdy wyjazd wypada przed początkiem widocznego zakresu godzin.
    const scroller = (el.closest(".fc-scroller") as HTMLElement | null) ?? body;
    const limit = scroller.getBoundingClientRect().top;
    const rawTop = r.top - travel.minutes * (r.height / minutes);
    const top = Math.max(limit, rawTop);
    const clipped = rawTop < limit - 0.5;
    setBand({
      left: cr.left,
      top,
      width: cr.width,
      height: Math.max(2, r.top - top),
      clipped,
      label: `${clipped ? "↑ " : ""}wyjazd ${dep.time}${dep.dayBefore ? " (dzień wcześniej)" : ""}`,
    });
  };
  const hideBand = useCallback(() => setBand(null), []);

  // Pas znika, gdy siatka się przewinie albo na wierzchu jest podgląd/menu/dialog.
  useEffect(() => {
    if (!band) return;
    window.addEventListener("scroll", hideBand, true);
    window.addEventListener("resize", hideBand);
    return () => {
      window.removeEventListener("scroll", hideBand, true);
      window.removeEventListener("resize", hideBand);
    };
  }, [band, hideBand]);

  /**
   * Podświetlenie „ten sam obiekt” w widoku Lista: hover na wierszu podbija wszystkie
   * wydarzenia tego samego obiektu, a otwarty panel wydarzenia trzyma je podświetlone
   * na stałe. Klasy przełączamy po DOM — hover nie może przerysowywać kalendarza.
   */
  const hoverObjectRef = useRef<number | null>(null);
  const pinnedObjectId = dialogOpen ? (dialogEvent?.objectId ?? null) : null;
  const pinnedObjectRef = useRef<number | null>(null);
  pinnedObjectRef.current = pinnedObjectId;
  const syncObjectHighlight = useCallback(() => {
    const root = gridRef.current;
    if (!root) return;
    const hover = hoverObjectRef.current;
    const pinned = pinnedObjectRef.current;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-alfa-object]"))) {
      const id = Number(el.dataset.alfaObject);
      el.classList.toggle("cal-same-object", hover != null && id === hover);
      el.classList.toggle("cal-same-object-pinned", pinned != null && id === pinned);
    }
  }, []);

  const handleEventDidMount = useCallback((arg: EventMountArg) => {
    const el = arg.el as ElWithHandlers;
    const ev = arg.event.extendedProps.ev as CalendarEvent | undefined;
    const ctx = (e: MouseEvent) => {
      const cur = freshEvent(arg.event);
      if (cur) eventCtxRef.current(cur, e);
    };
    const dbl = (e: MouseEvent) => {
      e.preventDefault();
      const cur = freshEvent(arg.event);
      if (cur) eventDblRef.current(cur);
    };
    const over = () => {
      const cur = freshEvent(arg.event);
      if (cur) bandRef.current(cur, el);
      // Tylko lista — w siatce wiersze tego samego obiektu nie stoją obok siebie.
      if (el.classList.contains("fc-list-event")) {
        hoverObjectRef.current = cur?.objectId ?? null;
        syncObjectHighlight();
      }
    };
    const out = () => {
      setBand(null);
      if (hoverObjectRef.current != null) {
        hoverObjectRef.current = null;
        syncObjectHighlight();
      }
    };
    // Długie przytrzymanie (500 ms, bez przesunięcia palca) — menu wydarzenia.
    // Wyprzedza własny long-press FullCalendara (1000 ms) uruchamiający przeciąganie.
    let lpTimer = 0;
    let lpX = 0;
    let lpY = 0;
    const cancelLp = () => {
      if (lpTimer) {
        window.clearTimeout(lpTimer);
        lpTimer = 0;
      }
    };
    const touchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return cancelLp();
      lpX = e.touches[0].clientX;
      lpY = e.touches[0].clientY;
      cancelLp();
      lpTimer = window.setTimeout(() => {
        lpTimer = 0;
        const cur = freshEvent(arg.event);
        if (!cur) return;
        longPressRef.current = true;
        // Klik po puszczeniu palca otwierałby panel — flagę zdejmujemy dopiero
        // po turze zdarzeń, gdy syntetyczny `click` już przeleciał.
        window.setTimeout(() => {
          longPressRef.current = false;
        }, 700);
        eventLongPressRef.current(cur, lpX, lpY);
      }, 500);
    };
    const touchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      if (Math.abs(t.clientX - lpX) > 10 || Math.abs(t.clientY - lpY) > 10) cancelLp();
    };
    const touchEnd = () => cancelLp();
    el._alfaCtx = ctx;
    el._alfaDbl = dbl;
    el._alfaOver = over;
    el._alfaOut = out;
    el._alfaTouchStart = touchStart;
    el._alfaTouchMove = touchMove;
    el._alfaTouchEnd = touchEnd;
    el.addEventListener("contextmenu", ctx);
    el.addEventListener("dblclick", dbl);
    el.addEventListener("mouseenter", over);
    el.addEventListener("mouseleave", out);
    el.addEventListener("touchstart", touchStart, { passive: true });
    el.addEventListener("touchmove", touchMove, { passive: true });
    el.addEventListener("touchend", touchEnd, { passive: true });
    el.addEventListener("touchcancel", touchEnd, { passive: true });
    // Własny dymek zamiast natywnego `title`: kafelki bywają wąskie, więc dymek
    // pokazuje pełny tytuł z kropką typu, termin z czasem trwania, obiekt,
    // techników i stan (status/rozliczenie/protokół/realizacja) jako pigułki.
    // Elementy FullCalendara powstają imperatywnie → atrybuty `data-tip*`,
    // obsługiwane przez delegowany listener z `components/ui/tooltip`.
    if (ev) {
      el.dataset.alfaEv = String(ev.id);
      applyTip(el, withAuthorRow(eventTipData(ev, { compactDate: true, departure: departureFor(ev), me: meTip }), ev));
      el.setAttribute("aria-label", tileAria(ev));
    }
    // Klasy od razu przy montowaniu — inaczej przewijanie tygodni przy otwartym
    // podglądzie dokładałoby wiersze bez podświetlenia.
    const objectId = ev?.objectId ?? null;
    if (objectId != null) {
      el.dataset.alfaObject = String(objectId);
      el.classList.toggle("cal-same-object", hoverObjectRef.current === objectId);
      el.classList.toggle("cal-same-object-pinned", pinnedObjectRef.current === objectId);
    } else if (el.dataset.alfaObject != null) {
      delete el.dataset.alfaObject;
      el.classList.remove("cal-same-object", "cal-same-object-pinned");
    }
  }, [freshEvent, departureFor, syncObjectHighlight, meTip, tileAria]);

  /**
   * FullCalendar recyklinguje kafelki (eventDidMount nie powtarza się po zapisie),
   * więc po każdej zmianie danych odświeżamy treść dymka na żyjących elementach.
   */
  useEffect(() => {
    const root = gridRef.current;
    if (!root) return;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-alfa-ev]"))) {
      const ev = eventsByIdRef.current.get(Number(el.dataset.alfaEv));
      if (!ev) continue;
      applyTip(el, withAuthorRow(eventTipData(ev, { compactDate: true, departure: departureFor(ev), me: meTip }), ev));
      el.setAttribute("aria-label", tileAria(ev));
      // Obiekt wydarzenia mógł się zmienić przy edycji — atrybut musi za tym nadążyć.
      if (ev.objectId != null) el.dataset.alfaObject = String(ev.objectId);
      else if (el.dataset.alfaObject != null) {
        delete el.dataset.alfaObject;
        el.classList.remove("cal-same-object", "cal-same-object-pinned");
      }
    }
  }, [allEvents, departureFor, meTip, tileAria]);

  // Otwarcie panelu albo zmiana widoku zabiera mysz z wiersza bez `mouseleave`
  // — hover czyścimy sami.
  useEffect(() => {
    hoverObjectRef.current = null;
  }, [pinnedObjectId, view]);

  useEffect(() => {
    syncObjectHighlight();
  }, [pinnedObjectId, allEvents, view, syncObjectHighlight]);

  /**
   * Dymki milkną, gdy na wierzchu jest coś ważniejszego: menu kontekstowe, formularz
   * w panelu albo potwierdzenie usunięcia. Panel w podglądzie ich nie blokuje — kalendarz
   * obok zostaje w pełni używalny.
   */
  useEffect(() => {
    const busy = !!ctxMenu || panelBusy || !!deleteTarget;
    blockTooltips("calendar-overlay", busy);
    return () => blockTooltips("calendar-overlay", false);
  }, [ctxMenu, panelBusy, deleteTarget]);
  const handleEventWillUnmount = useCallback((arg: EventMountArg) => {
    const el = arg.el as ElWithHandlers;
    if (el._alfaCtx) el.removeEventListener("contextmenu", el._alfaCtx);
    if (el._alfaDbl) el.removeEventListener("dblclick", el._alfaDbl);
    if (el._alfaOver) el.removeEventListener("mouseenter", el._alfaOver);
    if (el._alfaOut) el.removeEventListener("mouseleave", el._alfaOut);
    if (el._alfaTouchStart) el.removeEventListener("touchstart", el._alfaTouchStart);
    if (el._alfaTouchMove) el.removeEventListener("touchmove", el._alfaTouchMove);
    if (el._alfaTouchEnd) {
      el.removeEventListener("touchend", el._alfaTouchEnd);
      el.removeEventListener("touchcancel", el._alfaTouchEnd);
    }
  }, []);

  /**
   * Prawy klik na pustym dniu / slocie: dzień z `[data-date]` (dayGrid, kolumna
   * timeGrid, wiersz all-day), godzina z lane `.fc-timegrid-slot[data-time]`
   * pod kursorem (elementsFromPoint).
   */
  const handleGridContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest(".fc-event")) return; // obsługuje listener z eventDidMount
    if (!editable) return;
    const stack = document.elementsFromPoint(e.clientX, e.clientY);
    const dayEl = stack.find((n) => (n as HTMLElement).dataset?.date) as HTMLElement | undefined;
    const date = dayEl?.dataset.date;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const slotEl = stack.find(
      (n) => n.classList.contains("fc-timegrid-slot") && (n as HTMLElement).dataset.time
    ) as HTMLElement | undefined;
    const time = slotEl?.dataset.time; // "HH:MM:SS"
    e.preventDefault();
    if (time && !dayEl?.closest(".fc-daygrid-body")) {
      const start = new Date(`${date}T${time.slice(0, 5)}`);
      const end = new Date(start);
      end.setHours(end.getHours() + 1);
      setCtxMenu({
        kind: "slot",
        x: e.clientX,
        y: e.clientY,
        allDay: false,
        startAt: toDateTimeStr(start),
        endAt: toDateTimeStr(end),
      });
      return;
    }
    const next = new Date(`${date}T00:00`);
    next.setDate(next.getDate() + 1);
    setCtxMenu({
      kind: "slot",
      x: e.clientX,
      y: e.clientY,
      allDay: true,
      startAt: date,
      endAt: toDateStr(next),
    });
  };

  /** Zmiana statusu z menu (PUT z pełnym payloadem, scope=this dla serii). */
  const setStatus = async (ev: CalendarEvent, status: CalendarEventStatus) => {
    try {
      await calendarApi.update(ev.id, { ...toEventInput(ev, cfg), status }, ev.seriesId ? "this" : undefined);
      announce(`Status „${ev.title}”: ${EVENT_STATUS_META[status].label}`);
      await loadEvents();
    } catch (err) {
      notifyError(err, "Nie udało się zmienić statusu", () => void setStatus(ev, status));
    }
  };

  /**
   * Tablica wg przypisanych: drop karty z kolumny `from` do `target` → zamiana TEJ
   * osoby na docelową (reszta przypisanych zostaje). Z „Bez …” = dopisanie, do
   * „Bez …” = zdjęcie tej osoby. Ten sam PUT z pełnym payloadem co zmiana statusu.
   */
  const reassignOnBoard = async (ev: CalendarEvent, target: string, from: string) => {
    if (isNoteEvent(ev.type)) return;
    const current = assigneesOf(ev, cfg).map((a) => a.id);
    const fromId = boardAssigneeIdOf(from);
    const toId = boardAssigneeIdOf(target);
    if (toId != null && current.includes(toId)) return;
    const next = current.filter((id) => id !== fromId);
    if (toId != null) next.push(toId);
    if (target === BOARD_NO_ASSIGNEE_KEY && next.length === current.length) return;
    if (ev.type === "urlop" && next.length === 0) {
      notify({ kind: "error", message: cfg.assignees.labels.leave });
      return;
    }
    try {
      await calendarApi.update(
        ev.id,
        { ...toEventInput(ev, cfg), ...assigneeIdsInput(next, cfg) },
        ev.seriesId ? "this" : undefined
      );
      const toName = assignees.find((a) => a.id === toId);
      announce(
        toId == null
          ? `„${ev.title}”: zdjęto przypisanie`
          : `„${ev.title}”: ${cfg.assignees.labels.one.toLowerCase()} ${toName ? `${toName.firstName} ${toName.lastName}` : ""}`.trim()
      );
      await loadEvents();
    } catch (err) {
      notifyError(err, `Nie udało się zmienić przypisania (${cfg.assignees.labels.one.toLowerCase()})`);
    }
  };

  /** Tablica: drop karty do kolumny → zmiana statusu, typu albo przypisanego (zależnie od grupowania). */
  const handleBoardMove = async (ev: CalendarEvent, target: string, from: string) => {
    if (!editable || ev.deletedAt) return;
    if (boardGroup === "assignee") {
      await reassignOnBoard(ev, target, from);
      return;
    }
    if (boardGroup === "status") {
      await setStatus(ev, target as CalendarEventStatus);
      return;
    }
    // Typu `notatka` nie da się nadać ani zdjąć — kafelek zawsze wskazuje notatkę.
    if (isNoteEvent(target) || isNoteEvent(ev.type)) {
      notify({
        kind: "error",
        message: "Kafelka notatki nie da się zmienić na inny typ (ani odwrotnie).",
      });
      return;
    }
    try {
      await calendarApi.update(
        ev.id,
        { ...toEventInput(ev, cfg), type: target as CalendarEventType },
        ev.seriesId ? "this" : undefined
      );
      announce(`Typ „${ev.title}”: ${EVENT_TYPE_META[target as CalendarEventType].label}`);
      await loadEvents();
    } catch (err) {
      notifyError(err, "Nie udało się zmienić typu");
    }
  };

  /** Prawy klik na karcie Tablicy — to samo menu co na siatce. */
  const handleBoardContextMenu = (ev: CalendarEvent, e: ReactMouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ kind: "event", x: e.clientX, y: e.clientY, ev });
  };

  /** Duplikat: dialog „Nowe wydarzenie” z danymi źródła (bez id, serii i statusu). */
  const duplicateEvent = (ev: CalendarEvent) =>
    openCreate({
      type: ev.type,
      title: ev.title,
      allDay: ev.allDay,
      startAt: ev.startAt,
      endAt: ev.endAt,
      objectId: ev.objectId,
      location: ev.location,
      description: ev.description,
      // `salespersonIds` dochodzi do prefilla razem z sekcją handlową dialogu (P1.B).
      ...assigneeIdsInput(assigneesOf(ev, cfg).map((t) => t.id), cfg),
    } as CalendarEventPrefill);

  const ctxItems = useMemo<ContextMenuItem[]>(() => {
    if (!ctxMenu) return [];
    if (ctxMenu.kind === "slot") {
      return [
        {
          key: "new",
          label: "Nowe wydarzenie",
          icon: CalendarPlus,
          onSelect: () =>
            openCreate({ allDay: ctxMenu.allDay, startAt: ctxMenu.startAt, endAt: ctxMenu.endAt }),
        },
      ];
    }
    const ev = ctxMenu.ev;
    const canMutate = editable && !ev.deletedAt;
    const items: ContextMenuItem[] = [
      {
        key: "open",
        label: canMutate ? "Edytuj" : "Otwórz",
        icon: canMutate ? Pencil : Eye,
        hint: "dwuklik",
        onSelect: () => openEvent(ev, canMutate ? "edit" : "view"),
      },
    ];
    if (ev.objectId) {
      items.push({
        key: "object",
        label: "Idź do obiektu",
        hint: ev.objectName ?? `#${ev.objectId}`,
        icon: ExternalLink,
        onSelect: () => navigate(`/objects/${ev.objectId}`),
      });
    }
    const real = cfg.features.realization ? ev.realization : null;
    if (real) {
      items.push({
        key: "realization",
        label: "Otwórz realizację",
        hint: `#${real.id} · ${realizationMoney(real.total)}`,
        icon: Receipt,
        onSelect: () => navigate(realizationHref(real.id, real.date)),
      });
    }
    const proto = cfg.features.protocol ? ev.protocol : null;
    if (proto) {
      items.push({
        key: "protocol",
        label: "Otwórz protokół",
        hint: proto.number,
        icon: FileText,
        onSelect: () => navigate(protocolHref(proto.id)),
      });
    }
    if (canMutate) {
      items.push({ key: "sep1", label: null, separator: true });
      if (ev.status === "planned") {
        items.push({
          key: "confirm",
          label: "Potwierdź",
          icon: Check,
          onSelect: () => void setStatus(ev, "confirmed"),
        });
      }
      // Urlop nie bywa „wykonany” — tylko Potwierdź
      if (ev.status !== "done" && ev.type !== "urlop") {
        items.push({
          key: "done",
          label: "Oznacz jako wykonane",
          icon: CheckCheck,
          onSelect: () => void setStatus(ev, "done"),
        });
      }
      // Zmiana terminu bez przeciągania — na dotyku drag&drop wymaga celowania
      // w kilkupikselowy kafelek przy jednoczesnym przewijaniu strony.
      items.push({
        key: "move",
        label: "Przenieś…",
        icon: MoveRight,
        hint: fmtShort(ev.startAt, ev.allDay),
        onSelect: () => setMoveTarget(ev),
      });
      // Kafelka notatki nie duplikujemy — nowy kafelek powstaje przez wskazanie notatki.
      if (!isNoteEvent(ev.type)) {
        items.push({
          key: "dup",
          label: "Duplikuj",
          icon: CopyPlus,
          onSelect: () => duplicateEvent(ev),
        });
      }
      items.push({ key: "sep2", label: null, separator: true });
      items.push({
        key: "del",
        label: "Usuń",
        icon: Trash2,
        destructive: true,
        onSelect: () => setDeleteTarget(ev),
      });
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg, ctxMenu, editable, openCreate, openEvent, navigate]);

  // --- Toast "Usunięto · Przywróć" ---
  const handleDeleted = (ev: CalendarEvent, scope: CalendarSeriesScope) => {
    announce(`Usunięto „${ev.title}”`);
    notify({
      kind: "info",
      message: (
        <>
          Usunięto „{ev.title}”
          {scope !== "this" && " (wraz z innymi wystąpieniami serii)"}
        </>
      ),
      action:
        scope === "this"
          ? {
              label: "Przywróć",
              icon: Undo2,
              onClick: async () => {
                try {
                  await calendarApi.restore(ev.id);
                  announce(`Przywrócono „${ev.title}”`);
                  await loadEvents();
                } catch (err) {
                  notifyError(err, "Błąd przywracania wydarzenia");
                }
              },
            }
          : undefined,
    });
    void loadEvents();
  };

  // --- FullCalendar handlers ---
  const handleDatesSet = (arg: DatesSetArg) => {
    setTitle(arg.view.title);
    setView(arg.view.type as ViewName);
    // Kotwica = „bieżąca data” FullCalendar (nie początek okresu) — dzięki temu
    // Tablica → Tydzień/Lista wraca do tygodnia z tą datą, a nie do 1. tygodnia miesiąca.
    // Przy pierwszym datesSet ref bywa jeszcze pusty — wtedy zostawiamy kotwicę,
    // o ile mieści się w okresie (inaczej Tablica → Lista lądowała w 1. tygodniu miesiąca).
    const cur = calendarRef.current?.getApi().getDate();
    setAnchorDate((d) => {
      if (cur) return d.getTime() === cur.getTime() ? d : cur;
      if (d >= arg.start && d < arg.end) return d;
      return arg.view.currentStart;
    });
    const from = toDateStr(arg.start);
    const to = toDateStr(arg.end);
    setRange((r) => (r && r.from === from && r.to === to ? r : { from, to }));
  };

  const handleSelect = (arg: DateSelectArg) => {
    if (!editable) return;
    const allDay = arg.allDay;
    openCreate({
      allDay,
      startAt: allDay ? toDateStr(arg.start) : toDateTimeStr(arg.start),
      endAt: allDay ? toDateStr(arg.end) : toDateTimeStr(arg.end),
    });
    calendarRef.current?.getApi().unselect();
  };

  /**
   * Pojedynczy klik czeka chwilę na ewentualny drugi: otwarcie panelu przesuwa siatkę
   * (od lg zwęża kalendarz, poniżej zasłania go nakładką), więc drugi klik dwukliku
   * trafiałby już w inny element i `dblclick` na kafelku nigdy by nie doszedł.
   */
  const clickTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (clickTimerRef.current != null) window.clearTimeout(clickTimerRef.current);
  }, []);
  const handleEventClick = (arg: EventClickArg) => {
    arg.jsEvent.preventDefault();
    // Po długim przytrzymaniu przeglądarka i tak wysyła `click` — panel wydarzenia
    // przykryłby dopiero co otwarte menu.
    if (longPressRef.current) return;
    const ev = freshEvent(arg.event);
    if (!ev) return;
    if (clickTimerRef.current != null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    // Drugi klik dwukliku — edycję otwiera listener `dblclick` z `handleEventDidMount`.
    if (arg.jsEvent.detail >= 2) return;
    // Jedna ścieżka na każdej szerokości: panel w podglądzie (poniżej lg sam wchodzi
    // nakładką z prawej). Powtórny klik w to samo wydarzenie zamyka go z powrotem.
    setCtxMenu(null);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      openEvent(ev);
    }, 220);
  };

  /**
   * Drag&drop / resize / awaryjne `eventReceive` → PATCH move. Przy błędzie cofamy zmianę
   * w siatce i przywracamy poprzedni termin na liście.
   */
  const handleMove = async (arg: EventDropArg | EventResizeDoneArg | EventReceiveArg) => {
    const ev = freshEvent(arg.event);
    if (!ev || !editable) {
      arg.revert();
      return;
    }
    const allDay = arg.event.allDay;
    const start = arg.event.start;
    if (!start) {
      arg.revert();
      return;
    }
    let end = arg.event.end;
    if (!end) {
      end = new Date(start);
      if (allDay) end.setDate(end.getDate() + 1);
      else end.setHours(end.getHours() + 1);
    }
    const startAt = allDay ? toDateStr(start) : toDateTimeStr(start);
    const endAt = allDay ? toDateStr(end) : toDateTimeStr(end);
    // Optymistycznie przepisujemy termin od razu: siatka już pokazuje wydarzenie w nowym
    // miejscu, a bez tego znacznik pogody wisiałby ze starym terminem aż do `loadEvents`
    // (zmiana sygnatury kasuje stary brief i uruchamia zapytanie o nowy).
    setAllEvents((prev) => prev.map((e) => (e.id === ev.id ? { ...e, startAt, endAt, allDay } : e)));
    try {
      await calendarApi.move(ev.id, { startAt, endAt, allDay });
      announce(`Przeniesiono „${ev.title}” na ${fmtShort(startAt, allDay)}`);
      await loadEvents();
    } catch (err) {
      arg.revert();
      setAllEvents((prev) => prev.map((e) => (e.id === ev.id ? ev : e)));
      notifyError(err, "Nie udało się przesunąć wydarzenia");
    }
  };

  /**
   * Przeniesienie z formularza („Przenieś…” w menu wydarzenia) — ta sama ścieżka
   * co drag&drop (`PATCH /move`), tylko bez celowania palcem w 7-pikselowy kafelek.
   * Długość wydarzenia zostaje bez zmian.
   */
  const moveEventTo = async (ev: CalendarEvent, date: string, time: string | null) => {
    const oldStart = parseLocal(ev.startAt);
    const oldEnd = ev.endAt ? parseLocal(ev.endAt) : null;
    const durationMs = oldEnd ? Math.max(0, oldEnd.getTime() - oldStart.getTime()) : 0;
    const [y, m, d] = date.split("-").map(Number);
    if (!y || !m || !d) return;
    const allDay = ev.allDay || !time;
    const [hh, mm] = (time ?? "00:00").split(":").map(Number);
    const start = new Date(y, m - 1, d, allDay ? 0 : (hh ?? 0), allDay ? 0 : (mm ?? 0));
    const end = new Date(start.getTime() + (durationMs || (allDay ? 86400000 : 3600000)));
    const startAt = allDay ? toDateStr(start) : toDateTimeStr(start);
    const endAt = allDay ? toDateStr(end) : toDateTimeStr(end);
    const prev = ev;
    setAllEvents((list) => list.map((e) => (e.id === ev.id ? { ...e, startAt, endAt, allDay } : e)));
    try {
      await calendarApi.move(ev.id, { startAt, endAt, allDay });
      announce(`Przeniesiono „${ev.title}” na ${fmtShort(startAt, allDay)}`);
      setMoveTarget(null);
      await loadEvents();
    } catch (err) {
      setAllEvents((list) => list.map((e) => (e.id === ev.id ? prev : e)));
      notifyError(err, "Nie udało się przesunąć wydarzenia");
    }
  };

  const api = () => calendarRef.current?.getApi();
  const changeView = useCallback(
    (v: ViewName) => {
      storeView(cfg, v);
      // Siatka znika pod tooltipem — chowamy go, żeby nie wisiał nad nowym widokiem.
      hideTooltip();
      if (v === "board" || v === "route") {
        // Kotwicy nie zaokrąglamy — Tablica liczy z niej miesiąc, Trasa dzień,
        // a powrót do siatki wraca wtedy do tego samego tygodnia/dnia.
        setView(v);
        return;
      }
      // Z Tablicy i Trasy wracamy przez remount FullCalendar z initialView/initialDate;
      // z siatki — zwykła zmiana widoku.
      if (isFc) calendarRef.current?.getApi().changeView(v);
      setView(v);
    },
    [cfg, isFc]
  );

  /** Nawigacja ‹ Dziś ›: FullCalendar, miesiąc Tablicy albo dzień Trasy. */
  const navPrev = useCallback(() => {
    if (isBoard) setAnchorDate((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1));
    else if (isRoute) setAnchorDate((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1));
    else api()?.prev();
  }, [isBoard, isRoute]);
  const navNext = useCallback(() => {
    if (isBoard) setAnchorDate((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1));
    else if (isRoute) setAnchorDate((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1));
    else api()?.next();
  }, [isBoard, isRoute]);
  const navToday = useCallback(() => {
    if (isBoard) setAnchorDate(startOfMonth(new Date()));
    else if (isRoute) setAnchorDate(new Date());
    else api()?.today();
  }, [isBoard, isRoute]);

  /**
   * Skok na dowolną datę (klikalny tytuł okresu → wybór daty). Na telefonie to
   * jedyny sposób na przeskoczenie o więcej niż kilka okresów — strzałkami byłoby
   * to kilkadziesiąt tapnięć.
   */
  const navGoto = useCallback(
    (d: Date) => {
      if (isBoard) setAnchorDate(startOfMonth(d));
      else if (isRoute) setAnchorDate(d);
      else api()?.gotoDate(d);
    },
    [isBoard, isRoute]
  );
  /** Otwarty wybór daty pod tytułem okresu. */
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  /** Menu „⋯” (mobile) — kotwiczone przy przycisku, korzysta z `ContextMenu`. */
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(null);
  /** Przycisk „⋮” — po zamknięciu menu (Esc / wybór) fokus wraca na niego. */
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  // Ogłaszaj zmianę okresu czytnikom ekranu.
  useEffect(() => {
    if (title) announce(title);
  }, [title, announce]);

  // --- Panel Aktywność ---
  const [activityOpen, setActivityOpen] = useState(false);

  // --- Panel Asystent — dostęp wg `status.allowed` (admin lub edytor kalendarza,
  // zależnie od ustawienia „access” w administracji); do czasu odpowiedzi
  // backendu fallback = isAdmin. Wyklucza się z Aktywnością (jedna kolumna boczna).
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantStatus, setAssistantStatus] = useState<AssistantStatus | null>(null);
  useEffect(() => {
    if (!cfg.features.assistant) return;
    let alive = true;
    assistantApi
      .status()
      .then((st) => {
        if (alive) setAssistantStatus(st);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [cfg]);
  const assistantAllowed = cfg.features.assistant && (assistantStatus?.allowed ?? isAdmin);

  // --- Dopasowanie do wysokości okna (desktop) -------------------------------
  // Siatka ma wypełniać okno do dołu (więcej wydarzeń w komórce) zamiast rosnąć
  // w nieskończoność. Liczymy dostępne miejsce z pozycji kontenera w dokumencie
  // i z tego, co zostaje pod nim (dolny padding <main>), a FullCalendar dostaje
  // height="100%" + expandRows. Poniżej lg (kolumny układają się pionowo, mobile
  // przewija się normalnie) wracamy do naturalnej wysokości.
  const fitRef = useRef<HTMLDivElement>(null);
  /** Ostatnia funkcja licząca wysokość — wołana też przy zmianie szerokości. */
  const fitApplyRef = useRef<(() => void) | null>(null);
  const [fit, setFit] = useState(isFitViewport);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setFit(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  useLayoutEffect(() => {
    const el = fitRef.current;
    if (!el) return;
    let raf = 0;
    const apply = () => {
      raf = 0;
      if (!isFitViewport()) {
        el.style.height = "";
        return;
      }
      el.style.height = "";
      const rect = el.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      // Co jest pod siatką (stopka + padding <main>) — żeby strona nie urosła.
      const main = el.closest("main");
      const below = main
        ? Math.max(0, main.getBoundingClientRect().bottom - rect.bottom)
        : 0;
      el.style.height = `${Math.max(420, Math.floor(window.innerHeight - top - below))}px`;
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(apply);
    };
    fitApplyRef.current = apply;
    apply();
    window.addEventListener("resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
    };
  }, [fit, view, weekends, activityOpen, assistantOpen, activeFilterCount, editable, loadedOnce, dialogOpen]);

  // FullCalendar przelicza kolumny tylko przy resize okna — a szerokość
  // kontenera zmienia też zwinięcie menu bocznego. Obserwujemy więc kontener.
  useEffect(() => {
    const el = fitRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let w = el.clientWidth;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === w) return;
      w = el.clientWidth;
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          fitApplyRef.current?.();
          calendarRef.current?.getApi()?.updateSize();
        });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  /** Callback z karty propozycji „Edytuj” — wołany po zapisie z dialogu (zamiast Zatwierdź). */
  const assistantSavedRef = useRef<((ev: CalendarEvent) => void) | null>(null);
  const closeAssistant = useCallback(() => setAssistantOpen(false), []);
  /** Zapis/zmiana z asystenta (propozycja, karta zmian, dialog) → toast + odświeżenie siatki. */
  const onAssistantEventsChanged = useCallback(
    (ev: CalendarEvent | null, kind: AssistantEventChangeKind, title?: string) => {
      const VERB: Record<AssistantEventChangeKind, string> = {
        created: "Zapisano",
        create: "Dodano",
        update: "Zmieniono",
        status: "Zmieniono status",
        cancel: "Anulowano",
        delete: "Usunięto",
        restore: "Przywrócono",
        note: "Dodano notatkę",
      };
      const name = ev?.title ?? title ?? "wydarzenie";
      if (!ev && kind === "update" && title && !ev) {
        // Sygnał błędu z drawera (np. nie udało się wczytać wydarzenia do edycji).
        notify({ kind: "error", message: title });
        return;
      }
      announce(`${VERB[kind] ?? "Zmieniono"} „${name}”`);
      notify({
        kind: "info",
        message: (
          <span>
            {VERB[kind] ?? "Zmieniono"} <strong>{name}</strong>
            {ev && kind !== "delete" ? <> — {fmtRange(ev.startAt, ev.endAt, ev.allDay)}</> : null}
            {kind !== "created" && <span className="text-muted-foreground"> (przez asystenta)</span>}
          </span>
        ),
        action: ev && kind !== "delete" ? { label: "Otwórz", icon: ExternalLink, onClick: () => void openEventById(ev.id) } : undefined,
        duration: 8000,
      });
      void loadEvents();
    },
    [announce, notify, openEventById, loadEvents]
  );
  /** Widmo na siatce; `focus` („Pokaż w kalendarzu”) albo termin poza widokiem → gotoDate. */
  const onAssistantPreview = useCallback((r: AssistantPreview) => {
    setAssistantPreview(r);
    if (!r) return;
    const day = r.startAt.slice(0, 10);
    const api = calendarRef.current?.getApi();
    let outside = true;
    if (api && isFcRef.current) {
      const v = api.view;
      const d = new Date(`${day}T00:00`);
      outside = d < v.activeStart || d >= v.activeEnd;
    }
    // Poza cyklem efektów (karta zgłasza z useEffect; gotoDate FullCalendara robi flushSync).
    if (r.focus || outside) setTimeout(() => gotoDateRef.current(day), 0);
  }, []);
  const onAssistantEditProposal = useCallback(
    (prefill: CalendarEventPrefill, onSaved: (ev: CalendarEvent) => void) => {
      assistantSavedRef.current = onSaved;
      openCreate(prefill);
    },
    [openCreate]
  );
  /** Karta zmian „Edytuj” → panel edycji istniejącego wydarzenia (scalonego z patchem asystenta). */
  const onAssistantEditEvent = useCallback(
    (ev: CalendarEvent, onSaved: (saved: CalendarEvent) => void) => {
      assistantSavedRef.current = onSaved;
      openEvent(ev, "edit");
    },
    [openEvent]
  );
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);

  const loadActivity = useCallback(async () => {
    setActivityLoading(true);
    try {
      // Feed tego kalendarza: handlowy widzi aktywność handlową, techniczny techniczną
      // (backend i tak odsiewa działy spoza wglądu, a inne moduły w ogóle).
      const res = await activityApi.recent(50, cfg.department);
      setActivity(res.data || []);
    } catch (err) {
      notifyError(err, "Błąd wczytywania aktywności", () => void loadActivity());
    } finally {
      setActivityLoading(false);
    }
  }, [notifyError, cfg.department]);

  useEffect(() => {
    if (activityOpen) loadActivity();
  }, [activityOpen, loadActivity, events]);

  // --- Pomoc / ICS ---
  const [helpOpen, setHelpOpen] = useState(false);
  const [icsOpen, setIcsOpen] = useState(false);

  // --- Skróty klawiaturowe ---
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      // Dialogi Radix blokują tło — nie reaguj, gdy otwarty jest dialog/prompt.
      if (deleteTarget || icsOpen || document.querySelector('[role="dialog"],[role="alertdialog"]')) {
        return;
      }
      // Panel w podglądzie zostawia skróty kalendarza w grze; blokuje je tylko formularz
      // (edycja/tworzenie) albo fokus na kontrolce wewnątrz panelu, gdzie klawisze należą
      // do niej. Sam `<aside>` dostaje fokus zaraz po otwarciu — to nie blokuje skrótów.
      const target = e.target as HTMLElement | null;
      const inDrawer = target?.closest?.('[data-testid="event-drawer"]');
      if (dialogOpen && (dialogMode !== "view" || (inDrawer && inDrawer !== target))) {
        return;
      }
      const k = e.key;
      if (k === "Escape") {
        // `preventDefault` chroni panel przed window-handlerem dialogu: najpierw znika
        // to, co jest na wierzchu (pomoc, menu, filtry).
        if (helpOpen || ctxMenu || filtersOpen) {
          setHelpOpen(false);
          setCtxMenu(null);
          setFiltersOpen(false);
          e.preventDefault();
        }
        return;
      }
      if (ctxMenu) return; // menu ma własną nawigację
      const lower = k.toLowerCase();
      if (k === "?" || (e.shiftKey && lower === "/")) {
        setHelpOpen((o) => !o);
        e.preventDefault();
        return;
      }
      if (e.shiftKey) return;
      if (lower === "t") return void (e.preventDefault(), navToday());
      if (k === "ArrowLeft" || lower === "j" || lower === "p") return void (e.preventDefault(), navPrev());
      if (k === "ArrowRight" || lower === "k" || lower === "n") {
        if (lower === "n") {
          if (editable) openCreate();
          e.preventDefault();
          return;
        }
        e.preventDefault();
        navNext();
        return;
      }
      if (lower === "c") {
        if (editable) openCreate();
        e.preventDefault();
        return;
      }
      if (lower === "s") {
        e.preventDefault();
        setWeekends(!weekendsRef.current);
        return;
      }
      const v = views.find((x) => x.keys.includes(lower));
      if (v) {
        e.preventDefault();
        changeView(v.key);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [
    dialogOpen,
    dialogMode,
    deleteTarget,
    icsOpen,
    helpOpen,
    ctxMenu,
    filtersOpen,
    editable,
    navToday,
    navPrev,
    navNext,
    openCreate,
    changeView,
    setWeekends,
    views,
  ]);

  // --- Swipe (mobile) — lewo/prawo zmienia okres ---
  const touchStart = useRef<{ x: number; y: number; t: number } | null>(null);
  const onTouchStart = (e: ReactTouchEvent) => {
    const t = e.touches[0];
    touchStart.current = { x: t.clientX, y: t.clientY, t: Date.now() };
  };
  const onTouchEnd = (e: ReactTouchEvent) => {
    const s = touchStart.current;
    touchStart.current = null;
    if (!s || !mobile) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Date.now() - s.t > 600) return;
    if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
    if ((e.target as HTMLElement).closest(".fc-event, [data-board-card]")) return;
    if (dx < 0) navNext();
    else navPrev();
  };

  const toggleType = (t: CalendarEventType, only = false) =>
    setTypeFilter((s) => {
      if (only) return s.size === 1 && s.has(t) ? new Set() : new Set([t]);
      const n = new Set(s);
      if (n.has(t)) n.delete(t);
      else n.add(t);
      return n;
    });

  // Na mobile Lista idzie na początek (najczęściej używany widok na telefonie).
  const orderedViews = mobile
    ? [...views].sort((a, b) => Number(b.key === "listWeek") - Number(a.key === "listWeek"))
    : views;

  // --- Zapisane zestawy filtrów (components/calendar/FilterSets.tsx) ---
  const currentFilterState = useMemo(
    () => ({
      types: Array.from(typeFilter),
      statuses: Array.from(statusFilter),
      billings: Array.from(billingFilter),
      technicianIds: Array.from(assigneeFilter),
      createdByIds: Array.from(createdByFilter),
      protocol: protocolFilter,
      realization: realizationFilter,
      view,
      weekends,
    }),
    [typeFilter, statusFilter, billingFilter, assigneeFilter, createdByFilter, protocolFilter, realizationFilter, view, weekends]
  );
  /** Wczytanie zestawu: filtry (zapis do localStorage robi efekt niżej) + opcjonalnie widok i weekendy. */
  const applyFilterSet = useCallback(
    (f: CalendarFilterSetFilters) => {
      setTypeFilter(new Set(f.types));
      setStatusFilter(new Set(f.statuses));
      setBillingFilter(new Set(f.billings));
      setAssigneeFilter(new Set(f.technicianIds));
      setCreatedByFilter(new Set(f.createdByIds ?? []));
      setProtocolFilter(f.protocol);
      setRealizationFilter(f.realization);
      if (f.view && isViewName(f.view, views)) changeView(f.view);
      if (typeof f.weekends === "boolean") setWeekends(f.weekends);
    },
    [changeView, setWeekends, views]
  );

  const overdueTotal = useMemo(() => events.filter((e) => isOverdue(e, now)).length, [events, now]);

  /** Treść kafelka w siatce — zależy od działu (podpis z przypisanymi). */
  const renderEventContent = useMemo(() => makeRenderEventContent(cfg, myId), [cfg, myId]);

  /**
   * Przejście do widoku Dnia z konkretną datą — na telefonie to jedyne miejsce,
   * gdzie widać pełną treść wydarzenia (Miesiąc pokazuje same paski).
   */
  const openDay = useCallback(
    (date: Date) => {
      changeView("timeGridDay");
      calendarRef.current?.getApi()?.gotoDate(date);
    },
    [changeView]
  );
  /**
   * „+N więcej”: na telefonie w Miesiącu zamiast dymka (mieści 3 pozycje i wychodzi
   * poza ekran) otwieramy dzień. W siatce godzinowej „+N” pochodzi z `eventMaxStack`
   * i dymek jest na miejscu — pokazuje właśnie te wydarzenia, które się nie zmieściły.
   */
  const handleMoreLinkClick = useCallback(
    (arg: MoreLinkArg) => {
      if (mobile && arg.view.type === "dayGridMonth") {
        // Zwrócona nazwa widoku = `zoomTo(date, view)` po stronie FullCalendara;
        // stan `view` w Reakcie dociąga `datesSet`, tu zostaje tylko zapamiętanie.
        hideTooltip();
        storeView(cfg, "timeGridDay");
        return "timeGridDay";
      }
      return undefined;
    },
    [cfg, mobile]
  );
  /** Tapnięcie w dzień Miesiąca na telefonie = lista tego dnia (widok Dzień). */
  const handleDateClick = useCallback(
    (arg: DateClickArg) => {
      if (mobile && arg.view.type === "dayGridMonth") openDay(arg.date);
    },
    [mobile, openDay]
  );

  /**
   * Realna wysokość paska narzędzi w zmiennej CSS — nagłówki dni w Liście
   * przyklejają się pod nim (`--alfa-cal-toolbar-h` w Calendar.css). Stała
   * wartość się rozjeżdżała: pasek zmienia wysokość wraz z zawartością.
   */
  useEffect(() => {
    if (!mobile) return;
    const root = document.documentElement;
    const el = document.querySelector<HTMLElement>('[data-testid="calendar-toolbar"]');
    if (!el) return;
    const apply = () => root.style.setProperty("--alfa-cal-toolbar-h", `${Math.round(el.offsetHeight)}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--alfa-cal-toolbar-h");
    };
  }, [mobile, view]);
  /** Kolumny Tablicy: statusy albo typy w kolejności z konfiguracji działu. */
  const boardColumns = useMemo(
    () => buildBoardColumns(boardGroup, cfg.typeOrder, cfg.statusOrder),
    [boardGroup, cfg]
  );
  /** Przypisani na karcie i kolumny układu „wg technika/handlowca”. */
  const boardAssigneesOf = useCallback((ev: CalendarEvent) => assigneesOf(ev, cfg), [cfg]);
  /**
   * Puste kolumny (cel przeciągnięcia) dla osób bez wydarzeń w zakresie: przy
   * aktywnym filtrze przypisanych tylko wybrani, inaczej wszyscy aktywni.
   */
  const boardAssigneeOptions = useMemo(
    () =>
      assigneeFilter.size > 0
        ? assignees.filter((a) => assigneeFilter.has(a.id))
        : assignees.filter((a) => a.active !== false),
    [assignees, assigneeFilter]
  );
  const canReassignOnBoard = useCallback((ev: CalendarEvent) => !isNoteEvent(ev.type), []);
  /** Wiersz „szansa” na karcie Tablicy (dział handlowy). */
  const renderLeadMeta = useCallback(
    (ev: CalendarEvent) =>
      ev.leadTitle ? (
        <div className="mt-0.5 flex items-center gap-1 truncate text-xs text-muted-foreground">
          <Handshake className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{ev.leadTitle}</span>
        </div>
      ) : null,
    []
  );

  /** Rzeczownik okresu do tooltipów nawigacji: „Poprzedni tydzień”, „Następny miesiąc”. */
  const periodNoun =
    view === "timeGridDay" || view === "route"
      ? "dzień"
      : view === "timeGridWeek" || view === "listWeek"
        ? "tydzień"
        : "miesiąc";

  /**
   * Grupy filtrów — jedno źródło dla panelu „Filtry” (desktop, dwie kolumny)
   * i arkusza na telefonie (jedna kolumna). Luzem w pasku nie stoi żadna kontrolka.
   */
  const filterLeft = (
    <>
      <FilterGroup label="Typ" testId="filter-group-types">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Typy wydarzeń">
          {cfg.typeOrder.map((t) => {
            const m = EVENT_TYPE_META[t];
            const active = typeFilter.has(t);
            const dimmed = typeFilter.size > 0 && !active;
            const Icon = m.icon;
            return (
              <button
                key={t}
                type="button"
                aria-pressed={active}
                onClick={(e) => toggleType(t, e.altKey)}
                onDoubleClick={(e) => {
                  e.preventDefault();
                  toggleType(t, true);
                }}
                {...tip(
                  active
                    ? `Ukryj: ${m.label}\nAlt+klik lub dwuklik: zostaw wyłącznie ten typ`
                    : `${typeFilter.size === 0 ? "Pokaż tylko" : "Pokaż też"}: ${m.label}\nAlt+klik lub dwuklik: zostaw wyłącznie ten typ`
                )}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-7",
                  active
                    ? cn(m.chipActive, "shadow-sm")
                    : cn(
                        "border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                        dimmed && "opacity-60"
                      )
                )}
              >
                <Icon
                  className="h-3.5 w-3.5"
                  style={active ? undefined : { color: typeColor(t) }}
                  aria-hidden
                />
                {m.label}
                {active && <Check className="h-3 w-3" aria-hidden />}
              </button>
            );
          })}
        </div>
      </FilterGroup>
      <FilterGroup label="Status" testId="filter-group-statuses">
        <StatusFilter value={statusFilter} counts={statusCounts} order={cfg.statusOrder} onChange={setStatusFilter} />
      </FilterGroup>
      {cfg.features.billing && (
        <FilterGroup label="Rozliczenie" testId="filter-group-billings">
          <BillingFilter value={billingFilter} counts={billingCounts} onChange={setBillingFilter} />
        </FilterGroup>
      )}
      {cfg.features.protocol && (
        <FilterGroup label="Protokół" testId="filter-group-protocol">
          <ProtocolFilter value={protocolFilter} counts={protocolCounts} onChange={setProtocolFilter} />
        </FilterGroup>
      )}
      {cfg.features.realization && (
        <FilterGroup label="Realizacja" testId="filter-group-realization">
          <RealizationFilter value={realizationFilter} counts={realizationCounts} onChange={setRealizationFilter} />
        </FilterGroup>
      )}
      {/* Przełącznik tylko dla widzących cały dział (kierownik/admin) z własnym portfelem —
          zwykłemu handlowcowi backend i tak zwraca wyłącznie jego wydarzenia. */}
      {isSales && (!scopeHidden || scopeUnlinked) && (
        <FilterGroup label="Zakres">
          <div className="flex flex-wrap items-center gap-2">
            {!scopeHidden && <SalesScopeToggle value={scope} onChange={setScope} />}
            {scopeUnlinked && <SalesUnlinkedNotice compact />}
          </div>
        </FilterGroup>
      )}
    </>
  );
  const filterRight = (
    <>
      <AssigneeFilter
        assignees={assignees}
        labels={cfg.assignees.labels}
        value={assigneeFilter}
        onLeave={onLeave}
        onChange={setAssigneeFilter}
        inline
        touch={mobile}
        myId={myId}
        onlyMine={!isSales}
      />
      <CreatedByFilter
        options={createdByOptions}
        value={createdByFilter}
        onChange={setCreatedByFilter}
        touch={mobile}
      />
      {cfg.features.leadPicker && <LeadFilter value={leadFilter} onChange={setLeadFilter} inline />}
    </>
  );

  /** Czipy WYŁĄCZNIE faktycznie ustawionych filtrów (rząd pod paskiem narzędzi). */
  const listLabel = (items: string[], max = 3) =>
    items.length <= max ? items.join(", ") : `${items.slice(0, max).join(", ")} +${items.length - max}`;
  const appliedChips: AppliedFilterChip[] = [];
  if (typeFilter.size)
    appliedChips.push({
      key: "types",
      label: "Typ",
      value: listLabel(cfg.typeOrder.filter((t) => typeFilter.has(t)).map((t) => EVENT_TYPE_META[t].label)),
      onRemove: () => setTypeFilter(new Set()),
    });
  if (assigneeFilter.size)
    appliedChips.push({
      key: "assignees",
      label: cfg.assignees.labels.many,
      value: listLabel(
        Array.from(assigneeFilter).map((id) => {
          const a = assignees.find((x) => x.id === id);
          const name = a ? `${a.firstName} ${a.lastName}`.trim() : `#${id}`;
          return id === myId ? `${name} (Ty)` : name;
        })
      ),
      onRemove: () => (isSales ? setScope("all") : setAssigneeFilter(new Set())),
    });
  if (createdByFilter.size)
    appliedChips.push({
      key: "createdBy",
      label: "Utworzył",
      value: listLabel(Array.from(createdByFilter).map((id) => authorLabel(id, authorNames))),
      onRemove: () => setCreatedByFilter(new Set()),
    });
  if (statusFilter.size)
    appliedChips.push({
      key: "statuses",
      label: "Status",
      value: listLabel(cfg.statusOrder.filter((x) => statusFilter.has(x)).map((x) => EVENT_STATUS_META[x].label)),
      onRemove: () => setStatusFilter(new Set()),
    });
  if (billingFilter.size)
    appliedChips.push({
      key: "billings",
      label: "Rozliczenie",
      value: listLabel(
        Array.from(billingFilter).map((b) => (b === "none" ? "bez rozliczenia" : BILLING_META[b].label))
      ),
      onRemove: () => setBillingFilter(new Set()),
    });
  if (protocolFilter)
    appliedChips.push({
      key: "protocol",
      label: "Protokół",
      value: protocolFilter === "with" ? "z protokołem" : "bez protokołu",
      onRemove: () => setProtocolFilter(""),
    });
  if (realizationFilter)
    appliedChips.push({
      key: "realization",
      label: "Realizacja",
      value: realizationFilter === "with" ? "z realizacją" : "bez realizacji",
      onRemove: () => setRealizationFilter(""),
    });
  if (leadFilter)
    appliedChips.push({
      key: "lead",
      label: "Szansa",
      value: leadFilter.title,
      onRemove: () => setLeadFilter(null),
    });
  const appliedRow = (
    <AppliedFilters
      chips={appliedChips}
      onOpen={() => setFiltersOpen(true)}
      onClear={clearFilters}
      mobile={mobile}
    />
  );

  /**
   * Karta wydarzenia: podgląd i formularz w jednej szufladzie w kolumnie obok kalendarza
   * (poniżej lg powłoka sama wchodzi nakładką z prawej). Wariant jest stały, a remount
   * robi wyłącznie `dialogNonce` — przełączenie podgląd → edycja zostaje w tej samej
   * instancji, żeby nie zgubić szkicu notatki wpisanego w podglądzie.
   */
  const eventEditor = () => (
    <CalendarEventDialog
      key={dialogNonce}
      config={cfg}
      variant="drawer"
      open={dialogOpen}
      mode={dialogMode}
      event={dialogEvent}
      weather={dialogEvent ? weather[dialogEvent.id] : null}
      prefill={dialogPrefill}
      onEdit={
        editable && dialogEvent && !dialogEvent.deletedAt ? () => setDialogMode("edit") : undefined
      }
      onDirtyChange={(d) => {
        dialogDirtyRef.current = d;
      }}
      onClose={() => {
        assistantSavedRef.current = null;
        dialogDirtyRef.current = false;
        setDialogOpen(false);
      }}
      onSaved={(ev) => {
        const fromAssistant = assistantSavedRef.current;
        assistantSavedRef.current = null;
        if (fromAssistant) {
          // Propozycja asystenta zapisana z dialogu — toast + wpis systemowy w czacie.
          fromAssistant(ev);
          return;
        }
        announce(`Zapisano „${ev.title}”`);
        void loadEvents();
      }}
      onDeleted={handleDeleted}
      onNotesChanged={(id, count) =>
        setAllEvents((list) => list.map((e) => (e.id === id ? { ...e, notesCount: count } : e)))
      }
      onOpenEvent={(id) => void openEventById(id)}
      onGoToDate={(date) => gotoDateRef.current(date)}
      // „Zaplanuj następną” (dział handlowy, wydarzenie wykonane): dialog nie umie
      // otworzyć drugiego siebie, więc robi to kalendarz — ten sam `openCreate`,
      // co menu kontekstowe, tylko z prefillem szansy i handlowca.
      onPlanNext={openCreate}
      // Komunikat z zapisu, po którym dialog już się zamknął (np. pominięte załączniki maila).
      onNotice={(message) => notify({ kind: "info", message })}
    />
  );

  /**
   * Menu „⋯” na telefonie — wszystko, co na desktopie stoi w pasku jako osobne
   * przyciski (Aktywność, Asystent, ICS, legenda) plus rzeczy, które na mobile
   * były dotąd niedostępne: przełącznik weekendów i skrót do wydarzeń po terminie.
   */
  const moreItemsMobile: ContextMenuItem[] = [
    {
      key: "activity",
      label: activityOpen ? "Zamknij aktywność" : "Aktywność",
      icon: Activity,
      hint: "dziennik zmian",
      onSelect: () => {
        setAssistantOpen(false);
        setActivityOpen((o) => !o);
      },
    },
    ...(assistantAllowed
      ? [
          {
            key: "assistant",
            label: assistantOpen ? "Zamknij asystenta" : "Asystent",
            icon: Sparkles,
            hint: "AI",
            onSelect: () => {
              setActivityOpen(false);
              setAssistantOpen((o) => !o);
            },
          } as ContextMenuItem,
        ]
      : []),
    {
      key: "ics",
      label: "Subskrybuj (ICS)",
      icon: Rss,
      hint: "Outlook / Google",
      onSelect: () => setIcsOpen(true),
    },
    ...(isFc
      ? [
          {
            key: "weekends",
            label: weekends ? "Ukryj weekendy" : "Pokaż weekendy",
            icon: weekends ? CalendarDays : CalendarRange,
            hint: weekendHidden > 0 && !weekends ? `${weekendHidden} ${plEvents(weekendHidden)}` : undefined,
            onSelect: () => setWeekends(!weekends),
          } as ContextMenuItem,
        ]
      : []),
    ...(overdueTotal > 0 && !isBoard
      ? [
          {
            key: "overdue",
            label: `${overdueTotal} po terminie`,
            icon: AlertTriangle,
            hint: "pokaż tablicę",
            onSelect: () => {
              changeView("board");
              setBoardGroup("status");
            },
          } as ContextMenuItem,
        ]
      : []),
    { key: "sep-help", label: null, separator: true },
    {
      key: "help",
      label: "Legenda i skróty",
      icon: HelpCircle,
      hint: "kolory, gesty",
      onSelect: () => setHelpOpen(true),
    },
  ];
  /**
   * Menu „⋮” na desktopie — rzadziej używane akcje, które wcześniej stały w pasku
   * jako osobne przyciski. Otwarta Aktywność jest w menu zaznaczona (i wyróżnia „⋮”).
   */
  const moreItemsDesktop: ContextMenuItem[] = [
    {
      key: "activity",
      label: "Aktywność",
      icon: activityOpen ? Check : Activity,
      hint: activityOpen ? "otwarta · zamknij" : "dziennik zmian",
      onSelect: () => {
        setAssistantOpen(false);
        setActivityOpen((o) => !o);
      },
    },
    {
      key: "ics",
      label: "Subskrybuj (ICS)",
      icon: Rss,
      hint: "Outlook / Google",
      onSelect: () => setIcsOpen(true),
    },
    { key: "sep-help", label: null, separator: true },
    {
      key: "help",
      label: "Legenda i skróty",
      icon: HelpCircle,
      hint: "?",
      onSelect: () => setHelpOpen(true),
    },
  ];
  const moreItems = mobile ? moreItemsMobile : moreItemsDesktop;
  const closeMoreMenu = () => {
    setMoreMenu(null);
    // Fokus wraca na „⋮”, chyba że akcja przeniosła go gdzie indziej (dialog ICS, panel).
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!a || a === document.body) moreBtnRef.current?.focus({ preventScroll: true });
    });
  };

  return (
    // Bez space-y na korzeniu: pusty węzeł aria-live dostawał margines, który
    // spychał siatkę w dół. Odstępy ustawiają same elementy.
    <div>
      {!editable && <ReadOnlyBanner className="mb-3" />}

      {/* aria-live: zmiany okresu / przeniesienia / statusy */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <div
        ref={fitRef}
        data-cal-fit={fit ? "true" : undefined}
        className={cn(
          "grid gap-4",
          // Jeden wiersz o wysokości kontenera — bez tego treść kolumny bocznej
          // (asystent) rozpycha wiersz ponad wyliczoną wysokość.
          fit && "min-h-0 [grid-template-rows:minmax(0,1fr)]",
          // Jedna kolumna boczna naraz — panel wydarzenia ma pierwszeństwo, bo to on
          // właśnie dostał uwagę (asystenta ani aktywności nie zamykamy w tle).
          dialogOpen
            ? "lg:grid-cols-[1fr_480px]"
            : assistantOpen
              ? "lg:grid-cols-[1fr_420px]"
              : activityOpen
                ? "lg:grid-cols-[1fr_360px]"
                : undefined
        )}
      >
        <div
          className={cn(
            "min-w-0 space-y-2",
            fit && "flex min-h-0 flex-col overflow-hidden"
          )}
        >
          {/* Toolbar — rząd 1: nawigacja + tytuł | widoki */}
          <div
            className={cn(
              // Desktop bez odstępu pionowego: rząd-łamacz (h-0) dokładałby drugi odstęp,
              // więc rzędy 2+ dostają własne `mt-2`.
              "flex flex-wrap items-center gap-x-2",
              // Na telefonie pasek to dwa zwarte rzędy (nawigacja + akcje) —
              // razem ~96 px zamiast rozlewających się trzech linijek przycisków.
              // Ujemny margines musi odpowiadać paddingowi <main> (px-3), inaczej
              // pasek wystaje 8 px poza ekran i jest przycinany.
              // `flex-nowrap`: w kolumnie z zawijaniem linia brała szerokość z najszerszego
              // dziecka (czipy filtrów) i wypychała przyciski poza ekran.
              mobile && "sticky top-16 z-20 -mx-3 flex-col flex-nowrap items-stretch gap-1.5 border-b bg-background px-3 py-1.5"
            )}
            data-testid="calendar-toolbar"
          >
            <div
              className={cn(
                "flex min-w-0 items-center gap-1",
                // Desktop: nawigacja + tytuł biorą resztę miejsca (tytuł się skraca),
                // a grupa akcji spada do drugiej linii dopiero, gdy nie zmieści się obok 18rem.
                mobile ? "relative" : "order-1 shrink-0"
              )}
            >
              <Button
                variant="outline"
                size="icon"
                className={cn("h-10 w-10 shrink-0 md:h-9 md:w-9", mobile && "order-1")}
                onClick={navPrev}
                aria-label={`Poprzedni ${periodNoun}`}
                {...tip(`Poprzedni ${periodNoun}`, { shortcut: "←" })}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                className={cn("h-10 shrink-0 md:h-9", mobile && "order-4 px-2.5")}
                onClick={navToday}
                {...tip(`Wróć do bieżącego okresu (${periodNoun} z dzisiejszą datą)`, { shortcut: "T" })}
              >
                Dziś
              </Button>
              <Button
                variant="outline"
                size="icon"
                className={cn("h-10 w-10 shrink-0 md:h-9 md:w-9", mobile && "order-3")}
                onClick={navNext}
                aria-label={`Następny ${periodNoun}`}
                {...tip(`Następny ${periodNoun}`, { shortcut: "→" })}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
              {mobile ? (
                <>
                  {/* Tytuł okresu jako przycisk — jedyne wejście do skoku na dowolną
                      datę na telefonie (strzałkami to kilkadziesiąt tapnięć). */}
                  <button
                    type="button"
                    onClick={() => setDatePickerOpen((o) => !o)}
                    aria-expanded={datePickerOpen}
                    aria-label={`Okres: ${title}. Wybierz datę`}
                    data-testid="calendar-title-button"
                    className="order-2 flex h-10 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1 text-base font-semibold capitalize hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="truncate">{title}</span>
                    <CalendarDays className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                  {datePickerOpen && (
                    <DateJump
                      onClose={() => setDatePickerOpen(false)}
                      onPick={(d) => {
                        navGoto(d);
                        setDatePickerOpen(false);
                      }}
                    />
                  )}
                </>
              ) : (
                <h2
                  className="ml-1 min-w-0 truncate text-base font-semibold capitalize sm:ml-2 sm:text-lg"
                  aria-live="off"
                >
                  {title}
                </h2>
              )}
              {loading && loadedOnce && (
                <Loader2
                  className={cn("ml-1 h-4 w-4 shrink-0 animate-spin text-muted-foreground", mobile && "order-2")}
                  aria-label="Odświeżanie"
                />
              )}
              {!loading && loadedOnce && overdueTotal > 0 && !isBoard && (
                <button
                  type="button"
                  onClick={() => {
                    changeView("board");
                    setBoardGroup("status");
                  }}
                  className="ml-2 hidden items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700 hover:bg-red-200 dark:bg-red-500/20 dark:text-red-200 dark:hover:bg-red-500/30 md:inline-flex"
                  {...tip(
                    `Zaplanowane wydarzenia, których termin już minął: ${overdueTotal}\nKliknij, by otworzyć Tablicę pogrupowaną wg statusu`
                  )}
                >
                  <AlertTriangle className="h-3 w-3" aria-hidden />
                  {overdueTotal} po terminie
                </button>
              )}
              {!loading && loadedOnce && weekendHidden > 0 && (
                <button
                  type="button"
                  onClick={() => setWeekends(true)}
                  className="ml-2 hidden shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex"
                  {...tip("Weekendy są ukryte w siatce — kliknij, by je pokazać", { shortcut: "S" })}
                  data-testid="weekend-hidden-hint"
                >
                  <CalendarRange className="h-3 w-3" aria-hidden />
                  {weekendHidden} {plEvents(weekendHidden)} w weekend — pokaż
                </button>
              )}
            </div>
            {mobile && (
            <div className="flex min-w-0 flex-nowrap items-center justify-end gap-1.5">
              {/* Mobile: jeden zwarty rząd — wybór widoku (select mieści 6 opcji
                  w jednym polu), filtry z licznikiem, menu „⋯” i „+”. Reszta akcji
                  (Aktywność, Asystent, ICS, Pomoc) siedzi w menu „⋯”. */}
              {mobile && (
                <>
                  <label className="sr-only" htmlFor="cal-view-mobile">
                    Widok
                  </label>
                  <select
                    id="cal-view-mobile"
                    data-testid="view-select-mobile"
                    value={view}
                    onChange={(e) => changeView(e.target.value as ViewName)}
                    className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {orderedViews.map((v) => (
                      <option key={v.key} value={v.key}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant={activeFilterCount ? "secondary" : "outline"}
                    size="icon"
                    className="relative h-10 w-10 shrink-0"
                    onClick={() => setFiltersOpen(true)}
                    aria-label={`Filtry${activeFilterCount ? ` (${activeFilterCount} aktywne)` : ""}`}
                    data-testid="filters-open-mobile"
                  >
                    <Filter className="h-4 w-4" />
                    {activeFilterCount > 0 && (
                      <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                        {activeFilterCount}
                      </span>
                    )}
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-10 w-10 shrink-0"
                    ref={moreBtnRef}
                    aria-label="Więcej akcji: aktywność, asystent, ICS, legenda"
                    aria-haspopup="menu"
                    aria-expanded={moreMenu !== null}
                    data-testid="calendar-more"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setMoreMenu(moreMenu ? null : { x: r.right, y: r.bottom + 4 });
                    }}
                  >
                    <MoreVertical className="h-4 w-4" />
                  </Button>
                  {editable && (
                    <Button
                      size="icon"
                      className="h-10 w-10 shrink-0"
                      onClick={() => openCreate()}
                      aria-label="Nowe wydarzenie"
                      data-testid="calendar-create-mobile"
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  )}
                </>
              )}
            </div>
            )}
            {/* Desktop. Węższe ekrany (z menu bocznym to ~1000–1200 px treści) — dwa
                stałe rzędy: [nawigacja + tytuł] … [Asystent][Nowe][⋮] / [widoki][weekendy]
                · [Filtry][Zestawy] · [grupowanie Tablicy] + czipy zastosowanych filtrów.
                Szeroki ekran (≥1800 px) — jedna linia. Elementy zależne od widoku
                (grupowanie) stoją NA KOŃCU swojej grupy, a weekendy poza siatką są
                wyszarzone zamiast znikać — przełączanie widoków nie przesuwa reszty paska. */}
            {!mobile && (
              <>
                <div
                  className="order-2 ml-auto flex shrink-0 items-center gap-1.5 min-[1800px]:order-3"
                  data-testid="calendar-toolbar-actions"
                >
                  {assistantAllowed && (
                    <Button
                      variant={assistantOpen ? "secondary" : "outline"}
                      size="sm"
                      className="shrink-0"
                      aria-pressed={assistantOpen}
                      onClick={() => {
                        setActivityOpen(false);
                        setAssistantOpen((o) => !o);
                      }}
                      {...tip(
                        assistantOpen
                          ? "Zamknij panel asystenta"
                          : "Asystent AI — opisz zwykłym zdaniem, co zaplanować lub zmienić w kalendarzu"
                      )}
                      data-testid="assistant-toggle"
                    >
                      <Sparkles className="mr-1 h-4 w-4" /> Asystent
                    </Button>
                  )}
                  {editable && (
                    <Button
                      size="sm"
                      className="shrink-0"
                      onClick={() => openCreate()}
                      {...tip("Dodaj wydarzenie — otwiera pusty formularz", { shortcut: "N" })}
                      data-testid="calendar-create"
                    >
                      <Plus className="mr-1 h-4 w-4" /> Nowe wydarzenie
                    </Button>
                  )}
                  {/* „⋮”: Aktywność, Subskrybuj (ICS), Legenda — legenda otwiera się
                      jako popover pod tym przyciskiem (także skrótem „?”). */}
                  <div className="relative shrink-0">
                    <Button
                      ref={moreBtnRef}
                      variant={activityOpen ? "secondary" : "outline"}
                      size="icon"
                      className="h-9 w-9"
                      aria-label="Więcej: aktywność, subskrypcja ICS, legenda"
                      aria-haspopup="menu"
                      aria-expanded={moreMenu !== null}
                      data-testid="calendar-more"
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        // Prawą krawędzią do przycisku (menu ma max. 18rem) — nie wchodzi na panel boczny.
                        setMoreMenu(moreMenu ? null : { x: r.right - 288, y: r.bottom + 4 });
                      }}
                      {...tip("Więcej: aktywność, subskrypcja ICS, legenda i skróty")}
                    >
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                    {helpOpen && <HelpPopover cfg={cfg} onClose={() => setHelpOpen(false)} editable={editable} />}
                  </div>
                </div>
                <div className="order-3 h-0 basis-full min-[1800px]:hidden" aria-hidden />
                <div
                  className="order-4 mt-2 flex min-w-0 flex-wrap items-center gap-1.5 min-[1800px]:order-2 min-[1800px]:mt-0"
                  data-testid="calendar-toolbar-view"
                >
                  <SegmentedControl
                    label="Widok"
                    value={view}
                    onChange={(k) => changeView(k as ViewName)}
                    options={orderedViews.map((v) => ({
                      key: v.key,
                      label: v.label,
                      hint: v.key === view ? `Bieżący widok: ${v.label}` : `Przełącz na widok: ${v.label}`,
                      shortcut: v.keys[0].toUpperCase(),
                    }))}
                  />
                  <Button
                    variant={weekends && isFc ? "secondary" : "outline"}
                    size="icon"
                    className="h-9 w-9 shrink-0"
                    aria-pressed={weekends}
                    disabled={!isFc}
                    onClick={() => setWeekends(!weekends)}
                    aria-label={weekends ? "Ukryj weekendy" : "Pokaż weekendy"}
                    {...tip(
                      !isFc
                        ? "Weekendy dotyczą siatki (Miesiąc, Tydzień, Dzień, Lista)"
                        : weekends
                          ? "Ukryj soboty i niedziele — dni robocze dostaną więcej miejsca"
                          : "Pokaż soboty i niedziele w siatce",
                      { shortcut: "S" }
                    )}
                    data-testid="weekend-toggle"
                  >
                    {weekends ? <CalendarDays className="h-4 w-4" /> : <CalendarRange className="h-4 w-4" />}
                  </Button>
                  <span className="mx-0.5 h-6 w-px shrink-0 bg-border" aria-hidden />
                  <FiltersPopover
                    open={filtersOpen}
                    onOpenChange={setFiltersOpen}
                    count={activeFilterCount}
                    onClear={clearFilters}
                    left={filterLeft}
                    right={filterRight}
                  />
                  {cfg.features.filterSets && (
                    <FilterSets
                      current={currentFilterState}
                      onApply={applyFilterSet}
                      technicians={assignees}
                      createdByLabel={(id) => authorLabel(id, authorNames)}
                    />
                  )}
                  {isBoard && <span className="mx-0.5 h-6 w-px shrink-0 bg-border" aria-hidden />}
                  {isBoard && (
                    <SegmentedControl
                      label="Grupowanie tablicy"
                      value={boardGroup}
                      onChange={(k) => setBoardGroup(k as BoardGroupBy)}
                      tone="secondary"
                      options={[
                        { key: "status", label: "wg statusu", icon: ListChecks, hint: "Grupuj kolumny wg statusu wydarzenia" },
                        { key: "type", label: "wg typu", icon: Tags, hint: "Grupuj kolumny wg typu wydarzenia" },
                        {
                          key: "assignee",
                          label: cfg.assignees.labels.boardGroup,
                          icon: UserRound,
                          hint: `Kolumna = ${cfg.assignees.labels.one.toLowerCase()} (najbardziej obłożeni pierwsi)`,
                        },
                      ]}
                    />
                  )}
                </div>
              </>
            )}
            {/* Rząd zastosowanych filtrów — istnieje tylko, gdy coś ustawiono.
                Na telefonie siedzi w przyklejonym pasku (jedna linia, przewijana). */}
            {appliedChips.length > 0 && (
              <div
                className={cn(
                  "min-w-0",
                  // Desktop: w drugim rzędzie zaraz za [Filtry][Zestawy], a gdy brak
                  // miejsca (lub w trybie jednej linii) — własny rząd pod paskiem.
                  mobile ? "" : "order-5 mt-2 flex-1 basis-auto min-[1800px]:basis-full"
                )}
              >
                {appliedRow}
              </div>
            )}
          </div>

          {/* Strefa upuszczenia maila .msg — nasłuch na wrapperze, cel liczony per komórka */}
          <div
            ref={msgZoneRef}
            className={cn("relative min-w-0", fit && "flex min-h-0 flex-1 flex-col")}
            data-testid="calendar-msg-dropzone"
            {...msgDropProps}
          >
          {/* Tablica (kanban) — zamiast siatki FullCalendar */}
          {isBoard && (
            <div
              className={cn("alfa-calendar relative min-w-0", fit && "flex min-h-0 flex-1 flex-col")}
              data-fit={fit ? "true" : undefined}
              onTouchStart={onTouchStart}
              onTouchEnd={onTouchEnd}
            >
              {mobile && (
                <div className="mb-2">
                  <SegmentedControl
                    label="Grupowanie tablicy"
                    value={boardGroup}
                    onChange={(k) => setBoardGroup(k as BoardGroupBy)}
                    tone="secondary"
                    options={[
                      { key: "status", label: "wg statusu", icon: ListChecks, hint: "Grupuj kolumny wg statusu wydarzenia" },
                      { key: "type", label: "wg typu", icon: Tags, hint: "Grupuj kolumny wg typu wydarzenia" },
                      {
                        key: "assignee",
                        label: cfg.assignees.labels.boardGroup,
                        icon: UserRound,
                        hint: `Kolumna = ${cfg.assignees.labels.one.toLowerCase()} (najbardziej obłożeni pierwsi)`,
                      },
                    ]}
                  />
                </div>
              )}
              {!loadedOnce && <CalendarSkeleton columns={4} />}
              <CalendarBoard
                events={events}
                weather={weather}
                groupBy={boardGroup}
                editable={editable}
                loading={loading}
                onOpen={(ev) => openEvent(ev)}
                onContextMenu={handleBoardContextMenu}
                onMove={handleBoardMove}
                onCreate={editable ? () => openCreate() : undefined}
                columns={boardColumns}
                showTechBadges={cfg.features.billing || cfg.features.protocol}
                getAssignees={boardAssigneesOf}
                me={meTip}
                assigneeLabels={cfg.assignees.labels}
                assigneeOptions={boardAssigneeOptions}
                canReassign={canReassignOnBoard}
                renderCardMeta={cfg.features.leadPicker ? renderLeadMeta : undefined}
              />
            </div>
          )}

          {/* Planer trasy (mapa dnia) — zamiast siatki FullCalendar */}
          {isRoute && cfg.features.routePlanner && (
            <div
              className={cn("alfa-calendar relative min-w-0", fit && "flex min-h-0 flex-1 flex-col")}
              data-fit={fit ? "true" : undefined}
            >
              {!loadedOnce && <CalendarSkeleton columns={1} />}
              <RoutePlanner
                key={toDateStr(anchorDate)}
                date={toDateStr(anchorDate)}
                events={events}
                // Planer trasy żyje wyłącznie w dziale technicznym, więc `assignees`
                // to zawsze technicy; czyta z nich tylko id, imię i nazwisko.
                technicians={assignees as unknown as Technician[]}
                loading={loading}
                fit={fit}
                onOpenEvent={(ev) => openEvent(ev)}
                onAnnounce={announce}
              />
            </div>
          )}

          {/* Kalendarz */}
          {isFc && (
            <div
              ref={gridRef}
              className={cn("alfa-calendar relative", fit && "flex min-h-0 flex-1 flex-col")}
              data-fit={fit ? "true" : undefined}
              // FullCalendar sam dokleja `title` do „+N więcej”, linków dni i
              // przycisku zamknięcia popovera — w tym zakresie przejmuje je
              // nasz tooltip (patrz `data-tip-scope` w components/ui/tooltip).
              data-tip-scope=""
              onContextMenu={handleGridContextMenu}
              onTouchStart={onTouchStart}
              onTouchEnd={onTouchEnd}
              aria-busy={loading || undefined}
            >
              {!loadedOnce && <CalendarSkeleton columns={view === "timeGridDay" ? 1 : 7} />}
              <div className={cn(fit && "min-h-0 flex-1")}>
              <FullCalendar
                ref={calendarRef}
                plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
                locale={plLocale}
                initialView={view}
                initialDate={anchorDate}
                headerToolbar={false}
                firstDay={1}
                height={fit ? "100%" : "auto"}
                expandRows={fit}
                weekends={weekends}
                nowIndicator
                // Domyślnie FullCalendar nakłada równoległe wydarzenia na siebie z przesunięciem
                // — tytuły wchodzą jeden na drugi i nic nie da się przeczytać. Dzielimy slot na
                // kolumny: pojedyncze wydarzenie ma pełną szerokość, równoległe dzielą ją po równo.
                slotEventOverlap={false}
                slotMinTime="06:00:00"
                slotMaxTime="20:00:00"
                slotDuration="00:30:00"
                scrollTime="07:00:00"
                // Miesiąc na telefonie: kafelki są paskami (CSS), więc mieści się ich
                // więcej niż dwa; reszta idzie w „+N”, które prowadzi do widoku Dnia.
                dayMaxEvents={mobile ? 4 : fit ? true : 3}
                weekNumbers={!mobile}
                weekText="T"
                eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
                // Rynna godzin na telefonie ma 40 px — mieści się „7”, nie „07:00”.
                slotLabelFormat={
                  mobile
                    ? { hour: "numeric", minute: "2-digit", omitZeroMinute: true, hour12: false }
                    : { hour: "2-digit", minute: "2-digit", hour12: false }
                }
                dayPopoverFormat={{ weekday: "long", day: "numeric", month: "long" }}
                // Wąskie ekrany: ograniczamy liczbę kolumn na nakładających się
                // wydarzeniach (reszta w „+N”) i skracamy godzinę do samego początku.
                views={mobile ? MOBILE_VIEW_OPTIONS : undefined}
                moreLinkClick={handleMoreLinkClick}
                dateClick={handleDateClick}
                // Numer dnia (i nagłówek kolumny) jako link do widoku Dnia — pewny
                // cel dotyku obok tapnięcia w wolne miejsce komórki.
                navLinks={mobile}
                navLinkDayClick={mobile ? openDay : undefined}
                editable={editable}
                eventStartEditable={editable}
                eventDurationEditable={editable}
                selectable={editable}
                selectMirror
                unselectAuto
                events={fcEvents}
                eventContent={renderEventContent}
                eventClick={handleEventClick}
                eventDidMount={handleEventDidMount}
                eventWillUnmount={handleEventWillUnmount}
                select={handleSelect}
                eventDrop={handleMove}
                eventResize={handleMove}
                // FullCalendar porównuje ViewContext upuszczenia z kontekstem komponentu, a ten
                // dostaje NOWĄ tożsamość przy każdym przeliczeniu opcji (czyli przy każdym
                // renderze tej strony — handlery to świeże domknięcia). Gdy cokolwiek przerysuje
                // kalendarz w TRAKCIE przeciągania (pasek dojazdu spod kursora, batch pogody),
                // `receivingContext !== initialContext` i zamiast `eventDrop` lecą
                // `eventRemove` + `eventAdd`/`eventReceive`: kafelek zostaje w nowym miejscu,
                // ale PATCH /move nigdy nie wychodzi i po odświeżeniu termin wraca stary.
                // Aplikacja nie ma zewnętrznych źródeł przeciągania, więc `eventReceive` może
                // znaczyć wyłącznie „to było zwykłe przeniesienie” — obsługujemy je tak samo.
                eventReceive={handleMove}
                datesSet={handleDatesSet}
                noEventsContent={() => (
                  <EmptyState
                    title={
                      activeFilterCount
                        ? "Brak wydarzeń pasujących do filtrów"
                        : view === "timeGridDay"
                          ? "Brak wydarzeń tego dnia"
                          : "Brak wydarzeń w tym tygodniu"
                    }
                    onCreate={editable ? () => openCreate() : undefined}
                    onClearFilters={activeFilterCount ? clearFilters : undefined}
                    onNext={navNext}
                  />
                )}
                moreLinkContent={(a) => (mobile ? `+${a.num}` : `+${a.num} więcej`)}
                moreLinkHint={(n) => `Pokaż pozostałe ${eventsCount(n)} tego dnia`}
                navLinkHint={(t) => `Przejdź do dnia: ${t}`}
                closeHint="Zamknij listę wydarzeń dnia"
                eventHint="Wydarzenie"
              />
              </div>
              {/* Pusty stan w siatce (mies./tydz.) — subtelny pasek pod siatką */}
              {loadedOnce && !loading && visibleCount === 0 && view !== "listWeek" && (
                <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
                  <CalendarX2 className="h-3.5 w-3.5" aria-hidden />
                  {activeFilterCount ? "Brak wydarzeń pasujących do filtrów." : "Brak wydarzeń w tym okresie."}
                  {activeFilterCount > 0 && (
                    <button type="button" onClick={clearFilters} className="font-medium underline">
                      Wyczyść filtry
                    </button>
                  )}
                  {editable && (
                    <button type="button" onClick={() => openCreate()} className="font-medium underline">
                      Nowe wydarzenie
                    </button>
                  )}
                </div>
              )}
            </div>
          )}


          {/* „Czytam mail…" — pasek u dołu strefy zamiast nakładki na kalendarz */}
          {msgBusy && (
            <div
              className="pointer-events-none absolute inset-x-0 bottom-2 z-30 flex justify-center"
              data-testid="calendar-msg-busy"
              aria-live="polite"
            >
              <span className="inline-flex items-center gap-2 rounded-full border bg-background px-3 py-1.5 text-xs shadow-md">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" aria-hidden />
                <Mail className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                Czytam mail…
              </span>
            </div>
          )}
          </div>
        </div>

        {/* Panel Aktywność. Poniżej lg grid ma jedną kolumnę, więc zwykła karta
            lądowała pod całym kalendarzem (kilka ekranów niżej) — na telefonie
            wchodzi więc arkuszem dolnym, jak filtry i asystent. */}
        {activityOpen &&
          (mobile ? (
            <div className="fixed inset-0 z-50 flex flex-col justify-end md:hidden" data-testid="activity-sheet">
              <button
                type="button"
                className="absolute inset-0 bg-black/40"
                aria-label="Zamknij aktywność"
                onClick={() => setActivityOpen(false)}
              />
              <div className="alfa-toast relative max-h-[85vh] overflow-hidden rounded-t-2xl border-t bg-card shadow-2xl">
                <div className="mx-auto mb-1 mt-2 h-1 w-10 rounded-full bg-muted-foreground/30" aria-hidden />
                <ActivityPanel
                  entries={activity}
                  loading={activityLoading}
                  onClose={() => setActivityOpen(false)}
                  onOpenEvent={(id) => void openEventById(id)}
                  onRefresh={() => void loadActivity()}
                  sheet
                />
              </div>
            </div>
          ) : (
            <ActivityPanel
              entries={activity}
              loading={activityLoading}
              onClose={() => setActivityOpen(false)}
              onOpenEvent={(id) => void openEventById(id)}
              onRefresh={() => void loadActivity()}
            />
          ))}

        {/* Panel wydarzenia — zwęża kalendarz zamiast go zasłaniać */}
        {dialogOpen && eventEditor()}

        {/* Panel Asystent (wg status.allowed) */}
        {assistantOpen && assistantAllowed && (
          <AssistantDrawer
            onClose={closeAssistant}
            onPreviewRange={onAssistantPreview}
            onEventsChanged={onAssistantEventsChanged}
            onEditProposal={onAssistantEditProposal}
            onEditEvent={onAssistantEditEvent}
            onOpenEvent={(id) => void openEventById(id)}
          />
        )}
      </div>

      {/* Pas dojazdu — widoczny tylko pod kursorem, nie łapie zdarzeń myszy */}
      {band && !ctxMenu && !panelBusy && (
        <div
          className="cal-travel-band"
          data-testid="travel-band"
          style={{ left: band.left, top: band.top, width: band.width, height: band.height }}
          data-clipped={band.clipped ? "true" : undefined}
          aria-hidden
        >
          <span className="cal-travel-band-label">{band.label}</span>
        </div>
      )}

      {/* Menu kontekstowe (prawy przycisk na wydarzeniu / pustym dniu) */}
      <ContextMenu
        open={ctxMenu !== null}
        x={ctxMenu?.x ?? 0}
        y={ctxMenu?.y ?? 0}
        items={ctxItems}
        onClose={closeCtxMenu}
        header={
          ctxMenu?.kind === "event"
            ? ctxMenu.ev.title
            : ctxMenu?.kind === "slot"
              ? "Nowe wydarzenie"
              : undefined
        }
        headerIcon={
          ctxMenu?.kind === "event"
            ? EVENT_TYPE_META[ctxMenu.ev.type]?.icon ?? Building2
            : ctxMenu?.kind === "slot"
              ? CalendarPlus
              : undefined
        }
        headerIconColor={ctxMenu?.kind === "event" ? typeColor(ctxMenu.ev.type) : undefined}
        subheader={
          ctxMenu?.kind === "event"
            ? fmtRange(ctxMenu.ev.startAt, ctxMenu.ev.endAt, ctxMenu.ev.allDay)
            : ctxMenu?.kind === "slot"
              ? fmtRange(ctxMenu.startAt, ctxMenu.endAt, ctxMenu.allDay)
              : undefined
        }
      />

      {/* Menu „⋯” (mobile) — ten sam komponent co menu kontekstowe, kotwiczony
          pod przyciskiem zamiast pod kursorem. */}
      <ContextMenu
        open={moreMenu !== null}
        x={moreMenu?.x ?? 0}
        y={moreMenu?.y ?? 0}
        items={moreItems.map((it) => ({
          ...it,
          onSelect: () => {
            closeMoreMenu();
            it.onSelect?.();
          },
        }))}
        onClose={closeMoreMenu}
        header="Kalendarz"
        headerIcon={CalendarDays}
      />

      {/* Legenda i skróty na telefonie — arkusz dolny (na desktopie to popover
          pod przyciskiem „?”, którego na mobile w pasku nie ma). */}
      {mobile && helpOpen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end md:hidden">
          <button
            type="button"
            className="absolute inset-0 bg-black/40"
            aria-label="Zamknij pomoc"
            onClick={() => setHelpOpen(false)}
          />
          <HelpPopover cfg={cfg} onClose={() => setHelpOpen(false)} editable={editable} sheet />
        </div>
      )}

      {/* „Przenieś…” — zmiana terminu bez drag&drop (ta sama trasa: PATCH /move) */}
      <MoveEventDialog
        event={moveTarget}
        onClose={() => setMoveTarget(null)}
        onMove={(date, time) => {
          if (moveTarget) void moveEventTo(moveTarget, date, time);
        }}
      />

      {/* Usuwanie z menu kontekstowego — ta sama ścieżka co „Usuń” w dialogu */}
      <CalendarDeletePrompt
        event={deleteTarget}
        onCancel={() => setDeleteTarget(null)}
        onDeleted={handleDeleted}
      />

      {/* Podmiana wydarzenia w panelu, który ma niezapisane zmiany */}
      <AlertDialog open={pendingOpen !== null} onOpenChange={(o) => !o && setPendingOpen(null)}>
        <AlertDialogContent className="motion-reduce:animate-none" data-testid="swap-event-prompt">
          <AlertDialogHeader>
            <AlertDialogTitle>Panel ma niezapisane zmiany</AlertDialogTitle>
            <AlertDialogDescription>Zamknięcie panelu lub otwarcie innego wydarzenia je porzuci.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Zostań w panelu</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault();
                const next = pendingOpen;
                setPendingOpen(null);
                dialogDirtyRef.current = false;
                next?.();
              }}
            >
              Porzuć zmiany
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Arkusz filtrów (mobile) */}
      {mobile && filtersOpen && (
        <FiltersSheet
          count={activeFilterCount}
          onClear={clearFilters}
          onClose={() => setFiltersOpen(false)}
        >
          {isFc && (
            <button
              type="button"
              aria-pressed={weekends}
              onClick={() => setWeekends(!weekends)}
              className="flex h-11 items-center gap-2 rounded-md border px-3 text-sm font-medium"
              data-testid="weekend-toggle-mobile"
            >
              {weekends ? <CalendarDays className="h-4 w-4" /> : <CalendarRange className="h-4 w-4" />}
              {weekends ? "Weekendy widoczne" : "Weekendy ukryte (więcej miejsca)"}
            </button>
          )}
          {filterLeft}
          {filterRight}
        </FiltersSheet>
      )}

      {/* Toasty */}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      <IcsDialog open={icsOpen} onClose={() => setIcsOpen(false)} notify={notify} />

      {/* Link do listy obiektów — dla wygody planowania. Na desktopie ta sama
          informacja siedzi w pomocy „?” (siatka zajmuje pełną wysokość okna). */}
      <p className="text-xs text-muted-foreground lg:hidden">
        Wydarzenia powiązane z obiektem są też widoczne w zakładce „Kalendarz” na{" "}
        <Link to="/objects" className="underline">karcie obiektu</Link>.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pod-komponenty strony
// ---------------------------------------------------------------------------

interface SegmentedOption {
  key: string;
  label: string;
  icon?: typeof Tags;
  /** Treść tooltipa (domyślnie pełna etykieta — przydatne przy skróconych nazwach). */
  hint?: string;
  /** Skrót klawiszowy pokazany po prawej stronie tooltipa. */
  shortcut?: string;
}

/** Grupa radio (segmented) z nawigacją strzałkami / Home / End. */
function SegmentedControl({
  label,
  value,
  onChange,
  options,
  tone = "primary",
}: {
  label: string;
  value: string;
  onChange: (key: string) => void;
  options: SegmentedOption[];
  tone?: "primary" | "secondary";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = options.findIndex((o) => o.key === value);
    let next = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (idx + 1) % options.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (idx - 1 + options.length) % options.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = options.length - 1;
    if (next < 0) return;
    e.preventDefault();
    e.stopPropagation();
    onChange(options[next].key);
    const btn = ref.current?.querySelectorAll<HTMLButtonElement>("button[role=radio]")[next];
    btn?.focus();
  };
  return (
    <div
      ref={ref}
      className="inline-flex gap-0.5 rounded-md border bg-muted/50 p-0.5"
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            {...tip(o.hint ?? o.label, { shortcut: o.shortcut })}
            onClick={() => onChange(o.key)}
            className={cn(
              "inline-flex h-9 items-center gap-1 rounded px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-8",
              active
                ? tone === "primary"
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "bg-background text-foreground shadow-sm ring-1 ring-border"
                : "text-muted-foreground hover:bg-background hover:text-foreground"
            )}
          >
            {o.icon && <o.icon className="h-3.5 w-3.5" aria-hidden />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Skeleton nakładany na siatkę przy pierwszym ładowaniu (stabilna wysokość). */
function CalendarSkeleton({ columns }: { columns: number }) {
  return (
    <div
      className="cal-skeleton"
      style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }}
      role="status"
      aria-label="Ładowanie kalendarza"
    >
      {Array.from({ length: columns * (columns === 1 ? 1 : 3) }).map((_, i) => (
        <div key={i} className="cal-skeleton-cell">
          <div className="cal-skeleton-bar w40" style={{ animationDelay: `${(i % 7) * 80}ms` }} />
          {i % 3 !== 1 && <div className="cal-skeleton-bar w80" style={{ animationDelay: `${(i % 7) * 80 + 120}ms` }} />}
          {i % 4 === 0 && <div className="cal-skeleton-bar w60" style={{ animationDelay: `${(i % 7) * 80 + 240}ms` }} />}
        </div>
      ))}
    </div>
  );
}

function EmptyState({
  title,
  onCreate,
  onClearFilters,
  onNext,
}: {
  title: string;
  onCreate?: () => void;
  onClearFilters?: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <CalendarX2 className="h-8 w-8 text-muted-foreground/50" aria-hidden />
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="text-xs text-muted-foreground">
        Przejdź do następnego tygodnia strzałką <kbd className="alfa-kbd">→</kbd>
        {onClearFilters ? " albo wyczyść filtry." : onCreate ? " albo zaplanuj coś nowego." : "."}
      </p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <Button variant="outline" size="sm" onClick={onNext}>
          Następny okres <ChevronRight className="ml-1 h-4 w-4" />
        </Button>
        {onClearFilters && (
          <Button variant="outline" size="sm" onClick={onClearFilters}>
            <FilterX className="mr-1 h-4 w-4" /> Wyczyść filtry
          </Button>
        )}
        {onCreate && (
          <Button size="sm" onClick={onCreate}>
            <Plus className="mr-1 h-4 w-4" /> Nowe wydarzenie
          </Button>
        )}
      </div>
    </div>
  );
}

/** Popover pomocy: legenda kolorów/statusów, gesty, skróty. */
function HelpPopover({
  cfg,
  onClose,
  editable,
  sheet = false,
}: {
  cfg: CalendarConfig;
  onClose: () => void;
  editable: boolean;
  /** Wariant mobilny: arkusz dolny zamiast popovera przy przycisku „?”. */
  sheet?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      // klik w przycisk „?” obsługuje toggle rodzica
      if ((t as HTMLElement).closest?.('[aria-label="Pomoc: legenda i skróty"]')) return;
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onClose]);
  const shortcuts: [string[], string][] = [
    [["T"], "Dziś"],
    [["←", "→"], "Poprzedni / następny okres"],
    [["J", "K"], "jak wyżej (styl Gmail)"],
    [["M"], "Miesiąc"],
    [["W"], "Tydzień"],
    [["D"], "Dzień"],
    [["L", "A"], "Lista (agenda)"],
    [["B"], "Tablica"],
    [["S"], "Weekendy (sob./niedz.) wł./wył."],
    ...(cfg.features.filterSets
      ? ([[["F"], "Zestawy filtrów (zapisane kombinacje)"]] as [string[], string][])
      : []),
    ...(editable ? ([[["N", "C"], "Nowe wydarzenie"]] as [string[], string][]) : []),
    [["Esc"], "Zamknij panel / menu / pomoc"],
    [["?"], "Ta ściąga"],
  ];
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Legenda i skróty"
      className={cn(
        "alfa-pop overflow-y-auto border bg-popover text-sm text-popover-foreground shadow-xl",
        sheet
          ? "relative z-50 max-h-[85vh] rounded-t-2xl border-t p-4 pb-6"
          : "absolute right-0 top-11 z-40 max-h-[calc(100vh-12rem)] w-[26rem] max-w-[calc(100vw-2rem)] rounded-lg p-4"
      )}
    >
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-semibold">Legenda i skróty</h3>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose} aria-label="Zamknij pomoc">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className={cn("grid gap-4", sheet ? "grid-cols-1" : "grid-cols-2")}>
        <div className="space-y-3">
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Typy</p>
            <ul className="alfa-calendar space-y-1">
              {cfg.typeOrder.map((t) => {
                const m = EVENT_TYPE_META[t];
                return (
                  <li key={t} className="flex items-center gap-2 text-xs">
                    <span className="h-3 w-1 rounded-sm" style={{ background: typeColor(t) }} aria-hidden />
                    <m.icon className="h-3.5 w-3.5" style={{ color: typeColor(t) }} aria-hidden />
                    {m.label}
                  </li>
                );
              })}
            </ul>
          </div>
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Statusy</p>
            <ul className="space-y-1">
              {cfg.statusOrder.map((s) => (
                <li key={s} className="flex items-start gap-2 text-xs">
                  <span className={cn("rounded-full px-1.5 py-px text-[10px] font-semibold", EVENT_STATUS_META[s].badge)}>
                    {EVENT_STATUS_META[s].label}
                  </span>
                  <span className="text-muted-foreground">{EVENT_STATUS_META[s].hint}</span>
                </li>
              ))}
              <li className="flex items-center gap-2 text-xs">
                <AlertTriangle className="h-3.5 w-3.5 text-red-500" aria-hidden />
                <span className="text-muted-foreground">po terminie — zaplanowane, minął koniec</span>
              </li>
            </ul>
          </div>
        </div>
        <div className="space-y-3">
          {sheet && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Dotyk</p>
              <ul className="space-y-1 text-xs text-muted-foreground">
                <li className="flex gap-2"><MousePointerClick className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Tapnięcie — panel wydarzenia</span></li>
                <li className="flex gap-2"><MousePointerClick className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Przytrzymanie (pół sekundy) — menu wydarzenia: status, „Przenieś…”, duplikat, usuń</span></li>
                <li className="flex gap-2"><MoveRight className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Przesunięcie palcem w bok — poprzedni / następny okres</span></li>
                <li className="flex gap-2"><CalendarDays className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Tapnięcie w tytuł okresu — skok na dowolną datę</span></li>
              </ul>
            </div>
          )}
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Mysz</p>
            <ul className="space-y-1 text-xs text-muted-foreground">
              <li className="flex gap-2"><MousePointerClick className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Klik — panel wydarzenia; dwuklik — od razu edycja</span></li>
              <li className="flex gap-2"><MousePointerClick className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Prawy przycisk — menu (status, duplikat, usuń)</span></li>
              {editable && (
                <>
                  <li className="flex gap-2"><MousePointerClick className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Przeciągnij — przenieś; krawędź — zmień długość</span></li>
                  <li className="flex gap-2"><MousePointerClick className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Zaznacz dni/godziny — nowe wydarzenie</span></li>
                </>
              )}
              <li className="flex gap-2"><Filter className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>Alt+klik / dwuklik na chipie — tylko ten typ</span></li>
            </ul>
          </div>
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Klawiatura</p>
            <ul className="space-y-1">
              {shortcuts.map(([keys, desc]) => (
                <li key={desc} className="flex items-center gap-2 text-xs">
                  <span className="flex w-16 shrink-0 gap-1">
                    {keys.map((k) => (
                      <kbd key={k} className="alfa-kbd">{k}</kbd>
                    ))}
                  </span>
                  <span className="text-muted-foreground">{desc}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
      <p className="mt-3 border-t pt-2 text-[11px] text-muted-foreground">
        Wydarzenia powiązane z obiektem są też widoczne w zakładce „Kalendarz” na{" "}
        <Link to="/objects" className="underline">karcie obiektu</Link>.
      </p>
    </div>
  );
}

/**
 * „Przenieś…” — data i godzina wprost, plus skróty o dzień/tydzień. Alternatywa dla
 * przeciągania, które na dotyku wymaga trafienia w kilkupikselowy kafelek.
 */
function MoveEventDialog({
  event,
  onClose,
  onMove,
}: {
  event: CalendarEvent | null;
  onClose: () => void;
  onMove: (date: string, time: string | null) => void;
}) {
  const start = event ? parseLocal(event.startAt) : null;
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  useEffect(() => {
    if (!event || !start) return;
    setDate(toDateStr(start));
    setTime(event.allDay ? "" : toDateTimeStr(start).slice(11, 16));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event?.id, event?.startAt]);
  if (!event) return null;
  const shift = (days: number) => {
    const d = parseLocal(date || toDateStr(new Date()));
    d.setDate(d.getDate() + days);
    setDate(toDateStr(d));
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm" data-testid="move-event-dialog">
        <DialogHeader>
          <DialogTitle>Przenieś wydarzenie</DialogTitle>
          <DialogDescription className="truncate">
            {event.title} · obecnie {fmtShort(event.startAt, event.allDay)}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {[
              [1, "+1 dzień"],
              [7, "+1 tydz."],
              [-1, "−1 dzień"],
              [-7, "−1 tydz."],
            ].map(([d, label]) => (
              <Button
                key={label as string}
                type="button"
                variant="outline"
                className="h-10 flex-1 px-2 text-xs"
                onClick={() => shift(d as number)}
              >
                {label as string}
              </Button>
            ))}
          </div>
          <div className="flex gap-2">
            <label className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
              Data
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                data-testid="move-event-date"
                className="mt-1 h-11 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            {!event.allDay && (
              <label className="w-28 shrink-0 text-xs font-medium text-muted-foreground">
                Godzina
                <input
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  data-testid="move-event-time"
                  className="mt-1 h-11 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
            )}
          </div>
          <p className="text-xs text-muted-foreground">Długość wydarzenia zostaje bez zmian.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" className="h-11" onClick={onClose}>
            Anuluj
          </Button>
          <Button
            className="h-11"
            disabled={!date}
            onClick={() => onMove(date, event.allDay ? null : time || null)}
            data-testid="move-event-confirm"
          >
            Przenieś
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Skok na datę spod tytułu okresu (mobile). Natywny `<input type="date">` daje
 * systemowy wybór daty — bez własnego mini-kalendarza i bez ryzyka, że kafelki
 * wyboru będą mniejsze od palca.
 */
function DateJump({ onClose, onPick }: { onClose: () => void; onPick: (d: Date) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState(() => toDateStr(new Date()));
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      // klik w tytuł obsługuje toggle rodzica
      if ((t as HTMLElement).closest?.('[data-testid="calendar-title-button"]')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);
  const go = () => {
    const [y, m, d] = value.split("-").map(Number);
    if (!y || !m || !d) return;
    onPick(new Date(y, m - 1, d));
  };
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Skocz na datę"
      className="alfa-pop absolute inset-x-0 top-11 z-40 rounded-lg border bg-popover p-2 shadow-xl"
      data-testid="calendar-date-jump"
    >
      <div className="flex items-center gap-2">
        <input
          type="date"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") go();
          }}
          aria-label="Data"
          autoFocus
          className="h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button className="h-11 shrink-0" onClick={go}>
          Idź
        </Button>
      </div>
    </div>
  );
}

/** Arkusz dolny z filtrami (mobile). */
function FiltersSheet({
  count,
  onClear,
  onClose,
  children,
}: {
  count: number;
  onClear: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end md:hidden">
      <button type="button" className="absolute inset-0 bg-black/40" aria-label="Zamknij filtry" onClick={onClose} />
      <div
        role="dialog"
        aria-label="Filtry"
        className="alfa-toast relative max-h-[85vh] overflow-y-auto rounded-t-2xl border-t bg-card p-4 pb-6 shadow-2xl"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-muted-foreground/30" aria-hidden />
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold">
            Filtry{count > 0 && <span className="ml-1 text-muted-foreground">({count})</span>}
          </h3>
          <Button variant="ghost" size="icon" className="h-10 w-10" onClick={onClose} aria-label="Zamknij">
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-col gap-3 [&_select]:h-11 [&_select]:w-full">{children}</div>
        <div className="mt-4 flex gap-2">
          <Button variant="outline" className="h-11 flex-1" onClick={onClear} disabled={count === 0}>
            <FilterX className="mr-1 h-4 w-4" /> Wyczyść
          </Button>
          <Button className="h-11 flex-1" onClick={onClose}>
            Pokaż wyniki
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Stos toastów (błędy z „Ponów”, „Usunięto · Przywróć”). */
function ToastStack({ toasts, onDismiss }: { toasts: CalendarToast[]; onDismiss: (id: number) => void }) {
  if (!toasts.length) return null;
  return (
    <div className="pointer-events-none fixed bottom-4 left-1/2 z-[70] flex w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-2">
      {toasts.map((t) => {
        const ActionIcon = t.action?.icon;
        return (
          <div
            key={t.id}
            role={t.kind === "error" ? "alert" : "status"}
            className={cn(
              "alfa-toast pointer-events-auto flex items-center gap-3 rounded-md border bg-popover px-3 py-2 text-sm shadow-lg",
              t.kind === "error" && "border-red-300 dark:border-red-500/40"
            )}
          >
            {t.kind === "error" ? (
              <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-300" aria-hidden />
            ) : (
              <Trash2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="min-w-0 flex-1">{t.message}</span>
            {t.action && (
              <Button
                size="sm"
                variant="secondary"
                className="h-8"
                onClick={() => {
                  onDismiss(t.id);
                  t.action?.onClick();
                }}
              >
                {ActionIcon && <ActionIcon className="mr-1 h-4 w-4" />} {t.action.label}
              </Button>
            )}
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => onDismiss(t.id)} aria-label="Zamknij">
              <X className="h-4 w-4" />
            </Button>
          </div>
        );
      })}
    </div>
  );
}

/** Chipy statusów (multi) z licznikami wydarzeń w bieżącym zakresie. */
function StatusFilter({
  value,
  counts,
  order,
  onChange,
}: {
  value: Set<CalendarEventStatus>;
  counts: Record<CalendarEventStatus, number>;
  order: CalendarEventStatus[];
  onChange: (next: Set<CalendarEventStatus>) => void;
}) {
  const toggle = (s: CalendarEventStatus, only: boolean) => {
    if (only) {
      onChange(value.size === 1 && value.has(s) ? new Set() : new Set([s]));
      return;
    }
    const n = new Set(value);
    if (n.has(s)) n.delete(s);
    else n.add(s);
    onChange(n);
  };
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Statusy">
      {order.map((s) => {
        const m = EVENT_STATUS_META[s];
        const active = value.has(s);
        const dimmed = value.size > 0 && !active;
        const count = counts[s] ?? 0;
        return (
          <button
            key={s}
            type="button"
            aria-pressed={active}
            onClick={(e) => toggle(s, e.altKey)}
            onDoubleClick={(e) => {
              e.preventDefault();
              toggle(s, true);
            }}
            {...tip(
              `${m.label} — ${eventsCount(count)} w tym okresie\n${m.hint}\n${
                active ? "Kliknij, by zdjąć filtr" : "Kliknij, by pokazać tylko ten status"
              }`
            )}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-7",
              active
                ? cn("border-transparent shadow-sm", m.badge)
                : cn(
                    "border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                    dimmed && "opacity-60"
                  )
            )}
          >
            <span className={cn("h-2 w-2 rounded-full", STATUS_DOT[s])} aria-hidden />
            {m.label}
            <span
              className={cn(
                "rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums",
                active ? "bg-background/70 text-foreground" : "bg-muted text-muted-foreground"
              )}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Chipy rozliczenia (multi) z licznikami — jak StatusFilter; „Bez rozliczenia” = NULL. */
function BillingFilter({
  value,
  counts,
  onChange,
}: {
  value: Set<BillingFilterValue>;
  counts: Record<BillingFilterValue, number>;
  onChange: (next: Set<BillingFilterValue>) => void;
}) {
  const toggle = (b: BillingFilterValue, only: boolean) => {
    if (only) {
      onChange(value.size === 1 && value.has(b) ? new Set() : new Set([b]));
      return;
    }
    const n = new Set(value);
    if (n.has(b)) n.delete(b);
    else n.add(b);
    onChange(n);
  };
  const chips: { key: BillingFilterValue; label: string; icon: typeof Banknote; badge: string; hint: string }[] = [
    ...BILLING_ORDER.map((b) => ({
      key: b as BillingFilterValue,
      label: BILLING_META[b].label,
      icon: BILLING_META[b].icon,
      badge: BILLING_META[b].badge,
      hint: BILLING_META[b].hint,
    })),
    {
      key: "none",
      label: "Bez rozliczenia",
      icon: CircleDashed,
      badge: "bg-muted text-foreground",
      hint: "nieuzupełnione (bez urlopów, biura i przygotowania)",
    },
  ];
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Rozliczenie">
      {chips.map((c) => {
        const active = value.has(c.key);
        const dimmed = value.size > 0 && !active;
        const count = counts[c.key] ?? 0;
        const Icon = c.icon;
        return (
          <button
            key={c.key}
            type="button"
            data-testid={`billing-filter-${c.key}`}
            aria-pressed={active}
            onClick={(e) => toggle(c.key, e.altKey)}
            onDoubleClick={(e) => {
              e.preventDefault();
              toggle(c.key, true);
            }}
            {...tip(
              `${c.label} — ${eventsCount(count)} w tym okresie\n${c.hint}\n${
                active ? "Kliknij, by zdjąć filtr" : "Kliknij, by pokazać tylko te wydarzenia"
              }`
            )}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-7",
              active
                ? cn("border-transparent shadow-sm", c.badge)
                : cn(
                    "border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                    dimmed && "opacity-60"
                  )
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {c.label}
            <span
              className={cn(
                "rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums",
                active ? "bg-background/70 text-foreground" : "bg-muted text-muted-foreground"
              )}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Filtr protokołu: wszystkie / z protokołem / bez protokołu (tylko wykonane prace). */
function ProtocolFilter({
  value,
  counts,
  onChange,
}: {
  value: ProtocolFilterValue;
  counts: { with: number; without: number };
  onChange: (next: ProtocolFilterValue) => void;
}) {
  const opts: { key: ProtocolFilterValue; label: string; icon?: typeof FileCheck2; count?: number; hint: string }[] = [
    { key: "", label: "Wszystkie", hint: "bez filtra protokołu" },
    {
      key: "with",
      label: "Z protokołem",
      icon: FileCheck2,
      count: counts.with,
      hint: "wydarzenia z przypiętym protokołem",
    },
    {
      key: "without",
      label: "Bez protokołu",
      icon: FileX,
      count: counts.without,
      hint: "wykonane serwisy/montaże/demontaże/konserwacje/wizje bez protokołu",
    },
  ];
  return (
    <div className="inline-flex rounded-full border bg-background p-0.5" role="group" aria-label="Protokół">
      {opts.map((o) => {
        const active = value === o.key;
        const Icon = o.icon;
        return (
          <button
            key={o.key || "all"}
            type="button"
            data-testid={`protocol-filter-${o.key || "all"}`}
            aria-pressed={active}
            onClick={() => onChange(active && o.key ? "" : o.key)}
            {...tip(
              `Filtr protokołu: ${o.label.toLowerCase()}${o.count != null ? ` — ${eventsCount(o.count)} w tym okresie` : ""}\n${o.hint}`
            )}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-6",
              active ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {Icon && <Icon className="h-3.5 w-3.5" aria-hidden />}
            {o.label}
            {o.count != null && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums",
                  active ? "bg-background/25" : "bg-muted text-muted-foreground"
                )}
              >
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Filtr realizacji: wszystkie / z realizacją / bez realizacji.
 * „Bez realizacji” liczy tylko typy objęte automatem (serwis, montaż, wizja,
 * demontaż, konserwacja) — dla urlopu/biura/przygotowania realizacja nie powstaje.
 */
function RealizationFilter({
  value,
  counts,
  onChange,
}: {
  value: RealizationFilterValue;
  counts: { with: number; without: number };
  onChange: (next: RealizationFilterValue) => void;
}) {
  const opts: { key: RealizationFilterValue; label: string; icon?: typeof Receipt; count?: number; hint: string }[] = [
    { key: "", label: "Wszystkie", hint: "bez filtra realizacji" },
    {
      key: "with",
      label: "Z realizacją",
      icon: Receipt,
      count: counts.with,
      hint: "wydarzenia powiązane z realizacją",
    },
    {
      key: "without",
      label: "Bez realizacji",
      icon: ReceiptText,
      count: counts.without,
      hint: "serwisy/montaże/demontaże/konserwacje/wizje bez powiązanej realizacji",
    },
  ];
  return (
    <div className="inline-flex rounded-full border bg-background p-0.5" role="group" aria-label="Realizacja">
      {opts.map((o) => {
        const active = value === o.key;
        const Icon = o.icon;
        return (
          <button
            key={o.key || "all"}
            type="button"
            data-testid={`realization-filter-${o.key || "all"}`}
            aria-pressed={active}
            onClick={() => onChange(active && o.key ? "" : o.key)}
            {...tip(
              `Filtr realizacji: ${o.label.toLowerCase()}${o.count != null ? ` — ${eventsCount(o.count)} w tym okresie` : ""}\n${o.hint}`
            )}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-6",
              active ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {Icon && <Icon className="h-3.5 w-3.5" aria-hidden />}
            {o.label}
            {o.count != null && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums",
                  active ? "bg-background/25" : "bg-muted text-muted-foreground"
                )}
              >
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

const STATUS_DOT: Record<CalendarEventStatus, string> = {
  planned: "bg-sky-500",
  confirmed: "bg-emerald-500",
  done: "bg-slate-400",
  cancelled: "bg-red-500",
};

/**
 * Filtr przypisanych (technicy albo handlowcy): przycisk-popover z multi-wyborem,
 * inline w arkuszu mobile. Teksty przychodzą z `cfg.assignees.labels`.
 */
function AssigneeFilter({
  assignees,
  labels,
  value,
  onLeave,
  onChange,
  inline,
  touch,
  myId = null,
  onlyMine = false,
}: {
  assignees: AssigneeRef[];
  labels: CalendarConfig["assignees"]["labels"];
  value: Set<number>;
  onLeave: Set<number>;
  onChange: (next: Set<number>) => void;
  inline?: boolean;
  /** Arkusz mobilny — wyższe wiersze i dłuższa lista pod palec. */
  touch?: boolean;
  /** Osoba zalogowanego konta: „(Ty)” i pierwsza na liście. */
  myId?: number | null;
  /** Przełącznik „Tylko moje” nad listą (dział techniczny; handlowy ma „Moje / Wszyscy”). */
  onlyMine?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    searchRef.current?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const selected = assignees.filter((t) => value.has(t.id));
  const label =
    selected.length === 0
      ? labels.many
      : selected.length <= 2
        ? `${labels.many}: ${selected.map((t) => t.lastName || t.firstName).join(", ")}`
        : `${labels.many} (${selected.length})`;
  const needle = q.trim().toLowerCase();
  const filtered = needle
    ? assignees.filter((t) => `${t.firstName} ${t.lastName}`.toLowerCase().includes(needle))
    : assignees;
  const list = myId != null ? [...filtered.filter((t) => t.id === myId), ...filtered.filter((t) => t.id !== myId)] : filtered;
  const meListed = myId != null && assignees.some((t) => t.id === myId);
  const mineOn = meListed && myId != null && value.size === 1 && value.has(myId);
  const toggle = (id: number) => {
    const n = new Set(value);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    onChange(n);
  };
  const active = value.size > 0;

  const panel = (
    <div
      role="group"
      aria-label={labels.pickAria}
      className={cn(
        inline
          ? "rounded-md border bg-background"
          : "alfa-pop absolute left-0 top-9 z-40 w-72 rounded-md border bg-popover shadow-xl"
      )}
    >
      {assignees.length > 8 && (
        <div className="border-b p-2">
          <input
            ref={searchRef}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={labels.search}
            aria-label={labels.search.replace(/…$/, "")}
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      )}
      {onlyMine && meListed && (
        <div className="border-b p-1.5">
          <button
            type="button"
            aria-pressed={mineOn}
            data-testid="filter-only-mine"
            onClick={() => onChange(mineOn || myId == null ? new Set() : new Set([myId]))}
            className={cn(
              "inline-flex w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
              touch && "py-2",
              mineOn
                ? "border-foreground bg-foreground text-background"
                : "border-input bg-background text-foreground hover:bg-accent"
            )}
            {...tip("Pokaż tylko wydarzenia, do których jesteś przypisany")}
          >
            <Star className="h-3.5 w-3.5 shrink-0 fill-current" aria-hidden />
            Tylko moje
          </button>
        </div>
      )}
      <ul className={cn("overflow-y-auto p-1", inline && !touch ? "max-h-44" : "max-h-64")}>
        {list.length === 0 && (
          <li className="px-2 py-3 text-center text-xs text-muted-foreground">
            {assignees.length === 0 ? labels.empty : "Nikt nie pasuje"}
          </li>
        )}
        {list.map((t) => {
          const checked = value.has(t.id);
          const leave = onLeave.has(t.id);
          return (
            <li key={t.id}>
              <label
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-xs hover:bg-accent",
                  touch && "py-2.5"
                )}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(t.id)}
                  className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
                />
                <span
                  className={cn(
                    "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
                    checked ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"
                  )}
                  aria-hidden
                >
                  {initials(`${t.firstName} ${t.lastName}`)}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {t.firstName} {t.lastName}
                  {t.id === myId && <span className="text-muted-foreground"> (Ty)</span>}
                </span>
                {leave && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-1.5 py-px text-[10px] font-semibold text-rose-700 dark:bg-rose-500/20 dark:text-rose-200"
                    {...tip(`${t.firstName} ${t.lastName} ma zaplanowany urlop w wyświetlanym okresie`)}
                  >
                    urlop
                  </span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-2 border-t px-2 py-1.5 text-xs">
        <button
          type="button"
          className="rounded px-1.5 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => onChange(new Set(assignees.map((t) => t.id)))}
          disabled={assignees.length === 0}
        >
          Zaznacz wszystkich
        </button>
        <button
          type="button"
          className="rounded px-1.5 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          onClick={() => onChange(new Set())}
          disabled={!active}
        >
          Wyczyść
        </button>
      </div>
    </div>
  );

  if (inline) {
    return (
      <div className="space-y-1.5" data-testid="filter-assignees">
        <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <Users className="h-3.5 w-3.5" aria-hidden /> {labels.many}
          {value.size > 0 && <span className="font-normal normal-case">· wybrano {value.size}</span>}
        </p>
        {panel}
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-pressed={active}
        onClick={() => setOpen((o) => !o)}
        {...tip(
          selected.length
            ? `${labels.filterLabel}: ${selected
                .map((t) => `${t.firstName} ${t.lastName}`)
                .join(", ")}\nKliknij, by zmienić wybór`
            : labels.filterHint
        )}
        className={cn(
          "inline-flex h-8 max-w-[16rem] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-7",
          active
            ? "border-primary bg-primary text-primary-foreground shadow-sm"
            : "border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground"
        )}
      >
        <Users className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="truncate">{label}</span>
        <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && panel}
    </div>
  );
}

/** Panel „Ostatnia aktywność”: grupowanie po dniu, avatar, czas relatywny, filtr akcji. */
function ActivityPanel({
  entries,
  loading,
  onClose,
  onOpenEvent,
  onRefresh,
  sheet = false,
}: {
  entries: ActivityEntry[];
  loading: boolean;
  onClose: () => void;
  onOpenEvent: (id: number) => void;
  onRefresh: () => void;
  /** Wariant mobilny: karta w arkuszu dolnym (bez ramki, z własnym przewijaniem). */
  sheet?: boolean;
}) {
  const [action, setAction] = useState("");
  const [query, setQuery] = useState("");
  const now = useMemo(() => new Date(), [entries]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((a) => {
      if (
        action &&
        a.action !== action &&
        !(action === "assigned" && a.action === "unassigned") &&
        !(action === "shared" && a.action === "unshared")
      )
        return false;
      if (!q) return true;
      const hay = [a.event?.title, a.userLabel, a.summary, a.oldValue, a.newValue]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [entries, action, query]);

  const groups = useMemo(() => {
    const map = new Map<string, ActivityEntry[]>();
    for (const a of filtered) {
      const k = timestampDayKey(a.createdAt);
      const arr = map.get(k);
      if (arr) arr.push(a);
      else map.set(k, [a]);
    }
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <Card
      className={cn(
        "flex min-w-0 flex-col lg:h-full lg:min-h-0 lg:overflow-hidden",
        sheet ? "max-h-[80vh] overflow-y-auto border-0 bg-transparent shadow-none" : "h-fit"
      )}
    >
      <CardContent className="flex min-h-0 flex-1 flex-col p-3">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Activity className="h-4 w-4" aria-hidden /> Ostatnia aktywność
          </h2>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={onRefresh}
              aria-label="Odśwież aktywność"
              disabled={loading}
              {...tip("Wczytaj najnowsze wpisy dziennika")}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            </Button>
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose} aria-label="Zamknij panel aktywności">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <div className="mb-2 flex gap-1.5">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Szukaj…"
            aria-label="Szukaj w aktywności"
            className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <select
            value={action}
            onChange={(e) => setAction(e.target.value)}
            aria-label="Rodzaj akcji"
            className="h-8 rounded-md border border-input bg-background px-1.5 text-xs"
          >
            <option value="">Wszystkie akcje</option>
            {ACTIVITY_FILTER_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>

        {loading && entries.length === 0 ? (
          <ul className="space-y-2" aria-label="Ładowanie aktywności" aria-busy>
            {Array.from({ length: 6 }).map((_, i) => (
              <li key={i} className="flex gap-2 px-1 py-1">
                <div className="alfa-calendar h-6 w-6 shrink-0"><div className="cal-skeleton-bar h-6 w-6 rounded-full" /></div>
                <div className="alfa-calendar flex-1 space-y-1.5">
                  <div className="cal-skeleton-bar w80" style={{ height: 11 }} />
                  <div className="cal-skeleton-bar w60" style={{ height: 9 }} />
                </div>
              </li>
            ))}
          </ul>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-2 py-8 text-center">
            <Activity className="h-6 w-6 text-muted-foreground/50" aria-hidden />
            <p className="text-xs font-medium">{entries.length === 0 ? "Brak wpisów" : "Nic nie pasuje do filtra"}</p>
            <p className="text-[11px] text-muted-foreground">
              {entries.length === 0
                ? "Zmiany w kalendarzu pojawią się tutaj."
                : "Zmień rodzaj akcji albo wyczyść wyszukiwanie."}
            </p>
          </div>
        ) : (
          <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1 lg:max-h-none lg:min-h-0 lg:flex-1">
            {groups.map(([day, items]) => (
              <section key={day} aria-label={fmtDayHeading(day, now)}>
                <h3 className="sticky top-0 z-[1] mb-1 bg-card py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {fmtDayHeading(day, now)}
                </h3>
                <ul className="space-y-0.5">
                  {items.map((a) => (
                    <ActivityRow key={a.id} entry={a} now={now} onOpen={a.event ? () => onOpenEvent(a.event!.id) : undefined} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ActivityRow({
  entry: a,
  now,
  onOpen,
}: {
  entry: ActivityEntry;
  now: Date;
  onOpen?: () => void;
}) {
  const parts = activityParts(a);
  const am = ACTIVITY_ACTION_META[a.action];
  const ActionIcon = am?.icon ?? Pencil;
  const TypeIcon = a.event ? EVENT_TYPE_META[a.event.type]?.icon ?? CalendarDays : CalendarDays;
  const when = parseLocal(a.event?.startAt ?? "");
  const eventDate = a.event && !Number.isNaN(when.getTime()) ? fmtShort(a.event.startAt, a.event.allDay) : null;
  return (
    <li>
      <button
        type="button"
        disabled={!onOpen}
        onClick={onOpen}
        {...tip(
          [
            fmtTimestamp(a.createdAt),
            parts.detail,
            onOpen ? "Kliknij, by otworzyć wydarzenie w kalendarzu" : "",
          ]
            .filter(Boolean)
            .join("\n")
        )}
        className="group w-full rounded-md px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
      >
        <div className="flex items-start gap-2">
          <span className="relative mt-0.5 shrink-0">
            <span
              className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-foreground"
              aria-hidden
            >
              {initials(a.userLabel)}
            </span>
            <span
              className={cn(
                "absolute -bottom-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-card bg-card",
                am?.tone ?? "text-muted-foreground"
              )}
            >
              <ActionIcon className="h-2.5 w-2.5" aria-hidden />
            </span>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-1">
              <span className="truncate font-medium">{parts.who}</span>
              <span className="truncate text-muted-foreground">{parts.verb.toLowerCase()}</span>
              <span className="ml-auto shrink-0 whitespace-nowrap text-[10px] tabular-nums text-muted-foreground">
                {fmtRelative(a.createdAt, now.getTime())}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1">
              <TypeIcon className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
              <span className={cn("truncate", a.event?.deletedAt && "line-through text-muted-foreground")}>
                {a.event?.title ?? `${a.entityType} #${a.entityId}`}
              </span>
              {eventDate && <span className="shrink-0 tabular-nums text-muted-foreground">· {eventDate}</span>}
            </div>
            {parts.detail && (
              <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                {parts.detail}
              </div>
            )}
          </div>
        </div>
      </button>
    </li>
  );
}

/** Dialog subskrypcji ICS: generuje token i pokazuje URL do skopiowania. */
function IcsDialog({ open, onClose, notify }: { open: boolean; onClose: () => void; notify: CalendarNotify }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const buildUrl = (token: string) =>
    `${window.location.origin}/api/calendar/feed.ics?token=${encodeURIComponent(token)}`;

  // Przy otwarciu pokazujemy istniejący link (bez rotacji tokenu).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    calendarApi
      .getFeedToken()
      .then((res) => {
        if (!cancelled && res.data?.token) setUrl(buildUrl(res.data.token));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  const generate = async () => {
    setBusy(true);
    try {
      const res = await calendarApi.feedToken();
      const token = res.data?.token;
      if (!token) throw new Error("Brak tokenu w odpowiedzi");
      setUrl(buildUrl(token));
      setCopied(false);
    } catch (err) {
      notify({ kind: "error", message: errMsg(err, "Nie udało się wygenerować linku") });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      window.prompt("Skopiuj adres:", url);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Rss className="h-5 w-5" /> Subskrybuj kalendarz (ICS)
          </DialogTitle>
          <DialogDescription>
            Prywatny link do kalendarza w formacie iCalendar — dodaj go w Google
            Calendar, Outlooku lub aplikacji w telefonie, a wydarzenia będą się
            synchronizować automatycznie (tylko odczyt).
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {url ? (
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={url}
                onFocus={(e) => e.currentTarget.select()}
                className="h-9 flex-1 rounded-md border bg-muted px-2 font-mono text-xs"
              />
              <Button variant="outline" size="sm" onClick={copy}>
                {copied ? <Check className="mr-1 h-4 w-4" /> : <Copy className="mr-1 h-4 w-4" />}
                {copied ? "Skopiowano" : "Kopiuj"}
              </Button>
            </div>
          ) : (
            <p className="text-muted-foreground">
              Kliknij „Generuj link”, aby utworzyć swój prywatny adres subskrypcji.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Uwaga: wygenerowanie nowego linku unieważnia poprzedni. Link zawiera
            prywatny token — nie udostępniaj go innym.
          </p>
          <div className="rounded-md border bg-muted/40 p-3 text-xs">
            <p className="mb-1 font-medium">Jak dodać:</p>
            <ul className="list-disc space-y-0.5 pl-5">
              <li>
                <b>Google Calendar</b> (przeglądarka): Inne kalendarze → „+” →
                „Z adresu URL” → wklej link. Google odświeża feed co kilka godzin.
              </li>
              <li>
                <b>Outlook</b>: Dodaj kalendarz → Subskrybuj z sieci Web → wklej link.
              </li>
              <li>
                <b>iPhone / macOS</b>: Ustawienia → Kalendarz → Konta → Dodaj
                subskrybowany kalendarz.
              </li>
            </ul>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Zamknij
          </Button>
          <Button onClick={generate} disabled={busy}>
            {busy ? "Generowanie…" : url ? "Wygeneruj nowy link" : "Generuj link"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Filtr szansy sprzedaży (dział handlowy) — prosty, wyszukujący select nad
 * `leadsApi.pick` (wąski kształt — działa też z samym `handlowy/kalendarz`). Docelowo wymienny na `components/sales/LeadPicker` (P2.A);
 * tutaj świadomie minimalny, żeby fala 1 nie kolidowała z paczką P1.B.
 */
function LeadFilter({
  value,
  onChange,
  inline,
}: {
  value: LeadPickItem | null;
  onChange: (lead: LeadPickItem | null) => void;
  inline?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<LeadPickItem[]>([]);
  const [loading, setLoading] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const shown = open || inline;

  useEffect(() => {
    if (!open || inline) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    searchRef.current?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, inline]);

  // Lista dociąga się dopiero po otwarciu (i po każdej zmianie szukajki).
  useEffect(() => {
    if (!shown) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      setLoading(true);
      leadsApi
        .pick({ q: q.trim() || undefined, limit: 20 })
        .then((res) => {
          if (!cancelled) setItems(res.data ?? []);
        })
        .catch(() => {
          if (!cancelled) setItems([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [shown, q]);

  const panel = (
    <div
      role="group"
      aria-label="Wybór szansy"
      className={cn(
        inline
          ? "rounded-md border bg-background"
          : "alfa-pop absolute left-0 top-9 z-40 w-72 rounded-md border bg-popover shadow-xl"
      )}
    >
      <div className="border-b p-2">
        <input
          ref={searchRef}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Szukaj szansy…"
          aria-label="Szukaj szansy"
          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      <ul className="max-h-64 overflow-y-auto p-1">
        {loading && items.length === 0 && (
          <li className="px-2 py-3 text-center text-xs text-muted-foreground">Wczytywanie…</li>
        )}
        {!loading && items.length === 0 && (
          <li className="px-2 py-3 text-center text-xs text-muted-foreground">Brak szans</li>
        )}
        {items.map((lead) => (
          <li key={lead.id}>
            <button
              type="button"
              onClick={() => {
                onChange(value?.id === lead.id ? null : lead);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent",
                value?.id === lead.id && "bg-accent font-medium"
              )}
            >
              <Handshake className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{lead.title}</span>
              {value?.id === lead.id && <Check className="h-3 w-3 shrink-0" aria-hidden />}
            </button>
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-end border-t px-2 py-1.5 text-xs">
        <button
          type="button"
          className="rounded px-1.5 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          onClick={() => {
            onChange(null);
            setOpen(false);
          }}
          disabled={!value}
        >
          Wyczyść
        </button>
      </div>
    </div>
  );

  if (inline) {
    return (
      <div className="space-y-1.5" data-testid="lead-filter">
        <p className="flex min-w-0 items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <Handshake className="h-3.5 w-3.5 shrink-0" aria-hidden /> Szansa
          {value && <span className="min-w-0 truncate font-normal normal-case">· {value.title}</span>}
        </p>
        {panel}
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-pressed={!!value}
        onClick={() => setOpen((o) => !o)}
        data-testid="lead-filter"
        {...tip(
          value
            ? `Filtr szansy: ${value.title}\nKliknij, by zmienić wybór`
            : "Filtruj wydarzenia po szansie sprzedaży"
        )}
        className={cn(
          "inline-flex h-8 max-w-[16rem] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-7",
          value
            ? "border-primary bg-primary text-primary-foreground shadow-sm"
            : "border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground"
        )}
      >
        <Handshake className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="truncate">{value ? `Szansa: ${value.title}` : "Szansa"}</span>
        <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && panel}
    </div>
  );
}
