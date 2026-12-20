// What this phone tells the server about itself while connected, and what it re-reads when it returns to the foreground.

import { createSpeechEngineReporter } from '@patch/wire/direct-call';
import type { Connection } from '@patch/client';
import { currentSpeechEngines } from '../lib/directCall';
import { usePresenceStore } from '../stores/presenceStore';
import { useChatStore } from '../stores/chatStore';

export function registerPhoneReports(conn: Connection): void {
  let speechEngines: ReturnType<typeof createSpeechEngineReporter> | null = null;
  conn.onLink({
    // What this phone can run for a direct call.
    authenticated: () => {
      (speechEngines ??= createSpeechEngineReporter({
        read: currentSpeechEngines,
        send: (event) => conn.safeSend(event),
        onHostsChange: (cb) =>
          usePresenceStore.subscribe((st, prev) => {
            if (st.hosts !== prev.hosts) cb();
          }),
        onError: (err) => console.warn('[patch] could not read this phone’s speech engines', err),
      })).report();
    },
    // Live events for the open chat may have been throttled or lost while backgrounded with the socket still OPEN: ask again from the span held, forced, since the earlier ask may be outstanding on a socket that lost the answer.
    foregrounded: () => {
      const { activeChatId } = useChatStore.getState();
      if (activeChatId !== null) conn.requestHistory(activeChatId, { force: true });
    },
  });
}
