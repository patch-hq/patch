// Owns the account-level lists and settings the server sends whole and re-sends on change.

import { useSignInStore, type Connection } from '@patch/client';
import { applyDeveloperLogging } from '../lib/devLog';
import { refreshRoster } from '../lib/rosterRefresh';
import { dismissStoppedTimerNotifications } from '../lib/timerNotifications';
import { useCardsStore } from '../stores/cardsStore';
import { useMemoriesStore } from '../stores/memoriesStore';
import { useNotificationsStore } from '../stores/notificationsStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTimersStore } from '../stores/timersStore';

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
  conn.own('timers.changed', (event) => {
    useTimersStore.getState().apply(event.timers);
    void dismissStoppedTimerNotifications(event.timers).catch((e: Error) =>
      console.error('timer notification:', e.message),
    );
  });
  conn.own('cards.changed', (event) => useCardsStore.getState().apply(event.cards));
  conn.own('notifications.changed', () => void useNotificationsStore.getState().load());
  conn.own('settings.changed', (event) => {
    useSettingsStore.getState().applyShared({
      version: event.version,
      settings: event.settings,
      secrets: event.secrets,
      hosts: event.hosts,
    });
    applyDeveloperLogging(event.settings.developerLogging === true);
  });

  conn.own('signin.requested', (event) =>
    useSignInStore.getState().add({ id: event.id, label: event.label, expiresAt: event.expiresAt }),
  );
  conn.own('signin.resolved', (event) => useSignInStore.getState().remove(event.id));
}
