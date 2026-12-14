// lib/tasksGrouping.ts — the Tasks grouping's layout (spec/15 § Tasks grouping).

import { describe, it, expect } from 'vitest';
import { buildTaskEntries, type TasksListInput } from '../src/lib/tasksGrouping';

const areas = [
  { id: 'home', name: 'Home' },
  { id: 'work', name: 'Work' },
];
const tasks = [
  { id: 'veg', areaId: 'home', name: 'Veg patch', chatIds: ['c2', 'c1'] },
  { id: 'boiler', areaId: 'home', name: 'Boiler', chatIds: ['c3'] },
  { id: 'sheet', areaId: 'work', name: 'Timesheet', chatIds: [] },
];

function input(over: Partial<TasksListInput> = {}): TasksListInput {
  return {
    areas,
    tasks,
    loaded: true,
    loadError: null,
    chatIds: ['c1', 'c2', 'c3', 'c4'],
    areaOpen: () => true,
    unsortedOpen: true,
    ticked: {},
    addingIn: null,
    narrowed: false,
    ...over,
  };
}

const kinds = (i: TasksListInput): string[] =>
  buildTaskEntries(i).map((e) => {
    switch (e.kind) {
      case 'area':
        return `area:${e.area.id}`;
      case 'task':
        return `task:${e.task.id}:${e.count}`;
      case 'task-chat':
        return `chat:${e.chatId}`;
      case 'task-empty':
        return `empty:${e.task.id}`;
      case 'unsorted-chat':
        return `loose:${e.chatId}`;
      default:
        return e.kind;
    }
  });

describe('buildTaskEntries', () => {
  it('lays out areas, tasks, their chats, a New task line per area, New area, then Unsorted last', () => {
    expect(kinds(input())).toEqual([
      'area:home',
      'task:veg:2',
      'chat:c1',
      'chat:c2',
      'task:boiler:1',
      'chat:c3',
      'new-task',
      'area:work',
      'task:sheet:0',
      'empty:sheet',
      'new-task',
      'new-area',
      'unsorted',
      'loose:c4',
    ]);
  });

  it('keeps a task’s chats in the list’s own order, not the order they were filed', () => {
    const chats = kinds(input()).filter((k) => k.startsWith('chat:'));
    expect(chats).toEqual(['chat:c1', 'chat:c2', 'chat:c3']);
  });

  it('draws only chats the list is showing: an archived or hidden chat keeps its task but is not here', () => {
    const out = kinds(input({ chatIds: ['c1', 'c4'] }));
    expect(out).toContain('task:veg:1');
    expect(out).not.toContain('chat:c2');
    expect(out).toContain('empty:boiler');
  });

  it('a closed area hides its tasks but keeps its header', () => {
    const out = kinds(input({ areaOpen: (id) => id !== 'home' }));
    expect(out).toContain('area:home');
    expect(out).not.toContain('task:veg:2');
    expect(out).toContain('area:work');
  });

  it('reports each area’s open state and task count on its header', () => {
    const e = buildTaskEntries(input({ areaOpen: (id) => id !== 'home' }));
    expect(e[0]).toMatchObject({ kind: 'area', open: false, count: 2 });
  });

  it('a ticked task marks itself and its chats, and drops the New chat line', () => {
    const out = buildTaskEntries(input({ ticked: { veg: true, sheet: true } }));
    expect(out.find((e) => e.kind === 'task' && e.task.id === 'veg')).toMatchObject({
      ticked: true,
    });
    expect(out.filter((e) => e.kind === 'task-chat' && e.ticked)).toHaveLength(2);
    expect(out.some((e) => e.kind === 'task-empty')).toBe(false);
  });

  it('opens the inline add field in place of its area’s New task line only', () => {
    const out = kinds(input({ addingIn: 'home' }));
    const i = out.indexOf('add-task');
    expect(out[i - 1]).toBe('chat:c3');
    expect(out[i + 1]).toBe('area:work');
    expect(out.filter((k) => k === 'new-task')).toHaveLength(1);
  });

  it('a closed area has no New task line', () => {
    const out = kinds(input({ areaOpen: () => false }));
    expect(out).not.toContain('new-task');
  });

  it('opens a drop slot where a drag would land', () => {
    const slotAt = (drag: NonNullable<TasksListInput['drag']>): string[] =>
      kinds(input({ drag })).map((k) => (k === 'drop-slot' ? '[slot]' : k));
    // Chat into a task: the end of its chats; that block's last row stops being last.
    const chat = buildTaskEntries(
      input({
        drag: { kind: 'chat', label: 'x', target: { kind: 'chat-into', taskId: 'boiler' } },
      }),
    );
    const iSlot = chat.findIndex((e) => e.kind === 'drop-slot');
    expect(chat[iSlot - 1]).toMatchObject({ kind: 'task-chat', chatId: 'c3', last: false });
    // Task before another task, or at the end of its area.
    expect(
      slotAt({
        kind: 'task',
        label: 'x',
        target: { kind: 'task-place', areaId: 'home', beforeId: 'boiler' },
      }),
    ).toContain('[slot]');
    const end = slotAt({
      kind: 'task',
      label: 'x',
      target: { kind: 'task-place', areaId: 'work', beforeId: null },
    });
    expect(end.slice(end.indexOf('[slot]'))).toEqual([
      '[slot]',
      'new-task',
      'new-area',
      'unsorted',
      'loose:c4',
    ]);
    // Area before another area.
    const area = slotAt({
      kind: 'area',
      label: 'x',
      target: { kind: 'area-place', beforeId: 'work' },
    });
    expect(area[area.indexOf('[slot]') + 1]).toBe('area:work');
    // No target, no slot.
    expect(slotAt({ kind: 'task', label: 'x', target: null })).not.toContain('[slot]');
  });

  it('keeps Unsorted on the list while a chat is dragged, so there is somewhere to drop it', () => {
    const out = kinds(
      input({
        chatIds: ['c1'],
        drag: { kind: 'chat', label: 'x', target: { kind: 'chat-into', taskId: null } },
      }),
    );
    expect(out.slice(-2)).toEqual(['unsorted', 'drop-slot']);
  });

  it('collapses Unsorted to its header', () => {
    const out = kinds(input({ unsortedOpen: false }));
    expect(out.at(-1)).toBe('unsorted');
  });

  it('has no Unsorted when everything is filed', () => {
    expect(kinds(input({ chatIds: ['c1'] })).includes('unsorted')).toBe(false);
  });

  it('says it is loading before the first state', () => {
    expect(kinds(input({ loaded: false }))).toEqual(['tasks-loading']);
  });

  it('shows the load error in place of the list', () => {
    const out = buildTaskEntries(input({ loadError: 'unreadable' }));
    expect(out).toEqual([{ kind: 'tasks-error', message: 'unreadable' }]);
  });

  it('narrowed by a search or filter: empty tasks, empty areas and New area step aside', () => {
    const out = kinds(input({ narrowed: true, chatIds: ['c3', 'c4'] }));
    expect(out).toEqual(['area:home', 'task:boiler:1', 'chat:c3', 'unsorted', 'loose:c4']);
  });
});
