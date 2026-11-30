// lib/clientTooOld.ts — the server refused the hello as too old: fetch the OTA and
// restart into it; with no OTA for this runtime, or right after a restart that did
// not help, ask for the APK ("Update needed").

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { __clearAllMmkv } from './stubs/mmkv';
import { activeUpdateSource } from './testUtils/updateSource';

beforeEach(async () => {
  vi.resetModules();
  __clearAllMmkv();
  (await import('./stubs/expo-updates')).__setEnabled(true);
  await activeUpdateSource();
});

async function load() {
  const Updates = await import('./stubs/expo-updates');
  const reload = vi.spyOn(Updates, 'reloadAsync');
  const { usePresenceStore } = await import('../src/stores/presenceStore');
  usePresenceStore.getState().setUpdateNeeded(null);
  const { updateTooOldClient } = await import('../src/lib/clientTooOld');
  return { Updates, reload, usePresenceStore, updateTooOldClient };
}

describe('updateTooOldClient', () => {
  it('fetches the OTA and restarts into it', async () => {
    const { Updates, reload, usePresenceStore, updateTooOldClient } = await load();
    Updates.__setCheckResult({ isAvailable: true });
    await updateTooOldClient(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(usePresenceStore.getState().updateNeeded).toBeNull();
  });

  it('asks for the APK when there is no OTA for this native runtime', async () => {
    const { Updates, reload, usePresenceStore, updateTooOldClient } = await load();
    Updates.__setCheckResult({ isAvailable: false });
    await updateTooOldClient(1_000);
    expect(reload).not.toHaveBeenCalled();
    expect(usePresenceStore.getState().updateNeeded).toBe('apk');
  });

  it('does not restart twice in a row: a refusal after a restart asks for the APK', async () => {
    const { Updates, reload, usePresenceStore, updateTooOldClient } = await load();
    Updates.__setCheckResult({ isAvailable: true });
    await updateTooOldClient(1_000);
    await updateTooOldClient(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(usePresenceStore.getState().updateNeeded).toBe('apk');
  });
});
