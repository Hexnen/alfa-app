/**
 * Test planów (podkładów) z plików graficznych w projektach monitoringu —
 * docs/PROJEKTY-PLANY-GRAFICZNE.md. Na KOPII bazy:
 *   npx tsx scripts/test-on-copy.ts scripts/test-monitoring-plan-images.ts
 *
 * Sprawdza:
 *  - POST /monitoring/:id/overlays przyjmuje WebP/PNG/JPEG z poprawną sygnaturą,
 *  - odrzuca data-URL, którego bajty nie pasują do zadeklarowanego typu
 *    (np. PNG podpisany jako image/jpeg, śmieci jako webp) oraz typy spoza listy,
 *  - zapisuje meta planu z obrazu ({source:'image',…}) i wczytuje je z powrotem,
 *  - plan ~3 MB (powyżej domyślnego limitu 2 MB) przechodzi przez trasę,
 *  - bodyLimitFor daje POST overlays/photos klasę designera (≥ 8 MB), a GET
 *    i inne trasy zostają przy domyślnych 2 MB.
 *
 * Sprząta po sobie (projekt testowy kasuje kaskadowo plany), także przy błędzie.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import { bodyLimitFor } from "../src/routes/index.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__PLANIMG_TEST__";
const admin = db.select().from(schema.users).where(eq(schema.users.role, "admin")).limit(1).get() as User;
if (!admin) throw new Error("Test wymaga admina w bazie");

function cleanup() {
  db.delete(schema.monitoringProjects).where(like(schema.monitoringProjects.name, `${PREFIX}%`)).run();
}
cleanup();

const app = new Hono();
app.use("*", async (c, next) => {
  c.set("user" as never, admin as never);
  return next();
});
app.route("/monitoring", monitoringRoutes);

async function post(path: string, body: unknown) {
  const res = await app.request(`/monitoring${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
  const text = await res.text();
  let json: { success: boolean; data?: Record<string, unknown>; error?: string };
  try {
    json = JSON.parse(text);
  } catch {
    json = { success: false, error: text };
  }
  return { status: res.status, json };
}

// minimalne nagłówki formatów (do walidacji wystarczą pierwsze bajty)
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(8)]);
const dataUrl = (mime: string, buf: Buffer) => `data:image/${mime};base64,${buf.toString("base64")}`;
const geom = { swLat: 52.2, swLng: 21.0, neLat: 52.21, neLng: 21.02 };

try {
  const [project] = db
    .insert(schema.monitoringProjects)
    .values({ name: `${PREFIX} projekt` })
    .returning({ id: schema.monitoringProjects.id })
    .all();
  const pid = project.id;

  // --- poprawne sygnatury
  for (const [mime, buf] of [["webp", WEBP], ["png", PNG], ["jpeg", JPEG]] as const) {
    const r = await post(`/${pid}/overlays`, { name: `plan-${mime}`, data: dataUrl(mime, buf), ...geom });
    ok(`POST overlay ${mime} z poprawną sygnaturą → 201`, r.status === 201, r);
  }

  // --- niezgodna sygnatura / typ spoza listy / śmieci
  const bad: [string, string][] = [
    ["PNG podpisany jako jpeg", dataUrl("jpeg", PNG)],
    ["JPEG podpisany jako webp", dataUrl("webp", JPEG)],
    ["śmieci jako png", dataUrl("png", Buffer.from("to nie jest obraz, tylko tekst"))],
    ["gif (spoza listy)", dataUrl("gif", Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"))],
    ["pusty base64", "data:image/png;base64,"],
  ];
  for (const [label, data] of bad) {
    const r = await post(`/${pid}/overlays`, { name: "zly", data, ...geom });
    ok(`POST overlay: ${label} → 400`, r.status === 400 && r.json.error === "Nieprawidłowy plan", r);
  }

  // --- meta planu z obrazu: zapis i odczyt
  const meta = JSON.stringify({ imgW: 4000, imgH: 3000, mppImage: 0.03, source: "image", format: "jpeg", origW: 4032, origH: 3024, calibrated: true });
  const rm = await post(`/${pid}/overlays`, { name: "zdjecie-planu", data: dataUrl("webp", WEBP), ...geom, meta });
  ok("POST overlay z meta source=image → 201", rm.status === 201, rm);
  const list = await app.request(`/monitoring/${pid}/overlays`);
  const lj = (await list.json()) as { data: { name: string; meta: string | null }[] };
  const saved = lj.data.find((o) => o.name === "zdjecie-planu");
  ok("GET overlays zwraca meta planu z obrazu", !!saved && JSON.parse(saved.meta ?? "{}").source === "image", saved);
  ok("GET overlays: tylko poprawne plany zapisane (3 + 1)", lj.data.length === 4, lj.data.map((o) => o.name));

  // --- duży plan (~3 MB data-URL) przechodzi przez trasę
  const big = Buffer.concat([WEBP, Buffer.alloc(2_250_000, 7)]);
  const rb = await post(`/${pid}/overlays`, { name: "duzy", data: dataUrl("webp", big), ...geom });
  ok("POST overlay ~3 MB → 201", rb.status === 201, { status: rb.status, error: rb.json.error });

  // --- globalny limit ciała żądania (src/routes/index.ts)
  const MB = 1024 * 1024;
  ok("bodyLimitFor POST /monitoring/:id/overlays ≥ 8 MB", bodyLimitFor(`/monitoring/${pid}/overlays`, "POST") >= 8 * MB);
  ok("bodyLimitFor POST /monitoring/:id/photos ≥ 4 MB", bodyLimitFor(`/monitoring/${pid}/photos`, "POST") >= 4 * MB);
  ok("bodyLimitFor GET overlays = domyślne 2 MB", bodyLimitFor(`/monitoring/${pid}/overlays`, "GET") === 2 * MB);
  ok("bodyLimitFor PUT /monitoring/overlays/:id = domyślne 2 MB", bodyLimitFor(`/monitoring/overlays/5`, "PUT") === 2 * MB);
  ok("bodyLimitFor DWG nadal w klasie designera", bodyLimitFor(`/monitoring/${pid}/dwg-import`, "POST") >= 30 * MB);
} finally {
  cleanup();
}

console.log(failures ? `\n${failures} błędów` : "\nWszystko OK");
process.exit(failures ? 1 : 0);
