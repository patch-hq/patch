// Owns the account-level lists and settings the server sends whole and re-sends on change.

import {
  registerAccountStateEvents,
  usePreferencesStore,
  useSignInStore,
  useTimersStore,
  type Connection,
} from '@patch/client';
import { applyDeveloperLogging } from '../lib/devLog';
import { refreshRoster } from '../lib/rosterRefresh';
import { dismissStoppedTimerNotifications } from '../lib/timerNotifications';
import { useMemoriesStore } from '../stores/memoriesStore';

usePreferencesStore.subscribe((s) => {
  if (s.preferences) applyDeveloperLogging(s.preferences.developerLogging === true);
});
useTimersStore.subscribe((s, prev) => {
  if (s.timers === prev.timers) return;
  void dismissStoppedTimerNotifications(s.timers).catch((e: Error) =>
    console.error('timer notification:', e.message),
  );
});

export function registerAccountEvents(conn: Connection): void {
  // The phone follows only some chats, so a re-greeting, a feed reset or chats moving between sections need the roster again.
  let greeted = false;
  conn.onLink({
    authenticated: () => {
      // The first greeting is covered by bootstrap's cold-start fetch.
      if (greeted) void refreshRoster();
      greeted = true;
    },
    feedReset: () => void refreshRoster(),
    // The socket may have survived the background as a zombie, or live events may have been throttled.
    foregrounded: () => void refreshRoster(),
  });

  conn.own('chats.moved', () => void refreshRoster());
  conn.own('memories.changed', () => useMemoriesStore.getState().changed());
  registerAccountStateEvents(conn);

  conn.own('signin.requested', (event) =>
    useSignInStore.getState().add({ id: event.id, label: event.label, expiresAt: event.expiresAt }),
  );
  conn.own('signin.resolved', (event) =>
    useSignInStore.getState().resolved(event.id, event.outcome),
  );
}
