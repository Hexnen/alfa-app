/**
 * Krótkie komunikaty modułu handlowego, które muszą przeżyć odświeżenie panelu
 * (np. [zm. R3] `savedOn: "lead"` — wiersz braku znika po zapisie, a handlowiec
 * ma się dowiedzieć, że dane trafiły do SZANSY, nie do kartoteki). Mały magazyn
 * modułowy + hook; pasek renderuje `SalesNoticeBar` na karcie i liście szans.
 */
import { useSyncExternalStore } from "react";

let current: string | null = null;
const listeners = new Set<() => void>();

export function emitSalesNotice(msg: string | null) {
  current = msg;
  for (const l of listeners) l();
}

export function useSalesNotice(): string | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => current
  );
}

export const SAVED_ON_LEAD_OBJECT =
  "Zapisano w szansie — obiekt prowadzi inny opiekun, więc kartoteka obiektu się nie zmienia. Dane wystarczą do dalszych etapów.";
export const SAVED_ON_LEAD_CONTACT =
  "Osobę zapisano przy szansie — klienta prowadzi inny opiekun, więc kartoteka klienta się nie zmienia.";
