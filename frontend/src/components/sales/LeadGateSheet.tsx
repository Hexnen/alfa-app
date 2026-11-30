/**
 * ARKUSZ BRAKÓW — „Przenieś do X” po odmowie bramki (Faza 2, makieta
 * ADWERSARZ-3-UX §4.4).
 *
 * Otwiera się, gdy backend odmówi zmiany etapu (`400 STAGE_GATE` z
 * `missingItems`) — z dowolnego miejsca: stepper karty, kanban (drop),
 * „Przenieś do…”, lista. Pokazuje WYŁĄCZNIE braki etapu docelowego (czerwone,
 * bo to już po nieudanej próbie), każdy z edycją w miejscu, i kończy
 * przeniesienie JEDNYM zapisem „Zapisz i przenieś”: kontakty/obiekt idą swoimi
 * trasami, pola szansy razem ze zmianą etapu w jednym `PUT` (bramka liczy się
 * raz, na komplecie). Gdy coś dalej brakuje — wpisane pola szansy zapisujemy
 * zwykłym zapisem (nic nie przepada), a arkusz pokazuje nową listę.
 *
 * Wyjście awaryjne: „Przenieś tylko do Y” — najdalszy etap spełniony bez
 * dopisywania (`readiness.maxStage`). Telefon: arkusz od dołu na pełną
 * wysokość, przyklejona stopka z akcją, pola 44 px.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRightLeft, Check, Loader2, Lock, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { leadsApi, type Lead, type LeadDetail, type LeadStage, type ReadinessItem } from "@/lib/api";
import { LEAD_STAGE_META } from "@/lib/sales-labels";
import { STAGE_INDEX, fallbackStage, missingCountLabel, stageGateOf } from "@/lib/leadReadiness";
import { ReadinessField } from "./ReadinessField";
import { applyFieldPatches, type FieldPatch } from "@/lib/leadFieldPatches";
import { cn } from "@/lib/utils";
import { useBackToClose, useUnloadGuard } from "@/lib/useSheetGuards";

export interface LeadGateSheetProps {
  open: boolean;
  leadId: number;
  /** Karta szansy ma już pełne dane — bez dodatkowego `GET`. */
  initialLead?: LeadDetail | null;
  target: LeadStage;
  /** Braki z odpowiedzi 400; null = weź `readiness.missing` (gdy cel = następny etap). */
  items: ReadinessItem[] | null;
  /**
   * Zamknięcie bez przejścia. `changed` = arkusz zdążył coś zapisać (pole zapisane od razu,
   * częściowy zapis po odmowie bramki) — rodzic ma przeładować kartę, inaczej pokazuje stan sprzed.
   */
  onClose: (changed?: boolean) => void;
  /** Po przeniesieniu (albo zapisie bez przeniesienia — `moved=false`). */
  onDone: (lead: Lead | null, moved: boolean) => void;
  /** Cel „wygrany” — po uzupełnieniu otwiera arkusz wygranej (jedne drzwi). */
  onWin?: () => void;
  onAction?: (kind: "createOffer" | "edit") => void;
}

export function LeadGateSheet({ open, leadId, initialLead, target, items: initialItems, onClose, onDone, onWin, onAction }: LeadGateSheetProps) {
  const [lead, setLead] = useState<LeadDetail | null>(initialLead ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [items, setItems] = useState<ReadinessItem[] | null>(initialItems);
  const [patches, setPatches] = useState<Record<string, FieldPatch | null>>({});
  const [done, setDone] = useState<Set<string>>(new Set());
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Pkt 1 (domknięcie 2026-11-28): czy coś już trafiło do bazy — zamknięcie ma wtedy odświeżyć kartę. */
  const savedRef = useRef(false);
  const close = () => onClose(savedRef.current);

  // Kanban i lista mają tylko skrót szansy — kontakty i obiekt dociągamy.
  useEffect(() => {
    if (!open || initialLead) return;
    let cancelled = false;
    leadsApi
      .get(leadId)
      .then((res) => !cancelled && setLead(res.data ?? null))
      .catch((e) => !cancelled && setLoadError(e instanceof Error ? e.message : "Nie udało się wczytać szansy."));
    return () => {
      cancelled = true;
    };
  }, [open, leadId, initialLead]);

  // Bez listy z 400: braki do następnego etapu z `readiness`.
  useEffect(() => {
    if (items != null || !lead) return;
    if (lead.readiness && lead.readiness.nextStage === target) setItems(lead.readiness.missing);
    else setItems([]);
  }, [items, lead, target]);

  const meta = LEAD_STAGE_META[target];
  const toWin = target === "wygrany";
  const list = useMemo(() => items ?? [], [items]);
  const stages = useMemo(() => [...new Set(list.map((i) => i.stage))], [list]);
  /*
   * Adres rozpoznany z pinezki wskazanej w tym arkuszu (QA W2). Pinezka i tak
   * zapisuje go razem ze sobą, więc „Adres obiektu” jest wtedy spełniony —
   * a jego pole pokazuje, co się zapisze (bez przepisywania ulicy i miasta).
   */
  const pinAddress = useMemo(() => {
    const p = patches.objectPin;
    if (!p || (p.kind !== "lead" && p.kind !== "object")) return null;
    const d = p.data as { address?: string | null; city?: string | null };
    return d.address ? { address: d.address, city: d.city ?? "" } : null;
  }, [patches]);
  const isOk = (key: string) => done.has(key) || patches[key] != null || (key === "objectAddress" && pinAddress != null);
  const ready = list.length > 0 && list.every((i) => isOk(i.key));
  const remaining = list.filter((i) => !isOk(i.key)).length;
  const dirty = Object.values(patches).some((p) => p != null);
  /** Zamknięcie z wpisanymi danymi — pytamy, zamiast gubić rodzaj/pinezkę/typ (QA W2). */
  const [confirmClose, setConfirmClose] = useState(false);
  const requestClose = () => {
    if (busy) return;
    if (dirty) setConfirmClose(true);
    else close();
  };
  /*
   * H3 (bughunt 2026-11): „wstecz” (Android: sprzętowy) zamyka arkusz zamiast przenosić
   * na listę szans — z wpisanymi uzupełnieniami pyta jak „Anuluj”; odświeżenie strony
   * z wpisanymi danymi pyta przeglądarka. (Szkic w sessionStorage odrzucony: pola
   * arkusza trzymają stan we własnych komponentach — patrz NAPRAWY, ekipa C.)
   */
  useBackToClose(open, () => {
    if (busy) return true;
    if (dirty) {
      setConfirmClose(true);
      return true;
    }
    close();
    return false;
  });
  useUnloadGuard(open && dirty);
  const saveWithoutMove = async () => {
    if (!lead) return;
    setBusy(true);
    setError(null);
    try {
      const res = await applyFieldPatches(lead, Object.values(patches).filter((p): p is FieldPatch => p != null));
      onDone(res, false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać.");
      setConfirmClose(false);
    } finally {
      setBusy(false);
    }
  };
  const fallback = lead ? fallbackStage(lead, target) : null;
  /*
   * Częściowy komplet: np. do „Oferty” brakuje wizji (uzupełnione) i oferty
   * (której arkusz nie zrobi) — „Zapisz i przenieś do „Wizja”” zamiast ślepego
   * zaułka. Najdalszy etap z listy, którego braki (i wcześniejsze) są wpisane.
   */
  const partial = useMemo<LeadStage | null>(() => {
    if (ready || toWin || !lead) return null;
    let best: LeadStage | null = null;
    for (const st of [...stages].sort((a, b) => STAGE_INDEX[a] - STAGE_INDEX[b])) {
      const ok = list.filter((i) => i.stage === st).every((i) => isOk(i.key));
      if (!ok) break;
      best = st;
    }
    if (!best || STAGE_INDEX[best] <= STAGE_INDEX[lead.stage] || STAGE_INDEX[best] >= STAGE_INDEX[target]) return null;
    return best;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, toWin, lead, stages, list, done, patches, target, pinAddress]);

  const submit = async (to: LeadStage = target) => {
    if (!lead) return;
    setBusy(true);
    setError(null);
    const all = Object.values(patches).filter((p): p is FieldPatch => p != null);
    try {
      if (toWin) {
        // „Wygrany” wyłącznie przez arkusz wygranej — tu tylko zapis braków.
        const res = await applyFieldPatches(lead, all);
        onDone(res, false);
        onWin?.();
        return;
      }
      const res = await applyFieldPatches(lead, all, to);
      onDone(res, true);
    } catch (e) {
      const gate = stageGateOf(e);
      if (gate) {
        // Pola szansy z nieudanego PUT nie mogą przepaść — zapis bez zmiany etapu.
        const leadOnly = all.filter((p) => p.kind === "lead");
        if (leadOnly.length) {
          try {
            await applyFieldPatches(lead, leadOnly);
          } catch {
            /* komunikat bramki poniżej wystarczy */
          }
        }
        setItems(gate.items);
        setError(gate.message);
      } else {
        setError(e instanceof Error ? e.message : "Nie udało się zapisać.");
      }
      // Kontakty/obiekt (i pola szansy powyżej) mogły już trafić do bazy — karta pod spodem do odświeżenia.
      savedRef.current = true;
      // Kontakty/obiekt już zapisane — czyścimy szkice, żeby nie dublować przy ponownej próbie.
      setPatches({});
      setDone(new Set());
      setAttempt((n) => n + 1);
      try {
        const fresh = await leadsApi.get(lead.id);
        if (fresh.data) setLead(fresh.data);
      } catch {
        /* zostaje stary skrót */
      }
    } finally {
      setBusy(false);
    }
  };

  const moveFallback = async () => {
    if (!lead || !fallback) return;
    setBusy(true);
    setError(null);
    try {
      const res = await leadsApi.setStage(lead.id, { stage: fallback });
      onDone(res.data ?? null, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się przenieść.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && requestClose()}>
      <DialogContent
        className={cn(
          "bottom-0 top-auto flex max-h-[92dvh] w-full max-w-none translate-y-0 flex-col gap-0 rounded-b-none rounded-t-xl p-0",
          "data-[state=open]:slide-in-from-bottom-4 sm:bottom-auto sm:top-[50%] sm:max-h-[90vh] sm:max-w-lg sm:translate-y-[-50%] sm:rounded-lg"
        )}
        data-testid="lead-gate-sheet"
      >
        <DialogHeader className="border-b px-4 py-3 pr-12 text-left">
          <DialogTitle className="flex items-center gap-2">
            {toWin ? <Trophy className="h-4 w-4 text-emerald-600" /> : <ArrowRightLeft className="h-4 w-4" />}
            {toWin ? "Przed wygraną" : `Przenieś do „${meta?.label ?? target}”`}
          </DialogTitle>
          <DialogDescription className="truncate">
            {lead?.title ?? "Szansa"}
            {list.length > 0 ? ` · brakuje ${missingCountLabel(list.length)}` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3" data-testid="lead-gate-body">
          {loadError && (
            <p className="flex items-start gap-1.5 text-sm text-destructive" role="alert">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {loadError}
            </p>
          )}
          {!lead || items == null ? (
            !loadError && (
              <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Sprawdzam, czego brakuje…
              </p>
            )
          ) : list.length === 0 ? (
            <p className="flex items-center gap-2 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
              <Check className="h-4 w-4" /> Komplet — możesz przenieść.
            </p>
          ) : (
            stages.map((st) => (
              <div key={`${st}-${attempt}`} className="space-y-3">
                {stages.length > 1 && (
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <Lock className="h-3 w-3" /> Etap „{LEAD_STAGE_META[st]?.label ?? st}”
                  </p>
                )}
                {list
                  .filter((i) => i.stage === st)
                  .map((it) => {
                    const ok = isOk(it.key);
                    return (
                      <div key={`${it.key}-${it.contactId ?? ""}-${attempt}`} className="space-y-1.5" data-testid={`lead-gate-item-${it.key}`}>
                        <p className={cn("flex items-center gap-1.5 text-sm font-medium", ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>
                          {ok ? <Check className="h-4 w-4 shrink-0" /> : <span className="h-2 w-2 shrink-0 rounded-full bg-destructive" aria-hidden />}
                          {it.label}
                        </p>
                        {it.hint && <p className="text-[11px] text-muted-foreground">{it.hint}</p>}
                        <ReadinessField
                          item={it}
                          lead={lead}
                          mode="draft"
                          invalid={!ok && attempt > 0}
                          linkedAddress={it.key === "objectAddress" ? pinAddress : null}
                          onPatch={(k, p) => setPatches((m) => ({ ...m, [k]: p }))}
                          onSaved={(_l, k) => {
                            savedRef.current = true;
                            setDone((s) => new Set(s).add(k));
                          }}
                          onAction={(kind) => {
                            close();
                            onAction?.(kind);
                          }}
                        />
                      </div>
                    );
                  })}
              </div>
            ))
          )}
        </div>

        <div className="space-y-2 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {confirmClose && (
            <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200" role="alertdialog" data-testid="lead-gate-confirm-close">
              <p>Masz wpisane uzupełnienia. Zapisać je bez przenoszenia szansy?</p>
              <div className="flex flex-wrap gap-2">
                <Button className="h-11 sm:h-9" disabled={busy} onClick={() => void saveWithoutMove()} data-testid="lead-gate-save-only">
                  {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Check className="mr-1.5 h-4 w-4" />} Zapisz bez przenoszenia
                </Button>
                <Button variant="outline" className="h-11 sm:h-9" disabled={busy} onClick={close}>
                  Odrzuć
                </Button>
                <Button variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={() => setConfirmClose(false)}>
                  Wróć
                </Button>
              </div>
            </div>
          )}
          {error && (
            <p className="flex items-start gap-1.5 text-sm text-destructive" role="alert" data-testid="lead-gate-error">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
            </p>
          )}
          <Button
            className="h-11 w-full sm:h-10"
            disabled={busy || !lead || items == null || (list.length > 0 && !ready)}
            onClick={() => void submit()}
            data-testid="lead-gate-submit"
          >
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : toWin ? <Trophy className="mr-1.5 h-4 w-4" /> : <Check className="mr-1.5 h-4 w-4" />}
            {toWin ? "Zapisz i przejdź do wygranej" : list.length === 0 ? `Przenieś do „${meta?.label}”` : "Zapisz i przenieś"}
            {list.length > 0 && !ready && <span className="ml-1.5 opacity-80">(brakuje {remaining})</span>}
          </Button>
          {partial && (
            <Button
              variant="outline"
              className="h-11 w-full sm:h-10"
              disabled={busy}
              onClick={() => void submit(partial)}
              data-testid="lead-gate-partial"
            >
              Zapisz i przenieś do „{LEAD_STAGE_META[partial]?.label}”
            </Button>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {fallback && !toWin && !partial ? (
              <button
                type="button"
                className="min-h-[44px] text-left text-sm text-primary hover:underline sm:min-h-0"
                onClick={() => void moveFallback()}
                disabled={busy}
                data-testid="lead-gate-fallback"
              >
                Przenieś tylko do „{LEAD_STAGE_META[fallback]?.label}” ›
              </button>
            ) : (
              <span />
            )}
            <Button variant="ghost" className="h-11 sm:h-9" onClick={requestClose} disabled={busy}>
              Anuluj
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default LeadGateSheet;
