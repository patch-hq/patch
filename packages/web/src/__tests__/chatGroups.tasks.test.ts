// groupByTasks / effectiveGrouping — spec/14 § Tasks view.

import { describe, it, expect } from 'vitest';
import { effectiveGrouping, groupByTasks, type FolderGroup } from '../lib/chatGroups.js';
import type { ChatRow } from '../stores/types.js';

function row(overrides: Partial<ChatRow> = {}): ChatRow {
  const merged = {
    chatId: 'c1',
    hostId: 'd1',
    permissionMode: 'bypassPermissions',
    name: 'a chat',
    folder: '~/proj',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastUserActivity: 0,
    lastReadSeq: 0,
    lastSeq: 0,
    preview: null,
    goal: null,
    goalProgress: null,
    lastGoal: null,
    reminder: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    pendingPermissions: [],
    pendingWake: null,
    todos: [],
    snoozedUntil: null,
    jobId: null,
    ...overrides,
  } as ChatRow;
  // Most of this suite's fixtures only ever set `lastUpdated` — they predate
  // `lastUserActivity` and are testing something else entirely (lifecycle,
  // filters, selection). Mirroring it onto `lastUserActivity` by default
  // keeps every one of those recency-ordered fixtures sorting exactly as it
  // did; a test that cares about the two diverging sets
  // `lastUserActivity` explicitly, which wins over the mirror.
  if (overrides.lastUpdated !== undefined && overrides.lastUserActivity === undefined) {
    merged.lastUserActivity = overrides.lastUpdated;
  }
  return merged;
}

const areas = [
  { id: 'home', name: 'Home' },
  { id: 'work', name: 'Work' },
];
const tasks = [
  { id: 't-veg', areaId: 'home', name: 'Veg', chatIds: ['a', 'b', 'gone'] },
  { id: 't-empty', areaId: 'home', name: 'Empty', chatIds: [] },
  { id: 't-pr', areaId: 'work', name: 'PR', chatIds: ['p'] },
];
const folder = (rows: ChatRow[]): FolderGroup => ({
  key: 'k',
  hostId: 'd1',
  folder: '/x',
  rows,
  snoozed: [],
});

describe('groupByTasks', () => {
  it('draws areas and tasks in the server order, chats in list order, the rest Unsorted', () => {
    const v = groupByTasks(
      [],
      [folder([row({ chatId: 'b' }), row({ chatId: 'x' }), row({ chatId: 'a' })])],
      areas,
      tasks,
    );
    expect(v.areas.map((a) => a.name)).toEqual(['Home', 'Work']);
    expect(v.areas[0]?.tasks.map((t) => t.name)).toEqual(['Veg', 'Empty']);
    expect(v.areas[0]?.tasks[0]?.rows.map((r) => r.chatId)).toEqual(['b', 'a']);
    expect(v.areas[0]?.tasks[1]?.rows).toEqual([]);
    expect(v.areas[1]?.tasks[0]?.rows).toEqual([]);
    expect(v.unsorted.map((r) => r.chatId)).toEqual(['x']);
  });

  it('a chat id the list does not hold is simply not drawn', () => {
    const v = groupByTasks([], [folder([row({ chatId: 'a' })])], areas, tasks);
    expect(v.areas[0]?.tasks[0]?.rows.map((r) => r.chatId)).toEqual(['a']);
  });

  it('a pinned chat in a task is drawn under it and leaves Pinned; one in no task stays pinned, not Unsorted', () => {
    const pinnedIn = row({ chatId: 'p', pinned: true });
    const pinnedOut = row({ chatId: 'q', pinned: true });
    const v = groupByTasks([pinnedOut, pinnedIn], [folder([row({ chatId: 'a' })])], areas, tasks);
    expect(v.pinnedInTask).toEqual(new Set(['p']));
    expect(v.areas[1]?.tasks[0]?.rows.map((r) => r.chatId)).toEqual(['p']);
    expect(v.unsorted).toEqual([]);
  });

  it('pinned rows lead the rows of their task', () => {
    const v = groupByTasks(
      [row({ chatId: 'b', pinned: true })],
      [folder([row({ chatId: 'a' })])],
      areas,
      tasks,
    );
    expect(v.areas[0]?.tasks[0]?.rows.map((r) => r.chatId)).toEqual(['b', 'a']);
  });

  it('with no areas the view is Unsorted only', () => {
    const v = groupByTasks([], [folder([row({ chatId: 'a' })])], [], []);
    expect(v.areas).toEqual([]);
    expect(v.unsorted).toHaveLength(1);
  });
});

describe('effectiveGrouping', () => {
  it('draws projects when tasks is stored but the switch is off, and keeps everything else', () => {
    expect(effectiveGrouping('tasks', false)).toBe('project');
    expect(effectiveGrouping('tasks', true)).toBe('tasks');
    expect(effectiveGrouping('status', false)).toBe('status');
    expect(effectiveGrouping('project', true)).toBe('project');
  });
});
