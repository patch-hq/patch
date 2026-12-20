// The app reads the account's preferences without asking whether they are there. This is what
// makes that true: it draws once there are settings (the last the server gave, kept across
// starts, or this load's), and starts that load. Only a device that has never had settings stops here, and a failed
// load shows its reason with a Retry.

import { usePreferencesStore } from '@patch/client';
import { useEffect, type JSX, type ReactNode } from 'react';

export function SettingsGate({ children }: { children: ReactNode }): JSX.Element {
  const loaded = usePreferencesStore((s) => s.preferences !== null);
  const error = usePreferencesStore((s) => s.error);
  useEffect(() => void usePreferencesStore.getState().load(), []);
  if (loaded) return <>{children}</>;
  if (error === null) return <div data-testid="settings-loading" />;
  return (
    <div className="route-error" data-testid="settings-error">
      Failed to load settings: {error}
      <button
        type="button"
        className="btn btn-lg"
        onClick={() => void usePreferencesStore.getState().load()}
      >
        Retry
      </button>
    </div>
  );
}
