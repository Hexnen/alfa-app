/**
 * Test modułu Oferty na prawdziwej bazie (data/alfa.db), przez trasy Hono:
 *   npx tsx scripts/test-offers.ts
 *
 * Sprawdza: numerację OF/RRRR/MM/NNN i wersje „-w2", pakiety parametryczne
 * i sztywne, trzy strumienie pieniędzy z dzierżawą włącznie, zamrożenie
 * wysłanej oferty (409) i wyjście przez nową wersję, warianty i opcje,
 * przeliczanie cen, stany magazynowe na pozycjach, bibliotekę OPISÓW (blok na
 * ofercie jest KOPIĄ wzorca, nie odwołaniem do niego), akceptację (zlecenie
 * + szkic WZ w jednej transakcji, bez ruszania stanów) oraz — najważniejsze —
 * że użytkownik bez klucza `technical/oferty-koszty` NIE dostaje pól kosztowych
 * w odpowiedzi API, a nie tylko nie widzi ich w UI.
 *
 * Sprząta po sobie HARD (prefiks __OF_TEST__), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { db, schema } from "../src/db/index.js";
import { and, eq, like, inArray } from "drizzle-orm";
import offers, { acceptOfferWithOrderSync, offersPublicRoutes } from "../src/routes/offers.js";
import activityRoutes from "../src/routes/activity.js";
import { createRateLimiter } from "../src/lib/rate-limit.js";
import { zonedToday } from "../src/lib/tz.js";
import type { User } from "../src/db/schema.js";
import { readFileSync } from "node:fs";
import { ambiguousAmountError } from "../frontend/src/lib/ambiguousAmount.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(
    `${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`
  );
  if (!cond) failures++;
}

const PREFIX = "__OF_TEST__";

/**
 * Udawany użytkownik — trasy czytają go przez `getUser(c)` (c.get("user")).
 * Bierzemy ISTNIEJĄCE id z bazy, bo `activity_log.user_id` ma klucz obcy do
 * `users` i wpis z wymyślonym id wywaliłby całą transakcję.
 */
const realUserId = db.select({ id: schema.users.id }).from(schema.users).all()[0]?.id ?? null;

function userWith(permissions: Record<string, "view" | "edit">): User {
  return {
    id: realUserId,
    email: "test@example.com",
    displayName: "Test",
    role: "user",
    permissions: JSON.stringify(permissions),
  } as unknown as User;
}

const FULL = userWith({ "technical/oferty": "edit", "technical/oferty-koszty": "edit" });
const NO_COSTS = userWith({ "technical/oferty": "edit" });

/** Aplikacja testowa z wstrzykniętym użytkownikiem (middleware auth omijamy). */
function appAs(user: User) {
  const a = new Hono();
  a.use("*", async (c, next) => {
    c.set("user", user);
    await next();
  });
  a.route("/offers", offers);
  return a;
}

const app = appAs(FULL);
const appNoCosts = appAs(NO_COSTS);

/** Publiczna trasa /public-offer — bez użytkownika, jak przed requireAuth. */
const pub = new Hono();
pub.route("/", offersPublicRoutes);

type Res = { status: number; success?: boolean; data?: any; error?: string; message?: string; code?: string; [k: string]: any };
async function callOn(a: Hono, method: string, path: string, body?: unknown): Promise<Res> {
  const res = await a.request(path, {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
      : {}),
  });
  const json = (await res.json().catch(() => null)) as Res | null;
  return { status: res.status, ...(json ?? {}) };
}
const call = (method: string, path: string, body?: unknown) => callOn(app, method, path, body);

function cleanup() {
  // Oferty: sekcje i pozycje lecą kaskadą, ale kasujemy jawnie — test ma
  // sprzątać nawet wtedy, gdy kaskada akurat jest tym, co się zepsuło.
  const offerRows = db
    .select()
    .from(schema.offers)
    .where(like(schema.offers.number, "OF/%"))
    .all()
    .filter((o) => (o.notes ?? "").includes(PREFIX) || (o.site ?? "").includes(PREFIX));
  const offerIds = offerRows.map((o) => o.id);
  if (offerIds.length) {
    db.delete(schema.offerTextBlocks)
      .where(inArray(schema.offerTextBlocks.offerId, offerIds))
      .run();
    db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offerIds)).run();
    db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offerIds)).run();
    db.delete(schema.offers).where(inArray(schema.offers.id, offerIds)).run();
  }

  const pkgs = db
    .select()
    .from(schema.offerPackages)
    .where(like(schema.offerPackages.name, `${PREFIX}%`))
    .all();
  if (pkgs.length) {
    const ids = pkgs.map((p) => p.id);
    db.delete(schema.offerPackageItems)
      .where(inArray(schema.offerPackageItems.packageId, ids))
      .run();
    db.delete(schema.offerPackages).where(inArray(schema.offerPackages.id, ids)).run();
  }

  // Katalog opisów. Bloki na ofertach wskazują na wzorce przez `set null`,
  // ale testowe oferty i tak poleciały wyżej — zostaje sam katalog.
  const texts = db
    .select()
    .from(schema.offerTexts)
    .where(like(schema.offerTexts.name, `${PREFIX}%`))
    .all();
  if (texts.length) {
    const ids = texts.map((t) => t.id);
    db.delete(schema.offerTexts).where(inArray(schema.offerTexts.id, ids)).run();
    db.delete(schema.activityLog)
      .where(
        and(
          eq(schema.activityLog.entityType, "offer_text"),
          inArray(schema.activityLog.entityId, ids)
        )
      )
      .run();
  }

  // Zlecenia i dokumenty magazynowe utworzone przez akceptację.
  const docs = db
    .select()
    .from(schema.warehouseDocuments)
    .where(like(schema.warehouseDocuments.notes, "Z oferty OF/%"))
    .all();
  if (docs.length) {
    const ids = docs.map((d) => d.id);
    db.delete(schema.warehouseMovements)
      .where(inArray(schema.warehouseMovements.documentId, ids))
      .run();
    db.delete(schema.warehouseDocumentItems)
      .where(inArray(schema.warehouseDocumentItems.documentId, ids))
      .run();
    db.delete(schema.warehouseDocuments).where(inArray(schema.warehouseDocuments.id, ids)).run();
  }
  db.delete(schema.orders).where(like(schema.orders.notes, "Z oferty OF/%")).run();

  // Towary i usługi testowe.
  const items = db
    .select()
    .from(schema.warehouseItems)
    .where(like(schema.warehouseItems.name, `${PREFIX}%`))
    .all();
  if (items.length) {
    const ids = items.map((i) => i.id);
    db.delete(schema.warehouseStock).where(inArray(schema.warehouseStock.itemId, ids)).run();
    db.delete(schema.warehouseMovements).where(inArray(schema.warehouseMovements.itemId, ids)).run();
    db.delete(schema.warehouseItems).where(inArray(schema.warehouseItems.id, ids)).run();
  }
  db.delete(schema.services).where(like(schema.services.name, `${PREFIX}%`)).run();
  db.delete(schema.leads).where(like(schema.leads.title, `${PREFIX}%`)).run();
  db.delete(schema.companies).where(like(schema.companies.name, `${PREFIX}%`)).run();
  db.delete(schema.contractors).where(like(schema.contractors.name, `${PREFIX}%`)).run();
  // Fikstury widoczności ofert (handlowcy i ich konta) — po ofertach, bo FK.
  db.delete(schema.salespeople).where(like(schema.salespeople.lastName, `${PREFIX}%`)).run();
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();

  // Wpisy dziennika po TESTOWYCH ofertach i pakietach — wyłącznie po ich id.
  // Kasowanie całego `entity_type = 'offer'` zabierałoby historię ofert
  // założonych z ekranu przez człowieka, których test nigdy nie widział.
  if (offerIds.length) {
    db.delete(schema.activityLog)
      .where(
        and(
          eq(schema.activityLog.entityType, "offer"),
          inArray(schema.activityLog.entityId, offerIds)
        )
      )
      .run();
  }
  if (pkgs.length) {
    db.delete(schema.activityLog)
      .where(
        and(
          eq(schema.activityLog.entityType, "offer_package"),
          inArray(
            schema.activityLog.entityId,
            pkgs.map((p) => p.id)
          )
        )
      )
      .run();
  }
}

try {
  cleanup();

  // --- Fikstury katalogów ---------------------------------------------------
  // Stemple wieku ceny wpisane wprost: pozycja oferty ma je oddawać z kartoteki,
  // a fikstura zakładana przez `db.insert` omija trasy, które je nadają.
  const CAMERA_PRICE_STAMP = "2026-01-15 10:00:00";
  const MOUNT_PRICE_STAMP = "2025-11-02 08:30:00";
  const camera = db
    .insert(schema.warehouseItems)
    .values({
      name: `${PREFIX} Kamera`,
      unit: "szt",
      purchasePrice: 400,
      salePrice: 500,
      priceUpdatedAt: CAMERA_PRICE_STAMP,
    })
    .returning()
    .get();
  const nvr = db
    .insert(schema.warehouseItems)
    .values({ name: `${PREFIX} Rejestrator 8ch`, unit: "szt", purchasePrice: 800, salePrice: 1000 })
    .returning()
    .get();
  const mount = db
    .insert(schema.services)
    .values({
      name: `${PREFIX} Montaż kamery`,
      unit: "szt",
      cost: 60,
      price: 150,
      category: "montaz",
      priceUpdatedAt: MOUNT_PRICE_STAMP,
    })
    .returning()
    .get();
  const subscription = db
    .insert(schema.services)
    .values({
      name: `${PREFIX} Internet`,
      unit: "mies.",
      cost: 30,
      price: 80,
      category: "abonament",
    })
    .returning()
    .get();
  const contractor = db
    .insert(schema.contractors)
    .values({ name: `${PREFIX} Klient`, nip: "1111111111", contactPerson: "Jan Kowalski", phone: "600100200", email: "jan@example.com" })
    .returning()
    .get();

  // --- Pakiet parametryczny -------------------------------------------------
  const pkgRes = await call("POST", "/offers/packages", {
    name: `${PREFIX} CCTV Dahua`,
    category: "cctv",
    manufacturer: "Dahua",
    mode: "parametric",
    params: [{ key: "cameras", label: "Liczba kamer", default: 4, min: 1, max: 64 }],
    items: [
      { source: "warehouse", warehouseItemId: camera.id, qtyPerParam: 1, paramKey: "cameras" },
      {
        source: "warehouse",
        warehouseItemId: nvr.id,
        qtyPerParam: 0.125,
        paramKey: "cameras",
        qtyRound: "up",
      },
      {
        source: "service",
        serviceId: mount.id,
        kind: "labour",
        qtyPerParam: 1,
        paramKey: "cameras",
      },
    ],
  });
  ok("pakiet utworzony", pkgRes.status === 201, pkgRes);
  const pkgId: number = pkgRes.data.id;

  const pkgList = await call("GET", "/offers/packages?category=cctv");
  ok(
    "pakiet na liście z licznikiem pozycji",
    (pkgList.data as any[]).find((p) => p.id === pkgId)?.itemCount === 3,
    pkgList.data
  );

  const badPkg = await call("POST", "/offers/packages", { name: `${PREFIX} Zły`, items: [{ source: "warehouse" }] });
  ok("pakiet z pozycją bez towaru odrzucony", badPkg.status === 400, badPkg);

  // --- Oferta ---------------------------------------------------------------
  const created = await call("POST", "/offers", {
    date: "2026-08-10",
    kind: "montaz",
    contractorId: contractor.id,
    clientName: `${PREFIX} Klient`,
    clientNip: "1111111111",
    site: `${PREFIX} Obiekt`,
    address: "ul. Testowa 1",
    notes: PREFIX,
  });
  ok("oferta utworzona", created.status === 201, created);
  ok(
    "numer w formacie OF/RRRR/MM/NNN",
    /^OF\/2026\/08\/\d{3}$/.test(created.data?.number ?? ""),
    created.data?.number
  );
  const offerId: number = created.data.id;
  const offerNumber: string = created.data.number;

  const second = await call("POST", "/offers", { date: "2026-08-10", site: `${PREFIX} Drugi`, notes: PREFIX });
  ok(
    "druga oferta dostaje kolejny numer",
    second.data?.number !== offerNumber &&
      Number(second.data.number.slice(-3)) === Number(offerNumber.slice(-3)) + 1,
    { first: offerNumber, second: second.data?.number }
  );

  const badDates = await call("POST", "/offers", {
    date: "2026-08-10",
    validUntil: "2026-08-01",
    notes: PREFIX,
  });
  ok("termin ważności przed datą oferty odrzucony", badDates.status === 400, badDates);

  // --- Sekcja z pakietu -----------------------------------------------------
  const sect = await call("POST", `/offers/${offerId}/sections`, {
    packageId: pkgId,
    params: { cameras: 8 },
  });
  ok("sekcja z pakietu dodana", sect.status === 201, sect.error);
  const detail = sect.data;
  ok("pakiet rozwinął się na 3 pozycje", detail.items.length === 3, detail.items?.length);
  ok(
    "8 kamer, 1 rejestrator, 8 montaży",
    detail.items[0].qty === 8 && detail.items[1].qty === 1 && detail.items[2].qty === 8,
    detail.items.map((i: any) => `${i.name}=${i.qty}`)
  );
  ok("tytuł sekcji z nazwy pakietu", detail.sections[0].title === `${PREFIX} CCTV Dahua`, detail.sections[0]);
  ok(
    "jednorazowo = 8×500 + 1000 + 8×150 = 6200",
    detail.totals.oneTimePrice === 6200,
    detail.totals
  );
  ok("koszt jednorazowy = 8×400 + 800 + 8×60 = 4480", detail.totals.oneTimeCost === 4480, detail.totals);
  ok(
    "stan magazynowy dopisany do pozycji towarowej",
    detail.items[0].stock === 0,
    detail.items[0]
  );
  ok(
    "pozycja usługowa nie ma stanu magazynowego",
    detail.items[2].stock === null,
    detail.items[2]
  );
  // Wiek ceny z kartoteki — sygnał niezależny od `priceDrift`: cena może się
  // zgadzać z migawką i mimo to pochodzić ze starego cennika.
  ok(
    "pozycja towarowa niesie wiek ceny z kartoteki",
    detail.items[0].priceUpdatedAt === CAMERA_PRICE_STAMP,
    detail.items[0]
  );
  ok(
    "pozycja usługowa niesie wiek ceny z katalogu usług",
    detail.items[2].priceUpdatedAt === MOUNT_PRICE_STAMP,
    detail.items[2]
  );

  // --- Abonament ------------------------------------------------------------
  const abo = await call("POST", `/offers/${offerId}/sections`, {
    category: "abonament",
    title: "Abonament",
  });
  const aboSectionId = abo.data.sections.find((s: any) => s.title === "Abonament").id;
  const withAbo = await call("POST", `/offers/${offerId}/items`, {
    sectionId: aboSectionId,
    source: "service",
    serviceId: subscription.id,
    kind: "subscription",
    billing: "monthly",
    qty: 1,
  });
  ok("pozycja abonamentowa dodana", withAbo.status === 201, withAbo.error);
  ok("abonament 80 zł/mies.", withAbo.data.totals.monthlyPrice === 80, withAbo.data.totals);
  ok("koszt abonamentu 30 zł", withAbo.data.totals.monthlyCost === 30, withAbo.data.totals);

  // --- Dzierżawa ------------------------------------------------------------
  const leased = await call("PUT", `/offers/${offerId}`, {
    date: "2026-08-10",
    contractorId: contractor.id,
    clientName: `${PREFIX} Klient`,
    site: `${PREFIX} Obiekt`,
    notes: PREFIX,
    leaseMode: "y2",
    leaseAnnualRate: 24,
  });
  ok("dzierżawa zapisana", leased.status === 200, leased.error);
  ok("podstawa = sam sprzęt (5000)", leased.data.totals.leaseBase === 5000, leased.data.totals);
  ok("rata = 100 zł/mies.", leased.data.totals.leaseMonthly === 100, leased.data.totals);
  ok(
    "sprzęt wypada z kwoty jednorazowej — zostaje robocizna 1200",
    leased.data.totals.oneTimePayable === 1200,
    leased.data.totals
  );
  ok("razem miesięcznie = 100 + 80", leased.data.totals.monthlyTotal === 180, leased.data.totals);
  ok("okres dzierżawy wyliczony z trybu", leased.data.offer.leaseMonthsEffective === 24, leased.data.offer);

  const badCustom = await call("PUT", `/offers/${offerId}`, {
    date: "2026-08-10",
    notes: PREFIX,
    leaseMode: "custom",
  });
  ok("dzierżawa „własny okres” bez liczby miesięcy odrzucona", badCustom.status === 400, badCustom);

  // --- Ukrywanie kosztów ----------------------------------------------------
  const asFull = await call("GET", `/offers/${offerId}`);
  ok("z kluczem kosztowym widać koszt pozycji", asFull.data.items[0].unitCost === 400, asFull.data.items[0]);
  ok("…i marżę oferty", asFull.data.totals.margin !== null, asFull.data.totals);

  const asLimited = await callOn(appNoCosts, "GET", `/offers/${offerId}`);
  const rawLimited = JSON.stringify(asLimited.data);
  ok("bez klucza kosztowego pozycja nie ma unitCost", asLimited.data.items[0].unitCost === undefined, asLimited.data.items[0]);
  ok("…ani lineCost", asLimited.data.items[0].lineCost === undefined, asLimited.data.items[0]);
  ok("…ani marży w sumach", asLimited.data.totals.margin === undefined, asLimited.data.totals);
  ok("…ani oneTimeCost / monthlyCost", asLimited.data.totals.oneTimeCost === undefined, asLimited.data.totals);
  // Sprawdzamy KONKRETNE nazwy pól, a nie podciąg „margin" — `marginHorizonMonths`
  // to okres, nie kwota, i ma zostać (podpisuje, czego dotyczy procent).
  for (const f of ["unitCost", "lineCost", "oneTimeCost", "monthlyCost", "horizonCost", "\"margin\"", "belowMinMargin"]) {
    ok(`w JSON-ie nie ma pola ${f}`, !rawLimited.includes(f), rawLimited.slice(0, 200));
  }
  ok(
    "…ale horyzont marży zostaje (to nie kwota)",
    asLimited.data.totals.marginHorizonMonths !== undefined,
    asLimited.data.totals
  );
  ok("…ale ceny sprzedaży zostają", asLimited.data.items[0].unitPrice === 500, asLimited.data.items[0]);
  ok("…i lista też jest przycięta", (await callOn(appNoCosts, "GET", "/offers")).data.every((o: any) => o.totals.margin === undefined));

  // --- Warianty i opcje -----------------------------------------------------
  const varA = await call("POST", `/offers/${offerId}/sections`, {
    title: "Wariant Dahua",
    variantGroup: "rejestrator",
    variantSelected: true,
  });
  const varAId = varA.data.sections.find((s: any) => s.title === "Wariant Dahua").id;
  const varB = await call("POST", `/offers/${offerId}/sections`, {
    title: "Wariant Hikvision",
    variantGroup: "rejestrator",
    variantSelected: true,
  });
  const varBId = varB.data.sections.find((s: any) => s.title === "Wariant Hikvision").id;

  await call("POST", `/offers/${offerId}/items`, {
    sectionId: varAId,
    source: "manual",
    name: "Rejestrator A",
    qty: 1,
    unitPrice: 1500,
    unitCost: 1000,
  });
  const bothVariants = await call("POST", `/offers/${offerId}/items`, {
    sectionId: varBId,
    source: "manual",
    name: "Rejestrator B",
    qty: 1,
    unitPrice: 2500,
    unitCost: 1800,
  });
  // Druga sekcja zapisana jako wybrana przechodzi przez PUT — dopiero on pilnuje
  // wyłączności w grupie. Sam POST dwóch „wybranych" nie jest jeszcze sprzeczny.
  const exclusive = await call("PUT", `/offers/${offerId}/sections/${varBId}`, {
    variantGroup: "rejestrator",
    variantSelected: true,
  });
  const sectionsAfter = exclusive.data.sections;
  const selectedCount = sectionsAfter.filter(
    (s: any) => s.variantGroup === "rejestrator" && s.variantSelected
  ).length;
  ok("w grupie wariantów wybrana jest dokładnie jedna sekcja", selectedCount === 1, sectionsAfter);
  ok(
    "do sumy wchodzi tylko wybrany wariant (6200 + 2500)",
    exclusive.data.totals.oneTimePrice === 8700,
    exclusive.data.totals
  );

  const optional = await call("PUT", `/offers/${offerId}/sections/${varAId}`, {
    variantGroup: "",
    isOptional: true,
  });
  ok(
    "sekcja opcjonalna liczy się osobno (1500)",
    optional.data.totals.optionsOneTime === 1500,
    optional.data.totals
  );

  // --- Przeliczanie cen -----------------------------------------------------
  db.update(schema.warehouseItems)
    .set({ salePrice: 550 })
    .where(eq(schema.warehouseItems.id, camera.id))
    .run();
  const drifted = await call("GET", `/offers/${offerId}`);
  ok(
    "rozjazd ceny widoczny na pozycji",
    drifted.data.items.find((i: any) => i.warehouseItemId === camera.id)?.priceDrift === 550,
    drifted.data.items[0]
  );
  // Druga kartoteka też drgnęła — dopiero wtedy widać, że aktualizacja
  // pojedynczej pozycji NIE rusza sąsiadów.
  db.update(schema.services).set({ price: 170 }).where(eq(schema.services.id, mount.id)).run();
  const preview = await call("GET", `/offers/${offerId}/reprice-preview`);
  const previewed = preview.data.find((ch: any) => ch.name === camera.name);
  ok("podgląd wymienia pozycję z ceną przed i po", previewed?.oldUnitPrice === 500 && previewed?.newUnitPrice === 550, preview.data);
  ok("podgląd widzi obie zmienione kartoteki", preview.data.length === 2, preview.data);
  ok("podgląd nic nie zapisuje", (await call("GET", `/offers/${offerId}`)).data.items[0].unitPrice === 500, "cena zmieniona przed zatwierdzeniem");

  // --- itemIds obecne, ale nie lista → 400 i NIC nie ruszone ----------------
  const badIds = await call("POST", `/offers/${offerId}/reprice`, { itemIds: 123 });
  ok("itemIds nie-tablica → 400", badIds.status === 400, badIds);
  // Pusta lista NIE znaczy „wszystkie" — brak klucza znaczy „wszystkie".
  const emptyIds = await call("POST", `/offers/${offerId}/reprice`, { itemIds: [] });
  ok(
    "itemIds: [] → 400 z podpowiedzią, nie przeliczenie całości",
    emptyIds.status === 400 && /pomiń pole/.test(emptyIds.error ?? ""),
    emptyIds
  );
  ok(
    "…i żadna pozycja nie zmieniona",
    (await call("GET", `/offers/${offerId}`)).data.items.find((i: any) => i.id === previewed.itemId)
      ?.unitPrice === 500,
    "cena przepisana mimo błędnego itemIds"
  );

  // --- Aktualizacja POJEDYNCZEJ pozycji ------------------------------------
  const updatedBefore: string = (await call("GET", `/offers/${offerId}`)).data.offer.updatedAt;
  await new Promise((r) => setTimeout(r, 5)); // stempel ma rozdzielczość ms
  const one = await call("POST", `/offers/${offerId}/reprice`, { itemIds: [previewed.itemId] });
  ok(
    "przeliczenie podbija updated_at oferty",
    typeof one.data.offer.updatedAt === "string" && one.data.offer.updatedAt > updatedBefore,
    { before: updatedBefore, after: one.data.offer.updatedAt }
  );
  ok("pojedyncza aktualizacja rusza wskazaną pozycję", one.data.items.find((i: any) => i.id === previewed.itemId)?.unitPrice === 550, one.data.items);
  ok(
    "…i nie rusza pozostałych",
    one.data.items.filter((i: any) => i.serviceId === mount.id).every((i: any) => i.unitPrice === 150),
    one.data.items.filter((i: any) => i.serviceId === mount.id)
  );
  ok("…a komunikat mówi o jednej pozycji", one.message === "Zaktualizowano ceny w 1 pozycji", one.message);
  const repriced = await call("POST", `/offers/${offerId}/reprice`);
  ok("przeliczenie zaktualizowało cenę", repriced.data.items[0].unitPrice === 550, repriced.data.items[0]);
  ok("po przeliczeniu nie ma rozjazdu", repriced.data.items[0].priceDrift === null, repriced.data.items[0]);
  const repricedAgain = await call("POST", `/offers/${offerId}/reprice`);
  ok("drugie przeliczenie nic nie zmienia", repricedAgain.message === "Ceny są aktualne", repricedAgain.message);
  ok(
    "…i nie rusza updated_at",
    repricedAgain.data.offer.updatedAt === repriced.data.offer.updatedAt,
    { first: repriced.data.offer.updatedAt, again: repricedAgain.data.offer.updatedAt }
  );

  // --- Tolerancja kosztu: szum float w unit_cost nie jest „zmianą" -----------
  const camItem = repricedAgain.data.items.find((i: any) => i.warehouseItemId === camera.id);
  ok("pozycja towarowa ma koszt z kartoteki", typeof camItem?.unitCost === "number", camItem);
  db.update(schema.offerItems)
    .set({ unitCost: camItem.unitCost + 0.001 })
    .where(eq(schema.offerItems.id, camItem.id))
    .run();
  const noisyPreview = await call("GET", `/offers/${offerId}/reprice-preview`);
  ok(
    "koszt różny o 0.001 nie trafia do podglądu przeliczenia",
    !(noisyPreview.data as any[]).some((ch) => ch.itemId === camItem.id),
    noisyPreview.data
  );
  db.update(schema.offerItems)
    .set({ unitCost: camItem.unitCost })
    .where(eq(schema.offerItems.id, camItem.id))
    .run();

  // --- Zapis sekcji jako pakiet --------------------------------------------
  const savedPkg = await call(
    "POST",
    `/offers/${offerId}/sections/${detail.sections[0].id}/save-as-package`,
    { name: `${PREFIX} Zapisany zestaw` }
  );
  ok("sekcja zapisana jako pakiet", savedPkg.status === 201, savedPkg);
  ok("zapisany pakiet jest sztywny", savedPkg.data.mode === "fixed", savedPkg.data);
  const savedDetail = await call("GET", `/offers/packages/${savedPkg.data.id}`);
  ok("pakiet przejął 3 pozycje z ilościami", savedDetail.data.items.length === 3, savedDetail.data.items);
  ok(
    "ilości przepisane jako stałe (8 kamer)",
    savedDetail.data.items[0].qtyBase === 8 && savedDetail.data.items[0].qtyPerParam === 0,
    savedDetail.data.items[0]
  );

  // --- Zamrożenie i wersje --------------------------------------------------
  const sent = await call("POST", `/offers/${offerId}/send`);
  ok("oferta wysłana", sent.status === 200 && sent.data.offer.status === "sent", sent.error);

  const blocked = await call("PUT", `/offers/${offerId}`, { date: "2026-08-11", notes: PREFIX });
  ok("edycja wysłanej oferty → 409", blocked.status === 409, blocked);
  const blockedItem = await call("POST", `/offers/${offerId}/items`, {
    sectionId: aboSectionId,
    source: "manual",
    name: "Nie wolno",
    unitPrice: 1,
  });
  ok("dodanie pozycji do wysłanej oferty → 409", blockedItem.status === 409, blockedItem);

  const emptySend = await call("POST", `/offers/${second.data.id}/send`);
  ok("pustej oferty nie da się wysłać", emptySend.status === 400, emptySend);

  const v2 = await call("POST", `/offers/${offerId}/version`);
  ok("nowa wersja utworzona", v2.status === 201, v2);
  ok("numer wersji z sufiksem -w2", v2.data.number === `${offerNumber}-w2`, v2.data.number);
  ok("wersja wraca do szkicu", v2.data.status === "draft", v2.data);
  const v2Detail = await call("GET", `/offers/${v2.data.id}`);
  ok(
    "wersja skopiowała sekcje i pozycje",
    v2Detail.data.items.length === repriced.data.items.length,
    { v2: v2Detail.data.items.length, v1: repriced.data.items.length }
  );
  ok("wersja ma te same sumy co oryginał", v2Detail.data.totals.oneTimePrice === repriced.data.totals.oneTimePrice, {
    v2: v2Detail.data.totals.oneTimePrice,
    v1: repriced.data.totals.oneTimePrice,
  });
  // O16 (bughunt 2026-11-28): w rodzinie najwyżej jeden szkic — kolejna wersja z w1 albo z w2 → 409.
  const dupFromRoot = await call("POST", `/offers/${offerId}/version`);
  ok("O16: druga wersja przy istniejącym szkicu → 409 OFFER_FAMILY_HAS_DRAFT",
    dupFromRoot.status === 409 && dupFromRoot.code === "OFFER_FAMILY_HAS_DRAFT" && dupFromRoot.draftId === v2.data.id, dupFromRoot);
  const dupFromDraft = await call("POST", `/offers/${v2.data.id}/version`);
  ok("O16: wersja ze szkicu → 409 (szkic poprawia się wprost)", dupFromDraft.status === 409, dupFromDraft);
  // R3 (retest 2026-11-28): sam SZKIC w2 nie zastępuje wysłanej w1.
  const v1NotSup = await call("GET", `/offers/${offerId}`);
  ok("R3: szkic w2 nie zastępuje w1 (status sent, supersededBy null)",
    v1NotSup.data.offer.status === "sent" && v1NotSup.data.offer.supersededBy === null, v1NotSup.data.offer);
  const v2Sent = await call("POST", `/offers/${v2.data.id}/send`);
  ok("w2 wysłana", v2Sent.status === 200, v2Sent);
  // O1: dopiero WYSŁANA w2 zastępuje w1.
  const v1Sup = await call("GET", `/offers/${offerId}`);
  ok("O1: po wysłaniu w2 w1 ma status superseded i wskazuje w2",
    v1Sup.data.offer.status === "superseded" && v1Sup.data.offer.supersededBy?.id === v2.data.id, v1Sup.data.offer);
  const w1Share = await call("POST", `/offers/${offerId}/share`);
  ok("O1: udostępnienie zastąpionej w1 → 409 OFFER_SUPERSEDED", w1Share.status === 409 && w1Share.code === "OFFER_SUPERSEDED", w1Share);
  const w2Share = await call("POST", `/offers/${v2.data.id}/share`);
  ok("w2 udostępniona", w2Share.status === 200 && !!w2Share.data?.token, w2Share);
  const v3 = await call("POST", `/offers/${v2.data.id}/version`);
  ok("trzecia wersja liczy się od korzenia, nie od kopii", v3.data.number === `${offerNumber}-w3`, v3.data.number);
  {
    const r = await pub.request(`/public-offer/${w2Share.data.token}`);
    const j = (await r.json()) as any;
    ok("R3: link klienta do w2 przy samym szkicu w3 działa (200)",
      r.status === 200 && Array.isArray(j.data?.items), { status: r.status });
    // O1: link do w1 (zastąpionej wysłaną w2) → 410 bez kwot.
    db.update(schema.offers).set({ shareToken: "__of_test_tok_w1__" }).where(eq(schema.offers.id, offerId)).run();
    const r1 = await pub.request(`/public-offer/__of_test_tok_w1__`);
    const j1 = (await r1.json()) as any;
    ok("O1: link klienta do w1 zastąpionej wysłaną w2 → 410 „zastąpiona” bez kwot",
      r1.status === 410 && j1.code === "OFFER_SUPERSEDED" && j1.data?.items === undefined && /zastąpiona/.test(j1.error), { status: r1.status, j1 });
    db.update(schema.offers).set({ shareToken: null }).where(eq(schema.offers.id, offerId)).run();
  }

  // Numeracja miesiąca nie łapie się na sufiksy wersji.
  const afterVersions = await call("POST", "/offers", { date: "2026-08-10", site: `${PREFIX} Trzeci`, notes: PREFIX });
  ok(
    "wersje nie zjadają numerów w miesiącu",
    Number(afterVersions.data.number.slice(-3)) === Number(offerNumber.slice(-3)) + 2,
    { base: offerNumber, next: afterVersions.data.number }
  );

  // --- Adres oferty z numeru (deep link) ------------------------------------
  const slug = offerNumber.toLowerCase().replace(/[^a-z0-9]/g, "");
  const byNumber = await call("GET", `/offers/number/${slug}`);
  ok("oferta spod adresu z numeru", byNumber.data?.offer?.id === offerId, byNumber.error);
  const byNumberDashes = await call("GET", `/offers/number/${offerNumber.replace(/\//g, "-")}`);
  ok(
    "myślniki w adresie też trafiają w numer",
    byNumberDashes.data?.offer?.id === offerId,
    byNumberDashes.error
  );
  const badSlug = await call("GET", "/offers/number/of000000999");
  ok("nieznany adres → 404", badSlug.status === 404, badSlug);

  // --- Sloty wariantów i przeliczanie sekcji ---------------------------------
  // Slot to jedno miejsce w zestawie, w którym pakiet WYBIERA sprzęt zależnie od
  // parametru: 1–8 kamer → rejestrator 8ch, 9–16 → 16ch, 17+ → 32ch.
  const nvr16 = db
    .insert(schema.warehouseItems)
    .values({ name: `${PREFIX} Rejestrator 16ch`, unit: "szt", purchasePrice: 1600, salePrice: 2000 })
    .returning()
    .get();
  const nvr32 = db
    .insert(schema.warehouseItems)
    .values({ name: `${PREFIX} Rejestrator 32ch`, unit: "szt", purchasePrice: 3200, salePrice: 4000 })
    .returning()
    .get();

  const slotVariants = (min: number | null, max: number | null, itemId: number) => ({
    source: "warehouse",
    warehouseItemId: itemId,
    qtyBase: 1,
    paramKey: "cameras",
    slot: "Rejestrator",
    paramMin: min,
    paramMax: max,
  });
  const slotPkgRes = await call("POST", "/offers/packages", {
    name: `${PREFIX} CCTV sloty`,
    category: "cctv",
    mode: "parametric",
    params: [{ key: "cameras", label: "Liczba kamer", default: 8, min: 1, max: 64 }],
    items: [
      { source: "warehouse", warehouseItemId: camera.id, qtyPerParam: 1, paramKey: "cameras" },
      slotVariants(null, 8, nvr.id),
      slotVariants(9, 16, nvr16.id),
      slotVariants(17, null, nvr32.id),
    ],
  });
  ok("pakiet ze slotem utworzony", slotPkgRes.status === 201, slotPkgRes);
  const slotPkgId: number = slotPkgRes.data.id;

  const overlapping = await call("POST", "/offers/packages", {
    name: `${PREFIX} Nachodzące`,
    mode: "parametric",
    params: [{ key: "cameras", label: "Kamery", default: 8, min: 1 }],
    items: [slotVariants(null, 10, nvr.id), slotVariants(9, 16, nvr16.id)],
  });
  ok("nachodzące zakresy w slocie odrzucone", overlapping.status === 400, overlapping);

  const rangeNoSlot = await call("POST", "/offers/packages", {
    name: `${PREFIX} Zakres bez slotu`,
    mode: "parametric",
    params: [{ key: "cameras", label: "Kamery", default: 8, min: 1 }],
    items: [{ source: "warehouse", warehouseItemId: camera.id, qtyBase: 1, paramMin: 5 }],
  });
  ok("zakres bez slotu odrzucony", rangeNoSlot.status === 400, rangeNoSlot);

  const slotOffer = await call("POST", "/offers", {
    date: "2026-08-10",
    contractorId: contractor.id,
    site: `${PREFIX} Sloty`,
    notes: PREFIX,
  });
  const slotOfferId: number = slotOffer.data.id;

  const slotSect = await call("POST", `/offers/${slotOfferId}/sections`, {
    packageId: slotPkgId,
    params: { cameras: 12 },
  });
  ok("sekcja ze slotem dodana", slotSect.status === 201, slotSect.error);
  const slotSectionId: number = slotSect.data.sections[0].id;
  ok(
    "12 kamer → jeden rejestrator, 16-kanałowy",
    slotSect.data.items.length === 2 &&
      slotSect.data.items[1].name === `${PREFIX} Rejestrator 16ch` &&
      slotSect.data.items[1].qty === 1,
    slotSect.data.items.map((i: any) => `${i.name}=${i.qty}`)
  );

  const reexpanded = await call("POST", `/offers/${slotOfferId}/sections/${slotSectionId}/reexpand`, {
    params: { cameras: 30 },
  });
  ok("sekcja przeliczona", reexpanded.status === 200, reexpanded.error);
  ok(
    "30 kamer → rejestrator 32-kanałowy zamiast 16",
    reexpanded.data.items.length === 2 &&
      reexpanded.data.items[0].qty === 30 &&
      reexpanded.data.items[1].name === `${PREFIX} Rejestrator 32ch`,
    reexpanded.data.items.map((i: any) => `${i.name}=${i.qty}`)
  );
  ok(
    "nowa wartość parametru zapisana na sekcji",
    JSON.parse(reexpanded.data.sections[0].params).cameras === 30,
    reexpanded.data.sections[0].params
  );

  const emptySection = await call("POST", `/offers/${slotOfferId}/sections`, {
    category: "inne",
    title: `${PREFIX} Ręczna`,
  });
  const emptySectionId: number =
    emptySection.data.sections.find((x: any) => x.id !== slotSectionId).id;
  const reexpandManual = await call(
    "POST",
    `/offers/${slotOfferId}/sections/${emptySectionId}/reexpand`,
    { params: { cameras: 10 } }
  );
  ok("przeliczenie sekcji spoza pakietu → 400", reexpandManual.status === 400, reexpandManual);

  await call("POST", `/offers/${slotOfferId}/send`);
  const reexpandSent = await call("POST", `/offers/${slotOfferId}/sections/${slotSectionId}/reexpand`, {
    params: { cameras: 8 },
  });
  ok("przeliczenie sekcji w wysłanej ofercie → 409", reexpandSent.status === 409, reexpandSent);

  // --- Akceptacja: zlecenie + szkic WZ -------------------------------------
  const stockBefore = db
    .select()
    .from(schema.warehouseStock)
    .where(eq(schema.warehouseStock.itemId, camera.id))
    .all();

  // Kwoty do porównania bierzemy z samej oferty, a nie wpisujemy na sztywno:
  // po przeliczeniu cen i dodaniu wariantu stała liczba i tak by się rozjechała,
  // a sprawdzamy tu PRZEPISANIE kwot do zlecenia, nie arytmetykę (od tego jest
  // scripts/test-offer-calc.ts).
  // O1: w1 jest zastąpiona (w2, w3) — akceptacja → 409, bez zlecenia.
  const acceptOld = await call("POST", `/offers/${offerId}/accept`);
  ok("O1: akceptacja zastąpionej w1 → 409 OFFER_SUPERSEDED", acceptOld.status === 409 && acceptOld.code === "OFFER_SUPERSEDED", acceptOld);
  const w1Blocker = await call("GET", `/offers/${offerId}`);
  ok("O1: acceptBlocker w1 mówi o zastąpieniu", /zastąpiona/.test(w1Blocker.data.offer.acceptBlocker ?? ""), w1Blocker.data.offer.acceptBlocker);

  // --- Kaskada usuwania (szkic w3) — przed akceptacją w2, bo w3 ją zastępuje ---
  const toDelete = v3.data.id;
  const before = db
    .select()
    .from(schema.offerItems)
    .where(eq(schema.offerItems.offerId, toDelete))
    .all().length;
  ok("wersja do skasowania ma pozycje", before > 0, before);
  const del = await call("DELETE", `/offers/${toDelete}`);
  ok("oferta usunięta", del.status === 200, del);
  const leftItems = db
    .select()
    .from(schema.offerItems)
    .where(eq(schema.offerItems.offerId, toDelete))
    .all();
  const leftSections = db
    .select()
    .from(schema.offerSections)
    .where(eq(schema.offerSections.offerId, toDelete))
    .all();
  ok("pozycje poleciały kaskadą", leftItems.length === 0, leftItems);
  ok("sekcje poleciały kaskadą", leftSections.length === 0, leftSections);
  {
    const r = await pub.request(`/public-offer/${w2Share.data.token}`);
    ok("O1: po usunięciu szkicu w3 link do w2 znowu działa", r.status === 200, r.status);
  }

  // Akceptujemy NAJNOWSZĄ wysłaną wersję (w2).
  const acceptId = v2.data.id;
  const beforeAccept = await call("GET", `/offers/${acceptId}`);
  // Kwoty PO rabacie dokumentu — to one stoją na papierze u klienta (Faza 0, pkt 1).
  const expectedMonthly = beforeAccept.data.totals.monthlyPriceNet;
  const expectedLease = beforeAccept.data.totals.leaseMonthlyNet;
  const expectedContract = beforeAccept.data.offer.contractMonths ?? null;

  const accepted = await call("POST", `/offers/${acceptId}/accept`);
  ok("akceptacja przeszła", accepted.status === 200, accepted.error);
  ok("powstało zlecenie", !!accepted.data.created.orderNumber, accepted.data.created);
  ok("powstał szkic WZ", accepted.data.created.warehouseDocId !== null, accepted.data.created);

  const order = db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, accepted.data.created.orderId))
    .all()[0];
  ok(
    `zlecenie ma abonament z oferty (${expectedMonthly})`,
    order?.monthlyAmount === expectedMonthly,
    { got: order?.monthlyAmount, expected: expectedMonthly }
  );
  ok(
    `zlecenie ma ratę dzierżawy (${expectedLease})`,
    order?.rentalAmount === expectedLease,
    { got: order?.rentalAmount, expected: expectedLease }
  );
  ok("zlecenie ma okres dzierżawy 24 mies.", order?.rentalLengthMonths === 24, order);
  ok(
    "czas kontraktu zlecenia = contract_months oferty (nie okres dzierżawy)",
    (order?.contractLengthMonths ?? null) === expectedContract,
    { got: order?.contractLengthMonths, expected: expectedContract }
  );
  ok("zlecenie wskazuje kontrahenta z oferty", order?.payerContractorId === contractor.id, order);

  const wz = db
    .select()
    .from(schema.warehouseDocuments)
    .where(eq(schema.warehouseDocuments.id, accepted.data.created.warehouseDocId))
    .all()[0];
  ok("WZ jest szkicem, nie zatwierdzonym", wz?.status === "draft", wz);
  ok("WZ nie ma jeszcze numeru", wz?.docNumber === null, wz);
  const wzItems = db
    .select()
    .from(schema.warehouseDocumentItems)
    .where(eq(schema.warehouseDocumentItems.documentId, wz.id))
    .all();
  ok(
    "WZ ma tylko sprzęt (kamera + rejestrator), bez robocizny i abonamentu",
    wzItems.length === 2,
    wzItems
  );

  const stockAfter = db
    .select()
    .from(schema.warehouseStock)
    .where(eq(schema.warehouseStock.itemId, camera.id))
    .all();
  ok(
    "szkic WZ NIE rusza stanów magazynowych",
    JSON.stringify(stockBefore) === JSON.stringify(stockAfter),
    { stockBefore, stockAfter }
  );

  const acceptTwice = await call("POST", `/offers/${acceptId}/accept`);
  ok("druga akceptacja tej samej oferty → 409", acceptTwice.status === 409, acceptTwice);
  // O1: po akceptacji w2 ani w1, ani nowa wersja nie założą drugiego zlecenia.
  const acceptW1After = await call("POST", `/offers/${offerId}/accept`);
  ok("O1: w1 po akceptacji w2 → 409", acceptW1After.status === 409, acceptW1After);
  const w4 = await call("POST", `/offers/${acceptId}/version`);
  ok("wersja z zaakceptowanej powstaje (np. aneks)", w4.status === 201, w4);
  const w4Sent = await call("POST", `/offers/${w4.data.id}/send`);
  ok("…i daje się wysłać", w4Sent.status === 200, w4Sent);
  const w4Accept = await call("POST", `/offers/${w4.data.id}/accept`);
  ok("O1: akceptacja kolejnej wersji w rodzinie z akceptacją → 409 OFFER_FAMILY_ACCEPTED",
    w4Accept.status === 409 && w4Accept.code === "OFFER_FAMILY_ACCEPTED", w4Accept);
  const accRow = db.select().from(schema.offers).where(eq(schema.offers.id, acceptId)).get();
  ok("O1: zaakceptowana w2 nie jest „zastąpiona” przez w4", accRow?.status === "accepted", accRow?.status);
  const ordersOfFamily = db.select().from(schema.orders).where(like(schema.orders.notes, `Z oferty ${offerNumber}%`)).all();
  ok("O1: rodzina ma dokładnie jedno zlecenie", ordersOfFamily.length === 1, ordersOfFamily.map((o) => o.notes));

  const missing = await call("GET", "/offers/99999999");
  ok("nieistniejąca oferta → 404", missing.status === 404, missing);

  // ===================================================================
  // REGRESJE Z BUGHUNTU (2026-08-31)
  // ===================================================================

  // --- Kasowanie podlega zamrożeniu ---
  const r1 = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX, clientName: `${PREFIX} Klient` });
  const r1id = r1.data.id;
  const r1s = await call("POST", `/offers/${r1id}/sections`, { title: "S" });
  await call("POST", `/offers/${r1id}/items`, {
    sectionId: r1s.data.sections[0].id, source: "manual", name: "X", qty: 1, unitPrice: 100,
  });
  await call("POST", `/offers/${r1id}/send`);
  const delSent = await call("DELETE", `/offers/${r1id}`);
  ok("kasowanie WYSŁANEJ oferty → 409", delSent.status === 409, delSent);

  // --- accept tylko z „wysłana" ---
  await call("POST", `/offers/${r1id}/reject`);
  const acceptRejected = await call("POST", `/offers/${r1id}/accept`);
  ok("akceptacja ODRZUCONEJ oferty → 409", acceptRejected.status === 409, acceptRejected);
  const rejectTwice = await call("POST", `/offers/${r1id}/reject`);
  ok("powtórne odrzucenie → 409", rejectTwice.status === 409, rejectTwice);
  // Klient nie może dostać linku do dokumentu, który sam odrzucił — publiczny
  // widok nie ma dla „rejected" żadnego oznaczenia.
  const shareRejected = await call("POST", `/offers/${r1id}/share`);
  ok(
    "udostępnienie ODRZUCONEJ oferty → 409",
    shareRejected.status === 409 && shareRejected.error === "Nie można udostępnić odrzuconej oferty",
    shareRejected
  );

  // --- reject nie działa na szkicu ---
  const r2 = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX, clientName: `${PREFIX} Klient` });
  const rejectDraft = await call("POST", `/offers/${r2.data.id}/reject`);
  ok("odrzucenie SZKICU → 409", rejectDraft.status === 409, rejectDraft);
  const shareDraft = await call("POST", `/offers/${r2.data.id}/share`);
  ok("udostępnienie SZKICU → 409", shareDraft.status === 409, shareDraft);

  // --- PUT częściowy nie kasuje reszty nagłówka ---
  const full = await call("PUT", `/offers/${r2.data.id}`, {
    date: "2026-08-10", site: PREFIX, notes: PREFIX, clientName: "Klient X", clientNip: "1234567890",
    discountPct: 10, leaseMode: "y2", leaseAnnualRate: 24,
  });
  ok("pełny zapis nagłówka", full.status === 200, full.error);
  const partial = await call("PUT", `/offers/${r2.data.id}`, { site: "Nowa nazwa" });
  const after = partial.data.offer;
  ok("częściowy PUT zmienia wskazane pole", after.site === "Nowa nazwa", after);
  ok("…i NIE kasuje klienta", after.clientName === "Klient X", after);
  ok("…ani NIP-u", after.clientNip === "1234567890", after);
  ok("…ani rabatu", after.discountPct === 10, after);
  ok("…ani dzierżawy", after.leaseMode === "y2" && after.leaseAnnualRate === 24, after);
  ok("…ani daty (numer zostaje w swoim miesiącu)", after.date === "2026-08-10", after);

  // --- Warianty: dwie sekcje w grupie nie mogą być obie wybrane ---
  const vA = await call("POST", `/offers/${r2.data.id}/sections`, {
    title: "Wariant A", variantGroup: "rej", variantSelected: true,
  });
  const vB = await call("POST", `/offers/${r2.data.id}/sections`, {
    title: "Wariant B", variantGroup: "rej", variantSelected: true,
  });
  const grupa = vB.data.sections.filter((s: any) => s.variantGroup === "rej");
  ok(
    "POST dwóch wariantów: wybrany dokładnie jeden",
    grupa.filter((s: any) => s.variantSelected).length === 1,
    grupa
  );

  // --- Nie da się odznaczyć ostatniego wybranego wariantu ---
  const selected = grupa.find((s: any) => s.variantSelected);
  const unselectLast = await call("PUT", `/offers/${r2.data.id}/sections/${selected.id}`, {
    variantSelected: false,
  });
  ok("odznaczenie jedynego wybranego wariantu → 400", unselectLast.status === 400, unselectLast);

  // --- Wyjście z grupy włącza sekcję do sum, nie zostawia jej „niewybranej" ---
  const notSelected = grupa.find((s: any) => !s.variantSelected);
  const leave = await call("PUT", `/offers/${r2.data.id}/sections/${notSelected.id}`, {
    variantGroup: "",
  });
  const left = leave.data.sections.find((s: any) => s.id === notSelected.id);
  ok("po wyjściu z grupy sekcja jest wybrana", left.variantSelected === true, left);
  ok("…i nie ma już grupy", left.variantGroup === null, left);

  void vA;

  // --- Faktyczny zakres oferty na liście ---
  {
    const listed = (await call("GET", "/offers")).data as any[];
    const withPkg = listed.find((o: any) => o.id === offerId);
    ok(
      "zakres zawiera CCTV z sekcji pakietowej",
      withPkg.scope.includes("cctv"),
      withPkg.scope
    );
    ok(
      "…abonament z POZYCJI miesięcznej, nie z kategorii sekcji",
      withPkg.scope.includes("abonament"),
      withPkg.scope
    );
    ok("…i dzierżawę, bo jest aktywna", withPkg.scope.includes("dzierzawa"), withPkg.scope);
    ok(
      "dzierżawa jest na końcu (sposób rozliczenia, nie system)",
      withPkg.scope[withPkg.scope.length - 1] === "dzierzawa",
      withPkg.scope
    );

    // Pusta sekcja to zakładka bez treści — nie zakres.
    const empty = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX, clientName: `${PREFIX} Klient` });
    await call("POST", `/offers/${empty.data.id}/sections`, { category: "sswin", title: "Pusta" });
    const afterEmpty = ((await call("GET", "/offers")).data as any[]).find(
      (o: any) => o.id === empty.data.id
    );
    ok("pusta sekcja nie trafia do zakresu", afterEmpty.scope.length === 0, afterEmpty.scope);
  }

  // --- Domyślny procent dzierżawy (117% rocznie) ---
  const cfgRes = await call("GET", "/offers/config");
  ok("konfiguracja ofert dostępna pod kluczem ofert", cfgRes.status === 200, cfgRes);
  const defaultRate = cfgRes.data.leaseAnnualRate;
  ok("domyślny procent dzierżawy = 117", defaultRate === 117, cfgRes.data);

  const r3 = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX, clientName: `${PREFIX} Klient` });
  const r3s = await call("POST", `/offers/${r3.data.id}/sections`, { title: "Sprzęt" });
  await call("POST", `/offers/${r3.data.id}/items`, {
    sectionId: r3s.data.sections[0].id, source: "manual", name: "Kamera", qty: 10,
    unitPrice: 500, unitCost: 400, kind: "material",
  });
  // Włączenie dzierżawy BEZ podania stawki ma wziąć domyślną, a nie zostawić 0.
  const leaseOn = await call("PUT", `/offers/${r3.data.id}`, { leaseMode: "y2" });
  ok("włączenie dzierżawy bez stawki bierze domyślne 117%", leaseOn.data.offer.leaseAnnualRate === 117, leaseOn.data.offer);
  // 5000 zł sprzętu × 117% / 12 = 487,50 zł/mies.
  ok("rata liczona z domyślnej stawki = 487,50", leaseOn.data.totals.leaseMonthly === 487.5, leaseOn.data.totals);
  // Jawnie podana stawka nadal wygrywa.
  const custom = await call("PUT", `/offers/${r3.data.id}`, { leaseAnnualRate: 60 });
  ok("własna stawka nadpisuje domyślną", custom.data.offer.leaseAnnualRate === 60, custom.data.offer);
  ok("…i rata idzie za nią (250)", custom.data.totals.leaseMonthly === 250, custom.data.totals);

  // ===================================================================
  // OPISY — biblioteka wzorców i bloki na ofercie
  // ===================================================================

  // --- CRUD wzorca ---
  const GWARANCJA = "**24 miesiące** na sprzęt.";
  const tpl = await call("POST", "/offers/texts", {
    name: `${PREFIX} Gwarancja`,
    category: "cctv",
    title: "Gwarancja",
    body: GWARANCJA,
  });
  ok("wzorzec opisu utworzony", tpl.status === 201, tpl);
  const tplId: number = tpl.data.id;

  const tplGet = await call("GET", `/offers/texts/${tplId}`);
  ok("wzorzec czytany po id", tplGet.data?.body === GWARANCJA, tplGet);
  const tplMissing = await call("GET", "/offers/texts/99999999");
  ok("nieistniejący wzorzec → 404", tplMissing.status === 404, tplMissing);
  const tplNoName = await call("POST", "/offers/texts", { body: "bez nazwy" });
  ok("wzorzec bez nazwy → 400", tplNoName.status === 400, tplNoName);

  const tplList = await call("GET", "/offers/texts?category=cctv");
  ok(
    "wzorzec na liście swojej kategorii",
    (tplList.data as any[]).some((t) => t.id === tplId),
    tplList.data
  );

  // --- Wzorzec „domyślny" wjeżdża na każdą nową ofertę ---
  const tplDefault = await call("POST", "/offers/texts", {
    name: `${PREFIX} Warunki płatności`,
    title: "Warunki płatności",
    body: "Przelew 14 dni.",
    isDefault: true,
  });
  ok("wzorzec domyślny utworzony", tplDefault.status === 201, tplDefault);

  const withTexts = await call("POST", "/offers", {
    date: "2026-08-10",
    site: PREFIX,
    notes: PREFIX,
    clientName: `${PREFIX} Klient`,
  });
  const wtId: number = withTexts.data.id;
  const wtFresh = await call("GET", `/offers/${wtId}`);
  // Baza może mieć już własne domyślne wzorce (seed-offer-texts.ts), więc
  // liczymy je z bazy zamiast zakładać, że testowy jest jedyny.
  const defaultCount = db
    .select({ id: schema.offerTexts.id })
    .from(schema.offerTexts)
    .where(and(eq(schema.offerTexts.active, true), eq(schema.offerTexts.isDefault, true)))
    .all().length;
  ok(
    "domyślny opis wjeżdża na świeżą ofertę",
    wtFresh.data.texts.length === defaultCount &&
      (wtFresh.data.texts as any[]).some((b) => b.textId === tplDefault.data.id),
    wtFresh.data.texts
  );

  // --- Dołączenie wzorca KOPIUJE treść ---
  const attached = await call("POST", `/offers/${wtId}/texts`, { textId: tplId });
  ok("opis z wzorca dołączony", attached.status === 201, attached);
  const block = (attached.data.texts as any[]).find((b) => b.textId === tplId);
  ok("nagłówek skopiowany z wzorca", block.title === "Gwarancja", block);
  ok("treść skopiowana z wzorca", block.body === GWARANCJA, block);
  ok("nowy blok ląduje na końcu", block.position === defaultCount + 1, block);

  // Sedno decyzji „kopia, nie referencja": poprawka wzorca nie przepisuje
  // wstecz dokumentu, który już powstał.
  const tplEdited = await call("PUT", `/offers/texts/${tplId}`, {
    name: `${PREFIX} Gwarancja`,
    category: "cctv",
    title: "Gwarancja 36",
    body: "**36 miesięcy** na sprzęt.",
  });
  ok("wzorzec zapisany", tplEdited.status === 200, tplEdited);
  const afterEdit = ((await call("GET", `/offers/${wtId}`)).data.texts as any[]).find(
    (b) => b.id === block.id
  );
  ok("blok na ofercie NIE poszedł za wzorcem", afterEdit.body === GWARANCJA, afterEdit);

  // --- PUT z samym `name` nie kasuje treści wzorca ---
  const tplRenamed = await call("PUT", `/offers/texts/${tplId}`, { name: `${PREFIX} Gwarancja 36` });
  ok("zmiana samej nazwy wzorca → 200", tplRenamed.status === 200, tplRenamed);
  ok("…title bez zmian", tplRenamed.data?.title === "Gwarancja 36", tplRenamed.data);
  ok("…body bez zmian", tplRenamed.data?.body === "**36 miesięcy** na sprzęt.", tplRenamed.data);

  // --- Przepisanie treści wzorca zostawia ślad w dzienniku ---
  const bodyLog = db
    .select()
    .from(schema.activityLog)
    .where(
      and(
        eq(schema.activityLog.entityType, "offer_text"),
        eq(schema.activityLog.entityId, tplId),
        eq(schema.activityLog.field, "body")
      )
    )
    .all();
  ok(
    "zmiana treści wzorca ma wpis w dzienniku (pole body, stara wartość)",
    bodyLog.length === 1 && bodyLog[0].oldValue === GWARANCJA,
    bodyLog
  );

  // --- Puste ciało → 400 (nazwa wymagana), nie 500 ---
  const emptyPost = await call("POST", "/offers/texts");
  ok("POST /texts bez ciała → 400", emptyPost.status === 400, emptyPost);
  const emptyPut = await call("PUT", `/offers/texts/${tplId}`);
  ok("PUT /texts/:id bez ciała → 400", emptyPut.status === 400, emptyPut);

  // --- Archiwizacja wzorca zostawia blok nietknięty ---
  const tplArchived = await call("DELETE", `/offers/texts/${tplId}`);
  ok("wzorzec zarchiwizowany", tplArchived.status === 200, tplArchived);
  const tplRow = db
    .select()
    .from(schema.offerTexts)
    .where(eq(schema.offerTexts.id, tplId))
    .all()[0];
  ok("rekord wzorca zostaje w bazie", !!tplRow, tplRow);
  ok("…z active = false", tplRow?.active === false, tplRow);
  const listActive = await call("GET", "/offers/texts");
  ok(
    "zarchiwizowany wzorzec znika z listy",
    !(listActive.data as any[]).some((t) => t.id === tplId),
    listActive.data
  );
  const listAll = await call("GET", "/offers/texts?includeInactive=1");
  ok(
    "…ale wraca przy includeInactive=1",
    (listAll.data as any[]).some((t) => t.id === tplId),
    listAll.data
  );
  const afterArchive = ((await call("GET", `/offers/${wtId}`)).data.texts as any[]).find(
    (b) => b.id === block.id
  );
  ok(
    "blok na ofercie przeżywa archiwizację wzorca",
    afterArchive?.body === GWARANCJA,
    afterArchive
  );

  /*
   * Edytor wzorca nie ma przełącznika archiwum, więc `active` w body nie
   * przychodzi. Gdyby PUT wracał wtedy do wartości fabrycznej, zapis literówki
   * w zarchiwizowanym opisie wskrzeszałby go po cichu w bibliotece.
   */
  const tplReedit = await call("PUT", `/offers/texts/${tplId}`, {
    name: `${PREFIX} Gwarancja`,
    title: "Warunki gwarancji",
    body: `${GWARANCJA} Poprawka.`,
  });
  ok("zarchiwizowany wzorzec da się poprawić", tplReedit.status === 200, tplReedit);
  ok(
    "…i zostaje zarchiwizowany",
    (tplReedit.data as any)?.active === false,
    tplReedit.data
  );

  // --- Blok własny, bez wzorca ---
  const ownRes = await call("POST", `/offers/${wtId}/texts`, {
    title: "Uwagi",
    body: "Tekst własny",
  });
  ok("własny blok dodany bez wzorca", ownRes.status === 201, ownRes);
  const ownBlock = (ownRes.data.texts as any[]).find((b) => b.title === "Uwagi");
  ok("własny blok nie ma śladu wzorca", ownBlock.textId === null, ownBlock);
  const badTpl = await call("POST", `/offers/${wtId}/texts`, { textId: 99999999 });
  ok("dołączenie nieistniejącego wzorca → 404", badTpl.status === 404, badTpl);

  // --- PUT cząstkowy ---
  const patched = await call("PUT", `/offers/${wtId}/texts/${ownBlock.id}`, {
    body: "Tekst poprawiony",
  });
  const patchedBlock = (patched.data.texts as any[]).find((b) => b.id === ownBlock.id);
  ok("PUT zmienia treść bloku", patchedBlock.body === "Tekst poprawiony", patchedBlock);
  ok("…i NIE kasuje nagłówka", patchedBlock.title === "Uwagi", patchedBlock);
  const emptyPatch = await call("PUT", `/offers/${wtId}/texts/${ownBlock.id}`);
  ok("PUT bloku bez ciała nie jest 500", emptyPatch.status < 500, emptyPatch);

  const foreignOffer = await call("POST", "/offers", {
    date: "2026-08-10",
    site: PREFIX,
    notes: PREFIX,
  });
  const foreignPut = await call(
    "PUT",
    `/offers/${foreignOffer.data.id}/texts/${ownBlock.id}`,
    { body: "x" }
  );
  ok("edycja bloku z obcej oferty → 404", foreignPut.status === 404, foreignPut);
  const foreignDelete = await call(
    "DELETE",
    `/offers/${foreignOffer.data.id}/texts/${ownBlock.id}`
  );
  ok("usunięcie bloku z obcej oferty → 404", foreignDelete.status === 404, foreignDelete);

  // --- Usuwanie bloku ---
  const throwaway = await call("POST", `/offers/${wtId}/texts`, { title: "Do skasowania" });
  const throwawayId = (throwaway.data.texts as any[]).find(
    (b) => b.title === "Do skasowania"
  ).id;
  const removed = await call("DELETE", `/offers/${wtId}/texts/${throwawayId}`);
  ok(
    "blok usunięty z oferty",
    removed.status === 200 && !(removed.data.texts as any[]).some((b) => b.id === throwawayId),
    removed.data?.texts
  );

  // --- Kolejność ---
  const beforeOrder = (await call("GET", `/offers/${wtId}`)).data.texts as any[];
  const reversed = [...beforeOrder].map((b) => b.id).reverse();
  const reorder = await call("POST", `/offers/${wtId}/texts/reorder`, { ids: reversed });
  ok("reorder zapisany", reorder.status === 200, reorder);
  ok(
    "kolejność opisów odwrócona",
    (reorder.data.texts as any[]).map((b) => b.id).join(",") === reversed.join(","),
    reorder.data.texts
  );
  const reorderForeign = await call("POST", `/offers/${wtId}/texts/reorder`, {
    ids: [...reversed, 99999999],
  });
  ok("reorder z obcym id → 400", reorderForeign.status === 400, reorderForeign);
  const reorderShort = await call("POST", `/offers/${wtId}/texts/reorder`, {
    ids: [reversed[0]],
  });
  ok("reorder z niepełną listą → 400", reorderShort.status === 400, reorderShort);

  // --- Ciało, które jest poprawnym JSON-em, ale nie obiektem → nigdy 500 ---
  // `.catch` na parserze przepuszczał `null`, `[]` i `"abc"`; pierwszy dostęp
  // do pola wywalał handler. Sprawdzamy WSZYSTKIE trasy z ciałem, o które
  // poszło w bughuncie, na każdym z trzech kształtów.
  const rawCall = (method: string, path: string, raw: string) =>
    app
      .request(path, { method, body: raw, headers: { "Content-Type": "application/json" } })
      .then(async (r) => ({ status: r.status, ...((await r.json().catch(() => ({}))) as Res) }));
  const weirdBodies = ["null", "[]", '"abc"'];
  const bodyRoutes: Array<[string, string]> = [
    ["POST", "/offers/texts"],
    ["PUT", `/offers/texts/${tplId}`],
    ["POST", `/offers/${wtId}/texts`],
    ["PUT", `/offers/${wtId}/texts/${ownBlock.id}`],
    ["POST", `/offers/${wtId}/reprice`],
    ["POST", "/offers/packages"],
    ["PUT", `/offers/${wtId}`],
    ["POST", `/offers/${wtId}/items`],
  ];
  for (const [method, path] of bodyRoutes) {
    for (const raw of weirdBodies) {
      const r = await rawCall(method, path, raw);
      ok(`${method} ${path.replace(/\d+/g, ":id")} z ciałem ${raw} → nie 500`, r.status < 500, r);
    }
  }
  const blockAfterWeird = (await call("GET", `/offers/${wtId}`)).data.texts.find(
    (b: any) => b.id === ownBlock.id
  );
  ok(
    "PUT bloku z ciałem `null` = bez zmian (treść i nagłówek zostały)",
    blockAfterWeird.body === "Tekst poprawiony" && blockAfterWeird.title === "Uwagi",
    blockAfterWeird
  );

  // --- Nagłówek/treść opisu nie-string → 400, nie ciche wyczyszczenie ---
  const tplBefore = (await call("GET", `/offers/texts/${tplId}`)).data;
  const numTitle = await call("PUT", `/offers/texts/${tplId}`, { name: tplBefore.name, title: 123 });
  ok(
    "PUT wzorca z title: 123 → 400 „musi być tekstem”",
    numTitle.status === 400 && /musi być tekstem/.test(numTitle.error ?? ""),
    numTitle
  );
  const objBody = await call("PUT", `/offers/texts/${tplId}`, { name: tplBefore.name, body: {} });
  ok("PUT wzorca z body: {} → 400", objBody.status === 400, objBody);
  const tplIntact = await call("GET", `/offers/texts/${tplId}`);
  ok(
    "…a wzorzec ma nadal swój nagłówek i treść",
    tplIntact.data.title === tplBefore.title && tplIntact.data.body === tplBefore.body,
    tplIntact.data
  );
  const blockNumTitle = await call("PUT", `/offers/${wtId}/texts/${ownBlock.id}`, { title: 123 });
  ok("PUT bloku z title: 123 → 400", blockNumTitle.status === 400, blockNumTitle);
  const addNumTitle = await call("POST", `/offers/${wtId}/texts`, { title: 123 });
  ok("POST bloku z title: 123 → 400", addNumTitle.status === 400, addNumTitle);
  const nullTitle = await call("PUT", `/offers/${wtId}/texts/${ownBlock.id}`, { title: null });
  ok(
    "PUT bloku z title: null = wyczyść (jawna decyzja klienta)",
    nullTitle.status === 200 &&
      (nullTitle.data.texts as any[]).find((b) => b.id === ownBlock.id).title === "",
    nullTitle
  );
  await call("PUT", `/offers/${wtId}/texts/${ownBlock.id}`, { title: "Uwagi" });

  // --- Zamrożenie: po wysyłce bloki są nietykalne ---
  const wtSection = await call("POST", `/offers/${wtId}/sections`, { title: "S" });
  await call("POST", `/offers/${wtId}/items`, {
    sectionId: wtSection.data.sections[0].id,
    source: "manual",
    name: "X",
    qty: 1,
    unitPrice: 100,
  });
  const parentTexts = (await call("GET", `/offers/${wtId}`)).data.texts as any[];
  const wtSent = await call("POST", `/offers/${wtId}/send`);
  ok("oferta z opisami wysłana", wtSent.status === 200, wtSent.error);

  // ===================================================================
  // LINK DLA KLIENTA — share, publiczna trasa, limiter
  // ===================================================================
  const shared = await call("POST", `/offers/${wtId}/share`);
  ok(
    "udostępnienie wysłanej oferty → 200 z 48-znakowym tokenem",
    shared.status === 200 && typeof shared.data?.token === "string" && shared.data.token.length === 48,
    shared
  );
  const wtToken: string = shared.data.token;

  const pubOk = await pub.request(`/public-offer/${wtToken}`);
  ok("publiczna oferta po tokenie → 200", pubOk.status === 200, pubOk.status);
  const pubJson = (await pubOk.json()) as Res;
  // Autor to login z sesji testowej. Wewnętrznie login zostaje jako ślad, ale
  // na dokument dla klienta idzie wyłącznie nazwa — albo nic.
  const authorAccount = db
    .select({ email: schema.users.email, displayName: schema.users.displayName })
    .from(schema.users)
    .all()
    .find((u) => u.email.toLowerCase() === "test@example.com");
  ok(
    "publiczny preparedBy: brak konta autora → null, nie login",
    pubJson.data?.offer?.preparedBy === (authorAccount?.displayName ?? null),
    pubJson.data?.offer
  );
  ok(
    "wewnętrzny preparedBy zostaje loginem",
    (await call("GET", `/offers/${wtId}`)).data.offer.preparedBy ===
      (authorAccount?.displayName || "test@example.com"),
    (await call("GET", `/offers/${wtId}`)).data.offer.preparedBy
  );
  ok(
    "publiczna projekcja nie ma pól kosztowych",
    pubJson.data?.items?.every((i: any) => i.unitCost === undefined && i.lineCost === undefined),
    pubJson.data?.items
  );

  const pubShort = await pub.request("/public-offer/abc");
  ok("krótki token → 404 (jak zły)", pubShort.status === 404, pubShort.status);
  const pubWrong = await pub.request(`/public-offer/${"0".repeat(48)}`);
  ok("zły token → 404", pubWrong.status === 404, pubWrong.status);

  // Limiter liczy OSTATNI człon XFF (dokłada go proxy). Rotacja pierwszego
  // członu — jedyne, co kontroluje klient — nie rozmnaża kluczy.
  let limited = 0;
  for (let i = 0; i < 61; i++) {
    const r = await pub.request(`/public-offer/${"0".repeat(48)}`, {
      headers: { "x-forwarded-for": `10.0.${i}.1, 203.0.113.7` },
    });
    if (r.status === 429) limited++;
  }
  ok("61 żądań z rotowanym pierwszym członem XFF → dokładnie ostatnie zbite (429)", limited === 1, limited);
  const otherLast = await pub.request(`/public-offer/${"0".repeat(48)}`, {
    headers: { "x-forwarded-for": "10.0.0.1, 198.51.100.9" },
  });
  ok("inny ostatni człon XFF → osobna pula (404, nie 429)", otherLast.status === 404, otherLast.status);
  // Bez sufitu globalnego zbicie jednego IP nie zamyka dokumentu innym.
  const stillOpen = await pub.request(`/public-offer/${wtToken}`, {
    headers: { "x-forwarded-for": "198.51.100.10" },
  });
  ok("zbity jeden adres nie zamyka oferty pozostałym", stillOpen.status === 200, stillOpen.status);

  const addFrozen = await call("POST", `/offers/${wtId}/texts`, { title: "Za późno" });
  ok("dodanie opisu do WYSŁANEJ oferty → 409", addFrozen.status === 409, addFrozen);
  const editFrozen = await call("PUT", `/offers/${wtId}/texts/${ownBlock.id}`, { body: "x" });
  ok("edycja opisu na WYSŁANEJ ofercie → 409", editFrozen.status === 409, editFrozen);
  const delFrozen = await call("DELETE", `/offers/${wtId}/texts/${ownBlock.id}`);
  ok("usunięcie opisu z WYSŁANEJ oferty → 409", delFrozen.status === 409, delFrozen);
  const reorderFrozen = await call("POST", `/offers/${wtId}/texts/reorder`, { ids: reversed });
  ok("reorder na WYSŁANEJ ofercie → 409", reorderFrozen.status === 409, reorderFrozen);

  // --- Nowa wersja odtwarza opisy Z RODZICA, nie z katalogu ---
  const wtVersion = await call("POST", `/offers/${wtId}/version`);
  ok("wersja UDOSTĘPNIONEJ oferty utworzona (201, nie 500 z UNIQUE)", wtVersion.status === 201, wtVersion);
  const wtVersionRow = db.select().from(schema.offers).where(eq(schema.offers.id, wtVersion.data.id)).get();
  ok("nowa wersja NIE dziedziczy tokenu linku", wtVersionRow?.shareToken === null, wtVersionRow?.shareToken);
  const wtParentRow = db.select().from(schema.offers).where(eq(schema.offers.id, wtId)).get();
  ok("rodzic zachowuje swój token", wtParentRow?.shareToken === wtToken, wtParentRow?.shareToken);
  const versionTexts = (await call("GET", `/offers/${wtVersion.data.id}`)).data.texts as any[];
  ok(
    "wersja przenosi komplet opisów rodzica",
    versionTexts.length === parentTexts.length &&
      versionTexts.map((b) => b.body).join("|") === parentTexts.map((b) => b.body).join("|"),
    versionTexts
  );
  ok(
    "…jako nowe rekordy, nie te same wiersze",
    versionTexts.every((b) => !parentTexts.some((pb) => pb.id === b.id)),
    versionTexts.map((b) => b.id)
  );

  // ===================================================================
  // REGRESJE Z BUGHUNTU — FALA 2 (2026-09-05)
  // ===================================================================

  // --- Odrzucenie gasi link dla klienta ---
  const rj = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX, clientName: `${PREFIX} Klient` });
  const rjId = rj.data.id;
  const rjSec = await call("POST", `/offers/${rjId}/sections`, { title: "S" });
  await call("POST", `/offers/${rjId}/items`, {
    sectionId: rjSec.data.sections[0].id, source: "manual", name: "X", qty: 1, unitPrice: 100,
  });
  await call("POST", `/offers/${rjId}/send`);
  const rjShare = await call("POST", `/offers/${rjId}/share`);
  const rjToken: string = rjShare.data.token;
  ok("odrzucana oferta: link działa przed odrzuceniem", (await pub.request(`/public-offer/${rjToken}`)).status === 200);
  const rjReject = await call("POST", `/offers/${rjId}/reject`);
  ok("odrzucenie → 200", rjReject.status === 200, rjReject);
  ok(
    "po odrzuceniu stary link → 404",
    (await pub.request(`/public-offer/${rjToken}`)).status === 404
  );
  ok(
    "…a shareToken w bazie wyzerowany",
    db.select().from(schema.offers).where(eq(schema.offers.id, rjId)).get()?.shareToken === null
  );
  // Obrona w głąb: token wraca „z innej ścieżki" (ręcznie w bazie) — publiczna
  // trasa i tak nie serwuje odrzuconej.
  db.update(schema.offers).set({ shareToken: rjToken }).where(eq(schema.offers.id, rjId)).run();
  ok(
    "odrzucona z przywróconym tokenem nadal → 404",
    (await pub.request(`/public-offer/${rjToken}`)).status === 404
  );

  // --- share wymaga pozycji WLICZONEJ w kwotę ---
  const zero = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX, clientName: `${PREFIX} Klient` });
  const zeroId = zero.data.id;
  const zeroSec = await call("POST", `/offers/${zeroId}/sections`, { title: "Opcja", isOptional: true });
  await call("POST", `/offers/${zeroId}/items`, {
    sectionId: zeroSec.data.sections[0].id, source: "manual", name: "X", qty: 1, unitPrice: 100,
  });
  // O13 (bughunt 2026-11-28): oferta na 0,00 zł nie wychodzi do klienta.
  const zeroSent = await call("POST", `/offers/${zeroId}/send`);
  ok("O13: oferta z samą sekcją opcjonalną (0,00 zł) → 400 OFFER_SEND_INCOMPLETE",
    zeroSent.status === 400 && zeroSent.code === "OFFER_SEND_INCOMPLETE" && Array.isArray(zeroSent.problems), zeroSent);
  // Obrona w głąb `share`: status „wysłana” ustawiony z pominięciem trasy (stara baza).
  const forceSent = (id: number) =>
    db.update(schema.offers).set({ status: "sent", sentAt: "2026-08-10" }).where(eq(schema.offers.id, id)).run();
  forceSent(zeroId);
  const zeroShare = await call("POST", `/offers/${zeroId}/share`);
  ok(
    "share oferty bez pozycji wliczonych → 409",
    zeroShare.status === 409 && /nie ma czego udostępnić/.test(zeroShare.error ?? ""),
    zeroShare
  );
  // Ta sama oferta z niewybranym wariantem — też 409; z pozycją wliczoną — 200.
  const zeroV = await call("POST", `/offers/${zeroId}/version`);
  const zvId = zeroV.data.id;
  // Wariant „A" (wybrany, pusty) i „B" (druga sekcja w grupie — automatycznie
  // niewybrana) z jedyną pozycją: nic nie wchodzi do kwoty.
  await call("POST", `/offers/${zvId}/sections`, { title: "A", variantGroup: "g" });
  const zvSec = await call("POST", `/offers/${zvId}/sections`, { title: "B", variantGroup: "g" });
  const zvSecB = zvSec.data.sections.find((s: any) => s.title === "B");
  ok("druga sekcja w grupie wariantów jest niewybrana", zvSecB.variantSelected === false, zvSecB);
  await call("POST", `/offers/${zvId}/items`, {
    sectionId: zvSecB.id, source: "manual", name: "Y", qty: 1, unitPrice: 50,
  });
  const zvSent = await call("POST", `/offers/${zvId}/send`);
  ok("O13: oferta z opcją i niewybranym wariantem (0,00 zł) → 400", zvSent.status === 400, zvSent);
  forceSent(zvId);
  const zvShare = await call("POST", `/offers/${zvId}/share`);
  ok("share z niewybranym wariantem i opcją → 409", zvShare.status === 409, zvShare);
  const zeroW = await call("POST", `/offers/${zvId}/version`);
  const zwSec = await call("POST", `/offers/${zeroW.data.id}/sections`, { title: "C" });
  await call("POST", `/offers/${zeroW.data.id}/items`, {
    sectionId: zwSec.data.sections.find((s: any) => s.title === "C").id,
    source: "manual", name: "Z", qty: 1, unitPrice: 10,
  });
  const zwSent = await call("POST", `/offers/${zeroW.data.id}/send`);
  ok("O13: oferta bez terminu ważności wychodzi z domyślnymi 30 dniami",
    zwSent.status === 200 && !!zwSent.data.offer.validUntil && /30 dni/.test(zwSent.message ?? ""), zwSent);
  ok("share z choć jedną pozycją wliczoną → 200", (await call("POST", `/offers/${zeroW.data.id}/share`)).status === 200);

  // --- Koszt 0 vs brak kosztu w kartotece: reprice nie kasuje kosztu ---
  const noCostItem = db
    .insert(schema.warehouseItems)
    .values({ name: `${PREFIX} Uchwyt bez kosztu`, unit: "szt", purchasePrice: null, salePrice: 20 })
    .returning()
    .get();
  const nc = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX, clientName: `${PREFIX} Klient` });
  const ncId = nc.data.id;
  const ncSec = await call("POST", `/offers/${ncId}/sections`, { title: "S" });
  const ncAdd = await call("POST", `/offers/${ncId}/items`, {
    sectionId: ncSec.data.sections[0].id, source: "warehouse", warehouseItemId: noCostItem.id, qty: 1,
  });
  const ncItem = ncAdd.data.items.find((i: any) => i.warehouseItemId === noCostItem.id);
  ok("pozycja z towaru bez ceny zakupu ma unitCost null", ncItem?.unitCost === null, ncItem);
  db.update(schema.offerItems).set({ unitCost: 0 }).where(eq(schema.offerItems.id, ncItem.id)).run();
  const ncPreview = await call("GET", `/offers/${ncId}/reprice-preview`);
  ok("koszt 0 przy braku kosztu w kartotece NIE jest zmianą (podgląd pusty)", ncPreview.data.length === 0, ncPreview.data);
  const ncReprice = await call("POST", `/offers/${ncId}/reprice`);
  ok("reprice mówi „aktualne”", ncReprice.message === "Ceny są aktualne", ncReprice.message);
  ok(
    "…i koszt pozycji został 0, nie null",
    ncReprice.data.items.find((i: any) => i.id === ncItem.id)?.unitCost === 0,
    ncReprice.data.items
  );
  // Cena drgnęła, koszt w kartotece dalej nieznany → przepisujemy cenę, koszt zostaje.
  db.update(schema.warehouseItems).set({ salePrice: 25 }).where(eq(schema.warehouseItems.id, noCostItem.id)).run();
  const ncPreview2 = await call("GET", `/offers/${ncId}/reprice-preview`);
  ok(
    "zmiana ceny przy nieznanym koszcie: podgląd zachowuje stary koszt",
    ncPreview2.data.length === 1 && ncPreview2.data[0].newUnitCost === 0 && ncPreview2.data[0].newUnitPrice === 25,
    ncPreview2.data
  );
  const ncReprice2 = await call("POST", `/offers/${ncId}/reprice`);
  const ncAfter = ncReprice2.data.items.find((i: any) => i.id === ncItem.id);
  ok("…a zapis przepisuje cenę i zostawia koszt 0", ncAfter?.unitPrice === 25 && ncAfter?.unitCost === 0, ncAfter);

  // --- Widoczność „tylko swoje” vs klucz kosztowy (src/lib/sales-scope.ts) ---
  // Handlowiec (klucze handlowe bez `handlowy/wszystkie`) widzi tylko swoje oferty
  // NIEZALEŻNIE od `technical/oferty-koszty`; klucz kosztowy daje pola kosztów,
  // nie cudze oferty. Konta czysto techniczne i kierownik — bez zmian.
  {
    const mkUser = (suffix: string, permissions: Record<string, "view" | "edit">): User =>
      db
        .insert(schema.users)
        .values({
          email: `${PREFIX}${suffix}@example.invalid`,
          passwordHash: "x",
          displayName: `${PREFIX}${suffix}`,
          role: "user",
          permissions: JSON.stringify(permissions),
        })
        .returning()
        .get();
    const SALES_COSTS = { "handlowy/leady": "edit", "technical/oferty": "edit", "technical/oferty-koszty": "edit" } as const;
    const SALES_NO_COSTS = { "handlowy/leady": "edit", "technical/oferty": "edit" } as const;
    const uA = mkUser("vis-a", SALES_COSTS);
    const uANoCost = mkUser("vis-a2", SALES_NO_COSTS);
    const uB = mkUser("vis-b", SALES_COSTS);
    const uMgr = mkUser("vis-mgr", { ...SALES_COSTS, "handlowy/wszystkie": "view" });
    const spA = db.insert(schema.salespeople).values({ firstName: "Ola", lastName: `${PREFIX}A`, userId: uA.id }).returning().get();
    const spB = db.insert(schema.salespeople).values({ firstName: "Jan", lastName: `${PREFIX}B`, userId: uB.id }).returning().get();
    // Drugie konto Oli bez klucza kosztowego, przypięte przez podmianę userId na czas sprawdzenia.
    const offA = await call("POST", "/offers", { date: "2026-08-11", site: PREFIX, notes: `${PREFIX} vis A`, salespersonId: spA.id });
    const offB = await call("POST", "/offers", { date: "2026-08-11", site: PREFIX, notes: `${PREFIX} vis B`, salespersonId: spB.id });
    ok("oferty widoczności założone", offA.status === 201 && offB.status === 201, [offA.status, offB.status]);
    const idA = offA.data.id;
    const idB = offB.data.id;
    const listIds = async (a: Hono) => ((await callOn(a, "GET", "/offers")).data as any[]).map((o) => o.id);

    const appA = appAs(uA);
    const idsA = await listIds(appA);
    ok("handlowiec Z kluczem kosztowym: lista ma własną ofertę", idsA.includes(idA), idsA.length);
    ok("handlowiec Z kluczem kosztowym: lista NIE ma cudzej", !idsA.includes(idB));
    ok("handlowiec Z kluczem kosztowym: GET cudzej → 404", (await callOn(appA, "GET", `/offers/${idB}`)).status === 404);
    ok("handlowiec Z kluczem kosztowym: PUT cudzej → 404", (await callOn(appA, "PUT", `/offers/${idB}`, { notes: `${PREFIX} hack` })).status === 404);
    const ownA = await callOn(appA, "GET", `/offers/${idA}`);
    ok("handlowiec Z kluczem kosztowym: własna oferta z polami kosztów", ownA.status === 200 && ownA.data.totals.margin !== undefined, ownA.data?.totals);

    db.update(schema.salespeople).set({ userId: uANoCost.id }).where(eq(schema.salespeople.id, spA.id)).run();
    const appA2 = appAs(uANoCost);
    const idsA2 = await listIds(appA2);
    ok("handlowiec BEZ klucza kosztowego: własna tak, cudza nie", idsA2.includes(idA) && !idsA2.includes(idB), idsA2.length);
    const ownA2 = await callOn(appA2, "GET", `/offers/${idA}`);
    ok("handlowiec BEZ klucza kosztowego: własna bez pól kosztów", ownA2.status === 200 && ownA2.data.totals.margin === undefined, ownA2.data?.totals);
    ok("handlowiec BEZ klucza kosztowego: GET cudzej → 404", (await callOn(appA2, "GET", `/offers/${idB}`)).status === 404);
    db.update(schema.salespeople).set({ userId: uA.id }).where(eq(schema.salespeople.id, spA.id)).run();

    const idsB = await listIds(appAs(uB));
    ok("drugi handlowiec: tylko swoja", idsB.includes(idB) && !idsB.includes(idA), idsB.length);
    const idsMgr = await listIds(appAs(uMgr));
    ok("kierownik (handlowy/wszystkie): obie", idsMgr.includes(idA) && idsMgr.includes(idB));
    const idsTech = await listIds(app);
    ok("konto techniczne z kluczem kosztowym (bez kluczy handlowych): obie", idsTech.includes(idA) && idsTech.includes(idB));
    const idsTechNoCost = await listIds(appNoCosts);
    ok("konto techniczne bez klucza kosztowego: obie", idsTechNoCost.includes(idA) && idsTechNoCost.includes(idB));
  }

  // --- Limiter: twardy sufit kluczy i O(1) amortyzowane ---
  {
    const lim = createRateLimiter({ limit: 5, windowMs: 60_000, maxKeys: 5000 });
    for (let i = 0; i < 10_000; i++) lim.check(`k${i}`);
    ok("limiter: 10k kluczy → rozmiar mapy ≤ maxKeys", lim.size() <= 5000, lim.size());
    ok("limiter: najstarszy klucz wypadł, najświeższy został", lim.remaining("k0") === 5 && lim.remaining("k9999") === 4, {
      k0: lim.remaining("k0"), k9999: lim.remaining("k9999"),
    });
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) lim.check(`n${i}`);
    const ms = performance.now() - t0;
    ok(`limiter: 1000 check() przy pełnej mapie < 5 ms (${ms.toFixed(2)} ms)`, ms < 5, ms);
    ok("limiter: po dołożeniu 1000 kluczy rozmiar nadal ≤ maxKeys", lim.size() <= 5000, lim.size());
  }

  // ===================================================================
  // BUGHUNT 2026-11-28 (docs/BUGHUNT-2026-11-28-OFERTY.md) — naprawy backendu
  // ===================================================================
  {
    const today = zonedToday();
    const addDays = (d: string, n: number) => {
      const x = new Date(`${d}T00:00:00Z`);
      x.setUTCDate(x.getUTCDate() + n);
      return x.toISOString().slice(0, 10);
    };
    /** Oferta z klientem z kartoteki, jedną sekcją i pozycją ręczną 1000 zł (koszt 600). */
    const mk = async (extra: Record<string, unknown> = {}) => {
      const o = await call("POST", "/offers", {
        date: "2026-08-10", site: PREFIX, notes: PREFIX, contractorId: contractor.id,
        clientName: `${PREFIX} Klient`, clientNip: "1111111111", ...extra,
      });
      const sec = await call("POST", `/offers/${o.data.id}/sections`, { title: "S" });
      const secId = sec.data.sections[0].id as number;
      await call("POST", `/offers/${o.data.id}/items`, {
        sectionId: secId, source: "manual", name: "Robota", qty: 1, unitPrice: 1000, unitCost: 600, kind: "labour",
      });
      return { id: o.data.id as number, number: o.data.number as string, secId };
    };

    // --- O2: ilość ułamkowa w jednostce niepodzielnej ---
    {
      const o = await mk();
      const frac = await call("POST", `/offers/${o.id}/items`, {
        sectionId: o.secId, source: "warehouse", warehouseItemId: camera.id, qty: 1.5,
      });
      ok("O2: 1,5 szt towaru przy zapisie → 400 OFFER_QTY_NOT_INTEGER",
        frac.status === 400 && frac.code === "OFFER_QTY_NOT_INTEGER" && /Kamera/.test(frac.error ?? "") && /„szt”/.test(frac.error ?? ""), frac);
      const whole = await call("POST", `/offers/${o.id}/items`, {
        sectionId: o.secId, source: "warehouse", warehouseItemId: camera.id, qty: 2,
      });
      ok("O2: 2 szt przechodzi", whole.status === 201, whole);
      const camItem = whole.data.items.find((i: any) => i.warehouseItemId === camera.id);
      const put = await call("PUT", `/offers/${o.id}/items/${camItem.id}`, { qty: "1,5" });
      ok("O2: PUT 1,5 szt → 400 z itemId", put.status === 400 && put.code === "OFFER_QTY_NOT_INTEGER" && put.itemId === camItem.id, put);
      const manualFrac = await call("POST", `/offers/${o.id}/items`, {
        sectionId: o.secId, source: "manual", name: "Kabel", unit: "m", qty: 12.5, unitPrice: 3,
      });
      ok("O2: pozycja ręczna w metrach może być ułamkowa", manualFrac.status === 201, manualFrac);
      // Parser kwot — ujednolicenie (R6): cena/koszt jako string „1.500” → 400 z obiema możliwościami;
      // ilość „1.500” (1,5 m kabla) dalej poprawna, liczba JSON 1.5 też.
      const kabelItem = manualFrac.data.items.find((i: any) => i.name === "Kabel");
      const ambPrice = await call("PUT", `/offers/${o.id}/items/${kabelItem.id}`, { unitPrice: "1.500" });
      ok("R6: PUT cena „1.500” → 400 „Cena: niejednoznaczne … 1500 albo 1,50”",
        ambPrice.status === 400 && /Cena/.test(ambPrice.error ?? "") && /1500 albo 1,50/.test(ambPrice.error ?? ""), ambPrice);
      const ambNew = await call("POST", `/offers/${o.id}/items`, {
        sectionId: o.secId, source: "manual", name: "Kabel 2", unit: "m", qty: 1, unitPrice: "12.000",
      });
      ok("R6: POST pozycja z ceną „12.000” → 400", ambNew.status === 400 && /12000 albo 12,00/.test(ambNew.error ?? ""), ambNew);
      const qtyDot = await call("PUT", `/offers/${o.id}/items/${kabelItem.id}`, { qty: "1.500", unitPrice: 1.5 });
      const kabelAfter = (qtyDot.data?.items ?? []).find((i: any) => i.id === kabelItem.id);
      ok("R6: ilość „1.500” m i cena 1.5 (liczba) przechodzą bez zmian", qtyDot.status === 200 && kabelAfter?.qty === 1.5 && kabelAfter?.unitPrice === 1.5, { st: qtyDot.status, e: qtyDot.error, it: kabelAfter });
      // Stara oferta z ułamkiem zapisanym przed naprawą: wysyłka i akceptacja → 400, nigdy 500.
      db.update(schema.offerItems).set({ qty: 1.5 }).where(eq(schema.offerItems.id, camItem.id)).run();
      const send = await call("POST", `/offers/${o.id}/send`);
      ok("O2: wysyłka z ułamkiem → 400", send.status === 400 && send.code === "OFFER_QTY_NOT_INTEGER", send);
      db.update(schema.offers).set({ status: "sent", sentAt: today, validUntil: addDays(today, 30) }).where(eq(schema.offers.id, o.id)).run();
      const acc = await call("POST", `/offers/${o.id}/accept`);
      ok("O2: akceptacja z ułamkiem → 400 (nie 500), oferta dalej wysłana",
        acc.status === 400 && acc.code === "OFFER_QTY_NOT_INTEGER" &&
          db.select().from(schema.offers).where(eq(schema.offers.id, o.id)).get()?.status === "sent", acc);
      // Pakiet z qtyRound „none” dający 1,5 szt.
      const halfPkg = await call("POST", "/offers/packages", {
        name: `${PREFIX} Pół kamery`, category: "cctv", mode: "parametric",
        params: [{ key: "cameras", label: "Kamery", default: 3, min: 1, max: 64 }],
        items: [{ source: "warehouse", warehouseItemId: camera.id, qtyPerParam: 0.5, paramKey: "cameras", qtyRound: "none" }],
      });
      const o2 = await mk();
      const addPkg = await call("POST", `/offers/${o2.id}/sections`, { packageId: halfPkg.data.id, params: { cameras: 3 } });
      // Bugfixy po 1.26.2 (R7): dodanie pakietu nie odrzuca ułamka, tylko zaokrągla w górę z informacją
      // (spójnie z `/from-monitoring`). Ręczna ilość pozycji dalej musi być całkowita (wyżej).
      ok("R7/1.26.2: pakiet dający 1,5 szt → 201, ilość zaokrąglona w górę do 2 + warnings",
        addPkg.status === 201 && addPkg.data.items.find((i: any) => i.warehouseItemId === camera.id)?.qty === 2 &&
          Array.isArray(addPkg.warnings) && addPkg.warnings.length === 1 && /1,5 szt/.test(addPkg.warnings[0]) && /w górę do 2 szt/.test(addPkg.warnings[0]) &&
          /zaokrąglono/.test(addPkg.message ?? ""), addPkg);
    }

    // --- O3 + O12: koszt pozycji ręcznej, marża niepełna ---
    {
      const o = await mk();
      const base = await call("GET", `/offers/${o.id}`);
      ok("O3: pozycja ręczna z kosztem — marża pełna", base.data.totals.marginIncomplete === false && base.data.totals.margin?.amount === 400, base.data.totals);
      const noCost = await call("POST", `/offers/${o.id}/items`, {
        sectionId: o.secId, source: "manual", name: "Materiały instalacyjne", qty: 1, unitPrice: 300,
      });
      const t = noCost.data.totals;
      ok("O3: pozycja bez kosztu NIE kasuje marży (400 zł z pozycji znanych)", t.margin?.amount === 400 && t.oneTimeCost === 600, t);
      ok("O3: znacznik marginIncomplete + missingCostCount 1 + marginRevenue 1000",
        t.marginIncomplete === true && t.missingCostCount === 1 && t.marginRevenue === 1000, t);
      const mat = noCost.data.items.find((i: any) => i.name === "Materiały instalacyjne");
      const setCost = await call("PUT", `/offers/${o.id}/items/${mat.id}`, { unitCost: "120,5" });
      ok("O3: koszt pozycji ręcznej przez PUT (przecinek) → marża pełna",
        setCost.status === 200 && setCost.data.totals.marginIncomplete === false && setCost.data.items.find((i: any) => i.id === mat.id).unitCost === 120.5, setCost.data?.totals);
      // O12: konto bez klucza kosztów nie zmienia kosztu przez API.
      const hack = await callOn(appNoCosts, "PUT", `/offers/${o.id}/items/${mat.id}`, { unitCost: 0 });
      const row = db.select().from(schema.offerItems).where(eq(schema.offerItems.id, mat.id)).get();
      ok("O12: PUT unitCost bez klucza kosztów → ignorowane (koszt dalej 120,5)", hack.status === 200 && row?.unitCost === 120.5, row);
      const hackPost = await callOn(appNoCosts, "POST", `/offers/${o.id}/items`, {
        sectionId: o.secId, source: "warehouse", warehouseItemId: camera.id, qty: 1, unitCost: 0,
      });
      const camRow = db.select().from(schema.offerItems).where(and(eq(schema.offerItems.offerId, o.id), eq(schema.offerItems.warehouseItemId, camera.id))).get();
      ok("O12: POST unitCost bez klucza → koszt z kartoteki (400)", hackPost.status === 201 && camRow?.unitCost === 400, camRow);
      ok("O3: konto bez kosztów nie dostaje znacznika marży",
        hackPost.data.totals.marginIncomplete === undefined && hackPost.data.totals.missingCostCount === undefined && hackPost.data.totals.marginRevenue === undefined, hackPost.data.totals);
      // O18: zmiany pozycji w dzienniku.
      const logs = db.select().from(schema.activityLog)
        .where(and(eq(schema.activityLog.entityType, "offer"), eq(schema.activityLog.entityId, o.id), eq(schema.activityLog.field, "item"))).all();
      ok("O18: dodanie i zmiana pozycji zostawiają ślad", logs.some((l) => /Dodano pozycję „Materiały/.test(l.summary ?? "")) && logs.some((l) => /koszt jedn\. zmieniony/.test(l.summary ?? "")), logs.map((l) => l.summary));
      ok("O18: opis zmiany kosztu bez kwot", !logs.some((l) => /120,5/.test(l.summary ?? "")), logs.map((l) => l.summary));
      await call("PUT", `/offers/${o.id}/items/${mat.id}`, { unitPrice: 350, qty: 2 });
      await call("DELETE", `/offers/${o.id}/items/${mat.id}`);
      await call("PUT", `/offers/${o.id}/sections/${o.secId}`, { title: "Nowy tytuł" });
      const logs2 = db.select().from(schema.activityLog)
        .where(and(eq(schema.activityLog.entityType, "offer"), eq(schema.activityLog.entityId, o.id))).all().map((l) => l.summary ?? "");
      ok("O18: PUT pozycji (cena, ilość), DELETE pozycji i PUT sekcji w dzienniku",
        logs2.some((x) => /cena: 300 → 350/.test(x) && /ilość: 1 → 2/.test(x)) && logs2.some((x) => /Usunięto pozycję „Materiały/.test(x)) && logs2.some((x) => /tytuł: S → Nowy tytuł/.test(x)), logs2);
    }

    // --- O4: nowa wersja przeterminowanej oferty dostaje świeże daty ---
    {
      const o = await mk({ date: "2026-10-01", validUntil: "2026-10-31" });
      await call("POST", `/offers/${o.id}/send`);
      const v = await call("POST", `/offers/${o.id}/version`);
      ok("O4: wersja ma datę = dziś i ważność = dziś + 30 dni",
        v.status === 201 && v.data.date === today && v.data.validUntil === addDays(today, 30), v.data && { date: v.data.date, validUntil: v.data.validUntil, today });
    }

    // --- O5: wersja „osieroconej” wersji (korzeń usunięty) — bez 500 ---
    {
      const o = await mk();
      await call("POST", `/offers/${o.id}/send`);
      const w2 = await call("POST", `/offers/${o.id}/version`);
      await call("POST", `/offers/${w2.data.id}/send`);
      // Stara baza: korzeń był szkicem i dało się go usunąć (parent_id wersji → NULL).
      db.update(schema.offers).set({ status: "draft" }).where(eq(schema.offers.id, o.id)).run();
      const delRoot = await call("DELETE", `/offers/${o.id}`);
      ok("O5: usunięcie szkicu-korzenia", delRoot.status === 200, delRoot);
      ok("O5: parent_id wersji wyzerowany", db.select().from(schema.offers).where(eq(schema.offers.id, w2.data.id)).get()?.parentId === null);
      const w3 = await call("POST", `/offers/${w2.data.id}/version`);
      ok("O5: wersja z osieroconej w2 → 201 i numer -w3 (nie 500 na UNIQUE)", w3.status === 201 && w3.data.number === `${o.number}-w3`, w3);
    }

    // --- O6: oferta szansy z kosza — tylko do odczytu ---
    {
      const lead = db.insert(schema.leads).values({ title: `${PREFIX} Szansa`, contractorId: contractor.id }).returning().get();
      const o = await mk({ leadId: lead.id });
      db.update(schema.leads).set({ deletedAt: new Date().toISOString() }).where(eq(schema.leads.id, lead.id)).run();
      const put = await call("PUT", `/offers/${o.id}`, { notes: `${PREFIX} zmiana` });
      ok("O6: edycja oferty szansy z kosza → 409 LEAD_IN_TRASH", put.status === 409 && put.code === "LEAD_IN_TRASH", put);
      const item = await call("POST", `/offers/${o.id}/items`, { sectionId: o.secId, source: "manual", name: "X", unitPrice: 1 });
      ok("O6: dodanie pozycji → 409", item.status === 409, item);
      const send = await call("POST", `/offers/${o.id}/send`);
      ok("O6: wysyłka → 409 LEAD_IN_TRASH", send.status === 409 && send.code === "LEAD_IN_TRASH", send);
      const ver = await call("POST", `/offers/${o.id}/version`);
      ok("O6: nowa wersja → 409", ver.status === 409, ver);
      db.update(schema.offers).set({ status: "sent", sentAt: today, validUntil: addDays(today, 30) }).where(eq(schema.offers.id, o.id)).run();
      const det = await call("GET", `/offers/${o.id}`);
      ok("O6: acceptBlocker mówi o koszu", /w koszu/.test(det.data.offer.acceptBlocker ?? ""), det.data.offer.acceptBlocker);
      const acc = await call("POST", `/offers/${o.id}/accept`);
      ok("O6: akceptacja → 409 LEAD_IN_TRASH, bez zlecenia", acc.status === 409 && acc.code === "LEAD_IN_TRASH", acc);
      db.update(schema.leads).set({ deletedAt: null }).where(eq(schema.leads.id, lead.id)).run();
      const after = await call("GET", `/offers/${o.id}`);
      ok("O6: po przywróceniu szansy blokada wraca do „z karty szansy”", after.data.offer.acceptBlocker === "Wygraną i zlecenie zrób z karty szansy", after.data.offer.acceptBlocker);
      db.update(schema.offers).set({ status: "draft" }).where(eq(schema.offers.id, o.id)).run();
      const put2 = await call("PUT", `/offers/${o.id}`, { notes: `${PREFIX} zmiana` });
      ok("O6: po przywróceniu edycja działa", put2.status === 200, put2);
    }

    // --- O10 / O15: walidacja nagłówka ---
    {
      const bad = await call("POST", "/offers", { date: "2026-13-45", site: PREFIX, notes: PREFIX });
      ok("O10: data 2026-13-45 → 400", bad.status === 400, bad);
      const bad2 = await call("POST", "/offers", { date: "2026-02-01", validUntil: "2026-02-31", site: PREFIX, notes: PREFIX });
      ok("O10: termin 2026-02-31 → 400", bad2.status === 400, bad2);
      const lease1 = await call("POST", "/offers", { date: "2026-08-10", leaseMode: "custom", leaseMonths: 100000, site: PREFIX, notes: PREFIX });
      ok("O15: dzierżawa 100 000 mies. → 400", lease1.status === 400, lease1);
      const lease2 = await call("POST", "/offers", { date: "2026-08-10", leaseMode: "y2", leaseAnnualRate: 1e9, site: PREFIX, notes: PREFIX });
      ok("O15: procent 1e9 → 400", lease2.status === 400, lease2);
      const lease3 = await call("POST", "/offers", { date: "2026-08-10", leaseMode: "custom", leaseMonths: 120, leaseAnnualRate: 117, site: PREFIX, notes: PREFIX });
      ok("O15: 120 mies. i 117% przechodzą", lease3.status === 201, lease3);
    }

    // --- O11: numer nie wraca po usunięciu i idzie za datą ---
    {
      const a = await call("POST", "/offers", { date: "2026-09-10", site: PREFIX, notes: PREFIX });
      await call("DELETE", `/offers/${a.data.id}`);
      const b = await call("POST", "/offers", { date: "2026-09-10", site: PREFIX, notes: PREFIX });
      ok("O11: numer usuniętego szkicu nie wraca", b.data.number !== a.data.number && Number(b.data.number.slice(-3)) > Number(a.data.number.slice(-3)), { a: a.data.number, b: b.data.number });
      const moved = await call("PUT", `/offers/${b.data.id}`, { date: "2027-01-05" });
      ok("O11: zmiana daty na inny miesiąc → numer z nowego miesiąca", moved.status === 200 && moved.data.offer.number.startsWith("OF/2027/01/"), moved.data?.offer?.number);
    }

    // --- O13: wysyłka bez klienta ---
    {
      const o = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX });
      const sec = await call("POST", `/offers/${o.data.id}/sections`, { title: "S" });
      await call("POST", `/offers/${o.data.id}/items`, { sectionId: sec.data.sections[0].id, source: "manual", name: "X", unitPrice: 100 });
      const send = await call("POST", `/offers/${o.data.id}/send`);
      ok("O13: wysyłka bez klienta → 400 z listą braków", send.status === 400 && send.code === "OFFER_SEND_INCOMPLETE" && send.problems?.some((p: string) => /klient/.test(p)), send);
    }

    // --- O16: dwa równoległe „Nowa wersja” → jedna wersja ---
    {
      const o = await mk();
      await call("POST", `/offers/${o.id}/send`);
      const [x, y] = await Promise.all([call("POST", `/offers/${o.id}/version`), call("POST", `/offers/${o.id}/version`)]);
      const statuses = [x.status, y.status].sort();
      ok("O16: równoległe wersje → 201 + 409", statuses[0] === 201 && statuses[1] === 409, statuses);
      const fam = db.select().from(schema.offers).where(like(schema.offers.number, `${o.number}%`)).all();
      ok("O16: w rodzinie dokładnie 2 oferty", fam.length === 2, fam.map((f) => f.number));
    }

    // --- O9 + O14: migawka sprzedawcy, cena po rabacie w groszach ---
    {
      const company = db.insert(schema.companies).values({ name: `${PREFIX} Spółka`, address: "ul. Stara 1", city: "Kraków" }).returning().get();
      const o = await mk({ companyId: company.id });
      await call("POST", `/offers/${o.id}/items`, {
        sectionId: o.secId, source: "manual", name: "Drobne", qty: 7, unitPrice: 9.99, unitCost: 5, discountPct: 12.5,
      });
      const sent = await call("POST", `/offers/${o.id}/send`);
      ok("O9: wysłana oferta ma migawkę sprzedawcy", sent.data.offer.sellerSnapshot?.company?.address === "ul. Stara 1", sent.data.offer.sellerSnapshot);
      db.update(schema.companies).set({ address: "ul. Nowa 2" }).where(eq(schema.companies.id, company.id)).run();
      const det = await call("GET", `/offers/${o.id}`);
      ok("O9: po zmianie adresu spółki wysłana oferta pokazuje stary adres", det.data.offer.sellerSnapshot?.company?.address === "ul. Stara 1", det.data.offer.sellerSnapshot);
      const sh = await call("POST", `/offers/${o.id}/share`);
      const r = await pub.request(`/public-offer/${sh.data.token}`);
      const j = (await r.json()) as any;
      ok("O9: strona klienta też bierze spółkę z migawki", j.data?.company?.address === "ul. Stara 1", j.data?.company);
      const drobne = j.data.items.find((i: any) => i.name === "Drobne");
      ok("O14: publiczna pozycja: cena po rabacie 8,74, wartość 61,18", drobne?.effectiveUnitPrice === 8.74 && drobne?.lineTotal === 61.18, drobne);
      const drobneInt = det.data.items.find((i: any) => i.name === "Drobne");
      ok("O14: pozycja wewnętrzna ma effectiveUnitPrice", drobneInt?.effectiveUnitPrice === 8.74 && drobneInt?.lineTotal === 61.18, drobneInt);
    }

    // ===================================================================
    // RETEST 2026-11-28 (docs/RETEST-2026-11-28-OFERTY.md) — naprawy R1–R8
    // ===================================================================
    const shareLink = async (offerId: number) => {
      const sh = await call("POST", `/offers/${offerId}/share`);
      return sh.data?.token as string | undefined;
    };
    const pubGet = async (token: string) => {
      const r = await pub.request(`/public-offer/${token}`);
      return { status: r.status, j: (await r.json()) as any };
    };

    // --- R3: sam SZKIC nowszej wersji nie zastępuje wysłanej; akceptacja w1 przy szkicu w2 ---
    {
      const o = await mk({ date: today, validUntil: addDays(today, 30) });
      await call("POST", `/offers/${o.id}/send`);
      const tok = await shareLink(o.id);
      const w2 = await call("POST", `/offers/${o.id}/version`);
      ok("R3: szkic w2 powstał", w2.status === 201 && w2.data.status === "draft", w2);
      const link = await pubGet(tok!);
      ok("R3: link klienta do w1 przy szkicu w2 działa (200, z pozycjami)", link.status === 200 && Array.isArray(link.j.data?.items), link.status);
      const d1 = await call("GET", `/offers/${o.id}`);
      ok("R3: w1 nadal „sent”, bez supersededBy i bez blokady akceptacji",
        d1.data.offer.status === "sent" && d1.data.offer.supersededBy === null && d1.data.offer.acceptBlocker === null, d1.data.offer);
      const list = await call("GET", "/offers");
      const row = list.data.find((r: any) => r.id === o.id);
      ok("R3: lista też pokazuje w1 jako wysłaną", row?.status === "sent" && row?.supersededBy === null, row && { status: row.status, sup: row.supersededBy });
      const acc = await call("POST", `/offers/${o.id}/accept`);
      ok("R3: akceptacja w1 przy szkicu w2 → 200", acc.status === 200 && acc.data.offer.status === "accepted", acc);
      const d2 = await call("GET", `/offers/${w2.data.id}`);
      ok("R3: szkic w2 zostaje szkicem z oznaczeniem familyAccepted = w1",
        d2.data.offer.status === "draft" && d2.data.offer.familyAccepted?.id === o.id && d2.data.offer.familyAccepted?.number === o.number, d2.data.offer);
      const s2 = await call("POST", `/offers/${w2.data.id}/send`);
      ok("R3: szkic w2 da się wysłać jako korektę", s2.status === 200, s2);
      const a2 = await call("POST", `/offers/${w2.data.id}/accept`);
      ok("R3: ale nie zaakceptować (409 OFFER_FAMILY_ACCEPTED) — jedno zlecenie w rodzinie",
        a2.status === 409 && a2.code === "OFFER_FAMILY_ACCEPTED", a2);
      const d1b = await call("GET", `/offers/${o.id}`);
      ok("R3: w1 dalej zaakceptowana (wysłana w2 nie „zastępuje” zaakceptowanej)", d1b.data.offer.status === "accepted", d1b.data.offer.status);
      const orders = db.select().from(schema.orders).where(like(schema.orders.notes, `Z oferty ${o.number}%`)).all();
      ok("R3: w rodzinie dokładnie jedno zlecenie", orders.length === 1, orders.map((x) => x.notes));
    }

    // --- R4: odrzucona nowsza wersja nie zastępuje starszej ---
    {
      const o = await mk({ date: today, validUntil: addDays(today, 30) });
      await call("POST", `/offers/${o.id}/send`);
      const w2 = await call("POST", `/offers/${o.id}/version`);
      await call("POST", `/offers/${w2.data.id}/send`);
      const sup = await call("GET", `/offers/${o.id}`);
      ok("R4: po wysłaniu w2 w1 jest zastąpiona", sup.data.offer.status === "superseded" && sup.data.offer.supersededBy?.id === w2.data.id, sup.data.offer.status);
      const rej = await call("POST", `/offers/${w2.data.id}/reject`);
      ok("R4: klient odrzuca w2", rej.status === 200, rej);
      const back = await call("GET", `/offers/${o.id}`);
      ok("R4: po odrzuceniu w2 w1 wraca do „sent”", back.data.offer.status === "sent" && back.data.offer.supersededBy === null, back.data.offer.status);
      const acc = await call("POST", `/offers/${o.id}/accept`);
      ok("R4: w1 da się zaakceptować", acc.status === 200, acc);
    }

    // --- R1 (część ofert): wspólna akceptacja (wygrana z karty szansy) odrzuca zastąpioną ---
    {
      const o = await mk({ date: today, validUntil: addDays(today, 30) });
      await call("POST", `/offers/${o.id}/send`);
      const w2 = await call("POST", `/offers/${o.id}/version`);
      await call("POST", `/offers/${w2.data.id}/send`);
      let err: any = null;
      try {
        db.transaction((tx) => {
          const offer = tx.select().from(schema.offers).where(eq(schema.offers.id, o.id)).get()!;
          acceptOfferWithOrderSync(tx, {
            offer, sections: [], items: [], orderId: -1, orderNumber: "X", objectId: null, contractorName: null, user: null,
          });
        });
      } catch (e) {
        err = e;
      }
      ok("R1: acceptOfferWithOrderSync na zastąpionej w1 → 409 OFFER_SUPERSEDED",
        err?.status === 409 && err?.payload?.code === "OFFER_SUPERSEDED", err && { status: err.status, payload: err.payload, msg: err.message });
      ok("R1: w1 dalej wysłana", db.select().from(schema.offers).where(eq(schema.offers.id, o.id)).get()?.status === "sent");
    }

    // --- R2: migawka sprzedawcy nie wycieka przez historię obiektu ---
    {
      const obj = db.insert(schema.objects).values({ contractorId: contractor.id, name: `${PREFIX} Obiekt R2`, type: "monitoring", installationType: "new", status: "active" }).returning().get();
      const sp = db.insert(schema.salespeople).values({ firstName: `${PREFIX}R2`, lastName: "Handlowiec", commissionRate: 10 }).returning().get();
      try {
        const o = await mk({ objectId: obj.id, salespersonId: sp.id });
        const sent = await call("POST", `/offers/${o.id}/send`);
        ok("R2: wysłana oferta z obiektem i handlowcem", sent.status === 200, sent);
        const snaps = db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityId, o.id), eq(schema.activityLog.field, "seller_snapshot"))).all();
        ok("R2: migawka w osobnej encji `offer_snapshot`, bez objectId",
          snaps.length === 1 && snaps[0].entityType === "offer_snapshot" && snaps[0].objectId === null, snaps.map((x) => ({ t: x.entityType, obj: x.objectId })));
        const viewer = appAs(userWith({ objects: "view" }));
        viewer.route("/activity", activityRoutes);
        const hist = await callOn(viewer, "GET", `/activity/object/${obj.id}`);
        const leaked = JSON.stringify(hist.data ?? []);
        ok("R2: historia obiektu bez migawki i bez stawki prowizji",
          hist.status === 200 && !/seller_snapshot|salesCommissionPct/.test(leaked), hist.status);
        ok("R2: historia obiektu nadal ma wpisy oferty (wysyłka)", (hist.data ?? []).some((e: any) => e.entityType === "offer"), (hist.data ?? []).map((e: any) => e.summary));
        // O9 nadal działa: prowizja wysłanej oferty liczona stawką z migawki.
        db.update(schema.salespeople).set({ commissionRate: 50 }).where(eq(schema.salespeople.id, sp.id)).run();
        const det = await call("GET", `/offers/${o.id}`);
        ok("R2/O9: prowizja wysłanej oferty dalej stawką z chwili wysłania (10%)", det.data.totals.salesCommissionPct === 10, det.data.totals.salesCommissionPct);
        // Stary wpis (sprzed R2, z objectId) też nie trafia do historii obiektu.
        db.insert(schema.activityLog).values({
          entityType: "offer", entityId: o.id, objectId: obj.id, action: "updated", field: "seller_snapshot",
          newValue: JSON.stringify({ salesCommissionPct: 10 }), summary: `${PREFIX} stary wpis migawki`,
        }).run();
        const hist2 = await callOn(viewer, "GET", `/activity/object/${obj.id}`);
        ok("R2: stary wpis migawki z objectId odfiltrowany w historii obiektu", !/salesCommissionPct/.test(JSON.stringify(hist2.data ?? [])), hist2.status);
      } finally {
        const offIds = db.select({ id: schema.offers.id }).from(schema.offers).where(eq(schema.offers.objectId, obj.id)).all().map((x) => x.id);
        if (offIds.length) {
          db.delete(schema.offerItems).where(inArray(schema.offerItems.offerId, offIds)).run();
          db.delete(schema.offerSections).where(inArray(schema.offerSections.offerId, offIds)).run();
          db.delete(schema.offerTextBlocks).where(inArray(schema.offerTextBlocks.offerId, offIds)).run();
          db.delete(schema.offers).where(inArray(schema.offers.id, offIds)).run();
        }
        db.delete(schema.activityLog).where(eq(schema.activityLog.objectId, obj.id)).run();
        db.delete(schema.objects).where(eq(schema.objects.id, obj.id)).run();
        db.delete(schema.salespeople).where(eq(schema.salespeople.id, sp.id)).run();
      }
    }

    // --- R5: szansa z kosza — nie da się przypiąć, da się odpiąć; jawne `leadInTrash` ---
    {
      const lead = db.insert(schema.leads).values({ title: `${PREFIX} Szansa R5`, contractorId: contractor.id }).returning().get();
      const pinned = await mk({ leadId: lead.id });
      const free = await mk();
      db.update(schema.leads).set({ deletedAt: new Date().toISOString() }).where(eq(schema.leads.id, lead.id)).run();
      const relink = await call("PUT", `/offers/${free.id}`, { leadId: lead.id });
      ok("R5: przepięcie na szansę z kosza → 400", relink.status === 400 && /w koszu/.test(relink.error ?? ""), relink);
      ok("R5: leadId bez zmian", db.select().from(schema.offers).where(eq(schema.offers.id, free.id)).get()?.leadId === null);
      const det = await call("GET", `/offers/${pinned.id}`);
      ok("R5: szczegóły mają leadInTrash = true", det.data.offer.leadInTrash === true, det.data.offer.leadInTrash);
      const other = await call("PUT", `/offers/${pinned.id}`, { notes: `${PREFIX} zmiana` });
      ok("R5: inna zmiana dalej 409 LEAD_IN_TRASH", other.status === 409 && other.code === "LEAD_IN_TRASH", other);
      const unlink = await call("PUT", `/offers/${pinned.id}`, { leadId: null });
      ok("R5: odpięcie szkicu od szansy z kosza → 200", unlink.status === 200 && unlink.data.offer.leadId === null && unlink.data.offer.leadInTrash === false, unlink);
      const edit = await call("PUT", `/offers/${pinned.id}`, { notes: `${PREFIX} po odpięciu` });
      ok("R5: po odpięciu oferta edytowalna", edit.status === 200, edit);
      const free2 = await call("GET", `/offers/${free.id}`);
      ok("R5: oferta bez szansy ma leadInTrash = false", free2.data.offer.leadInTrash === false);
    }

    // --- R6: licznik numerów nie czyta numerów z nazw pozycji ---
    {
      const a = await call("POST", "/offers", { date: "2031-07-10", site: PREFIX, notes: PREFIX });
      const sec = await call("POST", `/offers/${a.data.id}/sections`, { title: "Zgodnie z OF/2031/07/950" });
      await call("POST", `/offers/${a.data.id}/items`, {
        sectionId: sec.data.sections[0].id, source: "manual", name: "Zgodnie z OF/2031/07/950 (poprzednia oferta)", unitPrice: 1,
      });
      const b = await call("POST", "/offers", { date: "2031-07-11", site: PREFIX, notes: PREFIX });
      const na = Number(a.data.number.slice(-3));
      ok("R6: następny numer = poprzedni + 1 (nie 951)", Number(b.data.number.slice(-3)) === na + 1, { a: a.data.number, b: b.data.number });
      await call("DELETE", `/offers/${b.data.id}`);
      const c2 = await call("POST", "/offers", { date: "2031-07-12", site: PREFIX, notes: PREFIX });
      ok("R6: numer usuniętego szkicu dalej nie wraca (O11)", Number(c2.data.number.slice(-3)) === na + 2, { b: b.data.number, c: c2.data.number });
    }

    // --- R7: oferta z projektu zaokrągla w górę ilość w jednostce niepodzielnej ---
    {
      const kit = db.insert(schema.warehouseItems).values({ name: `${PREFIX} Zestaw montażowy`, unit: "kpl", purchasePrice: 10, salePrice: 20 }).returning().get();
      const pkg = await call("POST", "/offers/packages", {
        name: `${PREFIX} Pół zestawu na kamerę`, category: "cctv", mode: "parametric",
        params: [{ key: "cameras", label: "Kamery", default: 4, min: 1, max: 64 }],
        items: [{ source: "warehouse", warehouseItemId: kit.id, qtyPerParam: 0.5, paramKey: "cameras", qtyRound: "none" }],
      });
      const project = db.insert(schema.monitoringProjects).values({
        name: `${PREFIX} Projekt R7`,
        data: JSON.stringify({ cameras: Array.from({ length: 55 }, (_, i) => ({ id: i + 1 })) }),
      } as any).returning().get();
      try {
        const projApp = appAs(userWith({ "technical/oferty": "edit", "technical/oferty-koszty": "edit", "technical/projekty": "view" }));
        const res = await callOn(projApp, "POST", `/offers/from-monitoring/${project.id}`, { packageId: pkg.data.id });
        ok("R7: oferta z projektu (55 kamer × 0,5 kpl) → 201", res.status === 201, res);
        const det = await call("GET", `/offers/${res.data.id}`);
        const it = det.data.items.find((i: any) => i.warehouseItemId === kit.id);
        ok("R7: ilość zaokrąglona w górę do 28 kpl", it?.qty === 28, it);
        ok("R7: ostrzeżenie z wyliczoną wartością 27,5", (res.data.warnings ?? []).some((w: string) => /27,5/.test(w) && /28/.test(w)), res.data.warnings);
        await call("PUT", `/offers/${res.data.id}`, { clientName: `${PREFIX} Klient R7` });
        const send = await call("POST", `/offers/${res.data.id}/send`);
        ok("R7: taka oferta wysyła się bez OFFER_QTY_NOT_INTEGER", send.status === 200, send);
      } finally {
        db.delete(schema.monitoringProjects).where(eq(schema.monitoringProjects.id, project.id)).run();
      }
    }

    // --- R8: próg minimalnej marży i prowizja przy niepełnych danych ---
    {
      const o = await mk();
      const full = await call("GET", `/offers/${o.id}`);
      ok("R8: pełne dane, marża 40% → minMarginCheck „ok”", full.data.totals.minMarginCheck === "ok", full.data.totals.minMarginCheck);
      const part = await call("POST", `/offers/${o.id}/items`, { sectionId: o.secId, source: "manual", name: "Sprzęt bez kosztu", qty: 1, unitPrice: 500, kind: "material" });
      ok("R8: pozycja bez kosztu → „unverified” (nie „ok”), belowMinMargin false",
        part.data.totals.minMarginCheck === "unverified" && part.data.totals.belowMinMargin === false && part.data.totals.marginIncomplete === true, part.data.totals);
      const noCosts = await callOn(appNoCosts, "GET", `/offers/${o.id}`);
      ok("R8: minMarginCheck wycięty dla konta bez kosztów", noCosts.data.totals.minMarginCheck === undefined, noCosts.data.totals);
      const bare = await call("POST", "/offers", { date: "2026-08-10", site: PREFIX, notes: PREFIX });
      const bs = await call("POST", `/offers/${bare.data.id}/sections`, { title: "S" });
      const bi = await call("POST", `/offers/${bare.data.id}/items`, { sectionId: bs.data.sections[0].id, source: "manual", name: "X", unitPrice: 100 });
      ok("R8: żadna pozycja bez kosztu → „none”", bi.data.totals.minMarginCheck === "none", bi.data.totals.minMarginCheck);
    }

    // ===================================================================
    // BUGFIXY PO 1.26.2 (docs/BUGHUNT-2026-11-28-OFERTY.md, sekcja „Bugfixy po 1.26.2”)
    // ===================================================================

    // --- R7: ostrzeżenia przy zapisie pakietu + przeliczenie sekcji zaokrągla w górę ---
    {
      const half = await call("POST", "/offers/packages", {
        name: `${PREFIX} Pół kamery 2`, category: "cctv", mode: "parametric",
        params: [{ key: "cameras", label: "Liczba kamer", default: 4, min: 1, max: 64 }],
        items: [
          { source: "warehouse", warehouseItemId: camera.id, qtyPerParam: 0.5, paramKey: "cameras", qtyRound: "none" },
          { source: "warehouse", warehouseItemId: nvr.id, qtyPerParam: 0.125, paramKey: "cameras", qtyRound: "up" },
          { source: "manual", name: "Kabel", unit: "m", qtyPerParam: 2.5, paramKey: "cameras" },
          { source: "service", serviceId: mount.id, qtyPerParam: 1, paramKey: "cameras" },
        ],
      });
      ok("1.26.2 R7: zapis pakietu z ułamkiem w „szt” → 201 + jedno ostrzeżenie z przykładem",
        half.status === 201 && Array.isArray(half.warnings) && half.warnings.length === 1 &&
          /Kamera/.test(half.warnings[0]) && /liczba kamer = 1 wyjdzie 0,5 szt/.test(half.warnings[0]) && /w górę do 1 szt/.test(half.warnings[0]), half);
      const fixedPkg = await call("POST", "/offers/packages", {
        name: `${PREFIX} Stały półtorej`, category: "cctv", mode: "fixed",
        items: [{ source: "warehouse", warehouseItemId: nvr.id, qtyBase: 1.5 }],
      });
      ok("1.26.2 R7: pakiet stały z 1,5 szt → ostrzeżenie", fixedPkg.status === 201 && fixedPkg.warnings?.length === 1 && /1,5 szt/.test(fixedPkg.warnings[0]), fixedPkg);
      const fixedOk = await call("PUT", `/offers/packages/${half.data.id}`, {
        name: `${PREFIX} Pół kamery 2`, category: "cctv", mode: "parametric",
        params: [{ key: "cameras", label: "Liczba kamer", default: 4, min: 1, max: 64 }],
        items: [{ source: "warehouse", warehouseItemId: camera.id, qtyPerParam: 0.5, paramKey: "cameras", qtyRound: "up" }],
      });
      ok("1.26.2 R7: po ustawieniu „w górę” PUT bez ostrzeżeń", fixedOk.status === 200 && Array.isArray(fixedOk.warnings) && fixedOk.warnings.length === 0, fixedOk);
      const back = await call("PUT", `/offers/packages/${half.data.id}`, {
        name: `${PREFIX} Pół kamery 2`, category: "cctv", mode: "parametric",
        params: [{ key: "cameras", label: "Liczba kamer", default: 4, min: 1, max: 64 }],
        items: [{ source: "warehouse", warehouseItemId: camera.id, qtyPerParam: 0.5, paramKey: "cameras", qtyRound: "none" }],
      });
      ok("1.26.2 R7: PUT z ułamkiem → ostrzeżenie", back.warnings?.length === 1, back);
      const o = await mk();
      const add = await call("POST", `/offers/${o.id}/sections`, { packageId: half.data.id, params: { cameras: 4 } });
      ok("1.26.2 R7: 4 kamery × 0,5 = 2 szt — bez ostrzeżeń", add.status === 201 && add.warnings?.length === 0, add);
      const sec = add.data.sections.find((s: any) => s.packageId === half.data.id);
      const re = await call("POST", `/offers/${o.id}/sections/${sec.id}/reexpand`, { params: { cameras: 7 } });
      ok("1.26.2 R7: przeliczenie do 7 kamer → 200, 3,5 → 4 szt + ostrzeżenie",
        re.status === 200 && re.data.items.find((i: any) => i.sectionId === sec.id)?.qty === 4 && re.warnings?.length === 1 && /3,5 szt/.test(re.warnings[0]), re);
      const send = await call("POST", `/offers/${o.id}/send`);
      ok("1.26.2 R7: oferta z zaokrąglonym pakietem wysyła się", send.status === 200, send);
    }

    // --- H1: numer niestandardowy z „-w” w środku nie myli rodzin ---
    {
      const a = await mk({ date: "2031-03-05" });
      const b = await mk({ date: "2031-03-05" });
      const custom = `${a.number}-wawa`;
      db.update(schema.offers).set({ number: custom }).where(eq(schema.offers.id, b.id)).run();
      await call("POST", `/offers/${a.id}/send`);
      await call("POST", `/offers/${b.id}/send`);
      const v = await call("POST", `/offers/${b.id}/version`);
      ok("H1: wersja numeru „…-wawa” → „…-wawa-w2”", v.status === 201 && v.data.number === `${custom}-w2`, v);
      await call("POST", `/offers/${v.data.id}/send`);
      const ga = await call("GET", `/offers/${a.id}`);
      const gb = await call("GET", `/offers/${b.id}`);
      ok("H1: niezwiązana oferta „…/NNN” NIE jest zastąpiona", ga.data.offer.status === "sent" && ga.data.offer.supersededBy === null, ga.data.offer);
      ok("H1: „…-wawa” zastąpiona przez „…-wawa-w2”", gb.data.offer.status === "superseded" && gb.data.offer.supersededBy?.number === `${custom}-w2`, gb.data.offer);
    }

    // --- H2: stary adres szkicu po zmianie numeru (O11) prowadzi do oferty ---
    {
      const o = await call("POST", "/offers", { date: "2031-04-10", site: PREFIX, notes: PREFIX });
      const moved = await call("PUT", `/offers/${o.data.id}`, { date: "2031-05-02" });
      ok("H2: zmiana miesiąca → nowy numer", moved.status === 200 && moved.data.offer.number !== o.data.number && moved.data.offer.number.startsWith("OF/2031/05/"), moved.data?.offer?.number);
      const slug = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, "");
      const byOld = await call("GET", `/offers/number/${slug(o.data.number)}`);
      ok("H2: GET po starym numerze → 200, ta sama oferta z nowym numerem",
        byOld.status === 200 && byOld.data.offer.id === o.data.id && byOld.data.offer.number === moved.data.offer.number, byOld);
      const none = await call("GET", "/offers/number/of203199999");
      ok("H2: nieznany numer dalej 404", none.status === 404, none);
    }

    // --- H-d: WZ z cenami po rabatach + U1: odrzucenie oferty szansy z kosza ---
    {
      const o = await mk();
      const cam = await call("POST", `/offers/${o.id}/items`, { sectionId: o.secId, source: "warehouse", warehouseItemId: camera.id, qty: 2, discountPct: 10 });
      ok("H-d: pozycja z rabatem 10%", cam.status === 201, cam);
      await call("PUT", `/offers/${o.id}`, { discountPct: 5 });
      await call("POST", `/offers/${o.id}/send`);
      const acc = await call("POST", `/offers/${o.id}/accept`);
      ok("H-d: akceptacja → 200 z WZ", acc.status === 200 && !!acc.data?.created?.warehouseDocId, acc);
      const wzItem = db.select().from(schema.warehouseDocumentItems)
        .where(eq(schema.warehouseDocumentItems.documentId, acc.data.created.warehouseDocId)).all()[0];
      // Cena katalogowa kamery mogła się zmienić wcześniej w teście — liczymy z pozycji oferty:
      // cena po rabacie pozycji (effectiveUnitPrice) × (1 − 5% rabatu dokumentu).
      const camRow = cam.data.items.find((i: any) => i.warehouseItemId === camera.id);
      const expectWz = Math.round(camRow.effectiveUnitPrice * 0.95 * 100) / 100;
      ok(`H-d: cena na WZ = cena z oferty po rabacie pozycji i dokumentu (${expectWz}, katalog ${camRow.unitPrice})`,
        wzItem?.unitPrice === expectWz && expectWz < camRow.unitPrice, { wzItem, camRow });

      const lead = db.insert(schema.leads).values({ title: `${PREFIX} Szansa U1`, contractorId: contractor.id }).returning().get();
      const lo = await mk({ leadId: lead.id });
      db.update(schema.offers).set({ status: "sent", sentAt: today, validUntil: addDays(today, 30) }).where(eq(schema.offers.id, lo.id)).run();
      db.update(schema.leads).set({ deletedAt: new Date().toISOString() }).where(eq(schema.leads.id, lead.id)).run();
      const rej = await call("POST", `/offers/${lo.id}/reject`);
      ok("U1: odrzucenie oferty szansy z kosza → 409 LEAD_IN_TRASH, status bez zmian",
        rej.status === 409 && rej.code === "LEAD_IN_TRASH" && db.select().from(schema.offers).where(eq(schema.offers.id, lo.id)).get()?.status === "sent", rej);
      db.update(schema.leads).set({ deletedAt: null }).where(eq(schema.leads.id, lead.id)).run();
    }

    // --- T1/T2 (test 2026-11-28): porzucona PUSTA nowa oferta — sprząta serwer, treści nie rusza ---
    {
      const exists = (id: number) => !!db.select().from(schema.offers).where(eq(schema.offers.id, id)).get();
      const mkNew = async (extra: Record<string, unknown> = {}) => {
        const r = await call("POST", "/offers", { date: today, origin: "nowa", ...extra });
        if (r.status !== 201) throw new Error(`T1/T2: POST /offers ${r.status} ${JSON.stringify(r)}`);
        return r.data.id as number;
      };
      const survivors: number[] = [];

      const empty = await mkNew();
      const d1 = await call("POST", "/offers/discard-empty", { ids: [empty] });
      ok("T2: pusta nowa oferta (same opisy domyślne) → sprzątnięta po id",
        d1.status === 200 && d1.data.deleted.length === 1 && !exists(empty), d1);
      const delLog = db.select().from(schema.activityLog)
        .where(and(eq(schema.activityLog.entityType, "offer"), eq(schema.activityLog.entityId, empty), eq(schema.activityLog.action, "deleted"))).all();
      ok("T2: wpis w dzienniku „Usunięto pustą ofertę … (porzucona bez treści)”",
        delLog.some((l) => /porzucona bez treści/.test(l.summary ?? "")), delLog);

      const withText = await mkNew();
      await call("POST", `/offers/${withText}/texts`, {});
      const emptyCustom = await call("POST", "/offers/discard-empty", { ids: [withText] });
      ok("T1: pusty „Własny opis” to nie treść → sprzątnięta", emptyCustom.data?.deleted?.length === 1 && !exists(withText), emptyCustom);

      const typed = await mkNew();
      const blk = await call("POST", `/offers/${typed}/texts`, { body: "Gwarancja 36 miesięcy" });
      ok("T1: własny opis z treścią dodany", blk.status === 201, blk);
      const d2 = await call("POST", "/offers/discard-empty", { ids: [typed] });
      ok("T1: oferta z wpisanym własnym opisem NIGDY nie jest kasowana", d2.data?.deleted?.length === 0 && exists(typed), d2);
      survivors.push(typed);

      const edited = await mkNew();
      const def = (await call("GET", `/offers/${edited}`)).data?.texts?.[0];
      if (def) {
        await call("PUT", `/offers/${edited}/texts/${def.id}`, { body: def.body + " — dla tego klienta" });
        const d3 = await call("POST", "/offers/discard-empty", { ids: [edited] });
        ok("T1: zmieniony opis domyślny to treść → zostaje", d3.data?.deleted?.length === 0 && exists(edited), d3);
      } else {
        ok("T1: (brak opisów domyślnych w bazie — przypadek pominięty)", true);
      }
      survivors.push(edited);

      const noted = await mkNew({ notes: "uwaga od handlowca" });
      const d4 = await call("POST", "/offers/discard-empty", { ids: [noted] });
      ok("T1: oferta z uwagami zostaje", d4.data?.deleted?.length === 0 && exists(noted), d4);
      survivors.push(noted);

      const plain = (await call("POST", "/offers", { date: today })).data.id as number;
      const d5 = await call("POST", "/offers/discard-empty", { ids: [plain] });
      ok("T2: pusta oferta BEZ znacznika „nowa” (np. z API/innej ścieżki) zostaje", d5.data?.deleted?.length === 0 && exists(plain), d5);
      survivors.push(plain);

      // Sekcja → odświeżenie (front traci stan) → usunięcie sekcji → wejście na listę (przegląd bez ids).
      const sec = await mkNew();
      const s = await call("POST", `/offers/${sec}/sections`, { title: "Pusta" });
      const sid = s.data?.sections?.[0]?.id;
      const dSec = await call("POST", "/offers/discard-empty", { ids: [sec] });
      ok("T2: z sekcją → zostaje", dSec.data?.deleted?.length === 0 && exists(sec), dSec);
      const delSec = await call("DELETE", `/offers/${sec}/sections/${sid}`);
      ok("T2: usunięcie sekcji", delSec.status === 200, delSec);
      const sweep = await call("POST", "/offers/discard-empty", {});
      ok("T2: po usunięciu sekcji przegląd listy (bez ids) sprząta ofertę", sweep.status === 200 && !exists(sec), sweep);

      const sentO = await mkNew();
      db.update(schema.offers).set({ status: "sent", sentAt: today }).where(eq(schema.offers.id, sentO)).run();
      const d6 = await call("POST", "/offers/discard-empty", { ids: [sentO] });
      ok("T2: wysłana (bez treści) — nigdy", d6.data?.deleted?.length === 0 && exists(sentO), d6);
      db.update(schema.offers).set({ status: "draft", sentAt: null }).where(eq(schema.offers.id, sentO)).run();
      survivors.push(sentO);

      const otherUserId = db.select({ id: schema.users.id }).from(schema.users).all().find((u) => u.id !== realUserId)?.id;
      if (otherUserId != null) {
        const other = appAs({ ...FULL, id: otherUserId } as User);
        const theirs = await mkNew();
        const d7 = await callOn(other, "POST", "/offers/discard-empty", { ids: [theirs] });
        const d7b = await callOn(other, "POST", "/offers/discard-empty", {});
        ok("T2: cudza pusta nowa oferta — nigdy (po id i w przeglądzie)",
          d7.data?.deleted?.length === 0 && d7b.data?.deleted?.length === 0 && exists(theirs), { d7, d7b });
        survivors.push(theirs);
      }

      const leadT = db.insert(schema.leads).values({ title: `${PREFIX} Szansa T1`, contractorId: contractor.id }).returning().get();
      const linked = await mkNew({ leadId: leadT.id });
      const d8 = await call("POST", "/offers/discard-empty", { ids: [linked] });
      ok("T2: powiązana z szansą — nigdy", d8.data?.deleted?.length === 0 && exists(linked), d8);
      survivors.push(linked);

      for (const id of survivors) db.update(schema.offers).set({ notes: `${PREFIX} T1/T2` }).where(eq(schema.offers.id, id)).run();
    }
  }

  // --- RB: rozliczenie wynika z rodzaju (docs/PAKIETY-ROZLICZENIE-2026-11-30.md) ---
  {
    const o = await call("POST", "/offers", {
      date: "2026-08-10", site: PREFIX, notes: `${PREFIX} RB`, contractorId: contractor.id,
      clientName: `${PREFIX} Klient`, clientNip: "1111111111",
    });
    const oid = o.data.id as number;
    const sec = await call("POST", `/offers/${oid}/sections`, { title: "RB" });
    const sid = sec.data.sections[0].id as number;
    const add = (b: Record<string, unknown>) => call("POST", `/offers/${oid}/items`, { sectionId: sid, source: "manual", qty: 1, unitPrice: 100, ...b });
    const itemOf = (name: string) => db.select().from(schema.offerItems).where(and(eq(schema.offerItems.offerId, oid), eq(schema.offerItems.name, name))).get();

    const bad = await add({ name: "RB montaż mies.", kind: "labour", billing: "monthly" });
    ok("RB1: POST Robocizna + miesięcznie → 400 z komunikatem o rodzaju", bad.status === 400 && /„Robocizna” rozlicza się zawsze jednorazowo/.test(bad.error ?? "") && !itemOf("RB montaż mies."), bad);
    const badM = await add({ name: "RB sprzęt mies.", kind: "material", billing: "monthly" });
    ok("RB2: POST Sprzęt + miesięcznie → 400", badM.status === 400 && !itemOf("RB sprzęt mies."), badM);
    const badS = await add({ name: "RB abo jedn.", kind: "subscription", billing: "one_time" });
    ok("RB3: POST Abonament + jednorazowo → 400", badS.status === 400 && /miesięcznie/.test(badS.error ?? ""), badS);
    await add({ name: "RB abo bez rozl.", kind: "subscription" });
    ok("RB4: POST Abonament bez rozliczenia → miesięcznie", itemOf("RB abo bez rozl.")?.billing === "monthly", itemOf("RB abo bez rozl."));
    await add({ name: "RB mies. bez rodzaju", billing: "monthly" });
    ok("RB5: POST samo „miesięcznie” bez rodzaju → Abonament (nie Sprzęt miesięcznie)", itemOf("RB mies. bez rodzaju")?.kind === "subscription", itemOf("RB mies. bez rodzaju"));
    await add({ name: "RB inne mies.", kind: "other", billing: "monthly" });
    await add({ name: "RB inne jedn.", kind: "other", billing: "one_time" });
    ok("RB6: Inne — wolny wybór (miesięcznie i jednorazowo)", itemOf("RB inne mies.")?.billing === "monthly" && itemOf("RB inne jedn.")?.billing === "one_time");

    await add({ name: "RB robota", kind: "labour" });
    const rid = itemOf("RB robota")!.id;
    const toSub = await call("PUT", `/offers/${oid}/items/${rid}`, { kind: "subscription" });
    ok("RB7: PUT sam rodzaj → Abonament przestawia rozliczenie na miesięcznie", toSub.status === 200 && itemOf("RB robota")?.billing === "monthly" && itemOf("RB robota")?.kind === "subscription", itemOf("RB robota"));
    const back = await call("PUT", `/offers/${oid}/items/${rid}`, { kind: "material" });
    ok("RB8: PUT rodzaj → Sprzęt przestawia z powrotem na jednorazowo", back.status === 200 && itemOf("RB robota")?.billing === "one_time", itemOf("RB robota"));
    const badPut = await call("PUT", `/offers/${oid}/items/${rid}`, { billing: "monthly" });
    ok("RB9: PUT samo „miesięcznie” na Sprzęcie → 400, bez zmiany", badPut.status === 400 && itemOf("RB robota")?.billing === "one_time", badPut);

    // Pozycja sprzed reguły (Robocizna miesięcznie) — wczytuje się, liczy i edytuje jak dotąd.
    db.insert(schema.offerItems).values({ offerId: oid, sectionId: sid, position: 99, source: "manual", name: "RB legacy", qty: 1, unitPrice: 50, kind: "labour", billing: "monthly" }).run();
    const lid = itemOf("RB legacy")!.id;
    const det = await call("GET", `/offers/${oid}`);
    ok("RB10: oferta z pozycją sprzed reguły się wczytuje i liczy ją miesięcznie", det.status === 200 && (det.data?.totals?.monthlyPriceNet ?? 0) >= 50, det.data?.totals);
    const qtyPut = await call("PUT", `/offers/${oid}/items/${lid}`, { qty: 2 });
    ok("RB11: zmiana ilości pozycji sprzed reguły → 200, rozliczenie bez zmian", qtyPut.status === 200 && itemOf("RB legacy")?.qty === 2 && itemOf("RB legacy")?.billing === "monthly", qtyPut);
    const fix = await call("PUT", `/offers/${oid}/items/${lid}`, { billing: "one_time" });
    ok("RB12: poprawa „nietypowego rozliczenia” (jednorazowo) → 200", fix.status === 200 && itemOf("RB legacy")?.billing === "one_time", fix);

    // Pakiety
    const pkgBad = await call("POST", "/offers/packages", { name: `${PREFIX} RB zły`, mode: "fixed", items: [{ source: "manual", name: "Montaż", kind: "labour", billing: "monthly", qtyBase: 1 }] });
    ok("RB13: pakiet z „Robocizna, miesięcznie” → 400 z numerem pozycji", pkgBad.status === 400 && /Pozycja 1 \(„Montaż”\): rodzaj „Robocizna”/.test(pkgBad.error ?? ""), pkgBad);
    const pkg = await call("POST", "/offers/packages", { name: `${PREFIX} RB`, mode: "fixed", items: [
      { source: "manual", name: "Abo", kind: "subscription", qtyBase: 1 },
      { source: "manual", name: "Montaż", kind: "labour", qtyBase: 1 },
    ] });
    const pkgItems = () => db.select().from(schema.offerPackageItems).where(eq(schema.offerPackageItems.packageId, pkg.data?.id ?? -1)).all();
    ok("RB14: pakiet bez rozliczenia → z rodzaju (Abonament miesięcznie, Robocizna jednorazowo)",
      pkg.status === 201 && pkgItems().find((i) => i.name === "Abo")?.billing === "monthly" && pkgItems().find((i) => i.name === "Montaż")?.billing === "one_time", pkgItems());
    // Pozycja sprzed reguły w pakiecie: zapis całego pakietu (np. zmiana nazwy) jej nie blokuje.
    db.update(schema.offerPackageItems).set({ billing: "monthly" }).where(and(eq(schema.offerPackageItems.packageId, pkg.data.id), eq(schema.offerPackageItems.name, "Montaż"))).run();
    const keepItems = pkgItems().map((i) => ({ source: i.source, name: i.name, kind: i.kind, billing: i.billing, qtyBase: i.qtyBase }));
    const putKeep = await call("PUT", `/offers/packages/${pkg.data.id}`, { name: `${PREFIX} RB 2`, mode: "fixed", items: keepItems });
    ok("RB15: PUT pakietu z niezmienioną pozycją sprzed reguły → 200 (dane zostają)", putKeep.status === 200 && pkgItems().find((i) => i.name === "Montaż")?.billing === "monthly", putKeep);
    const putNew = await call("PUT", `/offers/packages/${pkg.data.id}`, { name: `${PREFIX} RB 2`, mode: "fixed", items: [...keepItems, { source: "manual", name: "Nowa robota", kind: "labour", billing: "monthly", qtyBase: 1 }] });
    ok("RB16: PUT pakietu z NOWĄ pozycją „Robocizna, miesięcznie” → 400", putNew.status === 400 && /Pozycja 3/.test(putNew.error ?? ""), putNew);
    const putFix = await call("PUT", `/offers/packages/${pkg.data.id}`, { name: `${PREFIX} RB 2`, mode: "fixed", items: keepItems.map((i) => (i.name === "Montaż" ? { ...i, billing: "one_time" } : i)) });
    ok("RB17: poprawa pozycji sprzed reguły w pakiecie → 200, jednorazowo", putFix.status === 200 && pkgItems().find((i) => i.name === "Montaż")?.billing === "one_time", putFix);

    // Front: rozliczenie wymuszone = tekst, podpisy poniżej xl.
    const pe = readFileSync("frontend/src/components/offers/PackageEditor.tsx", "utf8");
    ok("RB18 front: edytor pakietu — wybór rozliczenia tylko dla „Inne”, podpisy „Rodzaj”/„Rozliczenie” poniżej xl, ostrzeżenie „nietypowe”",
      /forcedBilling\(rKind\) === null \?/.test(pe) && /xl:hidden">Rodzaj</.test(pe) && /xl:hidden">Rozliczenie</.test(pe) && /package-item-billing-mismatch/.test(pe));
  }
} finally {
  cleanup();

  const leftOffers = db
    .select()
    .from(schema.offers)
    .all()
    .filter((o) => (o.notes ?? "").includes(PREFIX) || (o.site ?? "").includes(PREFIX));
  ok("sprzątanie: brak testowych ofert", leftOffers.length === 0, leftOffers.map((o) => o.number));
  const leftPkgs = db
    .select()
    .from(schema.offerPackages)
    .where(like(schema.offerPackages.name, `${PREFIX}%`))
    .all();
  ok("sprzątanie: brak testowych pakietów", leftPkgs.length === 0, leftPkgs);
  const leftOrders = db
    .select()
    .from(schema.orders)
    .where(like(schema.orders.notes, "Z oferty OF/%"))
    .all();
  ok("sprzątanie: brak testowych zleceń", leftOrders.length === 0, leftOrders);
  const leftDocs = db
    .select()
    .from(schema.warehouseDocuments)
    .where(like(schema.warehouseDocuments.notes, "Z oferty OF/%"))
    .all();
  ok("sprzątanie: brak testowych dokumentów WZ", leftDocs.length === 0, leftDocs);
  const leftItems = db
    .select()
    .from(schema.warehouseItems)
    .where(like(schema.warehouseItems.name, `${PREFIX}%`))
    .all();
  ok("sprzątanie: brak testowych towarów", leftItems.length === 0, leftItems);
  const leftTexts = db
    .select()
    .from(schema.offerTexts)
    .where(like(schema.offerTexts.name, `${PREFIX}%`))
    .all();
  ok("sprzątanie: brak testowych opisów", leftTexts.length === 0, leftTexts);
}

// --- Parser kwot — ujednolicenie (R6, front): wspólna reguła `ambiguousAmountError` (lib/ambiguousAmount.ts) ---
{
  ok("R6 front: „1.500” w kwocie → komunikat z 1500 i 1,50", ambiguousAmountError("1.500") === "Niejednoznaczne „1.500” — wpisz 1500 albo 1,50");
  ok("R6 front: „12.000 zł” → komunikat", /wpisz 12000 albo 12,00/.test(ambiguousAmountError("12.000 zł") ?? ""));
  ok("R6 front: „1.5”, „1.50”, „1,5”, „1 234,56”, „0.125”, „1500”, „1,500” — bez komunikatu",
    ["1.5", "1.50", "1,5", "1 234,56", "0.125", "1500", "1,500", ""].every((t) => ambiguousAmountError(t) === null));
  const shared = readFileSync("frontend/src/components/offers/offersShared.ts", "utf8");
  ok("R6 front: `parseDecimalField` stosuje regułę przy `amount`", /rules\.amount \? ambiguousAmountError\(t\)/.test(shared));
  const card = readFileSync("frontend/src/components/offers/OfferSectionCard.tsx", "utf8");
  const amountInput = (testid: string) => {
    const i = card.indexOf(`data-testid="${testid}"`);
    const start = card.lastIndexOf("<DecimalInput", i);
    return i > 0 && /\n\s*amount\n/.test(card.slice(start, i));
  };
  ok("R6 front: koszt i cena pozycji to pola kwotowe (`amount`), ilość nie",
    amountInput("offer-item-cost") && amountInput("offer-item-price") && !amountInput("offer-item-qty"));
  const nf = readFileSync("frontend/src/lib/numberField.ts", "utf8");
  ok("R6 front: formularz zlecenia bez własnej kopii reguły (re-eksport z lib/ambiguousAmount)", !/AMBIGUOUS_THOUSANDS/.test(nf) && /export \{ ambiguousAmountError \} from "\.\/ambiguousAmount"/.test(nf));
}

console.log(failures === 0 ? "\nWszystkie testy OK" : `\n${failures} test(ów) nie przeszło`);
process.exit(failures === 0 ? 0 : 1);
