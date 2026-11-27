/**
 * „WPROWADŹ DO KARTOTEKI” NA ZLECENIU (Faza 2, R2; decyzja właściciela:
 * zmiany trafiają do kartoteki obiektu JAWNYM kliknięciem, nie przy zapisie).
 *
 * Zlecenie `kind = "zmiana"` (rozbudowa / dosprzedaż na istniejącym obiekcie)
 * niesie różnicę „było → będzie” (`serviceChanges`). Karta pokazuje ją zawsze;
 * przycisk otwiera podgląd tej samej tabelki z potwierdzeniem, a po zapisie
 * widać stan „wprowadzono {kiedy} · {kto}”. Nowe usługi i przyrost kamer
 * wchodzą jako OSOBNE okresy od daty zmiany (bez podwajania kamer).
 *
 * Uprawnienia jak trasa: `orders` edit ORAZ admin albo `objects` edit — reszta
 * widzi różnicę i informację, kto może ją wprowadzić.
 *
 * [zm. R3] 409 `SNAPSHOT_STALE`: kartoteka zmieniła się od wygranej (ktoś
 * poprawił obiekt albo zlecenie wskazuje inny obiekt). Pokazujemy powody,
 * AKTUALNY stan i NOWĄ różnicę liczoną od niego; zapis dopiero po świadomym
 * „Wprowadź tę różnicę” (`confirmCurrent` + `stateToken`). Pusta nowa różnica
 * = kartoteka ma już stan docelowy → „Oznacz jako wprowadzone”.
 *
 * [zm. R4, D3-9] 409 `REDUCTIONS_NEED_CONFIRM`: różnica OBNIŻA warunki (niższy
 * abonament, mniej kamer, usunięta usługa, krótsza umowa) — lista na czerwono
 * i drugi, świadomy klik „Potwierdzam obniżki” (`confirmReductions: true`).
 *
 * I6 (bughunt 2026-11, ekipa A): 409 `APPLY_BEFORE_EFFECTIVE` — zmiana obowiązuje od
 * daty w przyszłości, a kwoty obiektu nie są okresowe (wprowadzenie dziś zmieniłoby
 * je od razu). Pokazujemy datę i świadome „Wprowadź mimo to” (`confirmEarly: true`);
 * łączy się z potwierdzeniem obniżek i nowej różnicy.
 *
 * Ekipa K2 (kontrakt ekipy L2): migawka może mieć `applied` (ostatnie wprowadzenie) i `correction`
 * (ostatnio wprowadzone → bieżące warunki). Gdy `appliedAt == null` i jest niepusta korekta, zlecenie było
 * już wprowadzone, a do kartoteki wchodzi TYLKO korekta — karta i okno pokazują `correction` (etykiety +
 * tabela), główna tabela zostaje jako „było → będzie” od wygranej. Stary kształt (bez tych pól) bez zmian.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowRightLeft, CheckCircle2, DatabaseZap, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ServiceChangesTable } from "@/components/sales/ServiceChangesTable";
import { usePerms } from "@/auth/permissions";
import {
  applyOrderToObject,
  apiErrorBody,
  apiErrorCode,
  apiErrorStatus,
  type Order,
  type OrderApplyReductions,
  type OrderApplyStale,
} from "@/lib/api";
import { fmtTimestamp } from "@/lib/calendar-labels";
import { formatDate, humanizeIsoInText, todayIsoLocal } from "@/lib/utils";

export function OrderApplyToObject({ order, onApplied }: { order: Order; onApplied: () => void }) {
  const { canEdit, isAdmin } = usePerms();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 409 SNAPSHOT_STALE — aktualny stan kartoteki i nowa różnica do potwierdzenia. */
  const [stale, setStale] = useState<OrderApplyStale | null>(null);
  /** [zm. R4] 409 REDUCTIONS_NEED_CONFIRM — obniżki do jawnego potwierdzenia. */
  const [reductions, setReductions] = useState<OrderApplyReductions | null>(null);
  /** I6: 409 APPLY_BEFORE_EFFECTIVE — data, od której obowiązuje zmiana (do świadomego potwierdzenia). */
  const [early, setEarly] = useState<string | null>(null);
  const changes = order.serviceChanges ?? null;
  if (order.kind !== "zmiana" || !changes) return null;

  const canApply = canEdit("orders") && (isAdmin || canEdit("objects"));
  const applied = !!order.appliedAt;
  /** L2: korekta po wcześniejszym wprowadzeniu — to (a nie pełna różnica od wygranej) wejdzie do kartoteki. */
  const correction = !applied && changes.correction && !changes.correction.empty ? changes.correction : null;
  /** Różnica, którą faktycznie wprowadza „Wprowadź do kartoteki”. */
  const toApply = correction ?? changes;

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      await applyOrderToObject(order.id, {
        ...(stale ? { confirmCurrent: true as const, stateToken: stale.stateToken } : {}),
        ...(reductions ? { confirmReductions: true as const } : {}),
        ...(early ? { confirmEarly: true as const } : {}),
      });
      setOpen(false);
      setStale(null);
      setReductions(null);
      setEarly(null);
      onApplied();
    } catch (e) {
      if (apiErrorStatus(e) === 409 && apiErrorCode(e) === "APPLY_BEFORE_EFFECTIVE") {
        const body = apiErrorBody(e);
        setError(null);
        setEarly(typeof body?.effectiveDate === "string" ? body.effectiveDate : toApply.effectiveDate);
        return;
      }
      if (apiErrorStatus(e) === 409 && apiErrorCode(e) === "REDUCTIONS_NEED_CONFIRM") {
        const body = apiErrorBody(e) as unknown as OrderApplyReductions | null;
        if (body?.reductions?.length) {
          setError(null);
          setReductions(body);
          return;
        }
      }
      if (apiErrorStatus(e) === 409 && apiErrorCode(e) === "SNAPSHOT_STALE") {
        const body = apiErrorBody(e) as unknown as OrderApplyStale | null;
        if (body?.changes && body.stateToken) {
          // Drugi 409 po potwierdzeniu = stan zmienił się jeszcze raz — pokazujemy świeży.
          setError(stale ? "Kartoteka zmieniła się ponownie — sprawdź nową różnicę." : null);
          setStale(body);
          return;
        }
      }
      setError(
        apiErrorStatus(e) === 403
          ? "Do kartoteki obiektów wprowadza osoba z prawem edycji obiektów."
          : e instanceof Error
            ? humanizeIsoInText(e.message)
            : "Nie udało się wprowadzić zmian do kartoteki."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="order-service-changes">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2">
          <ArrowRightLeft className="h-5 w-5 text-indigo-600" />
          Zmiana na obiekcie: było → będzie
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <ServiceChangesTable
          before={changes.before}
          after={changes.after}
          effectiveDate={changes.effectiveDate}
          {...(changes.applied ? { beforeLabel: "Przed zleceniem", afterLabel: "Wg zlecenia" } : {})}
          testId="order-changes"
        />
        {applied ? (
          <p
            className="flex flex-wrap items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200"
            data-testid="order-applied"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            Wprowadzono do kartoteki {fmtTimestamp(order.appliedAt as string)}
            {order.appliedByLabel ? ` · ${order.appliedByLabel}` : ""}
            {/* N2 (T1): anulowanie nie cofa kartoteki — mówimy to przy anulowanym zleceniu. */}
            {order.status === "cancelled" && (
              <span className="font-medium" data-testid="order-applied-cancelled">
                {" "}· zlecenie anulowane — anulowanie nie cofa zmian w kartotece; warunki na karcie mogą różnić się od kartoteki
              </span>
            )}
            {order.objectId != null && (
              <Link to={`/objects/${order.objectId}`} className="inline-flex items-center gap-1 font-medium underline underline-offset-2">
                Kartoteka obiektu <ExternalLink className="h-3 w-3" />
              </Link>
            )}
          </p>
        ) : !correction && changes.empty ? (
          <p className="text-sm text-muted-foreground">Zlecenie nie zmienia usług obiektu — nie ma czego wprowadzać.</p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
            {correction ? (
              <span className="min-w-0" data-testid="order-correction">
                Zlecenie było już wprowadzone do kartoteki
                {changes.applied?.at ? ` (${fmtTimestamp(changes.applied.at)})` : ""} — do wprowadzenia zostaje:{" "}
                <span className="font-medium" data-testid="order-correction-labels">
                  {correction.labels.length ? correction.labels.join("; ") : "zmiana warunków"}
                </span>
                . Zmiana wejdzie od {formatDate(correction.effectiveDate)}.
                {correction.effectiveDate > todayIsoLocal() && " Najlepiej wprowadzić ją w tym dniu."}
              </span>
            ) : (
              <span>
                Kartoteka obiektu pokazuje jeszcze stan „było”. Zmiany wejdą od {formatDate(changes.effectiveDate)}.
                {changes.effectiveDate > todayIsoLocal() && " Najlepiej wprowadzić je w tym dniu."}
              </span>
            )}
            {canApply ? (
              <Button className="h-11 md:h-9" onClick={() => setOpen(true)} data-testid="order-apply-open">
                <DatabaseZap className="mr-1.5 h-4 w-4" /> Wprowadź do kartoteki
              </Button>
            ) : (
              <span className="text-xs">Wprowadza osoba z prawem edycji obiektów.</span>
            )}
          </div>
        )}
      </CardContent>

      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (busy) return;
          setOpen(o);
          if (!o) {
            setStale(null);
            setReductions(null);
            setEarly(null);
            setError(null);
          }
        }}
      >
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl" data-testid="order-apply-dialog">
          <DialogHeader>
            <DialogTitle>
              {stale
                ? changes.applied
                  ? "Kartoteka zmieniła się od ostatniego wprowadzenia"
                  : "Kartoteka zmieniła się od wygranej"
                : correction
                  ? "Wprowadzić korektę do kartoteki?"
                  : "Wprowadzić zmiany do kartoteki?"}
            </DialogTitle>
            <DialogDescription>
              {stale
                ? `Ktoś zmienił obiekt ${changes.applied ? "po ostatnim wprowadzeniu zlecenia" : "po wygranej"}. Poniżej aktualny stan kartoteki i różnica policzona od niego — wprowadzimy tylko ją, ręczne zmiany w innych liniach zostają.`
                : correction
                  ? `${order.objectName} · od ${formatDate(correction.effectiveDate)}. Zlecenie było już wprowadzone — wprowadzimy tylko zmianę warunków od ostatniego wprowadzenia (tabela poniżej: ostatnio wprowadzone → teraz). Wpis trafi do historii obiektu.`
                  : `${order.objectName} · od ${formatDate(changes.effectiveDate)}. Nowe usługi i przyrost kamer dopiszemy jako osobne okresy (obecne zostają), kwoty i koniec umowy — jak w kolumnie „po zmianie”. Wpis trafi do historii obiektu. Późniejszą zmianę warunków zlecenia wprowadzisz jako korektę.`}
            </DialogDescription>
          </DialogHeader>
          {stale ? (
            <div className="space-y-3" data-testid="order-apply-stale">
              {stale.reasons.length > 0 && (
                <ul className="space-y-0.5 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                  {stale.reasons.map((r) => (
                    <li key={r}>• {r}</li>
                  ))}
                </ul>
              )}
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Aktualna kartoteka → po wprowadzeniu</p>
              <ServiceChangesTable
                before={stale.current}
                after={stale.changes.after}
                effectiveDate={stale.changes.effectiveDate}
                testId="order-apply-stale-changes"
              />
              {stale.changes.empty && (
                <p className="text-sm text-muted-foreground">Kartoteka ma już stan docelowy ze zlecenia — wystarczy oznaczyć zlecenie jako wprowadzone.</p>
              )}
            </div>
          ) : correction ? (
            <ServiceChangesTable
              before={correction.before}
              after={correction.after}
              effectiveDate={correction.effectiveDate}
              beforeLabel="Ostatnio wprowadzone"
              afterLabel="Teraz"
              testId="order-apply-correction"
            />
          ) : (
            <ServiceChangesTable before={changes.before} after={changes.after} effectiveDate={changes.effectiveDate} testId="order-apply-changes" />
          )}
          {reductions && (
            <div
              className="space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-sm text-destructive"
              role="alert"
              data-testid="order-apply-reductions"
            >
              <p className="font-medium">To zlecenie OBNIŻA warunki na obiekcie — sprawdź, zanim wprowadzisz:</p>
              <ul className="space-y-0.5">
                {reductions.reductions.map((r) => (
                  <li key={r}>• {r}</li>
                ))}
              </ul>
            </div>
          )}
          {early && (
            <div
              className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
              role="alert"
              data-testid="order-apply-early"
            >
              <p className="font-medium">Zmiana obowiązuje dopiero od {formatDate(early)}.</p>
              {/* T1-Ś2: tak działa wprowadzenie (src/routes/orders.ts apply-to-object): kwoty i koniec umowy od razu,
                  usługi i kamery jako okresy od daty zmiany (lista/CMA do tego dnia pokazują stan obecny). */}
              <p>
                Wprowadzenie dziś od razu zmieni kwoty abonamentu i koniec umowy (także w analityce i abonamencie).
                Nowe usługi i kamery wejdą jako okresy od {formatDate(early)} — do tego dnia lista obiektów i CMA
                pokazują obecny stan. Zwykle wprowadza się zmianę w dniu zmiany albo później.
              </p>
            </div>
          )}
          {error && (
            <p className="flex items-start gap-1.5 text-sm text-destructive" role="alert">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" className="h-11 sm:h-9" onClick={() => setOpen(false)} disabled={busy}>
              Anuluj
            </Button>
            <Button
              className="h-11 sm:h-9"
              variant={reductions || early ? "destructive" : "default"}
              onClick={() => void apply()}
              disabled={busy}
              data-testid="order-apply-confirm"
            >
              {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <DatabaseZap className="mr-1.5 h-4 w-4" />}
              {reductions
                ? early
                  ? "Potwierdzam obniżki — wprowadź mimo to"
                  : "Potwierdzam obniżki — wprowadź"
                : early
                  ? "Wprowadź mimo to"
                : stale
                  ? stale.changes.empty
                    ? "Oznacz jako wprowadzone"
                    : "Wprowadź tę różnicę"
                  : "Wprowadź do kartoteki"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

export default OrderApplyToObject;
