-- ---------------------------------------------------------------------------
-- PIPELINE LEADÓW — FAZA 2 (agent R2): „było → będzie” na zleceniu i odnowienie.
-- Wyłącznie addytywnie (nowe kolumny, bez backfillu).
--
-- orders.kind:            'nowy_obiekt' | 'zmiana' (wyliczany przy wygranej; NULL = starsze/biuro)
-- orders.service_changes: JSON „było → będzie” (src/lib/lead-readiness.ts → ServiceChanges)
-- orders.applied_at/by:   kiedy i kto kliknął „Wprowadź do kartoteki”
-- leads.won_changes:      JSON zmiany warunków zapisanej przy wygranej ODNOWIENIA (bez zlecenia)
-- ---------------------------------------------------------------------------
ALTER TABLE `orders` ADD `kind` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `service_changes` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `applied_at` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `applied_by` integer REFERENCES users(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `leads` ADD `won_changes` text;
