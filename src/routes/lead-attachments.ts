/**
 * Pliki na karcie szansy — oferty z V-Tools i sekcja „Ustalenia”
 * (docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md, „Pliki na karcie szansy”; migracja 0130).
 *
 * Router montowany pod `/leads` PRZED głównym routerem szans — ta sama bramka `API_TAB_MAP`:
 * odczyt `handlowy/leady|pulpit`, zapis `handlowy/leady: edit`. Każda trasa bierze szansę przez
 * `liveLead` + `assertLeadVisible` (izolacja „moje/wszystkie”) — cudza szansa = 404.
 *
 *   GET    /leads/:id/attachments              { notes: [...], offers: { [offerId]: [...] } }
 *   POST   /leads/:id/attachments              multipart `files[]`, `photoMeta`, opcjonalnie `offerId`
 *                                              (brak = „Ustalenia”); zwraca listę plików tego miejsca
 *   GET    /leads/:id/attachments/:attId       plik inline; `?download=1` = pobranie
 *   DELETE /leads/:id/attachments/:attId       usunięcie (plik z dysku po commicie)
 *
 * Pliki oferty V-Tools idą za regułą ofert: na szansie wygranej/przegranej tylko do odczytu (409 LEAD_CLOSED).
 * „Ustalenia” jak pole `leads.notes` — zapis także na zamkniętej szansie.
 */
import { Hono, type Context } from "hono";
import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { getUser } from "../middleware/auth.js";
import { ApiError } from "../lib/calendar-labels.js";
import { GateError } from "../lib/lead-readiness.js";
import { assertLeadVisible } from "../lib/sales-scope.js";
import { logActivity } from "../lib/activity-log.js";
import { liveLead } from "../lib/lead-projects.js";
import { externalOfferById, externalOfferLabel } from "../lib/lead-external-offers.js";
import {
  ATTACHMENT_MAX_FILES,
  attachmentFilePath,
  attachmentRows,
  contentDisposition,
  parseNoteForm,
  removeStoredFiles,
  storeUploads,
} from "../lib/calendar-attachments.js";
import {
  attachmentsByExternalOffer,
  countLeadAttachments,
  leadAttachmentJson,
  leadAttachmentRows,
  leadAttachmentsScope,
  leadNotesAttachmentsJson,
  type LeadAttachmentJson,
} from "../lib/lead-attachments.js";
import { assertLeadOpen } from "./lead-external-offers.js";

const app = new Hono();
const FIELD = "attachment";

function fail(c: Context, error: unknown, what: string) {
  if (error instanceof GateError) {
    return c.json({ success: false, error: error.message, ...error.payload }, error.status);
  }
  if (error instanceof ApiError) return c.json({ success: false, error: error.message }, error.status);
  console.error(`Błąd ${what}:`, error);
  return c.json({ success: false, error: `Błąd ${what}` }, 500);
}

function leadFor(c: Context) {
  const raw = c.req.param("id") ?? "";
  if (!/^[0-9]+$/.test(raw)) throw new ApiError(404, "Szansa nie istnieje");
  const id = Number(raw);
  const lead = liveLead(db, id);
  assertLeadVisible(getUser(c), id);
  return lead;
}

function attachmentFor(leadId: number, c: Context) {
  const raw = c.req.param("attId") ?? "";
  if (!/^[0-9]+$/.test(raw)) throw new ApiError(404, "Załącznik nie istnieje");
  const row = db
    .select()
    .from(schema.leadAttachments)
    .where(and(eq(schema.leadAttachments.id, Number(raw)), eq(schema.leadAttachments.leadId, leadId)))
    .get();
  if (!row) throw new ApiError(404, "Załącznik nie istnieje");
  return row;
}

/** Pole `offerId` z multipartu: brak/pusty = „Ustalenia”, inaczej cyfry. */
function offerIdOf(form: FormData): number | null {
  const v = form.get("offerId");
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !/^[0-9]+$/.test(v.trim())) throw new ApiError(400, "Nieprawidłowe offerId");
  return Number(v.trim());
}

function placeLabel(offer: { number: string } | null | undefined): string {
  return offer ? `do oferty ${externalOfferLabel(offer)}` : "do ustaleń";
}

function placeList(leadId: number, offerId: number | null): LeadAttachmentJson[] {
  return offerId == null ? leadNotesAttachmentsJson(db, leadId) : attachmentsByExternalOffer(db, [offerId]).get(offerId) ?? [];
}

app.get("/:id{[0-9]+}/attachments", (c) => {
  try {
    const lead = leadFor(c);
    const offers: Record<number, LeadAttachmentJson[]> = {};
    const notes: LeadAttachmentJson[] = [];
    for (const r of leadAttachmentRows(db, lead.id)) {
      const j = leadAttachmentJson(r);
      if (r.externalOfferId == null) notes.push(j);
      else (offers[r.externalOfferId] ??= []).push(j);
    }
    return c.json({ success: true, data: { notes, offers } });
  } catch (error) {
    return fail(c, error, "odczytu plików szansy");
  }
});

app.post("/:id{[0-9]+}/attachments", async (c) => {
  try {
    const user = getUser(c);
    const lead = leadFor(c);
    const form = await c.req.formData().catch(() => null);
    if (!form) throw new ApiError(400, "Nieprawidłowe dane formularza");
    const offerId = offerIdOf(form);
    const offer = offerId != null ? externalOfferById(db, lead.id, offerId) : null;
    if (offerId != null && !offer) throw new ApiError(404, "Oferta V-Tools nie istnieje");
    if (offer) assertLeadOpen(lead);
    const { files, photoMeta } = await parseNoteForm(form);
    if (files.length === 0) throw new ApiError(400, "Nie wybrano plików");
    const already = countLeadAttachments(db, lead.id, offerId);
    if (already + files.length > ATTACHMENT_MAX_FILES) {
      throw new ApiError(
        400,
        `Maksymalnie ${ATTACHMENT_MAX_FILES} plików ${offer ? "na ofertę" : "w ustaleniach"} (jest już ${already})`
      );
    }
    const stored = await storeUploads(leadAttachmentsScope(lead.id), files);
    const rows = attachmentRows(stored, photoMeta);
    try {
      db.transaction((tx) => {
        tx.insert(schema.leadAttachments)
          .values(
            rows.map(({ origin: _origin, ...r }) => ({
              ...r,
              leadId: lead.id,
              externalOfferId: offerId,
              createdBy: user?.id ?? null,
            }))
          )
          .run();
        const names = rows.map((r) => r.fileName);
        logActivity(tx, {
          entityType: "lead",
          entityId: lead.id,
          objectId: lead.objectId,
          user,
          action: "linked",
          field: FIELD,
          newValue: names.join(", ").slice(0, 500),
          summary: `Dodano ${names.length === 1 ? "plik" : `pliki (${names.length})`} ${placeLabel(offer)}: ${names
            .join(", ")
            .slice(0, 200)}`,
        });
      });
    } catch (error) {
      // Wiersze nie doszły — pliki na dysku byłyby sierotami.
      removeStoredFiles(rows);
      throw error;
    }
    return c.json({ success: true, data: placeList(lead.id, offerId) }, 201);
  } catch (error) {
    return fail(c, error, "dodawania plików szansy");
  }
});

app.get("/:id{[0-9]+}/attachments/:attId{[0-9]+}", (c) => {
  try {
    const lead = leadFor(c);
    const att = attachmentFor(lead.id, c);
    const abs = attachmentFilePath(att.storedPath);
    if (!abs) throw new ApiError(404, "Plik załącznika nie istnieje na dysku");
    const download = c.req.query("download") === "1";
    const size = statSync(abs).size;
    const stream = Readable.toWeb(createReadStream(abs)) as ReadableStream;
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": att.mime,
        "Content-Length": String(size),
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": contentDisposition(download ? "attachment" : "inline", att.fileName),
      },
    });
  } catch (error) {
    return fail(c, error, "pobierania pliku szansy");
  }
});

app.delete("/:id{[0-9]+}/attachments/:attId{[0-9]+}", (c) => {
  try {
    const user = getUser(c);
    const lead = leadFor(c);
    const att = attachmentFor(lead.id, c);
    const offer = att.externalOfferId != null ? externalOfferById(db, lead.id, att.externalOfferId) : null;
    if (offer) assertLeadOpen(lead);
    db.transaction((tx) => {
      tx.delete(schema.leadAttachments).where(eq(schema.leadAttachments.id, att.id)).run();
      logActivity(tx, {
        entityType: "lead",
        entityId: lead.id,
        objectId: lead.objectId,
        user,
        action: "unlinked",
        field: FIELD,
        oldValue: att.fileName,
        summary: `Usunięto plik ${offer ? `z oferty ${externalOfferLabel(offer)}` : "z ustaleń"}: ${att.fileName}`,
      });
    });
    // Plik znika dopiero po commicie — nieudana transakcja nie zostawia wiersza bez pliku.
    removeStoredFiles([att]);
    return c.json({ success: true, data: placeList(lead.id, att.externalOfferId) });
  } catch (error) {
    return fail(c, error, "usuwania pliku szansy");
  }
});

export default app;
