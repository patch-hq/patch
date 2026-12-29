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
  hasGoal: false,
  noTasks: false,
  hasThreads: false,
};
const ids = (chatId: string, over: Partial<ChatMenuState> = {}): string[] =>
  chatMenuItems(chatId, { ...PLAIN, ...over }).map((i) => i.id);

describe('chatMenuItems', () => {
  it('offers to edit a goal that is set, and to set one that is not', () => {
    const goal = (hasGoal: boolean) =>
      chatMenuItems('c1', { ...PLAIN, hasGoal }).find((i) => i.id === 'goal')?.label;
    expect(goal(false)).toBe('Set goal…');
    expect(goal(true)).toBe('Edit goal');
  });

  it('a regular chat gets the lifecycle set in order, Delete last', () => {
    expect(ids('c1')).toEqual([
      'rename',
      'tools',
      'context',
      'goal',
      'wake',
      'zen',
      'copy-link',
      'copy-id',
      'pin',
      'snooze',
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

  it('a snoozed chat offers Unsnooze; a hidden one Show, not Hide', () => {
    const snoozed = chatMenuItems('c1', { ...PLAIN, snoozed: true });
    expect(snoozed.find((i) => i.id === 'snooze')?.label).toBe('Unsnooze');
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
      'copy-link',
      'copy-id',
      'clear-context',
      'move',
    ]);
  });
});

describe('Untrust folder', () => {
  it('is offered only where the host says it would take effect', () => {
    const ids = (canUntrustFolder: boolean) =>
      chatMenuItems('c1', { ...PLAIN, canUntrustFolder }).map((i) => i.id);
    expect(ids(true)).toContain('untrust-folder');
    expect(ids(false)).not.toContain('untrust-folder');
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
