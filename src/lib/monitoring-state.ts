/**
 * K4-1 (R5, docs/PIPELINE-FAZA-3-PRZEGLAD-2.md): normalizacja stanu projektu CCTV na serwerze.
 *
 * Stan designera (`monitoring_projects.data`, `monitoring_snapshots.data`) otwierają admin, technik
 * i handlowiec — od Fazy 3 pisze go też handlowiec. Designer escapuje wszystko przy wyjściu
 * (`frontend/public/monitoring/designer.html`, `sanitizeState` + `esc`), a ten moduł zamyka drogę
 * u źródła: pola liczbowe → skończone liczby w zakresie, identyfikatory → `[A-Za-z0-9_-]{1,64}`
 * (albo liczba całkowita ≥ 0 jak w starych zapisach), kolory → hex, typy → znane klucze,
 * teksty → string z limitem długości. Kształt jest LUSTREM `serialize()` designera — klucze spoza
 * niego są odrzucane. Normalizacja, nie odrzucenie: autozapis z prawdziwego designera zawsze
 * przechodzi bez zmian (test: `scripts/test-pipeline-faza3-review.ts`, sekcja R5).
 *
 * Limity tekstów (D4-3) dla pól metadanych projektu: `TEXT_LIMITS`.
 */

export const TEXT_LIMITS = {
  /** nazwa projektu, adres, podpis zdjęcia, nazwa planu, nazwa wersji */
  short: 500,
  /** notatki projektu */
  notes: 20_000,
  /** cała oferta HTML projektu (JSON pól) */
  offer: 50_000,
  /** pojedyncze pole oferty */
  offerField: 10_000,
  /** `info` designera (zakładka „Obiekt”) */
  info: 50_000,
} as const;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_RE = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CAM_TYPES = new Set(["bullet", "dome", "ptz", "pano", "lpr"]);
const POINT_TYPES = new Set(["nvr", "szlaban", "budka"]);
const SENSORS = new Set(['1/4"', '1/3"', '1/2.8"', '1/2.5"', '1/2"', '1/1.8"', '1/1.2"', '1"']);
const DORI = new Set(["mon", "det", "obs", "rec", "id"]);
const MAX_ITEMS = 5000;
const MAX_PTS = 20000;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

function num(v: unknown, dflt: number | null, min: number, max: number): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}
function str(v: unknown, dflt: string, max: number): string {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return dflt;
}
function id(v: unknown): string | number | null {
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 ? v : null;
  return typeof v === "string" && ID_RE.test(v) ? v : null;
}
function color(v: unknown, dflt: string): string {
  return typeof v === "string" && HEX_RE.test(v) ? v : dflt;
}
function latLng(v: unknown): [number, number] | null {
  const la = num(Array.isArray(v) ? v[0] : isObj(v) ? v.lat : undefined, null, -90, 90);
  const ln = num(Array.isArray(v) ? v[1] : isObj(v) ? v.lng : undefined, null, -180, 180);
  return la == null || ln == null ? null : [la, ln];
}
function pts(v: unknown): [number, number][] {
  return Array.isArray(v) ? v.slice(0, MAX_PTS).map(latLng).filter((p): p is [number, number] => !!p) : [];
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v.slice(0, MAX_ITEMS) : [];
}
/** Pole liczbowe optyki: `null` zostaje (puste pole), brak/śmieci → domyślne. */
function optNum(v: unknown, dflt: number, min: number, max: number): number | null {
  return v === null ? null : num(v, dflt, min, max);
}

const OPTIONAL_CAM_KEYS = ["group", "mpx", "focal", "sensor", "dori", "ir", "sky", "tilt", "tiltAuto", "model", "notes", "color", "height", "az"] as const;

function camera(c: unknown, i: number): Json | null {
  if (!isObj(c)) return null;
  const ll = latLng(c);
  if (!ll) return null;
  const type = typeof c.type === "string" && CAM_TYPES.has(c.type) ? c.type : "bullet";
  const out: Json = {
    id: id(c.id) ?? `c${i}`,
    num: num(c.num, i + 1, -1e6, 1e6),
    name: str(c.name, `K${i + 1}`, 200),
    type,
    lat: ll[0],
    lng: ll[1],
    az: num(c.az, 0, -3600, 3600),
    fov: num(c.fov, type === "pano" ? 360 : 90, 1, 360),
    range: num(c.range, 20, 0, 5000),
    height: num(c.height, 3, 0, 1000),
    mpx: optNum(c.mpx, 4, 0, 1000),
    focal: optNum(c.focal, 2.8, 0, 10000),
    sensor: typeof c.sensor === "string" && SENSORS.has(c.sensor) ? c.sensor : '1/2.8"',
    dori: typeof c.dori === "string" && DORI.has(c.dori) ? c.dori : "det",
    ir: num(c.ir, 0, 0, 10000),
    sky: num(c.sky, 15, -100, 100),
    tilt: num(c.tilt, 0, -90, 90),
    tiltAuto: c.tiltAuto !== false,
    model: str(c.model, "", 200),
    notes: str(c.notes, "", 5000),
    color: color(c.color, "#22d3ee"),
    group: id(c.group) == null ? null : String(id(c.group)),
  };
  const pz = id(c.perimeterZone);
  if (pz != null) out.perimeterZone = String(pz);
  // Pola opcjonalne nieobecne w zapisie zostają nieobecne (designer uzupełnia je sam) — stan z prawdziwego
  // designera przechodzi bajt w bajt (sprawdzone na wszystkich projektach i wersjach z kopii bazy).
  for (const k of OPTIONAL_CAM_KEYS) if (!(k in c)) delete out[k];
  return out;
}

function point(p: unknown, i: number, forceType?: string): Json | null {
  if (!isObj(p)) return null;
  const ll = latLng(p);
  if (!ll) return null;
  const type = forceType ?? (typeof p.type === "string" && POINT_TYPES.has(p.type) ? p.type : "nvr");
  return { id: id(p.id) ?? `${type}_${i}`, num: num(p.num, i + 1, 0, 1e6), type, name: str(p.name, "", 200), lat: ll[0], lng: ll[1] };
}

function overlay(o: unknown): Json | null {
  if (!isObj(o) || typeof o.data !== "string" || !/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(o.data)) return null;
  const sw = latLng(o.sw);
  const ne = latLng(o.ne);
  if (!sw || !ne) return null;
  let meta: unknown = o.meta ?? null;
  if (meta != null && !isObj(meta)) meta = null;
  if (isObj(meta)) {
    const m: Json = {};
    for (const [k, v] of Object.entries(meta).slice(0, 40)) {
      if (typeof v === "number") m[k] = Number.isFinite(v) ? v : null;
      else if (typeof v === "boolean" || v === null) m[k] = v;
      else if (typeof v === "string") m[k] = v.slice(0, 200);
      else if (Array.isArray(v)) m[k] = v.slice(0, 4).map((x) => num(x, 0, -1e9, 1e9));
    }
    meta = m;
  }
  return {
    name: str(o.name, "Plan", TEXT_LIMITS.short),
    data: o.data,
    sw,
    ne,
    rotation: num(o.rotation, 0, -360, 360),
    opacity: num(o.opacity, 0.7, 0, 1),
    visible: o.visible !== false,
    locked: o.locked === true,
    meta,
  };
}

/** Znormalizowany stan designera (kształt `serialize()`); wejście nie-obiekt → `{}`. */
export function sanitizeProjectState(raw: unknown): Json {
  const d = isObj(raw) ? raw : {};
  const o: Json = {};
  const center = latLng(d.center);
  if (center) {
    o.center = center;
    o.zoom = num(d.zoom, 12, 1, 22);
  }
  // D5-2 (R6): nazwa z prototypu („constructor”, „__proto__”, „toString”…) wywracała `setBase` designera —
  // podkład jest tylko widokiem, więc taką wartość po prostu pomijamy (designer zostaje przy domyślnym).
  if (typeof d.base === "string" && !Object.prototype.hasOwnProperty.call(Object.prototype, d.base)) o.base = d.base.slice(0, 64);
  if (isObj(d.seq)) {
    const s = d.seq;
    const pt: Json = {};
    if (isObj(s.pt)) for (const k of POINT_TYPES) if (s.pt[k] != null) pt[k] = num(s.pt[k], 0, 0, 1e9);
    o.seq = { cam: num(s.cam, 0, 0, 1e9), pt, zone: num(s.zone, 0, 0, 1e9), ...(s.grp != null ? { grp: num(s.grp, 0, 0, 1e9) } : {}) };
  }
  if (d.info !== undefined) o.info = str(d.info, "", TEXT_LIMITS.info);
  if (d.pricePerM !== undefined) o.pricePerM = d.pricePerM === "" || d.pricePerM === null ? "" : String(num(d.pricePerM, 0, 0, 1e6));
  if (d.slack !== undefined) o.slack = String(num(d.slack, 10, 0, 1000));
  if (d.objPin !== undefined) {
    const pin = isObj(d.objPin) ? latLng(d.objPin) : null;
    o.objPin = pin && isObj(d.objPin) ? { lat: pin[0], lng: pin[1], address: str(d.objPin.address, "", TEXT_LIMITS.short) } : null;
  }
  if (d.autoRenumber !== undefined) o.autoRenumber = d.autoRenumber !== false;
  if (isObj(d.layerToggles)) {
    const lt = d.layerToggles;
    o.layerToggles = { analytics: lt.analytics !== false, visibility: lt.visibility !== false, blind: lt.blind !== false };
  }
  if (d.camNoneCollapsed !== undefined) o.camNoneCollapsed = !!d.camNoneCollapsed;
  o.cameras = arr(d.cameras).map(camera).filter(Boolean);
  if (d.camGroups !== undefined) {
    o.camGroups = arr(d.camGroups)
      .map((g) =>
        isObj(g) && id(g.id) != null
          ? { id: String(id(g.id)), name: str(g.name, "Grupa", 200), color: color(g.color, "#22d3ee"), collapsed: !!g.collapsed }
          : null
      )
      .filter(Boolean);
  }
  o.points = arr(d.points).map((p, i) => point(p, i)).filter(Boolean);
  if (d.nvrs !== undefined) o.nvrs = arr(d.nvrs).map((p, i) => point(p, i, "nvr")).filter(Boolean);
  o.cables = arr(d.cables)
    .map((k, i) => {
      if (!isObj(k)) return null;
      const p = pts(k.pts);
      if (p.length < 2) return null;
      return { id: id(k.id) ?? `k${i}`, label: str(k.label, `Odcinek ${i + 1}`, 300), len: num(k.len, 0, 0, 1e7), pts: p };
    })
    .filter(Boolean);
  o.zones = arr(d.zones)
    .map((z, i) => {
      if (!isObj(z)) return null;
      const p = pts(z.pts);
      if (p.length < 3) return null;
      return {
        id: String(id(z.id) ?? `z${i}`),
        kind: z.kind === "main" ? "main" : "side",
        name: str(z.name, `Obszar ${i + 1}`, 300),
        color: color(z.color, "#f472b6"),
        pts: p,
        area: num(z.area, null, 0, 1e13),
      };
    })
    .filter(Boolean);
  if (d.overlays !== undefined) o.overlays = arr(d.overlays).map(overlay).filter(Boolean);
  if (isObj(d.perim)) {
    const pm = d.perim;
    o.perim = {
      tpl: String(id(pm.tpl) ?? ""),
      zone: String(id(pm.zone) ?? ""),
      overlap: String(num(pm.overlap, 0, -90, 80)),
      mode: pm.mode === "fewer" ? "fewer" : "overlap",
    };
  }
  return o;
}

/**
 * ADV2-D1/D7 (R8): pola czysto WIDOKOWE stanu designera — kadr mapy (`center`, `zoom`), podkład (`base`) i zwinięcia
 * listy kamer (`camNoneCollapsed`, `camGroups[].collapsed`). Nie są treścią projektu: nie wchodzą do znacznika
 * wersji (`dataVersion`), nie wyzwalają zapisu i nie powodują konfliktu. Designer ma lustrzaną listę (`srvKey`).
 */
export const VIEW_KEYS = ["center", "zoom", "base", "camNoneCollapsed"] as const;

/** Stan bez pól widokowych (kopia płytka; wejście nie-obiekt → `{}`). */
export function projectContent(state: unknown): Json {
  if (!isObj(state)) return {};
  const o: Json = { ...state };
  for (const k of VIEW_KEYS) delete o[k];
  if (Array.isArray(o.camGroups)) {
    o.camGroups = o.camGroups.map((g) => {
      if (!isObj(g)) return g;
      const { collapsed: _c, ...rest } = g;
      return rest;
    });
  }
  return o;
}

/** Klucz treści zapisanego stanu (kolumna `data`); nieprawidłowy JSON → surowy tekst (wtedy każda zmiana to zmiana). */
export function projectContentKey(dataJson: string | null | undefined): string {
  const raw = dataJson ?? "";
  if (!raw.trim()) return JSON.stringify({});
  try {
    const v = JSON.parse(raw);
    return isObj(v) ? JSON.stringify(projectContent(v)) : raw;
  } catch {
    return raw;
  }
}

/** Stan z JSON-a (string) → znormalizowany JSON-string; nieprawidłowy JSON → null. */
export function sanitizeProjectStateJson(json: string): string | null {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  return JSON.stringify(sanitizeProjectState(v));
}
