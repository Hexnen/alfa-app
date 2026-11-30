/**
 * Klauzula informacyjna RODO (art. 13) publicznego formularza zgłoszeń i dane firmy do jego nagłówka.
 *
 * Treść: ustawienie `company.public_form_rodo_clause` (Administracja → Firma) albo — gdy puste —
 * `DEFAULT_RODO_CLAUSE` niżej. Znaczniki {administrator}, {adres}, {nip}, {krs}, {email}, {telefon},
 * {kontakt} podstawiamy danymi spółki z kartoteki Spółek (`companies`) i ustawień formularza.
 *
 * Wersja = skrót SHA-256 wyrenderowanej treści (12 znaków hex). Przy zgłoszeniu zapisujemy ją w dzienniku
 * zlecenia razem z czasem akceptacji — wiadomo, którą treść klient widział.
 *
 * UWAGA: treść domyślna to rzeczowy wzór, NIE porada prawna — musi ją przejrzeć właściciel/prawnik.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { getCompanyConfig } from "./company-config.js";
import { getSetting, setSetting } from "./settings.js";
import { logActivity } from "./activity-log.js";

export const DEFAULT_RODO_CLAUSE = `Informacja o przetwarzaniu danych osobowych

1. Administratorem Twoich danych osobowych jest {administrator}, {adres}{nip}{krs} (dalej: „Administrator”).
2. W sprawach dotyczących danych osobowych możesz skontaktować się z Administratorem: {kontakt}.
3. Dane podane w formularzu (imię i nazwisko, telefon, adres e-mail, dane firmy i adres obiektu, a także osoby wskazanej do kontaktu na miejscu) przetwarzamy, aby:
   a) obsłużyć zgłoszenie, skontaktować się w jego sprawie i przygotować ofertę lub umowę — na Twoje żądanie przed zawarciem umowy oraz w celu jej wykonania (art. 6 ust. 1 lit. b RODO), a gdy działasz w imieniu firmy lub podajesz dane innej osoby — w prawnie uzasadnionym interesie Administratora, jakim jest kontakt w sprawie zgłoszenia i obsługa klienta (art. 6 ust. 1 lit. f RODO);
   b) ustalić, dochodzić lub bronić roszczeń (art. 6 ust. 1 lit. f RODO);
   c) wypełnić obowiązki prawne, w tym podatkowe i rachunkowe, jeśli dojdzie do zawarcia umowy (art. 6 ust. 1 lit. c RODO).
4. Odbiorcami danych mogą być podmioty, które na zlecenie Administratora świadczą usługi informatyczne, hostingowe, pocztowe i księgowe, oraz podmioty uprawnione na podstawie przepisów prawa. Danych nie przekazujemy poza Europejski Obszar Gospodarczy.
5. Dane przechowujemy przez czas obsługi zgłoszenia, a jeśli dojdzie do zawarcia umowy — przez czas jej trwania i do upływu okresu przedawnienia roszczeń oraz obowiązkowego przechowywania dokumentacji księgowej. Jeżeli umowa nie zostanie zawarta, dane usuniemy nie później niż po 12 miesiącach od zgłoszenia.
6. Masz prawo dostępu do swoich danych, ich sprostowania, usunięcia lub ograniczenia przetwarzania, przenoszenia danych oraz wniesienia sprzeciwu wobec przetwarzania opartego na prawnie uzasadnionym interesie.
7. Masz prawo wnieść skargę do Prezesa Urzędu Ochrony Danych Osobowych (ul. Stawki 2, 00-193 Warszawa), jeśli uznasz, że przetwarzanie narusza RODO.
8. Podanie danych jest dobrowolne, ale bez danych oznaczonych jako wymagane nie możemy przyjąć i obsłużyć zgłoszenia.
9. Twoje dane nie będą podlegały zautomatyzowanemu podejmowaniu decyzji, w tym profilowaniu.
10. Jeśli podajesz dane innej osoby (np. osoby do kontaktu na miejscu), przekaż jej tę informację.`;

export interface PublicFormCompany {
  /** Nazwa do nagłówka formularza i klauzuli (np. „Alfa Group Sp. z o.o.”). */
  displayName: string;
  legalName: string;
  address: string;
  nip: string | null;
  krs: string | null;
  phone: string;
  privacyEmail: string;
  /** E-mail biura dla klientów (odmowa z limitu, nagłówek) — `public_form_contact_email`, a gdy pusty — e-mail w sprawach danych. */
  contactEmail: string;
  /**
   * Retest P5 / runda 2 (R2): czy administrator danych jest rozwiązany z kartoteki „na żywo” (`ok`) albo domyślny
   * (`default`). `false` = wskazana spółka nieaktywna / usunięta / bez NIP-u — klauzula bierze migawkę (`snapshot`)
   * albo, bez migawki, samą zapisaną nazwę (`missing`). Nigdy innej spółki.
   */
  controllerMatched: boolean;
  /** Skrót wskazanej spółki (`companies.name`) albo null = spółka domyślna / brak w kartotece. */
  controllerName: string | null;
  /** Retest runda 2 (R2): id spółki-administratora (trwały identyfikator) albo null. */
  controllerId: number | null;
  /**
   * `ok` | `default` (nic nie wybrano, jedna kandydatka — tylko podgląd szkicu; prawdziwy odczyt ją zapisuje) |
   * `snapshot` (ostatnie zapisane dane) | `missing` (bez danych rejestrowych) | `none` (brak spółki z NIP-em) |
   * `unselected` (nic nie wybrano, a aktywnych spółek z NIP-em jest kilka — nie zgadujemy).
   */
  controllerStatus: ControllerStatus;
  /** Ostrzeżenie dla admina (panel Firma + pasek) albo null. */
  controllerWarning: string | null;
  /**
   * Retest runda 3 (S1): czy formularz publiczny może przyjmować zgłoszenia. `false` przy `none` i `unselected` —
   * bez jawnie wybranego administratora danych nie zbieramy zgód (żadnej „pierwszej aktywnej spółki”).
   */
  formAvailable: boolean;
}

export type ControllerStatus = "ok" | "default" | "snapshot" | "missing" | "none" | "unselected";

/** Retest runda 3 (S1): stany, w których formularz publiczny nie przyjmuje zgłoszeń. */
export const CONTROLLER_BLOCKING: readonly ControllerStatus[] = ["none", "unselected"];

/** Ustawienia formularza do podstawienia (podgląd w panelu admina przed zapisem) — puste pola = z bazy. */
export interface PublicFormOverrides {
  controller?: string;
  phone?: string;
  privacyEmail?: string;
  contactEmail?: string;
  clause?: string;
}

/*
 * ADMINISTRATOR DANYCH PO TRWAŁYM IDENTYFIKATORZE (retest 2026-11-30, runda 2 — R2).
 *
 * `company.public_form_controller` trzyma `companies.id` (tekst z cyframi). Stary zapis (skrót spółki) jest
 * zamieniany na id PRZY ODCZYCIE (`resolveControllerSetting`) — bez migracji bazy. Zmiana skrótu niczego nie podmienia.
 *
 * MIGAWKA `company.public_form_controller_snapshot` (JSON: id, nazwa, pełna nazwa, adres, NIP, KRS) — zapisywana przy
 * wyborze spółki w panelu i odświeżana, gdy dane spółki „na żywo” są poprawne i się zmieniły. Gdy wskazana spółka
 * zniknie, zostanie dezaktywowana albo straci NIP, klauzula publiczna mówi dalej o TEJ SAMEJ osobie prawnej (z migawki),
 * a admin widzi ostrzeżenie (panel Firma, pasek zapisu). Nigdy cicha podmiana na inną spółkę.
 */
export const CONTROLLER_SETTING_KEY = "company.public_form_controller";
export const CONTROLLER_SNAPSHOT_KEY = "company.public_form_controller_snapshot";

type CompanyRow = typeof schema.companies.$inferSelect;
export interface ControllerSnapshot {
  id: number;
  name: string;
  fullName: string | null;
  contractName: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  nip: string;
  krs: string | null;
  savedAt: string;
}

const hasNip = (nip: string | null | undefined) => typeof nip === "string" && nip.trim() !== "";

export function snapshotOf(row: CompanyRow): ControllerSnapshot {
  return {
    id: row.id,
    name: row.name,
    fullName: row.fullName ?? null,
    contractName: row.contractName ?? null,
    address: row.address ?? null,
    postalCode: row.postalCode ?? null,
    city: row.city ?? null,
    nip: (row.nip ?? "").trim(),
    krs: row.krs ?? null,
    savedAt: new Date().toISOString().replace("T", " ").slice(0, 19),
  };
}

export function readControllerSnapshot(): ControllerSnapshot | null {
  const raw = getSetting(CONTROLLER_SNAPSHOT_KEY);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as ControllerSnapshot;
    return v && typeof v.id === "number" && typeof v.nip === "string" ? v : null;
  } catch {
    return null;
  }
}

/** Migawka różni się danymi (bez czasu zapisu)? */
function snapshotDiffers(a: ControllerSnapshot | null, b: ControllerSnapshot): boolean {
  if (!a) return true;
  const { savedAt: _a, ...x } = a;
  const { savedAt: _b, ...y } = b;
  return JSON.stringify(x) !== JSON.stringify(y);
}

/**
 * Spółka po id (cyfry) albo — stary zapis — po skrócie (`companies.name`, dokładnie).
 * Retest runda 3 (H3): same cyfry bez spółki o takim id → próba po skrócie (stary zapis skrótem „2000”).
 */
export function findControllerCompany(ref: string): CompanyRow | undefined {
  const wanted = ref.trim();
  if (!wanted) return undefined;
  if (/^\d{1,9}$/.test(wanted)) {
    const byId = db.select().from(schema.companies).where(eq(schema.companies.id, Number(wanted))).get();
    if (byId) return byId;
  }
  return db.select().from(schema.companies).where(eq(schema.companies.name, wanted)).get();
}

/**
 * Aktywne spółki z NIEPUSTYM NIP-em (R11: `nip = ''` się nie liczy) — kandydatki na administratora, gdy nic nie
 * wybrano. Retest runda 3 (S1): NIE bierzemy „pierwszej” — jedna kandydatka zostaje zapisana jawnie, kilka = blokada.
 */
function controllerCandidates(): CompanyRow[] {
  return db
    .select()
    .from(schema.companies)
    .where(and(eq(schema.companies.active, true), isNotNull(schema.companies.nip), sql`trim(${schema.companies.nip}) <> ''`))
    .orderBy(asc(schema.companies.id))
    .all();
}

/**
 * Stare ustawienie (skrót) → id, raz, przy odczycie. Zwraca bieżącą wartość ustawienia (po ewentualnej zamianie).
 * Skrót, którego już nie ma w kartotece, zostaje (klauzula: migawka albo sama nazwa + ostrzeżenie).
 */
export function resolveControllerSetting(): string {
  const cur = (getCompanyConfig().values.publicFormControllerCompany ?? "").trim();
  if (!cur) return adoptSoleCandidate();
  if (/^\d{1,9}$/.test(cur)) {
    // H3: cyfry bez spółki o takim id, a jest spółka o takim skrócie → stary zapis skrótem; zamieniamy na id.
    const byId = db.select({ id: schema.companies.id }).from(schema.companies).where(eq(schema.companies.id, Number(cur))).get();
    if (byId) return cur;
  }
  const row = findControllerCompany(cur);
  if (!row) return cur;
  try {
    setSetting(CONTROLLER_SETTING_KEY, String(row.id), null);
    if (hasNip(row.nip) && !readControllerSnapshot()) setSetting(CONTROLLER_SNAPSHOT_KEY, JSON.stringify(snapshotOf(row)), null);
    console.warn(`[public-form] ustawienie administratora danych zamienione ze skrótu „${cur}” na id spółki ${row.id}`);
  } catch (err) {
    console.error("[public-form] nie udało się zamienić ustawienia administratora na id:", err);
  }
  return String(row.id);
}

/**
 * Retest runda 3 (S1): nic nie wybrano, a w kartotece jest DOKŁADNIE jedna aktywna spółka z NIP-em → zapisujemy ją
 * jawnie (id + migawka), jak przy zamianie skrótu na id. Od tej chwili obowiązuje logika R2 (archiwizacja tej spółki =
 * migawka + ostrzeżenie, nigdy inna spółka). Przy kilku albo żadnej — nic nie zapisujemy (formularz zablokowany).
 */
function adoptSoleCandidate(): string {
  const rows = controllerCandidates();
  if (rows.length !== 1) return "";
  const row = rows[0]!;
  try {
    setSetting(CONTROLLER_SETTING_KEY, String(row.id), null);
    setSetting(CONTROLLER_SNAPSHOT_KEY, JSON.stringify(snapshotOf(row)), null);
    console.warn(`[public-form] administrator danych nie był wybrany — jedyna aktywna spółka z NIP-em „${row.name}” (id ${row.id}) zapisana jako wybrana`);
    logActivity(db, {
      entityType: "public_form",
      entityId: 0,
      user: null,
      action: "created",
      field: "controller_adopted",
      summary: `Formularz na stronie: administrator danych nie był wybrany — zapisano jedyną aktywną spółkę z NIP-em „${row.name}” (NIP ${(row.nip ?? "").trim()}). Zmienisz to w Administracja → Firma.`,
    });
  } catch (err) {
    console.error("[public-form] nie udało się zapisać jedynej spółki jako administratora:", err);
    return "";
  }
  return String(row.id);
}

/*
 * Ostrzeżenie w logu RAZ na stan (retest runda 2, R2) — wcześniej `console.warn` przy każdym `/start`, zgłoszeniu
 * i odmowie (zalew logu). Ten sam stan przypominamy najwyżej raz na 6 h.
 */
const WARN_REPEAT_MS = 6 * 60 * 60_000;
let lastWarn: { key: string; at: number } | null = null;
function warnControllerOnce(key: string, text: string): void {
  const now = Date.now();
  if (lastWarn && lastWarn.key === key && now - lastWarn.at < WARN_REPEAT_MS) return;
  lastWarn = { key, at: now };
  console.warn(`[public-form] ${text}`);
}
/** Tylko testy. */
export function __resetControllerWarning(): void {
  lastWarn = null;
}

interface ControllerData {
  status: ControllerStatus;
  warning: string | null;
  id: number | null;
  name: string | null;
  legalName: string;
  displayName: string;
  address: string;
  nip: string | null;
  krs: string | null;
}

function dataOf(src: { fullName?: string | null; name?: string | null; contractName?: string | null; address?: string | null; postalCode?: string | null; city?: string | null; nip?: string | null; krs?: string | null } | null | undefined, fallbackName: string) {
  const legalName = (src?.fullName || src?.name || fallbackName || "").trim();
  const displayName = (src?.contractName || legalName || fallbackName || "Alfa Group").trim();
  const tail = [src?.postalCode, src?.city].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  const address = [src?.address?.trim(), tail].filter(Boolean).join(", ");
  return { legalName: legalName || displayName, displayName, address, nip: hasNip(src?.nip) ? src!.nip!.trim() : null, krs: src?.krs ?? null };
}

/**
 * Administrator danych dla klauzuli. `ref` — id (albo stary skrót) z ustawień lub z podglądu panelu.
 * `persist` — wolno odświeżyć migawkę i zalogować ostrzeżenie (odczyt „prawdziwy”, nie podgląd szkicu).
 */
function resolveController(ref: string, persist: boolean): ControllerData {
  const companyName = getCompanyConfig().values.companyName;
  if (!ref) {
    // Retest runda 3 (S1): brak jawnego wyboru = brak zgadywania. Jedną kandydatkę prawdziwy odczyt już zapisał
    // (`adoptSoleCandidate`); tu trafia podgląd szkicu z pustym wyborem albo stan „kilka / żadna”.
    const rows = controllerCandidates();
    if (rows.length === 0) {
      const warning = "Formularz na stronie NIE przyjmuje zgłoszeń: w kartotece Spółek nie ma aktywnej spółki z NIP-em, więc nie ma kogo wskazać jako administratora danych w klauzuli RODO. Uzupełnij spółkę i wybierz ją w Administracja → Firma.";
      if (persist) warnControllerOnce("none", warning);
      return { status: "none", warning, id: null, name: null, ...dataOf(null, companyName) };
    }
    if (rows.length > 1) {
      const names =
        rows.slice(0, 5).map((r) => `„${r.name}”`).join(", ") + (rows.length > 5 ? ` i ${rows.length - 5} innych` : "");
      const warning = `Formularz na stronie NIE przyjmuje zgłoszeń: administrator danych nie jest wybrany, a aktywnych spółek z NIP-em jest ${rows.length} (${names}). Wybierz spółkę-administratora w Administracja → Firma → „Formularz zgłoszeń na stronie”.`;
      if (persist) warnControllerOnce(`unselected:${rows.map((r) => r.id).join(",")}`, warning);
      return { status: "unselected", warning, id: null, name: null, ...dataOf(null, companyName) };
    }
    const row = rows[0]!;
    return { status: "default", warning: null, id: row.id, name: row.name, ...dataOf(row, companyName) };
  }
  const row = findControllerCompany(ref);
  const snap = readControllerSnapshot();
  const wantedId = row?.id ?? (/^\d{1,9}$/.test(ref) ? Number(ref) : null);
  if (row && row.active && hasNip(row.nip)) {
    if (persist) {
      const next = snapshotOf(row);
      if (snapshotDiffers(snap, next)) {
        // H5: ten sam wiersz, ale inny NIP = najpewniej INNA osoba prawna („przerobiony” wiersz kartoteki) — ślad dla admina.
        if (snap && snap.id === next.id && snap.nip !== next.nip) {
          try {
            logActivity(db, {
              entityType: "public_form",
              entityId: 0,
              user: null,
              action: "updated",
              field: "controller_nip_changed",
              summary: `Formularz na stronie: spółka-administrator danych „${row.name}” zmieniła NIP w kartotece (${snap.nip} → ${next.nip}; nazwa: ${snap.fullName ?? snap.name} → ${next.fullName ?? next.name}) — klauzula RODO podaje nowe dane. Jeśli to inna osoba prawna, wybierz właściwego administratora w Administracja → Firma.`,
            });
          } catch (err) {
            console.error("[public-form] nie udało się zapisać śladu zmiany NIP-u administratora:", err);
          }
        }
        try {
          setSetting(CONTROLLER_SNAPSHOT_KEY, JSON.stringify(next), null);
        } catch (err) {
          console.error("[public-form] nie udało się odświeżyć migawki administratora:", err);
        }
      }
    }
    return { status: "ok", warning: null, id: row.id, name: row.name, ...dataOf(row, companyName) };
  }
  const why = !row ? "została usunięta z kartoteki Spółek" : !row.active ? "jest nieaktywna" : "nie ma NIP-u w kartotece Spółek";
  const label = row?.name ?? snap?.name ?? ref;
  if (snap && (wantedId == null || snap.id === wantedId)) {
    const warning = `Spółka-administrator danych „${label}” ${why} — klauzula RODO formularza na stronie podaje jej ostatnie zapisane dane (z ${snap.savedAt} UTC). Wybierz administratora ponownie w Administracja → Firma.`;
    if (persist) warnControllerOnce(`snapshot:${wantedId}:${why}`, warning);
    return { status: "snapshot", warning, id: snap.id, name: row?.name ?? snap.name, ...dataOf(snap, companyName) };
  }
  const warning = `Spółka-administrator danych „${label}” ${why}, a zapisanych danych administratora brak — klauzula RODO podaje samą nazwę, bez adresu i NIP-u. Wybierz administratora w Administracja → Firma.`;
  if (persist) warnControllerOnce(`missing:${ref}:${why}`, warning);
  const src = row ? { ...row, nip: row.nip } : { name: label };
  return { status: "missing", warning, id: row?.id ?? null, name: row?.name ?? null, ...dataOf(src, label) };
}

/**
 * Spółka-administrator: wskazana w ustawieniach (po id; stary zapis — po skrócie, zamieniany na id). Gdy nic nie
 * wybrano (S1, runda 3): jedyna aktywna spółka z NIP-em zostaje zapisana jako wybrana, a przy kilku / żadnej formularz
 * jest zablokowany (`formAvailable: false`). Gdy wskazanej nie ma / nieaktywna / bez NIP-u — migawka, nigdy inna spółka.
 */
export function publicFormCompany(over: PublicFormOverrides = {}): PublicFormCompany {
  const v = getCompanyConfig().values;
  const fromSettings = over.controller === undefined;
  const ref = fromSettings ? resolveControllerSetting() : over.controller!.trim();
  const ctl = resolveController(ref, fromSettings);
  return {
    displayName: ctl.displayName,
    legalName: ctl.legalName,
    address: ctl.address,
    nip: ctl.nip,
    krs: ctl.krs,
    phone: (over.phone ?? v.publicFormPhone).trim(),
    privacyEmail: (over.privacyEmail ?? v.publicFormPrivacyEmail).trim(),
    contactEmail: ((over.contactEmail ?? v.publicFormContactEmail).trim() || (over.privacyEmail ?? v.publicFormPrivacyEmail).trim()),
    controllerMatched: ctl.status === "ok" || ctl.status === "default",
    controllerName: ctl.status === "ok" ? ctl.name : null,
    controllerId: ctl.id,
    controllerStatus: ctl.status,
    controllerWarning: ctl.warning,
    formAvailable: !CONTROLLER_BLOCKING.includes(ctl.status),
  };
}

/** Treść klauzuli z podstawionymi danymi + jej wersja (skrót treści). */
export function publicFormRodo(company = publicFormCompany(), clause?: string): { text: string; version: string } {
  const custom = (clause ?? getCompanyConfig().values.publicFormRodoClause).trim();
  const contact = [
    company.privacyEmail ? `e-mail ${company.privacyEmail}` : "",
    company.phone ? `telefon ${company.phone}` : "",
    company.address ? `listownie na adres ${company.address}` : "",
  ].filter(Boolean).join(", ") || "na adres siedziby Administratora";
  const text = (custom || DEFAULT_RODO_CLAUSE)
    .replace(/\{administrator\}/g, company.legalName || company.displayName)
    .replace(/\{adres\}/g, company.address ? `z siedzibą: ${company.address}` : "")
    .replace(/\{nip\}/g, company.nip ? `, NIP ${company.nip}` : "")
    .replace(/\{krs\}/g, company.krs ? `, KRS ${company.krs}` : "")
    .replace(/\{email\}/g, company.privacyEmail)
    .replace(/\{telefon\}/g, company.phone)
    .replace(/\{kontakt\}/g, contact);
  const version = createHash("sha256").update(text).digest("hex").slice(0, 12);
  return { text, version };
}
