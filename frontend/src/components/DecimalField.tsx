/**
 * Pole liczbowe formularzy zlecenia z TEKSTOWYM stanem (A1, ankieta zlecenia 2026-11-28) — reguły i parser:
 * `@/lib/numberField` (ten sam `parseDecimalField`, co `components/offers/DecimalInput`). Różnica wobec
 * `DecimalInput`: tamto pole zapisuje LICZBĘ na blur (oferty zapisują się od razu), a formularz zlecenia
 * trzyma tekst do wysyłki — błędny wpis zostaje w stanie, więc krok i wysyłka mogą go zatrzymać.
 *
 * Komunikat pod polem: po opuszczeniu pola z błędem albo gdy rodzic poda `error` (walidacja kroku, błąd
 * serwera przypisany do pola). `variant="plain"` — zwykły `<input>` z klasą rodzica (formularz publiczny).
 */
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { numberFieldError, type DecimalRules } from "@/lib/numberField";

interface DecimalFieldProps {
  id?: string;
  value: string;
  onChange: (text: string) => void;
  rules: DecimalRules;
  /** Błąd narzucony z zewnątrz (walidacja kroku / serwer) — ma pierwszeństwo przed własnym. */
  error?: string | null;
  /** Liczba całkowita — klawiatura numeryczna bez przecinka. */
  integer?: boolean;
  className?: string;
  errorClassName?: string;
  placeholder?: string;
  disabled?: boolean;
  variant?: "app" | "plain";
  "data-testid"?: string;
  "aria-label"?: string;
  /** Podpowiedź po najechaniu (np. czemu pole jest zablokowane). */
  title?: string;
}

export function DecimalField({
  id,
  value,
  onChange,
  rules,
  error,
  integer,
  className,
  errorClassName,
  placeholder,
  disabled,
  variant = "app",
  ...rest
}: DecimalFieldProps) {
  const [touched, setTouched] = useState(false);
  const own = touched ? numberFieldError(value, rules) : null;
  const shown = error ?? own;
  const errId = id ? `${id}-error` : undefined;
  const common = {
    id,
    type: "text" as const,
    inputMode: integer ? ("numeric" as const) : ("decimal" as const),
    autoComplete: "off",
    value,
    placeholder,
    disabled,
    "aria-invalid": shown ? true : undefined,
    "aria-describedby": shown ? errId : undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value),
    onBlur: () => setTouched(true),
    ...rest,
  };
  return (
    <>
      {variant === "plain" ? (
        <input {...common} className={cn(className, shown && "zdw-invalid")} />
      ) : (
        <Input
          {...common}
          className={cn("tabular-nums", className, shown && "border-red-500 focus:border-red-500 focus:ring-red-500")}
        />
      )}
      {shown && (
        <p id={errId} role="alert" className={errorClassName ?? "text-xs text-red-600"} data-testid="decimal-field-error">
          {shown}
        </p>
      )}
    </>
  );
}
