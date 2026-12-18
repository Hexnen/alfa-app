/**
 * Edytor oferty: nagłówek, sekcje, panel dzierżawy i lepkie podsumowanie.
 *
 * Cała arytmetyka przychodzi z backendu (`totals` w każdej odpowiedzi) — front
 * jej nie powtarza. Dzięki temu kwota na ekranie i kwota na wydruku nie mogą się
 * rozjechać, a jedyne miejsce, w którym trzeba poprawić wzór, to offer-calc.ts.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useConfirm } from "@/components/kadry/useConfirm";
import {
  AlertTriangle,
  AlignLeft,
  ArrowLeft,
  Ban,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  CopyPlus,
  Eye,
  FileText,
  Handshake,
  Link2,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Send,
  Share2,
  StickyNote,
  Trash2,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { blockTooltips, tip } from "@/components/ui/tooltip";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/context-menu";
import { ContractorPicker } from "@/components/ContractorPicker";
import { LeadPicker } from "@/components/sales/LeadPicker";
import { usePerms } from "@/auth/permissions";
import {
  apiErrorBody,
  apiErrorCode,
  offersApi,
  offerShareUrl,
  parsePackageParams,
  type Company,
  type OfferDetail,
  type OfferKind,
  type OfferLeaseMode,
  type OfferPackage,
  type OfferSectionCategory,
  type OfferText,
  type OfferTextBlock,
  type SalespersonCatalogEntry,
  type Service,
  type OfferCatalogItem,
} from "@/lib/api";
import { pillClass } from "@/lib/calendar-labels";
import { hasClientContent, printOffer } from "@/lib/offerPrint";
import type { PrintCompany } from "@/lib/printCompanyFooter";
import { AddPackageDialog } from "./AddPackageDialog";
import { AddTextDialog } from "./AddTextDialog";
import { DecimalInput } from "./DecimalInput";
import { isIntegerUnit } from "@/components/warehouse/warehouseShared";
import { OfferSectionCard } from "./OfferSectionCard";
import { OfferPreviewDialog } from "./OfferPreviewDialog";
import { RepriceDialog } from "./RepriceDialog";
import { MdPreview } from "./TextEditor";
import { Section } from "./offersUi";
import {
  OFFER_CATEGORY_META,
  OFFER_CATEGORY_UI,
  OFFER_KIND_LABEL,
  OFFER_QUICK_CATEGORIES,
  OFFER_STATUS_META,
  defaultMonthly,
  fmtPct,
  fmtPln,
  fmtPlnOrDash,
  offerStatusLabel,
  versionOfNumber,
} from "./offersShared";

interface OfferEditorProps {
  detail: OfferDetail;
  editable: boolean;
  minMarginPct: number;
  /** Domyślny procent roczny dzierżawy z ustawień firmy — podpowiedź przy włączaniu. */
  defaultLeaseRate: number;
  packages: OfferPackage[];
  /**
   * Biblioteka wzorców opisów — PROPSEM, tak samo jak pakiety i pozostałe
   * słowniki. Strona ładuje je raz przy wejściu (patrz komentarz na górze
   * `Oferty.tsx`), więc drugie zapytanie z edytora byłoby pracą bez powodu,
   * a brak uprawnienia trafiłby w ciszę zamiast do bannera „nie masz dostępu".
   */
  texts: OfferText[];
  warehouseItems: OfferCatalogItem[];
  services: Service[];
  salespeople: SalespersonCatalogEntry[];
  companies: Company[];
  stockByItem: Map<number, number>;
  onChange: (next: OfferDetail) => void;
  onBack: () => void;
  onReloadPackages: () => Promise<void>;
  /** Napis przycisku powrotu (z karty szansy: „Szansa: …”). */
  backLabel?: string;
  /**
   * NOWA OFERTA BEZ PUSTEGO SZKICU (Faza 1): edytor dostaje dokument z `id = 0`
   * i woła to dopiero przy pierwszym zapisie (nagłówek, pakiet, opis). Zwraca id
   * założonej oferty; dalsza operacja idzie już na nią.
   */
  ensureOfferId?: () => Promise<number>;
  /**
   * NOWA OFERTA Z LISTY (O11, bugfixy po 1.26.2): zmiany nagłówka niezapisanej oferty
   * NIE zakładają jej w bazie — trafiają tu (rodzic trzyma je lokalnie i oddaje przy
   * `ensureOfferId`). Numer nadaje się dopiero przy pierwszej treści (sekcja, pakiet,
   * opis), więc porzucenie dokumentu nie zostawia szkicu ani luki w numeracji.
   * Wyjątek: wybór szansy zakłada ofertę od razu (backend uzupełnia z niej klienta).
   */
  onDraftHeader?: (patch: Record<string, unknown>) => void;
  /** Zapis do biblioteki (pakiety) — tylko z kluczem `technical/oferty`. Domyślnie tak. */
  libraryEditable?: boolean;
  /** Oferta otwarta z karty szansy: bez pola „Szansa” (oferta zostaje przy szansie). */
  leadLocked?: boolean;
  /** „Wygrana — utwórz zlecenie” dla oferty z szansą (zastępuje „Akceptuj”). */
  onWin?: (offerId: number, leadId: number) => void;
}

const selectClass =
  "flex h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm";

const LEASE_MODE_LABEL: Record<OfferLeaseMode, string> = {
  none: "Bez dzierżawy",
  y1: "12 miesięcy",
  y2: "24 miesiące",
  custom: "Własny okres",
};

export function OfferEditor({
  detail,
  editable,
  minMarginPct,
  defaultLeaseRate,
  packages,
  texts,
  warehouseItems,
  services,
  salespeople,
  companies,
  stockByItem,
  onChange,
  onBack,
  onReloadPackages,
  backLabel = "Lista ofert",
  ensureOfferId,
  onDraftHeader,
  libraryEditable = true,
  leadLocked = false,
  onWin,
}: OfferEditorProps) {
  const { offer, sections, items, totals } = detail;
  // Własne okno potwierdzenia zamiast natywnego `window.confirm` (QA D5).
  const confirm = useConfirm();
  /** Bloki opisów doklejone do dokumentu — kopie treści, nie odwołania do wzorców. */
  const textBlocks = detail.texts ?? [];
  // Oferta zamknięta jest tylko do odczytu, nawet gdy użytkownik ma prawo edycji —
  // zmiany robi się przez nową wersję (pilnuje tego też backend, zwracając 409).
  const frozen = offer.status !== "draft";
  /*
   * O6: szansa w koszu → oferta TYLKO DO ODCZYTU (backend odpowiada 409
   * LEAD_IN_TRASH na każdą zmianę). R5: jawna flaga `leadInTrash` z backendu,
   * a gdyby stan zmienił się w międzyczasie — pierwszy 409 z tym kodem.
   */
  const [trashSeen, setTrashSeen] = useState(false);
  const leadTrashed = offer.leadId != null && (trashSeen || !!offer.leadInTrash);
  const canEdit = editable && !frozen && !leadTrashed;
  const superseded = offer.status === "superseded";
  /**
   * Błędy pozycji zgłoszone przez backend przy wysyłce/akceptacji (O2: 400
   * OFFER_QTY_NOT_INTEGER z `itemId`) — stają przy polu ilości tej pozycji.
   */
  const [itemErrors, setItemErrors] = useState<Record<number, string>>({});
  const noteItemError = (err: unknown) => {
    if (apiErrorCode(err) === "LEAD_IN_TRASH") setTrashSeen(true);
    const body = apiErrorBody(err);
    const itemId = typeof body?.itemId === "number" ? body.itemId : null;
    if (apiErrorCode(err) === "OFFER_QTY_NOT_INTEGER" && itemId != null) {
      const msg = typeof body?.error === "string" ? body.error : err instanceof Error ? err.message : "";
      setItemErrors((p) => ({ ...p, [itemId]: msg }));
    }
  };
  // Lejek handlowy stoi za własnym kluczem — bez niego pole „Szansa” znika,
  // zamiast strzelać do /leads na 403.
  const perms = usePerms();
  const salesLocked = leadLocked && offer.leadId != null;
  const canSeeLeads = perms.canView("handlowy/leady");
  // Linki do zlecenia i magazynu tylko przy prawie wglądu — bez niego AccessGuard
  // cicho przerzucał na „/” (przegląd Faz 0–1, W4). Handlowiec widzi sam fakt.
  const canSeeOrders = perms.canView("orders");
  const canSeeWarehouse = perms.canView("technical/magazyn");
  /** Dokument jeszcze niezapisany (nowa oferta z szansy) — powstanie przy pierwszym zapisie. */
  const unsaved = offer.id <= 0;
  /** Id do operacji zapisu: przy niezapisanej ofercie najpierw ją zakładamy. */
  const oid = async (): Promise<number> =>
    offer.id > 0 ? offer.id : ensureOfferId ? await ensureOfferId() : offer.id;
  const showCosts = totals.margin !== undefined || items.some((i) => i.unitCost !== undefined);

  /**
   * Etykiety parametrów pakietu („cameras" → „Liczba kamer") dla paska
   * przeliczania sekcji. Sekcja pamięta same wartości; nazwy stoją w pakiecie.
   */
  const paramLabelsFor = useMemo(() => {
    const byPackage = new Map<number, Record<string, string>>();
    for (const p of packages) {
      const labels: Record<string, string> = {};
      for (const d of parsePackageParams(p.params)) labels[d.key] = d.label || d.key;
      byPackage.set(p.id, labels);
    }
    return (packageId: number | null) =>
      packageId === null ? undefined : byPackage.get(packageId);
  }, [packages]);

  /** Stan formularza odtworzony z dokumentu — jedno źródło dla inicjalizacji i cofania. */
  const formFrom = (o: typeof offer) => ({
    date: o.date,
    validUntil: o.validUntil ?? "",
    kind: o.kind,
    clientName: o.clientName,
    clientNip: o.clientNip,
    contractorId: o.contractorId,
    site: o.site,
    address: o.address,
    salespersonId: o.salespersonId,
    leadId: o.leadId ?? null,
    companyId: o.companyId,
    discountPct: o.discountPct,
    contractMonths: o.contractMonths,
    leaseMode: o.leaseMode,
    leaseMonths: o.leaseMonths,
    leaseAnnualRate: o.leaseAnnualRate,
    leaseIncludeLabour: o.leaseIncludeLabour,
    notes: o.notes ?? "",
    clientNotes: o.clientNotes ?? "",
  });

  const [form, setForm] = useState({
    date: offer.date,
    validUntil: offer.validUntil ?? "",
    kind: offer.kind,
    clientName: offer.clientName,
    clientNip: offer.clientNip,
    contractorId: offer.contractorId,
    site: offer.site,
    address: offer.address,
    salespersonId: offer.salespersonId,
    leadId: offer.leadId ?? null,
    companyId: offer.companyId,
    discountPct: offer.discountPct,
    contractMonths: offer.contractMonths as number | null,
    leaseMode: offer.leaseMode,
    leaseMonths: offer.leaseMonths,
    leaseAnnualRate: offer.leaseAnnualRate,
    leaseIncludeLabour: offer.leaseIncludeLabour,
    notes: offer.notes ?? "",
    clientNotes: offer.clientNotes ?? "",
  });
  const [busy, setBusy] = useState(false);
  /**
   * R7 (bugfixy po 1.26.2): informacja po dodaniu/przeliczeniu pakietu — ilości towaru
   * w jednostce niepodzielnej zaokrąglone w górę (`warnings` z backendu). Zostaje do
   * zamknięcia, bo dotyczy konkretnych pozycji, które handlowiec ma sprawdzić.
   */
  const [notice, setNotice] = useState<string[] | null>(null);
  const [addCategory, setAddCategory] = useState<OfferSectionCategory | null>(null);
  const [repriceOpen, setRepriceOpen] = useState(false);
  const [addTextOpen, setAddTextOpen] = useState(false);
  /**
   * „Własny opis” na ofercie jeszcze niezapisanej (T1, test 2026-11-28): pusty blok
   * żyje tylko na ekranie — oferta (i numer) powstaje dopiero, gdy coś w nim wpiszesz.
   */
  const [pendingCustomText, setPendingCustomText] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  /** Współrzędne otwartego menu „Udostępnij"; null = zamknięte. */
  const [shareMenu, setShareMenu] = useState<{ x: number; y: number } | null>(null);
  /*
   * ContextMenu nasłuchuje `mousedown` na dokumencie w fazie PRZECHWYTYWANIA,
   * więc zamyka się, ZANIM zadziała handler przycisku — `stopPropagation()` tego
   * nie powstrzyma. Bez tego stempla klik w „Udostępnij" przy otwartym menu
   * zamykałby je i natychmiast otwierał z powrotem, czyli przycisk nigdy nie
   * zamknąłby własnego menu.
   */
  const shareClosedAt = useRef(0);
  /*
   * NAGŁÓWEK ZWINIĘTY DOMYŚLNIE, gdy dane już są. Klient, obiekt i termin
   * ustawia się raz, a potem pracuje się nad pozycjami — trzymanie dziewięciu
   * pól rozwiniętych zjadało pół ekranu przy każdym wejściu w ofertę. Świeży
   * dokument (bez klienta) otwiera się rozwinięty, bo tam trzeba zacząć.
   */
  const [openHead, setOpenHead] = useState({
    client: !offer.clientName.trim(),
    doc: false,
    lease: false,
    // Uwagi zostają rozwinięte, gdy coś w nich stoi — to treść dla klienta,
    // nie ustawienie, i chowanie jej pod chevron kosztowałoby więcej, niż daje.
    notes: !!(offer.notes ?? "").trim(),
    clientNotes: !!(offer.clientNotes ?? "").trim(),
    // H14 (bughunt 2026-11): opisy ZWINIĘTE zawsze — pierwszy zapis dokłada domyślne
    // bloki, a trzy długie pola pod pozycjami zajmowały kilka ekranów telefonu, choć
    // handlowiec ich zwykle nie rusza. Licznik bloków widać w nagłówku sekcji.
    texts: false,
  });

  /*
   * SYNCHRONIZACJA FORMULARZA Z SERWEREM — tylko gdy zmienia się DOKUMENT.
   *
   * Wcześniej efekt wisiał na `[offer]`, a `onChange(res.data)` woła KAŻDA
   * mutacja (ilość pozycji, cena, dodanie sekcji, przeliczenie cen). Skutek:
   * jeśli w tle kończył się dowolny zapis, pole, w którym użytkownik akurat
   * pisał, wracało do wartości serwerowej — tekst znikał bez śladu i bez
   * ostrzeżenia, z kursorem dalej w środku.
   *
   * Teraz przepisujemy formularz wyłącznie przy PRZEJŚCIU NA INNY DOKUMENT
   * (inne id albo inna wersja) oraz gdy zmieni się status (wysłanie/akceptacja
   * blokują edycję). Zmiany nagłówka i tak wracają z serwera w `res.data`,
   * a lokalny stan jest ich źródłem, więc nie ma czego nadpisywać.
   */
  const documentKey = `${offer.id}:${offer.version}:${offer.status}`;
  useEffect(() => {
    setForm(formFrom(offer));
    setItemErrors({});
    setTrashSeen(false);
    setNotice(null);
    // Celowo TYLKO `documentKey` — patrz komentarz wyżej.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentKey]);

  const hasEquipment = useMemo(
    () => items.some((i) => i.kind === "material" && i.billing === "one_time"),
    [items]
  );

  /*
   * Menu „Udostępnij" nachodzi na sąsiednie przyciski paska, a te mają dymki
   * przez `{...tip(...)}` — bez tego dymek wyskakiwałby spod otwartego menu.
   */
  useEffect(() => {
    blockTooltips("offer-share", shareMenu !== null);
    return () => blockTooltips("offer-share", false);
  }, [shareMenu]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      noteItemError(err);
      window.alert(err instanceof Error ? err.message : "Operacja nie powiodła się");
    } finally {
      setBusy(false);
    }
  };

  /*
   * ZAPIS CZĄSTKOWY — wysyłamy WYŁĄCZNIE zmienione pola.
   *
   * Wcześniej każdy zapis szedł pełnym snapshotem nagłówka czytanym z domknięcia,
   * więc dwa szybkie zapisy pod rząd kończyły się zgubieniem pierwszego: żądanie
   * wysłane wcześniej, ale doręczone później, przywracało stary stan pozostałych
   * pól. Patch jest odporny na kolejność — „zmień zakres" i „zmień termin" nie
   * mają o co się bić.
   *
   * Gdy zapis się nie uda (409 na zamrożonej ofercie, błąd sieci), wracamy do
   * wartości serwerowej: to, co widać na ekranie, ma być tym, co jest w bazie.
   */
  const saveField = async (patch: Partial<typeof form>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    try {
      const payload: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        payload[k] = k === "validUntil" ? (v as string) || null : v;
      }
      if (offer.id <= 0 && onDraftHeader && !(payload.leadId != null)) {
        onDraftHeader(payload);
        return;
      }
      const res = await offersApi.update(await oid(), payload);
      if (res.data) onChange(res.data);
    } catch (err) {
      setForm(formFrom(offer));
      throw err;
    }
  };
  const save = (patch: Partial<typeof form>) => run(() => saveField(patch));
  /**
   * Zapis pola liczbowego: błąd serwera (np. 400 „Rabat: 0–100”) wraca do pola
   * i staje pod nim zamiast w alercie — patrz `DecimalInput`.
   */
  const saveNumber = async (patch: Partial<typeof form>) => {
    setBusy(true);
    try {
      await saveField(patch);
    } finally {
      setBusy(false);
    }
  };

  /*
   * OPISY — operacje na blokach dokumentu.
   *
   * Każda z nich zwraca cały dokument (`OfferDetail`), więc jedyne, co robimy
   * z odpowiedzią, to `onChange` — stan bloków żyje w `detail`, nie tutaj.
   * `patchTextBlock` celowo NIE idzie przez `run`: wiersz musi zobaczyć błąd,
   * żeby cofnąć swoje pole do wartości z serwera.
   */
  const patchTextBlock = async (blockId: number, patch: { title?: string; body?: string }) => {
    const res = await offersApi.updateTextBlock(offer.id, blockId, patch);
    if (res.data) onChange(res.data);
  };

  const moveTextBlock = (index: number, dir: -1 | 1) =>
    run(async () => {
      const ids = textBlocks.map((b) => b.id);
      const target = index + dir;
      if (target < 0 || target >= ids.length) return;
      [ids[index], ids[target]] = [ids[target], ids[index]];
      const res = await offersApi.reorderTextBlocks(offer.id, ids);
      if (res.data) onChange(res.data);
    });

  const removeTextBlock = (block: OfferTextBlock) =>
    run(async () => {
      const what = block.title.trim() || "ten opis";
      if (!window.confirm(`Usunąć „${what}" z oferty?`)) return;
      const res = await offersApi.removeTextBlock(offer.id, block.id);
      if (res.data) onChange(res.data);
    });

  /*
   * BRAKI PRZED WYSŁANIEM (bughunt O13, O2) — wysyłka zamraża dokument, więc
   * mówimy o nich w oknie potwierdzenia, póki da się je jeszcze poprawić.
   * Ostateczne słowo ma backend (może odmówić 400), to tylko wczesne ostrzeżenie.
   */
  const sendWarnings: string[] = [];
  if (!offer.clientName.trim() && offer.contractorId == null) sendWarnings.push("oferta nie ma klienta");
  if (!offer.validUntil) sendWarnings.push("brak terminu ważności — ustawimy 30 dni od dziś");
  {
    const zero = items.filter((i) => i.unitPrice <= 0).length;
    if (zero) sendWarnings.push(`${zero} ${zero === 1 ? "pozycja ma" : "pozycje mają"} cenę 0 zł`);
    const fractional = items.filter(
      (i) => i.source === "warehouse" && isIntegerUnit(i.unit) && !Number.isInteger(i.qty)
    ).length;
    if (fractional)
      sendWarnings.push(
        `${fractional} ${fractional === 1 ? "pozycja ma" : "pozycje mają"} ułamkową ilość w sztukach/kompletach`
      );
  }

  const statusMeta = OFFER_STATUS_META[offer.status];
  // O9: wysłana oferta ma migawkę sprzedawcy — wydruk i podgląd biorą spółkę
  // z niej (papier u klienta i ponowny wydruk mają się zgadzać), szkic — z kartoteki.
  const company: PrintCompany | null = offer.sellerSnapshot
    ? offer.sellerSnapshot.company
    : (companies.find((c) => c.id === offer.companyId) ?? null);
  const leaseActive = offer.leaseMode !== "none" && totals.leaseMonthly > 0;

  /** „2026-08-23" → „23.08.2026"; puste pole zostaje kreską. */
  const fmtDate = (v: string) => (v ? v.split("-").reverse().join(".") : "—");

  /** Co widać, gdy sekcja jest zwinięta — na tyle konkretnie, żeby nie rozwijać jej odruchowo. */
  const clientSummary = [form.clientName || "bez klienta", form.site, form.address]
    .filter(Boolean)
    .join(" · ");
  const docSummary = [
    `${fmtDate(form.date)} → ${fmtDate(form.validUntil)}`,
    OFFER_KIND_LABEL[form.kind],
    salespeople.find((x) => x.id === form.salespersonId)
      ? `${salespeople.find((x) => x.id === form.salespersonId)!.firstName} ${
          salespeople.find((x) => x.id === form.salespersonId)!.lastName
        }`
      : null,
    companies.find((c) => c.id === form.companyId)?.name ?? null,
    form.contractMonths ? `kontrakt ${form.contractMonths} mies.` : null,
    form.discountPct > 0 ? `rabat ${fmtPct(form.discountPct)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  /*
   * O3: część pozycji bez kosztu. Backend liczy wtedy koszt, marżę, zysk i prowizję
   * z pozycji o ZNANYM koszcie (zamiast kasować wszystko do „—”), a my mówimy
   * wprost, że to wynik niepełny i ilu pozycji brakuje.
   */
  const missingCost = totals.marginIncomplete ? (totals.missingCostCount ?? 0) : 0;
  const partialNote = missingCost
    ? `niepełna: ${missingCost} ${missingCost === 1 ? "pozycja" : missingCost < 5 ? "pozycje" : "pozycji"} bez kosztu`
    : undefined;
  const partialHint = missingCost
    ? `liczone tylko z pozycji o znanym koszcie (przychód ${fmtPln(totals.marginRevenue ?? 0)}) — ${missingCost} poz. bez kosztu; wpisz koszt, żeby wynik był pełny`
    : undefined;
  /*
   * R8: próg minimalnej marży przy niepełnych danych NIE jest „OK” — pozycja ręczna bez
   * kosztu (np. sprzęt sprzedany poniżej kosztu) wypada z kontroli, więc mówimy, że próg
   * jest niepotwierdzony, a prowizja liczona z niepełnych danych. Bez blokad.
   */
  const marginUnverified = totals.minMarginCheck === "unverified";
  const marginNote = marginUnverified ? `${partialNote} — próg min. marży niepotwierdzony` : partialNote;

  /** Skąd wziął się okres, na którym liczą się pieniądze — jedno zdanie do tooltipów. */
  const horizonHint =
    totals.horizonSource === "contract"
      ? `okres z przewidywanego czasu kontraktu (${totals.marginHorizonMonths} mies.)`
      : totals.horizonSource === "lease"
        ? `okres z długości dzierżawy (${totals.marginHorizonMonths} mies.) — wpisz czas kontraktu, jeśli klient zostaje dłużej`
        : "brak czasu kontraktu i dzierżawy — liczymy domyślne 12 mies.";

  const leaseSummary = !hasEquipment
    ? "dostępna, gdy w ofercie jest sprzęt"
    : offer.leaseMode === "none"
      ? "wyłączona"
      : [
          LEASE_MODE_LABEL[offer.leaseMode],
          offer.leaseAnnualRate ? `${fmtPct(offer.leaseAnnualRate)} rocznie` : null,
          totals.leaseMonthly > 0 ? `${fmtPln(totals.leaseMonthly)} / mies.` : null,
          offer.leaseIncludeLabour ? "z robocizną" : null,
        ]
          .filter(Boolean)
          .join(" · ");

  /*
   * UDOSTĘPNIANIE. Wersja dokumentu przestaje być skutkiem ubocznym uprawnień:
   * wcześniej jedyny przycisk „Drukuj" dawał wersję z kosztami każdemu, kto ma
   * klucz `technical/oferty-koszty`, więc handlowiec nie miał JAK wydrukować
   * papieru dla klienta. Teraz odbiorcę wybiera się jawnie.
   */
  const clientReady = hasClientContent(detail);
  // Blokada bez wyjaśnienia wygląda jak błąd — podpowiedź mówi, czego brakuje:
  // pozycji WLICZONEJ w kwotę (same opcje i niewybrane warianty to nie oferta).
  const notReadyHint = clientReady ? undefined : "oferta nie ma pozycji wliczonych w kwotę";
  const printClient = () => printOffer(detail, { audience: "client", company });

  const openShare = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (Date.now() - shareClosedAt.current < 200) return; // ten klik właśnie zamknął menu
    const r = e.currentTarget.getBoundingClientRect();
    setShareMenu({ x: r.left, y: r.bottom + 4 });
  };
  const closeShare = () => {
    shareClosedAt.current = Date.now();
    setShareMenu(null);
  };

  /** Zapisuje token w dokumencie, żeby menu od razu pokazało „Wyłącz link". */
  const setToken = (shareToken: string | null) =>
    onChange({ ...detail, offer: { ...offer, shareToken } });

  const copyShareLink = () =>
    run(async () => {
      const res = await offersApi.share(offer.id);
      const token = res.data?.token ?? null;
      setToken(token);
      const url = token ? offerShareUrl(token) : "";
      try {
        await navigator.clipboard.writeText(url);
        window.alert(`Link dla klienta skopiowany do schowka:\n\n${url}`);
      } catch {
        // Schowek bywa zablokowany (brak HTTPS, uprawnienia) — wtedy pokazujemy
        // adres do ręcznego skopiowania zamiast udawać, że się udało.
        window.prompt("Skopiuj link dla klienta:", url);
      }
    });

  const disableShareLink = () =>
    run(async () => {
      if (
        !window.confirm(
          "Wyłączyć link dla klienta? Adres, który już wysłałeś, przestanie działać."
        )
      )
        return;
      await offersApi.unshare(offer.id);
      setToken(null);
    });

  const shareItems: ContextMenuItem[] = [
    {
      key: "preview",
      label: "Podgląd dla klienta",
      icon: Eye,
      hint: notReadyHint ?? "wersja zewnętrzna",
      disabled: !clientReady,
      onSelect: () => setPreviewOpen(true),
    },
    {
      key: "print-client",
      label: "Drukuj zewnętrznie",
      icon: Printer,
      hint: notReadyHint ?? "bez kosztów",
      disabled: !clientReady,
      onSelect: printClient,
    },
    { key: "sep-1", label: null, separator: true },
    {
      key: "print-internal",
      label: "Drukuj wewnętrznie",
      icon: Lock,
      // Nawet bez kosztów wersja wewnętrzna różni się od klienckiej: zostają
      // uwagi, niewybrane warianty i skos przez kartkę.
      hint: showCosts ? "z kosztami i marżą" : "wersja robocza",
      onSelect: () => printOffer(detail, { audience: "internal", withCosts: showCosts, company }),
    },
    { key: "sep-2", label: null, separator: true },
    {
      key: "share-link",
      label: offer.shareToken ? "Kopiuj link dla klienta" : "Utwórz link dla klienta",
      icon: Link2,
      // Brak pozycji wliczonych w kwotę ma PIERWSZEŃSTWO przed „najpierw wyślij":
      // wysyłka przechodzi z samymi opcjami (backend wymaga tylko niepustej listy),
      // a po niej oferta jest zamrożona — użytkownik dowiadywałby się o brakującej
      // pozycji dopiero wtedy, gdy nie może już jej dodać.
      hint: superseded
        ? "wersja zastąpiona — udostępnij aktualną"
        : (notReadyHint ?? (frozen ? undefined : "najpierw wyślij ofertę")),
      // Robocza oferta zmienia się pod ręką — backend też odmówi (409). Zastąpiona
      // wersja też (O1): klient ma dostać aktualną.
      disabled: !frozen || !clientReady || superseded,
      onSelect: copyShareLink,
    },
    ...(offer.shareToken
      ? [
          {
            key: "share-off",
            label: "Wyłącz link",
            icon: Ban,
            destructive: true,
            onSelect: disableShareLink,
          } satisfies ContextMenuItem,
        ]
      : []),
  ];

  /*
   * AKCJE DOKUMENTU stoją w górnym pasku, nie w podsumowaniu na dole. Wcześniej
   * „Wyślij" i „Akceptuj" jechały razem z kwotami w lepkim pasku, przez co przy
   * długiej ofercie przycisk kończący sprawę leżał pod pozycjami — a pasek
   * kwot musiał być wysoki, żeby je pomieścić.
   */
  /** Przejście na inny dokument rodziny (aktualna wersja, istniejący szkic). */
  const openOffer = async (id: number) => {
    const fresh = await offersApi.get(id);
    if (fresh.data) {
      setItemErrors({});
      onChange(fresh.data);
    }
  };

  /** „Nowa wersja” po potwierdzeniu; przy istniejącym szkicu rodziny (O16) prowadzi do niego. */
  const createVersion = async () => {
    try {
      const res = await offersApi.newVersion(offer.id);
      if (res.data) {
        const fresh = await offersApi.get(res.data.id);
        if (fresh.data) onChange(fresh.data);
      }
    } catch (err) {
      const body = apiErrorBody(err);
      const draftId = typeof body?.draftId === "number" ? body.draftId : null;
      if (apiErrorCode(err) !== "OFFER_FAMILY_HAS_DRAFT" || draftId == null) throw err;
      const draftNumber = typeof body?.draftNumber === "string" ? body.draftNumber : "";
      if (window.confirm(`W tej rodzinie jest już szkic ${draftNumber}. Otworzyć go zamiast tworzyć kolejną wersję?`))
        await openOffer(draftId);
    }
  };

  const docActions = (
    <div className="flex flex-wrap items-center gap-2 max-md:[&>button]:h-11">
      {!unsaved && (
        <Button
          variant="outline"
          size="sm"
          onClick={openShare}
          {...tip("Podgląd, wydruk i link dla klienta — albo wersja wewnętrzna z kosztami")}
        >
          <Share2 className="mr-1 h-4 w-4" /> Udostępnij
        </Button>
      )}
      {canEdit && !unsaved && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setRepriceOpen(true)}
          {...tip("Podmienia ceny pozycji na aktualne z kartoteki (magazyn i usługi) — przed zapisem pokażemy, co się zmieni")}
        >
          <RefreshCw className="mr-1 h-4 w-4" /> Aktualizuj
        </Button>
      )}
      {canEdit && (
        <Button
          size="sm"
          disabled={busy || items.length === 0}
          onClick={() =>
            confirm.ask({
              title: "Oznaczyć ofertę jako wysłaną?",
              description: [
                "Oferta zostanie zamknięta do edycji. Zmiany zrobisz potem przez „Nowa wersja”.",
                // R3: dopiero WYSŁANIE nowej wersji zastępuje poprzednią wysłaną.
                offer.familyAccepted
                  ? `W tej rodzinie zaakceptowano już ${offer.familyAccepted.number} — ta wersja pójdzie do klienta jako korekta i nie da się jej zaakceptować.`
                  : offer.version > 1
                    ? "Poprzednia wysłana wersja tej oferty stanie się zastąpiona — klient z jej linkiem zobaczy informację o nowszej wersji."
                    : "",
                sendWarnings.length ? `Sprawdź przed wysłaniem: ${sendWarnings.join("; ")}.` : "",
              ]
                .filter(Boolean)
                .join(" "),
              confirmLabel: "Wyślij",
              destructive: false,
              onConfirm: async () => {
                const hadValidity = !!offer.validUntil;
                try {
                  const res = await offersApi.send(offer.id);
                  if (res.data) onChange(res.data);
                  setItemErrors({});
                  // Backend dopisał domyślny termin ważności — mówimy o tym wprost.
                  if (!hadValidity && res.message) window.alert(res.message);
                } catch (err) {
                  noteItemError(err);
                  throw err; // komunikat zostaje w oknie potwierdzenia
                }
              },
            })
          }
        >
          <Send className="mr-1 h-4 w-4" /> Wyślij
        </Button>
      )}
      {editable && frozen && !leadTrashed && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          data-testid="oferta-new-version"
          onClick={() =>
            confirm.ask({
              title: `Utworzyć nową wersję oferty ${offer.number}?`,
              // R3: szkic nowej wersji nie zastępuje wysłanej — dopiero jej wysłanie.
              description:
                offer.status === "accepted"
                  ? "Ta oferta jest zaakceptowana. Nowa wersja to korekta dokumentu (aneks): można ją wysłać klientowi, ale nie da się jej zaakceptować — zlecenie już jest."
                  : offer.status === "sent" || offer.status === "expired"
                    ? "Powstanie szkic nowej wersji. Wysłana wersja zostaje ważna — klient nadal ma link i może ją przyjąć — dopóki nie wyślesz nowej wersji. Po wysłaniu nowej ta stanie się zastąpiona."
                    : "Powstanie szkic nowej wersji z kopią pozycji tej oferty.",
              confirmLabel: "Nowa wersja",
              destructive: false,
              onConfirm: () => createVersion(),
            })
          }
        >
          <CopyPlus className="mr-1 h-4 w-4" /> Nowa wersja
        </Button>
      )}
      {editable && offer.status === "sent" && (
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              confirm.ask({
                title: "Oznaczyć ofertę jako odrzuconą przez klienta?",
                confirmLabel: "Odrzucona",
                onConfirm: async () => {
                  const res = await offersApi.reject(offer.id);
                  if (res.data) onChange(res.data);
                },
              })
            }
          >
            <Ban className="mr-1 h-4 w-4" /> Odrzucona
          </Button>
          {/* OFERTA Z SZANSĄ: akceptacja nie zakłada już zlecenia (Faza 1, §D —
              backend 409). Jedne drzwi do wygranej to arkusz na karcie szansy,
              więc zamiast „Akceptuj” prowadzimy prosto do niego z tą ofertą. */}
          {offer.leadId && onWin ? (
            <Button
              size="sm"
              disabled={busy}
              data-testid="oferta-win"
              onClick={() => onWin(offer.id, offer.leadId as number)}
            >
              <Check className="mr-1 h-4 w-4" /> Wygrana — utwórz zlecenie
            </Button>
          ) : (
          /* Blokada akceptacji liczona przez backend (`acceptBlocker`) — przycisk
              nieaktywny z powodem w dymku, a pełny komunikat w pasku pod nagłówkiem,
              zamiast 400 po kliknięciu (Faza 0, pkt 3). */
          <Button
            size="sm"
            disabled={busy || !!offer.acceptBlocker}
            title={offer.acceptBlocker ?? undefined}
            data-testid="oferta-accept"
            onClick={() =>
              run(async () => {
                if (
                  !window.confirm("Zaakceptować ofertę? Powstanie zlecenie i szkic WZ na sprzęt.")
                )
                  return;
                const res = await offersApi.accept(offer.id);
                if (res.data) onChange(res.data);
                setItemErrors({});
                window.alert(res.message ?? "Oferta zaakceptowana");
              })
            }
          >
            <Check className="mr-1 h-4 w-4" /> Akceptuj
          </Button>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Pasek dokumentu — lepki, żeby numer, status i akcje były pod ręką
          niezależnie od tego, jak długa jest oferta. */}
      {/* H12 (bughunt 2026-11): poniżej lg aplikacja ma własny lepki pasek (h-16) —
          pasek oferty przykleja się POD nim, nie pod krawędzią okna. */}
      <div className="sticky top-16 z-20 -mx-3 flex flex-wrap items-center gap-2 border-b bg-background/95 px-3 py-2 backdrop-blur lg:top-0 lg:-mx-4 lg:px-4">
        <Button variant="ghost" size="sm" className="max-md:h-11" onClick={onBack}>
          <ArrowLeft className="mr-1 h-4 w-4" /> <span className="max-w-[14rem] truncate">{backLabel}</span>
        </Button>
        <h2 className="text-xl font-semibold">{unsaved ? "Nowa oferta" : offer.number}</h2>
        <span className={pillClass(statusMeta.tone)} data-testid="oferta-status">
          {offerStatusLabel(offer)}
        </span>
        {offer.version > 1 && (
          <span className={pillClass("neutral")}>wersja {offer.version}</span>
        )}
        {unsaved && (
          <span className={pillClass("neutral")} data-testid="oferta-unsaved">
            {onDraftHeader
              ? "niezapisana — numer nada się przy pierwszej sekcji albo wpisanym opisie"
              : "niezapisana — powstanie przy pierwszej zmianie"}
          </span>
        )}
        {offer.leadId && !leadLocked && canSeeLeads && (
          <Link to={`/handlowy/leady/${offer.leadId}`} className={pillClass("indigo")}>
            szansa →
          </Link>
        )}
        {offer.orderId &&
          (canSeeOrders ? (
            <Link to={`/orders/${offer.orderId}`} className={pillClass("emerald")} data-testid="oferta-order-link">
              zlecenie →
            </Link>
          ) : (
            <span className={pillClass("emerald")} data-testid="oferta-order-badge">
              zlecenie utworzone
            </span>
          ))}
        {offer.warehouseDocId &&
          (canSeeWarehouse ? (
            <Link to="/technical/magazyn" className={pillClass("sky")} data-testid="oferta-wz-link">
              szkic WZ →
            </Link>
          ) : (
            <span className={pillClass("sky")} data-testid="oferta-wz-badge">
              szkic WZ gotowy
            </span>
          ))}
        <div className="ml-auto">{docActions}</div>
      </div>

      {notice && notice.length > 0 && (
        <div
          className="flex items-start gap-2 rounded-md border border-sky-300 bg-sky-50 p-3 text-sm text-sky-900 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-200"
          role="status"
          data-testid="oferta-notice"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-medium">Ilości z pakietu zaokrąglone w górę do całych sztuk — sprawdź pozycje:</p>
            {notice.map((m) => (
              <p key={m}>{m}</p>
            ))}
          </div>
          <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setNotice(null)} aria-label="Zamknij informację">
            OK
          </Button>
        </div>
      )}

      {/* PO AKCEPTACJI LEJEK ZOSTAJE OTWARTY. Backend świadomie nie przestawia
          etapu szansy — „wygrany” zamyka lejek i wpisuje datę, a to decyzja
          handlowca. Podpowiadamy ją tutaj, jeden klik od karty szansy. */}
      {offer.status === "accepted" && offer.leadId && offer.leadStage !== "wygrany" && canSeeLeads && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200"
          data-testid="oferta-lead-won-hint"
        >
          <Handshake className="h-4 w-4 shrink-0" />
          <span>
            Oferta zaakceptowana, a szansa „{offer.leadTitle || `#${offer.leadId}`}” wciąż jest
            otwarta.
          </span>
          <Link
            to={`/handlowy/leady/${offer.leadId}`}
            className="font-semibold underline underline-offset-2"
          >
            Oznacz szansę jako wygraną →
          </Link>
        </div>
      )}

      {offer.status === "sent" && offer.acceptBlocker && !leadTrashed && !(offer.leadId && onWin) && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
          data-testid="oferta-accept-blocker"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{offer.acceptBlocker}</span>
          {offer.leadId && canSeeLeads && (
            <Link
              to={`/handlowy/leady/${offer.leadId}`}
              className="font-semibold underline underline-offset-2"
            >
              Otwórz szansę →
            </Link>
          )}
        </div>
      )}

      {/* O1: zastąpiona wersja — wyraźnie, z drogą do aktualnej. Akceptacji tu nie
          ma (backend 409 OFFER_SUPERSEDED), a link klienta do tej wersji pokazuje
          komunikat o zastąpieniu zamiast starych kwot. */}
      {superseded && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border border-slate-300 bg-slate-50 p-3 text-sm text-slate-800 dark:border-slate-600 dark:bg-slate-900/40 dark:text-slate-200"
          data-testid="oferta-superseded"
        >
          <CopyPlus className="h-4 w-4 shrink-0" />
          <span>
            Ta wersja została zastąpiona
            {offer.supersededBy
              ? ` wersją ${versionOfNumber(offer.supersededBy.number)} (${offer.supersededBy.number})`
              : " nowszą wersją"}
            , wysłaną do klienta. Nie da się jej zaakceptować ani udostępnić — klient z dawnym linkiem zobaczy informację o nowszej wersji.
          </span>
          {offer.supersededBy && (
            <Button
              size="sm"
              variant="outline"
              className="max-md:h-11"
              disabled={busy}
              data-testid="oferta-open-current"
              onClick={() => run(() => openOffer(offer.supersededBy!.id))}
            >
              Otwórz wersję {versionOfNumber(offer.supersededBy.number)} →
            </Button>
          )}
        </div>
      )}

      {/* R3: szkic/aneks obok zaakceptowanej wersji — da się wysłać jako korektę, nie zaakceptować. */}
      {offer.familyAccepted && offer.status !== "accepted" && offer.status !== "rejected" && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border border-sky-300 bg-sky-50 p-3 text-sm text-sky-900 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-200"
          data-testid="oferta-family-accepted"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            W tej rodzinie zaakceptowano już wersję {versionOfNumber(offer.familyAccepted.number)} (
            {offer.familyAccepted.number}). Tę wersję można wysłać klientowi jako korektę dokumentu, ale nie da
            się jej zaakceptować — zlecenie jest już przy zaakceptowanej.
          </span>
          <Button
            size="sm"
            variant="outline"
            className="max-md:h-11"
            disabled={busy}
            data-testid="oferta-open-accepted"
            onClick={() => run(() => openOffer(offer.familyAccepted!.id))}
          >
            Otwórz wersję {versionOfNumber(offer.familyAccepted.number)} →
          </Button>
        </div>
      )}

      {leadTrashed && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
          data-testid="oferta-lead-trashed"
        >
          <Lock className="h-4 w-4 shrink-0" />
          <span>
            Szansa tej oferty jest w koszu — oferta jest tylko do odczytu. Przywróć szansę, żeby ją
            zmieniać, wysyłać albo akceptować
            {offer.status === "draft" && editable && !salesLocked ? " — albo odepnij od niej ten szkic" : ""}.
          </span>
          {/* R5: szkic przypięty do szansy z kosza da się odpiąć (backend przepuszcza samo `leadId: null`). */}
          {offer.status === "draft" && editable && !salesLocked && (
            <Button
              size="sm"
              variant="outline"
              className="max-md:h-11"
              disabled={busy}
              data-testid="oferta-unlink-trashed-lead"
              onClick={() =>
                run(async () => {
                  await offersApi.update(offer.id, { leadId: null });
                  setTrashSeen(false);
                  await openOffer(offer.id);
                })
              }
            >
              Odepnij od szansy
            </Button>
          )}
        </div>
      )}

      {frozen && !superseded && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Oferta jest zamknięta — to, co dostał klient, musi dać się odtworzyć.
            Żeby coś zmienić, utwórz nową wersję.
          </span>
        </div>
      )}

      {/* --- Nagłówek: dwie sekcje, bo to dwie różne rozmowy — z kim i o czym
              robimy ofertę, oraz jakim dokumentem to obsługujemy --- */}
      <Card>
        <CardContent className="space-y-2 p-3">
        <Section
          id="of-client"
          icon={Building2}
          title="Klient i obiekt"
          summary={clientSummary}
          open={openHead.client}
          onToggle={() => setOpenHead((p) => ({ ...p, client: !p.client }))}
        >
        <AutoCollapse onLeave={() => setOpenHead((p) => ({ ...p, client: false }))}>
        <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Kontrahent" htmlFor="of-contractor">
            <ContractorPicker
              id="of-contractor"
              label=""
              inputClassName="h-8"
              value={form.clientName}
              disabled={!canEdit}
              onChange={(v) => setForm((p) => ({ ...p, clientName: v }))}
              onSelect={(c) =>
                save({
                  clientName: c.name,
                  clientNip: c.nip ?? "",
                  contractorId: c.id,
                })
              }
            />
          </Field>

          <Field label="Obiekt" htmlFor="of-site">
            <Input
              id="of-site"
              className="h-8"
              value={form.site}
              disabled={!canEdit}
              onChange={(e) => setForm((p) => ({ ...p, site: e.target.value }))}
              onBlur={() => form.site !== offer.site && save({ site: form.site })}
            />
          </Field>

          <Field label="Adres" htmlFor="of-address">
            <Input
              id="of-address"
              className="h-8"
              value={form.address}
              disabled={!canEdit}
              onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
              onBlur={() => form.address !== offer.address && save({ address: form.address })}
            />
          </Field>

          {/* Szansa sprzedaży — pole widoczne tylko dla kogoś, kto lejek widzi;
              bez uprawnienia picker odpytywałby /leads na 403. */}
          {canSeeLeads && !leadLocked && (
            <Field label="Szansa" htmlFor="of-lead">
              <LeadPicker
                inputId="of-lead"
                includeClosed
                disabled={!canEdit}
                value={
                  form.leadId
                    ? { id: form.leadId, title: offer.leadTitle || `Szansa #${form.leadId}` }
                    : null
                }
                onPick={(picked) => save({ leadId: picked.id })}
                onClear={() => save({ leadId: null })}
              />
            </Field>
          )}

        </div>
        </AutoCollapse>
        </Section>

        <Section
          id="of-doc"
          icon={FileText}
          title="Dokument"
          summary={docSummary}
          open={openHead.doc}
          onToggle={() => setOpenHead((p) => ({ ...p, doc: !p.doc }))}
        >
        <AutoCollapse onLeave={() => setOpenHead((p) => ({ ...p, doc: false }))}>
        <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Data oferty" htmlFor="of-date">
            <Input
              id="of-date"
              type="date"
              className="h-8"
              value={form.date}
              disabled={!canEdit}
              onChange={(e) => save({ date: e.target.value })}
            />
          </Field>

          <Field label="Ważna do" htmlFor="of-valid">
            <Input
              id="of-valid"
              type="date"
              className="h-8"
              value={form.validUntil}
              disabled={!canEdit}
              onChange={(e) => save({ validUntil: e.target.value })}
            />
          </Field>

          <Field label="Zakres" htmlFor="of-kind">
            <select
              id="of-kind"
              className={selectClass}
              value={form.kind}
              disabled={!canEdit}
              onChange={(e) => save({ kind: e.target.value as OfferKind })}
            >
              {(Object.keys(OFFER_KIND_LABEL) as OfferKind[]).map((k) => (
                <option key={k} value={k}>
                  {OFFER_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Handlowiec" htmlFor="of-sales">
            <select
              id="of-sales"
              className={selectClass}
              value={form.salespersonId ?? ""}
              // Oferta z szansy w module handlowym: handlowca wymusza serwer (handlowiec
              // szansy) — lista wszystkich handlowców tylko myliła (QA D15).
              disabled={!canEdit || salesLocked}
              onChange={(e) =>
                save({ salespersonId: e.target.value ? Number(e.target.value) : null })
              }
              {...(salesLocked ? tip("Handlowiec oferty = handlowiec szansy") : {})}
            >
              <option value="">— brak —</option>
              {(salesLocked ? salespeople.filter((x) => x.id === form.salespersonId) : salespeople).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.firstName} {s.lastName}
                </option>
              ))}
            </select>
          </Field>

          <Field
            label="Spółka"
            htmlFor="of-company"
            hint="Z niej wydruk bierze NIP, KRS i adres do stopki"
          >
            <select
              id="of-company"
              className={selectClass}
              value={form.companyId ?? ""}
              disabled={!canEdit}
              onChange={(e) =>
                save({ companyId: e.target.value ? Number(e.target.value) : null })
              }
            >
              <option value="">— brak —</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>

          <Field
            label="Czas kontraktu"
            htmlFor="of-contract-months"
            hint="Ile miesięcy klient ma zostać. Na tym okresie liczą się marża, zysk i prowizja; puste = długość dzierżawy, a bez niej 12 mies."
          >
            <DecimalInput
              id="of-contract-months"
              placeholder="mies."
              wrapperClassName="w-full"
              className="h-8"
              value={form.contractMonths}
              integer="Liczba pełnych miesięcy"
              min={1}
              max={120}
              empty="null"
              disabled={!canEdit}
              onCommit={(v) => saveNumber({ contractMonths: v })}
            />
          </Field>

          <Field label="Rabat (%)" htmlFor="of-discount">
            <DecimalInput
              id="of-discount"
              wrapperClassName="w-full"
              className="h-8"
              value={form.discountPct}
              min={0}
              max={100}
              empty={0}
              disabled={!canEdit}
              onCommit={(v) => saveNumber({ discountPct: v ?? 0 })}
            />
          </Field>
        </div>
        </AutoCollapse>
        </Section>
        </CardContent>
      </Card>

      {/* --- Pasek dodawania sekcji --- */}
      {canEdit && (
        <div className="flex flex-wrap gap-2 max-md:[&>button]:h-11">
          {OFFER_QUICK_CATEGORIES.map((cat) => (
            <Button key={cat} variant="outline" size="sm" onClick={() => setAddCategory(cat)}>
              <span
                className={cn("mr-1.5 h-2 w-2 rounded-full", OFFER_CATEGORY_UI[cat].bar)}
                aria-hidden
              />
              {OFFER_CATEGORY_META[cat].label}
            </Button>
          ))}
          <Button variant="outline" size="sm" onClick={() => setAddCategory("inne")}>
            + Pusta sekcja
          </Button>
        </div>
      )}

      {/* --- Sekcje --- */}
      {sections.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center text-muted-foreground">
            Oferta jest pusta. Zacznij od przycisku „+ CCTV" albo „+ SSWiN” —
            pakiet doda od razu sprzęt i robociznę.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {sections.map((section) => (
            <OfferSectionCard
              key={section.id}
              section={section}
              items={items.filter((i) => i.sectionId === section.id)}
              editable={canEdit}
              showCosts={showCosts}
              minMarginPct={minMarginPct}
              warehouseItems={warehouseItems}
              services={services}
              stockByItem={stockByItem}
              paramLabels={paramLabelsFor(section.packageId)}
              onUpdateSection={async (patch) => {
                const res = await offersApi.updateSection(offer.id, section.id, patch);
                if (res.data) onChange(res.data);
              }}
              onReexpand={async (params) => {
                const res = await offersApi.reexpandSection(offer.id, section.id, params);
                if (res.data) onChange(res.data);
                setNotice(res.warnings?.length ? res.warnings : null);
              }}
              onRemoveSection={async () => {
                const res = await offersApi.removeSection(offer.id, section.id);
                if (res.data) onChange(res.data);
              }}
              onSaveAsPackage={!libraryEditable ? undefined : async () => {
                const name = window.prompt("Nazwa pakietu:", section.title);
                if (!name) return;
                await offersApi.saveSectionAsPackage(offer.id, section.id, { name });
                await onReloadPackages();
                window.alert(`Zapisano pakiet „${name}”.`);
              }}
              onAddItem={async (picked) => {
                // Cykl: towar jest zawsze jednorazowy; usługa i pozycja wpisana ręcznie
                // w sekcji abonamentowej (Abonament / OFI / GI) albo usługa z „abonament”
                // w nazwie — miesięczna (QA W1). Zmienia się jednym kliknięciem w wierszu.
                const monthly = picked.source !== "warehouse" && defaultMonthly(section.category, picked.name);
                const res = await offersApi.addItem(offer.id, {
                  sectionId: section.id,
                  source: picked.source,
                  warehouseItemId: picked.warehouseItemId ?? null,
                  serviceId: picked.serviceId ?? null,
                  ...(picked.source === "manual" ? { name: picked.name, unit: picked.unit, unitPrice: 0 } : {}),
                  kind: picked.source === "warehouse" ? "material" : monthly ? "subscription" : "labour",
                  billing: monthly ? "monthly" : "one_time",
                  qty: 1,
                });
                if (res.data) onChange(res.data);
              }}
              itemErrors={itemErrors}
              onUpdateItem={async (itemId, patch) => {
                try {
                  const res = await offersApi.updateItem(offer.id, itemId, patch);
                  if (res.data) onChange(res.data);
                } catch (err) {
                  if (apiErrorCode(err) === "LEAD_IN_TRASH") setTrashSeen(true);
                  throw err;
                }
                setItemErrors((p) => {
                  if (!(itemId in p)) return p;
                  const next = { ...p };
                  delete next[itemId];
                  return next;
                });
              }}
              onRemoveItem={async (itemId) => {
                const res = await offersApi.removeItem(offer.id, itemId);
                if (res.data) onChange(res.data);
              }}
            />
          ))}
        </div>
      )}

      {/* --- Dzierżawa --- */}
      <Card>
        <CardContent className="p-3">
          <Section
            id="of-lease"
            icon={Wallet}
            title="Dzierżawa sprzętu"
            summary={leaseSummary}
            open={openHead.lease}
            onToggle={() => setOpenHead((p) => ({ ...p, lease: !p.lease }))}
          >
          <AutoCollapse onLeave={() => setOpenHead((p) => ({ ...p, lease: false }))}>
          <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Okres" htmlFor="of-lease-mode">
              <select
                id="of-lease-mode"
                className={selectClass}
                value={form.leaseMode}
                disabled={!canEdit || !hasEquipment}
onChange={(e) => {
                  const mode = e.target.value as OfferLeaseMode;
                  // Włączenie dzierżawy bez stawki nic by nie policzyło, więc
                  // od razu podpowiadamy domyślny procent z ustawień firmy.
                  const patch: Partial<typeof form> = { leaseMode: mode };
                  if (mode !== "none" && !(form.leaseAnnualRate && form.leaseAnnualRate > 0)) {
                    patch.leaseAnnualRate = defaultLeaseRate;
                  }
                  save(patch);
                }}
              >
                {(Object.keys(LEASE_MODE_LABEL) as OfferLeaseMode[]).map((m) => (
                  <option key={m} value={m}>
                    {LEASE_MODE_LABEL[m]}
                  </option>
                ))}
              </select>
            </Field>

            {form.leaseMode === "custom" && (
              <Field label="Miesięcy" htmlFor="of-lease-months">
                <DecimalInput
                  id="of-lease-months"
                  wrapperClassName="w-full"
                  className="h-9"
                  value={form.leaseMonths}
                  integer="Liczba pełnych miesięcy"
                  min={1}
                  max={120}
                  empty="null"
                  disabled={!canEdit}
                  onCommit={(v) => saveNumber({ leaseMonths: v })}
                />
              </Field>
            )}

            <Field label="Procent roczny" htmlFor="of-lease-rate">
              <DecimalInput
                id="of-lease-rate"
                wrapperClassName="w-full"
                className="h-9"
                value={form.leaseAnnualRate}
                min={0}
                empty="null"
                disabled={!canEdit || form.leaseMode === "none"}
                onCommit={(v) => saveNumber({ leaseAnnualRate: v })}
              />
            </Field>

            <Field label="Podstawa">
              <span className="flex h-8 items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-primary"
                  checked={form.leaseIncludeLabour}
                  disabled={!canEdit || form.leaseMode === "none"}
                  onChange={(e) => save({ leaseIncludeLabour: e.target.checked })}
                />
                Z robocizną
              </span>
            </Field>
          </div>

          {leaseActive && (
            <p className="rounded-md bg-muted/40 px-2.5 py-1.5 text-xs">
              Podstawa <strong className="tabular-nums">{fmtPln(totals.leaseBase)}</strong> ×{" "}
              {fmtPct(offer.leaseAnnualRate)} rocznie ÷ 12 ={" "}
              <strong className="tabular-nums">{fmtPln(totals.leaseMonthly)}</strong> / mies.
              {offer.leaseMonthsEffective ? ` przez ${offer.leaseMonthsEffective} mies.` : ""}
            </p>
          )}
          </AutoCollapse>
          </Section>
        </CardContent>
      </Card>

      {/* --- Uwagi --- */}
      <Card>
        <CardContent className="p-3">
          <Section
            id="of-notes-sec"
            icon={StickyNote}
            title="Uwagi wewnętrzne"
            summary={form.notes.trim() ? form.notes.trim().slice(0, 80) : "brak — nie widzi ich klient"}
            open={openHead.notes}
            onToggle={() => setOpenHead((p) => ({ ...p, notes: !p.notes }))}
          >
          <Textarea
            id="of-notes"
            rows={3}
            value={form.notes}
            disabled={!canEdit}
            onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
            onBlur={() => form.notes !== (offer.notes ?? "") && save({ notes: form.notes })}
          />
          </Section>
        </CardContent>
      </Card>

      {/* --- Uwagi dla klienta --- drukowane na ofercie nad opisami. */}
      <Card>
        <CardContent className="p-3">
          <Section
            id="of-client-notes-sec"
            icon={StickyNote}
            title="Uwagi dla klienta"
            summary={form.clientNotes.trim() ? form.clientNotes.trim().slice(0, 80) : "brak — widoczne na ofercie"}
            open={openHead.clientNotes}
            onToggle={() => setOpenHead((p) => ({ ...p, clientNotes: !p.clientNotes }))}
          >
            <Textarea
              id="of-client-notes"
              rows={5}
              className="font-mono text-sm"
              aria-label="Uwagi dla klienta"
              placeholder="Widoczne na ofercie. Proste formatowanie: **pogrubienie**, *kursywa*, - lista, 1. lista numerowana, ## nagłówek"
              value={form.clientNotes}
              disabled={!canEdit}
              onChange={(e) => setForm((p) => ({ ...p, clientNotes: e.target.value }))}
              onBlur={() =>
                form.clientNotes !== (offer.clientNotes ?? "") && save({ clientNotes: form.clientNotes })
              }
            />
            {form.clientNotes.trim() && (
              <div className="mt-2 rounded-md border bg-muted/30 p-2">
                <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  Podgląd na ofercie
                </div>
                <MdPreview body={form.clientNotes} />
              </div>
            )}
          </Section>
        </CardContent>
      </Card>

      {/* --- Opisy ---
          Stoją POD uwagami, bo tak samo drukują się na ofercie: kolejność na
          ekranie ma odpowiadać kolejności na papierze, inaczej przestawianie
          bloków strzałkami byłoby zgadywanką. Treść jest KOPIĄ wzorca — poprawka
          w bibliotece nie zmieni dokumentu, który klient już dostał. */}
      <Card>
        <CardContent className="p-3">
          <Section
            id="of-texts-sec"
            icon={AlignLeft}
            title="Opisy na ofercie"
            summary={
              textBlocks.length
                ? `${textBlocks.length} ${textBlocks.length === 1 ? "blok" : "bloki"}`
                : "brak"
            }
            open={openHead.texts}
            onToggle={() => setOpenHead((p) => ({ ...p, texts: !p.texts }))}
          >
            {pendingCustomText && unsaved && (
              <TextBlockRow
                block={{ id: 0, offerId: 0, textId: null, title: "", body: "", position: 0, createdAt: "", updatedAt: "" }}
                canEdit={canEdit}
                isFirst
                isLast
                onPatch={async (patch) => {
                  if (!(patch.title ?? "").trim() && !(patch.body ?? "").trim()) return;
                  const res = await offersApi.addTextBlock(await oid(), patch);
                  setPendingCustomText(false);
                  if (res.data) onChange(res.data);
                }}
                onMove={() => undefined}
                onRemove={() => setPendingCustomText(false)}
              />
            )}
            {textBlocks.length === 0 ? (
              !(pendingCustomText && unsaved) && (
              <p className="text-xs text-muted-foreground">
                Powtarzalne teksty handlowe — warunki gwarancji, zakres wsparcia,
                warunki płatności. Wydrukują się na dole oferty, pod uwagami.
              </p>
              )
            ) : (
              <div className="space-y-2">
                {textBlocks.map((block, i) => (
                  <TextBlockRow
                    key={block.id}
                    block={block}
                    canEdit={canEdit}
                    isFirst={i === 0}
                    isLast={i === textBlocks.length - 1}
                    onPatch={(patch) => patchTextBlock(block.id, patch)}
                    onMove={(dir) => moveTextBlock(i, dir)}
                    onRemove={() => removeTextBlock(block)}
                  />
                ))}
              </div>
            )}

            {canEdit && (
              <div className="flex flex-wrap items-center gap-2 max-md:[&>button]:h-11">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setAddTextOpen(true)}
                >
                  <Plus className="mr-1 h-4 w-4" /> Dodaj opis
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    unsaved
                      ? setPendingCustomText(true)
                      : run(async () => {
                          const res = await offersApi.addTextBlock(await oid(), {});
                          if (res.data) onChange(res.data);
                        })
                  }
                  {...tip("Pusty blok do napisania na miejscu — tylko na tej ofercie, bez zapisu do biblioteki")}
                >
                  <Plus className="mr-1 h-4 w-4" /> Własny opis
                </Button>
              </div>
            )}
          </Section>
        </CardContent>
      </Card>

      {/* --- Lepkie podsumowanie ---
          `sticky`, nie `fixed`: pasek ma trzymać się KOLUMNY TREŚCI. Pozycja
          `fixed inset-x-0` rozciągałaby go na całe okno i wsuwała lewą część
          pod sidebar, którego szerokość zależy jeszcze od zwinięcia. */}
      <div className="sticky bottom-0 z-10 -mx-3 border-t bg-background/95 backdrop-blur lg:-mx-4">
        {/*
          Podsumowanie rozdzielone na DWIE STRONY UMOWY, bo to dwie różne
          rozmowy: po lewej wszystko, co widzi i płaci klient, po prawej to,
          co firma wykłada i na tym zarabia. Wcześniej kwoty klienta i marża
          leżały w jednym rzędzie i przy szybkim spojrzeniu łatwo było wziąć
          koszt własny za pozycję oferty.
        */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-3 py-2 lg:px-4">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Zleceniodawca — płaci
            </div>
            <div className="flex flex-wrap items-start gap-x-5 gap-y-1">
              <Sum label="Do zapłaty jednorazowo" value={fmtPln(totals.oneTimePayable)} strong />
              {leaseActive && (
                <>
                  <Sum
                    label="Sprzęt w dzierżawie"
                    value={fmtPln(totals.equipmentValue)}
                    hint="informacyjnie — poza kwotą"
                  />
                  {/* Kwoty PO rabacie — te same, które idą na wydruk, żeby wiersze
                      sumowały się do „Razem miesięcznie". */}
                  <Sum label="Dzierżawa / mies." value={fmtPln(totals.leaseMonthlyNet)} />
                </>
              )}
              {totals.monthlyPrice > 0 && (
                <Sum label="Abonament / mies." value={fmtPln(totals.monthlyPriceNet)} />
              )}
              <Sum label="Razem miesięcznie" value={fmtPln(totals.monthlyTotal)} strong />
              {/* WARTOŚĆ KONTRAKTU: jednorazowe + wszystko, co spłynie przez
                  przewidywany czas trwania. Dopiero ta liczba mówi, ile warta
                  jest oferta z abonamentem — sama rata niczego nie porządkuje. */}
              <Sum
                label={`Wartość kontraktu (${totals.marginHorizonMonths} mies.)`}
                value={fmtPln(totals.horizonRevenue)}
                strong
                hint={horizonHint}
              />
              {totals.optionsOneTime > 0 && (
                <Sum
                  label="Opcje jednorazowo"
                  value={fmtPln(totals.optionsOneTime)}
                  hint="poza kwotą"
                />
              )}
              {totals.optionsMonthly > 0 && (
                <Sum
                  label="Opcje / mies."
                  value={fmtPln(totals.optionsMonthly)}
                  hint="poza kwotą"
                />
              )}
            </div>
          </div>

          {showCosts && (
            /* Tło zamiast pionowej kreski: pasek zawija się na wąskich ekranach,
               a wtedy `border-l` czytałoby się jak przypadkowe wcięcie. Blok
               z własnym tłem wygląda tak samo celowo w obu układach — i od razu
               mówi „to nie idzie do klienta".

               TRZY BLOKI, NIE JEDEN: „wykłada i zarabia" mieszało pieniądze
               wydane z zarobionymi, a zysk firmy z zarobkiem handlowca. Przy
               prowizji od przychodu to trzy różne kwoty i tak samo trzy różne
               decyzje: czy stać nas na wdrożenie, ile z tego zostaje firmie
               i ile kosztuje sprzedaż. */
            <div className="flex flex-wrap items-start gap-x-5 gap-y-2 rounded-md bg-muted/50 px-2.5 py-1">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Zleceniobiorca — koszt
                </div>
                <div className="flex flex-wrap items-start gap-x-5 gap-y-1">
                  <Sum
                    label="Wdrożenie"
                    value={fmtPlnOrDash(totals.oneTimeCost)}
                    note={partialNote}
                    hint={
                      totals.oneTimeCost === null || totals.oneTimeCost === undefined
                        ? "brak ceny zakupu na pozycjach"
                        : `sprzęt ${fmtPlnOrDash(totals.oneTimeCostMaterial)} · robocizna ${fmtPlnOrDash(
                            totals.oneTimeCostLabour
                          )}${partialHint ? ` — ${partialHint}` : ""}`
                    }
                  />
                  {totals.monthlyCost !== null &&
                    totals.monthlyCost !== undefined &&
                    totals.monthlyCost > 0 && (
                      <Sum
                        label="Koszt / mies."
                        value={fmtPln(totals.monthlyCost)}
                        hint="abonamenty, łącza, interwencje"
                      />
                    )}
                  <Sum
                    label={`Razem (${totals.marginHorizonMonths} mies.)`}
                    value={fmtPlnOrDash(totals.horizonCost)}
                    hint="wdrożenie + koszty miesięczne w całym okresie"
                  />
                </div>
              </div>

              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Zleceniobiorca — zysk
                </div>
                <div className="flex flex-wrap items-start gap-x-5 gap-y-1">
                  <Sum
                    label="Zysk firmy"
                    value={fmtPlnOrDash(totals.companyProfit)}
                    strong
                    hint={
                      totals.companyProfit === null || totals.companyProfit === undefined
                        ? "żadna pozycja nie ma kosztu"
                        : partialHint
                          ? partialHint
                          : totals.salesCommission
                          ? `zysk ${fmtPln(totals.margin?.amount ?? 0)} − prowizja ${fmtPln(
                              totals.salesCommission
                            )} (${fmtPct(totals.salesCommissionPct)} od zysku)`
                          : `przez ${totals.marginHorizonMonths} mies., bez prowizji handlowca`
                    }
                  />
                  {totals.companyProfit !== null && totals.companyProfit !== undefined && (
                    <Sum
                      label="Zysk / mies."
                      value={fmtPln(totals.companyProfit / (totals.marginHorizonMonths || 1))}
                      hint={`średnio przez ${totals.marginHorizonMonths} mies. — ${horizonHint}`}
                    />
                  )}
                  {totals.margin !== undefined && (
                    <Sum
                      label={`Marża (${totals.marginHorizonMonths} mies.)`}
                      value={totals.margin ? fmtPct(totals.margin.marginPct) : "—"}
                      danger={!!totals.belowMinMargin}
                      note={marginNote}
                      hint={
                        [
                          totals.companyProfitPct !== null && totals.companyProfitPct !== undefined
                            ? `po prowizji ${fmtPct(totals.companyProfitPct)}`
                            : items.length === 0
                              ? "oferta nie ma jeszcze pozycji"
                              : !totals.margin
                                ? "żadna pozycja nie ma kosztu"
                                : null,
                          partialHint ?? null,
                        ]
                          .filter(Boolean)
                          .join(" — ") || undefined
                      }
                    />
                  )}
                </div>
              </div>

              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Handlowiec — zysk
                </div>
                <div className="flex flex-wrap items-start gap-x-5 gap-y-1">
                  <Sum
                    label={
                      totals.salesCommissionPct
                        ? `Prowizja ${fmtPct(totals.salesCommissionPct)}`
                        : "Prowizja"
                    }
                    value={fmtPlnOrDash(totals.salesCommission)}
                    note={
                      missingCost && totals.salesCommission !== null && totals.salesCommission !== undefined
                        ? "z niepełnych danych"
                        : undefined
                    }
                    hint={
                      missingCost && totals.salesCommission !== null && totals.salesCommission !== undefined
                        ? `${fmtPct(totals.salesCommissionPct)} od zysku ${fmtPln(totals.margin?.amount ?? 0)} — ${partialHint}`
                        : !offer.salespersonId
                        ? "oferta nie ma przypisanego handlowca"
                        : !totals.salesCommissionPct
                          ? "handlowiec nie ma stawki prowizji w kartotece"
                          : totals.salesCommission === null || totals.salesCommission === undefined
                            ? "bez znanego kosztu nie da się policzyć zysku, więc i prowizji"
                            : `${fmtPct(totals.salesCommissionPct)} od zysku ${fmtPln(
                                totals.margin?.amount ?? 0
                              )} przez ${totals.marginHorizonMonths} mies.`
                    }
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {addCategory && (
        <AddPackageDialog
          open
          category={addCategory}
          packages={packages}
          libraryEditable={libraryEditable}
          onClose={() => setAddCategory(null)}
          onAdd={async (packageId, params) => {
            const res = await offersApi.addSection(await oid(), {
              packageId,
              params,
              category: addCategory,
              // Pusta sekcja nosi nazwę kategorii, nie „Nowa sekcja” (QA D14).
              ...(packageId == null && addCategory !== "inne"
                ? { title: OFFER_CATEGORY_META[addCategory].label }
                : {}),
            });
            if (res.data) onChange(res.data);
            setNotice(res.warnings?.length ? res.warnings : null);
          }}
        />
      )}

      {confirm.dialog}

      <AddTextDialog
        open={addTextOpen}
        texts={texts}
        onClose={() => setAddTextOpen(false)}
        onAdd={async (textIds) => {
          // Po kolei, nie równolegle: bloki mają stanąć na ofercie w tej samej
          // kolejności, w której zostały zaznaczone.
          for (const textId of textIds) {
            const res = await offersApi.addTextBlock(await oid(), { textId });
            if (res.data) onChange(res.data);
          }
        }}
      />

      <RepriceDialog
        open={repriceOpen}
        offerId={offer.id}
        showCosts={showCosts}
        onClose={() => setRepriceOpen(false)}
        onApply={async (itemIds) => {
          // Bez `run`: błąd ma zostać w modalu (obok listy, którą użytkownik
          // właśnie ogląda), a nie wyskoczyć alertem po zamknięciu.
          const res = await offersApi.reprice(offer.id, itemIds);
          if (res.data) onChange(res.data);
        }}
      />

      <ContextMenu
        open={shareMenu !== null}
        x={shareMenu?.x ?? 0}
        y={shareMenu?.y ?? 0}
        items={shareItems}
        onClose={closeShare}
        header="Udostępnij ofertę"
        headerIcon={Share2}
        subheader={offer.number}
        // Domyślne 18rem ucina „Podgląd dla klienta" i „Drukuj wewnętrznie",
        // bo etykieta dzieli wiersz z podpowiedzią po prawej.
        className="max-w-[26rem]"
      />

      <OfferPreviewDialog
        open={previewOpen}
        detail={detail}
        company={company}
        onClose={() => setPreviewOpen(false)}
        onPrint={printClient}
      />
    </div>
  );
}

/**
 * Jeden blok opisu na ofercie.
 *
 * WŁASNY STAN NA WIERSZ, inicjowany z propsa i przypięty do `key={block.id}` —
 * z tego samego powodu, dla którego formularz nagłówka synchronizuje się tylko
 * przy zmianie dokumentu. Każda mutacja gdziekolwiek na ofercie (ilość pozycji,
 * cena, przestawienie bloku) wraca całym `OfferDetail` i przerysowuje ten wiersz;
 * gdyby pola czytały wprost z propsa, tekst pisany w tle znikałby w połowie zdania.
 * Zapis idzie na blur i TYLKO gdy wartość różni się od serwerowej, a nieudany
 * zapis cofa pole do tego, co naprawdę stoi w bazie.
 *
 * RESYNCHRONIZACJA PO ZAPISIE. Backend trimuje `body`, więc po treści zakończonej
 * enterem lokalny stan („abc\n") na zawsze różnił się od serwerowego („abc") i
 * KAŻDY kolejny blur wysyłał PUT — na ofercie wysłanej z innej karty kończyło
 * się to alertem 409 „za nic". Dlatego gdy prop się zmieni, a pole NIE ma
 * fokusu, przejmujemy wartość z serwera; pole z fokusem zostaje w spokoju, bo
 * tam ktoś właśnie pisze.
 */
function TextBlockRow({
  block,
  canEdit,
  isFirst,
  isLast,
  onPatch,
  onMove,
  onRemove,
}: {
  block: OfferTextBlock;
  canEdit: boolean;
  isFirst: boolean;
  isLast: boolean;
  onPatch: (patch: { title?: string; body?: string }) => Promise<void>;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}) {
  const [title, setTitle] = useState(block.title);
  const [body, setBody] = useState(block.body);
  /*
   * Resynchronizacja bez efektu (lint `set-state-in-effect`, domknięcie 2026-11-28): wzorzec
   * „dostosuj stan przy zmianie propa” w trakcie renderu. Pamiętamy ostatnio widzianą wartość
   * z serwera; gdy się zmieni, a pole nie ma fokusu (stan z onFocus/onBlur zamiast
   * `document.activeElement`), przejmujemy ją. Ta sama semantyka co dawny efekt: zmiana z
   * serwera przy polu z fokusem jest „zobaczona” i nie nadpisze później tego, co ktoś pisze.
   */
  const [seenTitle, setSeenTitle] = useState(block.title);
  const [seenBody, setSeenBody] = useState(block.body);
  const [titleFocused, setTitleFocused] = useState(false);
  const [bodyFocused, setBodyFocused] = useState(false);
  if (block.title !== seenTitle) {
    setSeenTitle(block.title);
    if (!titleFocused) setTitle(block.title);
  }
  if (block.body !== seenBody) {
    setSeenBody(block.body);
    if (!bodyFocused) setBody(block.body);
  }

  const flush = async (patch: { title?: string; body?: string }) => {
    try {
      await onPatch(patch);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Nie udało się zapisać opisu");
      setTitle(block.title);
      setBody(block.body);
    }
  };

  return (
    <div className="space-y-1.5 rounded-md border p-2">
      <div className="flex items-center gap-1.5">
        <Input
          className="h-8 text-sm font-medium"
          placeholder="Nagłówek na wydruku (opcjonalny)"
          aria-label="Nagłówek opisu"
          value={title}
          disabled={!canEdit}
          onChange={(e) => setTitle(e.target.value)}
          onFocus={() => setTitleFocused(true)}
          onBlur={() => {
            setTitleFocused(false);
            if (title !== block.title) void flush({ title });
          }}
        />
        {canEdit && (
          <div className="flex shrink-0 items-center">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 text-muted-foreground"
              disabled={isFirst}
              onClick={() => onMove(-1)}
              {...tip("Wyżej — kolejność bloków jest ta sama na wydruku")}
            >
              <ChevronUp className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 text-muted-foreground"
              disabled={isLast}
              onClick={() => onMove(1)}
              {...tip("Niżej")}
            >
              <ChevronDown className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
              onClick={onRemove}
              {...tip("Usuń opis z tej oferty — wzorzec w bibliotece zostaje")}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
      <Textarea
        rows={6}
        className="font-mono text-sm"
        aria-label="Treść opisu"
        placeholder="Treść w prostym markdownie: ## nagłówek, - lista, **pogrubienie**"
        value={body}
        disabled={!canEdit}
        onChange={(e) => setBody(e.target.value)}
        onFocus={() => setBodyFocused(true)}
        onBlur={() => {
          setBodyFocused(false);
          if (body !== block.body) void flush({ body });
        }}
      />
    </div>
  );
}

/**
 * Pole z etykietą OBOK, nie nad — nagłówek oferty to dziewięć pól, które
 * ustawia się raz. Etykieta nad polem kosztowała 24 px na wiersz, czyli tyle,
 * ile sama treść; w układzie „etykieta : pole" cała sekcja klienta mieści się
 * w jednym wierszu.
 */
function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className="flex min-w-0 items-center gap-2 text-xs"
      {...(hint ? tip(hint) : {})}
    >
      <span className="w-24 shrink-0 text-right text-muted-foreground">
        {label}
        {hint && <span className="ml-0.5 text-muted-foreground/60">ⓘ</span>}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}

/**
 * Zwija sekcję, gdy fokus wychodzi poza nią — „po edycji chowaj".
 *
 * Reagujemy na wyjście fokusu z CAŁEJ sekcji, nie na blur pojedynczego pola:
 * przechodzenie tabulatorem między „Kontrahent" a „Obiekt" ma zostawić sekcję
 * otwartą, a dopiero kliknięcie w pozycje oferty ją schować.
 */
function AutoCollapse({ onLeave, children }: { onLeave: () => void; children: ReactNode }) {
  const timer = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    []
  );
  return (
    <div
      onFocus={() => {
        if (timer.current) {
          window.clearTimeout(timer.current);
          timer.current = null;
        }
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        /*
         * Zwłoka jak w OfferItemPicker: zwinięcie sekcji skraca stronę o ~200 px,
         * a dzieje się to MIĘDZY mousedown a mouseup. Bez opóźnienia kliknięcie
         * w cokolwiek pod sekcją lądowało w pustce, bo cel zdążył uciec do góry.
         */
        timer.current = window.setTimeout(() => {
          // Pole z błędem (np. rabat „150”, kontrakt „1,5”) trzyma sekcję otwartą —
          // zwinięcie odmontowałoby pole razem z komunikatem i wpis zniknąłby
          // bez śladu, choć nic się nie zapisało.
          if (box.current?.querySelector('[aria-invalid="true"]')) return;
          onLeave();
        }, 150);
      }}
      ref={box}
    >
      {children}
    </div>
  );
}

function Sum({
  label,
  value,
  hint,
  note,
  strong = false,
  danger = false,
}: {
  label: string;
  value: string;
  hint?: string;
  /** Widoczny dopisek pod kwotą (np. „niepełna: 2 poz. bez kosztu”) — nie tylko w dymku. */
  note?: string;
  strong?: boolean;
  danger?: boolean;
}) {
  return (
    <div className="min-w-[7rem]" {...(hint ? tip(hint) : {})}>
      <div className="text-[11px] leading-tight text-muted-foreground">
        {label}
        {hint && <span className="ml-0.5 text-muted-foreground/60">ⓘ</span>}
      </div>
      <div
        className={cn(
          "tabular-nums leading-tight",
          strong ? "text-base font-semibold" : "text-sm font-medium",
          danger && "text-red-600"
        )}
      >
        {danger && <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />}
        {value}
      </div>
      {note && (
        <div className="text-[10px] leading-tight text-amber-700 dark:text-amber-400" data-testid="offer-sum-note">
          {note}
        </div>
      )}
    </div>
  );
}
