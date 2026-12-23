// A person trusting a chat's folder (spec/04 § Folder trust), shared by the web and phone chips.

import { errorCopy } from '@patch/wire';
import { useChatStore } from '../chat/store.js';
import { platform } from '../platform.js';
import { api } from '../rest/endpoints/index.js';

/** How long the host has to report the folder trusted. */
export const TRUST_CONFIRM_MS = 15_000;

const untrusted = (chatId: string): boolean =>
  useChatStore.getState().chats[chatId]?.folderUntrusted === true;

/** Settles when the chat's row no longer says untrusted; rejects if the host never says so. */
function confirmed(chatId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!untrusted(chatId)) return resolve();
    const stop = useChatStore.subscribe(() => {
      if (untrusted(chatId)) return;
      clearTimeout(timer);
      stop();
      resolve();
    });
    const timer = setTimeout(() => {
      stop();
      reject(new Error('The host did not confirm. It may be offline or need updating.'));
    }, TRUST_CONFIRM_MS);
  });
}

/** Never rejects: a failure is shown to the person. */
export async function trustChatFolder(chatId: string): Promise<void> {
  try {
    await api.trustChatFolder(chatId);
    await confirmed(chatId);
  } catch (e) {
    platform().toast.error(errorCopy.failed('trust folder'), { detail: e as Error });
  }
}
