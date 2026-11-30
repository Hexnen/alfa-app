/**
 * Czas z bazy na ekranie — JEDNO miejsce dla stron poczty (Historia wysyłek, pasek stanu,
 * karta zlecenia). SQLite `datetime('now')` zapisuje UTC BEZ znacznika strefy („2026-11-30 10:32:00”);
 * `new Date()` czyta taki tekst jako czas LOKALNY i godzina wychodzi przesunięta (M7,
 * docs/TEST-2026-11-30-POCZTA.md). Parsowanie: `parseTimestamp` z lib/calendar-labels.ts —
 * ten sam helper, którego używa kalendarz.
 */
import { parseTimestamp } from "@/lib/calendar-labels";

/** „2026-11-30 13:05:00” (UTC z SQLite) albo ISO → „30.11.2026, 14:05” (czas przeglądarki). */
export function fmtDbDateTime(v: string): string {
  const d = parseTimestamp(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
