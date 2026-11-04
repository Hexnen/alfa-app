import { useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { NIPField } from "./NIPField";
import { TechnicianAreaField } from "./technicians/TechnicianAreaField";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "./ui/dialog";
import type {
  HrEmployeeRef,
  PriceListGroup,
  Technician,
  TechnicianInput,
  TechnicianType,
} from "@/lib/api";

interface TechnicianFormProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (data: TechnicianInput) => Promise<void>;
  technician?: Technician | null;
  /** Cenniki do wyboru; pusta lista = pole „Cennik" pokazuje tylko główny. */
  priceLists?: PriceListGroup[];
  /** Pracownicy z kadr do powiązania; pusta lista = pole pokazuje tylko „bez powiązania". */
  employees?: HrEmployeeRef[];
}

export function TechnicianForm({
  open,
  onClose,
  onSubmit,
  technician,
  priceLists = [],
  employees = [],
}: TechnicianFormProps) {
  const [loading, setLoading] = useState(false);
  /** Ostrzeżenie z sekcji obszaru (E5): wpisane, a nieustawione miasto blokuje zapis. */
  const [areaWarning, setAreaWarning] = useState<string | null>(null);
  const [submitTried, setSubmitTried] = useState(false);
  const [formData, setFormData] = useState<TechnicianInput>({
    firstName: technician?.firstName || "",
    lastName: technician?.lastName || "",
    phone: technician?.phone || "",
    email: technician?.email || "",
    company: technician?.company || "",
    nip: technician?.nip || "",
    type: technician?.type || "internal",
    notes: technician?.notes || "",
    active: technician?.active ?? true,
    priceListId: technician?.priceListId ?? null,
    employeeId: technician?.employeeId ?? null,
    baseKind: technician?.baseKind ?? null,
    baseLabel: technician?.baseLabel ?? null,
    baseLat: technician?.baseLat ?? null,
    baseLng: technician?.baseLng ?? null,
    regions: technician?.regions ?? [],
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (areaWarning) {
      // Zapis wziąłby starą bazę, choć w polu widać inne miasto — nie zgadujemy.
      setSubmitTried(true);
      document.getElementById("tech-base-city")?.focus();
      return;
    }
    setLoading(true);
    try {
      await onSubmit(formData);
      onClose();
    } catch (error) {
      alert(error instanceof Error ? error.message : "Błąd zapisu technika");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {technician ? "Edytuj technika" : "Nowy technik"}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="tech-first-name">Imię</Label>
              <Input
                id="tech-first-name"
                value={formData.firstName}
                onChange={(e) =>
                  setFormData((p) => ({ ...p, firstName: e.target.value }))
                }
                placeholder="np. Dominik"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tech-last-name">Nazwisko *</Label>
              <Input
                id="tech-last-name"
                value={formData.lastName}
                onChange={(e) =>
                  setFormData((p) => ({ ...p, lastName: e.target.value }))
                }
                placeholder="np. Jaworski"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="tech-type">Typ</Label>
              <select
                id="tech-type"
                value={formData.type}
                onChange={(e) =>
                  setFormData((p) => ({
                    ...p,
                    type: e.target.value as TechnicianType,
                  }))
                }
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                <option value="internal">Wewnętrzny</option>
                <option value="external">Zewnętrzny</option>
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tech-phone">Telefon</Label>
              <Input
                id="tech-phone"
                value={formData.phone || ""}
                onChange={(e) =>
                  setFormData((p) => ({ ...p, phone: e.target.value }))
                }
                placeholder="np. 600 100 200"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="tech-email">E-mail</Label>
            <Input
              id="tech-email"
              type="email"
              value={formData.email || ""}
              onChange={(e) =>
                setFormData((p) => ({ ...p, email: e.target.value }))
              }
              placeholder="np. jan@firma.pl"
            />
          </div>

          {/* NIP technika (zwykle podwykonawca na własnej działalności) — po wpisaniu
              wyszukiwarka podpowiada nazwę firmy z wykazu VAT MF. Bazy kontrahentów
              nie sprawdzamy: technik to nie klient, a dostępu do tego modułu może nie być. */}
          <NIPField
            value={formData.nip || ""}
            onChange={(nip) => setFormData((p) => ({ ...p, nip }))}
            onCompanyFound={(company) =>
              setFormData((p) => ({ ...p, company: company.name || p.company }))
            }
            label="NIP"
            required={false}
            checkExisting={false}
            id="tech-nip"
          />

          <div className="space-y-2">
            <Label htmlFor="tech-company">Firma</Label>
            <Input
              id="tech-company"
              value={formData.company || ""}
              onChange={(e) =>
                setFormData((p) => ({ ...p, company: e.target.value }))
              }
              placeholder="np. Serwis-Tech sp. z o.o."
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="tech-price-list">Cennik</Label>
            <select
              id="tech-price-list"
              data-testid="tech-price-list"
              value={formData.priceListId ?? ""}
              onChange={(e) =>
                setFormData((p) => ({
                  ...p,
                  priceListId: e.target.value ? Number(e.target.value) : null,
                }))
              }
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">Główny (domyślny)</option>
              {priceLists
                .filter((l) => !l.isDefault)
                .filter((l) => l.active || l.id === technician?.priceListId)
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                    {l.active ? "" : " (nieaktywny)"}
                  </option>
                ))}
            </select>
            <p className="text-xs text-muted-foreground">
              Cennik podpowiadany przy wycenach dla tego technika.
            </p>
          </div>

          {/* Powiązanie z kartoteką kadrową — technik i pracownik kadr to dotąd
              były dwa osobne rekordy, choć część osób figuruje w obu. */}
          <div className="space-y-2">
            <Label htmlFor="tech-employee">Pracownik w kadrach</Label>
            <select
              id="tech-employee"
              data-testid="tech-employee"
              value={formData.employeeId ?? ""}
              onChange={(e) =>
                setFormData((p) => ({
                  ...p,
                  employeeId: e.target.value ? Number(e.target.value) : null,
                }))
              }
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">— bez powiązania (spoza listy płac) —</option>
              {employees
                .filter((e) => e.active || e.id === technician?.employeeId)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.fullName}
                    {e.active ? "" : " (nieaktywny)"}
                  </option>
                ))}
            </select>
            <p className="text-xs text-muted-foreground">
              Powiąż, jeśli technik jest na liście płac. Podwykonawcę na własnej
              działalności zostaw bez powiązania.
            </p>
          </div>

          {/* Baza + zakres województw — z tego korzysta podzakładka „Mapa techników”. */}
          <TechnicianAreaField
            value={{
              baseKind: formData.baseKind ?? null,
              baseLabel: formData.baseLabel ?? null,
              baseLat: formData.baseLat ?? null,
              baseLng: formData.baseLng ?? null,
              regions: formData.regions ?? [],
            }}
            onChange={(patch) => setFormData((p) => ({ ...p, ...patch }))}
            onPendingChange={setAreaWarning}
          />

          <div className="space-y-2">
            <Label htmlFor="tech-notes">Notatka</Label>
            <Textarea
              id="tech-notes"
              value={formData.notes || ""}
              onChange={(e) =>
                setFormData((p) => ({ ...p, notes: e.target.value }))
              }
              rows={2}
            />
          </div>

          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={formData.active ?? true}
              onChange={(e) =>
                setFormData((p) => ({ ...p, active: e.target.checked }))
              }
              className="h-4 w-4 accent-primary"
            />
            Aktywny
          </label>

          {submitTried && areaWarning && (
            <p className="text-sm text-destructive" role="alert" data-testid="tech-form-area-warning">
              {areaWarning}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Anuluj
            </Button>
            <Button type="submit" disabled={loading || !formData.lastName.trim()}>
              {loading
                ? "Zapisywanie…"
                : technician
                  ? "Zapisz zmiany"
                  : "Dodaj"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
