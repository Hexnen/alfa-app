/**
 * Zapis braków szansy (Faza 2) — wspólny dla panelu „Co dalej” (zapis jednego
 * pola) i arkusza braków (wszystko razem ze zmianą etapu, jednym `PUT`).
 */
import {
  contactsApi,
  leadsApi,
  type ContactInput,
  type Lead,
  type LeadInput,
  type LeadObjectPatch,
  type LeadStage,
} from "./api";
import { SAVED_ON_LEAD_OBJECT, emitSalesNotice } from "./salesNotice";

/** Jedna zmiana do zapisania — rodzaj mówi, którą trasą. */
export type FieldPatch =
  | { kind: "lead"; data: Partial<LeadInput> }
  | { kind: "object"; data: LeadObjectPatch }
  | { kind: "contact"; contactId: number; data: Partial<ContactInput> }
  | { kind: "newContact"; data: { firstName: string; lastName: string; phone: string | null; email: string | null } };

/**
 * Zapis zebranych zmian. Kolejność: obiekt i kontakty (osobne trasy), potem
 * JEDEN `PUT /leads/:id` z polami szansy — z `stage`, gdy to zapis z
 * przeniesieniem (bramka sprawdza się wtedy raz, na komplecie). Bez pól szansy
 * a ze zmianą etapu → `PATCH /stage`. Zwraca szansę z odpowiedzi (z `readiness`).
 */
export async function applyFieldPatches(
  lead: Pick<Lead, "id" | "contractorId" | "objectId">,
  patches: FieldPatch[],
  stage?: LeadStage
): Promise<Lead | null> {
  let latest: Lead | null = null;
  const leadData: Partial<LeadInput> = {};
  for (const p of patches) {
    if (p.kind === "lead") Object.assign(leadData, p.data);
  }
  for (const p of patches) {
    if (p.kind === "object") {
      const res = await leadsApi.patchObject(lead.id, p.data);
      latest = res.data?.lead ?? latest;
      // [zm. R3] Obiekt spoza portfela: kartoteka bez zmian, wartości na szansie.
      if (res.data?.savedOn === "lead") emitSalesNotice(SAVED_ON_LEAD_OBJECT);
    } else if (p.kind === "contact") {
      await contactsApi.update(p.contactId, p.data);
    } else if (p.kind === "newContact") {
      await contactsApi.create({
        leadId: lead.id,
        contractorId: lead.contractorId,
        objectId: lead.objectId ?? null,
        firstName: p.data.firstName,
        lastName: p.data.lastName,
        phone: p.data.phone,
        email: p.data.email,
      });
    }
  }
  if (Object.keys(leadData).length > 0 || stage) {
    if (stage) leadData.stage = stage;
    const res =
      Object.keys(leadData).length === 1 && stage
        ? await leadsApi.setStage(lead.id, { stage })
        : await leadsApi.update(lead.id, leadData);
    latest = res.data ?? latest;
  }
  return latest;
}

/** „Jan Kowalski” → imię + nazwisko (ostatni wyraz = nazwisko; jeden wyraz = imię). */
export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}
