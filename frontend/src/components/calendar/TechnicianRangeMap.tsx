/**
 * Mapka w panelu „Więcej” wyboru techników: obiekt wydarzenia, bazy techników,
 * województwo obiektu i (dla podświetlonego technika) jego zakres województw.
 * Klik w pinezkę bazy = zaznacz/odznacz technika (i podświetl go).
 *
 * Leaflet z CDN (`@/lib/leaflet-loader`), GeoJSON przez `loadVoivodeshipsGeo()`.
 * Mapa żyje w Dialogu → `invalidateSize` po starcie i na ResizeObserver; zoom
 * kółkiem wyłączony, żeby nie łapała przewijania okna.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- Leaflet ładowany z CDN, globalne `L` nie ma typów */
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { loadLeaflet, OSM_ATTRIBUTION, OSM_TILE_URL } from "@/lib/leaflet-loader";
import { loadVoivodeshipsGeo, pinSvg } from "@/lib/voivodeships";
import { TECHNICIAN_RANGE_KM, fmtRangeKm, type TechnicianRangeInfo } from "@/lib/technician-range";
import type { Technician } from "@/lib/api";
import type { TechnicianRangeTarget } from "@/lib/use-technician-range";

declare const L: any;

const OBJECT_COLOR = "#e11d48";
const COLOR_SELECTED = "#4338ca";
const COLOR_IN_RANGE = "#059669";
const COLOR_OUT = "#94a3b8";

const STYLE_FAINT = { color: "#64748b", weight: 0.8, fillColor: "#94a3b8", fillOpacity: 0.05 };
const STYLE_OBJECT = { color: "#e11d48", weight: 2, fillColor: "#fb7185", fillOpacity: 0.14 };
const STYLE_TECH = { color: "#4338ca", weight: 1.5, fillColor: "#6366f1", fillOpacity: 0.3 };

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export interface TechnicianRangeMapProps {
  target: TechnicianRangeTarget;
  items: { t: Technician; info: TechnicianRangeInfo }[];
  selected: ReadonlySet<number>;
  highlightedId: number | null;
  onPinClick: (id: number) => void;
  className?: string;
}

export function TechnicianRangeMap({
  target,
  items,
  selected,
  highlightedId,
  onPinClick,
  className,
}: TechnicianRangeMapProps) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const geoLayerRef = useRef<any>(null);
  const objectLayerRef = useRef<any>(null);
  const pinsRef = useRef<any>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  const onPinClickRef = useRef(onPinClick);
  useEffect(() => {
    onPinClickRef.current = onPinClick;
  });

  useEffect(() => {
    let cancelled = false;
    let ro: ResizeObserver | null = null;
    Promise.all([loadLeaflet(), loadVoivodeshipsGeo()])
      .then(([, geo]) => {
        if (cancelled || !elRef.current || mapRef.current) return;
        if (typeof (window as any).L === "undefined") {
          setFailed(true);
          return;
        }
        const map = L.map(elRef.current, { zoomControl: true, scrollWheelZoom: false, minZoom: 5 });
        L.tileLayer(OSM_TILE_URL, { maxZoom: 18, attribution: OSM_ATTRIBUTION }).addTo(map);
        geoLayerRef.current = L.geoJSON(geo, {
          style: () => STYLE_FAINT,
          onEachFeature: (f: any, l: any) => l.bindTooltip(f.properties.nazwa, { sticky: true, direction: "top" }),
        }).addTo(map);
        pinsRef.current = L.layerGroup().addTo(map);
        objectLayerRef.current = L.layerGroup().addTo(map);
        map.setView([52, 19.3], 6);
        mapRef.current = map;
        setTimeout(() => map.invalidateSize(), 80);
        if (typeof ResizeObserver !== "undefined") {
          ro = new ResizeObserver(() => map.invalidateSize());
          ro.observe(elRef.current);
        }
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
        pinsRef.current = null;
        objectLayerRef.current = null;
      }
    };
  }, []);

  // Obiekt + okrąg promienia dystansowego; kadr: obiekt i bazy techników w zasięgu.
  const tLat = target.lat;
  const tLng = target.lng;
  const tLabel = target.label;
  const inRangeKey = items
    .filter((r) => r.info.inRange && r.t.baseLat != null && r.t.baseLng != null)
    .map((r) => `${r.t.baseLat},${r.t.baseLng}`)
    .join(";");
  useEffect(() => {
    const map = mapRef.current;
    const group = objectLayerRef.current;
    if (!ready || !map || !group) return;
    group.clearLayers();
    L.circle([tLat, tLng], {
      radius: TECHNICIAN_RANGE_KM * 1000,
      color: OBJECT_COLOR,
      weight: 1.2,
      dashArray: "6 6",
      fill: false,
      interactive: false,
    }).addTo(group);
    L.marker([tLat, tLng], {
      icon: L.divIcon({ className: "", html: pinSvg(OBJECT_COLOR, 32), iconSize: [32, 40], iconAnchor: [16, 39] }),
      zIndexOffset: 1000,
      keyboard: false,
    })
      .bindTooltip(`<b>Obiekt</b>${tLabel ? `<br>${esc(tLabel)}` : ""}`, { direction: "top", offset: [0, -34] })
      .addTo(group);
    const pts: [number, number][] = [[tLat, tLng]];
    for (const p of inRangeKey ? inRangeKey.split(";") : []) {
      const [a, b] = p.split(",").map(Number);
      pts.push([a, b]);
    }
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [28, 28], maxZoom: 9, animate: false });
    else map.setView([tLat, tLng], 8, { animate: false });
  }, [ready, tLat, tLng, tLabel, inRangeKey]);

  // Województwa: obiektu (róż) i zakres podświetlonego technika (indygo).
  const highlightedRegions = items.find((r) => r.t.id === highlightedId)?.t.regions ?? [];
  const regionsKey = highlightedRegions.join("|");
  const objVoiv = target.voivodeship;
  useEffect(() => {
    const layer = geoLayerRef.current;
    if (!ready || !layer) return;
    const set = new Set(regionsKey ? regionsKey.split("|") : []);
    layer.eachLayer((l: any) => {
      const code = l.feature?.properties?.nazwa;
      l.setStyle(set.has(code) ? STYLE_TECH : code === objVoiv ? STYLE_OBJECT : STYLE_FAINT);
    });
  }, [ready, regionsKey, objVoiv]);

  // Pinezki baz.
  useEffect(() => {
    const group = pinsRef.current;
    if (!ready || !group) return;
    group.clearLayers();
    for (const { t, info } of items) {
      if (t.baseLat == null || t.baseLng == null) continue;
      const isSel = selected.has(t.id);
      const isHi = t.id === highlightedId;
      const color = isSel ? COLOR_SELECTED : info.inRange ? COLOR_IN_RANGE : COLOR_OUT;
      const size = isHi ? 30 : 22;
      const name = `${t.firstName} ${t.lastName}`;
      const dist = fmtRangeKm(info.distanceKm);
      L.marker([t.baseLat, t.baseLng], {
        icon: L.divIcon({
          className: "",
          html: pinSvg(color, size),
          iconSize: [size, Math.round(size * 1.25)],
          iconAnchor: [size / 2, Math.round(size * 1.25) - 1],
        }),
        zIndexOffset: isHi ? 900 : isSel ? 600 : info.inRange ? 300 : 0,
        title: name,
      })
        .bindTooltip(
          `<b>${esc(name)}</b>${t.baseLabel ? `<br>${esc(t.baseLabel)}` : ""}${dist ? `<br>${dist} od obiektu` : ""}` +
            `<br><i>${isSel ? "kliknij, by odznaczyć" : "kliknij, by zaznaczyć"}</i>`,
          { direction: "top", offset: [0, -size] }
        )
        .on("click", () => onPinClickRef.current(t.id))
        .addTo(group);
    }
  }, [ready, items, selected, highlightedId]);

  return (
    // `isolate` (Bughunt F1, wzorzec JobsMap): panele Leafleta mają z-index 200–700 — bez
    // własnego kontekstu układania wychodzą ponad portale Radixa (selecty, dialogi).
    <div className={cn("relative isolate overflow-hidden rounded-md border", className)}>
      <div ref={elRef} data-testid="tech-range-map" className="h-full min-h-[16rem] w-full bg-muted" />
      {!ready && !failed && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
          Ładowanie mapy…
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-muted-foreground">
          Nie udało się wczytać mapy — wybierz techników z listy.
        </div>
      )}
      {ready && (
        <div className="pointer-events-none absolute bottom-1.5 left-1.5 z-[500] flex flex-wrap gap-x-2 gap-y-0.5 rounded bg-background/90 px-1.5 py-1 text-[10px] text-muted-foreground shadow-sm">
          <Dot c={OBJECT_COLOR}>obiekt</Dot>
          <Dot c={COLOR_IN_RANGE}>w zasięgu</Dot>
          <Dot c={COLOR_SELECTED}>wybrany</Dot>
          <Dot c={COLOR_OUT}>poza</Dot>
        </div>
      )}
    </div>
  );
}

function Dot({ c, children }: { c: string; children: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: c }} />
      {children}
    </span>
  );
}
