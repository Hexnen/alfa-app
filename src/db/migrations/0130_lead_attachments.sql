-- ---------------------------------------------------------------------------
-- ZAŁĄCZNIKI SZANSY (docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md, sekcja „Pliki na karcie szansy”)
--
-- Jedna tabela na pliki przypięte do szansy:
--   external_offer_id NOT NULL → plik oferty z V-Tools (PDF oferty, zrzut),
--   external_offer_id NULL     → plik sekcji „Ustalenia” (leads.notes zostaje tekstem).
-- Pliki na dysku przez src/lib/calendar-attachments.ts (scope `leads/<leadId>`),
-- w bazie metadane + kolumny metadanych zdjęć jak w migracji 0113.
-- ---------------------------------------------------------------------------
CREATE TABLE `lead_attachments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` integer NOT NULL,
	`external_offer_id` integer,
	`file_name` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`stored_path` text NOT NULL,
	`kind` text NOT NULL,
	`width` integer,
	`height` integer,
	`taken_at` text,
	`taken_at_offset` text,
	`taken_at_source` text,
	`captured_via` text,
	`gps_lat` real,
	`gps_lng` real,
	`gps_accuracy_m` real,
	`gps_altitude_m` real,
	`camera_make` text,
	`camera_model` text,
	`camera_lens` text,
	`orig_width` integer,
	`orig_height` integer,
	`orig_size` integer,
	`orig_mime` text,
	`meta_json` text,
	`created_by` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`external_offer_id`) REFERENCES `lead_external_offers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
CREATE INDEX `lead_attachments_lead_idx` ON `lead_attachments` (`lead_id`);--> statement-breakpoint
CREATE INDEX `lead_attachments_offer_idx` ON `lead_attachments` (`external_offer_id`);
