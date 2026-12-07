/**
 * „HISTORIA” KARTY SZANSY (Paczka B przebudowy karty — docs/KARTA-SZANSY-KONTRAKT.md,
 * makieta docs/makiety/karta-szansy-makieta.html, lewa kolumna).
 *
 * Jedna kolumna pracy zamiast trzech kart (aktywności, następny krok, oś czasu):
 * — KOMPOZYTOR: „Co ustaliłeś?” + typ (Telefon / Spotkanie / Mail / Notatka) +
 *   „potem zaplanuj następny krok” (domyślnie zaznaczone). Zapis = zwykłe
 *   WYKONANE wydarzenie kalendarza handlowego (żadnego nowego bytu). „Notatka”
 *   to NOTATKA SZANSY: wydarzenie typu „notatka” bez `noteId`, przypięte do
 *   szansy, na cały dzień (K5 testu 2026-11-28; backend: `parseInput` w
 *   src/lib/calendar-mutations.ts). Dzięki temu w Historii, filtrze „Notatka”
 *   aktywności i w kalendarzu jest notatką, a nie wykonanym zadaniem.
 * — HISTORIA z filtrem Wszystko / Rozmowy / Zmiany: „Zaplanowane” (zaległe na
 *   czerwono, bez kroku pokazanego już w panelu „Teraz” — decyzja 5 kontraktu),
 *   „Wykonane” przemieszane z wpisami dawnej „Osi czasu” jako szare
 *   jednowierszowe wpisy; „Pokaż starsze (N)”.
 *
 * ZDJĘCIA I PLIKI w kompozytorze (docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md): „Dodaj pliki”,
 * przeciągnięcie albo Ctrl+V w polu. Po utworzeniu wydarzenia pliki idą jako NOTATKA
 * tego wydarzenia (`calendarApi.addNoteWithFiles` — ten sam mechanizm, limity i izolacja
 * działów co notatki kalendarza; notatka szansy od 2026-12-07 też przyjmuje dziennik).
 * W Historii miniatury pokazuje `EventNoteAttachments` przy wierszach z notatkami.
 *
 * Aktywności pobiera sam (`calendarApi.getEvents`, to samo okno co dawna karta),
 * a odświeża je przy każdej nowej wersji `lead` — strona po `onChanged()`
 * przeładowuje szansę, więc obie części (ta i `LeadNowPanel`) dostają świeże
 * dane jednym zapytaniem (wspólny bufor `useLeadEvents`).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type Ref } from "react";
import { ChevronDown, ChevronRight, History as HistoryIcon, Loader2, Mail, NotebookPen, Phone, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { tip } from "@/components/ui/tooltip";
import { CalendarEventDialog, type CalendarDialogMode, type CalendarEventPrefill } from "@/components/CalendarEventDialog";
import { calendarApi, type ActivityEntry, type CalendarEvent, type CalendarEventType, type LeadDetail } from "@/lib/api";
import { SALES_CALENDAR } from "@/lib/calendar-config";
import { EVENT_TYPE_META, describeActivity, fmtRelative, pluralPl, fmtTimestamp, parseLocal, parseTimestamp, toDateTimeStr } from "@/lib/calendar-labels";
import { LEAD_STAGE_META, isClosedStage } from "@/lib/sales-labels";
import { cn } from "@/lib/utils";
import { useAuth } from "@/auth/AuthProvider";
import { ActivityStreamRow, splitActivities, type ActivityBuckets, type ActivityGroup } from "./ActivityList";
import { EventNoteAttachments } from "./EventNoteAttachments";
import { AttachmentUploader, usePendingAttachments } from "@/components/AttachmentUploader";
import { clipboardFiles } from "@/lib/clipboard";
import { readPhotoMeta } from "@/lib/photo-meta";

// ---------------------------------------------------------------------------
// Wspólne z LeadNowPanel: aktywności szansy i wybór następnego kroku
// ---------------------------------------------------------------------------

/** Okno pobierania aktywności — jak dawna karta: dwa lata w tył i w przód. */
const ACTIVITY_WINDOW_DAYS = 730;

const dayOffset = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Bufor zapytania per obiekt `lead`: panel „Teraz” i Historia renderują się z tym
 * samym obiektem szansy, więc pytają o aktywności raz. Nowy obiekt (po
 * przeładowaniu karty) = nowe zapytanie.
 */
const inflight = new WeakMap<LeadDetail, Promise<CalendarEvent[]>>();

// eslint-disable-next-line react-refresh/only-export-components
export function fetchLeadEvents(lead: LeadDetail, force = false): Promise<CalendarEvent[]> {
  const cached = !force ? inflight.get(lead) : undefined;
  if (cached) return cached;
  const p = calendarApi
    .getEvents({ department: "handlowy", leadId: lead.id, from: dayOffset(-ACTIVITY_WINDOW_DAYS), to: dayOffset(ACTIVITY_WINDOW_DAYS) })
    .then((r) => r.data ?? [])
    .catch(() => [] as CalendarEvent[]);
  inflight.set(lead, p);
  return p;
}

/** Aktywności szansy (wydarzenia kalendarza handlowego) + podział na kubełki. */
// eslint-disable-next-line react-refresh/only-export-components
export function useLeadEvents(lead: LeadDetail) {
  const [events, setEvents] = useState<CalendarEvent[] | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchLeadEvents(lead).then((list) => alive && setEvents(list));
    return () => {
      alive = false;
    };
  }, [lead]);
  const refresh = useCallback(async () => {
    setEvents(await fetchLeadEvents(lead, true));
  }, [lead]);
  const buckets = useMemo(
    () => splitActivities(events ?? [], { upcomingDays: ACTIVITY_WINDOW_DAYS, doneDays: ACTIVITY_WINDOW_DAYS }),
    [events]
  );
  return { events, loading: events === null, buckets, refresh };
}

/**
 * Wydarzenie „żywe” dla prowadzenia karty (T4, test 2026-11-28): nieusunięte i NIEODWOŁANE.
 * Jedna definicja dla „Teraz” (kroki: rozmowa, wizja) i akcji głównej nagłówka — tak jak
 * kubełki aktywności (`splitActivities`) i backend („następny krok” pomija `cancelled`).
 */
// eslint-disable-next-line react-refresh/only-export-components
export const isLiveLeadEvent = (e: CalendarEvent): boolean => !e.deletedAt && e.status !== "cancelled";

/**
 * Chwila wpisu w historii (T10): notatka — kiedy ją zapisano; zrobione wydarzenie z terminem
 * w PRZYSZŁOŚCI (kliknięte „Zrobione” przed czasem) — chwila oznaczenia (`updatedAt`), nie termin.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function eventMoment(ev: CalendarEvent, now = Date.now()): number {
  if (ev.allDay && ev.type === "notatka" && ev.createdAt) return parseTimestamp(ev.createdAt).getTime();
  const start = parseLocal(ev.startAt).getTime();
  if (ev.status === "done" && start > now && ev.updatedAt) {
    const upd = parseTimestamp(ev.updatedAt).getTime();
    if (Number.isFinite(upd)) return Math.min(start, upd);
  }
  return start;
}

/**
 * NASTĘPNY KROK (audyt U4, decyzja 5): najpierw ZALEGŁY (najstarszy), potem
 * dzisiejszy, potem najbliższy zaplanowany.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function pickNextStep(b: ActivityBuckets): { ev: CalendarEvent; group: ActivityGroup } | null {
  if (b.overdue[0]) return { ev: b.overdue[0], group: "overdue" };
  if (b.today[0]) return { ev: b.today[0], group: "today" };
  if (b.upcoming[0]) return { ev: b.upcoming[0], group: "upcoming" };
  return null;
}

/** Jedna instancja `CalendarEventDialog` (podgląd / edycja / nowa) — wspólny kształt dla obu komponentów. */
// eslint-disable-next-line react-refresh/only-export-components
export function useLeadEventDialog(lead: LeadDetail, canEdit: boolean, onChanged: () => void) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<CalendarDialogMode>("create");
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [prefill, setPrefill] = useState<CalendarEventPrefill | null>(null);
  const [nonce, setNonce] = useState(0);

  const plan = useCallback(
    (extra?: Partial<CalendarEventPrefill>) => {
      setMode("create");
      setEvent(null);
      setPrefill({ leadId: lead.id, assigneeIds: lead.salespersonId != null ? [lead.salespersonId] : undefined, ...extra });
      setNonce((n) => n + 1);
      setOpen(true);
    },
    [lead.id, lead.salespersonId]
  );
  const openEvent = useCallback(
    (ev: CalendarEvent) => {
      setMode(canEdit && !ev.deletedAt ? "edit" : "view");
      setEvent(ev);
      setPrefill(null);
      setNonce((n) => n + 1);
      setOpen(true);
    },
    [canEdit]
  );

  const dialog = open ? (
    <CalendarEventDialog
      key={nonce}
      config={SALES_CALENDAR}
      open={open}
      mode={mode}
      event={event}
      prefill={prefill}
      onClose={() => setOpen(false)}
      onSaved={() => {
        setOpen(false);
        onChanged();
      }}
      onDeleted={() => {
        setOpen(false);
        onChanged();
      }}
      onEdit={canEdit ? () => setMode("edit") : undefined}
      onPlanNext={(p) => plan({ leadId: p.leadId ?? lead.id, assigneeIds: p.assigneeIds })}
    />
  ) : null;

  return { plan, openEvent, dialog };
}

// ---------------------------------------------------------------------------
// Kompozytor
// ---------------------------------------------------------------------------

type ComposerKind = "telefon" | "spotkanie" | "email" | "notatka";

const COMPOSER_KINDS: { key: ComposerKind; label: string; icon: typeof Phone; type: CalendarEventType }[] = [
  { key: "telefon", label: "Telefon", icon: Phone, type: "telefon" },
  { key: "spotkanie", label: "Spotkanie", icon: Users, type: "spotkanie" },
  { key: "email", label: "Mail", icon: Mail, type: "email" },
  // „Notatka” → notatka szansy (typ „notatka” bez `noteId`, patrz komentarz na górze pliku).
  { key: "notatka", label: "Notatka", icon: NotebookPen, type: "notatka" },
];

/** Tytuł z pierwszej linii (do 90 znaków); opis = reszta (albo całość, gdy tytuł ucięty). */
function splitNote(text: string): { title: string; description: string | null } {
  const t = text.trim();
  const [firstRaw, ...restLines] = t.split(/\r?\n/);
  const first = firstRaw.trim();
  if (first.length > 90) return { title: `${first.slice(0, 87).trimEnd()}…`, description: t };
  const rest = restLines.join("\n").trim();
  return { title: first, description: rest || null };
}

/**
 * Kompozytor szybkiej notatki. Układ v2: stoi w panelu „Teraz” (tam handlowiec zamyka krok
 * i zapisuje ustalenie) i jest ZWARTY — jedna linia pola; typy, „potem zaplanuj następny krok”
 * i „Zapisz” pojawiają się dopiero po kliknięciu w pole (albo gdy jest w nim tekst).
 */
/** Bugfixy po 1.26.2 (pkt 6): „kiedy” rozmowy z kompozytora — domyślnie chwila zapisu. */
type ComposerWhen = "now" | "yesterday" | "pick";

/** `YYYY-MM-DDTHH:mm` (wartość `<input type="datetime-local">`) z lokalnej daty. */
const toLocalInput = (d: Date) => toDateTimeStr(d);

/** Najdłuższy wpis kompozytora (tytuł + opis po stronie API). */
const COMPOSER_MAX = 5000;

export function Composer({
  lead,
  onSaved,
  compact = false,
  textareaRef,
}: {
  lead: LeadDetail;
  onSaved: (planNext: boolean) => void;
  compact?: boolean;
  /** Pole tekstu — rodzic może w nie wstawić kursor (telefon: „Zapisz ustalenie” otwiera pole). */
  textareaRef?: Ref<HTMLTextAreaElement>;
}) {
  const [text, setText] = useState("");
  const [when, setWhen] = useState<ComposerWhen>("now");
  const [whenOpen, setWhenOpen] = useState(false);
  const [pickAt, setPickAt] = useState("");
  const [active, setActive] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const [kind, setKind] = useState<ComposerKind>("telefon");
  const [planNext, setPlanNext] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closed = isClosedStage(lead.stage);
  const queue = usePendingAttachments({ scopeSuffix: "w jednym wpisie" });
  const hasFiles = queue.pending.length > 0;

  const onPaste = (e: ReactClipboardEvent<HTMLElement>) => {
    if (e.defaultPrevented) return;
    const files = clipboardFiles(e.clipboardData);
    if (files.length === 0) return; // sam tekst — wkleja się normalnie
    e.preventDefault();
    setActive(true);
    queue.addFiles(files, 0);
  };
  const onDrop = (e: ReactDragEvent<HTMLElement>) => {
    // Strefa uploadera obsłużyła już upuszczenie sama (preventDefault) — bez dublowania.
    if (e.defaultPrevented || !e.dataTransfer?.files?.length) return;
    e.preventDefault();
    setActive(true);
    queue.addFiles(Array.from(e.dataTransfer.files), 0);
  };

  const save = async () => {
    const t = text.trim();
    const files = queue.pending.map((p) => p.file);
    if (!t && files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      // Same pliki bez słowa komentarza — tytuł wpisu z nazwy pliku.
      const { title, description } = t
        ? splitNote(t)
        : { title: files.length === 1 ? files[0].name : `Załączniki (${files.length})`, description: null };
      const isNote = kind === "notatka";
      // „Inna data” dotyczy rozmów (telefon / spotkanie / mail); notatka zawsze z chwilą zapisu.
      let start = new Date();
      if (!isNote && when === "yesterday") start = new Date(start.getTime() - 86_400_000);
      if (!isNote && when === "pick") {
        const picked = pickAt ? new Date(pickAt) : null;
        if (!picked || Number.isNaN(picked.getTime())) {
          setError("Wybierz datę i godzinę rozmowy.");
          setBusy(false);
          return;
        }
        if (picked.getTime() > Date.now() + 60_000) {
          setError("Data rozmowy nie może być w przyszłości — przyszłe kroki zaplanuj w kalendarzu.");
          setBusy(false);
          return;
        }
        start = picked;
      }
      // Notatka szansy: cały dzień (backend i tak wymusza jeden dzień), bez godzinowego kafla.
      const day = toDateTimeStr(start).slice(0, 10);
      const end = new Date(start.getTime() + 15 * 60_000);
      const created = await calendarApi.create({
        type: COMPOSER_KINDS.find((k) => k.key === kind)?.type ?? "telefon",
        title,
        description,
        startAt: isNote ? day : toDateTimeStr(start),
        endAt: isNote ? day : toDateTimeStr(end),
        allDay: isNote,
        status: "done",
        department: "handlowy",
        technicianIds: [],
        salespersonIds: lead.salespersonId != null ? [lead.salespersonId] : [],
        leadId: lead.id,
      });
      // Pliki jako notatka utworzonego wpisu. Błąd nie cofa wpisu — mówimy o nim wprost.
      let fileError: string | null = null;
      if (files.length && created.data) {
        try {
          const photoMeta = await Promise.all(files.map((f) => (f.type.startsWith("image/") ? readPhotoMeta(f, "upload") : null)));
          await calendarApi.addNoteWithFiles(created.data.id, "", files, { photoMeta });
        } catch (e) {
          fileError = `Wpis zapisany, ale pliki nie zostały dodane: ${e instanceof Error && e.message ? e.message : "błąd"}. Dodaj je w oknie wpisu.`;
        }
      }
      queue.clearPending();
      if (fileError) setError(fileError);
      setText("");
      setWhen("now");
      setWhenOpen(false);
      setPickAt("");
      // T11: po zapisie kompozytor wraca do zwiniętej postaci (fokus zostawał na „Zapisz”).
      setActive(false);
      if (boxRef.current?.contains(document.activeElement)) (document.activeElement as HTMLElement | null)?.blur();
      onSaved(planNext && !closed);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Nie udało się zapisać notatki.");
    } finally {
      setBusy(false);
    }
  };

  const expanded = !compact || active || !!text || hasFiles;
  return (
    <div
      ref={boxRef}
      className={cn("space-y-2", compact ? "" : "border-b p-3")}
      data-testid="lead-composer"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) e.preventDefault();
      }}
      onDrop={onDrop}
      onPaste={onPaste}
      data-expanded={expanded ? "1" : undefined}
      onFocus={() => setActive(true)}
      onBlur={(e) => {
        // Okno wyboru plików zabiera fokus całemu dokumentowi — wtedy nie zwijamy,
        // bo zwinięcie odmontowałoby ukryty <input type="file"> przed wyborem.
        if (!document.hasFocus()) return;
        if (!boxRef.current?.contains(e.relatedTarget as Node | null)) setActive(false);
      }}
    >
      <Textarea
        rows={text.includes("\n") || text.length > 80 ? 4 : text ? 2 : 1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save();
        }}
        placeholder={compact ? "Co ustaliłeś z klientem? Zapisz…" : "Co ustaliłeś? Dopisz notatkę z rozmowy…"}
        aria-label="Zapisz ustalenie z klientem"
        className={cn("resize-y bg-muted/30", compact && !expanded ? "min-h-[40px] py-2" : "min-h-[44px]")}
        maxLength={COMPOSER_MAX}
        data-testid="lead-composer-text"
        ref={textareaRef}
      />
      {text.length >= COMPOSER_MAX && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400" role="status" data-testid="lead-composer-limit">
          Limit {COMPOSER_MAX} znaków — dłuższy tekst został ucięty. Resztę zapisz w kolejnym wpisie.
        </p>
      )}
      {expanded && (
        <AttachmentUploader
          queue={queue}
          existingCount={0}
          disabled={busy}
          label="Zdjęcia i pliki"
          testid="lead-composer-upl"
        />
      )}
      {expanded && (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <div className="flex flex-wrap gap-1 md:gap-1.5" role="radiogroup" aria-label="Rodzaj wpisu">
          {COMPOSER_KINDS.map((k) => (
            <button
              key={k.key}
              type="button"
              role="radio"
              aria-checked={kind === k.key}
              onClick={() => setKind(k.key)}
              data-testid={`lead-composer-type-${k.key}`}
              className={cn(
                "inline-flex h-9 items-center gap-1 rounded-full border px-2 text-xs md:h-8 md:gap-1.5 md:px-2.5 md:text-[13px]",
                kind === k.key ? "border-foreground/30 bg-muted font-semibold" : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <k.icon className="h-3.5 w-3.5" aria-hidden /> {k.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
          {kind !== "notatka" &&
            (whenOpen ? (
              <span className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="Kiedy była rozmowa" data-testid="lead-composer-when">
                {(
                  [
                    ["now", "dziś, teraz"],
                    ["yesterday", "wczoraj"],
                    ["pick", "wybierz…"],
                  ] as [ComposerWhen, string][]
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={when === k}
                    onClick={() => {
                      setWhen(k);
                      if (k === "pick" && !pickAt) setPickAt(toLocalInput(new Date()));
                    }}
                    data-testid={`lead-composer-when-${k}`}
                    className={cn(
                      "inline-flex h-9 items-center rounded-full border px-2 text-xs md:h-7",
                      when === k ? "border-foreground/30 bg-muted font-semibold" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    )}
                  >
                    {label}
                  </button>
                ))}
                {when === "pick" && (
                  <input
                    type="datetime-local"
                    value={pickAt}
                    max={toLocalInput(new Date())}
                    onChange={(e) => setPickAt(e.target.value)}
                    aria-label="Data i godzina rozmowy"
                    className="h-9 rounded-md border bg-background px-2 text-xs md:h-7"
                    data-testid="lead-composer-when-at"
                  />
                )}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setWhenOpen(true)}
                className="inline-flex min-h-[40px] items-center text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline md:min-h-0"
                data-testid="lead-composer-when-toggle"
                {...tip("Rozmowa była wcześniej? Ustaw, kiedy — domyślnie zapisuje się z chwilą zapisu")}
              >
                inna data
              </button>
            ))}
          {!closed && (
            <label className="flex min-h-[40px] cursor-pointer items-center gap-2 text-[13px] text-muted-foreground md:min-h-0">
              <Checkbox
                checked={planNext}
                onCheckedChange={(v) => setPlanNext(v === true)}
                data-testid="lead-composer-plan-next"
              />
              potem zaplanuj następny krok
            </label>
          )}
          <Button size="sm" className="h-10 md:h-8" disabled={busy || (!text.trim() && !hasFiles)} onClick={() => void save()} data-testid="lead-composer-save">
            {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            Zapisz
          </Button>
        </div>
      </div>
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Historia
// ---------------------------------------------------------------------------

type Filter = "all" | "talks" | "changes";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "Wszystko" },
  { key: "talks", label: "Rozmowy" },
  { key: "changes", label: "Zmiany" },
];

/** Ile pozycji „Wykonane/zmiany” na start i ile dokłada „Pokaż starsze”. */
const PAGE = 8;
const MORE = 20;
/** K7 (test 2026-11-28): ile „Zaplanowanych” na start — reszta pod „Pokaż wszystkie zaplanowane (N)”. */
const PLANNED_PAGE = 5;

/**
 * Wpisy osi czasu zapisane jednym ruchem (ten sam autor, te same sekundy —
 * np. „Z oferty …: wdrożenie …”, „… abonament …”) zbijamy w jeden wiersz (D1 audytu).
 */
interface ChangeGroup {
  key: string;
  at: number;
  createdAt: string;
  user: string | null;
  lines: string[];
}

/**
 * Opis wpisu zmiany. Bugfixy po 1.26.2 (pkt 8, spostrzeżenie testu): zmiana etapu zapisana przez
 * ogólny dziennik pól ma surowe klucze („Zmieniono etap: kontakt → wizja”) — pokazujemy nazwy etapów
 * („Etap: Kontakt → Wizja”), jak wpisy pisane przez backend przy zmianie etapu.
 */
function describeChange(e: ActivityEntry): string {
  if (e.entityType === "lead" && e.field === "stage" && /^Zmieniono /.test(e.summary ?? "")) {
    const label = (v: string | null) => (v ? LEAD_STAGE_META[v as keyof typeof LEAD_STAGE_META]?.label ?? v : "—");
    return `${e.userLabel || "System"} — Etap: ${label(e.oldValue)} → ${label(e.newValue)}`;
  }
  return describeActivity(e);
}

function groupChanges(entries: ActivityEntry[]): ChangeGroup[] {
  const out: ChangeGroup[] = [];
  for (const e of entries) {
    const at = parseTimestamp(e.createdAt).getTime();
    const text = describeChange(e) + (e.event ? ` — ${e.event.title}` : "");
    const last = out[out.length - 1];
    if (last && last.user === (e.userLabel ?? null) && Math.abs(last.at - at) < 5_000) {
      last.lines.push(text);
      continue;
    }
    out.push({ key: `${e.entityType}-${e.id}`, at, createdAt: e.createdAt, user: e.userLabel ?? null, lines: [text] });
  }
  return out;
}

type StreamItem =
  | { kind: "event"; at: number; ev: CalendarEvent }
  | { kind: "change"; at: number; group: ChangeGroup };

/**
 * Układ v2: stan rozwinięcia Historii — jeden na użytkownika, nie na szansę.
 * Domknięcie 2026-11-28 (pkt 2): klucz z id konta (`alfa:lead-history-open:<id>`), żeby drugi
 * użytkownik tej samej przeglądarki miał własny stan. Dawny klucz bez id odczytujemy raz jako
 * wartość początkową (przepisujemy na klucz konta) i usuwamy.
 */
const HISTORY_OPEN_LEGACY_KEY = "alfa:lead-history-open";
const historyOpenKey = (userId: number) => `${HISTORY_OPEN_LEGACY_KEY}:${userId}`;

function readHistoryOpen(userId: number | null): boolean {
  if (userId == null) return false;
  try {
    const ls = window.localStorage;
    const own = ls.getItem(historyOpenKey(userId));
    if (own != null) return own === "1";
    const legacy = ls.getItem(HISTORY_OPEN_LEGACY_KEY);
    if (legacy == null) return false;
    ls.setItem(historyOpenKey(userId), legacy === "1" ? "1" : "0");
    ls.removeItem(HISTORY_OPEN_LEGACY_KEY);
    return legacy === "1";
  } catch {
    return false;
  }
}

function writeHistoryOpen(userId: number | null, v: boolean) {
  if (userId == null) return;
  try {
    window.localStorage.setItem(historyOpenKey(userId), v ? "1" : "0");
  } catch {
    /* prywatne okno / zablokowany storage — stan tylko w pamięci */
  }
}

/** Ostatni wpis w jednej linii (kto · co · kiedy) do zwiniętej belki. */
function lastLine(it: StreamItem | undefined): { text: string; when: string } | null {
  if (!it) return null;
  if (it.kind === "event") {
    const meta = EVENT_TYPE_META[it.ev.type];
    const sp = it.ev.salespeople?.[0];
    const who = sp ? `${sp.firstName} ${sp.lastName}`.trim() : null;
    return {
      text: [who, `${meta?.label ?? "Wpis"}: ${it.ev.title}`].filter(Boolean).join(" · "),
      // T10: ta sama chwila co pozycja w strumieniu (`eventMoment`).
      when: fmtRelative(new Date(it.at).toISOString()),
    };
  }
  return { text: it.group.lines[0], when: fmtRelative(it.group.createdAt) };
}

export function LeadHistory({
  lead,
  canEdit,
  onChanged,
  collapsible = false,
  showComposer = false,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onChanged: () => void;
  /** Układ v2: na PC historia jest domyślnie zwinięta do jednej belki (stan pamiętany w localStorage). */
  collapsible?: boolean;
  /** Kompozytor nad historią — domyślnie nie: stoi w panelu „Teraz”. */
  showComposer?: boolean;
}) {
  const { buckets, loading, refresh } = useLeadEvents(lead);
  const userId = useAuth().user?.id ?? null;
  const [open, setOpenState] = useState(() => !collapsible || readHistoryOpen(userId));
  const setOpen = (v: boolean) => {
    setOpenState(v);
    writeHistoryOpen(userId, v);
  };
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(PAGE);
  const [allPlanned, setAllPlanned] = useState(false);

  const changed = useCallback(() => {
    void refresh();
    onChanged();
  }, [refresh, onChanged]);
  const dlg = useLeadEventDialog(lead, canEdit, changed);

  const nextId = pickNextStep(buckets)?.ev.id ?? null;
  const closed = isClosedStage(lead.stage);

  /** Zaplanowane bez kroku z panelu „Teraz” (ten sam krok nie dwa razy). */
  const planned = useMemo(() => {
    const rows: { ev: CalendarEvent; group: ActivityGroup }[] = [
      ...buckets.overdue.map((ev) => ({ ev, group: "overdue" as const })),
      ...buckets.today.map((ev) => ({ ev, group: "today" as const })),
      ...buckets.upcoming.map((ev) => ({ ev, group: "upcoming" as const })),
    ];
    return rows.filter((r) => closed || r.ev.id !== nextId);
  }, [buckets, nextId, closed]);

  const changes = useMemo(() => groupChanges(lead.history ?? []), [lead.history]);
  /** W „Wszystko” pokazujemy zmiany samej szansy — zmiany wydarzeń dublowałyby wiersze aktywności. */
  const leadChanges = useMemo(
    () => groupChanges((lead.history ?? []).filter((e) => !e.event && e.entityType !== "calendar_event")),
    [lead.history]
  );

  const stream: StreamItem[] = useMemo(() => {
    const items: StreamItem[] = [];
    if (filter !== "changes") {
      // Notatka szansy jest całodniowa — w strumieniu staje tam, kiedy ją zapisano, nie o północy.
      for (const ev of buckets.done) items.push({ kind: "event", at: eventMoment(ev), ev });
    }
    if (filter !== "talks") {
      for (const g of filter === "changes" ? changes : leadChanges) items.push({ kind: "change", at: g.at, group: g });
    }
    return items.sort((a, b) => b.at - a.at);
  }, [buckets.done, changes, leadChanges, filter]);

  /** Pełny strumień (bez filtra) — do licznika i „ostatniego wpisu” zwiniętej belki. */
  const allCount = buckets.done.length + leadChanges.length;
  const latest = useMemo(() => {
    const ev = buckets.done
      .map((e) => ({ kind: "event" as const, ev: e, at: eventMoment(e) }))
      .sort((a, b) => b.at - a.at)[0];
    const ch = leadChanges[0] ? { kind: "change" as const, group: leadChanges[0], at: leadChanges[0].at } : undefined;
    return ev && ch ? (ev.at >= ch.at ? ev : ch) : ev ?? ch;
  }, [buckets.done, leadChanges]);

  const shown = stream.slice(0, limit);
  const older = stream.length - shown.length;
  const showPlanned = filter !== "changes" && planned.length > 0;
  const plannedShown = allPlanned ? planned : planned.slice(0, PLANNED_PAGE);
  const plannedHidden = planned.length - plannedShown.length;

  if (collapsible && !open) {
    const last = lastLine(latest);
    const plannedCount = buckets.overdue.length + buckets.today.length + buckets.upcoming.length;
    return (
      <Card className="overflow-hidden" data-testid="lead-history" data-collapsed="1">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={false}
          className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="lead-history-toggle"
        >
          <span className="flex shrink-0 items-center gap-1.5 text-sm font-semibold">
            <HistoryIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
            Historia
            <span className="font-normal text-muted-foreground" data-testid="lead-history-count">
              {loading ? "…" : `(${pluralPl(allCount, "wpis", "wpisy", "wpisów")}${plannedCount ? `, ${pluralPl(plannedCount, "zaplanowana", "zaplanowane", "zaplanowanych")}` : ""})`}
            </span>
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground" data-testid="lead-history-summary">
            {loading ? "" : last ? (
              <>
                Ostatnio: <span className="text-foreground/80">{last.text}</span> · {last.when}
              </>
            ) : (
              "Nic się jeszcze nie wydarzyło."
            )}
          </span>
          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
            Pokaż całą historię <ChevronRight className="h-3.5 w-3.5" />
          </span>
        </button>
        {dlg.dialog}
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden" data-testid="lead-history" data-collapsed={collapsible ? "0" : undefined}>
      {canEdit && showComposer && (
        <Composer
          lead={lead}
          onSaved={(planNext) => {
            changed();
            if (planNext) dlg.plan();
          }}
        />
      )}

      <div className="space-y-3 p-3 pt-3" data-testid="lead-activity-list">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {collapsible ? (
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-expanded
              className="-ml-1 inline-flex items-center gap-1.5 rounded px-1 py-1 text-sm font-semibold hover:bg-muted/50"
              data-testid="lead-history-toggle"
            >
              <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden />
              Historia
              <span className="text-xs font-normal text-muted-foreground">— zwiń</span>
            </button>
          ) : (
            <h2 className="text-sm font-semibold">Historia</h2>
          )}
          <div className="flex gap-0.5 rounded-md p-0.5" role="tablist" aria-label="Filtr historii">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                role="tab"
                aria-selected={filter === f.key}
                onClick={() => {
                  setFilter(f.key);
                  setLimit(PAGE);
                }}
                data-testid={`lead-history-filter-${f.key}`}
                className={cn(
                  "h-9 rounded px-2.5 text-xs md:h-7",
                  filter === f.key ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {loading && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Wczytuję aktywności…
          </p>
        )}

        {showPlanned && (
          <section className="space-y-0.5" aria-label="Zaplanowane">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Zaplanowane
              {!closed && nextId != null && (
                <span className="ml-1.5 font-normal normal-case tracking-normal">· najbliższy krok jest wyżej, w „Teraz”</span>
              )}
            </p>
            <ul className="divide-y">
              {plannedShown.map(({ ev, group }) => (
                <ActivityStreamRow
                  key={ev.id}
                  ev={ev}
                  group={group}
                  testIdPrefix={`lead-${group}`}
                  onOpen={(e) => dlg.openEvent(e)}
                  onDone={canEdit ? changed : undefined}
                  onPostpone={canEdit ? changed : undefined}
                  compact
                />
              ))}
            </ul>
            {(plannedHidden > 0 || (allPlanned && planned.length > PLANNED_PAGE)) && (
              <button
                type="button"
                onClick={() => setAllPlanned((v) => !v)}
                className="mt-1 flex min-h-[44px] w-full items-center justify-center border-t pt-1 text-xs text-muted-foreground hover:text-foreground md:min-h-[32px]"
                data-testid="lead-planned-more"
              >
                {allPlanned ? "Zwiń zaplanowane" : `Pokaż wszystkie zaplanowane (${planned.length})`}
              </button>
            )}
          </section>
        )}

        {!loading && stream.length > 0 && (
          <section className="space-y-0.5" aria-label={filter === "changes" ? "Zmiany" : "Wykonane"}>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {filter === "changes" ? "Zmiany" : "Wykonane"}
            </p>
            <ol className="divide-y" data-testid="lead-timeline">
              {shown.map((it) =>
                it.kind === "event" ? (
                  <ActivityStreamRow
                    key={`e-${it.ev.id}`}
                    ev={it.ev}
                    group="done"
                    testIdPrefix="lead-done"
                    onOpen={(e) => dlg.openEvent(e)}
                    extra={
                      (it.ev.notesCount ?? 0) > 0 ? (
                        <EventNoteAttachments eventId={it.ev.id} notesCount={it.ev.notesCount ?? 0} />
                      ) : undefined
                    }
                  />
                ) : (
                  <ChangeRow key={`c-${it.group.key}`} group={it.group} />
                )
              )}
            </ol>
            {older > 0 && (
              <button
                type="button"
                onClick={() => setLimit((l) => l + MORE)}
                className="mt-1 flex min-h-[44px] w-full items-center justify-center border-t pt-1 text-xs text-muted-foreground hover:text-foreground md:min-h-[32px]"
                data-testid="lead-history-more"
              >
                Pokaż starsze ({older})
              </button>
            )}
          </section>
        )}

        {!loading && stream.length === 0 && !showPlanned && (
          <p className="py-3 text-center text-sm text-muted-foreground" data-testid="lead-history-empty">
            {filter === "changes"
              ? "Brak zmian w historii szansy."
              : filter === "talks"
                ? "Nie zapisano jeszcze żadnej rozmowy."
                : "Nic się jeszcze nie wydarzyło — dopisz pierwszą notatkę."}
          </p>
        )}
      </div>

      {dlg.dialog}
    </Card>
  );
}

/** Wpis dłuższy niż tyle znaków (albo złożony z kilku zmian) dostaje „pokaż więcej”. */
const CHANGE_CLAMP = 200;

/**
 * Szary jednowierszowy wpis zmiany (dawna „Oś czasu”). Bugfixy po 1.26.2 (pkt 4, uwaga
 * czytelności 4): wpis złożony z kilku zmian (np. „Z oferty V-Tools…: wdrożenie… · abonament…
 * · Wybrano…”) albo bardzo długi — jedna linia z wielokropkiem + „pokaż więcej (N)”,
 * po rozwinięciu każda zmiana w osobnej linii.
 */
function ChangeRow({ group }: { group: ChangeGroup }) {
  const [open, setOpen] = useState(false);
  const [first, ...rest] = group.lines;
  const long = rest.length > 0 || first.length > CHANGE_CLAMP;
  return (
    <li className="flex items-start gap-3 py-2 text-xs text-muted-foreground" data-testid={`lead-change-${group.key}`}>
      <span className="flex h-7 w-7 shrink-0 items-center justify-center" aria-hidden>
        <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
      </span>
      <span className="min-w-0 flex-1 pt-1.5" title={open ? undefined : group.lines.join("\n")}>
        {open ? (
          <ul className="space-y-0.5 break-words" data-testid={`lead-change-lines-${group.key}`}>
            {group.lines.map((l, i) => (
              <li key={i}>{i === 0 ? l : l.replace(/^.*? — /, "")}</li>
            ))}
          </ul>
        ) : (
          <span className={cn("block break-words", long ? "truncate" : "line-clamp-2")}>
            {first}
            {rest.length > 0 && <span className="opacity-80"> · {rest.map((l) => l.replace(/^.*? — /, "")).join(" · ")}</span>}
          </span>
        )}
        {long && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="mt-0.5 inline-flex min-h-[32px] items-center text-[11px] font-medium text-primary hover:underline md:min-h-0"
            data-testid={`lead-change-more-${group.key}`}
          >
            {open ? "pokaż mniej" : rest.length > 0 ? `pokaż więcej (${pluralPl(group.lines.length, "zmiana", "zmiany", "zmian")})` : "pokaż więcej"}
          </button>
        )}
      </span>
      <time
        dateTime={group.createdAt}
        {...tip(`${fmtTimestamp(group.createdAt)}${group.user ? ` · ${group.user}` : ""}`)}
        className="shrink-0 whitespace-nowrap pt-1.5 tabular-nums"
      >
        {fmtRelative(group.createdAt)}
      </time>
    </li>
  );
}

export default LeadHistory;
