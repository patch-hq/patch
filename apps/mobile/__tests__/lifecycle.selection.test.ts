// What a lifecycle screen has selected (spec/04 § Bulk actions) and how its rows
// are put under headings: pure, so the ten-thousand case is cheap.
import { describe, it, expect } from 'vitest';
import type { ChatQuery } from '@patch/wire';
import {
  NO_SELECTION,
  SELECT_ALL,
  isSelected,
  selectedCount,
  targetOf,
  toggle,
} from '../src/lib/selection';
import { withHeadings } from '../src/lib/queryHeadings';
import type { QueryRow } from '../src/lib/useChatQuery';

const query: ChatQuery = { section: 'hidden' };

describe('selection', () => {
  it('picked rows count themselves and go by id', () => {
    const sel = toggle(toggle(NO_SELECTION, 'a'), 'b');
    expect(selectedCount(sel, 10_000)).toBe(2);
    expect(isSelected(sel, 'a')).toBe(true);
    expect(isSelected(toggle(sel, 'a'), 'a')).toBe(false);
    expect(targetOf(sel, query, 10_000)).toEqual({ ids: ['a', 'b'] });
  });

  it('all selects the query less what was taken back out, holding only those', () => {
    const sel = toggle(SELECT_ALL, 'x7');
    expect(selectedCount(SELECT_ALL, 10_000)).toBe(10_000);
    expect(selectedCount(sel, 10_000)).toBe(9_999);
    expect(isSelected(sel, 'x7')).toBe(false);
    expect(isSelected(sel, 'x8')).toBe(true);
    expect(targetOf(sel, query, 10_000)).toEqual({
      query,
      except: ['x7'],
      expectedTotal: 10_000,
    });
  });
});

describe('withHeadings', () => {
  const row = (chatId: string, archivedAt: number): QueryRow => ({
    chat: { chatId, name: chatId, folder: '/p', lastUpdated: 0 } as QueryRow['chat'],
    archivedAt,
  });
  const at = (m: number, d: number): number => new Date(2026, m, d).getTime();
  const NOW = new Date(2026, 11, 9).getTime();

  it('puts a heading wherever the sort’s group changes', () => {
    const items = withHeadings(
      [row('a', at(11, 4)), row('b', at(11, 2)), row('c', at(10, 21))],
      'archivedAt',
      NOW,
    );
    expect(items.map((i) => ('head' in i ? i.label : i.row.chat.chatId))).toEqual([
      'December',
      'a',
      'b',
      'November',
      'c',
    ]);
  });

  it('has none for a sort without groups', () => {
    expect(withHeadings([row('a', 1), row('b', 2)], 'messages', NOW)).toHaveLength(2);
  });

  it('groups ten thousand rows in one pass', () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => row(`r${i}`, at(11, 1) - i * 3_600_000));
    const items = withHeadings(rows, 'archivedAt', NOW);
    expect(items.length).toBeGreaterThan(10_000);
    expect(items.length).toBeLessThan(10_100);
  });
});
