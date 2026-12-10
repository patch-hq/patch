// Settings → Hosts, and the per-host pages that took over what the one long
// Hosts section used to hold (spec/02 § Host identity, spec/11 § Host
// installation, spec/14 § `/settings` details).
//
// The section did not exist once: Settings showed a single "Daemon" status
// line, so an account with several hosts could see none of them, and a
// host that was registered but had never reported rendered as a bare id on a
// permanent "Checking…". Settings is now one page per address; the host list,
// its detail and removal live on Hosts, a host's settings.json and permission
// mode on Agent, and its memory entries on Memories.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ClaudeMemoryEntry } from '@patch/wire';
import { HostsPage, machineLabel } from '../routes/settings/HostsPage.js';
import { AgentPage } from '../routes/settings/AgentPage.js';
import { MemoriesPage } from '../routes/settings/MemoriesPage.js';
import { useSettingsHostStore } from '../routes/settings/hostScope.js';
import { ErrorToasts } from '../components/ErrorToasts.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { PromptModal } from '../components/PromptModal.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import { setActiveWs, type PatchWs } from '../api/ws.js';
import {
  reportHost,
  reportClaudeSettings,
  clearHosts,
  setSharedAccounts,
} from './presenceHelpers.js';
import { loadShared, resetShared, sharedState } from './sharedHelpers.js';
import { errorCopy } from '@patch/wire';
import { toastText } from './helpers/errorTitle.js';

type Page = 'hosts' | 'agent' | 'memories';

/** One Settings page at its own address, with the app's toasts and modals beside it. */
function renderPage(page: Page): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/settings/${page}`]}>
        <Routes>
          <Route path="/settings/hosts" element={<HostsPage />} />
          <Route path="/settings/agent" element={<AgentPage />} />
          <Route path="/settings/memories" element={<MemoriesPage />} />
          <Route path="/settings/providers" element={<div data-testid="usage-page" />} />
          <Route path="/settings/manager" element={<div data-testid="manager-page" />} />
        </Routes>
      </MemoryRouter>
      <ErrorToasts />
      <ConfirmModal />
      <PromptModal />
    </QueryClientProvider>,
  );
}

/** Open a host's detail by clicking its row in the list. */
function openRow(hostId: string): void {
  const row = screen.getByTestId(`host-${hostId}`);
  const open = row.querySelector('button.set-row-open');
  if (!open) throw new Error(`host-${hostId} row has no open button`);
  fireEvent.click(open);
}

const errors = (): string[] => useUiStore.getState().errors.map(toastText);

let send: ReturnType<typeof vi.fn>;
/** Answers for the REST calls a test makes; anything unrouted never settles. */
let fetchRoutes: Record<string, () => Response>;
let fetchCalls: Array<{ url: string; method: string }>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  clearHosts();
  resetShared();
  vi.restoreAllMocks();
  useSettingsHostStore.setState({ selected: null });
  usePresenceStore.getState().setConnection('connected');
  send = vi.fn();
  setActiveWs({ send } as unknown as PatchWs);
  useUiStore.getState().clearToasts();
  useUiStore.getState().resolveConfirm(false);
  useUiStore.getState().resolvePrompt(null);
  useUiStore.getState().setCodexSignInHost(null);
  fetchRoutes = {};
  fetchCalls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      fetchCalls.push({ url, method });
      const route = fetchRoutes[`${method} ${url}`];
      return route ? Promise.resolve(route()) : new Promise<Response>(() => {});
    }),
  );
  // Agent's model picker reads the default host's catalogue.
  vi.spyOn(api, 'models').mockResolvedValue({ models: [] } as never);
});

afterEach(() => {
  setActiveWs(null);
  vi.unstubAllGlobals();
});

describe('Settings → Hosts', () => {
  it('lists EVERY registered host, not just one', () => {
    reportHost('host-a', { hostName: 'laptop' });
    reportHost('host-b', { hostName: 'beta-box', runsManager: false });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-label')).toHaveTextContent('laptop');
    expect(screen.getByTestId('host-host-b-label')).toHaveTextContent('beta-box');
  });

  it('says a host is awaiting its first report rather than inventing a name for it', () => {
    // Registered and present in the greeting, but has never spoken.
    usePresenceStore.setState({
      hosts: {
        'host-quiet': {
          hostId: 'host-quiet',
          online: false,
          lastSeenAt: null,
          host: null,
          accounts: {},
          claudeSettings: null,
          folders: null,
        },
      },
      hostOnline: false,
    });
    renderPage('hosts');
    // Named by its id, never by a made-up label.
    expect(screen.getByTestId('host-host-quiet-id')).toHaveTextContent('host-quiet');
    expect(screen.queryByTestId('host-host-quiet-label')).toBeNull();
    expect(screen.getByTestId('host-host-quiet-status')).toHaveTextContent('awaiting first report');
    // Its detail says the same, and offers no controls it has nothing to back.
    expect(screen.getByTestId('host-host-quiet-unreported')).toHaveTextContent(
      'host-quiet hasn’t reported yet',
    );
    expect(screen.queryByTestId('host-host-quiet-name-input')).toBeNull();
  });

  it('offers an update control only on a host that has one', () => {
    reportHost('host-a', { hostName: 'laptop' });
    renderPage('hosts');
    expect(screen.queryByTestId('host-host-a-update')).toBeNull();
  });

  it('shows a neutral "Update pending" while the build for this host is still being made', () => {
    reportHost('host-a', { hostName: 'laptop', updatePending: true });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-update-pending').textContent).toBe('Update pending');
    expect(screen.queryByTestId('host-host-a-update')).toBeNull();
    expect(errors()).toEqual([]);
  });

  it('says an update waits for a call to end, while one is open', () => {
    reportHost('host-a', {
      hostName: 'laptop',
      updateAvailable: true,
      updateWaitingForCalls: true,
    });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-update-waiting').textContent).toBe(
      'Update waits for the call to end',
    );
  });

  it('shows why an update was refused', () => {
    reportHost('host-a', {
      hostName: 'laptop',
      updateAvailable: true,
      updateRefused: 'Update refused: this computer is out of disk space.',
    });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-update-refused').textContent).toMatch(
      /out of disk space/,
    );
  });

  it('a Mac host shows Keep awake when plugged in, and flipping it sends host.settings', () => {
    reportHost('host-a', { hostName: 'laptop', platform: 'darwin', keepAwakeOnAc: true });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
    fireEvent.click(screen.getByTestId('host-host-a-keep-awake'));
    expect(send).toHaveBeenCalledWith({
      type: 'host.settings',
      hostId: 'host-a',
      keepAwakeOnAc: false,
    });
  });

  it('says on the host page when it cannot detect stray processes, and only then', () => {
    reportHost('host-a', { hostName: 'laptop', strayProcesses: 'unsupported' });
    reportHost('host-b', { hostName: 'beta-box' });
    renderPage('hosts');
    openRow('host-a');
    expect(screen.getByTestId('host-host-a-stray-unsupported')).toHaveTextContent(
      'Can’t detect stray processes on this host',
    );
    openRow('host-b');
    expect(screen.queryByTestId('host-host-b-stray-unsupported')).toBeNull();
  });

  it('shows no keep-awake row on a host that is not a Mac or predates the setting', () => {
    reportHost('host-a', { hostName: 'box', platform: 'linux', keepAwakeOnAc: true });
    reportHost('host-b', { hostName: 'old mac', platform: 'darwin' });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
    expect(screen.queryByTestId('host-host-a-keep-awake')).toBeNull();
    openRow('host-b');
    expect(screen.queryByTestId('host-host-b-keep-awake')).toBeNull();
  });

  it('Update on a host that has one sends host.update to it', () => {
    reportHost('host-a', { hostName: 'laptop', updateAvailable: true });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
    fireEvent.click(screen.getByTestId('host-host-a-update'));
    expect(send).toHaveBeenCalledWith({ type: 'host.update', hostId: 'host-a' });
  });

  it('Update on an OFFLINE host is disabled, with no error', () => {
    reportHost('host-a', { hostName: 'laptop', updateAvailable: true });
    renderPage('hosts');
    const btn = screen.getByTestId('host-host-a-update');
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(send).not.toHaveBeenCalled();
    expect(errors()).toEqual([]);
  });

  it('the name field of an OFFLINE host is disabled', () => {
    reportHost('host-a', { hostName: 'laptop' });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-name-input')).toBeDisabled();
  });

  it('Update disables the button immediately, rather than looking unclicked', () => {
    reportHost('host-a', { hostName: 'laptop', updateAvailable: true });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
    const button = screen.getByTestId('host-host-a-update');
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Updating…');
  });

  it('a refusal that arrives after the click re-enables the button', () => {
    reportHost('host-a', { hostName: 'laptop', updateAvailable: true });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
    const button = screen.getByTestId('host-host-a-update');
    fireEvent.click(button);
    expect(button).toBeDisabled();
    // What the host's async chat.error becomes once ws.ts routes it — see
    // ws.test.ts for that routing itself.
    act(() =>
      useUiStore.getState().pushError(errorCopy.title('hostRefused'), {
        detail: 'host.update: host host-a did not update — no update',
      }),
    );
    expect(button).not.toBeDisabled();
    expect(button).toHaveTextContent('Update');
  });

  it('with no single online host it opens the first by name, and clicking a row switches the detail', () => {
    reportHost('host-a', { hostName: 'alpha', runsManager: false });
    reportHost('host-b', { hostName: 'beta', runsManager: false });
    renderPage('hosts');
    expect(screen.getByTestId('host-detail-host-a')).toBeInTheDocument();
    openRow('host-b');
    expect(screen.getByTestId('host-detail-host-b')).toBeInTheDocument();
    expect(screen.queryByTestId('host-detail-host-a')).toBeNull();
    openRow('host-a');
    expect(screen.getByTestId('host-detail-host-a')).toBeInTheDocument();
    expect(screen.getByTestId('host-host-a')).toHaveClass('selected');
    expect(screen.getByTestId('host-host-b')).not.toHaveClass('selected');
    expect(screen.getByTestId('host-host-a-name-input')).toHaveValue('alpha');
  });

  // A backend that is logged out is the one state a person must act on. The row
  // reported it and offered nothing to click, so the only apparent fix was to
  // SSH into the host and run `claude login` — for a credential the wire can
  // set directly.
  it('offers a sign-in on a backend that is not signed in', () => {
    loadShared();
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [{ id: 'claude-code', label: 'Claude Code', version: null, state: 'logged-out' }],
    });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-backend-claude-code')).toBeInTheDocument();
    expect(screen.getByTestId('host-host-a-backend-claude-code-connect')).toHaveTextContent(
      'Sign in',
    );
  });

  it('says Signed in with the account from the shared accounts, ignoring the host credential', () => {
    // The host reports logged-out with its raw "run claude login" message, but the
    // account is shared from the server and is signed in: say that, in words.
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [
        {
          id: 'claude-code',
          label: 'Claude Code',
          version: null,
          state: 'logged-out',
          error: 'Claude OAuth credential not found (checked CLAUDE_CODE_OAUTH_TOKEN)',
        },
      ],
    });
    loadShared({
      secrets: { claude: [{ id: 'a1', label: 'Work', connected: true, email: 'you@example.com' }] },
    });
    renderPage('hosts');
    const row = screen.getByTestId('host-host-a-backend-claude-code');
    expect(row).toHaveTextContent('Signed in · you@example.com');
    expect(row).not.toHaveTextContent(/claude login|OAuth|logged-out|absent|present/);
    expect(screen.queryByTestId('host-host-a-backend-claude-code-connect')).toBeNull();
    expect(screen.queryByTestId('host-host-a-backend-claude-code-details-toggle')).toBeNull();
  });

  it('says Not signed in, with Sign in, when no shared account is connected', () => {
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [{ id: 'claude-code', label: 'Claude Code', version: '1', state: 'present' }],
    });
    loadShared();
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-backend-claude-code')).toHaveTextContent(
      'Not signed in',
    );
    expect(screen.getByTestId('host-host-a-backend-claude-code-connect')).toBeInTheDocument();
  });

  it('a backend Patch is about to install says so, with the raw message behind Details', () => {
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [
        {
          id: 'codex',
          label: 'ChatGPT',
          version: null,
          state: 'absent',
          error: 'codex not found at /usr/bin/codex',
        },
      ],
    });
    loadShared({
      secrets: { codex: [{ id: 'c1', kind: 'chatgpt', label: 'Me', connected: true }] },
    });
    renderPage('hosts');
    const row = screen.getByTestId('host-host-a-backend-codex');
    expect(row).toHaveTextContent('Installing…');
    expect(row).not.toHaveTextContent('Not installed');
    expect(row).not.toHaveTextContent('/usr/bin/codex');
    expect(row).not.toHaveTextContent('absent');
    fireEvent.click(screen.getByTestId('host-host-a-backend-codex-details-toggle'));
    expect(screen.getByTestId('host-host-a-backend-codex-details')).toHaveTextContent(
      '/usr/bin/codex',
    );
  });

  it('an absent backend with no account reads as installing on connect, not a fault', () => {
    loadShared();
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [{ id: 'claude-code', label: 'Claude Code', version: null, state: 'absent' }],
    });
    renderPage('hosts');
    const row = screen.getByTestId('host-host-a-backend-claude-code');
    expect(row).toHaveTextContent('Installs when you connect Claude Code');
    expect(row).not.toHaveTextContent('Not installed');
  });

  it('Sign in on a Claude backend adds the pasted token for every host', async () => {
    loadShared();
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [{ id: 'claude-code', label: 'Claude Code', version: null, state: 'logged-out' }],
    });
    usePresenceStore.getState().setHostOnline('host-a', true);
    const add = vi.spyOn(api, 'addAccount').mockResolvedValue(sharedState({ version: 2 }));
    renderPage('hosts');
    fireEvent.click(screen.getByTestId('host-host-a-backend-claude-code-connect'));
    fireEvent.change(await screen.findByTestId('prompt-input'), {
      target: { value: '  sk-ant-oat01-xyz  ' },
    });
    fireEvent.click(screen.getByTestId('prompt-ok'));
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith('claude-code', { token: 'sk-ant-oat01-xyz' }),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('Sign in with no token adopts the login already on that host', async () => {
    loadShared();
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [{ id: 'claude-code', label: 'Claude Code', version: null, state: 'logged-out' }],
    });
    usePresenceStore.getState().setHostOnline('host-a', true);
    const adopt = vi.spyOn(api, 'adoptAccount').mockResolvedValue(sharedState({ version: 2 }));
    renderPage('hosts');
    fireEvent.click(screen.getByTestId('host-host-a-backend-claude-code-connect'));
    await screen.findByTestId('prompt-input');
    fireEvent.click(screen.getByTestId('prompt-ok'));
    await waitFor(() => expect(adopt).toHaveBeenCalledWith('claude-code', 'host-a'));
  });

  it('shows which settings version each host runs, and a refusal by name', () => {
    reportHost('host-a', { hostName: 'laptop' });
    usePresenceStore.getState().setHostOnline('host-a', true);
    loadShared({ version: 5, hosts: [{ hostId: 'host-a', appliedVersion: 5 }] });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-settings-state')).toHaveTextContent(
      'Has your latest settings',
    );
    act(() => {
      loadShared({
        version: 6,
        hosts: [
          {
            hostId: 'host-a',
            appliedVersion: 5,
            error: 'provider keys: the shared settings have no Groq key',
          },
        ],
      });
    });
    expect(screen.getByTestId('host-host-a-settings-state')).toHaveTextContent(
      'Could not apply: provider keys: the shared settings have no Groq key',
    );
  });

  it('shows nothing about battery, even when an older host reports it', () => {
    reportHost('host-a', { hostName: 'laptop', power: { onBattery: true, percent: 12 } });
    renderPage('hosts');
    expect(screen.queryByTestId('host-host-a-power')).toBeNull();
    expect(screen.getByTestId('host-host-a-status').textContent).not.toMatch(/battery|plugged/i);
  });

  it('shows when the host build was last updated', () => {
    reportHost('host-a', {
      hostName: 'laptop',
      builtAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-status')).toHaveTextContent('updated 3d ago');
  });

  it("shows why the host's server link last dropped on the host page", () => {
    reportHost('host-a', {
      hostName: 'laptop',
      lastDisconnect: { at: Date.now() - 60_000, cause: 'sleep', sleptSeconds: 960, code: 1006 },
    });
    reportHost('host-b', {
      hostName: 'desk',
      lastDisconnect: { at: Date.now() - 60_000, cause: 'unexplained', code: 1006 },
    });
    renderPage('hosts');
    openRow('host-a');
    expect(screen.getByTestId('host-host-a-last-disconnect')).toHaveTextContent(
      'Host slept for 960s',
    );
    openRow('host-b');
    expect(screen.getByTestId('host-host-b-last-disconnect')).toHaveTextContent(
      'Unexplained (close 1006)',
    );
  });

  it("shows the host's settings.json editor on the host page", () => {
    reportHost('host-a', { hostName: 'laptop' });
    reportClaudeSettings('host-a', [], '{"model":"sonnet"}');
    renderPage('hosts');
    expect(screen.getByText('Claude Code advanced settings')).toBeInTheDocument();
    expect(screen.queryByText(/Keep for/)).toBeNull();
  });

  it('Sign in on a codex backend hands the host to the ChatGPT sign-in on Usage', () => {
    loadShared();
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [{ id: 'codex', label: 'ChatGPT', version: null, state: 'logged-out' }],
    });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
    fireEvent.click(screen.getByTestId('host-host-a-backend-codex-connect'));
    expect(useUiStore.getState().codexSignInHost).toBe('host-a');
    expect(screen.getByTestId('usage-page')).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it('Sign in on an OFFLINE host is disabled, with no error', () => {
    loadShared();
    reportHost('host-a', {
      hostName: 'laptop',
      backends: [{ id: 'codex', label: 'ChatGPT', version: null, state: 'logged-out' }],
    });
    renderPage('hosts');
    const btn = screen.getByTestId('host-host-a-backend-codex-connect');
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(useUiStore.getState().codexSignInHost).toBeNull();
    expect(screen.queryByTestId('usage-page')).toBeNull();
    expect(errors()).toEqual([]);
  });

  it('a component that is not installed offers Install, which sends host.component_install', () => {
    reportHost('host-a', {
      hostName: 'laptop',
      components: [{ id: 'kokoro', label: 'Kokoro', bytes: 340_000_000, state: 'not-installed' }],
    });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
    expect(screen.getByTestId('host-host-a-component-kokoro')).toHaveTextContent(
      'Not installed · 340 MB',
    );
    expect(screen.queryByTestId('host-host-a-component-kokoro-remove')).toBeNull();
    fireEvent.click(screen.getByTestId('host-host-a-component-kokoro-install'));
    expect(send).toHaveBeenCalledWith({
      type: 'host.component_install',
      hostId: 'host-a',
      componentId: 'kokoro',
    });
  });

  it('an installed component offers Remove, which sends host.component_remove', () => {
    reportHost('host-a', {
      hostName: 'laptop',
      components: [{ id: 'kokoro', label: 'Kokoro', bytes: 340_000_000, state: 'installed' }],
    });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
    expect(screen.queryByTestId('host-host-a-component-kokoro-install')).toBeNull();
    fireEvent.click(screen.getByTestId('host-host-a-component-kokoro-remove'));
    expect(send).toHaveBeenCalledWith({
      type: 'host.component_remove',
      hostId: 'host-a',
      componentId: 'kokoro',
    });
  });

  it('states plainly when no host is registered, and still offers to add one', () => {
    renderPage('hosts');
    // The empty state must point at the next action, not just report a void.
    expect(screen.getByTestId('hosts-empty')).toHaveTextContent('No hosts yet');
    expect(screen.getByTestId('add-host')).toHaveTextContent('Add a host');
  });

  it('Add a host shows the server’s one command with Copy, and Close closes it', async () => {
    vi.spyOn(api, 'hostJoinStart').mockResolvedValue({
      code: 'C1',
      expiresAt: Date.now() + 900_000,
      via: 'public',
      command: 'curl -fsSL https://patch.example/api/daemon/install.sh | sh -s -- --join C1',
    });
    vi.spyOn(api, 'hostJoinStatus').mockResolvedValue({
      stage: 'waiting',
      expiresAt: Date.now() + 900_000,
    });
    const write = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: write } });
    renderPage('hosts');
    expect(screen.queryByTestId('add-host-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('add-host'));
    expect(screen.getByTestId('add-host-panel')).toBeInTheDocument();
    expect(screen.getByTestId('add-host')).toBeDisabled();
    expect(await screen.findByTestId('add-machine-command')).toHaveTextContent(
      'curl -fsSL https://patch.example/api/daemon/install.sh | sh -s -- --join C1',
    );
    fireEvent.click(screen.getByTestId('add-machine-copy'));
    expect(write).toHaveBeenCalledWith(
      'curl -fsSL https://patch.example/api/daemon/install.sh | sh -s -- --join C1',
    );
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('add-host-close'));
    expect(screen.queryByTestId('add-host-panel')).toBeNull();
    expect(screen.getByTestId('add-host')).toBeEnabled();
  });
});

// spec/02 § Host identity — a host always has a name, and renaming it is
// said to that host, not patched locally.
describe('Settings → Hosts → rename', () => {
  beforeEach(() => {
    reportHost('host-a', { hostName: 'laptop' });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderPage('hosts');
  });

  const field = (): HTMLInputElement =>
    screen.getByTestId('host-host-a-name-input') as HTMLInputElement;
  const renames = (): unknown[] =>
    send.mock.calls.map((c) => c[0]).filter((e) => (e as { type: string }).type === 'host.rename');

  it('commits on ↵ via host.rename, trimmed', () => {
    fireEvent.change(field(), { target: { value: '  desk  ' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(renames()).toEqual([{ type: 'host.rename', hostId: 'host-a', hostName: 'desk' }]);
  });

  it('commits on blur via host.rename', () => {
    fireEvent.change(field(), { target: { value: 'desk' } });
    fireEvent.blur(field());
    expect(renames()).toEqual([{ type: 'host.rename', hostId: 'host-a', hostName: 'desk' }]);
  });

  it('refuses an empty name, saying so, rather than leaving a nameless host', () => {
    fireEvent.change(field(), { target: { value: '   ' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    fireEvent.blur(field());
    expect(renames()).toEqual([]);
    expect(errors()).toContain('Name needed');
  });

  it('Escape restores the reported name and sends nothing', () => {
    fireEvent.change(field(), { target: { value: 'desk' } });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field()).toHaveValue('laptop');
    fireEvent.blur(field());
    expect(renames()).toEqual([]);
  });

  it('sends nothing when the name is unchanged', () => {
    fireEvent.keyDown(field(), { key: 'Enter' });
    fireEvent.blur(field());
    expect(renames()).toEqual([]);
  });
});

describe('Settings → Hosts → a host that reports while its page is open', () => {
  it('fills the name field with the name it reports', () => {
    // Opened before the host had said anything, the field had nothing to
    // show. Once it reports, the field must hold its name — not stay empty and
    // then refuse the blur as "a host name cannot be empty".
    usePresenceStore.getState().setHostOnline('host-z', true);
    renderPage('hosts');
    expect(screen.getByTestId('host-host-z-unreported')).toBeInTheDocument();
    act(() => reportHost('host-z', { hostName: 'desk' }));
    const field = screen.getByTestId('host-host-z-name-input') as HTMLInputElement;
    expect(field).toHaveValue('desk');
    fireEvent.blur(field);
    expect(errors()).not.toContain('Name needed');
    expect(send).not.toHaveBeenCalled();
  });

  it('follows a rename made elsewhere rather than keeping the old name', () => {
    usePresenceStore.getState().setHostOnline('host-z', true);
    reportHost('host-z', { hostName: 'desk' });
    renderPage('hosts');
    expect(screen.getByTestId('host-host-z-name-input')).toHaveValue('desk');
    act(() => reportHost('host-z', { hostName: 'studio' }));
    expect(screen.getByTestId('host-host-z-name-input')).toHaveValue('studio');
  });
});

// Removing a host from the account (spec/11 § Host installation). It is
// the one irreversible thing on the page, so it is confirmed first, and it is a
// server call — the host may well be offline when someone gives up on it.
describe('Settings → Hosts → remove', () => {
  beforeEach(() => {
    reportHost('host-a', { hostName: 'laptop' });
    reportHost('host-b', { hostName: 'beta', runsManager: false });
    // A third host is the Manager's home, so removing either of these is plain.
    reportHost('host-c', { hostName: 'home-box' });
    fetchRoutes['GET /api/manager/home'] = () => json(200, { hostId: 'host-c' });
  });

  const hostRemoveCalls = (): Array<{ url: string; method: string }> =>
    fetchCalls.filter((c) => c.url.startsWith('/api/hosts/'));

  it('asks first, and a cancelled confirm sends nothing', async () => {
    renderPage('hosts');
    openRow('host-a');
    fireEvent.click(screen.getByTestId('host-host-a-remove'));
    const modal = await screen.findByTestId('confirm-modal');
    expect(modal).toHaveTextContent('Remove laptop');
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    await waitFor(() => expect(screen.queryByTestId('confirm-modal')).toBeNull());
    expect(hostRemoveCalls()).toEqual([]);
    expect(usePresenceStore.getState().hosts['host-a']).toBeDefined();
    expect(screen.getByTestId('host-host-a')).toBeInTheDocument();
  });

  it('confirmed, DELETEs /api/hosts/<id> and drops the host from the store and the page', async () => {
    fetchRoutes['DELETE /api/hosts/host-a'] = () => json(200, { ok: true, hosts: [] });
    renderPage('hosts');
    openRow('host-a');
    fireEvent.click(screen.getByTestId('host-host-a-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(screen.queryByTestId('host-host-a')).toBeNull());
    expect(hostRemoveCalls()).toEqual([{ url: '/api/hosts/host-a', method: 'DELETE' }]);
    expect(usePresenceStore.getState().hosts['host-a']).toBeUndefined();
    expect(screen.queryByTestId('host-detail-host-a')).toBeNull();
    // The other host is untouched.
    expect(screen.getByTestId('host-host-b')).toBeInTheDocument();
    expect(errors()).toEqual([]);
  });

  it('goes through api.removeHost naming that host', async () => {
    const remove = vi.spyOn(api, 'removeHost').mockResolvedValue({ ok: true, hosts: [] });
    renderPage('hosts');
    openRow('host-b');
    fireEvent.click(screen.getByTestId('host-host-b-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('host-b'));
    await waitFor(() => expect(usePresenceStore.getState().hosts['host-b']).toBeUndefined());
    expect(usePresenceStore.getState().hosts['host-a']).toBeDefined();
  });

  it('a 404 says the server has no such host', async () => {
    fetchRoutes['DELETE /api/hosts/host-a'] = () => json(404, { error: 'host_not_found' });
    renderPage('hosts');
    openRow('host-a');
    fireEvent.click(screen.getByTestId('host-host-a-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(errors()).toContain('Host not found: host-a'));
    expect(usePresenceStore.getState().hosts['host-a']).toBeDefined();
  });

  it('any other failure is said verbatim and the host stays', async () => {
    fetchRoutes['DELETE /api/hosts/host-a'] = () => json(500, { error: 'database_locked' });
    renderPage('hosts');
    openRow('host-a');
    fireEvent.click(screen.getByTestId('host-host-a-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(errors()).toContain('Remove failed: database_locked'));
    expect(usePresenceStore.getState().hosts['host-a']).toBeDefined();
    expect(screen.getByTestId('host-host-a')).toBeInTheDocument();
    expect(screen.getByTestId('host-detail-host-a')).toBeInTheDocument();
  });

  // spec/06 § Changing home: the Manager never moves by itself.
  it('the Manager home is not removed: it asks for a new home first and sends no DELETE', async () => {
    fetchRoutes['GET /api/manager/home'] = () => json(200, { hostId: 'host-a' });
    renderPage('hosts');
    openRow('host-a');
    fireEvent.click(screen.getByTestId('host-host-a-remove'));
    const modal = await screen.findByTestId('confirm-modal');
    expect(modal).toHaveTextContent("laptop is the Manager's home");
    fireEvent.click(screen.getByTestId('confirm-ok'));
    expect(await screen.findByTestId('manager-page')).toBeInTheDocument();
    expect(hostRemoveCalls()).toEqual([]);
    expect(usePresenceStore.getState().hosts['host-a']).toBeDefined();
  });

  it("the server's refusal to remove the home is said in its own words", async () => {
    const said = "laptop is the Manager's home. Choose a new home in Settings → Manager.";
    fetchRoutes['DELETE /api/hosts/host-a'] = () =>
      json(409, { error: 'manager_home', message: said, hostId: 'host-a' });
    renderPage('hosts');
    openRow('host-a');
    fireEvent.click(screen.getByTestId('host-host-a-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(errors()).toContain(`Remove failed: ${said}`));
    expect(usePresenceStore.getState().hosts['host-a']).toBeDefined();
  });

  it('the only host can be removed without asking about the Manager', async () => {
    clearHosts();
    reportHost('host-a', { hostName: 'laptop' });
    fetchRoutes['DELETE /api/hosts/host-a'] = () => json(200, { ok: true, hosts: [] });
    renderPage('hosts');
    openRow('host-a');
    fireEvent.click(screen.getByTestId('host-host-a-remove'));
    expect(await screen.findByTestId('confirm-modal')).toHaveTextContent('Remove laptop');
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() => expect(usePresenceStore.getState().hosts['host-a']).toBeUndefined());
    expect(fetchCalls.some((c) => c.url === '/api/manager/home')).toBe(false);
  });
});

const FEEDBACK_MEMORY: ClaudeMemoryEntry = {
  project: 'portfolio',
  file: 'feedback_tests.md',
  name: 'feedback_tests',
  description: 'write real tests',
  memoryType: 'feedback',
};

describe('Settings → Memories → Claude Code memory entries', () => {
  it('says a host has not sent its memories yet rather than showing none', () => {
    reportHost('host-a', { hostName: 'laptop' });
    renderPage('memories');
    expect(screen.getByTestId('host-host-a-memory-unreported')).toHaveTextContent('laptop');
    expect(screen.queryByTestId('host-host-a-memory-empty')).toBeNull();
  });

  it('shows every memory entry once reported', () => {
    reportHost('host-a', { hostName: 'laptop' });
    reportClaudeSettings('host-a', [FEEDBACK_MEMORY]);
    renderPage('memories');
    const item = screen.getByTestId('host-host-a-memory-portfolio-feedback_tests.md');
    expect(item).toHaveTextContent('feedback_tests');
    expect(item).toHaveTextContent('write real tests');
  });

  it('says there are no memory entries rather than showing an empty list', () => {
    reportHost('host-a', { hostName: 'laptop' });
    reportClaudeSettings('host-a', []);
    renderPage('memories');
    expect(screen.getByTestId('host-host-a-memory-empty')).toBeInTheDocument();
  });

  it('deleting an entry asks first, and a cancelled confirm sends nothing', async () => {
    reportHost('host-a', { hostName: 'laptop' });
    usePresenceStore.getState().setHostOnline('host-a', true);
    reportClaudeSettings('host-a', [FEEDBACK_MEMORY]);
    renderPage('memories');
    fireEvent.click(screen.getByTestId('host-host-a-memory-portfolio-feedback_tests.md-remove'));
    expect(await screen.findByTestId('confirm-modal')).toHaveTextContent('feedback_tests');
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    await waitFor(() => expect(screen.queryByTestId('confirm-modal')).toBeNull());
    expect(send).not.toHaveBeenCalled();
  });

  it('a confirmed delete sends host.claude_memory_delete naming the entry', async () => {
    reportHost('host-a', { hostName: 'laptop' });
    usePresenceStore.getState().setHostOnline('host-a', true);
    reportClaudeSettings('host-a', [FEEDBACK_MEMORY]);
    renderPage('memories');
    fireEvent.click(screen.getByTestId('host-host-a-memory-portfolio-feedback_tests.md-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        type: 'host.claude_memory_delete',
        hostId: 'host-a',
        project: 'portfolio',
        file: 'feedback_tests.md',
      }),
    );
    // Not patched locally: the list settles on the host's own report.
    expect(
      screen.getByTestId('host-host-a-memory-portfolio-feedback_tests.md'),
    ).toBeInTheDocument();
  });

  it('refuses to delete on an offline host, naming it, rather than sending a doomed frame', async () => {
    reportHost('host-a', { hostName: 'laptop' });
    usePresenceStore.getState().setHostOnline('host-a', false);
    reportClaudeSettings('host-a', [{ ...FEEDBACK_MEMORY, description: '' }]);
    renderPage('memories');
    fireEvent.click(screen.getByTestId('host-host-a-memory-portfolio-feedback_tests.md-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() =>
      expect(errors().some((m) => m.includes('laptop') && /offline/.test(m))).toBe(true),
    );
    expect(send).not.toHaveBeenCalled();
  });
});

// Settings → Hosts → Project folders used to add and remove a host's
// designated project roots (`host.folder_add` / `host.folder_remove`). The
// reorganised Settings dropped the feature: folders are chosen where a chat is
// started. These pin that it is gone rather than half-present — a control that
// still rendered here with nothing wired behind it would be worse than none.
describe('Settings no longer manages project folders', () => {
  beforeEach(() => {
    reportHost('host-a', { hostName: 'laptop' });
    usePresenceStore.getState().setHostOnline('host-a', true);
    usePresenceStore.getState().setHostFolders('host-a', ['/srv/patch'], ['/tmp/elsewhere']);
    reportClaudeSettings('host-a');
  });

  function expectNoFolderControls(): void {
    expect(screen.queryByText(/project folders/i)).toBeNull();
    expect(document.querySelector('[data-testid^="host-host-a-folder"]')).toBeNull();
    expect(screen.queryByText('/srv/patch')).toBeNull();
  }

  it('the Hosts page offers no folder controls', () => {
    renderPage('hosts');
    expect(screen.getByTestId('host-detail-host-a')).toBeInTheDocument();
    expectNoFolderControls();
  });

  it('the Agent page offers no folder controls', () => {
    renderPage('agent');
    expect(screen.getByTestId('settings-agent')).toBeInTheDocument();
    expectNoFolderControls();
    expect(
      send.mock.calls.some((c) => /^host\.folder_/.test((c[0] as { type: string }).type)),
    ).toBe(false);
  });
});

// spec/04 § Spawn: the same folder string on two hosts is two different
// directories, so a chat must say which host it is running on. Nothing in
// the chat UI named the host at all.
describe('chat header names its host', () => {
  it('names the host in the title hover, alongside the folder', async () => {
    reportHost('host-b', { hostName: 'beta-box' });
    const { ChatHeader } = await import('../components/ChatHeader.js');
    render(
      <MemoryRouter>
        <ChatHeader
          row={
            {
              chatId: '01TEST',
              hostId: 'host-b',
              folder: '/work/proj',
              name: 'A chat',
              pinned: false,
              todos: [],
            } as never
          }
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('chat-title')).toHaveAttribute('title', 'proj · beta-box');
  });

  it('falls back to the host id while that host has not reported a name', async () => {
    const { ChatHeader } = await import('../components/ChatHeader.js');
    render(
      <MemoryRouter>
        <ChatHeader
          row={
            {
              chatId: '01TEST2',
              hostId: 'host-unknown',
              folder: '/work/proj',
              name: 'A chat',
              pinned: false,
              todos: [],
            } as never
          }
        />
      </MemoryRouter>,
    );
    // Shown, not hidden — "which host" has no safe default answer.
    expect(screen.getByTestId('chat-title')).toHaveAttribute('title', 'proj · host-unknown');
  });
});

// The new-chat screen must announce a host that cannot run a turn, not let
// someone discover it by opening the model picker. It is stated once, with a
// link to connect; the folder and message stay open and there is no model to pick.
describe('no connected account on the new-chat screen', () => {
  it('states it once and leaves the folder open with no model picker', async () => {
    reportHost('host-a', { hostName: 'laptop' });
    setSharedAccounts({ claude: [{ connected: false }] });
    const { NewChatRoute } = await import('../routes/NewChatRoute.js');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NewChatRoute ws={null} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const blocked = await screen.findByTestId('new-chat-setup-reason');
    expect(blocked).toHaveTextContent('Connect a provider to send.');
    expect(screen.queryByTestId('composer-signed-out')).toBeNull();
    expect(screen.getByTestId('folder-invite-choose')).toBeEnabled();
    expect(screen.queryByTestId('new-chat-folder-pill')).toBeNull();
    expect(screen.queryByTestId('new-chat-model')).toBeNull();
  });
});

describe('This Mac (spec/02 § Desktop app and the local host)', () => {
  function withBridge(
    status: { installed: boolean; hostId: string | null },
    result = { ok: true, exitCode: 0, output: 'service started' },
  ) {
    const bridge = {
      status: vi.fn().mockResolvedValue(status),
      defaultName: vi.fn().mockResolvedValue("Tom's MacBook Pro"),
      install: vi.fn().mockResolvedValue(result),
    };
    (window as unknown as { patch?: unknown }).patch = { localHost: bridge };
    return bridge;
  }
  afterEach(() => {
    delete (window as unknown as { patch?: unknown }).patch;
  });

  it('is absent in a browser', async () => {
    renderPage('hosts');
    await screen.findByTestId('settings-hosts');
    expect(screen.queryByTestId('this-mac')).not.toBeInTheDocument();
  });

  it('is absent once this Mac runs a host', async () => {
    const bridge = withBridge({ installed: true, hostId: 'mac' });
    renderPage('hosts');
    await waitFor(() => expect(bridge.status).toHaveBeenCalled());
    expect(screen.queryByTestId('this-mac')).not.toBeInTheDocument();
  });

  it('asks for a name, prefilled with the computer name, and installs with it', async () => {
    const bridge = withBridge({ installed: false, hostId: null });
    fetchRoutes['POST /api/auth/daemon/pair/start'] = () =>
      json(200, { nonce: 'fresh-code-0123456789', expiresAt: 1 });
    renderPage('hosts');
    fireEvent.click(await screen.findByTestId('this-mac-install'));
    const input = await screen.findByTestId('this-mac-name');
    expect(input).toHaveValue("Tom's MacBook Pro");
    expect(bridge.install).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Studio Mac' } });
    fireEvent.click(screen.getByTestId('this-mac-confirm'));
    await waitFor(() =>
      expect(bridge.install).toHaveBeenCalledWith('fresh-code-0123456789', 'Studio Mac'),
    );
  });

  it('installs with a freshly minted pairing code', async () => {
    const bridge = withBridge({ installed: false, hostId: null });
    fetchRoutes['POST /api/auth/daemon/pair/start'] = () =>
      json(200, { nonce: 'fresh-code-0123456789', expiresAt: 1 });
    renderPage('hosts');
    fireEvent.click(await screen.findByTestId('this-mac-install'));
    fireEvent.click(await screen.findByTestId('this-mac-confirm'));
    await waitFor(() =>
      expect(bridge.install).toHaveBeenCalledWith('fresh-code-0123456789', "Tom's MacBook Pro"),
    );
    expect(screen.queryByTestId('this-mac-error')).not.toBeInTheDocument();
  });

  it("says why an install failed, in the installer's words", async () => {
    withBridge(
      { installed: false, hostId: null },
      { ok: false, exitCode: 75, output: 'patch install: the pairing code could not be submitted' },
    );
    fetchRoutes['POST /api/auth/daemon/pair/start'] = () =>
      json(200, { nonce: 'fresh-code-0123456789', expiresAt: 1 });
    renderPage('hosts');
    fireEvent.click(await screen.findByTestId('this-mac-install'));
    fireEvent.click(await screen.findByTestId('this-mac-confirm'));
    expect(await screen.findByTestId('this-mac-error')).toHaveTextContent(
      'the pairing code could not be submitted',
    );
  });
});

describe('machineLabel', () => {
  it('says the platform and chip in words', () => {
    expect(machineLabel('darwin', 'arm64')).toBe('macOS · Apple Silicon');
    expect(machineLabel('darwin', 'x64')).toBe('macOS · Intel');
    expect(machineLabel('linux', 'x64')).toBe('Linux · x64');
  });
});

// spec/11 § Replacing a host: a new machine takes over this host's chats.
describe('Settings → Hosts → Replace with…', () => {
  const plan = (missing: string[]) => ({
    from: { hostId: 'host-a', name: 'laptop' },
    to: { hostId: 'host-b', name: 'beta' },
    chats: 3,
    folders: [
      { folder: '/work/a', chats: 2, present: true },
      { folder: '/work/b', chats: 1, present: !missing.includes('/work/b') },
    ],
    missing,
    sessions: [{ provider: 'claude', path: '~/.patch/chats/<chat id>/claude', chats: 3 }],
    assumedHome: '~/.patch',
    jobs: [{ jobId: 'j1', name: 'morning digest' }],
  });
  beforeEach(() => {
    reportHost('host-a', { hostName: 'laptop' });
    reportHost('host-b', { hostName: 'beta', runsManager: false });
  });

  it('choosing the new host lists each folder, which are missing, and where sessions live', async () => {
    fetchRoutes['GET /api/hosts/host-a/replace?with=host-b'] = () => json(200, plan(['/work/b']));
    renderPage('hosts');
    openRow('host-a');
    fireEvent.change(screen.getByTestId('host-host-a-replace'), { target: { value: 'host-b' } });
    const panel = await screen.findByTestId('host-host-a-replace-plan');
    expect(panel).toHaveTextContent('beta takes over 3 chats');
    expect(screen.getAllByTestId('replace-folder')).toHaveLength(1);
    expect(screen.getByTestId('replace-folder-missing')).toHaveTextContent('/work/b');
    expect(screen.getByTestId('replace-sessions')).toHaveTextContent(
      '~/.patch/chats/<chat id>/claude',
    );
    expect(screen.getByTestId('replace-assumed-home')).toHaveTextContent(
      'Assumes laptop keeps Patch in ~/.patch',
    );
    expect(screen.getByTestId('replace-jobs')).toHaveTextContent('morning digest');
  });

  it('with a folder missing, it asks first and sends the missing folders it was told to go without', async () => {
    fetchRoutes['GET /api/hosts/host-a/replace?with=host-b'] = () => json(200, plan(['/work/b']));
    const replace = vi
      .spyOn(api, 'replaceHost')
      .mockResolvedValue({ ok: true, moved: 3, withoutFolders: ['/work/b'], hosts: [] });
    renderPage('hosts');
    openRow('host-a');
    fireEvent.change(screen.getByTestId('host-host-a-replace'), { target: { value: 'host-b' } });
    fireEvent.click(await screen.findByTestId('replace-confirm'));
    expect(await screen.findByTestId('confirm-modal')).toHaveTextContent('/work/b');
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('host-a', 'host-b', ['/work/b']));
    await waitFor(() => expect(usePresenceStore.getState().hosts['host-a']).toBeUndefined());
  });

  it('with every folder present it replaces without asking again; a refusal is said in the server’s words', async () => {
    fetchRoutes['GET /api/hosts/host-a/replace?with=host-b'] = () => json(200, plan([]));
    fetchRoutes['POST /api/hosts/host-a/replace'] = () =>
      json(502, { error: 'chats_not_taken', message: 'beta could not take 1 of 3 chats' });
    renderPage('hosts');
    openRow('host-a');
    fireEvent.change(screen.getByTestId('host-host-a-replace'), { target: { value: 'host-b' } });
    fireEvent.click(await screen.findByTestId('replace-confirm'));
    await waitFor(() =>
      expect(useUiStore.getState().errors).toContainEqual(
        expect.objectContaining({
          message: 'Replace host failed',
          detail: 'beta could not take 1 of 3 chats',
        }),
      ),
    );
    expect(usePresenceStore.getState().hosts['host-a']).toBeDefined();
  });
});
