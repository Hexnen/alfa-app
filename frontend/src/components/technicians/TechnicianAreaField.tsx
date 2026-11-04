/**
 * Sekcja „Obszar działania” formularza technika: baza (miasto / pinezka) +
 * zakres województw (mapka + lista chipów).
 *
 * Reguła domyślna (kontrakt docs/TECHNICY-ZAKRES.md): po ustawieniu bazy
 * zaznacza się województwo bazy — point-in-polygon po GeoJSON w przeglądarce,
 * awaryjnie `voivodeship` z geokodera serwera — DOPÓKI użytkownik ręcznie nie
 * ruszył zaznaczenia (`touched`). Technik z zapisanym zakresem startuje jako
 * „ruszony”, więc edycja bazy nie nadpisze ręcznie ustawionych województw.
 * Kolejność odpowiedzi, `touched` i czyszczenie przy usunięciu bazy — `area-controller.ts`.
 */
import { useEffect, useState } from "react";
import { Crosshair, Loader2, MapPin, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  geocodeTechnicianBase,
  reverseTechnicianBase,
  type TechnicianBaseKind,
} from "@/lib/api";
import {
  findVoivodeship,
  isVoivodeshipCode,
  normalizeRegions,
  VOIVODESHIPS,
} from "@/lib/voivodeships";
import { VoivodeshipPickerMap } from "./VoivodeshipPickerMap";
import { coordsLabel, createAreaController, pendingBaseWarning } from "./area-controller";

export interface TechnicianAreaValue {
  baseKind: TechnicianBaseKind | null;
  baseLabel: string | null;
  baseLat: number | null;
  baseLng: number | null;
  regions: string[];
}

export interface TechnicianAreaFieldProps {
  value: TechnicianAreaValue;
  onChange: (patch: Partial<TechnicianAreaValue>) => void;
  /**
   * Ostrzeżenie blokujące zapis formularza (E5): wpisane, a nieustawione miasto albo
   * trwające geokodowanie; `null` = można zapisać. Wołane po każdej zmianie.
   */
  onPendingChange?: (warning: string | null) => void;
}

export function TechnicianAreaField({ value, onChange, onPendingChange }: TechnicianAreaFieldProps) {
  const [mode, setMode] = useState<TechnicianBaseKind>(value.baseKind ?? "city");
  /** Ręczna zmiana zaznaczenia blokuje automatyczne „województwo bazy” (lustro stanu kontrolera). */
  const [touched, setTouched] = useState(value.regions.length > 0);
  const [cityQuery, setCityQuery] = useState(value.baseKind === "city" ? (value.baseLabel ?? "") : "");
  const [geoBusy, setGeoBusy] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  /** Klik na mapie stawia pinezkę (tylko w trybie „Pinezka”). */
  const [placing, setPlacing] = useState(value.baseKind !== "pin");

  // Kontroler żyje przez cały montaż; najnowszy `onChange` z propsów podawany
  // w efekcie, bo odpowiedzi geokodera przychodzą po kolejnych renderach.
  const [ctl] = useState(() =>
    createAreaController(
      {
        geocode: async (q) => (await geocodeTechnicianBase(q)).data ?? null,
        reverse: async (lat, lng) => (await reverseTechnicianBase(lat, lng)).data ?? null,
        findVoivodeship,
        isVoivodeship: isVoivodeshipCode,
        onChange,
        onBusy: setGeoBusy,
        onError: setGeoError,
        onTouched: setTouched,
        // E4: etykieta z geokodera nie nadpisuje tekstu dopisanego w trakcie zapytania.
        onCityQuery: (q, onlyIf) => setCityQuery((cur) => (onlyIf === undefined || cur.trim() === onlyIf ? q : cur)),
      },
      value.regions.length > 0
    )
  );

  useEffect(() => {
    ctl.setOnChange(onChange);
  }, [ctl, onChange]);

  const pendingWarning = pendingBaseWarning({
    mode,
    cityQuery,
    busy: geoBusy,
    baseKind: value.baseKind,
    baseLabel: value.baseLabel,
  });
  useEffect(() => {
    onPendingChange?.(pendingWarning);
  }, [pendingWarning, onPendingChange]);

  const pinMode = mode === "pin" && placing;
  const regions = normalizeRegions(value.regions);

  const toggleRegion = (code: string) => {
    ctl.markTouched();
    const set = new Set<string>(regions);
    if (set.has(code)) set.delete(code);
    else set.add(code);
    onChange({ regions: normalizeRegions([...set]) });
  };

  // W trakcie poprzedniego zapytania też wolno: nowsze wygrywa (E4).
  const searchCity = () => {
    if (!cityQuery.trim()) return;
    void ctl.searchCity(cityQuery);
  };

  const placePin = (lat: number, lng: number) => {
    setPlacing(false);
    void ctl.placePin(lat, lng);
  };

  const clearBase = () => {
    ctl.clearBase();
    setPlacing(true);
  };

  const hasBase = value.baseKind != null && value.baseLat != null && value.baseLng != null;

  return (
    <div className="space-y-3 rounded-md border p-3" data-testid="tech-area">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-sm font-semibold">Obszar działania</Label>
        <div className="inline-flex rounded-md border p-0.5 text-xs" role="tablist">
          {(["city", "pin"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={mode === k}
              data-testid={`tech-base-mode-${k}`}
              onClick={() => {
                setMode(k);
                if (k === "pin") setPlacing(value.baseKind !== "pin");
              }}
              className={cn(
                "rounded px-2.5 py-1 font-medium transition-colors",
                mode === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {k === "city" ? "Miasto" : "Pinezka"}
            </button>
          ))}
        </div>
      </div>

      {mode === "city" ? (
        <div className="flex gap-2">
          <Input
            id="tech-base-city"
            data-testid="tech-base-city"
            value={cityQuery}
            onChange={(e) => setCityQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                searchCity();
              }
            }}
            placeholder="Miasto bazy, np. Kielce"
          />
          <Button
            type="button"
            variant="outline"
            onClick={searchCity}
            disabled={!cityQuery.trim()}
            data-testid="tech-base-city-search"
          >
            {geoBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            <span className="ml-1.5">Ustaw</span>
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Button
            type="button"
            size="sm"
            variant={placing ? "default" : "outline"}
            onClick={() => setPlacing((p) => !p)}
            data-testid="tech-base-pin-toggle"
          >
            <Crosshair className="mr-1.5 h-4 w-4" />
            {placing ? "Kliknij na mapie…" : "Postaw pinezkę od nowa"}
          </Button>
          <span>
            {placing
              ? "Klik na mapie stawia bazę."
              : "Klik zaznacza województwa; pinezkę można przeciągnąć."}
          </span>
        </div>
      )}

      {mode === "city" && !geoBusy && pendingWarning && (
        <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="tech-base-pending">
          Naciśnij Enter albo „Ustaw”, żeby ustawić „{cityQuery.trim()}” jako bazę.
        </p>
      )}

      {geoError && (
        <p className="text-xs text-destructive" data-testid="tech-base-error">
          {geoError}
        </p>
      )}

      {hasBase && (
        <div
          className="flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1.5 text-xs"
          data-testid="tech-base-current"
        >
          <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate" title={value.baseLabel ?? undefined}>
            Baza: <b>{value.baseLabel || coordsLabel(value.baseLat!, value.baseLng!)}</b>{" "}
            <span className="text-muted-foreground">({value.baseKind === "city" ? "miasto" : "pinezka"})</span>
          </span>
          <button
            type="button"
            onClick={clearBase}
            className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            title="Usuń bazę"
            data-testid="tech-base-clear"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <VoivodeshipPickerMap
        value={regions}
        onToggle={toggleRegion}
        base={hasBase ? { lat: value.baseLat!, lng: value.baseLng!, kind: value.baseKind } : null}
        pinMode={pinMode}
        onPick={placePin}
      />

      <div>
        <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
          <span data-testid="tech-regions-count">
            Województwa: {regions.length === VOIVODESHIPS.length ? "cała Polska" : regions.length ? `${regions.length} z 16` : "brak"}
            {!touched && regions.length > 0 && " (województwo bazy)"}
          </span>
          <span className="flex items-center gap-3">
            {regions.length < VOIVODESHIPS.length && (
              <button
                type="button"
                className="font-medium text-foreground hover:underline"
                onClick={() => {
                  ctl.markTouched();
                  onChange({ regions: normalizeRegions([...VOIVODESHIPS]) });
                }}
                data-testid="tech-regions-all"
              >
                Cała Polska
              </button>
            )}
            {regions.length > 0 && (
              <button
                type="button"
                className="hover:text-foreground hover:underline"
                onClick={() => {
                  ctl.markTouched();
                  onChange({ regions: [] });
                }}
                data-testid="tech-regions-clear"
              >
                Wyczyść
              </button>
            )}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {VOIVODESHIPS.map((code) => {
            const on = regions.includes(code);
            return (
              <button
                key={code}
                type="button"
                aria-pressed={on}
                data-testid={`tech-region-${code}`}
                onClick={() => toggleRegion(code)}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                  on
                    ? "border-indigo-500 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                    : "border-border text-muted-foreground hover:text-foreground"
                )}
              >
                {code}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
