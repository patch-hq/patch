// Install a new APK from inside the app (spec/11 § Mobile updates).
//
// A release whose native code changed cannot arrive over the air, so the phone
// has to install it. The app downloads it, holds the file to the signed release
// and has Android install it as the app it was published as and no other
// (plugins/native/PatchApkInstallerModule.kt). Android asks the user to confirm.
// The phone app installs Patch Voice the same way.
//
// The app also downloads a new build on its own as soon as it hears of one
// (stageApk) and notifies, so Install is usually instant.
//
// NO FALLBACK: every failure lands in `error` and is pushed to the user.

import { checkReleaseFile } from '@patch/auth/release';
import * as FileSystem from 'expo-file-system/legacy';
import * as Notifications from 'expo-notifications';
import { createDeviceStore } from '@patch/client';
import { appName } from './appVariant';
import { store } from './credential';
import { noteInstallAborted, noteInstallStarting } from './exitLog';
import { requireNative } from './nativeModule';
import type { PublishedApk } from './updateCheck';
import { useUiStore } from '../stores/uiStore';
import { errorCopy } from '@patch/wire';

interface ApkInstaller {
  /** The file's sha256, in hex. */
  sha256(uri: string): Promise<string>;
  /** Installs the file as the app `id`. Resolves if the user declines. */
  install(uri: string, id: string): Promise<void>;
}
const installer = (): ApkInstaller => requireNative<ApkInstaller>('PatchApkInstaller');

type ApkInstallState =
  | { phase: 'idle' }
  | { phase: 'downloading'; version: string; fraction: number | null }
  | { phase: 'installing'; version: string }
  | { phase: 'error'; version: string; message: string };

export const useApkInstallStore = createDeviceStore<{ state: ApkInstallState }>(
  "the state of this device's own app update",
  () => ({
    state: { phase: 'idle' },
  }),
);

const set = (state: ApkInstallState): void => useApkInstallStore.setState({ state });

/** The link dropped while the file was coming down: transient, not a failure. */
class DownloadInterrupted extends Error {}

const NOTIFIED_KEY = 'patch.apk.notifiedVersion';

/** Download the APK into the cache, or return it if a finished copy is already
 *  there. Written as `.part` and renamed, so a half-file is never taken for it. */
async function downloadApk({ url, file, version }: PublishedApk): Promise<string> {
  const dir = FileSystem.cacheDirectory;
  if (!dir) throw new Error('no cache directory to download into');
  const target = `${dir}${file}`;
  // Claim the phase before the first await: the in-progress guards in
  // installApk/stageApk read it, so a second caller arriving while we check the
  // cache must already see 'downloading' or it would write the same .part file.
  set({ phase: 'downloading', version, fraction: null });
  if ((await FileSystem.getInfoAsync(target)).exists) return target;
  const part = `${target}.part`;
  const download = FileSystem.createDownloadResumable(url, part, {}, (p) => {
    const fraction =
      p.totalBytesExpectedToWrite > 0 ? p.totalBytesWritten / p.totalBytesExpectedToWrite : null;
    set({ phase: 'downloading', version, fraction });
  });
  let result;
  try {
    result = await download.downloadAsync();
  } catch (err) {
    // The connection dropped mid-download (the OS reports a raw socket error).
    throw new DownloadInterrupted((err as Error).message);
  }
  if (!result) throw new Error('the download was cancelled');
  if (result.status !== 200) throw new Error(`the download answered HTTP ${result.status}`);
  await FileSystem.moveAsync({ from: part, to: target });
  return target;
}

/** The downloaded APK, new or already in the cache, once its bytes are the signed ones. */
async function signedApk(apk: PublishedApk): Promise<string> {
  const uri = await downloadApk(apk);
  try {
    checkReleaseFile(apk.release, apk.file, await installer().sha256(uri));
  } catch (err) {
    await FileSystem.deleteAsync(uri, { idempotent: true });
    throw err;
  }
  return uri;
}

/** Download the published build and have Android install it.
 *  A copy staged in the background (stageApk) is installed without downloading. */
export async function installApk(apk: PublishedApk): Promise<void> {
  const { version } = apk;
  const now = useApkInstallStore.getState().state;
  if (now.phase === 'downloading' || now.phase === 'installing') return;
  try {
    const uri = await signedApk(apk);
    set({ phase: 'installing', version });
    // A completed install of this app replaces it, so reaching the next line then
    // means the user declined it and the offer stays open.
    noteInstallStarting();
    await installer().install(uri, apk.app.id);
    noteInstallAborted();
    set({ phase: 'idle' });
  } catch (err) {
    noteInstallAborted();
    const message = (err as Error).message;
    if (err instanceof DownloadInterrupted) {
      console.warn(`[apk] download interrupted, will retry: ${message}`);
      set({ phase: 'idle' });
      return;
    }
    set({ phase: 'error', version, message });
    useUiStore.getState().pushError(errorCopy.failed('install'), { detail: message });
  }
}

/**
 * Download a published build ahead of time and tell the user it is ready.
 * Called when the app learns of a build that needs installing; nothing is
 * opened. Notifies once per version — tapping the notification opens the
 * Updates page, where the staged file installs (notificationLink `app-update`).
 */
export async function stageApk(apk: PublishedApk): Promise<void> {
  const { version } = apk;
  const now = useApkInstallStore.getState().state;
  if (now.phase === 'downloading' || now.phase === 'installing') return;
  if (store().getString(NOTIFIED_KEY) === version) return;
  try {
    await signedApk(apk);
    set({ phase: 'idle' });
    await Notifications.scheduleNotificationAsync({
      identifier: `app-update-${version}`,
      content: {
        title: `${appName()} ${version} is ready to install`,
        body: 'Tap to install',
        data: { kind: 'app-update' },
      },
      trigger: null,
    });
    store().set(NOTIFIED_KEY, version);
  } catch (err) {
    const message = (err as Error).message;
    if (err instanceof DownloadInterrupted) {
      // Background download, nobody asked for it: no toast. Back to idle so the
      // next poll, foreground or reconnect starts it again (the .part file is
      // overwritten, never mistaken for a finished copy).
      console.warn(`[apk] background download interrupted, will retry: ${message}`);
      set({ phase: 'idle' });
      return;
    }
    set({ phase: 'error', version, message });
    useUiStore.getState().pushError(errorCopy.failed('download'), { detail: message });
  }
}
