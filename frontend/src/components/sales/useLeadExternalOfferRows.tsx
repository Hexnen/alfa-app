/**
 * Akcje ofert V-Tools na karcie szansy — hook wydzielony z `LeadExternalOffer.tsx` (bugfixy po 1.26.2,
 * pkt 7: plik z komponentami eksportuje tylko komponenty, żeby działał Fast Refresh). Zachowanie bez zmian.
 */
import { useState } from "react";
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
import { apiErrorText, leadExternalOffersApi, type LeadDetail, type LeadExternalOffer } from "@/lib/api";
import { ExternalOfferRow, LeadExternalOfferDialog } from "./LeadExternalOffer";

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
      onFilesChanged={onChanged}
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

