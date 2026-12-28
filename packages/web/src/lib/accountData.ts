// Whose data is on this browser (spec/12 § Whose data it is): the shared rule in `@patch/client`, with the browser's
// own device keys and the caches that live in IndexedDB. The desktop app is this page in a shell, so it is the same.

import {
  OWNER_KEY,
  clearDeviceCopies,
  clearMediaLinks,
  isOtherAccount,
  leaveAccount as leave,
  recordOwner as record,
  setOwner,
  signOutWarning,
  usePreferencesStore,
} from '@patch/client';
import { clearChatList } from './chatListCache.js';
import { accountIdOf, credentialStorageKey, loadCredential, saveCredential } from './credential.js';
import { forgetOpenedPads } from './openedPads.js';
import { clearBlobs } from './outboxBlobs.js';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import { recordingStore } from './recordingStore.js';
import { meetingClipStore } from './meetingClipStore.js';
import { heldMeetingSeconds } from './meetingAudio.js';
import { clearTranscripts } from './transcriptCache.js';

/** What this browser keeps whoever is signed in: its own key and id, its layout and shortcuts, and the settings of its microphone and speaker. Every other key is the account's. */
const DEVICE_KEYS: readonly string[] = [
  OWNER_KEY,
  'patch.devicePrivateKey.v1',
  'patch.deviceId',
  'patch.layout.v4',
  'patch.layout.sidebarMini',
  'patch.layout.sidebarWidth',
  'patch.layout.threadsPanelWidth',
  'patch.layout.toolsPanelWidth',
  'patch.shortcuts.overrides',
  'patch.browserPreview.position',
  'patch.browserPreview.width',
  'patch.dictationPopup.position',
  'patch.voice.dictateChord',
  'patch.voice.micDeviceId',
  'patch.meeting.liveness',
  'patch.meeting.record-raw',
  'patch.meetingPanelHeight',
  'patch.meetingFolded',
  'patch.notifications.off',
  'patch.readAll',
  'patch.timezone.notNow',
  'patch.clientTooOldReloadAt',
  'patch.screen.token.v1',
  'patch.inbox.mode',
  'patch.chat.runningListShowEnded',
];

/** What the server sent this browser goes: its chats, settings and pads. What the person made and has not sent stays. */
export async function dropServerCopies(): Promise<void> {
  usePreferencesStore.getState().forget();
  clearDeviceCopies();
  clearMediaLinks();
  forgetOpenedPads();
  window.localStorage.removeItem('patch.feedPos');
  await Promise.all([clearChatList(), clearTranscripts()]);
}

/** The account is left: everything of it in this browser is dropped. Resolves when the databases are cleared. */
export async function leaveAccount(): Promise<void> {
  leave(DEVICE_KEYS);
  // Recordings of the account go with it (a refused session never gets here, so it keeps them).
  await Promise.all([
    dropServerCopies(),
    clearBlobs(),
    recordingStore.clear(),
    meetingClipStore.clear(),
  ]);
}

/** The sign-out question: what leaving would lose, recordings not yet words included. */
export async function signOutQuestion(message: string): Promise<string> {
  try {
    const kept = (await recordingStore.all()).filter((m) => !m.landed).length;
    return signOutWarning(message, kept, await heldMeetingSeconds());
  } catch (e) {
    // Said, and the question still asks: an unreadable store is no reason the person cannot sign out.
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
    return `${message} The recordings on this device could not be counted.`;
  }
}

/** Store `jwt`. Unless it is the account whose data is here, that account is left first. */
export async function pairCredential(jwt: string): Promise<void> {
  const account = accountIdOf(jwt);
  if (isOtherAccount(account)) await leaveAccount();
  setOwner(account);
  saveCredential(jwt);
}

/** A browser signed in before the owner was kept: the credential it holds names the owner of what is on it. */
export function recordOwner(): void {
  record(accountIdOf(loadCredential()));
}

/**
 * Another tab or window of this browser signs out, or signs in as someone else: this one still holds the
 * first account in memory, so it starts again. A renewed credential for the same account changes nothing here.
 */
export function watchOtherTabs(reload: () => void = () => window.location.reload()): () => void {
  const account = accountIdOf(loadCredential());
  const on = (e: StorageEvent): void => {
    if (e.key === credentialStorageKey() && accountIdOf(e.newValue) !== account) reload();
  };
  window.addEventListener('storage', on);
  return () => window.removeEventListener('storage', on);
}
