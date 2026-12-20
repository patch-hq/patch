// toggleReach (spec/09 § Reaching the user): the account-wide `reach`, flipped from the Manager's ⋯ menu.

import { usePreferencesStore } from '@patch/client';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { api } from '../src/api/rest';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { seedSettings, settingsFixture } from './testUtils/settingsFixtures';
import { toggleReach } from '../src/lib/reach';
import { mockClientApi } from './testUtils/mockClientApi';

mockClientApi({ setPreferences: vi.fn() });

beforeEach(() => {
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...settingsFixture().preferences, ...patch },
    }));
  __clearLastAlert();
  usePreferencesStore.getState()._reset();
});

describe('toggleReach', () => {
  it('writes nothing until the server has said which reach the account has', async () => {
    await toggleReach();
    expect(api.setPreferences).not.toHaveBeenCalled();
  });

  it('writes auto-notify from notify, and notify again from auto-notify', async () => {
    seedSettings();
    await toggleReach();
    expect(api.setPreferences).toHaveBeenCalledWith({ reach: 'auto-notify' });
    await toggleReach();
    expect(api.setPreferences).toHaveBeenLastCalledWith({ reach: 'notify' });
  });

  it('a refused write is said', async () => {
    vi.mocked(api.setPreferences).mockRejectedValue(new Error('HTTP 503'));
    seedSettings();
    await toggleReach();
    expect(__getLastAlert()).toMatchObject({ title: 'Settings failed', message: 'HTTP 503' });
  });
});
