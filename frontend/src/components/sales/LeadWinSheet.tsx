/**
 * ARKUSZ „WYGRANA — UTWÓRZ ZLECENIE” (Faza 1, kontrakt: docs/PIPELINE-FAZA-1-KONTRAKT.md §C).
 *
 * Jedne drzwi do wygranej — zastępuje w module handlowym trzy dawne: „Wygrana”
 * (konwersja), „Utwórz zlecenie” (kreator biura) i „Akceptuj” w ofercie.
 *
 * Zasada: handlowiec WYBIERA, a nie przepisuje. Wartości przychodzą gotowe
 * z `GET /leads/:id/win-prefill` (oferta > obiekt z kartoteki > szansa >
 * kontrahent), każde pole mówi, skąd ma wartość, a na wierzchu stoi tylko pięć
 * rzeczy, które naprawdę się decyduje: oferta, start usług, długość umowy,
 * abonament, liczba kamer i kontakt na obiekcie. Reszta (płatnik, obiekt,
 * zlecający) jest zwinięta z podsumowaniem — rozwija się sama, gdy czegoś
 * w niej brakuje. Braki są na czerwono, bo tu blokują zapis.
 *
 * Wysyłamy tylko pola zmienione ręcznie — resztę backend uzupełnia z prefillu
 * sam (ta sama funkcja liczy prefill i zapis, więc nie ma dwóch prawd).
 *
 * Telefon (~390 px): pełnoekranowy arkusz, przewijane wnętrze, przyklejona
 * stopka z jedną główną akcją; pola h-11, właściwe klawiatury (tel/email/numeric).
 *
 * FAZA 2 (R2): istniejący obiekt → tabelka „było → będzie” (usługi, kamery,
 * abonament, koniec umowy; stan DOCELOWY podaje handlowiec, przyrost pokazujemy
 * wyliczony), pola znane z kartoteki tylko do odczytu. Odnowienie (`mode:
 * renewal`) = „Wygrana — zmień warunki”: bez zlecenia, tylko „od kiedy”, długość
 * umowy i tabelka. Braki bramki wygranej z `missingItems` (klucze ReadinessItem
 * mapowane na pola arkusza; te, których arkusz nie ma — lista „uzupełnij na karcie”).
 *
 * [zm. R3] (Faza 3, F3): `writeBlock` — odnowienie na obiekcie spoza portfela:
 * zamiast martwego przycisku komunikat „zatwierdza opiekun klienta lub biuro”;
 * `canEditChanges: false` — tabelka „było → będzie” tylko do odczytu, liczona
 * na żywo z pól arkusza (oferta, abonament, kamery), body bez `changes`;
 * `earliestChangeDate` — minimum pola daty; linie „Abonament GI/OFI”
 * (`monthlyGi`/`monthlyOfi`, część łącznego abonamentu) przy usługach gi/ofi.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardList,
  FileText,
  Loader2,
  Lock,
  MapPin,
  Pencil,
  Trophy,
  User,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Section } from "@/components/ui/section";
import { WarningsList } from "@/components/ui/warnings-list";
import { usePerms } from "@/auth/permissions";
import {
  apiErrorBody,
  apiErrorCode,
  apiErrorMissing,
  apiErrorMissingItems,
  apiErrorStatus,
  leadsApi,
  offersApi,
  type ReadinessItem,
  type ServiceState,
  type LeadWinInput,
  type LeadWinOfferOption,
  type LeadWinPrefill,
  type LeadWinResult,
  type LeadWinValues,
  type WinSource,
  warningsOf,
} from "@/lib/api";
import { INVOICE_ISSUERS, OBJECT_KINDS } from "@/lib/orderIntakeSteps";
import { OFFER_STATUS_META } from "@/components/offers/offersShared";
import { camerasCount, pillClass } from "@/lib/calendar-labels";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { SERVICE_BY_KEY, serviceLabel } from "@/lib/serviceRegistry";
import { WIN_KEY_FROM_READINESS, endDateAfterChange, monthlyTotalOf, targetFromWinValues } from "@/lib/leadReadiness";
import { ServiceChangesTable } from "./ServiceChangesTable";
import { isDirectInput, resolveMapsLink, reverseGeocode } from "@/lib/maps-url";
import { useBackToClose, useUnloadGuard } from "@/lib/useSheetGuards";
import { firstOfNextMonth } from "@/lib/leadReadiness";
import { DecimalField } from "@/components/DecimalField";
import {
  AMOUNT_RULES,
  COUNT_RULES,
  MONTHS_RULES,
  SETUP_AMOUNT_RULES,
  numberFieldError,
  numberToField,
  parseDecimalFieldValue,
  type DecimalRules,
} from "@/lib/numberField";

type Key = keyof LeadWinValues;

/**
 * [zm. R4, W3-3] Warunki, które przy `termsLocked` biorą się wyłącznie z prefillu (oferta >
 * projekt > szansa) — pola tylko do odczytu, inne wartości odrzuca backend (403).
 */
const TERM_KEYS: ReadonlySet<Key> = new Set<Key>([
  "cameraCount",
  "monthlyAmount",
  "monthlyGi",
  "monthlyOfi",
  "contractLengthMonths",
  "rentalAmount",
  "rentalLengthMonths",
]);

/**
 * R9 (ADV3-1): w trybie zlecenia (rozbudowa) długość umowy, której nie niesie ani oferta, ani
 * szansa, wpisuje handlowiec w arkuszu (szybki wybór 12/24/36) — backend przyjmuje ją wtedy
 * jako warunek zlecenia. Wartość z oferty/szansy dalej jest zablokowana; odnowienie bez zmian.
 */
const monthsOpenIn = (p: LeadWinPrefill | null | undefined): boolean =>
  !!p && p.mode !== "renewal" && (p.values.contractLengthMonths == null || String(p.values.contractLengthMonths) === "");
/** Czy warunek `k` jest przy tym prefillu tylko do odczytu (wartość z oferty). */
const termLockedIn = (p: LeadWinPrefill | null | undefined, k: Key): boolean =>
  !!p?.termsLocked && TERM_KEYS.has(k) && !(k === "contractLengthMonths" && monthsOpenIn(p));

/** Etykiety pól — te same słowa, co w formularzu zlecenia biura. */
const FIELD_LABEL: Partial<Record<Key, string>> = {
  requesterName: "Osoba zlecająca",
  requesterPhone: "Telefon zlecającego",
  requesterEmail: "E-mail zlecającego",
  payerName: "Płatnik",
  payerNip: "NIP płatnika",
  payerInvoiceEmail: "E-mail do faktur",
  objectName: "Nazwa obiektu",
  objectKind: "Rodzaj obiektu",
  objectAddress: "Adres obiektu",
  objectCity: "Miasto",
  objectLocationUrl: "Pinezka (link do mapy)",
  contactPerson: "Kontakt na obiekcie",
  contactPhone: "Telefon na obiekcie",
  contactEmail: "E-mail na obiekcie",
  isCameraInstallation: "Montaż kamer",
  cameraCount: "Liczba kamer",
  interventionGroup: "Grupa interwencyjna",
  videoReception: "Wideorecepcja",
  monthlyAmount: "Abonament (zł/mies.)",
  monthlyGi: "w tym grupa interwencyjna (zł/mies.)",
  monthlyOfi: "w tym ochrona fizyczna (zł/mies.)",
  contractLengthMonths: "Długość umowy (mies.)",
  rentalAmount: "Dzierżawa (zł/mies.)",
  rentalLengthMonths: "Okres dzierżawy (mies.)",
  setupAmount: "Wdrożenie / montaż jednorazowo (zł netto)",
  invoiceIssuer: "Wystawca faktury",
  serviceStartDate: "Start usług",
  installationStartDate: "Start montażu",
  notes: "Uwagi do zlecenia",
  objectInstallationType: "Instalacja",
  objectServices: "Usługi obiektu",
  contractorAddress: "Adres płatnika",
  contractorCity: "Miasto płatnika",
  contractorPostalCode: "Kod pocztowy płatnika",
  contractorPhone: "Telefon płatnika",
  contractorEmail: "E-mail płatnika",
};

const SOURCE_LABEL: Record<WinSource, string> = {
  offer: "z oferty",
  project: "z projektu CCTV",
  object: "z kartoteki obiektu",
  lead: "z szansy",
  contractor: "z kartoteki klienta",
  default: "domyślnie",
};

const isEmpty = (v: unknown): boolean =>
  v == null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

/**
 * S2-2 (test S2) — lustro `addressOk` z `winGate`: po usunięciu białych i niewidocznych znaków zostaje co najmniej jedna
 * litera lub cyfra („12”, „7e”, „5/7”, „Łódź” — tak; „.”, „—”, sam ZWSP — nie).
 */
const addressOk = (v: unknown): boolean => typeof v === "string" && /[\p{L}\p{N}]/u.test(v);
const ADDRESS_MSG = "Wpisz adres obiektu — ulica i numer albo miejscowość";
/** Próg kwoty abonamentu (S-3): poniżej 1 grosza = brak kwoty. */
const amountOk = (v: unknown): boolean => Number(v) >= 0.01;

/*
 * Pola liczbowe arkusza trzymają TEKST wpisu (kwoty-reguła 2026-11-30): wcześniej każdy znak szedł przez
 * `parseFloat`, więc przecinka nie dało się wpisać („1,” → 1), „1 234,56” dawało 1, a wklejone „1.500” — cicho 1,5 zł
 * abonamentu w zleceniu. Parser i reguły są wspólne z formularzem zlecenia (`lib/numberField`): kwoty z R6
 * („1.500” = błąd pola), sztuki i miesiące — liczby całkowite. Śmieci to błąd przy polu, nie cicha wartość.
 */
const NUM_RULES: Partial<Record<Key, DecimalRules>> = {
  monthlyAmount: AMOUNT_RULES,
  monthlyGi: AMOUNT_RULES,
  monthlyOfi: AMOUNT_RULES,
  cameraCount: COUNT_RULES,
  contractLengthMonths: MONTHS_RULES,
  setupAmount: SETUP_AMOUNT_RULES,
};
const numRules = (k: Key): DecimalRules => NUM_RULES[k] ?? { min: 0, empty: "null" };

/** Typowe długości umowy — szybki wybór w arkuszu (nie wartość domyślna). */
const CONTRACT_MONTH_CHIPS = [12, 24, 36] as const;

/** Pole o wysokości przyjaznej dotykowi: 44 px na telefonie, 36 px od `sm`. */
const FIELD_H = "h-11 sm:h-9";

const LEASE_LABEL: Record<LeadWinOfferOption["leaseMode"], string> = {
  none: "zakup",
  y1: "dzierżawa 12 mies.",
  y2: "dzierżawa 24 mies.",
  custom: "dzierżawa",
};

/** Etykieta + źródło + znacznik braku wokół jednego pola arkusza. */
function WinField({
  k,
  label,
  children,
  hint,
  miss,
  source,
  req,
  error,
}: {
  k: Key;
  label?: string;
  children: ReactNode;
  hint?: ReactNode;
  miss: boolean;
  source?: WinSource;
  req: boolean;
  /** S2-2: co dokładnie jest nie tak z polem (tekst pod polem, czerwony). */
  error?: string;
}) {
  return (
    <div className="min-w-0 space-y-1" data-missing={miss ? "1" : undefined} data-testid={`win-field-${k}`}>
      <Label htmlFor={`win-${k}`} className={cn("flex flex-wrap items-baseline gap-x-1.5 text-xs", miss && "text-destructive")}>
        {label ?? FIELD_LABEL[k] ?? k}
        {req && <span className="text-destructive">*</span>}
        {source && !miss && <span className="font-normal text-muted-foreground">· {SOURCE_LABEL[source]}</span>}
        {miss && <span className="font-normal">· uzupełnij</span>}
      </Label>
      {children}
      {miss && error && (
        <p className="text-[11px] font-medium text-destructive" role="alert" data-testid={`win-error-${k}`}>
          {error}
        </p>
      )}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function LeadWinSheet({
  open,
  leadId,
  initialOfferId,
  onClose,
  onWon,
  onChanged,
}: {
  open: boolean;
  leadId: number;
  /** Oferta wybrana z góry (np. „Wygrana” przy wierszu oferty albo z edytora). */
  initialOfferId?: number | null;
  onClose: () => void;
  /** Po udanym zapisie — rodzic przeładowuje kartę/tablicę. */
  onWon: (result: LeadWinResult) => void;
  /**
   * Pkt 1 (domknięcie 2026-11-28): arkusz zmienił dane szansy bez wygranej (usunięty szkic,
   * zmiana rodzaju, nieudana próba zapisu) — rodzic przeładowuje kartę pod spodem od razu,
   * żeby oferty, kroki „Teraz” i akcja główna nie czekały na odświeżenie strony.
   */
  onChanged?: () => void;
}) {
  const { canView } = usePerms();
  const [prefill, setPrefill] = useState<LeadWinPrefill | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Wartości formularza (start: prefill) i lista pól zmienionych ręcznie. */
  const [values, setValues] = useState<LeadWinValues | null>(null);
  const [touched, setTouched] = useState<Set<Key>>(new Set());
  const [offerId, setOfferId] = useState<number | null>(initialOfferId ?? null);
  const [noOffer, setNoOffer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Braki zgłoszone przez backend (400 z `missing`) — doklejane do liczonych lokalnie. */
  const [serverMissing, setServerMissing] = useState<Key[]>([]);
  /** S2-2: etykiety braków z ostatniej odmowy (`missingItems`) — tekst błędu pod polem. */
  const [serverLabels, setServerLabels] = useState<Record<string, string>>({});
  /** H6: braki z prefillu (bramka wygranej liczona przez serwer przed pierwszą próbą). */
  const [prefillMissing, setPrefillMissing] = useState<string[]>([]);
  const [attempted, setAttempted] = useState(false);
  /** Tekst wpisany w pola liczbowe (klucz → wpis) — do wysyłki idzie liczba, ale błędny wpis zostaje widoczny. */
  const [numText, setNumText] = useState<Partial<Record<Key, string>>>({});
  const [result, setResult] = useState<LeadWinResult | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  /** Pola kluczowe z wartością z oferty są „zatwierdzone” — ✎ odsłania input. */
  const [editing, setEditing] = useState<Set<Key>>(new Set());
  /** „Było → będzie”: stan docelowy z tabelki i klucze poprawione ręcznie (→ `changes` w body). */
  const [changesAfter, setChangesAfter] = useState<ServiceState | null>(null);
  const [changesTouched, setChangesTouched] = useState<Set<keyof ServiceState>>(new Set());
  const changesTouchedRef = useRef(changesTouched);
  changesTouchedRef.current = changesTouched;
  const changesAfterRef = useRef(changesAfter);
  changesAfterRef.current = changesAfter;
  const [noChanges, setNoChanges] = useState(false);
  /** Braki z bramki, których arkusz nie ma jako pól (np. obiekt z kartoteki) — do uzupełnienia na karcie. */
  const [externalItems, setExternalItems] = useState<ReadinessItem[]>([]);
  /** [zm. R3] 403 `OBJECT_OWNER_ONLY` z zapisu (prefill mógł go nie znać — np. zmiana opiekuna w międzyczasie). */
  const [blockFromError, setBlockFromError] = useState<string | null>(null);
  /** [zm. R3] 403 `CHANGES_NEED_OBJECTS_EDIT` — ręczne poprawki tabelki ponad ofertę. */
  const [overrideRejected, setOverrideRejected] = useState(false);
  /** 400 `RENEWAL_NO_EXPANSION` — proponujemy zmianę rodzaju na „Rozbudowa” jednym kliknięciem. */
  const [kindFix, setKindFix] = useState(false);
  const [kindFixBusy, setKindFixBusy] = useState(false);
  /** T2-7: jawne „bez abonamentu” — sama sprzedaż przy usługach abonamentowych (backend: `noSubscription`). */
  const [noSubscription, setNoSubscription] = useState(false);
  /** L4 (T1-Ś2): odnowienie z datą zmiany w przyszłości — 409 `APPLY_BEFORE_EFFECTIVE` wymaga jawnego „Zapisz teraz”. */
  const [early, setEarly] = useState<{ message: string; labels: string[]; effectiveDate: string | null } | null>(null);
  const confirmEarlyRef = useRef(false);
  /** T2-4: podpowiedź adresu spod pinezki (ten sam geokoder co formularz obiektu i karta szansy). */
  const [addrHint, setAddrHint] = useState<{ url: string; street: string; city: string } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const touchedRef = useRef(touched);
  touchedRef.current = touched;
  const valuesRef = useRef(values);
  valuesRef.current = values;

  const load = useCallback(
    async (forOfferId: number | null, keepEdits: boolean, withoutOffer = false) => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await leadsApi.winPrefill(leadId, forOfferId, withoutOffer);
        const data = res.data ?? null;
        setPrefill(data);
        if (data) {
          // Zmiana oferty przelicza prefill, ale nie kasuje tego, co handlowiec
          // już poprawił ręcznie (np. datę startu).
          const prev = valuesRef.current;
          const next = { ...data.values };
          if (keepEdits && prev) {
            for (const k of touchedRef.current) {
              // [zm. R4] Warunki zablokowane — zawsze świeże z oferty, nie z wcześniejszej edycji.
              if (termLockedIn(data, k)) continue;
              (next as Record<string, unknown>)[k] = prev[k];
            }
          }
          setValues(next);
          if (!keepEdits) setNumText({});
          // Tabelka „było → będzie”: świeże wyliczenie serwera, ręczne poprawki zostają.
          if (data.changes) {
            const after = { ...data.changes.after };
            const prevAfter = changesAfterRef.current;
            if (keepEdits && prevAfter) {
              for (const k of changesTouchedRef.current) (after as Record<string, unknown>)[k] = prevAfter[k];
            }
            setChangesAfter(after);
          } else {
            setChangesAfter(null);
          }
          setExternalItems((data.missingItems ?? []).filter((i) => !(i.key in data.values) && !WIN_KEY_FROM_READINESS[i.key]));
          /*
           * H6 (bughunt 2026-11): braki bramki wygranej liczone przez serwer na prefillu
           * (np. rodzaj obiektu, pinezka, typ instalacji przy wygranej z wczesnego etapu)
           * są wymagane OD RAZU — wcześniej arkusz pokazywał je jako „domyślnie”, a serwer
           * odrzucał je dopiero po kliknięciu (druga runda). Ta sama reguła co po 400:
           * pole jest brakiem, dopóki jest puste albo nie dotknięte ręcznie.
           */
          setPrefillMissing(data.missing ?? []);
          if (!keepEdits) {
            setOfferId(data.selectedOfferId);
            setNoOffer(data.offers.filter((o) => o.selectable).length === 0);
          }
          // Grupa z brakami otwiera się sama — nie trzeba szukać, czego chce zapis.
          const miss = new Set([...data.missing, ...data.missing.flatMap((k) => WIN_KEY_FROM_READINESS[k] ?? [])]);
          setOpenGroups((g) => ({
            ...g,
            requester: g.requester || ["requesterName", "requesterPhone", "requesterEmail"].some((k) => miss.has(k as Key)),
            payer:
              g.payer ||
              [
                "payerName",
                "payerNip",
                "payerInvoiceEmail",
                "invoiceIssuer",
                "contractorAddress",
                "contractorCity",
                "contractorPostalCode",
                "contractorPhone",
                "contractorEmail",
              ].some((k) => miss.has(k as Key)),
            object:
              g.object ||
              ["objectName", "objectKind", "objectAddress", "objectCity", "objectLocationUrl", "installationStartDate", "objectInstallationType"].some(
                (k) => miss.has(k as Key)
              ),
            extra: g.extra || ["rentalAmount", "rentalLengthMonths", "contactEmail", "notes"].some((k) => miss.has(k as Key)),
          }));
        }
      } catch (e) {
        const st = apiErrorStatus(e);
        setLoadError(
          st === 404
            ? "Arkusz wygranej nie jest jeszcze dostępny (backend bez trasy /win-prefill albo szansa niewidoczna). Odśwież stronę po aktualizacji serwera."
            : e instanceof Error
              ? e.message
              : "Nie udało się wczytać danych do zlecenia."
        );
      } finally {
        setLoading(false);
      }
    },
    [leadId]
  );

  useEffect(() => {
    if (!open) return;
    void load(initialOfferId ?? null, false);
  }, [open, load, initialOfferId]);

  const set = <K extends Key>(key: K, value: LeadWinValues[K]) => {
    setValues((v) => (v ? { ...v, [key]: value } : v));
    // Wartość ustawiona wprost (chip, „bez abonamentu”, pole) zastępuje szkic tekstu pola — `num` dopisuje go po `set`.
    setNumText((d) => (key in d ? Object.fromEntries(Object.entries(d).filter(([x]) => x !== key)) : d));
    setTouched((t) => (t.has(key) ? t : new Set(t).add(key)));
    setServerMissing((m) => m.filter((x) => x !== key));
    // S2-1/S2-7: wpisana kwota ≥ 0,01 zł odznacza „bez abonamentu” — koniec sprzeczności „bez abonamentu + 500”.
    if (key === "monthlyAmount" && amountOk(value)) setNoSubscription(false);
  };

  const pickOffer = (id: number | null) => {
    if (id == null) {
      setNoOffer(true);
      setOfferId(null);
      // Prefill „bez oferty” — kwoty i okresy wracają do szansy/obiektu, ręczne poprawki zostają.
      void load(null, true, true);
      return;
    }
    setNoOffer(false);
    setOfferId(id);
    void load(id, true);
  };

  const objectExisting = prefill?.object.mode === "existing";
  const contractorExisting = prefill?.contractor.mode === "existing";
  const hasCameras =
    !!values &&
    (values.isCameraInstallation || values.objectServices.some((s) => s.service === "kamery"));

  const isRenewal = prefill?.mode === "renewal";
  /** Istniejący obiekt z różnicą „było → będzie”. */
  const withChanges = !!prefill?.changes && !!changesAfter;
  /** [zm. R3] Kolumnę „po zmianie” poprawia ręcznie tylko admin / `objects: edit` (starszy backend: wolno). */
  const canEditChanges = prefill?.canEditChanges !== false && !overrideRejected;
  /** Kamery i kwoty idą przez tabelkę tylko, gdy wolno ją edytować — inaczej przez pola arkusza. */
  const changesViaTable = withChanges && canEditChanges;
  const writeBlockMessage = prefill?.writeBlock?.message ?? blockFromError;
  /** [zm. R5, W4-1] Odnowienie zapisuje tylko biuro (admin / `objects: edit`) — inny tekst pomocniczy. */
  const officeOnly = prefill?.writeBlock?.code === "RENEWAL_NEEDS_OFFICE" || (!!blockFromError && /zatwierdza biuro/.test(blockFromError));
  /** [zm. R4, W3-3] Kwoty, kamery i długość umowy tylko z oferty — bez prawa edycji obiektów. */
  const termsLocked = !!prefill?.termsLocked && !canEditChanges;
  /** Warunek tylko do odczytu w tym arkuszu (ADV3-1: długość umowy bez oferty/szansy — edytowalna). */
  const isLockedTerm = (k: Key) => termsLocked && termLockedIn(prefill, k);
  /** ADV3-1: długość umowy wpisywana w arkuszu, bo oferta i szansa jej nie podają. */
  const monthsFromSheet = termsLocked && monthsOpenIn(prefill);
  /** [zm. R4] Odnowienie bez oferty zapisuje tylko biuro. */
  const earliestDate = prefill?.earliestChangeDate ?? null;
  /** Usługi docelowe (arkusz + tabelka) — pola linii GI/OFI pokazujemy tylko przy tych usługach. */
  const hasService = (k: "gi" | "ofi") =>
    !!values && (values.objectServices.some((x) => x.service === k) || !!changesAfter?.services.includes(k) || !!prefill?.changes?.before.services.includes(k));

  /** Tabelka tylko do odczytu: stan docelowy liczony na żywo z pól arkusza (lustro serwera). */
  const readOnlyAfter = useMemo(() => {
    if (!prefill?.changes || !values || canEditChanges) return null;
    return targetFromWinValues(prefill.changes.before, {
      services: values.objectServices.map((x) => x.service),
      cameraCount: values.cameraCount,
      monthlyTotal: values.monthlyAmount,
      monthlyRental: values.rentalAmount,
      contractMonths: values.contractLengthMonths,
      effectiveDate: values.serviceStartDate || prefill.changes.effectiveDate,
      monthlyGi: values.monthlyGi ?? null,
      monthlyOfi: values.monthlyOfi ?? null,
      endDatePolicy: prefill.mode === "renewal" ? "always" : "withAbonament",
    });
  }, [prefill, values, canEditChanges]);

  /**
   * R9 (ADV3-2, NISKA): odnowienie, które dopisuje usługę albo kamery, serwer i tak odrzuci
   * (`RENEWAL_NO_EXPANSION`) — przycisk „Zmień rodzaj na Rozbudowa” pokazujemy od razu.
   */
  const renewalExpands = useMemo(() => {
    if (!isRenewal || !prefill?.changes) return false;
    const before = prefill.changes.before;
    const after = canEditChanges ? changesAfter : readOnlyAfter ?? changesAfter;
    if (!after) return false;
    return (
      after.services.some((s) => !before.services.includes(s)) ||
      (before.cameraCount != null && after.cameraCount != null && after.cameraCount > before.cameraCount)
    );
  }, [isRenewal, prefill, canEditChanges, changesAfter, readOnlyAfter]);

  /**
   * T2-7 + S2-1 (test S2): bramka abonamentu backendu MOŻE zażądać kwoty — nowy obiekt, tryb zlecenia, usługa abonamentowa
   * w szansie albo w arkuszu (`prefill.subscriptionGate`; starszy backend: wymaganie z prefillu albo usługi arkusza).
   * Wtedy „bez abonamentu” jest widoczne ZAWSZE — także gdy prefill przyniósł kwotę, którą handlowiec wyczyści albo
   * zamieni na 0 / 0,004 (wcześniej checkbox zależał tylko od kwoty w chwili otwarcia arkusza, a backend odmawiał
   * z komunikatem „zaznacz „bez abonamentu””, którego nie było gdzie zaznaczyć).
   */
  const subGate =
    !!prefill &&
    !!values &&
    prefill.mode !== "renewal" &&
    !objectExisting &&
    !changesViaTable &&
    !termsLocked &&
    (!!prefill.subscriptionGate ||
      !!prefill.required?.includes("monthlyAmount") ||
      values.objectServices.some((x) => SERVICE_BY_KEY[x.service as keyof typeof SERVICE_BY_KEY]?.subscription));
  /** Kwota abonamentu w arkuszu poniżej 1 grosza (pusta, 0, 0,004) przy bramce — trzeba wybrać: kwota albo „bez abonamentu”. */
  const subAmountLow = subGate && !amountOk(values?.monthlyAmount);
  const subRequired = subAmountLow && !noSubscription;
  /** Wymagane: lista z backendu + przy „bez oferty” abonament (kwota musi skądś przyjść). */
  const required = useMemo(() => {
    const r = new Set<Key>(prefill?.required ?? []);
    // Przy istniejącym obiekcie kwota docelowa jest w tabelce (linie ZDW/OFI/GI).
    if (noOffer && !changesViaTable && !termsLocked) r.add("monthlyAmount");
    if (subRequired) r.add("monthlyAmount");
    if (subGate && noSubscription) r.delete("monthlyAmount");
    if (!hasCameras) r.delete("cameraCount");
    return r;
  }, [prefill, noOffer, hasCameras, changesViaTable, termsLocked, subGate, subRequired, noSubscription]);

  const missing = useMemo(() => {
    // R9 (ADV3-8): arkusz zablokowany do zapisu (odnowienie z konta handlowca) to podgląd — bez czerwonych braków.
    if (!values || writeBlockMessage) return new Set<Key>();
    const m = new Set<Key>();
    for (const k of required) if (isEmpty(values[k])) m.add(k);
    for (const raw of serverMissing) {
      // Backend podaje klucze pól arkusza albo klucze braków bramki (ReadinessItem).
      // S2-2: pole wskazane WPROST przez odmowę jest brakiem, dopóki się go nie poprawi (`set` zdejmuje je z listy) —
      // także niepuste i dotknięte (np. adres „.”, zły e-mail do faktur). Wcześniej takie pole nie robiło się czerwone.
      if (raw in values) {
        m.add(raw as Key);
        continue;
      }
      const keys = (WIN_KEY_FROM_READINESS[raw] ?? []) as Key[];
      for (const k of keys) if (isEmpty(values[k]) || !touched.has(k)) m.add(k);
    }
    // H6: przed pierwszą próbą — brak, dopóki puste; typ instalacji serwer przyjmuje
    // tylko wskazany jawnie (`explicit`), więc wartość domyślna z prefillu się nie liczy.
    for (const raw of prefillMissing) {
      const keys = (raw in values ? [raw] : WIN_KEY_FROM_READINESS[raw] ?? []) as Key[];
      for (const k of keys) {
        if (isEmpty(values[k]) || (k === "objectInstallationType" && !touched.has(k))) m.add(k);
      }
    }
    // S2-2: adres nowego obiektu bez litery/cyfry („.”, „—”) — ta sama reguła co backend, widoczna przed zapisem.
    if (required.has("objectAddress") && !addressOk(values.objectAddress)) m.add("objectAddress");
    if (subGate) {
      if (noSubscription) m.delete("monthlyAmount");
      else if (!amountOk(values.monthlyAmount)) m.add("monthlyAmount");   // S-3: < 1 gr = brak kwoty
    }
    return m;
  }, [values, required, serverMissing, prefillMissing, touched, writeBlockMessage, subGate, noSubscription]);

  /** S2-2: tekst błędu pod polem — co konkretnie poprawić (wspólny mechanizm dla braków WIN_MISSING). */
  const errorFor = (k: Key): string | undefined => {
    if (!values || !missing.has(k)) return undefined;
    const v = values[k];
    if (k === "objectAddress") return ADDRESS_MSG;
    if (k === "monthlyAmount" && subGate) {
      return "Wpisz kwotę abonamentu (co najmniej 0,01 zł) albo zaznacz „Bez abonamentu” poniżej.";
    }
    const label = serverLabels[k];
    if (!label) return undefined;
    if (/^(wpisz|uzupełnij|podaj|wybierz|popraw)/i.test(label)) return label;
    return isEmpty(v) ? `Uzupełnij: ${label}` : `Popraw: ${label}`;
  };

  // T2-4: nowy obiekt z samą pinezką — adres jest wymagany; podpowiadamy go spod pinezki (cicho, gdy usługa zawiedzie).
  const pinUrl = !objectExisting && values && isEmpty(values.objectAddress) ? String(values.objectLocationUrl ?? "").trim() : "";
  useEffect(() => {
    if (!pinUrl || !isDirectInput(pinUrl)) return;
    let alive = true;
    const t = window.setTimeout(async () => {
      try {
        const hit = await resolveMapsLink(pinUrl);
        const g = await reverseGeocode(hit.lat, hit.lng);
        if (alive && g && (g.street || g.city)) setAddrHint({ url: pinUrl, street: g.street || g.display, city: g.city });
      } catch {
        /* podpowiedź to wygoda — adres i tak można wpisać ręcznie */
      }
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [pinUrl]);

  /** Błędy wpisów w polach liczbowych (tylko tam, gdzie jest szkic tekstu). */
  const numErrors = useMemo(() => {
    const out: Partial<Record<Key, string>> = {};
    for (const [k, t] of Object.entries(numText) as [Key, string][]) {
      const e = numberFieldError(t, numRules(k));
      if (e) out[k] = e;
    }
    return out;
  }, [numText]);

  const isMissing = (k: Key) => missing.has(k);
  const src = (k: Key): WinSource | undefined => (touched.has(k) ? undefined : prefill?.sources[k]);

  const selectedOffer = prefill?.offers.find((o) => o.id === offerId) ?? null;

  const submit = async () => {
    if (!values || !prefill || writeBlockMessage) return;
    setAttempted(true);
    if (earliestDate && values.serviceStartDate && values.serviceStartDate < earliestDate) {
      setServerMissing((m) => (m.includes("serviceStartDate") ? m : [...m, "serviceStartDate"]));
      setError(`Data zmiany najwcześniej ${formatDate(earliestDate)} — starszą zmianę wprowadza biuro w kartotece obiektu.`);
      return;
    }
    // Pole z błędnym wpisem (np. „1.500” w tabelce „było → będzie”) — nic nie wysyłamy, zanim się go nie poprawi.
    const invalidEl = bodyRef.current?.querySelector<HTMLElement>("input[aria-invalid='true']");
    if (invalidEl && Object.keys(numErrors).length === 0) {
      setError("Popraw pole zaznaczone na czerwono — wpis nie jest poprawną liczbą.");
      invalidEl.scrollIntoView({ block: "center", behavior: "smooth" });
      invalidEl.focus({ preventScroll: true });
      return;
    }
    const badNum = Object.keys(numErrors) as Key[];
    if (badNum.length > 0) {
      setError(`Popraw liczby w polach: ${badNum.map((k) => FIELD_LABEL[k] ?? k).join(", ")}.`);
      document.getElementById(`win-${badNum[0]}`)?.focus();
      return;
    }
    if (missing.size > 0) {
      setError(`Do uzupełnienia: ${missing.size} — pola zaznaczone na czerwono.`);
      focusFirstMissing();
      return;
    }
    if (!noOffer && offerId == null) {
      setError("Wybierz ofertę, którą klient przyjął, albo „Bez oferty”.");
      return;
    }
    setBusy(true);
    setError(null);
    const patch: Partial<LeadWinValues> = {};
    for (const k of touched) (patch as Record<string, unknown>)[k] = values[k];
    // Data startu i liczba kamer ciągną za sobą okresy usług obiektu — inaczej
    // kartoteka dostałaby start z prefillu, a zlecenie inną datę.
    if (touched.has("serviceStartDate") || touched.has("cameraCount")) {
      patch.objectServices = values.objectServices.map((s) => ({
        ...s,
        startDate: touched.has("serviceStartDate") ? values.serviceStartDate : s.startDate,
        startEstimated: touched.has("serviceStartDate") ? false : s.startEstimated,
        cameraCount: s.service === "kamery" && touched.has("cameraCount") ? values.cameraCount : s.cameraCount,
      }));
    }
    const body: LeadWinInput & { noSubscription?: boolean } = noOffer ? { ...patch, noOffer: true } : { ...patch, offerId: offerId as number };
    if (subGate && noSubscription && !amountOk(values.monthlyAmount)) {
      body.noSubscription = true;   // T2-7
      body.monthlyAmount = null;    // S2-1: „bez abonamentu” = bez kwoty (kwota < 1 gr nigdy nie idzie jako abonament)
    }
    const confirmEarly = confirmEarlyRef.current;
    confirmEarlyRef.current = false;
    if (confirmEarly) (body as Record<string, unknown>).confirmEarly = true;   // L4: ten sam body + potwierdzenie
    setEarly(null);
    // [zm. R3] Bez prawa poprawiania tabelki `changes` nie idzie — stan docelowy wynika z pól arkusza.
    if (canEditChanges && changesAfter && changesTouched.size > 0) {
      const ch: Partial<ServiceState> = {};
      for (const k of changesTouched) (ch as Record<string, unknown>)[k] = changesAfter[k];
      body.changes = ch;
    }
    setNoChanges(false);
    try {
      const res = await leadsApi.win(leadId, body);
      if (!res.data) throw new Error("Serwer nie zwrócił zlecenia.");
      setResult(res.data);
      onWon(res.data);
    } catch (e) {
      // Odmowa mogła przyjść po częściowym zapisie (np. pola szansy) — karta pod spodem ma być aktualna.
      onChanged?.();
      const miss = apiErrorMissing(e) as Key[];
      const items = apiErrorMissingItems(e);
      if (miss.length) {
        setServerMissing(miss);
        setServerLabels(Object.fromEntries(items.map((i) => [i.key, i.label])));
        setTimeout(focusFirstMissing, 0);
      }
      if (items.length && values) {
        setExternalItems(items.filter((i) => !(i.key in values) && !WIN_KEY_FROM_READINESS[i.key]));
      }
      const code = apiErrorCode(e);
      // [zm. R5, W4-1] RENEWAL_NEEDS_OFFICE: odnowienie zapisuje wyłącznie biuro.
      if (code === "OBJECT_OWNER_ONLY" || code === "RENEWAL_NEEDS_OFFICE") {
        setBlockFromError(
          e instanceof Error
            ? e.message
            : code === "RENEWAL_NEEDS_OFFICE"
              ? "Zmianę warunków na obiekcie zatwierdza biuro — przekaż szansę do zatwierdzenia"
              : "Zmianę warunków na tym obiekcie zatwierdza opiekun klienta lub biuro"
        );
        setError(null);
        return;
      }
      if (code === "CHANGES_NEED_OBJECTS_EDIT") {
        // Tabelka wraca do wyliczenia z oferty/pól arkusza — handlowiec poprawia ofertę albo kwoty wyżej.
        setOverrideRejected(true);
        setChangesTouched(new Set());
        // [zm. R4, W3-3] Kwoty/kamery/długość umowy wracają do wartości z oferty (prefill).
        const fromPrefill = prefill.values;
        setValues((v) => {
          if (!v) return v;
          const next = { ...v };
          for (const k of TERM_KEYS) if (termLockedIn(prefill, k)) (next as Record<string, unknown>)[k] = fromPrefill[k];
          return next;
        });
        setTouched((t) => new Set([...t].filter((k) => !termLockedIn(prefill, k))));
        setEditing((s) => new Set([...s].filter((k) => !termLockedIn(prefill, k))));
        setError(
          `${e instanceof Error ? e.message : "Warunki inne niż w ofercie zatwierdza biuro."}. Pola wróciły do wartości z oferty — inne warunki: popraw ofertę albo poproś biuro.`
        );
        return;
      }
      if (code === "APPLY_BEFORE_EFFECTIVE") {
        const eb = apiErrorBody(e) ?? {};
        const ch = (eb.changes ?? null) as { labels?: unknown } | null;
        setEarly({
          message: e instanceof Error ? e.message : "Nowe warunki obowiązują od daty w przyszłości — zapis dziś wymaga potwierdzenia.",
          labels: Array.isArray(ch?.labels) ? (ch!.labels as unknown[]).map(String) : [],
          effectiveDate: typeof eb.effectiveDate === "string" ? eb.effectiveDate : null,
        });
        setError(null);
        return;
      }
      if (code === "NO_CHANGES") {
        setNoChanges(true);
        setTimeout(() => document.querySelector("[data-testid='win-changes']")?.scrollIntoView({ block: "center", behavior: "smooth" }), 0);
      }
      // G7 (ekipa A): odnowienie z nową usługą / kamerami to rozbudowa — jedno kliknięcie naprawy niżej.
      setKindFix(code === "RENEWAL_NO_EXPANSION");
      /*
       * H16 (bughunt 2026-11): 409 bez kodu = stan zmienił się obok (np. druga karta
       * utworzyła już zlecenie). Odświeżamy arkusz — pokaże „Szansa ma już zlecenie…”
       * z linkiem zamiast wciąż aktywnego „Wygrana — utwórz zlecenie”.
       */
      if (apiErrorStatus(e) === 409 && !code) void load(noOffer ? null : offerId, true, noOffer);
      setError(e instanceof Error ? e.message : isRenewal ? "Nie udało się zapisać nowych warunków." : "Nie udało się utworzyć zlecenia.");
    } finally {
      setBusy(false);
    }
  };

  const focusFirstMissing = () => {
    const root = bodyRef.current;
    if (!root) return;
    const el = root.querySelector<HTMLElement>("[data-missing='1'] input, [data-missing='1'] select, [data-missing='1'] textarea, [data-missing='1'] button");
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.focus({ preventScroll: true });
    }
  };

  // Grupy otwierają się po nieudanej próbie, gdy brak siedzi w środku.
  useEffect(() => {
    if (!attempted || missing.size === 0) return;
    const has = (keys: Key[]) => keys.some((k) => missing.has(k));
    setOpenGroups((g) => ({
      requester: g.requester || has(["requesterName", "requesterPhone", "requesterEmail"]),
      payer:
        g.payer ||
        has(["payerName", "payerNip", "payerInvoiceEmail", "invoiceIssuer", "contractorAddress", "contractorCity", "contractorPostalCode", "contractorPhone", "contractorEmail"]),
      object: g.object || has(["objectName", "objectKind", "objectAddress", "objectCity", "objectLocationUrl", "installationStartDate", "objectInstallationType"]),
      extra: g.extra || has(["rentalAmount", "rentalLengthMonths", "contactEmail", "notes"]),
    }));
  }, [attempted, missing]);

  const title = isRenewal ? "Wygrana — zmień warunki" : prefill?.resume ? "Dokończ zlecenie" : "Wygrana — utwórz zlecenie";

  /** Zmiana w tabelce „było → będzie”: kamery i suma linii idą też do pól zlecenia. */
  const changeTable = (next: ServiceState, changed: (keyof ServiceState)[]) => {
    setChangesAfter(next);
    setChangesTouched((t) => {
      const n = new Set(t);
      for (const k of changed) n.add(k);
      return n;
    });
    setNoChanges(false);
    if (changed.includes("cameraCount")) set("cameraCount", next.cameraCount);
    if (changed.some((k) => k === "monthlyZdw" || k === "monthlyOfi" || k === "monthlyGi")) {
      set("monthlyAmount", monthlyTotalOf(next));
    }
    if (changed.includes("monthlyGi")) set("monthlyGi", next.monthlyGi);
    if (changed.includes("monthlyOfi")) set("monthlyOfi", next.monthlyOfi);
    if (changed.includes("monthlyRental")) set("rentalAmount", next.monthlyRental);
  };

  /*
   * Data startu / długość umowy zmienione w arkuszu → „Koniec umowy” w tabelce
   * (i lista zmian pod nią) liczy się od nowa, jak zrobi to serwer — dopóki nikt
   * nie wpisał końca ręcznie (QA D9: lista pokazywała koniec ze starej daty).
   */
  /*
   * R9 (ADV3-2): liczone ZAWSZE (także po ponownym prefillu — np. „Zmień rodzaj na Rozbudowa”
   * przełącza odnowienie w tryb zlecenia, a serwer liczy prefill z wartości szansy, nie z arkusza)
   * i tą samą regułą co serwer przy zapisie (`endDateAfterChange`: zlecenie — tylko ze zmianą
   * abonamentu; odnowienie — zawsze). Wcześniej efekt nie ruszał po przeładowaniu i tabelka
   * pokazywała stary koniec, a zapis wyliczał nowy.
   */
  const startForEnd = values?.serviceStartDate ?? "";
  const monthsForEnd = values?.contractLengthMonths ?? null;
  const endBefore = prefill?.changes?.before ?? null;
  const endPolicy = prefill?.mode === "renewal" ? "always" : "withAbonament";
  useEffect(() => {
    if (!canEditChanges || changesTouched.has("expectedEndDate") || !endBefore) return;
    const cur = changesAfter;
    if (!cur || !startForEnd) return;
    const end = endDateAfterChange(endBefore, cur, startForEnd, monthsForEnd ? Number(monthsForEnd) : null, endPolicy);
    if (end !== cur.expectedEndDate) setChangesAfter({ ...cur, expectedEndDate: end });
  }, [canEditChanges, changesTouched, startForEnd, monthsForEnd, changesAfter, endBefore, endPolicy]);

  // --------------------------------------------------------------------------
  // Klocki pól
  // --------------------------------------------------------------------------
  /** Props pola wspólne dla `WinField` — liczone tutaj, komponent stoi poza renderem (bez remountu inputów). */
  const fp = (k: Key) => ({ k, miss: isMissing(k), source: src(k), req: required.has(k) || isMissing(k), error: errorFor(k) });

  const text = (
    k: Key,
    opts: { type?: string; inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"]; autoComplete?: string; placeholder?: string; readOnly?: boolean; label?: string; hint?: ReactNode } = {}
  ) => (
    <WinField {...fp(k)} label={opts.label} hint={opts.hint}>
      <Input
        id={`win-${k}`}
        type={opts.type ?? "text"}
        inputMode={opts.inputMode}
        autoComplete={opts.autoComplete}
        placeholder={opts.placeholder}
        readOnly={opts.readOnly}
        className={cn(FIELD_H, isMissing(k) && "border-destructive ring-1 ring-destructive/40", opts.readOnly && "bg-muted/50")}
        value={values ? String((values[k] as string | number | null) ?? "") : ""}
        onChange={(e) => set(k, e.target.value as never)}
      />
    </WinField>
  );

  /** Tekst pola: szkic, jeśli błędny albo zgodny z wartością; inaczej wartość (zmieniona z zewnątrz — prefill, chip). */
  const numFieldText = (k: Key): string => {
    const v = values?.[k];
    const draft = numText[k];
    if (draft !== undefined && (numErrors[k] || parseDecimalFieldValue(draft, numRules(k)) === (v ?? null))) return draft;
    return typeof v === "number" ? numberToField(v) : v == null ? "" : String(v);
  };

  const num = (
    k: Key,
    opts: { decimal?: boolean; suffix?: string; label?: string; hint?: ReactNode; disabled?: boolean; placeholder?: string } = {}
  ) => (
    <WinField {...fp(k)} label={opts.label} hint={opts.hint}>
      <DecimalField
        id={`win-${k}`}
        integer={!opts.decimal}
        rules={numRules(k)}
        error={attempted ? numErrors[k] : undefined}
        errorClassName="text-[11px] font-medium text-destructive"
        disabled={opts.disabled}
        placeholder={opts.placeholder}
        className={cn(FIELD_H, isMissing(k) && "border-destructive ring-1 ring-destructive/40", opts.disabled && "bg-muted/50")}
        value={numFieldText(k)}
        data-testid={`win-num-${k}`}
        onChange={(t) => {
          const v = parseDecimalFieldValue(t, numRules(k));
          if (v !== undefined) set(k, v as never);
          setNumText((d) => ({ ...d, [k]: t }));
        }}
      />
    </WinField>
  );

  /**
   * Pole kluczowe z wartością z oferty: pokazujemy WARTOŚĆ (do zatwierdzenia
   * wzrokiem), a nie input do przepisania. ✎ odsłania edycję.
   */
  const keyValue = (k: Key, display: string, input: ReactNode) => {
    // [zm. R4, W3-3] Warunek zablokowany — sama wartość z oferty, bez ✎.
    if (isLockedTerm(k)) return lockedValue(k, display);
    const fromOffer = src(k) === "offer" && !isMissing(k) && !editing.has(k);
    if (!fromOffer) return input;
    return (
      <WinField {...fp(k)}>
        <div className={cn("flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3", FIELD_H)}>
          <span className="truncate text-sm font-medium tabular-nums">{display}</span>
          <button
            type="button"
            onClick={() => setEditing((s) => new Set(s).add(k))}
            className="-mr-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={`Zmień: ${FIELD_LABEL[k]}`}
            data-testid={`win-edit-${k}`}
          >
            <Pencil className="h-4 w-4" />
          </button>
        </div>
      </WinField>
    );
  };

  /** [zm. R4] Pole warunku tylko do odczytu (kłódka) — inne warunki zatwierdza biuro. */
  const lockedValue = (k: Key, display: string) => (
    <WinField
      {...fp(k)}
      hint={
        isEmpty(values?.[k])
          ? "Brak w ofercie — uzupełnij w ofercie (albo na karcie szansy); inne warunki zatwierdza biuro."
          : // R9 (ADV3-13): źródło wartości zgodne z etykietą (np. kamery z kartoteki obiektu, nie „z oferty”).
            `${(SOURCE_LABEL[prefill?.sources[k] ?? "offer"] ?? "z oferty").replace(/^z/, "Z")} — inne warunki zatwierdza biuro.`
      }
    >
      <div
        className={cn("flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3", FIELD_H)}
        data-testid={`win-locked-${k}`}
      >
        <span className="truncate text-sm font-medium tabular-nums">{display}</span>
        <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="Wartość z oferty" />
      </div>
    </WinField>
  );
  /** Pole liczbowe albo — przy zablokowanych warunkach — wartość tylko do odczytu. */
  const termNum = (k: Key, display: string, opts: Parameters<typeof num>[1] = {}) =>
    isLockedTerm(k) ? lockedValue(k, display) : num(k, opts);

  const groupSummary = (keys: Key[]) => {
    if (!values) return "";
    const miss = keys.filter((k) => missing.has(k)).length;
    const parts = keys
      .map((k) => values[k])
      .filter((v) => typeof v === "string" && v.trim())
      .slice(0, 2) as string[];
    return miss > 0 ? `brakuje ${miss}` : parts.join(" · ") || "wypełnione";
  };

  const toggle = (g: string) => setOpenGroups((s) => ({ ...s, [g]: !s[g] }));

  const nextMonthStart = firstOfNextMonth();
  /** Szybki wybór typowej wartości (raport H, „pola do automatu”) — nic nie wpisuje sam. */
  const quickChips = <T extends string | number>(
    opts: { label: string; value: T }[],
    current: T | null | undefined,
    pick: (v: T) => void,
    testId: string
  ) => (
    <span className="mt-1 flex flex-wrap gap-1.5">
      {opts.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={current === o.value}
          onClick={() => pick(o.value)}
          data-testid={`${testId}-${o.value}`}
          className={cn(
            "inline-flex min-h-[44px] items-center rounded-full border px-3 text-xs sm:min-h-[28px]",
            current === o.value ? "border-primary bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted"
          )}
        >
          {o.label}
        </button>
      ))}
    </span>
  );

  const switchToExpansion = async () => {
    setKindFixBusy(true);
    try {
      await leadsApi.update(leadId, { kind: "rozbudowa" });
      onChanged?.();
      setKindFix(false);
      setError(null);
      // Rodzaj „rozbudowa” = tryb zlecenia: prefill przelicza się od nowa, ręczne poprawki zostają.
      await load(noOffer ? null : offerId, true, noOffer);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zmienić rodzaju szansy.");
    } finally {
      setKindFixBusy(false);
    }
  };

  /*
   * H3 (bughunt 2026-11): „wstecz” zamyka arkusz (a nie kartę szansy), a odświeżenie
   * strony z wpisanymi zmianami pyta przeglądarka.
   */
  useBackToClose(open, () => {
    if (busy) return true;
    onClose();
    return false;
  });
  useUnloadGuard(open && !result && (touched.size > 0 || changesTouched.size > 0));

  // --------------------------------------------------------------------------
  // Render
  // --------------------------------------------------------------------------
  const body = (() => {
    if (loading && !prefill) {
      return (
        <div className="flex flex-1 items-center justify-center py-10 text-sm text-muted-foreground">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Zbieram dane z oferty i szansy…
        </div>
      );
    }
    if (loadError || !prefill || !values) {
      return (
        <div className="m-4 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert" data-testid="win-load-error">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {loadError ?? "Brak danych do zlecenia."}
        </div>
      );
    }
    if (result) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center" data-testid="win-done">
          <CheckCircle2 className="h-10 w-10 text-emerald-600" />
          {result.orderId == null ? (
            <>
              <p className="text-lg font-semibold">Wygrana! Nowe warunki zapisane na obiekcie.</p>
              {result.changes && result.changes.labels.length > 0 && (
                <ul className="space-y-0.5 text-left text-sm text-muted-foreground" data-testid="win-done-changes">
                  {result.changes.labels.map((l) => (
                    <li key={l}>• {l}</li>
                  ))}
                </ul>
              )}
              <p className="text-sm text-muted-foreground">Zlecenie nie powstaje — odnowienie zmienia tylko warunki (wpis w historii obiektu).</p>
            </>
          ) : (
            <p className="text-lg font-semibold">Wygrana! Zlecenie {result.orderNumber} utworzone.</p>
          )}
          <p className="text-sm text-muted-foreground">
            {[
              result.createdContractor ? "założono klienta w kartotece" : null,
              // G5 (ekipa A): klient był w archiwum — wygrana przywróciła go do aktualnych.
              result.reactivatedContractor ? "klient przywrócony z archiwum do aktualnych" : null,
              result.orderId == null ? null : result.createdObject ? "założono obiekt" : "obiekt z kartoteki",
              result.acceptedOfferId ? "oferta zaakceptowana" : null,
              result.closedOfferIds.length ? `pozostałe oferty zamknięte (${result.closedOfferIds.length})` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {/* S-1 (Ekipa S): ostrzeżenia z zakładania zlecenia — np. GI obok innych usług bez kwoty „w tym GI”. */}
          <WarningsList
            warnings={warningsOf(result)}
            title="Sprawdź:"
            className="w-full max-w-md text-left"
            testId="win-done-warnings"
          />
        </div>
      );
    }
    if (prefill.leadOrderId != null) {
      return (
        <div className="m-4 space-y-2 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200" data-testid="win-has-order">
          <p className="font-medium">
            Szansa ma już zlecenie {prefill.leadOrderNumber ?? `#${prefill.leadOrderId}`} — drugiego nie zakładamy.
          </p>
          {canView("orders") && (
            <Link to={`/orders/${prefill.leadOrderId}`} className="font-semibold underline underline-offset-2">
              Otwórz zlecenie →
            </Link>
          )}
        </div>
      );
    }

    const selectable = prefill.offers.filter((o) => o.selectable);
    return (
      <div ref={bodyRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6" data-testid="win-body">
        {writeBlockMessage && (
          <div
            className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
            role="status"
            data-testid="win-write-block"
          >
            <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>
              {/* H5 (bughunt 2026-11): nie ma akcji „przekaż do zatwierdzenia” (proces akceptacji
                  czeka na decyzję właściciela) — tekst mówi, co handlowiec może zrobić dziś. */}
              <span className="block font-medium">
                {officeOnly ? "Nowe warunki odnowienia zapisuje biuro — Twoje konto tego nie zapisze." : writeBlockMessage}
              </span>
              <span className="block text-xs opacity-90">
                {officeOnly
                  ? "Co dziś: zostaw szansę na obecnym etapie i daj znać biuru (telefon, e-mail albo notatka na karcie szansy), żeby otworzyło tę szansę i kliknęło „Wygrana — zapisz nowe warunki”. Biuro widzi każdą szansę. Pól niżej nie zapiszesz — to podgląd; warunki najlepiej ustal w ofercie, biuro weźmie je stamtąd."
                  : "Możesz przejrzeć warunki niżej. Szansa zostaje na obecnym etapie — poproś opiekuna obiektu albo biuro o zapis nowych warunków."}
              </span>
            </span>
          </div>
        )}
        {(kindFix || renewalExpands) && (
          <div
            className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
            role="alert"
            data-testid="win-kind-fix"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              Nowa usługa albo więcej kamer to rozbudowa — wygrana utworzy wtedy zlecenie na montaż.
            </span>
            <Button className="h-11 sm:h-9" variant="outline" disabled={kindFixBusy} onClick={() => void switchToExpansion()} data-testid="win-kind-fix-btn">
              {kindFixBusy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Zmień rodzaj na „Rozbudowa”
            </Button>
          </div>
        )}
        {prefill.resume && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
            Szansa jest już wygrana, ale zlecenie nie powstało. Sprawdź dane i dokończ — obiekt nie zostanie założony drugi raz.
          </p>
        )}

        {/* --- 1. Która oferta --- */}
        <fieldset className="space-y-2" data-testid="win-offers">
          <legend className="mb-1 text-sm font-semibold">Która oferta została przyjęta?</legend>
          {prefill.offers.map((o) => {
            // Paczka D: oferta V-Tools „zaakceptowana” = wybrana na karcie szansy (jeszcze bez wygranej).
            const vtools = o.source === "vtools";
            // R1 (retest Ofert): wersja zastąpiona nowszą wysłaną — pigułka „Zastąpiona”, nie do wyboru.
            const meta = o.supersededBy
              ? OFFER_STATUS_META.superseded
              : vtools && o.status === "accepted"
                ? { label: "Wybrana", tone: "emerald" as const }
                : OFFER_STATUS_META[o.status];
            const checked = !noOffer && offerId === o.id;
            return (
              <label
                key={o.id}
                className={cn(
                  "flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md border p-2.5 text-sm transition-colors",
                  checked && "border-primary bg-primary/5",
                  !o.selectable && "cursor-not-allowed opacity-60"
                )}
                data-testid={`win-offer-${o.id}`}
              >
                <input
                  type="radio"
                  name="win-offer"
                  className="mt-1 h-4 w-4 accent-primary"
                  checked={checked}
                  disabled={!o.selectable || loading}
                  onChange={() => pickOffer(o.id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{o.number}</span>
                    {vtools && <span className={pillClass("violet", { compact: true })}>V-Tools</span>}
                    {meta && <span className={pillClass(meta.tone, { compact: true })}>{meta.label}</span>}
                    <span className="text-xs text-muted-foreground">{formatDate(o.date)}</span>
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {[
                      `${formatCurrency(o.monthlyNet + o.leaseMonthlyNet)}/mies.`,
                      LEASE_LABEL[o.leaseMode],
                      o.oneTimeNet > 0 ? `jednorazowo ${formatCurrency(o.oneTimeNet)}` : null,
                      o.contractMonths ? `umowa ${o.contractMonths} mies.` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {!o.selectable && o.reason && <span className="block text-xs text-destructive">{o.reason}</span>}
                  {/* T6 (test 2026-11-28): szkic nie może być ślepą uliczką — wprost: co z nim zrobić. */}
                  {!vtools && o.status === "draft" && !o.supersededBy && (
                    <span className="mt-1 block space-y-1 text-xs text-muted-foreground" data-testid={`win-draft-help-${o.id}`}>
                      <span className="block">
                        To szkic — klient go jeszcze nie dostał. Wyślij go i wróć tu, usuń, jeśli jest zbędny, albo wybierz
                        niżej „Bez oferty”, jeśli klient zgodził się bez oferty z CRM.
                      </span>
                      <span className="flex flex-wrap gap-x-3 gap-y-1">
                        <Link
                          to={`/handlowy/leady/${leadId}/oferta/${o.id}`}
                          className="font-medium text-primary underline-offset-2 hover:underline"
                          data-testid={`win-draft-open-${o.id}`}
                        >
                          Otwórz szkic i wyślij
                        </Link>
                        <button
                          type="button"
                          className="font-medium text-destructive underline-offset-2 hover:underline disabled:opacity-50"
                          disabled={loading || busy}
                          onClick={(e) => {
                            e.preventDefault();
                            if (!window.confirm(`Usunąć szkic oferty ${o.number}? Tego nie da się cofnąć.`)) return;
                            void offersApi
                              .remove(o.id)
                              .then(() => {
                                // Karta pod arkuszem: oferta znika z bloku Ofert, kroków i akcji głównej od razu.
                                onChanged?.();
                                return load(null, true);
                              })
                              .catch((err) => setError(err instanceof Error ? err.message : "Nie udało się usunąć szkicu."));
                          }}
                          data-testid={`win-draft-delete-${o.id}`}
                        >
                          Usuń szkic
                        </button>
                      </span>
                    </span>
                  )}
                </span>
              </label>
            );
          })}
          <label
            className={cn(
              "flex min-h-[44px] cursor-pointer items-center gap-3 rounded-md border p-2.5 text-sm",
              noOffer && "border-primary bg-primary/5"
            )}
            data-testid="win-no-offer"
          >
            <input
              type="radio"
              name="win-offer"
              className="h-4 w-4 accent-primary"
              checked={noOffer}
              onChange={() => pickOffer(null)}
            />
            <span>
              Bez oferty
              <span className="block text-xs text-muted-foreground">
                {selectable.length === 0 ? "Szansa nie ma oferty do wyboru — kwotę wpiszesz niżej." : "Kwotę abonamentu wpiszesz niżej."}
              </span>
            </span>
          </label>
          {loading && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> Przeliczam z wybranej oferty…
            </p>
          )}
        </fieldset>

        {externalItems.length > 0 && (
          <div className="space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm" role="alert" data-testid="win-external-missing">
            <p className="font-medium text-destructive">Najpierw uzupełnij na karcie szansy (panel „Co dalej”):</p>
            <ul className="space-y-0.5 text-destructive">
              {externalItems.map((i) => (
                <li key={`${i.key}-${i.contactId ?? ""}`}>• {i.label}</li>
              ))}
            </ul>
          </div>
        )}

        {/* --- 2. Kluczowe pola --- */}
        <div className="grid gap-3 sm:grid-cols-2">
          <WinField
            {...fp("serviceStartDate")}
            label={isRenewal ? "Od kiedy nowe warunki" : withChanges ? "Start usług (od kiedy zmiana)" : undefined}
            hint={earliestDate ? `Najwcześniej ${formatDate(earliestDate)} — starszą zmianę wprowadza biuro.` : undefined}
          >
            <Input
              id="win-serviceStartDate"
              type="date"
              min={earliestDate ?? undefined}
              className={cn(FIELD_H, isMissing("serviceStartDate") && "border-destructive ring-1 ring-destructive/40")}
              value={values.serviceStartDate}
              onChange={(e) => set("serviceStartDate", e.target.value)}
              data-testid="win-start"
            />
            {/* Pola do automatu (raport H): typowy start bez wpisywania daty — jedno dotknięcie. */}
            {(!earliestDate || nextMonthStart >= earliestDate) &&
              quickChips(
                [{ label: `od 1. dnia przyszłego miesiąca (${formatDate(nextMonthStart)})`, value: nextMonthStart }],
                values.serviceStartDate,
                (d) => set("serviceStartDate", d),
                "win-start-chip"
              )}
          </WinField>
          {keyValue(
            "contractLengthMonths",
            values.contractLengthMonths ? `${values.contractLengthMonths} mies.` : "—",
            num("contractLengthMonths", {
              hint: (
                <>
                  {quickChips(
                    CONTRACT_MONTH_CHIPS.map((m) => ({ label: `${m} mies.`, value: m })),
                    values.contractLengthMonths,
                    (m) => set("contractLengthMonths", m),
                    "win-months-chip"
                  )}
                  {/* R9 (ADV3-1): oferta (już wysłana) i szansa nie podają długości — wpisuje się ją tutaj. */}
                  {monthsFromSheet && (
                    <span className="mt-1 block" data-testid="win-months-from-sheet">
                      Oferta nie podaje długości umowy — wybierz ją tutaj, trafi do zlecenia.
                    </span>
                  )}
                </>
              ),
            })
          )}
          {/* Istniejący obiekt z edytowalną tabelką: kwoty i kamery jako STAN DOCELOWY w tabelce niżej. */}
          {!changesViaTable &&
            keyValue(
              "monthlyAmount",
              values.monthlyAmount != null ? `${formatCurrency(values.monthlyAmount)}/mies.` : "—",
              num("monthlyAmount", {
                decimal: true,
                label: withChanges ? "Abonament po zmianie — łącznie (zł/mies.)" : undefined,
                disabled: subGate && noSubscription,
                placeholder: subGate && noSubscription ? "bez abonamentu" : undefined,
              })
            )}
          {/* S2-1: „bez abonamentu” zawsze przy bramce abonamentu (nowy obiekt + usługa abonamentowa), nie tylko z prefillu. */}
          {subGate && (
            <div className="space-y-1 sm:col-span-2" data-testid="win-subscription-choice">
              {subRequired && (
                <p className="text-[11px] text-muted-foreground" data-testid="win-subscription-required">
                  Usługi są abonamentowe, a{" "}
                  {selectedOffer && !touched.has("monthlyAmount") ? "wybrana oferta nie ma pozycji miesięcznych" : "kwota abonamentu jest pusta albo poniżej 1 grosza"} —
                  wpisz abonament albo zaznacz, że to sama sprzedaż. Zlecenie nie powstanie po cichu bez abonamentu.
                </p>
              )}
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-0">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  data-testid="win-no-subscription"
                  checked={noSubscription}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setNoSubscription(on);
                    // Zaznaczenie czyści kwotę (i blokuje pole) — „bez abonamentu + 500” nie da się już wysłać z arkusza.
                    if (on && values.monthlyAmount != null) set("monthlyAmount", null);
                    if (on) setEditing((s) => (s.has("monthlyAmount") ? s : new Set(s).add("monthlyAmount")));
                  }}
                />
                Bez abonamentu — sama sprzedaż / montaż
              </label>
            </div>
          )}
          {hasCameras &&
            !changesViaTable &&
            keyValue(
              "cameraCount",
              values.cameraCount != null ? camerasCount(values.cameraCount) : "—",
              num("cameraCount", { label: withChanges ? "Liczba kamer po zmianie — łącznie" : undefined })
            )}
          {/* [zm. R3] W2-4: osobne linie abonamentu — część łącznej kwoty. */}
          {!changesViaTable &&
            hasService("gi") &&
            termNum("monthlyGi", values.monthlyGi != null ? `${formatCurrency(values.monthlyGi)}/mies.` : "—", {
              decimal: true,
              hint: "Część abonamentu na osobnej linii GI (liczona niezależnie).",
            })}
          {!changesViaTable &&
            hasService("ofi") &&
            termNum("monthlyOfi", values.monthlyOfi != null ? `${formatCurrency(values.monthlyOfi)}/mies.` : "—", {
              decimal: true,
              hint: "Część abonamentu na linii OFI.",
            })}
        </div>

        {withChanges && prefill.changes && changesAfter && (
          <section className="space-y-2 rounded-md border p-3">
            <p className="flex items-center gap-1.5 text-sm font-semibold">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              Na obiekcie: było → będzie
            </p>
            <p className="text-xs text-muted-foreground">
              {canEditChanges
                ? "Wpisz stan po zmianie (łącznie) — przyrost policzymy sami."
                : "Stan po zmianie wynika z oferty i pól wyżej (abonament, kamery). Ręczne poprawki tej kolumny wprowadza biuro."}
              {isRenewal ? " Zmiana zapisze się od razu na obiekcie." : " Do kartoteki trafi ze zlecenia przyciskiem „Wprowadź do kartoteki”."}
            </p>
            {/* [zm. R5, D4-8] Łączna kwota z oferty obejmuje linie GI/OFI, których oferta nie wymienia osobno. */}
            {(() => {
              const a = canEditChanges ? changesAfter : readOnlyAfter ?? changesAfter;
              const parts: string[] = [];
              if (values.monthlyGi == null && (a.monthlyGi ?? 0) > 0) parts.push(`GI ${formatCurrency(a.monthlyGi ?? 0)}`);
              if (values.monthlyOfi == null && (a.monthlyOfi ?? 0) > 0) parts.push(`OFI ${formatCurrency(a.monthlyOfi ?? 0)}`);
              if (!parts.length || values.monthlyAmount == null) return null;
              return (
                <p className="text-xs text-muted-foreground" data-testid="win-lines-note">
                  Łączny abonament {formatCurrency(values.monthlyAmount)} obejmuje {parts.join(" i ")} → ZDW {formatCurrency(a.monthlyZdw ?? 0)}.
                  {" "}Inny podział: popraw kolumnę „po zmianie” albo dodaj w ofercie sekcję GI/OFI.
                </p>
              );
            })()}
            <ServiceChangesTable
              before={prefill.changes.before}
              after={canEditChanges ? changesAfter : readOnlyAfter ?? changesAfter}
              effectiveDate={values.serviceStartDate || prefill.changes.effectiveDate}
              contractMonths={values.contractLengthMonths}
              onChange={canEditChanges ? changeTable : undefined}
              emptyError={noChanges}
              emptyText={
                isRenewal
                  ? undefined
                  : "Warunki na obiekcie zostają bez zmian (np. sprzedaż jednorazowa) — zlecenie powstanie bez zmian w kartotece."
              }
              testId="win-changes"
            />
          </section>
        )}

        {!isRenewal && (
        <div className="space-y-2 rounded-md border p-3" data-testid="win-contact">
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            <User className="h-4 w-4 text-muted-foreground" /> Kontakt na obiekcie
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {text("contactPerson", { label: "Imię i nazwisko", autoComplete: "name" })}
            {text("contactPhone", { label: "Telefon", type: "tel", inputMode: "tel", autoComplete: "tel" })}
          </div>
          {values.requesterName && values.contactPerson !== values.requesterName && (
            <button
              type="button"
              className="min-h-[44px] text-left text-xs text-primary underline-offset-2 hover:underline sm:min-h-0"
              onClick={() => {
                set("contactPerson", values.requesterName);
                set("contactPhone", values.requesterPhone);
                set("contactEmail", values.requesterEmail);
              }}
            >
              Ta sama osoba co zlecający ({values.requesterName})
            </button>
          )}
        </div>
        )}

        {/* --- 3. Reszta: zwinięta, z podsumowaniem (odnowienie: tylko gdy czegoś brakuje) --- */}
        {(!isRenewal || [...missing].some((k) => k !== "serviceStartDate" && k !== "contractLengthMonths")) && (
        <div className="space-y-3 rounded-md border p-3">
          <Section
            id="win-g-payer"
            icon={Users}
            title="Płatnik i faktura"
            summary={groupSummary(["payerName", "payerNip", "payerInvoiceEmail", "invoiceIssuer"])}
            open={!!openGroups.payer}
            onToggle={() => toggle("payer")}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              {text("payerName", { readOnly: contractorExisting, hint: contractorExisting ? "z kartoteki — zmienia się w kartotece klienta" : undefined })}
              {text("payerNip", { inputMode: "numeric", readOnly: contractorExisting })}
              {text("payerInvoiceEmail", { type: "email", inputMode: "email", autoComplete: "email" })}
              <WinField {...fp("invoiceIssuer")}>
                <select
                  id="win-invoiceIssuer"
                  className={cn(
                    "flex w-full rounded-md border border-input bg-background px-2 text-sm",
                    FIELD_H,
                    isMissing("invoiceIssuer") && "border-destructive"
                  )}
                  value={values.invoiceIssuer}
                  onChange={(e) => set("invoiceIssuer", e.target.value)}
                >
                  <option value="">— wybierz —</option>
                  {INVOICE_ISSUERS.map((i) => (
                    <option key={i} value={i}>
                      {i}
                    </option>
                  ))}
                </select>
              </WinField>
              {!contractorExisting && (
                <>
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    Klient trafi do kartoteki przy zapisie (opiekun: handlowiec szansy).
                  </p>
                  {text("contractorAddress", { autoComplete: "street-address" })}
                  {text("contractorPostalCode", { inputMode: "numeric", autoComplete: "postal-code", placeholder: "00-000" })}
                  {text("contractorCity", { autoComplete: "address-level2" })}
                  {text("contractorPhone", { type: "tel", inputMode: "tel", autoComplete: "tel" })}
                  {text("contractorEmail", { type: "email", inputMode: "email" })}
                </>
              )}
            </div>
          </Section>

          <Section
            id="win-g-object"
            icon={Building2}
            title={objectExisting ? "Obiekt z kartoteki" : "Nowy obiekt"}
            summary={groupSummary(["objectName", "objectAddress", "objectCity", "objectKind"])}
            open={!!openGroups.object}
            onToggle={() => toggle("object")}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              {objectExisting && (
                <p className="flex items-start gap-1.5 text-xs text-muted-foreground sm:col-span-2">
                  <MapPin className="mt-0.5 h-3 w-3 shrink-0" />
                  Zlecenie pójdzie na istniejący obiekt — nazwa i adres są z kartoteki, nowy obiekt nie powstanie.
                </p>
              )}
              {text("objectName", { readOnly: objectExisting })}
              <WinField {...fp("objectKind")}>
                <select
                  id="win-objectKind"
                  disabled={objectExisting}
                  className={cn(
                    "flex w-full rounded-md border border-input bg-background px-2 text-sm disabled:bg-muted/50",
                    FIELD_H,
                    isMissing("objectKind") && "border-destructive"
                  )}
                  value={values.objectKind}
                  onChange={(e) => set("objectKind", e.target.value)}
                >
                  <option value="">— nieokreślony —</option>
                  {OBJECT_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </WinField>
              {text("objectAddress", {
                readOnly: objectExisting,
                autoComplete: "street-address",
                hint:
                  !objectExisting && addrHint && pinUrl === addrHint.url ? (
                    <span data-testid="win-address-hint">
                      Spod pinezki: {[addrHint.street, addrHint.city].filter(Boolean).join(", ")}{" "}
                      <button
                        type="button"
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        onClick={() => {
                          set("objectAddress", addrHint.street);
                          if (addrHint.city && isEmpty(values.objectCity)) set("objectCity", addrHint.city);
                        }}
                      >
                        Wpisz
                      </button>
                    </span>
                  ) : undefined,
              })}
              {text("objectCity", { readOnly: objectExisting })}
              {text("objectLocationUrl", { readOnly: objectExisting, inputMode: "url" })}
              <WinField {...fp("installationStartDate")}>
                <Input
                  id="win-installationStartDate"
                  type="date"
                  className={cn(FIELD_H, isMissing("installationStartDate") && "border-destructive")}
                  value={values.installationStartDate}
                  onChange={(e) => set("installationStartDate", e.target.value)}
                />
              </WinField>
              {!objectExisting && (
                <WinField {...fp("objectInstallationType")}>
                  <div className="flex gap-2">
                    {(["new", "takeover"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => set("objectInstallationType", t)}
                        aria-pressed={values.objectInstallationType === t && !isMissing("objectInstallationType")}
                        className={cn(
                          "flex-1 rounded-md border px-2 text-sm",
                          FIELD_H,
                          // H6: wartość domyślna z prefillu nie wygląda na wybraną, dopóki pole jest brakiem.
                          values.objectInstallationType === t && !isMissing("objectInstallationType") && "border-primary bg-primary/10 font-medium text-primary",
                          isMissing("objectInstallationType") && "border-destructive"
                        )}
                      >
                        {t === "new" ? "Nowa instalacja" : "Przejęcie"}
                      </button>
                    ))}
                  </div>
                </WinField>
              )}
              <div className="flex flex-wrap gap-x-4 gap-y-2 sm:col-span-2">
                {(["isCameraInstallation", "interventionGroup", "videoReception"] as const).map((k) => (
                  <label key={k} className="flex min-h-[44px] items-center gap-2 text-sm sm:min-h-0">
                    <Checkbox checked={!!values[k]} onCheckedChange={(v) => set(k, v === true)} />
                    {FIELD_LABEL[k]}
                  </label>
                ))}
              </div>
              {/* Usługi, które wejdą do kartoteki obiektu (okresy) — z szansy i kategorii
                  sekcji oferty, wg rejestru usług. OFI i grupa interwencyjna osobno. */}
              {values.objectServices.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 sm:col-span-2" data-testid="win-object-services">
                  <span className="mr-1 text-xs text-muted-foreground">{FIELD_LABEL.objectServices}:</span>
                  {values.objectServices.map((s, i) => {
                    const def = SERVICE_BY_KEY[s.service];
                    const Icon = def?.icon;
                    return (
                      <span key={`${s.service}-${i}`} className={pillClass(def?.tone ?? "muted", { compact: true })}>
                        {Icon && <Icon className="h-2.5 w-2.5" aria-hidden />}
                        {serviceLabel(s.service)}
                        {s.service === "kamery" && s.cameraCount != null ? ` ${s.cameraCount}` : ""}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </Section>

          <Section
            id="win-g-requester"
            icon={User}
            title="Osoba zlecająca"
            summary={groupSummary(["requesterName", "requesterPhone", "requesterEmail"])}
            open={!!openGroups.requester}
            onToggle={() => toggle("requester")}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              {text("requesterName", { label: "Imię i nazwisko", autoComplete: "name" })}
              {text("requesterPhone", { label: "Telefon", type: "tel", inputMode: "tel", autoComplete: "tel" })}
              {text("requesterEmail", { label: "E-mail", type: "email", inputMode: "email", autoComplete: "email" })}
            </div>
          </Section>

          <Section
            id="win-g-extra"
            icon={FileText}
            title="Dzierżawa i uwagi"
            summary={
              [
                values.rentalAmount
                  ? `dzierżawa ${formatCurrency(values.rentalAmount)}/mies.${values.rentalLengthMonths ? ` · ${values.rentalLengthMonths} mies.` : ""}`
                  : null,
                values.setupAmount ? `wdrożenie ${formatCurrency(values.setupAmount)}` : null,
              ]
                .filter(Boolean)
                .join(" · ") || groupSummary(["notes"]) || "brak"
            }
            open={!!openGroups.extra}
            onToggle={() => toggle("extra")}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              {termNum("rentalAmount", values.rentalAmount != null ? `${formatCurrency(values.rentalAmount)}/mies.` : "—", { decimal: true })}
              {termNum("rentalLengthMonths", values.rentalLengthMonths ? `${values.rentalLengthMonths} mies.` : "—")}
              {/* Migracja 0128 (D2): wdrożenie z oferty trafia do POLA zlecenia (nie do uwag) — handlowiec może je poprawić. */}
              {num("setupAmount", {
                decimal: true,
                hint:
                  values.setupNote && values.setupAmount != null && !touched.has("setupAmount")
                    ? `${values.setupNote.charAt(0).toUpperCase()}${values.setupNote.slice(1)} — kwota jednorazowa, osobno od abonamentu.`
                    : "Kwota jednorazowa — osobno od abonamentu (puste = brak).",
              })}
              {text("contactEmail", { type: "email", inputMode: "email" })}
              <div className="sm:col-span-2">
                <WinField {...fp("notes")}>
                  <Textarea id="win-notes" rows={3} value={values.notes} onChange={(e) => set("notes", e.target.value)} />
                </WinField>
              </div>
            </div>
          </Section>
        </div>
        )}

        {selectedOffer && prefill.offers.filter((o) => (o.selectable || !!o.supersededBy) && o.id !== selectedOffer.id && (o.status === "draft" || o.status === "sent")).length > 0 && (
          <p className="text-xs text-muted-foreground">
            Pozostałe otwarte oferty tej szansy zostaną zamknięte jako odrzucone (z wpisem „zamknięta po wygranej”).
          </p>
        )}
      </div>
    );
  })();

  const canSubmit =
    !!prefill && !!values && !result && prefill.leadOrderId == null && !loadError && !writeBlockMessage;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className={cn(
          // Telefon: pełny ekran (arkusz), desktop: duży dialog. Wnętrze się
          // przewija, a stopka z akcją stoi przyklejona na dole.
          "flex h-[100dvh] max-h-[100dvh] w-full max-w-none flex-col gap-0 rounded-none p-0",
          "sm:h-auto sm:max-h-[92vh] sm:max-w-2xl sm:rounded-lg"
        )}
        data-testid="win-sheet"
      >
        <DialogHeader className="border-b px-4 py-3 pr-12 text-left sm:px-6">
          <DialogTitle className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-emerald-600" aria-hidden />
            {title}
          </DialogTitle>
          <DialogDescription className="truncate">
            {/* Tytuł szansy równy nazwie klienta — raz, nie „X · X” (QA D6). */}
            {prefill
              ? [prefill.leadTitle, prefill.contractor.name || "klient"]
                  .filter((v, i, a) => i === 0 || v.trim().toLocaleLowerCase("pl") !== a[0].trim().toLocaleLowerCase("pl"))
                  .join(" · ")
              : "Dane zlecenia z oferty i szansy"}
          </DialogDescription>
        </DialogHeader>

        {body}

        <div className="border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          {early && !result && (
            <div className="mb-2 space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200" role="alertdialog" aria-label="Zapisać odnowienie przed datą zmiany?" data-testid="win-renewal-early">
              <p className="font-medium">
                Zapisać odnowienie przed datą zmiany{early.effectiveDate ? ` (${formatDate(early.effectiveDate)})` : ""}?
              </p>
              <p className="text-xs">{early.message}</p>
              {early.labels.length > 0 && (
                <ul className="list-disc pl-5 text-xs">
                  {early.labels.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              )}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button variant="outline" className="h-11 sm:h-9" onClick={() => setEarly(null)} disabled={busy}>
                  Anuluj
                </Button>
                <Button
                  className="h-11 sm:h-9"
                  disabled={busy}
                  data-testid="win-renewal-early-confirm"
                  onClick={() => {
                    confirmEarlyRef.current = true;
                    void submit();
                  }}
                >
                  Zapisz teraz
                </Button>
              </div>
            </div>
          )}
          {error && (
            <p className="mb-2 flex items-start gap-1.5 text-sm text-destructive" role="alert" data-testid="win-error">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              {error}
            </p>
          )}
          {result ? (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              {canView("orders") && result.orderId != null && (
                <Button asChild variant="outline" className="h-11 sm:h-9">
                  <Link to={`/orders/${result.orderId}`}>
                    <ClipboardList className="mr-1.5 h-4 w-4" /> Otwórz zlecenie
                  </Link>
                </Button>
              )}
              <Button className="h-11 sm:h-9" onClick={onClose} data-testid="win-close">
                Wróć do szansy
              </Button>
            </div>
          ) : (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <Button variant="outline" className="h-11 sm:h-9" onClick={onClose} disabled={busy}>
                Anuluj
              </Button>
              {writeBlockMessage && !result && (
                <p className="text-xs text-muted-foreground sm:mr-auto" data-testid="win-write-block-footer">
                  {officeOnly ? "Zapis nowych warunków: biuro." : "Zapis nowych warunków: opiekun klienta lub biuro."}
                </p>
              )}
              {canSubmit && (
                <Button className="h-11 sm:h-9" onClick={() => void submit()} disabled={busy || loading} data-testid="win-submit">
                  {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Trophy className="mr-1.5 h-4 w-4" />}
                  {isRenewal ? "Wygrana — zapisz nowe warunki" : prefill?.resume ? "Dokończ zlecenie" : "Wygrana — utwórz zlecenie"}
                  {missing.size > 0 && attempted && <span className="ml-1.5 opacity-80">({missing.size})</span>}
                </Button>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default LeadWinSheet;
