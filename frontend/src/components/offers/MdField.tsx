/**
 * Pole tekstowe z paskiem formatowania (pogrubienie, kursywa, listy, nagłówek).
 *
 * Zapisuje ten sam prosty markdown co reszta ofert (`markdownLite`), więc wydruk
 * i podgląd się nie zmieniają — pasek tylko wstawia znaczniki za użytkownika,
 * żeby nie musiał ich pamiętać. Skróty: Ctrl+B / Ctrl+I.
 *
 * Przyciski przechwytują `mousedown`, żeby pole nie traciło fokusu — inaczej
 * `onBlur` (zapis oferty) odpalałby się przy każdym kliknięciu w pasek.
 */
import { useRef, type ReactNode } from "react";
import { Bold, Heading2, Italic, List, ListOrdered } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { tip } from "@/components/ui/tooltip";

interface MdFieldProps {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
  rows?: number;
  placeholder?: string;
  ariaLabel?: string;
}

type ActionKind = "bold" | "italic" | "h" | "ul" | "ol";

const ACTIONS: { kind: ActionKind; label: string; icon: ReactNode }[] = [
  { kind: "bold", label: "Pogrubienie (Ctrl+B)", icon: <Bold className="h-4 w-4" /> },
  { kind: "italic", label: "Kursywa (Ctrl+I)", icon: <Italic className="h-4 w-4" /> },
  { kind: "h", label: "Nagłówek", icon: <Heading2 className="h-4 w-4" /> },
  { kind: "ul", label: "Lista punktowana", icon: <List className="h-4 w-4" /> },
  { kind: "ol", label: "Lista numerowana", icon: <ListOrdered className="h-4 w-4" /> },
];

const RE_UL = /^[-*]\s+/;
const RE_OL = /^\d+\.\s+/;
const RE_H = /^##\s+/;

export function MdField({ id, value, onChange, onBlur, disabled, rows = 5, placeholder, ariaLabel }: MdFieldProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  /** Ustawia nową treść i zaznaczenie PO renderze (pole jest kontrolowane). */
  const apply = (next: string, selStart: number, selEnd: number) => {
    onChange(next);
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(selStart, selEnd);
    });
  };

  /** `**…**` / `*…*` wokół zaznaczenia; drugi klik zdejmuje znacznik. */
  const wrap = (marker: string) => {
    const el = ref.current;
    if (!el || disabled) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const m = marker.length;
    const sel = value.slice(a, b);
    // Zaznaczenie obejmuje kilka linii: markdown formatuje w obrębie linii, więc
    // znacznik dostaje każda niepusta linia osobno (jedna para na całość by się nie zadziałała).
    if (sel.includes("\n")) {
      const lines = sel.split("\n");
      const all = lines.every((l) => l.trim() === "" || (l.startsWith(marker) && l.endsWith(marker) && l.length >= 2 * m && !(marker === "*" && l.startsWith("**"))));
      const text = lines
        .map((l) => (l.trim() === "" ? l : all ? l.slice(m, -m) : marker + l + marker))
        .join("\n");
      apply(value.slice(0, a) + text + value.slice(b), a, a + text.length);
      return;
    }
    const around = value.slice(a - m, a) === marker && value.slice(b, b + m) === marker;
    // Dla kursywy (`*`) para `**` wokół to pogrubienie, nie kursywa — nie zdejmujemy.
    const boldNeighbour = marker === "*" && value[a - 2] === "*" && value[b + 1] === "*";
    if (around && !boldNeighbour) {
      apply(value.slice(0, a - m) + sel + value.slice(b + m), a - m, b - m);
    } else if (sel.startsWith(marker) && sel.endsWith(marker) && sel.length >= 2 * m && marker !== "*") {
      apply(value.slice(0, a) + sel.slice(m, -m) + value.slice(b), a, b - 2 * m);
    } else {
      apply(value.slice(0, a) + marker + sel + marker + value.slice(b), a + m, b + m);
    }
  };

  /** Prefiks na początku każdej zaznaczonej linii; jeśli wszystkie go mają — zdejmuje. */
  const prefixLines = (kind: "ul" | "ol" | "h") => {
    const el = ref.current;
    if (!el || disabled) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const start = value.lastIndexOf("\n", a - 1) + 1;
    const endIdx = value.indexOf("\n", b);
    const end = endIdx === -1 ? value.length : endIdx;
    const lines = value.slice(start, end).split("\n");
    const re = kind === "ul" ? RE_UL : kind === "ol" ? RE_OL : RE_H;
    const strip = (l: string) => l.replace(RE_UL, "").replace(RE_OL, "").replace(RE_H, "");
    const all = lines.every((l) => l.trim() === "" || re.test(l));
    let n = 0;
    const out = lines.map((l) => {
      if (l.trim() === "") return l;
      if (all) return l.replace(re, "");
      n += 1;
      const base = strip(l);
      return (kind === "ul" ? "- " : kind === "ol" ? `${n}. ` : "## ") + base;
    });
    const text = out.join("\n");
    apply(value.slice(0, start) + text + value.slice(end), start, start + text.length);
  };

  const run = (kind: ActionKind) => {
    if (kind === "bold") wrap("**");
    else if (kind === "italic") wrap("*");
    else prefixLines(kind);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-0.5 rounded-md border bg-muted/30 p-0.5" role="toolbar" aria-label="Formatowanie">
        {ACTIONS.map((a) => (
          <Button
            key={a.label}
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            disabled={disabled}
            aria-label={a.label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run(a.kind)}
            {...tip(a.label)}
          >
            {a.icon}
          </Button>
        ))}
      </div>
      <Textarea
        ref={ref}
        id={id}
        rows={rows}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        onKeyDown={(e) => {
          if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
          const k = e.key.toLowerCase();
          if (k === "b" || k === "i") {
            e.preventDefault();
            wrap(k === "b" ? "**" : "*");
          }
        }}
      />
    </div>
  );
}
