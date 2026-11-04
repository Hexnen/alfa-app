-- ---------------------------------------------------------------------------
-- TECHNICY — baza i zakres obszaru (docs/TECHNICY-ZAKRES.md)
--
-- base_kind  — 'city' (miasto z geokodera) | 'pin' (pinezka z mapy) | NULL
-- base_label — czytelna etykieta bazy („Kielce” albo adres spod pinezki)
-- base_lat/base_lng — współrzędne bazy (NULL razem z base_kind)
-- regions    — JSON tablica kodów województw (src/lib/voivodeships.ts)
-- ---------------------------------------------------------------------------
ALTER TABLE `technicians` ADD `base_kind` text;--> statement-breakpoint
ALTER TABLE `technicians` ADD `base_label` text;--> statement-breakpoint
ALTER TABLE `technicians` ADD `base_lat` real;--> statement-breakpoint
ALTER TABLE `technicians` ADD `base_lng` real;--> statement-breakpoint
ALTER TABLE `technicians` ADD `regions` text DEFAULT '[]' NOT NULL;
