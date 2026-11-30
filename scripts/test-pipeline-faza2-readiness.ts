/**
 * Pipeline leadów — Faza 2, agent R2 (docs/PIPELINE-FAZA-2-KONTRAKT.md, „API (ustalone przez R2)”):
 * gotowość szansy (`readiness`) i bramki etapów. Trasy Hono przez `app.request` z PRAWDZIWYM
 * `tabPermissionGuard`:
 *   1. readiness w GET /leads/:id, liście i kanbanie (braki do następnego etapu, maxStage, blocked),
 *   2. bramka przy PATCH /stage, PUT ze zmianą etapu i POST na dalszy etap; zwykły zapis nie blokuje;
 *      skok o kilka etapów; cofanie bez bramki; „wygrany” tylko przez win; przegrana z powodem,
 *   3. wymagania zależne od usług (kamery → liczba kamer, abonament → długość umowy),
 *   4. szansa na obiekt z kartoteki (adres/pinezka z obiektu, PATCH /leads/:id/object),
 *   5. rodzaje szans: rozbudowa (obiekt wymagany), odnowienie (bez wizji; wygrana BEZ zlecenia),
 *   6. rozbudowa: zlecenie „było → będzie”, „Wprowadź do kartoteki” = osobny okres przyrostowy
 *      (bez podwojenia kamer), idempotencja, uprawnienia,
 *   7. automat kontaktu z kartoteki klienta,
 *   8. oferta przesuwa szansę na „oferta” tylko przy komplecie,
 *   9. uprawnienia nowych tras (A vs B, konto bez handlowy/*).
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-pipeline-faza2-readiness.ts
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import offersRoutes from "../src/routes/offers.js";
import ordersRoutes from "../src/routes/orders.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { flagsFromServices, syncObjectServiceFlags } from "../src/lib/object-services.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";
import { leadReadiness, loadReadinessInput } from "../src/lib/lead-readiness.js";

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

const PREFIX = "__PF2R_TEST__";

function cleanup(): void {
  const leadIds = db.select({ id: schema.leads.id }).from(schema.leads).where(like(schema.leads.title, `%${PREFIX}%`)).all().map((r) => r.id);
  const contractorIds = db
    .select({ id: schema.contractors.id })
    .from(schema.contractors)
    .where(like(schema.contractors.name, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  const offerConds = [like(schema.offers.site, `%${PREFIX}%`)];
  if (leadIds.length) offerConds.push(inArray(schema.offers.leadId, leadIds));
  const offerIds = db.select({ id: schema.offers.id }).from(schema.offers).where(or(...offerConds)).all().map((r) => r.id);
  if (offerIds.length) {
    db.update(schema.offers).set({ orderId: null }).where(inArray(schema.offers.id, offerIds)).run();
    db.delete(schema.offerTextBlocks).where(inArray(schema.offerTextBlocks.offerId, offerIds)).run();
    db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offerIds)).run();
    db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offerIds)).run();
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "offer"), inArray(schema.activityLog.entityId, offerIds))).run();
    db.delete(schema.offers).where(inArray(schema.offers.id, offerIds)).run();
  }
  if (leadIds.length) db.update(schema.leads).set({ orderId: null, objectId: null, siteContactId: null }).where(inArray(schema.leads.id, leadIds)).run();
  const orderConds = [like(schema.orders.objectName, `%${PREFIX}%`)];
  if (leadIds.length) orderConds.push(inArray(schema.orders.leadId, leadIds));
  if (contractorIds.length) orderConds.push(inArray(schema.orders.payerContractorId, contractorIds));
  const orderIds = db.select({ id: schema.orders.id }).from(schema.orders).where(or(...orderConds)).all().map((r) => r.id);
  if (orderIds.length) {
    db.delete(schema.activityLog).where(and(eq(schema.activityLog.entityType, "order"), inArray(schema.activityLog.entityId, orderIds))).run();
    db.delete(schema.orders).where(inArray(schema.orders.id, orderIds)).run();
  }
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
      db.delete(schema.contacts).where(inArray(schema.contacts.objectId, objIds)).run();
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

// ---------------------------------------------------------------------------
// Fikstury
// ---------------------------------------------------------------------------

function makeUser(suffix: string, permissions: PermissionMap, role: "user" | "admin" = "user"): User {
  return db
    .insert(schema.users)
    .values({ email: `${PREFIX}${suffix}@example.invalid`, passwordHash: "x", displayName: `${PREFIX}${suffix}`, role, permissions: JSON.stringify(permissions) })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; missing?: string[]; missingItems?: any[] };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/offers", offersRoutes);
  app.route("/api/orders", ordersRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(withConfirmEarly(method, path, body)), headers: { "Content-Type": "application/json" } } : {}),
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

const SALES: PermissionMap = { "handlowy/leady": "edit", "handlowy/kontakty": "edit", "handlowy/pulpit": "edit" };
const userA = makeUser("repA", SALES);
const userB = makeUser("repB", SALES);
const noSales = makeUser("nosales", { "kadry/pracownicy": "view" });
const office = makeUser("office", { orders: "edit", objects: "edit" });
const ordersOnly = makeUser("ordersonly", { orders: "edit" });
const spA = db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${PREFIX}A`, userId: userA.id }).returning().get();
db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${PREFIX}B`, userId: userB.id }).returning().get();

const A = clientFor(userA);
const B = clientFor(userB);
const NOS = clientFor(noSales);
const OFFICE = clientFor(office);
const ORD = clientFor(ordersOnly);

function contractor(label: string, extra: Partial<typeof schema.contractors.$inferInsert> = {}) {
  return db
    .insert(schema.contractors)
    .values({ name: `${PREFIX} ${label}`, nip: freshNip(), salespersonId: spA.id, phone: "322000000", email: "biuro@example.invalid", ...extra })
    .returning()
    .get();
}
/** Obiekt z OKRESAMI usług (jak kartoteka) — flagi z syncu. */
function objectWith(contractorId: number, label: string, periods: { service: string; cameraCount?: number }[], extra: Partial<typeof schema.objects.$inferInsert> = {}) {
  const o = db
    .insert(schema.objects)
    .values({ contractorId, name: `${PREFIX} ${label}`, type: "monitoring", installationType: "new", salespersonId: spA.id, ...extra })
    .returning()
    .get();
  for (const p of periods) {
    db.insert(schema.objectServices)
      .values({ objectId: o.id, service: p.service as "kamery", startDate: "2024-01-01", cameraCount: p.cameraCount ?? null })
      .run();
  }
  syncObjectServiceFlags(db, o.id);
  return db.select().from(schema.objects).where(eq(schema.objects.id, o.id)).get()!;
}
const objRow = (id: number) => db.select().from(schema.objects).where(eq(schema.objects.id, id)).get()!;
const leadRow = (id: number) => db.select().from(schema.leads).where(eq(schema.leads.id, id)).get()!;
const keys = (r: Res) => (r.missing ?? []) as string[];
const PIN = "https://www.google.com/maps?q=50.26,19.02";
const person = { firstName: "Ola", phone: "601000111", email: "ola@example.invalid" };

try {
  // =========================================================================
  // 1. Readiness w odpowiedziach + braki per etap
  // =========================================================================
  const bare = await A("POST", "/leads", { title: `${PREFIX} Goła`, prospectName: `${PREFIX} Goła sp. z o.o.`, prospectNip: freshNip() });
  ok("1a: POST na „nowy” bez telefonu → 201 (POST na nowy nie ma bramki)", bare.status === 201, bare);
  const r0 = bare.data.readiness;
  ok("1b: readiness: nextStage = kontakt", r0?.nextStage === "kontakt", r0);
  ok("1c: readiness: braki do kontaktu = telefon/e-mail, osoba, usługa (kumulatywnie)",
    ["clientPhoneOrEmail", "contact", "services"].every((k) => r0.missing.some((m: { key: string }) => m.key === k)), r0.missing);
  ok("1d: readiness: maxStage = null (nawet „nowy” niespełniony — brak telefonu)", r0.maxStage === null, r0.maxStage);
  ok("1e: readiness: blocked dla etapów + wygrany", typeof r0.blocked.nowy === "number" && typeof r0.blocked.wygrany === "number", r0.blocked);
  ok("1f: braki mają etykietę i „gdzie”", r0.missing.every((m: { label: string; where: string }) => !!m.label && !!m.where), r0.missing);
  const contactItem = r0.missing.find((m: { key: string }) => m.key === "contact");
  ok("1g: brak osoby → akcja „Dodaj osobę kontaktową”", contactItem?.action?.kind === "addContact", contactItem);
  ok("1h: pasek kompletności: done < total", r0.done < r0.total, r0);
  const bareId = bare.data.id as number;
  // Zwykły zapis pól (bez zmiany etapu) nigdy nie blokuje.
  const plain = await A("PUT", `/leads/${bareId}`, { notes: "notatka", prospectPhone: "600123456" });
  ok("1i: PUT bez zmiany etapu na szansie z brakami → 200", plain.status === 200, plain);
  ok("1j: po telefonie: maxStage = nowy", plain.data.readiness.maxStage === "nowy", plain.data.readiness);
  const list = await A("GET", `/leads?q=${encodeURIComponent(PREFIX)}`);
  ok("1k: GET /leads — readiness w wierszu listy", (list.data?.items ?? []).some((i: { id: number; readiness?: unknown }) => i.id === bareId && !!i.readiness), list.data?.items?.[0]);
  const board = await A("GET", `/leads/board?q=${encodeURIComponent(PREFIX)}`);
  const boardCard = (board.data?.columns ?? []).flatMap((c: { items: { id: number; readiness?: unknown }[] }) => c.items).find((i: { id: number }) => i.id === bareId);
  ok("1l: kanban — readiness na karcie", !!boardCard?.readiness, boardCard);

  // =========================================================================
  // 2. Bramka zmiany etapu
  // =========================================================================
  const gate1 = await A("PATCH", `/leads/${bareId}/stage`, { stage: "wizja" });
  ok("2a: PATCH → wizja z brakami → 400 STAGE_GATE", gate1.status === 400 && gate1.code === "STAGE_GATE" && gate1.data === undefined, gate1);
  ok("2b: 400: missing = klucze, missingItems = obiekty z etykietą", keys(gate1).includes("contact") && keys(gate1).includes("objectKind") && Array.isArray(gate1.missingItems) && !!gate1.missingItems?.[0]?.label, gate1);
  ok("2c: komunikat po polsku z nazwą etapu", /Wizja lokalna/.test(gate1.error ?? ""), gate1.error);
  ok("2d: szansa została na „nowy”", leadRow(bareId).stage === "nowy");
  db.insert(schema.contacts).values({ leadId: bareId, firstName: "", lastName: "Nazwiskowy", phone: "600000001" }).run();
  const gateC = await A("PATCH", `/leads/${bareId}/stage`, { stage: "kontakt" });
  // Decyzja właściciela 2026-11-27: do „kontaktu” wystarczy telefon ALBO e-mail.
  ok("2e: kontakt z samym telefonem (bez e-maila) → osoba kontaktowa nie jest brakiem",
    !(gateC.missingItems ?? []).some((m) => m.key === "contactEmail" || m.key === "contactPhone"), gateC);
  db.update(schema.contacts).set({ email: "naz@example.invalid" }).where(eq(schema.contacts.leadId, bareId)).run();
  // Skok o kilka etapów przy komplecie (nowy → wizja).
  await A("PUT", `/leads/${bareId}`, { services: ["sswin"], objectKind: "Inne", mapsUrl: PIN, address: "ul. Skokowa 1", installationType: "new" });
  const jump = await A("PATCH", `/leads/${bareId}/stage`, { stage: "wizja" });
  ok("2f: skok nowy → wizja przy komplecie → 200 (kontakt z samym nazwiskiem wystarcza)", jump.status === 200 && jump.data.stage === "wizja", jump);
  ok("2g: readiness po skoku: nextStage = oferta, brak = oferta z akcją", jump.data.readiness.nextStage === "oferta" && jump.data.readiness.missing[0]?.action?.kind === "createOffer", jump.data.readiness);
  const back = await A("PATCH", `/leads/${bareId}/stage`, { stage: "nowy" });
  ok("2h: cofnięcie wizja → nowy bez bramki → 200", back.status === 200, back);
  const putStage = await A("PUT", `/leads/${bareId}`, { stage: "oferta" });
  ok("2i: PUT zmieniający etap → oferta bez oferty → 400 STAGE_GATE", putStage.status === 400 && putStage.code === "STAGE_GATE" && keys(putStage).includes("offer"), putStage);
  ok("2j: odrzucony PUT nie zmienił etapu", leadRow(bareId).stage === "nowy");
  const putWon = await A("PATCH", `/leads/${bareId}/stage`, { stage: "wygrany" });
  ok("2k: PATCH → wygrany = 400 WON_ONLY_BY_WIN", putWon.status === 400 && putWon.code === "WON_ONLY_BY_WIN", putWon);
  const lostNo = await A("PATCH", `/leads/${bareId}/stage`, { stage: "przegrany" });
  ok("2l: przegrany bez powodu = 400 LOST_NEEDS_REASON", lostNo.status === 400 && lostNo.code === "LOST_NEEDS_REASON", lostNo);
  const lostOk = await A("PATCH", `/leads/${bareId}/stage`, { stage: "przegrany", lostReason: "cena" });
  ok("2m: przegrany z powodem (bez bramki pól) → 200", lostOk.status === 200, lostOk);
  const reopen = await A("PATCH", `/leads/${bareId}/stage`, { stage: "wizja" });
  ok("2n: wznowienie z przegranej na wizję (komplet) → 200", reopen.status === 200 && reopen.data.lostAt === null, reopen);
  const postFar = await A("POST", "/leads", { title: `${PREFIX} Od razu wizja`, prospectName: `${PREFIX} P`, prospectNip: freshNip(), stage: "wizja" });
  ok("2o: POST na wizję bez kompletu → 400 STAGE_GATE (insert wycofany)", postFar.status === 400 && postFar.code === "STAGE_GATE" && !db.select().from(schema.leads).where(eq(schema.leads.title, `${PREFIX} Od razu wizja`)).get(), postFar);
  const postFarOk = await A("POST", "/leads", {
    title: `${PREFIX} Od razu wizja OK`, prospectName: `${PREFIX} P`, prospectNip: freshNip(), stage: "wizja", prospectPhone: "600999888",
    contact: person, services: ["kamery"], objectKind: "Dom prywatny", lat: 50.1, lng: 19.1, address: "ul. Wizyjna 2", installationType: "takeover",
  });
  ok("2p: POST na wizję z kompletem i `contact` → 201 + kontakt zapisany", postFarOk.status === 201 && postFarOk.data.contactsCount === 1, postFarOk);

  // =========================================================================
  // 3. Wymagania zależne od usług (etap „wygrany”)
  // =========================================================================
  const svcLead = (await A("POST", "/leads", { title: `${PREFIX} SSWiN`, prospectName: `${PREFIX} P`, prospectNip: freshNip(), services: ["sswin"], prospectPhone: "600100200" /* bughunt-11 G10: ≥ 7 cyfr */ })).data;
  const wonMiss = (svcLead.readiness.blocked.wygrany as number) > 0;
  const svcItems = (await A("GET", `/leads/${svcLead.id}`)).data.readiness;
  void svcItems;
  const winSswin = await A("GET", `/leads/${svcLead.id}/win-prefill?noOffer=1`);
  ok("3a: sam SSWiN bez kwoty: bez liczby kamer i długości umowy w bramce wygranej",
    wonMiss && !winSswin.data.missing.includes("cameraCount") && !winSswin.data.missing.includes("contractLengthMonths"), winSswin.data.missing);
  await A("PUT", `/leads/${svcLead.id}`, { services: ["sswin", "kamery"], estimatedMonthly: 300 });
  const winCam = await A("GET", `/leads/${svcLead.id}/win-prefill?noOffer=1`);
  ok("3b: kamery → liczba kamer; abonament > 0 → długość umowy", winCam.data.missing.includes("cameraCount") && winCam.data.missing.includes("contractLengthMonths"), winCam.data.missing);
  ok("3c: prefill: missingItems z etykietami i mode=order", winCam.data.mode === "order" && (winCam.data.missingItems ?? []).every((m: { label: string }) => !!m.label), winCam.data);
  await A("PUT", `/leads/${svcLead.id}`, { cameraCount: 4, contractMonths: 24 });
  const winCam2 = await A("GET", `/leads/${svcLead.id}/win-prefill?noOffer=1`);
  ok("3d: po uzupełnieniu w szansie znikają z braków", !winCam2.data.missing.includes("cameraCount") && !winCam2.data.missing.includes("contractLengthMonths"), winCam2.data.missing);

  // =========================================================================
  // 4. Obiekt z kartoteki: dane wizji z obiektu, uzupełnienie z karty szansy
  // =========================================================================
  const cX = contractor("Klient X", { contactPerson: "Jan Nowak", phone: "322111222", email: "jan.nowak@example.invalid" });
  const oNoPin = objectWith(cX.id, "Obiekt bez adresu", [{ service: "kamery", cameraCount: 3 }]);
  const exLead = await A("POST", "/leads", { title: `${PREFIX} Na obiekt`, contractorId: cX.id, objectId: oNoPin.id, services: ["kamery"] });
  ok("4a: szansa na obiekt z kartoteki → 201", exLead.status === 201, exLead);
  const exId = exLead.data.id as number;
  // 7. Automat kontaktu z kartoteki klienta (tu, bo klient ma tekstową osobę kontaktową).
  const exR = exLead.data.readiness;
  const autoItem = exR.missing.find((m: { key: string }) => m.key === "contact");
  ok("7a: brak osoby → akcja contactFromContractor z nazwiskiem z kartoteki", autoItem?.action?.kind === "contactFromContractor" && /Jan Nowak/.test(autoItem.action.label), autoItem);
  ok("7b: B nie użyje automatu na szansie A → 404", (await B("POST", `/leads/${exId}/contact-from-contractor`)).status === 404);
  ok("7c: konto bez handlowy/* → 403", (await NOS("POST", `/leads/${exId}/contact-from-contractor`)).status === 403);
  const auto = await A("POST", `/leads/${exId}/contact-from-contractor`);
  ok("7d: automat → 201, kontakt imię+nazwisko+telefon+e-mail z kartoteki", auto.status === 201 && auto.data.contact.firstName === "Jan" && auto.data.contact.lastName === "Nowak" && auto.data.contact.phone === "322111222" && auto.data.contact.contractorId === cX.id && auto.data.contact.leadId === exId, auto);
  const auto2 = await A("POST", `/leads/${exId}/contact-from-contractor`);
  ok("7e: ponownie → 200 ten sam kontakt (bez duplikatu)", auto2.status === 200 && auto2.data.contact.id === auto.data.contact.id, auto2);
  ok("7f: bramka „kontakt” spełniona po automacie", !auto2.data.lead.readiness.missing.some((m: { stage: string }) => m.stage === "kontakt" || m.stage === "nowy"), auto2.data.lead.readiness.missing);
  const noPerson = await A("POST", "/leads", { title: `${PREFIX} Bez osoby`, contractorId: contractor("Bez osoby", { contactPerson: null }).id });
  ok("7g: klient bez osoby w kartotece → 400 z komunikatem", (await A("POST", `/leads/${noPerson.data.id}/contact-from-contractor`)).status === 400);

  const exGate = await A("PATCH", `/leads/${exId}/stage`, { stage: "wizja" });
  ok("4b: obiekt bez adresu i pinezki → brak „objectPin” gdzie=obiekt", exGate.status === 400 && (exGate.missingItems ?? []).some((m) => m.key === "objectPin" && m.where === "obiekt" && m.objectId === oNoPin.id), exGate);
  ok("4c: rodzaj obiektu, typ instalacji, adres szansy NIE są wymagane przy obiekcie z kartoteki", !keys(exGate).some((k) => ["objectKind", "installationType", "objectAddress"].includes(k)), keys(exGate));
  ok("4d: B nie uzupełnia obiektu szansy A → 404", (await B("PATCH", `/leads/${exId}/object`, { mapsUrl: PIN })).status === 404);
  const fillObj = await A("PATCH", `/leads/${exId}/object`, { mapsUrl: PIN, objectKind: "Teren budowy" });
  ok("4e: PATCH /leads/:id/object uzupełnia puste pola obiektu → 200", fillObj.status === 200 && objRow(oNoPin.id).mapsUrl === PIN && objRow(oNoPin.id).objectKind === "Teren budowy", fillObj);
  ok("4f: wpis w historii obiektu", db.select().from(schema.objectHistory).where(eq(schema.objectHistory.objectId, oNoPin.id)).all().some((h) => (h.description ?? "").includes("karty szansy")));
  const overwrite = await A("PATCH", `/leads/${exId}/object`, { mapsUrl: "https://www.google.com/maps?q=1,1" });
  ok("4g: nadpisanie zajętego pola → 409 „popraw w kartotece”", overwrite.status === 409 && /kartotece/.test(overwrite.error ?? ""), overwrite);
  const exWizja = await A("PATCH", `/leads/${exId}/stage`, { stage: "wizja" });
  ok("4h: wizja z obiektu z kartoteki → 200", exWizja.status === 200, exWizja);

  // =========================================================================
  // 5. Rodzaje szans
  // =========================================================================
  const roz = await A("POST", "/leads", { title: `${PREFIX} Rozbudowa bez obiektu`, contractorId: cX.id, kind: "rozbudowa", services: ["kamery"] });
  const rozR = roz.data.readiness;
  ok("5a: rozbudowa bez obiektu → brak „Obiekt z kartoteki” z akcją pickObject", rozR.blocked.wizja > 0 && (await A("PATCH", `/leads/${roz.data.id}/stage`, { stage: "wizja" })).missingItems?.some((m: { key: string; action?: { kind: string } }) => m.key === "objectId" && m.action?.kind === "pickObject"), rozR);

  // --- 6. ROZBUDOWA: zlecenie „było → będzie” i „Wprowadź do kartoteki”
  const cR = contractor("Klient rozbudowy");
  db.insert(schema.contacts).values({ contractorId: cR.id, firstName: "Piotr", lastName: `${PREFIX}R`, phone: "602000000", email: "piotr@example.invalid", isPrimary: true }).run();
  const oR = objectWith(cR.id, "Obiekt 8 kamer", [{ service: "kamery", cameraCount: 8 }], { address: "ul. Kamerowa 8", monthlyZdw: 400, expectedEndDate: "2027-03-31" });
  ok("6a: fikstura: obiekt ma 8 kamer i 400 zł", oR.cameraCount === 8 && oR.monthlyZdw === 400, oR);
  const rLead = await A("POST", "/leads", {
    title: `${PREFIX} Rozbudowa 8 → 12`, contractorId: cR.id, objectId: oR.id, kind: "rozbudowa",
    services: ["kamery", "kd"], cameraCount: 12, estimatedMonthly: 550, contractMonths: 36, serviceStartDate: "2027-01-01",
  });
  ok("6b: rozbudowa startuje z kompletem do wizji (maxStage = wizja)", rLead.status === 201 && rLead.data.readiness.maxStage === "wizja", rLead.data?.readiness);
  const rId = rLead.data.id as number;
  const rPre = await A("GET", `/leads/${rId}/win-prefill?noOffer=1`);
  const ch = rPre.data.changes;
  ok("6c: prefill: tabelka „było → będzie” (8 → 12, KD nowa, ZDW 400 → 550)",
    ch && ch.before.cameraCount === 8 && ch.after.cameraCount === 12 && ch.ops.some((o: { op: string; delta?: number }) => o.op === "cameras" && o.delta === 4) &&
      ch.ops.some((o: { op: string; service?: string }) => o.op === "add" && o.service === "kd") && ch.after.monthlyZdw === 550 && ch.changeKind === "dosprzedaz", ch);
  ok("6d: prefill: missing puste (kartoteka spełnia bramki)", rPre.data.missing.length === 0, rPre.data.missingItems);
  const rWin = await A("POST", `/leads/${rId}/win`, { noOffer: true });
  ok("6e: wygrana rozbudowy → 201, istniejący obiekt, zlecenie", rWin.status === 201 && rWin.data.mode === "order" && rWin.data.createdObject === false && rWin.data.objectId === oR.id, rWin);
  const rOrder = db.select().from(schema.orders).where(eq(schema.orders.id, rWin.data.orderId)).get()!;
  ok("6f: zlecenie kind=zmiana + serviceChanges", rOrder.kind === "zmiana" && JSON.parse(rOrder.serviceChanges ?? "{}").after?.cameraCount === 12, rOrder);
  ok("6g: kartoteka NIE zmieniona przy wygranej (8 kamer, 400 zł, 1 okres)", objRow(oR.id).cameraCount === 8 && objRow(oR.id).monthlyZdw === 400 &&
    db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, oR.id)).all().length === 1, objRow(oR.id));
  ok("6h: handlowiec nie wprowadza do kartoteki (brak `orders`) → 403", (await A("POST", `/orders/${rOrder.id}/apply-to-object`)).status === 403);
  ok("6i: `orders` bez `objects` → 403", (await ORD("POST", `/orders/${rOrder.id}/apply-to-object`)).status === 403);
  const getOrd = await OFFICE("GET", `/orders/${rOrder.id}`);
  ok("6j: GET /orders/:id — serviceChanges sparsowane, appliedAt null", getOrd.status === 200 && getOrd.data.serviceChanges?.ops?.length === 2 && getOrd.data.appliedAt === null, getOrd.data);
  const apply = await OFFICE("POST", `/orders/${rOrder.id}/apply-to-object`, { confirmEarly: true } /* bughunt-11 I6: data zmiany w przyszłości */);
  ok("6k: „Wprowadź do kartoteki” → 200", apply.status === 200 && apply.data.periodIds.length === 2, apply);
  const periods = db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, oR.id)).all();
  const cams = periods.filter((p) => p.service === "kamery");
  ok("6l: stary okres kamer nietknięty + OSOBNY okres +4 od daty zmiany", cams.length === 2 && cams.some((p) => p.cameraCount === 8 && p.endDate === null && p.startDate === "2024-01-01") &&
    cams.some((p) => p.cameraCount === 4 && p.startDate === "2027-01-01"), cams);
  // bughunt-11 I6 (Ekipa A2): cache flag = stan „na dziś” — rozbudowa od 2027-01-01 wchodzi do
  // `camera_count`/`has_kd` w dniu startu (sync dzienny); stan zakontraktowany liczy się z okresów.
  const today6 = { cams: objRow(oR.id).cameraCount, kd: objRow(oR.id).hasKd };
  const contracted6 = flagsFromServices(periods);
  syncObjectServiceFlags(db, oR.id, "2027-01-01"); // dzień startu — zmiana „dojrzewa”
  ok("6m: BRAK podwojenia kamer mimo przyszłej daty (8 + 4 = 12, nie 20); dziś 8, od 2027-01-01 12",
    today6.cams === 8 && contracted6.cameraCount === 12 && objRow(oR.id).cameraCount === 12, { today6, contracted6, after: objRow(oR.id).cameraCount });
  ok("6n: KD jako nowy okres, flaga has_kd od dnia startu (dziś jeszcze nie)", periods.some((p) => p.service === "kd" && p.startDate === "2027-01-01") &&
    today6.kd === false && contracted6.hasKd === true && objRow(oR.id).hasKd === true, periods);
  ok("6o: abonament ZDW 550, koniec umowy start + 36 mies.", objRow(oR.id).monthlyZdw === 550 && objRow(oR.id).expectedEndDate === "2030-01-01" /* bughunt-11 G3: start + 36 mies. */, objRow(oR.id));
  ok("6p: historia obiektu „Zmiana ze zlecenia”", db.select().from(schema.objectHistory).where(eq(schema.objectHistory.objectId, oR.id)).all().some((h) => (h.description ?? "").includes(rOrder.orderNumber)));
  const apply2 = await OFFICE("POST", `/orders/${rOrder.id}/apply-to-object`, { confirmEarly: true });
  ok("6q: ponowne wprowadzenie → 409 (idempotencja)", apply2.status === 409 && objRow(oR.id).cameraCount === 12, apply2);
  const reopenWon = await A("PATCH", `/leads/${rId}/stage`, { stage: "negocjacje" });
  ok("6r: cofnięcie z „wygrany” przy zleceniu → 400 REOPEN_BLOCKED", reopenWon.status === 400 && reopenWon.code === "REOPEN_BLOCKED", reopenWon);
  // Pusta różnica = 400 NO_CHANGES; zmniejszenie kamer = 400.
  const oSame = objectWith(cR.id, "Obiekt bez zmian", [{ service: "kamery", cameraCount: 5 }], { address: "ul. Ta Sama 5" });
  const same = await A("POST", "/leads", { title: `${PREFIX} Bez zmian`, contractorId: cR.id, objectId: oSame.id, kind: "rozbudowa", services: ["kamery"], cameraCount: 5, serviceStartDate: "2027-01-01" });
  const lessWin = await A("POST", `/leads/${same.data.id}/win`, { noOffer: true, cameraCount: 3 });
  ok("6t: stan docelowy mniejszy niż obecny → 400 (zmniejszenie w kartotece)", lessWin.status === 400 && /kartotece/.test(lessWin.error ?? ""), lessWin);
  // bughunt-11 G1: pusta różnica w trybie zlecenia jest legalna (sprzedaż jednorazowa) → zlecenie „zmiana” bez migawki.
  const sameWin = await A("POST", `/leads/${same.data.id}/win`, { noOffer: true });
  const sameOrd = sameWin.data?.orderId ? db.select().from(schema.orders).where(eq(schema.orders.id, sameWin.data.orderId)).get() : undefined;
  ok("6s: rozbudowa bez żadnej zmiany → 201, zlecenie „zmiana” bez „było → będzie” (bughunt-11 G1)", sameWin.status === 201 && sameOrd?.kind === "zmiana" && sameOrd?.serviceChanges == null && objRow(oSame.id).cameraCount === 5, { sameWin, sameOrd });

  // --- 5b. ODNOWIENIE: bez wizji, wygrana BEZ zlecenia, zmiana warunków na obiekcie
  const oN = objectWith(cR.id, "Obiekt do odnowienia", [{ service: "sswin" }], { address: "ul. Odnowy 1", monthlyZdw: 300, expectedEndDate: "2026-12-31" });
  const nLead = await A("POST", "/leads", { title: `${PREFIX} Odnowienie`, contractorId: cR.id, objectId: oN.id, kind: "odnowienie", estimatedMonthly: 330 });
  const nId = nLead.data.id as number;
  ok("5b: odnowienie z usługami obiektu spełnia „kontakt” (nextStage z kontaktu = oferta)", nLead.status === 201 && nLead.data.readiness.maxStage === "kontakt" && nLead.data.readiness.nextStage === "kontakt", nLead.data?.readiness);
  await A("PATCH", `/leads/${nId}/stage`, { stage: "kontakt" });
  ok("5c: odnowienie pomija wizję: po kontakcie następny = oferta", (await A("GET", `/leads/${nId}`)).data.readiness.nextStage === "oferta");
  const nPre = await A("GET", `/leads/${nId}/win-prefill?noOffer=1`);
  ok("5d: prefill odnowienia: mode=renewal, braki = data zmiany + długość umowy", nPre.data.mode === "renewal" && nPre.data.missing.includes("serviceStartDate") && nPre.data.missing.includes("contractLengthMonths") && !nPre.data.missing.includes("payerInvoiceEmail"), nPre.data.missingItems);
  // [zm. R5] walidację braków sprawdza biuro (handlowca zatrzymuje wcześniej RENEWAL_NEEDS_OFFICE — 5e2).
  const ADMR = clientFor(makeUser("admr4", {}, "admin"));
  const nMiss = await ADMR("POST", `/leads/${nId}/win`, { noOffer: true });
  ok("5e: win odnowienia bez daty → 400 WIN_MISSING „Od kiedy nowe warunki”", nMiss.status === 400 && nMiss.code === "WIN_MISSING" && (nMiss.missingItems ?? []).some((m) => m.label === "Od kiedy nowe warunki"), nMiss);
  const ordersBeforeN = db.select().from(schema.orders).where(eq(schema.orders.leadId, nId)).all().length;
  // [R5, W4-1b] Odnowienie (zapis na obiekcie) zatwierdza WYŁĄCZNIE biuro — z ofertą czy bez (tu admin).
  const nNoOffer = await A("POST", `/leads/${nId}/win`, { noOffer: true, serviceStartDate: "2027-01-01", contractLengthMonths: 24 });
  ok("5e2: [R5] handlowiec: odnowienie → 403 RENEWAL_NEEDS_OFFICE, obiekt bez zmian", nNoOffer.status === 403 && nNoOffer.code === "RENEWAL_NEEDS_OFFICE" && objRow(oN.id).monthlyZdw === 300, nNoOffer);
  const nWin = await ADMR("POST", `/leads/${nId}/win`, { noOffer: true, serviceStartDate: "2027-01-01", contractLengthMonths: 24 });
  ok("5f: win odnowienia → 201, mode=renewal, BEZ zlecenia", nWin.status === 201 && nWin.data.mode === "renewal" && nWin.data.orderId === null && db.select().from(schema.orders).where(eq(schema.orders.leadId, nId)).all().length === ordersBeforeN, nWin);
  ok("5g: obiekt: abonament 330, koniec umowy 2029-01-01 (bughunt-11 G3), bez nowych okresów", objRow(oN.id).monthlyZdw === 330 && objRow(oN.id).expectedEndDate === "2029-01-01" &&
    db.select().from(schema.objectServices).where(eq(schema.objectServices.objectId, oN.id)).all().length === 1, objRow(oN.id));
  ok("5h: historia obiektu (odnowienie) + szansa wygrana z won_changes", db.select().from(schema.objectHistory).where(eq(schema.objectHistory.objectId, oN.id)).all().some((h) => (h.description ?? "").includes("odnowienie")) &&
    leadRow(nId).stage === "wygrany" && !!leadRow(nId).wonChanges, leadRow(nId));
  const nAgain = await ADMR("POST", `/leads/${nId}/win`, { noOffer: true, serviceStartDate: "2027-01-01", contractLengthMonths: 24 });
  ok("5i: ponowna wygrana odnowienia → 409", nAgain.status === 409, nAgain);
  const nBack = await A("PATCH", `/leads/${nId}/stage`, { stage: "negocjacje" });
  ok("5j: cofnięcie odnowienia z zapisaną zmianą → 400 REOPEN_BLOCKED", nBack.status === 400 && nBack.code === "REOPEN_BLOCKED", nBack);

  // --- nowy obiekt: zlecenie kind=nowy_obiekt
  const newLead = postFarOk.data;
  const nwWin = await A("POST", `/leads/${newLead.id}/win`, { noOffer: true, serviceStartDate: "2027-02-01", cameraCount: 3, noSubscription: true });
  ok("5k: wygrana nowego obiektu → zlecenie kind=nowy_obiekt bez serviceChanges", nwWin.status === 201 && nwWin.data.createdObject === true &&
    db.select().from(schema.orders).where(eq(schema.orders.id, nwWin.data.orderId)).get()?.kind === "nowy_obiekt", nwWin);
  ok("5l: e-mail do faktur domyślnie z osoby kontaktowej", db.select().from(schema.orders).where(eq(schema.orders.id, nwWin.data.orderId)).get()?.payerInvoiceEmail === person.email);

  // =========================================================================
  // 8. Oferta przesuwa szansę na „oferta” tylko przy komplecie
  // =========================================================================
  const offOk = await A("POST", "/offers", { leadId: bareId });
  ok("8a: oferta przy szansie z kompletem wizji → szansa „oferta” + stage_changed", offOk.status === 201 && leadRow(bareId).stage === "oferta" &&
    db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "lead"), eq(schema.activityLog.entityId, bareId), eq(schema.activityLog.action, "stage_changed"))).all().some((e) => e.newValue === "oferta" && (e.summary ?? "").includes("utworzono ofertę")), leadRow(bareId).stage);
  const offNo = await A("POST", "/offers", { leadId: svcLead.id });
  ok("8b: oferta przy szansie bez kompletu → oferta powstaje, etap stoi", offNo.status === 201 && leadRow(svcLead.id).stage === "nowy", leadRow(svcLead.id).stage);
  await A("DELETE", `/offers/${offOk.data.id}`);
  ok("8c: usunięcie jedynej oferty nie cofa etapu", leadRow(bareId).stage === "oferta");
  ok("8d: …ale readiness pokazuje brak oferty (blocked.oferta > 0)", (await A("GET", `/leads/${bareId}`)).data.readiness.blocked.oferta > 0);

  // =========================================================================
  // T8 (test 2026-11-28): „do zlecenia” = to, czego zażąda arkusz wygranej
  // =========================================================================
  {
    const t8 = await A("POST", "/leads", { title: `${PREFIX} T8`, prospectName: `${PREFIX} T8`, prospectNip: freshNip(), prospectPhone: "600100300", mapsUrl: PIN, services: ["kamery"] });
    const t8Id = t8.data.id as number;
    const w1 = leadReadiness(loadReadinessInput(db, t8Id)!, "wygrany", { skipOffer: true }).map((i) => i.key);
    ok("T8a: nowy obiekt z samą pinezką → do zlecenia brakuje adresu obiektu", w1.includes("objectAddress"), w1);
    ok("T8b: bez żadnego e-maila → brakuje e-maila osoby zlecającej", w1.includes("requesterEmail"), w1);
    const t8put = await A("PUT", `/leads/${t8Id}`, { address: "ul. Testowa 1", prospectEmail: "t8@example.invalid" });
    const w2 = leadReadiness(loadReadinessInput(db, t8Id)!, "wygrany", { skipOffer: true }).map((i) => i.key);
    ok("T8c: po adresie i e-mailu oba braki znikają", t8put.status === 200 && !w2.includes("objectAddress") && !w2.includes("requesterEmail"), w2);
    const t8Obj = await A("POST", "/leads", { title: `${PREFIX} T8 obiekt`, contractorId: cX.id, objectId: oNoPin.id, services: ["kamery"] });
    const w3 = leadReadiness(loadReadinessInput(db, t8Obj.data.id)!, "wygrany", { skipOffer: true }).map((i) => i.key);
    ok("T8d: obiekt z kartoteki — adres nie jest brakiem szansy", !w3.includes("objectAddress"), w3);
  }

  // =========================================================================
  // 9. Uprawnienia nowych tras / trybów
  // =========================================================================
  ok("9a: B: win-prefill szansy A → 404", (await B("GET", `/leads/${rId}/win-prefill`)).status === 404);
  ok("9b: konto bez handlowy/* → PATCH object 403", (await NOS("PATCH", `/leads/${exId}/object`, { city: "X" })).status === 403);
  ok("9c: convert usunięty → 404", (await A("POST", `/leads/${bareId}/convert`, {})).status === 404);
  ok("9d: apply-to-object dla zlecenia bez zmian (nowy obiekt) → 409", (await OFFICE("POST", `/orders/${nwWin.data.orderId}/apply-to-object`)).status === 409);
} catch (err) {
  console.error("WYJĄTEK", err);
  failures++;
} finally {
  cleanup();
}

console.log(failures ? `\n${failures} test(ów) nie przeszło` : "\nWszystkie testy przeszły.");
process.exit(failures ? 1 : 0);
