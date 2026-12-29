// Taking the user to where a dictation's words are going — the pill's tap
// (spec/07 § Dictation into the composer — When the input is off screen).

import { draftsPlatform } from '@patch/client';
import type { Href } from 'expo-router';
import type { DictationTarget } from './dictationSession';
import { revealComposer } from './dictationWords';

/** The screen holding the input a dictation started in. */
export function dictationTargetRoute(target: DictationTarget): string {
  if (target.padId !== undefined) return `/pads/${encodeURIComponent(target.padId)}`;
  return target.draft
    ? draftsPlatform().newChatRoute(target.key)
    : `/chats/${encodeURIComponent(target.key)}`;
}

/**
 * Open the chat, new-chat draft or Pad a dictation started in. An input that is on
 * the showing screen but scrolled out of view is focused in place; one on a
 * screen the user has left (or that is covered) is navigated back to.
 */
export function openDictationTarget(
  target: DictationTarget,
  router: { push(href: Href): void },
): void {
  if (revealComposer(target.key)) return;
  router.push(dictationTargetRoute(target) as Href);
}
