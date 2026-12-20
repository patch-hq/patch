// A row's key is what the list remounts on. It comes from facts that do not move, so loading an
// older page, cutting the window or committing a send redraws nothing that is already on screen.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rowsOf, rowsStateOf } from '@patch/wire/rows';
import { actSync, findAllHost, renderRN, textOf } from './testUtils/render';
import { __setLocalSearchParams } from './stubs/expo-router';
import { CHAT_WINDOW, CHAT_WINDOW_SLACK, resetChatWindows, useChatStore } from '@patch/client';
import { usePresenceStore } from '../src/stores/presenceStore';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    detachAttachments: vi.fn().mockResolvedValue({ ok: true }),
    deleteAttachment: vi.fn().mockResolvedValue({ ok: true }),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: vi.fn(),
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

const C = 'c1';
const say = (seq: number) => ({
  type: 'chat.message' as const,
  chatId: C,
  seq,
  role: 'assistant' as const,
  content: `m${seq}`,
});
const call = (seq: number) => ({
  type: 'chat.tool_call' as const,
  chatId: C,
  seq,
  tool: 'Read',
  args: { file_path: `/f${seq}` },
  callId: `c${seq}`,
});
const done = (seq: number) => ({
  type: 'chat.tool_result' as const,
  chatId: C,
  seq,
  tool: 'Read',
  result: 'ok',
  callId: `c${seq - 1}`,
});
const rows = () => rowsOf(rowsStateOf(useChatStore.getState().timelines[C] ?? []));
const apply = (...events: Parameters<ReturnType<typeof useChatStore.getState>['applyEvents']>[0]) =>
  useChatStore.getState().applyEvents(events);

beforeEach(() => {
  resetChatWindows();
  useChatStore.getState()._reset();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  useChatStore.getState().hydrate([
    {
      chatId: C,
      name: 'Chat',
      folder: '~/p',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  __setLocalSearchParams({ chatId: C });
  useActiveChatStore.getState().setActiveChat(C);
});

describe('transcript row keys', () => {
  it('stay put, row for row, when an older page is loaded above them', () => {
    apply(say(10), call(11), done(12), call(13), done(14), say(15));
    const shown = rows();
    apply(say(1), call(2), done(3), say(5));
    const after = rows();
    expect(after).toHaveLength(shown.length + 3);
    for (const row of shown) expect(after).toContain(row);
  });

  it('keep a tool run its key when the page boundary splits it', () => {
    apply(call(21), done(22), call(23), done(24), say(25));
    const [run] = rows();
    expect(run).toMatchObject({ kind: 'toolRun', key: 'tc21' });
    apply(say(1), call(15), done(16), call(17), done(18));
    const grown = rows().filter((r) => r.kind === 'toolRun');
    expect(grown).toHaveLength(1);
    expect(grown[0]).toMatchObject({ key: 'tc21', calls: expect.arrayContaining([]) });
    expect((grown[0] as { calls: unknown[] }).calls).toHaveLength(4);
  });

  it('keep every row still held when the window cuts the head', () => {
    const total = CHAT_WINDOW + CHAT_WINDOW_SLACK + 50;
    apply(...Array.from({ length: CHAT_WINDOW + CHAT_WINDOW_SLACK }, (_, i) => say(i + 1)));
    const before = rows();
    apply(...Array.from({ length: 50 }, (_, i) => say(CHAT_WINDOW + CHAT_WINDOW_SLACK + i + 1)));
    const after = rows();
    expect(after.length).toBeLessThan(total);
    for (const row of after.slice(0, -50)) expect(before).toContain(row);
  });

  it('are kept by a send when the host commits it', () => {
    useChatStore.getState().addLocalMessage(C, 'hello', 'L1');
    const [sending] = rows();
    apply({
      type: 'chat.message',
      chatId: C,
      seq: 4,
      role: 'user',
      content: 'hello',
      localId: 'L1',
    });
    const [sent] = rows();
    expect(sent?.key).toBe(sending?.key);
  });

  it('remount nothing on screen when an older page arrives', async () => {
    const ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
    apply(say(10), call(11), done(12), call(13), done(14), say(15));
    const r = renderRN(<ChatDetailScreen />);
    const mounted = (text: string) =>
      findAllHost(
        r.root,
        (i) => (i.type === 'Markdown' || i.type === 'Text') && textOf(i) === text,
      );
    const before = [mounted('m10')[0], mounted('m15')[0]];
    expect(before.every(Boolean)).toBe(true);
    actSync(() => apply(say(1), call(2), done(3), say(5)));
    expect(mounted('m5')).not.toHaveLength(0);
    expect([mounted('m10')[0], mounted('m15')[0]]).toEqual(before);
    expect(mounted('m10')[0]).toBe(before[0]);
    expect(mounted('m15')[0]).toBe(before[1]);
  });
});
