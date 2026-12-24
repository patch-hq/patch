// The user's areas and tasks as the server last said them (spec/04 § Tasks, spec/03 § Tasks).
// The list is server-owned: this store holds `tasks.state` and sends `tasks.op`; it never edits
// the list itself. The one thing held locally is a tick, held for TASK_UNDO_MS so Undo is local.
// Pending ticks live here, not in a component, so leaving the page does not cancel one.

import { createAccountStore } from './accountStore.js';
import { type TaskArea, type TaskItem, type TaskOp, type TasksStateEvent } from '@patch/wire';
import { changeNow } from '../changes/submit.js';
import { outbox } from '../delivery/outbox.js';

export const TASK_UNDO_MS = 5000;

interface TasksState {
  areas: TaskArea[];
  tasks: TaskItem[];
  /** Set when the server could not read `tasks.json`; the lists are then empty. */
  loadError: string | null;
  /** True once the first `tasks.state` has landed. */
  loaded: boolean;
  /** Ticked tasks: when the complete goes out, and whether it already has. */
  pending: Record<string, { sentAt: number | null; dueAt: number }>;
  apply(event: TasksStateEvent): void;
  /** Tick a task: held for the undo window, then `task.complete`. */
  tick(taskId: string): void;
  undo(taskId: string): void;
  /** The server refused something: a sent tick it did not act on is unticked so the task is not stuck. */
  serverRefused(): void;
  _reset(): void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Make one edit of the areas or tasks: stored on the device, sent in order, and shown as not sent if the server does not take it. */
export function sendTaskOp(op: TaskOp): void {
  changeNow('task.op', op);
}

/** A surface-minted id for an area or a task. */
export function newTaskId(prefix: 'area' | 'task'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The task a chat is filed under, if any. */
export function taskOfChat(tasks: readonly TaskItem[], chatId: string): TaskItem | undefined {
  return tasks.find((t) => t.chatIds.includes(chatId));
}

/** Whether the outbox still holds the complete of `taskId`, sent or not. */
const completing = (taskId: string): boolean =>
  outbox
    .inLane('tasks')
    .some(
      (e) =>
        e.kind === 'change' &&
        e.name === 'task.op' &&
        (e.body as TaskOp).kind === 'task.complete' &&
        (e.body as { id: string }).id === taskId,
    );

const without = (pending: TasksState['pending'], taskId: string): TasksState['pending'] => {
  const { [taskId]: _gone, ...rest } = pending;
  return rest;
};

export const useTasksStore = createAccountStore<TasksState>((set, get) => ({
  areas: [],
  tasks: [],
  loadError: null,
  loaded: false,
  pending: {},
  apply(event) {
    // A tick whose task has left the list (completed, or deleted elsewhere) is finished with.
    const open = new Set(event.tasks.map((t) => t.id));
    const pending = { ...get().pending };
    for (const id of Object.keys(pending)) {
      // With the file unreadable the server refuses every op, so no tick can land.
      if (open.has(id) && event.loadError === undefined) continue;
      clearTimeout(timers.get(id));
      timers.delete(id);
      delete pending[id];
    }
    set({
      areas: event.areas,
      tasks: event.tasks,
      loadError: event.loadError ?? null,
      loaded: true,
      pending,
    });
  },
  tick(taskId) {
    if (get().pending[taskId] !== undefined) return;
    if (!get().tasks.some((t) => t.id === taskId)) return;
    const dueAt = Date.now() + TASK_UNDO_MS;
    set((s) => ({ pending: { ...s.pending, [taskId]: { sentAt: null, dueAt } } }));
    timers.set(
      taskId,
      setTimeout(() => {
        timers.delete(taskId);
        sendTaskOp({ kind: 'task.complete', id: taskId });
        set((s) => ({ pending: { ...s.pending, [taskId]: { sentAt: Date.now(), dueAt } } }));
      }, TASK_UNDO_MS),
    );
  },
  undo(taskId) {
    const p = get().pending[taskId];
    if (p === undefined || p.sentAt !== null) return;
    clearTimeout(timers.get(taskId));
    timers.delete(taskId);
    set((s) => ({ pending: without(s.pending, taskId) }));
  },
  serverRefused() {
    const pending = Object.fromEntries(
      Object.entries(get().pending).filter(([, p]) => p.sentAt === null),
    );
    if (Object.keys(pending).length !== Object.keys(get().pending).length) set({ pending });
  },
  _reset() {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    set({ areas: [], tasks: [], loadError: null, loaded: false, pending: {} });
  },
}));

// A complete the person discards leaves the outbox without the server having acted on it: the row is unticked then, not before,
// so a tick that is held or not sent keeps reading as ticked beside the note that says so.
outbox.subscribe((change) => {
  if (change.type !== 'remove' || change.delivered || change.lane !== 'tasks') return;
  const { pending } = useTasksStore.getState();
  const kept = Object.fromEntries(
    Object.entries(pending).filter(([id, p]) => p.sentAt === null || completing(id)),
  );
  if (Object.keys(kept).length !== Object.keys(pending).length)
    useTasksStore.setState({ pending: kept });
});
