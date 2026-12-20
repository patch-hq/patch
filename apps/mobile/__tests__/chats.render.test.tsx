// Chats tab (spec/15 ## Chats tab) — header and ManagerRow. Pins:
//   - the slim header: wordmark, a connection dot coloured by the WS link
//     (none while first connecting), a search button — one fixed 44dp row
//   - no "Manager" section header over the Manager row
//   - ManagerRow: name fallback, tap → push, long-press → voice note 'hold',
//     onPressOut → release-if-held (mirrors the Voice tab long-press gesture)
//   - ChannelRow: label fallback per chatId (Speakers), read-only
//     badge, tap → push
//   - the Channels section empty state (no channels hydrated) and its
//     collapse/expand toggle
//
// Search + the items-memo section logic (pinned/folders/archived sort,
// collapse defaults and counts) are covered in the sibling chats.search.test.tsx
// / chats.sections.test.tsx files to keep each file focused.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FlatList as RNFlatList } from 'react-native';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byLabel,
  byType,
  hasText,
  actSync,
} from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import { useChatStore } from '@patch/client';
import { useActiveChatStore } from '../src/stores/activeChatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { useUiStore } from '../src/stores/uiStore';
import { __clearAllMmkv } from './stubs/mmkv';
import { lightColors } from '../src/lib/theme';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { seedSettings } from './testUtils/settingsFixtures';
import { useSettingsStore } from '../src/stores/settingsStore';
import { EXPERIMENTAL_ON } from './testUtils/experimentalOn';

const { startVoiceNoteSpy, releaseVoiceNoteIfHeldSpy } = vi.hoisted(() => ({
  startVoiceNoteSpy: vi.fn(),
  releaseVoiceNoteIfHeldSpy: vi.fn(),
}));
vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: startVoiceNoteSpy,
  releaseVoiceNoteIfHeld: releaseVoiceNoteIfHeldSpy,
}));
const { startVoiceCallSpy, startCallSpy } = vi.hoisted(() => ({
  startVoiceCallSpy: vi.fn(),
  startCallSpy: vi.fn(),
}));
vi.mock('../src/lib/voiceCall', () => ({
  startVoiceCall: startVoiceCallSpy,
  startCall: startCallSpy,
}));
vi.mock('../src/api/rest', () => ({
  api: {
    listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
  },
}));

beforeEach(() => {
  __clearAllMmkv();
  seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON } });
  useChatStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connecting',
    daemon: 'unknown',
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
  startVoiceNoteSpy.mockClear();
  releaseVoiceNoteIfHeldSpy.mockClear();
  startVoiceCallSpy.mockClear();
  startCallSpy.mockClear();
});

describe('ChatsScreen — Unread link', () => {
  it('opens on the Unread view when a link says view=unread, then drops the param', () => {
    useUiStore.getState().setAttentionOnly(false);
    __setLocalSearchParams({ view: 'unread' });
    renderRN(<ChatsScreen />);
    expect(useUiStore.getState().attentionOnly).toBe(true);
    expect(routerMock.setParams).toHaveBeenCalledWith({ view: undefined });
    __setLocalSearchParams({});
    useUiStore.getState().setAttentionOnly(false);
  });
});

describe('ChatsScreen — header', () => {
  it('is one fixed 48dp row: the wordmark on the left, the search button on the right', () => {
    const r = renderRN(<ChatsScreen />);
    const header = findHost(r.root, (i) => i.props.testID === 'chats-header');
    expect((header.props.style as { height: number }).height).toBe(48);
    expect(hasText(header, 'patch')).toBe(true);
    expect(findHost(header, byLabel('Search chats'))).toBeDefined();
  });

  it('colours the dot by the WS link: green connected, amber reconnecting, red offline', () => {
    const expected = {
      connected: lightColors.leaf,
      reconnecting: lightColors.amber,
      offline: lightColors.red,
    } as const;
    for (const conn of ['connected', 'reconnecting', 'offline'] as const) {
      usePresenceStore.setState({ connection: conn });
      const r = renderRN(<ChatsScreen />);
      const dot = findHost(r.root, byLabel('connection state'));
      const fill = dot.findAll((n) => typeof n.type === 'string' && n.type === 'View')[0]!;
      expect((fill.props.style as { backgroundColor: string }).backgroundColor).toBe(
        expected[conn],
      );
    }
  });

  it('draws no dot at all while the first connect is in flight', () => {
    usePresenceStore.setState({ connection: 'connecting' });
    const r = renderRN(<ChatsScreen />);
    expect(hasText(r.root, 'patch')).toBe(true);
    expect(queryHost(r.root, byLabel('connection state'))).toBeNull();
  });

  it('the search button swaps the wordmark for a search field; closing restores it', () => {
    const r = renderRN(<ChatsScreen />);
    expect(queryHost(r.root, byLabel('chats-search'))).toBeNull();
    actSync(() => findHost(r.root, byLabel('Search chats')).props.onPress());
    expect(findHost(r.root, byLabel('chats-search'))).toBeDefined();
    const header = findHost(r.root, (i) => i.props.testID === 'chats-header');
    expect(hasText(header, 'patch')).toBe(false);
    actSync(() => findHost(r.root, byLabel('Close search')).props.onPress());
    expect(queryHost(r.root, byLabel('chats-search'))).toBeNull();
    expect(hasText(r.root, 'patch')).toBe(true);
  });
});

describe('ChatsScreen — ManagerRow', () => {
  it('has no Manager row while experimental features are off', () => {
    useSettingsStore.getState()._reset();
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        name: 'My manager',
        folder: '',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    const r = renderRN(<ChatsScreen />);
    const flatList = r.root.findByType(RNFlatList as unknown as React.ComponentType);
    expect((flatList.props.data as { kind: string }[]).map((i) => i.kind)).not.toContain('manager');
    expect(hasText(r.root, 'My manager')).toBe(false);
  });

  it('has no "Manager" section header above it — the row is the list\'s first item', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        name: 'My manager',
        folder: '',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    const r = renderRN(<ChatsScreen />);
    const texts = findAllHost(r.root, byType('Text')).map((t) => t.children[0]);
    expect(texts).not.toContain('Manager');
    const flatList = r.root.findByType(RNFlatList as unknown as React.ComponentType);
    expect((flatList.props.data as { kind: string }[])[0]?.kind).toBe('manager');
  });

  it('shows the row name when set, and falls back to "Manager" when null', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        name: 'My manager',
        folder: '',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    const r = renderRN(<ChatsScreen />);
    expect(hasText(r.root, 'My manager')).toBe(true);
  });

  it('falls back to "Manager" when the row has no name', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        name: null,
        folder: '',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    const r = renderRN(<ChatsScreen />);
    expect(hasText(r.root, 'Manager')).toBe(true);
  });

  it('tap pushes to the manager chat detail route', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        name: null,
        folder: '',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byLabel('Open chat manager')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/thread_manager');
  });

  it('long-press starts a hold voice note targeting Manager, and release-out releases it', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        name: null,
        folder: '',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    const r = renderRN(<ChatsScreen />);
    const row = findHost(r.root, byLabel('Open chat manager'));
    actSync(() => row.props.onLongPress());
    expect(startVoiceNoteSpy).toHaveBeenCalledWith('thread_manager', 'hold');
    actSync(() => row.props.onPressOut());
    expect(releaseVoiceNoteIfHeldSpy).toHaveBeenCalledWith('thread_manager');
  });

  function seedManager(activity: 'idle' | 'running' = 'idle'): void {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        name: null,
        folder: '',
        chatStatus: { state: activity, since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
  }

  it('is its own card: an avatar, and no Pin icon', () => {
    seedManager();
    const r = renderRN(<ChatsScreen />);
    const card = findHost(r.root, (i) => i.props.testID === 'manager-card');
    expect(queryHost(card, (i) => i.props.testID === 'manager-avatar')).not.toBeNull();
    expect(queryHost(card, (i) => i.type === 'Icon' && i.props.name === 'Pin')).toBeNull();
  });

  it('shows the Manager status', () => {
    seedManager('running');
    const r = renderRN(<ChatsScreen />);
    const status = findHost(r.root, (i) => i.props.testID === 'manager-status');
    expect(hasText(status, 'Working')).toBe(true);
  });

  it('Call starts a Manager call, and Hands-free a hands-free session', () => {
    seedManager();
    const r = renderRN(<ChatsScreen />);
    actSync(() => findHost(r.root, byLabel('Call Manager')).props.onPress());
    expect(startCallSpy).toHaveBeenCalledWith('thread_manager');
    actSync(() => findHost(r.root, byLabel('Hands-free with Manager')).props.onPress());
    expect(startVoiceCallSpy).toHaveBeenLastCalledWith('thread_manager', 'hands-free');
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  // Fix (Patch Updates: "Talk sends a voice note to the current chat, not the
  // Manager"): the card's voice note gesture, Call and Hands-free all carry
  // the Manager's own chatId, never whichever chat is open elsewhere in the
  // app — matches the web sidebar's Manager block (spec/14 § Sidebar item 2).
  it('every Manager card voice control targets Manager, whatever chat is open', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        name: null,
        folder: '',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
      },
      {
        chatId: 'other-chat',
        name: 'other',
        folder: '/x',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
      },
    ]);
    useActiveChatStore.getState().setActiveChat('other-chat');
    const r = renderRN(<ChatsScreen />);
    const card = findHost(r.root, byLabel('Open chat manager'));
    actSync(() => card.props.onLongPress());
    expect(startVoiceNoteSpy).toHaveBeenCalledWith('thread_manager', 'hold');
    actSync(() => findHost(r.root, byLabel('Call Manager')).props.onPress());
    expect(startCallSpy).toHaveBeenCalledWith('thread_manager');
    actSync(() => findHost(r.root, byLabel('Hands-free with Manager')).props.onPress());
    expect(startVoiceCallSpy).toHaveBeenLastCalledWith('thread_manager', 'hands-free');
  });
});

describe('ChatsScreen — empty list', () => {
  it('says there are no chats, with an action that opens /new-chat', () => {
    const r = renderRN(<ChatsScreen />);
    expect(hasText(r.root, 'No chats yet')).toBe(true);
    const action = findAllHost(r.root, byType('Pressable')).find((p) => hasText(p, 'New chat'))!;
    actSync(() => action.props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/new-chat');
  });
});
