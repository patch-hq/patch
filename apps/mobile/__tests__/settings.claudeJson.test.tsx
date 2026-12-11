// Settings → Provider settings → Claude Code settings.json (spec/02 § Provider
// settings): one text for the account, laid over each host's own file. The row
// says whether it is customised; Edit opens it full screen; Save sends it to
// the server, which closes the screen when it accepts and refuses in its own words.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import {
  ClaudeSettingsEditor,
  ClaudeSettingsRow,
} from '../src/components/settings/ClaudeSettingsSection';
import { ServicesPage } from '../src/components/settings/ServicesPage';
import { api } from '../src/api/rest';
import { useSettingsStore } from '../src/stores/settingsStore';
import { renderRN, findHost, queryHost, byTestId, textOf, actAsync } from './testUtils/render';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { resetHosts, seedSettings } from './testUtils/settingsFixtures';

vi.mock('../src/api/rest', () => ({
  api: {
    listSecrets: vi.fn(async () => ({ secrets: [] })),
    setPreferences: vi.fn(),
  },
}));

let mounted: ReactTestRenderer[] = [];
function render(el: React.ReactElement): ReactTestRenderer {
  const r = renderRN(el);
  mounted.push(r);
  return r;
}
function seed(claudeSettingsJson: string | undefined): void {
  const data = seedSettings();
  useSettingsStore.setState({
    data: { ...data, preferences: { ...data.preferences, claudeSettingsJson } },
  });
}
const edit = (r: ReactTestRenderer, text: string) =>
  actAsync(() => findHost(r.root, byTestId('claude-json-text')).props.onChangeText(text));
const save = (r: ReactTestRenderer) =>
  actAsync(() => findHost(r.root, byTestId('claude-json-save')).props.onPress());

beforeEach(() => {
  __resetRouterMock();
  resetHosts();
  vi.mocked(api.setPreferences).mockReset();
});
afterEach(() => {
  for (const r of mounted) r.unmount();
  mounted = [];
});

describe('settings.json row', () => {
  it('says whether the account customises it, and Edit opens the editor', async () => {
    seed('{"model":"opus"}');
    const r = render(<ClaudeSettingsRow />);
    expect(textOf(findHost(r.root, byTestId('claude-json-summary')))).toContain('Customised');
    await actAsync(() => findHost(r.root, byTestId('claude-json-edit')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({ pathname: '/settings/claude-json' });
  });

  it('says defaults for an empty text, and holds Edit back until settings load', () => {
    seed('');
    const r = render(<ClaudeSettingsRow />);
    expect(textOf(findHost(r.root, byTestId('claude-json-summary')))).toContain('Using defaults');
    useSettingsStore.setState({ data: null });
    const r2 = render(<ClaudeSettingsRow />);
    expect(findHost(r2.root, byTestId('claude-json-edit')).props.disabled).toBe(true);
  });
});

describe('settings.json editor', () => {
  it('opens with the account’s text; Save is dead until it changes, then sends it and closes', async () => {
    seed('{"model":"opus"}');
    vi.mocked(api.setPreferences).mockImplementation(async (p) => ({
      preferences: { ...useSettingsStore.getState().data!.preferences, ...p },
    }));
    const r = render(<ClaudeSettingsEditor />);
    expect(findHost(r.root, byTestId('claude-json-text')).props.value).toBe('{"model":"opus"}');
    expect(findHost(r.root, byTestId('claude-json-save')).props.disabled).toBe(true);
    await edit(r, '{"model":"haiku"}');
    await save(r);
    expect(api.setPreferences).toHaveBeenCalledWith({ claudeSettingsJson: '{"model":"haiku"}' });
    expect(routerMock.back).toHaveBeenCalled();
  });

  it('shows the server’s refusal in its own words and stays open', async () => {
    seed('{}');
    vi.mocked(api.setPreferences).mockRejectedValue(
      Object.assign(new Error('400'), { body: { message: 'settings.json must be a JSON object' } }),
    );
    const r = render(<ClaudeSettingsEditor />);
    await edit(r, '[1]');
    await save(r);
    expect(textOf(findHost(r.root, byTestId('claude-json-error')))).toContain(
      'must be a JSON object',
    );
    expect(routerMock.back).not.toHaveBeenCalled();
  });

  it('says settings have not loaded rather than showing an empty file', () => {
    seed(undefined);
    const r = render(<ClaudeSettingsEditor />);
    expect(queryHost(r.root, byTestId('claude-json-unloaded'))).not.toBeNull();
  });
});

describe('Connected services page', () => {
  it('holds no settings.json row; that lives under Provider settings', () => {
    const r = render(<ServicesPage />);
    expect(queryHost(r.root, byTestId('claude-json-edit'))).toBeNull();
  });
});
