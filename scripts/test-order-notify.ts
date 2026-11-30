/**
 * Powiadomienie o nowym zleceniu na jeden adres (src/services/order-notify.ts) — 2026-11-30.
 * Raport: docs/POCZTA-POWIADOMIENIA-2026-11-30.md.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 \
 *     npx tsx scripts/test-on-copy.ts scripts/test-order-notify.ts
 *
 * Tylko na KOPII bazy (odmawia startu na ./data/alfa.db). ŻADEN prawdziwy mail: transport
 * nodemailera podmieniony (`__setMailTransportForTests`) na atrapę zbierającą wiadomości.
 *
 *  N1 wyłączone (domyślnie) → nic nie wychodzi, brak wpisu w dzienniku;
 *  N2 włączone, „wszystkie” → po jednym mailu na właściwy adres dla każdej drogi: POST /orders,
 *     formularz publiczny (firma i osoba prywatna), wygrana z szansy, akceptacja oferty; temat mówi skąd;
 *     treść = wewnętrzny mail z odnośnikiem do karty; wpis `order_notify` w dzienniku; ręczna wysyłka
 *     wyłączona nie blokuje powiadomień; odpowiedź nie czeka na SMTP;
 *  N3 zakres „tylko od klientów” → wewnętrzne bez maila, publiczne z mailem;
 *  N4 błąd SMTP → zlecenie zapisane, w dzienniku „nie wysłano” z komunikatem po ludzku i surowym tekstem;
 *     GET /notify pokazuje błąd; ponowienie wysyła; drugie ponowienie → 409;
 *  N5 brak dubli: podwójne zaplanowanie, powtórka zgłoszenia publicznego, edycja/zmiana statusu zlecenia;
 *  N6 ustawienia: włączenie bez adresu → 400; zły adres → 400; zakres spoza listy → 400;
 *     testowe powiadomienie z panelu; „Sprawdź połączenie” z błędem po ludzku; hasło nie wraca.
 *
 * Poprawki po teście adwersarskim (docs/TEST-2026-11-30-POCZTA.md, sekcja „Naprawy”):
 *  M1 wrogie Origin/Host/X-Forwarded-Host/Referer na KAŻDEJ drodze automatycznej (formularz publiczny,
 *     POST /orders, wygrana, akceptacja oferty, ponowienie, testowe powiadomienie/zlecenie) → w mailu
 *     brak obcej domeny; z adresem aplikacji — linki z konfiguracji; bez — bez linków i bez logo;
 *  M2 wpis „w toku” przed wysyłką; wpis sprzed restartu → „przerwane” i „Ponów”;
 *  M3 „Ostatni test” nieaktualny po zmianie skrzynki;  M4 „Ponów” tylko po nieudanej próbie,
 *     z włącznikiem i zakresem;  M11 znaki sterujące w adresie;
 *  B  testowe zlecenie: 3 warianty, podgląd, wysyłka, zero zapisów w CRM, uprawnienia, limit.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { resolve } from "path";

const dbPath = process.env.ALFA_DB_PATH ?? "";
if (!dbPath || resolve(dbPath) === resolve("./data/alfa.db")) {
  console.error("Ustaw ALFA_DB_PATH na KOPIĘ bazy (uruchamiaj przez scripts/test-on-copy.ts).");
  process.exit(1);
}

const { Hono } = await import("hono");
const { and, eq } = await import("drizzle-orm");
const { db, schema } = await import("../src/db/index.js");
const ordersRoutes = (await import("../src/routes/orders.js")).default;
const leadsRoutes = (await import("../src/routes/leads.js")).default;
const offersRoutes = (await import("../src/routes/offers.js")).default;
const adminMailRoutes = (await import("../src/routes/admin-mail.js")).default;
const { default: publicRoutes, __resetPublicIntakeLimits } = await import("../src/routes/public.js");
const { tabPermissionGuard } = await import("../src/middleware/auth.js");
const { validateNIP } = await import("../src/utils/nip.js");
const { todayIso } = await import("../src/lib/object-services.js");
const { issueFormToken } = await import("../src/lib/public-intake-guard.js");
const { setSetting, deleteSetting } = await import("../src/lib/settings.js");
const { MAIL_FIELDS } = await import("../src/lib/mail-config.js");
const { __setMailTransportForTests } = await import("../src/services/mail-sender.js");
const {
  __waitForOrderNotifications,
  __ORDER_NOTIFY_BOOT_ID,
  scheduleOrderNotification,
  lastOrderNotify,
  sweepInterruptedOrderNotifications,
} = await import("../src/services/order-notify.js");
const { __resetTestOrderRateLimit } = await import("../src/routes/admin-mail.js");
type User = typeof schema.users.$inferSelect;

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1500)}`}`);
  if (!cond) failures++;
}

const P = "__ORD_NOTIFY__";
const TODAY = todayIso();
const NOTIFY_TO = "zlecenia-test@example.invalid";

// ---------------------------------------------------------------------------
// Atrapa transportu
// ---------------------------------------------------------------------------
type Sent = { to: string[]; subject: string; html: string; text: string };
const sent: Sent[] = [];
let failMode: null | "auth" | "refused" = null;
let delayMs = 0;
__setMailTransportForTests(() => ({
  verify: async () => {
    if (failMode === "refused") {
      throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:4125"), { code: "ESOCKET" });
    }
    return true;
  },
  sendMail: async (m: { to: string[]; subject: string; html: string; text: string }) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (failMode === "auth") {
      throw Object.assign(new Error("Invalid login: 535 5.7.8 Authentication failed"), {
        code: "EAUTH",
        responseCode: 535,
        response: "535 5.7.8 Authentication failed",
      });
    }
    sent.push({ to: m.to, subject: m.subject, html: m.html, text: m.text });
    return { messageId: `<${sent.length}@atrapa>` };
  },
  close: () => {},
}) as never);

// ---------------------------------------------------------------------------
// Ustawienia poczty (kopia bazy): konto „SMTP” wskazuje na atrapę, ręczna wysyłka WYŁĄCZONA
// ---------------------------------------------------------------------------
const set = (k: keyof typeof MAIL_FIELDS, v: string) => setSetting(MAIL_FIELDS[k].dbKey, v, null);
for (const f of Object.values(MAIL_FIELDS)) deleteSetting(f.dbKey);
set("smtpHost", "127.0.0.1");
set("smtpPort", "4125");
set("smtpSecure", "0");
set("smtpUser", "nadawca@example.invalid");
set("smtpPassword", "tajne-haslo-testowe");
set("fromAddress", "nadawca@example.invalid");
set("sendEnabled", "0");
/** Adres aplikacji z konfiguracji (M1) — INNY niż Origin wysyłany przez klienta HTTP niżej. */
const APP = "https://app.alfa.invalid";
set("appUrl", APP);

// ---------------------------------------------------------------------------
// Klienci HTTP
// ---------------------------------------------------------------------------
const admin = db
  .insert(schema.users)
  .values({ email: `${P}adm${Date.now()}@x.invalid`, passwordHash: "x", displayName: `${P}adm`, role: "admin", permissions: "{}" })
  .returning()
  .get() as User;

type Res = { status: number; success?: boolean; data?: any; error?: string; detail?: string | null; [k: string]: any };
const authed = new Hono();
authed.use("*", async (c, next) => {
  c.set("user", admin);
  return next();
});
authed.use("*", tabPermissionGuard);
authed.route("/api/orders", ordersRoutes);
authed.route("/api/leads", leadsRoutes);
authed.route("/api/offers", offersRoutes);
authed.route("/api/admin/mail", adminMailRoutes);
const pub = new Hono();
pub.route("/api/public", publicRoutes);

async function call(app: InstanceType<typeof Hono>, method: string, path: string, body?: unknown, ip?: string): Promise<Res> {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", Origin: "https://crm.example.invalid", ...(ip ? { "X-Forwarded-For": ip } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, ...(json ?? {}) } as Res;
}
const ADM = (m: string, p: string, b?: unknown) => call(authed, m, p, b);

/** M1: żądanie z wrogimi nagłówkami — każdy wskazuje inną obcą domenę. */
const HOSTILE = {
  Origin: "https://evil.example",
  Host: "evil2.example",
  "X-Forwarded-Host": "evil3.example",
  "X-Forwarded-Proto": "https",
  Referer: "https://evil4.example/formularz",
};
async function callHostile(app: InstanceType<typeof Hono>, method: string, path: string, body?: unknown, ip?: string): Promise<Res> {
  const res = await app.request(`http://evil2.example/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...HOSTILE, ...(ip ? { "X-Forwarded-For": ip } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, ...(json ?? {}) } as Res;
}
const hasEvil = (m: { html: string; text: string; subject: string }) => /evil\d?\.example/i.test(`${m.subject}\n${m.html}\n${m.text}`);
let ipSeq = 0;
const PUB = (b: unknown, ip?: string) => call(pub, "POST", "/public/order-intake", b, ip ?? `10.77.${Math.floor(++ipSeq / 200)}.${ipSeq % 200}`);

const used = new Set<string>();
function nip(): string {
  for (;;) {
    const base = String(Math.floor(100000000 + Math.random() * 899999999));
    for (let d = 0; d <= 9; d++) {
      const n = `${base}${d}`;
      if (!validateNIP(n) || used.has(n)) continue;
      if (db.select().from(schema.contractors).where(eq(schema.contractors.nip, n)).get()) continue;
      used.add(n);
      return n;
    }
  }
}

let seq = 0;
const internalBody = () => {
  seq++;
  return {
    requesterName: "Anna Biuro", requesterPhone: "600 100 200", requesterEmail: `anna${seq}@klient.invalid`,
    payerName: `${P} Firma ${seq}`, payerNip: nip(), payerInvoiceEmail: `faktury${seq}@klient.invalid`, createContractor: true,
    objectName: `${P} Obiekt ${seq}`, objectAddress: "ul. Testowa 1", objectCity: "Katowice", createObject: true,
    objectInstallationType: "new",
    contactPerson: "Jan Miejsce", contactPhone: "600 200 300",
    objectServices: [{ service: "kamery", startDate: TODAY, endDate: null, cameraCount: 4 }],
    isCameraInstallation: true, cameraCount: 4,
    serviceStartDate: TODAY, monthlyAmount: 900, contractLengthMonths: 24,
  };
};
const publicBody = (extra: Record<string, unknown> = {}) => {
  seq++;
  return {
    customerType: "firma",
    requesterName: "Jan Klient", requesterPhone: "600 111 222", requesterEmail: `jan${seq}@klient.invalid`,
    payerName: `${P} Klient ${seq}`, payerNip: nip(), payerInvoiceEmail: `fv${seq}@klient.invalid`,
    objectName: `${P} Magazyn ${seq}`, objectAddress: "ul. Długa 5", objectCity: "Radom",
    contactPerson: "Jan Klient", contactPhone: "600 111 222",
    isCameraInstallation: true, cameraCount: 6, videoReception: false, interventionGroup: false,
    serviceStartDate: TODAY, notes: "Proszę o kontakt.",
    formToken: issueFormToken(Date.now() - 60_000), website: "", rodoConsent: true, rodoVersion: "",
    ...extra,
  };
};
const personBody = () =>
  publicBody({ customerType: "osoba", payerNip: "", payerName: "Jan Kowalski", objectName: `${P} Dom ${seq}` });

const orderIdByNumber = (n: string | undefined) =>
  db.select().from(schema.orders).where(eq(schema.orders.orderNumber, n ?? "")).get()?.id ?? -1;
const notifyRows = (orderId: number) =>
  db
    .select()
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, "order"), eq(schema.activityLog.entityId, orderId), eq(schema.activityLog.field, "order_notify")))
    .all();
const mailsFor = (orderNumber: string) => sent.filter((m) => m.subject.includes(orderNumber));

const sp = db.insert(schema.salespeople).values({ firstName: "Notify", lastName: `${P}Handlowiec` }).returning().get();
function makeLead(label: string) {
  const lead = db
    .insert(schema.leads)
    .values({
      title: `${P} ${label}`, stage: "wizja", kind: "nowy_obiekt", prospectName: `${P} ${label} sp. z o.o.`, prospectNip: nip(),
      prospectPhone: "600100200", prospectEmail: "k@x.invalid", services: ["kamery"], objectKind: "Magazyn", installationType: "new",
      address: "ul. Testowa 1", city: "Katowice", lat: 50.26, lng: 19.02, estimatedMonthly: 1500, salespersonId: sp.id, createdBy: admin.id,
    } as typeof schema.leads.$inferInsert)
    .returning()
    .get();
  db.insert(schema.contacts).values({ leadId: lead.id, firstName: "Ola", lastName: "Test", phone: "601000111", email: "ola@x.invalid", createdBy: admin.id }).run();
  return lead;
}
const winBody = { noOffer: true, serviceStartDate: TODAY, payerInvoiceEmail: "faktury@x.invalid", monthlyAmount: 1500, cameraCount: 4, contractLengthMonths: 24, objectInstallationType: "new" };

async function makeSentOffer(): Promise<number> {
  const c = db.insert(schema.contractors).values({ name: `${P} Oferta klient ${++seq}`, nip: nip(), contactPerson: "Jan Zlecający", phone: "500100200", email: "jan@example.invalid" }).returning().get();
  const created = await ADM("POST", "/offers", { site: `${P} Oferta ${seq}`, contractorId: c.id, contractMonths: 24 });
  const offerId = created.data?.id as number;
  const section = db.insert(schema.offerSections).values({ offerId, position: 1, category: "cctv", title: `${P} sekcja` }).returning().get();
  db.insert(schema.offerItems).values({ offerId, sectionId: section.id, position: 1, name: `${P} abonament`, kind: "other", billing: "monthly", qty: 1, unitPrice: 500 }).run();
  db.update(schema.offers).set({ status: "sent", validUntil: null }).where(eq(schema.offers.id, offerId)).run();
  return offerId;
}

// Retest runda 3 (S1): bez jawnie wybranego administratora danych formularz publiczny odpowiada 503.
const { ensurePublicFormController } = await import("./lib/public-form-controller.js");
ensurePublicFormController();

try {
  __resetPublicIntakeLimits();

  // ------------------------------------------------------------------------------------------- N1
  {
    const r = await ADM("POST", "/orders", internalBody());
    await __waitForOrderNotifications();
    ok("N1a: zlecenie zapisane (201)", r.status === 201, r);
    ok("N1b: powiadomienia wyłączone (domyślnie) → zero maili", sent.length === 0, sent.map((m) => m.subject));
    ok("N1c: brak wpisu order_notify w dzienniku", notifyRows(r.data?.id).length === 0);
    const st = await ADM("GET", `/orders/${r.data?.id}/notify`);
    ok("N1d: GET /notify → last=null, enabled=false", st.status === 200 && st.data?.last === null && st.data?.enabled === false, st);
  }

  // ------------------------------------------------------------------------------------------- N6 (ustawienia)
  {
    const noAddr = await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: true });
    ok("N6a: włączenie bez adresu → 400 z komunikatem", noAddr.status === 400 && /adres/i.test(noAddr.error ?? ""), noAddr);
    const badAddr = await ADM("PUT", "/admin/mail/settings", { orderNotifyTo: "zlecenia@", orderNotifyEnabled: true });
    ok("N6b: zły adres → 400", badAddr.status === 400 && /nie wygląda na adres/.test(badAddr.error ?? ""), badAddr);
    const badScope = await ADM("PUT", "/admin/mail/settings", { orderNotifyScope: "niektóre" });
    ok("N6c: zakres spoza listy → 400", badScope.status === 400, badScope);
    const good = await ADM("PUT", "/admin/mail/settings", { orderNotifyTo: NOTIFY_TO, orderNotifyEnabled: true, orderNotifyScope: "all" });
    ok(
      "N6d: zapis adresu + włącznika → 200, wartości wracają",
      good.status === 200 && good.data?.values?.orderNotifyEnabled === true && good.data?.values?.orderNotifyTo === NOTIFY_TO && good.data?.values?.orderNotifyScope === "all",
      good
    );
    ok("N6e: hasło nie wraca (tylko hasPassword)", good.data?.values?.hasPassword === true && !("smtpPassword" in (good.data?.values ?? {})) && !JSON.stringify(good).includes("tajne-haslo-testowe"));
    ok("N6f: stan SMTP w odpowiedzi (gotowe mimo wyłączonej ręcznej wysyłki)", good.data?.smtp?.ready === true && good.data?.sending?.ready === false, { smtp: good.data?.smtp, sending: good.data?.sending });

    const before = sent.length;
    const tn = await ADM("POST", "/admin/mail/test-notify");
    ok("N6g: testowe powiadomienie → 200, jeden mail na adres powiadomień z [TEST]", tn.status === 200 && sent.length === before + 1 && sent[sent.length - 1].to.join() === NOTIFY_TO && sent[sent.length - 1].subject.startsWith("[TEST] Nowe zlecenie"), { tn, last: sent[sent.length - 1]?.subject });
    sent.length = 0;

    failMode = "refused";
    const vf = await ADM("POST", "/admin/mail/verify-smtp");
    ok("N6h: „Sprawdź połączenie” z odmową → 400, komunikat po ludzku + surowy w detail", vf.status === 400 && /Nie można połączyć z 127\.0\.0\.1:4125/.test(vf.error ?? "") && /ECONNREFUSED/.test(vf.detail ?? ""), vf);
    failMode = null;
    const vok = await ADM("POST", "/admin/mail/verify-smtp");
    ok("N6i: „Sprawdź połączenie” OK → 200 i ostatni test w ustawieniach", vok.status === 200 && vok.data?.lastCheck?.ok === true, vok);
    ok("N6j: sprawdzenie połączenia niczego nie wysyła", sent.length === 0, sent.length);
  }

  // ------------------------------------------------------------------------------------------- N2
  const subjects: Record<string, string> = {};
  {
    // Odpowiedź nie czeka na SMTP: transport „wisi” 1500 ms.
    delayMs = 1500;
    const t0 = Date.now();
    const r = await ADM("POST", "/orders", internalBody());
    const elapsed = Date.now() - t0;
    ok("N2a: POST /orders → 201 bez czekania na SMTP (< 1000 ms przy transporcie wiszącym 1500 ms)", r.status === 201 && elapsed < 1000, { status: r.status, elapsed });
    ok("N2b: w chwili odpowiedzi mail jeszcze nie wyszedł (wysyłka po odpowiedzi)", sent.length === 0, sent.length);
    await __waitForOrderNotifications();
    delayMs = 0;
    const mails = mailsFor(r.data?.orderNumber);
    ok("N2c: POST /orders → dokładnie jeden mail na adres powiadomień", mails.length === 1 && mails[0].to.length === 1 && mails[0].to[0] === NOTIFY_TO, mails.map((m) => [m.to, m.subject]));
    subjects.internal = mails[0]?.subject ?? "";
    ok("N2d: temat „Nowe zlecenie ZL-…”", /^Nowe zlecenie ZL-/.test(subjects.internal), subjects.internal);
    ok("N2e: treść = mail wewnętrzny z odnośnikiem do karty (adres z konfiguracji, nie z Origin)", (mails[0]?.html ?? "").includes(`${APP}/orders/${r.data?.id}`) && !(mails[0]?.html ?? "").includes("crm.example.invalid") && (mails[0]?.html ?? "").includes("Wiadomość wewnętrzna"), mails[0]?.html?.slice(0, 200));
    const rows = notifyRows(r.data?.id);
    ok("N2f: w dzienniku zlecenia wpis „wysłano” z adresem", rows.length === 1 && JSON.parse(rows[0].newValue ?? "{}").status === "sent" && (rows[0].summary ?? "").includes(NOTIFY_TO), rows);
    const st = await ADM("GET", `/orders/${r.data?.id}/notify`);
    ok("N2g: GET /notify → sent, adres, czas", st.data?.last?.status === "sent" && st.data?.last?.to === NOTIFY_TO && !!st.data?.last?.at, st);
    const mlog = db.select().from(schema.mailLog).where(and(eq(schema.mailLog.entityType, "order"), eq(schema.mailLog.entityId, r.data?.id))).all();
    ok("N2h: mail_log ma wpis variant=notify", mlog.length === 1 && mlog[0].variant === "notify" && mlog[0].status === "sent", mlog);

    // Formularz publiczny — firma
    const pf = await PUB(publicBody());
    await __waitForOrderNotifications();
    const pfMails = mailsFor(pf.data?.orderNumber);
    ok("N2i: formularz publiczny (firma) → 201 i jeden mail", pf.status === 201 && pfMails.length === 1 && pfMails[0].to[0] === NOTIFY_TO, { pf, n: pfMails.length });
    ok("N2j: temat „Zgłoszenie od klienta ZL-…”", /^Zgłoszenie od klienta ZL-/.test(pfMails[0]?.subject ?? ""), pfMails[0]?.subject);

    // Formularz publiczny — osoba prywatna
    const pp = await PUB(personBody());
    await __waitForOrderNotifications();
    const ppMails = mailsFor(pp.data?.orderNumber);
    ok("N2k: formularz publiczny (osoba prywatna) → jeden mail „Zgłoszenie od klienta”", pp.status === 201 && ppMails.length === 1 && /^Zgłoszenie od klienta/.test(ppMails[0]?.subject ?? ""), { pp, s: ppMails.map((m) => m.subject) });

    // Wygrana z szansy
    const lead = makeLead("Wygrana");
    const w = await ADM("POST", `/leads/${lead.id}/win`, winBody);
    await __waitForOrderNotifications();
    const wMails = mailsFor(w.data?.orderNumber ?? "__brak__");
    ok("N2l: wygrana z szansy → 201 i jeden mail „Nowe zlecenie z szansy”", w.status === 201 && wMails.length === 1 && /^Nowe zlecenie z szansy ZL-/.test(wMails[0]?.subject ?? ""), { st: w.status, err: w.error, s: wMails.map((m) => m.subject) });

    // Akceptacja oferty
    const offerId = await makeSentOffer();
    const acc = await ADM("POST", `/offers/${offerId}/accept`);
    await __waitForOrderNotifications();
    const accNumber = acc.data?.created?.orderNumber ?? "__brak__";
    const aMails = mailsFor(accNumber);
    ok("N2m: akceptacja oferty → zlecenie i jeden mail „Nowe zlecenie”", acc.status === 200 && aMails.length === 1 && /^Nowe zlecenie ZL-/.test(aMails[0]?.subject ?? ""), { st: acc.status, err: acc.error, s: aMails.map((m) => m.subject) });

    ok("N2n: do klienta nic nie wyszło — wszystkie maile tylko na adres powiadomień", sent.every((m) => m.to.length === 1 && m.to[0] === NOTIFY_TO), sent.map((m) => m.to));
    ok("N2o: łącznie 5 maili dla 5 zleceń", sent.length === 5, sent.map((m) => m.subject));
  }

  // ------------------------------------------------------------------------------------------- N5 (brak dubli)
  {
    sent.length = 0;
    const r = await ADM("POST", "/orders", internalBody());
    const id = r.data?.id as number;
    const again1 = scheduleOrderNotification(id, { origin: "internal" });
    const again2 = scheduleOrderNotification(id, { origin: "internal" });
    ok("N5a: drugie zaplanowanie tego samego zlecenia (w trakcie) → pominięte", again1 === null && again2 === null);
    await __waitForOrderNotifications();
    const again3 = scheduleOrderNotification(id, { origin: "internal" });
    ok("N5b: po wysłaniu ponowne zaplanowanie → pominięte", again3 === null);
    await __waitForOrderNotifications();
    ok("N5c: jeden mail mimo trzech prób zaplanowania", mailsFor(r.data?.orderNumber).length === 1, mailsFor(r.data?.orderNumber).length);

    const cur = db.select().from(schema.orders).where(eq(schema.orders.id, id)).get();
    const st = await ADM("PATCH", `/orders/${id}/status`, { status: "in_progress", expectedUpdatedAt: cur?.updatedAt });
    await __waitForOrderNotifications();
    ok("N5d: zmiana statusu zlecenia nic nie wysyła", st.status === 200 && mailsFor(r.data?.orderNumber).length === 1, { st: st.status, err: st.error, n: mailsFor(r.data?.orderNumber).length });

    // Powtórka zgłoszenia publicznego (zerwane połączenie) → ten sam numer, bez drugiego maila.
    const body = publicBody();
    const first = await PUB(body, "10.88.0.1");
    const dup = await PUB(body, "10.88.0.1");
    await __waitForOrderNotifications();
    ok("N5e: powtórka zgłoszenia publicznego → ten sam numer i jeden mail", first.status === 201 && dup.data?.orderNumber === first.data?.orderNumber && mailsFor(first.data?.orderNumber).length === 1, { first: first.status, dup, n: mailsFor(first.data?.orderNumber).length });

    // Wygrana szansy, która ma już zlecenie → 409, bez maila.
    const lead = makeLead("Dubel");
    const w1 = await ADM("POST", `/leads/${lead.id}/win`, winBody);
    const w2 = await ADM("POST", `/leads/${lead.id}/win`, winBody);
    await __waitForOrderNotifications();
    ok("N5f: druga wygrana tej samej szansy → 409 i nadal jeden mail", w1.status === 201 && w2.status === 409 && mailsFor(w1.data?.orderNumber ?? "__").length === 1, { w1: w1.status, w2: w2.status });
  }

  // ------------------------------------------------------------------------------------------- N3 (zakres)
  {
    sent.length = 0;
    const s = await ADM("PUT", "/admin/mail/settings", { orderNotifyScope: "public" });
    ok("N3a: zakres „tylko od klientów” zapisany", s.status === 200 && s.data?.values?.orderNotifyScope === "public", s);
    const r = await ADM("POST", "/orders", internalBody());
    const lead = makeLead("Zakres");
    const w = await ADM("POST", `/leads/${lead.id}/win`, winBody);
    const p1 = await PUB(publicBody());
    await __waitForOrderNotifications();
    ok("N3b: zlecenie wewnętrzne i wygrana → bez maila", r.status === 201 && w.status === 201 && mailsFor(r.data?.orderNumber).length === 0 && mailsFor(w.data?.orderNumber ?? "__").length === 0, sent.map((m) => m.subject));
    ok("N3c: zgłoszenie od klienta → jeden mail", mailsFor(p1.data?.orderNumber).length === 1 && sent.length === 1, sent.map((m) => m.subject));
    await ADM("PUT", "/admin/mail/settings", { orderNotifyScope: "all" });
  }

  // ------------------------------------------------------------------------------------------- N4 (błąd SMTP + ponowienie)
  {
    sent.length = 0;
    failMode = "auth";
    const r = await ADM("POST", "/orders", internalBody());
    await __waitForOrderNotifications();
    const id = r.data?.id as number;
    ok("N4a: błąd SMTP nie psuje zapisu (201, zlecenie w bazie)", r.status === 201 && !!db.select().from(schema.orders).where(eq(schema.orders.id, id)).get(), r);
    const rows = notifyRows(id);
    const rec = JSON.parse(rows[0]?.newValue ?? "{}");
    ok("N4b: w dzienniku „nie wysłano” z komunikatem po ludzku i surowym tekstem", rows.length === 1 && rec.status === "failed" && /odrzucił login lub hasło/.test(rec.message ?? "") && /535/.test(rec.detail ?? ""), rows);
    ok("N4c: summary w dzienniku mówi, że nie wysłano", /^Nie wysłano powiadomienia/.test(rows[0]?.summary ?? ""), rows[0]?.summary);
    const st = await ADM("GET", `/orders/${id}/notify`);
    ok("N4d: GET /notify → failed z komunikatem", st.data?.last?.status === "failed" && /odrzucił/.test(st.data?.last?.message ?? ""), st);

    const retryFail = await ADM("POST", `/orders/${id}/notify/retry`);
    ok("N4e: ponowienie przy nadal złym haśle → 422 (nie 5xx, H1) i drugi wpis „nie wysłano”", retryFail.status === 422 && notifyRows(id).length === 2 && sent.length === 0, { retryFail, n: notifyRows(id).length });
    failMode = null;
    const retry = await ADM("POST", `/orders/${id}/notify/retry`);
    ok("N4f: ponowienie po naprawie → 200, jeden mail, wpis „wysłano” z autorem", retry.status === 200 && retry.data?.last?.status === "sent" && mailsFor(r.data?.orderNumber).length === 1 && retry.data?.last?.userLabel === `${P}adm`, retry);
    const retry2 = await ADM("POST", `/orders/${id}/notify/retry`);
    ok("N4g: drugie ponowienie po sukcesie → 409, bez maila", retry2.status === 409 && mailsFor(r.data?.orderNumber).length === 1, retry2);
    ok("N4h: lastOrderNotify = sent", lastOrderNotify(id)?.status === "sent");

    // SMTP nieskonfigurowane (brak hasła) → wpis „nie wysłano” z powodem, zlecenie zapisane.
    deleteSetting(MAIL_FIELDS.smtpPassword.dbKey);
    const r2 = await ADM("POST", "/orders", internalBody());
    await __waitForOrderNotifications();
    const rec2 = JSON.parse(notifyRows(r2.data?.id)[0]?.newValue ?? "{}");
    ok("N4i: bez hasła SMTP → zlecenie zapisane, w dzienniku „Skrzynka nadawcza nie jest skonfigurowana”", r2.status === 201 && rec2.status === "failed" && /nie jest skonfigurowana/.test(rec2.message ?? ""), rec2);
    set("smtpPassword", "tajne-haslo-testowe");

    // Ponowienie bez uprawnienia edycji zleceń → 403 (strażnik zakładek, jak ręczna wysyłka).
    const viewer = db.insert(schema.users).values({ email: `${P}view${Date.now()}@x.invalid`, passwordHash: "x", displayName: `${P}view`, role: "user", permissions: JSON.stringify({ orders: "view" }) }).returning().get() as User;
    const vApp = new Hono();
    vApp.use("*", async (c, next) => {
      c.set("user", viewer);
      return next();
    });
    vApp.use("*", tabPermissionGuard);
    vApp.route("/api/orders", ordersRoutes);
    const vRetry = await call(vApp, "POST", `/orders/${r2.data?.id}/notify/retry`);
    const vGet = await call(vApp, "GET", `/orders/${r2.data?.id}/notify`);
    ok("N4j: podgląd-only: GET /notify 200, ponowienie 403", vGet.status === 200 && vRetry.status === 403, { vGet: vGet.status, vRetry: vRetry.status });
  }

  // ------------------------------------------------------------------------------------------- M11
  {
    const bad = await ADM("PUT", "/admin/mail/settings", { orderNotifyTo: "a@b.pl\u0000" });
    ok("M11: adres powiadomień ze znakiem NUL → 400", bad.status === 400, bad);
  }

  // ------------------------------------------------------------------------------------------- M1
  {
    const badUrl = await ADM("PUT", "/admin/mail/settings", { appUrl: "javascript:alert(1)" });
    const pathUrl = await ADM("PUT", "/admin/mail/settings", { appUrl: "https://app.alfa.invalid/logowanie" });
    ok("M1a: adres aplikacji — javascript: i ścieżka → 400", badUrl.status === 400 && pathUrl.status === 400, { badUrl, pathUrl });
    const goodUrl = await ADM("PUT", "/admin/mail/settings", { appUrl: `${APP}/` });
    ok("M1b: adres aplikacji zapisany jako sam origin, w odpowiedzi appBaseUrl", goodUrl.status === 200 && goodUrl.data?.values?.appUrl === APP && goodUrl.data?.appBaseUrl === APP, goodUrl.data?.values?.appUrl);

    sent.length = 0;
    __resetPublicIntakeLimits();
    const p1 = await callHostile(pub, "POST", "/public/order-intake", publicBody(), "10.99.0.1");
    const i1 = await callHostile(authed, "POST", "/orders", internalBody());
    const lead = makeLead("M1");
    const w1 = await callHostile(authed, "POST", `/leads/${lead.id}/win`, winBody);
    const offerId = await makeSentOffer();
    const a1 = await callHostile(authed, "POST", `/offers/${offerId}/accept`);
    await __waitForOrderNotifications();
    ok("M1c: 4 drogi (publiczny, POST /orders, wygrana, oferta) z wrogimi nagłówkami → 4 maile", p1.status === 201 && i1.status === 201 && w1.status === 201 && a1.status === 200 && sent.length === 4, { p1: p1.status, i1: i1.status, w1: w1.status, a1: a1.status, n: sent.length });
    ok("M1d: żaden z nich nie zawiera obcej domeny (Origin/Host/X-Forwarded-Host/Referer)", sent.length === 4 && sent.every((m) => !hasEvil(m)), sent.filter(hasEvil).map((m) => m.html.match(/[^"]*evil[^"]*/)?.[0]));
    const pMail = mailsFor(p1.data?.orderNumber)[0];
    const pId = orderIdByNumber(p1.data?.orderNumber);
    ok("M1e: zgłoszenie publiczne — link do karty i logo z adresu aplikacji", !!pMail && pMail.html.includes(`${APP}/orders/${pId}`) && pMail.html.includes(`src="${APP}/alfa-logo-mail.png"`), pMail?.html.match(/href="[^"]*orders[^"]*"/)?.[0]);
    ok("M1f: zgłoszenie publiczne — oznaczenie i kwoty „do ustalenia”", !!pMail && pMail.text.includes("Zgłoszenie od klienta z formularza") && pMail.text.includes("Abonament netto/mies.: do ustalenia"));

    // Bez adresu aplikacji: mail bez linków do aplikacji i bez zdalnego logo — mimo nagłówków.
    deleteSetting(MAIL_FIELDS.appUrl.dbKey);
    sent.length = 0;
    const p2 = await callHostile(pub, "POST", "/public/order-intake", publicBody(), "10.99.0.2");
    const i2 = await callHostile(authed, "POST", "/orders", internalBody());
    await __waitForOrderNotifications();
    ok("M1g: bez adresu aplikacji — 2 maile, bez obcej domeny", sent.length === 2 && sent.every((m) => !hasEvil(m)), sent.map((m) => m.subject));
    ok("M1h: bez adresu aplikacji — bez <img> i bez przycisku do CRM", sent.every((m) => !/<img\b/i.test(m.html) && !m.html.includes("Otwórz zlecenie w CRM")));
    ok("M1i: bez adresu aplikacji — dopisek „Otwórz zlecenie w aplikacji: ZL-…”", (mailsFor(p2.data?.orderNumber)[0]?.text ?? "").includes(`Otwórz zlecenie w aplikacji: ${p2.data?.orderNumber}`) && (mailsFor(i2.data?.orderNumber)[0]?.html ?? "").includes(`Otwórz zlecenie w aplikacji: ${i2.data?.orderNumber}`));
    const st = await ADM("GET", "/admin/mail/settings");
    ok("M1j: GET ustawień — appBaseUrl pusty (front pokazuje ostrzeżenie)", st.data?.appBaseUrl === "", st.data?.appBaseUrl);

    // Ponowienie i testy z panelu z wrogimi nagłówkami (trasy za logowaniem, ale wysyłka automatyczna).
    set("appUrl", APP);
    sent.length = 0;
    failMode = "auth";
    const f = await ADM("POST", "/orders", internalBody());
    await __waitForOrderNotifications();
    failMode = null;
    const rr = await callHostile(authed, "POST", `/orders/${f.data?.id}/notify/retry`);
    __resetTestOrderRateLimit();
    const tn = await callHostile(authed, "POST", "/admin/mail/test-notify");
    __resetTestOrderRateLimit();
    const to = await callHostile(authed, "POST", "/admin/mail/test-order/send", { variant: "public" });
    const pv = await callHostile(authed, "POST", "/admin/mail/test-order/preview", { variant: "lead" });
    ok("M1k: ponowienie, testowe powiadomienie, testowe zlecenie → 3 maile bez obcej domeny", rr.status === 200 && tn.status === 200 && to.status === 200 && sent.length === 3 && sent.every((m) => !hasEvil(m)), { rr: rr.status, tn: tn.status, to: to.status, n: sent.length });
    ok("M1l: podgląd testowego zlecenia bez obcej domeny, z adresem aplikacji", pv.status === 200 && !/evil/.test(pv.data?.html ?? "") && (pv.data?.html ?? "").includes(`${APP}/orders"`));
  }

  // ------------------------------------------------------------------------------------------- M2
  {
    sent.length = 0;
    delayMs = 300;
    const r = await ADM("POST", "/orders", internalBody());
    const id = r.data?.id as number;
    const rowsNow = notifyRows(id);
    ok("M2a: wpis „w toku” w dzienniku zaraz po odpowiedzi, przed wysyłką", rowsNow.length === 1 && JSON.parse(rowsNow[0].newValue ?? "{}").status === "pending" && sent.length === 0, rowsNow);
    const st = await ADM("GET", `/orders/${id}/notify`);
    ok("M2b: GET /notify w trakcie → inFlight, last=pending", st.data?.inFlight === true && st.data?.last?.status === "pending", st.data);
    await __waitForOrderNotifications();
    delayMs = 0;
    ok("M2c: po wysyłce TEN SAM wiersz → sent (jeden wpis)", notifyRows(id).length === 1 && JSON.parse(notifyRows(id)[0].newValue ?? "{}").status === "sent");

    // Zlecenia bez automatycznej próby (powiadomienia chwilowo wyłączone) — do symulacji restartu.
    await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: false });
    const o2 = await ADM("POST", "/orders", internalBody());
    const o3 = await ADM("POST", "/orders", internalBody());
    const o4 = await ADM("POST", "/orders", internalBody());
    const o5 = await ADM("POST", "/orders", internalBody());
    await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: true });
    await __waitForOrderNotifications();
    const pending = (orderId: number, boot: string, createdAt?: string) =>
      db
        .insert(schema.activityLog)
        .values({
          entityType: "order", entityId: orderId, action: "note_added", field: "order_notify",
          newValue: JSON.stringify({ status: "pending", to: NOTIFY_TO, origin: "internal", message: null, detail: null, boot }),
          summary: "Wysyłam powiadomienie o nowym zleceniu…",
          ...(createdAt ? { createdAt } : {}),
        })
        .run();
    pending(o2.data?.id, "dead0000"); // proces sprzed restartu
    const st2 = await ADM("GET", `/orders/${o2.data?.id}/notify`);
    ok("M2d: wpis „w toku” sprzed restartu → „nie wysłano — przerwane”, inFlight=false, Ponów dostępne", st2.data?.last?.status === "failed" && st2.data?.last?.interrupted === true && /przerwana/.test(st2.data?.last?.message ?? "") && st2.data?.inFlight === false && st2.data?.retryBlocked === null, st2.data);
    ok("M2e: w dzienniku ten sam wiersz przestawiony na failed", notifyRows(o2.data?.id).length === 1 && JSON.parse(notifyRows(o2.data?.id)[0].newValue ?? "{}").status === "failed");
    const rr = await ADM("POST", `/orders/${o2.data?.id}/notify/retry`);
    ok("M2f: „Ponów” po przerwaniu → 200 i jeden mail", rr.status === 200 && mailsFor(o2.data?.orderNumber).length === 1, rr);
    const tenMinAgo = new Date(Date.now() - 10 * 60_000).toISOString().replace("T", " ").slice(0, 19);
    pending(o3.data?.id, __ORDER_NOTIFY_BOOT_ID, tenMinAgo);
    ok("M2g: wpis „w toku” tego procesu starszy niż 3 min (bez wysyłki w pamięci) → przerwane", lastOrderNotify(o3.data?.id)?.status === "failed");
    pending(o4.data?.id, __ORDER_NOTIFY_BOOT_ID);
    ok("M2h: świeży wpis „w toku” tego procesu → dalej w toku (nie przerywamy zbyt wcześnie)", lastOrderNotify(o4.data?.id)?.status === "pending");
    pending(o5.data?.id, "dead0001");
    const swept = sweepInterruptedOrderNotifications(true);
    ok("M2i: zbiorcze domknięcie przy pierwszym użyciu modułu łapie osierocone wpisy", swept >= 1 && JSON.parse(notifyRows(o5.data?.id)[0]?.newValue ?? "{}").status === "failed", swept);
    const dup = scheduleOrderNotification(o5.data?.id, { origin: "internal" });
    ok("M2j: przerwana próba liczy się jako próba — brak drugiej automatycznej wysyłki", dup === null);
  }

  // ------------------------------------------------------------------------------------------- M3
  {
    const v1 = await ADM("POST", "/admin/mail/verify-smtp");
    let g = await ADM("GET", "/admin/mail/settings");
    ok("M3a: po „Sprawdź połączenie” — ostatni test aktualny", v1.status === 200 && g.data?.lastCheck?.ok === true && g.data?.lastCheck?.stale === false, g.data?.lastCheck);
    await ADM("PUT", "/admin/mail/settings", { smtpPassword: "zle-haslo" });
    g = await ADM("GET", "/admin/mail/settings");
    ok("M3b: zmiana hasła → „nie testowano po zmianie” (stale)", g.data?.lastCheck?.stale === true, g.data?.lastCheck);
    await ADM("PUT", "/admin/mail/settings", { smtpPassword: "tajne-haslo-testowe" });
    g = await ADM("GET", "/admin/mail/settings");
    ok("M3c: powrót do tej samej konfiguracji → wynik znów aktualny", g.data?.lastCheck?.stale === false, g.data?.lastCheck);
    await ADM("PUT", "/admin/mail/settings", { fromName: "Inna nazwa nadawcy" });
    g = await ADM("GET", "/admin/mail/settings");
    ok("M3d: zmiana nazwy nadawcy nie unieważnia testu", g.data?.lastCheck?.stale === false);
    failMode = "refused";
    const vf = await ADM("POST", "/admin/mail/verify-smtp");
    failMode = null;
    await ADM("PUT", "/admin/mail/settings", { smtpPort: 4126 });
    g = await ADM("GET", "/admin/mail/settings");
    ok("M3e: test nieudany, potem poprawka portu → czerwony wynik oznaczony jako nieaktualny", vf.status === 400 && g.data?.lastCheck?.ok === false && g.data?.lastCheck?.stale === true, g.data?.lastCheck);
    await ADM("PUT", "/admin/mail/settings", { smtpPort: 4125 });
  }

  // ------------------------------------------------------------------------------------------- M4
  {
    sent.length = 0;
    await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: false });
    const never = await ADM("POST", "/orders", internalBody());
    await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: true });
    const r1 = await ADM("POST", `/orders/${never.data?.id}/notify/retry`);
    ok("M4a: „Ponów” dla zlecenia bez próby powiadomienia → 409, nic nie wychodzi", r1.status === 409 && /nie było powiadomienia/.test(r1.error ?? "") && sent.length === 0, r1);

    failMode = "auth";
    const f = await ADM("POST", "/orders", internalBody());
    await __waitForOrderNotifications();
    failMode = null;
    await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: false });
    const r2 = await ADM("POST", `/orders/${f.data?.id}/notify/retry`);
    const g2 = await ADM("GET", `/orders/${f.data?.id}/notify`);
    ok("M4b: nieudane + powiadomienia wyłączone → 409, karta zna powód", r2.status === 409 && /wyłączone/.test(r2.error ?? "") && /wyłączone/.test(g2.data?.retryBlocked ?? "") && sent.length === 0, { r2, rb: g2.data?.retryBlocked });
    await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: true, orderNotifyScope: "public" });
    const r3 = await ADM("POST", `/orders/${f.data?.id}/notify/retry`);
    ok("M4c: nieudane wewnętrzne + zakres „tylko od klientów” → 409", r3.status === 409 && /zgłoszenia od klientów/.test(r3.error ?? "") && sent.length === 0, r3);
    await ADM("PUT", "/admin/mail/settings", { orderNotifyScope: "all" });
    const r4 = await ADM("POST", `/orders/${f.data?.id}/notify/retry`);
    ok("M4d: po przywróceniu włącznika i zakresu → 200, jeden mail", r4.status === 200 && mailsFor(f.data?.orderNumber).length === 1, r4);
  }

  // ------------------------------------------------------------------------------------------- B (testowe zlecenie)
  {
    const count = (t: "orders" | "objects" | "contractors") =>
      (db.$client.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    const before = { orders: count("orders"), objects: count("objects"), contractors: count("contractors") };
    const actBefore = (db.$client.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE entity_type IN ('order','object','contractor')").get() as { n: number }).n;
    const mailLogBefore = (db.$client.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE variant = 'test'").get() as { n: number }).n;
    // Niezależne od włączników: powiadomienia i ręczna wysyłka WYŁĄCZONE.
    await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: false, sendEnabled: false });
    sent.length = 0;

    const expect: Record<string, { subject: RegExp; must: string[] }> = {
      internal: { subject: /^\[TEST\] Nowe zlecenie ZL-TEST-0001 — /, must: ["Abonament netto/mies.: 1290,00 zł", "Dzierżawa netto/mies.: 350,00 zł", "Długość umowy: 36 mies.", "Przykładowa Firma Sp. z o.o.", "1234563218", "Magazyn Przykładowy (TEST)", "Kamery 8 szt.", "Anna Testowa", "faktury@przykladowa-firma.example", "VT/TEST/0001",
        // Migracja 0128 (D2): przykładowe wdrożenie jednorazowe i jego udział w „Wartość łączna”.
        "Wdrożenie jednorazowo: 4500,00 zł netto (wg oferty VT/TEST/0001)", "(abonament × 36 mies. + dzierżawa × 36 mies. + wdrożenie jednorazowo)"] },
      public: { subject: /^\[TEST\] Zgłoszenie od klienta ZL-TEST-0001 — /, must: ["Zgłoszenie od klienta z formularza", "do ustalenia", "Wdrożenie jednorazowo: do ustalenia"] },
      lead: { subject: /^\[TEST\] Nowe zlecenie z szansy ZL-TEST-0001 — /, must: ["wdrożenie: nowy obiekt", "oferta V-Tools VT/TEST/0001"] },
    };
    for (const variant of ["internal", "public", "lead"] as const) {
      const pv = await ADM("POST", "/admin/mail/test-order/preview", { variant });
      __resetTestOrderRateLimit();
      const sd = await ADM("POST", "/admin/mail/test-order/send", { variant });
      const m = sent[sent.length - 1];
      const e = expect[variant];
      ok(`B-${variant}a: podgląd → 200, temat z [TEST], znacznik testu, domyślny adresat = adres powiadomień`, pv.status === 200 && e.subject.test(pv.data?.subject ?? "") && (pv.data?.html ?? "").includes("TEST — przykładowe zlecenie") && pv.data?.defaultTo === NOTIFY_TO, { st: pv.status, s: pv.data?.subject, to: pv.data?.defaultTo });
      ok(`B-${variant}b: wysyłka → 200, jeden mail na adres powiadomień, treść = podgląd`, sd.status === 200 && m?.to.join() === NOTIFY_TO && m?.subject === pv.data?.subject && m?.html === pv.data?.html, { st: sd.status, err: sd.error, to: m?.to });
      ok(`B-${variant}c: treść wariantu`, e.must.every((x) => (m?.text ?? "").includes(x) || (m?.html ?? "").includes(x)), e.must.filter((x) => !(m?.text ?? "").includes(x) && !(m?.html ?? "").includes(x)));
      ok(`B-${variant}d: link do LISTY zleceń (nie do nieistniejącej karty)`, (m?.html ?? "").includes(`href="${APP}/orders"`) && !new RegExp(`${APP}/(orders|objects)/\\d`).test(m?.html ?? ""));
    }
    __resetTestOrderRateLimit();
    const other = await ADM("POST", "/admin/mail/test-order/send", { variant: "internal", to: " inny.adres@example.invalid " });
    ok("B1: inny adres na jeden raz → wysłane właśnie tam", other.status === 200 && sent[sent.length - 1]?.to.join() === "inny.adres@example.invalid" && other.data?.to === "inny.adres@example.invalid", other);
    const g = await ADM("GET", "/admin/mail/settings");
    ok("B2: inny adres NIE nadpisuje adresu powiadomień", g.data?.values?.orderNotifyTo === NOTIFY_TO);
    const nSent = sent.length;
    __resetTestOrderRateLimit();
    const two = await ADM("POST", "/admin/mail/test-order/send", { variant: "internal", to: "a@x.invalid, b@x.invalid" });
    __resetTestOrderRateLimit();
    const nul = await ADM("POST", "/admin/mail/test-order/send", { variant: "internal", to: "a@x.invalid\u0000" });
    const arr = await ADM("POST", "/admin/mail/test-order/send", { variant: "internal", to: ["a@x.invalid", "b@x.invalid"] });
    const badVariant = await ADM("POST", "/admin/mail/test-order/send", { variant: "hack" });
    ok("B3: dwa adresy / znak sterujący / tablica / nieznany wariant → 400, nic nie wychodzi", two.status === 400 && nul.status === 400 && arr.status === 400 && badVariant.status === 400 && sent.length === nSent, { two: two.status, nul: nul.status, arr: arr.status, bv: badVariant.status });

    __resetTestOrderRateLimit();
    const l1 = await ADM("POST", "/admin/mail/test-order/send", { variant: "internal" });
    const l2 = await ADM("POST", "/admin/mail/test-order/send", { variant: "internal" });
    ok("B4: limit częstotliwości — druga wysyłka od razu → 429, bez maila", l1.status === 200 && l2.status === 429 && sent.length === nSent + 1, { l1: l1.status, l2: l2.status });

    // Retest runda 3 (S2): `/test-smtp` (dowolny adresat) objęty TYM SAMYM limitem — po testowym zleceniu od razu → 429.
    const smtpAfter = await ADM("POST", "/admin/mail/test-smtp", { to: "dowolny1@evil.invalid" });
    ok("B4b (S2): test SMTP tuż po testowym zleceniu → 429 (wspólny limit), bez maila", smtpAfter.status === 429 && sent.length === nSent + 1, { st: smtpAfter.status, e: smtpAfter.error });
    __resetTestOrderRateLimit();
    const s1 = await ADM("POST", "/admin/mail/test-smtp", { to: "dowolny2@evil.invalid" });
    const s2 = await ADM("POST", "/admin/mail/test-smtp", { to: "dowolny3@evil.invalid" });
    ok("B4c (S2): dwa testy SMTP od razu → 200 i 429, jeden mail", s1.status === 200 && s2.status === 429 && sent.length === nSent + 2, { s1: s1.status, s2: s2.status, e: s1.error });
    // Szablon powiadomienia „fluid hybrid” (S5): atrybut 640 dla Worda, w stylu 100% + max-width — bez poziomego przewijania na 390 px.
    const lastHtml = sent.find((m) => /ZL-TEST/.test(m.subject))?.html ?? "";
    ok("B4d (S5): mail testowego zlecenia — tabela width=\"640\" z „width:100%;max-width:640px”, bez sztywnego „width:640px”",
      /width="640"[^>]*width:100%;max-width:640px/.test(lastHtml) && !/[^-]width:640px/.test(lastHtml), lastHtml.slice(0, 200));

    // Bez adresu powiadomień → adres zalogowanego admina.
    __resetTestOrderRateLimit();
    await ADM("PUT", "/admin/mail/settings", { orderNotifyTo: "" });
    const adm = await ADM("POST", "/admin/mail/test-order/send", { variant: "lead" });
    ok("B5: pusty adres powiadomień → domyślnie adres admina", adm.status === 200 && sent[sent.length - 1]?.to.join() === admin.email, { st: adm.status, to: sent[sent.length - 1]?.to });
    await ADM("PUT", "/admin/mail/settings", { orderNotifyTo: NOTIFY_TO });

    // Bez skrzynki: wysyłka zablokowana z wyjaśnieniem, podgląd działa.
    deleteSetting(MAIL_FIELDS.smtpPassword.dbKey);
    __resetTestOrderRateLimit();
    const nos = await ADM("POST", "/admin/mail/test-order/send", { variant: "internal" });
    const nop = await ADM("POST", "/admin/mail/test-order/preview", { variant: "public" });
    ok("B6: bez skrzynki — wysyłka 400 „nie jest skonfigurowana”, podgląd 200", nos.status === 400 && /nie jest skonfigurowana/.test(nos.error ?? "") && nop.status === 200, { nos, nop: nop.status });
    set("smtpPassword", "tajne-haslo-testowe");

    // Uprawnienia: tylko admin.
    const plain = db.insert(schema.users).values({ email: `${P}user${Date.now()}@x.invalid`, passwordHash: "x", displayName: `${P}user`, role: "user", permissions: JSON.stringify({ orders: "edit" }) }).returning().get() as User;
    const uApp = new Hono();
    uApp.use("*", async (c, next) => {
      c.set("user", plain);
      return next();
    });
    uApp.route("/api/admin/mail", adminMailRoutes);
    const up = await call(uApp, "POST", "/admin/mail/test-order/preview", { variant: "internal" });
    const us = await call(uApp, "POST", "/admin/mail/test-order/send", { variant: "internal", to: "x@x.invalid" });
    ok("B7: nie-admin → 403 na podgląd i wysyłkę", up.status === 403 && us.status === 403, { up: up.status, us: us.status });

    // Testowe powiadomienie (sekcja 3) = ta sama funkcja, wariant „z biura”.
    __resetTestOrderRateLimit();
    const tn = await ADM("POST", "/admin/mail/test-notify");
    ok("B8: „Wyślij testowe powiadomienie” = testowe zlecenie „z biura” na adres powiadomień", tn.status === 200 && /^\[TEST\] Nowe zlecenie ZL-TEST-0001/.test(sent[sent.length - 1]?.subject ?? "") && sent[sent.length - 1]?.to.join() === NOTIFY_TO);

    const after = { orders: count("orders"), objects: count("objects"), contractors: count("contractors") };
    const actAfter = (db.$client.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE entity_type IN ('order','object','contractor')").get() as { n: number }).n;
    ok("B9: zero zapisów w CRM — tyle samo zleceń, obiektów, kontrahentów i wpisów ich dziennika", JSON.stringify(before) === JSON.stringify(after) && actBefore === actAfter, { before, after, actBefore, actAfter });
    const mailLogAfter = (db.$client.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE variant = 'test'").get() as { n: number }).n;
    ok("B10: każda wysyłka w historii jako „Testowy” (mail_log.variant = test)", mailLogAfter - mailLogBefore === 8, mailLogAfter - mailLogBefore); // 7 + test SMTP z B4c (S2)
    await ADM("PUT", "/admin/mail/settings", { orderNotifyEnabled: true });
  }
} catch (err) {
  console.error(err);
  failures++;
} finally {
  __setMailTransportForTests(null);
  for (const f of Object.values(MAIL_FIELDS)) deleteSetting(f.dbKey);
}

console.log(failures === 0 ? "\nWszystkie asercje OK." : `\n${failures} asercji nie przeszło.`);
process.exit(failures === 0 ? 0 : 1);
