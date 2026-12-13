// The status a chat shows, on every web surface that draws one: one derivation (@patch/wire's
// `deriveBadge`) of the row, so no two surfaces disagree.

import { formatWhen } from '../lib/formatDateTime.js';
import type { JSX } from 'react';
import { chatStatusLabel, deriveBadge, type DisplayBadge, type PendingWake } from '@patch/wire';
import type { ChatRow } from '../stores/types.js';
import { StatusBadge } from './StatusBadge.js';

export function ChatStatusBadge({
  row,
}: {
  row: ChatRow & { pendingWake?: PendingWake | null };
}): JSX.Element {
  const badge = deriveBadge(row);
  return (
    <StatusBadge
      badge={badge}
      pendingWake={row.pendingWake}
      failureReason={badgeDetail(badge, row)}
      statusKind={chatStatusLabel(row.chatStatus)?.kind ?? null}
    />
  );
}

/** What the badge's hover says beyond its name: the failure, the reset, which kind of away. */
export function badgeDetail(badge: DisplayBadge, row: ChatRow): string | null {
  const status = row.chatStatus;
  if (badge === 'errored') return status?.message ?? null;
  if (badge === 'paused' && status?.reason === 'no_connection') return 'Waiting for connection';
  if (badge === 'paused' && status?.reason === 'retrying') return status.message ?? 'Trying again';
  if (badge === 'paused') {
    return status?.resetsAt !== undefined
      ? `Waiting for credit until ${formatWhen(status.resetsAt)}`
      : 'Waiting for credit';
  }
  if (badge === 'away') {
    if (status?.state === 'queued_offline') return 'Message waiting for the host';
    return status?.away === 'restarting' ? 'Host restarting' : 'Host offline';
  }
  return null;
}
