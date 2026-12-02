// Background work, as the bell shows it (spec/09 § Background work in the bell).
//
// One source for every long job a person should not have to sit and watch: a
// model download, a component install, the Claude Code install, adding a
// machine. A running task is a row at the top of the bell with its label, a bar
// and a figure; a finished one becomes an ordinary entry (`finished`) that
// deep-links to where the feature is used. Callers go through lib/appTasks.ts.

import { create } from 'zustand';

export interface AppTask {
  id: string;
  label: string;
  /** 0..1, or null while the size is not yet known. */
  progress: number | null;
  /** The figure beside the bar, e.g. `212 of 590 MB`. */
  figure: string | null;
  /** Where the work is used; the finished entry and its system notification open it. */
  href: string | null;
  doneMessage: string;
  state: 'running' | 'failed';
  error: string | null;
  /** What the work itself reported when it failed, kept behind a Details disclosure. */
  detail: string | null;
}

export interface FinishedTask {
  id: string;
  message: string;
  href: string | null;
  at: number;
  read: boolean;
}

interface AppTasksState {
  tasks: AppTask[];
  finished: FinishedTask[];
  upsert(task: AppTask): void;
  patch(id: string, patch: Partial<Pick<AppTask, 'progress' | 'figure' | 'label'>>): void;
  fail(id: string, error: string, detail?: string): void;
  complete(id: string, at: number): FinishedTask | null;
  remove(id: string): void;
  markFinishedRead(): void;
  readFinished(id: string): void;
}

/** Entries kept after they finish; older ones fall off. */
const FINISHED_KEPT = 20;

export const useAppTasksStore = create<AppTasksState>((set, get) => ({
  tasks: [],
  finished: [],
  upsert(task) {
    set((s) =>
      s.tasks.some((t) => t.id === task.id)
        ? { tasks: s.tasks.map((t) => (t.id === task.id ? task : t)) }
        : { tasks: [...s.tasks, task] },
    );
  },
  patch(id, patch) {
    set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  },
  fail(id, error, detail) {
    set((s) => ({
      tasks: s.tasks.map((t) =>
        t.id === id ? { ...t, state: 'failed', error, detail: detail ?? null } : t,
      ),
    }));
  },
  complete(id, at) {
    const task = get().tasks.find((t) => t.id === id);
    if (!task) return null;
    const entry: FinishedTask = {
      id: `${id}@${at}`,
      message: task.doneMessage,
      href: task.href,
      at,
      read: false,
    };
    set((s) => ({
      tasks: s.tasks.filter((t) => t.id !== id),
      finished: [entry, ...s.finished].slice(0, FINISHED_KEPT),
    }));
    return entry;
  },
  remove(id) {
    set((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) }));
  },
  markFinishedRead() {
    set((s) => ({ finished: s.finished.map((f) => ({ ...f, read: true })) }));
  },
  readFinished(id) {
    set((s) => ({ finished: s.finished.map((f) => (f.id === id ? { ...f, read: true } : f)) }));
  },
}));

/** True while any task is running (a failed one is shown but does not spin the bell). */
export function useAnyTaskRunning(): boolean {
  return useAppTasksStore((s) => s.tasks.some((t) => t.state === 'running'));
}
