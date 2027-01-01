// lib/updateCheck.ts — manual OTA check + "last checked" persistence for the
// Settings → Version panel. `__DEV__` is fixed false under test (vitest.config
// `define`); the disabled path is driven via the expo-updates stub's
// __setEnabled, and MMKV is the in-memory stub (aliased in vitest.config).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { __clearAllMmkv } from './stubs/mmkv';
import type * as Updates from './stubs/expo-updates';
import { activeUpdateSource } from './testUtils/updateSource';
import { serveRelease, signedRelease } from './helpers/signedRelease';

vi.mock('@patch/auth/release', async () =>
  (await import('./helpers/signedRelease')).trustTestKey(),
);

beforeEach(() => {
  vi.resetModules();
  __clearAllMmkv();
});

describe('getLastCheckedAt / recordUpdateCheck', () => {
  it('is null before any check, and returns the stamped instant after one', async () => {
    const { getLastCheckedAt, recordUpdateCheck } = await import('../src/lib/updateCheck');
    expect(getLastCheckedAt()).toBeNull();
    recordUpdateCheck('2026-07-31T09:00:00.000Z');
    expect(getLastCheckedAt()).toBe('2026-07-31T09:00:00.000Z');
  });
});

describe('runUpdateCheck', () => {
  it('returns {disabled} and does NOT record when updates are off (dev / Expo Go)', async () => {
    const Updates = await import('./stubs/expo-updates');
    Updates.__setEnabled(false);
    const checkSpy = vi.spyOn(Updates, 'checkForUpdateAsync');
    const { runUpdateCheck, getLastCheckedAt } = await import('../src/lib/updateCheck');
    expect(await runUpdateCheck()).toEqual({ status: 'disabled' });
    expect(checkSpy).not.toHaveBeenCalled();
    expect(getLastCheckedAt()).toBeNull();
  });

  it('returns {current} and records the check when nothing newer is available', async () => {
    const Updates = await import('./stubs/expo-updates');
    Updates.__setEnabled(true);
    await activeUpdateSource();
    Updates.__setCheckResult({ isAvailable: false });
    const fetchSpy = vi.spyOn(Updates, 'fetchUpdateAsync');
    const { runUpdateCheck, getLastCheckedAt } = await import('../src/lib/updateCheck');
    expect(await runUpdateCheck()).toEqual({ status: 'current' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getLastCheckedAt()).not.toBeNull();
  });

  it('fetches (but does NOT reload) and returns {downloaded} when an update exists', async () => {
    const Updates = await import('./stubs/expo-updates');
    Updates.__setEnabled(true);
    await activeUpdateSource();
    Updates.__setCheckResult({ isAvailable: true });
    const fetchSpy = vi.spyOn(Updates, 'fetchUpdateAsync');
    const reloadSpy = vi.spyOn(Updates, 'reloadAsync');
    const { runUpdateCheck, getLastCheckedAt } = await import('../src/lib/updateCheck');
    expect(await runUpdateCheck()).toEqual({ status: 'downloaded' });
    expect(fetchSpy).toHaveBeenCalled();
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(getLastCheckedAt()).not.toBeNull();
  });

  it('returns {error} (and still records) when the check throws', async () => {
    const Updates = await import('./stubs/expo-updates');
    Updates.__setEnabled(true);
    await activeUpdateSource();
    vi.spyOn(Updates, 'checkForUpdateAsync').mockRejectedValue(new Error('network down'));
    const { runUpdateCheck, getLastCheckedAt } = await import('../src/lib/updateCheck');
    expect(await runUpdateCheck()).toEqual({ status: 'error', message: 'network down' });
    expect(getLastCheckedAt()).not.toBeNull();
  });

  it('returns {error} when the fetch throws after a successful check', async () => {
    const Updates = await import('./stubs/expo-updates');
    Updates.__setEnabled(true);
    await activeUpdateSource();
    Updates.__setCheckResult({ isAvailable: true });
    Updates.__setFetchError(new Error('fetch failed'));
    const { runUpdateCheck } = await import('../src/lib/updateCheck');
    expect(await runUpdateCheck()).toEqual({ status: 'error', message: 'fetch failed' });
  });

  // Module-wide invariant, not one branch of it: the ONLY reload in the app is
  // the "Restart to update" button, so no outcome of a check may reload. An
  // automatic reload is what made the app flash white and load twice
  // (spec/11 § Mobile OTA "NO automatic reload").
  it('never reloads, on any outcome', async () => {
    for (const setup of [
      (U: typeof Updates) => U.__setEnabled(false),
      (U: typeof Updates) => {
        U.__setEnabled(true);
        U.__setCheckResult({ isAvailable: false });
      },
      (U: typeof Updates) => {
        U.__setEnabled(true);
        U.__setCheckResult({ isAvailable: true });
      },
      (U: typeof Updates) => {
        U.__setEnabled(true);
        U.__setCheckResult({ isAvailable: true });
        U.__setFetchError(new Error('fetch failed'));
      },
      (U: typeof Updates) => {
        U.__setEnabled(true);
      },
    ]) {
      vi.resetModules();
      __clearAllMmkv();
      const Updates = await import('./stubs/expo-updates');
      setup(Updates);
      if (Updates.isEnabled) await activeUpdateSource();
      const reloadSpy = vi.spyOn(Updates, 'reloadAsync');
      const { runUpdateCheck } = await import('../src/lib/updateCheck');
      await runUpdateCheck();
      expect(reloadSpy).not.toHaveBeenCalled();
    }
  });

  // Before this launch is pointed at the paired server a check would ask the
  // build-time address, which serves nothing: say why instead, without the
  // network (spec/11 § Mobile updates).
  it('does not check, and says why, until this launch is pointed at the paired server', async () => {
    const Updates = await import('./stubs/expo-updates');
    Updates.__setEnabled(true);
    const checkSpy = vi.spyOn(Updates, 'checkForUpdateAsync');
    const { clearRoute, setRoute } = await import('../src/config');
    const source = await import('../src/lib/updateSource');
    const { runUpdateCheck, getLastCheckedAt } = await import('../src/lib/updateCheck');

    clearRoute();
    source.pointUpdatesAtServer();
    expect(await runUpdateCheck()).toEqual({
      status: 'error',
      message: 'This phone is not paired to a server yet.',
    });

    setRoute({ kind: 'relay', relay: { url: 'wss://relay.test', channel: 'c' } } as never);
    source.pointUpdatesAtServer();
    expect((await runUpdateCheck()) as { message: string }).toMatchObject({
      message: expect.stringMatching(/relay/),
    });

    // Newly paired: set for next launch, not this one.
    setRoute({ kind: 'direct', url: 'https://patch.test' });
    expect(source.pointUpdatesAtServer()).toEqual({
      state: 'pending',
      url: 'https://patch.test/api/mobile/updates',
    });
    expect(Updates.__override).toEqual({
      updateUrl: 'https://patch.test/api/mobile/updates',
      requestHeaders: {},
    });
    expect(await runUpdateCheck()).toEqual({
      status: 'error',
      message: 'Updates from this server start at the next launch. Restart the app.',
    });
    expect(checkSpy).not.toHaveBeenCalled();
    expect(getLastCheckedAt()).not.toBeNull();

    // The next launch finds the override already in place and checks.
    expect(source.pointUpdatesAtServer().state).toBe('active');
    expect(await runUpdateCheck()).toEqual({ status: 'current' });
    expect(checkSpy).toHaveBeenCalledOnce();
  });
});

describe('fetchPublishedApk', () => {
  afterEach(() => vi.doUnmock('../src/lib/buildInfo'));

  async function published(running: string, runtimeVersion: string) {
    vi.doMock('../src/lib/buildInfo', () => ({ mobileBuildInfo: () => ({ version: running }) }));
    serveRelease({ runtimeVersion }, signedRelease('0.1.540', { 'patch-0.1.540.apk': 'apk' }));
    return (await import('../src/lib/updateCheck')).fetchPublishedApk();
  }

  it('needs installing when it is newer and on another runtime', async () => {
    expect(await published('0.1.500', '0.1.7')).toMatchObject({
      version: '0.1.540',
      url: expect.stringContaining('/api/download/patch-0.1.540.apk'),
      needsInstall: true,
    });
  });

  it.each([
    ['is on this phone’s own runtime, so comes over the air', '0.1.500', '0.1.6'],
    ['is the one running', '0.1.540', '0.1.7'],
    ['is older than the bundle an over-the-air update brought', '0.1.600', '0.1.7'],
  ])('does not need installing when it %s', async (_, running, runtime) => {
    expect(await published(running, runtime)).toMatchObject({ needsInstall: false });
  });

  it('is null when the server publishes no APK, and throws on any other failure', async () => {
    const { fetchPublishedApk } = await import('../src/lib/updateCheck');
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    expect(await fetchPublishedApk()).toBeNull();
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));
    await expect(fetchPublishedApk()).rejects.toThrow('HTTP 500');
  });

  it('downloads each app from its own repository over a relay', async () => {
    vi.doMock('../src/lib/buildInfo', () => ({ mobileBuildInfo: () => ({ version: '0.1.500' }) }));
    const { setRoute } = await import('../src/config');
    setRoute({ kind: 'relay', relay: { url: 'wss://relay.test', channel: 'c' } } as never);
    const { PATCH_VOICE } = await import('../src/lib/appProfile');
    const { fetchPublishedApk } = await import('../src/lib/updateCheck');
    serveRelease(
      {
        runtimeVersion: 'voice-1',
        version: '0.1.540',
        file: 'patch-voice-app-0.1.540.apk',
        tag: 'dev-0.1.540',
      },
      signedRelease('0.1.540', { 'patch-voice-app-0.1.540.apk': 'apk' }, undefined, 'patch-voice'),
    );
    expect((await fetchPublishedApk(PATCH_VOICE))?.url).toBe(
      'https://github.com/patch-hq/patch-voice/releases/download/dev-0.1.540/patch-voice-app-0.1.540.apk',
    );
    serveRelease(
      { runtimeVersion: '0.1.7', releaseTag: 'dev-0.1.540' },
      signedRelease('0.1.540', { 'patch-0.1.540.apk': 'apk' }),
    );
    expect((await fetchPublishedApk())?.url).toBe(
      'https://github.com/patch-hq/patch/releases/download/dev-0.1.540/patch-0.1.540.apk',
    );
  });
});
