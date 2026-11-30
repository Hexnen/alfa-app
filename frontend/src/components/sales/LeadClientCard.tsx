/**
 * KLIENT NA KARCIE SZANSY (Paczka C, docs/KARTA-SZANSY-KONTRAKT.md).
 *
 * Blok prawej kolumny: nazwa, NIP i ZNACZNIK weryfikacji w wykazie VAT MF
 * (`GET /leads/nip-check/:nip?registry=1`). Po rozwinięciu: dane klienta na
 * szansie, kartoteka / inne otwarte szanse tego NIP-u, dane z wykazu i
 * „Uzupełnij z NIP-u” (puste pola zaznaczone, różnice do świadomego wyboru).
 *
 * Zasady:
 * — wynik sprawdzenia trzymamy w pamięci + sessionStorage (TTL 30 min), więc
 *   odświeżenie karty nie odpytuje MF; błąd/niedostępność wykazu nie jest
 *   cache'owany i nigdy nie blokuje karty („Spróbuj ponownie”);
 * — szansa z kontrahentem z kartoteki: danych kartoteki z karty szansy NIE
 *   nadpisujemy — tylko porównanie i link do kontrahenta;
 * — bez `canEdit` wyłącznie odczyt statusu i danych.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ChevronDown, ChevronRight, ExternalLink, Loader2, RefreshCw, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { getContractor, leadsApi, type Contractor, type LeadDetail, type LeadInput, type LeadNipCheck } from "@/lib/api";
import { pillClass, type PillTone } from "@/lib/calendar-labels";
import { autoFormatNIP, formatNIP, normalizeNIP, validateNIP } from "@/lib/nip";
import { LEAD_STAGE_META } from "@/lib/sales-labels";
import { cn } from "@/lib/utils";

// --- cache sprawdzeń NIP-u (na czas sesji przeglądarki) ------------------------------

const TTL_MS = 30 * 60 * 1000;
const KEY = (nip: string, leadId: number) => `alfa.leadNipCheck.v1:${nip}:${leadId}`;
const memo = new Map<string, { at: number; data: LeadNipCheck }>();
const inflight = new Map<string, Promise<LeadNipCheck>>();

function readCache(nip: string, leadId: number): LeadNipCheck | null {
  const k = KEY(nip, leadId);
  const m = memo.get(k);
  if (m && Date.now() - m.at < TTL_MS) return m.data;
  try {
    const raw = sessionStorage.getItem(k);
    if (!raw) return null;
    const v = JSON.parse(raw) as { at: number; data: LeadNipCheck };
    if (Date.now() - v.at >= TTL_MS) return null;
    memo.set(k, v);
    return v.data;
  } catch {
    return null;
  }
}

function writeCache(nip: string, leadId: number, data: LeadNipCheck) {
  const k = KEY(nip, leadId);
  const v = { at: Date.now(), data };
  memo.set(k, v);
  try {
    sessionStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* prywatne okno / pełny storage — zostaje pamięć */
  }
}

/** Sprawdzenie NIP-u z wykazem; `force` pomija cache. Awaria MF NIE trafia do cache. */
async function fetchNipCheck(nip: string, leadId: number, force = false): Promise<LeadNipCheck> {
  if (!force) {
    const hit = readCache(nip, leadId);
    if (hit) return hit;
  }
  const k = KEY(nip, leadId);
  const running = inflight.get(k);
  if (running && !force) return running;
  const p = leadsApi
    .nipCheck(nip, leadId, { registry: true })
    .then((res) => {
      if (!res.data) throw new Error("Brak odpowiedzi");
      if (res.data.registryStatus === "found" || res.data.registryStatus === "not_found") writeCache(nip, leadId, res.data);
      return res.data;
    })
    .finally(() => inflight.delete(k));
  inflight.set(k, p);
  return p;
}

/**
 * Hook: stan sprawdzenia NIP-u (null = nie sprawdzamy).
 * Bugfixy po 1.26.2 (pkt 7): stan WYLICZANY z klucza (NIP + szansa), cache i ostatniej odpowiedzi —
 * efekt tylko pobiera (setState wyłącznie w odpowiedzi), bez synchronicznego resetu w efekcie.
 * „Spróbuj ponownie” = licznik wymuszeń dla bieżącego klucza (omija cache, dane zostają do odpowiedzi).
 */
function useNipCheck(nip: string | null, leadId: number) {
  const key = nip && validateNIP(nip) ? KEY(nip, leadId) : null;
  const [forced, setForced] = useState<{ key: string; n: number } | null>(null);
  const forceN = key && forced?.key === key ? forced.n : 0;
  const [res, setRes] = useState<{ key: string; n: number; data: LeadNipCheck | null; failed: boolean } | null>(null);
  const cached = key && nip && forceN === 0 ? readCache(nip, leadId) : null;
  const hasCache = !!cached;

  useEffect(() => {
    if (!key || !nip || hasCache) return;
    let alive = true;
    fetchNipCheck(nip, leadId, forceN > 0)
      .then((data) => alive && setRes({ key, n: forceN, data, failed: false }))
      .catch(() => alive && setRes({ key, n: forceN, data: null, failed: true }));
    return () => {
      alive = false;
    };
  }, [key, nip, leadId, forceN, hasCache]);

  const own = res && res.key === key ? res : null;
  const state: { nip: string | null; data: LeadNipCheck | null; loading: boolean; failed: boolean } = !key
    ? { nip, data: null, loading: false, failed: false }
    : own && own.n === forceN
      ? { nip, data: own.data, loading: false, failed: own.failed }
      : cached
        ? { nip, data: cached, loading: false, failed: false }
        : { nip, data: own?.data ?? null, loading: true, failed: false };
  return {
    ...state,
    retry: () => {
      if (key) setForced({ key, n: forceN + 1 });
    },
  };
}

// --- status weryfikacji ----------------------------------------------------------------

type VerifyKey = "active" | "exempt" | "notListed" | "unchecked" | "noNip" | "badNip" | "checking" | "failed";

const VERIFY_META: Record<VerifyKey, { label: string; tone: PillTone; hint: string }> = {
  active: { label: "VAT czynny", tone: "emerald", hint: "Firma figuruje w wykazie VAT MF jako czynny podatnik VAT." },
  exempt: { label: "VAT zwolniony", tone: "neutral", hint: "Firma figuruje w wykazie VAT MF jako zwolniona z VAT." },
  notListed: { label: "nie figuruje w wykazie VAT", tone: "amber", hint: "NIP jest poprawny, ale wykaz VAT MF go nie zna (albo podatnik jest niezarejestrowany)." },
  unchecked: { label: "NIP niesprawdzony", tone: "muted", hint: "NIP-u nie sprawdzano w wykazie VAT." },
  noNip: { label: "brak NIP-u", tone: "muted", hint: "Szansa nie ma NIP-u klienta." },
  badNip: { label: "błędny NIP", tone: "red", hint: "NIP ma błędną sumę kontrolną — popraw go." },
  checking: { label: "sprawdzam…", tone: "muted", hint: "Sprawdzam NIP w wykazie VAT MF." },
  failed: { label: "nie udało się sprawdzić", tone: "amber", hint: "Wykaz VAT MF nie odpowiedział — spróbuj ponownie później." },
};

function verifyKey(nip: string | null, check: ReturnType<typeof useNipCheck>): VerifyKey {
  if (!nip) return "noNip";
  if (!validateNIP(nip)) return "badNip";
  if (check.loading) return "checking";
  if (check.failed || check.data?.registryStatus === "error") return "failed";
  const d = check.data;
  if (!d || !d.registryStatus) return "unchecked";
  if (d.registryStatus === "not_found" || !d.registry) return "notListed";
  if (d.registry.statusVat === "Czynny") return "active";
  if (d.registry.statusVat === "Zwolniony") return "exempt";
  return "notListed";
}

export function NipVerifyBadge({ status, className }: { status: VerifyKey; className?: string }) {
  const m = VERIFY_META[status];
  return (
    <span className={pillClass(m.tone, { compact: true, className })} title={m.hint} data-testid="lead-client-verify" data-status={status}>
      {status === "checking" && <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden />}
      {(status === "notListed" || status === "badNip" || status === "failed") && <AlertTriangle className="h-2.5 w-2.5" aria-hidden />}
      {m.label}
    </span>
  );
}

// --- porównanie z wykazem ------------------------------------------------------------------

type FieldKey = "prospectNip" | "prospectName" | "prospectAddress" | "prospectPostalCode" | "prospectCity";
type Diff = { key: FieldKey; label: string; current: string; registry: string; empty: boolean };

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().toLocaleLowerCase("pl");

function diffWithRegistry(
  current: { name: string | null; address: string | null; postalCode: string | null; city: string | null },
  reg: NonNullable<LeadNipCheck["registry"]>
): Diff[] {
  const rows: [FieldKey, string, string | null, string | null][] = [
    ["prospectName", "Nazwa", current.name, reg.name],
    ["prospectAddress", "Adres", current.address, reg.address],
    ["prospectPostalCode", "Kod pocztowy", current.postalCode, reg.postalCode],
    ["prospectCity", "Miasto", current.city, reg.city],
  ];
  return rows
    .filter(([, , , r]) => !!r?.trim())
    .filter(([, , c, r]) => norm(c) !== norm(r))
    .map(([key, label, c, r]) => ({ key, label, current: c?.trim() ?? "", registry: r!.trim(), empty: !c?.trim() }));
}

// --- komponent ------------------------------------------------------------------------------

export function LeadClientCard({
  lead,
  canEdit,
  onChanged,
  open: openProp,
  onToggle,
  canSeeContractors = false,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onChanged: () => Promise<void> | void;
  /** Sterowanie zwinięciem z `LeadSideSections` (domyślnie: lokalny stan, zwinięty). */
  open?: boolean;
  onToggle?: () => void;
  canSeeContractors?: boolean;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = openProp ?? localOpen;
  const toggle = onToggle ?? (() => setLocalOpen((o) => !o));

  // Kontrahent z kartoteki — dane (NIP, adres) tylko z dostępem do modułu kontrahentów.
  // Pkt 7 (po 1.26.2): odpowiedź trzymana z id kontrahenta — inny id / brak dostępu = null (bez resetu w efekcie).
  const [fetched, setFetched] = useState<{ id: number; data: Contractor | null } | null>(null);
  const contractorId = canSeeContractors ? lead.contractorId : null;
  const contractor = contractorId != null && fetched?.id === contractorId ? fetched.data : null;
  useEffect(() => {
    if (contractorId == null) return;
    let alive = true;
    getContractor(contractorId)
      .then((r) => alive && setFetched({ id: contractorId, data: r.data ?? null }))
      .catch(() => alive && setFetched({ id: contractorId, data: null }));
    return () => {
      alive = false;
    };
  }, [contractorId]);

  const isContractor = lead.contractorId != null;
  const nip = (isContractor ? contractor?.nip || lead.prospectNip : lead.prospectNip) || null;
  const nipNorm = nip ? normalizeNIP(nip) : null;
  const check = useNipCheck(nipNorm, lead.id);
  const status = verifyKey(nipNorm, check);

  const name = isContractor
    ? contractor?.name ?? lead.contractorName ?? `Kontrahent #${lead.contractorId}`
    : lead.prospectName || "Klient bez nazwy";

  // Dane klienta „na szansie”: kartoteka (tylko podgląd) albo pola prospekta.
  const current = isContractor
    ? {
        name: contractor?.name ?? lead.contractorName,
        address: contractor?.address ?? null,
        postalCode: contractor?.postalCode ?? null,
        city: contractor?.city ?? null,
        phone: contractor?.phone ?? null,
        email: contractor?.email ?? null,
      }
    : {
        name: lead.prospectName,
        address: lead.prospectAddress,
        postalCode: lead.prospectPostalCode,
        city: lead.prospectCity,
        phone: lead.prospectPhone,
        email: lead.prospectEmail,
      };

  const reg = check.data?.registry ?? null;
  // Cztery porównania tekstów — taniej policzyć przy renderze niż memoizować po polach obiektu.
  const diffs = reg ? diffWithRegistry(current, reg) : [];
  const canFill = canEdit && !isContractor;

  // Panel „uzupełnij z wykazu” zamyka się przy nowej wersji szansy — stan przypięty do wersji, nie efekt.
  const version = `${lead.id}|${lead.updatedAt}`;
  const [fillingAt, setFillingAt] = useState<string | null>(null);
  const filling = fillingAt === version;
  const setFilling = (v: boolean) => setFillingAt(v ? version : null);

  const seat = [current.address, [current.postalCode, current.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  return (
    <section className="rounded-lg border bg-card text-card-foreground" aria-labelledby="client-h" data-testid="lead-side-client">
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          id="client-h"
          aria-expanded={open}
          onClick={toggle}
          className="-mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left max-md:min-h-[44px] hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Klient</span>
          {!open && (
            <span className="min-w-0 truncate text-xs text-muted-foreground/90" data-testid="lead-client-summary">
              — {name}
              {nipNorm ? ` · NIP ${formatNIP(nipNorm)}` : ""}
            </span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-muted-foreground">
            {(nipNorm || !isContractor || contractor) && <NipVerifyBadge status={status} />}
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </span>
        </button>
      </div>

      {open && (
        <div className="space-y-3 px-4 pb-4 text-sm" data-testid="lead-client">
          {/* --- dane klienta na szansie --- */}
          <div className="space-y-1">
            {isContractor && canSeeContractors ? (
              <Link
                to={`/contractors?contractorId=${lead.contractorId}`}
                className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                data-testid="lead-client-contractor-link"
              >
                {name}
                <ExternalLink className="h-3 w-3" />
              </Link>
            ) : (
              <p className="font-semibold break-words">{name}</p>
            )}
            <p className="text-xs text-muted-foreground">
              {isContractor ? "Klient z kartoteki — dane zmienia się w kartotece kontrahenta" : "Nowy klient — trafi do kartoteki przy wygranej"}
            </p>
            <KV
              rows={[
                ["NIP", nipNorm ? <span className="tabular-nums">{formatNIP(nipNorm)}</span> : null],
                ["Siedziba", seat || null],
                ["Telefon", current.phone ? <a href={`tel:${current.phone.replace(/\s+/g, "")}`} className="hover:text-primary hover:underline">{current.phone}</a> : null],
                ["E-mail", current.email ? <a href={`mailto:${current.email}`} className="hover:text-primary hover:underline">{current.email}</a> : null],
              ]}
            />
          </div>

          {/* --- brak / błędny NIP: wpisanie w miejscu --- */}
          {!isContractor && (!nipNorm || !validateNIP(nipNorm)) && (
            <NipEntry lead={lead} canEdit={canEdit} current={current} bad={!!nipNorm} onChanged={onChanged} canSeeContractors={canSeeContractors} />
          )}

          {/* --- status sprawdzenia i dane z wykazu --- */}
          {nipNorm && validateNIP(nipNorm) && (
            <RegistryPanel
              check={check}
              status={status}
              selfLeadId={lead.id}
              isContractor={isContractor}
              canSeeContractors={canSeeContractors}
              diffs={diffs}
              actions={
                // K10: przy zgodnych danych („zgadzają się z wykazem”) nie ma czego uzupełniać — bez przycisku.
                canFill && reg && !filling && diffs.length > 0 ? (
                  <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => setFilling(true)} data-testid="lead-client-fill">
                    <Wand2 className="mr-1.5 h-3.5 w-3.5" /> Uzupełnij z NIP-u
                  </Button>
                ) : null
              }
            />
          )}

          {filling && reg && (
            <FillPanel
              leadId={lead.id}
              diffs={diffs}
              onCancel={() => setFilling(false)}
              onDone={async () => {
                setFilling(false);
                await onChanged();
              }}
            />
          )}

          {isContractor && !canSeeContractors && !nipNorm && (
            <p className="text-xs text-muted-foreground">Danych kartoteki (NIP, adres) nie widzisz — brak dostępu do modułu kontrahentów.</p>
          )}
        </div>
      )}
    </section>
  );
}

function KV({ rows }: { rows: [string, ReactNode | null][] }) {
  const shown = rows.filter(([, v]) => v != null && v !== "");
  if (!shown.length) return null;
  return (
    <dl className="space-y-0.5">
      {shown.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Wynik sprawdzenia: kartoteka, inne otwarte szanse, dane z wykazu + różnice. */
function RegistryPanel({
  check,
  status,
  selfLeadId,
  isContractor,
  canSeeContractors,
  diffs,
  actions,
  summary = true,
}: {
  check: ReturnType<typeof useNipCheck>;
  status: VerifyKey;
  selfLeadId: number;
  isContractor: boolean;
  canSeeContractors: boolean;
  diffs: Diff[];
  actions: ReactNode;
  /** Jednozdaniowe podsumowanie różnic (wyłączone, gdy pod spodem i tak stoi panel wyboru). */
  summary?: boolean;
}) {
  const d = check.data;
  const reg = d?.registry ?? null;
  const others = (d?.openLeads ?? []).filter((l) => l.id !== selfLeadId);
  return (
    <div className="space-y-3">
      {status === "checking" && !d && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Sprawdzam NIP w wykazie VAT…
        </p>
      )}
      {status === "failed" && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-amber-800 dark:text-amber-300" data-testid="lead-client-failed">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Nie udało się sprawdzić NIP-u w wykazie VAT.
          <button type="button" className="inline-flex min-h-[32px] items-center gap-1 font-medium underline underline-offset-2 hover:text-foreground" onClick={check.retry} data-testid="lead-client-retry">
            <RefreshCw className="h-3 w-3" /> Spróbuj ponownie
          </button>
        </p>
      )}

      {/* kartoteka (tylko przy prospekcie — przy kontrahencie link jest wyżej) */}
      {!isContractor && d?.contractor && (
        <p className="rounded-md bg-sky-50 px-2.5 py-2 text-xs text-sky-900 dark:bg-sky-950/40 dark:text-sky-200" data-testid="lead-client-in-registry">
          Ten NIP jest już w kartotece:{" "}
          {canSeeContractors ? (
            <Link to={`/contractors?contractorId=${d.contractor.id}`} className="font-semibold underline underline-offset-2">
              {d.contractor.name}
            </Link>
          ) : (
            <span className="font-semibold">{d.contractor.name}</span>
          )}
          {d.contractor.city ? ` (${d.contractor.city})` : ""}
          {d.contractor.salespersonName ? ` · opiekun: ${d.contractor.salespersonName}` : ""}. Podpięcie szansy pod kontrahenta — w „Edytuj szansę”.
        </p>
      )}

      {others.length > 0 && (
        <div className="text-xs" data-testid="lead-client-other-leads">
          <p className="text-muted-foreground">Inne otwarte szanse z tym NIP-em:</p>
          <ul className="mt-0.5 space-y-0.5">
            {others.map((l, i) => (
              <li key={l.id ?? `x${i}`} className="flex flex-wrap gap-x-1.5">
                {l.id != null ? (
                  <Link to={`/handlowy/leady/${l.id}`} className="font-medium text-primary hover:underline">
                    {l.title}
                  </Link>
                ) : (
                  <span className="font-medium">szansa innego handlowca</span>
                )}
                <span className="text-muted-foreground">
                  · {LEAD_STAGE_META[l.stage]?.label ?? l.stage}
                  {l.salespersonName ? ` · ${l.mine ? "Ty" : l.salespersonName}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {reg && (
        <div className="space-y-1.5 rounded-md border border-dashed px-3 py-2.5" data-testid="lead-client-registry">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">W wykazie VAT</p>
          <KV
            rows={[
              ["Nazwa", reg.name],
              ["Siedziba", [reg.address, [reg.postalCode, reg.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null],
              ["Status VAT", reg.statusVat ?? "—"],
              ["REGON", reg.regon ?? null],
              ["KRS", reg.krs ?? null],
            ]}
          />
          {diffs.length === 0 ? (
            <p className="text-xs text-emerald-700 dark:text-emerald-400" data-testid="lead-client-match">
              {isContractor ? "Dane w kartotece zgadzają się z wykazem." : "Dane szansy zgadzają się z wykazem."}
            </p>
          ) : isContractor ? (
            <div className="space-y-1 text-xs" data-testid="lead-client-diffs">
              <p className="text-muted-foreground">Kartoteka różni się od wykazu:</p>
              <DiffList diffs={diffs} />
              {canSeeContractors && (
                <p className="text-muted-foreground">Popraw w kartotece kontrahenta (link wyżej) — karta szansy jej nie nadpisuje.</p>
              )}
            </div>
          ) : !summary ? null : (
            <p className="text-xs text-muted-foreground" data-testid="lead-client-diffs">
              {diffs.filter((x) => x.empty).length > 0 && `Puste na szansie: ${diffs.filter((x) => x.empty).map((x) => x.label.toLowerCase()).join(", ")}. `}
              {diffs.filter((x) => !x.empty).length > 0 && `Różni się: ${diffs.filter((x) => !x.empty).map((x) => x.label.toLowerCase()).join(", ")}.`}
            </p>
          )}
          {actions && <div className="pt-1">{actions}</div>}
        </div>
      )}
      {status === "notListed" && (
        <p className="text-xs text-amber-800 dark:text-amber-300" data-testid="lead-client-not-listed">
          NIP jest poprawny, ale wykaz VAT MF go nie zna — sprawdź go z klientem.
        </p>
      )}
    </div>
  );
}

function DiffList({ diffs }: { diffs: Diff[] }) {
  return (
    <ul className="space-y-0.5">
      {diffs.map((x) => (
        <li key={x.key} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
          <span className="text-muted-foreground">{x.label}</span>
          <span className="min-w-0 break-words">
            <span className={cn(x.empty && "italic text-muted-foreground")}>{x.empty ? "puste" : x.current}</span>
            <span className="text-muted-foreground"> → </span>
            <span className="font-medium">{x.registry}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** „Uzupełnij z NIP-u”: pola wyboru (domyślnie tylko puste), zapis zwykłą edycją szansy. */
function FillPanel({
  leadId,
  diffs,
  nip,
  current,
  onCancel,
  onDone,
}: {
  leadId: number;
  diffs: Diff[];
  /** Ustawiane przy wpisywaniu NIP-u w miejscu — NIP zapisuje się razem z wybranymi polami. */
  nip?: string;
  current?: { address: string | null; postalCode: string | null; city: string | null };
  onCancel: () => void;
  onDone: () => Promise<void> | void;
}) {
  const [picked, setPicked] = useState<Record<string, boolean>>(() => Object.fromEntries(diffs.map((d) => [d.key, d.empty])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = diffs.filter((d) => picked[d.key]);

  const apply = async () => {
    const patch: Partial<LeadInput> = {};
    if (nip) {
      patch.prospectNip = nip;
      // Backend sam dopisuje adres z wykazu przy NOWYM NIP-ie, jeśli nie dostanie pól adresu —
      // wysyłamy je zawsze, żeby odznaczone pole naprawdę zostało, jak jest.
      patch.prospectAddress = current?.address ?? null;
      patch.prospectPostalCode = current?.postalCode ?? null;
      patch.prospectCity = current?.city ?? null;
    }
    for (const d of chosen) patch[d.key] = d.registry;
    if (!Object.keys(patch).length) return onCancel();
    setBusy(true);
    setError(null);
    try {
      await leadsApi.update(leadId, patch);
      await onDone();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Nie udało się zapisać danych klienta.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border bg-muted/30 p-3" data-testid="lead-client-fill-panel">
      <p className="text-xs font-medium">{nip ? `Zapisać NIP ${formatNIP(nip)}${diffs.length ? " i dane z wykazu?" : "?"}` : "Co przepisać z wykazu VAT?"}</p>
      {diffs.length > 0 && (
        <ul className="space-y-1.5">
          {diffs.map((d) => (
            <li key={d.key}>
              <label className="flex cursor-pointer items-start gap-2 text-xs max-md:min-h-[44px]" data-testid={`lead-client-fill-${d.key}`}>
                <Checkbox
                  className="mt-0.5"
                  checked={!!picked[d.key]}
                  onCheckedChange={(v) => setPicked((p) => ({ ...p, [d.key]: v === true }))}
                  aria-label={d.label}
                />
                <span className="min-w-0 break-words">
                  <span className="block text-muted-foreground">{d.label}</span>
                  {d.empty ? (
                    <span>
                      <span className="italic text-muted-foreground">puste</span> → <span className="font-medium">{d.registry}</span>
                    </span>
                  ) : (
                    <span>
                      <span className="line-through decoration-muted-foreground/60">{d.current}</span> → <span className="font-medium">{d.registry}</span>
                    </span>
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="h-10 md:h-8" onClick={() => void apply()} disabled={busy || (!nip && chosen.length === 0)} data-testid="lead-client-fill-apply">
          {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
          {nip ? (chosen.length ? `Zapisz NIP i ${chosen.length === 1 ? "1 pole" : `${chosen.length} pola`}` : "Zapisz sam NIP") : `Zastosuj${chosen.length ? ` (${chosen.length})` : ""}`}
        </Button>
        <Button size="sm" variant="ghost" className="h-10 md:h-8" onClick={onCancel} disabled={busy}>
          Anuluj
        </Button>
      </div>
    </div>
  );
}

/** Szansa bez NIP-u (albo z błędnym): wpisanie NIP-u w miejscu → sprawdzenie → zapis z danymi z wykazu. */
function NipEntry({
  lead,
  canEdit,
  current,
  bad,
  onChanged,
  canSeeContractors,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  current: { name: string | null; address: string | null; postalCode: string | null; city: string | null };
  bad: boolean;
  onChanged: () => Promise<void> | void;
  canSeeContractors: boolean;
}) {
  const [value, setValue] = useState("");
  const digits = normalizeNIP(value);
  const complete = digits.length === 10;
  const valid = complete && validateNIP(digits);
  const check = useNipCheck(valid ? digits : null, lead.id);
  const status = valid ? verifyKey(digits, check) : null;
  const reg = check.data?.registry ?? null;
  const diffs = reg ? diffWithRegistry(current, reg) : [];

  if (!canEdit) {
    return bad ? <p className="text-xs text-destructive">NIP ma błędną sumę kontrolną — do poprawy przez handlowca.</p> : null;
  }
  return (
    <div className="space-y-2" data-testid="lead-client-nip-entry">
      <label htmlFor={`lead-client-nip-${lead.id}`} className="block text-xs text-muted-foreground">
        {bad ? "NIP na szansie ma błędną sumę kontrolną — wpisz poprawny:" : "Wpisz NIP klienta — sprawdzę go w wykazie VAT i podpowiem dane:"}
      </label>
      <div className="flex items-center gap-2">
        <Input
          id={`lead-client-nip-${lead.id}`}
          inputMode="numeric"
          autoComplete="off"
          placeholder="000-000-00-00"
          className={cn("h-10 w-44 tabular-nums md:h-8", complete && !valid && "border-destructive focus-visible:ring-destructive")}
          value={value}
          onChange={(e) => setValue(autoFormatNIP(e.target.value))}
          data-testid="lead-client-nip-input"
          aria-invalid={complete && !valid}
        />
        {status && <NipVerifyBadge status={status} />}
      </div>
      {complete && !valid && (
        <p className="text-xs text-destructive" data-testid="lead-client-nip-invalid">
          Błędna suma kontrolna — sprawdź cyfry.
        </p>
      )}
      {valid && (
        <>
          <RegistryPanel
            check={check}
            status={status!}
            selfLeadId={lead.id}
            isContractor={false}
            canSeeContractors={canSeeContractors}
            diffs={diffs}
            actions={null}
            summary={false}
          />
          {!check.loading && (
            <FillPanel
              key={`${digits}:${check.data ? "d" : "-"}`}
              leadId={lead.id}
              nip={digits}
              diffs={diffs}
              current={current}
              onCancel={() => setValue("")}
              onDone={onChanged}
            />
          )}
        </>
      )}
    </div>
  );
}
