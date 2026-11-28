-- ---------------------------------------------------------------------------
-- PROJEKTY CCTV — „kto ostatnio edytował” (docs/PROJEKTY-LISTA-PORZADKI.md).
-- Ustawiane przy każdym zapisie zmieniającym projekt (`touchedBy` w src/routes/monitoring.ts).
-- Backfill: wersje/kopie projektu (`monitoring_snapshots`) NIE mają autora, więc jedynym źródłem
-- jest `created_by` (projekty sprzed migracji 0125 mają tam NULL → zostaje NULL, lista pokazuje „—”).
-- ---------------------------------------------------------------------------
ALTER TABLE `monitoring_projects` ADD `updated_by` integer REFERENCES users(id) ON DELETE set null;--> statement-breakpoint
UPDATE `monitoring_projects` SET `updated_by` = `created_by` WHERE `updated_by` IS NULL AND `created_by` IS NOT NULL;
