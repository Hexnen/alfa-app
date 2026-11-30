/**
 * Pipeline leadów — poprawki R4 po 3. przeglądzie adwersarza (docs/PIPELINE-FAZA-3-PRZEGLAD.md).
 * Scenariusze z odtworzeń przeglądu (`scratchpad/rv3/rv3.mts`) z oczekiwanym wynikiem PO naprawie:
 *   K3-1  stored XSS w ofercie HTML projektu (`/monitoring/:id/offer`) — escapowanie, kolory hex,
 *         meta CSP z nonce; skrypt strony wykonany w `vm` z atrapą Leafleta (co trafia do innerHTML),
 *   W3-1  prośba `done` nie przyjmuje kolejnych projektów; projekt cudzego obiektu → 409;
 *         handlowiec nie kasuje projektu, którego nie założył,
 *   W3-2  przedłużanie okresów tylko tych, które kończyły się z umową (usługi wcześniej zakończone zostają),
 *   W3-3  pola arkusza wygranej (kwoty, kamery, długość umowy) = oferta dla kont bez `objects: edit`;
 *         odnowienie bez oferty → biuro; zakresy (1–120 mies., kwoty, daty) we wszystkich wejściach,
 *   D3-2  kosz/przegrana zamyka prośbę o projekt i jej zadanie; technik na przegranej → 409,
 *   D3-3  oferta z projektu tylko na otwartej szansie, D3-4 pakiet tylko CCTV,
 *   D3-5  termin prośby nie wstecz, limit próśb na dobę, D3-6 sufit objętości projektu,
 *   D3-8  `stateToken` wiąże zlecenie, D3-9 obniżki przy „Wprowadź do kartoteki” wymagają potwierdzenia,
 *   D3-10 zdjęcie projektu ze sprawdzeniem sygnatury.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH TMPDIR=/tmp/claude-1000/r4 \
 *     npx tsx scripts/test-on-copy.ts scripts/test-pipeline-faza3-review.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadProjectsRoutes from "../src/routes/lead-projects.js";
import offersRoutes from "../src/routes/offers.js";
import ordersRoutes from "../src/routes/orders.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { syncObjectServiceFlags } from "../src/lib/object-services.js";
import { renderOffer } from "../src/lib/monitoring-offer.js";
import { sanitizeProjectState } from "../src/lib/monitoring-state.js";
import { amountError, monthsError } from "../src/lib/term-limits.js";
import { parseOrderFields } from "../src/services/orders.js";
import { zonedNow } from "../src/lib/tz.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { MonitoringPhoto, MonitoringProject, User } from "../src/db/schema.js";

/**
 * Ekipa L4 (T1-Ś2): odnowienie z datą zmiany w przyszłości wymaga jawnego `confirmEarly: true` (409 APPLY_BEFORE_EFFECTIVE).
 * Fikstury tego pliku używają przyszłych dat startu — każdy POST …/win dostaje potwierdzenie (w trybie zlecenia pole jest ignorowane).
 */
function withConfirmEarly(method: string, path: string, body: unknown): unknown {
  return method === "POST" && /\/win$/.test(path) && body && typeof body === "object" && !Array.isArray(body) && !("confirmEarly" in body)
    ? { confirmEarly: true, ...(body as Record<string, unknown>) }
    : body;
}


let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 900)}`}`);
  if (!cond) failures++;
}

const P = "__PF3R_TEST__";
const TODAY = zonedNow().slice(0, 10);
/** R5 K4-1e: stany sprzed startu testu (prawdziwe dane kopii) — późniejsze zakłada sam test. */
const PRE_MAX_PROJECT = db.get<{ m: number | null }>(sql`SELECT max(id) AS m FROM monitoring_projects`)?.m ?? 0;
const PRE_MAX_SNAPSHOT = db.get<{ m: number | null }>(sql`SELECT max(id) AS m FROM monitoring_snapshots`)?.m ?? 0;
const plusDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Pierwszy dzień następnego miesiąca (data zmiany w scenariuszach odnowienia). */
const NEXT_MONTH = (() => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
})();
const addMonths = (iso: string, m: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, d.getUTCDate())).toISOString().slice(0, 10);
};

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; [k: string]: any };

function makeUser(s: string, perms: PermissionMap, role: "user" | "admin" = "user"): User {
  return db
    .insert(schema.users)
    .values({ email: `${P}${s}@x.invalid`, passwordHash: "x", displayName: `${P}${s}`, role, permissions: JSON.stringify(perms) })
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
  app.route("/api/leads", leadProjectsRoutes);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/offers", offersRoutes);
  app.route("/api/orders", ordersRoutes);
  app.route("/api/monitoring", monitoringRoutes);
  return async (method: string, path: string, body?: unknown, raw = false): Promise<Res> => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(withConfirmEarly(method, path, body)), headers: { "Content-Type": "application/json" } } : {}),
    });
    const text = await res.text();
    if (raw) return { status: res.status, text, ct: res.headers.get("content-type") };
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text.slice(0, 200) };
    }
    return { status: res.status, ...(json ?? {}) } as Res;
  };
}
const used = new Set<string>();
function nip(): string {
  for (;;) {
    const base = String(Math.floor(100000000 + Math.random() * 899999999));
    for (let d = 0; d <= 9; d++) {
      const n = `${base}${d}`;
      if (!validateNIP(n) || used.has(n)) continue;
      if (db.select().from(schema.contractors).where(eq(schema.contractors.nip, n)).get()) continue;
      used.add(n);
      return n;
    }
  }
}
const SALES: PermissionMap = { "handlowy/leady": "edit", "handlowy/kontakty": "edit", "handlowy/pulpit": "edit" };
const uA = makeUser("A", SALES);
const uB = makeUser("B", SALES);
const uT = makeUser("T", { "technical/projekty": "edit", "technical/kalendarz": "edit" });
const uOff = makeUser("OFF", { orders: "edit", objects: "edit" });
const uAdm = makeUser("ADM", {}, "admin");
const spA = db.insert(schema.salespeople).values({ firstName: "A", lastName: `${P}A`, userId: uA.id }).returning().get();
const spB = db.insert(schema.salespeople).values({ firstName: "B", lastName: `${P}B`, userId: uB.id }).returning().get();
const A = clientFor(uA);
const T = clientFor(uT);
const OFF = clientFor(uOff);
const ADM = clientFor(uAdm);

function contractor(label: string, sp: number | null) {
  return db
    .insert(schema.contractors)
    .values({ name: `${P} ${label}`, nip: nip(), salespersonId: sp, phone: "322000000", email: "b@x.invalid" })
    .returning()
    .get();
}
function object(
  cid: number,
  label: string,
  sp: number | null,
  periods: { service: string; cameraCount?: number; startDate?: string; endDate?: string }[],
  extra: Partial<typeof schema.objects.$inferInsert> = {}
) {
  const o = db
    .insert(schema.objects)
    .values({ contractorId: cid, name: `${P} ${label}`, type: "monitoring", installationType: "new", salespersonId: sp, address: "ul. X 1", city: "Katowice", ...extra })
    .returning()
    .get();
  for (const p of periods) {
    db.insert(schema.objectServices)
      .values({ objectId: o.id, service: p.service as "kamery", startDate: p.startDate ?? "2024-01-01", endDate: p.endDate ?? null, cameraCount: p.cameraCount ?? null })
      .run();
  }
  syncObjectServiceFlags(db, o.id);
  return db.select().from(schema.objects).where(eq(schema.objects.id, o.id)).get()!;
}
const objRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
const periodsOf = (id: number) => db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, id)).all();
const projRow = (id: number) => db.select().from(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, id)).get();
function readyLead(label: string, sp: { id: number }, owner: User, extra: Partial<typeof schema.leads.$inferInsert> = {}) {
  const lead = db
    .insert(schema.leads)
    .values({
      title: `${P} ${label}`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} ${label} sp. z o.o.`, prospectNip: nip(),
      prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Salon samochodowy", installationType: "new",
      address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 777, salespersonId: sp.id, createdBy: owner.id, ...extra,
    } as typeof schema.leads.$inferInsert)
    .returning()
    .get();
  db.insert(schema.contacts).values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@x.invalid", createdBy: owner.id }).run();
  return lead;
}
let offerSeq = 0;
function offerWith(leadId: number, lines: { category: string; monthly: number; cameras?: number }[], extra: Partial<typeof schema.offers.$inferInsert> = {}) {
  offerSeq++;
  const o = db
    .insert(schema.offers)
    .values({ number: `${P}-OF-${offerSeq}`, date: TODAY, validUntil: plusDays(TODAY, 400), status: "sent", leadId, contractMonths: 24, ...extra })
    .returning()
    .get();
  for (const l of lines) {
    const sec = db
      .insert(schema.offerSections)
      .values({ offerId: o.id, category: l.category as "cctv", title: `${P} ${l.category}`, params: JSON.stringify(l.cameras ? { cameras: l.cameras } : {}) })
      .returning()
      .get();
    db.insert(schema.offerItems)
      .values({ offerId: o.id, sectionId: sec.id, source: "manual", name: `${P} ${l.category}`, qty: 1, unitPrice: l.monthly, unitCost: 1, billing: "monthly", kind: "labour" })
      .run();
  }
  return o;
}
const person = { firstName: "Zed", phone: "601100200", email: "z@x.invalid" };
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

// ---------------------------------------------------------------------------
// K3-1 — wykonanie skryptu strony oferty z atrapą Leafleta: co trafia do innerHTML
// ---------------------------------------------------------------------------
function runOfferScript(html: string) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  const inline = scripts.find((m) => !/\bsrc=/.test(m[1]))?.[2] ?? "";
  const htmls: string[] = [];
  const tips: string[] = [];
  const pathColors: string[] = [];
  const layer = (opts?: { color?: string }) => {
    if (opts?.color !== undefined) pathColors.push(String(opts.color));
    const l: Record<string, unknown> = {};
    l.addTo = () => l;
    l.bindTooltip = (t: unknown) => {
      tips.push(String(t));
      return l;
    };
    return l;
  };
  const el = (): Record<string, unknown> =>
    new Proxy({ style: {}, classList: { add() {}, remove() {} }, dataset: {} } as Record<string, unknown>, {
      get(t, k) {
        if (k in t) return t[k as string];
        return () => undefined;
      },
      set(t, k, v) {
        t[k as string] = v;
        return true;
      },
    });
  const L = {
    map: () => ({ fitBounds() {} }),
    tileLayer: () => layer(),
    control: { scale: () => layer() },
    circle: (_c: unknown, o: { color?: string }) => layer(o),
    polygon: (_p: unknown, o: { color?: string }) => layer(o),
    marker: (_ll: unknown, o: { icon?: { html?: string } }) => {
      if (o?.icon?.html) htmls.push(o.icon.html);
      return layer();
    },
    divIcon: (o: { html?: string }) => ({ html: o.html }),
    featureGroup: () => ({ getBounds: () => ({ pad: () => 0 }) }),
  };
  const sandbox = {
    L,
    document: { getElementById: () => el(), querySelectorAll: () => [], addEventListener() {} },
    window: { addEventListener() {} },
    Math,
    console,
  };
  let error: string | null = null;
  try {
    vm.runInNewContext(inline, sandbox, { timeout: 2000 });
  } catch (e) {
    error = (e as Error).message;
  }
  return { htmls, tips, pathColors, error };
}

try {
  // =========================================================================
  // K3-1. Stored XSS w ofercie HTML projektu
  // =========================================================================
  const evil = `<img src=x onerror="window.__x=1">`;
  const leadX = readyLead("Szansa XSS", spA, uA);
  const pr = await A("POST", `/leads/${leadX.id}/project`, {});
  const pid = pr.data?.project?.id as number;
  const state = {
    center: [50.26, 19.02],
    zoom: 18,
    cameras: [
      { id: "c1", type: "bullet", lat: 50.26, lng: 19.02, az: 0, fov: 90, range: 30, num: evil, color: "javascript:alert(1)", group: "g1" },
      { id: "c2", type: "dome", lat: 50.2601, lng: 19.0202, az: 0, fov: 90, range: 30, num: `"><script>window.__y=1</script>`, color: `red;background-image:url(x)` },
    ],
    camGroups: [{ id: "g1", name: `</script><script>window.__z=1</script>`, color: `#fff" onmouseover="x` }],
    points: [{ id: "p1", type: "__proto__", lat: 50.2601, lng: 19.0201, name: evil }],
    zones: [{ id: "z1", name: `<svg onload=alert(1)>`, color: "url(javascript:x)", area: "<b>1</b>", pts: [[50.26, 19.02], [50.261, 19.02], [50.261, 19.021]] }],
    cables: [],
  };
  const put = await A("PUT", `/monitoring/${pid}/data`, state);
  ok("K3-1a: handlowiec zapisuje stan projektu swojej szansy → 200", put.status === 200, put);
  // [R5, K4-1] serwer normalizuje stan: numer → liczba, kolory → hex, typ punktu → znany klucz.
  const stored = JSON.parse(projRow(pid)?.data ?? "{}");
  ok("R5 K4-1a: PUT /data normalizuje typy (num liczbą, kolory hex, typ punktu znany, pole zone.area liczbą/null)",
    stored.cameras?.[0]?.num === 1 && stored.cameras?.[1]?.num === 2 && stored.cameras?.[0]?.color === "#22d3ee" &&
      stored.cameras?.[1]?.color === "#22d3ee" && stored.camGroups?.[0]?.color === "#22d3ee" && stored.points?.[0]?.type === "nvr" &&
      stored.zones?.[0]?.color === "#f472b6" && stored.zones?.[0]?.area === null && typeof stored.points?.[0]?.name === "string",
    stored);
  // Strona oferty ma bronić się także przed stanem zapisanym ZANIM serwer zaczął normalizować — wstrzykujemy surowy.
  db.update(schema.monitoringProjects)
    .set({
      data: JSON.stringify(state),
      name: `</title><script>window.__t=1</script>`,
      offer: JSON.stringify({ kicker: evil, subtitle: evil, summary: `- ${evil}`, callout: evil, calloutTitle: evil, existing: evil, contact: evil, visitDate: evil, purpose: evil }),
    })
    .where(eq(schema.monitoringProjects.id, pid))
    .run();
  db.insert(schema.monitoringPhotos).values({ projectId: pid, caption: `"><img src=x onerror=alert(1)>`, attention: false, sortOrder: 1, data: PNG }).run();
  // Wiersz zdjęcia spoza walidacji trasy (np. stary import) — data-URL z cudzysłowem nie może wyjść z atrybutu.
  db.insert(schema.monitoringPhotos).values({ projectId: pid, caption: "zły", attention: false, sortOrder: 2, data: `data:image/png;base64,AAAA" onerror="alert(1)` }).run();

  const off = await ADM("GET", `/monitoring/${pid}/offer`, undefined, true);
  const html = off.text as string;
  ok("K3-1b: admin GET /monitoring/:id/offer → 200 text/html", off.status === 200 && /text\/html/.test(off.ct ?? ""), { st: off.status, ct: off.ct });
  const outsideJson = html.replace(/const PROJECT = [^\n]*\n/, "");
  ok("K3-1c: brak surowych znaczników z danych projektu (img/script/svg) w HTML",
    !/<img src=x/i.test(outsideJson) && !/<script>window\.__/.test(outsideJson) && !/<svg onload/i.test(outsideJson) && !/<\/title><script>/.test(outsideJson),
    outsideJson.match(/.{0,60}(<img src=x|<script>window|<svg onload).{0,60}/)?.[0]);
  ok("K3-1d: JSON projektu w <script> bez `<`, `>`, `&` (\\u003c…)", /const PROJECT = \{/.test(html) && !/const PROJECT = [^\n]*[<>&]/.test(html));
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? "";
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  ok("K3-1e: meta CSP: script-src z nonce (bez unsafe-inline), connect-src 'none', base-uri 'none'",
    !!nonce && /script-src 'nonce-[^']+';/.test(csp) && !/img-src[^;]*https:[ ;]/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp) && /connect-src 'none'/.test(csp) && /base-uri 'none'/.test(csp), csp);
  const tags = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  ok("K3-1f: każdy <script> strony ma ten nonce", tags.length === 2 && tags.every((t) => t.includes(`nonce="${nonce}"`)), tags);
  ok("K3-1g: CSP stoi przed pierwszym skryptem i stylem", html.indexOf("Content-Security-Policy") < html.indexOf("<script") && html.indexOf("Content-Security-Policy") < html.indexOf("<link"));
  ok("K3-1h: zdjęcie z niepoprawnym data-URL pominięte, poprawne zostaje", !html.includes(`onerror="alert(1)`) && html.includes(PNG));
  ok("K3-1i: legenda: kolor grupy spoza hex → domyślny, nazwa zescapowana",
    !/background:#fff" onmouseover/.test(html) && /&lt;\/script&gt;&lt;script&gt;window\.__z=1/.test(html));
  const run = runOfferScript(html);
  ok("K3-1j: skrypt strony wykonuje się (atrapa Leafleta) bez błędu", run.error === null, run.error);
  ok("K3-1k: divIcon (numer kamery) bez surowego HTML z danych", run.htmls.length === 3 && run.htmls.every((h) => !/<img|<script|<\/span><img|onerror="/.test(h)) && run.htmls.some((h) => h.includes("&lt;img src=x onerror=&quot;")), run.htmls);
  ok("K3-1l: kolory w style tylko hex (javascript:/url(/; → domyślny)", run.htmls.filter((h) => h.includes("cam-pin")).every((h) => /style="background:#[0-9a-f]{3,8}"/i.test(h)), run.htmls);
  ok("K3-1m: tooltipy punktów i obszarów zescapowane", run.tips.length === 2 && run.tips.every((t) => !/<img|<svg/.test(t)) && run.tips.some((t) => t.startsWith("&lt;svg onload")), run.tips);
  ok("K3-1n: kolory ścieżek (stożki/obszary) tylko hex", run.pathColors.length > 0 && run.pathColors.every((c) => /^#[0-9a-f]{3,8}$/i.test(c)), run.pathColors);
  // Jednostkowo — renderOffer bez trasy (obrona w głąb nie zależy od walidacji wejścia).
  const fake = {
    id: 1, name: "P", address: "", objectId: null, data: JSON.stringify({ camGroups: [{ id: "g", name: "<b>x</b>", color: "expression(alert(1))" }], cameras: [{ group: "g", color: "red" }] }),
    offer: "{}", createdAt: "", updatedAt: "", leadId: null, createdBy: null,
  } as unknown as MonitoringProject;
  const u = renderOffer(fake, [] as MonitoringPhoto[]);
  const uHtml = u.replace(/const PROJECT = [^\n]*\n/, ""); // JSON danych w <script> (zescapowany) pomijamy
  ok("K3-1o: renderOffer: kolor legendy `expression(...)` → domyślny, nazwa `<b>` zescapowana", !uHtml.includes("expression(") && /class="sw" style="background:#22d3ee"/.test(uHtml) && uHtml.includes("&lt;b&gt;x&lt;/b&gt;"));
  const tech = await T("GET", `/monitoring/${pid}/offer`, undefined, true);
  ok("K3-1p: technik też dostaje bezpieczną stronę (200, CSP)", tech.status === 200 && (tech.text as string).includes("Content-Security-Policy"));

  // =========================================================================
  // W3-1. Prośba `done`, projekt cudzego obiektu, usuwanie projektu technika
  // =========================================================================
  const leadR = readyLead("Szansa prośba", spA, uA);
  const rq = await A("POST", `/leads/${leadR.id}/project-request`, { note: "proszę" });
  const rid = rq.data?.request?.id as number;
  const t1 = await T("POST", `/monitoring/lead-requests/${rid}/project`, {});
  const techProj = t1.data?.project?.id as number;
  // K4 (ekipa K2): założenie nie zamyka prośby — „gotowe” jawnie przez …/done (pusty projekt → force).
  const t1done = await T("POST", `/monitoring/lead-requests/${rid}/done`, { force: true });
  ok("W3-1a: technik zakłada projekt z prośby → 201 pending, potem …/done → done", t1.status === 201 && t1.data?.request?.status === "pending" && t1done.status === 200 && t1done.data?.request?.status === "done", [t1, t1done]);
  const cX = contractor("Klient obcy X", spB.id);
  const oX = object(cX.id, "Obiekt obcy X", spB.id, [{ service: "kamery", cameraCount: 3 }]);
  const p0 = db.insert(schema.monitoringProjects).values({ name: `${P} projekt obiektu X`, address: "ul. Tajna 5", objectId: oX.id, data: "{}" }).returning().get();
  const again = await T("POST", `/monitoring/lead-requests/${rid}/project`, { projectId: p0.id });
  ok("W3-1b: prośba done + inny projekt → 409 REQUEST_DONE, projekt bez szansy", again.status === 409 && again.code === "REQUEST_DONE" && projRow(p0.id)?.leadId == null, again);
  const same = await T("POST", `/monitoring/lead-requests/${rid}/project`, { projectId: techProj });
  ok("W3-1c: ponowne podpięcie tego samego projektu → 200 (idempotentnie)", same.status === 200 && same.data?.project?.id === techProj, same);
  ok("W3-1d: A nadal nie widzi projektu obcego obiektu → 404", (await A("GET", `/monitoring/${p0.id}`)).status === 404);
  // Nowa prośba (pending) — projekt cudzego obiektu nadal odrzucony, projekt bez obiektu przechodzi.
  const leadR2 = readyLead("Szansa prośba 2", spA, uA);
  const rq2 = await A("POST", `/leads/${leadR2.id}/project-request`, {});
  const rid2 = rq2.data?.request?.id as number;
  const foreign = await T("POST", `/monitoring/lead-requests/${rid2}/project`, { projectId: p0.id });
  ok("W3-1e: projekt cudzego obiektu do szansy (bez obiektu) → 409 PROJECT_OF_OTHER_OBJECT", foreign.status === 409 && foreign.code === "PROJECT_OF_OTHER_OBJECT" && projRow(p0.id)?.leadId == null, foreign);
  const loose = db.insert(schema.monitoringProjects).values({ name: `${P} projekt luźny`, address: "", data: "{}" }).returning().get();
  const looseOk = await T("POST", `/monitoring/lead-requests/${rid2}/project`, { projectId: loose.id });
  ok("W3-1f: projekt bez obiektu → 201, podpięty", looseOk.status === 201 && projRow(loose.id)?.leadId === leadR2.id, looseOk);
  // Szansa z obiektem: projekt TEGO obiektu wolno.
  const cA0 = contractor("Klient A0", spA.id);
  const oA0 = object(cA0.id, "Obiekt A0", spA.id, [{ service: "kamery", cameraCount: 2 }]);
  const leadO = readyLead("Szansa z obiektem", spA, uA, { contractorId: cA0.id, objectId: oA0.id, kind: "rozbudowa", prospectNip: null, prospectName: null });
  const rqO = await A("POST", `/leads/${leadO.id}/project-request`, {});
  const pSame = db.insert(schema.monitoringProjects).values({ name: `${P} projekt A0`, address: "", objectId: oA0.id, data: "{}" }).returning().get();
  const sameObj = await T("POST", `/monitoring/lead-requests/${rqO.data?.request?.id}/project`, { projectId: pSame.id });
  ok("W3-1g: projekt tego samego obiektu co szansa → 201", sameObj.status === 201 && projRow(pSame.id)?.leadId === leadO.id, { rqO, sameObj });
  // Handlowiec a projekt technika: odczyt/zapis tak, usunięcie nie.
  ok("W3-1h: A: GET/PUT data projektu technika → 200",
    (await A("GET", `/monitoring/${techProj}`)).status === 200 && (await A("PUT", `/monitoring/${techProj}/data`, { cameras: [] })).status === 200);
  const delT = await A("DELETE", `/monitoring/${techProj}`);
  ok("W3-1i: A: DELETE projektu technika → 403 PROJECT_NOT_OWN, projekt istnieje", delT.status === 403 && delT.code === "PROJECT_NOT_OWN" && !!projRow(techProj), delT);
  const own = await A("POST", `/leads/${leadR.id}/project`, {});
  const delOwn = await A("DELETE", `/monitoring/${own.data?.project?.id}`);
  ok("W3-1j: A: DELETE własnego projektu → 200", delOwn.status === 200 && !projRow(own.data?.project?.id), delOwn);
  ok("W3-1k: technik (tryb pełny) usuwa projekt podpięty do szansy → 200", (await T("DELETE", `/monitoring/${loose.id}`)).status === 200);

  // =========================================================================
  // W3-2. Odnowienie przedłuża tylko okresy kończące się razem z umową
  // =========================================================================
  const oldEnd = addMonths(NEXT_MONTH, 7);
  const giEnd = addMonths(NEXT_MONTH, 2);
  const ofiEnd = plusDays(NEXT_MONTH, -1);
  const cA = contractor("Klient A", spA.id);
  const oR = object(cA.id, "Obiekt odnowienie", spA.id, [
    { service: "kamery", cameraCount: 8, endDate: oldEnd },
    { service: "sswin", endDate: plusDays(oldEnd, 1) },
    { service: "gi", endDate: giEnd },
    { service: "ofi", endDate: ofiEnd },
  ], { monthlyZdw: 400, monthlyGi: 100, expectedEndDate: oldEnd });
  const lR = await A("POST", "/leads", { title: `${P} odnowienie W3-2`, contractorId: cA.id, objectId: oR.id, kind: "odnowienie", contact: person });
  const newEnd = addMonths(NEXT_MONTH, 24); // bughunt-11 G3: koniec = start + 24 mies. (jedna reguła z formularzem zleceń)
  const wR = await ADM("POST", `/leads/${lR.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 24, monthlyAmount: 500, monthlyGi: 100 });
  const per = periodsOf(oR.id);
  const endOf = (svc: string) => per.find((p) => p.service === svc)?.endDate;
  ok("W3-2a: odnowienie (biuro) → 201, koniec umowy = nowy", wR.status === 201 && objRow(oR.id).expectedEndDate === newEnd, wR);
  ok("W3-2b: kamery (koniec = stary koniec umowy) → przedłużone", endOf("kamery") === newEnd, per);
  ok("W3-2c: SSWiN (koniec = stary koniec + 1 dzień) → przedłużone (tolerancja ± dzień)", endOf("sswin") === newEnd, per);
  ok("W3-2d: GI kończona wcześniej → zostaje zakończona", endOf("gi") === giEnd, per);
  ok("W3-2e: OFI zakończona dzień przed zmianą (usługa nie w odnowieniu) → zostaje zakończona", endOf("ofi") === ofiEnd, per);

  // =========================================================================
  // W3-3. Warunki z oferty, odnowienie bez oferty, zakresy
  // =========================================================================
  const mkRen = (label: string) =>
    // bughunt-11 G7: linia GI 100 ma swój okres GI — odnowienie z ofertą „gi” nie dopisuje NOWEJ usługi.
    object(cA.id, label, spA.id, [{ service: "kamery", cameraCount: 8, endDate: oldEnd }, { service: "gi", endDate: oldEnd }], { monthlyZdw: 400, monthlyGi: 100, expectedEndDate: oldEnd });
  const o1 = mkRen("Obiekt W3-3");
  const l1 = await A("POST", "/leads", { title: `${P} odn W3-3`, contractorId: cA.id, objectId: o1.id, kind: "odnowienie", contact: person });
  const snap1 = JSON.stringify(objRow(o1.id));
  const noOff = await A("POST", `/leads/${l1.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 24, monthlyAmount: 100, monthlyGi: 100 });
  // [zm. R5, W4-1b] odnowienie (zapis na obiekcie bez zlecenia) zatwierdza WYŁĄCZNIE biuro (admin / objects: edit).
  ok("W3-3a [R5]: opiekun: odnowienie bez oferty → 403 RENEWAL_NEEDS_OFFICE, obiekt bez zmian",
    noOff.status === 403 && noOff.code === "RENEWAL_NEEDS_OFFICE" && noOff.error === "Zmianę warunków na obiekcie zatwierdza biuro — przekaż szansę do zatwierdzenia" && JSON.stringify(objRow(o1.id)) === snap1, noOff);
  const of1 = offerWith(l1.data.id, [{ category: "cctv", monthly: 400 }, { category: "gi", monthly: 100 }], { contractMonths: 24 });
  const pre1 = await A("GET", `/leads/${l1.data.id}/win-prefill?offerId=${of1.id}`);
  ok("W3-3b [R5]: prefill z ofertą: writeBlock RENEWAL_NEEDS_OFFICE, termsLocked = true",
    pre1.data?.writeBlock?.code === "RENEWAL_NEEDS_OFFICE" && pre1.data?.termsLocked === true, [pre1.data?.writeBlock, pre1.data?.termsLocked]);
  const preNo = await A("GET", `/leads/${l1.data.id}/win-prefill?noOffer=1`);
  ok("W3-3b2 [R5]: prefill bez oferty: writeBlock RENEWAL_NEEDS_OFFICE", preNo.data?.writeBlock?.code === "RENEWAL_NEEDS_OFFICE", preNo.data?.writeBlock);
  const w1 = await A("POST", `/leads/${l1.data.id}/win`, { offerId: of1.id, serviceStartDate: NEXT_MONTH, contractLengthMonths: 24, monthlyAmount: 500, monthlyGi: 100 });
  ok("W3-3c [R5]: opiekun: odnowienie Z ofertą i wartościami z oferty → nadal 403 RENEWAL_NEEDS_OFFICE, obiekt bez zmian",
    w1.status === 403 && w1.code === "RENEWAL_NEEDS_OFFICE" && JSON.stringify(objRow(o1.id)) === snap1, w1);
  const evBefore = db.select().from(schema.leads).where(eq(schema.leads.id, l1.data.id)).get();
  ok("W3-3d [R5]: po odmowie szansa nie jest wygrana", evBefore?.stage !== "wygrany", evBefore?.stage);
  const w5 = await ADM("POST", `/leads/${l1.data.id}/win`, { offerId: of1.id, serviceStartDate: NEXT_MONTH, contractLengthMonths: 24, monthlyAmount: 500, monthlyGi: 100 });
  ok("W3-3g [R5]: biuro (admin): wartości z oferty → 201 (ZDW 400, GI 100, koniec +24 mies.)", w5.status === 201 && objRow(o1.id).monthlyZdw === 400 && objRow(o1.id).monthlyGi === 100 && objRow(o1.id).expectedEndDate === addMonths(NEXT_MONTH, 24), w5);
  // Zakresy — dla wszystkich (także admin).
  const o2 = mkRen("Obiekt zakres");
  const l2 = await A("POST", "/leads", { title: `${P} odn zakres`, contractorId: cA.id, objectId: o2.id, kind: "odnowienie", contact: person });
  const big = await ADM("POST", `/leads/${l2.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 1200, monthlyAmount: 500 });
  ok("W3-3h: admin: contractLengthMonths 1200 → 400, koniec umowy bez zmian", big.status === 400 && /1–120/.test(big.error ?? "") && objRow(o2.id).expectedEndDate === oldEnd, big);
  const money = await ADM("POST", `/leads/${l2.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 12, monthlyAmount: 5_000_000 });
  ok("W3-3i: admin: abonament 5 mln → 400", money.status === 400, money);
  const far = await ADM("POST", `/leads/${l2.data.id}/win`, { noOffer: true, serviceStartDate: "2099-01-01", contractLengthMonths: 12, monthlyAmount: 500 });
  ok("W3-3j: admin: start usługi 2099 → 400", far.status === 400, far);
  const chEnd = await ADM("POST", `/leads/${l2.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 12, monthlyAmount: 500, changes: { expectedEndDate: "2126-11-30" } });
  ok("W3-3k: admin: changes.expectedEndDate 2126 → 400", chEnd.status === 400, chEnd);
  ok("W3-3l: PUT /leads contractMonths 121 → 400, 120 → 200",
    (await A("PUT", `/leads/${l2.data.id}`, { contractMonths: 121 })).status === 400 && (await A("PUT", `/leads/${l2.data.id}`, { contractMonths: 120 })).status === 200);
  ok("W3-3m: PUT /leads estimatedMonthly 2 mln → 400", (await A("PUT", `/leads/${l2.data.id}`, { estimatedMonthly: 2_000_000 })).status === 400);
  let orderErr = "";
  try {
    parseOrderFields({ contractLengthMonths: 121 });
  } catch (e) {
    orderErr = (e as Error).message;
  }
  ok("W3-3n: zlecenie: contractLengthMonths 121 → błąd walidacji", /Długość umowy/.test(orderErr), orderErr);
  let orderDateErr = "";
  try {
    parseOrderFields({ serviceStartDate: "2199-01-01" });
  } catch (e) {
    orderDateErr = (e as Error).message;
  }
  ok("W3-3o: zlecenie: serviceStartDate 2199 → błąd walidacji", /zakresu/.test(orderDateErr), orderDateErr);
  const ofDraft = offerWith(l2.data.id, [{ category: "cctv", monthly: 400 }], { status: "draft" });
  const offPut = await ADM("PUT", `/offers/${ofDraft.id}`, { contractMonths: 240 });
  ok("W3-3p: oferta: contractMonths 240 → 400", offPut.status === 400, offPut);
  // Tryb zlecenia (rozbudowa) przez nie-opiekuna: z ofertą wartości = oferta; bez oferty — przechodzi, obniżkę potwierdza biuro.
  const cB = contractor("Klient B", spB.id);
  const oB = object(cB.id, "Obiekt B", spB.id, [{ service: "kamery", cameraCount: 8 }], { monthlyZdw: 900, expectedEndDate: oldEnd });
  const lb = await A("POST", "/leads", {
    title: `${P} rozb cudza`, contractorId: cB.id, contractorNip: cB.nip, objectId: oB.id, kind: "rozbudowa", contact: person, services: ["kamery"], cameraCount: 20,
  });
  const ofB = offerWith(lb.data.id, [{ category: "cctv", monthly: 1200, cameras: 20 }], { contractMonths: 24 });
  const orderBody = { serviceStartDate: NEXT_MONTH, requesterName: "R", requesterPhone: "600100300", requesterEmail: "r@x.invalid", payerInvoiceEmail: "f@x.invalid" };
  const wbBad = await A("POST", `/leads/${lb.data.id}/win`, { ...orderBody, offerId: ofB.id, monthlyAmount: 50 });
  ok("W3-3q: rozbudowa z ofertą, monthlyAmount 50 ≠ oferta → 403 CHANGES_NEED_OBJECTS_EDIT", wbBad.status === 403 && wbBad.code === "CHANGES_NEED_OBJECTS_EDIT", wbBad);
  const wbNo = await A("POST", `/leads/${lb.data.id}/win`, { ...orderBody, noOffer: true, monthlyAmount: 50, contractLengthMonths: 12 });
  ok("W3-3r: rozbudowa bez oferty (tryb zlecenia) → 201, kartoteka bez zmian", wbNo.status === 201 && objRow(oB.id).monthlyZdw === 900, wbNo);

  // =========================================================================
  // D3-9. Obniżki w „Wprowadź do kartoteki” wymagają potwierdzenia
  // =========================================================================
  const ap1 = await OFF("POST", `/orders/${wbNo.data?.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  ok("D3-9a: ZDW 900 → 50 → 409 REDUCTIONS_NEED_CONFIRM z listą, kartoteka bez zmian",
    ap1.status === 409 && ap1.code === "REDUCTIONS_NEED_CONFIRM" && (ap1.reductions ?? []).some((r: string) => /ZDW/.test(r)) && objRow(oB.id).monthlyZdw === 900, ap1);
  const ap2 = await OFF("POST", `/orders/${wbNo.data?.orderId}/apply-to-object`, { confirmEarly: true, confirmReductions: true });
  ok("D3-9b: z confirmReductions → 200, ZDW 50", ap2.status === 200 && objRow(oB.id).monthlyZdw === 50, ap2);

  // =========================================================================
  // D3-8. stateToken wiąże zlecenie
  // =========================================================================
  const oT = object(cA.id, "Obiekt token", spA.id, [{ service: "kamery", cameraCount: 4 }], { monthlyZdw: 300 });
  const mkRoz = async (cams: number) => {
    const l = await A("POST", "/leads", {
      title: `${P} roz token ${cams}`, contractorId: cA.id, objectId: oT.id, kind: "rozbudowa", services: ["kamery"], cameraCount: cams,
      estimatedMonthly: 300 + cams * 10, contractMonths: 24, serviceStartDate: NEXT_MONTH, contact: person,
    });
    return A("POST", `/leads/${l.data.id}/win`, { noOffer: true });
  };
  const x = await mkRoz(6);
  const y = await mkRoz(7);
  db.update(schema.objects).set({ monthlyZdw: 310 }).where(eq(schema.objects.id, oT.id)).run(); // ręczna zmiana biura → obie migawki nieaktualne
  const sx = await OFF("POST", `/orders/${x.data?.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  const sy = await OFF("POST", `/orders/${y.data?.orderId}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6 */);
  ok("D3-8a: oba zlecenia → 409 SNAPSHOT_STALE, różne tokeny", sx.code === "SNAPSHOT_STALE" && sy.code === "SNAPSHOT_STALE" && sx.stateToken !== sy.stateToken, [sx.code, sy.code, sx.stateToken, sy.stateToken]);
  const cross = await OFF("POST", `/orders/${y.data?.orderId}/apply-to-object`, { confirmEarly: true, confirmCurrent: true, stateToken: sx.stateToken });
  ok("D3-8b: token zlecenia X nie potwierdza zlecenia Y → 409, kartoteka bez zmian", cross.status === 409 && cross.code === "SNAPSHOT_STALE" && objRow(oT.id).cameraCount === 4, cross);
  const own2 = await OFF("POST", `/orders/${y.data?.orderId}/apply-to-object`, { confirmEarly: true, confirmCurrent: true, stateToken: sy.stateToken });
  // bughunt-11 I6 (Ekipa A2): cache flag = stan „na dziś” — 7 kamer od dnia startu (sync dzienny).
  const camsToday = objRow(oT.id).cameraCount;
  syncObjectServiceFlags(db, oT.id, NEXT_MONTH);
  ok("D3-8c: własny token Y → 200 (dziś 4 kamery, od daty zmiany 7)", own2.status === 200 && camsToday === 4 && objRow(oT.id).cameraCount === 7, { own2, camsToday });

  // =========================================================================
  // D3-2. Kosz i przegrana zamykają prośbę; technik na przegranej → 409
  // =========================================================================
  const lTrash = readyLead("Szansa do kosza", spA, uA);
  const rTrash = await A("POST", `/leads/${lTrash.id}/project-request`, {});
  const delLead = await A("DELETE", `/leads/${lTrash.id}`);
  const evT = db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, rTrash.data?.request?.eventId)).get();
  const rqT = db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, rTrash.data?.request?.id)).get();
  ok("D3-2a: szansa do kosza → prośba cancelled, zadanie techniczne cancelled", delLead.status === 200 && rqT?.status === "cancelled" && evT?.status === "cancelled", { del: delLead.status, rq: rqT?.status, ev: evT?.status });
  const lLost = readyLead("Szansa przegrana", spA, uA);
  const rLost = await A("POST", `/leads/${lLost.id}/project-request`, {});
  const lost = await A("PATCH", `/leads/${lLost.id}/stage`, { stage: "przegrany", lostReason: "cena" });
  const evL = db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, rLost.data?.request?.eventId)).get();
  ok("D3-2b: przegrana (PATCH stage) → prośba cancelled, zadanie cancelled", lost.status === 200 && evL?.status === "cancelled" &&
    db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, rLost.data?.request?.id)).get()?.status === "cancelled", { lost: lost.status, ev: evL?.status });
  const tLost = await T("POST", `/monitoring/lead-requests/${rLost.data?.request?.id}/project`, {});
  ok("D3-2c: technik: projekt z prośby przegranej szansy → 409", tLost.status === 409, tLost);
  const lLost2 = readyLead("Szansa przegrana PUT", spA, uA);
  const rLost2 = await A("POST", `/leads/${lLost2.id}/project-request`, {});
  const put2 = await A("PUT", `/leads/${lLost2.id}`, { stage: "przegrany", lostReason: "cena" });
  ok("D3-2d: przegrana przez PUT → prośba cancelled", put2.status === 200 &&
    db.select().from(schema.leadProjectRequests).where(eq(schema.leadProjectRequests.id, rLost2.data?.request?.id)).get()?.status === "cancelled", put2);
  // Prośba „pending” na szansie przegranej poza trasą (np. stary wiersz) → LEAD_CLOSED.
  const lLost3 = readyLead("Szansa przegrana ręcznie", spA, uA);
  const rLost3 = await A("POST", `/leads/${lLost3.id}/project-request`, {});
  db.update(schema.leads).set({ stage: "przegrany", lostReason: "cena", lostAt: TODAY }).where(eq(schema.leads.id, lLost3.id)).run();
  const tLost3 = await T("POST", `/monitoring/lead-requests/${rLost3.data?.request?.id}/project`, {});
  ok("D3-2e: technik: prośba pending na przegranej → 409 LEAD_CLOSED", tLost3.status === 409 && tLost3.code === "LEAD_CLOSED", tLost3);

  // =========================================================================
  // D3-3 / D3-4. Oferta z projektu: zamknięta szansa, pakiet nie-CCTV
  // =========================================================================
  const lo = readyLead("Szansa oferta z projektu", spA, uA);
  const po = await A("POST", `/leads/${lo.id}/project`, {});
  const poId = po.data?.project?.id as number;
  db.update(schema.monitoringProjects).set({ data: JSON.stringify({ cameras: [{ id: 1, type: "bullet", lat: 1, lng: 1 }] }) }).where(eq(schema.monitoringProjects.id, poId)).run();
  const pkg = db.insert(schema.offerPackages).values({ name: `${P} pakiet alarm`, category: "sswin", active: true, params: "[]" } as typeof schema.offerPackages.$inferInsert).returning().get();
  const sswin = await A("POST", `/leads/${lo.id}/offer-from-project`, { projectId: poId, packageId: pkg.id });
  ok("D3-4: pakiet kategorii sswin → 400 PACKAGE_NOT_CCTV", sswin.status === 400 && sswin.code === "PACKAGE_NOT_CCTV", sswin);
  db.update(schema.leads).set({ stage: "przegrany", lostReason: "cena", lostAt: TODAY }).where(eq(schema.leads.id, lo.id)).run();
  const ofLost = await A("POST", `/leads/${lo.id}/offer-from-project`, { projectId: poId });
  ok("D3-3a: przegrana → 409 LEAD_CLOSED", ofLost.status === 409 && ofLost.code === "LEAD_CLOSED", ofLost);
  db.update(schema.leads).set({ stage: "wygrany", wonAt: TODAY, lostReason: null, lostAt: null }).where(eq(schema.leads.id, lo.id)).run();
  const ofWon = await A("POST", `/leads/${lo.id}/offer-from-project`, { projectId: poId });
  ok("D3-3b: wygrana → 409 LEAD_CLOSED", ofWon.status === 409 && ofWon.code === "LEAD_CLOSED", ofWon);

  // =========================================================================
  // D3-5. Termin prośby i limit próśb
  // =========================================================================
  const lq = readyLead("Szansa limit", spA, uA);
  const past = await A("POST", `/leads/${lq.id}/project-request`, { dueDate: "1999-01-01" });
  ok("D3-5a: dueDate 1999-01-01 → 400 DUE_DATE_PAST", past.status === 400 && past.code === "DUE_DATE_PAST", past);
  ok("D3-5b: dueDate 2026-02-31 / 0000-00-00 → 400",
    (await A("POST", `/leads/${lq.id}/project-request`, { dueDate: "2026-02-31" })).status === 400 && (await A("POST", `/leads/${lq.id}/project-request`, { dueDate: "0000-00-00" })).status === 400);
  ok("D3-5c: dueDate 9999-12-31 → 400 DUE_DATE_TOO_FAR", (await A("POST", `/leads/${lq.id}/project-request`, { dueDate: "9999-12-31" })).code === "DUE_DATE_TOO_FAR");
  let created = 0;
  for (let i = 0; i < 5; i++) {
    const r = await A("POST", `/leads/${lq.id}/project-request`, { dueDate: TODAY });
    if (r.status === 201) created++;
    await A("DELETE", `/leads/${lq.id}/project-request`);
  }
  const lim = await A("POST", `/leads/${lq.id}/project-request`, {});
  ok("D3-5d: prośba+wycofanie w kółko — najwyżej 3 na dobę, potem 409 REQUEST_LIMIT", created === 3 && lim.status === 409 && lim.code === "REQUEST_LIMIT", { created, lim });

  // =========================================================================
  // D3-6 / D3-10. Objętość projektu, sygnatura zdjęcia
  // =========================================================================
  const fakePng = await A("POST", `/monitoring/${pid}/photos`, { data: "data:image/png;base64,aGVsbG8gd29ybGQ=" });
  ok("D3-10: zdjęcie z nagłówkiem PNG, ale bez sygnatury → 400", fakePng.status === 400, fakePng);
  const goodPng = await A("POST", `/monitoring/${pid}/photos`, { data: PNG, caption: "ok" });
  ok("D3-10b: poprawny PNG → 201", goodPng.status === 201, goodPng);
  const lv = readyLead("Szansa objętość", spA, uA);
  const pv = await A("POST", `/leads/${lv.id}/project`, {});
  const pvId = pv.data?.project?.id as number;
  // Wersje dobite tuż pod sufit 80 MiB (83 886 080 B) — wiersze wprost, trasa przyjmuje do 30 MB na żądanie.
  // [R5, D4-3] objętość liczy też pola tekstowe (nazwa, adres, notatki, oferta) — zapas 90 B liczymy
  // wprost: mały stan (≈50 B) się mieści, zdjęcie PNG (≈120 B) już nie.
  db.run(sql.raw(`INSERT INTO monitoring_snapshots (project_id, name, data) VALUES (${pvId}, 'big1', printf('%.*c', 41943000, 'x'))`));
  const usedNow = db.get<{ n: number }>(sql`SELECT
      (SELECT length(coalesce(data,'')) + length(coalesce(name,'')) + length(coalesce(address,'')) + length(coalesce(notes,'')) + length(coalesce(offer,'')) FROM monitoring_projects WHERE id = ${pvId})
      + coalesce((SELECT sum(length(data) + length(coalesce(name,''))) FROM monitoring_snapshots WHERE project_id = ${pvId}), 0) AS n`)!.n;
  const fill = 80 * 1024 * 1024 - usedNow - "big2".length - 90;
  db.run(sql.raw(`INSERT INTO monitoring_snapshots (project_id, name, data) VALUES (${pvId}, 'big2', printf('%.*c', ${fill}, 'x'))`));
  const overPhoto = await A("POST", `/monitoring/${pvId}/photos`, { data: PNG });
  ok("D3-6a: projekt przy suficie: kolejne zdjęcie → 400 PROJECT_TOO_LARGE", overPhoto.status === 400 && overPhoto.code === "PROJECT_TOO_LARGE", overPhoto);
  const overSnap = await A("POST", `/monitoring/${pvId}/snapshots`, {
    name: "s",
    data: { overlays: [{ name: "p", data: `data:image/png;base64,${"A".repeat(2_000_000)}`, sw: [50, 19], ne: [50.1, 19.1] }] },
  });
  ok("D3-6b: kolejna wersja 2 MB → 400 PROJECT_TOO_LARGE", overSnap.status === 400 && overSnap.code === "PROJECT_TOO_LARGE", overSnap.status);
  const smallState = await A("PUT", `/monitoring/${pvId}/data`, { cameras: [] });
  ok("D3-6c: mały zapis stanu (zastępuje poprzedni) nadal przechodzi → 200", smallState.status === 200, smallState);
  const bigState = await A("PUT", `/monitoring/${pvId}/data`, { overlays: [{ name: "p", data: `data:image/png;base64,${"A".repeat(2_000_000)}`, sw: [50, 19], ne: [50.1, 19.1] }] });
  ok("D3-6d: stan +2 MB ponad sufit → 400 PROJECT_TOO_LARGE", bigState.status === 400 && bigState.code === "PROJECT_TOO_LARGE", bigState.status);

  // =========================================================================
  // D3-1 — bez zmian (decyzja właściciela): autor szansy zachowuje dostęp po przekazaniu.
  // =========================================================================
  const lh = readyLead("Szansa przekazana", spA, uA);
  const ph = await A("POST", `/leads/${lh.id}/project`, {});
  db.update(schema.leads).set({ salespersonId: spB.id }).where(eq(schema.leads.id, lh.id)).run();
  ok("D3-1 (bez zmian): autor po przekazaniu nadal GET → 200", (await A("GET", `/monitoring/${ph.data?.project?.id}`)).status === 200);
  // =========================================================================
  // R5 — poprawki po 4. kontroli (docs/PIPELINE-FAZA-3-PRZEGLAD-2.md)
  // =========================================================================
  // --- K4-1: normalizacja stanu na serwerze ---------------------------------
  const lk = readyLead("Szansa R5 stan", spA, uA);
  const pk = (await A("POST", `/leads/${lk.id}/project`, {})).data?.project?.id as number;
  const evilK = `<img src=x onerror=alert(1)>`;
  const putK = await A("PUT", `/monitoring/${pk}/data`, {
    center: [50, 19], zoom: "18<b>",
    cameras: [
      { id: `x" onmouseover="a`, type: "<svg>", lat: 50, lng: 19, fov: evilK, range: "1e9", num: evilK, color: "red", group: "<g>", perimeterZone: `"><img>`, sensor: evilK, dori: evilK },
      { id: "c2", lat: "abc", lng: 19 },
    ],
    zones: [{ id: `z"><img>`, color: "#zzz", pts: [[50, 19], [50.1, 19], [50.1, 19.1]], area: evilK }],
    cables: [{ id: "k1", len: evilK, pts: [[50, 19], [50.1, 19]] }],
    points: [{ id: "p1", type: "constructor", lat: 50, lng: 19 }],
    perim: { tpl: `"><img>`, zone: "z1", overlap: evilK, mode: evilK },
    overlays: [{ data: "javascript:alert(1)", sw: [50, 19], ne: [51, 20] }],
    evilKey: evilK,
  });
  const sk = JSON.parse(projRow(pk)?.data ?? "{}");
  const ck = sk.cameras?.[0] ?? {};
  ok("R5 K4-1b: PUT /data: liczby rzutowane i przycięte, id/kolor/typ/sensor/dori znormalizowane, kamera bez współrzędnych odrzucona",
    putK.status === 200 && sk.cameras?.length === 1 && ck.num === 1 && ck.fov === 90 && ck.range === 5000 && ck.type === "bullet" && ck.id === "c0" &&
      ck.color === "#22d3ee" && ck.group === null && ck.perimeterZone === undefined && ck.sensor === '1/2.8"' && ck.dori === "det" && sk.zoom === 12,
    sk.cameras);
  ok("R5 K4-1c: obszar/odcinek/punkt/obwód/plan/klucze spoza kształtu znormalizowane",
    sk.zones?.[0]?.id === "z0" && sk.zones?.[0]?.color === "#f472b6" && sk.zones?.[0]?.area === null && sk.cables?.[0]?.len === 0 &&
      sk.points?.[0]?.type === "nvr" && sk.perim?.tpl === "" && sk.perim?.overlap === "0" && sk.perim?.mode === "overlap" &&
      sk.overlays?.length === 0 && !("evilKey" in sk),
    sk);
  const snapBad = await A("POST", `/monitoring/${pk}/snapshots`, { name: "zły", data: "{nie json" });
  const snapOk = await A("POST", `/monitoring/${pk}/snapshots`, { name: "ok", data: JSON.stringify({ cameras: [{ id: "a", lat: 50, lng: 19, num: evilK }] }) });
  const snapRow = db.select().from(schema.monitoringSnapshots).where(eq(schema.monitoringSnapshots.projectId, pk)).all().find((r) => r.name === "ok");
  ok("R5 K4-1d: wersja: nieprawidłowy JSON → 400; poprawna → stan znormalizowany (num liczbą)",
    snapBad.status === 400 && snapOk.status === 201 && JSON.parse(snapRow?.data ?? "{}").cameras?.[0]?.num === 1, { snapBad, snapOk: snapOk.status });
  // Wierność: każdy zapisany stan z kopii bazy (projekty i wersje) przechodzi normalizację BEZ ZMIAN.
  const allStates = db.all<{ id: number; data: string }>(sql`SELECT id, data FROM monitoring_projects WHERE length(data) > 2 AND id <= ${PRE_MAX_PROJECT}
    UNION ALL SELECT -id, data FROM monitoring_snapshots WHERE id <= ${PRE_MAX_SNAPSHOT}`);
  // Porównanie bez kolejności kluczy (normalizacja buduje obiekt w stałej kolejności pól).
  const canon = (v: unknown): string =>
    Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);
  const drift = allStates.filter((r) => {
    try {
      const d = JSON.parse(r.data);
      const n = sanitizeProjectState(d);
      return ["cameras", "points", "zones", "cables", "camGroups", "nvrs", "overlays"].some((k) => d[k] !== undefined && canon(d[k]) !== canon(n[k]));
    } catch {
      return false;
    }
  });
  ok(`R5 K4-1e: ${allStates.length} prawdziwych stanów z kopii — normalizacja niczego nie zmienia`, drift.length === 0, drift.map((r) => r.id));
  // Designer: skrypty się parsują, wejście przez sanitizeState, tryb tylko do odczytu (W6) obecny.
  const designer = readFileSync(new URL("../frontend/public/monitoring/designer.html", import.meta.url), "utf8");
  const dScripts = [...designer.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter((m) => !/\bsrc=/.test(m[1])).map((m) => m[2]);
  let parseErr: string | null = null;
  for (const src of dScripts) {
    try {
      new vm.Script(src);
    } catch (e) {
      parseErr = String(e);
    }
  }
  ok("R5 K4-1f: designer: skrypty się parsują, loadState zaczyna od sanitizeState, esc() przy numerze/polu/zasięgu w liście",
    parseErr === null && /function loadState\(raw\)\{\s*const d=sanitizeState\(raw\);/.test(designer) && !/\$\{c\.num\}/.test(designer) && !/\$\{c\.fov\}/.test(designer) && !/\$\{t\.id\}/.test(designer),
    parseErr);
  ok("R5 W6: designer ma tryb tylko do odczytu i ekran „Brak dostępu do projektu”",
    /function enableReadOnly\(\)/.test(designer) && /Brak dostępu do projektu/.test(designer) && /if\(READONLY\)\{updateCounts\(\);return;\}/.test(designer));

  // --- W4-1a: zakresy „po zmianie” — wszyscy, także admin ---------------------
  const cR5 = contractor("Klient R5", spA.id);
  const oNeg = object(cR5.id, "Obiekt R5 ujemny", spA.id, [{ service: "kamery", cameraCount: 4, endDate: oldEnd }, { service: "gi", endDate: oldEnd }], { monthlyZdw: 400, monthlyGi: 300, expectedEndDate: oldEnd });
  const lNeg = await ADM("POST", "/leads", { title: `${P} R5 ujemny`, contractorId: cR5.id, objectId: oNeg.id, kind: "odnowienie", contact: person });
  const snapNeg = JSON.stringify(objRow(oNeg.id));
  const neg1 = await ADM("POST", `/leads/${lNeg.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 12, monthlyAmount: 100 });
  ok("R5 W4-1a: admin: łącznie 100 przy GI 300 (ZDW wyszedłby −200) → 400, obiekt bez zmian", neg1.status === 400 && /ujemny/.test(neg1.error ?? "") && JSON.stringify(objRow(oNeg.id)) === snapNeg, neg1);
  const neg2 = await ADM("POST", `/leads/${lNeg.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 12, monthlyAmount: 700, changes: { monthlyZdw: -50 } });
  ok("R5 W4-1a2: admin: changes.monthlyZdw −50 → 400, obiekt bez zmian", neg2.status === 400 && JSON.stringify(objRow(oNeg.id)) === snapNeg, neg2);
  const neg3 = await ADM("POST", `/leads/${lNeg.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 12, monthlyAmount: 700, changes: { monthlyGi: 9_000_000 } });
  ok("R5 W4-1a3: admin: changes.monthlyGi 9 mln → 400", neg3.status === 400 && JSON.stringify(objRow(oNeg.id)) === snapNeg, neg3);
  const neg4 = await ADM("POST", `/leads/${lNeg.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 12, monthlyAmount: 700, changes: { cameraCount: 99999 } });
  ok("R5 W4-1a4: admin: changes.cameraCount 99999 → 400", neg4.status === 400 && JSON.stringify(objRow(oNeg.id)) === snapNeg, neg4);
  const preNeg = await ADM("GET", `/leads/${lNeg.data.id}/win-prefill?noOffer=1`);
  ok("R5 W4-1a5: win-prefill dla admina → 200, writeBlock null (biuro może)", preNeg.status === 200 && preNeg.data?.writeBlock == null, preNeg.status);

  // --- D4-7: linia GI kończącej się usługi po odnowieniu ----------------------
  const giEndR5 = addMonths(NEXT_MONTH, 2);
  const oGi = object(cR5.id, "Obiekt R5 GI", spA.id, [{ service: "kamery", cameraCount: 8, endDate: oldEnd }, { service: "gi", endDate: giEndR5 }], { monthlyZdw: 400, monthlyGi: 100, expectedEndDate: oldEnd });
  const lGi = await ADM("POST", "/leads", { title: `${P} R5 GI`, contractorId: cR5.id, objectId: oGi.id, kind: "odnowienie", contact: person });
  const ofGi = offerWith(lGi.data.id, [{ category: "cctv", monthly: 450 }], { contractMonths: 24 });
  const preGi = await ADM("GET", `/leads/${lGi.data.id}/win-prefill?offerId=${ofGi.id}`);
  ok("R5 D4-7a: prefill odnowienia pokazuje wyzerowanie GI (usługa kończy się przed nowym końcem)",
    preGi.data?.changes?.after?.monthlyGi === 0 && (preGi.data?.changes?.labels ?? []).some((l: string) => /Abonament GI .* → 0 zł \(usługa kończy się/.test(l)), preGi.data?.changes);
  const winGi = await ADM("POST", `/leads/${lGi.data.id}/win`, { offerId: ofGi.id, serviceStartDate: NEXT_MONTH, contractLengthMonths: 24, monthlyAmount: 450 });
  const histGi = db.select().from(schema.objectHistory).where(eq(schema.objectHistory.objectId, oGi.id)).all().at(-1);
  ok("R5 D4-7b: po odnowieniu monthly_gi = 0 (okres GI nieprzedłużony), wpis w historii",
    winGi.status === 201 && objRow(oGi.id).monthlyGi === 0 && periodsOf(oGi.id).find((p) => p.service === "gi")?.endDate === giEndR5 && /GI .* → 0 zł/.test(histGi?.description ?? ""),
    { winGi: winGi.status, obj: objRow(oGi.id).monthlyGi, hist: histGi?.description });
  const oGi2 = object(cR5.id, "Obiekt R5 GI razem", spA.id, [{ service: "kamery", cameraCount: 8, endDate: oldEnd }, { service: "gi", endDate: oldEnd }], { monthlyZdw: 400, monthlyGi: 100, expectedEndDate: oldEnd });
  const lGi2 = await ADM("POST", "/leads", { title: `${P} R5 GI2`, contractorId: cR5.id, objectId: oGi2.id, kind: "odnowienie", contact: person });
  const winGi2 = await ADM("POST", `/leads/${lGi2.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 24, monthlyAmount: 500 });
  ok("R5 D4-7c: GI kończące się razem z umową — przedłużone, linia zostaje (100)", winGi2.status === 201 && objRow(oGi2.id).monthlyGi === 100, winGi2);

  // --- D4-1: pola oferty projektu --------------------------------------------
  const offNum = await A("PUT", `/monitoring/${pk}`, { offer: { summary: 5 } });
  const offArr = await A("PUT", `/monitoring/${pk}`, { offer: [1, 2] });
  ok("R5 D4-1a: PUT oferta z polem nie-tekstem / tablicą → 400", offNum.status === 400 && offArr.status === 400, [offNum, offArr]);
  db.update(schema.monitoringProjects).set({ offer: JSON.stringify({ summary: 5, callout: { a: 1 }, kicker: null }) }).where(eq(schema.monitoringProjects.id, pk)).run();
  const offPage = await ADM("GET", `/monitoring/${pk}/offer`, undefined, true);
  ok("R5 D4-1b: zapisana oferta z liczbą/obiektem w polu (stare dane) → strona 200, nie 500", offPage.status === 200, offPage.status);
  const offOk = await A("PUT", `/monitoring/${pk}`, { offer: { summary: "- punkt", kicker: "Wizja" } });
  ok("R5 D4-1c: poprawna oferta → 200", offOk.status === 200, offOk);

  // --- D4-3: limity pól tekstowych i objętość z tekstami ----------------------
  const ph3 = await A("POST", `/monitoring/${pk}/photos`, { data: PNG });
  const lim3 = [
    (await A("PUT", `/monitoring/${pk}`, { notes: "x".repeat(20_001) })).status,
    (await A("PUT", `/monitoring/${pk}`, { name: "x".repeat(501) })).status,
    (await A("PUT", `/monitoring/photos/${ph3.data?.id}`, { caption: "x".repeat(501) })).status,
  ];
  ok("R5 D4-3a: notatki 20 001 znaków → 400; nazwa 501 → 400; podpis zdjęcia 501 → 400", ph3.status === 201 && lim3.every((x) => x === 400), [ph3.status, lim3]);
  ok("R5 D4-3b: nazwa wersji 501 znaków → 400", (await A("POST", `/monitoring/${pk}/snapshots`, { name: "x".repeat(501), data: { cameras: [] } })).status === 400);
  const lvol = readyLead("Szansa R5 objętość", spA, uA);
  const pvol = (await A("POST", `/leads/${lvol.id}/project`, {})).data?.project?.id as number;
  db.run(sql.raw(`INSERT INTO monitoring_snapshots (project_id, name, data) VALUES (${pvol}, 'big', printf('%.*c', ${80 * 1024 * 1024 - 15_000}, 'x'))`));
  const notesOver = await A("PUT", `/monitoring/${pvol}`, { notes: "n".repeat(19_000) });
  ok("R5 D4-3c: notatki 19 000 znaków przy projekcie 15 kB pod sufitem → 400 PROJECT_TOO_LARGE (tekst się liczy)", notesOver.status === 400 && notesOver.code === "PROJECT_TOO_LARGE", notesOver);
  ok("R5 D4-3d: krótkie notatki nadal → 200", (await A("PUT", `/monitoring/${pvol}`, { notes: "ok" })).status === 200);

  // --- D4-4: handlowiec nie kasuje wersji/zdjęć/planów projektu technika -----
  const tSnap = await T("POST", `/monitoring/${techProj}/snapshots`, { name: "wersja technika", data: { cameras: [] } });
  const tPhoto = await T("POST", `/monitoring/${techProj}/photos`, { data: PNG });
  const tOv = await T("POST", `/monitoring/${techProj}/overlays`, { data: PNG, swLat: 50, swLng: 19, neLat: 50.1, neLng: 19.1 });
  const dS = await A("DELETE", `/monitoring/snapshots/${tSnap.data?.id}`);
  const dP = await A("DELETE", `/monitoring/photos/${tPhoto.data?.id}`);
  const dO = await A("DELETE", `/monitoring/overlays/${tOv.data?.id}`);
  ok("R5 D4-4a: A: DELETE wersji / zdjęcia / planu w projekcie technika → 403 PROJECT_NOT_OWN",
    [dS, dP, dO].every((r) => r.status === 403 && r.code === "PROJECT_NOT_OWN"), { s: [tSnap.status, tPhoto.status, tOv.status], d: [dS, dP, dO] });
  const ownSnap = await A("POST", `/monitoring/${pk}/snapshots`, { name: "moja", data: { cameras: [] } });
  ok("R5 D4-4b: A: DELETE wersji WŁASNEGO projektu → 200", (await A("DELETE", `/monitoring/snapshots/${ownSnap.data?.id}`)).status === 200);
  ok("R5 D4-4c: technik kasuje swoją wersję → 200", (await T("DELETE", `/monitoring/snapshots/${tSnap.data?.id}`)).status === 200);

  // --- D4-6: luźny projekt kogoś innego sprzed prośby ------------------------
  // Konto B — A wyczerpało już dobowy limit próśb na autora (D4-5).
  const Bc = clientFor(uB);
  const lr6 = readyLead("Szansa R5 luźny", spB, uB);
  const rq6 = await Bc("POST", `/leads/${lr6.id}/project-request`, {});
  const oldLoose = db.insert(schema.monitoringProjects).values({ name: `${P} luźny cudzy`, address: "", data: "{}", createdBy: uAdm.id, createdAt: "2020-01-01 00:00:00" }).returning().get();
  const att6 = await T("POST", `/monitoring/lead-requests/${rq6.data?.request?.id}/project`, { projectId: oldLoose.id });
  ok("R5 D4-6a: projekt bez obiektu, cudzy i sprzed prośby → 409 PROJECT_NOT_ATTACHABLE, bez szansy",
    att6.status === 409 && att6.code === "PROJECT_NOT_ATTACHABLE" && projRow(oldLoose.id)?.leadId == null, att6);
  const ownOld = db.insert(schema.monitoringProjects).values({ name: `${P} luźny technika`, address: "", data: "{}", createdBy: uT.id, createdAt: "2020-01-01 00:00:00" }).returning().get();
  const att6b = await T("POST", `/monitoring/lead-requests/${rq6.data?.request?.id}/project`, { projectId: ownOld.id });
  ok("R5 D4-6b: własny (starszy) projekt technika bez obiektu → 201", att6b.status === 201 && projRow(ownOld.id)?.leadId === lr6.id, att6b);

  // --- D4-5: limit próśb na autora --------------------------------------------
  const uC = makeUser("C", SALES);
  const spC = db.insert(schema.salespeople).values({ firstName: "C", lastName: `${P}C`, userId: uC.id }).returning().get();
  const C = clientFor(uC);
  const fillLead = readyLead("Szansa R5 limit wypełniacz", spC, uC);
  for (let i = 0; i < 10; i++) db.insert(schema.leadProjectRequests).values({ leadId: fillLead.id, requestedBy: uC.id, status: "cancelled" }).run();
  const limR5 = await C("POST", `/leads/${readyLead("Szansa R5 limit nowa", spC, uC).id}/project-request`, {});
  ok("R5 D4-5: 10 próśb autora z doby (na innych szansach) → 409 REQUEST_LIMIT na nowej szansie", limR5.status === 409 && limR5.code === "REQUEST_LIMIT", limR5);

  // =========================================================================
  // R6 — ostatnie poprawki po 5. kontroli (docs/PIPELINE-FAZA-3-PRZEGLAD-3.md)
  // =========================================================================
  // W5-1: zero / false / pusty string to wartości, nie „brak” — serwer zostawia je bez zmian.
  const zeroState = {
    center: [50, 19], zoom: 18, base: "Mapa OSM", seq: { cam: 0, pt: { nvr: 0 }, zone: 0, grp: 0 }, info: "", pricePerM: "0", slack: "0",
    objPin: null, autoRenumber: false, layerToggles: { analytics: false, visibility: false, blind: false }, camNoneCollapsed: false,
    cameras: [{ id: "c0", num: 0, name: "", type: "bullet", lat: 50, lng: 19, az: 0, fov: 1, range: 0, height: 0, mpx: null, focal: null, sensor: '1/2.8"', dori: "det",
      ir: 0, sky: 0, tilt: 0, tiltAuto: false, model: "", notes: "", color: "#000000", group: null }],
    camGroups: [{ id: "g0", name: "", color: "#000000", collapsed: false }],
    points: [{ id: "p0", num: 0, type: "nvr", name: "", lat: 50, lng: 19 }], cables: [{ id: "k0", label: "", len: 0, pts: [[50, 19], [50, 19.001]] }],
    zones: [], perim: { tpl: "", zone: "", overlap: "0", mode: "overlap" },
  };
  const zs = sanitizeProjectState(JSON.parse(JSON.stringify(zeroState)));
  ok("R6 W5-1a: stan z zerami/false/pustymi napisami przechodzi normalizację serwera bez zmian", JSON.stringify(zs) === JSON.stringify(zeroState), zs);
  const zPut = await A("PUT", `/monitoring/${pk}/data`, zeroState);
  const zRow = JSON.parse(projRow(pk)?.data ?? "{}");
  ok("R6 W5-1b: PUT /data: slack \"0\", pricePerM \"0\", info \"\", autoRenumber false, warstwy false zostają",
    zPut.status === 200 && zRow.slack === "0" && zRow.pricePerM === "0" && zRow.info === "" && zRow.autoRenumber === false && zRow.layerToggles?.blind === false && zRow.cameras?.[0]?.tiltAuto === false && zRow.cameras?.[0]?.az === 0,
    zRow);
  ok("R6 W5-1c: designer: loadState nie zamienia 0 % zapasu ani ceny 0 na domyślne",
    designer.includes("el('cableSlack').value=d.slack==null?10:d.slack") && designer.includes("el('pricePerM').value=d.pricePerM==null?'':d.pricePerM") && !/d\.slack\|\|10/.test(designer));
  // D5-2: podkład z nazwą z prototypu → pomijany (designer zostaje przy domyślnym, projekt się otwiera).
  ok("R6 D5-2: base „constructor” / „__proto__” / „toString” pominięte, prawdziwa nazwa zostaje",
    ["constructor", "__proto__", "toString", "hasOwnProperty"].every((b) => !("base" in sanitizeProjectState(JSON.parse(`{"base":${JSON.stringify(b)}}`)))) &&
      sanitizeProjectState({ base: "Google Hybryda (sat + nazwy)" }).base === "Google Hybryda (sat + nazwy)" && sanitizeProjectState({ base: "__none__" }).base === "__none__");
  // D5-3: kamera bez az/fov/range nie wywraca mapy oferty — skrypt liczy na num().
  const offNoAz = renderOffer({ ...fake, data: JSON.stringify({ cameras: [{ lat: 50, lng: 19, num: 1 }, { lat: "x", lng: 19 }] }) } as unknown as MonitoringProject, [] as MonitoringPhoto[]);
  ok("R6 D5-3: oferta: kamera bez az — współrzędne/az/fov/range przez num(), per-kamera try/catch",
    /az:num\(c0\.az\)/.test(offNoAz) && /fov:Math\.min\(360,num\(c0\.fov\)>0\?num\(c0\.fov\):90\)/.test(offNoAz) && /\}catch\(e\)\{\}\s*\}\);/.test(offNoAz));
  // D5-4: `true`, `[500]`, "0x1F4" nie są liczbami w kwotach/zakresach wygranej.
  ok("R6 D5-4a: amountError/monthsError: true, [500], \"0x1F4\", \"1e3\" → błąd; 150, \"150\", \"12.5\", 24 → OK",
    [true, [500], "0x1F4", "1e3", {}].every((v) => amountError(v, "x") != null) && [true, [12]].every((v) => monthsError(v, "x") != null) &&
      [150, "150", "12.5", 0].every((v) => amountError(v, "x") == null) && monthsError(24, "x") == null && monthsError("24", "x") == null);
  const cR6 = contractor("Klient R6", spA.id);
  const oT6 = object(cR6.id, "Obiekt R6 typy", spA.id, [{ service: "kamery", cameraCount: 4, endDate: oldEnd }], { monthlyZdw: 400, expectedEndDate: oldEnd });
  const lT6 = await ADM("POST", "/leads", { title: `${P} R6 typy`, contractorId: cR6.id, objectId: oT6.id, kind: "odnowienie", contact: person });
  const snapT6 = JSON.stringify(objRow(oT6.id));
  const t6a = await ADM("POST", `/leads/${lT6.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: true, monthlyAmount: 500 });
  const t6b = await ADM("POST", `/leads/${lT6.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 12, monthlyAmount: 500, monthlyGi: true });
  const t6c = await ADM("POST", `/leads/${lT6.data.id}/win`, { noOffer: true, serviceStartDate: NEXT_MONTH, contractLengthMonths: 12, monthlyAmount: "0x1F4" });
  ok("R6 D5-4b: admin, odnowienie: contractLengthMonths true / monthlyGi true / monthlyAmount \"0x1F4\" → 400, obiekt bez zmian",
    [t6a, t6b, t6c].every((r) => r.status === 400) && JSON.stringify(objRow(oT6.id)) === snapT6, [t6a, t6b, t6c]);
  // W5-2: rozbudowa handlowca bez oferty — szansa z kwotą 1 zł (przyrost), w arkuszu poprawne 150 zł przy GI 100.
  const oW52 = object(cR6.id, "Obiekt R6 rozbudowa", spA.id, [{ service: "kamery", cameraCount: 8, endDate: oldEnd }, { service: "gi", endDate: oldEnd }], { monthlyZdw: 400, monthlyGi: 100, expectedEndDate: oldEnd });
  const snapW52 = JSON.stringify(objRow(oW52.id));
  const lW52 = await A("POST", "/leads", { title: `${P} R6 rozbudowa`, contractorId: cR6.id, objectId: oW52.id, kind: "rozbudowa", contact: person, services: ["kamery"], cameraCount: 12, estimatedMonthly: 1 });
  const wW52 = await A("POST", `/leads/${lW52.data?.id}/win`, { ...orderBody, noOffer: true, monthlyAmount: 150, contractLengthMonths: 12, cameraCount: 12 });
  ok("R6 W5-2: handlowiec, rozbudowa bez oferty: szansa 1 zł, arkusz 150 zł, GI 100 → 201 i zlecenie, kartoteka bez zmian",
    lW52.status === 201 && wW52.status === 201 && wW52.data?.orderId != null && JSON.stringify(objRow(oW52.id)) === snapW52, { lW52: lW52.status, wW52 });
  const wW52neg = await A("POST", `/leads/${(await A("POST", "/leads", { title: `${P} R6 rozbudowa neg`, contractorId: cR6.id, objectId: oW52.id, kind: "rozbudowa", contact: person, services: ["kamery"], cameraCount: 12, estimatedMonthly: 1 })).data?.id}/win`,
    { ...orderBody, noOffer: true, monthlyAmount: 50, contractLengthMonths: 12, cameraCount: 12 });
  ok("R6 W5-2b: ten sam przypadek, ale arkusz 50 zł przy GI 100 → nadal 400 (ujemny ZDW z arkusza)", wW52neg.status === 400 && /ujemn/.test(wW52neg.error ?? ""), wW52neg);
} catch (e) {
  console.error(e);
  failures++;
}


console.log(failures ? `\n${failures} niepowodzeń` : "\nWszystkie testy przeszły.");
process.exit(failures ? 1 : 0);
