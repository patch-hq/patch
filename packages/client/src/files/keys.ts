/** One file or folder on one host: the key every files store uses. */
export const fileKey = (hostId: string, path: string): string => `${hostId}\n${path}`;

/** The folder holding `path`; `/` holds itself. */
export function parentOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut <= 0 ? '/' : path.slice(0, cut);
}

/** The last segment of `path`. */
export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** Whether `path` is `root` or lies under it. */
export const isUnder = (path: string, root: string): boolean =>
  root === '/' || path === root || path.startsWith(`${root}/`);
