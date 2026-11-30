import { useEffect, useMemo, useState, useCallback, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  ArrowDown,
  ArrowUp,
  Briefcase,
  Building2,
  Cctv,
  ChevronsUpDown,
  ExternalLink,
  FileText,
  Pencil,
  Plus,
  Receipt,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { MonitoringOfferDialog } from "@/components/MonitoringOfferDialog";
import { ProjectRowMenu, type RowMenuItem } from "@/components/monitoring/ProjectRowMenu";
import { usePerms } from "@/auth/permissions";
import { ReadOnlyBanner } from "@/components/ReadOnlyBanner";
import { tip } from "@/components/ui/tooltip";
import {
  ObjectPicker,
  type ObjectPickerFetcher,
} from "@/components/interventions/ObjectPicker";
import {
  getMonitoringProjects,
  createMonitoringProject,
  updateMonitoringProject,
  deleteMonitoringProject,
  offersApi,
  pickMonitoringObjects,
  type InterventionPickObject,
  type MonitoringProject,
  type MonitoringProjectUser,
  type OfferPackage,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import { camerasCount, fmtRelative, fmtTimestamp, pillClass, pluralPl, type PillTone } from "@/lib/calendar-labels";
import { filterNumber } from "@/lib/numberField";

// Designer to samodzielna strona (frontend/public/monitoring/designer.html) —
// mapa satelitarna z kamerami, otwierana w nowej karcie z ?id= projektu.
// Na telefonie designer sam mówi, że działa na komputerze (podgląd zostaje).
const designerUrl = (id: number) => `/monitoring/designer.html?id=${id}`;

/**
 * Podpowiedzi obiektów do pickera bierzemy z WŁASNEGO endpointu modułu
 * (`/monitoring/pick/objects`), a nie z domyślnego źródła Grup interwencyjnych —
 * dzięki temu projektant z samym kluczem `technical/projekty` podepnie projekt
 * pod obiekt. Stała modułu, bo `ObjectPicker` trzyma fetcher w zależnościach
 * efektu z debounce (świeża referencja = odpytywanie backendu w kółko).
 */
const pickObjects: ObjectPickerFetcher = async (q) =>
  (await pickMonitoringObjects(q)).data?.items ?? [];

/** Kolumny, po których da się sortować listę projektów monitoringu. */
type ProjectSortKey = "id" | "name" | "object" | "address" | "status" | "cameras" | "created" | "updated";

/**
 * Domyślny kierunek sortowania kolumny — liczniki i daty ludzie czytają od
 * największej wartości (najnowsze/najliczniejsze u góry), teksty alfabetycznie
 * (jak w kartotece obiektów).
 */
const DEFAULT_DIR: Record<ProjectSortKey, "asc" | "desc"> = {
  id: "desc",
  name: "asc",
  object: "asc",
  address: "asc",
  status: "desc",
  cameras: "desc",
  created: "desc",
  updated: "desc",
};

/** Sortowanie na telefonie (nagłówków tabeli tam nie ma) — klucz + kierunek w jednej wartości. */
const MOBILE_SORTS: { value: string; label: string; key: ProjectSortKey; dir: "asc" | "desc" }[] = [
  { value: "updated-desc", label: "Ostatnio edytowane", key: "updated", dir: "desc" },
  { value: "created-desc", label: "Najnowsze utworzone", key: "created", dir: "desc" },
  { value: "name-asc", label: "Nazwa A–Z", key: "name", dir: "asc" },
  { value: "cameras-desc", label: "Najwięcej kamer", key: "cameras", dir: "desc" },
  { value: "status-desc", label: "Status", key: "status", dir: "desc" },
];

/** Filtr planu kamer: wszystkie / tylko z rozmieszczeniem / tylko puste. */
type CamerasMode = "all" | "with" | "without";

/** Filtr świeżości zmiany — wartość to liczba dni wstecz albo „all”. */
type FreshMode = "all" | "7" | "30" | "90";

/**
 * Status projektu WYLICZANY z danych (projekty nie mają pola statusu):
 * pusty = założona teczka bez elementów planu, w projekcie = jest plan, wyceniony = powstała z niego oferta.
 */
type ProjectStatus = "pusty" | "projekt" | "wyceniony";
const STATUS_META: Record<ProjectStatus, { label: string; tone: PillTone; rank: number; hint: string }> = {
  pusty: { label: "Pusty", tone: "muted", rank: 0, hint: "Założony, ale bez kamer, punktów, obszarów i kabli" },
  projekt: { label: "W projekcie", tone: "sky", rank: 1, hint: "Jest plan w designerze, nie ma jeszcze oferty" },
  wyceniony: { label: "Wyceniony", tone: "emerald", rank: 2, hint: "Z projektu powstała co najmniej jedna oferta" },
};
function statusOf(p: MonitoringProject): ProjectStatus {
  if ((p.offersCount ?? 0) > 0) return "wyceniony";
  return (p.cameras ?? 0) + (p.points ?? 0) + (p.zones ?? 0) + (p.cables ?? 0) > 0 ? "projekt" : "pusty";
}

/** Filtr osoby: kto ma być autorem / ostatnio edytującym. */
type PersonRole = "any" | "created" | "updated";

/**
 * Liczba z pola FILTRA — wspólny parser `filterNumber`: przecinek i spacje („1 234,56”, dawniej 1), śmieci = brak
 * filtra. Bez R6 — filtr niczego nie zapisuje (kwoty-reguła 2026-11-30).
 */
const parseAmount = (raw: string): number | undefined => filterNumber(raw);

/** Data z bazy na liczbę do porównań; brak lub śmieć = wartość pusta (NULLS LAST). */
function parseDate(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

/** „Anna Nowak · wczoraj 14:32” — pełna data w podpowiedzi; brak osoby = „—” (nieznany / konto usunięte). */
function WhoWhen({ user, at, testId, verb }: { user: MonitoringProjectUser | null | undefined; at: string; testId: string; verb: string }) {
  return (
    <div className="min-w-0 leading-tight" data-testid={testId}>
      <div className={cn("truncate text-sm", user ? "text-foreground" : "text-muted-foreground")}>{user?.name ?? "—"}</div>
      <div
        className="text-xs text-muted-foreground tabular-nums"
        {...tip(`${verb}: ${fmtTimestamp(at)}${user ? ` — ${user.name}` : ""}`)}
      >
        {fmtRelative(at)}
      </div>
    </div>
  );
}

export function Monitoring() {
  const { canEdit, canView } = usePerms();
  const editable = canEdit("technical/projekty");
  const canSeeLeads = canView("handlowy/leady");
  const [projects, setProjects] = useState<MonitoringProject[]>([]);
  const [loading, setLoading] = useState(true);
  // Filtry i sortowanie liczymy po stronie klienta — `getMonitoringProjects()`
  // i tak zwraca całą listę (backend nie stronicuje; projektów są dziesiątki),
  // więc nie ma po co dokładać parametrów do API. Z tego samego powodu widełki
  // liczby kamer idą bez debounce'u.
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | ProjectStatus>("all");
  const [person, setPerson] = useState<string>("all"); // id osoby albo „all”
  const [personRole, setPersonRole] = useState<PersonRole>("any");
  const [camerasMode, setCamerasMode] = useState<CamerasMode>("all");
  const [minInput, setMinInput] = useState("");
  const [maxInput, setMaxInput] = useState("");
  const [freshMode, setFreshMode] = useState<FreshMode>("all");
  /** Telefon: druga linia filtrów (świeżość, kamery) schowana za przyciskiem „Więcej filtrów”. */
  const [moreFilters, setMoreFilters] = useState(false);
  const [sort, setSort] = useState<ProjectSortKey>("updated");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MonitoringProject | null>(null);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  /** Obiekt z kartoteki wybrany w formularzu; `null` = projekt bez powiązania. */
  const [linked, setLinked] = useState<InterventionPickObject | null>(null);
  const [saving, setSaving] = useState(false);
  const [offerProject, setOfferProject] = useState<MonitoringProject | null>(
    null
  );

  /*
   * Wycena projektu: liczba kamer z planu w designerze zasila pakiet
   * parametryczny, więc z gotowego projektu robi się wyceniona oferta bez
   * przepisywania czegokolwiek ręcznie.
   *
   * Akcję pokazujemy tylko komuś, kto ma prawo edycji Ofert — inaczej
   * kliknięcie kończyłoby się 403 z backendu.
   */
  const navigate = useNavigate();
  const canQuote = canEdit("technical/oferty");
  const [cctvPackages, setCctvPackages] = useState<OfferPackage[]>([]);
  const [quoting, setQuoting] = useState<number | null>(null);

  useEffect(() => {
    if (!canQuote) return;
    offersApi
      .listPackages({ category: "cctv" })
      .then((r) => setCctvPackages(r.data || []))
      .catch(() => setCctvPackages([]));
  }, [canQuote]);

  const makeOffer = async (project: MonitoringProject) => {
    // Bez pakietu oferta powstałaby pusta — wtedy lepiej powiedzieć wprost,
    // czego brakuje, niż zakładać dokument bez ani jednej pozycji.
    if (cctvPackages.length === 0) {
      window.alert(
        "Brak pakietów CCTV w bibliotece ofert. Dodaj pakiet w zakładce Oferty → Pakiety, " +
          "wtedy projekt da się wycenić jednym kliknięciem."
      );
      return;
    }
    const chosen =
      cctvPackages.length === 1
        ? cctvPackages[0]
        : cctvPackages.find(
            (p) =>
              p.name ===
              window.prompt(
                `Pakiet do wyceny (${camerasCount(project.cameras)}):\n` +
                  cctvPackages.map((x) => `• ${x.name}`).join("\n"),
                cctvPackages[0].name
              )
          );
    if (!chosen) return;

    setQuoting(project.id);
    try {
      const res = await offersApi.fromMonitoring(project.id, { packageId: chosen.id });
      // J4 (bughunt 2026-11, ekipa B): widełki pakietu nie ucinają już po cichu — ostrzeżenia
      // pokazujemy przed przejściem do listy ofert (to samo okno, co błędy na tej stronie).
      const warns = res.data?.warnings ?? [];
      if (res.data && warns.length) {
        window.alert(`Oferta ${res.data.number} utworzona — sprawdź przed wysłaniem:\n\n${warns.map((w) => `• ${w}`).join("\n")}`);
      }
      if (res.data) navigate("/technical/oferty");
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Nie udało się utworzyć oferty");
    } finally {
      setQuoting(null);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getMonitoringProjects();
      setProjects(res.data ?? []);
    } catch (error) {
      console.error("Error loading monitoring projects:", error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  /** Adres pokazywany na liście: pinezka z designera ma pierwszeństwo nad wpisem ręcznym. */
  const addressOf = (p: MonitoringProject) => p.pinAddress || p.address || "";
  /** Tekst powiązania do sortowania i wyszukiwania: obiekt z kartoteki, a bez niego szansa. */
  const linkOf = (p: MonitoringProject) => p.object?.name ?? p.lead?.title ?? "";

  /** Osoby do filtra — tylko te, które coś na liście założyły albo edytowały. */
  const people = useMemo(() => {
    const m = new Map<number, string>();
    for (const p of projects) {
      if (p.createdByUser) m.set(p.createdByUser.id, p.createdByUser.name);
      if (p.updatedByUser) m.set(p.updatedByUser.id, p.updatedByUser.name);
    }
    return [...m.entries()].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, "pl"));
  }, [projects]);

  /** Jeden przebieg: filtry + sortowanie. */
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const min = parseAmount(minInput);
    const max = parseAmount(maxInput);
    const personId = person === "all" ? null : Number(person);
    // Granica świeżości liczona raz na przebieg — „ostatnie 30 dni” od teraz.
    const freshAfter =
      freshMode === "all" ? null : Date.now() - parseInt(freshMode, 10) * 24 * 3600_000;

    const list = projects.filter((p) => {
      if (
        q &&
        // Nazwa i adres podpiętego obiektu, szansa i osoby też wchodzą w wyszukiwarkę — projekt
        // bywa nazwany inaczej niż kartoteka („Wizja lokalna 09/26”).
        ![
          p.name,
          p.address,
          p.pinAddress,
          p.notes,
          p.object?.name,
          p.object?.address,
          p.object?.city,
          p.lead?.title,
          p.lead?.clientName,
          p.createdByUser?.name,
          p.updatedByUser?.name,
          `#${p.id}`,
        ].some((v) => (v ?? "").toLowerCase().includes(q))
      ) {
        return false;
      }
      if (statusFilter !== "all" && statusOf(p) !== statusFilter) return false;
      if (personId !== null) {
        const byCreated = p.createdByUser?.id === personId;
        const byUpdated = p.updatedByUser?.id === personId;
        if (personRole === "created" && !byCreated) return false;
        if (personRole === "updated" && !byUpdated) return false;
        if (personRole === "any" && !byCreated && !byUpdated) return false;
      }
      // Projekt bez ani jednej kamery = założona teczka, w której nikt jeszcze
      // nie rozstawił planu — filtr „puste” służy właśnie do ich wyłapania.
      const cams = p.cameras ?? 0;
      if (camerasMode === "with" && cams <= 0) return false;
      if (camerasMode === "without" && cams > 0) return false;
      if (min !== undefined && cams < min) return false;
      if (max !== undefined && cams > max) return false;
      if (freshAfter !== null) {
        const changed = parseDate(p.updatedAt) ?? parseDate(p.createdAt);
        if (changed === null || changed < freshAfter) return false;
      }
      return true;
    });

    const mul = dir === "asc" ? 1 : -1;
    const text = (p: MonitoringProject) =>
      sort === "name" ? p.name : sort === "object" ? linkOf(p) : addressOf(p);
    /** Liczba do sortowania; `null` = na liście jest kreska, czyli wartość pusta. */
    const number = (p: MonitoringProject): number | null => {
      switch (sort) {
        case "id":
          return p.id;
        case "cameras":
          return p.cameras ?? 0;
        case "status":
          return STATUS_META[statusOf(p)].rank;
        case "created":
          return parseDate(p.createdAt);
        default:
          return parseDate(p.updatedAt);
      }
    };

    const numeric = sort !== "name" && sort !== "object" && sort !== "address";

    // Puste adresy i brak daty lądują na końcu w OBU kierunkach (jak NULLS LAST
    // w sortowaniu obiektów) — inaczej „sortuj po adresie” zaczynałoby się od
    // projektów bez pinezki. Remis rozstrzyga data edycji, potem nazwa.
    const compare = (a: MonitoringProject, b: MonitoringProject): number => {
      if (numeric) {
        const av = number(a);
        const bv = number(b);
        if (av === null || bv === null) {
          if (av === null && bv === null) return 0;
          return av !== null ? -1 : 1;
        }
        return (av - bv) * mul;
      }
      const as = text(a).trim();
      const bs = text(b).trim();
      if (!as || !bs) {
        if (!as && !bs) return 0;
        return as ? -1 : 1;
      }
      return as.localeCompare(bs, "pl") * mul;
    };

    return list.sort(
      (a, b) =>
        compare(a, b) ||
        (parseDate(b.updatedAt) ?? 0) - (parseDate(a.updatedAt) ?? 0) ||
        a.name.localeCompare(b.name, "pl")
    );
  }, [projects, search, statusFilter, person, personRole, camerasMode, minInput, maxInput, freshMode, sort, dir]);

  /** Klik w nagłówek: ta sama kolumna odwraca kierunek, nowa startuje od swojego domyślnego. */
  const toggleSort = (key: ProjectSortKey) => {
    if (sort === key) {
      setDir((d) => (d === "asc" ? "desc" : "asc"));
      return;
    }
    setSort(key);
    setDir(DEFAULT_DIR[key]);
  };

  const filtersActive =
    search !== "" ||
    statusFilter !== "all" ||
    person !== "all" ||
    camerasMode !== "all" ||
    minInput !== "" ||
    maxInput !== "" ||
    freshMode !== "all";

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("all");
    setPerson("all");
    setPersonRole("any");
    setCamerasMode("all");
    setMinInput("");
    setMaxInput("");
    setFreshMode("all");
  };

  const summaryLine =
    visible.length === projects.length
      ? pluralPl(projects.length, "projekt", "projekty", "projektów")
      : `${visible.length} z ${pluralPl(projects.length, "projektu", "projektów", "projektów")}`;

  /** Przycisk sortowania (nagłówek tabeli) — strzałka pokazuje kolumnę i kierunek. */
  const SortButton = ({
    label,
    sortKey,
    align = "left",
    title,
  }: {
    label: string;
    sortKey: ProjectSortKey;
    align?: "left" | "right";
    title?: string;
  }) => {
    const activeCol = sort === sortKey;
    const Icon = !activeCol ? ChevronsUpDown : dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        data-testid={`projekty-sort-${sortKey}`}
        onClick={() => toggleSort(sortKey)}
        aria-label={`Sortuj po: ${label}`}
        {...(title ? tip(title) : {})}
        className={cn(
          "inline-flex items-center gap-1 rounded px-1 -mx-1 whitespace-nowrap transition-colors hover:text-foreground",
          align === "right" && "flex-row-reverse",
          activeCol ? "text-foreground" : "text-muted-foreground"
        )}
      >
        {label}
        <Icon className={cn("h-3.5 w-3.5", !activeCol && "opacity-40")} />
      </button>
    );
  };
  const SortHeader = ({ align = "left", className, children }: { align?: "left" | "right"; className?: string; children: ReactNode }) => (
    <th className={cn("py-2.5 px-3 text-xs font-medium", align === "right" ? "text-right" : "text-left", className)}>{children}</th>
  );

  const openForm = (project: MonitoringProject | null) => {
    setEditing(project);
    setName(project?.name ?? "");
    setAddress(project?.address ?? "");
    setNotes(project?.notes ?? "");
    // Picker chce kształtu podpowiedzi, a z listy mamy tylko cztery pola JOIN-a —
    // reszta (kontrahent) jest w nim opcjonalna i służy wyłącznie do podpisu.
    setLinked(
      project?.object
        ? {
            id: project.object.id,
            name: project.object.name,
            address: project.object.address,
            city: project.object.city,
            contractorName: null,
          }
        : null
    );
    setFormOpen(true);
  };

  /**
   * Wybór obiektu w formularzu podpowiada nazwę i adres, ale TYLKO gdy pola są
   * puste — projekt bywa nazwany po swojemu („Etap II — parking”) i nadpisywanie
   * wpisanej nazwy przy zmianie powiązania byłoby stratą tego, co ktoś wpisał.
   */
  const pickObject = (next: InterventionPickObject | null) => {
    setLinked(next);
    if (!next) return;
    if (!name.trim()) setName(next.name);
    if (!address.trim()) {
      setAddress([next.address, next.city].filter(Boolean).join(", "));
    }
  };

  const handleSubmit = async () => {
    if (!editable) return;
    if (!name.trim()) return;
    setSaving(true);
    try {
      const objectId = linked?.id ?? null;
      if (editing) {
        await updateMonitoringProject(editing.id, { name, address, notes, objectId });
      } else {
        const res = await createMonitoringProject({ name, address, notes, objectId });
        if (res.data) window.open(designerUrl(res.data.id), "_blank");
      }
      setFormOpen(false);
      load();
    } catch (error) {
      alert(error instanceof Error ? error.message : "Błąd zapisu");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (project: MonitoringProject) => {
    if (!editable) return;
    if (
      window.confirm(
        `Usunąć projekt "${project.name}" wraz z rozmieszczeniem kamer?`
      )
    ) {
      try {
        await deleteMonitoringProject(project.id);
        load();
      } catch (error) {
        alert(error instanceof Error ? error.message : "Nie można usunąć");
      }
    }
  };

  /** Rzadkie akcje wiersza — wszystkie w menu „⋯”; na liście zostaje jedna wyraźna: „Otwórz”. */
  const menuItems = (p: MonitoringProject): RowMenuItem[] => {
    const items: RowMenuItem[] = [
      {
        key: "doc",
        label: "Dokument z wizji",
        icon: FileText,
        hint: "Zdjęcia z wizji i generowanie dokumentu HTML",
        onSelect: () => setOfferProject(p),
        testId: `projekty-menu-doc-${p.id}`,
      },
    ];
    if (canQuote) {
      items.push({
        key: "quote",
        label: quoting === p.id ? "Tworzę ofertę…" : `Wyceń (${camerasCount(p.cameras)})`,
        icon: Receipt,
        hint: `Utwórz ofertę na ${camerasCount(p.cameras)} z tego projektu`,
        disabled: quoting === p.id,
        onSelect: () => void makeOffer(p),
        testId: `projekty-menu-quote-${p.id}`,
      });
    }
    if (editable) {
      items.push(
        {
          key: "edit",
          label: "Edytuj dane projektu",
          hint: "Nazwa, adres, obiekt z kartoteki, notatki",
          icon: Pencil,
          onSelect: () => openForm(p),
          testId: `projekty-menu-edit-${p.id}`,
        },
        {
          key: "delete",
          label: "Usuń projekt",
          icon: Trash2,
          danger: true,
          onSelect: () => void handleDelete(p),
          testId: `projekty-menu-delete-${p.id}`,
        }
      );
    }
    return items;
  };

  /** Powiązanie: obiekt z kartoteki (link) i/lub szansa (link dla działu handlowego). */
  const LinkCell = ({ p, compact }: { p: MonitoringProject; compact?: boolean }) => {
    if (!p.object && !p.lead) return <span className="text-sm text-muted-foreground">{compact ? "Bez obiektu i szansy" : "—"}</span>;
    return (
      <div className="min-w-0 space-y-0.5 text-sm">
        {p.object && (
          <Link
            to={`/objects/${p.object.id}`}
            className="flex min-w-0 items-center gap-1.5 text-primary hover:underline"
            data-testid="projekty-obiekt-link"
            {...tip([p.object.name, [p.object.address, p.object.city].filter(Boolean).join(", ")].filter(Boolean).join(" — "))}
          >
            <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="truncate">{p.object.name}</span>
          </Link>
        )}
        {p.lead && (
          <div className="flex min-w-0 items-center gap-1.5" data-testid="projekty-szansa">
            <Briefcase className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {canSeeLeads && !p.lead.deleted ? (
              <Link
                to={`/handlowy/leady/${p.lead.id}`}
                className="truncate text-primary hover:underline"
                data-testid="projekty-szansa-link"
                {...tip(`Szansa: ${p.lead.title}${p.lead.clientName ? ` — ${p.lead.clientName}` : ""}`)}
              >
                {p.lead.title}
              </Link>
            ) : (
              <span className="truncate text-muted-foreground">
                {p.lead.title}
                {p.lead.deleted ? " (w koszu)" : ""}
              </span>
            )}
          </div>
        )}
        {p.lead?.clientName && <div className="truncate pl-5 text-xs text-muted-foreground">{p.lead.clientName}</div>}
      </div>
    );
  };

  const StatusPill = ({ p }: { p: MonitoringProject }) => {
    const st = STATUS_META[statusOf(p)];
    const offers = p.offersCount ?? 0;
    return (
      <span className={pillClass(st.tone)} data-testid={`projekty-status-${p.id}`} {...tip(offers > 0 ? `${st.hint} (${pluralPl(offers, "oferta", "oferty", "ofert")})` : st.hint)}>
        {st.label}
      </span>
    );
  };

  return (
    <div className="space-y-3">
      {!editable && <ReadOnlyBanner className="mb-4" />}

      {/* Pierwsza linia: szukanie, status, osoba — i jedna wyraźna akcja. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 basis-full sm:basis-auto sm:max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Szukaj: nazwa, adres, obiekt, szansa, osoba…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-10"
            data-testid="projekty-search"
          />
        </div>

        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as "all" | ProjectStatus)}>
          <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-[170px]" data-testid="projekty-filter-status">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Status: wszystkie</SelectItem>
            {(Object.keys(STATUS_META) as ProjectStatus[]).map((k) => (
              <SelectItem key={k} value={k}>
                {STATUS_META[k].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={person} onValueChange={setPerson}>
          <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-[200px]" data-testid="projekty-filter-person">
            <SelectValue placeholder="Osoba" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Osoba: wszyscy</SelectItem>
            {people.map((u) => (
              <SelectItem key={u.id} value={String(u.id)}>
                {u.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {person !== "all" && (
          <Select value={personRole} onValueChange={(v) => setPersonRole(v as PersonRole)}>
            <SelectTrigger className="w-full sm:w-[210px]" data-testid="projekty-filter-person-role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">utworzył lub edytował</SelectItem>
              <SelectItem value="created">utworzył</SelectItem>
              <SelectItem value="updated">ostatnio edytował</SelectItem>
            </SelectContent>
          </Select>
        )}

        {editable && (
          <Button className="w-full sm:ml-auto sm:w-auto" onClick={() => openForm(null)} data-testid="projekty-new">
            <Plus className="h-4 w-4 mr-2" />
            Nowy projekt
          </Button>
        )}
      </div>

      {/* Druga linia: świeżość i plan kamer — rzadziej używane; licznik po prawej. Na telefonie zwinięta. */}
      <div className={cn("flex-wrap items-center gap-2 md:flex", moreFilters ? "flex" : "hidden")} data-testid="projekty-filters-more">
        {/* Świeżość liczymy z ostatniej zmiany, a gdy projektu nikt nie ruszał —
            z daty utworzenia, bo to wtedy ta sama chwila. */}
        <Select value={freshMode} onValueChange={(v) => setFreshMode(v as FreshMode)}>
          <SelectTrigger className="w-full sm:w-[190px]" data-testid="projekty-filter-updated">
            <SelectValue placeholder="Ostatnia zmiana" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Zmiana: kiedykolwiek</SelectItem>
            <SelectItem value="7">Zmiana: ostatnie 7 dni</SelectItem>
            <SelectItem value="30">Zmiana: ostatnie 30 dni</SelectItem>
            <SelectItem value="90">Zmiana: ostatnie 90 dni</SelectItem>
          </SelectContent>
        </Select>
        <Select value={camerasMode} onValueChange={(v) => setCamerasMode(v as CamerasMode)}>
          <SelectTrigger className="w-full sm:w-[200px]" data-testid="projekty-filter-cameras-mode">
            <SelectValue placeholder="Kamery" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Kamery: wszystkie</SelectItem>
            <SelectItem value="with">Tylko z rozmieszczeniem</SelectItem>
            <SelectItem value="without">Tylko bez kamer</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <span>Kamer od</span>
          <Input
            type="number"
            min="0"
            step="1"
            inputMode="numeric"
            className="w-20 tabular-nums"
            data-testid="projekty-filter-min"
            value={minInput}
            onChange={(e) => setMinInput(e.target.value)}
            aria-label="Liczba kamer od"
          />
          <span>do</span>
          <Input
            type="number"
            min="0"
            step="1"
            inputMode="numeric"
            className="w-20 tabular-nums"
            data-testid="projekty-filter-max"
            value={maxInput}
            onChange={(e) => setMaxInput(e.target.value)}
            aria-label="Liczba kamer do"
          />
        </div>
        {filtersActive && (
          <Button
            variant="ghost"
            size="sm"
            onClick={clearFilters}
            data-testid="projekty-filters-clear"
          >
            <X className="h-4 w-4 mr-1" />
            Wyczyść filtry
          </Button>
        )}
        <p className="ml-auto hidden text-sm text-muted-foreground md:block" data-testid="projekty-summary">
          {loading ? "" : summaryLine}
        </p>
      </div>

      {/* Telefon: sortowanie zamiast nagłówków tabeli + licznik. */}
      <div className="flex items-center gap-2 md:hidden">
        <Select
          value={`${sort}-${dir}`}
          onValueChange={(v) => {
            const s = MOBILE_SORTS.find((x) => x.value === v);
            if (s) {
              setSort(s.key);
              setDir(s.dir);
            }
          }}
        >
          <SelectTrigger className="min-w-0 flex-1" data-testid="projekty-sort-mobile">
            <SelectValue placeholder="Sortowanie" />
          </SelectTrigger>
          <SelectContent>
            {MOBILE_SORTS.map((s) => (
              <SelectItem key={s.value} value={s.value}>
                Sortuj: {s.label}
              </SelectItem>
            ))}
            {!MOBILE_SORTS.some((s) => s.value === `${sort}-${dir}`) && (
              <SelectItem value={`${sort}-${dir}`}>Sortuj: własne</SelectItem>
            )}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          className="shrink-0"
          onClick={() => setMoreFilters((v) => !v)}
          aria-expanded={moreFilters}
          data-testid="projekty-filters-toggle"
        >
          {moreFilters ? "Mniej filtrów" : "Więcej filtrów"}
        </Button>
      </div>
      <p className="-mt-1 text-xs text-muted-foreground md:hidden" data-testid="projekty-summary-mobile">
        {loading ? "" : summaryLine}
      </p>

      {loading ? (
        <Card>
          <CardContent className="py-8 text-center">Ładowanie...</CardContent>
        </Card>
      ) : visible.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            {filtersActive
              ? "Brak projektów dla wybranych filtrów"
              : "Brak projektów. Utwórz pierwszy projekt monitoringu."}
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Komputer: tabela. */}
          <Card className="hidden md:block">
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full table-fixed" data-testid="projekty-table">
                  <colgroup>
                    <col className="w-[3.75rem]" />
                    <col />
                    <col className="w-[19%]" />
                    <col className="w-[7.5rem]" />
                    <col className="w-[5rem]" />
                    <col className="w-[9rem] xl:w-[10rem]" />
                    <col className="w-[9rem] xl:w-[10rem]" />
                    <col className="w-[7.75rem]" />
                  </colgroup>
                  <thead className="bg-muted/40">
                    <tr className="border-b">
                      <SortHeader align="right" className="pl-3 pr-1">
                        <SortButton label="Nr" sortKey="id" align="right" title="Numer projektu (z niego numer oferty z wizji)" />
                      </SortHeader>
                      <SortHeader>
                        <span className="inline-flex items-center gap-3">
                          <SortButton label="Projekt" sortKey="name" />
                          <SortButton
                            label="adres"
                            sortKey="address"
                            title="Adres z pinezki w designerze, a bez niej wpisany ręcznie; projekty bez adresu idą na koniec"
                          />
                        </span>
                      </SortHeader>
                      <SortHeader>
                        <SortButton
                          label="Obiekt / szansa"
                          sortKey="object"
                          title="Obiekt z kartoteki (a bez niego szansa), pod który podpięty jest projekt; niepodpięte idą na koniec"
                        />
                      </SortHeader>
                      <SortHeader>
                        <SortButton label="Status" sortKey="status" title="Pusty → w projekcie → wyceniony (powstała oferta)" />
                      </SortHeader>
                      <SortHeader align="right">
                        <SortButton label="Kamery" sortKey="cameras" align="right" />
                      </SortHeader>
                      <SortHeader>
                        <SortButton label="Utworzył" sortKey="created" title="Sortowanie po dacie utworzenia" />
                      </SortHeader>
                      <SortHeader>
                        <SortButton label="Ostatnio edytował" sortKey="updated" title="Sortowanie po dacie ostatniej zmiany" />
                      </SortHeader>
                      <th className="py-2.5 px-3">
                        <span className="sr-only">Akcje</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((p) => {
                      const addr = addressOf(p);
                      return (
                        <tr key={p.id} className="border-b last:border-b-0 align-top hover:bg-muted/40" data-testid={`projekty-row-${p.id}`}>
                          <td className="py-3 pl-3 pr-1 text-right text-sm tabular-nums text-muted-foreground">#{p.id}</td>
                          <td className="py-3 px-3">
                            <a
                              href={designerUrl(p.id)}
                              target="_blank"
                              rel="noreferrer"
                              className="flex min-w-0 items-start gap-2 font-medium leading-snug text-foreground hover:text-primary hover:underline"
                              {...tip(`${p.name} — otwórz w designerze (nowa karta)`)}
                            >
                              <Cctv className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                              <span className="line-clamp-2 break-words">{p.name}</span>
                            </a>
                            {addr ? (
                              <div className="mt-0.5 truncate pl-6 text-xs text-muted-foreground" {...tip(addr)}>
                                {addr}
                              </div>
                            ) : (
                              <div className="mt-0.5 pl-6 text-xs text-muted-foreground/70">bez adresu</div>
                            )}
                          </td>
                          <td className="py-3 px-3">
                            <LinkCell p={p} />
                          </td>
                          <td className="py-3 px-3">
                            <StatusPill p={p} />
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums">
                            <span className={cn("text-sm", (p.cameras ?? 0) === 0 && "text-muted-foreground")}>{p.cameras}</span>
                          </td>
                          <td className="py-3 px-3">
                            <WhoWhen user={p.createdByUser} at={p.createdAt} verb="Utworzono" testId={`projekty-created-${p.id}`} />
                          </td>
                          <td className="py-3 px-3">
                            <WhoWhen user={p.updatedByUser} at={p.updatedAt} verb="Ostatnia zmiana" testId={`projekty-updated-${p.id}`} />
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-9"
                                onClick={() => window.open(designerUrl(p.id), "_blank")}
                                data-testid={`projekty-open-${p.id}`}
                                {...tip("Otwórz designer w nowej karcie")}
                              >
                                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                                Otwórz
                              </Button>
                              <ProjectRowMenu items={menuItems(p)} label={`Więcej akcji: ${p.name}`} testId={`projekty-menu-${p.id}`} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Telefon: karty. Designer działa na komputerze — na telefonie sam to mówi i pozwala obejrzeć projekt. */}
          <div className="space-y-2 md:hidden" data-testid="projekty-cards">
            {visible.map((p) => {
              const addr = addressOf(p);
              return (
                <Card key={p.id} data-testid={`projekty-card-${p.id}`}>
                  <CardContent className="space-y-2 p-3">
                    <div className="flex items-start gap-2">
                      <a
                        href={designerUrl(p.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="min-w-0 flex-1 py-1"
                      >
                        <div className="flex items-center gap-2 font-medium leading-snug">
                          <Cctv className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="break-words">{p.name}</span>
                        </div>
                        <div className="mt-0.5 line-clamp-2 pl-6 text-xs text-muted-foreground">
                          #{p.id} · {camerasCount(p.cameras ?? 0)}
                          {addr ? ` · ${addr}` : ""}
                        </div>
                      </a>
                      <StatusPill p={p} />
                      <ProjectRowMenu items={menuItems(p)} label={`Więcej akcji: ${p.name}`} testId={`projekty-card-menu-${p.id}`} />
                    </div>
                    {(p.object || p.lead) && (
                      <div className="pl-6">
                        <LinkCell p={p} compact />
                      </div>
                    )}
                    <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 border-t pt-2 text-xs">
                      <dt className="text-muted-foreground">Edytował</dt>
                      <dd className="min-w-0 truncate" data-testid={`projekty-card-updated-${p.id}`}>
                        {p.updatedByUser?.name ?? "—"} <span className="text-muted-foreground">· {fmtRelative(p.updatedAt)}</span>
                      </dd>
                      <dt className="text-muted-foreground">Utworzył</dt>
                      <dd className="min-w-0 truncate" data-testid={`projekty-card-created-${p.id}`}>
                        {p.createdByUser?.name ?? "—"} <span className="text-muted-foreground">· {fmtRelative(p.createdAt)}</span>
                      </dd>
                    </dl>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </>
      )}

      {offerProject && (
        <MonitoringOfferDialog
          projectId={offerProject.id}
          projectName={offerProject.name}
          open={!!offerProject}
          onOpenChange={(open) => {
            if (!open) setOfferProject(null);
          }}
        />
      )}

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing ? "Edytuj projekt" : "Nowy projekt monitoringu"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="mon-name">Nazwa *</Label>
              <Input
                id="mon-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="np. Aluzyjna 25, Warszawa"
              />
            </div>
            {/* Podpięcie pod kartotekę: projekt pokazuje się wtedy na karcie
                obiektu, a wycena wie, czego dotyczy. Puste = projekt luźny
                (np. na zapytanie ofertowe, zanim obiekt w ogóle powstanie). */}
            <div className="space-y-2">
              <Label>Obiekt</Label>
              <ObjectPicker
                value={linked}
                onChange={pickObject}
                fetcher={pickObjects}
                testid="projekty-obiekt"
                placeholder="Szukaj obiektu z kartoteki (opcjonalnie)…"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mon-address">Adres</Label>
              <Input
                id="mon-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="ulica, miasto"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mon-notes">Kontekst obiektu / notatki</Label>
              <Textarea
                id="mon-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={5}
                placeholder="kontakt, stan obecny, ustalenia z wizji..."
              />
            </div>
            {editing && (
              <p className="text-xs text-muted-foreground" data-testid="projekty-form-authorship">
                Utworzył: {editing.createdByUser?.name ?? "—"}, {fmtTimestamp(editing.createdAt)} · Ostatnio edytował:{" "}
                {editing.updatedByUser?.name ?? "—"}, {fmtTimestamp(editing.updatedAt)}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)}>
              Anuluj
            </Button>
            <Button onClick={handleSubmit} disabled={saving || !name.trim()}>
              {editing ? "Zapisz" : "Utwórz i otwórz"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
