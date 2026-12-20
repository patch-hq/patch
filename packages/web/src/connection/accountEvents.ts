// Owns the account-level lists and settings the server sends whole and re-sends on change.

import type { Connection } from '@patch/client';
import { useSignInStore } from '@patch/client';
import { announceChatsMoved } from '../lib/chatsMoved.js';
import { setCallDetail } from '../lib/callLog.js';
import { showServerNotify } from '../lib/serverNotify.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useTasksStore } from '../stores/tasksStore.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';

/** The account's memories changed: a Memories page on screen reloads. */
export const MEMORIES_CHANGED_EVENT = 'patch:memories-changed';

export function registerAccountEvents(conn: Connection): void {
  // These stores reach `api/rest.js`, which the chat store's importers would otherwise drag into every test; loaded on demand.
  // `apply` keeps the higher version, so a late-resolving import cannot regress it.
  conn.own('settings.changed', (event) => {
    void import('../stores/preferencesStore.js').then((m) =>
      m.usePreferencesStore.getState().apply({
        version: event.version,
        settings: event.settings,
        secrets: event.secrets,
        hosts: event.hosts,
      }),
    );
    setCallDetail(event.settings.developerLogging === true);
  });
  conn.own(
    'timers.changed',
    (event) =>
      void import('../stores/timersStore.js').then((m) =>
        m.useTimersStore.getState().apply(event.timers),
      ),
  );
  conn.own(
    'cards.changed',
    (event) =>
      void import('../stores/cardsStore.js').then((m) =>
        m.useCardsStore.getState().apply(event.cards),
      ),
  );
  conn.own(
    'notifications.changed',
    () =>
      void import('../stores/notificationsStore.js').then((m) =>
        m.useNotificationsStore.getState().load(),
      ),
  );
  conn.own('memories.changed', () => window.dispatchEvent(new Event(MEMORIES_CHANGED_EVENT)));
  conn.own('chats.moved', () => announceChatsMoved());
  conn.own('tasks.state', (event) => useTasksStore.getState().apply(event));
  conn.own('meeting.state', (event) =>
    useMeetingStore.getState().apply(event.chatId, event.meeting),
  );

  conn.own('signin.requested', (event) =>
    useSignInStore.getState().add({ id: event.id, label: event.label, expiresAt: event.expiresAt }),
  );
  conn.own('signin.resolved', (event) => useSignInStore.getState().remove(event.id));

  // Where the user last was, on whichever surface.
  conn.own('view_position.updated', ({ type: _type, ...position }) =>
    useViewPositionStore.getState().applyUpdated(position, usePresenceStore.getState().surfaceId),
  );

  // A physical voice device opening or closing a session.
  conn.own('device.session', (event) =>
    useVoiceStore.getState().setDeviceSession(event.deviceId, event.name, event.active),
  );
  conn.own('notify', (event) => {
    if (event.channel === 'desktop') void showServerNotify(event);
  });
}
