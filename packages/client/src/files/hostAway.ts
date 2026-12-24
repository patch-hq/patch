import { hostAwayPhrase } from '@patch/wire';
import { useLink } from '../lib/link.js';
import { usePresenceStore, useHostName } from '../stores/presenceStore.js';

/**
 * What a Files screen says when its host is away, or null. This is not the phone being offline: it is
 * said only while the link is up, since a link that is down says nothing about the host (the screen is "waiting").
 */
export function useHostAway(hostId: string): string | null {
  const away = usePresenceStore((s) => s.hosts[hostId]?.online === false);
  const name = useHostName(hostId);
  const linkUp = useLink() === 'up';
  return linkUp && away ? hostAwayPhrase(name ?? 'This host', 'offline') : null;
}
