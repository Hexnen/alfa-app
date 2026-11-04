/**
 * Zasięg techników względem obiektu wydarzenia — czysta logika, bez Reacta i sieci.
 *
 * ŻADNYCH IMPORTÓW (jak `route-plan.ts`): plik jest wołany przez
 * `scripts/test-technician-range.ts` uruchamiany `npx tsx` z tsconfigiem backendu,
 * gdzie `@/…` wskazuje na `src/` serwera. Typy wejściowe są lokalne — `Technician`
 * z api.ts pasuje do `RangeTechnician` strukturalnie.
 *
 * Reguła (docs/TECHNICY-ZAKRES.md, „Etap 2”):
 *  - technik z zakresem województw jest w zasięgu, gdy województwo obiektu ∈ `regions`
 *    (dystans od bazy wtedy nie decyduje — tylko sortuje);
 *  - technik BEZ województw, ale z bazą — w zasięgu, gdy baza→obiekt w linii prostej
 *    ≤ `TECHNICIAN_RANGE_KM`;
 *  - technik bez bazy i bez województw — nigdy w zasięgu (widać go dopiero po „Więcej”);
 *  - województwo obiektu nieznane (GeoJSON się nie wczytał, punkt za granicą) — nie ma
 *    z czym porównać `regions`, więc o zasięgu decyduje sam dystans od bazy.
 */

/** Promień „w zasięgu” dla techników bez zakresu województw (km w linii prostej). */
export const TECHNICIAN_RANGE_KM = 100;

export interface RangePoint {
  lat: number;
  lng: number;
}

/** Punkt obiektu z (opcjonalnie) wyliczonym województwem. */
export interface RangeTarget extends RangePoint {
  /** Kod województwa (`properties.nazwa` z GeoJSON); null = nieznane. */
  voivodeship: string | null;
}

export interface RangeTechnician {
  id: number;
  firstName: string;
  lastName: string;
  regions?: readonly string[] | null;
  baseLat?: number | null;
  baseLng?: number | null;
}

/** Dlaczego technik jest w zasięgu: województwo obiektu w jego zakresie albo bliska baza. */
export type RangeReason = "region" | "distance";

export interface TechnicianRangeInfo {
  id: number;
  inRange: boolean;
  /** null, gdy technik nie jest w zasięgu. */
  reason: RangeReason | null;
  /** Baza → obiekt w linii prostej; null = technik bez bazy. */
  distanceKm: number | null;
  /** Ani bazy, ani województw — „bez obszaru”. */
  noArea: boolean;
  /** Ma zakres województw i województwo obiektu jest znane, ale spoza tego zakresu. */
  outsideRegions: boolean;
}

const R_EARTH_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;

/** Odległość po kole wielkim (haversine), km. */
export function haversineKm(a: RangePoint, b: RangePoint): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Współrzędne bazy technika albo null (brak / śmieci). */
export function technicianBase(t: RangeTechnician): RangePoint | null {
  return finite(t.baseLat) && finite(t.baseLng) ? { lat: t.baseLat, lng: t.baseLng } : null;
}

/** Zasięg jednego technika względem obiektu. */
export function technicianRange(
  t: RangeTechnician,
  target: RangeTarget,
  radiusKm: number = TECHNICIAN_RANGE_KM
): TechnicianRangeInfo {
  const base = technicianBase(t);
  const regions = t.regions ?? [];
  const distanceKm = base ? haversineKm(base, target) : null;
  const noArea = !base && regions.length === 0;
  let reason: RangeReason | null = null;
  let outsideRegions = false;
  if (regions.length > 0 && target.voivodeship != null) {
    if (regions.includes(target.voivodeship)) reason = "region";
    else outsideRegions = true;
  } else if (distanceKm != null && distanceKm <= radiusKm) {
    reason = "distance";
  }
  return { id: t.id, inRange: reason != null, reason, distanceKm, noArea, outsideRegions };
}

/**
 * Porządek listy: najpierw technicy w zasięgu, potem reszta (Bughunt D2). W każdej grupie
 * rosnąco po odległości od bazy, technicy bez bazy na końcu grupy, remisy alfabetycznie
 * po nazwisku i imieniu (stabilnie, niezależnie od kolejności API).
 */
export function compareByDistance(
  a: { info: TechnicianRangeInfo; t: RangeTechnician },
  b: { info: TechnicianRangeInfo; t: RangeTechnician }
): number {
  if (a.info.inRange !== b.info.inRange) return a.info.inRange ? -1 : 1;
  const da = a.info.distanceKm;
  const dbb = b.info.distanceKm;
  if (da != null && dbb != null && da !== dbb) return da - dbb;
  if (da == null && dbb != null) return 1;
  if (da != null && dbb == null) return -1;
  const ln = a.t.lastName.localeCompare(b.t.lastName, "pl");
  if (ln !== 0) return ln;
  const fn = a.t.firstName.localeCompare(b.t.firstName, "pl");
  return fn !== 0 ? fn : a.t.id - b.t.id;
}

/** Wszyscy technicy z informacją o zasięgu, posortowani wg `compareByDistance`. */
export function rankTechnicians<T extends RangeTechnician>(
  techs: readonly T[],
  target: RangeTarget,
  radiusKm: number = TECHNICIAN_RANGE_KM,
  /**
   * Etap 3: czasy dojazdu (id → minuty). Podane i niepuste → w obu grupach sortujemy po
   * czasie; technik z bazą bez czasu dostaje szacunek z linii prostej (ta sama skala),
   * bez bazy — na końcu grupy. Brak/puste → po dystansie jak dotąd.
   */
  travel?: ReadonlyMap<number, { minutes: number }> | null
): { t: T; info: TechnicianRangeInfo }[] {
  const items = techs.map((t) => ({ t, info: technicianRange(t, target, radiusKm) }));
  if (!travel || travel.size === 0) return items.sort(compareByDistance);
  const key = (x: { t: T; info: TechnicianRangeInfo }): number | null => {
    const m = travel.get(x.t.id)?.minutes;
    if (m != null && Number.isFinite(m)) return m;
    return x.info.distanceKm != null ? straightTravelMinutes(x.info.distanceKm) : null;
  };
  const keyed = items.map((x) => ({ x, k: key(x) }));
  keyed.sort((a, b) => {
    if (a.x.info.inRange !== b.x.info.inRange) return a.x.info.inRange ? -1 : 1;
    if (a.k != null && b.k != null && a.k !== b.k) return a.k - b.k;
    if (a.k == null && b.k != null) return 1;
    if (a.k != null && b.k == null) return -1;
    return compareByDistance(a.x, b.x);
  });
  return keyed.map(({ x }) => x);
}

/** „~45 km” (poniżej 10 km z dokładnością do 1 km, „<1 km” dla bardzo bliskich). */
export function fmtRangeKm(km: number | null | undefined): string {
  if (km == null || !Number.isFinite(km)) return "";
  if (km < 1) return "<1 km";
  return `~${Math.round(km)} km`;
}

/** Krótki opis powodu do plakietki/dymka. */
export function rangeReasonLabel(info: TechnicianRangeInfo, voivodeship: string | null): string {
  if (info.reason === "region") return voivodeship ? `woj. ${voivodeship}` : "województwo";
  if (info.reason === "distance") return `baza ≤ ${TECHNICIAN_RANGE_KM} km`;
  if (info.noArea) return "bez obszaru";
  if (info.distanceKm != null && info.distanceKm > TECHNICIAN_RANGE_KM && !info.outsideRegions) {
    return `baza > ${TECHNICIAN_RANGE_KM} km`;
  }
  return info.outsideRegions ? "spoza województw" : "poza zasięgiem";
}

/**
 * Treść plakietki: odległość + powód. W zasięgu przez województwo odległość opisujemy
 * jako „baza ~410 km” (sama liczba obok „woj. X” wyglądała jak „za daleko”); poza zasięgiem
 * tuż za granicą promienia zaokrąglenie nie może dać „~100 km · baza > 100 km”.
 */
export function rangeBadgeParts(
  info: TechnicianRangeInfo,
  voivodeship: string | null
): { km: string; label: string } {
  const label = rangeReasonLabel(info, voivodeship);
  const d = info.distanceKm;
  if (d == null || !Number.isFinite(d)) return { km: "", label };
  if (info.reason === "region") return { km: `baza ${fmtRangeKm(d)}`, label };
  if (!info.inRange && d > TECHNICIAN_RANGE_KM && Math.round(d) <= TECHNICIAN_RANGE_KM) {
    return { km: `>${TECHNICIAN_RANGE_KM} km`, label };
  }
  return { km: fmtRangeKm(d), label };
}

/**
 * Tryb listy techników przy obiekcie ze współrzędnymi (Bughunt D1):
 *  - "range" — ktoś jest w zasięgu → zawężamy do niego (+ już wybranych);
 *  - "no-area" — nikt nie ma ustawionego obszaru → pełna lista z informacją;
 *  - "none-in-range" — obszary są, ale nikt nie obejmuje obiektu → pełna lista z informacją.
 */
export type RangeListMode = "range" | "no-area" | "none-in-range";

export function rangeListMode(ranked: readonly { info: TechnicianRangeInfo }[]): RangeListMode {
  if (!ranked.some((r) => !r.info.noArea)) return "no-area";
  if (!ranked.some((r) => r.info.inRange)) return "none-in-range";
  return "range";
}

export function rangeFallbackText(mode: RangeListMode): string | null {
  if (mode === "no-area") return "Nikt nie ma ustawionego obszaru — pokazuję wszystkich.";
  if (mode === "none-in-range") return "Nikt nie ma tego obiektu w zasięgu — pokazuję wszystkich.";
  return null;
}

/** Filtr „Tylko w zasięgu” w panelu startuje włączony tylko, gdy ktoś w ogóle jest w zasięgu. */
export function pickerDefaultOnlyInRange(ranked: readonly { info: TechnicianRangeInfo }[]): boolean {
  return ranked.some((r) => r.info.inRange);
}

/**
 * Chipy w sekcji „Kto”: w trybie "range" — w zasięgu + już wybrani; w trybach awaryjnych —
 * wszyscy. Kolejność wg `ranked` (w zasięgu najpierw), nieznani w `ranked` na końcu
 * w kolejności wejściowej.
 */
export function visibleAssignees<A extends { id: number }>(
  list: readonly A[],
  ranked: readonly { t: { id: number }; info: TechnicianRangeInfo }[],
  selectedIds: readonly number[],
  /**
   * Bughunt F2: kto był wybrany w tej sesji dialogu, zostaje na liście także po odznaczeniu
   * (przypadkowy klik nie chowa chipa bez powrotu).
   */
  stickyIds: readonly number[] = []
): A[] {
  const mode = rangeListMode(ranked);
  const order = new Map(ranked.map((r, i) => [r.t.id, i]));
  const info = new Map(ranked.map((r) => [r.t.id, r.info]));
  const keep = new Set([...selectedIds, ...stickyIds]);
  return list
    .map((a, i) => ({ a, i }))
    // Bughunt F7: technik spoza `ranked` (np. dodany po załadowaniu pełnej listy) — nie wiemy
    // nic o jego zasięgu, więc go nie chowamy.
    .filter(({ a }) => mode !== "range" || !info.has(a.id) || info.get(a.id)?.inRange || keep.has(a.id))
    .sort((x, y) => (order.get(x.a.id) ?? 1e9 + x.i) - (order.get(y.a.id) ?? 1e9 + y.i))
    .map(({ a }) => a);
}

/** Te same id bez względu na kolejność (i duplikaty). */
export function sameIdSet(a: readonly number[], b: readonly number[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size !== sb.size) return false;
  for (const id of sa) if (!sb.has(id)) return false;
  return true;
}

/**
 * Wynik „Zastosuj” w panelu (Bughunt D3): bez zmian zestawu → ta sama tablica `current`
 * (formularz się nie brudzi, kolejność nie skacze); inaczej zostawieni w dotychczasowej
 * kolejności, nowi doklejeni wg `rankedIds`, a nieznani w `rankedIds` — na końcu.
 */
export function mergePickerSelection(
  current: readonly number[],
  selected: Iterable<number>,
  rankedIds: readonly number[]
): number[] {
  const sel = new Set(selected);
  if (sameIdSet(current, [...sel])) return current as number[];
  const kept = current.filter((id) => sel.has(id));
  const keptSet = new Set(kept);
  const added = rankedIds.filter((id) => sel.has(id) && !keptSet.has(id));
  const addedSet = new Set(added);
  const rest = [...sel].filter((id) => !keptSet.has(id) && !addedSet.has(id));
  return [...kept, ...added, ...rest];
}

/** Klawisz na wierszu listy w panelu: Enter = szczegóły, spacja = zaznacz/odznacz. */
export function pickerRowKeyAction(key: string): "highlight" | "toggle" | null {
  if (key === "Enter") return "highlight";
  if (key === " " || key === "Spacebar") return "toggle";
  return null;
}

/**
 * Klucz stanu panelu w dialogu wydarzenia — jego zmiana (inne wydarzenie, zamknięcie
 * dialogu, zniknięcie obiektu) zeruje `techPickerOpen` (Bughunt D8).
 */
export function techPickerResetKey(eventId: number | null | undefined, open: boolean, hasTarget: boolean): string {
  return `${eventId ?? "new"}:${open ? 1 : 0}:${hasTarget ? 1 : 0}`;
}

/* ---------------------------------------------------------------------------
 * Bughunt F2/F3/F4 — widoczność po odznaczeniu, tryb „nikt nie ma obszaru”, puste listy
 * ------------------------------------------------------------------------- */

/** Dokleja do „lepkich” id nowe wybrane; bez nowych → ta sama tablica (bez re-renderu). */
export function mergeStickyIds(prev: readonly number[], ids: readonly number[]): number[] {
  const known = new Set(prev);
  const fresh = ids.filter((id) => !known.has(id));
  if (fresh.length === 0) return prev as number[];
  return [...prev, ...new Set(fresh)];
}

/**
 * Co pokazać w wierszu „W zasięgu obiektu…” i na chipach (Bughunt F3): w trybie
 * „no-area” bez licznika, bez „spoza zasięgu” i bez plakietek („bez obszaru” ×N to szum);
 * „spoza zasięgu” liczymy tylko w trybie "range" (w trybach awaryjnych wszyscy są „spoza”).
 */
export function rangeSummary(
  ranked: readonly { t: { id: number }; info: TechnicianRangeInfo }[],
  selectedIds: readonly number[]
): { mode: RangeListMode; inRange: number; total: number; extraSelected: number; showCount: boolean; showBadges: boolean } {
  const mode = rangeListMode(ranked);
  const info = new Map(ranked.map((r) => [r.t.id, r.info]));
  const inRange = ranked.filter((r) => r.info.inRange).length;
  const extraSelected =
    mode === "range" ? new Set(selectedIds.filter((id) => info.has(id) && !info.get(id)!.inRange)).size : 0;
  return { mode, inRange, total: ranked.length, extraSelected, showCount: mode !== "no-area", showBadges: mode !== "no-area" };
}

/** Komunikat pustej listy w panelu (Bughunt F4 — „nikt w zasięgu” tylko, gdy to prawda). */
export function pickerEmptyText(opts: {
  onlyInRange: boolean;
  query: string;
  /** W zasięgu w bieżącej zakładce (przed szukajką). */
  inRangeCount: number;
  /** Wszyscy w bieżącej zakładce (przed filtrami). */
  tabCount: number;
  tab: PickerTab;
}): string {
  const q = opts.query.trim();
  if (opts.tabCount === 0) {
    return opts.tab === "external" ? "Brak techników zewnętrznych." : opts.tab === "internal" ? "Brak techników wewnętrznych." : "Brak techników.";
  }
  if (opts.onlyInRange && opts.inRangeCount > 0 && q) {
    return `Nikt w zasięgu nie pasuje do „${q}” — odznacz „Tylko w zasięgu”, by szukać wśród wszystkich.`;
  }
  if (opts.onlyInRange && opts.inRangeCount === 0) {
    return "Nikt tutaj nie ma tego obiektu w zasięgu — odznacz „Tylko w zasięgu”.";
  }
  return q ? `Nikt nie pasuje do „${q}”.` : "Brak techników.";
}

/* ---------------------------------------------------------------------------
 * Etap 3 — zakładki Wew / Zew
 * ------------------------------------------------------------------------- */

export type TechTypeTab = "internal" | "external";
/** Panel „Więcej…” ma jeszcze „Wszyscy” (korekta użytkownika); sekcja „Kto” tylko Wew/Zew. */
export type PickerTab = "all" | TechTypeTab;

export const TECH_TAB_LABEL: Record<PickerTab, string> = { all: "Wszyscy", internal: "Wew", external: "Zew" };

/**
 * Technik pasuje do zakładki. Typ nieznany (technika nie ma w pełnej liście, np. nieaktywny
 * przypisany dawniej) → widoczny w każdej zakładce, żeby nie zniknął po cichu.
 */
export function matchesTab(type: string | null | undefined, tab: PickerTab): boolean {
  if (tab === "all" || type == null) return true;
  return type === tab;
}

/** Zakładka startowa w „Kto”: Zew, gdy wśród wybranych jest technik zewnętrzny; inaczej Wew. */
export function initialWhoTab(
  selectedIds: readonly number[],
  typeOf: (id: number) => string | null | undefined
): TechTypeTab {
  return selectedIds.some((id) => typeOf(id) === "external") ? "external" : "internal";
}

/** Ilu wybranych jest tylko w drugiej zakładce („+N w Zew”). */
export function selectedInOtherTab(
  selectedIds: readonly number[],
  tab: TechTypeTab,
  typeOf: (id: number) => string | null | undefined
): number {
  const other: TechTypeTab = tab === "internal" ? "external" : "internal";
  return new Set(selectedIds.filter((id) => typeOf(id) === other)).size;
}

/* ---------------------------------------------------------------------------
 * Etap 3 — czas dojazdu
 * ------------------------------------------------------------------------- */

/** Szacunek bez OSRM — ta sama stała co `TRAVEL_FALLBACK_KMH` w src/lib/geo.ts. */
export const TRAVEL_FALLBACK_KMH = 50;

export interface TravelInfo {
  minutes: number;
  km: number;
  /** "osrm" = po drogach; "straight" = linia prosta ~50 km/h („szac.”). */
  source: "osrm" | "straight";
}

/** Minuty jazdy z km w linii prostej przy ~50 km/h (min. 1). */
export function straightTravelMinutes(km: number): number {
  return Math.max(1, Math.round((km / TRAVEL_FALLBACK_KMH) * 60));
}

/** Lokalny szacunek (gdy endpoint nie odpowie): linia prosta, „szac.”. */
export function straightTravelInfo(distanceKm: number): TravelInfo {
  return { minutes: straightTravelMinutes(distanceKm), km: Math.round(distanceKm * 10) / 10, source: "straight" };
}

/** „~45 min”, „~1 h 05 min”, „~2 h”. */
export function fmtMinutes(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes)) return "";
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `~${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r === 0 ? `~${h} h` : `~${h} h ${String(r).padStart(2, "0")} min`;
}

/**
 * Tekst czasu dojazdu. Krótki (chip, wiersz listy): „~1 h 05 min” / „~1 h 30 min szac.”;
 * długi (szczegóły): „~1 h 05 min · 78 km po drogach” / „~1 h 30 min szac. (linia prosta)”.
 */
export function fmtTravel(t: TravelInfo | null | undefined, long = false): string {
  if (!t) return "";
  const time = fmtMinutes(t.minutes);
  if (!time) return "";
  if (t.source === "osrm") return long ? `${time} · ${Math.round(t.km)} km po drogach` : time;
  return long ? `${time} szac. (linia prosta)` : `${time} szac.`;
}

/** Klucz zapytania o dojazd: punkt + posortowane id; null = nie ma o co pytać. */
export function travelRequestKey(
  target: RangePoint | null,
  ids: readonly number[]
): string | null {
  if (!target || ids.length === 0) return null;
  return `${target.lat.toFixed(5)},${target.lng.toFixed(5)}|${[...new Set(ids)].sort((a, b) => a - b).join(",")}`;
}

/* ---------------------------------------------------------------------------
 * Mapa techników (Bughunt F5/F6)
 * ------------------------------------------------------------------------- */

/**
 * Jak opisać zakres technika na mapie: „regions” — województwa (czerwone), „radius” — sama
 * baza (okrąg TECHNICIAN_RANGE_KM, bo tak liczy go kalendarz), „none” — bez obszaru.
 */
export function technicianAreaKind(t: RangeTechnician): "regions" | "radius" | "none" {
  if ((t.regions?.length ?? 0) > 0) return "regions";
  return technicianBase(t) ? "radius" : "none";
}

export type MapStatusFilter = "active" | "archived" | "all";

/** Filtry Mapy techników (status + typ) — wspólne dla listy i zerowania wyboru (F6). */
export function passesMapFilters(
  t: { active: boolean; type: string },
  status: MapStatusFilter,
  type: string
): boolean {
  if (status === "active" && !t.active) return false;
  if (status === "archived" && t.active) return false;
  return type === "all" || t.type === type;
}
