import type { JSX } from 'react';
import { usePresenceStore } from '@patch/client';
import { Banner } from './Banner.js';

export function UpdateNeededBanner(): JSX.Element | null {
  const updateNeeded = usePresenceStore((s) => s.updateNeeded);
  if (updateNeeded === null) return null;
  return (
    <Banner tone="warn" className="banner-shell" testId="update-needed-banner">
      {updateNeeded === 'shell' ? 'Update Patch' : 'Update needed'}
    </Banner>
  );
}
