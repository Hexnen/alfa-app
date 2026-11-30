/**
 * Wspólny helper testów formularza publicznego (retest runda 3 — S1).
 *
 * Od S1 formularz publiczny NIE przyjmuje zgłoszeń, gdy spółka-administrator danych nie jest jawnie wybrana, a aktywnych
 * spółek z NIP-em jest kilka (stan kopii bazy dev). Testy wołające `/public/order-intake*` ustawiają więc w przygotowaniu
 * danych administratora jawnie — tak jak admin po wdrożeniu (Administracja → Firma). Importować PO `./require-copy.js`.
 */
import { and, asc, eq } from "drizzle-orm";
import { db, schema } from "../../src/db/index.js";
import { setSetting } from "../../src/lib/settings.js";
import {
  CONTROLLER_SETTING_KEY,
  CONTROLLER_SNAPSHOT_KEY,
  publicFormCompany,
  snapshotOf,
} from "../../src/lib/public-form-rodo.js";

/** Ustawia (jeśli trzeba) administratora danych na pierwszą aktywną spółkę z NIP-em; zwraca jej id. */
export function ensurePublicFormController(): number {
  const cur = publicFormCompany();
  if (cur.formAvailable && cur.controllerStatus === "ok" && cur.controllerId != null) return cur.controllerId;
  const row = db
    .select()
    .from(schema.companies)
    .where(and(eq(schema.companies.active, true)))
    .orderBy(asc(schema.companies.id))
    .all()
    .find((c) => (c.nip ?? "").trim() !== "");
  if (!row) throw new Error("ensurePublicFormController: w kopii bazy nie ma aktywnej spółki z NIP-em");
  setSetting(CONTROLLER_SETTING_KEY, String(row.id), null);
  setSetting(CONTROLLER_SNAPSHOT_KEY, JSON.stringify(snapshotOf(row)), null);
  return row.id;
}
