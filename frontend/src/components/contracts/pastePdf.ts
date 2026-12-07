import type { ClipboardEvent } from "react";
import { clipboardFiles } from "@/lib/clipboard";

/** Ten sam test „to PDF”, co przy wyborze pliku z dysku (rozszerzenie albo MIME). */
export const isPdfFile = (file: File): boolean =>
  /\.pdf$/i.test(file.name) || file.type === "application/pdf";

/**
 * Wynik Ctrl+V w miejscu, które przyjmuje wyłącznie PDF (umowy):
 * - `null` — w schowku sam tekst (albo zdarzenie obsłużył ktoś głębiej); NIE
 *   blokujemy go, więc wklejanie do pól tekstowych działa jak dotąd,
 * - `{ file }` — pierwszy PDF ze schowka (np. skopiowany w Eksploratorze);
 *   rozmiar i pustość sprawdza wołający tą samą funkcją co przy wyborze pliku,
 * - `{ error }` — w schowku są pliki, ale żaden nie jest PDF-em (np. zrzut ekranu).
 * W dwóch ostatnich przypadkach woła `preventDefault`.
 */
export function takePastedPdf(e: ClipboardEvent<HTMLElement>): { file: File } | { error: string } | null {
  if (e.defaultPrevented) return null;
  const files = clipboardFiles(e.clipboardData);
  if (files.length === 0) return null;
  e.preventDefault();
  const pdf = files.find(isPdfFile);
  if (pdf) return { file: pdf };
  if (files.every((f) => f.type.startsWith("image/"))) {
    return {
      error:
        "Wklejono obrazek — tutaj przyjmujemy tylko PDF. Skopiuj plik PDF (np. w Eksploratorze) i wklej go albo wybierz z dysku.",
    };
  }
  return { error: `Plik ${files[0].name} nie jest PDF-em — umowę wgraj jako PDF.` };
}
