/**
 * „Moje / Wszyscy" — zakres widoku dla całej sekcji Handlowy.
 *
 * Komponent jest tylko przełącznikiem; stan i jego trwałość mieszkają w hooku
 * `useSalesScope`, żeby Pulpit, Aktywności i Kontakty startowały na tym samym
 * ustawieniu (jeden klucz `alfa.handlowy.scope`, a nie klucz per ekran).
 *
 * WIDOCZNOŚĆ (docs/HANDLOWY-WIDOCZNOSC.md, src/lib/sales-scope.ts): zwykły handlowiec
 * widzi WYŁĄCZNIE swoje szanse, kontakty i wydarzenia — przycina to backend, więc
 * przełącznik nie miałby czego przełączać i jest ukryty. Zostaje tylko dla kont,
 * które widzą cały dział (admin, klucz `handlowy/wszystkie`), jako filtr — i tylko
 * gdy takie konto ma własny portfel (przypiętego handlowca).
 *
 * Handlowiec BEZ przypiętego konta widzi pusto — `SalesUnlinkedNotice` mówi mu,
 * dlaczego, zamiast zostawiać gołe „brak danych”.
 */
import { useCallback, useState } from "react";
import { Users, User, UserX } from "lucide-react";
import { useAuth, type AuthUser } from "@/auth/AuthProvider";
import { canView } from "@/auth/permissions";
import { tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Zakres widoku działu handlowego: portfel zalogowanego albo cała firma. */
export type SalesScope = "mine" | "all";

/**
 * Wspólny klucz zakresu dla wszystkich ekranów sekcji Handlowy (§5.11 planu).
 * Kalendarz handlowy trzyma jeszcze własny `alfa.handlowy.calendar.scope` —
 * przy okazji zmian w `CalendarPage` warto przepiąć go na ten hook.
 */
export const SALES_SCOPE_STORAGE_KEY = "alfa.handlowy.scope";

function readStored(key: string): SalesScope | null {
  try {
    const v = window.localStorage.getItem(key);
    return v === "mine" || v === "all" ? v : null;
  } catch {
    // Prywatny tryb przeglądarki albo zablokowany storage — pamięć jest miła,
    // ale nie jest warunkiem działania ekranu.
    return null;
  }
}

/** Klucz kierownika — lustro `SALES_ALL_KEY` z src/lib/sales-scope.ts. */
export const SALES_ALL_KEY = "handlowy/wszystkie";

/** Klucze czyniące konto „handlowcem” (zawężanym) — lustro `SALES_MODULE_KEYS`. */
const SALES_MODULE_KEYS = [
  "handlowy/pulpit",
  "handlowy/leady",
  "handlowy/kontakty",
  "handlowy/aktywnosci",
  "handlowy/kalendarz",
] as const;

/**
 * Czy konto widzi CAŁY dział handlowy — ta sama reguła co `seesAllSales` na backendzie
 * (admin, `handlowy/wszystkie`, albo konto bez żadnego klucza modułu handlowego).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function seesAllSales(user: AuthUser | null): boolean {
  if (!user) return false;
  if (user.role === "admin") return true;
  if (canView(user, SALES_ALL_KEY)) return true;
  return !SALES_MODULE_KEYS.some((k) => canView(user, k));
}

export interface SalesScopeState {
  scope: SalesScope;
  setScope: (next: SalesScope) => void;
  /** Handlowiec zalogowanego konta — `null`, gdy konto nie ma własnego portfela. */
  salespersonId: number | null;
  /** `true` = nie ma czego przełączać, przełącznika nie pokazujemy. */
  hidden: boolean;
  /** Konto widzi cały dział (kierownik/admin) — tylko wtedy przełącznik ma sens. */
  seesAll: boolean;
  /** Zwykły handlowiec bez przypiętego handlowca — backend zwraca mu pusto. */
  unlinked: boolean;
}

/**
 * Zakres „Moje / Wszyscy" dla ekranu handlowego.
 *
 * Zwykły handlowiec: `scope="all"` na sztywno i ukryty przełącznik — „wszystko,
 * co wolno mi widzieć” to i tak tylko jego portfel (backend), a filtr po samym
 * `salespersonId` zgubiłby wpisy, które utworzył dla kolegi.
 *
 * Kierownik/admin z własnym portfelem: domyślnie „Moje”, przełącznik widoczny.
 * Kierownik bez portfela: „Wszyscy” na sztywno (filtr „moje” byłby pusty).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useSalesScope(storageKey: string = SALES_SCOPE_STORAGE_KEY): SalesScopeState {
  const { user } = useAuth();
  const salespersonId = user?.salespersonId ?? null;
  const seesAll = seesAllSales(user);
  const [stored, setStored] = useState<SalesScope | null>(() => readStored(storageKey));

  const setScope = useCallback(
    (next: SalesScope) => {
      setStored(next);
      try {
        window.localStorage.setItem(storageKey, next);
      } catch {
        /* prywatny tryb / brak storage — ignoruj */
      }
    },
    [storageKey]
  );

  // Wyliczane, a nie trzymane w stanie: konto dolatuje z `/api/auth/me` już po
  // pierwszym renderze, a efekt „popraw stan po zalogowaniu" gubiłby wybór.
  const hidden = !seesAll || salespersonId == null;
  const scope: SalesScope = hidden ? "all" : (stored ?? "mine");
  return { scope, setScope, salespersonId, hidden, seesAll, unlinked: !!user && !seesAll && salespersonId == null };
}

/**
 * Komunikat dla handlowca bez przypiętego konta: zamiast pustych list bez słowa
 * wyjaśnienia — co się stało i kto to naprawi. Rodzic renderuje go, gdy
 * `useSalesScope().unlinked`.
 */
export function SalesUnlinkedNotice({ className, compact }: { className?: string; compact?: boolean }) {
  if (compact) {
    // Wersja do paska filtrów (kalendarz) — pełny tekst w dymku.
    return (
      <span
        role="status"
        data-testid="sales-unlinked-notice"
        {...tip(
          "Twoje konto nie jest przypięte do handlowca — widzisz tylko wydarzenia, które sam(a) utworzysz. Poproś administratora o przypięcie konta w słowniku Handlowcy."
        )}
        className={cn(
          "inline-flex h-7 items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 text-xs font-medium text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200 md:h-6",
          className
        )}
      >
        <UserX className="h-3.5 w-3.5" aria-hidden />
        Konto nieprzypięte do handlowca
      </span>
    );
  }
  return (
    <div
      role="status"
      data-testid="sales-unlinked-notice"
      className={cn(
        "flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200",
        className
      )}
    >
      <UserX className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div>
        <p className="font-medium">Twoje konto nie jest przypięte do handlowca</p>
        <p className="mt-0.5 text-amber-800/90 dark:text-amber-200/80">
          Widzisz tylko szanse, kontakty i wydarzenia, które sam(a) utworzysz. Żeby zobaczyć swój portfel,
          poproś administratora o przypięcie konta w słowniku Handlowcy.
        </p>
      </div>
    </div>
  );
}

/**
 * Przełącznik „Moje / Wszyscy”. Sam nie wie, co znaczy „moje” — strona ustawia
 * z niego filtr (w kalendarzu: przypisany handlowiec zalogowanego konta).
 * Konto bez przypiętego handlowca przełącznika nie dostaje (chowa go rodzic).
 */
export function SalesScopeToggle({
  value,
  onChange,
  className,
}: {
  value: SalesScope;
  onChange: (next: SalesScope) => void;
  className?: string;
}) {
  const opts: { key: SalesScope; label: string; icon: typeof Users; hint: string }[] = [
    { key: "mine", label: "Moje", icon: User, hint: "Tylko wydarzenia przypisane do mnie" },
    { key: "all", label: "Wszyscy", icon: Users, hint: "Wydarzenia całego działu handlowego" },
  ];
  return (
    <div
      className={cn("inline-flex rounded-full border bg-background p-0.5", className)}
      role="group"
      aria-label="Zakres: moje albo wszyscy"
      data-testid="sales-scope-toggle"
    >
      {opts.map((o) => {
        const active = value === o.key;
        const Icon = o.icon;
        return (
          <button
            key={o.key}
            type="button"
            data-testid={`sales-scope-${o.key}`}
            aria-pressed={active}
            onClick={() => onChange(o.key)}
            {...tip(o.hint)}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-6",
              active ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
