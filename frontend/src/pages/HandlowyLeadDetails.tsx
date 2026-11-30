/**
 * KARTA SZANSY (`/handlowy/leady/:id`) — układ z docs/KARTA-SZANSY-KONTRAKT.md (Paczka A).
 *
 * Strefy:
 * 1. `LeadHeader` — tytuł, klient · adres · opiekun, fakty (abonament / wdrożenie /
 *    zamknięcie), pasek etapu, JEDNA wypełniona akcja główna, „Zaplanuj”, „⋯”.
 *    Lepki od `md` (wzorzec kartoteki obiektu).
 * 2. `LeadNowPanel` (Paczka B) — „Teraz”: następny krok, braki do etapu, wszystkie
 *    ostrzeżenia. Jedyne miejsce na komunikaty o stanie szansy.
 * 3. Układ v2 (docs/KARTA-SZANSY-KONTRAKT.md „Układ v2”): obszar roboczy `LeadSideSections`
 *    (oferty szeroko na ofercie/negocjacjach, reszta w kolumnach zależnie od etapu), na końcu
 *    `LeadHistory` zwinięta do belki (stan w localStorage). Szybka notatka jest w „Teraz”.
 * Telefon (<768): nagłówek + „Teraz” na górze, reszta w 3 zakładkach (domyślna
 * zależy od etapu), przyklejony dolny pasek: zadzwoń · akcja główna · zaplanuj · „⋯”.
 *
 * Logika akcji (bramki etapów, arkusz wygranej, przegrana, okna) jest ta sama
 * co wcześniej — zmieniło się tylko, skąd się ją wywołuje:
 * — wygrana tylko przez arkusz „Wygrana — utwórz zlecenie” (`LeadWinSheet`);
 *   `?win=<offerId>` otwiera go od razu (wejście z edytora oferty);
 * — zmiana etapu przez `useLeadStageMove` (pasek etapu, „Przenieś do…”);
 * — aktywności to zwykłe wydarzenia kalendarza działu handlowego
 *   (`CalendarEventDialog` z `SALES_CALENDAR`).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  CalendarPlus,
  ClipboardList,
  FilePlus2,
  FileText,
  Handshake,
  Loader2,
  MapPin,
  MoreHorizontal,
  Pencil,
  Phone,
  RotateCcw,
  Trash2,
  Trophy,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ReadOnlyBanner } from "@/components/ReadOnlyBanner";
import { EmptyState } from "@/components/analytics";
import { CalendarEventDialog, type CalendarEventPrefill } from "@/components/CalendarEventDialog";
import { LeadDialog } from "@/components/sales/LeadDialog";
import { LeadLostDialog } from "@/components/sales/LeadLostDialog";
import { LeadMoveSheet } from "@/components/sales/LeadMoveSheet";
import { LeadWinSheet } from "@/components/sales/LeadWinSheet";
import { LeadHeader, LeadPrimaryButton, type LeadPrimaryAction, type LeadSecondaryAction } from "@/components/sales/LeadHeader";
import { LeadSideSections } from "@/components/sales/LeadSideSections";
import { LeadNowPanel } from "@/components/sales/LeadNowPanel";
import { LeadHistory, fetchLeadEvents, isLiveLeadEvent } from "@/components/sales/LeadHistory";
import { LeadExternalOfferDialog } from "@/components/sales/LeadExternalOffer";
import { SalesNoticeBar } from "@/components/sales/SalesNoticeBar";
import { useLeadStageMove } from "@/components/sales/useLeadStageMove";
import { usePerms } from "@/auth/permissions";
import { apiErrorBody, apiErrorCode, leadsApi, type LeadDetail, type LeadLostReason, type LeadStage } from "@/lib/api";
import { fmtTimestamp } from "@/lib/calendar-labels";
import { SALES_CALENDAR } from "@/lib/calendar-config";
import { LEAD_STAGE_META, isClosedStage } from "@/lib/sales-labels";
import { STAGE_INDEX } from "@/lib/leadReadiness";
import { cn } from "@/lib/utils";

/** Telefon = poniżej `md` (768). Tam karta ma zakładki i dolny pasek. */
const PHONE_QUERY = "(max-width: 767px)";

function useIsPhone(): boolean {
  const [phone, setPhone] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(PHONE_QUERY).matches : false
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(PHONE_QUERY);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

type PhoneTab = "activity" | "client" | "offers";

/**
 * Domknięcie 2026-11-28 (pkt 3): `GET /leads/:id` dla szansy w koszu zwraca 410 `LEAD_IN_TRASH`
 * z minimum (nazwa, kto/kiedy usunął) — tylko kontu, które ją widzi; reszta dostaje 404 jak dotąd.
 */
type LeadTrashInfo = { id: number; title: string; deletedAt: string | null; deletedBy: string | null };

function trashInfoOf(e: unknown): LeadTrashInfo | null {
  if (apiErrorCode(e) !== "LEAD_IN_TRASH") return null;
  const l = apiErrorBody(e)?.lead as Partial<LeadTrashInfo> | undefined;
  if (!l || typeof l.id !== "number") return null;
  return { id: l.id, title: typeof l.title === "string" ? l.title : "", deletedAt: l.deletedAt ?? null, deletedBy: l.deletedBy ?? null };
}

/** Domyślna zakładka telefonu: do wizji — aktywność, od oferty — oferty (makieta §3). */
const defaultPhoneTab = (stage: LeadStage): PhoneTab =>
  stage === "oferta" || stage === "negocjacje" || stage === "wygrany" ? "offers" : "activity";

export function HandlowyLeadDetails() {
  const { id } = useParams<{ id: string }>();
  const leadId = Number(id);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { canEdit, canView } = usePerms();
  const editable = canEdit("handlowy/leady");
  const canSeeOrders = canView("orders");
  const canSeeObjects = canView("objects");
  const canSeeContractors = canView("contractors");
  const isPhone = useIsPhone();

  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyStage, setBusyStage] = useState(false);
  /** Pkt 3: szansa w koszu — ekran „Ta szansa jest w koszu” zamiast „Nie znaleziono”. */
  const [trash, setTrash] = useState<LeadTrashInfo | null>(null);
  const [restoring, setRestoring] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [lostOpen, setLostOpen] = useState(false);
  /** Arkusz wygranej: `undefined` = zamknięty, `null` = bez wskazanej oferty. */
  const [winOffer, setWinOffer] = useState<number | null | undefined>(undefined);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [phoneTab, setPhoneTab] = useState<PhoneTab | null>(null);
  /** Paczka D: okno nowej oferty z V-Tools (jedno na stronę — z bloku Ofert, „Teraz” i „⋯”). */
  const [vtoolsOpen, setVtoolsOpen] = useState(false);

  // Dialog nowej aktywności („Zaplanuj”, „Umów wizję”, „Zaplanuj kontakt”).
  const [evOpen, setEvOpen] = useState(false);
  const [evPrefill, setEvPrefill] = useState<CalendarEventPrefill | null>(null);
  const [evNonce, setEvNonce] = useState(0);
  /** T11: potwierdzenie w „Teraz” po zaplanowaniu z akcji głównej („Umów wizję”, „Zaplanuj”). */
  const [nowNotice, setNowNotice] = useState<{ text: string; nonce: number } | null>(null);

  /*
   * Układ v2 (prowadzenie): czy przy szansie jest już wizja (umówiona albo zrobiona). Ten sam
   * bufor zapytania co „Teraz” i Historia (per obiekt `lead`) — bez dodatkowego żądania.
   */
  const [hasVisit, setHasVisit] = useState(false);
  /** Bugfixy po 1.26.2 (pkt 2): czy była już rozmowa (krok „Porozmawiaj z klientem” na etapie Nowy). */
  const [hasTalk, setHasTalk] = useState(false);
  useEffect(() => {
    if (!lead || (lead.stage !== "kontakt" && lead.stage !== "nowy")) return;
    let alive = true;
    void fetchLeadEvents(lead).then((list) => {
      if (!alive) return;
      // T4: odwołana wizja nie jest „umówiona” (ta sama definicja co lista w „Teraz”).
      const live = list.filter(isLiveLeadEvent);
      setHasVisit(live.some((e) => e.type === "wizja"));
      setHasTalk(live.some((e) => e.status === "done" && ["telefon", "spotkanie", "email", "wizja"].includes(e.type)));
    });
    return () => {
      alive = false;
    };
  }, [lead]);

  const load = useCallback(async () => {
    // Id nieliczbowe (`/handlowy/leady/abc`): od razu „Nie znaleziono”, nie wieczne „Ładowanie…”.
    if (!Number.isFinite(leadId)) {
      setLead(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      // Aktywności pobiera sama „Historia” i panel „Teraz” (Paczka B) — strona trzyma tylko szansę.
      const res = await leadsApi.get(leadId);
      setLead(res.data ?? null);
      setTrash(null);
      setError(null);
    } catch (e) {
      const t = trashInfoOf(e);
      if (t) {
        // Usunięta (np. w drugiej karcie) w trakcie pracy — karta znika, zostaje ekran kosza.
        setLead(null);
        setTrash(t);
        setError(null);
        return;
      }
      setError(e instanceof Error ? e.message : "Nie udało się wczytać szansy.");
    } finally {
      setLoading(false);
    }
  }, [leadId]);

  useEffect(() => {
    void load();
  }, [load]);

  /*
   * `?win=<offerId>` — wejście z edytora oferty („Wygrana — utwórz zlecenie”).
   * Otwieramy arkusz z tą ofertą i czyścimy parametr, żeby odświeżenie albo
   * „wstecz” nie otwierały go ponownie.
   */
  useEffect(() => {
    const raw = searchParams.get("win");
    if (raw == null || !editable) return;
    const n = Number(raw);
    setWinOffer(Number.isInteger(n) && n > 0 ? n : null);
    const next = new URLSearchParams(searchParams);
    next.delete("win");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, editable]);

  // Zmiana etapu = wracamy do domyślnej zakładki dla nowego etapu.
  const currentStage = lead?.stage;
  useEffect(() => setPhoneTab(null), [currentStage]);

  const openWin = (offerId: number | null = null) => setWinOffer(offerId);
  const newOffer = () => navigate(`/handlowy/leady/${leadId}/oferta/nowa`);
  const openOffer = (offerId: number) => navigate(`/handlowy/leady/${leadId}/oferta/${offerId}`);

  /*
   * Zmiana etapu: pasek etapu i „Przenieś do…” wołają `move` — odmowa bramki
   * otwiera arkusz braków dla etapu docelowego. Zwykła edycja szansy bramki nie widzi.
   */
  const stageMove = useLeadStageMove({
    detail: lead,
    onChanged: async () => {
      setError(null);
      await load();
    },
    onWin: () => openWin(null),
    onLost: () => setLostOpen(true),
    onAction: (_l, kind) => (kind === "createOffer" ? newOffer() : setEditOpen(true)),
  });

  const setStage = async (stage: LeadStage) => {
    if (!lead || !editable || stage === lead.stage) return;
    setBusyStage(true);
    try {
      await stageMove.move(lead, stage);
    } finally {
      setBusyStage(false);
    }
  };

  const saveTitle = async (title: string) => {
    if (!lead) return;
    try {
      await leadsApi.update(lead.id, { title });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać tytułu.");
    }
  };

  const removeLead = async () => {
    if (!lead) return;
    if (!window.confirm(`Usunąć szansę „${lead.title}”? Trafi do kosza i da się ją przywrócić.`)) return;
    try {
      await leadsApi.remove(lead.id);
      navigate("/handlowy/leady");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się usunąć szansy.");
    }
  };

  /** Nowa aktywność: szansa i jej opiekun wchodzą do formularza z góry (+ typ, gdy akcja go zna). */
  const planActivity = (extra?: Partial<CalendarEventPrefill>) => {
    if (!lead) return;
    setEvPrefill({
      leadId: lead.id,
      assigneeIds: lead.salespersonId != null ? [lead.salespersonId] : undefined,
      ...extra,
    });
    setEvNonce((n) => n + 1);
    setEvOpen(true);
  };

  /**
   * Telefon „do klienta”. K1 (bughunt 2026-11-K): najpierw osoba TEJ szansy (kontakt z `leadId`
   * tej szansy — u stałego klienta każda budowa ma swoją), potem kontakt na obiekcie wskazany
   * w szansie i telefon wpisany w szansie, dopiero potem kontakty klienta: decydent (gwiazdka) → pierwszy z numerem.
   */
  const phone = useMemo(() => {
    if (!lead) return null;
    const withPhone = lead.contacts.filter((c) => c.phone);
    const own = withPhone.filter((c) => c.leadId === lead.id);
    const site = lead.siteContactId != null ? withPhone.find((c) => c.id === lead.siteContactId) : undefined;
    return (
      (own.find((c) => c.isPrimary) ?? own[0] ?? site)?.phone ??
      lead.prospectPhone ??
      (withPhone.find((c) => c.isPrimary) ?? withPhone[0])?.phone ??
      null
    );
  }, [lead]);

  if (loading && !lead) {
    return (
      <div className="py-10 text-center text-muted-foreground">
        <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
        Ładowanie szansy…
      </div>
    );
  }

  if (!lead && trash) {
    const restore = async () => {
      setRestoring(true);
      setError(null);
      try {
        await leadsApi.restore(trash.id);
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Nie udało się przywrócić szansy.");
      } finally {
        setRestoring(false);
      }
    };
    const who = [trash.deletedBy, trash.deletedAt ? fmtTimestamp(trash.deletedAt) : null].filter(Boolean).join(", ");
    return (
      <div className="space-y-4" data-testid="lead-trash">
        <Link to="/handlowy/leady" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" /> Wróć do listy szans
        </Link>
        <div className="mx-auto max-w-lg rounded-lg border bg-card p-6 text-center">
          <Trash2 className="mx-auto mb-3 h-8 w-8 text-muted-foreground" aria-hidden />
          <h1 className="text-lg font-semibold">Ta szansa jest w koszu</h1>
          {trash.title && (
            <p className="mt-1 break-words text-sm font-medium" data-testid="lead-trash-title">
              {trash.title}
            </p>
          )}
          <p className="mt-2 text-sm text-muted-foreground" data-testid="lead-trash-meta">
            {who ? `Usunięta: ${who}.` : "Usunięta do kosza."}{" "}
            {editable ? "Przywrócenie wraca ją na listę szans z całą historią i ofertami." : "Przywrócić może osoba z prawem edycji szans."}
          </p>
          {error && (
            <p className="mt-3 text-sm text-destructive" role="alert" data-testid="lead-trash-error">
              {error}
            </p>
          )}
          <div className="mt-4 flex flex-col justify-center gap-2 sm:flex-row">
            {editable && (
              <Button className="h-11 sm:h-9" disabled={restoring} onClick={() => void restore()} data-testid="lead-trash-restore">
                {restoring ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-1.5 h-4 w-4" />} Przywróć
              </Button>
            )}
            <Button asChild variant="outline" className="h-11 sm:h-9">
              <Link to="/handlowy/leady" data-testid="lead-trash-back">
                Wróć do listy
              </Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!lead) {
    return (
      <div className="space-y-4">
        <Link to="/handlowy/leady" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" /> Wróć do listy szans
        </Link>
        <EmptyState
          icon={Handshake}
          title="Nie znaleziono szansy"
          description={error ?? "Szansa mogła zostać usunięta albo nie masz do niej dostępu."}
          actionLabel="Lista szans"
          actionHref="/handlowy/leady"
        />
      </div>
    );
  }

  const closed = isClosedStage(lead.stage);
  const lost = lead.stage === "przegrany";
  const hasOrder = lead.orderId != null;
  const openOffers = lead.offers.filter((o) => o.status === "draft" || o.status === "sent");
  // Paczka D: oferty z V-Tools (wysłane / wybrane) liczą się jak wysłane oferty CRM.
  const vtOpen = (lead.externalOffers ?? []).filter((o) => o.status === "sent" || o.status === "accepted");
  // K7: główny „Wygrana” bierze ofertę wysłaną, a gdy otwarta jest dokładnie jedna — tę jedną.
  const sentOffer = lead.offers.find((o) => o.status === "sent") ?? null;
  const hasSent = sentOffer != null || vtOpen.length > 0;
  /*
   * Oferta do arkusza wygranej (id w jego konwencji: ujemne = V-Tools). Najpierw wybrana przez
   * backend (`chosenOffer` — ta sama reguła co kwoty szansy), potem dotychczasowa reguła K7.
   */
  // Pkt 1 (po 1.26.2): zastąpiona wersja nigdy nie jest „tą” do wygranej (status `superseded` z backendu).
  const chosenRaw = lead.chosenOffer ?? null;
  const chosen =
    chosenRaw?.source === "crm" && lead.offers.some((o) => o.id === chosenRaw.id && o.status === "superseded") ? null : chosenRaw;
  const primaryWinId: number | null =
    chosen && (chosen.status === "sent" || chosen.status === "accepted")
      ? chosen.source === "vtools"
        ? -chosen.id
        : chosen.id
      : sentOffer?.id ?? (openOffers.length === 1 && vtOpen.length === 0 ? openOffers[0].id : vtOpen.length === 1 && openOffers.length === 0 ? -vtOpen[0].id : null);
  const draftOffer = lead.offers.find((o) => o.status === "draft") ?? null;
  /** Nowa oferta z V-Tools: wyłącznik w Administracja → Firma, otwarta szansa bez zlecenia. */
  const canAddExternal = editable && !closed && !hasOrder && lead.externalOffersEnabled !== false;
  const addExternal = canAddExternal ? () => setVtoolsOpen(true) : undefined;
  /** Wygraną da się jeszcze zrobić: szansa otwarta albo wygrana bez zlecenia (dokończenie). */
  const canWin = editable && !hasOrder && !lost;
  const winLabel = lead.kind === "odnowienie" ? "Wygrana — zmień warunki" : "Wygrana — utwórz zlecenie";

  /*
   * GŁÓWNA AKCJA — jedna na etap (logika bez zmian; doszło tylko „Wznów” dla
   * przegranej, decyzja 6). Wygrana ze zleceniem: pokazujemy zlecenie; wygrana
   * bez zlecenia (przerwane): „Dokończ zlecenie”.
   */
  /*
   * Bugfixy po 1.26.2 (pkt 2, test „obcej osoby”): akcja główna = bieżący krok listy w „Teraz”.
   * Lista stawia na górze zalecaną czynność etapu (rozmowa / wizja / wysłanie oferty), potem braki
   * z backendu; gdy czynność zrobiona, bieżący jest pierwszy brak („Uzupełnij…” przewija do listy),
   * a przy komplecie — przejście dalej (ten sam etap docelowy co „Gotowe — możesz przejść…”).
   */
  const ready = lead.readiness ?? null;
  const missingCount = ready?.missing.length ?? 0;
  const nextStage = ready?.nextStage ?? null;
  const advanceTo: LeadStage | null =
    nextStage && nextStage !== "wygrany"
      ? ready?.maxStage && ready.maxStage !== "wygrany" && ready.maxStage !== "przegrany" && STAGE_INDEX[ready.maxStage] > STAGE_INDEX[nextStage]
        ? ready.maxStage
        : nextStage
      : null;
  const advanceLabel = advanceTo ? LEAD_STAGE_META[advanceTo]?.label ?? advanceTo : "";
  const scrollToGuide = () =>
    document.querySelector('[data-testid="lead-next-panel"]')?.scrollIntoView({ behavior: "smooth", block: "center" });
  const fillAction = (label: string): LeadPrimaryAction => ({ key: "fill", label, shortLabel: "Uzupełnij dane", icon: Pencil, onClick: scrollToGuide });
  const advanceAction = (): LeadPrimaryAction | null =>
    advanceTo
      ? { key: "advance", label: `Przejdź do etapu „${advanceLabel}”`, shortLabel: `Przejdź: ${advanceLabel}`, icon: ArrowRightLeft, onClick: () => void setStage(advanceTo) }
      : null;

  const primary: LeadPrimaryAction | null = (() => {
    if (lead.stage === "wygrany") {
      if (hasOrder) {
        return canSeeOrders
          ? { key: "order", label: `Zlecenie ${lead.orderNumber ?? ""}`.trim(), icon: ClipboardList, href: `/orders/${lead.orderId}` }
          : null;
      }
      return editable ? { key: "resume", label: "Dokończ zlecenie", icon: Trophy, onClick: () => openWin(null), tone: "win" } : null;
    }
    if (!editable) return null;
    if (lost) return { key: "reopen", label: "Wznów", icon: RotateCcw, onClick: () => setMoveOpen(true) };
    // T6: Negocjacje z samym szkicem — najpierw wysłanie (arkusz wygranej szkic blokuje); wygrana zostaje obok.
    if (lead.stage === "negocjacje" && !hasSent && draftOffer) {
      return { key: "draft", label: `Dokończ i wyślij ofertę ${draftOffer.number}`, shortLabel: "Wyślij ofertę", icon: FileText, onClick: () => openOffer(draftOffer.id) };
    }
    if (lead.stage === "negocjacje" || (lead.stage === "oferta" && hasSent)) {
      return {
        key: "win",
        label: winLabel,
        shortLabel: lead.kind === "odnowienie" ? "Wygrana — warunki" : "Wygrana — zlecenie",
        icon: Trophy,
        onClick: () => openWin(primaryWinId),
        tone: "win",
      };
    }
    const firstMissing = ready?.missing[0] ?? null;
    if (lead.stage === "oferta" && draftOffer) {
      // Bieżący krok listy: braki (gdy są) przed zalecanym „Wyślij ofertę”.
      if (missingCount > 0 && firstMissing?.key !== "offer") return fillAction(`Uzupełnij dane do etapu „${advanceLabel}”`);
      return { key: "draft", label: "Dokończ ofertę", icon: FileText, onClick: () => openOffer(draftOffer.id) };
    }
    if (lead.stage === "wizja" || lead.stage === "oferta") {
      if (missingCount > 0 && firstMissing?.key !== "offer") return fillAction(`Uzupełnij dane do etapu „${advanceLabel}”`);
      if (missingCount === 0 && lead.stage === "wizja") return advanceAction() ?? { key: "offer", label: "Zrób ofertę", icon: FilePlus2, onClick: newOffer };
      return { key: "offer", label: "Zrób ofertę", icon: FilePlus2, onClick: newOffer };
    }
    if (lead.stage === "kontakt") {
      /*
       * Układ v2: po umówieniu wizji „Umów wizję” nie jest już tym, co trzeba zrobić (uwaga testera).
       * Komplet danych → przejście do etapu Wizja; braki → przewinięcie do listy w „Teraz”.
       */
      if (hasVisit) {
        return missingCount === 0
          ? advanceTo === "wizja"
            ? { key: "advance", label: "Przejdź do etapu „Wizja”", shortLabel: "Przejdź do wizji", icon: MapPin, onClick: () => void setStage("wizja") }
            : advanceAction()
          : fillAction("Uzupełnij dane do wizji");
      }
      return { key: "visit", label: "Umów wizję", icon: MapPin, onClick: () => planActivity({ type: "wizja" }) };
    }
    // Nowy: pierwsza rozmowa (zalecana czynność na górze listy, gdy jest telefon).
    if (phone && !hasTalk) return { key: "call", label: "Zadzwoń", icon: Phone, href: `tel:${phone}` };
    if (missingCount > 0) return fillAction(`Uzupełnij dane do etapu „${advanceLabel}”`);
    if (!hasTalk) return { key: "plan", label: "Zaplanuj kontakt", icon: CalendarPlus, onClick: () => planActivity({ type: "telefon" }) };
    return advanceAction();
  })();

  const primaryIsWin = primary?.key === "win" || primary?.key === "resume";

  /*
   * Drugorzędne link-przyciski w nagłówku (bez wypełnienia). Decyzja 3: przed etapem
   * Oferta wygrana i przegrana są wyłącznie w „⋯”; od Oferty przegrana stoi obok
   * (D3), a wygrana — gdy nie jest akcją główną (np. tylko szkic oferty).
   */
  const atOfferStage = lead.stage === "oferta" || lead.stage === "negocjacje";
  const secondary: LeadSecondaryAction[] = [
    ...(atOfferStage && canWin && !primaryIsWin
      ? [{ key: "win", label: "Wygrana", icon: Trophy, onClick: () => openWin(primaryWinId), testId: "lead-mark-won" }]
      : []),
    ...(atOfferStage && editable
      ? [{ key: "lost", label: "Przegrana", icon: XCircle, onClick: () => setLostOpen(true), testId: "lead-mark-lost" }]
      : []),
  ];

  /*
   * „⋯”. G12 (bughunt 2026-11, ekipa A): wygranej ze zleceniem albo z zapisanymi na obiekcie
   * nowymi warunkami nie da się wyrzucić do kosza (409 `LEAD_HAS_ORDER`) — pozycja
   * zostaje, ale nieaktywna i z powodem, zamiast błędu po kliknięciu.
   */
  const deleteBlocked =
    hasOrder
      ? `Szansa ma zlecenie${lead.orderNumber ? ` ${lead.orderNumber}` : ""} — najpierw usuń zlecenie`
      : lead.stage === "wygrany" && lead.kind === "odnowienie"
        ? "Nowe warunki z tej szansy są zapisane na obiekcie — wygranej nie usuwa się"
        : null;
  const moreItems: { key: string; label: string; icon: LucideIcon; onClick: () => void; destructive?: boolean; disabledReason?: string | null }[] = [
    { key: "move", label: lost ? "Wznów — przenieś do…" : "Przenieś do…", icon: ArrowRightLeft, onClick: () => setMoveOpen(true) },
    // Pkt 8 (po 1.26.2): wygrana ze zleceniem — dalsza praca w zleceniu, bez „Nowa oferta”.
    ...(!lost && !hasOrder && primary?.key !== "offer" ? [{ key: "offer", label: "Nowa oferta", icon: FilePlus2, onClick: newOffer }] : []),
    ...(addExternal ? [{ key: "vtools", label: "Oferta z V-Tools…", icon: FileText, onClick: addExternal }] : []),
    ...(canWin && !primaryIsWin ? [{ key: "win", label: winLabel, icon: Trophy, onClick: () => openWin(primaryWinId) }] : []),
    ...(!closed ? [{ key: "lost", label: "Przegrana…", icon: XCircle, onClick: () => setLostOpen(true) }] : []),
    { key: "edit", label: "Edytuj szansę", icon: Pencil, onClick: () => setEditOpen(true) },
    { key: "delete", label: "Usuń szansę (kosz)", icon: Trash2, onClick: () => void removeLead(), destructive: true, disabledReason: deleteBlocked },
  ];

  const reload = () => void load();
  const sideProps = {
    lead,
    editable,
    canSeeObjects,
    canSeeOrders,
    canSeeContractors,
    onChanged: load,
    onNewOffer: newOffer,
    onAddExternal: addExternal,
    onOpenOffer: openOffer,
    onWin: (offerId: number | null) => openWin(offerId),
    onError: (m: string) => setError(m),
  };
  const tab = phoneTab ?? defaultPhoneTab(lead.stage);

  return (
    <div className="space-y-4 pb-28 md:pb-0">
      {!editable && <ReadOnlyBanner />}

      <SalesNoticeBar />

      <LeadHeader
        lead={lead}
        editable={editable}
        primary={primary}
        secondary={secondary}
        busyStage={busyStage}
        canSeeContractors={canSeeContractors}
        canSeeOrders={canSeeOrders}
        onStage={(s) => void setStage(s)}
        onPlan={() => planActivity()}
        onMore={() => setMoreOpen(true)}
        onSaveTitle={saveTitle}
      />

      {(error || stageMove.error) && (
        <p
          className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
          data-testid="lead-error"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {error ?? stageMove.error}
        </p>
      )}

      {/* „Teraz” (Paczka B): następny krok, braki, ostrzeżenia — na całą szerokość. */}
      <LeadNowPanel
        lead={lead}
        canEdit={editable}
        onChanged={reload}
        onAddExternalOffer={addExternal}
        onWin={canWin && (lead.stage === "negocjacje" || lead.stage === "oferta") ? () => openWin(primaryWinId) : undefined}
        notice={nowNotice}
      />

      {isPhone ? (
        <Tabs value={tab} onValueChange={(v) => setPhoneTab(v as PhoneTab)} data-testid="lead-tabs">
          <TabsList className="grid h-auto w-full grid-cols-3 rounded-none border-b bg-transparent p-0">
            {(
              [
                ["activity", "Historia"],
                ["client", "Klient i obiekt"],
                ["offers", "Oferty i projekt"],
              ] as [PhoneTab, string][]
            ).map(([v, label]) => (
              <TabsTrigger
                key={v}
                value={v}
                data-testid={`lead-tab-${v}`}
                className="min-h-[44px] whitespace-normal rounded-none border-b-2 border-transparent px-1 text-[13px] leading-tight data-[state=active]:border-foreground data-[state=active]:shadow-none"
              >
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="activity" className="mt-3">
            <LeadHistory lead={lead} canEdit={editable} onChanged={reload} />
          </TabsContent>
          <TabsContent value="client" className="mt-3">
            <LeadSideSections {...sideProps} group="client" />
          </TabsContent>
          <TabsContent value="offers" className="mt-3">
            <LeadSideSections {...sideProps} group="offers" />
          </TabsContent>
        </Tabs>
      ) : (
        /*
         * Układ v2: pod „Teraz” obszar roboczy (bloki w kolumnach zależnie od etapu), a Historia
         * jako zwinięta belka na końcu — rozwinięcie pamiętane na użytkownika.
         */
        <>
          <LeadSideSections {...sideProps} />
          <LeadHistory lead={lead} canEdit={editable} onChanged={reload} collapsible />
        </>
      )}

      {/* --- Telefon: przyklejony dolny pasek: zadzwoń · akcja główna · zaplanuj · „⋯” --- */}
      {editable && (
        <div
          className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden"
          data-testid="lead-bottom-bar"
        >
          <div className="flex items-center gap-2">
            {phone && primary?.key !== "call" && (
              <Button asChild variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label="Zadzwoń">
                <a href={`tel:${phone}`}>
                  <Phone className="h-4 w-4" />
                </a>
              </Button>
            )}
            <div className="min-w-0 flex-1">
              <LeadPrimaryButton action={primary} className="h-11 w-full" short />
              {!primary && (
                <Button variant="outline" className="h-11 w-full" onClick={() => setMoveOpen(true)}>
                  <ArrowRightLeft className="mr-1.5 h-4 w-4" /> Przenieś do…
                </Button>
              )}
            </div>
            <Button
              variant="outline"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => planActivity()}
              aria-label="Zaplanuj aktywność"
              data-testid="lead-bottom-plan"
            >
              <CalendarPlus className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => setMoreOpen(true)}
              aria-label="Więcej akcji"
              data-testid="lead-bottom-more"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* „⋯” — arkusz akcji z wierszami 48 px (telefon: od dołu). */}
      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent
          className="bottom-0 top-auto translate-y-0 gap-3 rounded-t-xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:bottom-auto sm:top-[50%] sm:max-w-sm sm:translate-y-[-50%] sm:rounded-lg"
          data-testid="lead-more-sheet"
        >
          <DialogHeader className="text-left">
            <DialogTitle>Akcje szansy</DialogTitle>
            <DialogDescription className="truncate">{lead.title}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            {moreItems.map((it) => (
              <button
                key={it.key}
                type="button"
                disabled={!!it.disabledReason}
                onClick={() => {
                  setMoreOpen(false);
                  it.onClick();
                }}
                data-testid={`lead-more-${it.key}`}
                className={cn(
                  "flex min-h-12 w-full items-center gap-3 rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent",
                  it.destructive && "text-destructive"
                )}
              >
                <it.icon className="h-4 w-4 shrink-0" aria-hidden />
                <span className="min-w-0">
                  {it.label}
                  {it.disabledReason && (
                    <span className="block text-xs text-muted-foreground" data-testid={`lead-more-${it.key}-reason`}>
                      {it.disabledReason}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {moveOpen && (
        <LeadMoveSheet
          open
          title={lead.title}
          stage={lead.stage}
          hasOrder={hasOrder}
          readiness={lead.readiness}
          kind={lead.kind}
          onClose={() => setMoveOpen(false)}
          onPick={(s) => void setStage(s)}
        />
      )}

      {stageMove.sheet}

      {editOpen && (
        <LeadDialog open={editOpen} mode="edit" lead={lead} onClose={() => setEditOpen(false)} onSaved={reload} />
      )}

      {lostOpen && (
        <LeadLostDialog
          open
          leadTitle={lead.title}
          onClose={() => setLostOpen(false)}
          onConfirm={async (reason: LeadLostReason, note) => {
            await leadsApi.setStage(lead.id, { stage: "przegrany", lostReason: reason, lostNote: note });
            await load();
          }}
        />
      )}

      {winOffer !== undefined && (
        <LeadWinSheet
          open
          leadId={lead.id}
          initialOfferId={winOffer}
          onClose={() => setWinOffer(undefined)}
          onWon={reload}
          onChanged={reload}
        />
      )}

      {vtoolsOpen && (
        <LeadExternalOfferDialog
          leadId={lead.id}
          leadKind={lead.kind}
          offer={null}
          onClose={() => setVtoolsOpen(false)}
          onSaved={() => {
            setVtoolsOpen(false);
            reload();
          }}
        />
      )}

      {evOpen && (
        <CalendarEventDialog
          key={evNonce}
          config={SALES_CALENDAR}
          open={evOpen}
          mode="create"
          event={null}
          prefill={evPrefill}
          onClose={() => setEvOpen(false)}
          onSaved={() => {
            setEvOpen(false);
            setNowNotice((n) => ({ text: "Zaplanowano — termin jest w kalendarzu i w „Następny krok”.", nonce: (n?.nonce ?? 0) + 1 }));
            void load();
          }}
          onDeleted={() => {
            setEvOpen(false);
            void load();
          }}
        />
      )}
    </div>
  );
}

export default HandlowyLeadDetails;
