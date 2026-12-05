// The words every surface uses for a chat whose host is away or whose message
// did not go (spec/12 § Chat status, spec/05 § Chat status). Web, phone and CLI
// read the server's status through this one helper; none of them derives it.

import { HELD_INPUT_MAX_AGE_MS, type ChatStatusInfo } from './events.js';

export type ChatStatusLabelKind =
  | 'offline'
  | 'updating'
  | 'waiting'
  | 'interrupted'
  | 'retrying'
  | 'failed'
  | 'not_sent';

export interface ChatStatusLabel {
  kind: ChatStatusLabelKind;
  text: string;
}

/** The label for a status that needs one, or null for a status that reads as itself (idle, running). */
export function chatStatusLabel(
  status: Pick<ChatStatusInfo, 'state' | 'reason'> | null | undefined,
  hostName: string,
): ChatStatusLabel | null {
  switch (status?.state) {
    case 'host_offline':
      return { kind: 'offline', text: `${hostName} is offline` };
    case 'host_restarting':
      return { kind: 'updating', text: `${hostName} is updating` };
    case 'queued_offline':
      return { kind: 'waiting', text: 'Waiting' };
    case 'interrupted':
      return { kind: 'interrupted', text: 'Interrupted' };
    case 'running':
      return status.reason === 'retrying' ? { kind: 'retrying', text: 'Retrying' } : null;
    case 'failed':
      return status.reason === 'held_message_expired'
        ? { kind: 'not_sent', text: 'Not sent' }
        : { kind: 'failed', text: 'Failed' };
    default:
      return null;
  }
}

/** Whether the server says this chat's host is away (offline, updating) or holding a message for it. */
export function isHostAwayStatus(
  status: Pick<ChatStatusInfo, 'state'> | null | undefined,
): boolean {
  return (
    status?.state === 'host_offline' ||
    status?.state === 'host_restarting' ||
    status?.state === 'queued_offline'
  );
}

/** Whether the host is gone (offline or restarting), as opposed to holding a message for it. */
export function isHostGoneState(state: string | undefined): boolean {
  return state === 'host_offline' || state === 'host_restarting';
}

/** Whether the chat's host is away right now, even behind a held message (`queued_offline`). */
export function isHostAway(
  status: Pick<ChatStatusInfo, 'state' | 'away'> | null | undefined,
): boolean {
  return isHostGoneState(status?.state) || (status?.state === 'queued_offline' && !!status.away);
}

export interface HostBanner {
  kind: 'offline' | 'updating';
  title: string;
  detail: string;
}

/** The chat banner for an away host, or null when the chat's host is not away. */
export function hostBanner(
  status: Pick<ChatStatusInfo, 'state' | 'since' | 'away' | 'awaySince'> | null | undefined,
  hostName: string,
  formatClock: (ms: number) => string,
): HostBanner | null {
  // A message held for the away host says so on the row; the banner stays while the host is gone.
  const away =
    status?.state === 'queued_offline'
      ? status.away
      : status?.state === 'host_offline'
        ? 'offline'
        : status?.state === 'host_restarting'
          ? 'restarting'
          : undefined;
  if (away === 'offline') {
    return {
      kind: 'offline',
      title: `${hostName} is offline`,
      detail: `Last seen ${formatClock(status?.awaySince ?? status!.since)}`,
    };
  }
  if (away === 'restarting') {
    return {
      kind: 'updating',
      title: `${hostName} is updating`,
      detail: 'Back in about a minute',
    };
  }
  return null;
}

/** What the waiting bubble says: only that it is waiting. */
export const WAITING_BUBBLE_TEXT = 'Waiting';

/** The line under a held message that expired undelivered, with the hold limit as days. */
export function notSentLine(hostName: string): string {
  const days = Math.round(HELD_INPUT_MAX_AGE_MS / 86_400_000);
  return `Not sent: ${hostName} offline ${days} days`;
}

/** The record line's parts, or null when `content` is not one. */
export function parseHostWasOfflineLine(
  content: string | undefined,
): { hostName: string; span: string } | null {
  const m = /^(.+) was offline (\d{2}:\d{2} to \d{2}:\d{2})$/.exec(content ?? '');
  return m ? { hostName: m[1]!, span: m[2]! } : null;
}

/** The quiet line the server writes into a chat's record when its host comes back. */
export function hostWasOfflineLine(
  hostName: string,
  fromMs: number,
  toMs: number,
  formatClock: (ms: number) => string,
): string {
  return `${hostName} was offline ${formatClock(fromMs)} to ${formatClock(toMs)}`;
}
