-- ---------------------------------------------------------------------------
-- KARTA SZANSY — PACZKA D: oferta z V-Tools (system legacy) przy szansie.
-- Wyłącznie addytywnie: nowa tabela, bez backfillu. Wyłącznik ścieżki żyje w app_settings
-- (`company.vtools_offers_enabled`, brak wpisu = włączone) — bez migracji.
-- ---------------------------------------------------------------------------
CREATE TABLE `lead_external_offers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` integer NOT NULL,
	`number` text NOT NULL,
	`offer_date` text NOT NULL,
	`monthly_net` real,
	`setup_net` real,
	`contract_months` integer,
	`camera_count` integer,
	`description` text,
	`status` text DEFAULT 'sent' NOT NULL,
	`created_by` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_by` integer,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
CREATE INDEX `lead_external_offers_lead_idx` ON `lead_external_offers` (`lead_id`);
