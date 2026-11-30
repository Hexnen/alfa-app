/**
 * SEKCJA „PROJEKT CCTV” NA KARCIE SZANSY (Pipeline leadów, Faza 3 —
 * docs/PIPELINE-FAZA-3-KONTRAKT.md „Agent F3” i „API (ustalone przez P3)” §2).
 *
 * Decyzje właściciela: projekt jest OPCJONALNY i nigdy nie blokuje etapu; robi
 * go handlowiec sam albo technik na prośbę. Dostępny dopiero przy komplecie
 * „wizji” (klient, kontakt, usługi, obiekt z adresem/pinezką) — do tego czasu
 * sekcja jest wyszarzona, ale NIE martwa: pokazuje, czego brakuje, i pozwala to
 * uzupełnić w miejscu (te same pola co panel „Co dalej”, zapis od razu, bez
 * zmiany etapu).
 *
 * Co tu jest:
 * — lista projektów szansy (miniatura = pierwsze zdjęcie z wizji, kamery wg
 *   typu, słupy, kabel, oferty z projektu) z „Otwórz” — designer w TEJ SAMEJ
 *   karcie z `?back=` (przycisk „← Szansa” w nagłówku designera);
 * — „Nowy projekt” (zakłada z prefillem szansy i od razu otwiera designer),
 *   kolejny = wariant;
 * — „Poproś technika o projekt” (notatka, termin) i widoczny stan prośby
 *   (czeka / gotowe / wycofaj). Na telefonie to główna droga — designer to
 *   narzędzie na komputer;
 * — „Zrób ofertę z projektu” (wybór pakietu; pusty katalog = czytelny komunikat
 *   i oferta z samą liczbą kamer, nie 400 bez słowa).
 */
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  ExternalLink,
  FilePlus2,
  Loader2,
  Lock,
  PencilRuler,
  Plus,
  Send,
  Undo2,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  apiErrorBody,
  apiErrorCode,
  apiErrorStatus,
  leadDesignerHref,
  leadProjectsApi,
  offerWarningsOf,
  type LeadDetail,
  type LeadOfferFromProjectResult,
  type LeadProjectCameraType,
  type LeadProjectSummary,
  type LeadProjectsResponse,
  type ReadinessItem,
} from "@/lib/api";
import { OFFER_STATUS_META } from "@/components/offers/offersShared";
import { pillClass, camerasCount } from "@/lib/calendar-labels";
import { cn, formatDate } from "@/lib/utils";
import { WarningsList } from "@/components/ui/warnings-list";
import { ReadinessField } from "./ReadinessField";

const CAM_TYPE_LABEL: Record<LeadProjectCameraType, string> = {
  bullet: "tubowe",
  dome: "kopułowe",
  ptz: "PTZ",
  pano: "panoramiczne",
  lpr: "LPR",
  inne: "inne",
};

const BTN_H = "h-11 md:h-8";

/** Termin prośby domyślnie za 3 dni (do zmiany) — jedno kliknięcie mniej. */
function inDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** K5: wspólny helper liczebników (`camerasCount`, calendar-labels). */
const kamer = camerasCount;

/** T2-9: „1 słup / 2–4 słupy/maszty / 5 słupów/masztów” (reguła jak `camerasCount`). */
function polesPl(n: number): string {
  const f = new Intl.PluralRules("pl-PL").select(n);
  return f === "one" ? "słup" : f === "few" ? "słupy/maszty" : "słupów/masztów";
}

export function LeadProjectSection({
  lead,
  editable,
  onLeadChanged,
  compact = false,
}: {
  lead: LeadDetail;
  editable: boolean;
  /** Coś zmieniło szansę (uzupełniony brak, oferta przesunęła etap) — przeładuj kartę. */
  onLeadChanged: () => void;
  /**
   * Wariant pod wąską prawą kolumnę karty (Paczka B, makieta „Projekt CCTV”):
   * stan prośby w jednej linii, projekty jako zwięzłe wiersze z linkami,
   * blokada „do wizji” jako jedna linia z „Uzupełnij”, akcje jako linki.
   * Domyślnie `false` — dotychczasowy wygląd bez zmian.
   */
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const [data, setData] = useState<LeadProjectsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fillOpen, setFillOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [offerFor, setOfferFor] = useState<LeadProjectSummary | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await leadProjectsApi.list(lead.id);
      setData(res.data ?? null);
      setLoadError(null);
      setUnavailable(false);
    } catch (e) {
      if (apiErrorStatus(e) === 404) setUnavailable(true);
      else setLoadError(e instanceof Error ? e.message : "Nie udało się wczytać projektów.");
    } finally {
      setLoading(false);
    }
  }, [lead.id]);

  /*
   * Karta przeładowuje szansę po każdym zapisie — projekty (gotowość, oferty z projektu) razem z nią.
   * Pkt 1 (domknięcie 2026-11-28): po KAŻDEJ nowej wersji `lead`, nie tylko po `updatedAt` —
   * usunięcie szkicu oferty czy zapis osoby nie zmienia `updatedAt` szansy, a lista ofert
   * przy projekcie zostawała stara do przeładowania strony.
   */
  useEffect(() => {
    void load();
  }, [load, lead]);

  const closed = lead.stage === "przegrany";
  /** Kontrakt ekipy L: prośba o projekt na wygranej → 409 `LEAD_CLOSED` — przycisku nie pokazujemy. */
  const won = lead.stage === "wygrany" || lead.orderId != null;
  const ready = data?.readiness.ready ?? false;
  const missingItems = data?.readiness.missingItems ?? [];
  const projects = data?.projects ?? [];
  const req = data?.request ?? null;
  const pending = req?.status === "pending";
  /** T2-6: technik usunął/anulował zadanie prośby — prośba zamknięta bez projektu „gotowego”; handlowiec ma to widzieć. */
  const reqReason = (req as (typeof req & { cancelReason?: string | null }) | null)?.cancelReason ?? null;
  const taskGone = req?.status === "cancelled" && (reqReason === "task_deleted" || reqReason === "task_cancelled");

  const openDesigner = (p: { id: number }) => {
    window.location.assign(leadDesignerHref(p.id, lead.id));
  };

  const createProject = async () => {
    setBusy("create");
    setError(null);
    try {
      const res = await leadProjectsApi.create(lead.id);
      const p = res.data?.project;
      if (p) openDesigner(p);
      else await load();
    } catch (e) {
      if (apiErrorCode(e) === "PROJECT_NOT_READY") {
        await load();
        setFillOpen(true);
      }
      setError(e instanceof Error ? e.message : "Nie udało się założyć projektu.");
    } finally {
      setBusy(null);
    }
  };

  const cancelRequest = async () => {
    setBusy("cancel");
    setError(null);
    try {
      await leadProjectsApi.cancelRequest(lead.id);
      await load();
      onLeadChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się wycofać prośby.");
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Sprawdzam projekty…
      </p>
    );
  }
  if (unavailable) {
    return <p className="text-sm text-muted-foreground">Projekty z karty szansy będą dostępne po aktualizacji serwera.</p>;
  }
  if (loadError || !data) {
    return (
      <p className="flex items-start gap-1.5 text-sm text-destructive" role="alert">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {loadError ?? "Brak danych projektów."}
      </p>
    );
  }

  /** Przycisk „Nowy projekt” / „Poproś technika” — na telefonie prośba jest główną drogą. */
  const actionButtons = (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap" data-testid="lead-project-actions">
      <Button
        className={cn(BTN_H, "order-2 md:order-1")}
        variant={projects.length ? "outline" : "default"}
        size="sm"
        disabled={!!busy || !ready}
        onClick={() => void createProject()}
        data-testid="lead-project-new"
      >
        {busy === "create" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : projects.length ? <Plus className="mr-1.5 h-4 w-4" /> : <PencilRuler className="mr-1.5 h-4 w-4" />}
        {projects.length ? "Wariant projektu" : "Nowy projekt"}
      </Button>
      {!pending && !won && (
        <Button
          className={cn(BTN_H, "order-1 md:order-2")}
          variant="outline"
          size="sm"
          disabled={!!busy || !ready}
          onClick={() => setRequestOpen(true)}
          data-testid="lead-project-request"
        >
          <Wrench className="mr-1.5 h-4 w-4" />
          Poproś technika o projekt
        </Button>
      )}
    </div>
  );

  const dialogs = (
    <>
      {requestOpen && (
        <RequestDialog
          leadId={lead.id}
          onClose={() => setRequestOpen(false)}
          onDone={async () => {
            setRequestOpen(false);
            await load();
            // K3 (test 2026-11-28): prośba zmienia też panel „Teraz” — strona przeładowuje szansę.
            onLeadChanged();
          }}
          onNotReady={async () => {
            setRequestOpen(false);
            await load();
            setFillOpen(true);
          }}
        />
      )}

      {offerFor && (
        <OfferFromProjectDialog
          leadId={lead.id}
          project={offerFor}
          data={data}
          onClose={() => setOfferFor(null)}
          onCreated={(res, open) => {
            onLeadChanged();
            void load();
            if (open) navigate(`/handlowy/leady/${lead.id}/oferta/${res.offer.id}`);
          }}
        />
      )}
    </>
  );

  if (compact) {
    const linkBtn =
      "inline-flex min-h-[44px] items-center gap-1 rounded text-xs font-medium text-primary hover:underline disabled:pointer-events-none disabled:opacity-50 md:min-h-[28px]";
    return (
      <div className="space-y-2.5 text-sm" data-testid="lead-project" data-variant="compact">
        {req && req.status !== "cancelled" && (
          <div className="flex items-start gap-2" data-testid={`lead-project-request-${req.status}`}>
            {pending ? (
              <Wrench className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
            )}
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                {pending
                  ? req.projectId != null
                    ? "Projekt w przygotowaniu u technika"
                    : "Prośba do technika — czeka"
                  : "Technik przygotował projekt"}
              </p>
              <p className="text-xs text-muted-foreground">
                {[
                  req.requestedBy?.name,
                  pending && req.dueDate ? `termin ${formatDate(req.dueDate)}` : null,
                  !pending && req.doneAt ? formatDate(req.doneAt) : null,
                  req.note ? `„${req.note}”` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {pending && editable && (
                <button
                  type="button"
                  className={linkBtn}
                  disabled={!!busy}
                  onClick={() => void cancelRequest()}
                  data-testid="lead-project-request-cancel"
                >
                  {busy === "cancel" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Undo2 className="h-3 w-3" />}
                  Wycofaj prośbę
                </button>
              )}
            </div>
          </div>
        )}

        {taskGone && req && !won && (
          <p className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300" role="status" data-testid="lead-project-request-task-gone">
            <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            {reqReason === "task_cancelled" ? "Technik anulował zadanie" : "Technik usunął zadanie"} — prośba zamknięta. Możesz poprosić ponownie.
          </p>
        )}

        {projects.length > 0 && (
          <ul className="space-y-2.5" data-testid="lead-project-list">
            {projects.map((p) => {
              const types = (Object.entries(p.camerasByType) as [LeadProjectCameraType, number][]).filter(([, n]) => n > 0);
              const facts = [
                types.length ? types.map(([t, n]) => `${n} ${CAM_TYPE_LABEL[t] ?? t}`).join(", ") : kamer(p.cameras),
                p.poles ? `${p.poles} ${polesPl(p.poles)}` : null,
                p.cableM ? `${p.cableM} m kabla` : null,
              ].filter(Boolean);
              return (
                <li key={p.id} className="flex gap-2.5" data-testid={`lead-project-${p.id}`}>
                  <button
                    type="button"
                    onClick={() => openDesigner(p)}
                    className="flex h-11 w-14 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted text-muted-foreground"
                    aria-label={`Otwórz projekt ${p.name}`}
                  >
                    {p.hasThumbnail ? (
                      <img src={`/api/monitoring/${p.id}/thumbnail`} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <Camera className="h-4 w-4" aria-hidden />
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold" title={p.name}>
                      {p.name}
                    </p>
                    {pending && req?.projectId === p.id && (
                      <p className="text-[11px] font-medium text-sky-700 dark:text-sky-300" data-testid={`lead-project-drafting-${p.id}`}>
                        w przygotowaniu u technika
                      </p>
                    )}
                    <p className="truncate text-xs text-muted-foreground">{facts.join(" · ")}</p>
                    <div className="flex flex-wrap items-center gap-x-3">
                      <button type="button" className={linkBtn} onClick={() => openDesigner(p)} data-testid={`lead-project-open-${p.id}`}>
                        <ExternalLink className="h-3 w-3" /> Otwórz
                      </button>
                      {editable && !closed && (
                        <button type="button" className={linkBtn} onClick={() => setOfferFor(p)} data-testid={`lead-project-offer-${p.id}`}>
                          <FilePlus2 className="h-3 w-3" /> Oferta z projektu
                        </button>
                      )}
                      {p.offers.map((o) => (
                        <button
                          key={o.id}
                          type="button"
                          className="text-[11px] text-muted-foreground hover:underline"
                          onClick={() => navigate(`/handlowy/leady/${lead.id}/oferta/${o.id}`)}
                        >
                          {o.number}
                        </button>
                      ))}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {!ready && !closed && (
          <div className="space-y-2" data-testid="lead-project-locked">
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
              Projekt będzie można zrobić po uzupełnieniu danych obiektu
              {missingItems.length > 0 ? ` (brakuje ${missingItems.length})` : ""}
              {editable && missingItems.length > 0 && !fillOpen && (
                <button type="button" className={linkBtn} onClick={() => setFillOpen(true)} data-testid="lead-project-fill">
                  · Uzupełnij
                </button>
              )}
            </p>
            {editable && fillOpen && (
              <MissingFields
                lead={lead}
                items={missingItems}
                onSaved={() => {
                  onLeadChanged();
                  void load();
                }}
                onClose={() => setFillOpen(false)}
              />
            )}
          </div>
        )}

        {projects.length === 0 && ready && !pending && (
          <p className="text-xs text-muted-foreground" data-testid="lead-project-empty">
            Projektu nie ma — nie jest wymagany. Projekt to rozmieszczenie kamer na planie obiektu: narysuj go sam albo poproś technika.
          </p>
        )}

        {editable && !closed && (
          <div className="flex flex-wrap items-center gap-x-3" data-testid="lead-project-actions">
            <button type="button" className={linkBtn} disabled={!!busy || !ready} onClick={() => void createProject()} data-testid="lead-project-new">
              {busy === "create" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
              {projects.length ? "Wariant projektu" : "Nowy projekt"}
            </button>
            {!pending && !won && (
              <button type="button" className={linkBtn} disabled={!!busy || !ready} onClick={() => setRequestOpen(true)} data-testid="lead-project-request">
                <Wrench className="h-3 w-3" /> Poproś technika
              </button>
            )}
          </div>
        )}

        {error && (
          <p className="flex items-start gap-1.5 text-xs text-destructive" role="alert" data-testid="lead-project-error">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </p>
        )}
        {dialogs}
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="lead-project">
      {/* --- Stan prośby u technika --- */}
      {req && req.status !== "cancelled" && (
        <div
          className={cn(
            "flex flex-wrap items-start justify-between gap-2 rounded-md border px-3 py-2 text-sm",
            pending
              ? "border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-200"
              : "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200"
          )}
          data-testid={`lead-project-request-${req.status}`}
        >
          <span className="flex min-w-0 items-start gap-1.5">
            {pending ? <Clock className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
            <span className="min-w-0">
              <span className="block font-medium">
                {/* K4 (ekipa K2): projekt podpięty, ale technik go jeszcze nie oznaczył jako gotowy → „w przygotowaniu”. */}
                {pending
                  ? req.projectId != null
                    ? `Projekt w przygotowaniu u technika${req.dueDate ? ` · termin ${formatDate(req.dueDate)}` : ""}`
                    : `Projekt zlecony technikowi${req.dueDate ? ` · termin ${formatDate(req.dueDate)}` : ""}`
                  : `Technik przygotował projekt${req.doneAt ? ` (${formatDate(req.doneAt)})` : ""}`}
              </span>
              {req.note && <span className="block break-words text-xs opacity-90">„{req.note}”</span>}
              {pending && (
                <span className="block text-xs opacity-80" data-testid="lead-project-request-hint">
                  {req.projectId != null
                    ? "Technik pracuje nad projektem (na liście niżej) — gdy oznaczy go jako gotowy, zobaczysz to tutaj."
                    : "Gdy technik podepnie projekt, pojawi się na liście niżej."}
                </span>
              )}
            </span>
          </span>
          {pending && editable && (
            <Button
              size="sm"
              variant="ghost"
              className={cn(BTN_H, "shrink-0")}
              disabled={!!busy}
              onClick={() => void cancelRequest()}
              data-testid="lead-project-request-cancel"
            >
              {busy === "cancel" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Undo2 className="mr-1 h-3.5 w-3.5" />}
              Wycofaj
            </Button>
          )}
        </div>
      )}

      {taskGone && req && !won && (
        <div
          className="flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
          role="status"
          data-testid="lead-project-request-task-gone"
        >
          <Wrench className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0">
            <span className="block font-medium">
              {reqReason === "task_cancelled" ? "Technik anulował zadanie" : "Technik usunął zadanie"} — prośba o projekt zamknięta
              {req.doneAt ? ` (${formatDate(req.doneAt)})` : ""}
            </span>
            <span className="block text-xs opacity-90">
              {req.projectId != null ? "Projekt, który zaczął, zostaje na liście niżej. " : ""}
              Możesz poprosić technika ponownie przyciskiem „Poproś technika o projekt”.
            </span>
          </span>
        </div>
      )}

      {/* --- Lista projektów --- */}
      {projects.length > 0 && (
        <ul className="space-y-2" data-testid="lead-project-list">
          {projects.map((p) => (
            <ProjectRow
              key={p.id}
              project={p}
              drafting={pending && req?.projectId === p.id}
              editable={editable && !closed}
              onOpen={() => openDesigner(p)}
              onOffer={() => setOfferFor(p)}
              onOpenOffer={(offerId) => navigate(`/handlowy/leady/${lead.id}/oferta/${offerId}`)}
            />
          ))}
        </ul>
      )}

      {/* --- Brak kompletu „wizji”: wyszarzone akcje + lista braków z uzupełnieniem w miejscu --- */}
      {!ready && !closed && (
        <div className="space-y-2 rounded-md border border-dashed bg-muted/40 p-3" data-testid="lead-project-locked">
          <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Projekt będzie dostępny przy komplecie danych do wizji
              {missingItems.length > 0 ? ` — brakuje ${missingItems.length}:` : "."}
            </span>
          </p>
          {missingItems.length > 0 && (
            <ul className="space-y-0.5 pl-6 text-sm text-destructive">
              {missingItems.map((i) => (
                <li key={`${i.key}-${i.contactId ?? ""}`}>• {i.label}</li>
              ))}
            </ul>
          )}
          {editable && missingItems.length > 0 && !fillOpen && (
            <Button size="sm" className={BTN_H} onClick={() => setFillOpen(true)} data-testid="lead-project-fill">
              Uzupełnij ({missingItems.length})
            </Button>
          )}
          {editable && fillOpen && (
            <MissingFields
              lead={lead}
              items={missingItems}
              onSaved={() => {
                onLeadChanged();
                void load();
              }}
              onClose={() => setFillOpen(false)}
            />
          )}
        </div>
      )}

      {projects.length === 0 && ready && !pending && (
        <p className="text-sm text-muted-foreground" data-testid="lead-project-empty">
          Projekt jest opcjonalny — narysuj kamery sam albo poproś technika. Na telefonie wygodniej poprosić technika.
        </p>
      )}

      {editable && !closed && actionButtons}

      {error && (
        <p className="flex items-start gap-1.5 text-xs text-destructive" role="alert" data-testid="lead-project-error">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
        </p>
      )}

      {requestOpen && (
        <RequestDialog
          leadId={lead.id}
          onClose={() => setRequestOpen(false)}
          onDone={async () => {
            setRequestOpen(false);
            await load();
            // K3 (test 2026-11-28): prośba zmienia też panel „Teraz” — strona przeładowuje szansę.
            onLeadChanged();
          }}
          onNotReady={async () => {
            setRequestOpen(false);
            await load();
            setFillOpen(true);
          }}
        />
      )}

      {offerFor && (
        <OfferFromProjectDialog
          leadId={lead.id}
          project={offerFor}
          data={data}
          onClose={() => setOfferFor(null)}
          onCreated={(res, open) => {
            onLeadChanged();
            void load();
            if (open) navigate(`/handlowy/leady/${lead.id}/oferta/${res.offer.id}`);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function ProjectRow({
  project: p,
  drafting = false,
  editable,
  onOpen,
  onOffer,
  onOpenOffer,
}: {
  project: LeadProjectSummary;
  /** K4 (ekipa K2): projekt z prośby, którego technik jeszcze nie oznaczył jako gotowy. */
  drafting?: boolean;
  editable: boolean;
  onOpen: () => void;
  onOffer: () => void;
  onOpenOffer: (offerId: number) => void;
}) {
  const [thumbOk, setThumbOk] = useState(true);
  const types = (Object.entries(p.camerasByType) as [LeadProjectCameraType, number][]).filter(([, n]) => n > 0);
  const facts = [
    p.poles ? `${p.poles} ${polesPl(p.poles)}` : null,
    p.cableM ? `${p.cableM} m kabla` : null,
    p.points.nvr ? `NVR ${p.points.nvr}` : null,
    p.points.szlaban ? `szlaban ${p.points.szlaban}` : null,
    p.points.budka ? `budka ${p.points.budka}` : null,
  ].filter(Boolean);
  return (
    <li className="rounded-md border p-2" data-testid={`lead-project-${p.id}`}>
      <div className="flex gap-2.5">
        <button
          type="button"
          onClick={onOpen}
          className="flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded bg-muted text-muted-foreground"
          aria-label={`Otwórz projekt ${p.name}`}
        >
          {p.hasThumbnail && thumbOk ? (
            <img
              src={`/api/monitoring/${p.id}/thumbnail`}
              alt=""
              loading="lazy"
              className="h-full w-full object-cover"
              onError={() => setThumbOk(false)}
            />
          ) : (
            <Camera className="h-5 w-5" aria-hidden />
          )}
        </button>
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="truncate text-sm font-medium" title={p.name}>
            {p.name}
          </p>
          {drafting && (
            <p className="text-[11px] font-medium text-sky-700 dark:text-sky-300" data-testid={`lead-project-drafting-${p.id}`}>
              w przygotowaniu u technika
            </p>
          )}
          <p className="text-xs">
            <span className="font-semibold tabular-nums">{kamer(p.cameras)}</span>
            {types.length > 0 && (
              <span className="text-muted-foreground"> · {types.map(([t, n]) => `${n} ${CAM_TYPE_LABEL[t] ?? t}`).join(", ")}</span>
            )}
          </p>
          {facts.length > 0 && <p className="truncate text-[11px] text-muted-foreground">{facts.join(" · ")}</p>}
          <p className="truncate text-[11px] text-muted-foreground">
            {p.createdBy ? `${p.createdBy.name} · ` : ""}zmiana {formatDate(p.updatedAt)}
          </p>
        </div>
      </div>
      {p.offers.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {p.offers.map((o) => {
            const meta = OFFER_STATUS_META[o.status as keyof typeof OFFER_STATUS_META];
            return (
              <button
                key={o.id}
                type="button"
                onClick={() => onOpenOffer(o.id)}
                className={cn(pillClass(meta?.tone ?? "muted", { compact: true }), "min-h-[28px] hover:underline")}
              >
                {o.number}
                {meta ? ` · ${meta.label}` : ""}
              </button>
            );
          })}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" className={BTN_H} onClick={onOpen} data-testid={`lead-project-open-${p.id}`}>
          <ExternalLink className="mr-1.5 h-3.5 w-3.5" /> Otwórz projekt
        </Button>
        {editable && (
          <Button size="sm" variant="outline" className={BTN_H} onClick={onOffer} data-testid={`lead-project-offer-${p.id}`}>
            <FilePlus2 className="mr-1.5 h-3.5 w-3.5" /> Zrób ofertę z projektu
          </Button>
        )}
      </div>
    </li>
  );
}

/** Braki „wizji” do uzupełnienia w miejscu — zapis od razu, BEZ zmiany etapu. */
function MissingFields({
  lead,
  items,
  onSaved,
  onClose,
}: {
  lead: LeadDetail;
  items: ReadinessItem[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  return (
    <div className="space-y-3 rounded-md border bg-background p-3" data-testid="lead-project-missing-fields">
      {items.map((it) => (
        <div key={`${it.key}-${it.contactId ?? ""}`} className="space-y-1.5">
          <p className="text-sm font-medium text-destructive">{it.label}</p>
          {it.hint && <p className="text-[11px] text-muted-foreground">{it.hint}</p>}
          <ReadinessField
            item={it}
            lead={lead}
            mode="instant"
            onSaved={() => onSaved()}
            onAction={(kind) => (kind === "createOffer" ? navigate(`/handlowy/leady/${lead.id}/oferta/nowa`) : undefined)}
          />
        </div>
      ))}
      <Button size="sm" variant="ghost" className={BTN_H} onClick={onClose}>
        Zwiń
      </Button>
    </div>
  );
}

function RequestDialog({
  leadId,
  onClose,
  onDone,
  onNotReady,
}: {
  leadId: number;
  onClose: () => void;
  onDone: () => void | Promise<void>;
  onNotReady: () => void | Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [dueDate, setDueDate] = useState(inDays(3));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await leadProjectsApi.request(leadId, { note: note.trim() || undefined, dueDate: dueDate || undefined });
      await onDone();
    } catch (e) {
      const code = apiErrorCode(e);
      if (code === "PROJECT_NOT_READY") {
        await onNotReady();
        return;
      }
      if (code === "REQUEST_PENDING") {
        await onDone();
        return;
      }
      setError(e instanceof Error ? e.message : "Nie udało się wysłać prośby.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className={cn(
          "bottom-0 top-auto max-h-[90dvh] translate-y-0 gap-3 overflow-y-auto rounded-t-xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))]",
          "sm:bottom-auto sm:top-[50%] sm:max-w-md sm:translate-y-[-50%] sm:rounded-lg"
        )}
        data-testid="lead-project-request-dialog"
      >
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2">
            <Wrench className="h-4 w-4" aria-hidden /> Poproś technika o projekt
          </DialogTitle>
          <DialogDescription>
            Zadanie trafi do kalendarza technicznego z adresem i usługami szansy — kierownik przydzieli technika. Stan prośby zobaczysz na karcie.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="lpr-note">Co ma uwzględnić (opcjonalnie)</Label>
            <Textarea
              id="lpr-note"
              rows={3}
              maxLength={2000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="np. wjazd od ul. Polnej, klient chce PTZ na parking"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="lpr-due">Na kiedy</Label>
            <Input id="lpr-due" type="date" className="h-11 sm:h-9" min={inDays(0)} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </div>
          {error && (
            <p className="flex items-start gap-1.5 text-sm text-destructive" role="alert">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
            </p>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="h-11 sm:h-9" onClick={onClose} disabled={busy}>
            Anuluj
          </Button>
          <Button className="h-11 sm:h-9" onClick={() => void submit()} disabled={busy} data-testid="lead-project-request-submit">
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}
            Wyślij prośbę
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OfferFromProjectDialog({
  leadId,
  project,
  data,
  onClose,
  onCreated,
}: {
  leadId: number;
  project: LeadProjectSummary;
  data: LeadProjectsResponse;
  onClose: () => void;
  /** `open` = od razu do edytora oferty (bez ostrzeżenia). */
  onCreated: (res: LeadOfferFromProjectResult, open: boolean) => void;
}) {
  const [packageId, setPackageId] = useState<number | null>(data.packages.length === 1 ? data.packages[0].id : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LeadOfferFromProjectResult | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await leadProjectsApi.offerFromProject(leadId, { projectId: project.id, packageId: data.catalogEmpty ? null : packageId });
      if (!res.data) throw new Error("Serwer nie zwrócił oferty.");
      if (offerWarningsOf(res.data).length) {
        setResult(res.data);
        onCreated(res.data, false);
      } else {
        onCreated(res.data, true);
      }
    } catch (e) {
      const body = apiErrorBody(e);
      const code = apiErrorCode(e);
      setError(
        code === "CATALOG_INCOMPLETE"
          ? `${e instanceof Error ? e.message : "Katalog niekompletny"}. Wybierz „Bez pakietu” — oferta dostanie liczbę kamer, a pozycje uzupełni dział techniczny.`
          : typeof body?.error === "string"
            ? body.error
            : e instanceof Error
              ? e.message
              : "Nie udało się zrobić oferty."
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className={cn(
          "bottom-0 top-auto max-h-[90dvh] translate-y-0 gap-3 overflow-y-auto rounded-t-xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))]",
          "sm:bottom-auto sm:top-[50%] sm:max-w-md sm:translate-y-[-50%] sm:rounded-lg"
        )}
        data-testid="lead-project-offer-dialog"
      >
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2">
            <FilePlus2 className="h-4 w-4" aria-hidden /> Oferta z projektu
          </DialogTitle>
          <DialogDescription className="truncate">
            {project.name} · {kamer(project.cameras)}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="space-y-2" data-testid="lead-project-offer-done">
            <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4" /> Oferta {result.offer.number} utworzona — liczba kamer przeniesiona.
            </p>
            {/* J4 (ekipa B): wszystkie ostrzeżenia, nie tylko pierwsze — zostają na ekranie, aż handlowiec zamknie okno. */}
            <WarningsList warnings={offerWarningsOf(result)} testId="lead-project-offer-warnings" />
          </div>
        ) : (
          <div className="space-y-2">
            {data.catalogEmpty ? (
              <p className="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200" data-testid="lead-project-catalog-empty">
                Brak pakietów CCTV w katalogu — uzupełnia je dział techniczny. Oferta dostanie sekcję z liczbą kamer z projektu, a pozycje i ceny dopiszesz albo
                uzupełni technik.
              </p>
            ) : (
              <fieldset className="space-y-1.5">
                <legend className="mb-1 text-sm font-medium">Pakiet z katalogu</legend>
                {data.packages.map((pk) => (
                  <label
                    key={pk.id}
                    className={cn("flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-md border px-2.5 text-sm", packageId === pk.id && "border-primary bg-primary/5")}
                  >
                    <input type="radio" name="lpo-pkg" className="h-4 w-4 accent-primary" checked={packageId === pk.id} onChange={() => setPackageId(pk.id)} />
                    <span className="min-w-0 flex-1 truncate">{pk.name}</span>
                  </label>
                ))}
                <label className={cn("flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-md border px-2.5 text-sm", packageId == null && "border-primary bg-primary/5")}>
                  <input type="radio" name="lpo-pkg" className="h-4 w-4 accent-primary" checked={packageId == null} onChange={() => setPackageId(null)} />
                  <span className="min-w-0 flex-1">
                    Bez pakietu
                    <span className="block text-xs text-muted-foreground">Sekcja z samą liczbą kamer — pozycje dopiszesz w edytorze.</span>
                  </span>
                </label>
              </fieldset>
            )}
            {error && (
              <p className="flex items-start gap-1.5 text-sm text-destructive" role="alert" data-testid="lead-project-offer-error">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
              </p>
            )}
          </div>
        )}
        <DialogFooter className="gap-2">
          {result ? (
            <>
              <Button variant="outline" className="h-11 sm:h-9" onClick={onClose}>
                Zostań na karcie
              </Button>
              <Button className="h-11 sm:h-9" onClick={() => onCreated(result, true)} data-testid="lead-project-offer-open">
                Otwórz ofertę
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" className="h-11 sm:h-9" onClick={onClose} disabled={busy}>
                Anuluj
              </Button>
              <Button className="h-11 sm:h-9" onClick={() => void submit()} disabled={busy} data-testid="lead-project-offer-submit">
                {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FilePlus2 className="mr-1.5 h-4 w-4" />}
                Zrób ofertę
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default LeadProjectSection;
