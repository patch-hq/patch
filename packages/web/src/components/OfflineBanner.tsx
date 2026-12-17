// Amber 'Reconnecting…' banner per spec/14. Shown once an attempt to connect
// has failed and the link is not up, including before the first connection.
// Carries the Diagnose action that opens the connection diagnostics screen (spec/12 § Connection diagnostics screen)
// — "Reconnecting…" alone says nothing the user can act on or report.

import { useEffect, type JSX } from 'react';
import { migratingLine, migrationRetryMs } from '@patch/wire';
import { probeMigration } from '../lib/migrationWatch.js';
import { useMigrationStore } from '../stores/migrationStore.js';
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
  const migrating = useMigrationStore((s) => s.status);
  const unreachable = connection !== 'connected' && failedAttempts > 0;
  // A server that will not connect may be migrating its records: ask it, and keep asking at its pace.
  useEffect(() => {
    if (!unreachable) {
      useMigrationStore.getState().set(null);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async (): Promise<void> => {
      const found = await probeMigration();
      if (stopped) return;
      useMigrationStore.getState().set(found?.status ?? null);
      if (found) timer = setTimeout(() => void run(), migrationRetryMs(found.retryAfter));
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [unreachable, failedAttempts]);
  if (updateNeeded !== null) {
    return (
      <div className="offline-banner" data-testid="update-needed-banner" role="alert">
        <span>{updateNeeded === 'shell' ? 'Update Patch' : 'Update needed'}</span>
      </div>
    );
  }
  if (!unreachable) return null;
  if (migrating !== null) {
    return (
      <div className="offline-banner" data-testid="migration-banner" role="status">
        <span>{migratingLine(migrating)}</span>
      </div>
    );
  }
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
