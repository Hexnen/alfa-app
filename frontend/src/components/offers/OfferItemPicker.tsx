/**
 * Wyszukiwarka pozycji do oferty — JEDNO pole nad dwoma katalogami: magazynem
 * i usługami.
 *
 * Celowo nie jest to picker magazynowy z `WarehouseDocumentForm`: tam szuka się
 * wyłącznie towaru, a przy składaniu oferty sprzęt i robocizna dokładają się
 * naprzemiennie („kamera, montaż kamery, kamera…”). Rozdzielenie ich na dwie
 * kontrolki zmuszałoby do ciągłego przełączania kontekstu.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { PencilLine, Package, Wrench } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { Service, OfferCatalogItem } from "@/lib/api";
import { fmtPln, fmtQty } from "./offersShared";

export interface PickedItem {
  /** `manual` — pozycja spoza katalogu, wpisana z ręki (nazwa = to, co wpisano). */
  source: "warehouse" | "service" | "manual";
  warehouseItemId?: number;
  serviceId?: number;
  name: string;
  unit: string;
}

interface OfferItemPickerProps {
  items: OfferCatalogItem[];
  services: Service[];
  /** Stany magazynowe (suma po magazynach) — podpowiedź „na stanie N". */
  stockByItem: Map<number, number>;
  onPick: (picked: PickedItem) => void;
  disabled?: boolean;
  placeholder?: string;
}

const MAX_SUGGESTIONS = 8;

export function OfferItemPicker({
  items,
  services,
  stockByItem,
  onPick,
  disabled = false,
  placeholder = "Dodaj pozycję — szukaj w magazynie i usługach…",
}: OfferItemPickerProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const blurTimer = useRef<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  /*
   * KIERUNEK LISTY. Wyszukiwarka stoi na dole sekcji, często tuż nad lepkim
   * paskiem podsumowania — lista otwierana w dół wychodziła poza ekran i
   * pierwsze podpowiedzi lądowały pod paskiem albo za krawędzią kafelka.
   * Mierzymy miejsce pod polem i nad nim, wybieramy stronę z większym zapasem
   * i tniemy wysokość do tego, co faktycznie zostało. Mierzymy też przy
   * przewijaniu, bo strona jedzie pod otwartą listą.
   */
  const [drop, setDrop] = useState<{ up: boolean; maxH: number }>({ up: false, maxH: 288 });

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const matchedItems = items
      .filter((i) => !i.isArchived)
      .filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          (i.sku ?? "").toLowerCase().includes(q) ||
          (i.manufacturer ?? "").toLowerCase().includes(q)
      )
      .slice(0, MAX_SUGGESTIONS);
    const matchedServices = services
      .filter((s) => s.active)
      .filter((s) => s.name.toLowerCase().includes(q))
      .slice(0, MAX_SUGGESTIONS);
    // Sprzęt najpierw: oferta zwykle zaczyna się od tego, co klient dostaje,
    // a robocizna dokłada się do konkretnej pozycji sprzętowej.
    return [
      ...matchedItems.map((i) => ({ type: "warehouse" as const, item: i })),
      ...matchedServices.map((s) => ({ type: "service" as const, service: s })),
    ].slice(0, MAX_SUGGESTIONS * 2);
  }, [query, items, services]);

  /*
   * Pozycja spoza katalogu (QA W1): przy pustym katalogu handlowiec nie miał jak
   * dopisać np. „Abonament monitoringu” — wyszukiwarka nic nie znajdowała.
   * Ostatni wiersz listy = „Dodaj «…» jako własną pozycję”; Enter robi to samo,
   * gdy nic z katalogu nie pasuje.
   */
  const manualName = query.trim();
  const canManual = manualName.length >= 2;
  const showList = open && (suggestions.length > 0 || canManual);
  const pickManual = () => {
    if (!canManual) return;
    pick({ source: "manual", name: manualName, unit: "szt" });
  };
  useEffect(() => {
    if (!showList) return;
    const measure = () => {
      const el = boxRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 16;
      const above = r.top - 16;
      const up = below < 220 && above > below;
      setDrop({ up, maxH: Math.max(140, Math.min(288, up ? above : below)) });
    };
    measure();
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [showList, suggestions.length]);

  const pick = (picked: PickedItem) => {
    onPick(picked);
    setQuery("");
    setOpen(false);
  };

  return (
    <div className="relative" ref={boxRef}>
      <Input
        value={query}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && suggestions.length === 0 && canManual) {
            e.preventDefault();
            pickManual();
          }
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          // Krótka zwłoka: bez niej blur zamyka listę, zanim klik zdąży wybrać.
          blurTimer.current = window.setTimeout(() => setOpen(false), 150);
        }}
      />
      {showList && (
        <div
          className={`absolute z-30 w-full overflow-y-auto rounded-md border bg-background shadow-lg ${
            drop.up ? "bottom-full mb-1" : "mt-1"
          }`}
          style={{ maxHeight: drop.maxH }}
        >
          {suggestions.map((s) =>
            s.type === "warehouse" ? (
              <button
                key={`w-${s.item.id}`}
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent"
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (blurTimer.current) window.clearTimeout(blurTimer.current);
                  pick({
                    source: "warehouse",
                    warehouseItemId: s.item.id,
                    name: s.item.name,
                    unit: s.item.unit,
                  });
                }}
              >
                <Package className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">
                  {s.item.name}
                  {s.item.manufacturer && (
                    <span className="text-muted-foreground"> · {s.item.manufacturer}</span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {s.item.effectiveSalePrice !== null
                    ? fmtPln(s.item.effectiveSalePrice)
                    : "bez ceny"}{" "}
                  · na stanie {fmtQty(stockByItem.get(s.item.id) ?? 0)}
                </span>
              </button>
            ) : (
              <button
                key={`s-${s.service.id}`}
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent"
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (blurTimer.current) window.clearTimeout(blurTimer.current);
                  pick({
                    source: "service",
                    serviceId: s.service.id,
                    name: s.service.name,
                    unit: s.service.unit,
                  });
                }}
              >
                <Wrench className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">{s.service.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {fmtPln(s.service.price)} / {s.service.unit}
                </span>
              </button>
            )
          )}
          {canManual && (
            <button
              type="button"
              className="flex min-h-[44px] w-full items-center gap-2 border-t px-3 py-2 text-left text-sm hover:bg-accent md:min-h-0"
              onMouseDown={(e) => {
                e.preventDefault();
                if (blurTimer.current) window.clearTimeout(blurTimer.current);
                pickManual();
              }}
              data-testid="offer-item-manual"
            >
              <PencilLine className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate">
                Dodaj „{manualName}” jako własną pozycję
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">cena do wpisania</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
