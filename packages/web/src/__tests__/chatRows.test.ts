import { goalSetOf } from './goalFixtures.js';
import { describe, it, expect } from 'vitest';
import { emptyRow, mergeRow, mergeSnapshotRow } from '../stores/chat/rows.js';
import type { RowInput } from '../stores/chat/rows.js';

const incoming = (extra: Record<string, unknown> = {}): RowInput =>
  ({
    chatId: 'c1',
    hostId: 'd1',
    permissionMode: 'auto',
    name: 'chat',
    folder: '/p',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 10,
    hidden: false,
    ...extra,
  }) as RowInput;

describe('mergeRow', () => {
  it('keeps the known value for an omitted field and replaces it for null, [] and false', () => {
    const base = {
      ...emptyRow('c1', '/p'),
      goalSet: goalSetOf('ship'),
      todos: [{ text: 'a', status: 'pending' as const }],
      hidden: true,
    };
    const merged = mergeRow(base, { goalSet: null, todos: [], hidden: false, reminder: undefined });
    expect(merged.goalSet).toBeNull();
    expect(merged.todos).toEqual([]);
    expect(merged.hidden).toBe(false);
    expect(merged.reminder).toBeNull();
  });
});

describe('mergeSnapshotRow', () => {
  it('never lets an omitted or null preview clobber a known one', () => {
    const existing = { ...emptyRow('c1', '/p'), preview: 'hello' };
    expect(mergeSnapshotRow(existing, incoming(), undefined).preview).toBe('hello');
    expect(mergeSnapshotRow(existing, incoming({ preview: null }), undefined).preview).toBe(
      'hello',
    );
  });

  it('keeps the higher read watermark and the forward-only sort key', () => {
    const existing = { ...emptyRow('c1', '/p'), lastReadSeq: 9, lastUserActivity: 50 };
    const merged = mergeSnapshotRow(existing, incoming(), 4);
    expect(merged.lastReadSeq).toBe(9);
    expect(merged.lastUserActivity).toBe(50);
    expect(mergeSnapshotRow(undefined, incoming(), 4).lastReadSeq).toBe(4);
  });

  it('drops a pending permission a newer snapshot says is no longer waited on, and keeps it otherwise', () => {
    const perm = { requestId: 'r1' } as never;
    const existing = { ...emptyRow('c1', '/p'), lastUpdated: 10, pendingPermissions: [perm] };
    const running = { state: 'running' } as never;
    const waiting = { state: 'waiting_for_user' } as never;
    // Answered while this surface was away: the newer snapshot shows the chat running again.
    expect(
      mergeSnapshotRow(existing, incoming({ lastUpdated: 20, chatStatus: running }), undefined)
        .pendingPermissions,
    ).toEqual([]);
    // Still waiting, or a snapshot no newer than what is held: the request stands.
    expect(
      mergeSnapshotRow(existing, incoming({ lastUpdated: 20, chatStatus: waiting }), undefined)
        .pendingPermissions,
    ).toEqual([perm]);
    expect(
      mergeSnapshotRow(existing, incoming({ lastUpdated: 5, chatStatus: running }), undefined)
        .pendingPermissions,
    ).toEqual([perm]);
  });

  it('builds a new row from defaults', () => {
    const row = mergeSnapshotRow(undefined, incoming(), undefined);
    expect(row.lastReadSeq).toBe(-1);
    expect(row.todos).toEqual([]);
    expect(row.awaitingState).toBeUndefined();
  });
});
