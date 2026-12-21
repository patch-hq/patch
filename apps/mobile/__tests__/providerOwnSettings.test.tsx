// Settings → Provider settings on mobile: a provider's own settings (spec/10 § Settings).
import { usePresenceStore, usePreferencesStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import {
  renderRN,
  byTestId,
  findHost,
  queryHost,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { resetHosts, seedSettings, putSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
mockClientApi({});

const ROW = 'provider-setting-claude-cleanupPeriodDays';
const mounted: ReactTestRenderer[] = [];
async function open(): Promise<ReactTestRenderer> {
  const r = renderRN(<SettingsPageView pageId="provider-settings" />);
  mounted.push(r);
  await flush();
  return r;
}
function seed(preferences: Partial<ReturnType<typeof seedSettings>['preferences']>): void {
  const data = seedSettings();
  putSettings({ ...data, preferences: { ...data.preferences, ...preferences } });
}
const chose = (days: number): void =>
  seed({ providerSettings: { claude: { cleanupPeriodDays: days } } });
afterEach(() => {
  act(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
});
beforeEach(() => {
  vi.clearAllMocks();
  resetHosts();
  usePresenceStore.setState({ connection: 'connected' });
});

describe('mobile Settings → Provider settings → provider settings', () => {
  it('shows Claude’s default when nothing is chosen', async () => {
    seedSettings();
    const r = await open();
    expect(findHost(r.root, byTestId(`${ROW}-input`)).props.value).toBe('30');
    expect(textOf(findHost(r.root, byTestId(ROW)))).not.toContain('own default');
  });

  it('shows what the account’s Claude Code settings hold, and the chosen value over it', async () => {
    seed({ claudeSettingsJson: '{"cleanupPeriodDays": 365}' });
    const r = await open();
    expect(findHost(r.root, byTestId(`${ROW}-input`)).props.value).toBe('365');
    expect(textOf(findHost(r.root, byTestId(ROW)))).toContain('Claude Code settings below');
    chose(14);
    await actAsync(() => {});
    expect(findHost(r.root, byTestId(`${ROW}-input`)).props.value).toBe('14');
  });

  it('saves only a valid whole number in range that changes the value', async () => {
    seedSettings();
    const update = vi.spyOn(usePreferencesStore.getState(), 'update').mockResolvedValue();
    const r = await open();
    const save = (): ReturnType<typeof findHost> => findHost(r.root, byTestId(`${ROW}-save`));
    expect(save().props.disabled).toBe(true);
    for (const bad of ['0', '2.5', '4000', '']) {
      await actAsync(() => findHost(r.root, byTestId(`${ROW}-input`)).props.onChangeText(bad));
      expect(save().props.disabled).toBe(true);
    }
    await actAsync(() => findHost(r.root, byTestId(`${ROW}-input`)).props.onChangeText('90'));
    expect(save().props.disabled).toBe(false);
    await actAsync(() => {
      save().props.onPress();
    });
    expect(update).toHaveBeenCalledWith({
      providerSettings: { claude: { cleanupPeriodDays: 90 } },
    });
    expect(queryHost(r.root, byTestId('provider-settings-note-codex'))).toBeNull();
    expect(queryHost(r.root, byTestId('provider-settings-codex-cleanupPeriodDays'))).toBeNull();
  });

  it('shows Codex’s prompt-history switch and size, and Gemini CLI’s session retention, each saving its own number', async () => {
    seedSettings();
    const update = vi.spyOn(usePreferencesStore.getState(), 'update').mockResolvedValue();
    const r = await open();
    const keep = findHost(r.root, byTestId('provider-setting-codex-history.persistence-input'));
    expect(keep.props.value).toBe(true);
    await actAsync(() => {
      keep.props.onValueChange(false);
    });
    expect(update).toHaveBeenCalledWith({
      providerSettings: { codex: { 'history.persistence': 0 } },
    });
    const size = findHost(r.root, byTestId('provider-setting-codex-history.max_bytes-input'));
    expect(size.props.placeholder).toBe('No limit');
    const age = 'provider-setting-acp:gemini-general.sessionRetention.maxAge';
    expect(findHost(r.root, byTestId(`${age}-input`)).props.value).toBe('30');
    await actAsync(() => findHost(r.root, byTestId(`${age}-input`)).props.onChangeText('7'));
    await actAsync(() => {
      findHost(r.root, byTestId(`${age}-save`)).props.onPress();
    });
    expect(update).toHaveBeenLastCalledWith({
      providerSettings: { 'acp:gemini': { 'general.sessionRetention.maxAge': 7 } },
    });
  });
});
