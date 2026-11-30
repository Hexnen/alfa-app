import { useEffect, useRef, useState } from "react";
import {
  commaDecimalCoords,
  isDirectInput,
  parseCoords,
  resolveMapsLink,
  reverseGeocode,
  toMapsUrl,
} from "@/lib/maps-url";
import { loadLeaflet } from "@/lib/leaflet-loader";

// Leaflet is loaded from the unpkg CDN at runtime (no npm dependency — keeps the
// standalone public form working), so the global `L` has no bundled types.
declare const L: any;

const DEFAULT_CENTER: [number, number] = [52.07, 19.48]; // środek Polski
const DEFAULT_ZOOM = 6;

/** Remembers the user's base-layer choice (streets ⇄ satellite) across sessions. */
const MAP_LAYER_KEY = "mapLayerPref";

// `parseCoords` / `isDirectInput` / `toMapsUrl` mieszkają w @/lib/maps-url —
// tego samego rozpoznawania używa kartoteka obiektu i formularz zlecenia.

interface NominatimResult {
  lat: string;
  lon: string;
  display_name: string;
}

// `polishStreet` / `reverseGeocode` przeniosły się do @/lib/maps-url — tej samej
// zamiany pinezki na polski adres używa kartoteka obiektu (podpowiedź „Adres
// z pinezki”), więc parser stoi w jednym miejscu.

export interface LocationPickerProps {
  /** Controlled value — the objectLocationUrl (canonical Google Maps URL). */
  value: string;
  onChange: (url: string) => void;
  /** Called with the address + city reverse-geocoded from the dropped pin. */
  onAddress?: (address: string, city: string) => void;
  /** Address to show on mount for an already-placed pin (skips re-geocoding). */
  initialAddress?: string;
  /** "light" fits the slate/indigo internal card, "dark" the blue public form. */
  variant?: "light" | "dark";
  /**
   * Retest 2026-11-30 runda 2 (R3): rozpoznawaj też współrzędne z przecinkiem dziesiętnym („52,2297 21,0122”).
   * Tylko formularz publiczny — domyślnie wyłączone (formularze wewnętrzne bez zmian zachowania).
   */
  acceptCommaDecimals?: boolean;
}

export function LocationPicker({
  value,
  onChange,
  onAddress,
  initialAddress,
  variant = "light",
  acceptCommaDecimals = false,
}: LocationPickerProps) {
  /** „52,2297 21,0122” → „52.2297, 21.0122” (tylko z `acceptCommaDecimals`). */
  const norm = (v: string) => (acceptCommaDecimals && commaDecimalCoords(v)) || v;
  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onAddressRef = useRef(onAddress);
  onAddressRef.current = onAddress;

  const [ready, setReady] = useState(false);

  // Address search state
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<NominatimResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  /**
   * A14 (ankieta zlecenia 2026-11-28): wyszukiwarka adresów (Nominatim) potrafi odmówić albo nic nie znaleźć —
   * wcześniej pole milczało (pusta lista, Enter bez skutku). Teraz mówi, co się stało i co zrobić zamiast tego.
   */
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchSeq = useRef(0);
  /** Enter wciśnięty, zanim przyszły podpowiedzi — wybierz pierwszą, gdy dojdą (QA D2). */
  const pickFirstRef = useRef(false);
  const debounceRef = useRef<number | null>(null);

  // Direct-input (coords / Google Maps link) state — shares the same field as
  // the address search; the field auto-detects which kind of input it is.
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);

  // Address reverse-geocoded from the current pin (address + city are derived
  // from the pin — there are no manual address inputs).
  const [resolvedAddr, setResolvedAddr] = useState<{
    address: string;
    city: string;
  } | null>(null);
  const [addrLoading, setAddrLoading] = useState(false);
  const reverseSeq = useRef(0);

  const dark = variant === "dark";

  /** Reverse-geocode the pin and report the address/city upward. */
  const runReverse = (lat: number, lng: number) => {
    const my = ++reverseSeq.current;
    setAddrLoading(true);
    reverseGeocode(lat, lng).then((res) => {
      if (my !== reverseSeq.current) return;
      setAddrLoading(false);
      if (!res) return;
      // Podpis pod mapą: „ulica nr, miasto”. W GÓRĘ idzie sama ulica z numerem —
      // każdy formularz trzyma miasto w osobnym polu (jak kartoteka obiektów),
      // a „ulica, miasto” + miasto dawało „…, Płock, Płock” (QA W3).
      // Bez ulicy (pole, osada) — pierwszy człon z geokodera, nie samo miasto.
      setResolvedAddr({ address: res.display, city: res.city });
      onAddressRef.current?.(res.street || res.display, res.city);
    });
  };

  /** Place / move the pin, recenter, emit the URL, and resolve its address. */
  const setPin = (
    lat: number,
    lng: number,
    opts?: { center?: boolean; reverse?: boolean }
  ) => {
    const map = mapRef.current;
    if (!map) return;
    if (markerRef.current) {
      markerRef.current.setLatLng([lat, lng]);
    } else {
      markerRef.current = L.marker([lat, lng], {
        icon: L.divIcon({
          className: "",
          html:
            '<div style="font-size:30px;line-height:1;filter:drop-shadow(0 1px 3px rgba(0,0,0,.7))">📍</div>',
          iconSize: [30, 30],
          iconAnchor: [15, 28],
        }),
        interactive: true,
        zIndexOffset: 900,
      }).addTo(map);
    }
    if (opts?.center !== false) {
      map.setView([lat, lng], Math.max(map.getZoom(), 17));
    }
    onChangeRef.current(toMapsUrl(lat, lng));
    if (opts?.reverse !== false) runReverse(lat, lng);
  };

  // Load Leaflet + init the map once.
  useEffect(() => {
    let cancelled = false;
    loadLeaflet().then(() => {
      if (cancelled || !mapElRef.current || mapRef.current) return;

      const start = parseCoords(value);
      const map = L.map(mapElRef.current, {
        center: start ? [start.lat, start.lng] : DEFAULT_CENTER,
        zoom: start ? 17 : DEFAULT_ZOOM,
        zoomControl: true,
      });
      // Two base layers with a switcher: street map + satellite imagery.
      const streets = L.tileLayer(
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        { maxZoom: 19, attribution: "© OpenStreetMap" }
      );
      const satellite = L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        { maxZoom: 19, attribution: "© Esri, Maxar, Earthstar Geographics" }
      );
      // Base layer choice (streets ⇄ satellite) is remembered across sessions.
      let satOn = false;
      try {
        satOn = localStorage.getItem(MAP_LAYER_KEY) === "satellite";
      } catch {
        /* ignore unavailable storage */
      }
      (satOn ? satellite : streets).addTo(map);

      // A single compact icon button toggles the base layer (takes far less
      // room than the expanded layer switcher).
      const ToggleControl = L.Control.extend({
        options: { position: "topright" },
        onAdd() {
          const btn = L.DomUtil.create("button");
          btn.type = "button";
          btn.title = "Przełącz: mapa / satelita";
          btn.innerHTML = satOn ? "🗺️" : "🛰️";
          btn.style.cssText =
            "width:34px;height:34px;padding:0;border:none;border-radius:6px;" +
            "background:#fff;cursor:pointer;font-size:18px;line-height:34px;" +
            "box-shadow:0 1px 4px rgba(0,0,0,.35);";
          L.DomEvent.disableClickPropagation(btn);
          L.DomEvent.on(btn, "click", (e: any) => {
            L.DomEvent.stop(e);
            satOn = !satOn;
            if (satOn) {
              map.removeLayer(streets);
              satellite.addTo(map);
              btn.innerHTML = "🗺️";
            } else {
              map.removeLayer(satellite);
              streets.addTo(map);
              btn.innerHTML = "🛰️";
            }
            try {
              localStorage.setItem(
                MAP_LAYER_KEY,
                satOn ? "satellite" : "streets"
              );
            } catch {
              /* ignore unavailable storage */
            }
          });
          return btn;
        },
      });
      map.addControl(new ToggleControl());

      // Click anywhere to place / move the pin.
      map.on("click", (e: any) => {
        setPin(e.latlng.lat, e.latlng.lng, { center: false });
      });

      mapRef.current = map;
      // Restore an existing pin + its stored address without re-geocoding.
      if (start) {
        setPin(start.lat, start.lng, { center: true, reverse: false });
        if (initialAddress) setResolvedAddr({ address: initialAddress, city: "" });
      }

      // The map mounts inside a conditionally-rendered step, so tiles need a
      // size recalculation once the container is actually laid out.
      // A16: szybkie przejście dalej odmontowuje mapę przed tym timerem — `invalidateSize` na usuniętej mapie
      // rzucało „Cannot read properties of undefined (reading '_leaflet_pos')”.
      setTimeout(() => {
        if (mapRef.current === map) map.invalidateSize();
      }, 60);
      setReady(true);
    });

    return () => {
      cancelled = true;
      if (mapRef.current) {
        // A16: zatrzymaj animację zoomu/przesunięcia, zanim mapa zniknie (inaczej kończy się na usuniętym DOM).
        mapRef.current.stop?.();
        mapRef.current.remove();
        mapRef.current = null;
        markerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-fix tiles shortly after becoming ready (step just became visible).
  useEffect(() => {
    if (ready && mapRef.current) {
      const t = setTimeout(() => mapRef.current?.invalidateSize(), 120);
      return () => clearTimeout(t);
    }
  }, [ready]);

  // Debounced Nominatim search.
  const runSearch = (q: string) => {
    const my = ++searchSeq.current;
    setSearching(true);
    setSearchOpen(true);
    setSearchError(null);
    const url =
      "https://nominatim.openstreetmap.org/search?format=json&limit=6&accept-language=pl&countrycodes=pl&q=" +
      encodeURIComponent(q);
    fetch(url, { headers: { Accept: "application/json" } })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (my !== searchSeq.current) return;
        const list: NominatimResult[] = Array.isArray(data) ? data : [];
        setSearching(false);
        if (pickFirstRef.current && list.length) {
          pickFirstRef.current = false;
          pickResult(list[0]);
          return;
        }
        pickFirstRef.current = false;
        setResults(list);
        setActiveIdx(-1);
        if (list.length === 0) {
          setSearchError("Nie znaleziono tego adresu — popraw pisownię, kliknij miejsce na mapie albo wklej link z Google Maps.");
        }
      })
      .catch(() => {
        if (my === searchSeq.current) {
          pickFirstRef.current = false;
          setResults([]);
          setSearching(false);
          setSearchError(
            "Wyszukiwarka adresów nie odpowiada — kliknij miejsce obiektu na mapie albo wklej link z Google Maps lub współrzędne."
          );
        }
      });
  };

  const onSearchChange = (q: string) => {
    setSearch(q);
    if (pasteError) setPasteError(null);
    if (searchError) setSearchError(null);
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    pickFirstRef.current = false;
    // Coordinates or a link → no address lookup; the „Ustaw" action places it.
    if (isDirectInput(norm(q)) || q.trim().length < 3) {
      setResults([]);
      setSearchOpen(false);
      return;
    }
    debounceRef.current = window.setTimeout(() => runSearch(q.trim()), 350);
  };

  const pickResult = (it: NominatimResult) => {
    const lat = parseFloat(it.lat);
    const lng = parseFloat(it.lon);
    if (Number.isNaN(lat) || Number.isNaN(lng)) return;
    setPin(lat, lng, { center: true });
    setSearch(it.display_name.split(",").slice(0, 2).join(",").trim());
    setResults([]);
    setSearchOpen(false);
    setActiveIdx(-1);
  };

  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && results.length) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp" && results.length) {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + results.length) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Enter = „weź to, co podpowiadasz”: zaznaczona podpowiedź, a bez
      // zaznaczenia pierwsza; lista jeszcze w drodze → pierwsza, gdy dojdzie.
      if (activeIdx >= 0 && results[activeIdx]) pickResult(results[activeIdx]);
      else if (isDirectInput(norm(search))) applyPaste();
      else if (results.length > 0 && !searching) pickResult(results[0]);
      else if (search.trim().length >= 3) {
        if (debounceRef.current) window.clearTimeout(debounceRef.current);
        pickFirstRef.current = true;
        runSearch(search.trim());
      }
    } else if (e.key === "Escape") {
      setSearchOpen(false);
    }
  };

  const applyPaste = async () => {
    // `resolveMapsLink` sam wybiera drogę: współrzędne wprost z tekstu (@lat,lng,
    // q=, „lat, lng”) albo — dla krótkich linków — rozwinięcie po stronie serwera.
    // Spinner zapalamy tylko w tym drugim przypadku, bo parser jest natychmiastowy.
    const value = norm(search.trim());
    const needsServer = parseCoords(value) == null;
    setPasteError(null);
    if (needsServer) setResolving(true);
    try {
      const hit = await resolveMapsLink(value);
      setPin(hit.lat, hit.lng, { center: true });
      setSearch(`${hit.lat}, ${hit.lng}`);
      setSearchOpen(false);
    } catch (e) {
      setPasteError(
        e instanceof Error
          ? e.message
          : "Nie udało się odczytać pinezki z tego linku."
      );
    } finally {
      if (needsServer) setResolving(false);
    }
  };

  // --- Theming --------------------------------------------------------------
  const inputStyle: React.CSSProperties = {
    width: "100%",
    boxSizing: "border-box",
    padding: dark ? "10px 12px" : "8px 12px",
    borderRadius: 6,
    border: "1px solid #cbd5e1",
    backgroundColor: "#ffffff",
    color: "#0f172a",
    fontSize: dark ? 15 : 14,
  };

  const btnStyle: React.CSSProperties = {
    padding: dark ? "10px 16px" : "8px 14px",
    borderRadius: 6,
    border: "none",
    backgroundColor: dark ? "#3b82f6" : "#4f46e5",
    color: "#ffffff",
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };

  // Coordinates / link pasted → show the „Ustaw" action instead of geocoding.
  const directMode = isDirectInput(norm(search));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* One field: address search, coordinates, or a Google Maps link.
          We auto-detect which was entered — coords/link show the „Ustaw"
          button, free text runs the address geocoder with a dropdown. */}
      <div style={{ position: "relative" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
          <input
            // minWidth 0: inaczej input w flexie trzyma szerokość wewnętrzną (~380 px)
            // i na telefonie wypycha dialog w bok.
            style={{ ...inputStyle, flex: 1, width: "auto", minWidth: 0 }}
            placeholder="Adres, link lub współrzędne"
            aria-label="Szukaj adresu albo wklej link z Google Maps lub współrzędne"
            data-testid="location-search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={onSearchKeyDown}
            onFocus={() => {
              if (results.length) setSearchOpen(true);
            }}
            onBlur={() => setTimeout(() => setSearchOpen(false), 150)}
          />
          {directMode && (
            <button
              type="button"
              style={{ ...btnStyle, opacity: resolving ? 0.7 : 1 }}
              onClick={applyPaste}
              disabled={resolving}
            >
              {resolving ? "Ustawiam…" : "Ustaw"}
            </button>
          )}
        </div>
        {searchOpen && (searching || results.length > 0) && (
          <div
            style={{
              position: "absolute",
              zIndex: 1000,
              top: "calc(100% + 4px)",
              left: 0,
              right: 0,
              maxHeight: 240,
              overflowY: "auto",
              backgroundColor: "#ffffff",
              color: "#0f172a",
              border: "1px solid #cbd5e1",
              borderRadius: 6,
              boxShadow: "0 6px 20px rgba(0,0,0,0.18)",
            }}
          >
            {searching && (
              <div style={{ padding: "10px 12px", fontSize: 13, color: "#64748b" }}>
                Szukam…
              </div>
            )}
            {!searching &&
              results.map((it, i) => {
                const parts = it.display_name.split(",");
                const head = parts.slice(0, 2).join(",").trim();
                const rest = parts.slice(2).join(",").trim();
                return (
                  <div
                    key={i}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pickResult(it);
                    }}
                    style={{
                      padding: "8px 12px",
                      cursor: "pointer",
                      fontSize: 14,
                      backgroundColor: i === activeIdx ? "#eef2ff" : "transparent",
                      borderBottom:
                        i < results.length - 1 ? "1px solid #f1f5f9" : "none",
                    }}
                  >
                    <div>{head}</div>
                    {rest && (
                      <small style={{ color: "#64748b" }}>{rest}</small>
                    )}
                  </div>
                );
              })}
          </div>
        )}
      </div>
      {pasteError && (
        <div style={{ fontSize: 13, color: dark ? "#fca5a5" : "#dc2626" }}>
          {pasteError}
        </div>
      )}
      {searchError && !pasteError && (
        <div role="alert" data-testid="location-search-error" style={{ fontSize: 13, color: dark ? "#fca5a5" : "#b45309" }}>
          {searchError}
        </div>
      )}

      {/* Map — square (height follows width) so it scales up on both mobile
          and desktop and shows as much map as the card is wide. */}
      <div
        ref={mapElRef}
        style={{
          width: "100%",
          aspectRatio: "1 / 1",
          borderRadius: 8,
          overflow: "hidden",
          border: dark ? "1px solid rgba(255,255,255,0.25)" : "1px solid #cbd5e1",
          zIndex: 0,
        }}
      />
      {/* Address derived from the pin (no manual address fields). */}
      {(addrLoading || resolvedAddr) && (
        <div
          style={{
            fontSize: 13,
            color: dark ? "#e2e8f0" : "#334155",
            fontWeight: 500,
          }}
        >
          {addrLoading
            ? "Rozpoznaję adres z pinezki…"
            : resolvedAddr?.address || "Nie rozpoznano adresu — dopnij pinezkę"}
        </div>
      )}
    </div>
  );
}
