/**
 * L8 (bughunt 2026-11-L): JEDNA reguła „która oferta szansy jest wybrana” — dla kwoty szansy
 * z oferty (H1, `syncLeadEstimateFromOffers` w src/routes/offers.ts) i dla domyślnej oferty arkusza
 * wygranej (`buildWinContext` w src/routes/leads.ts). Wcześniej H1 brało najnowszą nieodrzuconą
 * (także roboczy szkic), a arkusz — najnowszą wysłaną; ta sama szansa miała dwie różne kwoty.
 *
 * Kolejność (od ADV-L7): zaakceptowana > najnowsza ważna wysłana > najnowsza ze szkiców i ofert po
 * terminie. Odrzucone — nigdy. Lista musi być posortowana od najnowszej
 * (`date desc, id desc` — jak lista ofert w arkuszu).
 */
/*
 * ADV-L7 (bughunt 2026-11-ADV-L): reguła liczy status EFEKTYWNY — wysłana z `validUntil` < dziś to
 * oferta po terminie. Kolejność: zaakceptowana > najnowsza WAŻNA wysłana > NAJNOWSZA z {szkic, po
 * terminie}. Dzięki temu „Oferta po terminie — zrób nową wersję” od razu przenosi kwotę na nowy szkic
 * (szkic nowszy niż przeterminowana wygrywa), a przeterminowana nowsza niż stary, porzucony szkic —
 * nadal trzyma wartość w lejku. Ta sama funkcja: kwota szansy (H1, offers.ts), domyślna oferta
 * arkusza wygranej (leads.ts — lista ma już status efektywny) i readiness (lead-readiness.ts).
 * `today` (RRRR-MM-DD) podaje wołający; bez niego `validUntil` nie jest sprawdzane.
 */
export function pickLeadOffer<T extends { status: string; validUntil?: string | null }>(
  offersNewestFirst: readonly T[],
  today?: string
): T | null {
  const validSent = (o: T) => o.status === "sent" && (!today || !o.validUntil || o.validUntil >= today);
  const stale = (o: T) => o.status === "draft" || o.status === "expired" || (o.status === "sent" && !validSent(o));
  return (
    offersNewestFirst.find((o) => o.status === "accepted") ??
    offersNewestFirst.find(validSent) ??
    offersNewestFirst.find(stale) ??
    null
  );
}
