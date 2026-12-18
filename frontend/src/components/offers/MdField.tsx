/**
 * Edytor uwag „na żywo": pole edytowalne, w którym tekst od razu wygląda tak, jak
 * zostanie wydrukowany (pogrubienie, kursywa, nagłówek, listy) — bez znaczników
 * i bez osobnego podglądu.
 *
 * Magazynem zostaje ten sam prosty markdown (`markdownLite`) co w reszcie ofert,
 * więc wydruk, link publiczny i baza się nie zmieniają. `mdToHtml` zamienia treść
 * na HTML przy wczytaniu, a `domToMd` składa ją z powrotem po każdej zmianie.
 *
 * Pole nie jest przepisywane, gdy ma fokus (kursor by uciekał) — treść z zewnątrz
 * podmieniamy tylko wtedy, gdy różni się od tego, co sami ostatnio wyemitowaliśmy.
 * Przyciski paska przechwytują `mousedown`, żeby pole nie traciło fokusu (inaczej
 * `onBlur`, czyli zapis oferty, odpalałby się przy każdym kliknięciu).
 * Skróty Ctrl+B / Ctrl+I działają natywnie w polu edytowalnym.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bold, Heading2, Italic, List, ListOrdered } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { mdToHtml } from "@/lib/markdownLite";
import { MD_PREVIEW_CLASS } from "./TextEditor";

interface MdFieldProps {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
  /** Minimalna wysokość pola w wierszach (orientacyjnie). */
  rows?: number;
  placeholder?: string;
  ariaLabel?: string;
}

const BLOCK_TAGS = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "BLOCKQUOTE"]);
const nbsp = (s: string) => s.split(String.fromCharCode(160)).join(" ");

/** Znacznik wokół tekstu BEZ spacji z brzegów (`**a **` nie jest pogrubieniem); per linia. */
function mark(text: string, marker: string): string {
  return text
    .split("\n")
    .map((line) => {
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(line) as RegExpExecArray;
      return m[2] === "" ? line : m[1] + marker + m[2] + marker + m[3];
    })
    .join("\n");
}

function inlineMd(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return nbsp(node.textContent ?? "");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  if (el.tagName === "BR") return "\n";
  const inner = Array.from(el.childNodes).map(inlineMd).join("");
  const weight = el.style?.fontWeight;
  const bold = el.tagName === "B" || el.tagName === "STRONG" || weight === "bold" || Number(weight) >= 600;
  const italic = el.tagName === "I" || el.tagName === "EM" || el.style?.fontStyle === "italic";
  let out = inner;
  if (italic) out = mark(out, "*");
  if (bold) out = mark(out, "**");
  return out;
}

/** Zawartość pola edytowalnego → markdown (ten sam podzbiór co `mdToHtml`). */
function domToMd(root: HTMLElement): string {
  const parts: string[] = [];
  let run: Node[] = [];
  const flushRun = () => {
    const text = run.map(inlineMd).join("").replace(/^\n+|\n+$/g, "").trim();
    if (text) parts.push(text);
    run = [];
  };
  const hasBlock = (el: Element) => Array.from(el.children).some((c) => BLOCK_TAGS.has(c.tagName));
  const walk = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType !== Node.ELEMENT_NODE || !BLOCK_TAGS.has((child as Element).tagName)) {
        run.push(child);
        continue;
      }
      flushRun();
      const el = child as HTMLElement;
      if (el.tagName === "UL" || el.tagName === "OL") {
        const ordered = el.tagName === "OL";
        const items = Array.from(el.children)
          .filter((li) => li.tagName === "LI")
          .map((li, i) => {
            const t = Array.from(li.childNodes).map(inlineMd).join("").replace(/\n+/g, " ").trim();
            return t ? (ordered ? `${i + 1}. ` : "- ") + t : "";
          })
          .filter(Boolean);
        if (items.length) parts.push(items.join("\n"));
      } else if (/^H[1-6]$/.test(el.tagName)) {
        const t = Array.from(el.childNodes).map(inlineMd).join("").replace(/\n+/g, " ").trim();
        if (t) parts.push("## " + t);
      } else if (hasBlock(el)) {
        walk(el);
        flushRun();
      } else {
        const t = Array.from(el.childNodes).map(inlineMd).join("").replace(/^\n+|\n+$/g, "").trim();
        if (t) parts.push(t);
      }
    }
  };
  walk(root);
  flushRun();
  return parts.join("\n\n");
}

type State = { bold: boolean; italic: boolean; ul: boolean; ol: boolean; h: boolean };
const NO_STATE: State = { bold: false, italic: false, ul: false, ol: false, h: false };

const ACTIONS: { key: keyof State; label: string; icon: ReactNode }[] = [
  { key: "bold", label: "Pogrubienie (Ctrl+B)", icon: <Bold className="h-4 w-4" /> },
  { key: "italic", label: "Kursywa (Ctrl+I)", icon: <Italic className="h-4 w-4" /> },
  { key: "h", label: "Nagłówek", icon: <Heading2 className="h-4 w-4" /> },
  { key: "ul", label: "Lista punktowana", icon: <List className="h-4 w-4" /> },
  { key: "ol", label: "Lista numerowana", icon: <ListOrdered className="h-4 w-4" /> },
];

export function MdField({ id, value, onChange, onBlur, disabled, rows = 5, placeholder, ariaLabel }: MdFieldProps) {
  const ref = useRef<HTMLDivElement>(null);
  /** Ostatni markdown, który pole samo wyemitowało albo wczytało. */
  const lastMd = useRef<string | null>(null);
  const [state, setState] = useState<State>(NO_STATE);
  // Placeholder wynika z wartości kontrolowanej — bez własnego stanu.
  const empty = !value.trim();

  // Wczytanie / podmiana treści z zewnątrz. Przy fokusie nie ruszamy pola.
  useEffect(() => {
    const el = ref.current;
    if (!el || lastMd.current === value) return;
    if (document.activeElement === el && lastMd.current !== null) return;
    el.innerHTML = mdToHtml(value);
    lastMd.current = value;
  }, [value]);

  // Paragrafy zamiast <div> przy Enter — mniej szumu w strukturze.
  useEffect(() => {
    try {
      document.execCommand("defaultParagraphSeparator", false, "p");
    } catch {
      /* przeglądarka bez tej komendy — domToMd radzi sobie z <div> */
    }
  }, []);

  // Podświetlanie aktywnych przycisków wg miejsca kursora.
  useEffect(() => {
    const onSel = () => {
      const el = ref.current;
      const sel = document.getSelection();
      if (!el || !sel || !sel.anchorNode || !el.contains(sel.anchorNode)) return;
      setState({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        ul: document.queryCommandState("insertUnorderedList"),
        ol: document.queryCommandState("insertOrderedList"),
        h: /^h[1-6]$/i.test(document.queryCommandValue("formatBlock")),
      });
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const md = domToMd(el);
    lastMd.current = md;
    onChange(md);
  };

  const run = (key: keyof State) => {
    const el = ref.current;
    if (!el || disabled) return;
    el.focus();
    if (key === "bold") document.execCommand("bold");
    else if (key === "italic") document.execCommand("italic");
    else if (key === "ul") document.execCommand("insertUnorderedList");
    else if (key === "ol") document.execCommand("insertOrderedList");
    else document.execCommand("formatBlock", false, document.queryCommandValue("formatBlock").toLowerCase() === "h3" ? "p" : "h3");
    emit();
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-0.5 rounded-md border bg-muted/30 p-0.5" role="toolbar" aria-label="Formatowanie">
        {ACTIONS.map((a) => (
          <Button
            key={a.key}
            type="button"
            variant="ghost"
            size="sm"
            className={cn("h-7 w-7 p-0", state[a.key] && "bg-accent text-accent-foreground")}
            disabled={disabled}
            aria-label={a.label}
            aria-pressed={state[a.key]}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run(a.key)}
            {...tip(a.label)}
          >
            {a.icon}
          </Button>
        ))}
      </div>
      <div
        ref={ref}
        id={id}
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        contentEditable={!disabled}
        suppressContentEditableWarning
        spellCheck
        data-placeholder={placeholder}
        data-empty={empty}
        style={{ minHeight: `${rows * 1.5}rem` }}
        className={cn(
          MD_PREVIEW_CLASS,
          "w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm outline-none",
          "focus-visible:ring-1 focus-visible:ring-ring",
          "data-[empty=true]:before:pointer-events-none data-[empty=true]:before:text-muted-foreground data-[empty=true]:before:content-[attr(data-placeholder)]",
          disabled && "cursor-not-allowed opacity-60"
        )}
        onInput={emit}
        onBlur={onBlur}
        onPaste={(e) => {
          // Wklejka z Worda/maila wnosi obce style i znaczniki — wstawiamy sam tekst.
          e.preventDefault();
          document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
        }}
      />
    </div>
  );
}
