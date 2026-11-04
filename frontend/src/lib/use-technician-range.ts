/**
 * Zasięg techników dla obiektu wydarzenia — hook dla dialogu kalendarza technicznego.
 *
 * Współrzędne obiektu przychodzą z `useTravel` (`GET /company/travel` → `to`), który
 * dialog i tak woła — backend bierze je z `objects.latitude/longitude` albo geokoduje
 * adres istniejącym helperem. Tutaj tylko: pełna lista aktywnych techników (słownik
 * w `calendar-config` ma same nazwiska) i województwo obiektu (point-in-polygon po
 * GeoJSON w przeglądarce). Reguła zasięgu siedzi w `technician-range.ts` (testowana).
 */
import { useEffect, useMemo, useState } from "react";
import { getTechnicians, type Technician } from "@/lib/api";
import { findVoivodeship } from "@/lib/voivodeships";
import {
  rankTechnicians,
  type RangeTarget,
  type TechnicianRangeInfo,
  type TravelInfo,
} from "@/lib/technician-range";
import { useTechnicianTravel } from "@/lib/use-technician-travel";

export interface RangePointInput {
  lat: number;
  lng: number;
  label?: string | null;
}

export interface TechnicianRangeTarget extends RangeTarget {
  label: string | null;
}

export interface TechnicianRangeState {
  /** Obiekt z ustalonym województwem; null = brak współrzędnych → zachowanie jak dotąd. */
  target: TechnicianRangeTarget | null;
  /** Wszyscy aktywni technicy z pełnymi danymi (baza, województwa, telefon…). */
  technicians: Technician[];
  /** Posortowani wg dystansu; pusta lista, gdy `target` null. */
  ranked: { t: Technician; info: TechnicianRangeInfo }[];
  byId: Map<number, TechnicianRangeInfo>;
  /** Etap 3: czas dojazdu baza → obiekt (id → minuty/km/źródło); pusta, dopóki nie policzone. */
  travel: Map<number, TravelInfo>;
  /** Trwa liczenie czasów dojazdu („liczę…”). */
  travelLoading: boolean;
  /** Typ technika (Wew/Zew) z pełnej listy; brak = nieznany. */
  typeById: Map<number, Technician["type"]>;
}

export function useTechnicianRange(point: RangePointInput | null, enabled: boolean): TechnicianRangeState {
  const [technicians, setTechnicians] = useState<Technician[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    getTechnicians(true)
      .then((res) => {
        if (!cancelled) setTechnicians(res.data ?? []);
      })
      .catch(() => {
        /* bez pełnych danych zostaje zwykła lista z dialogu */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const lat = point?.lat;
  const lng = point?.lng;
  const label = point?.label ?? null;
  const key = enabled && lat != null && lng != null ? `${lat},${lng}` : null;
  // Wynik trzymamy z kluczem punktu — po zmianie obiektu nie miga województwo poprzedniego.
  const [voiv, setVoiv] = useState<{ key: string; code: string | null } | null>(null);
  useEffect(() => {
    if (key == null || lat == null || lng == null) return;
    let cancelled = false;
    void findVoivodeship(lat, lng).then((code) => {
      if (!cancelled) setVoiv({ key, code });
    });
    return () => {
      cancelled = true;
    };
  }, [key, lat, lng]);

  const target = useMemo<TechnicianRangeTarget | null>(() => {
    if (key == null || lat == null || lng == null || voiv?.key !== key) return null;
    return { lat, lng, label, voivodeship: voiv.code };
  }, [key, lat, lng, label, voiv]);

  // Czas dojazdu dopiero po ustaleniu obiektu (target ≠ null) — leniwie, bez blokowania listy.
  const travel = useTechnicianTravel(target, technicians, enabled && technicians.length > 0);

  const ranked = useMemo(
    () => (target && technicians.length ? rankTechnicians(technicians, target, undefined, travel.byId) : []),
    [target, technicians, travel.byId]
  );
  const byId = useMemo(() => new Map(ranked.map((r) => [r.t.id, r.info])), [ranked]);
  const typeById = useMemo(() => new Map(technicians.map((t) => [t.id, t.type])), [technicians]);

  return {
    target: technicians.length ? target : null,
    technicians,
    ranked,
    byId,
    travel: travel.byId,
    travelLoading: travel.loading,
    typeById,
  };
}
