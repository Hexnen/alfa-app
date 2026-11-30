/**
 * Ostrzeżenie przed utratą niezapisanego szkicu (M8, docs/TEST-2026-11-30-POCZTA.md).
 *
 * Aplikacja stoi na deklaratywnym `<BrowserRouter>` — `useBlocker` z React Router działa tylko
 * w routerze danych, więc go tu nie ma. Pokrywamy dwie drogi wyjścia:
 *   1. zamknięcie karty / przeładowanie — `beforeunload` (jak w Administracja → Firma i Kalendarz);
 *   2. kliknięcie odnośnika WEWNĄTRZ aplikacji (menu boczne, „CMA → Ustawienia”) — przechwycenie
 *      kliknięcia w fazie capture i `window.confirm` (ten sam rodzaj potwierdzenia, co reszta
 *      stron admina). Anulowanie = zostajemy na stronie, szkic nietknięty.
 * Kotwice na tej samej stronie (`#smtp`), linki w nowej karcie i z modyfikatorami przepuszczamy.
 */
import { useEffect } from "react";

export function useUnsavedChangesGuard(dirty: boolean, message = "Masz niezapisane zmiany. Wyjść bez zapisywania?") {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      let url: URL;
      try {
        url = new URL(a.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      // Ta sama strona (kotwica do sekcji) — nic nie ginie.
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (!window.confirm(message)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, message]);
}
