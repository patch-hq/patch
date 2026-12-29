// A send pressed mid-dictation (spec/07 § Dictation into the composer). The
// turn counts as sent the moment Send is pressed: the transcript shows it as a
// "Transcribing…" row, and what the words turn into is sent by whoever is still
// around when they land — the composer on screen, or, once it has gone, this.

import { errorCopy } from '@patch/wire';
import { outbox, useChatStore, getComposerDraft, setComposerDraft } from '@patch/client';
import { sendMessage } from './outbox';
import { useUiStore } from '../stores/uiStore';
import { checkHeld } from './hookGate';

let counter = 0;

/** Echo the turn awaiting its words into the transcript, with those heard so far; returns the row's localId. */
export function showTranscribing(chatId: string, heard: string): string {
  counter += 1;
  const localId = `transcribing-${Date.now()}-${counter}`;
  const chats = useChatStore.getState();
  chats.addLocalMessage(chatId, '', localId);
  chats.patchLocalMessage(chatId, localId, { transcribing: true, content: heard });
  return localId;
}

/** More live words came after Send was pressed. */
export function updateTranscribing(chatId: string, localId: string, heard: string): void {
  useChatStore.getState().patchLocalMessage(chatId, localId, { content: heard });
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
