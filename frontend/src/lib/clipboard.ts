// Schowek (Ctrl+V): wspólne helpery do wklejania zrzutów ekranu i plików.
// Przeniesione z components/manuals/manualSections.ts (który re-eksportuje).

const two = (n: number) => String(n).padStart(2, "0");

/** `wklejony-2026-09-09-154233.png` — nazwa czytelna na liście plików. */
export function pastedName(mime: string, index: number): string {
  const d = new Date();
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(
    d.getMinutes()
  )}${two(d.getSeconds())}`;
  const ext = /jpe?g/.test(mime) ? "jpg" : /webp/.test(mime) ? "webp" : /gif/.test(mime) ? "gif" : "png";
  return `wklejony-${stamp}${index > 0 ? `-${index + 1}` : ""}.${ext}`;
}

/**
 * Obrazki ze schowka (Ctrl+V) przemianowane na `wklejony-…`. Zrzut ekranu trafia
 * do schowka bez nazwy pliku („image.png”), więc nazwę nadajemy sami — inaczej
 * kilka wklejeń dawałoby kilka plików o tej samej nazwie.
 */
export function clipboardImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  const raw: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const f = item.getAsFile();
    if (f) raw.push(f);
  }
  // Firefox bywa szczodrzejszy w `files` niż w `items` — bierzemy to, co jest.
  if (raw.length === 0) {
    for (const f of Array.from(data.files ?? [])) if (f.type.startsWith("image/")) raw.push(f);
  }
  return raw.map((f, i) => new File([f], pastedName(f.type, i), { type: f.type || "image/png" }));
}

function hasPlainText(data: DataTransfer): boolean {
  try {
    return data.getData("text/plain").trim().length > 0;
  } catch {
    return false;
  }
}

/** Nazwa nadawana przez przeglądarkę zrzutowi bez pliku („image.png”, pusta). */
const GENERIC_PASTE_NAME = /^(image|obraz|clipboard)?\.?(png|jpe?g|gif|webp|bmp|tiff?)?$/i;

/**
 * Wszystkie pliki ze schowka (Ctrl+V): zrzuty ekranu ORAZ pliki skopiowane
 * w eksploratorze (Chrome/Edge na Windows i Firefox oddają je w `files`).
 * Obrazki bez prawdziwej nazwy („image.png”) dostają `wklejony-…`, pliki
 * z nazwą zachowują ją — „Protokół.pdf” ma zostać „Protokół.pdf”.
 * Pusta tablica = w schowku jest sam tekst; wtedy NIE woła się `preventDefault`.
 */
export function clipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const raw: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue;
    const f = item.getAsFile();
    if (f) raw.push(f);
  }
  if (raw.length === 0) raw.push(...Array.from(data.files ?? []));
  // Word/Excel/Outlook kopiują zaznaczony TEKST razem z jego „zdjęciem” (image/png).
  // Gdy schowek niesie zwykły tekst, a pliki to same obrazki — to wklejanie tekstu,
  // nie zrzutu: oddajemy [] i przeglądarka wkleja tekst jak zawsze.
  if (raw.length > 0 && raw.every((f) => f.type.startsWith("image/")) && hasPlainText(data)) return [];
  let imageIndex = 0;
  return raw.map((f) => {
    const isImage = f.type.startsWith("image/");
    if (!isImage || !GENERIC_PASTE_NAME.test(f.name.trim())) return f;
    return new File([f], pastedName(f.type, imageIndex++), { type: f.type || "image/png", lastModified: f.lastModified });
  });
}
