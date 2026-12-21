import { useEffect, useState } from 'react';
import { getDesktopBridge } from './desktopBridge.js';

export interface RestartLocalHost {
  /** The registered id of the host on this computer. */
  hostId: string | null;
  busy: boolean;
  error: string | null;
  run: () => void;
}

/** Restart host, offered only in the desktop app and only for the host that runs on this computer. */
export function useRestartLocalHost(): RestartLocalHost | null {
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
    hostId: local.hostId,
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
