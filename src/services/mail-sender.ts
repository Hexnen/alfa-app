/**
 * Wysyłka poczty systemowej (maile ze zleceń, wiadomość testowa z panelu admina).
 *
 * Jedno wejście: `sendMail`. Konfigurację bierze z app_settings przez
 * src/lib/mail-config.ts (bez restartu backendu), a KAŻDĄ próbę — także tę, która
 * nie doszła nawet do połączenia — zapisuje w `mail_log`. Dzięki temu „czy klient
 * dostał potwierdzenie” odpowiada baza, a nie logi procesu.
 *
 * Wzorzec transportu (timeouty, klasyfikacja błędów) przeniesiony z
 * src/services/cma-mail.ts. CELOWO NIE reużywamy tamtego modułu: on jest napisany
 * wokół `cma_mail_settings` i pollera skrzynki CMA, a poczta systemowa ma własną
 * konfigurację z panelu admina. Wspólne jest tylko nodemailer i sposób opisywania
 * błędów po polsku.
 */
import nodemailer from "nodemailer";
import { db, schema } from "../db/index.js";
import type { MailLogEntry } from "../db/schema.js";
import { userLabelOf, type ActivityUser } from "../lib/activity-log.js";
import {
  fromHeader,
  getMailConfig,
  isMailSendingReady,
  isSmtpConfigured,
  normalizeAddresses,
  senderAddress,
  type MailSettingsValues,
} from "../lib/mail-config.js";

/**
 * Limity czasu SMTP (M5, docs/TEST-2026-11-30-POCZTA.md). Nodemailer domyślnie czeka na ciszę
 * gniazda 10 MINUT (`socketTimeout`), więc serwer, który przyjął DATA i zamilkł, blokował
 * powiadomienie i „Ponów” na tak długo. Teraz: połączenie 15 s, powitanie 15 s, cisza w trakcie
 * rozmowy 30 s, a cała wysyłka twardo najwyżej 60 s — błąd wraca po kilkudziesięciu sekundach.
 */
export const CONNECTION_TIMEOUT_MS = 15_000;
export const GREETING_TIMEOUT_MS = 15_000;
export const SOCKET_TIMEOUT_MS = 30_000;
export const SEND_HARD_TIMEOUT_MS = 60_000;

/**
 * Błąd SMTP → jedno pole do `mail_log` (Historia wysyłek). M6: TEN SAM słownik co karta zlecenia
 * i „Sprawdź połączenie” (`explainSmtpError`) — komunikat po ludzku, surowy tekst w nawiasie.
 * Wcześniej każdy `ESOCKET` (nodemailer tak opakowuje też ECONNREFUSED) był tu „limitem czasu”,
 * a na karcie tego samego zlecenia „serwer odrzucił połączenie”.
 */
export function describeSmtpError(
  error: unknown,
  values?: Pick<MailSettingsValues, "smtpHost" | "smtpPort" | "smtpSecure">
): string {
  const info = explainSmtpError(error, values);
  return info.detail ? `${info.message} (${info.detail})` : info.message;
}

/**
 * Błąd SMTP po ludzku: `message` — jedno zdanie dla kogoś, kto nie zna SMTP
 * („Serwer odrzucił login lub hasło”), `detail` — surowy tekst serwera/wyjątku do „Szczegóły”.
 * JEDYNY słownik komunikatów SMTP w aplikacji (historia, karta zlecenia, testy połączenia).
 */
export function explainSmtpError(
  error: unknown,
  values?: Pick<MailSettingsValues, "smtpHost" | "smtpPort" | "smtpSecure">
): { message: string; detail: string | null } {
  const err = error as {
    message?: string;
    code?: string;
    hostname?: string;
    responseCode?: number;
    response?: string;
    command?: string;
  };
  const raw = [err?.code, err?.responseCode, err?.response || err?.message || (error ? String(error) : "")]
    .filter((x) => x !== undefined && x !== null && x !== "")
    .join(" · ");
  const detail = raw || null;
  const where = values ? `${values.smtpHost}:${values.smtpPort}` : "serwerem";
  const msg = err?.message ?? "";

  if (err?.code === "EAUTH" || err?.responseCode === 535 || err?.responseCode === 534) {
    return { message: "Serwer odrzucił login lub hasło — sprawdź dane logowania skrzynki.", detail };
  }
  // Nodemailer opakowuje błędy gniazda w `ESOCKET`/`EDNS` — właściwy kod siedzi w treści.
  const has = (code: string) => err?.code === code || msg.includes(code);
  if (has("ENOTFOUND") || has("EAI_AGAIN") || err?.code === "EDNS") {
    return {
      message: `Nie znaleziono serwera „${err?.hostname || values?.smtpHost || "?"}” — sprawdź adres serwera.`,
      detail,
    };
  }
  if (has("ECONNREFUSED")) {
    return { message: `Nie można połączyć z ${where} — serwer odrzucił połączenie (sprawdź port).`, detail };
  }
  if (/wrong version number|ssl3_get_record|unknown protocol|EPROTO|certificate|self[- ]signed/i.test(msg) || err?.code === "EPROTO") {
    return {
      message: `Nie można nawiązać szyfrowanego połączenia z ${where} — sprawdź „Szyfrowanie SSL” (port 465 = włączone, 587 = wyłączone).`,
      detail,
    };
  }
  // Cisza gniazda po nawiązaniu połączenia (`socketTimeout`) — nodemailer zgłasza wtedy „Timeout”
  // (połączenie i powitanie mają własne komunikaty). Serwer mógł już przyjąć treść.
  if (err?.code === "ETIMEDOUT" && msg === "Timeout") {
    return {
      message: `Serwer ${where} przestał odpowiadać w trakcie wysyłki (${SOCKET_TIMEOUT_MS / 1000} s ciszy) — nie wiadomo, czy mail wyszedł.`,
      detail,
    };
  }
  if (err?.code === "ETIMEDOUT" && /wysyłka trwała/.test(msg)) {
    return { message: `Serwer ${where} nie dokończył wysyłki w ${SEND_HARD_TIMEOUT_MS / 1000} s — nie wiadomo, czy mail wyszedł.`, detail };
  }
  if (err?.code === "ETIMEDOUT" || err?.code === "ESOCKET" || err?.code === "ECONNECTION" || /timed?\s?out|timeout/i.test(msg)) {
    return {
      message: `Nie można połączyć z ${where} — serwer nie odpowiada (sprawdź adres, port i szyfrowanie).`,
      detail,
    };
  }
  if (err?.code === "EENVELOPE" || (err?.responseCode && err.responseCode >= 550 && err.responseCode <= 554)) {
    return { message: "Serwer nie przyjął wiadomości (adresat albo nadawca odrzucony).", detail };
  }
  return { message: "Serwer pocztowy zwrócił błąd.", detail };
}

type MailTransport = Pick<ReturnType<typeof nodemailer.createTransport>, "sendMail" | "verify" | "close">;
let transportOverride: ((values: MailSettingsValues) => MailTransport) | null = null;

/**
 * TYLKO DLA TESTÓW: podmiana transportu (scripts/test-order-notify.ts) — żaden test nie łączy się
 * z prawdziwym serwerem. `null` przywraca nodemailer.
 */
export function __setMailTransportForTests(factory: ((values: MailSettingsValues) => MailTransport) | null) {
  transportOverride = factory;
}

/** Transport z ustawień poczty (app_settings). */
export function createMailTransport(values: MailSettingsValues): MailTransport {
  if (transportOverride) return transportOverride(values);
  return nodemailer.createTransport({
    host: values.smtpHost,
    port: values.smtpPort,
    secure: values.smtpSecure,
    auth: { user: values.smtpUser, pass: values.smtpPassword },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
}

/**
 * Obietnica z twardym limitem czasu: po `ms` odrzuca błędem `ETIMEDOUT` (a `onTimeout` zamyka
 * transport). Zabezpieczenie na wypadek, gdyby serwer sączył bajty tak, że `socketTimeout`
 * nigdy nie strzeli — wysyłka i tak kończy się w przewidywalnym czasie.
 */
export function withHardTimeout<T>(p: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        onTimeout?.();
      } catch {
        /* zamykanie transportu po limicie — błąd bez znaczenia */
      }
      reject(Object.assign(new Error(`Limit czasu: wysyłka trwała dłużej niż ${ms / 1000} s`), { code: "ETIMEDOUT" }));
    }, ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

export interface SendMailInput {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
  text: string;
  /** Encja, której dotyczy mail — dziś "order". */
  entityType: string;
  entityId: number;
  /** "client" | "internal" | "test" */
  variant?: string | null;
  user?: ActivityUser;
  /**
   * Sprawdzić połączenie (`transporter.verify()`) przed wysyłką. Używa tego wyłącznie
   * wiadomość testowa z panelu admina: tam chcemy odróżnić „serwer nie odpowiada”
   * od „serwer przyjął połączenie, ale odrzucił adresata”. Przy zwykłej wysyłce
   * to zbędna druga runda po sieci.
   */
  verify?: boolean;
  /**
   * Pominąć włącznik RĘCZNEJ wysyłki (`sendEnabled`) — wymagane jest tylko kompletne konto SMTP.
   * Wiadomość testowa z panelu i powiadomienia o nowych zleceniach (one mają własny włącznik).
   */
  ignoreSendSwitch?: boolean;
}

export type SendMailResult =
  | { ok: true; logEntry: MailLogEntry }
  | {
      ok: false;
      error: string;
      /** Ten sam błąd po ludzku + surowy tekst (do „Szczegóły”). */
      errorInfo: { message: string; detail: string | null };
      logEntry: MailLogEntry;
    };

/** Lista adresów → tekst do kolumny logu (pusta lista = NULL, nie pusty string). */
function joinAddresses(list: string[]): string | null {
  return list.length ? list.join(", ") : null;
}

function writeLog(entry: {
  entityType: string;
  entityId: number;
  variant: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  status: "sent" | "failed";
  error: string | null;
  messageId: string | null;
  user: ActivityUser;
}): MailLogEntry {
  const row = db
    .insert(schema.mailLog)
    .values({
      entityType: entry.entityType,
      entityId: entry.entityId,
      variant: entry.variant,
      toAddr: joinAddresses(entry.to) ?? "",
      ccAddr: joinAddresses(entry.cc),
      bccAddr: joinAddresses(entry.bcc),
      subject: entry.subject,
      status: entry.status,
      error: entry.error,
      messageId: entry.messageId,
      userId: entry.user?.id ?? null,
      userLabel: userLabelOf(entry.user),
    })
    .returning()
    .get();
  return row;
}

/**
 * Wysyła jedną wiadomość i ZAWSZE zostawia ślad w `mail_log`.
 *
 * Kolejność: gotowość konfiguracji → adresaci → połączenie. Brak konfiguracji nie
 * powoduje próby połączenia — zapisuje się jako `failed` z powodem po polsku, żeby
 * w historii zlecenia było widać, że ktoś kliknął „Wyślij”, a system był wyłączony.
 */
export async function sendMail(input: SendMailInput): Promise<SendMailResult> {
  const to = normalizeAddresses(input.to);
  const cc = normalizeAddresses(input.cc ?? []);
  const bcc = normalizeAddresses(input.bcc ?? []);
  const variant = input.variant ?? null;
  const subject = input.subject || "(bez tematu)";

  const fail = (error: string, errorInfo?: { message: string; detail: string | null }): SendMailResult => ({
    ok: false,
    error,
    errorInfo: errorInfo ?? { message: error, detail: null },
    logEntry: writeLog({
      entityType: input.entityType,
      entityId: input.entityId,
      variant,
      to,
      cc,
      bcc,
      subject,
      status: "failed",
      error,
      messageId: null,
      user: input.user,
    }),
  });

  const { values } = getMailConfig();

  const readiness = input.ignoreSendSwitch ? isSmtpConfigured(values) : isMailSendingReady(values);
  if (!readiness.ready) {
    return fail(readiness.reason ?? "Wysyłka maili nie jest skonfigurowana");
  }
  if (!to.length) {
    return fail("Brak adresata wiadomości");
  }

  const transporter = createMailTransport(values);
  try {
    const info = await withHardTimeout(
      (async () => {
        if (input.verify) await transporter.verify();
        return transporter.sendMail({
          from: fromHeader(values),
          to,
          cc: cc.length ? cc : undefined,
          bcc: bcc.length ? bcc : undefined,
          replyTo: values.replyTo.trim() || undefined,
          subject,
          text: input.text,
          html: input.html,
        });
      })(),
      SEND_HARD_TIMEOUT_MS,
      () => transporter.close()
    );

    return {
      ok: true,
      logEntry: writeLog({
        entityType: input.entityType,
        entityId: input.entityId,
        variant,
        to,
        cc,
        bcc,
        subject,
        status: "sent",
        error: null,
        messageId: info.messageId ?? null,
        user: input.user,
      }),
    };
  } catch (error) {
    return fail(describeSmtpError(error, values), explainSmtpError(error, values));
  } finally {
    transporter.close();
  }
}

// ---------------------------------------------------------------------------
// Wiadomość testowa (panel admina)
// ---------------------------------------------------------------------------

/** Prosty, „email-safe” HTML wiadomości testowej (tabela + style inline, jak w order-mail.ts). */
export function buildTestMail(values: MailSettingsValues): { subject: string; html: string; text: string } {
  const sender = senderAddress(values);
  const subject = "Wiadomość testowa — Alfa Group";
  const text = [
    "To jest wiadomość testowa z systemu Alfa Group.",
    "Jeśli ją widzisz, konfiguracja SMTP działa poprawnie.",
    "",
    `Serwer: ${values.smtpHost}:${values.smtpPort}${values.smtpSecure ? " (SSL)" : " (STARTTLS)"}`,
    `Nadawca: ${sender}`,
  ].join("\n");

  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f5f7;padding:24px 0;">
  <tr><td align="center">
    <table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="width:640px;max-width:100%;background:#ffffff;border:1px solid #e3e5e8;border-radius:8px;font-family:Arial,Helvetica,sans-serif;color:#1f2933;">
      <tr><td style="padding:24px 28px 8px 28px;font-size:18px;font-weight:bold;">Wiadomość testowa</td></tr>
      <tr><td style="padding:0 28px 16px 28px;font-size:14px;line-height:20px;">
        To jest wiadomość testowa z systemu <strong>Alfa Group</strong>.<br>
        Jeśli ją widzisz, konfiguracja SMTP działa poprawnie.
      </td></tr>
      <tr><td style="padding:0 28px 24px 28px;font-size:13px;line-height:20px;color:#52606d;">
        Serwer: ${values.smtpHost}:${values.smtpPort}${values.smtpSecure ? " (SSL)" : " (STARTTLS)"}<br>
        Nadawca: ${sender}
      </td></tr>
    </table>
  </td></tr>
</table>`;

  return { subject, html, text };
}
