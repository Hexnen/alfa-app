/**
 * Test zasięgu techników (frontend/src/lib/technician-range.ts):
 *   npx tsx scripts/test-technician-range.ts
 *
 * Czysta logika — bez bazy i sieci, dane syntetyczne (współrzędne prawdziwych miast).
 * Zakres: reguła województwa, reguła 100 km dla techników bez województw, „bez obszaru”,
 * nieznane województwo obiektu, granica promienia, sortowanie po dystansie, formatowanie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import {
  TECHNICIAN_RANGE_KM,
  TRAVEL_FALLBACK_KMH,
  fmtMinutes,
  fmtTravel,
  initialWhoTab,
  matchesTab,
  mergeStickyIds,
  passesMapFilters,
  pickerEmptyText,
  rangeSummary,
  selectedInOtherTab,
  straightTravelInfo,
  straightTravelMinutes,
  technicianAreaKind,
  travelRequestKey,
  fmtRangeKm,
  haversineKm,
  mergePickerSelection,
  pickerDefaultOnlyInRange,
  pickerRowKeyAction,
  rangeBadgeParts,
  rangeFallbackText,
  rangeListMode,
  rangeReasonLabel,
  rankTechnicians,
  sameIdSet,
  techPickerResetKey,
  visibleAssignees,
  technicianRange,
  type RangeTarget,
  type RangeTechnician,
} from "../frontend/src/lib/technician-range.js";

let fails = 0;
let passes = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) {
    passes++;
    console.log(`  OK   ${name}`);
  } else {
    fails++;
    console.log(`  FAIL ${name}`, extra ?? "");
  }
}

const KIELCE = { lat: 50.8661, lng: 20.6286 };
const RADOM = { lat: 51.4027, lng: 21.1471 }; // mazowieckie, ~70 km od Kielc
const KRAKOW = { lat: 50.0647, lng: 19.945 }; // ~105 km od Kielc
const GDANSK = { lat: 54.352, lng: 18.6466 };
const WARSZAWA = { lat: 52.2297, lng: 21.0122 };

const obj: RangeTarget = { ...KIELCE, voivodeship: "świętokrzyskie" };

const t = (id: number, last: string, p: Partial<RangeTechnician> = {}): RangeTechnician => ({
  id,
  firstName: "Jan",
  lastName: last,
  regions: [],
  baseLat: null,
  baseLng: null,
  ...p,
});

console.log("haversine");
{
  const d = haversineKm(KIELCE, WARSZAWA);
  check("Kielce–Warszawa ≈ 152 km", Math.abs(d - 152) < 3, d);
  check("odległość punktu od siebie = 0", haversineKm(KIELCE, KIELCE) === 0);
  check("symetria", Math.abs(haversineKm(KIELCE, GDANSK) - haversineKm(GDANSK, KIELCE)) < 1e-9);
}

console.log("reguła województwa");
{
  const inRegion = technicianRange(t(1, "A", { regions: ["świętokrzyskie"], baseLat: GDANSK.lat, baseLng: GDANSK.lng }), obj);
  check("województwo obiektu w zakresie → w zasięgu (nawet z bazą daleko)", inRegion.inRange && inRegion.reason === "region");
  check("dystans liczony mimo powodu „województwo”", inRegion.distanceKm != null && inRegion.distanceKm > 400);

  const otherRegion = technicianRange(t(2, "B", { regions: ["mazowieckie"], baseLat: RADOM.lat, baseLng: RADOM.lng }), obj);
  check("zakres bez województwa obiektu → poza zasięgiem, choć baza < 100 km", !otherRegion.inRange && otherRegion.reason === null);
  check("…i nie jest „bez obszaru”", !otherRegion.noArea);

  const regionsNoBase = technicianRange(t(3, "C", { regions: ["świętokrzyskie", "łódzkie"] }), obj);
  check("województwa bez bazy → w zasięgu, dystans null", regionsNoBase.inRange && regionsNoBase.distanceKm === null);
}

console.log("reguła dystansu (bez województw)");
{
  const near = technicianRange(t(4, "D", { baseLat: RADOM.lat, baseLng: RADOM.lng }), obj);
  check("baza ~70 km → w zasięgu (dystans)", near.inRange && near.reason === "distance", near);
  const far = technicianRange(t(5, "E", { baseLat: KRAKOW.lat, baseLng: KRAKOW.lng }), obj);
  check("baza ~105 km → poza zasięgiem", !far.inRange && far.distanceKm! > TECHNICIAN_RANGE_KM, far);
  const farWider = technicianRange(t(5, "E", { baseLat: KRAKOW.lat, baseLng: KRAKOW.lng }), obj, 120);
  check("promień jako parametr (120 km) → w zasięgu", farWider.inRange);
  const edge = technicianRange(t(6, "F", { baseLat: KIELCE.lat, baseLng: KIELCE.lng }), obj, 0);
  check("granica włącznie (0 km przy promieniu 0)", edge.inRange);
}

console.log("bez obszaru");
{
  const none = technicianRange(t(7, "G"), obj);
  check("bez bazy i województw → poza zasięgiem i noArea", !none.inRange && none.noArea && none.distanceKm === null);
  check("etykieta „bez obszaru”", rangeReasonLabel(none, obj.voivodeship) === "bez obszaru");
  const nanBase = technicianRange(t(8, "H", { baseLat: Number.NaN, baseLng: 20 }), obj);
  check("NaN w bazie traktowany jak brak bazy", nanBase.noArea && nanBase.distanceKm === null);
}

console.log("nieznane województwo obiektu");
{
  const unknown: RangeTarget = { ...KIELCE, voivodeship: null };
  const withRegionsNear = technicianRange(t(9, "I", { regions: ["mazowieckie"], baseLat: RADOM.lat, baseLng: RADOM.lng }), unknown);
  check("województwa nieznane → decyduje dystans (Radom ~70 km)", withRegionsNear.inRange && withRegionsNear.reason === "distance");
  const withRegionsNoBase = technicianRange(t(10, "J", { regions: ["świętokrzyskie"] }), unknown);
  check("województwa bez bazy przy nieznanym województwie → poza zasięgiem", !withRegionsNoBase.inRange);
}

console.log("sortowanie");
{
  const ranked = rankTechnicians(
    [
      t(11, "Zet"), // bez bazy
      t(12, "Daleki", { regions: ["świętokrzyskie"], baseLat: GDANSK.lat, baseLng: GDANSK.lng }),
      t(13, "Bliski", { baseLat: RADOM.lat, baseLng: RADOM.lng }),
      t(14, "Abc"), // bez bazy, alfabetycznie przed Zet
      t(15, "Lokalny", { baseLat: KIELCE.lat, baseLng: KIELCE.lng }),
    ],
    obj
  );
  check(
    "rosnąco po dystansie, bez bazy na końcu alfabetycznie",
    ranked.map((r) => r.t.id).join(",") === "15,13,12,14,11",
    ranked.map((r) => r.t.id)
  );
  check("rankTechnicians nie gubi techników", ranked.length === 5);
}

console.log("formatowanie");
{
  check("fmtRangeKm(44.6) = ~45 km", fmtRangeKm(44.6) === "~45 km");
  check("fmtRangeKm(0.4) = <1 km", fmtRangeKm(0.4) === "<1 km");
  check("fmtRangeKm(null) = ''", fmtRangeKm(null) === "");
  const r = technicianRange(t(16, "K", { regions: ["świętokrzyskie"] }), obj);
  check("etykieta województwa", rangeReasonLabel(r, "świętokrzyskie") === "woj. świętokrzyskie");
  const d = technicianRange(t(17, "L", { baseLat: RADOM.lat, baseLng: RADOM.lng }), obj);
  check("etykieta dystansu", rangeReasonLabel(d, "świętokrzyskie") === `baza ≤ ${TECHNICIAN_RANGE_KM} km`);
  const far = technicianRange(t(18, "M", { baseLat: KRAKOW.lat, baseLng: KRAKOW.lng }), obj);
  check("etykieta za daleko", rangeReasonLabel(far, "świętokrzyskie") === `baza > ${TECHNICIAN_RANGE_KM} km`);
  const outside = technicianRange(t(19, "N", { regions: ["pomorskie"], baseLat: RADOM.lat, baseLng: RADOM.lng }), obj);
  check("etykieta spoza województw (baza blisko nie zmienia)", outside.outsideRegions && rangeReasonLabel(outside, "świętokrzyskie") === "spoza województw");
}

console.log("D1 — nikt bez obszaru / nikt w zasięgu → pełna lista");
{
  const list = [t(31, "Cc"), t(32, "Aa"), t(33, "Bb")];
  const noArea = rankTechnicians(list, obj);
  check("nikt nie ma obszaru → tryb no-area", rangeListMode(noArea) === "no-area");
  check("…chipy = wszyscy (3)", visibleAssignees(list, noArea, []).length === 3);
  check("…komunikat „pokazuję wszystkich”", /Nikt nie ma ustawionego obszaru.*pokazuję wszystkich/.test(rangeFallbackText("no-area") ?? ""));
  check("…filtr w panelu startuje wyłączony", pickerDefaultOnlyInRange(noArea) === false);

  const farList = [
    t(34, "Gdański", { regions: ["pomorskie"] }),
    t(35, "Krakowski", { baseLat: KRAKOW.lat, baseLng: KRAKOW.lng }),
    t(36, "Pusty"),
  ];
  const none = rankTechnicians(farList, obj);
  check("obszary są, ale nikt w zasięgu → none-in-range", rangeListMode(none) === "none-in-range");
  check("…chipy = wszyscy (3)", visibleAssignees(farList, none, []).length === 3);
  check("…komunikat „nikt w zasięgu — pokazuję wszystkich”", /w zasięgu.*pokazuję wszystkich/.test(rangeFallbackText("none-in-range") ?? ""));
  check("…filtr w panelu startuje wyłączony", pickerDefaultOnlyInRange(none) === false);

  const mixedList = [...farList, t(37, "Lokalny", { baseLat: RADOM.lat, baseLng: RADOM.lng })];
  const mixed = rankTechnicians(mixedList, obj);
  check("ktoś w zasięgu → tryb range, bez komunikatu", rangeListMode(mixed) === "range" && rangeFallbackText("range") === null);
  check("…filtr w panelu startuje włączony", pickerDefaultOnlyInRange(mixed) === true);
  check(
    "…chipy = w zasięgu + wybrani spoza (w zasięgu najpierw)",
    visibleAssignees(mixedList, mixed, [34]).map((a) => a.id).join(",") === "37,34",
    visibleAssignees(mixedList, mixed, [34]).map((a) => a.id)
  );
  check("…bez wybranych tylko w zasięgu", visibleAssignees(mixedList, mixed, []).map((a) => a.id).join(",") === "37");
  check(
    "id spoza listy techników (np. nieaktywny) w trybie awaryjnym — na końcu",
    visibleAssignees([{ id: 99 }, { id: 31 }], noArea, []).map((a) => a.id).join(",") === "31,99"
  );
}

console.log("D2 — w zasięgu przed resztą");
{
  const ranked = rankTechnicians(
    [
      t(41, "Gdański", { regions: ["pomorskie"], baseLat: GDANSK.lat, baseLng: GDANSK.lng }), // poza, ~370 km
      t(42, "RegBezBazy", { regions: ["świętokrzyskie"] }), // w zasięgu, bez bazy
      t(43, "Radomski", { baseLat: RADOM.lat, baseLng: RADOM.lng }), // w zasięgu, ~70 km
      t(44, "Pusty"), // poza, bez obszaru
      t(45, "Krakowski", { baseLat: KRAKOW.lat, baseLng: KRAKOW.lng }), // poza, ~105 km
    ],
    obj
  );
  check(
    "w zasięgu (dystans, bez bazy na końcu grupy) → poza (dystans, bez bazy na końcu)",
    ranked.map((r) => r.t.id).join(",") === "43,42,45,41,44",
    ranked.map((r) => r.t.id)
  );
}

console.log("D3 — „Zastosuj” bez zmian nie brudzi");
{
  check("sameIdSet niezależny od kolejności", sameIdSet([3, 1, 2], [1, 2, 3]));
  check("sameIdSet różne zbiory", !sameIdSet([1, 2], [1, 3]) && !sameIdSet([1], [1, 2]));
  const cur = [5, 2, 9];
  const same = mergePickerSelection(cur, new Set([9, 5, 2]), [2, 9, 5]);
  check("bez zmian zestawu → ta sama tablica (ta sama kolejność)", same === cur);
  const added = mergePickerSelection(cur, new Set([5, 2, 9, 7, 1]), [1, 2, 7, 9, 5]);
  check("dodani doklejeni wg dystansu, dotychczasowi w swojej kolejności", added.join(",") === "5,2,9,1,7", added);
  const removed = mergePickerSelection(cur, new Set([9, 5]), [9, 5]);
  check("odznaczony znika, kolejność reszty bez zmian", removed.join(",") === "5,9", removed);
  const unknown = mergePickerSelection([], new Set([8]), []);
  check("id spoza rankingu nie ginie", unknown.join(",") === "8");
}

console.log("plakietka (województwo / granica 100 km)");
{
  const reg = technicianRange(t(51, "R", { regions: ["świętokrzyskie"], baseLat: GDANSK.lat, baseLng: GDANSK.lng }), obj);
  const p = rangeBadgeParts(reg, "świętokrzyskie");
  check("w zasięgu przez województwo: bez „> 100 km”, km jako „baza ~N km”", !/>/.test(p.km + p.label) && p.km.startsWith("baza ~") && p.label === "woj. świętokrzyskie", p);
  const near = technicianRange(t(52, "N", { baseLat: RADOM.lat, baseLng: RADOM.lng }), obj);
  check("w zasięgu przez dystans: „~N km” + „baza ≤ 100 km”", rangeBadgeParts(near, null).km.startsWith("~") && rangeBadgeParts(near, null).label === `baza ≤ ${TECHNICIAN_RANGE_KM} km`);
  const edge = { id: 1, inRange: false, reason: null, distanceKm: 100.4, noArea: false, outsideRegions: false };
  const ep = rangeBadgeParts(edge, null);
  check("100.4 km poza zasięgiem: „>100 km” zamiast sprzecznego „~100 km”", ep.km === `>${TECHNICIAN_RANGE_KM} km` && ep.label === `baza > ${TECHNICIAN_RANGE_KM} km`, ep);
  check("bez bazy → bez km", rangeBadgeParts(technicianRange(t(53, "X", { regions: ["świętokrzyskie"] }), obj), null).km === "");
}

console.log("klawiatura i reset panelu");
{
  check("Enter na wierszu → szczegóły", pickerRowKeyAction("Enter") === "highlight");
  check("spacja na wierszu → zaznacz", pickerRowKeyAction(" ") === "toggle");
  check("inne klawisze → nic", pickerRowKeyAction("a") === null && pickerRowKeyAction("Tab") === null);
  const k = techPickerResetKey(5, true, true);
  check("inne wydarzenie → inny klucz (panel zerowany)", techPickerResetKey(6, true, true) !== k);
  check("zniknięcie obiektu → inny klucz", techPickerResetKey(5, true, false) !== k);
  check("zamknięcie dialogu → inny klucz", techPickerResetKey(5, false, true) !== k);
  check("nowe wydarzenie ma stały klucz", techPickerResetKey(undefined, true, true) === techPickerResetKey(null, true, true));
}


console.log("F2 — odznaczony wybrany spoza zasięgu zostaje (lepcy)");
{
  const list = [
    t(61, "Lokalny", { baseLat: RADOM.lat, baseLng: RADOM.lng }),
    t(62, "Gdański", { regions: ["pomorskie"] }),
    t(63, "Daleki", { baseLat: GDANSK.lat, baseLng: GDANSK.lng }),
  ];
  const r = rankTechnicians(list, obj);
  check("wybrany spoza widoczny", visibleAssignees(list, r, [63]).some((a) => a.id === 63));
  check("po odznaczeniu bez „lepkich” znika (stare zachowanie)", !visibleAssignees(list, r, []).some((a) => a.id === 63));
  check("po odznaczeniu z lepkimi [63] zostaje", visibleAssignees(list, r, [], [63]).map((a) => a.id).join(",") === "61,63");
  const st0: number[] = [];
  const st1 = mergeStickyIds(st0, [63]);
  check("mergeStickyIds dokleja nowe", st1.join(",") === "63");
  check("mergeStickyIds bez nowych → ta sama tablica", mergeStickyIds(st1, [63]) === st1 && mergeStickyIds(st1, []) === st1);
  check("mergeStickyIds bez duplikatów", mergeStickyIds(st1, [62, 62, 63]).join(",") === "63,62");
}

console.log("F3 — tryb „nikt nie ma obszaru”: bez licznika, bez „spoza”, bez plakietek");
{
  const list = [t(71, "A"), t(72, "B"), t(73, "C")];
  const sNo = rangeSummary(rankTechnicians(list, obj), [71, 72]);
  check("no-area: showCount=false, showBadges=false, extraSelected=0", sNo.mode === "no-area" && !sNo.showCount && !sNo.showBadges && sNo.extraSelected === 0, sNo);
  const far = [t(74, "G", { regions: ["pomorskie"] }), t(75, "K", { baseLat: KRAKOW.lat, baseLng: KRAKOW.lng })];
  const sNone = rangeSummary(rankTechnicians(far, obj), [74]);
  check("none-in-range: licznik tak, „spoza” nie (wszyscy są spoza)", sNone.showCount && sNone.showBadges && sNone.extraSelected === 0 && sNone.inRange === 0, sNone);
  const mixed = [...far, t(76, "L", { baseLat: RADOM.lat, baseLng: RADOM.lng })];
  const sR = rangeSummary(rankTechnicians(mixed, obj), [74, 74, 76, 999]);
  check("range: „spoza” liczy unikalnych znanych spoza (bez duplikatów i nieznanych)", sR.mode === "range" && sR.extraSelected === 1 && sR.inRange === 1 && sR.total === 3, sR);
}

console.log("F4 — pusta lista w panelu");
{
  const base = { onlyInRange: true, query: "Brodz", inRangeCount: 1, tabCount: 3, tab: "all" as const };
  check("filtr + fraza + ktoś w zasięgu → nie twierdzi „nikt w zasięgu”", !/Nikt tutaj nie ma/.test(pickerEmptyText(base)) && /nie pasuje do „Brodz”/.test(pickerEmptyText(base)), pickerEmptyText(base));
  check("filtr, nikt w zasięgu → „odznacz Tylko w zasięgu”", /odznacz „Tylko w zasięgu”/.test(pickerEmptyText({ ...base, query: "", inRangeCount: 0 })));
  check("bez filtra, fraza → „Nikt nie pasuje”", /^Nikt nie pasuje/.test(pickerEmptyText({ ...base, onlyInRange: false })));
  check("pusta zakładka Zew → „Brak techników zewnętrznych.”", pickerEmptyText({ ...base, tab: "external", tabCount: 0 }) === "Brak techników zewnętrznych.");
}

console.log("F5/F6 — Mapa techników");
{
  check("zakres: województwa", technicianAreaKind(t(81, "R", { regions: ["mazowieckie"], baseLat: 1, baseLng: 2 })) === "regions");
  check("zakres: sama baza → okrąg", technicianAreaKind(t(82, "B", { baseLat: GDANSK.lat, baseLng: GDANSK.lng })) === "radius");
  check("zakres: nic → bez obszaru", technicianAreaKind(t(83, "N")) === "none");
  const arch = { active: false, type: "internal" };
  check("archiwalny przechodzi „Wszyscy”, nie przechodzi „Aktywni” (wybór zerowany)", passesMapFilters(arch, "all", "all") && !passesMapFilters(arch, "active", "all") && passesMapFilters(arch, "archived", "all"));
  check("filtr typu", !passesMapFilters({ active: true, type: "internal" }, "active", "external") && passesMapFilters({ active: true, type: "external" }, "active", "external"));
}

console.log("F7 — technik spoza `ranked` nie znika w trybie range");
{
  const list = [t(91, "Lokalny", { baseLat: RADOM.lat, baseLng: RADOM.lng }), t(92, "Daleki", { baseLat: GDANSK.lat, baseLng: GDANSK.lng })];
  const r = rankTechnicians(list, obj);
  const vis = visibleAssignees([{ id: 91 }, { id: 92 }, { id: 99 }], r, []);
  check("99 (spoza ranked) widoczny, 92 (poza zasięgiem) ukryty", vis.map((a) => a.id).join(",") === "91,99", vis);
}

console.log("Etap 3 — zakładki Wew / Zew");
{
  const types = new Map<number, string>([[1, "internal"], [2, "external"], [3, "internal"]]);
  const typeOf = (id: number) => types.get(id);
  check("start Wew bez wybranych", initialWhoTab([], typeOf) === "internal");
  check("start Wew z samymi wewnętrznymi", initialWhoTab([1, 3], typeOf) === "internal");
  check("start Zew, gdy wybrany zewnętrzny", initialWhoTab([1, 2], typeOf) === "external");
  check("nieznany typ nie przełącza na Zew", initialWhoTab([42], typeOf) === "internal");
  check("matchesTab: Wszyscy = każdy", matchesTab("internal", "all") && matchesTab("external", "all"));
  check("matchesTab: Wew/Zew rozłączne", matchesTab("internal", "internal") && !matchesTab("external", "internal") && !matchesTab("internal", "external"));
  check("matchesTab: nieznany typ widoczny w każdej zakładce", matchesTab(undefined, "internal") && matchesTab(null, "external"));
  check("„+N w Zew”: liczy wybranych z drugiej zakładki", selectedInOtherTab([1, 2, 2], "internal", typeOf) === 1 && selectedInOtherTab([1, 3, 2], "external", typeOf) === 2);
  check("„+N” = 0, gdy nic w drugiej", selectedInOtherTab([1], "internal", typeOf) === 0);
}

console.log("Etap 3 — czas dojazdu");
{
  check("fmtMinutes 45 → „~45 min”", fmtMinutes(45) === "~45 min");
  check("fmtMinutes 65 → „~1 h 05 min”", fmtMinutes(65) === "~1 h 05 min");
  check("fmtMinutes 120 → „~2 h”", fmtMinutes(120) === "~2 h");
  check("fmtMinutes null → „”", fmtMinutes(null) === "" && fmtMinutes(NaN) === "");
  const osrm = { minutes: 65, km: 78.4, source: "osrm" as const };
  check("fmtTravel długi OSRM: „~1 h 05 min · 78 km po drogach”", fmtTravel(osrm, true) === "~1 h 05 min · 78 km po drogach", fmtTravel(osrm, true));
  check("fmtTravel krótki OSRM: sam czas", fmtTravel(osrm) === "~1 h 05 min");
  const st = straightTravelInfo(75);
  check("szacunek: 75 km przy 50 km/h = 90 min, source straight", st.minutes === 90 && st.source === "straight" && TRAVEL_FALLBACK_KMH === 50, st);
  check("szacunek oznaczony „szac.”", fmtTravel(st) === "~1 h 30 min szac." && /szac\. \(linia prosta\)/.test(fmtTravel(st, true)));
  check("straightTravelMinutes min. 1", straightTravelMinutes(0) === 1);
  check("fmtTravel bez danych → „”", fmtTravel(null) === "");
  check("travelRequestKey: kolejność id bez znaczenia", travelRequestKey(KIELCE, [3, 1, 2]) === travelRequestKey(KIELCE, [2, 3, 1, 1]));
  check("travelRequestKey: brak punktu / id → null", travelRequestKey(null, [1]) === null && travelRequestKey(KIELCE, []) === null);

  // Sortowanie w grupie zasięgu po czasie: B bliżej w linii prostej, ale A szybciej po drogach.
  const list = [
    t(101, "Bliski", { regions: ["świętokrzyskie"], baseLat: RADOM.lat, baseLng: RADOM.lng }), // ~70 km
    t(102, "Szybki", { regions: ["świętokrzyskie"], baseLat: KRAKOW.lat, baseLng: KRAKOW.lng }), // ~105 km
    t(103, "BezBazy", { regions: ["świętokrzyskie"] }),
    t(104, "Poza", { baseLat: GDANSK.lat, baseLng: GDANSK.lng }),
  ];
  check("bez czasów → po dystansie", rankTechnicians(list, obj).map((r) => r.t.id).join(",") === "101,102,103,104");
  const travel = new Map([[101, { minutes: 95 }], [102, { minutes: 70 }], [104, { minutes: 300 }]]);
  check(
    "z czasami → w zasięgu po czasie (102 przed 101), bez bazy na końcu grupy, poza zasięgiem dalej",
    rankTechnicians(list, obj, undefined, travel).map((r) => r.t.id).join(",") === "102,101,103,104",
    rankTechnicians(list, obj, undefined, travel).map((r) => r.t.id)
  );
  const partial = new Map([[102, { minutes: 200 }]]);
  check(
    "brak czasu dla bazy → szacunek z linii prostej (ta sama skala): 101 (~84 min) przed 102 (200 min)",
    rankTechnicians(list, obj, undefined, partial).map((r) => r.t.id).join(",") === "101,102,103,104"
  );
  check("pusta mapa czasów = po dystansie", rankTechnicians(list, obj, undefined, new Map()).map((r) => r.t.id).join(",") === "101,102,103,104");
}

console.log(`\n${passes} OK, ${fails} FAIL`);
process.exit(fails ? 1 : 0);
