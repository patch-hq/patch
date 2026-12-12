// NeedsUpdateBanner: a host that needs an update it has not made (spec/14 § Needs-update banner).
// One message with one button per host, from `hostNotice`; nothing while every host is fine.
// Not dismissible: the notice ends when the update does.

import { useState, type JSX } from 'react';
import { hostNotice } from '@patch/wire';
import { api } from '../api/rest.js';
import { useHostUpdate } from '../routes/settings/hostWrite.js';
import { usePresenceStore, type HostPresence } from '../stores/presenceStore.js';

type Notice = NonNullable<ReturnType<typeof hostNotice>>;

function NeedsUpdateRow({ host, notice }: { host: HostPresence; notice: Notice }): JSX.Element {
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
  const toHost = notice.remedy === 'update_host';
  const busy = toHost ? hostUpdate.updating : serverUpdating;
  return (
    <div className="needs-update-banner" data-testid={`needs-update-${host.hostId}`}>
      <span className="dot" aria-hidden />
      <span>
        {notice.text}
        {failure ? ` ${failure}` : ''}
      </span>
      <button
        type="button"
        className="needs-update-button"
        data-testid={`needs-update-${host.hostId}-button`}
        disabled={busy}
        onClick={toHost ? hostUpdate.apply : updateServer}
      >
        {busy ? 'Updating…' : notice.retry ? 'Try again' : 'Update now'}
      </button>
    </div>
  );
}

export function NeedsUpdateBanner(): JSX.Element | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const rows = Object.values(hosts).flatMap((host) => {
    const notice = host.host && hostNotice(host.host);
    return notice ? [{ host, notice }] : [];
  });
  if (rows.length === 0) return null;
  return (
    <div className="needs-update-banners" data-testid="needs-update-banner" role="alert">
      {rows.map(({ host, notice }) => (
        <NeedsUpdateRow key={host.hostId} host={host} notice={notice} />
      ))}
    </div>
  );
}
