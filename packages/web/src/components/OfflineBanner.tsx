// Amber 'Reconnecting…' banner per spec/14. Shown once an attempt to connect
// has failed and the link is not up, including before the first connection.
// Carries the Diagnose action that opens the connection diagnostics screen (spec/12 § Connection diagnostics screen)
// — "Reconnecting…" alone says nothing the user can act on or report.

import type { JSX } from 'react';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';

export function OfflineBanner(): JSX.Element | null {
  const connection = usePresenceStore((s) => s.connection);
  const setDiagnosticsOpen = useUiStore((s) => s.setDiagnosticsOpen);
  const failedAttempts = usePresenceStore((s) => s.failedAttempts);
  const restarting = usePresenceStore((s) => s.restarting);
  const autoUpdate = usePreferencesStore((s) => s.preferences.autoUpdateHosts);
  const updateNeeded = usePresenceStore((s) => s.updateNeeded);
  if (updateNeeded !== null) {
    return (
      <div className="offline-banner" data-testid="update-needed-banner" role="alert">
        <span>{updateNeeded === 'shell' ? 'Update Patch' : 'Update needed'}</span>
      </div>
    );
  }
  if (connection === 'connected' || failedAttempts === 0) return null;
  return (
    <div className="offline-banner" data-testid="offline-banner" role="status">
      <span>
        {restarting
          ? `Restarting${autoUpdate && restarting.version ? ` into ${restarting.version}` : ''}`
          : 'Reconnecting…'}
      </span>
      {/* A server restart is expected and resolves itself: nothing to diagnose. */}
      {restarting ? null : (
        <button
          type="button"
          className="banner-diagnose"
          data-testid="offline-diagnose"
          onClick={() => setDiagnosticsOpen(true)}
        >
          Diagnose
        </button>
      )}
    </div>
  );
}
