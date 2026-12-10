import { api, isHostOffline } from '../api/rest.js';
import { errorCopy } from '@patch/wire';
import type { Intent } from '../model/place.js';
import { useUiStore, type BrowseRequest } from '../stores/uiStore.js';
import { openRef } from './open.js';

/**
 * Open a file as a tab. A `.docx` is never drawn raw: it is converted and the
 * resulting `.md` opens instead (spec/14 § Document editor).
 */
export async function openFile(r: BrowseRequest, intent?: Intent): Promise<void> {
  if (!r.path.toLowerCase().endsWith('.docx')) {
    openRef({ kind: 'file', chatId: r.chatId, path: r.path }, intent);
    return;
  }
  try {
    const { mdPath } = await api.convertDocx(r.chatId, r.path);
    openRef({ kind: 'file', chatId: r.chatId, path: mdPath }, intent);
  } catch (err) {
    if (isHostOffline(err)) return;
    useUiStore
      .getState()
      .pushError(errorCopy.failed('convert'), { detail: (err as Error).message });
  }
}
