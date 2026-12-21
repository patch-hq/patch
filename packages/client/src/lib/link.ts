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
