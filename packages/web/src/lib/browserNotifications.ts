// Browser surface half of the `desktop` notify channel (spec/09 § `### desktop`).
// The Electron shell raises a native toast over its preload bridge; a plain
// browser tab has no bridge, so it raises a web Notification instead. The
// browser only allows that after the user grants permission from a click, so
// the grant lives in Settings → Notifications and a denied or ungranted state
// is reported there, not papered over here.

import { hostSettingsRef } from './hostPath.js';
import { openChatCard, openRef } from './open.js';
import { playNotificationSound, type NotificationSoundName } from './notificationSoundSynth.js';

export type BrowserNotificationState = 'unsupported' | 'default' | 'granted' | 'denied';

export interface BrowserNotifyPayload {
  body: string;
  chatId: string;
  cardId?: string;
  hostId?: string;
  kind?: string;
  priority?: 'silent' | 'normal' | 'urgent';
}

/** Notification kinds whose `chatId` is a real chat a click can open. */
const CHAT_KINDS: ReadonlySet<string | undefined> = new Set([undefined, 'message', 'call', 'ask']);

export function browserNotificationState(): BrowserNotificationState {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

export async function requestBrowserNotifications(): Promise<BrowserNotificationState> {
  if (typeof Notification === 'undefined') return 'unsupported';
  return await Notification.requestPermission();
}

/**
 * Where a click lands, the same places the desktop app's toast goes
 * (`desktop/src/notificationTarget.ts`): the batch view, the settings page the
 * notification is about, or its chat.
 */
function openTarget(payload: BrowserNotifyPayload): void {
  // Lazy: a static import would load the batch store (and the REST client) with
  // every module that raises a notification.
  if (payload.kind === 'batch') void import('./batchNotifier.js').then((m) => m.showBatch());
  else if (payload.kind === 'sign-in') openRef({ kind: 'settings', page: 'providers' });
  else if (payload.kind === 'host-health') openRef(hostSettingsRef(payload.hostId));
  else if (CHAT_KINDS.has(payload.kind) && payload.chatId) {
    openChatCard(payload.chatId, payload.cardId);
  }
}

/**
 * Raise a web Notification. Throws when permission has not been granted so the
 * caller surfaces it — a notification that silently never appears is the bug
 * this exists to fix.
 */
export function showBrowserNotification(payload: BrowserNotifyPayload): void {
  const state = browserNotificationState();
  if (state !== 'granted') {
    throw new Error(`browser notifications are ${state}; allow them in Settings → Notifications`);
  }
  const n = new Notification('Patch', {
    body: payload.body,
    tag: payload.chatId,
    // The browser's own sound is the system's, the same for every rung: Patch plays its own instead.
    silent: true,
  });
  const sound = soundFor(payload);
  if (sound) {
    playNotificationSound(sound).catch((e: unknown) =>
      console.error(`notification sound: ${(e as Error).message}`),
    );
  }
  n.onclick = (): void => {
    window.focus();
    openTarget(payload);
    n.close();
  };
}

/** The sound a notification is shown with (spec/09 § Notification sounds); none for a silent one. */
export function soundFor(payload: BrowserNotifyPayload): NotificationSoundName | undefined {
  if (payload.priority === 'silent') return undefined;
  if (payload.priority === 'urgent') return 'urgent';
  if (payload.kind === 'ask') return 'question';
  return 'normal';
}
