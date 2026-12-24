// Settings → Account: which account and server this surface is on, and taking
// this surface off it.

import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import { api } from '../../api/rest.js';
import { forgetAccountOnDevice } from '../../lib/forgetAccountOnDevice.js';
import { signOutQuestion } from '../../lib/accountData.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Row } from './ui.js';
import { serverOrigin } from '../../lib/serverOrigin.js';

export function AccountDeviceRow(): JSX.Element {
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api.me() });
  const pushError = useUiStore((s) => s.pushError);

  async function handleDeactivateSurface(): Promise<void> {
    // spec/14 § /settings details → "This surface". Not a "log out": there is no
    // session to end — this surface is LINKED to the account, so leaving means
    // revoking it, and it must be paired again by QR to come back. Destructive,
    // so it is confirmed first; cancelling is a complete no-op.
    const ok = await useUiStore.getState().confirm({
      title: 'Deactivate surface',
      message: await signOutQuestion(
        'Deactivate this surface? It is removed from your account and has to be paired again to be used.',
      ),
      confirmLabel: 'Deactivate',
      danger: true,
    });
    if (!ok) return;
    const surfaceId = me?.surface?.surfaceId;
    try {
      // Self-revoke this surface (server requires the id).
      if (surfaceId) await api.revoke(surfaceId);
    } catch (e) {
      pushError(errorCopy.failed('revoke'), { detail: e as Error });
    }
    await forgetAccountOnDevice();
    window.location.reload();
  }
  return (
    <Row title="This device" sub={me?.surface?.label ?? '—'} testid="device-name">
      <button
        type="button"
        className="btn btn-ghost btn-danger"
        data-testid="deactivate-surface"
        onClick={() => void handleDeactivateSurface()}
      >
        Deactivate
      </button>
    </Row>
  );
}

export function AccountDetailsRows(): JSX.Element {
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api.me() });
  const { data: health } = useQuery({ queryKey: ['healthz'], queryFn: () => api.healthz() });
  return (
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
            <code data-testid="build-origin">{serverOrigin()}</code>
            {' · '}
            <code data-testid="build-sha">{health?.gitSha ?? '—'}</code>
          </>
        }
      />
    </details>
  );
}

export function AccountRemoteRow(): JSX.Element | null {
  const { data: relay } = useQuery({
    queryKey: ['relay'],
    queryFn: () => api.relay(),
    refetchInterval: 10_000,
  });
  if (!relay?.enabled) return null;
  const where = relay.url.replace(/^wss?:\/\//, '');
  return (
    <Row
      title="Remote access"
      testid="relay-line"
      sub={
        <span data-testid="relay-state">
          {relay.connected
            ? `Reachable through ${where}${relay.sessions > 0 ? ` · ${relay.sessions} connected` : ''}`
            : `Not reachable through ${where}${relay.lastError ? `: ${relay.lastError}` : ''}`}
        </span>
      }
    />
  );
}
