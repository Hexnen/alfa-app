-- Oferty: „Uwagi” (wewnętrzne, `notes`) zostają bez zmian, dochodzą UWAGI DLA KLIENTA —
-- drukowane na ofercie i na linku publicznym (prosty markdown).
ALTER TABLE `offers` ADD `client_notes` text;
