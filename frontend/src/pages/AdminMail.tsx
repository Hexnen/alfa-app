/**
 * Administracja → Poczta (przebudowa 2026-11-30, docs/POCZTA-POWIADOMIENIA-2026-11-30.md).
 *
 * Kolejność sekcji = kolejność konfiguracji:
 *   (stan)  pasek „Skrzynka · Ręczna wysyłka · Powiadomienia · Ostatni test” — jednym spojrzeniem,
 *   (1)     Skrzynka nadawcza (SMTP + nadawca + adres aplikacji) z „Sprawdź połączenie”, wiadomością
 *           testową i „Testowym zleceniem” (podgląd + wysyłka przykładowego powiadomienia, 3 warianty),
 *   (2)     Maile ze zleceń — wysyłka ręczna (włącznik, adresaci wariantu wewnętrznego, UDW),
 *   (3)     Powiadomienia o nowych zleceniach (włącznik, jeden adres, zakres, test),
 *   (4)     Inne skrzynki — odnośnik do poczty CMA (raporty kamer, podjazdy),
 *   (5)     Historia wysyłek.
 * Zapis jak w Administracja → Firma: szkic + jeden lepki pasek „Niezapisane zmiany · Zapisz”.
 *
 *   • HASŁO SMTP nigdy nie wraca z backendu (jest tylko `hasPassword`). Puste pole = „bez zmian”.
 *   • „Sprawdź połączenie”, wiadomość testowa i testowe powiadomienie używają ZAPISANYCH ustawień —
 *     przy niezapisanych zmianach w danej sekcji przyciski czekają na „Zapisz”.
 *   • Błędy SMTP po ludzku („Serwer odrzucił login lub hasło”), surowy tekst pod „Szczegóły”.
 *
 * Defensywnie: gdy backend nie ma jeszcze `/admin/mail/*`, strona pokazuje komunikat i blokuje zapis.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  BellRing,
  CheckCircle2,
  ClipboardList,
  Download,
  Eye,
  ExternalLink,
  Globe,
  Inbox,
  Loader2,
  Mail,
  PlugZap,
  RefreshCw,
  Save,
  Send,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ErrorBox, Field, SectionCard, Switch } from "@/components/admin-assistant/shared";
import { deepEq, errMsg, useFlash } from "@/components/admin-assistant/helpers";
import { MailLogTable } from "@/components/MailLogTable";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/auth/AuthProvider";
import { fmtDbDateTime as plDateTime } from "@/lib/dbTime";
import { useUnsavedChangesGuard } from "@/lib/useUnsavedChangesGuard";
import { tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  adminMailApi,
  isMissingEndpoint,
  mailErrorDetail,
  MAIL_FALLBACK_VALUES,
  type AdminMailSettings,
  type AdminMailSettingsUpdate,
  type MailLastCheck,
  type MailLogEntry,
  type MailSettingsField,
  type MailSettingsValues,
  type TestOrderPreview,
  type TestOrderVariant,
} from "@/lib/api";

/** Ile wpisów dziennika na stronę — tabela ma się mieścić bez przewijania okna. */
const LOG_PAGE_SIZE = 20;

/** Pola, które trafiają do szkicu (hasło idzie osobno — nie jest wartością). */
type EditableField = Exclude<MailSettingsField, "hasPassword">;
type Draft = { [K in EditableField]?: MailSettingsValues[K] };

/** Pola sekcji „Skrzynka nadawcza” — ich zmiana wstrzymuje test do zapisu. */
const SMTP_FIELDS: EditableField[] = ["smtpHost", "smtpPort", "smtpSecure", "smtpUser", "fromName", "fromAddress", "replyTo"];

/** Prosta walidacja adresu — ma łapać literówki, nie implementować RFC 5322. */
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Lista adresów po przecinku/średniku → te, które nie wyglądają na adres. */
function invalidAddresses(raw: string): string[] {
  return raw
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !EMAIL_RE.test(s));
}

/** Adres aplikacji: http(s) + sama domena (opcjonalnie port), bez ścieżki — jak walidacja backendu. */
const APP_URL_RE = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?\/?$/i;

/** Warianty testowego zlecenia (src/services/order-notify.ts → TEST_ORDER_VARIANTS). */
const TEST_ORDER_VARIANTS: { value: TestOrderVariant; label: string; sub: string }[] = [
  { value: "internal", label: "Zlecenie z biura", sub: "komplet danych i kwot" },
  { value: "public", label: "Zgłoszenie od klienta", sub: "z formularza, kwoty do ustalenia" },
  { value: "lead", label: "Zlecenie z szansy", sub: "wdrożenie i numer oferty" },
];

type CheckResult = { ok: boolean; message: string; detail: string | null };

/** Wynik testu: zielony / czerwony z „Szczegóły” (surowy tekst serwera). */
function ResultBox({ result, testid }: { result: CheckResult; testid: string }) {
  return (
    <div
      className={cn(
        "rounded-md border px-3 py-2 text-sm",
        result.ok
          ? "border-green-600/40 bg-green-600/10 text-green-800 dark:text-green-300"
          : "border-destructive/50 bg-destructive/10 text-destructive"
      )}
      role={result.ok ? "status" : "alert"}
      data-testid={testid}
      data-state={result.ok ? "ok" : "error"}
    >
      <div className="flex items-start gap-2">
        {result.ok ? (
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        ) : (
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 break-words">{result.message}</span>
      </div>
      {result.detail && (
        <details className="mt-1 pl-6 text-xs">
          <summary className="cursor-pointer select-none">Szczegóły</summary>
          <code className="mt-1 block whitespace-pre-wrap break-all rounded bg-background/60 px-2 py-1 text-foreground">
            {result.detail}
          </code>
        </details>
      )}
    </div>
  );
}

/** Kafelek paska stanu: kropka (zielona/szara/czerwona), etykieta, wartość, link do sekcji. */
function StatusItem({
  tone,
  label,
  value,
  href,
  testid,
}: {
  tone: "ok" | "off" | "bad";
  label: string;
  value: ReactNode;
  href: string;
  testid: string;
}) {
  return (
    <a
      href={href}
      className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50"
      data-testid={testid}
      data-state={tone}
    >
      <span
        className={cn(
          "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full",
          tone === "ok" ? "bg-green-500" : tone === "bad" ? "bg-red-500" : "bg-muted-foreground/40"
        )}
        aria-hidden
      />
      <span className="min-w-0">
        <span className="block text-xs text-muted-foreground">{label}</span>
        <span className="block break-words text-sm font-medium">{value}</span>
      </span>
    </a>
  );
}

/** Znaczek stanu w nagłówku sekcji. */
function OnOff({ on, onText = "Włączone", offText = "Wyłączone", testid }: { on: boolean; onText?: string; offText?: string; testid?: string }) {
  return (
    <Badge variant={on ? "success" : "outline"} className="h-5 px-2 text-[11px]" data-testid={testid}>
      {on ? onText : offText}
    </Badge>
  );
}

export function AdminMail() {
  const [settings, setSettings] = useState<AdminMailSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [draft, setDraft] = useState<Draft>({});
  /** Nowe hasło SMTP; pusty string = bez zmian. */
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, flash] = useFlash();

  const [importOpen, setImportOpen] = useState(false);
  const [importing, setImporting] = useState(false);

  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyResult, setVerifyResult] = useState<CheckResult | null>(null);

  const [testTo, setTestTo] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<CheckResult | null>(null);

  const { user } = useAuth();
  const [orderVariant, setOrderVariant] = useState<TestOrderVariant>("internal");
  const [orderTo, setOrderTo] = useState("");
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderResult, setOrderResult] = useState<CheckResult | null>(null);
  const [preview, setPreview] = useState<TestOrderPreview | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);

  const [notifyTestBusy, setNotifyTestBusy] = useState(false);
  const [notifyTestResult, setNotifyTestResult] = useState<CheckResult | null>(null);

  const [log, setLog] = useState<MailLogEntry[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logOffset, setLogOffset] = useState(0);
  const [logError, setLogError] = useState<string | null>(null);
  const [logLoading, setLogLoading] = useState(false);

  const load = useCallback(async () => {
    const s = await adminMailApi.settings();
    setSettings(s);
    setDraft({});
    setPassword("");
  }, []);

  /** Po teście: odśwież tylko stan (gotowość, ostatni test) — bez ruszania szkicu. */
  const refreshStatus = useCallback(() => {
    adminMailApi
      .settings()
      .then((s) =>
        setSettings((prev) =>
          prev ? { ...prev, smtp: s.smtp, sending: s.sending, lastCheck: s.lastCheck, appBaseUrl: s.appBaseUrl } : s
        )
      )
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    load().catch((e) => {
      if (isMissingEndpoint(e)) {
        setUnavailable(true);
        // Panel działa „na sucho": pokazujemy wartości domyślne, zapis zablokowany.
        setSettings({ values: { ...MAIL_FALLBACK_VALUES } });
      } else {
        setLoadError(errMsg(e, "Nie udało się wczytać ustawień poczty"));
      }
    });
  }, [load]);

  const loadLog = useCallback((offset: number) => {
    setLogLoading(true);
    adminMailApi
      .log({ limit: LOG_PAGE_SIZE, offset })
      .then((res) => {
        setLog(res.items);
        setLogTotal(res.total);
        setLogError(null);
      })
      .catch((e) => {
        setLog([]);
        setLogTotal(0);
        setLogError(
          isMissingEndpoint(e)
            ? "Dziennik wysyłek pojawi się, gdy backend udostępni /api/admin/mail/log."
            : errMsg(e, "Nie udało się wczytać historii wysyłek")
        );
      })
      .finally(() => setLogLoading(false));
  }, []);

  useEffect(() => {
    loadLog(logOffset);
  }, [loadLog, logOffset]);

  const reloadLog = () => {
    if (logOffset === 0) loadLog(0);
    else setLogOffset(0);
  };

  const values: MailSettingsValues = useMemo(
    () => ({ ...MAIL_FALLBACK_VALUES, ...(settings?.values ?? {}) }),
    [settings]
  );

  const val = <K extends EditableField>(k: K): MailSettingsValues[K] =>
    (k in draft ? draft[k] : values[k]) as MailSettingsValues[K];
  /** M9: serwer z wartości domyślnej backendu — pole puste z podpowiedzią, a nie „wypełnione”. */
  const hostIsDefault = settings?.sources?.smtpHost === "default";
  /** Co człowiek wpisał w pole serwera, gdy w bazie nic nie ma (pokazujemy to, a nie wartość domyślną). */
  const [hostLocal, setHostLocal] = useState("");
  useEffect(() => setHostLocal(""), [settings?.sources?.smtpHost]);
  const setField = <K extends EditableField>(k: K, v: MailSettingsValues[K]) =>
    setDraft((d) => {
      const next = { ...d };
      // Wyczyszczone pole serwera przy wartości domyślnej = „bez zmian”, nie „zapisz pusty serwer”.
      if (deepEq(values[k], v) || (k === "smtpHost" && hostIsDefault && v === "")) delete next[k];
      else (next as Record<K, MailSettingsValues[K]>)[k] = v;
      return next;
    });
  const isDirty = (k: EditableField) => k in draft;
  /** Źródło pokazujemy tylko, gdy wartość przyszła z env serwera — „domyślne” przy każdym polu to szum. */
  const source = (k: MailSettingsField) => (settings?.sources?.[k] === "env" ? "env" : undefined);
  /** Podpowiedź z backendu ma pierwszeństwo przed tą wpisaną w kodzie. */
  const help = (k: MailSettingsField, fallback?: string) => settings?.meta?.[k]?.help ?? fallback;

  const dirtyCount = Object.keys(draft).length + (password ? 1 : 0);
  const smtpDirty = !!password || SMTP_FIELDS.some((k) => k in draft);
  const notifyDirty = isDirty("orderNotifyTo");

  // Ostrzeżenie przy wyjściu z niezapisanymi zmianami: zamknięcie karty ORAZ odnośniki w aplikacji (M8).
  useUnsavedChangesGuard(dirtyCount > 0, "Masz niezapisane zmiany ustawień poczty. Wyjść bez zapisywania?");

  const badEmail = (v: string) => (v.trim() && !EMAIL_RE.test(v.trim()) ? "To nie wygląda na adres e-mail." : undefined);
  const fromError = badEmail(val("fromAddress"));
  const replyError = badEmail(val("replyTo"));
  const notifyToError =
    badEmail(val("orderNotifyTo")) ??
    (val("orderNotifyEnabled") && !val("orderNotifyTo").trim() ? "Podaj adres, na który mają przychodzić powiadomienia." : undefined);
  const internalBad = invalidAddresses(val("orderInternalTo"));
  const bccBad = invalidAddresses(val("orderClientBcc"));
  const appUrlError =
    val("appUrl").trim() && !APP_URL_RE.test(val("appUrl").trim())
      ? "Wpisz sam adres, np. https://crm.firma.pl (http/https, bez ścieżki)."
      : undefined;
  /**
   * Retest runda 3 (S7): adres zapisywalny, ale podejrzany — `http://`, IP albo `localhost` (np. „Użyj tego adresu”
   * kliknięte z dev/Tailscale). Bez blokady (dev tego potrzebuje), tylko ostrzeżenie przy polu.
   */
  const appUrlWarning = (() => {
    const v = val("appUrl").trim();
    if (!v || appUrlError) return null;
    let u: URL;
    try {
      u = new URL(v);
    } catch {
      return null;
    }
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const ipOrLocal = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":") || host === "localhost" || !host.includes(".");
    if (ipOrLocal)
      return "To adres IP albo „localhost” — biuro nie otworzy takiego linku z maila poza tym komputerem/siecią. Wpisz adres z nazwą domeny, np. https://crm.firma.pl.";
    if (u.protocol !== "https:")
      return "Adres bez https:// — linki w mailach otworzą się bez szyfrowania. Jeśli aplikacja działa pod https, wpisz https://.";
    return null;
  })();
  const hasFieldErrors =
    !!fromError || !!replyError || !!notifyToError || !!appUrlError || internalBad.length > 0 || bccBad.length > 0;

  const save = async () => {
    if (dirtyCount === 0 || unavailable || hasFieldErrors) return;
    setSaving(true);
    setError(null);
    try {
      const body: AdminMailSettingsUpdate = { ...draft };
      // Hasło leci TYLKO, gdy wpisane — puste pole nie kasuje zapisanego.
      if (password) body.smtpPassword = password;
      const s = await adminMailApi.updateSettings(body);
      setSettings(s);
      setDraft({});
      setPassword("");
      flash("Ustawienia poczty zapisane.");
    } catch (e) {
      setError(errMsg(e, "Nie udało się zapisać ustawień poczty"));
    } finally {
      setSaving(false);
    }
  };

  const runImportCma = async () => {
    setImporting(true);
    setError(null);
    try {
      const s = await adminMailApi.importCma();
      setSettings(s);
      setDraft({});
      setPassword("");
      flash("Skopiowano konfigurację SMTP z ustawień CMA.");
    } catch (e) {
      setError(
        isMissingEndpoint(e)
          ? "Import z CMA niedostępny w tej wersji backendu."
          : errMsg(e, "Nie udało się pobrać ustawień z CMA")
      );
    } finally {
      setImporting(false);
      setImportOpen(false);
    }
  };

  const failure = (e: unknown, fallback: string): CheckResult => ({
    ok: false,
    message: isMissingEndpoint(e)
      ? "Ta funkcja nie jest dostępna w tej wersji backendu."
      : (e as { rawMessage?: string }).rawMessage ?? errMsg(e, fallback),
    detail: mailErrorDetail(e),
  });

  const runVerify = async () => {
    setVerifyBusy(true);
    setVerifyResult(null);
    try {
      const res = await adminMailApi.verifySmtp();
      setVerifyResult({ ok: true, message: res.message, detail: null });
    } catch (e) {
      setVerifyResult(failure(e, "Nie udało się połączyć z serwerem"));
    } finally {
      setVerifyBusy(false);
      refreshStatus();
    }
  };

  const runTest = async () => {
    const to = testTo.trim();
    if (to && !EMAIL_RE.test(to)) {
      setTestResult({ ok: false, message: "Podaj poprawny adres albo zostaw pole puste (mail pójdzie na adres nadawcy).", detail: null });
      return;
    }
    setTestBusy(true);
    setTestResult(null);
    try {
      const res = await adminMailApi.testSmtp(to || undefined);
      setTestResult({
        ok: true,
        message: `Wiadomość wysłana${to ? ` na ${to}` : " na adres nadawcy"}${res.messageId ? ` (ID: ${res.messageId})` : ""}. Sprawdź skrzynkę.`,
        detail: null,
      });
    } catch (e) {
      setTestResult(failure(e, "Nie udało się wysłać wiadomości testowej"));
    } finally {
      // Nieudana próba też zostawia wpis w dzienniku — historia ma go pokazać.
      reloadLog();
      refreshStatus();
      setTestBusy(false);
    }
  };

  const orderToTrim = orderTo.trim();
  const runOrderPreview = async () => {
    setPreviewBusy(true);
    try {
      const p = await adminMailApi.testOrderPreview(orderVariant);
      setPreview(p);
      setPreviewOpen(true);
    } catch (e) {
      setOrderResult(failure(e, "Nie udało się przygotować podglądu"));
    } finally {
      setPreviewBusy(false);
    }
  };

  const runOrderSend = async () => {
    if (orderToTrim && !EMAIL_RE.test(orderToTrim)) {
      setOrderResult({ ok: false, message: "Podaj jeden poprawny adres albo zostaw pole puste.", detail: null });
      return;
    }
    setOrderBusy(true);
    setOrderResult(null);
    try {
      const res = await adminMailApi.testOrderSend(orderVariant, orderToTrim || undefined);
      setOrderResult({ ok: true, message: `${res.message} Sprawdź skrzynkę.`, detail: null });
    } catch (e) {
      setOrderResult(failure(e, "Nie udało się wysłać testowego zlecenia"));
    } finally {
      reloadLog();
      refreshStatus();
      setOrderBusy(false);
    }
  };

  const runNotifyTest = async () => {
    setNotifyTestBusy(true);
    setNotifyTestResult(null);
    try {
      const res = await adminMailApi.testNotify();
      setNotifyTestResult({ ok: true, message: `${res.message} Sprawdź skrzynkę.`, detail: null });
    } catch (e) {
      setNotifyTestResult(failure(e, "Nie udało się wysłać testowego powiadomienia"));
    } finally {
      reloadLog();
      refreshStatus();
      setNotifyTestBusy(false);
    }
  };

  if (loadError) {
    return (
      <div className="space-y-3">
        <ErrorBox>{loadError}</ErrorBox>
        <Button
          variant="outline"
          onClick={() =>
            load()
              .then(() => setLoadError(null))
              .catch((e) => setLoadError(errMsg(e, "Błąd")))
          }
        >
          <RefreshCw className="mr-1 h-4 w-4" /> Spróbuj ponownie
        </Button>
      </div>
    );
  }
  if (!settings) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Wczytywanie ustawień…
      </div>
    );
  }

  // Stan ZAPISANY (pasek na górze opisuje to, co działa teraz, nie szkic).
  const smtpReady = settings.smtp?.ready ?? false;
  const smtpReason = settings.smtp?.reason;
  const savedSender = (values.fromAddress || values.smtpUser || "").trim();
  const lastCheck: MailLastCheck | null = settings.lastCheck ?? null;
  const sendEnabled = val("sendEnabled");
  const notifyEnabled = val("orderNotifyEnabled");
  const logPage = Math.floor(logOffset / LOG_PAGE_SIZE) + 1;
  const logPages = Math.max(1, Math.ceil(logTotal / LOG_PAGE_SIZE));
  const savedNotifyTo = values.orderNotifyTo.trim();
  /** Adres, z którego backend składa linki w powiadomieniach (zapisany albo z env). */
  const savedAppUrl = (settings.appBaseUrl ?? values.appUrl ?? "").trim();
  /** Domyślny adresat testowego zlecenia: adres powiadomień, a bez niego — konto admina. */
  const adminEmail = (user?.email ?? "").trim();
  const orderDefaultTo = savedNotifyTo || (EMAIL_RE.test(adminEmail) ? adminEmail : "");
  const browserOrigin = typeof window !== "undefined" ? window.location.origin : "";

  const lastCheckKind = (k: MailLastCheck["kind"]) =>
    k === "verify"
      ? "sprawdzenie połączenia"
      : k === "test"
        ? "wiadomość testowa"
        : k === "order-test"
          ? "testowe zlecenie"
          : "testowe powiadomienie";

  return (
    <div className="space-y-3 pb-24">
      {unavailable && (
        <div
          className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
          role="status"
          data-testid="mail-unavailable"
        >
          Backend nie udostępnia jeszcze <code className="rounded bg-muted px-1">/api/admin/mail/settings</code> —
          poniżej wartości domyślne, zapis jest zablokowany.
        </div>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
      {notice && (
        <div
          className="rounded-md border border-green-600/40 bg-green-600/10 px-3 py-2 text-sm text-green-700 dark:text-green-400"
          role="status"
          data-testid="mail-notice"
        >
          {notice}
        </div>
      )}

      {/* STAN — jednym spojrzeniem; każdy kafelek prowadzi do swojej sekcji. */}
      <div className="rounded-xl border bg-card p-3 shadow-sm" data-testid="mail-status">
        <div className="px-2 pb-1 text-sm text-muted-foreground">
          Poczta wychodząca aplikacji: maile ze zleceń i powiadomienia o nowych zleceniach. Skonfiguruj po kolei sekcje 1 → 3.
        </div>
        <div className="grid gap-1 sm:grid-cols-2 xl:grid-cols-4">
          <StatusItem
            testid="mail-status-smtp"
            href="#smtp"
            tone={smtpReady ? "ok" : "bad"}
            label="Skrzynka nadawcza"
            value={smtpReady ? `${savedSender} · ${values.smtpHost}:${values.smtpPort}` : `Nieskonfigurowana — ${smtpReason ?? "uzupełnij sekcję 1"}`}
          />
          <StatusItem
            testid="mail-status-send"
            href="#zlecenia"
            tone={values.sendEnabled ? (smtpReady ? "ok" : "bad") : "off"}
            label="Ręczna wysyłka maili"
            value={values.sendEnabled ? (smtpReady ? "Włączona" : "Włączona, ale skrzynka nie działa") : "Wyłączona (tylko podgląd)"}
          />
          <StatusItem
            testid="mail-status-notify"
            href="#powiadomienia"
            tone={values.orderNotifyEnabled ? (smtpReady ? "ok" : "bad") : "off"}
            label="Powiadomienia o nowych zleceniach"
            value={
              values.orderNotifyEnabled
                ? `${savedNotifyTo}${values.orderNotifyScope === "public" ? " (tylko od klientów)" : ""}${smtpReady ? "" : " — skrzynka nie działa"}`
                : "Wyłączone"
            }
          />
          <StatusItem
            testid="mail-status-check"
            href="#test"
            tone={!lastCheck || lastCheck.stale ? "off" : lastCheck.ok ? "ok" : "bad"}
            label="Ostatni test"
            value={
              !lastCheck ? (
                "Jeszcze nie sprawdzano"
              ) : lastCheck.stale ? (
                <span data-testid="mail-status-check-stale">
                  Nie testowano po zmianie skrzynki — sprawdź połączenie
                  <span className="block text-xs font-normal text-muted-foreground">
                    poprzednio: {lastCheck.ok ? "OK" : "błąd"} · {plDateTime(lastCheck.at)}
                  </span>
                </span>
              ) : (
                `${lastCheck.ok ? "OK" : "Błąd"} · ${plDateTime(lastCheck.at)} (${lastCheckKind(lastCheck.kind)})`
              )
            }
          />
        </div>
        {!savedAppUrl && !unavailable && (
          <a
            href="#app-url"
            className="mx-2 mt-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
            data-testid="mail-status-appurl"
          >
            <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>
              <strong>Ustaw adres aplikacji, żeby maile miały linki.</strong> Bez niego powiadomienia wychodzą bez
              przycisku „Otwórz zlecenie” i bez logo — tylko z numerem zlecenia.
            </span>
          </a>
        )}
      </div>

      {/* (1) SKRZYNKA NADAWCZA */}
      <SectionCard
        id="smtp"
        title="1. Skrzynka nadawcza (SMTP)"
        description="Konto pocztowe, z którego aplikacja wysyła wszystkie maile — ręczne ze zleceń i powiadomienia. Dane dostaniesz od dostawcy poczty (np. Zenbox)."
      >
        <div className="flex flex-wrap items-center gap-2">
          <OnOff on={smtpReady} onText="Gotowa" offText="Nieskonfigurowana" testid="mail-smtp-state" />
          {!smtpReady && smtpReason && <span className="text-xs text-muted-foreground">{smtpReason}.</span>}
        </div>

        <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Field
            id="mail-smtp-host"
            label="Serwer"
            source={source("smtpHost")}
            dirty={isDirty("smtpHost")}
            description={help("smtpHost", "Adres serwera poczty wychodzącej, np. smtp.firma.pl.")}
          >
            <Input
              id="mail-smtp-host"
              data-testid="mail-smtp-host"
              value={hostIsDefault ? hostLocal : val("smtpHost")}
              placeholder={hostIsDefault ? `np. ${values.smtpHost || "smtp.firma.pl"} (domyślny)` : "np. smtp.firma.pl"}
              onChange={(e) => {
                if (hostIsDefault) setHostLocal(e.target.value);
                setField("smtpHost", e.target.value);
              }}
            />
          </Field>
          <Field
            id="mail-smtp-port"
            label="Port"
            source={source("smtpPort")}
            dirty={isDirty("smtpPort")}
            description={help("smtpPort", "465 przy SSL/TLS, 587 przy STARTTLS.")}
          >
            <Input
              id="mail-smtp-port"
              data-testid="mail-smtp-port"
              type="number"
              inputMode="numeric"
              className="tabular-nums"
              value={val("smtpPort")}
              onChange={(e) =>
                setField("smtpPort", e.target.value === "" ? 0 : parseInt(e.target.value, 10) || 0)
              }
            />
          </Field>
        </div>

        <Field
          id="mail-smtp-secure"
          label="Szyfrowanie SSL/TLS"
          source={source("smtpSecure")}
          dirty={isDirty("smtpSecure")}
          inline
          description={help(
            "smtpSecure",
            "Włączone: połączenie szyfrowane od pierwszego bajtu (zwykle port 465). Wyłączone: STARTTLS (port 587)."
          )}
        >
          <Switch
            id="mail-smtp-secure"
            checked={val("smtpSecure")}
            onChange={(v) => setField("smtpSecure", v)}
            label="Szyfrowanie SSL/TLS"
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="mail-smtp-user"
            label="Login"
            source={source("smtpUser")}
            dirty={isDirty("smtpUser")}
            description={help("smtpUser", "Zwykle pełny adres skrzynki.")}
          >
            <Input
              id="mail-smtp-user"
              data-testid="mail-smtp-user"
              autoComplete="off"
              value={val("smtpUser")}
              placeholder="np. biuro@firma.pl"
              onChange={(e) => setField("smtpUser", e.target.value)}
            />
          </Field>
          <Field
            id="mail-smtp-password"
            label="Hasło"
            dirty={!!password}
            description={
              password
                ? "Zostanie zapisane po kliknięciu „Zapisz”."
                : values.hasPassword
                  ? "Hasło jest zapisane — zostaw puste, żeby go nie zmieniać. Nie wyświetlamy go nigdy."
                  : "Hasło nie jest jeszcze zapisane."
            }
          >
            <Input
              id="mail-smtp-password"
              data-testid="mail-smtp-password"
              type="password"
              autoComplete="new-password"
              value={password}
              placeholder={values.hasPassword ? "•••••••• (bez zmian)" : "wpisz hasło"}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
        </div>

        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="mail-import-cma"
            disabled={importing || unavailable}
            onClick={() => setImportOpen(true)}
            {...tip("Przepisze serwer, port, szyfrowanie, login i hasło z CMA → Ustawienia")}
          >
            {importing ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Download className="mr-1 h-4 w-4" aria-hidden />
            )}
            Skopiuj dane z poczty CMA
          </Button>
          <p className="mt-1 text-xs text-muted-foreground">
            Gdy to ta sama skrzynka co w CMA — jednorazowo, potem obie konfiguracje żyją osobno.
          </p>
        </div>

        <div className="space-y-4 border-t pt-4">
          <div>
            <h3 className="text-sm font-semibold">Nadawca</h3>
            <p className="text-xs text-muted-foreground">Co odbiorca zobaczy w polu „Od” i dokąd trafi jego odpowiedź.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="mail-from-name"
              label="Nazwa nadawcy"
              source={source("fromName")}
              dirty={isDirty("fromName")}
              description={help("fromName", "Np. „ALFA GROUP — Zlecenia”.")}
            >
              <Input
                id="mail-from-name"
                data-testid="mail-from-name"
                value={val("fromName")}
                placeholder="np. ALFA GROUP"
                onChange={(e) => setField("fromName", e.target.value)}
              />
            </Field>
            <Field
              id="mail-from-address"
              label="Adres nadawcy"
              source={source("fromAddress")}
              dirty={isDirty("fromAddress")}
              error={fromError}
              description={help("fromAddress", "Musi należeć do skrzynki SMTP — inaczej serwer odrzuci wysyłkę.")}
            >
              <Input
                id="mail-from-address"
                data-testid="mail-from-address"
                value={val("fromAddress")}
                placeholder="np. zlecenia@firma.pl"
                aria-invalid={!!fromError}
                className={fromError ? "border-destructive" : undefined}
                onChange={(e) => setField("fromAddress", e.target.value)}
              />
            </Field>
          </div>
          <Field
            id="mail-reply-to"
            label="Adres do odpowiedzi (reply-to)"
            source={source("replyTo")}
            dirty={isDirty("replyTo")}
            error={replyError}
            description={help("replyTo", "Puste = odpowiedzi wracają na adres nadawcy.")}
          >
            <Input
              id="mail-reply-to"
              data-testid="mail-reply-to"
              className={cn("sm:max-w-md", replyError && "border-destructive")}
              value={val("replyTo")}
              placeholder="np. biuro@firma.pl"
              aria-invalid={!!replyError}
              onChange={(e) => setField("replyTo", e.target.value)}
            />
          </Field>
        </div>

        {/* Adres aplikacji — jedyne źródło linków i logo w mailach wysyłanych automatycznie (M1). */}
        <div className="space-y-3 border-t pt-4" id="app-url">
          <div>
            <h3 className="text-sm font-semibold">Linki w mailach</h3>
            <p className="text-xs text-muted-foreground">
              Powiadomienia mają przycisk „Otwórz zlecenie w CRM” i logo. Adres bierzemy tylko stąd — nigdy z żądania,
              które utworzyło zlecenie (formularz na stronie wypełnia każdy).
            </p>
          </div>
          <Field
            id="mail-app-url"
            label="Adres aplikacji"
            source={source("appUrl")}
            dirty={isDirty("appUrl")}
            error={appUrlError}
            description={
              help(
                "appUrl",
                "Adres, pod którym pracownicy otwierają aplikację, np. https://crm.firma.pl. Puste = maile bez linków."
              )
            }
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input
                id="mail-app-url"
                data-testid="mail-app-url"
                className={cn("sm:max-w-md", appUrlError && "border-destructive")}
                value={val("appUrl")}
                placeholder="np. https://crm.firma.pl"
                aria-invalid={!!appUrlError}
                onChange={(e) => setField("appUrl", e.target.value)}
              />
              {browserOrigin && val("appUrl").trim().replace(/\/+$/, "") !== browserOrigin && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0 self-start sm:self-auto"
                  data-testid="mail-app-url-use-current"
                  onClick={() => setField("appUrl", browserOrigin)}
                  {...tip(`Wpisze adres, pod którym masz teraz otwartą aplikację: ${browserOrigin}`)}
                >
                  <Globe className="mr-1 h-4 w-4" aria-hidden /> Użyj tego adresu
                </Button>
              )}
            </div>
            {appUrlWarning && (
              <p className="text-xs text-amber-700 dark:text-amber-400" role="note" data-testid="mail-app-url-warning">
                {appUrlWarning}
              </p>
            )}
            {browserOrigin && val("appUrl").trim().replace(/\/+$/, "") !== browserOrigin && (
              <p className="text-xs text-muted-foreground">
                Teraz masz otwarte: <span className="break-all font-mono">{browserOrigin}</span>
              </p>
            )}
          </Field>
        </div>

        {/* Sprawdzenie — po zapisie, na zapisanych ustawieniach. */}
        <div className="space-y-3 border-t pt-4" id="test">
          <div>
            <h3 className="text-sm font-semibold">Sprawdź, czy działa</h3>
            <p className="text-xs text-muted-foreground">
              „Sprawdź połączenie” loguje się do serwera i niczego nie wysyła. Wiadomość testowa przychodzi naprawdę.
            </p>
          </div>
          {smtpDirty && (
            <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="mail-test-dirty">
              Masz niezapisane zmiany skrzynki — zapisz je, żeby sprawdzić nowe ustawienia.
            </p>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <Button
              type="button"
              variant="outline"
              data-testid="mail-verify-run"
              disabled={verifyBusy || unavailable || smtpDirty}
              onClick={() => void runVerify()}
            >
              {verifyBusy ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <PlugZap className="mr-1 h-4 w-4" aria-hidden />
              )}
              Sprawdź połączenie
            </Button>
          </div>
          {verifyResult && <ResultBox result={verifyResult} testid="mail-verify-result" />}

          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full space-y-1.5 sm:w-72">
              <Label htmlFor="mail-test-to" className="text-sm font-medium">
                Wiadomość testowa na adres
              </Label>
              <Input
                id="mail-test-to"
                data-testid="mail-test-to"
                value={testTo}
                placeholder="puste = adres nadawcy"
                onChange={(e) => setTestTo(e.target.value)}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              data-testid="mail-test-run"
              disabled={testBusy || unavailable || smtpDirty}
              onClick={() => void runTest()}
            >
              {testBusy ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <Send className="mr-1 h-4 w-4" aria-hidden />
              )}
              Wyślij wiadomość testową
            </Button>
          </div>
          {testResult && <ResultBox result={testResult} testid="mail-test-result" />}

          {/* TESTOWE ZLECENIE — ten sam mail co prawdziwe powiadomienie, na przykładowym zleceniu. */}
          <div className="space-y-3 rounded-md border bg-muted/20 p-3" data-testid="mail-test-order">
            <div className="flex items-start gap-2">
              <ClipboardList className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" aria-hidden />
              <div className="min-w-0">
                <h4 className="text-sm font-semibold">Testowe zlecenie</h4>
                <p className="text-xs text-muted-foreground">
                  Przykładowe zlecenie (dane fikcyjne, w CRM nic nie powstaje) wysłane dokładnie tak, jak prawdziwe
                  powiadomienie — temat z „[TEST]”. Działa niezależnie od włączników w sekcjach 2 i 3.
                </p>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Wariant testowego zlecenia">
              {TEST_ORDER_VARIANTS.map((v) => (
                <label
                  key={v.value}
                  className={cn(
                    "flex cursor-pointer items-start gap-2 rounded-md border bg-background px-3 py-2",
                    orderVariant === v.value ? "border-primary bg-primary/5" : "hover:bg-accent/40"
                  )}
                >
                  <input
                    type="radio"
                    name="mail-test-order-variant"
                    value={v.value}
                    className="mt-1"
                    data-testid={`mail-test-order-variant-${v.value}`}
                    checked={orderVariant === v.value}
                    onChange={() => setOrderVariant(v.value)}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm">{v.label}</span>
                    <span className="block text-xs text-muted-foreground">{v.sub}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-full space-y-1.5 sm:w-72">
                <Label htmlFor="mail-test-order-to" className="text-sm font-medium">
                  Wyślij na adres
                </Label>
                <Input
                  id="mail-test-order-to"
                  data-testid="mail-test-order-to"
                  value={orderTo}
                  placeholder={orderDefaultTo ? `puste = ${orderDefaultTo}` : "wpisz adres"}
                  onChange={(e) => setOrderTo(e.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                data-testid="mail-test-order-preview"
                disabled={previewBusy || unavailable}
                onClick={() => void runOrderPreview()}
              >
                {previewBusy ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Eye className="mr-1 h-4 w-4" aria-hidden />
                )}
                Pokaż podgląd
              </Button>
              <Button
                type="button"
                data-testid="mail-test-order-send"
                disabled={orderBusy || unavailable || smtpDirty || !smtpReady || (!orderToTrim && !orderDefaultTo)}
                onClick={() => void runOrderSend()}
                {...(!smtpReady
                  ? tip("Najpierw skonfiguruj i zapisz skrzynkę nadawczą (wyżej)")
                  : smtpDirty
                    ? tip("Zapisz zmiany skrzynki, żeby wysłać")
                    : {})}
              >
                {orderBusy ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Send className="mr-1 h-4 w-4" aria-hidden />
                )}
                Wyślij testowe zlecenie
              </Button>
            </div>
            {!smtpReady && (
              <p className="text-xs text-muted-foreground" data-testid="mail-test-order-disabled">
                Wysyłka czeka na skonfigurowaną skrzynkę ({smtpReason ?? "uzupełnij pola wyżej"}). Podgląd działa już teraz.
              </p>
            )}
            {!savedAppUrl && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Bez adresu aplikacji mail wyjdzie bez linków i bez logo — tak samo jak prawdziwe powiadomienia.
              </p>
            )}
            {orderResult && <ResultBox result={orderResult} testid="mail-test-order-result" />}
          </div>
        </div>
      </SectionCard>

      {/* (2) MAILE ZE ZLECEŃ — RĘCZNIE */}
      <SectionCard
        id="zlecenia"
        title="2. Maile ze zleceń — wysyłka ręczna"
        description="Przycisk „Wyślij” w oknie „Podgląd maila” na karcie zlecenia (i w Grupach interwencyjnych). Wysyła zawsze człowiek — aplikacja sama nic tu nie wysyła."
      >
        <Field
          id="mail-send-enabled"
          label="Ręczna wysyłka maili"
          source={source("sendEnabled")}
          dirty={isDirty("sendEnabled")}
          inline
          description="Wyłączona: podgląd i kopiowanie do Outlooka działają, przycisk „Wyślij” jest nieaktywny."
        >
          <div className="flex shrink-0 items-center gap-2">
            <OnOff on={sendEnabled} testid="mail-send-state" />
            <Switch
              id="mail-send-enabled"
              checked={sendEnabled}
              onChange={(v) => setField("sendEnabled", v)}
              label="Ręczna wysyłka maili"
            />
          </div>
        </Field>
        {!sendEnabled && (
          <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="mail-send-disabled-warning">
            Wysyłka jest wyłączona — w oknie podglądu maila zlecenia przycisk „Wyślij” pozostanie nieaktywny.
          </p>
        )}
        {sendEnabled && !smtpReady && (
          <p className="text-xs text-destructive" data-testid="mail-send-smtp-warning">
            Skrzynka nadawcza nie jest gotowa ({smtpReason ?? "uzupełnij sekcję 1"}) — „Wyślij” zakończy się błędem.
          </p>
        )}

        <Field
          id="mail-order-internal-to"
          label="Odbiorcy wariantu „Wewnętrzny”"
          source={source("orderInternalTo")}
          dirty={isDirty("orderInternalTo")}
          error={internalBad.length ? `Niepoprawne adresy: ${internalBad.join(", ")}` : undefined}
          description="Podpowiadani w oknie podglądu przy wariancie dla zespołu. Kilka adresów rozdziel przecinkiem."
        >
          <Input
            id="mail-order-internal-to"
            data-testid="mail-order-internal-to"
            value={val("orderInternalTo")}
            placeholder="np. technicy@firma.pl, kierownik@firma.pl"
            aria-invalid={internalBad.length > 0}
            onChange={(e) => setField("orderInternalTo", e.target.value)}
          />
        </Field>

        <Field
          id="mail-order-client-bcc"
          label="Ukryta kopia maila do klienta (UDW)"
          source={source("orderClientBcc")}
          dirty={isDirty("orderClientBcc")}
          error={bccBad.length ? `Niepoprawne adresy: ${bccBad.join(", ")}` : undefined}
          description={help("orderClientBcc", "Kilka adresów po przecinku. Np. archiwum sekretariatu.")}
        >
          <Input
            id="mail-order-client-bcc"
            data-testid="mail-order-client-bcc"
            value={val("orderClientBcc")}
            placeholder="np. archiwum@firma.pl"
            aria-invalid={bccBad.length > 0}
            onChange={(e) => setField("orderClientBcc", e.target.value)}
          />
        </Field>
      </SectionCard>

      {/* (3) POWIADOMIENIA O NOWYCH ZLECENIACH */}
      <SectionCard
        id="powiadomienia"
        title="3. Powiadomienia o nowych zleceniach"
        description="Po każdym nowym zleceniu aplikacja sama wysyła jeden mail na wskazany adres — z danymi zlecenia i linkiem do karty (link wymaga adresu aplikacji z sekcji 1). Do klienta nic nie wychodzi."
      >
        <Field
          id="mail-notify-enabled"
          label="Powiadamiaj o nowych zleceniach"
          source={source("orderNotifyEnabled")}
          dirty={isDirty("orderNotifyEnabled")}
          inline
          description="Działa niezależnie od ręcznej wysyłki (sekcja 2), ale potrzebuje działającej skrzynki nadawczej (sekcja 1)."
        >
          <div className="flex shrink-0 items-center gap-2">
            <OnOff on={notifyEnabled} testid="mail-notify-state" />
            <Switch
              id="mail-notify-enabled"
              checked={notifyEnabled}
              onChange={(v) => setField("orderNotifyEnabled", v)}
              label="Powiadamiaj o nowych zleceniach"
            />
          </div>
        </Field>
        {!smtpReady && (
          <div
            className={cn(
              "rounded-md border px-3 py-2 text-xs",
              notifyEnabled ? "border-destructive/50 bg-destructive/10 text-destructive" : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
            )}
            data-testid="mail-notify-smtp-warning"
            role={notifyEnabled ? "alert" : undefined}
          >
            Skrzynka nadawcza nie jest skonfigurowana ({smtpReason ?? "uzupełnij sekcję 1"}) —{" "}
            {notifyEnabled ? "powiadomienia NIE wyjdą" : "powiadomienia nie wyjdą po włączeniu"}, dopóki jej nie ustawisz.{" "}
            <a href="#smtp" className="font-medium underline underline-offset-2">
              Przejdź do sekcji 1
            </a>
          </div>
        )}

        <Field
          id="mail-notify-to"
          label="Adres powiadomień"
          source={source("orderNotifyTo")}
          dirty={isDirty("orderNotifyTo")}
          error={notifyToError}
          description="Jedna skrzynka, np. wspólna skrzynka biura."
        >
          <Input
            id="mail-notify-to"
            data-testid="mail-notify-to"
            className={cn("sm:max-w-md", notifyToError && "border-destructive")}
            value={val("orderNotifyTo")}
            placeholder="np. zlecenia@firma.pl"
            aria-invalid={!!notifyToError}
            onChange={(e) => setField("orderNotifyTo", e.target.value)}
          />
        </Field>

        <fieldset className="space-y-2">
          <legend className="flex items-center gap-2 text-sm font-medium">
            Które zlecenia
            {isDirty("orderNotifyScope") && (
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                zmienione
              </Badge>
            )}
          </legend>
          {(
            [
              ["all", "Wszystkie nowe zlecenia", "Z formularza w biurze, ze strony, z wygranej szansy i z zaakceptowanej oferty."],
              ["public", "Tylko zgłoszenia od klientów", "Wyłącznie zlecenia z formularza na stronie (/formularz/zlecenie)."],
            ] as const
          ).map(([v, label, sub]) => (
            <label
              key={v}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2",
                val("orderNotifyScope") === v ? "border-primary bg-primary/5" : "hover:bg-accent/40"
              )}
            >
              <input
                type="radio"
                name="mail-notify-scope"
                value={v}
                data-testid={`mail-notify-scope-${v}`}
                className="mt-1"
                checked={val("orderNotifyScope") === v}
                onChange={() => setField("orderNotifyScope", v)}
              />
              <span>
                <span className="block text-sm">{label}</span>
                <span className="block text-xs text-muted-foreground">{sub}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <p className="text-xs text-muted-foreground">
          Temat mówi, skąd zlecenie: „Zgłoszenie od klienta …”, „Nowe zlecenie z szansy …” albo „Nowe zlecenie …”. Wynik
          wysyłki widać na karcie zlecenia — przy błędzie jest tam przycisk „Ponów”.
        </p>

        <div className="space-y-3 border-t pt-4">
          {notifyDirty && (
            <p className="text-xs text-amber-700 dark:text-amber-400">Zapisz adres, żeby wysłać na niego test.</p>
          )}
          <Button
            type="button"
            variant="outline"
            data-testid="mail-notify-test"
            disabled={notifyTestBusy || unavailable || notifyDirty || smtpDirty || !savedNotifyTo}
            onClick={() => void runNotifyTest()}
            {...(!savedNotifyTo ? tip("Najpierw wpisz i zapisz adres powiadomień") : {})}
          >
            {notifyTestBusy ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <BellRing className="mr-1 h-4 w-4" aria-hidden />
            )}
            Wyślij testowe powiadomienie
          </Button>
          <p className="text-xs text-muted-foreground">
            Skrót: „Testowe zlecenie” z sekcji 1 w wariancie „Zlecenie z biura”, na zapisany adres powiadomień.{" "}
            <a href="#test" className="underline underline-offset-2">
              Inne warianty i podgląd
            </a>
          </p>
          {notifyTestResult && <ResultBox result={notifyTestResult} testid="mail-notify-test-result" />}
        </div>
      </SectionCard>

      {/* (4) INNE SKRZYNKI */}
      <SectionCard
        id="inne"
        title="Inne skrzynki"
        description="Ta strona ustawia tylko pocztę WYCHODZĄCĄ aplikacji. Skrzynka CMA ma osobne ustawienia."
      >
        <div className="flex flex-col gap-3 rounded-md border px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <Inbox className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600" aria-hidden />
            <div className="min-w-0">
              <div className="text-sm font-medium">Poczta CMA</div>
              <p className="text-xs text-muted-foreground">
                Skrzynka, z której aplikacja pobiera raporty kamer i raporty z podjazdów oraz wysyła zestawienia usterek. Zmiany
                tutaj jej nie dotyczą — i odwrotnie.
              </p>
            </div>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0 self-start sm:self-auto">
            <Link to="/cma/ustawienia" data-testid="mail-link-cma">
              CMA → Ustawienia <ExternalLink className="ml-1 h-3.5 w-3.5" aria-hidden />
            </Link>
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        id="historia"
        title="Historia wysyłek"
        description="Każda próba — udana i nieudana, także powiadomienia i testy. Kliknij czerwony znaczek, żeby zobaczyć powód błędu."
      >
        {logError ? (
          <p className="text-sm text-muted-foreground" data-testid="mail-log-error">
            {logError}
          </p>
        ) : logLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Wczytywanie…
          </div>
        ) : (
          <>
            <MailLogTable items={log} testid="mail-log" emptyText="Nic jeszcze nie wysłano z tej aplikacji." />
            {logTotal > LOG_PAGE_SIZE && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-sm text-muted-foreground">
                <span className="tabular-nums">
                  Strona {logPage} z {logPages} · {logTotal} wpisów
                </span>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="mail-log-prev"
                    disabled={logOffset === 0}
                    onClick={() => setLogOffset((o) => Math.max(0, o - LOG_PAGE_SIZE))}
                  >
                    Poprzednia
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="mail-log-next"
                    disabled={logOffset + LOG_PAGE_SIZE >= logTotal}
                    onClick={() => setLogOffset((o) => o + LOG_PAGE_SIZE)}
                  >
                    Następna
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </SectionCard>

      {dirtyCount > 0 && (
        <div
          className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 backdrop-blur lg:left-64"
          role="region"
          aria-label="Niezapisane zmiany"
        >
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div className="text-sm">
              <span className="font-medium">Niezapisane zmiany</span>{" "}
              <span className="text-muted-foreground">
                ({dirtyCount} {dirtyCount === 1 ? "pole" : dirtyCount < 5 ? "pola" : "pól"})
              </span>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setDraft({});
                  setPassword("");
                  setHostLocal("");
                }}
                disabled={saving}
              >
                Odrzuć
              </Button>
              <Button
                type="button"
                data-testid="mail-settings-save"
                onClick={() => void save()}
                disabled={saving || unavailable || hasFieldErrors}
                {...(unavailable
                  ? tip("Backend nie obsługuje jeszcze zapisu ustawień poczty")
                  : hasFieldErrors
                    ? tip("Popraw zaznaczone pola")
                    : {})}
              >
                {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />} Zapisz
              </Button>
            </div>
          </div>
        </div>
      )}

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent
          className="flex h-[92vh] max-h-[92vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
          data-testid="mail-test-order-preview-dialog"
        >
          <DialogHeader className="shrink-0 space-y-1 border-b px-6 pb-3 pt-5 text-left">
            <DialogTitle className="pr-6 text-base">Podgląd testowego zlecenia</DialogTitle>
            <DialogDescription className="break-words text-xs" data-testid="mail-test-order-preview-subject">
              Temat: {preview?.subject}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 bg-slate-100 px-2 py-2 sm:px-6 sm:py-3">
            {/* Izolowana ramka: bez skryptów i bez dostępu do aplikacji (sandbox bez uprawnień). */}
            <iframe
              title="Podgląd testowego zlecenia"
              sandbox=""
              srcDoc={preview?.html ?? ""}
              className="h-full w-full rounded border bg-white"
              data-testid="mail-test-order-preview-frame"
            />
          </div>
          <div className="shrink-0 border-t px-6 py-3 text-xs text-muted-foreground">
            Nic nie zostało wysłane. {preview?.appBaseUrl ? `Linki prowadzą do ${preview.appBaseUrl}/orders (lista zleceń).` : "Brak adresu aplikacji — mail jest bez linków i logo."}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={importOpen} onOpenChange={setImportOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <Mail className="h-5 w-5 text-indigo-600" aria-hidden />
              Skopiować dane skrzynki z poczty CMA?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Serwer, port, szyfrowanie, login, adres nadawcy i hasło zostaną nadpisane wartościami z „CMA → Ustawienia”.
              Zmiana zapisuje się od razu — niezapisany szkic powyżej przepadnie.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={importing}>Anuluj</AlertDialogCancel>
            <AlertDialogAction
              data-testid="mail-import-cma-confirm"
              disabled={importing}
              onClick={(e) => {
                e.preventDefault();
                void runImportCma();
              }}
            >
              {importing && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />}
              Skopiuj
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
