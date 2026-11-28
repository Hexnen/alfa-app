import type { Context } from "hono";
import { canView } from "./auth/permissions.js";
import type { User } from "../db/schema.js";

/**
 * Pola kosztowe ofert — widoczne wyłącznie z kluczem `technical/oferty-koszty`.
 *
 * Jedna lista dla modułu Ofert (`src/routes/offers.ts` importuje ją jako `COST_FIELDS`)
 * i tras SPOZA modułu, które też wydają oferty (karta szansy `GET /leads/:id` → `offers[]`,
 * docs/AUDYT-UPRAWNIEN-B.md #2).
 */
export const OFFER_COST_FIELDS = [
  "unitCost",
  "lineCost",
  "oldUnitCost",
  "newUnitCost",
  "oneTimeCost",
  "oneTimeCostMaterial",
  "oneTimeCostLabour",
  "monthlyCost",
  "horizonCost",
  "margin",
  "belowMinMargin",
  "salesCommissionPct",
  "salesCommission",
  "companyProfit",
  "companyProfitPct",
  // O3 (bughunt 2026-11-28): znacznik marży niepełnej — mówi o kosztach, więc jedzie z nimi.
  "marginIncomplete",
  "missingCostCount",
  "marginRevenue",
  // R8 (retest 2026-11-28): wynik progu minimalnej marży (ok / below / unverified / none).
  "minMarginCheck",
] as const;

/** Czy użytkownik może oglądać koszty i marżę na ofertach. */
export function canSeeOfferCosts(c: Context): boolean {
  const user = c.get("user") as User | undefined;
  return !!user && canView(user, "technical/oferty-koszty");
}

/** Rekurencyjnie usuwa pola kosztowe z odpowiedzi (czarna lista jak w offers.ts). */
export function redactOfferCosts<T>(payload: T): T {
  if (Array.isArray(payload)) return payload.map((v) => redactOfferCosts(v)) as unknown as T;
  if (payload && typeof payload === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if ((OFFER_COST_FIELDS as readonly string[]).includes(k)) continue;
      out[k] = redactOfferCosts(v);
    }
    return out as T;
  }
  return payload;
}
