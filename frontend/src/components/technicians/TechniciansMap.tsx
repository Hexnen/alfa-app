/**
 * Podzakładka „Mapa techników” (Techniczny → Technicy).
 *
 *  - Leaflet z CDN (`@/lib/leaflet-loader`), kafle OSM, maska zagranicy
 *    (`@/assets/poland-outline`) jak w mapie realizacji.
 *  - Warstwa województw: intensywność = liczba techników (po filtrach), którzy
 *    mają dane województwo w zakresie; tooltip z nazwiskami.
 *  - Markery baz: pinezka SVG (`pinSvg`), kolor = typ technika.
 *  - Filtry: status (aktywni domyślnie) / typ / konkretny technik — wybrany
 *    technik podświetla swoje województwa, reszta blednie.
 *  - Lista boczna (na mobile pod mapą): klik → wybór + przybliżenie do bazy,
 *    a bez bazy do prostokąta jego województw. Technicy bez bazy i bez zakresu
 *    dostają plakietkę „bez obszaru” i licznik nad listą.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- Leaflet ładowany z CDN, globalne `L` nie ma typów */
import { useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, MapPin, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { pillClass } from "@/lib/calendar-labels";
import type { Technician } from "@/lib/api";
import { POLAND_RING } from "@/assets/poland-outline";
import { loadLeaflet, OSM_ATTRIBUTION, OSM_TILE_URL } from "@/lib/leaflet-loader";
import {
  loadVoivodeshipsGeo,
  normalizeRegions,
  pinSvg,
  regionsBounds,
  voivodeshipShort,
  type VoivodeshipCollection,
} from "@/lib/voivodeships";
import {
  TECHNICIAN_RANGE_KM,
  passesMapFilters,
  technicianAreaKind,
  type MapStatusFilter,
} from "@/lib/technician-range";

declare const L: any;

const POLAND_BOUNDS: [[number, number], [number, number]] = [
  [49.0, 14.07],
  [54.84, 24.15],
];
const MAX_BOUNDS: [[number, number], [number, number]] = [
  [47.6, 12.2],
  [56.4, 26.2],
];
const WORLD_RING: [number, number][] = [
  [-180, -90],
  [180, -90],
  [180, 90],
  [-180, 90],
  [-180, -90],
];

const TYPE_COLOR: Record<Technician["type"], string> = {
  internal: "#059669", // emerald-600 — jak plakietka „Wewnętrzny”
  external: "#0284c7", // sky-600 — jak plakietka „Zewnętrzny”
};

/**
 * Skala pokrycia (indygo), indeks = liczba techników przycięta do długości.
 * Już „1” musi być wyraźnie odróżnialne od „0” (0 = prawie przezroczyste),
 * kolejne stopnie rosną i jasnością, i kryciem — czytelne też w ciemnym motywie
 * (kafle OSM zostają jasne, więc kolory liczą się względem jasnego podkładu).
 */
const COVER_FILL = ["#94a3b8", "#818cf8", "#6366f1", "#4338ca", "#1e1b4b"];
const COVER_OPACITY = [0.04, 0.42, 0.52, 0.6, 0.68];
const coverStep = (n: number) => Math.min(n, COVER_FILL.length - 1);

function themeColor(name: string, fallback: string): string {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return raw ? `hsl(${raw})` : fallback;
  } catch {
    return fallback;
  }
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** 1 technik, 2–4 techników… — polska odmiana liczebnika. */
function techniciansCount(n: number): string {
  if (n === 1) return "1 technik";
  const d = n % 10;
  const dd = n % 100;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return `${n} technicy`;
  return `${n} techników`;
}

const fullName = (t: Technician) => `${t.firstName ?? ""} ${t.lastName}`.trim();
const hasBase = (t: Technician) => t.baseLat != null && t.baseLng != null;
const hasArea = (t: Technician) => hasBase(t) || (t.regions?.length ?? 0) > 0;

export interface TechniciansMapProps {
  technicians: Technician[];
  loading?: boolean;
  /** Edycja technika (otwiera formularz); brak = bez przycisku. */
  onEdit?: (t: Technician) => void;
}

export function TechniciansMap({ technicians, loading, onEdit }: TechniciansMapProps) {
  const [status, setStatus] = useState<MapStatusFilter>("active");
  const [type, setType] = useState<"all" | Technician["type"]>("all");
  const [selected, setSelected] = useState<string>("all");

  const elRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const geoLayerRef = useRef<any>(null);
  const markersRef = useRef<any>(null);
  const radiusRef = useRef<any>(null);
  const [geo, setGeo] = useState<VoivodeshipCollection | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  const filtered = useMemo(
    () =>
      technicians
        .filter((t) => passesMapFilters(t, status, type))
        .sort(
          (a, b) =>
            a.lastName.localeCompare(b.lastName, "pl") ||
            (a.firstName ?? "").localeCompare(b.firstName ?? "", "pl")
        ),
    [technicians, status, type]
  );

  const selectedTech = filtered.find((t) => String(t.id) === selected) ?? null;
  const selectedId = selectedTech?.id ?? null;
  // Bughunt F6: wybór, który wypadł z filtrów (albo z listy po odświeżeniu), jest zerowany —
  // nie tylko maskowany — żeby nie „wracał” po przełączeniu filtra z powrotem.
  if (selected !== "all" && !selectedTech && !loading && technicians.length > 0) setSelected("all");
  const selectedKind = selectedTech ? technicianAreaKind(selectedTech) : null;

  /** Zmiana filtra: gdy wybrany technik z niego wypada — „wszyscy” i kadr na całą Polskę. */
  const changeFilters = (nextStatus: MapStatusFilter, nextType: "all" | Technician["type"]) => {
    setStatus(nextStatus);
    setType(nextType);
    if (selectedTech && !passesMapFilters(selectedTech, nextStatus, nextType)) {
      setSelected("all");
      mapRef.current?.fitBounds(POLAND_BOUNDS, { padding: [8, 8] });
    }
  };

  /** Województwo → technicy (z listy po filtrach). */
  const byRegion = useMemo(() => {
    const m = new Map<string, Technician[]>();
    for (const t of filtered)
      for (const r of normalizeRegions(t.regions)) {
        const arr = m.get(r) ?? [];
        arr.push(t);
        m.set(r, arr);
      }
    return m;
  }, [filtered]);

  const noArea = filtered.filter((t) => !hasArea(t));

  // Inicjalizacja mapy (raz).
  useEffect(() => {
    let cancelled = false;
    let ro: ResizeObserver | null = null;
    Promise.all([loadLeaflet(), loadVoivodeshipsGeo()])
      .then(([, g]) => {
        if (cancelled || !elRef.current || mapRef.current) return;
        if (typeof (window as any).L === "undefined") {
          setFailed(true);
          return;
        }
        const map = L.map(elRef.current, {
          zoomControl: true,
          scrollWheelZoom: false,
          maxBounds: MAX_BOUNDS,
          maxBoundsViscosity: 0.8,
          minZoom: 5,
        });
        L.tileLayer(OSM_TILE_URL, { maxZoom: 18, attribution: OSM_ATTRIBUTION }).addTo(map);
        L.geoJSON(
          { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [WORLD_RING, POLAND_RING] } },
          {
            interactive: false,
            style: { stroke: false, fillColor: themeColor("--muted", "#e2e8f0"), fillOpacity: 0.9, fillRule: "evenodd" },
          }
        ).addTo(map);
        geoLayerRef.current = L.geoJSON(g, {
          onEachFeature: (_f: any, l: any) => {
            l.on("mouseover", () => l.setStyle({ weight: 2.5 }));
            l.on("mouseout", () => l.setStyle({ weight: l.options._baseWeight ?? 1 }));
          },
        }).addTo(map);
        radiusRef.current = L.layerGroup().addTo(map);
        markersRef.current = L.layerGroup().addTo(map);
        map.on("click", () => map.scrollWheelZoom.enable());
        map.on("mouseout", () => map.scrollWheelZoom.disable());
        map.fitBounds(POLAND_BOUNDS, { padding: [8, 8], animate: false });
        mapRef.current = map;
        setTimeout(() => map.invalidateSize(), 60);
        if (typeof ResizeObserver !== "undefined") {
          ro = new ResizeObserver(() => map.invalidateSize());
          ro.observe(elRef.current);
        }
        setGeo(g);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      ro?.disconnect();
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        geoLayerRef.current = null;
        markersRef.current = null;
        radiusRef.current = null;
      }
    };
  }, []);

  // Styl + tooltip województw.
  useEffect(() => {
    const layer = geoLayerRef.current;
    if (!ready || !layer) return;
    const sel = selectedTech ? new Set<string>(normalizeRegions(selectedTech.regions)) : null;
    // F5: technik z samą bazą — jego realny zakres to okrąg 100 km (tak liczy kalendarz).
    const radius = radiusRef.current;
    radius?.clearLayers();
    if (radius && selectedTech && technicianAreaKind(selectedTech) === "radius") {
      L.circle([selectedTech.baseLat, selectedTech.baseLng], {
        radius: TECHNICIAN_RANGE_KM * 1000,
        color: "#b91c1c",
        weight: 2,
        dashArray: "6 6",
        fillColor: "#ef4444",
        fillOpacity: 0.12,
        interactive: false,
      }).addTo(radius);
    }
    layer.eachLayer((l: any) => {
      const code: string = l.feature?.properties?.nazwa ?? "";
      const list = byRegion.get(code) ?? [];
      let style;
      if (sel) {
        style = sel.has(code)
          ? { color: "#b91c1c", weight: 2, fillColor: "#ef4444", fillOpacity: 0.4 }
          : { color: "#94a3b8", weight: 1, fillColor: "#94a3b8", fillOpacity: 0.04 };
      } else {
        const s = coverStep(list.length);
        style = { color: "#475569", weight: 1, fillColor: COVER_FILL[s], fillOpacity: COVER_OPACITY[s] };
      }
      l.options._baseWeight = style.weight;
      l.setStyle(style);
      const names = list.map(fullName);
      const shown = names.slice(0, 12).map(esc).join("<br>");
      const more = names.length > 12 ? `<br>… i ${names.length - 12} więcej` : "";
      l.unbindTooltip();
      l.bindTooltip(
        `<b>${esc(code)}</b><br>${list.length ? `${techniciansCount(list.length)}:<br>${shown}${more}` : "brak techników"}`,
        { sticky: true, direction: "top" }
      );
    });
  }, [ready, byRegion, selectedTech]);

  // Markery baz.
  useEffect(() => {
    const group = markersRef.current;
    if (!ready || !group) return;
    group.clearLayers();
    for (const t of filtered) {
      if (!hasBase(t)) continue;
      const isSel = t.id === selectedId;
      const dim = selectedId != null && !isSel;
      const size = isSel ? 30 : 22;
      const h = Math.round(size * 1.25);
      // Pinezka zasłania podpis miasta z kafla OSM (leży dokładnie w punkcie bazy),
      // więc dokładamy własny podpis na prawo od pinezki, z jasną obwódką.
      const label = t.baseLabel
        ? `<span style="position:absolute;left:${size + 2}px;bottom:${Math.round(h * 0.35)}px;` +
          `white-space:nowrap;font:600 ${isSel ? 12 : 11}px/1.1 system-ui,sans-serif;color:#0f172a;` +
          `text-shadow:0 0 2px #fff,0 0 2px #fff,0 0 3px #fff,0 0 4px #fff;pointer-events:none">` +
          `${esc(t.baseLabel)}</span>`
        : "";
      const m = L.marker([t.baseLat, t.baseLng], {
        icon: L.divIcon({
          className: "",
          html:
            `<div style="position:relative;opacity:${dim ? 0.45 : 1}">` +
            `${pinSvg(TYPE_COLOR[t.type] ?? "#475569", size)}${label}</div>`,
          iconSize: [size, h],
          iconAnchor: [size / 2, h - 1],
        }),
        zIndexOffset: isSel ? 1000 : 0,
      });
      m.bindTooltip(
        `<b>${esc(fullName(t))}</b>${t.baseLabel ? `<br>${esc(t.baseLabel)}` : ""}`,
        { direction: "top", offset: [0, -Math.round(h * 0.9)] }
      );
      m.on("click", () => setSelected(String(t.id)));
      m.addTo(group);
    }
  }, [ready, filtered, selectedId]);

  /** Przybliżenie do technika: baza, a bez bazy — prostokąt jego województw. */
  const focus = (t: Technician) => {
    setSelected(String(t.id));
    const map = mapRef.current;
    if (!map) return;
    const kind = technicianAreaKind(t);
    if (kind === "radius") {
      // Cały okrąg 100 km w kadrze (F5).
      map.fitBounds(L.latLng(t.baseLat, t.baseLng).toBounds(TECHNICIAN_RANGE_KM * 2000), { padding: [16, 16] });
      return;
    }
    if (hasBase(t)) {
      map.setView([t.baseLat, t.baseLng], Math.max(map.getZoom(), 8));
      return;
    }
    const b = geo ? regionsBounds(geo, t.regions ?? []) : null;
    if (b) map.fitBounds(b, { padding: [20, 20] });
    // F5: bez obszaru — nie ma czego pokazać, wracamy do całej Polski (zamiast starego kadru).
    else map.fitBounds(POLAND_BOUNDS, { padding: [8, 8] });
  };

  const resetView = () => {
    setSelected("all");
    mapRef.current?.fitBounds(POLAND_BOUNDS, { padding: [8, 8] });
  };

  const legendMax = Math.max(0, ...[...byRegion.values()].map((l) => l.length));

  return (
    <div className="space-y-3" data-testid="technicians-map">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={status} onValueChange={(v) => changeFilters(v as MapStatusFilter, type)}>
          <SelectTrigger className="w-[170px]" data-testid="technicians-map-filter-status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Aktywni</SelectItem>
            <SelectItem value="archived">Archiwalni</SelectItem>
            <SelectItem value="all">Wszyscy</SelectItem>
          </SelectContent>
        </Select>
        <Select value={type} onValueChange={(v) => changeFilters(status, v as typeof type)}>
          <SelectTrigger className="w-[170px]" data-testid="technicians-map-filter-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Wszystkie typy</SelectItem>
            <SelectItem value="internal">Wewnętrzni</SelectItem>
            <SelectItem value="external">Zewnętrzni</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={selectedTech ? String(selectedTech.id) : "all"}
          onValueChange={(v) => {
            const t = filtered.find((x) => String(x.id) === v);
            if (t) focus(t);
            else setSelected("all");
          }}
        >
          <SelectTrigger className="w-[230px]" data-testid="technicians-map-filter-tech">
            <SelectValue placeholder="Technik" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Wszyscy technicy</SelectItem>
            {filtered.map((t) => (
              <SelectItem key={t.id} value={String(t.id)}>
                {fullName(t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="ghost"
          size="sm"
          onClick={resetView}
          data-testid="technicians-map-reset"
          disabled={!ready}
        >
          <Crosshair className="mr-1 h-4 w-4" />
          Cała Polska
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* `isolate` OBOWIĄZKOWE (Bughunt F1, wzorzec JobsMap): panele Leafleta mają z-index
            200–700 i bez własnego kontekstu układania przykrywały listy Selectów i Dialog
            „Edytuj technika” (portale Radixa z-50). */}
        <div className="relative isolate overflow-hidden rounded-lg border bg-card">
          <div
            ref={elRef}
            data-testid="technicians-map-canvas"
            className="h-[380px] w-full bg-muted sm:h-[520px]"
          />
          {!ready && !failed && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
              Ładowanie mapy…
            </div>
          )}
          {failed && (
            <div
              data-testid="technicians-map-failed"
              className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-muted-foreground"
            >
              Nie udało się wczytać mapy (brak połączenia z serwerem map?). Lista techników obok działa.
            </div>
          )}
          {ready && (
            <div
              data-testid="technicians-map-legend"
              className="border-t bg-background px-2 py-1.5 text-[11px] sm:absolute sm:bottom-2 sm:left-2 sm:z-[500] sm:max-w-[calc(100%-1rem)] sm:rounded-md sm:border sm:bg-background/90 sm:shadow-sm"
            >
              {selectedTech && selectedKind === "regions" ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-3 w-3 rounded-sm" style={{ background: "#ef4444", opacity: 0.6 }} />
                  Zakres: {fullName(selectedTech)}
                </span>
              ) : selectedTech && selectedKind === "radius" ? (
                <span className="inline-flex items-center gap-1.5" data-testid="technicians-map-legend-radius">
                  <span className="inline-block h-3 w-3 rounded-full border-2 border-dashed border-red-700" />
                  {fullName(selectedTech)}: bez województw — zasięg {TECHNICIAN_RANGE_KM} km od bazy
                </span>
              ) : selectedTech ? (
                <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400" data-testid="technicians-map-legend-no-area">
                  {fullName(selectedTech)}: bez obszaru — uzupełnij bazę lub województwa w formularzu
                </span>
              ) : (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-muted-foreground">Techników w województwie:</span>
                  {COVER_FILL.map((c, i) => (
                    // Biały podkład = jasne kafle pod mapą → próbka ma ten sam odcień co województwo.
                    <span key={c} className="inline-flex items-center gap-1">
                      <span className="inline-block h-3 w-3 overflow-hidden rounded-sm border border-slate-400/60 bg-white">
                        <span
                          className="block h-full w-full"
                          style={{ background: c, opacity: Math.max(COVER_OPACITY[i], 0.12) }}
                        />
                      </span>
                      {i === COVER_FILL.length - 1 ? `${i}+` : i}
                    </span>
                  ))}
                  <span className="inline-flex items-center gap-1 sm:ml-1">
                    <span dangerouslySetInnerHTML={{ __html: pinSvg(TYPE_COLOR.internal, 10) }} />
                    wewn.
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span dangerouslySetInnerHTML={{ __html: pinSvg(TYPE_COLOR.external, 10) }} />
                    zewn.
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="rounded-lg border bg-card lg:max-h-[520px] lg:overflow-y-auto" data-testid="technicians-map-list">
          <div className="sticky top-0 z-10 border-b bg-card px-3 py-2 text-xs text-muted-foreground">
            {loading ? "Ładowanie…" : techniciansCount(filtered.length)}
            {legendMax > 0 && !loading && ` · maks. ${legendMax} w województwie`}
            {noArea.length > 0 && (
              <div className="mt-1 text-amber-700 dark:text-amber-400" data-testid="technicians-map-no-area">
                Bez obszaru: {noArea.length} — uzupełnij bazę lub województwa w formularzu technika.
              </div>
            )}
          </div>
          {!loading && filtered.length === 0 && (
            <div className="px-3 py-8 text-center text-sm text-muted-foreground">
              Brak techników dla wybranych filtrów
            </div>
          )}
          <ul>
            {filtered.map((t) => {
              const regions = normalizeRegions(t.regions);
              const isSel = t.id === selectedId;
              return (
                <li key={t.id} className="border-b last:border-0">
                  <div
                    className={cn(
                      "flex items-start gap-2 px-3 py-2 transition-colors hover:bg-accent/50",
                      isSel && "bg-accent"
                    )}
                  >
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => focus(t)}
                      data-testid={`technicians-map-item-${t.id}`}
                    >
                      <div className="flex items-center gap-1.5 text-sm font-medium">
                        <span
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                          style={{ background: TYPE_COLOR[t.type] }}
                        />
                        <span className="truncate">{fullName(t)}</span>
                        {!t.active && <span className={pillClass("muted", { compact: true })}>archiwalny</span>}
                      </div>
                      {hasArea(t) ? (
                        <div className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
                          {t.baseLabel && (
                            <div className="flex items-center gap-1 truncate">
                              <MapPin className="h-3 w-3 shrink-0" />
                              <span className="truncate">{t.baseLabel}</span>
                            </div>
                          )}
                          {regions.length > 0 && (
                            <div className="truncate" title={regions.join(", ")}>
                              {regions.length === 16 ? "cała Polska" : regions.map(voivodeshipShort).join(", ")}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className={cn(pillClass("amber", { compact: true }), "mt-1")}>bez obszaru</span>
                      )}
                    </button>
                    {onEdit && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        title="Edytuj technika"
                        onClick={() => onEdit(t)}
                        data-testid={`technicians-map-edit-${t.id}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
