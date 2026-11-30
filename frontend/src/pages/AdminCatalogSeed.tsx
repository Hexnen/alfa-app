import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCheck,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  PackagePlus,
  RefreshCw,
  Save,
  Sprout,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ErrorBox, Field, SectionCard, Tile } from "@/components/admin-assistant/shared";
import { errMsg, useFlash } from "@/components/admin-assistant/helpers";
import { maintenanceAdminApi } from "@/lib/maintenance";
import {
  adminCatalogSeedApi,
  adminCompanyApi,
  servicesApi,
  warehouseApi,
  type CatalogReview,
  type CatalogSeedReport,
  type CatalogSeedSettings,
  type CatalogSeedStatus,
} from "@/lib/api";

const zl = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "—"
    : `${n.toLocaleString("pl-PL", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} zł`;
const dt = (iso: string) => {
  // activity_log zapisuje „RRRR-MM-DD GG:MM:SS” w UTC (bez strefy).
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("pl-PL");
};
const pkgPrice = (p: { oneTime: number; monthly: number }) =>
  [p.oneTime ? zl(p.oneTime) : "", p.monthly ? `${zl(p.monthly)}/mies.` : ""].filter(Boolean).join(" + ") || "0 zł";

/**
 * Administracja → Katalog startowy: zasianie towarów, usług i pakietów z ofert V-Tools
 * bez terminala. Backend: src/routes/admin-catalog-seed.ts, opis: docs/SEED-KATALOG-VTOOLS.md.
 */
export function AdminCatalogSeed() {
  const [plan, setPlan] = useState<CatalogSeedReport | null>(null);
  const [status, setStatus] = useState<CatalogSeedStatus | null>(null);
  const [review, setReview] = useState<CatalogReview | null>(null);
  /** „Potwierdź” na miejscu (bugfixy po 1.26.2): klucz trwającego potwierdzenia i błąd przy pozycji. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<{ key: string; text: string } | null>(null);
  const [settings, setSettings] = useState<CatalogSeedSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [result, setResult] = useState<CatalogSeedReport | null>(null);

  const [markup, setMarkup] = useState("");
  const [minMargin, setMinMargin] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [notice, flash] = useFlash(6000);

  const applySettings = useCallback((s: CatalogSeedSettings) => {
    setSettings(s);
    setMarkup(String(s.warehouseMarkup));
    setMinMargin(String(s.minMarginPct));
  }, []);

  const load = useCallback(async () => {
    const d = await adminCatalogSeedApi.plan();
    setPlan(d.plan);
    setStatus(d.status);
    setReview(d.review);
    applySettings(d.settings);
  }, [applySettings]);

  useEffect(() => {
    load().catch((e) => setLoadError(errMsg(e, "Nie udało się przygotować podglądu")));
  }, [load]);

  // Lista „do przejrzenia” liczona na żywo: po powrocie z edycji towaru w innej
  // karcie odświeżamy ją bez przeładowania strony.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      adminCatalogSeedApi
        .review()
        .then((d) => setReview(d.review))
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  const runApply = async () => {
    setApplying(true);
    setApplyError(null);
    try {
      const d = await adminCatalogSeedApi.apply();
      setResult(d.report);
      setStatus(d.status);
      setReview(d.review);
      applySettings(d.settings);
      setConfirmOpen(false);
      // Plan po zasianiu = „nic do dodania”.
      await load().catch(() => {});
    } catch (e) {
      setApplyError(errMsg(e, "Zasianie nie powiodło się — nic nie zapisano"));
    } finally {
      setApplying(false);
    }
  };

  const parsePct = (s: string) => {
    const n = parseFloat(s.replace(",", "."));
    return Number.isFinite(n) ? n : null;
  };

  const saveSettings = async () => {
    const m = parsePct(markup);
    const g = parsePct(minMargin);
    if (m === null || g === null) {
      setSettingsError("Wpisz liczby (np. 30 i 20).");
      return;
    }
    setSavingSettings(true);
    setSettingsError(null);
    try {
      await adminCompanyApi.updateSettings({ warehouseMarkup: m, minMarginPct: g });
      const d = await adminCatalogSeedApi.review();
      setReview(d.review);
      applySettings(d.settings);
      flash("Zapisano narzut i próg marży.");
    } catch (e) {
      setSettingsError(errMsg(e, "Nie udało się zapisać ustawień"));
    } finally {
      setSavingSettings(false);
    }
  };

  if (loadError) {
    return (
      <div className="space-y-3">
        <ErrorBox>{loadError}</ErrorBox>
        <Button
          variant="outline"
          onClick={() =>
            load()
              .then(() => setLoadError(null))
              .catch((e) => setLoadError(errMsg(e, "Błąd")))
          }
        >
          <RefreshCw className="mr-1 h-4 w-4" /> Spróbuj ponownie
        </Button>
      </div>
    );
  }
  if (!plan || !status || !review || !settings) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Przygotowuję podgląd katalogu…
      </div>
    );
  }
  /** Kopia sprzed zasiania do cofnięcia: z raportu świeżego zasiania albo z dziennika (gdy plik jest na serwerze). */
  const undoBackup = result?.backupFile ?? status.lastRun?.backupFile ?? null;

  const addT = plan.towary.added.length;
  const addU = plan.uslugi.added.length;
  const addP = plan.pakiety.added.length;
  const total = addT + addU + addP;
  const skipped = plan.towary.skipped.length + plan.uslugi.skipped.length + plan.pakiety.skipped.length;
  const deletedSkipped = [...plan.towary.skipped, ...plan.uslugi.skipped, ...plan.pakiety.skipped].filter((s) => s.deleted).length;
  const nothingToAdd = total === 0;
  const activeP = plan.pakiety.added.filter((p) => p.active).length;
  const dirtySettings =
    parsePct(markup) !== settings.warehouseMarkup || parsePct(minMargin) !== settings.minMarginPct;

  return (
    <div className="space-y-3 pb-24" data-testid="admin-catalog-seed">
      {notice && (
        <div
          className="rounded-md border border-green-600/40 bg-green-600/10 px-3 py-2 text-sm text-green-700 dark:text-green-400"
          role="status"
        >
          {notice}
        </div>
      )}

      {/* --- Raport świeżego zasiania ------------------------------------------ */}
      {result && (
        <div
          className="space-y-1.5 rounded-md border border-green-600/40 bg-green-600/10 px-4 py-3 text-sm"
          role="status"
          data-testid="catalog-seed-result"
        >
          <div className="flex items-center gap-2 font-medium text-green-700 dark:text-green-400">
            <CheckCircle2 className="h-4 w-4" aria-hidden /> Katalog zasiany
          </div>
          <p>
            Dodano: <strong>{result.towary.added.length}</strong> towarów, <strong>{result.uslugi.added.length}</strong>{" "}
            usług i <strong>{result.pakiety.added.length}</strong> pakietów ofertowych. Istniejące pozycje nie zostały
            zmienione.
          </p>
          {result.backupFile && (
            <div className="flex flex-wrap items-center gap-2">
              <span>
                Kopia bazy sprzed zasiania: <span className="font-mono text-xs">{result.backupFile}</span> (na serwerze,
                także na liście w{" "}
                <Link to="/admin/konserwacja" className="text-primary underline underline-offset-2">
                  Konserwacji
                </Link>
                ).
              </span>
              <BackupDownloadButton name={result.backupFile} testId="catalog-seed-result-backup" />
            </div>
          )}
          <p>Teraz przejdź listę „Do przejrzenia” poniżej i ustaw narzut oraz próg marży.</p>
        </div>
      )}

      {/* --- Stan ---------------------------------------------------------------- */}
      {nothingToAdd ? (
        <div
          className="flex items-start gap-2 rounded-md border border-green-600/40 bg-green-600/10 px-4 py-3 text-sm"
          data-testid="catalog-seed-done"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden />
          <div>
            <div className="font-medium">Katalog startowy jest już w aplikacji — nie ma nic do dodania.</div>
            {status.lastRun ? (
              <div className="text-muted-foreground">
                Zasiany {dt(status.lastRun.at)}
                {status.lastRun.by ? ` przez ${status.lastRun.by}` : ""}.
              </div>
            ) : (
              <div className="text-muted-foreground">
                Wszystkie towary, usługi i pakiety z katalogu są już w magazynie i ofertach.
              </div>
            )}
          </div>
        </div>
      ) : (
        <SectionCard
          id="co-to"
          title="Katalog startowy z ofert V-Tools"
          description="Jednorazowe założenie w aplikacji towarów, usług i gotowych pakietów ofertowych, które do tej pory żyły w ofertach V-Tools. Poniżej podgląd — na tym etapie nic się nie zapisuje."
        >
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>Towary trafiają do magazynu bez stanów (ilość 0) — to tylko kartoteki z cenami.</li>
            <li>Pozycje, które już są w aplikacji, zostają pominięte i nie są zmieniane.</li>
            <li>
              Pakiety 1–5 będą od razu dostępne w ofertach; 6–10 to szkice (wyłączone) — do przejrzenia i włączenia.
            </li>
            <li>Ceny dostaną żółtą kropkę „do odświeżenia”, bo pochodzą z ofert, a nie z cennika dostawcy.</li>
          </ul>
        </SectionCard>
      )}

      {/* --- Podgląd ------------------------------------------------------------- */}
      <SectionCard
        id="podglad"
        title={nothingToAdd ? "Zawartość katalogu" : "Podgląd: co zostanie dodane"}
        description={
          nothingToAdd
            ? "Wszystkie pozycje katalogu są już w aplikacji."
            : "Policzone na aktualnych danych, dokładnie tak, jak przy zapisie."
        }
      >
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="catalog-seed-tiles">
          <Tile label="Towary do dodania" value={String(addT)} sub={`z ${plan.meta.data.towary} w katalogu`} />
          <Tile label="Usługi do dodania" value={String(addU)} sub={`z ${plan.meta.data.uslugi} w katalogu`} />
          <Tile
            label="Pakiety do dodania"
            value={String(addP)}
            sub={addP ? `${activeP} aktywne, ${addP - activeP} szkice` : `z ${plan.meta.data.pakiety} w katalogu`}
          />
          <Tile
            label={nothingToAdd ? "Już w aplikacji" : "Pominięte (już są)"}
            value={String(skipped)}
            sub="nie będą zmieniane"
          />
        </div>

        {addT > 0 && (
          <details className="rounded-md border text-sm" data-testid="catalog-seed-items">
            <summary className="cursor-pointer select-none px-3 py-2 font-medium">Towary ({addT})</summary>
            <div className="overflow-x-auto border-t">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-medium">Nazwa</th>
                    <th className="px-3 py-1.5 text-right font-medium">Zakup</th>
                    <th className="px-3 py-1.5 text-right font-medium">Sprzedaż</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.towary.added.map((t) => (
                    <tr key={t.klucz} className="border-t">
                      <td className="px-3 py-1.5">
                        <div>{t.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {[t.category, t.sku].filter(Boolean).join(" · ")}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{zl(t.purchasePrice)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{zl(t.salePrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}

        {addU > 0 && (
          <details className="rounded-md border text-sm" data-testid="catalog-seed-services">
            <summary className="cursor-pointer select-none px-3 py-2 font-medium">Usługi ({addU})</summary>
            <div className="overflow-x-auto border-t">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-medium">Nazwa</th>
                    <th className="px-3 py-1.5 text-right font-medium">Koszt</th>
                    <th className="px-3 py-1.5 text-right font-medium">Cena</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.uslugi.added.map((u) => (
                    <tr key={u.klucz} className="border-t">
                      <td className="px-3 py-1.5">
                        <div>{u.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {u.billing === "monthly" ? "abonament miesięczny" : "jednorazowo"} · za {u.unit}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{zl(u.cost)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{zl(u.price)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}

        {addP > 0 && (
          <details className="rounded-md border text-sm" data-testid="catalog-seed-packages">
            <summary className="cursor-pointer select-none px-3 py-2 font-medium">Pakiety ofertowe ({addP})</summary>
            <ul className="divide-y border-t">
              {plan.pakiety.added.map((p) => (
                <li key={p.key} className="px-3 py-2">
                  <details>
                    <summary className="flex cursor-pointer select-none flex-wrap items-center gap-2">
                      <span className="font-medium">{p.name}</span>
                      {p.active ? (
                        <Badge variant="secondary">aktywny</Badge>
                      ) : (
                        <Badge variant="outline">szkic — wyłączony</Badge>
                      )}
                      <span className="ml-auto tabular-nums text-muted-foreground">{pkgPrice(p)}</span>
                    </summary>
                    <div className="mt-2 space-y-2 text-xs">
                      {p.description && <p className="text-muted-foreground">{p.description}</p>}
                      {p.params.length > 0 && (
                        <p className="text-muted-foreground">
                          Cena przy: {p.params.map((d) => `${d.label} = ${d.default}`).join(", ")}
                          {p.cost !== null ? ` · koszt ${zl(p.cost)}` : ""}
                        </p>
                      )}
                      <div className="overflow-x-auto">
                        <table className="w-full">
                          <tbody>
                            {p.lines.map((l, i) => (
                              <tr key={i} className="border-t">
                                <td className="py-1 pr-2">
                                  {l.name}
                                  {l.rule && <span className="text-muted-foreground"> · ilość: {l.rule}</span>}
                                </td>
                                <td className="whitespace-nowrap py-1 pr-2 text-right tabular-nums">
                                  {l.qty.toLocaleString("pl-PL")} {l.unit}
                                </td>
                                <td className="whitespace-nowrap py-1 text-right tabular-nums">
                                  {zl(l.unitPrice)}
                                  {l.billing === "monthly" ? "/mies." : ""}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          </details>
        )}

        {skipped > 0 && (
          <details className="rounded-md border text-sm" data-testid="catalog-seed-skipped">
            <summary className="cursor-pointer select-none px-3 py-2 font-medium">
              Pominięte — już są w aplikacji ({skipped})
              {deletedSkipped > 0 && (
                <span className="ml-1 font-normal text-amber-700 dark:text-amber-400" data-testid="catalog-seed-skipped-deleted">
                  · w tym usunięte ręcznie po zasianiu: {deletedSkipped} (nie wracają)
                </span>
              )}
            </summary>
            <ul className="space-y-1 border-t px-3 py-2 text-xs text-muted-foreground">
              {[...plan.towary.skipped, ...plan.uslugi.skipped].map((s) => (
                <li key={s.klucz} className={s.deleted ? "text-amber-700 dark:text-amber-400" : undefined}>
                  <span className="text-foreground">{s.name}</span> — {s.reason}
                </li>
              ))}
              {plan.pakiety.skipped.map((s) => (
                <li key={s.key} className={s.deleted ? "text-amber-700 dark:text-amber-400" : undefined}>
                  <span className="text-foreground">{s.name}</span> — {s.reason}
                </li>
              ))}
            </ul>
          </details>
        )}

        {!nothingToAdd && plan.warnings.length > 0 && (
          <details className="rounded-md border border-amber-500/40 bg-amber-500/5 text-sm">
            <summary className="flex cursor-pointer select-none items-center gap-2 px-3 py-2 font-medium">
              <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden /> Uwagi ({plan.warnings.length})
            </summary>
            <ul className="list-disc space-y-1 border-t border-amber-500/30 py-2 pl-8 pr-3 text-xs">
              {plan.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </details>
        )}
      </SectionCard>

      {/* --- Zasianie ------------------------------------------------------------ */}
      {!nothingToAdd && (
        <SectionCard
          id="zasiej"
          title="Zasiej katalog"
          description="Przed zapisem aplikacja sama robi kopię całej bazy na serwerze. Wszystko zapisuje się naraz — albo całość, albo nic."
        >
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>
              Zalecane: pobierz teraz własną kopię bazy na swój komputer. Kopię, którą aplikacja robi sama tuż przed
              zasianiem, też pobierzesz po fakcie (z raportu poniżej albo z Konserwacji) — ale własna kopia nie zależy od
              tego, czy plik na serwerze przetrwa.{" "}
              <Button asChild size="sm" variant="outline" className="ml-1 mt-1">
                <a href={maintenanceAdminApi.downloadUrl} download data-testid="catalog-seed-download">
                  <Download className="mr-1 h-4 w-4" /> Pobierz kopię bazy
                </a>
              </Button>
            </li>
            <li>
              Kliknij „Zasiej katalog” i potwierdź.{" "}
              <Button
                type="button"
                size="sm"
                className="ml-1 mt-1"
                disabled={applying || status.running}
                onClick={() => {
                  setApplyError(null);
                  setConfirmOpen(true);
                }}
                data-testid="catalog-seed-open"
              >
                <Sprout className="mr-1 h-4 w-4" /> Zasiej katalog
              </Button>
            </li>
          </ol>
          {applyError && !confirmOpen && <ErrorBox>{applyError}</ErrorBox>}
        </SectionCard>
      )}

      {/* --- Do przejrzenia ------------------------------------------------------ */}
      <SectionCard
        id="do-przejrzenia"
        title="Do przejrzenia po zasianiu"
        description={`Pozycje, których ceny lub opis z ofert V-Tools trzeba sprawdzić. Lista liczy się na bieżąco: pozycja znika, gdy problem zostanie poprawiony (pozycje „do potwierdzenia” — przyciskiem „Potwierdź” albo po zapisaniu w edycji). Próg marży: ${review.marginThreshold}%.`}
      >
        {review.seeded === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="catalog-review-empty">
            Lista pojawi się po zasianiu katalogu ({review.total} pozycji do sprawdzenia).
          </p>
        ) : review.open.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400" data-testid="catalog-review-clear">
            <CheckCircle2 className="h-4 w-4" aria-hidden /> Wszystko przejrzane — nic nie czeka.
          </p>
        ) : (
          <>
            <p className="text-sm" data-testid="catalog-review-count">
              Zostało <strong>{review.open.length}</strong> z {review.seeded}.
            </p>
            <ul className="divide-y rounded-md border" data-testid="catalog-review-list">
              {review.open.map((e) => (
                <li
                  key={`${e.type}-${e.id}`}
                  className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:flex-wrap sm:items-start"
                  data-testid={`catalog-review-${e.type}-${e.id}`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="shrink-0">
                        {e.type === "item" ? "Towar" : "Usługa"}
                      </Badge>
                      <span className="font-medium">{e.name}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {e.problems.map((p) => (
                        <span
                          key={p}
                          className="rounded bg-red-500/10 px-1.5 py-0.5 text-xs text-red-700 dark:text-red-400"
                        >
                          {p}
                        </span>
                      ))}
                      {e.confirmOnly && (
                        <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-400">
                          Do potwierdzenia
                        </span>
                      )}
                    </div>
                    {e.note && <p className="text-xs text-muted-foreground">{e.note}</p>}
                    <p className="text-xs tabular-nums text-muted-foreground">
                      {e.type === "item"
                        ? `Zakup ${zl(e.purchasePrice)} · sprzedaż ${zl(e.salePrice)} / ${e.unit}`
                        : `Koszt ${zl(e.cost)} · cena ${zl(e.price)} / ${e.unit}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2 self-start">
                    {/* „Potwierdź” tylko bez twardego problemu: to akcja „Cena aktualna —
                        potwierdź” z Magazynu/Usług (data ceny odświeżona, kwoty bez zmian,
                        wpis w dzienniku), a zapis kartoteki zdejmuje pozycję z listy. */}
                    {e.confirmOnly && (
                      <Button
                        size="sm"
                        disabled={confirming !== null}
                        data-testid="catalog-review-confirm"
                        onClick={async () => {
                          const key = `${e.type}-${e.id}`;
                          setConfirming(key);
                          setConfirmError(null);
                          try {
                            if (e.type === "item") await warehouseApi.confirmItemPrice(e.id);
                            else await servicesApi.confirmPrice(e.id);
                            const d = await adminCatalogSeedApi.review();
                            setReview(d.review);
                            flash(`Potwierdzono: ${e.name}`);
                          } catch (err) {
                            setConfirmError({ key, text: errMsg(err, "Nie udało się potwierdzić") });
                          } finally {
                            setConfirming(null);
                          }
                        }}
                      >
                        {confirming === `${e.type}-${e.id}` ? (
                          <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                        ) : (
                          <CheckCheck className="mr-1 h-4 w-4" />
                        )}
                        Potwierdź
                      </Button>
                    )}
                    <Button asChild size="sm" variant="outline">
                      <Link to={e.link} data-testid="catalog-review-link">
                        <ExternalLink className="mr-1 h-4 w-4" /> Otwórz do edycji
                      </Link>
                    </Button>
                  </div>
                  {confirmError?.key === `${e.type}-${e.id}` && (
                    <p role="alert" className="text-xs text-destructive sm:basis-full">
                      {confirmError.text}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </SectionCard>

      {/* --- Narzut i próg ------------------------------------------------------- */}
      <SectionCard
        id="narzut"
        title="Narzut domyślny i próg minimalnej marży"
        description="Te same ustawienia co w Administracja → Firma. Katalog ich nie zmienia — ustaw je tutaj po zasianiu."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="seed-markup"
            label="Narzut na towary z magazynu (%)"
            description={`Z niego liczy się cena sprzedaży towaru, który nie ma własnej. Podpowiedź z analizy ofert: ${settings.recommended.warehouseMarkup}%.`}
          >
            <Input
              id="seed-markup"
              data-testid="catalog-seed-markup"
              inputMode="decimal"
              className="tabular-nums"
              value={markup}
              onChange={(e) => setMarkup(e.target.value)}
            />
          </Field>
          <Field
            id="seed-min-margin"
            label="Minimalna marża (%)"
            description={`Pozycje i oferty poniżej progu świecą na czerwono; 0 = bez ostrzeżeń. Podpowiedź: ${settings.recommended.minMarginPct}%.`}
          >
            <Input
              id="seed-min-margin"
              data-testid="catalog-seed-min-margin"
              inputMode="decimal"
              className="tabular-nums"
              value={minMargin}
              onChange={(e) => setMinMargin(e.target.value)}
            />
          </Field>
        </div>
        {settingsError && <ErrorBox>{settingsError}</ErrorBox>}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            disabled={savingSettings || !dirtySettings}
            onClick={() => void saveSettings()}
            data-testid="catalog-seed-settings-save"
          >
            {savingSettings ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}
            Zapisz
          </Button>
          <span className="text-xs text-muted-foreground">
            Teraz: narzut {settings.warehouseMarkup}%, próg marży {settings.minMarginPct}%.
          </span>
        </div>
      </SectionCard>

      {/* --- Cofanie ------------------------------------------------------------- */}
      <SectionCard id="cofanie" title="Jak cofnąć zasianie">
        <div className="space-y-2 text-sm" data-testid="catalog-seed-undo">
          <p className="flex items-start gap-2">
            <Undo2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span>Cofnięcie to przywrócenie całej bazy z kopii sprzed zasiania — w całości z panelu, bez terminala:</span>
          </p>
          <ol className="list-decimal space-y-2 pl-11">
            <li>
              Pobierz kopię sprzed zasiania na swój komputer
              {undoBackup ? (
                <>
                  {" "}
                  (<span className="font-mono text-xs">{undoBackup}</span>):{" "}
                  <BackupDownloadButton name={undoBackup} testId="catalog-seed-undo-backup" />
                </>
              ) : (
                <> — albo własną kopię pobraną przed zasianiem (krok 1 powyżej), albo kopię z listy w Konserwacji.</>
              )}
            </li>
            <li>
              Wejdź w{" "}
              <Link to="/admin/konserwacja#przywracanie" className="text-primary underline underline-offset-2">
                Administracja → Konserwacja
              </Link>
              , sekcja „Przywróć bazę z pliku”.
            </li>
            <li>Wskaż pobrany plik, kliknij „Przywróć…” i potwierdź, przepisując słowo z okna.</li>
            <li>
              Po przywróceniu sprawdź dane (katalog wróci do stanu sprzed zasiania) i wyłącz tryb prac serwisowych w
              Konserwacji.
            </li>
          </ol>
          <p className="text-muted-foreground">
            Przywrócenie cofa wszystko, co zapisano po zrobieniu kopii, nie tylko katalog — jeśli w ogóle, zrób to od
            razu. Bieżąca baza przed podmianą sama trafia do kopii na serwerze, więc i ten krok da się odwrócić.
          </p>
        </div>
      </SectionCard>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(o) => {
          if (!o && !applying) setConfirmOpen(false);
        }}
      >
        <AlertDialogContent data-testid="catalog-seed-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <PackagePlus className="h-5 w-5 text-primary" aria-hidden /> Zasiać katalog startowy?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  Zostanie dodanych <strong className="text-foreground">{total}</strong> pozycji: {addT} towarów (bez
                  stanów), {addU} usług i {addP} pakietów ofertowych ({activeP} aktywnych, {addP - activeP} wyłączonych
                  szkiców).
                </p>
                <p>
                  {skipped > 0
                    ? `${skipped} pozycji już jest w aplikacji — zostaną pominięte. `
                    : ""}
                  Istniejące towary, usługi i pakiety nie są zmieniane ani usuwane.
                </p>
                <p>Przed zapisem aplikacja zrobi kopię całej bazy na serwerze.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {applyError && <ErrorBox>{applyError}</ErrorBox>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={applying}>Anuluj</AlertDialogCancel>
            <Button type="button" disabled={applying} onClick={() => void runApply()} data-testid="catalog-seed-submit">
              {applying ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Sprout className="mr-1 h-4 w-4" />}
              Zasiej katalog
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Pobranie konkretnej kopii z data/backups (trasa Konserwacji, tylko admin). */
function BackupDownloadButton({ name, testId }: { name: string; testId: string }) {
  return (
    <Button asChild size="sm" variant="outline" className="mt-1">
      <a href={maintenanceAdminApi.backupDownloadUrl(name)} download={name} data-testid={testId} data-backup-name={name}>
        <Download className="mr-1 h-4 w-4" /> Pobierz kopię sprzed zasiania
      </a>
    </Button>
  );
}
