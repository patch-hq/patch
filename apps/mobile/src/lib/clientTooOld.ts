// What the app does when the server refuses its hello as too old
// (CLOSE_CLIENT_TOO_OLD). The JS bundle is behind: fetch the OTA and restart into
// it. If there is no OTA for this native runtime, or the restart already
// happened and the refusal came back, the native app is too old: the install
// banner shows "Update needed" and one tap installs the published APK.

import * as Updates from 'expo-updates';
import { store } from './credential';
import { noteIntentionalRestart } from './exitLog';
import { runUpdateCheck } from './updateCheck';
import { refreshPublishedApk } from './publishedApk';
import { usePresenceStore } from '../stores/presenceStore';

const KEY = 'patch.clientTooOldReloadAt';
/** A second refusal inside this window of a restart means the OTA did not fix it. */
const RELOAD_GUARD_MS = 10 * 60_000;

export async function updateTooOldClient(now: number = Date.now()): Promise<void> {
  const last = store().getNumber(KEY) ?? 0;
  if (last > 0 && now - last < RELOAD_GUARD_MS) {
    await needInstall();
    return;
  }
  const result = await runUpdateCheck();
  if (result.status !== 'downloaded') {
    await needInstall();
    return;
  }
  store().set(KEY, now);
  noteIntentionalRestart('restarted to apply an update the server required');
  await Updates.reloadAsync();
}

async function needInstall(): Promise<void> {
  usePresenceStore.getState().setUpdateNeeded('apk');
  await refreshPublishedApk();
}
