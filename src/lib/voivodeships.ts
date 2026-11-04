/**
 * Województwa — stała lista kodów zakresu obszaru techników (docs/TECHNICY-ZAKRES.md).
 *
 * Kod = `properties.nazwa` z `frontend/src/data/wojewodztwa.geojson`: małe litery,
 * polskie znaki, bez słowa „województwo”. Ta sama lista żyje we froncie
 * (`frontend/src/lib/voivodeships.ts`) — przy zmianie zmieniać oba pliki.
 */
export const VOIVODESHIPS = [
  "dolnośląskie",
  "kujawsko-pomorskie",
  "lubelskie",
  "lubuskie",
  "łódzkie",
  "małopolskie",
  "mazowieckie",
  "opolskie",
  "podkarpackie",
  "podlaskie",
  "pomorskie",
  "śląskie",
  "świętokrzyskie",
  "warmińsko-mazurskie",
  "wielkopolskie",
  "zachodniopomorskie",
] as const;

export type Voivodeship = (typeof VOIVODESHIPS)[number];

const SET = new Set<string>(VOIVODESHIPS);

export function isVoivodeship(v: unknown): v is Voivodeship {
  return typeof v === "string" && SET.has(v);
}

/** Normalizacja do porównań: NFC, małe litery, pojedyncze spacje, bez spacji wokół myślnika. */
function norm(v: string): string {
  return v
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*-\s*/g, "-")
    .trim();
}

/**
 * Pole `state` z Nominatima („województwo świętokrzyskie”) → kod z listy albo `null`.
 * Przyjmuje też gołą nazwę („Świętokrzyskie”). Angielskiego wariantu („… Voivodeship”)
 * celowo nie obsługujemy — zapytania idą z `accept-language=pl`.
 */
export function voivodeshipFromState(state: unknown): Voivodeship | null {
  if (typeof state !== "string") return null;
  const v = norm(state).replace(/^województwo\s+/, "").replace(/^woj\.\s*/, "");
  return SET.has(v) ? (v as Voivodeship) : null;
}

/**
 * Pełna nazwa z Nominatima (`display_name`: „Kielce, powiat …, województwo świętokrzyskie,
 * Polska”) → kod województwa. Szuka członu „województwo X”; bez niego `null`.
 */
export function voivodeshipFromDisplay(display: unknown): Voivodeship | null {
  if (typeof display !== "string") return null;
  for (const part of display.split(",")) {
    const p = norm(part);
    if (p.startsWith("województwo ")) {
      const hit = voivodeshipFromState(p);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Tablica kodów z wejścia API: tylko kody z listy, bez duplikatów, w kolejności listy.
 * Zwraca `{ error }`, gdy pojawi się nieznany kod (lepiej odrzucić niż po cichu zgubić).
 */
export function parseRegions(input: unknown): { regions: Voivodeship[] } | { error: string } {
  if (input === null || input === undefined) return { regions: [] };
  if (!Array.isArray(input)) return { error: "Zakres obszaru musi być listą województw" };
  const picked = new Set<string>();
  for (const raw of input) {
    const code = typeof raw === "string" ? voivodeshipFromState(raw) : null;
    if (!code) return { error: `Nieznane województwo: ${String(raw)}` };
    picked.add(code);
  }
  return { regions: VOIVODESHIPS.filter((v) => picked.has(v)) };
}

/** Wartość kolumny `regions` (JSON) → tablica kodów; śmieci po cichu odrzucane. */
export function regionsFromDb(raw: unknown): Voivodeship[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const set = new Set(parsed.filter(isVoivodeship));
    return VOIVODESHIPS.filter((v) => set.has(v));
  } catch {
    return [];
  }
}
