// OfflineBanner — amber 'Reconnecting…' banner shown whenever the WS
// connection is anything other than 'connected'.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { OfflineBanner } from '../components/OfflineBanner.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useMigrationStore } from '../stores/migrationStore.js';

describe('OfflineBanner', () => {
  beforeEach(() => {
    usePresenceStore.setState({
      connection: 'offline',
      everConnected: true,
      failedAttempts: 1,
      lastClose: null,
      restarting: null,
    });
  });

  it('renders nothing when connected', () => {
    usePresenceStore.getState().setConnection('connected');
    const { container } = render(<OfflineBanner />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('offline-banner')).toBeNull();
  });

  it('renders the banner when connecting after a connection was lost', () => {
    usePresenceStore.getState().setConnection('connecting');
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toHaveTextContent('Reconnecting…');
  });

  it.each(['connecting', 'reconnecting', 'offline'] as const)(
    'renders nothing until an attempt has failed (%s)',
    (state) => {
      usePresenceStore.setState({ failedAttempts: 0 });
      usePresenceStore.getState().setConnection(state);
      const { container } = render(<OfflineBanner />);
      expect(container).toBeEmptyDOMElement();
    },
  );

  it('renders the banner with Diagnose once the first connection has failed', () => {
    usePresenceStore.setState({ everConnected: false, failedAttempts: 1 });
    usePresenceStore.getState().setConnection('reconnecting');
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toHaveTextContent('Reconnecting…');
    expect(screen.getByTestId('offline-diagnose')).toBeInTheDocument();
  });

  it('renders the banner when reconnecting', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toBeInTheDocument();
  });

  it('renders the banner when offline', () => {
    usePresenceStore.getState().setConnection('offline');
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toBeInTheDocument();
  });

  // spec/12 § Connection diagnostics screen: 'Reconnecting…' on its own is a
  // dead end — the banner must open the diagnostics screen.
  it('Diagnose opens the connection diagnostics screen', () => {
    useUiStore.setState({ diagnosticsOpen: false });
    usePresenceStore.getState().setConnection('reconnecting');
    render(<OfflineBanner />);
    fireEvent.click(screen.getByTestId('offline-diagnose'));
    expect(useUiStore.getState().diagnosticsOpen).toBe(true);
    useUiStore.setState({ diagnosticsOpen: false });
  });

  it('shows Restarting with the target version, live, instead of a bare "Reconnecting…"', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    usePresenceStore.getState().setRestarting({ version: '1.2.4', at: Date.now() });
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toHaveTextContent('Restarting into 1.2.4');
  });

  it('says plain Restarting, without the version, when Update automatically is off', () => {
    const prefs = usePreferencesStore.getState().preferences;
    usePreferencesStore.setState({ preferences: { ...prefs, autoUpdateHosts: false } });
    usePresenceStore.getState().setConnection('reconnecting');
    usePresenceStore.getState().setRestarting({ version: '1.2.4', at: Date.now() });
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toHaveTextContent(/^Restarting$/);
    usePreferencesStore.setState({ preferences: { ...prefs, autoUpdateHosts: true } });
  });

  it('says plain Restarting when the notice carries no version', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    usePresenceStore.getState().setRestarting({ version: null, at: 1 });
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toHaveTextContent(/^Restarting$/);
  });

  it('shows Reconnecting… for an unplanned drop', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    usePresenceStore.getState().noteWsClose({ code: 1006, reason: '', at: 2 });
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toHaveTextContent('Reconnecting…');
  });
});

describe('OfflineBanner while the server migrates', () => {
  const body = (chatsDone: number) => ({
    ok: true,
    migrating: {
      phase: 'importing',
      chatsDone,
      chatsTotal: 18691,
      bytesDone: 0,
      bytesTotal: 0,
      tick: 1,
    },
  });

  beforeEach(() => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      failedAttempts: 1,
      lastClose: null,
      restarting: null,
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    useMigrationStore.getState().set(null);
  });

  it('shows the progress in place of Reconnecting, and asks again at Retry-After', async () => {
    vi.useFakeTimers();
    let n = 0;
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(body(n++ === 0 ? 4210 : 5000)), {
          status: 200,
          headers: { 'retry-after': '2' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(<OfflineBanner />);
    });
    expect(screen.getByTestId('migration-banner')).toHaveTextContent(
      'Updating records · 4,210 of 18,691 chats',
    );
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    expect(screen.queryByTestId('offline-diagnose')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_900);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(screen.getByTestId('migration-banner')).toHaveTextContent('5,000 of 18,691');
  });

  it('is the usual banner when the server is not migrating', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
    );
    render(<OfflineBanner />);
    expect(await screen.findByTestId('offline-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('migration-banner')).toBeNull();
  });
});
