// Shown in the desktop app when the host on this computer has stopped answering.
// The host is only restarted when the person presses Restart.

import { useEffect, useState, type JSX } from 'react';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { useRestartLocalHost } from './HostOfflineBanner.js';

export function HostNotRespondingBanner(): JSX.Element | null {
  const bridge = getDesktopBridge()?.localHost;
  const restart = useRestartLocalHost();
  const [responding, setResponding] = useState(true);
  useEffect(() => {
    if (bridge?.responding === undefined || bridge.onRespondingChange === undefined) return;
    void bridge.responding().then(setResponding);
    return bridge.onRespondingChange(setResponding);
  }, [bridge]);
  if (responding || restart === null) return null;
  return (
    <div className="daemon-offline-banner" data-testid="host-not-responding-banner" role="alert">
      <span className="dot" aria-hidden />
      <span>Host not responding</span>
      <button
        type="button"
        className="banner-diagnose"
        data-testid="host-not-responding-restart"
        disabled={restart.busy}
        onClick={restart.run}
      >
        {restart.busy ? 'Restarting…' : 'Restart'}
      </button>
      {restart.error ? <span>{restart.error}</span> : null}
    </div>
  );
}
