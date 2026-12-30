// A path or name typed into Files, and what it means on the host.

import { isPathQuery } from '@patch/wire';
import { parentOf } from './keys.js';

/**
 * The canonical absolute path `typed` names, or null when it is not one. A leading `~` is the host's
 * home, and is refused while that is unknown; `.` and `..` are resolved (`..` stops at the root).
 */
export function absolutePath(typed: string, home: string | null): string | null {
  const text = typed.trim();
  const full = text === '~' || text.startsWith('~/') ? home && home + text.slice(1) : text;
  if (!full?.startsWith('/')) return null;
  const parts: string[] = [];
  for (const part of full.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/** Where a file made from `typed` goes: a path as it stands, anything else under `root`. No name when it names a folder. */
export function newFilePlace(
  typed: string,
  root: string,
  home: string | null,
): { folder: string; name: string } | null {
  const text = typed.trim();
  const path = absolutePath(isPathQuery(text) ? text : `${root}/${text}`, home);
  if (path === null) return null;
  return text === '' || text === '~' || text.endsWith('/')
    ? { folder: path, name: '' }
    : { folder: parentOf(path), name: path.slice(path.lastIndexOf('/') + 1) };
}
