// Taking the user to where a dictation's words are going — the pop-up's click
// (spec/07 § Dictation into the composer — When the input is off screen).

import { composerTargetKey, type DictationTarget } from '../stores/dictationSessionStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { revealComposer } from './composerMic.js';

/**
 * Open the chat, new-chat draft or Pad a dictation started in. An input that is
 * already on the page (scrolled out of view) is scrolled to and focused; one on
 * a page the user has left is navigated back to.
 */
export function openDictationTarget(target: DictationTarget, navigate: (to: string) => void): void {
  if (target.kind === 'pad') {
    useLayoutStore.getState().openTab({ kind: 'page', page: 'pad', padId: target.id });
    return;
  }
  if (revealComposer(composerTargetKey(target))) return;
  navigate(
    target.draftId !== undefined
      ? `/chats/new?draft=${encodeURIComponent(target.draftId)}`
      : `/chats/${target.id}`,
  );
}
