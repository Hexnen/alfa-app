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
import { billingRuleError } from "./offer-item-billing.js";
import type { OfferItemBilling, OfferItemKind } from "../db/schema.js";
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

/**
 * TRWAŁY IDENTYFIKATOR zasianych wierszy (bugfixy po 1.26.2) bez migracji: przy
 * zapisie jeden wpis w `activity_log` (`entity_type = 'catalog_seed'`,
 * `field = 'seed_map'`, JSON `{ towary: {klucz: id}, uslugi: {klucz: id} }` w
 * `new_value`). Dziennik nie jest edytowalny z aplikacji, więc mapa przeżywa zmianę
 * nazwy, SKU i opisu — lista „do przejrzenia” dopasowuje po niej pozycję
 * przemianowaną i bez SKU (wcześniej wypadała z listy). Żadna trasa dziennika
 * (historia obiektu, karta szansy, kalendarz, Kadry) tego typu nie czyta.
 * Docelowo: kolumna `seed_key` w kartotekach (migracja).
 */
export const SEED_MAP_ENTITY = "catalog_seed";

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
    /** `deleted` — zasiana wcześniej i usunięta ręcznie: pomijamy, nie wskrzeszamy (T3). */
    skipped: { klucz: string; reason: string; existingId: number; name: string; deleted?: boolean }[];
  };
  uslugi: {
    added: { klucz: string; id: number; name: string; unit: string; cost: number; price: number; billing: "one_time" | "monthly" }[];
    skipped: { klucz: string; reason: string; existingId: number; name: string; deleted?: boolean }[];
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
    skipped: { key: string; reason: string; name: string; deleted?: boolean }[];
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
      // Rozliczenie wynika z rodzaju (Sprzęt/Robocizna jednorazowo, Abonament miesięcznie).
      const ruleErr = billingRuleError(it.kind as OfferItemKind, it.billing as OfferItemBilling, `${w}: `);
      if (ruleErr) throw new SeedError(ruleErr);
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
    /*
     * T3 (test 2026-11-28): najpierw MAPA zasiewu (`seed_map` w dzienniku — trwały
     * identyfikator „klucz katalogu → id”), dopiero potem treść. Przemianowana albo
     * zarchiwizowana zasiana pozycja zostaje sobą — ponowne zasianie jej nie dubluje.
     * Klucz z mapy, którego wiersza już nie ma (usunięty ręcznie), jest POMIJANY
     * jawnie („usunięta ręcznie — pominięta”), nie wskrzeszany po cichu.
     */
    const seedMap = readSeedMap(tx);
    const deletedItemKeys = new Set<string>();
    const deletedSvcKeys = new Set<string>();
    /*
     * Zasiania sprzed mapy (albo klucze, których mapa nie zna): to samo dopasowanie co lista
     * „Do przejrzenia” (`alignSeeded` — treść, potem kolejność wstawiania między dopasowanymi
     * sąsiadami), tylko wśród wierszy z zasiewu. Przemianowany stary wiersz nie wraca jako drugi.
     */
    const itemAlign = alignSeeded(
      towary,
      existingItems.filter((x) => x.createdBy === SEED_LOGIN),
      (t) => seedMap.towary.get(t.klucz),
      (t, free) =>
        (t.sku && free.find((x) => x.sku && normSku(x.sku) === normSku(t.sku))) ||
        (t.kodProducenta && free.find((x) => x.manufacturerCode && normCode(x.manufacturerCode) === normCode(t.kodProducenta))) ||
        free.find((x) => normName(x.name) === normName(t.nazwa)) ||
        undefined
    );
    for (const [ti, t] of towary.entries()) {
      const mappedId = seedMap.towary.get(t.klucz);
      if (mappedId !== undefined) {
        // Wiersz z tym id, ale nie z zasiewu = id użyte ponownie po usunięciu → traktujemy jak usunięty.
        const row = existingItems.find((x) => x.id === mappedId && x.createdBy === SEED_LOGIN);
        if (row) {
          itemIdByKey.set(t.klucz, row.id);
          rep.towary.skipped.push({
            klucz: t.klucz,
            existingId: row.id,
            name: t.nazwa,
            reason: `już jest (zasiany wcześniej): #${row.id} „${row.name}”${row.isArchived ? " [ZARCHIWIZOWANY]" : ""}`,
          });
        } else {
          deletedItemKeys.add(t.klucz);
          rep.towary.skipped.push({
            klucz: t.klucz,
            existingId: mappedId,
            name: t.nazwa,
            reason: `usunięty ręcznie po zasianiu (był #${mappedId}) — pominięty, nie wskrzeszamy`,
            deleted: true,
          });
        }
        continue;
      }
      // Kolejność dopasowania: wiersz z zasiewu (wyżej) → SKU → kod producenta → nazwa (bez wielkości liter).
      let match: { row: (typeof existingItems)[number]; by: string } | null = null;
      const alignedItem = itemAlign.get(ti);
      if (alignedItem) match = { row: alignedItem, by: "zasiany wcześniej" };
      if (!match && t.sku) {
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
    const svcAlign = alignSeeded(
      uslugi,
      existingSvcs.filter((x) => x.createdBy === SEED_LOGIN),
      (u) => seedMap.uslugi.get(u.klucz),
      (u, free) =>
        free.find((x) => normName(x.name) === normName(u.nazwa)) ||
        free.find((x) => !!u.doWeryfikacji && (x.description ?? "").includes(u.doWeryfikacji)) ||
        undefined
    );
    for (const [ui, u] of uslugi.entries()) {
      const mappedId = seedMap.uslugi.get(u.klucz);
      if (mappedId !== undefined) {
        const row = existingSvcs.find((x) => x.id === mappedId && x.createdBy === SEED_LOGIN);
        if (row) {
          svcIdByKey.set(u.klucz, row.id);
          rep.uslugi.skipped.push({
            klucz: u.klucz,
            existingId: row.id,
            name: u.nazwa,
            reason: `już jest (zasiana wcześniej): #${row.id} „${row.name}”${row.active ? "" : " [NIEAKTYWNA]"}`,
          });
        } else {
          deletedSvcKeys.add(u.klucz);
          rep.uslugi.skipped.push({
            klucz: u.klucz,
            existingId: mappedId,
            name: u.nazwa,
            reason: `usunięta ręcznie po zasianiu (była #${mappedId}) — pominięta, nie wskrzeszamy`,
            deleted: true,
          });
        }
        continue;
      }
      const aligned = svcAlign.get(ui);
      const r = aligned ?? existingSvcs.find((x) => normName(x.name) === normName(u.nazwa));
      if (r) {
        svcIdByKey.set(u.klucz, r.id);
        rep.uslugi.skipped.push({
          klucz: u.klucz,
          existingId: r.id,
          name: u.nazwa,
          reason: `już jest (${aligned ? "zasiana wcześniej" : "nazwa"}): #${r.id} „${r.name}”${r.active ? "" : " [NIEAKTYWNA]"}`,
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
    /** id pakietu → nazwa przy utworzeniu (z dziennika), do rozpoznania przemianowanych. */
    const createdPkgNames = new Map<number, string>();
    for (const row of tx
      .select({ id: schema.activityLog.entityId, summary: schema.activityLog.summary })
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "offer_package"), eq(schema.activityLog.action, "created")))
      .orderBy(schema.activityLog.id)
      .all()) {
      const m = /^Dodano pakiet ofertowy „(.+)”$/.exec(row.summary ?? "");
      if (m && row.id != null) createdPkgNames.set(row.id, normName(m[1]));
    }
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
      const mappedPkgId = seedMap.pakiety.get(p.key);
      if (mappedPkgId !== undefined) {
        const row = existingPkgs.find((x) => x.id === mappedPkgId);
        rep.pakiety.skipped.push(
          row
            ? { key: p.key, name: p.name, reason: `już jest (zasiany wcześniej): #${row.id} „${row.name}” — pominięty w całości` }
            : { key: p.key, name: p.name, reason: `usunięty ręcznie po zasianiu (był #${mappedPkgId}) — pominięty, nie wskrzeszamy`, deleted: true }
        );
        continue;
      }
      if (existingPkgs.some((x) => normName(x.name) === normName(p.name))) {
        rep.pakiety.skipped.push({ key: p.key, name: p.name, reason: "pakiet o tej nazwie już jest — pominięty w całości" });
        continue;
      }
      // Zasianie sprzed mapy pakietów, pakiet przemianowany: poznajemy go po wpisie „Dodano pakiet ofertowy „<nazwa z danych>””.
      const renamed = existingPkgs.find((x) => createdPkgNames.get(x.id) === normName(p.name));
      if (renamed) {
        rep.pakiety.skipped.push({
          key: p.key,
          name: p.name,
          reason: `już jest (zasiany wcześniej, dziś „${renamed.name}”): #${renamed.id} — pominięty w całości`,
        });
        continue;
      }
      // …a gdy pakiet o tej nazwie powstał i został usunięty — też go nie wskrzeszamy po cichu.
      const goneId = [...createdPkgNames].find(([id, n]) => n === normName(p.name) && !existingPkgs.some((x) => x.id === id))?.[0];
      if (goneId !== undefined) {
        rep.pakiety.skipped.push({
          key: p.key,
          name: p.name,
          reason: `usunięty ręcznie po zasianiu (był #${goneId}) — pominięty, nie wskrzeszamy`,
          deleted: true,
        });
        continue;
      }
      const goneRef = p.items.find((it) => (it.source === "warehouse" ? deletedItemKeys : deletedSvcKeys).has(it.ref));
      if (goneRef) {
        rep.pakiety.skipped.push({
          key: p.key,
          name: p.name,
          reason: `pozycja „${goneRef.ref}” została usunięta ręcznie po zasianiu — pakiet pominięty (dodaj go ręcznie, jeśli jest potrzebny)`,
        });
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
      // T12: ta sama usługa/towar bywa w pakiecie dwa razy (np. dwie linie „Montaż”) —
      // linia rozwinięcia bierze PIERWSZĄ jeszcze nieużytą pozycję pakietu (kolejność zachowana).
      // Przy kilku kandydatach (sloty, dwie linie tej samej usługi) wygrywa ten, którego
      // ilość przy parametrach domyślnych jest najbliższa ilości w rozwinięciu.
      const usedLines = new Set<number>();
      const defaultOf = new Map(defs.map((d) => [d.key, d.default ?? 0]));
      const rawQty = (it: (typeof resolved)[number]) =>
        (it.qtyBase ?? 0) + (p.mode === "parametric" && it.paramKey ? (it.qtyPerParam ?? 0) * (defaultOf.get(it.paramKey) ?? 0) : 0);
      const lines: SeedPackageLine[] = exp.drafts.map((d) => {
        let idx = -1;
        resolved.forEach((r, i) => {
          if (usedLines.has(i)) return;
          const same = d.source === "warehouse" ? r.id === d.warehouseItemId && r.source === "warehouse" : r.id === d.serviceId && r.source === "service";
          if (!same) return;
          if (idx < 0 || Math.abs(rawQty(r) - d.qty) < Math.abs(rawQty(resolved[idx]) - d.qty)) idx = i;
        });
        if (idx >= 0) usedLines.add(idx);
        const src = idx >= 0 ? resolved[idx] : undefined;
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

    if (opts.apply && (rep.towary.added.length || rep.uslugi.added.length || rep.pakiety.added.length)) {
      logActivity(tx, {
        entityType: SEED_MAP_ENTITY,
        entityId: 0,
        user: actor,
        action: "created",
        field: "seed_map",
        newValue: JSON.stringify({
          towary: Object.fromEntries(rep.towary.added.map((a) => [a.klucz, a.id])),
          uslugi: Object.fromEntries(rep.uslugi.added.map((a) => [a.klucz, a.id])),
          pakiety: Object.fromEntries(rep.pakiety.added.map((a) => [a.key, a.id])),
        }),
        summary: `Mapa zasianych pozycji katalogu: towary ${rep.towary.added.length}, usługi ${rep.uslugi.added.length}, pakiety ${rep.pakiety.added.length}`,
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

/**
 * Mapa klucz → id ze wszystkich wpisów `seed_map` (późniejsze zasiania dokładają klucze).
 * PIERWSZY wpis klucza wygrywa (T3): późniejszy wpis tego samego klucza oznacza duplikat
 * z czasów, gdy zasiew dopasowywał tylko po nazwie — oryginał (być może przemianowany)
 * ma zostać tym, który śledzimy.
 */
function readSeedMap(dbx: Pick<typeof db, "select"> = db): {
  towary: Map<string, number>;
  uslugi: Map<string, number>;
  pakiety: Map<string, number>;
} {
  const out = { towary: new Map<string, number>(), uslugi: new Map<string, number>(), pakiety: new Map<string, number>() };
  const rows = dbx
    .select({ newValue: schema.activityLog.newValue })
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, SEED_MAP_ENTITY), eq(schema.activityLog.field, "seed_map")))
    .orderBy(schema.activityLog.id)
    .all();
  for (const r of rows) {
    try {
      const v = JSON.parse(r.newValue ?? "{}") as {
        towary?: Record<string, number>;
        uslugi?: Record<string, number>;
        pakiety?: Record<string, number>;
      };
      for (const [k, id] of Object.entries(v.towary ?? {})) if (Number.isInteger(id) && !out.towary.has(k)) out.towary.set(k, id);
      for (const [k, id] of Object.entries(v.uslugi ?? {})) if (Number.isInteger(id) && !out.uslugi.has(k)) out.uslugi.set(k, id);
      for (const [k, id] of Object.entries(v.pakiety ?? {})) if (Number.isInteger(id) && !out.pakiety.has(k)) out.pakiety.set(k, id);
    } catch {
      /* uszkodzony wpis — pomijamy, zostaje dopasowanie po treści */
    }
  }
  return out;
}

/**
 * Dopasowanie zasianych wierszy do danych seeda: (1) mapa z dziennika (trwała),
 * (2) SKU / kod producenta / nazwa, (3) dla zasiań sprzed mapy — POZYCJA: seed
 * wstawia wiersze w jednej transakcji w kolejności danych, więc niedopasowane
 * wiersze między dwoma dopasowanymi sąsiadami (rosnące id) odpowiadają
 * niedopasowanym wpisom danych między nimi — o ile liczby się zgadzają.
 */
function alignSeeded<T, R extends { id: number }>(
  data: T[],
  rows: R[],
  byMap: (t: T) => number | undefined,
  byContent: (t: T, free: R[]) => R | undefined
): Map<number, R> {
  const out = new Map<number, R>();
  const used = new Set<number>();
  const rowById = new Map(rows.map((r) => [r.id, r]));
  data.forEach((t, i) => {
    const id = byMap(t);
    const r = id !== undefined ? rowById.get(id) : undefined;
    if (r && !used.has(r.id)) {
      out.set(i, r);
      used.add(r.id);
    }
  });
  data.forEach((t, i) => {
    if (out.has(i)) return;
    const r = byContent(t, rows.filter((x) => !used.has(x.id)));
    if (r) {
      out.set(i, r);
      used.add(r.id);
    }
  });
  const sorted = [...rows].sort((a, b) => a.id - b.id);
  let prevIdx = -1;
  for (let i = 0; i <= data.length; i++) {
    if (i < data.length && !out.has(i)) continue;
    const gapData = [] as number[];
    for (let k = prevIdx + 1; k < i; k++) gapData.push(k);
    if (gapData.length) {
      const lo = prevIdx >= 0 ? out.get(prevIdx)!.id : -Infinity;
      const hi = i < data.length ? out.get(i)!.id : Infinity;
      const gapRows = sorted.filter((r) => !used.has(r.id) && r.id > lo && r.id < hi);
      if (gapRows.length === gapData.length)
        gapData.forEach((k, j) => {
          out.set(k, gapRows[j]);
          used.add(gapRows[j].id);
        });
    }
    prevIdx = i;
  }
  return out;
}

/** Znacznik czasu z bazy: `YYYY-MM-DD HH:MM:SS` (SQLite, UTC) albo ISO. */
const tsOf = (s: string | null | undefined): number =>
  s ? Date.parse(/^\d{4}-\d\d-\d\d \d/.test(s) ? `${s.replace(" ", "T")}Z` : s) : NaN;

/**
 * H1 (test 2026-11-28): pozycja „tylko potwierdź” znika dopiero, gdy ktoś POTWIERDZIŁ
 * albo ZMIENIŁ cenę (`price_updated_at` późniejszy niż zasianie — zasiew stempluje cenę
 * wstecz). Dawniej wystarczało `updated_by`, czyli dowolny zapis (sama nazwa, przywrócenie
 * z archiwum) — pozycja wypadała z listy bez sprawdzenia ceny.
 */
function priceTouchedAfterSeed(row: { priceUpdatedAt: string | null; createdAt: string | null }): boolean {
  const p = tsOf(row.priceUpdatedAt);
  const c = tsOf(row.createdAt);
  return Number.isFinite(p) && Number.isFinite(c) && p > c;
}

export function catalogReview(): CatalogReview {
  const data = loadSeedData();
  const { values: company } = getCompanyConfig();
  const threshold = company.minMarginPct > 0 ? company.minMarginPct : MARGIN_WARN_PCT;
  const items = db.select().from(schema.warehouseItems).where(eq(schema.warehouseItems.createdBy, SEED_LOGIN)).all();
  const svcs = db.select().from(schema.services).where(eq(schema.services.createdBy, SEED_LOGIN)).all();
  const seedMap = readSeedMap();
  const itemRows = alignSeeded(
    data.towary,
    items,
    (t) => seedMap.towary.get(t.klucz),
    (t, free) =>
      (t.sku && free.find((x) => x.sku && normSku(x.sku) === normSku(t.sku))) ||
      (t.kodProducenta && free.find((x) => x.manufacturerCode && normCode(x.manufacturerCode) === normCode(t.kodProducenta))) ||
      free.find((x) => normName(x.name) === normName(t.nazwa)) ||
      undefined
  );
  const svcRows = alignSeeded(
    data.uslugi,
    svcs,
    (u) => seedMap.uslugi.get(u.klucz),
    (u, free) =>
      free.find((x) => normName(x.name) === normName(u.nazwa)) ||
      // Nazwa poprawiona po zasianiu → po uwadze z analizy w opisie.
      free.find((x) => !!u.doWeryfikacji && (x.description ?? "").includes(u.doWeryfikacji)) ||
      undefined
  );
  const open: CatalogReviewEntry[] = [];
  let total = 0;
  let seeded = 0;

  for (const [ti, t] of data.towary.entries()) {
    if (!t.doWeryfikacji && t.cenaZakupu !== null) continue;
    total++;
    const row = itemRows.get(ti) ?? null;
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
    if (confirmOnly && priceTouchedAfterSeed(row)) continue;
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

  for (const [ui, u] of data.uslugi.entries()) {
    if (!u.doWeryfikacji) continue;
    total++;
    const row = svcRows.get(ui) ?? null;
    if (!row) continue;
    seeded++;
    if (!row.active) continue;
    const problems: string[] = [];
    if (!(row.cost > 0)) problems.push("Koszt własny 0 zł — marża ofert będzie zawyżona");
    const confirmOnly = problems.length === 0;
    if (confirmOnly && priceTouchedAfterSeed(row)) continue;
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

