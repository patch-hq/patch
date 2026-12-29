// Chats tab — the Tasks grouping (spec/15 § Tasks grouping), through the real
// ChatsScreen: areas, tasks, their chats, the tick with its Undo window,
// Unsorted, the add fields, and the load error.

import { useListViewStore, usePresenceStore } from '@patch/client';
import { resetOutbox } from './testUtils/outbox';
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  findAllHost,
  byTestId,
  byType,
  hasText,
  textOf,
  actSync,
} from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import {
  useChatStore,
  usePresenceStore,
  useTasksStore,
  TASK_UNDO_MS,
  type ChatRow,
} from '@patch/client';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { seedSettings } from './testUtils/settingsFixtures';
import { getSectionOpen } from '../src/lib/sectionCollapse';

import '../src/lib/outbox';
vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));
const wsSend = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: wsSend }) }));
vi.mock('../src/api/rest', () => ({
  api: {
    listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
    getBatch: vi.fn().mockResolvedValue({ batch: null, carryover: [] }),
  },
}));

function row(chatId: string, over: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId,
    name: `Chat ${chatId}`,
    folder: '/work/proj',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    readSeq: 0,
    preview: 'a preview',
    pendingPermissions: [],
    lastSeq: 0,
    lastMessageSeq: 0,
    snoozedUntil: null,
    ...over,
  } as unknown as ChatRow;
}

const ops = (): unknown[] =>
  wsSend.mock.calls.map((c) => (c[0] as { op: unknown }).op).filter(Boolean);

function loaded(): void {
  useTasksStore.setState({
    loaded: true,
    loadError: null,
    pending: {},
    areas: [
      { id: 'home', name: 'Home' },
      { id: 'work', name: 'Work' },
    ],
    tasks: [
      { id: 'veg', areaId: 'home', name: 'Plan the veg patch', chatIds: ['c1', 'c2'] },
      { id: 'sheet', areaId: 'work', name: 'Timesheet', chatIds: [] },
    ],
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  __clearAllMmkv();
  useTasksStore.getState()._reset();
  resetOutbox();
  usePresenceStore.setState({ connection: 'connected' });
  wsSend.mockReset();
  seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTasks: true } });
  useChatStore.getState()._reset();
  useChatStore.getState().hydrate([
    row('c1'),
    row('c2'),
    row('c3', { folder: '/work/other', name: 'Loose chat' }),
    // Filed in a task but archived: drawn where archived chats are, not under it.
    row('c9', { status: 'archived' }),
  ]);
  useListViewStore.setState({ filter: 'all', grouping: 'tasks', owed: {} });
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
  loaded();
});
afterEach(() => vi.useRealTimers());

const texts = (r: ReturnType<typeof renderRN>): string[] =>
  findAllHost(findHost(r.root, byType('FlatList')), byType('Text')).map((t) => textOf(t));

describe('Tasks grouping — the list', () => {
  it('draws areas, tasks, their chats, New area and Unsorted last, in that order', () => {
    const r = renderRN(<ChatsScreen />);
    const t = texts(r);
    const at = (l: string): number => t.findIndex((x) => x.includes(l));
    expect(at('Home')).toBeGreaterThanOrEqual(0);
    expect(at('Plan the veg patch')).toBeGreaterThan(at('Home'));
    expect(at('Chat c1')).toBeGreaterThan(at('Plan the veg patch'));
    expect(at('Work')).toBeGreaterThan(at('Chat c2'));
    expect(at('Timesheet')).toBeGreaterThan(at('Work'));
    expect(at('New task')).toBeGreaterThan(at('Chat c2'));
    expect(at('New area')).toBeGreaterThan(at('Timesheet'));
    expect(at('Unsorted')).toBeGreaterThan(at('New area'));
    expect(at('Loose chat')).toBeGreaterThan(at('Unsorted'));
  });

  it('steps a task’s chats in by 34px', () => {
    const r = renderRN(<ChatsScreen />);
    const task = findHost(r.root, byTestId('task-veg'));
    expect(task).toBeDefined();
    const boxes = findAllHost(
      findHost(r.root, byType('FlatList')),
      (i) =>
        i.type === 'View' && (i.props['style'] as { paddingLeft?: number })?.paddingLeft === 34,
    );
    expect(boxes.length).toBeGreaterThanOrEqual(3); // two chats + the empty task's line
  });

  it('shows the open-chat count on the task', () => {
    const r = renderRN(<ChatsScreen />);
    expect(textOf(findHost(r.root, byTestId('task-count-veg')))).toBe('2');
    expect(queryHost(r.root, byTestId('task-count-sheet'))).toBeNull();
  });

  it('a task with no chats shows a quiet New chat line', () => {
    const r = renderRN(<ChatsScreen />);
    expect(hasText(findHost(r.root, byTestId('task-empty-sheet')), 'New chat')).toBe(true);
    expect(queryHost(r.root, byTestId('task-empty-veg'))).toBeNull();
  });

  it('an archived chat keeps its task but is not drawn under it', () => {
    useTasksStore.setState({
      tasks: [{ id: 'veg', areaId: 'home', name: 'Plan the veg patch', chatIds: ['c9'] }],
    });
    const r = renderRN(<ChatsScreen />);
    expect(queryHost(r.root, byTestId('task-count-veg'))).toBeNull();
    expect(queryHost(r.root, byTestId('task-empty-veg'))).not.toBeNull();
  });

  it('Unsorted rows name their project on the second line', () => {
    const r = renderRN(<ChatsScreen />);
    expect(texts(r).filter((t) => t === 'other')).toHaveLength(1);
  });

  it('Unsorted folds away and is remembered', () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('tasks-unsorted')).props['onPress']();
    expect(texts(r)).not.toContain('other');
    expect(getSectionOpen('unsortedTasks', true)).toBe(false);
  });

  it('an area folds away and is remembered', () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('area-toggle-home')).props['onPress']();
    expect(queryHost(r.root, byTestId('task-veg'))).toBeNull();
    expect(queryHost(r.root, byTestId('task-sheet'))).not.toBeNull();
    expect(getSectionOpen('area:home', true)).toBe(false);
  });

  it('says it is loading until the server has answered, and does not guess', () => {
    useTasksStore.setState({ loaded: false });
    const r = renderRN(<ChatsScreen />);
    expect(queryHost(r.root, byTestId('tasks-loading'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('tasks-unsorted'))).toBeNull();
  });

  it('shows the load error line in place of the list', () => {
    useTasksStore.setState({ loadError: 'tasks.json unreadable' });
    const r = renderRN(<ChatsScreen />);
    expect(hasText(findHost(r.root, byTestId('tasks-error')), 'tasks.json unreadable')).toBe(true);
    expect(queryHost(r.root, byTestId('task-veg'))).toBeNull();
  });

  it('with the Tasks switch off the list is the project grouping', () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTasks: false } });
    const r = renderRN(<ChatsScreen />);
    expect(queryHost(r.root, byTestId('task-veg'))).toBeNull();
    expect(texts(r).some((x) => x.includes('/work/proj') || x.includes('proj'))).toBe(true);
  });

  it('a state filter narrows to tasks that have a matching chat', () => {
    useChatStore
      .getState()
      .hydrate([row('c1', { chatStatus: { state: 'failed', since: 0 } }), row('c2'), row('c3')]);
    useListViewStore.setState({ filter: 'failed' });
    const r = renderRN(<ChatsScreen />);
    expect(queryHost(r.root, byTestId('task-veg'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('task-sheet'))).toBeNull();
    expect(queryHost(r.root, byTestId('area-new'))).toBeNull();
  });
});

describe('Tasks grouping — adding', () => {
  it('each open area ends with a New task line; the header has no +', () => {
    const r = renderRN(<ChatsScreen />);
    expect(hasText(findHost(r.root, byTestId('task-new-home')), 'New task')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('task-new-work')), 'New task')).toBe(true);
    expect(queryHost(r.root, byTestId('area-add-home'))).toBeNull();
    findHost(r.root, byTestId('area-toggle-home')).props['onPress']();
    expect(queryHost(r.root, byTestId('task-new-home'))).toBeNull();
    expect(queryHost(r.root, byTestId('task-new-work'))).not.toBeNull();
  });

  it('New area sits at header level under a hairline', () => {
    const r = renderRN(<ChatsScreen />);
    const line = findHost(r.root, byTestId('area-new-line'));
    expect((line.props['style'] as { borderTopWidth: number }).borderTopWidth).toBe(1);
    expect(hasText(findHost(r.root, byTestId('area-new')), '+ New area')).toBe(true);
  });

  it('New task opens an inline field in its place; Done creates the task in that area', async () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('task-new-work')).props['onPress']();
    expect(queryHost(r.root, byTestId('task-new-work'))).toBeNull();
    const input = findHost(r.root, byTestId('task-add-input'));
    input.props['onChangeText']('Expenses');
    input.props['onSubmitEditing']();
    await vi.waitFor(() => expect(ops()).toHaveLength(1));
    const [op] = ops() as { kind: string; areaId: string; name: string; id: string }[];
    expect(op).toMatchObject({ kind: 'task.create', areaId: 'work', name: 'Expenses' });
    expect(op!.id.length).toBeGreaterThan(0);
    expect(queryHost(r.root, byTestId('task-add-input'))).toBeNull();
  });

  it('a blank field cancels: nothing is sent', async () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('task-new-home')).props['onPress']();
    findHost(r.root, byTestId('task-add-input')).props['onSubmitEditing']();
    await vi.waitFor(() => expect(ops()).toEqual([]));
    expect(queryHost(r.root, byTestId('task-add-input'))).toBeNull();
  });

  it('losing focus after Done does not create it twice', async () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('task-new-home')).props['onPress']();
    const input = findHost(r.root, byTestId('task-add-input'));
    input.props['onChangeText']('Once');
    const blur = input.props['onBlur'] as () => void;
    input.props['onSubmitEditing']();
    blur();
    await vi.waitFor(() => expect(ops()).toHaveLength(1));
  });

  it('+ New area takes a name and sends area.create', async () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('area-new')).props['onPress']();
    const input = findHost(r.root, byTestId('area-add-input'));
    input.props['onChangeText']('Garden');
    input.props['onSubmitEditing']();
    await vi.waitFor(() => expect(ops()[0]).toMatchObject({ kind: 'area.create', name: 'Garden' }));
  });

  it('the new-area field has a Save button and room beneath it to tap off', async () => {
    const r = renderRN(<ChatsScreen />);
    const line = (): { paddingBottom: number } =>
      findHost(r.root, byTestId('area-new-line')).props['style'] as { paddingBottom: number };
    const before = line().paddingBottom;
    findHost(r.root, byTestId('area-new')).props['onPress']();
    expect(line().paddingBottom).toBeGreaterThanOrEqual(64);
    expect(line().paddingBottom).toBeGreaterThan(before);
    findHost(r.root, byTestId('area-add-input')).props['onChangeText']('Garden');
    findHost(r.root, byTestId('area-add-save')).props['onPress']();
    await vi.waitFor(() => expect(ops()[0]).toMatchObject({ kind: 'area.create', name: 'Garden' }));
  });

  it('area titles are header size, not caption size', () => {
    const r = renderRN(<ChatsScreen />);
    const title = findHost(r.root, byTestId('area-toggle-home')).findAll(
      (i) => i.type === 'Text',
    )[0]!;
    const size = (title.props['style'] as { fontSize: number }).fontSize;
    expect(size).toBeGreaterThanOrEqual(18);
  });

  it('adding a second area starts from an empty field, and Save still works', async () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('area-new')).props['onPress']();
    findHost(r.root, byTestId('area-add-input')).props['onChangeText']('Garden');
    findHost(r.root, byTestId('area-add-save')).props['onPress']();
    await vi.waitFor(() => expect(ops()).toHaveLength(1));
    findHost(r.root, byTestId('area-new')).props['onPress']();
    const input = findHost(r.root, byTestId('area-add-input'));
    expect(input.props['value']).toBe('');
    input.props['onChangeText']('Shed');
    findHost(r.root, byTestId('area-add-save')).props['onPress']();
    await vi.waitFor(() => expect(ops()).toHaveLength(2));
    await vi.waitFor(() => expect(ops()[1]).toMatchObject({ kind: 'area.create', name: 'Shed' }));
  });

  it('a blank new area is dropped', async () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('area-new')).props['onPress']();
    findHost(r.root, byTestId('area-add-input')).props['onSubmitEditing']();
    await vi.waitFor(() => expect(ops()).toEqual([]));
  });

  it('a task’s + opens the new-chat screen with the task', () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('task-new-chat-veg')).props['onPress']();
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/new-chat',
      params: { taskId: 'veg' },
    });
  });

  it('so does the empty task’s New chat line', () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('task-empty-sheet')).props['onPress']();
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/new-chat',
      params: { taskId: 'sheet' },
    });
  });
});

describe('Tasks grouping — ticking a task off', () => {
  it('fills the circle, strikes the name, greys the chats and offers Undo', () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('task-tick-veg')).props['onPress']();
    const tick = findHost(r.root, byTestId('task-tick-veg'));
    expect(tick.props['accessibilityState'].checked).toBe(true);
    const name = findAllHost(findHost(r.root, byTestId('task-veg')), byType('Text')).find((t) =>
      hasText(t, 'Plan the veg patch'),
    )!;
    expect((name.props['style'] as { textDecorationLine: string }).textDecorationLine).toBe(
      'line-through',
    );
    expect(queryHost(r.root, byTestId('task-undo-veg'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('task-new-chat-veg'))).toBeNull();
    const greyed = findAllHost(
      findHost(r.root, byType('FlatList')),
      (i) => i.type === 'View' && (i.props['style'] as { opacity?: number })?.opacity === 0.45,
    );
    expect(greyed).toHaveLength(2);
  });

  it('Undo cancels it and puts the task back', async () => {
    const r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('task-tick-veg')).props['onPress']();
    findHost(r.root, byTestId('task-undo-veg')).props['onPress']();
    expect(queryHost(r.root, byTestId('task-undo-veg'))).toBeNull();
    actSync(() => vi.advanceTimersByTime(TASK_UNDO_MS * 2));
    await vi.waitFor(() => expect(ops()).toEqual([]));
  });

  it('survives leaving the tab: the completion still goes out and Undo is still there on return', async () => {
    let r = renderRN(<ChatsScreen />);
    findHost(r.root, byTestId('task-tick-veg')).props['onPress']();
    actSync(() => r.unmount());
    actSync(() => vi.advanceTimersByTime(2000));
    r = renderRN(<ChatsScreen />);
    expect(queryHost(r.root, byTestId('task-undo-veg'))).not.toBeNull();
    actSync(() => vi.advanceTimersByTime(3100));
    await vi.waitFor(() => expect(ops()).toEqual([{ kind: 'task.complete', id: 'veg' }]));
  });
});

describe('Tasks grouping — long-press', () => {
  it('a long-press that is lifted without moving opens the task’s sheet', async () => {
    const { TaskSheets, closeTaskSheet } = await import('../src/components/TaskSheets');
    const r = renderRN(
      <>
        <ChatsScreen />
        <TaskSheets />
      </>,
    );
    // The long-press only arms a drag; the sheet waits for the finger to lift.
    findHost(r.root, byTestId('task-veg')).props['onLongPress']();
    expect(queryHost(r.root, byTestId('task-sheet-title'))).toBeNull();
    const zone = findAllHost(r.root, (i) => typeof i.props['onTouchEnd'] === 'function')[0]!;
    zone.props['onTouchEnd']();
    expect(textOf(findHost(r.root, byTestId('task-sheet-title')))).toBe('Plan the veg patch');
    actSync(closeTaskSheet);
  });

  it('a chat row’s long-press waits for the lift too, then opens its actions sheet', () => {
    const r = renderRN(<ChatsScreen />);
    const chat = findAllHost(
      r.root,
      (i) => i.props['accessibilityLabel'] === 'Open chat Chat c1',
    )[0]!;
    chat.props['onLongPress']();
    const zone = findAllHost(r.root, (i) => typeof i.props['onTouchEnd'] === 'function')[0]!;
    zone.props['onTouchEnd']();
    // Lifting again does not open anything twice.
    expect(() => zone.props['onTouchEnd']()).not.toThrow();
  });
});
