/** Pasek komunikatu modułu handlowego (`emitSalesNotice`) — z zamknięciem. */
import { Info, X } from "lucide-react";
import { emitSalesNotice, useSalesNotice } from "@/lib/salesNotice";

export function SalesNoticeBar() {
  const msg = useSalesNotice();
  if (!msg) return null;
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-200"
      role="status"
      data-testid="sales-notice"
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{msg}</span>
      <button
        type="button"
        onClick={() => emitSalesNotice(null)}
        className="-my-1 -mr-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded hover:bg-sky-100 dark:hover:bg-sky-900/40"
        aria-label="Zamknij komunikat"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

export default SalesNoticeBar;
