/**
 * Oferta z V-Tools przy szansie — Paczka D karty szansy (docs/KARTA-SZANSY-KONTRAKT.md, „Paczka D — wdrożenie”).
 *
 * Router montowany pod `/leads` (src/routes/index.ts) PRZED głównym routerem szans — ta sama bramka
 * `API_TAB_MAP` co szansa: odczyt `handlowy/leady|pulpit`, zapis `handlowy/leady: edit`. Każda trasa bierze
 * szansę przez `leadFor` (nieusunięta + widoczna dla konta) — cudza szansa = 404.
 *
 *   GET    /leads/:id/external-offers                   lista + stan wyłącznika
 *   POST   /leads/:id/external-offers                   nowa (400 VTOOLS_DISABLED przy wyłączniku)
 *   PUT    /leads/:id/external-offers/:offerId          edycja (dozwolona także przy wyłączniku)
 *   POST   /leads/:id/external-offers/:offerId/choose   „Wybierz tę ofertę” (status `accepted`)
 *   DELETE /leads/:id/external-offers/:offerId          usunięcie
 *
 * Po każdym zapisie: wpis w dzienniku szansy (oś czasu), `touchLead`, przeliczenie kwoty szansy z wybranej
 * oferty (`syncLeadEstimateFromOffers` — tylko gdy zmienił się podpis kwot wybranej oferty, jak middleware
 * ofert CRM), a przy dodaniu — auto-przesunięcie na etap „Oferta” (jak utworzenie oferty CRM).
 */
import { Hono, type Context } from "hono";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import type { User } from "../db/schema.js";
import { getUser } from "../middleware/auth.js";
import { ApiError } from "../lib/calendar-labels.js";
import { GateError, autoAdvanceToOffer } from "../lib/lead-readiness.js";
import { assertLeadVisible } from "../lib/sales-scope.js";
import { logActivity, type DbOrTx } from "../lib/activity-log.js";
import { touchLead } from "../lib/sales-leads.js";
import { liveLead } from "../lib/lead-projects.js";
import { zonedNow } from "../lib/tz.js";
import { ambiguousAmountError } from "../lib/money.js";
import { isRealDate, MAX_CONTRACT_MONTHS, MAX_MONTHLY_NET, MAX_SETUP_NET } from "../lib/term-limits.js";
import {
  externalOfferById,
  externalOfferJson,
  externalOfferLabel,
  externalOffersJson,
  vtoolsOffersEnabled,
  type ExternalOfferRow,
} from "../lib/lead-external-offers.js";
import { externalOfferStoredFiles } from "../lib/lead-attachments.js";
import { removeStoredFiles } from "../lib/calendar-attachments.js";
import { chosenLeadOfferInfo, chosenOfferSignature, syncLeadEstimateFromOffers } from "./offers.js";

const app = new Hono();

const MAX_NUMBER_LEN = 60;
const MAX_DESCRIPTION_LEN = 500;
const FIELD = "vtools_offer";

function fail(c: Context, error: unknown, what: string) {
  if (error instanceof GateError) {
    return c.json({ success: false, error: error.message, ...error.payload }, error.status);
  }
  if (error instanceof ApiError) return c.json({ success: false, error: error.message }, error.status);
  console.error(`Błąd ${what}:`, error);
  return c.json({ success: false, error: `Błąd ${what}` }, 500);
}

function leadFor(c: Context) {
  const raw = c.req.param("id") ?? "";
  if (!/^[0-9]+$/.test(raw)) throw new ApiError(404, "Szansa nie istnieje");
  const id = Number(raw);
  const lead = liveLead(db, id);
  assertLeadVisible(getUser(c), id);
  return lead;
}

function offerIdParam(c: Context): number {
  const raw = c.req.param("offerId") ?? "";
  if (!/^[0-9]+$/.test(raw)) throw new ApiError(404, "Oferta V-Tools nie istnieje");
  return Number(raw);
}

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  try {
    const b = JSON.parse(text);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("not object");
    return b as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "Nieprawidłowy JSON");
  }
}

/**
 * Szansa zamknięta (wygrana / przegrana) — oferty V-Tools tylko do odczytu, jak tworzenie oferty CRM
 * z karty (decyzja 6 kontraktu: przegrana „bez tworzenia oferty/projektu”; po wygranej warunki żyją na zleceniu).
 */
export function assertLeadOpen(lead: typeof schema.leads.$inferSelect): void {
  if (lead.stage === "wygrany" || lead.orderId != null || lead.wonChanges != null) {
    throw new GateError(409, "Szansa jest wygrana — oferty z V-Tools są już tylko do odczytu", { code: "LEAD_CLOSED" });
  }
  if (lead.stage === "przegrany") {
    throw new GateError(409, "Szansa jest przegrana — wznów ją, żeby zmienić oferty z V-Tools", { code: "LEAD_CLOSED" });
  }
}

// ---------------------------------------------------------------------------
// Walidacja
// ---------------------------------------------------------------------------

type Parsed = {
  number?: string;
  offerDate?: string;
  monthlyNet?: number;
  setupNet?: number | null;
  contractMonths?: number | null;
  cameraCount?: number | null;
  description?: string | null;
};

const has = (b: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(b, k);

/** Liczba z JSON-a (także „1 234,50”); pusta = null. */
function num(v: unknown, label: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string") {
    const t = v.trim().replace(/\s/g, "").replace(",", ".");
    n = /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
  } else n = NaN;
  if (!Number.isFinite(n)) throw new ApiError(400, `${label}: nieprawidłowa liczba`);
  return n;
}

function amount(v: unknown, label: string, max: number): number | null {
  // R6 (kwoty-reguła 2026-11-30): string „1.500” w KWOCIE = 400 z polem (1500 czy 1,50?), nie cicha 1,5.
  const ambiguous = ambiguousAmountError(v, label);
  if (ambiguous) throw new ApiError(400, ambiguous);
  const n = num(v, label);
  if (n === null) return null;
  if (n < 0) throw new ApiError(400, `${label}: kwota nie może być ujemna`);
  if (n > max) throw new ApiError(400, `${label}: maksymalnie ${max.toLocaleString("pl-PL")} zł`);
  return Math.round(n * 100) / 100;
}

function intIn(v: unknown, label: string, min: number, max: number): number | null {
  const n = num(v, label);
  if (n === null) return null;
  if (!Number.isInteger(n) || n < min || n > max) throw new ApiError(400, `${label}: liczba całkowita ${min}–${max}`);
  return n;
}

function parseInput(b: Record<string, unknown>, partial: boolean): Parsed {
  const out: Parsed = {};
  const today = zonedNow().slice(0, 10);
  if (!partial || has(b, "number")) {
    const raw = b.number;
    if (raw !== undefined && raw !== null && typeof raw !== "string" && typeof raw !== "number") {
      throw new ApiError(400, "Numer oferty V-Tools: oczekiwano tekstu");
    }
    const t = cleanOfferNumber(String(raw ?? ""));
    if (!t) throw new ApiError(400, "Podaj numer oferty z V-Tools");
    if (t.length > MAX_NUMBER_LEN) throw new ApiError(400, `Numer oferty V-Tools: maksymalnie ${MAX_NUMBER_LEN} znaków`);
    out.number = t;
  }
  if (!partial || has(b, "offerDate")) {
    const raw = b.offerDate;
    if (raw === undefined || raw === null || raw === "") {
      if (partial) throw new ApiError(400, "Podaj datę oferty");
      out.offerDate = today;
    } else {
      if (typeof raw !== "string" || !isRealDate(raw.trim())) throw new ApiError(400, "Data oferty: format RRRR-MM-DD");
      const d = raw.trim();
      if (d < "2000-01-01") throw new ApiError(400, "Data oferty: najwcześniej 2000-01-01");
      if (d > today) throw new ApiError(400, "Data oferty nie może być z przyszłości");
      out.offerDate = d;
    }
  }
  if (!partial || has(b, "monthlyNet")) {
    const m = amount(b.monthlyNet, "Abonament miesięczny netto", MAX_MONTHLY_NET);
    if (m === null) throw new ApiError(400, "Podaj abonament miesięczny netto (0, gdy oferta jest bez abonamentu)");
    out.monthlyNet = m;
  }
  if (!partial || has(b, "setupNet")) out.setupNet = amount(b.setupNet, "Wdrożenie (jednorazowo) netto", MAX_SETUP_NET);
  if (!partial || has(b, "contractMonths")) out.contractMonths = intIn(b.contractMonths, "Długość umowy (mies.)", 1, MAX_CONTRACT_MONTHS);
  if (!partial || has(b, "cameraCount")) out.cameraCount = intIn(b.cameraCount, "Liczba kamer", 0, 10000);
  if (!partial || has(b, "description")) {
    const raw = b.description;
    if (raw !== undefined && raw !== null && typeof raw !== "string") throw new ApiError(400, "Opis: oczekiwano tekstu");
    const t = (raw ?? "").trim();
    if (t.length > MAX_DESCRIPTION_LEN) throw new ApiError(400, `Opis: maksymalnie ${MAX_DESCRIPTION_LEN} znaków`);
    out.description = t || null;
  }
  return out;
}

/** Po scaleniu z istniejącym wierszem: oferta musi coś kosztować. */
function assertHasAmount(monthly: number | null | undefined, setup: number | null | undefined): void {
  if (!((monthly ?? 0) > 0) && !((setup ?? 0) > 0)) {
    throw new ApiError(400, "Oferta bez kwot — podaj abonament albo kwotę wdrożenia");
  }
}

/**
 * Numer do zapisu (V2): bez znaków niewidocznych (zero-width, BOM, soft hyphen, sterujące), NBSP i inne
 * odstępy → spacja, zredukowane spacje, NFC. Kopiowanie z V-Tools/PDF lubi przemycić takie znaki.
 */
export function cleanOfferNumber(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/[​-‍⁠﻿­]/g, "")
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Klucz porównania duplikatu (V2): oczyszczony + NFKC + wielkość liter z polskimi znakami (SQLite `lower()` zna tylko ASCII). */
export function offerNumberKey(raw: string): string {
  return cleanOfferNumber(raw).normalize("NFKC").toLocaleLowerCase("pl");
}

function assertUniqueNumber(dbx: DbOrTx, leadId: number, number: string, exceptId?: number): void {
  const conds = [eq(schema.leadExternalOffers.leadId, leadId)];
  if (exceptId != null) conds.push(ne(schema.leadExternalOffers.id, exceptId));
  const key = offerNumberKey(number);
  const rows = dbx
    .select({ number: schema.leadExternalOffers.number })
    .from(schema.leadExternalOffers)
    .where(and(...conds))
    .all();
  if (rows.some((r) => offerNumberKey(r.number) === key)) {
    throw new ApiError(409, `Ta szansa ma już ofertę V-Tools nr ${number}`);
  }
}

// ---------------------------------------------------------------------------
// Wspólne skutki zapisu
// ---------------------------------------------------------------------------

const pl = (v: number | null | undefined) => (v == null ? "—" : `${v.toLocaleString("pl-PL")} zł`);

/** Przelicza kwotę szansy z wybranej oferty, gdy zapis zmienił jej kwoty albo wybór (R7 jak middleware ofert). */
function syncEstimate(tx: DbOrTx, leadId: number, sigBefore: string, user: User | null | undefined): void {
  if (chosenOfferSignature(tx, leadId) === sigBefore) return;
  syncLeadEstimateFromOffers(tx, leadId, { force: true, user: user ?? null });
}

function payload(leadId: number, item?: ExternalOfferRow | null) {
  const items = externalOffersJson(db, leadId);
  return {
    item: item ? items.find((i) => i.id === item.id) ?? externalOfferJson(item) : null,
    items,
    enabled: vtoolsOffersEnabled(),
    chosenOffer: chosenLeadOfferInfo(db, leadId),
  };
}

// ---------------------------------------------------------------------------
// Trasy
// ---------------------------------------------------------------------------

app.get("/:id{[0-9]+}/external-offers", (c) => {
  try {
    const lead = leadFor(c);
    return c.json({ success: true, data: payload(lead.id) });
  } catch (error) {
    return fail(c, error, "odczytu ofert V-Tools");
  }
});

app.post("/:id{[0-9]+}/external-offers", async (c) => {
  try {
    const user = getUser(c);
    const lead = leadFor(c);
    if (!vtoolsOffersEnabled()) {
      throw new GateError(400, "Dodawanie ofert z V-Tools jest wyłączone — zrób ofertę w CRM", { code: "VTOOLS_DISABLED" });
    }
    assertLeadOpen(lead);
    const input = parseInput(await jsonBody(c), false);
    assertHasAmount(input.monthlyNet, input.setupNet);
    const created = db.transaction((tx) => {
      assertUniqueNumber(tx, lead.id, input.number!);
      const sigBefore = chosenOfferSignature(tx, lead.id);
      const row = tx
        .insert(schema.leadExternalOffers)
        .values({
          leadId: lead.id,
          number: input.number!,
          offerDate: input.offerDate!,
          monthlyNet: input.monthlyNet!,
          setupNet: input.setupNet ?? null,
          contractMonths: input.contractMonths ?? null,
          cameraCount: input.cameraCount ?? null,
          description: input.description ?? null,
          status: "sent",
          createdBy: user?.id ?? null,
          updatedBy: user?.id ?? null,
        })
        .returning()
        .get();
      logActivity(tx, {
        entityType: "lead",
        entityId: lead.id,
        objectId: lead.objectId,
        user,
        action: "linked",
        field: FIELD,
        newValue: row.number,
        summary: `Dodano ofertę ${externalOfferLabel(row)}: abonament ${pl(row.monthlyNet)}, wdrożenie ${pl(row.setupNet)}`,
      });
      touchLead(tx, lead.id);
      syncEstimate(tx, lead.id, sigBefore, user);
      // Jak utworzenie oferty CRM: nowy/kontakt/wizja → „Oferta”, gdy bramka przechodzi (inaczej etap stoi).
      // Zapis przeszedł bramkę `handlowy/leady: edit` (API_TAB_MAP) — konto prowadzi szansę (D-3, R3).
      autoAdvanceToOffer(tx, lead.id, user);
      return row;
    });
    return c.json({ success: true, data: payload(lead.id, created) }, 201);
  } catch (error) {
    return fail(c, error, "zapisu oferty V-Tools");
  }
});

app.put("/:id{[0-9]+}/external-offers/:offerId{[0-9]+}", async (c) => {
  try {
    const user = getUser(c);
    const lead = leadFor(c);
    const offerId = offerIdParam(c);
    const before = externalOfferById(db, lead.id, offerId);
    if (!before) throw new ApiError(404, "Oferta V-Tools nie istnieje");
    assertLeadOpen(lead);
    const b = await jsonBody(c);
    const input = parseInput(b, true);
    // Status przez PUT: tylko „wysłana” ↔ „odrzucona”. Wybór („wybrana”) — POST …/choose.
    let status: ExternalOfferRow["status"] | undefined;
    if (has(b, "status")) {
      if (b.status !== "sent" && b.status !== "rejected") {
        throw new ApiError(400, "Status: dozwolone sent (wysłana) albo rejected (odrzucona); wybór oferty — „Wybierz tę ofertę”");
      }
      status = b.status;
    }
    const next = { ...before, ...input, ...(status ? { status } : {}) };
    assertHasAmount(next.monthlyNet, next.setupNet);
    // V1: różnice liczone PRZED zapisem — PUT bez zmian (np. „Zapisz” w nietkniętym oknie) nie rusza
    // `updated_by`/`updated_at` i nie dopisuje wpisu na oś czasu.
    const changes: string[] = [];
    if (next.number !== before.number) changes.push(`numer ${before.number} → ${next.number}`);
    if (next.offerDate !== before.offerDate) changes.push(`data ${before.offerDate} → ${next.offerDate}`);
    if (next.monthlyNet !== before.monthlyNet) changes.push(`abonament ${pl(before.monthlyNet)} → ${pl(next.monthlyNet)}`);
    if (next.setupNet !== before.setupNet) changes.push(`wdrożenie ${pl(before.setupNet)} → ${pl(next.setupNet)}`);
    if (next.contractMonths !== before.contractMonths) changes.push(`umowa ${before.contractMonths ?? "—"} → ${next.contractMonths ?? "—"} mies.`);
    if (next.cameraCount !== before.cameraCount) changes.push(`kamery ${before.cameraCount ?? "—"} → ${next.cameraCount ?? "—"}`);
    if (next.description !== before.description) changes.push("opis");
    if (next.status !== before.status) changes.push(next.status === "rejected" ? "odrzucona" : "przywrócona jako wysłana");
    if (!changes.length) return c.json({ success: true, data: payload(lead.id, before) });
    const updated = db.transaction((tx) => {
      if (input.number && offerNumberKey(input.number) !== offerNumberKey(before.number)) assertUniqueNumber(tx, lead.id, input.number, before.id);
      const sigBefore = chosenOfferSignature(tx, lead.id);
      const row = tx
        .update(schema.leadExternalOffers)
        .set({ ...input, ...(status ? { status } : {}), updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
        .where(eq(schema.leadExternalOffers.id, before.id))
        .returning()
        .get();
      logActivity(tx, {
        entityType: "lead",
        entityId: lead.id,
        objectId: lead.objectId,
        user,
        action: row.status !== before.status ? "status_changed" : "updated",
        field: FIELD,
        oldValue: row.status !== before.status ? before.status : before.number,
        newValue: row.status !== before.status ? row.status : row.number,
        summary: `Zmieniono ofertę ${externalOfferLabel(row)}: ${changes.join(", ")}`,
      });
      touchLead(tx, lead.id);
      syncEstimate(tx, lead.id, sigBefore, user);
      return row;
    });
    return c.json({ success: true, data: payload(lead.id, updated) });
  } catch (error) {
    return fail(c, error, "zapisu oferty V-Tools");
  }
});

/**
 * „Wybierz tę ofertę”: status `accepted` (jak oferta CRM zaakceptowana — wygrywa w `pickLeadOffer`
 * z każdą wysłaną). Jedna wybrana naraz: inna wybrana oferta V-Tools wraca na „wysłana”. Oferta CRM
 * zaakceptowana (po akceptacji w module Ofert / po wygranej) blokuje wybór — 409.
 */
app.post("/:id{[0-9]+}/external-offers/:offerId{[0-9]+}/choose", (c) => {
  try {
    const user = getUser(c);
    const lead = leadFor(c);
    const offerId = offerIdParam(c);
    const target = externalOfferById(db, lead.id, offerId);
    if (!target) throw new ApiError(404, "Oferta V-Tools nie istnieje");
    assertLeadOpen(lead);
    const crmAccepted = db
      .select({ number: schema.offers.number })
      .from(schema.offers)
      .where(and(eq(schema.offers.leadId, lead.id), eq(schema.offers.status, "accepted")))
      .get();
    if (crmAccepted) {
      throw new GateError(409, `Szansa ma już zaakceptowaną ofertę ${crmAccepted.number} — wybór oferty z V-Tools jest niemożliwy`, {
        code: "CRM_OFFER_ACCEPTED",
      });
    }
    const updated = db.transaction((tx) => {
      const sigBefore = chosenOfferSignature(tx, lead.id);
      const prev = tx
        .select()
        .from(schema.leadExternalOffers)
        .where(
          and(
            eq(schema.leadExternalOffers.leadId, lead.id),
            eq(schema.leadExternalOffers.status, "accepted"),
            ne(schema.leadExternalOffers.id, target.id)
          )
        )
        .all();
      if (prev.length) {
        tx.update(schema.leadExternalOffers)
          .set({ status: "sent", updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
          .where(inArray(schema.leadExternalOffers.id, prev.map((p) => p.id)))
          .run();
      }
      const row =
        target.status === "accepted"
          ? target
          : tx
              .update(schema.leadExternalOffers)
              .set({ status: "accepted", updatedBy: user?.id ?? null, updatedAt: sql`(datetime('now'))` })
              .where(eq(schema.leadExternalOffers.id, target.id))
              .returning()
              .get();
      if (target.status !== "accepted") {
        logActivity(tx, {
          entityType: "lead",
          entityId: lead.id,
          objectId: lead.objectId,
          user,
          action: "status_changed",
          field: FIELD,
          oldValue: target.status,
          newValue: "accepted",
          summary:
            `Wybrano ofertę ${externalOfferLabel(row)}` +
            (prev.length ? ` (zamiast ${prev.map((p) => externalOfferLabel(p)).join(", ")})` : ""),
        });
        touchLead(tx, lead.id);
      }
      syncEstimate(tx, lead.id, sigBefore, user);
      return row;
    });
    return c.json({ success: true, data: payload(lead.id, updated) });
  } catch (error) {
    return fail(c, error, "wyboru oferty V-Tools");
  }
});

app.delete("/:id{[0-9]+}/external-offers/:offerId{[0-9]+}", (c) => {
  try {
    const user = getUser(c);
    const lead = leadFor(c);
    const offerId = offerIdParam(c);
    const target = externalOfferById(db, lead.id, offerId);
    if (!target) throw new ApiError(404, "Oferta V-Tools nie istnieje");
    assertLeadOpen(lead);
    // Pliki oferty (migracja 0130): kaskada FK czyści wiersze, dysk sprzątamy po commicie.
    const files = externalOfferStoredFiles(db, target.id);
    db.transaction((tx) => {
      const sigBefore = chosenOfferSignature(tx, lead.id);
      tx.delete(schema.leadExternalOffers).where(eq(schema.leadExternalOffers.id, target.id)).run();
      logActivity(tx, {
        entityType: "lead",
        entityId: lead.id,
        objectId: lead.objectId,
        user,
        action: "unlinked",
        field: FIELD,
        oldValue: target.number,
        summary: `Usunięto ofertę ${externalOfferLabel(target)}`,
      });
      touchLead(tx, lead.id);
      syncEstimate(tx, lead.id, sigBefore, user);
    });
    removeStoredFiles(files);
    return c.json({ success: true, data: payload(lead.id) });
  } catch (error) {
    return fail(c, error, "usuwania oferty V-Tools");
  }
});

export default app;
