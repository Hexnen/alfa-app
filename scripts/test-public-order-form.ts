/**
 * Formularz zgłoszeń na stronie (`/formularz/zlecenie` → `POST /api/public/order-intake`) — 2026-11-30.
 * Raport: docs/FORMULARZ-PUBLICZNY-2026-11-30.md.
 *
 *   PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH MF_OFFLINE=1 \
 *     npx tsx scripts/test-on-copy.ts scripts/test-public-order-form.ts
 *
 * Tylko na KOPII bazy (test-on-copy) — fikstur nie sprząta (prefiks __PUB_FORM__).
 *
 *  P1  otwarcie formularza: znacznik, nazwa firmy, klauzula RODO z wersją;
 *  P2  pola wewnętrzne wysłane wprost (kwoty, umowa, dzierżawa, V-Tools, wystawca, megafony, internet, okresy,
 *      status, szansa, handlowiec, obiekt) są ignorowane — nie trafiają do zlecenia, obiektu ani kontrahenta;
 *  P3  zgłoszenie oznaczone (dziennik `public_intake` → `publicIntake` na liście i karcie) + zgoda RODO (czas, wersja);
 *  P4  antyspam: pole-pułapka, za szybko, brak / podrobiony / przeterminowany / zużyty znacznik, link w nazwie —
 *      jedna ogólna odmowa bez zdradzania reguły, nic nie powstaje, log bez danych osobowych;
 *  P5  poprawka błędu walidacji tym samym znacznikiem przechodzi; powtórka tego samego zgłoszenia = ten sam numer;
 *  P6  brak zgody RODO → 400 z komunikatem;
 *  P7  limit per IP (z odmowami antyspamowymi) i drugi adres IP bez blokady;
 *  P8  osoba prywatna (bez NIP-u) — zlecenie bez kontrahenta i obiektu, oznaczone;
 *  P9  karta, lista i podgląd maila dla zlecenia bez kwot — bez „0 zł”;
 *  P10 limit rozmiaru treści.
 *
 * Naprawy po retescie 2026-11-30 (docs/RETEST-2026-11-30.md, „Naprawy — formularz publiczny”):
 *  R1  zlecenie osoby prywatnej da się edytować (PUT z pustym NIP-em), kwoty zapisują się; NIP firmy podpina kontrahenta;
 *  R2  linki w uwagach: jeden adres = jeden link, 2–5 przechodzi, nadmiar = błąd pola (nie odmowa), bez zjadania limitu i znacznika;
 *  R3  limit globalny = podwyższona ostrożność (nie odmowa), twardy sufit z kontaktem, znaczniki tylko per IP, ostrzeżenia dla admina;
 *  R4  deduplikacja tylko ponowienia (znacznik / identyczna treść); inne zgłoszenie = nowe zlecenie + adnotacja „możliwy duplikat”;
 *  R5  spółka-administrator: zapis tylko istniejącej spółki, podgląd klauzuli;
 *  R9  znacznik jednorazowy także po restarcie (skrót w dzienniku zlecenia);
 *  R11 telefon z „wew.” przechodzi (numer wewnętrzny w uwagach);
 *  R12 telefon/e-mail formularza w ustawieniach walidowane;
 *  RH  link do lokalizacji tylko z Map Google.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { db, schema, sqliteRaw } from "../src/db/index.js";
import ordersRoutes from "../src/routes/orders.js";
import publicRoutes, { __resetPublicIntakeLimits, __setPublicIntakeLimits } from "../src/routes/public.js";
import { ensurePublicFormController } from "./lib/public-form-controller.js";
import adminCompanyRoutes from "../src/routes/admin-company.js";
import { deleteSetting, setSetting } from "../src/lib/settings.js";
import { __resetFormTokens } from "../src/lib/public-intake-guard.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { validateNIP } from "../src/utils/nip.js";
import { todayIso } from "../src/lib/object-services.js";
import { issueFormToken } from "../src/lib/public-intake-guard.js";
import type { User } from "../src/db/schema.js";

// Retest runda 3 (S1): formularz publiczny wymaga jawnie wybranego administratora danych (inaczej 503).
ensurePublicFormController();

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1200)}`}`);
  if (!cond) failures++;
}

const P = "__PUB_FORM__";
const TODAY = todayIso();
type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; [k: string]: any };

const admin = db
  .insert(schema.users)
  .values({ email: `${P}adm${Date.now()}@x.invalid`, passwordHash: "x", displayName: `${P}adm`, role: "admin", permissions: "{}" })
  .returning()
  .get() as User;

const pub = new Hono();
pub.route("/api/public", publicRoutes);
const authed = new Hono();
authed.use("*", async (c, next) => {
  c.set("user", admin);
  return next();
});
authed.use("*", tabPermissionGuard);
authed.route("/api/orders", ordersRoutes);
authed.route("/api/admin/company", adminCompanyRoutes);

async function PUB(method: string, path: string, body?: unknown, ip = "10.1.1.1", raw?: string): Promise<Res> {
  const res = await pub.request(`/api/public${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": ip,
      // Przeglądarka zawsze wysyła długość treści — bez niej `bodyLimit` czytałby strumień (test przez app.request).
      ...(raw !== undefined ? { "Content-Length": String(Buffer.byteLength(raw)) } : {}),
    },
    ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, ...(json ?? {}) } as Res;
}
async function ADM(path: string, method = "GET", body?: unknown, prefix = "/api/orders"): Promise<Res> {
  const res = await authed.request(`${prefix}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, ...(json ?? {}) } as Res;
}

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

/** Znacznik „sprzed minuty” — człowiek wypełniał formularz. */
const token = () => issueFormToken(Date.now() - 60_000);
let seq = 0;
const base = (extra: Record<string, unknown> = {}) => {
  seq++;
  return {
    customerType: "firma",
    requesterName: "Jan Klient", requesterPhone: "600 111 222", requesterEmail: `jan${seq}@klient.invalid`,
    payerName: `${P} Firma ${seq}`, payerNip: nip(), payerInvoiceEmail: `faktury${seq}@klient.invalid`,
    objectName: `${P} Magazyn ${seq}`, objectAddress: "ul. Długa 5", objectCity: "Radom",
    contactPerson: "Jan Klient", contactPhone: "600 111 222",
    isCameraInstallation: true, cameraCount: 6, videoReception: true, interventionGroup: true,
    serviceStartDate: TODAY, notes: "Proszę o kontakt po 15.",
    formToken: token(), website: "", rodoConsent: true, rodoVersion: "",
    ...extra,
  };
};
const orderByNumber = (n: string | undefined) => db.select().from(schema.orders).where(eq(schema.orders.orderNumber, n ?? "")).get();
const countOrders = () => db.select({ id: schema.orders.id }).from(schema.orders).all().length;
const GENERIC = /Nie udało się wysłać zgłoszenia — spróbuj ponownie/;
const isRejected = (r: Res) => r.status === 400 && r.code === "PUBLIC_INTAKE_REJECTED" && GENERIC.test(r.error ?? "");
const leaksMechanism = (r: Res) => /pułapk|honeypot|znacznik|token|za szybk|link|website/i.test(r.error ?? "");

// Przechwycenie logu odmów (bez danych osobowych).
const warnLog: string[] = [];
const origWarn = console.warn;
console.warn = (...a: unknown[]) => {
  warnLog.push(a.map(String).join(" "));
};

__resetPublicIntakeLimits();

// --------------------------------------------------------------------------------------------- P1
const start = await PUB("GET", "/order-intake/start");
ok("P1a: start → 200 ze znacznikiem", start.status === 200 && typeof start.data?.token === "string" && start.data.token.split(".").length === 3, start);
ok("P1b: start → nazwa firmy do nagłówka", typeof start.data?.company?.name === "string" && start.data.company.name.length > 0, start.data?.company);
ok(
  "P1c: start → klauzula RODO (administrator, prawa, UODO) z wersją 12 hex",
  /Administratorem Twoich danych osobowych jest/.test(start.data?.rodo?.text ?? "") &&
    /Prezesa Urzędu Ochrony Danych Osobowych/.test(start.data?.rodo?.text ?? "") &&
    /^[0-9a-f]{12}$/.test(start.data?.rodo?.version ?? "") &&
    !/\{(administrator|adres|nip|krs|kontakt)\}/.test(start.data?.rodo?.text ?? ""),
  start.data?.rodo
);
const rodoVersion: string = start.data?.rodo?.version ?? "";

// --------------------------------------------------------------------------------------------- P2 + P3
const internal = {
  monthlyAmount: 999, monthlyGi: 100, monthlyOfi: 50, contractLengthMonths: 36, rentalAmount: 250, rentalLengthMonths: 24,
  vtoolsOfferNumber: "VT/HACK/1", invoiceIssuer: "ALFA GROUP S SP Z O.O.", megaphoneCount: 4, internetIncluded: true,
  objectServices: [{ service: "gi", startDate: TODAY }, { service: "ofi", startDate: TODAY }],
  status: "completed", salespersonId: 1, leadId: 1, objectId: 1, payerContractorId: 1, createObject: false,
  contractorEmail: "inny@hack.invalid", contractorPhone: "999999999",
  // Migracja 0128: wdrożenie i „sam montaż” to też decyzje biura — z formularza publicznego zawsze ignorowane.
  setupAmount: 9999, setupNote: "wg oferty HACK", noSubscription: true,
};
const good = await PUB("POST", "/order-intake", base({ ...internal, rodoVersion }));
const row = orderByNumber(good.data?.orderNumber);
ok("P2a: zgłoszenie z polami wewnętrznymi wprost → 201 (pola zignorowane, nie błąd)", good.status === 201 && !!row, good);
ok(
  "P2b: zlecenie BEZ kwot, umowy, dzierżawy, nr V-Tools, wystawcy, megafonów i „internetu w cenie”",
  !!row &&
    row.monthlyAmount == null && row.contractLengthMonths == null && row.rentalAmount == null && row.rentalLengthMonths == null &&
    row.vtoolsOfferNumber == null && row.invoiceIssuer == null && row.megaphoneCount == null && row.internetIncluded === false,
  row
);
ok("P2b2: zgłoszenie publiczne bez wdrożenia i bez „sam montaż” (pola wewnętrzne, kwoty do ustalenia przez biuro)",
  !!row && row.setupAmount == null && row.setupNote == null && row.noSubscription === false, row);
ok("P2c: status „new”, bez szansy i handlowca, z NOWYM obiektem (nie obiekt 1)", !!row && row.status === "new" && row.leadId == null && row.salespersonId == null && row.objectId != null && row.objectId !== 1, row);
const services = (row?.objectServices as { service: string; cameraCount?: number | null }[] | null) ?? [];
ok(
  "P2d: okresy usług tylko z odpowiedzi klienta (kamery 6 + wideorecepcja), bez GI/OFI z body",
  services.length === 2 && services.some((s) => s.service === "kamery" && s.cameraCount === 6) && services.some((s) => s.service === "wideorecepcja"),
  services
);
const obj = row?.objectId ? db.select().from(schema.objects).where(eq(schema.objects.id, row.objectId)).get() : undefined;
ok(
  "P2e: obiekt `pending` bez kwot (ZDW/OFI/GI/dzierżawa puste), bez GI/OFI",
  !!obj && obj.status === "pending" && obj.monthlyZdw == null && obj.monthlyOfi == null && obj.monthlyGi == null && obj.monthlyRental == null && !obj.hasGi && !obj.hasOfi,
  obj
);
const ctr = row?.payerContractorId ? db.select().from(schema.contractors).where(eq(schema.contractors.id, row.payerContractorId)).get() : undefined;
ok("P2f: nowy kontrahent: e-mail = mail do faktur (nie `contractorEmail` z body), bez telefonu z body", !!ctr && ctr.email === row?.payerInvoiceEmail && ctr.phone == null, ctr);
ok("P2g: grupa interwencyjna zostaje flagą zlecenia (klient o nią prosi)", row?.interventionGroup === true, row?.interventionGroup);

const logs = row ? db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "order"), eq(schema.activityLog.entityId, row.id))).all() : [];
const intakeLog = logs.find((l) => l.field === "public_intake");
const rodoLog = logs.find((l) => l.field === "rodo_consent");
ok("P3a: dziennik zlecenia: „Zgłoszenie klienta z formularza na stronie — … uzupełnia biuro”", !!intakeLog && intakeLog.newValue === "firma" && /uzupełnia biuro/.test(intakeLog.summary ?? ""), logs);
const rodoVal = rodoLog?.newValue ? JSON.parse(rodoLog.newValue) : null;
ok(
  "P3b: zgoda RODO zapisana: czas akceptacji i wersja treści, którą klient widział",
  !!rodoVal && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(rodoVal.at) && rodoVal.version === rodoVersion && rodoVal.clientVersion === rodoVersion && /RODO/.test(rodoLog?.summary ?? ""),
  rodoLog
);
const card = row ? await ADM(`/${row.id}`) : null;
ok("P3c: karta zlecenia (GET /orders/:id) → publicIntake = „firma”", card?.status === 200 && card.data?.publicIntake === "firma", card?.data?.publicIntake);
const list = await ADM(`?search=${encodeURIComponent(row?.orderNumber ?? "")}`);
const listRow = (list.data ?? []).find((o: { id: number }) => o.id === row?.id);
ok("P3d: lista zleceń → publicIntake = „firma”", listRow?.publicIntake === "firma", { st: list.status, listRow: listRow?.publicIntake });

// --------------------------------------------------------------------------------------------- P9 (mail, karta)
const mail = row ? await ADM(`/${row.id}/mail-preview`) : null;
const mailText = JSON.stringify(mail?.data ?? {});
ok("P9a: podgląd maila dla zgłoszenia bez kwot → 200, bez „0,00 zł” i bez wiersza abonamentu", mail?.status === 200 && !/0,00 zł/.test(mailText) && !/"Abonament"/.test(mailText), { st: mail?.status, e: mail?.error, t: mailText.slice(0, 400) });
ok("P9b: karta: kwoty null (front pokazuje „do ustalenia przez biuro”)", card?.data?.monthlyAmount == null && card?.data?.rentalAmount == null, card?.data);

// --------------------------------------------------------------------------------------------- P4
const before = countOrders();
const hp = await PUB("POST", "/order-intake", base({ website: "http://spam.example" }), "10.2.0.1");
ok("P4a: pole-pułapka wypełnione → ogólna odmowa", isRejected(hp) && !leaksMechanism(hp), hp);
const fast = await PUB("POST", "/order-intake", base({ formToken: issueFormToken(Date.now() - 2_000) }), "10.2.0.2");
ok("P4b (2R1): wysłane 2 s po otwarciu formularza → 425 „za wcześnie” z czasem do odczekania (nie odmowa)", fast.status === 425 && fast.code === "PUBLIC_INTAKE_TOO_EARLY" && !leaksMechanism(fast), fast);
const noTok = await PUB("POST", "/order-intake", base({ formToken: undefined }), "10.2.0.3");
ok("P4c: bez znacznika → ogólna odmowa", isRejected(noTok), noTok);
const t = token();
const forged = await PUB("POST", "/order-intake", base({ formToken: t.slice(0, -3) + (t.endsWith("AAA") ? "BBB" : "AAA") }), "10.2.0.4");
ok("P4d: podrobiony podpis znacznika → ogólna odmowa", isRejected(forged), forged);
const expired = await PUB("POST", "/order-intake", base({ formToken: issueFormToken(Date.now() - 25 * 3600_000) }), "10.2.0.5");
ok("P4e: znacznik sprzed 25 h → ogólna odmowa", isRejected(expired), expired);
const linkName = await PUB("POST", "/order-intake", base({ requesterName: "Tani SEO https://spam.example" }), "10.2.0.7");
ok("P4g: link w polu nazwy → ogólna odmowa", isRejected(linkName) && !leaksMechanism(linkName), linkName);
const linkFlood = await PUB("POST", "/order-intake", base({ notes: "http://a.pl http://b.pl http://c.pl http://d.pl http://e.pl http://f.pl" }), "10.2.0.8");
ok("P4h (R2): 6 linków w uwagach → błąd POLA „Uwagi” z limitem (nie ogólna odmowa)", linkFlood.status === 400 && linkFlood.code === "PUBLIC_NOTES_LINKS" && /Uwagi: może być w nich najwyżej 5 linków \(jest 6\)/.test(linkFlood.error ?? ""), linkFlood);
ok("P4i: żadna odmowa nie utworzyła zlecenia", countOrders() === before, { before, after: countOrders() });
const rejLogs = warnLog.filter((l) => l.startsWith("[public-intake] odmowa"));
ok(
  "P4j: odmowy w logu serwera z regułą i skrótem IP, bez e-maili, telefonów i nazw",
  rejLogs.some((l) => /honeypot/.test(l)) && rejLogs.some((l) => /token_too_fast/.test(l)) && rejLogs.some((l) => /token_expired/.test(l)) &&
    rejLogs.every((l) => !/@|600 111 222|Jan Klient|10\.2\.0\./.test(l)),
  rejLogs
);

// Zużyty znacznik: udane zgłoszenie, potem ten sam znacznik na INNE zgłoszenie.
const tokOnce = token();
const first = await PUB("POST", "/order-intake", base({ formToken: tokOnce }), "10.3.0.1");
const second = await PUB("POST", "/order-intake", base({ formToken: tokOnce }), "10.3.0.1");
ok("P4k: znacznik jednorazowy — drugie (inne) zgłoszenie tym samym znacznikiem → ogólna odmowa", first.status === 201 && isRejected(second), { first, second });

// --------------------------------------------------------------------------------------------- P5
const tokFix = token();
const bodyFix = base({ formToken: tokFix, requesterPhone: "abc", notes: "Mapa: https://maps.google.com/?q=51.4,21.1" });
const bad = await PUB("POST", "/order-intake", bodyFix, "10.4.0.1");
ok("P5a: błąd walidacji → 400 z nazwą pola (to nie spam — komunikat wprost)", bad.status === 400 && /Telefon zlecającego/.test(bad.error ?? "") && bad.code !== "PUBLIC_INTAKE_REJECTED", bad);
const fixed = await PUB("POST", "/order-intake", { ...bodyFix, requesterPhone: "600 111 222" }, "10.4.0.1");
ok("P5b: poprawka TYM SAMYM znacznikiem → 201 (jeden link w uwagach przechodzi)", fixed.status === 201, fixed);
const dup = await PUB("POST", "/order-intake", { ...bodyFix, requesterPhone: "600 111 222" }, "10.4.0.1");
ok("P5c: powtórka tego samego zgłoszenia (zerwane połączenie) → 200 i ten sam numer, bez drugiego zlecenia", dup.status === 200 && dup.data?.orderNumber === fixed.data?.orderNumber && dup.data?.duplicate === true, dup);

// --------------------------------------------------------------------------------------------- P6
const noRodo = await PUB("POST", "/order-intake", base({ rodoConsent: false }), "10.5.0.1");
ok("P6a: brak zgody RODO → 400 RODO_CONSENT_REQUIRED z komunikatem", noRodo.status === 400 && noRodo.code === "RODO_CONSENT_REQUIRED" && /przetwarzaniu danych osobowych/.test(noRodo.error ?? ""), noRodo);
const rodoString = await PUB("POST", "/order-intake", base({ rodoConsent: "true" }), "10.5.0.1");
ok("P6b: zgoda musi być jawnym `true` (tekst „true” nie wystarcza)", rodoString.status === 400 && rodoString.code === "RODO_CONSENT_REQUIRED", rodoString);

// --------------------------------------------------------------------------------------------- P7
__resetPublicIntakeLimits();
let lastOk = 0;
for (let i = 0; i < 10; i++) {
  const r = await PUB("POST", "/order-intake", base(), "10.6.0.1");
  if (r.status === 201) lastOk++;
}
const eleventh = await PUB("POST", "/order-intake", base(), "10.6.0.1");
ok("P7a: 10 zgłoszeń na godzinę z jednego IP przechodzi (drugie biuro tego samego dnia też)", lastOk === 10, lastOk);
ok("P7b: 11. zgłoszenie z tego IP → 429 z ogólnym komunikatem", eleventh.status === 429 && eleventh.code === "PUBLIC_INTAKE_REJECTED" && GENERIC.test(eleventh.error ?? ""), eleventh);
const otherIp = await PUB("POST", "/order-intake", base(), "10.6.0.2");
ok("P7c: inny adres IP w tym czasie — bez blokady", otherIp.status === 201, otherIp);
for (let i = 0; i < 10; i++) await PUB("POST", "/order-intake", base({ website: "x" }), "10.6.0.3");
const afterSpam = await PUB("POST", "/order-intake", base(), "10.6.0.3");
ok("P7d: odmowy antyspamowe zjadają limit IP (bot sam się blokuje)", afterSpam.status === 429, afterSpam);
const xffSpoof = await PUB("POST", "/order-intake", base(), "1.2.3.4, 10.6.0.1");
ok("P7e: zmyślony pierwszy człon X-Forwarded-For nie omija limitu (liczy się ostatni — dopisany przez proxy)", xffSpoof.status === 429, xffSpoof);

// --------------------------------------------------------------------------------------------- P8
__resetPublicIntakeLimits();
const person = await PUB("POST", "/order-intake", base({ customerType: "osoba", payerNip: "", payerName: "", objectName: `${P} Dom Kowalskich`, contractorAddress: "ul. X 1" }), "10.7.0.1");
const pRow = orderByNumber(person.data?.orderNumber);
ok("P8a: osoba prywatna bez NIP-u → 201", person.status === 201 && !!pRow, person);
ok(
  "P8b: zlecenie osoby: NIP pusty, płatnik = zgłaszający, bez kontrahenta i obiektu, okresy na zleceniu",
  !!pRow && pRow.payerNip === "" && pRow.payerName === "Jan Klient" && pRow.payerContractorId == null && pRow.objectId == null &&
    Array.isArray(pRow.objectServices) && (pRow.objectServices as unknown[]).length === 2,
  pRow
);
const pCard = pRow ? await ADM(`/${pRow.id}`) : null;
ok("P8c: karta: publicIntake = „osoba”", pCard?.data?.publicIntake === "osoba", pCard?.data?.publicIntake);
const pMail = pRow ? await ADM(`/${pRow.id}/mail-preview`) : null;
ok("P8d: podgląd maila zlecenia osoby → 200 (bez obiektu i kontrahenta)", pMail?.status === 200, { st: pMail?.status, e: pMail?.error });
const personDup = await PUB("POST", "/order-intake", base({ customerType: "osoba", payerNip: "", objectName: `${P} Dom Kowalskich`, requesterEmail: "inny@x.invalid" }), "10.7.0.1");
ok(
  "P8e (R4): drugie zgłoszenie osoby (ten sam telefon i miejsce, INNA treść) → NOWE zlecenie, bez numeru pierwszego",
  personDup.status === 201 && !!personDup.data?.orderNumber && personDup.data.orderNumber !== person.data?.orderNumber && !JSON.stringify(personDup).includes(person.data?.orderNumber ?? "@@"),
  personDup
);
const firmNoNip = await PUB("POST", "/order-intake", base({ payerNip: "" }), "10.7.0.1");
ok("P8f: firma bez NIP-u → 400 (NIP wymagany dla firmy)", firmNoNip.status === 400 && /NIP/.test(firmNoNip.error ?? ""), firmNoNip);


// ============================================================================================= NAPRAWY PO RETEŚCIE
__resetPublicIntakeLimits();

// --------------------------------------------------------------------------------------------- R2 linki w uwagach
{
  const twoMaps = await PUB("POST", "/order-intake", base({ notes: "Dwa wejścia: https://www.google.com/maps/place/A i https://www.google.com/maps/place/B" }), "10.20.0.1");
  ok("R2a: dwa linki do Map Google z „https://www.” w uwagach → 201", twoMaps.status === 201, twoMaps);
  const five = await PUB("POST", "/order-intake", base({ notes: "https://www.a.pl/1 https://www.b.pl/2 www.c.pl https://maps.app.goo.gl/x http://d.pl" }), "10.20.0.1");
  ok("R2b: 5 linków (limit) → 201", five.status === 201, five);
  const tokL = token();
  for (let i = 0; i < 12; i++) await PUB("POST", "/order-intake", base({ formToken: tokL, notes: "x https://a.pl https://b.pl https://c.pl https://d.pl https://e.pl https://f.pl" }), "10.20.0.2");
  const after = await PUB("POST", "/order-intake", base({ formToken: tokL, notes: "Mapa: https://www.google.com/maps/place/A" }), "10.20.0.2");
  ok("R2c: 12 błędów „za dużo linków” z jednego IP nie zjada limitu IP ani znacznika — poprawka TYM SAMYM znacznikiem → 201", after.status === 201, after);
}

// --------------------------------------------------------------------------------------------- R4 deduplikacja
{
  const nipX = nip();
  const t1 = token();
  const b1 = base({ payerNip: nipX, objectName: `${P} Hala R4`, formToken: t1 });
  const a = await PUB("POST", "/order-intake", b1, "10.21.0.1");
  const again = await PUB("POST", "/order-intake", b1, "10.21.0.1");
  ok("R4a: ponowienie tego samego zgłoszenia (ten sam znacznik i treść) → 200 z tym samym numerem", a.status === 201 && again.status === 200 && again.data?.orderNumber === a.data?.orderNumber && again.data?.duplicate === true, { a, again });
  const before4 = countOrders();
  const other = await PUB("POST", "/order-intake", base({ payerNip: nipX, objectName: `${P} hala r4`, requesterName: "Inna Osoba", cameraCount: 20, notes: "INNA TREŚĆ" }), "10.21.0.2");
  ok("R4b: inne zgłoszenie tej samej firmy na to samo miejsce → 201, NOWE zlecenie, odpowiedź bez numeru pierwszego", other.status === 201 && countOrders() === before4 + 1 && other.data?.orderNumber !== a.data?.orderNumber && !JSON.stringify(other).includes(a.data?.orderNumber ?? "@@"), other);
  const oRow = orderByNumber(other.data?.orderNumber);
  const oCard = oRow ? await ADM(`/${oRow.id}`) : null;
  ok("R4c: nowe zlecenie ma dla biura adnotację „możliwy duplikat” z numerem pierwszego (karta: publicIntakePossibleDuplicateOf)", oCard?.data?.publicIntakePossibleDuplicateOf === a.data?.orderNumber, oCard?.data?.publicIntakePossibleDuplicateOf);
  const sameContentNewTok = await PUB("POST", "/order-intake", { ...b1, formToken: token() }, "10.21.0.1");
  ok("R4d: identyczna treść z NOWYM znacznikiem w ciągu 15 min (odświeżenie po wysyłce) → 200, ten sam numer", sameContentNewTok.status === 200 && sameContentNewTok.data?.orderNumber === a.data?.orderNumber, sameContentNewTok);
  // Wyścig: 5 równoległych żądań z tym samym znacznikiem i treścią → jedno zlecenie, wszystkie z tym samym numerem.
  const before5 = countOrders();
  const bRace = base({ formToken: token(), objectName: `${P} Wyścig` });
  const race = await Promise.all([0, 1, 2, 3, 4].map(() => PUB("POST", "/order-intake", bRace, "10.21.0.3")));
  const nums = new Set(race.map((r) => r.data?.orderNumber));
  ok("R4e: 5 równoległych wysyłek tego samego zgłoszenia → 1 zlecenie, wszędzie ten sam numer", countOrders() === before5 + 1 && nums.size === 1 && race.every((r) => r.status === 201 || r.status === 200), race.map((r) => [r.status, r.data?.orderNumber, r.code]));
}

// --------------------------------------------------------------------------------------------- R9 znacznik po restarcie
{
  const tR = token();
  const first9 = await PUB("POST", "/order-intake", base({ formToken: tR }), "10.22.0.1");
  __resetFormTokens(); // „restart” — pamięć zużytych znaczników pusta
  const reuse = await PUB("POST", "/order-intake", base({ formToken: tR }), "10.22.0.1");
  ok("R9: po „restarcie” zużyty znacznik z INNĄ treścią → ogólna odmowa (jednorazowość z dziennika zlecenia)", first9.status === 201 && isRejected(reuse), { first9, reuse });
}

// --------------------------------------------------------------------------------------------- R11 / RH
{
  const ext = await PUB("POST", "/order-intake", base({ requesterPhone: "22 123 45 67 wew. 12", sameContact: true, contactPhone: "22 123 45 67 wew. 12" }), "10.23.0.1");
  const eRow = orderByNumber(ext.data?.orderNumber);
  ok("R11: telefon „22 123 45 67 wew. 12” → 201, telefon bez wewnętrznego, numer wewnętrzny w uwagach", ext.status === 201 && eRow?.requesterPhone === "22 123 45 67" && /numer wewnętrzny 12/.test(eRow?.notes ?? ""), { ext, phone: eRow?.requesterPhone, notes: eRow?.notes });
  const evil = await PUB("POST", "/order-intake", base({ objectLocationUrl: "https://evil.example/x" }), "10.23.0.2");
  ok("RH: link do lokalizacji spoza Map Google → 400 przy polu „Link do lokalizacji”", evil.status === 400 && /Link do lokalizacji/.test(evil.error ?? ""), evil);
  const gm = await PUB("POST", "/order-intake", base({ objectLocationUrl: "https://www.google.com/maps?q=51.40,21.15" }), "10.23.0.2");
  ok("RH2: link Map Google → 201", gm.status === 201, gm);
}

// --------------------------------------------------------------------------------------------- R3 limity
{
  setSetting("company.public_form_phone", "22 123 45 67", null);
  setSetting("company.public_form_contact_email", "biuro@alfa.invalid", null);
  __setPublicIntakeLimits({ perIpPerHour: 2, cautionPerHour: 3, hardPerHour: 5, cautionMinFillMs: 30_000, startPerIpPer10Min: 3 });
  const ipCap = [];
  for (let i = 0; i < 3; i++) ipCap.push(await PUB("POST", "/order-intake", base(), "10.30.0.1"));
  const cap = ipCap[2];
  ok(
    "R3a: limit per IP → 429 z drogą wyjścia (telefon i e-mail biura w komunikacie i w `contact`)",
    ipCap[0].status === 201 && ipCap[1].status === 201 && cap.status === 429 && /22 123 45 67/.test(cap.error ?? "") && /biuro@alfa\.invalid/.test(cap.error ?? "") && cap.contact?.phone === "22 123 45 67",
    cap
  );
  // 2 przyjęte powyżej; trzecie z innego IP → próg ostrożności (3) osiągnięty.
  const third = await PUB("POST", "/order-intake", base(), "10.30.0.2");
  const slowOk = await PUB("POST", "/order-intake", base(), "10.30.0.3"); // znacznik sprzed 60 s > 30 s
  const fastInCaution = await PUB("POST", "/order-intake", base({ formToken: issueFormToken(Date.now() - 12_000) }), "10.30.0.4");
  ok("R3b: ponad próg globalny formularz DALEJ przyjmuje zgłoszenia (podwyższona ostrożność, nie odmowa)", third.status === 201 && slowOk.status === 201, { third, slowOk });
  ok("R3c (2R1): w trybie ostrożności wysyłka 12 s po otwarciu → 425 z `retryAfterSeconds` ≈ 18 (minimalny czas 30 s)", fastInCaution.status === 425 && fastInCaution.retryAfterSeconds >= 17 && fastInCaution.retryAfterSeconds <= 18, fastInCaution);
  await PUB("POST", "/order-intake", base(), "10.30.0.5"); // 5. przyjęte = twardy sufit
  const hard = await PUB("POST", "/order-intake", base(), "10.30.0.6");
  ok("R3d: twardy sufit globalny → 429 z telefonem/e-mailem biura", hard.status === 429 && /22 123 45 67/.test(hard.error ?? ""), hard);
  const s1 = [];
  for (let i = 0; i < 4; i++) s1.push(await PUB("GET", "/order-intake/start", undefined, "10.31.0.1"));
  const sOther = await PUB("GET", "/order-intake/start", undefined, "10.31.0.2");
  ok("R3e: znaczniki limitowane per IP (4. z jednego IP → 429 z kontaktem), inny IP dostaje znacznik (brak blokady globalnej)", s1[3].status === 429 && /22 123 45 67/.test(s1[3].error ?? "") && sOther.status === 200, { s4: s1[3], sOther: sOther.status });
  const warns = db.select().from(schema.activityLog).where(eq(schema.activityLog.entityType, "public_form")).all();
  ok(
    "R3f: ostrzeżenia dla admina w dzienniku (`public_form`): limit IP, ostrożność, twardy sufit, znaczniki — bez adresów IP",
    ["ip_rate_limit", "caution", "hard_global_limit", "start_rate_limit"].every((k) => warns.some((w) => w.field === k)) && warns.every((w) => !/10\.3[01]\./.test(w.summary ?? "")),
    warns.map((w) => [w.field, w.summary])
  );
  const status = await ADM("/public-form-preview", "POST", {}, "/api/admin/company");
  ok("R3g: panel admina widzi ostrzeżenia i tryb ostrożności (POST /admin/company/public-form-preview)", status.status === 200 && status.data?.load?.caution === true && (status.data?.warnings ?? []).length >= 4, { st: status.status, load: status.data?.load, n: status.data?.warnings?.length });
  __setPublicIntakeLimits();
  __resetPublicIntakeLimits();
}

// --------------------------------------------------------------------------------------------- R5 / R12 ustawienia
{
  const bad = await ADM("/settings", "PUT", { publicFormControllerCompany: "NIE MA TAKIEJ SPÓŁKI" }, "/api/admin/company");
  ok("R5a: zapis nieistniejącej spółki-administratora → 400 z komunikatem (nie ciche podstawienie)", bad.status === 400 && /nie ma spółki/.test(bad.error ?? ""), bad);
  const co = db.select().from(schema.companies).all().find((x) => x.nip && x.name);
  if (co) {
    const good5 = await ADM("/settings", "PUT", { publicFormControllerCompany: co.name }, "/api/admin/company");
    const prev = await ADM("/public-form-preview", "POST", {}, "/api/admin/company");
    ok(
      "R5b: zapis istniejącej spółki → 200; podgląd: dopasowana, klauzula z jej NIP-em, lista spółek do wyboru",
      good5.status === 200 && prev.data?.controller?.matched === true && prev.data?.controller?.name === co.name && (prev.data?.rodo?.text ?? "").includes(`NIP ${co.nip}`) && (prev.data?.companies ?? []).some((x: { name: string }) => x.name === co.name),
      { good5: good5.status, ctl: prev.data?.controller }
    );
    const prevBad = await ADM("/public-form-preview", "POST", { controller: "literowka" }, "/api/admin/company");
    ok("R5c: podgląd z nieistniejącą spółką → matched=false (panel pokazuje błąd)", prevBad.data?.controller?.matched === false, prevBad.data?.controller);
    const noNip = db.select().from(schema.companies).all().find((x) => !x.nip && x.name);
    if (noNip) {
      const r = await ADM("/settings", "PUT", { publicFormControllerCompany: noNip.name }, "/api/admin/company");
      ok("R5d: spółka bez NIP-u jako administrator → 400", r.status === 400 && /nie ma NIP-u/.test(r.error ?? ""), r);
    }
    await ADM("/settings", "PUT", { publicFormControllerCompany: null }, "/api/admin/company");
    ensurePublicFormController(); // S1: bez jawnego wyboru formularz odpowiada 503
  } else ok("R5b: w kopii jest spółka z NIP-em", false);
  const badPhone = await ADM("/settings", "PUT", { publicFormPhone: "nie-telefon" }, "/api/admin/company");
  const badMail = await ADM("/settings", "PUT", { publicFormPrivacyEmail: "<b>abc</b>" }, "/api/admin/company");
  const goodMail = await ADM("/settings", "PUT", { publicFormPrivacyEmail: "dane@alfa.invalid", publicFormPhone: "+48 22 123-45-67" }, "/api/admin/company");
  ok("R12: telefon/e-mail formularza walidowane (śmieci → 400, poprawne → 200)", badPhone.status === 400 && badMail.status === 400 && goodMail.status === 200, { badPhone, badMail, goodMail: goodMail.status });
}

// --------------------------------------------------------------------------------------------- R1 edycja zlecenia osoby
{
  __resetPublicIntakeLimits();
  const pers = await PUB("POST", "/order-intake", base({ customerType: "osoba", payerNip: "", payerName: "", objectName: `${P} Dom R1` }), "10.40.0.1");
  const r1 = orderByNumber(pers.data?.orderNumber);
  const put = r1
    ? await ADM(`/${r1.id}`, "PUT", { expectedUpdatedAt: r1.updatedAt, payerNip: "", payerName: r1.payerName, monthlyAmount: 450, contractLengthMonths: 24, status: "in_progress" })
    : null;
  const r1b = r1 ? db.select().from(schema.orders).where(eq(schema.orders.id, r1.id)).get() : undefined;
  ok("R1a: PUT zlecenia osoby prywatnej z pustym NIP-em i kwotami → 200, kwoty zapisane, NIP dalej pusty", put?.status === 200 && r1b?.monthlyAmount === 450 && r1b?.contractLengthMonths === 24 && r1b?.payerNip === "", { put, r1b });
  const firmRow = orderByNumber(good.data?.orderNumber);
  const putFirm = firmRow ? await ADM(`/${firmRow.id}`, "PUT", { expectedUpdatedAt: firmRow.updatedAt, payerNip: "" }) : null;
  ok("R1b: pusty NIP na zleceniu z kontrahentem → 400 PAYER_NIP_REQUIRED", putFirm?.status === 400 && putFirm.code === "PAYER_NIP_REQUIRED", putFirm);
  const ctrRow = db.select().from(schema.contractors).where(eq(schema.contractors.id, firmRow?.payerContractorId ?? -1)).get();
  const pers2 = await PUB("POST", "/order-intake", base({ customerType: "osoba", payerNip: "", payerName: "", objectName: `${P} Dom R1b` }), "10.40.0.1");
  const r2 = orderByNumber(pers2.data?.orderNumber);
  const link = r2 && ctrRow ? await ADM(`/${r2.id}`, "PUT", { expectedUpdatedAt: r2.updatedAt, payerNip: ctrRow.nip, payerName: ctrRow.name }) : null;
  const r2b = r2 ? db.select().from(schema.orders).where(eq(schema.orders.id, r2.id)).get() : undefined;
  ok("R1c: „Uzupełnij NIP (firma)” z NIP-em z kartoteki → kontrahent podpięty + ostrzeżenie", link?.status === 200 && r2b?.payerContractorId === ctrRow?.id && (link?.data?.warnings ?? []).some((w: string) => /Podpięto kontrahenta/.test(w)), { link, r2b: r2b?.payerContractorId });
}

// ============================================================================================= RUNDA 2 RETESTU (R1–R12)
// docs/RETEST-2026-11-30-RUNDA2.md, sekcja „Naprawy”.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --------------------------------------------------------------------------------------------- 2R1 „za wcześnie”
{
  __setPublicIntakeLimits({ perIpPerHour: 2 });
  const early = await PUB("POST", "/order-intake", base({ formToken: issueFormToken(Date.now() - 2_000) }), "10.50.0.1");
  ok(
    "2R1a: wysłane 2 s po otwarciu → 425 PUBLIC_INTAKE_TOO_EARLY z `retryAfterSeconds` (ile odczekać), bez zdradzania reguły",
    early.status === 425 && early.code === "PUBLIC_INTAKE_TOO_EARLY" && early.retryAfterSeconds >= 5 && early.retryAfterSeconds <= 7 && !leaksMechanism(early),
    early
  );
  for (let i = 0; i < 4; i++) await PUB("POST", "/order-intake", base({ formToken: issueFormToken(Date.now() - 1_000) }), "10.50.0.1");
  for (let i = 0; i < 3; i++) await PUB("POST", "/order-intake", base({ formToken: issueFormToken(Date.now() - 25 * 3600_000) }), "10.50.0.1");
  const afterEarly = await PUB("POST", "/order-intake", base(), "10.50.0.1");
  ok("2R1b: odmowy „za wcześnie” i „znacznik wygasł” NIE zjadają limitu IP (limit 2/h, po 7 takich odmowach zgłoszenie → 201)", afterEarly.status === 201, afterEarly);
  // Tryb ostrożności: próg 1 przyjęte/h — wyżej już jedno przyjęte.
  __setPublicIntakeLimits({ cautionPerHour: 1, cautionMinFillMs: 30_000 });
  await PUB("POST", "/order-intake", base(), "10.50.0.2");
  const tokC = issueFormToken(Date.now() - 29_000);
  const bodyC = base({ formToken: tokC });
  const c1 = await PUB("POST", "/order-intake", bodyC, "10.50.0.3");
  ok("2R1c: tryb ostrożności, znacznik 29 s → 425 z `retryAfterSeconds` = 1 (front czeka, nie odmawia)", c1.status === 425 && c1.retryAfterSeconds === 1, c1);
  await sleep(1_100);
  const c2 = await PUB("POST", "/order-intake", bodyC, "10.50.0.3");
  ok("2R1d: ponowienie TYM SAMYM znacznikiem po odczekaniu → 201 (jedna cicha ponowna próba frontu wystarcza)", c2.status === 201, c2);
  const human = await PUB("POST", "/order-intake", base({ formToken: issueFormToken(Date.now() - 120_000) }), "10.50.0.4");
  ok("2R1e: człowiek wypełniający 2 minuty przechodzi także w trybie ostrożności", human.status === 201, human);
  const night = await PUB("GET", "/order-intake/start", undefined, "10.50.0.5");
  const fresh = await PUB("POST", "/order-intake", base({ formToken: night.data?.token }), "10.50.0.5");
  ok("2R1f: powrót po nocy (nowy znacznik tuż przed wysłaniem) → 425 z czasem do odczekania, nie ogólna odmowa", fresh.status === 425 && fresh.retryAfterSeconds >= 29 && fresh.retryAfterSeconds <= 30, fresh);
  __setPublicIntakeLimits();
}

// --------------------------------------------------------------------------------------------- 2R2 administrator danych po id
{
  const co = db.select().from(schema.companies).all().find((x) => x.nip && x.nip.trim() && x.name && x.active && x.address);
  if (!co) ok("2R2: w kopii jest aktywna spółka z NIP-em i adresem", false);
  else {
    const saved = await ADM("/settings", "PUT", { publicFormControllerCompany: String(co.id) }, "/api/admin/company");
    ok("2R2a: zapis administratora po id spółki → 200, w ustawieniach id", saved.status === 200 && saved.data?.values?.publicFormControllerCompany === String(co.id), { st: saved.status, e: saved.error, v: saved.data?.values?.publicFormControllerCompany });
    const legal = (co.fullName || co.name).trim();
    const clause = async () => (await PUB("GET", "/order-intake/start", undefined, `10.51.0.${Math.floor(Math.random() * 200)}`)).data?.rodo?.text ?? "";
    const t0 = await clause();
    ok("2R2b: klauzula z danymi wybranej spółki (nazwa, NIP)", t0.includes(legal) && t0.includes(`NIP ${co.nip}`), t0.slice(0, 300));
    db.update(schema.companies).set({ name: `${co.name} X` }).where(eq(schema.companies.id, co.id)).run();
    const t1 = await clause();
    ok("2R2c: zmiana skrótu spółki niczego nie podmienia — ta sama osoba prawna w klauzuli", t1.includes(legal) && t1.includes(`NIP ${co.nip}`), t1.slice(0, 300));
    const warnBefore = warnLog.length;
    db.update(schema.companies).set({ active: false }).where(eq(schema.companies.id, co.id)).run();
    const t2 = await clause();
    await clause();
    await clause();
    const prev = await ADM("/public-form-preview", "POST", {}, "/api/admin/company");
    ok("2R2d: dezaktywacja spółki → klauzula z OSTATNICH zapisanych danych (ta sama nazwa i NIP), nie inna spółka", t2.includes(legal) && t2.includes(`NIP ${co.nip}`), t2.slice(0, 300));
    ok(
      "2R2e: panel admina: ostrzeżenie o administratorze (status „snapshot”, komunikat) dla zapisanego ustawienia",
      prev.status === 200 && prev.data?.savedController?.status === "snapshot" && /nieaktywn|usunięt|NIP/.test(prev.data?.savedController?.warning ?? ""),
      prev.data?.savedController
    );
    const ctlWarns = warnLog.slice(warnBefore).filter((l) => l.includes("[public-form]"));
    ok("2R2f: ostrzeżenie w logu serwera raz (nie przy każdym żądaniu)", ctlWarns.length === 1, ctlWarns);
    db.update(schema.companies).set({ active: true, nip: "" }).where(eq(schema.companies.id, co.id)).run();
    const t3 = await clause();
    ok("2R2g: spółka straciła NIP → klauzula z ostatnich zapisanych danych (z NIP-em)", t3.includes(`NIP ${co.nip}`), t3.slice(0, 300));
    db.update(schema.companies).set({ name: co.name, nip: co.nip, active: true }).where(eq(schema.companies.id, co.id)).run();
    // Stare ustawienie (skrót) → przy odczycie zamienione na id.
    setSetting("company.public_form_controller", co.name, null);
    const t4 = await clause();
    const settings = await ADM("/settings", "GET", undefined, "/api/admin/company");
    ok("2R2h: stare ustawienie ze skrótem spółki → przy odczycie zamienione na id (bez migracji bazy)", t4.includes(`NIP ${co.nip}`) && settings.data?.values?.publicFormControllerCompany === String(co.id), settings.data?.values?.publicFormControllerCompany);
    const byName = await ADM("/settings", "PUT", { publicFormControllerCompany: "NIE MA TAKIEJ SPÓŁKI" }, "/api/admin/company");
    ok("2R2i: zapis nieistniejącej spółki → 400", byName.status === 400, byName);
    await ADM("/settings", "PUT", { publicFormControllerCompany: null }, "/api/admin/company");
  }
}

// --------------------------------------------------------------------------------------------- 3S1 brak wyboru = brak zgadywania
{
  __resetPublicIntakeLimits();
  const KEY = "company.public_form_controller";
  const SNAP = "company.public_form_controller_snapshot";
  const candidates = () =>
    db.select().from(schema.companies).all().filter((x) => x.active && (x.nip ?? "").trim() !== "");
  const tmpIds: number[] = [];
  while (candidates().length < 2) {
    tmpIds.push(db.insert(schema.companies).values({ name: `${P}SP${tmpIds.length}`, fullName: `${P} Spółka ${tmpIds.length}`, nip: nip(), active: true }).returning().get().id);
  }
  const activeBefore = candidates().map((x) => x.id);
  const setting = () => db.select().from(schema.appSettings).where(eq(schema.appSettings.key, KEY)).get()?.value ?? "";
  deleteSetting(KEY);
  deleteSetting(SNAP);
  const n0 = countOrders();
  const st = await PUB("GET", "/order-intake/start", undefined, "10.61.0.1");
  ok("3S1a: brak wyboru + kilka aktywnych spółek z NIP-em → /start 503 PUBLIC_FORM_UNAVAILABLE, komunikat dla klienta bez przyczyny",
    st.status === 503 && st.code === "PUBLIC_FORM_UNAVAILABLE" && /^Formularz jest chwilowo niedostępny — skontaktuj się z nami/.test(st.error ?? "") && !/administrator|spółk|RODO/i.test(st.error ?? "") && !st.data?.token, st);
  const sub = await PUB("POST", "/order-intake", base(), "10.61.0.2");
  ok("3S1b: zgłoszenie bez wybranego administratora → 503, nic nie zapisane", sub.status === 503 && sub.code === "PUBLIC_FORM_UNAVAILABLE" && countOrders() === n0, sub);
  const stat = await PUB("GET", "/order-intake/status", undefined, "10.61.0.3");
  ok("3S1c: /order-intake/status → available=false (biuro nie skopiuje linku)", stat.status === 200 && stat.data?.available === false, stat);
  const prev = await ADM("/public-form-preview", "POST", {}, "/api/admin/company");
  ok("3S1d: panel Firma: savedController „unselected” z wyraźnym ostrzeżeniem, nic nie zapisane w ustawieniu",
    prev.data?.savedController?.status === "unselected" && /NIE przyjmuje zgłoszeń/.test(prev.data?.savedController?.warning ?? "") && setting() === "", { saved: prev.data?.savedController, setting: setting() });
  const logged = db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "public_form"), eq(schema.activityLog.field, "controller_unselected"))).all();
  ok("3S1e: ostrzeżenie trafia do dziennika formularza (lista „ostatnie ostrzeżenia” w panelu)", logged.length >= 1, logged.length);

  // Jedna kandydatka → zapisana jawnie przy pierwszym odczycie, potem logika R2 (archiwizacja ≠ inna spółka).
  const keep = activeBefore[0]!;
  const others = activeBefore.filter((id) => id !== keep);
  for (const id of others) db.update(schema.companies).set({ active: false }).where(eq(schema.companies.id, id)).run();
  const keepRow = db.select().from(schema.companies).where(eq(schema.companies.id, keep)).get()!;
  const st1 = await PUB("GET", "/order-intake/start", undefined, "10.61.0.4");
  ok("3S1f: dokładnie jedna aktywna spółka z NIP-em → /start 200, zapisana JAWNIE jako administrator (id + migawka)",
    st1.status === 200 && setting() === String(keep) && !!db.select().from(schema.appSettings).where(eq(schema.appSettings.key, SNAP)).get() && (st1.data?.rodo?.text ?? "").includes(`NIP ${keepRow.nip!.trim()}`), { st: st1.status, setting: setting() });
  for (const id of others) db.update(schema.companies).set({ active: true }).where(eq(schema.companies.id, id)).run();
  db.update(schema.companies).set({ active: false }).where(eq(schema.companies.id, keep)).run();
  const st2 = await PUB("GET", "/order-intake/start", undefined, "10.61.0.5");
  ok("3S1g: po archiwizacji tej spółki klauzula dalej o NIEJ (migawka), nie o innej aktywnej spółce",
    st2.status === 200 && (st2.data?.rodo?.text ?? "").includes(`NIP ${keepRow.nip!.trim()}`) && others.every((id) => {
      const o = db.select().from(schema.companies).where(eq(schema.companies.id, id)).get();
      return !(st2.data?.rodo?.text ?? "").includes(`NIP ${(o?.nip ?? "").trim()}`) || (o?.nip ?? "").trim() === keepRow.nip!.trim();
    }), (st2.data?.rodo?.text ?? "").slice(0, 300));
  db.update(schema.companies).set({ active: true }).where(eq(schema.companies.id, keep)).run();

  // Żadnej kandydatki → 503 (status „none”).
  deleteSetting(KEY);
  deleteSetting(SNAP);
  for (const id of activeBefore) db.update(schema.companies).set({ active: false }).where(eq(schema.companies.id, id)).run();
  const st3 = await PUB("GET", "/order-intake/start", undefined, "10.61.0.6");
  const prev3 = await ADM("/public-form-preview", "POST", {}, "/api/admin/company");
  ok("3S1h: żadnej aktywnej spółki z NIP-em → 503 i status „none” z ostrzeżeniem", st3.status === 503 && prev3.data?.savedController?.status === "none" && /NIE przyjmuje/.test(prev3.data?.savedController?.warning ?? ""), { st3: st3.status, saved: prev3.data?.savedController });
  for (const id of activeBefore) db.update(schema.companies).set({ active: true }).where(eq(schema.companies.id, id)).run();

  // H3: stary zapis skrótem złożonym z cyfr (brak spółki o takim id) → spółka po skrócie, zamiana na id.
  const digits = String(900000 + Math.floor(Math.random() * 99999));
  const dCo = db.insert(schema.companies).values({ name: digits, fullName: `${P} Spółka cyfrowa`, nip: nip(), active: true }).returning().get();
  tmpIds.push(dCo.id);
  setSetting(KEY, digits, null);
  deleteSetting(SNAP);
  const st4 = await PUB("GET", "/order-intake/start", undefined, "10.61.0.7");
  ok("3S1i (H3): stary zapis skrótem „cyfry” bez spółki o takim id → klauzula tej spółki, ustawienie zamienione na id",
    st4.status === 200 && (st4.data?.rodo?.text ?? "").includes(`NIP ${dCo.nip}`) && setting() === String(dCo.id), { st: st4.status, setting: setting() });

  // H5: ten sam wiersz, inny NIP (inna osoba prawna) → ślad w dzienniku formularza.
  const newNip = nip();
  db.update(schema.companies).set({ nip: newNip, fullName: `${P} Zupełnie Inna Sp. z o.o.` }).where(eq(schema.companies.id, dCo.id)).run();
  await PUB("GET", "/order-intake/start", undefined, "10.61.0.8");
  const h5 = db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "public_form"), eq(schema.activityLog.field, "controller_nip_changed"))).all();
  ok("3S1j (H5): zmiana NIP-u spółki-administratora pod tym samym id → wpis „controller_nip_changed” dla admina",
    h5.some((l) => (l.summary ?? "").includes(newNip) && (l.summary ?? "").includes(dCo.nip!)), h5.map((l) => l.summary));

  deleteSetting(KEY);
  deleteSetting(SNAP);
  for (const id of tmpIds) db.delete(schema.companies).where(eq(schema.companies.id, id)).run();
  ensurePublicFormController();
  __resetPublicIntakeLimits();
  const st5 = await PUB("GET", "/order-intake/start", undefined, "10.61.0.9");
  ok("3S1k: po jawnym wyborze administratora formularz znów działa", st5.status === 200 && !!st5.data?.token, st5.status);
}

// --------------------------------------------------------------------------------------------- 3S3 / 3S6
{
  __resetPublicIntakeLimits();
  for (const link of ["https://www.google.com/maps/d/viewer?mid=1AbC", "https://www.google.pl/maps/d/u/0/edit?mid=1AbC", "https://www.google.com/maps/d/"]) {
    const r = await PUB("POST", "/order-intake", base({ objectLocationUrl: link }), "10.62.0.1");
    ok(`3S3a: „Moje Mapy” „${link}” → 400 przy polu`, r.status === 400 && r.code === "PUBLIC_LOCATION_URL", r);
  }
  const mapsDomain = await PUB("POST", "/order-intake", base({ objectLocationUrl: "https://www.google.com/maps/dir/52.1,21.1/52.2,21.2" }), "10.62.0.2");
  ok("3S3b: zwykła ścieżka „/maps/dir” dalej przechodzi (nie myli z „/maps/d/”)", mapsDomain.status === 201, mapsDomain);
  __resetPublicIntakeLimits();
  for (const [txt, q] of [["52,2297, 21,0122", "52.2297,21.0122"], ["52,2297,21,0122", "52.2297,21.0122"], ["-33,8688, 151,2093", "-33.8688,151.2093"]] as const) {
    const r = await PUB("POST", "/order-intake", base({ objectLocationUrl: txt }), "10.62.0.3");
    const row = orderByNumber(r.data?.orderNumber);
    ok(`3S3c: współrzędne „${txt}” (przecinek dziesiętny + przecinek-separator) → 201, zapisane q=${q}`,
      r.status === 201 && row?.objectLocationUrl === `https://www.google.com/maps?q=${q}`, { st: r.status, e: r.error, saved: row?.objectLocationUrl });
    __resetPublicIntakeLimits();
  }
  const amb = await PUB("POST", "/order-intake", base({ objectLocationUrl: "52,21,0122" }), "10.62.0.4");
  ok("3S3d: niejednoznaczne „52,21,0122” → 400 (nie zgadujemy)", amb.status === 400 && amb.code === "PUBLIC_LOCATION_URL", amb);

  __resetPublicIntakeLimits();
  const same = await PUB("POST", "/order-intake", base({ requesterPhone: "22 123 45 67 wew. 12", contactPhone: "22 123 45 67 wew. 12" }), "10.62.0.5");
  const sRow = orderByNumber(same.data?.orderNumber);
  const extLines = (sRow?.notes ?? "").split("\n").filter((l) => /numer wewnętrzny 12/.test(l));
  ok("3S6a: ten sam numer z „wew. 12” u zgłaszającego i osoby na miejscu → jedna linia w uwagach", same.status === 201 && extLines.length === 1, { st: same.status, notes: sRow?.notes });
  __resetPublicIntakeLimits();
  const diff = await PUB("POST", "/order-intake", base({ requesterPhone: "22 123 45 67 wew. 12", contactPhone: "22 765 43 21 wew. 12" }), "10.62.0.6");
  const dRow = orderByNumber(diff.data?.orderNumber);
  ok("3S6b: różne numery z tym samym wewnętrznym → dwie linie (nic nie ginie)", diff.status === 201 && (dRow?.notes ?? "").split("\n").filter((l) => /numer wewnętrzny 12/.test(l)).length === 2, dRow?.notes);
}

// --------------------------------------------------------------------------------------------- 2R3 link do lokalizacji
{
  __resetPublicIntakeLimits();
  const goodLinks: [string, RegExp][] = [
    ["https://maps.app.goo.gl/AbCdEf123", /^https:\/\/maps\.app\.goo\.gl\/AbCdEf123$/],
    ["https://goo.gl/maps/AbCdEf123", /^https:\/\/goo\.gl\/maps\//],
    ["https://www.google.de/maps/place/Berlin/@52.52,13.40,15z", /^https:\/\/www\.google\.de\/maps\//],
    ["https://maps.google.com/?q=52.1,21.1", /^https:\/\/maps\.google\.com\//],
    ["https://google.pl/maps/@52.1,21.1,15z", /^https:\/\/google\.pl\/maps\//],
    ["https://www.google.co.uk/maps/search/?api=1&query=52.1,21.1", /^https:\/\/www\.google\.co\.uk\/maps\//],
    ["www.google.com/maps/@52.1,21.1,15z", /^https:\/\/www\.google\.com\/maps\//],
    ["http://maps.google.pl/maps?q=52.1,21.1", /^https:\/\/maps\.google\.pl\/maps/],
    ["52.2297, 21.0122", /^https:\/\/www\.google\.com\/maps\?q=52\.2297,21\.0122$/],
    ["52,2297 21,0122", /^https:\/\/www\.google\.com\/maps\?q=52\.2297,21\.0122$/],
  ];
  for (const [link, re] of goodLinks) {
    const r = await PUB("POST", "/order-intake", base({ objectLocationUrl: link }), "10.52.0.1");
    const row3 = orderByNumber(r.data?.orderNumber);
    ok(`2R3 przyjęty: „${link}” → 201, zapisany ${re}`, r.status === 201 && re.test(row3?.objectLocationUrl ?? ""), { st: r.status, e: r.error, saved: row3?.objectLocationUrl });
    __resetPublicIntakeLimits();
  }
  const badLinks = [
    "https://sites.google.com/view/phish-page",
    "https://docs.google.com/forms/d/e/x/viewform",
    "https://www.google.com/url?q=https://evil.pl",
    "https://maps.google.com/url?q=https://evil.pl",
    "https://www.google.com/search?q=evil",
    "https://g.co/kgs/abc",
    "https://goo.gl/abc",
    "https://maps.google.com@evil.pl/maps",
    "https://google.com.evil.pl/maps/x",
    "https://www.google.xyz/maps/x",
    "javascript:alert(1)",
    "ftp://maps.google.com/maps",
    "52.2297",
  ];
  for (const link of badLinks) {
    const r = await PUB("POST", "/order-intake", base({ objectLocationUrl: link }), "10.52.0.2");
    ok(`2R3 odrzucony: „${link}” → 400 przy polu z podpowiedzią, co wkleić`, r.status === 400 && r.code === "PUBLIC_LOCATION_URL" && /Udostępnij → Kopiuj link/.test(r.error ?? "") && /współrzędne/.test(r.error ?? ""), r);
  }
}

// --------------------------------------------------------------------------------------------- 2R4 firma → osoba przez API
{
  __resetPublicIntakeLimits();
  const f = await PUB("POST", "/order-intake", base({ objectName: `${P} R4 firma` }), "10.53.0.1");
  const fr = orderByNumber(f.data?.orderNumber);
  const degrade = fr
    ? await ADM(`/${fr.id}`, "PUT", { expectedUpdatedAt: fr.updatedAt, payerNip: "", payerContractorId: null, objectId: null })
    : null;
  const fr2 = fr ? db.select().from(schema.orders).where(eq(schema.orders.id, fr.id)).get() : undefined;
  ok(
    "2R4a: zgłoszenie FIRMY: PUT {payerNip:'', payerContractorId:null, objectId:null} → 400, NIP, kontrahent i obiekt bez zmian",
    degrade?.status === 400 && fr2?.payerNip === fr?.payerNip && fr2?.payerContractorId === fr?.payerContractorId && fr2?.objectId === fr?.objectId,
    { degrade, fr2: [fr2?.payerNip, fr2?.payerContractorId, fr2?.objectId] }
  );
  // Dwa kroki: odpięcie (stara, jawna ścieżka API), potem pusty NIP — dalej odmowa (zlecenie firmy nie staje się osobą).
  const unlink = fr2 ? await ADM(`/${fr2.id}`, "PUT", { expectedUpdatedAt: fr2.updatedAt, payerContractorId: null, objectId: null }) : null;
  const fr3 = fr ? db.select().from(schema.orders).where(eq(schema.orders.id, fr.id)).get() : undefined;
  const blank = fr3 ? await ADM(`/${fr3.id}`, "PUT", { expectedUpdatedAt: fr3.updatedAt, payerNip: "" }) : null;
  ok("2R4b: po próbie odpięcia kartoteki pusty NIP na zleceniu firmy dalej → 400 PAYER_NIP_REQUIRED", blank?.status === 400 && blank.code === "PAYER_NIP_REQUIRED", { unlink: unlink?.status, blank });
  // R4 domknięte (docs/ZLECENIA-WDROZENIE-SAM-MONTAZ-2026-11-30.md): samo odpięcie kontrahenta/obiektu → 409, bez sierot `pending`.
  ok("2R4c: PUT {payerContractorId:null, objectId:null} → 409 ORDER_UNLINK_FORBIDDEN, kontrahent i obiekt zostają",
    unlink?.status === 409 && unlink.code === "ORDER_UNLINK_FORBIDDEN" && fr3?.payerContractorId === fr?.payerContractorId && fr3?.objectId === fr?.objectId,
    { unlink, fr3: [fr3?.payerContractorId, fr3?.objectId] });
}

// --------------------------------------------------------------------------------------------- 2R5 adnotacja duplikatu
{
  __resetPublicIntakeLimits();
  const b5 = base({ objectName: `${P} R5 Hala` });
  const a5 = await PUB("POST", "/order-intake", b5, "10.54.0.1");
  const a5row = orderByNumber(a5.data?.orderNumber);
  // Okno ponowienia (15 min) minęło: przesuwamy wpis znacznika w kopii o 16 min wstecz.
  if (a5row) {
    sqliteRaw
      .prepare("UPDATE activity_log SET created_at = datetime(created_at, '-16 minutes') WHERE entity_type = 'order' AND entity_id = ? AND field = 'public_intake_token'")
      .run(a5row.id);
  }
  const again5 = await PUB("POST", "/order-intake", { ...b5, formToken: token() }, "10.54.0.1");
  const r5 = orderByNumber(again5.data?.orderNumber);
  const note5 = r5
    ? db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "order"), eq(schema.activityLog.entityId, r5.id), eq(schema.activityLog.field, "public_intake_possible_duplicate"))).get()
    : undefined;
  ok("2R5a: identyczna treść po 16 min → nowe zlecenie z adnotacją „identyczna treść”", again5.status === 201 && /identyczna treść/.test(note5?.summary ?? "") && !/inna treść/.test(note5?.summary ?? ""), { again5, s: note5?.summary });
  const other5 = await PUB("POST", "/order-intake", { ...b5, notes: "Zupełnie inne uwagi", formToken: token() }, "10.54.0.2");
  const o5 = orderByNumber(other5.data?.orderNumber);
  const note5b = o5
    ? db.select().from(schema.activityLog).where(and(eq(schema.activityLog.entityType, "order"), eq(schema.activityLog.entityId, o5.id), eq(schema.activityLog.field, "public_intake_possible_duplicate"))).get()
    : undefined;
  ok("2R5b: inna treść → adnotacja „inna treść”", /inna treść/.test(note5b?.summary ?? ""), note5b?.summary);
}

// --------------------------------------------------------------------------------------------- 2R6 komunikat z limitu
{
  setSetting("company.public_form_phone", "", null);
  setSetting("company.public_form_contact_email", "", null);
  setSetting("company.public_form_privacy_email", "", null);
  __setPublicIntakeLimits({ perIpPerHour: 1 });
  await PUB("POST", "/order-intake", base(), "10.55.0.1");
  const none = await PUB("POST", "/order-intake", base(), "10.55.0.1");
  ok("2R6a: 429 bez ustawionego telefonu i e-maila → bez „zadzwoń”, `contact` puste, mówi kiedy spróbować", none.status === 429 && !/zadzwoń/.test(none.error ?? "") && /za godzinę/.test(none.error ?? "") && none.contact?.phone == null, none);
  const prevNone = await ADM("/public-form-preview", "POST", {}, "/api/admin/company");
  ok("2R6b: panel admina ostrzega, że klient przy odmowie nie dostanie żadnego kontaktu", /telefon|e-mail/.test(prevNone.data?.contactWarning ?? ""), prevNone.data?.contactWarning);
  setSetting("company.public_form_phone", "22 123 45 67", null);
  __setPublicIntakeLimits({ perIpPerHour: 1 });
  await PUB("POST", "/order-intake", base(), "10.55.0.2");
  const withPhone = await PUB("POST", "/order-intake", base(), "10.55.0.2");
  ok("2R6c: z telefonem → jedno „zadzwoń: 22 123 45 67” (bez podwójnego „zadzwoń”)", (withPhone.error?.match(/zadzwoń/g) ?? []).length === 1 && /zadzwoń: 22 123 45 67/.test(withPhone.error ?? ""), withPhone);
  const rejNone = await PUB("POST", "/order-intake", base({ website: "x" }), "10.55.0.3");
  ok("2R6d: ogólna odmowa podaje telefon biura raz", (rejNone.error?.match(/zadzwoń/g) ?? []).length === 1, rejNone);
  __setPublicIntakeLimits();
}

// --------------------------------------------------------------------------------------------- 2R7 limit szumu
{
  __setPublicIntakeLimits({ noisePerIpPer10Min: 5 });
  const tokN = token();
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await PUB("POST", "/order-intake", base({ formToken: tokN, requesterPhone: "abc" }), "10.56.0.1")).status);
  ok("2R7a: błędy walidacji z jednego IP: 5× 400, 6. → 429 (luźny limit, env PUBLIC_FORM_NOISE_PER_IP_PER_10MIN)", codes.slice(0, 5).every((s) => s === 400) && codes[5] === 429, codes);
  const otherN = await PUB("POST", "/order-intake", base(), "10.56.0.2");
  ok("2R7b: inny IP bez blokady", otherN.status === 201, otherN);
  const bD = base();
  await PUB("POST", "/order-intake", bD, "10.56.0.3");
  const dupCodes: number[] = [];
  for (let i = 0; i < 6; i++) dupCodes.push((await PUB("POST", "/order-intake", bD, "10.56.0.3")).status);
  ok("2R7c: powtórki duplikatu też liczą się do limitu szumu (5× 200, potem 429)", dupCodes.slice(0, 5).every((s) => s === 200) && dupCodes[5] === 429, dupCodes);
  __setPublicIntakeLimits();
}

// --------------------------------------------------------------------------------------------- 2R8 linki po przecinku
{
  __resetPublicIntakeLimits();
  const comma = await PUB("POST", "/order-intake", base({ notes: "https://a.pl,https://b.pl,https://c.pl,https://d.pl,https://e.pl,https://f.pl" }), "10.57.0.1");
  ok("2R8a: 6 linków rozdzielonych przecinkiem → błąd pola (jest 6)", comma.status === 400 && comma.code === "PUBLIC_NOTES_LINKS" && /\(jest 6\)/.test(comma.error ?? ""), comma);
  const st = await PUB("GET", "/order-intake/start", undefined, "10.57.0.2");
  ok("2R8b: /start podaje limit linków w uwagach (front nie trzyma własnej liczby)", st.data?.maxLinksInNotes === 5, st.data?.maxLinksInNotes);
}

// --------------------------------------------------------------------------------------------- 2R9 / 2R10 / 2R12
{
  __resetPublicIntakeLimits();
  const p9 = await PUB("POST", "/order-intake", base({ customerType: "osoba", payerNip: "", payerName: "", objectName: `${P} R9 Dom` }), "10.58.0.1");
  const r9 = orderByNumber(p9.data?.orderNumber);
  const ap = r9 ? await ADM(`/${r9.id}/apply-to-object`, "POST", {}) : null;
  ok("2R9: „Wprowadź do kartoteki” dla zlecenia bez obiektu → 409 z powodem „brak obiektu”, nie „brak zmian”", ap?.status === 409 && ap.code === "ORDER_NO_OBJECT" && /obiekt/i.test(ap.error ?? "") && !/nie ma zmian/.test(ap.error ?? ""), ap);

  // R10: błąd zapisu wpisu dziennika (zgoda RODO) → całość wycofana, bez „gołego” zlecenia.
  sqliteRaw.exec(
    "CREATE TEMP TRIGGER fail_rodo BEFORE INSERT ON activity_log WHEN NEW.field = 'rodo_consent' AND NEW.new_value LIKE '%R10FAIL%' BEGIN SELECT RAISE(ABORT, 'test R10'); END"
  );
  const before10 = countOrders();
  const f10 = await PUB("POST", "/order-intake", base({ rodoVersion: "R10FAIL" }), "10.58.0.2");
  const p10 = await PUB("POST", "/order-intake", base({ customerType: "osoba", payerNip: "", payerName: "", rodoVersion: "R10FAIL" }), "10.58.0.3");
  sqliteRaw.exec("DROP TRIGGER fail_rodo");
  ok("2R10: błąd zapisu zgody RODO → 500 i ŻADNE zlecenie nie zostaje (firma i osoba; jedna transakcja)", f10.status === 500 && p10.status === 500 && countOrders() === before10, { f10: f10.status, p10: p10.status, d: countOrders() - before10 });

  const ext12 = await ADM("/settings", "PUT", { publicFormPhone: "+48 22 123 45 67 wew. 5" }, "/api/admin/company");
  ok("2R12: telefon biura z „wew. 5” w panelu → 200", ext12.status === 200, ext12);
}

// --------------------------------------------------------------------------------------------- P10
const huge =await PUB("POST", "/order-intake", undefined, "10.8.0.1", JSON.stringify(base({ notes: "x".repeat(30_000) })));
ok("P10a: treść > 24 KB → 413", huge.status === 413, huge);
const longNotes = await PUB("POST", "/order-intake", base({ notes: "ą".repeat(5001) }), "10.8.0.1");
ok("P10b: uwagi > 5000 znaków → 400 z nazwą pola", longNotes.status === 400 && /Uwagi/.test(longNotes.error ?? ""), longNotes);

console.warn = origWarn;
console.log(failures === 0 ? "\nWSZYSTKO OK" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
