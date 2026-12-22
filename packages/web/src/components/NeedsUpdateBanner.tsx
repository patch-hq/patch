// NeedsUpdateBanner: one notice for every update that has failed or got stuck (spec/14 § Update
// notice). With auto-update on a version gap shows nothing; the notice names each host and what
// failed. One button across all hosts. Not dismissible: it ends when the update does.

import { useApplyHostUpdates, useHostUpdateNotice, usePresenceStore } from '@patch/client';
import type { JSX } from 'react';
import type { UpdateNotice } from '@patch/wire';
import { Banner } from './Banner.js';
import { api } from '../api/rest.js';
import { sendToHost } from '../routes/settings/hostWrite.js';

export function NeedsUpdateBanner(): JSX.Element | null {
  const notice = useHostUpdateNotice();
  return notice ? <Notice notice={notice} /> : null;
}

function Notice({ notice }: { notice: UpdateNotice }): JSX.Element {
  const { apply, busy, failure } = useApplyHostUpdates(notice, {
    updateHost: (hostId) => {
      const host = usePresenceStore.getState().hosts[hostId];
      if (host) sendToHost(host, { type: 'host.update', hostId });
    },
    updateAll: () => api.updateAll(),
  });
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
