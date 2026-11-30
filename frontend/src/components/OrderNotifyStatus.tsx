/**
 * Karta zlecenia → pasek „Powiadomienie o nowym zleceniu” (src/services/order-notify.ts).
 *
 *   wysłane     → „Powiadomienie wysłane do … · <data>”
 *   nieudane    → „Nie wysłano powiadomienia — <powód>” + „Ponów” (uprawnienie edycji zleceń) + „Szczegóły”
 *   w trakcie   → „Wysyłam powiadomienie…”, odświeża się sam do skutku (co 2 s przez pierwsze 20 s,
 *                 potem co 5 s); po 90 s: „Wysyłka trwa dłużej niż zwykle — odśwież” z przyciskiem (M5)
 *   przerwane   → jak nieudane (wpis „w toku” sprzed restartu serwera, M2) — „Ponów” dostępne
 *   brak próby  → nic (powiadomienia wyłączone albo zakres ich nie obejmuje)
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { BellRing, Loader2, RefreshCw, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  getOrderNotifyStatus,
  isMissingEndpoint,
  mailErrorDetail,
  retryOrderNotify,
  type OrderNotifyStatus as NotifyStatus,
} from "@/lib/api";
import { fmtDbDateTime as plDateTime } from "@/lib/dbTime";

/** Odpytywanie w trakcie wysyłki: co 2 s przez 20 s, potem co 5 s; po 90 s komunikat „trwa dłużej”. */
const FAST_POLL_MS = 2000;
const FAST_PHASE_MS = 20_000;
const SLOW_POLL_MS = 5000;
const SLOW_NOTICE_MS = 90_000;
const GIVE_UP_MS = 5 * 60_000;

export function OrderNotifyStatus({ orderId, canRetry }: { orderId: number; canRetry: boolean }) {
  const [status, setStatus] = useState<NotifyStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [retryError, setRetryError] = useState<{ message: string; detail: string | null } | null>(null);
  /** Od kiedy widzimy „w toku” (null = nie w toku). */
  const pendingSince = useRef<number | null>(null);
  const [slow, setSlow] = useState(false);

  const load = useCallback(() => {
    getOrderNotifyStatus(orderId)
      .then((s) => {
        if (s.inFlight) {
          if (pendingSince.current === null) pendingSince.current = Date.now();
        } else {
          pendingSince.current = null;
          setSlow(false);
        }
        setStatus(s);
      })
      .catch((e) => {
        if (!isMissingEndpoint(e)) console.error(e);
      });
  }, [orderId]);

  useEffect(() => {
    pendingSince.current = null;
    setSlow(false);
    load();
  }, [load]);

  // Wysyłka idzie w tle — odpytujemy do skutku (backend kończy każdą próbę najpóźniej po ~60 s,
  // a wpis przerwany restartem sam przechodzi w „nie wysłano”). Długo = komunikat, nie wieczne „Wysyłam…”.
  useEffect(() => {
    if (!status?.inFlight) return;
    const since = pendingSince.current ?? Date.now();
    const elapsed = Date.now() - since;
    if (elapsed >= SLOW_NOTICE_MS) setSlow(true);
    if (elapsed >= GIVE_UP_MS) return;
    const t = window.setTimeout(load, elapsed < FAST_PHASE_MS ? FAST_POLL_MS : SLOW_POLL_MS);
    return () => window.clearTimeout(t);
  }, [status, load]);

  if (!status) return null;
  const last = status.last;

  if (status.inFlight && !busy) {
    if (slow) {
      return (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          data-testid="order-notify-status"
          data-state="slow"
        >
          <span className="flex items-center gap-2">
            <BellRing className="h-4 w-4 shrink-0" aria-hidden /> Wysyłka powiadomienia trwa dłużej niż zwykle — odśwież za chwilę.
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 bg-white dark:bg-transparent"
            onClick={() => {
              pendingSince.current = Date.now();
              setSlow(false);
              load();
            }}
            data-testid="order-notify-refresh"
          >
            <RefreshCw className="mr-1 h-4 w-4" aria-hidden /> Odśwież
          </Button>
        </div>
      );
    }
    return (
      <div className="flex items-center gap-2 rounded-md border px-4 py-2 text-sm text-muted-foreground" data-testid="order-notify-status" data-state="pending">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Wysyłam powiadomienie o nowym zleceniu…
      </div>
    );
  }
  if (!last) return null;

  const retry = async () => {
    setBusy(true);
    setRetryError(null);
    try {
      await retryOrderNotify(orderId);
    } catch (e) {
      const raw = (e as { rawMessage?: string }).rawMessage ?? (e instanceof Error ? e.message : "Nie udało się ponowić");
      setRetryError({ message: raw, detail: mailErrorDetail(e) });
    } finally {
      setBusy(false);
      load();
    }
  };

  if (last.status === "sent") {
    return (
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
        data-testid="order-notify-status"
        data-state="sent"
      >
        <BellRing className="h-4 w-4 shrink-0" aria-hidden />
        <span>
          Powiadomienie o nowym zleceniu wysłane do <strong className="break-all">{last.to}</strong> · {plDateTime(last.at)}
          {last.userLabel ? ` (ponowił: ${last.userLabel})` : ""}
        </span>
      </div>
    );
  }

  const detail = retryError?.detail ?? last.detail;
  return (
    <div
      className="space-y-2 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
      data-testid="order-notify-status"
      data-state="failed"
      role="alert"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-start gap-2">
          <BellRing className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            <strong>Nie wysłano powiadomienia o nowym zleceniu</strong>
            {last.to ? <> na <span className="break-all">{last.to}</span></> : null} · {plDateTime(last.at)}
            <br />
            {retryError?.message ?? last.message ?? "Nieznany błąd"}
          </span>
        </span>
        {canRetry && !status.retryBlocked && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 bg-white dark:bg-transparent"
            disabled={busy}
            onClick={() => void retry()}
            data-testid="order-notify-retry"
          >
            {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden /> : <RotateCw className="mr-1 h-4 w-4" aria-hidden />}
            Ponów
          </Button>
        )}
      </div>
      {canRetry && status.retryBlocked && (
        <p className="text-xs" data-testid="order-notify-retry-blocked">
          Ponowienie niedostępne: {status.retryBlocked}.
        </p>
      )}
      {detail && (
        <details className="text-xs">
          <summary className="cursor-pointer select-none">Szczegóły</summary>
          <code className="mt-1 block whitespace-pre-wrap break-all rounded bg-white/70 px-2 py-1 dark:bg-black/30">{detail}</code>
        </details>
      )}
    </div>
  );
}
