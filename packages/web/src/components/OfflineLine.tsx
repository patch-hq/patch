import type { JSX } from 'react';
import { useLinkDown, usePresenceStore, usePreference, useQueueStats } from '@patch/client';
import { Banner } from './Banner.js';

/** The one line that says the link is down, and how much is waiting to go when it is back. */
export function OfflineLine(): JSX.Element | null {
  const down = useLinkDown();
  const { waiting } = useQueueStats();
  const restarting = usePresenceStore((s) => s.restarting);
  const autoUpdate = usePreference((p) => p.autoUpdateHosts);
  if (!down) return null;
  return (
    <Banner
      tone="muted"
      className="banner-shell"
      testId="offline-line"
      actions={waiting > 0 ? <span>{waiting} waiting to send</span> : false}
    >
      {restarting
        ? `Restarting${autoUpdate && restarting.version ? ` into ${restarting.version}` : ''}`
        : 'Offline'}
    </Banner>
  );
}
