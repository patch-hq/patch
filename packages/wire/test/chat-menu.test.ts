import { describe, expect, it } from 'vitest';
import { SPECIAL_THREAD_IDS } from '../src/index.js';
import { chatMenuItems, type ChatMenuState } from '../src/chat-menu.js';

const PLAIN: ChatMenuState = {
  pinned: false,
  snoozed: false,
  hidden: false,
  archived: false,
  active: true,
  disabled: false,
  noTasks: false,
  hasThreads: false,
};
const ids = (chatId: string, over: Partial<ChatMenuState> = {}): string[] =>
  chatMenuItems(chatId, { ...PLAIN, ...over }).map((i) => i.id);

describe('chatMenuItems', () => {
  it('a regular chat gets the lifecycle set in order, Delete last', () => {
    expect(ids('c1')).toEqual([
      'rename',
      'tools',
      'context',
      'goal',
      'wake',
      'zen',
      'copy-id',
      'pin',
      'snooze',
      'snooze-until-done',
      'hide',
      'archive',
      'move',
      'delete',
    ]);
  });

  it('tasks and threads appear only when there is something to add or open', () => {
    expect(ids('c1')).not.toContain('tasks');
    expect(ids('c1', { noTasks: true })).toContain('tasks');
    expect(ids('c1', { hasThreads: true })).toContain('threads');
  });

  it('a snoozed chat offers Unsnooze and no snooze-until-done; a hidden one Show, not Hide', () => {
    const snoozed = chatMenuItems('c1', { ...PLAIN, snoozed: true });
    expect(snoozed.find((i) => i.id === 'snooze')?.label).toBe('Unsnooze');
    expect(snoozed.map((i) => i.id)).not.toContain('snooze-until-done');
    const hidden = ids('c1', { hidden: true });
    expect(hidden).toContain('show');
    expect(hidden).not.toContain('hide');
  });

  it('an archived chat is not offered Hide', () => {
    expect(ids('c1', { active: false, archived: true })).not.toContain('hide');
  });

  it('the Manager can be cleared and moved but not renamed, disabled or archived', () => {
    expect(ids(SPECIAL_THREAD_IDS.manager)).toEqual([
      'tools',
      'context',
      'goal',
      'wake',
      'zen',
      'copy-id',
      'clear-context',
      'move',
    ]);
  });
});

describe('chatMenuItems sections', () => {
  it('each item names its section, and Delete is on its own', () => {
    const items = chatMenuItems('c1', { ...PLAIN, noTasks: true });
    const sections = items.map((i) => i.section).filter((s, n, all) => s !== all[n - 1]);
    expect(sections).toEqual(['open', 'info', 'lifecycle', 'danger']);
    expect(items.filter((i) => i.section === 'danger').map((i) => i.id)).toEqual(['delete']);
  });
});
