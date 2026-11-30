/**
 * Lejek handlowy — routery `/leads` i `/contacts` przez `app.request`, z podstawionym
 * userem w kontekście i PRAWDZIWYM `tabPermissionGuard`:
 *   npx tsx scripts/test-on-copy.ts scripts/test-leads.ts
 *   npx tsx scripts/test-leads.ts            # na data/alfa.db (sprząta po sobie)
 *
 * Co jest tu pilnowane (§3.1/§3.2 planu):
 *   • CRUD szansy, filtry (q, etap, handlowiec `me`/`none`, usługa, zamknięte), paginacja,
 *   • `nextActivity` i „gnicie” — jedno źródło prawdy: dopisanie aktywności w kalendarzu
 *     gasi bursztynową krawędź, usunięcie jej zapala z powrotem (`rotReason: no_activity`),
 *   • `PATCH /stage` — wpis `stage_changed` w dzienniku, „przegrany” WYMAGA powodu,
 *     cofnięcie do otwartego etapu czyści `wonAt`/`lostAt`,
 *   • konwersja: kontrahent po NIP-ie, obiekt `department='sales'`/`status='pending'`,
 *     przepięcie osób kontaktowych do kartoteki klienta,
 *   • soft delete + restore (szansa z kosza znika z listy, wraca po przywróceniu),
 *   • kontakty: jeden „główny” na kontrahenta, 409 przy usuwaniu używanego kontaktu,
 *   • 403 dla konta bez `handlowy/leady` (strażnik prefiksu, nie sam router),
 *   • nowa szansa po NIP-ie (sekcja 11): klient wymagany (NIP / osoba prywatna), opiekun
 *     wymuszony na handlowca, rodzaj obiektu + pinezka od wizji, `nip-check` z minimum
 *     danych ponad widocznością, cudzy kontrahent tylko po NIP-ie, ważony MRR z etapu,
 *   • `recomputeLastActivity` — czy `touchLead` naprawdę odbija znacznik.
 *
 * Sprząta po sobie HARD (wydarzenia, szanse, kontakty, obiekty, kontrahenci, handlowcy,
 * konta, dziennik), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import contactsRoutes from "../src/routes/contacts.js";
import calendarRoutes from "../src/routes/calendar.js";
import analyticsRoutes from "../src/routes/analytics.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { recomputeLastActivity } from "../src/lib/sales-leads.js";
import { validateNIP } from "../src/utils/nip.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__LEADS_TEST__";

/** Dzień „za trzy dni” — aktywność w przyszłości gasi gnicie. */
function plusDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Sprzątanie (na starcie i w finally)
// ---------------------------------------------------------------------------

function cleanup(): void {
  const leadIds = db
    .select({ id: schema.leads.id })
    .from(schema.leads)
    .where(like(schema.leads.title, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  const eventIds = db
    .select({ id: schema.calendarEvents.id })
    .from(schema.calendarEvents)
    .where(
      leadIds.length
        ? or(like(schema.calendarEvents.title, `%${PREFIX}%`), inArray(schema.calendarEvents.leadId, leadIds))
        : like(schema.calendarEvents.title, `%${PREFIX}%`)
    )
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
  if (leadIds.length) {
    db.delete(schema.contacts).where(inArray(schema.contacts.leadId, leadIds)).run();
    db.delete(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "lead"), inArray(schema.activityLog.entityId, leadIds)))
      .run();
    db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
  }
  // Obiekty i kontakty kontrahenta znikają kaskadą razem z kontrahentem.
  const contractorIds = db
    .select({ id: schema.contractors.id })
    .from(schema.contractors)
    .where(like(schema.contractors.name, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  if (contractorIds.length) {
    const objIds = db
      .select({ id: schema.objects.id })
      .from(schema.objects)
      .where(inArray(schema.objects.contractorId, contractorIds))
      .all()
      .map((r) => r.id);
    if (objIds.length) {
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
  }
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();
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
    })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: unknown; error?: string; code?: string; field?: string };

/** Klient HTTP dla usera: kontekst jak po requireAuth + prawdziwy strażnik zakładek. */
function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadsRoutes);
  app.route("/api/contacts", contactsRoutes);
  app.route("/api/calendar", calendarRoutes);
  app.route("/api/analytics", analyticsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    const json = (await res.json().catch(() => null)) as Omit<Res, "status"> | null;
    return { status: res.status, ...(json ?? {}) };
  };
}

/** NIP-y już rozdane w tym przebiegu — prospekt bez kartoteki nie „zajmuje” NIP-u w bazie. */
const usedNips = new Set<string>();

/** NIP z poprawną sumą kontrolną, którego NIE ma jeszcze w kartotece (ani w tym teście). */
function freshNip(): string {
  for (let base = 1_000_000_00; base < 1_000_100_00; base++) {
    for (let check = 0; check <= 9; check++) {
      const nip = `${base}${check}`;
      if (nip.length !== 10 || !validateNIP(nip) || usedNips.has(nip)) continue;
      const exists = db.select({ id: schema.contractors.id }).from(schema.contractors).where(eq(schema.contractors.nip, nip)).get();
      if (!exists) {
        usedNips.add(nip);
        return nip;
      }
    }
  }
  throw new Error("Nie udało się wygenerować wolnego NIP-u");
}

const salesUser = makeUser("sales", { "handlowy/leady": "edit", "handlowy/kontakty": "edit", "handlowy/kalendarz": "edit" });
const viewerUser = makeUser("viewer", { "handlowy/leady": "view" });
const outsiderUser = makeUser("outsider", { "technical/kalendarz": "edit" });

const S = clientFor(salesUser);
const V = clientFor(viewerUser);
const X = clientFor(outsiderUser);

const salesperson = db
  .insert(schema.salespeople)
  .values({ firstName: "Anna", lastName: `${PREFIX}Kowalska`, userId: salesUser.id })
  .returning()
  .get();
const otherSalesperson = db
  .insert(schema.salespeople)
  .values({ firstName: "Piotr", lastName: `${PREFIX}Nowak` })
  .returning()
  .get();

/** Pinezka z współrzędnymi — od etapu „wizja” wymagana razem z rodzajem obiektu. */
const PIN = "https://www.google.com/maps?q=50.2649,19.0238";
const prospectNip0 = freshNip();

const leadOf = (r: Res) => r.data as { id: number; [k: string]: unknown };
const listItems = (r: Res) => ((r.data as { items?: { id: number }[] } | undefined)?.items ?? []);

try {
  // =========================================================================
  // 1. CRUD
  // =========================================================================
  const created = await S("POST", "/leads", {
    title: `${PREFIX} Biurowiec Centrum`,
    stage: "nowy",
    source: "polecenie",
    prospectName: `${PREFIX} Prospekt sp. z o.o.`,
    prospectNip: prospectNip0,
    city: "Katowice",
    address: "ul. Testowa 1",
    services: ["kamery", "sswin"],
    estimatedMonthly: 1200,
    estimatedSetup: 18000,
    probability: 40,
    salespersonId: salesperson.id,
    expectedCloseDate: plusDays(30),
  });
  ok("POST /leads → 201", created.status === 201, created);
  const leadId = leadOf(created).id;
  ok("nowa szansa: clientLabel z prospektu", leadOf(created).clientLabel === `${PREFIX} Prospekt sp. z o.o.`, created.data);
  ok("nowa szansa: services wracają tablicą", JSON.stringify(leadOf(created).services) === '["kamery","sswin"]', created.data);
  ok("nowa szansa: handlowiec rozwiązany po nazwie", leadOf(created).salespersonName === `Anna ${PREFIX}Kowalska`, created.data);

  // Faza 2: POST na „oferta” wymaga kompletu (bramka) — szansę zakładamy na „nowy”
  // i etap ustawiamy fiksturą w bazie (bramki testuje test-pipeline-faza2-readiness).
  const other = await S("POST", "/leads", {
    title: `${PREFIX} Magazyn Wschód`,
    stage: "nowy",
    prospectPhone: "600100200",
    prospectName: `${PREFIX} Magazyny sp. z o.o.`,
    prospectNip: prospectNip0,
    objectKind: "Teren produkcyjny",
    mapsUrl: PIN,
    services: ["ofi"],
    estimatedMonthly: 800,
    salespersonId: otherSalesperson.id,
  });
  ok("POST drugiej szansy → 201", other.status === 201, other);
  const otherId = leadOf(other).id;
  db.update(schema.leads).set({ stage: "oferta" }).where(eq(schema.leads.id, otherId)).run();
  // Zwykły handlowiec zakłada szansę ZAWSZE na siebie (kontrakt HANDLOWY-NOWA-SZANSA)…
  ok("POST handlowca: opiekun wymuszony na zalogowanego", leadOf(other).salespersonId === salesperson.id, other.data);
  // …ale w edycji może ją przekazać koledze (dalej ją widzi jako autor).
  const handedOver = await S("PUT", `/leads/${otherId}`, { salespersonId: otherSalesperson.id });
  ok("PUT: przekazanie szansy koledze → 200", handedOver.status === 200 && leadOf(handedOver).salespersonId === otherSalesperson.id, handedOver);

  const nameless = await S("POST", "/leads", { stage: "nowy" });
  ok("POST bez tytułu → 400", nameless.status === 400, nameless);
  const badRef = await S("POST", "/leads", { title: `${PREFIX} Zły ref`, salespersonId: 999_999 });
  ok("POST z nieistniejącym handlowcem → 400", badRef.status === 400, badRef);

  // Kwoty-reguła 2026-11-30 (R6): kwota szacunkowa jako string — „1.500” = 400 wskazujące pole, przecinek i spacje działają.
  {
    const amb = await S("PUT", `/leads/${otherId}`, { estimatedMonthly: "1.500" });
    ok(
      "R6: PUT abonament (szacunek) „1.500” → 400 AMBIGUOUS_AMOUNT z polem",
      amb.status === 400 && amb.code === "AMBIGUOUS_AMOUNT" && amb.field === "estimatedMonthly" && /wpisz 1500 albo 1,50/.test(amb.error ?? ""),
      amb
    );
    const ambSetup = await S("PUT", `/leads/${otherId}`, { estimatedSetup: "12.000" });
    ok("R6: PUT wdrożenie (szacunek) „12.000” → 400 z polem", ambSetup.status === 400 && ambSetup.field === "estimatedSetup", ambSetup);
    // K2 (retest 2026-11-30): „1.500 zł” omijało regułę (cicha 1,5).
    const ambZl = await S("PUT", `/leads/${otherId}`, { estimatedMonthly: "1.500 zł" });
    ok("R6/K2: PUT abonament „1.500 zł” → 400 z polem", ambZl.status === 400 && ambZl.field === "estimatedMonthly", ambZl);
    const junk = await S("PUT", `/leads/${otherId}`, { estimatedMonthly: "abc" });
    ok("R6: PUT abonament „abc” → 400", junk.status === 400, junk);
    const good = await S("PUT", `/leads/${otherId}`, { estimatedMonthly: "1 234,56", estimatedSetup: "1,5" });
    ok(
      "R6: PUT „1 234,56” / „1,5” → 200 (1234,56 / 1,5)",
      good.status === 200 && leadOf(good).estimatedMonthly === 1234.56 && leadOf(good).estimatedSetup === 1.5,
      good
    );
    const dot = await S("PUT", `/leads/${otherId}`, { estimatedMonthly: "1.50" });
    ok("R6: PUT „1.50” → 200 (1,5 — dwie cyfry po kropce nie są niejednoznaczne)", dot.status === 200 && leadOf(dot).estimatedMonthly === 1.5, dot);
    const back = await S("PUT", `/leads/${otherId}`, { estimatedMonthly: 800, estimatedSetup: null });
    ok("R6: przywrócenie kwot szansy → 200", back.status === 200 && leadOf(back).estimatedMonthly === 800, back);
  }

  const updated = await S("PUT", `/leads/${leadId}`, { probability: 60, city: "Gliwice" });
  ok("PUT /leads/:id → 200", updated.status === 200, updated);
  ok("PUT zapisał zmiany", leadOf(updated).probability === 60 && leadOf(updated).city === "Gliwice", updated.data);
  const diffs = db
    .select()
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, "lead"), eq(schema.activityLog.entityId, leadId)))
    .all();
  ok(
    "PUT: dziennik ma wpis o prawdopodobieństwie i mieście",
    diffs.some((d) => d.field === "probability") && diffs.some((d) => d.field === "city"),
    diffs.map((d) => d.field)
  );

  const card = await S("GET", `/leads/${leadId}`);
  ok("GET /leads/:id → 200", card.status === 200, card);
  const detail = card.data as {
    contacts: unknown[];
    offers: unknown[];
    orders: unknown[];
    activities: { overdue: unknown[]; upcoming: unknown[]; done: unknown[] };
    history: unknown[];
  };
  ok(
    "karta: komplet sekcji (kontakty, oferty, zlecenia, aktywności, oś czasu)",
    Array.isArray(detail.contacts) &&
      Array.isArray(detail.offers) &&
      Array.isArray(detail.orders) &&
      Array.isArray(detail.activities.upcoming) &&
      detail.history.length > 0,
    Object.keys(detail)
  );
  ok("GET nieistniejącej szansy → 404", (await S("GET", "/leads/99999999")).status === 404);

  // =========================================================================
  // 2. Filtry i paginacja
  // =========================================================================
  const all = await S("GET", "/leads?q=" + encodeURIComponent(PREFIX));
  ok("lista: szukajka po tytule znajduje obie szanse", listItems(all).length === 2, listItems(all).map((i) => i.id));
  const summary = (all.data as { summary: { count: number; monthly: number; weightedMonthly: number } }).summary;
  ok("lista: summary sumuje MRR całego zbioru", summary.count === 2 && summary.monthly === 2000, summary);
  // Ważony MRR z wagi etapu (P% zniknęło z UI): nowy 10% × 1200 + oferta 60% × 800.
  ok("lista: weightedMonthly liczy wagę etapu", Math.round(summary.weightedMonthly) === 600, summary);

  const byStage = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&stage=oferta`);
  ok("filtr etapu", listItems(byStage).map((i) => i.id).join() === String(otherId), byStage);
  const byService = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&service=sswin`);
  ok("filtr usługi", listItems(byService).map((i) => i.id).join() === String(leadId), byService);
  const mine = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&salespersonId=me`);
  ok("salespersonId=me po salespeople.user_id", listItems(mine).map((i) => i.id).join() === String(leadId), mine);
  const notMine = await V("GET", `/leads?q=${encodeURIComponent(PREFIX)}&salespersonId=me`);
  ok("salespersonId=me bez konta handlowca → pusto (nie błąd)", notMine.status === 200 && listItems(notMine).length === 0, notMine);
  const noneOwner = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&salespersonId=none`);
  ok("salespersonId=none → szanse bez opiekuna", listItems(noneOwner).length === 0, noneOwner);

  const paged = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&pageSize=1&page=2&sort=title&dir=asc`);
  const pagedBody = paged.data as { total: number; page: number; pageSize: number };
  ok(
    "paginacja: total z całego zbioru, strona 2 ma jedną pozycję",
    pagedBody.total === 2 && pagedBody.page === 2 && listItems(paged).length === 1,
    pagedBody
  );

  // =========================================================================
  // 3. Następna aktywność i „gnicie”
  // =========================================================================
  const fresh = listItems(all).find((i) => i.id === leadId) as unknown as {
    rotting: boolean;
    rotReason: string | null;
    nextActivity: unknown;
  };
  ok("szansa bez aktywności gnije (no_activity)", fresh.rotting === true && fresh.rotReason === "no_activity", fresh);

  const day = plusDays(3);
  const evRes = await S("POST", "/calendar/events", {
    type: "telefon",
    title: `${PREFIX} Telefon do klienta`,
    startAt: `${day}T10:00`,
    endAt: `${day}T10:30`,
    allDay: false,
    status: "planned",
    department: "handlowy",
    technicianIds: [],
    salespersonIds: [salesperson.id],
    leadId,
  });
  ok("POST /calendar/events (handlowy, z szansą) → 201", evRes.status === 201, evRes);
  const eventId = (evRes.data as { id: number }).id;

  const afterEvent = await S("GET", `/leads/${leadId}`);
  const withNext = afterEvent.data as { rotting: boolean; rotReason: string | null; nextActivity: { id: number; type: string } | null };
  ok("po zaplanowaniu aktywności szansa przestaje gnić", withNext.rotting === false && withNext.rotReason === null, withNext);
  ok("nextActivity wskazuje właśnie to wydarzenie", withNext.nextActivity?.id === eventId && withNext.nextActivity?.type === "telefon", withNext.nextActivity);
  const rottingOnly = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&rotting=1`);
  ok(
    "filtr ?rotting=1 nie pokazuje szansy z zaplanowanym krokiem",
    !listItems(rottingOnly).some((i) => i.id === leadId),
    listItems(rottingOnly).map((i) => i.id)
  );

  // `touchLead` z mutacji kalendarza — znacznik musi się zgadzać z danymi źródłowymi.
  const stored = db.select({ ts: schema.leads.lastActivityAt }).from(schema.leads).where(eq(schema.leads.id, leadId)).get();
  const recomputed = recomputeLastActivity(db, [leadId]).get(leadId);
  const drift =
    stored?.ts && recomputed
      ? Math.abs(Date.parse(`${stored.ts.replace(" ", "T")}Z`) - Date.parse(`${recomputed.replace(" ", "T")}Z`))
      : Number.NaN;
  ok("last_activity_at zgodne z recomputeLastActivity (±2 s)", drift <= 2000, { stored: stored?.ts, recomputed });

  const del = await S("DELETE", `/calendar/events/${eventId}`);
  ok("DELETE wydarzenia → 200", del.status === 200, del);
  const afterDelete = await S("GET", `/leads/${leadId}`);
  const rotAgain = afterDelete.data as { rotting: boolean; rotReason: string | null; nextActivity: unknown };
  ok(
    "po usunięciu jedynej aktywności szansa znów gnije",
    rotAgain.rotting === true && rotAgain.rotReason === "no_activity" && rotAgain.nextActivity === null,
    rotAgain
  );

  // =========================================================================
  // 4. Zmiana etapu
  // =========================================================================
  const noLocation = await S("PATCH", `/leads/${leadId}/stage`, { stage: "wizja" });
  ok(
    "PATCH /stage → wizja bez rodzaju obiektu → 400 z listą braków (adres bez pinezki wystarcza — decyzja 2026-11-27)",
    noLocation.status === 400 && /rodzaj obiektu/i.test(noLocation.error ?? "") && !/pinezka/i.test(noLocation.error ?? ""),
    noLocation
  );
  ok(
    "PUT: uzupełnienie lokalizacji na etapie „nowy” → 200",
    (await S("PUT", `/leads/${leadId}`, { objectKind: "Wspólnota mieszkaniowa", mapsUrl: PIN, address: "ul. Testowa 1", installationType: "new", prospectPhone: "600100100" })).status === 200
  );
  // Faza 2: od „kontaktu” bramka wymaga osoby kontaktowej z telefonem i e-mailem.
  db.insert(schema.contacts).values({ leadId, firstName: "Jan", lastName: `${PREFIX}Kontakt`, phone: "600100101", email: "jan@example.invalid" }).run();
  const toWizja = await S("PATCH", `/leads/${leadId}/stage`, { stage: "wizja" });
  ok("PATCH /stage → 200", toWizja.status === 200 && leadOf(toWizja).stage === "wizja", toWizja);
  const stageLog = db
    .select()
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, "lead"), eq(schema.activityLog.entityId, leadId), eq(schema.activityLog.action, "stage_changed")))
    .all();
  ok("PATCH /stage: wpis stage_changed w dzienniku", stageLog.length === 1 && stageLog[0].summary?.includes("Nowy → Wizja") === true, stageLog);

  const lostNoReason = await S("PATCH", `/leads/${otherId}/stage`, { stage: "przegrany" });
  ok("„przegrany” bez powodu → 400", lostNoReason.status === 400, lostNoReason);
  const lost = await S("PATCH", `/leads/${otherId}/stage`, { stage: "przegrany", lostReason: "cena", lostNote: "za drogo" });
  ok("„przegrany” z powodem → 200 + lostAt", lost.status === 200 && !!leadOf(lost).lostAt, lost);
  const lostLog = db
    .select()
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, "lead"), eq(schema.activityLog.entityId, otherId), eq(schema.activityLog.action, "lost")))
    .all();
  ok("„przegrany”: wpis lost w dzienniku", lostLog.length === 1, lostLog);
  const openList = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}`);
  ok(
    "domyślna lista nie pokazuje zamkniętych",
    !listItems(openList).some((i) => i.id === otherId),
    listItems(openList).map((i) => i.id)
  );
  const closedList = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&includeClosed=1`);
  ok("includeClosed=1 pokazuje przegraną", listItems(closedList).some((i) => i.id === otherId), listItems(closedList).map((i) => i.id));

  const reopenGate = await S("PATCH", `/leads/${otherId}/stage`, { stage: "negocjacje" });
  ok("wznowienie z przegranej podlega bramce etapu docelowego → 400", reopenGate.status === 400 && (reopenGate as { code?: string }).code === "STAGE_GATE", reopenGate);
  const reopened = await S("PATCH", `/leads/${otherId}/stage`, { stage: "nowy" });
  ok(
    "powrót do otwartego etapu czyści lostAt/lostReason",
    reopened.status === 200 && leadOf(reopened).lostAt === null && leadOf(reopened).lostReason === null,
    reopened.data
  );

  // =========================================================================
  // 5. Kanban i statystyki
  // =========================================================================
  const board = await S("GET", `/leads/board?q=${encodeURIComponent(PREFIX)}`);
  const columns = (board.data as { columns: { stage: string; count: number; items: { id: number }[] }[] }).columns;
  ok("GET /leads/board zwraca kolumnę na etap", board.status === 200 && columns.length === 7, columns?.map((c) => c.stage));
  ok(
    "kanban: szansa siedzi w kolumnie swojego etapu",
    columns.find((c) => c.stage === "wizja")?.items.some((i) => i.id === leadId) === true,
    columns.find((c) => c.stage === "wizja")
  );
  const pipeline = await S("GET", "/leads/stats/pipeline?salespersonId=me");
  const stats = pipeline.data as { byStage: unknown[]; rotting: number; noNextActivity: number };
  ok("GET /leads/stats/pipeline → 200", pipeline.status === 200 && stats.byStage.length === 7, pipeline);
  ok("pipeline: liczy szanse bez następnej aktywności", stats.noNextActivity >= 1, stats);

  // =========================================================================
  // 6. Kontakty
  // =========================================================================
  const nipA = freshNip();
  const contractor = db
    .insert(schema.contractors)
    .values({ name: `${PREFIX} Klient S.A.`, nip: nipA, salespersonId: salesperson.id })
    .returning()
    .get();

  const c1 = await S("POST", "/contacts", {
    contractorId: contractor.id,
    firstName: "Jan",
    lastName: `${PREFIX}Nowicki`,
    role: "kierownik obiektu",
    phone: "600100200",
    isPrimary: true,
  });
  ok("POST /contacts → 201", c1.status === 201, c1);
  const contact1 = (c1.data as { id: number; isPrimary: boolean; fullName: string }).id;
  ok("kontakt: fullName składany na backendzie", (c1.data as { fullName: string }).fullName === `Jan ${PREFIX}Nowicki`, c1.data);

  const noRef = await S("POST", "/contacts", { lastName: `${PREFIX}Sierota` });
  ok("kontakt bez powiązania → 400", noRef.status === 400, noRef);
  // Faza 2 (pkt 8): wystarczy imię ALBO nazwisko; bez obu — 400.
  const noName = await S("POST", "/contacts", { contractorId: contractor.id, phone: "600000000" });
  ok("kontakt bez imienia i nazwiska → 400", noName.status === 400, noName);
  const firstOnly = await S("POST", "/contacts", { leadId, firstName: "Bez" });
  ok("kontakt z samym imieniem → 201", firstOnly.status === 201, firstOnly);

  const c2 = await S("POST", "/contacts", {
    contractorId: contractor.id,
    firstName: "Ewa",
    lastName: `${PREFIX}Zielona`,
    isPrimary: true,
  });
  ok("POST drugiego kontaktu „głównego” → 201", c2.status === 201, c2);
  const contact2 = (c2.data as { id: number }).id;
  const primaries = db
    .select({ id: schema.contacts.id })
    .from(schema.contacts)
    .where(and(eq(schema.contacts.contractorId, contractor.id), eq(schema.contacts.isPrimary, true)))
    .all();
  ok("główny kontakt jest dokładnie jeden i to ten nowy", primaries.length === 1 && primaries[0].id === contact2, primaries);

  const backToFirst = await S("PUT", `/contacts/${contact1}`, { isPrimary: true });
  ok("PUT isPrimary przenosi flagę", backToFirst.status === 200, backToFirst);
  const primariesAfter = db
    .select({ id: schema.contacts.id })
    .from(schema.contacts)
    .where(and(eq(schema.contacts.contractorId, contractor.id), eq(schema.contacts.isPrimary, true)))
    .all();
  ok("po przeniesieniu wciąż jeden główny", primariesAfter.length === 1 && primariesAfter[0].id === contact1, primariesAfter);

  const listContacts = await S("GET", `/contacts?contractorId=${contractor.id}`);
  ok("GET /contacts?contractorId → 2 pozycje", (listContacts.data as unknown[]).length === 2, listContacts);

  // Kontakt użyty w kalendarzu nie daje się usunąć (409 → „ustaw nieaktywny”).
  // Wydarzenie przyjmuje osobę kontaktową tylko wtedy, gdy należy ona do szansy
  // albo do JEJ kontrahenta — więc najpierw wiążemy szansę z kartoteką.
  ok("PUT: podpięcie kontrahenta do szansy", (await S("PUT", `/leads/${leadId}`, { contractorId: contractor.id })).status === 200);
  const meetingDay = plusDays(5);
  const meeting = await S("POST", "/calendar/events", {
    type: "spotkanie",
    title: `${PREFIX} Spotkanie u klienta`,
    startAt: `${meetingDay}T12:00`,
    endAt: `${meetingDay}T13:00`,
    allDay: false,
    department: "handlowy",
    technicianIds: [],
    salespersonIds: [salesperson.id],
    leadId,
    contactId: contact1,
  });
  ok("wydarzenie z osobą kontaktową → 201", meeting.status === 201, meeting);
  const del409 = await S("DELETE", `/contacts/${contact1}`);
  ok("DELETE używanego kontaktu → 409", del409.status === 409, del409);
  const del200 = await S("DELETE", `/contacts/${contact2}`);
  ok("DELETE nieużywanego kontaktu → 200", del200.status === 200, del200);

  // =========================================================================
  // 7. Konwersja szansy
  // =========================================================================
  const leadWithContact = await S("POST", "/leads", {
    title: `${PREFIX} Szansa do konwersji`,
    prospectName: `${PREFIX} Nowy Klient`,
    prospectNip: freshNip(),
    salespersonId: salesperson.id,
    estimatedMonthly: 990,
    estimatedSetup: 5000,
    services: ["kamery"],
    address: "ul. Konwersyjna 5",
    city: "Zabrze",
  });
  const convLeadId = leadOf(leadWithContact).id;
  const convContact = await S("POST", "/contacts", {
    leadId: convLeadId,
    firstName: "Marek",
    lastName: `${PREFIX}Konwersyjny`,
    phone: "601202303",
  });
  ok("kontakt przy szansie (bez kontrahenta) → 201", convContact.status === 201, convContact);
  const convContactId = (convContact.data as { id: number }).id;

  // Faza 2: `POST /leads/:id/convert` usunięte — jedyne drzwi to `POST /leads/:id/win`
  // (testy wygranej: test-pipeline-faza1, -faza0-orders, -faza2-readiness).
  const convGone = await S("POST", `/leads/${convLeadId}/convert`, { object: { name: `${PREFIX} Obiekt` } });
  ok("POST /leads/:id/convert → 404 (trasa usunięta)", convGone.status === 404, convGone);
  // Fikstura „szansa po wygranej”: kontrahent i kontakt przepięte (jak robi `win`).
  const nipB = freshNip();
  const convContractor = db.insert(schema.contractors).values({ name: `${PREFIX} Nowy Klient sp. z o.o.`, nip: nipB }).returning().get();
  db.update(schema.leads).set({ contractorId: convContractor.id, stage: "wygrany", wonAt: new Date().toISOString() }).where(eq(schema.leads.id, convLeadId)).run();
  db.update(schema.contacts).set({ contractorId: convContractor.id }).where(eq(schema.contacts.id, convContactId)).run();

  // Prefill zlecenia z tej samej szansy.
  const prefill = await S("GET", `/leads/${convLeadId}/order-prefill`);
  const pf = prefill.data as { payerNip: string; contactPhone: string; objectServices: { service: string }[]; isCameraInstallation: boolean };
  ok("order-prefill: płatnik z kontrahenta konwersji", prefill.status === 200 && pf.payerNip === nipB, prefill);
  ok("order-prefill: telefon z osoby kontaktowej", pf.contactPhone === "601202303", pf);
  ok("order-prefill: usługi mapowane na obiektowe", pf.objectServices.map((s) => s.service).join() === "kamery" && pf.isCameraInstallation === true, pf);

  // =========================================================================
  // 8. Kosz
  // =========================================================================
  ok("DELETE /leads/:id → 200", (await S("DELETE", `/leads/${otherId}`)).status === 200);
  const afterSoftDelete = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&includeClosed=1`);
  ok(
    "usunięta szansa znika z listy",
    !listItems(afterSoftDelete).some((i) => i.id === otherId),
    listItems(afterSoftDelete).map((i) => i.id)
  );
  const trash = await S("GET", `/leads?q=${encodeURIComponent(PREFIX)}&includeClosed=1&includeDeleted=1`);
  ok("includeDeleted=1 pokazuje kosz", listItems(trash).some((i) => i.id === otherId), listItems(trash).map((i) => i.id));
  // Domknięcie 2026-11-28 (pkt 3): karta szansy z kosza — 410 `LEAD_IN_TRASH` z nazwą i „kto/kiedy”.
  const inTrash = (await S("GET", `/leads/${otherId}`)) as Res & { code?: string; lead?: { id: number; title: string; deletedAt: string | null; deletedBy: string | null } };
  ok(
    "GET usuniętej szansy → 410 LEAD_IN_TRASH (nazwa, kto, kiedy)",
    inTrash.status === 410 &&
      inTrash.code === "LEAD_IN_TRASH" &&
      inTrash.lead?.id === otherId &&
      typeof inTrash.lead?.title === "string" &&
      inTrash.lead.title.includes(PREFIX) &&
      !!inTrash.lead?.deletedAt &&
      !!inTrash.lead?.deletedBy,
    inTrash
  );
  ok("410 z kosza nie niesie danych karty (oferty, kontakty, kwoty)", inTrash.data === undefined && !("offers" in (inTrash.lead ?? {})), inTrash);
  ok("konto bez handlowy/* : GET szansy z kosza → 403", (await X("GET", `/leads/${otherId}`)).status === 403);
  const restored = await S("POST", `/leads/${otherId}/restore`);
  ok("POST /leads/:id/restore → 200", restored.status === 200 && leadOf(restored).deletedAt === null, restored);
  ok("drugie przywrócenie → 409", (await S("POST", `/leads/${otherId}/restore`)).status === 409);

  // =========================================================================
  // 9. Uprawnienia (strażnik prefiksu)
  // =========================================================================
  ok("konto bez handlowy/* : GET /leads → 403", (await X("GET", "/leads")).status === 403);
  ok("konto bez handlowy/* : GET /contacts → 403", (await X("GET", "/contacts")).status === 403);
  ok("podgląd (view): GET /leads → 200", (await V("GET", "/leads")).status === 200);
  ok("podgląd (view): POST /leads → 403", (await V("POST", "/leads", { title: `${PREFIX} Nie powinno powstać` })).status === 403);
  ok("podgląd (view): PATCH /stage → 403", (await V("PATCH", `/leads/${leadId}/stage`, { stage: "oferta" })).status === 403);

  // =========================================================================
  // 10. Widoczność „tylko swoje” (src/lib/sales-scope.ts; pełny zestaw w
  //     scripts/test-sales-calendar-perms.ts, sekcja 10)
  // =========================================================================
  const rivalUser = makeUser("rival", { "handlowy/leady": "edit", "handlowy/kontakty": "edit" });
  db.update(schema.salespeople).set({ userId: rivalUser.id }).where(eq(schema.salespeople.id, otherSalesperson.id)).run();
  const R = clientFor(rivalUser);
  const managerUser = makeUser("manager", { "handlowy/leady": "view", "handlowy/wszystkie": "view" });
  const M = clientFor(managerUser);
  const rivalList = await R("GET", `/leads?q=${encodeURIComponent(PREFIX)}&includeClosed=1`);
  ok("inny handlowiec: nie widzi szansy Anny na liście", !listItems(rivalList).some((i) => i.id === leadId), listItems(rivalList).map((i) => i.id));
  ok("inny handlowiec: GET /leads/:id Anny → 404", (await R("GET", `/leads/${leadId}`)).status === 404);
  // Pkt 3 (domknięcie 2026-11-28): cudza szansa w koszu — nadal 404 bez nazwy (żadnego wycieku przez 410).
  db.update(schema.leads).set({ deletedAt: new Date().toISOString() }).where(eq(schema.leads.id, leadId)).run();
  const rivalTrash = (await R("GET", `/leads/${leadId}`)) as Res & { code?: string; lead?: unknown };
  ok("inny handlowiec: szansa Anny w koszu → 404, bez nazwy i kodu", rivalTrash.status === 404 && rivalTrash.lead === undefined && rivalTrash.code === undefined, rivalTrash);
  const ownTrash = (await S("GET", `/leads/${leadId}`)) as Res & { code?: string };
  ok("właścicielka: własna szansa w koszu → 410 LEAD_IN_TRASH", ownTrash.status === 410 && ownTrash.code === "LEAD_IN_TRASH", ownTrash);
  db.update(schema.leads).set({ deletedAt: null }).where(eq(schema.leads.id, leadId)).run();
  ok("inny handlowiec: PUT szansy Anny → 404", (await R("PUT", `/leads/${leadId}`, { title: `${PREFIX} hack` })).status === 404);
  ok("inny handlowiec: PATCH /stage Anny → 404", (await R("PATCH", `/leads/${leadId}/stage`, { stage: "oferta" })).status === 404);
  ok("inny handlowiec: /leads/pick?id= Anny → pusto", ((await R("GET", `/leads/pick?id=${leadId}`)).data as unknown[]).length === 0);
  ok("podgląd bez przypiętego handlowca: lista pusta", listItems(await V("GET", `/leads?q=${encodeURIComponent(PREFIX)}&includeClosed=1`)).length === 0);
  const mgrList = await M("GET", `/leads?q=${encodeURIComponent(PREFIX)}&includeClosed=1`);
  ok("kierownik (handlowy/wszystkie): widzi szansę Anny", listItems(mgrList).some((i) => i.id === leadId), listItems(mgrList).map((i) => i.id));
  ok("kierownik: GET /leads/:id Anny → 200", (await M("GET", `/leads/${leadId}`)).status === 200);

  // =========================================================================
  // 11. Nowa szansa po NIP-ie (docs/HANDLOWY-NOWA-SZANSA.md)
  // =========================================================================
  const bossUser = makeUser("boss", { "handlowy/leady": "edit", "handlowy/wszystkie": "view" });
  const B = clientFor(bossUser);

  // --- klient wymagany: NIP albo osoba prywatna
  const noClient = await S("POST", "/leads", { title: `${PREFIX} Bez klienta` });
  ok("POST bez NIP-u i bez kontrahenta → 400", noClient.status === 400 && /NIP/.test(noClient.error ?? ""), noClient);
  const badChecksum = await S("POST", "/leads", { title: `${PREFIX} Zły NIP`, prospectName: "X", prospectNip: "1234567890" });
  ok("POST z NIP-em o złej sumie kontrolnej → 400", badChecksum.status === 400, badChecksum);
  const nipNoName = await S("POST", "/leads", { title: `${PREFIX} NIP bez nazwy`, prospectNip: prospectNip0 });
  ok("POST prospekta z NIP-em, ale bez nazwy → 400", nipNoName.status === 400, nipNoName);
  // Faza 1, pkt 7: osób prywatnych nie obsługujemy — `privatePerson` jest ignorowane.
  const privNoNip = await S("POST", "/leads", {
    title: `${PREFIX} Dom prywatny`,
    privatePerson: true,
    prospectName: `${PREFIX} Jan Prywatny`,
    prospectPhone: "600700800",
  });
  ok("POST „osoby prywatnej” bez NIP-u → 400 (Faza 1)", privNoNip.status === 400 && /NIP/.test(privNoNip.error ?? ""), privNoNip);
  const priv = await S("POST", "/leads", {
    title: `${PREFIX} Firma z NIP-em`,
    prospectName: `${PREFIX} Jan Firma`,
    prospectNip: freshNip(),
    prospectPhone: "600700800",
  });
  ok("POST prospekta z NIP-em → 201", priv.status === 201 && !!leadOf(priv).prospectNip, priv);

  // --- opiekun: handlowiec zawsze na siebie, kierownik może wskazać
  ok("POST handlowca bez salespersonId → opiekun = on", leadOf(priv).salespersonId === salesperson.id, priv.data);
  const bossLead = await B("POST", "/leads", {
    title: `${PREFIX} Szansa od kierownika`,
    prospectName: `${PREFIX} Klient kierownika`,
    prospectNip: prospectNip0,
    salespersonId: otherSalesperson.id,
  });
  ok("POST kierownika: wskazany opiekun zostaje", bossLead.status === 201 && leadOf(bossLead).salespersonId === otherSalesperson.id, bossLead);
  const bossOwn = await B("POST", "/leads", {
    title: `${PREFIX} Szansa kierownika bez opiekuna`,
    prospectName: `${PREFIX} Klient kierownika 2`,
    prospectNip: prospectNip0,
  });
  ok("POST kierownika bez salespersonId → na siebie (nieprzypięty = brak opiekuna)", bossOwn.status === 201 && leadOf(bossOwn).salespersonId === null, bossOwn);

  // --- wizja wzwyż: rodzaj obiektu + pinezka
  const base = { prospectName: `${PREFIX} Wizja sp. z o.o.`, prospectNip: prospectNip0 };
  const wNoKind = await S("POST", "/leads", { ...base, title: `${PREFIX} W1`, stage: "wizja", mapsUrl: PIN });
  ok("POST etap wizja bez rodzaju obiektu → 400", wNoKind.status === 400 && /rodzaj obiektu/.test(wNoKind.error ?? ""), wNoKind);
  const wNoPin = await S("POST", "/leads", { ...base, title: `${PREFIX} W2`, stage: "negocjacje", objectKind: "Inne" });
  ok("POST etap negocjacje bez pinezki → 400", wNoPin.status === 400 && /pinezka/.test(wNoPin.error ?? ""), wNoPin);
  // Faza 2: komplet „wizji” = telefon/e-mail, osoba kontaktowa (pole `contact` w POST),
  // usługa, rodzaj, pinezka (link albo współrzędne), adres, typ instalacji.
  const person = { firstName: "Ewa", phone: "600200300", email: "ewa@example.invalid" };
  const wLatLng = await S("POST", "/leads", { ...base, title: `${PREFIX} W3`, stage: "wizja", objectKind: "Inne", lat: 50.1, lng: 19.1, address: "ul. Polna 2", installationType: "takeover", services: ["sswin"], prospectPhone: "600200300", contact: person });
  ok("POST etap wizja z rodzajem i samymi współrzędnymi → 201", wLatLng.status === 201, wLatLng);
  const wOk = await S("POST", "/leads", { ...base, title: `${PREFIX} W4`, stage: "kontakt", services: ["kamery"], prospectEmail: "w4@example.invalid", contact: person });
  ok("POST etap kontakt bez lokalizacji → 201 (opcjonalna)", wOk.status === 201, wOk);
  const wOkId = leadOf(wOk).id;
  ok(
    "PATCH /stage kontakt → przegrany bez lokalizacji → 200",
    (await S("PATCH", `/leads/${wOkId}/stage`, { stage: "przegrany", lostReason: "cena" })).status === 200
  );
  const wLatLngId = leadOf(wLatLng).id;
  const clearPin = await S("PUT", `/leads/${wLatLngId}`, { lat: null, lng: null });
  // Decyzja właściciela 2026-11-27: do „wizji” wystarczy pinezka ALBO adres.
  ok("PUT na etapie wizja czyszczący pinezkę przy wpisanym adresie → 200 i brak braków wizji", clearPin.status === 200 && (leadOf(clearPin).readiness as { blocked: Record<string, number> }).blocked.wizja === 0, clearPin);
  const clearBoth = await S("PUT", `/leads/${wLatLngId}`, { address: null });
  ok("PUT czyszczący też adres → 200 (zwykły zapis nie blokuje; brak w readiness)", clearBoth.status === 200 && (leadOf(clearBoth).readiness as { blocked: Record<string, number> }).blocked.wizja > 0, clearBoth);
  await S("PUT", `/leads/${wLatLngId}`, { address: "ul. Polna 2" });
  ok("PUT na etapie wizja bez dotykania lokalizacji → 200", (await S("PUT", `/leads/${wLatLngId}`, { title: `${PREFIX} W3b` })).status === 200);
  const putStage = await S("PUT", `/leads/${wOkId}`, { stage: "oferta" });
  ok("PUT zmieniający etap na ofertę bez lokalizacji → 400", putStage.status === 400, putStage);

  // --- nip-check + kontrahent kolegi
  const nipR = freshNip();
  const rivalContractor = db
    .insert(schema.contractors)
    .values({ name: `${PREFIX} Klient Piotra`, nip: nipR, city: "Bytom", phone: "500500500", email: "tajne@example.invalid", salespersonId: otherSalesperson.id })
    .returning()
    .get();
  const rivalLead = await R("POST", "/leads", {
    title: `${PREFIX} Szansa Piotra`,
    contractorId: rivalContractor.id,
  });
  ok("kolega zakłada szansę na swojego klienta → 201", rivalLead.status === 201, rivalLead);

  const check = await S("GET", `/leads/nip-check/${nipR}`);
  const chk = check.data as {
    contractor: Record<string, unknown> | null;
    openLeads: { id: number | null; title: string | null; stage: string; salespersonName: string | null; mine: boolean }[];
  };
  ok("nip-check → 200 i znajduje kontrahenta spoza portfela", check.status === 200 && chk.contractor?.id === rivalContractor.id && chk.contractor?.mine === false, check);
  ok(
    "nip-check: kontrahent tylko w minimum (id, nazwa, miasto, aktywny, mine + reachable [B5] + opiekun — Faza 1)",
    JSON.stringify(Object.keys(chk.contractor ?? {}).sort()) ===
      JSON.stringify(["active", "city", "id", "mine", "name", "reachable", "salespersonId", "salespersonName"]),
    chk.contractor
  );
  const dup = chk.openLeads[0];
  ok(
    "nip-check: cudza otwarta szansa = etap + handlowiec, bez id i tytułu",
    chk.openLeads.length === 1 && dup.id === null && dup.title === null && dup.mine === false && dup.salespersonName === `Piotr ${PREFIX}Nowak` && dup.stage === "nowy",
    chk.openLeads
  );
  const checkRival = await R("GET", `/leads/nip-check/${nipR}`);
  const chkR = checkRival.data as typeof chk;
  ok("nip-check u właściciela: mine=true i tytuł swojej szansy", chkR.contractor?.mine === true && chkR.openLeads[0]?.title === `${PREFIX} Szansa Piotra`, chkR);
  const checkExcl = await R("GET", `/leads/nip-check/${nipR}?excludeLeadId=${leadOf(rivalLead).id}`);
  ok("nip-check ?excludeLeadId pomija edytowaną szansę", (checkExcl.data as typeof chk).openLeads.length === 0, checkExcl.data);
  const checkProspect = await S("GET", `/leads/nip-check/${prospectNip0}`);
  const chkP = checkProspect.data as typeof chk;
  ok(
    "nip-check: prospekt bez kartoteki → contractor null, widzi duplikaty prospektów (własne z tytułem)",
    chkP.contractor === null && chkP.openLeads.length >= 2 && chkP.openLeads.some((l) => l.mine && l.title !== null) && chkP.openLeads.some((l) => !l.mine && l.title === null),
    chkP
  );
  ok("nip-check z błędnym NIP-em → 400", (await S("GET", "/leads/nip-check/1234567890")).status === 400);
  ok("nip-check bez handlowy/* → 403", (await X("GET", `/leads/nip-check/${nipR}`)).status === 403);

  // --- podpięcie klienta spoza portfela wyłącznie po NIP-ie
  const byIdOnly = await S("POST", "/leads", { title: `${PREFIX} Po samym id`, contractorId: rivalContractor.id });
  ok("POST z cudzym contractorId bez NIP-u → 400", byIdOnly.status === 400, byIdOnly);
  const wrongNip = await S("POST", "/leads", { title: `${PREFIX} Zły NIP`, contractorId: rivalContractor.id, contractorNip: prospectNip0 });
  ok("POST z cudzym contractorId i nie tym NIP-em → 400", wrongNip.status === 400, wrongNip);
  const putForeign = await S("PUT", `/leads/${wOkId}`, { contractorId: rivalContractor.id });
  ok("PUT z cudzym contractorId bez NIP-u → 400", putForeign.status === 400, putForeign);
  // Po zapisie szansy klient staje się „mój” (sales-scope: mam z nim szansę).
  const byNip = await S("POST", "/leads", { title: `${PREFIX} Po NIP-ie`, contractorId: rivalContractor.id, contractorNip: nipR });
  ok("POST z cudzym contractorId + zgodny NIP → 201 (bez duplikatu prospekta)", byNip.status === 201 && leadOf(byNip).contractorId === rivalContractor.id && leadOf(byNip).prospectName === null, byNip);
  ok("szansa po NIP-ie widoczna dla autora", (await S("GET", `/leads/${leadOf(byNip).id}`)).status === 200);
  // Własny klient (opiekun) — po id, bez NIP-u.
  const ownClient = await S("POST", "/leads", { title: `${PREFIX} Własny klient`, contractorId: contractor.id });
  ok("POST z własnym klientem po samym id → 201", ownClient.status === 201, ownClient);
  // Kierownik widzi cały dział — po id bez NIP-u.
  ok("POST kierownika z dowolnym contractorId → 201", (await B("POST", "/leads", { title: `${PREFIX} Kierownik po id`, contractorId: rivalContractor.id })).status === 201);

  // =========================================================================
  // 11b. Faza 0 — szanse (docs/PIPELINE-FAZA-0-KONTRAKT.md, „Agent L”)
  // =========================================================================
  {
    const insertObject = (name: string, contractorId: number, salespersonId: number | null = null) =>
      db
        .insert(schema.objects)
        .values({ name, contractorId, type: "monitoring", installationType: "new", salespersonId, hasCameras: true, cameraCount: 4 })
        .returning()
        .get();
    const ownObject = insertObject(`${PREFIX} Obiekt Anny`, contractor.id, salesperson.id);
    const rivalObject = insertObject(`${PREFIX} Obiekt Piotra`, rivalContractor.id, otherSalesperson.id);

    // --- pkt 2: convert z cudzym contractorId tylko po NIP-ie. Świeży kontrahent
    // kolegi — „Klient Piotra” jest już w portfelu Anny (szansa po NIP-ie wyżej).
    const nipF = freshNip();
    const foreignContractor = db
      .insert(schema.contractors)
      .values({ name: `${PREFIX} Drugi klient Piotra`, nip: nipF, salespersonId: otherSalesperson.id })
      .returning()
      .get();
    const mkProspect = async (title: string) =>
      leadOf(await S("POST", "/leads", { title: `${PREFIX} ${title}`, prospectName: `${PREFIX} P`, prospectNip: prospectNip0 })).id;
    const pLead = await mkProspect("Prospekt do przejęcia");
    void foreignContractor;
    ok("convert z cudzym contractorId → 404 (trasa usunięta)", (await S("POST", `/leads/${pLead}/convert`, { contractorId: foreignContractor.id, contractorNip: nipF })).status === 404);

    // --- pkt 4: PUT nie ustawia „wygrany”, a „przegrany” tylko z powodem
    const sLead = await mkProspect("Etapy przez PUT");
    const putWon = await S("PUT", `/leads/${sLead}`, { stage: "wygrany" });
    ok("PUT stage=wygrany → 400 (tylko przez win)", putWon.status === 400 && (putWon as { code?: string }).code === "WON_ONLY_BY_WIN", putWon);
    ok("PUT stage=wygrany nie zmienił etapu", leadOf(await S("GET", `/leads/${sLead}`)).stage === "nowy");
    const putLostNoReason = await S("PUT", `/leads/${sLead}`, { stage: "przegrany" });
    ok("PUT stage=przegrany bez powodu → 400", putLostNoReason.status === 400, putLostNoReason);
    const putLost = await S("PUT", `/leads/${sLead}`, { stage: "przegrany", lostReason: "cena", lostNote: "drożej o 10%" });
    const lostLead = leadOf(putLost);
    ok(
      "PUT stage=przegrany z powodem → 200 + lostAt/lostReason/lostNote",
      putLost.status === 200 && lostLead.stage === "przegrany" && !!lostLead.lostAt && lostLead.lostReason === "cena" && lostLead.lostNote === "drożej o 10%",
      putLost
    );
    const putReopen = await S("PUT", `/leads/${sLead}`, { stage: "nowy", prospectPhone: "600300400" });
    ok(
      "PUT cofnięcie z przegranej → znaczniki zamknięcia wyczyszczone",
      putReopen.status === 200 && leadOf(putReopen).lostAt === null && leadOf(putReopen).lostReason === null,
      putReopen
    );
    const postWon = await S("POST", "/leads", { title: `${PREFIX} Od razu wygrana`, prospectName: `${PREFIX} P`, prospectNip: prospectNip0, stage: "wygrany" });
    ok("POST stage=wygrany → 400", postWon.status === 400, postWon);
    // Wygrana szansa zapisywana bez zmiany etapu (dialog wysyła etap zawsze) — 200.
    const wonLeadEdit = await S("PUT", `/leads/${convLeadId}`, { stage: "wygrany", notes: "dopisek" });
    ok("PUT wygranej szansy z tym samym etapem → 200", wonLeadEdit.status === 200, wonLeadEdit);

    // --- pkt 5: objectId należy do klienta szansy i jest w zasięgu
    const foreignObj = await S("POST", "/leads", { title: `${PREFIX} Obiekt obcego klienta`, contractorId: contractor.id, objectId: rivalObject.id });
    ok("POST z objectId innego klienta → 400", foreignObj.status === 400, foreignObj);
    const prospectObj = await S("POST", "/leads", { title: `${PREFIX} Prospekt z obiektem`, prospectName: `${PREFIX} P`, prospectNip: prospectNip0, objectId: ownObject.id });
    ok("POST prospekta z objectId → 400 (obiekt tylko przy kliencie z kartoteki)", prospectObj.status === 400, prospectObj);
    const goodObj = await S("POST", "/leads", { title: `${PREFIX} Rozbudowa u Anny`, contractorId: contractor.id, objectId: ownObject.id });
    ok("POST z obiektem własnego klienta → 201", goodObj.status === 201 && leadOf(goodObj).objectId === ownObject.id, goodObj);
    const byNipObj = await S("POST", "/leads", {
      title: `${PREFIX} Rozbudowa u klienta po NIP-ie`,
      contractorId: rivalContractor.id,
      contractorNip: nipR,
      objectId: rivalObject.id,
    });
    ok("POST z obiektem klienta wskazanego po NIP-ie → 201", byNipObj.status === 201, byNipObj);
    const goodObjId = leadOf(goodObj).id;
    const putForeignObj = await S("PUT", `/leads/${goodObjId}`, { objectId: rivalObject.id });
    ok("PUT z objectId innego klienta → 400", putForeignObj.status === 400, putForeignObj);
    const putSwapClient = await S("PUT", `/leads/${goodObjId}`, { contractorId: rivalContractor.id, contractorNip: nipR });
    ok("PUT zmieniający klienta, gdy obiekt zostaje przy starym → 400", putSwapClient.status === 400, putSwapClient);
    ok("odrzucone PUT-y nie ruszyły szansy", leadOf(await S("GET", `/leads/${goodObjId}`)).objectId === ownObject.id);
    const putClearObj = await S("PUT", `/leads/${goodObjId}`, { objectId: null });
    ok("PUT odpinający obiekt → 200", putClearObj.status === 200 && leadOf(putClearObj).objectId === null, putClearObj);
    ok("PUT podpinający obiekt własnego klienta → 200", (await S("PUT", `/leads/${goodObjId}`, { objectId: ownObject.id })).status === 200);

    // pkt 1 (convert na istniejący obiekt) — przeniesione do `win` (test-pipeline-faza1, -faza2-readiness).
  }

  // =========================================================================
  // 12. Analityka handlowców „tylko swoje” (/analytics/lejek, /analytics/handlowcy)
  // =========================================================================
  {
    type Funnel = { leads: number; bySalesperson: { salespersonId: number | null; leads: number }[] };
    type Portfolio = { rows: { id: number }[]; unassigned: { objectsCount: number } };
    const anaSales = makeUser("ana-sales", { "handlowy/leady": "edit", "analityka/handlowcy": "view" });
    const anaSp = db
      .insert(schema.salespeople)
      .values({ firstName: "Celina", lastName: `${PREFIX}Analityczna`, userId: anaSales.id })
      .returning()
      .get();
    const anaUnlinked = makeUser("ana-unlinked", { "handlowy/leady": "view", "analityka/handlowcy": "view" });
    const anaBoard = makeUser("ana-board", { "analityka/handlowcy": "view" });
    const anaMgr = makeUser("ana-mgr", { "handlowy/leady": "view", "handlowy/wszystkie": "view", "analityka/handlowcy": "view" });
    db.insert(schema.leads)
      .values([
        { title: `${PREFIX} Analityka moja 1`, stage: "nowy", salespersonId: anaSp.id },
        { title: `${PREFIX} Analityka moja 2`, stage: "oferta", salespersonId: anaSp.id },
      ])
      .run();
    const AS = clientFor(anaSales);
    const AU = clientFor(anaUnlinked);
    const AB = clientFor(anaBoard);
    const AM = clientFor(anaMgr);

    const fS = await AS("GET", "/analytics/lejek");
    const fSd = fS.data as Funnel;
    ok("lejek handlowca: 200", fS.status === 200, fS);
    ok("lejek handlowca: kohorta = tylko 2 własne szanse", fSd?.leads === 2, fSd?.leads);
    ok(
      "lejek handlowca: „Handlowcy” tylko on sam",
      fSd?.bySalesperson.length === 1 && fSd.bySalesperson[0].salespersonId === anaSp.id,
      fSd?.bySalesperson
    );
    const fSo = (await AS("GET", `/analytics/lejek?salespersonId=${otherSalesperson.id}`)).data as Funnel;
    ok("lejek handlowca: filtr na kolegę NIE poszerza zasięgu (0)", fSo?.leads === 0, fSo?.leads);
    const fU = (await AU("GET", "/analytics/lejek")).data as Funnel;
    ok("lejek konta handlowego bez przypięcia: pusto", fU?.leads === 0 && fU.bySalesperson.length === 0, fU);
    const fB = (await AB("GET", "/analytics/lejek")).data as Funnel;
    const fM = (await AM("GET", "/analytics/lejek")).data as Funnel;
    ok("lejek konta bez kluczy handlowych (zarząd): cały zespół", (fB?.leads ?? 0) > 2 && fB.bySalesperson.length > 1, fB?.leads);
    ok("lejek kierownika = lejek zarządu", fM?.leads === fB?.leads, { m: fM?.leads, b: fB?.leads });
    ok("lejek handlowca bez analityka/handlowcy → 403", (await S("GET", "/analytics/lejek")).status === 403);

    const pS = (await AS("GET", "/analytics/handlowcy")).data as Portfolio;
    ok(
      "rentowność handlowców: handlowiec widzi tylko swój wiersz, bez portfela niczyjego",
      pS?.rows.length === 1 && pS.rows[0].id === anaSp.id && pS.unassigned.objectsCount === 0,
      pS
    );
    const pU = (await AU("GET", "/analytics/handlowcy")).data as Portfolio;
    ok("rentowność handlowców: nieprzypięty → brak wierszy", pU?.rows.length === 0, pU?.rows);
    const allSp = db.select({ id: schema.salespeople.id }).from(schema.salespeople).all().length;
    const pB = (await AB("GET", "/analytics/handlowcy?limit=1000")).data as Portfolio;
    const pM = (await AM("GET", "/analytics/handlowcy?limit=1000")).data as Portfolio;
    ok("rentowność handlowców: zarząd widzi wszystkich handlowców", pB?.rows.length === allSp, { got: pB?.rows.length, allSp });
    ok("rentowność handlowców: kierownik = zarząd", pM?.rows.length === pB?.rows.length, { m: pM?.rows.length, b: pB?.rows.length });
  }
} finally {
  cleanup();
}

console.log(failures === 0 ? "\nWszystkie testy przeszły." : `\n${failures} test(ów) nie przeszło.`);
process.exit(failures === 0 ? 0 : 1);
