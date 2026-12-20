import { useCallback, useMemo } from 'react';
import { projectLabel } from '@patch/wire';
import { useSidebarStore } from '../stores/sidebarStore.js';
import { hostNameOf, usePresenceStore } from '../stores/presenceStore.js';

/** Every known host's display name, by host id. */
export function useHostNames(): Record<string, string> {
  const presenceHosts = usePresenceStore((s) => s.hosts);
  return useMemo(
    () =>
      Object.fromEntries(Object.entries(presenceHosts).map(([id, h]) => [id, hostNameOf(h, id)])),
    [presenceHosts],
  );
}

/** A project's name for a row, told apart from same-named projects by the server's roster of every project. */
export function useProjectLabel(): (folder: string, hostId: string) => string {
  const roster = useSidebarStore((s) => s.folderRoster);
  const hostNames = useHostNames();
  return useCallback(
    (folder, hostId) => projectLabel(folder, hostId, roster, hostNames),
    [roster, hostNames],
  );
}
