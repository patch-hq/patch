import { usePresenceStore, type ConnectionState } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';

/** `starting` is the first connect of a launch, before anything has failed: nothing to say yet. */
export type Link = 'up' | 'down' | 'starting';

export function linkOf(connection: ConnectionState): Link {
  if (connection === 'connected') return 'up';
  return connection === 'connecting' ? 'starting' : 'down';
}

export const useLink = (): Link => usePresenceStore((s) => linkOf(s.connection));

/** True while the link is down: the one fact the Offline indicator shows. */
export const useLinkDown = (): boolean => useLink() === 'down';

/** The line's words when the device is online and the server does not answer: the one state worth diagnosing. */
export const CANT_REACH_LABEL = 'Can’t reach Patch';

/** What the quiet line says, from facts the surface holds; null while the link is up or still starting. */
export function offlineLabel(
  linkDown: boolean,
  hasInternet: boolean,
  restarting: { version: string | null } | null,
): string | null {
  if (!linkDown) return null;
  if (!hasInternet) return 'Offline';
  if (restarting)
    return restarting.version ? `Restarting into ${restarting.version}` : 'Restarting';
  return CANT_REACH_LABEL;
}

export function useOfflineLabel(): string | null {
  const linkDown = useLinkDown();
  const hasInternet = usePresenceStore((s) => s.hasInternet);
  const restarting = usePresenceStore((s) => s.restarting);
  const showVersion = usePreferencesStore((s) => s.preferences?.autoUpdateHosts !== false);
  return offlineLabel(
    linkDown,
    hasInternet,
    restarting && { version: showVersion ? restarting.version : null },
  );
}
