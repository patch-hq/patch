// Settings → Providers (spec/10 § Backend credentials): one card per provider,
// drawn the same way from one fixture each — Claude, ChatGPT and Gemini (an ACP
// agent that takes a key). Accounts are shared settings: every change is a
// server write that settles on the committed state, and a host only supplies
// each account's usage reading.

import type { SharedState } from '@patch/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { api } from '../api/rest.js';
import { setActiveWs } from '../api/ws.js';
import { makeFetch, renderSettings, resetSettingsState } from './settingsHarness.js';
import { loadShared } from './sharedHelpers.js';
import { reportAccounts, reportHost } from './presenceHelpers.js';

/** The accounts of one provider, the strategy call that ranks them, and how it is rewritten. */
interface Fixture {
  key: string;
  name: string;
  /** The shared secrets holding `n` accounts of this provider. */
  secrets: (n: number, over?: Record<string, unknown>) => Record<string, unknown>;
  /** Spies on the provider's writes, each answering with the state the page drew. */
  strategy: (state: SharedState) => Spy;
  order: (state: SharedState) => Spy;
  update: (state: SharedState) => Spy;
  remove: (state: SharedState) => Spy;
  /** Choices in the Add account menu; one is added to directly. */
  choices: number;
  hostBackend: string;
}

const account = (i: number, over: Record<string, unknown> = {}) => ({
  id: `a${i}`,
  label: `acct ${i}`,
  connected: true,
  state: { state: 'ready' as const },
  ...over,
});

type Spy = ReturnType<typeof vi.fn>;

const spy = (target: object, method: string, state: SharedState): Spy =>
  vi.spyOn(target as never, method as never).mockResolvedValue(state as never) as unknown as Spy;

const FIXTURES: Fixture[] = [
  {
    key: 'claude-code',
    name: 'Claude',
    secrets: (n, over) => ({
      claude: Array.from({ length: n }, (_, i) =>
        account(i, { organizationId: `org-${i}`, ...over }),
      ),
    }),
    strategy: (st) => spy(api, 'setAccountStrategy', st),
    order: (st) => spy(api, 'orderAccounts', st),
    update: (st) => spy(api, 'updateAccount', st),
    remove: (st) => spy(api, 'removeAccount', st),
    choices: 3,
    hostBackend: 'claude-code',
  },
  {
    key: 'codex',
    name: 'ChatGPT',
    secrets: (n, over) => ({
      codex: Array.from({ length: n }, (_, i) => account(i, { kind: 'chatgpt', ...over })),
    }),
    strategy: (st) => spy(api, 'setAccountStrategy', st),
    order: (st) => spy(api, 'orderAccounts', st),
    update: (st) => spy(api, 'updateAccount', st),
    remove: (st) => spy(api, 'removeAccount', st),
    choices: 2,
    hostBackend: 'codex',
  },
  {
    key: 'acp-gemini',
    name: 'Gemini',
    secrets: (n, over) => ({
      acp: Array.from({ length: n }, (_, i) => ({
        id: `a${i}`,
        agentId: 'gemini',
        label: `acct ${i}`,
        last4: '1234',
        state: { state: 'ready' as const },
        ...over,
      })),
    }),
    strategy: (st) => spy(api, 'setAcpStrategy', st),
    order: (st) => spy(api, 'orderAcpAccounts', st),
    update: (st) => spy(api, 'updateAcpAccount', st),
    remove: (st) => spy(api, 'removeAcpAccount', st),
    choices: 1,
    hostBackend: 'acp',
  },
];

beforeEach(() => {
  resetSettingsState();
  vi.stubGlobal('fetch', makeFetch());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

const card = (key: string): HTMLElement => screen.getByTestId(`settings-provider-${key}`);

function openMenu(key: string, accountId: string): void {
  fireEvent.click(screen.getByTestId(`account-menu-${key}-${accountId}`));
}

function drawn(secrets: Record<string, unknown>): SharedState {
  const state = loadShared({ secrets: secrets as never });
  renderSettings('/settings/providers');
  return state;
}

describe('Settings → Providers', () => {
  it('says it is loading until the shared settings arrive', () => {
    renderSettings('/settings/providers');
    expect(screen.getAllByTestId('accounts-loading').length).toBeGreaterThan(0);
  });

  it('draws a card for Claude, ChatGPT and each ACP agent that takes a key, in that order', () => {
    drawn({});
    const keys = Array.from(document.querySelectorAll('[data-testid^="settings-provider-"]')).map(
      (el) => el.getAttribute('data-testid'),
    );
    expect(keys.slice(0, 3)).toEqual([
      'settings-provider-claude-code',
      'settings-provider-codex',
      'settings-provider-acp-gemini',
    ]);
  });

  describe.each(FIXTURES)('$name', (f) => {
    it('has no accounts to start with, and one Add account button', () => {
      drawn({});
      expect(within(card(f.key)).getByTestId(`accounts-empty-${f.key}`)).toHaveTextContent(
        'No accounts',
      );
      expect(within(card(f.key)).getAllByRole('button', { name: 'Add account' })).toHaveLength(1);
    });

    it('draws one account plainly: no strategy, order or Auto box', () => {
      drawn(f.secrets(1));
      const c = within(card(f.key));
      expect(c.getByTestId(`account-${f.key}-a0`)).toHaveTextContent('acct 0');
      expect(c.queryByTestId(`strategy-row-${f.key}`)).toBeNull();
      expect(c.queryByTestId(`accounts-head-${f.key}`)).toBeNull();
      expect(c.queryByTestId(`account-auto-${f.key}-a0`)).toBeNull();
      expect(c.queryByTestId(`accounts-rank-${f.key}-handle-a0`)).toBeNull();
    });

    it('ranks several, with the strategy that picks among them and an Auto box each', () => {
      drawn(f.secrets(3));
      const c = within(card(f.key));
      expect(c.getByTestId(`strategy-row-${f.key}`)).toBeInTheDocument();
      expect(c.getByTestId(`accounts-head-${f.key}`)).toBeInTheDocument();
      for (const i of [0, 1, 2]) {
        expect(c.getByTestId(`account-auto-${f.key}-a${i}`)).toBeChecked();
        expect(c.getByTestId(`accounts-rank-${f.key}-handle-a${i}`)).toBeInTheDocument();
      }
    });

    it('writes a strategy, an order change and Auto through the provider’s own calls', async () => {
      const state = drawn(f.secrets(2));
      const strategy = f.strategy(state);
      const update = f.update(state);
      fireEvent.click(within(screen.getByTestId(`strategy-${f.key}`)).getByText('Round robin'));
      await waitFor(() => expect(strategy).toHaveBeenCalled());
      expect(strategy.mock.calls[0]).toContain('round-robin');
      fireEvent.click(screen.getByTestId(`account-auto-${f.key}-a1`));
      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0]).toContainEqual({ auto: false });
    });

    it('sends the whole order when one is dragged, those out of it last', async () => {
      const order = f.order(drawn(f.secrets(3)));
      const handle = screen.getByTestId(`accounts-rank-${f.key}-handle-a0`);
      fireEvent.keyDown(handle, { key: 'ArrowDown' });
      await waitFor(() => expect(order).toHaveBeenCalled());
      expect(order.mock.calls[0]?.at(-1)).toEqual(['a1', 'a0', 'a2']);
    });

    it('keeps an account that is out of the order after the ranked ones, with no handle or rank', () => {
      drawn({ ...f.secrets(1), ...mix(f, 2) });
      const c = within(card(f.key));
      expect(c.getByTestId(`account-auto-${f.key}-a1`)).not.toBeChecked();
      expect(c.queryByTestId(`accounts-rank-${f.key}-handle-a1`)).toBeNull();
    });

    it('offers rename and remove, never sign out, and writes them through the provider', async () => {
      const state = drawn(f.secrets(1));
      const update = f.update(state);
      const remove = f.remove(state);
      openMenu(f.key, 'a0');
      expect(screen.getByTestId(`account-rename-${f.key}-a0`)).toBeInTheDocument();
      expect(screen.queryByText(/sign out/i)).toBeNull();
      fireEvent.click(screen.getByTestId(`account-remove-${f.key}-a0`));
      fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(remove).toHaveBeenCalled());
      expect(update).not.toHaveBeenCalled();
    });

    it('says nothing about an account that can run', () => {
      drawn(f.secrets(2));
      expect(screen.queryByTestId(`account-state-${f.key}-a0`)).toBeNull();
    });

    it('says why an account cannot run', () => {
      drawn(f.secrets(1, { state: { state: 'out', message: 'no credit' } }));
      expect(screen.getByTestId(`account-state-${f.key}-a0`)).toHaveTextContent('Out of credit');
    });

    it('starts the add straight away with one choice, and offers a menu with several', () => {
      drawn({});
      const add = within(card(f.key)).getByRole('button', { name: 'Add account' });
      fireEvent.click(add);
      if (f.choices === 1) {
        expect(screen.getByTestId(`add-acp-gemini-form`)).toBeInTheDocument();
      } else {
        expect(screen.getByTestId(`add-account-${f.key}-open`).children).toHaveLength(f.choices);
      }
    });
  });

  it('shows the freshest usage reading any host has taken, and names no host', () => {
    loadShared({ secrets: { claude: [account(0)] } as never });
    reportHost('d1', { hostName: 'hetzner' });
    reportHost('d2', { hostName: 'mac', runsManager: false });
    const at = (t: number, u: number) => ({
      at: t,
      session: { status: 'allowed' as const, utilization: u },
    });
    reportAccounts('d1', [{ id: 'a0', label: 'acct 0', connected: true, usage: at(1_000, 0.1) }]);
    reportAccounts('d2', [{ id: 'a0', label: 'acct 0', connected: true, usage: at(2_000, 0.7) }]);
    renderSettings('/settings/providers');
    expect(screen.getByTestId('account-usage-session-claude-code-a0')).toHaveTextContent('70%');
    expect(screen.getByTestId('account-claude-code-a0')).not.toHaveTextContent(/hetzner|mac/);
    expect(screen.getByTestId('account-usage-claude-code-a0-read-at')).toHaveTextContent('Updated');
  });

  it('draws extra usage only when it is on', () => {
    loadShared({ secrets: { claude: [account(0)] } as never });
    reportHost('d1', { hostName: 'hetzner' });
    const session = { status: 'allowed' as const, utilization: 0.1 };
    reportAccounts('d1', [
      {
        id: 'a0',
        label: 'acct 0',
        connected: true,
        usage: {
          at: 1,
          session,
          overage: { status: 'rejected', disabledReason: 'org_level_disabled_until' },
        },
      },
    ]);
    renderSettings('/settings/providers');
    expect(screen.queryByTestId('account-usage-overage-claude-code-a0')).toBeNull();
    act(() =>
      reportAccounts('d1', [
        {
          id: 'a0',
          label: 'acct 0',
          connected: true,
          usage: { at: 2, session, overage: { status: 'allowed', utilization: 0.4 } },
        },
      ]),
    );
    expect(screen.getByTestId('account-usage-overage-claude-code-a0')).toHaveTextContent('40%');
  });

  it('warns about two Claude accounts on one organisation', () => {
    drawn({
      claude: [account(0, { organizationId: 'org-x' }), account(1, { organizationId: 'org-x' })],
    });
    expect(screen.getByTestId('account-twin-claude-code-a0')).toHaveTextContent('acct 1');
  });
});

/** Gemini keeps `auto` on its own rows, as the other providers do. */
function mix(f: Fixture, n: number): Record<string, unknown> {
  const rows = (f.secrets(n) as Record<string, Record<string, unknown>[]>)[
    f.key === 'claude-code' ? 'claude' : f.key === 'codex' ? 'codex' : 'acp'
  ]!;
  rows[1] = { ...rows[1]!, auto: false };
  return { [f.key === 'claude-code' ? 'claude' : f.key === 'codex' ? 'codex' : 'acp']: rows };
}
