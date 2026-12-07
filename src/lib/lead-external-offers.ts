/**
 * Oferta z V-Tools przy szansie — Paczka D karty szansy (docs/KARTA-SZANSY-KONTRAKT.md, „Paczka D — wdrożenie”).
 *
 * Handlowiec robi ofertę w starym systemie V-Tools, a na szansie wpisuje jej numer i ręcznie przepisuje
 * kluczowe dane. W lejku taka oferta działa jak oferta CRM:
 *   - liczy się do bramki etapu „Oferta” (`loadReadinessInputs`, src/lib/lead-readiness.ts),
 *   - bierze udział w JEDNEJ regule wyboru oferty szansy (`pickLeadOffer`) razem z ofertami CRM
 *     — kwota szansy (`syncLeadEstimateFromOffers`, src/routes/offers.ts), oferta bramek (kamery,
 *     długość umowy) i domyślna oferta arkusza wygranej (`buildWinContext`, src/routes/leads.ts),
 *   - w arkuszu wygranej występuje na liście ofert z UJEMNYM id (`-id`), żeby nie zderzyć się z id ofert CRM.
 *
 * Statusy: `sent` (wysłana), `accepted` (wybrana — „Wybierz tę ofertę” albo wygrana), `rejected`.
 * Wyłącznik: ustawienie firmy `vtoolsOffersEnabled` (`company.vtools_offers_enabled`, domyślnie włączone).
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { schema } from "../db/index.js";
import type { DbOrTx } from "./activity-log.js";
import { resolveCompanyField } from "./company-config.js";
import { attachmentsByExternalOffer, type LeadAttachmentJson } from "./lead-attachments.js";

export type ExternalOfferRow = typeof schema.leadExternalOffers.$inferSelect;

/** Nazwa systemu w etykietach. */
export const VTOOLS_LABEL = "V-Tools";

/** „V-Tools nr 123/2026” — źródło kwot w nagłówku, dzienniku i arkuszu wygranej. */
export function externalOfferLabel(row: Pick<ExternalOfferRow, "number">): string {
  return `${VTOOLS_LABEL} nr ${row.number}`;
}

/** Czy wolno DODAWAĆ nowe oferty z V-Tools (edycja i odczyt istniejących — zawsze). */
export function vtoolsOffersEnabled(): boolean {
  return resolveCompanyField("vtoolsOffersEnabled").value;
}

/** Oferty V-Tools szans, od najnowszej (`offer_date desc, id desc` — jak oferty CRM). */
export function externalOffersByLead(dbx: DbOrTx, leadIds: readonly number[]): Map<number, ExternalOfferRow[]> {
  const out = new Map<number, ExternalOfferRow[]>();
  if (!leadIds.length) return out;
  const rows = dbx
    .select()
    .from(schema.leadExternalOffers)
    .where(inArray(schema.leadExternalOffers.leadId, [...leadIds]))
    .orderBy(desc(schema.leadExternalOffers.offerDate), desc(schema.leadExternalOffers.id))
    .all();
  for (const r of rows) {
    const list = out.get(r.leadId) ?? [];
    list.push(r);
    out.set(r.leadId, list);
  }
  return out;
}

export function externalOffersOf(dbx: DbOrTx, leadId: number): ExternalOfferRow[] {
  return externalOffersByLead(dbx, [leadId]).get(leadId) ?? [];
}

export function externalOfferById(dbx: DbOrTx, leadId: number, id: number): ExternalOfferRow | undefined {
  return dbx
    .select()
    .from(schema.leadExternalOffers)
    .where(and(eq(schema.leadExternalOffers.id, id), eq(schema.leadExternalOffers.leadId, leadId)))
    .get();
}

/**
 * Kandydat do wspólnej reguły wyboru (`pickLeadOffer`). Oferty CRM i V-Tools sklejamy w JEDNĄ listę
 * od najnowszej: data oferty malejąco, przy tej samej dacie — później założona pierwsza.
 */
export type OfferCandidate<C, E> =
  | { source: "crm"; status: string; validUntil: string | null; date: string; createdAt: string; row: C }
  | { source: "vtools"; status: string; validUntil: null; date: string; createdAt: string; row: E };

export function mergeOfferCandidates<C extends { status: string; validUntil: string | null; date: string; createdAt: string }>(
  crm: readonly C[],
  ext: readonly ExternalOfferRow[]
): OfferCandidate<C, ExternalOfferRow>[] {
  const all: OfferCandidate<C, ExternalOfferRow>[] = [
    ...crm.map((r) => ({ source: "crm" as const, status: r.status, validUntil: r.validUntil, date: r.date, createdAt: r.createdAt, row: r })),
    ...ext.map((r) => ({ source: "vtools" as const, status: r.status, validUntil: null, date: r.offerDate, createdAt: r.createdAt, row: r })),
  ];
  // Sortowanie stabilne: przy pełnym remisie zostaje kolejność wejścia (CRM `date desc, id desc`, potem V-Tools).
  return all
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      if (a.c.date !== b.c.date) return a.c.date < b.c.date ? 1 : -1;
      const ta = Date.parse(a.c.createdAt.includes("T") ? a.c.createdAt : `${a.c.createdAt.replace(" ", "T")}Z`) || 0;
      const tb = Date.parse(b.c.createdAt.includes("T") ? b.c.createdAt : `${b.c.createdAt.replace(" ", "T")}Z`) || 0;
      if (ta !== tb) return tb - ta;
      return a.i - b.i;
    })
    .map((x) => x.c);
}

/** Kształt w odpowiedziach API (`externalOffers` w GET /leads/:id i trasach CRUD). */
export function externalOfferJson(
  row: ExternalOfferRow,
  users?: Map<number, string>,
  attachments?: Map<number, LeadAttachmentJson[]>
) {
  return {
    id: row.id,
    leadId: row.leadId,
    number: row.number,
    label: externalOfferLabel(row),
    offerDate: row.offerDate,
    monthlyNet: row.monthlyNet,
    setupNet: row.setupNet,
    contractMonths: row.contractMonths,
    cameraCount: row.cameraCount,
    description: row.description,
    status: row.status,
    createdBy: row.createdBy,
    createdByName: row.createdBy != null ? users?.get(row.createdBy) ?? null : null,
    createdAt: row.createdAt,
    updatedBy: row.updatedBy,
    updatedByName: row.updatedBy != null ? users?.get(row.updatedBy) ?? null : null,
    updatedAt: row.updatedAt,
    /** PDF oferty / zrzuty (migracja 0130); pusta tablica, gdy brak albo serializacja bez plików. */
    attachments: attachments?.get(row.id) ?? [],
  };
}

export type ExternalOfferJson = ReturnType<typeof externalOfferJson>;

/** Oferty V-Tools szansy w kształcie API (z nazwami autorów). */
export function externalOffersJson(dbx: DbOrTx, leadId: number): ExternalOfferJson[] {
  const rows = externalOffersOf(dbx, leadId);
  const ids = [...new Set(rows.flatMap((r) => [r.createdBy, r.updatedBy]).filter((v): v is number => v != null))];
  const users = new Map(
    (ids.length
      ? dbx
          .select({ id: schema.users.id, name: schema.users.displayName, email: schema.users.email })
          .from(schema.users)
          .where(inArray(schema.users.id, ids))
          .all()
      : []
    ).map((u) => [u.id, u.name || u.email])
  );
  const atts = attachmentsByExternalOffer(dbx, rows.map((r) => r.id));
  return rows.map((r) => externalOfferJson(r, users, atts));
}
