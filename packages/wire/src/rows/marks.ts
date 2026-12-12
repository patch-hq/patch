import type { Entry } from './entry.js';
import type { Row, SnoozeRow, TurnEndRow } from './types.js';
import { upperBound } from './work.js';

/** Whether a row drawn again is the row already drawn, so its object can stay. */
export function sameRow(a: Row<Entry>, b: Row<Entry>): boolean {
  if (a.kind !== b.kind || a.key !== b.key || a.attempt !== b.attempt) return false;
  switch (a.kind) {
    case 'entry': {
      const o = b as typeof a;
      return (
        a.entry === o.entry &&
        a.handoff === o.handoff &&
        (a.notes?.length ?? 0) === (o.notes?.length ?? 0) &&
        (a.notes ?? []).every((n, i) => n === o.notes![i])
      );
    }
    case 'lines': {
      const o = b as typeof a;
      return a.entries.length === o.entries.length && a.entries.every((e, i) => e === o.entries[i]);
    }
    case 'tool':
      return a.call === (b as typeof a).call && a.result === (b as typeof a).result;
    case 'sentTo': {
      const o = b as typeof a;
      return (
        a.call === o.call &&
        a.result === o.result &&
        a.targets.length === o.targets.length &&
        a.targets.every(
          (t, i) => t.chatId === o.targets[i]!.chatId && t.failed === o.targets[i]!.failed,
        )
      );
    }
    case 'toolRun': {
      const o = b as typeof a;
      return (
        a.calls.length === o.calls.length &&
        a.calls.every((c, i) => c.call === o.calls[i]!.call && c.result === o.calls[i]!.result)
      );
    }
    default:
      return false;
  }
}

/**
 * Put each snooze's divider before the first row after the log position the
 * snooze began at, and each turn-end line after the row holding the entry the
 * turn ended on (`after`, a rank); one with no place closes the transcript.
 */
export function insertMarks<E extends Entry>(
  rows: readonly Row<E>[],
  snoozes: readonly SnoozeRow[],
  ends: readonly { row: TurnEndRow; after: number | undefined }[],
): Row<E>[] {
  const before = new Map<number, Row<E>[]>();
  const put = (at: number, row: Row<E>): void => {
    before.set(at, [...(before.get(at) ?? []), row]);
  };
  for (const { row, after } of ends) if (after !== undefined) put(upperBound(rows, after), row);
  for (const divider of snoozes) put(upperBound(rows, divider.rank), divider);
  const out: Row<E>[] = [];
  rows.forEach((row, i) => out.push(...(before.get(i) ?? []), row));
  out.push(...(before.get(rows.length) ?? []));
  for (const { row, after } of ends) if (after === undefined) out.push(row);
  return out;
}
