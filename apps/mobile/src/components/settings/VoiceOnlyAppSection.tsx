// Settings → Voice calls → Voice-only app (spec/07 § Voice-only app → Setting it up;
// design/voice-only-app/main-settings.html): the address Patch Voice reaches this
// server at, each paired Patch Voice with Revoke, and Set up on this phone, which
// opens a pairing window and hands its code to Patch Voice
// (src/lib/voiceHandover.ts). When Patch Voice is not installed, it says so and
// installs the APK of the server's latest release, checked as this app's own is.

import { usePreferencesStore } from '@patch/client';
import type { LinkedDevice } from '@patch/client';
import React from 'react';
import { encodePairingUri } from '@patch/wire';
import { api } from '../../api/rest';
import { getRoute } from '../../config';
import { installApk } from '../../lib/apkInstall';
import { fetchVoiceApk } from '../../lib/updateCheck';
import { handToVoiceApp, voiceAppMissing } from '../../lib/voiceHandover';
import { Row } from '../ui/Row';
import { StateChip } from '../ui/StateChip';
import { agoLabel } from './hostSend';
import { buildPairingPayload } from './devices/DevicesList';
import { saveSettings } from '@patch/client';
import { ErrorLine, Field, Muted, SettingsButton, WithSettings } from './ui';
import { reportFailure } from '../../lib/dialogs';

/**
 * The pairing code for a new Patch Voice: the server's own, which knows how a new
 * device should reach it (`10-auth.md` § Surface linking) — unless the account has
 * given Patch Voice an address of its own, which is the one it must use.
 */
export function voiceAppPairingCode(
  issued: { nonce: string; uri?: string },
  address: string,
): string {
  return address.trim() === ''
    ? buildPairingPayload(issued)
    : encodePairingUri({ nonce: issued.nonce, server: address.trim() });
}

/** When it was last used: today with the time, else the day. */
export function lastUsed(
  d: Pick<LinkedDevice, 'lastSeenAt' | 'lastHeartbeat'>,
  now: number = Date.now(),
): string {
  const at = d.lastHeartbeat ?? d.lastSeenAt;
  return at === null ? 'Not used yet' : `Last used ${agoLabel(at, now)}`;
}

function AddressField({ address }: { address: string }): React.ReactElement {
  const [draft, setDraft] = React.useState(address);
  React.useEffect(() => setDraft(address), [address]);
  const commit = (): void => {
    if (draft.trim() !== address)
      void saveSettings('Voice-only app address', { voiceAppAddress: draft.trim() });
  };
  return (
    <Row title="Address" stack>
      <Field
        testID="voice-app-address"
        accessibilityLabel="Address"
        placeholder={getRoute()?.kind === 'direct' ? 'https://' : 'https://…'}
        keyboardType="url"
        value={draft}
        onChangeText={setDraft}
        onBlur={commit}
        onSubmitEditing={commit}
      />
    </Row>
  );
}

function SetUp({ address }: { address: string }): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [missing, setMissing] = React.useState<string | null>(null);

  const setUp = (): void => {
    setBusy(true);
    setError(null);
    setMissing(null);
    api
      .voiceAppPairStart()
      .then((issued) => handToVoiceApp(voiceAppPairingCode(issued, address)))
      .catch((e: unknown) => {
        const say = voiceAppMissing(e) ? setMissing : setError;
        say((e as Error).message);
      })
      .finally(() => setBusy(false));
  };

  const install = (): void => {
    setBusy(true);
    setError(null);
    fetchVoiceApk()
      .then(installApk)
      .then(setUp)
      .catch((e: Error) => {
        setError(e.message);
        setBusy(false);
      });
  };

  return (
    <>
      {missing ? (
        <Row
          title={missing}
          testID="voice-app-missing"
          right={
            <SettingsButton
              testID="voice-app-install"
              label={busy ? 'Installing…' : 'Install'}
              disabled={busy}
              onPress={install}
            />
          }
        />
      ) : null}
      {error ? <ErrorLine testID="voice-app-error" message={error} onRetry={setUp} /> : null}
      <Row
        title=""
        right={
          <SettingsButton
            testID="voice-app-setup"
            label="Set up on this phone"
            disabled={busy}
            onPress={setUp}
          />
        }
      />
    </>
  );
}

export function VoiceOnlyAppSection(): React.ReactElement {
  return (
    <WithSettings testID="voice-only-app">
      {(data) => (
        <>
          <AddressField address={data.preferences.voiceAppAddress} />
          {data.devices
            .filter((d) => d.surfaceKind === 'voice-app')
            .map((d) => (
              <Row
                key={d.surfaceId}
                testID={`voice-app-${d.surfaceId}`}
                title={d.label}
                subtitle={lastUsed(d)}
                right={
                  <>
                    <StateChip
                      tone={d.status === 'online' ? 'ok' : 'quiet'}
                      testID={`voice-app-${d.surfaceId}-state`}
                    >
                      {d.status === 'online' ? 'Online' : 'Paired'}
                    </StateChip>
                    <SettingsButton
                      testID={`voice-app-revoke-${d.surfaceId}`}
                      label="Revoke"
                      variant="danger"
                      onPress={() => {
                        void api
                          .revoke(d.surfaceId)
                          .then(() => usePreferencesStore.getState().load())
                          .catch((e: Error) => reportFailure('revoke', e));
                      }}
                    />
                  </>
                }
              />
            ))}
          <SetUp address={data.preferences.voiceAppAddress} />
          {data.devices.every((d) => d.surfaceKind !== 'voice-app') ? (
            <Row title="" right={<Muted testID="voice-app-none">No Patch Voice paired</Muted>} />
          ) : null}
        </>
      )}
    </WithSettings>
  );
}
