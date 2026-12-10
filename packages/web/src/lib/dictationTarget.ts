// Taking the user to where a dictation's words are going — the pop-up's click
// (spec/07 § Dictation into the composer — When the input is off screen).

import { composerTargetKey, type DictationTarget } from '../stores/dictationSessionStore.js';
import { revealComposer } from './composerMic.js';
import { openRef } from './open.js';

/**
 * Open the chat, new-chat draft or Pad a dictation started in. An input that is
 * already on the page (scrolled out of view) is scrolled to and focused; one on
 * a page the user has left is opened again.
 */
export function openDictationTarget(target: DictationTarget): void {
  if (target.kind === 'pad') {
    openRef({ kind: 'pad', padId: target.id });
    return;
  }
  if (revealComposer(composerTargetKey(target))) return;
  openRef(
    target.draftId !== undefined
      ? { kind: 'newChat', draft: target.draftId }
      : { kind: 'chat', chatId: target.id },
  );
}
