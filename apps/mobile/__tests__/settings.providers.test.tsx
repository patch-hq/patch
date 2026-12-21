// Settings → Providers on mobile (spec/10 § Backend credentials, spec/01 §
// Settings): one card per provider, drawn the same way: accounts ranked when
// there is more than one, the strategy that picks among them, each account's
// freshest usage reading from any host, one Add account. Every change is a
// server write that settles on the committed shared state.

import { usePresenceStore, usePreferencesStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { bedrockMonth, DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { lightColors } from '../src/lib/theme';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { useUiStore } from '../src/stores/uiStore';
import { toastText } from './helpers/errorTitle';
import { api } from '../src/api/rest';
import {
  pressMenuItem,
  reportHost,
  resetHosts,
  seedSettings,
  putSettings,
} from './testUtils/settingsFixtures';
import { SettingsPageView } from '../src/components/settings/PageView';

const send = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: vi.fn(() => ({ send })) }));
vi.mock('../src/api/rest', () => ({
  api: {
    setPreferences: vi.fn(),
    addAccount: vi.fn(),
    updateAccount: vi.fn(),
    addAcpAccount: vi.fn(),
    replaceAcpKey: vi.fn(),
    removeAcpAccount: vi.fn(),
    orderAcpAccounts: vi.fn(),
    setAcpStrategy: vi.fn(),
    updateAcpAccount: vi.fn(),
    removeAccount: vi.fn(),
    orderAccounts: vi.fn(),
    setAccountStrategy: vi.fn(),
    chatgptSignInStart: vi.fn(),
    chatgptSignInStatus: vi.fn(),
    chatgptSignInCancel: vi.fn(),
    claudeSignInStart: vi.fn(),
    claudeSignInComplete: vi.fn(),
  },
}));

const WORK = {
  id: 'a',
  label: 'work',
  connected: true,
  email: 'work@example.com',
  organizationId: 'org-a',
  state: { state: 'ready' as const },
};
const PERSONAL = {
  id: 'b',
  label: 'personal',
  connected: false,
  state: { state: 'signed_out' as const },
};

function shared(claude = [WORK, PERSONAL], strategy: 'priority' | 'round-robin' = 'priority') {
  return {
    version: 2,
    settings: {
      ...DEFAULT_SHARED_SETTINGS,
      accountStrategy: { claude: strategy, codex: 'priority' as const },
    },
    secrets: { claude, codex: [], providerKeys: [] },
    hosts: [],
  };
}

const mounted: ReactTestRenderer[] = [];
async function render(): Promise<ReactTestRenderer> {
  const r = renderRN(<SettingsPageView pageId="providers" />);
  mounted.push(r);
  await flush();
  return r;
}
const get = (r: ReactTestRenderer, id: string) => findHost(r.root, byTestId(id));
const query = (r: ReactTestRenderer, id: string) => queryHost(r.root, byTestId(id));

beforeEach(() => {
  useUiStore.setState({ errors: [] });
  vi.clearAllMocks();
  __clearLastAlert();
  resetHosts();
  seedSettings({
    shared: {
      version: 1,
      secrets: { claude: [WORK, PERSONAL], codex: [], providerKeys: [] },
      hosts: [],
    },
  });
});
afterEach(() => {
  act(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
});

describe('mobile Settings → Providers — the shared accounts', () => {
  it('lists the accounts in order, with no host switcher', async () => {
    const r = await render();
    expect(textOf(get(r, 'account-claude-code-a'))).toContain('work');
    expect(textOf(get(r, 'account-claude-code-a'))).toContain('work@example.com');
    expect(textOf(get(r, 'account-claude-code-a'))).not.toContain('Ready');
    expect(query(r, 'account-claude-code-a-state')).toBeNull();
    expect(textOf(get(r, 'account-claude-code-b-state'))).toContain('Signed out');
    expect(query(r, 'host-switcher')).toBeNull();
  });

  it('says so while settings have not loaded, and when there are no accounts', async () => {
    putSettings(null);
    const r1 = await render();
    expect(query(r1, 'providers-loading')).not.toBeNull();
    usePreferencesStore.setState({ error: 'no answer from the server after 10s' });
    const rErr = await render();
    expect(textOf(get(rErr, 'providers-error'))).toContain('no answer from the server');
    expect(query(rErr, 'providers-loading')).toBeNull();
    putSettings(null);
    seedSettings();
    const r2 = await render();
    expect(textOf(get(r2, 'accounts-empty-codex'))).toContain('No accounts');
  });

  it('shows the freshest usage reading any host took', async () => {
    reportHost('h1', { hostName: 'hetzner' });
    reportHost('h2', { hostName: 'mac', runsManager: false });
    const report = (hostId: string, utilization: number, at: number) =>
      usePresenceStore.getState().setHostAccount({
        type: 'host.account',
        hostId,
        backendId: 'claude-code',
        connected: true,
        accountEmail: null,
        accounts: [
          {
            id: 'a',
            label: 'work',
            connected: true,
            accountEmail: null,
            usage: { at, session: { status: 'allowed', utilization } },
          },
        ],
      });
    report('h1', 0.1, 1_000);
    report('h2', 0.7, 2_000);
    const r = await render();
    expect(textOf(get(r, 'account-claude-code-a'))).not.toMatch(/mac|hetzner|\bread on\b/);
    expect(textOf(get(r, 'account-claude-code-a-usage-session'))).toContain('70%');
  });

  it('writes a new strategy to the server and shows the answer', async () => {
    vi.mocked(api.setAccountStrategy).mockResolvedValue(shared(undefined, 'round-robin'));
    const r = await render();
    expect(get(r, 'strategy-claude-code-priority').props.accessibilityState.selected).toBe(true);
    await actAsync(async () => {
      get(r, 'strategy-claude-code-round-robin').props.onPress();
      await flush();
    });
    expect(api.setAccountStrategy).toHaveBeenCalledWith('claude-code', 'round-robin');
    expect(get(r, 'strategy-claude-code-round-robin').props.accessibilityState.selected).toBe(true);
  });

  it('moves an account down, and settles on the server’s order', async () => {
    vi.mocked(api.orderAccounts).mockResolvedValue(shared([PERSONAL, WORK]));
    const r = await render();
    await pressMenuItem(r.root, 'account-claude-code-a-menu', 'account-claude-code-a-down');
    await flush();
    expect(api.orderAccounts).toHaveBeenCalledWith('claude-code', ['b', 'a']);
  });

  it('has no Sign out: an account is signed in again or removed, and Remove asks first', async () => {
    vi.mocked(api.removeAccount).mockResolvedValue(shared([PERSONAL]));
    const r = await render();
    await actAsync(() => get(r, 'account-claude-code-a-menu').props.onPress());
    expect(query(r, 'account-claude-code-a-disconnect')).toBeNull();
    await actAsync(() => get(r, 'account-claude-code-a-remove').props.onPress());
    expect(api.removeAccount).not.toHaveBeenCalled();
    await actAsync(async () => {
      __getLastAlert()!.buttons!.find((b) => b.text === 'Remove')!.onPress!();
      await flush();
    });
    expect(api.removeAccount).toHaveBeenCalledWith('claude-code', 'a');
  });
  it('adds a Claude account from an API key, and says a refusal in the server’s words', async () => {
    vi.mocked(api.addAccount).mockRejectedValue(
      Object.assign(new Error('HTTP 400'), {
        body: { message: 'Anthropic rejected this key (HTTP 401)' },
      }),
    );
    const r = await render();
    await pressMenuItem(
      r.root,
      'add-account-claude-code',
      'add-account-claude-code-claude-api-key',
    );
    const input = get(r, 'add-claude-api-key-input');
    expect(input.props.secureTextEntry).toBe(true);
    await actAsync(() => input.props.onChangeText(' sk-ant-api03-x '));
    await actAsync(async () => {
      get(r, 'add-claude-api-key-submit').props.onPress();
      await flush();
    });
    expect(api.addAccount).toHaveBeenCalledWith('claude-code', { apiKey: 'sk-ant-api03-x' });
    expect(useUiStore.getState().errors.map(toastText).join(' ')).toContain(
      'Anthropic rejected this key (HTTP 401)',
    );
    expect(query(r, 'add-claude-api-key-input')).not.toBeNull();
  });
  it('names no host anywhere on the page, and has no per-host login or refresh action', async () => {
    reportHost('h1', { hostName: 'hetzner' });
    reportHost('h2', { hostName: 'mac' });
    const r = await render();
    expect(query(r, 'adopt-claude-h1')).toBeNull();
    expect(query(r, 'adopt-claude-h2')).toBeNull();
    const all = textOf(r.root);
    expect(all).not.toMatch(/hetzner|netcup|\bmac\b|Use the login on/i);
    await actAsync(() => get(r, 'account-claude-code-a-menu').props.onPress());
    expect(query(r, 'account-claude-code-a-refresh')).toBeNull();
  });

  it('offers each account only the actions that fit it, with one line saying what they do', async () => {
    const r = await render();
    await actAsync(() => get(r, 'account-claude-code-a-menu').props.onPress());
    expect(textOf(get(r, 'account-claude-code-a-rename'))).toContain('Rename');
    expect(textOf(get(r, 'account-claude-code-a-connect'))).toContain('Sign in again');
    expect(textOf(get(r, 'account-claude-code-a-connect'))).toContain('in your browser');
    expect(textOf(get(r, 'account-claude-code-a-remove'))).toContain(
      'Forget this account everywhere',
    );
    expect(query(r, 'account-claude-code-a-key')).toBeNull();
  });
  it('renames an account from an inline field', async () => {
    vi.mocked(api.updateAccount).mockResolvedValue(
      shared([{ ...WORK, label: 'office' }, PERSONAL]),
    );
    const r = await render();
    await pressMenuItem(r.root, 'account-claude-code-a-menu', 'account-claude-code-a-rename');
    await actAsync(() =>
      get(r, 'account-claude-code-a-rename-input').props.onChangeText(' office '),
    );
    await actAsync(async () => {
      get(r, 'account-claude-code-a-rename-submit').props.onPress();
      await flush();
    });
    expect(api.updateAccount).toHaveBeenCalledWith('claude-code', 'a', { label: 'office' });
  });

  it('draws Extra usage only when it is on, and a full bar in the warning colour', async () => {
    reportHost('h1', { hostName: 'hetzner' });
    const report = (usage: object) =>
      usePresenceStore.getState().setHostAccount({
        type: 'host.account',
        hostId: 'h1',
        backendId: 'claude-code',
        connected: true,
        accountEmail: null,
        accounts: [
          {
            id: 'a',
            label: 'work',
            connected: true,
            accountEmail: null,
            usage: { at: 1_000, ...usage },
          },
        ],
      });
    report({
      session: { status: 'allowed', utilization: 1 },
      overage: { status: 'rejected', disabledReason: 'org_level_disabled_until' },
    });
    const r = await render();
    expect(query(r, 'account-claude-code-a-usage-overage')).toBeNull();
    expect(query(r, 'account-claude-code-a-usage-week')).toBeNull();
    const fill = (id: string) =>
      findHost(
        get(r, id),
        (i) =>
          i.props.style?.backgroundColor !== undefined &&
          i.props.style?.height === 5 &&
          i.props.style?.width !== undefined,
      );
    expect(fill('account-claude-code-a-usage-session').props.style.backgroundColor).toBe(
      lightColors.waiting,
    );
    act(() => r.unmount());
    report({
      session: { status: 'allowed', utilization: 0.2 },
      overage: { status: 'allowed', utilization: 0.1 },
    });
    const r2 = await render();
    expect(textOf(get(r2, 'account-claude-code-a-usage-overage'))).toContain('Extra usage');
  });
  it('shows the strategy only where there is more than one account to choose between', async () => {
    const r = await render();
    expect(textOf(get(r, 'strategy-claude-code-hint'))).toContain('still has allowance');
    expect(get(r, 'strategy-claude-code-least-used').props.accessibilityHint).toContain(
      'most allowance',
    );
    seedClaude([WORK]);
    const r2 = await render();
    expect(query(r2, 'strategy-row-claude-code')).toBeNull();
    expect(query(r2, 'accounts-head-claude-code')).toBeNull();
  });
  it('draws Claude and ChatGPT as cards of the same shape, each with one Add account', async () => {
    const r = await render();
    for (const id of ['claude-code', 'codex']) {
      expect(query(r, `settings-provider-${id}`)).not.toBeNull();
      expect(query(r, `add-account-${id}`)).not.toBeNull();
    }
  });
  it('signs in to ChatGPT through the server with no host online, and shows the code', async () => {
    vi.mocked(api.chatgptSignInStart).mockResolvedValue({
      signInId: 's1',
      userCode: 'ABCD-1234',
      url: 'https://auth.openai.com/codex/device',
      intervalSeconds: 60,
      expiresAt: Date.now() + 900_000,
    });
    const r = await render();
    expect(query(r, 'chatgpt-no-host')).toBeNull();
    await pressMenuItem(r.root, 'add-account-codex', 'add-account-codex-chatgpt-subscription');
    await actAsync(() => get(r, 'chatgpt-signin').props.onPress());
    expect(api.chatgptSignInStart).toHaveBeenCalledWith({});
    expect(send).not.toHaveBeenCalled();
    expect(textOf(get(r, 'chatgpt-login-code'))).toBe('ABCD-1234');
    expect(query(r, 'chatgpt-login-cancel')).not.toBeNull();
  });

  it('offers Claude subscription, an API key and Bedrock from the one Add account', async () => {
    const r = await render();
    await actAsync(() => get(r, 'add-account-claude-code').props.onPress());
    for (const c of ['claude-subscription', 'claude-api-key', 'bedrock']) {
      expect(query(r, `add-account-claude-code-${c}`)).not.toBeNull();
    }
  });
  it('no longer carries the limit setting: it is under Agent behaviour', async () => {
    const r = await render();
    expect(query(r, 'auto-resume-rate-limit')).toBeNull();
    expect(query(r, 'limit-behaviour-other_account')).toBeNull();
  });

  it('no longer carries the chat title and summary toggles', async () => {
    const r = await render();
    expect(query(r, 'title-generation')).toBeNull();
    expect(query(r, 'status-generation')).toBeNull();
  });
});

// Claude on Amazon Bedrock accounts and the Auto flag (spec/10 § Settings,
// § Choosing an account; design/bedrock-accounts).

const BEDROCK = {
  hostId: 'h1',
  awsProfile: 'work-bedrock',
  awsRegion: 'eu-west-2',
  regionPrefix: 'eu' as const,
  monthlyCapUsd: 100,
  spentUsd: 18.42,
  spentMonth: bedrockMonth(Date.now()),
};
const WORK_AWS = {
  id: 'w',
  label: 'Work Bedrock',
  connected: true,
  auto: false,
  state: { state: 'ready' as const },
  bedrock: BEDROCK,
};
const CLIENT_AWS = {
  id: 'x',
  label: 'Client X',
  connected: false,
  auto: false,
  state: { state: 'signed_out' as const },
  bedrock: { ...BEDROCK, hostId: 'h2', awsProfile: 'client-x', awsRegion: 'us-east-1' },
};

function seedClaude(claude: unknown[]): void {
  seedSettings({
    shared: {
      version: 1,
      secrets: { claude: claude as never, codex: [], providerKeys: [] },
      hosts: [],
    },
  });
}

describe('mobile Settings → Providers — Bedrock accounts and Auto', () => {
  it('draws a Bedrock row with its tag and labelled Host, AWS profile, Region, Monthly and Spent lines', async () => {
    reportHost('h1', { hostName: 'mac-mini', awsProfiles: [] });
    seedClaude([WORK, WORK_AWS]);
    const r = await render();
    expect(textOf(get(r, 'account-claude-code-w-tag'))).toBe('Bedrock');
    const lines = (id: string) => textOf(get(r, `account-claude-code-w-bedrock-${id}`));
    expect(lines('host')).toBe('Hostmac-mini');
    expect(lines('profile')).toBe('AWS profilework-bedrock');
    expect(lines('region')).toContain('eu-west-2');
    expect(lines('monthly')).toMatch(/Monthly18% · resets [A-Z][a-z]{2} 1$/);
    expect(lines('spent')).toBe('Spent$18.42 of $100 cap · estimated');
    // Never a subscription's usage bars or a probe's "not read yet".
    expect(query(r, 'account-claude-code-w-usage')).toBeNull();
  });

  it('a signed-out profile reads AWS sign-in expired in place of the spend lines', async () => {
    seedClaude([WORK, CLIENT_AWS]);
    const r = await render();
    expect(textOf(get(r, 'account-claude-code-x-bedrock-status'))).toBe(
      'StatusAWS sign-in expired',
    );
    expect(query(r, 'account-claude-code-x-bedrock-monthly')).toBeNull();
    expect(query(r, 'account-claude-code-x-bedrock-spent')).toBeNull();
  });

  it('a Bedrock row’s ⋯ offers Edit and Remove with no detail lines, and no sign-in', async () => {
    seedClaude([WORK, WORK_AWS]);
    const r = await render();
    await actAsync(() => get(r, 'account-claude-code-w-menu').props.onPress());
    expect(textOf(get(r, 'account-claude-code-w-edit'))).toBe('Edit');
    expect(textOf(get(r, 'account-claude-code-w-remove'))).toBe('Remove');
    expect(query(r, 'account-claude-code-w-connect')).toBeNull();
    // Out of the order: no rank to move.
    expect(query(r, 'account-claude-code-w-up')).toBeNull();
  });

  it('every Claude row starts with its Auto box; unticked rows sit last, unranked', async () => {
    seedClaude([WORK_AWS, WORK, PERSONAL]);
    const r = await render();
    expect(textOf(get(r, 'accounts-head-claude-code'))).toBe('AutoAccount');
    const order = r.root
      .findAll(
        (i) =>
          typeof i.type === 'string' && /^account-claude-code-[a-z]$/.test(i.props.testID ?? ''),
      )
      .map((i) => i.props.testID);
    expect(order).toEqual([
      'account-claude-code-a',
      'account-claude-code-b',
      'account-claude-code-w',
    ]);
    expect(get(r, 'account-claude-code-a-auto').props.accessibilityState.checked).toBe(true);
    expect(get(r, 'account-claude-code-w-auto').props.accessibilityState.checked).toBe(false);
    // ChatGPT accounts carry no Auto flag.
    expect(query(r, 'accounts-head-codex')).toBeNull();
  });

  it('ticking Auto writes it to the server', async () => {
    vi.mocked(api.updateAccount).mockResolvedValue(shared([WORK, { ...PERSONAL, auto: false }]));
    const r = await render();
    await actAsync(async () => {
      get(r, 'account-claude-code-b-auto').props.onPress();
      await flush();
    });
    expect(api.updateAccount).toHaveBeenCalledWith('claude-code', 'b', { auto: false });
  });

  it('moving a ranked account sends every account, the unranked ones last', async () => {
    vi.mocked(api.orderAccounts).mockResolvedValue(shared([PERSONAL, WORK]));
    seedClaude([WORK_AWS, WORK, PERSONAL]);
    const r = await render();
    await pressMenuItem(r.root, 'account-claude-code-a-menu', 'account-claude-code-a-down');
    await flush();
    expect(api.orderAccounts).toHaveBeenCalledWith('claude-code', ['b', 'a', 'w']);
  });

  it('adds a Bedrock account: host and profile pills, the profile’s region, auto off', async () => {
    reportHost('h1', {
      hostName: 'mac-mini',
      awsProfiles: [{ name: 'default' }, { name: 'work-bedrock', region: 'eu-west-2' }],
    });
    reportHost('h2', { hostName: 'old-host' }); // reports no awsProfiles: runs no Bedrock
    vi.mocked(api.addAccount).mockResolvedValue(shared([WORK, PERSONAL]));
    const r = await render();
    await pressMenuItem(r.root, 'add-account-claude-code', 'add-account-claude-code-bedrock');
    expect(query(r, 'bedrock-form-host-h2')).toBeNull();
    // The one host that runs Bedrock is chosen already.
    expect(get(r, 'bedrock-form-host-h1').props.accessibilityState.selected).toBe(true);
    expect(get(r, 'bedrock-form-submit').props.disabled).toBe(true);
    await actAsync(() => get(r, 'bedrock-form-name').props.onChangeText('Work Bedrock'));
    await actAsync(() => get(r, 'bedrock-form-profile-work-bedrock').props.onPress());
    expect(get(r, 'bedrock-form-region').props.value).toBe('eu-west-2');
    expect(textOf(get(r, 'bedrock-form-prefix-auto'))).toBe('Auto (EU)');
    expect(textOf(get(r, 'bedrock-form-prefix-jp'))).toBe('Japan');
    expect(get(r, 'bedrock-form-auto').props.accessibilityState.checked).toBe(false);
    await actAsync(() => get(r, 'bedrock-form-cap').props.onChangeText('100'));
    await actAsync(async () => {
      get(r, 'bedrock-form-submit').props.onPress();
      await flush();
    });
    expect(api.addAccount).toHaveBeenCalledWith('claude-code', {
      bedrock: {
        label: 'Work Bedrock',
        hostId: 'h1',
        awsProfile: 'work-bedrock',
        awsRegion: 'eu-west-2',
        regionPrefix: 'auto',
        monthlyCapUsd: 100,
        auto: false,
      },
    });
    expect(query(r, 'bedrock-form')).toBeNull();
  });

  it('says a refused Bedrock account in the server’s words and keeps the form', async () => {
    reportHost('h1', {
      hostName: 'mac-mini',
      awsProfiles: [{ name: 'work', region: 'eu-west-2' }],
    });
    vi.mocked(api.addAccount).mockRejectedValue(
      Object.assign(new Error('HTTP 409'), { body: { message: 'mac-mini is offline' } }),
    );
    const r = await render();
    await pressMenuItem(r.root, 'add-account-claude-code', 'add-account-claude-code-bedrock');
    await actAsync(() => get(r, 'bedrock-form-name').props.onChangeText('Work'));
    await actAsync(() => get(r, 'bedrock-form-profile-work').props.onPress());
    await actAsync(() => get(r, 'bedrock-form-cap').props.onChangeText('$50'));
    await actAsync(async () => {
      get(r, 'bedrock-form-submit').props.onPress();
      await flush();
    });
    expect(useUiStore.getState().errors.map(toastText).join(' ')).toContain('mac-mini is offline');
    expect(query(r, 'bedrock-form')).not.toBeNull();
  });

  it('Edit opens the form filled in and sends only what changed', async () => {
    reportHost('h1', { hostName: 'mac-mini', awsProfiles: [{ name: 'work-bedrock' }] });
    seedClaude([WORK, WORK_AWS]);
    vi.mocked(api.updateAccount).mockResolvedValue(shared([WORK]));
    const r = await render();
    await pressMenuItem(r.root, 'account-claude-code-w-menu', 'account-claude-code-w-edit');
    const form = 'account-claude-code-w-form';
    expect(get(r, `${form}-name`).props.value).toBe('Work Bedrock');
    expect(get(r, `${form}-cap`).props.value).toBe('100');
    expect(get(r, `${form}-prefix-eu`).props.accessibilityState.selected).toBe(true);
    // Auto lives on the row only; the edit form carries no second copy.
    expect(query(r, `${form}-auto`)).toBeNull();
    await actAsync(() => get(r, `${form}-cap`).props.onChangeText('250'));
    await actAsync(async () => {
      get(r, `${form}-submit`).props.onPress();
      await flush();
    });
    expect(api.updateAccount).toHaveBeenCalledWith('claude-code', 'w', { monthlyCapUsd: 250 });
  });
});
