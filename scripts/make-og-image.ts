/**
 * Obrazek podglądu linku (Open Graph, 1200×630) → frontend/public/og-image.png.
 * Zob. docs/PODGLAD-LINKOW.md. Generowany raz i commitowany — nie jest częścią builda.
 *
 *   FONTCONFIG_FILE=<fonts.conf z katalogiem DejaVu Sans> npx tsx scripts/make-og-image.ts
 *
 * Tekst rysuje librsvg (sharp), więc potrzebuje fontu z polskimi znakami w fontconfigu;
 * bez fontów napisy wyjdą puste (sprawdź wynik okiem).
 */
import sharp from "sharp";

const W = 1200;
const H = 630;
const LOGO = 380;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0a2348"/>
      <stop offset="1" stop-color="#17498f"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <circle cx="${90 + LOGO / 2}" cy="${H / 2}" r="${LOGO / 2 + 14}" fill="#ffffff" fill-opacity="0.10"/>
  <g font-family="DejaVu Sans, sans-serif" fill="#ffffff">
    <text x="540" y="270" font-size="84" font-weight="bold">Alfa Group</text>
    <text x="544" y="345" font-size="40" fill-opacity="0.92">System Wdrożeń</text>
    <rect x="544" y="385" width="90" height="6" rx="3" fill="#f2b705"/>
    <text x="544" y="450" font-size="30" fill-opacity="0.80">Zlecenia · Serwis · Montaże</text>
  </g>
</svg>`;

const logo = await sharp("frontend/public/alfa-logo.png").resize(LOGO, LOGO).png().toBuffer();
await sharp(Buffer.from(svg))
  .composite([{ input: logo, left: 90, top: Math.round((H - LOGO) / 2) }])
  .png({ compressionLevel: 9, palette: false })
  .toFile("frontend/public/og-image.png");
console.log("frontend/public/og-image.png", W, "x", H);
