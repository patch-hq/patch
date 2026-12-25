// A send pressed on a dictation whose composer is gone (spec/07 § Nothing said is lost): the words have landed in the
// chat's draft, and what is in the draft goes as a held turn, checked by the hooks with no composer on screen, as a
// held turn found after a reload is.

import { useComposerDraftStore } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import { checkHeld, sendMessage } from './outbox.js';

/** Send the draft of `chatId`. A hook that blocks it leaves it in the transcript to send anyway or discard. */
export async function sendLandedDraft(chatId: string): Promise<void> {
  const drafts = useComposerDraftStore.getState();
  const text = drafts.get(chatId).trim();
  if (!text) return;
  const localId = await sendMessage(chatId, text, [], { held: true });
  if (localId === null) return;
  drafts.setDraft(chatId, '');
  try {
    await checkHeld(chatId, localId);
  } catch (e) {
    // The turn stays held, and is checked again when a page next opens.
    useUiStore.getState().pushError(errorCopy.title('notSent'), { detail: e as Error });
  }
}
