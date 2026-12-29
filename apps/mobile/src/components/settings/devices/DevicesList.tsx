// The devices linked to this account, each other one revocable (`POST /api/auth/revoke`), and Link a
// device, which mints a pairing QR another phone scans (`POST /api/auth/pair/start`).

import {
  refreshCheckState,
  serverChecks,
  useCheckStore,
  usePreferencesStore,
  useScreenLoad,
} from '@patch/client';
import type { LinkedDevice } from '@patch/client';
import React from 'react';
import { Pressable, Text, View, useColorScheme } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { create as createQr } from 'qrcode';
import { api } from '../../../api/rest';
import { getRoute } from '../../../config';
import { encodePairingUri } from '@patch/wire';
import { splitByUse } from '@patch/wire/audio';
import { approvesWith } from '../../../lib/checkWords';
import { LINKED_DEVICES_TITLE, friendlyDeviceName } from '../../../lib/labels';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';
import { agoLabel } from '../hostSend';
import { NoticeRow } from '../hostText';
import { Disclosure, Dot, ErrorLine, LoadLine, Muted, SettingsButton, WithSettings } from '../ui';
import { Row } from '../../ui/Row';
import { reportFailure } from '../../../lib/dialogs';

/** The devices this page lists as linked: voice devices, screens and TVs have their own sections. */
const OWN_SECTION_KINDS = new Set(['voice-device', 'voice-app', 'screen', 'tv']);

function DeviceRow({ d }: { d: LinkedDevice }): React.ReactElement {
  const check = useCheckStore((s) => s.server);
  return (
    <Row
      testID={`device-${d.surfaceId}`}
      leading={<Dot on={d.status === 'online'} />}
      title={friendlyDeviceName(d.surfaceKind, d.label)}
      subtitle={deviceSubtitle(d, Date.now(), approvesWith(d, check))}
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
                .catch((e: Error) => reportFailure('revoke', e));
            }}
          />
        )
      }
    />
  );
}

/** Whether chats may read the app version installed on each device (`patch surfaces list`). */
export function DevicesList(): React.ReactElement {
  // The list names who approves; another device being allowed does not reach this one on its own.
  React.useEffect(() => {
    if (serverChecks()) refreshCheckState().catch((e: Error) => reportFailure('permission', e));
  }, []);
  return (
    <>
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
                            .catch((e: Error) => reportFailure('revoke', e))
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
    </>
  );
}

/** `This device`, or its kind; how it approves; when it was last seen if it is not online; then whether notifications are off. */
export function deviceSubtitle(
  d: LinkedDevice,
  now: number = Date.now(),
  approves: string | null = null,
): string {
  const kind = friendlyDeviceName(d.surfaceKind);
  const parts = [
    d.isCurrent ? 'This device' : kind,
    approves,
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
  const read = useScreenLoad<{ nonce: string; uri?: string }>('link-device', () =>
    api.surfacePairStart(),
  );
  const { retry } = read;
  const mint = React.useCallback(() => void retry(), [retry]);
  // A code that could not be re-made is running out: the failure is said in its place.
  const error = read.view === 'waiting' ? null : read.error;
  const issued = error === null ? read.value : undefined;

  React.useEffect(() => {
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
    <View testID="link-device-panel" style={{ padding: space.md, gap: space.sm }}>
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
      ) : read.view === 'loading' ? (
        <Muted testID="link-device-loading">Issuing a pairing code…</Muted>
      ) : (
        <LoadLine view={read.view} failed="" onRetry={mint} testID="link-device-load" />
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
  );
}

/** Link a device: the button, and its pairing QR once opened. */
export function DeviceLink(): React.ReactElement {
  const [linking, setLinking] = React.useState(false);
  return linking ? (
    <LinkDeviceQr onClose={() => setLinking(false)} />
  ) : (
    <Row
      title="Link a device"
      right={
        <SettingsButton
          testID="link-device"
          label="Link"
          variant="quiet"
          onPress={() => setLinking(true)}
        />
      }
    />
  );
}
