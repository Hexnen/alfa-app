/**
 * Czas dojazdu baza technika → obiekt (docs/TECHNICY-ZAKRES.md, „Etap 3”).
 *
 * Leniwie: pyta dopiero, gdy obiekt ma ustalony punkt i są technicy z bazą. Nie blokuje
 * listy — do czasu odpowiedzi `loading` („liczę…”), a sortowanie zostaje po dystansie.
 * Backend (`GET /technicians/travel`) liczy OSRM Table w budżecie czasu; gdy nie zdąży,
 * oddaje szacunki z `pending: true` — wtedy pytamy jeszcze raz (max MAX_TRIES). Błąd
 * (429, brak sieci) → lokalny szacunek z linii prostej, oznaczony „szac.”.
 */
import { useEffect, useMemo, useState } from "react";
import { getTechnicianTravel } from "@/lib/api";
import {
  haversineKm,
  straightTravelInfo,
  technicianBase,
  travelRequestKey,
  type RangePoint,
  type RangeTechnician,
  type TravelInfo,
} from "@/lib/technician-range";

const RETRY_MS = 3500;
const MAX_TRIES = 3;

export interface TechnicianTravelState {
  byId: Map<number, TravelInfo>;
  loading: boolean;
}

const EMPTY = new Map<number, TravelInfo>();

export function useTechnicianTravel(
  target: RangePoint | null,
  technicians: readonly RangeTechnician[],
  enabled: boolean
): TechnicianTravelState {
  const withBase = useMemo(() => technicians.filter((t) => technicianBase(t) != null), [technicians]);
  const ids = useMemo(() => withBase.map((t) => t.id), [withBase]);
  const key = enabled ? travelRequestKey(target, ids) : null;
  const lat = target?.lat;
  const lng = target?.lng;

  // Wynik trzymany z kluczem — po zmianie obiektu nie pokazujemy czasów poprzedniego.
  const [result, setResult] = useState<{ key: string; byId: Map<number, TravelInfo>; done: boolean } | null>(null);

  useEffect(() => {
    if (key == null || lat == null || lng == null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const localFallback = () => {
      const m = new Map<number, TravelInfo>();
      for (const t of withBase) {
        const b = technicianBase(t);
        if (b) m.set(t.id, straightTravelInfo(haversineKm(b, { lat, lng })));
      }
      return m;
    };
    const run = (attempt: number) => {
      getTechnicianTravel(lat, lng, ids)
        .then((res) => {
          if (cancelled) return;
          const m = new Map<number, TravelInfo>();
          for (const it of res.data ?? []) {
            m.set(it.technicianId, { minutes: it.minutes, km: it.km, source: it.source });
          }
          const again = res.pending === true && attempt < MAX_TRIES;
          setResult({ key, byId: m, done: !again });
          if (again) timer = setTimeout(() => run(attempt + 1), RETRY_MS);
        })
        .catch(() => {
          if (!cancelled) setResult({ key, byId: localFallback(), done: true });
        });
    };
    run(1);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // `ids`/`withBase` są zawarte w `key` (posortowane id + punkt).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const current = result && result.key === key ? result : null;
  return {
    byId: current?.byId ?? EMPTY,
    // Szacunki z `pending` już są w `byId`, ale wciąż „liczę…” do odpowiedzi ostatecznej.
    loading: key != null && (current == null || !current.done),
  };
}
