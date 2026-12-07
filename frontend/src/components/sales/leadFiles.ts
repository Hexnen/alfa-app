/**
 * Wspólne kawałki plików na karcie szansy (oferty V-Tools, „Ustalenia”) — bez komponentów,
 * żeby pliki z komponentami eksportowały tylko komponenty (react-refresh).
 * Backend: src/routes/lead-attachments.ts; opis: docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md.
 */
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from "react";
import { clipboardFiles } from "@/lib/clipboard";
import { readPhotoMeta } from "@/lib/photo-meta";

/** Metadane zdjęć jak w notatkach (bez nich zrzut nie ma „Wgrany plik · wymiary”). */
export const photoMetaOf = (files: File[]) =>
  Promise.all(files.map((f) => (f.type.startsWith("image/") ? readPhotoMeta(f, "upload") : null)));

/**
 * Ctrl+V z plikami (zrzut ekranu, PDF skopiowany w Eksploratorze) → `onFiles`; sam tekst
 * (także tekst z Worda z „obrazkiem”) wkleja się normalnie — bez `preventDefault`.
 */
export function pasteFilesTo(onFiles: (files: File[]) => void) {
  return (e: ReactClipboardEvent<HTMLElement>) => {
    if (e.defaultPrevented) return;
    const files = clipboardFiles(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    onFiles(files);
  };
}

/** Upuszczenie plików; strefa `AttachmentUploader` sama robi `preventDefault` — wtedy pomijamy (bez dubla). */
export function dropFilesTo(onFiles: (files: File[]) => void) {
  return (e: ReactDragEvent<HTMLElement>) => {
    if (e.defaultPrevented || !e.dataTransfer?.files?.length) return;
    e.preventDefault();
    e.stopPropagation();
    onFiles(Array.from(e.dataTransfer.files));
  };
}

/** `dragover` z plikami musi mieć `preventDefault`, inaczej przeglądarka nie odda `drop`. */
export const isFileDrag = (e: ReactDragEvent<HTMLElement>) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
