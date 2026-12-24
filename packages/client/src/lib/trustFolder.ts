// A person trusting or untrusting a chat's folder (spec/04 § Folder trust), shared by web and phone.

import { errorCopy } from '@patch/wire';
import { useChatStore } from '../chat/store.js';
import { platform } from '../platform.js';
import { api } from '../rest/endpoints/index.js';

/** How long the host has to report the folder trusted. */
export const TRUST_CONFIRM_MS = 15_000;

const untrusted = (chatId: string): boolean | undefined =>
  useChatStore.getState().chats[chatId]?.folderUntrusted;

/** Settles when the chat's row says `want`; rejects if the host never says so. */
function confirmed(chatId: string, want: boolean): Promise<void> {
  // A row that says nothing is not one that says untrusted.
  const done = (): boolean => (untrusted(chatId) === true) === want;
  return new Promise((resolve, reject) => {
    if (done()) return resolve();
    const stop = useChatStore.subscribe(() => {
      if (!done()) return;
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
    await confirmed(chatId, false);
  } catch (e) {
    platform().toast.error(errorCopy.failed('trust folder'), { detail: e as Error });
  }
}

/** Never rejects: a failure is shown to the person. */
export async function untrustChatFolder(chatId: string): Promise<void> {
  try {
    await api.untrustChatFolder(chatId);
    await confirmed(chatId, true);
  } catch (e) {
    platform().toast.error(errorCopy.failed('untrust folder'), { detail: e as Error });
  }
}
