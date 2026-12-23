import { STATUS_LINE_WORDS, hostAwayPhrase, type ChatStatusInfo } from '@patch/wire';
import { usePresenceStore, type ConnectionState } from '../stores/presenceStore.js';

/** `starting` is the first connect of a launch, before anything has failed: nothing to say yet. */
export type Link = 'up' | 'down' | 'starting';

export function linkOf(connection: ConnectionState): Link {
  if (connection === 'connected') return 'up';
  return connection === 'connecting' ? 'starting' : 'down';
}

export const useLink = (): Link => usePresenceStore((s) => linkOf(s.connection));

/** True while the link is down: the one fact the Offline indicator shows. */
export const useLinkDown = (): boolean => useLink() === 'down';

/** What the one status line says (spec/12 § Offline). `host-offline` is the only kind that names a host. */
export type StatusLine =
  | { kind: 'offline' | 'updating' | 'cant-reach'; text: string }
  | { kind: 'host-offline'; text: string; hostName: string; lastSeenAt: number };

export interface LinkFacts {
  connection: ConnectionState;
  hasInternet: boolean;
  updating: boolean;
  dialFailed: boolean;
}

/**
 * The status line from the link and the open chat's server status, or null when there is nothing to say.
 * A link that is not up wins over the chat: what the device knows of hosts is stale until the greeting.
 */
export function statusLine(
  link: LinkFacts,
  chat: ChatStatusInfo | null | undefined,
): StatusLine | null {
  switch (linkOf(link.connection)) {
    case 'starting':
      return null;
    case 'down':
      if (!link.hasInternet) return { kind: 'offline', text: STATUS_LINE_WORDS.offline };
      if (link.updating) return { kind: 'updating', text: STATUS_LINE_WORDS.updating };
      return link.dialFailed ? { kind: 'cant-reach', text: STATUS_LINE_WORDS.cantReach } : null;
    case 'up':
      if (chat?.away === 'restarting')
        return { kind: 'updating', text: STATUS_LINE_WORDS.updating };
      if (chat?.away === 'offline')
        return {
          kind: 'host-offline',
          text: hostAwayPhrase(chat.hostName, 'offline'),
          hostName: chat.hostName,
          lastSeenAt: chat.awaySince,
        };
      return null;
  }
}

export function useStatusLine(chat: ChatStatusInfo | null | undefined): StatusLine | null {
  const connection = usePresenceStore((s) => s.connection);
  const hasInternet = usePresenceStore((s) => s.hasInternet);
  const updating = usePresenceStore((s) => s.updating);
  const dialFailed = usePresenceStore((s) => s.dialFailed);
  return statusLine({ connection, hasInternet, updating, dialFailed }, chat);
}

/** Temporary, for the surfaces not yet on `useStatusLine`. */
export const CANT_REACH_LABEL = STATUS_LINE_WORDS.cantReach;
export const useOfflineLabel = (): string | null => useStatusLine(null)?.text ?? null;
