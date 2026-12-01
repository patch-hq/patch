// Host component downloads, as bell tasks (spec/09 § Background work in the bell).
//
// A host reports each optional component's state in its info (`downloading`
// with a progress, then `installed` or `failed`). This turns what it reports
// into the shared task rows, so a download started from Settings → Hosts, the
// dictation setup window or the meeting speech setup all show in one place, and
// finishing one says where it is used.

import type { HostInfoEvent } from '@patch/wire';
import { usePresenceStore, type HostPresence } from '../stores/presenceStore.js';
import { hostLabel } from '../routes/settings/hostScope.js';
import { useAppTasksStore } from '../stores/appTasksStore.js';
import { dismissAppTask, failAppTask, finishAppTask, startAppTask } from './appTasks.js';

type Component = NonNullable<HostInfoEvent['components']>[number];

/** What a finished component is called, and where it is used. */
const READY: Record<string, { message: string; href: string }> = {
  whisper: { message: 'Dictation is ready', href: '/settings/dictation' },
  kokoro: { message: 'Read aloud is ready', href: '/settings/voice' },
  voice: { message: 'Voice is ready', href: '/settings/voice' },
};

const NAME: Record<string, string> = {
  whisper: 'Whisper',
  kokoro: 'Read aloud voice',
  voice: 'Voice component',
};

export function componentTaskId(hostId: string, componentId: string): string {
  return `component:${hostId}:${componentId}`;
}

export function megabytes(n: number): string {
  return `${Math.round(n / 1_000_000)}`;
}

/** `212 of 590 MB`. */
export function bytesFigure(received: number, total: number): string {
  return `${megabytes(received)} of ${megabytes(total)} MB`;
}

const seen = new Set<string>();

/** Reconcile the task rows with what every host reports. Safe to call on every change. */
export function syncComponentTasks(hosts: Record<string, HostPresence>): void {
  const live = new Set<string>();
  for (const host of Object.values(hosts)) {
    const components: readonly Component[] = host.host?.components ?? [];
    for (const c of components) {
      const id = componentTaskId(host.hostId, c.id);
      if (c.state === 'downloading') {
        live.add(id);
        const running = useAppTasksStore.getState().tasks.some((t) => t.id === id);
        const ready = READY[c.id];
        if (!running) {
          startAppTask({
            id,
            label: `${NAME[c.id] ?? c.label} on ${hostLabel(host)}`,
            href: ready?.href ?? '/settings/hosts',
            doneMessage: ready?.message ?? `${c.label} is ready`,
          });
        }
        const p = c.progress ?? null;
        useAppTasksStore.getState().patch(id, {
          progress: p,
          figure: p === null ? null : bytesFigure(p * c.bytes, c.bytes),
        });
        seen.add(id);
      } else if (seen.has(id)) {
        seen.delete(id);
        if (c.state === 'installed') finishAppTask(id);
        else if (c.state === 'failed') failAppTask(id, c.error ?? 'The download failed');
        else dismissAppTask(id);
      }
    }
  }
  // A host that dropped off mid-download leaves nothing to track.
  for (const id of [...seen]) {
    if (!live.has(id) && !hostHasComponent(hosts, id)) {
      seen.delete(id);
      dismissAppTask(id);
    }
  }
}

function hostHasComponent(hosts: Record<string, HostPresence>, taskId: string): boolean {
  const [, hostId, componentId] = taskId.split(':');
  return (hosts[hostId ?? '']?.host?.components ?? []).some((c) => c.id === componentId);
}

/** Start following host reports. Returns the unsubscribe. */
export function startComponentTaskSync(): () => void {
  syncComponentTasks(usePresenceStore.getState().hosts);
  return usePresenceStore.subscribe((s, prev) => {
    if (s.hosts !== prev.hosts) syncComponentTasks(s.hosts);
  });
}

export function resetComponentTasksForTest(): void {
  seen.clear();
}
