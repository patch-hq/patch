// The app reads the account's preferences without asking whether they are there. This is what
// makes that true: it draws once there are settings (the last the server gave, kept across
// starts, or this load). The connection starts beneath the gate, so
// the gate asks first; each greeting refreshes them, and overlapping reads share one request. Only a device that has never had settings stops here, and it says
// what is happening: loading, waiting for the link, or the reason a load failed with a Retry.

import { useRetryView, usePreferencesStore } from '@patch/client';
import { useEffect, type JSX, type ReactNode } from 'react';
import { LoadState } from './LoadState.js';

export function SettingsGate({ children }: { children: ReactNode }): JSX.Element {
  useEffect(() => void usePreferencesStore.getState().load(), []);
  const loaded = usePreferencesStore((s) => s.preferences !== null);
  const error = usePreferencesStore((s) => s.error);
  const { view, retry } = useRetryView(
    { hasValue: loaded, pending: error === null, error },
    usePreferencesStore.getState().retry,
  );
  if (loaded) return <>{children}</>;
  return (
    <div
      className="route-error"
      data-testid={view === 'failed' ? 'settings-error' : 'settings-loading'}
    >
      <LoadState
        view={view}
        failed={{ text: `Failed to load settings: ${error}` }}
        onRetry={retry}
      />
    </div>
  );
}
