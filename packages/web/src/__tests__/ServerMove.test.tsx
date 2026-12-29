// Settings → Server → Move (spec/14 § Server): each screen, driven by the server's records.
import { usePresenceStore } from '@patch/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ServerMovePreflight, ServerMoveRecord } from '@patch/wire';
import { SettingsPageView } from '../routes/settings/SettingsPageView.js';
import { SettingsNavProvider } from '../routes/settings/ui.js';
import { useUiStore } from '../stores/uiStore.js';
import { useServerMoveStore } from '../stores/serverMoveStore.js';

const GB = 1024 ** 3;
const INFO = { version: '0.9.412', machine: 'Mac mini', dataDir: '/data', dataBytes: GB };
const PREFLIGHT: ServerMovePreflight = {
  eligible: true,
  dataBytes: GB,
  dataFiles: 40,
  largeCopyBytes: 2 * GB,
  targets: [
    { hostId: 'h-mini', name: 'Mac mini', online: true, eligible: true, current: true },
    { hostId: 'h-box', name: 'patch-box', online: true, eligible: true },
    {
      hostId: 'h-old',
      name: 'old-pc',
      online: true,
      eligible: false,
      reason: 'This host needs updating before it can take the server.',
    },
  ],
};

const STEPS = ['install', 'stop', 'copy', 'start', 'reconnect'] as const;
function record(over: Partial<ServerMoveRecord>, at: number): ServerMoveRecord {
  return {
    moveId: 'm1',
    state: 'running',
    targetHostId: 'h-box',
    targetName: 'patch-box',
    steps: STEPS.map((step, i) => ({
      step,
      status: i < at ? 'done' : i === at ? 'active' : 'pending',
    })),
    cancellable: true,
    startedAt: 1,
    updatedAt: 2,
    ...over,
  };
}

const calls: { path: string; method: string; body: unknown }[] = [];
let preflight: unknown = PREFLIGHT;
let startStatus = 200;
let stepStatus = 200;

beforeEach(() => {
  calls.length = 0;
  preflight = PREFLIGHT;
  startStatus = 200;
  stepStatus = 200;
  useServerMoveStore.setState({ move: null });
  usePresenceStore.setState({ hosts: {} });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (path === '/api/server') return new Response(JSON.stringify(INFO));
      if (path === '/api/server-move/preflight') return new Response(JSON.stringify(preflight));
      if (path === '/api/server-move' && method === 'POST') {
        return startStatus === 200
          ? new Response(JSON.stringify({ move: record({}, 0) }))
          : new Response(
              JSON.stringify({ error: 'host_offline', message: 'patch-box is offline.' }),
              {
                status: startStatus,
              },
            );
      }
      if (/^\/api\/server-move\/(cancel|confirm)$/.test(path) && stepStatus !== 200) {
        return new Response(JSON.stringify({ error: 'move_failed', message: 'no' }), {
          status: stepStatus,
        });
      }
      if (path === '/api/auth/daemon/join/start') {
        return new Response(JSON.stringify({ code: 'c1', command: 'curl install | sh' }));
      }
      return new Response('{}');
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsNavProvider value={() => {}}>
        <SettingsPageView pageId="server" />
      </SettingsNavProvider>
    </QueryClientProvider>,
  );
}

const post = (path: string): boolean => calls.some((c) => c.path === path && c.method === 'POST');

async function openMoveScreen(): Promise<void> {
  renderPage();
  fireEvent.click(await screen.findByTestId('server-move-open'));
}

async function openMove(): Promise<void> {
  await openMoveScreen();
  await screen.findByTestId('move-targets');
}

describe('Move: choose', () => {
  it('lists hosts, greys the current server and a host that cannot take it, and offers Another device', async () => {
    await openMove();
    await waitFor(() =>
      expect(screen.getByTestId('move-target-h-mini')).toHaveTextContent('Current server'),
    );
    expect(screen.getByLabelText(/Mac mini/)).toBeDisabled();
    expect(screen.getByLabelText(/old-pc/)).toBeDisabled();
    expect(screen.getByTestId('move-target-h-old')).toHaveTextContent('needs updating');
    expect(screen.getByLabelText(/patch-box/)).toBeEnabled();
    expect(screen.getByLabelText(/Another device/)).toBeEnabled();
    expect(screen.getByTestId('move-start')).toBeDisabled();
  });

  it('greys a host only when the server says it is current, not by its name', async () => {
    preflight = {
      ...PREFLIGHT,
      targets: PREFLIGHT.targets.map(({ current: _c, ...t }) => t),
    };
    await openMove();
    expect(screen.getByLabelText(/Mac mini/)).toBeEnabled();
    expect(screen.queryByText('Current server')).toBeNull();
  });

  it('starts the move on the chosen host', async () => {
    await openMove();
    fireEvent.click(screen.getByLabelText(/patch-box/));
    fireEvent.click(screen.getByTestId('move-start'));
    await waitFor(() => expect(post('/api/server-move')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ targetHostId: 'h-box' });
    await waitFor(() => expect(screen.queryByTestId('move-targets')).toBeNull());
    act(() => useServerMoveStore.getState().set(record({}, 0)));
    act(() => useServerMoveStore.getState().set(null));
    expect(await screen.findByTestId('server-machine')).toBeInTheDocument();
  });

  it('says the data size when it is large, and confirms it on start', async () => {
    preflight = { ...PREFLIGHT, dataBytes: 3 * GB };
    await openMove();
    expect(screen.getByTestId('move-size')).toHaveTextContent('3.0 GB');
    fireEvent.click(screen.getByLabelText(/patch-box/));
    fireEvent.click(screen.getByTestId('move-start'));
    await waitFor(() => expect(post('/api/server-move')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      targetHostId: 'h-box',
      confirmLargeCopy: true,
    });
  });

  it('shows no size note for a small folder', async () => {
    await openMove();
    expect(screen.queryByTestId('move-size')).toBeNull();
  });

  it("shows the server's refusal when the start is refused", async () => {
    startStatus = 409;
    await openMove();
    fireEvent.click(screen.getByLabelText(/patch-box/));
    fireEvent.click(screen.getByTestId('move-start'));
    expect(await screen.findByTestId('move-error')).toHaveTextContent('patch-box is offline.');
  });

  it('says why a server reached by address cannot be moved', async () => {
    preflight = {
      ...PREFLIGHT,
      eligible: false,
      reason: 'This server is reached by its own address.',
      targets: [],
    };
    await openMoveScreen();
    expect(await screen.findByTestId('move-ineligible')).toHaveTextContent('own address');
    expect(screen.queryByTestId('move-start')).toBeNull();
  });
});

describe('Move: another device', () => {
  it('shows the join command and waits, then selects the host that appears', async () => {
    await openMove();
    fireEvent.click(screen.getByLabelText(/Another device/));
    expect(await screen.findByTestId('add-machine-command')).toHaveTextContent('curl install');
    expect(screen.getByTestId('move-waiting')).toHaveTextContent('Waiting for it to connect');
    expect(screen.getByTestId('move-start')).toBeDisabled();

    preflight = {
      ...PREFLIGHT,
      targets: [
        ...PREFLIGHT.targets,
        { hostId: 'h-new', name: 'nas', online: true, eligible: true },
      ],
    };
    act(() => {
      usePresenceStore.getState().setHostOnline('h-new', true);
      usePresenceStore.getState().setHostReport({
        type: 'host.host',
        hostId: 'h-new',
        hostName: 'nas',
      } as never);
    });
    await waitFor(() => expect(screen.getByLabelText(/nas/)).toBeChecked());
    expect(screen.queryByTestId('move-waiting')).toBeNull();
    expect(screen.getByTestId('move-start')).toBeEnabled();
  });
});

describe('Move: progress', () => {
  function show(r: ServerMoveRecord): void {
    renderPage();
    act(() => useServerMoveStore.getState().set(r));
  }

  it('lists the steps in order with the copy and reconnect figures and a bar', () => {
    show(record({ copy: { files: 9, filesDone: 5, bytes: 4096, bytesDone: 1024 } }, 2));
    expect(screen.getByRole('heading', { name: 'Moving to patch-box' })).toBeInTheDocument();
    expect(screen.getByTestId('move-unavailable')).toHaveTextContent(
      'Chats are unavailable until this finishes',
    );
    const items = screen.getByTestId('move-steps').querySelectorAll('li');
    expect([...items].map((li) => li.getAttribute('data-testid'))).toEqual(
      STEPS.map((s) => `move-step-${s}`),
    );
    expect(screen.getByTestId('move-step-copy')).toHaveTextContent(
      'Copy the data folder1 KB of 4 KB',
    );
    expect(screen.getByTestId('move-bar')).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByTestId('move-step-install')).toHaveAttribute('data-status', 'done');
    expect(screen.getByTestId('move-step-start')).toHaveAttribute('data-status', 'pending');
  });

  it('counts hosts reconnecting', () => {
    show(record({ hosts: { expected: 3, reconnected: 2 } }, 4));
    expect(screen.getByTestId('move-step-reconnect')).toHaveTextContent('2 of 3');
    expect(screen.queryByTestId('move-bar')).toBeNull();
  });

  it('offers Cancel only while the move is cancellable', async () => {
    show(record({}, 2));
    fireEvent.click(screen.getByTestId('move-cancel'));
    await waitFor(() => expect(post('/api/server-move/cancel')).toBe(true));
    act(() => useServerMoveStore.getState().set(record({ cancellable: false }, 3)));
    expect(screen.queryByTestId('move-cancel')).toBeNull();
  });

  it('says so where Cancel or Done was pressed when the server refuses it', async () => {
    stepStatus = 409;
    useUiStore.setState({ errors: [] });
    show(record({}, 2));
    fireEvent.click(screen.getByTestId('move-cancel'));
    await waitFor(() => expect(useUiStore.getState().errors).toHaveLength(1));
    useUiStore.setState({ errors: [] });
    act(() => useServerMoveStore.getState().set(record({ state: 'done', cancellable: false }, 5)));
    fireEvent.click(screen.getByTestId('move-done'));
    await waitFor(() => expect(useUiStore.getState().errors).toHaveLength(1));
  });

  it('follows each record the server sends', () => {
    show(record({}, 0));
    expect(screen.getByTestId('move-step-install')).toHaveAttribute('data-status', 'active');
    act(() => useServerMoveStore.getState().set(record({}, 3)));
    expect(screen.getByTestId('move-step-install')).toHaveAttribute('data-status', 'done');
    expect(screen.getByTestId('move-step-start')).toHaveAttribute('data-status', 'active');
  });

  it('is done with every step ticked and a Done that confirms it', async () => {
    show(record({ state: 'done', cancellable: false, hosts: { expected: 3, reconnected: 3 } }, 5));
    expect(screen.getByRole('heading', { name: 'Server moved' })).toBeInTheDocument();
    for (const s of STEPS)
      expect(screen.getByTestId(`move-step-${s}`)).toHaveAttribute('data-status', 'done');
    expect(screen.queryByTestId('move-unavailable')).toBeNull();
    expect(screen.getByTestId('move-old-copy')).toHaveTextContent(/copy of this server’s data/);
    fireEvent.click(screen.getByTestId('move-done'));
    await waitFor(() => expect(post('/api/server-move/confirm')).toBe(true));
    act(() => useServerMoveStore.getState().set(null));
    expect(await screen.findByTestId('server-machine')).toBeInTheDocument();
  });

  it('says why a move failed', () => {
    const r = record(
      {
        state: 'failed',
        cancellable: false,
        reason: 'The copy did not match; the old server is still running.',
      },
      2,
    );
    r.steps[2] = { step: 'copy', status: 'failed' };
    show(r);
    expect(screen.getByRole('heading', { name: 'Move failed' })).toBeInTheDocument();
    expect(screen.getByTestId('move-reason')).toHaveTextContent('old server is still running');
    expect(screen.getByTestId('move-step-copy')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('move-done')).toHaveTextContent('Close');
  });

  it('says a move was cancelled', () => {
    show(record({ state: 'cancelled', cancellable: false, reason: 'Cancelled.' }, 2));
    expect(screen.getByRole('heading', { name: 'Move cancelled' })).toBeInTheDocument();
    expect(screen.getByTestId('move-reason')).toHaveTextContent('Cancelled.');
  });
});
