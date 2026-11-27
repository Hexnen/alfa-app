/**
 * Widok zakresu zlecenia na obiekcie z kartoteki — wspólny dla dialogu „Nowe zlecenie” (`OrderForm`) i kreatora
 * `/orders/formularz` (tryb „Rozszerzenie usługi”). Logika: `@/lib/orderTargetScope`.
 */
import type { ReactNode } from "react";
import { Check, ExternalLink, ShieldCheck } from "lucide-react";
import { isServicePeriodEnded, servicePeriodLabel } from "@/lib/utils";
import { SERVICE_REGISTRY } from "@/lib/serviceRegistry";
import type { OrderTargetScope } from "@/lib/orderTargetScope";

/**
 * Ramka „Usługi tego obiektu” + „Zakres po zleceniu (stan docelowy)”: okresy z kartoteki, chipy zakresu
 * (`order-target-svc-<usługa>`), podgląd „było → będzie” (`order-target-preview`). `children` — dodatkowa treść
 * pod listą okresów (np. kwoty obiektu w kreatorze, gdy użytkownik ma klucz Obiektów).
 */
export function OrderTargetScopePanel({
  scope,
  objectId,
  createdObjectOrder = false,
  amountTyped = false,
  children,
}: {
  scope: OrderTargetScope;
  objectId: number;
  /** Edycja zlecenia, które założyło obiekt (T1-Ś4) — zamiast chipów notka „popraw w kartotece”. */
  createdObjectOrder?: boolean;
  /** Czy wpisano kwotę abonamentu (tekst „zmieni się najwyżej kwota”). */
  amountTyped?: boolean;
  children?: ReactNode;
}) {
  const { linkedServices, linkedLoading, linkedState, targetKeys, toggleTargetKey, targetPreview } = scope;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2" data-testid="order-object-services">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium text-slate-700">
          <ShieldCheck className="h-4 w-4 text-indigo-500" />
          Usługi tego obiektu
        </span>
        <a
          href={`/objects/${objectId}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline"
          data-testid="order-object-link"
        >
          Kartoteka obiektu
          <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      </div>
      {linkedLoading && (
        <p className="text-sm text-slate-500" data-testid="order-object-services-loading">
          {linkedServices ? "Odświeżam usługi obiektu… (poniżej stan z poprzedniego wczytania)" : "Wczytywanie usług…"}
        </p>
      )}
      {linkedLoading && !linkedServices ? null : linkedServices && linkedServices.length > 0 ? (
        <ul className={`space-y-1 text-sm ${linkedLoading ? "opacity-60" : ""}`}>
          {linkedServices.map((s) => (
            <li key={s.id} className={isServicePeriodEnded(s) ? "text-slate-400 line-through" : "text-slate-700"}>
              {servicePeriodLabel(s)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate-500">Ten obiekt nie ma jeszcze zapisanych okresów usług.</p>
      )}
      {children}
      {createdObjectOrder ? (
        <p className="text-xs text-slate-500" data-testid="order-created-object-note">
          Obiekt założono z tego zlecenia — zmiany usług, kamer i kwot popraw w kartotece obiektu
          (edycja zlecenia nie zmienia kartoteki).
        </p>
      ) : (
        <div className="space-y-2 border-t border-slate-100 pt-2" data-testid="order-target-services">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Zakres po zleceniu (stan docelowy)</p>
          <div className="flex flex-wrap gap-1.5">
            {SERVICE_REGISTRY.map((d) => {
              const locked = linkedState.keys.includes(d.key);
              const on = targetKeys.includes(d.key);
              return (
                <button
                  key={d.key}
                  type="button"
                  disabled={locked || linkedLoading}
                  onClick={() => toggleTargetKey(d.key)}
                  aria-pressed={on}
                  title={locked ? "Usługa jest już w kartotece — zdejmuje się ją w kartotece obiektu" : on ? "Usuń z zakresu zlecenia" : "Dopisz usługę zleceniem"}
                  data-testid={`order-target-svc-${d.key}`}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                    on
                      ? locked
                        ? "border-slate-300 bg-slate-100 text-slate-600"
                        : "border-indigo-500 bg-indigo-50 text-indigo-700"
                      : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
                  }`}
                >
                  {on && <Check className="h-3 w-3" aria-hidden />}
                  {d.label}
                </button>
              );
            })}
          </div>
          <div className="rounded-md bg-slate-50 px-2.5 py-2 text-xs" data-testid="order-target-preview">
            <p className="font-medium text-slate-600">Było → będzie (usługi i kamery):</p>
            {targetPreview.length === 0 ? (
              <p className="text-slate-500" data-testid="order-target-none">
                Bez zmian usług i kamer{amountTyped ? " — zmieni się najwyżej kwota" : ""}.
              </p>
            ) : (
              <ul className="space-y-0.5">
                {targetPreview.map((l) => (
                  <li
                    key={l.text}
                    className={l.tone === "warn" ? "text-amber-700" : "text-indigo-700"}
                    data-testid={l.tone === "warn" ? "order-target-warn" : "order-target-line"}
                  >
                    {l.tone === "warn" ? "⚠ " : "+ "}
                    {l.text}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-slate-500">
              Kartoteka zmieni się dopiero po „Wprowadź do kartoteki” na karcie zlecenia (tam też kwoty i
              koniec umowy). Zlecenie tylko dopisuje — usługę zdejmiesz w kartotece obiektu.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
