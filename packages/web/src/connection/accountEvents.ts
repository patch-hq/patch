// Owns the account-level lists and settings the server sends whole and re-sends on change.

import {
  registerAccountStateEvents,
  usePreferencesStore,
  useSignInStore,
  type Connection,
} from '@patch/client';
import { announceChatsMoved } from '../lib/chatsMoved.js';
import { setCallDetail } from '../lib/callLog.js';
import { showServerNotify } from '../lib/serverNotify.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';

/** The account's memories changed: a Memories page on screen reloads. */
export const MEMORIES_CHANGED_EVENT = 'patch:memories-changed';

usePreferencesStore.subscribe((s) => {
  if (s.preferences) setCallDetail(s.preferences.developerLogging === true);
});

export function registerAccountEvents(conn: Connection): void {
  registerAccountStateEvents(conn);
  conn.own('memories.changed', () => window.dispatchEvent(new Event(MEMORIES_CHANGED_EVENT)));
  conn.own('chats.moved', () => announceChatsMoved());
  conn.own('meeting.state', (event) =>
    useMeetingStore.getState().apply(event.chatId, event.meeting),
  );

  conn.own('signin.requested', (event) =>
    useSignInStore.getState().add({ id: event.id, label: event.label, expiresAt: event.expiresAt }),
  );
  conn.own('signin.resolved', (event) =>
    useSignInStore.getState().resolved(event.id, event.outcome),
  );

  // A physical voice device opening or closing a session.
  conn.own('device.session', (event) =>
    useVoiceStore.getState().setDeviceSession(event.deviceId, event.name, event.active),
  );
  conn.own('notify', (event) => {
    if (event.channel === 'desktop') void showServerNotify(event);
  });
}
