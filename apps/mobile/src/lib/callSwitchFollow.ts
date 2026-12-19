// The chat a call moves to is the chat the user ends up looking at (spec/07 § Switching a
// call's chat). When a call's record names another chat, the phone opens it: always when it
// holds the call, and otherwise only if it was showing the chat the call left. Nobody is moved
// off a chat they are typing in.

import { followsSwitch } from '@patch/wire/call-bar';
import { trackSwitches } from '@patch/wire/call-model';
import { useRouter } from 'expo-router';
import React from 'react';
import { callChatHref } from './appVariant';
import { useCurrentRoute } from './currentRoute';
import { getComposerDraft, hasDraftText } from './composerDraft';
import { mySurfaceId } from './callSurface';
import { useVoiceStore } from '../stores/voiceStore';

/** The chat a screen is showing, from its path. */
export function chatOfPath(pathname: string): string | null {
  const m = /^\/chats\/([^/]+)/.exec(pathname);
  return m?.[1] !== undefined ? decodeURIComponent(m[1]) : null;
}

/** Open the chat a call moves to, for the life of the app. */
export function useFollowCallSwitch(): void {
  const router = useRouter();
  const { pathname } = useCurrentRoute();
  const showing = React.useRef(pathname);
  showing.current = pathname;
  React.useEffect(() => {
    const known = new Map<string, string>();
    trackSwitches(known, useVoiceStore.getState().calls);
    return useVoiceStore.subscribe((state, prev) => {
      if (state.calls === prev.calls) return;
      for (const move of trackSwitches(known, state.calls)) {
        const viewing = chatOfPath(showing.current);
        const follows = followsSwitch({
          holdsCall: move.surfaceId !== null && move.surfaceId === mySurfaceId(),
          viewing,
          from: move.from,
          typing: viewing !== null && hasDraftText(getComposerDraft(viewing)),
        });
        if (follows) router.navigate(callChatHref(move.to));
      }
    });
  }, [router]);
}
