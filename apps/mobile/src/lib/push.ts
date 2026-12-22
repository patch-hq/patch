// Expo push registration. NO FALLBACK: an empty token rejects; we surface the
// failure rather than silently running without push. The notification
// permission is asked for at first use, not at install (spec/15).
//
// Notifications:
//   - kind: 'message' → standard system notification, tap → focus chat.
//   - kind: 'call'    → rung natively by the app's own push receiver
//                       (PatchMessagingService.kt, spec/15 § Incoming call); only one
//                       answered on its own reaches here.
//
// Suppression while foregrounded is handled server-side (heartbeat-based).
// Local UX: when the app is foregrounded, expo-notifications still routes
// the data through addNotificationReceivedListener so we can deep-link.

import * as Notifications from 'expo-notifications';
import { useActiveChatStore } from '../stores/activeChatStore';
import Constants from 'expo-constants';
import { AppState, Platform } from 'react-native';
import { isVoiceApp } from './appVariant';
import { NotifyPriority, shouldShowNotification } from '@patch/wire';
import { api, type ApiError } from '../api/rest';
import { ensurePermission } from './permissionGate';
import { notificationsOff, persistNotificationsOff } from './notificationsMaster';
import { receiveHandoverPush } from './handover';
import { answerOnItsOwn } from './incomingRing';
import { syncReadySurfaces } from './ready/readySurfaces';
import {
  awaitsRepresentation,
  initNotificationCategories,
  MESSAGES_CHANNEL,
  presentWithDynamicCategory,
  registerNotificationResponseListener,
} from './notificationResponses';

let _registered = false;
let _declined = false;
/**
 * The native device token this install last minted its Expo token from, whether or
 * not the server took it. Owned by `mintAndRegister` alone: expo-notifications emits a
 * token event whenever a native token is merely read, so the listener may only act on
 * one that differs from this. Retrying a failed registration is `initPush`'s job.
 */
let _mintedNative: string | null = null;
/** Every listener `initPush` added, so a retry or a re-pair can take them off again. */
let _subs: { remove(): void }[] = [];

function dropSubscriptions(): void {
  for (const sub of _subs) sub.remove();
  _subs = [];
}

/**
 * Forget this device's registration (the app was re-paired to another account or
 * server): the next `initPush` registers a token for the new credential, with one
 * set of listeners.
 */
export function resetPush(): void {
  dropSubscriptions();
  _registered = false;
  _declined = false;
  _mintedNative = null;
}

/** The EAS project id `eas init` writes to `app.config.ts`'s `extra.eas.projectId` — required to mint an Expo push token. */
function easProjectId(): string {
  const id = Constants.expoConfig?.extra?.['eas']?.['projectId'];
  if (typeof id !== 'string' || !id) {
    throw new Error('initPush: no EAS project id at expoConfig.extra.eas.projectId');
  }
  return id;
}

export async function initPush(): Promise<void> {
  if (_registered) return;
  // A failed attempt may have left listeners behind; start from none.
  dropSubscriptions();
  try {
    await register();
  } catch (e) {
    dropSubscriptions();
    throw e;
  }
}

/** The server has seen Expo report this token dead and will not take it (spec/09 § Delivery failure). */
function refusedAsDead(e: unknown): boolean {
  const err = e as Partial<ApiError>;
  return (
    err.status === 409 && (err.body as { error?: string } | undefined)?.error === 'push_token_dead'
  );
}

async function mintAndRegister(fresh = false): Promise<void> {
  // Expo push token — the server posts to Expo's push API with this
  // (spec/09), never touching FCM directly. google-services.json stays in
  // the build only so the one-time FCM V1 credentials uploaded to the EAS
  // project can actually deliver to this app.
  const native = await Notifications.getDevicePushTokenAsync();
  _mintedNative = String(native.data);
  const tok = await Notifications.getExpoPushTokenAsync({
    projectId: easProjectId(),
    devicePushToken: native,
  });
  if (!tok.data) {
    throw new Error('initPush: empty Expo push token');
  }
  // The main app on Android rings an agent's call and a timer natively from a
  // data-only push (PatchMessagingService); Patch Voice never rings (spec/07 §
  // Voice-only app).
  const ringsNatively = Platform.OS === 'android' && !isVoiceApp();
  await api.pushRegister(tok.data, fresh, ringsNatively, ringsNatively);
}

/**
 * Mint the Expo push token and hand it to the server (spec/09). A token the
 * server has seen die rests on a dead FCM registration: delete the native token
 * and register the one minted afresh. Expo may keep the same token string, so
 * the server is told it is fresh; if it is still dead, the next receipt says so.
 */
async function registerToken(): Promise<void> {
  try {
    await mintAndRegister();
  } catch (e) {
    if (!refusedAsDead(e)) throw e;
    await Notifications.unregisterForNotificationsAsync();
    await mintAndRegister(true);
  }
}

/**
 * Explain, then ask for the notification permission, then register the push
 * token. Called when the user first starts a chat — the moment a reply they
 * may not be watching for becomes possible. Resolves false if they decline.
 */
export async function enablePushNotifications(): Promise<boolean> {
  // The master switch is off: the user asked for no notifications on this device.
  if (notificationsOff()) return false;
  if (_declined) return false;
  if (!(await ensurePermission('notifications'))) {
    _declined = true; // do not re-ask on every send this session
    return false;
  }
  await registerToken();
  return true;
}

/**
 * The master switch. Off drops this device's push token from the server so no
 * push is sent to it; on registers it again (asking for the OS permission if
 * needed). Remembered on the device. Rejects on failure so the switch can say so.
 */
export async function setNotificationsOff(off: boolean): Promise<void> {
  if (off) {
    await api.pushUnregister();
    persistNotificationsOff(true);
    void syncReadySurfaces();
    return;
  }
  persistNotificationsOff(false);
  _declined = false;
  try {
    if (!(await enablePushNotifications())) {
      throw new Error('notifications are blocked in system settings');
    }
  } catch (e) {
    persistNotificationsOff(true);
    throw e;
  } finally {
    void syncReadySurfaces();
  }
}

async function register(): Promise<void> {
  // Foreground policy: shown at its rung (the channel supplies the sound)
  // unless it is about the chat on screen and not urgent (spec/09).
  Notifications.setNotificationHandler({
    handleNotification: async (n) => {
      const data = n.request.content.data ?? {};
      const display = (show: boolean, sound = show) => ({
        shouldShowBanner: show,
        shouldShowList: show,
        shouldPlaySound: sound,
        shouldSetBadge: false,
      });
      // Silent handover pushes show nothing (spec/05); so does a push about to
      // be replaced by its re-presented copy, which would sound twice.
      if (data['kind'] === 'view_position' || awaitsRepresentation(data)) return display(false);
      if (data['kind'] === 'timer') return display(!notificationsOff(), true);
      const chatOnScreen =
        AppState.currentState === 'active' &&
        data['chatId'] === useActiveChatStore.getState().activeChatId;
      return display(
        !notificationsOff() &&
          shouldShowNotification(NotifyPriority.safeParse(data['priority']).data, chatOnScreen),
      );
    },
  });

  // Android fixes a channel's sound when it is first created, so a new sound
  // needs a new channel id: each sounding channel carries a suffix, and the
  // channels it replaced are deleted here. The sounds are raw resources bundled
  // by the expo-notifications plugin (app.config.ts `sounds`), rendered from the
  // same module the web and desktop apps play (spec/09 § Notification sounds).
  for (const old of ['patch_urgent', 'patch_urgent_alert', 'patch_question', 'patch_messages']) {
    await Notifications.deleteNotificationChannelAsync(old);
  }
  // Channel for an ordinary push.
  await Notifications.setNotificationChannelAsync(MESSAGES_CHANNEL, {
    name: 'Messages',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'patch_normal.wav',
  });
  // Channel for anything sent at priority='silent' — it should be waiting when
  // he next picks the phone up, and never before.
  await Notifications.setNotificationChannelAsync('patch_quiet', {
    name: 'Quiet',
    importance: Notifications.AndroidImportance.LOW,
    sound: null,
    vibrationPattern: null,
    enableVibrate: false,
  });
  // Channel for anything sent at priority='urgent' — an ordinary notification
  // with a more urgent sound (spec/09 § Reaching the user).
  await Notifications.setNotificationChannelAsync('patch_urgent_v2', {
    name: 'Urgent',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'patch_urgent.wav',
  });
  // Channel for a chat asking the user a question (`patch_ask_human`) — a
  // distinct sound so a blocked agent is told apart from news without looking.
  await Notifications.setNotificationChannelAsync('patch_question_v2', {
    name: 'Questions',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'patch_question.wav',
  });
  // Channel for a timer or alarm going off (spec/16 § Timers and alarms): its
  // file rings for about ten seconds, and stopping the timer anywhere takes the
  // notification, and so its sound, down.
  await Notifications.setNotificationChannelAsync('patch_timer', {
    name: 'Timers',
    importance: Notifications.AndroidImportance.MAX,
    sound: 'patch_timer.wav',
  });
  // Channel for Manager calls — high importance + heads-up.
  await Notifications.setNotificationChannelAsync('patch_call', {
    name: 'Manager calls',
    importance: Notifications.AndroidImportance.MAX,
    sound: 'default',
    vibrationPattern: [0, 500, 250, 500],
  });

  // spec/09 § Notification actions — Reply + Approve/Deny are pre-registered
  // once here so they're ready even for a notification shown while this
  // app's JS has only just woken up to a backgrounded push.
  await initNotificationCategories();
  _subs.push(registerNotificationResponseListener());

  // Permission is NOT requested here: it is asked for, with an explanation,
  // when the user first starts a chat (`enablePushNotifications`). Already
  // granted (a previous run, or granted in system settings) registers now.
  if (!notificationsOff() && (await Notifications.getPermissionsAsync()).granted) {
    await registerToken();
  }

  _subs.push(
    Notifications.addNotificationReceivedListener((n) => {
      const data = n.request.content.data ?? {};
      // spec/05 § Handover — the silent position push, received with the app open.
      if (data['kind'] === 'view_position') {
        receiveHandoverPush(data);
        return;
      }
      // spec/09 § Notification actions — a question's own option text or
      // patch_notify's quickReplies can't be pre-registered (the labels aren't
      // known ahead of time). The OS has already drawn this push against the
      // dynamic category as it stood, so rebuild the category and replace the
      // notification with a copy drawn against the right buttons. A failure is
      // shown, not swallowed: the notification would otherwise be button-less.
      presentWithDynamicCategory(n).catch((e: Error) => {
        console.error('notification buttons:', e.message);
      });
      // A call answered on its own (spec/07 § Agent-initiated voice) is the one call push that
      // reaches here: every other rings natively (PatchMessagingService.kt).
      if (data['kind'] === 'call' && data['autoAnswer'] === 'true') {
        const callId = String(data['callId'] ?? '');
        const chatId = String(data['chatId'] ?? '');
        const reason = n.request.content.body ?? '';
        if (callId && chatId) {
          answerOnItsOwn({ callId, chatId, message: reason === '' ? undefined : reason });
        }
      }
    }),
  );

  // Re-register on token rotation (spec/11 item 11). `addPushTokenListener`
  // fires with the underlying NATIVE device token, not the Expo one — Expo
  // push tokens are derived from it, so a rotation there invalidates the
  // Expo token too and it must be re-minted, not forwarded as-is. NO
  // FALLBACK: if re-register throws, we surface it via the listener's caller
  // (handler is best-effort but errors are propagated for the next call).
  _subs.push(
    Notifications.addPushTokenListener((native) => {
      // Off on this device: the token stays unregistered.
      if (notificationsOff()) return;
      // Reading the native token emits this event too, including from registerToken
      // itself; only a token other than the one minted from is a rotation.
      if (String(native.data) === _mintedNative) return;
      // Runs from a native callback with nobody awaiting it: a failure has to be
      // shown here or it is an unhandled rejection with the old token still registered.
      registerToken().catch((e: Error) => {
        console.error('push token refresh:', e.message);
      });
    }),
  );

  _registered = true;
}
