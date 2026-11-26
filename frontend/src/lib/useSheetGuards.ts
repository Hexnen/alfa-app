/**
 * OCHRONA ARKUSZY PRZED UTRATĄ DANYCH (bughunt 2026-11, H3).
 *
 * Na telefonie odświeżenie (pociągnięcie w dół, powrót do karty wyrzuconej z pamięci)
 * i sprzętowe „wstecz” to codzienność. Bez tych haków „wstecz” przy otwartym arkuszu
 * przenosiło z karty szansy na listę, a odświeżenie gubiło wpisane dane bez pytania.
 *
 * - `useBackToClose(open, onBack)` — otwarty arkusz dokłada wpis w historii (ten sam
 *   adres, stan routera zachowany), więc „wstecz” zamyka arkusz zamiast opuszczać
 *   stronę. `onBack` zwraca `true`, gdy arkusz ma zostać (np. pytanie „zapisać?”) —
 *   wtedy wpis wraca na miejsce. Zamknięcie arkusza przyciskiem zdejmuje wpis.
 * - `useUnloadGuard(active)` — przy niezapisanych danych przeglądarka pyta przed
 *   odświeżeniem / zamknięciem karty (`beforeunload`).
 */
import { useEffect, useRef } from "react";

const MARK = "alfaSheet";

/**
 * Trwające zdjęcie wpisu (`history.back()` jest asynchroniczne). Następny arkusz
 * otwierany w tym samym kliknięciu (np. arkusz braków → arkusz wygranej) czeka z
 * własnym wpisem, aż cofnięcie się skończy — inaczej cofnięcie zdjęłoby JEGO wpis.
 */
let pendingBack: Promise<void> | null = null;

function backAndWait(): void {
  pendingBack = new Promise<void>((resolve) => {
    const done = () => {
      window.removeEventListener("popstate", done);
      window.clearTimeout(safety);
      resolve();
    };
    const safety = window.setTimeout(done, 500);
    window.addEventListener("popstate", done);
  }).finally(() => {
    pendingBack = null;
  });
  window.history.back();
}

export function useBackToClose(open: boolean, onBack: () => boolean | void): void {
  const onBackRef = useRef(onBack);
  useEffect(() => {
    onBackRef.current = onBack;
  });

  useEffect(() => {
    if (!open) return;
    const marker = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const push = () =>
      window.history.pushState({ ...((window.history.state as object | null) ?? {}), [MARK]: marker }, "");
    const isOurs = () => (window.history.state as Record<string, unknown> | null)?.[MARK] === marker;
    let pushed = false;
    let cancelled = false;
    const doPush = () => {
      if (cancelled) return;
      push();
      pushed = true;
    };
    // Odroczone: StrictMode montuje efekt dwa razy (push → back → push), a asynchroniczne
    // `history.back()` z pierwszego sprzątania zdjęłoby wpis drugiego montażu.
    const t = window.setTimeout(() => {
      if (pendingBack) void pendingBack.then(doPush);
      else doPush();
    }, 0);
    const onPop = () => {
      if (!pushed || isOurs()) return;
      const keep = onBackRef.current() === true;
      if (keep) push();
      else pushed = false;
    };
    window.addEventListener("popstate", onPop);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
      window.removeEventListener("popstate", onPop);
      if (!pushed) return;
      // Po zamknięciu arkusza zdejmujemy nasz wpis — ale dopiero gdy nikt w tym samym
      // kliknięciu nie przeszedł na inną stronę (np. „Zrób ofertę” z arkusza):
      // `back()` cofnąłby wtedy tamtą nawigację.
      window.setTimeout(() => {
        if (isOurs()) backAndWait();
      }, 0);
    };
  }, [open]);
}

export function useUnloadGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Starsze przeglądarki (Safari/Chrome < 119) wymagają `returnValue`.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [active]);
}
