import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';
import { openFile } from './openFile.js';
import { openRef } from './open.js';
import { relativeToChatFolder } from './openDiff.js';

/** A path an agent wrote on the host: absolute, or under the home directory. */
const HOST_PATH = /^(?:\/|~\/)[^\s]+$/;

export function isHostPath(text: string): boolean {
  return HOST_PATH.test(text);
}

function isInside(folder: string, path: string): boolean {
  const root = folder.replace(/\/+$/, '');
  return path === root || path.startsWith(`${root}/`);
}

/**
 * Open a host path from a chat message: a file inside the chat's folder opens as
 * that chat's file tab, anything else in the host-wide file browser.
 */
export async function openHostPath(
  chat: { chatId: string; hostId: string; folder: string },
  written: string,
): Promise<void> {
  const absolute = written.startsWith('~/')
    ? `${(await api.hostFilesList(chat.hostId)).path.replace(/\/+$/, '')}/${written.slice(2)}`
    : written;
  const isDir = absolute.endsWith('/');
  const path = isDir ? absolute.replace(/\/+$/, '') : absolute;
  if (!isDir && isInside(chat.folder, path)) {
    const rel = relativeToChatFolder(chat.folder, path);
    await openFile({ chatId: chat.chatId, path: rel, name: rel.slice(rel.lastIndexOf('/') + 1) });
    return;
  }
  const slash = path.lastIndexOf('/');
  useUiStore.getState().setHostBrowse({
    hostId: chat.hostId,
    path: isDir ? path : path.slice(0, slash) || '/',
    openFile: isDir ? null : { name: path.slice(slash + 1), path },
    draft: null,
    version: null,
  });
  openRef({ kind: 'hostFiles' });
}
