import { useCallback, useMemo } from 'react';
import { projectLabel } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';

/** Host display names by host id, for the hosts that have reported one. */
export function useHostNames(): Record<string, string> {
  const presenceHosts = usePresenceStore((s) => s.hosts);
  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries(presenceHosts).flatMap(([id, h]) =>
          h.host?.hostName ? [[id, h.host.hostName]] : [],
        ),
      ),
    [presenceHosts],
  );
}

/** A project's name for a row, told apart from same-named projects by the server's roster of every project. */
export function useProjectLabel(): (folder: string, hostId: string) => string {
  const roster = useChatStore((s) => s.folderRoster);
  const hostNames = useHostNames();
  return useCallback(
    (folder, hostId) => projectLabel(folder, hostId, roster, hostNames),
    [roster, hostNames],
  );
}
