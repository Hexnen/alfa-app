/**
 * Test przypisania punktu do województwa (frontend/src/lib/voivodeships.ts → findVoivodeshipIn):
 *   npx tsx scripts/test-voivodeships.ts
 *
 * Bez sieci i bazy: GeoJSON czytany z dysku (frontend/src/data/wojewodztwa.geojson).
 * Zakres: punkty w środku kraju (point-in-polygon), punkty tuż za krawędzią uproszczonego
 * GeoJSON-u (porty, rzeka graniczna — tolerancja VOIVODESHIP_EDGE_TOLERANCE_KM),
 * zagranica i otwarte morze → null. BUGHUNT-2026-11-D (Ustka port, Gubin).
 */
import "./lib/require-copy.js"; // strażnik: tylko kopia bazy, nigdy serwer dev (pierwszy import — przed src/db)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  VOIVODESHIP_EDGE_TOLERANCE_KM,
  findVoivodeshipIn,
  type VoivodeshipCollection,
} from "../frontend/src/lib/voivodeships.js";

let fails = 0;
let passes = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) {
    passes++;
    console.log(`  OK   ${name}`);
  } else {
    fails++;
    console.log(`  FAIL ${name}`, extra ?? "");
  }
}

const geo = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../frontend/src/data/wojewodztwa.geojson", import.meta.url)),
    "utf8"
  )
) as VoivodeshipCollection;

function expect(name: string, lat: number, lng: number, want: string | null) {
  const got = findVoivodeshipIn(geo, lat, lng);
  check(`${name} (${lat}, ${lng}) → ${want ?? "null"}`, got === want, `dostałem: ${got}`);
}

console.log("Środek kraju (bez zmian):");
expect("Warszawa", 52.2297, 21.0122, "mazowieckie");
expect("Kielce", 50.8661, 20.6286, "świętokrzyskie");
expect("Kraków", 50.0647, 19.945, "małopolskie");
expect("Łódź", 51.7592, 19.456, "łódzkie");
expect("Poznań", 52.4064, 16.9252, "wielkopolskie");
expect("Lublin", 51.2465, 22.5684, "lubelskie");
expect("Wrocław", 51.1079, 17.0385, "dolnośląskie");
expect("Bydgoszcz", 53.1235, 18.0084, "kujawsko-pomorskie");

console.log("Wybrzeże i granica (tolerancja krawędzi):");
expect("Ustka port", 54.5911, 16.854, "pomorskie");
expect("Gubin nad Nysą", 51.95, 14.72, "lubuskie");
expect("Świnoujście", 53.9105, 14.2475, "zachodniopomorskie");
expect("Świnoujście falochron", 53.9255, 14.2735, "zachodniopomorskie");
expect("Hel cypel", 54.6, 18.8105, "pomorskie");
expect("Hel port", 54.6083, 18.8017, "pomorskie");
expect("Gdynia port", 54.5335, 18.5615, "pomorskie");
expect("Sopot molo", 54.4475, 18.5755, "pomorskie");
expect("Zakopane", 49.2992, 19.9496, "małopolskie");
expect("Łysa Polana (granica SK)", 49.2655, 20.1155, "małopolskie");

console.log("Zagranica i otwarte morze → null:");
expect("Berlin", 52.52, 13.405, null);
expect("Kaliningrad", 54.7104, 20.4522, null);
expect("Bałtyk ~30 km od Łeby", 55.05, 17.55, null);
expect("Bałtyk ~10 km od Ustki", 54.68, 16.854, null);
expect("Praga",50.0755, 14.4378, null);
expect("Wilno", 54.6872, 25.2797, null);

console.log("Granica tolerancji:");
check("stała = 5 km", VOIVODESHIP_EDGE_TOLERANCE_KM === 5);
check("NaN → null", findVoivodeshipIn(geo, Number.NaN, 20) === null);

console.log(`\n${passes} OK, ${fails} FAIL`);
if (fails) process.exit(1);
