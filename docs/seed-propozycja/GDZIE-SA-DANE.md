# Uwaga: to jest zamrożona PROPOZYCJA z analizy

Pliki w tym katalogu (`magazyn.csv`, `uslugi.csv`, `pakiety.json`) to propozycja z `docs/OFERTY-VTOOLS-ANALIZA-SEED.md` (2026-11-28). **Seed z nich nie czyta.**

Źródło prawdy dla seeda (po przeglądzie i poprawkach) to `src/lib/catalog-seed-data/` (`towary.json`, `uslugi.json`, `pakiety.json`; do 2026-11-28 leżało w `scripts/data/seed-katalog-vtools/`). Ten katalog trafia do obrazu produkcyjnego razem z kodem serwera (`docs/` nie trafia). Skrypt: `scripts/seed-katalog-vtools.ts`, instrukcja i lista poprawek: `docs/SEED-KATALOG-VTOOLS.md`.
