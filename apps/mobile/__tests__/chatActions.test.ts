// The chat-detail ⋯ menu (spec/15 ## Chat detail) — desktop parity: New chat,
// Call, Tools, Documents, Pin, Snooze, Archive, Disable, Clear context, Delete last, each
// only where it applies. The raw wire event log is NOT reachable from the
// chat view.

import { describe, it, expect, vi } from 'vitest';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { chatKebabItems as kebabItems, openNewChatHere } from '../src/lib/chatActions';
import { useUiStore } from '../src/stores/uiStore';
import type { ChatRow } from '../src/stores/types';

type KebabState = Parameters<typeof kebabItems>[1];
const chatKebabItems = (chatId: string, state: KebabState): string[] =>
  kebabItems(chatId, state).map((i) => i.label);

const PLAIN = { pinned: false, snoozed: false, archived: false, hidden: false, disabled: false };

describe('chatKebabItems', () => {
  it('offers Add tasks only while the chat has no list', () => {
    expect(chatKebabItems('01HXREGULARCHATID', { ...PLAIN, noTasks: true })).toContain('Add tasks');
    expect(chatKebabItems('01HXREGULARCHATID', PLAIN)).not.toContain('Add tasks');
  });

  it('a regular chat: New chat, Tools, Documents, Pin, Snooze, Archive, Delete — Delete last', () => {
    const items = chatKebabItems('01HXREGULARCHATID', PLAIN);
    expect(items).toEqual([
      'New chat',
      'Tools',
      'Documents',
      'Set goal…',
      'Loop or wake…',
      'Read everything aloud',
      'Copy chat ID',
      'Pin',
      'Snooze…',
      'Snooze until done',
      'Hide',
      'Archive',
      'Move to…',
      'Delete',
    ]);
    expect(items).not.toContain('Disable');
  });

  it('a pinned / snoozed / archived chat flips each toggle to its undo', () => {
    expect(
      chatKebabItems('01HXREGULARCHATID', {
        ...PLAIN,
        pinned: true,
        snoozed: true,
        archived: true,
      }),
    ).toEqual([
      'New chat',
      'Tools',
      'Documents',
      'Set goal…',
      'Loop or wake…',
      'Read everything aloud',
      'Copy chat ID',
      'Unpin',
      'Unsnooze',
      'Unarchive',
      'Move to…',
      'Delete',
    ]);
  });

  it('a hidden chat offers Show ahead of the lifecycle toggles (spec/04 § Hidden)', () => {
    expect(chatKebabItems('01HXREGULARCHATID', { ...PLAIN, hidden: true })).toEqual([
      'New chat',
      'Tools',
      'Documents',
      'Set goal…',
      'Loop or wake…',
      'Read everything aloud',
      'Copy chat ID',
      'Show chat',
      'Pin',
      'Snooze…',
      'Snooze until done',
      'Archive',
      'Move to…',
      'Delete',
    ]);
  });

  it('offers Threads only while the chat has side threads', () => {
    expect(chatKebabItems('01HXREGULARCHATID', { ...PLAIN, hasThreads: true })).toContain(
      'Threads',
    );
    expect(chatKebabItems('01HXREGULARCHATID', PLAIN)).not.toContain('Threads');
  });

  it('a snoozed chat offers no Snooze until done, an archived one no Hide', () => {
    const snoozed = chatKebabItems('01HXREGULARCHATID', { ...PLAIN, snoozed: true });
    expect(snoozed).not.toContain('Snooze until done');
    const archived = chatKebabItems('01HXREGULARCHATID', { ...PLAIN, archived: true });
    expect(archived).not.toContain('Hide');
  });

  it('Manager: New chat, Tools, Documents, Clear context — never Pin/Snooze/Archive/Delete', () => {
    expect(chatKebabItems(SPECIAL_THREAD_IDS.manager, { ...PLAIN, pinned: true })).toEqual([
      'New chat',
      'Tools',
      'Documents',
      'Set goal…',
      'Loop or wake…',
      'Read everything aloud',
      'Copy chat ID',
      'Clear context',
    ]);
  });

  it('a disabled Manager offers neither Enable nor Disable: Auto manager is the switch', () => {
    const items = chatKebabItems(SPECIAL_THREAD_IDS.manager, { ...PLAIN, disabled: true });
    expect(items).not.toContain('Enable');
    expect(items).not.toContain('Disable');
  });

  it('never offers "Design a change to Chat" for any chat', () => {
    for (const id of ['01HXREGULARCHATID', SPECIAL_THREAD_IDS.manager]) {
      expect(chatKebabItems(id, PLAIN)).not.toContain('Design a change to Chat');
    }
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

  it('a chat with no host yet says so instead of guessing one', () => {
    const router = { push: vi.fn() };
    openNewChatHere(router, 'c1', { hostId: '', folder: '/p/one' } as ChatRow);
    expect(router.push).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});

describe('chatKebabItems sections', () => {
  const sectionsOf = (state: Parameters<typeof kebabItems>[1]): string[] =>
    kebabItems('01HXREGULARCHATID', state).map((i) => i.section);

  it('keeps each section contiguous, in the order the menu draws them', () => {
    const seen = sectionsOf({ ...PLAIN, noTasks: true, readRate: 1 }).filter(
      (s, i, all) => s !== all[i - 1],
    );
    expect(seen).toEqual(['open', 'info', 'lifecycle', 'danger']);
  });

  it('puts Delete alone in its own section and the reading controls beside Copy chat ID', () => {
    const items = kebabItems('01HXREGULARCHATID', { ...PLAIN, readRate: 1 });
    const inSection = (s: string): string[] =>
      items.filter((i) => i.section === s).map((i) => i.id);
    expect(inSection('danger')).toEqual(['delete']);
    expect(inSection('info')).toEqual(['read-all', 'read-speed', 'copy-id']);
  });
});
