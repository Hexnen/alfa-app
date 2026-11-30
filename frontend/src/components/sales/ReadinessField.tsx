/**
 * EDYCJA W MIEJSCU JEDNEGO BRAKU (Faza 2, panel „Co dalej” i arkusz braków).
 *
 * Każda pozycja `ReadinessItem` z backendu (R2) dostaje swój mini-edytor —
 * handlowiec uzupełnia brak TAM, gdzie go widzi, bez otwierania pełnego
 * dialogu szansy (UX: „każde pole wymagane musi dać się uzupełnić tam, gdzie
 * handlowiec widzi, że go brakuje”).
 *
 * Dwa tryby:
 * — `instant` (panel na karcie): zapis pojedynczego pola od razu — wybory
 *   (chipy, rodzaj, typ instalacji, kontakt) zapisują się kliknięciem, pola
 *   tekstowe przyciskiem ✓ albo Enterem;
 * — `draft` (arkusz braków przy zmianie etapu): wartości zbiera rodzic i zapisuje
 *   je razem z przeniesieniem jednym „Zapisz i przenieś” (`applyFieldPatches`).
 *
 * Akcje (`contactFromContractor`, `createOffer`) są zawsze natychmiastowe —
 * to nie pola, tylko czynności.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Loader2, MapPin, Plus, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LocationPicker } from "@/components/LocationPicker";
import {
  leadsApi,
  type Lead,
  type LeadDetail,
  type LeadInput,
  type LeadObjectOption,
  type ReadinessItem,
} from "@/lib/api";
import { LEAD_SERVICES, LEAD_SERVICE_META } from "@/lib/sales-labels";
import { OBJECT_KINDS, serviceLabel } from "@/lib/serviceRegistry";
import { pillClass } from "@/lib/calendar-labels";
import { isDirectInput, parseCoords, resolveMapsLink, reverseGeocode } from "@/lib/maps-url";
import { normalizeNIP, validateNIP } from "@/lib/nip";
import { firstOfNextMonth } from "@/lib/leadReadiness";
import { applyFieldPatches, splitName, type FieldPatch } from "@/lib/leadFieldPatches";
import { SAVED_ON_LEAD_CONTACT, emitSalesNotice } from "@/lib/salesNotice";
import { cn, formatDate, joinAddress } from "@/lib/utils";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FIELD_H = "h-11 md:h-9";

export interface ReadinessFieldProps {
  item: ReadinessItem;
  lead: LeadDetail;
  mode: "instant" | "draft";
  /** Czerwona ramka — tylko po nieudanej próbie przejścia (UX W2). */
  invalid?: boolean;
  /** draft: bieżąca zmiana dla tej pozycji (null = nic nie wpisano). */
  onPatch?: (key: string, patch: FieldPatch | null) => void;
  /** instant: po zapisie (rodzic przeładowuje kartę; `lead` z odpowiedzi, jeśli jest). */
  onSaved?: (lead: Lead | null, key: string) => void;
  /** Akcje, które wychodzą poza pole: nowa oferta, pełna edycja szansy. */
  onAction?: (kind: "createOffer" | "edit") => void;
  /**
   * draft, pozycja „Adres obiektu”: adres rozpoznany z pinezki wskazanej w tym
   * samym arkuszu (QA W2) — pole wypełnia się samo, handlowiec niczego nie przepisuje.
   */
  linkedAddress?: { address: string; city: string } | null;
}

export function ReadinessField({ item, lead, mode, invalid, onPatch, onSaved, onAction, linkedAddress }: ReadinessFieldProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  /** Wspólny zapis: instant → od razu, draft → do rodzica. */
  const commit = async (patch: FieldPatch | null) => {
    if (mode === "draft") {
      onPatch?.(item.key, patch);
      return;
    }
    if (!patch) return;
    setBusy(true);
    setError(null);
    try {
      const res = await applyFieldPatches(lead, [patch]);
      setSaved(true);
      onSaved?.(res, item.key);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać.");
    } finally {
      setBusy(false);
    }
  };

  const ring = invalid ? "border-destructive ring-1 ring-destructive/40" : "";
  const key = item.key;
  const where = item.where;

  let editor: ReactNode;

  // --- akcje ---
  if (item.action?.kind === "contactFromContractor") {
    editor = (
      <ContactFromContractor
        lead={lead}
        label={item.action.label}
        onDone={(l) => {
          setSaved(true);
          // Akcja zapisuje od razu także w arkuszu — rodzic dostaje „spełnione”.
          onSaved?.(l, item.key);
        }}
      />
    );
  } else if (item.action?.kind === "createOffer" || key === "offer") {
    editor = (
      <Button type="button" variant="outline" className={FIELD_H} onClick={() => onAction?.("createOffer")} data-testid="readiness-create-offer">
        <Plus className="mr-1.5 h-4 w-4" /> {item.action?.label ?? "Zrób ofertę"}
      </Button>
    );
  } else if (key === "objectId" || item.action?.kind === "pickObject") {
    editor = <ObjectPick lead={lead} invalid={invalid} mode={mode} onPick={(id) => void commit({ kind: "lead", data: { objectId: id } })} />;
  } else if (key === "contact" || (where === "kontakt" && item.contactId == null)) {
    editor = (
      <NewContactEditor
        mode={mode}
        invalid={invalid}
        busy={busy}
        initialPhone={lead.prospectPhone ?? ""}
        initialEmail={lead.prospectEmail ?? ""}
        onCommit={(p) => void commit(p)}
      />
    );
  } else if (where === "kontakt" && item.contactId != null) {
    const contactId = item.contactId;
    if (item.field === "phone") {
      editor = (
        <TextCommit
          mode={mode}
          busy={busy}
          invalid={invalid}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="np. 600 100 200"
          onCommit={(v) => void commit(v ? { kind: "contact", contactId, data: { phone: v } } : null)}
        />
      );
    } else if (item.field === "email") {
      editor = (
        <TextCommit
          mode={mode}
          busy={busy}
          invalid={invalid}
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="adres@firma.pl"
          validate={(v) => (EMAIL_RE.test(v) ? null : "Zły format e-maila")}
          onCommit={(v) => void commit(v ? { kind: "contact", contactId, data: { email: v } } : null)}
        />
      );
    } else {
      editor = (
        <TextCommit
          mode={mode}
          busy={busy}
          invalid={invalid}
          autoComplete="name"
          placeholder="Imię albo imię i nazwisko"
          onCommit={(v) => void commit(v ? { kind: "contact", contactId, data: splitName(v) } : null)}
        />
      );
    }
  } else if (key === "services") {
    editor = <ServicesPick lead={lead} mode={mode} onChange={(list) => void commit(list.length ? { kind: "lead", data: { services: list } } : null)} />;
  } else if (key === "objectKind") {
    editor = (
      <ChoicePick
        options={OBJECT_KINDS.map((k) => ({ value: k, label: k }))}
        mode={mode}
        invalid={invalid}
        testId="readiness-object-kind"
        onPick={(v) =>
          void commit(where === "obiekt" ? { kind: "object", data: { objectKind: v } } : { kind: "lead", data: { objectKind: v } })
        }
      />
    );
  } else if (key === "installationType") {
    editor = (
      <ChoicePick
        options={[
          { value: "new", label: "Nowa instalacja" },
          { value: "takeover", label: "Przejęcie" },
        ]}
        mode={mode}
        invalid={invalid}
        inline
        onPick={(v) => void commit({ kind: "lead", data: { installationType: v as "new" | "takeover" } })}
      />
    );
  } else if (key === "objectPin") {
    const pin = (
      <PinEditor
        lead={lead}
        where={where}
        mode={mode}
        invalid={invalid}
        busy={busy}
        onCommit={(p) => void commit(p)}
      />
    );
    // T7 (test 2026-11-28): „Pinezka na mapie ALBO adres obiektu” — adres da się wpisać w tym samym miejscu.
    editor =
      where === "obiekt" ? (
        pin
      ) : (
        <div className="space-y-2" data-testid="readiness-pin-or-address">
          {pin}
          <div className="space-y-1">
            <p className="text-[11px] text-muted-foreground">albo wpisz adres obiektu:</p>
            <AddressEditor
              initialCity={lead.city ?? ""}
              linked={linkedAddress ?? null}
              mode={mode}
              invalid={invalid}
              busy={busy}
              onCommit={(address, city) =>
                void commit(address ? { kind: "lead", data: { address, ...(city ? { city } : {}) } } : null)
              }
            />
          </div>
        </div>
      );
  } else if (key === "objectAddress") {
    editor = (
      <AddressEditor
        initialCity={lead.city ?? ""}
        linked={linkedAddress ?? null}
        mode={mode}
        invalid={invalid}
        busy={busy}
        onCommit={(address, city) =>
          void commit(address ? { kind: "lead", data: { address, ...(city ? { city } : {}) } } : null)
        }
      />
    );
  } else if (key === "client") {
    editor = (
      <TextCommit
        mode={mode}
        busy={busy}
        invalid={invalid}
        inputMode="numeric"
        placeholder="NIP klienta (10 cyfr)"
        validate={(v) => (validateNIP(normalizeNIP(v)) ? null : "NIP ma błędną sumę kontrolną")}
        onCommit={(v) => void commit(v ? { kind: "lead", data: { prospectNip: normalizeNIP(v) } } : null)}
      />
    );
  } else if (key === "clientPhoneOrEmail") {
    editor = (
      <TextCommit
        mode={mode}
        busy={busy}
        invalid={invalid}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="Telefon klienta"
        hint="albo e-mail — wpisz adres z @"
        onCommit={(v) =>
          void commit(
            v ? { kind: "lead", data: v.includes("@") ? { prospectEmail: v } : { prospectPhone: v } } : null
          )
        }
      />
    );
  } else if (key === "invoiceEmail") {
    const suggestions = [
      ...lead.contacts.map((c) => c.email).filter((e): e is string => !!e),
      lead.prospectEmail ?? "",
    ].filter((e, i, arr) => e && arr.indexOf(e) === i);
    editor = (
      <TextCommit
        mode={mode}
        busy={busy}
        invalid={invalid}
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="faktury@firma.pl"
        suggestions={suggestions}
        validate={(v) => (EMAIL_RE.test(v) ? null : "Zły format e-maila")}
        onCommit={(v) => void commit(v ? { kind: "lead", data: { invoiceEmail: v } } : null)}
      />
    );
  } else if (key === "siteContact") {
    editor = (
      <SiteContactPick
        lead={lead}
        mode={mode}
        invalid={invalid}
        busy={busy}
        onPick={(id) => void commit({ kind: "lead", data: { siteContactId: id } })}
        onNew={(p) => void commit(p)}
      />
    );
  } else if (key === "serviceStartDate") {
    editor = <DateCommit mode={mode} invalid={invalid} busy={busy} onCommit={(v) => void commit(v ? { kind: "lead", data: { serviceStartDate: v } } : null)} />;
  } else if (key === "cameraCount") {
    editor = (
      <TextCommit
        mode={mode}
        busy={busy}
        invalid={invalid}
        inputMode="numeric"
        placeholder={lead.kind === "rozbudowa" ? "łącznie po rozbudowie" : "liczba kamer"}
        validate={(v) => (/^\d{1,5}$/.test(v) ? null : "Liczba całkowita")}
        onCommit={(v) => void commit(v ? { kind: "lead", data: { cameraCount: Number(v) } } : null)}
      />
    );
  } else if (key === "contractMonths") {
    editor = (
      <MonthsCommit mode={mode} invalid={invalid} busy={busy} onCommit={(n) => void commit(n ? { kind: "lead", data: { contractMonths: n } } : null)} />
    );
  } else if (where === "szansa" && item.field) {
    const field = item.field as keyof LeadInput;
    editor = (
      <TextCommit
        mode={mode}
        busy={busy}
        invalid={invalid}
        onCommit={(v) => void commit(v ? { kind: "lead", data: { [field]: v } as Partial<LeadInput> } : null)}
      />
    );
  } else {
    editor = (
      <Button type="button" variant="outline" className={FIELD_H} onClick={() => onAction?.("edit")}>
        Uzupełnij w edycji szansy
      </Button>
    );
  }

  return (
    <div className={cn("min-w-0 space-y-1", ring && "rounded-md")} data-testid={`readiness-field-${key}`} data-invalid={invalid ? "1" : undefined}>
      {editor}
      {busy && mode === "instant" && (
        <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> Zapisuję…
        </p>
      )}
      {saved && !error && mode === "instant" && !busy && (
        <p className="flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400">
          <Check className="h-3 w-3" /> Zapisane
        </p>
      )}
      {error && (
        <p className="text-[11px] text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Mini-edytory
// ---------------------------------------------------------------------------

function TextCommit({
  mode,
  busy,
  invalid,
  type = "text",
  inputMode,
  autoComplete,
  placeholder,
  hint,
  suggestions,
  validate,
  onCommit,
}: {
  mode: "instant" | "draft";
  busy: boolean;
  invalid?: boolean;
  type?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  autoComplete?: string;
  placeholder?: string;
  hint?: string;
  suggestions?: string[];
  validate?: (v: string) => string | null;
  onCommit: (v: string | null) => void;
}) {
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const check = (v: string): boolean => {
    const t = v.trim();
    const p = t && validate ? validate(t) : null;
    setProblem(p);
    return !p;
  };
  const change = (v: string) => {
    setValue(v);
    if (mode === "draft") {
      const t = v.trim();
      const ok = !t || !validate || !validate(t);
      onCommit(t && ok ? t : null);
      if (problem) check(v);
    }
  };
  const save = () => {
    const t = value.trim();
    if (!t || !check(t)) return;
    onCommit(t);
  };
  return (
    <div className="space-y-1">
      <div className="flex gap-1.5">
        <Input
          type={type}
          inputMode={inputMode}
          autoComplete={autoComplete}
          placeholder={placeholder}
          value={value}
          className={cn(FIELD_H, "min-w-0 flex-1", (invalid || problem) && "border-destructive ring-1 ring-destructive/40")}
          onChange={(e) => change(e.target.value)}
          onBlur={() => value.trim() && check(value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && mode === "instant") {
              e.preventDefault();
              save();
            }
          }}
        />
        {mode === "instant" && (
          <Button
            type="button"
            size="icon"
            className="h-11 w-11 shrink-0 md:h-9 md:w-9"
            disabled={busy || !value.trim()}
            onClick={save}
            aria-label="Zapisz"
            data-testid="readiness-save"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          </Button>
        )}
      </div>
      {suggestions && suggestions.length > 0 && !value && (
        <div className="flex flex-wrap gap-1">
          {suggestions.slice(0, 3).map((s) => (
            <button
              key={s}
              type="button"
              className="inline-flex min-h-[36px] max-w-full items-center truncate rounded-full border px-2.5 text-xs hover:bg-muted"
              onClick={() => {
                setValue(s);
                if (mode === "draft") onCommit(s);
                else onCommit(s);
              }}
            >
              {s}
            </button>
          ))}
        </div>
      )}
      {problem ? (
        <p className="text-[11px] text-destructive">{problem}</p>
      ) : hint ? (
        <p className="text-[11px] text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

function ChoicePick({
  options,
  mode,
  invalid,
  inline,
  testId,
  onPick,
}: {
  options: { value: string; label: string }[];
  mode: "instant" | "draft";
  invalid?: boolean;
  inline?: boolean;
  testId?: string;
  onPick: (v: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <div className={cn("flex flex-wrap gap-1.5", inline && "flex-nowrap")} data-testid={testId}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={picked === o.value}
          onClick={() => {
            setPicked(o.value);
            onPick(o.value);
          }}
          className={cn(
            "inline-flex min-h-[44px] items-center justify-center rounded-md border px-3 text-sm md:min-h-[36px]",
            inline && "flex-1",
            picked === o.value ? "border-primary bg-primary/10 font-medium text-primary" : "hover:bg-muted",
            invalid && picked == null && "border-destructive/60"
          )}
        >
          {o.label}
          {mode === "instant" && picked === o.value && <Check className="ml-1 h-3.5 w-3.5" />}
        </button>
      ))}
    </div>
  );
}

function ServicesPick({ lead, mode, onChange }: { lead: LeadDetail; mode: "instant" | "draft"; onChange: (list: LeadDetail["services"]) => void }) {
  const [list, setList] = useState<LeadDetail["services"]>(lead.services ?? []);
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="readiness-services">
      {LEAD_SERVICES.map((s) => {
        const meta = LEAD_SERVICE_META[s];
        const on = list.includes(s);
        const Icon = meta.icon;
        return (
          <button
            key={s}
            type="button"
            aria-pressed={on}
            onClick={() => {
              const next = on ? list.filter((x) => x !== s) : [...list, s];
              setList(next);
              onChange(next);
            }}
            className={cn(
              pillClass(on ? meta.tone : "muted"),
              "min-h-[44px] cursor-pointer px-3 md:min-h-[32px]",
              !on && "opacity-80"
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {meta.label}
          </button>
        );
      })}
      {mode === "instant" && <span className="sr-only">Zapis po kliknięciu usługi</span>}
    </div>
  );
}

function DateCommit({
  mode,
  invalid,
  busy,
  onCommit,
}: {
  mode: "instant" | "draft";
  invalid?: boolean;
  busy: boolean;
  onCommit: (v: string | null) => void;
}) {
  const [value, setValue] = useState("");
  const quick = firstOfNextMonth();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input
        type="date"
        value={value}
        className={cn(FIELD_H, "w-auto min-w-[10rem]", invalid && !value && "border-destructive ring-1 ring-destructive/40")}
        onChange={(e) => {
          setValue(e.target.value);
          if (mode === "draft" || e.target.value) onCommit(e.target.value || null);
        }}
        disabled={busy}
      />
      {!value && (
        <button
          type="button"
          className="inline-flex min-h-[44px] items-center rounded-full border px-3 text-xs hover:bg-muted md:min-h-[32px]"
          onClick={() => {
            setValue(quick);
            onCommit(quick);
          }}
        >
          od {formatDate(quick)}
        </button>
      )}
    </div>
  );
}

function MonthsCommit({
  mode,
  invalid,
  busy,
  onCommit,
}: {
  mode: "instant" | "draft";
  invalid?: boolean;
  busy: boolean;
  onCommit: (n: number | null) => void;
}) {
  const [value, setValue] = useState("");
  const pick = (n: number) => {
    setValue(String(n));
    onCommit(n);
  };
  const parsed = /^\d{1,3}$/.test(value.trim()) ? Number(value.trim()) : null;
  const valid = parsed != null && parsed >= 1 && parsed <= 240;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {[12, 24, 36].map((n) => (
        <button
          key={n}
          type="button"
          aria-pressed={value === String(n)}
          onClick={() => pick(n)}
          className={cn(
            "inline-flex min-h-[44px] items-center rounded-md border px-3 text-sm md:min-h-[36px]",
            value === String(n) ? "border-primary bg-primary/10 font-medium text-primary" : "hover:bg-muted"
          )}
        >
          {n} mies.
        </button>
      ))}
      <Input
        inputMode="numeric"
        placeholder="inna"
        value={[12, 24, 36].map(String).includes(value) ? "" : value}
        className={cn(FIELD_H, "w-20", invalid && !value && "border-destructive ring-1 ring-destructive/40")}
        onChange={(e) => {
          setValue(e.target.value);
          if (mode === "draft") {
            const t = e.target.value.trim();
            const n = /^\d{1,3}$/.test(t) ? Number(t) : null;
            onCommit(n != null && n >= 1 && n <= 240 ? n : null);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && mode === "instant" && valid) onCommit(parsed);
        }}
      />
      {mode === "instant" && value && ![12, 24, 36].map(String).includes(value) && (
        <Button type="button" size="icon" className="h-11 w-11 md:h-9 md:w-9" disabled={busy || !valid} onClick={() => valid && onCommit(parsed)} aria-label="Zapisz">
          <Check className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}

function NewContactEditor({
  mode,
  invalid,
  busy,
  initialPhone = "",
  initialEmail = "",
  onCommit,
}: {
  mode: "instant" | "draft";
  invalid?: boolean;
  busy: boolean;
  /** Telefon/e-mail wpisane już w szansie — nie każemy ich wpisywać drugi raz (QA D3). */
  initialPhone?: string;
  initialEmail?: string;
  onCommit: (p: FieldPatch | null) => void;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState(initialPhone);
  const [email, setEmail] = useState(initialEmail);
  const build = (n = name, p = phone, e = email): FieldPatch | null => {
    if (!n.trim()) return null;
    return {
      kind: "newContact",
      data: { ...splitName(n), phone: p.trim() || null, email: EMAIL_RE.test(e.trim()) ? e.trim() : null },
    };
  };
  const upd = (n: string, p: string, e: string) => {
    setName(n);
    setPhone(p);
    setEmail(e);
    if (mode === "draft") onCommit(build(n, p, e));
  };
  const bad = invalid ? "border-destructive ring-1 ring-destructive/40" : "";
  return (
    <div className="grid gap-1.5 sm:grid-cols-3" data-testid="readiness-new-contact">
      <Input
        placeholder="Imię (i nazwisko)"
        autoComplete="name"
        value={name}
        className={cn(FIELD_H, !name.trim() && bad)}
        onChange={(e) => upd(e.target.value, phone, email)}
      />
      <Input
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="Telefon"
        value={phone}
        className={cn(FIELD_H, !phone.trim() && bad)}
        onChange={(e) => upd(name, e.target.value, email)}
      />
      <Input
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="E-mail"
        value={email}
        className={cn(FIELD_H, !email.trim() && bad)}
        onChange={(e) => upd(name, phone, e.target.value)}
      />
      {mode === "instant" && (
        <Button
          type="button"
          className={cn(FIELD_H, "sm:col-span-3")}
          disabled={busy || !name.trim()}
          onClick={() => onCommit(build())}
          data-testid="readiness-new-contact-save"
        >
          {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <UserCheck className="mr-1.5 h-4 w-4" />}
          Zapisz osobę kontaktową
        </Button>
      )}
      <p className="text-[11px] text-muted-foreground sm:col-span-3">
        Teraz wystarczy imię („Pan Marek”) i telefon albo e-mail. Do zlecenia potrzebne będą oba — e-mail dopiszesz później.
      </p>
    </div>
  );
}

function ContactFromContractor({ lead, label, onDone }: { lead: LeadDetail; label: string; onDone: (l: Lead | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  return (
    <div className="space-y-1">
      <Button
        type="button"
        variant={done ? "outline" : "default"}
        className="h-auto min-h-[44px] w-full justify-start whitespace-normal text-left md:min-h-[36px] md:w-auto"
        disabled={busy || done}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const res = await leadsApi.contactFromContractor(lead.id);
            setDone(true);
            // [zm. R3] Klient spoza portfela — osoba tylko przy szansie.
            if (res.data?.savedOn === "lead") emitSalesNotice(SAVED_ON_LEAD_CONTACT);
            onDone(res.data?.lead ?? null);
          } catch (e) {
            setError(e instanceof Error ? e.message : "Nie udało się zapisać osoby z kartoteki.");
          } finally {
            setBusy(false);
          }
        }}
        data-testid="readiness-contact-from-contractor"
      >
        {busy ? <Loader2 className="mr-1.5 h-4 w-4 shrink-0 animate-spin" /> : done ? <Check className="mr-1.5 h-4 w-4 shrink-0" /> : <UserCheck className="mr-1.5 h-4 w-4 shrink-0" />}
        {done ? "Zapisano osobę z kartoteki" : label}
      </Button>
      {error && <p className="text-[11px] text-destructive">{error}</p>}
    </div>
  );
}

function ObjectPick({
  lead,
  invalid,
  mode,
  onPick,
}: {
  lead: LeadDetail;
  invalid?: boolean;
  mode: "instant" | "draft";
  onPick: (id: number) => void;
}) {
  const [options, setOptions] = useState<LeadObjectOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const contractorId = lead.contractorId;
  useEffect(() => {
    if (contractorId == null) return;
    let cancelled = false;
    leadsApi
      .objectOptions({ contractorId, nip: lead.prospectNip, excludeLeadId: lead.id })
      .then((res) => !cancelled && setOptions(res.data ?? []))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Nie udało się pobrać obiektów klienta."));
    return () => {
      cancelled = true;
    };
  }, [contractorId, lead.id, lead.prospectNip]);
  if (contractorId == null) {
    return <p className="text-xs text-muted-foreground">Szansa nie ma klienta z kartoteki — rozbudowa i odnowienie dotyczą istniejącego obiektu.</p>;
  }
  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (!options) {
    return (
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" /> Wczytuję obiekty klienta…
      </p>
    );
  }
  if (options.length === 0) return <p className="text-xs text-muted-foreground">Klient nie ma obiektów w kartotece.</p>;
  return (
    <div className="space-y-1" data-testid="readiness-object-pick">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => {
            setPicked(o.id);
            onPick(o.id);
          }}
          aria-pressed={picked === o.id}
          className={cn(
            "flex min-h-[44px] w-full items-start gap-2 rounded-md border px-3 py-2 text-left text-sm",
            picked === o.id ? "border-primary bg-primary/5" : "hover:bg-muted",
            invalid && picked == null && "border-destructive/60"
          )}
        >
          <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{o.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {[joinAddress(o.address, o.city), o.services.map(serviceLabel).join(", ")].filter(Boolean).join(" · ")}
            </span>
          </span>
          {mode === "instant" && picked === o.id && <Check className="h-4 w-4 text-primary" />}
        </button>
      ))}
    </div>
  );
}

function SiteContactPick({
  lead,
  mode,
  invalid,
  busy,
  onPick,
  onNew,
}: {
  lead: LeadDetail;
  mode: "instant" | "draft";
  invalid?: boolean;
  busy: boolean;
  onPick: (id: number) => void;
  onNew: (p: FieldPatch | null) => void;
}) {
  const [picked, setPicked] = useState<number | null>(lead.siteContactId ?? null);
  const [adding, setAdding] = useState(false);
  const withPhone = lead.contacts.filter((c) => c.active !== false && c.phone);
  return (
    <div className="space-y-1.5">
      {withPhone.map((c) => {
        const name = c.fullName || `${c.firstName} ${c.lastName}`.trim();
        return (
          <button
            key={c.id}
            type="button"
            aria-pressed={picked === c.id}
            onClick={() => {
              setPicked(c.id);
              setAdding(false);
              onPick(c.id);
            }}
            className={cn(
              "flex min-h-[44px] w-full items-center justify-between gap-2 rounded-md border px-3 text-left text-sm md:min-h-[36px]",
              picked === c.id ? "border-primary bg-primary/5 font-medium" : "hover:bg-muted",
              invalid && picked == null && "border-destructive/60"
            )}
          >
            <span className="min-w-0 truncate">
              {name}
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">{c.phone}</span>
            </span>
            {picked === c.id && <Check className="h-4 w-4 shrink-0 text-primary" />}
          </button>
        );
      })}
      {adding || withPhone.length === 0 ? (
        <NewContactEditor mode={mode} invalid={invalid} busy={busy} onCommit={onNew} />
      ) : (
        <button type="button" className="min-h-[44px] text-xs text-primary hover:underline md:min-h-0" onClick={() => setAdding(true)}>
          + Inna osoba na obiekcie
        </button>
      )}
    </div>
  );
}

function AddressEditor({
  initialCity,
  linked,
  mode,
  invalid,
  busy,
  onCommit,
}: {
  initialCity: string;
  linked: { address: string; city: string } | null;
  mode: "instant" | "draft";
  invalid?: boolean;
  busy: boolean;
  onCommit: (address: string | null, city: string | null) => void;
}) {
  const [address, setAddress] = useState("");
  const [city, setCity] = useState(initialCity);
  /** Handlowiec wpisał coś sam — pinezka już tego nie nadpisze. */
  const [typed, setTyped] = useState(false);
  const [fromPin, setFromPin] = useState(false);
  const upd = (a: string, c: string) => {
    setAddress(a);
    setCity(c);
    if (mode === "draft") onCommit(a.trim() || null, c.trim() || null);
  };
  // Pinezka z tego samego arkusza → adres i miasto same (QA W2).
  const linkedAddr = linked?.address ?? "";
  const linkedCity = linked?.city ?? "";
  useEffect(() => {
    if (typed || !linkedAddr) return;
    setFromPin(true);
    upd(linkedAddr, linkedCity || city);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedAddr, linkedCity, typed]);
  return (
    <div className="space-y-1">
    <div className="flex flex-wrap gap-1.5">
      <Input
        placeholder="Ulica i numer"
        autoComplete="street-address"
        value={address}
        className={cn(FIELD_H, "min-w-[10rem] flex-[2]", invalid && !address.trim() && "border-destructive ring-1 ring-destructive/40")}
        onChange={(e) => {
          setTyped(true);
          setFromPin(false);
          upd(e.target.value, city);
        }}
      />
      <Input
        placeholder="Miasto"
        autoComplete="address-level2"
        value={city}
        className={cn(FIELD_H, "min-w-[7rem] flex-1")}
        onChange={(e) => {
          setTyped(true);
          setFromPin(false);
          upd(address, e.target.value);
        }}
      />
      {mode === "instant" && (
        <Button type="button" size="icon" className="h-11 w-11 md:h-9 md:w-9" disabled={busy || !address.trim()} onClick={() => onCommit(address.trim(), city.trim() || null)} aria-label="Zapisz adres">
          <Check className="h-4 w-4" />
        </Button>
      )}
    </div>
    {fromPin && address && (
      <p className="text-[11px] text-muted-foreground" data-testid="readiness-address-from-pin">
        Adres z pinezki — popraw, jeśli trzeba.
      </p>
    )}
    </div>
  );
}

/**
 * Pinezka: wklejenie linku Google Maps albo wskazanie na mapie (dialog z
 * `LocationPicker`). Adres z geokodera wpada przy okazji, jeśli go brakuje —
 * jedno tapnięcie zamiast dwóch pól.
 */
function PinEditor({
  lead,
  where,
  mode,
  invalid,
  busy,
  onCommit,
}: {
  lead: LeadDetail;
  where: ReadinessItem["where"];
  mode: "instant" | "draft";
  invalid?: boolean;
  busy: boolean;
  onCommit: (p: FieldPatch | null) => void;
}) {
  const [url, setUrl] = useState("");
  const [geo, setGeo] = useState<{ address: string; city: string } | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapUrl, setMapUrl] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  /** Współrzędne z rozwiniętego krótkiego linku (goo.gl) — sam tekst ich nie ma. */
  const resolved = useRef<{ url: string; lat: number; lng: number } | null>(null);
  const linkSeq = useRef(0);
  const linkTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (linkTimer.current) window.clearTimeout(linkTimer.current);
  }, []);
  const existingAddress = where === "obiekt" ? lead.object?.address : lead.address;
  const existingCity = where === "obiekt" ? lead.object?.city : lead.city;

  const build = (u: string, g: { address: string; city: string } | null): FieldPatch | null => {
    const t = u.trim();
    if (!t) return null;
    const c = parseCoords(t) ?? (resolved.current?.url === t ? resolved.current : null);
    const extra: { address?: string; city?: string } = {};
    if (g?.address && !existingAddress) extra.address = g.address;
    if (g?.city && !existingCity) extra.city = g.city;
    const data = { mapsUrl: t, lat: c?.lat ?? null, lng: c?.lng ?? null, ...extra };
    return where === "obiekt" ? { kind: "object", data } : { kind: "lead", data };
  };

  const setAndMaybeCommit = (u: string, g: { address: string; city: string } | null) => {
    setUrl(u);
    setGeo(g);
    if (mode === "draft") onCommit(build(u, g));
  };

  /*
   * Wklejony link / współrzędne → pinezka ORAZ adres z geokodera, tak samo jak
   * kliknięcie w mapę (QA D2: link ustawiał samą pinezkę i adres trzeba było
   * przepisywać). Krótkie linki rozwija serwer (`resolveMapsLink`).
   */
  const onLinkChange = (u: string) => {
    setLinkError(null);
    setAndMaybeCommit(u, null);
    if (linkTimer.current) window.clearTimeout(linkTimer.current);
    const t = u.trim();
    if (!t || !isDirectInput(t)) return;
    const my = ++linkSeq.current;
    linkTimer.current = window.setTimeout(async () => {
      setLinkBusy(true);
      try {
        const hit = await resolveMapsLink(t);
        if (my !== linkSeq.current) return;
        resolved.current = { url: t, lat: hit.lat, lng: hit.lng };
        const g = await reverseGeocode(hit.lat, hit.lng);
        if (my !== linkSeq.current) return;
        setAndMaybeCommit(t, g && (g.street || g.city) ? { address: g.street || g.display, city: g.city } : null);
      } catch (e) {
        if (my === linkSeq.current) setLinkError(e instanceof Error ? e.message : "Nie udało się odczytać pinezki z tego linku.");
      } finally {
        if (my === linkSeq.current) setLinkBusy(false);
      }
    }, 400);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex gap-1.5">
        <Button type="button" variant="outline" className={cn(FIELD_H, "shrink-0", invalid && !url && "border-destructive")} onClick={() => setMapOpen(true)} data-testid="readiness-pin-map">
          <MapPin className="mr-1.5 h-4 w-4" /> Wskaż na mapie
        </Button>
        <Input
          inputMode="url"
          placeholder="albo wklej link z Google Maps"
          value={url}
          className={cn(FIELD_H, "min-w-0 flex-1")}
          onChange={(e) => onLinkChange(e.target.value)}
        />
        {mode === "instant" && (
          <Button type="button" size="icon" className="h-11 w-11 shrink-0 md:h-9 md:w-9" disabled={busy || !url.trim()} onClick={() => onCommit(build(url, geo))} aria-label="Zapisz pinezkę">
            <Check className="h-4 w-4" />
          </Button>
        )}
      </div>
      {linkBusy && (
        <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> Odczytuję pinezkę i adres…
        </p>
      )}
      {linkError && <p className="text-[11px] text-destructive">{linkError}</p>}
      {geo?.address && (
        <p className="text-[11px] text-muted-foreground" data-testid="readiness-pin-address">
          {joinAddress(geo.address, geo.city)}
          {!existingAddress ? " — adres zapisze się razem z pinezką" : ""}
        </p>
      )}
      <Dialog open={mapOpen} onOpenChange={setMapOpen}>
        <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-full max-w-none flex-col gap-3 rounded-none p-4 sm:h-auto sm:max-h-[92vh] sm:max-w-2xl sm:rounded-lg">
          <DialogHeader className="text-left">
            <DialogTitle>Pinezka obiektu</DialogTitle>
            <DialogDescription>Kliknij w mapę albo wyszukaj adres — adres uzupełni się sam.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <LocationPicker
              value={mapUrl}
              onChange={setMapUrl}
              initialAddress={[existingAddress, existingCity].filter(Boolean).join(", ") || undefined}
              onAddress={(address, city) => setGeo({ address, city })}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" className={FIELD_H} onClick={() => setMapOpen(false)}>
              Anuluj
            </Button>
            <Button
              className={FIELD_H}
              disabled={!mapUrl}
              onClick={() => {
                setMapOpen(false);
                setAndMaybeCommit(mapUrl, geo);
                if (mode === "instant") onCommit(build(mapUrl, geo));
              }}
              data-testid="readiness-pin-confirm"
            >
              <Check className="mr-1.5 h-4 w-4" /> Użyj tej pinezki
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
