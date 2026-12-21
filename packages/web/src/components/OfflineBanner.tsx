// Amber connection banner per spec/14, decided by `connectionBanner` in @patch/client.
// Carries the Diagnose action that opens the connection diagnostics screen (spec/12 § Connection diagnostics screen)
// — "Reconnecting…" alone says nothing the user can act on or report.

import type { JSX } from 'react';
import { usePresenceStore, useConnectionBanner } from '@patch/client';
import { Banner } from './Banner.js';
import { useUiStore } from '../stores/uiStore.js';

export function OfflineBanner(): JSX.Element | null {
  const setDiagnosticsOpen = useUiStore((s) => s.setDiagnosticsOpen);
  const updateNeeded = usePresenceStore((s) => s.updateNeeded);
  const banner = useConnectionBanner();
  if (updateNeeded !== null) {
    return (
      <Banner tone="warn" className="banner-shell" testId="update-needed-banner">
        {updateNeeded === 'shell' ? 'Update Patch' : 'Update needed'}
      </Banner>
    );
  }
  if (banner === null) return null;
  return (
    <Banner
      tone="warn"
      className="banner-shell"
      testId="offline-banner"
      actions={
        // A server restart is expected and resolves itself: nothing to diagnose.
        banner.restarting ? null : (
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
      {banner.label}
    </Banner>
  );
}
