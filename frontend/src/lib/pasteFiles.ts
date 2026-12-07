import type { ClipboardEvent } from "react";
import { clipboardImages } from "@/lib/clipboard";

/**
 * Obrazki z Ctrl+V na kontenerze (zwykle cały dialog). Zwraca [] i NIE blokuje
 * zdarzenia, gdy w schowku jest sam tekst — wklejanie do pól działa jak dotąd.
 * Gdy coś głębiej (np. strefa uploadera) już obsłużyło wklejenie
 * (`defaultPrevented`), też zwraca [] — bez dublowania plików.
 */
export function takePastedImages(e: ClipboardEvent<HTMLElement>): File[] {
  if (e.defaultPrevented) return [];
  const images = clipboardImages(e.clipboardData);
  if (images.length > 0) e.preventDefault();
  return images;
}
