// spec/15 § Chat detail — Delegate tool row: the state's label,
// shared between the chat screen's tool row and the pushed transcript screen
// so the two never drift (same status, same word).

import type { DelegateUpdateInfo } from '../stores/chatStore';

export const DELEGATE_STATUS_LABEL: Record<DelegateUpdateInfo['status'], string> = {
  running: 'Running',
  'awaiting-permission': 'Awaiting permission',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

/** A "running" subagent silent for longer than this is a dead worker whose
 *  final update never arrived, not a live one. */
export const DELEGATE_STALE_MS = 6 * 60 * 60 * 1000;

/** Whether a subagent is genuinely alive: running or awaiting permission, and
 *  not silent for longer than DELEGATE_STALE_MS. Parked-out-of-credit and
 *  awaiting-permission ones are waiting by design, so never stale. */
export function isLiveDelegate(d: DelegateUpdateInfo, now: number): boolean {
  if (d.status === 'awaiting-permission') return true;
  if (d.status !== 'running') return false;
  if (d.outOfCredit) return true;
  return now - (d.lastActivityAt ?? d.since) < DELEGATE_STALE_MS;
}
