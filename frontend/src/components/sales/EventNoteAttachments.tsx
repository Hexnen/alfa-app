/**
 * Miniatury zdjęć i pliki z NOTATEK wydarzenia handlowego — pod wierszem Historii
 * karty szansy. Kompozytor „Co ustaliłeś?” zapisuje pliki jako notatkę wpisu
 * (docs/ZALACZNIKI-NOTATKI-OBIEKT-HANDLOWY.md); notatka szansy nie ma w oknie
 * wydarzenia sekcji „Notatki”, więc bez tego paska jej zdjęć nie byłoby widać.
 *
 * Ładuje się tylko dla wierszy z `notesCount > 0` (rodzic decyduje) — jedno
 * zapytanie na wiersz, odświeżane przy zmianie liczby notatek.
 */
import { useEffect, useState } from "react";
import { AttachmentList } from "@/components/AttachmentList";
import { calendarApi, type CalendarNoteAttachment } from "@/lib/api";

export function EventNoteAttachments({ eventId, notesCount }: { eventId: number; notesCount: number }) {
  const [atts, setAtts] = useState<CalendarNoteAttachment[]>([]);
  useEffect(() => {
    let cancelled = false;
    calendarApi
      .notes(eventId)
      .then((res) => {
        if (!cancelled) setAtts((res.data ?? []).flatMap((n) => n.attachments ?? []));
      })
      .catch(() => {
        if (!cancelled) setAtts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, notesCount]);
  if (atts.length === 0) return null;
  return <AttachmentList attachments={atts} className="pt-1" testid={`lead-event-att-${eventId}`} />;
}
