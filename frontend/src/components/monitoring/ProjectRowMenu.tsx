import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface RowMenuItem {
  key: string;
  label: ReactNode;
  icon: LucideIcon;
  onSelect: () => void;
  disabled?: boolean;
  /** Akcja nieodwracalna (usuń) — czerwona i oddzielona kreską. */
  danger?: boolean;
  hint?: string;
  testId?: string;
}

/**
 * Menu „⋯” wiersza listy projektów — rzadkie akcje (dokument z wizji, wycena, edycja danych, usuń),
 * żeby wiersz miał jedną widoczną akcję zamiast pięciu ikon. Bez zależności od Radix DropdownMenu
 * (nie ma go w projekcie): portal do `body` + pozycja `fixed` z prostokąta przycisku — menu nie jest
 * ucinane przez `overflow-x-auto` tabeli. Zamyka się po kliknięciu obok, Escape, przewinięciu i wyborze.
 */
export function ProjectRowMenu({ items, label, testId }: { items: RowMenuItem[]; label: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const w = menu.current?.offsetWidth ?? 240;
    const h = menu.current?.offsetHeight ?? 200;
    const below = r.bottom + 4 + h <= window.innerHeight - 8;
    setPos({
      top: below ? r.bottom + 4 : Math.max(8, r.top - 4 - h),
      left: Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)),
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: MouseEvent | TouchEvent) => {
      const t = e.target as Node;
      if (menu.current?.contains(t) || btn.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  useEffect(() => {
    if (open && pos) menu.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
  }, [open, pos]);

  if (items.length === 0) return null;
  const normal = items.filter((i) => !i.danger);
  const danger = items.filter((i) => i.danger);

  const renderItem = (i: RowMenuItem) => (
    <button
      key={i.key}
      type="button"
      role="menuitem"
      disabled={i.disabled}
      data-testid={i.testId}
      title={i.hint}
      onClick={() => {
        setOpen(false);
        i.onSelect();
      }}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm outline-none transition-colors",
        "hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50",
        i.danger && "text-red-600 dark:text-red-400"
      )}
    >
      <i.icon className="h-4 w-4 shrink-0 opacity-80" aria-hidden />
      <span className="min-w-0 flex-1">{i.label}</span>
    </button>
  );

  return (
    <>
      <Button
        ref={btn}
        type="button"
        variant="ghost"
        size="icon"
        className="h-9 w-9 text-muted-foreground"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        <MoreHorizontal className="h-4 w-4" />
      </Button>
      {open &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={label}
            className="fixed z-50 min-w-[15rem] rounded-md border bg-popover p-1 text-popover-foreground shadow-lg"
            style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
          >
            {normal.map(renderItem)}
            {danger.length > 0 && normal.length > 0 && <div className="my-1 h-px bg-border" />}
            {danger.map(renderItem)}
          </div>,
          document.body
        )}
    </>
  );
}
