/**
 * Gotowość szansy i bramki etapów (Faza 2, agent R2 — docs/PIPELINE-FAZA-2-KONTRAKT.md,
 * sekcja „API (ustalone przez R2)”). Jedno miejsce liczy, czego szansie brakuje do
 * etapu docelowego — front tylko to wyświetla (lustro wyłącznie do natychmiastowego
 * podświetlenia).
 *
 * Zasady (plan v2 + decyzje właściciela):
 *  - wymagania kumulatywne wg tabeli etapów v2, zależne od usług (kamery → liczba kamer,
 *    abonament → długość umowy),
 *  - szansa wskazująca obiekt z kartoteki czyta adres/pinezkę/rodzaj z OBIEKTU,
 *  - rodzaj szansy: rozbudowa startuje z kompletem do „wizji”, odnowienie pomija wizję,
 *  - „najpierw automat, potem pole”: telefon/e-mail z kartoteki, osoba kontaktowa
 *    kontrahenta, kontakt na obiekcie = osoba kontaktowa, kamery/długość z oferty.
 *
 * Tu mieszka też model „było → będzie” (`ServiceChanges`) i jego zastosowanie do
 * kartoteki: nowe usługi i przyrost kamer jako OSOBNE okresy (ANALIZA-D2 pkt 5 —
 * zamknięcie starego okresu i otwarcie nowego z łączną liczbą podwaja kamery).
 */
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { schema } from "../db/index.js";
import { LEAD_OPEN_STAGES, type LeadStage, type User } from "../db/schema.js";
import { logActivity, type DbOrTx } from "./activity-log.js";
import { ApiError } from "./calendar-labels.js";
import {
  SERVICE_BY_KEY,
  SERVICE_KEYS,
  SERVICE_REGISTRY,
  normalizeServiceKey,
  servicesFromObjectFlags,
  type ServiceKey,
} from "./service-registry.js";
import { syncObjectServiceFlags } from "./object-services.js";
import { zonedNow } from "./tz.js";
import { contractEndDate } from "./term-limits.js";
import { pickLeadOffer } from "./lead-offer-choice.js";
import { externalOffersByLead, mergeOfferCandidates, type ExternalOfferRow } from "./lead-external-offers.js";
import { camerasPl } from "./pl-plural.js";

// ---------------------------------------------------------------------------
// Typy kontraktu
// ---------------------------------------------------------------------------

export type ReadinessWhere = "szansa" | "obiekt" | "kontakt" | "oferta" | "wygrana";

export interface ReadinessAction {
  kind: "contactFromContractor" | "addContact" | "createOffer" | "pickObject";
  label: string;
}

export interface ReadinessItem {
  key: string;
  label: string;
  stage: LeadStage;
  where: ReadinessWhere;
  field: string | null;
  contactId?: number | null;
  objectId?: number | null;
  action?: ReadinessAction | null;
  hint?: string | null;
}

export interface LeadReadiness {
  stage: LeadStage;
  nextStage: LeadStage | null;
  missing: ReadinessItem[];
  done: number;
  total: number;
  maxStage: LeadStage | null;
  blocked: Partial<Record<LeadStage, number>>;
  hints: ReadinessItem[];
}

export const STAGE_LABELS: Record<LeadStage, string> = {
  nowy: "Nowy",
  kontakt: "Kontakt",
  wizja: "Wizja lokalna",
  oferta: "Oferta",
  negocjacje: "Negocjacje",
  wygrany: "Wygrany",
  przegrany: "Przegrany",
};

/** Kolejność etapów (pozycja w lejku; „przegrany” poza osią). */
const STAGE_INDEX: Record<LeadStage, number> = {
  nowy: 0,
  kontakt: 1,
  wizja: 2,
  oferta: 3,
  negocjacje: 4,
  wygrany: 5,
  przegrany: -1,
};

/** Otwarte etapy w kolejności dla rodzaju szansy (odnowienie pomija wizję). */
export function stageOrder(kind: string | null | undefined): LeadStage[] {
  return kind === "odnowienie" ? ["nowy", "kontakt", "oferta", "negocjacje"] : [...LEAD_OPEN_STAGES];
}

// ---------------------------------------------------------------------------
// Dane wejściowe (batch)
// ---------------------------------------------------------------------------

type LeadRow = typeof schema.leads.$inferSelect;
type ContactRow = typeof schema.contacts.$inferSelect;

export interface ReadinessInput {
  lead: LeadRow;
  contractor: { phone: string | null; email: string | null; contactPerson: string | null } | null;
  object: typeof schema.objects.$inferSelect | null;
  contacts: ContactRow[];
  siteContact: ContactRow | null;
  offersCount: number;
  /** Oferta „najlepsza” do automatów: wysłana i ważna, inaczej najnowsza. */
  offer: { contractMonths: number | null; cameras: number; hasMonthly: boolean } | null;
}

function parseParams(raw: unknown): Record<string, unknown> | null {
  if (raw == null) return null;
  if (typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

/** Pozycja oferty to kamera: kategoria towaru „Kamery…”, a bez towaru z magazynu — nazwa „kamera/kamery …” (nie „uchwyt do kamer”). */
const CAMERA_CATEGORY_RE = /^\s*kamer/i;
const CAMERA_NAME_RE = /(^|[^\p{L}])kamer[ay]([^\p{L}]|$)/iu;
const NOT_CAMERA_NAME_RE = /(^|[^\p{L}])(do|dla|pod)\s+kamer/iu;

type CameraSection = { id: number; category: string; isOptional: boolean | null; variantGroup: string | null; variantSelected: boolean | null; params: unknown };
type CameraItem = {
  sectionId: number;
  warehouseItemId: number | null;
  isOptional: boolean | null;
  source: string | null;
  kind: string | null;
  name: string;
  qty: number | null;
};

/** Kategorie towarów magazynu dla pozycji oferty (jedno zapytanie) — wejście `offerCameraCount`. */
export function offerItemCategories(dbx: DbOrTx, items: readonly { warehouseItemId: number | null }[]): Map<number, string | null> {
  const ids = [...new Set(items.map((i) => i.warehouseItemId).filter((v): v is number => v != null))];
  if (!ids.length) return new Map();
  return new Map(
    dbx
      .select({ id: schema.warehouseItems.id, category: schema.warehouseItems.category })
      .from(schema.warehouseItems)
      .where(inArray(schema.warehouseItems.id, ids))
      .all()
      .map((r) => [r.id, r.category])
  );
}

/**
 * Liczba kamer z oferty — JEDNA funkcja dla readiness i arkusza wygranej (G9, bughunt 2026-11;
 * reguła QA D4/B5). Sekcje `cctv` liczone do sumy (bez opcji i niewybranych wariantów): parametr
 * pakietu `cameras`, a gdy go nie ma — suma ilości pozycji-kamer (towar z kategorii „Kamery”,
 * ręczna pozycja „Kamera …”), bez pozycji opcjonalnych i usług. Parametr bije pozycje w tej
 * samej sekcji (pakiet parametryczny ma i parametr, i pozycje — bez tego kamery liczyłyby się podwójnie).
 */
export function offerCameraCount(
  sections: readonly CameraSection[],
  items: readonly CameraItem[],
  whCategory: ReadonlyMap<number, string | null> = new Map()
): number {
  const counted = sections.filter((s) => s.category === "cctv" && !s.isOptional && (!s.variantGroup || s.variantSelected));
  if (counted.length === 0) return 0;
  const isCamera = (it: CameraItem): boolean => {
    if (it.isOptional || it.source === "service" || it.kind === "labour" || it.kind === "subscription") return false;
    const cat = it.warehouseItemId != null ? whCategory.get(it.warehouseItemId) : null;
    if (cat) return CAMERA_CATEGORY_RE.test(cat);
    return CAMERA_NAME_RE.test(it.name) && !NOT_CAMERA_NAME_RE.test(it.name);
  };
  let total = 0;
  for (const s of counted) {
    const n = Number(parseParams(s.params)?.cameras);
    if (Number.isFinite(n) && n > 0) {
      total += n;
      continue;
    }
    for (const it of items) {
      if (it.sectionId !== s.id || !isCamera(it)) continue;
      const q = Number(it.qty);
      if (Number.isFinite(q) && q > 0) total += Math.round(q);
    }
  }
  return total;
}

/**
 * Zbiera dane do readiness dla wielu szans naraz (po jednym zapytaniu na wymiar —
 * lista i kanban, bez N+1).
 */
export function loadReadinessInputs(dbx: DbOrTx, leads: LeadRow[]): Map<number, ReadinessInput> {
  const out = new Map<number, ReadinessInput>();
  if (leads.length === 0) return out;
  const leadIds = leads.map((l) => l.id);
  const contractorIds = [...new Set(leads.map((l) => l.contractorId).filter((v): v is number => v != null))];
  const objectIds = [...new Set(leads.map((l) => l.objectId).filter((v): v is number => v != null))];
  const siteIds = [...new Set(leads.map((l) => l.siteContactId).filter((v): v is number => v != null))];

  const contractors = new Map(
    (contractorIds.length
      ? dbx
          .select({
            id: schema.contractors.id,
            phone: schema.contractors.phone,
            email: schema.contractors.email,
            contactPerson: schema.contractors.contactPerson,
          })
          .from(schema.contractors)
          .where(inArray(schema.contractors.id, contractorIds))
          .all()
      : []
    ).map((r) => [r.id, r])
  );
  const objects = new Map(
    (objectIds.length ? dbx.select().from(schema.objects).where(inArray(schema.objects.id, objectIds)).all() : []).map(
      (r) => [r.id, r]
    )
  );
  const contactConds = [inArray(schema.contacts.leadId, leadIds)];
  if (contractorIds.length) contactConds.push(inArray(schema.contacts.contractorId, contractorIds));
  if (objectIds.length) contactConds.push(inArray(schema.contacts.objectId, objectIds));
  const contacts = dbx
    .select()
    .from(schema.contacts)
    .where(and(eq(schema.contacts.active, true), or(...contactConds)))
    .orderBy(desc(schema.contacts.isPrimary), schema.contacts.id)
    .all();
  const sites = new Map(
    (siteIds.length ? dbx.select().from(schema.contacts).where(inArray(schema.contacts.id, siteIds)).all() : []).map(
      (r) => [r.id, r]
    )
  );

  const offers = dbx
    .select({
      id: schema.offers.id,
      leadId: schema.offers.leadId,
      status: schema.offers.status,
      validUntil: schema.offers.validUntil,
      contractMonths: schema.offers.contractMonths,
      date: schema.offers.date,
      createdAt: schema.offers.createdAt,
    })
    .from(schema.offers)
    .where(inArray(schema.offers.leadId, leadIds))
    .orderBy(desc(schema.offers.date), desc(schema.offers.id))
    .all();
  const today = zonedNow().slice(0, 10);
  const countByLead = new Map<number, number>();
  const offersByLead = new Map<number, (typeof offers)[number][]>();
  for (const o of offers) {
    if (o.leadId == null) continue;
    countByLead.set(o.leadId, (countByLead.get(o.leadId) ?? 0) + 1);
    const list = offersByLead.get(o.leadId) ?? [];
    list.push(o);
    offersByLead.set(o.leadId, list);
  }
  // Paczka D: oferty przepisane z V-Tools liczą się jak oferty CRM — do bramki „Oferta” (licznik)
  // i do wyboru oferty bramek (kamery, długość umowy, abonament) wspólną regułą `pickLeadOffer`.
  const extByLead = externalOffersByLead(dbx, leadIds);
  for (const [leadId, list] of extByLead) countByLead.set(leadId, (countByLead.get(leadId) ?? 0) + list.length);
  // ADV-L7 (bughunt 2026-11-ADV-L): oferta bramek etapów (kamery, długość umowy) wybierana TĄ SAMĄ
  // regułą co kwota szansy (H1) i domyślna oferta arkusza wygranej — `pickLeadOffer`, status efektywny.
  // Wcześniej: najnowsza ważna wysłana, a bez niej najnowsza o DOWOLNYM statusie (także odrzucona).
  const bestByLead = new Map<number, (typeof offers)[number]>();
  const bestExtByLead = new Map<number, ExternalOfferRow>();
  for (const leadId of new Set([...offersByLead.keys(), ...extByLead.keys()])) {
    const best = pickLeadOffer(mergeOfferCandidates(offersByLead.get(leadId) ?? [], extByLead.get(leadId) ?? []), today);
    if (best?.source === "crm") bestByLead.set(leadId, best.row);
    else if (best?.source === "vtools") bestExtByLead.set(leadId, best.row);
  }
  const bestIds = [...bestByLead.values()].map((o) => o.id);
  const sections = bestIds.length
    ? dbx.select().from(schema.offerSections).where(inArray(schema.offerSections.offerId, bestIds)).all()
    : [];
  // G9: pozycje najlepszych ofert — kamery liczone tą samą funkcją co arkusz wygranej.
  const bestItems = bestIds.length
    ? dbx.select().from(schema.offerItems).where(inArray(schema.offerItems.offerId, bestIds)).all()
    : [];
  const monthly = new Set(bestItems.filter((i) => i.billing === "monthly").map((i) => i.offerId));
  const whCategory = offerItemCategories(dbx, bestItems);

  for (const l of leads) {
    const ctr = l.contractorId != null ? contractors.get(l.contractorId) ?? null : null;
    const obj = l.objectId != null ? objects.get(l.objectId) ?? null : null;
    const best = bestByLead.get(l.id);
    const bestExt = bestExtByLead.get(l.id);
    out.set(l.id, {
      lead: l,
      contractor: ctr ? { phone: ctr.phone, email: ctr.email, contactPerson: ctr.contactPerson } : null,
      object: obj,
      contacts: contacts.filter(
        (c) =>
          c.leadId === l.id ||
          (l.contractorId != null && c.contractorId === l.contractorId) ||
          (l.objectId != null && c.objectId === l.objectId && (c.contractorId == null || c.contractorId === l.contractorId))
      ),
      siteContact: l.siteContactId != null ? sites.get(l.siteContactId) ?? null : null,
      offersCount: countByLead.get(l.id) ?? 0,
      offer: best
        ? {
            contractMonths: best.contractMonths ?? null,
            cameras: offerCameraCount(
              sections.filter((s) => s.offerId === best.id),
              bestItems.filter((i) => i.offerId === best.id),
              whCategory
            ),
            hasMonthly: monthly.has(best.id),
          }
        : bestExt
          ? {
              contractMonths: bestExt.contractMonths ?? null,
              cameras: bestExt.cameraCount ?? 0,
              hasMonthly: (bestExt.monthlyNet ?? 0) > 0,
            }
          : null,
    });
  }
  return out;
}

/** Jedna szansa po id — dane do bramki (PATCH/PUT/POST, win). */
export function loadReadinessInput(dbx: DbOrTx, leadId: number): ReadinessInput | null {
  const lead = dbx.select().from(schema.leads).where(eq(schema.leads.id, leadId)).get();
  if (!lead) return null;
  return loadReadinessInputs(dbx, [lead]).get(leadId) ?? null;
}

// ---------------------------------------------------------------------------
// Reguły
// ---------------------------------------------------------------------------

const blank = (v: unknown) => v == null || (typeof v === "string" && !v.trim());
const hasName = (c: { firstName: string | null; lastName: string | null }) =>
  !blank(c.firstName) || !blank(c.lastName);
const personName = (c: { firstName: string | null; lastName: string | null }) =>
  `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim();
const contactComplete = (c: ContactRow) => hasName(c) && !blank(c.phone) && !blank(c.email);
const hasPin = (r: { mapsUrl?: string | null; lat?: number | null; lng?: number | null }) =>
  !blank(r.mapsUrl) || (r.lat != null && r.lng != null);

function leadServices(raw: unknown): ServiceKey[] {
  if (!Array.isArray(raw)) return [];
  const out: ServiceKey[] = [];
  for (const v of raw) {
    const k = normalizeServiceKey(v);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/** Czy szansa niesie abonament: usługa abonamentowa i kwota miesięczna > 0 (z szansy albo oferty). */
export function hasSubscription(services: readonly ServiceKey[], monthly: number | null | undefined): boolean {
  return services.some((s) => SERVICE_BY_KEY[s]?.subscription) && (monthly ?? 0) > 0;
}

interface Check {
  ok: boolean;
  item: ReadinessItem;
}

function item(stage: LeadStage, key: string, label: string, where: ReadinessWhere, field: string | null, extra: Partial<ReadinessItem> = {}): ReadinessItem {
  return { key, label, stage, where, field, ...extra };
}

/** Najlepszy kandydat na osobę kontaktową (kompletny, potem główny, potem najstarszy). */
function bestContact(inp: ReadinessInput): ContactRow | null {
  return inp.contacts.find(contactComplete) ?? inp.contacts[0] ?? null;
}

/** Wymagania WŁASNE etapu (nie kumulatywnie). `hints` dopisuje podpowiedzi nieblokujące. */
function stageChecks(inp: ReadinessInput, stage: LeadStage, hints: ReadinessItem[] | null): Check[] {
  const l = inp.lead;
  const kind = l.kind ?? "nowy_obiekt";
  const out: Check[] = [];
  const push = (ok: boolean, it: ReadinessItem) => out.push({ ok, item: it });

  if (stage === "nowy") {
    push(l.contractorId != null || !blank(l.prospectNip), item("nowy", "client", "Klient (NIP)", "szansa", "prospectNip"));
    const reach =
      !blank(l.prospectPhone) ||
      !blank(l.prospectEmail) ||
      !blank(inp.contractor?.phone) ||
      !blank(inp.contractor?.email) ||
      inp.contacts.some((c) => !blank(c.phone) || !blank(c.email));
    push(reach, item("nowy", "clientPhoneOrEmail", "Telefon lub e-mail klienta", "szansa", "prospectPhone"));
  }

  if (stage === "kontakt") {
    const complete = inp.contacts.find(contactComplete);
    if (complete) {
      for (const k of ["contactName", "contactPhone", "contactEmail"]) push(true, item("kontakt", k, k, "kontakt", null));
    } else {
      const cand = inp.contacts[0] ?? null;
      if (!cand) {
        const cp = inp.contractor?.contactPerson?.trim();
        const action: ReadinessAction = cp
          ? { kind: "contactFromContractor", label: `Zapisz „${cp}” z kartoteki klienta jako osobę kontaktową` }
          : { kind: "addContact", label: "Dodaj osobę kontaktową" };
        push(
          false,
          item("kontakt", "contact", "Osoba kontaktowa (imię i telefon albo e-mail)", "kontakt", null, {
            contactId: null,
            action,
            hint: "Wystarczy telefon albo e-mail",
          })
        );
      } else {
        const who = personName(cand) || "osoby kontaktowej";
        push(hasName(cand), item("kontakt", "contactName", "Imię albo nazwisko osoby kontaktowej", "kontakt", "firstName", { contactId: cand.id }));
        // Decyzja właściciela (2026-11-27): do „kontaktu” wystarczy telefon ALBO e-mail.
        // E-mail do faktur i telefon osoby na obiekcie egzekwuje dopiero etap „wygrany”.
        push(
          !blank(cand.phone) || !blank(cand.email),
          item("kontakt", "contactPhone", `Telefon albo e-mail: ${who}`, "kontakt", "phone", { contactId: cand.id })
        );
      }
    }
    const svcOk =
      leadServices(l.services).length > 0 ||
      (kind === "odnowienie" && inp.object != null && servicesFromObjectFlags(inp.object).length > 0);
    push(svcOk, item("kontakt", "services", "Co najmniej jedna usługa", "szansa", "services"));
    // Odnowienie nie ma etapu wizji (R3, przegląd 2. rundy D-5): obiekt z kartoteki
    // jest wymagany już do „kontaktu”, inaczej `blocked.wizja` liczył się dla etapu, którego nie ma.
    if (kind === "odnowienie" && l.objectId == null) {
      push(
        false,
        item("kontakt", "objectId", "Obiekt z kartoteki", "szansa", "objectId", {
          action: { kind: "pickObject", label: "Wybierz obiekt klienta" },
          hint: "Odnowienie dotyczy istniejącego obiektu",
        })
      );
    }
  }

  if (stage === "wizja") {
    if (kind === "odnowienie") {
      // bez wymagań — odnowienie pomija wizję (obiekt sprawdza „kontakt”)
    } else if (kind === "rozbudowa" && l.objectId == null) {
      push(
        false,
        item("wizja", "objectId", "Obiekt z kartoteki", "szansa", "objectId", {
          action: { kind: "pickObject", label: "Wybierz obiekt klienta" },
          hint: "Rozbudowa dotyczy istniejącego obiektu",
        })
      );
    } else if (inp.object) {
      const o = inp.object;
      {
        // Dane obiektu spoza portfela handlowca (R3, K2-1) nie trafiają do kartoteki —
        // `PATCH /leads/:id/object` zapisuje je wtedy NA SZANSIE; bramka czyta oba miejsca.
        const objPin = hasPin({ mapsUrl: o.mapsUrl, lat: o.latitude, lng: o.longitude }) || hasPin(l);
        push(
          objPin || !blank(o.address) || !blank(l.address),
          item("wizja", "objectPin", "Adres albo pinezka obiektu", "obiekt", "mapsUrl", {
            objectId: o.id,
            hint: "Uzupełnij raz — zapisze się w kartotece obiektu",
          })
        );
        if (hints) {
          if (blank(o.objectKind) && blank(l.objectKind)) {
            hints.push(item("wizja", "objectKind", "Rodzaj obiektu (kartoteka)", "obiekt", "objectKind", { objectId: o.id }));
          }
          if (!objPin && (!blank(o.address) || !blank(l.address))) {
            hints.push(item("wizja", "objectPin", "Pinezka obiektu (kartoteka)", "obiekt", "mapsUrl", { objectId: o.id }));
          }
        }
      }
    } else {
      push(!blank(l.objectKind), item("wizja", "objectKind", "Rodzaj obiektu", "szansa", "objectKind"));
      // Decyzja właściciela (2026-11-27): do „wizji” wystarczy pinezka ALBO adres.
      // Adres nowego obiektu (potrzebny na zleceniu) egzekwuje arkusz wygranej (WIN_MISSING: objectAddress).
      push(hasPin(l) || !blank(l.address), item("wizja", "objectPin", "Pinezka na mapie albo adres obiektu", "szansa", "mapsUrl"));
      push(l.installationType != null, item("wizja", "installationType", "Typ instalacji (nowa / przejęcie)", "szansa", "installationType"));
      if (hints && blank(l.plannedObjectName)) {
        hints.push(
          item("wizja", "plannedObjectName", "Nazwa obiektu", "szansa", "plannedObjectName", {
            hint: "Bez nazwy obiekt dostanie tytuł szansy",
          })
        );
      }
    }
  }

  if (stage === "oferta") {
    push(
      inp.offersCount > 0,
      item("oferta", "offer", "Oferta przy szansie", "oferta", null, {
        action: { kind: "createOffer", label: "Zrób ofertę" },
      })
    );
  }

  if (stage === "wygrany") {
    const services = leadServices(l.services);
    const monthly = l.estimatedMonthly ?? null;
    // Abonament: usługi szansy, a przy obiekcie z kartoteki także jego (odnowienie bez chipów).
    const subServices = inp.object ? [...new Set([...services, ...servicesFromObjectFlags(inp.object)])] : services;
    const subscription =
      hasSubscription(subServices, monthly) || (inp.offer?.hasMonthly === true && subServices.some((s) => SERVICE_BY_KEY[s]?.subscription));
    const contractMonths = l.contractMonths ?? inp.offer?.contractMonths ?? null;
    if (kind === "odnowienie") {
      push(!blank(l.serviceStartDate), item("wygrany", "serviceStartDate", "Od kiedy nowe warunki", "szansa", "serviceStartDate"));
      if (subscription) push(contractMonths != null, item("wygrany", "contractMonths", "Długość umowy (mies.)", "szansa", "contractMonths"));
    } else {
      const person = bestContact(inp);
      const invoice =
        !blank(l.invoiceEmail) || !blank(inp.contractor?.email) || !blank(person?.email) || !blank(l.prospectEmail);
      push(
        invoice,
        item("wygrany", "invoiceEmail", "E-mail do faktur", "szansa", "invoiceEmail", {
          hint: "Domyślnie e-mail klienta albo osoby kontaktowej",
        })
      );
      const site = inp.siteContact;
      const siteOk =
        (site != null && hasName(site) && !blank(site.phone)) ||
        (person != null && hasName(person) && !blank(person.phone)) ||
        (!blank(inp.contractor?.contactPerson) && !blank(inp.contractor?.phone));
      push(
        siteOk,
        item("wygrany", "siteContact", "Kontakt na obiekcie (osoba i telefon)", "szansa", "siteContactId", {
          hint: "Domyślnie osoba kontaktowa szansy",
        })
      );
      /*
       * T8 (test 2026-11-28): lista „do zlecenia” = to, czego zażąda arkusz wygranej (`winGate`).
       * Adres NOWEGO obiektu (decyzja 2026-11-27: pinezka wystarcza do wizji, zlecenie potrzebuje adresu)
       * i e-mail osoby zlecającej (`WIN_REQUIRED`, prefill: osoba → klient → e-mail z szansy).
       */
      if (!inp.object) {
        push(
          /[\p{L}\p{N}]/u.test(l.address ?? ""),
          item("wygrany", "objectAddress", "Adres obiektu (ulica i numer albo miejscowość)", "szansa", "address", {
            hint: "Do wizji wystarczyła pinezka — zlecenie potrzebuje adresu",
          })
        );
      }
      push(
        !blank(person?.email) || !blank(inp.contractor?.email) || !blank(l.prospectEmail),
        item("wygrany", "requesterEmail", "E-mail osoby zlecającej", "kontakt", "email", { contactId: person?.id ?? null })
      );
      push(!blank(l.serviceStartDate), item("wygrany", "serviceStartDate", "Termin startu usługi", "szansa", "serviceStartDate"));
      if (services.includes("kamery")) {
        const cams = l.cameraCount ?? (inp.offer && inp.offer.cameras > 0 ? inp.offer.cameras : null);
        push(cams != null, item("wygrany", "cameraCount", "Liczba kamer", "szansa", "cameraCount"));
      }
      if (subscription) push(contractMonths != null, item("wygrany", "contractMonths", "Długość umowy (mies.)", "szansa", "contractMonths"));
    }
  }
  return out;
}

/** Etapy, których wymagania obowiązują przy etapie docelowym (kumulatywnie). */
function cumulativeStages(kind: string | null | undefined, target: LeadStage, opts: { skipOffer?: boolean } = {}): LeadStage[] {
  if (target === "przegrany") return [];
  const all: LeadStage[] = ["nowy", "kontakt", "wizja", "oferta", "negocjacje", "wygrany"];
  const idx = STAGE_INDEX[target];
  return all.filter((s) => STAGE_INDEX[s] <= idx && !(opts.skipOffer && s === "oferta"));
}

function checksFor(inp: ReadinessInput, target: LeadStage, opts: { skipOffer?: boolean } = {}, hints: ReadinessItem[] | null = null): Check[] {
  return cumulativeStages(inp.lead.kind, target, opts).flatMap((s) => stageChecks(inp, s, hints));
}

/** Braki szansy do etapu docelowego (kumulatywnie). Pusta lista = wolno. */
export function leadReadiness(inp: ReadinessInput, target: LeadStage, opts: { skipOffer?: boolean } = {}): ReadinessItem[] {
  return checksFor(inp, target, opts).filter((c) => !c.ok).map((c) => c.item);
}

/** Pełny obraz gotowości do `LeadJson.readiness`. */
export function readinessSummary(inp: ReadinessInput): LeadReadiness {
  const l = inp.lead;
  const order = stageOrder(l.kind);
  const hints: ReadinessItem[] = [];
  let nextStage: LeadStage | null = null;
  if (l.stage === "negocjacje") nextStage = "wygrany";
  else if (l.stage !== "wygrany" && l.stage !== "przegrany") {
    const curIdx = STAGE_INDEX[l.stage];
    nextStage = order.find((s) => STAGE_INDEX[s] > curIdx) ?? "wygrany";
  }
  const blocked: Partial<Record<LeadStage, number>> = {};
  let maxStage: LeadStage | null = null;
  for (const s of [...LEAD_OPEN_STAGES, "wygrany" as LeadStage]) {
    const n = leadReadiness(inp, s, s === "wygrany" ? { skipOffer: true } : {}).length;
    blocked[s] = n;
    if (n === 0 && s !== "wygrany" && order.includes(s)) maxStage = s;
  }
  // Etapy kumulatywne: „najdalszy spełniony” musi mieć spełnione wszystkie wcześniejsze.
  if (maxStage) {
    for (const s of order) {
      if ((blocked[s] ?? 0) > 0) {
        const prev = order[order.indexOf(s) - 1];
        maxStage = prev ?? null;
        break;
      }
      if (s === maxStage) break;
    }
  }
  const checks = nextStage ? checksFor(inp, nextStage, nextStage === "wygrany" ? { skipOffer: true } : {}, hints) : [];
  if (!nextStage) stageChecks(inp, "wizja", hints);
  const missing = checks.filter((c) => !c.ok).map((c) => c.item);
  return {
    stage: l.stage,
    nextStage,
    missing,
    done: checks.length - missing.length,
    total: checks.length,
    maxStage,
    blocked,
    hints: dedupe(hints),
  };
}

function dedupe(items: ReadinessItem[]): ReadinessItem[] {
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.key) ? false : (seen.add(i.key), true)));
}

// ---------------------------------------------------------------------------
// Bramka zmiany etapu
// ---------------------------------------------------------------------------

/** Błąd API z dodatkowymi polami w ciele (`code`, `missing`, `missingItems`, …). */
export class GateError extends ApiError {
  payload: Record<string, unknown>;
  constructor(status: 400 | 403 | 404 | 409, message: string, payload: Record<string, unknown>) {
    super(status, message);
    this.payload = payload;
  }
}

export function missingMessage(prefix: string, items: ReadinessItem[]): string {
  const lc = (t: string) => (t.length > 1 && t[1] === t[1].toUpperCase() && t[1] !== t[1].toLowerCase() ? t : t.charAt(0).toLowerCase() + t.slice(1));
  const labels = [...new Set(items.map((i) => lc(i.label)))];
  return `${prefix}: ${labels.join(", ")}`;
}

export function gateError(target: LeadStage, items: ReadinessItem[]): GateError {
  return new GateError(400, missingMessage(`Do etapu „${STAGE_LABELS[target]}” brakuje`, items), {
    code: "STAGE_GATE",
    targetStage: target,
    missing: items.map((i) => i.key),
    missingItems: items,
  });
}

/** 400 — „wygrany” wyłącznie przez `POST /leads/:id/win`. */
export function wonOnlyByWin(): GateError {
  return new GateError(400, "Etap „Wygrany” ustawia akcja „Wygrana — utwórz zlecenie” na karcie szansy", {
    code: "WON_ONLY_BY_WIN",
  });
}

/**
 * Reguły przejścia (plan v2, „Przejścia”): naprzód tylko przy komplecie (także skok
 * i wznowienie z przegranej), wstecz między otwartymi bez bramki, „wygrany” tylko
 * przez `POST /win`, z „wygrany” zablokowane przy zleceniu/zapisanej zmianie,
 * „przegrany” — tylko powód (pilnuje wołający).
 */
export function assertStageTransition(inp: ReadinessInput, from: LeadStage, to: LeadStage, isNew = false): void {
  if (from === to && !isNew) return;
  if (to === "wygrany") throw wonOnlyByWin();
  if (from === "wygrany" && !isNew && (inp.lead.orderId != null || inp.lead.wonChanges != null)) {
    throw new GateError(
      400,
      inp.lead.orderId != null
        ? "Szansa ma zlecenie — nie da się jej cofnąć z „Wygrany”"
        : "Zmiana warunków z tej wygranej jest już zapisana na obiekcie — nie da się cofnąć szansy",
      { code: "REOPEN_BLOCKED" }
    );
  }
  if (to === "przegrany") return;
  // G11 (bughunt 2026-11): etap spoza lejka rodzaju szansy (odnowienie nie ma „Wizji”) — 400.
  if (!stageOrder(inp.lead.kind).includes(to)) {
    throw new GateError(400, `Etap „${STAGE_LABELS[to]}” nie występuje w lejku tego rodzaju szansy — wybierz inny etap`, {
      code: "STAGE_NOT_IN_FLOW",
      targetStage: to,
    });
  }
  let forward: boolean;
  if (isNew) forward = to !== "nowy"; // POST na „nowy” — klienta pilnuje zapis szansy
  else if (from === "przegrany") forward = true; // wznowienie = bramka etapu docelowego
  else if (from === "wygrany") forward = false; // cofnięcie (bez zlecenia) — bez bramki
  else forward = STAGE_INDEX[to] > STAGE_INDEX[from];
  if (!forward) return;
  const missing = leadReadiness(inp, to);
  if (missing.length) throw gateError(to, missing);
}

// ---------------------------------------------------------------------------
// Auto-przesunięcie po utworzeniu oferty
// ---------------------------------------------------------------------------

/**
 * Oferta przy szansie (Faza 2, pkt 4): szansa z nowy/kontakt/wizja przechodzi na
 * „oferta”, jeśli bramka „oferta” przechodzi; inaczej etap stoi (oferta i tak
 * powstaje). Wołać w transakcji PO zapisaniu oferty. Zwraca, czy przesunięto.
 */
export function autoAdvanceToOffer(tx: DbOrTx, leadId: number, user: User | null | undefined): boolean {
  const inp = loadReadinessInput(tx, leadId);
  if (!inp || inp.lead.deletedAt) return false;
  const from = inp.lead.stage;
  if (!(["nowy", "kontakt", "wizja"] as LeadStage[]).includes(from)) return false;
  if (leadReadiness(inp, "oferta").length) return false;
  tx.update(schema.leads)
    .set({ stage: "oferta", updatedAt: sql`(datetime('now'))`, updatedBy: user?.id ?? null })
    .where(eq(schema.leads.id, leadId))
    .run();
  logActivity(tx, {
    entityType: "lead",
    entityId: leadId,
    user: user ?? null,
    action: "stage_changed",
    field: "stage",
    oldValue: from,
    newValue: "oferta",
    summary: `Etap: ${STAGE_LABELS[from]} → ${STAGE_LABELS.oferta} (utworzono ofertę)`,
  });
  return true;
}

// ---------------------------------------------------------------------------
// „Było → będzie” (ANALIZA-D2 §6.2–6.3)
// ---------------------------------------------------------------------------

export interface ServiceState {
  services: ServiceKey[];
  cameraCount: number | null;
  monthlyZdw: number | null;
  monthlyOfi: number | null;
  monthlyGi: number | null;
  monthlyRental: number | null;
  expectedEndDate: string | null;
}

export type ServiceChangeOp = { op: "add"; service: ServiceKey; cameraCount?: number | null } | { op: "cameras"; delta: number };

export interface ServiceChanges {
  effectiveDate: string;
  before: ServiceState;
  after: ServiceState;
  ops: ServiceChangeOp[];
  changeKind: "dosprzedaz" | "rozbudowa" | "zmiana_warunkow" | "brak";
  labels: string[];
  empty: boolean;
  /**
   * [zm. R3] Obiekt, względem którego policzono migawkę (W2-1). „Wprowadź do kartoteki”
   * porównuje go z obiektem AKTUALNIE przypisanym do zlecenia. Brak = migawka sprzed R3.
   */
  objectId?: number | null;
}

/** Stan „dziś” obiektu z kartoteki (cache okresów + kwoty + koniec umowy). */
export function objectServiceState(o: typeof schema.objects.$inferSelect): ServiceState {
  return {
    services: servicesFromObjectFlags(o),
    cameraCount: o.cameraCount ?? null,
    monthlyZdw: o.monthlyZdw ?? null,
    monthlyOfi: o.monthlyOfi ?? null,
    monthlyGi: o.monthlyGi ?? null,
    monthlyRental: o.monthlyRental ?? null,
    expectedEndDate: o.expectedEndDate ?? null,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number | null) => (n == null ? "—" : `${round2(n).toLocaleString("pl-PL")} zł`);

export interface ServiceTarget {
  /** Usługi docelowe (dopisywane do obecnych — rozbudowa niczego nie kończy). */
  services: ServiceKey[];
  /** Łączna docelowa liczba kamer. */
  cameraCount: number | null;
  /** Łączna docelowa kwota abonamentu (ZDW+OFI+GI) — rozbijana na linie przez serwer. */
  monthlyTotal: number | null;
  monthlyRental: number | null;
  /** Długość nowej umowy w miesiącach (→ koniec umowy od daty zmiany). */
  contractMonths: number | null;
  effectiveDate: string;
  /** Jawne poprawki z tabelki arkusza (wygrywają z wyliczeniem). */
  override?: Partial<ServiceState>;
  /**
   * [R3, W2-4] Kwoty DOCELOWE osobnych linii abonamentu (OFI, GI) — z kategorii sekcji
   * oferty albo z pól arkusza `monthlyOfi`/`monthlyGi`. Podana linia = jej stan docelowy;
   * ZDW = łączna kwota − OFI − GI. Bez nich przyrost idzie do jednej linii (jak dotąd).
   */
  lineTargets?: { monthlyOfi?: number | null; monthlyGi?: number | null };
  /**
   * G1 (bughunt 2026-11): kiedy `contractMonths` przestawia koniec umowy. `always` — odnowienie
   * (nowa umowa jest sednem zmiany). `withAbonament` — zlecenie na istniejącym obiekcie: tylko gdy
   * zmienia się abonament (linia ZDW/OFI/GI, dzierżawa) albo dochodzi usługa abonamentowa;
   * sprzedaż jednorazowa (sprzęt bez zmiany abonamentu) końca umowy obiektu nie rusza.
   * Domyślnie `always`.
   */
  endDatePolicy?: "always" | "withAbonament";
}


/**
 * Różnica „było → będzie”. Stan docelowy (szansa/oferta podają ŁĄCZNE wartości —
 * decyzja właściciela) → operacje: nowa usługa (`add`), przyrost kamer (`cameras`).
 * Zmniejszeń nie wyliczamy (kartoteka obiektu) — 400 u wołającego.
 */
export function computeServiceChanges(before: ServiceState, t: ServiceTarget): ServiceChanges {
  const ov = t.override ?? {};
  const targetServices = [...new Set([...before.services, ...(ov.services ?? t.services)])].filter((s): s is ServiceKey =>
    (SERVICE_KEYS as readonly string[]).includes(s)
  );
  const ordered = SERVICE_REGISTRY.map((d) => d.key).filter((k) => targetServices.includes(k));
  const camTarget = ov.cameraCount !== undefined ? ov.cameraCount : t.cameraCount;
  const ops: ServiceChangeOp[] = [];
  const labels: string[] = [];
  for (const s of ordered) {
    if (before.services.includes(s)) continue;
    const op: ServiceChangeOp = s === "kamery" ? { op: "add", service: s, cameraCount: camTarget ?? null } : { op: "add", service: s };
    ops.push(op);
    labels.push(
      s === "kamery" && camTarget != null ? `${SERVICE_BY_KEY[s].label} — nowa (${camTarget})` : `${SERVICE_BY_KEY[s].label} — nowa`
    );
  }
  let afterCams = before.cameraCount;
  if (ordered.includes("kamery")) {
    if (!before.services.includes("kamery")) afterCams = camTarget ?? null;
    else if (camTarget != null && before.cameraCount != null && camTarget !== before.cameraCount) {
      const delta = camTarget - before.cameraCount;
      ops.push({ op: "cameras", delta });
      labels.push(`Kamery ${before.cameraCount} → ${camTarget} (${delta > 0 ? "+" : ""}${delta})`);
      afterCams = camTarget;
    }
  }

  // Abonament: łączna kwota docelowa → linie. Przyrost trafia do linii usług, które
  // się zmieniają (ZDW, gdy zmienia się coś z linii ZDW; inaczej OFI/GI nowej usługi).
  const beforeTotal = (before.monthlyZdw ?? 0) + (before.monthlyOfi ?? 0) + (before.monthlyGi ?? 0);
  let after: ServiceState = {
    services: ordered,
    cameraCount: afterCams,
    monthlyZdw: before.monthlyZdw,
    monthlyOfi: before.monthlyOfi,
    monthlyGi: before.monthlyGi,
    monthlyRental: t.monthlyRental ?? before.monthlyRental,
    expectedEndDate: before.expectedEndDate,
  };
  const lt = t.lineTargets ?? {};
  const hasLineTargets = lt.monthlyGi != null || lt.monthlyOfi != null;
  if (hasLineTargets) {
    // Linie OFI/GI podane wprost (oferta z sekcjami „ofi”/„gi” albo pola arkusza) —
    // GI liczona niezależnie (decyzja właściciela), ZDW = reszta łącznej kwoty.
    const gi = lt.monthlyGi != null ? round2(lt.monthlyGi) : before.monthlyGi;
    const ofi = lt.monthlyOfi != null ? round2(lt.monthlyOfi) : before.monthlyOfi;
    let zdw = before.monthlyZdw;
    if (t.monthlyTotal != null) {
      const rest = round2(t.monthlyTotal - (gi ?? 0) - (ofi ?? 0));
      if (rest < 0) {
        throw new ApiError(400, "Łączny abonament jest mniejszy niż suma linii GI i OFI — popraw kwoty w arkuszu");
      }
      zdw = rest === 0 && before.monthlyZdw == null ? null : rest;
    }
    after = { ...after, monthlyZdw: zdw, monthlyOfi: ofi, monthlyGi: gi };
  } else if (t.monthlyTotal != null && round2(t.monthlyTotal) !== round2(beforeTotal)) {
    const delta = t.monthlyTotal - beforeTotal;
    const changedLines = new Set(
      ops.map((o) => (o.op === "add" ? SERVICE_BY_KEY[o.service].abonamentLine : "zdw"))
    );
    const line = changedLines.has("zdw") || changedLines.size === 0
      ? (before.monthlyZdw == null && before.monthlyOfi != null && before.monthlyGi == null && changedLines.size === 0 ? "ofi" : "zdw")
      : changedLines.has("ofi") ? "ofi" : "gi";
    const key = line === "zdw" ? "monthlyZdw" : line === "ofi" ? "monthlyOfi" : "monthlyGi";
    after = { ...after, [key]: round2((before[key] ?? 0) + delta) };
  }
  for (const k of ["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental"] as const) {
    if (ov[k] !== undefined) (after as unknown as Record<string, unknown>)[k] = ov[k];
  }
  // Koniec umowy (G3: jedna reguła `contractEndDate`; G1: przy zleceniu tylko ze zmianą abonamentu).
  if (t.contractMonths) {
    const abonamentChanged =
      (["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental"] as const).some(
        (k) => round2(before[k] ?? 0) !== round2(after[k] ?? 0)
      ) || ops.some((o) => o.op === "add" && SERVICE_BY_KEY[o.service]?.subscription);
    if ((t.endDatePolicy ?? "always") === "always" || abonamentChanged) {
      after = { ...after, expectedEndDate: contractEndDate(t.effectiveDate, t.contractMonths) };
    }
  }
  if (ov.expectedEndDate !== undefined) after = { ...after, expectedEndDate: ov.expectedEndDate };
  // W4-1 (R5): różnica łącznej kwoty dopisywana do jednej linii (gałąź „bez linii”) mogła zejść poniżej
  // zera (ZDW 400 → −99 przy łącznym 1 zł obok GI 100). Linia abonamentu nigdy nie jest ujemna.
  for (const k of ["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental"] as const) {
    const v = after[k];
    if (v != null && (!Number.isFinite(v) || v < 0)) {
      const lab = { monthlyZdw: "ZDW", monthlyOfi: "OFI", monthlyGi: "GI", monthlyRental: "dzierżawy" }[k];
      throw new ApiError(400, `Abonament ${lab} po zmianie wyszedłby ujemny (${money(v)}) — łączna kwota jest mniejsza niż pozostałe linie abonamentu; popraw kwoty`);
    }
  }
  const lineLabel = { monthlyZdw: "Abonament ZDW", monthlyOfi: "Abonament OFI", monthlyGi: "Abonament GI", monthlyRental: "Dzierżawa" } as const;
  for (const k of ["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental"] as const) {
    if ((before[k] ?? null) !== (after[k] ?? null)) labels.push(`${lineLabel[k]} ${money(before[k])} → ${money(after[k])}`);
  }
  if ((before.expectedEndDate ?? null) !== (after.expectedEndDate ?? null)) {
    labels.push(`Koniec umowy ${before.expectedEndDate ? plDate(before.expectedEndDate) : "—"} → ${after.expectedEndDate ? plDate(after.expectedEndDate) : "—"}`);
  }
  const hasAdd = ops.some((o) => o.op === "add");
  const hasCams = ops.some((o) => o.op === "cameras");
  const empty = labels.length === 0;
  return {
    effectiveDate: t.effectiveDate,
    before,
    after,
    ops,
    changeKind: hasAdd ? "dosprzedaz" : hasCams ? "rozbudowa" : empty ? "brak" : "zmiana_warunkow",
    labels,
    empty,
  };
}

/**
 * Czy różnica zmienia ABONAMENT (linia ZDW/OFI/GI, dzierżawa albo nowa usługa abonamentowa) —
 * ta sama reguła, co `endDatePolicy: "withAbonament"` w `computeServiceChanges` (koniec umowy przy
 * zleceniu zmienia się tylko razem z abonamentem). L4 (bughunt 2026-11-L): `PUT /orders` przenosi
 * koniec umowy z migawki tylko wtedy, gdy abonament po przeliczeniu nadal się zmienia.
 */
export function abonamentChangedIn(ch: Pick<ServiceChanges, "before" | "after" | "ops">): boolean {
  return (
    (["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental"] as const).some(
      (k) => round2(ch.before[k] ?? 0) !== round2(ch.after[k] ?? 0)
    ) || ch.ops.some((o) => o.op === "add" && !!SERVICE_BY_KEY[o.service]?.subscription)
  );
}

/**
 * Stosuje „było → będzie” do kartoteki (w transakcji wołającego): nowe usługi
 * i przyrost kamer jako OSOBNE okresy od `effectiveDate` (stare zostają — suma
 * okresów daje łączną liczbę bez podwajania), kwoty i koniec umowy = `after`,
 * sync flag, wpis w historii obiektu. Zwraca id dodanych okresów.
 */
export function applyServiceChangesToObject(
  tx: DbOrTx,
  objectId: number,
  ch: ServiceChanges,
  opts: { user: User | null | undefined; note: string; description: string; zeroEndingLines?: boolean }
): number[] {
  const ids: number[] = [];
  for (const op of ch.ops) {
    if (op.op === "cameras" && op.delta < 0) {
      throw new ApiError(400, "Zmniejszenie liczby kamer wprowadź ręcznie w kartotece obiektu (zakończ okres)");
    }
  }
  for (const op of ch.ops) {
    const row =
      op.op === "add"
        ? { service: op.service, cameraCount: op.service === "kamery" ? op.cameraCount ?? null : null }
        : { service: "kamery" as ServiceKey, cameraCount: op.delta };
    const r = tx
      .insert(schema.objectServices)
      .values({
        objectId,
        service: row.service,
        startDate: ch.effectiveDate,
        startEstimated: false,
        cameraCount: row.cameraCount,
        notes: op.op === "cameras" ? `${opts.note}: +${camerasPl(op.delta)}` : opts.note, // K5: odmiana
      })
      .returning({ id: schema.objectServices.id })
      .get();
    ids.push(r.id);
  }
  const extended = extendPeriodsToNewEnd(tx, objectId, ch);
  // D4-7 (R5): tylko odnowienie (zapis z szansy); `apply-to-object` zlecenia ma własne potwierdzanie obniżek (D3-9).
  if (opts.zeroEndingLines) zeroLinesOfEndingServices(tx, objectId, ch, ch.after.expectedEndDate !== ch.before.expectedEndDate);
  tx.update(schema.objects)
    .set({
      monthlyZdw: ch.after.monthlyZdw,
      monthlyOfi: ch.after.monthlyOfi,
      monthlyGi: ch.after.monthlyGi,
      monthlyRental: ch.after.monthlyRental,
      expectedEndDate: ch.after.expectedEndDate,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.objects.id, objectId))
    .run();
  syncObjectServiceFlags(tx as Parameters<typeof syncObjectServiceFlags>[0], objectId);
  const extLabel = extended.length
    ? `; okresy przedłużone do ${ch.after.expectedEndDate ?? "bezterminowo"}: ${extended.map((e) => SERVICE_BY_KEY[e.service as ServiceKey]?.label ?? e.service).join(", ")}`
    : "";
  tx.insert(schema.objectHistory)
    .values({
      objectId,
      action: "updated",
      description: `${opts.description}: ${ch.labels.join("; ") || "bez zmian"}${extLabel}`,
      oldValue: JSON.stringify(extended.length ? { ...ch.before, periods: extended.map((e) => ({ id: e.id, service: e.service, endDate: e.from })) } : ch.before),
      newValue: JSON.stringify(extended.length ? { ...ch.after, periods: extended.map((e) => ({ id: e.id, service: e.service, endDate: e.to })) } : ch.after),
      changedBy: opts.user?.email ?? null,
    })
    .run();
  return ids;
}

/**
 * D4-7 (R5): odnowienie przesuwa koniec umowy, a okres GI/OFI kończy się WCZEŚNIEJ (klient
 * świadomie kończy tę usługę — W3-2 jej nie przedłuża). Wtedy linia `monthly_gi`/`monthly_ofi`
 * zostawała na obiekcie po zakończeniu usługi i liczyła się do abonamentu (sumy handlowców,
 * analityka „all”), choć żadna usługa jej już nie świadczy. Zerujemy linię w `after` (mutacja
 * `ch` — wołający dostaje stan faktycznie zapisany) z etykietą, która trafia do historii obiektu.
 * Tylko przy zmianie końca umowy; linia usługi bez daty końca albo trwającej do nowego końca zostaje.
 */
export function zeroLinesOfEndingServices(tx: DbOrTx, objectId: number, ch: ServiceChanges, endChanged: boolean): void {
  if (!endChanged) return;
  const newEnd = ch.after.expectedEndDate ?? null;
  const periods = tx
    .select({ service: schema.objectServices.service, endDate: schema.objectServices.endDate })
    .from(schema.objectServices)
    .where(eq(schema.objectServices.objectId, objectId))
    .all();
  for (const [svc, key] of [["gi", "monthlyGi"], ["ofi", "monthlyOfi"]] as const) {
    const amount = ch.after[key];
    if (amount == null || amount <= 0) continue;
    const mine = periods.filter((p) => p.service === svc);
    if (!mine.length) continue; // linia bez okresów (stare dane) — nie zgadujemy
    const lastsToEnd = mine.some((p) => p.endDate == null || (newEnd != null && p.endDate >= dayBeforeIso(newEnd)));
    if (lastsToEnd) continue;
    const lastEnd = mine.map((p) => p.endDate as string).sort().at(-1);
    ch.after = { ...ch.after, [key]: 0 };
    ch.labels = [
      ...ch.labels,
      `Abonament ${svc === "gi" ? "GI" : "OFI"} ${money(amount)} → 0 zł (usługa kończy się ${lastEnd}, bez przedłużenia)`,
    ];
  }
}

function dayBeforeIso(dateIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!m) return dateIso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 1));
  return d.toISOString().slice(0, 10);
}

/** Różnica w dniach między dwiema datami RRRR-MM-DD (b − a); null, gdy któraś jest nieprawidłowa. */
function daysBetween(a: string, b: string): number | null {
  const pa = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a);
  const pb = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b);
  if (!pa || !pb) return null;
  const ta = Date.UTC(Number(pa[1]), Number(pa[2]) - 1, Number(pa[3]));
  const tb = Date.UTC(Number(pb[1]), Number(pb[2]) - 1, Number(pb[3]));
  return Math.round((tb - ta) / 86_400_000);
}

/**
 * W2-3 (R3) + W3-2 (R4): nowa data końca umowy PRZEDŁUŻA okresy usług, które kończyły
 * się RAZEM ze starą umową — inaczej obiekt „odnowiony” do 2028 traciłby usługę po
 * starym końcu.
 *
 * Reguła: gdy `after.expectedEndDate` ≠ `before.expectedEndDate` i stary koniec umowy
 * jest znany, przedłużany jest okres, który:
 *  - kończy się w dniu starego końca umowy (± 1 dzień),
 *  - dotyczy usługi objętej odnowieniem (jest w `after.services`),
 *  - kończy się nie wcześniej niż dzień przed `effectiveDate` i przed nowym końcem.
 * Taki okres dostaje `end_date` = nowy koniec umowy (NULL = bezterminowo). Usługi, które
 * klient świadomie kończył WCZEŚNIEJ niż umowa (np. GI do stycznia przy umowie do czerwca),
 * zostają zakończone (W3-2 — wcześniej „wskrzeszało” je każde odnowienie). Okresy bez
 * daty końca i stary koniec NULL — nic; skrócenie umowy niczego nie skraca.
 */
function extendPeriodsToNewEnd(
  tx: DbOrTx,
  objectId: number,
  ch: ServiceChanges
): { id: number; service: string; from: string | null; to: string | null }[] {
  const newEnd = ch.after.expectedEndDate ?? null;
  const oldEnd = ch.before.expectedEndDate ?? null;
  if (newEnd === oldEnd || oldEnd == null) return [];
  const boundary = dayBeforeIso(ch.effectiveDate);
  const renewed = new Set<string>(ch.after.services);
  const rows = tx
    .select({ id: schema.objectServices.id, service: schema.objectServices.service, endDate: schema.objectServices.endDate })
    .from(schema.objectServices)
    .where(eq(schema.objectServices.objectId, objectId))
    .all()
    .filter((r) => {
      if (r.endDate == null) return false;
      if (!renewed.has(r.service)) return false;
      const d = daysBetween(oldEnd, r.endDate);
      if (d == null || Math.abs(d) > 1) return false;
      return r.endDate >= boundary && (newEnd == null || r.endDate < newEnd);
    });
  const out: { id: number; service: string; from: string | null; to: string | null }[] = [];
  for (const r of rows) {
    tx.update(schema.objectServices)
      .set({ endDate: newEnd, updatedAt: sql`(datetime('now'))` })
      .where(eq(schema.objectServices.id, r.id))
      .run();
    out.push({ id: r.id, service: r.service, from: r.endDate, to: newEnd });
  }
  return out;
}

const STATE_KEYS = ["cameraCount", "monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental", "expectedEndDate"] as const;

/** Czy dwa stany kartoteki są takie same (usługi jako zbiór, kwoty z dokładnością do grosza). */
export function sameServiceState(a: ServiceState, b: ServiceState): boolean {
  const sa = [...a.services].sort().join(",");
  const sb = [...b.services].sort().join(",");
  if (sa !== sb) return false;
  for (const k of STATE_KEYS) {
    const x = a[k] ?? null;
    const y = b[k] ?? null;
    if (typeof x === "number" && typeof y === "number") {
      if (round2(x) !== round2(y)) return false;
    } else if (x !== y) return false;
  }
  return true;
}

/**
 * Data dla człowieka w tekstach okien i etykietach „było → będzie” (test T3-S, S-6): „RRRR-MM-DD” → „DD.MM.RRRR”.
 * Inny tekst zostaje bez zmian (np. etykiety zapisane w starych migawkach).
 */
export function plDate(v: string | null | undefined): string {
  if (!v) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : v;
}

/** Czym stan bieżący różni się od migawki „było” (do komunikatu 409). */
export function serviceStateDiffLabels(snap: ServiceState, cur: ServiceState): string[] {
  const out: string[] = [];
  const sa = [...snap.services].sort().join(",");
  const sb = [...cur.services].sort().join(",");
  if (sa !== sb) {
    const f = (l: ServiceKey[]) => l.map((k) => SERVICE_BY_KEY[k]?.short ?? k).join(", ") || "—";
    out.push(`Usługi: ${f(snap.services)} → ${f(cur.services)}`);
  }
  const lab: Record<(typeof STATE_KEYS)[number], string> = {
    cameraCount: "Kamery",
    monthlyZdw: "Abonament ZDW",
    monthlyOfi: "Abonament OFI",
    monthlyGi: "Abonament GI",
    monthlyRental: "Dzierżawa",
    expectedEndDate: "Koniec umowy",
  };
  for (const k of STATE_KEYS) {
    const x = snap[k] ?? null;
    const y = cur[k] ?? null;
    const same = typeof x === "number" && typeof y === "number" ? round2(x) === round2(y) : x === y;
    const show = (v: string | number | null) => (v == null ? "—" : k === "expectedEndDate" ? plDate(String(v)) : v);
    if (!same) out.push(`${lab[k]}: ${show(x)} → ${show(y)}`);
  }
  return out;
}

/**
 * W2-1 (R3): migawka „było → będzie” przeliczona względem AKTUALNEGO stanu obiektu.
 * Cel = stan docelowy z migawki, ale tylko w tym, czego zlecenie dotyczy:
 *  - usługi DODANE w migawce (nie te, które obiekt miał przy wygranej — biuro mogło je potem zakończyć),
 *  - liczba kamer = docelowa z migawki, przyrost liczony od stanu bieżącego (≤ 0 → nic; bez podwajania),
 *    a gdy migawka kamer nie zmieniała — bez zmian,
 *  - kwoty i koniec umowy tylko dla linii, które w migawce faktycznie się zmieniały (ręczne
 *    zmiany biura w pozostałych liniach zostają).
 */
export function rebaseServiceChanges(
  snap: ServiceChanges,
  current: ServiceState,
  objectId: number,
  opts: { sameObject?: boolean } = {}
): ServiceChanges {
  // Inny obiekt niż przy wygranej (`PUT /orders` zmienił obiekt): „było” migawki nic o nim
  // nie mówi — celem jest cały stan docelowy (usługi i kamery), do potwierdzenia przez biuro.
  const sameObject = opts.sameObject ?? true;
  const added = sameObject ? snap.after.services.filter((s) => !snap.before.services.includes(s)) : [...snap.after.services];
  const override: Partial<ServiceState> = {};
  for (const k of ["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental", "expectedEndDate"] as const) {
    if ((snap.before[k] ?? null) !== (snap.after[k] ?? null)) (override as Record<string, unknown>)[k] = snap.after[k] ?? null;
  }
  const camsTouched = !sameObject || (snap.before.cameraCount ?? null) !== (snap.after.cameraCount ?? null) || added.includes("kamery");
  let cam = camsTouched ? snap.after.cameraCount ?? null : current.cameraCount;
  if (current.services.includes("kamery") && current.cameraCount != null && (cam == null || cam < current.cameraCount)) {
    cam = current.cameraCount;
  }
  override.cameraCount = cam;
  return {
    ...computeServiceChanges(current, {
      services: added,
      cameraCount: cam,
      monthlyTotal: null,
      monthlyRental: null,
      contractMonths: null,
      effectiveDate: snap.effectiveDate,
      override,
    }),
    objectId,
  };
}

/** Bezpieczny odczyt JSON-a „było → będzie” z kolumny tekstowej. */
export function parseServiceChanges(raw: string | null | undefined): ServiceChanges | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ServiceChanges;
  } catch {
    return null;
  }
}
