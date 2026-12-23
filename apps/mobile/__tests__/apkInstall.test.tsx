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
import * as IntentLauncher from './stubs/expo-intent-launcher';
import { installApk, stageApk, useApkInstallStore } from '../src/lib/apkInstall';
import * as Notifications from './stubs/expo-notifications';
import { resolveNotificationAction } from '../src/lib/notificationLink';
import { refreshPublishedApk, usePublishedApkStore } from '../src/lib/publishedApk';
import { AppUpdateBanner } from '../src/components/AppUpdateBanner';
import { useUiStore } from '../src/stores/uiStore';
import { toastText } from './helpers/errorTitle';

const NEEDS_INSTALL = {
  version: '1.2.3',
  gitSha: 'abc1234',
  builtAt: '2099-01-01T00:00:00.000Z',
  url: 'https://patch.test/api/download/patch-1.2.3.apk',
  newer: true,
  runtimeVersion: '0.1.7',
  needsInstall: true,
};

beforeEach(() => {
  __clearAllMmkv();
  FileSystem.__resetDownloads();
  Notifications.__clearScheduledNotifications();
  IntentLauncher.__started.length = 0;
  IntentLauncher.__setStartError(null);
  useApkInstallStore.setState({ state: { phase: 'idle' } });
  usePublishedApkStore.setState({ apk: null, error: null });
  useUiStore.setState({ errors: [] });
  vi.unstubAllGlobals();
});

describe('installApk', () => {
  it('downloads the APK and hands it to Android’s installer, readable by it', async () => {
    const phases: string[] = [];
    const unsub = useApkInstallStore.subscribe((s) => phases.push(s.state.phase));
    await installApk(NEEDS_INSTALL.url, '1.2.3');
    unsub();
    expect(FileSystem.__downloads).toEqual([
      { url: NEEDS_INSTALL.url, fileUri: 'file:///cache/patch-1.2.3.apk.part' },
    ]);
    expect(IntentLauncher.__started).toEqual([
      {
        action: 'android.intent.action.VIEW',
        params: {
          data: 'content://patch.files/cache/patch-1.2.3.apk',
          flags: 1,
          type: 'application/vnd.android.package-archive',
        },
      },
    ]);
    expect(phases).toEqual(['downloading', 'downloading', 'downloading', 'installing', 'idle']);
  });

  it('says why when the download fails, and installs nothing', async () => {
    FileSystem.__setDownload({ status: 404 });
    await installApk(NEEDS_INSTALL.url, '1.2.3');
    expect(useApkInstallStore.getState().state).toEqual({
      phase: 'error',
      version: '1.2.3',
      message: 'the download answered HTTP 404',
    });
    expect(IntentLauncher.__started).toEqual([]);
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toEqual([
      'Install failed: the download answered HTTP 404',
    ]);
  });

  it('says why when the installer cannot be opened', async () => {
    IntentLauncher.__setStartError(new Error('No Activity found to handle Intent'));
    await installApk(NEEDS_INSTALL.url, '1.2.3');
    expect(useApkInstallStore.getState().state).toMatchObject({
      phase: 'error',
      message: 'No Activity found to handle Intent',
    });
  });

  it('does not start a second install while one is under way', async () => {
    useApkInstallStore.setState({
      state: { phase: 'downloading', version: '1.2.3', fraction: 0.1 },
    });
    await installApk(NEEDS_INSTALL.url, '1.2.3');
    expect(FileSystem.__downloads).toEqual([]);
  });
});

describe('stageApk (background download)', () => {
  it('downloads without opening the installer, then notifies once', async () => {
    await stageApk(NEEDS_INSTALL.url, '1.2.3');
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(IntentLauncher.__started).toEqual([]);
    const notes = Notifications.__getScheduledNotifications();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.content.title).toBe('Patch 1.2.3 is ready to install');
    expect(
      resolveNotificationAction(notes[0]!.content.data as Record<string, unknown>, {}).action,
    ).toEqual({ type: 'install' });
    // A later poll finds it staged and notified: nothing more happens.
    await stageApk(NEEDS_INSTALL.url, '1.2.3');
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(Notifications.__getScheduledNotifications()).toHaveLength(1);
  });

  it('two concurrent calls (startup + app foregrounded) download and notify once, with no error', async () => {
    await Promise.all([stageApk(NEEDS_INSTALL.url, '1.2.3'), stageApk(NEEDS_INSTALL.url, '1.2.3')]);
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(Notifications.__getScheduledNotifications()).toHaveLength(1);
    expect(useUiStore.getState().errors).toEqual([]);
    expect(useApkInstallStore.getState().state).toEqual({ phase: 'idle' });
  });

  it('installing afterwards reuses the staged file instead of downloading again', async () => {
    await stageApk(NEEDS_INSTALL.url, '1.2.3');
    await installApk(NEEDS_INSTALL.url, '1.2.3');
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(IntentLauncher.__started).toHaveLength(1);
  });

  it('says why when the background download fails, and does not notify', async () => {
    FileSystem.__setDownload({ status: 500 });
    await stageApk(NEEDS_INSTALL.url, '1.2.3');
    expect(useApkInstallStore.getState().state).toMatchObject({ phase: 'error' });
    expect(Notifications.__getScheduledNotifications()).toEqual([]);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});

describe('stageApk interrupted', () => {
  it('a dropped connection is quiet: no toast, back to idle, retried later', async () => {
    FileSystem.__setDownload({ error: new Error('Software caused connection abort') });
    await stageApk(NEEDS_INSTALL.url, '1.2.3');
    expect(useApkInstallStore.getState().state).toEqual({ phase: 'idle' });
    expect(useUiStore.getState().errors).toEqual([]);
    FileSystem.__setDownload({ error: null });
    await stageApk(NEEDS_INSTALL.url, '1.2.3');
    expect(Notifications.__getScheduledNotifications()).toHaveLength(1);
  });
});

describe('refreshPublishedApk', () => {
  it('stages a build that needs installing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ...NEEDS_INSTALL, file: 'patch-1.2.3.apk' }), {
            status: 200,
          }),
      ),
    );
    await refreshPublishedApk();
    await flush();
    expect(FileSystem.__downloads).toHaveLength(1);
    expect(Notifications.__getScheduledNotifications()).toHaveLength(1);
  });

  it('reads what the server publishes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ...NEEDS_INSTALL, file: 'patch-1.2.3.apk' }), {
            status: 200,
          }),
      ),
    );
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
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          status: 200,
          ok: true,
          json: async () => ({
            version: '1.1.4100',
            gitSha: 'abc1234',
            builtAt: '2026-12-22T10:00:00.000Z',
            file: 'patch-1.1.4100.apk',
            runtimeVersion: 'another',
            ...extra,
          }),
        })),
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

    it.each([
      {},
      { releaseTag: '../../evil/repo' },
      { releaseTag: 'dev-1', file: 'patch-voice-1.1.4100.apk' },
      { releaseTag: 'dev-1', file: 'other.apk' },
    ])('offers nothing for %o', async (extra) => {
      await read(extra);
      expect(usePublishedApkStore.getState().apk).toBeNull();
      expect(usePublishedApkStore.getState().error).not.toBeNull();
    });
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
    expect(IntentLauncher.__started).toHaveLength(1);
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
