/**
 * Bughunt 2026-11 — Ekipa D3: zarzuty z powtórnego testu designera „we dwoje” (docs/TEST-DEV-2026-11-T3-D.md).
 * Czyste funkcje scalania z `frontend/public/monitoring/designer.html` (wyjęte z pliku i uruchomione w vm):
 *   T3-4  auto-numeracja nie przepisuje cudzych kamer (renumeracja = pochodna, duplikat numeru → nowy numer tylko kamera lokalna),
 *   T3-6  sprzątanie odwołań po scaleniu (perimeterZone / grupa usuniętego elementu),
 *   T3-8  warstwy (layerToggles) i ustawienia perymetru scalane po kluczach,
 *   T3-10 kształt obszaru po wierzchołkach,
 *   T3-1  przeliczenie pozycji kursora po scaleniu tekstu (syncMapCaret),
 *   D5    T5-1/T5-2 zachowawcze scalanie tekstu (`mergeText`, wycinane po znacznikach MERGETEXT-BEGIN/END) — test
 *         własnościowy (≥20 000 losowych trójek baza/A/B) + przykłady z raportu T5; T5-4 wybór obszaru perymetru bez okna.
 * DESIGNER_HTML=<ścieżka> — uruchom ten sam test na innej wersji designera (np. sprzed D5, do liczby naruszeń „przed”).
 * Bez bazy i serwera:  PATH=/config/.nvm/versions/node/v22.22.0/bin:$PATH npx tsx scripts/test-bughunt-11-d3.ts
 * (działa też przez test-on-copy). Raport: docs/BUGHUNT-2026-11-NAPRAWY-2.md, sekcja „Ekipa D3”.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { readFileSync } from "node:fs";
import vm from "node:vm";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 1200)}`}`);
  if (!cond) failures++;
}

const html = readFileSync(process.env.DESIGNER_HTML || new URL("../frontend/public/monitoring/designer.html", import.meta.url), "utf8");
function fnSrc(name: string): string {
  const re = new RegExp(`\\nfunction ${name}\\(`);
  const m = re.exec(html);
  if (!m) throw new Error(`brak funkcji ${name}`);
  let i = html.indexOf("{", m.index), depth = 0;
  for (let j = i; j < html.length; j++) {
    const ch = html[j];
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return html.slice(m.index + 1, j + 1);
  }
  throw new Error(`niedomknięta funkcja ${name}`);
}
function constSrc(name: string): string {
  const m = new RegExp(`\\nconst ${name}=[^\\n]*`).exec(html);
  if (!m) throw new Error(`brak stałej ${name}`);
  return m[0].slice(1);
}
const src = [
  ...["R", "MERGE_TEXT_FIELDS", "MERGE_COLL", "MERGE_SCALAR", "MERGE_FIELD", "MERGE_OBJ_KEYS", "camAutoName"].map(constSrc),
  ...["mCanon", "mPick", "mergeText", "mLabel", "mNormPts", "mOrder", "camRenumOnly", "mergePts", "mergeTidy", "mergeStates", "syncMapCaret", "polygonArea", "perimTwins"].map(fnSrc),
  "this.api={mergeStates,syncMapCaret,mergePts,polygonArea,perimTwins};",
].join("\n");
const ctx: Record<string, any> = { Math, JSON, Set, Map, String, Number, Array, Object };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const { mergeStates, syncMapCaret, polygonArea, perimTwins } = ctx.api as {
  perimTwins: (b: any, m: any, t: any, o: any) => { zone: string; name: string; ids: string[] }[];
  mergeStates: (b: any, m: any, t: any, p: any) => { state: any; collisions: any[] };
  syncMapCaret: (o: string, n: string, p: number) => number;
  polygonArea: (pts: number[][]) => number;
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const cam = (i: number, extra: Record<string, unknown> = {}) => ({ id: `c${i}`, num: i, name: `K${i}`, type: "bullet", lat: 50 + i / 1000, lng: 19, az: 0, notes: "", group: null, ...extra });
const baseState = (n = 6) => ({ info: "Opis", autoRenumber: true, layerToggles: { analytics: true, visibility: true, blind: true }, cameras: Array.from({ length: n }, (_, i) => cam(i + 1)), zones: [], camGroups: [], points: [], cables: [] });
const byId = (s: any, id: string) => (s.cameras || []).find((c: any) => c.id === id);

// --- T3-4a: obie osoby dodały „K7” — nowy numer dostaje tylko kamera lokalna, kamera drugiej osoby nietknięta
{
  const b = baseState(6), t = clone(b), m = clone(b);
  t.cameras.push({ ...cam(7), id: "cA" });
  m.cameras.push({ ...cam(7), id: "cB" });
  const r = mergeStates(b, m, t, null);
  ok("T3-4a: równoczesne „K7” → bez kolizji", r.collisions.length === 0, r.collisions);
  ok("T3-4a: kamera serwera (A) zostaje K7", byId(r.state, "cA")?.num === 7 && byId(r.state, "cA")?.name === "K7", byId(r.state, "cA"));
  ok("T3-4a: kamera lokalna (B) dostaje K8", byId(r.state, "cB")?.num === 8 && byId(r.state, "cB")?.name === "K8", byId(r.state, "cB"));
  ok("T3-4a: pozostałe kamery bez zmian", [1, 2, 3, 4, 5, 6].every((i) => JSON.stringify(byId(r.state, `c${i}`)) === JSON.stringify(cam(i))));
  // ta sama sytuacja widziana od strony A (jego kamera lokalna, B już na serwerze) — symetrycznie, nadal tylko jedna kamera zmienia numer
  const r2 = mergeStates(b, t, m, null);
  ok("T3-4a: symetrycznie — numer zmienia tylko kamera lokalna", byId(r2.state, "cB")?.num === 7 && byId(r2.state, "cA")?.num === 8, r2.state.cameras.slice(-2));
}
// --- T3-4b: A usuwa kamerę (lokalna renumeracja), B nazwał ręcznie kamerę, którą renumeracja „dotyka”
{
  const b = baseState(4), m = clone(b), t = clone(b);
  m.cameras = m.cameras.filter((c: any) => c.id !== "c1").map((c: any, i: number) => ({ ...c, num: i + 1, name: `K${i + 1}` }));
  byId(t, "c2").name = "Brama wjazdowa";
  const r = mergeStates(b, m, t, null);
  ok("T3-4b: usunięcie + renumeracja ‖ ręczna nazwa → bez kolizji", r.collisions.length === 0, r.collisions);
  ok("T3-4b: nazwa nadana ręcznie zostaje (nie „K1”)", byId(r.state, "c2")?.name === "Brama wjazdowa" && byId(r.state, "c2")?.num === 1, byId(r.state, "c2"));
  ok("T3-4b: reszta przenumerowana jak u A, c1 usunięta", !byId(r.state, "c1") && byId(r.state, "c3")?.name === "K2" && byId(r.state, "c4")?.num === 3, r.state.cameras);
  const r2 = mergeStates(b, t, m, null);   // to samo z drugiej strony
  ok("T3-4b: … z drugiej strony też bez kolizji i z ręczną nazwą", r2.collisions.length === 0 && byId(r2.state, "c2")?.name === "Brama wjazdowa", [r2.collisions, byId(r2.state, "c2")]);
}
// --- T3-4c/d: usunięcie u jednej osoby, sama renumeracja u drugiej → usunięcie wygrywa bez okna
{
  const b = baseState(4), m = clone(b), t = clone(b);
  m.cameras = m.cameras.filter((c: any) => c.id !== "c3");
  t.cameras = t.cameras.filter((c: any) => c.id !== "c1").map((c: any, i: number) => ({ ...c, num: i + 1, name: `K${i + 1}` }));
  const r = mergeStates(b, m, t, null);
  ok("T3-4c: moje usunięcie ‖ cudza renumeracja tej kamery → bez kolizji, kamery nie ma", r.collisions.length === 0 && !byId(r.state, "c3") && !byId(r.state, "c1"), [r.collisions, r.state.cameras.map((c: any) => c.id)]);
  const r2 = mergeStates(b, t, m, null);
  ok("T3-4d: moja renumeracja ‖ cudze usunięcie → bez kolizji", r2.collisions.length === 0 && !byId(r2.state, "c3"), r2.collisions);
  // ale prawdziwa zmiana (położenie) usuniętej kamery nadal pyta
  const t3 = clone(b); byId(t3, "c3").lat = 51;
  const r3 = mergeStates(b, m, t3, null);
  ok("T3-4e: moje usunięcie ‖ cudze przesunięcie → kolizja (zasadna)", r3.collisions.length === 1 && r3.collisions[0].id === "c3", r3.collisions);
}
// --- T3-4f: obie strony renumerowały tę samą kamerę różnie → numer bez okna, nazwa domyślna idzie za numerem
{
  const b = baseState(5), m = clone(b), t = clone(b);
  Object.assign(byId(m, "c4"), { num: 3, name: "K3" });
  Object.assign(byId(t, "c4"), { num: 2, name: "K2" });
  const r = mergeStates(b, m, t, null);
  const c4 = byId(r.state, "c4");
  ok("T3-4f: dwie renumeracje tej samej kamery → bez kolizji, nazwa = K<num>", r.collisions.length === 0 && c4?.name === `K${c4?.num}`, [r.collisions, c4]);
  const nums = r.state.cameras.map((c: any) => c.num);
  ok("T3-4f: numery unikalne po scaleniu", new Set(nums).size === nums.length, nums);
}
// --- prawdziwa kolizja nazwy nadal pyta (obie ręczne)
{
  const b = baseState(3), m = clone(b), t = clone(b);
  byId(m, "c2").name = "Wejście"; byId(t, "c2").name = "Parking";
  const r = mergeStates(b, m, t, null);
  ok("kolizja: ta sama kamera, dwie ręczne nazwy → okno (nazwa)", r.collisions.length === 1 && r.collisions[0].what === "nazwa", r.collisions);
}
// --- T3-6: obszar usunięty u drugiej osoby, a ja dołożyłem do niego kamerę perymetru
{
  const b = { ...baseState(2), zones: [{ id: "z1", kind: "side", name: "Obszar B", pts: [[50, 19], [50.001, 19], [50.001, 19.001]], area: 10 }] };
  const m = clone(b), t = clone(b);
  m.cameras.push({ ...cam(3), id: "cP", perimeterZone: "z1" });
  t.zones = [];
  const r = mergeStates(b, m, t, null);
  ok("T3-6: bez kolizji, kamera A zostaje", r.collisions.length === 0 && !!byId(r.state, "cP"), r.collisions);
  ok("T3-6: … bez wiszącego perimeterZone", byId(r.state, "cP") && !("perimeterZone" in byId(r.state, "cP")), byId(r.state, "cP"));
  const b2 = { ...baseState(2), camGroups: [{ id: "g1", name: "Front", color: "#fff" }] }, m2 = clone(b2), t2 = clone(b2);
  byId(m2, "c1").group = "g1"; t2.camGroups = [];
  const r2 = mergeStates(b2, m2, t2, null);
  ok("T3-6: przypisanie do usuniętej grupy → group=null", r2.collisions.length === 0 && byId(r2.state, "c1")?.group === null, byId(r2.state, "c1"));
}
// --- T3-8: przełączniki warstw po kluczach
{
  const b = baseState(1), m = clone(b), t = clone(b);
  m.layerToggles.analytics = false; t.layerToggles.visibility = false;
  const r = mergeStates(b, m, t, null);
  ok("T3-8: A „Analityka”, B „Widoczność” → bez okna, obie zmiany", r.collisions.length === 0 && r.state.layerToggles.analytics === false && r.state.layerToggles.visibility === false && r.state.layerToggles.blind === true, [r.collisions, r.state.layerToggles]);
  const m2 = clone(b), t2 = clone(b); m2.layerToggles.blind = false; t2.layerToggles.blind = false;
  ok("T3-8: ta sama zmiana po obu stronach → bez okna", mergeStates(b, m2, t2, null).collisions.length === 0);
  const b3 = { ...baseState(1), perim: { tpl: "a", zone: "z1", overlap: "0", mode: "overlap" } }, m3 = clone(b3), t3 = clone(b3);
  m3.perim.tpl = "b"; t3.perim.overlap = "2";
  const r3 = mergeStates(b3, m3, t3, null);
  ok("T3-8: ustawienia perymetru po kluczach", r3.collisions.length === 0 && r3.state.perim.tpl === "b" && r3.state.perim.overlap === "2", [r3.collisions, r3.state.perim]);
}
// --- T3-10: kształt obszaru po wierzchołkach
{
  const pts = [[50, 19], [50.001, 19], [50.001, 19.001], [50, 19.001]];
  const z = { id: "z1", kind: "side", name: "Obszar A", pts, area: polygonArea(pts) };
  const b = { ...baseState(0), zones: [z] };
  const m = clone(b), t = clone(b);
  m.zones[0].pts[0] = [49.9995, 18.9995]; m.zones[0].area = polygonArea(m.zones[0].pts);
  t.zones[0].pts[2] = [50.0015, 19.0015]; t.zones[0].area = polygonArea(t.zones[0].pts);
  const r = mergeStates(b, m, t, null);
  const zp = r.state.zones[0];
  ok("T3-10a: dwa RÓŻNE wierzchołki → bez okna, oba przesunięcia", r.collisions.length === 0 && zp.pts[0][0] === 49.9995 && zp.pts[2][0] === 50.0015, [r.collisions, zp?.pts]);
  ok("T3-10a: pole przeliczone z wyniku", Math.abs(zp.area - polygonArea(zp.pts)) < 1e-6, zp.area);
  const m2 = clone(b), t2 = clone(b);
  m2.zones[0].pts.splice(2, 0, [50.0012, 19.0005]);   // wstawiony wierzchołek
  t2.zones[0].pts[0] = [49.9995, 18.9995];            // przesunięty inny
  const r2 = mergeStates(b, m2, t2, null);
  ok("T3-10b: wstawienie wierzchołka ‖ przesunięcie innego → bez okna", r2.collisions.length === 0 && r2.state.zones[0].pts.length === 5 && r2.state.zones[0].pts[0][0] === 49.9995 && r2.state.zones[0].pts[2][0] === 50.0012, [r2.collisions, r2.state.zones[0].pts]);
  const m3 = clone(b), t3 = clone(b);
  m3.zones[0].pts[1] = [50.002, 19]; t3.zones[0].pts[1] = [50.003, 19];
  const r3 = mergeStates(b, m3, t3, null);
  ok("T3-10c: ten sam wierzchołek → okno (kształt)", r3.collisions.length === 1 && /kształt/.test(r3.collisions[0].what), r3.collisions);
  const m4 = clone(b), t4 = clone(b);
  m4.zones[0].pts.splice(1, 1); t4.zones[0].pts[1] = [50.002, 19];
  const r4 = mergeStates(b, m4, t4, null);
  ok("T3-10d: usunięty wierzchołek przesunięty u drugiej osoby → okno", r4.collisions.length === 1, r4.collisions);
}
// --- T3-1: kursor po scaleniu tekstu
{
  const v = "Opis startowy.\nLinia 2.\nLinia 3. alfa", nv = "B-LINIA. " + v;
  ok("T3-1: dopisek drugiej osoby na początku → kursor nadal na końcu mojego tekstu", syncMapCaret(v, nv, v.length) === nv.length, syncMapCaret(v, nv, v.length));
  const nv2 = v.replace("Linia 2.", "Linia 2. (B)");
  ok("T3-1: zmiana przed kursorem w środku → kursor przesunięty o różnicę", syncMapCaret(v, nv2, v.length) === nv2.length);
  ok("T3-1: zmiana za kursorem → kursor bez zmian", syncMapCaret(v, v + " B", 5) === 5);
  ok("T3-1: bez zmian → ta sama pozycja", syncMapCaret(v, v, 7) === 7);
  {
    // D4: zmiany w dwóch miejscach naraz (dopisek na początku i na końcu), ja piszę na końcu → kursor zaraz za moim tekstem
    const o = " [A1]Opis. [B25863", n = " [Q9] [A1]Opis. [B25863 [A5475282]";
    ok("D4: dopiski drugiej osoby na początku i na końcu → kursor za moim tekstem, przed cudzym dopiskiem", syncMapCaret(o, n, o.length) === n.indexOf(" [A54"), syncMapCaret(o, n, o.length));
    const o2 = "abc XYZ def", n2 = "1 abc XYZ def 2";
    ok("D4: dwa dopiski, kursor w środku → ten sam znak", syncMapCaret(o2, n2, 7) === 9, syncMapCaret(o2, n2, 7));
    // D4 → D5 (T5-2): dwa dopiski w TYM SAMYM miejscu to kolizja (okno), nie zgadywanie kolejności — słowo się nie rozpada,
    // bo nic nie jest sklejane po cichu; przegrana wersja trafia do „Wersji”
    const base = { info: "Opis [A41080" }, mineT = { info: "Opis [A410805]" }, theirsT = { info: "Opis [A41080 [B85]" };
    const r1 = mergeStates(base, mineT, theirsT, null);
    ok("D5: dokańczam słowo, druga osoba dopisała token w tym samym miejscu → kolizja „Opis obiektu”", r1.collisions.length === 1 && r1.collisions[0].label === "Opis obiektu", r1);
    const r2 = mergeStates({ info: "Opis" }, { info: "Opis |A1" }, { info: "Opis |B1" }, null);
    ok("D5: dwa dopiski na końcu → kolizja (nie sklejamy po cichu)", r2.collisions.length === 1 && r2.state.info === "Opis |B1", r2);
    const r2m = mergeStates({ info: "Opis" }, { info: "Opis |A1" }, { info: "Opis |B1" }, "mine");
    ok("D5: … „Nadpisz moją” → mój tekst", r2m.state.info === "Opis |A1", r2m.state.info);
    // D4 (T4-3): dwa niezależne ułożenia perymetru tego samego obszaru → ostrzeżenie; jedno ułożenie (także ponowne) → nic
    const z = [{ id: "z1", name: "Plac", pts: [[0, 0], [0, 1], [1, 1]] }];
    const pc = (id: string) => ({ id, num: 1, name: id, lat: 0, lng: 0, perimeterZone: "z1" });
    const pb = { cameras: [{ id: "k0", num: 1, name: "K1", lat: 0, lng: 0 }], zones: z };
    const pm = { cameras: [...pb.cameras, pc("a1"), pc("a2")], zones: z }, pt = { cameras: [...pb.cameras, pc("b1"), pc("b2")], zones: z };
    const pr = mergeStates(pb, pm, pt, null);
    const tw = perimTwins(pb, pm, pt, pr.state);
    ok("D4 (T4-3): A i B układają perymetr obszaru niezależnie → po scaleniu 4 kamery i ostrzeżenie o dwóch rozmieszczeniach", pr.state.cameras.length === 5 && tw.length === 1 && tw[0].ids.length === 4 && tw[0].name === "Plac", { n: pr.state.cameras.length, tw });
    const pm2 = { cameras: [...pb.cameras, pc("a1")], zones: z };
    ok("D4 (T4-3): perymetr ułożony tylko po jednej stronie (druga dodaje zwykłą kamerę) → bez ostrzeżenia", perimTwins(pb, pm2, { cameras: [...pb.cameras, { id: "k9", num: 2, name: "K2", lat: 0, lng: 0 }], zones: z }, mergeStates(pb, pm2, { cameras: [...pb.cameras, { id: "k9", num: 2, name: "K2", lat: 0, lng: 0 }], zones: z }, null).state).length === 0);
    const pbP = { cameras: [pc("o1"), pc("o2")], zones: z }, pmP = { cameras: [pc("n1"), pc("n2")], zones: z };
    ok("D4 (T4-3): ponowne ułożenie po jednej stronie (stary komplet zastąpiony), druga bez zmian → bez ostrzeżenia", perimTwins(pbP, pmP, pbP, mergeStates(pbP, pmP, pbP, null).state).length === 0);
  }
}

// --- D5 (T5-4): wybór obszaru w panelu Perymetr to stan widoku — różne obszary u dwóch osób nie dają okna
{
  const b = { ...baseState(1), perim: { tpl: "t1", zone: "z100", overlap: "0", mode: "overlap" } }, m = clone(b), t = clone(b);
  m.perim.zone = "z101"; t.perim.zone = "z102";
  const r = mergeStates(b, m, t, null);
  ok("D5 (T5-4): różne obszary w panelu perymetru → bez okna, zostaje mój wybór", r.collisions.length === 0 && r.state.perim.zone === "z101", [r.collisions, r.state.perim]);
  const t2 = clone(b); t2.perim.zone = "z102";
  ok("D5 (T5-4): wybór zmieniony tylko u drugiej osoby → przechodzi jak zwykła zmiana", mergeStates(b, clone(b), t2, null).state.perim.zone === "z102");
  const m3 = clone(b), t3 = clone(b); m3.perim.tpl = "a"; t3.perim.tpl = "b";
  ok("D5 (T5-4): szablon ustawiony różnie → nadal okno „Ustawienia perymetru (tpl)”", mergeStates(b, m3, t3, null).collisions.length === 1);
}

// ======================= D5 (T5-1/T5-2): zachowawcze scalanie tekstu — test własnościowy =======================
const mt = /\/\*MERGETEXT-BEGIN\*\/([\s\S]*?)\/\*MERGETEXT-END\*\//.exec(html);
const mergeTextSrc = mt ? mt[1] : fnSrc("mergeText");   // stary designer (bez znaczników) → wycięcie po nazwie
if (!mt) console.log("UWAGA: brak znaczników MERGETEXT-BEGIN/END — testuję funkcję wyciętą po nazwie");
const mergeText = new Function(`${mergeTextSrc}\nreturn mergeText;`)() as (b: string, m: string, t: string) => string | null;

// Wyrocznia niezależna od implementacji: zmiana strony = jedna wyspa [a,z) bazy + wstawka (wspólny prefiks/sufiks po PUNKTACH
// KODOWYCH, czyli bez rozcinania par surogatów); wynik automatyczny tylko przy co najmniej jednym niezmienionym znaku między wyspami.
type Isl = { a: number; z: number; ins: string };
function island(b: string, s: string): Isl {
  const cb = Array.from(b), cs = Array.from(s);   // punkty kodowe
  const n = Math.min(cb.length, cs.length);
  let p = 0; while (p < n && cb[p] === cs[p]) p++;
  let q = 0; while (q < n - p && cb[cb.length - 1 - q] === cs[cs.length - 1 - q]) q++;
  const u = (arr: string[], i: number) => arr.slice(0, i).join("").length;   // indeks w jednostkach UTF-16
  return { a: u(cb, p), z: u(cb, cb.length - q), ins: cs.slice(p, cs.length - q).join("") };
}
const wellFormed = (s: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
const applyAt = (s: string, at: number, del: number, ins: string) => s.slice(0, at) + ins + s.slice(at + del);
type Viol = Record<string, number>;
function checkTriple(b: string, A: string, B: string, v: Viol, ex: string[]) {
  const bad = (k: string) => { v[k] = (v[k] || 0) + 1; if (ex.length < 12) ex.push(`${k}: ${JSON.stringify({ b, A, B, r: res })}`); };
  let res: string | null;
  try { res = mergeText(b, A, B); } catch (e) { res = null; bad("wyjątek"); return; }
  // (4) przypadki trywialne
  if (A === B) { if (res !== A) bad("(4) A==B → A"); return; }
  if (A === b) { if (res !== B) bad("(4) A==baza → B"); return; }
  if (B === b) { if (res !== A) bad("(4) B==baza → A"); return; }
  const M = island(b, A), T = island(b, B);
  const disjoint = M.z < T.a || T.z < M.a;
  if (res == null) { if (disjoint) v["zbędna kolizja (rozłączne)"] = (v["zbędna kolizja (rozłączne)"] || 0) + 1; return; }
  // wynik automatyczny — musi być przypadkiem rozłącznym…
  if (!disjoint) { bad("cichy wynik przy kolizji (styk/nakładanie/ten sam punkt)"); return; }
  if (!wellFormed(res)) bad("rozcięta para surogatów w wyniku");
  // (1) zmiana A nałożona na wynik-B i zmiana B nałożona na wynik-A dają ten sam tekst = wynik
  const sh = (x: Isl, y: Isl) => (x.a > y.z ? y.ins.length - (y.z - y.a) : 0);   // przesunięcie x po nałożeniu y
  const viaB = applyAt(B, M.a + sh(M, T), M.z - M.a, M.ins), viaA = applyAt(A, T.a + sh(T, M), T.z - T.a, T.ins);
  if (viaA !== viaB || viaA !== res) bad("(1) A∘B ≠ B∘A ≠ wynik");
  // (2) każdy wstawiony fragment w całości, na swoim miejscu
  const posM = M.a + sh(M, T), posT = T.a + sh(T, M);
  if (res.slice(posM, posM + M.ins.length) !== M.ins || res.slice(posT, posT + T.ins.length) !== T.ins) bad("(2) wstawka niepełna");
  // (3) usunięty fragment nie stoi na swoim miejscu
  const delM = b.slice(M.a, M.z), delT = b.slice(T.a, T.z);
  if ((delM && res.slice(posM, posM + delM.length) === delM && !M.ins.startsWith(delM)) || (delT && res.slice(posT, posT + delT.length) === delT && !T.ins.startsWith(delT))) bad("(3) usunięty fragment wrócił");
}
function mulberry32(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
{
  const rnd = mulberry32(20261127);
  const ALPH = ["a", "b", "k", " ", " ", "ą", "ż", "Ł", ".", "😀", "😁", "🚧"];   // polskie znaki, emoji (pary surogatów), spacje
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const word = (max: number) => Array.from({ length: Math.floor(rnd() * (max + 1)) }, () => pick(ALPH)).join("");
  const edit = (s: string) => {   // 0–2 edycje na punktach kodowych: wstawienie / usunięcie / zamiana
    let c = Array.from(s);
    for (let k = Math.floor(rnd() * 3); k > 0; k--) {
      const i = Math.floor(rnd() * (c.length + 1)), len = Math.floor(rnd() * 3), op = rnd();
      if (op < 0.4) c.splice(i, 0, ...Array.from(word(3) || "x"));
      else if (op < 0.7) c.splice(i, Math.max(1, len));
      else c.splice(i, Math.max(1, len), ...Array.from(word(3) || "y"));
    }
    return c.join("");
  };
  const v: Viol = {}, ex: string[] = [];
  const N = 30000; let autos = 0, cols = 0;
  for (let i = 0; i < N; i++) {
    const b = word(9), r = rnd();
    const A = r < 0.05 ? b : edit(b), B = r > 0.95 ? b : r < 0.1 ? A : edit(b);
    checkTriple(b, A, B, v, ex);
    const x = mergeText(b, A, B); if (x == null) cols++; else autos++;
  }
  // przykłady z raportu T5 (TX1–TX9, emoji) + D4
  const R: [string, string, string][] = [
    ["Uwagi: brama. Szlaban.", "Uwagi: Szlaban.", "Uwagi: pilnie brama. Szlaban."],   // TX1
    ["Uwagi: brama. Szlaban.", "Uwagi: pilnie brama. Szlaban.", "Uwagi: Szlaban."],   // TX9
    ["Stary opis obiektu.", "Zupełnie nowy tekst A.", "PILNE: Stary opis obiektu."],   // TX2
    ["Ala ma kota", "Ala ma psa", "Ala ma rudego kota"],                                // TX3
    ["Opis bazowy.", "Opis bazowy. zażółć 😀", "Ąę 🚧 Opis bazowy."],                   // TX4
    ["Zdanie pierwsze. Zdanie drugie. Koniec.", "Zdanie pierwsze. Koniec.", "Zdanie pierwsze. Zdanie XX drugie. Koniec."],   // TX5
    ["Kam", "Kamera", "Kamery"], ["", "Tekst A", "Tekst B"],                            // TX6, TX7
    ["Początek. Środek. koniec", "Początek. Środek. koniecA", "W".repeat(4600) + "Początek. Środek. koniec"],   // TX8
    ["a😀b", "a😁b", "a😃😀b"], ["Kamera", "Kamera1", "Kamera wjazd"], ["Opis [A41080", "Opis [A410805]", "Opis [A41080 [B85]"],
  ];
  for (const [b, A, B] of R) { checkTriple(b, A, B, v, ex); checkTriple(b, B, A, v, ex); }
  const exp = (b: string, A: string, B: string, want: string | null, label: string) => { const r = mergeText(b, A, B); ok(`D5 ${label} → ${want == null ? "kolizja" : JSON.stringify(want)}`, r === want, r); };
  exp(R[0][0], R[0][1], R[0][2], null, "TX1 usunięcie ‖ wstawka w tym samym miejscu");
  exp(R[1][0], R[1][1], R[1][2], null, "TX9 (role odwrotne)");
  exp(R[2][0], R[2][1], R[2][2], null, "TX2 nowy opis ‖ dopisek na początku");
  exp(R[3][0], R[3][1], R[3][2], null, "TX3 „Ala ma kota”");
  exp(R[4][0], R[4][1], R[4][2], "Ąę 🚧 Opis bazowy. zażółć 😀", "TX4 różne miejsca, polskie znaki, emoji");
  exp(R[5][0], R[5][1], R[5][2], null, "TX5 usunięte zdanie ‖ pisanie w nim");
  exp("Kam", "Kamera", "Kamery", null, "TX6 „Kam”+era‖ery");
  exp("", "Tekst A", "Tekst B", null, "TX7 puste pole");
  exp(R[8][0], R[8][1], R[8][2], "W".repeat(4600) + "Początek. Środek. koniecA", "TX8 długie wklejenie na początku ‖ dopisek na końcu");
  exp("a😀b", "a😁b", "a😃😀b", null, "emoji 😀→😁 ‖ 😃 przed");
  exp("a😀b😀c", "a😁b😀c", "a😀b😀cX", "a😁b😀cX", "emoji: zmiana emoji ‖ dopisek dalej (para nierozcięta)");
  exp("ab😀", "ab😁", "Xab😀", "Xab😁", "emoji na końcu ‖ dopisek na początku");
  exp("Uwagi: brama. Szlaban.", "Uwagi: Szlaban.", "Uwagi: brama. Szlaban. Pilne", "Uwagi: Szlaban. Pilne", "usunięcie ‖ dopisek na końcu (rozdzielone)");
  exp("abc", "abcX", "Yabc", "YabcX", "dopisek na końcu ‖ na początku");
  exp("ab", "aXb", "abY", "aXbY", "rozdzielone jednym znakiem");
  exp("ab", "abX", "aY", null, "stykające się (zamiana ostatniego znaku ‖ dopisek tuż za nim)");
  exp("ab", "abX", "aYb", "aYbX", "wstawki rozdzielone jednym niezmienionym znakiem");
  const total = Object.values(v).reduce((a, x) => a + (x || 0), 0) - (v["zbędna kolizja (rozłączne)"] || 0);
  console.log(`D5 test własnościowy: ${N} losowych trójek + ${R.length * 2} z raportu; automatycznie ${autos}, kolizja ${cols}; naruszenia: ${total}`, v);
  if (ex.length) console.log("  przykłady:\n  " + ex.join("\n  "));
  ok(`D5: test własnościowy mergeText — 0 naruszeń niezmienników (było ${total})`, total === 0, v);
  ok("D5: rozłączne zmiany nigdy nie są zbędną kolizją", !v["zbędna kolizja (rozłączne)"], v["zbędna kolizja (rozłączne)"]);
  // przez mergeStates: kolizja tekstu to zwykła ścieżka konfliktu (okno „Opis obiektu”, „notatki” kamery)
  const rs = mergeStates({ info: R[0][0] }, { info: R[0][1] }, { info: R[0][2] }, null);
  ok("D5: TX1 przez mergeStates → okno „Opis obiektu”, nic po cichu", rs.collisions.length === 1 && rs.collisions[0].label === "Opis obiektu", rs.collisions);
  const cb = baseState(2), cm = clone(cb), ct = clone(cb);
  byId(cb, "c1").notes = "Ala ma kota"; byId(cm, "c1").notes = "Ala ma psa"; byId(ct, "c1").notes = "Ala ma rudego kota";
  const rc = mergeStates(cb, cm, ct, null);
  ok("D5: notatka kamery „Ala ma kota” → okno (notatki)", rc.collisions.length === 1 && /notatki/.test(rc.collisions[0].what), rc.collisions);
}

console.log(failures ? `\n${failures} FAIL` : "\nWSZYSTKO OK");
process.exit(failures ? 1 : 0);
