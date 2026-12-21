// Amber 'Reconnecting…' banner per spec/14. Shown once an attempt to connect
// has failed and the link is not up, including before the first connection.
// Carries the Diagnose action that opens the connection diagnostics screen (spec/12 § Connection diagnostics screen)
// — "Reconnecting…" alone says nothing the user can act on or report.

import type { JSX } from 'react';
import { usePresenceStore, usePreference } from '@patch/client';
import { Banner } from './Banner.js';
import { useUiStore } from '../stores/uiStore.js';

export function OfflineBanner(): JSX.Element | null {
  const connection = usePresenceStore((s) => s.connection);
  const setDiagnosticsOpen = useUiStore((s) => s.setDiagnosticsOpen);
  const failedAttempts = usePresenceStore((s) => s.failedAttempts);
  const restarting = usePresenceStore((s) => s.restarting);
  const autoUpdate = usePreference((p) => p.autoUpdateHosts);
  const updateNeeded = usePresenceStore((s) => s.updateNeeded);
  const unreachable = connection !== 'connected' && failedAttempts > 0;
  if (updateNeeded !== null) {
    return (
      <Banner tone="warn" className="banner-shell" testId="update-needed-banner">
        {updateNeeded === 'shell' ? 'Update Patch' : 'Update needed'}
      </Banner>
    );
  }
  if (!unreachable) return null;
  return (
    <Banner
      tone="warn"
      className="banner-shell"
      testId="offline-banner"
      actions={
        // A server restart is expected and resolves itself: nothing to diagnose.
        restarting ? null : (
          <button
            type="button"
            className="btn btn-sm"
            data-testid="offline-diagnose"
            onClick={() => setDiagnosticsOpen(true)}
          >
            Diagnose
          </button>
        )
      }
    >
      {restarting
        ? `Restarting${autoUpdate && restarting.version ? ` into ${restarting.version}` : ''}`
        : 'Reconnecting…'}
    </Banner>
  );
}
