// The voice devices Settings → Voice calls lists, and how a new one is connected.

import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { Linking, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { api } from '../../../api/rest';
import { getRoute } from '../../../config';
import { voiceDeviceState } from '@patch/wire/audio';
import { ErrorLine, Field, SettingsButton, WithSettings } from '../ui';
import { Row } from '../../ui/Row';
import { StateChip } from '../../ui/StateChip';
import { reportFailure } from '../../../lib/dialogs';
import { VoiceTrustRow } from './VoiceTrust';

/** Where the Voice PE firmware's web setup page lives. */
const VOICE_PE_SETUP_URL = 'https://patch-hq.github.io/patch-voice-pe/';

/**
 * The address to give a new voice device: the server's public one when it has
 * one, else the address this phone reaches it by. A phone that reaches the
 * server only through the relay has none to give a device, and says so.
 */
const STATE_TONE = { on: 'ok', wait: 'plain', off: 'quiet' } as const;

function addressForDevice(serverUrl: string | null): string {
  if (serverUrl !== null) return serverUrl;
  const route = getRoute();
  if (route?.kind === 'direct') return route.url;
  throw new Error(
    'This phone reaches the server through the relay, which a device cannot use. Add the device from a computer on the same network.',
  );
}

/** What connecting a new device needs: the setup page, the server address and the token. */
function ConnectRows({
  name,
  server,
  token,
  surfaceId,
  onDone,
}: {
  surfaceId: string;
  name: string;
  server: string;
  token: string;
  onDone: () => void;
}): React.ReactElement {
  const [copied, setCopied] = React.useState<'server' | 'token' | null>(null);
  const copy = (what: 'server' | 'token', text: string): void => {
    void Clipboard.setStringAsync(text).then(() => setCopied(what));
  };
  return (
    <View testID="voice-device-connect">
      <Row
        title="Open the setup page"
        right={
          <SettingsButton
            testID="voice-device-open-setup"
            label="Open"
            onPress={() => void Linking.openURL(VOICE_PE_SETUP_URL)}
          />
        }
      />
      <Row
        title="Server address"
        subtitle={server}
        subtitleTestID="voice-device-server"
        right={
          <SettingsButton
            testID="voice-device-server-copy"
            label={copied === 'server' ? 'Copied' : 'Copy address'}
            onPress={() => copy('server', server)}
          />
        }
      />
      <Row
        title="Token"
        subtitle={token}
        subtitleTestID="voice-device-token"
        right={
          <SettingsButton
            testID="voice-device-token-copy"
            label={copied === 'token' ? 'Copied' : 'Copy token'}
            onPress={() => copy('token', token)}
          />
        }
      />
      <VoiceTrustRow surfaceId={surfaceId} />
      <Row
        title={`Connect ${name}`}
        right={<SettingsButton testID="voice-device-add-close" label="Done" onPress={onDone} />}
      />
    </View>
  );
}

/**
 * The rows of Voice devices (spec/16): the account's voice devices with their
 * state, each revocable, and adding one. A new device is listed at once as
 * Waiting for device and says what to give it. A device answers however calls
 * are set to be answered, so there is nothing per device to choose.
 */
export function VoiceDevicesRows(): React.ReactElement {
  const [naming, setNaming] = React.useState(false);
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [connecting, setConnecting] = React.useState<{
    surfaceId: string;
    name: string;
    server: string;
    token: string;
  } | null>(null);

  const add = (): void => {
    const label = name.trim();
    if (label === '') return;
    setBusy(true);
    setError(null);
    api
      .addDevice('voice-device', label)
      .then((res) => {
        setConnecting({
          surfaceId: res.surfaceId,
          name: label,
          server: addressForDevice(res.serverUrl),
          token: res.token,
        });
        setNaming(false);
        setName('');
        // The new device is in the list at once, waiting for it to connect.
        return usePreferencesStore.getState().load();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <WithSettings testID="voice-devices">
      {(data) => (
        <>
          {data.devices
            .filter((d) => d.surfaceKind === 'voice-device')
            .map((d) => {
              const st = voiceDeviceState(d);
              return (
                <React.Fragment key={d.surfaceId}>
                  <Row
                    testID={`voice-device-${d.surfaceId}`}
                    title={d.label}
                    right={
                      <>
                        <StateChip
                          tone={STATE_TONE[st.state]}
                          testID={`voice-device-${d.surfaceId}-state`}
                        >
                          {st.text}
                        </StateChip>
                        <SettingsButton
                          testID={`voice-device-revoke-${d.surfaceId}`}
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
                  {connecting?.surfaceId === d.surfaceId ? null : (
                    <VoiceTrustRow surfaceId={d.surfaceId} />
                  )}
                </React.Fragment>
              );
            })}
          {connecting !== null ? (
            <ConnectRows {...connecting} onDone={() => setConnecting(null)} />
          ) : naming ? (
            <>
              <Row title="Name" stack>
                <Field
                  testID="voice-device-label"
                  accessibilityLabel="Name"
                  placeholder="Kitchen"
                  value={name}
                  maxLength={60}
                  onChangeText={setName}
                />
              </Row>
              {error ? <ErrorLine testID="voice-device-add-error" message={error} /> : null}
              <Row
                title=""
                right={
                  <SettingsButton
                    testID="voice-device-add-submit"
                    label="Add device"
                    disabled={busy || name.trim() === ''}
                    onPress={add}
                  />
                }
              />
            </>
          ) : (
            <Row
              title=""
              right={
                <SettingsButton
                  testID="voice-device-add-open"
                  label="Add device"
                  variant="quiet"
                  onPress={() => setNaming(true)}
                />
              }
            />
          )}
        </>
      )}
    </WithSettings>
  );
}
