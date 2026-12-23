import {
  useChangesStore,
  useChatStore,
  useNavStore,
  usePlacesStore,
  usePresenceStore,
} from '@patch/client';
import { useEffect } from 'react';
import { focusedChatId } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useFilesUiStore } from '../filesUiStore.js';

/** The host the explorer shows: the one chosen, else the focused chat's, else the first online one. */
export function useExplorerHost(): string | null {
  const chosen = useFilesUiStore((s) => s.hostId);
  const chatHost = useChatStore((s) => {
    const id = focusedChatId(useLayoutStore.getState());
    return id ? s.chats[id]?.hostId : undefined;
  });
  const firstOnline = usePresenceStore((s) => Object.values(s.hosts).find((h) => h.online)?.hostId);
  return chosen ?? chatHost ?? firstOnline ?? null;
}

/** Where the tree is rooted on `hostId`: the remembered folder, else the host's home; null until known. */
export function useExplorerRoot(hostId: string | null): string | null {
  const remembered = useNavStore((s) => (hostId ? s.location[hostId] : undefined));
  const home = usePlacesStore((s) => (hostId ? s.byHost[hostId]?.home : undefined));
  useEffect(() => {
    if (hostId)
      usePlacesStore
        .getState()
        .load(hostId)
        .catch((err: unknown) => console.error('[files] places not loaded', err));
  }, [hostId]);
  return remembered ?? home ?? null;
}

/** The files agents are editing right now on `hostId`. */
export function useEditingPaths(hostId: string): ReadonlySet<string> {
  const changes = useChangesStore((s) => s.byHost[hostId]);
  return new Set(changes?.filter((c) => c.state === 'editing').map((c) => c.path));
}
