// The chat-detail ⋯ menu (spec/15 ## Chat detail) — desktop parity: New chat,
// Call, Tools, Documents, Pin, Snooze, Archive, Disable, Clear context, Delete last, each
// only where it applies. The raw wire event log is NOT reachable from the
// chat view.

import { describe, it, expect } from 'vitest';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { chatKebabItems as kebabItems } from '../src/lib/chatActions';

type KebabState = Parameters<typeof kebabItems>[1];
const chatKebabItems = (chatId: string, state: KebabState): string[] =>
  kebabItems(chatId, state).map((i) => i.label);

const PLAIN = { pinned: false, snoozed: false, archived: false, hidden: false, disabled: false };

describe('chatKebabItems', () => {
  it('offers Add tasks only while the chat has no list', () => {
    expect(chatKebabItems('01HXREGULARCHATID', { ...PLAIN, noTasks: true })).toContain('Add tasks');
    expect(chatKebabItems('01HXREGULARCHATID', PLAIN)).not.toContain('Add tasks');
  });

  it('a regular chat: New chat, Call, Tools, Documents, Pin, Snooze, Archive, Delete — Delete last', () => {
    const items = chatKebabItems('01HXREGULARCHATID', PLAIN);
    expect(items).toEqual([
      'New chat',
      'Read everything aloud',
      'Call',
      'Tools',
      'Documents',
      'Loop or wake…',
      'Pin chat',
      'Snooze…',
      'Archive chat',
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
      'Read everything aloud',
      'Call',
      'Tools',
      'Documents',
      'Loop or wake…',
      'Unpin chat',
      'Unsnooze',
      'Unarchive chat',
      'Move to…',
      'Delete',
    ]);
  });

  it('a hidden chat offers Show ahead of the lifecycle toggles (spec/04 § Hidden)', () => {
    expect(chatKebabItems('01HXREGULARCHATID', { ...PLAIN, hidden: true })).toEqual([
      'New chat',
      'Read everything aloud',
      'Call',
      'Tools',
      'Documents',
      'Loop or wake…',
      'Show chat',
      'Pin chat',
      'Snooze…',
      'Archive chat',
      'Move to…',
      'Delete',
    ]);
  });

  it('Manager: New chat, Call, Tools, Documents, Clear context — never Pin/Snooze/Archive/Delete', () => {
    expect(chatKebabItems(SPECIAL_THREAD_IDS.manager, { ...PLAIN, pinned: true })).toEqual([
      'New chat',
      'Read everything aloud',
      'Call',
      'Tools',
      'Documents',
      'Loop or wake…',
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
