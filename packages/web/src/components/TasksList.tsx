// TasksList — the sidebar's Tasks grouping (spec/14 § Tasks view): the active
// chats drawn under the user's areas and tasks instead of their projects.
// Everything here is presentation of `tasks.state` plus the ops for editing it;
// the chat rows themselves come from the caller so every row tool stays intact.
//
// Dragging (spec/14 § Dragging in the sidebar): a chat drops into a task (the
// whole task is the target, not just its name) or onto Unsorted; a task drops
// between tasks, in its own area or another; an area drops between areas. The
// thing being dragged leaves a dashed hole, and a slot opens where it will land.

import { useEffect, useRef, useState, type DragEvent, type JSX, type ReactNode } from 'react';
import { create } from 'zustand';
import { openPath } from '../lib/open.js';
import { ChevronDown, ChevronRight, Check, GripVertical, MoreHorizontal, Plus } from 'lucide-react';
import { NotSentChanges } from '../chat/timeline/DeliveryStatus.js';
import { newTaskId, sendTaskOp, useTasksStore, type ChatRow } from '@patch/client';
import type { TaskGroup, TasksView } from '../lib/chatGroups.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from './ContextMenu.js';
import { createTask } from './taskMenu.js';
import { useUiStore } from '../stores/uiStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { choose } from '../stores/choiceStore.js';
import { newChatForTask } from '../lib/newChat.js';
import { TaskDrafts } from './SidebarDrafts.js';

/** Collapse keys share the project headers' remembered list. */
export const areaKey = (id: string): string => `tasks:area:${id}`;
export const UNSORTED_KEY = 'tasks:unsorted';

export const CHAT_MIME = 'application/x-patch-chat';
export const TASK_MIME = 'application/x-patch-task';
export const AREA_MIME = 'application/x-patch-area';

type Drag =
  | { kind: 'chat'; ids: string[]; name: string }
  | { kind: 'task' | 'area'; id: string; name: string };
type TaskOp = Parameters<typeof sendTaskOp>[0];
/** Where a drop would land. `beforeId: null` is last. */
export type DropTarget =
  | { kind: 'into-task'; taskId: string }
  | { kind: 'unsorted' }
  | { kind: 'task-before'; areaId: string; beforeId: string | null }
  | { kind: 'area-before'; beforeId: string | null };

interface DragState {
  /** What the list draws as being dragged; set just after the browser's picture of it. */
  drag: Drag | null;
  target: DropTarget | null;
  aim(t: DropTarget | null): void;
  end(): void;
}

/**
 * What is being dragged, known from the dragstart itself. The drawn state
 * (`drag` in the store) follows a tick later, so redrawing the list cannot
 * change the picture the browser takes; drops are judged on this one, so the
 * first dragover is never missed.
 */
let live: Drag | null = null;
export const liveDrag = (): Drag | null => live;

export const useTaskDrag = create<DragState>((set, get) => ({
  drag: null,
  target: null,
  aim: (target) => {
    if (JSON.stringify(get().target) !== JSON.stringify(target)) set({ target });
  },
  end: () => {
    live = null;
    set({ drag: null, target: null });
  },
}));

/** Start a drag: known at once, drawn once the browser has its picture. */
function startDrag(d: Drag, after?: () => void): void {
  live = d;
  setTimeout(() => {
    if (live !== d) return;
    after?.();
    useTaskDrag.setState({ drag: d, target: null });
  }, 0);
}

const sameTarget = (a: DropTarget | null, b: DropTarget): boolean =>
  a !== null && JSON.stringify(a) === JSON.stringify(b);

/**
 * Where a drop at `y` over `el` would land for `drag`, read from the
 * data attributes the list draws. Null when there is nowhere to drop.
 */
export function dropTargetAt(el: Element, y: number, drag: Drag): DropTarget | null {
  if (drag.kind === 'chat') {
    const task = el.closest<HTMLElement>('[data-task-id]');
    if (task !== null) {
      if (task.dataset.done === 'true') return null;
      return { kind: 'into-task', taskId: task.dataset.taskId! };
    }
    if (el.closest('[data-unsorted]') !== null) return { kind: 'unsorted' };
    return null;
  }
  if (drag.kind === 'task') {
    const task = el.closest<HTMLElement>('[data-task-id]');
    if (task !== null) {
      const head = task.querySelector('.task-row')!.getBoundingClientRect();
      const before = y < head.top + head.height / 2;
      return {
        kind: 'task-before',
        areaId: task.dataset.areaId!,
        beforeId: before ? task.dataset.taskId! : (task.dataset.nextId ?? null),
      };
    }
    const area = el.closest<HTMLElement>('[data-area-id]');
    if (area === null) return null;
    const onHead = el.closest('.folder-head') !== null;
    return {
      kind: 'task-before',
      areaId: area.dataset.areaId!,
      beforeId: onHead ? (area.dataset.firstTaskId ?? null) : null,
    };
  }
  const area = el.closest<HTMLElement>('[data-area-id]');
  if (area === null)
    return el.closest('[data-tasks-end]') ? { kind: 'area-before', beforeId: null } : null;
  const head = area.querySelector('.folder-head')!.getBoundingClientRect();
  const before = y < head.top + head.height / 2;
  return {
    kind: 'area-before',
    beforeId: before ? area.dataset.areaId! : (area.dataset.nextAreaId ?? null),
  };
}

/**
 * The block of the list nearest to `y`, for a pointer over a gap (the margin
 * above the first block, between blocks, beside a heading). A gap names no
 * target, which used to clear the slot, move the layout, and bring the slot
 * back a frame later: the flicker, and the first position unreachable because
 * nothing sits above it. Tasks and areas are always placed relative to a
 * block, so the nearest one, with `y` held inside it, is the answer.
 */
export function nearestBlock(
  list: Element,
  y: number,
  drag: Drag,
): { el: Element; y: number } | null {
  if (drag.kind === 'chat') return null;
  const blocks = Array.from(
    list.querySelectorAll(drag.kind === 'task' ? '[data-task-id]' : '[data-area-id]'),
  );
  let best: { el: Element; y: number; gap: number } | null = null;
  for (const el of blocks) {
    const r = el.getBoundingClientRect();
    const gap = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (best === null || gap < best.gap)
      best = { el, y: Math.min(Math.max(y, r.top), r.bottom), gap };
  }
  return best;
}

/** The ops a drop sends, none when it would change nothing. */
export function dropOps(drag: Drag, target: DropTarget, view: TasksView): TaskOp[] {
  if (drag.kind === 'chat') {
    if (target.kind !== 'into-task' && target.kind !== 'unsorted') return [];
    const taskId = target.kind === 'into-task' ? target.taskId : null;
    const taskOf = new Map<string, string>();
    for (const t of view.areas.flatMap((a) => a.tasks)) {
      for (const r of t.rows) taskOf.set(r.chatId, t.id);
    }
    return drag.ids
      .filter((chatId) => (taskOf.get(chatId) ?? null) !== taskId)
      .map((chatId) => ({ kind: 'chat.assign', chatId, taskId }));
  }
  if (drag.kind === 'task' && target.kind === 'task-before') {
    const area = view.areas.find((a) => a.tasks.some((t) => t.id === drag.id));
    const ids = area?.tasks.map((t) => t.id) ?? [];
    const next = ids[ids.indexOf(drag.id) + 1] ?? null;
    if (area?.id === target.areaId && (target.beforeId === drag.id || target.beforeId === next)) {
      return [];
    }
    return [{ kind: 'task.place', id: drag.id, areaId: target.areaId, beforeId: target.beforeId }];
  }
  if (drag.kind === 'area' && target.kind === 'area-before') {
    const ids = view.areas.map((a) => a.id);
    const next = ids[ids.indexOf(drag.id) + 1] ?? null;
    if (target.beforeId === drag.id || target.beforeId === next) return [];
    return [{ kind: 'area.place', id: drag.id, beforeId: target.beforeId }];
  }
  return [];
}

/** An input that takes a name in place: ⏎ commits, Esc or a blank ⏎ cancels. */
function InlineName({
  placeholder,
  testId,
  onCommit,
  onCancel,
}: {
  placeholder: string;
  testId: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <input
      ref={ref}
      className="task-input"
      data-testid={testId}
      placeholder={placeholder}
      aria-label={placeholder}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const v = e.currentTarget.value.trim();
          if (v === '') onCancel();
          else onCommit(v);
        }
      }}
      onBlur={onCancel}
    />
  );
}

/** The slot a drop would fill, labelled with what is being dragged. */
function DropSlot({ kind, name }: { kind: 'chat' | 'task' | 'area'; name: string }): JSX.Element {
  return (
    <div className={`drop-slot drop-slot-${kind}`} data-testid={`drop-slot-${kind}`} aria-hidden>
      <span>{name}</span>
    </div>
  );
}

function TaskBlock({
  task,
  nextId,
  renderRow,
}: {
  task: TaskGroup;
  nextId: string | null;
  renderRow: (row: ChatRow) => ReactNode;
}): JSX.Element {
  const pending = useTasksStore((s) => s.pending[task.id]);
  const done = pending !== undefined;
  const menu = useContextMenu();
  const drag = useTaskDrag((s) => s.drag);
  const into = useTaskDrag(
    (s) =>
      s.drag?.kind === 'chat' &&
      s.target?.kind === 'into-task' &&
      s.target.taskId === task.id &&
      s.drag.ids.some((id) => !task.rows.some((r) => r.chatId === id)),
  );
  const lifted = drag?.kind === 'task' && drag.id === task.id;

  const items = (): ContextMenuItem[] => [
    {
      id: 'rename',
      label: 'Rename',
      icon: null,
      run: () =>
        void useUiStore
          .getState()
          .prompt({ title: 'Rename task', initialValue: task.name, confirmLabel: 'Rename' })
          .then((name) => {
            if (name !== null && name.trim() !== '' && name.trim() !== task.name) {
              sendTaskOp({ kind: 'task.rename', id: task.id, name: name.trim() });
            }
          }),
    },
    {
      id: 'move-area',
      label: 'Move to area…',
      icon: null,
      run: () => void moveTaskToArea(task),
    },
    {
      id: 'delete',
      label: 'Delete task',
      icon: null,
      danger: true,
      run: () =>
        void useUiStore
          .getState()
          .confirm({
            title: 'Delete task',
            message: `Delete task "${task.name}"? Its chats stay, and move to Unsorted.`,
            confirmLabel: 'Delete',
            danger: true,
          })
          .then((ok) => {
            if (ok) sendTaskOp({ kind: 'task.delete', id: task.id });
          }),
    },
  ];

  const newChat = (): void => {
    openPath(newChatForTask(task.id));
  };

  return (
    <div
      className={`task${done ? ' is-done' : ''}${into ? ' drop-into' : ''}${lifted ? ' drag-source' : ''}`}
      data-testid={`task-${task.id}`}
      data-task-id={task.id}
      data-area-id={task.areaId}
      {...(nextId !== null ? { 'data-next-id': nextId } : {})}
      {...(done ? { 'data-done': 'true' } : {})}
      role="list"
    >
      <div
        className="task-row"
        role="listitem"
        data-testid={`task-row-${task.id}`}
        draggable={!done}
        onDragStart={(e: DragEvent) => {
          e.stopPropagation();
          e.dataTransfer.setData(TASK_MIME, task.id);
          e.dataTransfer.effectAllowed = 'move';
          startDrag({ kind: 'task', id: task.id, name: task.name });
        }}
        onDragEnd={() => useTaskDrag.getState().end()}
        onContextMenu={menu.openAt}
      >
        {done ? null : (
          <span className="drag-grip" aria-hidden>
            <GripVertical size={14} />
          </span>
        )}
        <button
          type="button"
          className="task-tick"
          data-testid={`task-tick-${task.id}`}
          aria-label={`Tick off ${task.name}`}
          aria-pressed={done}
          disabled={done}
          onClick={() => useTasksStore.getState().tick(task.id)}
        >
          <Check size={11} strokeWidth={3} aria-hidden />
        </button>
        <span className="name" title={task.name}>
          {task.name}
        </span>
        {done ? (
          <span className="row-when">
            {pending.sentAt === null ? (
              <button
                type="button"
                className="chip undo-chip"
                data-testid={`task-undo-${task.id}`}
                onClick={() => useTasksStore.getState().undo(task.id)}
              >
                Undo
              </button>
            ) : null}
          </span>
        ) : (
          <>
            <span className="row-when task-count" data-testid={`task-count-${task.id}`}>
              {task.rows.length > 0 ? task.rows.length : ''}
            </span>
            <span className="row-tools">
              <button
                type="button"
                className="pin-btn"
                data-testid={`task-new-chat-${task.id}`}
                title="New chat in this task"
                aria-label={`New chat in ${task.name}`}
                onClick={newChat}
              >
                <Plus size={16} aria-hidden />
              </button>
              <button
                type="button"
                className="pin-btn"
                data-testid={`task-more-${task.id}`}
                title="More"
                aria-label="Task actions"
                onClick={menu.openAt}
              >
                <MoreHorizontal size={16} aria-hidden />
              </button>
            </span>
          </>
        )}
      </div>
      <div className="task-chats">
        {task.rows.map((r) => renderRow(r))}
        <TaskDrafts taskId={task.id} />
        {into && drag !== null ? <DropSlot kind="chat" name={drag.name} /> : null}
      </div>
      <ContextMenu
        anchor={menu.anchor}
        items={menu.anchor === null ? [] : items()}
        onClose={menu.close}
        label="Task actions"
        testId={`task-menu-${task.id}`}
      />
    </div>
  );
}

/** Move a task to another area, chosen in the choice modal. */
async function moveTaskToArea(task: TaskGroup): Promise<void> {
  const { areas } = useTasksStore.getState();
  const picked = await choose({
    title: 'Move to area',
    subtitle: task.name,
    options: areas.map((a) => ({ id: a.id, label: a.name, current: a.id === task.areaId })),
    addLabel: 'New area…',
  });
  if (picked === null) return;
  if (picked.kind === 'option') {
    if (picked.id !== task.areaId)
      sendTaskOp({ kind: 'task.move', id: task.id, areaId: picked.id });
    return;
  }
  if (picked.kind !== 'add') return;
  const name = await useUiStore
    .getState()
    .prompt({ title: 'New area', placeholder: 'Area name', confirmLabel: 'Create' });
  if (name === null || name.trim() === '') return;
  const areaId = newTaskId('area');
  if (sendTaskOp({ kind: 'area.create', id: areaId, name: name.trim() })) {
    sendTaskOp({ kind: 'task.move', id: task.id, areaId });
  }
}

function AreaBlock({
  area,
  nextAreaId,
  collapsed,
  onToggle,
  renderRow,
}: {
  area: TasksView['areas'][number];
  nextAreaId: string | null;
  collapsed: boolean;
  onToggle: () => void;
  renderRow: (row: ChatRow) => ReactNode;
}): JSX.Element {
  const menu = useContextMenu();
  const [adding, setAdding] = useState(false);
  const drag = useTaskDrag((s) => s.drag);
  const target = useTaskDrag((s) => s.target);
  const rowCount = area.tasks.reduce((n, t) => n + t.rows.length, 0);
  // While an area is dragged every area folds to its header, so the targets are short.
  const folded = collapsed || drag?.kind === 'area';
  const lifted = drag?.kind === 'area' && drag.id === area.id;
  const taskSlotBefore = (beforeId: string | null): boolean =>
    drag?.kind === 'task' &&
    target?.kind === 'task-before' &&
    target.areaId === area.id &&
    target.beforeId === beforeId;
  const slot = drag !== null ? <DropSlot kind="task" name={drag.name} /> : null;
  const items = (): ContextMenuItem[] => [
    {
      id: 'rename',
      label: 'Rename area',
      icon: null,
      run: () =>
        void useUiStore
          .getState()
          .prompt({ title: 'Rename area', initialValue: area.name, confirmLabel: 'Rename' })
          .then((name) => {
            if (name !== null && name.trim() !== '' && name.trim() !== area.name) {
              sendTaskOp({ kind: 'area.rename', id: area.id, name: name.trim() });
            }
          }),
    },
    {
      id: 'delete',
      label: 'Delete area',
      icon: null,
      danger: true,
      run: () => {
        const n = area.tasks.length;
        const del = (): void => {
          sendTaskOp({ kind: 'area.delete', id: area.id });
        };
        if (n === 0) {
          del();
          return;
        }
        void useUiStore
          .getState()
          .confirm({
            title: 'Delete area',
            message: `Delete area "${area.name}" and its ${n} ${n === 1 ? 'task' : 'tasks'}? Their chats stay, and move to Unsorted.`,
            confirmLabel: 'Delete',
            danger: true,
          })
          .then((ok) => {
            if (ok) del();
          });
      },
    },
  ];
  return (
    <section
      className={`sb-folder task-area${lifted ? ' drag-source' : ''}`}
      data-testid={`task-area-${area.id}`}
      data-area-id={area.id}
      {...(nextAreaId !== null ? { 'data-next-area-id': nextAreaId } : {})}
      {...(area.tasks[0] !== undefined ? { 'data-first-task-id': area.tasks[0].id } : {})}
    >
      <div
        className="folder-head"
        onContextMenu={menu.openAt}
        data-testid={`area-head-${area.id}`}
        draggable
        onDragStart={(e: DragEvent) => {
          e.dataTransfer.setData(AREA_MIME, area.id);
          e.dataTransfer.effectAllowed = 'move';
          startDrag({ kind: 'area', id: area.id, name: area.name });
        }}
        onDragEnd={() => useTaskDrag.getState().end()}
      >
        <span className="drag-grip" aria-hidden>
          <GripVertical size={14} />
        </span>
        <button
          type="button"
          className="folder-head-toggle"
          data-testid={`area-collapse-${area.id}`}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${area.name}`}
          onClick={onToggle}
        >
          {folded ? (
            <ChevronRight size={13} aria-hidden className="folder-head-chev" />
          ) : (
            <ChevronDown size={13} aria-hidden className="folder-head-chev" />
          )}
          <span className="folder-head-label">{area.name}</span>
        </button>
        {folded ? (
          <span className="folder-head-count" data-testid={`area-count-${area.id}`}>
            {rowCount}
          </span>
        ) : null}
      </div>
      {folded ? (
        taskSlotBefore(null) ? (
          slot
        ) : null
      ) : (
        <>
          {area.tasks.map((t, i) => [
            taskSlotBefore(t.id) ? <div key={`slot/${t.id}`}>{slot}</div> : null,
            <TaskBlock
              key={t.id}
              task={t}
              nextId={area.tasks[i + 1]?.id ?? null}
              renderRow={renderRow}
            />,
          ])}
          {taskSlotBefore(null) ? slot : null}
          {adding ? (
            <div className="task-row task-new">
              <span className="task-tick" aria-hidden="true" />
              <InlineName
                placeholder="New task"
                testId={`area-new-task-input-${area.id}`}
                onCommit={(name) => {
                  setAdding(false);
                  createTask(name, area.id);
                }}
                onCancel={() => setAdding(false)}
              />
            </div>
          ) : (
            <button
              type="button"
              className="add-task"
              data-testid={`area-add-task-${area.id}`}
              onClick={() => setAdding(true)}
            >
              <span className="add-task-tick" aria-hidden>
                <Plus size={12} />
              </span>
              <span>New task</span>
            </button>
          )}
        </>
      )}
      <ContextMenu
        anchor={menu.anchor}
        items={menu.anchor === null ? [] : items()}
        onClose={menu.close}
        label="Area actions"
        testId={`area-menu-${area.id}`}
      />
    </section>
  );
}

/**
 * Chats dragged from anywhere in the sidebar. A row inside a multi-selection
 * takes the whole selection with it; any other row goes alone.
 */
function useChatDragWatch(): void {
  useEffect(() => {
    let sources: Element[] = [];
    const onStart = (e: globalThis.DragEvent): void => {
      if (!e.dataTransfer?.types.includes(CHAT_MIME)) return;
      const row = (e.target as Element | null)?.closest?.('[data-testid^="chat-row-"]');
      if (!row) return;
      const id = row.getAttribute('data-testid')!.slice('chat-row-'.length);
      const selected = useSelectionStore.getState().selected;
      const ids = selected.length > 1 && selected.includes(id) ? selected : [id];
      const name =
        ids.length > 1
          ? `${ids.length} chats`
          : (row.getAttribute('title') ?? row.querySelector('.name')?.textContent ?? '');
      sources = ids.flatMap((i) =>
        Array.from(document.querySelectorAll(`[data-testid="chat-row-${i}"]`)),
      );
      startDrag({ kind: 'chat', ids, name }, () =>
        sources.forEach((el) => el.classList.add('drag-source')),
      );
    };
    const onEnd = (): void => {
      sources.forEach((el) => el.classList.remove('drag-source'));
      sources = [];
      if (live?.kind === 'chat') useTaskDrag.getState().end();
    };
    // Bubble phase: the row's own dragstart (React's, at the root) has set its data by then.
    document.addEventListener('dragstart', onStart);
    document.addEventListener('dragend', onEnd);
    return () => {
      document.removeEventListener('dragstart', onStart);
      document.removeEventListener('dragend', onEnd);
      onEnd();
    };
  }, []);
}

export function TasksList({
  view,
  collapsedFolders,
  toggleCollapsed,
  renderRow,
  renderUnsortedRow,
}: {
  view: TasksView;
  collapsedFolders: string[];
  toggleCollapsed: (key: string) => void;
  renderRow: (row: ChatRow) => ReactNode;
  renderUnsortedRow: (row: ChatRow) => ReactNode;
}): JSX.Element {
  const loadError = useTasksStore((s) => s.loadError);
  const [addingArea, setAddingArea] = useState(false);
  const unsortedCollapsed = collapsedFolders.includes(UNSORTED_KEY);
  const drag = useTaskDrag((s) => s.drag);
  const target = useTaskDrag((s) => s.target);
  useChatDragWatch();
  const areaSlotBefore = (beforeId: string | null): boolean =>
    drag?.kind === 'area' && target?.kind === 'area-before' && target.beforeId === beforeId;
  const areaSlot = drag !== null ? <DropSlot kind="area" name={drag.name} /> : null;
  const unsortedInto = drag?.kind === 'chat' && target?.kind === 'unsorted';

  const onDragOver = (e: DragEvent<HTMLDivElement>): void => {
    const d = live;
    if (d === null) return;
    const el = e.target as Element;
    // On the slot itself the target stays as it is. The slot sits outside any
    // block, so reading it afresh would put it at the end of the area, move the
    // layout, and bring it back: the flicker.
    if (el.closest('.drop-slot') !== null) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      return;
    }
    let t = dropTargetAt(el, e.clientY, d);
    // A gap between or above blocks goes to the nearest block; the ends of the
    // list (New area, Unsorted) are not gaps and name no place for a task or area.
    if (t === null && el.closest('[data-tasks-end], [data-unsorted]') === null) {
      const near = nearestBlock(e.currentTarget, e.clientY, d);
      if (near !== null) t = dropTargetAt(near.el, near.y, d);
    }
    if (t === null || dropOps(d, t, view).length === 0) {
      useTaskDrag.getState().aim(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!sameTarget(useTaskDrag.getState().target, t)) useTaskDrag.getState().aim(t);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    const d = live;
    // The slot drawn is where it lands; the slot itself carries no place of its own.
    const t =
      d === null
        ? null
        : (useTaskDrag.getState().target ?? dropTargetAt(e.target as Element, e.clientY, d));
    useTaskDrag.getState().end();
    if (d === null || t === null) return;
    const ops = dropOps(d, t, view);
    if (ops.length === 0) return;
    e.preventDefault();
    if (!ops.every(sendTaskOp)) return;
    if (d.kind === 'chat' && d.ids.length > 1) useSelectionStore.getState().clear();
  };

  return (
    <div
      className={`tasks-list${drag !== null ? ' is-dragging' : ''}`}
      data-testid="tasks-list"
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          useTaskDrag.getState().aim(null);
      }}
      onDrop={onDrop}
    >
      <NotSentChanges lane="tasks" />
      {loadError !== null ? (
        <div className="empty-hint" data-testid="tasks-load-error">
          Tasks couldn&apos;t be read. The file was set aside on the server.
        </div>
      ) : (
        view.areas.map((a, i) => [
          areaSlotBefore(a.id) ? <div key={`slot/${a.id}`}>{areaSlot}</div> : null,
          <AreaBlock
            key={a.id}
            area={a}
            nextAreaId={view.areas[i + 1]?.id ?? null}
            collapsed={collapsedFolders.includes(areaKey(a.id))}
            onToggle={() => toggleCollapsed(areaKey(a.id))}
            renderRow={renderRow}
          />,
        ])
      )}
      {areaSlotBefore(null) ? areaSlot : null}
      {loadError === null ? (
        <div data-tasks-end>
          {addingArea ? (
            <div className="task-row task-new add-area-new">
              <InlineName
                placeholder="New area"
                testId="new-area-input"
                onCommit={(name) => {
                  setAddingArea(false);
                  sendTaskOp({ kind: 'area.create', id: newTaskId('area'), name });
                }}
                onCancel={() => setAddingArea(false)}
              />
            </div>
          ) : (
            <button
              type="button"
              className="add-area"
              data-testid="new-area"
              onClick={() => setAddingArea(true)}
            >
              <Plus size={16} aria-hidden />
              <span>New area</span>
            </button>
          )}
        </div>
      ) : null}
      {view.unsorted.length > 0 || drag?.kind === 'chat' ? (
        <section
          className={`sb-folder task-area${unsortedInto ? ' drop-into' : ''}`}
          data-testid="tasks-unsorted"
          data-unsorted
        >
          <div className="folder-head">
            <button
              type="button"
              className="folder-head-toggle"
              data-testid="unsorted-collapse"
              aria-expanded={!unsortedCollapsed}
              aria-label={`${unsortedCollapsed ? 'Expand' : 'Collapse'} Unsorted`}
              onClick={() => toggleCollapsed(UNSORTED_KEY)}
            >
              {unsortedCollapsed ? (
                <ChevronRight size={13} aria-hidden className="folder-head-chev" />
              ) : (
                <ChevronDown size={13} aria-hidden className="folder-head-chev" />
              )}
              <span className="folder-head-label">Unsorted</span>
            </button>
            {unsortedCollapsed ? (
              <span className="folder-head-count">{view.unsorted.length}</span>
            ) : null}
          </div>
          {unsortedCollapsed ? null : view.unsorted.map((r) => renderUnsortedRow(r))}
          {unsortedInto && drag !== null ? <DropSlot kind="chat" name={drag.name} /> : null}
        </section>
      ) : null}
    </div>
  );
}
