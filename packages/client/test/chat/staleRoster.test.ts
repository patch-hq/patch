// A roster fetched before a hide / snooze lands after it must not undo it.
// Hide and snooze bump `lastUpdated`, which is how the store tells the two apart.

import { describe, it, expect, beforeEach } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { useChatStore } from '../../src/index.js';

import type { RowInput } from '../../src/index.js';

const ENTRY: RowInput = {
  chatId: 'c1',
  name: 'Chat',
  hostId: 'd1',
  folder: '/f',
  chatStatus: { state: 'idle', since: 0 },
  permissionMode: 'auto',
  status: 'active',
  pinned: false,
  pinnedAt: null,
  lastUpdated: 100,
  lastActivityAt: 100,
  pendingWake: null,
  snoozedUntil: null,
  hidden: false,
};

const chat = () => useChatStore.getState().chats['c1']!;

beforeEach(() => {
  useChatStore.getState()._reset();
  useChatStore.getState().hydrate([ENTRY]);
});

describe('stale roster after hide / snooze', () => {
  it('a local hide survives a roster taken before it', () => {
    useChatStore.getState().patchRow('c1', { hidden: true, lastUpdated: chat().lastUpdated + 1 });
    useChatStore.getState().hydrate([ENTRY]);
    expect(chat().hidden).toBe(true);
  });

  it('a local snooze survives a roster taken before it', () => {
    useChatStore
      .getState()
      .patchRow('c1', { snoozedUntil: 9_999_999_999_999, lastUpdated: chat().lastUpdated + 1 });
    useChatStore.getState().hydrate([ENTRY]);
    expect(chat().snoozedUntil).toBe(9_999_999_999_999);
  });

  it('a hide from another surface survives a roster taken before it', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'c1',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'auto',
      lastUpdated: 101,
      lastActivityAt: 101,
      hidden: true,
    } as WireEvent);
    useChatStore.getState().hydrate([ENTRY]);
    expect(chat().hidden).toBe(true);
  });

  it('a newer roster still wins', () => {
    useChatStore.getState().patchRow('c1', { hidden: true, lastUpdated: chat().lastUpdated + 1 });
    useChatStore.getState().hydrate([{ ...ENTRY, lastUpdated: 500, hidden: false }]);
    expect(chat().hidden).toBe(false);
  });

  it('the host confirming a hide is applied after the local one', () => {
    useChatStore.getState().patchRow('c1', { hidden: true, lastUpdated: chat().lastUpdated + 1 });
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'c1',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'auto',
      lastUpdated: 101,
      lastActivityAt: 101,
      hidden: false,
    } as WireEvent);
    expect(chat().hidden).toBe(false);
  });
});

describe('snoozeShown — a snoozed chat that needs the user', () => {
  const state = (extra: object, lastUpdated: number): void =>
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'c1',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'auto',
      lastUpdated,
      ...extra,
    } as WireEvent);

  it('lands from chat.state, is kept when a frame omits it, and clears when sent false', () => {
    state({ snoozedUntil: 9_999_999_999_999, snoozeShown: true }, 101);
    expect(chat().snoozeShown).toBe(true);
    state({}, 102);
    expect(chat().snoozeShown).toBe(true);
    state({ snoozeShown: false }, 103);
    expect(chat().snoozeShown).toBe(false);
  });

  it('comes from the roster row, and a roster taken before a newer state does not undo it', () => {
    useChatStore.getState().hydrate([{ ...ENTRY, snoozeShown: true }]);
    expect(chat().snoozeShown).toBe(true);
    state({ snoozeShown: false }, 101);
    useChatStore.getState().hydrate([{ ...ENTRY, snoozeShown: true }]);
    expect(chat().snoozeShown).toBe(false);
  });
});
