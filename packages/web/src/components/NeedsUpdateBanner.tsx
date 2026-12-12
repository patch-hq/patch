// NeedsUpdateBanner: a host the server cannot work with as it is (spec/14 § Needs-update banner).
// It renders the server's verdict for each host, one message with one button, and nothing while
// every host is compatible. Not dismissible: the verdict ends when the update does.

import { useState, type JSX } from 'react';
import { describeCompat, type CompatVerdict } from '@patch/wire';
import { api } from '../api/rest.js';
import { useHostUpdate } from '../routes/settings/hostWrite.js';
import { usePresenceStore, type HostPresence } from '../stores/presenceStore.js';

type NeedsUpdate = Exclude<CompatVerdict, { state: 'compatible' }>;

function NeedsUpdateRow({
  host,
  verdict,
}: {
  host: HostPresence;
  verdict: NeedsUpdate;
}): JSX.Element {
  const hostUpdate = useHostUpdate(host);
  const [serverUpdating, setServerUpdating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const updateServer = (): void => {
    setServerUpdating(true);
    setFailure(null);
    api.updateAll().catch((err: unknown) => {
      setServerUpdating(false);
      setFailure(err instanceof Error ? err.message : String(err));
    });
  };
  const toHost = verdict.remedy === 'update_host';
  const busy = toHost ? hostUpdate.updating : serverUpdating;
  return (
    <div className="needs-update-banner" data-testid={`needs-update-${host.hostId}`}>
      <span className="dot" aria-hidden />
      <span>
        {describeCompat(host.host?.hostName ?? host.hostId, verdict)}
        {failure ? ` ${failure}` : ''}
      </span>
      <button
        type="button"
        className="needs-update-button"
        data-testid={`needs-update-${host.hostId}-button`}
        disabled={busy}
        onClick={toHost ? hostUpdate.apply : updateServer}
      >
        {busy ? 'Updating…' : 'Update now'}
      </button>
    </div>
  );
}

export function NeedsUpdateBanner(): JSX.Element | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const rows = Object.values(hosts).flatMap((host) => {
    const verdict = host.host?.compat;
    return verdict && verdict.state !== 'compatible' ? [{ host, verdict }] : [];
  });
  if (rows.length === 0) return null;
  return (
    <div className="needs-update-banners" data-testid="needs-update-banner" role="alert">
      {rows.map(({ host, verdict }) => (
        <NeedsUpdateRow key={host.hostId} host={host} verdict={verdict} />
      ))}
    </div>
  );
}
