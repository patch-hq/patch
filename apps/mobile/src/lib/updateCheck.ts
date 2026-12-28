// Manual OTA update check + "last checked" persistence for the Settings →
// Version panel (spec/11 § Mobile OTA). The project rule is that every app shows
// its current version, the running build, the last check date, and offers a
// manual check — the mobile app reported its build to the server but never
// surfaced any of it to the user.
//
// Persistence is MMKV (the same store credential/lastUsedSkill use) so the last
// check time survives relaunches. Both the automatic check (otaUpdates.ts) and
// the manual button record through here, so "Last checked" reflects either.
//
// Neither path reloads. This module never did; otaUpdates.ts no longer does
// either (spec/11 § Mobile OTA "NO automatic reload"). The single reload in the
// app is the "Restart to update" button in Settings → Version.

import {
  compareVersions,
  RELEASE_MANIFEST,
  RELEASE_SIGNATURE,
  verifyRelease,
  type ReleaseManifest,
} from '@patch/auth/release';
import * as Updates from 'expo-updates';
import { noAnswer } from '@patch/client';
import { RELEASE_REPO } from '@patch/wire';
import { apiUrl, getRoute } from '../config';
import { apkSidecar, apkStem } from './appVariant';
import { mobileBuildInfo } from './buildInfo';
import { store } from './credential';
import { updateSource, updateSourceProblem } from './updateSource';

const LAST_CHECKED_KEY = 'patch.ota.lastCheckedAt';

/** ISO instant of the most recent update check (manual or on-launch), or null. */
export function getLastCheckedAt(): string | null {
  const v = store().getString(LAST_CHECKED_KEY);
  return v !== undefined && v !== '' ? v : null;
}

/** Stamp "now" as the last-checked instant. MMKV writes are synchronous, so the
 *  on-launch checker's stamp is durable the moment it is written. */
export function recordUpdateCheck(nowIso: string): void {
  store().set(LAST_CHECKED_KEY, nowIso);
}

/** The APK the server publishes for this app, as the signed release describes it. */
export interface PublishedApk {
  version: string;
  /** Its file name in the release. */
  file: string;
  url: string;
  /**
   * Newer than this phone AND on another native runtime, so only installing it
   * will do: a newer build on this phone's own runtime arrives over the air.
   */
  needsInstall: boolean;
  /** Verified on this phone; what the downloaded file is held to. */
  release: ReleaseManifest;
}

/** This app's APK on the project's own release: of what the server says, only the tag is used. */
function releaseApkUrl(tag: string | undefined, file: string): string {
  if (tag === undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) {
    throw new Error('This server names no release to download a new build from');
  }
  return `https://github.com/${RELEASE_REPO}/releases/download/${tag}/${file}`;
}

/** A file the paired server publishes, or null when it has none. */
async function fetchPublished(
  folder: 'download' | 'desktop',
  name: string,
): Promise<Response | null> {
  const res = await fetch(apiUrl(`/api/${folder}/${name}`)).catch((e: unknown) => {
    throw noAnswer(e as Error);
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${name} returned HTTP ${res.status}`);
  return res;
}

/**
 * What APK the server publishes, and whether this phone needs it. An over-the-air
 * update only reaches a phone on its own runtime, so nothing else can tell the
 * phone that a native change has shipped.
 *
 * The version, and so which file it is and whether it is newer, comes from the
 * signed release alone (spec/11 § Release verification). Null when the server
 * publishes no APK; any other failure throws.
 */
export async function fetchPublishedApk(): Promise<PublishedApk | null> {
  const described = await fetchPublished('download', apkSidecar().sidecar);
  if (!described) return null;
  const sidecar = (await described.json()) as { runtimeVersion: string; releaseTag?: string };
  const manifest = await fetchPublished('desktop', RELEASE_MANIFEST);
  const signature = await fetchPublished('desktop', RELEASE_SIGNATURE);
  if (!manifest || !signature) {
    throw new Error('This server has no signed release, so its app update cannot be verified');
  }
  const release = verifyRelease(
    new Uint8Array(await manifest.arrayBuffer()),
    await signature.text(),
  );
  const file = `${apkStem()}-${release.version}.apk`;
  // An unstamped development build has no version to compare, and is offered nothing.
  const newer = (compareVersions(release.version, mobileBuildInfo().version) ?? 0) > 0;
  return {
    version: release.version,
    file,
    // Native code downloads it and has no relay connection.
    url:
      getRoute()?.kind === 'relay'
        ? releaseApkUrl(sidecar.releaseTag, file)
        : apiUrl(`/api/download/${file}`),
    needsInstall: newer && sidecar.runtimeVersion !== Updates.runtimeVersion,
    release,
  };
}

let updateQueue: Promise<unknown> = Promise.resolve();

/**
 * Run an expo-updates check/fetch only after any earlier one has finished.
 * The native downloader throws an uncaught IllegalStateException("closed") on
 * its OkHttp thread when downloads overlap (launch, 30-minute, foreground and
 * manual checks all land here), and that kills the app: JS cannot catch it.
 */
export function serialiseUpdateWork<T>(work: () => Promise<T>): Promise<T> {
  const run = updateQueue.then(work, work);
  updateQueue = run.catch(() => undefined);
  return run;
}

export type UpdateCheckResult =
  | { status: 'disabled' } // dev / Expo Go — updates are off
  | { status: 'current' } // checked, nothing newer on the channel
  | { status: 'downloaded' } // fetched a new bundle, ready to reload
  | { status: 'error'; message: string };

/**
 * Check the channel for an OTA update and, if one exists, fetch it — but do NOT
 * reload; the caller decides when (a manual check prompts "restart now?"). The
 * check time is recorded regardless of outcome. NO hidden fallback: a failure
 * returns an explicit error the panel shows rather than a silent "up to date".
 */
export async function runUpdateCheck(): Promise<UpdateCheckResult> {
  if (__DEV__ || !Updates.isEnabled) return { status: 'disabled' };
  // Only a launch already pointed at the paired server may check: any other
  // would ask the build-time address, which nothing serves (updateSource.ts).
  const problem = updateSourceProblem(updateSource());
  if (problem !== null) {
    recordUpdateCheck(new Date().toISOString());
    return { status: 'error', message: problem };
  }
  try {
    return await serialiseUpdateWork(async (): Promise<UpdateCheckResult> => {
      const res = await Updates.checkForUpdateAsync();
      recordUpdateCheck(new Date().toISOString());
      if (!res.isAvailable) return { status: 'current' };
      await Updates.fetchUpdateAsync();
      return { status: 'downloaded' };
    });
  } catch (err) {
    recordUpdateCheck(new Date().toISOString());
    return { status: 'error', message: (err as Error).message };
  }
}
