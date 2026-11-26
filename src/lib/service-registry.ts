/**
 * REJESTR USŁUG — jedno źródło prawdy o usługach sprzedawanych na obiekcie
 * (Faza 2 pipeline'u leadów, docs/PIPELINE-FAZA-2-KONTRAKT.md, analiza D2 §4).
 *
 * Do listopada 2026 słowników usług było siedem (szansa, obiekt, zlecenie, oferta,
 * analityka, mail, koszt CMA) i każdy miał własną listę, kolejność i etykiety —
 * szansa znała „ochronę”, którą obiekt mapował na OFI, a zlecenie na grupę
 * interwencyjną. Teraz każdy z nich czyta metadane STĄD.
 *
 * Klucze są polskie, jak w `object_services.service` (dane produkcyjne już je mają).
 * SQLite nie ma CHECK na tej kolumnie, więc nowa usługa to zmiana wyłącznie w TS
 * plus (gdy usługa ma flagę cache na obiekcie) kolumna `has_*`.
 *
 * Front trzyma lustro 1:1 w `frontend/src/lib/serviceRegistry.ts`.
 */

/** Kolejność = kolejność w UI (chipy szansy, formularz obiektu, mail, analityka). */
export const SERVICE_KEYS = [
  "kamery",
  "sswin",
  "wideorecepcja",
  "wideoweryfikacja",
  "kd",
  "ofi",
  "gi",
] as const;
export type ServiceKey = (typeof SERVICE_KEYS)[number];

/**
 * Linia abonamentu, do której należy przychód z usługi:
 *  - `zdw` — zdalny dozór (wszystko, co obsługuje centrum monitorowania),
 *  - `ofi` — ochrona fizyczna (ludzie na obiekcie),
 *  - `gi`  — grupa interwencyjna: decyzja właściciela 2026-11-26 — „liczona
 *            niezależnie, osobna linia abonamentu, nie wliczana w inne usługi”.
 */
export type AbonamentLine = "zdw" | "ofi" | "gi";

/** Pole flagi-cache na obiekcie (`objects.has_*`) w nazewnictwie drizzle. */
export type ServiceFlagField =
  | "hasCameras"
  | "hasSswin"
  | "hasVideoreception"
  | "hasVideoverification"
  | "hasKd"
  | "hasOfi"
  | "hasGi";

export interface ServiceDef {
  key: ServiceKey;
  /** Pełna etykieta (formularze, mail, komunikaty walidacji). */
  label: string;
  /** Skrót na chipy i wąskie kolumny. */
  short: string;
  /** Flaga-cache obiektu wyliczana z okresów (`syncObjectServiceFlags`). */
  flag: ServiceFlagField;
  /** Kolumna SQL tej flagi — do surowych zapytań (filtry, analityka). */
  column: string;
  /** Czy usługa ma liczbę sztuk (dziś tylko kamery → `camera_count`). */
  cameraCount: boolean;
  /** Usługa abonamentowa (długość umowy ma sens). */
  subscription: boolean;
  /** Obsługuje ją centrum monitorowania (przekrój „zdv”, waga w koszcie CMA). */
  cma: boolean;
  abonamentLine: AbonamentLine;
  /** Waga w podziale kosztu centrum monitorowania. */
  cmaWeight: "perCamera" | 0 | 1;
  /** Kategoria sekcji oferty, która sprzedaje tę usługę (null = brak). */
  offerCategory: string | null;
}

export const SERVICE_REGISTRY: readonly ServiceDef[] = [
  {
    key: "kamery",
    label: "Kamery",
    short: "CCTV",
    flag: "hasCameras",
    column: "has_cameras",
    cameraCount: true,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    cmaWeight: "perCamera",
    offerCategory: "cctv",
  },
  {
    key: "sswin",
    label: "SSWiN",
    short: "SSWiN",
    flag: "hasSswin",
    column: "has_sswin",
    cameraCount: false,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    cmaWeight: 1,
    offerCategory: "sswin",
  },
  {
    key: "wideorecepcja",
    label: "Wideorecepcja",
    short: "WR",
    flag: "hasVideoreception",
    column: "has_videoreception",
    cameraCount: false,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    cmaWeight: 1,
    offerCategory: "wideorecepcja",
  },
  {
    // Decyzja właściciela 2026-11-26: nowa usługa (≠ wideorecepcja), obsługuje ją CMA.
    key: "wideoweryfikacja",
    label: "Wideoweryfikacja",
    short: "WW",
    flag: "hasVideoverification",
    column: "has_videoverification",
    cameraCount: false,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    cmaWeight: 1,
    offerCategory: "wideoweryfikacja",
  },
  {
    // `kd` w ofercie = kontrola dostępu (decyzja); obsługuje ją CMA.
    key: "kd",
    label: "Kontrola dostępu",
    short: "KD",
    flag: "hasKd",
    column: "has_kd",
    cameraCount: false,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    cmaWeight: 1,
    offerCategory: "kd",
  },
  {
    key: "ofi",
    label: "Ochrona fizyczna",
    short: "OFI",
    flag: "hasOfi",
    column: "has_ofi",
    cameraCount: false,
    subscription: true,
    cma: false,
    abonamentLine: "ofi",
    // Koszt OFI przychodzi wprost z godzin Kadr na obiekcie, nie z puli CMA.
    cmaWeight: 0,
    offerCategory: "ofi",
  },
  {
    // OFI ≠ grupa interwencyjna (decyzja 2026-11-26). Koszt GI po stronie
    // podwykonawcy żyje w `intervention_terms` — to inny byt niż usługa sprzedana.
    key: "gi",
    label: "Grupa interwencyjna",
    short: "GI",
    flag: "hasGi",
    column: "has_gi",
    cameraCount: false,
    subscription: true,
    cma: false,
    abonamentLine: "gi",
    cmaWeight: 0,
    offerCategory: "gi",
  },
];

export const SERVICE_BY_KEY: Readonly<Record<ServiceKey, ServiceDef>> = Object.fromEntries(
  SERVICE_REGISTRY.map((d) => [d.key, d])
) as Record<ServiceKey, ServiceDef>;

/** Etykiety po kluczu — `Record`, żeby dodanie usługi wymusiło etykietę. */
export const SERVICE_LABELS: Readonly<Record<ServiceKey, string>> = Object.fromEntries(
  SERVICE_REGISTRY.map((d) => [d.key, d.label])
) as Record<ServiceKey, string>;

export function isServiceKey(v: unknown): v is ServiceKey {
  return typeof v === "string" && (SERVICE_KEYS as readonly string[]).includes(v);
}

export function serviceLabel(key: string): string {
  return isServiceKey(key) ? SERVICE_LABELS[key] : key;
}

/** Usługi obsługiwane przez centrum monitorowania (przekrój „zdv”). */
export const CMA_SERVICE_KEYS: readonly ServiceKey[] = SERVICE_REGISTRY.filter((d) => d.cma).map((d) => d.key);

/** Kolumny flag usług CMA — do warunku SQL przekroju „zdv”. */
export const CMA_SERVICE_COLUMNS: readonly string[] = SERVICE_REGISTRY.filter((d) => d.cma).map((d) => d.column);

/**
 * Stare wartości wejścia → klucz rejestru. „ochrona” była w szansie chipem
 * „Ochrona fizyczna” i na obiekcie zawsze lądowała jako OFI — po rozdzieleniu
 * OFI i grupy interwencyjnej przyjmujemy ją jako alias `ofi` (stary front).
 */
export const LEGACY_SERVICE_ALIASES: Readonly<Record<string, ServiceKey>> = { ochrona: "ofi" };

/** Wartość z wejścia → klucz rejestru (z aliasami) albo null. */
export function normalizeServiceKey(v: unknown): ServiceKey | null {
  if (isServiceKey(v)) return v;
  if (typeof v === "string" && Object.prototype.hasOwnProperty.call(LEGACY_SERVICE_ALIASES, v)) {
    return LEGACY_SERVICE_ALIASES[v];
  }
  return null;
}

/** Kategoria sekcji oferty → usługa obiektu (`abonament`, `inne` → null). */
export const OFFER_CATEGORY_TO_SERVICE: Readonly<Record<string, ServiceKey | null>> = {
  ...Object.fromEntries(SERVICE_REGISTRY.filter((d) => d.offerCategory).map((d) => [d.offerCategory!, d.key])),
  abonament: null,
  inne: null,
};

/** Flagi usług w kształcie obiektu (wszystkie opcjonalne — stare wiersze/wejścia). */
export type ServiceFlags = Partial<Record<ServiceFlagField, boolean | null | undefined>>;

/** Aktywne usługi z flag `has_*` obiektu, w kolejności rejestru. */
export function servicesFromObjectFlags(o: ServiceFlags): ServiceKey[] {
  return SERVICE_REGISTRY.filter((d) => !!o[d.flag]).map((d) => d.key);
}

/** Rodzaj obiektu — ten sam słownik, co formularz zlecenia (`OBJECT_KINDS` na froncie). */
export const OBJECT_KINDS = [
  "Salon samochodowy",
  "Wspólnota mieszkaniowa",
  "Farma fotowoltaiczna",
  "Teren budowy",
  "Teren produkcyjny",
  "Dom prywatny",
  "Inne",
] as const;

/** Rodzaj szansy (Faza 2): nowy obiekt / rozbudowa istniejącego / odnowienie warunków. */
export const LEAD_KINDS = ["nowy_obiekt", "rozbudowa", "odnowienie"] as const;
export type LeadKind = (typeof LEAD_KINDS)[number];

/** Typ instalacji — ten sam słownik, co `objects.installation_type` i zlecenie. */
export const INSTALLATION_TYPES = ["new", "takeover"] as const;
export type InstallationType = (typeof INSTALLATION_TYPES)[number];
