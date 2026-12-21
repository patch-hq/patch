// Settings → Providers → an ACP agent's card on mobile (spec/10 § Backend
// credentials, § Signing in). It is drawn like Claude's and ChatGPT's: an
// agent that signs in with an API key the server checks and stores; each
// account shows its last four, never the key, and every change settles on the
// server's answer. The strategy is the agent's own.

import { useUiStore } from '../src/stores/uiStore';
import { toastText } from './helpers/errorTitle';
import {} from '@patch/client';
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  renderRN,
  byTestId,
  findHost,
  queryHost,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api, ApiError } from '../src/api/rest';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import {
  pressMenuItem,
  resetHosts,
  seedSettings,
  putSettings,
  currentSettings,
} from './testUtils/settingsFixtures';
import { SettingsPageView } from '../src/components/settings/PageView';

vi.mock('../src/api/rest', () => {
  class ApiError extends Error {
    override readonly name = 'ApiError';
    constructor(
      readonly status: number,
      message: string,
      readonly body: unknown,
    ) {
      super(message);
    }
  }
  return {
    ApiError,
    api: {
      addAcpAccount: vi.fn(),
      replaceAcpKey: vi.fn(),
      removeAcpAccount: vi.fn(),
      orderAcpAccounts: vi.fn(),
      setAcpStrategy: vi.fn(),
      updateAcpAccount: vi.fn(),
    },
  };
});

const KEY = 'AIzaFakeGeminiKeyForTests00001111';
const WORK = {
  id: 'a1',
  agentId: 'gemini',
  label: 'Work',
  last4: '1111',
  state: { state: 'ready' as const },
};
const HOME = { ...WORK, id: 'a2', label: 'Home', last4: '2222' };

function state(acp: (typeof WORK)[] | undefined) {
  return {
    version: 2,
    settings: { ...DEFAULT_SHARED_SETTINGS },
    secrets: { claude: [], codex: [], providerKeys: [], ...(acp ? { acp } : {}) },
    hosts: [],
  };
}

function seed(acp?: (typeof WORK)[]): void {
  seedSettings({ shared: { version: 1, secrets: state(acp).secrets, hosts: [] } });
}

const mounted: ReactTestRenderer[] = [];
async function open(): Promise<ReactTestRenderer> {
  const r = renderRN(<SettingsPageView pageId="providers" />);
  mounted.push(r);
  await flush();
  return r;
}
const get = (r: ReactTestRenderer, id: string) => findHost(r.root, byTestId(id));
const query = (r: ReactTestRenderer, id: string) => queryHost(r.root, byTestId(id));

afterEach(() => {
  act(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
});
beforeEach(() => {
  useUiStore.setState({ errors: [] });
  vi.clearAllMocks();
  __clearLastAlert();
  resetHosts();
});

describe('mobile Settings → Providers → ACP agents', () => {
  it('draws Gemini CLI as a card with no accounts and the one Add account', async () => {
    seed();
    const r = await open();
    expect(query(r, 'accounts-empty-acp-gemini')).not.toBeNull();
    expect(query(r, 'add-account-acp-gemini')).not.toBeNull();
  });

  it('lists an account with its last four, never the key, and no state line while it can run', async () => {
    seed([WORK]);
    const r = await open();
    const text = textOf(get(r, 'account-acp-gemini-a1'));
    expect(text).toContain('API key · ends 1111');
    expect(text).not.toContain('Ready');
    expect(query(r, 'strategy-row-acp-gemini')).toBeNull();
  });

  it('adds an account from a secure field and settles on the answer', async () => {
    seed();
    vi.mocked(api.addAcpAccount).mockResolvedValue(state([WORK]) as never);
    const r = await open();
    await actAsync(() => get(r, 'add-account-acp-gemini').props.onPress());
    const input = get(r, 'add-acp-gemini-input');
    expect(input.props.secureTextEntry).toBe(true);
    await actAsync(() => input.props.onChangeText(` ${KEY} `));
    await actAsync(async () => {
      get(r, 'add-acp-gemini-submit').props.onPress();
      await flush();
    });
    expect(api.addAcpAccount).toHaveBeenCalledWith('gemini', KEY);
    expect(query(r, 'add-acp-gemini-input')).toBeNull();
    expect(query(r, 'account-acp-gemini-a1')).not.toBeNull();
  });

  it('a refused key says the server’s words and keeps the form open', async () => {
    seed();
    vi.mocked(api.addAcpAccount).mockRejectedValue(
      new ApiError(400, 'credential_rejected', {
        message: 'The provider refused this key (HTTP 400)',
      }),
    );
    const r = await open();
    await actAsync(() => get(r, 'add-account-acp-gemini').props.onPress());
    await actAsync(() => get(r, 'add-acp-gemini-input').props.onChangeText(KEY));
    await actAsync(async () => {
      get(r, 'add-acp-gemini-submit').props.onPress();
      await flush();
    });
    expect(useUiStore.getState().errors.map(toastText).join(' ')).toContain(
      'The provider refused this key (HTTP 400)',
    );
    expect(query(r, 'add-acp-gemini-input')).not.toBeNull();
  });

  it('with two accounts: the agent’s own strategy, an Auto box, and a move', async () => {
    seed([WORK, HOME]);
    vi.mocked(api.orderAcpAccounts).mockResolvedValue(state([HOME, WORK]) as never);
    vi.mocked(api.setAcpStrategy).mockResolvedValue(state([HOME, WORK]) as never);
    vi.mocked(api.updateAcpAccount).mockResolvedValue(state([WORK, HOME]) as never);
    const r = await open();
    await pressMenuItem(r.root, 'account-acp-gemini-a2-menu', 'account-acp-gemini-a2-up');
    await flush();
    expect(api.orderAcpAccounts).toHaveBeenCalledWith('gemini', ['a2', 'a1']);
    await actAsync(async () => {
      get(r, 'strategy-acp-gemini-round-robin').props.onPress();
      await flush();
    });
    expect(api.setAcpStrategy).toHaveBeenCalledWith('gemini', 'round-robin');
    await actAsync(async () => {
      get(r, 'account-acp-gemini-a1-auto').props.onPress();
      await flush();
    });
    expect(api.updateAcpAccount).toHaveBeenCalledWith('gemini', 'a1', { auto: false });
  });

  it('reads each agent’s strategy from its own entry', async () => {
    seed([WORK, HOME]);
    putSettings({
      ...currentSettings()!,
      preferences: {
        ...currentSettings()!.preferences,
        accountStrategy: {
          ...currentSettings()!.preferences.accountStrategy,
          acp: { gemini: 'least-used' },
        },
      },
    });
    const r = await open();
    expect(get(r, 'strategy-acp-gemini-least-used').props.accessibilityState.selected).toBe(true);
  });

  it('renames, replaces a key, and removes an account after asking', async () => {
    seed([WORK]);
    vi.mocked(api.updateAcpAccount).mockResolvedValue(
      state([{ ...WORK, label: 'Office' }]) as never,
    );
    vi.mocked(api.replaceAcpKey).mockResolvedValue(state([{ ...WORK, last4: '2222' }]) as never);
    vi.mocked(api.removeAcpAccount).mockResolvedValue(state(undefined) as never);
    const r = await open();

    await pressMenuItem(r.root, 'account-acp-gemini-a1-menu', 'account-acp-gemini-a1-rename');
    await actAsync(() => get(r, 'account-acp-gemini-a1-rename-input').props.onChangeText('Office'));
    await actAsync(async () => {
      get(r, 'account-acp-gemini-a1-rename-submit').props.onPress();
      await flush();
    });
    expect(api.updateAcpAccount).toHaveBeenCalledWith('gemini', 'a1', { label: 'Office' });

    await pressMenuItem(r.root, 'account-acp-gemini-a1-menu', 'account-acp-gemini-a1-key');
    await actAsync(() => get(r, 'account-acp-gemini-a1-key-input').props.onChangeText(KEY));
    await actAsync(async () => {
      get(r, 'account-acp-gemini-a1-key-submit').props.onPress();
      await flush();
    });
    expect(api.replaceAcpKey).toHaveBeenCalledWith('gemini', 'a1', KEY);
    expect(textOf(get(r, 'account-acp-gemini-a1'))).toContain('ends 2222');

    await pressMenuItem(r.root, 'account-acp-gemini-a1-menu', 'account-acp-gemini-a1-remove');
    expect(api.removeAcpAccount).not.toHaveBeenCalled();
    await actAsync(async () => {
      __getLastAlert()
        ?.buttons?.find((b) => b.text === 'Remove')
        ?.onPress?.();
      await flush();
    });
    expect(api.removeAcpAccount).toHaveBeenCalledWith('gemini', 'a1');
    expect(query(r, 'accounts-empty-acp-gemini')).not.toBeNull();
  });
});
