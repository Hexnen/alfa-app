/**
 * Samodzielna lista ofert V-Tools (pierwotne osadzenie Paczki D) — wydzielona z `LeadExternalOffer.tsx`
 * razem z hookiem `useLeadExternalOfferRows` (bugfixy po 1.26.2, pkt 7). Zachowanie bez zmian.
 */
import { useState } from "react";
import { Plus } from "lucide-react";
import type { LeadDetail } from "@/lib/api";
import { LeadExternalOfferDialog } from "./LeadExternalOffer";
import { useLeadExternalOfferRows } from "./useLeadExternalOfferRows";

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

