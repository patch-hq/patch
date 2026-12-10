// The record as a host reports it on `host.host`: the new `update` shape, and the older
// fields derived from it so older surfaces and servers keep working. Delete
// `legacyUpdateFields` when the minimum supported protocol passes the builds that read them.

import type { HostInfoEvent, HostUpdateStatus } from '@patch/wire';
import { isStuck } from './policy.js';
import type { UpdateRecord } from './record.js';

export function projectStatus(rec: UpdateRecord, now: number): HostUpdateStatus {
  const failedTasks = Object.entries(rec.tasks ?? {})
    .filter(([, t]) => !t.ok)
    .map(([id, t]) => ({ id, message: t.message ?? 'failed' }));
  return {
    ...(rec.wanted !== undefined ? { wanted: rec.wanted } : {}),
    ...(rec.attempt ? { phase: rec.attempt.phase } : {}),
    ...(rec.outcome
      ? {
          outcome: {
            result: rec.outcome.result,
            ...(rec.outcome.kind ? { kind: rec.outcome.kind } : {}),
            ...(rec.outcome.code ? { code: rec.outcome.code } : {}),
            message: rec.outcome.message,
            at: rec.outcome.at,
          },
        }
      : {}),
    ...(rec.since !== undefined ? { since: rec.since } : {}),
    ...(rec.nextRetryAt !== undefined ? { nextRetryAt: rec.nextRetryAt } : {}),
    ...(isStuck(rec, now) ? { stuck: true as const } : {}),
    ...(failedTasks.length > 0 ? { failedTasks } : {}),
  };
}

/** The install error as a surface shows it: one short line. */
export function failureText(message: string): string {
  if (/ENOSPC|No space left/i.test(message)) return 'this computer is out of disk space';
  const flat = message.replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
}

/**
 * The words a surface shows when an update is refused. `reason` is diagnostic text (target
 * names, internals); the user needs what it means and what to do.
 */
export function describeUpdateRefusal(reason: string): string {
  if (/no artifact for/.test(reason)) {
    return "Update not ready: the new version hasn't finished building for this computer. Try again in a few minutes.";
  }
  if (/ENOSPC|No space left|out of disk space/i.test(reason)) {
    return 'Update refused: this computer is out of disk space. Free some up and it will retry.';
  }
  return `Update failed: ${reason}`;
}

type LegacyFields = Pick<
  HostInfoEvent,
  'updateAvailable' | 'updatePending' | 'updateRefused' | 'updateWaitingForCalls' | 'updateStuck'
>;

export function legacyUpdateFields(rec: UpdateRecord, now: number): LegacyFields {
  const o = rec.outcome?.version === rec.wanted ? rec.outcome : undefined;
  const refused = o?.result === 'failed' && o.code !== 'artifact-pending' ? o : undefined;
  const held = o?.result === 'held';
  return {
    updateAvailable: rec.wanted !== undefined,
    ...(o?.code === 'artifact-pending' ? { updatePending: true } : {}),
    ...(refused ? { updateRefused: describeUpdateRefusal(refused.message) } : {}),
    ...(held ? { updateWaitingForCalls: true } : {}),
    ...(isStuck(rec, now) && rec.since !== undefined && o
      ? {
          updateStuck: {
            reason: held ? ('call' as const) : ('install' as const),
            since: rec.since,
            ...(rec.wanted !== undefined ? { latestVersion: rec.wanted } : {}),
            ...(!held && o.message ? { error: failureText(o.message) } : {}),
          },
        }
      : {}),
  };
}
