// A chat and its files as one workspace (spec/15 § Files): the chat stays mounted behind a file but is not
// being read, Back from a file shows the chat, only a few file pages stay alive, and a chat's traffic never
// redraws a file.

import { FIRST_TAB, useChatStore, usePresenceStore, useTabsStore } from '@patch/client';
import React from 'react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { useActiveChatStore } from '../src/stores/activeChatStore';
import { __setLocalSearchParams, routerMock } from './stubs/expo-router';
import { __pressBack } from './stubs/react-native';
import {
  actSync,
  byTestId,
  findAllHost,
  findHost,
  flush,
  textOf,
  queryHost,
  renderRN,
} from './testUtils/render';
import { openFiles, resetTabs } from './testUtils/tabs';

const editorRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../src/components/files/FileEditor', () => ({
  FileEditor: () => {
    editorRenders.count++;
    return null;
  },
}));
vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({ send: vi.fn(), safeSend: vi.fn(), requestHistory: vi.fn() }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

const CHAT = { kind: 'chat', chatId: 'c1' } as const;
let ChatDetailScreen: React.ComponentType;

beforeEach(async () => {
  resetTabs();
  editorRenders.count = 0;
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'h1',
      name: 'Fix the bus',
      folder: '/p',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ] as never);
  __setLocalSearchParams({ chatId: 'c1' });
});

const open = (path: string): void =>
  actSync(() => useTabsStore.getState().open(CHAT, { kind: 'file', hostId: 'h1', path }));
const tabIds = (): string[] => useTabsStore.getState().workspaces[0]!.tabs.map((t) => t.id);

describe('a chat with files open', () => {
  it('has no tab row until a file is open, then the chat first and the files after', async () => {
    const r = renderRN(<ChatDetailScreen />);
    await flush();
    expect(queryHost(r.root, byTestId('tab-row'))).toBeNull();
    open('/p/a.ts');
    open('/p/b.ts');
    const files = findAllHost(r.root, (n) => String(n.props.testID ?? '').startsWith('tab-t'));
    expect(files.map((n) => textOf(n))).toEqual(['a.ts', 'b.ts']);
    expect(textOf(findHost(r.root, byTestId('tab-first')))).toContain('Fix the bus');
  });

  it('holding a file tab offers Close tab, which closes that one and stays where it is', async () => {
    const r = renderRN(<ChatDetailScreen />);
    await flush();
    open('/p/a.ts');
    open('/p/b.ts');
    const [, a, b] = tabIds();
    const closeByHolding = (id: string): void => {
      actSync(() => findHost(r.root, byTestId(`tab-${id}`)).props.onLongPress());
      actSync(() => findHost(r.root, byTestId('tab-menu-close')).props.onPress());
    };
    closeByHolding(a!);
    expect(tabIds()).toEqual([FIRST_TAB, b]);
    expect(useTabsStore.getState().workspaces[0]!.activeId).toBe(b);
    actSync(() => useTabsStore.getState().activate(CHAT, FIRST_TAB));
    closeByHolding(b!);
    expect(openFiles(CHAT)).toEqual([]);
    expect(queryHost(r.root, byTestId('tab-row'))).toBeNull();
  });

  it('holding the chat’s own tab does nothing', async () => {
    const r = renderRN(<ChatDetailScreen />);
    await flush();
    open('/p/a.ts');
    expect(findHost(r.root, byTestId('tab-first')).props.onLongPress).toBeUndefined();
  });

  it('keeps the chat mounted behind a file, and not being read', async () => {
    const r = renderRN(<ChatDetailScreen />);
    await flush();
    expect(useActiveChatStore.getState().activeChatId).toBe('c1');
    open('/p/a.ts');
    expect(queryHost(r.root, byTestId('chat-surface'))).not.toBeNull();
    expect(useActiveChatStore.getState().activeChatId).toBeNull();
    actSync(() => useTabsStore.getState().activate(CHAT, FIRST_TAB));
    expect(useActiveChatStore.getState().activeChatId).toBe('c1');
  });

  it('shows the chat when it is come to again, its files still open', async () => {
    const r = renderRN(<ChatDetailScreen />);
    await flush();
    open('/p/a.ts');
    actSync(() => r.unmount());
    renderRN(<ChatDetailScreen />);
    await flush();
    expect(useTabsStore.getState().workspaces[0]!.activeId).toBe(FIRST_TAB);
    expect(openFiles(CHAT)).toHaveLength(1);
  });

  it('hardware Back shows the chat first, then leaves as it always did', async () => {
    renderRN(<ChatDetailScreen />);
    await flush();
    open('/p/a.ts');
    actSync(() => expect(__pressBack()).toBe(true));
    expect(useTabsStore.getState().workspaces[0]!.activeId).toBe(FIRST_TAB);
    expect(routerMock.dismissTo).not.toHaveBeenCalled();
    actSync(() => expect(__pressBack()).toBe(true));
    expect(routerMock.dismissTo).toHaveBeenCalledWith('/(tabs)/chats');
  });

  it('keeps only the last few file pages alive, and brings the rest back when shown', async () => {
    const r = renderRN(<ChatDetailScreen />);
    await flush();
    for (const f of ['a', 'b', 'c', 'd', 'e']) open(`/p/${f}.ts`);
    const alive = (): number => findAllHost(r.root, byTestId('file-screen')).length;
    expect(alive()).toBe(3);
    expect(openFiles(CHAT)).toHaveLength(5);
    actSync(() => useTabsStore.getState().activate(CHAT, tabIds()[1]!));
    expect(alive()).toBe(3);
    expect(
      findAllHost(r.root, byTestId('file-screen')).filter((n) => n.props.style.display === 'flex'),
    ).toHaveLength(1);
  });

  it('does not redraw a file while the chat streams', async () => {
    renderRN(<ChatDetailScreen />);
    await flush();
    open('/p/a.ts');
    const before = editorRenders.count;
    for (let seq = 1; seq <= 5; seq++) {
      actSync(() =>
        useChatStore.getState().applyEvent({
          type: 'chat.message',
          chatId: 'c1',
          seq,
          role: 'assistant',
          content: `m${seq}`,
        } as never),
      );
    }
    expect(editorRenders.count).toBe(before);
  });
});
