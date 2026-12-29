// The dictate chord (⌘⇧D unless rebound — lib/dictateChord.ts) dictates into
// the composer of the chat on screen — the same gesture as its mic button: grey
// live words in the box, the chord again keeps them, send sends them. Only
// where no transcribe-mode composer is mounted (no chat open, the new-chat
// screen) does the chord fall back to a voice note. Each such
// composer registers its mic here so AppShell can reach it.

import { stopForeignDictation, useDictationSessionStore } from '../stores/dictationSessionStore.js';

/**
 * `at` is the gesture's event `timeStamp` (keyboard or pointer). A hold is
 * measured between two of them, never from when a handler happened to run.
 */
export interface ComposerMic {
  down(at: number): void;
  up(at: number): void;
}

const mics = new Map<string, ComposerMic>();

// A tap on a tab's mic whose composer is not mounted yet (the tab was in the
// background): the composer takes it the moment it registers.
let pendingTap: string | null = null;

/** Register a composer's mic for `chatId`; returns the unregister. */
export function registerComposerMic(chatId: string, mic: ComposerMic): () => void {
  mics.set(chatId, mic);
  if (pendingTap === chatId) {
    pendingTap = null;
    tap(mic, performance.now());
  }
  return () => {
    if (mics.get(chatId) === mic) mics.delete(chatId);
  };
}

export function composerMicFor(chatId: string): ComposerMic | undefined {
  return mics.get(chatId);
}

const tap = (mic: ComposerMic, at: number): void => {
  mic.down(at);
  mic.up(at);
};

/**
 * The mic on `chatId`'s tab, clicked: starts dictating into that chat's
 * composer, or ends the dictation already running into it. The caller brings
 * the chat's tab to the front; a composer that is not mounted yet is started
 * as it mounts.
 */
export function toggleChatDictation(chatId: string, at: number): void {
  const session = useDictationSessionStore.getState().session;
  if (
    session?.target.kind === 'composer' &&
    session.target.id === chatId &&
    (session.phase === 'starting' || session.phase === 'listening')
  ) {
    session.controls.stop();
    return;
  }
  const mic = mics.get(chatId);
  if (mic) tap(mic, at);
  else pendingTap = chatId;
}

// The composer a chord press went to, so its release goes to the same one.
let hotkeyMic: ComposerMic | null = null;
const IGNORE: ComposerMic = { down() {}, up() {} };

/** Dictate chord pressed with `chatId` open. False when no composer took it (→ voice note). */
export function composerHotkeyDown(chatId: string, at: number): boolean {
  // A dictation already running where this chord's composer can't reach (a
  // Pad's note box, or a chat the user has left) is what the chord ends: a
  // second recording would collide with it and lose its words.
  if (stopForeignDictation()) {
    hotkeyMic = IGNORE;
    return true;
  }
  hotkeyMic = mics.get(chatId) ?? null;
  hotkeyMic?.down(at);
  return hotkeyMic !== null;
}

/** Dictate chord released. False when the press was not a composer's (→ voice note). */
export function composerHotkeyUp(at: number): boolean {
  const mic = hotkeyMic;
  hotkeyMic = null;
  mic?.up(at);
  return mic !== null;
}

// Words of a dictation whose composer was left before they landed. If the user
// has come back to the chat, its (new) composer takes them into the box in
// front of them; if not, they go into the chat's draft. Either way they end up
// in the input they were dictated into.
const lateWords = new Map<string, (words: string) => boolean>();

/** Register the composer on screen for `chatId` to take late words; returns the unregister. */
export function registerLateWords(chatId: string, take: (words: string) => boolean): () => void {
  lateWords.set(chatId, take);
  return () => {
    if (lateWords.get(chatId) === take) lateWords.delete(chatId);
  };
}

/** Land late `words` for `chatId`: in its composer if one is up, else through `intoDraft`. False when they could not be put anywhere. */
export function landLateWords(chatId: string, words: string, intoDraft: () => boolean): boolean {
  const take = lateWords.get(chatId);
  return take ? take(words) : intoDraft();
}

// A composer that is on the page can be brought to the user: scrolled into view
// and focused. The dictation pop-up's click uses it when the input a dictation
// is going into is mounted but scrolled out of sight.
const reveals = new Map<string, () => void>();

/** Register how to bring the composer for `key` (draft id, else chat id) into view; returns the unregister. */
export function registerComposerReveal(key: string, reveal: () => void): () => void {
  reveals.set(key, reveal);
  return () => {
    if (reveals.get(key) === reveal) reveals.delete(key);
  };
}

/** Bring the on-page composer for `key` into view. False when none is mounted. */
export function revealComposer(key: string): boolean {
  const reveal = reveals.get(key);
  if (!reveal) return false;
  reveal();
  return true;
}
