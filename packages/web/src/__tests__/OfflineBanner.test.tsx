// OfflineBanner — amber banner for a link that is reconnecting or offline past the
// disconnect grace; never for the initial 'connecting' state.

import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { OfflineBanner } from '../components/OfflineBanner.js';
import { useUiStore } from '../stores/uiStore.js';
import {
  usePresenceStore,
  usePreferencesStore,
  requirePreferences,
  useOutageStore,
} from '@patch/client';

describe('OfflineBanner', () => {
  beforeEach(() => {
    usePresenceStore.setState({
      connection: 'offline',
      everConnected: true,
      failedAttempts: 1,
      lastClose: null,
      restarting: null,
    });
    useOutageStore.setState({ outageVisible: true, serverLost: false });
  });

  it('renders nothing when connected', () => {
    usePresenceStore.getState().setConnection('connected');
    const { container } = render(<OfflineBanner />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('offline-banner')).toBeNull();
  });

  it('renders nothing while connecting, however many attempts have failed', () => {
    usePresenceStore.getState().setConnection('connecting');
    const { container } = render(<OfflineBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each(['reconnecting', 'offline'] as const)(
    'renders nothing inside the disconnect grace (%s)',
    (state) => {
      useOutageStore.setState({ outageVisible: false });
      usePresenceStore.getState().setConnection(state);
      const { container } = render(<OfflineBanner />);
      expect(container).toBeEmptyDOMElement();
    },
  );

  it('says Server unreachable once the outage has outlasted the server-lost threshold', () => {
    useOutageStore.setState({ serverLost: true });
    usePresenceStore.getState().setConnection('offline');
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toHaveTextContent('Server unreachable. Retrying');
  });

  it('renders the banner when reconnecting', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toBeInTheDocument();
  });

  it('renders the banner when offline', () => {
    usePresenceStore.getState().setConnection('offline');
    render(<OfflineBanner />);
    expect(screen.getByTestId('offline-banner')).toHaveTextContent('Offline');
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
    expect(screen.queryByTestId('offline-diagnose')).toBeNull();
  });

  it('says plain Restarting, without the version, when Update automatically is off', () => {
    const prefs = requirePreferences();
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
