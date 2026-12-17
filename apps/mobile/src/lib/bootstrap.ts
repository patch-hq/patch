// App-wide bootstrap: opens the WS, registers push, sets up CallKeep. Called from the root layout AFTER
// the user has been paired (by a scanned code or a credential link, src/lib/credentialLink.ts).
//
// NO FALLBACK: if any required init step fails, we throw — caller logs to
// the UI store and the user sees a banner. We do NOT continue half-set-up.

import { AppState } from 'react-native';
import { isVoiceApp } from './appVariant';
import { sendUsageStats } from './usageStats';
import Constants from 'expo-constants';
import { loadCredential } from './credential';
import { getRoute } from '../config';
import { useNotificationsStore } from '../stores/notificationsStore';
import { getWs, resetWs } from '../api/ws';
import { resumeOutbox } from './hookGate';
import { initPush, resetPush } from './push';
import { startNotificationLevelSync } from './notificationLevelSync';
import { useUiStore } from '../stores/uiStore';
import { useChatStore } from '../stores/chatStore';
import { useFolderStore } from '../stores/folderStore';
import { api } from '../api/rest';
import { toChatListRow } from './chatListRow';
import { useVoiceStore } from '../stores/voiceStore';
import { showIncomingCall, initCallKeep } from './callkeep';
import { __resetPreferences, loadPreferences } from './preferences';
import { useSettingsStore } from '../stores/settingsStore';
import { reaimAtVoiceAddress } from '../voice/reaim';
import { errorCopy, whenReached } from '@patch/wire';

let _booted = false;
/** Unsubscribes the incoming-call bridge, so a re-pair does not stack a second one. */
let stopStatsSend: { remove(): void } | null = null;
let stopCallBridge: (() => void) | null = null;

export function expoExtra<T = unknown>(key: string): T | undefined {
  const extra = Constants.expoConfig?.extra ?? {};
  return extra[key] as T | undefined;
}

export async function bootstrap(): Promise<void> {
  if (_booted) return;
  if (!loadCredential() || getRoute() === null) {
    // The auth gate in app/index.tsx will redirect to /pair.
    return;
  }

  // Open the live WS FIRST. It carries host presence, and the server greets a
  // newly-authed surface with the current daemon.online/offline immediately
  // (ws-hub). Opening it up front — before permission priming and the
  // cold-start fetches below — means the host reads as connected effectively
  // instantly, instead of only after the user taps through the first-launch
  // permission dialogs (spec/12 § connection state). connect() is non-blocking.
  getWs().connect();
  // Patch Voice sets up less (spec/07 § Voice-only app): no outbox to resume, no push
  // token, no incoming-call service, no usage stats, notifications or folders — the
  // server refuses what it never asks for, and it never rings.
  if (isVoiceApp()) {
    await bootstrapVoiceApp();
    _booted = true;
    return;
  }
  await resumeOutbox();

  // CallKeep + push set up the native notification/incoming-call path.
  // Their failure is surfaced LOUDLY as a UI banner (no silent fallback),
  // but it must NOT abort bootstrap: the chat surface and the live WS link
  // are independent of FCM/Telecom and have to come up regardless (e.g. on
  // a device where Google-Play FCM token retrieval is unavailable). The
  // user still sees chats and can work; the banner tells them push/calls
  // are degraded. Awaiting these sequentially before the WS connect also
  // serialised a (potentially slow/failing) FCM round-trip in front of the
  // whole app — kick them off but don't gate the core surface on them.
  const sendStats = (): void =>
    void sendUsageStats().catch((e: Error) => console.error('usage stats:', e.message));
  sendStats();
  stopStatsSend?.remove();
  stopStatsSend = AppState.addEventListener('change', (s) => s === 'active' && sendStats());

  void initPush().catch((e: Error) => {
    console.error('push init:', e.message);
  });

  // Initialise CallKeep at launch so the phone-call permission is requested UP
  // FRONT with the other first-launch permissions (spec/15 § First-launch
  // permission priming). It is now SELF-MANAGED (see callkeep.ts), so setup()
  // asks for the runtime grant via the normal permission dialog and does NOT
  // route the user to the Android "Calling accounts" settings screen. Failure
  // is surfaced as a banner (no silent fallback) but must not abort bootstrap —
  // the chat surface is independent of the Telecom path.
  void initCallKeep().catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: e });
  });

  // The account preferences a quiet call needs without a round-trip — the
  // address word it gates utterances on (spec/07 § Session modes). Surfaced on
  // failure but never aborts bootstrap: a call opened before they load simply
  // carries no address word, which the host reports rather than guessing.
  void whenReached(loadPreferences).catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: e });
  });

  // Roster catch-up. This is NOT what paints the Chats tab — the store is
  // already populated from the on-device cache at construction (spec/15 §
  // Instant open (read cache)), so the list is on screen before this call is
  // even made. `hydrate` REPLACES that cached roster with the server's answer
  // and rewrites the cache, which is how a chat deleted or renamed elsewhere
  // stops being shown.
  try {
    const list = await whenReached(() => api.listChats());
    useChatStore.getState().hydrate(list.chats.map(toChatListRow));
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('loadChatsFailed'), { detail: e as Error });
  }

  // The agent-notification log behind the Chats header bell (spec/09 § bell).
  // A failure lands in the store's `error` and shows in the drawer.
  void useNotificationsStore.getState().load();
  startNotificationLevelSync();

  // Cold-start the host-owned folder list (spec/04 § Folders) so the new-chat
  // + job-editor pickers are populated before the WS delivers live
  // `folders.list` / `folders.updated`. A failure is surfaced but must not
  // abort bootstrap — the picker still works via the custom-path field and the
  // WS snapshot on connect.
  try {
    const { hosts } = await whenReached(() => api.folders());
    useFolderStore.getState().setAllFolders(hosts);
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('loadProjectsFailed'), { detail: e as Error });
  }

  // Bridge incoming calls into the native UI. The WS dispatcher writes
  // them into the voice store; we observe and trigger CallKeep.
  stopCallBridge?.();
  stopCallBridge = useVoiceStore.subscribe((state, prev) => {
    if (state.incomingCall && state.incomingCall !== prev.incomingCall) {
      try {
        showIncomingCall(state.incomingCall);
      } catch (e) {
        useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: e as Error });
      }
    }
  });

  _booted = true;
}

/** What Patch Voice needs to list chats and place a call: the account's settings, and the chat index. */
async function bootstrapVoiceApp(): Promise<void> {
  // A call is placed the way the account's `callMode` says, read from the settings store
  // (voiceCall.ts startCall), so the store is loaded here rather than by a Settings screen.
  try {
    await whenReached(async () => {
      await loadPreferences();
      await useSettingsStore.getState().load();
    });
    // The account's Voice-only app address, once its settings are in: the chats below
    // are listed from there, as is everything after.
    reaimAtVoiceAddress();
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: e as Error });
  }
  try {
    const list = await whenReached(() => api.listChats());
    useChatStore.getState().hydrate(list.chats.map(toChatListRow));
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('loadChatsFailed'), { detail: e as Error });
  }
}

export function teardown(): void {
  stopStatsSend?.remove();
  stopStatsSend = null;
  stopCallBridge?.();
  stopCallBridge = null;
  resetPush();
  resetWs();
  // The account being left must not leak into the next: an address word or a
  // voice engine the new account's own load has not (yet) replaced.
  __resetPreferences();
  // The Settings payload too: its "keep the newer version" rule would otherwise
  // hold the old account's preferences against the new account's lower version.
  useSettingsStore.getState()._reset();
  useNotificationsStore.getState()._reset();
  _booted = false;
}
