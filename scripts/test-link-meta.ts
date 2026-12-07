/**
 * Podgląd linków w komunikatorach (src/lib/link-meta.ts, docs/PODGLAD-LINKOW.md):
 *   npx tsx scripts/test-on-copy.ts scripts/test-link-meta.ts
 *
 * Sprawdza:
 *   • ważny link /u/:token → tytuł „Montaż · <termin> · <miasto>”, opis zależny od can_work,
 *   • BRAK danych klienta: nazwy kontrahenta/obiektu, tytułu, ulicy, telefonu, opisu, imienia odbiorcy,
 *   • nieznany / wygasły / odwołany link, odwołane i usunięte wydarzenie → meta identyczne jak ogólne,
 *   • miasto z kodu pocztowego w lokalizacji, gdy wydarzenie nie ma obiektu; bez kodu — bez miasta,
 *   • escapowanie HTML, adres bazowy tylko z argumentu/konfiguracji, og:image bezwzględny,
 *   • mountStatic: `/`, trasa SPA i `/u/:token` dostają wstrzyknięte meta, ETag z treści + 304,
 *     `/u/*` bez ETagu, no-store; licznik otwarć NIE rośnie od podglądu.
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { Hono } from "hono";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import { generateShareToken } from "../src/lib/calendar-shares.js";
import {
  DEFAULT_TITLE,
  cityFromLocation,
  escapeHtml,
  formatWhen,
  injectLinkMeta,
  linkMetaFor,
  renderMetaBlock,
} from "../src/lib/link-meta.js";
import { appBaseUrl } from "../src/lib/app-url.js";
import { mountStatic } from "../src/lib/static-assets.js";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "OK  " : "FAIL"} ${label}${cond ? "" : `\n     got: ${JSON.stringify(extra)?.slice(0, 600)}`}`);
  if (!cond) failures++;
}

const PREFIX = "__LINK_META_TEST__";
const SECRETS = ["Kowalski", "600100200", "Tajna", PREFIX, "Zenon", "999 zł", "notatka"];

function cleanup(): void {
  const evs = db.select({ id: schema.calendarEvents.id }).from(schema.calendarEvents)
    .where(like(schema.calendarEvents.title, `%${PREFIX}%`)).all();
  for (const e of evs) {
    db.delete(schema.calendarEventShares).where(eq(schema.calendarEventShares.eventId, e.id)).run();
    db.delete(schema.calendarEvents).where(eq(schema.calendarEvents.id, e.id)).run();
  }
  db.delete(schema.objects).where(like(schema.objects.name, `${PREFIX}%`)).run();
  db.delete(schema.contractors).where(like(schema.contractors.name, `${PREFIX}%`)).run();
}

const TEMPLATE = `<!doctype html><html><head><meta charset="UTF-8" />
    <!--link-meta:start-->
    <title>Stary</title>
    <!--link-meta:end-->
</head><body><div id="root"></div></body></html>`;

cleanup();
try {
  const now = new Date();
  const future = new Date(now.getTime() + 7 * 86400_000).toISOString();
  const past = new Date(now.getTime() - 86400_000).toISOString();

  const contractor = db.insert(schema.contractors)
    .values({ name: `${PREFIX} Jan Kowalski`, nip: `9${Date.now()}`.slice(-10), phone: "600100200" })
    .returning().get();
  const object = db.insert(schema.objects)
    .values({ contractorId: contractor.id, name: `${PREFIX} Dom Kowalski`, type: "monitoring", installationType: "new", address: "ul. Tajna 5", city: "Kraków", monthlyZdw: 999 })
    .returning().get();

  const mkEvent = (over: Partial<typeof schema.calendarEvents.$inferInsert> = {}) =>
    db.insert(schema.calendarEvents).values({
      type: "montaz",
      title: `${PREFIX} Kowalski 600100200`,
      description: "notatka: kod do bramy 1234, 999 zł",
      location: "ul. Tajna 5, 30-001 Kraków",
      startAt: "2026-12-11T09:00",
      endAt: "2026-12-11T11:00",
      allDay: false,
      department: "technical",
      objectId: object.id,
      ...over,
    }).returning().get();

  const mkShare = (eventId: number, over: Partial<typeof schema.calendarEventShares.$inferInsert> = {}) => {
    const { token, hash } = generateShareToken();
    db.insert(schema.calendarEventShares).values({
      eventId,
      tokenHash: hash,
      recipientName: "Zenon Podwykonawca",
      createdAt: now.toISOString(),
      expiresAt: future,
      canWork: true,
      ...over,
    }).run();
    return token;
  };

  // --- Formatowanie -------------------------------------------------------
  ok("formatWhen: godzina", formatWhen("2026-12-11T09:00", false, "2026-12-07") === "pt. 11 grudnia, 9:00", formatWhen("2026-12-11T09:00", false, "2026-12-07"));
  ok("formatWhen: cały dzień", formatWhen("2026-12-11", true, "2026-12-07") === "pt. 11 grudnia");
  ok("formatWhen: inny rok z rokiem", formatWhen("2027-01-04T08:30", false, "2026-12-07") === "pon. 4 stycznia 2027, 8:30");
  ok("cityFromLocation: po kodzie", cityFromLocation("ul. Tajna 5, 30-001 Kraków") === "Kraków");
  ok("cityFromLocation: kod + dopisek", cityFromLocation("31-100 Nowy Targ, klatka B") === "Nowy Targ", cityFromLocation("31-100 Nowy Targ, klatka B"));
  ok("cityFromLocation: bez kodu → null", cityFromLocation("Kowalski, ul. Długa 3") === null);
  ok("escapeHtml", escapeHtml(`<a href="x">'&'</a>`) === "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");

  // --- Ważny link ---------------------------------------------------------
  const ev = mkEvent();
  const tokWork = mkShare(ev.id, { canWork: true });
  const tokView = mkShare(ev.id, { canWork: false });
  const mWork = linkMetaFor(`/u/${tokWork}`);
  ok("ważny link: tytuł typ · termin · miasto", mWork.title === "Montaż · pt. 11 grudnia, 9:00 · Kraków", mWork.title);
  ok("ważny link can_work: opis z notatkami i rozpoczęciem", /notatki/.test(mWork.description) && /rozpoczęcie/.test(mWork.description), mWork.description);
  const mView = linkMetaFor(`/u/${tokView}`);
  ok("ważny link bez can_work: opis tylko podglądu", !/notatki/.test(mView.description) && /szczegóły/.test(mView.description), mView.description);
  ok("ważny link: bez og:url (token nie wraca w meta)", mWork.canonicalPath === null);

  const htmlWork = injectLinkMeta(TEMPLATE, `/u/${tokWork}`);
  for (const s of SECRETS) ok(`prywatność: brak „${s}” w HTML podglądu`, !htmlWork.includes(s));
  ok("prywatność: brak tokenu w HTML", !htmlWork.includes(tokWork));
  ok("prywatność: brak ulicy", !htmlWork.includes("ul. "));
  ok("stary blok podmieniony", !htmlWork.includes("<title>Stary</title>") && htmlWork.includes("<title>Montaż · pt. 11 grudnia, 9:00 · Kraków</title>"));

  // Bez obiektu: miasto z kodu pocztowego; bez kodu — bez miasta.
  const evNoObj = mkEvent({ objectId: null, type: "serwis", allDay: true, startAt: "2026-12-14", endAt: "2026-12-15" });
  ok("bez obiektu: miasto z kodu", linkMetaFor(`/u/${mkShare(evNoObj.id)}`).title === "Serwis · pon. 14 grudnia · Kraków", linkMetaFor(`/u/${mkShare(evNoObj.id)}`).title);
  const evNoCity = mkEvent({ objectId: null, location: "Kowalski, ul. Tajna 5" });
  ok("bez obiektu i kodu: bez miasta", linkMetaFor(`/u/${mkShare(evNoCity.id)}`).title === "Montaż · pt. 11 grudnia, 9:00");

  // --- Nieważne → ogólne, nieodróżnialne od zmyślonego tokenu ---------------
  const generic = injectLinkMeta(TEMPLATE, `/u/${"A".repeat(43)}`);
  const cases: Array<[string, string]> = [
    ["zły format", "/u/abc"],
    ["wygasły", `/u/${mkShare(ev.id, { expiresAt: past })}`],
    ["odwołany link", `/u/${mkShare(ev.id, { revokedAt: past })}`],
    ["odwołane wydarzenie", `/u/${mkShare(mkEvent({ status: "cancelled" }).id)}`],
    ["usunięte wydarzenie", `/u/${mkShare(mkEvent({ deletedAt: past } as never).id)}`],
  ];
  ok("nieznany token → ogólny tytuł", generic.includes(`<title>${escapeHtml(DEFAULT_TITLE)}</title>`));
  for (const [label, path] of cases) {
    ok(`${label} → meta identyczne jak dla nieznanego tokenu`, injectLinkMeta(TEMPLATE, path) === generic, label);
  }

  // --- Escapowanie i adres bazowy -----------------------------------------
  const block = renderMetaBlock(
    { title: `Montaż "<script>alert(1)</script>"`, description: "a & b", canonicalPath: "/" },
    "https://app.example.pl/"
  );
  ok("escapowanie: brak surowego <script>", !block.includes("<script>") && block.includes("&lt;script&gt;") && block.includes("&quot;"));
  ok("og:image bezwzględny z bazy (bez //)", block.includes(`<meta property="og:image" content="https://app.example.pl/og-image.png" />`));
  ok("og:url z bazy", block.includes(`<meta property="og:url" content="https://app.example.pl/" />`));
  ok("twitter:card summary_large_image", block.includes(`name="twitter:card" content="summary_large_image"`));
  const noBase = renderMetaBlock({ title: "x", description: "y", canonicalPath: "/" }, "");
  ok("bez konfiguracji: og:image względne, bez og:url", noBase.includes(`content="/og-image.png"`) && !noBase.includes("og:url"));
  const base = appBaseUrl();
  ok("injectLinkMeta: baza z konfiguracji", injectLinkMeta(TEMPLATE, "/").includes(`content="${base}/og-image.png"`), base);
  ok("formularz: własny tytuł", linkMetaFor("/formularz/zlecenie").title.startsWith("Zgłoś zlecenie"));

  // --- mountStatic --------------------------------------------------------
  const app = new Hono();
  mountStatic(app, "/nonexistent-alfa-root", () => TEMPLATE);
  const before = db.select().from(schema.calendarEventShares).where(eq(schema.calendarEventShares.eventId, ev.id)).all()
    .reduce((n, s) => n + s.openCount, 0);
  const crawler = { "User-Agent": "WhatsApp/2.23.20.0" };
  const share = await app.request(`/u/${tokWork}`, { headers: crawler });
  const shareHtml = await share.text();
  ok("mountStatic /u/: 200 z meta zlecenia", share.status === 200 && shareHtml.includes("og:title\" content=\"Montaż"), share.status);
  ok("mountStatic /u/: no-store, no-referrer, bez ETagu",
    share.headers.get("cache-control") === "no-store" && share.headers.get("referrer-policy") === "no-referrer" && !share.headers.get("etag"));
  const after = db.select().from(schema.calendarEventShares).where(eq(schema.calendarEventShares.eventId, ev.id)).all()
    .reduce((n, s) => n + s.openCount, 0);
  ok("podgląd nie podbija licznika otwarć", before === after, { before, after });
  const root = await app.request("/");
  const rootEtag = root.headers.get("etag") ?? "";
  ok("mountStatic /: meta ogólne, ETag z treści, no-cache",
    (await root.text()).includes(`<title>${escapeHtml(DEFAULT_TITLE)}</title>`) && /^W\/"h-/.test(rootEtag) && root.headers.get("cache-control") === "no-cache",
    rootEtag);
  const root304 = await app.request("/", { headers: { "If-None-Match": rootEtag } });
  ok("mountStatic /: If-None-Match → 304", root304.status === 304);
  const form = await app.request("/formularz/zlecenie");
  ok("mountStatic formularz: inny ETag niż /", form.headers.get("etag") !== rootEtag && (await form.text()).includes("Zgłoś zlecenie"));
} catch (err) {
  console.error("BŁĄD:", err);
  failures++;
} finally {
  cleanup();
}

console.log(failures === 0 ? "\nWszystkie testy OK" : `\n${failures} test(ów) nie przeszło`);
process.exit(failures === 0 ? 0 : 1);
