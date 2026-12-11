import { describe, it, expect } from 'vitest';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';
import { groupSnoozed } from '../src/lib/snoozedGroups';
import type { ChatRow } from '../src/stores/types';

// Wednesday 25 Aug 2026, 10:00 UTC (the suite runs in UTC).
const NOW = new Date('2026-08-25T10:00:00Z').getTime();
const at = (iso: string): number => new Date(iso).getTime();
const chat = (chatId: string, snoozedUntil: number): ChatRow =>
  ({ chatId, snoozedUntil }) as ChatRow;
const shape = (rows: ChatRow[]): [string, string[]][] =>
  groupSnoozed(rows, NOW).map((g) => [g.label, g.rows.map((r) => r.chatId)]);

describe('groupSnoozed', () => {
  it('splits by the day each chat wakes: Today, Tomorrow, Later, Until done', () => {
    expect(
      shape([
        chat('a', at('2026-08-25T10:00:01Z')),
        chat('b', at('2026-08-25T23:59:59Z')),
        chat('c', at('2026-08-26T00:00:00Z')),
        chat('d', at('2026-08-26T23:59:59Z')),
        chat('e', at('2026-08-27T00:00:00Z')),
        chat('f', SNOOZE_UNTIL_COMPLETE),
      ]),
    ).toEqual([
      ['Today', ['a', 'b']],
      ['Tomorrow', ['c', 'd']],
      ['Later', ['e']],
      ['Until done', ['f']],
    ]);
  });

  it('drops a group with nothing in it, and keeps the order it was given', () => {
    expect(
      shape([chat('z', at('2026-09-30T08:00:00Z')), chat('y', at('2026-10-30T08:00:00Z'))]),
    ).toEqual([['Later', ['z', 'y']]]);
    expect(shape([])).toEqual([]);
  });

  it('counts a wake time already past as today', () => {
    expect(shape([chat('p', at('2026-08-25T09:00:00Z'))])).toEqual([['Today', ['p']]]);
  });
});
