// Settings → Account (design/settings-redesign): which account this phone is
// linked to and which server it talks to; then This device — Sign this device
// out (Deactivate).

import React from 'react';
import { useRouter, type Href } from 'expo-router';
import { api } from '../../api/rest';
import { routeLabel } from '../../config';
import { signOutQuestion } from '../../lib/accountData';
import { deactivateThisDevice } from '../../lib/signOut';
import { decodeSurfaceClaims } from '../../lib/credential';
import { friendlyDeviceName } from '../../lib/labels';
import { SettingsButton, ValueRow } from './ui';
import { Row } from '../ui/Row';
import { pushesToday, readLog, readTaskError } from '../../lib/handover';
import { confirmDestructive, reportFailure } from '../../lib/dialogs';

interface Me {
  account: { accountId: string; userPublicKey: string; createdAt: number };
  surface?: { surfaceId: string; surfaceKind: string; label: string; issuedAt: number };
}

/** This surface's identity, seeded from the local credential (no network wait). */
function seededMe(): Me | null {
  const c = decodeSurfaceClaims();
  return c
    ? {
        account: { accountId: c.accountId, userPublicKey: c.accountId, createdAt: 0 },
        surface: {
          surfaceId: c.surfaceId,
          surfaceKind: c.surfaceKind,
          label: c.label,
          issuedAt: 0,
        },
      }
    : null;
}

/** `patch.example.com` — the server's address without its scheme. */
export function serverHost(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

export function AccountConnection(): React.ReactElement {
  const router = useRouter();
  return (
    <Row
      title="Connection"
      subtitle="This phone, the server and each host"
      right={
        <SettingsButton
          testID="account-connection"
          label="Check"
          variant="quiet"
          onPress={() => router.push('/settings/connection' as Href)}
        />
      }
    />
  );
}

/**
 * The account and server — painted instantly from the locally-held credential
 * JWT; `/api/auth/me` is only a background refresh and must not gate first
 * paint. A failed refresh keeps the seeded identity: those values come from
 * the trusted credential, not /me.
 */
export function AccountDetails(): React.ReactElement {
  const [me, setMe] = React.useState<Me | null>(seededMe);
  const [loading, setLoading] = React.useState(() => decodeSurfaceClaims() === null);

  React.useEffect(() => {
    let live = true;
    void api
      .me()
      .then((r) => {
        if (live) setMe(r);
      })
      .catch(() => {
        /* keep the seeded identity; /me is a non-authoritative refresh */
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <>
      <ValueRow
        label="Account"
        testID="account-id"
        value={me ? me.account.accountId : undefined}
        loading={loading}
      />
      <ValueRow label="Server" value={routeLabel()} testID="connection-origin" />
      <ValueRow
        label="This device"
        testID="account-this-device"
        value={
          me?.surface ? friendlyDeviceName(me.surface.surfaceKind, me.surface.label) : undefined
        }
        loading={loading}
      />
    </>
  );
}

/**
 * This device — Sign this device out. Not a "log out": this surface is LINKED
 * to the account, so leaving means revoking it (`POST /api/auth/revoke` with
 * its own id, as web does) and pairing again by QR. Confirmed first; cancelling
 * is a complete no-op. A failed revoke still clears locally and says so, so
 * what happened is visible.
 */
export function AccountDevice(): React.ReactElement {
  const router = useRouter();

  const deactivate = async (): Promise<void> => {
    const failure = await deactivateThisDevice();
    router.replace('/pair');
    if (failure !== null) reportFailure('revoke', failure);
  };

  return (
    <Row
      title="Sign this device out"
      right={
        <SettingsButton
          testID="deactivate-surface"
          label="Deactivate"
          variant="danger"
          onPress={() =>
            void signOutQuestion(
              'It is removed from your account and has to be paired again to be used.',
            ).then((message) =>
              confirmDestructive({
                title: 'Sign this device out?',
                message,
                action: 'Deactivate',
                onConfirm: () => void deactivate(),
              }),
            )
          }
        />
      }
    />
  );
}

/**
 * Settings → Account → Handover (spec/05 § Handover — Seeing why): the phone's
 * last handover decisions, newest first, read fresh each time the page opens.
 */
export function AccountHandover(): React.ReactElement {
  const [log] = React.useState(readLog);
  const [pushes] = React.useState(() => pushesToday());
  const [taskError] = React.useState(readTaskError);
  const time = (at: number): string =>
    new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return (
    <>
      <ValueRow label="Pushes today" value={String(pushes)} testID="handover-pushes" />
      <ValueRow
        label="Background push"
        value={taskError === null ? 'Ready' : `Not registered: ${taskError}`}
        testID="handover-task"
      />
      {log.length === 0 ? (
        <Row title="No handovers yet" testID="handover-empty" />
      ) : (
        log.map((e, i) => (
          <Row
            key={`${String(e.at)}-${String(i)}`}
            testID={`handover-log-${String(i)}`}
            title={`${e.outcome[0]!.toUpperCase()}${e.outcome.slice(1)} · ${e.where}`}
            subtitle={`${time(e.at)} · ${e.via} from ${e.from} · ${e.why}`}
          />
        ))
      )}
    </>
  );
}
