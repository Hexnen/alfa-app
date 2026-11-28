/**
 * Zasianie STARTOWEGO KATALOGU z ofert V-Tools: towary w magazynie (kartoteki bez
 * stanów), usługi i pakiety ofertowe. Wspólna logika dla:
 *  - panelu admina (src/routes/admin-catalog-seed.ts → Administracja → Katalog startowy),
 *  - skryptu awaryjnego `scripts/seed-katalog-vtools.ts` (cienka nakładka).
 *
 * Dane i walidacja bez bazy: src/lib/catalog-seed-data.ts. Opis: docs/SEED-KATALOG-VTOOLS.md.
 *
 * ZASADY (bez zmian względem pierwszej wersji skryptu):
 * - Plan („na sucho”) = ten sam przebieg co zapis (te same INSERT-y, klucze obce,
 *   walidacje, przeliczenie pakietów), ale na końcu ROLLBACK.
 * - Zapis: najpierw kopia bazy (online backup, `data/backups/alfa-…-przed-seed-vtools.db`),
 *   potem jedna transakcja — albo wszystko, albo nic.
 * - Idempotencja bez dotykania istniejących wierszy: NIGDY UPDATE ani DELETE.
 *   Towar pomijany przy tym samym SKU / kodzie producenta / nazwie (także
 *   zarchiwizowany), usługa i pakiet — przy tej samej nazwie. Pakiet o istniejącej
 *   nazwie pomijany w całości; odwołania pakietów do pominiętego towaru/usługi
 *   wskazują na ISTNIEJĄCY wiersz.
 * - Kształt wierszy jak z UI (POST /api/warehouse/items, /api/services, /api/offers/packages).
 * - Nie zmienia ustawień (narzut domyślny, próg marży).
 */
import { and, desc, eq, like } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { expandPackage, parsePackageParams, type PriceSource } from "./offer-packages.js";
import { effectiveSalePrice, marginOf, round2 } from "./margin.js";
import { logActivity, type ActivityUser } from "./activity-log.js";
import { getCompanyConfig } from "./company-config.js";
import { backupCurrent } from "./db-backup.js";
import { isIntegerUnit } from "../routes/warehouse.js";
import {
  SERVICE_CATEGORIES,
  SERVICE_SYSTEMS,
  OFFER_SECTION_CATEGORIES,
  OFFER_PACKAGE_MODES,
  OFFER_ITEM_KINDS,
  OFFER_ITEM_BILLINGS,
  OFFER_QTY_ROUNDINGS,
} from "../db/schema.js";
import {
  MARGIN_WARN_PCT,
  SEED_LOGIN,
  SeedError,
  backdate,
  describeItem,
  describeService,
  fmtZl,
  loadSeedData,
  normCode,
  normName,
  normSku,
  type SeedData,
} from "./catalog-seed-data.js";

export { SeedError, SEED_LOGIN } from "./catalog-seed-data.js";

/** Etykieta kopii bazy (nazwa pliku: alfa-RRRR-MM-DD-GGmm-przed-seed-vtools.db). */
export const SEED_BACKUP_LABEL = "przed-seed-vtools";
/** Początek opisu wpisu w dzienniku zmian (entity_type = "database") — po nim szukamy ostatniego zasiania. */
export const SEED_LOG_PREFIX = "Zasiano katalog startowy";

/** Wyjątek-sygnał: koniec przebiegu na sucho → rollback transakcji. */
class DryRunRollback extends Error {}

type Counts = { towary: number; uslugi: number; pakiety: number; pozycjePakietow: number };

export interface SeedPackageLine {
  name: string;
  unit: string;
  qty: number;
  unitPrice: number;
  billing: string;
  /** Opis ilości dla człowieka: „1 + 1 na każdy: kamery”. */
  rule: string;
}

export interface CatalogSeedReport {
  mode: "dry-run" | "apply";
  dbPath: string;
  before: Counts;
  after: Counts;
  towary: {
    added: { klucz: string; id: number; name: string; sku: string | null; category: string | null; unit: string; purchasePrice: number | null; salePrice: number | null }[];
    skipped: { klucz: string; reason: string; existingId: number; name: string }[];
  };
  uslugi: {
    added: { klucz: string; id: number; name: string; unit: string; cost: number; price: number; billing: "one_time" | "monthly" }[];
    skipped: { klucz: string; reason: string; existingId: number; name: string }[];
  };
  pakiety: {
    added: {
      key: string;
      id: number;
      name: string;
      active: boolean;
      description: string | null;
      params: { key: string; label: string; default: number }[];
      lines: SeedPackageLine[];
      oneTime: number;
      monthly: number;
      cost: number | null;
      expected: number;
      match: boolean;
    }[];
    skipped: { key: string; reason: string; name: string }[];
  };
  warnings: string[];
  toVerify: string[];
  backupPath: string | null;
  meta: {
    data: { towary: number; uslugi: number; pakiety: number; aktywne: number; szkice: number };
    company: { warehouseMarkup: number; minMarginPct: number };
    warehousesCount: number;
    itemPriceStamp: string;
    servicePriceStamp: string;
  };
}

export interface RunOptions {
  apply: boolean;
  /** Kto zasiewa — trafia do dziennika zmian. Brak = „Seed katalogu V-Tools” (skrypt). */
  user?: ActivityUser;
  dbPath?: string;
}

const SEED_ACTOR = { id: null as unknown as number, email: SEED_LOGIN, displayName: "Seed katalogu V-Tools" };

function counts(): Counts {
  return {
    towary: db.select().from(schema.warehouseItems).all().length,
    uslugi: db.select().from(schema.services).all().length,
    pakiety: db.select().from(schema.offerPackages).all().length,
    pozycjePakietow: db.select().from(schema.offerPackageItems).all().length,
  };
}

function enumChecks(data: SeedData) {
  const enumCheck = (list: readonly string[], v: string | null, what: string) => {
    if (v !== null && !list.includes(v)) throw new SeedError(`${what}: niedozwolona wartość „${v}” (dozwolone: ${list.join(", ")})`);
  };
  for (const u of data.uslugi) {
    enumCheck(SERVICE_CATEGORIES, u.kategoria, `Usługa „${u.nazwa}” — kategoria`);
    enumCheck(SERVICE_SYSTEMS, u.system, `Usługa „${u.nazwa}” — system`);
  }
  for (const p of data.pakiety) {
    enumCheck(OFFER_SECTION_CATEGORIES, p.category, `Pakiet „${p.name}” — kategoria`);
    enumCheck(OFFER_PACKAGE_MODES, p.mode, `Pakiet „${p.name}” — tryb`);
    p.items.forEach((it, i) => {
      const w = `Pakiet „${p.name}”, pozycja ${i + 1}`;
      enumCheck(OFFER_ITEM_KINDS, it.kind, `${w} — rodzaj`);
      enumCheck(OFFER_ITEM_BILLINGS, it.billing, `${w} — rozliczenie`);
      enumCheck(OFFER_QTY_ROUNDINGS, it.qtyRound, `${w} — zaokrąglenie`);
    });
  }
}

/**
 * Jeden przebieg seeda. `apply: false` = plan (rollback na końcu, bez kopii).
 * `apply: true` NIE robi kopii — od tego jest `applyCatalogSeed` (kopia + blokada).
 */
function runCatalogSeed(opts: RunOptions & { backupPath?: string | null }): CatalogSeedReport {
  const data = loadSeedData();
  enumChecks(data);
  const { towary, uslugi, pakiety } = data;
  const actor = opts.user ?? SEED_ACTOR;

  const before = counts();
  const { values: company } = getCompanyConfig();
  const warehousesCount = db.select().from(schema.warehouses).all().length;

  const now = new Date();
  // WIEK CEN: stempel cofnięty tuż za próg „do odświeżenia” (magazyn 6 mies.,
  // usługi 12 mies. — frontend/src/lib/price-age.ts). Ceny pochodzą z ofert, nie
  // z cennika dostawcy, więc UI od pierwszego dnia pokazuje ŻÓŁTĄ kropkę.
  const itemPriceStamp = backdate(now, 6, 1);
  const servicePriceStamp = backdate(now, 12, 1);

  const rep: CatalogSeedReport = {
    mode: opts.apply ? "apply" : "dry-run",
    dbPath: opts.dbPath ?? "",
    before,
    after: before,
    towary: { added: [], skipped: [] },
    uslugi: { added: [], skipped: [] },
    pakiety: { added: [], skipped: [] },
    warnings: [],
    toVerify: [],
    backupPath: opts.backupPath ?? null,
    meta: {
      data: {
        towary: towary.length,
        uslugi: uslugi.length,
        pakiety: pakiety.length,
        aktywne: pakiety.filter((p) => p.active).length,
        szkice: pakiety.filter((p) => !p.active).length,
      },
      company: { warehouseMarkup: company.warehouseMarkup, minMarginPct: company.minMarginPct },
      warehousesCount,
      itemPriceStamp,
      servicePriceStamp,
    },
  };

  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  const run = (tx: Tx) => {
    // 1) ZALEŻNOŚCI: kategorie, producenci i jednostki to wolny tekst, stawek VAT
    //    moduł nie ma (wszystko netto), magazyn niepotrzebny (bez stanów).

    // 2) TOWARY
    const existingItems = tx.select().from(schema.warehouseItems).all();
    const itemIdByKey = new Map<string, number>();
    for (const t of towary) {
      // Kolejność dopasowania: SKU → kod producenta → nazwa (bez wielkości liter).
      let match: { row: (typeof existingItems)[number]; by: string } | null = null;
      if (t.sku) {
        const r = existingItems.find((x) => x.sku && normSku(x.sku) === normSku(t.sku));
        if (r) match = { row: r, by: `SKU ${t.sku}` };
      }
      if (!match && t.kodProducenta) {
        const r = existingItems.find((x) => x.manufacturerCode && normCode(x.manufacturerCode) === normCode(t.kodProducenta));
        if (r) match = { row: r, by: `kod producenta ${t.kodProducenta}` };
      }
      if (!match) {
        const r = existingItems.find((x) => normName(x.name) === normName(t.nazwa));
        if (r) match = { row: r, by: "nazwa" };
      }
      if (match) {
        itemIdByKey.set(t.klucz, match.row.id);
        rep.towary.skipped.push({
          klucz: t.klucz,
          existingId: match.row.id,
          name: t.nazwa,
          reason: `już jest (${match.by}): #${match.row.id} „${match.row.name}”${match.row.isArchived ? " [ZARCHIWIZOWANY]" : ""}`,
        });
        continue;
      }
      const hasPrice = t.cenaZakupu !== null || t.cenaSprzedazy !== null;
      const created = tx
        .insert(schema.warehouseItems)
        .values({
          sku: t.sku || null,
          name: t.nazwa.trim(),
          category: t.kategoria?.trim() || null,
          manufacturer: t.producent?.trim() || null,
          purchasePrice: t.cenaZakupu,
          salePrice: t.cenaSprzedazy,
          unit: t.jm.trim() || "szt",
          description: describeItem(t),
          photoData: null,
          minStock: null,
          isAsset: false,
          barcode: null,
          manufacturerCode: t.kodProducenta?.trim() || null,
          createdBy: SEED_LOGIN,
          priceUpdatedAt: hasPrice ? itemPriceStamp : null,
        })
        .returning()
        .get();
      existingItems.push(created);
      itemIdByKey.set(t.klucz, created.id);
      rep.towary.added.push({
        klucz: t.klucz,
        id: created.id,
        name: created.name,
        sku: created.sku,
        category: created.category,
        unit: created.unit,
        purchasePrice: created.purchasePrice,
        salePrice: created.salePrice,
      });
    }

    // 3) USŁUGI
    const existingSvcs = tx.select().from(schema.services).all();
    const svcIdByKey = new Map<string, number>();
    for (const u of uslugi) {
      const r = existingSvcs.find((x) => normName(x.name) === normName(u.nazwa));
      if (r) {
        svcIdByKey.set(u.klucz, r.id);
        rep.uslugi.skipped.push({
          klucz: u.klucz,
          existingId: r.id,
          name: u.nazwa,
          reason: `już jest (nazwa): #${r.id} „${r.name}”${r.active ? "" : " [NIEAKTYWNA]"}`,
        });
        continue;
      }
      // Pozycja jak w POST /api/services: brak position → liczba wierszy + 1.
      const created = tx
        .insert(schema.services)
        .values({
          name: u.nazwa.trim(),
          category: u.kategoria as (typeof SERVICE_CATEGORIES)[number],
          system: (u.system ?? null) as (typeof SERVICE_SYSTEMS)[number] | null,
          unit: u.jm.trim() || "szt",
          cost: u.koszt ?? 0,
          price: u.cena ?? 0,
          description: describeService(u),
          active: true,
          position: existingSvcs.length + 1,
          createdBy: SEED_LOGIN,
          priceUpdatedAt: servicePriceStamp,
        })
        .returning()
        .get();
      existingSvcs.push(created);
      svcIdByKey.set(u.klucz, created.id);
      rep.uslugi.added.push({
        klucz: u.klucz,
        id: created.id,
        name: created.name,
        unit: created.unit,
        cost: created.cost,
        price: created.price,
        billing: u.rozliczenie,
      });
    }

    // 4) PAKIETY
    const existingPkgs = tx.select().from(schema.offerPackages).all();
    const itemsById = new Map(existingItems.map((r) => [r.id, r]));
    const svcsById = new Map(existingSvcs.map((r) => [r.id, r]));
    const priceSource: PriceSource = {
      cost: (source, id) =>
        id === null ? null : source === "warehouse" ? itemsById.get(id)?.purchasePrice ?? null : source === "service" ? svcsById.get(id)?.cost ?? null : null,
      price: (source, id) => {
        if (id === null) return null;
        if (source === "warehouse") {
          const it = itemsById.get(id);
          return it ? effectiveSalePrice(it, company.warehouseMarkup) : null;
        }
        return source === "service" ? svcsById.get(id)?.price ?? null : null;
      },
      label: (source, id) => {
        if (id === null) return null;
        const r = source === "warehouse" ? itemsById.get(id) : svcsById.get(id);
        return r ? { name: r.name, unit: r.unit } : null;
      },
    };

    for (const p of pakiety) {
      if (existingPkgs.some((x) => normName(x.name) === normName(p.name))) {
        rep.pakiety.skipped.push({ key: p.key, name: p.name, reason: "pakiet o tej nazwie już jest — pominięty w całości" });
        continue;
      }
      const resolved = p.items.map((it, i) => {
        const id = it.source === "warehouse" ? itemIdByKey.get(it.ref) : svcIdByKey.get(it.ref);
        if (id === undefined) throw new SeedError(`Pakiet „${p.name}”, pozycja ${i + 1}: nierozwiązany ref „${it.ref}”`);
        const row = it.source === "warehouse" ? itemsById.get(id) : svcsById.get(id);
        if (it.source === "warehouse" && (row as { isArchived?: boolean })?.isArchived)
          rep.warnings.push(`Pakiet „${p.name}”: towar #${id} „${row?.name}” jest ZARCHIWIZOWANY — sprawdź pakiet po seedzie.`);
        if (it.source === "service" && (row as { active?: boolean })?.active === false)
          rep.warnings.push(`Pakiet „${p.name}”: usługa #${id} „${row?.name}” jest NIEAKTYWNA — sprawdź pakiet po seedzie.`);
        return { ...it, id, row: row! };
      });

      // Nagłówek jak parsePackageHead (src/routes/offers.ts).
      const params =
        p.mode === "parametric"
          ? JSON.stringify(
              p.params.map((d) => ({ key: d.key, label: d.label || d.key, default: d.default ?? 0, min: d.min ?? 0, max: d.max ?? undefined }))
            )
          : "[]";
      const pkg = tx
        .insert(schema.offerPackages)
        .values({
          name: p.name.trim(),
          category: p.category as (typeof OFFER_SECTION_CATEGORIES)[number],
          manufacturer: p.manufacturer?.trim() || null,
          description: p.description?.trim() || null,
          mode: p.mode as (typeof OFFER_PACKAGE_MODES)[number],
          params,
          active: p.active,
          position: p.position,
        })
        .returning()
        .get();
      // Pozycje jak writePackageItemsSync: position = 1..n, nazwa/jednostka ze źródła.
      resolved.forEach((it, i) => {
        tx.insert(schema.offerPackageItems)
          .values({
            packageId: pkg.id,
            position: i + 1,
            source: it.source,
            warehouseItemId: it.source === "warehouse" ? it.id : null,
            serviceId: it.source === "service" ? it.id : null,
            name: it.row.name,
            unit: it.row.unit || "szt",
            kind: it.kind as (typeof OFFER_ITEM_KINDS)[number],
            billing: it.billing as (typeof OFFER_ITEM_BILLINGS)[number],
            qtyBase: it.qtyBase,
            qtyPerParam: it.qtyPerParam,
            paramKey: it.paramKey || null,
            qtyRound: it.qtyRound as (typeof OFFER_QTY_ROUNDINGS)[number],
            slot: it.slot || null,
            paramMin: it.paramMin,
            paramMax: it.paramMax,
            unitPriceOverride: it.unitPriceOverride,
          })
          .run();
      });
      logActivity(tx, {
        entityType: "offer_package",
        entityId: pkg.id,
        user: actor,
        action: "created",
        summary: `Dodano pakiet ofertowy „${pkg.name}”`,
      });

      // Kontrola: rozwinięcie tą samą funkcją co oferta (expandPackage).
      const pkgItems = tx.select().from(schema.offerPackageItems).where(eq(schema.offerPackageItems.packageId, pkg.id)).all();
      const exp = expandPackage(pkg, pkgItems, {}, priceSource);
      if (exp.missingPrices.length)
        rep.warnings.push(`Pakiet „${pkg.name}”: brak ceny w kartotece dla ${exp.missingPrices.join(", ")} — oferta z tego pakietu zostanie odrzucona, dopóki ceny nie będzie.`);
      const oneTime = round2(exp.drafts.filter((d) => d.billing === "one_time").reduce((s, d) => s + d.qty * d.unitPrice, 0));
      const monthly = round2(exp.drafts.filter((d) => d.billing === "monthly").reduce((s, d) => s + d.qty * d.unitPrice, 0));
      const cost = exp.drafts.some((d) => d.unitCost === null)
        ? null
        : round2(exp.drafts.reduce((s, d) => s + d.qty * (d.unitCost ?? 0), 0));
      const total = round2(oneTime + monthly);
      const match = Math.abs(total - p.kontrola.cenaPrzyDomyslnych) < 0.005;
      if (!match)
        rep.warnings.push(
          `Pakiet „${pkg.name}”: przy parametrach domyślnych wychodzi ${fmtZl(total)}, a analiza zakładała ${fmtZl(p.kontrola.cenaPrzyDomyslnych)} (inna cena towaru/usługi już w bazie albo narzut).`
        );

      // Ilości niepodzielne: każda wartość całkowita parametru z zakresu (pozostałe domyślne).
      const defs = parsePackageParams(pkg.params);
      for (const d of defs) {
        const lo = Math.ceil(d.min ?? 0);
        const hi = Math.floor(d.max ?? Math.max(lo, d.default ?? 0) + 64);
        for (let v = lo; v <= hi; v++) {
          const e = expandPackage(pkg, pkgItems, { [d.key]: v }, priceSource);
          for (const dr of e.drafts) {
            if (dr.source === "warehouse" && isIntegerUnit(dr.unit) && !Number.isInteger(dr.qty))
              throw new SeedError(`Pakiet „${pkg.name}”: przy ${d.key}=${v} pozycja „${dr.name}” ma ułamkową ilość ${dr.qty} ${dr.unit} — popraw mnożnik/zaokrąglenie.`);
          }
        }
      }

      const labelOf = new Map(defs.map((d) => [d.key, d.label || d.key]));
      const ruleOf = (it: (typeof resolved)[number]) => {
        const base = it.qtyBase ? String(it.qtyBase).replace(".", ",") : "";
        if (p.mode !== "parametric" || !it.paramKey || !it.qtyPerParam) return base || "0";
        const per = `${String(it.qtyPerParam).replace(".", ",")} × ${labelOf.get(it.paramKey) ?? it.paramKey}`;
        return base ? `${base} + ${per}` : per;
      };
      const lines: SeedPackageLine[] = exp.drafts.map((d) => {
        const src = resolved.find((r) => (d.source === "warehouse" ? r.id === d.warehouseItemId && r.source === "warehouse" : r.id === d.serviceId && r.source === "service"));
        return { name: d.name, unit: d.unit, qty: d.qty, unitPrice: d.unitPrice, billing: d.billing, rule: src ? ruleOf(src) : "" };
      });

      existingPkgs.push(pkg);
      rep.pakiety.added.push({
        key: p.key,
        id: pkg.id,
        name: pkg.name,
        active: pkg.active,
        description: pkg.description,
        params: defs.map((d) => ({ key: d.key, label: d.label || d.key, default: d.default ?? 0 })),
        lines,
        oneTime,
        monthly,
        cost,
        expected: p.kontrola.cenaPrzyDomyslnych,
        match,
      });
    }

    if (opts.apply && opts.user && (rep.towary.added.length || rep.uslugi.added.length || rep.pakiety.added.length)) {
      // Wpis „kto i kiedy zasiał” w dzienniku zmian systemowych (jak kopie bazy w Konserwacji).
      // Tylko z panelu (jest zalogowany użytkownik) — skrypt awaryjny zostawia dziennik jak dawniej.
      logActivity(tx, {
        entityType: "database",
        entityId: 0,
        user: actor,
        action: "created",
        summary:
          `${SEED_LOG_PREFIX}: towary ${rep.towary.added.length}, usługi ${rep.uslugi.added.length}, pakiety ${rep.pakiety.added.length}` +
          (rep.backupPath ? `; kopia bazy przed zasianiem: ${rep.backupPath.split("/").pop()}` : ""),
      });
    }

    rep.after = {
      towary: tx.select().from(schema.warehouseItems).all().length,
      uslugi: tx.select().from(schema.services).all().length,
      pakiety: tx.select().from(schema.offerPackages).all().length,
      pozycjePakietow: tx.select().from(schema.offerPackageItems).all().length,
    };
    if (!opts.apply) throw new DryRunRollback();
  };

  try {
    db.transaction(run);
  } catch (e) {
    if (!(e instanceof DryRunRollback)) throw e;
  }

  // --- Ostrzeżenia o danych (niezależne od bazy) -----------------------------
  for (const t of towary) {
    if (!rep.towary.added.some((a) => a.klucz === t.klucz)) continue;
    if (t.doWeryfikacji) rep.toVerify.push(`Towar ${t.sku ?? t.klucz} „${t.nazwa}”: ${t.doWeryfikacji}`);
    else if (t.cenaZakupu === null) rep.toVerify.push(`Towar ${t.sku ?? t.klucz} „${t.nazwa}”: brak ceny zakupu.`);
    const m = marginOf(t.cenaZakupu, t.cenaSprzedazy);
    if (m && m.marginPct < MARGIN_WARN_PCT)
      rep.warnings.push(`Towar ${t.sku} „${t.nazwa}”: marża ${String(m.marginPct).replace(".", ",")}% (< ${MARGIN_WARN_PCT}%).`);
  }
  for (const u of uslugi) {
    if (!rep.uslugi.added.some((a) => a.klucz === u.klucz)) continue;
    if (u.doWeryfikacji) rep.toVerify.push(`Usługa „${u.nazwa}”: ${u.doWeryfikacji}`);
  }
  return rep;
}

/** Plan „na sucho”: pełny przebieg w transakcji, która na końcu jest wycofywana. Nic nie zapisuje. */
export function planCatalogSeed(opts: { dbPath?: string } = {}): CatalogSeedReport {
  return runCatalogSeed({ apply: false, dbPath: opts.dbPath });
}

let applying = false;
/** Czy zasiewanie właśnie trwa (blokada równoczesnego uruchomienia w tym procesie). */
export function isCatalogSeedRunning(): boolean {
  return applying;
}

export class SeedBusyError extends SeedError {}

/**
 * Zapis: kopia bazy (online backup do `data/backups/`) → jedna transakcja.
 * Gdy nie ma nic do dodania — bez kopii i bez wpisu w dzienniku.
 */
export async function applyCatalogSeed(opts: { user?: ActivityUser; dbPath?: string } = {}): Promise<CatalogSeedReport> {
  if (applying) throw new SeedBusyError("Zasiewanie katalogu już trwa — poczekaj na jego koniec.");
  applying = true;
  try {
    // Plan przed kopią: przy „nic do dodania” nie produkujemy pustych kopii bazy.
    const plan = runCatalogSeed({ apply: false, dbPath: opts.dbPath });
    const nothing = !plan.towary.added.length && !plan.uslugi.added.length && !plan.pakiety.added.length;
    if (nothing) return { ...plan, mode: "apply" };
    const backupPath = await backupCurrent(SEED_BACKUP_LABEL);
    return runCatalogSeed({ apply: true, user: opts.user, dbPath: opts.dbPath, backupPath });
  } finally {
    applying = false;
  }
}

// ---------------------------------------------------------------------------
// Stan po zasianiu i lista „do przejrzenia” — liczone NA ŻYWO z bazy
// ---------------------------------------------------------------------------

export interface CatalogReviewEntry {
  type: "item" | "service";
  id: number;
  name: string;
  /** Adres w aplikacji, pod którym otwiera się edycja tej pozycji. */
  link: string;
  /** Konkretne, sprawdzalne problemy (znikają po poprawie). */
  problems: string[];
  /** true = brak twardego problemu, pozycja czeka tylko na potwierdzenie (zapis kartoteki). */
  confirmOnly: boolean;
  /** Uwaga z analizy (dlaczego pozycja jest na liście). */
  note: string | null;
  purchasePrice?: number | null;
  salePrice?: number | null;
  cost?: number;
  price?: number;
  unit: string;
}

export interface CatalogReview {
  /** Ile pozycji było na liście kontrolnej przy zasianiu (wszystkie z uwagą „do weryfikacji”). */
  total: number;
  /** Ile z nich jest w bazie jako zasiane (reszta była już wcześniej — nie dotyczy). */
  seeded: number;
  open: CatalogReviewEntry[];
  marginThreshold: number;
}

/**
 * Lista kontrolna po zasianiu. Bierze pozycje seeda z uwagą „do weryfikacji”
 * (albo bez ceny zakupu) i sprawdza ich AKTUALNY stan w bazie:
 *  - towar: brak ceny sprzedaży / zakupu, marża poniżej progu (ustawienia firmy,
 *    a gdy tam 0 — 20%), „model do ustalenia” w nazwie;
 *  - usługa: koszt własny 0 zł;
 *  - gdy twardych problemów nie ma, pozycja czeka na potwierdzenie — znika, gdy
 *    ktoś zapisze ją w aplikacji (`updated_by` ustawione), bo np. „rozjechana cena
 *    zakupu” nie ma automatycznego kryterium poprawności.
 * Zarchiwizowany towar / nieaktywna usługa = decyzja podjęta, pozycja znika.
 */
const pct = (n: number) => n.toLocaleString("pl-PL", { maximumFractionDigits: 1 });

export function catalogReview(): CatalogReview {
  const data = loadSeedData();
  const { values: company } = getCompanyConfig();
  const threshold = company.minMarginPct > 0 ? company.minMarginPct : MARGIN_WARN_PCT;
  const items = db.select().from(schema.warehouseItems).where(eq(schema.warehouseItems.createdBy, SEED_LOGIN)).all();
  const svcs = db.select().from(schema.services).where(eq(schema.services.createdBy, SEED_LOGIN)).all();
  const open: CatalogReviewEntry[] = [];
  let total = 0;
  let seeded = 0;

  for (const t of data.towary) {
    if (!t.doWeryfikacji && t.cenaZakupu !== null) continue;
    total++;
    const row =
      (t.sku && items.find((x) => x.sku && normSku(x.sku) === normSku(t.sku))) ||
      (t.kodProducenta && items.find((x) => x.manufacturerCode && normCode(x.manufacturerCode) === normCode(t.kodProducenta))) ||
      items.find((x) => normName(x.name) === normName(t.nazwa)) ||
      null;
    if (!row) continue;
    seeded++;
    if (row.isArchived) continue;
    const problems: string[] = [];
    const sale = effectiveSalePrice(row, company.warehouseMarkup);
    if (sale === null) problems.push("Brak ceny sprzedaży");
    if (row.purchasePrice === null) problems.push("Brak ceny zakupu");
    const m = marginOf(row.purchasePrice, sale);
    if (m && m.marginPct < threshold)
      problems.push(`Marża ${pct(m.marginPct)}% — poniżej progu ${pct(threshold)}%`);
    if (/model do ustalenia/i.test(row.name)) problems.push("Brak modelu — w nazwie jest „model do ustalenia”");
    const confirmOnly = problems.length === 0;
    if (confirmOnly && row.updatedBy) continue;
    open.push({
      type: "item",
      id: row.id,
      name: row.name,
      link: `/technical/magazyn?item=${row.id}`,
      problems,
      confirmOnly,
      note: t.doWeryfikacji ?? (t.cenaZakupu === null ? "Brak ceny zakupu." : null),
      purchasePrice: row.purchasePrice,
      salePrice: row.salePrice,
      unit: row.unit,
    });
  }

  for (const u of data.uslugi) {
    if (!u.doWeryfikacji) continue;
    total++;
    const row =
      svcs.find((x) => normName(x.name) === normName(u.nazwa)) ||
      // Nazwa poprawiona po zasianiu → po uwadze z analizy w opisie.
      svcs.find((x) => u.doWeryfikacji && (x.description ?? "").includes(u.doWeryfikacji)) ||
      null;
    if (!row) continue;
    seeded++;
    if (!row.active) continue;
    const problems: string[] = [];
    if (!(row.cost > 0)) problems.push("Koszt własny 0 zł — marża ofert będzie zawyżona");
    const confirmOnly = problems.length === 0;
    if (confirmOnly && row.updatedBy) continue;
    open.push({
      type: "service",
      id: row.id,
      name: row.name,
      link: `/technical/uslugi?edit=${row.id}`,
      problems,
      confirmOnly,
      note: u.doWeryfikacji,
      cost: row.cost,
      price: row.price,
      unit: row.unit,
    });
  }
  return { total, seeded, open, marginThreshold: threshold };
}

export interface CatalogSeedStatus {
  /** Ostatnie zasianie z panelu/skryptu (wpis w dzienniku zmian), null = nie było. */
  lastRun: { at: string; by: string | null; summary: string } | null;
  /** Ile wierszy w bazie pochodzi z seeda (po `created_by`). */
  seededRows: { towary: number; uslugi: number };
  running: boolean;
}

export function catalogSeedStatus(): CatalogSeedStatus {
  const last = db
    .select()
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, "database"), like(schema.activityLog.summary, `${SEED_LOG_PREFIX}%`)))
    .orderBy(desc(schema.activityLog.id))
    .limit(1)
    .get();
  return {
    lastRun: last ? { at: last.createdAt, by: last.userLabel, summary: last.summary ?? "" } : null,
    seededRows: {
      towary: db.select().from(schema.warehouseItems).where(eq(schema.warehouseItems.createdBy, SEED_LOGIN)).all().length,
      uslugi: db.select().from(schema.services).where(eq(schema.services.createdBy, SEED_LOGIN)).all().length,
    },
    running: applying,
  };
}

