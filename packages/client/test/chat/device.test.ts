import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import {
  newRow,
  CHAT_WINDOW,
  CHAT_WINDOW_SLACK,
  holdChat,
  isResident,
  keepTranscripts,
  RESIDENT_CHATS,
  resetChatWindows,
  useChatStore,
  type RowInput,
} from '../../src/index.js';
import { chats, device } from '../memory.js';

const store = () => useChatStore.getState();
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
const message = (chatId: string, seq: number) =>
  ({ type: 'chat.message', chatId, seq, role: 'assistant', content: `m${seq}` }) as WireEvent;

beforeEach(() => {
  store()._reset();
  resetChatWindows();
});

describe('what stays in memory', () => {
  const ids = Array.from({ length: RESIDENT_CHATS + 5 }, (_, i) => `c${i}`);
  beforeEach(() => {
    device.shown = new Set();
    store().hydrate(ids.map((id) => row(id)));
  });

  it('holds a transcript only for chats on screen or among the most recently shown', () => {
    for (const id of ids) {
      store().show(id);
      store().applyEvent(message(id, 1));
    }
    const held = Object.keys(store().timelines).filter((id) => store().timelines[id]!.length > 0);
    expect(held).toHaveLength(RESIDENT_CHATS);
    expect(isResident('c0')).toBe(false);
    expect(isResident(ids.at(-1)!)).toBe(true);
    expect(store().timelines['c0']).toBeUndefined();
  });

  it('keeps a chat on screen however long ago it was shown', () => {
    device.shown = new Set(['c0']);
    for (const id of ids.slice(1)) store().show(id);
    store().applyEvent(message('c0', 1));
    expect(store().timelines['c0']).toHaveLength(1);
  });

  it('keeps a held chat, however many are, until the last holder lets go', () => {
    const releases = ids.map((id) => holdChat(id));
    const again = holdChat('c0');
    for (const id of ids) store().show(id);
    for (const id of ids) store().applyEvent(message(id, 1));
    expect(ids.every((id) => store().timelines[id]?.length === 1)).toBe(true);
    for (const release of releases) release();
    releases[0]!();
    expect(isResident('c0')).toBe(true);
    again();
    expect(isResident('c0')).toBe(false);
    store().applyEvent(message(ids.at(-1)!, 2));
    expect(store().timelines['c0']).toBeUndefined();
  });

  it('lets the rows of a chat nobody holds hear of its events', () => {
    store().applyEvent(message('c0', 4));
    expect(store().timelines['c0']).toBeUndefined();
    expect(store().chats['c0']!.lastSeq).toBe(4);
  });

  it('cuts a transcript back past its window and reports where', () => {
    store().show('c0');
    const batch = Array.from({ length: CHAT_WINDOW + CHAT_WINDOW_SLACK + 20 }, (_, i) =>
      message('c0', i + 1),
    );
    const cuts = store().applyEvents(batch);
    expect(cuts.get('c0')).toBeGreaterThan(1);
    expect(store().timelines['c0']!.length).toBeLessThanOrEqual(CHAT_WINDOW + CHAT_WINDOW_SLACK);
  });
});

describe('what the device keeps', () => {
  it('seeds the roster from the list the surface saved', async () => {
    vi.resetModules();
    const { device: fresh } = await import('../memory.js');
    fresh.list = [row('a')] as never;
    const { useChatStore: loaded } = await import('../../src/index.js');
    expect(Object.keys(loaded.getState().chats)).toEqual(['a']);
  });

  it('rewrites the saved list for what a cold start paints, not for every streamed change', () => {
    store().hydrate([row('a')]);
    const saved = vi.fn();
    const keep = device.list;
    const persistence = chats.persistence;
    const saveList = persistence.saveList;
    persistence.saveList = (rows) => {
      saved();
      saveList(rows);
    };
    store().applyEvent({
      type: 'chat.message',
      chatId: 'a',
      seq: 1,
      role: 'user',
      content: 'x',
    } as WireEvent);
    expect(saved).not.toHaveBeenCalled();
    const state = (over: Record<string, unknown>) =>
      ({
        type: 'chat.state',
        chatId: 'a',
        permissionMode: 'auto',
        folder: '/f',
        lastUpdated: 9,
        lastActivityAt: 9,
        ...over,
      }) as unknown as WireEvent;
    store().applyEvent(state({ snoozedUntil: null, hidden: false }));
    expect(saved).not.toHaveBeenCalled();
    store().applyEvent(state({ lastUpdated: 10, hidden: true }));
    store().applyEvent(state({ lastUpdated: 11, snoozedUntil: 5 }));
    expect(saved).toHaveBeenCalledTimes(2);
    persistence.saveList = saveList;
    device.list = keep;
  });

  it('keeps the one-line preview in the saved list, so a cold start paints it', () => {
    store().hydrate([row('a')]);
    store().applyEvent({
      type: 'chat.state',
      chatId: 'a',
      permissionMode: 'auto',
      folder: '/f',
      lastUpdated: 9,
      lastActivityAt: 9,
      lastMessagePreview: 'the last thing said',
    } as unknown as WireEvent);
    const saved = device.list as unknown as Array<{ chatId: string; lastReply?: string }>;
    expect(saved.find((r) => r.chatId === 'a')?.lastReply).toBe('the last thing said');
  });

  it('prunes the saved transcripts to the chats the list still holds', () => {
    device.shown = new Set();
    device.transcripts.set('gone', {
      events: [],
      span: { first: 1, last: 1, atStart: true },
      branchId: null,
      resolutions: [],
    });
    store().hydrate([row('a')]);
    expect(device.transcripts.has('gone')).toBe(false);
  });

  it('keeps events within the span held, and answers the host echoed', () => {
    const span = { first: 1, last: 2, atStart: true };
    device.transcripts.set('c1', { events: [], span, branchId: null, resolutions: [] });
    keepTranscripts(
      [
        message('c1', 1),
        { type: 'chat.permission_response', chatId: 'c1', requestId: 'r', approve: false },
        {
          type: 'chat.permission_response',
          chatId: 'c1',
          requestId: 's',
          approve: true,
          decision: 'deny',
        },
        { type: 'chat.permission_response', requestId: 't', approve: true },
        { type: 'chat.permission_response', chatId: 'c1', requestId: 'u', approve: true },
        { type: 'surface.heartbeat_ack' },
      ] as WireEvent[],
      (id) => (id === 'c1' ? span : undefined),
    );
    expect(device.transcripts.get('c1')!.resolutions.map((r) => r.steps[0]!.decision)).toEqual([
      'deny',
      'deny',
      'approve',
    ]);
  });
});

describe('reading events about chats the roster does not hold', () => {
  beforeEach(() => store().hydrate([row('c1')]));
  const state = (over: Record<string, unknown>) =>
    ({
      type: 'chat.state',
      chatId: 'new',
      hostId: 'h',
      folder: '/f',
      lastUpdated: 5,
      lastActivityAt: 5,
      seq: -1,
      ...over,
    }) as unknown as WireEvent;

  it('rosters a chat the chat index names as active, and no other', () => {
    store().applyEvent(state({}));
    store().applyEvent(state({ feedPos: 3, status: 'archived' }));
    expect(store().chats['new']).toBeUndefined();
    store().applyEvent(state({ feedPos: 3, status: 'active' }));
    expect(store().chats['new']).toBeDefined();
    store().applyEvent(message('stranger', 1));
    expect(store().chats['stranger']).toBeUndefined();
  });

  it('rosters a subagent whose state arrives with no feed position, for the surface that opened it', () => {
    store().applyEvent(state({ subagentOf: 'parent' }));
    expect(store().chats['new']?.subagentOf).toBe('parent');
  });

  it('drops the parent once a state frame stops naming it, as a spun-off subagent does', () => {
    store().applyEvent(state({ subagentOf: 'parent', lastUpdated: 1 }));
    store().applyEvent(state({ feedPos: 4, status: 'active', lastUpdated: 2 }));
    expect(store().chats['new']?.subagentOf).toBeUndefined();
  });

  it('carries the parent of a subagent from its spawn', () => {
    store().applyEvent({
      type: 'chat.spawned',
      chatId: 'kid',
      hostId: 'h',
      folder: '/f',
      subagentOf: 'parent',
    } as unknown as WireEvent);
    expect(store().chats['kid']?.subagentOf).toBe('parent');
  });

  it('merges the preview and sequence a state carries, and never moves back', () => {
    store().applyEvent(
      state({
        chatId: 'c1',
        lastSeq: 9,
        lastMessagePreview: 'hello',
        chatStatus: { state: 'running', since: 1 },
      }),
    );
    expect(store().chats['c1']).toMatchObject({ lastSeq: 9, lastReply: 'hello' });
    store().applyEvent(
      state({ chatId: 'c1', lastSeq: 2, lastMessagePreview: 'old', lastUpdated: 6 }),
    );
    expect(store().chats['c1']).toMatchObject({ lastSeq: 9, lastReply: 'hello' });
    store().patchRow('c1', { openCallIds: ['k'] });
    store().applyEvent(
      state({ chatId: 'c1', lastUpdated: 7, chatStatus: { state: 'idle', since: 2 } }),
    );
    expect(store().chats['c1']!.openCallIds).toEqual([]);
    store().patchRow('c1', { openCallIds: ['k'] });
    store().applyEvent({ type: 'chat.stopped', chatId: 'c1' } as WireEvent);
    expect(store().chats['c1']!.openCallIds).toEqual([]);
  });

  it('takes the preview of a roster row that is not behind the live one', () => {
    store().hydrate([row('c1', { lastMessagePreview: 'from roster', lastSeq: 4 } as never)]);
    expect(store().chats['c1']!.lastReply).toBe('from roster');
    store().hydrate([row('c1'), row('c2', { lastMessagePreview: 'no seq' } as never)]);
    expect(store().chats['c2']!.lastReply).toBe('no seq');
  });

  it('takes a preview that names no sequence', () => {
    store().applyEvent(state({ chatId: 'c1', lastMessagePreview: 'p', lastUpdated: 9 }));
    expect(store().chats['c1']!.lastReply).toBe('p');
  });

  it('drops the row an invalid-session error names when the account never listed it', () => {
    store().adoptRow(newRow('p', 'h', '/f'));
    expect(store().chats['p']).toBeDefined();
    store().applyEvent({
      type: 'chat.error',
      chatId: 'p',
      seq: -1,
      error: { code: 'claude_session_invalid', message: 'm' },
    } as WireEvent);
    expect(store().chats['p']).toBeUndefined();
  });

  it('records the turn ends of a history page for a chat with no transcript yet', () => {
    store().noteHistoryTurnEnds('c1', [{ turnId: 't', cause: 'stopped', seq: 1 }]);
    expect(store().timelines['c1']).toBeDefined();
  });

  it('tells the surface an artifact was republished', () => {
    const card = (url: string) =>
      ({
        type: 'chat.artifact',
        chatId: 'c1',
        seq: 5,
        artifactId: 'a',
        title: 't',
        path: 'p',
        url,
        updatedAt: 1,
      }) as WireEvent;
    store().applyEvent(card('/a/1'));
    store().applyEvent(card('/a/2'));
    expect(device.republished).toEqual(['/a/2']);
  });
});
