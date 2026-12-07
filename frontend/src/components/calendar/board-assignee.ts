/**
 * Układ Tablicy „wg technika/handlowca” — klucze kolumn i ich budowa.
 * Osobny plik (nie CalendarBoard.tsx), bo eksporty nie-komponentowe w pliku
 * komponentu psują Vite Fast Refresh (react-refresh/only-export-components).
 */
import { UserRound, UserX } from "lucide-react";
import type { CalendarEvent } from "@/lib/api";
import type { BoardAssignee, BoardColumn } from "@/components/CalendarBoard";

/** Klucz kolumny „Bez technika/handlowca” w układzie wg przypisanych. */
export const BOARD_NO_ASSIGNEE_KEY = "a:none";
/** Klucz kolumny przypisanego (`a:<id>`) — prefiks, żeby nie zderzył się z innymi kluczami. */
export const boardAssigneeKey = (id: number) => `a:${id}`;
/** Odwrotność `boardAssigneeKey`; `null` dla kolumny „Bez …”. */
export const boardAssigneeIdOf = (key: string): number | null => {
  if (!key.startsWith("a:") || key === BOARD_NO_ASSIGNEE_KEY) return null;
  const n = Number(key.slice(2));
  return Number.isFinite(n) ? n : null;
};

const fullName = (a: { firstName: string; lastName: string }) => `${a.firstName} ${a.lastName}`.trim();

/**
 * Kolumny układu wg przypisanych: kolejność malejąco wg liczby wydarzeń w
 * przekazanym (już przefiltrowanym) zbiorze, remis → alfabetycznie (pl).
 * Osoby z `extra` bez wydarzeń idą za nimi (alfabetycznie), „Bez …” na końcu —
 * tylko gdy są takie wydarzenia. Usunięte wydarzenia się nie liczą.
 */
export function buildAssigneeColumns(
  events: CalendarEvent[],
  getAssignees: (ev: CalendarEvent) => BoardAssignee[],
  noneLabel = "Bez technika",
  extra: BoardAssignee[] = []
): BoardColumn[] {
  const people = new Map<number, { who: BoardAssignee; count: number }>();
  let unassigned = 0;
  for (const ev of events) {
    if (ev.deletedAt) continue;
    const list = getAssignees(ev);
    if (list.length === 0) unassigned++;
    for (const a of list) {
      const cur = people.get(a.id);
      if (cur) cur.count++;
      else people.set(a.id, { who: a, count: 1 });
    }
  }
  for (const a of extra) if (!people.has(a.id)) people.set(a.id, { who: a, count: 0 });
  const cols: BoardColumn[] = [...people.values()]
    .sort((x, y) => y.count - x.count || fullName(x.who).localeCompare(fullName(y.who), "pl"))
    .map(({ who }) => ({
      key: boardAssigneeKey(who.id),
      label: fullName(who) || `#${who.id}`,
      headClass: "border bg-background text-foreground",
      accent: "hsl(var(--primary))",
      icon: UserRound,
      hint: who.active === false ? "Nieaktywny — nie ma go już na liście wyboru" : undefined,
    }));
  if (unassigned > 0) {
    cols.push({
      key: BOARD_NO_ASSIGNEE_KEY,
      label: noneLabel,
      headClass: "border border-dashed bg-background text-muted-foreground",
      accent: "hsl(var(--muted-foreground))",
      icon: UserX,
    });
  }
  return cols;
}
