/**
 * Synchronizacja flag usług obiektów z okresami (`object_services`) — przy
 * starcie backendu i w każdym nowym dniu lokalnym (Europe/Warsaw, tuż po północy). Wzorzec: src/lib/ai/retention.ts.
 *
 * DLACZEGO HARMONOGRAM, A NIE SAM ZAPIS. Flaga `objects.has_*` jest cache'em
 * odpowiedzi na pytanie „czy DZIŚ": okres z `end_date = wczoraj` przestaje się
 * liczyć bez żadnego zapisu, sam z upływem czasu. Bez tego przebiegu obiekt
 * z wygasłą usługą siedziałby w filtrze „Kamery" i w podziale kosztu centrum
 * monitorowania aż do następnej ręcznej edycji.
 *
 * Dotyka WYŁĄCZNIE obiektów mających co najmniej jeden wiersz okresu
 * (`syncAllObjectServiceFlags`, decyzja D3) — obiekty wstawiane wprost przez
 * skrypty i seedy zostają nietknięte.
 */
import { isRestoreInProgress } from "./maintenance.js";
import { syncAllObjectServiceFlags } from "./object-services.js";
import { zonedToday } from "./tz.js";

export const SERVICES_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * R7 (ADV2B-13): co ile sprawdzamy, czy w strefie aplikacji (Europe/Warsaw) zaczął się nowy dzień.
 * Okres zaplanowany wchodzi do cache flag w DNIU STARTU tuż po północy czasu lokalnego, a nie do
 * 24 h po starcie procesu (setInterval 24 h liczył się od restartu i dryfował).
 */
export const SERVICES_SYNC_CHECK_MS = 10 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;
let lastRunDay: string | null = null;

/** Czy przebieg należy się teraz: pierwszy albo zmienił się dzień lokalny (czysta funkcja — test). */
export function servicesSyncDue(lastDay: string | null, now = new Date()): boolean {
  return lastDay == null || lastDay !== zonedToday(now);
}

/** Sync przy starcie + w każdym nowym dniu lokalnym (≤ 10 min po północy). Nigdy nie rzuca. */
export function startObjectServicesSync(): void {
  const run = () => {
    // W trakcie podmiany bazy (panel admina) baza ma blokadę zapisu — ponowimy przy następnym sprawdzeniu.
    if (isRestoreInProgress()) return;
    try {
      const changed = syncAllObjectServiceFlags();
      lastRunDay = zonedToday();
      if (changed > 0) {
        console.log(`[uslugi] przeliczono flagi usług na ${changed} obiektach`);
      }
    } catch (e) {
      console.error("[uslugi] synchronizacja flag: błąd", e);
    }
  };
  run();
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (servicesSyncDue(lastRunDay)) run();
  }, SERVICES_SYNC_CHECK_MS);
  timer.unref?.();
}
