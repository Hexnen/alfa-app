/**
 * REJESTR USŁUG (front) — lustro 1:1 `src/lib/service-registry.ts` z backendu
 * (Faza 2 pipeline'u leadów, docs/PIPELINE-FAZA-2-KONTRAKT.md, „API (ustalone przez S2)”).
 *
 * Jedno źródło etykiet, skrótów, ikon, tonów i kolejności usług dla CAŁEGO frontu:
 * chipy i dialog szansy, arkusz wygranej, formularz zlecenia, karta i formularz
 * obiektu, edytor ofert, analityka, filtry list. Front nie importuje kodu backendu
 * (osobny pakiet), więc przy zmianie rejestru backendu zmień też ten plik.
 *
 * „Ochrona” zniknęła (Faza 2): OFI (ochrona fizyczna) i grupa interwencyjna to
 * dwie różne usługi; doszły kontrola dostępu (`kd`) i wideoweryfikacja.
 */
import {
  Cctv,
  KeyRound,
  MonitorPlay,
  ScanEye,
  Shield,
  ShieldAlert,
  Siren,
  type LucideIcon,
} from "lucide-react";
import type { PillTone } from "@/lib/calendar-labels";

/** Kolejność = kolejność w UI (chipy szansy, formularz obiektu, filtry). */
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

/** Linia abonamentu: ZDW (centrum monitorowania), OFI, GI (osobna, liczona niezależnie). */
export type AbonamentLine = "zdw" | "ofi" | "gi";

/** Pole flagi-cache obiektu (`objects.has_*`) w nazewnictwie API. */
export type ServiceFlagField =
  | "hasCameras"
  | "hasSswin"
  | "hasVideoreception"
  | "hasVideoverification"
  | "hasKd"
  | "hasOfi"
  | "hasGi";

/** Pole `services.*` w wierszu analityki (`ObjectServicesInfo`). */
export type AnalyticsServiceField =
  | "cameras"
  | "sswin"
  | "videoreception"
  | "videoverification"
  | "kd"
  | "ofi"
  | "gi";

export interface ServiceDef {
  key: ServiceKey;
  /** Pełna etykieta (formularze, karty). */
  label: string;
  /** Skrót na wąskie kolumny. */
  short: string;
  /** Flaga obiektu (cache okresów). */
  flag: ServiceFlagField;
  /** Pole w `ObjectServicesInfo` analityki. */
  analyticsField: AnalyticsServiceField;
  /** Czy usługa ma liczbę sztuk (tylko kamery). */
  cameraCount: boolean;
  /** Usługa abonamentowa — długość umowy ma sens. */
  subscription: boolean;
  /** Obsługuje ją centrum monitorowania (przekrój „ZDV”). */
  cma: boolean;
  abonamentLine: AbonamentLine;
  /** Kategoria sekcji oferty sprzedającej tę usługę. */
  offerCategory: string;
  /** UI: ikona i ton pigułki (kolor nigdy nie niesie znaczenia sam). */
  icon: LucideIcon;
  tone: PillTone;
}

export const SERVICE_REGISTRY: readonly ServiceDef[] = [
  {
    key: "kamery",
    label: "Kamery",
    short: "CCTV",
    flag: "hasCameras",
    analyticsField: "cameras",
    cameraCount: true,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    offerCategory: "cctv",
    icon: Cctv,
    tone: "sky",
  },
  {
    key: "sswin",
    label: "SSWiN",
    short: "SSWiN",
    flag: "hasSswin",
    analyticsField: "sswin",
    cameraCount: false,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    offerCategory: "sswin",
    icon: ShieldAlert,
    tone: "amber",
  },
  {
    key: "wideorecepcja",
    label: "Wideorecepcja",
    short: "WR",
    flag: "hasVideoreception",
    analyticsField: "videoreception",
    cameraCount: false,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    offerCategory: "wideorecepcja",
    icon: MonitorPlay,
    tone: "violet",
  },
  {
    key: "wideoweryfikacja",
    label: "Wideoweryfikacja",
    short: "WW",
    flag: "hasVideoverification",
    analyticsField: "videoverification",
    cameraCount: false,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    offerCategory: "wideoweryfikacja",
    icon: ScanEye,
    tone: "teal",
  },
  {
    key: "kd",
    label: "Kontrola dostępu",
    short: "KD",
    flag: "hasKd",
    analyticsField: "kd",
    cameraCount: false,
    subscription: true,
    cma: true,
    abonamentLine: "zdw",
    offerCategory: "kd",
    icon: KeyRound,
    tone: "indigo",
  },
  {
    key: "ofi",
    label: "Ochrona fizyczna",
    short: "OFI",
    flag: "hasOfi",
    analyticsField: "ofi",
    cameraCount: false,
    subscription: true,
    cma: false,
    abonamentLine: "ofi",
    offerCategory: "ofi",
    icon: Shield,
    tone: "emerald",
  },
  {
    key: "gi",
    label: "Grupa interwencyjna",
    short: "GI",
    flag: "hasGi",
    analyticsField: "gi",
    cameraCount: false,
    subscription: true,
    cma: false,
    abonamentLine: "gi",
    offerCategory: "gi",
    icon: Siren,
    tone: "rose",
  },
];

export const SERVICE_BY_KEY: Readonly<Record<ServiceKey, ServiceDef>> = Object.fromEntries(
  SERVICE_REGISTRY.map((d) => [d.key, d])
) as Record<ServiceKey, ServiceDef>;

export const SERVICE_LABELS: Readonly<Record<ServiceKey, string>> = Object.fromEntries(
  SERVICE_REGISTRY.map((d) => [d.key, d.label])
) as Record<ServiceKey, string>;

export const SERVICE_TONES: Readonly<Record<ServiceKey, PillTone>> = Object.fromEntries(
  SERVICE_REGISTRY.map((d) => [d.key, d.tone])
) as Record<ServiceKey, PillTone>;

export function isServiceKey(v: unknown): v is ServiceKey {
  return typeof v === "string" && (SERVICE_KEYS as readonly string[]).includes(v);
}

/** Etykieta po kluczu; stare „ochrona” (dane sprzed Fazy 2) czytamy jak OFI. */
export function serviceLabel(key: string): string {
  if (isServiceKey(key)) return SERVICE_LABELS[key];
  if (key === "ochrona") return SERVICE_LABELS.ofi;
  return key;
}

/** Usługi obsługiwane przez centrum monitorowania (przekrój „ZDV”). */
export const CMA_SERVICE_KEYS: readonly ServiceKey[] = SERVICE_REGISTRY.filter((d) => d.cma).map(
  (d) => d.key
);

/** Kategoria sekcji oferty → usługa (`abonament`, `inne` → brak). */
export const OFFER_CATEGORY_TO_SERVICE: Readonly<Record<string, ServiceKey | null>> = {
  ...Object.fromEntries(SERVICE_REGISTRY.map((d) => [d.offerCategory, d.key])),
  abonament: null,
  inne: null,
};

export type ServiceFlags = Partial<Record<ServiceFlagField, boolean | null | undefined>>;

/** Aktywne usługi z flag `has*` obiektu, w kolejności rejestru. */
export function servicesFromObjectFlags(o: ServiceFlags): ServiceKey[] {
  return SERVICE_REGISTRY.filter((d) => !!o[d.flag]).map((d) => d.key);
}

/** Rodzaj obiektu — ten sam słownik co formularz zlecenia (wartość wolnotekstowa ≤ 100 zn.). */
export const OBJECT_KINDS = [
  "Salon samochodowy",
  "Wspólnota mieszkaniowa",
  "Farma fotowoltaiczna",
  "Teren budowy",
  "Teren produkcyjny",
  "Dom prywatny",
  "Inne",
] as const;

/** Rodzaj szansy (Faza 2). */
export const LEAD_KINDS = ["nowy_obiekt", "rozbudowa", "odnowienie"] as const;
export type LeadKind = (typeof LEAD_KINDS)[number];
export const LEAD_KIND_LABELS: Record<LeadKind, string> = {
  nowy_obiekt: "Nowy obiekt",
  rozbudowa: "Rozbudowa",
  odnowienie: "Odnowienie / zmiana warunków",
};

/** Typ instalacji — ten sam słownik co obiekt i zlecenie. */
export const INSTALLATION_TYPES = ["new", "takeover"] as const;
export type InstallationType = (typeof INSTALLATION_TYPES)[number];
