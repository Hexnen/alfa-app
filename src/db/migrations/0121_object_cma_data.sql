-- ---------------------------------------------------------------------------
-- DANE Z CMA (Safestar) W KARTOTECE OBIEKTU (docs/OBIEKT-DANE-CMA.md)
--
-- 1. Jawne pola eksportu obiektów jako kolumny `objects.cma_*` (dotąd ginęły albo
--    lądowały okrojone w notatce). `cma_external_id` = „ID obiektu” w Safestarze,
--    unikalne, gdy nie NULL (indeks częściowy — wiele NULL-i wolno).
-- 2. Pola WRAŻLIWE (osoby upoważnione z telefonami, hasła, hasła pod przymusem,
--    urządzenia z numerami SIM, Dane dodatkowe 3–5) w osobnej tabeli 1:1
--    `object_cma_secure` — czytanej wyłącznie z kluczem `cma/dane-wrazliwe`.
-- 3. Backfill `cma_external_id`:
--    a) z linii „ID CMA: <id>” w `objects.notes` (wrzesień + import 2026-11),
--    b) potem z mapowania rejestru `monitored_objects.object_id → external_id`
--       dla obiektów, które linii w notatce nie mają.
--    W obu krokach tylko identyfikatory JEDNOZNACZNE (jeden obiekt ↔ jedno ID);
--    duplikaty zostają NULL — unikalny indeks nie może wywrócić migracji, a
--    wybór „który z dwóch” należy do człowieka.
--
-- Pisana RĘCZNIE (jak 0113–0120). `when` = poprzednia + 1000.
-- ---------------------------------------------------------------------------
ALTER TABLE `objects` ADD `cma_external_id` integer;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_account` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_name` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_category` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_identifier1` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_identifier2` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_identifier3` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_address` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_postal_code` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_devices` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_interventions` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_groups` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_monitoring_start` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_monitoring_end` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_added_at` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_extra_data1` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_extra_data2` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_external_ref` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_card_ekzm` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_card_ekt` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_location_description` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_object_description` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_registration_number` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_vin` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_weapon` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_import_hashes` text;
--> statement-breakpoint
ALTER TABLE `objects` ADD `cma_synced_at` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `objects_cma_external_id_unique` ON `objects` (`cma_external_id`) WHERE cma_external_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `object_cma_secure` (
	`object_id` integer PRIMARY KEY NOT NULL,
	`authorized_persons` text,
	`devices_with_sim` text,
	`extra_data3` text,
	`extra_data4` text,
	`extra_data5` text,
	`import_hashes` text,
	`updated_by` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`object_id`) REFERENCES `objects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
-- (a) „ID CMA: <cyfry>” na początku linii notatki. `p` = pozycja „I” w notes;
-- linia kończy się na \n (ewentualne \r i spacje obcinamy). Tylko pierwsza
-- taka linia — obiekt z dwiema różnymi zostaje do ręcznej decyzji (GLOB niżej
-- i tak odrzuci śmieci, a podwójne ID łapie warunek `cnt = 1`).
WITH src AS (
	SELECT id, notes, instr(char(10) || notes, char(10) || 'ID CMA: ') AS p
	FROM objects
	WHERE notes LIKE '%ID CMA: %'
), rest AS (
	SELECT id, notes, substr(notes, p + 8) AS r
	FROM src WHERE p > 0
), line AS (
	SELECT id, notes,
		trim(CASE WHEN instr(r, char(10)) > 0 THEN substr(r, 1, instr(r, char(10)) - 1) ELSE r END, ' ' || char(13) || char(9)) AS v
	FROM rest
), cand AS (
	SELECT id, CAST(v AS integer) AS cid
	FROM line
	WHERE length(v) BETWEEN 1 AND 12
		AND v NOT GLOB '*[^0-9]*'
		-- druga, INNA linia „ID CMA:” w tej samej notatce = niejednoznaczne
		AND (length(notes) - length(replace(notes, 'ID CMA: ', ''))) / 8 = 1
), uniq AS (
	SELECT cid FROM cand GROUP BY cid HAVING count(*) = 1
)
UPDATE objects
SET cma_external_id = (SELECT cid FROM cand WHERE cand.id = objects.id)
WHERE cma_external_id IS NULL
	AND id IN (SELECT id FROM cand WHERE cid IN (SELECT cid FROM uniq));
--> statement-breakpoint
-- (b) rejestr CMA (monitored_objects) → obiekt; tylko gdy ID jeszcze wolne,
-- obiekt bez ID, a mapowanie jednoznaczne w obie strony.
WITH m AS (
	SELECT object_id AS oid, CAST(external_id AS integer) AS cid
	FROM monitored_objects
	WHERE object_id IS NOT NULL
		AND trim(external_id) <> ''
		AND trim(external_id) NOT GLOB '*[^0-9]*'
), uo AS (
	SELECT oid FROM m GROUP BY oid HAVING count(DISTINCT cid) = 1
), uc AS (
	SELECT cid FROM m GROUP BY cid HAVING count(DISTINCT oid) = 1
), pick AS (
	SELECT DISTINCT oid, cid FROM m
	WHERE oid IN (SELECT oid FROM uo) AND cid IN (SELECT cid FROM uc)
		AND cid NOT IN (SELECT cma_external_id FROM objects WHERE cma_external_id IS NOT NULL)
)
UPDATE objects
SET cma_external_id = (SELECT cid FROM pick WHERE pick.oid = objects.id)
WHERE cma_external_id IS NULL
	AND id IN (SELECT oid FROM pick);
