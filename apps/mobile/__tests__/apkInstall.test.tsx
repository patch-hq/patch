// Installing a new build from inside the app (spec/11 § Mobile updates): the
// installer, the published-build store that decides whether one is needed, and
// the banner that offers it.
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { __clearAllMmkv } from './stubs/mmkv';
import * as FileSystem from './stubs/expo-file-system';
import { installApk, stageApk, useApkInstallStore } from '../src/lib/apkInstall';
import * as Notifications from './stubs/expo-notifications';
import { resolveNotificationAction } from '../src/lib/notificationLink';
import { refreshPublishedApk, usePublishedApkStore } from '../src/lib/publishedApk';
import { AppUpdateBanner } from '../src/components/AppUpdateBanner';
import { useUiStore } from '../src/stores/uiStore';
import { toastText } from './helpers/errorTitle';
import {
  fakeApkInstaller,
  forgedRelease,
  serveRelease,
  signedRelease,
} from './helpers/signedRelease';
import { thisApp } from '../src/lib/appProfile';
import type { PublishedApk } from '../src/lib/updateCheck';

vi.mock('@patch/auth/release', async () =>
  (await import('./helpers/signedRelease')).trustTestKey(),
);
vi.mock('../src/lib/buildInfo', () => ({ mobileBuildInfo: () => ({ version: '1.1.4000' }) }));

const APK = 'the real apk';
const SIGNED = signedRelease('1.2.3', { 'patch-1.2.3.apk': APK });

const NEEDS_INSTALL: PublishedApk = {
  app: thisApp(),
  version: '1.2.3',
  file: 'patch-1.2.3.apk',
  url: 'https://patch.test/api/download/patch-1.2.3.apk',
  needsInstall: true,
  release: JSON.parse(SIGNED.manifest),
};
const SIDECAR = { runtimeVersion: 'another' };
let installer: ReturnType<typeof fakeApkInstaller>;

beforeEach(() => {
  __clearAllMmkv();
  FileSystem.__resetDownloads();
  Notifications.__clearScheduledNotifications();
  installer = fakeApkInstaller();
  useApkInstallStore.setState({ state: { phase: 'idle' } });
  usePublishedApkStore.setState({ apk: null, error: null });
  useUiStore.setState({ errors: [] });
  vi.unstubAllGlobals();
});

describe('installApk', () => {
  it('downloads the APK and installs it', async () => {
    const phases: string[] = [];
    const unsub = useApkInstallStore.subscribe((s) => phases.push(s.state.phase));
    await installApk(NEEDS_INSTALL);
    unsub();
    expect(FileSystem.__downloads).toEqual([
      { url: NEEDS_INSTALL.url, fileUri: 'file:///cache/patch-1.2.3.apk.part' },
    ]);
    expect(installer.installs).toEqual(['file:///cache/patch-1.2.3.apk']);
    expect(installer.installedAs).toEqual(['dev.patchhq.app']);
    expect(phases).toEqual(['downloading', 'downloading', 'downloading', 'installing', 'idle']);
  });

  it('says why when the download fails, and installs nothing', async () => {
    FileSystem.__setDownload({ status: 404 });
    await installApk(NEEDS_INSTALL);
    expect(useApkInstallStore.getState().state).toEqual({
      phase: 'error',
      version: '1.2.3',
      message: 'the download answered HTTP 404',
    });
    expect(installer.installs).toEqual([]);
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toEqual([
      'Install failed: the download answered HTTP 404',
    ]);
  });

  it('says why when Android refuses the install', async () => {
    installer.failWith.error = new Error('INSTALL_FAILED_UPDATE_INCOMPATIBLE');
    await installApk(NEEDS_INSTALL);
    expect(useApkInstallStore.getState().state).toMatchObject({
      phase: 'error',
      message: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE',
    });
  });

  it('does not start a second install while one is under way', async () => {
    useApkInstallStore.setState({
      state: { phase: 'downloading', version: '1.2.3', fraction: 0.1 },
    });
    await installApk(NEEDS_INSTALL);
    expect(FileSystem.__downloads).toEqual([]);
  });
});

describe('stageApk (background download)', () => {
  it('downloads without opening the installer, then notifies once', async () => {
    await stageApk(NEEDS_INSTALL);
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(installer.installs).toEqual([]);
    const notes = Notifications.__getScheduledNotifications();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.content.title).toBe('Patch 1.2.3 is ready to install');
    expect(
      resolveNotificationAction(notes[0]!.content.data as Record<string, unknown>, {}).action,
    ).toEqual({ type: 'install' });
    // A later poll finds it staged and notified: nothing more happens.
    await stageApk(NEEDS_INSTALL);
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(Notifications.__getScheduledNotifications()).toHaveLength(1);
  });

  it('two concurrent calls (startup + app foregrounded) download and notify once, with no error', async () => {
    await Promise.all([stageApk(NEEDS_INSTALL), stageApk(NEEDS_INSTALL)]);
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(Notifications.__getScheduledNotifications()).toHaveLength(1);
    expect(useUiStore.getState().errors).toEqual([]);
    expect(useApkInstallStore.getState().state).toEqual({ phase: 'idle' });
  });

  it('installing afterwards reuses the staged file instead of downloading again', async () => {
    await stageApk(NEEDS_INSTALL);
    await installApk(NEEDS_INSTALL);
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(installer.installs).toHaveLength(1);
  });

  it('says why when the background download fails, and does not notify', async () => {
    FileSystem.__setDownload({ status: 500 });
    await stageApk(NEEDS_INSTALL);
    expect(useApkInstallStore.getState().state).toMatchObject({ phase: 'error' });
    expect(Notifications.__getScheduledNotifications()).toEqual([]);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});

describe('stageApk interrupted', () => {
  it('a dropped connection is quiet: no toast, back to idle, retried later', async () => {
    FileSystem.__setDownload({ error: new Error('Software caused connection abort') });
    await stageApk(NEEDS_INSTALL);
    expect(useApkInstallStore.getState().state).toEqual({ phase: 'idle' });
    expect(useUiStore.getState().errors).toEqual([]);
    FileSystem.__setDownload({ error: null });
    await stageApk(NEEDS_INSTALL);
    expect(Notifications.__getScheduledNotifications()).toHaveLength(1);
  });
});

describe('refreshPublishedApk', () => {
  it('stages a build that needs installing', async () => {
    serveRelease(SIDECAR, SIGNED);
    await refreshPublishedApk();
    await flush();
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(Notifications.__getScheduledNotifications()).toHaveLength(1);
  });

  it('reads what the server publishes', async () => {
    serveRelease(SIDECAR, SIGNED);
    await refreshPublishedApk();
    expect(usePublishedApkStore.getState().apk).toMatchObject({
      version: '1.2.3',
      needsInstall: true,
    });
  });

  it('keeps the failure rather than reporting nothing to install', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 502 })),
    );
    await refreshPublishedApk();
    expect(usePublishedApkStore.getState().error).toBe('android-latest.json returned HTTP 502');
  });

  describe('on a route through the relay', () => {
    async function read(extra: Record<string, string>): Promise<void> {
      serveRelease(
        { ...SIDECAR, ...extra },
        signedRelease('1.1.4100', { 'patch-1.1.4100.apk': APK }),
      );
      const { setRoute } = await import('../src/config');
      setRoute({ kind: 'relay', relay: { url: 'wss://relay.test', channel: 'c', serverKey: 'k' } });
      await refreshPublishedApk();
    }

    it('downloads the APK from the release the server names', async () => {
      await read({ releaseTag: 'dev-1.1.4100' });
      expect(usePublishedApkStore.getState().apk?.url).toBe(
        'https://github.com/patch-hq/patch/releases/download/dev-1.1.4100/patch-1.1.4100.apk',
      );
    });

    it.each([{}, { releaseTag: '../../evil/repo' }])('offers nothing for %o', async (extra) => {
      await read(extra);
      expect(usePublishedApkStore.getState().apk).toBeNull();
      expect(usePublishedApkStore.getState().error).not.toBeNull();
    });
  });
});

describe('an APK the signed release does not vouch for', () => {
  it('is deleted, not staged or announced, when its bytes are not the signed ones', async () => {
    serveRelease(SIDECAR, SIGNED);
    installer.served.bytes = 'an app of the attacker’s choosing';
    await refreshPublishedApk();
    expect(Notifications.__getScheduledNotifications()).toEqual([]);
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toEqual([
      expect.stringMatching(/does not match release 1\.2\.3/),
    ]);
    expect((await FileSystem.getInfoAsync('file:///cache/patch-1.2.3.apk')).exists).toBe(false);
  });

  it('is not installed from the cache either', async () => {
    await stageApk(NEEDS_INSTALL);
    installer.served.bytes = 'swapped after staging';
    await installApk(NEEDS_INSTALL);
    expect(installer.installs).toEqual([]);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });

  it.each([
    ['unsigned', null, /no signed Patch release/],
    [
      'signed by another key',
      forgedRelease('1.2.3', { 'patch-1.2.3.apk': APK }),
      /not signed by the Patch release key/,
    ],
  ])('is never offered or downloaded when the release is %s', async (_, release, why) => {
    serveRelease(SIDECAR, release);
    await refreshPublishedApk();
    expect(usePublishedApkStore.getState()).toMatchObject({
      apk: null,
      error: expect.stringMatching(why),
    });
    expect(FileSystem.__downloads).toEqual([]);
  });

  it('is not downloaded when it is a genuine but older release, whatever the server says', async () => {
    serveRelease(
      { ...SIDECAR, version: '9.9.9', builtAt: '2099-01-01T00:00:00.000Z' },
      signedRelease('1.1.3999', { 'patch-1.1.3999.apk': APK }),
    );
    await refreshPublishedApk();
    expect(usePublishedApkStore.getState().apk).toMatchObject({ needsInstall: false });
    expect(FileSystem.__downloads).toEqual([]);
  });
});

describe('AppUpdateBanner', () => {
  it('is absent unless a build needs installing', async () => {
    usePublishedApkStore.setState({ apk: { ...NEEDS_INSTALL, needsInstall: false } });
    const r = renderRN(<AppUpdateBanner />);
    await flush();
    expect(queryHost(r.root, byTestId('app-update-banner'))).toBeNull();
  });

  it('offers the install, and taps through to it', async () => {
    usePublishedApkStore.setState({ apk: NEEDS_INSTALL });
    const r = renderRN(<AppUpdateBanner />);
    await flush();
    const banner = findHost(r.root, byTestId('app-update-banner'));
    expect(textOf(banner)).toBe('Install Patch 1.2.3');
    await actAsync(async () => {
      banner.props.onPress();
      await flush();
    });
    expect(installer.installs).toHaveLength(1);
  });

  it('shows the download’s progress', async () => {
    usePublishedApkStore.setState({ apk: NEEDS_INSTALL });
    useApkInstallStore.setState({
      state: { phase: 'downloading', version: '1.2.3', fraction: 0.42 },
    });
    const r = renderRN(<AppUpdateBanner />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('app-update-banner')))).toBe(
      'Downloading Patch 1.2.3 · 42%',
    );
  });
});
