/**
 * Pliki na karcie szansy (migracja 0130) — oferty z V-Tools i sekcja „Ustalenia”
 * (docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md, „Pliki na karcie szansy”).
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-lead-attachments.ts
 *
 * Sprawdza (trasy Hono z PRAWDZIWYM tabPermissionGuard):
 *   • POST /leads/:id/attachments do „Ustaleń” (obrazek → WebP + meta, PDF bez zmian) i do oferty V-Tools,
 *   • GET /leads/:id (notesAttachments) i externalOffers[].attachments, GET listy i pliku (inline/download),
 *   • limit 15 na miejsce, zły typ 400, brak plików 400, oferta innej szansy 404,
 *   • uprawnienia: viewer (handlowy/leady: view) czyta, nie zapisuje (403); konto bez handlowy/* 403;
 *     cudza szansa (izolacja „moje”) 404 na każdej trasie; plik przez ścieżkę innej szansy 404,
 *   • szansa wygrana: pliki oferty 409, „Ustalenia” dalej OK,
 *   • DELETE pliku (dysk sprzątnięty), usunięcie oferty kasuje jej pliki z bazy i dysku,
 *   • wpisy w dzienniku szansy.
 */
import "./lib/require-copy.js";
import { Hono } from "hono";
import { and, eq, inArray, like } from "drizzle-orm";
import { existsSync } from "node:fs";
import sharp from "sharp";
import { db, schema } from "../src/db/index.js";
import leadsRoutes from "../src/routes/leads.js";
import leadExternalOffersRoutes from "../src/routes/lead-external-offers.js";
import leadAttachmentsRoutes from "../src/routes/lead-attachments.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { attachmentFilePath, removeAttachmentDir } from "../src/lib/calendar-attachments.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 600)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__LEAD_ATT_TEST__";

function cleanup(): void {
  const leadIds = db
    .select({ id: schema.leads.id })
    .from(schema.leads)
    .where(like(schema.leads.title, `${PREFIX}%`))
    .all()
    .map((r) => r.id);
  if (leadIds.length) {
    db.delete(schema.leadAttachments).where(inArray(schema.leadAttachments.leadId, leadIds)).run();
    db.delete(schema.leadExternalOffers).where(inArray(schema.leadExternalOffers.leadId, leadIds)).run();
    db.delete(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "lead"), inArray(schema.activityLog.entityId, leadIds)))
      .run();
    db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
    for (const id of leadIds) removeAttachmentDir(`leads/${id}`);
  }
  db.delete(schema.salespeople).where(like(schema.salespeople.lastName, `${PREFIX}%`)).run();
  for (const u of db.select().from(schema.users).where(like(schema.users.email, `${PREFIX}%`)).all()) {
    db.delete(schema.activityLog).where(eq(schema.activityLog.userId, u.id)).run();
  }
  db.delete(schema.users).where(like(schema.users.email, `${PREFIX}%`)).run();
}
cleanup();

function makeUser(suffix: string, permissions: PermissionMap, role: "user" | "admin" = "user"): User {
  return db
    .insert(schema.users)
    .values({
      email: `${PREFIX}${suffix}@example.invalid`,
      passwordHash: "x",
      displayName: `${PREFIX}${suffix}`,
      role,
      permissions: JSON.stringify(permissions),
    })
    .returning()
    .get();
}

type Res = { status: number; success?: boolean; data?: any; error?: string; code?: string; headers: Headers; bytes?: number };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/leads", leadExternalOffersRoutes);
  app.route("/api/leads", leadAttachmentsRoutes);
  app.route("/api/leads", leadsRoutes);
  return async (method: string, path: string, body?: unknown): Promise<Res> => {
    const init: RequestInit = { method };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { "Content-Type": "application/json" };
    }
    const res = await app.request(`/api${path}`, init);
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("application/json")) {
      const buf = await res.arrayBuffer();
      return { status: res.status, headers: res.headers, bytes: buf.byteLength };
    }
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, headers: res.headers, ...(json ?? {}) };
  };
}

const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 30, g: 30, b: 200 } } })
  .png()
  .toBuffer();
const pdf = Buffer.from("%PDF-1.4\n% oferta\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
type F = { name: string; type: string; data: Buffer };
const IMG: F = { name: "zrzut.png", type: "image/png", data: png };
const PDF: F = { name: "Oferta V-Tools 12.pdf", type: "application/pdf", data: pdf };
const EXE: F = { name: "wirus.exe", type: "application/x-msdownload", data: Buffer.from("MZ") };

function form(files: F[], extra: Record<string, string> = {}, photoMeta?: unknown): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  for (const x of files) f.append("files", new File([x.data], x.name, { type: x.type }));
  if (photoMeta !== undefined) f.append("photoMeta", JSON.stringify(photoMeta));
  return f;
}

const SALES: PermissionMap = { "handlowy/leady": "edit", "handlowy/pulpit": "edit" };
const userA = makeUser("repA", SALES);
const userB = makeUser("repB", SALES);
const viewerU = makeUser("viewer", { "handlowy/leady": "view", "handlowy/wszystkie": "view" });
const noSales = makeUser("nosales", { objects: "edit" });
const admin = makeUser("admin", {}, "admin");
db.insert(schema.salespeople).values({ firstName: "Anna", lastName: `${PREFIX}A`, userId: userA.id }).run();
db.insert(schema.salespeople).values({ firstName: "Bartek", lastName: `${PREFIX}B`, userId: userB.id }).run();
const A = clientFor(userA);
const B = clientFor(userB);
const V = clientFor(viewerU);
const NOS = clientFor(noSales);
const ADM = clientFor(admin);

const lead = db.insert(schema.leads).values({ title: `${PREFIX} Szansa`, stage: "oferta", createdBy: userA.id }).returning().get();
const lead2 = db.insert(schema.leads).values({ title: `${PREFIX} Druga`, stage: "nowy", createdBy: userA.id }).returning().get();
const offer = db
  .insert(schema.leadExternalOffers)
  .values({ leadId: lead.id, number: "VT-1/2026", offerDate: "2026-12-01", monthlyNet: 500, createdBy: userA.id })
  .returning()
  .get();
const offer2 = db
  .insert(schema.leadExternalOffers)
  .values({ leadId: lead2.id, number: "VT-2/2026", offerDate: "2026-12-01", monthlyNet: 300, createdBy: userA.id })
  .returning()
  .get();

try {
  // --- 1. „Ustalenia” -----------------------------------------------------------------
  const meta = [{ capturedVia: "upload", takenAt: "2026-12-07T10:00:00", takenAtSource: "file-lastModified" }, null];
  const n1 = await A("POST", `/leads/${lead.id}/attachments`, form([IMG, PDF], {}, meta));
  ok("1a: POST do ustaleń 201", n1.status === 201, n1);
  ok("1b: zwraca 2 pliki ustaleń", n1.data?.length === 2 && n1.data.every((a: any) => a.externalOfferId === null), n1.data);
  const img = n1.data?.find((a: any) => a.kind === "image");
  const pdfAtt = n1.data?.find((a: any) => a.kind === "file");
  ok("1c: obrazek → WebP", img?.mime === "image/webp" && img.fileName.endsWith(".webp"), img);
  ok("1d: PDF bez zmian", pdfAtt?.mime === "application/pdf" && pdfAtt.fileName === PDF.name, pdfAtt);
  ok("1e: url pod /api/leads/:id/attachments/:attId", img?.url === `/api/leads/${lead.id}/attachments/${img?.id}`, img?.url);
  ok("1f: meta zdjęcia", img?.meta != null, img?.meta);
  const det = await A("GET", `/leads/${lead.id}`);
  ok("1g: GET /leads/:id → notesAttachments (2)", det.data?.notesAttachments?.length === 2, det.data?.notesAttachments);
  const f1 = await A("GET", `/leads/${lead.id}/attachments/${img.id}`);
  ok("1h: GET pliku inline", f1.status === 200 && (f1.bytes ?? 0) > 0 && /inline/.test(f1.headers.get("content-disposition") ?? ""), f1.status);
  const f2 = await A("GET", `/leads/${lead.id}/attachments/${pdfAtt.id}?download=1`);
  ok("1i: GET ?download=1 → attachment", f2.status === 200 && /attachment/.test(f2.headers.get("content-disposition") ?? ""), f2.status);
  ok("1j: brak plików 400", (await A("POST", `/leads/${lead.id}/attachments`, form([]))).status === 400);
  ok("1k: zły typ 400", (await A("POST", `/leads/${lead.id}/attachments`, form([EXE]))).status === 400);

  // --- 2. Oferta V-Tools ---------------------------------------------------------------
  const o1 = await A("POST", `/leads/${lead.id}/attachments`, form([PDF], { offerId: String(offer.id) }));
  ok("2a: POST do oferty 201", o1.status === 201 && o1.data?.length === 1 && o1.data[0].externalOfferId === offer.id, o1);
  const ext = await A("GET", `/leads/${lead.id}/external-offers`);
  const extOffer = ext.data?.items?.find((x: any) => x.id === offer.id);
  ok("2b: externalOffers[].attachments", extOffer?.attachments?.length === 1, extOffer);
  const det2 = await A("GET", `/leads/${lead.id}`);
  ok("2c: GET /leads/:id — ustalenia bez pliku oferty", det2.data?.notesAttachments?.length === 2, det2.data?.notesAttachments?.length);
  ok("2d: detal → oferta ma plik", det2.data?.externalOffers?.find((x: any) => x.id === offer.id)?.attachments?.length === 1);
  const list = await A("GET", `/leads/${lead.id}/attachments`);
  ok("2e: GET listy grupuje", list.data?.notes?.length === 2 && list.data?.offers?.[offer.id]?.length === 1, list.data);
  ok("2f: oferta innej szansy → 404", (await A("POST", `/leads/${lead.id}/attachments`, form([PDF], { offerId: String(offer2.id) }))).status === 404);
  ok("2g: offerId śmieć → 400", (await A("POST", `/leads/${lead.id}/attachments`, form([PDF], { offerId: "1; drop" }))).status === 400);
  const many = Array.from({ length: 15 }, (_, i) => ({ ...PDF, name: `p${i}.pdf` }));
  ok("2h: limit 15 na ofertę (1+15) → 400", (await A("POST", `/leads/${lead.id}/attachments`, form(many, { offerId: String(offer.id) }))).status === 400);
  ok("2i: 14 dokłada się do 15", (await A("POST", `/leads/${lead.id}/attachments`, form(many.slice(0, 14), { offerId: String(offer.id) }))).status === 201);
  ok("2j: limit liczony per miejsce — ustalenia dalej przyjmują", (await A("POST", `/leads/${lead.id}/attachments`, form([PDF]))).status === 201);

  // --- 3. Uprawnienia --------------------------------------------------------------------
  ok("3a: B (cudza szansa) GET listy 404", (await B("GET", `/leads/${lead.id}/attachments`)).status === 404);
  ok("3b: B GET pliku 404", (await B("GET", `/leads/${lead.id}/attachments/${img.id}`)).status === 404);
  ok("3c: B POST 404", (await B("POST", `/leads/${lead.id}/attachments`, form([PDF]))).status === 404);
  ok("3d: B DELETE 404", (await B("DELETE", `/leads/${lead.id}/attachments/${img.id}`)).status === 404);
  ok("3e: viewer czyta plik", (await V("GET", `/leads/${lead.id}/attachments/${img.id}`)).status === 200);
  ok("3f: viewer POST 403", (await V("POST", `/leads/${lead.id}/attachments`, form([PDF]))).status === 403);
  ok("3g: viewer DELETE 403", (await V("DELETE", `/leads/${lead.id}/attachments/${img.id}`)).status === 403);
  ok("3h: bez handlowy/* GET 403", (await NOS("GET", `/leads/${lead.id}/attachments/${img.id}`)).status === 403);
  ok("3i: plik przez ścieżkę innej szansy 404", (await A("GET", `/leads/${lead2.id}/attachments/${img.id}`)).status === 404);
  ok("3j: DELETE przez ścieżkę innej szansy 404", (await A("DELETE", `/leads/${lead2.id}/attachments/${img.id}`)).status === 404);
  ok("3k: admin czyta", (await ADM("GET", `/leads/${lead.id}/attachments`)).status === 200);

  // --- 4. Usuwanie ------------------------------------------------------------------------
  const imgRow = db.select().from(schema.leadAttachments).where(eq(schema.leadAttachments.id, img.id)).get()!;
  const imgPath = attachmentFilePath(imgRow.storedPath);
  ok("4a: plik na dysku", imgPath != null && existsSync(imgPath));
  const d1 = await A("DELETE", `/leads/${lead.id}/attachments/${img.id}`);
  ok("4b: DELETE 200 + lista ustaleń bez pliku", d1.status === 200 && !d1.data?.some((a: any) => a.id === img.id), d1);
  ok("4c: plik zniknął z dysku", imgPath != null && !existsSync(imgPath));
  ok("4d: DELETE drugi raz 404", (await A("DELETE", `/leads/${lead.id}/attachments/${img.id}`)).status === 404);

  // --- 5. Szansa wygrana -----------------------------------------------------------------
  db.update(schema.leads).set({ stage: "wygrany" }).where(eq(schema.leads.id, lead.id)).run();
  const w1 = await A("POST", `/leads/${lead.id}/attachments`, form([PDF], { offerId: String(offer.id) }));
  ok("5a: wygrana — plik do oferty 409 LEAD_CLOSED", w1.status === 409 && w1.code === "LEAD_CLOSED", w1);
  const offAtt = db.select().from(schema.leadAttachments).where(eq(schema.leadAttachments.externalOfferId, offer.id)).get()!;
  ok("5b: wygrana — usunięcie pliku oferty 409", (await A("DELETE", `/leads/${lead.id}/attachments/${offAtt.id}`)).status === 409);
  ok("5c: wygrana — ustalenia dalej 201", (await A("POST", `/leads/${lead.id}/attachments`, form([PDF]))).status === 201);
  db.update(schema.leads).set({ stage: "oferta" }).where(eq(schema.leads.id, lead.id)).run();

  // --- 6. Usunięcie oferty kasuje jej pliki ------------------------------------------------
  const offRows = db.select().from(schema.leadAttachments).where(eq(schema.leadAttachments.externalOfferId, offer.id)).all();
  const paths = offRows.map((r) => attachmentFilePath(r.storedPath)).filter((p): p is string => p != null);
  ok("6a: oferta ma 15 plików na dysku", offRows.length === 15 && paths.length === 15 && paths.every((p) => existsSync(p)), offRows.length);
  const del = await A("DELETE", `/leads/${lead.id}/external-offers/${offer.id}`);
  ok("6b: DELETE oferty 200", del.status === 200, del);
  ok("6c: wiersze plików oferty skasowane", db.select().from(schema.leadAttachments).where(eq(schema.leadAttachments.externalOfferId, offer.id)).all().length === 0);
  ok("6d: pliki oferty zniknęły z dysku", paths.every((p) => !existsSync(p)));

  // --- 7. Dziennik --------------------------------------------------------------------------
  const log = db
    .select()
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.entityType, "lead"), eq(schema.activityLog.entityId, lead.id), eq(schema.activityLog.field, "attachment")))
    .all();
  ok("7a: wpisy dziennika (dodanie + usunięcie)", log.some((l) => l.action === "linked" && /do ustaleń/.test(l.summary ?? "")) && log.some((l) => l.action === "linked" && /do oferty V-Tools nr VT-1/.test(l.summary ?? "")) && log.some((l) => l.action === "unlinked"), log.map((l) => l.summary));
} finally {
  cleanup();
}

console.log(failures ? `\n${failures} FAIL` : "\nWszystko OK");
process.exit(failures ? 1 : 0);
