/**
 * Rozliczenie pozycji oferty/pakietu WYNIKA z rodzaju (uwaga właściciela,
 * 2026-11-30: „dlaczego montaż ma do wyboru jednorazowo / miesięcznie?”).
 *
 *   Sprzęt     → zawsze jednorazowo (dzierżawa sprzętu to osobny mechanizm
 *                „%/12” liczony od sprzętu JEDNORAZOWEGO — `offer-calc.ts`),
 *   Robocizna  → zawsze jednorazowo,
 *   Abonament  → zawsze miesięcznie,
 *   Inne       → wybór.
 *
 * Reguła obowiązuje przy TWORZENIU i ZMIANIE rodzaju/rozliczenia. Istniejące
 * pozycje z inną kombinacją (dane sprzed reguły) wczytują się i liczą jak dotąd
 * — edytory pokazują przy nich „nietypowe rozliczenie” z możliwością poprawy.
 * Raport: docs/PAKIETY-ROZLICZENIE-2026-11-30.md. Lustro po stronie frontu:
 * `frontend/src/components/offers/offersShared.ts` (`forcedBilling`).
 */
import type { OfferItemBilling, OfferItemKind } from "../db/schema.js";

export const FORCED_BILLING: Record<OfferItemKind, OfferItemBilling | null> = {
  material: "one_time",
  labour: "one_time",
  subscription: "monthly",
  other: null,
};

const KIND_LABEL: Record<OfferItemKind, string> = {
  material: "Sprzęt",
  labour: "Robocizna",
  subscription: "Abonament",
  other: "Inne",
};

const BILLING_LABEL: Record<OfferItemBilling, string> = {
  one_time: "jednorazowo",
  monthly: "miesięcznie",
};

/** Rozliczenie narzucone przez rodzaj; `null` = wolny wybór („Inne”). */
export function forcedBilling(kind: OfferItemKind): OfferItemBilling | null {
  return FORCED_BILLING[kind] ?? null;
}

export function isBillingAllowed(kind: OfferItemKind, billing: OfferItemBilling): boolean {
  const f = forcedBilling(kind);
  return f === null || f === billing;
}

/** Komunikat 400 dla niezgodnej kombinacji; `null`, gdy kombinacja jest dozwolona. */
export function billingRuleError(
  kind: OfferItemKind,
  billing: OfferItemBilling,
  prefix = ""
): string | null {
  const f = forcedBilling(kind);
  if (f === null || f === billing) return null;
  return (
    `${prefix}rodzaj „${KIND_LABEL[kind]}” rozlicza się zawsze ${BILLING_LABEL[f]}, nie ${BILLING_LABEL[billing]}` +
    (billing === "monthly"
      ? " — pozycję miesięczną oznacz jako „Abonament” albo „Inne”"
      : " — pozycję jednorazową oznacz jako „Sprzęt”, „Robocizna” albo „Inne”")
  );
}

/** Klucz pozycji pakietu do rozpoznania „tej samej” pozycji sprzed reguły przy zapisie całego pakietu. */
export function packageItemLegacyKey(it: {
  source: string;
  warehouseItemId: number | null;
  serviceId: number | null;
  name: string;
  kind: string;
  billing: string;
}): string {
  return [it.source, it.warehouseItemId ?? "", it.serviceId ?? "", it.source === "manual" ? it.name.trim() : "", it.kind, it.billing].join("|");
}
