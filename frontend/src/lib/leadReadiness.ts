/**
 * GOTOWOŚĆ SZANSY I BRAMKI ETAPÓW — frontowe pomocniki (Faza 2, API R2).
 *
 * Zasada kontraktu: braki liczy BACKEND (`lead.readiness`, błąd 400 `STAGE_GATE`
 * z `missingItems`). Front ich nie wylicza — tutaj są tylko:
 * — kolejność etapów (kłódka tylko przy ruchu NAPRZÓD; wstecz bez bramki),
 * — odczyt błędu bramki w jednym kształcie,
 * — lustro „było → będzie” (`computeServiceChanges` z `src/lib/lead-readiness.ts`)
 *   do natychmiastowego pokazania przyrostu, gdy handlowiec zmienia stan docelowy
 *   w tabelce — zapis i tak przelicza serwer.
 */
import {
  apiErrorBody,
  apiErrorCode,
  apiErrorMissingItems,
  apiErrorTargetStage,
  type Lead,
  type LeadStage,
  type ReadinessItem,
  type ServiceChanges,
  type ServiceChangeOp,
  type ServiceState,
} from "./api";
import { SERVICE_BY_KEY, SERVICE_KEYS, type ServiceKey } from "./serviceRegistry";

/** Pozycja etapu w lejku („przegrany” poza osią). Lustro `STAGE_INDEX` backendu. */
export const STAGE_INDEX: Record<LeadStage, number> = {
  nowy: 0,
  kontakt: 1,
  wizja: 2,
  oferta: 3,
  negocjacje: 4,
  wygrany: 5,
  przegrany: -1,
};

/** Otwarte etapy dla rodzaju szansy (odnowienie pomija wizję). */
export function stageOrderFor(kind: string | null | undefined): LeadStage[] {
  return kind === "odnowienie"
    ? ["nowy", "kontakt", "oferta", "negocjacje"]
    : ["nowy", "kontakt", "wizja", "oferta", "negocjacje"];
}

/** Czy przejście `from → to` jest ruchem naprzód (czyli przechodzi przez bramkę). */
export function isForwardMove(from: LeadStage, to: LeadStage): boolean {
  if (to === "przegrany" || from === to) return false;
  if (from === "przegrany") return true; // wznowienie = bramka etapu docelowego
  if (from === "wygrany") return false;
  return STAGE_INDEX[to] > STAGE_INDEX[from];
}

/**
 * Liczba braków blokujących przejście na `to` (0 = wolno, null = nie wiadomo —
 * starszy backend bez `readiness`). Ruch wstecz zawsze 0.
 */
export function blockedCount(lead: Pick<Lead, "stage" | "readiness">, to: LeadStage): number | null {
  if (!isForwardMove(lead.stage, to)) return 0;
  const n = lead.readiness?.blocked?.[to];
  return typeof n === "number" ? n : null;
}

/**
 * Najdalszy etap, na który da się przenieść BEZ dopisywania, pod warunkiem że
 * leży między bieżącym a docelowym („Przenieś tylko do …” w arkuszu braków).
 */
export function fallbackStage(lead: Pick<Lead, "stage" | "readiness">, target: LeadStage): LeadStage | null {
  const max = lead.readiness?.maxStage ?? null;
  if (!max) return null;
  if (!isForwardMove(lead.stage, max)) return null;
  if (STAGE_INDEX[max] >= STAGE_INDEX[target]) return null;
  return max;
}

/** Odczyt błędu bramki etapu (`code: STAGE_GATE`) w jednym kształcie. */
export interface StageGate {
  target: LeadStage | null;
  items: ReadinessItem[];
  message: string;
}

export function stageGateOf(err: unknown): StageGate | null {
  const code = apiErrorCode(err);
  const items = apiErrorMissingItems(err);
  if (code !== "STAGE_GATE" && !(code == null && items.length > 0)) return null;
  return {
    target: apiErrorTargetStage(err),
    items,
    message: err instanceof Error ? err.message : "Brakuje danych do tego etapu.",
  };
}

/*
 * BŁĄD PRZY POLU (bughunt 2026-11, H7 + kody ekipy A). Backend zapisu szansy zwraca
 * kody (`INVALID_NIP` / `INVALID_PHONE` / `INVALID_EMAIL`) albo ogólne „Pole <klucz>
 * jest za długie (maks. N znaków)” z ANGIELSKIM kluczem pola — tu zamieniamy je na
 * pole formularza i zdanie bez nazw technicznych. Jedno mapowanie dla dialogu szansy
 * i każdego innego formularza na `PUT/POST /leads`.
 */
const LEAD_FIELD_LABEL: Record<string, string> = {
  title: "Tytuł szansy",
  prospectName: "Nazwa klienta",
  prospectNip: "NIP",
  prospectPhone: "Telefon",
  prospectEmail: "E-mail",
  prospectAddress: "Siedziba — ulica i numer",
  prospectPostalCode: "Kod pocztowy siedziby",
  prospectCity: "Miejscowość siedziby",
  plannedObjectName: "Nazwa obiektu",
  objectKind: "Rodzaj obiektu",
  address: "Adres obiektu",
  city: "Miasto",
  mapsUrl: "Pinezka",
  invoiceEmail: "E-mail do faktur",
  notes: "Notatka",
  lostNote: "Notatka do przegranej",
};

const LEAD_FIELD_BY_CODE: Record<string, string> = {
  INVALID_NIP: "prospectNip",
  INVALID_PHONE: "prospectPhone",
  INVALID_EMAIL: "prospectEmail",
};

/** Pole szansy, którego dotyczy błąd zapisu, i polski komunikat — albo null (błąd ogólny). */
export function leadFieldErrorOf(err: unknown): { field: string; message: string } | null {
  const msg = err instanceof Error ? err.message : "";
  const code = apiErrorCode(err);
  if (code && LEAD_FIELD_BY_CODE[code]) return { field: LEAD_FIELD_BY_CODE[code], message: msg };
  // Kwota „1.500” (R6) — backend podaje klucz pola (`estimatedMonthly`, `estimatedSetup`).
  if (code === "AMBIGUOUS_AMOUNT") {
    const field = apiErrorBody(err)?.field;
    if (typeof field === "string") return { field, message: msg };
  }
  const tooLong = /^Pole (\w+) jest za długie \(maks\. (\d+) znaków\)/.exec(msg);
  if (tooLong) {
    const [, key, max] = tooLong;
    return { field: key, message: `${LEAD_FIELD_LABEL[key] ?? "To pole"} — za dużo znaków (maks. ${max}). Skróć tekst.` };
  }
  if (/NIP prospekta/.test(msg)) return { field: "prospectNip", message: "NIP ma błędną sumę kontrolną — sprawdź cyfry." };
  return null;
}

/** „Do etapu X brakuje 2 rzeczy” — liczebnik po polsku. */
export function missingCountLabel(n: number): string {
  return n === 1 ? "1 rzecz" : `${n} rzeczy`;
}

/** Domyślny start usług: 1. dzień następnego miesiąca (ADWERSARZ-3-UX §5). */
export function firstOfNextMonth(now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

/**
 * Klucze braków bramki wygranej (ReadinessItem) → pola arkusza wygranej
 * (`LeadWinValues`). Backend w `missing` podaje jedne albo drugie.
 */
export const WIN_KEY_FROM_READINESS: Record<string, string[]> = {
  invoiceEmail: ["payerInvoiceEmail"],
  siteContact: ["contactPerson", "contactPhone"],
  serviceStartDate: ["serviceStartDate"],
  cameraCount: ["cameraCount"],
  contractMonths: ["contractLengthMonths"],
  objectKind: ["objectKind"],
  objectPin: ["objectLocationUrl"],
  objectAddress: ["objectAddress"],
  installationType: ["objectInstallationType"],
  contactName: ["requesterName"],
  contactPhone: ["requesterPhone"],
  contactEmail: ["requesterEmail"],
  contact: ["requesterName", "requesterPhone", "requesterEmail"],
};

// ---------------------------------------------------------------------------
// Lustro „było → będzie” (tylko do podglądu — zapis liczy serwer)
// ---------------------------------------------------------------------------

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Stan docelowy z tabelki: usługi ⊇ obecne, łączne kamery, kwoty linii, koniec umowy. */
export function previewServiceChanges(before: ServiceState, after: ServiceState, effectiveDate: string): ServiceChanges {
  const targetServices = SERVICE_KEYS.filter((k) => before.services.includes(k) || after.services.includes(k));
  const ops: ServiceChangeOp[] = [];
  const labels: string[] = [];
  for (const s of targetServices) {
    if (before.services.includes(s)) continue;
    const cams = s === "kamery" ? after.cameraCount : null;
    ops.push(s === "kamery" ? { op: "add", service: s, cameraCount: cams } : { op: "add", service: s });
    labels.push(s === "kamery" && cams != null ? `${SERVICE_BY_KEY[s].label} — nowa (${cams})` : `${SERVICE_BY_KEY[s].label} — nowa`);
  }
  let afterCams = before.cameraCount;
  if (targetServices.includes("kamery")) {
    if (!before.services.includes("kamery")) afterCams = after.cameraCount;
    else if (after.cameraCount != null && before.cameraCount != null && after.cameraCount !== before.cameraCount) {
      const delta = after.cameraCount - before.cameraCount;
      ops.push({ op: "cameras", delta });
      labels.push(`Kamery ${before.cameraCount} → ${after.cameraCount} (${delta > 0 ? "+" : ""}${delta})`);
      afterCams = after.cameraCount;
    } else if (before.cameraCount == null) afterCams = after.cameraCount;
  }
  const money = (n: number | null) => (n == null ? "—" : `${round2(n).toLocaleString("pl-PL")} zł`);
  const lineLabel = { monthlyZdw: "Abonament ZDW", monthlyOfi: "Abonament OFI", monthlyGi: "Abonament GI", monthlyRental: "Dzierżawa" } as const;
  for (const k of ["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental"] as const) {
    if ((before[k] ?? null) !== (after[k] ?? null)) labels.push(`${lineLabel[k]} ${money(before[k])} → ${money(after[k])}`);
  }
  if ((before.expectedEndDate ?? null) !== (after.expectedEndDate ?? null)) {
    // S-6 (Ekipa S): daty dla człowieka DD.MM.RRRR — lustro `computeServiceChanges` backendu.
    const pl = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : d ?? "—");
    labels.push(`Koniec umowy ${pl(before.expectedEndDate)} → ${pl(after.expectedEndDate)}`);
  }
  const hasAdd = ops.some((o) => o.op === "add");
  const hasCams = ops.some((o) => o.op === "cameras");
  const empty = labels.length === 0;
  return {
    effectiveDate,
    before,
    after: { ...after, services: targetServices as ServiceKey[], cameraCount: afterCams },
    ops,
    changeKind: hasAdd ? "dosprzedaz" : hasCams ? "rozbudowa" : empty ? "brak" : "zmiana_warunkow",
    labels,
    empty,
  };
}

/** Suma linii abonamentu (ZDW + OFI + GI) — „łączna kwota docelowa”. */
export function monthlyTotalOf(s: Pick<ServiceState, "monthlyZdw" | "monthlyOfi" | "monthlyGi">): number | null {
  const parts = [s.monthlyZdw, s.monthlyOfi, s.monthlyGi];
  if (parts.every((p) => p == null)) return null;
  return round2(parts.reduce<number>((a, p) => a + (p ?? 0), 0));
}

/**
 * Koniec umowy — LUSTRO `contractEndDate` backendu (src/lib/term-limits.ts, G3): start + N miesięcy,
 * dzień przycięty do długości miesiąca docelowego, bez odejmowania dnia (`2027-01-31` + 1 →
 * `2027-02-28`, `2026-11-26` + 36 → `2029-11-26`). R7 (ADV2B-8): wcześniej front liczył starą
 * regułą (−1 dzień, przeskok miesiąca) i pokazywał inną datę niż zapisywał serwer.
 */
export function contractEndDate(startIso: string, months: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso);
  if (!m || !Number.isFinite(months)) return null;
  const base = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  base.setUTCMonth(base.getUTCMonth() + Math.trunc(months));
  const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  base.setUTCDate(Math.min(Number(m[3]), lastDay));
  return base.toISOString().slice(0, 10);
}

/** Koniec umowy dla podglądu (0/brak długości = brak daty) — `contractEndDate`. */
export function endDateFor(startIso: string, months: number): string | null {
  if (!months) return null;
  return contractEndDate(startIso, months);
}

/**
 * Stan DOCELOWY z wartości arkusza wygranej (bez ręcznych poprawek tabelki) —
 * lustro `computeServiceChanges` (src/lib/lead-readiness.ts) dla kont BEZ prawa
 * poprawiania kolumny „po zmianie” ([zm. R3] `canEditChanges: false`): handlowiec
 * zmienia ofertę / kwotę / kamery w polach arkusza, a tabelka tylko pokazuje skutek.
 * Zapis i tak liczy serwer.
 */
export function targetFromWinValues(
  before: ServiceState,
  t: {
    services: ServiceKey[];
    cameraCount: number | null;
    monthlyTotal: number | null;
    monthlyRental: number | null;
    contractMonths: number | null;
    effectiveDate: string;
    monthlyGi?: number | null;
    monthlyOfi?: number | null;
    /** Lustro `endDatePolicy` backendu: `withAbonament` — zlecenie (koniec tylko ze zmianą abonamentu). */
    endDatePolicy?: "always" | "withAbonament";
  }
): ServiceState {
  const ordered = SERVICE_KEYS.filter((k) => before.services.includes(k) || t.services.includes(k));
  let afterCams = before.cameraCount;
  if (ordered.includes("kamery")) {
    if (!before.services.includes("kamery")) afterCams = t.cameraCount ?? null;
    else if (t.cameraCount != null && before.cameraCount != null) afterCams = t.cameraCount;
  }
  let after: ServiceState = {
    services: ordered as ServiceKey[],
    cameraCount: afterCams,
    monthlyZdw: before.monthlyZdw,
    monthlyOfi: before.monthlyOfi,
    monthlyGi: before.monthlyGi,
    monthlyRental: t.monthlyRental ?? before.monthlyRental,
    expectedEndDate: before.expectedEndDate,
  };
  const beforeTotal = (before.monthlyZdw ?? 0) + (before.monthlyOfi ?? 0) + (before.monthlyGi ?? 0);
  if (t.monthlyGi != null || t.monthlyOfi != null) {
    const gi = t.monthlyGi != null ? round2(t.monthlyGi) : before.monthlyGi;
    const ofi = t.monthlyOfi != null ? round2(t.monthlyOfi) : before.monthlyOfi;
    let zdw = before.monthlyZdw;
    if (t.monthlyTotal != null) {
      const rest = round2(t.monthlyTotal - (gi ?? 0) - (ofi ?? 0));
      zdw = rest <= 0 && before.monthlyZdw == null ? null : Math.max(0, rest);
    }
    after = { ...after, monthlyZdw: zdw, monthlyOfi: ofi, monthlyGi: gi };
  } else if (t.monthlyTotal != null && round2(t.monthlyTotal) !== round2(beforeTotal)) {
    const delta = t.monthlyTotal - beforeTotal;
    const added = ordered.filter((s) => !before.services.includes(s));
    const lines = new Set(added.map((s) => SERVICE_BY_KEY[s].abonamentLine));
    if (afterCams !== before.cameraCount && before.services.includes("kamery")) lines.add("zdw");
    const line =
      lines.has("zdw") || lines.size === 0
        ? before.monthlyZdw == null && before.monthlyOfi != null && before.monthlyGi == null && lines.size === 0
          ? "ofi"
          : "zdw"
        : lines.has("ofi")
          ? "ofi"
          : "gi";
    const key = line === "zdw" ? "monthlyZdw" : line === "ofi" ? "monthlyOfi" : "monthlyGi";
    after = { ...after, [key]: round2((before[key] ?? 0) + delta) };
  }
  return { ...after, expectedEndDate: endDateAfterChange(before, after, t.effectiveDate, t.contractMonths, t.endDatePolicy) };
}

/**
 * Koniec umowy „po zmianie” — jak `computeServiceChanges` w backendzie: przy zleceniu
 * (`withAbonament`) tylko ze zmianą abonamentu (linie, dzierżawa) albo nową usługą
 * abonamentową; przy odnowieniu (`always`) zawsze; bez długości umowy — bez zmiany.
 * R9 (ADV3-2): jedno źródło dla podglądu tylko do odczytu i dla edytowalnej tabelki arkusza.
 */
export function endDateAfterChange(
  before: ServiceState,
  after: Pick<ServiceState, "services" | "monthlyZdw" | "monthlyOfi" | "monthlyGi" | "monthlyRental">,
  effectiveDate: string,
  contractMonths: number | null,
  policy: "always" | "withAbonament" = "always"
): string | null {
  if (!contractMonths) return before.expectedEndDate;
  const abonamentChanged =
    (["monthlyZdw", "monthlyOfi", "monthlyGi", "monthlyRental"] as const).some(
      (k) => round2(before[k] ?? 0) !== round2(after[k] ?? 0)
    ) || after.services.some((s) => !before.services.includes(s) && SERVICE_BY_KEY[s as ServiceKey]?.subscription);
  if (policy === "always" || abonamentChanged) return endDateFor(effectiveDate, contractMonths) ?? before.expectedEndDate;
  return before.expectedEndDate;
}
