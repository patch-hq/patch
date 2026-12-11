// Tasks (spec/04 § Tasks, spec/03 § Tasks): the account's areas and tasks and
// which chat is filed under which, owned by the server and mirrored here from
// `tasks.state`. Every edit goes out as a `tasks.op` and comes back as the next
// `tasks.state`: nothing is applied locally first, so the list can never show a
// change the server refused (a refusal arrives as a `chat.error`, which the
// socket already surfaces).
//
// Ticking a task is the one local-only step: the tick is held for
// TICK_UNDO_MS so Undo can cancel it, then `task.complete` is sent. The hold
// lives here, not in a component, so it survives leaving the Chats tab.

import { create } from 'zustand';
import type { TaskArea, TaskItem, TaskOp, TasksStateEvent } from '@patch/wire';
import { getWs } from '../api/ws';
import { useUiStore } from './uiStore';
import { errorCopy } from '@patch/wire';

/** How long a tick can be undone before the completion is sent (spec/04 § Tasks). */
export const TICK_UNDO_MS = 5000;

interface TasksState {
  areas: TaskArea[];
  tasks: TaskItem[];
  /** Set when the server could not read `tasks.json`; the lists are then empty. */
  loadError: string | null;
  /** False until the first `tasks.state` of this connection. */
  loaded: boolean;
  /** Task ids ticked and still inside their undo window. */
  ticked: Record<string, true>;
  applyState(event: TasksStateEvent): void;
  /** False (with an error toast) when the op could not be sent. */
  send(op: TaskOp): boolean;
  tick(taskId: string): void;
  undo(taskId: string): void;
  /** The server refused something: a sent tick it did not act on is unticked so the task is not stuck. */
  serverRefused(): void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** A fresh id for an area or task; the server only needs it to be unique and non-empty. */
export function newTaskId(prefix: 'area' | 'task'): string {
  const bytes = new Uint8Array(8);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `${prefix}-${Date.now().toString(36)}${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export const useTasksStore = create<TasksState>((set, get) => ({
  areas: [],
  tasks: [],
  loadError: null,
  loaded: false,
  ticked: {},
  applyState(event) {
    const open = new Set(event.tasks.map((t) => t.id));
    // A task the server no longer lists (completed or deleted from another
    // surface) has nothing left to undo.
    for (const id of [...timers.keys()]) {
      if (!open.has(id)) {
        clearTimeout(timers.get(id));
        timers.delete(id);
      }
    }
    const ticked: Record<string, true> = {};
    // With the file unreadable the server refuses every op, so no tick can land.
    if (event.loadError === undefined) {
      for (const id of Object.keys(get().ticked)) if (open.has(id)) ticked[id] = true;
    } else {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    }
    set({
      areas: event.areas,
      tasks: event.tasks,
      loadError: event.loadError ?? null,
      loaded: true,
      ticked,
    });
  },
  send(op) {
    try {
      getWs().send({ type: 'tasks.op', op });
      return true;
    } catch (err) {
      useUiStore.getState().pushError(errorCopy.failed('save'), { detail: (err as Error).message });
      return false;
    }
  },
  tick(taskId) {
    if (timers.has(taskId)) return;
    set({ ticked: { ...get().ticked, [taskId]: true } });
    timers.set(
      taskId,
      setTimeout(() => {
        timers.delete(taskId);
        // Not sent, so not done: the tick is undone and the error says why.
        if (!get().send({ kind: 'task.complete', id: taskId })) {
          const { [taskId]: _gone, ...rest } = get().ticked;
          void _gone;
          set({ ticked: rest });
        }
      }, TICK_UNDO_MS),
    );
  },
  undo(taskId) {
    const t = timers.get(taskId);
    if (t === undefined) return;
    clearTimeout(t);
    timers.delete(taskId);
    const { [taskId]: _gone, ...rest } = get().ticked;
    void _gone;
    set({ ticked: rest });
  },
  serverRefused() {
    // A tick still in its undo window has a timer; one without has been sent.
    const ticked: Record<string, true> = {};
    for (const id of Object.keys(get().ticked)) if (timers.has(id)) ticked[id] = true;
    if (Object.keys(ticked).length !== Object.keys(get().ticked).length) set({ ticked });
  },
}));

/** Test seam: drop every pending tick timer. */
export function __resetTasksTimers(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}
