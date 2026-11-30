/**
 * Adres bazowy aplikacji w linkach i obrazkach, które wychodzą poza przeglądarkę (maile, wtyczka).
 *
 * DWA WEJŚCIA — świadomie rozdzielone (M1, docs/TEST-2026-11-30-POCZTA.md):
 *
 *   `appBaseUrl()` (src/lib/mail-config.ts) — WYŁĄCZNIE konfiguracja: ustawienie „Adres aplikacji”
 *     (`mail.app_url`, Administracja → Poczta), a bez niego env `APP_PUBLIC_URL`. Dla wszystkiego,
 *     co wysyła się BEZ człowieka przy przeglądarce albo z trasy publicznej: powiadomienia o nowych
 *     zleceniach (każda droga, także formularz publiczny), ich ponowienie, testowe zlecenie z panelu.
 *     Pusty = mail bez linków i bez zdalnego logo.
 *
 *   `resolveBaseUrl(c)` (tu) — dla tras ZA LOGOWANIEM, gdzie pracownik sam ogląda/wysyła mail
 *     (podgląd i ręczna wysyłka maila zlecenia, Grupy interwencyjne, wtyczka magazynu). Najpierw
 *     ta sama konfiguracja; dopiero gdy jej nie ma — nagłówki żądania (`Origin` →
 *     `X-Forwarded-Host`/`Host`). Nagłówki są tu akceptowalne, bo:
 *       • `Host`/`X-Forwarded-Host` przeglądarka ustawia sama — strona obca nie podstawi ich
 *         w cudzym żądaniu (własne nagłówki w żądaniu z innej domeny wymagają CORS-u, którego nie ma);
 *       • `Origin` przeglądarka ustawia zawsze prawdziwy, a żądanie z obcej domeny nie niesie
 *         ciasteczka sesji (SameSite) — dostaje 401, zanim cokolwiek zbuduje mail;
 *       • kto ma ważną sesję i ręcznie podmieni nagłówek (curl), zepsuje link w mailu, który sam
 *         wysyła i widzi w podglądzie — nie w mailu, który dostaje ktoś inny bez jego wiedzy.
 *     NIGDY nie używać `resolveBaseUrl` w trasie publicznej ani w kodzie, który wysyła sam.
 */
import { appBaseUrl } from "./mail-config.js";

export { appBaseUrl };

/**
 * Konfiguracja → `Origin` (żądanie z przeglądarki) → `X-Forwarded-Host` (proxy) → `Host`.
 * Pusty string, gdy nic nie da się ustalić (szablon zostawi wtedy ścieżkę względną — podgląd).
 *
 * `X-Forwarded-Host` MUSI iść przed `Host`: w devie front woła /api przez proxy Vite
 * z `changeOrigin: true`, które przepisuje Host na `localhost:4001` i nie przesyła Origin.
 */
export function resolveBaseUrl(c: { req: { header(name: string): string | undefined } }): string {
  const configured = appBaseUrl();
  if (configured) return configured;

  const origin = (c.req.header("origin") || "").trim();
  if (/^https?:\/\/[^\s/]+$/i.test(origin.replace(/\/+$/, ""))) return origin.replace(/\/+$/, "");

  // Nagłówki proxy bywają listą („a, b”) — liczy się pierwszy wpis, czyli klient.
  const first = (name: string) => (c.req.header(name) || "").split(",")[0].trim();

  const host = first("x-forwarded-host") || (c.req.header("host") || "").trim();
  if (!host || !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return "";
  const proto = first("x-forwarded-proto").toLowerCase() === "https" ? "https" : "http";
  return `${proto}://${host}`;
}
