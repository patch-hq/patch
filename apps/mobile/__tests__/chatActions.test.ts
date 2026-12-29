// The chat-detail ⋯ menu (spec/15 ## Chat detail): Talk, Open and This chat,
// each item only where it applies, Delete last. The raw wire event log is NOT
// reachable from the chat view.

import { describe, it, expect, vi } from 'vitest';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import {
  chatKebabItems as kebabItems,
  KEBAB_HEADINGS,
  openNewChatHere,
} from '../src/lib/chatActions';
import { useUiStore } from '../src/stores/uiStore';
import { type ChatRow } from '@patch/client';

type KebabState = Parameters<typeof kebabItems>[1];
const chatKebabItems = (chatId: string, state: KebabState): string[] =>
  kebabItems(chatId, state).map((i) => i.label);

const PLAIN = {
  pinned: false,
  snoozed: false,
  archived: false,
  hidden: false,
  disabled: false,
  readAloud: true,
};

describe('chatKebabItems', () => {
  it('offers Add tasks only while the chat has no list', () => {
    expect(chatKebabItems('01HXREGULARCHATID', { ...PLAIN, noTasks: true })).toContain('Add tasks');
    expect(chatKebabItems('01HXREGULARCHATID', PLAIN)).not.toContain('Add tasks');
  });

  it('a regular chat: Talk, Open, then This chat with Delete last', () => {
    const items = chatKebabItems('01HXREGULARCHATID', PLAIN);
    expect(items).toEqual([
      'Read aloud',
      'Open a file',
      'Find in chat',
      'New chat',
      'Tools',
      'What the agent received',
      'Set goal…',
      'Loop or wake…',
      'Copy link',
      'Snooze…',
      'Archive',
      'Move to…',
      'Delete',
    ]);
    expect(items).not.toContain('Disable');
  });

  it('leaves Pin, Hide, Show, Copy chat ID and reading speed off the phone menu', () => {
    for (const state of [PLAIN, { ...PLAIN, hidden: true }, { ...PLAIN, pinned: true }]) {
      const items = chatKebabItems('01HXREGULARCHATID', state);
      for (const gone of [
        'Pin',
        'Unpin',
        'Hide',
        'Show chat',
        'Copy chat ID',
        'Video call',
        'Hands-free',
        'Voice settings',
      ]) {
        expect(items).not.toContain(gone);
      }
      expect(items.some((l) => l.startsWith('Reading speed'))).toBe(false);
    }
  });

  it('a snoozed / archived chat flips each toggle to its undo', () => {
    const items = chatKebabItems('01HXREGULARCHATID', { ...PLAIN, snoozed: true, archived: true });
    expect(items).toContain('Unsnooze');
    expect(items).toContain('Unarchive');
  });

  it('ticks Read aloud while everything is read aloud', () => {
    const readAloud = (readAll: boolean): boolean | undefined =>
      kebabItems('01HXREGULARCHATID', { ...PLAIN, readAll }).find((i) => i.id === 'read-all')
        ?.selected;
    expect(readAloud(true)).toBe(true);
    expect(readAloud(false)).toBe(false);
  });

  it('offers Read aloud only while the feature is on', () => {
    expect(chatKebabItems('01HXREGULARCHATID', PLAIN)).toContain('Read aloud');
    expect(chatKebabItems('01HXREGULARCHATID', { ...PLAIN, readAloud: false })).not.toContain(
      'Read aloud',
    );
  });

  it('offers Threads only while the chat has side threads', () => {
    expect(chatKebabItems('01HXREGULARCHATID', { ...PLAIN, hasThreads: true })).toContain(
      'Threads',
    );
    expect(chatKebabItems('01HXREGULARCHATID', PLAIN)).not.toContain('Threads');
  });

  it('Manager: its settings and Auto-notify, Clear context — never Snooze/Archive/Delete', () => {
    expect(
      chatKebabItems(SPECIAL_THREAD_IDS.manager, { ...PLAIN, pinned: true, autoNotify: true }),
    ).toEqual([
      'Read aloud',
      'Open a file',
      'Find in chat',
      'New chat',
      'Tools',
      'Manager settings',
      'What the agent received',
      'Set goal…',
      'Loop or wake…',
      'Copy link',
      'Clear context',
      'Move to…',
      'Auto-notify',
    ]);
  });

  it('a disabled Manager offers neither Enable nor Disable: Auto manager is the switch', () => {
    const items = chatKebabItems(SPECIAL_THREAD_IDS.manager, { ...PLAIN, disabled: true });
    expect(items).not.toContain('Enable');
    expect(items).not.toContain('Disable');
  });

  it('never offers a "View event log" entry for any chat', () => {
    for (const id of ['01HXREGULARCHATID', SPECIAL_THREAD_IDS.manager]) {
      expect(chatKebabItems(id, PLAIN)).not.toContain('View event log');
    }
  });
});

describe('openNewChatHere', () => {
  const row = { hostId: 'h1', folder: '/p/one' } as ChatRow;

  it("opens the new-chat screen on the chat's host and folder, with the model when given", () => {
    const router = { push: vi.fn() };
    openNewChatHere(router, 'c1', row);
    openNewChatHere(router, 'c1', row, 'openai/gpt-5');
    expect(router.push).toHaveBeenNthCalledWith(1, {
      pathname: '/new-chat',
      params: { hostId: 'h1', folder: '/p/one' },
    });
    expect(router.push).toHaveBeenNthCalledWith(2, {
      pathname: '/new-chat',
      params: { hostId: 'h1', folder: '/p/one', model: 'openai/gpt-5' },
    });
  });

  it('a special thread opens the screen on its usual default', () => {
    const router = { push: vi.fn() };
    openNewChatHere(router, SPECIAL_THREAD_IDS.manager, row);
    expect(router.push).toHaveBeenCalledWith('/new-chat');
  });

  it('a chat the phone holds no row for says so instead of guessing a host', () => {
    const router = { push: vi.fn() };
    openNewChatHere(router, 'c1', undefined);
    expect(router.push).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});

describe('chatKebabItems sections', () => {
  it('keeps each section contiguous, in the order the menu draws them', () => {
    const seen = kebabItems('01HXREGULARCHATID', { ...PLAIN, noTasks: true, hasThreads: true })
      .map((i) => i.section)
      .filter((s, i, all) => s !== all[i - 1]);
    expect(seen).toEqual(['talk', 'open', 'chat']);
    expect(seen.map((s) => KEBAB_HEADINGS[s])).toEqual(['Talk', 'Open', 'This chat']);
  });

  it('puts Delete last', () => {
    expect(kebabItems('01HXREGULARCHATID', PLAIN).at(-1)?.id).toBe('delete');
  });
});
