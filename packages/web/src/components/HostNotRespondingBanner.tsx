// Shown in the desktop app when the host on this computer has stopped answering.
// The host is only restarted when the person presses Restart.

import { useEffect, useState, type JSX } from 'react';
import { useHostName } from '@patch/client';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { Banner } from './Banner.js';
import { useRestartLocalHost } from '../lib/useRestartLocalHost.js';

export function HostNotRespondingBanner(): JSX.Element | null {
  const bridge = getDesktopBridge()?.localHost;
  const restart = useRestartLocalHost();
  const name = useHostName(restart?.hostId ?? '');
  const [responding, setResponding] = useState(true);
  useEffect(() => {
    if (bridge?.responding === undefined || bridge.onRespondingChange === undefined) return;
    void bridge.responding().then(setResponding);
    return bridge.onRespondingChange(setResponding);
  }, [bridge]);
  if (responding || restart === null) return null;
  return (
    <Banner
      tone="warn"
      className="banner-shell"
      testId="host-not-responding-banner"
      actions={
        <button
          type="button"
          className="btn btn-sm"
          data-testid="host-not-responding-restart"
          disabled={restart.busy}
          onClick={restart.run}
        >
          {restart.busy ? 'Restarting…' : 'Restart'}
        </button>
      }
    >
      {name ?? 'Host'} not responding{restart.error ? ` · ${restart.error}` : ''}
    </Banner>
  );
}
