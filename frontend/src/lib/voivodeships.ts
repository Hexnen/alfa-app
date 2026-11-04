/**
 * Województwa — wspólna lista kodów + geometria do mapek techników.
 *
 * KODY = `properties.nazwa` z `@/data/wojewodztwa.geojson` (małe litery,
 * polskie znaki, np. „świętokrzyskie”). Ta sama stała lista leży po stronie
 * backendu w `src/lib/voivodeships.ts` (walidacja `technicians.regions`) —
 * przy zmianie trzeba poprawić oba pliki.
 *
 * GeoJSON (~150 kB) NIE jest w bundlu startowym: `loadVoivodeshipsGeo()` ładuje
 * go dynamicznym importem `?raw` (osobny chunk Vite) dopiero, gdy któraś mapka
 * faktycznie się otwiera; wynik jest cache'owany na całą sesję.
 */

export const VOIVODESHIPS = [
  "dolnośląskie",
  "kujawsko-pomorskie",
  "lubelskie",
  "lubuskie",
  "łódzkie",
  "małopolskie",
  "mazowieckie",
  "opolskie",
  "podkarpackie",
  "podlaskie",
  "pomorskie",
  "śląskie",
  "świętokrzyskie",
  "warmińsko-mazurskie",
  "wielkopolskie",
  "zachodniopomorskie",
] as const;

export type VoivodeshipCode = (typeof VOIVODESHIPS)[number];

const CODE_SET = new Set<string>(VOIVODESHIPS);

export function isVoivodeshipCode(v: unknown): v is VoivodeshipCode {
  return typeof v === "string" && CODE_SET.has(v);
}

/** Skróty do wąskich kolumn i plakietek (ustalone ręcznie, bez kolizji). */
export const VOIVODESHIP_SHORT: Record<VoivodeshipCode, string> = {
  dolnośląskie: "dolnośl.",
  "kujawsko-pomorskie": "kuj.-pom.",
  lubelskie: "lubel.",
  lubuskie: "lubus.",
  łódzkie: "łódz.",
  małopolskie: "małop.",
  mazowieckie: "mazow.",
  opolskie: "opol.",
  podkarpackie: "podkarp.",
  podlaskie: "podlas.",
  pomorskie: "pomor.",
  śląskie: "śląs.",
  świętokrzyskie: "świętokrz.",
  "warmińsko-mazurskie": "warm.-maz.",
  wielkopolskie: "wielkop.",
  zachodniopomorskie: "zach.-pom.",
};

/** Etykieta do UI: kod jest już czytelną nazwą. */
export const voivodeshipLabel = (code: string): string => code;

/** Skrót kodu; nieznany kod wraca bez zmian. */
export const voivodeshipShort = (code: string): string =>
  isVoivodeshipCode(code) ? VOIVODESHIP_SHORT[code] : code;

/** Kody w stałej (alfabetycznej) kolejności listy, bez duplikatów i śmieci. */
export function normalizeRegions(codes: readonly string[] | null | undefined): VoivodeshipCode[] {
  const set = new Set(codes ?? []);
  return VOIVODESHIPS.filter((c) => set.has(c));
}

// --- Geometria ---------------------------------------------------------------

type Ring = [number, number][]; // [lng, lat]

export interface VoivodeshipFeature {
  type: "Feature";
  properties: { id: number; nazwa: VoivodeshipCode };
  geometry:
    | { type: "Polygon"; coordinates: Ring[] }
    | { type: "MultiPolygon"; coordinates: Ring[][] };
}

export interface VoivodeshipCollection {
  type: "FeatureCollection";
  features: VoivodeshipFeature[];
}

let geoPromise: Promise<VoivodeshipCollection> | null = null;

/** GeoJSON województw (raz na sesję). Przy błędzie kolejne wywołanie spróbuje ponownie. */
export function loadVoivodeshipsGeo(): Promise<VoivodeshipCollection> {
  if (!geoPromise) {
    geoPromise = import("@/data/wojewodztwa.geojson?raw")
      .then((m) => JSON.parse(m.default) as VoivodeshipCollection)
      .catch((err) => {
        geoPromise = null;
        throw err;
      });
  }
  return geoPromise;
}

/** Ray casting po jednym pierścieniu ([lng, lat]). */
function inRing(lng: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Wielokąt z dziurami: w zewnętrznym i w żadnej dziurze. */
function inPolygon(lng: number, lat: number, rings: Ring[]): boolean {
  if (!rings.length || !inRing(lng, lat, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (inRing(lng, lat, rings[k])) return false;
  return true;
}

/** Synchronicznie, gdy GeoJSON jest już w ręku. Poza Polską → null. */
export function findVoivodeshipIn(
  geo: VoivodeshipCollection,
  lat: number,
  lng: number
): VoivodeshipCode | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  for (const f of geo.features) {
    const g = f.geometry;
    const hit =
      g.type === "Polygon"
        ? inPolygon(lng, lat, g.coordinates)
        : g.coordinates.some((poly) => inPolygon(lng, lat, poly));
    if (hit && isVoivodeshipCode(f.properties.nazwa)) return f.properties.nazwa;
  }
  return null;
}

/** Województwo punktu (point-in-polygon po GeoJSON); błąd ładowania / poza Polską → null. */
export async function findVoivodeship(lat: number, lng: number): Promise<VoivodeshipCode | null> {
  try {
    return findVoivodeshipIn(await loadVoivodeshipsGeo(), lat, lng);
  } catch {
    return null;
  }
}

/** Prostokąt [[minLat,minLng],[maxLat,maxLng]] wybranych województw (do fitBounds). */
export function regionsBounds(
  geo: VoivodeshipCollection,
  codes: readonly string[]
): [[number, number], [number, number]] | null {
  const set = new Set(codes);
  let minLat = Infinity,
    minLng = Infinity,
    maxLat = -Infinity,
    maxLng = -Infinity;
  for (const f of geo.features) {
    if (!set.has(f.properties.nazwa)) continue;
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const poly of polys)
      for (const [lng, lat] of poly[0] ?? []) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
      }
  }
  return Number.isFinite(minLat) ? [[minLat, minLng], [maxLat, maxLng]] : null;
}

/** Pinezka SVG (nie emotka — w headless/części systemów 📍 to pusty prostokąt). */
export function pinSvg(fill: string, size = 30): string {
  const h = Math.round(size * 1.25);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${h}" viewBox="0 0 24 30" ` +
    `style="display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))">` +
    `<path d="M12 0C5.4 0 0 5.3 0 11.9 0 20.6 12 30 12 30s12-9.4 12-18.1C24 5.3 18.6 0 12 0z" ` +
    `fill="${fill}" stroke="#fff" stroke-width="1.6"/>` +
    `<circle cx="12" cy="11.5" r="4.2" fill="#fff"/></svg>`
  );
}
