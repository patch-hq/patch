// One host in Settings → Hosts: a line saying what it is and whether it is
// reachable, which opens to the host's details.

import { hostIssues } from '@patch/wire';
import type { JSX } from 'react';
import type { HostPresence } from '../../stores/presenceStore.js';
import { HostDetails } from './HostDetails.js';
import { hostLabel } from './hostScope.js';
import { platformLabel, sinceLabel } from './hostLabels.js';

export function HostRow({
  host,
  open,
  onToggle,
}: {
  host: HostPresence;
  open: boolean;
  onToggle: () => void;
}): JSX.Element {
  const report = host.host;
  const issues = report ? hostIssues(report) : [];
  const presence = host.online
    ? 'online'
    : host.lastSeenAt === null
      ? 'offline'
      : `offline since ${sinceLabel(host.lastSeenAt)}`;
  return (
    <div className={`hs-host${open ? ' open' : ''}`} data-testid={`host-${host.hostId}`}>
      <button
        type="button"
        className="hs-sum"
        aria-expanded={open}
        data-testid={`host-${host.hostId}-toggle`}
        onClick={onToggle}
      >
        <span className={`hs-dot${host.online ? '' : ' off'}`} aria-hidden="true" />
        <span className="hs-txt">
          <span className="set-row-title" data-testid={`host-${host.hostId}-label`}>
            {hostLabel(host)}
          </span>
          <span className="set-sub" data-testid={`host-${host.hostId}-status`}>
            {report ? `${platformLabel(report.platform)} · ${presence}` : 'awaiting first report'}
            {issues.length > 0 ? (
              <span className="hs-warn" data-testid={`host-${host.hostId}-issues`}>
                {' · '}
                {issues.length === 1 ? issues[0]!.title : `${issues.length} problems`}
              </span>
            ) : null}
          </span>
        </span>
        <span className="hs-chev" aria-hidden="true">
          ›
        </span>
      </button>
      {open ? <HostDetails host={host} /> : null}
    </div>
  );
}
