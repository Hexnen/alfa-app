/**
 * Mapka Polski z klikalnymi województwami (formularz technika → „Obszar działania”).
 *
 *  - Leaflet z CDN przez `@/lib/leaflet-loader`, GeoJSON województw przez
 *    `loadVoivodeshipsGeo()` (osobny chunk). Klik w województwo = toggle.
 *  - Tryb `pinMode`: klik (także w województwo) stawia/przesuwa bazę zamiast
 *    zaznaczać — przełącza go formularz. Pinezka bazy typu „pin” jest
 *    przeciągalna (`draggable`), więc korekta nie wymaga ponownego trybu.
 *  - Mapa mieszka w Dialogu (animacja wejścia) → `invalidateSize` po starcie
 *    i na ResizeObserver; zoom kółkiem wyłączony, żeby nie łapała scrolla okna.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- Leaflet ładowany z CDN, globalne `L` nie ma typów */
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { loadLeaflet, OSM_ATTRIBUTION, OSM_TILE_URL } from "@/lib/leaflet-loader";
import { loadVoivodeshipsGeo, pinSvg } from "@/lib/voivodeships";

declare const L: any;

const POLAND_BOUNDS: [[number, number], [number, number]] = [
  [49.0, 14.07],
  [54.84, 24.15],
];

const SELECTED = { color: "#4338ca", weight: 1.5, fillColor: "#6366f1", fillOpacity: 0.45 };
const UNSELECTED = { color: "#64748b", weight: 1, fillColor: "#94a3b8", fillOpacity: 0.08 };

export interface VoivodeshipPickerMapProps {
  value: readonly string[];
  onToggle: (code: string) => void;
  /** Baza technika (pinezka na mapie); null = brak. */
  base: { lat: number; lng: number; kind: "city" | "pin" | null } | null;
  /** Klik stawia bazę zamiast przełączać województwo. */
  pinMode?: boolean;
  onPick?: (lat: number, lng: number) => void;
  className?: string;
}

export function VoivodeshipPickerMap({
  value,
  onToggle,
  base,
  pinMode = false,
  onPick,
  className,
}: VoivodeshipPickerMapProps) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const geoLayerRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  // Handlery Leafleta żyją dłużej niż render — czytają bieżące propsy z refów.
  const valueRef = useRef(value);
  const onToggleRef = useRef(onToggle);
  const onPickRef = useRef(onPick);
  const pinModeRef = useRef(pinMode);
  useEffect(() => {
    valueRef.current = value;
    onToggleRef.current = onToggle;
    onPickRef.current = onPick;
    pinModeRef.current = pinMode;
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
        const map = L.map(elRef.current, {
          zoomControl: true,
          scrollWheelZoom: false,
          minZoom: 5,
          maxBounds: [
            [47.6, 12.2],
            [56.4, 26.2],
          ],
          maxBoundsViscosity: 0.8,
        });
        L.tileLayer(OSM_TILE_URL, { maxZoom: 18, attribution: OSM_ATTRIBUTION }).addTo(map);

        const pick = (e: any) => {
          onPickRef.current?.(e.latlng.lat, e.latlng.lng);
        };
        const layer = L.geoJSON(geo, {
          style: (f: any) =>
            valueRef.current.includes(f.properties.nazwa) ? SELECTED : UNSELECTED,
          onEachFeature: (f: any, l: any) => {
            l.bindTooltip(f.properties.nazwa, { sticky: true, direction: "top" });
            l.on("click", (e: any) => {
              L.DomEvent.stopPropagation(e);
              if (pinModeRef.current) pick(e);
              else onToggleRef.current(f.properties.nazwa);
            });
            l.on("mouseover", () => l.setStyle({ weight: 2.5 }));
            l.on("mouseout", () => layer.resetStyle(l));
          },
        }).addTo(map);
        map.on("click", (e: any) => {
          if (pinModeRef.current) pick(e);
        });

        map.fitBounds(POLAND_BOUNDS, { padding: [4, 4], animate: false });
        geoLayerRef.current = layer;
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
        markerRef.current = null;
      }
    };
  }, []);

  // Zaznaczenie → przemalowanie wielokątów.
  useEffect(() => {
    const layer = geoLayerRef.current;
    if (!ready || !layer) return;
    layer.eachLayer((l: any) =>
      l.setStyle(value.includes(l.feature?.properties?.nazwa) ? SELECTED : UNSELECTED)
    );
  }, [ready, value]);

  // Pinezka bazy.
  const baseLat = base?.lat;
  const baseLng = base?.lng;
  const baseKind = base?.kind ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    if (markerRef.current) {
      markerRef.current.remove();
      markerRef.current = null;
    }
    if (baseLat == null || baseLng == null) return;
    const draggable = baseKind === "pin";
    const m = L.marker([baseLat, baseLng], {
      icon: L.divIcon({
        className: "",
        html: pinSvg(draggable ? "#dc2626" : "#4338ca", 26),
        iconSize: [26, 33],
        iconAnchor: [13, 32],
      }),
      draggable,
      zIndexOffset: 900,
    }).addTo(map);
    m.bindTooltip(draggable ? "Baza (przeciągnij, by poprawić)" : "Baza", { direction: "top", offset: [0, -28] });
    if (draggable) {
      m.on("dragend", () => {
        const p = m.getLatLng();
        onPickRef.current?.(p.lat, p.lng);
      });
    }
    markerRef.current = m;
  }, [ready, baseLat, baseLng, baseKind]);

  // Kursor zdradza tryb stawiania pinezki.
  useEffect(() => {
    const el = elRef.current;
    if (el) el.style.cursor = pinMode ? "crosshair" : "";
  }, [pinMode, ready]);

  return (
    // `isolate` (Bughunt F1, wzorzec JobsMap): z-index paneli Leafleta (200–700) zostaje
    // w środku mapy i nie przykrywa list rozwijanych ani okien nad formularzem.
    <div className={cn("relative isolate overflow-hidden rounded-md border", className)}>
      <div
        ref={elRef}
        data-testid="tech-area-map"
        data-pin-mode={pinMode ? "1" : "0"}
        className="h-64 w-full bg-muted sm:h-72"
      />
      {!ready && !failed && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
          Ładowanie mapy…
        </div>
      )}
      {failed && (
        <div
          data-testid="tech-area-map-failed"
          className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-muted-foreground"
        >
          Nie udało się wczytać mapy — województwa można zaznaczyć na liście poniżej.
        </div>
      )}
    </div>
  );
}
