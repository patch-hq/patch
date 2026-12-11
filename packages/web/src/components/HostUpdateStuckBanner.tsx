// HostUpdateStuckBanner: a host whose update has been held or failing for a
// while (spec/14 § Host update stuck). It stays up on every screen until the
// host is on the new build, so a stuck update is never something found by
// opening Settings. It names the host, the version it is stuck on against the
// newest, and why; "View" opens that host in Settings → Hosts. Not dismissible.

import { hostIssues, issueLine } from '@patch/wire';
import { OpenableLink } from './OpenableLink.js';
import type { JSX } from 'react';
import { hostSettingsRef } from '../lib/hostPath.js';
import { usePresenceStore } from '../stores/presenceStore.js';

export function HostUpdateStuckBanner(): JSX.Element | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const sick = Object.values(hosts).filter(
    (h) => h.online && h.host && hostIssues(h.host).length > 0,
  );
  if (sick.length === 0) return null;
  return (
    <div className="host-stuck-banners" data-testid="host-update-stuck-banner" role="alert">
      {sick.map((h) => {
        const report = h.host;
        if (!report) return null;
        return (
          <div key={h.hostId} className="host-stuck-banner" data-testid={`host-stuck-${h.hostId}`}>
            <span className="dot" aria-hidden />
            <span>
              {report.hostName}: {hostIssues(report).map(issueLine).join('. ')}
            </span>
            <OpenableLink opens={hostSettingsRef(h.hostId)}>View</OpenableLink>
          </div>
        );
      })}
    </div>
  );
}
