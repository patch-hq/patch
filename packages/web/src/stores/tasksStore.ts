// Tasks — the user's areas and tasks, as the server last said them
// (spec/04 § Tasks, spec/03 § Tasks). The list is server-owned: this store
// holds `tasks.state` and sends `tasks.op`; it never edits the list itself.
//
// The one thing held locally is a tick: ticking a task off is not sent for
// five seconds so Undo is purely local (spec/14 § Tasks view). Pending ticks
// live here, not in a component, so leaving the page or ticking another task
// does not cancel one.
//
// NO FALLBACK: an op with no connection is an error toast, not a silent drop.

import { create } from 'zustand';
import {
  errorCopy,
  taskOpFrame,
  type TaskArea,
  type TaskItem,
  type TaskOp,
  type TasksStateEvent,
} from '@patch/wire';
import { getActiveWs } from '../api/ws.js';
import { useUiStore } from './uiStore.js';

/** How long a tick can be undone before `task.complete` is sent. */
export const TASK_UNDO_MS = 5000;

const DRAFT_TASK_KEY = 'patch.newchat.task';

function loadDraftTasks(): Record<string, string> {
  /* v8 ignore next -- jsdom always defines localStorage. */
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DRAFT_TASK_KEY) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return {};
    return Object.fromEntries(
      Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  } catch {
    // Unreadable is a first run: this is only which task a draft was started from.
    return {};
  }
}

interface TasksState {
  /** Which task each new-chat draft was started from (kept on this device with the draft). */
  draftTask: Record<string, string>;
  setDraftTask(draftId: string, taskId: string | null): void;
  areas: TaskArea[];
  tasks: TaskItem[];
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

/** Send one op to the server. Throws nothing; a missing connection is shown. */
export function sendTaskOp(op: TaskOp): boolean {
  const ws = getActiveWs();
  if (ws === null) {
    useUiStore
      .getState()
      .pushError(errorCopy.failed('edit'), { detail: 'Not connected to the server' });
    return false;
  }
  ws.send(taskOpFrame(op));
  return true;
}

/** A surface-minted id for an area or a task. */
export function newTaskId(prefix: 'area' | 'task'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const useTasksStore = create<TasksState>((set, get) => ({
  areas: [],
  tasks: [],
  loadError: null,
  loaded: false,
  pending: {},
  draftTask: loadDraftTasks(),
  setDraftTask(draftId, taskId) {
    const next = { ...get().draftTask };
    if (taskId === null) delete next[draftId];
    else next[draftId] = taskId;
    set({ draftTask: next });
    localStorage.setItem(DRAFT_TASK_KEY, JSON.stringify(next));
  },
  apply(event) {
    // A tick whose task has left the list (completed, or deleted elsewhere) is
    // finished with: stop its timer so it cannot send a complete for nothing.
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
        if (get().pending[taskId] === undefined) return;
        if (sendTaskOp({ kind: 'task.complete', id: taskId })) {
          set((s) => ({ pending: { ...s.pending, [taskId]: { sentAt: Date.now(), dueAt } } }));
        } else {
          // Not sent, so not done: the tick is undone and the error says why.
          set((s) => {
            const { [taskId]: _gone, ...rest } = s.pending;
            return { pending: rest };
          });
        }
      }, TASK_UNDO_MS),
    );
  },
  undo(taskId) {
    const p = get().pending[taskId];
    if (p === undefined || p.sentAt !== null) return;
    clearTimeout(timers.get(taskId));
    timers.delete(taskId);
    set((s) => {
      const { [taskId]: _gone, ...rest } = s.pending;
      return { pending: rest };
    });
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
    set({ areas: [], tasks: [], loadError: null, loaded: false, pending: {}, draftTask: {} });
  },
}));

/** The task a chat is filed under, if any. */
export function taskOfChat(tasks: readonly TaskItem[], chatId: string): TaskItem | undefined {
  return tasks.find((t) => t.chatIds.includes(chatId));
}
