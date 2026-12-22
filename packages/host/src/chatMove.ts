// The on-disk half of a chat leaving this host (spec/04 § Moving to another host), and where a folder's
// composer attachments live.

import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { encodeFolder } from './history.js';

export interface ChatMovePaths {
  /** `~/.patch/chats`. */
  chatsRoot: string;
  /** `~/.patch/moved` — where a moved-away chat's directory is kept. */
  movedRoot: string;
}

/**
 * Where a folder's composer attachments live: the host's own state dir, never
 * the user's project folder.
 */
export function attachmentsDirFor(attachmentsRoot: string, folder: string): string {
  return join(attachmentsRoot, encodeFolder(folder));
}

/**
 * Take a moved-away chat's directory out of the set this host loads, keeping
 * it under `~/.patch/moved/` so it can be recovered by hand. Returns where it
 * went.
 */
export function setAsideMovedChat(chatId: string, paths: ChatMovePaths, now: number): string {
  const chatDir = join(paths.chatsRoot, chatId);
  mkdirSync(paths.movedRoot, { recursive: true });
  const dest = join(paths.movedRoot, `${chatId}-${now}`);
  renameSync(chatDir, dest);
  return dest;
}
