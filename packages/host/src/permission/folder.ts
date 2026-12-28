// A folder as it was when a person was asked about it.

import { realpathSync, statSync } from 'node:fs';
import { FolderNotFoundError } from '../chat/errors.js';
import { expandHome } from '../expandHome.js';
import { refuse } from '../control/refusal.js';

export interface PinnedFolder {
  /** Every symlink and `..` resolved. */
  path: string;
  dev: number;
  ino: number;
}

export function pinFolder(folder: string): PinnedFolder {
  try {
    const path = realpathSync(expandHome(folder));
    const { dev, ino } = statSync(path);
    return { path, dev, ino };
  } catch {
    throw new FolderNotFoundError(folder);
  }
}

/** The pinned path, or a refusal when another directory has taken its place. Call it with nothing awaited before the use. */
export function unmoved(pinned: PinnedFolder): string {
  const now = pinFolder(pinned.path);
  if (now.path !== pinned.path || now.dev !== pinned.dev || now.ino !== pinned.ino) {
    throw refuse(
      409,
      'folder_changed',
      `${pinned.path} is not the folder that was approved: it was replaced while the request waited. Nothing ran.`,
    );
  }
  return pinned.path;
}
