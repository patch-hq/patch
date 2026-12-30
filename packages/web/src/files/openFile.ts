import { fileKey, useChatStore, useFilesStore, useNavStore } from '@patch/client';
import type { Intent } from '../model/place.js';
import { openRef } from '../lib/open.js';
import { useFilesUiStore } from './filesUiStore.js';

/** Open `path` on `hostId` as a tab: `line` scrolls to it, `intent` is how the opening rules place it. */
export function openFile(
  hostId: string,
  path: string,
  { line, intent = 'open' }: { line?: number; intent?: Intent } = {},
): void {
  useNavStore.getState().noteOpened(hostId, path);
  openRef(
    { kind: 'file', hostId, path, ...(line !== undefined ? { line: String(line) } : {}) },
    intent,
  );
}

const inFolder = (folder: string, path: string): string =>
  path.startsWith('/') ? path : `${folder.replace(/\/$/, '')}/${path}`;

/** Open what a file token names, from the chat's `folder`: a file beside the chat, or a folder (`/` at its end) in Files. */
export function openFileReference(hostId: string, folder: string, path: string): void {
  const absolute = inFolder(folder, path);
  if (path.endsWith('/')) useFilesUiStore.getState().showFolder(hostId, absolute.slice(0, -1));
  else openFile(hostId, absolute, { intent: 'add' });
}

/** Open a path an agent named in `chatId`: on the chat's host, a relative one from the chat's folder, beside the chat. */
export function openChatFile(chatId: string, path: string, opts: { line?: number } = {}): void {
  const chat = useChatStore.getState().chats[chatId];
  if (!chat?.hostId) throw new Error(`chat ${chatId} has no host to open ${path} on`);
  const absolute = inFolder(chat.folder, path);
  openFile(chat.hostId, absolute, { ...opts, intent: 'add' });
}

/** Open a file an agent edited, scrolled to the text it wrote when the file holds it. */
export async function openEdited(chatId: string, path: string, wrote: string): Promise<void> {
  const chat = useChatStore.getState().chats[chatId];
  if (!chat?.hostId) throw new Error(`chat ${chatId} has no host to open ${path} on`);
  const absolute = inFolder(chat.folder, path);
  await useFilesStore.getState().open(chat.hostId, absolute);
  const content = useFilesStore.getState().files[fileKey(chat.hostId, absolute)]?.content ?? '';
  const at = wrote === '' ? -1 : content.indexOf(wrote);
  openChatFile(chatId, absolute, at < 0 ? {} : { line: content.slice(0, at).split('\n').length });
}
