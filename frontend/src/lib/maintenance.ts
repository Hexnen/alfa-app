/**
 * Tryb konserwacji po stronie przeglądarki (docs/MAINTENANCE-I-BACKUP.md).
 *
 * Jedno miejsce wykrywania: owinięty `window.fetch`. Backend odpowiada na zablokowane
 * żądania 503 + nagłówkiem `X-Alfa-Maintenance: 1` — dotyczy to CRM-u, panelu technika,
 * linków /u/:token i publicznego formularza, a każdy z nich woła API inną funkcją.
 * Zamiast łatać kilkadziesiąt wywołań, łapiemy odpowiedź na poziomie `fetch`
 * i przełączamy globalny stan — `MaintenanceGate` podmienia wtedy całą aplikację
 * na stronę „Prace serwisowe”.
 *
 * Admin nigdy nie dostaje 503 (poza krótkim oknem samej podmiany bazy), więc dla
 * niego stan `blocked` się nie zapala, a `bypass` ze statusu włącza baner.
 */
import { useSyncExternalStore } from "react";

export const MAINTENANCE_HEADER = "X-Alfa-Maintenance";

export interface MaintenanceClientState {
  /** Tryb włączony na serwerze (wg ostatniego statusu albo 503). */
  enabled: boolean;
  /** Trwa podmiana bazy — wtedy blokowany jest nawet admin. */
  restoring: boolean;
  message: string;
  since: string | null;
  /** Ten użytkownik przechodzi przez blokadę (admin). */
  bypass: boolean;
  /** To okno dostało 503 MAINTENANCE — pokazujemy stronę serwisową (wyjście = przeładowanie). */
  blocked: boolean;
  /**
   * „Jestem administratorem — zaloguj się” na stronie serwisowej: anonim (bez sesji)
   * ma dostać ekran logowania zamiast strony serwisowej. Trzymane w sessionStorage,
   * kasowane, gdy tryb się wyłączy.
   */
  adminLogin: boolean;
}

const ADMIN_LOGIN_KEY = "alfa-maintenance-admin-login";

function readAdminLogin(): boolean {
  try {
    return sessionStorage.getItem(ADMIN_LOGIN_KEY) === "1";
  } catch {
    return false;
  }
}

let state: MaintenanceClientState = {
  enabled: false,
  restoring: false,
  message: "",
  since: null,
  bypass: false,
  blocked: false,
  adminLogin: readAdminLogin(),
};

/**
 * Czy pokazać stronę serwisową. Poza 503 blokujemy też „z wyprzedzeniem” według
 * statusu — publiczny formularz czy ekran logowania technika nie wołają API przy
 * wejściu, więc bez tego ktoś wypełniłby cały formularz i dopiero przy wysyłce
 * zobaczył prace serwisowe. Wyjątek: trwająca podmiana bazy (wtedy tylko 503)
 * i świadome „zaloguj się jako administrator”.
 */
export function isBlocked(s: MaintenanceClientState): boolean {
  return s.blocked || (s.enabled && !s.restoring && !s.bypass && !s.adminLogin);
}

/** Strona serwisowa → wyloguj (gdyby była sesja zwykłego konta) i pokaż ekran logowania. */
export async function startAdminLogin(): Promise<void> {
  try {
    sessionStorage.setItem(ADMIN_LOGIN_KEY, "1");
  } catch {
    /* tryb prywatny — zadziała do przeładowania */
  }
  await (originalFetch ?? fetch)("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
  window.location.assign("/");
}

/** Własny upload bazy w toku — jego chwilowe 503 nie mają przełączać okna admina. */
let ownRestoreInFlight = false;
const listeners = new Set<() => void>();

function setState(patch: Partial<MaintenanceClientState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function useMaintenance(): MaintenanceClientState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state
  );
}

let originalFetch: typeof fetch | null = null;

/** Owija `window.fetch` (raz). Wołane w main.tsx przed pierwszym renderem. */
export function installMaintenanceInterceptor(): void {
  if (originalFetch || typeof window === "undefined") return;
  originalFetch = window.fetch.bind(window);
  const base = originalFetch;
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const res = await base(...args);
    if (res.status === 503 && res.headers.get(MAINTENANCE_HEADER) === "1" && !ownRestoreInFlight) {
      let message = "";
      try {
        const body = (await res.clone().json()) as { message?: string };
        message = typeof body.message === "string" ? body.message : "";
      } catch {
        /* treść nieistotna — wystarczy nagłówek */
      }
      setState({ blocked: true, enabled: true, message: message || state.message });
    }
    return res;
  };
}

interface StatusResponse {
  enabled: boolean;
  restoring: boolean;
  message: string;
  since: string | null;
  bypass: boolean;
}

/**
 * Odświeża status z serwera. Gdy okno jest zablokowane, a serwer już wpuszcza
 * (tryb wyłączony albo jesteśmy adminem po końcu podmiany) — przeładowanie strony:
 * najprostszy sposób, żeby każdy moduł pobrał świeże dane od zera.
 */
export async function refreshMaintenanceStatus(): Promise<void> {
  const f = originalFetch ?? fetch;
  let data: StatusResponse;
  try {
    const res = await f("/api/maintenance/status", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return;
    const json = (await res.json()) as { data?: StatusResponse };
    if (!json.data) return;
    data = json.data;
  } catch {
    return; // brak sieci — spróbujemy przy następnym cyklu
  }
  const canEnter = !data.enabled || (data.bypass && !data.restoring);
  if (state.blocked && canEnter) {
    window.location.reload();
    return;
  }
  if (!data.enabled && state.adminLogin) {
    try {
      sessionStorage.removeItem(ADMIN_LOGIN_KEY);
    } catch {
      /* nic */
    }
    setState({ adminLogin: false });
  }
  setState({
    enabled: data.enabled,
    restoring: data.restoring,
    message: data.message,
    since: data.since,
    bypass: data.bypass,
  });
}

// ---------------------------------------------------------------------------
// API panelu admina (Administracja → Konserwacja)
// ---------------------------------------------------------------------------

export interface MaintenanceServerState {
  enabled: boolean;
  message: string;
  since: string | null;
  by: string | null;
}

export interface MaintenanceAdminInfo {
  maintenance: MaintenanceServerState;
  restoreInProgress: boolean;
  db: {
    size: number;
    walSize: number;
    migrations: { applied: number; lastAppliedAt: number | null };
    code: { count: number };
  };
  backups: { name: string; size: number; mtime: string }[];
  maxUploadMb: number;
  confirmWord: string;
}

export interface RestoreResult {
  sizeBytes: number;
  backupFile: string;
  migrationsApplied: number;
  sessionKept: boolean;
  maintenanceAutoEnabled: boolean;
}

async function adminJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/admin/maintenance${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const json = (await res.json().catch(() => ({}))) as { success?: boolean; data?: T; error?: string };
  if (!res.ok || !json.success) throw new Error(json.error || `Błąd serwera (${res.status})`);
  return json.data as T;
}

export const maintenanceAdminApi = {
  info: () => adminJson<MaintenanceAdminInfo>(""),
  set: (enabled: boolean, message: string) =>
    adminJson<MaintenanceServerState>("", { method: "PUT", body: JSON.stringify({ enabled, message }) }),
  downloadUrl: "/api/admin/maintenance/download",
  /** Pobranie gotowej kopii z data/backups (nazwa z listy kopii, nie ścieżka). */
  backupDownloadUrl: (name: string) => `/api/admin/maintenance/backups/download?name=${encodeURIComponent(name)}`,
  /**
   * Upload przez XHR (nie fetch) — tylko on daje postęp wysyłania dużego pliku.
   * Ciało = surowy plik, bez multipartu: backend zapisuje strumień prosto na dysk.
   */
  restore: (file: File, confirmWord: string, onProgress?: (fraction: number) => void) =>
    new Promise<RestoreResult>((resolve, reject) => {
      ownRestoreInFlight = true;
      const done = () => {
        ownRestoreInFlight = false;
      };
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/admin/maintenance/restore?confirm=${encodeURIComponent(confirmWord)}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
      };
      xhr.onload = () => {
        done();
        let json: { success?: boolean; data?: RestoreResult; error?: string } = {};
        try {
          json = JSON.parse(xhr.responseText);
        } catch {
          /* nie-JSON */
        }
        if (xhr.status >= 200 && xhr.status < 300 && json.success && json.data) resolve(json.data);
        else reject(new Error(json.error || `Błąd serwera (${xhr.status})`));
      };
      xhr.onerror = () => {
        done();
        reject(new Error("Połączenie przerwane podczas wysyłania pliku."));
      };
      xhr.send(file);
    }),
};

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} kB`;
  return `${n} B`;
}

/** Po zmianie stanu w panelu admina — natychmiast odśwież baner. */
export function notifyMaintenanceChanged(): void {
  void refreshMaintenanceStatus();
}
