// Settings → Account: which account and server this surface is on, and taking
// this surface off it.

import { useMemo, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { timeZoneChoices, errorCopy } from '@patch/wire';
import { api } from '../../api/rest.js';
import { forgetAccountOnDevice } from '../../lib/forgetAccountOnDevice.js';
import { Toggle } from '../../components/Toggle.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { patchShared } from './sharedWrite.js';
import { useUiStore } from '../../stores/uiStore.js';
import { OpenAtLoginRow } from './OpenAtLoginRow.js';
import { Group, Row, SettingsPage } from './ui.js';

export function AccountPage(): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const syncPosition = usePreferencesStore((s) => s.preferences.syncPosition);
  const prefsLoaded = usePreferencesStore((s) => s.loaded);
  const timezone = usePreferencesStore((s) => s.preferences.timezone);
  const zones = useMemo(() => timeZoneChoices(timezone), [timezone]);
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api.me() });
  const { data: health } = useQuery({ queryKey: ['healthz'], queryFn: () => api.healthz() });
  const { data: relay } = useQuery({
    queryKey: ['relay'],
    queryFn: () => api.relay(),
    refetchInterval: 10_000,
  });

  async function handleDeactivateSurface(): Promise<void> {
    // spec/14 § /settings details → "This surface". Not a "log out": there is no
    // session to end — this surface is LINKED to the account, so leaving means
    // revoking it, and it must be paired again by QR to come back. Destructive,
    // so it is confirmed first; cancelling is a complete no-op.
    const ok = await useUiStore.getState().confirm({
      title: 'Deactivate surface',
      message:
        'Deactivate this surface? It is removed from your account and has to be paired again to be used.',
      confirmLabel: 'Deactivate',
      danger: true,
    });
    if (!ok) return;
    const surfaceId = me?.surface?.surfaceId;
    try {
      // Self-revoke this surface (server requires the id).
      if (surfaceId) await api.revoke(surfaceId);
    } catch (e) {
      pushError(errorCopy.failed('revoke'), { detail: (e as Error).message });
    }
    await forgetAccountOnDevice();
    window.location.reload();
  }

  return (
    <SettingsPage
      intro="This device, your account and the server it talks to."
      title="Account"
      testid="settings-account"
    >
      <Group testid="settings-build">
        <Row title="This device" sub={me?.surface?.label ?? '—'} testid="device-name" />
        <details className="set-details" data-testid="account-details">
          <summary className="set-row-title">Details</summary>
          <Row
            title="Account"
            sub={<code data-testid="account-id">{me?.account.accountId ?? '—'}</code>}
          />
          <Row
            title="Server"
            testid="build-line"
            sub={
              <>
                <code data-testid="build-origin">{window.location.origin}</code>
                {' · '}
                <code data-testid="build-sha">{health?.gitSha ?? '—'}</code>
              </>
            }
          />
        </details>
        {relay?.enabled ? (
          <Row
            title="Remote access"
            testid="relay-line"
            sub={
              <span data-testid="relay-state">
                {relay.connected
                  ? `Reachable through ${relay.url.replace(/^wss?:\/\//, '')}${relay.sessions > 0 ? ` · ${relay.sessions} connected` : ''}`
                  : `Not reachable through ${relay.url.replace(/^wss?:\/\//, '')}${relay.lastError ? `: ${relay.lastError}` : ''}`}
              </span>
            }
          />
        ) : null}
      </Group>
      <Group testid="settings-sync">
        <Row
          title="Open where I left off on other devices"
          sub="Switching device opens the chat and place you were last at."
          testid="sync-position"
        >
          <Toggle
            checked={syncPosition}
            disabled={!prefsLoaded}
            onChange={(next) => void patchShared('sync position', { syncPosition: next })}
            testid="sync-position-toggle"
          />
        </Row>
      </Group>
      <Group testid="settings-timezone">
        <Row
          title="Time zone"
          sub="Every time an agent or the voice is told is in this zone."
          testid="timezone-row"
        >
          <select
            aria-label="Time zone"
            value={timezone}
            disabled={!prefsLoaded}
            data-testid="timezone-select"
            onChange={(e) => void patchShared('time zone', { timezone: e.target.value })}
          >
            {timezone === '' ? <option value="">Not set</option> : null}
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </Row>
      </Group>
      <Group label="This device" testid="settings-session">
        <OpenAtLoginRow />
        <Row title="Deactivate this device">
          <button
            type="button"
            className="btn btn-ghost btn-danger"
            data-testid="deactivate-surface"
            onClick={() => void handleDeactivateSurface()}
          >
            Deactivate
          </button>
        </Row>
      </Group>
    </SettingsPage>
  );
}
