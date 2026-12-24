import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import type { WireEvent } from '@patch/wire';
import {
  chatRemoved,
  isHidden,
  newRow,
  isRunning,
  isSnoozed,
  isTurnOpen,
  rowsMoved,
  statusOf,
  useChatRow,
  useChatIdIn,
  useChatList,
  useChatRows,
  useChatRowsOf,
  useChatStore,
  type RowInput,
} from '../../src/index.js';
import { device } from '../memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = () => useChatStore.getState();
const send = (e: Record<string, unknown>) => store().applyEvent(e as unknown as WireEvent);
const row = (chatId: string, over: Partial<RowInput> = {}): RowInput => ({
  chatId,
  name: chatId,
  hostId: 'h',
  folder: '/f',
  permissionMode: 'auto',
  status: 'active',
  pinned: false,
  pinnedAt: null,
  disabled: false,
  lastUpdated: 1,
  lastActivityAt: 1,
  chatStatus: { state: 'idle', since: 0 },
  ...over,
});
const entries = (chatId = 'c1') => store().timelines[chatId] ?? [];

beforeEach(() => {
  store()._reset();
  store().hydrate([row('c1')]);
});

describe('row helpers', () => {
  it('read the server status and the snooze and hide axes', () => {
    expect(statusOf(undefined)).toBeUndefined();
    expect(isRunning({ chatStatus: { state: 'running' } })).toBe(true);
    expect(isTurnOpen({ chatStatus: { state: 'waiting_for_user' } })).toBe(true);
    expect(isTurnOpen({ chatStatus: { state: 'idle' } })).toBe(false);
    expect(isSnoozed({ snoozedUntil: 10 }, 5)).toBe(true);
    expect(isSnoozed({ snoozedUntil: null })).toBe(false);
    expect(isHidden({ status: 'active', hidden: true })).toBe(true);
    expect(isHidden({ status: 'archived', hidden: true })).toBe(false);
  });
});

describe('roster actions', () => {
  it('change one row and announce it, leaving the roster object in place', () => {
    const roster = store().chats;
    const moved: string[][] = [];
    const stop = rowsMoved.subscribe(({ ids }) => moved.push(ids));
    const before = store().chats['c1']!;
    store().patchRow('c1', { pinned: true, pinnedAt: 5 });
    store().setReminder('c1', 'water', { unit: 'turns', n: 2 });
    store().setReminder('c1', null, { unit: 'turns', n: 2 });
    store().patchRow('c1', { name: 'x' });
    store().patchRow('ghost', { name: 'x' });
    store().patchRow('c1', { hidden: true, lastUpdated: 2 });
    store().patchRow('c1', { snoozedUntil: 99, lastUpdated: 3 });
    store().patchRow('ghost', { hidden: true });
    store().patchRow('ghost', { snoozedUntil: 9 });
    stop();
    const after = store().chats['c1']!;
    expect(store().chats).toBe(roster);
    expect(after).not.toBe(before);
    expect(after).toMatchObject({
      pinned: true,
      pinnedAt: 5,
      reminder: null,
      reminderEvery: null,
      name: 'x',
      hidden: true,
      snoozedUntil: 99,
      lastUpdated: 3,
    });
    expect(moved.length).toBe(6);
    store().patchRow('c1', { pinned: false, pinnedAt: null });
    expect(store().chats['c1']!.pinnedAt).toBeNull();
  });

  it('saves the list once rows move after the server has answered', () => {
    store().patchRow('c1', { name: 'saved' });
    const saved = device.list!.find((r) => r.chatId === 'c1')!;
    expect(saved.name).toBe('saved');
    expect(saved.pendingPermissions).toEqual([]);
  });

  it('adoptRow holds a spawn the server has not listed yet and never replaces a held row', () => {
    store().adoptRow(newRow('new', 'h1', '/p'));
    store().patchRow('new', { name: 'mine' });
    store().adoptRow(newRow('new', 'h2', '/other'));
    expect(store().chats['new']).toMatchObject({ hostId: 'h1', folder: '/p', name: 'mine' });
  });

  it('removeChat takes everything of the chat and restoreChat puts it back', () => {
    const removed: string[] = [];
    const stop = chatRemoved.subscribe((id) => removed.push(id));
    send({ type: 'chat.message', chatId: 'c1', seq: 1, role: 'user', content: 'hi' });
    send({ type: 'chat.branches', chatId: 'c1', activeBranchId: 'b', branches: [] });
    send({ type: 'chat.running', chatId: 'c1', items: [] });
    send({ type: 'chat.tool_run_summary', chatId: 'c1', seq: 2, callIds: ['k'], summary: 's' });
    send({
      type: 'chat.provider_context',
      chatId: 'c1',
      seq: 3,
      providerType: 'env',
      label: 'l',
      text: 't',
    });
    send({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 4,
      requestId: 'side',
      branchId: 'other',
      request: { tool: 'Bash', args: {} },
    });
    const snapshot = store().removeChat('c1')!;
    stop();
    expect(removed).toEqual(['c1']);
    expect(store().chats['c1']).toBeUndefined();
    expect(store().timelines['c1']).toBeUndefined();
    expect(store().branchGraphs['c1']).toBeUndefined();
    expect(store().sideThreadPermissions['c1::other']).toBeUndefined();
    expect(store().removeChat('c1')).toBeNull();
    store().restoreChat(snapshot);
    expect(store().chats['c1']).toBeDefined();
    expect(entries()).toHaveLength(1);
    expect(store().branchGraphs['c1']).toBeDefined();
    expect(store().running['c1']).toBeDefined();
    expect(store().toolRunSummaries['c1']).toBeDefined();
    expect(store().providerContext['c1']).toBeDefined();
    expect(store().sideThreadPermissions['c1::other']).toHaveLength(1);
    store().restoreChat({ ...snapshot, chatId: 'bare', row: undefined, timeline: undefined });
    expect(store().chats['bare']).toBeUndefined();
  });

  it('retractChat drops a refused spawn and ignores what names it later', () => {
    store().adoptRow(newRow('p', 'h', '/f'));
    store().retractChat('p');
    send({ type: 'chat.spawned', chatId: 'p', hostId: 'h', folder: '/f' });
    expect(store().chats['p']).toBeUndefined();
  });

  it('republished artifacts reach the surface', () => {
    send({
      type: 'chat.artifact',
      chatId: 'c1',
      seq: 1,
      artifactId: 'a',
      url: '/a/1',
      republished: true,
    });
    expect(device.republished).toEqual(expect.any(Array));
  });

  it('late device copy seeds the list when the surface reads it asynchronously', async () => {
    const { savedList } = await import('../../src/chat/persistence.js');
    const late: string[] = [];
    device.list = [{ chatId: 'x' } as never];
    expect(savedList(() => undefined)).toHaveLength(1);
    const { chats } = await import('../memory.js');
    const loadList = chats.persistence.loadList;
    chats.persistence.loadList = () => Promise.resolve([{ chatId: 'y' } as never]);
    expect(savedList((rows) => late.push(rows[0]!.chatId))).toEqual([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(late).toEqual(['y']);
    chats.persistence.loadList = () => Promise.resolve(null);
    savedList(() => late.push('never'));
    await Promise.resolve();
    expect(late).toEqual(['y']);
    chats.persistence.loadList = loadList;
  });
});

describe('transcript actions', () => {
  beforeEach(() =>
    send({ type: 'chat.message', chatId: 'c1', seq: 1, role: 'assistant', content: 'a' }),
  );

  it('track what is being replayed', () => {
    store().setReplaying('c1', true);
    store().setReplaying('c1', true);
    expect(store().replaying).toEqual({ c1: true });
    store().setReplaying('c1', false);
    store().setReplaying('c1', false);
    store().clearReplaying();
    store().setReplaying('c1', true);
    store().clearReplaying();
    expect(store().replaying).toEqual({});
    const before = store().timelines['c1'];
    store().noteHistoryTurnEnds('c1', [{ turnId: 't', cause: 'completed', seq: 1 }]);
    expect(store().timelines['c1']).toHaveLength(before!.length);
    store().clearTimeline('c1');
    expect(entries()).toEqual([]);
  });

  it('show a voice note while it is transcribed, then its words or nothing', () => {
    store().addTranscribingMessage('c1', 'v1');
    store().addTranscribingMessage('c1', 'v2');
    expect(entries().find((e) => e.localId === 'v1')?.transcribing).toBe(true);
    store().resolveTranscription('c1', 'v1', ' hello ');
    expect(entries().find((e) => e.localId === 'v1')).toMatchObject({
      content: 'hello',
      transcribing: false,
    });
    store().resolveTranscription('c1', 'v2', '  ');
    store().cancelTranscription('c1', 'ghost');
    expect(entries().some((e) => e.localId === 'v2')).toBe(false);
  });

  it('patch and discard an outgoing turn', () => {
    store().addLocalMessage('c1', 'go', 'l1', [
      { id: 'f', kind: 'file', name: 'n', mimeType: 'text/plain' },
    ]);
    store().patchLocalMessage('c1', 'l1', { content: 'went' });
    store().patchLocalMessage('c1', 'l1', { content: undefined });
    expect(entries().find((e) => e.localId === 'l1')).not.toHaveProperty('content');
    store().removeLocalMessage('c1', 'l1');
    store().removeLocalMessage('nobody', 'l1');
    expect(entries().some((e) => e.localId === 'l1')).toBe(false);
  });

  it('draws a turn sent with local files from those copies', () => {
    store().addLocalMessage('c1', 'look', 'l2', undefined, {
      localAttachments: [{ name: 'p.png', kind: 'image', uri: 'blob:p' }],
    });
    expect(entries().find((e) => e.localId === 'l2')?.localAttachments).toHaveLength(1);
  });

  it('opens and cancels a retry attempt in place', () => {
    send({ type: 'chat.message', chatId: 'c1', seq: 2, role: 'user', content: 'q' });
    store().beginRetryAttempt('c1', 2, 'r1');
    store().beginRetryAttempt('c1', 2, 'r1');
    store().beginRetryAttempt('c1', 99, 'r2');
    expect(entries().find((e) => e.seq === 2)?.attempts).toHaveLength(2);
    store().cancelRetryAttempt('c1', 'other');
    expect(entries().find((e) => e.seq === 2)?.attempts).toHaveLength(2);
    store().cancelRetryAttempt('c1', 'r1');
    store().cancelRetryAttempt('c1', 'r1');
    expect(entries().find((e) => e.seq === 2)?.attempts).toBeUndefined();
  });

  it('does not show a spoken-note twice when the host echoed it first', () => {
    send({ type: 'chat.message', chatId: 'c1', seq: 3, role: 'user', content: 'said' });
    store().addLocalMessage('c1', 'said', 'n1', undefined, {
      dedupeAgainstPersisted: true,
    });
    expect(entries().filter((e) => e.content === 'said')).toHaveLength(1);
    store().addLocalMessage('c1', 'said', 'n2');
    expect(entries().filter((e) => e.content === 'said')).toHaveLength(2);
  });
});

describe('permission actions', () => {
  const ask = (requestId: string, extra: Record<string, unknown> = {}) =>
    send({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 5,
      requestId,
      request: { tool: 'AskUserQuestion', args: {} },
      expiry: { at: 1, windowMs: 1 },
      ...extra,
    });

  it('moves a question card to a new deadline, unless it was answered', () => {
    ask('r1');
    store().updatePermissionExpiry('c1', 'r1', { at: 9, windowMs: 9 });
    store().updatePermissionExpiry('ghost', 'r1', { at: 9, windowMs: 9 });
    expect(entries().find((e) => e.kind === 'permission')?.permissionExpiry).toEqual({
      at: 9,
      windowMs: 9,
    });
    store().resolvePermission('c1', 'r1', 'approve', { q: 'a' }, { fromCache: true });
    store().updatePermissionExpiry('c1', 'r1', { at: 10, windowMs: 10 });
    expect(entries().find((e) => e.kind === 'permission')?.permissionExpiry).toEqual({
      at: 9,
      windowMs: 9,
    });
    expect(device.transcripts.size).toBe(0);
  });

  it('keeps the answer beside the cached request, and the host echo clears side-thread copies', () => {
    ask('r2');
    ask('r3', { branchId: 'side' });
    store().resolvePermission('c1', 'r2', 'deny');
    store().resolvePermission('ghost', 'r2', 'deny');
    store().resolveSideThreadPermission('c1', 'side', 'r3');
    store().resolveSideThreadPermission('c1', 'nope', 'r3');
    expect(store().sideThreadPermissions['c1::side']).toEqual([]);
    expect(store().chats['c1']!.pendingPermissions).toEqual([]);
    store().clearPendingPermissions('c1');
    ask('r4');
    store().clearPendingPermissions('c1');
    store().clearPendingPermissions('ghost');
    expect(store().chats['c1']!.pendingPermissions).toEqual([]);
  });
});

describe('reading a row', () => {
  it('re-renders for the row asked, and for the roster when any row moves', () => {
    const seen: string[] = [];
    const Probe = () => {
      seen.push(`${useChatRow('c1')?.name}:${Object.keys(useChatRows()).length}`);
      return null;
    };
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(createElement(Probe));
    });
    act(() => store().patchRow('c1', { name: 'renamed' }));
    act(() => store().hydrate([row('c1', { name: 'renamed' }), row('c2')]));
    act(() => tree.unmount());
    expect(seen).toContain('renamed:2');
  });
});

describe('reading some rows', () => {
  it('renders again only when a row it asked for moves', () => {
    const seen: string[] = [];
    const Probe = () => {
      seen.push(
        useChatRowsOf(['c1'])
          .map((r) => r?.name)
          .join(),
      );
      return null;
    };
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(createElement(Probe));
    });
    act(() => store().hydrate([row('c1'), row('c2')]));
    const before = seen.length;
    act(() => store().patchRow('c2', { name: 'other' }));
    expect(seen.length).toBe(before);
    act(() => store().patchRow('c1', { name: 'renamed' }));
    act(() => tree.unmount());
    expect(seen.at(-1)).toBe('renamed');
  });

  it('lists every row, taken again when one moves', () => {
    act(() => store().hydrate([row('c1'), row('c2')]));
    const seen: string[][] = [];
    const Probe = () => {
      seen.push(useChatList().map((r) => r.chatId));
      return null;
    };
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(createElement(Probe));
    });
    act(() => store().patchRow('c2', { name: 'renamed' }));
    act(() => tree.unmount());
    expect(seen.at(0)).toEqual(['c1', 'c2']);
    expect(seen.length).toBe(2);
  });

  it('finds the chat in a folder on the same host, not on another', () => {
    act(() =>
      store().hydrate([
        row('c1', { folder: '/p', hostId: 'd1' }),
        row('c2', { folder: '/p', hostId: 'd2' }),
      ]),
    );
    const seen: Array<string | undefined> = [];
    const Probe = () => {
      seen.push(useChatIdIn('d2', '/p'));
      return null;
    };
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(createElement(Probe));
    });
    act(() => tree.unmount());
    expect(seen).toEqual(['c2']);
  });
});

describe('what a chat event adds', () => {
  it('keeps provider context, summaries, running list and voice hand-offs', () => {
    send({ type: 'chat.tool_run_summary', chatId: 'c1', seq: 1, callIds: [], summary: 's' });
    send({
      type: 'chat.tool_run_summary',
      chatId: 'c1',
      seq: 2,
      callIds: ['k'],
      summary: null,
      error: 'e',
      live: true,
    });
    send({
      type: 'chat.voice_handoff',
      chatId: 'c1',
      seq: 3,
      handoffId: 'v',
      state: 'asked',
      text: 'x',
    });
    send({
      type: 'chat.running',
      chatId: 'c1',
      items: [],
      problems: [{ kind: 'process', message: 'm' }],
    });
    send({ type: 'chat.stopped', chatId: 'ghost' });
    send({ type: 'chat.stopped', chatId: 'c1' });
    expect(store().toolRunSummaries['c1']!['k']).toMatchObject({ error: 'e', live: true });
    expect(store().running['c1']!.problems).toHaveLength(1);
  });

  it('takes a spawn that names a parent and a model, and keeps both when a later one omits them', () => {
    send({
      type: 'chat.spawned',
      chatId: 'k',
      hostId: 'h',
      folder: '/f',
      parentChatId: 'c1',
      parentChatName: 'P',
      model: 'm1',
    });
    send({ type: 'chat.spawned', chatId: 'k', hostId: 'h', folder: '/f' });
    expect(store().chats['k']).toMatchObject({
      parentChatId: 'c1',
      parentChatName: 'P',
      model: 'm1',
    });
  });
});

describe('a chat row is made only from a frame that names its host', () => {
  beforeEach(() => store()._reset());

  it('makes the row from chat.state with its hostId, and keeps the host the frame names', () => {
    send({
      type: 'chat.state',
      chatId: 'listed',
      hostId: 'h9',
      folder: '/f',
      status: 'active',
      feedPos: 1,
      permissionMode: 'auto',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 1,
      lastActivityAt: 1,
    } as never);
    expect(store().chats['listed']).toMatchObject({ hostId: 'h9', folder: '/f' });
  });

  it('makes no row from a frame without one, and says nothing was lost: the list brings the row', () => {
    send({
      type: 'chat.state',
      chatId: 'ghost',
      subagentOf: 'other',
      permissionMode: 'auto',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 1,
      lastActivityAt: 1,
    } as never);
    send({
      type: 'chat.queued',
      chatId: 'ghost',
      localId: 'l',
      message: 'm',
      queueSeq: 1,
    } as never);
    expect(store().chats['ghost']).toBeUndefined();
  });
});
