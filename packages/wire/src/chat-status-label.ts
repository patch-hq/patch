// The words every surface uses for a chat whose host is away or whose message
// did not go (spec/12 § Chat status, spec/05 § Chat status). Web, phone and CLI
// read the server's status through this one helper; none of them derives it.

import type { ChatStatusInfo } from './events.js';

export type ChatStatusLabelKind = 'offline' | 'updating' | 'waiting' | 'failed' | 'not_sent';

export interface ChatStatusLabel {
  kind: ChatStatusLabelKind;
  text: string;
}

/** How a host that is away reads, wherever it is named: in a label, a banner or a refusal. */
export function hostAwayPhrase(hostName: string, away: 'restarting' | 'offline'): string {
  return away === 'offline' ? `${hostName} is offline` : `${hostName} updating…`;
}

/** The words of the one status line (spec/12 § Offline), shared by web and phone. */
export const STATUS_LINE_WORDS = {
  offline: 'Offline',
  serverUpdating: 'Server updating…',
  cantReach: 'Can’t reach Patch',
} as const;

/** The one line under an unsent message (spec/12 § Host-offline UX): what it waits for. */
export const DELIVERY_WORDS = {
  sending: 'Sending…',
  link: 'Sends when you’re back online',
  updating: 'Sends after the update',
  behind: 'Sends after the message above',
  behindChange: 'Waiting for a change that was not sent',
} as const;

/** Under a dictation whose live words have stopped (spec/07 § Dictation into the composer): the recording is kept and read at the stop. */
export const LIVE_WORDS_STOPPED = 'Live words stopped. All of it is kept and read when you stop.';

export const deliveryHostWords = (hostName: string): string => `Sends when ${hostName} is back`;

/** The second half of the host-offline line, `formattedClock` being the host's last-seen time as the surface writes a clock. */
export const lastSeenPhrase = (formattedClock: string): string => `Last seen ${formattedClock}`;

/** The label for a status that needs one (an `updating` one is drawn as its icon alone), or null for a status that reads as itself (idle, running). */
export function chatStatusLabel(status: ChatStatusInfo | null | undefined): ChatStatusLabel | null {
  if (status?.away === 'offline') {
    return { kind: 'offline', text: hostAwayPhrase(status.hostName, 'offline') };
  }
  // A row draws an updating chat as its spinning icon alone: the word is for a line that has no icon.
  if (status?.away === 'restarting') {
    return { kind: 'updating', text: hostAwayPhrase(status.hostName, 'restarting') };
  }
  if (status?.state === 'queued_offline') return { kind: 'waiting', text: 'Waiting' };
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

/** What a turn held for its host to wake says, naming the host. */
export const wakeHoldText = (hostName: string): string =>
  `Waiting for ${hostName} to wake. This turn runs as soon as it does.`;
