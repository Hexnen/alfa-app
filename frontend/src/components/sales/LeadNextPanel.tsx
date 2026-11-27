/**
 * PANEL „CO DALEJ” NA KARCIE SZANSY (Faza 2, slot `lead-co-dalej`; makiety
 * ADWERSARZ-3-UX §4.3/§4.4).
 *
 * Braki do NASTĘPNEGO etapu pochodzą z backendu (`lead.readiness`, R2) — front
 * ich nie liczy. Lokalnie trzymamy tylko „lustro” świeżo zapisanych pól
 * (zielony ✓ od razu po zapisie, zanim przeładowana karta przyniesie nowe
 * `readiness`).
 *
 * Desktop: lista braków z edycją W MIEJSCU (zapis pojedynczego pola), pasek
 * kompletności i jedna główna akcja etapu — aktywna dopiero przy komplecie.
 * Telefon (<768 px): sama lista braków + „Uzupełnij” otwierający arkusz z
 * brakami (ten sam co przy zmianie etapu), akcja w dolnym pasku karty.
 */
import { useMemo, useState } from "react";
import { ArrowRight, Check, ChevronDown, ChevronRight, FilePlus2, Lightbulb, ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { Lead, LeadDetail, LeadStage, ReadinessItem } from "@/lib/api";
import { LEAD_STAGE_META } from "@/lib/sales-labels";
import { STAGE_INDEX, missingCountLabel } from "@/lib/leadReadiness";
import { ReadinessField } from "./ReadinessField";
import { cn } from "@/lib/utils";

const WHERE_LABEL: Record<ReadinessItem["where"], string> = {
  szansa: "szansa",
  obiekt: "kartoteka obiektu",
  kontakt: "osoba kontaktowa",
  oferta: "oferta",
  wygrana: "do zlecenia",
};

export function LeadNextPanel({
  lead,
  editable,
  onSaved,
  onAdvance,
  onOpenSheet,
  onAction,
}: {
  lead: LeadDetail;
  editable: boolean;
  /** Po zapisie pola — rodzic przeładowuje kartę (nowe `readiness`). */
  onSaved: (lead: Lead | null) => void;
  /** Główna akcja przy komplecie: przejście na następny etap. */
  onAdvance: (stage: LeadStage) => void;
  /** @deprecated K7: przycisk wygranej jest tylko w nagłówku karty — panel go nie rysuje. */
  onWin?: () => void;
  /** Telefon: arkusz z samymi brakami. */
  onOpenSheet: (target: LeadStage, items: ReadinessItem[]) => void;
  onAction: (kind: "createOffer" | "edit") => void;
}) {
  const r = lead.readiness ?? null;
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const [hintsOpen, setHintsOpen] = useState(false);
  // Nowe `readiness` z backendu zastępuje lokalne lustro.
  const stamp = `${lead.updatedAt}|${r?.missing.map((m) => m.key).join(",") ?? ""}`;
  const [prevStamp, setPrevStamp] = useState(stamp);
  if (prevStamp !== stamp) {
    setPrevStamp(stamp);
    setSavedKeys(new Set());
  }

  const missing = useMemo(() => r?.missing ?? [], [r]);
  if (!r || !r.nextStage) return null;
  if (lead.stage === "wygrany" || lead.stage === "przegrany") return null;

  const next = r.nextStage;
  const nextLabel = next === "wygrany" ? "wygranej" : `„${LEAD_STAGE_META[next]?.label ?? next}”`;
  const open = missing.filter((m) => !savedKeys.has(m.key));
  const done = Math.min(r.total, r.done + (missing.length - open.length));
  const pct = r.total > 0 ? Math.round((done / r.total) * 100) : 100;
  const complete = open.length === 0;
  const hints = r.hints ?? [];

  const markSaved = (l: Lead | null, key: string) => {
    setSavedKeys((s) => new Set(s).add(key));
    onSaved(l);
  };

  /*
   * Komplet do następnego etapu, a szansa spełnia już dalszy (np. rozbudowa
   * z kartoteki ma od razu wszystko do „Wizji”) — jeden skok zamiast kroku po
   * kroku (QA D7). Wygrana zawsze przez arkusz, więc skaczemy najwyżej przed nią.
   */
  const jump =
    complete && r.maxStage && r.maxStage !== "wygrany" && r.maxStage !== "przegrany" && STAGE_INDEX[r.maxStage] > STAGE_INDEX[next]
      ? r.maxStage
      : null;
  const advanceTo = jump ?? next;
  const advanceLabel = jump ? `„${LEAD_STAGE_META[jump]?.label ?? jump}”` : nextLabel;
  /*
   * H8 (bughunt 2026-11): brakuje już tylko oferty — główną akcją jest „Zrób ofertę”,
   * a nie nieaktywne „Przejdź do „Oferta””. Jedna główna akcja na etap (plan v2).
   */
  const onlyOfferMissing =
    !complete && open.length > 0 && open.every((m) => m.key === "offer" || m.action?.kind === "createOffer");
  const mainAction = editable ? (
    onlyOfferMissing ? (
      <Button className="h-11 w-full md:h-9 md:w-auto" onClick={() => onAction("createOffer")} data-testid="lead-next-main">
        <FilePlus2 className="mr-1.5 h-4 w-4" /> Zrób ofertę
      </Button>
    ) : next === "wygrany" ? (
      /*
       * K7 (bughunt 2026-11-K): przed wygraną główną akcją karty jest już „Wygrana — utwórz zlecenie”
       * w nagłówku (i w dolnym pasku), a arkusz sam zbiera brakujące pola. Drugi, wyszarzony
       * przycisk tutaj dawał sprzeczny sygnał — zostaje tylko podpowiedź.
       */
      <p className="text-xs text-muted-foreground" data-testid="lead-next-win-hint">
        {complete ? "Wszystko gotowe — użyj" : "Te pola możesz też uzupełnić w arkuszu"} „
        {lead.kind === "odnowienie" ? "Wygrana — zmień warunki" : "Wygrana — utwórz zlecenie"}” (główny przycisk karty).
      </p>
    ) : (
      <Button className="h-11 w-full md:h-9 md:w-auto" disabled={!complete} onClick={() => onAdvance(advanceTo)} data-testid="lead-next-main">
        Przejdź do {advanceLabel} <ArrowRight className="ml-1.5 h-4 w-4" />
      </Button>
    )
  ) : null;

  return (
    <Card data-slot="lead-co-dalej" data-testid="lead-next-panel">
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            <ListChecks className="h-4 w-4 text-muted-foreground" /> Co dalej
          </p>
          <span className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground" data-testid="lead-next-progress">
            {done}/{r.total}
            <span className="relative h-2 w-28 overflow-hidden rounded-full bg-muted" aria-hidden>
              <span
                className={cn("absolute inset-y-0 left-0 rounded-full transition-all", complete ? "bg-emerald-500" : "bg-primary")}
                style={{ width: `${pct}%` }}
              />
            </span>
          </span>
        </div>

        {complete ? (
          <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400" data-testid="lead-next-complete">
            {/* H10: napis i przycisk mówią o tym samym etapie (skok do `maxStage`). */}
            <Check className="h-4 w-4" /> Komplet do {advanceLabel}
            {next !== "wygrany" ? " — możesz przejść dalej." : "."}
          </p>
        ) : (
          <p className="text-sm" data-testid="lead-next-summary">
            Do {nextLabel} brakuje <strong className="text-destructive">{missingCountLabel(open.length)}</strong>:
          </p>
        )}

        {/* Telefon: same etykiety + arkusz z brakami (pola 44 px w arkuszu). */}
        {!complete && (
          <div className="space-y-2 md:hidden">
            <ul className="space-y-1">
              {open.map((m) => (
                <li key={`${m.key}-${m.contactId ?? ""}`} className="flex items-start gap-2 text-sm text-destructive">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-destructive" aria-hidden />
                  {m.label}
                </li>
              ))}
            </ul>
            {editable && !onlyOfferMissing && (
              <Button variant="outline" className="h-11 w-full border-destructive/50" onClick={() => onOpenSheet(next, open)} data-testid="lead-next-fill">
                Uzupełnij ({open.length})
              </Button>
            )}
          </div>
        )}

        {/* Desktop: edycja w miejscu, pozycja po pozycji. */}
        {missing.length > 0 && (
          <ul className="hidden space-y-3 md:block" data-testid="lead-next-list">
            {missing.map((m) => {
              const ok = savedKeys.has(m.key);
              return (
                <li key={`${m.key}-${m.contactId ?? ""}`} className="grid gap-1.5 md:grid-cols-[14rem_minmax(0,1fr)] md:items-start" data-testid={`lead-next-item-${m.key}`}>
                  <div className="min-w-0 pt-1.5">
                    <p className={cn("flex items-center gap-1.5 text-sm font-medium", ok ? "text-emerald-700 line-through decoration-emerald-600/60 dark:text-emerald-400" : "text-destructive")}>
                      {ok ? <Check className="h-4 w-4 shrink-0" /> : <span className="h-2 w-2 shrink-0 rounded-full bg-destructive" aria-hidden />}
                      {m.label}
                    </p>
                    <p className="pl-5 text-[11px] text-muted-foreground">{m.hint ?? WHERE_LABEL[m.where]}</p>
                  </div>
                  {editable && !ok ? (
                    <ReadinessField item={m} lead={lead} mode="instant" onSaved={markSaved} onAction={onAction} />
                  ) : (
                    <span />
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {hints.length > 0 && (
          <div className="rounded-md border border-dashed p-2">
            <button
              type="button"
              className="flex min-h-[44px] w-full items-center gap-1.5 text-left text-xs text-muted-foreground md:min-h-0"
              onClick={() => setHintsOpen((o) => !o)}
              data-testid="lead-next-hints-toggle"
            >
              {hintsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              <Lightbulb className="h-3.5 w-3.5" /> Warto uzupełnić ({hints.length}) — nie blokuje
            </button>
            {hintsOpen && (
              <ul className="mt-2 space-y-3">
                {hints.map((h) => (
                  <li key={h.key} className="space-y-1">
                    <p className="text-sm">{h.label}</p>
                    {h.hint && <p className="text-[11px] text-muted-foreground">{h.hint}</p>}
                    {editable && <ReadinessField item={h} lead={lead} mode="instant" onSaved={(l) => onSaved(l)} onAction={onAction} />}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {mainAction && <div className="flex justify-end">{mainAction}</div>}
      </CardContent>
    </Card>
  );
}

export default LeadNextPanel;
