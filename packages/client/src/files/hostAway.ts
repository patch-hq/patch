import { hostAwayPhrase } from '@patch/wire';
import { useLink } from '../lib/link.js';
import { usePresenceStore, useHostName } from '../stores/presenceStore.js';
import { useDirStore } from './dirStore.js';
import { useFilesStore } from './fileStore.js';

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

let stopWatching: (() => void) | null = null;

/**
 * A host that was away and is back: read again what was asked of it and has nothing to show, once per
 * return, so a Files screen saying "<host> is offline" fills in by itself. What is held is left alone:
 * the host's own announcements keep that current.
 */
export function reaskOnHostReturn(): void {
  stopWatching?.();
  const online = (): Record<string, boolean> =>
    Object.fromEntries(
      Object.entries(usePresenceStore.getState().hosts).map(([id, h]) => [id, h.online !== false]),
    );
  let before = online();
  stopWatching = usePresenceStore.subscribe(() => {
    const now = online();
    const back = Object.keys(now).filter((id) => now[id] && before[id] === false);
    before = now;
    for (const hostId of back) {
      for (const [key, l] of Object.entries(useDirStore.getState().lists))
        if (key.startsWith(`${hostId}\n`) && !l.loaded)
          void useDirStore.getState().list(hostId, l.path);
      for (const f of Object.values(useFilesStore.getState().files))
        if (f.hostId === hostId && f.content === null)
          void useFilesStore.getState().invalidate(hostId, f.path);
    }
  });
}
