/**
 * „PRZENIEŚ DO…” — zmiana etapu szansy bez przeciągania (Faza 1, telefon).
 *
 * HTML5 drag&drop nie działa na dotyku, a kolumny Wygrane/Przegrane są na
 * telefonie poza ekranem — to menu jest dotykową drogą do każdego etapu
 * (ADWERSARZ-3-UX K2). Na telefonie arkusz od dołu z wierszami 48 px, na
 * desktopie mały dialog. Samą zmianę robi rodzic (`onPick`): „wygrany” otwiera
 * arkusz wygranej, „przegrany” — pytanie o powód, reszta to PATCH etapu.
 *
 * Faza 3 (zaległość F2b): menu zna RODZAJ szansy — odnowienie wygrywa „zmianą
 * warunków” (bez zlecenia), a etap „Wizja” jest dla niego pomijany (wyszarzony
 * z podpisem, bez kliknięcia — backend i tak liczy lejek odnowienia bez wizji).
 */
import { ArrowRightLeft, Check, Lock } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { LeadReadiness, LeadStage } from "@/lib/api";
import type { LeadKind } from "@/lib/serviceRegistry";
import { LEAD_STAGES, LEAD_STAGE_META } from "@/lib/sales-labels";
import { isForwardMove } from "@/lib/leadReadiness";
import { cn } from "@/lib/utils";

const PICK_LABEL: Partial<Record<LeadStage, string>> = {
  wygrany: "Wygrana — utwórz zlecenie",
  przegrany: "Przegrana…",
};

/** Podpis etapu w menu zależny od rodzaju szansy. */
function pickLabel(s: LeadStage, kind: LeadKind | null | undefined): string | undefined {
  if (s === "wygrany" && kind === "odnowienie") return "Wygrana — zmień warunki";
  return PICK_LABEL[s];
}

export function LeadMoveSheet({
  open,
  title,
  stage,
  hasOrder,
  readiness,
  kind,
  onClose,
  onPick,
}: {
  open: boolean;
  title: string;
  stage: LeadStage;
  /** Rodzaj szansy — odnowienie: bez „Wizji”, wygrana = zmiana warunków. */
  kind?: LeadKind | null;
  /** Szansa ze zleceniem nie wraca już do lejka ani nie wygrywa drugi raz. */
  hasOrder?: boolean;
  /**
   * Faza 2: gotowość z backendu — kłódka i liczba braków przy etapach, na które
   * nie da się jeszcze przejść (klik i tak działa: otwiera arkusz braków).
   */
  readiness?: LeadReadiness | null;
  onClose: () => void;
  onPick: (stage: LeadStage) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className={cn(
          // Telefon: arkusz przyklejony do dołu (kciuk), desktop: zwykły dialog.
          "bottom-0 top-auto max-h-[85dvh] translate-y-0 gap-3 overflow-y-auto rounded-t-xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))]",
          "data-[state=open]:slide-in-from-bottom-4 sm:bottom-auto sm:top-[50%] sm:max-w-sm sm:translate-y-[-50%] sm:rounded-lg"
        )}
        data-testid="lead-move-sheet"
      >
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4" aria-hidden /> Przenieś do…
          </DialogTitle>
          <DialogDescription className="truncate">{title}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          {LEAD_STAGES.map((s) => {
            const meta = LEAD_STAGE_META[s];
            const Icon = meta.icon;
            const current = s === stage;
            const blocked = !!hasOrder && s !== "wygrany";
            const skipped = kind === "odnowienie" && s === "wizja" && !current;
            const missing = isForwardMove(stage, s) ? readiness?.blocked?.[s] ?? 0 : 0;
            return (
              <button
                key={s}
                type="button"
                disabled={current || blocked || skipped}
                onClick={() => {
                  onClose();
                  onPick(s);
                }}
                data-testid={`lead-move-${s}`}
                className={cn(
                  "flex h-12 w-full items-center gap-3 rounded-md border px-3 text-left text-sm transition-colors",
                  current ? "border-primary bg-primary/5 font-medium" : "hover:bg-muted",
                  blocked && !current && "opacity-50",
                  skipped && "cursor-not-allowed border-dashed opacity-60 hover:bg-transparent"
                )}
              >
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className={cn("flex-1", skipped && "line-through decoration-muted-foreground/60")}>{pickLabel(s, kind) ?? meta.label}</span>
                {skipped && (
                  <span className="text-[11px] text-muted-foreground" data-testid="lead-move-skip-wizja">
                    pomijana przy odnowieniu
                  </span>
                )}
                {!current && !blocked && !skipped && missing > 0 && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
                    data-testid={`lead-move-lock-${s}`}
                  >
                    <Lock className="h-3 w-3" aria-hidden />
                    brakuje {missing}
                  </span>
                )}
                {current && <Check className="h-4 w-4 text-primary" aria-label="bieżący etap" />}
              </button>
            );
          })}
        </div>
        {!hasOrder && readiness?.maxStage && isForwardMove(stage, readiness.maxStage) && (
          <p className="text-xs text-muted-foreground" data-testid="lead-move-max">
            Bez uzupełniania możesz przejść najdalej do „{LEAD_STAGE_META[readiness.maxStage].label}”. Etap z kłódką otworzy listę braków.
          </p>
        )}
        {hasOrder && (
          <p className="text-xs text-muted-foreground">Szansa ma już zlecenie — etapu nie da się cofnąć.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default LeadMoveSheet;
