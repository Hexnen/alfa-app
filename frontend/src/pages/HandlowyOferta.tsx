/**
 * OFERTA Z KARTY SZANSY (`/handlowy/leady/:id/oferta/:offerId`, Faza 1).
 *
 * Ten sam edytor co w module Technicznym (`OfferEditor`), osadzony pod trasą
 * handlową — handlowiec z kluczem `handlowy/leady` robi ofertę swojej szansy bez
 * klucza `technical/oferty` (backend: „tryb szansy”, kontrakt §A–B) i zawsze
 * wraca na kartę szansy, a nie na listę ofert.
 *
 * `offerId = "nowa"` to oferta NIEZAPISANA: pokazujemy dokument z danymi z
 * `GET /leads/:id/offer-defaults`, a `POST /offers` idzie dopiero przy pierwszym
 * zapisie (nagłówek, pakiet, opis). Samo kliknięcie „Nowa oferta” nie zostawia
 * już pustego szkicu; szkic założony tutaj i porzucony bez treści kasujemy przy
 * powrocie.
 *
 * Słowniki ładujemy tak jak `Oferty.tsx` — niezależnie (`allSettled`), żeby brak
 * jednego uprawnienia zabierał tylko to, czego dotyczy.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, Building2, Loader2 } from "lucide-react";
import { ReadOnlyBanner } from "@/components/ReadOnlyBanner";
import { OfferEditor } from "@/components/offers/OfferEditor";
import { usePerms } from "@/auth/permissions";
import {
  apiErrorStatus,
  getCompanies,
  getSalespeopleCatalog,
  leadsApi,
  offersApi,
  servicesApi,
  type Company,
  type LeadDetail,
  type LeadOfferDefaults,
  type OfferKind,
  type OfferCatalogItem,
  type OfferCatalogStock,
  type OfferDetail,
  type OfferPackage,
  type OfferText,
  type OfferTotals,
  type SalespersonCatalogEntry,
  type Service,
} from "@/lib/api";
import { formatCurrency, joinAddress, todayIsoLocal } from "@/lib/utils";
import { serviceLabel } from "@/lib/serviceRegistry";
import { camerasCount } from "@/lib/calendar-labels";

const ZERO_TOTALS: OfferTotals = {
  oneTimePrice: 0,
  monthlyPrice: 0,
  leaseBase: 0,
  leaseMonthly: 0,
  equipmentValue: 0,
  oneTimePayable: 0,
  leaseMonthlyNet: 0,
  monthlyPriceNet: 0,
  monthlyTotal: 0,
  optionsOneTime: 0,
  optionsMonthly: 0,
  marginHorizonMonths: 12,
  horizonSource: "default",
  horizonRevenue: 0,
};

/** Dokument „nowej oferty” przed zapisem — `id = 0`, dane z szansy. */
function draftFromDefaults(d: LeadOfferDefaults, kind: OfferKind = "montaz"): OfferDetail {
  const now = new Date().toISOString();
  return {
    offer: {
      id: 0,
      number: "",
      parentId: null,
      version: 1,
      date: todayIsoLocal(),
      validUntil: null,
      sentAt: null,
      kind,
      status: "draft",
      contractorId: d.contractorId,
      clientName: d.clientName,
      clientNip: d.clientNip,
      objectId: d.objectId,
      site: d.site,
      address: d.address,
      salespersonId: d.salespersonId,
      companyId: null,
      discountPct: 0,
      contractMonths: null,
      leaseMode: "none",
      leaseMonths: null,
      leaseAnnualRate: null,
      leaseIncludeLabour: false,
      orderId: null,
      leadId: d.leadId,
      leadTitle: d.leadTitle,
      leadStage: null,
      acceptBlocker: null,
      warehouseDocId: null,
      notes: null,
      clientNotes: null,
      shareToken: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    sections: [],
    items: [],
    totals: ZERO_TOTALS,
    texts: [],
  };
}

export function HandlowyOferta() {
  const { id, offerId: offerParam } = useParams<{ id: string; offerId: string }>();
  const leadId = Number(id);
  const isNew = offerParam === "nowa";
  const offerId = isNew ? 0 : Number(offerParam);
  const navigate = useNavigate();
  const { canEdit } = usePerms();
  // Edytor ofert w module handlowym: klucz szansy ALBO klucz Ofert (kontrakt §A).
  const editable = canEdit("handlowy/leady") || canEdit("technical/oferty");
  // Biblioteka (zapis pakietu z sekcji) zostaje przy kluczu Ofert.
  const libraryEditable = canEdit("technical/oferty");
  // „Wygrana” zapisuje szansę — przy samym podglądzie przycisku nie ma (przegląd D3).
  const canWin = canEdit("handlowy/leady");

  const [detail, setDetail] = useState<OfferDetail | null>(null);
  const [leadTitle, setLeadTitle] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  // Słowniki edytora
  const [packages, setPackages] = useState<OfferPackage[]>([]);
  const [texts, setTexts] = useState<OfferText[]>([]);
  const [warehouseItems, setWarehouseItems] = useState<OfferCatalogItem[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [salespeople, setSalespeople] = useState<SalespersonCatalogEntry[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [stock, setStock] = useState<OfferCatalogStock[]>([]);
  const [minMarginPct, setMinMarginPct] = useState(0);
  const [defaultLeaseRate, setDefaultLeaseRate] = useState(0);
  const [unavailable, setUnavailable] = useState<string[]>([]);

  /*
   * Szansa (rodzaj + obiekt z kartoteki) — rozbudowa daje ofercie „Zakres:
   * Rozbudowa” zamiast „Montaż” i pasek z obecnym stanem obiektu (QA D8).
   */
  const [lead, setLead] = useState<LeadDetail | null>(null);
  useEffect(() => {
    if (!Number.isFinite(leadId)) return;
    let cancelled = false;
    leadsApi
      .get(leadId)
      .then((r) => !cancelled && setLead(r.data ?? null))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [leadId]);
  const leadOfferKind: OfferKind = lead?.kind === "rozbudowa" ? "rozbudowa" : "montaz";
  const kindRef = useRef<OfferKind>("montaz");
  kindRef.current = leadOfferKind;
  // Niezapisany szkic dostaje zakres z rodzaju szansy, gdy ten dojdzie.
  useEffect(() => {
    if (!isNew) return;
    setDetail((d) => (d && d.offer.id === 0 && d.offer.kind !== leadOfferKind ? { ...d, offer: { ...d.offer, kind: leadOfferKind } } : d));
  }, [isNew, leadOfferKind]);

  /** Oferta założona w tej wizycie (z „nowej”) — pusta przy powrocie = kasujemy. */
  const createdHere = useRef<number | null>(null);
  /** Jedno `POST /offers` nawet przy dwóch szybkich zapisach naraz. */
  const creating = useRef<Promise<number> | null>(null);

  useEffect(() => {
    (async () => {
      const [pkgs, txts, items, svcs, sales, comps, stockRes, cfg] = await Promise.allSettled([
        offersApi.listPackages(),
        offersApi.listTexts(),
        offersApi.catalogItems(),
        servicesApi.list(),
        getSalespeopleCatalog(true),
        getCompanies(true),
        offersApi.catalogStock(),
        offersApi.config(),
      ]);
      const failed: string[] = [];
      const take = <T,>(r: PromiseSettledResult<{ data?: T }>, label: string, set: (v: T) => void) => {
        if (r.status === "fulfilled") {
          if (r.value.data !== undefined) set(r.value.data);
        } else failed.push(label);
      };
      take(pkgs, "pakiety", setPackages);
      take(txts, "opisy", setTexts);
      take(items, "magazyn", setWarehouseItems);
      take(svcs, "usługi", setServices);
      take(sales, "handlowcy", setSalespeople);
      take(comps, "spółki", setCompanies);
      take(stockRes, "stany magazynowe", setStock);
      if (cfg.status === "fulfilled") {
        setMinMarginPct(cfg.value.data?.minMarginPct ?? 0);
        setDefaultLeaseRate(cfg.value.data?.leaseAnnualRate ?? 0);
      } else failed.push("ustawienia ofert");
      setUnavailable(failed);
    })();
  }, []);

  const loadPackages = useCallback(async () => {
    const res = await offersApi.listPackages();
    setPackages(res.data || []);
  }, []);

  // Dokument: nowa (defaults z szansy) albo istniejąca oferta.
  useEffect(() => {
    if (!Number.isFinite(leadId)) return;
    let cancelled = false;
    (async () => {
      try {
        if (isNew) {
          let defaults: LeadOfferDefaults;
          try {
            const res = await leadsApi.offerDefaults(leadId);
            if (!res.data) throw new Error("Brak danych szansy.");
            defaults = res.data;
          } catch (e) {
            // Serwer bez trasy `/offer-defaults` (404) — składamy to samo z karty
            // szansy; `POST /offers {leadId}` i tak uzupełni resztę po swojej stronie.
            if (apiErrorStatus(e) !== 404) throw e;
            const lead = (await leadsApi.get(leadId)).data;
            if (!lead) throw e;
            defaults = {
              leadId,
              leadTitle: lead.title,
              contractorId: lead.contractorId,
              clientName: lead.contractorName ?? lead.prospectName ?? lead.clientLabel ?? "",
              clientNip: lead.prospectNip ?? "",
              objectId: lead.objectId,
              site: lead.objectName ?? lead.title,
              address: joinAddress(lead.address, lead.city),
              salespersonId: lead.salespersonId,
              salespersonName: lead.salespersonName,
            };
          }
          if (cancelled) return;
          setLeadTitle(defaults.leadTitle);
          setDetail(draftFromDefaults(defaults, kindRef.current));
          return;
        }
        if (!Number.isInteger(offerId) || offerId <= 0) throw new Error("Nieprawidłowy adres oferty.");
        // Po założeniu „nowej” adres przeskakuje na id — dokument już mamy.
        if (detail?.offer.id === offerId) return;
        const res = await offersApi.get(offerId);
        if (cancelled || !res.data) return;
        // Oferta z adresu należy do innej szansy (przegląd D4) — przenosimy pod
        // właściwą, inaczej „Wróć” i „Wygrana” celowałyby w złą szansę.
        const ownerLead = res.data.offer.leadId;
        if (ownerLead && ownerLead !== leadId) {
          navigate(`/handlowy/leady/${ownerLead}/oferta/${offerId}`, { replace: true });
          return;
        }
        setDetail(res.data);
        setLeadTitle(res.data.offer.leadTitle ?? "");
      } catch (e) {
        if (!cancelled) {
          setError(
            apiErrorStatus(e) === 404
              ? "Nie znaleziono oferty — mogła zostać usunięta albo należy do szansy, której nie prowadzisz."
              : e instanceof Error
                ? e.message
                : "Nie udało się wczytać oferty."
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // `detail` celowo poza zależnościami — patrz warunek „dokument już mamy”.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId, isNew, offerId]);

  const ensureOfferId = useCallback(async (): Promise<number> => {
    if (!creating.current) {
      creating.current = (async () => {
        const res = await offersApi.create({ date: todayIsoLocal(), leadId, kind: kindRef.current });
        if (!res.data) throw new Error("Serwer nie zwrócił oferty.");
        createdHere.current = res.data.id;
        return res.data.id;
      })().catch((e) => {
        creating.current = null;
        throw e;
      });
    }
    return creating.current;
  }, [leadId]);

  const stockByItem = useMemo(() => {
    const m = new Map<number, number>();
    for (const s of stock) m.set(s.itemId, (m.get(s.itemId) ?? 0) + s.quantity);
    return m;
  }, [stock]);

  const backToLead = async () => {
    // Szkic założony w tej wizycie i porzucony bez treści nie zostaje w bazie.
    const d = detail;
    if (
      d &&
      createdHere.current &&
      d.offer.id === createdHere.current &&
      d.offer.status === "draft" &&
      // Bez patrzenia na opisy: `POST /offers` dokleja domyślne teksty, więc
      // warunek „bez tekstów” nigdy nie był spełniony (przegląd D2).
      d.sections.length === 0
    ) {
      await offersApi.remove(d.offer.id).catch(() => undefined);
    }
    navigate(`/handlowy/leady/${leadId}`);
  };

  if (error) {
    return (
      <div className="space-y-4">
        <Link to={`/handlowy/leady/${leadId}`} className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" /> Wróć do szansy
        </Link>
        <p className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {error}
        </p>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="py-10 text-center text-muted-foreground">
        <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
        Otwieram ofertę…
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="lead-offer-page">
      {!editable && <ReadOnlyBanner className="mb-4" />}
      {unavailable.length > 0 && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          Nie udało się wczytać: {unavailable.join(", ")} — część podpowiedzi w edytorze będzie uboższa.
        </p>
      )}
      {lead?.object && lead.kind !== "nowy_obiekt" && (
        <ObjectStateStrip lead={lead} />
      )}
      <OfferEditor
        detail={detail}
        editable={editable}
        minMarginPct={minMarginPct}
        defaultLeaseRate={defaultLeaseRate}
        packages={packages}
        texts={texts}
        warehouseItems={warehouseItems}
        services={services}
        salespeople={salespeople}
        companies={companies}
        stockByItem={stockByItem}
        backLabel={`Szansa: ${leadTitle || `#${leadId}`}`}
        ensureOfferId={ensureOfferId}
        libraryEditable={libraryEditable}
        leadLocked
        onChange={(next) => {
          setDetail(next);
          // Nowa oferta właśnie powstała albo „Nowa wersja” dała inny dokument —
          // adres idzie za nim, żeby odświeżenie zostało na tej samej ofercie.
          if (next.offer.id > 0 && next.offer.id !== offerId) {
            navigate(`/handlowy/leady/${leadId}/oferta/${next.offer.id}`, { replace: true });
          }
        }}
        onBack={() => void backToLead()}
        onReloadPackages={loadPackages}
        onWin={canWin ? (oid) => navigate(`/handlowy/leady/${leadId}?win=${oid}`) : undefined}
      />
    </div>
  );
}

/**
 * Obecny stan obiektu z kartoteki nad ofertą dla rozbudowy/odnowienia — żeby
 * handlowiec nie zgadywał, ile kamer i jaki abonament klient już ma (QA D8).
 */
function ObjectStateStrip({ lead }: { lead: LeadDetail }) {
  const o = lead.object!;
  const parts: string[] = [];
  if (o.services.length) parts.push(o.services.map(serviceLabel).join(", "));
  if (o.cameraCount != null) parts.push(camerasCount(o.cameraCount));
  if (o.monthlyTotal != null && o.monthlyTotal > 0) parts.push(`abonament ${formatCurrency(o.monthlyTotal)}/mies.`);
  return (
    <div className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="offer-object-state">
      <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p>
          <span className="font-medium">Obiekt dziś:</span> {o.name}
          {parts.length ? ` — ${parts.join(" · ")}` : ""}
        </p>
        {lead.kind === "rozbudowa" && (
          <p className="text-xs text-muted-foreground">
            Rozbudowa: sprzęt w ofercie to to, co dochodzi; abonament wpisz łączny — po rozbudowie.
          </p>
        )}
      </div>
    </div>
  );
}

export default HandlowyOferta;
