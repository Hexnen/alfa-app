/**
 * Widoczność WIERSZY działu handlowego — „każdy handlowiec widzi tylko swoje”
 * (kontrakt: docs/HANDLOWY-WIDOCZNOSC.md, decyzja właściciela 2026-11-02).
 *
 * `src/lib/calendar-scope.ts` rozstrzyga MIĘDZY działami (technik ↔ handlowiec);
 * ten plik rozstrzyga WEWNĄTRZ działu handlowego: który handlowiec widzi które
 * szanse (`leads`), kontakty (`contacts`) i wydarzenia (`calendar_events`
 * z `department='handlowy'`). Musi być wołany z KAŻDEJ trasy, która te wiersze
 * czyta lub zmienia — lista, szczegóły, edycja, pickery, pulpit, dziennik,
 * feed ICS, SSE. Pominięta trasa = wyciek cudzego portfela.
 *
 * KTO WIDZI WSZYSTKO (`all: true`):
 *  - admin,
 *  - klucz `handlowy/wszystkie` (kierownik; `view` wystarcza — klucz nie daje
 *    żadnego ekranu, tylko poszerza zasięg pozostałych kluczy handlowych),
 *  - konto BEZ żadnego klucza modułu handlowego (`SALES_MODULE_KEYS`) — to nie
 *    jest handlowiec: biuro z kluczem `contractors`/`objects` czyta kontakty
 *    kontrahenta na jego karcie, a router bez bramki (skrypty testowe) zachowuje
 *    się jak dotąd. Do szans i kalendarza handlowego takie konto i tak nie wejdzie
 *    (bramki w API_TAB_MAP + calendar-scope).
 *
 * „SWOJE” dla handlowca (konto → `salespeople.user_id`):
 *  - szansa: `leads.salesperson_id` = mój handlowiec ALBO `leads.created_by` = ja,
 *  - wydarzenie handlowe: autor (`created_by`) ALBO przypisany w
 *    `calendar_event_salespeople` ALBO wydarzenie MOJEJ szansy (`lead_id`),
 *  - klient (kontrahent): jestem opiekunem (`contractors.salesperson_id`), mam z nim
 *    szansę albo prowadzę jego obiekt (`objects.salesperson_id`),
 *  - obiekt: prowadzę go, albo nie ma własnego handlowca, a ja jestem opiekunem
 *    kontrahenta, albo jest podpięty pod moją szansę,
 *  - kontakt: autor ALBO kontakt mojej szansy (`contacts.lead_id`) ALBO kontakt
 *    mojego klienta / mojego obiektu (picker „Osoba kontaktowa” bierze kontakty
 *    szansy i jej kontrahenta — ten sam zbiór). Kontakty nie dostały własnej kolumny
 *    właściciela: własność jest WYPROWADZANA z powiązań przy każdym odczycie, więc
 *    przepisanie szansy/klienta na innego handlowca od razu przenosi też kontakty
 *    (bez migracji i backfillu, które by się rozjeżdżały).
 *  - oferta: `offers.salesperson_id` = mój handlowiec, `created_by` = ja albo oferta
 *    mojej szansy (`offers.lead_id`) — `offerVisibleSql`.
 *    Klucz `technical/oferty-koszty` NIE poszerza zasięgu (tylko pola kosztów).
 *
 * Konto handlowe BEZ przypiętego handlowca widzi wyłącznie to, co samo utworzyło
 * (w praktyce: pusto) — NIGDY wszystko. Front pokazuje wtedy komunikat.
 *
 * Wiersz niewidoczny = 404 („nie istnieje”), żeby po kodzie błędu nie dało się
 * zgadywać, które id należą do kolegów.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import type { User } from "../db/schema.js";
import { canEdit, canView, isAdmin } from "./auth/permissions.js";
import { ApiError } from "./calendar-labels.js";
import type { DbOrTx } from "./activity-log.js";

/** Klucz kierownika: widzi wszystkie szanse, kontakty i wydarzenia handlowe. */
export const SALES_ALL_KEY = "handlowy/wszystkie";

/**
 * Klucze, które czynią konto „handlowcem” (zawężanym). `handlowy/godziny` tu NIE
 * należy — to godziny działu (src/lib/hr-scope.ts), a nie praca na portfelu.
 */
export const SALES_MODULE_KEYS = [
  "handlowy/pulpit",
  "handlowy/leady",
  "handlowy/kontakty",
  "handlowy/aktywnosci",
  "handlowy/kalendarz",
] as const;

type ScopeUser = Pick<User, "id" | "role" | "permissions"> & { email?: string | null };

export type SalesScope =
  | { all: true }
  | { all: false; userId: number; salespersonId: number | null; email: string | null };

/** Czy konto widzi CAŁY dział handlowy (bez zawężenia wierszowego). */
export function seesAllSales(user: Pick<User, "role" | "permissions"> | null | undefined): boolean {
  if (!user) return true;
  if (isAdmin(user)) return true;
  if (canView(user, SALES_ALL_KEY)) return true;
  return !SALES_MODULE_KEYS.some((k) => canView(user, k));
}

/** Zasięg handlowy konta — liczony raz na żądanie i podawany do helperów niżej. */
export function salesScope(user: ScopeUser | null | undefined, dbx: DbOrTx = db): SalesScope {
  if (!user || seesAllSales(user)) return { all: true };
  const row = dbx
    .select({ id: schema.salespeople.id })
    .from(schema.salespeople)
    .where(eq(schema.salespeople.userId, user.id))
    .get();
  return { all: false, userId: user.id, salespersonId: row?.id ?? null, email: user.email ?? null };
}

/** Id handlowca do porównań SQL — brak przypięcia = -1 (nie trafi w żaden wiersz). */
function sidOf(s: { salespersonId: number | null }): number {
  return s.salespersonId ?? -1;
}

/** Podzapytanie: id szans należących do zawężonego konta. */
function ownLeadIdsSub(s: Extract<SalesScope, { all: false }>): SQL {
  return sql`(SELECT ol.id FROM leads ol WHERE ol.salesperson_id = ${sidOf(s)} OR ol.created_by = ${s.userId})`;
}

/**
 * Podzapytanie: id „moich klientów” (kontrahentów) — jestem ich opiekunem
 * (`contractors.salesperson_id`), mam z nimi szansę albo prowadzę jeden z ich obiektów.
 */
function ownContractorIdsSub(s: Extract<SalesScope, { all: false }>): SQL {
  const sid = sidOf(s);
  return sql`(SELECT oc.id FROM contractors oc WHERE oc.salesperson_id = ${sid}
    UNION SELECT ol.contractor_id FROM leads ol
      WHERE (ol.salesperson_id = ${sid} OR ol.created_by = ${s.userId}) AND ol.contractor_id IS NOT NULL
    UNION SELECT oo.contractor_id FROM objects oo WHERE oo.salesperson_id = ${sid} AND oo.contractor_id IS NOT NULL)`;
}

/**
 * Podzapytanie: id „moich” obiektów — prowadzę obiekt (`objects.salesperson_id`),
 * obiekt bez własnego handlowca należy do mojego klienta-opiekuna, albo obiekt jest
 * podpięty pod moją szansę.
 */
function ownObjectIdsSub(s: Extract<SalesScope, { all: false }>): SQL {
  const sid = sidOf(s);
  return sql`(SELECT oo.id FROM objects oo WHERE oo.salesperson_id = ${sid}
    OR (oo.salesperson_id IS NULL AND oo.contractor_id IN (SELECT oc.id FROM contractors oc WHERE oc.salesperson_id = ${sid}))
    UNION SELECT ol.object_id FROM leads ol
      WHERE (ol.salesperson_id = ${sid} OR ol.created_by = ${s.userId}) AND ol.object_id IS NOT NULL)`;
}

/** Warunek na tabelę `contractors` (bez aliasu) — „moi klienci”. `undefined` = brak zawężenia. */
export function contractorVisibleSql(s: SalesScope): SQL | undefined {
  if (s.all) return undefined;
  return sql`contractors.id IN ${ownContractorIdsSub(s)}`;
}

/** Warunek na tabelę `objects` (bez aliasu) — „moje obiekty”. `undefined` = brak zawężenia. */
export function objectVisibleSql(s: SalesScope): SQL | undefined {
  if (s.all) return undefined;
  return sql`objects.id IN ${ownObjectIdsSub(s)}`;
}

/**
 * Czy słownik kartoteki (`/contractors/catalog`, `/objects/catalog`) zawęzić do
 * „moich klientów”. Tylko w KONTEKŚCIE HANDLOWYM: konto zawężane, które nie ma
 * żadnego z kluczy `otherTabs` (pełna kartoteka, zlecenia, umowy, kalendarz
 * techniczny…) — te moduły używają tego samego słownika i nie wolno ich psuć.
 */
export function restrictCatalogToOwn(
  user: Pick<User, "role" | "permissions"> | null | undefined,
  otherTabs: readonly string[]
): boolean {
  if (!user || seesAllSales(user)) return false;
  return !otherTabs.some((k) => canView(user, k));
}

/**
 * Warunek na tabelę `leads` (bez aliasu) — `undefined` = brak zawężenia.
 * Wstawiać do `where(and(...))` każdej listy/agregatu szans.
 */
export function leadVisibleSql(s: SalesScope): SQL | undefined {
  if (s.all) return undefined;
  return sql`(leads.salesperson_id = ${sidOf(s)} OR leads.created_by = ${s.userId})`;
}

/**
 * Warunek na tabelę `offers` (bez aliasu) — „moje oferty”: przypisany handlowiec,
 * autor (`offers.created_by` to LOGIN, nie id — stąd e-mail w zasięgu) albo oferta
 * mojej szansy. `undefined` = brak zawężenia.
 */
export function offerVisibleSql(s: SalesScope): SQL | undefined {
  if (s.all) return undefined;
  return sql`(offers.salesperson_id = ${sidOf(s)}
    OR (offers.created_by IS NOT NULL AND lower(offers.created_by) = lower(${s.email ?? ""}) AND ${s.email ?? ""} <> '')
    OR offers.lead_id IN ${ownLeadIdsSub(s)})`;
}

/**
 * Czy zawężać OFERTY: konto handlowe (ma klucz modułu handlowego) bez
 * `handlowy/wszystkie` — NIEZALEŻNIE od `technical/oferty-koszty`. Klucz kosztowy
 * odsłania pola kosztów (`lib/offer-costs.ts`) na ofertach, które konto i tak widzi,
 * a nie cudze oferty (decyzja 2026-11-02, druga runda). Konta czysto techniczne /
 * biurowe bez kluczy handlowych `seesAllSales` przepuszcza → bez zmian.
 */
export function restrictOffers(user: Pick<User, "role" | "permissions"> | null | undefined): boolean {
  return !seesAllSales(user);
}

/** Czy konto widzi ofertę (zawsze `true`, gdy ofert nie zawężamy). */
export function canSeeOffer(user: ScopeUser | null | undefined, offerId: number, dbx: DbOrTx = db): boolean {
  if (!restrictOffers(user)) return true;
  const cond = offerVisibleSql(salesScope(user, dbx))!;
  return !!dbx.select({ id: schema.offers.id }).from(schema.offers).where(and(eq(schema.offers.id, offerId), cond)).get();
}

/** Warunek na tabelę `contacts` (bez aliasu) — `undefined` = brak zawężenia. */
export function contactVisibleSql(s: SalesScope): SQL | undefined {
  if (s.all) return undefined;
  return sql`(contacts.created_by = ${s.userId}
    OR contacts.lead_id IN ${ownLeadIdsSub(s)}
    OR contacts.contractor_id IN ${ownContractorIdsSub(s)}
    OR contacts.object_id IN ${ownObjectIdsSub(s)})`;
}

/** „Moje” wydarzenie handlowe — warunek na `calendar_events` (bez aliasu), BEZ działu. */
function ownSalesEventSql(s: Extract<SalesScope, { all: false }>): SQL {
  return sql`(calendar_events.created_by = ${s.userId}
    OR calendar_events.id IN (SELECT ces.event_id FROM calendar_event_salespeople ces WHERE ces.salesperson_id = ${sidOf(s)})
    OR calendar_events.lead_id IN ${ownLeadIdsSub(s)})`;
}

/**
 * Warunek na `calendar_events` (bez aliasu): wydarzenia innych działów przechodzą
 * bez zmian (to rozstrzyga calendar-scope), handlowe — tylko „moje”.
 * `undefined` = brak zawężenia.
 */
export function eventVisibleSql(s: SalesScope): SQL | undefined {
  if (s.all) return undefined;
  return sql`(calendar_events.department <> 'handlowy' OR ${ownSalesEventSql(s)})`;
}

// ---------------------------------------------------------------------------
// Kontrole pojedynczych wierszy
// ---------------------------------------------------------------------------

export function canSeeLead(user: ScopeUser | null | undefined, leadId: number, dbx: DbOrTx = db): boolean {
  const s = salesScope(user, dbx);
  if (s.all) return true;
  const cond = leadVisibleSql(s)!;
  return !!dbx.select({ id: schema.leads.id }).from(schema.leads).where(and(eq(schema.leads.id, leadId), cond)).get();
}

export function canSeeContact(user: ScopeUser | null | undefined, contactId: number, dbx: DbOrTx = db): boolean {
  const s = salesScope(user, dbx);
  if (s.all) return true;
  const cond = contactVisibleSql(s)!;
  return !!dbx
    .select({ id: schema.contacts.id })
    .from(schema.contacts)
    .where(and(eq(schema.contacts.id, contactId), cond))
    .get();
}

/** Czy konto widzi wydarzenie (dowolnego działu — techniczne zawsze `true` tutaj). */
export function canSeeEventRow(user: ScopeUser | null | undefined, eventId: number, dbx: DbOrTx = db): boolean {
  const s = salesScope(user, dbx);
  if (s.all) return true;
  const cond = eventVisibleSql(s)!;
  return !!dbx
    .select({ id: schema.calendarEvents.id })
    .from(schema.calendarEvents)
    .where(and(eq(schema.calendarEvents.id, eventId), cond))
    .get();
}

/** 404, gdy szansa nie należy do konta (albo nie istnieje — tego nie rozróżniamy). */
export function assertLeadVisible(user: ScopeUser | null | undefined, leadId: number, dbx: DbOrTx = db): void {
  if (!canSeeLead(user, leadId, dbx)) throw new ApiError(404, "Szansa nie istnieje");
}

export function assertContactVisible(user: ScopeUser | null | undefined, contactId: number, dbx: DbOrTx = db): void {
  if (!canSeeContact(user, contactId, dbx)) throw new ApiError(404, "Kontakt nie istnieje");
}

/**
 * Odsiewa listę id wydarzeń do widocznych (batche: kolizje, pogoda, SSE).
 * Kolejność wejścia zostaje zachowana.
 */
export function filterVisibleEventIds(
  user: ScopeUser | null | undefined,
  ids: readonly number[],
  dbx: DbOrTx = db
): number[] {
  if (ids.length === 0) return [];
  const s = salesScope(user, dbx);
  if (s.all) return [...ids];
  const cond = eventVisibleSql(s)!;
  const visible = new Set(
    dbx
      .select({ id: schema.calendarEvents.id })
      .from(schema.calendarEvents)
      .where(and(sql`${schema.calendarEvents.id} IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`, cond))
      .all()
      .map((r) => r.id)
  );
  return ids.filter((id) => visible.has(id));
}

// ---------------------------------------------------------------------------
// ZAPIS KARTOTEKI z modułu handlowego (R3, przegląd 2. rundy K2-1 / D-2)
// ---------------------------------------------------------------------------
//
// „Widzę” (zasięg wyżej) ≠ „mogę zmienić”. Klienta spoza portfela handlowiec może
// wskazać po NIP-ie i założyć mu szansę (decyzja właściciela: klient „niczyj” jest
// dla każdego), ale ZAPIS danych istniejącego obiektu/kontrahenta z kartoteki
// (odnowienie = nowe warunki umowy, uzupełnianie pól obiektu, osoby z kartoteki)
// wolno tylko opiekunowi albo biuru. Klient bez opiekuna NIE wystarcza.

/** Id handlowca przypiętego do konta (null = brak). */
function mySalespersonId(user: Pick<User, "id">, dbx: DbOrTx): number | null {
  return (
    dbx.select({ id: schema.salespeople.id }).from(schema.salespeople).where(eq(schema.salespeople.userId, user.id)).get()?.id ?? null
  );
}

/** Biuro/kierownik: admin, `handlowy/wszystkie` albo prawo edycji kartoteki obiektów. */
export function isObjectRecordWriter(user: Pick<User, "role" | "permissions"> | null | undefined): boolean {
  if (!user) return false;
  return isAdmin(user) || canView(user, SALES_ALL_KEY) || canEdit(user, "objects");
}

/**
 * Czy konto jest OPIEKUNEM obiektu w ścisłym sensie: prowadzi obiekt
 * (`objects.salesperson_id` = jego handlowiec) albo obiekt nie ma własnego handlowca,
 * a konto jest opiekunem jego kontrahenta. Podpięcie obiektu pod własną szansę
 * NIE czyni go „moim” do zapisu (to tylko zasięg odczytu).
 */
export function ownsObjectRecord(user: Pick<User, "id"> | null | undefined, objectId: number, dbx: DbOrTx = db): boolean {
  if (!user) return false;
  const sid = mySalespersonId(user, dbx);
  if (sid == null) return false;
  const row = dbx
    .select({ sp: schema.objects.salespersonId, csp: schema.contractors.salespersonId })
    .from(schema.objects)
    .leftJoin(schema.contractors, eq(schema.contractors.id, schema.objects.contractorId))
    .where(eq(schema.objects.id, objectId))
    .get();
  if (!row) return false;
  return row.sp != null ? row.sp === sid : row.csp === sid;
}

/** Czy konto może zmienić dane ISTNIEJĄCEGO obiektu z kartoteki z poziomu szansy. */
export function canWriteObjectRecord(
  user: (Pick<User, "id" | "role" | "permissions">) | null | undefined,
  objectId: number,
  dbx: DbOrTx = db
): boolean {
  return isObjectRecordWriter(user) || ownsObjectRecord(user, objectId, dbx);
}

/**
 * Czy konto może dopisać coś do kartoteki ISTNIEJĄCEGO kontrahenta (osoby kontaktowe):
 * admin, `handlowy/wszystkie`, edycja kontrahentów albo obiektów, albo opiekun
 * (`contractors.salesperson_id` = jego handlowiec).
 */
export function canWriteContractorRecord(
  user: (Pick<User, "id" | "role" | "permissions">) | null | undefined,
  contractorId: number,
  dbx: DbOrTx = db
): boolean {
  if (!user) return false;
  if (isObjectRecordWriter(user) || canEdit(user, "contractors")) return true;
  const sid = mySalespersonId(user, dbx);
  if (sid == null) return false;
  const row = dbx.select({ sp: schema.contractors.salespersonId }).from(schema.contractors).where(eq(schema.contractors.id, contractorId)).get();
  return row?.sp === sid;
}
