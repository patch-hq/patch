// The one update prompt, a view of the shell's `restart` state (or of the page's
// own staleness in a browser). What these pin: one banner and one Restart button;
// the button relaunches the shell when a build is staged and reloads the page
// otherwise; and nothing restarts on its own.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import {
  APP_ID_MISMATCH_DETAIL,
  UPDATE_FAILED_TITLE,
  UPDATE_INSTALLING_TITLE,
  UPDATE_READY_DETAIL,
  UPDATE_READY_TITLE,
  UpdateBanner,
  updateUrgency,
} from '../components/UpdateBanner.js';
import type { DesktopUpdaterState } from '../lib/desktopBridge.js';
import { reloadNow } from '../lib/liveUpdate.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';

vi.mock('../lib/liveUpdate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/liveUpdate.js')>()),
  reloadNow: vi.fn(),
}));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function state(over: Partial<DesktopUpdaterState> = {}): DesktopUpdaterState {
  return {
    currentVersion: '0.1.900',
    gitSha: 'abc1234',
    builtAt: '2026-09-10T09:00:00Z',
    feedUrl: 'https://patch.example/api/desktop/latest-mac.yml',
    disabledReason: null,
    lastCheckedAt: '2026-09-17T09:00:00Z',
    lastResult: 'downloaded',
    lastError: null,
    lastErrorKind: null,
    availableVersion: '0.1.971',
    downloaded: true,
    checking: false,
    restart: 'ready',
    staleSince: new Date(Date.now() - HOUR).toISOString(),
    ...over,
  };
}

function installBridge(
  s: DesktopUpdaterState,
  extra: Record<string, unknown> = {},
): { installUpdate: ReturnType<typeof vi.fn>; pageStale: ReturnType<typeof vi.fn> } {
  const bridge = { installUpdate: vi.fn(), pageStale: vi.fn(), ...extra };
  (window as unknown as { patch?: unknown }).patch = {
    getUpdaterState: () => Promise.resolve(s),
    onUpdaterState: () => () => {},
    ...bridge,
  };
  return bridge as ReturnType<typeof installBridge>;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { patch?: unknown }).patch;
  useWebUpdateStore.getState().clear();
  vi.useRealTimers();
});

describe('updateUrgency', () => {
  it('escalates with age, and only with age', () => {
    const now = Date.parse('2026-09-17T12:00:00Z');
    expect(updateUrgency(null, now)).toBe('none');
    expect(updateUrgency(new Date(now - HOUR).toISOString(), now)).toBe('ready');
    expect(updateUrgency(new Date(now - 9 * HOUR).toISOString(), now)).toBe('due');
    expect(updateUrgency(new Date(now - 4 * DAY).toISOString(), now)).toBe('overdue');
  });
});

describe('UpdateBanner', () => {
  it('shows nothing when nothing is newer', () => {
    render(<UpdateBanner />);
    expect(screen.queryByTestId('update-banner')).toBeNull();
  });

  it('shell ready: one sentence, and Restart relaunches the shell', async () => {
    const { installUpdate } = installBridge(state());
    render(<UpdateBanner />);
    const banner = await screen.findByTestId('update-banner');
    expect(banner).toHaveTextContent(UPDATE_READY_TITLE);
    expect(banner).toHaveTextContent(UPDATE_READY_DETAIL);
    expect(installUpdate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('update-banner-restart'));
    expect(installUpdate).toHaveBeenCalledTimes(1);
  });

  it('a stale page is told to the shell, and a page that is current is told too', async () => {
    const { pageStale } = installBridge(state({ restart: 'none', downloaded: false }));
    render(<UpdateBanner />);
    await waitFor(() => expect(pageStale).toHaveBeenLastCalledWith(null));
    act(() => useWebUpdateStore.getState().setAvailable('bundle-2', '2026-09-17T09:00:00Z'));
    await waitFor(() => expect(pageStale).toHaveBeenLastCalledWith('2026-09-17T09:00:00Z'));
  });

  it('the page being stale alone shows nothing until the shell says so', async () => {
    installBridge(state({ restart: 'none', downloaded: false }));
    act(() => useWebUpdateStore.getState().setAvailable('bundle-2', new Date().toISOString()));
    render(<UpdateBanner />);
    await act(async () => {});
    expect(screen.queryByTestId('update-banner')).toBeNull();
  });

  it('preparing: a download in flight shows nothing at all', async () => {
    installBridge(state({ restart: 'preparing', downloaded: false }));
    render(<UpdateBanner />);
    await act(async () => {});
    expect(screen.queryByTestId('update-banner')).toBeNull();
    expect(screen.queryByText(/downloading/i)).toBeNull();
  });

  it('a shell that carries its screens runs them on Restart, even with no new app staged', async () => {
    const bridge = installBridge(state({ restart: 'ready', downloaded: false }), {
      updateWebBundle: vi.fn(),
    });
    render(<UpdateBanner />);
    fireEvent.click(await screen.findByTestId('update-banner-restart'));
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
  });

  it('installing: says it is restarting, and the button is spent', async () => {
    installBridge(state({ restart: 'installing' }));
    render(<UpdateBanner />);
    expect(await screen.findByText(UPDATE_INSTALLING_TITLE)).toBeTruthy();
    expect(screen.getByTestId('update-banner-restart')).toBeDisabled();
  });

  it('ready with nothing staged (the page only): Restart reloads the page', async () => {
    const { installUpdate } = installBridge(state({ downloaded: false, restart: 'ready' }));
    render(<UpdateBanner />);
    fireEvent.click(await screen.findByTestId('update-banner-restart'));
    expect(installUpdate).not.toHaveBeenCalled();
    expect(reloadNow).toHaveBeenCalledTimes(1);
  });

  it('a new page only, in a browser: the same banner', () => {
    act(() => useWebUpdateStore.getState().setAvailable('bundle-2', new Date().toISOString()));
    render(<UpdateBanner />);
    expect(screen.getByTestId('update-banner')).toHaveTextContent(UPDATE_READY_TITLE);
    expect(screen.getByTestId('update-banner-restart')).toHaveTextContent('Restart');
  });

  it('a refused install says so and offers to try again', async () => {
    installBridge(
      state({
        restart: 'failed',
        lastResult: 'error',
        lastErrorKind: 'install',
        lastError: 'Could not get code signature for running application',
      }),
    );
    render(<UpdateBanner />);
    expect(await screen.findByText(UPDATE_FAILED_TITLE)).toBeTruthy();
    expect(screen.getByTestId('update-banner-restart')).toHaveTextContent('Try again');
  });

  it('an old-app-id install failure says so and offers no futile retry', async () => {
    installBridge(
      state({
        restart: 'failed',
        downloaded: false,
        lastResult: 'error',
        lastErrorKind: 'install',
        lastError: 'Could not locate update bundle for io.github.example.patch within',
      }),
    );
    render(<UpdateBanner />);
    expect(await screen.findByText(UPDATE_FAILED_TITLE)).toBeTruthy();
    expect(screen.getByTestId('update-banner-detail').textContent).toBe(APP_ID_MISMATCH_DETAIL);
    expect(screen.getByTestId('update-banner-restart')).toBeDisabled();
  });

  it('a shell that predates `restart` still offers its staged build', async () => {
    const { restart: _restart, ...legacy } = state();
    const { installUpdate } = installBridge(legacy as DesktopUpdaterState, {
      pageStale: undefined,
    });
    render(<UpdateBanner />);
    fireEvent.click(await screen.findByTestId('update-banner-restart'));
    expect(installUpdate).toHaveBeenCalledTimes(1);
  });
});
