import { useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "./ui/dialog";
import type { AdminUser, HrEmployeeRef, Salesperson, SalespersonInput } from "@/lib/api";
import { DecimalField } from "@/components/DecimalField";
import { numberFieldError, numberToField, parseDecimalFieldValue, type DecimalRules } from "@/lib/numberField";

/** Koszt miesięczny handlowca — kwota (R6: „1.500” = błąd pola). */
const COST_RULES: DecimalRules = { min: 0, empty: "null", amount: true };
/** Prowizja w procentach — liczba 0–100, bez R6 (to nie kwota). */
const RATE_RULES: DecimalRules = { min: 0, max: 100, empty: "null" };

interface SalespersonFormProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (data: SalespersonInput) => Promise<void>;
  salesperson?: Salesperson | null;
  /** Pracownicy z kadr do powiązania; pusta lista = pole pokazuje tylko „bez powiązania". */
  employees?: HrEmployeeRef[];
  /**
   * Konta użytkowników do wyboru. `undefined` = pole „Konto w systemie" w ogóle
   * się nie pokazuje — listę kont widzi wyłącznie administrator, a przypisanie
   * konta decyduje o tym, czyje szanse ktoś zobaczy pod filtrem „Moje".
   */
  users?: AdminUser[];
}

/** Formularz handlowca — ten sam układ, co formularz technika. */
export function SalespersonForm({
  open,
  onClose,
  onSubmit,
  salesperson,
  employees = [],
  users,
}: SalespersonFormProps) {
  const [loading, setLoading] = useState(false);
  const [formData, setFormData] = useState<SalespersonInput>({
    firstName: salesperson?.firstName || "",
    lastName: salesperson?.lastName || "",
    phone: salesperson?.phone || "",
    email: salesperson?.email || "",
    region: salesperson?.region || "",
    monthlyCost: salesperson?.monthlyCost ?? null,
    commissionRate: salesperson?.commissionRate ?? null,
    employeeId: salesperson?.employeeId ?? null,
    userId: salesperson?.userId ?? null,
    notes: salesperson?.notes || "",
    active: salesperson?.active ?? true,
  });
  /*
   * Koszt (kwota, R6) i prowizja (procent, bez R6) jako TEKST pól — kwoty-reguła 2026-11-30. Wcześniej
   * `type="number"` + `Number()`: przecinek w polskim Chromium ginął, a błędny wpis szedł jako 0 albo NaN.
   */
  const [costText, setCostText] = useState(numberToField(salesperson?.monthlyCost));
  const [rateText, setRateText] = useState(numberToField(salesperson?.commissionRate));
  const [numError, setNumError] = useState<{ field: "cost" | "rate"; message: string } | null>(null);
  /** Komunikat 409 z backendu: to konto prowadzi już innego handlowca. */
  const [userError, setUserError] = useState<string | null>(null);

  const setField = (name: keyof SalespersonInput, value: unknown) =>
    setFormData((p) => ({ ...p, [name]: value }));

  /**
   * Handlowiec z listy płac: koszt własny liczy się z jego wypłat w Kadrach,
   * więc ręczne pole kosztu jest zablokowane. Inaczej ten sam człowiek
   * kosztowałby firmę dwa razy — raz w Kadrach, raz w Analityce.
   */
  const onPayroll = formData.employeeId != null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const costErr = onPayroll ? null : numberFieldError(costText, COST_RULES);
    const rateErr = numberFieldError(rateText, RATE_RULES);
    if (costErr || rateErr) {
      setNumError(costErr ? { field: "cost", message: costErr } : { field: "rate", message: rateErr as string });
      return;
    }
    setNumError(null);
    setLoading(true);
    setUserError(null);
    try {
      // Pole „Konto" wysyłamy TYLKO wtedy, gdy formularz je pokazał. Bez tego
      // zapis zwykłego użytkownika (który konta nie widzi) odpinałby je,
      // wysyłając `userId: null` z domyślnego stanu.
      const payload: SalespersonInput = {
        ...formData,
        monthlyCost: onPayroll ? formData.monthlyCost : parseDecimalFieldValue(costText, COST_RULES) ?? null,
        commissionRate: parseDecimalFieldValue(rateText, RATE_RULES) ?? null,
      };
      if (!users) delete payload.userId;
      await onSubmit(payload);
      onClose();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Błąd zapisu handlowca";
      // Jedno konto = jeden portfel: backend odpowiada 409 z nazwiskiem osoby,
      // która to konto już ma. Pokazujemy to PRZY POLU, a nie w alercie.
      if ((error as { status?: number }).status === 409) setUserError(message);
      else alert(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {salesperson ? "Edytuj handlowca" : "Nowy handlowiec"}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="salesperson-first-name">Imię</Label>
              <Input
                id="salesperson-first-name"
                value={formData.firstName}
                onChange={(e) => setField("firstName", e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="salesperson-last-name">Nazwisko *</Label>
              <Input
                id="salesperson-last-name"
                data-testid="salesperson-last-name"
                value={formData.lastName}
                onChange={(e) => setField("lastName", e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="salesperson-phone">Telefon</Label>
              <Input
                id="salesperson-phone"
                value={formData.phone}
                onChange={(e) => setField("phone", e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="salesperson-email">E-mail</Label>
              <Input
                id="salesperson-email"
                type="email"
                value={formData.email}
                onChange={(e) => setField("email", e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="salesperson-region">Region / obszar</Label>
            <Input
              id="salesperson-region"
              placeholder="np. Małopolska, klienci sieciowi"
              value={formData.region}
              onChange={(e) => setField("region", e.target.value)}
            />
          </div>

          {/* KONTO W SYSTEMIE — tylko dla administratora (patrz prop `users`). */}
          {users && (
            <div className="space-y-2">
              <Label htmlFor="salesperson-user">Konto w systemie</Label>
              <select
                id="salesperson-user"
                data-testid="salesperson-user"
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={formData.userId ?? ""}
                onChange={(e) => {
                  setUserError(null);
                  setField("userId", e.target.value ? Number(e.target.value) : null);
                }}
              >
                <option value="">— bez konta —</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName || u.email} ({u.email})
                  </option>
                ))}
              </select>
              {userError ? (
                <p className="text-xs text-destructive">{userError}</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Po tym powiązaniu działa filtr „Moje” w module Handlowym i kalendarz
                  handlowca. Jedno konto może prowadzić tylko jedną kartotekę.
                </p>
              )}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="salesperson-employee">Pracownik w kadrach</Label>
            <select
              id="salesperson-employee"
              data-testid="salesperson-employee"
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={formData.employeeId ?? ""}
              onChange={(e) =>
                setField("employeeId", e.target.value ? Number(e.target.value) : null)
              }
            >
              <option value="">— bez powiązania (spoza listy płac) —</option>
              {employees
                .filter((e) => e.active || e.id === salesperson?.employeeId)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.fullName}
                    {e.active ? "" : " (nieaktywny)"}
                  </option>
                ))}
            </select>
            <p className="text-xs text-muted-foreground">
              Powiąż, jeśli handlowiec jest na liście płac — wtedy jego koszt
              bierze się z wypłat w Kadrach. Zostaw puste dla osoby na własnej
              działalności i wpisz koszt ręcznie.
            </p>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                {/* „zł netto" jak w pozostałych polach kwotowych aplikacji.
                    Przy osobie z Kadr pole jest zablokowane, a kwota bierze się
                    z wypłat powiększonych o narzut składek pracodawcy; mówi
                    o tym podpis pod polem. */}
                <Label htmlFor="salesperson-monthly-cost">
                  Koszt miesięczny (zł netto)
                </Label>
                {/* Puste pole to „nieuzupełniony”, więc `null`, a nie 0 zł. */}
                <DecimalField
                  id="salesperson-monthly-cost"
                  data-testid="salesperson-monthly-cost"
                  rules={COST_RULES}
                  error={numError?.field === "cost" ? numError.message : undefined}
                  disabled={onPayroll}
                  value={costText}
                  onChange={setCostText}
                />
                {onPayroll && (
                  <p className="text-xs text-muted-foreground">
                    Liczone z Kadr — z wypłat tej osoby powiększonych o narzut
                    składek pracodawcy.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="salesperson-commission">Prowizja (%)</Label>
                <DecimalField
                  id="salesperson-commission"
                  data-testid="salesperson-commission"
                  rules={RATE_RULES}
                  error={numError?.field === "rate" ? numError.message : undefined}
                  value={rateText}
                  onChange={setRateText}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Wynagrodzenie, auto, telefon — używane w Analityce do liczenia zysku portfela.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="salesperson-notes">Notatki</Label>
            <Textarea
              id="salesperson-notes"
              rows={3}
              value={formData.notes}
              onChange={(e) => setField("notes", e.target.value)}
            />
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={formData.active ?? true}
              onChange={(e) => setField("active", e.target.checked)}
            />
            Aktualny (odznacz, żeby przenieść do archiwum)
          </label>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Anuluj
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? "Zapisywanie..." : "Zapisz"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
