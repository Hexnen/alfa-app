/**
 * PRAWA KOLUMNA KARTY SZANSY (Paczka A, docs/KARTA-SZANSY-KONTRAKT.md).
 *
 * Bloki faktów w kolejności i z rozwinięciem zależnym od etapu (budżet miejsca
 * w docs/KARTA-SZANSY-MAKIETA.md §2): przed wyceną kontakt → ustalenia → obiekt
 * i zakres → projekt → oferty; od oferty: oferty → zakres → projekt → kontakt;
 * po wygranej na górze zlecenie. „Klient” i „Szczegóły szansy” są zwinięte.
 *
 * Na telefonie te same bloki dzielą się na dwie zakładki (`group`):
 * „Klient i obiekt” oraz „Oferty i projekt”.
 *
 * Miejsca na przyszłe paczki:
 * — „Klient” = `LeadClientCard` (Paczka C: status NIP-u w wykazie VAT, „Uzupełnij z NIP-u”);
 * — `OffersBlock` = jedna lista ofert z CRM i z V-Tools (Paczka D, `LeadExternalOffer.tsx`).
 */
import { LeadAttachmentsSection } from "./LeadAttachments";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronRight, ExternalLink, FilePlus2, Loader2, Mail, MapPin, Pencil, Phone, Plus, Star, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { tip } from "@/components/ui/tooltip";
import { MdPreview } from "@/components/offers/TextEditor";
import { OFFER_STATUS_META, offerStatusLabel } from "@/components/offers/offersShared";
import { LeadProjectSection } from "@/components/sales/LeadProjectSection";
import { LeadClientCard } from "@/components/sales/LeadClientCard";
import { LeadOfferCard } from "@/components/sales/LeadExternalOffer";
import { useLeadExternalOfferRows } from "@/components/sales/useLeadExternalOfferRows";
import { contactsApi, leadProjectsApi, leadsApi, type Contact, type LeadDetail, type LeadStage, type OfferListRow } from "@/lib/api";
import { camerasCount, fmtRelative, fmtTimestamp, pillClass, pluralPl } from "@/lib/calendar-labels";
import {
  LEAD_SERVICE_META,
  LEAD_STAGE_WEIGHT,
  isClosedStage,
  leadSourceLabel,
  weightedValue,
} from "@/lib/sales-labels";
import { LEAD_KIND_LABELS, serviceLabel } from "@/lib/serviceRegistry";
import { cn, formatDate, installationTypeLabels, joinAddress } from "@/lib/utils";
import { fmtZl } from "@/components/sales/LeadHeader";

export type SideKey = "contact" | "client" | "notes" | "object" | "project" | "offers" | "order" | "details";
export type SideGroup = "all" | "client" | "offers";

/** Kolejność bloków i czy są domyślnie rozwinięte — per etap. */
const LAYOUT: Record<LeadStage, [SideKey, boolean][]> = {
  nowy: [["contact", true], ["client", true], ["notes", true], ["object", true], ["offers", false], ["project", false], ["details", false]],
  kontakt: [["contact", true], ["notes", true], ["object", true], ["client", false], ["project", false], ["offers", false], ["details", false]],
  // Układ v2: na wizji najpierw obiekt i projekt (z nich powstaje wycena); oferty — pierwszy krok w „Teraz”.
  wizja: [["object", true], ["project", true], ["notes", true], ["contact", true], ["offers", false], ["client", false], ["details", false]],
  oferta: [["offers", true], ["object", true], ["project", true], ["contact", true], ["notes", true], ["client", false], ["details", false]],
  negocjacje: [["offers", true], ["object", true], ["project", true], ["contact", true], ["notes", false], ["client", false], ["details", false]],
  wygrany: [["order", true], ["offers", true], ["object", true], ["contact", true], ["project", false], ["notes", false], ["client", false], ["details", false]],
  przegrany: [["offers", true], ["contact", true], ["notes", true], ["object", false], ["project", false], ["client", false], ["details", false]],
};

const GROUP_OF: Record<SideKey, Exclude<SideGroup, "all">> = {
  contact: "client",
  client: "client",
  notes: "client",
  object: "client",
  details: "client",
  order: "offers",
  offers: "offers",
  project: "offers",
};

// --- klocek bloku ------------------------------------------------------------

/** Blok obszaru roboczego: jedna ramka, cichy wersalikowy tytuł, opcjonalnie zwijany. */
function SideBlock({
  id,
  title,
  action,
  summary,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  summary?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="break-inside-avoid rounded-lg border bg-card text-card-foreground" aria-labelledby={`${id}-h`} data-testid={`lead-side-${id}`}>
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          id={`${id}-h`}
          aria-expanded={open}
          onClick={onToggle}
          className="-mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left max-md:min-h-[44px] hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{title}</span>
          {!open && summary && <span className="min-w-0 truncate text-xs text-muted-foreground/90">— {summary}</span>}
          <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground">
            {!open && <span className="hidden sm:inline">pokaż</span>}
            {open ? <ChevronDown className="h-4 w-4" aria-label="zwiń" /> : <ChevronRight className="h-4 w-4" />}
          </span>
        </button>
        {open && action}
      </div>
      {open && <div className="px-4 pb-4">{children}</div>}
    </section>
  );
}

/** Mały link-przycisk w nagłówku bloku („+ Dodaj”, „Edytuj”, „Mapa”). */
function BlockAction({ children, ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground max-md:min-h-[44px]",
        props.className
      )}
    >
      {children}
    </button>
  );
}

function Dl({ rows, testId }: { rows: [string, ReactNode][]; testId?: string }) {
  if (rows.length === 0) return null;
  return (
    <dl className="space-y-1 text-sm" data-testid={testId}>
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-muted-foreground">{k}</dt>
          <dd className="min-w-0 truncate text-right tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// --- główny komponent ----------------------------------------------------------

export function LeadSideSections({
  lead,
  editable,
  group = "all",
  canSeeObjects,
  canSeeOrders,
  canSeeContractors,
  onChanged,
  onNewOffer,
  onAddExternal,
  onOpenOffer,
  onWin,
  onError,
}: {
  lead: LeadDetail;
  editable: boolean;
  group?: SideGroup;
  canSeeObjects: boolean;
  canSeeOrders: boolean;
  canSeeContractors: boolean;
  onChanged: () => Promise<void> | void;
  onNewOffer: () => void;
  /** Paczka D: nowa oferta z V-Tools (okno na stronie). Brak = wyłącznik albo brak uprawnień. */
  onAddExternal?: () => void;
  onOpenOffer: (offerId: number) => void;
  /** Id w konwencji arkusza wygranej: dodatnie = CRM, ujemne = V-Tools. */
  onWin: (offerId: number | null) => void;
  onError: (msg: string) => void;
}) {
  const layout = useMemo(() => {
    // Wygrana bez zlecenia: pusty blok „Zlecenie” nic nie mówi — brak zlecenia widać w faktach,
    // akcji „Dokończ zlecenie” i panelu „Teraz”. Zostaje tylko przy odnowieniu (z wyjaśnieniem).
    const base = LAYOUT[lead.stage].filter(([k]) => k !== "order" || lead.orders.length > 0 || lead.kind === "odnowienie");
    // Zlecenie poza wygraną (rzadkie — np. szansa cofnięta po wygranej): na koniec, rozwinięte.
    if (lead.stage !== "wygrany" && lead.orders.length > 0) base.push(["order", true]);
    return base.filter(([k]) => group === "all" || GROUP_OF[k] === group);
  }, [lead.stage, lead.orders.length, lead.kind, group]);

  // Stan zwinięcia trzyma komponent; zmiana etapu wraca do domyślnych dla nowego etapu.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [openStage, setOpenStage] = useState(lead.stage);
  if (openStage !== lead.stage) {
    setOpenStage(lead.stage);
    setOpen({});
  }
  // Przegrana: karta do odczytu — bez tworzenia oferty i projektu (decyzja 6).
  const lost = lead.stage === "przegrany";
  const closed = isClosedStage(lead.stage);
  const projectSummary = useProjectSummary(lead, layout.some(([k]) => k === "project"));

  // Paczka C (szlif): na zamkniętej szansie pusty blok („Brak osób”, „Oferty nie było”) nie zajmuje
  // miejsca rozwinięty — zostaje zwinięty z podsumowaniem „brak”.
  const empty = (k: SideKey): boolean => {
    if (k === "contact") return lead.contacts.length === 0 && !lead.prospectPhone && !lead.prospectEmail;
    if (k === "notes") return !lead.notes?.trim();
    if (k === "offers") return lead.offers.length === 0 && (lead.externalOffers ?? []).length === 0;
    return false;
  };
  const defOpen = (k: SideKey, def: boolean) => def && !(closed && empty(k));
  const isOpen = (k: SideKey, def: boolean) => open[k] ?? defOpen(k, def);
  const toggle = (k: SideKey, def: boolean) => setOpen((o) => ({ ...o, [k]: !(o[k] ?? defOpen(k, def)) }));

  const render = (k: SideKey, def: boolean, wideBlock = false): ReactNode => {
    const common = { open: isOpen(k, def), onToggle: () => toggle(k, def) };
    switch (k) {
      case "contact":
        return <ContactBlock key={k} lead={lead} editable={editable} onChanged={onChanged} {...common} />;
      case "client":
        return <LeadClientCard key={k} lead={lead} canEdit={editable} onChanged={onChanged} canSeeContractors={canSeeContractors} {...common} />;
      case "notes":
        return <NotesBlock key={k} lead={lead} editable={editable} onChanged={onChanged} onError={onError} {...common} />;
      case "object":
        return <ObjectBlock key={k} lead={lead} canSeeObjects={canSeeObjects} {...common} />;
      case "project":
        return (
          <SideBlock key={k} id="project" title="Projekt CCTV" summary={lost ? "szansa przegrana" : projectSummary} {...common}>
            <LeadProjectSection lead={lead} editable={editable && !lost} onLeadChanged={() => void onChanged()} compact />
          </SideBlock>
        );
      case "offers":
        return (
          <OffersBlock
            key={k}
            lead={lead}
            editable={editable && !lost}
            closed={closed}
            onChanged={onChanged}
            onNewOffer={onNewOffer}
            onAddExternal={onAddExternal}
            onOpenOffer={onOpenOffer}
            onWin={onWin}
            wide={wideBlock}
            {...common}
          />
        );
      case "order":
        return <OrderBlock key={k} lead={lead} canSeeOrders={canSeeOrders} {...common} />;
      case "details":
        return <DetailsBlock key={k} lead={lead} {...common} />;
    }
  };

  if (group !== "all") return <div className="space-y-3">{layout.map(([k, def]) => render(k, def))}</div>;

  /*
   * UKŁAD v2 (PC/tablet): obszar roboczy pod panelem „Teraz”, bez jednej wysokiej kolumny.
   * — Oferta/Negocjacje: Oferty na całą szerokość (karty wariantów obok siebie — porównanie kwot).
   * — Bloki domyślnie rozwinięte: kolumny gazetowe (CSS columns: 2 od md, 3 od xl) — przeglądarka
   *   sama wyrównuje wysokość kolumn, kolejność czytania = kolejność ważności dla etapu.
   * — Bloki domyślnie zwinięte (puste / nieistotne na tym etapie): jednowierszowe paski na końcu
   *   tego samego przepływu kolumn (kolejność liczona z DOMYŚLNEGO rozwinięcia).
   */
  const wideKey: SideKey | null = (lead.stage === "oferta" || lead.stage === "negocjacje") && !empty("offers") ? "offers" : null;
  const wide = layout.filter(([k]) => k === wideKey);
  const rest = layout.filter(([k]) => k !== wideKey);
  // Zwinięte (jednowierszowe) idą na koniec tego samego przepływu kolumn — dopełniają krótsze kolumny.
  const cols = [...rest.filter(([k, def]) => defOpen(k, def)), ...rest.filter(([k, def]) => !defOpen(k, def))];
  return (
    <div className="space-y-3" data-testid="lead-work">
      {wide.map(([k, def]) => render(k, def, true))}
      {cols.length > 0 && (
        <div className="gap-3 md:columns-2 xl:columns-3 [&>*]:mb-3 [&>*]:break-inside-avoid" data-testid="lead-work-columns">
          {cols.map(([k, def]) => render(k, def))}
        </div>
      )}
    </div>
  );
}

type BlockState = { open: boolean; onToggle: () => void };

// --- Osoba kontaktowa -------------------------------------------------------------

function ContactBlock({
  lead,
  editable,
  onChanged,
  ...st
}: { lead: LeadDetail; editable: boolean; onChanged: () => Promise<void> | void } & BlockState) {
  const [formOpen, setFormOpen] = useState(false);
  const contacts = useMemo(
    () => [...lead.contacts].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)),
    [lead.contacts]
  );
  const primary = contacts[0];
  const phones = new Set(contacts.map((c) => c.phone).filter(Boolean));
  const emails = new Set(contacts.map((c) => c.email).filter(Boolean));
  // Telefon/e-mail prospektu — tylko gdy nie powtarza tego, co już jest przy osobach (U6).
  const prospectPhone = lead.prospectPhone && !phones.has(lead.prospectPhone) ? lead.prospectPhone : null;
  const prospectEmail = lead.prospectEmail && !emails.has(lead.prospectEmail) ? lead.prospectEmail : null;
  const summary = primary
    ? `${primary.fullName || `${primary.firstName} ${primary.lastName}`.trim()}${contacts.length > 1 ? ` +${contacts.length - 1}` : ""}`
    : "nie dodano osoby";
  return (
    <SideBlock
      id="contact"
      title={contacts.length > 1 ? `Osoby kontaktowe (${contacts.length})` : "Osoba kontaktowa"}
      summary={summary}
      action={
        editable ? (
          <BlockAction onClick={() => setFormOpen((o) => !o)} data-testid="lead-contact-add">
            <Plus className="h-3.5 w-3.5" /> Dodaj osobę
          </BlockAction>
        ) : undefined
      }
      {...st}
    >
      <div className="divide-y">
        {contacts.length === 0 && !formOpen && (
          <div className="space-y-1.5 pb-2" data-testid="lead-contact-empty">
            <p className="text-sm text-muted-foreground">
              Nie ma jeszcze osoby kontaktowej. Dodaj ją, żeby było wiadomo, z kim rozmawiać i do kogo dzwonić.
            </p>
            {editable && (
              <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => setFormOpen(true)} data-testid="lead-contact-empty-add">
                <Plus className="mr-1 h-3.5 w-3.5" /> Dodaj osobę
              </Button>
            )}
          </div>
        )}
        {contacts.map((c) => (
          <ContactRow key={c.id} contact={c} editable={editable} onChanged={onChanged} />
        ))}
        {(prospectPhone || prospectEmail) && (
          <div className="space-y-0.5 py-2.5 text-sm first:pt-0 last:pb-0">
            <p className="text-xs text-muted-foreground">{contacts.length ? "Ogólny kontakt firmy" : "Kontakt z danych firmy"}</p>
            {prospectPhone && (
              <a href={`tel:${prospectPhone}`} className="flex items-center gap-1.5 hover:text-primary max-md:min-h-[44px]">
                <Phone className="h-3.5 w-3.5 text-muted-foreground" /> {prospectPhone}
              </a>
            )}
            {prospectEmail && (
              <a href={`mailto:${prospectEmail}`} className="flex items-center gap-1.5 hover:text-primary max-md:min-h-[44px]">
                <Mail className="h-3.5 w-3.5 text-muted-foreground" /> {prospectEmail}
              </a>
            )}
          </div>
        )}
      </div>
      {formOpen && editable && (
        <div className="mt-3">
          <LeadContactForm
            leadId={lead.id}
            contractorId={lead.contractorId}
            onCancel={() => setFormOpen(false)}
            onSaved={async () => {
              setFormOpen(false);
              await onChanged();
            }}
          />
        </div>
      )}
    </SideBlock>
  );
}

/** Osoba kontaktowa: gwiazdka = główna u kontrahenta, okrągły przycisk dzwonienia. */
function ContactRow({
  contact,
  editable,
  onChanged,
}: {
  contact: Contact;
  editable: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const name = contact.fullName || `${contact.firstName} ${contact.lastName}`.trim();
  const togglePrimary = async () => {
    if (!editable || busy) return;
    setBusy(true);
    try {
      await contactsApi.update(contact.id, { isPrimary: !contact.isPrimary });
      await onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-start justify-between gap-2 py-2.5 text-sm first:pt-0 last:pb-0" data-testid={`lead-contact-${contact.id}`}>
      <div className="min-w-0 space-y-0.5">
        <p className="flex items-center gap-1 font-semibold">
          <span className="truncate">{name}</span>
          {editable ? (
            <button
              type="button"
              onClick={() => void togglePrimary()}
              disabled={busy}
              {...tip(contact.isPrimary ? "Główna osoba kontaktowa" : "Ustaw jako główną")}
              aria-pressed={contact.isPrimary}
              aria-label={contact.isPrimary ? "Główna osoba kontaktowa" : "Ustaw jako główną"}
              className={cn(
                "inline-flex shrink-0 items-center justify-center rounded p-0.5 hover:bg-muted max-md:h-9 max-md:w-9",
                contact.isPrimary ? "text-amber-500" : "text-muted-foreground/50 hover:text-muted-foreground"
              )}
            >
              <Star className={cn("h-3.5 w-3.5", contact.isPrimary && "fill-current")} />
            </button>
          ) : (
            contact.isPrimary && <Star className="h-3.5 w-3.5 shrink-0 fill-current text-amber-500" aria-label="główna" />
          )}
          {!contact.active && <span className="text-xs font-normal text-muted-foreground">(nieaktywny)</span>}
        </p>
        {contact.role && <p className="text-xs text-muted-foreground">{contact.role}</p>}
        {contact.phone && (
          <a href={`tel:${contact.phone}`} className="flex items-center gap-1.5 hover:text-primary max-md:min-h-[36px]">
            <Phone className="h-3.5 w-3.5 text-muted-foreground" /> {contact.phone}
          </a>
        )}
        {contact.email && (
          <a href={`mailto:${contact.email}`} className="flex min-w-0 items-center gap-1.5 hover:text-primary max-md:min-h-[36px]">
            <Mail className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> <span className="truncate">{contact.email}</span>
          </a>
        )}
      </div>
      {contact.phone && (
        <Button asChild variant="outline" size="icon" className="h-10 w-10 shrink-0 rounded-full" aria-label={`Zadzwoń: ${name}`}>
          <a href={`tel:${contact.phone}`}>
            <Phone className="h-4 w-4" />
          </a>
        </Button>
      )}
    </div>
  );
}

/**
 * Mały formularz osoby kontaktowej (przeniesiony 1:1 ze strony karty).
 * Świadomie lokalny — bez kontaktu nie da się zaplanować telefonu ani wypełnić zlecenia.
 */
function LeadContactForm({
  leadId,
  contractorId,
  onCancel,
  onSaved,
}: {
  leadId: number;
  contractorId: number | null;
  onCancel: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [role, setRole] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [isPrimary, setIsPrimary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    // Wystarczy imię ALBO nazwisko („Pan Marek”) — tak samo jak backend (Faza 2).
    if (!lastName.trim() && !firstName.trim()) {
      setError("Podaj imię albo nazwisko.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await contactsApi.create({
        leadId,
        contractorId,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        role: role.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        // Flagę „główny” trzyma kontrahent — przy prospekcie nie ma jej gdzie zapisać.
        isPrimary: contractorId != null ? isPrimary : false,
      });
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać kontaktu.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border border-dashed p-2.5" data-testid="lead-contact-form">
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="lead-contact-first" className="text-xs">
            Imię
          </Label>
          <Input id="lead-contact-first" className="h-10 md:h-8" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="lead-contact-last" className="text-xs">
            Nazwisko
          </Label>
          <Input
            id="lead-contact-last"
            className="h-10 md:h-8"
            data-testid="lead-contact-lastname"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </div>
        <div className="col-span-2 space-y-1">
          <Label htmlFor="lead-contact-role" className="text-xs">
            Rola
          </Label>
          <Input
            id="lead-contact-role"
            className="h-10 md:h-8"
            placeholder="np. zarządca, prezes zarządu"
            value={role}
            onChange={(e) => setRole(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="lead-contact-phone" className="text-xs">
            Telefon
          </Label>
          <Input
            id="lead-contact-phone"
            className="h-10 md:h-8"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="lead-contact-email" className="text-xs">
            E-mail
          </Label>
          <Input
            id="lead-contact-email"
            className="h-10 md:h-8"
            type="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
      </div>
      {contractorId != null && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Checkbox checked={isPrimary} onCheckedChange={(v) => setIsPrimary(v === true)} />
          Główna osoba kontaktowa u kontrahenta
        </label>
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void submit()} disabled={busy} data-testid="lead-contact-save">
          {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
          Zapisz
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          Anuluj
        </Button>
      </div>
    </div>
  );
}

// --- Ustalenia (notatka szansy) ------------------------------------------------------

function NotesBlock({
  lead,
  editable,
  onChanged,
  onError,
  ...st
}: { lead: LeadDetail; editable: boolean; onChanged: () => Promise<void> | void; onError: (m: string) => void } & BlockState) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const notes = lead.notes ?? "";
  const long = notes.length > 280 || notes.split("\n").length > 5;
  const save = async () => {
    if (draft === null) return;
    setBusy(true);
    try {
      await leadsApi.update(lead.id, { notes: draft.trim() || null });
      setDraft(null);
      await onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Nie udało się zapisać notatki.");
    } finally {
      setBusy(false);
    }
  };
  const first = notes.split("\n").find((l) => l.trim())?.replace(/[*_#>-]/g, "").trim();
  const files = lead.notesAttachments ?? [];
  const filesInfo = files.length ? `${files.length} ${files.length === 1 ? "plik" : files.length < 5 ? "pliki" : "plików"}` : null;
  return (
    <SideBlock
      id="notes"
      title="Ustalenia"
      summary={first ? `${first.slice(0, 60)}${filesInfo ? ` · ${filesInfo}` : ""}` : filesInfo ?? "nic nie zapisano"}
      action={
        editable && draft === null ? (
          <BlockAction onClick={() => setDraft(notes)} data-testid="lead-notes-edit">
            <Pencil className="h-3.5 w-3.5" /> {notes ? "Edytuj" : "Dodaj"}
          </BlockAction>
        ) : undefined
      }
      {...st}
    >
      {/* Pliki „Ustaleń” (migracja 0130): wybór, upuszczenie i Ctrl+V — także z fokusem w polu tekstu. */}
      <LeadAttachmentsSection
        leadId={lead.id}
        attachments={files}
        editable={editable}
        onChanged={onChanged}
        testid="lead-notes-files"
        label="Zdjęcia i pliki"
        scopeSuffix="w ustaleniach"
      >
      {draft === null ? (
        notes ? (
          <div>
            <div className={cn("text-sm", !expanded && long && "line-clamp-4")}>
              <MdPreview body={notes} className="text-sm [&_p]:text-sm [&_li]:text-sm" />
            </div>
            {long && (
              <button type="button" className="mt-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => setExpanded((x) => !x)}>
                {expanded ? "Zwiń" : "Pokaż całość"}
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-1.5" data-testid="lead-notes-empty">
            <p className="text-sm text-muted-foreground">
              Zapisz tu stałe ustalenia: czego klient potrzebuje, budżet, kto decyduje. Przyda się przy wycenie i zleceniu.
            </p>
            {editable && (
              <Button size="sm" variant="outline" className="h-10 md:h-8" onClick={() => setDraft("")} data-testid="lead-notes-empty-add">
                <Pencil className="mr-1 h-3.5 w-3.5" /> Dodaj ustalenia
              </Button>
            )}
          </div>
        )
      ) : (
        <div className="space-y-2">
          <Textarea
            rows={6}
            autoFocus
            value={draft}
            data-testid="lead-notes-input"
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ustalenia, potrzeby, konkurencja… (prosty markdown: **pogrubienie**, listy). Zrzut lub plik — Ctrl+V"
          />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void save()} disabled={busy}>
              {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Zapisz
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)} disabled={busy}>
              Anuluj
            </Button>
          </div>
        </div>
      )}
      </LeadAttachmentsSection>
    </SideBlock>
  );
}

// --- Obiekt i zakres -------------------------------------------------------------------

function ObjectBlock({ lead, canSeeObjects, ...st }: { lead: LeadDetail; canSeeObjects: boolean } & BlockState) {
  const o = lead.object ?? null;
  const address = o ? joinAddress(o.address, o.city) : joinAddress(lead.address, lead.city);
  const mapsHref = o
    ? o.mapsUrl ?? (o.lat != null && o.lng != null ? `https://www.google.com/maps?q=${o.lat},${o.lng}` : null)
    : lead.mapsUrl;
  const name = o?.name ?? lead.objectName ?? lead.plannedObjectName ?? null;
  const objectId = o?.id ?? lead.objectId;
  const kind = o?.objectKind ?? lead.objectKind;
  // K10: bez nazwy nagłówek już mówi „Nowy obiekt” — podpis tego nie powtarza.
  const sub = [kind, address, objectId ? "z kartoteki" : name ? "nowy obiekt" : null].filter(Boolean).join(" · ");

  // Ustalenia szansy pod zlecenie (Faza 2) — tylko wpisane; braki pokazuje panel „Teraz”.
  const plan: [string, ReactNode][] = [];
  // Rodzaj szansy (≠ nowy obiekt) pokazuje pigułka w nagłówku — tu go nie dublujemy (Paczka C).
  if (lead.cameraCount != null) plan.push(["Kamery", String(lead.cameraCount)]);
  if (lead.contractMonths != null) plan.push(["Umowa", `${lead.contractMonths} mies.`]);
  if (lead.serviceStartDate) plan.push(["Start usługi", formatDate(lead.serviceStartDate)]);
  if (lead.installationType) plan.push(["Typ instalacji", installationTypeLabels[lead.installationType] ?? lead.installationType]);
  if (lead.siteContactName) plan.push(["Kontakt na obiekcie", lead.siteContactName]);
  if (lead.invoiceEmail) plan.push(["E-mail do faktur", lead.invoiceEmail]);

  return (
    <SideBlock
      id="object"
      title="Obiekt i zakres"
      summary={address || name || "adres jeszcze nieznany"}
      action={
        mapsHref ? (
          <a
            href={mapsHref}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground max-md:min-h-[44px]"
          >
            <MapPin className="h-3.5 w-3.5" /> Mapa
          </a>
        ) : undefined
      }
      {...st}
    >
      <div className="space-y-2 text-sm" data-testid={o ? "lead-object-summary" : undefined}>
        <div>
          {objectId && canSeeObjects ? (
            <Link to={`/objects/${objectId}`} className="inline-flex items-center gap-1 font-semibold text-primary hover:underline" data-testid="lead-object-link">
              {name ?? `Obiekt #${objectId}`}
              <ExternalLink className="h-3 w-3" />
            </Link>
          ) : (
            <p className="font-semibold">{name ?? (objectId ? `Obiekt #${objectId}` : "Nowy obiekt")}</p>
          )}
          {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
        </div>
        {o && (o.services.length > 0 || (o.cameraCount ?? 0) > 0 || (o.monthlyTotal ?? 0) > 0) && (
          <p className="text-xs text-muted-foreground">
            Dziś: {[
              o.services.length ? o.services.map((s) => serviceLabel(s)).join(", ") : null,
              o.cameraCount ? camerasCount(o.cameraCount) : null,
              o.monthlyTotal ? `${fmtZl(o.monthlyTotal)}/mies.` : null,
              o.salespersonName ? `opiekun: ${o.salespersonName}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        {lead.services.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {lead.services.map((s) => {
              const meta = LEAD_SERVICE_META[s];
              if (!meta) return null;
              const Icon = meta.icon;
              return (
                <span key={s} className={pillClass(meta.tone)}>
                  <Icon className="h-3 w-3" aria-hidden />
                  {meta.label}
                </span>
              );
            })}
          </div>
        )}
        <Dl rows={plan} testId="lead-plan-facts" />
      </div>
    </SideBlock>
  );
}

// --- Oferty ------------------------------------------------------------------------------

/**
 * Oferty szansy — JEDNA lista ofert z CRM i z V-Tools (Paczka D, wspólna karta `LeadOfferCard`).
 * Wyróżniona = `lead.chosenOffer` (ta, z której idą kwoty szansy i domyślnie wygrana), zawsze pierwsza.
 * Dodawanie: „+ Wariant” (CRM) i obok cichy link „z V-Tools” (znika przy wyłączniku).
 */
function OffersBlock({
  lead,
  editable,
  closed,
  onChanged,
  onNewOffer,
  onAddExternal,
  onOpenOffer,
  onWin,
  wide = false,
  ...st
}: {
  lead: LeadDetail;
  editable: boolean;
  closed: boolean;
  onChanged: () => Promise<void> | void;
  onNewOffer: () => void;
  /** Nowa oferta z V-Tools (okno trzyma strona); brak = wyłącznik albo brak uprawnień. */
  onAddExternal?: () => void;
  onOpenOffer: (id: number) => void;
  onWin: (offerId: number | null) => void;
  /** Układ v2: blok na całą szerokość — karty ofert obok siebie (porównanie wariantów). */
  wide?: boolean;
} & BlockState) {
  const offers = lead.offers;
  const canWin = editable && lead.orderId == null && lead.stage !== "przegrany";
  const vtOpenCount = (lead.externalOffers ?? []).filter((o) => o.status !== "rejected").length;
  const openCount = offers.filter((o) => o.status === "draft" || o.status === "sent").length + vtOpenCount;
  const vt = useLeadExternalOfferRows({
    lead,
    canEdit: editable,
    onChanged: () => void onChanged(),
    // Wygrana z konkretnej oferty — tylko gdy jest z czego wybierać (inaczej robi to akcja główna).
    onWin: canWin && openCount > 1 ? (id) => onWin(id) : undefined,
  });
  const ext = vt.offers;
  const total = offers.length + ext.length;
  const chosen = lead.chosenOffer ?? null;
  // Wyróżniona: wybrana przez backend; bez tej informacji — zaakceptowana, a bez niej wysłana (jak dotąd).
  const featuredCrm =
    lead.chosenOffer !== undefined
      ? chosen?.source === "crm"
        ? offers.find((o) => o.id === chosen.id && o.status !== "superseded") ?? null
        : null
      : offers.find((o) => o.status === "accepted") ?? offers.find((o) => o.status === "sent") ?? null;
  const featuredExt = chosen?.source === "vtools" ? ext.find((o) => o.id === chosen.id) ?? null : null;
  const canAddExt = !!onAddExternal && editable && !closed;

  const rows: ReactNode[] = [];
  if (featuredExt) rows.push(vt.renderRow(featuredExt));
  const crmOrdered = featuredCrm ? [featuredCrm, ...offers.filter((o) => o !== featuredCrm)] : offers;
  for (const o of crmOrdered) {
    rows.push(
      <OfferRow
        key={`crm-${o.id}`}
        offer={o}
        featured={o === featuredCrm}
        // Szkic nie (arkusz wygranej i tak go blokuje: „Najpierw wyślij ofertę”), zastąpiona też nie (pkt 1).
        canWin={canWin && openCount > 1 && o !== featuredCrm && o.status === "sent"}
        onOpen={() => onOpenOffer(o.id)}
        onWin={() => onWin(o.id)}
      />
    );
  }
  for (const o of ext) if (o !== featuredExt) rows.push(vt.renderRow(o));

  const summaryLabel = featuredExt ? featuredExt.label : (featuredCrm ?? offers[0])?.number ?? ext[0]?.label;
  return (
    <SideBlock
      id="offers"
      title={`Oferty${total ? ` (${total})` : ""}`}
      summary={total ? summaryLabel : "jeszcze nie ma"}
      action={
        editable && !closed && total > 0 ? (
          <span className="flex shrink-0 items-center">
            <BlockAction onClick={onNewOffer} data-testid="lead-offer-add" {...tip("Nowa oferta w CRM")}>
              <Plus className="h-3.5 w-3.5" /> Wariant
            </BlockAction>
            {canAddExt && (
              <BlockAction onClick={onAddExternal} data-testid="lead-external-offer-add" {...tip("Wpisz ofertę zrobioną w V-Tools")}>
                z V-Tools
              </BlockAction>
            )}
          </span>
        ) : undefined
      }
      {...st}
    >
      {total === 0 ? (
        <div className="space-y-1" data-testid="lead-offers-empty">
          <p className="text-sm text-muted-foreground">
            {lead.stage === "przegrany"
              ? "Oferty nie było."
              : "Oferty jeszcze nie ma. Zwykle przygotowuje się ją po wizji lokalnej, gdy znany jest zakres."}
          </p>
          {/* Ciche linki, nie przycisk: „Zrób ofertę” jest już akcją główną i brakiem w „Teraz” (szlif po C/D). */}
          {editable && (
            <p className="flex flex-wrap items-center gap-x-1 text-[12.5px] text-muted-foreground">
              <button
                type="button"
                className="inline-flex min-h-[44px] items-center gap-1 font-medium text-foreground/80 hover:text-foreground hover:underline md:min-h-0"
                onClick={onNewOffer}
                data-testid="lead-new-offer"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                Zrób ofertę
              </button>
              {canAddExt && (
                <>
                  <span>albo</span>
                  <button
                    type="button"
                    className="inline-flex min-h-[44px] items-center hover:text-foreground hover:underline md:min-h-0"
                    onClick={onAddExternal}
                    data-testid="lead-external-offer-add"
                  >
                    wpisz ofertę z V-Tools
                  </button>
                </>
              )}
            </p>
          )}
        </div>
      ) : (
        <ul className={cn(wide ? "grid gap-2 sm:grid-cols-2 xl:grid-cols-3" : "space-y-2")} data-testid="lead-offer-list">
          {rows}
        </ul>
      )}
      {editable && !closed && !onAddExternal && lead.externalOffersEnabled === false && ext.length > 0 && (
        <p className="mt-2 text-[11px] text-muted-foreground" data-testid="lead-external-offer-disabled">
          Dodawanie ofert z V-Tools jest wyłączone — nowe oferty rób w CRM.
        </p>
      )}
      {openCount > 1 && !closed && (
        <p className="mt-2 text-[11px] text-muted-foreground">Przy wygranej wybierzesz jedną — pozostałe otwarte zamkną się same.</p>
      )}
      {vt.overlays}
    </SideBlock>
  );
}

function OfferRow({
  offer,
  featured,
  canWin,
  onOpen,
  onWin,
}: {
  offer: OfferListRow;
  featured: boolean;
  canWin: boolean;
  onOpen: () => void;
  onWin: () => void;
}) {
  const meta = OFFER_STATUS_META[offer.status];
  // Bugfixy po 1.26.2 (pkt 1): zastąpiona wersja — „Zastąpiona wersją N” (jak zakładka Oferty), przygaszona.
  const superseded = offer.status === "superseded";
  return (
    <LeadOfferCard
      featured={featured && !superseded}
      dim={offer.status === "rejected" || offer.status === "expired" || superseded}
      number={offer.number}
      status={
        meta ? (
          <span
            className={pillClass(meta.tone, { compact: true })}
            data-testid={superseded ? `lead-offer-superseded-${offer.id}` : undefined}
            {...(superseded ? tip("Klient dostał nowszą wersję — tej nie da się już wybrać przy wygranej") : {})}
          >
            {offerStatusLabel(offer)}
          </span>
        ) : undefined
      }
      monthly={offer.totals?.monthlyTotal ?? 0}
      oneTime={offer.totals?.oneTimePayable ?? 0}
      onOpen={onOpen}
      testId={`lead-offer-${offer.id}`}
      dataStatus={offer.status}
      footer={
        canWin ? (
          // Ten sam cichy link co na karcie oferty V-Tools (jedna lista, jeden styl).
          <div className="mt-1 flex flex-wrap gap-x-4">
            <button
              type="button"
              className="inline-flex min-h-[36px] items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground md:min-h-0 md:py-0.5"
              onClick={onWin}
              data-testid={`lead-offer-win-${offer.id}`}
              {...tip("Wygrana z tą ofertą — utwórz zlecenie")}
            >
              <Trophy className="h-3.5 w-3.5 text-emerald-600" /> Wygrana z tą ofertą
            </button>
          </div>
        ) : undefined
      }
    />
  );
}

// --- Projekt CCTV: podsumowanie zwiniętego bloku -------------------------------------------

/**
 * K8 (test 2026-11-28): zwinięty „Projekt CCTV” mówi, co w nim jest — „prośba czeka”,
 * „1 projekt”, „2 projekty” — a „opcjonalny” tylko wtedy, gdy nie ma nic. Jedno lekkie
 * zapytanie (to samo co sekcja i „Teraz”), odświeżane z każdą nową wersją szansy.
 */
function useProjectSummary(lead: LeadDetail, enabled: boolean): string {
  const [summary, setSummary] = useState("nie ma — nieobowiązkowy");
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    leadProjectsApi
      .list(lead.id)
      .then((r) => {
        if (!alive) return;
        const n = r.data?.projects.length ?? 0;
        const pending = r.data?.request?.status === "pending";
        const parts = [n > 0 ? pluralPl(n, "projekt", "projekty", "projektów") : null, pending ? "prośba czeka" : null].filter(Boolean);
        setSummary(parts.length ? parts.join(" · ") : "nie ma — nieobowiązkowy");
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [lead, enabled]);
  return summary;
}

// --- Zlecenie ------------------------------------------------------------------------------

function OrderBlock({ lead, canSeeOrders, ...st }: { lead: LeadDetail; canSeeOrders: boolean } & BlockState) {
  return (
    <SideBlock id="order" title="Zlecenie" summary={lead.orders[0]?.orderNumber ?? "brak"} {...st}>
      {lead.orders.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {lead.kind === "odnowienie" ? "Odnowienie nie tworzy zlecenia — nowe warunki są zapisane na obiekcie." : "Zlecenia nie ma."}
        </p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {lead.orders.map((o) => (
            <li key={o.id} className="flex items-baseline justify-between gap-2">
              {canSeeOrders ? (
                <Link to={`/orders/${o.id}`} className="font-semibold text-primary hover:underline">
                  {o.orderNumber}
                </Link>
              ) : (
                <span className="font-semibold">{o.orderNumber}</span>
              )}
              <span className="min-w-0 truncate text-xs text-muted-foreground">{o.objectName}</span>
            </li>
          ))}
        </ul>
      )}
    </SideBlock>
  );
}

// --- Szczegóły szansy ------------------------------------------------------------------------

function DetailsBlock({ lead, ...st }: { lead: LeadDetail } & BlockState) {
  const rows: [string, ReactNode][] = [
    ["Skąd przyszła", leadSourceLabel(lead.source)],
    ["Rodzaj sprawy", LEAD_KIND_LABELS[lead.kind] ?? lead.kind ?? "—"],
    ["Typ instalacji", lead.installationType ? installationTypeLabels[lead.installationType] ?? lead.installationType : "—"],
    [
      "Wartość w prognozie sprzedaży",
      lead.estimatedMonthly != null ? (
        <span {...tip(`Abonament × szansa wygranej na tym etapie (${LEAD_STAGE_WEIGHT[lead.stage]}%) — tak szansa liczy się w prognozie lejka`)}>
          {fmtZl(weightedValue(lead))} miesięcznie ({LEAD_STAGE_WEIGHT[lead.stage]}%)
        </span>
      ) : (
        "—"
      ),
    ],
    ["Ostatni kontakt", lead.lastActivityAt ? <span {...tip(fmtTimestamp(lead.lastActivityAt))}>{fmtRelative(lead.lastActivityAt)}</span> : "—"],
    ["Opiekun", lead.salespersonName ?? "bez opiekuna"],
    ["Utworzona", `${formatDate(lead.createdAt)}${lead.createdByLabel ? ` · ${lead.createdByLabel}` : ""}`],
  ];
  return (
    <SideBlock id="details" title="Więcej o szansie" summary="skąd przyszła, rodzaj sprawy, opiekun, wartość w prognozie" {...st}>
      <Dl rows={rows} testId="lead-details" />
    </SideBlock>
  );
}
