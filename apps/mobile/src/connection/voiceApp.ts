// What Patch Voice follows and reads (spec/07 § Voice-only app → What its credential can do): the server lets it
// follow only the chat it is calling and sends it no `settings.changed`; the settings a call needs are read on every greeting.

import type { Connection } from '@patch/client';
import { voiceFollowIds } from '../voice/follow';
import { useVoiceStore } from '../stores/voiceStore';

export function registerVoiceApp(conn: Connection): void {
  conn.follow(() => voiceFollowIds(useVoiceStore.getState().activeSession?.chatId ?? null));
  let stopWatching: (() => void) | null = null;
  conn.onLink({
    started() {
      // A call starting or ending changes the followed chat.
      stopWatching = useVoiceStore.subscribe((now, prev) => {
        if (now.activeSession?.chatId !== prev.activeSession?.chatId) conn.followChanged();
      });
    },
    stopped() {
      stopWatching?.();
      stopWatching = null;
    },
  });
}
