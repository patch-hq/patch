// HostOfflineBanner — app-level banner shown when the server WS is up but
// every host is offline. A chat on an away host says so from its own status
// (ChatHostBanner.test.tsx).

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { HostOfflineBanner } from '../components/HostOfflineBanner.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import * as desktopBridge from '../lib/desktopBridge.js';

describe('HostOfflineBanner', () => {
  beforeEach(() => {
    usePresenceStore.setState({ connection: 'offline', hostOnline: false, hostsSeeded: true });
  });

  it('renders nothing when the WS connection is not connected, even if the host is offline', () => {
    usePresenceStore.setState({ connection: 'reconnecting', hostOnline: false });
    const { container } = render(<HostOfflineBanner />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('daemon-offline-banner')).toBeNull();
  });

  it('renders nothing before the auth.ok greeting has said whether any agent is online', () => {
    usePresenceStore.setState({ connection: 'connected', hostOnline: false, hostsSeeded: false });
    const { container } = render(<HostOfflineBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when connected and the host is online', () => {
    usePresenceStore.setState({ connection: 'connected', hostOnline: true });
    const { container } = render(<HostOfflineBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the banner when connected but the host is offline', () => {
    usePresenceStore.setState({ connection: 'connected', hostOnline: false });
    render(<HostOfflineBanner />);
    expect(screen.getByTestId('daemon-offline-banner')).toHaveTextContent(
      'No host is online. Messages are queued and sent when one reconnects. If the host runs on this computer, restart it.',
    );
  });

  it('on the new-chat screen does not promise a queue', () => {
    usePresenceStore.setState({ connection: 'connected', hostOnline: false });
    render(<HostOfflineBanner newChat />);
    expect(screen.getByTestId('daemon-offline-banner')).toHaveTextContent(
      'A new chat cannot start until one reconnects.',
    );
  });

  // spec/12 § Connection diagnostics screen: the banner offers Diagnose, and
  // the app behind it stays navigable — the screen is an overlay, not a block.
  it('Diagnose opens the connection diagnostics screen', () => {
    useUiStore.setState({ diagnosticsOpen: false });
    usePresenceStore.setState({ connection: 'connected', hostOnline: false });
    render(<HostOfflineBanner />);
    fireEvent.click(screen.getByTestId('daemon-offline-diagnose'));
    expect(useUiStore.getState().diagnosticsOpen).toBe(true);
    useUiStore.setState({ diagnosticsOpen: false });
  });

  describe('Restart host', () => {
    afterEach(() => vi.restoreAllMocks());
    const withBridge = (restart: () => Promise<void>, installed = true) =>
      vi.spyOn(desktopBridge, 'getDesktopBridge').mockReturnValue({
        localHost: {
          status: () => Promise.resolve({ installed, hostId: 'H1' }),
          restart,
        },
      } as never);

    it('is offered in the desktop app when this computer runs the host, and restarts it', async () => {
      const restart = vi.fn(() => Promise.resolve());
      withBridge(restart);
      usePresenceStore.setState({ connection: 'connected', hostOnline: false });
      render(<HostOfflineBanner />);
      fireEvent.click(await screen.findByTestId('daemon-offline-restart'));
      await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    });

    it('says so when the restart fails', async () => {
      withBridge(() => Promise.reject(new Error('launchctl failed')));
      usePresenceStore.setState({ connection: 'connected', hostOnline: false });
      render(<HostOfflineBanner />);
      fireEvent.click(await screen.findByTestId('daemon-offline-restart'));
      expect(await screen.findByTestId('daemon-offline-restart-error')).toHaveTextContent(
        'The host did not restart: launchctl failed',
      );
    });

    it('is not offered when this computer has no host, or outside the desktop app', async () => {
      withBridge(() => Promise.resolve(), false);
      usePresenceStore.setState({ connection: 'connected', hostOnline: false });
      render(<HostOfflineBanner />);
      await screen.findByTestId('daemon-offline-banner');
      expect(screen.queryByTestId('daemon-offline-restart')).toBeNull();
    });
  });
});
