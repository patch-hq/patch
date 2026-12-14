// Sidebar — the Tasks grouping and Move to task (spec/14 § Tasks view),
// against the real Sidebar with the tasks store fed as `tasks.state` would.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { WireEvent } from '@patch/wire';
import { Sidebar } from '../components/Sidebar.js';
import { ChoiceModal } from '../components/ChoiceModal.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useTasksStore, TASK_UNDO_MS } from '../stores/tasksStore.js';
import { setActiveWs, type PatchWs } from '../api/ws.js';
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
  sent
    .filter((e) => e.type === 'tasks.op' || e.type === 'tasks.place')
    .map((e) => (e as { op: unknown }).op);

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
      <ChoiceModal />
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
    useUiStore.setState({ collapsedFolders: [], errors: [] });
    useUiStore.getState().setSearchQuery('');
    useSelectionStore.setState({ order: [], anchor: null, selected: [] });
    setActiveWs({ send: (e: WireEvent) => sent.push(e) } as unknown as PatchWs);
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

  it('Move to task… opens a modal: open tasks under their areas, the current one ticked, and assigns', async () => {
    setup(true, 'project');
    fireEvent.contextMenu(screen.getByTestId('chat-row-c2'));
    fireEvent.click(screen.getByTestId('chat-context-menu-c2-move-to-task'));
    expect(screen.queryByTestId('chat-context-menu-c2')).toBeNull();
    const modal = await screen.findByTestId('choice-modal');
    expect(modal).toHaveTextContent('Home');
    expect(modal).toHaveTextContent('Work');
    expect(screen.queryByTestId('choice-action-take-out')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId('choice-veg'));
    });
    expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c2', taskId: 'veg' }]);
    expect(screen.queryByTestId('choice-modal')).toBeNull();
  });

  it('Move to task… offers Take out of task for a chat in one, and is absent with the switch off', async () => {
    setup(true, 'project');
    fireEvent.contextMenu(screen.getByTestId('chat-row-c1'));
    fireEvent.click(screen.getByTestId('chat-context-menu-c1-move-to-task'));
    expect(await screen.findByTestId('choice-veg')).toHaveClass('is-current');
    await act(async () => {
      fireEvent.click(screen.getByTestId('choice-action-take-out'));
    });
    expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c1', taskId: null }]);
    cleanup();
    setup(false, 'project');
    fireEvent.contextMenu(screen.getByTestId('chat-row-c1'));
    expect(screen.queryByTestId('chat-context-menu-c1-move-to-task')).toBeNull();
  });

  it('Move to task… creates the task typed into the search and files the chat in it', async () => {
    setup(true, 'project');
    fireEvent.contextMenu(screen.getByTestId('chat-row-c2'));
    fireEvent.click(screen.getByTestId('chat-context-menu-c2-move-to-task'));
    fireEvent.change(await screen.findByTestId('choice-search'), {
      target: { value: 'Book the sweep' },
    });
    expect(screen.queryByTestId('choice-veg')).toBeNull();
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('choice-modal'), { key: 'Enter' });
    });
    const sentOps = ops() as Array<{ kind: string; id?: string; taskId?: string }>;
    expect(sentOps[0]).toEqual(
      expect.objectContaining({ kind: 'task.create', areaId: 'home', name: 'Book the sweep' }),
    );
    expect(sentOps[1]).toEqual({ kind: 'chat.assign', chatId: 'c2', taskId: sentOps[0]!.id });
  });

  it('Move to area… opens a modal and moves the task', async () => {
    setup();
    fireEvent.contextMenu(screen.getByTestId('task-row-veg'));
    fireEvent.click(screen.getByTestId('task-menu-veg-move-area'));
    expect(await screen.findByTestId('choice-home')).toHaveClass('is-current');
    await act(async () => {
      fireEvent.click(screen.getByTestId('choice-work'));
    });
    expect(ops()).toEqual([{ kind: 'task.move', id: 'veg', areaId: 'work' }]);
  });

  it('a chat dropped anywhere on a task, not only its name, files it there; on Unsorted takes it out', async () => {
    setup();
    const chatDrag = dataTransfer();
    await startDrag(screen.getByTestId('chat-row-c2'), chatDrag);
    // Over the task's empty "New chat" line: the whole task lights up, with a slot.
    fireEvent.dragOver(screen.getByTestId('task-empty-empty'), { dataTransfer: chatDrag });
    expect(screen.getByTestId('task-empty')).toHaveClass('drop-into');
    expect(screen.getByTestId('drop-slot-chat')).toHaveTextContent('chat c2');
    expect(screen.getByTestId('chat-row-c2')).toHaveClass('drag-source');
    fireEvent.drop(screen.getByTestId('drop-slot-chat'), { dataTransfer: chatDrag });
    expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c2', taskId: 'empty' }]);
    fireEvent.dragEnd(screen.getByTestId('chat-row-c2'), { dataTransfer: chatDrag });
    expect(screen.getByTestId('chat-row-c2')).not.toHaveClass('drag-source');

    sent.length = 0;
    await startDrag(screen.getByTestId('chat-row-c1'), chatDrag);
    // Over its own task: nowhere to move it.
    fireEvent.dragOver(screen.getByTestId('task-row-veg'), { dataTransfer: chatDrag });
    expect(screen.getByTestId('task-veg')).not.toHaveClass('drop-into');
    fireEvent.dragOver(screen.getByTestId('tasks-unsorted'), { dataTransfer: chatDrag });
    expect(screen.getByTestId('tasks-unsorted')).toHaveClass('drop-into');
    fireEvent.drop(screen.getByTestId('tasks-unsorted'), { dataTransfer: chatDrag });
    expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c1', taskId: null }]);
  });

  it('a task dragged above another, or into another area, sends task.place', async () => {
    setup();
    const taskDrag = dataTransfer();
    await startDrag(screen.getByTestId('task-row-empty'), taskDrag);
    expect(screen.getByTestId('task-empty')).toHaveClass('drag-source');
    // Below the middle of Plan the veg patch's name row: after it, last in Home.
    fireEvent.dragOver(screen.getByTestId('task-row-veg'), { dataTransfer: taskDrag });
    expect(screen.getByTestId('drop-slot-task')).toHaveTextContent('Timesheet');
    fireEvent.drop(screen.getByTestId('task-row-veg'), { dataTransfer: taskDrag });
    expect(ops()).toEqual([{ kind: 'task.place', id: 'empty', areaId: 'home', beforeId: null }]);
    // Its own frame, so an older server drops it instead of closing the socket.
    expect(sent.at(-1)?.type).toBe('tasks.place');

    sent.length = 0;
    await startDrag(screen.getByTestId('task-row-veg'), taskDrag);
    // Onto its own place: nothing to do, so no slot and no op.
    fireEvent.dragOver(screen.getByTestId('task-row-veg'), { dataTransfer: taskDrag });
    expect(screen.queryByTestId('drop-slot-task')).toBeNull();
    // Onto Work's New task line: last in Work.
    fireEvent.dragOver(screen.getByTestId('area-add-task-work'), { dataTransfer: taskDrag });
    fireEvent.drop(screen.getByTestId('area-add-task-work'), { dataTransfer: taskDrag });
    expect(ops()).toEqual([{ kind: 'task.place', id: 'veg', areaId: 'work', beforeId: null }]);
  });

  it('an area dragged below another sends area.place, with every area folded while it moves', async () => {
    setup();
    const areaDrag = dataTransfer();
    await startDrag(screen.getByTestId('area-head-home'), areaDrag);
    expect(screen.queryByTestId('task-veg')).toBeNull();
    fireEvent.dragOver(screen.getByTestId('area-head-work'), { dataTransfer: areaDrag });
    expect(screen.getByTestId('drop-slot-area')).toHaveTextContent('Home');
    fireEvent.drop(screen.getByTestId('area-head-work'), { dataTransfer: areaDrag });
    expect(ops()).toEqual([{ kind: 'area.place', id: 'home', beforeId: null }]);
    expect(sent.at(-1)?.type).toBe('tasks.place');
    expect(screen.getByTestId('task-veg')).toBeInTheDocument();
  });
});

/** As a browser's: a type is listed only once the drag source has set it. */
function dataTransfer(): DataTransfer {
  const data = new Map<string, string>();
  const types: string[] = [];
  return {
    types,
    setData: (k: string, v: string) => {
      if (!data.has(k)) types.push(k);
      data.set(k, v);
    },
    getData: (k: string) => data.get(k) ?? '',
    setDragImage: () => undefined,
    effectAllowed: 'all',
    dropEffect: 'none',
  } as unknown as DataTransfer;
}

/** Start a drag and let the list take it up (it does so after the browser's picture). */
async function startDrag(el: Element, dt: DataTransfer): Promise<void> {
  fireEvent.dragStart(el, { dataTransfer: dt });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}
