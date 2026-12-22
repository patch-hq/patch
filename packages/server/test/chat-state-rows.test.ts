// Group 8 fix (DX-M1): ChatState must gate `chat.state` on a prior
// `chat.spawned` for the same chatId. Without the gate, a host-side
// rejected pin/archive could synthesise a phantom row in `GET /api/chats`.
//
// Also: pinned-by-pinnedAt sort order (group 8 task 4).

import { stateRig, type StateRig } from './helpers/chat-state-rig.js';
import { describe, it, expect } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { hostSnapshot, turnEnded, turnStarted } from './support/turn-facts.js';

describe('ChatState phantom-row gating', () => {
  it('chat.state for an unspawned chat is a no-op', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'ghost',
      activity: 'idle',
      lastUpdated: 1,
      pinned: true,
      status: 'archived',
      folder: '/x',
    });
    expect(reg.get('ghost')).toBeUndefined();
    expect(await reg.list({ section: 'all' })).toHaveLength(0);
  });

  it('an ARCHIVED special thread (the Manager) still appears in the default/active list', async () => {
    // The Manager is a pinned sidebar surface — it must stay
    // visible even after auto-archiving, so the rows never go dead.
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'thread_manager',
      folder: '/x',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'thread_manager',
      activity: 'idle',
      lastUpdated: 1,
      status: 'archived',
      folder: '/x',
    });
    // Default (active-only) list: a normal archived chat would be excluded, but
    // the special thread is included.
    expect((await reg.list()).some((c) => c.chatId === 'thread_manager')).toBe(true);
    // Archived-only view does NOT list it — it is the Manager's own slot, not the archive.
    expect(
      (await reg.list({ section: 'archived' })).some((c) => c.chatId === 'thread_manager'),
    ).toBe(false);
  });

  it('mirrors pendingWake from chat.state, and lets it clear (patch/todo.md — wake bar)', async () => {
    // spec/02 § Self-wake: the pending wake rides on chat.state so a surface can
    // render the countdown bar on REST cold-start too. It CAN clear (the wake
    // fires or is cancelled), so `null` is meaningful — but an OMITTED field
    // (a back-compat payload) must not wipe a known wake.
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'wakey', folder: '/x' });
    expect(reg.get('wakey')?.pendingWake).toBeNull();

    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'wakey',
      activity: 'idle',
      lastUpdated: 1,
      folder: '/x',
      pendingWake: { message: 'check the bus', fireAt: 1_700_000_000_000 },
    });
    expect(reg.get('wakey')?.pendingWake).toEqual({
      message: 'check the bus',
      fireAt: 1_700_000_000_000,
    });

    // Omitted field ⇒ unchanged.
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'wakey',
      activity: 'running',
      lastUpdated: 2,
      folder: '/x',
    });
    expect(reg.get('wakey')?.pendingWake?.message).toBe('check the bus');

    // Explicit null ⇒ cleared (fired or cancelled).
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'wakey',
      activity: 'idle',
      lastUpdated: 3,
      folder: '/x',
      pendingWake: null,
    });
    expect(reg.get('wakey')?.pendingWake).toBeNull();
  });

  it('chat.state after chat.spawned is registered', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'real', folder: '/x' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'real',
      activity: 'idle',
      lastUpdated: 1,
      pinned: true,
      status: 'active',
      folder: '/x',
    });
    expect(reg.get('real')?.pinned).toBe(true);
  });

  it('chat.error with folder_not_found removes the chatId', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'doomed', folder: '/x' });
    await reg.observe({
      type: 'chat.error',
      chatId: 'doomed',
      error: { code: 'folder_not_found', message: 'no such folder' },
      seq: 0,
    });
    expect(reg.get('doomed')).toBeUndefined();
    // And subsequent stray chat.state must not bring it back.
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'doomed',
      activity: 'idle',
      lastUpdated: 1,
    });
    expect(reg.get('doomed')).toBeUndefined();
  });

  it('chat.error with sdk_error keeps the row (chat exists but in errored state)', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'live', folder: '/x' });
    await reg.observe({
      type: 'chat.error',
      chatId: 'live',
      error: { code: 'sdk_error', message: 'boom' },
      seq: 0,
    });
    expect(reg.get('live')).toBeDefined();
  });
});

describe('ChatState pinnedAt-aware ordering', () => {
  it('pinned chats sort by pinnedAt desc (most-recent-pinned first)', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'older-pin', folder: '/a' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'older-pin',
      activity: 'idle',
      lastUpdated: 1000,
      pinned: true,
      pinnedAt: 100,
      status: 'active',
    });
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'newer-pin', folder: '/b' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'newer-pin',
      activity: 'idle',
      lastUpdated: 500,
      pinned: true,
      pinnedAt: 200,
      status: 'active',
    });
    const ordered = (await reg.list()).map((c) => c.chatId);
    expect(ordered).toEqual(['newer-pin', 'older-pin']);
  });

  it('unpinning clears pinnedAt: an explicit null is not "unchanged"', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/a' });
    const state = {
      type: 'chat.state' as const,
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c1',
      activity: 'idle' as const,
      lastUpdated: 1000,
      status: 'active' as const,
    };
    await reg.observe({ ...state, pinned: true, pinnedAt: 1000 });
    await reg.observe({ ...state, pinned: false, pinnedAt: null });
    expect(reg.get('c1')).toMatchObject({ pinned: false, pinnedAt: null });
  });

  it('non-pinned with newer activity sorts AFTER pinned chats', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'pinned-old-active',
      folder: '/a',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'pinned-old-active',
      activity: 'idle',
      lastUpdated: 100,
      pinned: true,
      pinnedAt: 50,
      status: 'active',
    });
    await reg.observe({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'fresh-unpinned',
      folder: '/b',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'fresh-unpinned',
      activity: 'idle',
      lastUpdated: 9999,
      pinned: false,
      status: 'active',
    });
    const ordered = (await reg.list()).map((c) => c.chatId);
    expect(ordered).toEqual(['pinned-old-active', 'fresh-unpinned']);
  });
});

describe('ChatState soft-delete (E5)', () => {
  async function spawnActive(reg: StateRig, chatId: string): Promise<void> {
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/x' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId,
      activity: 'idle',
      lastUpdated: 1,
      pinned: false,
      status: 'active',
    });
  }

  it('setDeleted flips status to deleted → out of active/archived, into deleted-only; restore reverses it', async () => {
    const reg = await stateRig();
    await spawnActive(reg, 'c1');
    await reg.state.changeByPerson('c1', {
      type: 'chat.delete_request',
      chatId: 'c1',
      deleted: true,
    });
    expect((await reg.list()).some((c) => c.chatId === 'c1')).toBe(false);
    expect(
      (await reg.list({ section: ['active', 'archived'] })).some((c) => c.chatId === 'c1'),
    ).toBe(false);
    expect((await reg.list({ section: 'archived' })).some((c) => c.chatId === 'c1')).toBe(false);
    expect((await reg.list({ section: 'deleted' })).map((c) => c.chatId)).toEqual(['c1']);
    await reg.state.changeByPerson('c1', {
      type: 'chat.delete_request',
      chatId: 'c1',
      deleted: false,
    });
    expect((await reg.list()).some((c) => c.chatId === 'c1')).toBe(true);
    expect((await reg.list({ section: 'deleted' })).length).toBe(0);
  });

  it('setDeleted on an unknown chat is a no-op', async () => {
    const reg = await stateRig();
    await expect(
      reg.state.changeByPerson('nope', {
        type: 'chat.delete_request',
        chatId: 'nope',
        deleted: true,
      }),
    ).resolves.toBeNull();
    expect(reg.get('nope')).toBeUndefined();
  });

  it('a soft-deleted chat also drops out via the host chat.state echo', async () => {
    const reg = await stateRig();
    await spawnActive(reg, 'c2');
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c2',
      activity: 'idle',
      lastUpdated: 5,
      status: 'deleted',
    });
    expect((await reg.list()).some((c) => c.chatId === 'c2')).toBe(false);
    expect((await reg.list({ section: 'deleted' })).map((c) => c.chatId)).toEqual(['c2']);
  });

  it('reserved special threads never appear in the deleted-only view', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'thread_manager',
      folder: '/x',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'thread_manager',
      activity: 'idle',
      lastUpdated: 1,
      status: 'active',
    });
    expect(
      (await reg.list({ section: 'deleted' })).some((c) => c.chatId === 'thread_manager'),
    ).toBe(false);
  });
});

describe('ChatState seed', () => {
  it('seed() admits chats so subsequent chat.state events are accepted', async () => {
    const reg = await stateRig();
    await reg.seed([
      {
        chatId: 'seeded',
        name: null,
        folder: '/x',
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 0,
      } as never,
    ]);
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'seeded',
      lastUpdated: 5,
    });
    await reg.observe(turnStarted('seeded'));
    expect(reg.get('seeded')?.lastUpdated).toBe(5);
    expect(reg.get('seeded')?.chatStatus?.state).toBe('running');
  });
});

describe('ChatState lastUserActivity mirroring (spec/14 § Sidebar ordering)', () => {
  it('mirrors lastUserActivity from chat.state', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/x' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 500,
      lastUserActivity: 100,
      folder: '/x',
    });
    expect(reg.get('c1')?.lastUserActivity).toBe(100);

    // An agent reply bumps lastUpdated without the user sending anything —
    // lastUserActivity rides along unchanged on the host's own frame.
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 9999,
      lastUserActivity: 100,
      folder: '/x',
    });
    expect(reg.get('c1')?.lastUpdated).toBe(9999);
    expect(reg.get('c1')?.lastUserActivity).toBe(100);
  });

  it('falls back to lastUpdated when a host predating the field omits it', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'old-daemon', folder: '/x' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'old-daemon',
      activity: 'idle',
      lastUpdated: 42,
      folder: '/x',
    });
    expect(reg.get('old-daemon')?.lastUserActivity).toBe(42);
  });

  it('preserves the last known lastUserActivity across a chat.state that omits the field', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c2', folder: '/x' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c2',
      activity: 'idle',
      lastUpdated: 100,
      lastUserActivity: 100,
      folder: '/x',
    });
    // A later frame from a host that forgot to carry the field (or an
    // in-between upgrade) must not blank it back to lastUpdated.
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c2',
      activity: 'idle',
      lastUpdated: 777,
      folder: '/x',
    });
    expect(reg.get('c2')?.lastUpdated).toBe(777);
    expect(reg.get('c2')?.lastUserActivity).toBe(100);
  });
});

describe('ChatState chat.stopped handling', () => {
  it('chat.stopped for an unspawned chat is a no-op (warns, does not throw)', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.stopped', chatId: 'ghost', reason: 'user_stop' });
    expect(reg.get('ghost')).toBeUndefined();
    expect(await reg.list({ section: 'all' })).toHaveLength(0);
  });

  it('chat.stopped for a spawned chat is a no-op (host follows with chat.state)', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'live', folder: '/x' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'live',
      lastUpdated: 1,
      status: 'active',
    });
    await reg.observe(turnStarted('live'));
    await reg.observe({ type: 'chat.stopped', chatId: 'live', reason: 'user_stop' });
    // No-op: the row is unchanged (host separately emits chat.state).
    expect(reg.get('live')?.chatStatus?.state).toBe('running');
  });
});

describe('ChatState midTurnChatIds', () => {
  it('returns only chats on that host with a turn in flight or a question open', async () => {
    const reg = await stateRig();
    for (const chatId of ['idle-one', 'running-one', 'asking-one']) {
      await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/a' });
    }
    await reg.observe({ type: 'chat.spawned', hostId: 'd2', chatId: 'elsewhere', folder: '/a' });
    await reg.observe(turnStarted('running-one'));
    await reg.observe(turnStarted('elsewhere'));
    await reg.observe(
      hostSnapshot('asking-one', { requests: [{ id: 'r1', question: true }] }, 'd1'),
    );
    expect(reg.state.midTurnChatIds('d1').sort()).toEqual(['asking-one', 'running-one']);
  });
});

describe('ChatState list() sort-comparator edge cases', () => {
  async function seedChat(
    reg: StateRig,
    chatId: string,
    opts: { pinned: boolean; pinnedAt: number | null; lastUpdated: number },
  ): Promise<void> {
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/x' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId,
      activity: 'idle',
      status: 'active',
      pinned: opts.pinned,
      pinnedAt: opts.pinnedAt,
      lastUpdated: opts.lastUpdated,
    });
  }

  it('two unpinned chats sort by lastUpdated desc', async () => {
    const reg = await stateRig();
    await seedChat(reg, 'older', { pinned: false, pinnedAt: null, lastUpdated: 100 });
    await seedChat(reg, 'newer', { pinned: false, pinnedAt: null, lastUpdated: 200 });
    expect((await reg.list()).map((c) => c.chatId)).toEqual(['newer', 'older']);
  });

  // Array.prototype.sort's comparator argument order (which item lands in
  // `a` vs `b`) is engine-internal — exercise BOTH insertion orders so both
  // arms of `a.pinned !== b.pinned ? a.pinned ? -1 : 1` get hit regardless.
  it('pinned sorts before unpinned (insertion order: pinned, unpinned)', async () => {
    const reg = await stateRig();
    await seedChat(reg, 'p', { pinned: true, pinnedAt: 1, lastUpdated: 1 });
    await seedChat(reg, 'u', { pinned: false, pinnedAt: null, lastUpdated: 2 });
    expect((await reg.list()).map((c) => c.chatId)).toEqual(['p', 'u']);
  });

  it('pinned sorts before unpinned (insertion order: unpinned, pinned)', async () => {
    const reg = await stateRig();
    await seedChat(reg, 'u', { pinned: false, pinnedAt: null, lastUpdated: 2 });
    await seedChat(reg, 'p', { pinned: true, pinnedAt: 1, lastUpdated: 1 });
    expect((await reg.list()).map((c) => c.chatId)).toEqual(['p', 'u']);
  });

  it('two pinned chats both with pinnedAt=null fall back to lastUpdated desc', async () => {
    const reg = await stateRig();
    await seedChat(reg, 'pinned-older', { pinned: true, pinnedAt: null, lastUpdated: 100 });
    await seedChat(reg, 'pinned-newer', { pinned: true, pinnedAt: null, lastUpdated: 200 });
    expect((await reg.list()).map((c) => c.chatId)).toEqual(['pinned-newer', 'pinned-older']);
  });

  // Same engine-ordering concern for the ap===null / bp===null legs.
  it('null-pinnedAt sorts after real pinnedAt (insertion order: null, real)', async () => {
    const reg = await stateRig();
    await seedChat(reg, 'null-pin', { pinned: true, pinnedAt: null, lastUpdated: 999 });
    await seedChat(reg, 'real-pin', { pinned: true, pinnedAt: 50, lastUpdated: 1 });
    expect((await reg.list()).map((c) => c.chatId)).toEqual(['real-pin', 'null-pin']);
  });

  it('null-pinnedAt sorts after real pinnedAt (insertion order: real, null)', async () => {
    const reg = await stateRig();
    await seedChat(reg, 'real-pin', { pinned: true, pinnedAt: 50, lastUpdated: 1 });
    await seedChat(reg, 'null-pin', { pinned: true, pinnedAt: null, lastUpdated: 999 });
    expect((await reg.list()).map((c) => c.chatId)).toEqual(['real-pin', 'null-pin']);
  });

  it('two pinned chats with equal pinnedAt fall back to lastUpdated desc', async () => {
    const reg = await stateRig();
    await seedChat(reg, 'equal-older', { pinned: true, pinnedAt: 50, lastUpdated: 100 });
    await seedChat(reg, 'equal-newer', { pinned: true, pinnedAt: 50, lastUpdated: 200 });
    expect((await reg.list()).map((c) => c.chatId)).toEqual(['equal-newer', 'equal-older']);
  });
});

describe('ChatState list() filter options on ordinary (non-special) chats', () => {
  async function seedPlain(
    reg: StateRig,
    chatId: string,
    status: 'active' | 'archived' | 'errored',
  ): Promise<void> {
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/x' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId,
      activity: 'idle',
      status,
      lastUpdated: 1,
    });
  }

  it('archivedOnly=true returns only archived ordinary chats', async () => {
    const reg = await stateRig();
    await seedPlain(reg, 'active-1', 'active');
    await seedPlain(reg, 'archived-1', 'archived');
    expect((await reg.list({ section: 'archived' })).map((c) => c.chatId)).toEqual(['archived-1']);
  });

  it('includeArchived=true returns both active and archived ordinary chats', async () => {
    const reg = await stateRig();
    await seedPlain(reg, 'active-1', 'active');
    await seedPlain(reg, 'archived-1', 'archived');
    const ids = (await reg.list({ section: ['active', 'archived'] })).map((c) => c.chatId).sort();
    expect(ids).toEqual(['active-1', 'archived-1']);
  });

  it('default list() excludes archived ordinary chats', async () => {
    const reg = await stateRig();
    await seedPlain(reg, 'active-1', 'active');
    await seedPlain(reg, 'archived-1', 'archived');
    expect((await reg.list()).map((c) => c.chatId)).toEqual(['active-1']);
  });
});

describe('ChatState chat.state omitted fields fall back to the existing mirrored value', () => {
  it('folder/status/pinned are preserved when a later chat.state omits them', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/original' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 1,
      status: 'archived',
      folder: '/original',
      pinned: true,
    });
    // Second update omits folder/status/pinned entirely — must fall back to
    // the existing mirrored values, not clear them.
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      lastUpdated: 2,
    });
    const c = reg.get('c1');
    expect(c?.folder).toBe('/original');
    expect(c?.status).toBe('archived');
    expect(c?.pinned).toBe(true);
    expect(c?.lastUpdated).toBe(2);
  });
});

describe('ChatState chat.spawned is idempotent', () => {
  it('a second chat.spawned for an already-known chatId is a no-op', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/a' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      lastUpdated: 5,
      status: 'active',
    });
    await reg.observe(turnStarted('c1'));
    // Re-spawning must not reset the row back to its initial idle/zero state.
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/a' });
    const c = reg.get('c1');
    expect(c?.chatStatus?.state).toBe('running');
    expect(c?.lastUpdated).toBe(5);
  });
});

// spec/08 § Action, spec/14 § Sidebar — the Automations group. A chat's
// jobId comes from the injected `jobChatLinks` lookup (server-owned, keyed
// at dispatch time — see `jobs/chat-links.ts`), NOT from the wire event,
// since an old host never sends one.
describe('ChatState job-chat links (Automations group)', () => {
  function fakeLinks(map: Record<string, string>): { get: (chatId: string) => string | null } {
    return { get: (chatId) => map[chatId] ?? null };
  }

  it('chat.spawned tags jobId from the injected jobChatLinks lookup', async () => {
    const reg = await stateRig({ jobChatLinks: fakeLinks({ auto1: 'j_1' }) });
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'auto1', folder: '/a' });
    expect(reg.get('auto1')?.jobId).toBe('j_1');
  });

  it('a chat with no link gets jobId: null', async () => {
    const reg = await stateRig({ jobChatLinks: fakeLinks({}) });
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'plain', folder: '/a' });
    expect(reg.get('plain')?.jobId).toBeNull();
  });

  it('jobId is preserved across chat.state updates', async () => {
    const reg = await stateRig({ jobChatLinks: fakeLinks({ auto1: 'j_1' }) });
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'auto1', folder: '/a' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'auto1',
      activity: 'idle',
      lastUpdated: 1,
      status: 'archived',
      folder: '/a',
    });
    expect(reg.get('auto1')?.jobId).toBe('j_1');
  });

  it('list({ automationsOnly: true }) returns only job-spawned chats, active or archived, never deleted', async () => {
    const reg = await stateRig({ jobChatLinks: fakeLinks({ a1: 'j_1', a2: 'j_2', a3: 'j_3' }) });
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'a1', folder: '/a' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'a1',
      activity: 'idle',
      lastUpdated: 3,
      status: 'archived',
      folder: '/a',
    });
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'a2', folder: '/a' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'a2',
      activity: 'idle',
      lastUpdated: 2,
      status: 'active',
      folder: '/a',
    });
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'a3', folder: '/a' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'a3',
      activity: 'idle',
      lastUpdated: 1,
      status: 'deleted',
      folder: '/a',
    });
    // A regular (non-job) chat must never appear.
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'plain', folder: '/a' });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'plain',
      activity: 'idle',
      lastUpdated: 4,
      status: 'active',
      folder: '/a',
    });
    const rows = await reg.list({ section: 'automations' });
    expect(rows.map((c) => c.chatId)).toEqual(['a1', 'a2']);
  });

  it('a special thread never appears under automationsOnly', async () => {
    const reg = await stateRig({ jobChatLinks: fakeLinks({ thread_manager: 'j_1' }) });
    await reg.observe({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'thread_manager',
      folder: '/x',
    });
    expect(
      (await reg.list({ section: 'automations' })).some((c) => c.chatId === 'thread_manager'),
    ).toBe(false);
  });
});

// patch/todo.md — "show which model is in use on the top bar". The host
// resolves the model at spawn time and puts it on `chat.spawned`; a later
// mid-chat change arrives on `chat.state` (spec/04 § Model). The registry
// carries both through, never re-deriving either.
describe('ChatState model (top bar)', () => {
  it('chat.spawned sets model from the event', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'c1',
      folder: '/a',
      model: 'claude-x',
    });
    expect(reg.get('c1')?.model).toBe('claude-x');
  });

  it('chat.spawned with no model on the event gets model: null (old host / no catalogue)', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/a' });
    expect(reg.get('c1')?.model).toBeNull();
  });

  it('model is preserved across a chat.state that carries none (an old host sends no model)', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'c1',
      folder: '/a',
      model: 'claude-x',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 1,
      status: 'archived',
      folder: '/a',
    });
    expect(reg.get('c1')?.model).toBe('claude-x');
  });

  it('a chat.state carrying a model updates it — that is how a mid-chat switch travels', async () => {
    // spec/04 § Model. The registry backs the REST reads, so a surface that
    // cold-starts after a switch has to see the model the chat is now on, not
    // the one it spawned with.
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'c1',
      folder: '/a',
      model: 'claude-x',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 2,
      folder: '/a',
      model: 'claude-y',
    });
    expect(reg.get('c1')?.model).toBe('claude-y');
  });
});

// spec/02 § Background task completions + spec/14 § Status badges. The host
// spec/04 § Effort. Mirrors the model describe block above: `chat.spawned`
// never carries an effort (a chat starts with none), and `chat.state` is how
// a later change (or the Codex-backend "not applicable" case) travels.
describe('ChatState effort', () => {
  it('chat.spawned always starts a chat with effort: null', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      daemonId: 'd1',
      chatId: 'c1',
      folder: '/a',
      model: 'claude-x',
    });
    expect(reg.get('c1')?.effort).toBeNull();
  });

  it('effort is preserved across a chat.state that carries none (an old daemon sends no effort)', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      daemonId: 'd1',
      chatId: 'c1',
      folder: '/a',
      model: 'claude-x',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 1,
      status: 'archived',
      folder: '/a',
      effort: 'high',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 2,
      folder: '/a',
    });
    expect(reg.get('c1')?.effort).toBe('high');
  });

  it('a chat.state carrying an effort updates it — that is how a mid-chat switch travels', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      daemonId: 'd1',
      chatId: 'c1',
      folder: '/a',
      model: 'claude-x',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 2,
      folder: '/a',
      effort: 'low',
    });
    expect(reg.get('c1')?.effort).toBe('low');
  });

  it('a chat.state carrying effort: null clears it, same as model never does but effort can', async () => {
    const reg = await stateRig();
    await reg.observe({
      type: 'chat.spawned',
      daemonId: 'd1',
      chatId: 'c1',
      folder: '/a',
      model: 'claude-x',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 2,
      folder: '/a',
      effort: 'low',
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 3,
      folder: '/a',
      effort: null,
    });
    expect(reg.get('c1')?.effort).toBeNull();
  });
});

// spec/02 § Background task completions + spec/14 § Status badges. The host
// counts each chat's still-running background commands and sub-agents; the
// server mirrors the number so a surface that cold-starts over REST knows a
// chat is still working before the next live `chat.state`. Without the mirror a
// reload would draw the finished tick over a running build for as long as the
// build took, since a state frame only arrives when something changes.
describe('ChatState background-task count', () => {
  async function spawned(reg: StateRig): Promise<void> {
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/x' });
  }

  it('starts UNKNOWN, which is not zero', async () => {
    const reg = await stateRig();
    await spawned(reg);
    expect(reg.get('c1')?.backgroundTasks).toBeNull();
  });

  it('takes the count off chat.state', async () => {
    const reg = await stateRig();
    await spawned(reg);
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 2,
      backgroundTasks: 3,
    });
    expect(reg.get('c1')?.backgroundTasks).toBe(3);
  });

  it('keeps the known count across a frame that carries none (a host predating the field)', async () => {
    const reg = await stateRig();
    await spawned(reg);
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 2,
      backgroundTasks: 1,
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 3,
    });
    expect(reg.get('c1')?.backgroundTasks).toBe(1);
  });

  it('lets an explicit 0 clear it — the last task finishing is a real event', async () => {
    const reg = await stateRig();
    await spawned(reg);
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 2,
      backgroundTasks: 1,
    });
    await reg.observe({
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      activity: 'idle',
      lastUpdated: 3,
      backgroundTasks: 0,
    });
    expect(reg.get('c1')?.backgroundTasks).toBe(0);
  });
});

describe('latest message mirror', () => {
  it('follows chat.state, keeps the known value when a frame omits it, and never lowers the seq', async () => {
    const reg = await stateRig();
    await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'm', folder: '/proj' });
    const state = (extra: Record<string, unknown>) =>
      reg.observe({
        type: 'chat.state',
        permissionMode: 'auto',
        chatId: 'm',
        activity: 'idle',
        lastUpdated: 1,
        status: 'active',
        folder: '/proj',
        preview: 'first prompt',
        ...extra,
      } as never);
    await state({ lastMessagePreview: 'first answer', lastSeq: 4 });
    expect(reg.get('m')?.lastMessagePreview).toBe('first answer');
    expect(reg.get('m')?.preview).toBe('first prompt');
    await state({ lastMessagePreview: 'second answer', lastSeq: 6 });
    await state({});
    expect(reg.get('m')?.lastMessagePreview).toBe('second answer');
    expect(reg.get('m')?.lastSeq).toBe(6);
    await state({ lastSeq: 2 });
    expect(reg.get('m')?.lastSeq).toBe(6);
  });
});

describe('ChatState keeps why a chat failed', () => {
  const spawn = (reg: StateRig) =>
    reg.observe({ type: 'chat.spawned', hostId: 'h1', chatId: 'c1', folder: '/x' });
  const hostState = (chatStatus?: { state: string; since: number }) =>
    ({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      lastUpdated: 1,
      folder: '/x',
      ...(chatStatus ? { chatStatus } : {}),
    }) as WireEvent;

  it("serves the reason from the turn's own end, so a REST cold start can explain the failure", async () => {
    const reg = await stateRig();
    await spawn(reg);
    await reg.observe(turnStarted('c1'));
    await reg.observe(
      turnEnded('c1', 'failed', { code: 'sdk_error', message: 'Claude session expired' }),
    );
    expect(reg.get('c1')?.chatStatus).toMatchObject({
      state: 'failed',
      reason: 'sdk_error',
      message: 'Claude session expired',
    });
  });

  it('keeps the reason across later chat.state frames, and ignores a status a host made up', async () => {
    const reg = await stateRig();
    await spawn(reg);
    await reg.observe(turnStarted('c1'));
    await reg.observe(turnEnded('c1', 'failed', { code: 'sdk_error', message: 'boom' }));
    await reg.observe(hostState());
    await reg.observe(hostState({ state: 'idle', since: 9 }));
    expect(reg.get('c1')?.chatStatus).toMatchObject({ state: 'failed', message: 'boom' });
  });

  it('drops the reason once a turn starts again', async () => {
    const reg = await stateRig();
    await spawn(reg);
    await reg.observe(turnStarted('c1'));
    await reg.observe(turnEnded('c1', 'failed', { code: 'sdk_error', message: 'boom' }));
    await reg.observe(turnStarted('c1'));
    expect(reg.get('c1')?.chatStatus?.state).toBe('running');
  });

  it('a host going silent is not a failure, so there is no reason to keep', async () => {
    const reg = await stateRig();
    await spawn(reg);
    await reg.observe(turnStarted('c1'));
    await reg.markAway('h1', 'offline');
    expect(reg.get('c1')?.chatStatus?.state).toBe('host_offline');
  });
});

describe('ChatState a chat only spawn has reported', () => {
  it('is dated at its spawn, so it is in the recent index like any other', async () => {
    const rig = await stateRig({ now: () => 5000 });
    await rig.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'fresh', folder: '/x' });
    expect(rig.get('fresh')?.lastUpdated).toBe(5000);
    const seen: string[] = [];
    for await (const page of rig.store.roster.recentOnHost('d1', 4000)) {
      for (const row of page) seen.push(row.chatId);
    }
    expect(seen).toEqual(['fresh']);
  });
});
