// The Snoozed screen's grouping (spec/15 ## Lifecycle screens): by when each chat
// wakes. The rows arrive in wake order already (the roster's), so each group keeps it.

import { isSnoozeUntilComplete } from '@patch/wire';
import type { ChatRow } from '../stores/types';

const GROUPS = ['Today', 'Tomorrow', 'Later', 'Until done'] as const;

export function groupSnoozed(
  rows: readonly ChatRow[],
  now: number,
): { label: (typeof GROUPS)[number]; rows: ChatRow[] }[] {
  const startOfDay = (offset: number): number => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + offset);
    return d.getTime();
  };
  const tomorrow = startOfDay(1);
  const dayAfter = startOfDay(2);
  const groupOf = (until: number): number =>
    isSnoozeUntilComplete(until) ? 3 : until < tomorrow ? 0 : until < dayAfter ? 1 : 2;
  const groups = GROUPS.map((label) => ({ label, rows: [] as ChatRow[] }));
  for (const row of rows) groups[groupOf(row.snoozedUntil!)]!.rows.push(row);
  return groups.filter((g) => g.rows.length > 0);
}
