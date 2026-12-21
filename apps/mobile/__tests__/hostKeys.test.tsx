// Settings → Connected services on mobile (design/settings-redesign; spec/02 § Provider keys,
// spec/15 § Settings tab). The account's provider keys, shared by every
// host — one status line each, never the value. Add/Replace takes a
// write-only value, Revoke asks first, and an organisation-level Anthropic key
// takes a workspace ID.

import { useUiStore } from '../src/stores/uiStore';
import { toastText } from './helpers/errorTitle';
import { usePresenceStore } from '@patch/client';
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
import { reportHost, resetHosts, seedSettings, putSettings } from './testUtils/settingsFixtures';
import { SettingsPageView } from '../src/components/settings/PageView';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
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
      setProviderKey: vi.fn(),
      revokeProviderKey: vi.fn(),
      setAnthropicWorkspace: vi.fn(),
    },
  };
});

const KEYS = [
  { id: 'gemini' as const, set: true, last4: 'WXYZ' },
  { id: 'openai' as const, set: false },
  { id: 'groq' as const, set: false },
];

/** The committed shared state a write answers with. */
function state(providerKeys = KEYS) {
  return {
    version: 2,
    settings: { ...DEFAULT_SHARED_SETTINGS },
    secrets: { claude: [], codex: [], providerKeys },
    hosts: [],
  };
}

const mounted: ReactTestRenderer[] = [];
async function openKeys(): Promise<ReactTestRenderer> {
  const r = renderRN(<SettingsPageView pageId="services" />);
  mounted.push(r);
  return r;
}
afterEach(() => {
  act(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
});

function pressAlertButton(text: string): Promise<void> {
  const button = __getLastAlert()?.buttons?.find((b) => b.text === text);
  if (!button) throw new Error(`no "${text}" button on the last alert`);
  return actAsync(() => button.onPress?.());
}

beforeEach(() => {
  useUiStore.setState({ errors: [] });
  vi.clearAllMocks();
  __clearLastAlert();
  resetHosts();
  seedSettings({
    shared: { version: 1, secrets: { claude: [], codex: [], providerKeys: KEYS }, hosts: [] },
  });
});

describe('mobile Settings → Connected services → provider keys (shared, spec/01 § Settings)', () => {
  it('lists every key with one status line — never the value', async () => {
    const r = await openKeys();
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Connected services');
    expect(textOf(findHost(r.root, byTestId('provider-key-gemini-status')))).toBe('Checking…');
    expect(textOf(findHost(r.root, byTestId('provider-key-openai-status')))).toBe('Not set');
    expect(queryHost(r.root, byTestId('provider-key-gemini-revoke'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('provider-key-openai-revoke'))).toBeNull();
  });

  it('says it is loading until the shared settings arrive', async () => {
    putSettings(null);
    const r = await openKeys();
    expect(queryHost(r.root, byTestId('services-loading'))).not.toBeNull();
  });

  it('never names a host or an environment, and offers no adopt', async () => {
    reportHost('h1', { hostName: 'laptop' });
    const r = await openKeys();
    expect(textOf(findHost(r.root, byTestId('provider-key-groq-status')))).toBe('Not set');
    expect(queryHost(r.root, byTestId('provider-key-groq-adopt'))).toBeNull();
  });

  it('Add sends the trimmed value from a secure field and settles on the answer', async () => {
    vi.mocked(api.setProviderKey).mockResolvedValue(
      state([KEYS[0]!, { id: 'openai', set: true, last4: '0000' }, KEYS[2]!]),
    );
    const r = await openKeys();
    await actAsync(() => findHost(r.root, byTestId('provider-key-openai-edit')).props.onPress());
    const input = findHost(r.root, byTestId('provider-key-openai-input'));
    expect(input.props.secureTextEntry).toBe(true);
    await actAsync(() => input.props.onChangeText('  sk-fake-000000000000  '));
    await actAsync(async () => {
      findHost(r.root, byTestId('provider-key-openai-save')).props.onPress();
      await flush();
    });
    expect(api.setProviderKey).toHaveBeenCalledWith('openai', 'sk-fake-000000000000');
    expect(queryHost(r.root, byTestId('provider-key-openai-input'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('provider-key-openai-status')))).toBe('Checking…');
  });

  it('a refusal says the server’s own sentence, and keeps the form open', async () => {
    vi.mocked(api.setProviderKey).mockRejectedValue(
      new ApiError(400, 'invalid_value', { message: 'A key must be at least 16 characters' }),
    );
    const r = await openKeys();
    await actAsync(() => findHost(r.root, byTestId('provider-key-openai-edit')).props.onPress());
    await actAsync(() =>
      findHost(r.root, byTestId('provider-key-openai-input')).props.onChangeText('short'),
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('provider-key-openai-save')).props.onPress();
      await flush();
    });
    expect(useUiStore.getState().errors.map(toastText).join(' ')).toContain(
      'A key must be at least 16 characters',
    );
    expect(queryHost(r.root, byTestId('provider-key-openai-input'))).not.toBeNull();
  });

  it('Revoke asks first; Cancel does nothing, Revoke deletes', async () => {
    vi.mocked(api.revokeProviderKey).mockResolvedValue(
      state([{ id: 'gemini', set: false }, KEYS[1]!, KEYS[2]!]),
    );
    const r = await openKeys();
    await actAsync(() => findHost(r.root, byTestId('provider-key-gemini-revoke')).props.onPress());
    await pressAlertButton('Cancel');
    expect(api.revokeProviderKey).not.toHaveBeenCalled();
    await actAsync(() => findHost(r.root, byTestId('provider-key-gemini-revoke')).props.onPress());
    await pressAlertButton('Revoke');
    await flush();
    expect(api.revokeProviderKey).toHaveBeenCalledWith('gemini');
  });

  it('says what the check found, and takes a workspace ID for a key that needs one', async () => {
    const at = '2026-12-04T10:00:00Z';
    seedSettings({
      shared: {
        version: 1,
        secrets: {
          claude: [],
          codex: [],
          providerKeys: [
            { id: 'groq', set: true, check: { status: 'ok', checkedAt: at } },
            {
              id: 'anthropic',
              set: true,
              check: { status: 'rejected', needsWorkspace: true, checkedAt: at },
            },
          ],
        },
        hosts: [],
      },
    });
    vi.mocked(api.setAnthropicWorkspace).mockResolvedValue(
      state([
        {
          id: 'anthropic',
          set: true,
          workspaceId: 'wrkspc_01ab',
          check: { status: 'ok', checkedAt: at },
        },
      ]),
    );
    const r = await openKeys();
    expect(textOf(findHost(r.root, byTestId('provider-key-groq-status')))).toBe('Working');
    expect(textOf(findHost(r.root, byTestId('provider-key-anthropic-status')))).toBe(
      'This key needs a workspace. Add its ID.',
    );
    expect(queryHost(r.root, byTestId('provider-key-groq-workspace-edit'))).toBeNull();
    await actAsync(() =>
      findHost(r.root, byTestId('provider-key-anthropic-workspace-edit')).props.onPress(),
    );
    const input = findHost(r.root, byTestId('provider-key-anthropic-workspace-input'));
    expect(input.props.placeholder).toBe('wrkspc_…');
    await actAsync(() => input.props.onChangeText(' wrkspc_01ab '));
    await actAsync(async () => {
      findHost(r.root, byTestId('provider-key-anthropic-workspace-save')).props.onPress();
      await flush();
    });
    expect(api.setAnthropicWorkspace).toHaveBeenCalledWith('wrkspc_01ab');
    expect(textOf(findHost(r.root, byTestId('provider-key-anthropic-status')))).toBe('Working');
  });

  it('Cancel closes the form and sends nothing', async () => {
    const r = await openKeys();
    await actAsync(() => findHost(r.root, byTestId('provider-key-openai-edit')).props.onPress());
    await actAsync(() => findHost(r.root, byTestId('provider-key-openai-cancel')).props.onPress());
    expect(queryHost(r.root, byTestId('provider-key-openai-input'))).toBeNull();
    expect(api.setProviderKey).not.toHaveBeenCalled();
  });

  it('is unpressable while the link to the server is down, and not while a host is', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    const r = await openKeys();
    expect(findHost(r.root, byTestId('provider-key-openai-edit')).props.disabled).toBe(true);
    await actAsync(() => usePresenceStore.setState({ connection: 'connected' }));
    expect(findHost(r.root, byTestId('provider-key-openai-edit')).props.disabled).toBe(false);
  });
});
