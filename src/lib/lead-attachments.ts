/**
 * Pliki na karcie szansy (docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md, „Pliki na karcie szansy”).
 *
 * Jedna tabela `lead_attachments` (migracja 0130), dwa miejsca na karcie:
 *   - `externalOfferId` = id oferty z V-Tools → PDF oferty / zrzut przy tej ofercie,
 *   - `externalOfferId` = null → pliki sekcji „Ustalenia” (pole `leads.notes` zostaje tekstem).
 * Pliki na dysku przez wspólny moduł `calendar-attachments.ts` (limit 15 × 5 MB NA MIEJSCE,
 * obrazki → WebP bez EXIF), katalog `leads/<leadId>` — jeden na szansę.
 * Trasy: src/routes/lead-attachments.ts.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema } from "../db/index.js";
import type { CalendarAttachmentKind, LeadAttachment as LeadAttachmentRow } from "../db/schema.js";
import type { DbOrTx } from "./activity-log.js";
import { attachmentMetaJson, type AttachmentMetaJson } from "./photo-meta.js";

/** Katalog plików szansy (wszystkie miejsca karty w jednym). */
export const leadAttachmentsScope = (leadId: number) => `leads/${leadId}`;

/** Kształt w API — jak załącznik notatki obiektu + miejsce i autor. */
export interface LeadAttachmentJson {
  id: number;
  leadId: number;
  externalOfferId: number | null;
  fileName: string;
  mime: string;
  size: number;
  kind: CalendarAttachmentKind;
  width: number | null;
  height: number | null;
  url: string;
  downloadUrl: string;
  meta: AttachmentMetaJson | null;
  createdBy: number | null;
  createdAt: string;
}

export function leadAttachmentJson(r: LeadAttachmentRow): LeadAttachmentJson {
  const url = `/api/leads/${r.leadId}/attachments/${r.id}`;
  return {
    id: r.id,
    leadId: r.leadId,
    externalOfferId: r.externalOfferId,
    fileName: r.fileName,
    mime: r.mime,
    size: r.size,
    kind: r.kind,
    width: r.width,
    height: r.height,
    url,
    downloadUrl: `${url}?download=1`,
    meta: attachmentMetaJson(r),
    createdBy: r.createdBy,
    createdAt: r.createdAt,
  };
}

/** Wszystkie pliki szansy (oba miejsca), w kolejności dodania. */
export function leadAttachmentRows(dbx: DbOrTx, leadId: number): LeadAttachmentRow[] {
  return dbx
    .select()
    .from(schema.leadAttachments)
    .where(eq(schema.leadAttachments.leadId, leadId))
    .orderBy(schema.leadAttachments.id)
    .all();
}

/** Pliki „Ustaleń” szansy. */
export function leadNotesAttachmentsJson(dbx: DbOrTx, leadId: number): LeadAttachmentJson[] {
  return dbx
    .select()
    .from(schema.leadAttachments)
    .where(and(eq(schema.leadAttachments.leadId, leadId), isNull(schema.leadAttachments.externalOfferId)))
    .orderBy(schema.leadAttachments.id)
    .all()
    .map(leadAttachmentJson);
}

/** Pliki ofert V-Tools; klucz = id oferty. */
export function attachmentsByExternalOffer(dbx: DbOrTx, offerIds: readonly number[]): Map<number, LeadAttachmentJson[]> {
  const out = new Map<number, LeadAttachmentJson[]>();
  if (!offerIds.length) return out;
  const rows = dbx
    .select()
    .from(schema.leadAttachments)
    .where(inArray(schema.leadAttachments.externalOfferId, [...offerIds]))
    .orderBy(schema.leadAttachments.id)
    .all();
  for (const r of rows) {
    if (r.externalOfferId == null) continue;
    const list = out.get(r.externalOfferId) ?? [];
    list.push(leadAttachmentJson(r));
    out.set(r.externalOfferId, list);
  }
  return out;
}

/** Ile plików ma dane miejsce (oferta albo „Ustalenia”) — limit 15 liczony per miejsce. */
export function countLeadAttachments(dbx: DbOrTx, leadId: number, externalOfferId: number | null): number {
  return (
    dbx
      .select({ n: sql<number>`count(*)` })
      .from(schema.leadAttachments)
      .where(
        and(
          eq(schema.leadAttachments.leadId, leadId),
          externalOfferId == null
            ? isNull(schema.leadAttachments.externalOfferId)
            : eq(schema.leadAttachments.externalOfferId, externalOfferId)
        )
      )
      .get()?.n ?? 0
  );
}

/** Ścieżki plików oferty — zebrane PRZED usunięciem oferty (kaskada FK czyści wiersze, nie dysk). */
export function externalOfferStoredFiles(dbx: DbOrTx, offerId: number): Array<{ storedPath: string }> {
  return dbx
    .select({ storedPath: schema.leadAttachments.storedPath })
    .from(schema.leadAttachments)
    .where(eq(schema.leadAttachments.externalOfferId, offerId))
    .all();
}
