-- ---------------------------------------------------------------------------
-- ZAŁĄCZNIKI NOTATEK KARTOTEKI OBIEKTU (docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md)
--
-- Bliźniak `calendar_note_attachments` dla `object_notes`: pliki na dysku przez
-- wspólny moduł src/lib/calendar-attachments.ts (scope `objects/<objectId>/notes/<noteId>`),
-- w bazie metadane + te same kolumny metadanych zdjęć co migracja 0113.
-- `source_attachment_id` = ślad kopii z notatki kalendarza (copyToObject kopiuje pliki).
-- ---------------------------------------------------------------------------
CREATE TABLE `object_note_attachments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`note_id` integer NOT NULL,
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
	`source_attachment_id` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `object_notes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_attachment_id`) REFERENCES `calendar_note_attachments`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
CREATE INDEX `object_note_attachments_note_idx` ON `object_note_attachments` (`note_id`);
