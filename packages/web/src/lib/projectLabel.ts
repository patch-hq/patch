// Names for a project (folder) in the sidebar.

/**
 * The project's name in a folder header: its basename, plus the host's name in
 * brackets when a project on another host shares that basename (spec/04 § Name
 * — the same rule a chat title follows). A name used on one host carries no host.
 */
export function projectLabel(
  folder: string,
  hostId: string,
  groups: ReadonlyArray<{ folder: string; hostId: string }>,
  hostNames: Record<string, string>,
): string {
  const base = folderBasename(folder);
  const ambiguous = groups.some((g) => g.hostId !== hostId && folderBasename(g.folder) === base);
  return ambiguous ? `${base} (${(hostNames[hostId] ?? hostId).trim()})` : base;
}

/** Last path segment (the folder's basename) — the folder-head + Recent label. */
export function folderBasename(folder: string): string {
  const segs = folder.split('/').filter(Boolean);
  return segs.length > 0 ? segs[segs.length - 1]! : folder;
}
