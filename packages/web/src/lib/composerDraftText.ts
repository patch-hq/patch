import { useComposerDraftStore, useNewChatDraftStore } from '@patch/client';
import { landLateWords } from './composerMic.js';

// Unsent text lives in `composerDraftStore` (keyed by chat id) for an existing chat and in
// `draftStore` (keyed by draft id) for a new one: that text is one field of the new-chat
// draft's wire record, which also carries its folder and model.
export interface DraftTextKey {
  chatId: string;
  newChatDraftId?: string | undefined;
}

export function readDraftText({ chatId, newChatDraftId }: DraftTextKey): string {
  return newChatDraftId !== undefined
    ? (useNewChatDraftStore.getState().drafts[newChatDraftId]?.text ?? '')
    : useComposerDraftStore.getState().get(chatId);
}

export function writeDraftText({ chatId, newChatDraftId }: DraftTextKey, text: string): void {
  if (newChatDraftId !== undefined)
    useNewChatDraftStore.getState().update(newChatDraftId, { text });
  else useComposerDraftStore.getState().setDraft(chatId, text);
}

/** `words` after whatever is already in `cur`, space-separated. */
export function appendWords(cur: string, words: string): string {
  return cur.trim().length > 0 ? `${cur.trimEnd()} ${words}` : words;
}

/** False when the new-chat draft the words were meant for no longer exists. */
export function appendToDraft(key: DraftTextKey, words: string): boolean {
  if (
    key.newChatDraftId !== undefined &&
    !useNewChatDraftStore.getState().drafts[key.newChatDraftId]
  ) {
    return false;
  }
  writeDraftText(key, appendWords(readDraftText(key), words));
  return true;
}

/** Words with nowhere left to go (their input is gone) are kept in a new-chat draft of their own, so the person can still find them. */
export function keepInNewDraft(words: string): void {
  const drafts = useNewChatDraftStore.getState();
  drafts.update(drafts.create(), { text: words });
}

/** The input a dictation was going into, as far as its words are concerned. */
export interface WordsTarget {
  id: string;
  draftId?: string | undefined;
}

/**
 * Put `words` where a dictation was going once the composer that heard them is gone: the composer now on screen
 * for it, else its draft, and when that is gone a new-chat draft of their own. They are on disk when this returns.
 * `newDraft` says they were not put where they were going.
 */
export function landWords(target: WordsTarget, words: string): { newDraft: boolean } {
  const key = { chatId: target.id, newChatDraftId: target.draftId };
  if (landLateWords(target.draftId ?? target.id, words, () => appendToDraft(key, words)))
    return { newDraft: false };
  keepInNewDraft(words);
  return { newDraft: true };
}
