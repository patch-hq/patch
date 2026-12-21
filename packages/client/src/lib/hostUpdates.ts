import { useState } from 'react';
import { updateNotice, type UpdateNotice } from '@patch/wire';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreference } from '../stores/preferencesStore.js';

/** Whether hosts update themselves; a preference never set counts as on. */
export function useAutoUpdateHosts(): boolean {
  return usePreference((p) => p.autoUpdateHosts !== false);
}

/** The one notice for every update that has failed or got stuck, or undefined when there is none. */
export function useHostUpdateNotice(): UpdateNotice | undefined {
  const hosts = usePresenceStore((s) => s.hosts);
  const autoUpdate = useAutoUpdateHosts();
  return updateNotice(
    Object.values(hosts).flatMap((h) => (h.host ? [{ hostId: h.hostId, report: h.host }] : [])),
    autoUpdate,
  );
}

/**
 * The update notice's one button: ask each named host to update, then the server. `busy` holds from
 * the server update until the notice ends; `failure` is why that request failed, for the surface to show.
 */
export function useApplyHostUpdates(
  notice: Pick<UpdateNotice, 'hostIds' | 'updateServer'>,
  send: { updateHost(hostId: string): void; updateAll(): Promise<unknown> },
): { apply(): void; busy: boolean; failure: string | null } {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const apply = (): void => {
    setFailure(null);
    for (const hostId of notice.hostIds) send.updateHost(hostId);
    if (!notice.updateServer) return;
    setBusy(true);
    send.updateAll().catch((err: unknown) => {
      setBusy(false);
      setFailure(err instanceof Error ? err.message : String(err));
    });
  };
  return { apply, busy, failure };
}
