// The phone's account choice: the wire's `accountChoice` fed from the stores (spec/15 § Composer → Account).

import { usePresenceStore, usePreferencesStore } from '@patch/client';
import React from 'react';
import {
  accountChoice,
  accountRows,
  errorCopy,
  providerDescriptor,
  type AccountChoice,
  type AccountUsageRow,
} from '@patch/wire';
import { getWs } from '../api/ws';
import { useUiStore } from '../stores/uiStore';
import { formatReset } from './usage';

export function useAccountChoice(input: {
  pinnedId: string | null | undefined;
  ranOnId: string | null | undefined;
  model: string | null | undefined;
  hostId: string | null | undefined;
}): { choice: AccountChoice; rows: AccountUsageRow[] } {
  const shared = usePreferencesStore((s) => s.shared);
  const hosts = usePresenceStore((s) => s.hosts);
  const rows = accountRows(hosts, shared);
  const choice = accountChoice({
    ...input,
    secrets: shared?.secrets,
    rows,
    now: Date.now(),
    formatAt: (at) => formatReset(at),
  });
  return { choice, rows };
}

/**
 * An account no host has a reading for yet makes every online host read its backend now, once per (host,
 * backend), rather than waiting for the poll. A Bedrock account is never probed (a probe would be a paid call).
 * Mounted only while the account menu is open, so merely having a composer never asks a host for usage.
 */
export function useUsageRefresh(rows: readonly AccountUsageRow[]): void {
  const hosts = usePresenceStore((s) => s.hosts);
  const asked = React.useRef(new Set<string>());
  const backends = [
    ...new Set(
      rows
        .filter((r) => r.usage === undefined && r.bedrock === undefined)
        .map((r) => providerDescriptor(r.providerId).backendId),
    ),
  ];
  const wanted = backends.flatMap((backendId) =>
    Object.values(hosts)
      .filter((h) => h.online)
      .map((h) => ({ hostId: h.hostId, backendId })),
  );
  const wantedKey = wanted.map((w) => `${w.hostId}/${w.backendId}`).join(',');
  React.useEffect(() => {
    for (const w of wanted) {
      const key = `${w.hostId}/${w.backendId}`;
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      try {
        getWs().send({
          type: 'host.backend_usage_refresh',
          hostId: w.hostId,
          backendId: w.backendId,
        });
      } catch (e) {
        useUiStore
          .getState()
          .pushError(errorCopy.title('usageRefreshFailed'), { detail: e as Error });
      }
    }
  }, [wantedKey]);
}
