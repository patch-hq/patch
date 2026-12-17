// Which chats a bulk target names, and the bound on how many one action may take (spec/04 § Bulk actions).
import { describe, expect, it } from 'vitest';
import { BULK_MAX, resolveTarget } from '../src/chat-bulk.js';
import { queryRig } from './helpers/query-rig.js';
import { chatRow } from './helpers/roster-rows.js';

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    chatRow(`c${String(i).padStart(4, '0')}`, { name: 'tax', lastUpdated: i }),
  );

describe('resolveTarget', () => {
  it('names the chats of a query, less those deselected, across pages', async () => {
    const d = await queryRig(rows(450));
    const target = { query: { section: 'active' as const }, except: ['c0001'], expectedTotal: 450 };
    const resolved = await resolveTarget(d, target);
    expect('ids' in resolved && resolved.ids).toHaveLength(449);
  });

  it('follows the text of a query', async () => {
    const d = await queryRig(rows(3), []);
    const resolved = await resolveTarget(d, {
      query: { section: 'active', text: 'tax' },
      expectedTotal: 3,
    });
    expect(resolved).toEqual({ ids: ['c0002', 'c0001', 'c0000'] });
  });

  it('answers with the current total when it is not the one the user saw', async () => {
    const d = await queryRig(rows(5));
    expect(await resolveTarget(d, { query: { section: 'active' }, expectedTotal: 4 })).toEqual({
      mismatch: { error: 'total_changed', total: 5 },
    });
  });

  it('refuses a query that selects more than a bulk action takes', async () => {
    const d = await queryRig(rows(BULK_MAX + 1));
    expect(
      await resolveTarget(d, { query: { section: 'active' }, expectedTotal: BULK_MAX + 1 }),
    ).toEqual({ tooMany: { error: 'too_many_chats', max: BULK_MAX } });
  });
});
