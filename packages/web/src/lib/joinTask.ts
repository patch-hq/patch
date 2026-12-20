// Adding a computer or server, as a bell task (spec/09 § Background work in the
// bell). The other machine reports its stages to the server (Connected →
// Download Patch → Start agents); this turns what it reports into the one task
// row, so the add screen, Settings → Hosts and the bell all read the same
// thing, and "Continue in background" leaves the work visible.

import type { HostJoinStatus } from '@patch/client';
import { api, ApiError } from '../api/rest.js';
import { useAppTasksStore } from '../stores/appTasksStore.js';
import { failAppTask, finishAppTask, startAppTask } from './appTasks.js';

/** The installer's sizes are counted in 2^20 bytes, as the add screen shows them. */
const MB = 1024 * 1024;
const mb = (n: number): number => Math.max(1, Math.round(n / MB));

const STAGES = ['connected', 'download', 'start'] as const;

export function joinTaskId(code: string): string {
  return `join:${code}`;
}

/** A report that means the machine is mid-install: past waiting, not yet finished. */
export function joinInProgress(stage: HostJoinStatus['stage'] | undefined): boolean {
  return stage === 'connected' || stage === 'download' || stage === 'start';
}

/** 0..1 across the three stages; the download stage fills with its bytes. */
function fraction(status: HostJoinStatus): number {
  const at = STAGES.indexOf(status.stage as (typeof STAGES)[number]);
  if (at < 0) return 0;
  const inStage =
    status.stage === 'download' && status.total
      ? Math.min(1, (status.bytes ?? 0) / status.total)
      : 0;
  return (at + inStage) / STAGES.length;
}

function figure(status: HostJoinStatus): string {
  switch (status.stage) {
    case 'connected':
      return 'Connected';
    case 'download':
      return status.total
        ? `${mb(status.bytes ?? status.total)} of ${mb(status.total)} MB`
        : 'Downloading Patch';
    case 'start':
      return 'Starting agents';
    default:
      return '';
  }
}

/** Fold one report from the machine into its task row. Safe to call on every poll. */
export function syncJoinTask(code: string, status: HostJoinStatus): void {
  const id = joinTaskId(code);
  const label = `Adding ${status.name ?? 'a computer or server'}`;
  const running = useAppTasksStore.getState().tasks.some((t) => t.id === id);
  if (joinInProgress(status.stage)) {
    const task = running
      ? {
          update: (p: number | null, f?: string) =>
            useAppTasksStore.getState().patch(id, { progress: p, figure: f ?? null, label }),
        }
      : startAppTask({
          id,
          label,
          href: '/settings/hosts',
          doneMessage: 'Computer or server added',
        });
    task.update(fraction(status), figure(status));
    return;
  }
  if (!running) return;
  if (status.stage === 'done') finishAppTask(id);
  else if (status.stage === 'failed')
    failAppTask(id, 'It did not install. Try again from Settings → Hosts.', status.message);
  else useAppTasksStore.getState().remove(id);
}

/** What a task says when the server no longer knows its code (it restarted, or forgot it). */
export const JOIN_CODE_LOST = 'This command is no longer valid. Get a new one in Settings → Hosts.';

/** What a task says when the server has not answered for a while. */
export const JOIN_CONTACT_LOST = 'Lost contact with Patch while adding this machine.';

/** The command can never finish (the server forgot it): end its task, in words. */
export function endJoinTask(code: string): void {
  const id = joinTaskId(code);
  if (useAppTasksStore.getState().tasks.some((t) => t.id === id)) failAppTask(id, JOIN_CODE_LOST);
}

const following = new Set<string>();

/** Polls are every second; a failed one is retried at growing gaps, and only a long run of them is reported. */
export const FOLLOW_POLL_MS = 1000;
export const FOLLOW_RETRY_MAX_MS = 8000;
export const FOLLOW_GIVE_UP_MS = 45_000;

/**
 * Keep following `code` after the screen that showed it is gone, until the
 * machine finishes, fails or the code expires. A poll that fails is retried with
 * backoff; the task fails only once the server has been unreachable for
 * FOLLOW_GIVE_UP_MS, or at once when it says it does not know the code.
 */
export function followJoinInBackground(code: string): void {
  if (following.has(code)) return;
  following.add(code);
  let failingSince: number | null = null;
  let retry = FOLLOW_POLL_MS;
  const tick = (): void => {
    api
      .hostJoinStatus(code)
      .then((status) => {
        failingSince = null;
        retry = FOLLOW_POLL_MS;
        syncJoinTask(code, status);
        if (['done', 'failed', 'expired'].includes(status.stage)) {
          following.delete(code);
          return;
        }
        setTimeout(tick, FOLLOW_POLL_MS);
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) {
          following.delete(code);
          failAppTask(joinTaskId(code), JOIN_CODE_LOST);
          return;
        }
        failingSince ??= Date.now();
        if (Date.now() - failingSince >= FOLLOW_GIVE_UP_MS) {
          following.delete(code);
          failAppTask(joinTaskId(code), JOIN_CONTACT_LOST);
          return;
        }
        retry = Math.min(retry * 2, FOLLOW_RETRY_MAX_MS);
        setTimeout(tick, retry);
      });
  };
  tick();
}
