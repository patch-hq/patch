// Settings → Chats: the automatic AI job switches, which are not usage settings.

import {} from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { renderRN, findHost, byTestId, textOf, actAsync, flush } from './testUtils/render';
import { api } from '../src/api/rest';
import { resetHosts, seedSettings, putSettings } from './testUtils/settingsFixtures';
import { useReadAloud } from '../src/lib/readAloud';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

mockClientApi({ setPreferences: vi.fn() });

const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
});
beforeEach(() => {
  vi.clearAllMocks();
  resetHosts();
  seedSettings();
});

describe('mobile Settings → Chats', () => {
  it('each automatic AI job has a switch that writes the whole autoJobs setting', async () => {
    vi.mocked(api.setPreferences).mockImplementation(async (patch) => ({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...patch },
    }));
    const r = renderRN(<SettingsPageView pageId="chats" />);
    mounted.push(r);
    await flush();
    const get = (id: string) => findHost(r.root, byTestId(id));
    expect(get('auto-job-title-toggle').props.value).toBe(true);
    expect(get('auto-job-toolRunLabels-toggle').props.value).toBe(true);
    expect(get('auto-job-sendBackSummary-toggle').props.value).toBe(false);
    await actAsync(async () => {
      get('auto-job-sendBackSummary-toggle').props.onValueChange(true);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: true },
    });
  });

  it('snooze hours default to 9 and 17, and a changed hour writes the shared settings', async () => {
    vi.mocked(api.setPreferences).mockImplementation(async (patch) => ({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...patch },
    }));
    const r = renderRN(<SettingsPageView pageId="chats" />);
    mounted.push(r);
    await flush();
    const get = (id: string) => findHost(r.root, byTestId(id));
    expect(textOf(get('snooze-morning-hour'))).toContain('09:00');
    expect(textOf(get('snooze-evening-hour'))).toContain('17:00');
    await actAsync(() => get('snooze-morning-hour').props.onPress());
    await actAsync(async () => {
      get('snooze-morning-hour-option-7').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ snoozeMorningHour: 7 });
  });
});

describe('mobile Settings → Chats — Account for automatic jobs', () => {
  it('offers Automatic and every Claude account by label, and writes backgroundAccount', async () => {
    seedSettings({
      shared: {
        version: 1,
        hosts: [],
        secrets: {
          claude: [
            { id: 'c1', label: 'Personal', connected: true },
            { id: 'c2', label: 'Max', connected: true },
          ],
          codex: [],
          providerKeys: [],
        },
      },
    });
    vi.mocked(api.setPreferences).mockImplementation(async (patch) => ({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...patch },
    }));
    const r = renderRN(<SettingsPageView pageId="chats" />);
    mounted.push(r);
    await flush();
    const get = (id: string) => findHost(r.root, byTestId(id));
    expect(get('background-account-auto').props.accessibilityState.selected).toBe(true);
    expect(get('background-account-auto').props.accessibilityLabel).toContain('Automatic');
    expect(get('background-account-c2').props.accessibilityLabel).toContain('Max');
    await actAsync(async () => {
      get('background-account-c2').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ backgroundAccount: 'c2' });
    expect(get('background-account-c2').props.accessibilityState.selected).toBe(true);
  });

  it('shows an account it no longer holds as it is, never as Automatic', async () => {
    const data = seedSettings();
    putSettings({ ...data, preferences: { ...data.preferences, backgroundAccount: 'gone' } });
    const r = renderRN(<SettingsPageView pageId="chats" />);
    mounted.push(r);
    await flush();
    const gone = findHost(r.root, byTestId('background-account-gone'));
    expect(gone.props.accessibilityState.selected).toBe(true);
    expect(gone.props.accessibilityLabel).toContain('gone (not held)');
  });
});

describe('mobile Settings → Chats — Models for small jobs', () => {
  async function mount() {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, smallJobModels: ['m1', 'm2'] } });
    vi.mocked(api.setPreferences).mockImplementation(async (patch) => ({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...patch },
    }));
    const r = renderRN(<SettingsPageView pageId="chats" />);
    mounted.push(r);
    await flush();
    return findHost(r.root, byTestId('small-job-models-input'));
  }

  it('shows the saved order and writes an edited list on blur', async () => {
    const field = await mount();
    expect(field.props.value).toBe('m1, m2');
    await actAsync(async () => {
      field.props.onChangeText('m2, m1');
      await flush();
    });
    await actAsync(async () => {
      findHost(mounted[0]!.root, byTestId('small-job-models-input')).props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ smallJobModels: ['m2', 'm1'] });
  });

  it('refuses a repeated model and does not write', async () => {
    const field = await mount();
    await actAsync(async () => {
      field.props.onChangeText('m1, m1');
      await flush();
    });
    await actAsync(async () => {
      findHost(mounted[0]!.root, byTestId('small-job-models-input')).props.onBlur();
      await flush();
    });
    expect(api.setPreferences).not.toHaveBeenCalled();
  });

  it('cleanup: a day count writes, and switching it off writes 0 (Never)', async () => {
    vi.mocked(api.setPreferences).mockImplementation(async (patch) => ({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...patch },
    }));
    const r = renderRN(<SettingsPageView pageId="chats" />);
    mounted.push(r);
    await flush();
    const get = (id: string) => findHost(r.root, byTestId(id));
    expect(get('cleanup-period-days').props.value).toBe('30');
    await actAsync(async () => {
      get('cleanup-period-days').props.onChangeText('14');
      await flush();
    });
    await actAsync(async () => {
      get('cleanup-period-days').props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ cleanupPeriodDays: 14 });
    vi.mocked(api.setPreferences).mockClear();
    await actAsync(async () => {
      get('cleanup-period-days-on').props.onValueChange(false);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ cleanupPeriodDays: 0 });
  });

  it('the read-aloud speed is chosen here, for this device, without touching shared settings', async () => {
    const r = renderRN(<SettingsPageView pageId="chats" />);
    mounted.push(r);
    await flush();
    act(() => useReadAloud.getState().setRate(1));
    expect(findHost(r.root, byTestId('read-speed-1')).props.accessibilityState).toMatchObject({
      selected: true,
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('read-speed-1.5')).props.onPress();
      await flush();
    });
    expect(useReadAloud.getState().rate).toBe(1.5);
    expect(api.setPreferences).not.toHaveBeenCalled();
    act(() => useReadAloud.getState().setRate(1));
  });
});
