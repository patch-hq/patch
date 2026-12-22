// A path typed into Files (spec/15 § Files): `~` is the host's home, and the result is absolute and canonical
// or it is refused, never guessed at.

import { ApiError, api } from '@patch/client';

/** The canonical absolute path `text` names, or null when it is not a path. */
export function absoluteFrom(text: string, home: string | null): string | null {
  const t = text.trim();
  const expanded = t === '~' || t.startsWith('~/') ? (home ? home + t.slice(1) : null) : t;
  if (expanded === null || !expanded.startsWith('/')) return null;
  const out: string[] = [];
  for (const part of expanded.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}

/** Whether `path` is a folder or a file on `hostId`; rejects with the host's reason when it is neither. */
export async function kindOf(hostId: string, path: string): Promise<'dir' | 'file'> {
  try {
    await api.hostFilesList(hostId, path);
    return 'dir';
  } catch (err) {
    if (err instanceof ApiError && err.code === 'not_a_directory') return 'file';
    throw err;
  }
}
