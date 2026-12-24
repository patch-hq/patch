import { useEffect, useRef } from 'react';
import { hostAwayPhrase } from '@patch/wire';
import { createSignal } from '../connection/signal.js';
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

/** A host that was away is back: its id. One owner states it; the file stores and any screen load ask again on it. */
export const hostBack = createSignal<string>();

/** Run `again` each time `hostId` comes back, for a screen load still showing nothing. */
export function useOnHostBack(hostId: string, again: () => void): void {
  const latest = useRef(again);
  latest.current = again;
  useEffect(() => hostBack.subscribe((id) => id === hostId && latest.current()), [hostId]);
}

let stopWatching: (() => void) | null = null;
let stopStores: (() => void) | null = null;

/** Watch presence for hosts returning, and state each return once. */
export function watchHostReturns(): void {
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
    for (const hostId of back) hostBack.emit(hostId);
  });
}

/**
 * What the file stores do when a host returns: read again what was asked of it and has nothing to show, once
 * per return. What is held is left alone: the host's own announcements keep that current.
 */
export function reaskOnHostReturn(): void {
  watchHostReturns();
  stopStores?.();
  stopStores = hostBack.subscribe((hostId) => {
    for (const [key, l] of Object.entries(useDirStore.getState().lists))
      if (key.startsWith(`${hostId}\n`) && !l.loaded)
        void useDirStore.getState().list(hostId, l.path);
    for (const f of Object.values(useFilesStore.getState().files))
      if (f.hostId === hostId && f.content === null)
        void useFilesStore.getState().invalidate(hostId, f.path);
  });
}
