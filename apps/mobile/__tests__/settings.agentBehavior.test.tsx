// Settings → Agent (design/settings-redesign): how chats run on the host picked
// in the switcher. Defaults (Model for new chats — account-wide — and the
// host's Permission mode), Questions (expiry, per host), Chats (Warn before
// switching provider, account-wide) and the two layers added to Claude Code,
// each a link row into Settings → Prompts. Per-host writes go to THAT host
// with `host.settings`; a host that cannot hear
// them is refused up front, naming it.

import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { __clearLastAlert } from './stubs/react-native';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import {
  reportHost,
  resetHosts,
  seedSettings,
  signedInShared,
  signedInShared,
  settingsFixture,
  putSettings,
} from './testUtils/settingsFixtures';
import { useUiStore } from '../src/stores/uiStore';
import { toastText } from './helpers/errorTitle';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

const send = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));
mockClientApi({ settings: vi.fn(), setPreferences: vi.fn(), models: vi.fn() });

const CATALOGUE = [
  { id: 'claude-opus-5', label: 'Opus 5' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5' },
];

type Inst = ReturnType<typeof findHost>;
type R = ReturnType<typeof renderRN>;

// Every tree is unmounted after its test: a mounted editor left waiting on a
// host would otherwise settle on the next test's store writes.
const mounted: R[] = [];
function mount(el: React.ReactElement): R {
  const r = renderRN(el);
  mounted.push(r);
  return r;
}

const get = (r: R, id: string): Inst => findHost(r.root, byTestId(id));
const query = (r: R, id: string): Inst | null => queryHost(r.root, byTestId(id));

async function openPicker(r: R, picker: string): Promise<void> {
  await actAsync(() => get(r, picker).props.onPress());
}

async function pick(r: R, picker: string, id: string): Promise<void> {
  await openPicker(r, picker);
  await actAsync(async () => {
    get(r, `${picker}-option-${id}`).props.onPress();
    await flush();
  });
}

async function renderProviderSettings(): Promise<R> {
  const r = mount(<SettingsPageView pageId="provider-settings" />);
  await flush();
  return r;
}

/** Render the Agent page and let the model catalogue settle. */
async function renderAgent(): Promise<R> {
  const r = mount(<SettingsPageView pageId="agent" />);
  await flush();
  return r;
}

beforeEach(() => {
  send.mockReset();
  __clearLastAlert();
  useUiStore.setState({ errors: [] });
  __resetRouterMock();
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...settingsFixture().preferences, ...patch },
    }));
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: CATALOGUE });
  resetHosts();
  reportHost('d1', {
    hostName: 'laptop',
    harnessToolsPromptDefault: 'Use patch tools.',
    harnessSystemPrompt: '',
    questionExpiry: true,
    questionExpirySeconds: 60,
  });
  seedSettings();
});

afterEach(() => {
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      // already unmounted by the test
    }
  }
  vi.useRealTimers();
});

describe('Agent page: frame', () => {
  // Every row is a shared setting (spec/01 § Settings): nothing here is about
  // one host, so there is no switcher and no host to be missing.
  it('draws every control with no host registered, and no switcher', async () => {
    resetHosts();
    const r = await renderAgent();
    expect(get(r, 'default-model')).toBeTruthy();
    expect(get(r, 'permission-default-plan')).toBeTruthy();
    expect(get(r, 'question-expiry-toggle')).toBeTruthy();
    expect(query(r, 'harness-config')).toBeNull();
    expect(query(r, 'host-switcher')).toBeNull();
  });

  it('draws no switcher even with two hosts', async () => {
    reportHost('d2', { hostName: 'mac' });
    const r = await renderAgent();
    expect(query(r, 'host-switcher')).toBeNull();
  });
});

describe('Agent page: Model for new chats', () => {
  it('offers the default host’s catalogue and saves the choice', async () => {
    const r = await renderAgent();
    expect(api.models).toHaveBeenCalledWith('d1');
    expect(textOf(get(r, 'default-model'))).toBe('Opus 5');
    await pick(r, 'default-model', 'claude-sonnet-5');
    expect(api.setPreferences).toHaveBeenCalledWith({ defaultModel: 'claude-sonnet-5' });
    expect(textOf(get(r, 'default-model'))).toBe('Sonnet 5');
  });

  it('keeps a saved model the catalogue no longer offers, so a visit cannot unpin it', async () => {
    seedSettings({ preferences: { ...settingsFixture().preferences, defaultModel: 'old-model' } });
    const r = await renderAgent();
    expect(textOf(get(r, 'default-model'))).toBe('old-model');
    await openPicker(r, 'default-model');
    expect(get(r, 'default-model-option-old-model')).toBeTruthy();
  });

  it('with several hosts reads the list from one of them, no host message', async () => {
    seedSettings({ shared: signedInShared() });
    resetHosts();
    reportHost('a');
    reportHost('b');
    const r = await renderAgent();
    const hostsAsked = new Set(vi.mocked(api.models).mock.calls.map(([host]) => host));
    expect(hostsAsked.size).toBe(1);
    expect(query(r, 'default-model-no-host')).toBeNull();
  });

  it('with no host attached says the list is unavailable, without naming hosts', async () => {
    seedSettings({ shared: signedInShared() });
    resetHosts();
    const r = await renderAgent();
    expect(api.models).not.toHaveBeenCalled();
    expect(textOf(get(r, 'default-model-no-host'))).toBe('The model list isn’t available yet.');
  });

  it('a catalogue failure is shown', async () => {
    seedSettings({ shared: signedInShared() });
    vi.mocked(api.models).mockRejectedValue(new Error('daemon_timeout'));
    const r = await renderAgent();
    expect(textOf(get(r, 'default-model-error'))).toBe('Host not answering');
  });

  it('a failed save is reported and the shown value stays the server’s', async () => {
    vi.mocked(api.setPreferences).mockRejectedValue(new Error('HTTP 400'));
    const r = await renderAgent();
    await pick(r, 'default-model', 'claude-sonnet-5');
    expect(useUiStore.getState().errors.map(toastText)).toEqual([
      'Couldn’t save settings: Model for new chats: HTTP 400',
    ]);
    expect(textOf(get(r, 'default-model'))).toBe('Opus 5');
  });

  it('draws a loading affordance until settings load, then the failure', async () => {
    putSettings(null);
    const r = await renderAgent();
    expect(get(r, 'agent-loading')).toBeTruthy();
    expect(query(r, 'default-model')).toBeNull();
    await actAsync(() => usePreferencesStore.setState({ error: 'HTTP 502' }));
    expect(textOf(get(r, 'agent-error'))).toBe('Couldn’t load settings: HTTP 502');
  });
});

describe('Agent page: Permission mode', () => {
  it('shows the shared default and writes a change to the server', async () => {
    seedSettings({
      preferences: { ...settingsFixture().preferences, permissionModeDefault: 'acceptEdits' },
    });
    const r = await renderAgent();
    expect(get(r, 'permission-default-acceptEdits').props.accessibilityState.selected).toBe(true);
    await actAsync(async () => {
      get(r, 'permission-default-plan').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ permissionModeDefault: 'plan' });
    expect(send).not.toHaveBeenCalled();
  });

  it('says which providers start a new chat on Ask first instead', async () => {
    const r = await renderAgent();
    expect(textOf(r.root)).toContain('ChatGPT and ACP agent chats start on Ask first.');
    expect(query(r, 'permission-default-codex')).toBeNull();
  });

  it('offers exactly the five SDK modes', async () => {
    const r = await renderAgent();
    for (const m of ['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan']) {
      expect(get(r, `permission-default-${m}`)).toBeTruthy();
    }
  });

  it('is pressable with no host online — it is the server’s to change', async () => {
    resetHosts();
    const r = await renderAgent();
    expect(get(r, 'permission-default-plan').props.disabled).not.toBe(true);
  });
});

describe('Agent page: Questions', () => {
  it('the toggle writes questionExpiry; seconds are bounded and saved on blur or submit', async () => {
    const r = await renderAgent();
    expect(get(r, 'question-expiry-toggle').props.value).toBe(true);
    await actAsync(async () => {
      get(r, 'question-expiry-toggle').props.onValueChange(false);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ questionExpiry: false });
    await actAsync(() => get(r, 'question-expiry-seconds').props.onChangeText('2'));
    await actAsync(() => get(r, 'question-expiry-seconds').props.onBlur());
    expect(textOf(get(r, 'question-expiry-seconds-error'))).toBeTruthy();
    expect(get(r, 'question-expiry-seconds').props.value).toBe('600');
    await actAsync(() => get(r, 'question-expiry-seconds').props.onChangeText('120'));
    await actAsync(async () => {
      get(r, 'question-expiry-seconds').props.onSubmitEditing();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ questionExpirySeconds: 120 });
  });

  it('a refused seconds write returns the field to the saved value', async () => {
    vi.mocked(api.setPreferences).mockRejectedValue(new Error('HTTP 400'));
    const r = await renderAgent();
    const was = String(settingsFixture().preferences.questionExpirySeconds);
    await actAsync(() => get(r, 'question-expiry-seconds').props.onChangeText('120'));
    await actAsync(async () => {
      get(r, 'question-expiry-seconds').props.onBlur();
      await flush();
    });
    expect(useUiStore.getState().errors.map(toastText)).toEqual([
      'Couldn’t save settings: Expire after: HTTP 400',
    ]);
    expect(get(r, 'question-expiry-seconds').props.value).toBe(was);
  });
});

describe('Agent page: Chats', () => {
  it('has no provider-switch warning: a switch starts a new linked chat', async () => {
    seedSettings({ preferences: { ...settingsFixture().preferences } });
    const r = await renderAgent();
    expect(r.root.findAll((n) => n.props.testID === 'provider-switch-warning')).toHaveLength(0);
  });

  // spec/15 § Settings tab — the same account preference web's Chats group
  // writes: the provider-level context bar's default expand state.
  it('Provider-level context shows the saved choice and writes a new one', async () => {
    seedSettings({
      preferences: { ...settingsFixture().preferences, providerContextVerbosity: 'summary' },
    });
    const r = await renderAgent();
    expect(get(r, 'provider-context-verbosity-summary').props.accessibilityState.selected).toBe(
      true,
    );
    expect(get(r, 'provider-context-verbosity-full').props.accessibilityState.selected).toBe(false);
    await actAsync(async () => {
      get(r, 'provider-context-verbosity-off').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ providerContextVerbosity: 'off' });
  });
});

describe('Provider settings page: Layers added to Claude Code', () => {
  it('links each layer into Prompts, Default until edited', async () => {
    const r = await renderProviderSettings();
    expect(textOf(get(r, 'prompt-agent.tools-guidance-state'))).toBe('Default');
    expect(textOf(get(r, 'prompt-agent.system-prompt-state'))).toBe('Default');
    // The system prompt's default is empty: the row says what that means.
    expect(textOf(get(r, 'prompt-agent.system-prompt-shown'))).toBe(
      "Claude Code's own system prompt.",
    );
    // settings.json is the account's own text, a row of its own — not a layer.
    expect(queryHost(r.root, byTestId('claude-shared-summary'))).toBeNull();
    expect(queryHost(r.root, byTestId('claude-darwin-edit'))).toBeNull();
  });

  it('says Edited, with the first line, for an edited layer', async () => {
    seedSettings({
      preferences: {
        ...settingsFixture().preferences,
        promptOverrides: {
          'agent.system-prompt': { text: 'Be terse.\nAlways.', baseHash: 'x', editedAt: 1 },
        },
      },
    });
    const r = await renderProviderSettings();
    expect(textOf(get(r, 'prompt-agent.system-prompt-state'))).toBe('Edited');
    expect(textOf(get(r, 'prompt-agent.system-prompt-shown'))).toBe('Be terse.\nAlways.');
  });

  it('each row opens that prompt in Prompts', async () => {
    const r = await renderProviderSettings();
    await actAsync(() => get(r, 'prompt-agent.system-prompt-open').props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'prompts', prompt: 'agent.system-prompt' },
    });
  });
});
