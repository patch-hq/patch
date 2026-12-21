// HostOfflineBanner — the app-level banner (rendered once, in AppShell) shown
// when the server WS is up but every host is offline: "No host is online".
// It is about connectivity, not about any chat; a chat on an away host says so
// itself from its own status (`ChatHostBanner`, spec/12 § Host-offline UX).

import { usePresenceStore } from '@patch/client';
import { useEffect, useState, type JSX } from 'react';
import { useUiStore } from '../stores/uiStore.js';
import { Banner } from './Banner.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';

// `newChat` is the new-chat screen: no chat exists yet for a message to wait in,
// so it must not promise one is queued.
export function HostOfflineBanner({
  newChat = false,
}: { newChat?: boolean } = {}): JSX.Element | null {
  const connection = usePresenceStore((s) => s.connection);
  const anyOnline = usePresenceStore((s) => s.hostOnline);
  const setDiagnosticsOpen = useUiStore((s) => s.setDiagnosticsOpen);
  const hostsSeeded = usePresenceStore((s) => s.hostsSeeded);
  const restart = useRestartLocalHost();
  // Until the auth.ok greeting seeds the roster, hostOnline is unknown, not false.
  if (connection !== 'connected' || !hostsSeeded) return null;
  if (anyOnline) return null;
  return (
    <Banner
      tone="warn"
      className="banner-shell"
      testId="daemon-offline-banner"
      actions={
        <>
          {/* Diagnose, not a dead end: opens the diagnostics screen as a dismissible
              overlay (spec/12 § Connection diagnostics screen). The app stays
              navigable — a daemon-offline surface is never blocked. */}
          {restart === null ? null : (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="daemon-offline-restart"
              disabled={restart.busy}
              onClick={restart.run}
            >
              {restart.busy ? 'Restarting…' : 'Restart host'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            data-testid="daemon-offline-diagnose"
            onClick={() => setDiagnosticsOpen(true)}
          >
            Diagnose
          </button>
        </>
      }
    >
      {newChat
        ? 'No host is online. A new chat cannot start until one reconnects.'
        : 'No host is online. Messages are queued and sent when one reconnects. If the host runs on this computer, restart it.'}
      {restart?.error ? (
        <span data-testid="daemon-offline-restart-error"> {restart.error}</span>
      ) : null}
    </Banner>
  );
}

/**
 * Restart host, offered only where it can work: in the desktop app, for the host
 * that runs on this computer. Null when it is not offered.
 */
export function useRestartLocalHost(): {
  busy: boolean;
  error: string | null;
  run: () => void;
} | null {
  const bridge = getDesktopBridge()?.localHost;
  const [local, setLocal] = useState<{ installed: boolean; hostId: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (bridge === undefined) return;
    bridge.status().then(setLocal, () => setLocal(null));
  }, [bridge]);
  if (bridge === undefined || local === null || !local.installed) return null;
  return {
    busy,
    error,
    run: () => {
      setBusy(true);
      setError(null);
      bridge.restart().then(
        () => setBusy(false),
        (e: unknown) => {
          setBusy(false);
          setError(`The host did not restart: ${e instanceof Error ? e.message : String(e)}`);
        },
      );
    },
  };
}
