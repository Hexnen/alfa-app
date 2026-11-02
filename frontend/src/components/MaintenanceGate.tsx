// Brama trybu konserwacji: owija CAŁĄ aplikację (App.tsx, wewnątrz routera), więc obejmuje też
// panel technika, publiczny formularz i linki /u/:token. Wykrywanie — patrz
// src/lib/maintenance.ts (owinięty fetch + publiczny status).
import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Wrench, RefreshCw, ShieldAlert } from "lucide-react";
import { isBlocked, refreshMaintenanceStatus, startAdminLogin, useMaintenance } from "@/lib/maintenance";

const POLL_BLOCKED_MS = 15_000;
const POLL_IDLE_MS = 60_000;

export function MaintenanceGate({ children }: { children: ReactNode }) {
  const m = useMaintenance();
  const blocked = isBlocked(m);

  useEffect(() => {
    void refreshMaintenanceStatus();
  }, []);

  useEffect(() => {
    const id = window.setInterval(
      () => void refreshMaintenanceStatus(),
      blocked || m.enabled ? POLL_BLOCKED_MS : POLL_IDLE_MS
    );
    return () => window.clearInterval(id);
  }, [blocked, m.enabled]);

  if (blocked) return <MaintenancePage message={m.message} restoring={m.restoring} />;

  return (
    <>
      {children}
      {m.enabled && m.bypass && <AdminMaintenanceBanner />}
    </>
  );
}

function MaintenancePage({ message, restoring }: { message: string; restoring: boolean }) {
  return (
    <div
      className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-background px-4 text-center"
      data-testid="maintenance-page"
    >
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
        <Wrench className="h-8 w-8" aria-hidden />
      </div>
      <div className="max-w-md space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Prace serwisowe</h1>
        <p className="whitespace-pre-line text-sm text-muted-foreground" data-testid="maintenance-message">
          {restoring
            ? "Trwa przywracanie bazy danych — to potrwa chwilę."
            : message || "Trwają prace serwisowe. Aplikacja wróci za chwilę — strona odświeży się sama."}
        </p>
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <RefreshCw className="h-3.5 w-3.5 animate-spin [animation-duration:3s]" aria-hidden />
        Sprawdzamy co kilkanaście sekund — nie trzeba odświeżać ręcznie.
      </div>
      <button
        type="button"
        onClick={() => void refreshMaintenanceStatus()}
        className="h-9 rounded-md border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
      >
        Sprawdź teraz
      </button>
      <button
        type="button"
        onClick={() => void startAdminLogin()}
        className="text-xs text-muted-foreground underline-offset-4 hover:underline"
        data-testid="maintenance-admin-login"
      >
        Jestem administratorem — zaloguj się
      </button>
    </div>
  );
}

/**
 * Baner dla admina: pływająca pigułka na dole ekranu. Pasek na górze
 * rozpychałby układy liczone od `100dvh` (kalendarz, designer, panel technika).
 */
function AdminMaintenanceBanner() {
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-3 z-[70] flex justify-center px-3 print:hidden"
      data-testid="maintenance-admin-banner"
    >
      <Link
        to="/admin/konserwacja"
        className="pointer-events-auto flex items-center gap-2 rounded-full border border-amber-600/60 bg-amber-500 px-4 py-1.5 text-xs font-semibold text-amber-950 shadow-lg hover:bg-amber-400"
        title="Użytkownicy widzą stronę „Prace serwisowe”. Kliknij, żeby przejść do ustawień."
      >
        <ShieldAlert className="h-4 w-4" aria-hidden />
        Tryb maintenance włączony — użytkownicy są zablokowani
      </Link>
    </div>
  );
}
