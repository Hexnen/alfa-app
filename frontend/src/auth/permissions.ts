import { useAuth, type AuthUser } from "./AuthProvider";

export type PermLevel = "none" | "view" | "edit";
export type PermissionMap = Record<string, "view" | "edit">;

export interface TabDef {
  key: string;
  label: string;
  group: string;
}

// Kanoniczny katalog zakładek — MUSI być zsynchronizowany z backendem
// (src/lib/auth/permissions.ts). Te same klucze i etykiety.
export const TABS: TabDef[] = [
  { key: "contractors", label: "Kontrahenci", group: "Ogólne" },
  { key: "objects", label: "Obiekty", group: "Ogólne" },
  { key: "handlowcy", label: "Handlowcy", group: "Ogólne" },
  { key: "spolki", label: "Spółki", group: "Ogólne" },
  { key: "contracts", label: "Umowy", group: "Ogólne" },
  { key: "orders", label: "Zlecenia", group: "Ogólne" },
  // Analityka — widoki finansowe (przychód/koszt/zysk). Każda podzakładka ma
  // WŁASNY klucz, bo pokazują dane o różnej wrażliwości (rentowność klientów,
  // obiektów i wynagrodzenia handlowców) i nadaje się je nadawać osobno.
  { key: "analityka/kontrahenci", label: "Kontrahenci", group: "Analityka" },
  { key: "analityka/obiekty", label: "Obiekty", group: "Analityka" },
  { key: "analityka/handlowcy", label: "Handlowcy", group: "Analityka" },
  // Kolejność jak w menu: od danych ustawianych RAZ (normy, słowniki) do
  // roboty comiesięcznej (godziny → wynagrodzenia).
  { key: "kadry/normy", label: "Normy", group: "Kadry" },
  // Słownik działów firmy — osobny klucz od obiektów, bo to inny byt: godziny
  // działu są kosztem ogólnym, nie kosztem klienta.
  { key: "kadry/dzialy", label: "Działy", group: "Kadry" },
  { key: "kadry/obiekty", label: "Obiekty", group: "Kadry" },
  // Pracownicy = kartoteka osób razem z umowami (dawne "kadry/umowy");
  // biuro trafiło do Wynagrodzeń. Stare klucze mapuje backend.
  { key: "kadry/pracownicy", label: "Pracownicy", group: "Kadry" },
  { key: "kadry/godziny", label: "Godziny", group: "Kadry" },
  { key: "kadry/wynagrodzenia", label: "Wynagrodzenia", group: "Kadry" },
  // Dziennik zmian Kadr (kto, kiedy, co zmienił) — patrz bliźniaczy wpis
  // w src/lib/auth/permissions.ts.
  { key: "kadry/historia", label: "Historia", group: "Kadry" },
  // Dział handlowy — lejek szans, aktywności i własny kalendarz. Osobne klucze
  // per podzakładka, bo pulpit i kalendarz nadaje się dać szerzej niż kartotekę
  // szans z kwotami. Klucz „handlowcy" (słownik) zostaje w grupie Ogólne.
  { key: "handlowy/pulpit", label: "Pulpit", group: "Handlowy" },
  { key: "handlowy/leady", label: "Leady", group: "Handlowy" },
  { key: "handlowy/kontakty", label: "Kontakty", group: "Handlowy" },
  { key: "handlowy/aktywnosci", label: "Aktywności", group: "Handlowy" },
  { key: "handlowy/kalendarz", label: "Kalendarz", group: "Handlowy" },
  // NIE ekran, tylko zasięg: bez tego klucza handlowiec widzi wyłącznie SWOJE szanse,
  // kontakty i wydarzenia (src/lib/sales-scope.ts, docs/HANDLOWY-WIDOCZNOSC.md).
  // Kierownik działu dostaje go na `view` — poziom `edit` niczego więcej nie daje.
  { key: "handlowy/wszystkie", label: "Widzi cały dział (kierownik)", group: "Handlowy" },
  // Mini-Kadry sekcji: godziny WŁASNEGO działu (lustro src/lib/auth/permissions.ts).
  // Klucz nie otwiera Kadr — daje wgląd i edycję wyłącznie we wpisy działów
  // swojej sekcji (zawężenie po stronie backendu: src/lib/hr-scope.ts).
  { key: "handlowy/godziny", label: "Godziny działu", group: "Handlowy" },
  { key: "cma/raporty", label: "Raporty", group: "CMA" },
  { key: "cma/trendy", label: "Trendy", group: "CMA" },
  { key: "cma/braki-kamer", label: "Braki kamer", group: "CMA" },
  // Mapowanie rejestru monitoringu na kartotekę obiektów — osobny klucz, bo to
  // ekran edycji powiązań, a nie kolejny raport.
  { key: "cma/obiekty", label: "Obiekty", group: "CMA" },
  // Firmy grup interwencyjnych, warunki per obiekt i rejestr podjazdów —
  // osobny klucz, bo dane widzi też karta obiektu (4. sekcja) i nie ma ich
  // dostawać każdy, kto czyta raporty CMA.
  { key: "cma/grupy-interwencyjne", label: "Grupy interwencyjne", group: "CMA" },
  // Raporty z podjazdów z systemu monitoringu (mail/upload) — lustro wpisu w
  // src/lib/auth/permissions.ts; „Utwórz rozliczenie” dopisuje do Grup interwencyjnych.
  { key: "cma/podjazdy", label: "Podjazdy", group: "CMA" },
  { key: "cma/ustawienia", label: "Ustawienia", group: "CMA" },
  /*
   * WYJĄTEK OD REGUŁY „klucz == ścieżka SPA” (jak `technical/oferty-koszty`):
   * przełącznik widoczności DANYCH WRAŻLIWYCH z CMA na karcie obiektu — osoby
   * upoważnione z telefonami, hasła i hasła pod przymusem, urządzenia z kartami
   * SIM, Dane dodatkowe 3–5 (tabela `object_cma_secure`). view = odczyt jawnym
   * tekstem, edit = zapis; bez klucza API zwraca „••••”. Nie ma trasy ani wpisu
   * w API_TAB_MAP — czytają go `GET/PUT /objects/:id/cma-secure`.
   * docs/OBIEKT-DANE-CMA.md.
   */
  { key: "cma/dane-wrazliwe", label: "Osoby upoważnione i hasła obiektów", group: "CMA" },
  { key: "cma/godziny", label: "Godziny działu", group: "CMA" },
  { key: "technical/realizacje", label: "Realizacje", group: "Techniczny" },
  { key: "technical/protokoly", label: "Protokoły", group: "Techniczny" },
  { key: "technical/wyceny", label: "Wyceny", group: "Techniczny" },
  { key: "technical/cennik", label: "Cennik", group: "Techniczny" },
  // Lustro wpisów z src/lib/auth/permissions.ts — katalog usług i oferty.
  { key: "technical/uslugi", label: "Usługi", group: "Techniczny" },
  { key: "technical/oferty", label: "Oferty", group: "Techniczny" },
  // Nie zakładka, tylko przełącznik widoczności kosztów i marży na ofertach —
  // patrz komentarz przy odpowiedniku w backendzie. Celowo poza NAVIGABLE_KEYS.
  { key: "technical/oferty-koszty", label: "Oferty — koszty i marża", group: "Techniczny" },
  { key: "technical/technicy", label: "Technicy", group: "Techniczny" },
  { key: "technical/obiekty", label: "Obiekty", group: "Techniczny" },
  { key: "technical/magazyn", label: "Magazyn", group: "Techniczny" },
  // Lustro wpisu z src/lib/auth/permissions.ts — biblioteka manuali.
  { key: "technical/manuale", label: "Manuale", group: "Techniczny" },
  { key: "technical/kalendarz", label: "Kalendarz", group: "Techniczny" },
  { key: "technical/projekty", label: "Projekty", group: "Techniczny" },
  { key: "technical/szablony", label: "Szablony", group: "Techniczny" },
  { key: "technical/godziny", label: "Godziny działu", group: "Techniczny" },
  { key: "ofi", label: "OFI", group: "OFI" },
  // Pierwsza realna podzakładka OFI — sekcja obejmuje dwa działy (OFI
  // i Operacyjny), więc jako jedyna pokazuje kolumnę „Dział” i posterunki.
  { key: "ofi/godziny", label: "Godziny działu", group: "OFI" },
  // Lustro wpisu z src/lib/auth/permissions.ts — panel technika (/technik):
  // podgląd własnych zleceń (view) i praca w terenie z protokołem (edit).
  { key: "technik", label: "Panel technika", group: "Technik" },
];

const TAB_KEY_SET = new Set(TABS.map((t) => t.key));

/**
 * Klucze, które NIE są ścieżkami SPA — uprawnienia doprecyzowujące widoczność
 * danych wewnątrz innej zakładki. Nie wolno po nich nawigować ani ich
 * dopasowywać do adresu, bo `AccessGuard` odesłałby użytkownika donikąd.
 */
const NON_NAVIGABLE_KEYS = new Set(["technical/oferty-koszty", "cma/dane-wrazliwe", "handlowy/wszystkie"]);

/**
 * Mapuje ścieżkę SPA na klucz zakładki. Ścieżki szczegółowe bez własnego
 * klucza (np. /orders/formularz, /objects/5) dziedziczą uprawnienie z
 * nadrzędnej zakładki. Zwraca null dla ścieżek nieobjętych katalogiem.
 */
export function tabKeyForPath(pathname: string): string | null {
  let key = pathname.replace(/^\//, "").split("?")[0];
  while (key) {
    if (TAB_KEY_SET.has(key) && !NON_NAVIGABLE_KEYS.has(key)) return key;
    const i = key.lastIndexOf("/");
    if (i < 0) break;
    key = key.slice(0, i);
  }
  return null;
}

/**
 * Klucze, które same w sobie są „stroną startową” sekcji — kolejność = priorytet
 * przy wyborze strony głównej konta, które nie widzi Dashboardu (QA W8).
 * Handlowiec ląduje na swoim pulpicie, nie na zerach z kartoteki.
 */
const HOME_PRIORITY = [
  "handlowy/pulpit",
  "handlowy/leady",
  "orders",
  "objects",
  "contractors",
  "technical/kalendarz",
  "technical/projekty",
  "technical/oferty",
];

/** Klucze, które pokazuje Dashboard („/”) — kartoteka i umowy. */
export const DASHBOARD_KEYS = ["contractors", "objects", "contracts"] as const;

/**
 * Strona, na której konto ma sens wylądować: „/” (Dashboard), gdy widzi choć
 * jedną kartotekę z Dashboardu; inaczej pierwsza dostępna zakładka (pulpit
 * handlowy przed resztą). `null` = konto bez żadnej zakładki.
 */
export function homePathFor(user: AuthUser | null): string | null {
  if (!user) return null;
  if (user.role === "admin") return "/";
  if (DASHBOARD_KEYS.some((k) => canView(user, k))) return "/";
  for (const k of HOME_PRIORITY) if (canView(user, k)) return `/${k}`;
  const any = TABS.find(
    (t) => !NON_NAVIGABLE_KEYS.has(t.key) && t.key !== "technik" && canView(user, t.key)
  );
  return any ? `/${any.key}` : null;
}

/** Etykieta zakładki dla komunikatu „Brak dostępu” („Ogólne · Zlecenia”). */
export function tabLabelFor(key: string): string | null {
  const t = TABS.find((x) => x.key === key);
  if (!t) return null;
  return t.group === "Ogólne" ? t.label : `${t.group} · ${t.label}`;
}

export function levelFor(user: AuthUser | null, tabKey: string): PermLevel {
  if (!user) return "none";
  if (user.role === "admin") return "edit";
  // Lustro backendu: rola „technik" ma /technik i nic poza tym.
  if (user.role === "technik") return tabKey === "technik" ? "edit" : "none";
  const v = user.permissions?.[tabKey];
  return v === "edit" ? "edit" : v === "view" ? "view" : "none";
}

export function canView(user: AuthUser | null, tabKey: string): boolean {
  const l = levelFor(user, tabKey);
  return l === "view" || l === "edit";
}

export function canEdit(user: AuthUser | null, tabKey: string): boolean {
  return levelFor(user, tabKey) === "edit";
}

export interface Perms {
  user: AuthUser | null;
  isAdmin: boolean;
  level: (tabKey: string) => PermLevel;
  canView: (tabKey: string) => boolean;
  canEdit: (tabKey: string) => boolean;
}

/** Hook uprawnień dla komponentów. */
// eslint-disable-next-line react-refresh/only-export-components
export function usePerms(): Perms {
  const { user } = useAuth();
  return {
    user,
    isAdmin: user?.role === "admin",
    level: (k) => levelFor(user, k),
    canView: (k) => canView(user, k),
    canEdit: (k) => canEdit(user, k),
  };
}
