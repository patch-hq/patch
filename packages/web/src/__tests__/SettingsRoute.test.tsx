// Settings (design/settings-redesign): one page per address, /settings/<page>,
// beside a nav grouped Agents / Setup / System. This file covers the shell —
// the nav, the addresses, the host switcher, what was removed — and the
// Account, Devices, Voice, Agent and Manager pages. Usage (accounts), MCP,
// Memories, Hosts, Providers and Updates each have a file of their own.
//
// Backed by /api/auth/me, /api/settings and the live per-host reports.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import { DEFAULT_LINK_SUMMARY_PROMPT, DEFAULT_MANAGER_PROMPT } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { SETTINGS_PAGES } from '../routes/settings/pages.js';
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
import { toastText } from './helpers/errorTitle.js';

/** Each page's own testid, so a test can say which page is showing. */
const PAGE_TESTID: Record<string, string> = {
  chats: 'settings-chats',
  agent: 'settings-agent',
  mcp: 'settings-mcp',
  memories: 'settings-memories',
  manager: 'settings-manager-page',
  experimental: 'settings-experimental-page',
  goals: 'settings-goals-page',
  jobs: 'settings-jobs-page',
  dictation: 'settings-dictation',
  meetings: 'settings-meetings',
  voice: 'settings-voice',
  hooks: 'settings-hooks-page',
  computer: 'settings-computer-use',
  server: 'settings-server',
  'provider-settings': 'settings-provider-settings',
  hosts: 'settings-hosts',
  identity: 'settings-identity',
  providers: 'settings-providers',
  services: 'settings-services',
  notifications: 'settings-notifications',
  devices: 'settings-devices',
  shortcuts: 'settings-shortcuts',
  updates: 'settings-version',
  account: 'settings-account',
  bugs: 'settings-bugs',
};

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
      'Notifications',
      'Agent',
      'Chats',
      'Goals',
      'Jobs',
      'Memories',
      'Manager',
      'Voice calls',
      'Dictation',
      'Meetings',
      'Advanced ▸',
      'Shortcuts',
      'Updates',
      'Experimental features',
      'Bug reports',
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
      expect.arrayContaining([
        'Tools (MCP)',
        'Hooks',
        'Computer use',
        'Agent identity',
        'Provider settings',
      ]),
    );
  });

  it('every page says what it is for in one line, but Voice calls, Dictation and Server', async () => {
    vi.stubGlobal('fetch', makeFetch());
    for (const p of SETTINGS_PAGES) {
      const view = renderSettings(`/settings/${p.id}`);
      await waitFor(() => expect(screen.getByTestId(PAGE_TESTID[p.id]!)).toBeInTheDocument());
      // Voice calls, Dictation and Server say nothing about themselves: titles and labels only.
      if (p.id === 'voice' || p.id === 'dictation' || p.id === 'server') {
        expect(screen.queryByTestId('settings-intro')).toBeNull();
      } else {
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
    await waitFor(() => expect(screen.getByTestId(PAGE_TESTID[id]!)).toBeInTheDocument());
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

  it('shows a route-level error with a working Retry when /api/settings fails', async () => {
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
    await waitFor(() => expect(screen.getByTestId('settings-error')).toBeInTheDocument());
    expect(screen.getByTestId('settings-error')).toHaveTextContent('Failed to load settings');
    fail = false;
    fireEvent.click(screen.getByText('Retry'));
    await waitFor(() => expect(screen.getByTestId('settings-route')).toBeInTheDocument());
  });

  it('keeps the preferences store in step with what /api/settings serves', async () => {
    vi.stubGlobal(
      'fetch',
      makeFetch({
        preferences: { ...usePreferencesStore.getState().preferences, addressWord: 'jeeves' },
      }),
    );
    renderSettings('/settings/manager');
    await waitFor(() => expect(screen.getByTestId('manager-address-word')).toHaveValue('jeeves'));
    expect(usePreferencesStore.getState().preferences.addressWord).toBe('jeeves');
  });

  // spec/14 § Copy — no helper text. The settings pages carry titles and values
  // only; an empty state is the one sanctioned helper line. This was guarded
  // solely by a browser test, so adding a `.hint` cost a whole deploy to find.
  it.each(SETTINGS_PAGES.map((p) => p.id))('%s renders no explainer prose', async (id) => {
    vi.stubGlobal('fetch', makeFetch());
    reportHost('d1');
    const { container } = renderSettings(`/settings/${id}`);
    await waitFor(() => expect(screen.getByTestId(PAGE_TESTID[id]!)).toBeInTheDocument());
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
      reportHost('d1', { hostName: 'mac', runsManager: false });
      reportHost('d2', { hostName: 'hetzner', runsManager: true });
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
        harnessClaudeMdEnabled: true,
        harnessSkills: 'all',
      });
      const { container } = renderSettings('/settings/provider-settings');
      await waitFor(() => expect(screen.getByTestId('harness-config')).toBeInTheDocument());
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
      const server = preferencesServer(() => usePreferencesStore.getState().preferences as never);
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      loadShared({ settings: { questionExpiry: true } });
      renderSettings('/settings/agent');
      fireEvent.click(await screen.findByTestId(TOGGLE));
      await waitFor(() => expect(server.writes).toContainEqual({ questionExpiry: false }));
    });

    it('writes a window in bounds, and refuses one outside them without writing', async () => {
      const server = preferencesServer(() => usePreferencesStore.getState().preferences as never);
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      loadShared({ settings: { questionExpirySeconds: 600 } });
      renderSettings('/settings/agent');
      const input = (await screen.findByTestId(SECONDS)) as HTMLInputElement;
      fireEvent.change(input, { target: { value: '4' } });
      fireEvent.blur(input);
      await waitFor(() => expect(errors().some((e) => /5–3600/.test(e))).toBe(true));
      expect(server.writes).toEqual([]);
      fireEvent.change(screen.getByTestId(SECONDS), { target: { value: '120' } });
      fireEvent.keyDown(screen.getByTestId(SECONDS), { key: 'Enter' });
      await waitFor(() => expect(server.writes).toContainEqual({ questionExpirySeconds: 120 }));
    });
  });

  describe('Chats (account-wide)', () => {
    it('shows the loaded provider-context level and writes the next one', async () => {
      usePreferencesStore.setState({
        preferences: {
          ...usePreferencesStore.getState().preferences,
          providerContextVerbosity: 'summary',
        },
        loaded: true,
      });
      const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      renderSettings('/settings/agent');
      await waitFor(() => expect(screen.getByTestId('settings-transcript')).toBeInTheDocument());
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
          ...usePreferencesStore.getState().preferences,
          providerContextVerbosity: 'off',
        },
        loaded: true,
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

    it('is disabled until the account preferences have loaded', async () => {
      usePreferencesStore.setState({ loaded: false });
      vi.stubGlobal('fetch', makeFetch());
      renderSettings('/settings/agent');
      await waitFor(() =>
        expect(screen.getByTestId('provider-context-verbosity-full')).toBeDisabled(),
      );
      expect(screen.queryByTestId('provider-switch-warning')).toBeNull();
    });
  });
});

describe('Settings → Goals (account-wide)', () => {
  it('starts with no extra guidance, saves some, edits it again, and Reset clears it', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/goals');
    fireEvent.click(await screen.findByTestId('prompt-goal-judge-edit'));
    const box = screen.getByTestId('prompt-goal-judge-text') as HTMLTextAreaElement;
    expect(box.value).toBe('');
    fireEvent.change(box, { target: { value: 'Judge harshly.' } });
    fireEvent.click(screen.getByTestId('prompt-goal-judge-save'));
    await waitFor(() => expect(server.writes).toEqual([{ goalGuidance: 'Judge harshly.' }]));
    // Saved guidance can be opened again.
    fireEvent.click(await screen.findByTestId('prompt-goal-judge-edit'));
    expect((screen.getByTestId('prompt-goal-judge-text') as HTMLTextAreaElement).value).toBe(
      'Judge harshly.',
    );
    fireEvent.click(screen.getByTestId('prompt-goal-judge-reset'));
    await waitFor(() => expect(server.writes[1]).toEqual({ goalGuidance: '' }));
  });

  it('writes the refusal limit, and ignores a value that is not a positive whole number', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/goals');
    const input = (await screen.findByTestId('goal-refusal-limit')) as HTMLInputElement;
    expect(input.value).toBe('3');
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.change(input, { target: { value: '2.5' } });
    fireEvent.change(input, { target: { value: '5' } });
    await waitFor(() => expect(server.writes).toEqual([{ goalRefusalLimit: 5 }]));
  });

  it('shows the stringency as 2 by default and writes the one picked', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/goals');
    const select = (await screen.findByTestId('goal-stringency')) as HTMLSelectElement;
    expect(select.value).toBe('2');
    fireEvent.change(select, { target: { value: '3' } });
    await waitFor(() => expect(server.writes).toEqual([{ goalStringency: 3 }]));
  });

  it('shows Sonnet 5.5 as the judge model, kept as an option', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/goals');
    const select = (await screen.findByTestId('goal-model')) as HTMLSelectElement;
    expect(select.value).toBe('claude-sonnet-5-5');
    expect([...select.options].map((o) => o.value)).toContain('claude-sonnet-5-5');
  });
});

describe('Settings → Manager (account-wide)', () => {
  it('writes each control to the account', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/manager');
    fireEvent.click(await screen.findByTestId('manager-wake-mode-batched'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    fireEvent.change(screen.getByTestId('manager-quiet-start'), { target: { value: '22:30' } });
    await waitFor(() => expect(server.writes).toHaveLength(2));
    fireEvent.change(screen.getByTestId('manager-quiet-end'), { target: { value: '06:15' } });
    await waitFor(() => expect(server.writes).toHaveLength(3));
    fireEvent.click(screen.getByTestId('rotation-enabled'));
    await waitFor(() => expect(server.writes).toHaveLength(4));
    fireEvent.change(screen.getByTestId('rotation-time'), { target: { value: '03:00' } });
    await waitFor(() => expect(server.writes).toHaveLength(5));
    expect(server.writes).toEqual([
      { managerWake: 'batched' },
      { quietHoursStart: '22:30' },
      { quietHoursEnd: '06:15' },
      { rotationEnabled: false },
      { rotationTime: '03:00' },
    ]);
  });

  it('writes a trimmed address word on blur, and restores an empty one', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/manager');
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
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/manager');
    await screen.findByTestId('hands-free-follow-up');
    expect(screen.getByTestId('hands-free-follow-up-30')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('hands-free-follow-up-60'));
    await waitFor(() => expect(server.writes).toEqual([{ handsFreeFollowUpSeconds: 60 }]));
  });

  it('Manager prompt: edits it, and Reset restores the built-in one', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/manager');
    fireEvent.click(await screen.findByTestId('prompt-manager-edit'));
    const box = screen.getByTestId('prompt-manager-text') as HTMLTextAreaElement;
    expect(box.value).toBe(DEFAULT_MANAGER_PROMPT);
    fireEvent.change(box, { target: { value: 'Be extra terse.' } });
    fireEvent.click(screen.getByTestId('prompt-manager-save'));
    await waitFor(() => expect(server.writes).toEqual([{ managerPrompt: 'Be extra terse.' }]));
    fireEvent.click(await screen.findByTestId('prompt-manager-edit'));
    fireEvent.click(screen.getByTestId('prompt-manager-reset'));
    await waitFor(() =>
      expect(server.writes[1]).toEqual({ managerPrompt: DEFAULT_MANAGER_PROMPT }),
    );
  });

  it('finished chats: Every is only usable when Batched, and writes the interval', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
      vi.stubGlobal('fetch', makeFetch({}, server.handler));
      renderSettings('/settings/manager');
      const slider = (await screen.findByTestId('manager-wake-interval')) as HTMLInputElement;
      expect(screen.getByTestId('manager-wake-mode-off').getAttribute('aria-pressed')).toBe('true');
      expect(slider.disabled).toBe(true);
      fireEvent.click(screen.getByTestId('manager-wake-mode-batched'));
      await waitFor(() => expect(slider.disabled).toBe(false));
      fireEvent.change(slider, { target: { value: '3' } });
      await vi.advanceTimersByTimeAsync(400);
      await waitFor(() =>
        expect(server.writes).toEqual([
          { managerWake: 'batched' },
          { managerWakeIntervalMinutes: 60 },
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('Context: the window says how many are kept, and This session says what the host reported', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) =>
        u.endsWith('/api/chats/thread_manager')
          ? json({ chatId: 'thread_manager', session: { messages: 34, startedAt: Date.now() } })
          : server.handler(u, init),
      ),
    );
    renderSettings('/settings/manager');
    expect((await screen.findByTestId('manager-context-window-unit')).textContent).toBe(
      'messages, keeping the last 40',
    );
    await waitFor(() =>
      expect(screen.getByTestId('manager-session').textContent).toMatch(
        /34 messages · started today \d\d:\d\d/,
      ),
    );
  });

  it('link summary prompt: edits it on the Agent page, and Reset restores the built-in one', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
    vi.stubGlobal('fetch', makeFetch({}, server.handler));
    renderSettings('/settings/agent');
    fireEvent.click(await screen.findByTestId('prompt-link-summary-edit'));
    const box = screen.getByTestId('prompt-link-summary-text') as HTMLTextAreaElement;
    expect(box.value).toBe(DEFAULT_LINK_SUMMARY_PROMPT);
    fireEvent.change(box, { target: { value: 'One line only.' } });
    fireEvent.click(screen.getByTestId('prompt-link-summary-save'));
    await waitFor(() => expect(server.writes).toEqual([{ linkSummaryPrompt: 'One line only.' }]));
    fireEvent.click(await screen.findByTestId('prompt-link-summary-edit'));
    fireEvent.click(screen.getByTestId('prompt-link-summary-reset'));
    await waitFor(() =>
      expect(server.writes[1]).toEqual({ linkSummaryPrompt: DEFAULT_LINK_SUMMARY_PROMPT }),
    );
  });

  it('keeps the saved special-thread model as an option and writes a new pick', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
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
