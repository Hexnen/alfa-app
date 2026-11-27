/**
 * ZAKRES ZLECENIA NA OBIEKCIE Z KARTOTEKI (stan docelowy) — wspólna logika (widok: components/OrderTargetScope.tsx).
 *
 * Wydzielone z `OrderForm.tsx` (T1-W1) przez Ekipę F, żeby kreator `/orders/formularz` w trybie „Rozszerzenie usługi
 * na istniejącym obiekcie” liczył i wysyłał zakres DOKŁADNIE tak, jak dialog „Nowe zlecenie”:
 *  - usługi obiektu z kartoteki (okresy z `/orders/object-services/:id`, wąska trasa na kluczu „orders”) są
 *    zablokowane — zlecenie tylko dopisuje, zdejmuje się je w kartotece obiektu;
 *  - przełączniki zlecenia (montaż kamer / wideo recepcja / grupa interwencyjna) są zsynchronizowane z chipami;
 *  - `buildTargetPeriods()` = pełny zakres docelowy do `objectServices` (usługi z kartoteki z ich startem, nowe od
 *    daty zmiany, kamery = liczba ze zlecenia ?? poprzednia ?? z kartoteki);
 *  - podgląd „było → będzie” usług i kamer (kwoty liczy serwer — karta zlecenia po zapisie).
 * Backend: `orderFlagServices()` w src/services/orders.ts mapuje przełączniki tak samo (`FLAG_OF_SERVICE`).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { getOrderObjectServices, type ObjectService, type ObjectServiceInput, type OrderInput } from "@/lib/api";
import { activeServiceFlagsOf, isServicePeriodEnded } from "@/lib/utils";
import { SERVICE_BY_KEY, SERVICE_REGISTRY, type ServiceKey } from "@/lib/serviceRegistry";

/**
 * T1-W1 (test na kartotece 2026-11-26): przełączniki zlecenia, które są USŁUGAMI w zakresie — tak samo
 * mapuje je backend (`orderFlagServices`, src/services/orders.ts). Na obiekcie z kartoteki zakres zlecenia
 * to STAN DOCELOWY: usługi obiektu ∪ te przełączniki ∪ dopisane chipy.
 */
export const FLAG_OF_SERVICE = {
  kamery: "isCameraInstallation",
  wideorecepcja: "videoReception",
  gi: "interventionGroup",
} as const satisfies Partial<Record<ServiceKey, keyof OrderInput>>;
export type FlaggedService = keyof typeof FLAG_OF_SERVICE;
export type FlagField = (typeof FLAG_OF_SERVICE)[FlaggedService];
export const isFlagged = (k: ServiceKey): k is FlaggedService => k in FLAG_OF_SERVICE;

/**
 * Linie abonamentu, o które formularz pyta kwotą „w tym” (GI liczona niezależnie): GI przy usłudze GI,
 * OFI tylko obok usługi z linii ZDW (sama OFI = cały abonament i tak jest OFI).
 */
export function abonamentLinesOf(keys: ServiceKey[]): { gi: boolean; ofi: boolean } {
  return {
    gi: keys.includes("gi"),
    ofi: keys.includes("ofi") && keys.some((k) => SERVICE_BY_KEY[k]?.abonamentLine === "zdw"),
  };
}

export interface OrderTargetScopeOptions {
  /** Czy formularz jest aktywny (dialog otwarty) — poza tym okresów nie dociągamy. */
  active: boolean;
  /** Obiekt z kartoteki, którego dotyczy zlecenie; `null` = zakładanie nowego obiektu (hook nic nie robi). */
  objectId: number | null;
  /** Bieżące przełączniki zlecenia. */
  flags: Partial<Record<FlagField, boolean | undefined>>;
  /** Zmiana przełącznika w formularzu-właścicielu stanu. */
  onFlagChange: (field: FlagField, on: boolean) => void;
  /** Liczba kamer docelowa (pole „Ilość kamer”; `null` = bez zmiany). */
  targetCams: number | null;
  /** Start nowych okresów: data zmiany / „Początek usługi” albo dziś. */
  defaultServiceStart: string;
  /** Okresy zapisane już na zleceniu (edycja) — ich start ma pierwszeństwo. Nowe zlecenie: `[]`. */
  prevPeriods?: ObjectServiceInput[];
}

export function useOrderTargetScope({
  active,
  objectId,
  flags,
  onFlagChange,
  targetCams,
  defaultServiceStart,
  prevPeriods = [],
}: OrderTargetScopeOptions) {
  /**
   * Okresy obiektu JUŻ ISTNIEJĄCEGO. Zapis zlecenia ich nie zmienia (kartoteka zmienia się jawnym
   * „Wprowadź do kartoteki”), ale formularz startuje od nich: zakres zlecenia = stan docelowy (T1-W1).
   * `gen` — pokolenie wczytania (patrz niżej): odpowiedź jest świeża tylko dla pokolenia, które ją zamówiło.
   */
  const [fetched, setFetched] = useState<{ objectId: number; data: ObjectService[]; gen: number } | null>(null);
  /**
   * T1-W1: usługi dopisywane zleceniem do obiektu z kartoteki (poza przełącznikami, które są zsynchronizowane
   * z chipami). `svcTouched` — przy edycji: czy ktoś zmienił zakres; bez tego formularz odsyła zakres zlecenia
   * bez zmian (ADV-L1/L2: odtworzone okresy to nie zmiana warunków).
   */
  const [addedKeys, setAddedKeys] = useState<ServiceKey[]>([]);
  const [svcTouched, setSvcTouched] = useState(false);

  /*
   * F2-4/F2-5 (Ekipa F3): ŚWIEŻOŚĆ OKRESÓW. Każda zmiana „klucza” (formularz aktywny + obiekt) — ponowne otwarcie
   * dialogu, powrót do tego samego obiektu po „Zmień obiekt” — zaczyna nowe pokolenie. Okresy z poprzedniego
   * pokolenia wolno pokazać jako podgląd, ale `linkedLoading` trwa, dopóki nie przyjdzie odpowiedź TEGO pokolenia,
   * a formularze blokują wtedy zapis (zakres docelowy z nieaktualnych okresów niósłby zakończone usługi albo gubił
   * nowe). Pokolenie liczymy w renderze (wzorzec „stan pochodny od propsów”), nie w efekcie.
   */
  const key = active && objectId != null ? objectId : null;
  const [keyGen, setKeyGen] = useState<{ key: number | null; gen: number }>({ key, gen: 0 });
  if (keyGen.key !== key) setKeyGen({ key, gen: keyGen.gen + 1 });
  const gen = keyGen.key !== key ? keyGen.gen + 1 : keyGen.gen;

  /**
   * Okresy podpiętego obiektu — tylko do odczytu. Wiersz z listy kontrahenta usług nie niesie, więc
   * dociągamy okresy wąską trasą `/orders/object-services` (pełna kartoteka `/objects/:id` wymaga klucza
   * Obiektów i niesie kwoty).
   */
  useEffect(() => {
    if (key == null) return;
    let cancelled = false;
    getOrderObjectServices(key)
      .then((res) => {
        if (!cancelled) setFetched({ objectId: key, data: res.data ?? [], gen });
      })
      .catch(() => {
        // Brak usług w podglądzie nie może blokować zapisu zlecenia.
        if (!cancelled) setFetched({ objectId: key, data: [], gen });
      });
    return () => {
      cancelled = true;
    };
  }, [key, gen]);
  /** Okresy wskazanego obiektu (`null` = brak obiektu albo jeszcze nic nie przyszło); mogą być z poprzedniego wczytania. */
  const linkedServices = key != null && fetched?.objectId === key ? fetched.data : null;
  /** Świeże okresy WYBRANEGO obiektu jeszcze nie przyszły — zapis zablokowany (F2-4/F2-5). */
  const linkedLoading = key != null && (fetched?.objectId !== key || fetched.gen !== gen);
  /** Widać okresy z poprzedniego wczytania (podgląd), świeże się wczytują. */
  const linkedStale = linkedLoading && linkedServices != null;

  /** Usługi obiektu z kartoteki (okresy zakontraktowane, także zaplanowane — jak backend `withContractedServiceFlags`). */
  const linkedState = useMemo(() => {
    const f = activeServiceFlagsOf(linkedServices ?? []);
    const keys = SERVICE_REGISTRY.filter((d) => f[d.flag]).map((d) => d.key);
    return { keys, cameraCount: f.cameraCount };
  }, [linkedServices]);

  const flagCam = !!flags.isCameraInstallation;
  const flagVr = !!flags.videoReception;
  const flagGi = !!flags.interventionGroup;
  /** Usługi z przełączników formularza (montaż kamer / wideo recepcja / GI). */
  const flagKeys = useMemo(() => {
    const on: Record<FlagField, boolean> = { isCameraInstallation: flagCam, videoReception: flagVr, interventionGroup: flagGi };
    return (Object.keys(FLAG_OF_SERVICE) as FlaggedService[]).filter((k) => on[FLAG_OF_SERVICE[k]]);
  }, [flagCam, flagVr, flagGi]);

  /** Zakres po zleceniu (stan docelowy) — kolejność jak w rejestrze usług. */
  const targetKeys = useMemo(
    () =>
      SERVICE_REGISTRY.map((d) => d.key).filter(
        (k) => linkedState.keys.includes(k) || flagKeys.includes(k as FlaggedService) || addedKeys.includes(k)
      ),
    [linkedState, flagKeys, addedKeys]
  );

  /** Przełącznik usługi powiązanej z chipem — w trybie obiektu z kartoteki zmienia też zakres. */
  const setServiceFlag = (k: FlaggedService, on: boolean) => {
    onFlagChange(FLAG_OF_SERVICE[k], on);
    if (objectId != null) {
      setSvcTouched(true);
      if (!on) setAddedKeys((xs) => xs.filter((x) => x !== k));
    }
  };

  const toggleTargetKey = (k: ServiceKey) => {
    if (linkedState.keys.includes(k)) return; // zdejmowanie usług — w kartotece obiektu
    const on = !targetKeys.includes(k);
    setSvcTouched(true);
    if (isFlagged(k)) setServiceFlag(k, on);
    else setAddedKeys((xs) => (on ? [...xs, k] : xs.filter((x) => x !== k)));
  };

  /** Okresy zakresu docelowego do wysłania (`objectServices`). Usługi z kartoteki — z ich datą startu. */
  const buildTargetPeriods = (): ObjectServiceInput[] => {
    const prevByKey = new Map(prevPeriods.map((p) => [p.service as ServiceKey, p]));
    return targetKeys.map((k) => {
      const linked = (linkedServices ?? []).filter((p) => p.service === k && !isServicePeriodEnded(p)).map((p) => p.startDate).sort()[0];
      const prev = prevByKey.get(k);
      const startDate = prev?.startDate || linked || defaultServiceStart;
      if (k !== "kamery") return { service: k, startDate, endDate: null } as ObjectServiceInput;
      const cams = targetCams ?? prev?.cameraCount ?? (linkedState.keys.includes("kamery") ? linkedState.cameraCount : null);
      return { service: k, startDate, endDate: null, cameraCount: cams ?? null } as ObjectServiceInput;
    });
  };

  /** Podgląd „było → będzie” usług i kamer (kwoty liczy serwer — karta zlecenia po zapisie). */
  const targetPreview = useMemo(() => {
    const lines: { text: string; tone: "add" | "warn" | "info" }[] = [];
    for (const k of targetKeys) {
      if (linkedState.keys.includes(k)) continue;
      const label = SERVICE_BY_KEY[k]?.label ?? k;
      lines.push({ text: k === "kamery" && targetCams != null ? `${label} — nowa (${targetCams})` : `${label} — nowa`, tone: "add" });
    }
    const before = linkedState.cameraCount;
    if (linkedState.keys.includes("kamery") && before != null && targetCams != null && targetCams !== before) {
      lines.push(
        targetCams > before
          ? { text: `Kamery ${before} → ${targetCams} (+${targetCams - before})`, tone: "add" }
          : { text: `Kamery: ${targetCams} na zleceniu, w kartotece ${before} — zlecenie nie zmniejsza liczby kamer (zmniejszenie w kartotece obiektu)`, tone: "warn" }
      );
    }
    return lines;
  }, [targetKeys, linkedState, targetCams]);

  return {
    linkedServices,
    linkedLoading,
    linkedStale,
    linkedState,
    targetKeys,
    addedKeys,
    setAddedKeys,
    svcTouched,
    setSvcTouched,
    setServiceFlag,
    toggleTargetKey,
    buildTargetPeriods,
    targetPreview,
  };
}

export type OrderTargetScope = ReturnType<typeof useOrderTargetScope>;

/**
 * F2-2 (Ekipa F3): KWOTY I KAMERY NALEŻĄ DO OBIEKTU. „Ilość kamer (łącznie po zmianie)”, abonament, „w tym GI/OFI”
 * i dzierżawa wpisane dla obiektu A nie mogą po zmianie obiektu (albo trybu „nowy obiekt” ↔ „rozszerzenie”) po
 * cichu pojechać do zlecenia na obiekcie B. Hook pamięta, w jakim kontekście (`ctxKey`: `"new"` albo `"obj:<id>"`)
 * kwoty wpisano; gdy kontekst się zmieni, a pola nie są puste, formularz pokazuje „Zmieniono obiekt — sprawdź
 * zakres i kwoty” i blokuje zapis, dopóki użytkownik ich nie wyczyści albo świadomie nie zostawi.
 * `ctxKey = null` — obiekt jeszcze niewybrany (nic nie oceniamy).
 */
export function useAmountsContextGuard(ctxKey: string | null, initial: string | null = null) {
  const [amountsCtx, setAmountsCtx] = useState<string | null>(initial);
  /** Wpisano kwotę/kamery — należą do bieżącego kontekstu. */
  const touch = () => {
    if (ctxKey != null && amountsCtx !== ctxKey) setAmountsCtx(ctxKey);
  };
  /** Kontekst ustawiony z zewnątrz (prefill szansy, reset formularza); `claim` — tylko gdy jeszcze nieznany. */
  const reset = useCallback((k: string | null = null) => setAmountsCtx(k), []);
  const claim = useCallback((k: string) => setAmountsCtx((prev) => prev ?? k), []);
  return {
    amountsCtx,
    touch,
    reset,
    claim,
    /** Czy pola z wartościami pochodzą z innego kontekstu niż bieżący. */
    isStale: (hasValues: boolean) => hasValues && amountsCtx != null && ctxKey != null && amountsCtx !== ctxKey,
  };
}

