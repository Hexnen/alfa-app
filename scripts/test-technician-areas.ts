/**
 * Technicy — baza i zakres obszaru (docs/TECHNICY-ZAKRES.md, migracja 0122).
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-technician-areas.ts
 *
 * Sieci nie ma: Nominatim (search + reverse) idzie przez wstrzyknięty `setGeoFetch`.
 * Zapytania i współrzędne są wymyślone („nieokrągłe”), żeby nie trafić w `geo_cache`
 * skopiowanej bazy.
 *
 * Co jest tu pilnowane:
 *   • `voivodeshipFromState` / `voivodeshipFromDisplay` / `parseRegions` (16 kodów,
 *     duplikaty zdejmowane, nieznany kod → błąd),
 *   • POST/PUT/GET zwracają `baseKind/baseLabel/baseLat/baseLng/regions[]`,
 *   • walidacja: baza bez współrzędnych, lat/lng poza zakresem, zły rodzaj → 400,
 *   • brak bazy (`baseKind: null`) zeruje wszystkie base_*,
 *   • PUT bez pól obszaru (stary klient) NIE kasuje bazy ani regionów,
 *   • `/geocode`: województwo z `display_name`, awaryjnie z reverse (`state`); 404 przy pudle,
 *   • `/reverse`: etykieta + województwo, cache `rev:` (drugie wywołanie bez sieci),
 *     stary wpis cache bez `state` jest uzupełniany,
 *   • uprawnienia: `technical/kalendarz: view` czyta geocode, ale nie zapisuje technika,
 *   • poprawki BUGHUNT-2026-11-C: C1/C2/C5 (kontroler formularza `area-controller.ts`:
 *     kolejność odpowiedzi, `touched` w chwili odpowiedzi, czyszczenie auto-województwa),
 *     C3 (limit per użytkownik, sufit równoległych, cache pudeł, reverse poza PL bez sieci),
 *     C4 (etykieta adresu), C6 (częściowa baza → 400), C7 (ścisłe liczby),
 *   • poprawki BUGHUNT-2026-11-E: E1 (cache przed sufitem — /geocode, /reverse, /travel),
 *     E2 (ponowienie po 429 + komunikat), E3 („zajęty” nie zjada limitu), E4 (nowsze
 *     wyszukiwanie wygrywa, pole nie nadpisane), E5 (ostrzeżenie przed zapisem), E6 (200
 *     z `{error}` nie trafia do cache pudeł), E7 („1,000”), E8 (etykiety numerów domów).
 *
 * Sprząta po sobie (technicy, konta, wpisy geo_cache testu), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { inArray, like, sql } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import technicianRoutes, {
  GEO_LIMIT_PER_MIN,
  GEO_MAX_IN_FLIGHT,
  baseLabelFromDisplay,
  optNumber,
  resetTechnicianGeoLimits,
  setTravelBudgetMs,
} from "../src/routes/technicians.js";
import {
  GEO_RETRIES,
  PIN_LABEL_FAILED,
  createAreaController,
  pendingBaseWarning,
  type AreaPatch,
} from "../frontend/src/components/technicians/area-controller.js";
import {
  TRAVEL_FALLBACK_KMH,
  geoCacheKey,
  geoCacheSet,
  haversineKm,
  reverseCacheKey,
  setGeoFetch,
  travelCacheKey,
} from "../src/lib/geo.js";
import {
  VOIVODESHIPS,
  parseRegions,
  voivodeshipFromDisplay,
  voivodeshipFromState,
} from "../src/lib/voivodeships.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (!cond) failures++;
}

if (!process.env.ALFA_DB_PATH) {
  console.error("Uruchom przez scripts/test-on-copy.ts — test pisze do bazy.");
  process.exit(1);
}

const PREFIX = "__TECH_AREA_TEST__";
const Q_CITY = "Kielcewo Testowe 7731";
const Q_NOSTATE = "Wieś Bez Województwa 7731";
const Q_MISS = "Nieistniejące Miasto 7731";
const Q_ADDR = "Sienkiewicza 12, Kielcewo Testowe 7731";
const Q_MISS_UL = "ul. Brak 1, 00-001 Nigdzie 7731";
const Q_SLOW = "Wolne Miasto 7731";
const Q_HOLD = "Trzymające Miasto 7731"; // E1/E3: długo trzyma slot
const Q_ERR = "Kapryśne Miasto 7731"; // E6: najpierw 200 {error}, potem zdrowo
const Q_NET = "Sieciowe Miasto 7731"; // E3: pudła, każde zapytanie inne
let errMode = true;
const PT_CITY = { lat: 50.871234, lng: 20.631234 };
const PT_NOSTATE = { lat: 51.111234, lng: 17.031234 };
const PT_PIN = { lat: 50.261234, lng: 19.021234 };
const PT_OLD = { lat: 53.431234, lng: 14.551234 };
// Etap 3 — dojazd techników (OSRM Table mockowany). Cele „nieokrągłe”, każdy scenariusz własny.
const TR_BASE_A = { lat: 50.871777, lng: 20.631777 }; // ~Kielce
const TR_BASE_B = { lat: 52.231777, lng: 21.011777 }; // ~Warszawa
const TRAVEL_TARGETS = [
  { lat: 51.401777, lng: 21.151777 }, // 0: OSRM OK
  { lat: 51.411777, lng: 21.161777 }, // 1: OSRM błąd
  { lat: 51.421777, lng: 21.171777 }, // 2: OSRM wolny (budżet)
  { lat: 51.431777, lng: 21.181777 }, // 3: null w macierzy
  { lat: 51.441777, lng: 21.191777 }, // 4: wspólna baza (dedup)
  { lat: 51.451777, lng: 21.201777 }, // 5: uprawnienia
  ...Array.from({ length: 40 }, (_, i) => ({ lat: 49.5 + i * 0.01 + 0.001777, lng: 22.001777 })), // limit
];
type OsrmMode = "ok" | "fail" | "slow" | "null-first";
let osrmMode: OsrmMode = "ok";
const testCacheKeys = [
  geoCacheKey(Q_CITY),
  geoCacheKey(Q_NOSTATE),
  geoCacheKey(Q_MISS),
  geoCacheKey(Q_ADDR),
  geoCacheKey(Q_MISS_UL),
  geoCacheKey(Q_ERR),
  ...[1, 2, 3, 4].map((i) => geoCacheKey(`${Q_SLOW} ${i}`)),
  ...[PT_CITY, PT_NOSTATE, PT_PIN, PT_OLD].map(reverseCacheKey),
];

function cleanup() {
  db.delete(schema.technicians).where(like(schema.technicians.lastName, `${PREFIX}%`)).run();
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();
  db.delete(schema.geoCache).where(inArray(schema.geoCache.key, testCacheKeys)).run();
  for (const p of TRAVEL_TARGETS) {
    db.delete(schema.geoCache).where(like(schema.geoCache.key, `ttravel:%|${p.lat.toFixed(5)},${p.lng.toFixed(5)}`)).run();
  }
}

// --- Mock Nominatima --------------------------------------------------------
const calls: string[] = [];
function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}
setGeoFetch(async (input) => {
  const url = String(input);
  calls.push(url);
  const u = new URL(url);
  if (u.pathname.endsWith("/search")) {
    const q = u.searchParams.get("q") ?? "";
    if (q === Q_CITY) {
      return json([{ lat: String(PT_CITY.lat), lon: String(PT_CITY.lng), display_name: "Kielcewo Testowe, powiat kielecki, województwo świętokrzyskie, Polska" }]);
    }
    if (q === Q_ADDR) {
      return json([{ lat: String(PT_CITY.lat), lon: String(PT_CITY.lng), display_name: "12, Sienkiewicza, Śródmieście, Kielcewo Testowe, województwo świętokrzyskie, 25-001, Polska" }]);
    }
    if (q.startsWith(Q_HOLD)) {
      await new Promise((r) => setTimeout(r, 1500));
      return json([]);
    }
    if (q === Q_ERR) {
      if (errMode) return json({ error: "Unable to geocode (temporary)" });
      return json([{ lat: String(PT_CITY.lat), lon: String(PT_CITY.lng), display_name: "Kapryśne Miasto, województwo świętokrzyskie, Polska" }]);
    }
    if (q.startsWith(Q_SLOW)) {
      await new Promise((r) => setTimeout(r, 300));
      return json([]);
    }
    if (q === Q_NOSTATE) {
      return json([{ lat: String(PT_NOSTATE.lat), lon: String(PT_NOSTATE.lng), display_name: "Wieś Bez Województwa, Polska" }]);
    }
    return json([]);
  }
  if (u.pathname.includes("/table/v1/driving/")) {
    const nSrc = (u.searchParams.get("sources") ?? "").split(";").filter(Boolean).length;
    if (osrmMode === "fail") return new Response("busy", { status: 503 });
    if (osrmMode === "slow") await new Promise((r) => setTimeout(r, 400));
    const rows = Array.from({ length: nSrc }, (_, i) => i);
    return json({
      code: "Ok",
      durations: rows.map((i) => [osrmMode === "null-first" && i === 0 ? null : 3900 + i * 600]),
      distances: rows.map((i) => [osrmMode === "null-first" && i === 0 ? null : 78000 + i * 1000]),
    });
  }
  if (u.pathname.endsWith("/reverse")) {
    const lat = Number(u.searchParams.get("lat"));
    const near = (p: { lat: number }) => Math.abs(p.lat - lat) < 1e-5;
    if (near(PT_NOSTATE)) return json({ display_name: "x", address: { village: "Wieś Bez Województwa", state: "województwo dolnośląskie" } });
    if (near(PT_PIN)) return json({ display_name: "x", address: { road: "Testowa", house_number: "3", city: "Katowice", state: "województwo śląskie" } });
    if (near(PT_OLD)) return json({ display_name: "x", address: { city: "Szczecin", state: "województwo zachodniopomorskie" } });
    return json({ display_name: "x", address: {} });
  }
  return new Response("?", { status: 404 });
});

cleanup();
resetTechnicianGeoLimits();

function makeUser(suffix: string, role: string, permissions: PermissionMap = {}): User {
  return db
    .insert(schema.users)
    .values({
      email: `${PREFIX}${suffix}@example.invalid`,
      passwordHash: "x",
      displayName: `${PREFIX}${suffix}`,
      role,
      permissions: JSON.stringify(permissions),
    })
    .returning()
    .get();
}

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/technicians", technicianRoutes);
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/technicians${path}`, {
      method,
      ...(body !== undefined
        ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
        : {}),
    });
    const j = (await res.json().catch(() => null)) as
      | { success?: boolean; data?: any; error?: string }
      | null;
    return { status: res.status, ...(j ?? {}) };
  };
}

try {
  // --- Lista i parsowanie --------------------------------------------------
  ok("16 województw", VOIVODESHIPS.length === 16 && new Set(VOIVODESHIPS).size === 16);
  ok("state → kod", voivodeshipFromState("województwo świętokrzyskie") === "świętokrzyskie");
  ok("state wielkie litery / spacje", voivodeshipFromState("Województwo  Kujawsko - Pomorskie") === "kujawsko-pomorskie");
  ok("goła nazwa", voivodeshipFromState("Łódzkie") === "łódzkie");
  ok("śmieci → null", voivodeshipFromState("Bavaria") === null && voivodeshipFromState(undefined) === null);
  ok(
    "display_name → kod",
    voivodeshipFromDisplay("Kielce, powiat kielecki, województwo świętokrzyskie, Polska") === "świętokrzyskie"
  );
  ok("display bez województwa → null", voivodeshipFromDisplay("Kielce, Polska") === null);
  const pr = parseRegions(["śląskie", "mazowieckie", "śląskie", "Województwo Opolskie"]);
  ok(
    "parseRegions: duplikaty zdjęte, kolejność listy",
    "regions" in pr && JSON.stringify(pr.regions) === JSON.stringify(["mazowieckie", "opolskie", "śląskie"]),
    pr
  );
  ok("parseRegions: nieznany kod → błąd", "error" in parseRegions(["mazowieckie", "bawaria"]));
  ok("parseRegions: nie-tablica → błąd", "error" in parseRegions("mazowieckie"));

  // --- CRUD z admina ------------------------------------------------------
  const admin = makeUser("admin", "admin");
  const call = clientFor(admin);

  const created = await call("POST", "", {
    lastName: `${PREFIX}Nowak`,
    firstName: "Jan",
    baseKind: "city",
    baseLabel: "Kielce",
    baseLat: PT_CITY.lat,
    baseLng: PT_CITY.lng,
    regions: ["świętokrzyskie", "małopolskie", "świętokrzyskie"],
  });
  ok("POST 201", created.status === 201, created);
  const t = created.data;
  ok(
    "POST zwraca pola obszaru",
    t?.baseKind === "city" &&
      t?.baseLabel === "Kielce" &&
      t?.baseLat === PT_CITY.lat &&
      t?.baseLng === PT_CITY.lng &&
      JSON.stringify(t?.regions) === JSON.stringify(["małopolskie", "świętokrzyskie"]),
    t
  );

  const plain = await call("POST", "", { lastName: `${PREFIX}Bezobszaru` });
  ok(
    "POST bez obszaru: null + []",
    plain.status === 201 && plain.data?.baseKind === null && plain.data?.baseLat === null && Array.isArray(plain.data?.regions) && plain.data.regions.length === 0,
    plain
  );

  const list = await call("GET", "");
  const mine = (list.data as any[] | undefined)?.find((r) => r.id === t?.id);
  ok("GET: regions jako tablica", Array.isArray(mine?.regions) && mine.regions.length === 2 && mine.baseKind === "city", mine);

  // Walidacja
  const bad = [
    { name: "baza bez współrzędnych", body: { lastName: `${PREFIX}X`, baseKind: "pin" } },
    { name: "lat > 90", body: { lastName: `${PREFIX}X`, baseKind: "pin", baseLat: 91, baseLng: 20 } },
    { name: "lng < -180", body: { lastName: `${PREFIX}X`, baseKind: "pin", baseLat: 50, baseLng: -181 } },
    { name: "lat tekst", body: { lastName: `${PREFIX}X`, baseKind: "pin", baseLat: "abc", baseLng: 20 } },
    { name: "zły rodzaj bazy", body: { lastName: `${PREFIX}X`, baseKind: "dom", baseLat: 50, baseLng: 20 } },
    { name: "nieznane województwo", body: { lastName: `${PREFIX}X`, regions: ["bawaria"] } },
  ];
  for (const b of bad) {
    const r = await call("POST", "", b.body);
    ok(`400: ${b.name}`, r.status === 400 && typeof r.error === "string", r);
  }

  // PUT bez pól obszaru — stary klient nie kasuje zakresu
  const keep = await call("PUT", `/${t.id}`, { lastName: `${PREFIX}Nowak`, firstName: "Janek" });
  ok(
    "PUT bez pól obszaru zachowuje bazę i regiony",
    keep.status === 200 && keep.data?.firstName === "Janek" && keep.data?.baseKind === "city" && keep.data?.regions?.length === 2,
    keep
  );

  // PUT: zmiana na pinezkę + nowe regiony
  const pin = await call("PUT", `/${t.id}`, {
    lastName: `${PREFIX}Nowak`,
    baseKind: "pin",
    baseLabel: "  Testowa 3, Katowice  ",
    baseLat: String(PT_PIN.lat),
    baseLng: PT_PIN.lng,
    regions: ["śląskie"],
  });
  ok(
    "PUT pinezka (lat jako tekst, etykieta przycięta)",
    pin.status === 200 &&
      pin.data?.baseKind === "pin" &&
      pin.data?.baseLabel === "Testowa 3, Katowice" &&
      pin.data?.baseLat === PT_PIN.lat &&
      JSON.stringify(pin.data?.regions) === JSON.stringify(["śląskie"]),
    pin
  );

  // PUT: brak bazy zeruje wszystkie base_*, nawet gdy przyszła etykieta
  const none = await call("PUT", `/${t.id}`, {
    lastName: `${PREFIX}Nowak`,
    baseKind: null,
    baseLabel: "śmieć",
    baseLat: 50,
    baseLng: 20,
    regions: [],
  });
  ok(
    "PUT baseKind=null zeruje bazę, regions=[]",
    none.status === 200 &&
      none.data?.baseKind === null &&
      none.data?.baseLabel === null &&
      none.data?.baseLat === null &&
      none.data?.baseLng === null &&
      Array.isArray(none.data?.regions) &&
      none.data.regions.length === 0,
    none
  );
  const raw = db.select().from(schema.technicians).where(inArray(schema.technicians.id, [t.id])).get();
  ok("w bazie regions = '[]'", raw?.regions === "[]", raw);

  // --- Geokoder -----------------------------------------------------------
  calls.length = 0;
  const g1 = await call("GET", `/geocode?q=${encodeURIComponent(Q_CITY)}`);
  ok(
    "geocode: label, lat/lng, województwo z display_name",
    g1.status === 200 &&
      g1.data?.label === "Kielcewo Testowe" &&
      g1.data?.lat === PT_CITY.lat &&
      g1.data?.lng === PT_CITY.lng &&
      g1.data?.voivodeship === "świętokrzyskie",
    g1
  );
  ok("geocode: bez reverse, gdy display ma województwo", calls.length === 1 && calls[0].includes("/search"), calls);

  calls.length = 0;
  const g1b = await call("GET", `/geocode?q=${encodeURIComponent(Q_CITY)}`);
  ok("geocode: drugi raz z cache (bez sieci)", g1b.status === 200 && calls.length === 0 && g1b.data?.voivodeship === "świętokrzyskie", { g1b, calls });

  calls.length = 0;
  const g2 = await call("GET", `/geocode?q=${encodeURIComponent(Q_NOSTATE)}`);
  ok(
    "geocode: województwo awaryjnie z reverse",
    g2.status === 200 && g2.data?.voivodeship === "dolnośląskie" && calls.some((u) => u.includes("/reverse")),
    { g2, calls }
  );

  const g3 = await call("GET", `/geocode?q=${encodeURIComponent(Q_MISS)}`);
  ok("geocode: pudło → 404", g3.status === 404 && g3.success === false, g3);
  const g4 = await call("GET", `/geocode?q=`);
  ok("geocode: puste q → 400", g4.status === 400, g4);

  // --- Reverse ------------------------------------------------------------
  calls.length = 0;
  const r1 = await call("GET", `/reverse?lat=${PT_PIN.lat}&lng=${PT_PIN.lng}`);
  ok(
    "reverse: etykieta + województwo",
    r1.status === 200 && r1.data?.label === "Testowa 3, Katowice" && r1.data?.voivodeship === "śląskie",
    r1
  );
  calls.length = 0;
  const r2 = await call("GET", `/reverse?lat=${PT_PIN.lat}&lng=${PT_PIN.lng}`);
  ok("reverse: drugi raz z cache `rev:`", r2.status === 200 && calls.length === 0 && r2.data?.voivodeship === "śląskie", { r2, calls });

  // Stary wpis cache (sprzed zmiany) — bez klucza `state` → uzupełnienie z sieci
  geoCacheSet(reverseCacheKey(PT_OLD), { display: "Stary wpis, Szczecin" });
  calls.length = 0;
  const r3 = await call("GET", `/reverse?lat=${PT_OLD.lat}&lng=${PT_OLD.lng}`);
  ok(
    "reverse: stary wpis bez state uzupełniony",
    r3.status === 200 && r3.data?.voivodeship === "zachodniopomorskie" && calls.length === 1,
    { r3, calls }
  );
  const r4 = await call("GET", `/reverse?lat=91&lng=20`);
  ok("reverse: lat poza zakresem → 400", r4.status === 400, r4);
  const r5 = await call("GET", `/reverse?lat=50`);
  ok("reverse: brak lng → 400", r5.status === 400, r5);


  // === Poprawki BUGHUNT-2026-11-C =========================================
  resetTechnicianGeoLimits();

  // --- C7: ścisłe liczby ----------------------------------------------------
  ok("C7 optNumber: ' ' / '\\t' / '0x32' / '1e2' → bad", [" ", "\t", "0x32", "1e2", "50.", "Infinity"].every((v) => optNumber(v) === "bad"));
  ok("C7 optNumber: '50,5' / ' -20.25 ' / 7 → liczba", optNumber("50,5") === 50.5 && optNumber(" -20.25 ") === -20.25 && optNumber(7) === 7);
  ok(
    "E7 optNumber: przecinek + 3 cyfry niejednoznaczny → bad; inne przecinki i kropka OK",
    ["1,000", "50,870", "-20,000"].every((v) => optNumber(v) === "bad") &&
      optNumber("50,8703") === 50.8703 && optNumber("50,87") === 50.87 && optNumber("1.000") === 1 && optNumber("50,1") === 50.1
  );
  {
    const r = await call("PUT", `/${t.id}`, { lastName: `${PREFIX}Nowak`, baseKind: "pin", baseLat: "1,000", baseLng: 20 });
    calls.length = 0;
    const rr = await call("GET", `/reverse?lat=1,000&lng=20`);
    ok("E7 PUT baseLat \"1,000\" → 400; /reverse?lat=1,000 → 400 bez sieci", r.status === 400 && rr.status === 400 && calls.length === 0, { r, rr });
  }
  for (const v of [" ", "\t", "0x32"]) {
    const r = await call("PUT", `/${t.id}`, { lastName: `${PREFIX}Nowak`, baseKind: "pin", baseLat: v, baseLng: 20 });
    ok(`C7 PUT baseLat=${JSON.stringify(v)} → 400`, r.status === 400, r);
  }
  for (const [lat, lng] of [["%20", "%20"], ["0x32", "0x14"], ["%09", "20"]]) {
    calls.length = 0;
    const r = await call("GET", `/reverse?lat=${lat}&lng=${lng}`);
    ok(`C7 reverse lat=${lat} lng=${lng} → 400 bez sieci`, r.status === 400 && calls.length === 0, { r, calls });
  }

  // --- C6: częściowa baza w PUT --------------------------------------------
  await call("PUT", `/${t.id}`, {
    lastName: `${PREFIX}Nowak`, baseKind: "city", baseLabel: "Kielce", baseLat: PT_CITY.lat, baseLng: PT_CITY.lng, regions: ["świętokrzyskie"],
  });
  for (const part of [{ baseLabel: "Kielce-centrum" }, { baseLat: 50.9 }]) {
    const r = await call("PUT", `/${t.id}`, { lastName: `${PREFIX}Nowak`, ...part });
    const row = db.select().from(schema.technicians).where(inArray(schema.technicians.id, [t.id])).get();
    ok(
      `C6 PUT ${JSON.stringify(part)} bez baseKind → 400, baza nietknięta`,
      r.status === 400 && row?.baseKind === "city" && row?.baseLabel === "Kielce" && row?.baseLat === PT_CITY.lat,
      { r, row }
    );
  }

  // --- C4: etykieta adresu --------------------------------------------------
  ok(
    "C4 baseLabelFromDisplay: adres → ulica+numer, miasto",
    baseLabelFromDisplay("12, Sienkiewicza, Śródmieście, Kielce, województwo świętokrzyskie, 25-001, Polska", "q") === "Sienkiewicza 12, Kielce" &&
      baseLabelFromDisplay("3A, Główna, Wola, gmina Lesznowola, powiat piaseczyński, województwo mazowieckie, Polska", "q") === "Główna 3A, Wola" &&
      baseLabelFromDisplay("Kielce, powiat kielecki, województwo świętokrzyskie, Polska", "q") === "Kielce" &&
      baseLabelFromDisplay("", "fallback") === "fallback"
  );
  {
    const L = (d: string) => baseLabelFromDisplay(d, "fb");
    const cases: [string, string][] = [
      ["12 A, Długa, Gdańsk, województwo pomorskie, Polska", "Długa 12 A, Gdańsk"],
      ["12–14, Długa, Gdańsk, województwo pomorskie, Polska", "Długa 12–14, Gdańsk"],
      ["12;14, Długa, Gdańsk, województwo pomorskie, Polska", "Długa 12;14, Gdańsk"],
      ["12a/3, Długa, Gdańsk, województwo pomorskie, Polska", "Długa 12a/3, Gdańsk"],
      ["12, gmina Morawica, powiat kielecki, województwo świętokrzyskie, Polska", "12, gmina Morawica"],
      ["12, Polska", "fb"],
      ["12", "fb"],
      ["1 Maja, Kielce, województwo świętokrzyskie, Polska", "1 Maja"],
      ["Bilcza 5, gmina Morawica, Polska", "Bilcza 5"],
    ];
    const bad = cases.filter(([d, exp]) => L(d) !== exp).map(([d, exp]) => ({ d, exp, got: L(d) }));
    ok("E8 baseLabelFromDisplay: „12 A”, „12–14”, „12;14”, dom bez ulicy, sam numer", bad.length === 0, bad);
  }
  const ga = await call("GET", `/geocode?q=${encodeURIComponent(Q_ADDR)}`);
  ok("C4 /geocode adresu → label „Sienkiewicza 12, Kielcewo Testowe”", ga.status === 200 && ga.data?.label === "Sienkiewicza 12, Kielcewo Testowe" && ga.data?.voivodeship === "świętokrzyskie", ga);

  // --- C3: cache pudeł, reverse poza PL, limity -----------------------------
  calls.length = 0;
  const m1 = await call("GET", `/geocode?q=${encodeURIComponent(Q_MISS_UL)}`);
  const firstCalls = calls.length;
  calls.length = 0;
  const m2 = await call("GET", `/geocode?q=${encodeURIComponent(Q_MISS_UL)}`);
  ok("C3 pudło: 404, drugi raz bez sieci (cache pudeł)", m1.status === 404 && m2.status === 404 && firstCalls === 3 && calls.length === 0, { m1, m2, firstCalls, calls: calls.length });

  calls.length = 0;
  const atl = await Promise.all([1, 2, 3].map((i) => call("GET", `/reverse?lat=45.${i}1234&lng=-30.51234`)));
  ok("C3 reverse poza Polską: 200, label null, zero sieci", atl.every((r) => r.status === 200 && r.data?.label === null && r.data?.voivodeship === null) && calls.length === 0, { atl, calls });

  resetTechnicianGeoLimits();
  const slow = await Promise.all([1, 2, 3, 4].map((i) => call("GET", `/geocode?q=${encodeURIComponent(`${Q_SLOW} ${i}`)}`)));
  const busy = slow.filter((r) => r.status === 429).length;
  ok(`C3 sufit równoległych: ${GEO_MAX_IN_FLIGHT} w toku, reszta 429`, busy === 4 - GEO_MAX_IN_FLIGHT && slow.filter((r) => r.status === 404).length === GEO_MAX_IN_FLIGHT, slow.map((r) => r.status));

  resetTechnicianGeoLimits();
  const limUser = makeUser("limit", "user", { "technical/kalendarz": "view" } as PermissionMap);
  const limCall = clientFor(limUser);
  let lastOk = 0;
  // Od E1 liczą się tylko zapytania sieciowe — każde inne (pudło, bez cache).
  for (let i = 0; i < GEO_LIMIT_PER_MIN; i++) {
    const r = await limCall("GET", `/geocode?q=${encodeURIComponent(`${Q_NET} lim ${i}`)}`);
    if (r.status === 404) lastOk++;
  }
  const over = await limCall("GET", `/reverse?lat=50.123457&lng=20.123457`);
  const other = await call("GET", `/geocode?q=${encodeURIComponent(`${Q_NET} inny`)}`);
  ok(
    `C3 limit ${GEO_LIMIT_PER_MIN}/min na użytkownika (geocode+reverse), inny użytkownik bez wpływu`,
    lastOk === GEO_LIMIT_PER_MIN && over.status === 429 && /Za dużo/.test(over.error ?? "") && other.status === 404,
    { lastOk, over, other: other.status }
  );
  // E1: wyczerpany limit nie blokuje trafień w cache (geo: / rev:)
  const limG = await limCall("GET", `/geocode?q=${encodeURIComponent(Q_CITY)}`);
  const limR = await limCall("GET", `/reverse?lat=${PT_PIN.lat}&lng=${PT_PIN.lng}`);
  ok("E1 trafienie w cache działa mimo wyczerpanego limitu (geocode + reverse)", limG.status === 200 && limG.data?.voivodeship === "świętokrzyskie" && limR.status === 200 && limR.data?.voivodeship === "śląskie", { limG, limR });
  resetTechnicianGeoLimits();

  // --- E1 / E3: sufit równoległych tylko dla sieci, „zajęty” nie liczy się do limitu ---
  {
    const primed = await call("GET", `/geocode?q=${encodeURIComponent(`${Q_NET} pudło`)}`); // → cache pudeł
    const holds = [1, 2].map((i) => call("GET", `/geocode?q=${encodeURIComponent(`${Q_HOLD} ${i}`)}`));
    await new Promise((r) => setTimeout(r, 100));
    calls.length = 0;
    const eG = await limCall("GET", `/geocode?q=${encodeURIComponent(Q_CITY)}`);
    const eNs = await limCall("GET", `/geocode?q=${encodeURIComponent(Q_NOSTATE)}`); // województwo z `rev:` w cache
    const eR = await limCall("GET", `/reverse?lat=${PT_PIN.lat}&lng=${PT_PIN.lng}`);
    const eAtl = await limCall("GET", `/reverse?lat=45.91234&lng=-30.51234`);
    const eMiss = await limCall("GET", `/geocode?q=${encodeURIComponent(`${Q_NET} pudło`)}`); // cache pudeł
    ok(
      "E1 przy zajętych slotach: cache geocode/reverse, poza PL i cache pudeł → odpowiedź bez 429 i bez sieci",
      eG.status === 200 && eNs.status === 200 && eNs.data?.voivodeship === "dolnośląskie" && eR.status === 200 && eAtl.status === 200 && eMiss.status === 404 && primed.status === 404 && calls.length === 0,
      { s: [eG.status, eNs.status, eR.status, eAtl.status, eMiss.status], calls }
    );
    const statuses: number[] = [];
    let busyMsg = "";
    for (let i = 0; i < 40; i++) {
      const r = await limCall("GET", `/geocode?q=${encodeURIComponent(`${Q_NET} busy ${i}`)}`);
      statuses.push(r.status);
      busyMsg = r.error ?? "";
    }
    ok("E1 zapytanie sieciowe przy zajętych slotach → 429 „zajęty”", statuses.every((x) => x === 429) && /zajęty/.test(busyMsg), statuses);
    await Promise.all(holds);
    const after = await limCall("GET", `/geocode?q=${encodeURIComponent(`${Q_NET} po`)}`);
    ok("E3 40 odbić „zajęty” nie zjadło limitu: po zwolnieniu slotów zapytanie przechodzi", after.status === 404, after);
    resetTechnicianGeoLimits();
  }

  // --- E6: 200 z `{error}` to awaria, nie pudło -------------------------------
  {
    errMode = true;
    calls.length = 0;
    const e1 = await call("GET", `/geocode?q=${encodeURIComponent(Q_ERR)}`);
    errMode = false;
    calls.length = 0;
    const e2 = await call("GET", `/geocode?q=${encodeURIComponent(Q_ERR)}`);
    ok(
      "E6 200 {error} → 502 (nie 404), bez zapamiętanego pudła: następne zapytanie idzie do sieci i trafia",
      e1.status === 502 && e2.status === 200 && e2.data?.voivodeship === "świętokrzyskie" && calls.length === 1,
      { e1, e2, calls }
    );
    resetTechnicianGeoLimits();
  }

  // --- C1 / C2 / C5: kontroler formularza ----------------------------------
  type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
  const deferred = <T,>(): Deferred<T> => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  type GeoHit = { label: string; lat: number; lng: number; voivodeship: string | null };
  type RevRes = { label: string | null; voivodeship: string | null } | null;
  function harness(
    initialTouched = false,
    pip: (lat: number) => string | null = (lat) => (lat > 54 ? "pomorskie" : lat > 50 ? "świętokrzyskie" : null),
    over: { reverse?: () => Promise<RevRes>; geocode?: (q: string) => Promise<GeoHit | null> } = {}
  ) {
    const st = {
      area: { baseKind: null, baseLabel: null, baseLat: null, baseLng: null, regions: [] as string[] } as Required<AreaPatch>,
      busy: false,
      touched: initialTouched,
      error: null as string | null,
      cityQuery: "",
      geo: new Map<string, Deferred<GeoHit | null>>(),
      rev: [] as Deferred<{ label: string | null; voivodeship: string | null } | null>[],
    };
    const ctl = createAreaController(
      {
        geocode: (q) => {
          if (over.geocode) return over.geocode(q);
          const d = deferred<GeoHit | null>();
          st.geo.set(q, d);
          return d.promise;
        },
        reverse: () => {
          if (over.reverse) return over.reverse();
          const d = deferred<{ label: string | null; voivodeship: string | null } | null>();
          st.rev.push(d);
          return d.promise;
        },
        findVoivodeship: async (lat) => pip(lat),
        isVoivodeship: (v) => typeof v === "string" && (VOIVODESHIPS as readonly string[]).includes(v),
        onChange: (p) => (st.area = { ...st.area, ...p }),
        onBusy: (b) => (st.busy = b),
        onError: (e) => (st.error = e),
        onTouched: (x) => (st.touched = x),
        // jak TechnicianAreaField: `onlyIf` = podmień tylko, gdy pole nadal to zawiera
        onCityQuery: (q, onlyIf) => {
          if (onlyIf === undefined || st.cityQuery.trim() === onlyIf) st.cityQuery = q;
        },
        sleep: async () => undefined,
      },
      initialTouched
    );
    const toggle = (code: string) => {
      ctl.markTouched();
      const set = new Set(st.area.regions);
      if (set.has(code)) set.delete(code);
      else set.add(code);
      st.area = { ...st.area, regions: [...set] };
    };
    return { st, ctl, toggle };
  }
  const KIELCE: GeoHit = { label: "Kielce", lat: 50.87, lng: 20.63, voivodeship: "świętokrzyskie" };
  const GDANSK: GeoHit = { label: "Gdańsk", lat: 54.35, lng: 18.65, voivodeship: "pomorskie" };

  {
    // C1: ręczny klik w trakcie geokodowania wygrywa
    const h = harness();
    const p = h.ctl.searchCity("Kielce");
    h.toggle("pomorskie");
    h.st.geo.get("Kielce")!.resolve(KIELCE);
    await p;
    ok(
      "C1 miasto: klik województwa w trakcie geokodowania nie jest nadpisany",
      h.st.area.baseLabel === "Kielce" && JSON.stringify(h.st.area.regions) === '["pomorskie"]' && h.st.touched,
      h.st.area
    );
    // C1 dla pinezki
    const h2 = harness();
    const p2 = h2.ctl.placePin(50.87, 20.63);
    h2.toggle("mazowieckie");
    h2.st.rev[0].resolve({ label: "Testowa 1, Kielce", voivodeship: "świętokrzyskie" });
    await p2;
    ok("C1 pinezka: klik w trakcie reverse nie jest nadpisany", JSON.stringify(h2.st.area.regions) === '["mazowieckie"]' && h2.st.area.baseLabel === "Testowa 1, Kielce", h2.st.area);
    // bez kliku: województwo bazy dalej się ustawia
    const h3 = harness();
    const p3 = h3.ctl.searchCity("Kielce");
    h3.st.geo.get("Kielce")!.resolve(KIELCE);
    await p3;
    ok("C1 bez ręcznego kliku: województwo bazy ustawione", JSON.stringify(h3.st.area.regions) === '["świętokrzyskie"]' && !h3.st.touched, h3.st.area);
  }

  {
    // E4 (zamiast C2 „ignoruj”): drugie wyszukiwanie w trakcie pierwszego startuje i wygrywa
    const h = harness();
    h.st.cityQuery = "Kielce";
    const p1 = h.ctl.searchCity("Kielce");
    h.st.cityQuery = "Gdańsk"; // poprawka literówki + Enter
    const p2 = h.ctl.searchCity("Gdańsk");
    ok("E4 drugie wyszukiwanie w trakcie pierwszego startuje", h.st.geo.has("Gdańsk") && h.st.busy);
    h.st.geo.get("Kielce")!.resolve(KIELCE);
    await p1;
    ok(
      "E4 stara odpowiedź (Kielce) nie zmienia bazy ani pola, busy trwa",
      h.st.area.baseKind === null && h.st.cityQuery === "Gdańsk" && h.st.busy,
      h.st
    );
    h.st.geo.get("Gdańsk")!.resolve(GDANSK);
    await p2;
    ok(
      "E4 najnowsze wygrywa: baza Gdańsk, pole Gdańsk, województwo pomorskie, busy zgaszone",
      h.st.area.baseLabel === "Gdańsk" && h.st.cityQuery === "Gdańsk" && JSON.stringify(h.st.area.regions) === '["pomorskie"]' && !h.st.busy,
      h.st
    );
    // odwrotna kolejność odpowiedzi: najpierw nowsza, potem spóźniona starsza
    const hr = harness();
    hr.st.cityQuery = "Kielce";
    const r1 = hr.ctl.searchCity("Kielce");
    hr.st.cityQuery = "Gdańsk";
    const r2 = hr.ctl.searchCity("Gdańsk");
    hr.st.geo.get("Gdańsk")!.resolve(GDANSK);
    await r2;
    hr.st.geo.get("Kielce")!.resolve(KIELCE);
    await r1;
    ok("E4 spóźniona starsza odpowiedź po nowszej nic nie zmienia", hr.st.area.baseLabel === "Gdańsk" && hr.st.cityQuery === "Gdańsk" && !hr.st.busy, hr.st);
    // tekst dopisany w trakcie (bez Enter) nie jest nadpisany etykietą
    const ht = harness();
    ht.st.cityQuery = "Kielce";
    const pt = ht.ctl.searchCity("Kielce");
    ht.st.cityQuery = "Kielce Herby";
    ht.st.geo.get("Kielce")!.resolve(KIELCE);
    await pt;
    ok("E4 pole z dopisanym tekstem zostaje, baza = wynik zapytania", ht.st.cityQuery === "Kielce Herby" && ht.st.area.baseLabel === "Kielce", ht.st);
    const warnTyped = pendingBaseWarning({ mode: "city", cityQuery: ht.st.cityQuery, busy: ht.st.busy, baseKind: ht.st.area.baseKind, baseLabel: ht.st.area.baseLabel });
    ok("E5 …i wtedy zapis jest zablokowany ostrzeżeniem", typeof warnTyped === "string" && warnTyped.includes("Kielce Herby"), warnTyped);
    // spóźnione miasto po pinezce / usunięciu bazy nic nie zmienia
    const hb = harness();
    const pc = hb.ctl.searchCity("Kielce");
    const pp = hb.ctl.placePin(54.35, 18.65);
    hb.st.rev[0].resolve({ label: "Długa 1, Gdańsk", voivodeship: "pomorskie" });
    await pp;
    hb.st.geo.get("Kielce")!.resolve(KIELCE);
    await pc;
    ok(
      "C2 spóźnione geokodowanie po nowszej pinezce ignorowane",
      hb.st.area.baseKind === "pin" && hb.st.area.baseLabel === "Długa 1, Gdańsk" && JSON.stringify(hb.st.area.regions) === '["pomorskie"]' && !hb.st.busy,
      hb.st
    );
    const hc = harness();
    const pq = hc.ctl.searchCity("Gdańsk");
    hc.ctl.clearBase();
    hc.st.geo.get("Gdańsk")!.resolve(GDANSK);
    await pq;
    ok("C2 spóźnione geokodowanie po usunięciu bazy ignorowane", hc.st.area.baseKind === null && hc.st.area.regions.length === 0 && !hc.st.busy, hc.st);
  }

  {
    // C5: usunięcie bazy / baza poza PL czyści AUTOMATYCZNE województwo
    const h = harness();
    const p = h.ctl.searchCity("Gdańsk");
    h.st.geo.get("Gdańsk")!.resolve(GDANSK);
    await p;
    ok("C5 auto-województwo po Gdańsku", JSON.stringify(h.st.area.regions) === '["pomorskie"]' && !h.st.touched);
    h.ctl.clearBase();
    ok("C5 usunięcie bazy czyści auto-województwo", h.st.area.baseKind === null && h.st.area.regions.length === 0 && h.st.cityQuery === "", h.st.area);

    const h2 = harness();
    const pa = h2.ctl.searchCity("Gdańsk");
    h2.st.geo.get("Gdańsk")!.resolve(GDANSK);
    await pa;
    const pb = h2.ctl.placePin(45.1, -30.5); // Atlantyk: PIP null, reverse bez województwa
    h2.st.rev[0].resolve({ label: null, voivodeship: null });
    await pb;
    ok("C5 baza poza Polską nie zostawia województwa poprzedniej bazy", h2.st.area.baseKind === "pin" && h2.st.area.regions.length === 0, h2.st.area);

    const h3 = harness();
    const pr3 = h3.ctl.searchCity("Gdańsk");
    h3.st.geo.get("Gdańsk")!.resolve(GDANSK);
    await pr3;
    h3.toggle("mazowieckie");
    h3.ctl.clearBase();
    ok("C5 ręczne zaznaczenie zostaje po usunięciu bazy", JSON.stringify(h3.st.area.regions.sort()) === '["mazowieckie","pomorskie"]', h3.st.area);

    const h4 = harness(true);
    h4.st.area.regions = ["śląskie"];
    h4.ctl.clearBase();
    ok("C5 technik z zapisanym zakresem (touched na starcie) — usunięcie bazy nie rusza województw", JSON.stringify(h4.st.area.regions) === '["śląskie"]');
    await tick();
  }

  {
    // E2: reverse odbity 429 → ponowienie; gdy dalej nic — komunikat, etykieta = współrzędne
    const busyErr = () => Object.assign(new Error("Geokoder jest zajęty — spróbuj za chwilę"), { status: 429 });
    let n = 0;
    const h = harness(false, undefined, {
      reverse: async () => {
        n++;
        if (n <= GEO_RETRIES) throw busyErr();
        return { label: "Testowa 1, Kielce", voivodeship: "świętokrzyskie" };
      },
    });
    await h.ctl.placePin(50.87, 20.63);
    ok(`E2 reverse 429 → ponowione (${GEO_RETRIES + 1} wywołań), etykieta z adresu, bez błędu`, n === GEO_RETRIES + 1 && h.st.area.baseLabel === "Testowa 1, Kielce" && h.st.error === null, { n, st: h.st });

    let m = 0;
    const h2 = harness(false, undefined, { reverse: async () => { m++; throw busyErr(); } });
    await h2.ctl.placePin(50.87, 20.63);
    ok(
      "E2 reverse ciągle 429 → komunikat w polu, etykieta = współrzędne, województwo z PIP",
      m === GEO_RETRIES + 1 && h2.st.error === PIN_LABEL_FAILED && h2.st.area.baseLabel === "50.87000, 20.63000" && JSON.stringify(h2.st.area.regions) === '["świętokrzyskie"]',
      { m, st: h2.st }
    );
    let k = 0;
    const h3 = harness(false, undefined, { reverse: async () => { k++; throw new Error("Internal"); } });
    await h3.ctl.placePin(50.87, 20.63);
    ok("E2 inny błąd reverse → bez ponowień, ale z komunikatem", k === 1 && h3.st.error === PIN_LABEL_FAILED, { k, st: h3.st });
    // nowsza pinezka w trakcie ponowień: stara nie zgłasza błędu
    const order: string[] = [];
    let first = true;
    const h4 = harness(false, undefined, {
      reverse: async () => {
        if (first) {
          first = false;
          order.push("old");
          throw busyErr();
        }
        order.push("new");
        return { label: "Nowa 2, Kielce", voivodeship: null };
      },
    });
    const pOld = h4.ctl.placePin(50.87, 20.63);
    const pNew = h4.ctl.placePin(50.88, 20.64);
    await Promise.all([pOld, pNew]);
    ok("E2 ponowienia starej pinezki przerwane przez nowszą, bez komunikatu", h4.st.area.baseLabel === "Nowa 2, Kielce" && h4.st.error === null && order.join(",") === "old,new", { order, st: h4.st });
    // geocode 429 → jedno ponowienie i baza ustawiona
    let g = 0;
    const h5 = harness(false, undefined, {
      geocode: async () => {
        g++;
        if (g === 1) throw busyErr();
        return KIELCE;
      },
    });
    h5.st.cityQuery = "Kielce";
    await h5.ctl.searchCity("Kielce");
    ok("E2 geocode 429 → ponowione, baza ustawiona", g === 2 && h5.st.area.baseLabel === "Kielce" && h5.st.error === null && !h5.st.busy, { g, st: h5.st });
  }

  {
    // E5: wpisane, a nieustawione miasto blokuje zapis
    const W = (o: Partial<Parameters<typeof pendingBaseWarning>[0]>) =>
      pendingBaseWarning({ mode: "city", cityQuery: "", busy: false, baseKind: null, baseLabel: null, ...o });
    ok(
      "E5 pendingBaseWarning: wpisane ≠ baza → ostrzeżenie; = baza / puste / tryb pinezki → null; w toku → ostrzeżenie",
      typeof W({ cityQuery: "Gdańsk", baseKind: "city", baseLabel: "Kielce" }) === "string" &&
        typeof W({ cityQuery: "Gdańsk" }) === "string" &&
        typeof W({ cityQuery: "Gdańsk", baseKind: "pin", baseLabel: "Gdańsk" }) === "string" &&
        W({ cityQuery: " kielce ", baseKind: "city", baseLabel: "Kielce" }) === null &&
        W({ cityQuery: "  ", baseKind: "city", baseLabel: "Kielce" }) === null &&
        W({ mode: "pin", cityQuery: "Gdańsk", baseKind: "pin", baseLabel: "x" }) === null &&
        typeof W({ busy: true, mode: "pin" }) === "string"
    );
  }


  // --- PUT bez `active` nie reaktywuje archiwalnego technika ---------------
  {
    const arch = (await call("POST", "", { lastName: `${PREFIX}Arch`, active: false })).data as { id: number };
    await call("PUT", `/${arch.id}`, { lastName: `${PREFIX}Arch`, firstName: "X" });
    const after = ((await call("GET", "")).data as Array<{ id: number; active: boolean }>).find((x) => x.id === arch.id);
    ok("PUT bez active nie reaktywuje archiwalnego", after?.active === false, after);
    const fresh = (await call("POST", "", { lastName: `${PREFIX}Fresh` })).data as { id: number };
    const f2 = ((await call("GET", "")).data as Array<{ id: number; active: boolean }>).find((x) => x.id === fresh.id);
    ok("POST bez active → aktywny", f2?.active === true, f2);
  }

  // --- Etap 3: GET /travel (czas dojazdu baza → obiekt) -------------------
  {
    const mk = async (name: string, extra: Record<string, unknown>) =>
      (await call("POST", "", { lastName: `${PREFIX}${name}`, ...extra })).data as { id: number };
    const tA = await mk("TrA", { baseKind: "city", baseLabel: "A", baseLat: TR_BASE_A.lat, baseLng: TR_BASE_A.lng });
    const tB = await mk("TrB", { baseKind: "city", baseLabel: "B", baseLat: TR_BASE_B.lat, baseLng: TR_BASE_B.lng });
    const tC = await mk("TrC", { regions: ["mazowieckie"] });
    const tD = await mk("TrD", { baseKind: "pin", baseLat: TR_BASE_B.lat, baseLng: TR_BASE_B.lng, active: false });
    const tA2 = await mk("TrA2", { baseKind: "pin", baseLat: TR_BASE_A.lat, baseLng: TR_BASE_A.lng });
    const q = (p: { lat: number; lng: number }, ids?: number[]) =>
      `/travel?lat=${p.lat}&lng=${p.lng}${ids ? `&ids=${ids.join(",")}` : ""}`;
    const tableCalls = () => calls.filter((u) => u.includes("/table/v1/driving/"));
    const routeCount = () =>
      Number(db.select({ n: sql<number>`count(*)` }).from(schema.geoCache).where(like(schema.geoCache.key, "route:%")).get()?.n ?? 0);
    const routeBefore = routeCount();
    resetTechnicianGeoLimits();

    osrmMode = "ok";
    calls.length = 0;
    const T0 = TRAVEL_TARGETS[0];
    const r0 = await call("GET", q(T0, [tA.id, tB.id, tC.id]));
    const items0 = (r0.data ?? []) as { technicianId: number; minutes: number; km: number; source: string }[];
    ok("travel: 200, technik bez bazy pominięty", r0.status === 200 && items0.length === 2 && !items0.some((i) => i.technicianId === tC.id), r0);
    ok(
      "travel: OSRM → minuty z sekund, km z metrów, source osrm",
      items0.every((i) => i.source === "osrm") && items0.some((i) => i.minutes === 65 && i.km === 78) && items0.some((i) => i.minutes === 75 && i.km === 79),
      items0
    );
    ok("travel: JEDNO zapytanie Table z sources/destinations (bez kwadratu)", tableCalls().length === 1 && /sources=0;1&destinations=2/.test(tableCalls()[0]), calls);
    ok("travel: pending=false po komplecie", (r0 as { pending?: boolean }).pending === false, r0);
    calls.length = 0;
    const r0b = await call("GET", q(T0, [tA.id, tB.id]));
    ok("travel: drugi raz z krótkiego cache `ttravel:` (zero sieci)", r0b.status === 200 && calls.length === 0 && (r0b.data as unknown[]).length === 2, { r0b, calls });
    {
      const holds = [1, 2].map((i) => call("GET", `/geocode?q=${encodeURIComponent(`${Q_HOLD} tr ${i}`)}`));
      await new Promise((r) => setTimeout(r, 100));
      const busyT = await call("GET", q(T0, [tA.id, tB.id]));
      const busyMiss = await call("GET", q(TRAVEL_TARGETS[5], [tA.id]));
      await Promise.all(holds);
      ok("E1 travel: komplet w cache przy zajętych slotach → 200; bez cache → 429 „zajęty”", busyT.status === 200 && busyMiss.status === 429 && /zajęty/.test(busyMiss.error ?? ""), { busyT: busyT.status, busyMiss });
      resetTechnicianGeoLimits();
    }
    ok("travel: wpis cache pod `ttravel:`", db.select().from(schema.geoCache).where(inArray(schema.geoCache.key, [travelCacheKey(TR_BASE_A, T0)])).all().length === 1);

    calls.length = 0;
    const rAll = await call("GET", q(T0));
    const allIds = ((rAll.data ?? []) as { technicianId: number }[]).map((i) => i.technicianId);
    ok("travel bez ids: aktywni z bazą (bez nieaktywnego i bez technika bez bazy)", allIds.includes(tA.id) && allIds.includes(tB.id) && !allIds.includes(tD.id) && !allIds.includes(tC.id), allIds);

    osrmMode = "fail";
    calls.length = 0;
    const T1 = TRAVEL_TARGETS[1];
    const r1 = await call("GET", q(T1, [tA.id]));
    const i1 = (r1.data as { minutes: number; km: number; source: string }[])[0];
    const expMin = Math.max(1, Math.round((haversineKm(TR_BASE_A, T1) / TRAVEL_FALLBACK_KMH) * 60));
    ok("travel: OSRM pada → linia prosta ~50 km/h, source straight, pending false", r1.status === 200 && i1?.source === "straight" && i1.minutes === expMin && (r1 as { pending?: boolean }).pending === false, { r1, expMin });
    calls.length = 0;
    await call("GET", q(T1, [tA.id]));
    ok("travel: szacunek NIE trafia do cache (kolejne pytanie znów idzie do sieci)", tableCalls().length === 1, calls);

    osrmMode = "slow";
    setTravelBudgetMs(100);
    const T2 = TRAVEL_TARGETS[2];
    const r2 = await call("GET", q(T2, [tA.id]));
    const i2 = (r2.data as { source: string }[])[0];
    ok("travel: przekroczony budżet → szacunek + pending true", r2.status === 200 && i2?.source === "straight" && (r2 as { pending?: boolean }).pending === true, r2);
    await new Promise((r) => setTimeout(r, 1800));
    calls.length = 0;
    const r2b = await call("GET", q(T2, [tA.id]));
    ok("travel: liczenie skończyło się w tle → następne pytanie z cache, osrm", (r2b.data as { source: string }[])[0]?.source === "osrm" && calls.length === 0, { r2b, calls });
    setTravelBudgetMs(4000);

    osrmMode = "null-first";
    const T3 = TRAVEL_TARGETS[3];
    const r3 = await call("GET", q(T3, [tA.id, tB.id]));
    const m3 = new Map((r3.data as { technicianId: number; source: string }[]).map((i) => [i.technicianId, i.source]));
    ok("travel: null w macierzy → tylko ta baza na szacunku", m3.size === 2 && [...m3.values()].sort().join(",") === "osrm,straight", r3);

    osrmMode = "ok";
    calls.length = 0;
    const T4 = TRAVEL_TARGETS[4];
    const r4 = await call("GET", q(T4, [tA.id, tA2.id, tB.id]));
    const tc4 = tableCalls();
    ok("travel: dwie osoby z tej samej bazy = jedno źródło w zapytaniu", r4.status === 200 && (r4.data as unknown[]).length === 3 && tc4.length === 1 && /sources=0;1&/.test(tc4[0]), { tc4 });
    const m4 = new Map((r4.data as { technicianId: number; minutes: number }[]).map((i) => [i.technicianId, i.minutes]));
    ok("travel: wspólna baza → ten sam czas", m4.get(tA.id) === m4.get(tA2.id), [...m4]);

    for (const bad of ["lat=abc&lng=20", "lat=91&lng=20", "lng=20", "lat=50&lng=20&ids=1,x", "lat=50&lng=20&ids=-1"]) {
      calls.length = 0;
      const rb = await call("GET", `/travel?${bad}`);
      ok(`travel: ${bad} → 400 bez sieci`, rb.status === 400 && calls.length === 0, rb);
    }
    const many = Array.from({ length: 201 }, (_, i) => i + 1).join(",");
    ok("travel: >200 id → 400", (await call("GET", `/travel?lat=50&lng=20&ids=${many}`)).status === 400);

    ok("travel: pary rozliczeniowe `route:` nietknięte", routeCount() === routeBefore, { routeBefore, after: routeCount() });

    // Uprawnienia: jak lista techników (kalendarz:view czyta).
    const calU = makeUser("trkal", "user", { "technical/kalendarz": "view" } as PermissionMap);
    const rp = await clientFor(calU)("GET", q(TRAVEL_TARGETS[5], [tA.id]));
    ok("travel: kalendarz:view → 200", rp.status === 200 && (rp.data as unknown[]).length === 1, rp);
    const noU = makeUser("trnikt", "user", {});
    ok("travel: bez uprawnień → 403", (await clientFor(noU)("GET", q(TRAVEL_TARGETS[5], [tA.id]))).status === 403);

    // Limit jak /geocode: per użytkownik; trafienie w cache nie zjada limitu.
    resetTechnicianGeoLimits();
    let got429 = false;
    let n = 0;
    for (const p of TRAVEL_TARGETS.slice(6)) {
      const r = await call("GET", q(p, [tA.id]));
      n++;
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    ok(`travel: limit per użytkownik (${GEO_LIMIT_PER_MIN}/min) → 429`, got429 && n === GEO_LIMIT_PER_MIN + 1, { n });
    const rc = await call("GET", q(T0, [tA.id, tB.id]));
    ok("travel: z pełnym cache działa mimo wyczerpanego limitu", rc.status === 200, rc);
    resetTechnicianGeoLimits();
  }

  // --- Uprawnienia --------------------------------------------------------
  const calUser = makeUser("kal", "user", { "technical/kalendarz": "view" } as PermissionMap);
  const calCall = clientFor(calUser);
  const pg = await calCall("GET", `/geocode?q=${encodeURIComponent(Q_CITY)}`);
  ok("kalendarz:view → geocode 200", pg.status === 200, pg);
  const pp = await calCall("POST", "", { lastName: `${PREFIX}Zakazany` });
  ok("kalendarz:view → POST 403", pp.status === 403, pp);

  const noUser = makeUser("nikt", "user", {});
  const np = await clientFor(noUser)("GET", `/reverse?lat=${PT_PIN.lat}&lng=${PT_PIN.lng}`);
  ok("bez uprawnień → reverse 403", np.status === 403, np);
} catch (err) {
  failures++;
  console.error("WYJĄTEK:", err);
} finally {
  setGeoFetch(null);
  cleanup();
}

console.log(failures === 0 ? "\nWszystko OK." : `\n${failures} błędów.`);
process.exit(failures === 0 ? 0 : 1);
