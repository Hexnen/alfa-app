/**
 * Izolacja działów w kalendarzu (technical ↔ handlowy) — trasy Hono przez `app.request`,
 * z podstawionym userem w kontekście i PRAWDZIWYM `tabPermissionGuard`:
 *   npx tsx scripts/test-on-copy.ts scripts/test-sales-calendar-perms.ts
 *   npx tsx scripts/test-sales-calendar-perms.ts            # na data/alfa.db (sprząta po sobie)
 *
 * Prefiks `/calendar` w API_TAB_MAP jest tylko grubą bramką — wpuszcza posiadacza
 * DOWOLNEGO klucza kalendarza. Właściwa kontrola jest wierszowa (src/lib/calendar-scope.ts)
 * i to ona jest tu sprawdzana, w OBIE strony:
 *   • user z samym `handlowy/kalendarz` nie widzi ani nie tyka wydarzeń technicznych,
 *   • user z samym `technical/kalendarz` nie widzi ani nie tyka handlowych,
 *   • dotyczy to też notatek, wyszukiwarki notatek, kolizji, dostępności, wydarzeń
 *     obiektu i feedu ICS (który chodzi POZA sesją, po tokenie),
 *   • `handlowy/leady: edit` daje prawo edycji kalendarza handlowego (planowanie
 *     następnej aktywności jest częścią pracy na szansie),
 *   • zmiana działu istniejącego wydarzenia jest zabroniona (400),
 *   • WEWNĄTRZ działu handlowego każdy handlowiec widzi tylko SWOJE szanse, kontakty
 *     i wydarzenia, a admin i klucz `handlowy/wszystkie` — wszystko; konto handlowe bez
 *     przypiętego handlowca widzi pusto (sekcja 10, docs/HANDLOWY-WIDOCZNOSC.md).
 *
 * Sprząta po sobie HARD (wydarzenia, notatki, przypisania, dziennik, szanse, handlowcy,
 * konta), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import calendarRoutes, { calendarPublicRoutes } from "../src/routes/calendar.js";
import contractorsRoutes from "../src/routes/contractors.js";
import leadsRoutes from "../src/routes/leads.js";
import contactsRoutes from "../src/routes/contacts.js";
import activityRoutes from "../src/routes/activity.js";
import offersRoutes from "../src/routes/offers.js";
import objectsRoutes from "../src/routes/objects.js";
import { filterVisibleEventIds, seesAllSales } from "../src/lib/sales-scope.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__SCP_TEST__";
const DAY = "2026-10-14";

// ---------------------------------------------------------------------------
// Sprzątanie (na starcie i w finally)
// ---------------------------------------------------------------------------

function cleanup(): number {
  const eventIds = db
    .select({ id: schema.calendarEvents.id })
    .from(schema.calendarEvents)
    .where(like(schema.calendarEvents.title, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  if (eventIds.length) {
    db.delete(schema.calendarEventNotes).where(inArray(schema.calendarEventNotes.eventId, eventIds)).run();
    db.delete(schema.calendarEventAssignees).where(inArray(schema.calendarEventAssignees.eventId, eventIds)).run();
    db.delete(schema.calendarEventSalespeople).where(inArray(schema.calendarEventSalespeople.eventId, eventIds)).run();
    db.delete(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "calendar_event"), inArray(schema.activityLog.entityId, eventIds)))
      .run();
    db.delete(schema.calendarEvents).where(inArray(schema.calendarEvents.id, eventIds)).run();
  }
  db.delete(schema.contacts).where(like(schema.contacts.lastName, `${PREFIX}%`)).run();
  db.delete(schema.offers).where(like(schema.offers.number, `${PREFIX}%`)).run();
  db.delete(schema.objects).where(like(schema.objects.name, `${PREFIX}%`)).run();
  db.delete(schema.contractors).where(like(schema.contractors.name, `${PREFIX}%`)).run();
  const leadIds = db
    .select({ id: schema.leads.id })
    .from(schema.leads)
    .where(like(schema.leads.title, `${PREFIX}%`))
    .all()
    .map((r) => r.id);
  if (leadIds.length) {
    db.delete(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "lead"), inArray(schema.activityLog.entityId, leadIds)))
      .run();
  }
  db.delete(schema.leads).where(like(schema.leads.title, `${PREFIX}%`)).run();
  db.delete(schema.salespeople).where(like(schema.salespeople.lastName, `${PREFIX}%`)).run();
  for (const u of db.select().from(schema.users).where(like(schema.users.email, `${PREFIX}%`)).all()) {
    db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id)).run();
  }
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();
  return eventIds.length;
}
cleanup();

// ---------------------------------------------------------------------------
// Fikstury
// ---------------------------------------------------------------------------

function makeUser(suffix: string, permissions: PermissionMap): User {
  return db
    .insert(schema.users)
    .values({
      email: `${PREFIX}${suffix}@example.invalid`,
      passwordHash: "x", // konto nigdy się nie loguje — kontekst podstawiamy wprost
      displayName: `${PREFIX}${suffix}`,
      role: "user",
      permissions: JSON.stringify(permissions),
      calendarToken: `${PREFIX}${suffix}${"0".repeat(24)}`.slice(0, 40),
    })
    .returning()
    .get();
}

/** Klient HTTP dla usera: kontekst jak po requireAuth + prawdziwy strażnik zakładek. */
function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/calendar", calendarRoutes);
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/calendar${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    const json = (await res.json().catch(() => null)) as { success?: boolean; data?: unknown; error?: string } | null;
    return { status: res.status, ...(json ?? {}) };
  };
}

/**
 * Klient trasy „przeczytaj mail .msg” — osobny, bo `clientFor` umie tylko JSON,
 * a ta trasa przyjmuje multipart. Mail upuszczony na kalendarz zamienia się
 * w wydarzenie, więc bramka jest ta sama co przy tworzeniu: EDYCJA działu.
 */
function msgParseFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/calendar", calendarRoutes);
  return async (department: string, fileName: string, bytes: number[]) => {
    const fd = new FormData();
    fd.set("department", department);
    fd.append("file", new File([new Uint8Array(bytes)], fileName, { type: "application/octet-stream" }));
    const res = await app.request("/api/calendar/msg/parse", { method: "POST", body: fd });
    const json = (await res.json().catch(() => null)) as { success?: boolean; error?: string } | null;
    return { status: res.status, ...(json ?? {}) };
  };
}

/**
 * Klient kartoteki kontrahentów dla usera — ten sam strażnik, inny router.
 * Handlowiec z samymi kluczami `handlowy/*` MUSI móc przeczytać słownik do
 * selecta (`/contractors/catalog`), ale NIE całą kartotekę.
 */
function contractorsFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/contractors", contractorsRoutes);
  return async (method: string, path: string) => {
    const res = await app.request(`/api/contractors${path}`, { method });
    return { status: res.status };
  };
}

/** Publiczny feed ICS — poza sesją, autoryzacja wyłącznie tokenem. */
/** Klient CAŁEGO modułu handlowego (szanse, kontakty, kalendarz, dziennik) — sekcja 10. */
function apiFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/contacts", contactsRoutes);
  app.route("/api/calendar", calendarRoutes);
  app.route("/api/activity", activityRoutes);
  app.route("/api/offers", offersRoutes);
  app.route("/api/objects", objectsRoutes);
  app.route("/api/contractors", contractorsRoutes);
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    const json = (await res.json().catch(() => null)) as
      | { success?: boolean; data?: unknown; error?: string; total?: number }
      | null;
    return { status: res.status, ...(json ?? {}) };
  };
}

const publicApp = new Hono();
publicApp.route("/api/calendar", calendarPublicRoutes);
async function feed(token: string): Promise<{ status: number; text: string }> {
  const res = await publicApp.request(`/api/calendar/feed.ics?token=${token}`);
  return { status: res.status, text: await res.text() };
}

const techUser = makeUser("tech", { "technical/kalendarz": "edit" });
const salesUser = makeUser("sales", { "handlowy/kalendarz": "edit" });
const leadsUser = makeUser("leads", { "handlowy/leady": "edit" });
const salesViewer = makeUser("view", { "handlowy/kalendarz": "view" });
const otherSalesUser = makeUser("sales2", { "handlowy/kalendarz": "edit" });

const T = clientFor(techUser);
const S = clientFor(salesUser);
const L = clientFor(leadsUser);
const V = clientFor(salesViewer);

// Handlowcy: jeden przypięty do konta (filtr „Moje” i ICS), drugi obcy.
const salesperson = db
  .insert(schema.salespeople)
  .values({ firstName: "Anna", lastName: `${PREFIX}Kowalska`, userId: salesUser.id })
  .returning()
  .get();
const otherSalesperson = db
  .insert(schema.salespeople)
  .values({ firstName: "Piotr", lastName: `${PREFIX}Nowak`, userId: otherSalesUser.id })
  .returning()
  .get();

const lead = db
  .insert(schema.leads)
  .values({ title: `${PREFIX} Szansa`, stage: "nowy", salespersonId: salesperson.id, createdBy: salesUser.id })
  .returning()
  .get();

const objectId = db.select({ id: schema.objects.id }).from(schema.objects).limit(1).get()?.id ?? null;

function insertEvent(p: {
  department: "technical" | "handlowy";
  type: "serwis" | "telefon" | "spotkanie";
  title: string;
  createdBy: number;
  leadId?: number | null;
  salespersonId?: number | null;
  startAt?: string;
}) {
  const startAt = p.startAt ?? `${DAY}T09:00`;
  const ev = db
    .insert(schema.calendarEvents)
    .values({
      type: p.type,
      title: `${PREFIX} ${p.title}`,
      startAt,
      endAt: `${startAt.slice(0, 10)}T${String(Number(startAt.slice(11, 13)) + 1).padStart(2, "0")}:00`,
      allDay: false,
      status: "planned",
      department: p.department,
      objectId,
      leadId: p.leadId ?? null,
      createdBy: p.createdBy,
      updatedBy: p.createdBy,
    })
    .returning()
    .get();
  if (p.salespersonId) {
    db.insert(schema.calendarEventSalespeople).values({ eventId: ev.id, salespersonId: p.salespersonId }).run();
  }
  return ev.id;
}

function addNoteRow(eventId: number, user: User, text: string): number {
  return db
    .insert(schema.calendarEventNotes)
    .values({ eventId, userId: user.id, userLabel: user.displayName, source: "user", text })
    .returning()
    .get().id;
}

const ids = (r: { data?: unknown }) => ((r.data as { id: number }[] | undefined) ?? []).map((e) => e.id);

try {
  const techEv = insertEvent({ department: "technical", type: "serwis", title: "Serwis techniczny", createdBy: techUser.id });
  const salesEv = insertEvent({
    department: "handlowy",
    type: "telefon",
    title: "Telefon do klienta",
    createdBy: salesUser.id,
    leadId: lead.id,
    salespersonId: salesperson.id,
    startAt: `${DAY}T11:00`,
  });
  const otherSalesEv = insertEvent({
    department: "handlowy",
    type: "spotkanie",
    title: "Spotkanie cudze",
    createdBy: otherSalesUser.id,
    salespersonId: otherSalesperson.id,
    startAt: `${DAY}T13:00`,
  });
  const techNote = addNoteRow(techEv, techUser, `${PREFIX} notatka techniczna — poufne`);
  const salesNote = addNoteRow(salesEv, salesUser, `${PREFIX} notatka handlowa — poufne`);

  const range = `?from=${DAY}&to=2026-10-15`;

  // =========================================================================
  // 1. Lista wydarzeń — w obie strony
  // =========================================================================
  const techList = await T("GET", `/events${range}`);
  ok("technik: lista zawiera wydarzenie techniczne", ids(techList).includes(techEv), techList);
  ok("technik: lista NIE zawiera handlowych", !ids(techList).includes(salesEv) && !ids(techList).includes(otherSalesEv), ids(techList));
  const salesList = await S("GET", `/events${range}`);
  ok("handlowiec: lista zawiera SWOJE wydarzenie handlowe", ids(salesList).includes(salesEv), salesList);
  ok("handlowiec: lista NIE zawiera cudzego handlowego", !ids(salesList).includes(otherSalesEv), ids(salesList));
  ok("handlowiec: lista NIE zawiera technicznych", !ids(salesList).includes(techEv), ids(salesList));

  ok("technik: ?department=handlowy → 403", (await T("GET", `/events${range}&department=handlowy`)).status === 403);
  ok("handlowiec: ?department=technical → 403", (await S("GET", `/events${range}&department=technical`)).status === 403);
  ok("nieznany dział → 400", (await S("GET", `/events${range}&department=ksiegowosc`)).status === 400);

  // Filtr „Moje” po salespeople.user_id; bez powiązania — pusty zbiór, nie błąd.
  const mine = await S("GET", `/events${range}&salespersonId=me`);
  ok("salespersonId=me: tylko własne wydarzenia handlowca", ids(mine).join() === String(salesEv), mine);
  const notMine = await L("GET", `/events${range}&salespersonId=me`);
  ok("salespersonId=me bez konta handlowca → pusto (nie błąd)", notMine.status === 200 && ids(notMine).length === 0, notMine);
  const byLead = await S("GET", `/events${range}&leadId=${lead.id}`);
  ok("filtr leadId zawęża do aktywności szansy", ids(byLead).join() === String(salesEv), byLead);

  // =========================================================================
  // 2. Pojedyncze wydarzenie
  // =========================================================================
  ok("technik: GET własnego wydarzenia → 200", (await T("GET", `/events/${techEv}`)).status === 200);
  ok("technik: GET handlowego → 403", (await T("GET", `/events/${salesEv}`)).status === 403);
  ok("handlowiec: GET technicznego → 403", (await S("GET", `/events/${techEv}`)).status === 403);
  ok("handlowiec: GET własnego → 200", (await S("GET", `/events/${salesEv}`)).status === 200);

  // =========================================================================
  // 3. Mutacje na cudzym dziale
  // =========================================================================
  const putBody = { type: "telefon", department: "handlowy", title: `${PREFIX} podmiana`, startAt: `${DAY}T11:00`, endAt: `${DAY}T12:00` };
  ok("technik: PUT na handlowym → 403", (await T("PUT", `/events/${salesEv}`, putBody)).status === 403);
  ok("technik: PATCH move na handlowym → 403", (await T("PATCH", `/events/${salesEv}/move`, { startAt: `${DAY}T15:00` })).status === 403);
  ok("technik: DELETE handlowego → 403", (await T("DELETE", `/events/${salesEv}`)).status === 403);
  ok("technik: POST notatki do handlowego → 403", (await T("POST", `/events/${salesEv}/notes`, { text: "hack" })).status === 403);

  const techPut = { type: "serwis", title: `${PREFIX} podmiana`, startAt: `${DAY}T09:00`, endAt: `${DAY}T10:00` };
  ok("handlowiec: PUT na technicznym → 403", (await S("PUT", `/events/${techEv}`, techPut)).status === 403);
  ok("handlowiec: PATCH move na technicznym → 403", (await S("PATCH", `/events/${techEv}/move`, { startAt: `${DAY}T15:00` })).status === 403);
  ok("handlowiec: DELETE technicznego → 403", (await S("DELETE", `/events/${techEv}`)).status === 403);
  ok("handlowiec: POST notatki do technicznego → 403", (await S("POST", `/events/${techEv}/notes`, { text: "hack" })).status === 403);

  // =========================================================================
  // 4. Tworzenie: dział z ciała musi być w zasięgu uprawnień
  // =========================================================================
  const techCreatesSales = await T("POST", "/events", {
    department: "handlowy", type: "telefon", title: `${PREFIX} nieautoryzowane`, startAt: `${DAY}T16:00`, endAt: `${DAY}T16:30`,
  });
  ok("technik: POST wydarzenia handlowego → 403", techCreatesSales.status === 403, techCreatesSales);
  const salesCreatesTech = await S("POST", "/events", {
    department: "technical", type: "serwis", title: `${PREFIX} nieautoryzowane`, startAt: `${DAY}T16:00`, endAt: `${DAY}T16:30`,
  });
  ok("handlowiec: POST wydarzenia technicznego → 403", salesCreatesTech.status === 403, salesCreatesTech);

  // Mail .msg upuszczony na kalendarz — czytanie pliku wymaga prawa EDYCJI działu.
  const Tmsg = msgParseFor(techUser);
  const Smsg = msgParseFor(salesUser);
  const CFBF = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  ok("technik: msg/parse dla działu handlowego → 403", (await Tmsg("handlowy", "mail.msg", CFBF)).status === 403);
  ok("handlowiec: msg/parse dla działu technicznego → 403", (await Smsg("technical", "mail.msg", CFBF)).status === 403);
  const notMsg = await Tmsg("technical", "faktura.pdf", CFBF);
  ok("technik: msg/parse z plikiem nie-.msg → 400", notMsg.status === 400 && notMsg.error === "Obsługiwane są tylko pliki .msg z Outlooka", notMsg);
  const brokenMsg = await Tmsg("technical", "mail.msg", [1, 2, 3, 4]);
  ok("technik: msg/parse z uszkodzonym .msg → 400", brokenMsg.status === 400 && brokenMsg.error === "Nie udało się odczytać pliku .msg", brokenMsg);

  const created = await S("POST", "/events", {
    department: "handlowy", type: "spotkanie", title: `${PREFIX} spotkanie własne`, startAt: `${DAY}T17:00`, endAt: `${DAY}T18:00`,
    salespersonIds: [salesperson.id], leadId: lead.id,
  });
  ok("handlowiec: POST własnego działu → 201", created.status === 201, created);
  const createdId = (created.data as { id?: number } | undefined)?.id ?? 0;
  ok("…z przypisanym handlowcem i szansą", (created.data as { salespeople?: unknown[]; leadId?: number })?.salespeople?.length === 1 && (created.data as { leadId?: number })?.leadId === lead.id, created.data);
  ok("…touchLead odbił last_activity_at szansy",
    db.select({ ts: schema.leads.lastActivityAt }).from(schema.leads).where(eq(schema.leads.id, lead.id)).get()?.ts != null);

  // Typ spoza działu — jedna reguła dla obu stron.
  const wrongType = await S("POST", "/events", {
    department: "handlowy", type: "montaz", title: `${PREFIX} zły typ`, startAt: `${DAY}T19:00`, endAt: `${DAY}T20:00`,
  });
  ok("typ techniczny w dziale handlowym → 400", wrongType.status === 400, wrongType);

  // Zmiana działu istniejącego wydarzenia — zabroniona (400, nie 403).
  const switchDept = await S("PUT", `/events/${salesEv}`, {
    type: "serwis", department: "technical", title: `${PREFIX} przeniesione`, startAt: `${DAY}T11:00`, endAt: `${DAY}T12:00`,
  });
  ok("PUT zmieniający dział → 400", switchDept.status === 400, switchDept);

  // =========================================================================
  // 5. Klucz `handlowy/leady` też otwiera edycję kalendarza handlowego
  // =========================================================================
  const leadsCreate = await L("POST", "/events", {
    department: "handlowy", type: "zadanie", title: `${PREFIX} zadanie z leadów`, startAt: `${DAY}T20:00`, endAt: `${DAY}T20:30`,
  });
  ok("handlowy/leady: POST wydarzenia handlowego → 201", leadsCreate.status === 201, leadsCreate);
  ok("handlowy/leady: GET technicznego nadal 403", (await L("GET", `/events/${techEv}`)).status === 403);

  // Poziom „view” w kalendarzu handlowym: czyta, ale nie zapisuje (bramka prefiksu).
  ok("handlowy/kalendarz: view czyta listę", (await V("GET", `/events${range}`)).status === 200);
  const viewerWrite = await V("POST", "/events", {
    department: "handlowy", type: "telefon", title: `${PREFIX} z podglądu`, startAt: `${DAY}T21:00`, endAt: `${DAY}T21:30`,
  });
  ok("handlowy/kalendarz: view nie zapisuje → 403", viewerWrite.status === 403, viewerWrite);

  // =========================================================================
  // 6. Notatki: odczyt, edycja i WYSZUKIWARKA
  // =========================================================================
  ok("technik: GET notatek handlowego → 403", (await T("GET", `/events/${salesEv}/notes`)).status === 403);
  ok("handlowiec: GET notatek technicznego → 403", (await S("GET", `/events/${techEv}/notes`)).status === 403);
  ok("technik: PUT cudzej notatki handlowej → 403", (await T("PUT", `/notes/${salesNote}`, { text: "hack" })).status === 403);
  ok("handlowiec: DELETE notatki technicznej → 403", (await S("DELETE", `/notes/${techNote}`)).status === 403);

  const techSearch = await T("GET", `/notes/search?q=${encodeURIComponent(PREFIX)}`);
  const techFound = ((techSearch.data as { id: number }[] | undefined) ?? []).map((n) => n.id);
  ok("technik: wyszukiwarka notatek widzi techniczną", techFound.includes(techNote), techFound);
  ok("technik: …i NIE widzi handlowej", !techFound.includes(salesNote), techFound);
  const salesSearch = await S("GET", `/notes/search?q=${encodeURIComponent(PREFIX)}`);
  const salesFound = ((salesSearch.data as { id: number }[] | undefined) ?? []).map((n) => n.id);
  ok("handlowiec: wyszukiwarka notatek widzi handlową", salesFound.includes(salesNote), salesFound);
  ok("handlowiec: …i NIE widzi technicznej", !salesFound.includes(techNote), salesFound);

  // Własna notatka na własnym wydarzeniu przechodzi (i odbija znacznik szansy).
  const noteAdd = await S("POST", `/events/${salesEv}/notes`, { text: `${PREFIX} rozmowa odbyta` });
  ok("handlowiec: notatka na własnym wydarzeniu → 201", noteAdd.status === 201, noteAdd);

  // =========================================================================
  // 7. Kolizje, dostępność, wydarzenia obiektu
  // =========================================================================
  const conflicts = await S("GET", `/conflicts?salespersonIds=${salesperson.id}&startAt=${DAY}T10:30&endAt=${DAY}T12:30`);
  ok("kolizje handlowców: wykrywa własne wydarzenie", ids(conflicts).includes(salesEv), conflicts);
  const techConflicts = await T("GET", `/conflicts?salespersonIds=${salesperson.id}&startAt=${DAY}T10:30&endAt=${DAY}T12:30`);
  ok("technik: kolizje handlowca nie wyciekają", ids(techConflicts).length === 0, techConflicts);

  ok("technik: availability?department=handlowy → 403", (await T("GET", `/availability?from=${DAY}&to=2026-10-15&department=handlowy`)).status === 403);
  const salesAvail = await S("GET", `/availability?from=${DAY}&to=2026-10-15&department=handlowy`);
  ok("handlowiec: availability handlowa → 200 (wiersze per handlowiec)",
    salesAvail.status === 200 && Array.isArray(salesAvail.data), salesAvail);
  ok("handlowiec: availability bez działu (techniczna) → 403", (await S("GET", `/availability?from=${DAY}&to=2026-10-15`)).status === 403);

  if (objectId != null) {
    const techObj = await T("GET", `/objects/${objectId}/events`);
    ok("technik: wydarzenia obiektu bez handlowych", !ids(techObj).includes(salesEv) && ids(techObj).includes(techEv), ids(techObj));
    const salesObj = await S("GET", `/objects/${objectId}/events`);
    ok("handlowiec: wydarzenia obiektu bez technicznych", !ids(salesObj).includes(techEv) && ids(salesObj).includes(salesEv), ids(salesObj));
  }

  // =========================================================================
  // 8. Feed ICS (poza sesją — uprawnienia z konta właściciela tokenu)
  // =========================================================================
  const techFeed = await feed(techUser.calendarToken!);
  ok("ICS technika: 200", techFeed.status === 200, techFeed.status);
  ok("ICS technika: zawiera wydarzenie techniczne", techFeed.text.includes("Serwis techniczny"), techFeed.text.slice(0, 200));
  ok("ICS technika: NIE zawiera handlowych", !techFeed.text.includes("Telefon do klienta") && !techFeed.text.includes("Spotkanie cudze"));

  const salesFeed = await feed(salesUser.calendarToken!);
  ok("ICS handlowca: zawiera własne wydarzenie", salesFeed.text.includes("Telefon do klienta"), salesFeed.text.slice(0, 200));
  ok("ICS handlowca: NIE zawiera technicznych", !salesFeed.text.includes("Serwis techniczny"));
  ok("ICS handlowca: NIE zawiera cudzego wydarzenia handlowego", !salesFeed.text.includes("Spotkanie cudze"), salesFeed.text.slice(0, 400));

  ok("ICS: zły token → 401", (await feed("x".repeat(40))).status === 401);

  // =========================================================================
  // 9. Słownik kontrahentów dla modułu handlowego (GET /contractors/catalog)
  // =========================================================================
  // Bez osobnej reguły w API_TAB_MAP handlowiec z samym `handlowy/leady` nie mógł
  // podpiąć szansy ani kontaktu pod istniejącą kartotekę — select leciał na 403.
  const LC = contractorsFor(leadsUser);
  ok("handlowy/leady: GET /contractors/catalog → 200", (await LC("GET", "/catalog")).status === 200);
  ok("handlowy/leady: GET /contractors (pełna kartoteka) → 403", (await LC("GET", "")).status === 403);
  ok("handlowy/leady: GET /contractors/by-nip → 403", (await LC("GET", "/by-nip/0000000000")).status === 403);
  const SC = contractorsFor(salesUser);
  ok("handlowy/kalendarz: GET /contractors/catalog → 200", (await SC("GET", "/catalog")).status === 200);
  const TC = contractorsFor(techUser);
  ok("technical/kalendarz: GET /contractors/catalog → 403", (await TC("GET", "/catalog")).status === 403);
  ok("catalog jest tylko do odczytu: POST → 403", (await LC("POST", "/catalog")).status === 403);


  // =========================================================================
  // 10. Widoczność WEWNĄTRZ działu handlowego — „każdy widzi tylko swoje”
  //     (src/lib/sales-scope.ts, docs/HANDLOWY-WIDOCZNOSC.md)
  // =========================================================================
  const FULL: PermissionMap = {
    "handlowy/leady": "edit",
    "handlowy/kontakty": "edit",
    "handlowy/kalendarz": "edit",
    "handlowy/pulpit": "view",
    "handlowy/aktywnosci": "view",
  };
  const repA = makeUser("repA", FULL);
  const repB = makeUser("repB", FULL);
  const mgr = makeUser("mgr", { ...FULL, "handlowy/wszystkie": "view" });
  const loose = makeUser("loose", FULL);
  const admin = db
    .insert(schema.users)
    .values({ email: `${PREFIX}admin@example.invalid`, passwordHash: "x", displayName: `${PREFIX}admin`, role: "admin", permissions: "{}" })
    .returning()
    .get();
  const spA = db.insert(schema.salespeople).values({ firstName: "Ala", lastName: `${PREFIX}RepA`, userId: repA.id }).returning().get();
  const spB = db.insert(schema.salespeople).values({ firstName: "Bob", lastName: `${PREFIX}RepB`, userId: repB.id }).returning().get();
  const A = apiFor(repA);
  const B = apiFor(repB);
  const M = apiFor(mgr);
  const X = apiFor(loose);
  const AD = apiFor(admin);

  const mkLead = (title: string, salespersonId: number | null, createdBy: number) =>
    db.insert(schema.leads).values({ title: `${PREFIX} ${title}`, stage: "nowy", salespersonId, createdBy }).returning().get().id;
  const leadA = mkLead("Szansa A", spA.id, repA.id);
  const leadB = mkLead("Szansa B", spB.id, repB.id);
  // Szansa założona przez A, ale przypisana do B — „utworzone przez niego” też jest jego.
  const leadAforB = mkLead("Szansa A dla B", spB.id, repA.id);

  const mkContact = (lastName: string, leadId: number, createdBy: number) =>
    db.insert(schema.contacts).values({ lastName: `${PREFIX}${lastName}`, firstName: "Jan", leadId, createdBy }).returning().get().id;
  const contactA = mkContact("KontaktA", leadA, repA.id);
  const contactB = mkContact("KontaktB", leadB, repB.id);

  const evA = insertEvent({ department: "handlowy", type: "telefon", title: "Ev A", createdBy: repA.id, leadId: leadA, salespersonId: spA.id, startAt: `${DAY}T08:00` });
  const evB = insertEvent({ department: "handlowy", type: "telefon", title: "Ev B poufne", createdBy: repB.id, leadId: leadB, salespersonId: spB.id, startAt: `${DAY}T09:00` });
  // Wydarzenie B na szansie A — wydarzenie MOJEJ szansy też jest moje.
  const evBonLeadA = insertEvent({ department: "handlowy", type: "spotkanie", title: "Ev B na szansie A", createdBy: repB.id, leadId: leadA, salespersonId: spB.id, startAt: `${DAY}T10:00` });
  const evBleave = db
    .insert(schema.calendarEvents)
    .values({ type: "urlop", title: `${PREFIX} Urlop B`, startAt: DAY, endAt: "2026-10-15", allDay: true, status: "planned", department: "handlowy", createdBy: repB.id, updatedBy: repB.id })
    .returning()
    .get().id;
  db.insert(schema.calendarEventSalespeople).values({ eventId: evBleave, salespersonId: spB.id }).run();
  const noteB = addNoteRow(evB, repB, `${PREFIX} notatka B poufna`);
  db.insert(schema.activityLog).values({ entityType: "calendar_event", entityId: evB, action: "created", summary: `${PREFIX} log B`, userId: repB.id, userLabel: "B" }).run();
  db.insert(schema.activityLog).values({ entityType: "calendar_event", entityId: evA, action: "created", summary: `${PREFIX} log A`, userId: repA.id, userLabel: "A" }).run();

  // --- helper ----------------------------------------------------------------
  ok("seesAllSales: handlowiec — nie", !seesAllSales(repA));
  ok("seesAllSales: kierownik (handlowy/wszystkie: view) — tak", seesAllSales(mgr));
  ok("seesAllSales: admin — tak", seesAllSales(admin));
  ok("seesAllSales: technik (bez kluczy handlowych) — tak (nie handlowiec)", seesAllSales(techUser));
  ok("filterVisibleEventIds (SSE): A dostaje tylko swoje", filterVisibleEventIds(repA, [evA, evB, evBonLeadA, techEv]).join() === [evA, evBonLeadA, techEv].join());

  // --- szanse -----------------------------------------------------------------
  const lids = (r: { data?: unknown }) => (((r.data as { items?: { id: number }[] })?.items) ?? []).map((l) => l.id);
  const leadsA = await A("GET", "/leads?pageSize=200");
  ok("leady A: widzi swoją i założoną dla B", lids(leadsA).includes(leadA) && lids(leadsA).includes(leadAforB), lids(leadsA));
  ok("leady A: NIE widzi szansy B", !lids(leadsA).includes(leadB), lids(leadsA));
  const leadsB = await B("GET", "/leads?pageSize=200");
  ok("leady B: widzi swoje (też przypisaną mu przez A)", lids(leadsB).includes(leadB) && lids(leadsB).includes(leadAforB), lids(leadsB));
  ok("leady B: NIE widzi szansy A", !lids(leadsB).includes(leadA), lids(leadsB));
  const leadsM = await M("GET", "/leads?pageSize=200&q=" + encodeURIComponent(PREFIX));
  ok("leady kierownik: widzi wszystkie trzy", [leadA, leadB, leadAforB].every((id) => lids(leadsM).includes(id)), lids(leadsM));
  const leadsAD = await AD("GET", "/leads?pageSize=200&q=" + encodeURIComponent(PREFIX));
  ok("leady admin: widzi wszystkie trzy", [leadA, leadB, leadAforB].every((id) => lids(leadsAD).includes(id)), lids(leadsAD));
  const leadsX = await X("GET", "/leads?pageSize=200");
  ok("leady bez przypiętego handlowca: pusto (nie wszystko)", leadsX.status === 200 && lids(leadsX).length === 0, lids(leadsX));

  ok("A: GET /leads/:id cudzej → 404", (await A("GET", `/leads/${leadB}`)).status === 404);
  ok("B: GET /leads/:id cudzej → 404", (await B("GET", `/leads/${leadA}`)).status === 404);
  ok("A: GET /leads/:id własnej → 200", (await A("GET", `/leads/${leadA}`)).status === 200);
  ok("kierownik: GET /leads/:id dowolnej → 200", (await M("GET", `/leads/${leadB}`)).status === 200);
  ok("A: PUT cudzej → 404", (await A("PUT", `/leads/${leadB}`, { title: `${PREFIX} hack` })).status === 404);
  ok("A: PATCH stage cudzej → 404", (await A("PATCH", `/leads/${leadB}/stage`, { stage: "kontakt" })).status === 404);
  ok("A: order-prefill cudzej → 404", (await A("GET", `/leads/${leadB}/order-prefill`)).status === 404);
  ok("A: DELETE cudzej → 404", (await A("DELETE", `/leads/${leadB}`)).status === 404);
  ok("…szansa B nadal żyje", db.select().from(schema.leads).where(eq(schema.leads.id, leadB)).get()?.deletedAt == null);

  const pickA = await A("GET", `/leads/pick?limit=50&q=${encodeURIComponent(PREFIX)}`);
  ok("picker szans A: bez cudzej", !ids(pickA).includes(leadB) && ids(pickA).includes(leadA), ids(pickA));
  const pickAid = await A("GET", `/leads/pick?id=${leadB}`);
  ok("picker szans A: ?id=cudzej → pusto", ids(pickAid).length === 0, pickAid);

  const boardA = await A("GET", "/leads/board");
  const boardIds = (((boardA.data as { columns?: { items: { id: number }[] }[] })?.columns) ?? []).flatMap((col) => col.items.map((l) => l.id));
  ok("kanban A: bez cudzej szansy", !boardIds.includes(leadB) && boardIds.includes(leadA), boardIds);

  const stageSum = (r: { data?: unknown }) =>
    (((r.data as { byStage?: { count: number }[] })?.byStage) ?? []).reduce((acc, x) => acc + x.count, 0);
  const pipeA = await A("GET", "/leads/stats/pipeline");
  ok("pulpit A: agregaty tylko z widocznych (2 szanse)", stageSum(pipeA) === 2, pipeA.data);
  const pipeX = await X("GET", "/leads/stats/pipeline");
  ok("pulpit bez przypięcia: zero", stageSum(pipeX) === 0, pipeX.data);
  const pipeM = await M("GET", "/leads/stats/pipeline");
  ok("pulpit kierownika: więcej niż handlowca", stageSum(pipeM) >= 3, pipeM.data);

  // --- kontakty -----------------------------------------------------------------
  const cids = (r: { data?: unknown }) => ((r.data as { id: number }[] | undefined) ?? []).map((x) => x.id);
  const contactsA = await A("GET", `/contacts?pageSize=200&q=${encodeURIComponent(PREFIX)}`);
  ok("kontakty A: swój jest, cudzego nie ma", cids(contactsA).includes(contactA) && !cids(contactsA).includes(contactB), cids(contactsA));
  const contactsB = await B("GET", `/contacts?pageSize=200&q=${encodeURIComponent(PREFIX)}`);
  ok("kontakty B: swój jest, cudzego nie ma", cids(contactsB).includes(contactB) && !cids(contactsB).includes(contactA), cids(contactsB));
  const contactsM = await M("GET", `/contacts?pageSize=200&q=${encodeURIComponent(PREFIX)}`);
  ok("kontakty kierownik: oba", cids(contactsM).includes(contactA) && cids(contactsM).includes(contactB), cids(contactsM));
  const contactsX = await X("GET", `/contacts?pageSize=200&q=${encodeURIComponent(PREFIX)}`);
  ok("kontakty bez przypięcia: pusto", cids(contactsX).length === 0, cids(contactsX));
  ok("A: GET /contacts/:id cudzego → 404", (await A("GET", `/contacts/${contactB}`)).status === 404);
  ok("A: PUT cudzego kontaktu → 404", (await A("PUT", `/contacts/${contactB}`, { role: "hack" })).status === 404);
  ok("A: DELETE cudzego kontaktu → 404", (await A("DELETE", `/contacts/${contactB}`)).status === 404);
  const contactDetailA = await A("GET", `/contacts/${contactA}`);
  ok("A: GET własnego kontaktu → 200", contactDetailA.status === 200, contactDetailA);
  const hijack = await A("POST", "/contacts", { lastName: `${PREFIX}Podpięty`, leadId: leadB });
  ok("A: POST kontaktu pod cudzą szansę → 400", hijack.status === 400, hijack);
  const ownNew = await A("POST", "/contacts", { lastName: `${PREFIX}Nowy`, leadId: leadA });
  ok("A: POST kontaktu pod własną szansę → 201", ownNew.status === 201, ownNew);

  // --- kalendarz handlowy ---------------------------------------------------------
  const evRange = `?from=${DAY}&to=2026-10-15&department=handlowy`;
  const calA = await A("GET", `/calendar/events${evRange}`);
  ok("kalendarz A: swoje + wydarzenie na swojej szansie", ids(calA).includes(evA) && ids(calA).includes(evBonLeadA), ids(calA));
  ok("kalendarz A: bez cudzych (wydarzenie i urlop B)", !ids(calA).includes(evB) && !ids(calA).includes(evBleave), ids(calA));
  const calB = await B("GET", `/calendar/events${evRange}`);
  ok("kalendarz B: swoje (też przypisane na szansie A)", ids(calB).includes(evB) && ids(calB).includes(evBonLeadA), ids(calB));
  ok("kalendarz B: bez wydarzenia A", !ids(calB).includes(evA), ids(calB));
  const calM = await M("GET", `/calendar/events${evRange}`);
  ok("kalendarz kierownika: wszystkie", [evA, evB, evBonLeadA, evBleave].every((id) => ids(calM).includes(id)), ids(calM));
  const calX = await X("GET", `/calendar/events${evRange}`);
  ok("kalendarz bez przypięcia: bez testowych", ![evA, evB, evBonLeadA, evBleave].some((id) => ids(calX).includes(id)), ids(calX));

  ok("A: GET /events/:id cudzego → 404", (await A("GET", `/calendar/events/${evB}`)).status === 404);
  ok("A: GET notatek cudzego → 404", (await A("GET", `/calendar/events/${evB}/notes`)).status === 404);
  ok("A: PUT cudzego → 404", (await A("PUT", `/calendar/events/${evB}`, { type: "telefon", department: "handlowy", title: `${PREFIX} hack`, startAt: `${DAY}T09:00`, endAt: `${DAY}T10:00` })).status === 404);
  ok("A: PATCH move cudzego → 404", (await A("PATCH", `/calendar/events/${evB}/move`, { startAt: `${DAY}T15:00` })).status === 404);
  ok("A: DELETE cudzego → 404", (await A("DELETE", `/calendar/events/${evB}`)).status === 404);
  ok("A: POST notatki do cudzego → 404", (await A("POST", `/calendar/events/${evB}/notes`, { text: "hack" })).status === 404);
  ok("A: PUT notatki w cudzym → 404", (await A("PUT", `/calendar/notes/${noteB}`, { text: "hack" })).status === 404);
  ok("A: GET pogody cudzego → 404", (await A("GET", `/calendar/events/${evB}/weather`)).status === 404);
  ok("kierownik: GET /events/:id cudzego → 200", (await M("GET", `/calendar/events/${evB}`)).status === 200);
  ok("A: GET wydarzenia na swojej szansie (autor B) → 200", (await A("GET", `/calendar/events/${evBonLeadA}`)).status === 200);

  const evOnForeignLead = await A("POST", "/calendar/events", {
    department: "handlowy", type: "telefon", title: `${PREFIX} pod cudzą szansę`, startAt: `${DAY}T16:00`, endAt: `${DAY}T16:30`, leadId: leadB,
  });
  ok("A: POST wydarzenia pod cudzą szansę → 400", evOnForeignLead.status === 400, evOnForeignLead);
  const evForeignContact = await A("POST", "/calendar/events", {
    department: "handlowy", type: "telefon", title: `${PREFIX} cudzy kontakt`, startAt: `${DAY}T16:00`, endAt: `${DAY}T16:30`, leadId: leadA, contactId: contactB,
  });
  ok("A: POST wydarzenia z cudzym kontaktem → 400", evForeignContact.status === 400, evForeignContact);
  // Edycja własnego wydarzenia na CUDZEJ szansie (przypisany B na szansie A) — powiązanie bez zmian = OK.
  const keepLead = await B("PUT", `/calendar/events/${evBonLeadA}`, {
    type: "spotkanie", department: "handlowy", title: `${PREFIX} Ev B na szansie A`, startAt: `${DAY}T10:00`, endAt: `${DAY}T11:00`, leadId: leadA, salespersonIds: [spB.id],
  });
  ok("B: PUT własnego wydarzenia na szansie A (bez zmiany szansy) → 200", keepLead.status === 200, keepLead);

  const nsA = await A("GET", `/calendar/notes/search?q=${encodeURIComponent("notatka B poufna")}`);
  ok("wyszukiwarka notatek A: bez notatki z cudzego wydarzenia", !ids(nsA).includes(noteB), ids(nsA));
  const nsM = await M("GET", `/calendar/notes/search?q=${encodeURIComponent("notatka B poufna")}`);
  ok("wyszukiwarka notatek kierownika: znajduje", ids(nsM).includes(noteB), ids(nsM));

  const confA = await A("GET", `/calendar/conflicts?salespersonIds=${spB.id}&startAt=${DAY}T08:30&endAt=${DAY}T09:30&department=handlowy`);
  ok("kolizje A: cudze wydarzenie nie wycieka", !ids(confA).includes(evB), ids(confA));
  const confM = await M("GET", `/calendar/conflicts?salespersonIds=${spB.id}&startAt=${DAY}T08:30&endAt=${DAY}T09:30&department=handlowy`);
  ok("kolizje kierownika: widzi", ids(confM).includes(evB), ids(confM));

  type AvailRow = { salespersonId: number; leaves: { eventId: number }[] };
  const availA = await A("GET", `/calendar/availability?from=${DAY}&to=2026-10-15&department=handlowy`);
  ok("dostępność A: bez urlopu B", !((availA.data as AvailRow[]) ?? []).some((r) => r.leaves.some((l) => l.eventId === evBleave)), availA.data);
  const availM = await M("GET", `/calendar/availability?from=${DAY}&to=2026-10-15&department=handlowy`);
  ok("dostępność kierownika: z urlopem B", ((availM.data as AvailRow[]) ?? []).some((r) => r.leaves.some((l) => l.eventId === evBleave)), availM.data);

  const pcA = await A("GET", `/calendar/pick/contacts?leadId=${leadB}`);
  ok("picker kontaktów A: cudza szansa → 404", pcA.status === 404, pcA);
  const pcAown = await A("GET", `/calendar/pick/contacts?leadId=${leadA}`);
  ok("picker kontaktów A: własna szansa → swój kontakt", ids(pcAown).includes(contactA) && !ids(pcAown).includes(contactB), ids(pcAown));

  const weatherA = await A("GET", `/calendar/weather?ids=${evA},${evB}`);
  ok("pogoda batch A: odpowiedź 200 (cudze id bez danych)", weatherA.status === 200, weatherA);

  const actIds = (r: { data?: unknown }) => ((r.data as { entityId: number }[] | undefined) ?? []).map((e) => e.entityId);
  const actA = await A("GET", "/activity/recent?department=handlowy&limit=500");
  ok("dziennik /activity/recent A: bez wpisów cudzego wydarzenia", !actIds(actA).includes(evB), actA.status);
  ok("dziennik /activity/recent A: z wpisem swojego", actIds(actA).includes(evA), actA.status);
  const actM = await M("GET", "/activity/recent?department=handlowy&limit=500");
  ok("dziennik /activity/recent kierownika: z wpisem B", actIds(actM).includes(evB), actM.status);

  // --- kartoteka w kontekście handlowym (słowniki kontrahentów i obiektów) --------
  const nipBase = 9_100_000_000 + (Date.now() % 100_000) * 10;
  const mkContractor = (name: string, salespersonId: number | null, i: number) =>
    db.insert(schema.contractors).values({ name: `${PREFIX} ${name}`, nip: String(nipBase + i), salespersonId }).returning().get().id;
  const cA = mkContractor("Klient A (opiekun)", spA.id, 1);
  const cB = mkContractor("Klient B (opiekun)", spB.id, 2);
  const cC = mkContractor("Klient C (obiekt A)", null, 3);
  const mkObject = (name: string, contractorId: number, salespersonId: number | null) =>
    db.insert(schema.objects).values({ name: `${PREFIX} ${name}`, contractorId, salespersonId, type: "monitoring", installationType: "new" }).returning().get().id;
  const oA = mkObject("Obiekt A", cC, spA.id);
  const oB = mkObject("Obiekt B", cB, null);
  const contactOfClientA = db.insert(schema.contacts).values({ lastName: `${PREFIX}KlientA`, contractorId: cA, createdBy: mgr.id }).returning().get().id;

  const catIds = (r: { data?: unknown }) => ((r.data as { id: number }[] | undefined) ?? []).map((x) => x.id);
  const ccA = await A("GET", "/contractors/catalog");
  ok("słownik kontrahentów A: swoi (opiekun + przez obiekt)", catIds(ccA).includes(cA) && catIds(ccA).includes(cC), ccA.status);
  ok("słownik kontrahentów A: bez klienta B", !catIds(ccA).includes(cB), catIds(ccA).length);
  const ccM = await M("GET", "/contractors/catalog");
  ok("słownik kontrahentów kierownika: wszyscy", [cA, cB, cC].every((id) => catIds(ccM).includes(id)), ccM.status);
  // Inny moduł z tym samym słownikiem (Zlecenia) — bez zawężenia, nawet dla handlowca.
  const withOrders = apiFor(makeUser("repAorders", { ...FULL, orders: "view" }));
  db.update(schema.salespeople).set({ userId: null }).where(eq(schema.salespeople.id, spA.id)).run();
  ok("słownik kontrahentów z kluczem Zleceń: pełny", catIds(await withOrders("GET", "/contractors/catalog")).includes(cB));
  db.update(schema.salespeople).set({ userId: repA.id }).where(eq(schema.salespeople.id, spA.id)).run();

  const ocA = await A("GET", "/objects/catalog");
  ok("słownik obiektów A: swój obiekt", catIds(ocA).includes(oA), ocA.status);
  ok("słownik obiektów A: bez obiektu klienta B", !catIds(ocA).includes(oB), catIds(ocA).length);
  const ocB = await B("GET", "/objects/catalog");
  ok("słownik obiektów B: obiekt swojego klienta (bez własnego handlowca)", catIds(ocB).includes(oB) && !catIds(ocB).includes(oA), catIds(ocB).length);
  const ocM = await M("GET", "/objects/catalog");
  ok("słownik obiektów kierownika: oba", catIds(ocM).includes(oA) && catIds(ocM).includes(oB), ocM.status);

  const cAlist = await A("GET", `/contacts?pageSize=200&q=${encodeURIComponent(PREFIX)}`);
  ok("kontakty A: kontakt klienta, którego jest opiekunem", cids(cAlist).includes(contactOfClientA), cids(cAlist));
  ok("kontakty B: bez kontaktu klienta A", !cids(await B("GET", `/contacts?pageSize=200&q=${encodeURIComponent(PREFIX)}`)).includes(contactOfClientA));

  // --- oferty ------------------------------------------------------------------------
  const OF: PermissionMap = { ...FULL, "technical/oferty": "edit" };
  const repAo = makeUser("repAo", OF);
  const repBo = makeUser("repBo", OF);
  const mgrO = makeUser("mgrO", { ...OF, "handlowy/wszystkie": "view" });
  const techO = makeUser("techO", { "technical/oferty": "edit", "technical/oferty-koszty": "view" });
  const costSales = makeUser("costSales", { ...OF, "technical/oferty-koszty": "view" });
  const spAo = db.insert(schema.salespeople).values({ firstName: "Ola", lastName: `${PREFIX}RepAo`, userId: repAo.id }).returning().get();
  const spBo = db.insert(schema.salespeople).values({ firstName: "Ben", lastName: `${PREFIX}RepBo`, userId: repBo.id }).returning().get();
  const leadAo = mkLead("Szansa Ao", spAo.id, repAo.id);
  const mkOffer = (n: string, v: { salespersonId?: number | null; createdBy?: string | null; leadId?: number | null }) =>
    db.insert(schema.offers).values({ number: `${PREFIX}${n}`, date: "2026-10-20", ...v }).returning().get().id;
  const ofA = mkOffer("OF-A", { salespersonId: spAo.id });
  const ofB = mkOffer("OF-B", { salespersonId: spBo.id, createdBy: repBo.email });
  const ofAuthorA = mkOffer("OF-AUT", { createdBy: repAo.email.toUpperCase() });
  const ofLeadA = mkOffer("OF-LEAD", { salespersonId: spBo.id, leadId: leadAo });
  const AO = apiFor(repAo);
  const BO = apiFor(repBo);
  const ofIds = async (cl: ReturnType<typeof apiFor>) => catIds(await cl("GET", "/offers"));
  const listAo = await ofIds(AO);
  ok("oferty A: swoje (handlowiec, autor, szansa)", [ofA, ofAuthorA, ofLeadA].every((id) => listAo.includes(id)), listAo.filter((id) => [ofA, ofB, ofAuthorA, ofLeadA].includes(id)));
  ok("oferty A: bez oferty B", !listAo.includes(ofB));
  const listBo = await ofIds(BO);
  ok("oferty B: swoja jest, A nie", listBo.includes(ofB) && !listBo.includes(ofA) && !listBo.includes(ofAuthorA), listBo.filter((id) => [ofA, ofB, ofAuthorA, ofLeadA].includes(id)));
  const listM = await ofIds(apiFor(mgrO));
  ok("oferty kierownika (handlowy/wszystkie): wszystkie", [ofA, ofB, ofAuthorA, ofLeadA].every((id) => listM.includes(id)));
  const listT = await ofIds(apiFor(techO));
  ok("oferty technika z kluczem kosztowym: bez zmian (wszystkie)", [ofA, ofB, ofAuthorA, ofLeadA].every((id) => listT.includes(id)));
  const listC = await ofIds(apiFor(costSales));
  // Druga runda 2026-11-02: klucz kosztowy NIE poszerza zasięgu handlowca (tylko pola kosztów).
  ok("oferty handlowca z kluczem kosztowym: też tylko swoje (bez B)", !listC.includes(ofB), listC.filter((id) => [ofA, ofB, ofAuthorA, ofLeadA].includes(id)));
  ok("A: GET /offers/:id cudzej → 404", (await AO("GET", `/offers/${ofB}`)).status === 404);
  ok("A: PUT cudzej → 404", (await AO("PUT", `/offers/${ofB}`, { site: "hack" })).status === 404);
  ok("A: POST wersji cudzej → 404", (await AO("POST", `/offers/${ofB}/version`)).status === 404);
  ok("A: POST share (podgląd) cudzej → 404", (await AO("POST", `/offers/${ofB}/share`)).status === 404);
  ok("A: DELETE cudzej → 404", (await AO("DELETE", `/offers/${ofB}`)).status === 404);
  ok("A: GET /offers/:id własnej → 200", (await AO("GET", `/offers/${ofA}`)).status === 200);
  const ofForeignLead = await AO("POST", "/offers", { date: "2026-10-21", leadId: leadB });
  ok("A: POST oferty pod cudzą szansę → 400", ofForeignLead.status === 400, ofForeignLead);

  // Feed ICS: tylko „moje” (zostaje jak było — także dla kierownika).
  db.update(schema.users).set({ calendarToken: `${PREFIX}repA${"0".repeat(30)}`.slice(0, 40) }).where(eq(schema.users.id, repA.id)).run();
  const feedA = await feed(`${PREFIX}repA${"0".repeat(30)}`.slice(0, 40));
  ok("ICS A: swoje wydarzenie jest", feedA.text.includes("Ev A"), feedA.status);
  ok("ICS A: cudzego nie ma", !feedA.text.includes("Ev B poufne"), feedA.status);

  // Sprzątanie wydarzeń utworzonych trasami (mają PREFIX w tytule → łapie je cleanup()).
  void createdId;
} catch (err) {
  console.error("BŁĄD:", err);
  failures++;
} finally {
  const n = cleanup();
  console.log(`(posprzątano ${n} wydarzeń testowych)`);
}

console.log(failures === 0 ? "\nWszystkie testy OK" : `\n${failures} test(ów) nie przeszło`);
process.exit(failures === 0 ? 0 : 1);
