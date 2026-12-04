// The words every surface uses for a chat whose host is away or whose message
// did not go (spec/12 § Chat status, spec/05 § Chat status). Web, phone and CLI
// read the server's status through this one helper; none of them derives it.

import type { ChatMessageEvent, ChatStatusInfo } from './events.js';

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
  status: Pick<ChatStatusInfo, 'state' | 'reason' | 'hostName'> | null | undefined,
): ChatStatusLabel | null {
  switch (status?.state) {
    case 'host_offline':
      return { kind: 'offline', text: `${status.hostName} is offline` };
    case 'host_restarting':
      return { kind: 'updating', text: `${status.hostName} is updating` };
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

/** Whether the server says this chat's host is away, even behind a held message (`queued_offline`). */
export function isHostAway(status: Pick<ChatStatusInfo, 'away'> | null | undefined): boolean {
  return status?.away !== undefined;
}

export interface HostBanner {
  kind: 'offline' | 'updating';
  title: string;
  detail: string;
}

/** The chat banner for an away host, or null when the chat's host is not away. */
export function hostBanner(
  status: Pick<ChatStatusInfo, 'away' | 'awaySince' | 'hostName'> | null | undefined,
  formatClock: (ms: number) => string,
): HostBanner | null {
  // A message held for the away host says so on the row; the banner stays while the host is gone.
  const away = status?.away;
  if (away === 'offline') {
    return {
      kind: 'offline',
      title: `${status!.hostName} is offline`,
      detail: `Last seen ${formatClock(status!.awaySince!)}`,
    };
  }
  if (away === 'restarting') {
    return {
      kind: 'updating',
      title: `${status!.hostName} is updating`,
      detail: 'Back in about a minute',
    };
  }
  return null;
}

/** What the waiting bubble says: only that it is waiting. */
export const WAITING_BUBBLE_TEXT = 'Waiting';
/** What a queued message's chip says while its host is away. */
export const WAITING_FOR_HOST_TEXT = 'Waiting for the host to come back online';

/** The text form older records hold for the line a host writes when it comes back from an outage. */
const WAS_OFFLINE_TEXT = /^(.+) was offline (\d{2}:\d{2}) to (\d{2}:\d{2})$/;

/**
 * The "<host> was offline" line a record entry holds, or null when it is not
 * one: typed on entries written now, and the one text form older records hold.
 * The one place either is read.
 */
export function hostOfflineSpan(
  entry: { content?: string | undefined; hostOffline?: ChatMessageEvent['hostOffline'] },
  formatClock: (ms: number) => string,
): { hostName: string; from: string; to: string } | null {
  if (entry.hostOffline) {
    const { hostName, from, to } = entry.hostOffline;
    return { hostName, from: formatClock(from), to: formatClock(to) };
  }
  const m = WAS_OFFLINE_TEXT.exec(entry.content ?? '');
  return m ? { hostName: m[1]!, from: m[2]!, to: m[3]! } : null;
}
