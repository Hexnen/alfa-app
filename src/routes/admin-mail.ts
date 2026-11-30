/**
 * Panel admina — Poczta (/api/admin/mail/*): konto SMTP, nadawca, adresaci maili
 * ze zleceń, wiadomość testowa i dziennik wysyłek.
 *
 * Ustawienia żyją w app_settings (klucze `mail.*`, opis pól: src/lib/mail-config.ts),
 * precedencja DB → env → domyślne; czytane przy każdej wysyłce — bez restartu backendu.
 * Kształt odpowiedzi 1:1 z /api/admin/company/settings: { values, sources, defaults, meta },
 * z jedną różnicą: `values.smtpPassword` NIGDY nie wraca do frontu — zamiast niego
 * jest `values.hasPassword`.
 */
import { Hono, type Context } from "hono";
import { and, desc, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { requireAdmin, getUser } from "../middleware/auth.js";
import { logActivity } from "../lib/activity-log.js";
import { deleteSetting, getSetting, setSetting } from "../lib/settings.js";
import {
  MAIL_DEFAULTS,
  MAIL_FIELDS,
  MAIL_FIELD_NAMES,
  appBaseUrl,
  getMailConfig,
  isEmail,
  isMailSendingReady,
  isSmtpConfigured,
  mailSettingsMeta,
  senderAddress,
  smtpFingerprint,
  type MailFieldDef,
  type MailSettingField,
  type MailSettingsValues,
} from "../lib/mail-config.js";
import {
  buildTestMail,
  createMailTransport,
  explainSmtpError,
  SEND_HARD_TIMEOUT_MS,
  sendMail,
  withHardTimeout,
} from "../services/mail-sender.js";
import {
  buildTestOrderMail,
  TEST_ORDER_VARIANTS,
  TEST_ORDER_VARIANT_LABELS,
  type TestOrderVariant,
} from "../services/order-notify.js";

const app = new Hono();
app.use("*", requireAdmin);

// ---------------------------------------------------------------------------
// Ustawienia
// ---------------------------------------------------------------------------

/** Wartości bez sekretu: `smtpPassword` wychodzi z odpowiedzi, wchodzi `hasPassword`. */
export type SafeMailValues = Omit<MailSettingsValues, "smtpPassword"> & { hasPassword: boolean };

function safeValues(values: MailSettingsValues): SafeMailValues {
  const { smtpPassword, ...rest } = values;
  return { ...rest, hasPassword: smtpPassword.trim().length > 0 };
}

/**
 * Wynik ostatniego „Sprawdź połączenie” / wiadomości testowej — klucz `mail.last_check` w app_settings
 * (JSON, poza MAIL_FIELDS: to nie ustawienie, tylko stan do paska na górze panelu). Bez migracji.
 */
const LAST_CHECK_KEY = "mail.last_check";
export interface MailLastCheck {
  at: string;
  ok: boolean;
  kind: "verify" | "test" | "notify-test" | "order-test";
  message: string;
  detail: string | null;
  /**
   * M3: `true` = test był na INNEJ konfiguracji skrzynki niż obecna (ktoś zmienił serwer, port,
   * SSL, login, hasło albo nadawcę). Pasek pokazuje wtedy „Nie testowano po zmianie”.
   */
  stale: boolean;
}

/** Wynik testu + odcisk konfiguracji, na której był wykonany (`fp`, smtpFingerprint). */
function readLastCheck(current?: MailSettingsValues): MailLastCheck | null {
  const raw = getSetting(LAST_CHECK_KEY);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Omit<MailLastCheck, "stale"> & { fp?: string };
    if (!v || typeof v.at !== "string" || typeof v.ok !== "boolean") return null;
    const values = current ?? getMailConfig().values;
    // Wpis bez odcisku (sprzed poprawki) też jest „nieaktualny” — nie wiadomo, czego dotyczył.
    const stale = !v.fp || v.fp !== smtpFingerprint(values);
    const { fp: _fp, ...rest } = v;
    return { ...rest, stale };
  } catch {
    return null;
  }
}

function writeLastCheck(v: Omit<MailLastCheck, "at" | "stale">, userId: number | null, values: MailSettingsValues) {
  try {
    const at = new Date().toISOString().replace("T", " ").slice(0, 19);
    setSetting(LAST_CHECK_KEY, JSON.stringify({ ...v, at, fp: smtpFingerprint(values) }), userId);
  } catch (err) {
    console.error("[admin-mail] nie zapisano wyniku testu", err);
  }
}

function settingsPayload() {
  const cfg = getMailConfig();
  const { smtpPassword: _pwdDefault, ...defaults } = MAIL_DEFAULTS;
  return {
    values: safeValues(cfg.values),
    sources: cfg.sources,
    defaults,
    meta: mailSettingsMeta(),
    // Gotowość liczona z pełnej konfiguracji (z hasłem) — front pokazuje ją
    // przy przełączniku wysyłki, żeby nie trzeba było zgadywać, czego brakuje.
    sending: isMailSendingReady(cfg.values),
    // Samo konto SMTP (bez włącznika ręcznej wysyłki) — od tego zależą test i powiadomienia.
    smtp: isSmtpConfigured(cfg.values),
    lastCheck: readLastCheck(cfg.values),
    // Adres aplikacji, z którego powstają linki w powiadomieniach (M1). Pusty = maile bez linków.
    appBaseUrl: appBaseUrl(),
  };
}

app.get("/settings", (c) => c.json({ success: true, data: settingsPayload() }));

type Op = {
  dbKey: string;
  /** null = usunięcie wpisu (powrót do wartości domyślnej / z env). */
  value: string | null;
  summary: string;
  /** Sekret nigdy nie trafia do activity_log — old/new zostają NULL. */
  secret: boolean;
  oldValue: string | number | boolean | null;
  newValue: string | number | boolean | null;
};

function toLogValue(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  return String(v);
}

app.put("/settings", async (c) => {
  const user = getUser(c);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ success: false, error: "Nieprawidłowe body" }, 400);
  }

  const errors: string[] = [];
  const ops: Op[] = [];
  const before = getMailConfig();

  for (const name of MAIL_FIELD_NAMES) {
    if (!(name in body)) continue;
    const raw = body[name];
    const def = MAIL_FIELDS[name] as MailFieldDef<MailSettingsValues[MailSettingField]>;
    const prev = before.values[name];
    const secret = def.secret === true;

    // null = „przywróć domyślne” (dla hasła: skasuj je z bazy — jedyny sposób,
    // bo pusty string znaczy „zostaw stare”).
    if (raw === null) {
      if (getSetting(def.dbKey) !== null) {
        ops.push({
          dbKey: def.dbKey,
          value: null,
          summary: `Przywrócono domyślne ustawienie poczty „${def.label}”${
            secret ? "" : ` (było: ${def.format(prev)})`
          }`,
          secret,
          oldValue: secret ? null : toLogValue(prev),
          newValue: null,
        });
      }
      continue;
    }

    // Puste hasło = „bez zmian”. Inaczej każde otwarcie panelu z pustym polem
    // kasowałoby działającą konfigurację SMTP (ten sam kontrakt ma CMA).
    if (secret && typeof raw === "string" && raw.trim() === "") continue;

    const val: unknown = def.coerce ? def.coerce(raw) : raw;
    const err = def.validate(val);
    if (err) {
      errors.push(err);
      continue;
    }
    const next = val as MailSettingsValues[MailSettingField];
    const serialized = def.serialize(next);
    // Ta sama wartość efektywna = nic do zapisania (bez pustych wpisów w activity_log).
    if (def.serialize(prev) === serialized) continue;
    ops.push({
      dbKey: def.dbKey,
      value: serialized,
      summary: secret
        ? `Zmieniono ustawienie poczty „${def.label}”`
        : `Zmieniono ustawienie poczty „${def.label}”: ${def.format(prev)} → ${def.format(next)}`,
      secret,
      oldValue: secret ? null : toLogValue(prev),
      newValue: secret ? null : toLogValue(next),
    });
  }

  // Włączone powiadomienia bez adresu = ciche nic. Liczymy stan PO zapisie (body albo baza).
  if (!errors.length) {
    const nextVal = <K extends MailSettingField>(k: K): MailSettingsValues[K] => {
      const op = ops.find((o) => o.dbKey === MAIL_FIELDS[k].dbKey);
      if (!op) return before.values[k];
      if (op.value === null) return MAIL_DEFAULTS[k];
      return (MAIL_FIELDS[k] as MailFieldDef<MailSettingsValues[K]>).parse(op.value) ?? before.values[k];
    };
    if (nextVal("orderNotifyEnabled") && !String(nextVal("orderNotifyTo") || "").trim()) {
      errors.push("Podaj adres, na który mają przychodzić powiadomienia o nowych zleceniach");
    }
  }

  if (errors.length) return c.json({ success: false, error: errors.join("; ") }, 400);

  db.transaction((tx) => {
    for (const op of ops) {
      if (op.value === null) deleteSetting(op.dbKey, tx);
      else setSetting(op.dbKey, op.value, user.id, tx);
      logActivity(tx, {
        entityType: "app_settings",
        entityId: 0,
        user,
        action: "updated",
        field: op.dbKey,
        oldValue: op.oldValue,
        newValue: op.newValue,
        summary: op.summary,
      });
    }
  });

  return c.json({ success: true, data: settingsPayload() });
});

// ---------------------------------------------------------------------------
// Przeniesienie danych logowania z konfiguracji CMA
// ---------------------------------------------------------------------------

/**
 * POST /import-cma — kopiuje konto SMTP ze skrzynki CMA (`cma_mail_settings`, id=1)
 * do ustawień poczty systemowej. Jednorazowa wygoda przy wdrożeniu: obie konfiguracje
 * zwykle wskazują tę samą skrzynkę, ale od tej chwili żyją niezależnie —
 * zmiana w CMA NIE przepisuje się tutaj po cichu.
 *
 * Adres e-mail z CMA ląduje w dwóch polach: jako login SMTP i jako adres nadawcy
 * (u dostawców pokroju Zenboxa to zawsze ta sama wartość). `sendEnabled` zostaje
 * nietknięte — włączenie wysyłki jest świadomą decyzją admina.
 */
app.post("/import-cma", async (c) => {
  const user = getUser(c);
  const cma = db
    .select()
    .from(schema.cmaMailSettings)
    .where(eq(schema.cmaMailSettings.id, 1))
    .get();

  if (!cma) {
    return c.json({ success: false, error: "Brak konfiguracji poczty CMA do skopiowania" }, 400);
  }

  const email = (cma.email || "").trim();
  const password = (cma.password || "").trim();
  if (!email && !password) {
    return c.json(
      { success: false, error: "Konfiguracja poczty CMA nie ma ustawionego adresu ani hasła" },
      400
    );
  }

  const patch: Partial<MailSettingsValues> = {
    smtpHost: cma.smtpHost,
    smtpPort: cma.smtpPort,
    smtpSecure: cma.smtpSecure,
  };
  if (email) {
    patch.smtpUser = email;
    patch.fromAddress = email;
  }
  if (password) patch.smtpPassword = password;

  const before = getMailConfig();
  const changed: string[] = [];

  db.transaction((tx) => {
    for (const [key, value] of Object.entries(patch) as [MailSettingField, unknown][]) {
      const def = MAIL_FIELDS[key] as MailFieldDef<MailSettingsValues[MailSettingField]>;
      const next = value as MailSettingsValues[MailSettingField];
      const serialized = def.serialize(next);
      if (def.serialize(before.values[key]) === serialized) continue;
      setSetting(def.dbKey, serialized, user.id, tx);
      changed.push(def.label);
      const secret = def.secret === true;
      logActivity(tx, {
        entityType: "app_settings",
        entityId: 0,
        user,
        action: "updated",
        field: def.dbKey,
        oldValue: secret ? null : toLogValue(before.values[key]),
        newValue: secret ? null : toLogValue(next),
        summary: `Skopiowano z konfiguracji CMA ustawienie poczty „${def.label}”`,
      });
    }
  });

  return c.json({
    success: true,
    message: changed.length
      ? `Skopiowano z CMA: ${changed.join(", ")}.`
      : "Ustawienia poczty były już zgodne z konfiguracją CMA.",
    data: { ...settingsPayload(), imported: changed },
  });
});

// ---------------------------------------------------------------------------
// Wiadomość testowa
// ---------------------------------------------------------------------------

/**
 * POST /test-smtp { to? } — weryfikuje połączenie i wysyła wiadomość testową.
 * Bez `to` idzie na adres nadawcy (najbezpieczniejszy domyślny adresat: to skrzynka,
 * którą admin właśnie skonfigurował). Zapisuje się w mail_log jako wariant "test".
 */
app.post("/test-smtp", async (c) => {
  const user = getUser(c);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const { values } = getMailConfig();

  const requested = typeof body.to === "string" ? body.to.trim() : "";
  const to = requested || senderAddress(values);
  if (!to) {
    return c.json(
      { success: false, error: "Podaj adresata wiadomości testowej (brak adresu nadawcy w ustawieniach)" },
      400
    );
  }
  if (!isEmail(to)) {
    return c.json({ success: false, error: `„${to}” nie jest poprawnym adresem e-mail` }, 400);
  }

  // Retest runda 3 (S2): ten sam limit co testowe zlecenie/powiadomienie (dowolny adresat = ta sama furtka).
  const limited = testOrderRateLimit(user.id);
  if (limited) return c.json({ success: false, error: limited }, 429);

  const mail = buildTestMail(values);
  const result = await sendMail({
    to: [to],
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    entityType: "admin_mail",
    entityId: 0,
    variant: "test",
    user,
    verify: true,
    // Test sprawdza SKRZYNKĘ — nie zależy od włącznika ręcznej wysyłki maili ze zleceń.
    ignoreSendSwitch: true,
  });

  if (!result.ok) {
    writeLastCheck({ ok: false, kind: "test", ...result.errorInfo }, user.id, values);
    return c.json(
      { success: false, error: result.errorInfo.message, detail: result.errorInfo.detail, data: result.logEntry },
      400
    );
  }
  writeLastCheck({ ok: true, kind: "test", message: `Wiadomość testowa wysłana do ${to}`, detail: null }, user.id, values);
  return c.json({
    success: true,
    message: `Wysłano wiadomość testową do: ${to}.`,
    data: { messageId: result.logEntry.messageId, to, logEntry: result.logEntry },
  });
});

/**
 * POST /verify-smtp — „Sprawdź połączenie”: łączy się i loguje (`transporter.verify()`), NIC nie wysyła.
 * Używa ZAPISANYCH ustawień. Wynik po ludzku + surowy tekst do „Szczegóły”; trafia do paska stanu.
 */
app.post("/verify-smtp", async (c) => {
  const user = getUser(c);
  const { values } = getMailConfig();
  const ready = isSmtpConfigured(values);
  if (!ready.ready) {
    const message = ready.reason ?? "Skrzynka nie jest skonfigurowana";
    writeLastCheck({ ok: false, kind: "verify", message, detail: null }, user.id, values);
    return c.json({ success: false, error: message, detail: null }, 400);
  }
  const transporter = createMailTransport(values);
  try {
    await withHardTimeout(transporter.verify(), SEND_HARD_TIMEOUT_MS, () => transporter.close());
    const message = `Połączono z ${values.smtpHost}:${values.smtpPort} i zalogowano jako ${values.smtpUser}`;
    writeLastCheck({ ok: true, kind: "verify", message, detail: null }, user.id, values);
    return c.json({ success: true, message, data: payloadWithCheck() });
  } catch (err) {
    const info = explainSmtpError(err, values);
    writeLastCheck({ ok: false, kind: "verify", ...info }, user.id, values);
    return c.json({ success: false, error: info.message, detail: info.detail }, 400);
  } finally {
    transporter.close();
  }
});

function payloadWithCheck() {
  return { lastCheck: readLastCheck() };
}

// ---------------------------------------------------------------------------
// Testowe zlecenie (część B, prośba właściciela: „przycisk testowe zlecenie, żebym mógł sobie
// wysłać z panelu admina i przetestować maila i jak wygląda to zlecenie na mail”)
// ---------------------------------------------------------------------------

/**
 * Limit nadużyć (poza `requireAdmin`): na admina najwyżej 1 wysyłka na 5 s i 10 na 10 min —
 * wspólny dla testowego zlecenia, testowego powiadomienia i testu SMTP (`/test-smtp`, retest runda 3 — S2).
 * Do tego limit GLOBALNY (wszyscy admini razem): 20 na 10 min — drugi admin nie otwiera drugiej puli.
 * W pamięci procesu (restart zeruje).
 */
const TEST_ORDER_MIN_GAP_MS = 5_000;
const TEST_ORDER_WINDOW_MS = 10 * 60_000;
const TEST_ORDER_MAX_IN_WINDOW = 10;
const TEST_ORDER_MAX_GLOBAL = 20;
const testOrderHits = new Map<number, number[]>();
let testOrderGlobalHits: number[] = [];

function testOrderRateLimit(userId: number): string | null {
  const now = Date.now();
  const hits = (testOrderHits.get(userId) ?? []).filter((t) => now - t < TEST_ORDER_WINDOW_MS);
  testOrderGlobalHits = testOrderGlobalHits.filter((t) => now - t < TEST_ORDER_WINDOW_MS);
  if (hits.length && now - hits[hits.length - 1] < TEST_ORDER_MIN_GAP_MS) {
    return "Poczekaj kilka sekund przed kolejną wysyłką testową.";
  }
  if (hits.length >= TEST_ORDER_MAX_IN_WINDOW) {
    return `Limit wysyłek testowych: ${TEST_ORDER_MAX_IN_WINDOW} na 10 minut — spróbuj za chwilę.`;
  }
  if (testOrderGlobalHits.length >= TEST_ORDER_MAX_GLOBAL) {
    return `Limit wysyłek testowych dla wszystkich administratorów: ${TEST_ORDER_MAX_GLOBAL} na 10 minut — spróbuj za chwilę.`;
  }
  hits.push(now);
  testOrderHits.set(userId, hits);
  testOrderGlobalHits.push(now);
  return null;
}

/** TYLKO DLA TESTÓW: czyści limit wysyłek testowych. */
export function __resetTestOrderRateLimit() {
  testOrderHits.clear();
  testOrderGlobalHits = [];
}

/** Adres zalogowanego admina — tylko gdy login jest adresem e-mail (bywa samą nazwą, np. „msajdak”). */
function adminAddress(user: { email?: string | null }): string {
  const e = (user.email || "").trim();
  return isEmail(e) ? e : "";
}

function parseVariant(raw: unknown): TestOrderVariant | null {
  if (raw === undefined || raw === null || raw === "") return "internal";
  return typeof raw === "string" && (TEST_ORDER_VARIANTS as readonly string[]).includes(raw) ? (raw as TestOrderVariant) : null;
}

/**
 * Wspólna ścieżka „Testowe zlecenie” i „Testowe powiadomienie”: ten sam builder co prawdziwe
 * powiadomienie (`buildOrderNotifyMail` przez `buildTestOrderMail`), zlecenie zbudowane W PAMIĘCI
 * (żadnego zapisu do zleceń/obiektów/kontrahentów), temat z „[TEST]”, wpis w historii jako
 * „Testowy” (`mail_log.variant = test`). Niezależne od włączników powiadomień i ręcznej wysyłki —
 * wymaga tylko skonfigurowanej skrzynki.
 */
async function sendTestOrder(
  c: Context,
  variant: TestOrderVariant,
  to: string,
  kind: "order-test" | "notify-test"
) {
  const user = getUser(c);
  const { values } = getMailConfig();
  if (!isEmail(to)) {
    return c.json({ success: false, error: `„${to}” nie jest poprawnym adresem e-mail (jeden adres)` }, 400);
  }
  const smtp = isSmtpConfigured(values);
  if (!smtp.ready) {
    return c.json({ success: false, error: `Skrzynka nadawcza nie jest skonfigurowana: ${smtp.reason ?? "uzupełnij sekcję 1"}.` }, 400);
  }
  const limited = testOrderRateLimit(user.id);
  if (limited) return c.json({ success: false, error: limited }, 429);

  const mail = buildTestOrderMail(variant);
  const result = await sendMail({
    to: [to],
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    entityType: "admin_mail",
    entityId: 0,
    variant: "test",
    user,
    ignoreSendSwitch: true,
  });
  const label = TEST_ORDER_VARIANT_LABELS[variant];
  const what = kind === "notify-test" ? "Testowe powiadomienie" : `Testowe zlecenie („${label}”)`;
  if (!result.ok) {
    writeLastCheck({ ok: false, kind, ...result.errorInfo }, user.id, values);
    return c.json(
      { success: false, error: result.errorInfo.message, detail: result.errorInfo.detail, data: result.logEntry },
      400
    );
  }
  writeLastCheck({ ok: true, kind, message: `${what} wysłane do ${to}`, detail: null }, user.id, values);
  return c.json({
    success: true,
    message: kind === "notify-test" ? `Wysłano testowe powiadomienie do: ${to}.` : `Wysłano testowe zlecenie („${label}”) do: ${to}.`,
    data: { to, variant, subject: mail.subject, logEntry: result.logEntry },
  });
}

/**
 * POST /test-order/preview { variant } — HTML testowego zlecenia do podglądu (nic nie wysyła,
 * działa także bez skonfigurowanej skrzynki). `defaultTo` = adres powiadomień albo adres admina.
 */
app.post("/test-order/preview", async (c) => {
  const user = getUser(c);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const variant = parseVariant(body.variant);
  if (!variant) {
    return c.json({ success: false, error: `Nieznany wariant — dozwolone: ${TEST_ORDER_VARIANTS.join(", ")}` }, 400);
  }
  const { values } = getMailConfig();
  const mail = buildTestOrderMail(variant);
  return c.json({
    success: true,
    data: {
      variant,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      defaultTo: (values.orderNotifyTo || "").trim() || adminAddress(user) || null,
      appBaseUrl: appBaseUrl(),
    },
  });
});

/**
 * POST /test-order/send { variant, to? } — wysyła testowe zlecenie na jeden adres: podany (tylko
 * admin, jednorazowo, walidowany), a bez niego — adres powiadomień, a bez niego — adres admina.
 */
app.post("/test-order/send", async (c) => {
  const user = getUser(c);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const variant = parseVariant(body.variant);
  if (!variant) {
    return c.json({ success: false, error: `Nieznany wariant — dozwolone: ${TEST_ORDER_VARIANTS.join(", ")}` }, 400);
  }
  if (body.to !== undefined && body.to !== null && typeof body.to !== "string") {
    return c.json({ success: false, error: "Adres musi być tekstem (jeden adres)" }, 400);
  }
  const { values } = getMailConfig();
  const requested = typeof body.to === "string" ? body.to.trim() : "";
  const to = requested || (values.orderNotifyTo || "").trim() || adminAddress(user);
  if (!to) return c.json({ success: false, error: "Podaj adres, na który wysłać testowe zlecenie (brak adresu powiadomień, a login admina nie jest adresem e-mail)" }, 400);
  return sendTestOrder(c, variant, to, "order-test");
});

/**
 * POST /test-notify — skrót z sekcji 3: testowe zlecenie w wariancie „z biura” na ZAPISANY adres
 * powiadomień. Ta sama funkcja co „Testowe zlecenie” (bez drugiej implementacji).
 */
app.post("/test-notify", async (c) => {
  const { values } = getMailConfig();
  const to = (values.orderNotifyTo || "").trim();
  if (!to) {
    return c.json({ success: false, error: "Najpierw wpisz i zapisz adres powiadomień" }, 400);
  }
  return sendTestOrder(c, "internal", to, "notify-test");
});

// ---------------------------------------------------------------------------
// Dziennik wysyłek
// ---------------------------------------------------------------------------

/** GET /log?limit=50&offset=0&entityType=order&entityId=12 → { items, total }. */
app.get("/log", (c) => {
  const limitRaw = Number(c.req.query("limit") ?? 50);
  const offsetRaw = Number(c.req.query("offset") ?? 0);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 200) : 50;
  const offset = Number.isFinite(offsetRaw) ? Math.max(Math.trunc(offsetRaw), 0) : 0;

  const conds: SQL[] = [];
  const entityType = (c.req.query("entityType") ?? "").trim();
  if (entityType) conds.push(eq(schema.mailLog.entityType, entityType));
  const entityIdRaw = (c.req.query("entityId") ?? "").trim();
  if (entityIdRaw) {
    const entityId = Number(entityIdRaw);
    if (!Number.isInteger(entityId)) {
      return c.json({ success: false, error: "Parametr entityId musi być liczbą" }, 400);
    }
    conds.push(eq(schema.mailLog.entityId, entityId));
  }
  const where = conds.length ? and(...conds) : undefined;

  const items = db
    .select()
    .from(schema.mailLog)
    .where(where)
    .orderBy(desc(schema.mailLog.id))
    .limit(limit)
    .offset(offset)
    .all();

  const total =
    db
      .select({ count: sql<number>`count(*)` })
      .from(schema.mailLog)
      .where(where)
      .get()?.count ?? 0;

  return c.json({ success: true, data: { items, total } });
});

export default app;
