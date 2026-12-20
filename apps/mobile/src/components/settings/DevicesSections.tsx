// Settings → Devices (design/settings-redesign): Link a device, and the Linked
// devices (each other one revocable). And the Voice devices rows Settings →
// Voice calls shows.
//
// Linked reads the same `/api/settings` list web does, each other device
// revocable (`POST /api/auth/revoke`). Link a device mints a pairing QR another
// phone scans (`POST /api/auth/pair/start`).

import { useExperimental, usePreferencesStore } from '@patch/client';
import type { LinkedDevice } from '@patch/client';
import React from 'react';
import { Alert, Linking, Pressable, Text, View, useColorScheme } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import Svg, { Path, Rect } from 'react-native-svg';
import { create as createQr } from 'qrcode';
import { api } from '../../api/rest';
import { getRoute } from '../../config';
import { encodePairingUri } from '@patch/wire';
import { splitByUse, voiceDeviceState } from '@patch/wire/audio';
import { LINKED_DEVICES_TITLE, friendlyDeviceName } from '../../lib/labels';
import { fonts, radii, space, typography, useTheme } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { agoLabel } from './hostSend';
import { NoticeRow } from './hostText';
import { SettingsPage } from './SettingsPage';
import { patchShared } from './sharedWrite';
import {
  Disclosure,
  Dot,
  ErrorLine,
  Field,
  Muted,
  SettingsButton,
  ToggleRow,
  WithSettings,
} from './ui';
import { Row } from '../ui/Row';
import { StateChip } from '../ui/StateChip';
import { useRouter } from 'expo-router';
import { setScreenToken } from '../../lib/screenMode';
import { tvSetupCommands } from '@patch/wire/device-control';

const STATE_TONE = { on: 'ok', wait: 'plain', off: 'quiet' } as const;

export function DevicesPage(): React.ReactElement {
  const [linking, setLinking] = React.useState(false);
  const screensOn = useExperimental('experimentalScreens');
  return (
    <SettingsPage
      title="Devices"
      testID="settings-page-devices"
      right={
        linking ? null : (
          <SettingsButton
            testID="link-device"
            label="Link a device"
            onPress={() => setLinking(true)}
          />
        )
      }
    >
      {linking ? <LinkDeviceQr onClose={() => setLinking(false)} /> : null}
      <LinkedDevicesSection />
      <AppVersionsSection />
      {screensOn ? (
        <>
          <ScreensSection />
          <TvSection />
        </>
      ) : null}
    </SettingsPage>
  );
}

/** The devices this page lists as linked: voice devices, screens and TVs have their own sections. */
const OWN_SECTION_KINDS = new Set(['voice-device', 'voice-app', 'screen', 'tv']);

function DeviceRow({ d }: { d: LinkedDevice }): React.ReactElement {
  return (
    <Row
      testID={`device-${d.surfaceId}`}
      leading={<Dot on={d.status === 'online'} />}
      title={friendlyDeviceName(d.surfaceKind, d.label)}
      subtitle={deviceSubtitle(d)}
      right={
        d.isCurrent ? null : (
          <SettingsButton
            testID={`device-revoke-${d.surfaceId}`}
            label="Revoke"
            variant="danger"
            onPress={() => {
              void api
                .revoke(d.surfaceId)
                .then(() => usePreferencesStore.getState().load())
                .catch((e: Error) => Alert.alert('Revoke failed', e.message));
            }}
          />
        )
      }
    />
  );
}

/** Whether chats may read the app version installed on each device (`patch surfaces list`). */
function AppVersionsSection(): React.ReactElement {
  return (
    <SettingsSection title="Chats" testID="settings-app-versions">
      <WithSettings testID="app-versions">
        {(data) => (
          <ToggleRow
            label="Let chats see each device's app version"
            testID="share-app-versions"
            value={data.preferences.shareAppVersions === true}
            onChange={(next) => void patchShared('App versions', { shareAppVersions: next })}
          />
        )}
      </WithSettings>
    </SettingsSection>
  );
}

export function LinkedDevicesSection(): React.ReactElement {
  return (
    <SettingsSection title="Linked" testID="settings-devices">
      <WithSettings testID="devices">
        {(data) => {
          const linked = data.devices.filter((d) => !OWN_SECTION_KINDS.has(d.surfaceKind));
          const { active, unused } = splitByUse(linked, Date.now());
          return (
            <>
              {linked.length === 0 ? (
                <NoticeRow
                  testID="devices-empty"
                  text={`No ${LINKED_DEVICES_TITLE.toLowerCase()}`}
                />
              ) : (
                active.map((d) => <DeviceRow key={d.surfaceId} d={d} />)
              )}
              {unused.length > 0 ? (
                <Disclosure
                  title="Not seen lately"
                  summary={`${unused.length}`}
                  testID="devices-unused"
                >
                  {unused.map((d) => (
                    <DeviceRow key={d.surfaceId} d={d} />
                  ))}
                  <Row
                    title=""
                    right={
                      <SettingsButton
                        testID="devices-remove-unused"
                        label={`Remove ${unused.length} not used for 30 days`}
                        variant="quiet"
                        onPress={() => {
                          void Promise.all(unused.map((d) => api.revoke(d.surfaceId)))
                            .catch((e: Error) => Alert.alert('Revoke failed', e.message))
                            .finally(() => void usePreferencesStore.getState().load());
                        }}
                      />
                    }
                  />
                </Disclosure>
              ) : null}
              <Row
                title="Push"
                right={<Muted testID="push-count">{`${data.push.tokenCount} registered`}</Muted>}
              />
            </>
          );
        }}
      </WithSettings>
    </SettingsSection>
  );
}

/** `This device`, or its kind and, when it is not online, when it was last seen; then whether notifications are off. */
export function deviceSubtitle(d: LinkedDevice, now: number = Date.now()): string {
  const kind = friendlyDeviceName(d.surfaceKind);
  const parts = [
    d.isCurrent ? 'This device' : kind,
    d.isCurrent || d.status === 'online' ? null : `seen ${agoLabel(d.lastHeartbeat, now)}`,
    d.pushDead ? 'Notifications off' : null,
  ];
  return parts.filter((p) => p !== null).join(' · ');
}

/**
 * The pairing code the QR encodes (spec/05 § Canonical QR payload): the one the
 * server made, which knows how a new device should reach it; failing that, the
 * way THIS device reaches it.
 */
export function buildPairingPayload(issued: { nonce: string; uri?: string }): string {
  if (issued.uri) return issued.uri;
  const route = getRoute();
  if (route === null) throw new Error('This device is not paired to a server yet');
  return route.kind === 'direct'
    ? encodePairingUri({ nonce: issued.nonce, server: route.url })
    : encodePairingUri({ nonce: issued.nonce, relay: route.relay });
}

/** The QR as one SVG path of unit squares. */
export function qrPath(payload: string): { size: number; d: string } {
  const { modules } = createQr(payload, { errorCorrectionLevel: 'M' });
  let d = '';
  for (let r = 0; r < modules.size; r++) {
    for (let c = 0; c < modules.size; c++) {
      if (modules.data[r * modules.size + c]) d += `M${c} ${r}h1v1h-1z`;
    }
  }
  return { size: modules.size, d };
}

/**
 * Link a device (spec/10 § Surface linking): mint a genuine single-use nonce
 * only when opened, and show it as a QR the new phone scans plus the code in
 * text. Re-minted before the five-minute expiry while open. A mint failure is
 * shown as itself with a Retry — never a decorative image (NO FALLBACK).
 */
function LinkDeviceQr({ onClose }: { onClose: () => void }): React.ReactElement {
  const colors = useTheme();
  const scheme = useColorScheme();
  const [issued, setIssued] = React.useState<{ nonce: string; uri?: string } | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const mint = React.useCallback(() => {
    setError(null);
    void api
      .surfacePairStart()
      .then((r) => setIssued(r))
      .catch((e: Error) => {
        setIssued(null);
        setError(e.message);
      });
  }, []);

  React.useEffect(() => {
    mint();
    const timer = setInterval(mint, 4.5 * 60 * 1000);
    return () => clearInterval(timer);
  }, [mint]);

  // Scanners read dark modules on a light ground, so the QR always takes the
  // darker of the two palette inks for its modules, whichever scheme is on.
  const dark = scheme === 'dark' ? colors.paper : colors.ink;
  const light = scheme === 'dark' ? colors.ink : colors.paper;
  const nonce = issued?.nonce ?? null;
  const qr = issued ? qrPath(buildPairingPayload(issued)) : null;

  return (
    <SettingsSection title="Link a device" testID="link-device-panel">
      <View style={{ padding: space.md, gap: space.sm }}>
        {error ? (
          <ErrorLine
            testID="link-device-error"
            message={`Could not issue a pairing code: ${error}`}
            onRetry={mint}
          />
        ) : qr && nonce ? (
          <>
            <View
              style={{
                alignSelf: 'center',
                padding: space.md,
                backgroundColor: light,
                borderRadius: radii.sm,
              }}
            >
              <Svg
                testID="link-device-qr"
                width={220}
                height={220}
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                accessibilityLabel="Link-a-device pairing QR code"
              >
                <Rect x={0} y={0} width={qr.size} height={qr.size} fill={light} />
                <Path d={qr.d} fill={dark} />
              </Svg>
            </View>
            <Text
              testID="link-device-nonce"
              selectable
              style={{ color: colors.ink, ...typography.meta, textAlign: 'center' }}
            >
              {nonce}
            </Text>
          </>
        ) : (
          <Muted testID="link-device-loading">Issuing a pairing code…</Muted>
        )}
        <Pressable
          testID="link-device-close"
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={{ alignSelf: 'center' }}
        >
          <Text style={{ color: colors.leaf, fontFamily: fonts.bodyMedium }}>Close</Text>
        </Pressable>
      </View>
    </SettingsSection>
  );
}

/** Where the Voice PE firmware's web setup page lives. */
const VOICE_PE_SETUP_URL = 'https://patch-hq.github.io/patch-voice-pe/';

/**
 * The address to give a new voice device: the server's public one when it has
 * one, else the address this phone reaches it by. A phone that reaches the
 * server only through the relay has none to give a device, and says so.
 */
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
  onDone,
}: {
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
        setConnecting({ name: label, server: addressForDevice(res.serverUrl), token: res.token });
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
                <Row
                  key={d.surfaceId}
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
                            .catch((e: Error) => Alert.alert('Revoke failed', e.message));
                        }}
                      />
                    </>
                  }
                />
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

/**
 * Screens (spec/16 § Screens): displays that show what Patch puts on them. This
 * device can become one: it is added as a screen, keeps that screen's token, and
 * from then on opens onto the display. The account's screens are listed, each
 * revocable.
 */
export function ScreensSection(): React.ReactElement {
  const router = useRouter();
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const becomeScreen = (): void => {
    setBusy(true);
    setError(null);
    api
      .addDevice('screen', name.trim())
      .then((res) => {
        setScreenToken(res.token);
        router.replace('/screen');
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <SettingsSection title="Screens" testID="settings-screens">
      <WithSettings testID="screens">
        {(data) => {
          const screens = data.devices.filter((d) => d.surfaceKind === 'screen');
          return screens.length === 0 ? (
            <Row testID="screens-empty" title="None yet" />
          ) : (
            <>
              {screens.map((d) => (
                <Row
                  key={d.surfaceId}
                  testID={`screen-${d.surfaceId}`}
                  leading={<Dot on={d.status === 'online'} />}
                  title={friendlyDeviceName(d.surfaceKind, d.label)}
                  subtitle={deviceSubtitle(d)}
                  right={
                    <SettingsButton
                      testID={`screen-revoke-${d.surfaceId}`}
                      label="Revoke"
                      variant="danger"
                      onPress={() => {
                        void api
                          .revoke(d.surfaceId)
                          .then(() => usePreferencesStore.getState().load())
                          .catch((e: Error) => Alert.alert('Revoke failed', e.message));
                      }}
                    />
                  }
                />
              ))}
            </>
          );
        }}
      </WithSettings>
      <View style={{ gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md }}>
        <Field
          testID="screen-name"
          placeholder="Name this screen"
          value={name}
          maxLength={60}
          onChangeText={setName}
        />
        {error ? <ErrorLine testID="screen-error" message={error} /> : null}
        <SettingsButton
          testID="screen-become"
          label="Use this device as a screen"
          disabled={busy || name.trim().length === 0}
          onPress={becomeScreen}
        />
      </View>
    </SettingsSection>
  );
}

type TvState = Awaited<ReturnType<typeof api.tv>>;

/**
 * TV (spec/16 § TV): each TV with whether it is there, the bedtime, the PIN
 * (write-only) and adding one, which shows the commands that set it up once.
 */
export function TvSection(): React.ReactElement {
  const [tv, setTv] = React.useState<TvState | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [start, setStart] = React.useState('');
  const [end, setEnd] = React.useState('');
  const [pin, setPin] = React.useState('');
  const [name, setName] = React.useState('');
  const [commands, setCommands] = React.useState<string | null>(null);

  const load = React.useCallback((): void => {
    api
      .tv()
      .then((t) => {
        setTv(t);
        setStart(t.bedtimeStart);
        setEnd(t.bedtimeEnd);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  React.useEffect(load, [load]);

  const fail = (e: Error): void => setError(e.message);
  const saveBedtime = (): void => {
    setError(null);
    // An end left at the default stays the default.
    const follows = tv?.bedtimeEndIsDefault === true && end === tv.bedtimeEnd;
    api
      .setTvBedtime(start, follows ? null : end)
      .then(load)
      .catch(fail);
  };
  const savePin = (): void => {
    setError(null);
    api
      .setTvPin(pin)
      .then(() => {
        setPin('');
        load();
      })
      .catch(fail);
  };
  const addTv = (): void => {
    setError(null);
    const route = getRoute();
    // A TV reaches the server directly; a phone that only has the relay has no address to give it.
    if (route?.kind !== 'direct') {
      setError(
        'This phone reaches Patch through the relay, so it has no server address to give the TV. Add the TV from the web or desktop app.',
      );
      return;
    }
    api
      .addDevice('tv', name.trim())
      .then((res) => {
        setCommands(
          tvSetupCommands({
            tvAddress: '<tv-ip>:5555',
            apkPath: 'patch-tv.apk',
            server: route.url,
            token: res.token,
          }).join('\n'),
        );
        setName('');
        load();
      })
      .catch(fail);
  };

  return (
    <SettingsSection title="TV" testID="settings-tv">
      {tv === null ? (
        error ? null : (
          <Muted>Loading…</Muted>
        )
      ) : (
        <>
          {tv.tvs.length === 0 ? (
            <Row testID="tv-empty" title="None yet" />
          ) : (
            tv.tvs.map((t) => (
              <Row
                key={t.id}
                testID={`tv-${t.id}`}
                leading={<Dot on={t.online} />}
                title={t.label}
                subtitle={t.online ? 'Online' : 'Offline'}
                right={
                  <SettingsButton
                    testID={`tv-revoke-${t.id}`}
                    label="Revoke"
                    variant="danger"
                    onPress={() => {
                      void api
                        .revoke(t.id)
                        .then(load)
                        .catch((e: Error) => Alert.alert('Revoke failed', e.message));
                    }}
                  />
                }
              />
            ))
          )}
          <View style={{ gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md }}>
            <Muted>
              Bedtime: the TV goes to standby at the start and asks for the PIN if woken until the
              end.
            </Muted>
            <Field
              testID="tv-bedtime-start"
              placeholder="22:00"
              value={start}
              onChangeText={setStart}
            />
            <Field testID="tv-bedtime-end" placeholder="08:00" value={end} onChangeText={setEnd} />
            <SettingsButton
              testID="tv-bedtime-save"
              label="Save bedtime"
              disabled={start === tv.bedtimeStart && end === tv.bedtimeEnd}
              onPress={saveBedtime}
            />
            <Muted>
              {tv.pinSet ? 'A PIN is set.' : 'No PIN yet: a locked TV cannot be opened.'}
            </Muted>
            <Field
              testID="tv-pin"
              placeholder="4 to 8 digits"
              value={pin}
              maxLength={8}
              onChangeText={(v) => setPin(v.replace(/\D/g, ''))}
              secureTextEntry
              keyboardType="number-pad"
            />
            <SettingsButton
              testID="tv-pin-save"
              label={tv.pinSet ? 'Change PIN' : 'Set PIN'}
              disabled={pin.length < 4}
              onPress={savePin}
            />
            <Muted testID="tv-status">{tv.problem ?? tv.lockedReason ?? 'Not locked.'}</Muted>
          </View>
        </>
      )}
      <View style={{ gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md }}>
        <Field
          testID="tv-name"
          placeholder="Name this TV"
          value={name}
          maxLength={60}
          onChangeText={setName}
        />
        <SettingsButton
          testID="tv-add"
          label="Add TV"
          disabled={name.trim().length === 0}
          onPress={addTv}
        />
        {commands ? (
          <>
            <Muted>Run these on a computer on the TV's network. The token is shown only now.</Muted>
            <Muted testID="tv-setup-commands">{commands}</Muted>
            <SettingsButton
              testID="tv-setup-copy"
              label="Copy commands"
              onPress={() => void Clipboard.setStringAsync(commands)}
            />
          </>
        ) : null}
        {error ? <ErrorLine testID="tv-error" message={error} /> : null}
      </View>
    </SettingsSection>
  );
}
