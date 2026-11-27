/**
 * Odmiana polskich liczebników („1 kamera / 2–4 kamery / 5 kamer”, 22 kamery, 12 kamer) — bez zależności
 * (renderer oferty monitoringu, maile, notatki kartoteki). K5 (bughunt 2026-11-K, ekipa K2): wspólne źródło
 * `camerasPl`; `src/lib/lead-projects.ts` ją re-eksportuje. Lustro na froncie: `camerasCount`.
 */
const PLURAL_PL = new Intl.PluralRules("pl-PL");

/** Sama forma słowa: `one` (1), `few` (2–4, 22–24…), `many` (0, 5–21, 25…). */
export function plForm(n: number, one: string, few: string, many: string): string {
  const cat = PLURAL_PL.select(n);
  return cat === "one" ? one : cat === "few" ? few : many;
}

export function camerasPl(n: number): string {
  return `${n} ${plForm(n, "kamera", "kamery", "kamer")}`;
}
