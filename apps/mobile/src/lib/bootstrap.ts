// App-wide bootstrap: opens the WS, registers push, starts the native ring for agent calls. Called from the root layout AFTER
// the user has been paired (src/lib/pairing.ts).
//
// NO FALLBACK: if any required init step fails, we throw — caller logs to
// the UI store and the user sees a banner. We do NOT continue half-set-up.

import { AppState } from 'react-native';
import { isVoiceApp } from './appVariant';
import { sendUsageStats } from './usageStats';
import Constants from 'expo-constants';
import { loadCredential } from './credential';
import { getRoute } from '../config';
import { getWs, resetWs } from '../api/ws';
import { recordOwner } from './accountData';
import { resumeOutbox } from './hookGate';
import { resumeRecordings } from './dictationSession';
import { initPush, resetPush } from './push';
import { startNotificationLevelSync } from './notificationLevelSync';
import { useUiStore } from '../stores/uiStore';
import { projectsCopy, restoreHostsFromCopy, useNotificationsStore } from '@patch/client';
import { useFolderStore } from '../stores/folderStore';
import { refreshRoster } from './rosterRefresh';
import '../stores/pendingRows';
import './refreshOnDelivery';
import { startIncomingRing, stopIncomingRing } from './incomingRing';
import { loadPreferences } from './preferences';
import { reaimAtVoiceAddress } from '../voice/reaim';
import { errorCopy } from '@patch/wire';

let _booted = false;
let _linked = false;
let stopStatsSend: { remove(): void } | null = null;
let stopProjects: (() => void) | null = null;

export function expoExtra<T = unknown>(key: string): T | undefined {
  const extra = Constants.expoConfig?.extra ?? {};
  return extra[key] as T | undefined;
}

/**
 * Open this phone's connection to its server, whether the app is on screen or a ring's push
 * woke it in the background (ringWake.ts). True when this call is what opened it.
 */
export function openLink(): boolean {
  if (_linked || !loadCredential() || getRoute() === null) return false;
  recordOwner();
  restoreHostsFromCopy();
  getWs().connect();
  _linked = true;
  return true;
}

export async function bootstrap(): Promise<void> {
  if (_booted) return;

  // Open the live WS FIRST. It carries host presence, and the server greets a
  // newly-authed surface with the current daemon.online/offline immediately
  // (ws-hub). Opening it up front — before permission priming and the
  // cold-start fetches below — means the host reads as connected effectively
  // instantly, instead of only after the user taps through the first-launch
  // permission dialogs (spec/12 § connection state). connect() is non-blocking.
  openLink();
  // Not paired: the auth gate in app/index.tsx redirects to /pair.
  if (!_linked) return;
  // Patch Voice sets up less (spec/07 § Voice-only app): no outbox to resume, no push
  // token, no incoming-call service, no usage stats, notifications or folders — the
  // server refuses what it never asks for, and it never rings.
  if (isVoiceApp()) {
    await bootstrapVoiceApp();
    _booted = true;
    return;
  }
  await resumeOutbox();
  // A dictation the last run did not finish (the app was killed or updated) is read and landed where it was spoken.
  // Its reading waits on the network and its failure is said; neither holds the rest of the launch.
  resumeRecordings().catch((e: Error) =>
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e }),
  );

  // Push sets up the native notification path.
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

  // The account preferences a quiet call needs without a round-trip — the
  // address word it gates utterances on (spec/07 § Session modes). Surfaced on
  // failure but never aborts bootstrap: a call opened before they load simply
  // carries no address word, which the host reports rather than guessing.
  void loadPreferences().catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: e });
  });

  // Roster catch-up. This is NOT what paints the Chats tab — the store is
  // already populated from the on-device cache at construction (spec/15 §
  // Instant open (read cache)), so the list is on screen before this call is
  // even made. `hydrate` REPLACES that cached roster with the server's answer
  // and rewrites the cache, which is how a chat deleted or renamed elsewhere
  // stops being shown.
  void refreshRoster();

  // The agent-notification log behind the Chats header bell (spec/09 § bell).
  // A failure lands in the store's `error` and shows in the drawer.
  void useNotificationsStore.getState().load();
  startNotificationLevelSync();

  // The host-owned folder list (spec/04 § Folders) the new-chat and job-editor pickers read: the device copy
  // at once, the server's answer when it comes, and the live `folders.list` after.
  const projects = projectsCopy();
  const showProjects = (): void => {
    const value = projects.use.getState().value;
    if (value) useFolderStore.getState().setAllFolders(value.hosts);
  };
  stopProjects?.();
  stopProjects = projects.use.subscribe(showProjects);
  showProjects();
  void projects.refresh();

  // An agent's call rings natively (spec/15 § Incoming call): the ring the host's records show
  // is handed to it, and its Answer and Decline come back here. Started after the chat list,
  // so the ring names the chat.
  try {
    startIncomingRing();
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: e as Error });
  }

  _booted = true;
}

/** What Patch Voice needs to list chats and place a call: the account's settings, and the chat index. */
async function bootstrapVoiceApp(): Promise<void> {
  // A call is placed the way the account's `callMode` says, read from the settings store
  // (voiceCall.ts startCall), so the store is loaded here rather than by a Settings screen.
  try {
    await loadPreferences();
    // The account's Voice-only app address, once its settings are in. It asks, so it is not waited for.
    void reaimAtVoiceAddress().then(
      (moved) => (moved ? refreshRoster() : undefined),
      (e: Error) =>
        useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: e }),
    );
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: e as Error });
  }
  void refreshRoster();
}

export function teardown(): void {
  stopStatsSend?.remove();
  stopStatsSend = null;
  stopIncomingRing();
  stopProjects?.();
  stopProjects = null;
  resetPush();
  resetWs();
  _linked = false;
  _booted = false;
}
