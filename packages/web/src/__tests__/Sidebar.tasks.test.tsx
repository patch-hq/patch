// Sidebar — the Tasks grouping and Move to task (spec/14 § Tasks view),
// against the real Sidebar with the tasks store fed as `tasks.state` would.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { WireEvent } from '@patch/wire';
import { Sidebar } from '../components/Sidebar.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useTasksStore, TASK_UNDO_MS } from '../stores/tasksStore.js';
import { setActiveWs, type PatchWs } from '../api/ws.js';
import { api } from '../api/rest.js';
import type { ChatRow } from '../stores/types.js';

function chat(id: string, over: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: id,
    hostId: 'd1',
    permissionMode: 'bypassPermissions' as const,
    name: `chat ${id}`,
    folder: '~/proj',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: Date.now(),
    ...over,
  } as ChatRow;
}

const sent: WireEvent[] = [];
const ops = (): unknown[] =>
  sent.filter((e) => e.type === 'tasks.op').map((e) => (e as { op: unknown }).op);

function feed(loadError?: string): void {
  useTasksStore.getState().apply({
    type: 'tasks.state',
    areas: [
      { id: 'home', name: 'Home' },
      { id: 'work', name: 'Work' },
    ],
    tasks: [
      { id: 'veg', areaId: 'home', name: 'Plan the veg patch', chatIds: ['c1', 'cp'] },
      { id: 'empty', areaId: 'work', name: 'Timesheet', chatIds: [] },
    ],
    ...(loadError !== undefined ? { loadError } : {}),
  });
}

function setup(tasksOn = true, grouping: 'tasks' | 'project' = 'tasks'): void {
  usePreferencesStore.setState({
    preferences: { ...DEFAULT_PREFERENCES, experimentalTasks: tasksOn },
  });
  useUiStore.setState({ grouping });
  render(
    <MemoryRouter initialEntries={['/chats/new']}>
      <Sidebar />
    </MemoryRouter>,
  );
}

describe('Sidebar — Tasks grouping', () => {
  beforeEach(() => {
    window.localStorage.clear();
    sent.length = 0;
    useChatStore.getState()._reset();
    useLayoutStore.getState()._reset();
    useTasksStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useUiStore.setState({ forgottenFolders: [], collapsedFolders: [], errors: [] });
    useUiStore.getState().setSearchQuery('');
    useSelectionStore.setState({ order: [], anchor: null, selected: [] });
    setActiveWs({ send: (e: WireEvent) => sent.push(e) } as unknown as PatchWs);
    vi.spyOn(api, 'listChatsArchived').mockResolvedValue({ chats: [], nextCursor: null });
    vi.spyOn(api, 'listChatsDeleted').mockResolvedValue({ chats: [], nextCursor: null });
    useChatStore
      .getState()
      .hydrate([
        chat('c1'),
        chat('c2', { folder: '~/other' }),
        chat('cp', { pinned: true, pinnedAt: 5 }),
        chat('cq', { pinned: true, pinnedAt: 4 }),
      ]);
    feed();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setActiveWs(null);
    cleanup();
  });

  it('draws areas, tasks, their chats and Unsorted; pinned-in-task leaves Pinned', () => {
    setup();
    expect(screen.getByTestId('task-area-home')).toBeInTheDocument();
    const veg = screen.getByTestId('task-veg');
    expect(within(veg).getByTestId('chat-row-c1')).toBeInTheDocument();
    expect(within(veg).getByTestId('chat-row-cp')).toBeInTheDocument();
    expect(within(veg).getByTestId('task-count-veg')).toHaveTextContent('2');
    expect(screen.getByTestId('task-empty-empty')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('tasks-unsorted')).getByTestId('chat-row-c2'),
    ).toBeInTheDocument();
    const pinned = screen.getByTestId('pinned-section');
    expect(within(pinned).queryByTestId('chat-row-cp')).toBeNull();
    expect(within(pinned).getByTestId('chat-row-cq')).toBeInTheDocument();
    // An unsorted row names its project under its title.
    expect(screen.getByTestId('row-project-c2')).toBeInTheDocument();
  });

  it('multi-select order follows the drawn order', () => {
    setup();
    expect(useSelectionStore.getState().order).toEqual(['cq', 'cp', 'c1', 'c2']);
  });

  it('draws projects and no Tasks option while the switch is off, keeping the stored choice', () => {
    setup(false, 'tasks');
    expect(screen.queryByTestId('tasks-list')).toBeNull();
    expect(screen.queryByTestId('sidebar-grouping-tasks')).toBeNull();
    expect(useUiStore.getState().grouping).toBe('tasks');
    expect(screen.getByTestId('chat-row-c1')).toBeInTheDocument();
  });

  it('shows the file-unreadable line in place of the areas, Unsorted still drawn', () => {
    setup();
    act(() => feed('bad'));
    expect(screen.getByTestId('tasks-load-error')).toHaveTextContent(
      "Tasks couldn't be read. The file was set aside on the server.",
    );
    expect(screen.queryByTestId('task-area-home')).toBeNull();
    expect(screen.getByTestId('tasks-unsorted')).toBeInTheDocument();
  });

  it('+ on an area adds a task inline; ⏎ sends task.create, a blank ⏎ or Esc cancels', () => {
    setup();
    fireEvent.click(screen.getByTestId('area-add-task-work'));
    const input = screen.getByTestId('area-new-task-input-work');
    fireEvent.change(input, { target: { value: 'Book the sweep' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(ops()).toEqual([
      expect.objectContaining({ kind: 'task.create', areaId: 'work', name: 'Book the sweep' }),
    ]);
    fireEvent.click(screen.getByTestId('area-add-task-work'));
    fireEvent.keyDown(screen.getByTestId('area-new-task-input-work'), { key: 'Enter' });
    expect(screen.queryByTestId('area-new-task-input-work')).toBeNull();
    fireEvent.click(screen.getByTestId('area-add-task-work'));
    fireEvent.keyDown(screen.getByTestId('area-new-task-input-work'), { key: 'Escape' });
    expect(screen.queryByTestId('area-new-task-input-work')).toBeNull();
    expect(ops()).toHaveLength(1);
  });

  it('+ New area sends area.create', () => {
    setup();
    fireEvent.click(screen.getByTestId('new-area'));
    const input = screen.getByTestId('new-area-input');
    fireEvent.change(input, { target: { value: 'Garden' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(ops()).toEqual([expect.objectContaining({ kind: 'area.create', name: 'Garden' })]);
  });

  it('ticking greys the task with Undo; Undo cancels; leaving the window sends task.complete', () => {
    vi.useFakeTimers();
    setup();
    fireEvent.click(screen.getByTestId('task-tick-veg'));
    expect(screen.getByTestId('task-veg')).toHaveClass('is-done');
    fireEvent.click(screen.getByTestId('task-undo-veg'));
    expect(screen.getByTestId('task-veg')).not.toHaveClass('is-done');
    act(() => void vi.advanceTimersByTime(TASK_UNDO_MS + 100));
    expect(ops()).toEqual([]);

    fireEvent.click(screen.getByTestId('task-tick-veg'));
    act(() => void vi.advanceTimersByTime(TASK_UNDO_MS));
    expect(ops()).toEqual([{ kind: 'task.complete', id: 'veg' }]);
  });

  it('a pending tick survives the sidebar unmounting', () => {
    vi.useFakeTimers();
    setup();
    fireEvent.click(screen.getByTestId('task-tick-veg'));
    cleanup();
    act(() => void vi.advanceTimersByTime(TASK_UNDO_MS));
    expect(ops()).toEqual([{ kind: 'task.complete', id: 'veg' }]);
  });

  it('Move to task lists open tasks under their areas, ticks the current one, and assigns', () => {
    setup(true, 'project');
    fireEvent.contextMenu(screen.getByTestId('chat-row-c2'));
    fireEvent.click(screen.getByTestId('chat-context-menu-c2-move-to-task'));
    expect(screen.getByTestId('chat-context-menu-c2-section-Home')).toBeInTheDocument();
    expect(screen.getByTestId('chat-context-menu-c2-section-Work')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-context-menu-c2-take-out')).toBeNull();
    fireEvent.click(screen.getByTestId('chat-context-menu-c2-task-veg'));
    expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c2', taskId: 'veg' }]);
  });

  it('Move to task offers Take out of task for a chat in one, and is absent with the switch off', () => {
    setup(true, 'project');
    fireEvent.contextMenu(screen.getByTestId('chat-row-c1'));
    fireEvent.click(screen.getByTestId('chat-context-menu-c1-move-to-task'));
    const current = screen.getByTestId('chat-context-menu-c1-task-veg');
    expect(current).toHaveClass('is-current');
    fireEvent.click(screen.getByTestId('chat-context-menu-c1-take-out'));
    expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c1', taskId: null }]);
    cleanup();
    setup(false, 'project');
    fireEvent.contextMenu(screen.getByTestId('chat-row-c1'));
    expect(screen.queryByTestId('chat-context-menu-c1-move-to-task')).toBeNull();
  });

  it('dropping a chat row on a task row sends chat.assign', () => {
    setup();
    const dt = {
      types: ['application/x-patch-chat'],
      getData: () => 'c2',
    };
    const row = screen.getByTestId('task-row-empty');
    fireEvent.dragOver(row, { dataTransfer: dt });
    fireEvent.drop(row, { dataTransfer: dt });
    expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c2', taskId: 'empty' }]);
  });
});
