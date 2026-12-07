import {
  ArrowRightLeft,
  Ban,
  Banknote,
  Building2,
  Calculator,
  FileCheck2,
  FileX,
  Gift,
  ShieldCheck,
  CalendarCheck,
  CalendarClock,
  Check,
  CheckSquare,
  CircleCheck,
  ClipboardList,
  Handshake,
  Eye,
  Flag,
  HardHat,
  Mail,
  MoreHorizontal,
  Pencil,
  Phone,
  Presentation,
  Plus,
  Receipt,
  StickyNote,
  Trash2,
  TreePalm,
  Trophy,
  Undo2,
  Share2,
  Unplug,
  Users,
  UserMinus,
  UserPlus,
  Video,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type {
  ActivityEntry,
  CalendarBilling,
  CalendarDepartment,
  CalendarEvent,
  CalendarEventQuote,
  CalendarEventRealization,
  CalendarEventStatus,
  CalendarEventType,
  CalendarSeriesFreq,
  RealizationBilling,
  RealizationKind,
  RealizationWorkType,
} from "@/lib/api";
import type { RichTip, TipPill, TipRow, TipTone, TooltipSide } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Metadane typów wydarzeń: etykieta PL, ikona Lucide (nie polegamy tylko na
 * kolorze), klasy Tailwind dla chipów/badge'y oraz zmienna CSS `--cal-<typ>`
 * wykorzystywana w stylach FullCalendar (Calendar.css).
 */
export interface EventTypeMeta {
  label: string;
  icon: LucideIcon;
  /** Chip filtra / badge w liście. */
  chip: string;
  /** Aktywny chip filtra (wypełniony). */
  chipActive: string;
  /** Zmienna CSS z kolorem bazowym (patrz Calendar.css). */
  cssVar: string;
}

/**
 * WSZYSTKIE typy — kolejność do słowników i wyszukiwania, NIE do chipów filtra.
 * Ekran zawsze bierze listę swojego działu z `DEPARTMENT_TYPE_ORDER`, inaczej
 * kalendarz techniczny pokazałby typy handlowe (i odwrotnie).
 */
export const EVENT_TYPE_ORDER: CalendarEventType[] = [
  "serwis",
  "montaz",
  "wizja",
  "demontaz",
  "konserwacja",
  "nagranie",
  "przygotowanie",
  "biuro",
  "spotkanie",
  "telefon",
  "email",
  "zadanie",
  "prezentacja",
  "termin",
  "urlop",
  "notatka",
];

/**
 * Typy widoczne w danym dziale. `wizja` jest wspólna (ten sam byt — wizja
 * lokalna u klienta), `urlop` i `notatka` działają wszędzie; reszta należy do
 * jednego działu. To jest jedyne źródło prawdy dla chipów filtra i kolumn
 * tablicy — patrz `CalendarConfig.typeOrder`.
 */
export const DEPARTMENT_TYPE_ORDER: Record<CalendarDepartment, CalendarEventType[]> = {
  technical: [
    "serwis",
    "montaz",
    "wizja",
    "demontaz",
    "konserwacja",
    "nagranie",
    "przygotowanie",
    "biuro",
    "urlop",
    "notatka",
  ],
  handlowy: [
    "spotkanie",
    "telefon",
    "email",
    "zadanie",
    "prezentacja",
    "wizja",
    "termin",
    "urlop",
    "notatka",
  ],
};

export const EVENT_TYPE_META: Record<CalendarEventType, EventTypeMeta> = {
  serwis: {
    label: "Serwis",
    icon: Wrench,
    chip: "border-sky-500/50 text-sky-700 dark:text-sky-300",
    chipActive: "bg-sky-500 border-sky-500 text-white",
    cssVar: "--cal-serwis",
  },
  montaz: {
    label: "Montaż",
    icon: HardHat,
    chip: "border-emerald-500/50 text-emerald-700 dark:text-emerald-300",
    chipActive: "bg-emerald-500 border-emerald-500 text-white",
    cssVar: "--cal-montaz",
  },
  wizja: {
    label: "Wizja",
    icon: Eye,
    chip: "border-violet-500/50 text-violet-700 dark:text-violet-300",
    chipActive: "bg-violet-500 border-violet-500 text-white",
    cssVar: "--cal-wizja",
  },
  demontaz: {
    label: "Demontaż",
    icon: Unplug,
    chip: "border-orange-500/50 text-orange-700 dark:text-orange-300",
    chipActive: "bg-orange-500 border-orange-500 text-white",
    cssVar: "--cal-demontaz",
  },
  biuro: {
    label: "Biuro",
    icon: Building2,
    chip: "border-slate-400/60 text-slate-600 dark:text-slate-300",
    chipActive: "bg-slate-500 border-slate-500 text-white",
    cssVar: "--cal-biuro",
  },
  przygotowanie: {
    label: "Przygotowanie",
    icon: ClipboardList,
    chip: "border-amber-500/50 text-amber-700 dark:text-amber-300",
    chipActive: "bg-amber-500 border-amber-500 text-white",
    cssVar: "--cal-przygotowanie",
  },
  konserwacja: {
    label: "Konserwacja",
    icon: CalendarClock,
    chip: "border-teal-500/50 text-teal-700 dark:text-teal-300",
    chipActive: "bg-teal-500 border-teal-500 text-white",
    cssVar: "--cal-konserwacja",
  },
  // Wyjazd po nagrania z monitoringu. Fuksja jest w kalendarzu technicznym wolna —
  // najbliższy odcień (wizja) to fiolet, a te dwa typy stoją obok siebie w filtrach.
  nagranie: {
    label: "Nagranie",
    icon: Video,
    chip: "border-fuchsia-600/50 text-fuchsia-700 dark:text-fuchsia-300",
    chipActive: "bg-fuchsia-600 border-fuchsia-600 text-white",
    cssVar: "--cal-nagranie",
  },
  urlop: {
    label: "Urlop",
    icon: TreePalm,
    chip: "border-rose-500/50 text-rose-700 dark:text-rose-300",
    chipActive: "bg-rose-500 border-rose-500 text-white",
    cssVar: "--cal-urlop",
  },
  notatka: {
    label: "Notatka",
    icon: StickyNote,
    chip: "border-amber-600/50 text-amber-800 dark:text-amber-200",
    chipActive: "bg-amber-600 border-amber-600 text-white",
    cssVar: "--cal-notatka",
  },
  // --- Dział handlowy. Barwy dobrane tak, żeby odróżniały się od typów
  // wspólnych (wizja/urlop/notatka), które widać w OBU kalendarzach.
  spotkanie: {
    label: "Spotkanie",
    icon: Users,
    chip: "border-indigo-500/50 text-indigo-700 dark:text-indigo-300",
    chipActive: "bg-indigo-500 border-indigo-500 text-white",
    cssVar: "--cal-spotkanie",
  },
  telefon: {
    label: "Telefon",
    icon: Phone,
    chip: "border-cyan-500/50 text-cyan-700 dark:text-cyan-300",
    chipActive: "bg-cyan-500 border-cyan-500 text-white",
    cssVar: "--cal-telefon",
  },
  email: {
    label: "E-mail",
    icon: Mail,
    chip: "border-fuchsia-500/50 text-fuchsia-700 dark:text-fuchsia-300",
    chipActive: "bg-fuchsia-500 border-fuchsia-500 text-white",
    cssVar: "--cal-email",
  },
  zadanie: {
    label: "Zadanie",
    icon: CheckSquare,
    chip: "border-lime-600/50 text-lime-700 dark:text-lime-300",
    chipActive: "bg-lime-600 border-lime-600 text-white",
    cssVar: "--cal-zadanie",
  },
  prezentacja: {
    label: "Prezentacja",
    icon: Presentation,
    chip: "border-blue-500/50 text-blue-700 dark:text-blue-300",
    chipActive: "bg-blue-500 border-blue-500 text-white",
    cssVar: "--cal-prezentacja",
  },
  termin: {
    label: "Termin",
    icon: Flag,
    chip: "border-red-600/50 text-red-700 dark:text-red-300",
    chipActive: "bg-red-600 border-red-600 text-white",
    cssVar: "--cal-termin",
  },
};

/** Typ wydarzenia będący kafelkiem notatki — formularz redukuje się do daty i statusu. */
export const NOTE_EVENT_TYPE = "notatka" as const;

/** Czy wydarzenie jest kafelkiem notatki (bez techników, rozliczenia, protokołu…). */
export const isNoteEvent = (type: CalendarEventType | string): boolean => type === NOTE_EVENT_TYPE;

/** Skrót treści notatki do tytułu/kafelka („—” gdy pusto). */
export function noteSnippet(text: string | null | undefined, max = 60): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * Tytuł kafelka notatki — ta sama reguła co backend: „Notatka: <pierwsze ~60 znaków>”,
 * a dla notatki bez treści (sam załącznik) tytuł wydarzenia źródłowego.
 */
export function noteEventTitle(text: string | null | undefined, fallbackTitle: string): string {
  return `Notatka: ${noteSnippet(text) || fallbackTitle}`;
}

export const eventTypeLabel = (t: string): string =>
  (EVENT_TYPE_META as Record<string, EventTypeMeta>)[t]?.label ?? t;

export const EVENT_STATUS_ORDER: CalendarEventStatus[] = [
  "planned",
  "confirmed",
  "done",
  "cancelled",
];

export const EVENT_STATUS_META: Record<
  CalendarEventStatus,
  {
    label: string;
    icon: LucideIcon;
    badge: string;
    /** Segment wyboru statusu w dialogu — te same konwencje co BILLING_META. */
    chip: string;
    chipActive: string;
    /** Krótki opis do legendy. */
    hint: string;
  }
> = {
  planned: {
    label: "Zaplanowane",
    icon: CalendarClock,
    badge: "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200",
    chip: "border-sky-500/50 text-sky-700 dark:text-sky-300",
    chipActive: "bg-sky-500 border-sky-500 text-white",
    hint: "termin wstępny — czeka na potwierdzenie",
  },
  confirmed: {
    label: "Potwierdzone",
    icon: CircleCheck,
    badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
    chip: "border-emerald-500/50 text-emerald-700 dark:text-emerald-300",
    chipActive: "bg-emerald-500 border-emerald-500 text-white",
    hint: "termin uzgodniony z klientem i ekipą",
  },
  done: {
    label: "Wykonane",
    icon: Check,
    badge: "bg-slate-200 text-slate-700 dark:bg-slate-500/25 dark:text-slate-200",
    chip: "border-slate-400/60 text-slate-700 dark:text-slate-300",
    chipActive: "bg-slate-500 border-slate-500 text-white",
    hint: "zakończone — wyszarzone, ze znacznikiem ✓",
  },
  cancelled: {
    label: "Anulowane",
    icon: Ban,
    badge: "bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-200",
    chip: "border-red-500/50 text-red-700 dark:text-red-300",
    chipActive: "bg-red-500 border-red-500 text-white",
    hint: "odwołane — przekreślone, przerywana ramka",
  },
};

/** Warianty ciemne badge'y statusu — już zawarte w EVENT_STATUS_META.badge; zostawione dla zgodności. */
export const STATUS_BADGE_DARK: Record<CalendarEventStatus, string> = {
  planned: "dark:bg-sky-500/20 dark:text-sky-200",
  confirmed: "dark:bg-emerald-500/20 dark:text-emerald-200",
  done: "dark:bg-slate-500/25 dark:text-slate-200",
  cancelled: "dark:bg-red-500/20 dark:text-red-200",
};

/** Pełna klasa badge'a statusu (pigułka + kolory jasne/ciemne). */
export function statusBadgeClass(s: CalendarEventStatus): string {
  return cn(pillClass("neutral"), EVENT_STATUS_META[s]?.badge);
}

// ---------------------------------------------------------------------------
// Pigułki (pills) — wspólny kształt badge'y w całym dziale technicznym
// ---------------------------------------------------------------------------

/**
 * Tony pigułek: jeden zestaw kolorów jasny/ciemny dla wszystkich zakładek
 * Technicznego (realizacje, protokoły, magazyn, technicy). Dzięki temu badge
 * poza kalendarzem wygląda dokładnie tak samo jak status czy rozliczenie
 * wydarzenia — i nie znika w trybie ciemnym (klasa `bg-*-100` bez wariantu
 * `dark:` daje ciemny tekst na jasnym tle tylko w jednym motywie).
 */
export type PillTone =
  | "sky"
  | "emerald"
  | "amber"
  | "violet"
  | "orange"
  | "indigo"
  | "teal"
  | "rose"
  | "red"
  | "neutral"
  | "muted";

export const PILL_TONE: Record<PillTone, string> = {
  sky: "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200",
  emerald: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
  amber: "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200",
  violet: "bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-200",
  orange: "bg-orange-100 text-orange-800 dark:bg-orange-500/20 dark:text-orange-200",
  indigo: "bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200",
  teal: "bg-teal-100 text-teal-800 dark:bg-teal-500/20 dark:text-teal-200",
  rose: "bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200",
  red: "bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-200",
  neutral: "bg-slate-200 text-slate-700 dark:bg-slate-500/25 dark:text-slate-200",
  muted: "bg-muted text-muted-foreground",
};

/**
 * Pigułka o tym samym kształcie co badge statusu/rozliczenia w kalendarzu.
 * `compact` = wersja do gęstych tabel (jak `ProtocolBadge compact`).
 */
export function pillClass(
  tone: PillTone,
  opts?: { compact?: boolean; className?: string }
): string {
  return cn(
    "inline-flex items-center gap-1 whitespace-nowrap rounded-full font-medium",
    opts?.compact ? "px-1.5 py-px text-[10px]" : "px-2 py-0.5 text-xs",
    PILL_TONE[tone],
    opts?.className
  );
}

/** Kolory typów jako klasy Tailwind — do pasków/ikon poza Calendar.css (dialog, karta obiektu). */
export const EVENT_TYPE_UI: Record<CalendarEventType, { bar: string; soft: string; dot: string }> = {
  serwis: { bar: "bg-sky-500", soft: "bg-sky-500/15 text-sky-700 dark:text-sky-300", dot: "bg-sky-500" },
  montaz: { bar: "bg-emerald-500", soft: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300", dot: "bg-emerald-500" },
  wizja: { bar: "bg-violet-500", soft: "bg-violet-500/15 text-violet-700 dark:text-violet-300", dot: "bg-violet-500" },
  demontaz: { bar: "bg-orange-500", soft: "bg-orange-500/15 text-orange-700 dark:text-orange-300", dot: "bg-orange-500" },
  biuro: { bar: "bg-slate-500", soft: "bg-slate-500/15 text-slate-700 dark:text-slate-300", dot: "bg-slate-500" },
  przygotowanie: { bar: "bg-amber-500", soft: "bg-amber-500/15 text-amber-700 dark:text-amber-300", dot: "bg-amber-500" },
  konserwacja: { bar: "bg-teal-500", soft: "bg-teal-500/15 text-teal-700 dark:text-teal-300", dot: "bg-teal-500" },
  nagranie: { bar: "bg-fuchsia-600", soft: "bg-fuchsia-600/15 text-fuchsia-700 dark:text-fuchsia-300", dot: "bg-fuchsia-600" },
  urlop: { bar: "bg-rose-500", soft: "bg-rose-500/15 text-rose-700 dark:text-rose-300", dot: "bg-rose-500" },
  notatka: { bar: "bg-amber-600", soft: "bg-amber-600/15 text-amber-800 dark:text-amber-300", dot: "bg-amber-600" },
  spotkanie: { bar: "bg-indigo-500", soft: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300", dot: "bg-indigo-500" },
  telefon: { bar: "bg-cyan-500", soft: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300", dot: "bg-cyan-500" },
  email: { bar: "bg-fuchsia-500", soft: "bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300", dot: "bg-fuchsia-500" },
  zadanie: { bar: "bg-lime-600", soft: "bg-lime-600/15 text-lime-700 dark:text-lime-300", dot: "bg-lime-600" },
  prezentacja: { bar: "bg-blue-500", soft: "bg-blue-500/15 text-blue-700 dark:text-blue-300", dot: "bg-blue-500" },
  termin: { bar: "bg-red-600", soft: "bg-red-600/15 text-red-700 dark:text-red-300", dot: "bg-red-600" },
};

export const eventStatusLabel = (s: string): string =>
  (EVENT_STATUS_META as Record<string, { label: string }>)[s]?.label ?? s;

// ---------------------------------------------------------------------------
// Serie (cykliczne konserwacje)
// ---------------------------------------------------------------------------

export const SERIES_FREQ_META: Record<
  CalendarSeriesFreq,
  { label: string; unitSingular: string; unitPlural: string; months: number }
> = {
  weekly: { label: "Co tydzień", unitSingular: "tydz.", unitPlural: "tyg.", months: 0 },
  monthly: { label: "Co miesiąc", unitSingular: "mies.", unitPlural: "mies.", months: 1 },
  quarterly: { label: "Co kwartał", unitSingular: "kwartał", unitPlural: "kwartały", months: 3 },
  semiannual: { label: "Co pół roku", unitSingular: "pół roku", unitPlural: "półrocza", months: 6 },
  yearly: { label: "Co rok", unitSingular: "rok", unitPlural: "lata", months: 12 },
};

/** "co 3 mies." / "co tydzień" / "co 2 lata" — krótko na badge. */
export function seriesShortLabel(freq: CalendarSeriesFreq, interval = 1): string {
  const m = SERIES_FREQ_META[freq];
  if (!m) return freq;
  if (interval <= 1) return m.label.toLowerCase();
  // Interwał > 1: przeliczamy na miesiące (czytelniej "co 6 mies." niż "co 2 kwartały").
  if (m.months > 0) return `co ${m.months * interval} mies.`;
  return `co ${interval} ${m.unitPlural}`;
}

// ---------------------------------------------------------------------------
// Daty (format "YYYY-MM-DDTHH:MM" lokalny, bez strefy)
// ---------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");

/** Date → "YYYY-MM-DD" (czas lokalny). */
export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Date → "YYYY-MM-DDTHH:MM" (czas lokalny). */
export function toDateTimeStr(d: Date): string {
  return `${toDateStr(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "YYYY-MM-DD[THH:MM]" → Date lokalny (bez przesunięcia strefy). */
export function parseLocal(v: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(v);
  if (!m) return new Date(v);
  return new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    m[4] ? Number(m[4]) : 0,
    m[5] ? Number(m[5]) : 0
  );
}

/** "12.09 08:00" — krótki format do zdań w historii. */
export function fmtShort(v: string | null | undefined, allDay = false): string {
  if (!v) return "—";
  const d = parseLocal(v);
  if (Number.isNaN(d.getTime())) return v;
  const dd = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
  if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(v)) return dd;
  return `${dd} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "12.09.2026 08:00" / "12.09.2026". */
export function fmtLong(v: string | null | undefined, allDay = false): string {
  if (!v) return "—";
  const d = parseLocal(v);
  if (Number.isNaN(d.getTime())) return v;
  const dd = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
  if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(v)) return dd;
  return `${dd} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Format SQLite "YYYY-MM-DD HH:MM:SS" — UTC bez znacznika strefy. */
const SQLITE_UTC_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/** Parsuje znacznik czasu z API (SQLite UTC "YYYY-MM-DD HH:MM:SS" lub ISO). */
export function parseTimestamp(v: string): Date {
  return new Date(SQLITE_UTC_RE.test(v) ? `${v.replace(" ", "T")}Z` : v);
}

const MONTHS_GEN = [
  "stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca",
  "lipca", "sierpnia", "września", "października", "listopada", "grudnia",
];

/** Klucz dnia "YYYY-MM-DD" (lokalnie) dla znacznika czasu z API. */
export function timestampDayKey(v: string): string {
  const d = parseTimestamp(v);
  return Number.isNaN(d.getTime()) ? v : toDateStr(d);
}

/** Nagłówek dnia w feedzie: "Dziś", "Wczoraj", "24 sierpnia 2026". */
export function fmtDayHeading(dayKey: string, now = new Date()): string {
  if (dayKey === toDateStr(now)) return "Dziś";
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (dayKey === toDateStr(y)) return "Wczoraj";
  const d = parseLocal(dayKey);
  if (Number.isNaN(d.getTime())) return dayKey;
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}`;
}

/** „90” → „1 godz. 30 min”, „30” → „30 min”, „1500” → „1 dzień 1 godz.” */
export function fmtMinutes(m: number): string {
  if (m <= 0) return "";
  const days = Math.floor(m / 1440);
  const hrs = Math.floor((m % 1440) / 60);
  const rest = m % 60;
  const parts: string[] = [];
  if (days) parts.push(days === 1 ? "1 dzień" : `${days} dni`);
  if (hrs) parts.push(`${hrs} godz.`);
  if (rest) parts.push(`${rest} min`);
  return parts.join(" ");
}

/** Czas relatywny PL: „przed chwilą”, „5 min temu”, „wczoraj 14:32”, „12.03.2026”. */
export function fmtRelative(v: string | null | undefined, now = Date.now()): string {
  if (!v) return "—";
  const d = parseTimestamp(v);
  if (Number.isNaN(d.getTime())) return v;
  const diff = now - d.getTime();
  const sec = Math.round(diff / 1000);
  // T10 (test 2026-11-28): data w przyszłości to nie „przed chwilą”.
  if (sec < -45) {
    const ahead = -diff;
    const minA = Math.round(ahead / 60_000);
    if (minA < 60) return `za ${minA} min`;
    const hrsA = Math.round(minA / 60);
    if (hrsA < 6) return `za ${hrsA} godz.`;
    const hhmmA = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const todayA = new Date(now);
    if (d.toDateString() === todayA.toDateString()) return `dziś ${hhmmA}`;
    const tomorrow = new Date(todayA);
    tomorrow.setDate(todayA.getDate() + 1);
    if (d.toDateString() === tomorrow.toDateString()) return `jutro ${hhmmA}`;
    return fmtTimestamp(v).slice(0, 10);
  }
  if (sec < 45) return "przed chwilą";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min temu`;
  const hrs = Math.round(min / 60);
  if (hrs < 6) return `${hrs} godz. temu`;
  const today = new Date(now);
  const sameDay = d.toDateString() === today.toDateString();
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (sameDay) return `dziś ${hhmm}`;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `wczoraj ${hhmm}`;
  const days = Math.round(diff / 86_400_000);
  if (days < 7) return `${days} dni temu`;
  return fmtTimestamp(v).slice(0, 10);
}

/** Czas trwania „2 godz.”, „1 godz. 30 min”, „3 dni”. */
export function fmtDuration(startAt: string, endAt: string, allDay: boolean): string {
  const s = parseLocal(startAt).getTime();
  const e = parseLocal(endAt).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return "";
  if (allDay) {
    const days = Math.round((e - s) / 86_400_000);
    return days === 1 ? "1 dzień" : `${days} dni`;
  }
  const mins = Math.round((e - s) / 60_000);
  const days = Math.floor(mins / 1440);
  const hrs = Math.floor((mins % 1440) / 60);
  const rest = mins % 60;
  const parts: string[] = [];
  if (days) parts.push(days === 1 ? "1 dzień" : `${days} dni`);
  if (hrs) parts.push(`${hrs} godz.`);
  if (rest) parts.push(`${rest} min`);
  return parts.join(" ");
}

/** Znacznik czasu z activity_log (UTC z SQLite) → "25.08.2026 14:32" lokalnie. */
export function fmtTimestamp(v: string | null | undefined): string {
  if (!v) return "—";
  const d = parseTimestamp(v);
  if (Number.isNaN(d.getTime())) return v;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

/** Zakres "12.09.2026 08:00 – 10:00" / "12.09.2026 – 14.09.2026" (all-day: end exclusive). */
export function fmtRange(startAt: string, endAt: string, allDay: boolean): string {
  if (allDay) {
    const s = parseLocal(startAt);
    const e = parseLocal(endAt);
    e.setDate(e.getDate() - 1); // koniec exclusive → ostatni dzień
    const ss = fmtLong(toDateStr(s), true);
    const ee = fmtLong(toDateStr(e), true);
    return ss === ee ? ss : `${ss} – ${ee}`;
  }
  const s = parseLocal(startAt);
  const e = parseLocal(endAt);
  if (toDateStr(s) === toDateStr(e)) {
    return `${fmtLong(startAt)} – ${pad(e.getHours())}:${pad(e.getMinutes())}`;
  }
  return `${fmtLong(startAt)} – ${fmtLong(endAt)}`;
}

/**
 * Zakres bez daty, gdy wydarzenie mieści się w jednym dniu („08:00 – 10:00”). W kalendarzu
 * dzień widać z siatki, więc data w dymku tylko zabiera miejsce. Wielodniowe zostają z pełną
 * datą, a jednodniowe całodniowe zwracają pusty string — zostaje samo „cały dzień”.
 */
export function fmtRangeCompact(startAt: string, endAt: string, allDay: boolean): string {
  const s = parseLocal(startAt);
  const e = parseLocal(endAt);
  if (allDay) {
    const last = new Date(e);
    last.setDate(last.getDate() - 1); // koniec exclusive → ostatni dzień
    return toDateStr(s) === toDateStr(last) ? "" : fmtRange(startAt, endAt, allDay);
  }
  if (toDateStr(s) === toDateStr(e)) {
    return `${pad(s.getHours())}:${pad(s.getMinutes())} – ${pad(e.getHours())}:${pad(e.getMinutes())}`;
  }
  return fmtRange(startAt, endAt, allDay);
}

/** Linia terminu do dymków: „08:00 – 10:00 (2 godz.)”, „cały dzień”, „12.09.2026 – 14.09.2026 (3 dni) · cały dzień”. */
export function eventTermLine(
  ev: { startAt: string; endAt: string; allDay: boolean },
  compact = false
): string {
  const range = compact
    ? fmtRangeCompact(ev.startAt, ev.endAt, ev.allDay)
    : fmtRange(ev.startAt, ev.endAt, ev.allDay);
  if (!range) return "cały dzień";
  const duration = fmtDuration(ev.startAt, ev.endAt, ev.allDay);
  const withDuration = duration ? `${range} (${duration})` : range;
  return ev.allDay ? `${withDuration} · cały dzień` : withDuration;
}

// ---------------------------------------------------------------------------
// Activity log — etykiety i czytelne zdania
// ---------------------------------------------------------------------------

/** Ikona + czasownik (spójny w feedzie) + kolor ikony per akcja. */
export const ACTIVITY_ACTION_META: Record<string, { icon: LucideIcon; verb: string; tone: string }> = {
  created: { icon: Plus, verb: "Utworzył(a)", tone: "text-emerald-600 dark:text-emerald-400" },
  updated: { icon: Pencil, verb: "Zmienił(a)", tone: "text-sky-600 dark:text-sky-400" },
  deleted: { icon: Trash2, verb: "Usunął(-ęła)", tone: "text-red-600 dark:text-red-400" },
  restored: { icon: Undo2, verb: "Przywrócił(a)", tone: "text-emerald-600 dark:text-emerald-400" },
  shared: { icon: Share2, verb: "Udostępnił(a) link", tone: "text-sky-600 dark:text-sky-400" },
  unshared: { icon: Share2, verb: "Unieważnił(a) link", tone: "text-amber-600 dark:text-amber-400" },
  moved: { icon: ArrowRightLeft, verb: "Przesunął(-ęła)", tone: "text-amber-600 dark:text-amber-400" },
  assigned: { icon: UserPlus, verb: "Przypisał(a)", tone: "text-sky-600 dark:text-sky-400" },
  unassigned: { icon: UserMinus, verb: "Odpisał(a)", tone: "text-slate-500 dark:text-slate-400" },
  status_changed: { icon: CalendarCheck, verb: "Zmienił(a) status", tone: "text-violet-600 dark:text-violet-400" },
  note_added: { icon: StickyNote, verb: "Dodał(a) notatkę", tone: "text-amber-600 dark:text-amber-400" },
  note_updated: { icon: StickyNote, verb: "Zmienił(a) notatkę", tone: "text-amber-600 dark:text-amber-400" },
  note_deleted: { icon: StickyNote, verb: "Usunął(-ęła) notatkę", tone: "text-slate-500 dark:text-slate-400" },
  // --- Oś czasu szansy sprzedaży (`entity_type = 'lead'`).
  stage_changed: { icon: ArrowRightLeft, verb: "Zmienił(a) etap", tone: "text-violet-600 dark:text-violet-400" },
  won: { icon: Trophy, verb: "Oznaczył(a) jako wygraną", tone: "text-emerald-600 dark:text-emerald-400" },
  lost: { icon: Ban, verb: "Oznaczył(a) jako przegraną", tone: "text-red-600 dark:text-red-400" },
  converted: { icon: Handshake, verb: "Przekształcił(a) w klienta", tone: "text-emerald-600 dark:text-emerald-400" },
};

/** Opcje filtra akcji w panelu Aktywność. */
export const ACTIVITY_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: "created", label: "Utworzenia" },
  { value: "updated", label: "Zmiany pól" },
  { value: "moved", label: "Przesunięcia" },
  { value: "status_changed", label: "Statusy" },
  { value: "assigned", label: "Przypisania" },
  { value: "deleted", label: "Usunięcia" },
  { value: "restored", label: "Przywrócenia" },
  // `shared` obejmuje też `unshared` i zmianę „Może pracować” (filtr w CalendarPage).
  { value: "shared", label: "Udostępnienia" },
  { value: "note_added", label: "Notatki" },
];

/** Ikona akcji feedu (fallback: ołówek). */
export const activityIcon = (action: string): LucideIcon => ACTIVITY_ACTION_META[action]?.icon ?? Pencil;

export const ACTIVITY_ACTION_LABELS: Record<string, string> = {
  created: "utworzył(a)",
  updated: "zmienił(a)",
  deleted: "usunął(-ęła)",
  restored: "przywrócił(a)",
  shared: "udostępnił(a) link",
  unshared: "unieważnił(a) link",
  moved: "przesunął(-ęła)",
  assigned: "przypisał(a) technika",
  unassigned: "odpisał(a) technika",
  status_changed: "zmienił(a) status",
  note_added: "dodał(a) notatkę",
  note_updated: "zmienił(a) notatkę",
  note_deleted: "usunął(-ęła) notatkę",
  stage_changed: "zmienił(a) etap",
  won: "oznaczył(a) szansę jako wygraną",
  lost: "oznaczył(a) szansę jako przegraną",
  converted: "przekształcił(a) szansę w klienta",
};

const NOTE_ACTIONS = new Set(["note_added", "note_updated", "note_deleted"]);
export const isNoteActivity = (action: string): boolean => NOTE_ACTIONS.has(action);

/**
 * Treść notatki z wpisu activity_log (backend: summary = „Dodano notatkę: …” / „Zmieniono …” / „Usunięto …”,
 * opcjonalnie z sufiksem „(przez asystenta)”) → { text, via }.
 */
export function noteActivityParts(entry: ActivityEntry): { text: string; via: string | null } {
  let s = (entry.summary ?? entry.newValue ?? entry.oldValue ?? "").replace(/^(Dodano|Zmieniono|Usunięto)\s+notatkę:\s*/i, "").trim();
  let via: string | null = null;
  const m = /\s*\((przez [^)]+)\)\s*$/i.exec(s);
  if (m) {
    via = m[1];
    s = s.slice(0, m.index).trim();
  }
  return { text: s, via };
}
export const noteActivityText = (entry: ActivityEntry): string => noteActivityParts(entry).text;

/** Etykiety pól logowanych przez backend (diff per pole). */
export const ACTIVITY_FIELD_LABELS: Record<string, string> = {
  title: "tytuł",
  type: "typ",
  start_at: "początek",
  end_at: "koniec",
  startAt: "początek",
  endAt: "koniec",
  all_day: "cały dzień",
  allDay: "cały dzień",
  status: "status",
  location: "lokalizację",
  description: "opis",
  object_id: "obiekt",
  objectId: "obiekt",
  order_id: "zlecenie",
  orderId: "zlecenie",
  realization_id: "realizację",
  realizationId: "realizację",
  realization_optout: "Automatyczna realizacja",
  realizationOptout: "Automatyczna realizacja",
  billing: "rozliczenie",
  protocol_id: "protokół",
  protocolId: "protokół",
  // Rozpocznij/Zakończ z panelu technika i z linku udostępnienia (ISO UTC).
  started_at: "rozpoczęcie prac",
  startedAt: "rozpoczęcie prac",
  finished_at: "zakończenie prac",
  finishedAt: "zakończenie prac",
  // --- Pola szansy sprzedaży (diff z `PUT /leads/:id`).
  stage: "etap",
  estimated_monthly: "abonament (MRR)",
  estimatedMonthly: "abonament (MRR)",
  estimated_setup: "wdrożenie",
  estimatedSetup: "wdrożenie",
  probability: "prawdopodobieństwo",
  expected_close_date: "przewidywane zamknięcie",
  expectedCloseDate: "przewidywane zamknięcie",
  salesperson_id: "handlowca",
  salespersonId: "handlowca",
  lost_reason: "powód przegranej",
  lostReason: "powód przegranej",
  source: "źródło",
  services: "usługi",
};

const quote = (v: string | null) => (v == null || v === "" ? "(puste)" : `„${v}”`);

/** Wartości pól przekładamy na etykiety PL, gdzie to możliwe. */
function fieldValue(field: string | null, v: string | null): string {
  if (v == null || v === "") return "(puste)";
  switch (field) {
    case "type":
      return eventTypeLabel(v);
    case "status":
      return eventStatusLabel(v);
    case "billing":
      return billingLabel(v);
    case "start_at":
    case "startAt":
    case "end_at":
    case "endAt":
      return fmtShort(v);
    case "started_at":
    case "startedAt":
    case "finished_at":
    case "finishedAt": {
      // Pełny ISO z „Z” (UTC) — parseLocal wziąłby godzinę UTC za lokalną.
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) return quote(v);
      return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    case "all_day":
    case "allDay":
      return v === "1" || v === "true" ? "tak" : "nie";
    case "realization_optout":
    case "realizationOptout":
      return v === "1" || v === "true" ? "wyłączona (ręcznie odpięta)" : "włączona";
    default:
      return quote(v);
  }
}

/** Pola wpisów „shared” oznaczające zmianę uprawnień istniejącego linku. */
function isShareFlagField(field: string | null | undefined): boolean {
  return field === "share_can_work" || field === "share_see_all_notes";
}

/**
 * Czytelne zdanie PL z wpisu activity_log, np.
 * „Jan Kowalski przesunął z 12.09 08:00 na 14.09 08:00”.
 * Gdy backend dostarczył `summary`, jest preferowane (ma pełniejszy kontekst).
 */
export function describeActivity(entry: ActivityEntry): string {
  const who = entry.userLabel || "System";
  if (isNoteActivity(entry.action)) {
    const { text: t, via } = noteActivityParts(entry);
    return `${who} ${ACTIVITY_ACTION_LABELS[entry.action]}${via ? ` (${via})` : ""}${t ? `: „${t}”` : ""}`;
  }
  // Zmiana uprawnień linku: summary („Jan K.: tylko podgląd” / „Jan K.: widzi wszystkie
  // notatki”) nie mówi, co się stało.
  if (entry.action === "shared" && isShareFlagField(entry.field)) {
    return `${who} zmienił(a) uprawnienia linku${entry.summary ? ` — ${entry.summary}` : ""}`;
  }
  if (entry.summary) return `${who} — ${entry.summary}`;
  const a = entry.action;
  switch (a) {
    case "created":
      return `${who} utworzył(a) wydarzenie`;
    case "deleted":
      return `${who} usunął(-ęła) wydarzenie`;
    case "restored":
      return `${who} przywrócił(a) wydarzenie`;
    case "moved": {
      if (entry.oldValue || entry.newValue) {
        return `${who} przesunął(-ęła) z ${fmtShort(entry.oldValue)} na ${fmtShort(entry.newValue)}`;
      }
      return `${who} przesunął(-ęła) wydarzenie`;
    }
    case "assigned":
      return `${who} przypisał(a) technika ${entry.newValue ?? ""}`.trim();
    case "unassigned":
      return `${who} odpisał(a) technika ${entry.oldValue ?? ""}`.trim();
    case "status_changed":
      return `${who} zmienił(a) status z ${eventStatusLabel(entry.oldValue ?? "")} na ${eventStatusLabel(entry.newValue ?? "")}`;
    case "updated": {
      const f = entry.field ? ACTIVITY_FIELD_LABELS[entry.field] ?? entry.field : null;
      if (f) {
        return `${who} zmienił(a) ${f}: ${fieldValue(entry.field, entry.oldValue)} → ${fieldValue(entry.field, entry.newValue)}`;
      }
      return `${who} zmienił(a) wydarzenie`;
    }
    default:
      return `${who} ${ACTIVITY_ACTION_LABELS[a] ?? a}`;
  }
}

/**
 * Wpis feedu w formacie „Aktor · Czasownik · zmiana (pole: stare → nowe)”.
 * Tytuł wydarzenia rodzic pokazuje osobno, więc nie powtarzamy go w `detail`
 * (backendowe `summary` dla created/deleted/restored zawiera tytuł).
 */
export function activityParts(entry: ActivityEntry): {
  who: string;
  verb: string;
  detail: string | null;
} {
  const who = entry.userLabel || "System";
  const a = entry.action;
  const verb = ACTIVITY_ACTION_META[a]?.verb ?? ACTIVITY_ACTION_LABELS[a] ?? a;
  if (isNoteActivity(a)) {
    const { text: t, via } = noteActivityParts(entry);
    return { who, verb: via ? `${verb} (${via})` : verb, detail: t ? `„${t}”` : null };
  }
  switch (a) {
    case "created": {
      const m = entry.summary ? /w ramach serii.*$/.exec(entry.summary) : null;
      return { who, verb, detail: m ? m[0] : null };
    }
    case "deleted": {
      const m = entry.summary ? /—\s*zakres:\s*(.+)$/.exec(entry.summary) : null;
      return { who, verb, detail: m ? `zakres: ${m[1]}` : null };
    }
    case "restored":
      return { who, verb, detail: null };
    case "shared":
    case "unshared": {
      // field „share” — summary „Udostępniono/Unieważniono link: X” (czasownik już to mówi);
      // field „share_can_work” — summary „X: może pracować / tylko podgląd”;
      // field „share_see_all_notes” — summary „X: widzi wszystkie notatki / tylko własne notatki”.
      if (isShareFlagField(entry.field)) {
        return { who, verb: "Zmienił(a) uprawnienia linku", detail: entry.summary ?? null };
      }
      const m = entry.summary ? /link:\s*(.+)$/.exec(entry.summary) : null;
      return { who, verb, detail: m ? `odbiorca: ${m[1]}` : entry.summary ?? null };
    }
    case "moved":
      return {
        who,
        verb,
        detail:
          entry.oldValue || entry.newValue
            ? `${fmtShort(entry.oldValue)} → ${fmtShort(entry.newValue)}`
            : null,
      };
    case "assigned":
    case "unassigned": {
      // Backend w summary podaje nazwisko („Przypisano technika: Jan K.”), w old/new — id.
      const m = entry.summary ? /technika:\s*(.+)$/.exec(entry.summary) : null;
      const name = m?.[1] ?? (a === "assigned" ? entry.newValue : entry.oldValue);
      return { who, verb, detail: name ? `technik: ${name}` : null };
    }
    case "status_changed":
      return {
        who,
        verb,
        detail: `${eventStatusLabel(entry.oldValue ?? "")} → ${eventStatusLabel(entry.newValue ?? "")}`,
      };
    case "updated": {
      const f = entry.field ? ACTIVITY_FIELD_LABELS[entry.field] ?? entry.field : null;
      if (f) {
        return {
          who,
          verb,
          detail: `${f}: ${fieldValue(entry.field, entry.oldValue)} → ${fieldValue(entry.field, entry.newValue)}`,
        };
      }
      return { who, verb, detail: entry.summary ?? null };
    }
    default:
      return { who, verb, detail: entry.summary ?? null };
  }
}

/** Limit długości notatki (backend: 4000). */
export const NOTE_MAX = 4000;

/** „1 notatka” / „3 notatki” / „7 notatek”. */
export function notesLabel(n: number): string {
  const abs = Math.abs(n);
  const last = abs % 10;
  const tens = abs % 100;
  const word = abs === 1 ? "notatka" : last >= 2 && last <= 4 && !(tens >= 12 && tens <= 14) ? "notatki" : "notatek";
  return `${n} ${word}`;
}

/** Inicjały: „Jan Kowalski” → „JK”; „msajdak” → „MS”. */
export function initials(name: string | null | undefined): string {
  if (!name) return "?";
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.trim().slice(0, 2).toUpperCase();
}

/** „Wojtek B.” — krótka forma nazwiska technika. */
export const techShort = (t: { firstName: string; lastName: string }) =>
  `${t.firstName} ${t.lastName ? `${t.lastName[0]}.` : ""}`.trim();

// ---------------------------------------------------------------------------
// Rozliczenie (billing) i protokół — badge'e wydarzeń
// ---------------------------------------------------------------------------

export const BILLING_ORDER: CalendarBilling[] = ["warranty", "free", "paid"];

export const BILLING_META: Record<
  CalendarBilling,
  {
    label: string;
    icon: LucideIcon;
    /** Pigułka (badge). */
    badge: string;
    /** Chip filtra / segment w dialogu. */
    chip: string;
    chipActive: string;
    /** Kolor samej ikony — kompaktowy znacznik w siatce / na kartach. */
    tone: string;
    hint: string;
  }
> = {
  warranty: {
    label: "Gwarancyjny",
    icon: ShieldCheck,
    badge: "bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200",
    chip: "border-indigo-500/50 text-indigo-700 dark:text-indigo-300",
    chipActive: "bg-indigo-500 border-indigo-500 text-white",
    tone: "text-indigo-600 dark:text-indigo-300",
    hint: "w ramach gwarancji",
  },
  free: {
    label: "Darmowy",
    icon: Gift,
    badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
    chip: "border-emerald-500/50 text-emerald-700 dark:text-emerald-300",
    chipActive: "bg-emerald-500 border-emerald-500 text-white",
    tone: "text-emerald-600 dark:text-emerald-300",
    hint: "bez opłat (gest / serwis wewnętrzny)",
  },
  paid: {
    label: "Płatny",
    icon: Banknote,
    badge: "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200",
    chip: "border-amber-500/50 text-amber-700 dark:text-amber-300",
    chipActive: "bg-amber-500 border-amber-500 text-white",
    tone: "text-amber-600 dark:text-amber-400",
    hint: "do zafakturowania",
  },
};

export const billingLabel = (b: string | null | undefined): string =>
  b ? ((BILLING_META as Record<string, { label: string }>)[b]?.label ?? b) : "—";

/** Pełna klasa badge'a rozliczenia (pigułka + kolory jasne/ciemne). */
export function billingBadgeClass(b: CalendarBilling): string {
  return cn(pillClass("neutral"), BILLING_META[b]?.badge);
}

/** Typy, dla których rozliczenie nie ma sensu (pole ukryte, zawsze null). */
export const BILLING_HIDDEN_TYPES: readonly CalendarEventType[] = ["urlop", "biuro", "przygotowanie", "notatka"];
export const billingApplies = (type: CalendarEventType | string): boolean => !BILLING_HIDDEN_TYPES.includes(type as CalendarEventType);

/** Typy „prac na obiekcie” — wykonane wydarzenie bez protokołu dostaje badge „Brak protokołu”. */
export const PROTOCOL_TYPES: readonly CalendarEventType[] = ["serwis", "montaz", "demontaz", "konserwacja", "wizja"];

export type ProtocolBadgeKind = "final" | "draft" | "missing";

/**
 * Stan protokołu dla badge'a: `final` (podpisany/zatwierdzony, zielony), `draft` (szkic, szary),
 * `missing` (bursztynowy „Brak protokołu” — TYLKO wykonane prace typu serwis/montaż/demontaż/konserwacja/wizja),
 * null = nic nie pokazuj.
 */
export function protocolBadgeKind(e: {
  type: CalendarEventType | string;
  status: CalendarEventStatus | string;
  protocol?: { status: "draft" | "final"; signedAt?: string | null; signed?: boolean } | null;
}): ProtocolBadgeKind | null {
  if (e.protocol) return e.protocol.status === "final" || e.protocol.signedAt || e.protocol.signed ? "final" : "draft";
  if (e.status === "done" && PROTOCOL_TYPES.includes(e.type as CalendarEventType)) return "missing";
  return null;
}

export const PROTOCOL_BADGE_META: Record<
  ProtocolBadgeKind,
  { icon: LucideIcon; badge: string; /** Kolor samej ikony — kompaktowy znacznik. */ tone: string; label: (num?: string) => string }
> = {
  final: {
    icon: FileCheck2,
    badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
    tone: "text-emerald-600 dark:text-emerald-300",
    label: (num) => `Protokół ${num ?? ""}`.trim(),
  },
  draft: {
    icon: FileCheck2,
    badge: "bg-slate-200 text-slate-700 dark:bg-slate-500/25 dark:text-slate-200",
    tone: "text-slate-500 dark:text-slate-300",
    label: (num) => `Protokół ${num ?? ""}`.trim(),
  },
  missing: {
    icon: FileX,
    badge: "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200",
    tone: "text-amber-600 dark:text-amber-400",
    label: () => "Brak protokołu",
  },
};

/** Pełna klasa badge'a protokołu. */
export function protocolBadgeClass(kind: ProtocolBadgeKind): string {
  return cn(pillClass("neutral"), PROTOCOL_BADGE_META[kind].badge);
}

/** Deep-link do protokołu w module Protokoły (Technical.tsx obsługuje ?protocol=ID). */
export const protocolHref = (id: number): string => `/technical/protokoly?protocol=${id}`;

// ---------------------------------------------------------------------------
// Realizacje z kalendarza (REALIZATIONS_CONTRACT.md)
// ---------------------------------------------------------------------------

/**
 * Typy wydarzeń objęte automatem realizacji. To domyślna lista z kontraktu —
 * faktyczny zestaw ustala admin (Administracja → Kalendarz), więc UI używa jej
 * wyłącznie do podpowiedzi („powstanie automatycznie…”) i do filtra.
 */
export const REALIZATION_TYPES: readonly CalendarEventType[] = [
  "serwis",
  "montaz",
  "wizja",
  "demontaz",
  "konserwacja",
];

export const realizationApplies = (type: CalendarEventType | string): boolean =>
  REALIZATION_TYPES.includes(type as CalendarEventType);

/**
 * Etykiety pola ZGODNOŚCIOWEGO `kind` (stary, jednowymiarowy rodzaj). W tabeli
 * realizacji nieużywane — tam są dwie osobne kolumny: rodzaj i typ rozliczenia.
 */
export const REALIZATION_KIND_LABEL: Record<RealizationKind, string> = {
  service: "Serwis płatny",
  warranty: "Gwarancyjny",
  installation: "Montaż",
};

/**
 * Rodzaj prac realizacji — ten sam słownik i te same ikony co typy wydarzeń
 * kalendarza (żeby realizacja i wydarzenie wyglądały tak samo), plus „inne”
 * na prace spoza kalendarzowej piątki.
 */
export const REALIZATION_WORK_TYPE_ORDER: RealizationWorkType[] = [
  "serwis",
  "montaz",
  "wizja",
  "demontaz",
  "konserwacja",
  "inne",
];

export const REALIZATION_WORK_TYPE_META: Record<RealizationWorkType, EventTypeMeta> = {
  serwis: EVENT_TYPE_META.serwis,
  montaz: EVENT_TYPE_META.montaz,
  wizja: EVENT_TYPE_META.wizja,
  demontaz: EVENT_TYPE_META.demontaz,
  konserwacja: EVENT_TYPE_META.konserwacja,
  inne: {
    label: "Inne",
    icon: MoreHorizontal,
    chip: "border-slate-400/60 text-slate-600 dark:text-slate-300",
    chipActive: "bg-slate-500 border-slate-500 text-white",
    cssVar: "--cal-biuro",
  },
};

export const realizationWorkTypeLabel = (t: string): string =>
  (REALIZATION_WORK_TYPE_META as Record<string, EventTypeMeta>)[t]?.label ?? t;

/** Kolejność typów rozliczenia w filtrach i segmentach realizacji (płatne najpierw). */
export const REALIZATION_BILLING_ORDER: RealizationBilling[] = ["paid", "warranty", "free"];

export type RealizationBadgeKind = "invoiced" | "open";

/** Stan realizacji dla badge'a; null = wydarzenie bez realizacji. */
export function realizationBadgeKind(e: {
  realization?: CalendarEventRealization | null;
}): RealizationBadgeKind | null {
  if (!e.realization) return null;
  return e.realization.invoiced ? "invoiced" : "open";
}

export const REALIZATION_BADGE_META: Record<
  RealizationBadgeKind,
  { icon: LucideIcon; badge: string; /** Kolor samej ikony — kompaktowy znacznik. */ tone: string; label: string; hint: string }
> = {
  invoiced: {
    icon: Receipt,
    badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
    tone: "text-emerald-600 dark:text-emerald-300",
    label: "Zafakturowana",
    hint: "realizacja rozliczona — edycja wydarzenia jej nie zmienia",
  },
  open: {
    icon: Receipt,
    badge: "bg-slate-200 text-slate-700 dark:bg-slate-500/25 dark:text-slate-200",
    tone: "text-slate-500 dark:text-slate-300",
    label: "Realizacja",
    hint: "nierozliczona — synchronizuje się z wydarzeniem",
  },
};

/** Pełna klasa badge'a realizacji. */
export function realizationBadgeClass(kind: RealizationBadgeKind): string {
  return cn(pillClass("neutral"), REALIZATION_BADGE_META[kind].badge);
}

/** Kwota realizacji w formacie PLN (badge / podgląd). */
const plnFmt = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN", maximumFractionDigits: 0 });
export const realizationMoney = (v: number | null | undefined): string => plnFmt.format(Number(v || 0));

/**
 * Deep-link do realizacji w module Techniczny (Technical.tsx obsługuje
 * `?realization=ID`; `date` pozwala od razu ustawić właściwy miesiąc).
 */
export const realizationHref = (id: number, date?: string | null): string =>
  `/technical/realizacje?realization=${id}${date ? `&date=${date.slice(0, 10)}` : ""}`;

// ---------------------------------------------------------------------------
// Wyceny wydarzeń — dokument „za ile” dla prac PŁATNYCH
// ---------------------------------------------------------------------------

export type QuoteBadgeKind = "filled" | "draft" | "missing";

/**
 * Stan wyceny dla badge'a: `filled` (ma wpisane ilości, zielony), `draft` (szkic
 * z cennika, szary), `missing` (bursztynowy „Brak wyceny” — TYLKO praca płatna,
 * objęta realizacją i już WYKONANA; dopóki jest zaplanowana, brak wyceny nie jest
 * niczym niepokojącym). null = nic nie pokazuj (gwarancja, darmowe, urlop, biuro…).
 */
export function quoteBadgeKind(e: {
  type: CalendarEventType | string;
  status?: CalendarEventStatus | string;
  billing?: CalendarBilling | null;
  quote?: CalendarEventQuote | null;
}): QuoteBadgeKind | null {
  if (e.quote) return e.quote.filledItems > 0 ? "filled" : "draft";
  if (e.billing === "paid" && e.status === "done" && realizationApplies(e.type)) return "missing";
  return null;
}

export const QUOTE_BADGE_META: Record<
  QuoteBadgeKind,
  { icon: LucideIcon; badge: string; /** Kolor samej ikony — kompaktowy znacznik. */ tone: string; label: (num?: string) => string }
> = {
  filled: {
    icon: Calculator,
    badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
    tone: "text-emerald-600 dark:text-emerald-300",
    label: (num) => `Wycena ${num ?? ""}`.trim(),
  },
  draft: {
    icon: Calculator,
    badge: "bg-slate-200 text-slate-700 dark:bg-slate-500/25 dark:text-slate-200",
    tone: "text-slate-500 dark:text-slate-300",
    label: (num) => `Wycena ${num ?? ""}`.trim(),
  },
  missing: {
    icon: FileX,
    badge: "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200",
    tone: "text-amber-600 dark:text-amber-400",
    label: () => "Brak wyceny",
  },
};

/** Pełna klasa badge'a wyceny. */
export function quoteBadgeClass(kind: QuoteBadgeKind): string {
  return cn(pillClass("neutral"), QUOTE_BADGE_META[kind].badge);
}

/** Deep-link do wyceny w module Techniczny (Technical.tsx obsługuje ?quote=ID). */
export const quoteHref = (id: number): string => `/technical/wyceny?quote=${id}`;

/**
 * Tooltip znacznika wyceny:
 *   „Wycena W/2026/03/004 — 1 200,00 zł (2 poz.)”
 *   „Wycena W/2026/03/004 — szkic z cennika, bez wpisanych ilości”
 *   „Brak wyceny — praca płatna, wycena nie została utworzona”
 */
export function quoteTip(e: {
  type: CalendarEventType | string;
  status?: CalendarEventStatus | string;
  billing?: CalendarBilling | null;
  quote?: CalendarEventQuote | null;
}): string | null {
  const kind = quoteBadgeKind(e);
  if (!kind) return null;
  if (kind === "missing") return "Brak wyceny — praca płatna i wykonana, wycena nie została utworzona";
  const num = e.quote?.number ? `Wycena ${e.quote.number}` : "Wycena";
  if (kind === "draft") return `${num} — szkic z cennika, bez wpisanych ilości`;
  const q = e.quote!;
  return `${num} — ${realizationMoneyExact(q.total)} (${pluralPl(q.filledItems, "pozycja", "pozycje", "pozycji")})`;
}

/**
 * Deep-link do wydarzenia w kalendarzu (strona obsługuje `?event=ID&date=`).
 * Bez `department` link prowadzi do kalendarza technicznego — tak działały
 * wszystkie dotychczasowe wywołania (karta obiektu, realizacje, asystent).
 */
export const calendarEventHref = (
  id: number,
  startAt?: string | null,
  department: CalendarDepartment = "technical"
): string =>
  `${department === "handlowy" ? "/handlowy/kalendarz" : "/technical/kalendarz"}?event=${id}${
    startAt ? `&date=${startAt.slice(0, 10)}` : ""
  }`;

// ---------------------------------------------------------------------------
// Teksty tooltipów (hover) — wspólne dla siatki FullCalendar (natywny `title`),
// tablicy, badge'y i dialogu. Wzorzec: „etykieta: wartość”, bez powtarzania
// tego, co i tak widać na ekranie, bez kropki na końcu krótkich etykiet.
// ---------------------------------------------------------------------------

const PLURAL_PL = new Intl.PluralRules("pl-PL");

/** Odmiana liczebnika po polsku: `pluralPl(3, "wydarzenie", "wydarzenia", "wydarzeń")` → „3 wydarzenia”. */
export function pluralPl(n: number, one: string, few: string, many: string): string {
  const cat = PLURAL_PL.select(n);
  return `${n} ${cat === "one" ? one : cat === "few" ? few : many}`;
}

/** „1 wydarzenie” / „3 wydarzenia” / „13 wydarzeń”. */
export const eventsCount = (n: number): string => pluralPl(n, "wydarzenie", "wydarzenia", "wydarzeń");

/** „1 kamera” / „4 kamery” / „5 kamer” (H11, bughunt 2026-11). */
export const camerasCount = (n: number): string => pluralPl(n, "kamera", "kamery", "kamer");

/** „2 dni” / „1 dzień”. */
export const daysCount = (n: number): string => pluralPl(n, "dzień", "dni", "dni");

/** Data bez godziny z dowolnego znacznika API („12.03.2026”). */
export function fmtDateOnly(v: string | null | undefined): string {
  if (!v) return "—";
  const d = parseTimestamp(v);
  if (Number.isNaN(d.getTime())) return v;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** Kwota realizacji z groszami — do tooltipów („4 500,00 zł”). */
const plnExactFmt = new Intl.NumberFormat("pl-PL", {
  style: "currency",
  currency: "PLN",
  minimumFractionDigits: 2,
});
export const realizationMoneyExact = (v: number | null | undefined): string =>
  plnExactFmt.format(Number(v || 0));

/** „Rozliczenie: gwarancyjny — w ramach gwarancji”. Null → brak tooltipa. */
export function billingTip(b: CalendarBilling | null | undefined): string | null {
  if (!b) return null;
  const m = BILLING_META[b];
  if (!m) return null;
  return `Rozliczenie: ${m.label.toLowerCase()} — ${m.hint}`;
}

/**
 * Tooltip znacznika protokołu:
 *   „Protokół P/2026/03/008 — podpisany 12.03.2026”
 *   „Protokół P/2026/03/008 — szkic, jeszcze niezatwierdzony”
 *   „Brak protokołu — wydarzenie wykonane, protokół nie został utworzony”
 */
export function protocolTip(e: {
  type: CalendarEventType | string;
  status: CalendarEventStatus | string;
  protocol?: { number?: string | null; status: "draft" | "final"; signedAt?: string | null; signed?: boolean } | null;
}): string | null {
  const kind = protocolBadgeKind(e);
  if (!kind) return null;
  if (kind === "missing") return "Brak protokołu — wydarzenie wykonane, protokół nie został utworzony";
  const num = e.protocol?.number ? `Protokół ${e.protocol.number}` : "Protokół";
  if (kind === "draft") return `${num} — szkic, jeszcze niezatwierdzony`;
  const signedAt = e.protocol?.signedAt;
  return signedAt ? `${num} — podpisany ${fmtDateOnly(signedAt)}` : `${num} — zatwierdzony`;
}

/**
 * Tooltip znacznika realizacji:
 *   „Realizacja #97 — nierozliczona, 4 500,00 zł
 *    Serwis płatny · Magazyn Centralny · 12.03.2026”
 */
export function realizationTip(r: CalendarEventRealization | null | undefined): string | null {
  if (!r) return null;
  const head = `Realizacja #${r.id} — ${r.invoiced ? "zafakturowana" : "nierozliczona"}, ${realizationMoneyExact(r.total)}`;
  const rest = [REALIZATION_KIND_LABEL[r.kind] ?? r.kind, r.site, r.date ? fmtDateOnly(r.date) : ""]
    .filter(Boolean)
    .join(" · ");
  return rest ? `${head}\n${rest}` : head;
}

/** „Termin minął 2 dni temu, status wciąż Zaplanowane” — dla wydarzeń po terminie. */
export function overdueTip(
  e: { endAt: string; status: CalendarEventStatus | string },
  now: Date | number = Date.now()
): string {
  const end = parseLocal(e.endAt).getTime();
  const ms = (typeof now === "number" ? now : now.getTime()) - end;
  const status = eventStatusLabel(String(e.status));
  if (!Number.isFinite(ms) || ms <= 0) return `Termin minął, status wciąż ${status}`;
  const mins = Math.floor(ms / 60_000);
  const when =
    mins < 60
      ? `${pluralPl(Math.max(mins, 1), "minutę", "minuty", "minut")} temu`
      : mins < 1440
        ? `${pluralPl(Math.floor(mins / 60), "godzinę", "godziny", "godzin")} temu`
        : `${daysCount(Math.floor(mins / 1440))} temu`;
  return `Termin minął ${when}, status wciąż ${status}`;
}

/**
 * Pełny opis wydarzenia jako jeden tekst — dziś służy `aria-label` kafelka
 * (czytniki ekranu) i podglądom tekstowym. Wersja pokazywana wzrokowo to
 * `eventTipData` (te same treści rozbite na pola).
 */
export function eventTooltipText(
  ev: {
    title: string;
    type: CalendarEventType | string;
    status: CalendarEventStatus | string;
    startAt: string;
    endAt: string;
    allDay: boolean;
    objectName?: string | null;
    location?: string | null;
    billing?: CalendarBilling | null;
    protocol?: CalendarEvent["protocol"];
    realization?: CalendarEventRealization | null;
    technicians?: { id?: number; firstName: string; lastName: string }[];
    /**
     * Przypisani handlowcy (dział handlowy). Wydarzenia techniczne tego pola
     * nie mają, więc ich dymek wygląda dokładnie tak, jak przed dodaniem.
     */
    salespeople?: { id?: number; firstName: string; lastName: string }[];
    series?: { freq: CalendarSeriesFreq; interval: number } | null;
    seriesId?: number | null;
    seriesIndex?: number;
    seriesTotal?: number;
    notesCount?: number;
    deletedAt?: string | null;
    /** Kafelek typu `notatka` — treść notatki źródłowej trafia do dymka. */
    sourceNote?: { text: string; userLabel?: string | null; eventTitle?: string } | null;
  },
  now: Date | number = Date.now()
): string {
  const typeLabel = eventTypeLabel(String(ev.type));
  const lines: string[] = [
    ev.title,
    [typeLabel, ev.objectName || ""].filter(Boolean).join(" · "),
    eventTermLine(ev),
  ];
  if (ev.sourceNote) {
    const body = noteSnippet(ev.sourceNote.text, 160);
    lines.push(`Notatka${ev.sourceNote.userLabel ? ` (${ev.sourceNote.userLabel})` : ""}: ${body || "sam załącznik"}`);
    if (ev.sourceNote.eventTitle) lines.push(`Z wydarzenia: ${ev.sourceNote.eventTitle}`);
  }
  if (ev.location) lines.push(`Lokalizacja: ${ev.location}`);
  if (ev.technicians?.length) {
    lines.push(
      `${ev.technicians.length > 1 ? "Technicy" : "Technik"}: ${ev.technicians
        .map((t) => `${t.firstName} ${t.lastName}`.trim())
        .join(", ")}`
    );
  }
  if (ev.salespeople?.length) {
    lines.push(
      `${ev.salespeople.length > 1 ? "Handlowcy" : "Handlowiec"}: ${ev.salespeople
        .map((s) => `${s.firstName} ${s.lastName}`.trim())
        .join(", ")}`
    );
  }
  // Status + rozliczenie + protokół + realizacja w jednej linii „Status: …”.
  const statusBits = [eventStatusLabel(String(ev.status))];
  if (ev.billing && BILLING_META[ev.billing]) statusBits.push(BILLING_META[ev.billing].label.toLowerCase());
  const kind = protocolBadgeKind(ev);
  if (kind === "final") {
    statusBits.push(
      `protokół ${ev.protocol?.number ?? ""}`.trim() + (ev.protocol?.signedAt ? " (podpisany)" : " (zatwierdzony)")
    );
  } else if (kind === "draft") {
    statusBits.push(`protokół ${ev.protocol?.number ?? ""}`.trim() + " (szkic)");
  } else if (kind === "missing") {
    statusBits.push("brak protokołu");
  }
  if (ev.realization) {
    statusBits.push(
      `realizacja #${ev.realization.id} ${ev.realization.invoiced ? "zafakturowana" : "nierozliczona"}`
    );
  }
  lines.push(`Status: ${statusBits.join(" · ")}`);
  if (ev.seriesId) {
    const freq = ev.series ? seriesShortLabel(ev.series.freq, ev.series.interval) : "seria";
    const pos = ev.seriesIndex != null && ev.seriesTotal != null ? ` (${ev.seriesIndex}/${ev.seriesTotal})` : "";
    lines.push(`Seria: ${freq}${pos}`);
  }
  if (ev.notesCount) lines.push(notesLabel(ev.notesCount));
  const isPending = ev.status === "planned" || ev.status === "confirmed";
  if (isPending && parseLocal(ev.endAt).getTime() < (typeof now === "number" ? now : now.getTime())) {
    lines.push(overdueTip({ endAt: ev.endAt, status: ev.status }, now));
  }
  if (ev.deletedAt) lines.push("Wydarzenie usunięte (w koszu)");
  return lines.filter(Boolean).join("\n");
}

// ---------------------------------------------------------------------------
// Ustrukturyzowany dymek wydarzenia (własny tooltip, patrz components/ui/tooltip)
// ---------------------------------------------------------------------------

/** Wejście wspólne dla `eventTooltipText` i `eventTipData`. */
export type EventTipInput = Parameters<typeof eventTooltipText>[0];

const STATUS_TONE: Record<CalendarEventStatus, TipTone> = {
  planned: "info",
  confirmed: "good",
  done: "neutral",
  cancelled: "bad",
};

const BILLING_TONE: Record<CalendarBilling, TipTone> = {
  warranty: "info",
  free: "good",
  paid: "warn",
};

const PROTOCOL_TONE: Record<ProtocolBadgeKind, TipTone> = {
  final: "good",
  draft: "neutral",
  missing: "warn",
};

/** Domyślna podpowiedź na dole dymka kafelka w siatce / na karcie tablicy. */
export const EVENT_TIP_HINT = "Kliknij, by otworzyć · prawy przycisk: więcej";

/**
 * Dymek wydarzenia ląduje z boku (z prawej, a przy prawej krawędzi ekranu
 * z lewej), potem na dole, a na górze dopiero w ostateczności: kafelek w siatce
 * jest wąski i wysoki, więc bok nie zasłania sąsiednich godzin, a szeroki wiersz
 * listy / karta tablicy nie ma miejsca po bokach i sama spada na dół.
 */
export const EVENT_TIP_SIDES: TooltipSide[] = ["right", "left", "bottom", "top"];

/**
 * To samo, co `eventTooltipText`, ale rozbite na pola — nagłówek z kropką typu,
 * linia „Typ · Obiekt”, termin, technicy, pigułki stanu i ostrzeżenia.
 * Renderuje to `RichTip` z `@/components/ui/tooltip`.
 */
export function eventTipData(
  ev: EventTipInput,
  opts: {
    hint?: string | null;
    warnings?: string[];
    now?: Date | number;
    /** W kalendarzu dzień widać z siatki — wtedy termin bez daty (fmtRangeCompact). */
    compactDate?: boolean;
    /** Gotowa linia dojazdu („wyjazd 05:21 · dojazd 1 godz.”) — liczy ją `departureLine` z lib/travel. */
    departure?: string | null;
    /**
     * Zalogowana osoba w polu przypisanych działu — przy niej dopisek „(Ty)”
     * (i trafia na początek listy). Brak = bez oznaczenia.
     */
    me?: { field: "technicians" | "salespeople"; id: number } | null;
  } = {}
): RichTip {
  const now = opts.now ?? Date.now();
  const type = ev.type as CalendarEventType;
  const typeLabel = eventTypeLabel(String(ev.type));

  const rows: TipRow[] = [{ icon: "clock", text: eventTermLine(ev, opts.compactDate) }];
  if (ev.sourceNote) {
    rows.push({
      icon: "note",
      label: ev.sourceNote.userLabel || undefined,
      text: noteSnippet(ev.sourceNote.text, 160) || "sam załącznik",
    });
    if (ev.sourceNote.eventTitle) {
      rows.push({ icon: "object", label: "Z wydarzenia", text: ev.sourceNote.eventTitle });
    }
  }
  if (opts.departure) rows.push({ icon: "route", text: opts.departure });
  /** Lista przypisanych z „(Ty)” przy zalogowanej osobie (ona pierwsza). */
  const people = (
    list: { id?: number; firstName: string; lastName: string }[],
    field: "technicians" | "salespeople"
  ) => {
    const meId = opts.me?.field === field ? opts.me.id : null;
    const isMe = (p: { id?: number }) => meId != null && p.id === meId;
    return [...list.filter(isMe), ...list.filter((p) => !isMe(p))]
      .map((p) => `${p.firstName} ${p.lastName}`.trim() + (isMe(p) ? " (Ty)" : ""))
      .join(", ");
  };
  if (ev.technicians?.length) {
    rows.push({
      icon: "users",
      label: ev.technicians.length > 1 ? "Technicy" : "Technik",
      text: people(ev.technicians, "technicians"),
    });
  }
  if (ev.salespeople?.length) {
    rows.push({
      icon: "users",
      label: ev.salespeople.length > 1 ? "Handlowcy" : "Handlowiec",
      text: people(ev.salespeople, "salespeople"),
    });
  }
  if (ev.location) rows.push({ icon: "pin", label: "Lokalizacja", text: ev.location });
  if (ev.seriesId) {
    const freq = ev.series ? seriesShortLabel(ev.series.freq, ev.series.interval) : "seria";
    const pos = ev.seriesIndex != null && ev.seriesTotal != null ? ` (${ev.seriesIndex}/${ev.seriesTotal})` : "";
    rows.push({ icon: "repeat", label: "Seria", text: `${freq}${pos}` });
  }
  if (ev.notesCount) rows.push({ icon: "note", text: notesLabel(ev.notesCount) });

  const status = ev.status as CalendarEventStatus;
  const pills: TipPill[] = [
    { label: eventStatusLabel(String(ev.status)), tone: STATUS_TONE[status] ?? "neutral" },
  ];
  if (ev.billing && BILLING_META[ev.billing]) {
    pills.push({ label: BILLING_META[ev.billing].label, tone: BILLING_TONE[ev.billing] });
  }
  const kind = protocolBadgeKind(ev);
  if (kind) {
    const num = ev.protocol?.number ? ` ${ev.protocol.number}` : "";
    const label =
      kind === "missing"
        ? "Brak protokołu"
        : kind === "draft"
          ? `Protokół${num} · szkic`
          : `Protokół${num} · ${ev.protocol?.signedAt ? "podpisany" : "zatwierdzony"}`;
    pills.push({ label, tone: PROTOCOL_TONE[kind] });
  }
  if (ev.realization) {
    pills.push({
      label: `Realizacja #${ev.realization.id} · ${ev.realization.invoiced ? "zafakturowana" : "nierozliczona"}`,
      tone: ev.realization.invoiced ? "good" : "neutral",
    });
  }

  const warnings = [...(opts.warnings ?? [])];
  const pending = ev.status === "planned" || ev.status === "confirmed";
  if (pending && parseLocal(ev.endAt).getTime() < (typeof now === "number" ? now : now.getTime())) {
    warnings.push(overdueTip({ endAt: ev.endAt, status: ev.status }, now));
  }
  if (ev.deletedAt) warnings.push("Wydarzenie usunięte (w koszu)");

  return {
    title: ev.title,
    accentClass: EVENT_TYPE_UI[type]?.dot,
    strike: ev.status === "cancelled" || !!ev.deletedAt,
    meta: [typeLabel, ev.objectName || ""].filter(Boolean).join(" · "),
    rows,
    pills,
    warnings,
    hint: opts.hint === null ? undefined : (opts.hint ?? EVENT_TIP_HINT),
    side: "right",
    fallback: EVENT_TIP_SIDES,
  };
}

/**
 * Jednolinijkowy `aria-label` dla kafelka — czytnik ekranu dostaje to samo, co
 * widzi wzrokowiec w dymku.
 */
export const eventTipAria = (ev: EventTipInput, now?: Date | number): string =>
  eventTooltipText(ev, now).replace(/\n/g, " · ");

/**
 * Rozbicie krótkiego opisu „Nagłówek — wyjaśnienie” (billingTip / protocolTip /
 * realizationTip) na pogrubiony tytuł i treść dymka.
 */
export function splitTip(text: string | null | undefined): RichTip | null {
  if (!text) return null;
  const [head, ...rest] = text.split("\n");
  const dash = head.indexOf(" — ");
  if (dash < 0) return { title: head, text: rest.join("\n") || undefined };
  return { title: head.slice(0, dash), text: [head.slice(dash + 3), ...rest].join("\n") };
}

/**
 * Technik wcisnął „Rozpocznij” w panelu i jeszcze nie „Zakończ”: kafelek
 * w kalendarzu świeci złotem (klasa `cal-running`). Statusy końcowe i kosz
 * gaszą poświatę nawet przy zostawionym znaczniku — biuro mogło zamknąć
 * zlecenie z desktopa.
 */
export function isRunning(ev: {
  startedAt?: string | null;
  finishedAt?: string | null;
  status: string;
  deletedAt?: string | null;
}): boolean {
  return !!ev.startedAt && !ev.finishedAt && ev.status !== "done" && ev.status !== "cancelled" && !ev.deletedAt;
}
