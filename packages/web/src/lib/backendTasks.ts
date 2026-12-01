// Agent CLI installs (Claude Code, Codex), as bell tasks (spec/09 § Background
// work in the bell). A host reports each backend `installing`, then `present`
// or `failed`; this turns that into the one task row the Connect a provider
// card reads, so the card and the bell never disagree.

import { usePresenceStore, type HostPresence } from '../stores/presenceStore.js';
import { hostLabel } from '../routes/settings/hostScope.js';
import { useAppTasksStore } from '../stores/appTasksStore.js';
import { dismissAppTask, failAppTask, finishAppTask, startAppTask } from './appTasks.js';

export function backendTaskId(hostId: string, backendId: string): string {
  return `backend:${hostId}:${backendId}`;
}

const seen = new Set<string>();

/** Reconcile the task rows with what every host reports. Safe to call on every change. */
export function syncBackendTasks(hosts: Record<string, HostPresence>): void {
  for (const host of Object.values(hosts)) {
    for (const b of host.host?.backends ?? []) {
      const id = backendTaskId(host.hostId, b.id);
      if (b.state === 'installing') {
        seen.add(id);
        if (!useAppTasksStore.getState().tasks.some((t) => t.id === id)) {
          startAppTask({
            id,
            label: `Installing ${b.label} on ${hostLabel(host)}`,
            href: '/settings/providers',
            doneMessage: `${b.label} is installed`,
          });
        }
      } else if (seen.has(id)) {
        seen.delete(id);
        if (b.state === 'failed') failAppTask(id, b.error ?? `Installing ${b.label} failed`);
        else if (b.state === 'absent') dismissAppTask(id);
        else finishAppTask(id);
      }
    }
  }
}

/** Start following host reports. Returns the unsubscribe. */
export function startBackendTaskSync(): () => void {
  syncBackendTasks(usePresenceStore.getState().hosts);
  return usePresenceStore.subscribe((s, prev) => {
    if (s.hosts !== prev.hosts) syncBackendTasks(s.hosts);
  });
}

export function resetBackendTasksForTest(): void {
  seen.clear();
}
