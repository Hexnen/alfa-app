/**
 * Formularz WEWNĘTRZNY przyjęcia zlecenia na pełnym ekranie (`/orders/formularz/pelny-ekran`) — retest P6, 2026-11-30.
 *
 * Przycisk „Otwórz samodzielny formularz” w Zlecenia → Formularz od lipca 2026 otwierał pełną ankietę z kwotami
 * (dawny `/formularz/zlecenie`, np. na tablecie w biurze). Po przebudowie tamten adres to formularz DLA KLIENTA (bez kwot,
 * z limitami antyspamowymi), więc pełny ekran dla biura żyje tutaj: ten sam `OrderIntakeForm` co w zakładce, za
 * logowaniem i z uprawnieniem edycji zleceń, bez menu bocznego. Zapis przez `POST /orders` — bez limitów formularza na stronie.
 */
import { Link } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { usePerms } from "@/auth/permissions";
import AuthScreen from "@/auth/AuthScreen";
import { OrderIntakeForm } from "@/components/OrderIntakeForm";

export function OrderIntakeFullscreen() {
  const { user, loading } = useAuth();
  const { canEdit } = usePerms();

  if (loading) {
    return <div className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground">Ładowanie…</div>;
  }
  if (!user) return <AuthScreen />;

  return (
    <div className="min-h-dvh bg-slate-50">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-slate-800">Przyjęcie zlecenia — formularz wewnętrzny</h1>
          <p className="text-xs text-slate-500">Dla biura: z kwotami i warunkami, bez limitów formularza na stronie.</p>
        </div>
        <Link to="/orders" className="text-sm text-indigo-600 hover:underline" data-testid="intake-fullscreen-back">
          Wróć do listy zleceń
        </Link>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-4" data-testid="intake-fullscreen">
        {canEdit("orders") ? (
          <OrderIntakeForm />
        ) : (
          <div className="p-8 text-center text-slate-500">Brak uprawnień do tworzenia zleceń.</div>
        )}
      </main>
    </div>
  );
}
