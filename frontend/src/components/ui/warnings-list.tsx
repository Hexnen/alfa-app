import { AlertTriangle, X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Trwała lista ostrzeżeń z odpowiedzi API (`warnings[]` — `warningsOf` w `lib/api.ts`):
 * oferta z projektu, zlecenie z `POST /orders`. Nie znika sama — zamyka ją użytkownik
 * (`onDismiss`) albo zamknięcie okna, w którym stoi. Pusta lista = nic nie renderuje.
 */
export function WarningsList({
  warnings,
  title,
  onDismiss,
  className,
  testId,
}: {
  warnings: string[];
  title?: ReactNode;
  onDismiss?: () => void;
  className?: string;
  testId?: string;
}) {
  if (!warnings.length) return null;
  return (
    <div
      className={cn(
        "rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200",
        className
      )}
      role="status"
      data-testid={testId}
    >
      {(title || onDismiss) && (
        <div className="mb-1 flex items-start gap-2">
          {title && <p className="min-w-0 flex-1 font-medium">{title}</p>}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="-m-1 ml-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded hover:bg-amber-100 sm:h-7 sm:w-7 dark:hover:bg-amber-900/40"
              aria-label="Zamknij ostrzeżenia"
              data-testid={testId ? `${testId}-close` : undefined}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
      <ul className="space-y-1">
        {warnings.map((w) => (
          <li key={w} className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            {w}
          </li>
        ))}
      </ul>
    </div>
  );
}
