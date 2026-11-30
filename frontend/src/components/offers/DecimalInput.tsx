/**
 * Pole liczbowe modułu Ofert — polski zapis, bez zależności od ustawień przeglądarki.
 *
 * DLACZEGO NIE `type="number"` (bughunt O7). Chromium w polu liczbowym gubi
 * przecinek albo go „połyka": wpisane „1,5" zapisywało się jako 15, czyli
 * dziesięć razy więcej, bez żadnego ostrzeżenia — a zachowanie zależało od
 * języka przeglądarki. Tu pole jest tekstowe (`inputMode="decimal"` daje
 * klawiaturę numeryczną na telefonie), a tekst czyta ten sam parser co Kadry
 * (`fieldToNum`): przecinek albo kropka dziesiętna, spacje jako separator
 * tysięcy („1 234,56"), dopisek „zł". Niczego nie zgaduje — „1.234,56", „12h"
 * czy „abc" to błąd pola, a nie liczba z prefiksu. Pola KWOTOWE (`amount`:
 * cena, koszt) odrzucają też niejednoznaczne „1.500" (1500 czy 1,50?) — R6,
 * ta sama reguła co formularz zlecenia (`ambiguousAmountError`).
 *
 * ZAPIS NA BLUR (albo Enter), tylko gdy wartość jest poprawna i inna niż
 * zapisana. Błędny wpis zostaje w polu z komunikatem pod spodem — nic nie
 * leci do serwera. Esc wraca do wartości zapisanej. Gdy zapis się nie uda
 * (np. 400 z backendu „ilość w szt musi być całkowita"), komunikat serwera
 * staje pod TYM polem, a nie w ogólnym alercie.
 *
 * Tryb `live` (edytor pakietu): wartość idzie do rodzica przy każdym poprawnym
 * wpisie, bo tam formularz zapisuje się dopiero przyciskiem.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { numToField } from "@/components/kadry/shared";
import { parseDecimalField, type DecimalRules } from "./offersShared";

interface DecimalInputProps extends DecimalRules {
  value: number | null | undefined;
  /** Zapis poprawnej, zmienionej wartości. Odrzucona obietnica = komunikat pod polem. */
  onCommit: (value: number | null) => void | Promise<void>;
  /** Każda poprawna zmiana od razu do rodzica (bez czekania na blur). */
  live?: boolean;
  /**
   * Błąd narzucony z zewnątrz, gdy ZAPISANA wartość łamie regułę (np. stara
   * pozycja z 1,5 szt) — pole świeci od wejścia, nie dopiero po edycji.
   */
  staticError?: string | null;
  id?: string;
  className?: string;
  /** Klasy kontenera (pole + komunikat). */
  wrapperClassName?: string;
  placeholder?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "data-testid"?: string;
  /** Gdzie stanąć komunikatowi: pod polem (domyślnie) albo w dymku `title` (ciasne paski). */
  errorAlign?: "left" | "right";
}

export function DecimalInput({
  value,
  onCommit,
  live = false,
  staticError,
  min,
  max,
  integer,
  empty,
  amount,
  id,
  className,
  wrapperClassName,
  placeholder,
  disabled,
  errorAlign = "left",
  ...rest
}: DecimalInputProps) {
  const [text, setText] = useState(() => numToField(value ?? null));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const focused = useRef(false);
  /** Licznik zakończonych zapisów — po każdym wracamy do wartości z propsa. */
  const [synced, setSynced] = useState(0);
  const rules: DecimalRules = { min, max, integer, empty, amount };

  // Wartość z serwera zmieniła się (przeliczenie, inna oferta, cofnięty zapis):
  // przejmujemy ją, chyba że ktoś właśnie pisze w tym polu.
  useEffect(() => {
    if (focused.current) return;
    setText(numToField(value ?? null));
    setError(null);
  }, [value, synced]);

  const commit = async () => {
    const parsed = parseDecimalField(text, rules);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    if (parsed.value === (value ?? null)) {
      setText(numToField(value ?? null));
      return;
    }
    if (live) return; // w trybie live wartość już poszła przy wpisywaniu
    setSaving(true);
    try {
      await onCommit(parsed.value);
      setSynced((s) => s + 1);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Nie udało się zapisać");
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      (e.currentTarget as HTMLInputElement).blur();
    } else if (e.key === "Escape") {
      setText(numToField(value ?? null));
      setError(null);
    }
  };

  const shown = error ?? staticError ?? null;

  return (
    <span className={cn("inline-flex flex-col", errorAlign === "right" ? "items-end" : "items-start", wrapperClassName)}>
      <Input
        {...rest}
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className={cn(
          "tabular-nums",
          shown && "border-destructive focus-visible:ring-destructive",
          className
        )}
        value={text}
        placeholder={placeholder}
        disabled={disabled || saving}
        aria-invalid={shown ? true : undefined}
        title={shown ?? undefined}
        onFocus={() => {
          focused.current = true;
        }}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          if (error) setError(null);
          if (live) {
            const p = parseDecimalField(t, rules);
            if (p.ok && p.value !== (value ?? null)) void onCommit(p.value);
          }
        }}
        onBlur={() => {
          focused.current = false;
          void commit();
        }}
        onKeyDown={onKeyDown}
      />
      {shown && (
        <span
          role="alert"
          className={cn(
            "mt-0.5 w-max min-w-[7rem] max-w-[11rem] whitespace-normal text-[11px] font-normal leading-tight text-destructive",
            errorAlign === "right" ? "text-right" : "text-left"
          )}
          data-testid="decimal-field-error"
        >
          {shown}
        </span>
      )}
    </span>
  );
}
