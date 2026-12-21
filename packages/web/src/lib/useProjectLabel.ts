import { useCallback } from 'react';
import { useHostNames } from '@patch/client';
import { projectLabel } from '@patch/wire';
import { useSidebarStore } from '../stores/sidebarStore.js';

/** A project's name for a row, told apart from same-named projects by the server's roster of every project. */
export function useProjectLabel(): (folder: string, hostId: string) => string {
  const roster = useSidebarStore((s) => s.folderRoster);
  const hostNames = useHostNames();
  return useCallback(
    (folder, hostId) => projectLabel(folder, hostId, roster, hostNames),
    [roster, hostNames],
  );
}
