import { fileKey, useDirStore, useNavStore, type Listing } from '@patch/client';
import type { HostFilesEntry } from '@patch/wire';
import { useEffect, useMemo } from 'react';

export interface TreeRow {
  path: string;
  name: string;
  depth: number;
  type: HostFilesEntry['type'];
  open: boolean;
}

const NONE: readonly string[] = [];

/** The folders open under `root` that are showing: each is listed again as the tree mounts. */
export function useExpanded(hostId: string): readonly string[] {
  return useNavStore((s) => s.expanded[hostId] ?? NONE);
}

export function toggleFolder(hostId: string, path: string, expanded: readonly string[]): void {
  const open = expanded.includes(path);
  useNavStore
    .getState()
    .setExpanded(
      hostId,
      open ? expanded.filter((p) => p !== path && !p.startsWith(`${path}/`)) : [...expanded, path],
    );
}

/** The tree flattened to the rows showing, folders first as the host sorted them. */
export function useTreeRows(hostId: string, root: string, expanded: readonly string[]): TreeRow[] {
  const lists = useDirStore((s) => s.lists);

  useEffect(() => {
    void useDirStore.getState().list(hostId, root);
    for (const path of expanded) void useDirStore.getState().list(hostId, path);
  }, [hostId, root, expanded]);

  return useMemo(() => {
    const open = new Set(expanded);
    const rows: TreeRow[] = [];
    const walk = (listing: Listing | undefined, depth: number): void => {
      for (const entry of listing?.entries ?? []) {
        const path = `${listing!.path === '/' ? '' : listing!.path}/${entry.name}`;
        const isOpen = entry.type === 'dir' && open.has(path);
        rows.push({ path, name: entry.name, depth, type: entry.type, open: isOpen });
        if (isOpen) walk(lists[fileKey(hostId, path)], depth + 1);
      }
    };
    walk(lists[fileKey(hostId, root)], 0);
    return rows;
  }, [lists, expanded, hostId, root]);
}
