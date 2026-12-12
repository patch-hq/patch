// A send pressed mid-dictation (spec/07 § Dictation into the composer). The
// turn counts as sent the moment Send is pressed: the transcript shows it as a
// "Transcribing…" row, and what the words turn into is sent by whoever is still
// around when they land — the composer on screen, or, once it has gone, this.

import { errorCopy } from '@patch/wire';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import { getComposerDraft, setComposerDraft } from './composerDraft';
import { checkHeld } from './hookGate';
import { outbox, sendMessage } from './outbox';

let counter = 0;

/** Echo the turn awaiting its words into the transcript; returns the row's localId. */
export function showTranscribing(chatId: string): string {
  counter += 1;
  const localId = `transcribing-${Date.now()}-${counter}`;
  const chats = useChatStore.getState();
  chats.appendLocalUserMessage(chatId, '', localId);
  chats.patchLocalMessage(chatId, localId, { deliveryPending: false, transcribing: true });
  return localId;
}

/** Take the row back out: the words have landed, or will never come. */
export function clearTranscribing(chatId: string, localId: string): void {
  useChatStore.getState().removeLocalMessage(chatId, localId);
}

/**
 * Send what the dictation landed in the chat's draft, for a composer that has
 * gone. A hook that blocks it puts the text back in the draft.
 */
export async function sendLandedDraft(chatId: string): Promise<void> {
  const text = getComposerDraft(chatId).trim();
  if (!text) return;
  const localId = await sendMessage(chatId, text, [], { held: true });
  if (localId === null) return;
  setComposerDraft(chatId, '');
  await checkHeld(chatId, localId, (results) => {
    outbox.discard(chatId, localId);
    setComposerDraft(chatId, text);
    const analysis = results.find((r) => r.decision === 'block')?.analysis ?? 'A hook blocked it';
    useUiStore.getState().pushError(errorCopy.title('messageBlocked'), { detail: analysis });
  });
}
