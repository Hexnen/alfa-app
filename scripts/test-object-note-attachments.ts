/**
 * Zdjęcia i pliki w notatkach kartoteki obiektu (migracja 0129) + załączniki
 * notatki szansy (typ „notatka” w dziale handlowym) — docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md.
 *
 *   npx tsx scripts/test-on-copy.ts scripts/test-object-note-attachments.ts
 *
 * Sprawdza:
 *   • POST /objects/:id/notes multipart: obrazek → WebP + meta (photoMeta), PDF bez zmian,
 *     notatka z samymi plikami (pusta treść) OK, pusta bez plików 400, zły typ 400,
 *   • GET pliku (inline / ?download=1), lista notatek z `attachments`,
 *   • dokładanie plików do notatki (autor/admin), limit 15, cudzy 403, viewer 403,
 *   • usuwanie załącznika (autor 200, cudzy 403, ostatni plik notatki bez treści 400),
 *   • copyToObject KOPIUJE pliki (nowy plik na dysku, sourceAttachmentId), notatka
 *     z samymi załącznikami da się skopiować; skasowanie oryginału nie rusza kopii,
 *   • notatka szansy przyjmuje notatkę z plikami; kafelek „notatka” nadal 400;
 *     handlowiec bez dostępu do cudzego działu → 403/404.
 */
import "./lib/require-copy.js";
import { Hono } from "hono";
import { and, eq, inArray, like } from "drizzle-orm";
import { existsSync } from "node:fs";
import sharp from "sharp";
import { db, schema } from "../src/db/index.js";
import objectsRoutes from "../src/routes/objects.js";
import calendarRoutes from "../src/routes/calendar.js";
import { tabPermissionGuard } from "../src/middleware/auth.js";
import { attachmentFilePath, removeAttachmentDir } from "../src/lib/calendar-attachments.js";
import type { PermissionMap } from "../src/lib/auth/permissions.js";
import type { User } from "../src/db/schema.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 600)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__OBJ_NOTE_ATT_TEST__";
const DAY = "2026-10-22";

function cleanup(): void {
  const objectIds = db
    .select({ id: schema.objects.id })
    .from(schema.objects)
    .where(like(schema.objects.name, `${PREFIX}%`))
    .all()
    .map((r) => r.id);
  const eventIds = db
    .select({ id: schema.calendarEvents.id })
    .from(schema.calendarEvents)
    .where(like(schema.calendarEvents.title, `%${PREFIX}%`))
    .all()
    .map((r) => r.id);
  if (objectIds.length) {
    db.delete(schema.objectNotes).where(inArray(schema.objectNotes.objectId, objectIds)).run();
    db.delete(schema.activityLog).where(inArray(schema.activityLog.objectId, objectIds)).run();
  }
  if (eventIds.length) {
    db.delete(schema.calendarEventNotes).where(inArray(schema.calendarEventNotes.eventId, eventIds)).run();
    db.delete(schema.calendarEventSalespeople).where(inArray(schema.calendarEventSalespeople.eventId, eventIds)).run();
    db.delete(schema.activityLog)
      .where(and(eq(schema.activityLog.entityType, "calendar_event"), inArray(schema.activityLog.entityId, eventIds)))
      .run();
    db.delete(schema.calendarEvents).where(inArray(schema.calendarEvents.id, eventIds)).run();
    for (const id of eventIds) removeAttachmentDir(id);
  }
  if (objectIds.length) {
    db.delete(schema.objectServices).where(inArray(schema.objectServices.objectId, objectIds)).run();
    db.delete(schema.objectHistory).where(inArray(schema.objectHistory.objectId, objectIds)).run();
    db.delete(schema.objects).where(inArray(schema.objects.id, objectIds)).run();
    for (const id of objectIds) removeAttachmentDir(`objects/${id}`);
  }
  db.delete(schema.leads).where(like(schema.leads.title, `${PREFIX}%`)).run();
  db.delete(schema.contractors).where(like(schema.contractors.name, `${PREFIX}%`)).run();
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

type Res = { status: number; success?: boolean; data?: any; error?: string; headers: Headers; bytes?: number };

function clientFor(user: User) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    return next();
  });
  app.use("*", tabPermissionGuard);
  app.route("/api/objects", objectsRoutes);
  app.route("/api/calendar", calendarRoutes);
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

const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 30, b: 30 } } })
  .png()
  .toBuffer();
const pdf = Buffer.from("%PDF-1.4\n% test\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

function form(text: string, files: Array<{ name: string; type: string; data: Buffer }>, photoMeta?: unknown): FormData {
  const f = new FormData();
  f.append("text", text);
  for (const x of files) f.append("files", new File([x.data], x.name, { type: x.type }));
  if (photoMeta !== undefined) f.append("photoMeta", JSON.stringify(photoMeta));
  return f;
}
const IMG = { name: "zrzut.png", type: "image/png", data: png };
const PDF = { name: "Protokół.pdf", type: "application/pdf", data: pdf };

const editor = makeUser("editor", { objects: "edit", "technical/kalendarz": "edit" });
const viewer = makeUser("viewer", { objects: "view" });
const other = makeUser("other", { objects: "edit" });
const admin = makeUser("admin", {}, "admin");
const sales = makeUser("sales", { "handlowy/kalendarz": "edit", "handlowy/leady": "edit" });
const techOnly = makeUser("tech", { "technical/kalendarz": "edit" });
const E = clientFor(editor);
const V = clientFor(viewer);
const O = clientFor(other);
const A = clientFor(admin);
const S = clientFor(sales);
const T = clientFor(techOnly);

const contractor = db
  .insert(schema.contractors)
  .values({ name: `${PREFIX} Kontrahent`, nip: `${Date.now()}`.slice(-10) })
  .returning()
  .get();
const object = db
  .insert(schema.objects)
  .values({ contractorId: contractor.id, name: `${PREFIX} Obiekt`, type: "monitoring", installationType: "new" })
  .returning()
  .get();

try {
  // --- 1. Dodanie notatki z plikami -------------------------------------------------
  const created = await E(
    "POST",
    `/objects/${object.id}/notes`,
    form("Brama — zdjęcie", [IMG, PDF], [{ capturedVia: "upload", orig: { width: 64, height: 48, size: png.length, mime: "image/png" } }, null])
  );
  ok("multipart POST → 201", created.status === 201, created);
  const atts = (created.data?.attachments ?? []) as any[];
  ok("2 załączniki", atts.length === 2, atts);
  ok("obrazek → WebP", atts[0]?.mime === "image/webp" && atts[0]?.fileName === "zrzut.webp" && atts[0]?.kind === "image", atts[0]);
  ok("obrazek: meta z photoMeta (upload)", atts[0]?.meta?.capturedVia === "upload", atts[0]?.meta);
  ok("PDF bez zmian", atts[1]?.mime === "application/pdf" && atts[1]?.fileName === "Protokół.pdf", atts[1]);
  ok("url pliku", atts[0]?.url === `/api/objects/notes/attachments/${atts[0]?.id}`, atts[0]);
  const noteId = created.data.id as number;
  const row = db.select().from(schema.objectNoteAttachments).where(eq(schema.objectNoteAttachments.id, atts[0].id)).get();
  ok("plik w scope objects/<id>/notes", !!row?.storedPath.startsWith(`objects/${object.id}/notes/`) && !!attachmentFilePath(row!.storedPath), row);
  const logRow = db
    .select()
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.objectId, object.id), eq(schema.activityLog.action, "note_added")))
    .get();
  ok("dziennik: (załączniki: 2)", !!logRow?.summary?.includes("(załączniki: 2)"), logRow?.summary);

  const onlyFiles = await E("POST", `/objects/${object.id}/notes`, form("", [IMG]));
  ok("same pliki, pusta treść → 201", onlyFiles.status === 201 && onlyFiles.data?.text === "", onlyFiles);
  const emptyNoFiles = await E("POST", `/objects/${object.id}/notes`, form("  ", []));
  ok("pusta treść bez plików → 400", emptyNoFiles.status === 400, emptyNoFiles);
  const badType = await E("POST", `/objects/${object.id}/notes`, form("x", [{ name: "virus.exe", type: "application/x-msdownload", data: Buffer.from("MZ") }]));
  ok("zły typ → 400", badType.status === 400, badType);
  const tooMany = await E("POST", `/objects/${object.id}/notes`, form("x", Array.from({ length: 16 }, () => PDF)));
  ok("16 plików → 400", tooMany.status === 400, tooMany);
  const json = await E("POST", `/objects/${object.id}/notes`, { text: "Zwykła notatka JSON" });
  ok("JSON jak dotąd → 201, attachments: []", json.status === 201 && Array.isArray(json.data?.attachments) && json.data.attachments.length === 0, json);
  const viewerPost = await V("POST", `/objects/${object.id}/notes`, form("x", [IMG]));
  ok("viewer (objects: view) POST → 403", viewerPost.status === 403, viewerPost);

  // --- 2. Odczyt -------------------------------------------------------------------
  const list = await V("GET", `/objects/${object.id}/notes`);
  const withAtts = (list.data as any[])?.find((n) => n.id === noteId);
  ok("GET notes: attachments w notatce", withAtts?.attachments?.length === 2, withAtts);
  const file = await V("GET", `/objects/notes/attachments/${atts[0].id}`);
  ok("GET pliku (viewer) → 200 image/webp inline", file.status === 200 && file.headers.get("content-type") === "image/webp" && (file.headers.get("content-disposition") ?? "").startsWith("inline"), file.status);
  const dl = await V("GET", `/objects/notes/attachments/${atts[1].id}?download=1`);
  ok("?download=1 → attachment", (dl.headers.get("content-disposition") ?? "").startsWith("attachment"), dl.headers.get("content-disposition"));
  const noAccess = await clientFor(techOnly)("GET", `/objects/notes/attachments/${atts[0].id}`);
  ok("bez klucza objects → 403", noAccess.status === 403, noAccess.status);

  // --- 3. Dokładanie / usuwanie ------------------------------------------------------
  const added = await E("POST", `/objects/notes/${noteId}/attachments`, form("", [PDF]));
  ok("dołożenie pliku (autor) → 200, 3 pliki", added.status === 200 && added.data?.length === 3, added);
  const foreignAdd = await O("POST", `/objects/notes/${noteId}/attachments`, form("", [PDF]));
  ok("dołożenie do cudzej → 403", foreignAdd.status === 403, foreignAdd);
  const overLimit = await E("POST", `/objects/notes/${noteId}/attachments`, form("", Array.from({ length: 13 }, () => PDF)));
  ok("ponad limit 15 łącznie → 400", overLimit.status === 400, overLimit);
  const adminAdd = await A("POST", `/objects/notes/${noteId}/attachments`, form("", [IMG]));
  ok("admin może dołożyć", adminAdd.status === 200 && adminAdd.data?.length === 4, adminAdd);

  const foreignDel = await O("DELETE", `/objects/notes/attachments/${atts[1].id}`);
  ok("usunięcie cudzego załącznika → 403", foreignDel.status === 403, foreignDel);
  const delRow = db.select().from(schema.objectNoteAttachments).where(eq(schema.objectNoteAttachments.id, atts[1].id)).get()!;
  const del = await E("DELETE", `/objects/notes/attachments/${atts[1].id}`);
  ok("usunięcie (autor) → 200", del.status === 200, del);
  ok("plik zniknął z dysku", !existsSync(attachmentFilePath(delRow.storedPath) ?? "/nonexistent-x") && attachmentFilePath(delRow.storedPath) === null, delRow.storedPath);
  const lastAtt = (onlyFiles.data.attachments as any[])[0];
  const delLast = await E("DELETE", `/objects/notes/attachments/${lastAtt.id}`);
  ok("ostatni plik notatki bez treści → 400", delLast.status === 400, delLast);
  const editEmpty = await E("PUT", `/objects/notes/${onlyFiles.data.id}`, { text: "" });
  ok("edycja na pustą treść przy plikach → 200", editEmpty.status === 200, editEmpty);
  const editEmptyNoFiles = await E("PUT", `/objects/notes/${json.data.id}`, { text: "" });
  ok("edycja na pustą treść bez plików → 400", editEmptyNoFiles.status === 400, editEmptyNoFiles);

  // --- 4. Kopia z kalendarza ----------------------------------------------------------
  const ev = db
    .insert(schema.calendarEvents)
    .values({
      type: "serwis",
      title: `${PREFIX} Serwis`,
      startAt: `${DAY}T09:00`,
      endAt: `${DAY}T11:00`,
      department: "technical",
      objectId: object.id,
      createdBy: editor.id,
    })
    .returning()
    .get();
  const fd = form("Zdjęcie z serwisu", [IMG, PDF]);
  fd.append("copyToObject", "1");
  const calNote = await E("POST", `/calendar/events/${ev.id}/notes`, fd);
  ok("kalendarz: notatka z plikami + copyToObject → 201", calNote.status === 201 && calNote.data?.objectNoteId != null, calNote);
  const copy = db.select().from(schema.objectNotes).where(eq(schema.objectNotes.id, calNote.data.objectNoteId)).get();
  const copyAtts = db.select().from(schema.objectNoteAttachments).where(eq(schema.objectNoteAttachments.noteId, copy!.id)).all();
  ok("kopia ma 2 załączniki", copyAtts.length === 2, copyAtts);
  ok("kopia: sourceAttachmentId + osobny plik", copyAtts.every((a) => a.sourceAttachmentId != null && a.storedPath.startsWith(`objects/${object.id}/notes/`) && !!attachmentFilePath(a.storedPath)), copyAtts);
  // Skasowanie załącznika w kalendarzu nie rusza kopii.
  const calAttId = (calNote.data.attachments as any[])[0].id;
  const calDel = await E("DELETE", `/calendar/attachments/${calAttId}`);
  ok("kalendarz: usunięcie oryginału → 200", calDel.status === 200, calDel);
  ok("kopia pliku nadal na dysku", !!attachmentFilePath(copyAtts[0].storedPath), copyAtts[0].storedPath);

  const fileOnly = await E("POST", `/calendar/events/${ev.id}/notes`, form("", [IMG]));
  const copied = await E("POST", `/calendar/notes/${fileOnly.data.id}/copy-to-object`);
  ok("kopia notatki z samymi plikami → 200 z 1 załącznikiem", copied.status === 200 && copied.data?.attachments?.length === 1, copied);
  const again = await E("POST", `/calendar/notes/${fileOnly.data.id}/copy-to-object`);
  ok("ponowna kopia idempotentna", again.data?.id === copied.data?.id && again.data?.attachments?.length === 1, again);

  // --- 5. Notatka szansy (handlowy) ------------------------------------------------------
  const lead = db.insert(schema.leads).values({ title: `${PREFIX} Szansa`, stage: "nowy", createdBy: sales.id }).returning().get();
  const leadNote = await S("POST", "/calendar/events", {
    type: "notatka",
    title: `${PREFIX} Notatka szansy`,
    startAt: DAY,
    endAt: DAY,
    allDay: true,
    status: "done",
    department: "handlowy",
    technicianIds: [],
    salespersonIds: [],
    leadId: lead.id,
  });
  ok("notatka szansy → 201", leadNote.status === 201, leadNote);
  const lnId = leadNote.data?.id as number;
  const lnAtt = await S("POST", `/calendar/events/${lnId}/notes`, form("", [IMG]));
  ok("notatka szansy przyjmuje pliki → 201", lnAtt.status === 201 && lnAtt.data?.attachments?.length === 1, lnAtt);
  const lnList = await S("GET", `/calendar/events/${lnId}/notes`);
  ok("GET notatek notatki szansy", (lnList.data as any[])?.length === 1, lnList);
  const lnFile = await S("GET", `/calendar/attachments/${lnAtt.data.attachments[0].id}`);
  ok("handlowiec pobiera plik", lnFile.status === 200, lnFile.status);
  const techSees = await T("GET", `/calendar/attachments/${lnAtt.data.attachments[0].id}`);
  ok("technik nie widzi pliku handlowego", techSees.status === 403 || techSees.status === 404, techSees.status);
  const techPost = await T("POST", `/calendar/events/${lnId}/notes`, form("", [IMG]));
  ok("technik nie dopisze do notatki szansy", techPost.status === 403 || techPost.status === 404, techPost);

  // Kafelek notatki (z noteId) nadal bez własnego dziennika.
  const tile = await E("POST", "/calendar/events", {
    type: "notatka",
    noteId: calNote.data.id,
    startAt: DAY,
    endAt: DAY,
    allDay: true,
    department: "technical",
    technicianIds: [],
  });
  ok("kafelek notatki → 201", tile.status === 201, tile);
  const tilePost = await E("POST", `/calendar/events/${tile.data?.id}/notes`, form("x", []));
  ok("kafelek notatki: własna notatka → 400", tilePost.status === 400, tilePost);
} catch (e) {
  failures++;
  console.error(e);
} finally {
  cleanup();
}

console.log(failures ? `\n${failures} FAIL` : "\nWSZYSTKO OK");
process.exit(failures ? 1 : 0);
