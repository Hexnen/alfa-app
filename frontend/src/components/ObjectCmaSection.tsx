/**
 * Sekcja „Dane z CMA (Safestar)” na karcie obiektu (docs/OBIEKT-DANE-CMA.md).
 *
 *  - JAWNE pola (`objects.cma_*`) przychodzą razem z obiektem; edycja z kluczem
 *    `objects: edit`, a zmiana ID obiektu w CMA — dodatkowo `cma/obiekty: edit`
 *    (backend i tak to pilnuje: 403/409).
 *  - Blok „Osoby upoważnione i hasła” renderuje się WYŁĄCZNIE z kluczem
 *    `cma/dane-wrazliwe` (view). Dane pobieramy leniwie, dopiero po rozwinięciu,
 *    i wyrzucamy ze stanu po zwinięciu — nie wiszą w pamięci karty. Hasła są
 *    maskowane, odsłania się je pojedynczo. ŻADNYCH console.log z wartościami.
 */
import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Save,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ChartCard, DASH } from "@/components/analytics";
import { tip } from "@/components/ui/tooltip";
import {
  objectsApi,
  updateObject,
  type CmaAuthorizedPerson,
  type CmaSecureView,
  type ObjectCmaFields,
  type ObjectWithDetails,
} from "@/lib/api";
import { formatDateTime } from "@/lib/utils";

type CmaTextKey = Exclude<keyof ObjectCmaFields, "cmaExternalId" | "cmaSyncedAt">;

/** Kolejność i etykiety pól jawnych — jak w eksporcie Safestara. */
const PUBLIC_FIELDS: { key: CmaTextKey; label: string; multiline?: boolean }[] = [
  { key: "cmaAccount", label: "Konto" },
  { key: "cmaName", label: "Nazwa w CMA" },
  { key: "cmaCategory", label: "Kategoria" },
  { key: "cmaIdentifier1", label: "Identyfikator 1" },
  { key: "cmaIdentifier2", label: "Identyfikator 2" },
  { key: "cmaIdentifier3", label: "Identyfikator 3" },
  { key: "cmaAddress", label: "Adres w CMA" },
  { key: "cmaPostalCode", label: "Kod pocztowy" },
  { key: "cmaGroups", label: "Grupy" },
  { key: "cmaInterventions", label: "Interwencje" },
  { key: "cmaDevices", label: "Urządzenia", multiline: true },
  { key: "cmaMonitoringStart", label: "Rozpoczęcie monitorowania" },
  { key: "cmaMonitoringEnd", label: "Zakończenie monitorowania" },
  { key: "cmaAddedAt", label: "Data dodania" },
  { key: "cmaExtraData1", label: "Dane dodatkowe 1" },
  { key: "cmaExtraData2", label: "Dane dodatkowe 2" },
  { key: "cmaExternalRef", label: "ID zewnętrzny" },
  { key: "cmaCardEkzm", label: "Karta Obiektu (EKZM)" },
  { key: "cmaCardEkt", label: "Karta Techniczna (EKT)" },
  { key: "cmaRegistrationNumber", label: "Numer rejestracyjny" },
  { key: "cmaVin", label: "Numer VIN" },
  { key: "cmaWeapon", label: "Broń" },
  { key: "cmaLocationDescription", label: "Opis lokalizacji", multiline: true },
  { key: "cmaObjectDescription", label: "Opis obiektu", multiline: true },
];

const LONG_TEXT = 400;

function LongText({ text }: { text: string }) {
  const [full, setFull] = useState(false);
  if (text.length <= LONG_TEXT) return <span className="whitespace-pre-line break-words">{text}</span>;
  return (
    <span className="whitespace-pre-line break-words">
      {full ? text : `${text.slice(0, LONG_TEXT)}…`}{" "}
      <button
        type="button"
        className="text-xs font-medium text-primary hover:underline"
        onClick={() => setFull((v) => !v)}
      >
        {full ? "Zwiń" : `Pokaż całość (${text.length} zn.)`}
      </button>
    </span>
  );
}

/** Wartość wrażliwa: „••••” z przyciskiem odsłonięcia (pojedynczo). */
function SecretValue({ value, label, testId }: { value: string | null; label: string; testId?: string }) {
  const [shown, setShown] = useState(false);
  if (value === null) return <span className="text-muted-foreground">{DASH}</span>;
  return (
    <span className="inline-flex max-w-full items-start gap-1">
      <span className={shown ? "whitespace-pre-line break-all font-mono text-xs" : "select-none font-mono tracking-widest"} data-testid={testId}>
        {shown ? value : "••••"}
      </span>
      <button
        type="button"
        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        aria-label={shown ? `Ukryj: ${label}` : `Pokaż: ${label}`}
        {...tip(shown ? "Ukryj" : "Pokaż")}
        onClick={() => setShown((v) => !v)}
      >
        {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </button>
    </span>
  );
}

interface Props {
  object: ObjectWithDetails;
  /** `canEdit("objects")`. */
  editable: boolean;
  /** `canEdit("cma/obiekty")` — zmiana ID obiektu w CMA. */
  canEditCmaId: boolean;
  /** Po zapisie pól jawnych / wrażliwych — przeładowanie karty i historii. */
  onSaved: () => void;
}

export function ObjectCmaSection({ object, editable, canEditCmaId, onSaved }: Props) {
  const [editOpen, setEditOpen] = useState(false);
  const filled = PUBLIC_FIELDS.filter((f) => (object[f.key] ?? "") !== "");
  const hasAny = object.cmaExternalId != null || filled.length > 0;
  const secure = object.cmaSecure;

  const description = hasAny
    ? [
        object.cmaExternalId != null ? `ID ${object.cmaExternalId}` : "bez ID",
        object.cmaAccount ?? null,
        object.cmaSyncedAt ? `import ${formatDateTime(object.cmaSyncedAt)}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "Obiekt nie ma jeszcze danych z eksportu CMA.";

  return (
    <ChartCard
      title={
        <span className="flex items-center gap-2">
          <Database className="h-4 w-4 text-muted-foreground" />
          Dane z CMA (Safestar)
        </span>
      }
      description={description}
      controls={
        editable ? (
          <Button size="sm" variant="outline" onClick={() => setEditOpen(true)} data-testid="object-cma-edit">
            <Pencil className="mr-1 h-3.5 w-3.5" /> Edytuj
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-3" data-testid="object-cma">
        {filled.length > 0 && (
          <dl className="grid gap-x-3 gap-y-2 text-sm sm:grid-cols-[180px_1fr]">
            {filled.map((f) => (
              <div key={f.key} className="contents">
                <dt className="text-muted-foreground">{f.label}</dt>
                <dd className="min-w-0" data-testid={`object-cma-${f.key}`}>
                  {f.multiline ? <LongText text={object[f.key] as string} /> : (object[f.key] as string)}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {secure?.canView && (
          <SecureBlock
            objectId={object.id}
            personCount={secure.personCount}
            exists={secure.exists}
            canEdit={secure.canEdit && editable}
            onSaved={onSaved}
          />
        )}
      </div>

      {editOpen && (
        <PublicEditDialog
          object={object}
          canEditCmaId={canEditCmaId}
          onClose={() => setEditOpen(false)}
          onSaved={() => {
            setEditOpen(false);
            onSaved();
          }}
        />
      )}
    </ChartCard>
  );
}

// ---------------------------------------------------------------------------
// Blok wrażliwy
// ---------------------------------------------------------------------------

function SecureBlock({
  objectId,
  personCount,
  exists,
  canEdit,
  onSaved,
}: {
  objectId: number;
  personCount: number;
  exists: boolean;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<CmaSecureView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [nonce, setNonce] = useState(0);

  /** Zwinięcie = dane wrażliwe znikają ze stanu komponentu; rozwinięcie = świeży odczyt. */
  const toggle = () => {
    if (open) {
      setOpen(false);
      setData(null);
    } else {
      setLoading(true);
      setOpen(true);
    }
  };

  useEffect(() => {
    if (!open) return;
    let alive = true;
    objectsApi
      .cmaSecure(objectId)
      .then((res) => {
        if (!alive) return;
        setData(res.data ?? null);
        setError(null);
      })
      .catch(() => alive && setError("Nie udało się wczytać danych wrażliwych."))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [open, objectId, nonce]);

  const extras = data
    ? ([
        ["Urządzenia z kartą SIM", data.devicesWithSim],
        ["Dane dodatkowe 3", data.extraData3],
        ["Dane dodatkowe 4", data.extraData4],
        ["Dane dodatkowe 5", data.extraData5],
      ] as const).filter(([, v]) => v !== null)
    : [];

  return (
    <div className="rounded-md border border-amber-500/40 bg-amber-500/5" data-testid="object-cma-secure">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          className="flex min-w-0 items-center gap-2 text-sm font-medium"
          onClick={toggle}
          aria-expanded={open}
          data-testid="object-cma-secure-toggle"
        >
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <KeyRound className="h-4 w-4 text-amber-600" />
          Osoby upoważnione i hasła
          <span className="text-xs font-normal text-muted-foreground">
            {exists ? `${personCount} ${personCount === 1 ? "osoba" : "os."}` : "brak danych"}
          </span>
        </button>
        {canEdit && open && !loading && (
          <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)} data-testid="object-cma-secure-edit">
            <Pencil className="mr-1 h-3.5 w-3.5" /> Edytuj
          </Button>
        )}
      </div>

      {open && (
        <div className="space-y-3 border-t border-amber-500/30 px-3 py-3 text-sm">
          <p className="text-xs text-muted-foreground">
            Dane poufne — nie kopiuj ich do notatek ani maili. Hasła odsłaniaj pojedynczo.
          </p>
          {loading ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Wczytywanie…
            </p>
          ) : error ? (
            <p className="text-destructive">{error}</p>
          ) : !data || (data.authorizedPersons.length === 0 && extras.length === 0) ? (
            <p className="text-muted-foreground">Brak osób upoważnionych i haseł w danych z CMA.</p>
          ) : (
            <>
              {data.authorizedPersons.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-2 py-1 text-left">Lp.</th>
                        <th className="px-2 py-1 text-left">Osoba</th>
                        <th className="px-2 py-1 text-left">Telefon</th>
                        <th className="px-2 py-1 text-left">Hasło</th>
                        <th className="px-2 py-1 text-left">Hasło pod przymusem</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.authorizedPersons.map((p) => (
                        <tr key={p.order} className="border-b last:border-0 align-top">
                          <td className="px-2 py-1 tabular-nums text-muted-foreground">{p.order}</td>
                          <td className="whitespace-pre-line px-2 py-1">{p.person ?? DASH}</td>
                          <td className="whitespace-nowrap px-2 py-1">
                            {p.phone ? (
                              <a className="text-primary hover:underline" href={`tel:${p.phone.replace(/[^\d+]/g, "")}`}>
                                {p.phone}
                              </a>
                            ) : (
                              DASH
                            )}
                          </td>
                          <td className="px-2 py-1">
                            <SecretValue value={p.password} label={`hasło ${p.order}`} />
                          </td>
                          <td className="px-2 py-1">
                            <SecretValue value={p.duressPassword} label={`hasło pod przymusem ${p.order}`} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {extras.length > 0 && (
                <dl className="grid gap-x-3 gap-y-2 sm:grid-cols-[180px_1fr]">
                  {extras.map(([label, value]) => (
                    <div key={label} className="contents">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="min-w-0">
                        <SecretValue value={value} label={label} />
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </>
          )}
        </div>
      )}

      {editOpen && data && (
        <SecureEditDialog
          objectId={objectId}
          initial={data}
          onClose={() => setEditOpen(false)}
          onSaved={() => {
            setEditOpen(false);
            setLoading(true);
            setNonce((n) => n + 1);
            onSaved();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Edycja pól jawnych
// ---------------------------------------------------------------------------

function PublicEditDialog({
  object,
  canEditCmaId,
  onClose,
  onSaved,
}: {
  object: ObjectWithDetails;
  canEditCmaId: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const initial = useMemo(() => {
    const v: Record<string, string> = { cmaExternalId: object.cmaExternalId != null ? String(object.cmaExternalId) : "" };
    for (const f of PUBLIC_FIELDS) v[f.key] = (object[f.key] as string | null | undefined) ?? "";
    return v;
  }, [object]);
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const patch: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(form)) {
      if (v === initial[k]) continue;
      if (k === "cmaExternalId") {
        const t = v.trim();
        if (t !== "" && !/^\d{1,12}$/.test(t)) {
          setError("ID obiektu w CMA musi być liczbą.");
          return;
        }
        patch[k] = t === "" ? null : Number(t);
      } else {
        patch[k] = v.trim() === "" ? null : v;
      }
    }
    if (Object.keys(patch).length === 0) return onClose();
    setBusy(true);
    try {
      await updateObject(object.id, patch);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className="flex max-h-[92vh] w-[min(96vw,46rem)] max-w-none flex-col gap-3 overflow-y-auto focus:outline-none"
        data-testid="object-cma-dialog"
      >
        <DialogHeader>
          <DialogTitle className="pr-8">Dane z CMA (Safestar)</DialogTitle>
          <DialogDescription>
            Ręczne zmiany nie zostaną nadpisane przez kolejny import z CMA — import uzupełnia tylko puste pola.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="cma-id">ID obiektu w CMA</Label>
            <Input
              id="cma-id"
              inputMode="numeric"
              value={form.cmaExternalId}
              disabled={!canEditCmaId}
              onChange={(e) => setForm({ ...form, cmaExternalId: e.target.value })}
            />
            {!canEditCmaId && (
              <p className="text-xs text-muted-foreground">Zmiana ID wymaga uprawnienia „CMA → Obiekty” (edycja).</p>
            )}
          </div>
          {PUBLIC_FIELDS.map((f) => (
            <div key={f.key} className={f.multiline ? "space-y-1 sm:col-span-2" : "space-y-1"}>
              <Label htmlFor={`cma-${f.key}`}>{f.label}</Label>
              {f.multiline ? (
                <Textarea
                  id={`cma-${f.key}`}
                  rows={f.key === "cmaObjectDescription" ? 8 : 3}
                  value={form[f.key]}
                  onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                />
              ) : (
                <Input
                  id={`cma-${f.key}`}
                  value={form[f.key]}
                  onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                />
              )}
            </div>
          ))}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Anuluj
          </Button>
          <Button onClick={save} disabled={busy} data-testid="object-cma-save">
            {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />} Zapisz
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Edycja danych wrażliwych
// ---------------------------------------------------------------------------

type PersonDraft = Omit<CmaAuthorizedPerson, "order">;

function SecureEditDialog({
  objectId,
  initial,
  onClose,
  onSaved,
}: {
  objectId: number;
  initial: CmaSecureView;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [persons, setPersons] = useState<PersonDraft[]>(() =>
    initial.authorizedPersons.map(({ person, phone, password, duressPassword }) => ({ person, phone, password, duressPassword }))
  );
  const [extra, setExtra] = useState({
    devicesWithSim: initial.devicesWithSim ?? "",
    extraData3: initial.extraData3 ?? "",
    extraData4: initial.extraData4 ?? "",
    extraData5: initial.extraData5 ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setP = (i: number, k: keyof PersonDraft, v: string) =>
    setPersons((list) => list.map((p, j) => (j === i ? { ...p, [k]: v === "" ? null : v } : p)));

  const save = async () => {
    setBusy(true);
    try {
      await objectsApi.updateCmaSecure(objectId, {
        authorizedPersons: persons,
        devicesWithSim: extra.devicesWithSim || null,
        extraData3: extra.extraData3 || null,
        extraData4: extra.extraData4 || null,
        extraData5: extra.extraData5 || null,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nie udało się zapisać.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className="flex max-h-[92vh] w-[min(96vw,60rem)] max-w-none flex-col gap-3 overflow-y-auto focus:outline-none"
        data-testid="object-cma-secure-dialog"
      >
        <DialogHeader>
          <DialogTitle className="pr-8">Osoby upoważnione i hasła</DialogTitle>
          <DialogDescription>
            Dane poufne. Zmiany zapisują się bez wartości w historii obiektu — widać tylko, że ktoś je zmienił.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {persons.map((p, i) => (
            <div key={i} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[2rem_2fr_1fr_1fr_1fr_auto]">
              <span className="pt-2 text-sm tabular-nums text-muted-foreground">{i + 1}.</span>
              <Input placeholder="Osoba (rola)" value={p.person ?? ""} onChange={(e) => setP(i, "person", e.target.value)} />
              <Input placeholder="Telefon" value={p.phone ?? ""} onChange={(e) => setP(i, "phone", e.target.value)} />
              <Input
                placeholder="Hasło"
                autoComplete="off"
                value={p.password ?? ""}
                onChange={(e) => setP(i, "password", e.target.value)}
              />
              <Input
                placeholder="Hasło pod przymusem"
                autoComplete="off"
                value={p.duressPassword ?? ""}
                onChange={(e) => setP(i, "duressPassword", e.target.value)}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Usuń osobę ${i + 1}`}
                onClick={() => setPersons((list) => list.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPersons((l) => [...l, { person: null, phone: null, password: null, duressPassword: null }])}
          >
            <Plus className="mr-1 h-3.5 w-3.5" /> Dodaj osobę
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {(
            [
              ["devicesWithSim", "Urządzenia z kartą SIM"],
              ["extraData3", "Dane dodatkowe 3"],
              ["extraData4", "Dane dodatkowe 4"],
              ["extraData5", "Dane dodatkowe 5"],
            ] as const
          ).map(([k, label]) => (
            <div key={k} className="space-y-1">
              <Label htmlFor={`cma-sec-${k}`}>{label}</Label>
              <Textarea
                id={`cma-sec-${k}`}
                rows={2}
                autoComplete="off"
                value={extra[k]}
                onChange={(e) => setExtra({ ...extra, [k]: e.target.value })}
              />
            </div>
          ))}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Anuluj
          </Button>
          <Button onClick={save} disabled={busy} data-testid="object-cma-secure-save">
            {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />} Zapisz
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
