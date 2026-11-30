/**
 * ZMIANA ETAPU W JEDNYM MIEJSCU (Faza 2) — stepper karty, kanban, „Przenieś do…”
 * i lista wołają to samo `move(lead, stage)`:
 * — „przegrany” → pytanie o powód (rodzic), „wygrany” → arkusz wygranej (rodzic);
 * — reszta → `PATCH /leads/:id/stage`; odmowa bramki (`STAGE_GATE`) otwiera
 *   arkusz braków dla etapu docelowego (`LeadGateSheet`), z którego przeniesienie
 *   kończy się jednym zapisem. Inne odmowy (np. cofnięcie wygranej ze zleceniem)
 *   wracają jako komunikat.
 *
 * Zwykły zapis szansy nigdy tu nie trafia — bramka jest tylko przy zmianie etapu.
 */
import { useState, type ReactNode } from "react";
import { leadsApi, type Lead, type LeadDetail, type LeadStage, type ReadinessItem } from "@/lib/api";
import { stageGateOf } from "@/lib/leadReadiness";
import { LeadGateSheet } from "./LeadGateSheet";

interface GateState {
  lead: Lead;
  target: LeadStage;
  items: ReadinessItem[] | null;
}

export function useLeadStageMove({
  onChanged,
  onWin,
  onLost,
  onAction,
  detail,
}: {
  /** Po udanej zmianie (albo zapisie braków) — przeładuj widok. */
  onChanged: (lead: Lead | null) => void | Promise<void>;
  onWin: (lead: Lead) => void;
  onLost: (lead: Lead) => void;
  onAction?: (lead: Lead, kind: "createOffer" | "edit") => void;
  /** Karta szansy podaje pełne dane — arkusz nie musi ich dociągać. */
  detail?: LeadDetail | null;
}): {
  move: (lead: Lead, stage: LeadStage) => Promise<boolean>;
  /** Otwórz arkusz braków bez próby zapisu (np. „Uzupełnij” w panelu na telefonie). */
  openGate: (lead: Lead, target: LeadStage, items?: ReadinessItem[] | null) => void;
  error: string | null;
  clearError: () => void;
  busy: boolean;
  sheet: ReactNode;
} {
  const [gate, setGate] = useState<GateState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const move = async (lead: Lead, stage: LeadStage): Promise<boolean> => {
    if (stage === lead.stage) return false;
    if (stage === "przegrany") {
      onLost(lead);
      return false;
    }
    if (stage === "wygrany") {
      onWin(lead);
      return false;
    }
    // Braki do NASTĘPNEGO etapu front już zna (`readiness`) — arkusz od razu,
    // bez strzału, który i tak skończy się 400 STAGE_GATE (QA: konsola).
    // Dalsze etapy liczy bramka serwera (lista kumulatywna).
    const r = lead.readiness;
    if (r && r.nextStage === stage && r.missing.length > 0) {
      setError(null);
      setGate({ lead, target: stage, items: r.missing });
      return false;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await leadsApi.setStage(lead.id, { stage });
      await onChanged(res.data ?? null);
      return true;
    } catch (e) {
      const g = stageGateOf(e);
      if (g) {
        setGate({ lead, target: g.target ?? stage, items: g.items });
      } else {
        setError(e instanceof Error ? e.message : "Nie udało się zmienić etapu.");
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openGate = (lead: Lead, target: LeadStage, items: ReadinessItem[] | null = null) =>
    setGate({ lead, target, items });

  const sheet = gate ? (
    <LeadGateSheet
      open
      leadId={gate.lead.id}
      initialLead={detail && detail.id === gate.lead.id ? detail : null}
      target={gate.target}
      items={gate.items}
      onClose={(changed) => {
        setGate(null);
        // Pkt 1 (domknięcie 2026-11-28): arkusz coś zapisał, choć bez przejścia — odśwież kartę/listę.
        if (changed) void onChanged(null);
      }}
      onDone={(l) => {
        setGate(null);
        void onChanged(l);
      }}
      onWin={() => onWin(gate.lead)}
      onAction={(kind) => onAction?.(gate.lead, kind)}
    />
  ) : null;

  return { move, openGate, error, clearError: () => setError(null), busy, sheet };
}
