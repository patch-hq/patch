// NeedsUpdateBanner: one notice for every update that has failed or got stuck (spec/14 § Update
// notice). With auto-update on a version gap shows nothing; the notice names each host and what
// failed. One button across all hosts. Not dismissible: it ends when the update does.

import { usePresenceStore, usePreference } from '@patch/client';
import { useState, type JSX } from 'react';
import { updateNotice } from '@patch/wire';
import { Banner } from './Banner.js';
import { api } from '../api/rest.js';
import { sendToHost } from '../routes/settings/hostWrite.js';

export function NeedsUpdateBanner(): JSX.Element | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const autoUpdate = usePreference((p) => p.autoUpdateHosts);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const notice = updateNotice(
    Object.values(hosts).flatMap((h) => (h.host ? [{ hostId: h.hostId, report: h.host }] : [])),
    autoUpdate,
  );
  if (!notice) return null;
  const apply = (): void => {
    setFailure(null);
    for (const id of notice.hostIds) {
      const host = hosts[id];
      if (host) sendToHost(host, { type: 'host.update', hostId: id });
    }
    if (notice.updateServer) {
      setBusy(true);
      api.updateAll().catch((err: unknown) => {
        setBusy(false);
        setFailure(err instanceof Error ? err.message : String(err));
      });
    }
  };
  return (
    <Banner
      tone="warn"
      className="banner-shell"
      testId="needs-update-banner"
      actions={
        <button
          type="button"
          className="btn btn-sm"
          data-testid="needs-update-button"
          disabled={busy}
          onClick={apply}
        >
          {busy ? 'Updating…' : 'Try again'}
        </button>
      }
    >
      <span data-testid="needs-update">
        {notice.lines.map((line) => (
          <span key={line} style={{ display: 'block' }}>
            {line}
          </span>
        ))}
        {failure}
      </span>
    </Banner>
  );
}
