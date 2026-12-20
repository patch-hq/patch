// Settings → Voice calls → Voice-only app (spec/07 § Voice-only app → Setting it up;
// design/voice-only-app/main-settings.html): the address Patch Voice reaches this
// server at, each paired Patch Voice with Revoke, and Set up on this phone, which
// opens a pairing window and hands its code to Patch Voice through the
// `patch-voice://pair` link. When Patch Voice is not installed, it says so and
// offers the APK from the server's latest release.

import type { LinkedDevice } from '@patch/client';
import React from 'react';
import { Alert, Linking } from 'react-native';
import { encodePairingUri } from '@patch/wire';
import { api } from '../../api/rest';
import { apiUrl, getRoute } from '../../config';
import { buildVoicePairLink } from '../../lib/voiceLink';
import { useSettingsStore } from '../../stores/settingsStore';
import { SettingsSection } from '../SettingsSection';
import { Row } from '../ui/Row';
import { StateChip } from '../ui/StateChip';
import { agoLabel } from './hostSend';
import { buildPairingPayload } from './DevicesSections';
import { patchShared } from './sharedWrite';
import { ErrorLine, Field, Muted, SettingsButton, WithSettings } from './ui';

/** The server's own name for the APK of the latest Patch Voice, served without a version. */
export const VOICE_APK_PATH = '/api/download/patch-voice.apk';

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

/** The Voice-only app link for `issued`, as Set up on this phone opens it. */
export function voiceAppSetupLink(
  issued: { nonce: string; uri?: string },
  address: string,
): string {
  return buildVoicePairLink(voiceAppPairingCode(issued, address));
}

/** Whether an `openURL` failure means no app answers the link (Android: "Unable to open URL"). */
function notInstalled(e: unknown): boolean {
  return /unable to open url|no activity found|not installed/i.test((e as Error).message ?? '');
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
      void patchShared('Voice-only app address', { voiceAppAddress: draft.trim() });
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
  const [missing, setMissing] = React.useState(false);

  const setUp = (): void => {
    setBusy(true);
    setError(null);
    setMissing(false);
    api
      .surfacePairStart()
      .then((issued) => Linking.openURL(voiceAppSetupLink(issued, address)))
      .catch((e: unknown) => {
        if (notInstalled(e)) setMissing(true);
        else setError((e as Error).message);
      })
      .finally(() => setBusy(false));
  };

  return (
    <>
      {missing ? (
        <Row
          title="Patch Voice is not installed"
          testID="voice-app-missing"
          right={
            <SettingsButton
              testID="voice-app-download"
              label="Download"
              onPress={() => void Linking.openURL(apiUrl(VOICE_APK_PATH))}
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
        <SettingsSection title="Voice-only app" testID="settings-voice-only-app">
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
                          .then(() => useSettingsStore.getState().load())
                          .catch((e: Error) => Alert.alert('Revoke failed', e.message));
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
        </SettingsSection>
      )}
    </WithSettings>
  );
}
