import { useState } from "react";
import {
  lookupPublicCompanyByNip,
  submitPublicOrderIntake,
  type PublicCompanyData,
  type PublicOrderIntakeInput,
} from "@/lib/api";
import { autoFormatNIP, normalizeNIP, validateNIP } from "@/lib/nip";
import {
  FIELD_STEP,
  INVOICE_ISSUERS,
  NUMBER_FIELDS,
  OBJECT_KINDS,
  fieldFromServerError,
  servicesFromAnswers,
  startDateWarning,
  useOrderIntakeDraft,
  useOrderIntakeWizard,
  validateStep,
  validateSteps,
  type OrderIntakeFormState,
  type OrderIntakeStep,
  type StepValidation,
} from "@/lib/orderIntakeSteps";
import { AMOUNT_RULES, COUNT_RULES, MONTHS_RULES, numberFieldValue } from "@/lib/numberField";
import { LocationPicker } from "@/components/LocationPicker";
import { DecimalField } from "@/components/DecimalField";
import { todayIsoLocal } from "@/lib/utils";
import "./PublicOrderForm.css";

const LOGO_URL =
  "https://alfagroup.com.pl/wp-content/uploads/2023/07/alfagroup_logo_navbar.png";

/** A1 (ankieta 2026-11-28): tekst pola przez wspólny parser — „1,5”, „1 234,56”; śmieci blokuje krok, nie serwer. */
const num = (v: string): number | undefined => numberFieldValue(v);
/** Publiczny formularz nie ma linii „w tym GI/OFI” — walidujemy tylko jego pola liczbowe. */
const PUBLIC_NUMBER_KEYS = NUMBER_FIELDS.map((f) => f.key).filter((k) => k !== "monthlyGi" && k !== "monthlyOfi");
/*
 * R8 (retest ankiety 2026-11-28): JEDNA reguła daty z serwerem. Backend zgłoszenia publicznego CELOWO odrzuca start
 * ponad 30 dni wstecz (`PUBLIC_START_MAX_DAYS_BACK` w src/routes/public.ts — literówka albo nadużycie anonimowego
 * formularza), więc tu to BŁĄD kroku z tym samym brzmieniem i datą po polsku — a nie ostrzeżenie, po którym
 * „Wyślij” kończyło się 400. Formularz wewnętrzny zostaje przy ostrzeżeniu (A12) — tam serwer datę przyjmuje.
 */
const PUBLIC_START_MAX_DAYS_BACK = 30;
function publicStartDateError(v: string, label: string): string | null {
  const t = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(`${todayIsoLocal()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - PUBLIC_START_MAX_DAYS_BACK);
  const min = d.toISOString().slice(0, 10);
  if (t >= min) return null;
  return `${label}: najwcześniej ${min.slice(8, 10)}.${min.slice(5, 7)}.${min.slice(0, 4)} (maks. ${PUBLIC_START_MAX_DAYS_BACK} dni wstecz). Wcześniejszy start opisz w uwagach — ustali go biuro.`;
}
const validatePublicStep = (step: OrderIntakeStep, f: OrderIntakeFormState): StepValidation => {
  const r = validateStep(step, f, PUBLIC_NUMBER_KEYS);
  if (!r.ok || step.id !== "terms") return r;
  const fail = (field: keyof OrderIntakeFormState, message: string): StepValidation => ({ ok: false, field, message, stepId: step.id });
  const inst = f.isCameraInstallation ? publicStartDateError(f.installationStartDate, "Data rozpoczęcia montażu") : null;
  if (inst) return fail("installationStartDate", inst);
  const start = publicStartDateError(f.serviceStartDate, "Data rozpoczęcia usługi");
  if (start) return fail("serviceStartDate", start);
  return r;
};

const req = <span className="zdw-req">*</span>;


/** Yes/no segmented toggle, blue-theme flavour. */
function YesNoToggle({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="zdw-seg">
      <button
        type="button"
        className={`zdw-seg-btn${value ? " on" : ""}`}
        onClick={() => onChange(true)}
      >
        Tak
      </button>
      <button
        type="button"
        className={`zdw-seg-btn${!value ? " on" : ""}`}
        onClick={() => onChange(false)}
      >
        Nie
      </button>
    </div>
  );
}

export function PublicOrderForm() {
  const [form, setForm, clearDraft] = useOrderIntakeDraft("zdwPublicOrderDraft");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [orderNumber, setOrderNumber] = useState<string | null>(null);
  /** A9/U3: pole z błędem — ramka, komunikat pod polem, przejście do kroku. */
  const [fieldError, setFieldError] = useState<{ field: keyof OrderIntakeFormState; message: string } | null>(null);
  /** A6: adres z pinezki przy ręcznie poprawionym adresie — propozycja zamiast nadpisania. */
  const [geoAddress, setGeoAddress] = useState<{ address: string; city: string } | null>(null);

  // Wyszukiwarka firm po NIP (wykaz VAT MF). Trasa publiczna jest ostro
  // limitowana, więc pytamy wyłącznie po kliknięciu przycisku.
  const [company, setCompany] = useState<PublicCompanyData | null>(null);
  const [companyLoading, setCompanyLoading] = useState(false);
  const [companyMsg, setCompanyMsg] = useState<string | null>(null);

  const wizard = useOrderIntakeWizard(form);

  const nipReady = validateNIP(form.payerNip);

  const set = <K extends keyof OrderIntakeFormState>(
    key: K,
    value: OrderIntakeFormState[K]
  ) => {
    setFieldError((cur) => (cur?.field === key ? null : cur));
    setForm((prev) => ({ ...prev, [key]: value }));
  };
  const inv = (k: keyof OrderIntakeFormState) => (fieldError?.field === k ? " zdw-invalid" : "");
  const ariaInv = (k: keyof OrderIntakeFormState) => (fieldError?.field === k ? true : undefined);
  const fieldMsg = (k: keyof OrderIntakeFormState) => (fieldError?.field === k ? fieldError.message : null);
  const msg = (k: keyof OrderIntakeFormState) =>
    fieldMsg(k) ? (
      <p className="zdw-field-error" role="alert" data-testid={`zdw-field-error-${k}`}>
        {fieldMsg(k)}
      </p>
    ) : null;

  const handleInput =
    (key: keyof OrderIntakeFormState) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      set(key, e.target.value as OrderIntakeFormState[typeof key]);

  const handleCompanyLookup = async () => {
    if (!nipReady || companyLoading) return;
    setCompanyLoading(true);
    setCompany(null);
    setCompanyMsg(null);
    try {
      const res = await lookupPublicCompanyByNip(normalizeNIP(form.payerNip));
      if (res.data?.found && res.data.company) {
        const found = res.data.company;
        setCompany(found);
        // Nazwę wstawiamy od razu — po to użytkownik kliknął.
        if (found.name) set("payerName", found.name);
      } else {
        setCompanyMsg(
          "Nie znaleziono firmy o tym NIP w wykazie VAT — wpisz nazwę ręcznie."
        );
      }
    } catch (err) {
      setCompanyMsg(
        err instanceof Error
          ? err.message
          : "Nie udało się pobrać danych firmy — wpisz nazwę ręcznie."
      );
    } finally {
      setCompanyLoading(false);
    }
  };

  const scrollToTop = () =>
    window.scrollTo({ top: 0, behavior: "smooth" });

  /** Błąd przy polu: komunikat u góry, podświetlenie, przejście do kroku i fokus. */
  const showStepError = (r: StepValidation) => {
    setError(r.message ?? "Uzupełnij wymagane pola.");
    setFieldError(r.field ? { field: r.field, message: r.message ?? "" } : null);
    if (r.stepId && r.stepId !== wizard.currentStep.id) wizard.goTo(r.stepId);
    window.setTimeout(() => {
      const el = r.field ? document.getElementById(`zdw-${String(r.field)}`) : null;
      if (el) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        (el as HTMLInputElement).focus?.();
      } else scrollToTop();
    }, 80);
  };

  const handleNext = () => {
    const result = validatePublicStep(wizard.currentStep, form);
    if (!result.ok) {
      showStepError(result);
      return;
    }
    setError(null);
    setFieldError(null);
    wizard.next();
    scrollToTop();
  };

  const handleBack = () => {
    setError(null);
    setFieldError(null);
    wizard.back();
    scrollToTop();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Before the last step, submitting (e.g. via Enter) advances the wizard.
    if (!wizard.isLast) {
      handleNext();
      return;
    }

    // U2: „Wyślij” sprawdza wszystkie kroki — błąd z wcześniejszego przenosi do niego.
    const result = validateSteps(wizard.visibleSteps, form, validatePublicStep);
    if (!result.ok) {
      showStepError(result);
      return;
    }
    if (!validateNIP(form.payerNip)) {
      showStepError({ ok: false, stepId: "payer", field: "payerNip", message: "Podaj prawidłowy NIP płatnika (10 cyfr)." });
      return;
    }
    setError(null);
    setFieldError(null);
    // A8: dane z wykazu VAT (gdy dotyczą wpisanego NIP-u) + mail do faktur — dla NOWEGO kontrahenta.
    const reg = company && normalizeNIP(company.nip ?? "") === normalizeNIP(form.payerNip) ? company : null;

    const payload: PublicOrderIntakeInput = {
      requesterName: form.requesterName,
      requesterPhone: form.requesterPhone,
      requesterEmail: form.requesterEmail,
      isCameraInstallation: form.isCameraInstallation,
      vtoolsOfferNumber: form.isCameraInstallation
        ? form.vtoolsOfferNumber || undefined
        : undefined,
      payerName: form.payerName,
      payerNip: normalizeNIP(form.payerNip),
      payerInvoiceEmail: form.payerInvoiceEmail || undefined,
      monthlyAmount: num(form.monthlyAmount),
      contractLengthMonths: num(form.contractLengthMonths),
      rentalAmount: num(form.rentalAmount),
      rentalLengthMonths: num(form.rentalLengthMonths),
      invoiceIssuer: form.invoiceIssuer || undefined,
      cameraCount: num(form.cameraCount),
      megaphoneCount: num(form.megaphoneCount),
      objectName: form.objectName,
      objectKind: form.objectKind || undefined,
      objectAddress: form.objectAddress || undefined,
      objectCity: form.objectCity,
      objectLocationUrl: form.objectLocationUrl || undefined,
      contactPerson: form.contactPerson,
      contactPhone: form.contactPhone,
      contactEmail: form.contactEmail || undefined,
      serviceStartDate: form.serviceStartDate || undefined,
      notes: form.notes || undefined,
      internetIncluded: form.internetIncluded,
      interventionGroup: form.interventionGroup,
      videoReception: form.videoReception,
      installationStartDate: form.isCameraInstallation
        ? form.installationStartDate || undefined
        : undefined,
      /*
       * USŁUGI ZAKŁADANEGO OBIEKTU. Klient nie dostaje edytora okresów — pytania
       * zostają dokładnie takie, jakie były — więc listę składamy z jego
       * odpowiedzi: montaż kamer (z ich liczbą) i wideorecepcja, start = termin
       * rozpoczęcia usługi (wymagany, gdy któraś z tych odpowiedzi to „Tak”),
       * a w ostateczności dzisiejsza data. Bez tego obiekt z publicznego ZDW
       * powstawał BEZ ANI JEDNEJ USŁUGI.
       */
      objectServices: servicesFromAnswers(form),
      contractorAddress: reg?.address || undefined,
      contractorCity: reg?.city || undefined,
      contractorPostalCode: reg?.postalCode || undefined,
      contractorEmail: form.payerInvoiceEmail.trim() || undefined,
    };

    setLoading(true);
    try {
      const res = await submitPublicOrderIntake(payload);
      clearDraft();
      setOrderNumber(res.data?.orderNumber ?? "");
      scrollToTop();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Wystąpił błąd podczas wysyłania zlecenia. Spróbuj ponownie.";
      // A9/U3: błąd serwera przypisany do pola → krok z tym polem.
      const field = fieldFromServerError(message);
      const stepId = field ? FIELD_STEP[field] : undefined;
      if (field && stepId && wizard.visibleSteps.some((st) => st.id === stepId)) {
        showStepError({ ok: false, field, stepId, message });
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  };

  if (orderNumber !== null) {
    return (
      <div className="zdw-page">
        <div className="zdw-wrap">
          <div className="zdw-header">
            <img className="zdw-logo" src={LOGO_URL} alt="Alfa Group" />
          </div>
          <div className="zdw-card zdw-done">
            <div className="zdw-done-ring">
              <svg width="42" height="42" viewBox="0 0 24 24" fill="none">
                <path
                  className="zdw-check"
                  d="M5 13l4 4L19 7"
                  stroke="#4ade80"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <h1>Dziękujemy — zlecenie zostało przyjęte.</h1>
            <p>
              Numer: <strong>{orderNumber}</strong>
            </p>
          </div>
        </div>
      </div>
    );
  }

  const { currentStep, stepIndex, totalSteps, isFirst, isLast } = wizard;
  const progress = ((stepIndex + 1) / totalSteps) * 100;

  const yn = (b: boolean) => (b ? "Tak" : "Nie");
  const zl = (t: string) => {
    const n = num(t);
    return n == null ? "" : `${n.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;
  };
  const plDate = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso);
  const summaryGroups: { step: OrderIntakeStep["id"]; title: string; rows: [string, string][] }[] = [
    { step: "requester", title: "Osoba zlecająca", rows: [["Osoba", form.requesterName], ["Telefon", form.requesterPhone], ["Email", form.requesterEmail]] },
    {
      step: "payer",
      title: "Płatnik",
      rows: [["Nazwa", form.payerName], ["NIP", autoFormatNIP(form.payerNip)], ["Mail do faktur", form.payerInvoiceEmail], ["Faktury wystawia", form.invoiceIssuer]],
    },
    {
      step: "questions",
      title: "Pytania",
      rows: [
        ["Montaż", yn(form.isCameraInstallation)],
        ["Internet", yn(form.internetIncluded)],
        ["Grupa interwencyjna", yn(form.interventionGroup)],
        ["Wideo recepcja", yn(form.videoReception)],
      ],
    },
    {
      step: "object",
      title: "Obiekt",
      rows: [
        ["Nazwa", form.objectName],
        ["Adres", [form.objectAddress, form.objectCity].filter(Boolean).join(", ")],
        ["Pinezka", form.objectLocationUrl ? "ustawiona" : ""],
        ["Rodzaj", form.objectKind],
        ["Kontakt na miejscu", [form.contactPerson, form.contactPhone, form.contactEmail].filter(Boolean).join(" · ")],
      ],
    },
    {
      step: "scope",
      title: "Zakres i warunki",
      rows: [
        ...(form.isCameraInstallation ? ([["Nr oferty V-Tools", form.vtoolsOfferNumber]] as [string, string][]) : []),
        ["Kamery / megafony", [form.cameraCount, form.megaphoneCount].map((v) => v.trim() || "—").join(" / ")],
        ["Abonament", zl(form.monthlyAmount)],
        ["Dzierżawa", form.rentalAmount.trim() ? `${zl(form.rentalAmount)}${form.rentalLengthMonths.trim() ? ` · ${form.rentalLengthMonths} mies.` : ""}` : ""],
        ["Kontrakt", form.contractLengthMonths.trim() ? `${form.contractLengthMonths} mies.` : ""],
      ],
    },
    {
      step: "terms",
      title: "Terminy i uwagi",
      rows: [
        ...(form.isCameraInstallation ? ([["Montaż od", plDate(form.installationStartDate)]] as [string, string][]) : []),
        ["Start usługi", plDate(form.serviceStartDate)],
        ["Uwagi", form.notes.length > 200 ? `${form.notes.slice(0, 200)}…` : form.notes],
      ],
    },
  ];

  return (
    <div className="zdw-page">
      <div className="zdw-wrap">
        {/* Header: logo + Roboto Slab title */}
        <div className="zdw-header">
          <img className="zdw-logo" src={LOGO_URL} alt="Alfa Group" />
          <div className="zdw-titlewrap">
            <h1 className="zdw-title">Zlecenie Zdalnego Dozoru Wideo</h1>
            <p className="zdw-sub">
              Zlecenie dozoru wideo dla Alfa Group: wypełnij kroki, sprawdź podsumowanie i wyślij. Po wysłaniu dostaniesz numer
              zlecenia, a nasz zespół skontaktuje się w sprawie montażu i umowy. Pola oznaczone {req} są wymagane.
            </p>
          </div>
        </div>

        <div className="zdw-card">
          {/* Step indicator */}
          <div style={{ marginBottom: 22 }}>
            <div className="zdw-prog-head">
              <span className="zdw-kicker">
                Krok {stepIndex + 1} z {totalSteps}
              </span>
              <span className="zdw-step-title">{currentStep.title}</span>
            </div>
            <div className="zdw-track">
              <div className="zdw-fill" style={{ width: `${progress}%` }} />
            </div>
          </div>

          {error && (
            <div className="zdw-error" style={{ marginBottom: 20 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="zdw-form">
            {/* Animated step body — key re-triggers the enter animation */}
            <div key={currentStep.id} className="zdw-step zdw-form">
              {/* Step 1: Osoba zlecająca */}
              {currentStep.id === "requester" && (
                <>
                  <div>
                    <label className="zdw-label">Osoba zlecająca {req}</label>
                    <input
                      id="zdw-requesterName"
                      className={"zdw-input" + inv("requesterName")}
                      aria-invalid={ariaInv("requesterName")}
                      value={form.requesterName}
                      onChange={handleInput("requesterName")}
                    />
                    {msg("requesterName")}
                  </div>
                  <div className="zdw-grid2">
                    <div>
                      <label className="zdw-label">Telefon {req}</label>
                      <input
                        id="zdw-requesterPhone"
                        className={"zdw-input" + inv("requesterPhone")}
                        aria-invalid={ariaInv("requesterPhone")}
                        type="tel"
                        value={form.requesterPhone}
                        onChange={handleInput("requesterPhone")}
                      />
                      {msg("requesterPhone")}
                    </div>
                    <div>
                      <label className="zdw-label">Email {req}</label>
                      <input
                        id="zdw-requesterEmail"
                        className={"zdw-input" + inv("requesterEmail")}
                        aria-invalid={ariaInv("requesterEmail")}
                        type="email"
                        value={form.requesterEmail}
                        onChange={handleInput("requesterEmail")}
                      />
                      {msg("requesterEmail")}
                    </div>
                  </div>
                </>
              )}

              {/* Step 2: Kontrahent (płatnik) */}
              {currentStep.id === "payer" && (
                <>
                  <div className="zdw-grid2">
                    <div>
                      <label className="zdw-label">NIP Płatnika {req}</label>
                      <div className="zdw-lookup">
                        <input
                          id="zdw-payerNip"
                          className={"zdw-input" + inv("payerNip")}
                          aria-invalid={ariaInv("payerNip")}
                          value={autoFormatNIP(form.payerNip)}
                          onChange={(e) => {
                            set("payerNip", normalizeNIP(e.target.value));
                            setCompany(null);
                            setCompanyMsg(null);
                          }}
                          placeholder="123-456-78-90"
                          inputMode="numeric"
                          maxLength={13}
                        />
                        {msg("payerNip")}
                        <button
                          type="button"
                          className="zdw-lookup-btn"
                          onClick={handleCompanyLookup}
                          disabled={!nipReady || companyLoading}
                          title="Pobierz nazwę firmy z wykazu podatników VAT"
                        >
                          {companyLoading ? "Szukam…" : "Pobierz dane"}
                        </button>
                      </div>
                      {company && (
                        <p className="zdw-lookup-note">
                          {[
                            company.address,
                            [company.postalCode, company.city]
                              .filter(Boolean)
                              .join(" "),
                          ]
                            .filter(Boolean)
                            .join(", ")}
                          {company.statusVat
                            ? ` • VAT: ${company.statusVat}`
                            : ""}
                          {" "}— zapiszemy ten adres siedziby w zleceniu.
                        </p>
                      )}
                      {companyMsg && (
                        <p className="zdw-lookup-note warn">{companyMsg}</p>
                      )}
                    </div>
                    <div>
                      <label className="zdw-label">Nazwa płatnika {req}</label>
                      <input
                        id="zdw-payerName"
                        className={"zdw-input" + inv("payerName")}
                        aria-invalid={ariaInv("payerName")}
                        value={form.payerName}
                        onChange={handleInput("payerName")}
                      />
                      {msg("payerName")}
                    </div>
                  </div>
                  <div>
                    <label className="zdw-label">Mail do faktur płatnika {req}</label>
                    <input
                      id="zdw-payerInvoiceEmail"
                      className={"zdw-input" + inv("payerInvoiceEmail")}
                      aria-invalid={ariaInv("payerInvoiceEmail")}
                      type="email"
                      value={form.payerInvoiceEmail}
                      onChange={handleInput("payerInvoiceEmail")}
                      placeholder="faktury@firma.pl"
                    />
                    {msg("payerInvoiceEmail")}
                  </div>
                  <div>
                    <label className="zdw-label">Faktury wystawia</label>
                    <select
                      id="zdw-invoiceIssuer"
                      className={"zdw-select" + inv("invoiceIssuer")}
                      aria-invalid={ariaInv("invoiceIssuer")}
                      value={form.invoiceIssuer}
                      onChange={(e) => set("invoiceIssuer", e.target.value)}
                    >
                      {INVOICE_ISSUERS.map((issuer) => (
                        <option key={issuer} value={issuer}>
                          {issuer}
                        </option>
                      ))}
                    </select>
                    {msg("invoiceIssuer")}
                  </div>
                </>
              )}

              {/* Step 3: Pytania */}
              {currentStep.id === "questions" && (
                <>
                  {[
                    {
                      key: "isCameraInstallation" as const,
                      label: "Potrzebny montaż?",
                    },
                    { key: "internetIncluded" as const, label: "Internet?" },
                    {
                      key: "interventionGroup" as const,
                      label: "Grupa interwencyjna?",
                    },
                    { key: "videoReception" as const, label: "Wideo recepcja?" },
                  ].map((q) => (
                    <div key={q.key} className="zdw-toggle-row">
                      <span className="zdw-toggle-label">{q.label}</span>
                      <YesNoToggle
                        value={form[q.key]}
                        onChange={(v) => set(q.key, v)}
                      />
                    </div>
                  ))}
                </>
              )}

              {/* Step 4: Lokalizacja obiektu */}
              {currentStep.id === "location" && (
                <>
                  {/* A14/U4: instrukcja — jak wskazać obiekt. */}
                  <p className="zdw-help" data-testid="zdw-location-help">
                    Wpisz adres i wybierz podpowiedź (albo naciśnij Enter), wklej link z Google Maps lub współrzędne —
                    albo kliknij miejsce obiektu na mapie. Adres i miejscowość poprawisz w następnym kroku.
                  </p>
                  <LocationPicker
                    variant="dark"
                    value={form.objectLocationUrl}
                    initialAddress={form.objectAddress}
                    onChange={(url) => set("objectLocationUrl", url)}
                    onAddress={(address, city) => {
                      // A6: pinezka wypełnia tylko puste pola adresu — poprawiony ręcznie adres nie znika bez pytania.
                      const curA = form.objectAddress.trim();
                      const curC = form.objectCity.trim();
                      if ((!curA || curA === address) && (!curC || curC === city)) {
                        setForm((prev) => ({ ...prev, objectAddress: address || prev.objectAddress, objectCity: city || prev.objectCity }));
                        setGeoAddress(null);
                      } else {
                        setGeoAddress({ address, city });
                      }
                    }}
                  />
                  {msg("objectLocationUrl")}
                  {geoAddress && (
                    <div className="zdw-geo" data-testid="zdw-geo-address">
                      <span>
                        Adres z pinezki: <strong>{[geoAddress.address, geoAddress.city].filter(Boolean).join(", ")}</strong>
                        {" "}— w formularzu jest „{[form.objectAddress, form.objectCity].filter(Boolean).join(", ")}”.
                      </span>
                      <button
                        type="button"
                        className="zdw-linkbtn"
                        onClick={() => {
                          setForm((prev) => ({ ...prev, objectAddress: geoAddress.address, objectCity: geoAddress.city }));
                          setGeoAddress(null);
                        }}
                      >
                        Użyj adresu z mapy
                      </button>
                      <button type="button" className="zdw-linkbtn" onClick={() => setGeoAddress(null)}>
                        Zostaw mój
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* Step 5: Dane obiektu */}
              {currentStep.id === "object" && (
                <>
                  <div>
                    <label className="zdw-label">
                      Nazwa obiektu w SAFESTAR {req}
                    </label>
                    <input
                      id="zdw-objectName"
                      className={"zdw-input" + inv("objectName")}
                      aria-invalid={ariaInv("objectName")}
                      value={form.objectName}
                      onChange={handleInput("objectName")}
                    />
                    {msg("objectName")}
                  </div>
                  <div>
                    <label className="zdw-label">Rodzaj obiektu</label>
                    <select
                      id="zdw-objectKind"
                      className={"zdw-select" + inv("objectKind")}
                      aria-invalid={ariaInv("objectKind")}
                      value={form.objectKind}
                      onChange={(e) => set("objectKind", e.target.value)}
                    >
                      <option value="">— wybierz —</option>
                      {OBJECT_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {kind}
                        </option>
                      ))}
                    </select>
                    {msg("objectKind")}
                  </div>
                  {/* A6: adres i miejscowość obiektu — edytowalne (dotąd tylko z pinezki). */}
                  <div className="zdw-grid2">
                    <div>
                      <label className="zdw-label" htmlFor="zdw-objectAddress">Adres (ulica i numer)</label>
                      <input
                        id="zdw-objectAddress"
                        className={"zdw-input" + inv("objectAddress")}
                        aria-invalid={ariaInv("objectAddress")}
                        value={form.objectAddress}
                        onChange={handleInput("objectAddress")}
                        placeholder="np. ul. Długa 5"
                      />
                      {msg("objectAddress")}
                    </div>
                    <div>
                      <label className="zdw-label" htmlFor="zdw-objectCity">Miejscowość</label>
                      <input
                        id="zdw-objectCity"
                        className={"zdw-input" + inv("objectCity")}
                        aria-invalid={ariaInv("objectCity")}
                        value={form.objectCity}
                        onChange={handleInput("objectCity")}
                      />
                      {msg("objectCity")}
                    </div>
                  </div>

                  <div className="zdw-section">Osoba kontaktowa na miejscu</div>
                  <div>
                    <label className="zdw-label">Osoba kontaktowa {req}</label>
                    <input
                      id="zdw-contactPerson"
                      className={"zdw-input" + inv("contactPerson")}
                      aria-invalid={ariaInv("contactPerson")}
                      value={form.contactPerson}
                      onChange={handleInput("contactPerson")}
                    />
                    {msg("contactPerson")}
                  </div>
                  <div className="zdw-grid2">
                    <div>
                      <label className="zdw-label">Telefon {req}</label>
                      <input
                        id="zdw-contactPhone"
                        className={"zdw-input" + inv("contactPhone")}
                        aria-invalid={ariaInv("contactPhone")}
                        type="tel"
                        value={form.contactPhone}
                        onChange={handleInput("contactPhone")}
                      />
                      {msg("contactPhone")}
                    </div>
                    <div>
                      <label className="zdw-label">Adres mailowy</label>
                      <input
                        id="zdw-contactEmail"
                        className={"zdw-input" + inv("contactEmail")}
                        aria-invalid={ariaInv("contactEmail")}
                        type="email"
                        value={form.contactEmail}
                        onChange={handleInput("contactEmail")}
                      />
                      {msg("contactEmail")}
                    </div>
                  </div>
                </>
              )}

              {/* Step 6: Montaż (only when isCameraInstallation) */}
              {currentStep.id === "installation" && (
                <div>
                  <label className="zdw-label">Nr oferty Vtools</label>
                  <input
                    id="zdw-vtoolsOfferNumber"
                    className={"zdw-input" + inv("vtoolsOfferNumber")}
                    aria-invalid={ariaInv("vtoolsOfferNumber")}
                    value={form.vtoolsOfferNumber}
                    onChange={handleInput("vtoolsOfferNumber")}
                  />
                  {msg("vtoolsOfferNumber")}
                </div>
              )}

              {/* Step 7: Zakres i warunki usługi */}
              {currentStep.id === "scope" && (
                <>
                  <div className="zdw-grid2-keep">
                    <div>
                      <label className="zdw-label">Ilość kamer</label>
                      <DecimalField
                        variant="plain"
                        id="zdw-cameraCount"
                        className="zdw-input"
                        errorClassName="zdw-field-error"
                        rules={COUNT_RULES}
                        integer
                        error={fieldMsg("cameraCount")}
                        value={form.cameraCount}
                        onChange={(v) => set("cameraCount", v)}
                        aria-label="Ilość kamer"
                      />
                    </div>
                    <div>
                      <label className="zdw-label">Ilość megafonów</label>
                      <DecimalField
                        variant="plain"
                        id="zdw-megaphoneCount"
                        className="zdw-input"
                        errorClassName="zdw-field-error"
                        rules={COUNT_RULES}
                        integer
                        error={fieldMsg("megaphoneCount")}
                        value={form.megaphoneCount}
                        onChange={(v) => set("megaphoneCount", v)}
                        aria-label="Ilość megafonów"
                      />
                    </div>
                  </div>
                  <div className="zdw-grid2">
                    <div>
                      <label className="zdw-label">Abonament (zł netto)</label>
                      <DecimalField
                        variant="plain"
                        id="zdw-monthlyAmount"
                        className="zdw-input"
                        errorClassName="zdw-field-error"
                        rules={AMOUNT_RULES}
                        error={fieldMsg("monthlyAmount")}
                        value={form.monthlyAmount}
                        onChange={(v) => set("monthlyAmount", v)}
                        placeholder="np. 1 234,56"
                        aria-label="Abonament (zł netto)"
                      />
                    </div>
                    <div>
                      <label className="zdw-label">Dzierżawa (zł netto)</label>
                      <DecimalField
                        variant="plain"
                        id="zdw-rentalAmount"
                        className="zdw-input"
                        errorClassName="zdw-field-error"
                        rules={AMOUNT_RULES}
                        error={fieldMsg("rentalAmount")}
                        value={form.rentalAmount}
                        onChange={(v) => set("rentalAmount", v)}
                        aria-label="Dzierżawa (zł netto)"
                      />
                    </div>
                    <div>
                      <label className="zdw-label">Długość kontraktu (mies.)</label>
                      <DecimalField
                        variant="plain"
                        id="zdw-contractLengthMonths"
                        className="zdw-input"
                        errorClassName="zdw-field-error"
                        rules={MONTHS_RULES}
                        integer
                        error={fieldMsg("contractLengthMonths")}
                        value={form.contractLengthMonths}
                        onChange={(v) => set("contractLengthMonths", v)}
                        aria-label="Długość kontraktu (mies.)"
                      />
                    </div>
                    <div>
                      <label className="zdw-label">Długość dzierżawy (mies.)</label>
                      <DecimalField
                        variant="plain"
                        id="zdw-rentalLengthMonths"
                        className="zdw-input"
                        errorClassName="zdw-field-error"
                        rules={MONTHS_RULES}
                        integer
                        error={fieldMsg("rentalLengthMonths")}
                        value={form.rentalLengthMonths}
                        onChange={(v) => set("rentalLengthMonths", v)}
                        aria-label="Długość dzierżawy (mies.)"
                      />
                    </div>
                  </div>

                  {/* Read-only recap of step-3 answers */}
                  <div className="zdw-recap">
                    <span>
                      Internet:{" "}
                      <strong>{form.internetIncluded ? "Tak" : "Nie"}</strong>
                    </span>
                    <span>
                      Grupa interwencyjna:{" "}
                      <strong>{form.interventionGroup ? "Tak" : "Nie"}</strong>
                    </span>
                    <span>
                      Wideo recepcja:{" "}
                      <strong>{form.videoReception ? "Tak" : "Nie"}</strong>
                    </span>
                  </div>
                </>
              )}

              {/* Step 8: Terminy */}
              {currentStep.id === "terms" && (
                <>
                  {form.isCameraInstallation && (
                    <div>
                      <label className="zdw-label">
                        Przewidywany termin rozpoczęcia montażu
                      </label>
                      <input
                        id="zdw-installationStartDate"
                        className={"zdw-input" + inv("installationStartDate")}
                        aria-invalid={ariaInv("installationStartDate")}
                        type="date"
                        value={form.installationStartDate}
                        onChange={handleInput("installationStartDate")}
                      />
                      {msg("installationStartDate")}
                    </div>
                  )}
                  <div>
                    {/* Gwiazdka pojawia się wtedy, kiedy pole faktycznie jest
                        wymagane — od tej daty liczy się okres usługi na obiekcie
                        (montaż kamer albo wideorecepcja). */}
                    <label className="zdw-label">
                      Przewidywany termin rozpoczęcia usługi
                      {(form.isCameraInstallation || form.videoReception) && req}
                    </label>
                    <input
                      id="zdw-serviceStartDate"
                      className={"zdw-input" + inv("serviceStartDate")}
                      aria-invalid={ariaInv("serviceStartDate")}
                      type="date"
                      value={form.serviceStartDate}
                      onChange={handleInput("serviceStartDate")}
                    />
                    {msg("serviceStartDate")}
                    {/* R8: ponad 30 dni wstecz to już błąd kroku (serwer odrzuca) — ostrzeżenie zostaje tylko jako zapowiedź. */}
                    {!fieldMsg("serviceStartDate") && startDateWarning(form.serviceStartDate) && (
                      <p className="zdw-lookup-note warn" data-testid="zdw-start-date-warning">
                        {publicStartDateError(form.serviceStartDate, "Data rozpoczęcia usługi") ?? startDateWarning(form.serviceStartDate)}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="zdw-label">UWAGI</label>
                    <textarea
                      id="zdw-notes"
                      className={"zdw-textarea" + inv("notes")}
                      aria-invalid={ariaInv("notes")}
                      value={form.notes}
                      onChange={handleInput("notes")}
                    />
                    {msg("notes")}
                  </div>
                </>
              )}
              {/* U2: podsumowanie przed „Wyślij”, z „Zmień” do kroku. */}
              {currentStep.id === "summary" && (
                <div className="zdw-summary" data-testid="zdw-summary">
                  {summaryGroups.map((g) => (
                    <div key={g.step} className="zdw-summary-group">
                      <div className="zdw-summary-head">
                        <span>{g.title}</span>
                        <button
                          type="button"
                          className="zdw-linkbtn"
                          onClick={() => {
                            setError(null);
                            setFieldError(null);
                            wizard.goTo(g.step);
                            scrollToTop();
                          }}
                          data-testid={`zdw-summary-edit-${g.step}`}
                        >
                          Zmień
                        </button>
                      </div>
                      <dl>
                        {g.rows.map(([label, value]) => (
                          <div key={label} className="zdw-summary-row">
                            <dt>{label}</dt>
                            <dd>{value || "—"}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Wizard controls */}
            <div className="zdw-nav">
              <button
                type="button"
                className="zdw-btn zdw-btn-ghost"
                onClick={handleBack}
                disabled={isFirst}
              >
                Wstecz
              </button>
              {isLast ? (
                <button
                  key="submit"
                  type="submit"
                  className="zdw-btn zdw-btn-success"
                  disabled={loading}
                >
                  {loading ? "Wysyłanie…" : "Wyślij zlecenie"}
                </button>
              ) : (
                <button
                  key="next"
                  type="button"
                  className="zdw-btn zdw-btn-primary"
                  onClick={handleNext}
                >
                  Dalej
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
