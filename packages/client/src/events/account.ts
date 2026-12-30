// Owns the account-level lists and settings the server sends whole and re-sends on change; the
// settings are read on every greeting, so there is one trigger for loading them. Anything
// that reacts to one learns of it from the store, not the event.

import type { Connection } from '../connection/connection.js';
import {
  deviceRequested,
  deviceResolved,
  refreshCheckState,
  serverLacksCheck,
} from '../check/flow.js';
import { useCardsStore } from '../stores/cardsStore.js';
import { useNotificationsStore } from '../stores/notificationsStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useTimersStore } from '../stores/timersStore.js';

export function registerAccountStateEvents(conn: Connection): void {
  conn.onLink({
    authenticated: () => {
      void usePreferencesStore.getState().load();
      if (!serverLacksCheck())
        void refreshCheckState().catch((e: unknown) =>
          console.error(`Could not read the device check: ${(e as Error).message}`),
        );
    },
  });
  conn.own('check.device_requested', deviceRequested);
  conn.own('check.device_resolved', (event) => deviceResolved(event.id, event.outcome));
  conn.own('settings.changed', (event) =>
    usePreferencesStore.getState().apply({
      version: event.version,
      settings: event.settings,
      secrets: event.secrets,
      hosts: event.hosts,
    }),
  );
  conn.own('timers.changed', (event) => useTimersStore.getState().apply(event.timers));
  conn.own('cards.changed', (event) => useCardsStore.getState().apply(event.cards));
  conn.own('notifications.changed', () => void useNotificationsStore.getState().load());
}
