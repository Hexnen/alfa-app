/**
 * Uruchamia skrypt testowy na KOPII bazy, nie na produkcyjnej:
 *   npx tsx scripts/test-on-copy.ts scripts/test-analytics.ts
 *   npx tsx scripts/test-on-copy.ts scripts/test-analytics.ts scripts/test-object-identity.ts
 *
 * DLACZEGO. Część testów zmienia stan GLOBALNY, a nie tylko własne fikstury:
 * `test-analytics.ts` przestawia narzuty składek w `app_settings` i wyłącza pulę
 * CMA, żeby sprawdzić arytmetykę przy znanych wartościach. Odtworzenie stanu
 * wisiało wyłącznie na `finally` — SIGKILL, OOM albo restart kontenera w połowie
 * zostawiał produkcyjną bazę z zerowym kosztem centrum monitorowania i kosztami
 * osobowymi bez składek. Cicho, bez żadnego sygnału, a backend serwował z niej
 * zafałszowane liczby.
 *
 * Kopia rozwiązuje to u źródła: test nie ma jak zepsuć czegoś, czego nie dotyka.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";

const SOURCE = process.env.ALFA_DB_PATH ?? "./data/alfa.db";
const WORKDIR = join(process.env.TMPDIR ?? "/tmp", `alfa-test-${process.pid}`);
const COPY = join(WORKDIR, "alfa.db");

const scripts = process.argv.slice(2);
if (scripts.length === 0) {
  console.error("Podaj skrypty do uruchomienia, np. scripts/test-analytics.ts");
  process.exit(1);
}

if (!existsSync(SOURCE)) {
  console.error(`Nie ma bazy źródłowej: ${SOURCE}`);
  process.exit(1);
}

mkdirSync(dirname(COPY), { recursive: true });

/**
 * `backup()` zamiast kopiowania pliku: baza chodzi w trybie WAL, więc sam plik
 * `.db` bez `-wal` bywa niekompletny, a aplikacja może właśnie w tej chwili pisać.
 */
const src = new Database(SOURCE, { readonly: true });
await src.backup(COPY);
src.close();
console.log(`Kopia bazy: ${COPY}`);

// Migracje na kopii: nowe migracje (np. tabela dodana w tej gałęzi) mogą nie być jeszcze
// zastosowane na bazie źródłowej — test ma chodzić na aktualnym schemacie, a przy okazji
// sprawdzamy, że migracje w ogóle przechodzą.
{
  const mig = spawnSync("npx", ["tsx", "src/db/migrate.ts"], { stdio: "inherit", env: { ...process.env, ALFA_DB_PATH: COPY } });
  if (mig.status !== 0) {
    rmSync(WORKDIR, { recursive: true, force: true });
    console.error("Migracje na kopii nie przeszły — przerywam.");
    process.exit(1);
  }
}

/*
 * BEZPIECZEŃSTWO POCZTY: kopia produkcji niesie hasła SMTP/IMAP i włączniki wysyłki. Testy tworzą
 * zlecenia (a każde nowe zlecenie może wysłać powiadomienie — src/services/order-notify.ts),
 * więc w KOPII kasujemy hasła i wyłączamy wszystko, co samo łączy się z serwerem:
 *   - poczta systemowa (`app_settings`, klucze `mail.*`): hasło SMTP, ręczna wysyłka, powiadomienia;
 *   - poczta CMA (`cma_mail_settings`): hasło skrzynki, import raportów, podjazdy, wysyłka usterek;
 *   - subskrypcje push (`push_subscriptions`).
 * Robione PO migracjach (kolumny CMA dochodziły w kolejnych migracjach), na KOPII — źródło jest
 * otwierane wyłącznie `readonly` (wyżej). KAŻDY błąd czyszczenia PRZERYWA uruchomienie: lepiej nie
 * puścić testów wcale niż puścić je na kopii z działającym hasłem (M10, docs/TEST-2026-11-30-POCZTA.md).
 * Testy, które sprawdzają pocztę, ustawiają sobie konfigurację same (z podmienionym transportem).
 */
{
  const copy = new Database(COPY);
  try {
    copy.transaction(() => {
      copy
        .prepare("DELETE FROM app_settings WHERE key IN ('mail.smtp_password', 'mail.send_enabled', 'mail.order_notify_enabled')")
        .run();
      copy
        .prepare(
          "UPDATE cma_mail_settings SET password = '', import_enabled = 0, patrol_enabled = 0, send_enabled = 0, auto_send_after_import = 0"
        )
        .run();
      copy.prepare("DELETE FROM push_subscriptions").run();
    })();
    const left = copy
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM app_settings WHERE key IN ('mail.smtp_password', 'mail.send_enabled', 'mail.order_notify_enabled')) AS mail,
           (SELECT COUNT(*) FROM cma_mail_settings WHERE COALESCE(password, '') <> '' OR import_enabled = 1 OR patrol_enabled = 1 OR send_enabled = 1) AS cma,
           (SELECT COUNT(*) FROM push_subscriptions) AS push`
      )
      .get() as { mail: number; cma: number; push: number };
    if (left.mail || left.cma || left.push) throw new Error(`po czyszczeniu zostało: ${JSON.stringify(left)}`);
  } catch (err) {
    copy.close();
    rmSync(WORKDIR, { recursive: true, force: true });
    console.error("Nie udało się wyczyścić poczty w kopii bazy — przerywam, żeby żaden test nie ruszył z hasłem SMTP/IMAP:", err);
    process.exit(1);
  }
  copy.close();
}

let failed = 0;
for (const script of scripts) {
  console.log(`\n=== ${script} ===`);
  const res = spawnSync("npx", ["tsx", script], {
    stdio: "inherit",
    env: { ...process.env, ALFA_DB_PATH: COPY },
  });
  if (res.status !== 0) {
    failed++;
    console.error(`— ${script}: KOD WYJŚCIA ${res.status}`);
  }
}

// Kopia znika niezależnie od wyniku — nie zostawiamy śmieci w /tmp.
rmSync(WORKDIR, { recursive: true, force: true });

console.log(
  failed === 0
    ? `\nWszystkie skrypty (${scripts.length}) przeszły na kopii.`
    : `\n${failed} z ${scripts.length} skryptów nie przeszło.`
);
process.exit(failed === 0 ? 0 : 1);
