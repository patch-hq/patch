// The words every surface uses for a chat whose host is away or whose message
// did not go (spec/12 § Chat status, spec/05 § Chat status). Web, phone and CLI
// read the server's status through this one helper; none of them derives it.

import type { ChatStatusInfo } from './events.js';

export type ChatStatusLabelKind = 'offline' | 'updating' | 'waiting' | 'failed' | 'not_sent';

export interface ChatStatusLabel {
  kind: ChatStatusLabelKind;
  text: string;
}

/** The label for a status that needs one, or null for a status that reads as itself (idle, running). */
export function chatStatusLabel(status: ChatStatusInfo | null | undefined): ChatStatusLabel | null {
  if (status?.state === 'queued_offline') return { kind: 'waiting', text: 'Waiting' };
  if (status?.away === 'offline') return { kind: 'offline', text: `${status.hostName} is offline` };
  if (status?.away === 'restarting') {
    return { kind: 'updating', text: `${status.hostName} is updating` };
  }
  switch (status?.state) {
    case 'failed':
      return status.reason === 'held_message_expired'
        ? { kind: 'not_sent', text: 'Not sent' }
        : { kind: 'failed', text: 'Failed' };
    default:
      return null;
  }
}

/** Whether the server says this chat's host is away, even behind a held message (`queued_offline`). */
export function isHostAway(status: ChatStatusInfo | null | undefined): boolean {
  return status?.away !== undefined;
}

export interface HostBanner {
  kind: 'offline' | 'updating';
  title: string;
  detail: string;
}

/** The chat banner for an away host, or null when the chat's host is not away. */
export function hostBanner(
  status: ChatStatusInfo | null | undefined,
  formatClock: (ms: number) => string,
): HostBanner | null {
  // A message held for the away host says so on the row; the banner stays while the host is gone.
  if (!status) return null;
  if (status.away === 'offline') {
    return {
      kind: 'offline',
      title: `${status.hostName} is offline`,
      detail: `Last seen ${formatClock(status.awaySince)}`,
    };
  }
  if (status.away === 'restarting') {
    return {
      kind: 'updating',
      title: `${status.hostName} is updating`,
      detail: 'Back in about a minute',
    };
  }
  return null;
}

/** What the waiting bubble says: only that it is waiting. */
export const WAITING_BUBBLE_TEXT = 'Waiting';
/** What a queued message's chip says while its host is away. */
export const WAITING_FOR_HOST_TEXT = 'Waiting for the host to come back online';

/** What a turn held for its host to wake says, naming the host. */
export const wakeHoldText = (hostName: string): string =>
  `Waiting for ${hostName} to wake. This turn runs as soon as it does.`;
