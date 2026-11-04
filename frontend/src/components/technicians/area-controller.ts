/**
 * Logika bazy i „województwa bazy” formularza technika — bez Reacta, żeby dało się
 * ją przetestować z `tsx` (scripts/test-technician-areas.ts). Bez importów.
 *
 * Reguły (docs/TECHNICY-ZAKRES.md, poprawki z BUGHUNT-2026-11-C):
 *  - każda operacja na bazie (miasto, pinezka, usunięcie) dostaje numer z JEDNEGO
 *    licznika; spóźniona odpowiedź starszej operacji nic nie zmienia (C2);
 *  - `touched` czytane jest w chwili przyjścia odpowiedzi, nie z domknięcia
 *    z chwili kliknięcia — ręczne zaznaczenie w trakcie geokodowania wygrywa (C1);
 *  - dopóki zaznaczenie jest automatyczne, podąża za bazą: usunięcie bazy albo
 *    baza bez województwa (poza Polską) czyści województwa (C5);
 *  - nowe wyszukiwanie miasta w trakcie poprzedniego NIE jest ignorowane: dostaje
 *    nowszy numer i wygrywa, starsza odpowiedź przepada (BUGHUNT-2026-11-E, E4);
 *    pole tekstowe dostaje etykietę z geokodera tylko wtedy, gdy nadal zawiera to,
 *    czego szukano (użytkownik w międzyczasie dopisał/poprawił → zostaje jego tekst);
 *  - 429 z serwera (geokoder zajęty) → do GEO_RETRIES ponowień z odstępem; gdy dalej
 *    nic — komunikat w polu zamiast cichej etykiety ze współrzędnych (E2);
 *  - `pendingBaseWarning` — wpisane, a nieustawione miasto blokuje zapis z ostrzeżeniem (E5).
 */

export type AreaBaseKind = "city" | "pin";

export interface AreaPatch {
  baseKind?: AreaBaseKind | null;
  baseLabel?: string | null;
  baseLat?: number | null;
  baseLng?: number | null;
  regions?: string[];
}

export interface AreaControllerDeps {
  /** Geokoder serwera; `null` = nie znaleziono, wyjątek = błąd (komunikat w polu). */
  geocode: (q: string) => Promise<{ label: string; lat: number; lng: number; voivodeship: string | null } | null>;
  reverse: (lat: number, lng: number) => Promise<{ label: string | null; voivodeship: string | null } | null>;
  /** Point-in-polygon w przeglądarce; `null` = poza Polską / brak GeoJSON. */
  findVoivodeship: (lat: number, lng: number) => Promise<string | null>;
  isVoivodeship: (v: unknown) => boolean;
  onChange: (patch: AreaPatch) => void;
  onBusy: (busy: boolean) => void;
  onError: (msg: string | null) => void;
  onTouched: (touched: boolean) => void;
  /**
   * Nowa treść pola miasta. `onlyIf` podane = podmień tylko, gdy pole (po `trim`) nadal
   * równa się `onlyIf` — inaczej użytkownik zdążył coś wpisać i jego tekst wygrywa (E4).
   */
  onCityQuery: (q: string, onlyIf?: string) => void;
  /** Pauza między ponowieniami po 429 (testy podstawiają natychmiastową). */
  sleep?: (ms: number) => Promise<void>;
}

export interface AreaController {
  isBusy(): boolean;
  isTouched(): boolean;
  /** Ręczna zmiana zaznaczenia województw (toggle / „Wyczyść”). */
  markTouched(): void;
  searchCity(q: string): Promise<void>;
  placePin(lat: number, lng: number): Promise<void>;
  clearBase(): void;
  /** Podmiana `onChange` (React: najnowszy callback z propsów, ustawiany w efekcie). */
  setOnChange(fn: (patch: AreaPatch) => void): void;
}

export const coordsLabel = (lat: number, lng: number) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

/** Ile razy ponawiamy zapytanie odbite 429 („geokoder zajęty”) i z jakim odstępem. */
export const GEO_RETRIES = 2;
export const GEO_RETRY_MS = 1500;

export const PIN_LABEL_FAILED =
  "Nie udało się pobrać adresu pinezki — zapiszemy współrzędne. Przesuń pinezkę, żeby spróbować ponownie.";

const is429 = (err: unknown) =>
  typeof err === "object" && err !== null && (err as { status?: unknown }).status === 429;

const normCity = (v: string | null | undefined) => (v ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Ostrzeżenie przed zapisem formularza (E5): `null` = można zapisywać. Baza zmienia się
 * tylko po „Ustaw”/Enter, więc tekst w polu miasta różny od bazy = zamiar, którego zapis
 * by nie uwzględnił. Puste pole = brak zamiaru (zostaje obecna baza). W trybie pinezki pole
 * miasta jest schowane — nie ostrzegamy.
 */
export function pendingBaseWarning(s: {
  mode: AreaBaseKind;
  cityQuery: string;
  busy: boolean;
  baseKind: AreaBaseKind | null;
  baseLabel: string | null;
}): string | null {
  if (s.busy) return "Trwa ustalanie bazy — poczekaj chwilę z zapisem.";
  if (s.mode !== "city") return null;
  const q = s.cityQuery.trim();
  if (!q) return null;
  if (s.baseKind === "city" && normCity(s.baseLabel) === normCity(q)) return null;
  return `Wpisane miasto „${q}” nie jest jeszcze bazą — kliknij „Ustaw” albo wyczyść pole, zanim zapiszesz.`;
}

export function createAreaController(deps: AreaControllerDeps, initialTouched: boolean): AreaController {
  let seq = 0;
  let touched = initialTouched;
  let busy = false;
  let onChange = deps.onChange;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  /** Wywołanie z ponowieniem po 429, dopóki operacja `my` jest aktualna. */
  const withRetry = async <T>(my: number, fn: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!is429(err) || attempt >= GEO_RETRIES || my !== seq) throw err;
        await sleep(GEO_RETRY_MS * (attempt + 1));
        if (my !== seq) throw err;
      }
    }
  };

  const setBusy = (b: boolean) => {
    if (busy === b) return;
    busy = b;
    deps.onBusy(b);
  };

  /** Województwo bazy, o ile operacja wciąż aktualna i nikt nie ruszył zaznaczenia ręcznie. */
  const autoRegion = async (my: number, lat: number, lng: number, fallback: string | null) => {
    if (touched || my !== seq) return;
    let local: string | null = null;
    try {
      local = await deps.findVoivodeship(lat, lng);
    } catch {
      local = null;
    }
    if (touched || my !== seq) return;
    const code = local ?? (deps.isVoivodeship(fallback) ? fallback : null);
    onChange({ regions: code ? [code] : [] });
  };

  return {
    isBusy: () => busy,
    isTouched: () => touched,

    markTouched() {
      if (touched) return;
      touched = true;
      deps.onTouched(true);
    },

    async searchCity(raw: string) {
      const q = raw.trim();
      if (!q) return;
      const my = ++seq; // nowsze wyszukiwanie unieważnia starsze (E4)
      setBusy(true);
      deps.onError(null);
      try {
        const hit = await withRetry(my, () => deps.geocode(q));
        if (my !== seq) return;
        if (!hit) {
          deps.onError(`Nie znaleziono „${q}”.`);
          return;
        }
        const label = hit.label || q;
        onChange({ baseKind: "city", baseLabel: label, baseLat: hit.lat, baseLng: hit.lng });
        deps.onCityQuery(label, q);
        await autoRegion(my, hit.lat, hit.lng, hit.voivodeship);
      } catch (err) {
        if (my === seq) deps.onError(err instanceof Error ? err.message : "Błąd geokodowania");
      } finally {
        if (my === seq) setBusy(false);
      }
    },

    async placePin(lat: number, lng: number) {
      const my = ++seq;
      setBusy(false);
      deps.onError(null);
      onChange({ baseKind: "pin", baseLabel: coordsLabel(lat, lng), baseLat: lat, baseLng: lng });
      let fallback: string | null = null;
      try {
        const res = await withRetry(my, () => deps.reverse(lat, lng));
        if (my !== seq) return;
        if (res) {
          fallback = res.voivodeship;
          if (res.label) onChange({ baseLabel: res.label });
        }
      } catch {
        if (my !== seq) return;
        // Zostają współrzędne jako etykieta, ale użytkownik o tym wie (E2).
        deps.onError(PIN_LABEL_FAILED);
      }
      await autoRegion(my, lat, lng, fallback);
    },

    setOnChange(fn) {
      onChange = fn;
    },

    clearBase() {
      seq++;
      setBusy(false);
      deps.onError(null);
      onChange({
        baseKind: null,
        baseLabel: null,
        baseLat: null,
        baseLng: null,
        // Automatyczne „województwo bazy” bez bazy nie ma sensu; ręczne zostaje.
        ...(touched ? {} : { regions: [] }),
      });
      deps.onCityQuery("");
    },
  };
}
