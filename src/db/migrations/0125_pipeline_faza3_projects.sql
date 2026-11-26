-- ---------------------------------------------------------------------------
-- PIPELINE LEADÓW — FAZA 3 (agent P3): projekt CCTV z karty szansy.
-- Wyłącznie addytywnie (nowe kolumny NULL i nowa tabela, bez backfillu).
--
-- monitoring_projects.lead_id:     szansa projektu (wiele projektów = warianty); dostęp
--                                  handlowca do designera idzie WYŁĄCZNIE przez tę kolumnę
-- monitoring_projects.created_by:  kto założył projekt (stare = NULL)
-- offers.monitoring_project_id:    oferta z projektu (from-monitoring, karta szansy)
-- lead_project_requests:           prośba handlowca o projekt → zadanie w kalendarzu technicznym
-- (orders.offer_id NIE — powiązanie oferta → zlecenie już jest w offers.order_id)
-- ---------------------------------------------------------------------------
ALTER TABLE `monitoring_projects` ADD `lead_id` integer REFERENCES leads(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `monitoring_projects` ADD `created_by` integer REFERENCES users(id) ON DELETE set null;--> statement-breakpoint
CREATE INDEX `monitoring_projects_lead_idx` ON `monitoring_projects` (`lead_id`);--> statement-breakpoint
ALTER TABLE `offers` ADD `monitoring_project_id` integer REFERENCES monitoring_projects(id) ON DELETE set null;--> statement-breakpoint
CREATE INDEX `offers_monitoring_project_idx` ON `offers` (`monitoring_project_id`);--> statement-breakpoint
CREATE TABLE `lead_project_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` integer NOT NULL,
	`event_id` integer,
	`note` text,
	`due_date` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`project_id` integer,
	`requested_by` integer,
	`done_by` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`done_at` text,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `calendar_events`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`project_id`) REFERENCES `monitoring_projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`done_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
CREATE INDEX `lead_project_requests_lead_idx` ON `lead_project_requests` (`lead_id`);--> statement-breakpoint
CREATE INDEX `lead_project_requests_event_idx` ON `lead_project_requests` (`event_id`);
