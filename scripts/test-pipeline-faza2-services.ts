/**
 * Pipeline leadów — Faza 2, agent S2 (docs/PIPELINE-FAZA-2-KONTRAKT.md): rejestr usług + nowe kolumny.
 *   1. rejestr usług (klucze, etykiety, mapowania oferta → usługa, CMA, aliasy „ochrona” → ofi),
 *   2. czyste funkcje: flagi z okresów, waga CMA (KD i wideoweryfikacja = 1), split abonamentu
 *      („sama GI” → monthly_gi), stary typ obiektu, czysty adres bez województwa,
 *   3. `POST/PUT/GET /leads` — nowe pola, walidacja, „ochrona” → `ofi`, filtr `?service=`,
 *      kontakt na obiekcie tylko z tej szansy/klienta, NIP → adres z wykazu VAT (mock MF),
 *      `nip-check?registry=1`,
 *   4. szansa → `win-prefill` → `win` → obiekt → `object_services` i flagi dla NOWYCH usług
 *      (KD, wideoweryfikacja, GI), dane z nowych pól szansy na zleceniu i w kartotece,
 *   5. OFI i grupa interwencyjna NIEZALEŻNIE (flaga zlecenia, flagi obiektu, linia abonamentu),
 *   6. `PUT /objects/:id` (rodzaj obiektu, abonament GI, okresy nowych usług), `?service=kd`,
 *      analityka `?service=gi`,
 *   7. migracja 0123 na STAREJ bazie (świeża baza zmigrowana do 0122 + dane, potem 0123):
 *      „ochrona” → „ofi” bez duplikatów, nic nie ginie, nowe kolumny z wartościami domyślnymi.
 *
 *   MF_OFFLINE=1 npx tsx scripts/test-on-copy.ts scripts/test-pipeline-faza2-services.ts
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or } from "drizzle-orm";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import objectsRoutes from "../src/routes/objects.js";
import analyticsRoutes from "../src/routes/analytics.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { setMfFetch, clearMfCache } from "../src/lib/mf-whitelist.js";
import {
  CMA_SERVICE_KEYS,
  OFFER_CATEGORY_TO_SERVICE,
  SERVICE_KEYS,
  SERVICE_LABELS,
  SERVICE_REGISTRY,
  normalizeServiceKey,
  servicesFromObjectFlags,
} from "../src/lib/service-registry.js";
import { flagsFromServices, legacyObjectType, OBJECT_SERVICE_KINDS } from "../src/lib/object-services.js";
import { serviceUnits } from "../src/lib/object-personnel-cost.js";
import { splitAbonament, hasZdwService } from "../src/lib/abonament-split.js";
import { cleanAddressLine } from "../src/lib/maps-url.js";
import { LEAD_SERVICES, OFFER_SECTION_CATEGORIES } from "../src/db/schema.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 700)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__PF2S_TEST__";

function cleanup(): void {
  const leadIds = db.select({ id: schema.leads.id }).from(schema.leads).where(like(schema.leads.title, `%${PREFIX}%`)).all().map((r) => r.id);
  const contractorIds = db
    .select({ id: schema.contractors.id })
    .from(schema.contractors)
    .where(like(schema.contractors.name, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  if (leadIds.length) db.update(schema.leads).set({ orderId: null, objectId: null, siteContactId: null }).where(inArray(schema.leads.id, leadIds)).run();
  const orderConds = [like(schema.orders.objectName, `%${PREFIX}%`)];
  if (leadIds.length) orderConds.push(inArray(schema.orders.leadId, leadIds));
  if (contractorIds.length) orderConds.push(inArray(schema.orders.payerContractorId, contractorIds));
  const orderIds = db.select({ id: schema.orders.id }).from(schema.orders).where(or(...orderConds)).all().map((r) => r.id);
  if (orderIds.length) db.delete(schema.orders).where(inArray(schema.orders.id, orderIds)).run();
  if (leadIds.length) {
    db.delete(schema.contacts).where(inArray(schema.contacts.leadId, leadIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "lead"), inArray(schema.activityLog.entityId, leadIds))).run();
    db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
  }
  if (contractorIds.length) {
    const objIds = db.select({ id: schema.objects.id }).from(schema.objects).where(inArray(schema.objects.contractorId, contractorIds)).all().map((r) => r.id);
    if (objIds.length) {
      db.delete(schema.activityLog).where(inArray(schema.activityLog.objectId, objIds)).run();
      db.delete(schema.objectHistory).where(inArray(schema.objectHistory.objectId, objIds)).run();
      db.delete(schema.objectServices).where(inArray(schema.objectServices.objectId, objIds)).run();
      db.delete(schema.objects).where(inArray(schema.objects.id, objIds)).run();
    }
    db.delete(schema.contacts).where(inArray(schema.contacts.contractorId, contractorIds)).run();
    db.delete(schema.contractors).where(inArray(schema.contractors.id, contractorIds)).run();
  }
  db.delete(schema.salespeople).where(like(schema.salespeople.lastName, `${PREFIX}%`)).run();
  for (const u of db.select().from(schema.users).where(like(schema.users.email, `${PREFIX}%`)).all()) {
    db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id)).run();
    db.delete(schema.activityLog).where(eq(schema.activityLog.userId, u.id)).run();
  }
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();
}
cleanup();

function makeUser(suffix: string, permissions: PermissionMap, role: "user" | "admin" = "user"): User {
  return db
    .insert(schema.users)
    .values({ email: `${PREFIX}${suffix}@example.invalid`, passwordHash: "x", displayName: `${PREFIX}${suffix}`, role, permissions: JSON.stringify(permissions) })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: any; error?: string; missing?: string[] };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/objects", objectsRoutes);
  app.route("/api/analytics", analyticsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, ...(json ?? {}) } as Res;
  };
}

const usedNips = new Set<string>();
function freshNip(): string {
  for (let i = 0; i < 100000; i++) {
    const base = String(Math.floor(100000000 + Math.random() * 899999999));
    for (let d = 0; d <= 9; d++) {
      const nip = `${base}${d}`;
      if (!validateNIP(nip) || usedNips.has(nip)) continue;
      if (db.select({ id: schema.contractors.id }).from(schema.contractors).where(eq(schema.contractors.nip, nip)).get()) continue;
      usedNips.add(nip);
      return nip;
    }
  }
  throw new Error("brak wolnego NIP-u");
}

const SALES: PermissionMap = {
  "handlowy/pulpit": "edit",
  "handlowy/leady": "edit",
  "handlowy/kontakty": "edit",
};
const admin = makeUser("admin", {}, "admin");
const rep = makeUser("rep", SALES);
const spRep = db.insert(schema.salespeople).values({ firstName: "Rafał", lastName: `${PREFIX}R`, userId: rep.id }).returning().get();
const REP = clientFor(rep);
const ADM = clientFor(admin);

const objectServicesOf = (objectId: number) =>
  db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, objectId)).all();
const objectRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
const orderRow = (id: number) => db.select().from(schema.orders).where(eq(schema.orders.id, id)).get()!;

try {
  // =========================================================================
  // 1. Rejestr usług
  // =========================================================================
  ok("1a: 7 usług w kolejności UI", SERVICE_KEYS.join() === "kamery,sswin,wideorecepcja,wideoweryfikacja,kd,ofi,gi", SERVICE_KEYS);
  ok("1b: szansa i obiekt mają TEN SAM słownik (bez „ochrona”)",
    LEAD_SERVICES.join() === SERVICE_KEYS.join() && OBJECT_SERVICE_KINDS.join() === SERVICE_KEYS.join() && !(LEAD_SERVICES as readonly string[]).includes("ochrona"));
  ok("1c: etykiety: KD = Kontrola dostępu, GI = Grupa interwencyjna, OFI = Ochrona fizyczna",
    SERVICE_LABELS.kd === "Kontrola dostępu" && SERVICE_LABELS.gi === "Grupa interwencyjna" && SERVICE_LABELS.ofi === "Ochrona fizyczna");
  ok("1d: CMA obsługuje kamery, SSWiN, WR, WW, KD — nie OFI i nie GI",
    CMA_SERVICE_KEYS.join() === "kamery,sswin,wideorecepcja,wideoweryfikacja,kd", CMA_SERVICE_KEYS);
  ok("1e: GI ma własną linię abonamentu", SERVICE_REGISTRY.find((d) => d.key === "gi")?.abonamentLine === "gi");
  ok("1f: kategoria oferty → usługa (cctv→kamery, kd→kd, gi→gi, abonament→null)",
    OFFER_CATEGORY_TO_SERVICE.cctv === "kamery" && OFFER_CATEGORY_TO_SERVICE.kd === "kd" && OFFER_CATEGORY_TO_SERVICE.gi === "gi" &&
      OFFER_CATEGORY_TO_SERVICE.wideoweryfikacja === "wideoweryfikacja" && OFFER_CATEGORY_TO_SERVICE.abonament === null);
  ok("1g: każda kategoria usługowa istnieje w słowniku sekcji oferty",
    SERVICE_REGISTRY.every((d) => !d.offerCategory || (OFFER_SECTION_CATEGORIES as readonly string[]).includes(d.offerCategory)));
  ok("1h: alias „ochrona” → ofi, nieznana → null", normalizeServiceKey("ochrona") === "ofi" && normalizeServiceKey("xyz") === null);
  ok("1i: usługi z flag obiektu w kolejności rejestru",
    servicesFromObjectFlags({ hasGi: true, hasCameras: true, hasKd: true }).join() === "kamery,kd,gi");

  // =========================================================================
  // 2. Czyste funkcje
  // =========================================================================
  const fl = flagsFromServices([
    { service: "kd", startDate: "2020-01-01" },
    { service: "gi", startDate: "2020-01-01" },
    { service: "wideoweryfikacja", startDate: "2020-01-01", endDate: "2020-12-31" },
    { service: "kamery", startDate: "2020-01-01", cameraCount: 3 },
  ]);
  ok("2a: flagi z okresów — KD i GI aktywne, zakończona WW nie", fl.hasKd && fl.hasGi && !fl.hasVideoverification && fl.cameraCount === 3, fl);
  ok("2b: waga CMA: KD 1 + WW 1 + 3 kamery = 5",
    serviceUnits({ hasSswin: false, hasCameras: true, cameraCount: 3, hasVideoreception: false, hasKd: true, hasVideoverification: true }) === 5);
  ok("2c: GI nie ma wagi CMA", serviceUnits({ hasSswin: false, hasCameras: false, cameraCount: null, hasVideoreception: false, hasGi: true } as never) === 0);
  ok("2d: sama GI → kwota na linię GI",
    (() => { const r = splitAbonament({ monthlyValue: 300, hasOfi: false, hasCameras: false, hasSswin: false, hasVideoreception: false, hasGi: true }); return r.monthlyGi === 300 && r.monthlyZdw === null && r.source === "sama-gi"; })());
  ok("2e: KD liczy się jako usługa ZDW (CMA)", hasZdwService({ hasCameras: false, hasSswin: false, hasVideoreception: false, hasKd: true }));
  ok("2f: OFI + KD → kwota nie idzie w całości do OFI (mieszany)",
    splitAbonament({ monthlyValue: 500, hasOfi: true, hasCameras: false, hasSswin: false, hasVideoreception: false, hasKd: true }).source !== "sama-ofi");
  ok("2g: wideoweryfikacja → stary typ „monitoring”; sama KD/GI → domyślny", legacyObjectType({ hasVideoverification: true }) === "monitoring" && legacyObjectType({ hasGi: true, hasSswin: true }) === "alarm");
  ok("2h: czysty adres — bez województwa i „Polska”",
    cleanAddressLine("ul. Prosta 51, Kielce, świętokrzyskie") === "ul. Prosta 51, Kielce" &&
      cleanAddressLine("Rynek 1, Kraków, województwo małopolskie, Polska") === "Rynek 1, Kraków" &&
      cleanAddressLine("ul. Mazowiecka 3, Warszawa") === "ul. Mazowiecka 3, Warszawa" &&
      cleanAddressLine(null) === null);

  // =========================================================================
  // 3. POST/PUT/GET /leads — nowe pola
  // =========================================================================
  const client = db.insert(schema.contractors).values({ name: `${PREFIX} Klient`, nip: freshNip(), salespersonId: spRep.id, email: "biuro@example.invalid" }).returning().get();
  const clientContact = db.insert(schema.contacts).values({ contractorId: client.id, firstName: "Kasia", lastName: `${PREFIX}Klient`, phone: "600100200", email: "kasia@example.invalid" }).returning().get();
  const otherClient = db.insert(schema.contractors).values({ name: `${PREFIX} Inny`, nip: freshNip() }).returning().get();
  const foreignContact = db.insert(schema.contacts).values({ contractorId: otherClient.id, firstName: "Obcy", lastName: `${PREFIX}X`, phone: "600000000" }).returning().get();

  const created = await REP("POST", "/leads", {
    title: `${PREFIX} Szansa pola`,
    contractorId: client.id,
    services: ["kamery", "ochrona", "gi", "kd", "wideoweryfikacja", "ofi"],
    kind: "rozbudowa",
    plannedObjectName: `${PREFIX} Magazyn Północ`,
    installationType: "takeover",
    invoiceEmail: "faktury@example.invalid",
    siteContactId: clientContact.id,
    serviceStartDate: "2027-01-15",
    contractMonths: 36,
    cameraCount: 12,
    address: "ul. Długa 5, Łódź, łódzkie, Polska",
  });
  ok("3a: POST z nowymi polami → 201", created.status === 201, created);
  const L = created.data;
  ok("3b: „ochrona” zapisana jako „ofi”, bez duplikatu", L?.services?.join() === "kamery,ofi,gi,kd,wideoweryfikacja", L?.services);
  ok("3c: nowe pola wracają w LeadJson",
    L?.kind === "rozbudowa" && L?.plannedObjectName === `${PREFIX} Magazyn Północ` && L?.installationType === "takeover" &&
      L?.invoiceEmail === "faktury@example.invalid" && L?.siteContactId === clientContact.id && L?.serviceStartDate === "2027-01-15" &&
      L?.contractMonths === 36 && L?.cameraCount === 12, L);
  ok("3d: siteContactName z kontaktu", L?.siteContactName === `Kasia ${PREFIX}Klient`, L?.siteContactName);
  ok("3e: adres szansy bez województwa i „Polska”", L?.address === "ul. Długa 5, Łódź", L?.address);
  ok("3f: domyślny rodzaj szansy = nowy_obiekt",
    (await REP("POST", "/leads", { title: `${PREFIX} domyślna`, contractorId: client.id })).data?.kind === "nowy_obiekt");
  ok("3g: zły rodzaj → 400", (await REP("POST", "/leads", { title: `${PREFIX} x`, contractorId: client.id, kind: "abc" })).status === 400);
  ok("3h: długość umowy 0 → 400", (await REP("PUT", `/leads/${L.id}`, { contractMonths: 0 })).status === 400);
  ok("3i: zły e-mail do faktur → 400", (await REP("PUT", `/leads/${L.id}`, { invoiceEmail: "nie-mail" })).status === 400);
  ok("3j: zły typ instalacji → 400", (await REP("PUT", `/leads/${L.id}`, { installationType: "x" })).status === 400);
  ok("3k: kontakt innego klienta jako kontakt na obiekcie → 400", (await REP("PUT", `/leads/${L.id}`, { siteContactId: foreignContact.id })).status === 400);
  const leadContact = db.insert(schema.contacts).values({ leadId: L.id, firstName: "Piotr", lastName: `${PREFIX}Obiekt`, phone: "600300400", email: "piotr@example.invalid" }).returning().get();
  const upd = await REP("PUT", `/leads/${L.id}`, { siteContactId: leadContact.id, kind: "odnowienie", cameraCount: null });
  ok("3l: kontakt TEJ szansy → 200, rodzaj zmieniony, null czyści liczbę kamer",
    upd.status === 200 && upd.data?.siteContactId === leadContact.id && upd.data?.kind === "odnowienie" && upd.data?.cameraCount === null, upd);
  ok("3m: nieznana usługa → 400", (await REP("PUT", `/leads/${L.id}`, { services: ["kamery", "laser"] })).status === 400);
  const byGi = await REP("GET", `/leads?service=gi&q=${encodeURIComponent(PREFIX)}`);
  const byOchrona = await REP("GET", `/leads?service=ochrona&q=${encodeURIComponent(PREFIX)}`);
  const idsOf = (r: Res) => ((r.data?.items ?? r.data?.rows ?? r.data ?? []) as { id: number }[]).map((x) => x.id);
  ok("3n: filtr ?service=gi znajduje szansę", idsOf(byGi).includes(L.id), byGi.data);
  ok("3o: filtr ?service=ochrona (alias) = ofi", idsOf(byOchrona).includes(L.id), byOchrona.data);

  // NIP → adres z wykazu VAT (mock MF)
  const prospectNip = freshNip();
  let mfCalls = 0;
  clearMfCache();
  setMfFetch(async () => {
    mfCalls++;
    return new Response(
      JSON.stringify({
        result: {
          subject: { name: `${PREFIX} PROSPEKT SP. Z O.O.`, nip: prospectNip, statusVat: "Czynny", workingAddress: "UL. FABRYCZNA 7, 25-001 KIELCE", residenceAddress: null, accountNumbers: [] },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
  const nc = await REP("GET", `/leads/nip-check/${prospectNip}?registry=1`);
  ok("3p: nip-check?registry=1 zwraca adres z wykazu VAT", nc.status === 200 && !!nc.data?.registry?.city && nc.data.registry.postalCode === "25-001", nc.data);
  const ncNoReg = await REP("GET", `/leads/nip-check/${prospectNip}`);
  ok("3q: nip-check bez ?registry → registry null", ncNoReg.data?.registry === null, ncNoReg.data);
  const prospect = await REP("POST", "/leads", {
    title: `${PREFIX} Prospekt`,
    prospectName: `${PREFIX} Prospekt sp. z o.o.`,
    prospectNip,
    prospectPhone: "601999888",
    prospectEmail: "prospekt@example.invalid",
    services: ["ofi"],
  });
  ok("3r: prospekt bez adresu → adres siedziby dociągnięty z wykazu VAT",
    prospect.status === 201 && !!prospect.data?.prospectAddress && prospect.data?.prospectPostalCode === "25-001" && !!prospect.data?.prospectCity, prospect.data);
  const callsBefore = mfCalls;
  const prospect2 = await REP("POST", "/leads", {
    title: `${PREFIX} Prospekt ręczny`,
    prospectName: `${PREFIX} Ręczny`,
    prospectNip,
    prospectAddress: "ul. Ręczna 1",
    prospectCity: "Radom",
  });
  ok("3s: adres podany ręcznie → bez zapytania do MF, zapisany jak przyszedł",
    prospect2.data?.prospectAddress === "ul. Ręczna 1" && prospect2.data?.prospectCity === "Radom" && mfCalls === callsBefore, { d: prospect2.data, mfCalls });
  setMfFetch(null);

  // =========================================================================
  // 4. Szansa (prospekt) → win-prefill → win → obiekt z NOWYMI usługami
  // =========================================================================
  const big = await REP("POST", "/leads", {
    title: `${PREFIX} Wszystkie usługi`,
    prospectName: `${PREFIX} Nowy klient sp. z o.o.`,
    prospectNip: freshNip(),
    prospectPhone: "602111222",
    prospectEmail: "nowy@example.invalid",
    prospectAddress: "ul. Siedziby 9",
    prospectPostalCode: "00-950",
    prospectCity: "Warszawa",
    services: ["kamery", "sswin", "kd", "wideoweryfikacja", "ofi", "gi"],
    plannedObjectName: `${PREFIX} Hala B`,
    objectKind: "Teren produkcyjny",
    installationType: "takeover",
    invoiceEmail: "ksiegowosc@example.invalid",
    serviceStartDate: "2027-02-01",
    contractMonths: 24,
    cameraCount: 5,
    estimatedMonthly: 1200,
    address: "ul. Obiektowa 3",
    city: "Piaseczno",
    // Faza 2 (R2): bramka wygranej wymaga pinezki nowego obiektu.
    mapsUrl: "https://www.google.com/maps?q=52.08,21.02",
  });
  ok("4a: szansa ze wszystkimi usługami → 201", big.status === 201, big);
  const bigId = big.data.id as number;
  const siteC = db.insert(schema.contacts).values({ leadId: bigId, firstName: "Ewa", lastName: `${PREFIX}Hala`, phone: "603444555", email: "ewa@example.invalid" }).returning().get();
  db.insert(schema.contacts).values({ leadId: bigId, firstName: "Adam", lastName: `${PREFIX}Zlecający`, phone: "604555666", email: "adam@example.invalid", isPrimary: true }).run();
  await REP("PUT", `/leads/${bigId}`, { siteContactId: siteC.id });

  const pre = await REP("GET", `/leads/${bigId}/win-prefill?noOffer=1`);
  const v = pre.data?.values ?? {};
  const src = pre.data?.sources ?? {};
  ok("4b: prefill — usługi obiektu = 6 usług z szansy, start z terminu szansy (nie szacowany)",
    (v.objectServices ?? []).map((s: { service: string }) => s.service).join() === "kamery,sswin,kd,wideoweryfikacja,ofi,gi" &&
      (v.objectServices ?? []).every((s: { startDate: string; startEstimated: boolean }) => s.startDate === "2027-02-01" && s.startEstimated === false), v.objectServices);
  ok("4c: prefill — nazwa obiektu z plannedObjectName, rodzaj, typ instalacji (źródło lead)",
    v.objectName === `${PREFIX} Hala B` && v.objectKind === "Teren produkcyjny" && v.objectInstallationType === "takeover" &&
      src.objectName === "lead" && src.objectInstallationType === "lead", { v, src });
  ok("4d: prefill — e-mail do faktur, start, długość umowy, liczba kamer z szansy",
    v.payerInvoiceEmail === "ksiegowosc@example.invalid" && v.serviceStartDate === "2027-02-01" && v.contractLengthMonths === 24 && v.cameraCount === 5 &&
      src.contractLengthMonths === "lead" && src.cameraCount === "lead", { v, src });
  ok("4e: prefill — kontakt na obiekcie = wskazana osoba, zlecający = główny kontakt",
    v.contactPerson === `Ewa ${PREFIX}Hala` && v.contactPhone === "603444555" && v.requesterName === `Adam ${PREFIX}Zlecający`, v);
  ok("4f: prefill — GI z chipu `gi`, adres nowego kontrahenta z wykazu VAT (prospect*)",
    v.interventionGroup === true && v.contractorAddress === "ul. Siedziby 9" && v.contractorCity === "Warszawa" && v.contractorPostalCode === "00-950", v);

  const won = await REP("POST", `/leads/${bigId}/win`, { noOffer: true });
  ok("4g: win → 201", won.status === 201, won);
  const obj = objectRow(won.data.objectId);
  const per = objectServicesOf(obj.id);
  ok("4h: obiekt — okresy wszystkich 6 usług", per.map((p) => p.service).sort().join() === ["gi", "kamery", "kd", "ofi", "sswin", "wideoweryfikacja"].join(), per);
  ok("4i: obiekt — flagi nowych usług (has_kd, has_gi, has_videoverification) zapalone z okresów",
    obj.hasKd && obj.hasGi && obj.hasVideoverification && obj.hasOfi && obj.hasCameras && obj.hasSswin && !obj.hasVideoreception && obj.cameraCount === 5, obj);
  ok("4j: obiekt — rodzaj, typ instalacji, nazwa, koniec umowy = start + 24 mies.",
    obj.objectKind === "Teren produkcyjny" && obj.installationType === "takeover" && obj.name === `${PREFIX} Hala B` && obj.expectedEndDate === "2029-02-01", obj);
  const ord = orderRow(won.data.orderId);
  ok("4k: zlecenie — grupa interwencyjna 1, e-mail do faktur, kontakt na obiekcie, rodzaj obiektu",
    ord.interventionGroup === true && ord.payerInvoiceEmail === "ksiegowosc@example.invalid" && ord.contactPerson === `Ewa ${PREFIX}Hala` && ord.objectKind === "Teren produkcyjny", ord);
  const newContractor = db.select().from(schema.contractors).where(eq(schema.contractors.id, won.data.contractorId)).get()!;
  ok("4l: nowy kontrahent — adres siedziby z szansy (wykaz VAT)",
    newContractor.address === "ul. Siedziby 9" && newContractor.city === "Warszawa" && newContractor.postalCode === "00-950", newContractor);

  // =========================================================================
  // 5. OFI i grupa interwencyjna niezależnie
  // =========================================================================
  const mkWin = async (label: string, services: string[], monthly: number) => {
    const l = await REP("POST", "/leads", {
      title: `${PREFIX} ${label}`,
      contractorId: client.id,
      services,
      estimatedMonthly: monthly,
      address: "ul. Testowa 1",
      city: "Kielce",
      // Faza 2 (R2): komplet bramki wygranej (nowy obiekt, termin startu, umowa przy abonamencie).
      objectKind: "Inne",
      mapsUrl: "https://www.google.com/maps?q=50.87,20.62",
      installationType: "new",
      serviceStartDate: "2026-12-01",
      contractMonths: 12,
    });
    const w = await REP("POST", `/leads/${l.data.id}/win`, { noOffer: true, requesterName: "Jan Test", requesterPhone: "600000001", requesterEmail: "jan@example.invalid" });
    return { lead: l, win: w };
  };
  const onlyOfi = await mkWin("Sama OFI", ["ofi"], 800);
  ok("5a: sama OFI → win 201", onlyOfi.win.status === 201, onlyOfi.win);
  const oOfi = objectRow(onlyOfi.win.data.objectId);
  ok("5b: sama OFI — obiekt has_ofi, BEZ has_gi; zlecenie bez grupy interwencyjnej; kwota na OFI",
    oOfi.hasOfi && !oOfi.hasGi && orderRow(onlyOfi.win.data.orderId).interventionGroup === false && oOfi.monthlyOfi === 800 && oOfi.monthlyGi === null, { oOfi, ord: orderRow(onlyOfi.win.data.orderId) });
  const onlyGi = await mkWin("Sama GI", ["gi"], 300);
  const oGi = objectRow(onlyGi.win.data.objectId);
  ok("5c: sama GI — obiekt has_gi, BEZ has_ofi; zlecenie z grupą interwencyjną; kwota na linii GI",
    oGi.hasGi && !oGi.hasOfi && orderRow(onlyGi.win.data.orderId).interventionGroup === true && oGi.monthlyGi === 300 && oGi.monthlyZdw === null && oGi.monthlyOfi === null, { oGi });
  const oldOchrona = await mkWin("Stara ochrona", ["ochrona"], 500);
  const oOch = objectRow(oldOchrona.win.data.objectId);
  ok("5d: „ochrona” (alias) → OFI na obiekcie, NIE grupa interwencyjna",
    oOch.hasOfi && !oOch.hasGi && orderRow(oldOchrona.win.data.orderId).interventionGroup === false, oOch);

  // =========================================================================
  // 6. Obiekty i analityka
  // =========================================================================
  const put = await ADM("PUT", `/objects/${oOfi.id}`, {
    objectKind: "Wspólnota mieszkaniowa",
    monthlyGi: 250,
    services: [
      { service: "ofi", startDate: "2026-01-01" },
      { service: "gi", startDate: "2026-02-01" },
      { service: "kd", startDate: "2026-03-01" },
    ],
  });
  ok("6a: PUT /objects — rodzaj obiektu, abonament GI, okresy nowych usług → 200", put.status === 200, put);
  const oAfter = objectRow(oOfi.id);
  ok("6b: obiekt po PUT — flagi z okresów + rodzaj + monthly_gi",
    oAfter.hasOfi && oAfter.hasGi && oAfter.hasKd && !oAfter.hasCameras && oAfter.objectKind === "Wspólnota mieszkaniowa" && oAfter.monthlyGi === 250, oAfter);
  ok("6c: PUT /objects — zły rodzaj (za długi) → 400", (await ADM("PUT", `/objects/${oOfi.id}`, { objectKind: "x".repeat(101) })).status === 400);
  ok("6d: PUT /objects — ujemny abonament GI → 400", (await ADM("PUT", `/objects/${oOfi.id}`, { monthlyGi: -5 })).status === 400);
  const flagPut = await ADM("PUT", `/objects/${oGi.id}`, { hasVideoverification: true });
  ok("6e: ścieżka flagowa — hasVideoverification", flagPut.status === 200 && objectRow(oGi.id).hasVideoverification === true, flagPut);
  const listKd = await ADM("GET", `/objects?service=kd&search=${encodeURIComponent(PREFIX)}&pageSize=200`);
  const listIds = ((listKd.data?.items ?? listKd.data?.rows ?? listKd.data ?? []) as { id: number }[]).map((x) => x.id);
  ok("6f: GET /objects?service=kd znajduje obiekt z KD", listIds.includes(oOfi.id) && !listIds.includes(oOch.id), { listIds, keys: Object.keys(listKd.data ?? {}) });
  const detail = await ADM("GET", `/objects/${oOfi.id}`);
  ok("6g: GET /objects/:id — monthlyValue liczy też GI", detail.data?.monthlyGi === 250 && detail.data?.monthlyValue === 800 + 250, { mv: detail.data?.monthlyValue, gi: detail.data?.monthlyGi });
  db.update(schema.objects).set({ status: "active" }).where(inArray(schema.objects.id, [oOfi.id, oGi.id])).run();
  const an = await ADM("GET", "/analytics/obiekty?service=gi&scope=all&limit=100000");
  const anRows = (an.data?.rows ?? []) as { id: number; revenue: number }[];
  const anGi = anRows.find((r) => r.id === oGi.id);
  ok("6h: analityka ?service=gi — obiekt z GI, przychód = linia GI", an.status === 200 && !!anGi && anGi.revenue === 300, { status: an.status, anGi, err: an.error });
  ok("6i: analityka ?service=gi — obiekt bez GI poza przekrojem", !anRows.some((r) => r.id === oOch.id));
  const anZdv = await ADM("GET", "/analytics/obiekty?service=zdv&scope=all&limit=100000");
  ok("6j: analityka ?service=zdv — obiekt z KD (bez kamer/SSWiN) wpada do przekroju CMA",
    ((anZdv.data?.rows ?? []) as { id: number }[]).some((r) => r.id === oOfi.id));
} catch (e) {
  failures++;
  console.error("WYJĄTEK", e);
} finally {
  cleanup();
}

// =========================================================================
// 7. Migracja 0123 na STAREJ bazie
// =========================================================================
{
  const work = join(process.env.TMPDIR ?? "/tmp", `pf2s-mig-${process.pid}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  try {
    // Folder migracji obcięty do 0122 (journal bez 0123) — świeża baza w stanie „sprzed Fazy 2”.
    const oldDir = join(work, "migrations-0122");
    cpSync("./src/db/migrations", oldDir, { recursive: true });
    const journalPath = join(oldDir, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string; when: number }[] };
    const idx = journal.entries.findIndex((e) => e.tag === "0123_pipeline_faza2_services");
    ok("7a: 0123 jest w journalu z `when` większym niż 0122", idx > 0 && journal.entries[idx].when > journal.entries[idx - 1].when, journal.entries.slice(-2));
    journal.entries = journal.entries.slice(0, idx);
    writeFileSync(journalPath, JSON.stringify(journal));

    const file = join(work, "old.db");
    const sq = new Database(file);
    sq.pragma("foreign_keys = OFF");
    migrate(drizzle(sq), { migrationsFolder: oldDir });
    const cols = (t: string) => (sq.prepare(`pragma table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    ok("7b: stara baza nie ma jeszcze kolumn Fazy 2", !cols("leads").includes("kind") && !cols("objects").includes("has_kd"));
    sq.prepare("insert into contractors (name, nip) values ('Stary klient', '1234563218')").run();
    const cid = (sq.prepare("select id from contractors").get() as { id: number }).id;
    sq.prepare("insert into objects (contractor_id, name, type, installation_type, has_ofi, monthly_ofi) values (?, 'Stary obiekt', 'physical', 'new', 1, 900)").run(cid);
    sq.prepare("insert into leads (title, stage, services, estimated_monthly) values ('L1', 'nowy', ?, 100)").run(JSON.stringify(["kamery", "ochrona", "ofi"]));
    sq.prepare("insert into leads (title, stage, services) values ('L2', 'kontakt', ?)").run(JSON.stringify(["ochrona", "sswin"]));
    sq.prepare("insert into leads (title, stage, services) values ('L3', 'oferta', ?)").run(JSON.stringify(["wideorecepcja"]));
    sq.prepare("insert into leads (title, stage, services) values ('L4', 'nowy', NULL)").run();
    sq.prepare("insert into leads (title, stage, services) values ('L5', 'nowy', 'nie-json')").run();

    // Pełny folder migracji — migrator Drizzle musi FAKTYCZNIE wykonać 0123 (pułapka `when`).
    migrate(drizzle(sq), { migrationsFolder: "./src/db/migrations" });
    const leads = sq.prepare("select title, stage, services, kind, estimated_monthly from leads order by id").all() as {
      title: string; stage: string; services: string | null; kind: string; estimated_monthly: number | null;
    }[];
    ok("7c: migrator wykonał 0123 (kolumny Fazy 2 są)", cols("leads").includes("kind") && cols("leads").includes("site_contact_id") && cols("objects").includes("has_gi") && cols("objects").includes("monthly_gi"));
    ok("7d: „ochrona” → „ofi” bez duplikatu, kolejność zachowana", leads[0]?.services === '["kamery","ofi"]' && leads[1]?.services === '["ofi","sswin"]', leads);
    ok("7e: szanse bez „ochrony”, NULL i nie-JSON nietknięte", leads[2]?.services === '["wideorecepcja"]' && leads[3]?.services === null && leads[4]?.services === "nie-json", leads);
    ok("7f: nic nie zginęło — tytuły, etapy, kwoty; rodzaj szansy = nowy_obiekt",
      leads.length === 5 && leads[0].title === "L1" && leads[1].stage === "kontakt" && leads[0].estimated_monthly === 100 && leads.every((l) => l.kind === "nowy_obiekt"), leads);
    const o = sq.prepare("select name, has_ofi, monthly_ofi, has_kd, has_gi, has_videoverification, monthly_gi, object_kind from objects").get() as Record<string, unknown>;
    ok("7g: obiekt — stare dane zostają, nowe flagi 0, nowe kwoty/rodzaj NULL",
      o.name === "Stary obiekt" && o.has_ofi === 1 && o.monthly_ofi === 900 && o.has_kd === 0 && o.has_gi === 0 && o.has_videoverification === 0 && o.monthly_gi === null && o.object_kind === null, o);
    sq.close();
  } catch (e) {
    failures++;
    console.error("WYJĄTEK (migracja)", e);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

console.log(failures === 0 ? "\nWSZYSTKO OK" : `\n${failures} BŁĘDÓW`);
process.exit(failures === 0 ? 0 : 1);
