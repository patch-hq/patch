import type { JSX } from 'react';
import { useOfflineLabel, useQueueStats } from '@patch/client';
import { Banner } from './Banner.js';

/** The one line that says why the link is down, and how much is waiting to go when it is back. */
export function OfflineLine(): JSX.Element | null {
  const label = useOfflineLabel();
  const { waiting } = useQueueStats();
  if (label === null) return null;
  return (
    <Banner
      tone="muted"
      className="banner-shell"
      testId="offline-line"
      actions={waiting > 0 ? <span>{waiting} waiting to send</span> : false}
    >
      {label}
    </Banner>
  );
}
