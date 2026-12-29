import type { DictationTarget } from './dictationSession';
import { holdPadWords } from './padWords';
import { getComposerDraft, setComposerDraft, useNewChatDraftStore } from '@patch/client';
// Where a dictation's words go once the composer that heard them has gone
// (spec/07 § Dictation into the composer — When the input is off screen).
//
// A composer on screen for the key takes the words itself, into the box in
// front of the user. With none on screen they are appended to the draft the
// dictation started in — the chat's unsent text, or the new-chat draft's —
// which the composer shows the next time it is opened. Either way they end up
// in the input they were dictated into.

/** Where in the box words go: at the caret, or after everything (a possibly cut-off transcript). */
export type WordPlace = 'caret' | 'end';

export interface WordSink {
  take(words: string, where: WordPlace): void;
  /** The dictation ended and brought no words. */
  none?(): void;
  /** Send what is in the box, for a send pressed mid-dictation. */
  submit?(): void;
}

const sinks = new Map<string, WordSink>();

/** Register the composer on screen for `key` to take its dictation; returns the unregister. */
export function registerWordSink(key: string, sink: WordSink): () => void {
  sinks.set(key, sink);
  return () => {
    if (sinks.get(key) === sink) sinks.delete(key);
  };
}

/** The composer on screen for `key`, if any. */
export function wordSinkFor(key: string): WordSink | undefined {
  return sinks.get(key);
}

/** `words` appended to `text`, one space between. */
export function appendWords(text: string, words: string): string {
  return text.trim().length > 0 ? `${text.trimEnd()} ${words}` : words;
}

/** Land `words` in the input dictated into: on screen if it is up, else where it takes them from when it is. */
export function landDictatedWords(
  { key, draft, padId }: Pick<DictationTarget, 'key' | 'draft' | 'padId'>,
  words: string,
  where: WordPlace = 'caret',
): void {
  const sink = sinks.get(key);
  if (sink) {
    sink.take(words, where);
    return;
  }
  if (padId !== undefined) holdPadWords(padId, words);
  else if (draft) {
    const drafts = useNewChatDraftStore.getState();
    const cur = drafts.get(key);
    if (!cur) throw new Error(`dictated words have no draft to land in: new-chat draft ${key}`);
    drafts.update(key, { text: appendWords(cur.text, words) });
  } else {
    setComposerDraft(key, appendWords(getComposerDraft(key), words));
  }
}

// A composer on screen can be brought to the user: the pill's tap uses it when
// the input is mounted and focused (screen showing) but scrolled out of view.
const reveals = new Map<string, () => void>();

export function registerReveal(key: string, reveal: () => void): () => void {
  reveals.set(key, reveal);
  return () => {
    if (reveals.get(key) === reveal) reveals.delete(key);
  };
}

/** Bring the on-screen composer for `key` into view. False when none is showing. */
export function revealComposer(key: string): boolean {
  const reveal = reveals.get(key);
  if (!reveal) return false;
  reveal();
  return true;
}
