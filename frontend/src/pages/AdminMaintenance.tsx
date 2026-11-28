import { useCallback, useEffect, useRef, useState } from "react";
import { Database, Download, Loader2, RefreshCw, Upload, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ErrorBox, SectionCard, Switch } from "@/components/admin-assistant/shared";
import { errMsg, useFlash } from "@/components/admin-assistant/helpers";
import {
  formatBytes,
  maintenanceAdminApi,
  notifyMaintenanceChanged,
  type MaintenanceAdminInfo,
} from "@/lib/maintenance";

const MESSAGE_MAX = 500;

/**
 * Administracja → Konserwacja: tryb prac serwisowych, ręczne pobranie i przywrócenie
 * bazy. Backend: src/routes/admin-maintenance.ts, opis: docs/MAINTENANCE-I-BACKUP.md.
 */
export function AdminMaintenance() {
  const [info, setInfo] = useState<MaintenanceAdminInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, flash] = useFlash(8000);

  const [file, setFile] = useState<File | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const d = await maintenanceAdminApi.info();
    setInfo(d);
    setMessage(d.maintenance.message);
  }, []);

  useEffect(() => {
    load().catch((e) => setLoadError(errMsg(e, "Nie udało się wczytać stanu")));
  }, [load]);

  const toggle = async (enabled: boolean) => {
    setSaving(true);
    setError(null);
    try {
      await maintenanceAdminApi.set(enabled, message);
      await load();
      notifyMaintenanceChanged();
      flash(enabled ? "Tryb maintenance włączony — zwykli użytkownicy widzą stronę prac serwisowych." : "Tryb maintenance wyłączony.");
    } catch (e) {
      setError(errMsg(e, "Nie udało się zmienić trybu"));
    } finally {
      setSaving(false);
    }
  };

  const saveMessage = async () => {
    if (!info) return;
    setSaving(true);
    setError(null);
    try {
      await maintenanceAdminApi.set(info.maintenance.enabled, message);
      await load();
      flash("Komunikat zapisany.");
    } catch (e) {
      setError(errMsg(e, "Nie udało się zapisać komunikatu"));
    } finally {
      setSaving(false);
    }
  };

  const confirmWord = info?.confirmWord ?? "PRZYWRÓĆ";
  const typedOk = typed.trim().toUpperCase() === confirmWord;

  const runRestore = async () => {
    if (!file || !typedOk) return;
    setRestoring(true);
    setRestoreError(null);
    setProgress(0);
    try {
      const r = await maintenanceAdminApi.restore(file, confirmWord, setProgress);
      setConfirmOpen(false);
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      flash(
        `Baza przywrócona (${formatBytes(r.sizeBytes)}). Kopia poprzedniej: ${r.backupFile}. Dociągnięte migracje: ${r.migrationsApplied}.` +
          (r.maintenanceAutoEnabled ? " Tryb maintenance włączono automatycznie — sprawdź dane i wyłącz go ręcznie." : "") +
          (r.sessionKept ? "" : " Twojego konta nie ma w przywróconej bazie — po odświeżeniu zaloguj się kontem z tej kopii.")
      );
      notifyMaintenanceChanged();
      await load().catch(() => {});
    } catch (e) {
      setRestoreError(errMsg(e, "Przywracanie nie powiodło się"));
      // Stan trybu mógł się zmienić także przy błędzie (auto-włączony i cofnięty albo —
      // po błędzie PO podmianie — zostawiony włączony): panel i baner mają pokazać
      // to, co jest na serwerze, a nie stan sprzed próby (bughunt 2026-11-A #2).
      notifyMaintenanceChanged();
      await load().catch(() => {});
    } finally {
      setRestoring(false);
      setProgress(null);
    }
  };

  if (loadError) {
    return (
      <div className="space-y-3">
        <ErrorBox>{loadError}</ErrorBox>
        <Button variant="outline" onClick={() => load().then(() => setLoadError(null)).catch((e) => setLoadError(errMsg(e, "Błąd")))}>
          <RefreshCw className="mr-1 h-4 w-4" /> Spróbuj ponownie
        </Button>
      </div>
    );
  }
  if (!info) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Wczytywanie…
      </div>
    );
  }

  const m = info.maintenance;
  const tooBig = file ? file.size > info.maxUploadMb * 1024 * 1024 : false;

  return (
    <div className="space-y-3 pb-24" data-testid="admin-maintenance">
      {error && <ErrorBox>{error}</ErrorBox>}
      {notice && (
        <div
          className="rounded-md border border-green-600/40 bg-green-600/10 px-3 py-2 text-sm text-green-700 dark:text-green-400"
          role="status"
          data-testid="maintenance-notice"
        >
          {notice}
        </div>
      )}

      <SectionCard
        id="tryb"
        title="Tryb maintenance (prace serwisowe)"
        description="Włączony blokuje całą aplikację dla wszystkich poza administratorami — CRM, panel technika, linki do zleceń, publiczny formularz i wtyczkę. Użytkownicy widzą stronę „Prace serwisowe”, która sama się odświeży po wyłączeniu trybu. Import poczty i wysyłka raportów czekają do końca prac."
      >
        <div className="flex flex-wrap items-center gap-3">
          <Switch
            id="maintenance-switch"
            checked={m.enabled}
            disabled={saving}
            onChange={(v) => void toggle(v)}
            label="Tryb maintenance"
          />
          <label htmlFor="maintenance-switch" className="text-sm font-medium">
            {m.enabled ? "Włączony" : "Wyłączony"}
          </label>
          {m.enabled && m.since && (
            <span className="text-xs text-muted-foreground">
              od {new Date(m.since).toLocaleString("pl-PL")}
              {m.by ? ` · ${m.by}` : ""}
            </span>
          )}
        </div>
        <div className="space-y-1.5">
          <label htmlFor="maintenance-message" className="text-sm font-medium">
            Komunikat dla użytkowników (opcjonalny)
          </label>
          <Textarea
            id="maintenance-message"
            data-testid="maintenance-message-input"
            value={message}
            maxLength={MESSAGE_MAX}
            rows={3}
            placeholder="Np. „Aktualizacja systemu — wracamy ok. 15:00.”"
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              {message.length} / {MESSAGE_MAX}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving || message === m.message}
              onClick={() => void saveMessage()}
            >
              Zapisz komunikat
            </Button>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        id="kopia"
        title="Pobierz bazę"
        description="Spójna kopia całej bazy SQLite (z bieżącymi zapisami) jako plik alfa-RRRR-MM-DD-GGmm.db. Plik zawiera WSZYSTKO — także hasła (w postaci skrótów), sesje i tokeny — przechowuj go jak hasło."
      >
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button asChild>
            <a href={maintenanceAdminApi.downloadUrl} download data-testid="maintenance-download">
              <Download className="mr-1 h-4 w-4" /> Pobierz bazę
            </a>
          </Button>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Database className="h-3.5 w-3.5" aria-hidden />
            {formatBytes(info.db.size)}
            {info.db.walSize > 0 ? ` + WAL ${formatBytes(info.db.walSize)}` : ""} · migracje w bazie:{" "}
            {info.db.migrations.applied} (w kodzie: {info.db.code.count})
          </span>
        </div>
      </SectionCard>

      <SectionCard
        id="przywracanie"
        title="Przywróć bazę z pliku"
        description={`Podmienia CAŁĄ bazę na wgrany plik. Przed podmianą bieżąca baza zawsze trafia do data/backups. Gdy tryb maintenance jest wyłączony, włączy się sam i zostanie włączony po przywróceniu — sprawdź dane i dopiero wtedy wpuść użytkowników. Starsza kopia zostanie podniesiona do bieżącej wersji migracji. Limit: ${info.maxUploadMb} MB. Załączniki (zdjęcia, pliki) leżą na dysku, a nie w bazie — przywrócenie ich nie cofa.`}
      >
        <div className="flex flex-wrap items-center gap-3">
          <Input
            ref={fileRef}
            type="file"
            accept=".db,.sqlite,.sqlite3,application/vnd.sqlite3,application/x-sqlite3"
            className="max-w-sm"
            data-testid="maintenance-restore-file"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setRestoreError(null);
            }}
          />
          <Button
            type="button"
            variant="destructive"
            disabled={!file || tooBig || restoring || info.restoreInProgress}
            onClick={() => {
              setTyped("");
              setRestoreError(null);
              setConfirmOpen(true);
            }}
            data-testid="maintenance-restore-open"
          >
            <Upload className="mr-1 h-4 w-4" /> Przywróć…
          </Button>
          {file && (
            <span className="text-xs text-muted-foreground">
              {file.name} · {formatBytes(file.size)}
              {tooBig && <span className="text-destructive"> — za duży (limit {info.maxUploadMb} MB)</span>}
            </span>
          )}
        </div>
        {restoreError && !confirmOpen && <ErrorBox>{restoreError}</ErrorBox>}
        {info.backups.length > 0 && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none">Kopie w data/backups ({info.backups.length})</summary>
            <p className="mt-2">
              Kopie robione automatycznie (przed przywróceniem, przed zasianiem katalogu). Aby wrócić do którejś z nich:
              pobierz ją, a potem wskaż pobrany plik powyżej w „Przywróć bazę z pliku”.
            </p>
            <ul className="mt-2 space-y-1 font-mono" data-testid="maintenance-backups">
              {info.backups.map((b) => (
                <li key={b.name} className="flex flex-wrap items-center gap-2">
                  <span>
                    {b.name} · {formatBytes(b.size)} · {new Date(b.mtime).toLocaleString("pl-PL")}
                  </span>
                  <Button asChild size="sm" variant="outline" className="h-6 px-2 font-sans text-xs">
                    <a
                      href={maintenanceAdminApi.backupDownloadUrl(b.name)}
                      download={b.name}
                      data-testid="maintenance-backup-download"
                      data-backup-name={b.name}
                    >
                      <Download className="mr-1 h-3.5 w-3.5" /> Pobierz
                    </a>
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </SectionCard>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(o) => {
          if (!o && !restoring) setConfirmOpen(false);
        }}
      >
        <AlertDialogContent data-testid="maintenance-restore-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <Wrench className="h-5 w-5 text-destructive" aria-hidden /> Przywrócić bazę z pliku?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Wszystkie dane w aplikacji zostaną zastąpione zawartością pliku <strong>{file?.name}</strong>. Zmiany
              wprowadzone po utworzeniu tej kopii znikną (bieżąca baza trafi do data/backups). Aby potwierdzić,
              wpisz <strong>{confirmWord}</strong>.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            autoFocus
            value={typed}
            disabled={restoring}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={confirmWord}
            aria-label="Słowo potwierdzenia"
            data-testid="maintenance-restore-word"
            onKeyDown={(e) => {
              if (e.key === "Enter" && typedOk && !restoring) void runRestore();
            }}
          />
          {progress !== null && (
            <div className="space-y-1 text-xs text-muted-foreground">
              <div className="h-1.5 w-full overflow-hidden rounded bg-muted">
                <div className="h-full bg-primary transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              {progress < 1 ? `Wysyłanie… ${Math.round(progress * 100)}%` : "Sprawdzanie i podmiana bazy…"}
            </div>
          )}
          {restoreError && <ErrorBox>{restoreError}</ErrorBox>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restoring}>Anuluj</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={!typedOk || restoring}
              onClick={() => void runRestore()}
              data-testid="maintenance-restore-submit"
            >
              {restoring ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Upload className="mr-1 h-4 w-4" />}
              Przywróć bazę
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
