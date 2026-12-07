/**
 * Pliki przypięte do szansy — sekcja „Ustalenia” i karta oferty z V-Tools (migracja 0130).
 *
 * Pliki wgrywają się OD RAZU po wybraniu / upuszczeniu / wklejeniu (Ctrl+V) — to nie formularz, tylko
 * dołączanie do istniejącej encji. Kolejkę „w locie” pokazuje `AttachmentUploader` (miniatury), limity
 * i typy jak wszędzie (`partitionAttachmentFiles`: 15 × 5 MB na miejsce). Paste i drop wiszą na całym
 * kontenerze, więc działają też z fokusem w polu tekstu „Ustaleń” (sam tekst wkleja się normalnie).
 * Backend: src/routes/lead-attachments.ts; opis: docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md.
 */
import { useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { AttachmentList } from "@/components/AttachmentList";
import { AttachmentUploader, type PendingAttachments } from "@/components/AttachmentUploader";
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
import { apiErrorText, leadAttachmentsApi, type LeadAttachment } from "@/lib/api";
import { makePendingFiles, partitionAttachmentFiles, revokePendingPreviews, type PendingFile } from "@/lib/attachments";
import { cn } from "@/lib/utils";
import { dropFilesTo, isFileDrag, pasteFilesTo, photoMetaOf } from "./leadFiles";

export function LeadAttachmentsSection({
  leadId,
  offerId = null,
  attachments,
  editable,
  onChanged,
  testid,
  label = "Załączniki",
  showUploader = true,
  scopeSuffix,
  children,
  className,
}: {
  leadId: number;
  /** Oferta z V-Tools; brak = „Ustalenia”. */
  offerId?: number | null;
  attachments: LeadAttachment[];
  editable: boolean;
  /** Po wgraniu / usunięciu — strona przeładowuje szansę. */
  onChanged: () => void | Promise<void>;
  testid: string;
  label?: string;
  /** `false` = bez przycisku „Dodaj pliki” (karta oferty: tylko upuszczenie, dodawanie w oknie oferty). */
  showUploader?: boolean;
  /** Dopełnienie komunikatu o przepełnieniu, np. „na ofertę”. */
  scopeSuffix?: string;
  /** Treść nad listą plików (np. tekst „Ustaleń” albo jego edytor) — paste/drop działa też w niej. */
  children?: ReactNode;
  className?: string;
}) {
  const [inflight, setInflight] = useState<PendingFile[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [toDelete, setToDelete] = useState<LeadAttachment | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Liczba plików w locie dla synchronicznych sprawdzeń limitu (dwa szybkie Ctrl+V pod rząd).
  const inflightCount = useRef(0);

  const upload = async (incoming: File[]) => {
    if (!editable || incoming.length === 0) return;
    const already = attachments.length + inflightCount.current;
    const { accepted, messages } = partitionAttachmentFiles(incoming, already, { scopeSuffix });
    setFileError(messages.length ? messages.join(" ") : null);
    if (!accepted.length) return;
    const batch = makePendingFiles(accepted);
    inflightCount.current += batch.length;
    setInflight((p) => [...p, ...batch]);
    try {
      await leadAttachmentsApi.upload(leadId, accepted, { offerId, photoMeta: await photoMetaOf(accepted) });
      await onChanged();
    } catch (e) {
      setFileError(apiErrorText(e, "Nie udało się dodać plików."));
    } finally {
      inflightCount.current -= batch.length;
      revokePendingPreviews(batch);
      setInflight((p) => p.filter((x) => !batch.includes(x)));
    }
  };

  // Kolejka dla `AttachmentUploader`: wybór / upuszczenie na jego strefę = natychmiastowa wysyłka.
  const queue: PendingAttachments = {
    pending: inflight,
    fileError,
    addFiles: (files) => void upload(files),
    removePending: () => {},
    clearPending: () => {},
  };

  const remove = async () => {
    const a = toDelete;
    if (!a) return;
    setDeleting(true);
    try {
      await leadAttachmentsApi.remove(leadId, a.id);
      setToDelete(null);
      await onChanged();
    } catch (e) {
      setFileError(apiErrorText(e, "Nie udało się usunąć pliku."));
      setToDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const busy = inflight.length > 0;
  return (
    <div
      className={cn("space-y-2", dragOver && "rounded-md outline-dashed outline-2 outline-offset-2 outline-primary", className)}
      data-testid={testid}
      onPaste={editable ? pasteFilesTo((f) => void upload(f)) : undefined}
      onDragOver={
        editable
          ? (e) => {
              if (!isFileDrag(e)) return;
              e.preventDefault();
              setDragOver(true);
            }
          : undefined
      }
      onDragLeave={editable ? (e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragOver(false) : undefined}
      onDrop={
        editable
          ? (e) => {
              setDragOver(false);
              dropFilesTo((f) => void upload(f))(e);
            }
          : undefined
      }
    >
      {children}
      <AttachmentList
        attachments={attachments}
        onDelete={editable ? (a) => setToDelete(attachments.find((x) => x.id === a.id) ?? null) : undefined}
        deleteDisabled={deleting}
        testid={`${testid}-list`}
      />
      {editable && showUploader ? (
        <AttachmentUploader queue={queue} existingCount={attachments.length} label={label} testid={`${testid}-att`} />
      ) : (
        <>
          {busy && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid={`${testid}-uploading`}>
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Wgrywanie {inflight.length === 1 ? "pliku" : `plików (${inflight.length})`}…
            </p>
          )}
          {fileError && (
            <p className="text-xs text-destructive" role="alert" data-testid={`${testid}-file-error`}>
              {fileError}
            </p>
          )}
        </>
      )}
      <AlertDialog open={toDelete != null} onOpenChange={(open) => !open && !deleting && setToDelete(null)}>
        <AlertDialogContent data-testid={`${testid}-delete-dialog`}>
          <AlertDialogHeader>
            <AlertDialogTitle>Usunąć plik {toDelete?.fileName}?</AlertDialogTitle>
            <AlertDialogDescription>Plik zniknie z szansy. Tego nie da się cofnąć.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Anuluj</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
              disabled={deleting}
              data-testid={`${testid}-delete-confirm`}
            >
              Usuń
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
