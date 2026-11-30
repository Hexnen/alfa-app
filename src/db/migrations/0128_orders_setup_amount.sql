-- ---------------------------------------------------------------------------
-- ZLECENIA — kwota wdrożenia jako dane + jawne „sam montaż, bez abonamentu”
-- (docs/ZLECENIA-WDROZENIE-SAM-MONTAZ-2026-11-30.md; decyzje D2 i D4 z docs/ANKIETA-ZLECENIA-TEST-I-AUDYT.md).
--  - `setup_amount` — jednorazowa kwota wdrożenia/montażu NETTO (zł). Dotąd żyła tylko jako linia
--    „Wdrożenie wg oferty …” w uwagach zlecenia (arkusz wygranej) albo nigdzie (formularz).
--  - `setup_note` — krótki opis źródła kwoty („wg oferty VT/2026/0012”, „wg oferty nr OF/…”).
--  - `no_subscription` — zlecenie jawnie oznaczone jako „sam montaż / jednorazowo — bez abonamentu”.
-- Bez backfillu: stare zlecenia zostają z linią w uwagach (karta pokazuje ją jak dotąd, kwoty nie zgadujemy).
-- ---------------------------------------------------------------------------
ALTER TABLE `orders` ADD `setup_amount` real;--> statement-breakpoint
ALTER TABLE `orders` ADD `setup_note` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `no_subscription` integer DEFAULT 0 NOT NULL;
