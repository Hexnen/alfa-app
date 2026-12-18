/**
 * Oferty (/api/offers) — dokument handlowy dla klienta, składany z pakietów.
 *
 * Model i słownik pojęć: patrz blok „OFERTY" w src/db/schema.ts.
 * Arytmetyka: src/lib/offer-calc.ts. Rozwijanie pakietów: src/lib/offer-packages.ts.
 * Ten plik to wyłącznie warstwa HTTP, transakcje i uprawnienia.
 *
 * DWIE ZASADY, KTÓRE TRZYMAJĄ TEN MODUŁ:
 *
 * 1. ZAMROŻENIE. Oferty wysłanej do klienta nie wolno po cichu zmienić —
 *    mutacje treści zwracają 409, a zmiany robi się przez nową WERSJĘ
 *    (`POST /:id/version`). Dzięki temu papier u klienta zawsze da się
 *    odtworzyć co do złotówki.
 *
 * 2. KOSZTY SĄ WRAŻLIWE. Dokument w wersji wewnętrznej pokazuje ceny zakupu
 *    i marżę na kliencie. Kto nie ma klucza `technical/oferty-koszty`, nie
 *    dostaje tych pól W ODPOWIEDZI API — nie chodzi o ukrycie ich w UI, bo
 *    JSON i tak leży w narzędziach przeglądarki.
 *
 * Wszystkie kwoty NETTO.
 */
import { MAX_CONTRACT_MONTHS } from "../lib/term-limits.js";
import { Hono, type Context } from "hono";
import { randomBytes } from "node:crypto";
import { db, schema } from "../db/index.js";
import { eq, and, or, asc, desc, like, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { ApiResponse } from "../types/index.js";
import {
  OFFER_ITEM_BILLINGS,
  OFFER_ITEM_KINDS,
  OFFER_ITEM_SOURCES,
  OFFER_KINDS,
  OFFER_LEASE_MODES,
  OFFER_PACKAGE_MODES,
  OFFER_QTY_ROUNDINGS,
  OFFER_SECTION_CATEGORIES,
  OFFER_STATUSES,
  type NewOffer,
  type NewOfferPackage,
  type NewOfferText,
  type Offer,
  type OfferItem,
  type OfferItemBilling,
  type OfferItemKind,
  type OfferItemSource,
  type OfferKind,
  type OfferLeaseMode,
  type OfferPackageMode,
  type OfferQtyRounding,
  type OfferSection,
  type OfferSectionCategory,
  type OfferStatus,
  type OfferText,
  type OfferTextBlock,
  type LeadStage,
} from "../db/schema.js";
import { getUser } from "../middleware/auth.js";
import { canEdit, canView, isAdmin } from "../lib/auth/permissions.js";
import { getCompanyConfig } from "../lib/company-config.js";
import { effectiveSalePrice, round2 } from "../lib/margin.js";
import { computeOffer, effectiveUnitPrice, itemCounts, lineTotal, type OfferTotals } from "../lib/offer-calc.js";
import { OFFER_COST_FIELDS } from "../lib/offer-costs.js";
import {
  expandPackage,
  packageFractionWarnings,
  parseParamValues,
  type OfferItemDraft,
  type PriceSource,
} from "../lib/offer-packages.js";
import { logActivity, logFieldDiffs } from "../lib/activity-log.js";
import { touchLead } from "../lib/sales-leads.js";
import { GateError, autoAdvanceToOffer } from "../lib/lead-readiness.js";
import { camerasPl, expandProjectPackage, projectLeadForOffer } from "../lib/lead-projects.js";
import {
  canSeeLead,
  canSeeOffer,
  contractorVisibleSql,
  leadVisibleSql,
  objectVisibleSql,
  offerVisibleSql,
  restrictOffers,
  salesScope,
} from "../lib/sales-scope.js";
import { normalizeNIP } from "../utils/nip.js";
import { createRateLimiter, clientIp } from "../lib/rate-limit.js";
import { createDocumentSync, isIntegerUnit } from "./warehouse.js";
import { generateOrderNumber } from "../services/orders.js";
import { scheduleOrderNotification } from "../services/order-notify.js";
import { joinAddress } from "../lib/maps-url.js";
import { pickLeadOffer } from "../lib/lead-offer-choice.js";
import { externalOfferLabel, externalOffersOf, mergeOfferCandidates } from "../lib/lead-external-offers.js";
import { zonedNow, zonedToday } from "../lib/tz.js";
import { ambiguousAmountError } from "../lib/money.js";
import { billingRuleError, forcedBilling, packageItemLegacyKey } from "../lib/offer-item-billing.js";

const app = new Hono();

/**
 * „Każdy handlowiec widzi tylko SWOJE oferty” (src/lib/sales-scope.ts, docs/HANDLOWY-WIDOCZNOSC.md).
 * Jedna bramka na WSZYSTKIE trasy `/:id…` (szczegóły, edycja, wersje, sekcje, pozycje,
 * teksty, wysyłka, akceptacja, udostępnienie/podgląd): cudza oferta = 404. Lista
 * filtruje w `GET /`. Konta bez kluczy handlowych (technicy, biuro) — bez zmian;
 * `technical/oferty-koszty` NIE poszerza zasięgu handlowca (tylko pola kosztów).
 */
app.use("*", async (c, next) => {
  const user = getUser(c);
  const write = !["GET", "HEAD", "OPTIONS"].includes(c.req.method.toUpperCase());
  const leadMode = isLeadMode(user, write);
  // Zapis WSPÓLNEJ biblioteki (pakiety, wzorce tekstów, „zapisz jako pakiet”, oferta
  // z projektu) — wyłącznie z kluczem Ofert, nigdy w trybie szansy (Faza 1, pkt 1).
  if (leadMode && write && LIBRARY_WRITE_RE.test(c.req.path)) {
    return c.json(
      { success: false, error: "Biblioteka pakietów i tekstów ofert — zapis tylko z kluczem Oferty (dział techniczny)" },
      403
    );
  }
  // Segment po `/offers/`: słowo trasy albo SAME cyfry. Każda inna postać id
  // (`731.0`, `0x2db`, `731e0`, `+731`) = 404 jeszcze przed trasą — inaczej kontrola
  // zasięgu poniżej by jej nie rozpoznała (przegląd Faz 0–1, K1).
  const seg = /\/offers\/([^/]+)/.exec(c.req.path)?.[1];
  if (seg !== undefined && !/^[0-9]+$/.test(seg) && !OFFER_ROUTE_WORDS.has(seg)) {
    return c.json({ success: false, error: "Nie znaleziono oferty" }, 404);
  }
  for (const [, part] of c.req.path.matchAll(/\/(?:sections|items|texts)\/([^/]+)/g)) {
    if (!/^[0-9]+$/.test(part) && part !== "reorder") {
      return c.json({ success: false, error: "Nie znaleziono" }, 404);
    }
  }
  const m = /\/offers\/(\d+)(?:\/|$)/.exec(c.req.path);
  if (m) {
    const offerId = Number(m[1]);
    if (restrictOffers(user) && !canSeeOffer(user, offerId)) {
      return c.json({ success: false, error: "Nie znaleziono oferty" }, 404);
    }
    if (leadMode && !offerInLeadMode(user, offerId)) {
      return c.json({ success: false, error: "Nie znaleziono oferty" }, 404);
    }
  }
  return next();
});

/**
 * H1 (bughunt 2026-11): po KAŻDYM udanym zapisie oferty (nagłówek, sekcje, pozycje,
 * wersja, wysyłka, odrzucenie, usunięcie, oferta z projektu) kwoty oferty szansy
 * zasilają szansę (`leads.estimated_monthly` / `estimated_setup`) — patrz
 * `syncLeadEstimateFromOffers`. Middleware, a nie wywołania w ~20 trasach: nowa trasa
 * zapisu nie może o tym „zapomnieć”. Szansę bierzemy z oferty PRZED i PO zapisie
 * (zmiana `leadId`, usunięcie), a nową ofertę (POST /, /version, /from-monitoring) z id
 * w odpowiedzi. Błąd synchronizacji nie psuje odpowiedzi (zapis oferty już się udał).
 */
const OFFER_CREATE_RE = /\/offers\/?$|\/offers\/from-monitoring\/\d+$|\/offers\/\d+\/version$/;
app.use("*", async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method.toUpperCase())) return next();
  const m = /\/offers\/(\d+)(?:\/|$)/.exec(c.req.path);
  const offerId = m ? Number(m[1]) : null;
  const leadOf = (id: number) =>
    db.select({ leadId: schema.offers.leadId }).from(schema.offers).where(eq(schema.offers.id, id)).get()?.leadId ?? null;
  const leadBefore = offerId != null ? leadOf(offerId) : null;
  // R7 (ADV2B-7): podpis „wybrana oferta → kwoty” szansy PRZED zapisem — synchronizujemy tylko,
  // gdy zapis REALNIE zmienił kwoty wybranej oferty albo wybór (akceptacja/odrzucenie/przepięcie).
  // Wysyłka, opisy, nagłówek bez zmian kwot, nowa wersja-kopia — nie ruszają kwoty szansy.
  let sigBefore: string | null = null;
  try {
    if (leadBefore != null) sigBefore = chosenOfferSignature(db, leadBefore);
  } catch (e) {
    console.error("[oferty] podpis kwot szansy przed zapisem: błąd", e);
  }
  await next();
  if (c.res.status < 200 || c.res.status >= 300) return;
  try {
    const changed = new Set<number>();
    if (offerId != null) changed.add(offerId);
    const created = new Set<number>();
    if (OFFER_CREATE_RE.test(c.req.path)) {
      const j = (await c.res.clone().json().catch(() => null)) as { data?: { id?: unknown } } | null;
      if (typeof j?.data?.id === "number") {
        changed.add(j.data.id);
        created.add(j.data.id);
      }
    }
    const leads = new Set<number>();
    if (leadBefore != null) leads.add(leadBefore);
    for (const id of changed) {
      const l = leadOf(id);
      if (l != null) leads.add(l);
    }
    for (const leadId of leads) {
      // Szansa bez podpisu sprzed zapisu (nowa oferta albo oferta przepięta do tej szansy) — „przed”
      // = bez ofert zmienionych/utworzonych w tym żądaniu.
      const before =
        leadId === leadBefore && sigBefore != null
          ? sigBefore
          : chosenOfferSignature(db, leadId, leadId === leadBefore ? created : changed);
      if (before === chosenOfferSignature(db, leadId)) continue;
      syncLeadEstimateFromOffers(db, leadId, { changedOfferIds: changed, force: true, user: getUser(c) });
    }
  } catch (e) {
    console.error("[oferty] synchronizacja kwot szansy z oferty: błąd", e);
  }
});

/**
 * Wybrana oferta szansy — L8 (bughunt 2026-11-L): ta sama reguła co domyślna oferta arkusza wygranej
 * (`pickLeadOffer`: zaakceptowana > najnowsza wysłana > najnowszy szkic, gdy nie ma wysłanych). Roboczy
 * wariant obok wysłanej oferty nie zmienia już kwoty szansy w lejku.
 * Paczka D: kandydatami są też oferty przepisane z V-Tools (`lead_external_offers`) — jedna lista
 * z ofertami CRM (`mergeOfferCandidates`), więc „wybrana” jest zawsze jedna, niezależnie od źródła.
 * `exclude` dotyczy wyłącznie id ofert CRM (middleware zapisu ofert).
 */
function chosenLeadOffer(dbx: DbOrTx, leadId: number, exclude?: Set<number>) {
  const offers = dbx
    .select({
      id: schema.offers.id,
      status: schema.offers.status,
      validUntil: schema.offers.validUntil,
      updatedAt: schema.offers.updatedAt,
      date: schema.offers.date,
      createdAt: schema.offers.createdAt,
    })
    .from(schema.offers)
    .where(eq(schema.offers.leadId, leadId))
    .orderBy(desc(schema.offers.date), desc(schema.offers.id))
    .all()
    .filter((o) => !exclude?.has(o.id));
  // ADV-L7: status efektywny (wysłana po `validUntil` = po terminie) — jak arkusz wygranej i readiness.
  return pickLeadOffer(mergeOfferCandidates(offers, externalOffersOf(dbx, leadId)), zonedNow().slice(0, 10));
}

/** Kwoty wybranej oferty (CRM: sumy dokumentu; V-Tools: przepisane kwoty). */
function chosenOfferAmounts(dbx: DbOrTx, chosen: NonNullable<ReturnType<typeof chosenLeadOffer>>) {
  if (chosen.source === "vtools") {
    const r = chosen.row;
    return {
      monthly: round2(r.monthlyNet ?? 0),
      setup: round2(r.setupNet ?? 0),
      // Oferta V-Tools jest zawsze „wypełniona” — 0 zł abonamentu znaczy „bez abonamentu”, nie „pusta”.
      hasItems: true,
      label: externalOfferLabel(r),
      updatedAt: r.updatedAt,
      id: r.id,
    };
  }
  const d = loadOfferSync(dbx, chosen.row.id);
  return {
    monthly: round2(d.totals.monthlyPriceNet),
    setup: round2(d.totals.oneTimePayable),
    hasItems: d.items.length > 0,
    label: d.offer.number,
    updatedAt: chosen.row.updatedAt,
    id: chosen.row.id,
  };
}

/** R7: podpis kwot wybranej oferty szansy (`brak` = szansa nie ma oferty do wyboru). */
export function chosenOfferSignature(dbx: DbOrTx, leadId: number, exclude?: Set<number>): string {
  const chosen = chosenLeadOffer(dbx, leadId, exclude);
  if (!chosen) return "brak";
  const a = chosenOfferAmounts(dbx, chosen);
  return `${a.monthly}|${a.setup}|${a.hasItems ? 1 : 0}`;
}

/** Wybrana oferta szansy do nagłówka karty (`chosenOffer` w GET /leads/:id). */
export function chosenLeadOfferInfo(dbx: DbOrTx, leadId: number): { source: "crm" | "vtools"; id: number; label: string; status: string } | null {
  const chosen = chosenLeadOffer(dbx, leadId);
  if (!chosen) return null;
  if (chosen.source === "vtools") return { source: "vtools", id: chosen.row.id, label: externalOfferLabel(chosen.row), status: chosen.status };
  const n = dbx.select({ number: schema.offers.number }).from(schema.offers).where(eq(schema.offers.id, chosen.row.id)).get();
  return { source: "crm", id: chosen.row.id, label: n?.number ?? `#${chosen.row.id}`, status: chosen.status };
}

/** Prefiks `summary` wpisów dziennika szansy pisanych przez synchronizację z oferty. */
const LEAD_FROM_OFFER_SUMMARY = "Z oferty";

/**
 * H1 (bughunt 2026-11): kwoty szansy z jej oferty — żeby lejek, MRR, „Ważony abonament”
 * i kanban nie pokazywały 0 do wygranej, gdy handlowiec wpisał kwotę tylko w ofercie
 * (plan: „źródło prawdy kwot: wybrana oferta > szansa”).
 *
 * Która oferta (decyzja „1 obiekt, ofert może być kilka”): ZAAKCEPTOWANA, a bez niej
 * NAJNOWSZA nieodrzucona (najwyższe id — nowa wersja wygrywa z poprzednią). Kwoty:
 * abonament = `monthlyPriceNet` (po rabacie, bez dzierżawy — jak kwota zlecenia
 * w `offerToOrderFields`), wdrożenie = `oneTimePayable`. Kwota 0 (oferta bez pozycji
 * abonamentowych / jednorazowych) nie nadpisuje szansy.
 *
 * Kwoty wpisanej RĘCZNIE po ostatniej zmianie tej oferty nie ruszamy: OSTATNI wpis
 * dziennika szansy dla pola (`estimated_monthly` / `estimated_setup`) jest ręczny
 * (summary ≠ „Z oferty…”) i nowszy niż zmiana wybranej oferty. Zmiana oferty =
 * „teraz”, gdy oferta jest w `changedOfferIds` (bieżący zapis), inaczej `offers.updated_at`.
 * Bez migracji — rozróżnienie po dzienniku (`logFieldDiffs` w PUT /leads loguje te pola).
 *
 * Szansa wygrana/przegrana/zamknięta (`order_id`, `won_changes`) albo w koszu — bez zmian:
 * po wygranej kwotą rządzi wygrana (zlecenie / „było → będzie”).
 */
export function syncLeadEstimateFromOffers(
  dbx: DbOrTx,
  leadId: number,
  opts: { changedOfferIds?: Set<number>; force?: boolean; user?: Parameters<typeof logActivity>[1]["user"] } = {}
): { monthly: number | null; setup: number | null } | null {
  const lead = dbx.select().from(schema.leads).where(eq(schema.leads.id, leadId)).get();
  if (!lead || lead.deletedAt) return null;
  if (lead.stage === "wygrany" || lead.stage === "przegrany" || lead.orderId != null || lead.wonChanges != null) return null;
  const chosen = chosenLeadOffer(dbx, leadId);
  /** Ostatni wpis dziennika pola: z synchronizacji („Z oferty…”) czy ręczny, i czy nowszy niż oferta. */
  const lastEntry = (field: string, since: string | null) =>
    dbx.get<{ manual: number; newer: number | null }>(sql`
      select (a.summary is null or a.summary not like ${LEAD_FROM_OFFER_SUMMARY + "%"}) as manual,
             julianday(a.created_at) > julianday(${since ?? "1970-01-01"}) as newer
      from activity_log a
      where a.entity_type = 'lead' and a.entity_id = ${leadId} and a.field = ${field}
      order by a.id desc limit 1`);
  /** R7 (ADV2B-11): kwota szansy pochodzi z oferty (ostatni wpis pola = synchronizacja). */
  const fromOffer = (field: string): boolean => {
    const row = lastEntry(field, null);
    return !!row && !row.manual;
  };
  /*
   * L9 (bughunt 2026-11-L): kwota sprzed bieżącego ciągu synchronizacji z oferty — `old_value`
   * NAJSTARSZEGO wpisu „Z oferty…” po ostatnim wpisie ręcznym pola. Kwota wpisana przy zakładaniu
   * szansy (POST nie loguje pola) albo ręcznie przed ofertą jest tam zapisana jako „było”.
   */
  const preOfferValue = (field: string): number | null => {
    const rows = dbx.all<{ summary: string | null; old: string | null }>(sql`
      select a.summary as summary, a.old_value as old
      from activity_log a
      where a.entity_type = 'lead' and a.entity_id = ${leadId} and a.field = ${field}
      order by a.id desc limit 200`);
    let old: string | null = null;
    for (const r of rows) {
      if (!r.summary || !r.summary.startsWith(LEAD_FROM_OFFER_SUMMARY)) break;
      old = r.old;
    }
    const n = old == null || old === "" ? null : Number(old);
    return n != null && Number.isFinite(n) && n > 0 ? round2(n) : null;
  };
  const patch: { estimatedMonthly?: number | null; estimatedSetup?: number | null } = {};
  if (!chosen) {
    // R7 (ADV2B-11 b): oferta przepięta/usunięta/odrzucona — kwota, która przyszła z oferty, znika
    // (inaczej dwie szanse pokazywały tę samą kwotę). Kwota ręczna zostaje.
    // L9: „znika” = wraca kwota sprzed oferty (pusta, gdy jej nie było).
    if (lead.estimatedMonthly != null && fromOffer("estimated_monthly")) {
      const back = preOfferValue("estimated_monthly");
      if (back !== lead.estimatedMonthly) patch.estimatedMonthly = back;
    }
    if (lead.estimatedSetup != null && fromOffer("estimated_setup")) {
      const back = preOfferValue("estimated_setup");
      if (back !== lead.estimatedSetup) patch.estimatedSetup = back;
    }
    if (patch.estimatedMonthly === undefined && patch.estimatedSetup === undefined) return null;
    dbx.update(schema.leads).set(patch).where(eq(schema.leads.id, leadId)).run();
    const pl = (v: number | null) => (v == null ? "—" : `${v.toLocaleString("pl-PL")} zł`);
    for (const [field, key, label] of [
      ["estimated_monthly", "estimatedMonthly", "abonament"],
      ["estimated_setup", "estimatedSetup", "wdrożenie"],
    ] as const) {
      if (patch[key] === undefined) continue;
      logActivity(dbx, {
        entityType: "lead", entityId: leadId, objectId: lead.objectId, user: opts.user ?? null, action: "updated",
        field, oldValue: lead[key], newValue: patch[key],
        summary: `${LEAD_FROM_OFFER_SUMMARY} — szansa nie ma już oferty: ${label} ${pl(lead[key])} → ${pl(patch[key] ?? null)}${patch[key] != null ? " (kwota sprzed oferty)" : ""}`,
      });
    }
    return {
      monthly: patch.estimatedMonthly !== undefined ? patch.estimatedMonthly : lead.estimatedMonthly,
      setup: patch.estimatedSetup !== undefined ? patch.estimatedSetup : lead.estimatedSetup,
    };
  }
  // Paczka D: wybrana może być oferta CRM albo przepisana z V-Tools (`changedOfferIds` = id ofert CRM).
  const amounts = chosenOfferAmounts(dbx, chosen);
  const monthly = amounts.monthly;
  const setup = amounts.setup;
  const hasItems = amounts.hasItems;
  const changedNow = !!opts.force || (chosen.source === "crm" && (opts.changedOfferIds?.has(chosen.row.id) ?? false));
  const manualNewer = (field: string): boolean => {
    if (changedNow) return false;
    // Ostatni wpis pola (kolejność zapisu = id). Wpis synchronizacji = ręczna kwota już
    // nadpisana ofertą; ręczny wpis liczy się, gdy jest nowszy niż zmiana wybranej oferty.
    const row = lastEntry(field, amounts.updatedAt);
    return !!row?.manual && !!row?.newer;
  };
  const pick = (v: number, cur: number | null, field: string): number | null | undefined => {
    if (v > 0) return v !== cur && !manualNewer(field) ? v : undefined;
    // R7 (ADV2B-11 a): wypełniona oferta bez abonamentu (sprzedaż jednorazowa) — kwota „z oferty”
    // znika. Pusta oferta (dopiero założona) i kwota ręczna — bez zmian. L9: wraca kwota sprzed oferty.
    if (!(hasItems && cur != null && fromOffer(field))) return undefined;
    const back = preOfferValue(field);
    return back !== cur ? back : undefined;
  };
  const pm = pick(monthly, lead.estimatedMonthly, "estimated_monthly");
  const ps = pick(setup, lead.estimatedSetup, "estimated_setup");
  if (pm !== undefined) patch.estimatedMonthly = pm;
  if (ps !== undefined) patch.estimatedSetup = ps;
  if (patch.estimatedMonthly === undefined && patch.estimatedSetup === undefined) return null;
  dbx.update(schema.leads).set(patch).where(eq(schema.leads.id, leadId)).run();
  const number = amounts.label;
  const pl = (v: number | null) => (v == null ? "—" : `${v.toLocaleString("pl-PL")} zł`);
  if (patch.estimatedMonthly !== undefined) {
    logActivity(dbx, {
      entityType: "lead",
      entityId: leadId,
      objectId: lead.objectId,
      user: opts.user ?? null,
      action: "updated",
      field: "estimated_monthly",
      oldValue: lead.estimatedMonthly,
      newValue: patch.estimatedMonthly,
      summary: `${LEAD_FROM_OFFER_SUMMARY} ${number}: abonament ${pl(lead.estimatedMonthly)} → ${pl(patch.estimatedMonthly)}`,
    });
  }
  if (patch.estimatedSetup !== undefined) {
    logActivity(dbx, {
      entityType: "lead",
      entityId: leadId,
      objectId: lead.objectId,
      user: opts.user ?? null,
      action: "updated",
      field: "estimated_setup",
      oldValue: lead.estimatedSetup,
      newValue: patch.estimatedSetup,
      summary: `${LEAD_FROM_OFFER_SUMMARY} ${number}: wdrożenie ${pl(lead.estimatedSetup)} → ${pl(patch.estimatedSetup)}`,
    });
  }
  return { monthly: patch.estimatedMonthly ?? null, setup: patch.estimatedSetup ?? null };
}

/**
 * TRYB SZANSY (Faza 1, docs/PIPELINE-FAZA-1-KONTRAKT.md). API_TAB_MAP wpuszcza na
 * `/offers` także konto z samym `handlowy/leady` — handlowiec robi ofertę z karty
 * szansy bez klucza Ofert. Takie konto (odczyt bez `technical/oferty: view`, zapis bez
 * `technical/oferty: edit`) widzi i zmienia WYŁĄCZNIE oferty z `lead_id` szansy, którą
 * samo widzi (`canSeeLead`); reszta = 404. Biblioteka (pakiety, teksty) — tylko odczyt.
 * Mieszane konto „Oferty: view + Leady: edit” zapisuje więc tylko oferty szans.
 */
export function isLeadMode(user: Parameters<typeof canView>[0] | null | undefined, write: boolean): boolean {
  if (!user || isAdmin(user)) return false;
  return write ? !canEdit(user, "technical/oferty") : !canView(user, "technical/oferty");
}

/** Słowa tras pod `/offers/<segment>` (wszystko inne poza czystymi cyframi = 404). */
const OFFER_ROUTE_WORDS = new Set([
  "number", "packages", "texts", "catalog", "config", "from-monitoring", "public", "share", "discard-empty",
]);

/** Ścieżki zapisu biblioteki ofert (wspólne dla całej firmy). */
const LIBRARY_WRITE_RE = /\/offers\/(?:packages|texts|from-monitoring)(?:\/|$)|\/offers\/\d+\/sections\/\d+\/save-as-package$/;

/** Oferta należy do szansy widocznej dla konta (warunek trybu szansy). */
function offerInLeadMode(user: Parameters<typeof canSeeLead>[0], offerId: number): boolean {
  const row = db
    .select({ leadId: schema.offers.leadId })
    .from(schema.offers)
    .where(eq(schema.offers.id, offerId))
    .get();
  if (!row || row.leadId == null) return false;
  const lead = db
    .select({ deletedAt: schema.leads.deletedAt })
    .from(schema.leads)
    .where(eq(schema.leads.id, row.leadId))
    .get();
  if (!lead || lead.deletedAt) return false;
  return canSeeLead(user, row.leadId);
}

/**
 * D-3 (R3): auto-przesunięcie etapu szansy po ofercie tylko dla konta, które szansę
 * prowadzi — `handlowy/leady: edit` (albo admin) i szansa w zasięgu. Technik z samym
 * `technical/oferty` zakłada ofertę, ale etapem cudzej szansy nie rusza.
 */
function mayAdvanceLead(user: ReturnType<typeof getUser>, leadId: number): boolean {
  if (!user) return false;
  if (!(isAdmin(user) || canEdit(user, "handlowy/leady"))) return false;
  return canSeeLead(user, leadId);
}

/**
 * D-3 (R3): oferta podpinana pod szansę musi dotyczyć TEGO SAMEGO klienta — inaczej
 * oferta klienta X lądowała w arkuszu wygranej szansy klienta Y. Porównujemy to, co
 * oferta już wie (kontrahent z kartoteki albo NIP klienta), z klientem szansy
 * (kontrahent albo NIP prospekta). Oferta bez klienta — przechodzi (wypełni się z szansy).
 */
function assertOfferClientMatchesLead(
  dbx: Pick<typeof db, "select">,
  head: Pick<Partial<NewOffer>, "contractorId" | "clientNip">,
  leadId: number
): void {
  const lead = dbx
    .select({ contractorId: schema.leads.contractorId, prospectNip: schema.leads.prospectNip })
    .from(schema.leads)
    .where(eq(schema.leads.id, leadId))
    .get();
  if (!lead) return;
  const nipOf = (cid: number | null | undefined) =>
    cid == null
      ? ""
      : normalizeNIP(dbx.select({ nip: schema.contractors.nip }).from(schema.contractors).where(eq(schema.contractors.id, cid)).get()?.nip ?? "");
  const leadNip = lead.contractorId != null ? nipOf(lead.contractorId) : normalizeNIP(lead.prospectNip ?? "");
  const mismatch = () => {
    throw new ApiError(400, "Oferta dotyczy innego klienta niż szansa — podepnij ją pod szansę tego klienta");
  };
  const cid = head.contractorId ?? null;
  if (cid != null) {
    if (lead.contractorId != null && cid !== lead.contractorId) mismatch();
    if (lead.contractorId == null && leadNip && nipOf(cid) && nipOf(cid) !== leadNip) mismatch();
  }
  const offerNip = head.clientNip ? normalizeNIP(head.clientNip) : "";
  if (offerNip && leadNip && offerNip !== leadNip) mismatch();
}

/** Szansa podpinana pod ofertę musi być w zasięgu handlowca (inaczej 400 jak nieistniejąca). */
function assertOfferLeadVisible(c: Context, leadId: number | null | undefined, before?: number | null): void {
  if (leadId == null || leadId === before) return;
  const user = getUser(c);
  if (restrictOffers(user) && !canSeeLead(user, leadId)) {
    throw new ApiError(400, `Szansa #${leadId} nie istnieje`);
  }
}

/**
 * Kontrahent i obiekt oferty muszą być w ZASIĘGU handlowca (Faza 0, pkt 6) — ten sam
 * wzorzec, co przy szansie (`assertContractorReachable` w src/routes/leads.ts):
 *   - kontrahent: „mój klient” (`contractorVisibleSql`), klient szansy tej oferty albo
 *     klient spoza portfela wskazany po zgodnym NIP-ie (`clientNip`/`contractorNip`
 *     w body = NIP z kartoteki; picker kontrahenta w edytorze wysyła NIP razem z id),
 *   - obiekt: „mój obiekt” (`objectVisibleSql`), obiekt szansy tej oferty albo obiekt
 *     kontrahenta, który właśnie przeszedł kontrolę wyżej (albo już stał na ofercie).
 * Inaczej handlowiec zawężony mógł podpiąć dowolne id i po akceptacji wpisać zlecenie
 * na cudzego klienta i cudzy obiekt (ADWERSARZ-1 §4b). Sprawdzamy tylko ZMIANĘ —
 * zastany stan oferty nie blokuje edycji pozostałych pól. Konto widzące cały dział
 * (admin, `handlowy/wszystkie`, biuro bez kluczy handlowych) — bez ograniczeń.
 */
function assertOfferRefsReachable(
  c: Context,
  body: Record<string, unknown>,
  head: Pick<Partial<NewOffer>, "contractorId" | "objectId" | "leadId">,
  before?: Pick<Offer, "contractorId" | "objectId">
): void {
  const user = getUser(c);
  if (!restrictOffers(user)) return;
  const scope = salesScope(user);
  if (scope.all) return;

  const lead =
    head.leadId != null
      ? db
          .select({ contractorId: schema.leads.contractorId, objectId: schema.leads.objectId })
          .from(schema.leads)
          .where(eq(schema.leads.id, head.leadId))
          .get()
      : undefined;

  const contractorId = head.contractorId ?? null;
  if (contractorId != null && contractorId !== (before?.contractorId ?? null)) {
    const own = db
      .select({ id: schema.contractors.id })
      .from(schema.contractors)
      .where(and(eq(schema.contractors.id, contractorId), contractorVisibleSql(scope)))
      .get();
    if (!own && lead?.contractorId !== contractorId) {
      const row = db
        .select({ nip: schema.contractors.nip })
        .from(schema.contractors)
        .where(eq(schema.contractors.id, contractorId))
        .get();
      const claimedRaw = str(body.contractorNip) || str(body.clientNip);
      const claimed = claimedRaw ? normalizeNIP(claimedRaw) : "";
      if (!row?.nip || !claimed || normalizeNIP(row.nip) !== claimed) {
        throw new ApiError(400, "Klienta spoza Twojego portfela wskaż po NIP-ie");
      }
    }
  }

  const objectId = head.objectId ?? null;
  if (objectId != null && objectId !== (before?.objectId ?? null)) {
    const own = db
      .select({ id: schema.objects.id })
      .from(schema.objects)
      .where(and(eq(schema.objects.id, objectId), objectVisibleSql(scope)))
      .get();
    if (!own && lead?.objectId !== objectId) {
      const row = db
        .select({ contractorId: schema.objects.contractorId })
        .from(schema.objects)
        .where(eq(schema.objects.id, objectId))
        .get();
      if (!row || contractorId == null || row.contractorId !== contractorId) {
        throw new ApiError(400, `Obiekt #${objectId} nie istnieje`);
      }
    }
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbOrTx = typeof db | Tx;

/** Jak w magazynie: błąd walidacji rzucany ze środka synchronicznej transakcji. */
class ApiError extends Error {
  status: 400 | 403 | 404 | 409;
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

function jsonError(c: Context, status: 400 | 403 | 404 | 409, error: string) {
  return c.json<ApiResponse<null>>({ success: false, error }, status);
}

/**
 * Opakowanie handlera: ApiError → właściwy kod HTTP, reszta błędów leci wyżej
 * do globalnego `app.onError`. Dzięki temu walidacja może rzucać ze środka
 * synchronicznej transakcji, a rollback dzieje się sam.
 */
async function guard(
  c: Context,
  fn: () => Response | Promise<Response>
): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    // Bramki z kodem (`GateError`, np. LEAD_CLOSED / PACKAGE_INACTIVE) — z `code` dla frontu.
    if (err instanceof GateError) {
      return c.json({ success: false, error: err.message, ...err.payload }, err.status as 400 | 403 | 404 | 409);
    }
    if (err instanceof ApiError) return jsonError(c, err.status, err.message);
    /*
     * O2 (bughunt 2026-11-28): błąd biznesowy z INNEGO modułu (np. `ApiError`
     * z warehouse.ts przy szkicu WZ) to też odpowiedź z kodem, a nie 500.
     */
    const st = (err as { status?: unknown } | null)?.status;
    if (err instanceof Error && (st === 400 || st === 403 || st === 404 || st === 409)) {
      return jsonError(c, st, err.message);
    }
    throw err;
  }
}

/**
 * Ciało żądania jako obiekt — ZAWSZE obiekt.
 *
 * `c.req.json().catch(...)` łapało tylko błąd parsera, a `null`, `[]` czy
 * `"abc"` to poprawny JSON: przechodził dalej i pierwszy dostęp do pola
 * (`body.name`) wywalał handler z 500. Tu każde ciało, które nie jest zwykłym
 * obiektem, staje się `{}` — walidacja pól niżej zgłosi wtedy 400 („nazwa
 * wymagana") albo trasa uzna „bez zmian", zależnie od kontraktu.
 */
async function readBody(c: Context): Promise<Record<string, unknown>> {
  const raw: unknown = await c.req.json().catch(() => null);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Walidacja wejścia (ręczna — zod nie jest w tym repo używany w trasach CRUD)
// ---------------------------------------------------------------------------

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * Pole tekstowe opisu w patchu: `undefined` = bez zmian (`fallback`), `null`
 * = wyczyść, string = nowa wartość. Cokolwiek innego (`123`, `{}`) to błąd
 * klienta — `str()` robiło z tego po cichu `""` i kasowało treść wzorca.
 */
function patchText(v: unknown, label: string, fallback: string): string {
  if (v === undefined) return fallback;
  if (v === null) return "";
  if (typeof v !== "string") throw new ApiError(400, `${label} musi być tekstem`);
  return v.trim();
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function optDate(v: unknown, label: string): string | null {
  const s = str(v);
  if (!s) return null;
  if (!ISO_DATE_RE.test(s)) throw new ApiError(400, `${label}: oczekiwano daty RRRR-MM-DD`);
  // O10: „2026-13-45” i „2026-02-31” pasują do wzorca, a nie są datami — round-trip przez UTC.
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s)
    throw new ApiError(400, `${label}: ${s} nie jest poprawną datą`);
  return s;
}

/** Liczba ≥ 0; pusto = `fallback`. Przecinek dziesiętny dozwolony. */
function num(v: unknown, label: string, fallback: number | null = null): number | null {
  if (v === undefined || v === null || v === "") return fallback;
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ApiError(400, `${label} musi być liczbą nieujemną`);
  return round2(n);
}

/**
 * Kwota (cena, koszt, nadpisanie ceny w pakiecie) — `num()` + R6: string „1.500” (kropka + dokładnie trzy
 * cyfry, bez przecinka) to 400 „niejednoznaczne — wpisz 1500 albo 1,50”, a nie cicha 1,5 zł
 * (`ambiguousAmountError`, src/lib/money.ts). Liczby JSON i pozostałe zapisy bez zmian.
 */
function amountNum(v: unknown, label: string, fallback: number | null = null): number | null {
  const ambiguous = ambiguousAmountError(v, label);
  if (ambiguous) throw new ApiError(400, ambiguous);
  return num(v, label, fallback);
}

/**
 * Liczba o precyzji WIĘKSZEJ niż grosze — ilości i mnożniki pakietu.
 *
 * `num()` zaokrągla do dwóch miejsc, bo służy kwotom. Dla mnożnika pakietu to
 * błąd kosztujący pieniądze: „jeden rejestrator na każde 8 kamer" to 0,125,
 * a po zaokrągleniu do 0,13 osiem kamer wymagałoby już dwóch rejestratorów.
 */
function qtyNum(v: unknown, label: string, fallback: number | null = null): number | null {
  if (v === undefined || v === null || v === "") return fallback;
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ApiError(400, `${label} musi być liczbą nieujemną`);
  return Math.round(n * 1e6) / 1e6;
}

function pct(v: unknown, label: string, fallback = 0): number {
  const n = num(v, label, fallback);
  if (n === null) return fallback;
  if (n > 100) throw new ApiError(400, `${label} nie może przekraczać 100%`);
  return n;
}

function optId(v: unknown, label: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ApiError(400, `Nieprawidłowy ${label}`);
  return n;
}

function requireId(raw: string | undefined, label: string): number {
  // Ściśle same cyfry: `Number("731.0")`/`0x2db`/`731e0`/`+731` dawały to samo id,
  // a middleware zasięgu ofert (regex \d+) ich nie rozpoznawał — obejście „tylko swoje”.
  if (!raw || !/^[0-9]+$/.test(raw)) throw new ApiError(400, `Nieprawidłowy ${label}`);
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new ApiError(400, `Nieprawidłowy ${label}`);
  return n;
}

function oneOf<T extends string>(
  v: unknown,
  allowed: readonly T[],
  fallback: T
): T {
  const s = str(v);
  return (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
}

// ---------------------------------------------------------------------------
// Numeracja: OF/RRRR/MM/NNN, wersje z sufiksem „-wN"
// ---------------------------------------------------------------------------

/**
 * Kolejny numer oferty w miesiącu. Wzorzec 1:1 z `nextQuoteNumberSync`
 * (src/routes/quotes.ts): alokacja numeru i insert MUSZĄ być w jednej
 * transakcji, inaczej równoległe zapisy kolidują na UNIQUE(number).
 *
 * Numery wersji („…-w2") są przy porównaniu odcinane, żeby wersja oferty
 * nie zajmowała kolejnego numeru w miesiącu.
 */
export function nextOfferNumberSync(tx: Tx, date: string): string {
  const prefix = `OF/${date.slice(0, 4)}/${date.slice(5, 7)}/`;
  const existing = tx
    .select({ number: schema.offers.number })
    .from(schema.offers)
    .where(like(schema.offers.number, `${prefix}%`))
    .all();
  let maxSeq = existing.reduce((max, r) => {
    const tail = r.number.slice(prefix.length).split("-")[0];
    const n = parseInt(tail);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  /*
   * O11: numer NIE wraca po usunięciu szkicu. Numery wydane kiedykolwiek widać
   * w dzienniku („Utworzono ofertę OF/…”, „Usunięto ofertę OF/…”), więc licznik
   * bierze maksimum także stamtąd — bez nowej tabeli licznika (migracja).
   */
  /*
   * R6 (retest 2026-11-28): numer bierzemy WYŁĄCZNIE z wpisów numeracji — początek
   * `summary` „Utworzono ofertę / Usunięto ofertę / Utworzono wersję <numer>” oraz
   * zmiana pola `number` (O11). Wcześniej regex szedł po całym tekście, więc nazwa
   * pozycji „Zgodnie z OF/2026/07/950” podbijała licznik do 951.
   * Prefiks to „OF/RRRR/MM/” — same cyfry i ukośniki, bez znaków specjalnych regexu.
   */
  const headRe = new RegExp(`^(?:Utworzono ofertę|Usunięto ofertę|Utworzono wersję) ${prefix}(\\d+)(?:-w\\d+)?(?:\\s|$)`);
  const numRe = new RegExp(`^${prefix}(\\d+)(?:-w\\d+)?$`);
  const bump = (m: RegExpExecArray | null) => {
    const n = m ? parseInt(m[1]) : NaN;
    if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
  };
  const logged = tx.all<{ summary: string | null; field: string | null; oldValue: string | null; newValue: string | null }>(
    sql`select summary, field, old_value as oldValue, new_value as newValue from activity_log
        where entity_type = 'offer'
          and (summary like ${"Utworzono ofertę " + prefix + "%"}
            or summary like ${"Usunięto ofertę " + prefix + "%"}
            or summary like ${"Utworzono wersję " + prefix + "%"}
            or field = 'number')`
  );
  for (const r of logged) {
    if (r.field === "number") {
      bump(numRe.exec(r.oldValue ?? ""));
      bump(numRe.exec(r.newValue ?? ""));
    } else {
      bump(headRe.exec(r.summary ?? ""));
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, "0")}`;
}

/**
 * Dokleja do świeżej oferty wszystkie aktywne opisy z flagą „domyślny".
 *
 * Treść KOPIUJEMY, tak samo jak przy ręcznym dołożeniu opisu — późniejsza
 * poprawka wzorca nie ma prawa ruszyć dokumentu, który już powstał.
 */
export function attachDefaultTextsSync(tx: Tx, offerId: number) {
  const defaults = tx
    .select()
    .from(schema.offerTexts)
    .where(and(eq(schema.offerTexts.active, true), eq(schema.offerTexts.isDefault, true)))
    .orderBy(asc(schema.offerTexts.position), asc(schema.offerTexts.name))
    .all();
  defaults.forEach((t, i) => {
    tx.insert(schema.offerTextBlocks)
      .values({ offerId, textId: t.id, title: t.title, body: t.body, position: i + 1 })
      .run();
  });
}

/** Numer kolejnej wersji: OF/2026/08/001 → OF/2026/08/001-w2. */
function versionNumber(baseNumber: string, version: number): string {
  return `${familyBase(baseNumber)}-w${version}`;
}

// ---------------------------------------------------------------------------
// Ceny ze źródeł (magazyn, usługi)
// ---------------------------------------------------------------------------

/**
 * Buduje `PriceSource` z aktualnych kartotek. Ładujemy komplet za jednym razem:
 * katalogi są małe (setki pozycji), a pakiet i tak sięga po wiele indeksów naraz.
 */
export function priceSourceSync(
  dbx: DbOrTx,
  markupPct: number
): PriceSource & {
  /** Wiek ceny w kartotece towaru; poza `PriceSource`, bo pakietom niepotrzebny. */
  priceUpdatedAt: (
    source: OfferItemSource,
    refId: number | null
  ) => string | null;
} {
  const items = dbx.select().from(schema.warehouseItems).all();
  const svcs = dbx.select().from(schema.services).all();
  const byItem = new Map(items.map((i) => [i.id, i]));
  const bySvc = new Map(svcs.map((s) => [s.id, s]));

  return {
    cost: (source, id) => {
      if (id === null) return null;
      if (source === "warehouse") return byItem.get(id)?.purchasePrice ?? null;
      if (source === "service") return bySvc.get(id)?.cost ?? null;
      return null;
    },
    price: (source, id) => {
      if (id === null) return null;
      if (source === "warehouse") {
        const it = byItem.get(id);
        return it ? effectiveSalePrice(it, markupPct) : null;
      }
      if (source === "service") return bySvc.get(id)?.price ?? null;
      return null;
    },
    label: (source, id) => {
      if (id === null) return null;
      if (source === "warehouse") {
        const it = byItem.get(id);
        return it ? { name: it.name, unit: it.unit } : null;
      }
      if (source === "service") {
        const s = bySvc.get(id);
        return s ? { name: s.name, unit: s.unit } : null;
      }
      return null;
    },
    priceUpdatedAt: (source, id) => {
      if (id === null) return null;
      if (source === "warehouse") return byItem.get(id)?.priceUpdatedAt ?? null;
      if (source === "service") return bySvc.get(id)?.priceUpdatedAt ?? null;
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// Zamrożenie i status wyliczany
// ---------------------------------------------------------------------------

/** Statusy, w których treści oferty nie wolno już zmieniać. */
const FROZEN_STATUSES: OfferStatus[] = ["sent", "accepted", "rejected"];

function assertEditable(offer: Offer, dbx: DbOrTx = db, opts: { allowTrashedLead?: boolean } = {}) {
  if (FROZEN_STATUSES.includes(offer.status)) {
    throw new ApiError(
      409,
      `Oferta ${offer.number} jest zamknięta (${offer.status}) — utwórz nową wersję zamiast ją zmieniać`
    );
  }
  if (!opts.allowTrashedLead) assertLeadNotTrashed(dbx, offer);
}

/** Kod błędu: oferta szansy, która leży w koszu (O6). */
const LEAD_IN_TRASH = "LEAD_IN_TRASH";

/** Komunikat dla oferty szansy z kosza — jeden tekst dla blokady zmian i akceptacji. */
function trashedLeadMessage(leadId: number): string {
  return `Szansa #${leadId} jest w koszu — przywróć ją, żeby zmieniać, wysyłać albo akceptować jej oferty`;
}

/**
 * O6 (bughunt 2026-11-28): oferta szansy przeniesionej do kosza jest TYLKO DO ODCZYTU.
 * Wcześniej dało się ją edytować, wysłać i zaakceptować w zakładce Oferty — powstawało
 * zlecenie bez `lead_id`, o którym szansa po przywróceniu nie wiedziała.
 */
function assertLeadNotTrashed(dbx: DbOrTx, offer: Pick<Offer, "leadId">) {
  if (offer.leadId == null) return;
  const lead = dbx
    .select({ deletedAt: schema.leads.deletedAt })
    .from(schema.leads)
    .where(eq(schema.leads.id, offer.leadId))
    .get();
  if (lead?.deletedAt) throw new GateError(409, trashedLeadMessage(offer.leadId), { code: LEAD_IN_TRASH });
}

// ---------------------------------------------------------------------------
// Rodzina wersji (O1/O5/O16, bughunt 2026-11-28)
// ---------------------------------------------------------------------------

/**
 * RODZINA = numer bazowy `OF/RRRR/MM/NNN` i wszystkie jego `-wN`. Liczymy ją po
 * NUMERZE, nie po `parent_id`: usunięcie szkicu-korzenia zeruje `parent_id` wersji
 * (`ON DELETE SET NULL`), a numer zostaje — po `parent_id` wersja „osierocona”
 * zaczynała nową rodzinę i dostawała zajęty numer (O5, 500 na UNIQUE).
 */
function familyBase(number: string): string {
  // H1 (retest 2026-11-28): tylko KOŃCOWY sufiks wersji „-w<cyfry>”. `split("-w")` cięło
  // też numer niestandardowy („OF/2026/11/123-wawa” → rodzina „…/123”), więc jego wersja
  // oznaczała niezwiązaną ofertę „…/123” jako zastąpioną.
  return number.replace(/-w\d+$/, "");
}

type FamilyRow = Pick<Offer, "id" | "number" | "version" | "status" | "orderId">;

function familyRowsSync(dbx: DbOrTx, number: string): FamilyRow[] {
  const base = familyBase(number);
  return dbx
    .select({
      id: schema.offers.id,
      number: schema.offers.number,
      version: schema.offers.version,
      status: schema.offers.status,
      orderId: schema.offers.orderId,
    })
    .from(schema.offers)
    .where(or(eq(schema.offers.number, base), like(schema.offers.number, `${base}-w%`)))
    .all()
    // `LIKE base-w%` łapie też np. „…/001-wx” — zostawiamy tylko liczbowe sufiksy.
    .filter((o) => o.number === base || /^-w\d+$/.test(o.number.slice(base.length)));
}

/** Numer wersji z numeru dokumentu: „…/001” → 1, „…/001-w3” → 3. */
function versionOfNumber(number: string): number {
  const m = /-w(\d+)$/.exec(number);
  return m ? Number(m[1]) : 1;
}

/**
 * ZASTĄPIONA (O1; definicja po retescie R3/R4, 2026-11-28): wysłana wersja, dla której
 * w rodzinie istnieje NOWSZA wersja w stanie „wysłana” albo „zaakceptowana” — czyli
 * dokument, który klient faktycznie dostał. Sam SZKIC nowszej wersji niczego nie
 * zastępuje (handlowiec szykuje poprawki, a klient dalej czyta i może przyjąć wysłaną
 * w1); nowsza wersja ODRZUCONA też nie (klient odrzucił poprawkę — w1 wraca do gry).
 * Ochronę przed drugim zleceniem daje `OFFER_FAMILY_ACCEPTED` (jedna akceptacja
 * w rodzinie) i O16 (najwyżej jeden szkic w rodzinie).
 * Stan WYLICZANY, nie zapisywany: kolumna `status` ma zamknięty słownik w schemacie,
 * a migracji tu nie robimy. Zaakceptowana i odrzucona nigdy nie są „zastąpione”.
 */
function supersededByOf(
  offer: Pick<Offer, "id" | "status" | "number">,
  family: FamilyRow[]
): { id: number; number: string } | null {
  if (offer.status !== "sent") return null;
  const mine = versionOfNumber(offer.number);
  let newest: FamilyRow | null = null;
  for (const o of family) {
    if (o.id === offer.id) continue;
    if (o.status !== "sent" && o.status !== "accepted") continue;
    const v = versionOfNumber(o.number);
    if (v > mine && (!newest || v > versionOfNumber(newest.number))) newest = o;
  }
  return newest ? { id: newest.id, number: newest.number } : null;
}

/** „Zastąpiona przez …” dla jednej oferty (karta szansy, arkusz wygranej — src/routes/leads.ts). */
export function offerSupersededBySync(
  dbx: DbOrTx,
  offer: Pick<Offer, "id" | "status" | "number">
): { id: number; number: string } | null {
  if (offer.status !== "sent") return null;
  return supersededByOf(offer, familyRowsSync(dbx, offer.number));
}

/**
 * Zaakceptowana wersja w rodzinie (inna niż ta oferta) — dla szkicu/aneksu, który powstał
 * obok akceptacji: da się go wysłać jako korektę dokumentu, ale nie zaakceptować (drugie
 * zlecenie). Front pokazuje to jako baner w edytorze.
 */
function familyAcceptedOf(
  offer: Pick<Offer, "id" | "status">,
  family: FamilyRow[]
): { id: number; number: string } | null {
  if (offer.status === "accepted") return null;
  const a = family.find((o) => o.id !== offer.id && o.status === "accepted");
  return a ? { id: a.id, number: a.number } : null;
}

/** Status wyliczany na zewnątrz: słownik bazy + „zastąpiona” (O1). */
export type OfferStatusEffective = OfferStatus | "superseded";

/**
 * Status pokazywany na zewnątrz. „expired" WYLICZAMY z `validUntil`, zamiast
 * zapisywać zadaniem w tle: pole i tak trzeba przeczytać, a cron dokładałby
 * ruchomą część, która potrafi nie działać niezauważenie. „superseded” (O1)
 * wygrywa z „expired” — mówi więcej (jest nowszy dokument).
 */
function effectiveStatus(
  offer: Pick<Offer, "status" | "validUntil">,
  today: string,
  supersededBy: { id: number } | null = null
): OfferStatusEffective {
  if (offer.status !== "sent") return offer.status;
  if (supersededBy) return "superseded";
  if (offer.validUntil && offer.validUntil < today) return "expired";
  return offer.status;
}

/**
 * Blokady akceptacji wynikające z rodziny wersji (O1) — jedno źródło dla
 * `POST /:id/accept`, wygranej z karty szansy (`acceptOfferWithOrderSync`)
 * i pola `acceptBlocker`. Wołane W TRANSAKCJI akceptacji: better-sqlite3 wykonuje
 * transakcję synchronicznie, więc dwa równoczesne żądania nie przeplotą się
 * między sprawdzeniem a zapisem.
 */
function familyAcceptBlocker(dbx: DbOrTx, offer: Pick<Offer, "id" | "status" | "number">): GateError | null {
  const family = familyRowsSync(dbx, offer.number);
  const accepted = family.find((o) => o.id !== offer.id && o.status === "accepted");
  if (accepted) {
    return new GateError(
      409,
      `W tej rodzinie wersji oferta ${accepted.number} jest już zaakceptowana (zlecenie założone) — druga akceptacja założyłaby drugie zlecenie. Otwórz zaakceptowaną wersję; tę możesz wysłać klientowi najwyżej jako korektę`,
      { code: "OFFER_FAMILY_ACCEPTED", acceptedNumber: accepted.number }
    );
  }
  const sup = supersededByOf(offer, family);
  if (sup) {
    return new GateError(
      409,
      `Oferta ${offer.number} została zastąpiona nowszą wersją ${sup.number}, wysłaną do klienta — akceptuje się najnowszą wersję: otwórz ${sup.number} i zaakceptuj ją tam`,
      { code: "OFFER_SUPERSEDED", supersededBy: sup }
    );
  }
  return null;
}

/**
 * R1 (retest 2026-11-28): ta sama blokada rodziny dla KAŻDEJ drogi do akceptacji —
 * zakładka Ofert, wygrana z karty szansy (zlecenie i odnowienie bez zlecenia).
 */
export function assertOfferFamilyAcceptableSync(dbx: DbOrTx, offer: Pick<Offer, "id" | "status" | "number">): void {
  const e = familyAcceptBlocker(dbx, offer);
  if (e) throw e;
}

/** Dzisiejsza data w strefie aplikacji (Europe/Warsaw), nie w strefie serwera (O11). */
function todayISO(): string {
  return zonedToday();
}

/** Data ISO przesunięta o `days` dni (arytmetyka w UTC, bez stref). */
function addDaysISO(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Liczba dni między datami ISO (b − a). */
function daysBetweenISO(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Ukrywanie kosztów
// ---------------------------------------------------------------------------

/** Czy użytkownik może oglądać koszty i marżę na ofertach. */
function canSeeCosts(c: Context): boolean {
  const user = getUser(c);
  return !!user && canView(user, "technical/oferty-koszty");
}

/** Pola kosztowe — jedna lista z src/lib/offer-costs.ts (wspólna z kartą szansy). */
const COST_FIELDS = OFFER_COST_FIELDS;

/**
 * Usuwa pola kosztowe z gotowej odpowiedzi.
 *
 * `API_TAB_MAP` działa na prefiksach tras, więc nie zasłoni pojedynczych pól —
 * robimy to tutaj, na krawędzi. Czyścimy REKURENCYJNIE, bo koszty siedzą
 * i w podsumowaniu oferty, i na każdej pozycji.
 */
function redactCosts<T>(payload: T): T {
  if (Array.isArray(payload)) return payload.map((v) => redactCosts(v)) as unknown as T;
  if (payload && typeof payload === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if ((COST_FIELDS as readonly string[]).includes(k)) continue;
      out[k] = redactCosts(v);
    }
    return out as T;
  }
  return payload;
}

/** Zwraca dane, przycinając koszty, gdy użytkownik nie ma do nich prawa. */
function respond<T>(c: Context, data: T, message?: string, status = 200) {
  const payload = canSeeCosts(c) ? data : redactCosts(data);
  return c.json({ success: true, data: payload, ...(message ? { message } : {}) }, status as 200);
}

/**
 * `respond` + `warnings: string[]` (R7: ilości z pakietu zaokrąglone w górę). Przy
 * ostrzeżeniach `message` je powtarza, żeby klient bez obsługi pola też je zobaczył.
 */
function respondWithWarnings<T>(c: Context, data: T, message: string, warnings: string[], status = 200) {
  const payload = canSeeCosts(c) ? data : redactCosts(data);
  return c.json(
    { success: true, data: payload, message: warnings.length ? `${message}. ${warnings.join(" ")}` : message, warnings },
    status as 200
  );
}

// ---------------------------------------------------------------------------
// Odczyt oferty z policzonymi sumami
// ---------------------------------------------------------------------------

export interface OfferDetail {
  offer: Omit<Offer, "status"> & {
    status: OfferStatusEffective;
    /** O1: najnowsza wersja rodziny, która zastąpiła tę (tylko dla wysłanej). */
    supersededBy: { id: number; number: string } | null;
    /**
     * R3 (retest 2026-11-28): zaakceptowana INNA wersja tej rodziny — szkic/aneks obok
     * akceptacji da się wysłać jako korektę dokumentu, ale nie zaakceptować.
     */
    familyAccepted: { id: number; number: string } | null;
    /** R5 (retest 2026-11-28): szansa oferty leży w koszu — oferta tylko do odczytu (O6). */
    leadInTrash: boolean;
    /** O9: dane sprzedawcy z chwili wysłania; null = brak migawki (szkic, stara oferta). */
    sellerSnapshot: Omit<SellerSnapshot, "salesCommissionPct"> | null;
    leaseMonthsEffective: number | null;
    /** Handlowiec prowadzący, a bez niego autor dokumentu — nazwa na wydruk. */
    preparedBy: string | null;
    /** To samo dla klienta: null zamiast loginu, gdy nie ma nazwy do pokazania. */
    preparedByPublic: string | null;
    /** Tytuł powiązanej szansy — etykieta do pickera i linku w edytorze. */
    leadTitle: string | null;
    /**
     * Etap tej szansy. Po akceptacji oferty front podpowiada „Oznacz szansę jako
     * wygraną” — ale tylko wtedy, gdy nikt jeszcze tego nie zrobił, więc etap
     * musi przyjść razem z dokumentem.
     */
    leadStage: LeadStage | null;
    /**
     * Czemu akceptacja NIE założy zlecenia (prospekt bez klienta, szansa bez obiektu,
     * szansa z istniejącym zleceniem) — ten sam komunikat, co 400/409 z `POST /:id/accept`,
     * żeby UI mogło go pokazać zamiast przycisku, zanim ktoś kliknie. null = brak blokady.
     */
    acceptBlocker: string | null;
  };
  sections: OfferSection[];
  items: (OfferItem & {
    /** O14: cena jednostkowa po rabacie pozycji, w groszach — z niej `lineTotal`. */
    effectiveUnitPrice: number;
    lineTotal: number;
    lineCost: number | null;
    /** Stan magazynowy towaru (suma po magazynach) — null dla pozycji nietowarowych. */
    stock: number | null;
    /** Aktualna cena w kartotece, gdy odjechała od migawki na ofercie. */
    priceDrift: number | null;
    /**
     * Kiedy w kartotece (towaru albo usługi) ostatnio zmieniła się cena —
     * sygnał, że pozycja jest wyceniona ze starego cennika, nawet gdy
     * `priceDrift` jest pusty (cena w kartotece też mogła nie być od dawna
     * potwierdzana). null dla pozycji wpisanych ręcznie, bez źródła.
     */
    priceUpdatedAt: string | null;
  })[];
  /** Opisy handlowe wklejone na ten dokument — patrz `offer_text_blocks`. */
  texts: OfferTextBlock[];
  totals: OfferTotals;
}

/** Dane sprzedawcy na dokument: spółka, „Wykonanie oferty”, stawka prowizji. */
export interface SellerSnapshot {
  company: {
    name: string;
    fullName: string | null;
    nip: string | null;
    regon: string | null;
    krs: string | null;
    address: string | null;
    postalCode: string | null;
    city: string | null;
  } | null;
  preparedBy: string | null;
  preparedByPublic: string | null;
  salesCommissionPct: number | null;
}

/** Bieżące dane sprzedawcy z kartotek (spółka, handlowiec, autor). */
function sellerInfoSync(dbx: DbOrTx, offer: Pick<Offer, "salespersonId" | "createdBy" | "companyId">): SellerSnapshot {
  /*
   * Stawka prowizji jest w kartotece handlowca, nie na ofercie — bierzemy ją
   * przy odczycie, żeby zmiana stawki od razu przeliczała otwarte dokumenty
   * (tak samo jak narzut magazynowy przelicza ceny).
   */
  const salesperson =
    offer.salespersonId === null
      ? null
      : dbx
          .select()
          .from(schema.salespeople)
          .where(eq(schema.salespeople.id, offer.salespersonId))
          .all()[0] ?? null;
  const salesCommissionPct = salesperson?.commissionRate ?? null;

  /*
   * KTO WYKONAŁ OFERTĘ — nazwa, nie identyfikator, bo idzie na dokument (także
   * ten dla klienta). Pierwszy jest handlowiec prowadzący; gdy oferta nie ma
   * przypisanego handlowca, zostaje autor dokumentu. `created_by` trzyma LOGIN
   * z sesji, więc rozwiązujemy go na nazwę użytkownika — a gdy konta już nie ma,
   * zostawiamy login (lepszy ślad niż kreska), tak samo jak na liście ofert.
   */
  const authorName = offer.createdBy
    ? dbx
        .select({ email: schema.users.email, displayName: schema.users.displayName })
        .from(schema.users)
        .all()
        .find((u) => u.email.toLowerCase() === offer.createdBy!.toLowerCase())
        ?.displayName || null
    : null;
  const authorLabel = authorName || offer.createdBy || null;
  const salespersonName = salesperson
    ? `${salesperson.firstName} ${salesperson.lastName}`.trim()
    : null;
  const preparedBy = salespersonName ?? authorLabel;
  // Wariant na dokument dla KLIENTA: bez zapasowego loginu. Gdy konto autora
  // zniknęło, a handlowca nie ma, lepiej pominąć linię niż pokazać e-mail
  // z sesji — na zewnątrz to nie jest „ślad", tylko wyciek.
  const preparedByPublic = salespersonName ?? authorName;
  const company = offer.companyId
    ? dbx.select().from(schema.companies).where(eq(schema.companies.id, offer.companyId)).get()
    : undefined;
  return {
    company: company
      ? {
          name: company.name,
          fullName: company.fullName,
          nip: company.nip,
          regon: company.regon,
          krs: company.krs,
          address: company.address,
          postalCode: company.postalCode,
          city: company.city,
        }
      : null,
    preparedBy,
    preparedByPublic,
    salesCommissionPct,
  };
}

/** Pole dziennika, w którym trzymamy migawkę sprzedawcy (bez migracji — `activity_log`). */
const SELLER_SNAPSHOT_FIELD = "seller_snapshot";
/**
 * R2 (retest 2026-11-28): osobna encja dziennika dla migawki. Żadna trasa czytająca
 * `activity_log` (historia obiektu, szansy, wydarzenia, feed kalendarza, Kadry) nie
 * wystawia tego typu, a wpis nie ma `objectId` — więc stawka prowizji (pole kosztowe)
 * nie wycieka przez historię obiektu. Czyta go wyłącznie `readSellerSnapshotSync`.
 */
const SELLER_SNAPSHOT_ENTITY = "offer_snapshot";

/**
 * O9: zapis migawki przy wysyłce. Trzymamy ją w `activity_log` (JSON w `new_value`),
 * bo nowa kolumna wymaga migracji — docelowo kolumna `offers.seller_snapshot`
 * (patrz docs/BUGHUNT-2026-11-28-OFERTY.md, „Naprawy — backend”). Stawka prowizji
 * zostaje w migawce: prowizja wysłanej oferty (widok wewnętrzny z kluczem kosztów)
 * liczy się stawką z chwili wysłania — ale wpis jest niewidoczny dla tras dziennika (R2).
 */
function writeSellerSnapshotSync(tx: Tx, offer: Offer, user: ReturnType<typeof getUser> | null) {
  logActivity(tx, {
    entityType: SELLER_SNAPSHOT_ENTITY,
    entityId: offer.id,
    objectId: null,
    user,
    action: "updated",
    field: SELLER_SNAPSHOT_FIELD,
    newValue: JSON.stringify(sellerInfoSync(tx, offer)),
    summary: `Zapisano dane sprzedawcy na wysłanej ofercie ${offer.number}`,
  });
}

function readSellerSnapshotSync(dbx: DbOrTx, offerId: number): SellerSnapshot | null {
  const row = dbx
    .select({ v: schema.activityLog.newValue })
    .from(schema.activityLog)
    .where(
      and(
        // Wpisy sprzed R2 (entity „offer”) istnieją tylko w kopiach testowych — czytamy oba.
        inArray(schema.activityLog.entityType, [SELLER_SNAPSHOT_ENTITY, "offer"]),
        eq(schema.activityLog.entityId, offerId),
        eq(schema.activityLog.field, SELLER_SNAPSHOT_FIELD)
      )
    )
    .orderBy(desc(schema.activityLog.id))
    .limit(1)
    .get();
  if (!row?.v) return null;
  try {
    const parsed = JSON.parse(row.v) as SellerSnapshot;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function loadOfferSync(dbx: DbOrTx, id: number): OfferDetail {
  const offer = dbx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
  if (!offer) throw new ApiError(404, "Nie znaleziono oferty");

  const sections = dbx
    .select()
    .from(schema.offerSections)
    .where(eq(schema.offerSections.offerId, id))
    .orderBy(asc(schema.offerSections.position), asc(schema.offerSections.id))
    .all();

  const items = dbx
    .select()
    .from(schema.offerItems)
    .where(eq(schema.offerItems.offerId, id))
    .orderBy(asc(schema.offerItems.position), asc(schema.offerItems.id))
    .all();

  const texts = dbx
    .select()
    .from(schema.offerTextBlocks)
    .where(eq(schema.offerTextBlocks.offerId, id))
    .orderBy(asc(schema.offerTextBlocks.position), asc(schema.offerTextBlocks.id))
    .all();

  const { values } = getCompanyConfig();
  /*
   * O9: oferta wysłana/zamknięta bierze dane sprzedawcy z MIGAWKI z chwili wysłania
   * (spółka, „Wykonanie oferty”, stawka prowizji) — papier u klienta da się odtworzyć
   * także po zmianie adresu spółki albo handlowca. Oferty wysłane przed tą zmianą
   * migawki nie mają i czytają dane na żywo, jak dotąd.
   */
  const sellerSnapshot = FROZEN_STATUSES.includes(offer.status) ? readSellerSnapshotSync(dbx, offer.id) : null;
  const seller = sellerSnapshot ?? sellerInfoSync(dbx, offer);
  const { salesCommissionPct, preparedBy, preparedByPublic } = seller;
  const totals = computeOffer(
    offer,
    sections,
    items,
    values.minMarginPct,
    salesCommissionPct
  );

  // Stany magazynowe i rozjazd cen — wyłącznie dla pozycji towarowych.
  const warehouseIds = items
    .map((i) => i.warehouseItemId)
    .filter((v): v is number => v !== null);
  const stockByItem = new Map<number, number>();
  if (warehouseIds.length) {
    const rows = dbx
      .select()
      .from(schema.warehouseStock)
      .where(inArray(schema.warehouseStock.itemId, warehouseIds))
      .all();
    for (const r of rows) {
      stockByItem.set(r.itemId, (stockByItem.get(r.itemId) ?? 0) + r.quantity);
    }
  }
  const source = priceSourceSync(dbx, values.warehouseMarkup);

  const family = familyRowsSync(dbx, offer.number);
  const supersededBy = supersededByOf(offer, family);
  const familyAccepted = familyAcceptedOf(offer, family);

  // Szansa stojąca za ofertą — tytuł na etykietę pickera, etap na podpowiedź
  // „oznacz jako wygraną" po akceptacji.
  const leadRow =
    offer.leadId == null
      ? null
      : dbx
          .select({ title: schema.leads.title, stage: schema.leads.stage, deletedAt: schema.leads.deletedAt })
          .from(schema.leads)
          .where(eq(schema.leads.id, offer.leadId))
          .all()[0] ?? null;

  return {
    offer: {
      ...offer,
      status: effectiveStatus(offer, todayISO(), supersededBy),
      supersededBy,
      familyAccepted,
      leadInTrash: !!leadRow?.deletedAt,
      // O9: migawka sprzedawcy bez stawki prowizji (ta jest liczbą wewnętrzną).
      sellerSnapshot: sellerSnapshot
        ? { company: sellerSnapshot.company, preparedBy: sellerSnapshot.preparedBy, preparedByPublic: sellerSnapshot.preparedByPublic }
        : null,
      leaseMonthsEffective:
        offer.leaseMode === "y1" ? 12 : offer.leaseMode === "y2" ? 24 : offer.leaseMonths,
      preparedBy,
      preparedByPublic,
      leadTitle: leadRow?.title ?? null,
      leadStage: leadRow?.stage ?? null,
      acceptBlocker: offerAcceptRefsSync(dbx, offer).blocker?.message ?? null,
    },
    sections,
    items: items.map((it) => {
      const refId = it.source === "warehouse" ? it.warehouseItemId : it.serviceId;
      const current = source.price(it.source, refId);
      return {
        ...it,
        // O14: jedna formuła z offer-calc — cena po rabacie w groszach × ilość.
        effectiveUnitPrice: effectiveUnitPrice(it),
        lineTotal: lineTotal(it),
        lineCost: it.unitCost === null ? null : round2(it.qty * it.unitCost),
        stock: it.warehouseItemId !== null ? stockByItem.get(it.warehouseItemId) ?? 0 : null,
        priceDrift:
          current !== null && Math.abs(current - it.unitPrice) > 0.005 ? current : null,
        priceUpdatedAt: source.priceUpdatedAt(it.source, refId),
      };
    }),
    texts,
    totals,
  };
}

// ---------------------------------------------------------------------------
// PAKIETY — montowane PRZED `/:id`, bo „packages" pasowałoby do parametru
// ---------------------------------------------------------------------------

interface PackageItemInput {
  source: OfferItemSource;
  warehouseItemId: number | null;
  serviceId: number | null;
  name: string;
  unit: string;
  kind: OfferItemKind;
  billing: OfferItemBilling;
  qtyBase: number;
  qtyPerParam: number;
  paramKey: string | null;
  qtyRound: OfferQtyRounding;
  slot: string | null;
  paramMin: number | null;
  paramMax: number | null;
  unitPriceOverride: number | null;
}

/**
 * `legacyKeys` — kombinacje rodzaj×rozliczenie pozycji, które pakiet MIAŁ przed
 * zapisem (PUT podmienia pozycje w całości). Taka pozycja przechodzi bez zmian
 * mimo reguły „rozliczenie wynika z rodzaju” — dane sprzed reguły nie blokują
 * zapisu nazwy pakietu; edytor pokazuje przy nich „nietypowe rozliczenie”.
 */
function parsePackageItems(raw: unknown, legacyKeys?: Set<string>): PackageItemInput[] {
  if (!Array.isArray(raw)) return [];
  const parsed = raw.map((entry, i) => {
    if (typeof entry !== "object" || entry === null)
      throw new ApiError(400, `Pozycja ${i + 1}: oczekiwano obiektu`);
    const e = entry as Record<string, unknown>;
    const source = oneOf(e.source, OFFER_ITEM_SOURCES, "manual");
    const warehouseItemId = source === "warehouse" ? optId(e.warehouseItemId, "towar") : null;
    const serviceId = source === "service" ? optId(e.serviceId, "identyfikator usługi") : null;
    if (source === "warehouse" && warehouseItemId === null)
      throw new ApiError(400, `Pozycja ${i + 1}: wskaż towar z magazynu`);
    if (source === "service" && serviceId === null)
      throw new ApiError(400, `Pozycja ${i + 1}: wskaż usługę`);

    const name = str(e.name);
    if (source === "manual" && !name)
      throw new ApiError(400, `Pozycja ${i + 1}: pozycja ręczna musi mieć nazwę`);

    const slot = str(e.slot) || null;
    const paramMin = num(e.paramMin, `Pozycja ${i + 1}: początek zakresu`, null);
    const paramMax = num(e.paramMax, `Pozycja ${i + 1}: koniec zakresu`, null);
    // Zakres poza slotem nie miałby czego rozstrzygać — byłby drugim, cichym
    // mechanizmem warunkowania pozycji obok slotów. Pozycja warunkowa bez
    // alternatyw to slot z jednym wariantem i tak się ją zapisuje.
    if (!slot && (paramMin !== null || paramMax !== null))
      throw new ApiError(
        400,
        `Pozycja ${i + 1}: zakres działa tylko w slocie — nazwij slot albo wyczyść zakres`
      );
    if (paramMin !== null && paramMax !== null && paramMin > paramMax)
      throw new ApiError(
        400,
        `Pozycja ${i + 1}: zakres od ${paramMin} do ${paramMax} jest pusty — ta pozycja nigdy by nie weszła`
      );

    // Rozliczenie wynika z rodzaju (docs/PAKIETY-ROZLICZENIE-2026-11-30.md):
    // pominięte → narzucone przez rodzaj; sprzeczne → 400 (chyba że to pozycja sprzed reguły).
    const kind = oneOf(e.kind, OFFER_ITEM_KINDS, "material");
    const billing =
      e.billing === undefined || e.billing === null || e.billing === ""
        ? forcedBilling(kind) ?? "one_time"
        : oneOf(e.billing, OFFER_ITEM_BILLINGS, "one_time");
    const ruleErr = billingRuleError(kind, billing, `Pozycja ${i + 1}${name ? ` („${name}”)` : ""}: `);
    if (ruleErr && !legacyKeys?.has(packageItemLegacyKey({ source, warehouseItemId, serviceId, name, kind, billing })))
      throw new ApiError(400, ruleErr);

    return {
      source,
      warehouseItemId,
      serviceId,
      name,
      unit: str(e.unit) || "szt",
      kind,
      billing,
      qtyBase: qtyNum(e.qtyBase, `Pozycja ${i + 1}: ilość stała`, 0) ?? 0,
      qtyPerParam: qtyNum(e.qtyPerParam, `Pozycja ${i + 1}: mnożnik parametru`, 0) ?? 0,
      paramKey: str(e.paramKey) || null,
      qtyRound: oneOf(e.qtyRound, OFFER_QTY_ROUNDINGS, "none"),
      slot,
      paramMin,
      paramMax,
      unitPriceOverride: amountNum(e.unitPriceOverride, `Pozycja ${i + 1}: cena`, null),
    };
  });
  assertSlotRangesSane(parsed);
  return parsed;
}

/**
 * Sprawdza SLOTY pakietu: w jednej grupie wariantów zakresy nie mogą na siebie
 * nachodzić.
 *
 * Przy nakładających się zakresach `pickSlotVariants` bierze pierwszy pasujący
 * wiersz, więc drugi wariant nie wszedłby NIGDY — i to bez śladu. Lepiej nie
 * przyjąć takiego pakietu, niż wydać ofertę z cicho pominiętym rejestratorem.
 *
 * Dziury w pokryciu przepuszczamy: „poniżej czterech kamer nie dajemy
 * rejestratora" to sensowny przepis. Ostrzega o nich edytor pakietu.
 */
function assertSlotRangesSane(items: PackageItemInput[]) {
  const bySlot = new Map<string, { idx: number; it: PackageItemInput }[]>();
  items.forEach((it, idx) => {
    if (!it.slot) return;
    const group = bySlot.get(it.slot) ?? [];
    group.push({ idx, it });
    bySlot.set(it.slot, group);
  });

  for (const [slot, group] of bySlot) {
    for (let a = 0; a < group.length; a++) {
      for (let b = a + 1; b < group.length; b++) {
        const x = group[a];
        const y = group[b];
        // Przedziały domknięte: rozłączne są tylko wtedy, gdy jeden kończy się
        // PRZED początkiem drugiego. NULL = strona otwarta, czyli ±nieskończoność.
        const disjoint =
          (x.it.paramMax !== null && y.it.paramMin !== null && x.it.paramMax < y.it.paramMin) ||
          (y.it.paramMax !== null && x.it.paramMin !== null && y.it.paramMax < x.it.paramMin);
        if (!disjoint)
          throw new ApiError(
            400,
            `Slot „${slot}": zakresy pozycji ${x.idx + 1} i ${y.idx + 1} nachodzą na siebie — ` +
              "przy tej samej liczbie pasowałyby oba warianty, a wejdzie tylko pierwszy"
          );
      }
    }
  }
}

function parsePackageHead(body: Record<string, unknown>): Partial<NewOfferPackage> {
  const name = str(body.name);
  if (!name) throw new ApiError(400, "Nazwa pakietu jest wymagana");

  const mode: OfferPackageMode = oneOf(body.mode, OFFER_PACKAGE_MODES, "parametric");

  // Definicja parametrów przechodzi przez JSON.stringify, żeby do bazy nie
  // trafił dowolny tekst podszywający się pod JSON.
  let params = "[]";
  if (mode === "parametric" && Array.isArray(body.params)) {
    const defs = body.params
      .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
      .map((p) => {
        const key = str(p.key);
        if (!key) throw new ApiError(400, "Parametr pakietu musi mieć klucz");
        return {
          key,
          label: str(p.label) || key,
          default: num(p.default, "Wartość domyślna parametru", 0) ?? 0,
          min: num(p.min, "Minimum parametru", 0) ?? 0,
          max: num(p.max, "Maksimum parametru", null) ?? undefined,
        };
      });
    params = JSON.stringify(defs);
  }

  return {
    name,
    category: oneOf(body.category, OFFER_SECTION_CATEGORIES, "inne"),
    manufacturer: str(body.manufacturer) || null,
    description: str(body.description) || null,
    mode,
    params,
    active: body.active === undefined ? true : Boolean(body.active),
    position: Number.isFinite(Number(body.position)) ? Number(body.position) : 0,
  };
}

/**
 * R7 (bugfixy po 1.26.2): ostrzeżenia o ułamkowej ilości towaru w jednostce
 * niepodzielnej, liczone przy ZAPISIE pakietu. Jednostka z KARTOTEKI towaru (ta,
 * którą sprawdza magazyn), a gdy towaru już nie ma — z pozycji pakietu.
 */
function packageWarningsSync(dbx: DbOrTx, head: { mode: NewOfferPackage["mode"]; params: string }, items: PackageItemInput[]): string[] {
  const ids = items.filter((i) => i.source === "warehouse" && i.warehouseItemId != null).map((i) => i.warehouseItemId as number);
  const byId = new Map<number, { unit: string; name: string }>();
  if (ids.length)
    for (const r of dbx
      .select({ id: schema.warehouseItems.id, unit: schema.warehouseItems.unit, name: schema.warehouseItems.name })
      .from(schema.warehouseItems)
      .where(inArray(schema.warehouseItems.id, ids))
      .all())
      byId.set(r.id, r);
  const withUnits = items.map((i) => {
    const w = i.warehouseItemId != null ? byId.get(i.warehouseItemId) : undefined;
    return { ...i, name: w?.name || i.name || "(bez nazwy)", unit: w?.unit ?? i.unit ?? "szt" };
  });
  return packageFractionWarnings({ mode: head.mode ?? "parametric", params: head.params }, withUnits, (i) => isIntegerUnit(i.unit));
}

function writePackageItemsSync(tx: Tx, packageId: number, items: PackageItemInput[]) {
  tx.delete(schema.offerPackageItems)
    .where(eq(schema.offerPackageItems.packageId, packageId))
    .run();
  items.forEach((it, i) => {
    tx.insert(schema.offerPackageItems)
      .values({ ...it, packageId, position: i + 1 })
      .run();
  });
}

/*
 * Słowniki edytora ofert pod kluczem OFERT. Pełne `/warehouse/items` i
 * `/warehouse/stock` stoją pod `technical/magazyn` i niosą ceny zakupu,
 * marże, dokumenty — handlowiec z samymi Ofertami dostawał 403 i nie mógł
 * dodać sprzętu. Tu jedzie wyłącznie to, czego potrzebuje wyszukiwarka
 * pozycji (OfferItemPicker): nazwa, kody, jednostka, cena sprzedaży, stan.
 * Cena zakupu NIGDY nie wychodzi — koszt pozycji liczy backend przy dodaniu.
 */
app.get("/catalog/items", (c) => {
  const { values } = getCompanyConfig();
  const rows = db
    .select({
      id: schema.warehouseItems.id,
      sku: schema.warehouseItems.sku,
      name: schema.warehouseItems.name,
      category: schema.warehouseItems.category,
      manufacturer: schema.warehouseItems.manufacturer,
      unit: schema.warehouseItems.unit,
      isArchived: schema.warehouseItems.isArchived,
      purchasePrice: schema.warehouseItems.purchasePrice,
      salePrice: schema.warehouseItems.salePrice,
    })
    .from(schema.warehouseItems)
    .where(eq(schema.warehouseItems.isArchived, false))
    .orderBy(asc(schema.warehouseItems.name))
    .all();
  const data = rows.map(({ purchasePrice, salePrice, ...r }) => ({
    ...r,
    effectiveSalePrice: effectiveSalePrice({ purchasePrice, salePrice }, values.warehouseMarkup),
  }));
  return c.json({ success: true, data });
});

/** Stany magazynowe zsumowane po towarze (bez podziału na magazyny). */
app.get("/catalog/stock", (c) => {
  const rows = db
    .select({
      itemId: schema.warehouseStock.itemId,
      quantity: sql<number>`sum(${schema.warehouseStock.quantity})`,
    })
    .from(schema.warehouseStock)
    .groupBy(schema.warehouseStock.itemId)
    .all()
    .filter((r) => Math.abs(r.quantity ?? 0) > 1e-9);
  return c.json({ success: true, data: rows });
});

/**
 * Parametry, których edytor potrzebuje do podpowiedzi i ostrzeżeń.
 *
 * Osobno od `/warehouse/pricing-config`, bo tamten chroni klucz
 * `technical/magazyn` — handlowiec z samymi Ofertami dostawał 403 i tracił próg
 * marży razem z resztą słowników. Te dwie liczby dotyczą OFERT i mają jechać
 * pod kluczem ofert.
 */
app.get("/config", async (c) =>
  guard(c, () => {
    const { values } = getCompanyConfig();
    return c.json({
      success: true,
      data: {
        minMarginPct: values.minMarginPct,
        /** Domyślny procent roczny dzierżawy — podpowiadany przy jej włączaniu. */
        leaseAnnualRate: values.leaseAnnualRate,
      },
    });
  })
);

/**
 * Oferta spod ADRESU STRONY: „of202608014" → OF/2026/08/014.
 *
 * Numer jest tym, czym oferta posługuje się na zewnątrz (mail, telefon,
 * wydruk), więc to on stoi w URL-u — nie techniczne id. Slug powstaje przez
 * zdjęcie ukośników i myślników, żeby adres dało się przekleić bez kodowania;
 * wersje („-w2") zostają rozróżnialne, bo litera i cyfra zostają w środku.
 *
 * Montowane PRZED `/:id`, inaczej „number" trafiłoby w parametr.
 */
app.get("/number/:slug", async (c) =>
  guard(c, () => {
    const slug = str(c.req.param("slug")).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!slug) throw new ApiError(400, "Pusty adres oferty");
    const direct = db
      .select({ id: schema.offers.id })
      .from(schema.offers)
      .where(
        sql`lower(replace(replace(${schema.offers.number}, '/', ''), '-', '')) = ${slug}`
      )
      .all()[0];
    /*
     * H2 (retest 2026-11-28): szkic przeniesiony na inny miesiąc dostaje nowy numer
     * (O11), więc zapisany wcześniej adres `/technical/oferty/<stary numer>` dawał 404.
     * Stary numer jest w dzienniku (`field = 'number'`, `old_value`) — po nim trafiamy
     * do tej samej oferty; front przestawia adres na aktualny numer.
     */
    const row =
      direct ??
      (() => {
        const moved = db.all<{ entityId: number }>(
          sql`select entity_id as entityId from activity_log
              where entity_type = 'offer' and field = 'number'
                and lower(replace(replace(old_value, '/', ''), '-', '')) = ${slug}
              order by id desc limit 1`
        )[0];
        if (!moved) return undefined;
        return db.select({ id: schema.offers.id }).from(schema.offers).where(eq(schema.offers.id, moved.entityId)).all()[0];
      })();
    if (!row) throw new ApiError(404, "Nie znaleziono oferty o tym adresie");
    // Ta sama bramka „tylko swoje”, co middleware dla `/:id` — ścieżka `/number/…`
    // jej nie łapie, a numery są sekwencyjne (ADWERSARZ-1 §3).
    const user = getUser(c);
    if (restrictOffers(user) && !canSeeOffer(user, row.id)) {
      throw new ApiError(404, "Nie znaleziono oferty o tym adresie");
    }
    if (isLeadMode(user, false) && !offerInLeadMode(user, row.id)) {
      throw new ApiError(404, "Nie znaleziono oferty o tym adresie");
    }
    return respond(c, loadOfferSync(db, row.id));
  })
);

// Lista pakietów (z licznikiem pozycji, żeby biblioteka nie wyglądała na pustą).
app.get("/packages", async (c) =>
  guard(c, () => {
    const includeInactive = c.req.query("includeInactive") === "1";
    const category = c.req.query("category");
    const filters: SQL[] = [];
    if (!includeInactive) filters.push(eq(schema.offerPackages.active, true));
    if (category && (OFFER_SECTION_CATEGORIES as readonly string[]).includes(category)) {
      filters.push(eq(schema.offerPackages.category, category as OfferSectionCategory));
    }
    const rows = db
      .select()
      .from(schema.offerPackages)
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(asc(schema.offerPackages.position), asc(schema.offerPackages.name))
      .all();
    const items = db.select().from(schema.offerPackageItems).all();
    const counts = new Map<number, number>();
    for (const it of items) counts.set(it.packageId, (counts.get(it.packageId) ?? 0) + 1);
    return c.json({
      success: true,
      data: rows.map((p) => ({ ...p, itemCount: counts.get(p.id) ?? 0 })),
    });
  })
);

app.get("/packages/:id{[0-9]+}", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator pakietu");
    const pkg = db
      .select()
      .from(schema.offerPackages)
      .where(eq(schema.offerPackages.id, id))
      .all()[0];
    if (!pkg) throw new ApiError(404, "Nie znaleziono pakietu");
    const items = db
      .select()
      .from(schema.offerPackageItems)
      .where(eq(schema.offerPackageItems.packageId, id))
      .orderBy(asc(schema.offerPackageItems.position), asc(schema.offerPackageItems.id))
      .all();
    return c.json({ success: true, data: { ...pkg, items } });
  })
);

app.post("/packages", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const head = parsePackageHead(body);
    const items = parsePackageItems(body.items);
    const created = db.transaction((tx) => {
      const pkg = tx
        .insert(schema.offerPackages)
        .values(head as NewOfferPackage)
        .returning()
        .get();
      writePackageItemsSync(tx, pkg.id, items);
      logActivity(tx, {
        entityType: "offer_package",
        entityId: pkg.id,
        user: getUser(c),
        action: "created",
        summary: `Dodano pakiet ofertowy „${pkg.name}”`,
      });
      return pkg;
    });
    const warnings = packageWarningsSync(db, created, items);
    return c.json({ success: true, data: created, message: "Pakiet dodany", warnings }, 201);
  });
});

/** PUT podmienia pakiet W CAŁOŚCI razem z pozycjami (jak szkic dokumentu magazynu). */
app.put("/packages/:id{[0-9]+}", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator pakietu");
    const head = parsePackageHead(body);
    const legacyKeys = new Set(
      db.select().from(schema.offerPackageItems).where(eq(schema.offerPackageItems.packageId, id)).all()
        .map((it) => packageItemLegacyKey(it))
    );
    const items = parsePackageItems(body.items, legacyKeys);
    const updated = db.transaction((tx) => {
      const before = tx
        .select()
        .from(schema.offerPackages)
        .where(eq(schema.offerPackages.id, id))
        .all()[0];
      if (!before) throw new ApiError(404, "Nie znaleziono pakietu");
      const pkg = tx
        .update(schema.offerPackages)
        .set({ ...head, updatedAt: new Date().toISOString() })
        .where(eq(schema.offerPackages.id, id))
        .returning()
        .get();
      if (Array.isArray(body.items)) writePackageItemsSync(tx, id, items);
      logFieldDiffs(tx, {
        entityType: "offer_package",
        entityId: id,
        user: getUser(c),
        before,
        after: pkg,
        fields: ["name", "category", "manufacturer", "mode", "active"],
      });
      return pkg;
    });
    // Pozycje nieprzysłane = zostają; ostrzeżenia liczymy z tego, co jest w bazie.
    const current = Array.isArray(body.items)
      ? items
      : (db.select().from(schema.offerPackageItems).where(eq(schema.offerPackageItems.packageId, id)).all() as unknown as PackageItemInput[]);
    const warnings = packageWarningsSync(db, updated, current);
    return c.json({ success: true, data: updated, message: "Pakiet zapisany", warnings });
  });
});

/** DELETE = dezaktywacja; sekcje ofert wskazują na pakiet i ślad ma zostać. */
app.delete("/packages/:id{[0-9]+}", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator pakietu");
    const pkg = db
      .select()
      .from(schema.offerPackages)
      .where(eq(schema.offerPackages.id, id))
      .all()[0];
    if (!pkg) throw new ApiError(404, "Nie znaleziono pakietu");
    db.transaction((tx) => {
      tx.update(schema.offerPackages)
        .set({ active: false, updatedAt: new Date().toISOString() })
        .where(eq(schema.offerPackages.id, id))
        .run();
      logActivity(tx, {
        entityType: "offer_package",
        entityId: id,
        user: getUser(c),
        action: "deleted",
        summary: `Zarchiwizowano pakiet „${pkg.name}”`,
      });
    });
    return c.json({ success: true, data: null, message: "Pakiet zarchiwizowany" });
  })
);

// ---------------------------------------------------------------------------
// OPISY — biblioteka powtarzalnych tekstów handlowych (gwarancja, wsparcie,
// warunki płatności). Montowane PRZED `/:id` z tego samego powodu co pakiety.
// ---------------------------------------------------------------------------

/**
 * Głowa opisu. `current` to rekord sprzed zapisu: pole pominięte w body bierze
 * wartość z niego, zamiast wracać do fabrycznej. Bez tego edytor — który nie ma
 * przełącznika archiwum i `active` nie wysyła — po każdym zapisie po cichu
 * przywracałby zarchiwizowany wzorzec do biblioteki.
 */
function parseTextHead(
  body: Record<string, unknown>,
  current?: OfferText
): Partial<NewOfferText> {
  const name = str(body.name);
  if (!name) throw new ApiError(400, "Nazwa opisu jest wymagana");

  return {
    name,
    category: oneOf(body.category, OFFER_SECTION_CATEGORIES, current?.category ?? "inne"),
    // Treść też scalamy z `current`: PUT z samym `name` (zmiana nazwy w
    // bibliotece) nie może wyzerować tytułu i tekstu wzorca.
    title: patchText(body.title, "Nagłówek opisu", current?.title ?? ""),
    // Markdown zapisujemy jak przyszedł — składnię rozwija front przy wydruku,
    // backendowi to zwykły tekst.
    body: patchText(body.body, "Treść opisu", current?.body ?? ""),
    isDefault:
      body.isDefault === undefined ? current?.isDefault ?? false : Boolean(body.isDefault),
    active: body.active === undefined ? current?.active ?? true : Boolean(body.active),
    position: num(body.position, "Pozycja opisu", current?.position ?? 0) ?? 0,
  };
}

app.get("/texts", async (c) =>
  guard(c, () => {
    const includeInactive = c.req.query("includeInactive") === "1";
    const category = c.req.query("category");
    const filters: SQL[] = [];
    if (!includeInactive) filters.push(eq(schema.offerTexts.active, true));
    if (category && (OFFER_SECTION_CATEGORIES as readonly string[]).includes(category)) {
      filters.push(eq(schema.offerTexts.category, category as OfferSectionCategory));
    }
    const rows = db
      .select()
      .from(schema.offerTexts)
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(asc(schema.offerTexts.position), asc(schema.offerTexts.name))
      .all();
    return c.json({ success: true, data: rows });
  })
);

app.get("/texts/:id{[0-9]+}", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator opisu");
    const row = db
      .select()
      .from(schema.offerTexts)
      .where(eq(schema.offerTexts.id, id))
      .all()[0];
    if (!row) throw new ApiError(404, "Nie znaleziono opisu");
    return c.json({ success: true, data: row });
  })
);

app.post("/texts", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const head = parseTextHead(body);
    const created = db.transaction((tx) => {
      const row = tx
        .insert(schema.offerTexts)
        .values(head as NewOfferText)
        .returning()
        .get();
      logActivity(tx, {
        entityType: "offer_text",
        entityId: row.id,
        user: getUser(c),
        action: "created",
        summary: `Dodano opis ofertowy „${row.name}”`,
      });
      return row;
    });
    return c.json({ success: true, data: created, message: "Opis dodany" }, 201);
  });
});

/** PUT podmienia głowę opisu; pole pominięte w body zostaje bez zmian. */
app.put("/texts/:id{[0-9]+}", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator opisu");
    const updated = db.transaction((tx) => {
      const before = tx
        .select()
        .from(schema.offerTexts)
        .where(eq(schema.offerTexts.id, id))
        .all()[0];
      if (!before) throw new ApiError(404, "Nie znaleziono opisu");
      const head = parseTextHead(body, before);
      const row = tx
        .update(schema.offerTexts)
        .set({ ...head, updatedAt: new Date().toISOString() })
        .where(eq(schema.offerTexts.id, id))
        .returning()
        .get();
      logFieldDiffs(tx, {
        entityType: "offer_text",
        entityId: id,
        user: getUser(c),
        before,
        after: row,
        fields: [
          "name",
          "category",
          "title",
          // Treść skracamy w podsumowaniu jak opis wydarzenia w kalendarzu —
          // pełne wartości i tak lądują w old_value/new_value.
          {
            key: "body",
            label: "treść",
            format: (v) => (v ? String(v).slice(0, 60) + (String(v).length > 60 ? "…" : "") : "—"),
          },
          "isDefault",
          "active",
        ],
      });
      return row;
    });
    return c.json({ success: true, data: updated, message: "Opis zapisany" });
  });
});

/**
 * DELETE = archiwizacja. Bloki na wystawionych ofertach trzymają własną kopię
 * treści, ale `offer_text_blocks.text_id` ma wskazywać, skąd tekst przyszedł —
 * skasowanie wzorca zabrałoby ten ślad razem z całą biblioteką.
 */
app.delete("/texts/:id{[0-9]+}", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator opisu");
    const row = db
      .select()
      .from(schema.offerTexts)
      .where(eq(schema.offerTexts.id, id))
      .all()[0];
    if (!row) throw new ApiError(404, "Nie znaleziono opisu");
    db.transaction((tx) => {
      tx.update(schema.offerTexts)
        .set({ active: false, updatedAt: new Date().toISOString() })
        .where(eq(schema.offerTexts.id, id))
        .run();
      logActivity(tx, {
        entityType: "offer_text",
        entityId: id,
        user: getUser(c),
        action: "deleted",
        summary: `Zarchiwizowano opis „${row.name}”`,
      });
    });
    return c.json({ success: true, data: null, message: "Opis zarchiwizowany" });
  })
);

// ---------------------------------------------------------------------------
// OFERTY
// ---------------------------------------------------------------------------

/**
 * Nagłówek oferty z ciała żądania.
 *
 * SEMANTYKA CZĘŚCIOWA: pole POMINIĘTE w ciele zostaje bez zmian (przy edycji)
 * albo dostaje wartość domyślną (przy tworzeniu). Tak działają wszystkie
 * pozostałe `PUT`-y w tym pliku — sekcje i pozycje — i tak samo musi działać
 * ten. Wcześniej `PUT` budował komplet pól z domyślnych, więc żądanie
 * `{"site":"x"}` kasowało kontrahenta, rabat, dzierżawę i uwagi, a datę
 * przestawiało na dziś (numer zostawał z poprzedniego miesiąca) — cicho,
 * ze statusem 200.
 *
 * Jawny `null` nadal CZYŚCI pole; to inna intencja niż pominięcie.
 */
/** O15: sufit procentu rocznego dzierżawy (fabrycznie 117%). */
const MAX_LEASE_ANNUAL_RATE = 500;

function parseOfferHead(
  body: Record<string, unknown>,
  current?: Offer
): Partial<NewOffer> {
  const has = (k: string) => body[k] !== undefined;
  /** Wartość pola: z ciała, a gdy pominięte — z rekordu albo z domyślnej. */
  const keep = <T>(k: string, fromBody: () => T, fallback: T): T =>
    has(k) ? fromBody() : fallback;

  const date = keep("date", () => optDate(body.date, "Data oferty") ?? todayISO(), current?.date ?? todayISO());
  const validUntil = keep(
    "validUntil",
    () => optDate(body.validUntil, "Termin ważności"),
    current?.validUntil ?? null
  );
  if (validUntil && validUntil < date)
    throw new ApiError(400, "Termin ważności nie może być wcześniejszy niż data oferty");

  const leaseMode: OfferLeaseMode = keep(
    "leaseMode",
    () => oneOf(body.leaseMode, OFFER_LEASE_MODES, "none"),
    current?.leaseMode ?? "none"
  );
  const leaseMonths = keep(
    "leaseMonths",
    () => optId(body.leaseMonths, "okres dzierżawy"),
    current?.leaseMonths ?? null
  );
  if (leaseMode === "custom" && !leaseMonths)
    throw new ApiError(400, "Dzierżawa „własny okres” wymaga liczby miesięcy");
  // O15: te same granice, co czas kontraktu (1–120 mies.) — 100 000 miesięcy dawało horyzont marży 8333 lat.
  if (leaseMonths != null && leaseMonths > MAX_CONTRACT_MONTHS)
    throw new ApiError(400, `Okres dzierżawy: 1–${MAX_CONTRACT_MONTHS} miesięcy`);

  /*
   * Procent dzierżawy: gdy włączamy dzierżawę, a nikt nie podał stawki, bierzemy
   * DOMYŚLNĄ z ustawień firmy (`company.lease_annual_rate`, fabrycznie 117%).
   * Bez tego `leaseActive` byłoby fałszywe i tryb dzierżawy nic by nie robił —
   * użytkownik wybrałby „24 miesiące" i nie zobaczył żadnej raty.
   */
  const rateFromBody = keep(
    "leaseAnnualRate",
    () => num(body.leaseAnnualRate, "Procent dzierżawy", null),
    current?.leaseAnnualRate ?? null
  );
  const leaseAnnualRate =
    leaseMode !== "none" && (rateFromBody === null || rateFromBody === 0)
      ? getCompanyConfig().values.leaseAnnualRate
      : rateFromBody;
  // O15: sufit procentu rocznego (domyślnie 117%; 1e9% to literówka, nie oferta).
  if (has("leaseAnnualRate") && leaseAnnualRate != null && leaseAnnualRate > MAX_LEASE_ANNUAL_RATE)
    throw new ApiError(400, `Procent dzierżawy nie może przekraczać ${MAX_LEASE_ANNUAL_RATE}% rocznie`);

  return {
    date,
    validUntil,
    kind: keep("kind", () => oneOf(body.kind, OFFER_KINDS, "montaz") as OfferKind, current?.kind ?? "montaz"),
    contractorId: keep("contractorId", () => optId(body.contractorId, "identyfikator kontrahenta"), current?.contractorId ?? null),
    clientName: keep("clientName", () => str(body.clientName), current?.clientName ?? ""),
    clientNip: keep("clientNip", () => str(body.clientNip), current?.clientNip ?? ""),
    objectId: keep("objectId", () => optId(body.objectId, "identyfikator obiektu"), current?.objectId ?? null),
    site: keep("site", () => str(body.site), current?.site ?? ""),
    address: keep("address", () => str(body.address), current?.address ?? ""),
    salespersonId: keep("salespersonId", () => optId(body.salespersonId, "identyfikator handlowca"), current?.salespersonId ?? null),
    // Szansa sprzedaży, z której oferta wyszła. `null` odpina — powiązanie jest
    // luźne (jedna szansa może mieć wiele ofert i wersji), więc nie ma tu 409.
    leadId: keep("leadId", () => optId(body.leadId, "identyfikator szansy"), current?.leadId ?? null),
    companyId: keep("companyId", () => optId(body.companyId, "identyfikator spółki"), current?.companyId ?? null),
    discountPct: keep("discountPct", () => pct(body.discountPct, "Rabat"), current?.discountPct ?? 0),
    // Przewidywany czas kontraktu: liczba miesięcy albo nic. `optId` pilnuje,
    // że to dodatnia liczba całkowita — „0 miesięcy" to nie kontrakt, tylko puste pole.
    contractMonths: keep(
      "contractMonths",
      () => {
        // W3-3 (R4): 1–120 mies. — długość umowy z oferty trafia do zlecenia i kartoteki.
        const m = optId(body.contractMonths, "przewidywany czas kontraktu");
        if (m != null && m > MAX_CONTRACT_MONTHS) throw new ApiError(400, `Przewidywany czas kontraktu: 1–${MAX_CONTRACT_MONTHS} miesięcy`);
        return m;
      },
      current?.contractMonths ?? null
    ),
    leaseMode,
    leaseMonths: leaseMode === "custom" ? leaseMonths : null,
    leaseAnnualRate,
    leaseIncludeLabour: keep("leaseIncludeLabour", () => Boolean(body.leaseIncludeLabour), current?.leaseIncludeLabour ?? false),
    notes: keep("notes", () => str(body.notes) || null, current?.notes ?? null),
    clientNotes: keep("clientNotes", () => str(body.clientNotes) || null, current?.clientNotes ?? null),
  };
}

/**
 * Znacznik zakresu spoza katalogu kategorii sekcji: dzierżawa jest parametrem
 * całej oferty, a nie sekcją, więc nie ma swojego wpisu w `OFFER_SECTION_CATEGORIES`.
 */
export const OFFER_SCOPE_LEASE = "dzierzawa";

/**
 * FAKTYCZNY ZAKRES oferty — czego naprawdę dotyczy, wyliczony z jej treści.
 *
 * Kolumna „Zakres" na liście pokazuje `kind` („Montaż i uruchomienie"), co mówi
 * o RODZAJU pracy, ale nie o tym, jakich systemów dotyczy. Ta funkcja dokłada
 * drugą warstwę: kategorie sekcji, które mają choć jedną pozycję, plus dwa
 * strumienie pieniędzy, których nie widać po samych sekcjach.
 *
 * Dlaczego z pozycji, a nie z samych sekcji:
 *   - pusta sekcja to zakładka bez treści, nie zakres oferty;
 *   - „abonament" bierzemy z FAKTYCZNYCH pozycji miesięcznych, bo abonament da
 *     się dorzucić do sekcji CCTV i wtedy kategoria sekcji o nim milczy;
 *   - „dzierżawa" nie jest sekcją w ogóle — to parametr całej oferty.
 *
 * Kolejność jest stała (wg `OFFER_SECTION_CATEGORIES`), żeby dwie podobne
 * oferty czytało się tak samo, a nie w kolejności dodawania sekcji.
 */
function scopeOf(
  offer: Offer,
  sections: OfferSection[],
  items: OfferItem[]
): string[] {
  const withItems = new Set(items.map((i) => i.sectionId));
  const tags = new Set<string>();

  for (const s of sections) {
    if (!withItems.has(s.id)) continue;
    tags.add(s.category);
  }
  if (items.some((i) => i.billing === "monthly")) tags.add("abonament");

  const ordered: string[] = OFFER_SECTION_CATEGORIES.filter((c) => tags.has(c));
  // Dzierżawa na końcu — to sposób rozliczenia, nie system.
  if (offer.leaseMode !== "none" && (offer.leaseAnnualRate ?? 0) > 0) {
    ordered.push(OFFER_SCOPE_LEASE);
  }
  return ordered;
}

/** Lista ofert; filtry: status, kind, rok, handlowiec, szukajka. */
app.get("/", async (c) =>
  guard(c, () => {
    const filters: SQL[] = [];
    // Handlowiec bez `handlowy/wszystkie`: tylko SWOJE oferty (src/lib/sales-scope.ts).
    const user = getUser(c);
    if (restrictOffers(user)) filters.push(offerVisibleSql(salesScope(user))!);
    // Tryb szansy (konto bez klucza Ofert): wyłącznie oferty WIDOCZNYCH, nieusuniętych szans.
    if (isLeadMode(user, false)) {
      const own = leadVisibleSql(salesScope(user));
      filters.push(
        sql`${schema.offers.leadId} IN (SELECT leads.id FROM leads WHERE leads.deleted_at IS NULL${own ? sql` AND ${own}` : sql``})`
      );
    }
    const status = c.req.query("status");
    if (status && (OFFER_STATUSES as readonly string[]).includes(status)) {
      filters.push(eq(schema.offers.status, status as OfferStatus));
    }
    const kind = c.req.query("kind");
    if (kind && (OFFER_KINDS as readonly string[]).includes(kind)) {
      filters.push(eq(schema.offers.kind, kind as OfferKind));
    }
    const year = Number(c.req.query("year"));
    if (Number.isInteger(year) && year > 2000) {
      filters.push(like(schema.offers.date, `${year}-%`));
    }
    const salespersonId = Number(c.req.query("salespersonId"));
    if (Number.isInteger(salespersonId) && salespersonId > 0) {
      filters.push(eq(schema.offers.salespersonId, salespersonId));
    }
    // Oferty jednej szansy — karta szansy ciągnie tym swoją sekcję „Oferty”.
    const leadId = Number(c.req.query("leadId"));
    if (Number.isInteger(leadId) && leadId > 0) {
      filters.push(eq(schema.offers.leadId, leadId));
    }

    let rows = db
      .select()
      .from(schema.offers)
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(schema.offers.date), desc(schema.offers.id))
      .all();

    const q = (c.req.query("q") || "").trim().toLowerCase();
    if (q) {
      rows = rows.filter((r) =>
        [r.number, r.clientName, r.site, r.address, r.date].some(
          (v) => v != null && String(v).toLowerCase().includes(q)
        )
      );
    }

    // Sumy na liście liczymy z pozycji — jednym zapytaniem po wszystkie pozycje
    // widocznych ofert, żeby nie robić N+1 przy każdym wierszu.
    const ids = rows.map((r) => r.id);
    const allSections = ids.length
      ? db.select().from(schema.offerSections).where(inArray(schema.offerSections.offerId, ids)).all()
      : [];
    const allItems = ids.length
      ? db.select().from(schema.offerItems).where(inArray(schema.offerItems.offerId, ids)).all()
      : [];
    const { values } = getCompanyConfig();
    const today = todayISO();
    // O1: rodziny wersji z CAŁEJ tabeli (lista bywa przefiltrowana, a nowsza wersja
    // może nie przejść filtra) — małe kolumny, jedno zapytanie.
    const families = new Map<string, FamilyRow[]>();
    for (const f of db
      .select({
        id: schema.offers.id,
        number: schema.offers.number,
        version: schema.offers.version,
        status: schema.offers.status,
        orderId: schema.offers.orderId,
      })
      .from(schema.offers)
      .all()) {
      const k = familyBase(f.number);
      const arr = families.get(k);
      if (arr) arr.push(f);
      else families.set(k, [f]);
    }

    /*
     * NAZWY, NIE IDENTYFIKATORY. Lista pokazuje handlowca i autora dokumentu,
     * więc rozwiązujemy je na backendzie: handlowiec to `salesperson_id`,
     * a `created_by` trzyma login z sesji. Front nie może tego dołożyć sam,
     * bo kartoteka handlowców stoi za osobnym uprawnieniem — bez tego
     * handlowiec z dostępem tylko do Ofert widziałby puste kolumny.
     * Dwa małe zapytania zamiast N+1 na wiersz.
     */
    const salesById = new Map(
      db
        .select()
        .from(schema.salespeople)
        .all()
        .map((sp) => [sp.id, `${sp.firstName} ${sp.lastName}`.trim()])
    );
    const userByEmail = new Map(
      db
        .select({ email: schema.users.email, displayName: schema.users.displayName })
        .from(schema.users)
        .all()
        .map((u) => [u.email.toLowerCase(), u.displayName || u.email])
    );
    /*
     * Tytuły szans — tylko tych, które faktycznie stoją na widocznych ofertach.
     * Kartoteka szans bywa duża, a lista ofert i tak nie stronicuje, więc
     * ciągniemy je jednym `IN (...)`, a nie całą tabelę jak handlowców.
     */
    const leadIds = [...new Set(rows.map((r) => r.leadId).filter((v): v is number => v != null))];
    const leadTitleById = new Map(
      leadIds.length
        ? db
            .select({ id: schema.leads.id, title: schema.leads.title })
            .from(schema.leads)
            .where(inArray(schema.leads.id, leadIds))
            .all()
            .map((l) => [l.id, l.title])
        : []
    );

    const data = rows.map((r) => {
      const sections = allSections.filter((s) => s.offerId === r.id);
      const items = allItems.filter((i) => i.offerId === r.id);
      const supersededBy = supersededByOf(r, families.get(familyBase(r.number)) ?? []);
      return {
        ...r,
        status: effectiveStatus(r, today, supersededBy),
        supersededBy,
        scope: scopeOf(r, sections, items),
        salespersonName:
          r.salespersonId === null ? null : salesById.get(r.salespersonId) ?? null,
        leadTitle: r.leadId == null ? null : leadTitleById.get(r.leadId) ?? null,
        // Login zostaje, gdy konto zniknęło z bazy — lepszy ślad niż kreska.
        createdByLabel: r.createdBy
          ? userByEmail.get(r.createdBy.toLowerCase()) ?? r.createdBy
          : null,
        totals: computeOffer(r, sections, items, values.minMarginPct),
      };
    });

    return respond(c, data);
  })
);

app.get("/:id{[0-9]+}", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator oferty");
    return respond(c, loadOfferSync(db, id));
  })
);

app.post("/", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const head = parseOfferHead(body as Record<string, unknown>);
    const user = getUser(c);
    if (isLeadMode(user, true)) {
      if (head.leadId == null) throw new ApiError(400, "Ofertę z modułu handlowego zakłada się z karty szansy");
      if (!canSeeLead(user, head.leadId)) throw new ApiError(400, `Szansa #${head.leadId} nie istnieje`);
    }
    assertOfferLeadVisible(c, head.leadId);
    assertOfferRefsReachable(c, body, head);
    // Konto zawężone („tylko swoje”): oferta z szansy ZAWSZE ma handlowca szansy (Faza 1, pkt 1).
    const forceLeadSalesperson = !salesScope(user).all;
    const created = db.transaction((tx) => {
      /*
       * OFERTA Z SZANSY — prefill, nie nadpisanie. Handlowiec klika „Nowa
       * oferta” na karcie szansy i dostaje pusty dokument; wypełniamy w nim
       * TYLKO to, czego wywołujący nie podał sam. Kontrahent z kartoteki bije
       * dane prospekta, bo szansa bez `contractor_id` nosi jedynie nazwę wpisaną
       * z ręki. Usunięta szansa nie prefilluje niczego (i nie jest błędem —
       * dokument ma powstać, tylko bez linku).
       */
      if (head.leadId != null) {
        const lead = tx.select().from(schema.leads).where(eq(schema.leads.id, head.leadId)).all()[0];
        if (lead && !lead.deletedAt) assertOfferClientMatchesLead(tx, head, head.leadId);
        if (!lead || lead.deletedAt) {
          if (isLeadMode(user, true)) throw new ApiError(400, `Szansa #${head.leadId} nie istnieje`);
          head.leadId = null;
        } else {
          const contractor = lead.contractorId
            ? tx
                .select()
                .from(schema.contractors)
                .where(eq(schema.contractors.id, lead.contractorId))
                .all()[0] ?? null
            : null;
          const fill = <K extends keyof NewOffer>(key: K, value: NewOffer[K], empty: boolean) => {
            if (empty && value !== null && value !== undefined && value !== "") head[key] = value;
          };
          fill("contractorId", lead.contractorId, head.contractorId == null);
          fill("clientName", contractor?.name ?? lead.prospectName ?? "", !head.clientName);
          fill("clientNip", contractor?.nip ?? lead.prospectNip ?? "", !head.clientNip);
          fill("objectId", lead.objectId, head.objectId == null);
          fill("site", lead.plannedObjectName || lead.title, !head.site);
          // QA W3 (B5): bez dublowania miasta, gdy adres szansy już się nim kończy.
          fill("address", joinAddress(lead.address, lead.city), !head.address);
          // QA D8 (B5): szansa „rozbudowa” → oferta „Rozbudowa”, gdy wywołujący nie podał zakresu.
          if (lead.kind === "rozbudowa" && !Object.prototype.hasOwnProperty.call(body, "kind")) head.kind = "rozbudowa";
          fill("salespersonId", lead.salespersonId, head.salespersonId == null || forceLeadSalesperson);
        }
      }

      const offer = tx
        .insert(schema.offers)
        .values({
          ...head,
          number: nextOfferNumberSync(tx, head.date!),
          createdBy: user?.email ?? null,
        } as NewOffer)
        .returning()
        .get();
      attachDefaultTextsSync(tx, offer.id);
      logActivity(tx, {
        entityType: "offer",
        entityId: offer.id,
        objectId: offer.objectId,
        user,
        action: "created",
        // T1/T2 (test 2026-11-28): oferta z „Nowa oferta” w module Ofert nosi znacznik
        // w swoim wpisie „Utworzono” — tylko taką wolno później sprzątnąć jako porzuconą.
        ...(offer.leadId == null && (body as Record<string, unknown>).origin === OFFER_ORIGIN_NEW
          ? { field: "origin", newValue: OFFER_ORIGIN_NEW }
          : {}),
        summary: `Utworzono ofertę ${offer.number}`,
      });
      // Praca nad ofertą to aktywność na szansie — bez tego lejek, w którym
      // właśnie powstał dokument, po tygodniu raportowałby się jako „gnijący”.
      if (offer.leadId != null) {
        logActivity(tx, {
          entityType: "lead",
          entityId: offer.leadId,
          objectId: offer.objectId,
          user,
          action: "linked",
          field: "offer",
          newValue: offer.number,
          summary: `Utworzono ofertę ${offer.number} z szansy`,
        });
        touchLead(tx, offer.leadId);
        // Faza 2: oferta przesuwa szansę na „oferta”, jeśli bramka przechodzi (inaczej etap stoi)
        // — tylko gdy zakłada ją konto prowadzące szansę (D-3, R3).
        if (mayAdvanceLead(user, offer.leadId)) autoAdvanceToOffer(tx, offer.leadId, user);
      }
      return offer;
    });
    return c.json({ success: true, data: created, message: "Oferta utworzona" }, 201);
  });
});

app.put("/:id{[0-9]+}", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator oferty");
    const updated = db.transaction((tx) => {
      const before = tx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
      if (!before) throw new ApiError(404, "Nie znaleziono oferty");
      /*
       * R5 (retest 2026-11-28): szkic przypięty do szansy z kosza da się ODPIĄĆ
       * (`leadId: null`) — inaczej zostawał zamrożony do czasu przywrócenia cudzej szansy.
       * Każda inna zmiana takiej oferty nadal → 409 LEAD_IN_TRASH (O6).
       */
      const unlinking = before.leadId != null && body.leadId !== undefined && (body.leadId === null || body.leadId === "");
      assertEditable(before, tx, { allowTrashedLead: unlinking });
      // Nagłówek scalamy z ISTNIEJĄCYM rekordem — pominięte pole zostaje.
      const head = parseOfferHead(body, before);
      // R5: przepięcie NA szansę z kosza — 400, jak na nieistniejącą (POST po cichu pomija link).
      if (head.leadId != null && head.leadId !== before.leadId) {
        const target = tx
          .select({ deletedAt: schema.leads.deletedAt })
          .from(schema.leads)
          .where(eq(schema.leads.id, head.leadId))
          .get();
        if (target?.deletedAt) throw new ApiError(400, `Szansa #${head.leadId} jest w koszu — nie można do niej podpiąć oferty`);
      }
      if (isLeadMode(getUser(c), true) && head.leadId == null) {
        throw new ApiError(400, "Oferta z karty szansy musi zostać przy szansie");
      }
      assertOfferLeadVisible(c, head.leadId, before.leadId);
      assertOfferRefsReachable(c, body, head, before);
      // D-3 (R3): przepięcie na (inną) szansę — tylko oferta tego samego klienta.
      if (head.leadId != null && head.leadId !== before.leadId) assertOfferClientMatchesLead(tx, head, head.leadId);
      /*
       * O11: numer idzie za datą — szkic przeniesiony na inny miesiąc dostaje numer
       * z tego miesiąca. Tylko samodzielny szkic (bez wersji): wersje noszą numer
       * rodziny niezależnie od daty (nowa wersja ma dzisiejszą datę, O4).
       */
      let renumbered: string | null = null;
      if (head.date && head.date.slice(0, 7) !== before.date.slice(0, 7)) {
        const family = familyRowsSync(tx, before.number);
        if (before.number === familyBase(before.number) && family.length === 1) {
          renumbered = nextOfferNumberSync(tx, head.date);
        }
      }
      const offer = tx
        .update(schema.offers)
        .set({ ...head, ...(renumbered ? { number: renumbered } : {}), updatedAt: new Date().toISOString() })
        .where(eq(schema.offers.id, id))
        .returning()
        .get();
      logFieldDiffs(tx, {
        entityType: "offer",
        entityId: id,
        objectId: offer.objectId,
        user: getUser(c),
        before,
        after: offer,
        fields: [
          "date",
          "validUntil",
          "kind",
          "clientName",
          "site",
          "discountPct",
          "leaseMode",
          "leaseAnnualRate",
          "leaseIncludeLabour",
        ],
      });
      if (renumbered)
        logActivity(tx, {
          entityType: "offer",
          entityId: id,
          objectId: offer.objectId,
          user: getUser(c),
          action: "updated",
          field: "number",
          oldValue: before.number,
          newValue: renumbered,
          summary: `Zmiana daty na inny miesiąc: numer ${before.number} → ${renumbered}`,
        });
      // Oferta przepięta na (inną) szansę — ta sama reguła auto-przesunięcia, co przy tworzeniu.
      if (offer.leadId != null && offer.leadId !== before.leadId && mayAdvanceLead(getUser(c), offer.leadId)) {
        autoAdvanceToOffer(tx, offer.leadId, getUser(c));
      }
      return offer;
    });
    return respond(c, loadOfferSync(db, updated.id), "Oferta zapisana");
  });
});

app.delete("/:id{[0-9]+}", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator oferty");
    db.transaction((tx) => {
      const offer = tx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
      if (!offer) throw new ApiError(404, "Nie znaleziono oferty");
      /*
       * Kasowanie też podlega zamrożeniu — i to najbardziej ze wszystkiego.
       * Usunięcie wysłanej oferty kasuje dokument, który klient ma na papierze,
       * a po akceptacji zostawia w CRM osierocone zlecenie i szkic WZ, którego
       * nikt nie powiąże ze źródłem (magazynier może go zatwierdzić i zdjąć
       * stany pod nieistniejącą ofertę). Kasuje się wyłącznie szkice.
       */
      assertEditable(offer, tx);
      // Sekcje i pozycje lecą kaskadą (ON DELETE CASCADE w schemacie).
      tx.delete(schema.offers).where(eq(schema.offers.id, id)).run();
      logActivity(tx, {
        entityType: "offer",
        entityId: id,
        objectId: offer.objectId,
        user: getUser(c),
        action: "deleted",
        summary: `Usunięto ofertę ${offer.number}`,
      });
    });
    return c.json({ success: true, data: null, message: "Oferta usunięta" });
  })
);

/*
 * PORZUCONA NOWA OFERTA (T1/T2, test 2026-11-28).
 *
 * „Nowa oferta” zakłada dokument (z numerem) dopiero przy pierwszej treści, ale
 * treść można potem usunąć (sekcja → „Usuń sekcję”) albo wyjść w pół drogi
 * dowolną drogą: menu boczne, wstecz, zamknięcie karty, odświeżenie. Sprzątanie
 * nie może więc wisieć na jednym przycisku ani na `useRef` w przeglądarce — decyduje
 * serwer, z danych w bazie:
 *  - oferta założona z „Nowa oferta” (znacznik `field = origin` we wpisie
 *    „Utworzono”; liczy się NAJNOWSZY wpis „Utworzono” danego id) przez TO konto,
 *  - szkic w wersji 1, bez rodzica i bez kolejnych wersji, nigdy niewysłany, bez
 *    linku klienta, szansy, projektu, zlecenia ani WZ,
 *  - bez klienta, NIP-u, obiektu, miejsca, adresu, uwag i rabatu,
 *  - bez sekcji (pozycje są w sekcjach),
 *  - opisy wyłącznie domyślne z biblioteki, niezmienione (te dokleja sam serwer)
 *    albo „własne” puste — każdy wpisany tekst to treść.
 * Cudzej, wysłanej, powiązanej albo z jakąkolwiek treścią — nigdy.
 * Numer usuniętej oferty nie wraca do obiegu (R6 liczy też numery z dziennika).
 */
const OFFER_ORIGIN_NEW = "nowa";

function isAbandonedNewOfferSync(tx: Tx, offer: Offer, userId: number): boolean {
  if (offer.status !== "draft" || offer.parentId != null || (offer.version ?? 1) > 1) return false;
  if (offer.sentAt || offer.shareToken) return false;
  if (offer.leadId != null || offer.monitoringProjectId != null || offer.orderId != null || offer.warehouseDocId != null)
    return false;
  if (offer.contractorId != null || offer.objectId != null) return false;
  for (const v of [offer.clientName, offer.clientNip, offer.site, offer.address, offer.notes, offer.clientNotes])
    if ((v ?? "").trim() !== "") return false;
  if ((offer.discountPct ?? 0) !== 0) return false;
  const created = tx
    .select()
    .from(schema.activityLog)
    .where(
      and(
        eq(schema.activityLog.entityType, "offer"),
        eq(schema.activityLog.entityId, offer.id),
        eq(schema.activityLog.action, "created")
      )
    )
    .orderBy(desc(schema.activityLog.id))
    .limit(1)
    .all()[0];
  if (!created || created.field !== "origin" || created.newValue !== OFFER_ORIGIN_NEW || created.userId !== userId)
    return false;
  const child = tx.select({ id: schema.offers.id }).from(schema.offers).where(eq(schema.offers.parentId, offer.id)).all()[0];
  if (child) return false;
  const section = tx
    .select({ id: schema.offerSections.id })
    .from(schema.offerSections)
    .where(eq(schema.offerSections.offerId, offer.id))
    .all()[0];
  if (section) return false;
  const item = tx.select({ id: schema.offerItems.id }).from(schema.offerItems).where(eq(schema.offerItems.offerId, offer.id)).all()[0];
  if (item) return false;
  const blocks = tx.select().from(schema.offerTextBlocks).where(eq(schema.offerTextBlocks.offerId, offer.id)).all();
  for (const b of blocks) {
    if (b.textId == null) {
      if ((b.title ?? "").trim() !== "" || (b.body ?? "").trim() !== "") return false;
      continue;
    }
    const tpl = tx.select().from(schema.offerTexts).where(eq(schema.offerTexts.id, b.textId)).all()[0];
    if (!tpl || !tpl.isDefault || tpl.title !== b.title || tpl.body !== b.body) return false;
  }
  return true;
}

/**
 * Sprzątanie porzuconych nowych ofert TEGO konta (definicja wyżej).
 * `ids` — konkretne oferty (wyjście z edytora); bez `ids` — przegląd wszystkich
 * oznaczonych ofert konta (wejście na listę: łapie zamknięte karty i odświeżenia).
 * Odpowiedź: numery usuniętych. Niepasująca oferta to nie błąd — po prostu zostaje.
 */
app.post("/discard-empty", async (c) => {
  const body = (await readBody(c)) as Record<string, unknown>;
  return guard(c, () => {
    const user = getUser(c);
    if (!user || isLeadMode(user, true)) return c.json({ success: true, data: { deleted: [] as string[] } });
    const rawIds = Array.isArray(body?.ids) ? body.ids : null;
    const deleted: string[] = [];
    db.transaction((tx) => {
      let ids: number[];
      if (rawIds) {
        ids = rawIds.filter((v): v is number => typeof v === "number" && Number.isInteger(v) && v > 0).slice(0, 50);
      } else {
        ids = tx
          .select({ id: schema.activityLog.entityId })
          .from(schema.activityLog)
          .where(
            and(
              eq(schema.activityLog.entityType, "offer"),
              eq(schema.activityLog.action, "created"),
              eq(schema.activityLog.field, "origin"),
              eq(schema.activityLog.newValue, OFFER_ORIGIN_NEW),
              eq(schema.activityLog.userId, user.id)
            )
          )
          .orderBy(desc(schema.activityLog.id))
          .limit(200)
          .all()
          .map((r) => r.id);
      }
      for (const id of [...new Set(ids)]) {
        const offer = tx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
        if (!offer || !isAbandonedNewOfferSync(tx, offer, user.id)) continue;
        tx.delete(schema.offers).where(eq(schema.offers.id, id)).run();
        logActivity(tx, {
          entityType: "offer",
          entityId: id,
          objectId: offer.objectId,
          user,
          action: "deleted",
          summary: `Usunięto pustą ofertę ${offer.number} (porzucona bez treści)`,
        });
        deleted.push(offer.number);
      }
    });
    return c.json({ success: true, data: { deleted } });
  });
});

/**
 * Nowa wersja zamkniętej oferty: kopia sekcji i pozycji, status z powrotem na
 * szkic. To jedyny sposób na zmianę tego, co poszło do klienta.
 */
app.post("/:id{[0-9]+}/version", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator oferty");
    const user = getUser(c);
    const created = db.transaction((tx) => {
      const src = tx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
      if (!src) throw new ApiError(404, "Nie znaleziono oferty");
      // O6: oferta szansy z kosza jest tylko do odczytu — także nowa wersja.
      assertLeadNotTrashed(tx, src);

      /*
       * Wersje liczymy po NUMERZE rodziny (O5), nie po `parent_id`: po usunięciu
       * szkicu-korzenia `parent_id` wersji jest NULL, a numer bazowy zostaje.
       * Inaczej dwie wersje zrobione z tej samej „w2" (albo z osieroconej „w2")
       * dostałyby ten sam numer i UNIQUE kończył się 500.
       */
      const family = familyRowsSync(tx, src.number);
      /*
       * O16 + O1: w rodzinie może być najwyżej JEDEN szkic. Podwójne kliknięcie
       * „Nowa wersja” robiło w2 i w3; drugi szkic obok pierwszego to dwie
       * równoległe wersje dokumentu. Transakcja jest synchroniczna, więc drugie
       * z równoczesnych żądań widzi już szkic pierwszego.
       */
      const draft = family.find((o) => o.status === "draft");
      if (draft)
        throw new GateError(
          409,
          draft.id === src.id
            ? `Oferta ${src.number} jest szkicem — popraw ją bezpośrednio, nowa wersja nie jest potrzebna`
            : `W tej rodzinie jest już szkic ${draft.number} — edytuj go zamiast tworzyć kolejną wersję`,
          { code: "OFFER_FAMILY_HAS_DRAFT", draftId: draft.id, draftNumber: draft.number }
        );
      const maxVersion = family.reduce((m, o) => Math.max(m, o.version, versionOfNumber(o.number)), 1);
      // Korzeń rodziny: oferta o numerze bazowym, jeśli jeszcze istnieje.
      const root = family.find((o) => o.number === familyBase(src.number));
      const rootId = root?.id ?? src.id;

      /*
       * O4: nowa wersja to NOWY dokument — dzisiejsza data i ten sam OKRES ważności,
       * co poprzednio (np. 30 dni). Kopiowanie dat robiło z wersji przeterminowanej
       * oferty dokument „po terminie” od pierwszej chwili.
       */
      const today = todayISO();
      const validDays =
        src.validUntil && src.date && src.validUntil >= src.date ? daysBetweenISO(src.date, src.validUntil) : null;
      const newValidUntil = validDays === null ? null : addDaysISO(today, validDays);

      const offer = tx
        .insert(schema.offers)
        .values({
          ...src,
          id: undefined,
          parentId: rootId,
          version: maxVersion + 1,
          number: versionNumber(src.number, maxVersion + 1),
          date: today,
          validUntil: newValidUntil,
          status: "draft",
          sentAt: null,
          orderId: null,
          warehouseDocId: null,
          // Nowa wersja to nieuzgodniony szkic — link klienta NIE MOŻE na nią
          // przeskoczyć, więc tokenu nie kopiujemy. Bez tego spread przenosił
          // `shareToken` i UNIQUE na `offers.share_token` wywalał wersjonowanie
          // każdej udostępnionej oferty — indeks był jedyną rzeczą, która
          // trzymała link przy dokumencie, który klient faktycznie widział.
          shareToken: null,
          createdBy: user?.email ?? null,
          createdAt: undefined,
          updatedAt: undefined,
        } as NewOffer)
        .returning()
        .get();

      const sections = tx
        .select()
        .from(schema.offerSections)
        .where(eq(schema.offerSections.offerId, id))
        .all();
      const items = tx
        .select()
        .from(schema.offerItems)
        .where(eq(schema.offerItems.offerId, id))
        .all();

      /*
       * Opisy kopiujemy Z RODZICA, a nie z biblioteki: nowa wersja ma odtwarzać
       * dokument 1:1, więc wjeżdżają dokładnie te teksty, które klient widział —
       * nawet gdy wzorce w katalogu zdążyły się zmienić.
       */
      const textBlocks = tx
        .select()
        .from(schema.offerTextBlocks)
        .where(eq(schema.offerTextBlocks.offerId, id))
        .orderBy(asc(schema.offerTextBlocks.position), asc(schema.offerTextBlocks.id))
        .all();
      for (const b of textBlocks) {
        tx.insert(schema.offerTextBlocks)
          .values({
            ...b,
            id: undefined,
            offerId: offer.id,
            createdAt: undefined,
            updatedAt: undefined,
          })
          .run();
      }

      const sectionMap = new Map<number, number>();
      for (const s of sections) {
        const copy = tx
          .insert(schema.offerSections)
          .values({ ...s, id: undefined, offerId: offer.id })
          .returning()
          .get();
        sectionMap.set(s.id, copy.id);
      }
      for (const it of items) {
        const newSectionId = sectionMap.get(it.sectionId);
        if (!newSectionId) continue;
        tx.insert(schema.offerItems)
          .values({ ...it, id: undefined, offerId: offer.id, sectionId: newSectionId })
          .run();
      }

      logActivity(tx, {
        entityType: "offer",
        entityId: offer.id,
        objectId: offer.objectId,
        user,
        action: "created",
        summary: `Utworzono wersję ${offer.number} na podstawie ${src.number}`,
      });
      return offer;
    });
    return c.json({ success: true, data: created, message: `Utworzono ${created.number}` }, 201);
  })
);

/** Domyślna ważność oferty wysyłanej bez terminu (O13). */
const DEFAULT_VALIDITY_DAYS = 30;

/** Wysłanie: zapisuje datę i ZAMRAŻA dokument. */
app.post("/:id{[0-9]+}/send", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator oferty");
    let defaultedValidity: string | null = null;
    const updated = db.transaction((tx) => {
      const offer = tx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
      if (!offer) throw new ApiError(404, "Nie znaleziono oferty");
      if (offer.status !== "draft")
        throw new ApiError(409, `Ofertę można wysłać tylko ze szkicu (jest: ${offer.status})`);

      // O6: oferta szansy z kosza — tylko do odczytu.
      assertLeadNotTrashed(tx, offer);

      const items = tx
        .select()
        .from(schema.offerItems)
        .where(eq(schema.offerItems.offerId, id))
        .all();
      if (items.length === 0)
        throw new ApiError(400, "Pusta oferta — dodaj przynajmniej jedną pozycję");

      // O2: ilości niepodzielne PRZED wysłaniem — po wysyłce dokumentu nie da się poprawić.
      const sections = tx.select().from(schema.offerSections).where(eq(schema.offerSections.offerId, id)).all();
      const byId = new Map(sections.map((s) => [s.id, s] as const));
      assertWholeQtySync(
        tx,
        items.filter((i) => {
          const sec = byId.get(i.sectionId);
          return !!sec && (!sec.variantGroup || sec.variantSelected);
        })
      );

      /*
       * O13: minimum dokumentu dla klienta — komu i za ile. Brak terminu ważności
       * nie blokuje (dopisujemy domyślne 30 dni i mówimy o tym), bo dokument bez
       * terminu i tak nie powinien wyjść, a to jedyne pole z rozsądnym domyślnym.
       */
      const problems: string[] = [];
      if (!offer.clientName.trim() && offer.contractorId == null) problems.push("brak klienta (nazwa albo kontrahent z kartoteki)");
      const totals = computeOffer(offer, sections, items);
      if (!(totals.oneTimePayable > 0 || totals.monthlyTotal > 0))
        problems.push("kwota oferty to 0,00 zł — uzupełnij ceny pozycji");
      if (problems.length)
        throw new GateError(400, `Oferty nie da się wysłać: ${problems.join("; ")}`, {
          code: "OFFER_SEND_INCOMPLETE",
          problems,
        });
      const today = todayISO();
      const validUntil = offer.validUntil ?? addDaysISO(today > offer.date ? today : offer.date, DEFAULT_VALIDITY_DAYS);
      defaultedValidity = offer.validUntil == null ? validUntil : null;

      const next = tx
        .update(schema.offers)
        .set({ status: "sent", sentAt: today, validUntil, updatedAt: new Date().toISOString() })
        .where(eq(schema.offers.id, id))
        .returning()
        .get();
      // O9: migawka danych sprzedawcy w chwili wysłania (spółka, „Wykonanie oferty”).
      writeSellerSnapshotSync(tx, next, getUser(c));
      logActivity(tx, {
        entityType: "offer",
        entityId: id,
        objectId: offer.objectId,
        user: getUser(c),
        action: "status_changed",
        field: "status",
        oldValue: offer.status,
        newValue: "sent",
        summary: `Oferta ${offer.number} wysłana do klienta`,
      });
      return next;
    });
    return respond(
      c,
      loadOfferSync(db, updated.id),
      "Oferta oznaczona jako wysłana" +
        (defaultedValidity ? ` — bez terminu ważności, ustawiono ${DEFAULT_VALIDITY_DAYS} dni (do ${defaultedValidity})` : "")
    );
  })
);

/** Odrzucenie przez klienta — też zamyka dokument. */
app.post("/:id{[0-9]+}/reject", async (c) =>
  guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator oferty");
    db.transaction((tx) => {
      const offer = tx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
      if (!offer) throw new ApiError(404, "Nie znaleziono oferty");
      // Odrzucić może tylko klient, a klient widział wyłącznie ofertę WYSŁANĄ.
      // Szkicu nikt nie odrzuca — zamroziłoby to dokument, którego nie było
      // na zewnątrz. Powtórne odrzucenie to tylko drugi wpis w dzienniku.
      if (offer.status !== "sent")
        throw new ApiError(
          409,
          offer.status === "draft"
            ? "Szkic nie był u klienta — nie ma czego odrzucać"
            : `Oferta jest już zamknięta (${offer.status})`
        );
      // U1 (retest 2026-11-28): oferta szansy z kosza jest tylko do odczytu (O6) —
      // także odrzucenie (wcześniej 200, jako jedyna mutacja poza blokadą).
      assertLeadNotTrashed(tx, offer);
      // Token linku kasujemy W TEJ SAMEJ transakcji: publiczny widok nie ma
      // oznaczenia „odrzucona", więc klient wchodzący starym linkiem widziałby
      // dokument wyglądający na aktualny. Link nie wraca — ponowny `share`
      // odrzuconej oferty i tak kończy się 409.
      tx.update(schema.offers)
        .set({ status: "rejected", shareToken: null, updatedAt: new Date().toISOString() })
        .where(eq(schema.offers.id, id))
        .run();
      logActivity(tx, {
        entityType: "offer",
        entityId: id,
        objectId: offer.objectId,
        user: getUser(c),
        action: "status_changed",
        field: "status",
        oldValue: offer.status,
        newValue: "rejected",
        summary: `Oferta ${offer.number} odrzucona przez klienta`,
      });
    });
    return respond(c, loadOfferSync(db, id), "Oferta odrzucona");
  })
);

// ---------------------------------------------------------------------------
// SEKCJE
// ---------------------------------------------------------------------------

function loadEditableOfferSync(tx: Tx, id: number): Offer {
  const offer = tx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
  if (!offer) throw new ApiError(404, "Nie znaleziono oferty");
  assertEditable(offer, tx);
  return offer;
}

function nextSectionPositionSync(tx: Tx, offerId: number): number {
  const rows = tx
    .select()
    .from(schema.offerSections)
    .where(eq(schema.offerSections.offerId, offerId))
    .all();
  return rows.length + 1;
}

/**
 * Dodanie sekcji. Z `packageId` sekcja powstaje z pakietu i od razu dostaje
 * rozwinięte pozycje; bez niego to pusta grupa do ręcznego wypełnienia.
 */
app.post("/:id{[0-9]+}/sections", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const b = body as Record<string, unknown>;
    const packageId = optId(b.packageId, "identyfikator pakietu");
    const paramValues = parseParamValues(JSON.stringify(b.params ?? {}));
    /** R7 (bugfixy po 1.26.2): ilości zaokrąglone w górę — mówimy o nich w odpowiedzi. */
    const warnings: string[] = [];

    const created = db.transaction((tx) => {
      const offer = loadEditableOfferSync(tx, offerId);
      const { values } = getCompanyConfig();

      let pkg = null;
      let drafts: OfferItemDraft[] = [];
      if (packageId !== null) {
        pkg = tx
          .select()
          .from(schema.offerPackages)
          .where(eq(schema.offerPackages.id, packageId))
          .all()[0];
        if (!pkg) throw new ApiError(404, "Nie znaleziono pakietu");
        const pkgItems = tx
          .select()
          .from(schema.offerPackageItems)
          .where(eq(schema.offerPackageItems.packageId, packageId))
          .all();
        const expanded = expandPackage(
          pkg,
          pkgItems,
          paramValues,
          priceSourceSync(tx, values.warehouseMarkup)
        );
        // Pozycja bez znanej ceny wchodziła na ofertę po 0 zł — czyli firma
        // oddawała sprzęt za darmo, bez jednego ostrzeżenia. Cena 0 WPISANA
        // w kartotece jest znana i przechodzi; tu chodzi o brak jakiejkolwiek.
        if (expanded.missingPrices.length)
          throw new ApiError(
            400,
            `Brak ceny w kartotece: ${expanded.missingPrices.join(", ")} — uzupełnij ją przed dodaniem pakietu`
          );
        /*
         * O2 + R7 (bugfixy po 1.26.2): pakiet z `qtyRound: none` potrafi dać 1,5 szt.
         * Wcześniej dodanie odrzucało cały pakiet (400) — teraz, spójnie z ofertą
         * z projektu (`/from-monitoring`), ilość TOWARU w jednostce niepodzielnej
         * zaokrąglamy w górę i mówimy o tym w `warnings` (front pokazuje komunikat).
         * Ręcznie wpisana ilość pozycji dalej musi być całkowita (POST/PUT pozycji).
         */
        drafts = roundUpProjectDraftQtys(expanded.drafts, warnings);
      }

      /*
       * WYŁĄCZNOŚĆ WARIANTU pilnowana już przy DODAWANIU, nie dopiero przy
       * edycji. Wcześniej dwie sekcje wrzucone do tej samej grupy przez POST
       * były obie „wybrane" i obie wchodziły do sumy — czyli oferta z dwoma
       * alternatywnymi rejestratorami liczyła oba, i dało się ją tak wysłać.
       * Nowa sekcja w zajętej grupie dołącza jako NIEWYBRANA; wybór jest
       * świadomym kliknięciem w edytorze.
       */
      const variantGroup = str(b.variantGroup) || null;
      const groupHasSelected =
        variantGroup !== null &&
        tx
          .select({ id: schema.offerSections.id })
          .from(schema.offerSections)
          .where(
            and(
              eq(schema.offerSections.offerId, offerId),
              eq(schema.offerSections.variantGroup, variantGroup),
              eq(schema.offerSections.variantSelected, true)
            )
          )
          .all().length > 0;

      const section = tx
        .insert(schema.offerSections)
        .values({
          offerId,
          position: nextSectionPositionSync(tx, offerId),
          category: oneOf(
            b.category,
            OFFER_SECTION_CATEGORIES,
            (pkg?.category ?? "inne") as OfferSectionCategory
          ),
          title: str(b.title) || pkg?.name || "Nowa sekcja",
          packageId,
          params: JSON.stringify(paramValues),
          isOptional: Boolean(b.isOptional),
          variantGroup,
          variantSelected: groupHasSelected
            ? false
            : b.variantSelected === undefined
              ? true
              : Boolean(b.variantSelected),
          notes: str(b.notes) || null,
        })
        .returning()
        .get();

      drafts.forEach((d) => {
        tx.insert(schema.offerItems)
          .values({ ...d, offerId, sectionId: section.id })
          .run();
      });

      logActivity(tx, {
        entityType: "offer",
        entityId: offerId,
        objectId: offer.objectId,
        user: getUser(c),
        action: "updated",
        summary: pkg
          ? `Dodano pakiet „${pkg.name}” (${drafts.length} poz.) do oferty ${offer.number}`
          : `Dodano sekcję „${section.title}” do oferty ${offer.number}`,
      });
      return section;
    });

    return respondWithWarnings(c, loadOfferSync(db, offerId), `Dodano sekcję „${created.title}”`, warnings, 201);
  });
});

app.put("/:id{[0-9]+}/sections/:sid{[0-9]+}", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const sid = requireId(c.req.param("sid"), "identyfikator sekcji");
    db.transaction((tx) => {
      const offer = loadEditableOfferSync(tx, offerId);
      const section = tx
        .select()
        .from(schema.offerSections)
        .where(and(eq(schema.offerSections.id, sid), eq(schema.offerSections.offerId, offerId)))
        .all()[0];
      if (!section) throw new ApiError(404, "Nie znaleziono sekcji");

      const variantGroup =
        body.variantGroup === undefined ? section.variantGroup : str(body.variantGroup) || null;
      /*
       * Wyjście z grupy wariantów zawsze WŁĄCZA sekcję do sum. Bez tego flaga
       * `variantSelected = false` zostawała na sekcji, która nie jest już
       * wariantem, i wtedy `sectionCounts` przestawało ją honorować — kwota
       * oferty rosła o odrzucony wariant w reakcji na „usuń z grupy", cicho.
       * Teraz operacja znaczy jedno: ta sekcja jest zwykłą częścią oferty.
       */
      const leavingGroup = section.variantGroup !== null && variantGroup === null;
      const variantSelected = leavingGroup
        ? true
        : body.variantSelected === undefined
          ? section.variantSelected
          : Boolean(body.variantSelected);

      // W grupie musi zostać dokładnie jeden wybrany — odznaczenie ostatniego
      // wyrzuciłoby pozycje z sum i z opcji naraz, czyli zniknęłyby z dokumentu.
      if (variantGroup && !variantSelected && section.variantSelected) {
        const others = tx
          .select({ id: schema.offerSections.id })
          .from(schema.offerSections)
          .where(
            and(
              eq(schema.offerSections.offerId, offerId),
              eq(schema.offerSections.variantGroup, variantGroup),
              eq(schema.offerSections.variantSelected, true),
              ne(schema.offerSections.id, sid)
            )
          )
          .all();
        if (others.length === 0)
          throw new ApiError(
            400,
            `„${section.title}" to jedyny wybrany wariant w grupie „${variantGroup}" — wskaż inny zamiast odznaczać ten`
          );
      }

      tx.update(schema.offerSections)
        .set({
          title: body.title === undefined ? section.title : str(body.title),
          category: oneOf(body.category, OFFER_SECTION_CATEGORIES, section.category),
          isOptional:
            body.isOptional === undefined ? section.isOptional : Boolean(body.isOptional),
          variantGroup,
          variantSelected,
          notes: body.notes === undefined ? section.notes : str(body.notes) || null,
        })
        .where(eq(schema.offerSections.id, sid))
        .run();

      // W grupie wariantów wybrana może być tylko JEDNA sekcja — inaczej do sum
      // weszłyby obie alternatywy naraz i oferta podwoiłaby rejestrator.
      if (variantGroup && variantSelected) {
        tx.update(schema.offerSections)
          .set({ variantSelected: false })
          .where(
            and(
              eq(schema.offerSections.offerId, offerId),
              eq(schema.offerSections.variantGroup, variantGroup)
            )
          )
          .run();
        tx.update(schema.offerSections)
          .set({ variantSelected: true })
          .where(eq(schema.offerSections.id, sid))
          .run();
      }
      // O18: zmiana sekcji (tytuł, opcja, wariant) zmienia kwotę dokumentu — ślad w dzienniku.
      const after = tx.select().from(schema.offerSections).where(eq(schema.offerSections.id, sid)).get();
      if (after) {
        const changed = (["title", "category", "isOptional", "variantGroup", "variantSelected", "notes"] as const)
          .filter((k) => after[k] !== section[k])
          .map((k) => `${SECTION_FIELD_LABELS[k]}: ${fmtLog(section[k])} → ${fmtLog(after[k])}`);
        if (changed.length)
          logActivity(tx, {
            entityType: "offer",
            entityId: offerId,
            objectId: offer.objectId,
            user: getUser(c),
            action: "updated",
            field: "section",
            summary: `Zmieniono sekcję „${after.title}” w ofercie ${offer.number} (${changed.join(", ")})`,
          });
      }
    });
    return respond(c, loadOfferSync(db, offerId), "Sekcja zapisana");
  });
});

app.delete("/:id{[0-9]+}/sections/:sid{[0-9]+}", async (c) =>
  guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const sid = requireId(c.req.param("sid"), "identyfikator sekcji");
    db.transaction((tx) => {
      const offer = loadEditableOfferSync(tx, offerId);
      const section = tx
        .select()
        .from(schema.offerSections)
        .where(and(eq(schema.offerSections.id, sid), eq(schema.offerSections.offerId, offerId)))
        .all()[0];
      if (!section) throw new ApiError(404, "Nie znaleziono sekcji");
      const count = tx
        .select({ id: schema.offerItems.id })
        .from(schema.offerItems)
        .where(eq(schema.offerItems.sectionId, sid))
        .all().length;
      // Pozycje lecą kaskadą po `section_id`.
      tx.delete(schema.offerSections).where(eq(schema.offerSections.id, sid)).run();

      /*
       * ŚLAD PO KASOWANIU. Dodawanie sekcji zapisywało się w dzienniku, a
       * usuwanie nie — po zniknięciu całej sekcji z oferty nie dało się
       * ustalić ani kiedy, ani kto. To najbardziej nieodwracalna operacja
       * w tym module, więc ma zostawiać wpis jak każda inna.
       */
      logActivity(tx, {
        entityType: "offer",
        entityId: offerId,
        objectId: offer.objectId,
        user: getUser(c),
        action: "updated",
        summary: `Usunięto sekcję „${section.title}" (${count} poz.) z oferty ${offer.number}`,
      });
    });
    return respond(c, loadOfferSync(db, offerId), "Sekcja usunięta");
  })
);

/**
 * PRZELICZENIE SEKCJI dla nowej wartości parametru — „było 8 kamer, jest 20".
 *
 * Sekcja pamięta parametry, którymi rozwinięto pakiet (`offer_sections.params`),
 * ale do tej pory nie dało się ich zmienić: trzeba było usunąć sekcję i dodać
 * pakiet od nowa. Przy SLOTACH to za mało — zmiana liczby kamer ma podmienić
 * rejestrator na inny model, a nie tylko przeskalować ilości.
 *
 * Pozycje sekcji lecą w całości i wracają z pakietu: to jest przeliczenie
 * PRZEPISU, nie łatanie różnic. Ręczne poprawki w tej sekcji przepadają i front
 * pyta o to wprost przed wywołaniem.
 */
app.post("/:id{[0-9]+}/sections/:sid{[0-9]+}/reexpand", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const sid = requireId(c.req.param("sid"), "identyfikator sekcji");
    const b = body as Record<string, unknown>;
    const paramValues = parseParamValues(JSON.stringify(b.params ?? {}));
    const warnings: string[] = [];

    db.transaction((tx) => {
      const offer = loadEditableOfferSync(tx, offerId);
      const section = tx
        .select()
        .from(schema.offerSections)
        .where(and(eq(schema.offerSections.id, sid), eq(schema.offerSections.offerId, offerId)))
        .all()[0];
      if (!section) throw new ApiError(404, "Nie znaleziono sekcji");
      if (section.packageId === null)
        throw new ApiError(
          400,
          `Sekcja „${section.title}" nie pochodzi z pakietu — nie ma czego przeliczyć`
        );

      const pkg = tx
        .select()
        .from(schema.offerPackages)
        .where(eq(schema.offerPackages.id, section.packageId))
        .all()[0];
      if (!pkg)
        throw new ApiError(404, "Pakiet, z którego powstała sekcja, już nie istnieje");

      const pkgItems = tx
        .select()
        .from(schema.offerPackageItems)
        .where(eq(schema.offerPackageItems.packageId, pkg.id))
        .all();
      const { values } = getCompanyConfig();
      const expanded = expandPackage(
        pkg,
        pkgItems,
        paramValues,
        priceSourceSync(tx, values.warehouseMarkup)
      );
      if (expanded.missingPrices.length)
        throw new ApiError(
          400,
          `Brak ceny w kartotece: ${expanded.missingPrices.join(", ")} — uzupełnij ją przed przeliczeniem`
        );
      // R7: jak przy dodaniu pakietu — ułamek w jednostce niepodzielnej w górę, z informacją.
      const drafts = roundUpProjectDraftQtys(expanded.drafts, warnings);

      tx.delete(schema.offerItems).where(eq(schema.offerItems.sectionId, sid)).run();
      drafts.forEach((d) => {
        tx.insert(schema.offerItems)
          .values({ ...d, offerId, sectionId: sid })
          .run();
      });
      tx.update(schema.offerSections)
        .set({ params: JSON.stringify(paramValues) })
        .where(eq(schema.offerSections.id, sid))
        .run();

      // W podsumowaniu zmiany liczy się wartość PARAMETRU, nie liczba pozycji —
      // po niej poznaje się, dlaczego kwota sekcji podskoczyła.
      const describe = (raw: string) => {
        const v = parseParamValues(raw);
        const parts = Object.entries(v).map(([k, n]) => `${k}: ${n}`);
        return parts.length ? parts.join(", ") : "bez parametrów";
      };
      logActivity(tx, {
        entityType: "offer",
        entityId: offerId,
        objectId: offer.objectId,
        user: getUser(c),
        action: "updated",
        summary:
          `Przeliczono sekcję „${section.title}" w ofercie ${offer.number} ` +
          `(${describe(section.params)} → ${describe(JSON.stringify(paramValues))}), ` +
          `${expanded.drafts.length} poz.`,
      });
    });

    return respondWithWarnings(c, loadOfferSync(db, offerId), "Sekcja przeliczona", warnings);
  });
});

/** Zapis sekcji jako pakiet wielokrotnego użytku (tryb sztywny). */
app.post("/:id{[0-9]+}/sections/:sid{[0-9]+}/save-as-package", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const sid = requireId(c.req.param("sid"), "identyfikator sekcji");
    const created = db.transaction((tx) => {
      const section = tx
        .select()
        .from(schema.offerSections)
        .where(and(eq(schema.offerSections.id, sid), eq(schema.offerSections.offerId, offerId)))
        .all()[0];
      if (!section) throw new ApiError(404, "Nie znaleziono sekcji");
      const items = tx
        .select()
        .from(schema.offerItems)
        .where(eq(schema.offerItems.sectionId, sid))
        .orderBy(asc(schema.offerItems.position))
        .all();
      if (items.length === 0) throw new ApiError(400, "Pusta sekcja — nie ma czego zapisać");

      const name = str((body as Record<string, unknown>).name) || section.title || "Nowy pakiet";
      const pkg = tx
        .insert(schema.offerPackages)
        .values({
          name,
          category: section.category,
          manufacturer: str((body as Record<string, unknown>).manufacturer) || null,
          description: `Zapisano z oferty (sekcja „${section.title}”)`,
          // Sztywny: przepisujemy konkretne ilości. Parametryzację (np. „na każde
          // 8 kamer”) trzeba dodać świadomie w edytorze pakietu — zgadywanie
          // reguły skalowania z jednej sekcji dawałoby losowe wyniki.
          mode: "fixed",
          params: "[]",
        })
        .returning()
        .get();

      items.forEach((it, i) => {
        tx.insert(schema.offerPackageItems)
          .values({
            packageId: pkg.id,
            position: i + 1,
            source: it.source,
            warehouseItemId: it.warehouseItemId,
            serviceId: it.serviceId,
            name: it.name,
            unit: it.unit,
            kind: it.kind,
            billing: it.billing,
            qtyBase: it.qty,
            qtyPerParam: 0,
            paramKey: null,
            qtyRound: "none",
            // Cena zostaje wolna: pakiet ma brać AKTUALNE ceny z kartotek,
            // inaczej zapisany dziś zestaw sprzedawałby po cenach z zeszłego roku.
            unitPriceOverride: null,
          })
          .run();
      });

      logActivity(tx, {
        entityType: "offer_package",
        entityId: pkg.id,
        user: getUser(c),
        action: "created",
        summary: `Zapisano pakiet „${pkg.name}” z oferty`,
      });
      return pkg;
    });
    return c.json(
      { success: true, data: created, message: `Zapisano pakiet „${created.name}”` },
      201
    );
  });
});

// ---------------------------------------------------------------------------
// OPISY NA OFERCIE — bloki tekstu; treść to KOPIA wzorca, nie odwołanie do niego
// ---------------------------------------------------------------------------

function nextTextBlockPositionSync(tx: Tx, offerId: number): number {
  const rows = tx
    .select({ position: schema.offerTextBlocks.position })
    .from(schema.offerTextBlocks)
    .where(eq(schema.offerTextBlocks.offerId, offerId))
    .all();
  return rows.reduce((max, r) => Math.max(max, r.position), 0) + 1;
}

function loadTextBlockSync(tx: Tx, offerId: number, tid: number) {
  const block = tx
    .select()
    .from(schema.offerTextBlocks)
    .where(
      and(eq(schema.offerTextBlocks.id, tid), eq(schema.offerTextBlocks.offerId, offerId))
    )
    .all()[0];
  if (!block) throw new ApiError(404, "Nie znaleziono opisu w tej ofercie");
  return block;
}

/**
 * Dołożenie opisu. Z `textId` treść przychodzi z biblioteki, bez niego powstaje
 * pusty blok do napisania ręcznie.
 */
app.post("/:id{[0-9]+}/texts", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const b = body as Record<string, unknown>;
    const textId = optId(b.textId, "identyfikator opisu");

    db.transaction((tx) => {
      loadEditableOfferSync(tx, offerId);

      let tpl: OfferText | null = null;
      if (textId !== null) {
        tpl =
          tx
            .select()
            .from(schema.offerTexts)
            .where(eq(schema.offerTexts.id, textId))
            .all()[0] ?? null;
        if (!tpl) throw new ApiError(404, "Nie znaleziono opisu");
      }

      tx.insert(schema.offerTextBlocks)
        .values({
          offerId,
          textId,
          // Treść wzorca KOPIUJEMY; pola podane wprost w ciele mają
          // pierwszeństwo, bo tekst często dostosowuje się do klienta.
          title: patchText(b.title, "Nagłówek opisu", tpl?.title ?? ""),
          body: patchText(b.body, "Treść opisu", tpl?.body ?? ""),
          position: nextTextBlockPositionSync(tx, offerId),
        })
        .run();
    });

    return respond(c, loadOfferSync(db, offerId), "Opis dodany", 201);
  });
});

app.put("/:id{[0-9]+}/texts/:tid{[0-9]+}", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const tid = requireId(c.req.param("tid"), "identyfikator opisu");
    db.transaction((tx) => {
      loadEditableOfferSync(tx, offerId);
      const block = loadTextBlockSync(tx, offerId, tid);
      // Patch CZĄSTKOWY: pominięte pole zostaje takie, jakie było — front
      // zapisuje sam nagłówek albo samą treść, zależnie od pola w edytorze.
      tx.update(schema.offerTextBlocks)
        .set({
          title: patchText(body.title, "Nagłówek opisu", block.title),
          body: patchText(body.body, "Treść opisu", block.body),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(schema.offerTextBlocks.id, tid))
        .run();
    });
    return respond(c, loadOfferSync(db, offerId), "Opis zapisany");
  });
});

app.delete("/:id{[0-9]+}/texts/:tid{[0-9]+}", async (c) =>
  guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const tid = requireId(c.req.param("tid"), "identyfikator opisu");
    db.transaction((tx) => {
      loadEditableOfferSync(tx, offerId);
      loadTextBlockSync(tx, offerId, tid);
      tx.delete(schema.offerTextBlocks).where(eq(schema.offerTextBlocks.id, tid)).run();
    });
    return respond(c, loadOfferSync(db, offerId), "Opis usunięty");
  })
);

/** Nowa kolejność opisów na dokumencie — `ids` w kolejności docelowej. */
app.post("/:id{[0-9]+}/texts/reorder", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const raw = (body as Record<string, unknown>).ids;
    if (!Array.isArray(raw))
      throw new ApiError(400, "Podaj listę identyfikatorów opisów w nowej kolejności");
    const ids = raw.map((v: unknown) => requireId(String(v), "identyfikator opisu"));
    if (new Set(ids).size !== ids.length)
      throw new ApiError(400, "Ten sam opis wystąpił w kolejności dwa razy");

    db.transaction((tx) => {
      loadEditableOfferSync(tx, offerId);
      const current = tx
        .select({ id: schema.offerTextBlocks.id })
        .from(schema.offerTextBlocks)
        .where(eq(schema.offerTextBlocks.offerId, offerId))
        .all();
      const known = new Set(current.map((b) => b.id));
      const foreign = ids.filter((id) => !known.has(id));
      if (foreign.length)
        throw new ApiError(
          400,
          `Opis ${foreign.join(", ")} nie należy do tej oferty`
        );
      /*
       * Lista musi być KOMPLETNA. Przy niepełnej przestawilibyśmy część bloków,
       * a reszta zostałaby ze starymi numerami — kolejność na wydruku wyszłaby
       * z przemieszania obu, czyli losowa.
       */
      if (ids.length !== current.length)
        throw new ApiError(
          400,
          `Kolejność musi objąć wszystkie opisy oferty (${current.length}), a przysłano ${ids.length}`
        );

      ids.forEach((id, i) => {
        tx.update(schema.offerTextBlocks)
          .set({ position: i + 1, updatedAt: new Date().toISOString() })
          .where(eq(schema.offerTextBlocks.id, id))
          .run();
      });
    });
    return respond(c, loadOfferSync(db, offerId), "Kolejność opisów zapisana");
  });
});

// ---------------------------------------------------------------------------
// POZYCJE
// ---------------------------------------------------------------------------

/** Etykiety pól do opisu zmian w dzienniku (O18). */
const ITEM_FIELD_LABELS = {
  name: "nazwa",
  unit: "j.m.",
  qty: "ilość",
  kind: "rodzaj",
  billing: "rozliczenie",
  unitPrice: "cena",
  discountPct: "rabat %",
  isOptional: "opcja",
} as const;

const SECTION_FIELD_LABELS = {
  title: "tytuł",
  category: "kategoria",
  isOptional: "opcjonalna",
  variantGroup: "grupa wariantów",
  variantSelected: "wybrany wariant",
  notes: "uwagi",
} as const;

/** Wartość do opisu w dzienniku: liczby z przecinkiem, bool po polsku, pusto = „—”. */
function fmtLog(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "tak" : "nie";
  if (typeof v === "number") return String(v).replace(".", ",");
  return String(v);
}

app.post("/:id{[0-9]+}/items", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const sectionId = optId(body.sectionId, "identyfikator sekcji");
    if (sectionId === null) throw new ApiError(400, "Wskaż sekcję, do której trafia pozycja");
    const costsAllowed = canSeeCosts(c);

    db.transaction((tx) => {
      const offer = loadEditableOfferSync(tx, offerId);
      const section = tx
        .select()
        .from(schema.offerSections)
        .where(
          and(eq(schema.offerSections.id, sectionId), eq(schema.offerSections.offerId, offerId))
        )
        .all()[0];
      if (!section) throw new ApiError(404, "Nie znaleziono sekcji w tej ofercie");

      const source = oneOf(body.source, OFFER_ITEM_SOURCES, "manual");
      const warehouseItemId = source === "warehouse" ? optId(body.warehouseItemId, "towar") : null;
      const serviceId = source === "service" ? optId(body.serviceId, "identyfikator usługi") : null;
      if (source === "warehouse" && warehouseItemId === null)
        throw new ApiError(400, "Wskaż towar z magazynu");
      if (source === "service" && serviceId === null) throw new ApiError(400, "Wskaż usługę");

      const { values } = getCompanyConfig();
      const src = priceSourceSync(tx, values.warehouseMarkup);
      const refId = source === "warehouse" ? warehouseItemId : serviceId;
      const label = src.label(source, refId);

      const name = str(body.name) || label?.name || "";
      if (!name) throw new ApiError(400, "Pozycja musi mieć nazwę");
      // Rozliczenie wynika z rodzaju (docs/PAKIETY-ROZLICZENIE-2026-11-30.md).
      // Pominięte pole dopasowuje się do podanego; sprzeczna para → 400.
      const billingGiven = body.billing !== undefined && body.billing !== null && body.billing !== "";
      const kind = oneOf(
        body.kind,
        OFFER_ITEM_KINDS,
        body.kind === undefined && billingGiven && str(body.billing) === "monthly" ? "subscription" : "material"
      );
      const billing = billingGiven
        ? oneOf(body.billing, OFFER_ITEM_BILLINGS, "one_time")
        : forcedBilling(kind) ?? "one_time";
      const ruleErr = billingRuleError(kind, billing, `Pozycja „${name}”: `);
      if (ruleErr) throw new ApiError(400, ruleErr);
      const qty = qtyNum(body.qty, "Ilość", 1) ?? 1;
      // O2: ilość niepodzielna sprawdzana przy zapisie, nie dopiero przy akceptacji.
      assertWholeQtySync(tx, [{ name, qty, source, warehouseItemId }]);

      const count = tx
        .select()
        .from(schema.offerItems)
        .where(eq(schema.offerItems.offerId, offerId))
        .all().length;

      const inserted = tx.insert(schema.offerItems)
        .values({
          offerId,
          sectionId,
          position: count + 1,
          source,
          warehouseItemId,
          serviceId,
          name,
          unit: str(body.unit) || label?.unit || "szt",
          qty,
          kind,
          billing,
          // Domyślnie ceny z kartoteki; jawnie podane w body mają pierwszeństwo.
          // O12: koszt z ciała tylko od konta, które koszty WIDZI — inaczej kartoteka.
          unitCost:
            body.unitCost === undefined || !costsAllowed ? src.cost(source, refId) : amountNum(body.unitCost, "Koszt"),
          unitPrice:
            body.unitPrice === undefined
              ? src.price(source, refId) ?? 0
              : amountNum(body.unitPrice, "Cena", 0) ?? 0,
          discountPct: pct(body.discountPct, "Rabat pozycji"),
          isOptional: Boolean(body.isOptional),
        })
        .returning()
        .get();
      // O18: ślad dodania pozycji (kto, co, za ile).
      logActivity(tx, {
        entityType: "offer",
        entityId: offerId,
        objectId: offer.objectId,
        user: getUser(c),
        action: "updated",
        field: "item",
        summary: `Dodano pozycję „${inserted.name}” (${fmtLog(inserted.qty)} ${inserted.unit} × ${fmtLog(inserted.unitPrice)} zł) do oferty ${offer.number}`,
      });
    });

    return respond(c, loadOfferSync(db, offerId), "Pozycja dodana", 201);
  });
});

app.put("/:id{[0-9]+}/items/:iid{[0-9]+}", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const iid = requireId(c.req.param("iid"), "identyfikator pozycji");
    const costsAllowed = canSeeCosts(c);
    db.transaction((tx) => {
      const offer = loadEditableOfferSync(tx, offerId);
      const item = tx
        .select()
        .from(schema.offerItems)
        .where(and(eq(schema.offerItems.id, iid), eq(schema.offerItems.offerId, offerId)))
        .all()[0];
      if (!item) throw new ApiError(404, "Nie znaleziono pozycji");
      const nextQty = body.qty === undefined ? item.qty : qtyNum(body.qty, "Ilość", item.qty) ?? item.qty;
      // Rozliczenie wynika z rodzaju. Zmiana samego rodzaju przestawia rozliczenie;
      // sprzeczna para → 400. Pozycja sprzed reguły (np. Robocizna miesięcznie)
      // edytuje się dalej (ilość, cena), dopóki nikt nie rusza rodzaju/rozliczenia.
      const nextKind = body.kind === undefined ? item.kind : oneOf(body.kind, OFFER_ITEM_KINDS, item.kind);
      const nextBilling =
        body.billing !== undefined && body.billing !== null && body.billing !== ""
          ? oneOf(body.billing, OFFER_ITEM_BILLINGS, item.billing)
          : nextKind !== item.kind
            ? forcedBilling(nextKind) ?? item.billing
            : item.billing;
      if (nextKind !== item.kind || nextBilling !== item.billing) {
        const ruleErr = billingRuleError(nextKind, nextBilling, `Pozycja „${item.name}”: `);
        if (ruleErr) throw new ApiError(400, ruleErr);
      }
      // O2: ilość niepodzielna — przy zapisie, z nazwą pozycji.
      assertWholeQtySync(tx, [{ ...item, qty: nextQty }]);

      tx.update(schema.offerItems)
        .set({
          name: body.name === undefined ? item.name : str(body.name) || item.name,
          unit: body.unit === undefined ? item.unit : str(body.unit) || item.unit,
          qty: nextQty,
          kind: nextKind,
          billing: nextBilling,
          // `null` czyści koszt („nieznany”); pominięte pole nic nie zmienia.
          // O12: konto bez klucza kosztów nie zmienia kosztu (pole ignorowane).
          unitCost:
            body.unitCost === undefined || !costsAllowed
              ? item.unitCost
              : body.unitCost === null
                ? null
                : amountNum(body.unitCost, "Koszt"),
          unitPrice:
            body.unitPrice === undefined
              ? item.unitPrice
              : amountNum(body.unitPrice, "Cena", item.unitPrice) ?? item.unitPrice,
          discountPct:
            body.discountPct === undefined
              ? item.discountPct
              : pct(body.discountPct, "Rabat pozycji"),
          isOptional:
            body.isOptional === undefined ? item.isOptional : Boolean(body.isOptional),
        })
        .where(eq(schema.offerItems.id, iid))
        .run();
      // O18: zmiany pozycji w dzienniku — pole po polu, tylko to, co się zmieniło.
      const after = tx.select().from(schema.offerItems).where(eq(schema.offerItems.id, iid)).get();
      if (after) {
        const keys = (["name", "unit", "qty", "kind", "billing", "unitPrice", "discountPct", "isOptional"] as const).filter(
          (k) => after[k] !== item[k]
        );
        const parts = keys.map((k) => `${ITEM_FIELD_LABELS[k]}: ${fmtLog(item[k])} → ${fmtLog(after[k])}`);
        // Koszt — bez kwot w opisie (dziennik czytają też konta bez klucza kosztów).
        if (after.unitCost !== item.unitCost) parts.push("koszt jedn. zmieniony");
        if (parts.length)
          logActivity(tx, {
            entityType: "offer",
            entityId: offerId,
            objectId: offer.objectId,
            user: getUser(c),
            action: "updated",
            field: "item",
            summary: `Zmieniono pozycję „${after.name}” w ofercie ${offer.number} (${parts.join(", ")})`,
          });
      }
    });
    return respond(c, loadOfferSync(db, offerId), "Pozycja zapisana");
  });
});

app.delete("/:id{[0-9]+}/items/:iid{[0-9]+}", async (c) =>
  guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const iid = requireId(c.req.param("iid"), "identyfikator pozycji");
    db.transaction((tx) => {
      const offer = loadEditableOfferSync(tx, offerId);
      const item = tx
        .select()
        .from(schema.offerItems)
        .where(and(eq(schema.offerItems.id, iid), eq(schema.offerItems.offerId, offerId)))
        .all()[0];
      if (!item) throw new ApiError(404, "Nie znaleziono pozycji");
      tx.delete(schema.offerItems).where(eq(schema.offerItems.id, iid)).run();
      // O18: ślad po usunięciu pozycji.
      logActivity(tx, {
        entityType: "offer",
        entityId: offerId,
        objectId: offer.objectId,
        user: getUser(c),
        action: "updated",
        field: "item",
        summary: `Usunięto pozycję „${item.name}” (${fmtLog(item.qty)} ${item.unit} × ${fmtLog(item.unitPrice)} zł) z oferty ${offer.number}`,
      });
    });
    return respond(c, loadOfferSync(db, offerId), "Pozycja usunięta");
  })
);

/**
 * Aktualizacja cen wg AKTUALNYCH kartotek.
 *
 * Pozycje są migawkami (i tak ma zostać), ale szkic sprzed miesiąca potrafi
 * mieć nieaktualne ceny. To jawna, ręczna akcja — nigdy nie dzieje się sama,
 * żeby oferta nie zmieniła kwoty między obejrzeniem a wydrukiem.
 */

/** Jedna pozycja, którą aktualizacja by ruszyła — z ceną „przed" i „po". */
export interface RepriceChange {
  itemId: number;
  sectionTitle: string;
  name: string;
  unit: string;
  qty: number;
  oldUnitPrice: number;
  newUnitPrice: number;
  oldUnitCost: number | null;
  newUnitCost: number | null;
}

/**
 * Co aktualizacja by zmieniła — bez zapisu.
 *
 * Ta sama funkcja karmi podgląd w modalu i właściwy zapis, więc lista pokazana
 * użytkownikowi nie może się rozjechać z tym, co naprawdę wejdzie do bazy.
 */
function repriceChangesSync(dbx: DbOrTx, offerId: number): RepriceChange[] {
  const { values } = getCompanyConfig();
  const src = priceSourceSync(dbx, values.warehouseMarkup);
  const titles = new Map(
    dbx
      .select()
      .from(schema.offerSections)
      .where(eq(schema.offerSections.offerId, offerId))
      .all()
      .map((s) => [s.id, s.title] as const)
  );
  const items = dbx
    .select()
    .from(schema.offerItems)
    .where(eq(schema.offerItems.offerId, offerId))
    .orderBy(asc(schema.offerItems.position), asc(schema.offerItems.id))
    .all();

  const out: RepriceChange[] = [];
  for (const it of items) {
    if (it.source === "manual") continue; // ręcznej pozycji nie ma z czego przeliczyć
    const refId = it.source === "warehouse" ? it.warehouseItemId : it.serviceId;
    const price = src.price(it.source, refId);
    const cost = src.cost(it.source, refId);
    if (price === null) continue; // źródło zniknęło — zostawiamy migawkę
    // Koszt porównujemy z tą samą tolerancją co cenę — oba przechodzą przez
    // round2 i marżę, więc `===` na floatach zgłaszało „zmianę" o 1e-13.
    // `null` z kartoteki znaczy „brak informacji o koszcie", NIE „koszt
    // zniknął": pozycja zachowuje swój koszt (także 0), a sam brak nie jest
    // zmianą. Wcześniej porównanie `0 === null` zgłaszało zmianę i reprice
    // przepisywał znany koszt na null, psując marżę oferty.
    const nextCost = cost === null ? it.unitCost : cost;
    const costSame =
      nextCost === null || it.unitCost === null
        ? nextCost === it.unitCost
        : Math.abs(nextCost - it.unitCost) < 0.005;
    if (Math.abs(price - it.unitPrice) < 0.005 && costSame) continue;
    out.push({
      itemId: it.id,
      sectionTitle: titles.get(it.sectionId) ?? "",
      name: it.name,
      unit: it.unit,
      qty: it.qty,
      oldUnitPrice: it.unitPrice,
      newUnitPrice: price,
      oldUnitCost: it.unitCost,
      newUnitCost: nextCost,
    });
  }
  return out;
}

/** Podgląd przed zapisem — lista pozycji „z czego na co". */
app.get("/:id{[0-9]+}/reprice-preview", async (c) =>
  guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const offer = db.select().from(schema.offers).where(eq(schema.offers.id, offerId)).all()[0];
    if (!offer) throw new ApiError(404, "Nie znaleziono oferty");
    assertEditable(offer);
    return respond(c, repriceChangesSync(db, offerId));
  })
);

/**
 * Zapis aktualizacji. Bez ciała bierze wszystkie pozycje; z `itemIds` — tylko
 * wskazane, bo modal pozwala zaktualizować pojedynczy wiersz (jedna cena
 * podskoczyła, a reszty handlowiec nie chce ruszać przed wysyłką).
 */
app.post("/:id{[0-9]+}/reprice", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const offerId = requireId(c.req.param("id"), "identyfikator oferty");
    const rawIds = (body as Record<string, unknown>).itemIds;
    // Klucz obecny, ale nie lista → błąd, nie „wszystkie pozycje". Literówka
    // w kliencie nie może po cichu przepisać cen w całej ofercie.
    if (rawIds !== undefined && !Array.isArray(rawIds))
      throw new ApiError(400, "itemIds musi być listą identyfikatorów");
    // Pusta lista to NIE „wszystkie": klient, który odfiltrował wszystko
    // (np. odznaczył każdy wiersz w modalu), dostawał przeliczenie całej
    // oferty. Kontrakt: brak klucza = całość, klucz = niepusta lista.
    if (Array.isArray(rawIds) && rawIds.length === 0)
      throw new ApiError(
        400,
        "itemIds: pusta lista — pomiń pole, żeby przeliczyć całą ofertę"
      );
    const only = Array.isArray(rawIds)
      ? new Set(rawIds.map((v: unknown) => requireId(String(v), "identyfikator pozycji")))
      : null;

    const changes = db.transaction((tx) => {
      const offer = loadEditableOfferSync(tx, offerId);
      const list = repriceChangesSync(tx, offerId).filter(
        (ch) => only === null || only.has(ch.itemId)
      );

      for (const ch of list) {
        tx.update(schema.offerItems)
          .set({ unitPrice: ch.newUnitPrice, unitCost: ch.newUnitCost })
          .where(eq(schema.offerItems.id, ch.itemId))
          .run();
      }

      if (list.length > 0) {
        // Zmiana ceny to zmiana dokumentu — znacznik jak przy PUT /:id, żeby
        // lista „ostatnio edytowane" i wiek ceny nie kłamały.
        tx.update(schema.offers)
          .set({ updatedAt: new Date().toISOString() })
          .where(eq(schema.offers.id, offerId))
          .run();
        logActivity(tx, {
          entityType: "offer",
          entityId: offerId,
          objectId: offer.objectId,
          user: getUser(c),
          action: "updated",
          summary:
            list.length === 1
              ? `Zaktualizowano cenę pozycji „${list[0].name}" w ofercie ${offer.number}`
              : `Zaktualizowano ceny w ofercie ${offer.number} (${list.length} poz.)`,
        });
      }
      return list;
    });
    return respond(
      c,
      loadOfferSync(db, offerId),
      changes.length > 0
        ? `Zaktualizowano ceny w ${changes.length} ${changes.length === 1 ? "pozycji" : "pozycjach"}`
        : "Ceny są aktualne"
    );
  });
});

// ---------------------------------------------------------------------------
// AKCEPTACJA — zlecenie + szkic WZ w JEDNEJ transakcji
// ---------------------------------------------------------------------------

/**
 * Pola, których `orders` wymaga (NOT NULL), a oferta ich nie zna: osoba
 * zlecająca i kontakt na obiekcie. Bierzemy je z ciała żądania, a czego brak —
 * z osoby kontaktowej szansy/kontrahenta albo z kartoteki kontrahenta
 * (`ContactFallback`). Gdy i tam pusto, mówimy o tym wprost zamiast wkładać
 * do bazy pustego stringa, który potem nikomu nic nie powie.
 */
interface AcceptContact {
  requesterName: string;
  requesterPhone: string;
  requesterEmail: string;
  contactPerson: string;
  contactPhone: string;
  contactEmail: string | null;
}

interface ContactFallback {
  name: string;
  phone: string;
  email: string;
}

function resolveContact(body: Record<string, unknown>, fallback: ContactFallback): AcceptContact {
  const requesterName = str(body.requesterName) || fallback.name;
  const requesterPhone = str(body.requesterPhone) || fallback.phone;
  const requesterEmail = str(body.requesterEmail) || fallback.email;
  const contactPerson = str(body.contactPerson) || requesterName;
  const contactPhone = str(body.contactPhone) || requesterPhone;

  const missing: string[] = [];
  if (!requesterName) missing.push("osoba zlecająca");
  if (!requesterPhone) missing.push("telefon zlecającego");
  if (!requesterEmail) missing.push("e-mail zlecającego");
  if (!contactPerson) missing.push("kontakt na obiekcie");
  if (!contactPhone) missing.push("telefon kontaktu");
  if (missing.length) {
    throw new ApiError(
      400,
      `Zlecenie wymaga danych, których nie ma w ofercie, w kontaktach szansy ani u kontrahenta: ${missing.join(", ")}`
    );
  }

  return {
    requesterName,
    requesterPhone,
    requesterEmail,
    contactPerson,
    contactPhone,
    contactEmail: str(body.contactEmail) || fallback.email || null,
  };
}

/**
 * Drabinka danych kontaktowych do zlecenia — ta sama, co prefill zlecenia z szansy
 * (`GET /leads/:id/order-prefill`): najpierw osoba kontaktowa (encja `contacts`:
 * główna u kontrahenta albo podpięta pod szansę), potem jednotekstowe pola kartoteki
 * kontrahenta. Bez kontaktów szansy akceptacja oferty dla klienta bez kompletu
 * danych w kartotece kończyła się 400 bez wyjścia z poziomu UI.
 */
function contactFallbackSync(
  dbx: DbOrTx,
  leadId: number | null,
  contractor: { id: number; contactPerson: string | null; phone: string | null; email: string | null } | null
): ContactFallback {
  const conds: SQL[] = [];
  if (leadId != null) conds.push(eq(schema.contacts.leadId, leadId));
  if (contractor) conds.push(eq(schema.contacts.contractorId, contractor.id));
  const person = conds.length
    ? dbx
        .select()
        .from(schema.contacts)
        .where(and(eq(schema.contacts.active, true), conds.length === 1 ? conds[0] : or(...conds)))
        .orderBy(desc(schema.contacts.isPrimary), asc(schema.contacts.id))
        .get()
    : undefined;
  const personName = person ? `${person.firstName} ${person.lastName}`.trim() : "";
  return {
    name: personName || contractor?.contactPerson || "",
    phone: person?.phone || contractor?.phone || "",
    email: person?.email || contractor?.email || "",
  };
}

/** Liczba miesięcy dzierżawy wynikająca z trybu (12 / 24 / własna; bez dzierżawy — brak). */
function leaseMonthsOf(offer: Pick<Offer, "leaseMode" | "leaseMonths">): number | null {
  if (offer.leaseMode === "y1") return 12;
  if (offer.leaseMode === "y2") return 24;
  if (offer.leaseMode === "custom") return offer.leaseMonths ?? null;
  return null;
}

/**
 * MAPOWANIE OFERTA → POLA ZLECENIA — jedno miejsce (Faza 0, pkt 1; w Fazie 3 reużyte
 * w prefillu formularza zlecenia z oferty).
 *
 *   - kwoty PO rabacie dokumentu (`monthlyPriceNet`, `leaseMonthlyNet`) — to one stoją
 *     w edytorze, na wydruku i u klienta na papierze; wersje bez `Net` są przed rabatem,
 *   - `contractLengthMonths` = przewidywany czas kontraktu oferty (`contract_months`)
 *     we WSZYSTKICH wariantach (y1, y2, własny okres, bez dzierżawy) — okres umowy
 *     to nie okres dzierżawy; puste pole oferty = puste pole zlecenia,
 *   - `rentalLengthMonths` = okres dzierżawy z trybu (y1 → 12, y2 → 24, własny → liczba
 *     miesięcy, bez dzierżawy → brak).
 *
 * Płatnik, obiekt w kartotece i kontakty NIE są tu liczone — zależą od aktualnego
 * stanu szansy i kartoteki (`offerAcceptRefsSync`, `contactFallbackSync`).
 */
export function offerToOrderFields(
  offer: Pick<Offer, "site" | "address" | "contractMonths" | "leaseMode" | "leaseMonths" | "salespersonId" | "number">,
  totals: Pick<OfferTotals, "monthlyPriceNet" | "leaseMonthlyNet" | "oneTimePayable">
) {
  // Migracja 0128 (D2): wdrożenie (kwota jednorazowa po rabacie, jak `estimated_setup` szansy) — pole zlecenia.
  const setup = totals.oneTimePayable != null && totals.oneTimePayable >= 0.005 ? Math.round(totals.oneTimePayable * 100) / 100 : null;
  return {
    objectName: offer.site || "—",
    objectAddress: offer.address || null,
    monthlyAmount: totals.monthlyPriceNet || null,
    contractLengthMonths: offer.contractMonths ?? null,
    rentalAmount: totals.leaseMonthlyNet || null,
    rentalLengthMonths: leaseMonthsOf(offer),
    setupAmount: setup,
    setupNote: setup != null ? `wg oferty nr ${offer.number}` : null,
    salespersonId: offer.salespersonId,
    notes: `Z oferty ${offer.number}`,
  } satisfies Partial<typeof schema.orders.$inferInsert>;
}

/**
 * Z KIM i NA CO idzie zlecenie z akceptacji (Faza 0, pkt 2–4) oraz czy w ogóle może
 * powstać. Wołane przez akceptację i przez `loadOfferSync` (pole `acceptBlocker`), żeby
 * UI i API mówiły to samo.
 *
 *   - kontrahent i obiekt z AKTUALNEGO stanu szansy (po konwersji), a dopiero gdy
 *     szansa ich nie ma — z migawki oferty; oferta zrobiona przed konwersją ma tam NULL,
 *   - szansa ma już zlecenie → 409: drugie zlecenie dla tego samego lejka to duplikat
 *     w rejestrze (z inną kwotą), a podpięcie oferty pod istniejące zlecenie po cichu
 *     zmieniłoby papier, z którym zlecenie wyszło. Handlowiec aktualizuje istniejące,
 *   - brak kontrahenta (prospekt) → 400 „najpierw oznacz szansę jako wygraną”; nigdy
 *     zlecenie bez płatnika z kartoteki i nigdy trwałe zablokowanie szansy (`order_id`
 *     ustawiamy wyłącznie przy udanej akceptacji),
 *   - klient z kartoteki bez obiektu (szansa przed konwersją na istniejącego klienta,
 *     oferta bez szansy) — zlecenie powstaje jak dotąd, z pustym obiektem; to płatnik
 *     z NIP-em, więc zlecenie da się zafakturować. Czy wymagać obiektu — do decyzji
 *     (raport Agenta O w docs/PIPELINE-FAZA-0-KONTRAKT.md).
 */
/** Komunikat blokady akceptacji oferty z szansą (409 + `acceptBlocker`). */
export const WIN_FROM_LEAD = "Wygraną i zlecenie zrób z karty szansy";

interface OfferAcceptRefs {
  lead: typeof schema.leads.$inferSelect | null;
  contractorId: number | null;
  objectId: number | null;
  blocker: { status: 400 | 409; message: string; payload?: Record<string, unknown> } | null;
}

function offerAcceptRefsSync(dbx: DbOrTx, offer: Offer): OfferAcceptRefs {
  const row =
    offer.leadId == null
      ? null
      : dbx.select().from(schema.leads).where(eq(schema.leads.id, offer.leadId)).get() ?? null;
  const lead = row && !row.deletedAt ? row : null;
  const contractorId = lead?.contractorId ?? offer.contractorId ?? null;
  // Obiekt z migawki oferty tylko wtedy, gdy oferta jest na tego samego klienta,
  // co szansa — inaczej zlecenie klienta szansy wskazałoby obiekt innej firmy.
  const offerObjectFits = lead?.contractorId == null || offer.contractorId === lead.contractorId;
  const objectId = lead?.objectId ?? (offerObjectFits ? offer.objectId : null) ?? null;

  let blocker: OfferAcceptRefs["blocker"] = null;
  // O6: szansa w koszu — ani zlecenie z zakładki Ofert, ani „przez kartę” (karta jest w koszu).
  if (row?.deletedAt) {
    return {
      lead: null,
      contractorId,
      objectId,
      blocker: { status: 409, message: trashedLeadMessage(row.id), payload: { code: LEAD_IN_TRASH } },
    };
  }
  if (lead) {
    /*
     * Faza 1, pkt 4: oferta z szansy NIE zakłada zlecenia akceptacją. Wygrana i
     * zlecenie powstają jednym krokiem z karty szansy (`POST /leads/:id/win`), który
     * sam oznacza wybraną ofertę jako zaakceptowaną. Dzięki temu nie ma drugiej,
     * równoległej drogi do zlecenia (decyzja właściciela 2026-11-26).
     */
    blocker = { status: 409, message: WIN_FROM_LEAD };
  } else if ((blocker = familyBlockerOf(dbx, offer))) {
    // O1: rodzina wersji — zastąpiona albo już zaakceptowana wersja.
  } else if (contractorId == null) {
    blocker = {
      status: 400,
      message:
        "Oferta nie wskazuje kontrahenta z kartoteki — wybierz go w nagłówku oferty (albo najpierw załóż klienta), potem zaakceptuj ofertę",
    };
  }
  return { lead, contractorId, objectId, blocker };
}


function familyBlockerOf(dbx: DbOrTx, offer: Offer): OfferAcceptRefs["blocker"] {
  const e = familyAcceptBlocker(dbx, offer);
  return e ? { status: 409, message: e.message, payload: e.payload } : null;
}

/**
 * O2 (bughunt 2026-11-28): ilość TOWARU w jednostce niepodzielnej (szt, kpl, para,
 * op… — `INTEGER_UNITS` w warehouse.ts) musi być całkowita. Ta reguła blokowała
 * szkic WZ dopiero przy akceptacji (500, oferta już u klienta); teraz pilnujemy jej
 * przy zapisie pozycji, rozwijaniu pakietu, wysyłce i akceptacji. Liczy się
 * jednostka z KARTOTEKI towaru, bo to ją sprawdza magazyn.
 */
function assertWholeQtySync(
  dbx: DbOrTx,
  items: { id?: number; name: string; qty: number; source: OfferItemSource; warehouseItemId: number | null }[]
) {
  for (const it of items) {
    if (it.source !== "warehouse" || it.warehouseItemId == null || Number.isInteger(it.qty)) continue;
    const w = dbx
      .select({ unit: schema.warehouseItems.unit })
      .from(schema.warehouseItems)
      .where(eq(schema.warehouseItems.id, it.warehouseItemId))
      .get();
    if (!w || !isIntegerUnit(w.unit)) continue;
    throw new GateError(
      400,
      `Pozycja „${it.name}”: ilość w jednostce „${w.unit}” musi być liczbą całkowitą (podano ${String(it.qty).replace(".", ",")}) — popraw ilość na całą liczbę`,
      { code: "OFFER_QTY_NOT_INTEGER", ...(it.id != null ? { itemId: it.id } : {}) }
    );
  }
}

/**
 * R7 (retest 2026-11-28): oferta Z PROJEKTU rozwija pakiet automatycznie (ilość z liczby
 * kamer × mnożnik), więc ułamek w jednostce niepodzielnej (0,5 kpl × 55 kamer = 27,5 kpl)
 * nie jest pomyłką handlowca, którą trzeba odrzucić, tylko wynikiem mnożnika. Zaokrąglamy
 * w GÓRĘ do całości (towaru nie da się wydać pół sztuki, a niedobór wyszedłby przy montażu)
 * i mówimy o tym w `warnings` z wyliczoną wartością — inaczej oferta powstawała, a błąd
 * wychodził dopiero przy wysyłce (400 `OFFER_QTY_NOT_INTEGER`). Jednostka = jednostka
 * towaru z kartoteki (draft ma ją z `priceSource.label`), reguła jak w `assertWholeQtySync`.
 * Ręczne dodanie pakietu (`POST /:id/sections`) dalej odrzuca ułamek — tam handlowiec
 * wpisał parametr i może go poprawić.
 */
export function roundUpProjectDraftQtys<
  D extends { name: string; qty: number; unit: string; source: OfferItemSource; warehouseItemId: number | null }
>(drafts: D[], warnings: string[]): D[] {
  return drafts.map((d) => {
    if (d.source !== "warehouse" || d.warehouseItemId == null || !isIntegerUnit(d.unit)) return d;
    const q = Math.round(d.qty * 1e6) / 1e6;
    if (Number.isInteger(q)) return q === d.qty ? d : { ...d, qty: q };
    const up = Math.ceil(q);
    warnings.push(
      `Pozycja „${d.name}”: z pakietu wyszło ${String(q).replace(".", ",")} ${d.unit} — zaokrąglono w górę do ${up} ${d.unit} (towar w „${d.unit}” jest niepodzielny)`
    );
    return { ...d, qty: up };
  });
}

/**
 * Wspólny koniec akceptacji oferty: SZKIC WZ z pozycjami sprzętowymi (do zatwierdzenia
 * w Magazynie, stanów nie zdejmuje) + status `accepted` z `orderId`/`warehouseDocId`
 * + wpis w dzienniku oferty. Woła go `POST /offers/:id/accept` (oferta bez szansy)
 * i `POST /leads/:id/win` (oferta wybrana przy wygranej) — jedna reguła „co jedzie
 * do klienta”. Rzuca 409 przy zarchiwizowanym towarze albo braku magazynu głównego.
 */
export function acceptOfferWithOrderSync(
  tx: Tx,
  p: {
    offer: Offer;
    sections: OfferSection[];
    items: OfferItem[];
    orderId: number;
    orderNumber: string;
    objectId: number | null;
    contractorName: string | null;
    user: ReturnType<typeof getUser> | null;
    summarySuffix?: string;
  }
): { docId: number | null; shippableCount: number } {
  const { offer, sections, items, user, objectId } = p;
  const id = offer.id;
  /*
   * O1: w jednej rodzinie wersji jedna akceptacja i jedno zlecenie — także przy
   * wygranej z karty szansy. Sprawdzenie w transakcji wołającego (synchronicznej).
   */
  // R1 (retest 2026-11-28): pełne sprawdzenie rodziny — także „zastąpiona” (wcześniej tylko akceptacja).
  assertOfferFamilyAcceptableSync(tx, offer);

  // --- Szkic WZ ---
  // Tylko sprzęt z magazynu; robocizna i abonament nie mają czego wydawać.
  // Pomijamy pozycje opcjonalne i niewybrane warianty — do klienta jedzie
  // to, co faktycznie kupił.
  const countedSectionIds = new Set(
    sections
      .filter((s) => !s.isOptional && (!s.variantGroup || s.variantSelected))
      .map((s) => s.id)
  );
  const shippable = items.filter(
    (i) =>
      i.source === "warehouse" &&
      i.warehouseItemId !== null &&
      i.kind === "material" &&
      !i.isOptional &&
      countedSectionIds.has(i.sectionId) &&
      i.qty > 0
  );
  // O2: ilości niepodzielne — czytelny 400 z nazwą pozycji zamiast błędu z magazynu.
  assertWholeQtySync(tx, shippable);

  /*
   * Towar ZARCHIWIZOWANY przechodzi przez `validateDocRefsSync` (ono
   * sprawdza tylko istnienie), a blokuje dopiero `confirmDocumentSync` —
   * czyli powstawał szkic WZ, którego magazynier nigdy nie zatwierdzi,
   * i zaakceptowana oferta zostawała z martwym dokumentem. Mówimy o tym
   * od razu, bo zarchiwizowanego sprzętu i tak nie da się wydać.
   */
  const archived = shippable
    .map((i) =>
      tx
        .select({ name: schema.warehouseItems.name, isArchived: schema.warehouseItems.isArchived })
        .from(schema.warehouseItems)
        .where(eq(schema.warehouseItems.id, i.warehouseItemId as number))
        .all()[0]
    )
    .filter((r) => r?.isArchived)
    .map((r) => r!.name);
  if (archived.length)
    throw new ApiError(
      409,
      `Nie da się wydać zarchiwizowanego towaru: ${archived.join(", ")} — przywróć go w Magazynie albo usuń z oferty`
    );

  let docId: number | null = null;
  if (shippable.length > 0) {
    const mainWarehouse = tx
      .select()
      .from(schema.warehouses)
      .where(and(eq(schema.warehouses.type, "main"), eq(schema.warehouses.isArchived, false)))
      .all()[0];
    if (!mainWarehouse)
      throw new ApiError(409, "Brak magazynu głównego — nie ma z czego wystawić WZ");

    const doc = createDocumentSync(
      tx,
      {
        docType: "WZ",
        warehouseFromId: mainWarehouse.id,
        warehouseToId: null,
        contractorName: p.contractorName,
        invoiceNumber: null,
        invoiceFileName: null,
        invoiceFileData: null,
        issuedAt: todayISO(),
        notes: `Z oferty ${offer.number}`,
      },
      /*
       * H-d (bughunt 2026-11-28): cena na WZ = cena sprzętu Z OFERTY — po rabacie
       * pozycji (`effectiveUnitPrice`, zaokrąglona do groszy) i po rabacie dokumentu.
       * Wcześniej szła cena katalogowa sprzed rabatów, więc wartość WZ ≠ wartość oferty.
       */
      shippable.map((i) => ({
        itemId: i.warehouseItemId as number,
        quantity: i.qty,
        unitPrice: Math.round(effectiveUnitPrice(i) * (1 - (offer.discountPct || 0) / 100) * 100) / 100,
      })),
      user?.email ?? null,
      // Szkic, nie zatwierdzenie: stany schodzą dopiero, gdy magazynier
      // faktycznie wyda sprzęt.
      false
    );
    docId = doc.id;
  }

  tx.update(schema.offers)
    .set({
      status: "accepted",
      orderId: p.orderId,
      warehouseDocId: docId,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.offers.id, id))
    .run();

  logActivity(tx, {
    entityType: "offer",
    entityId: id,
    objectId,
    user,
    action: "status_changed",
    field: "status",
    oldValue: offer.status,
    newValue: "accepted",
    summary:
      `Oferta ${offer.number} zaakceptowana → zlecenie ${p.orderNumber}` +
      (docId ? ` + szkic WZ (${shippable.length} poz.)` : " (bez pozycji do wydania)") +
      (p.summarySuffix ?? ""),
  });
  return { docId, shippableCount: shippable.length };
}

/**
 * Akceptacja oferty:
 *   1. status → accepted,
 *   2. ZLECENIE z oferty (`offerToOrderFields`: kwoty po rabacie, czas kontraktu)
 *      na kontrahenta i obiekt z AKTUALNEGO stanu szansy (`offerAcceptRefsSync`);
 *      szansa ze zleceniem → 409, prospekt bez klienta → 400,
 *   3. SZKIC WZ z pozycjami sprzętowymi — do zatwierdzenia ręcznie w Magazynie.
 *
 * Wszystko w jednej transakcji: zaakceptowana oferta bez zlecenia albo zlecenie
 * bez śladu w ofercie to stan, którego nikt później nie posprząta.
 * Szkic WZ NIE zdejmuje stanów — ruchy powstaną dopiero przy zatwierdzeniu.
 */
app.post("/:id{[0-9]+}/accept", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const id = requireId(c.req.param("id"), "identyfikator oferty");
    const user = getUser(c);
    const b = body as Record<string, unknown>;

    const result = db.transaction((tx) => {
      const offer = tx.select().from(schema.offers).where(eq(schema.offers.id, id)).all()[0];
      if (!offer) throw new ApiError(404, "Nie znaleziono oferty");
      // Akceptować można WYŁĄCZNIE ofertę wysłaną. Wcześniej blokada patrzyła
      // tylko na `accepted` i `draft`, więc oferta ODRZUCONA przez klienta dała
      // się zaakceptować i lądowała w rejestrze zleceń.
      if (offer.status !== "sent")
        throw new ApiError(
          409,
          offer.status === "draft"
            ? "Najpierw wyślij ofertę do klienta"
            : `Oferta ${offer.number} jest już zamknięta (${offer.status})`
        );
      // O1: zastąpiona wersja / rodzina z akceptacją — przed „po terminie”, bo mówi więcej.
      if (offer.leadId == null) {
        const fam = familyAcceptBlocker(tx, offer);
        if (fam) throw fam;
      }
      // `expired` nie jest zapisywane w bazie, tylko wyliczane — sprawdzamy je
      // osobno, inaczej dałoby się zaakceptować dokument po terminie ważności.
      if (effectiveStatus(offer, todayISO()) === "expired")
        throw new ApiError(
          409,
          `Oferta ${offer.number} straciła ważność ${offer.validUntil} — utwórz nową wersję`
        );

      const sections = tx
        .select()
        .from(schema.offerSections)
        .where(eq(schema.offerSections.offerId, id))
        .all();
      const items = tx
        .select()
        .from(schema.offerItems)
        .where(eq(schema.offerItems.offerId, id))
        .all();
      const { values } = getCompanyConfig();
      const totals = computeOffer(offer, sections, items, values.minMarginPct);

      /*
       * Z kim i na co: kontrahent i obiekt z AKTUALNEGO stanu szansy, blokady
       * (zlecenie już jest / prospekt / brak obiektu) — `offerAcceptRefsSync`.
       * Sprawdzane PRZED kontaktem i płatnikiem: komunikat „najpierw oznacz szansę
       * jako wygraną” jest tym, co handlowiec ma usłyszeć jako pierwsze.
       */
      const refs = offerAcceptRefsSync(tx, offer);
      if (refs.blocker) {
        if (refs.blocker.payload) throw new GateError(refs.blocker.status, refs.blocker.message, refs.blocker.payload);
        throw new ApiError(refs.blocker.status, refs.blocker.message);
      }
      const openLead = refs.lead;
      const contractorId = refs.contractorId;
      const objectId = refs.objectId;

      const contractor =
        contractorId != null
          ? tx
              .select()
              .from(schema.contractors)
              .where(eq(schema.contractors.id, contractorId))
              .all()[0] ?? null
          : null;
      if (!contractor) throw new ApiError(400, `Kontrahent #${contractorId} nie istnieje`);
      const contact = resolveContact(b, contactFallbackSync(tx, openLead?.id ?? null, contractor));

      /*
       * Płatnik = dane WYBRANEGO kontrahenta (jak w `createOrderFromInput`), a nie
       * migawka nagłówka oferty — ta mogła zostać po prospekcie sprzed konwersji.
       * `orders.payer_nip` jest NOT NULL, ale pusty string przeszedłby kontrolę —
       * brak danych zgłaszamy, zamiast wkładać do bazy pustkę.
       */
      const payerName = contractor.name || offer.clientName || "";
      const payerNip = contractor.nip || offer.clientNip || "";
      const missingPayer: string[] = [];
      if (!payerName) missingPayer.push("nazwa płatnika");
      if (!payerNip) missingPayer.push("NIP płatnika");
      if (missingPayer.length)
        throw new ApiError(
          400,
          `Zlecenie wymaga danych, których nie ma w ofercie ani u kontrahenta: ${missingPayer.join(", ")}`
        );

      const issuer = offer.companyId
        ? tx
            .select()
            .from(schema.companies)
            .where(eq(schema.companies.id, offer.companyId))
            .all()[0] ?? null
        : null;

      // Szansa bez zlecenia (z blokadą wyżej to jedyna możliwość) — zlecenie ją wskaże.
      const linkableLeadId = openLead ? openLead.id : null;
      const mapped = offerToOrderFields(offer, totals);

      // --- 1. Zlecenie ---
      // Numer bywa losowy (ZL-RRRR-NNNNN), więc kolizja na UNIQUE jest możliwa;
      // ponawiamy z nowym numerem, jak w src/services/orders.ts.
      let order: typeof schema.orders.$inferSelect | undefined;
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          order = tx
            .insert(schema.orders)
            .values({
              ...mapped,
              orderNumber: generateOrderNumber(),
              requesterName: contact.requesterName,
              requesterPhone: contact.requesterPhone,
              requesterEmail: contact.requesterEmail,
              payerName: payerName,
              payerNip: payerNip,
              payerContractorId: contractor.id,
              objectId,
              contactPerson: contact.contactPerson,
              contactPhone: contact.contactPhone,
              contactEmail: contact.contactEmail,
              invoiceIssuer: issuer?.name ?? null,
              status: "new",
              // Zlecenie dziedziczy handlowca z oferty (w `mapped`) i szansę.
              leadId: linkableLeadId,
            })
            .returning()
            .get();
          break;
        } catch (err) {
          const code = (err as { code?: string }).code;
          if (code !== "SQLITE_CONSTRAINT_UNIQUE" && code !== "SQLITE_CONSTRAINT_PRIMARYKEY") {
            throw err;
          }
        }
      }
      if (!order) throw new ApiError(409, "Nie udało się nadać numeru zlecenia — spróbuj ponownie");

      // --- 2. Szkic WZ + status oferty (wspólne z wygraną z karty szansy) ---
      const { docId } = acceptOfferWithOrderSync(tx, {
        offer,
        sections,
        items,
        orderId: order.id,
        orderNumber: order.orderNumber,
        objectId,
        contractorName: offer.clientName || contractor?.name || null,
        user,
      });

      /*
       * OŚ CZASU SZANSY — bez automatycznej zmiany etapu. Akceptacja oferty to
       * mocny sygnał, ale „wygrany” zamyka lejek i wpisuje `won_at`; to decyzja
       * handlowca, nie skutek uboczny kliknięcia w Ofertach. Front podpowiada mu
       * „Oznacz szansę jako wygraną” linkiem do karty.
       */
      if (openLead) {
        logActivity(tx, {
          entityType: "lead",
          entityId: openLead.id,
          objectId,
          user,
          action: "linked",
          field: "offer",
          newValue: offer.number,
          summary:
            `Oferta ${offer.number} zaakceptowana` +
            (linkableLeadId ? ` → zlecenie ${order.orderNumber}` : ""),
        });
        if (linkableLeadId) {
          /*
           * Link w drugą stronę + kartoteka szansy, jeśli jej brakowało (`COALESCE`,
           * jak `createOrderFromInput`): szansa ze zleceniem nigdy nie zostaje bez
           * klienta i obiektu tego zlecenia (ADWERSARZ-1 N2).
           */
          tx.update(schema.leads)
            .set({
              orderId: order.id,
              contractorId: sql`COALESCE(${schema.leads.contractorId}, ${contractor.id})`,
              objectId: sql`COALESCE(${schema.leads.objectId}, ${objectId})`,
              updatedAt: sql`(datetime('now'))`,
            })
            .where(eq(schema.leads.id, linkableLeadId))
            .run();
        }
        touchLead(tx, openLead.id);
      }

      return { orderId: order.id, orderNumber: order.orderNumber, warehouseDocId: docId };
    });
    // Powiadomienie o nowym zleceniu — po COMMIT, asynchronicznie (src/services/order-notify.ts).
    scheduleOrderNotification(result.orderId, { origin: "offer" });

    return respond(
      c,
      { ...loadOfferSync(db, id), created: result },
      `Utworzono zlecenie ${result.orderNumber}` +
        (result.warehouseDocId ? " i szkic WZ" : "")
    );
  });
});

// ---------------------------------------------------------------------------
// OFERTA Z PROJEKTU CCTV
// ---------------------------------------------------------------------------

/**
 * Oferta z projektu designera monitoringu.
 *
 * Projekt zna liczbę kamer postawionych na mapie (src/routes/monitoring.ts
 * liczy ją tak samo), więc wystarczy podać pakiet — parametr `cameras`
 * uzupełnia się sam. Domyka moduł Projekty, który dotąd generował ładny
 * dokument bez jednej złotówki.
 */
app.post("/from-monitoring/:projectId{[0-9]+}", async (c) => {
  const body = await readBody(c);
  return guard(c, () => {
    const projectId = requireId(c.req.param("projectId"), "identyfikator projektu");
    const b = body as Record<string, unknown>;
    const packageId = optId(b.packageId, "identyfikator pakietu");
    const bodyObjectId = optId(b.objectId, "identyfikator obiektu");
    const bodyContractorId = optId(b.contractorId, "identyfikator kontrahenta");
    const user = getUser(c);

    /*
     * Ta trasa CZYTA rejestr projektów CCTV, więc wymaga uprawnienia do niego.
     * `API_TAB_MAP` przypisuje cały prefiks `/offers` do `technical/oferty`,
     * a to za mało: bez tej kontroli dało się enumerować projekty po id
     * (nazwa, adres, liczba kamer wracały w odpowiedzi) mając zamknięte Projekty.
     */
    if (!user || !canView(user, "technical/projekty"))
      throw new ApiError(403, "Brak dostępu do projektów CCTV");

    const created = db.transaction((tx) => {
      const project = tx
        .select()
        .from(schema.monitoringProjects)
        .where(eq(schema.monitoringProjects.id, projectId))
        .all()[0];
      if (!project) throw new ApiError(404, "Nie znaleziono projektu");

      let cameras = 0;
      try {
        const data = JSON.parse(project.data) as { cameras?: unknown };
        cameras = Array.isArray(data.cameras) ? data.cameras.length : 0;
      } catch {
        cameras = 0; // projekt bez zapisanego stanu — oferta powstaje pusta
      }

      /*
       * OBIEKT I KLIENT Z PROJEKTU (Faza 0, pkt 7). Front wysyła sam `packageId`,
       * a projekt zna swój obiekt z kartoteki — bez tego oferta powstawała bez
       * obiektu i kontrahenta, choć designer je znał. Jawne id z body (stare API)
       * mają pierwszeństwo, ale przechodzą tę samą kontrolę zasięgu, co `POST /offers`.
       */
      assertOfferRefsReachable(c, b, { contractorId: bodyContractorId, objectId: bodyObjectId });
      /*
       * J5 (bughunt 2026-11): te same bramki co „Oferta z projektu” na karcie szansy
       * (src/routes/lead-projects.ts). Projekt ZAMKNIĘTEJ szansy (przegrana, wygrana, w koszu)
       * → 409 LEAD_CLOSED — wcześniej oferta po cichu podpinała się pod przegraną szansę
       * albo (kosz) powstawała bez szansy. Sprawdzane na surowym wierszu szansy, niezależnie
       * od tego, czy konto ją widzi.
       */
      if (project.leadId != null) {
        const pl = tx.select().from(schema.leads).where(eq(schema.leads.id, project.leadId)).get();
        if (
          pl &&
          (pl.deletedAt != null || pl.stage === "przegrany" || pl.stage === "wygrany" || pl.orderId != null || pl.wonChanges != null)
        ) {
          throw new GateError(409, "Szansa tego projektu jest zamknięta (wygrana, przegrana albo w koszu) — oferty z projektu robi się na otwartej szansie", {
            code: "LEAD_CLOSED",
          });
        }
      }
      // Faza 3 (P3): projekt szansy → oferta szansy (szansa, handlowiec, klient i obiekt).
      const projLead = projectLeadForOffer(tx, user, project.leadId);
      const objectId = bodyObjectId ?? project.objectId ?? projLead?.objectId ?? null;
      const object =
        objectId != null
          ? tx
              .select({ contractorId: schema.objects.contractorId })
              .from(schema.objects)
              .where(eq(schema.objects.id, objectId))
              .get()
          : undefined;
      if (objectId != null && !object) throw new ApiError(400, `Obiekt #${objectId} nie istnieje`);
      const contractorId = bodyContractorId ?? object?.contractorId ?? projLead?.contractorId ?? null;
      const contractor =
        contractorId != null
          ? tx
              .select({ name: schema.contractors.name, nip: schema.contractors.nip })
              .from(schema.contractors)
              .where(eq(schema.contractors.id, contractorId))
              .get()
          : undefined;
      if (contractorId != null && !contractor)
        throw new ApiError(400, `Kontrahent #${contractorId} nie istnieje`);

      const date = todayISO();
      const offer = tx
        .insert(schema.offers)
        .values({
          number: nextOfferNumberSync(tx, date),
          date,
          // QA D8 (B5): projekt szansy „rozbudowa” → oferta „Rozbudowa”.
          kind: projLead?.kind === "rozbudowa" ? "rozbudowa" : "montaz",
          site: project.name,
          address: project.address ?? "",
          objectId,
          contractorId,
          clientName: contractor?.name ?? projLead?.prospectName ?? "",
          clientNip: contractor?.nip ?? projLead?.prospectNip ?? "",
          leadId: projLead?.id ?? null,
          salespersonId: projLead?.salespersonId ?? null,
          monitoringProjectId: project.id,
          notes: `Z projektu CCTV „${project.name}” (${camerasPl(cameras)} na planie)`, // K5: odmiana liczebnika
          createdBy: user?.email ?? null,
        } as NewOffer)
        .returning()
        .get();
      attachDefaultTextsSync(tx, offer.id);

      const warnings: string[] = [];
      // J5: pakiet sprawdzany ZAWSZE (także przy projekcie bez kamer) — nieaktywny albo
      // spoza CCTV → 400, zamiast pustej oferty albo sekcji z pakietu wycofanego z katalogu.
      const pkg =
        packageId !== null
          ? tx.select().from(schema.offerPackages).where(eq(schema.offerPackages.id, packageId)).all()[0]
          : undefined;
      if (packageId !== null) {
        if (!pkg) throw new ApiError(404, "Nie znaleziono pakietu");
        if (!pkg.active) throw new GateError(400, "Pakiet jest nieaktywny — wybierz aktywny pakiet CCTV", { code: "PACKAGE_INACTIVE" });
        if (pkg.category !== "cctv") {
          throw new GateError(400, "Do oferty z projektu CCTV wybierz pakiet CCTV", { code: "PACKAGE_NOT_CCTV" });
        }
        if (cameras === 0) warnings.push("Projekt nie ma jeszcze kamer — oferta powstała bez sekcji CCTV (pakietu nie rozwinięto)");
      }

      if (pkg && cameras > 0) {
        const pkgItems = tx
          .select()
          .from(schema.offerPackageItems)
          .where(eq(schema.offerPackageItems.packageId, pkg.id))
          .all();
        const { values } = getCompanyConfig();
        // J4: widełki pakietu nie ucinają po cichu — abonament dla rzeczywistej liczby kamer,
        // ostrzeżenie w `warnings`. Kabel/słupy z planu: Faza 4 (tu wciąż tylko `cameras`).
        const expanded = expandProjectPackage(
          pkg,
          pkgItems,
          { cameras },
          priceSourceSync(tx, values.warehouseMarkup)
        );
        warnings.push(...expanded.warnings);
        if (expanded.missingPrices.length)
          throw new ApiError(
            400,
            `Brak ceny w kartotece: ${expanded.missingPrices.join(", ")} — uzupełnij ją przed wyceną projektu`
          );
        // R7: ułamek w jednostce niepodzielnej → w górę do całości + ostrzeżenie.
        const drafts = roundUpProjectDraftQtys(expanded.drafts, warnings);

        const section = tx
          .insert(schema.offerSections)
          .values({
            offerId: offer.id,
            position: 1,
            category: pkg.category,
            title: pkg.name,
            packageId: pkg.id,
            params: JSON.stringify({ cameras }),
          })
          .returning()
          .get();

        drafts.forEach((d) => {
          tx.insert(schema.offerItems)
            .values({ ...d, offerId: offer.id, sectionId: section.id })
            .run();
        });
      }

      logActivity(tx, {
        entityType: "offer",
        entityId: offer.id,
        objectId: offer.objectId,
        user,
        action: "created",
        summary: `Utworzono ofertę ${offer.number} z projektu CCTV „${project.name}”`,
      });
      // J4/J5: `warnings` obok pól oferty (front pokazuje je po utworzeniu).
      return { ...offer, warnings };
    });

    return c.json(
      { success: true, data: created, message: `Utworzono ofertę ${created.number}` },
      201
    );
  });
});

// ---------------------------------------------------------------------------
// LINK DLA KLIENTA
//
// POST/DELETE /:id/share (chronione) wystawiają i cofają token, a
// `offersPublicRoutes` serwuje dokument spod `/api/public-offer/:token` BEZ
// żadnej autoryzacji. Wzorzec 1:1 z feedem ICS kalendarza.
// ---------------------------------------------------------------------------

/*
 * ADRES LINKU SKŁADA PRZEGLĄDARKA, NIE SERWER — zwracamy sam token.
 *
 * `new URL(c.req.url).origin` daje adres, pod którym API zostało WEWNĘTRZNIE
 * wywołane, a nie ten, którego używa człowiek. W dev vite proxuje `/api` na
 * `localhost:4001` z `changeOrigin: true` (nadpisuje nagłówek Host), więc
 * serwer wystawiłby klientowi `http://localhost:4001/oferta/...` — link
 * działający wyłącznie na maszynie dewelopera. Za reverse proxy (Dokploy,
 * Tailscale) jest tak samo: origin żądania to adres wewnętrzny.
 *
 * Nagłówkom `X-Forwarded-*` nie ufamy, bo da się je podrobić, a to jest adres,
 * który idzie do klienta. Jedyne miejsce, które ZNA prawdziwy adres, to karta
 * przeglądarki handlowca — tam składamy `${window.location.origin}/oferta/<token>`.
 */

/** Czy oferta ma choć jedną pozycję wliczaną do kwoty (kryterium z offer-calc). */
function hasCountedItemSync(dbx: DbOrTx, offerId: number): boolean {
  const sections = new Map(
    dbx
      .select()
      .from(schema.offerSections)
      .where(eq(schema.offerSections.offerId, offerId))
      .all()
      .map((s) => [s.id, s] as const)
  );
  const items = dbx
    .select()
    .from(schema.offerItems)
    .where(eq(schema.offerItems.offerId, offerId))
    .all();
  return items.some((it) => itemCounts(sections.get(it.sectionId), it));
}

/**
 * Wystawia (albo zwraca istniejący) token linku.
 *
 * ŚWIADOMIE BEZ `assertEditable`: sens linku polega na udostępnianiu oferty
 * WYSŁANEJ, a ta jest zamrożona. Token nie jest treścią dokumentu — zamrożenie
 * chroni kwoty i pozycje, nie sposób dostarczenia.
 */
app.post("/:id{[0-9]+}/share", (c) => {
  const id = requireId(c.req.param("id"), "identyfikator oferty");
  const offer = db.select().from(schema.offers).where(eq(schema.offers.id, id)).get();
  if (!offer) return c.json<ApiResponse<null>>({ success: false, error: "Nie znaleziono oferty" }, 404);

  // Robocza oferta zmienia się pod ręką — klient ma dostać dokument wysłany.
  if (offer.status === "draft") {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Ofertę roboczą trzeba najpierw wysłać — dopiero wtedy da się ją udostępnić" },
      409
    );
  }
  // Odrzuconej też nie: publiczny widok nie ma dla niej żadnego oznaczenia
  // (baner ma tylko wygasła), więc klient dostałby dokument wyglądający na
  // aktualny. `sent`, `accepted` i wygasła (status `sent` po terminie) przechodzą.
  if (offer.status === "rejected") {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Nie można udostępnić odrzuconej oferty" },
      409
    );
  }

  // Link musi prowadzić do dokumentu z KWOTĄ. `send` sprawdza tylko, czy są
  // jakiekolwiek pozycje, więc oferta z samą sekcją opcjonalną albo
  // niewybranym wariantem przechodziła i klient dostawał stronę na 0,00 zł.
  // Kryterium „wliczona" jest to samo, co w offer-calc — jedno źródło prawdy.
  if (!hasCountedItemSync(db, id)) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Oferta nie ma pozycji wliczonych w kwotę — nie ma czego udostępnić" },
      409
    );
  }

  // O1: wersji zastąpionej nowszą nie udostępniamy — klient dostałby nieaktualne ceny.
  const sup = supersededByOf(offer, familyRowsSync(db, offer.number));
  if (sup) {
    return c.json(
      {
        success: false,
        code: "OFFER_SUPERSEDED",
        error: `Oferta ${offer.number} została zastąpiona wersją ${sup.number} — udostępnij najnowszą wersję`,
      },
      409
    );
  }

  const token = offer.shareToken ?? randomBytes(24).toString("hex");
  if (!offer.shareToken) {
    db.update(schema.offers).set({ shareToken: token }).where(eq(schema.offers.id, id)).run();
    logActivity(db, {
      entityType: "offer",
      entityId: id,
      user: getUser(c),
      action: "updated",
      summary: `Udostępniono ofertę ${offer.number} linkiem dla klienta`,
    });
  }
  return c.json({ success: true, data: { token } });
});

/** Cofa dostęp — stary link natychmiast przestaje działać. */
app.delete("/:id{[0-9]+}/share", (c) => {
  const id = requireId(c.req.param("id"), "identyfikator oferty");
  const offer = db.select().from(schema.offers).where(eq(schema.offers.id, id)).get();
  if (!offer) return c.json<ApiResponse<null>>({ success: false, error: "Nie znaleziono oferty" }, 404);

  if (offer.shareToken) {
    db.update(schema.offers).set({ shareToken: null }).where(eq(schema.offers.id, id)).run();
    logActivity(db, {
      entityType: "offer",
      entityId: id,
      user: getUser(c),
      action: "updated",
      summary: `Wyłączono link dla klienta do oferty ${offer.number}`,
    });
  }
  return c.json({ success: true, data: null, message: "Link został wyłączony" });
});

/**
 * Oferta widziana przez klienta — JAWNA BIAŁA LISTA pól.
 *
 * Nie da się tu użyć `redactCosts`: to CZARNA lista, która przepuszcza
 * `contractMonths`, `horizonRevenue`, `stock`, `priceDrift`, `createdBy`,
 * `salespersonId`, `orderId`, `notes` i całą resztę pól wewnętrznych. Na trasie
 * bez autoryzacji jedyne bezpieczne podejście to wypisanie tego, co MA wyjść.
 */
export interface PublicOfferDetail {
  offer: {
    number: string;
    version: number;
    date: string;
    validUntil: string | null;
    kind: OfferKind;
    clientName: string;
    clientNip: string;
    site: string;
    address: string;
    discountPct: number;
    leaseMode: OfferLeaseMode;
    leaseMonthsEffective: number | null;
    /** Kto wykonał ofertę — handlowiec prowadzący, a bez niego autor dokumentu. */
    preparedBy: string | null;
    /** Uwagi dla klienta (markdown) — celowo wystawione; `notes` (wewnętrzne) NIGDY. */
    clientNotes: string | null;
  };
  company: {
    name: string;
    fullName: string | null;
    nip: string | null;
    regon: string | null;
    krs: string | null;
    address: string | null;
    postalCode: string | null;
    city: string | null;
  } | null;
  sections: { id: number; title: string; position: number; isOptional: boolean }[];
  items: {
    sectionId: number;
    position: number;
    name: string;
    unit: string;
    qty: number;
    unitPrice: number;
    discountPct: number;
    isOptional: boolean;
    billing: OfferItemBilling;
    /** O14: cena po rabacie pozycji w groszach — z niej `lineTotal`. */
    effectiveUnitPrice: number;
    lineTotal: number;
  }[];
  texts: { title: string; body: string }[];
  totals: {
    oneTimePayable: number;
    equipmentValue: number;
    leaseMonthly: number;
    leaseMonthlyNet: number;
    monthlyPrice: number;
    monthlyPriceNet: number;
    monthlyTotal: number;
    optionsOneTime: number;
    optionsMonthly: number;
  };
  isExpired: boolean;
}

export const offersPublicRoutes = new Hono();

/*
 * Limit TYLKO per IP — bez sufitu globalnego, inaczej niż przy formularzu ZDW.
 * Tam globalny limit chroni zewnętrzne API (wykaz VAT) przed lawiną; tu nie ma
 * czego chronić: token ma 192 bity, więc zgadywanie jest beznadziejne, a
 * odczyt z SQLite jest tani. Sufit globalny był za to dźwignią DoS — jedna
 * maszyna wysyłająca 600 żądań zamykała dokument WSZYSTKIM klientom na 5 minut.
 * Adres bierze `clientIp()` z ostatniego członu XFF (dokładanego przez nasze
 * proxy), więc rotowanie fałszywych członów z przodu nie rozmnaża kluczy.
 */
const publicOfferPerIp = createRateLimiter({ limit: 60, windowMs: 5 * 60_000 });

offersPublicRoutes.get("/public-offer/:token", (c) => {
  const token = (c.req.param("token") || "").trim();

  // Krótki token nie ma prawa istnieć — odrzucamy bez ruszania bazy. Ten sam
  // 404 co przy nietrafionym tokenie: front obsługuje neutralnie tylko 404,
  // a rozróżnianie „za krótki" od „zły" nic nikomu nie daje.
  if (token.length < 16) {
    return c.json<ApiResponse<null>>({ success: false, error: "Nie znaleziono oferty" }, 404);
  }

  if (!publicOfferPerIp.check(clientIp(c))) {
    return c.json<ApiResponse<null>>(
      { success: false, error: "Za dużo zapytań — spróbuj ponownie za kilka minut" },
      429
    );
  }

  const row = db
    .select({ id: schema.offers.id })
    .from(schema.offers)
    .where(eq(schema.offers.shareToken, token))
    .get();
  // 404, nie 401 — nie potwierdzamy, że taka oferta w ogóle istnieje.
  if (!row) return c.json<ApiResponse<null>>({ success: false, error: "Nie znaleziono oferty" }, 404);

  const detail = loadOfferSync(db, row.id);
  const { offer, totals } = detail;
  // Szkic zmienia się pod ręką, a odrzucona nie ma w publicznym widoku żadnego
  // oznaczenia — obie wyglądałyby na aktualny dokument. `reject` sam kasuje
  // token, ale to obrona w głąb: gdyby token został z innej ścieżki (ręczna
  // zmiana statusu, stara baza), klient i tak dostaje 404.
  if (offer.status === "draft" || offer.status === "rejected") {
    return c.json<ApiResponse<null>>({ success: false, error: "Nie znaleziono oferty" }, 404);
  }
  /*
   * O1: link do wersji ZASTĄPIONEJ nowszą — klient ma zobaczyć, że dokument jest
   * nieaktualny, a nie stare ceny. 410 (Gone) bez pozycji i kwot; tokenu nowszej
   * wersji nie zdradzamy (handlowiec wyśle nowy link świadomie).
   */
  if (offer.status === "superseded") {
    return c.json(
      {
        success: false,
        code: "OFFER_SUPERSEDED",
        error: `Ta oferta (${offer.number}) została zastąpiona nowszą wersją — poproś handlowca o aktualny dokument`,
        data: { number: offer.number },
      },
      410
    );
  }

  // O9: spółka z migawki z chwili wysłania, a bez niej (stara oferta) — z kartoteki.
  const company = offer.sellerSnapshot?.company ?? sellerInfoSync(db, offer).company;

  /*
   * Warianty rozstrzygamy PO STRONIE SERWERA. Gdyby filtrował tylko front,
   * odrzucona alternatywa („Dahua zamiast Hikvision") leżałaby w JSON-ie
   * w narzędziach przeglądarki — a to informacja handlowa, nie kosmetyka.
   */
  const sections = detail.sections.filter((s) => !s.variantGroup || s.variantSelected);
  const visibleIds = new Set(sections.map((s) => s.id));

  const data: PublicOfferDetail = {
    offer: {
      number: offer.number,
      version: offer.version,
      date: offer.date,
      validUntil: offer.validUntil,
      kind: offer.kind,
      clientName: offer.clientName,
      clientNip: offer.clientNip,
      site: offer.site,
      address: offer.address,
      discountPct: offer.discountPct,
      leaseMode: offer.leaseMode,
      leaseMonthsEffective: offer.leaseMonthsEffective,
      preparedBy: offer.preparedByPublic,
      clientNotes: offer.clientNotes,
    },
    company: company
      ? {
          name: company.name,
          fullName: company.fullName,
          nip: company.nip,
          regon: company.regon,
          krs: company.krs,
          address: company.address,
          postalCode: company.postalCode,
          city: company.city,
        }
      : null,
    sections: sections.map((s) => ({
      id: s.id,
      title: s.title,
      position: s.position,
      isOptional: s.isOptional,
    })),
    items: detail.items
      .filter((i) => visibleIds.has(i.sectionId))
      .map((i) => ({
        sectionId: i.sectionId,
        position: i.position,
        name: i.name,
        unit: i.unit,
        qty: i.qty,
        unitPrice: i.unitPrice,
        discountPct: i.discountPct,
        isOptional: i.isOptional,
        billing: i.billing,
        effectiveUnitPrice: i.effectiveUnitPrice,
        lineTotal: i.lineTotal,
      })),
    texts: detail.texts.map((t) => ({ title: t.title, body: t.body })),
    totals: {
      oneTimePayable: totals.oneTimePayable,
      equipmentValue: totals.equipmentValue,
      leaseMonthly: totals.leaseMonthly,
      leaseMonthlyNet: totals.leaseMonthlyNet,
      monthlyPrice: totals.monthlyPrice,
      monthlyPriceNet: totals.monthlyPriceNet,
      monthlyTotal: totals.monthlyTotal,
      optionsOneTime: totals.optionsOneTime,
      optionsMonthly: totals.optionsMonthly,
    },
    isExpired: offer.status === "expired",
  };

  return c.json<ApiResponse<PublicOfferDetail>>({ success: true, data });
});

export default app;
