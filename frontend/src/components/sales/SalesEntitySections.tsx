/**
 * SZANSE I OSOBY KONTAKTOWE NA KARCIE OBIEKTU I KONTRAHENTA.
 *
 * Lejek handlowy ma własny moduł, ale jego dwa najbardziej „kartotekowe” byty —
 * szanse przypięte do obiektu/kontrahenta i osoby kontaktowe — muszą być widoczne
 * TAM, gdzie się o kliencie rozmawia. Stąd jeden komponent zamiast dwóch kopii:
 * kartoteka obiektu i kartoteka kontrahenta pokazują dokładnie to samo, tylko
 * z innym filtrem.
 *
 * Uprawnienia rozstrzygamy tutaj, a nie u wywołującego: sekcja bez klucza
 * `handlowy/leady` / `handlowy/kontakty` nie renderuje się w ogóle i nie strzela
 * zapytaniem, które i tak wróciłoby 403.
 */
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Handshake, Mail, Phone, Plus, Star, UserPlus, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { usePerms } from "@/auth/permissions";
import {
  apiErrorStatus,
  contactsApi,
  getSalespeopleCatalog,
  leadsApi,
  salespersonName,
  type Contact,
  type SalesHistory,
  type SalespersonCatalogEntry,
} from "@/lib/api";
import { LEAD_STAGE_META, leadHref, stagePillClass } from "@/lib/sales-labels";
import { OFFER_STATUS_META, offerSlug } from "@/components/offers/offersShared";
import { pillClass } from "@/lib/calendar-labels";
import { formatCurrency, formatDate } from "@/lib/utils";
import { ContactDialog } from "./ContactDialog";
import { LeadDialog } from "./LeadDialog";
import { useSalesScope } from "./SalesScopeToggle";

/**
 * Do czego przypięte są szanse i kontakty. Dwa osobne propsy zamiast unii
 * obiektów: identyfikatory to liczby, więc wchodzą wprost w listę zależności
 * efektu — obiekt tworzony w renderze rodzica odpalałby zapytanie co render.
 */
export interface SalesScopeProps {
  contractorId?: number | null;
  objectId?: number | null;
}

/** Klient kartoteki — do „Nowej szansy” z karty (klient i obiekt wypełnione z góry). */
export interface SalesClientRef {
  id: number;
  name: string;
  nip?: string | null;
  city?: string | null;
}

const EMPTY_HISTORY: SalesHistory = { leads: [], offers: [], orders: [] };

/**
 * HISTORIA SPRZEDAŻY obiektu albo kontrahenta (Faza 1): szanse, oferty
 * i zlecenia z `GET /leads/by-object|by-contractor` (handlowiec widzi tylko
 * swoje, biuro — wszystko) + „Nowa szansa” z klientem i obiektem wypełnionym
 * z góry. Starszy serwer bez tych tras (404) → sama lista szans jak dawniej.
 */
export function LeadsSection({
  contractorId,
  objectId,
  client,
}: SalesScopeProps & { client?: SalesClientRef | null }) {
  const navigate = useNavigate();
  const { canEdit, canView } = usePerms();
  const canCreate = canEdit("handlowy/leady") && !!client;
  const canSeeOrders = canView("orders");
  // Biuro (klucz Ofert) otwiera ofertę w edytorze ofert, handlowiec — na karcie
  // szansy; bez żadnego z kluczy numer jest zwykłym tekstem (przegląd D5).
  const canSeeOfferEditor = canView("technical/oferty");
  const canSeeLeadCards = canView("handlowy/leady");
  const [history, setHistory] = useState<SalesHistory>(EMPTY_HISTORY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const viaHistory = objectId
      ? leadsApi.byObject(objectId)
      : contractorId
        ? leadsApi.byContractor(contractorId)
        : Promise.resolve({ data: EMPTY_HISTORY });
    viaHistory
      .then((res) => res.data ?? EMPTY_HISTORY)
      .catch(async (e) => {
        if (apiErrorStatus(e) !== 404) throw e;
        // Serwer sprzed Fazy 1: tylko szanse (`includeClosed` — historia
        // przegranych mówi, o co ten klient już pytał).
        const res = await leadsApi.list({
          contractorId: contractorId ?? undefined,
          objectId: objectId ?? undefined,
          includeClosed: true,
          pageSize: 50,
        });
        return {
          ...EMPTY_HISTORY,
          leads: (res.data?.items ?? []).map((l) => ({
            id: l.id,
            title: l.title,
            stage: l.stage,
            salespersonName: l.salespersonName,
            estimatedMonthly: l.estimatedMonthly,
            wonAt: l.wonAt,
            lostAt: l.lostAt,
            orderId: l.orderId,
            createdAt: l.createdAt,
          })),
        };
      })
      .then((h) => {
        if (!cancelled) setHistory(h);
      })
      .catch(() => {
        if (!cancelled) setError("Nie udało się wczytać historii sprzedaży.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [contractorId, objectId]);

  const { leads, offers, orders } = history;
  const empty = leads.length + offers.length + orders.length === 0;

  return (
    <Card data-testid="sekcja-szanse">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Handshake className="h-4 w-4 text-muted-foreground" />
          Sprzedaż
          {leads.length > 0 && (
            <span className="text-sm font-normal text-muted-foreground">({leads.length})</span>
          )}
        </CardTitle>
        {canCreate && (
          <Button
            size="sm"
            variant="outline"
            className="h-10 sm:h-8"
            onClick={() => setCreateOpen(true)}
            data-testid="sekcja-szanse-nowa"
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            Nowa szansa
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <p className="text-sm text-muted-foreground">Ładowanie…</p>
        ) : error ? (
          <p className="text-sm text-muted-foreground">{error}</p>
        ) : empty ? (
          <p className="text-sm text-muted-foreground">
            Brak szans, ofert i zleceń powiązanych z tą kartoteką.
          </p>
        ) : (
          <>
            {leads.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Szanse</p>
                <ul className="divide-y text-sm">
                  {leads.map((lead) => {
                    const meta = LEAD_STAGE_META[lead.stage];
                    return (
                      <li key={lead.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                        {canSeeLeadCards ? (
                          <Link
                            to={leadHref(lead.id)}
                            className="inline-flex min-h-[32px] items-center font-medium text-primary hover:underline"
                            data-testid="sekcja-szanse-link"
                          >
                            {lead.title}
                          </Link>
                        ) : (
                          <span className="font-medium">{lead.title}</span>
                        )}
                        {meta && (
                          <span className={stagePillClass(lead.stage, { compact: true })}>{meta.label}</span>
                        )}
                        {lead.estimatedMonthly != null && (
                          <span className="tabular-nums text-muted-foreground">
                            {formatCurrency(lead.estimatedMonthly)}/mies.
                          </span>
                        )}
                        <span className="ml-auto text-xs text-muted-foreground">
                          {lead.salespersonName ?? "bez handlowca"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {offers.length > 0 && (
              <div className="space-y-1" data-testid="sekcja-oferty">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Oferty</p>
                <ul className="divide-y text-sm">
                  {offers.map((o) => {
                    const meta = OFFER_STATUS_META[o.status];
                    const href = canSeeOfferEditor
                      ? `/technical/oferty/${offerSlug(o.number)}`
                      : o.leadId && canSeeLeadCards
                        ? `/handlowy/leady/${o.leadId}/oferta/${o.id}`
                        : null;
                    return (
                      <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                        {href ? (
                          <button
                            type="button"
                            onClick={() => navigate(href)}
                            className="min-h-[32px] font-medium text-primary hover:underline"
                          >
                            {o.number}
                          </button>
                        ) : (
                          <span className="font-medium">{o.number}</span>
                        )}
                        {meta && <span className={pillClass(meta.tone, { compact: true })}>{meta.label}</span>}
                        <span className="tabular-nums text-muted-foreground">
                          {formatCurrency(o.monthlyNet)}/mies.
                          {o.oneTimeNet > 0 ? ` · ${formatCurrency(o.oneTimeNet)} jednorazowo` : ""}
                        </span>
                        <span className="ml-auto text-xs text-muted-foreground">{formatDate(o.date)}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {orders.length > 0 && (
              <div className="space-y-1" data-testid="sekcja-zlecenia">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Zlecenia</p>
                <ul className="divide-y text-sm">
                  {orders.map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                      {canSeeOrders ? (
                        <Link to={`/orders/${o.id}`} className="inline-flex min-h-[32px] items-center font-medium text-primary hover:underline">
                          {o.orderNumber}
                        </Link>
                      ) : (
                        <span className="font-medium">{o.orderNumber}</span>
                      )}
                      <span className="text-muted-foreground">{o.objectName}</span>
                      {o.monthlyAmount != null && (
                        <span className="tabular-nums text-muted-foreground">{formatCurrency(o.monthlyAmount)}/mies.</span>
                      )}
                      <span className="ml-auto text-xs text-muted-foreground">{formatDate(o.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </CardContent>

      {createOpen && client && (
        <LeadDialog
          open
          mode="create"
          lead={null}
          prefill={{ contractor: client, objectId: objectId ?? null }}
          onClose={() => setCreateOpen(false)}
          onSaved={(lead) => navigate(leadHref(lead.id))}
        />
      )}
    </Card>
  );
}

/**
 * OPIEKUN KLIENTA / OBIEKTU — przypisanie ręczne (decyzja 2026-11-26: opiekunów
 * nadaje admin albo kierownik z `handlowy/wszystkie`, bez importu). Idzie przez
 * `PATCH /leads/owners`, więc nie wymaga kluczy `contractors`/`objects`.
 */
export function OwnerAssign({
  contractorId,
  objectId,
  currentId,
  inherited,
  onSaved,
}: SalesScopeProps & {
  currentId: number | null;
  /** Obiekt bez własnego handlowca — pokazujemy opiekuna klienta. */
  inherited?: boolean;
  onSaved?: (salespersonId: number | null) => void;
}) {
  const { isAdmin } = usePerms();
  const { seesAll } = useSalesScope();
  const allowed = isAdmin || seesAll;
  const [people, setPeople] = useState<SalespersonCatalogEntry[]>([]);
  const [value, setValue] = useState<number | null>(inherited ? null : currentId);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) return;
    getSalespeopleCatalog(true)
      .then((res) => setPeople(res.data ?? []))
      .catch(() => setPeople([]));
  }, [allowed]);

  if (!allowed) return null;

  const save = async (next: number | null) => {
    setValue(next);
    setBusy(true);
    setMsg(null);
    try {
      await leadsApi.setOwners({
        contractorId: objectId ? undefined : contractorId ?? undefined,
        objectId: objectId ?? undefined,
        salespersonId: next,
      });
      setMsg("Zapisano");
      onSaved?.(next);
    } catch (e) {
      setValue(inherited ? null : currentId);
      setMsg(e instanceof Error ? e.message : "Nie udało się zapisać opiekuna.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="owner-assign">
      <UserRound className="h-4 w-4 text-muted-foreground" aria-hidden />
      <label htmlFor={`owner-${objectId ?? contractorId}`} className="text-muted-foreground">
        {objectId ? "Opiekun obiektu" : "Opiekun klienta"}
      </label>
      <select
        id={`owner-${objectId ?? contractorId}`}
        className="h-11 min-w-[12rem] rounded-md border border-input bg-background px-2 text-sm sm:h-8"
        value={value ?? ""}
        disabled={busy}
        onChange={(e) => void save(e.target.value ? Number(e.target.value) : null)}
      >
        <option value="">{objectId ? "— jak u klienta —" : "— niczyj —"}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {salespersonName(p)}
          </option>
        ))}
      </select>
      {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
    </div>
  );
}

/** Osoby kontaktowe kartoteki — z dodawaniem przez wspólny `ContactDialog`. */
export function ContactsSection({
  contractorId,
  objectId,
  editable,
}: SalesScopeProps & {
  /** Czy pokazać „Dodaj” — zgodne z prawem edycji EKRANU, na którym stoi sekcja. */
  editable: boolean;
}) {
  const [items, setItems] = useState<Contact[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  /*
   * Bugfixy po 1.26.2 (pkt 7, lint): „wczytuję” wyliczane — ostatnio wczytany klucz (kartoteka +
   * numer przeładowania) różny od bieżącego; efekt tylko pobiera, setState wyłącznie w odpowiedzi.
   */
  const scopeKey = `${contractorId ?? ""}|${objectId ?? ""}`;
  const [reloadN, setReloadN] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loading = loadedKey !== `${scopeKey}#${reloadN}`;
  const load = () => setReloadN((n) => n + 1);

  useEffect(() => {
    let alive = true;
    const doneKey = `${contractorId ?? ""}|${objectId ?? ""}#${reloadN}`;
    contactsApi
      .list({
        contractorId: contractorId ?? undefined,
        objectId: objectId ?? undefined,
        pageSize: 50,
      })
      .then((res) => alive && setItems(res.data ?? []))
      .catch(() => alive && setError("Nie udało się wczytać osób kontaktowych."))
      .finally(() => alive && setLoadedKey(doneKey));
    return () => {
      alive = false;
    };
  }, [contractorId, objectId, reloadN]);

  return (
    <Card data-testid="sekcja-kontakty">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <UserPlus className="h-4 w-4 text-muted-foreground" />
          Osoby kontaktowe
          {items.length > 0 && (
            <span className="text-sm font-normal text-muted-foreground">({items.length})</span>
          )}
        </CardTitle>
        {editable && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDialogOpen(true)}
            data-testid="sekcja-kontakty-dodaj"
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            Dodaj
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {loading ? (
          <p className="text-sm text-muted-foreground">Ładowanie…</p>
        ) : error ? (
          <p className="text-sm text-muted-foreground">{error}</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Brak osób kontaktowych. Bez nazwiska i telefonu każdy kontakt zaczyna się od zera.
          </p>
        ) : (
          <ul className="divide-y text-sm">
            {items.map((contact) => (
              <li key={contact.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="font-medium">
                  {contact.fullName || `${contact.firstName} ${contact.lastName}`.trim()}
                </span>
                {contact.isPrimary && (
                  <span
                    className="inline-flex items-center gap-1 text-xs text-amber-600"
                    title="Osoba główna"
                  >
                    <Star className="h-3 w-3 fill-current" />
                    główna
                  </span>
                )}
                {contact.role && (
                  <span className="text-xs text-muted-foreground">{contact.role}</span>
                )}
                {contact.phone && (
                  <a
                    href={`tel:${contact.phone}`}
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline max-md:min-h-[44px]"
                  >
                    <Phone className="h-3 w-3" />
                    {contact.phone}
                  </a>
                )}
                {contact.email && (
                  <a
                    href={`mailto:${contact.email}`}
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline max-md:min-h-[44px]"
                  >
                    <Mail className="h-3 w-3" />
                    {contact.email}
                  </a>
                )}
                {!contact.active && (
                  <span className="text-xs text-muted-foreground">(nieaktywna)</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      {dialogOpen && (
        <ContactDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          contact={null}
          defaults={{ contractorId: contractorId ?? null, objectId: objectId ?? null }}
          onSaved={() => {
            setDialogOpen(false);
            load();
          }}
        />
      )}
    </Card>
  );
}

/**
 * Obie sekcje naraz — każda za swoim kluczem uprawnień. Gdy użytkownik nie ma
 * żadnego z nich, komponent nie renderuje niczego (i nie zostawia pustej dziury
 * w siatce karty).
 */
export function SalesEntitySections({
  contractorId,
  objectId,
  editable,
  className,
  client,
}: SalesScopeProps & {
  editable: boolean;
  className?: string;
  /** Klient kartoteki — włącza „Nową szansę” z wypełnionym klientem (i obiektem). */
  client?: SalesClientRef | null;
}) {
  const { canView, canEdit } = usePerms();
  // Historię sprzedaży czyta też biuro z kluczem kartoteki (`/leads/by-object|by-contractor`
  // — API_TAB_MAP), więc sekcja nie wymaga klucza szans; linki w niej mają własne bramki.
  const showLeads =
    canView("handlowy/leady") ||
    canView("handlowy/pulpit") ||
    (objectId != null ? canView("objects") : contractorId != null ? canView("contractors") : false);
  const showContacts = canView("handlowy/kontakty");
  if (!showLeads && !showContacts) return null;
  return (
    <div className={className}>
      {showLeads && <LeadsSection contractorId={contractorId} objectId={objectId} client={client} />}
      {showContacts && (
        <ContactsSection
          contractorId={contractorId}
          objectId={objectId}
          editable={editable && canEdit("handlowy/kontakty")}
        />
      )}
    </div>
  );
}
