/**
 * PROŚBA HANDLOWCA O PROJEKT — karta w oknie zadania kalendarza technicznego
 * (Pipeline leadów, Faza 3; API P3 §3 `/monitoring/lead-requests`).
 *
 * Handlowiec z karty szansy klika „Poproś technika o projekt” → backend zakłada
 * zadanie typu `przygotowanie` w kalendarzu TECHNICZNYM. Technik otwiera to
 * zadanie i tutaj widzi minimum danych szansy potrzebne do projektu (klient,
 * obiekt, adres, usługi, notatka — bez kwot) oraz jedną akcję:
 * „Załóż projekt dla szansy” (designer otwiera się od razu w nowej karcie, jak
 * w rejestrze projektów). Można też podpiąć projekt już narysowany.
 *
 * Widoczne tylko dla `technical/projekty` (albo admina) i tylko, gdy za tym
 * wydarzeniem stoi prośba — inne zadania „przygotowanie” nic tu nie pokazują.
 */
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Loader2, MapPin, PencilRuler, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePerms } from "@/auth/permissions";
import { apiErrorCode, apiErrorText, getMonitoringProjects, leadRequestsApi, type LeadRequestBrief, type MonitoringProject } from "@/lib/api";
import { serviceLabel } from "@/lib/serviceRegistry";
import { pillClass, camerasCount } from "@/lib/calendar-labels";
import { cn, formatDate, joinAddress } from "@/lib/utils";

const designerHref = (id: number) => `/monitoring/designer.html?id=${id}`;

export function LeadRequestEventCard({ eventId }: { eventId: number }) {
  const { canView, canEdit, isAdmin } = usePerms();
  const allowed = isAdmin || canView("technical/projekty");
  const canWrite = isAdmin || canEdit("technical/projekty");
  const [item, setItem] = useState<LeadRequestBrief | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [candidates, setCandidates] = useState<MonitoringProject[] | null>(null);
  const [attachId, setAttachId] = useState<string>("");
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const load = useCallback(async () => {
    if (!allowed) return;
    try {
      const res = await leadRequestsApi.list({ status: "all", eventId });
      setItem(res.data?.items[0] ?? null);
    } catch {
      setItem(null); // brak trasy / brak prośby — karta po prostu się nie pokazuje
    }
  }, [allowed, eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!allowed || !item) return null;
  const l = item.lead;
  const pending = item.status === "pending";
  /** K4: projekt założony/podpięty, ale technik jeszcze nie oznaczył go jako gotowego. */
  const drafting = pending && item.projectId != null;
  const draftProject = drafting ? item.projects.find((p) => p.id === item.projectId) ?? null : null;

  const create = async (projectId?: number) => {
    setBusy(true);
    setError(null);
    // Nowa karta otwierana SYNCHRONICZNIE z kliknięcia (blokery popupów), adres po odpowiedzi.
    const win = projectId == null ? window.open("about:blank", "_blank") : null;
    try {
      // K4: projekt nie zamyka prośby (od ekipy K2 to domyślne zachowanie backendu) — technik oznacza
      // projekt jako gotowy, gdy coś narysuje.
      const res = await leadRequestsApi.createProject(item.id, projectId != null ? { projectId } : {});
      const p = res.data?.project;
      if (p && win) win.location.href = designerHref(p.id);
      else win?.close();
      setAttachOpen(false);
      await load();
    } catch (e) {
      win?.close();
      setError(apiErrorText(e, "Nie udało się założyć projektu."));
    } finally {
      setBusy(false);
    }
  };

  const markDone = async (force = false) => {
    setBusy(true);
    setError(null);
    try {
      await leadRequestsApi.markDone(item.id, force ? { force: true } : {});
      setConfirmEmpty(false);
      await load();
    } catch (e) {
      if (apiErrorCode(e) === "PROJECT_EMPTY") setConfirmEmpty(true);
      else setError(apiErrorText(e, "Nie udało się oznaczyć projektu jako gotowego."));
    } finally {
      setBusy(false);
    }
  };

  const openAttach = async () => {
    setAttachOpen(true);
    if (candidates) return;
    try {
      const res = await getMonitoringProjects();
      // Backend (R4, W3-1) przyjmuje tylko projekt bez szansy i bez obiektu albo projekt TEGO
      // SAMEGO obiektu co szansa (inaczej 409 PROJECT_OF_OTHER_OBJECT) — cudzych nie pokazujemy.
      const all = (res.data ?? []).filter(
        (p) => p.leadId == null && (p.objectId == null || (l.objectId != null && p.objectId === l.objectId))
      );
      // Najpierw projekty tego samego obiektu, potem najświeższe.
      all.sort(
        (a, b) =>
          Number(b.objectId != null && b.objectId === l.objectId) - Number(a.objectId != null && a.objectId === l.objectId) ||
          b.updatedAt.localeCompare(a.updatedAt)
      );
      setCandidates(all.slice(0, 50));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się wczytać projektów.");
    }
  };

  return (
    <div className="mx-5 mt-4 space-y-2 rounded-md border border-amber-300 bg-amber-50/60 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/30" data-testid="lead-request-card">
      <p className="flex flex-wrap items-center gap-1.5 font-semibold">
        <Wrench className="h-4 w-4 text-amber-700 dark:text-amber-300" aria-hidden />
        Prośba handlowca o projekt CCTV
        <span className={pillClass(pending ? "amber" : item.status === "done" ? "emerald" : "muted", { compact: true })}>
          {drafting ? "w przygotowaniu" : pending ? "czeka" : item.status === "done" ? "projekt gotowy" : "wycofana"}
        </span>
      </p>
      <dl className="grid gap-x-3 gap-y-1 text-xs sm:grid-cols-[100px_1fr]">
        <dt className="text-muted-foreground">Klient</dt>
        <dd className="font-medium">
          {l.clientName}
          {l.clientNip ? <span className="font-normal text-muted-foreground"> · NIP {l.clientNip}</span> : null}
        </dd>
        <dt className="text-muted-foreground">Obiekt</dt>
        <dd>
          {l.objectName ?? l.title}
          {l.objectKind ? <span className="text-muted-foreground"> · {l.objectKind}</span> : null}
        </dd>
        {(l.address || l.city) && (
          <>
            <dt className="text-muted-foreground">Adres</dt>
            <dd className="flex flex-wrap items-center gap-x-2">
              {joinAddress(l.address, l.city)}
              {l.mapsUrl && (
                <a href={l.mapsUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-[32px] items-center gap-0.5 text-primary hover:underline">
                  <MapPin className="h-3 w-3" /> mapa
                </a>
              )}
            </dd>
          </>
        )}
        {l.services.length > 0 && (
          <>
            <dt className="text-muted-foreground">Usługi</dt>
            <dd>
              {l.services.map((s) => serviceLabel(s)).join(", ")}
              {l.cameraCount != null ? ` · ok. ${camerasCount(l.cameraCount)}` : ""}
            </dd>
          </>
        )}
        {item.dueDate && (
          <>
            <dt className="text-muted-foreground">Termin</dt>
            <dd>{formatDate(item.dueDate)}</dd>
          </>
        )}
        {item.note && (
          <>
            <dt className="text-muted-foreground">Notatka</dt>
            <dd className="whitespace-pre-wrap break-words">{item.note}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Handlowiec</dt>
        <dd>{l.salespersonName ?? item.requestedBy?.name ?? "—"}</dd>
      </dl>

      {item.projects.length > 0 && (
        <ul className="space-y-1" data-testid="lead-request-projects">
          {item.projects.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 text-xs">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden />
              <span className="font-medium">{p.name}</span>
              <span className="text-muted-foreground">{p.cameras} kam.</span>
              <a href={designerHref(p.id)} target="_blank" rel="noreferrer" className="inline-flex min-h-[32px] items-center gap-0.5 text-primary hover:underline">
                Otwórz <ExternalLink className="h-3 w-3" />
              </a>
            </li>
          ))}
        </ul>
      )}

      {drafting && canWrite && (
        <div className="space-y-1.5" data-testid="lead-request-drafting">
          <p className="text-xs text-muted-foreground">
            Projekt jest podpięty{draftProject ? ` (${camerasCount(draftProject.cameras)})` : ""}. Handlowiec widzi go jako „w
            przygotowaniu”, dopóki nie oznaczysz go jako gotowego (to też zamknie to zadanie).
          </p>
          {confirmEmpty ? (
            <div className="flex flex-wrap items-center gap-2" role="alert">
              <span className="text-xs text-amber-800 dark:text-amber-300">Projekt jest pusty — przekazać go mimo to?</span>
              <Button type="button" size="sm" variant="outline" className="h-11 md:h-8" disabled={busy} onClick={() => void markDone(true)} data-testid="lead-request-done-force">
                Tak, przekaż pusty
              </Button>
              <Button type="button" size="sm" variant="ghost" className="h-11 md:h-8" disabled={busy} onClick={() => setConfirmEmpty(false)}>
                Wróć do rysowania
              </Button>
            </div>
          ) : (
            <Button type="button" size="sm" className="h-11 md:h-8" disabled={busy} onClick={() => void markDone()} data-testid="lead-request-done">
              {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-4 w-4" />}
              Oznacz projekt jako gotowy
            </Button>
          )}
        </div>
      )}
      {pending && !drafting && canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" className="h-11 md:h-8" disabled={busy} onClick={() => void create()} data-testid="lead-request-create-project">
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <PencilRuler className="mr-1.5 h-4 w-4" />}
            Załóż projekt dla szansy
          </Button>
          {!attachOpen && (
            <button type="button" className="min-h-[44px] text-xs text-primary hover:underline md:min-h-0" onClick={() => void openAttach()}>
              albo podepnij istniejący projekt
            </button>
          )}
        </div>
      )}
      {pending && !drafting && canWrite && attachOpen && (
        <div className="flex flex-wrap items-center gap-2" data-testid="lead-request-attach">
          <select
            className={cn("h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm md:h-8")}
            value={attachId}
            onChange={(e) => setAttachId(e.target.value)}
            aria-label="Projekt do podpięcia"
          >
            <option value="">{candidates == null ? "Wczytuję projekty…" : candidates.length ? "— wybierz projekt bez szansy —" : "Brak wolnych projektów"}</option>
            {(candidates ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.cameras} kam.{p.objectId != null && p.objectId === l.objectId ? " · ten obiekt" : ""}
              </option>
            ))}
          </select>
          <Button type="button" size="sm" variant="outline" className="h-11 md:h-8" disabled={busy || !attachId} onClick={() => void create(Number(attachId))}>
            Podepnij
          </Button>
        </div>
      )}
      {!pending && item.status === "done" && (
        <p className="text-xs text-muted-foreground">Handlowiec widzi projekt na karcie szansy.</p>
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default LeadRequestEventCard;
