/**
 * Jedna sekcja oferty: nagłówek z przełącznikami (opcja / wariant / parametr
 * pakietu) i tabela pozycji z edycją w miejscu.
 *
 * Układ trzyma się tego samego języka co dialog wydarzenia w kalendarzu i
 * edytor pakietu: kolorowa krawędź kategorii, pigułki stanu przy tytule, jeden
 * pasek narzędzi zamiast trzech osobnych rzędów. Wcześniej sekcja miała trzy
 * paski nad tabelą (tytuł, parametr, przełączniki) i na trzech sekcjach
 * zjadały pół ekranu, zanim pokazała się pierwsza pozycja.
 *
 * Pola kosztowe pokazujemy tylko wtedy, gdy backend je przysłał — użytkownik
 * bez uprawnienia `technical/oferty-koszty` w ogóle ich nie dostaje, więc
 * `showCosts` nie jest tu ukrywaniem, tylko reakcją na to, co przyszło.
 */
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, PackageCheck, RefreshCw, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { OfferItem, OfferSection, Service, OfferCatalogItem } from "@/lib/api";
import { pillClass } from "@/lib/calendar-labels";
import {
  PRICE_STALE_MONTHS,
  isPriceStale,
  priceAgeLabel,
  type PriceSourceKind,
} from "@/lib/price-age";
import { isIntegerUnit } from "@/components/warehouse/warehouseShared";
import { DecimalInput } from "./DecimalInput";
import { OfferItemPicker, type PickedItem } from "./OfferItemPicker";
import {
  OFFER_BILLING_LABEL,
  OFFER_CATEGORY_META,
  OFFER_CATEGORY_UI,
  OFFER_ITEM_KIND_LABEL,
  billingMismatch,
  forcedBilling,
  fmtPct,
  fmtPln,
  fmtPlnOrDash,
  fmtQty,
} from "./offersShared";

interface OfferSectionCardProps {
  section: OfferSection;
  items: OfferItem[];
  editable: boolean;
  showCosts: boolean;
  minMarginPct: number;
  warehouseItems: OfferCatalogItem[];
  services: Service[];
  stockByItem: Map<number, number>;
  /** Etykiety parametrów pakietu, z którego powstała sekcja („cameras" → „Liczba kamer"). */
  paramLabels?: Record<string, string>;
  onUpdateSection: (patch: {
    title?: string;
    isOptional?: boolean;
    variantGroup?: string | null;
    variantSelected?: boolean;
  }) => Promise<void>;
  /** Ponowne rozwinięcie sekcji z pakietu dla nowych wartości parametrów. */
  onReexpand: (params: Record<string, number>) => Promise<void>;
  onRemoveSection: () => Promise<void>;
  /** Brak = konto bez klucza Oferty (biblioteka pakietów tylko do odczytu) — przycisk znika. */
  onSaveAsPackage?: () => Promise<void>;
  onAddItem: (picked: PickedItem) => Promise<void>;
  onUpdateItem: (itemId: number, patch: Record<string, unknown>) => Promise<void>;
  /** Błędy pozycji z wysyłki/akceptacji (O2) — stają pod polem ilości tej pozycji. */
  itemErrors?: Record<number, string>;
  onRemoveItem: (itemId: number) => Promise<void>;
}

/** Marża pozycji liczona lokalnie — ta sama definicja co na backendzie. */
function itemMargin(item: OfferItem): number | null {
  if (item.unitCost === null || item.unitCost === undefined) return null;
  if (item.unitCost <= 0 || item.unitPrice <= 0) return null;
  return ((item.unitPrice - item.unitCost) / item.unitPrice) * 100;
}

/**
 * Katalog, z którego pochodzi cena pozycji — decyduje o progu (towary 6 mies.,
 * usługi 12). `null` dla pozycji wpisanych ręcznie: nie mają kartoteki, w
 * której ktoś mógłby cenę potwierdzić, więc nie ma czego pilnować.
 */
function priceAgeKind(item: OfferItem): PriceSourceKind | null {
  if (item.source === "manual") return null;
  return item.source === "service" ? "service" : "warehouse";
}

/**
 * Ostrzeżenie o wieku ceny: krótko na pigułkę, pełnym zdaniem do dymka.
 * W wierszu stoi obok siebie kilka pigułek, więc data i skala wieku mieszczą
 * się tylko w dymku. Liczbę miesięcy wyjmujemy z `priceAgeLabel` zamiast
 * liczyć drugi raz — reguła wieku ma zostać w `lib/price-age.ts`.
 */
function priceAgeWarning(
  priceUpdatedAt: string | null | undefined,
  kind: PriceSourceKind
): { pill: string; tip: string } {
  const label = priceAgeLabel(priceUpdatedAt, kind);
  const scope = kind === "service" ? "usług" : "towarów";
  if (!priceUpdatedAt) {
    // Etykieta sama mówi już o progu, więc dymek go nie powtarza.
    return {
      pill: "cena bez daty",
      tip: `Kartoteka nie pamięta, kiedy ostatnio zmieniono tę cenę — ${label}. Potwierdź ją przed wysłaniem oferty.`,
    };
  }
  const months = /(\d+)\s*mies\./.exec(label)?.[1];
  return {
    pill: months ? `cena sprzed ${months} mies.` : "cena nieaktualna",
    tip:
      `${label[0].toUpperCase()}${label.slice(1)} — dla ${scope} pilnujemy ` +
      `${PRICE_STALE_MONTHS[kind]} mies. Potwierdź cenę w kartotece przed wysłaniem oferty.`,
  };
}

export function OfferSectionCard({
  section,
  items,
  editable,
  showCosts,
  minMarginPct,
  warehouseItems,
  services,
  stockByItem,
  paramLabels,
  onUpdateSection,
  onReexpand,
  onRemoveSection,
  onSaveAsPackage,
  onAddItem,
  onUpdateItem,
  itemErrors,
  onRemoveItem,
}: OfferSectionCardProps) {
  const [title, setTitle] = useState(section.title);
  const [busy, setBusy] = useState(false);

  /**
   * Parametry, którymi rozwinięto sekcję z pakietu ({"cameras": 8}). Do tej pory
   * leżały w bazie martwe — teraz dają się zmienić i przeliczyć, bo przy slotach
   * z liczby kamer wynika nie tylko ILOŚĆ pozycji, ale i MODEL rejestratora.
   */
  const savedParams = useMemo<Record<string, number>>(() => {
    try {
      const v = JSON.parse(section.params);
      if (!v || typeof v !== "object" || Array.isArray(v)) return {};
      const out: Record<string, number> = {};
      for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
        const num = Number(n);
        if (Number.isFinite(num)) out[k] = num;
      }
      return out;
    } catch {
      return {};
    }
  }, [section.params]);
  const [paramDraft, setParamDraft] = useState<Record<string, number>>(savedParams);
  // Po przeliczeniu (albo przełączeniu oferty) wracamy do tego, co naprawdę
  // stoi na sekcji — inaczej pole pokazywałoby wartość, której nikt nie zapisał.
  useEffect(() => setParamDraft(savedParams), [savedParams]);
  const paramKeys = Object.keys(savedParams);

  const counted = !section.isOptional && (!section.variantGroup || section.variantSelected);
  const meta = OFFER_CATEGORY_META[section.category];
  const ui = OFFER_CATEGORY_UI[section.category];
  const sectionSum = items.reduce((a, i) => a + i.lineTotal, 0);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Operacja nie powiodła się");
    } finally {
      setBusy(false);
    }
  };

  /*
   * Zapis pola pozycji BEZ alertu: błąd (np. 400 „ilość w jednostce szt musi być
   * całkowita”) wraca do pola i staje pod nim — przy tej pozycji, której dotyczy,
   * a nie w oknie, po którym nie wiadomo, który wiersz był winny (bughunt O2).
   */
  const saveItemField = async (itemId: number, patch: Record<string, unknown>) => {
    setBusy(true);
    try {
      await onUpdateItem(itemId, patch);
    } finally {
      setBusy(false);
    }
  };

  // 6 kolumn stałych + koszt i marża + kolumna akcji tylko dla edytującego.
  const colSpan = 6 + (showCosts ? 2 : 0) + (editable ? 1 : 0);

  return (
    /*
     * BEZ `overflow-hidden`: kolorowa krawędź kategorii dostała własne
     * zaokrąglenie, bo obcinanie zawartości karty ucinało też listę podpowiedzi
     * wyszukiwarki pozycji — otwierała się i znikała na krawędzi kafelka.
     */
    <Card className={cn(!counted && "opacity-75")}>
      {/* Kolorowa krawędź kategorii — ten sam zabieg co pasek typu w dialogu
          wydarzenia: pozwala rozpoznać sekcję, zanim przeczyta się jej tytuł. */}
      <div className="flex">
        <div className={cn("w-1 shrink-0 rounded-l-lg", ui.bar)} aria-hidden />
        <CardContent className="min-w-0 flex-1 space-y-2.5 p-3">
          {/* --- Nagłówek --- */}
          <div className="flex flex-wrap items-center gap-2">
            <span className={pillClass(meta.tone)}>{meta.label}</span>
            {editable ? (
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => title !== section.title && run(() => onUpdateSection({ title }))}
                className="h-8 max-w-xs font-medium max-md:h-11"
                aria-label="Tytuł sekcji"
              />
            ) : (
              <span className="font-medium">{section.title}</span>
            )}

            {section.isOptional && <span className={pillClass("amber")}>opcja dodatkowa</span>}
            {section.variantGroup && (
              <span className={pillClass(section.variantSelected ? "emerald" : "neutral")}>
                wariant „{section.variantGroup}”
                {section.variantSelected ? " — wybrany" : " — niewybrany"}
              </span>
            )}

            <div className="ml-auto flex items-center gap-2 text-sm">
              <span className="text-xs text-muted-foreground">Razem</span>
              <strong className="tabular-nums">{fmtPln(sectionSum)}</strong>
              {!counted && <span className="text-xs text-muted-foreground">(poza kwotą)</span>}
            </div>
          </div>

          {/* --- Pasek narzędzi: parametr pakietu + przełączniki sekcji --- */}
          {editable && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-muted/40 px-2 py-1.5 text-xs">
              {section.packageId !== null && paramKeys.length > 0 && (
                <>
                  <PackageCheck className="h-3.5 w-3.5 text-muted-foreground" />
                  {paramKeys.map((k) => (
                    <label key={k} className="flex items-center gap-1.5">
                      {paramLabels?.[k] ?? k}:
                      <DecimalInput
                        live
                        min={0}
                        className="h-10 md:h-7 w-16 text-right"
                        value={paramDraft[k] ?? 0}
                        disabled={busy}
                        aria-label={paramLabels?.[k] ?? k}
                        onCommit={(v) => setParamDraft((p) => ({ ...p, [k]: v ?? 0 }))}
                      />
                    </label>
                  ))}
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-10 md:h-7"
                    disabled={busy}
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Przeliczyć sekcję „${section.title}”? Pozycje powstaną od nowa z pakietu — ` +
                            "ręczne zmiany w tej sekcji przepadną."
                        )
                      )
                        return;
                      run(() => onReexpand(paramDraft));
                    }}
                    {...tip("Pozycje wrócą z pakietu, z wariantami dobranymi do tej liczby")}
                  >
                    <RefreshCw className="mr-1 h-3.5 w-3.5" /> Przelicz
                  </Button>
                  <span className="h-4 w-px bg-border" aria-hidden />
                </>
              )}

              <label className="flex min-h-[44px] cursor-pointer items-center gap-1.5 md:min-h-0">
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-primary md:h-3.5 md:w-3.5"
                  checked={section.isOptional}
                  disabled={busy}
                  onChange={(e) => run(() => onUpdateSection({ isOptional: e.target.checked }))}
                />
                Opcja dodatkowa
              </label>

              <label className="flex items-center gap-1.5">
                Wariant:
                <Input
                  className="h-10 w-28 md:h-7"
                  key={`vg-${section.id}-${section.variantGroup ?? ""}`}
                  placeholder="np. rejestrator"
                  defaultValue={section.variantGroup ?? ""}
                  disabled={busy}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v !== (section.variantGroup ?? "")) {
                      run(() => onUpdateSection({ variantGroup: v || null }));
                    }
                  }}
                  title="Sekcje w jednej grupie to alternatywy — do sumy wchodzi jedna"
                />
              </label>
              {section.variantGroup && !section.variantSelected && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-10 md:h-7"
                  disabled={busy}
                  onClick={() => run(() => onUpdateSection({ variantSelected: true }))}
                >
                  Wybierz ten wariant
                </Button>
              )}

              <div className="ml-auto flex items-center gap-1">
                {onSaveAsPackage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-10 md:h-7"
                    disabled={busy || items.length === 0}
                    onClick={() => run(onSaveAsPackage)}
                    {...tip("Zapisz tę sekcję jako pakiet wielokrotnego użytku")}
                  >
                    <Save className="mr-1 h-3.5 w-3.5" /> Zapisz jako pakiet
                  </Button>
                )}
                {/* Z PODPISEM, nie samą ikoną: to jedyna operacja w sekcji,
                    której nie da się cofnąć, a stoi obok „Zapisz jako pakiet".
                    Ikona bez etykiety zbyt łatwo łapie przypadkowy klik. */}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-10 text-muted-foreground hover:text-destructive md:h-7"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Usunąć sekcję „${section.title}” razem z ${items.length} pozycjami? ` +
                          "Tej operacji nie da się cofnąć."
                      )
                    ) {
                      run(onRemoveSection);
                    }
                  }}
                >
                  <Trash2 className="mr-1 h-3.5 w-3.5" /> Usuń sekcję
                </Button>
              </div>
            </div>
          )}

          {/* --- Pozycje ---
              H2 (bughunt 2026-11): na telefonie (< md) wiersz tabeli staje się kartą —
              nazwa w pełnej szerokości (zawijana), pod nią rodzaj / ilość / cena / wartość
              z podpisami. Tabela z `w-full` + `truncate` dawała kolumnie „Pozycja” 0 px,
              a cenę i wartość wypychała za prawą krawędź. Desktop bez zmian. */}
          <div className="overflow-x-auto max-md:overflow-x-visible">
            <table className="w-full text-sm max-md:block">
              <thead className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground max-md:hidden [&_th]:whitespace-nowrap">
                <tr>
                  <th className="w-full py-1 pr-2 font-medium">Pozycja</th>
                  <th className="px-2 py-1 font-medium">Rodzaj · rozliczenie</th>
                  <th className="px-2 py-1 text-right font-medium">Ilość</th>
                  <th className="px-2 py-1 font-medium">J.m.</th>
                  {showCosts && <th className="px-2 py-1 text-right font-medium">Koszt jedn.</th>}
                  <th className="px-2 py-1 text-right font-medium">Cena jedn.</th>
                  {showCosts && <th className="px-2 py-1 text-right font-medium">Marża</th>}
                  <th className="px-2 py-1 text-right font-medium">Wartość</th>
                  {editable && <th className="w-8" />}
                </tr>
              </thead>
              <tbody className="max-md:block">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={colSpan} className="py-4 text-center text-muted-foreground max-md:block">
                      Sekcja jest pusta — dodaj pozycję poniżej.
                    </td>
                  </tr>
                ) : (
                  items.map((item) => {
                    const margin = itemMargin(item);
                    const low = minMarginPct > 0 && margin !== null && margin < minMarginPct;
                    const lowStock = item.stock !== null && item.stock < item.qty;
                    const ageKind = priceAgeKind(item);
                    // Towar z magazynu w sztukach/kompletach nie dzieli się (bughunt O2) —
                    // ta sama lista jednostek co w magazynie i w backendzie.
                    const intUnitMsg =
                      item.source === "warehouse" && isIntegerUnit(item.unit)
                        ? `W „${item.unit}” tylko liczba całkowita`
                        : null;
                    const zeroPrice = item.unitPrice <= 0;
                    const staleAge =
                      ageKind && isPriceStale(item.priceUpdatedAt, ageKind)
                        ? priceAgeWarning(item.priceUpdatedAt, ageKind)
                        : null;
                    return (
                      <tr
                        key={item.id}
                        className="border-b last:border-0 hover:bg-muted/30 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:py-2"
                        data-testid="offer-item-row"
                      >
                        {/* Nazwa i jej metryczki w JEDNEJ linii — druga linia pod
                            każdą pozycją podwajała wysokość sekcji, a „na stanie 72"
                            to informacja poboczna. */}
                        <td className="max-w-0 py-1 pr-2 max-md:w-full max-md:max-w-full max-md:basis-full max-md:pr-0">
                          <div className="flex items-center gap-1.5 max-md:flex-wrap">
                            <span
                              className={cn(
                                "md:truncate max-md:break-words max-md:font-medium",
                                item.isOptional && "italic text-muted-foreground"
                              )}
                              title={item.name}
                            >
                              {item.name}
                            </span>
                            {item.isOptional && (
                              <span className={pillClass("amber", { compact: true })}>opcja</span>
                            )}
                            {item.billing === "monthly" && (
                              <span className={pillClass("emerald", { compact: true })}>
                                {OFFER_BILLING_LABEL[item.billing]}
                              </span>
                            )}
                            {lowStock && (
                              <span
                                className={pillClass("amber", { compact: true })}
                                {...tip(`Na stanie ${fmtQty(item.stock ?? 0)} — mniej niż w ofercie`)}
                              >
                                stan {fmtQty(item.stock ?? 0)}
                              </span>
                            )}
                            {item.priceDrift !== null && (
                              <span
                                className={pillClass("amber", { compact: true })}
                                {...tip("Cena w kartotece różni się od tej na ofercie")}
                              >
                                kartoteka {fmtPln(item.priceDrift)}
                              </span>
                            )}
                            {/* Obok „kartoteka …", nie zamiast: tamta mówi, że cena
                                w kartotece ZMIENIŁA się względem oferty, ta — że nikt
                                jej od dawna nie potwierdzał. Obie naraz to sensowny
                                stan (stara cena, która właśnie drgnęła), więc żadna
                                drugiej nie wycisza. */}
                            {staleAge && (
                              <span
                                className={pillClass("red", { compact: true })}
                                {...tip(staleAge.tip)}
                              >
                                {staleAge.pill}
                              </span>
                            )}
                            {/* Pozycja ręczna startuje z ceną 0 (bughunt O13) — zapomniana
                                cena nie może po cichu pojechać do klienta. */}
                            {zeroPrice && (
                              <span
                                className={pillClass("red", { compact: true })}
                                data-testid="offer-item-zero-price"
                                {...tip("Pozycja ma cenę 0 zł — wpisz cenę albo usuń pozycję przed wysłaniem")}
                              >
                                cena 0 zł
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-xs text-muted-foreground max-md:px-0">
                          {/* Rodzaj + rozliczenie. Rozliczenie WYNIKA z rodzaju (Sprzęt i
                              Robocizna — jednorazowo, Abonament — miesięcznie); wybór tylko
                              przy „Inne”. Pozycja ręczna i usługa wybierają rodzaj (bughunt O8:
                              słup spoza kartoteki to sprzęt — wchodzi do dzierżawy); towar
                              z magazynu zostaje sprzętem. */}
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 md:flex-nowrap">
                            <span className="text-[11px] md:hidden">Rodzaj</span>
                            {editable && item.source !== "warehouse" ? (
                              <select
                                className="h-10 rounded-md border border-input bg-background px-1.5 text-xs text-foreground md:h-7"
                                value={item.kind}
                                disabled={busy}
                                aria-label={`Rodzaj pozycji: ${item.name}`}
                                data-testid="offer-item-kind"
                                onChange={(e) => {
                                  const kind = e.target.value as OfferItem["kind"];
                                  run(() =>
                                    onUpdateItem(item.id, { kind, billing: forcedBilling(kind) ?? item.billing })
                                  );
                                }}
                              >
                                <option value="material">Sprzęt</option>
                                <option value="labour">Robocizna</option>
                                <option value="subscription">Abonament</option>
                                <option value="other">Inne</option>
                              </select>
                            ) : (
                              <span className="text-foreground/80">{OFFER_ITEM_KIND_LABEL[item.kind]}</span>
                            )}
                            <span className="text-[11px] md:hidden">· rozliczenie</span>
                            {editable && item.kind === "other" ? (
                              <select
                                className="h-10 rounded-md border border-input bg-background px-1.5 text-xs text-foreground md:h-7"
                                value={item.billing}
                                disabled={busy}
                                aria-label={`Rozliczenie: ${item.name}`}
                                data-testid="offer-item-billing"
                                onChange={(e) =>
                                  run(() => onUpdateItem(item.id, { billing: e.target.value as OfferItem["billing"] }))
                                }
                              >
                                <option value="one_time">jednorazowo</option>
                                <option value="monthly">miesięcznie</option>
                              </select>
                            ) : billingMismatch(item.kind, item.billing) ? (
                              editable ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  data-testid="offer-item-billing-mismatch"
                                  className={cn(pillClass("amber", { compact: true }), "whitespace-nowrap")}
                                  onClick={() =>
                                    run(() => onUpdateItem(item.id, { billing: forcedBilling(item.kind) ?? item.billing }))
                                  }
                                  {...tip(
                                    `Nietypowe rozliczenie: „${OFFER_ITEM_KIND_LABEL[item.kind]}” ${OFFER_BILLING_LABEL[item.billing]}. ` +
                                      `Pozycja liczy się jak dotąd. Kliknij, żeby ustawić „${OFFER_BILLING_LABEL[forcedBilling(item.kind) ?? item.billing]}”, ` +
                                      `albo zmień rodzaj na „Abonament” lub „Inne”.`
                                  )}
                                >
                                  nietypowe: {OFFER_BILLING_LABEL[item.billing]} · popraw
                                </button>
                              ) : (
                                <span className={pillClass("amber", { compact: true })}>
                                  nietypowe: {OFFER_BILLING_LABEL[item.billing]}
                                </span>
                              )
                            ) : (
                              <span data-testid="offer-item-billing-fixed">{OFFER_BILLING_LABEL[item.billing]}</span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-1 text-right max-md:px-0">
                          <span className="mr-1 text-[11px] text-muted-foreground md:hidden">Ilość</span>
                          {editable ? (
                            <DecimalInput
                              value={item.qty}
                              min={0}
                              integer={intUnitMsg ?? undefined}
                              staticError={
                                itemErrors?.[item.id] ??
                                (intUnitMsg && !Number.isInteger(item.qty) ? intUnitMsg : null)
                              }
                              errorAlign="right"
                              className="h-10 w-20 text-right md:h-7"
                              aria-label={`Ilość: ${item.name}`}
                              data-testid="offer-item-qty"
                              onCommit={(v) => saveItemField(item.id, { qty: v })}
                            />
                          ) : (
                            <span className="tabular-nums">{fmtQty(item.qty)}</span>
                          )}
                        </td>
                        <td className="px-2 py-1 text-xs text-muted-foreground max-md:px-0">{item.unit}</td>
                        {showCosts && (
                          <td className="px-2 py-1 text-right tabular-nums text-muted-foreground max-md:px-0">
                            <span className="mr-1 text-[11px] md:hidden">Koszt</span>
                            {editable && item.source === "manual" ? (
                              /* Koszt pozycji RĘCZNEJ (bughunt O3) — nie ma kartoteki, z której
                                 by przyszedł. Puste = koszt nieznany: pozycja wypada z marży,
                                 a podsumowanie mówi, ilu pozycji brakuje. */
                              <DecimalInput
                                value={item.unitCost ?? null}
                                min={0}
                                amount
                                empty="null"
                                placeholder="brak"
                                errorAlign="right"
                                className="h-10 w-24 text-right md:h-7"
                                aria-label={`Koszt jednostkowy: ${item.name}`}
                                data-testid="offer-item-cost"
                                onCommit={(v) => saveItemField(item.id, { unitCost: v })}
                              />
                            ) : (
                              fmtPlnOrDash(item.unitCost)
                            )}
                          </td>
                        )}
                        <td className="px-2 py-1 text-right max-md:px-0">
                          <span className="mr-1 text-[11px] text-muted-foreground md:hidden">Cena</span>
                          {editable ? (
                            <DecimalInput
                              value={item.unitPrice}
                              min={0}
                              amount
                              errorAlign="right"
                              className="h-10 w-24 text-right md:h-7"
                              aria-label={`Cena jednostkowa: ${item.name}`}
                              data-testid="offer-item-price"
                              onCommit={(v) => saveItemField(item.id, { unitPrice: v })}
                            />
                          ) : (
                            <span className="tabular-nums">{fmtPln(item.unitPrice)}</span>
                          )}
                        </td>
                        {showCosts && (
                          <td
                            className={cn(
                              "px-2 py-1 text-right tabular-nums max-md:px-0",
                              low ? "font-semibold text-red-600" : "text-muted-foreground"
                            )}
                            title={
                              low
                                ? `Marża poniżej progu ${minMarginPct}%`
                                : margin === null
                                  ? "Brak kosztu — marży nie da się policzyć"
                                  : undefined
                            }
                          >
                            <span className="mr-1 text-[11px] font-normal text-muted-foreground md:hidden">Marża</span>
                            {low && <AlertTriangle className="mr-1 inline h-3 w-3" />}
                            {fmtPct(margin)}
                          </td>
                        )}
                        <td className="px-2 py-1 text-right font-medium tabular-nums max-md:ml-auto max-md:px-0">
                          <span className="mr-1 text-[11px] font-normal text-muted-foreground md:hidden">Wartość</span>
                          {fmtPln(item.lineTotal)}
                        </td>
                        {editable && (
                          <td className="px-1 py-1 max-md:px-0">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-10 w-10 p-0 text-muted-foreground hover:text-destructive md:h-7 md:w-7"
                              disabled={busy}
                              onClick={() => run(() => onRemoveItem(item.id))}
                              {...tip("Usuń pozycję")}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {editable && (
            <OfferItemPicker
              items={warehouseItems}
              services={services}
              stockByItem={stockByItem}
              disabled={busy}
              onPick={(picked) => run(() => onAddItem(picked))}
            />
          )}

          {section.packageId !== null && (
            <p className="text-[11px] text-muted-foreground">
              Sekcja powstała z zapisanego pakietu.
            </p>
          )}
        </CardContent>
      </div>
    </Card>
  );
}
