// Sidebar — the Tasks grouping and Move to task (spec/14 § Tasks view),
// against the real Sidebar with the tasks store fed as `tasks.state` would.

import { useListViewStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  createEvent,
  act,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { WireEvent } from '@patch/wire';
import { Sidebar } from '../components/Sidebar.js';
import { ChoiceModal } from '../components/ChoiceModal.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { useDraftTaskStore } from '../stores/draftTaskStore.js';
import {
  useChatStore,
  usePresenceStore,
  useTasksStore,
  useNewChatDraftStore,
  TASK_UNDO_MS,
  type ChatRow,
  type Connection,
  usePreferencesStore,
} from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { setActiveWs } from '../api/ws.js';
import { resetOutbox } from '../lib/outbox.js';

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
    preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTasks: tasksOn },
  });
  useListViewStore.setState({ grouping });
  render(
    <MemoryRouter initialEntries={['/chats/new']}>
      <Sidebar />
      <ChoiceModal />
      <ConfirmModal />
    </MemoryRouter>,
  );
}

describe('Sidebar — Tasks grouping', () => {
  beforeEach(() => {
    window.localStorage.clear();
    for (const id of [...useNewChatDraftStore.getState().order])
      useNewChatDraftStore.getState().remove(id);
    sent.length = 0;
    resetOutbox();
    useChatStore.getState()._reset();
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
    useTasksStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useUiStore.setState({ collapsedFolders: [], errors: [] });
    useUiStore.getState().setSearchQuery('');
    useSelectionStore.setState({ order: [], anchor: null, selected: [] });
    setActiveWs({ send: (e: WireEvent) => sent.push(e) } as unknown as Connection);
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

  it('draws areas, tasks, their chats and Unsorted; pinned-in-task leaves Pinned', async () => {
    setup();
    expect(screen.getByTestId('task-area-home')).toBeInTheDocument();
    const veg = screen.getByTestId('task-veg');
    expect(within(veg).getByTestId('chat-row-c1')).toBeInTheDocument();
    expect(within(veg).getByTestId('chat-row-cp')).toBeInTheDocument();
    expect(within(veg).getByTestId('task-count-veg')).toHaveTextContent('2');
    // A task with no chats takes one line: its + shows on hover, no separate New chat line.
    expect(screen.getByTestId('task-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('task-empty-empty')).toBeNull();
    expect(screen.getByTestId('task-new-chat-empty')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('tasks-unsorted')).getByTestId('chat-row-c2'),
    ).toBeInTheDocument();
    const pinned = screen.getByTestId('pinned-section');
    expect(within(pinned).queryByTestId('chat-row-cp')).toBeNull();
    expect(within(pinned).getByTestId('chat-row-cq')).toBeInTheDocument();
    // An unsorted row names its project under its title.
    expect(screen.getByTestId('row-project-c2')).toBeInTheDocument();
  });

  it('multi-select order follows the drawn order', async () => {
    setup();
    expect(useSelectionStore.getState().order).toEqual(['cq', 'cp', 'c1', 'c2']);
  });

  it('draws projects and no Tasks option while the switch is off, keeping the stored choice', async () => {
    setup(false, 'tasks');
    expect(screen.queryByTestId('tasks-list')).toBeNull();
    expect(screen.queryByTestId('sidebar-grouping-tasks')).toBeNull();
    expect(useListViewStore.getState().grouping).toBe('tasks');
    expect(screen.getByTestId('chat-row-c1')).toBeInTheDocument();
  });

  it('shows the file-unreadable line in place of the areas, Unsorted still drawn', async () => {
    setup();
    act(() => feed('bad'));
    expect(screen.getByTestId('tasks-load-error')).toHaveTextContent(
      "Tasks couldn't be read. The file was set aside on the server.",
    );
    expect(screen.queryByTestId('task-area-home')).toBeNull();
    expect(screen.getByTestId('tasks-unsorted')).toBeInTheDocument();
  });

  it('+ on an area adds a task inline; ⏎ sends task.create, a blank ⏎ or Esc cancels', async () => {
    setup();
    fireEvent.click(screen.getByTestId('area-add-task-work'));
    const input = screen.getByTestId('area-new-task-input-work');
    fireEvent.change(input, { target: { value: 'Book the sweep' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await vi.waitFor(() =>
      expect(ops()).toEqual([
        expect.objectContaining({ kind: 'task.create', areaId: 'work', name: 'Book the sweep' }),
      ]),
    );
    fireEvent.click(screen.getByTestId('area-add-task-work'));
    fireEvent.keyDown(screen.getByTestId('area-new-task-input-work'), { key: 'Enter' });
    expect(screen.queryByTestId('area-new-task-input-work')).toBeNull();
    fireEvent.click(screen.getByTestId('area-add-task-work'));
    fireEvent.keyDown(screen.getByTestId('area-new-task-input-work'), { key: 'Escape' });
    expect(screen.queryByTestId('area-new-task-input-work')).toBeNull();
    await vi.waitFor(() => expect(ops()).toHaveLength(1));
  });

  it('+ New area sends area.create', async () => {
    setup();
    fireEvent.click(screen.getByTestId('new-area'));
    const input = screen.getByTestId('new-area-input');
    fireEvent.change(input, { target: { value: 'Garden' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await vi.waitFor(() =>
      expect(ops()).toEqual([expect.objectContaining({ kind: 'area.create', name: 'Garden' })]),
    );
  });

  it('ticking greys the task with Undo; Undo cancels; leaving the window sends task.complete', async () => {
    vi.useFakeTimers();
    setup();
    fireEvent.click(screen.getByTestId('task-tick-veg'));
    expect(screen.getByTestId('task-veg')).toHaveClass('is-done');
    fireEvent.click(screen.getByTestId('task-undo-veg'));
    expect(screen.getByTestId('task-veg')).not.toHaveClass('is-done');
    act(() => void vi.advanceTimersByTime(TASK_UNDO_MS + 100));
    await vi.waitFor(() => expect(ops()).toEqual([]));

    fireEvent.click(screen.getByTestId('task-tick-veg'));
    act(() => void vi.advanceTimersByTime(TASK_UNDO_MS));
    await vi.waitFor(() => expect(ops()).toEqual([{ kind: 'task.complete', id: 'veg' }]));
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
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c2', taskId: 'veg' }]),
    );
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
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c1', taskId: null }]),
    );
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

  it('Delete area on an empty area sends area.delete with no confirmation', async () => {
    useTasksStore.getState().apply({
      type: 'tasks.state',
      areas: [{ id: 'bare', name: 'Bare' }],
      tasks: [],
    });
    setup();
    fireEvent.contextMenu(screen.getByTestId('area-head-bare'));
    fireEvent.click(screen.getByTestId('area-menu-bare-delete'));
    expect(screen.queryByTestId('confirm-modal')).toBeNull();
    await vi.waitFor(() => expect(ops()).toEqual([{ kind: 'area.delete', id: 'bare' }]));
  });

  it('Delete area on an area with tasks confirms first', async () => {
    setup();
    fireEvent.contextMenu(screen.getByTestId('area-head-home'));
    fireEvent.click(screen.getByTestId('area-menu-home-delete'));
    await vi.waitFor(() => expect(ops()).toEqual([]));
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-ok'));
    });
    await vi.waitFor(() => expect(ops()).toEqual([{ kind: 'area.delete', id: 'home' }]));
  });

  it('Move to area… opens a modal and moves the task', async () => {
    setup();
    fireEvent.contextMenu(screen.getByTestId('task-row-veg'));
    fireEvent.click(screen.getByTestId('task-menu-veg-move-area'));
    expect(await screen.findByTestId('choice-home')).toHaveClass('is-current');
    await act(async () => {
      fireEvent.click(screen.getByTestId('choice-work'));
    });
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'task.move', id: 'veg', areaId: 'work' }]),
    );
  });

  it('a chat dropped anywhere on a task, not only its name, files it there; on Unsorted takes it out', async () => {
    setup();
    const chatDrag = dataTransfer();
    await startDrag(screen.getByTestId('chat-row-c2'), chatDrag);
    // Over an empty task's name row: the whole task lights up, with a slot.
    fireEvent.dragOver(screen.getByTestId('task-row-empty'), { dataTransfer: chatDrag });
    expect(screen.getByTestId('task-empty')).toHaveClass('drop-into');
    expect(screen.getByTestId('drop-slot-chat')).toHaveTextContent('chat c2');
    expect(screen.getByTestId('chat-row-c2')).toHaveClass('drag-source');
    fireEvent.drop(screen.getByTestId('drop-slot-chat'), { dataTransfer: chatDrag });
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c2', taskId: 'empty' }]),
    );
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
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c1', taskId: null }]),
    );
  });

  it('a selected chat dragged takes the whole selection into a task, skipping those already there', async () => {
    setup();
    act(() => useSelectionStore.setState({ selected: ['c1', 'c2'] }));
    const chatDrag = dataTransfer();
    await startDrag(screen.getByTestId('chat-row-c2'), chatDrag);
    expect(screen.getByTestId('chat-row-c1')).toHaveClass('drag-source');
    expect(screen.getByTestId('chat-row-c2')).toHaveClass('drag-source');
    fireEvent.dragOver(screen.getByTestId('task-row-veg'), { dataTransfer: chatDrag });
    expect(screen.getByTestId('drop-slot-chat')).toHaveTextContent('2 chats');
    fireEvent.drop(screen.getByTestId('drop-slot-chat'), { dataTransfer: chatDrag });
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c2', taskId: 'veg' }]),
    );
    expect(useSelectionStore.getState().selected).toEqual([]);
  });

  it('a chat outside the selection is dragged alone, leaving the selection as it was', async () => {
    setup();
    act(() => useSelectionStore.setState({ selected: ['c1', 'c2'] }));
    const chatDrag = dataTransfer();
    await startDrag(screen.getByTestId('chat-row-cq'), chatDrag);
    fireEvent.dragOver(screen.getByTestId('task-row-empty'), { dataTransfer: chatDrag });
    fireEvent.drop(screen.getByTestId('drop-slot-chat'), { dataTransfer: chatDrag });
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'cq', taskId: 'empty' }]),
    );
    expect(useSelectionStore.getState().selected).toEqual(['c1', 'c2']);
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
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'task.place', id: 'empty', areaId: 'home', beforeId: null }]),
    );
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
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'task.place', id: 'veg', areaId: 'work', beforeId: null }]),
    );
  });

  it('a task dragged over a gap above the first task still lands before it, with its slot held', async () => {
    setup();
    // jsdom has no layout: give the blocks the places the list would draw them.
    placeBlocks({
      'task-veg': [100, 200],
      'task-row-veg': [100, 130],
      'task-empty': [300, 330],
      'task-row-empty': [300, 330],
    });
    const taskDrag = dataTransfer();
    await startDrag(screen.getByTestId('task-row-empty'), taskDrag);
    const list = screen.getByTestId('tasks-list');
    // Over the list's own margin, above everything: before the first task, not nowhere.
    at('dragOver', list, taskDrag, 40);
    expect(screen.getByTestId('drop-slot-task')).toHaveTextContent('Timesheet');
    // Over the gap between two blocks: the slot stays put rather than clearing and coming back.
    at('dragOver', list, taskDrag, 40);
    expect(screen.getAllByTestId('drop-slot-task')).toHaveLength(1);
    at('drop', list, taskDrag, 40);
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'task.place', id: 'empty', areaId: 'home', beforeId: 'veg' }]),
    );
  });

  it('an area dragged over the gap above the first area goes first', async () => {
    setup();
    placeBlocks({
      'task-area-home': [100, 134],
      'area-head-home': [100, 134],
      'task-area-work': [150, 184],
      'area-head-work': [150, 184],
    });
    const areaDrag = dataTransfer();
    await startDrag(screen.getByTestId('area-head-work'), areaDrag);
    at('dragOver', screen.getByTestId('tasks-list'), areaDrag, 60);
    expect(screen.getByTestId('drop-slot-area')).toHaveTextContent('Work');
    at('drop', screen.getByTestId('tasks-list'), areaDrag, 60);
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'area.place', id: 'work', beforeId: 'home' }]),
    );
  });

  it('a draft started from a task is drawn under that task, not in Drafts', async () => {
    setup();
    const id = useNewChatDraftStore.getState().create();
    useNewChatDraftStore.getState().update(id, { text: 'Ask about the allotment' });
    useDraftTaskStore.getState().setDraftTask(id, 'empty');
    // A kept draft in no task still lists in Drafts.
    const loose = useNewChatDraftStore.getState().create();
    useNewChatDraftStore.getState().update(loose, { text: 'Something else' });
    cleanup();
    setup();
    const task = screen.getByTestId('task-empty');
    expect(within(task).getByTestId(`draft-row-${id}`)).toBeInTheDocument();
    const drafts = screen.getByTestId('drafts-section');
    expect(within(drafts).queryByTestId(`draft-row-${id}`)).toBeNull();
    expect(within(drafts).getByTestId(`draft-row-${loose}`)).toBeInTheDocument();
  });

  it('the pointer on the open slot keeps its place: the slot does not jump to the end of the area', async () => {
    setup();
    placeBlocks({
      'task-veg': [100, 200],
      'task-row-veg': [100, 130],
      'task-empty': [300, 330],
      'task-row-empty': [300, 330],
    });
    const taskDrag = dataTransfer();
    await startDrag(screen.getByTestId('task-row-empty'), taskDrag);
    at('dragOver', screen.getByTestId('task-row-veg'), taskDrag, 105);
    const slot = screen.getByTestId('drop-slot-task');
    // The slot sits before Plan the veg patch; hover it, as the pointer does once it opens.
    for (let i = 0; i < 5; i++) at('dragOver', slot, taskDrag, 110);
    expect(screen.getAllByTestId('drop-slot-task')).toHaveLength(1);
    at('drop', slot, taskDrag, 110);
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'task.place', id: 'empty', areaId: 'home', beforeId: 'veg' }]),
    );
  });

  it('a task or area dragged over + New area or Unsorted goes nowhere', async () => {
    setup();
    placeBlocks({
      'task-veg': [100, 200],
      'task-row-veg': [100, 130],
      'task-area-work': [400, 500],
      'area-head-work': [400, 430],
      'task-empty': [440, 470],
      'task-row-empty': [440, 470],
    });
    const taskDrag = dataTransfer();
    await startDrag(screen.getByTestId('task-row-veg'), taskDrag);
    at('dragOver', screen.getByTestId('new-area'), taskDrag, 560);
    expect(screen.queryByTestId('drop-slot-task')).toBeNull();
    at('dragOver', screen.getByTestId('tasks-unsorted'), taskDrag, 620);
    expect(screen.queryByTestId('drop-slot-task')).toBeNull();
    at('drop', screen.getByTestId('tasks-unsorted'), taskDrag, 620);
    await vi.waitFor(() => expect(ops()).toEqual([]));
  });

  it('a draft stays in Drafts where its task is not drawn: collapsed area, task gone, grouping off', async () => {
    const id = useNewChatDraftStore.getState().create();
    useNewChatDraftStore.getState().update(id, { text: 'Ask about the allotment' });
    useDraftTaskStore.getState().setDraftTask(id, 'empty');
    // Its task is in Work, collapsed: nowhere to draw it, so Drafts keeps it.
    useUiStore.setState({ collapsedFolders: ['tasks:area:work'] });
    setup();
    expect(
      within(screen.getByTestId('drafts-section')).getByTestId(`draft-row-${id}`),
    ).toBeInTheDocument();
    cleanup();
    // Expanded: under the task, out of Drafts (no Drafts section at all).
    useUiStore.setState({ collapsedFolders: [] });
    setup();
    expect(within(screen.getByTestId('task-empty')).getByTestId(`draft-row-${id}`)).toBeVisible();
    expect(screen.queryByTestId('drafts-section')).toBeNull();
    cleanup();
    // The task is gone (completed or deleted elsewhere): back in Drafts.
    useTasksStore.getState().apply({
      type: 'tasks.state',
      areas: [{ id: 'home', name: 'Home' }],
      tasks: [{ id: 'veg', areaId: 'home', name: 'Plan the veg patch', chatIds: ['c1', 'cp'] }],
    });
    setup();
    expect(
      within(screen.getByTestId('drafts-section')).getByTestId(`draft-row-${id}`),
    ).toBeInTheDocument();
    cleanup();
    // Grouping off: drafts are all in Drafts.
    feed();
    setup(true, 'project');
    expect(
      within(screen.getByTestId('drafts-section')).getByTestId(`draft-row-${id}`),
    ).toBeInTheDocument();
  });

  it('an area dragged below another sends area.place, with every area folded while it moves', async () => {
    setup();
    const areaDrag = dataTransfer();
    await startDrag(screen.getByTestId('area-head-home'), areaDrag);
    expect(screen.queryByTestId('task-veg')).toBeNull();
    fireEvent.dragOver(screen.getByTestId('area-head-work'), { dataTransfer: areaDrag });
    expect(screen.getByTestId('drop-slot-area')).toHaveTextContent('Home');
    fireEvent.drop(screen.getByTestId('area-head-work'), { dataTransfer: areaDrag });
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'area.place', id: 'home', beforeId: null }]),
    );
    expect(sent.at(-1)?.type).toBe('tasks.place');
    expect(screen.getByTestId('task-veg')).toBeInTheDocument();
  });
});

/** jsdom has no layout: give the blocks the places the list would draw them. */
function placeBlocks(rects: Record<string, [number, number]>): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [top, bottom] = rects[this.getAttribute('data-testid') ?? ''] ?? [0, 0];
    return {
      top,
      bottom,
      left: 0,
      right: 0,
      width: 0,
      height: bottom - top,
      x: 0,
      y: top,
    } as DOMRect;
  });
}

/** A drag event with a pointer position: jsdom has no DragEvent, so `clientY` is set by hand. */
function at(
  type: 'dragOver' | 'drop',
  el: Element,
  dataTransfer: DataTransfer,
  clientY: number,
): void {
  const ev = createEvent[type](el, { dataTransfer });
  Object.defineProperty(ev, 'clientY', { value: clientY });
  fireEvent(el, ev);
}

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
