// The chat a call moves to is the chat the user ends up looking at (spec/07 § Switching a
// call's chat). When a call's record names another chat, this surface opens it: always on the
// device holding the call, and elsewhere only if it was showing the chat the call left.
// Nobody is moved off a chat they are typing in.

import { followsSwitch } from '@patch/wire/call-bar';
import { trackSwitches } from '@patch/wire/call-model';
import { focusedChatId } from '../model/select.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { hasDraftText } from './draftText.js';
import { mySurfaceId } from './callSurface.js';
import { openRef } from './open.js';

/** Follow every call's moves for the life of the page; returns the stop. */
export function startCallSwitchFollow(): () => void {
  const known = new Map<string, string>();
  trackSwitches(known, useVoiceStore.getState().calls);
  return useVoiceStore.subscribe((state, prev) => {
    if (state.calls === prev.calls) return;
    for (const move of trackSwitches(known, state.calls)) {
      const viewing = focusedChatId(useLayoutStore.getState());
      const draft = viewing === null ? undefined : useComposerDraftStore.getState().drafts[viewing];
      const follows = followsSwitch({
        holdsCall: move.surfaceId !== null && move.surfaceId === mySurfaceId(),
        viewing,
        from: move.from,
        typing: draft !== undefined && hasDraftText(draft),
      });
      if (follows) openRef({ kind: 'chat', chatId: move.to });
    }
  });
}

export { trackSwitches };
