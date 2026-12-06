import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useDraftStore } from '../stores/draftStore.js';

// Unsent text lives in `composerDraftStore` (keyed by chat id) for an existing chat and in
// `draftStore` (keyed by draft id) for a new one: that text is one field of the new-chat
// draft's wire record, which also carries its folder and model.
export interface DraftTextKey {
  chatId: string;
  newChatDraftId?: string | undefined;
}

export function readDraftText({ chatId, newChatDraftId }: DraftTextKey): string {
  return newChatDraftId !== undefined
    ? (useDraftStore.getState().drafts[newChatDraftId]?.text ?? '')
    : useComposerDraftStore.getState().get(chatId);
}

export function writeDraftText({ chatId, newChatDraftId }: DraftTextKey, text: string): void {
  if (newChatDraftId !== undefined) useDraftStore.getState().update(newChatDraftId, { text });
  else useComposerDraftStore.getState().setDraft(chatId, text);
}

/** False when the new-chat draft the words were meant for no longer exists. */
export function appendToDraft(key: DraftTextKey, words: string): boolean {
  if (key.newChatDraftId !== undefined && !useDraftStore.getState().drafts[key.newChatDraftId]) {
    return false;
  }
  const cur = readDraftText(key);
  writeDraftText(key, cur.trim().length > 0 ? `${cur.trimEnd()} ${words}` : words);
  return true;
}
