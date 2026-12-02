// The way to register background work (spec/09 § Background work in the bell).
//
//   const task = startAppTask({
//     id: 'dictation-model',
//     label: 'Dictation model',
//     doneMessage: 'Dictation is ready',
//     href: '/settings/dictation',
//   });
//   task.update(0.4, '236 of 590 MB');
//   task.done();            // or task.fail('network dropped')
//
// A running task is a row at the top of the bell; finishing turns it into an
// ordinary entry and a system notification that opens `href`. Starting a task
// with the id of one that is running adopts it, so a caller that restarts (a
// remount, a second window) does not show it twice.

import { useAppTasksStore } from '../stores/appTasksStore.js';
import { appNavigate } from './appNavigate.js';

export interface AppTaskSpec {
  /** Stable per piece of work (`component:<hostId>:<id>`), so it is never listed twice. */
  id: string;
  label: string;
  /** Where the work is used; opened from the finished entry and its system notification. */
  href?: string;
  /** What the finished entry says, e.g. `Dictation is ready`. */
  doneMessage: string;
}

export interface AppTaskHandle {
  /** `progress` is 0..1; `figure` the text beside the bar. */
  update(progress: number | null, figure?: string): void;
  done(): void;
  fail(message: string, detail?: string): void;
}

/** A web notification for a finished task, when this device has allowed them. */
function raiseSystemNotification(message: string, href: string | null): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const n = new Notification('Patch', { body: message, tag: `task:${message}` });
  n.onclick = (): void => {
    window.focus();
    if (href !== null) appNavigate(href);
    n.close();
  };
}

export function finishAppTask(id: string): void {
  const entry = useAppTasksStore.getState().complete(id, Date.now());
  if (entry !== null) raiseSystemNotification(entry.message, entry.href);
}

export function startAppTask(spec: AppTaskSpec): AppTaskHandle {
  const store = useAppTasksStore.getState();
  store.upsert({
    id: spec.id,
    label: spec.label,
    progress: null,
    figure: null,
    href: spec.href ?? null,
    doneMessage: spec.doneMessage,
    state: 'running',
    error: null,
    detail: null,
  });
  return {
    update(progress, figure) {
      useAppTasksStore.getState().patch(spec.id, { progress, figure: figure ?? null });
    },
    done() {
      finishAppTask(spec.id);
    },
    fail(message, detail) {
      useAppTasksStore.getState().fail(spec.id, message, detail);
    },
  };
}

/** `message` says what happened in words; `detail` is what the work reported, folded behind Details. */
export function failAppTask(id: string, message: string, detail?: string): void {
  useAppTasksStore.getState().fail(id, message, detail);
}

export function updateAppTask(id: string, progress: number | null, figure?: string): void {
  useAppTasksStore.getState().patch(id, { progress, figure: figure ?? null });
}

/** Take a failed row off the bell. */
export function dismissAppTask(id: string): void {
  useAppTasksStore.getState().remove(id);
}
