// The folder picker sheet's project list (spec/15 § Folder picker sheet). The
// search-box and path logic it shares with web lives in @patch/wire
// (`folder-picker.ts`).

import { folderName, folderMatches, isJunkFolder, shortHomePath } from '@patch/wire';
import type { ChatRow } from '../stores/types';

/** One folder the picker can offer, on one host. */
export interface FolderRecent {
  folder: string;
  hostId: string;
  /** 0 for a registered root, which is offered but never "recently used". */
  lastUpdated: number;
}

interface FolderPickerRow extends FolderRecent {
  name: string;
  shortPath: string;
}

/**
 * Every (folder, host) on offer, most recently used first. Chat-derived
 * entries go through `isJunkFolder` and exclude job-spawned chats (a folder
 * only counts as user-chosen when a person picked it); a host's published
 * roots are designations, offered at `lastUpdated: 0`.
 */
export function buildRecentFolders(
  chats: Record<string, ChatRow>,
  hostFolders: Record<string, { roots: string[]; recent: string[] }>,
): FolderRecent[] {
  const byKey = new Map<string, FolderRecent>();
  const add = (folder: string, hostId: string, lastUpdated: number): void => {
    if (!folder || !hostId) return;
    const key = `${hostId}\u0000${folder}`;
    const existing = byKey.get(key);
    if (!existing || existing.lastUpdated < lastUpdated) {
      byKey.set(key, { folder, hostId, lastUpdated });
    }
  };
  for (const c of Object.values(chats)) {
    if (c.status === 'deleted' || c.jobId || !c.folder || isJunkFolder(c.folder)) continue;
    add(c.folder, c.hostId, c.lastUpdated);
  }
  for (const [hostId, h] of Object.entries(hostFolders)) {
    for (const f of h.recent) if (!isJunkFolder(f)) add(f, hostId, 0);
    for (const f of h.roots) add(f, hostId, 0);
  }
  return [...byKey.values()].sort((a, b) => b.lastUpdated - a.lastUpdated);
}

/** Rows matching `query` by name or path (case-insensitive), narrowed to a host unless `all` (the sheet itself never passes `all`). */
export function filterRows(
  recents: readonly FolderRecent[],
  query: string,
  hostId: string | 'all',
): FolderPickerRow[] {
  const out: FolderPickerRow[] = [];
  for (const r of recents) {
    if (hostId !== 'all' && r.hostId !== hostId) continue;
    if (!folderMatches(r.folder, query)) continue;
    out.push({ ...r, name: folderName(r.folder), shortPath: shortHomePath(r.folder) });
  }
  return out;
}
