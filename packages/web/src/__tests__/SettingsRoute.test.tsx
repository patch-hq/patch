// Settings (design/settings-redesign): one page per address, /settings/<page>,
// beside a nav grouped Agents / Setup / System. This file covers the shell —
// the nav, the addresses, the host switcher, what was removed — and the
// Account, Devices, Voice, Agent and Manager pages. Usage (accounts), MCP,
// Memories, Hosts, Providers and Updates each have a file of their own.
//
// Backed by /api/auth/me, /api/settings and the live per-host reports.

import { usePresenceStore, usePreferencesStore, requirePreferences, api } from '@patch/client';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { screen, waitFor, fireEvent, act, within, render } from '@testing-library/react';
import {
  DEFAULT_MANAGER_PROMPT,
  DEFAULT_SHARED_SETTINGS,
  AGENT_ACCESS_PROTOCOL,
} from '@patch/wire';
import { DEFAULT_AGENT_ACCESS } from '@patch/wire/access';
import { useUiStore } from '../stores/uiStore.js';
import { SETTINGS_PAGES } from '@patch/wire/settings';
import { reportHost } from './presenceHelpers.js';
import { setActiveWs } from '../api/ws.js';
import {
  json,
  makeFetch,
  preferencesServer,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';
import { loadShared } from './sharedHelpers.js';
import { SettingsPageFrame, spySave } from './helpers/settingsFrame.js';
import { SettingsGate } from '../components/SettingsGate.js';
import { toastText } from './helpers/errorTitle.js';

/** Each page's own testid, so a test can say which page is showing. */
const pageTestid = (id: string): string => `settings-${id}`;

const errors = (): string[] => useUiStore.getState().errors.map(toastText);

beforeEach(() => {
  resetSettingsState();
  // One host, online, that has not described itself yet.
  usePresenceStore.getState().setHostOnline('d1', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

describe('Settings shell — one pane tab, pages as internal state', () => {
  it('lists every page in the nav, in order, under Setup / Agents / Voice / App', async () => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings');
    const nav = await screen.findByTestId('settings-nav');
    // Scoped to the page links themselves — `within(nav)` also catches the
    // Back/Forward history buttons sharing this nav's head.
    const buttons = within(nav)
      .getAllByRole('button')
      .filter((b) => b.getAttribute('data-testid')?.startsWith('settings-nav-'));
    const collapsed = [
      'Providers',
      'Server',
      'Hosts',
      'Linked devices',
      'Connected services',
      'Tools (MCP)',
      'Notifications',
      'Agent',
      'Agent access',
      'Chats',
      'Goals',
      'Jobs',
      'Memories',
      'Prompts',
      'Manager',
      'Voice calls',
      'Read aloud',
      'Dictation',
      'Meetings',
      'Advanced ▸',
      'Shortcuts',
      'Updates',
      'Experimental features',
      'Bug reports',
      'Report a problem',
      'Account',
    ];
    expect(buttons.map((a) => a.textContent)).toEqual(collapsed);
    expect(
      within(nav)
        .getAllByRole('heading', { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(['Setup', 'Agents', 'Voice', 'App']);
    // Experimental pages are marked in the nav.
    expect(
      within(within(nav).getByTestId('settings-nav-manager')).getByLabelText('Experimental'),
    ).toBeTruthy();
    // Expert pages stay folded away until asked for.
    fireEvent.click(within(nav).getByTestId('settings-nav-advanced'));
    const open = within(nav)
      .getAllByRole('button')
      .filter((b) => b.getAttribute('data-testid')?.startsWith('settings-nav-'))
      .filter((b) => b.getAttribute('data-testid') !== 'settings-nav-advanced');
    expect(open.map((a) => a.textContent)).toEqual(
      expect.arrayContaining(['Hooks', 'Computer use', 'Agent identity', 'Provider settings']),
    );
  });

  it('every page says what it is for in one line, but Voice calls, Dictation, Server and Report a problem', async () => {
    vi.stubGlobal('fetch', makeFetch());
    for (const p of SETTINGS_PAGES) {
      const view = renderSettings(`/settings/${p.id}`);
      await waitFor(() => expect(screen.getByTestId(pageTestid(p.id))).toBeInTheDocument());
      if (p.intro === '') {
        expect(screen.queryByTestId('settings-intro'), p.id).toBeNull();
      } else {
        expect(screen.queryByTestId('settings-intro'), p.id).not.toBeNull();
        expect(screen.getByTestId('settings-intro').textContent?.length).toBeGreaterThan(10);
      }
      view.unmount();
      resetSettingsState();
    }
  });

  it.each(SETTINGS_PAGES.map((p) => p.id))('the %s link opens that page', async (id) => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings');
    fireEvent.click(await screen.findByTestId('settings-nav-advanced'));
    fireEvent.click(await screen.findByTestId(`settings-nav-${id}`));
    await waitFor(() => expect(screen.getByTestId(pageTestid(id))).toBeInTheDocument());
    expect(screen.getByTestId('settings-route')).toHaveAttribute('data-page', id);
    // The nav marks where you are, and only there.
    expect(screen.getByTestId(`settings-nav-${id}`)).toHaveAttribute('aria-current', 'page');
    for (const other of SETTINGS_PAGES.filter((p) => p.id !== id)) {
      expect(screen.getByTestId(`settings-nav-${other.id}`)).not.toHaveAttribute('aria-current');
    }
  });

  it('a /settings/<page> deep link opens that page directly (e.g. a banner elsewhere)', async () => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings/agent');
    await waitFor(() => expect(screen.getByTestId('settings-agent')).toBeInTheDocument());
    expect(screen.getByTestId('settings-route')).toHaveAttribute('data-page', 'agent');
  });

  it('/settings itself shows Usage beside the nav, and is not an opened page', async () => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings');
    await waitFor(() => expect(screen.getByTestId('settings-providers')).toBeInTheDocument());
    const route = screen.getByTestId('settings-route');
    expect(route).toHaveAttribute('data-page', 'index');
    // `.open` is what swaps the nav for the page on a phone; the index is the list.
    expect(route).not.toHaveClass('open');
    // Desktop shows Usage beside the nav even at the bare index — the nav
    // still marks it current.
    expect(screen.getByTestId('settings-nav-providers')).toHaveAttribute('aria-current', 'page');
  });

  it('says so on every page when the server cannot read its stored accounts and keys', async () => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings/agent');
    await waitFor(() => expect(screen.getByTestId('settings-agent')).toBeInTheDocument());
    expect(screen.queryByTestId('settings-secrets-problem')).toBeNull();
    const problem =
      "The stored accounts and keys can't be read: /data/secrets.key is missing. Put back the secrets.key that goes with it, or delete /data/secrets.json and add the accounts and keys again.";
    act(() => void loadShared({ problem }));
    expect(screen.getByTestId('settings-secrets-problem')).toHaveTextContent(problem);
  });

  it('a named page is opened, so a phone shows it over the list', async () => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings/agent');
    await waitFor(() => expect(screen.getByTestId('settings-agent')).toBeInTheDocument());
    expect(screen.getByTestId('settings-route')).toHaveClass('open');
  });

  it('an unknown page is an error, not a silent fallback', () => {
    vi.stubGlobal('fetch', makeFetch());
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderSettings('/settings/nope')).toThrow('Unknown settings page "nope"');
  });

  it('the back arrow on a page returns to the list', async () => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings/devices');
    await screen.findByTestId('settings-devices');
    fireEvent.click(await screen.findByTestId('settings-back'));
    await waitFor(() => expect(screen.getByTestId('settings-route')).not.toHaveClass('open'));
    expect(screen.getByTestId('settings-providers')).toBeInTheDocument();
  });

  it('keeps what it held when /api/settings cannot be read, shows no toast, and reads again on the next load', async () => {
    let fail = true;
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) =>
        u.includes('/api/settings') && (init?.method ?? 'GET') === 'GET' && fail
          ? json({ error: 'boom' }, 500)
          : null,
      ),
    );
    renderSettings('/settings/devices');
    await waitFor(() => expect(usePreferencesStore.getState().error).toContain('boom'));
    expect(errors()).toHaveLength(0);
    fail = false;
    await usePreferencesStore.getState().load();
    await waitFor(() => expect(usePreferencesStore.getState().details).not.toBeNull());
  });

  it('keeps the preferences store in step with what /api/settings serves', async () => {
    vi.stubGlobal(
      'fetch',
      makeFetch({
        preferences: { ...requirePreferences(), addressWord: 'jeeves' },
      }),
    );
    renderSettings('/settings/voice');
    await waitFor(() => expect(screen.getByTestId('manager-address-word')).toHaveValue('jeeves'));
    expect(requirePreferences().addressWord).toBe('jeeves');
  });

  // spec/14 § Copy — no helper text. The settings pages carry titles and values
  // only; an empty state is the one sanctioned helper line. This was guarded
  // solely by a browser test, so adding a `.hint` cost a whole deploy to find.
  it.each(SETTINGS_PAGES.map((p) => p.id))('%s renders no explainer prose', async (id) => {
    vi.stubGlobal('fetch', makeFetch());
    reportHost('d1');
    const { container } = renderSettings(`/settings/${id}`);
    await waitFor(() => expect(screen.getByTestId(pageTestid(id))).toBeInTheDocument());
    expect(container.querySelectorAll('.settings-route .hint')).toHaveLength(0);
  });
});

describe('Settings nav — Updates pip', () => {
  it('shows no pip while nothing is behind', async () => {
    vi.stubGlobal('fetch', makeFetch());
    reportHost('d1');
    renderSettings('/settings/account');
    await waitFor(() => expect(screen.getByTestId('settings-account')).toBeInTheDocument());
    expect(screen.queryByTestId('settings-nav-updates-pip')).toBeNull();
  });

  it('marks Updates from every page while a host has an update waiting', async () => {
    vi.stubGlobal('fetch', makeFetch());
    reportHost('d1', { updateAvailable: true });
    renderSettings('/settings/account');
    await waitFor(() => expect(screen.getByTestId('settings-nav-updates-pip')).toBeInTheDocument());
  });
});

// Only what belongs to one host is chosen per host now — MCP servers and
// Claude Code's memory entries (spec/01 § Settings). Memories is the page used
// here: which host it shows is said by its unreported/empty line.
describe('Settings has no host switcher (spec/01 § Settings: shared settings belong to the account)', () => {
  it.each(['memories', 'mcp', 'agent', 'provider-settings'])(
    'draws none on %s, however many hosts have reported',
    async (page) => {
      vi.stubGlobal('fetch', makeFetch());
      reportHost('d1', { hostName: 'mac' });
      reportHost('d2', { hostName: 'hetzner' });
      renderSettings(`/settings/${page}`);
      await screen.findByTestId(`settings-${page}`);
      expect(screen.queryByTestId('settings-host-switch')).toBeNull();
      expect(screen.queryByRole('tab')).toBeNull();
    },
  );

  // Project folders editor were removed with the redesign: CLAUDE.md is always
  // loaded, skills are the SDK's own, browser tools are two MCP servers (MCP
  // page), and the folder picker browses anywhere. None may creep back.
  describe('removed controls', () => {
    it('offers no CLAUDE.md, Skills, Browser tools or Project folders control', async () => {
      vi.stubGlobal('fetch', makeFetch());
      reportHost('d1', {
        harnessSkills: 'all',
      });
      const { container } = renderSettings('/settings/provider-settings');
      await screen.findByTestId('settings-provider-settings');
      for (const id of [
        'harness-claude-md-enabled',
        'harness-skills',
        'harness-browser-tools-enabled',
        'settings-agent-behavior',
      ]) {
        expect(screen.queryByTestId(id)).toBeNull();
      }
      const text = container.textContent ?? '';
      expect(text).not.toMatch(/CLAUDE\.md|Skills|Browser tools|Project folders/);
    });

    it('draws no old single-page group anywhere in the nav or index', async () => {
      vi.stubGlobal('fetch', makeFetch());
      reportHost('d1');
      const { container } = renderSettings('/settings');
      await waitFor(() => expect(screen.getByTestId('settings-providers')).toBeInTheDocument());
      const headings = Array.from(container.querySelectorAll('h2')).map((h) => h.textContent);
      for (const gone of [
        'Agent behavior',
        'Credit sources',
        'Hosts & devices',
        'Integrations',
        'Special threads',
        'Connection',
        'This surface',
        'Daemons',
      ]) {
        expect(headings).not.toContain(gone);
      }
    });
  });

  describe('Questions — auto-expiry toggle and window (spec/02 § Questions are not approvals)', () => {
    const TOGGLE = 'question-expiry-toggle';
    const SECONDS = 'question-expiry-seconds';

    it('shows both controls reflecting the shared settings', async () => {
      vi.stubGlobal('fetch', makeFetch());
      loadShared({ settings: { questionExpiry: true, questionExpirySeconds: 60 } });
      renderSettings('/settings/agent');
      await waitFor(() => expect(screen.getByTestId(TOGGLE)).toBeInTheDocument());
      expect((screen.getByTestId(TOGGLE) as HTMLInputElement).checked).toBe(true);
      expect((screen.getByTestId(SECONDS) as HTMLInputElement).value).toBe('60');
    });

    it('turning it off writes questionExpiry:false', async () => {
      const server = preferencesServer(() => requirePreferences() as never);
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      loadShared({ settings: { questionExpiry: true } });
      renderSettings('/settings/agent');
      fireEvent.click(await screen.findByTestId(TOGGLE));
      await waitFor(() => expect(server.writes).toContainEqual({ questionExpiry: false }));
    });

    it('writes a window in bounds, and refuses one outside them without writing', async () => {
      const server = preferencesServer(() => requirePreferences() as never);
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      loadShared({ settings: { questionExpirySeconds: 600 } });
      renderSettings('/settings/agent');
      const input = (await screen.findByTestId(SECONDS)) as HTMLInputElement;
      fireEvent.change(input, { target: { value: '4' } });
      fireEvent.blur(input);
      await waitFor(() =>
        expect(screen.getByTestId(`${SECONDS}-invalid`).textContent).toMatch(/from 5 to 3600/),
      );
      expect(server.writes).toEqual([]);
      fireEvent.change(screen.getByTestId(SECONDS), { target: { value: '120' } });
      fireEvent.keyDown(screen.getByTestId(SECONDS), { key: 'Enter' });
      await waitFor(() => expect(server.writes).toContainEqual({ questionExpirySeconds: 120 }));
    });
  });

  describe('Agent access', () => {
    const SELECT = 'access-accounts';

    it('shows the saved value and choosing Off writes agentAccess', async () => {
      const server = preferencesServer(() => requirePreferences() as never);
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      loadShared({ settings: { agentAccess: { ...DEFAULT_AGENT_ACCESS, accounts: 'ask' } } });
      renderSettings('/settings/agent-access');
      const select = (await screen.findByTestId(SELECT)) as HTMLSelectElement;
      expect(select.value).toBe('ask');
      fireEvent.change(select, { target: { value: 'off' } });
      await waitFor(() =>
        expect(server.writes).toContainEqual({
          agentAccess: { ...DEFAULT_AGENT_ACCESS, accounts: 'off' },
        }),
      );
    });

    it('Allow on accounts opens the warning, and only confirming it saves', async () => {
      const server = preferencesServer(() => requirePreferences() as never);
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      loadShared({ settings: { agentAccess: { ...DEFAULT_AGENT_ACCESS, accounts: 'ask' } } });
      renderSettings('/settings/agent-access');
      const select = (await screen.findByTestId(SELECT)) as HTMLSelectElement;
      fireEvent.change(select, { target: { value: 'allow' } });
      expect(await screen.findByTestId('confirm-modal')).toHaveTextContent(
        'Let agents change accounts, keys and devices without asking?',
      );
      expect(screen.getByTestId('confirm-cancel')).toHaveFocus();
      fireEvent.click(screen.getByTestId('confirm-cancel'));
      await waitFor(() => expect(screen.queryByTestId('confirm-modal')).toBeNull());
      expect(select.value).toBe('ask');
      expect(server.writes).toEqual([]);
      fireEvent.change(select, { target: { value: 'allow' } });
      fireEvent.click(await screen.findByTestId('confirm-ok'));
      await waitFor(() =>
        expect(server.writes).toEqual([
          { agentAccess: { ...DEFAULT_AGENT_ACCESS, accounts: 'allow' } },
        ]),
      );
    });

    it('says so on a server too old to have it, with no control', async () => {
      vi.stubGlobal('fetch', makeFetch({}));
      loadShared({});
      usePresenceStore.setState({ serverProtocol: AGENT_ACCESS_PROTOCOL - 1 });
      renderSettings('/settings/agent-access');
      expect(await screen.findByTestId(`${SELECT}-row`)).toHaveTextContent(
        'This server is too old to show this.',
      );
      expect(screen.queryByTestId(SELECT)).toBeNull();
      usePresenceStore.setState({ serverProtocol: null });
    });
  });

  it('Work started by webhooks warns before it follows the settings', async () => {
    const server = preferencesServer(() => requirePreferences() as never);
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    loadShared({ settings: { outsideContent: 'ask' } });
    renderSettings('/settings/agent-access');
    const select = (await screen.findByTestId('outside-content')) as HTMLSelectElement;
    expect(select.value).toBe('ask');
    fireEvent.change(select, { target: { value: 'settings' } });
    expect(await screen.findByTestId('confirm-modal')).toHaveTextContent(
      'Let webhooks start work without asking?',
    );
    expect(server.writes).toEqual([]);
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() => expect(server.writes).toEqual([{ outsideContent: 'settings' }]));
  });

  describe('Chats (account-wide)', () => {
    it('shows the loaded provider-context level and writes the next one', async () => {
      usePreferencesStore.setState({
        preferences: {
          ...requirePreferences(),
          providerContextVerbosity: 'summary',
        },
      });
      const server = preferencesServer(() => ({ ...requirePreferences() }));
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      renderSettings('/settings/agent');
      await screen.findByTestId('provider-context-verbosity');
      expect(screen.getByTestId('provider-context-verbosity-summary')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      fireEvent.click(screen.getByTestId('provider-context-verbosity-full'));
      await waitFor(() =>
        expect(server.writes).toContainEqual({ providerContextVerbosity: 'full' }),
      );
      await waitFor(() =>
        expect(screen.getByTestId('provider-context-verbosity-full')).toHaveAttribute(
          'aria-pressed',
          'true',
        ),
      );
    });

    it('starts at Off when the account preference is off', async () => {
      usePreferencesStore.setState({
        preferences: {
          ...requirePreferences(),
          providerContextVerbosity: 'off',
        },
      });
      vi.stubGlobal('fetch', makeFetch());
      renderSettings('/settings/agent');
      await waitFor(() =>
        expect(screen.getByTestId('provider-context-verbosity-off')).toHaveAttribute(
          'aria-pressed',
          'true',
        ),
      );
      expect(screen.getByTestId('provider-context-verbosity-summary')).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    });
  });
});

describe('Settings → Goals (account-wide)', () => {
  it('links the judge instructions to their entry in Prompts, and offers nothing else to edit', async () => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings/goals');
    expect(
      (await screen.findByTestId('prompt-goal.judge.guidance-open')).getAttribute('href'),
    ).toBe('/app/settings/prompts?prompt=goal.judge.guidance');
    expect(screen.queryByTestId('prompt-goal.judge.core-open')).toBeNull();
    expect(screen.getByTestId('prompt-goal.judge.guidance-shown').textContent).toBe('None');
    expect(screen.getByTestId('prompt-goal.judge.guidance-state').textContent).toBe('Default');
    expect(screen.queryByTestId('prompt-goal.judge.guidance-edit')).toBeNull();
  });

  it('shows Sonnet 5.5 as the judge model, kept as an option', async () => {
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/goals');
    const select = (await screen.findByTestId('goal-model')) as HTMLSelectElement;
    expect(select.value).toBe('claude-sonnet-5-5');
    expect([...select.options].map((o) => o.value)).toContain('claude-sonnet-5-5');
  });
});

describe('Settings → Voice calls (account-wide)', () => {
  it('writes a trimmed address word on blur, and restores an empty one', async () => {
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/voice');
    const input = (await screen.findByTestId('manager-address-word')) as HTMLInputElement;
    expect(input.value).toBe('patch');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);
    expect(input.value).toBe('patch');
    fireEvent.change(input, { target: { value: '  jeeves ' } });
    fireEvent.blur(input);
    await waitFor(() => expect(server.writes).toEqual([{ addressWord: 'jeeves' }]));
  });

  it('Hands-free follow-up is 30 seconds by default and writes the chosen seconds', async () => {
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/voice');
    await screen.findByTestId('hands-free-follow-up');
    expect(screen.getByTestId('hands-free-follow-up-30')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('hands-free-follow-up-60'));
    await waitFor(() => expect(server.writes).toEqual([{ handsFreeFollowUpSeconds: 60 }]));
  });
});

describe('Settings → Manager (account-wide)', () => {
  it('writes each control to the account', async () => {
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/manager');
    fireEvent.click(await screen.findByTestId('manager-wake-mode-batched'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    fireEvent.click(screen.getByTestId('rotation-enabled'));
    await waitFor(() => expect(server.writes).toHaveLength(2));
    fireEvent.change(screen.getByTestId('rotation-time'), { target: { value: '03:00' } });
    fireEvent.blur(screen.getByTestId('rotation-time'));
    await waitFor(() => expect(server.writes).toHaveLength(3));
    expect(server.writes).toEqual([
      { managerWake: 'batched' },
      { rotationEnabled: false },
      { rotationTime: '03:00' },
    ]);
  });

  it('Manager prompt: previewed here, edited in Prompts', async () => {
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings/manager');
    expect(
      (await screen.findByTestId('prompt-agent.manager-prompt-open')).getAttribute('href'),
    ).toBe('/app/settings/prompts?prompt=agent.manager-prompt');
    expect(screen.getByTestId('prompt-agent.manager-prompt-shown').textContent).toBe(
      DEFAULT_MANAGER_PROMPT.split('\n')[0],
    );
  });

  it('finished chats: Every is only usable when Batched, and writes the interval on release', async () => {
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/manager');
    const slider = (await screen.findByTestId('manager-wake-interval')) as HTMLInputElement;
    expect(screen.getByTestId('manager-wake-mode-off').getAttribute('aria-pressed')).toBe('true');
    expect(slider.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('manager-wake-mode-batched'));
    await waitFor(() => expect(slider.disabled).toBe(false));
    fireEvent.change(slider, { target: { value: '3' } });
    expect(server.writes).toEqual([{ managerWake: 'batched' }]);
    fireEvent.keyUp(slider);
    await waitFor(() =>
      expect(server.writes).toEqual([
        { managerWake: 'batched' },
        { managerWakeIntervalMinutes: 60 },
      ]),
    );
  });

  it('Context: This session says what the host reported', async () => {
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) =>
        u.endsWith('/api/chats/thread_manager')
          ? json({ chatId: 'thread_manager', session: { messages: 34, startedAt: Date.now() } })
          : server.handler(u, init),
      ),
    );
    renderSettings('/settings/manager');
    await waitFor(() =>
      expect(screen.getByTestId('manager-session').textContent).toMatch(
        /34 messages · started today \d\d:\d\d/,
      ),
    );
  });

  it('keeps the saved special-thread model as an option and writes a new pick', async () => {
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) =>
        u.includes('/api/models')
          ? json({ models: [{ id: 'claude-opus-5', label: 'Opus 5' }] })
          : server.handler(u, init),
      ),
    );
    reportHost('d1');
    renderSettings('/settings/manager');
    const select = (await screen.findByTestId('special-thread-model')) as HTMLSelectElement;
    await waitFor(() =>
      expect(within(select).getByRole('option', { name: 'Opus 5' })).toBeInTheDocument(),
    );
    // The saved value is not in the host's list, and is still offered.
    expect(select.value).toBe('claude-sonnet-5');
    fireEvent.change(select, { target: { value: 'claude-opus-5' } });
    await waitFor(() => expect(server.writes).toEqual([{ specialThreadModel: 'claude-opus-5' }]));
  });
});

function renderModelsInput(): HTMLInputElement {
  render(<SettingsPageFrame pageId="chats" />);
  return screen.getByTestId('small-job-models-input') as HTMLInputElement;
}

describe('Settings → Chats → Models', () => {
  it('shows the saved list in order and writes an edited one', () => {
    const spy = spySave();
    loadShared({ settings: { smallJobModels: ['m1', 'm2'] } });
    const input = renderModelsInput();
    expect(input.value).toBe('m1, m2');
    fireEvent.change(input, { target: { value: 'm2, m1, m3' } });
    fireEvent.blur(input);
    expect(spy).toHaveBeenCalledWith({ smallJobModels: ['m2', 'm1', 'm3'] });
  });

  it('refuses an empty entry or a repeat, says why, and reverts', () => {
    const spy = spySave();
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    loadShared({ settings: { smallJobModels: ['m1', 'm2'] } });
    const input = renderModelsInput();
    fireEvent.change(input, { target: { value: 'm1, ' } });
    fireEvent.blur(input);
    expect(input.value).toBe('m1, m2');
    fireEvent.change(input, { target: { value: 'm1, m1' } });
    fireEvent.blur(input);
    expect(input.value).toBe('m1, m2');
    expect(spy).not.toHaveBeenCalled();
    expect(pushError).toHaveBeenCalledTimes(2);
  });

  it('does not write when nothing changed', () => {
    const spy = spySave();
    loadShared({ settings: { smallJobModels: ['m1'] } });
    fireEvent.blur(renderModelsInput());
    expect(spy).not.toHaveBeenCalled();
  });
});

const answer = {
  devices: [],
  push: { tokenCount: 0 },
  preferences: DEFAULT_SHARED_SETTINGS,
} as never;

describe('SettingsGate', () => {
  let read: MockInstance<(typeof api)['settings']>;

  beforeEach(() => {
    usePreferencesStore.getState().forget();
    read = vi.spyOn(api, 'settings');
  });
  afterEach(() => usePreferencesStore.getState().forget());

  it('holds the app back until the first answer, and says why when there is none', async () => {
    read.mockRejectedValueOnce(new Error('offline'));
    render(<SettingsGate>app</SettingsGate>);
    await waitFor(() => expect(screen.getByTestId('settings-error')).toHaveTextContent('offline'));
    expect(screen.queryByText('app')).toBeNull();

    read.mockResolvedValueOnce(answer);
    fireEvent.click(screen.getByText('Retry'));
    await waitFor(() => expect(screen.getByText('app')).toBeInTheDocument());
  });

  it('lets the app through on kept settings while the refresh fails', async () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    read.mockRejectedValueOnce(new Error('offline'));
    await usePreferencesStore.getState().load();
    render(<SettingsGate>app</SettingsGate>);
    expect(usePreferencesStore.getState().error).toBe('offline');
    expect(screen.getByText('app')).toBeInTheDocument();
  });
});
