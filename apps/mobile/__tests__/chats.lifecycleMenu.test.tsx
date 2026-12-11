// The ⋯ menu (spec/15 ## Chats tab § Lifecycle menu): desktop's lifecycle row as five
// tiles under the header; tapping one opens its screen, tapping outside closes.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, findHost, findAllHost, byTestId, hasText, actSync } from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { LIFECYCLE_KINDS, LIFECYCLE_SCREENS } from '../src/lib/lifecycleScreens';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({
  api: { listChatFolders: vi.fn().mockResolvedValue({ folders: [] }) },
}));

beforeEach(() => {
  __clearAllMmkv();
  useChatStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connected',
    daemon: 'online',
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
});

const open = (r: ReturnType<typeof renderRN>): void =>
  actSync(() => findHost(r.root, byTestId('chats-menu-button')).props.onPress());

describe('lifecycle table', () => {
  it('is desktop’s order: Hidden, Archived, Snoozed, Deleted, Automations', () => {
    expect(LIFECYCLE_KINDS.map((k) => LIFECYCLE_SCREENS[k].title)).toEqual([
      'Hidden',
      'Archived',
      'Snoozed',
      'Deleted',
      'Automations',
    ]);
  });

  it('pages every screen but Snoozed, which the roster already holds', () => {
    expect(LIFECYCLE_KINDS.filter((k) => LIFECYCLE_SCREENS[k].paged === undefined)).toEqual([
      'snoozed',
    ]);
  });
});

describe('the ⋯ menu', () => {
  it('is closed until the header’s ⋯ is pressed, and draws five labelled tiles, no counts', () => {
    const r = renderRN(<ChatsScreen />);
    expect(findAllHost(r.root, byTestId('lifecycle-menu'))).toHaveLength(0);
    open(r);
    const menu = findHost(r.root, byTestId('lifecycle-menu'));
    for (const kind of LIFECYCLE_KINDS) {
      const tile = findHost(menu, byTestId(`lifecycle-tile-${kind}`));
      expect(hasText(tile, LIFECYCLE_SCREENS[kind].title)).toBe(true);
      expect(/\d/.test(tile.children.map(String).join(''))).toBe(false);
    }
  });

  it('the ⋯ toggles it', () => {
    const r = renderRN(<ChatsScreen />);
    open(r);
    open(r);
    expect(findAllHost(r.root, byTestId('lifecycle-menu'))).toHaveLength(0);
  });

  it.each(LIFECYCLE_KINDS)('the %s tile opens its screen and closes the menu', (kind) => {
    const r = renderRN(<ChatsScreen />);
    open(r);
    actSync(() => findHost(r.root, byTestId(`lifecycle-tile-${kind}`)).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith(`/lifecycle/${kind}`);
    expect(findAllHost(r.root, byTestId('lifecycle-menu'))).toHaveLength(0);
  });

  it('tapping outside closes it without going anywhere', () => {
    const r = renderRN(<ChatsScreen />);
    open(r);
    actSync(() => findHost(r.root, byTestId('lifecycle-scrim')).props.onPress());
    expect(findAllHost(r.root, byTestId('lifecycle-menu'))).toHaveLength(0);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('has replaced the header’s Archive and Drafts buttons', () => {
    const r = renderRN(<ChatsScreen />);
    expect(findAllHost(r.root, byTestId('chats-archived-button'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('chats-drafts-button'))).toHaveLength(0);
  });
});
