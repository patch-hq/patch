// The Tasks grouping of the Chats tab (spec/15 § Tasks grouping): the Folders
// section becomes the account's areas and tasks, each task holding its chats,
// with whatever is filed nowhere under Unsorted. Pure: it only lays out the
// chat ids it is given, so which chats are active, pinned, hidden or snoozed
// stays the roster's decision, as it is for the project grouping.

import type { TaskArea, TaskItem } from '@patch/wire';
import type { DropTarget } from './taskDrop';

export type TaskListEntry =
  | { kind: 'area'; area: TaskArea; open: boolean; count: number }
  | { kind: 'task'; task: TaskItem; count: number; ticked: boolean; last: boolean }
  | { kind: 'task-chat'; chatId: string; taskId: string; ticked: boolean; last: boolean }
  | { kind: 'task-empty'; task: TaskItem; last: boolean }
  | { kind: 'new-task'; areaId: string }
  | { kind: 'add-task'; areaId: string }
  | { kind: 'drop-slot'; variant: 'chat' | 'task' | 'area'; label: string }
  | { kind: 'new-area' }
  | { kind: 'unsorted'; open: boolean; count: number }
  | { kind: 'unsorted-chat'; chatId: string }
  | { kind: 'tasks-loading' }
  | { kind: 'tasks-error'; message: string };

export interface TasksListInput {
  areas: readonly TaskArea[];
  tasks: readonly TaskItem[];
  loaded: boolean;
  loadError: string | null;
  /** The folder rows the list would show (already narrowed by search / state filter), in the list's own order. */
  chatIds: readonly string[];
  /** Whether an area's tasks are showing (areas are open until closed). */
  areaOpen(areaId: string): boolean;
  unsortedOpen: boolean;
  /** Ticked tasks: held in their undo window, or sent and not yet gone from the list. */
  pending: Readonly<Record<string, unknown>>;
  /** Area whose inline add-task field is open. */
  addingIn: string | null;
  /** A search or state filter is narrowing the rows: tasks and areas with nothing in them step aside. */
  narrowed: boolean;
  /** A drag in progress: where it would land (a slot opens there) and what it carries. */
  drag?: { kind: 'chat' | 'task' | 'area'; label: string; target: DropTarget | null };
}

export function buildTaskEntries(input: TasksListInput): TaskListEntry[] {
  if (input.loadError !== null) return [{ kind: 'tasks-error', message: input.loadError }];
  if (!input.loaded) return [{ kind: 'tasks-loading' }];

  const taskOf = new Map<string, string>();
  for (const t of input.tasks) for (const id of t.chatIds) taskOf.set(id, t.id);
  const shown = new Set(input.chatIds);
  const out: TaskListEntry[] = [];

  const drag = input.drag;
  const target = drag?.target ?? null;
  const slot = (variant: 'chat' | 'task' | 'area'): void => {
    if (drag !== undefined) out.push({ kind: 'drop-slot', variant, label: drag.label });
  };

  for (const area of input.areas) {
    const tasks = input.tasks.filter((t) => t.areaId === area.id);
    const chatsOf = (t: TaskItem): string[] =>
      input.chatIds.filter((id) => taskOf.get(id) === t.id);
    const visible = input.narrowed ? tasks.filter((t) => chatsOf(t).length > 0) : tasks;
    if (input.narrowed && visible.length === 0) continue;
    const open = input.areaOpen(area.id);
    if (target?.kind === 'area-place' && target.beforeId === area.id) slot('area');
    out.push({ kind: 'area', area, open, count: visible.length });
    if (!open) continue;
    for (const task of visible) {
      const chats = chatsOf(task);
      const ticked = input.pending[task.id] !== undefined;
      if (target?.kind === 'task-place' && target.beforeId === task.id) slot('task');
      // A chat slot closes the task's lit block, so its last row is not.
      const slotAfter = target?.kind === 'chat-into' && target.taskId === task.id;
      const bodyless = chats.length === 0 && ticked;
      out.push({ kind: 'task', task, count: chats.length, ticked, last: bodyless && !slotAfter });
      chats.forEach((chatId, i) =>
        out.push({
          kind: 'task-chat',
          chatId,
          taskId: task.id,
          ticked,
          last: i === chats.length - 1 && !slotAfter,
        }),
      );
      if (chats.length === 0 && !ticked) out.push({ kind: 'task-empty', task, last: !slotAfter });
      if (slotAfter) slot('chat');
    }
    if (target?.kind === 'task-place' && target.areaId === area.id && target.beforeId === null)
      slot('task');
    if (input.addingIn === area.id) out.push({ kind: 'add-task', areaId: area.id });
    else if (!input.narrowed) out.push({ kind: 'new-task', areaId: area.id });
  }
  if (target?.kind === 'area-place' && target.beforeId === null) slot('area');
  if (!input.narrowed) out.push({ kind: 'new-area' });

  const unsorted = input.chatIds.filter((id) => shown.has(id) && !taskOf.has(id));
  // While a chat is dragged Unsorted is always there to drop on.
  if (unsorted.length > 0 || drag?.kind === 'chat') {
    out.push({ kind: 'unsorted', open: input.unsortedOpen, count: unsorted.length });
    if (input.unsortedOpen)
      for (const chatId of unsorted) out.push({ kind: 'unsorted-chat', chatId });
    if (target?.kind === 'chat-into' && target.taskId === null) slot('chat');
  }
  return out;
}

export function taskEntryKey(e: TaskListEntry): string {
  switch (e.kind) {
    case 'area':
      return `ta-${e.area.id}`;
    case 'task':
      return `tt-${e.task.id}`;
    case 'task-chat':
      return `tc-${e.chatId}`;
    case 'task-empty':
      return `te-${e.task.id}`;
    case 'new-task':
    case 'add-task':
      return `tn-${e.areaId}`;
    case 'drop-slot':
      return 't-slot';
    case 'unsorted-chat':
      return `tu-${e.chatId}`;
    default:
      return `t-${e.kind}`;
  }
}
