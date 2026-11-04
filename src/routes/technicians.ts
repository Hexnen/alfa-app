import { Hono, type Context } from "hono";
import { db, schema } from "../db/index.js";
import { eq, asc, inArray } from "drizzle-orm";
import type { ApiResponse } from "../types/index.js";
import type { NewTechnician, Technician, User } from "../db/schema.js";
import {
  geocode,
  isGeoError,
  reverseDetails,
  reverseDetailsCached,
  travelManyToOne,
  type TravelLeg,
} from "../lib/geo.js";
import { clientIp, createRateLimiter } from "../lib/rate-limit.js";
import {
  parseRegions,
  regionsFromDb,
  voivodeshipFromDisplay,
  voivodeshipFromState,
} from "../lib/voivodeships.js";

const app = new Hono();

/** Wiersz z bazy → kształt API: `regions` jako tablica kodów zamiast JSON-a. */
function serialize<T extends Technician>(row: T): Omit<T, "regions"> & { regions: string[] } {
  return { ...row, regions: regionsFromDb(row.regions) };
}

type AreaFields = Pick<NewTechnician, "baseKind" | "baseLabel" | "baseLat" | "baseLng" | "regions">;

const BASE_KEYS = ["baseKind", "baseLabel", "baseLat", "baseLng"] as const;

/**
 * Liczba dziesiętna w tekście: „50.5”, „-20,25”, „ 50 ” (bez szesnastkowych, wykładników, pustych).
 * Przecinek z DOKŁADNIE trzema cyframi („1,000”, „50,870”) jest niejednoznaczny — tak samo
 * wygląda separator tysięcy — więc odrzucamy go zamiast zgadywać (BUGHUNT-2026-11-E, E7).
 * Kropka zawsze jednoznaczna. Front i tak wysyła liczby w JSON-ie, tekst wpisuje tylko API.
 */
const DECIMAL_RE = /^[+-]?\d+(?:\.\d+|,(?!\d{3}$)\d+)?$/;

/**
 * Współrzędna z body/query. `undefined`/`null`/`""` = nie podano. Tekst musi być
 * zwykłą liczbą dziesiętną — `Number()` przepuszczał spacje jako 0 i „0x32” jako 50
 * (BUGHUNT-2026-11-C, C7).
 */
export function optNumber(v: unknown): number | null | "bad" {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : "bad";
  if (typeof v !== "string") return "bad";
  const t = v.trim();
  if (!DECIMAL_RE.test(t)) return "bad";
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) ? n : "bad";
}

/**
 * Obszar działania (docs/TECHNICY-ZAKRES.md). Pola pominięte w body zostają
 * bez zmian (PUT ze starego klienta nie kasuje zakresu): baza liczy się jako
 * podana, gdy w body jest którykolwiek z `base*`, regiony — gdy jest `regions`.
 */
function parseArea(body: Record<string, unknown>): { data?: Partial<AreaFields>; error?: string } {
  const out: Partial<AreaFields> = {};

  if (BASE_KEYS.some((k) => k in body)) {
    // Bazę zapisujemy w całości: samo `baseLabel`/`baseLat` bez `baseKind` dawniej
    // po cichu kasowało bazę (C6). Brak bazy = jawne `baseKind: null`.
    if (!("baseKind" in body)) {
      return { error: "Zmiana bazy wymaga pola baseKind (city, pin albo null)" };
    }
    const kind = body.baseKind;
    if (kind === null || kind === undefined || kind === "") {
      out.baseKind = null;
      out.baseLabel = null;
      out.baseLat = null;
      out.baseLng = null;
    } else if (kind !== "city" && kind !== "pin") {
      return { error: "Nieprawidłowy rodzaj bazy (miasto albo pinezka)" };
    } else {
      const lat = optNumber(body.baseLat);
      const lng = optNumber(body.baseLng);
      if (lat === null || lng === null) return { error: "Baza wymaga współrzędnych" };
      if (lat === "bad" || lat < -90 || lat > 90) return { error: "Nieprawidłowa szerokość geograficzna bazy" };
      if (lng === "bad" || lng < -180 || lng > 180) return { error: "Nieprawidłowa długość geograficzna bazy" };
      const label = typeof body.baseLabel === "string" ? body.baseLabel.trim().slice(0, 300) : "";
      out.baseKind = kind;
      out.baseLabel = label || null;
      out.baseLat = lat;
      out.baseLng = lng;
    }
  }

  if ("regions" in body) {
    const r = parseRegions(body.regions);
    if ("error" in r) return { error: r.error };
    out.regions = JSON.stringify(r.regions);
  }

  return { data: out };
}

function parseBody(body: Record<string, unknown>): {
  data?: Partial<NewTechnician>;
  error?: string;
} {
  const firstName =
    typeof body.firstName === "string" ? body.firstName.trim() : "";
  const lastName =
    typeof body.lastName === "string" ? body.lastName.trim() : "";
  if (!lastName) return { error: "Nazwisko jest wymagane" };
  const type = body.type === "external" ? "external" : "internal";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (email && !email.includes("@")) {
    return { error: "Nieprawidłowy adres e-mail" };
  }
  const company = typeof body.company === "string" ? body.company.trim() : "";
  const nip =
    typeof body.nip === "string" ? body.nip.replace(/[\s-]/g, "") : "";
  // Cennik technika: null / brak = korzysta z cennika głównego.
  let priceListId: number | null = null;
  if (body.priceListId !== undefined && body.priceListId !== null && body.priceListId !== "") {
    const n = Number(body.priceListId);
    if (!Number.isInteger(n) || n <= 0) {
      return { error: "Nieprawidłowy cennik" };
    }
    priceListId = n;
  }
  // Ten sam człowiek w kartotece kadrowej (null = technik spoza listy płac,
  // np. podwykonawca na własnej działalności). Wolno tylko dodatnie id wiersza.
  let employeeId: number | null = null;
  if (
    body.employeeId !== undefined &&
    body.employeeId !== null &&
    body.employeeId !== ""
  ) {
    const n = Number(body.employeeId);
    if (!Number.isInteger(n) || n <= 0) {
      return { error: "Nieprawidłowy pracownik kadr" };
    }
    employeeId = n;
  }
  const area = parseArea(body);
  if (area.error || !area.data) return { error: area.error };
  return {
    data: {
      ...area.data,
      firstName,
      lastName,
      priceListId,
      employeeId,
      phone: typeof body.phone === "string" ? body.phone : "",
      email,
      company,
      nip,
      type,
      notes: typeof body.notes === "string" ? body.notes : "",
      // Brak pola = bez zmiany (POST bierze domyślne true z kolumny; PUT nie reaktywuje archiwalnego).
      ...(body.active === undefined ? {} : { active: Boolean(body.active) }),
    },
  };
}

/** Czy wskazany cennik istnieje (null = cennik główny, zawsze OK). */
async function priceListOk(id: number | null | undefined): Promise<boolean> {
  if (!id) return true;
  const rows = await db
    .select({ id: schema.priceLists.id })
    .from(schema.priceLists)
    .where(eq(schema.priceLists.id, id))
    .limit(1);
  return rows.length > 0;
}

/** Czy wskazany pracownik kadr istnieje (null = brak powiązania, zawsze OK). */
async function employeeOk(id: number | null | undefined): Promise<boolean> {
  if (!id) return true;
  const rows = await db
    .select({ id: schema.hrEmployees.id })
    .from(schema.hrEmployees)
    .where(eq(schema.hrEmployees.id, id))
    .limit(1);
  return rows.length > 0;
}

// Lista techników (domyślnie wszyscy; ?active=true tylko aktywni)
app.get("/", async (c) => {
  const onlyActive = c.req.query("active") === "true";

  const rows = await db
    .select({
      technician: schema.technicians,
      // Nazwisko z kadr doklejamy od razu — lista pokazuje, kto jest na liście
      // płac, bez osobnego żądania do modułu Kadry.
      employeeName: schema.hrEmployees.fullName,
    })
    .from(schema.technicians)
    .leftJoin(
      schema.hrEmployees,
      eq(schema.technicians.employeeId, schema.hrEmployees.id),
    )
    .orderBy(asc(schema.technicians.type), asc(schema.technicians.lastName));

  const data = rows
    .filter((r) => !onlyActive || r.technician.active)
    .map((r) => ({ ...serialize(r.technician), employeeName: r.employeeName ?? null }));

  return c.json({ success: true, data });
});

/** Człon `display_name`, od którego zaczyna się administracja (gmina, powiat, województwo, kod, kraj). */
const ADMIN_PART_RE = /^(gmina|powiat|województwo|polska$|\d{2}-\d{3}$)/i;
/**
 * Numer domu jako pierwszy człon adresu z Nominatima: „12”, „12A”, „12 A”, „12/3”, „12-14”,
 * „12–14” (półpauza), „12;14” (OSM `addr:housenumber` bywa listą) — E8. „1 Maja” nie pasuje.
 */
const HOUSE_NO_RE = /^\d+\s?[a-z]?(?:\s*[/\-–—;]\s*\d+\s?[a-z]?)*$/i;
/** Gmina/powiat zaraz po numerze domu = dom bez ulicy i bez miejscowości w nazwie. */
const GMINA_PART_RE = /^(gmina|powiat)\s/i;

/**
 * Etykieta bazy z `display_name`. Dla miejscowości („Kielce, powiat …”) to pierwszy
 * człon. Dla adresu Nominatim zaczyna od numeru domu („12, Sienkiewicza, Śródmieście,
 * Kielce, województwo …”) — wtedy „Sienkiewicza 12, Kielce” (C4), a nie „12”.
 */
export function baseLabelFromDisplay(display: string, fallback: string): string {
  const parts = display.split(",").map((p) => p.trim()).filter(Boolean);
  const first = parts[0];
  if (!first) return fallback;
  if (!HOUSE_NO_RE.test(first)) return first;
  // Sam numer domu nic nie mówi („12”): bez dalszych członów — to, czego szukano;
  // tuż po nim gmina/powiat (dom bez ulicy) — „12, gmina Morawica”; kraj/kod — fallback (E8).
  if (parts.length < 2) return fallback;
  if (ADMIN_PART_RE.test(parts[1])) return GMINA_PART_RE.test(parts[1]) ? `${first}, ${parts[1]}` : fallback;
  const street = `${parts[1]} ${first}`;
  const adminAt = parts.findIndex((p, i) => i >= 2 && ADMIN_PART_RE.test(p));
  const city = adminAt > 2 ? parts[adminAt - 1] : adminAt === -1 && parts.length > 2 ? parts[parts.length - 1] : null;
  return city && city !== parts[1] ? `${street}, ${city}` : street;
}

/* --------------------------- geokoder: limity (C3) --------------------------- */

/**
 * `/geocode` i `/reverse` wychodzą do Nominatim przez WSPÓLNĄ kolejkę 1 req/s
 * (`throttled` w geo.ts — dystanse kalendarza, mini-mapy linków, OSRM). Żeby ten
 * formularz nie zapchał jej reszcie aplikacji:
 *  - trafienia w cache (`geo_cache`, cache pudeł, punkt poza Polską) odpowiadają OD RAZU —
 *    bez slotu, bez limitu i bez 429; limity dotyczą tylko zapytań, które idą do sieci (E1),
 *  - najwyżej GEO_MAX_IN_FLIGHT zapytań sieciowych tych tras naraz w całym procesie (reszta
 *    429 „zajęty”) — sprawdzane PRZED limitem per użytkownik, więc odbicie „zajęty” nie
 *    zjada limitu (E3),
 *  - limit per użytkownik (człowiek w formularzu robi kilka zapytań na minutę),
 *  - pudła geokodera zapamiętane w pamięci na krótko (pudło = do 3 wariantów zapytania),
 *  - reverse daleko poza Polską nie idzie do sieci (etykieta = współrzędne we froncie).
 */
export const GEO_LIMIT_PER_MIN = 30;
export const GEO_MAX_IN_FLIGHT = 2;
const GEO_MISS_TTL_MS = 10 * 60_000;
const GEO_MISS_MAX = 500;

const geoLimiter = createRateLimiter({ limit: GEO_LIMIT_PER_MIN, windowMs: 60_000, maxKeys: 2000 });
const geoMisses = new Map<string, number>();
let geoInFlight = 0;

/** Reset liczników (testy). */
export function resetTechnicianGeoLimits(): void {
  geoLimiter.reset();
  geoMisses.clear();
  geoInFlight = 0;
}

const missKey = (q: string) => q.trim().replace(/\s+/g, " ").toLowerCase();

function missCached(q: string): boolean {
  const k = missKey(q);
  const until = geoMisses.get(k);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  geoMisses.delete(k);
  return false;
}

function rememberMiss(q: string): void {
  const k = missKey(q);
  geoMisses.delete(k);
  if (geoMisses.size >= GEO_MISS_MAX) {
    const oldest = geoMisses.keys().next();
    if (!oldest.done) geoMisses.delete(oldest.value);
  }
  geoMisses.set(k, Date.now() + GEO_MISS_TTL_MS);
}

/** Szeroka ramka wokół Polski — poza nią reverse nie ma po co pytać Nominatim. */
function nearPoland(lat: number, lng: number): boolean {
  return lat >= 48.5 && lat <= 55.5 && lng >= 13.5 && lng <= 24.7;
}

function geoUserKey(c: Context): string {
  const user = c.get("user") as User | undefined;
  return user?.id != null ? `u:${user.id}` : `ip:${clientIp(c)}`;
}

/**
 * Bramka przed wywołaniem SIECIOWYM (cache sprawdza trasa wcześniej): najpierw globalny
 * sufit równoległych — odbicie „zajęty” niczego nie liczy (E3) — potem limit per
 * użytkownik. `null` = można działać.
 */
function geoGate(c: Context): Response | null {
  if (geoInFlight >= GEO_MAX_IN_FLIGHT) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Geokoder jest zajęty — spróbuj za chwilę" },
      429
    );
  }
  if (!geoLimiter.check(geoUserKey(c))) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Za dużo zapytań do geokodera — spróbuj za minutę" },
      429
    );
  }
  return null;
}

async function withGeoSlot<T>(fn: () => Promise<T>): Promise<T> {
  geoInFlight++;
  try {
    return await fn();
  } finally {
    geoInFlight = Math.max(0, geoInFlight - 1);
  }
}

// Geokodowanie miasta bazy: ?q=Kielce → { label, lat, lng, voivodeship }
// Trasy stałe PRZED "/:id" (tu i tak tylko PUT/DELETE mają parametr).
app.get("/geocode", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (!q) return c.json<ApiResponse<null>>({ success: false, error: "Podaj nazwę miejscowości" }, 400);
  if (q.length > 200) return c.json<ApiResponse<null>>({ success: false, error: "Za długie zapytanie" }, 400);

  const respondHit = (hit: { lat: number; lng: number; display: string }, voivodeship: string | null) =>
    c.json({
      success: true,
      data: { label: baseLabelFromDisplay(hit.display, q), lat: hit.lat, lng: hit.lng, voivodeship },
    });

  // E1: komplet z cache (`geo:` + województwo z display albo z `rev:`) — bez slotu i limitu.
  const cached = await geocode(q, { cacheOnly: true });
  if (!isGeoError(cached)) {
    const fromDisplay = voivodeshipFromDisplay(cached.display);
    if (fromDisplay) return respondHit(cached, fromDisplay);
    const rev = reverseDetailsCached({ lat: cached.lat, lng: cached.lng }, { requireState: true });
    if (rev) return respondHit(cached, voivodeshipFromState(rev.state));
  }
  if (missCached(q)) {
    return c.json<ApiResponse<null>>({ success: false, error: `Nie znaleziono adresu „${q}”` }, 404);
  }

  const gate = geoGate(c);
  if (gate) return gate;

  return withGeoSlot(async () => {
    // `rejectMalformed`: 200 z `{error}` to awaria Nominatima (502), nie pudło do cache (E6).
    const hit = await geocode(q, { rejectMalformed: true });
    if (isGeoError(hit)) {
      const notFound = hit.error.startsWith("Nie znaleziono");
      if (notFound) rememberMiss(q);
      return c.json<ApiResponse<null>>({ success: false, error: hit.error }, notFound ? 404 : 502);
    }
    // Województwo zwykle siedzi w `display_name` („…, województwo świętokrzyskie, Polska”);
    // gdy nie — reverse spod punktu (cache `rev:`), brak sieci = null, nie błąd.
    let voivodeship = voivodeshipFromDisplay(hit.display);
    if (!voivodeship) {
      const rev = await reverseDetails({ lat: hit.lat, lng: hit.lng }, { requireState: true });
      voivodeship = voivodeshipFromState(rev.state);
    }
    return respondHit(hit, voivodeship);
  });
});

// Adres spod pinezki bazy: ?lat&lng → { label, voivodeship }
app.get("/reverse", async (c) => {
  const lat = optNumber(c.req.query("lat"));
  const lng = optNumber(c.req.query("lng"));
  if (lat === null || lat === "bad" || lat < -90 || lat > 90 || lng === null || lng === "bad" || lng < -180 || lng > 180) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowe współrzędne" }, 400);
  }
  // Ocean, Sydney, (0,0): województwa i tak nie będzie, a każdy nowy punkt to
  // osobne zapytanie do Nominatim i nowy wiersz cache — nie pytamy.
  if (!nearPoland(lat, lng)) return c.json({ success: true, data: { label: null, voivodeship: null } });
  // E1: trafienie w `rev:` bez slotu i limitu.
  const cachedRev = reverseDetailsCached({ lat, lng }, { requireState: true });
  if (cachedRev) {
    return c.json({ success: true, data: { label: cachedRev.display, voivodeship: voivodeshipFromState(cachedRev.state) } });
  }
  const gate = geoGate(c);
  if (gate) return gate;
  return withGeoSlot(async () => {
    const rev = await reverseDetails({ lat, lng }, { requireState: true });
    return c.json({
      success: true,
      data: { label: rev.display, voivodeship: voivodeshipFromState(rev.state) },
    });
  });
});

/* ------------------------ czas dojazdu baza → obiekt ------------------------ */

/**
 * `GET /technicians/travel?lat&lng[&ids=1,2,3]` → `{ data: [{ technicianId, minutes, km,
 * source }], pending }` (docs/TECHNICY-ZAKRES.md, „Etap 3”). GET, a nie POST: to odczyt
 * — z samym `technical/kalendarz: view` (jak lista techników) POST odbiłby się od
 * `writeTabs` w `tabPermissionGuard`.
 *
 *  - bez `ids` — wszyscy aktywni; technicy bez bazy pomijani;
 *  - komplet w krótkim cache (`ttravel:`) → odpowiedź bez sieci i bez limitu;
 *  - inaczej limit i sufit równoległych jak `/geocode`, potem OSRM Table w budżecie
 *    czasu: po jego upływie wracają szacunki (`source: "straight"`) z `pending: true`,
 *    a liczenie kończy się w tle i zapisuje cache (front pyta ponownie);
 *  - OSRM nie odpowiedział / nie zna trasy → szacunek z linii prostej (~50 km/h), `pending: false`.
 * Nie dotyka `/company/travel` ani par `route:` (z nich liczą się rozliczenia).
 */
export const TRAVEL_MAX_TECHNICIANS = 200;
let travelBudgetMs = 4000;
/** Budżet czasu na OSRM (testy). */
export function setTravelBudgetMs(ms: number): void {
  travelBudgetMs = ms;
}

app.get("/travel", async (c) => {
  const lat = optNumber(c.req.query("lat"));
  const lng = optNumber(c.req.query("lng"));
  if (lat === null || lat === "bad" || lat < -90 || lat > 90 || lng === null || lng === "bad" || lng < -180 || lng > 180) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowe współrzędne" }, 400);
  }
  const idsRaw = (c.req.query("ids") ?? "").trim();
  let ids: number[] | null = null;
  if (idsRaw) {
    const parts = idsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.some((s) => !/^\d+$/.test(s))) {
      return c.json<ApiResponse<null>>({ success: false, error: "Nieprawidłowa lista techników" }, 400);
    }
    ids = [...new Set(parts.map(Number))].filter((n) => n > 0);
    if (ids.length > TRAVEL_MAX_TECHNICIANS) {
      return c.json<ApiResponse<null>>({ success: false, error: "Za dużo techników w jednym zapytaniu" }, 400);
    }
    if (ids.length === 0) return c.json({ success: true, data: [], pending: false });
  }

  const rows = db
    .select({ id: schema.technicians.id, baseLat: schema.technicians.baseLat, baseLng: schema.technicians.baseLng })
    .from(schema.technicians)
    .where(ids ? inArray(schema.technicians.id, ids) : eq(schema.technicians.active, true))
    .all()
    .filter(
      (r): r is { id: number; baseLat: number; baseLng: number } =>
        typeof r.baseLat === "number" && Number.isFinite(r.baseLat) && typeof r.baseLng === "number" && Number.isFinite(r.baseLng)
    )
    .slice(0, TRAVEL_MAX_TECHNICIANS);
  if (rows.length === 0) return c.json({ success: true, data: [], pending: false });

  const target = { lat, lng };
  const sources = rows.map((r) => ({ lat: r.baseLat, lng: r.baseLng }));
  const respond = (legs: TravelLeg[], pending: boolean) =>
    c.json({
      success: true,
      data: rows.map((r, i) => ({ technicianId: r.id, minutes: legs[i].minutes, km: legs[i].km, source: legs[i].source })),
      pending,
    });

  const cached = await travelManyToOne(sources, target, { cacheOnly: true });
  if (cached.missing === 0) return respond(cached.legs, false);

  const gate = geoGate(c);
  if (gate) return gate;
  const work = withGeoSlot(() => travelManyToOne(sources, target));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), travelBudgetMs);
  });
  const res = await Promise.race([work, timeout]);
  clearTimeout(timer);
  if (!res) {
    work.catch(() => undefined); // dokończy się w tle i zapisze cache
    return respond(cached.legs, true);
  }
  return respond(res.legs, false);
});

// Nowy technik
app.post("/", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const { data, error } = parseBody(body);
  if (error || !data) {
    return c.json<ApiResponse<null>>({ success: false, error }, 400);
  }

  if (!(await priceListOk(data.priceListId))) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie znaleziono cennika" },
      404
    );
  }

  if (!(await employeeOk(data.employeeId))) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie znaleziono pracownika w kadrach" },
      404
    );
  }

  const result = await db
    .insert(schema.technicians)
    .values(data as NewTechnician)
    .returning();

  return c.json(
    { success: true, data: serialize(result[0]), message: "Technik dodany" },
    201
  );
});

// Edycja technika
app.put("/:id", async (c) => {
  const id = parseInt(c.req.param("id"));
  const existing = await db
    .select()
    .from(schema.technicians)
    .where(eq(schema.technicians.id, id))
    .limit(1);

  if (existing.length === 0) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie znaleziono technika" },
      404
    );
  }

  const body = await c.req.json<Record<string, unknown>>();
  const { data, error } = parseBody(body);
  if (error || !data) {
    return c.json<ApiResponse<null>>({ success: false, error }, 400);
  }

  if (!(await priceListOk(data.priceListId))) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie znaleziono cennika" },
      404
    );
  }

  if (!(await employeeOk(data.employeeId))) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie znaleziono pracownika w kadrach" },
      404
    );
  }

  const result = await db
    .update(schema.technicians)
    .set({ ...data, updatedAt: new Date().toISOString() })
    .where(eq(schema.technicians.id, id))
    .returning();

  return c.json({
    success: true,
    data: serialize(result[0]),
    message: "Technik zaktualizowany",
  });
});

// Usunięcie technika
app.delete("/:id", async (c) => {
  const id = parseInt(c.req.param("id"));
  const existing = await db
    .select()
    .from(schema.technicians)
    .where(eq(schema.technicians.id, id))
    .limit(1);

  if (existing.length === 0) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie znaleziono technika" },
      404
    );
  }

  await db.delete(schema.technicians).where(eq(schema.technicians.id, id));

  return c.json<ApiResponse<null>>({ success: true, message: "Technik usunięty" });
});

export default app;
