// The record as a host reports it on `host.host`: the new `update` shape, and the older
// fields derived from it so older surfaces and servers keep working. Delete
// `updateFlags` when the minimum supported protocol passes the builds that read them.

import type { HostInfoEvent, HostUpdateStatus } from '@patch/wire';
import { isStuck } from './policy.js';
import type { UpdateRecord } from './record.js';

/**
 * A check the server answered with something that is not a release signed by the project
 * key. It is the state of the channel, not of an attempt, so the service holds it and the
 * record does not: the next check that reads a release ends it.
 */
export interface CheckRefusal {
  message: string;
  at: number;
  /** When the server first answered this way: the stuck clock. */
  since: number;
}

export function projectStatus(
  rec: UpdateRecord,
  now: number,
  refusal?: CheckRefusal,
): HostUpdateStatus {
  const outcome = refusal
    ? { result: 'failed' as const, code: 'signature' as const, ...refusal }
    : rec.outcome;
  const since = Math.min(rec.since ?? Infinity, refusal?.since ?? Infinity);
  const failedTasks = Object.entries(rec.tasks ?? {})
    .filter(([, t]) => !t.ok)
    .map(([id, t]) => ({ id, message: t.message ?? 'failed' }));
  return {
    ...(rec.wanted !== undefined ? { wanted: rec.wanted } : {}),
    ...(rec.attempt ? { phase: rec.attempt.phase } : {}),
    ...(outcome
      ? {
          outcome: {
            result: outcome.result,
            ...('kind' in outcome && outcome.kind ? { kind: outcome.kind } : {}),
            ...(outcome.code ? { code: outcome.code } : {}),
            message: outcome.message,
            at: outcome.at,
          },
        }
      : {}),
    ...(since !== Infinity ? { since } : {}),
    ...(rec.nextRetryAt !== undefined ? { nextRetryAt: rec.nextRetryAt } : {}),
    ...(isStuck({ ...rec, since }, now) ? { stuck: true as const } : {}),
    ...(failedTasks.length > 0 ? { failedTasks } : {}),
  };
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

type UpdateFlags = Pick<
  HostInfoEvent,
  'updateAvailable' | 'updatePending' | 'updateRefused' | 'updateWaitingForCalls'
>;

export function updateFlags(rec: UpdateRecord, refusal?: CheckRefusal): UpdateFlags {
  const o = rec.outcome?.version === rec.wanted ? rec.outcome : undefined;
  const refused =
    refusal ??
    ((o?.result === 'failed' && o.code !== 'artifact-pending') || o?.result === 'rolled-back'
      ? o
      : undefined);
  const held = o?.result === 'held';
  return {
    updateAvailable: rec.wanted !== undefined,
    ...(o?.code === 'artifact-pending' ? { updatePending: true } : {}),
    ...(refused ? { updateRefused: describeUpdateRefusal(refused.message) } : {}),
    ...(held ? { updateWaitingForCalls: true } : {}),
  };
}
