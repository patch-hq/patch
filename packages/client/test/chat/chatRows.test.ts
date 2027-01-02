import { goalSetOf } from '../../src/testing/index.js';
import { describe, it, expect } from 'vitest';
import { newRow, mergeRow, mergeSnapshotRow, type RowInput } from '../../src/index.js';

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
      ...newRow('c1', 'h1', '/p'),
      goalSet: goalSetOf('ship'),
      statusItems: ['a'],
      hidden: true,
    };
    const merged = mergeRow(base, {
      goalSet: null,
      statusItems: [],
      hidden: false,
      reminder: undefined,
    });
    expect(merged.goalSet).toBeNull();
    expect(merged.statusItems).toEqual([]);
    expect(merged.hidden).toBe(false);
    expect(merged.reminder).toBeNull();
  });
});

describe('mergeSnapshotRow', () => {
  it('never lets an omitted or null preview clobber a known one', () => {
    const existing = { ...newRow('c1', 'h1', '/p'), preview: 'hello' };
    expect(mergeSnapshotRow(existing, incoming()).preview).toBe('hello');
    expect(mergeSnapshotRow(existing, incoming({ preview: null })).preview).toBe('hello');
  });

  it('keeps the forward-only sort key', () => {
    const existing = { ...newRow('c1', 'h1', '/p'), lastUserActivity: 50 };
    expect(mergeSnapshotRow(existing, incoming()).lastUserActivity).toBe(50);
  });

  it('takes the read mark as the server sent it, even when it falls', () => {
    const existing = { ...newRow('c1', 'h1', '/p'), readSeq: 9 };
    expect(mergeSnapshotRow(existing, incoming({ readSeq: 4 })).readSeq).toBe(4);
    expect(mergeSnapshotRow(undefined, incoming({ readSeq: -1 })).readSeq).toBe(-1);
  });

  it('drops a pending permission a newer snapshot says is no longer waited on, and keeps it otherwise', () => {
    const perm = { requestId: 'r1' } as never;
    const existing = { ...newRow('c1', 'h1', '/p'), lastUpdated: 10, pendingPermissions: [perm] };
    const running = { state: 'running' } as never;
    const waiting = { state: 'waiting_for_user' } as never;
    // Answered while this surface was away: the newer snapshot shows the chat running again.
    expect(
      mergeSnapshotRow(existing, incoming({ lastUpdated: 20, chatStatus: running }))
        .pendingPermissions,
    ).toEqual([]);
    // Still waiting, or a snapshot no newer than what is held: the request stands.
    expect(
      mergeSnapshotRow(existing, incoming({ lastUpdated: 20, chatStatus: waiting }))
        .pendingPermissions,
    ).toEqual([perm]);
    expect(
      mergeSnapshotRow(existing, incoming({ lastUpdated: 5, chatStatus: running }))
        .pendingPermissions,
    ).toEqual([perm]);
  });

  it('takes the cards of a newer snapshot, and never brings back one settled since an older one', () => {
    const card = { id: 'd1', kind: 'todo' as const, title: 'Needs you', createdAt: 1 };
    const row = { ...newRow('c1', 'h1', '/p'), lastUpdated: 10, decisions: [] };
    expect(
      mergeSnapshotRow(row, incoming({ lastUpdated: 11, decisions: [card] })).decisions,
    ).toEqual([card]);
    expect(
      mergeSnapshotRow(row, incoming({ lastUpdated: 9, decisions: [card] })).decisions,
    ).toEqual([]);
  });

  it('builds a new row from defaults', () => {
    const row = mergeSnapshotRow(undefined, incoming());
    expect(row.readSeq).toBeUndefined();
    expect(row.goalSet).toBeNull();
    expect(row.awaitingState).toBeUndefined();
  });
});
