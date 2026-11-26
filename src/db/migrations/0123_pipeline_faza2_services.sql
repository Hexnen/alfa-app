-- ---------------------------------------------------------------------------
-- PIPELINE LEADÓW — FAZA 2: rejestr usług + nowe kolumny (docs/PIPELINE-FAZA-2-KONTRAKT.md)
-- Wyłącznie addytywnie: nowe kolumny z wartościami domyślnymi + przepisanie
-- „ochrona” → „ofi” w JSON-ie usług szans (rozdzielenie OFI i grupy interwencyjnej).
--
-- objects: trzy nowe usługi z rejestru (src/lib/service-registry.ts) jako cache
--          okresów (has_*), rodzaj obiektu i osobna linia abonamentu GI.
-- leads:   rodzaj szansy, dane do zlecenia zbierane w szansie, adres prospekta z wykazu VAT.
-- ---------------------------------------------------------------------------
ALTER TABLE `objects` ADD `has_videoverification` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `objects` ADD `has_kd` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `objects` ADD `has_gi` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `objects` ADD `object_kind` text;--> statement-breakpoint
ALTER TABLE `objects` ADD `monthly_gi` real;--> statement-breakpoint
ALTER TABLE `leads` ADD `kind` text DEFAULT 'nowy_obiekt' NOT NULL;--> statement-breakpoint
ALTER TABLE `leads` ADD `object_name` text;--> statement-breakpoint
ALTER TABLE `leads` ADD `installation_type` text;--> statement-breakpoint
ALTER TABLE `leads` ADD `invoice_email` text;--> statement-breakpoint
ALTER TABLE `leads` ADD `site_contact_id` integer REFERENCES contacts(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `leads` ADD `service_start_date` text;--> statement-breakpoint
ALTER TABLE `leads` ADD `contract_months` integer;--> statement-breakpoint
ALTER TABLE `leads` ADD `camera_count` integer;--> statement-breakpoint
ALTER TABLE `leads` ADD `prospect_address` text;--> statement-breakpoint
ALTER TABLE `leads` ADD `prospect_postal_code` text;--> statement-breakpoint
ALTER TABLE `leads` ADD `prospect_city` text;--> statement-breakpoint
-- „ochrona” → „ofi” bez duplikatów, z zachowaniem kolejności (min(key) = pierwsze wystąpienie).
UPDATE `leads` SET `services` = (
  SELECT json_group_array(v) FROM (
    SELECT CASE WHEN value = 'ochrona' THEN 'ofi' ELSE value END AS v, min(key) AS k
    FROM json_each(leads.services) GROUP BY 1 ORDER BY k
  )
)
WHERE CASE WHEN `services` IS NOT NULL AND json_valid(`services`) AND json_type(`services`) = 'array'
  THEN EXISTS (SELECT 1 FROM json_each(leads.services) WHERE value = 'ochrona') ELSE 0 END;
