/**
 * Paczka D karty szansy — oferty z V-Tools (system legacy) przy szansie.
 *
 * Handlowiec robi ofertę w V-Tools, a tu wpisuje jej numer i przepisuje kluczowe dane. W lejku taka oferta
 * działa jak oferta z CRM (bramka „Oferta”, kwoty szansy, arkusz wygranej). Komponent pokazuje listę w tym
 * samym kształcie co karty ofert z CRM (`OfferRow` w LeadSideSections.tsx, makieta: sekcja „Oferty”),
 * z wyraźnym znacznikiem „V-Tools”. Wyłącznik (`lead.externalOffersEnabled === false`) chowa tylko
 * „+ Oferta z V-Tools” — istniejące oferty zostają do podglądu, poprawy i wyboru.
 *
 * Osadzenie na karcie: `OffersBlock` (LeadSideSections.tsx) rysuje JEDNĄ listę ofert CRM + V-Tools na wspólnej
 * karcie `LeadOfferCard`; akcje ofert V-Tools daje `useLeadExternalOfferRows`, a okno nowej oferty
 * (`LeadExternalOfferDialog`) trzyma strona karty — otwierają je blok Ofert, panel „Teraz” i menu „⋯”.
 * Id do arkusza wygranej w jego konwencji: UJEMNE = oferta V-Tools (`LeadWinSheet.initialOfferId`).
 * Backend: `/leads/:id/external-offers` (src/routes/lead-external-offers.ts).
 */
import { useState, type FormEvent, type ReactNode } from "react";
import { Check, Loader2, MoreHorizontal, Pencil, Plus, Trash2, Trophy, XCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { tip } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
  apiErrorText,
  leadExternalOffersApi,
  type LeadDetail,
  type LeadExternalOffer,
  type LeadExternalOfferInput,
  type LeadExternalOfferStatus,
} from "@/lib/api";
import { pillClass, type PillTone } from "@/lib/calendar-labels";
import { cn, formatDate } from "@/lib/utils";
import { fmtZl as fmtZlShared } from "@/components/sales/LeadHeader";

const STATUS_META: Record<LeadExternalOfferStatus, { label: string; tone: PillTone }> = {
  sent: { label: "Wysłana", tone: "sky" },
  accepted: { label: "Wybrana", tone: "emerald" },
  rejected: { label: "Odrzucona", tone: "rose" },
};

// K10: jeden format kwot na całej karcie szansy (tysiące zawsze rozdzielone, grosze dwiema cyframi).
const fmtZl = fmtZlShared;

/** Dzisiejsza data lokalna RRRR-MM-DD (domyślna data oferty). */
function todayIso(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** „1 234,50” → 1234.5; puste → null; śmieci → NaN (walidacja w formularzu). */
function parseNum(raw: string): number | null {
  const t = raw.trim().replace(/\s/g, "").replace(",", ".");
  if (!t) return null;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

const numText = (v: number | null | undefined) => (v == null ? "" : String(v).replace(".", ","));

/** Liczba kamer / „4 kamery”. */
function camerasPl(n: number): string {
  const last = n % 10;
  const teen = n % 100 >= 12 && n % 100 <= 14;
  return `${n} ${n === 1 ? "kamera" : !teen && last >= 2 && last <= 4 ? "kamery" : "kamer"}`;
}

/**
 * Karta oferty na karcie szansy — wspólna dla ofert z CRM i z V-Tools (makieta: `.offer`):
 * góra „numer · status”, cichy wiersz „co” (wariant, kamery, umowa), kwoty. Wybrana oferta
 * (z niej kwoty szansy) na zielono, odrzucona / po terminie przygaszona.
 */
export function LeadOfferCard({
  featured,
  dim,
  number,
  tag,
  status,
  what,
  monthly,
  oneTime,
  date,
  onOpen,
  aside,
  footer,
  testId,
  dataStatus,
}: {
  featured: boolean;
  dim?: boolean;
  number: ReactNode;
  /** Cichy znacznik pochodzenia (np. „V-Tools”). */
  tag?: ReactNode;
  status?: ReactNode;
  what?: string | null;
  /** `null` = oferta bez abonamentu. */
  monthly: number | null;
  oneTime?: number | null;
  date?: string | null;
  onOpen?: () => void;
  aside?: ReactNode;
  footer?: ReactNode;
  testId: string;
  dataStatus?: string;
}) {
  const body = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className={cn("truncate", featured ? "font-semibold" : "font-medium", onOpen && "group-hover:underline")}>{number}</span>
          {tag}
        </span>
        {status}
      </span>
      {what && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{what}</span>}
      <span className="mt-1 flex flex-wrap items-baseline gap-x-3 tabular-nums">
        <span className={cn(featured ? "text-[17px] font-semibold tracking-tight" : "font-semibold")}>
          {monthly != null && monthly > 0 ? `${fmtZl(monthly)}/mies.` : "bez abonamentu"}
        </span>
        {oneTime != null && oneTime > 0 && <span className="text-xs text-muted-foreground">jednorazowo {fmtZl(oneTime)}</span>}
        {date && <span className="text-xs text-muted-foreground">{formatDate(date)}</span>}
      </span>
    </>
  );
  return (
    <li
      className={cn(
        "rounded-md border px-3 py-2 text-sm",
        featured && "border-emerald-300 bg-emerald-50/70 dark:border-emerald-700/60 dark:bg-emerald-950/30",
        dim && "opacity-70"
      )}
      data-testid={testId}
      data-status={dataStatus}
      data-featured={featured || undefined}
    >
      <div className="flex items-start gap-2">
        {onOpen ? (
          <button type="button" onClick={onOpen} className="group min-h-[40px] min-w-0 flex-1 text-left">
            {body}
          </button>
        ) : (
          <div className="min-w-0 flex-1">{body}</div>
        )}
        {aside}
      </div>
      {footer}
    </li>
  );
}

/** Cichy znacznik „V-Tools” przy numerze oferty. */
export function VToolsTag() {
  return (
    <span
      className="shrink-0 rounded border border-border px-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
      {...tip("Oferta zrobiona w V-Tools i przepisana ręcznie")}
    >
      V-Tools
    </span>
  );
}

/**
 * Akcje na ofertach V-Tools (poprawa, odrzucenie, wybór, usunięcie) dla listy ofert karty.
 * Zwraca rysowanie pojedynczej karty i nakładki (okno poprawy, potwierdzenie usunięcia, błąd) —
 * lista ofert CRM + V-Tools jest jedna (`OffersBlock` w LeadSideSections.tsx).
 */
export function useLeadExternalOfferRows({
  lead,
  canEdit,
  onChanged,
  onWin,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onChanged: () => void;
  /** „Wygrana z tą ofertą” — id w konwencji arkusza wygranej (ujemne = V-Tools). Brak = bez linku. */
  onWin?: (winOfferId: number) => void;
}) {
  const offers = lead.externalOffers ?? [];
  const closed = lead.stage === "wygrany" || lead.stage === "przegrany" || lead.orderId != null;
  const editable = canEdit && !closed;
  const [editing, setEditing] = useState<LeadExternalOffer | null>(null);
  const [toDelete, setToDelete] = useState<LeadExternalOffer | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosenId = lead.chosenOffer?.source === "vtools" ? lead.chosenOffer.id : null;

  async function run(id: number, fn: () => Promise<unknown>, fallback: string) {
    setBusyId(id);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(apiErrorText(e, fallback));
    } finally {
      setBusyId(null);
    }
  }

  const renderRow = (o: LeadExternalOffer) => (
    <ExternalOfferRow
      key={`vt-${o.id}`}
      offer={o}
      featured={o.id === chosenId}
      editable={editable}
      busy={busyId === o.id}
      onEdit={() => setEditing(o)}
      onDelete={() => setToDelete(o)}
      onChoose={() => void run(o.id, () => leadExternalOffersApi.choose(lead.id, o.id), "Nie udało się wybrać oferty.")}
      onReject={() =>
        void run(
          o.id,
          () => leadExternalOffersApi.update(lead.id, o.id, { status: o.status === "rejected" ? "sent" : "rejected" }),
          "Nie udało się zmienić statusu."
        )
      }
      // Na wyróżnionej (wybranej) wygraną robi akcja główna karty — bez dubla na karcie oferty.
      onWin={onWin && editable && o.status !== "rejected" && o.id !== chosenId ? () => onWin(-o.id) : undefined}
    />
  );

  const overlays = (
    <>
      {error && (
        <p className="mt-2 text-xs text-destructive" role="alert" data-testid="lead-external-offer-error">
          {error}
        </p>
      )}
      {editing && (
        <LeadExternalOfferDialog
          leadId={lead.id}
          leadKind={lead.kind}
          offer={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
      <AlertDialog open={toDelete != null} onOpenChange={(open) => !open && setToDelete(null)}>
        <AlertDialogContent data-testid="lead-external-offer-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Usunąć ofertę {toDelete?.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              Oferta zniknie z szansy (w V-Tools zostaje). Jeśli to z niej pochodziły kwoty szansy, wrócą kwoty z innej oferty albo sprzed oferty.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Anuluj</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="lead-external-offer-delete-confirm"
              onClick={() => {
                const o = toDelete;
                setToDelete(null);
                if (o) void run(o.id, () => leadExternalOffersApi.remove(lead.id, o.id), "Nie udało się usunąć oferty.");
              }}
            >
              Usuń
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  return { offers, editable, chosenId, renderRow, overlays };
}

/**
 * Samodzielna lista ofert V-Tools z przyciskiem dodawania (pierwotne osadzenie Paczki D).
 * Karta szansy używa `useLeadExternalOfferRows` + wspólnej listy w `OffersBlock`; ten komponent
 * zostaje dla innych miejsc.
 */
export function LeadExternalOffers({
  lead,
  canEdit,
  onChanged,
  onWin,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onChanged: () => void;
  onWin?: (winOfferId: number) => void;
}) {
  const rows = useLeadExternalOfferRows({ lead, canEdit, onChanged, onWin });
  const [adding, setAdding] = useState(false);
  const enabled = lead.externalOffersEnabled !== false;
  const { offers, editable, chosenId } = rows;
  const ordered = chosenId != null ? [...offers.filter((o) => o.id === chosenId), ...offers.filter((o) => o.id !== chosenId)] : offers;
  if (offers.length === 0 && !(editable && enabled)) return null;
  return (
    <div className="mt-2 space-y-2" data-testid="lead-external-offers">
      {ordered.length > 0 && (
        <ul className="space-y-2" data-testid="lead-external-offer-list">
          {ordered.map(rows.renderRow)}
        </ul>
      )}
      {editable && enabled && (
        <button
          type="button"
          className="inline-flex min-h-[40px] items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground md:min-h-0 md:py-1"
          onClick={() => setAdding(true)}
          data-testid="lead-external-offer-add"
        >
          <Plus className="h-3.5 w-3.5" /> Oferta z V-Tools
        </button>
      )}
      {editable && !enabled && offers.length > 0 && (
        <p className="text-[11px] text-muted-foreground" data-testid="lead-external-offer-disabled">
          Dodawanie ofert z V-Tools jest wyłączone — nowe oferty rób w CRM.
        </p>
      )}
      {rows.overlays}
      {adding && (
        <LeadExternalOfferDialog
          leadId={lead.id}
          leadKind={lead.kind}
          offer={null}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function ExternalOfferRow({
  offer,
  featured,
  editable,
  busy,
  onEdit,
  onDelete,
  onChoose,
  onReject,
  onWin,
}: {
  offer: LeadExternalOffer;
  featured: boolean;
  editable: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onChoose: () => void;
  onReject: () => void;
  onWin?: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const meta = STATUS_META[offer.status];
  const what = [
    offer.description,
    offer.cameraCount ? camerasPl(offer.cameraCount) : null,
    offer.contractMonths ? `umowa ${offer.contractMonths} mies.` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // „Wybierz” na już wyróżnionej (wysłanej) ofercie myli — wyróżnienie mówi, że z niej są kwoty.
  const canChoose = offer.status !== "accepted" && !(featured && offer.status === "sent");
  const showFooter = editable && (canChoose || onWin);
  return (
    <LeadOfferCard
      featured={featured}
      dim={offer.status === "rejected"}
      number={`nr ${offer.number}`}
      tag={<VToolsTag />}
      status={
        <span className={pillClass(meta.tone, { compact: true })} data-testid={`lead-external-offer-status-${offer.id}`}>
          {meta.label}
        </span>
      }
      what={what || null}
      monthly={offer.monthlyNet}
      oneTime={offer.setupNet}
      date={offer.offerDate}
      testId={`lead-external-offer-${offer.id}`}
      dataStatus={offer.status}
      aside={
        busy ? (
          <Loader2 className="mt-1 h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
        ) : editable ? (
          <div className="relative -mr-1.5 shrink-0">
            <Button
              size="sm"
              variant="ghost"
              className="h-10 w-10 p-0 md:h-7 md:w-7"
              onClick={() => setMenu((m) => !m)}
              aria-label="Akcje oferty V-Tools"
              aria-expanded={menu}
              data-testid={`lead-external-offer-menu-${offer.id}`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
            {menu && (
              <>
                <button type="button" className="fixed inset-0 z-40 cursor-default" aria-hidden tabIndex={-1} onClick={() => setMenu(false)} />
                <div role="menu" className="absolute right-0 top-full z-50 mt-1 w-52 overflow-hidden rounded-md border bg-popover py-1 text-sm shadow-md">
                  <MenuItem icon={Pencil} label="Popraw dane" onClick={() => (setMenu(false), onEdit())} testId={`lead-external-offer-edit-${offer.id}`} />
                  {offer.status === "sent" && (
                    <MenuItem icon={XCircle} label="Klient odrzucił" onClick={() => (setMenu(false), onReject())} testId={`lead-external-offer-reject-${offer.id}`} />
                  )}
                  {offer.status === "rejected" && (
                    <MenuItem icon={RotateCcw} label="Przywróć jako wysłaną" onClick={() => (setMenu(false), onReject())} testId={`lead-external-offer-unreject-${offer.id}`} />
                  )}
                  <MenuItem icon={Trash2} label="Usuń" danger onClick={() => (setMenu(false), onDelete())} testId={`lead-external-offer-delete-${offer.id}`} />
                </div>
              </>
            )}
          </div>
        ) : null
      }
      footer={
        showFooter ? (
          <div className="mt-1 flex flex-wrap gap-x-4">
            {canChoose && (
              <button
                type="button"
                className="inline-flex min-h-[36px] items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground md:min-h-0 md:py-0.5"
                onClick={onChoose}
                disabled={busy}
                data-testid={`lead-external-offer-choose-${offer.id}`}
              >
                <Check className="h-3.5 w-3.5" /> Wybierz tę ofertę
              </button>
            )}
            {onWin && (
              <button
                type="button"
                className="inline-flex min-h-[36px] items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground md:min-h-0 md:py-0.5"
                onClick={onWin}
                disabled={busy}
                data-testid={`lead-external-offer-win-${offer.id}`}
              >
                <Trophy className="h-3.5 w-3.5 text-emerald-600" /> Wygrana z tą ofertą
              </button>
            )}
          </div>
        ) : null
      }
    />
  );
}

function MenuItem({
  icon: Icon,
  label,
  onClick,
  danger,
  testId,
}: {
  icon: typeof Pencil;
  label: string;
  onClick: () => void;
  danger?: boolean;
  testId: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={cn("flex min-h-[40px] w-full items-center gap-2 px-3 text-left hover:bg-muted md:min-h-[32px]", danger && "text-destructive")}
      onClick={onClick}
      data-testid={testId}
    >
      <Icon className="h-4 w-4" /> {label}
    </button>
  );
}

// --- Okno: nowa / poprawa oferty z V-Tools -------------------------------------------------

type FormState = {
  number: string;
  offerDate: string;
  monthlyNet: string;
  setupNet: string;
  contractMonths: string;
  cameraCount: string;
  description: string;
};

/** Okno nowej / poprawianej oferty z V-Tools (strona karty trzyma jedno do „+ z V-Tools”). */
export function LeadExternalOfferDialog({
  leadId,
  leadKind,
  offer,
  onClose,
  onSaved,
}: {
  leadId: number;
  /** Rodzaj szansy — podpowiedź „ile kamer dochodzi” ma sens tylko przy rozbudowie (K9). */
  leadKind?: string | null;
  offer: LeadExternalOffer | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState<FormState>(() => ({
    number: offer?.number ?? "",
    offerDate: offer?.offerDate ?? todayIso(),
    monthlyNet: numText(offer?.monthlyNet),
    setupNet: numText(offer?.setupNet),
    contractMonths: offer?.contractMonths != null ? String(offer.contractMonths) : "",
    cameraCount: offer?.cameraCount != null ? String(offer.cameraCount) : "",
    description: offer?.description ?? "",
  }));
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const set = (k: keyof FormState) => (v: string) => setF((s) => ({ ...s, [k]: v }));

  function validate(): LeadExternalOfferInput | null {
    const e: Partial<Record<keyof FormState, string>> = {};
    const number = f.number.trim();
    if (!number) e.number = "Wpisz numer oferty z V-Tools";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.offerDate)) e.offerDate = "Podaj datę oferty";
    else if (f.offerDate > todayIso()) e.offerDate = "Data nie może być z przyszłości";
    const monthly = parseNum(f.monthlyNet);
    if (monthly === null) e.monthlyNet = "Wpisz abonament (0, gdy bez abonamentu)";
    else if (Number.isNaN(monthly)) e.monthlyNet = "Nieprawidłowa kwota";
    const setup = parseNum(f.setupNet);
    if (setup !== null && Number.isNaN(setup)) e.setupNet = "Nieprawidłowa kwota";
    if (!e.monthlyNet && !e.setupNet && !((monthly ?? 0) > 0) && !((setup ?? 0) > 0)) {
      e.monthlyNet = "Podaj abonament albo kwotę wdrożenia";
    }
    const months = parseNum(f.contractMonths);
    if (months !== null && (Number.isNaN(months) || !Number.isInteger(months) || months < 1 || months > 120)) {
      e.contractMonths = "1–120 miesięcy";
    }
    const cams = parseNum(f.cameraCount);
    if (cams !== null && (Number.isNaN(cams) || !Number.isInteger(cams) || cams > 10000)) e.cameraCount = "Liczba całkowita";
    setErrors(e);
    if (Object.keys(e).length) return null;
    return {
      number,
      offerDate: f.offerDate,
      monthlyNet: monthly as number,
      setupNet: setup,
      contractMonths: months,
      cameraCount: cams,
      description: f.description.trim() || null,
    };
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    const input = validate();
    if (!input) return;
    setBusy(true);
    setServerError(null);
    try {
      if (offer) await leadExternalOffersApi.update(leadId, offer.id, input);
      else await leadExternalOffersApi.create(leadId, input);
      onSaved();
    } catch (e) {
      setServerError(apiErrorText(e, "Nie udało się zapisać oferty."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg" data-testid="lead-external-offer-dialog">
        <DialogHeader>
          <DialogTitle>{offer ? `Oferta V-Tools nr ${offer.number}` : "Oferta z V-Tools"}</DialogTitle>
          <DialogDescription>
            Przepisz numer i kwoty z oferty zrobionej w V-Tools. Na szansie liczy się jak oferta z CRM — także do kwot w lejku i arkusza wygranej.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)} noValidate>
          <FormField id="vt-number" label="Numer oferty w V-Tools" error={errors.number} className="sm:col-span-1">
            <Input
              id="vt-number"
              value={f.number}
              onChange={(e) => set("number")(e.target.value)}
              autoFocus={!offer}
              maxLength={60}
              autoComplete="off"
              data-testid="lead-external-offer-number"
            />
          </FormField>
          <FormField id="vt-date" label="Data oferty" error={errors.offerDate}>
            <Input
              id="vt-date"
              type="date"
              value={f.offerDate}
              max={todayIso()}
              onChange={(e) => set("offerDate")(e.target.value)}
              data-testid="lead-external-offer-date"
            />
          </FormField>
          <FormField id="vt-monthly" label="Abonament miesięczny netto (zł)" error={errors.monthlyNet} hint="0 — oferta bez abonamentu">
            <Input
              id="vt-monthly"
              inputMode="decimal"
              className="tabular-nums"
              value={f.monthlyNet}
              onChange={(e) => set("monthlyNet")(e.target.value)}
              data-testid="lead-external-offer-monthly"
            />
          </FormField>
          <FormField id="vt-setup" label="Wdrożenie / jednorazowo netto (zł)" error={errors.setupNet}>
            <Input
              id="vt-setup"
              inputMode="decimal"
              className="tabular-nums"
              value={f.setupNet}
              onChange={(e) => set("setupNet")(e.target.value)}
              data-testid="lead-external-offer-setup"
            />
          </FormField>
          <FormField id="vt-months" label="Długość umowy (mies.)" error={errors.contractMonths} hint="Wymagana przy wygranej z abonamentem">
            <Input
              id="vt-months"
              inputMode="numeric"
              className="tabular-nums"
              value={f.contractMonths}
              onChange={(e) => set("contractMonths")(e.target.value)}
              data-testid="lead-external-offer-months"
            />
          </FormField>
          <FormField id="vt-cams" label="Liczba kamer w ofercie" error={errors.cameraCount} hint={leadKind === "rozbudowa" ? "Rozbudowa: ile kamer dochodzi" : undefined}>
            <Input
              id="vt-cams"
              inputMode="numeric"
              className="tabular-nums"
              value={f.cameraCount}
              onChange={(e) => set("cameraCount")(e.target.value)}
              data-testid="lead-external-offer-cameras"
            />
          </FormField>
          <FormField id="vt-desc" label="Opis / wariant" className="sm:col-span-2">
            <Textarea
              id="vt-desc"
              rows={2}
              maxLength={500}
              placeholder="np. Wariant B · 12 kamer + wideoweryfikacja"
              value={f.description}
              onChange={(e) => set("description")(e.target.value)}
              data-testid="lead-external-offer-description"
            />
          </FormField>
          {serverError && (
            <p className="text-sm text-destructive sm:col-span-2" role="alert" data-testid="lead-external-offer-save-error">
              {serverError}
            </p>
          )}
          {/* K9: na telefonie stopka przyklejona do dołu okna — „Dodaj ofertę” bez przewijania. */}
          <DialogFooter className="sticky bottom-0 -mx-6 -mb-6 gap-2 border-t bg-background px-6 py-3 sm:static sm:col-span-2 sm:m-0 sm:border-0 sm:p-0">
            <Button type="button" variant="outline" className="h-11 md:h-9" onClick={onClose} disabled={busy}>
              Anuluj
            </Button>
            <Button type="submit" className="h-11 md:h-9" disabled={busy} data-testid="lead-external-offer-save">
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {offer ? "Zapisz zmiany" : "Dodaj ofertę"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FormField({
  id,
  label,
  error,
  hint,
  className,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("space-y-1", className)}>
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      {children}
      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
