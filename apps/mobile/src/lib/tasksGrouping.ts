// The Tasks grouping of the Chats tab (spec/15 § Tasks grouping): the Folders
// section becomes the account's areas and tasks, each task holding its chats,
// with whatever is filed nowhere under Unsorted. Pure: it only lays out the
// chat ids it is given, so which chats are active, pinned, hidden or snoozed
// stays the roster's decision, as it is for the project grouping.

import type { TaskArea, TaskItem } from '@patch/wire';

export type TaskListEntry =
  | { kind: 'area'; area: TaskArea; open: boolean; count: number }
  | { kind: 'task'; task: TaskItem; count: number; ticked: boolean }
  | { kind: 'task-chat'; chatId: string; ticked: boolean }
  | { kind: 'task-empty'; task: TaskItem }
  | { kind: 'add-task'; areaId: string }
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
  /** Task ids ticked and still inside their undo window. */
  ticked: Readonly<Record<string, true>>;
  /** Area whose inline add-task field is open. */
  addingIn: string | null;
  /** A search or state filter is narrowing the rows: tasks and areas with nothing in them step aside. */
  narrowed: boolean;
}

export function buildTaskEntries(input: TasksListInput): TaskListEntry[] {
  if (input.loadError !== null) return [{ kind: 'tasks-error', message: input.loadError }];
  if (!input.loaded) return [{ kind: 'tasks-loading' }];

  const taskOf = new Map<string, string>();
  for (const t of input.tasks) for (const id of t.chatIds) taskOf.set(id, t.id);
  const shown = new Set(input.chatIds);
  const out: TaskListEntry[] = [];

  for (const area of input.areas) {
    const tasks = input.tasks.filter((t) => t.areaId === area.id);
    const chatsOf = (t: TaskItem): string[] =>
      input.chatIds.filter((id) => taskOf.get(id) === t.id);
    const visible = input.narrowed ? tasks.filter((t) => chatsOf(t).length > 0) : tasks;
    if (input.narrowed && visible.length === 0) continue;
    const open = input.areaOpen(area.id);
    out.push({ kind: 'area', area, open, count: visible.length });
    if (!open) continue;
    for (const task of visible) {
      const chats = chatsOf(task);
      const ticked = input.ticked[task.id] === true;
      out.push({ kind: 'task', task, count: chats.length, ticked });
      for (const chatId of chats) out.push({ kind: 'task-chat', chatId, ticked });
      if (chats.length === 0 && !ticked) out.push({ kind: 'task-empty', task });
    }
    if (input.addingIn === area.id) out.push({ kind: 'add-task', areaId: area.id });
  }
  if (!input.narrowed) out.push({ kind: 'new-area' });

  const unsorted = input.chatIds.filter((id) => shown.has(id) && !taskOf.has(id));
  if (unsorted.length > 0) {
    out.push({ kind: 'unsorted', open: input.unsortedOpen, count: unsorted.length });
    if (input.unsortedOpen)
      for (const chatId of unsorted) out.push({ kind: 'unsorted-chat', chatId });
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
    case 'add-task':
      return `tn-${e.areaId}`;
    case 'unsorted-chat':
      return `tu-${e.chatId}`;
    default:
      return `t-${e.kind}`;
  }
}
