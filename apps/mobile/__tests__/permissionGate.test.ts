// Permissions are explained then requested at the moment of use, never at
// install (spec/15 § Permissions on first use).

import { describe, it, expect, afterEach, vi } from 'vitest';
import * as Audio from 'expo-audio';
import * as Notifications from 'expo-notifications';
import { ensurePermission, answerExplainer, usePermissionGate } from '../src/lib/permissionGate';
import { __emitAppStateChange } from './stubs/react-native';

const ring = vi.hoisted(() => ({ can: true, opened: 0 }));
vi.mock('../src/lib/ringModule', () => ({
  canRingFullScreen: async () => ring.can,
  openFullScreenSettings: async () => {
    ring.opened += 1;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  usePermissionGate.setState({ pending: null });
});

describe('permission gate', () => {
  it('already granted: no modal, no OS request', async () => {
    const req = vi.spyOn(Audio, 'requestRecordingPermissionsAsync');
    expect(await ensurePermission('microphone')).toBe(true);
    expect(usePermissionGate.getState().pending).toBeNull();
    expect(req).not.toHaveBeenCalled();
  });

  it('not granted: shows the explainer first, requests only after Continue', async () => {
    vi.spyOn(Audio, 'getRecordingPermissionsAsync').mockResolvedValue({ granted: false } as never);
    const req = vi.spyOn(Audio, 'requestRecordingPermissionsAsync');
    const p = ensurePermission('microphone');
    await vi.waitFor(() => expect(usePermissionGate.getState().pending?.kind).toBe('microphone'));
    expect(req).not.toHaveBeenCalled();
    answerExplainer(true);
    expect(await p).toBe(true);
    expect(req).toHaveBeenCalledTimes(1);
    expect(usePermissionGate.getState().pending).toBeNull();
  });

  it('Not now: resolves false and never reaches the OS dialog', async () => {
    vi.spyOn(Notifications, 'getPermissionsAsync').mockResolvedValue({ granted: false } as never);
    const req = vi.spyOn(Notifications, 'requestPermissionsAsync');
    const p = ensurePermission('notifications');
    await vi.waitFor(() => expect(usePermissionGate.getState().pending).not.toBeNull());
    answerExplainer(false);
    expect(await p).toBe(false);
    expect(req).not.toHaveBeenCalled();
  });

  it('concurrent callers share one explainer', async () => {
    vi.spyOn(Audio, 'getRecordingPermissionsAsync').mockResolvedValue({ granted: false } as never);
    const req = vi.spyOn(Audio, 'requestRecordingPermissionsAsync');
    const a = ensurePermission('microphone');
    const b = ensurePermission('microphone');
    await vi.waitFor(() => expect(usePermissionGate.getState().pending).not.toBeNull());
    answerExplainer(true);
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(req).toHaveBeenCalledTimes(1);
  });
});

describe('ringing full screen (spec/15 § Ringing full screen)', () => {
  it('opens Android’s page after Continue and reads the answer when Patch is back', async () => {
    ring.can = false;
    ring.opened = 0;
    const p = ensurePermission('fullScreen');
    await vi.waitFor(() => expect(usePermissionGate.getState().pending?.kind).toBe('fullScreen'));
    answerExplainer(true);
    await vi.waitFor(() => expect(ring.opened).toBe(1));
    __emitAppStateChange('background');
    ring.can = true;
    __emitAppStateChange('active');
    expect(await p).toBe(true);
  });

  it('allowed already: nothing is shown', async () => {
    ring.can = true;
    expect(await ensurePermission('fullScreen')).toBe(true);
    expect(usePermissionGate.getState().pending).toBeNull();
  });
});

describe('startup', () => {
  it('bootstrap no longer primes permissions', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../src/lib/bootstrap.ts', import.meta.url), 'utf8'),
    );
    expect(src).not.toMatch(/permissionPriming|runPermissionPriming/);
  });
});
