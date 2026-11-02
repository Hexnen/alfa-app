/**
 * Tryb konserwacji (maintenance) — stan w PLIKU `data/maintenance.json`, nie w bazie.
 *
 * DLACZEGO PLIK. Przywracanie bazy z panelu admina (src/lib/db-backup.ts) podmienia
 * całą zawartość `alfa.db`. Gdyby przełącznik leżał w `app_settings`, podmiana
 * zgasiłaby go w połowie operacji (stara kopia ma „wyłączony”) i użytkownicy
 * wpadliby na świeżo wczytane, jeszcze niesprawdzone dane. Plik obok bazy przeżywa
 * i podmianę, i restart kontenera (volume `/app/data`).
 *
 * Moduł NIE importuje bazy — korzystają z niego pollery w tle (src/services/cma-mail.ts),
 * a sam stan ma być czytelny nawet wtedy, gdy z bazą dzieje się coś złego.
 *
 * Awaryjne wyłączenie bez panelu: usuń `data/maintenance.json` (odczyt z pliku
 * odświeża się co kilka sekund, restart nie jest potrzebny).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface MaintenanceState {
  enabled: boolean;
  /** Komunikat dla użytkowników na stronie „Prace serwisowe” (pusty = domyślny). */
  message: string;
  /** ISO — kiedy włączono (null, gdy wyłączony). */
  since: string | null;
  /** Etykieta admina, który ostatnio zmienił stan. */
  by: string | null;
}

export const MAINTENANCE_MESSAGE_MAX = 500;

const OFF: MaintenanceState = { enabled: false, message: "", since: null, by: null };

/** Katalog danych liczony jak w src/db/index.ts, ale BEZ otwierania bazy. */
function dataDir(): string {
  return dirname(process.env.ALFA_DB_PATH ?? "./data/alfa.db");
}

export function maintenanceFilePath(): string {
  return join(dataDir(), "maintenance.json");
}

/** Jak długo ufamy pamięci, zanim zajrzymy do pliku (ręczne usunięcie pliku działa po tym czasie). */
const RELOAD_MS = 3000;

let cache: { state: MaintenanceState; mtimeMs: number | null; checkedAt: number } | null = null;

function readFromDisk(): { state: MaintenanceState; mtimeMs: number | null } {
  const path = maintenanceFilePath();
  if (!existsSync(path)) return { state: OFF, mtimeMs: null };
  try {
    const mtimeMs = statSync(path).mtimeMs;
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<MaintenanceState>;
    return {
      mtimeMs,
      state: {
        enabled: raw.enabled === true,
        message: typeof raw.message === "string" ? raw.message.slice(0, MAINTENANCE_MESSAGE_MAX) : "",
        since: typeof raw.since === "string" ? raw.since : null,
        by: typeof raw.by === "string" ? raw.by : null,
      },
    };
  } catch (e) {
    // Uszkodzony plik = traktujemy jak WŁĄCZONY: ktoś go celowo założył, a „po cichu
    // otwarte drzwi” w środku prac są gorsze niż chwilowo zablokowani użytkownicy.
    // Admin i tak pracuje normalnie i może zapisać stan od nowa.
    console.error("[maintenance] nieczytelny plik stanu — traktuję jako włączony:", e);
    return { state: { ...OFF, enabled: true }, mtimeMs: null };
  }
}

export function getMaintenance(): MaintenanceState {
  const now = Date.now();
  if (cache && now - cache.checkedAt < RELOAD_MS) return cache.state;
  const fresh = readFromDisk();
  cache = { ...fresh, checkedAt: now };
  return fresh.state;
}

export function isMaintenanceActive(): boolean {
  return getMaintenance().enabled || restoreInProgress;
}

/** Zapis atomowy (plik tymczasowy + rename) — przerwany zapis nie zostawi połowy JSON-a. */
export function setMaintenance(input: { enabled: boolean; message?: string; by?: string | null }): MaintenanceState {
  const prev = getMaintenance();
  const state: MaintenanceState = {
    enabled: input.enabled,
    message: (input.message ?? prev.message ?? "").trim().slice(0, MAINTENANCE_MESSAGE_MAX),
    since: input.enabled ? (prev.enabled && prev.since ? prev.since : new Date().toISOString()) : null,
    by: input.by ?? null,
  };
  const path = maintenanceFilePath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
  cache = { state, mtimeMs: statSync(path).mtimeMs, checkedAt: Date.now() };
  return state;
}

/** Tylko dla testów: zapomnij stan w pamięci i (opcjonalnie) usuń plik. */
export function resetMaintenanceForTests(removeFile = false): void {
  cache = null;
  if (removeFile && existsSync(maintenanceFilePath())) unlinkSync(maintenanceFilePath());
}

/**
 * Przywracanie bazy w toku — ustawiane przez src/lib/db-backup.ts na czas podmiany.
 * W tym oknie nawet admin dostaje 503 na zwykłych trasach (baza ma założoną blokadę
 * zapisu), a zadania w tle nie startują.
 */
let restoreInProgress = false;
export function isRestoreInProgress(): boolean {
  return restoreInProgress;
}
export function setRestoreInProgress(v: boolean): void {
  restoreInProgress = v;
}

// ---------------------------------------------------------------------------
// Operacje w toku (bughunt 2026-11-A #3)
// ---------------------------------------------------------------------------
//
// Strażnik sprawdza blokadę tylko NA WEJŚCIU żądania. Żądanie przepuszczone tuż
// przed włączeniem trybu (wolny upload zdjęć notatki, tick IMAP z załącznikami)
// skończyłoby się PO podmianie bazy i zapisało do przywróconej kopii id wzięte ze
// starej. Dlatego każde żądanie API (src/middleware/maintenance.ts) i każdy tick
// pracy w tle rejestruje się tutaj, a restore — po włączeniu `restoreInProgress`
// (nowe żądania dostają już 503) — czeka, aż licznik spadnie do zera.
//
// Wyjątek: strumienie „na żywo” (SSE /calendar/live, /technik/live, /hr/live) są
// tylko do odczytu i nigdy same się nie kończą — rejestrują funkcję zamknięcia,
// restore je zamyka (przeglądarka połączy się ponownie i dostanie 503).

interface WorkEntry {
  label: string;
  kind: "request" | "background";
  startedAt: number;
}

let workSeq = 0;
const work = new Map<number, WorkEntry>();
const liveFeeds = new Map<number, () => void>();

/** Rejestruje operację w toku; zwraca funkcję zwolnienia (idempotentną). */
export function beginWork(label: string, kind: WorkEntry["kind"] = "request"): () => void {
  const id = ++workSeq;
  work.set(id, { label, kind, startedAt: Date.now() });
  return () => {
    work.delete(id);
  };
}

/** Owija pracę w tle (tick pollera itp.) — restore poczeka na jej koniec. */
export async function trackBackgroundWork<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const done = beginWork(label, "background");
  try {
    return await fn();
  } finally {
    done();
  }
}

/** Strumień „na żywo” do zamknięcia przy restore; zwraca wyrejestrowanie. */
export function registerLiveFeed(close: () => void): () => void {
  const id = ++workSeq;
  liveFeeds.set(id, close);
  return () => {
    liveFeeds.delete(id);
  };
}

/** Zamyka wszystkie otwarte strumienie „na żywo”; zwraca ich liczbę. */
export function closeLiveFeeds(): number {
  const all = [...liveFeeds.values()];
  liveFeeds.clear();
  for (const close of all) {
    try {
      close();
    } catch {
      /* strumień już zamknięty */
    }
  }
  return all.length;
}

export function activeWork(): { label: string; kind: WorkEntry["kind"]; ms: number }[] {
  const now = Date.now();
  return [...work.values()].map((w) => ({ label: w.label, kind: w.kind, ms: now - w.startedAt }));
}

/** Ile restore czeka na koniec operacji w toku (env ALFA_RESTORE_DRAIN_MS, domyślnie 60 s). */
export function restoreDrainTimeoutMs(): number {
  const n = Number(process.env.ALFA_RESTORE_DRAIN_MS);
  return Number.isFinite(n) && n >= 0 ? n : 60_000;
}

/** Czeka, aż nie będzie operacji w toku (albo upłynie limit). */
export async function waitForIdle(timeoutMs: number): Promise<{ ok: boolean; pending: string[] }> {
  const deadline = Date.now() + timeoutMs;
  while (work.size > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  return { ok: work.size === 0, pending: [...work.values()].map((w) => w.label) };
}

export const DEFAULT_MAINTENANCE_MESSAGE =
  "Trwają prace serwisowe. Aplikacja wróci za chwilę — strona odświeży się sama.";
