// Settings → Notifications: every phone and computer signed in, each with its own level, plus the
// master switch that means "all devices". The levels are account settings, so from any one device
// you can see and change them all. The bell in the app keeps collecting whatever a device is set to.

import type { SettingsResponse } from '@patch/client';
import { usePreferencesStore } from '@patch/client';
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Linking } from 'react-native';
import * as Notifications from 'expo-notifications';
import { errorCopy, type NotificationLevel } from '@patch/wire';
import { useUiStore } from '../../stores/uiStore';
import { Row } from '../ui/Row';
import { saveSettings } from '@patch/client';
import { Chips, SettingsButton, ToggleSwitch, WithSettings } from './ui';

const LEVELS = ['all', 'urgent', 'off'] as const satisfies readonly NotificationLevel[];
const LEVEL_LABELS: Record<NotificationLevel, string> = {
  all: 'All',
  urgent: 'Only urgent',
  off: 'Off',
};
const LEVEL_HINTS: Record<NotificationLevel, string> = {
  all: 'Everything',
  urgent: 'Only what needs you: permission prompts, questions, failures, calls',
  off: 'Nothing on this device; the bell still collects it',
};
const KIND_LABELS: Record<string, string> = { web: 'Web', desktop: 'Desktop', mobile: 'Android' };

/** Whether Android lets Patch show notifications; null until read. Re-read on return from system settings. */
function useNotificationsGranted(): boolean | null {
  const pushError = useUiStore((s) => s.pushError);
  const [granted, setGranted] = useState<boolean | null>(null);
  const read = useCallback(() => {
    Notifications.getPermissionsAsync().then(
      (p) => setGranted(p.granted),
      (e: Error) => pushError(errorCopy.title('pushFailed'), { detail: e }),
    );
  }, [pushError]);
  useEffect(() => {
    read();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') read();
    });
    return () => sub.remove();
  }, [read]);
  return granted;
}

const devicesOf = (data: SettingsResponse): SettingsResponse['devices'] =>
  data.devices.filter((d) => d.surfaceKind in KIND_LABELS);

const levelOf = (data: SettingsResponse, surfaceId: string): NotificationLevel =>
  data.preferences.deviceNotifications[surfaceId] ?? 'all';

export function NotificationsMaster(): React.ReactElement {
  return (
    <WithSettings testID="notifications">
      {(data) => {
        const devices = devicesOf(data);
        const anyOn = devices.some((d) => levelOf(data, d.surfaceId) !== 'off');
        return (
          <Row
            title="Notifications"
            subtitle={
              anyOn
                ? 'Every device below. Off here turns them all off.'
                : 'Off on every device. The bell in the app still collects them.'
            }
            right={
              <ToggleSwitch
                testID="notifications-master"
                label="Notifications"
                value={anyOn}
                onChange={(on) =>
                  void saveSettings('Notifications', {
                    deviceNotifications: Object.fromEntries(
                      devices.map((d) => [d.surfaceId, on ? 'all' : 'off'] as const),
                    ),
                  })
                }
              />
            }
          />
        );
      }}
    </WithSettings>
  );
}

export function NotificationsBlocked(): React.ReactElement | null {
  const granted = useNotificationsGranted();
  const details = usePreferencesStore((s) => s.details);
  const preferences = usePreferencesStore((s) => s.preferences);
  const data = details && preferences ? { ...details, preferences } : null;
  const own = data ? devicesOf(data).find((d) => d.isCurrent) : undefined;
  if (granted !== false || !data || !own || levelOf(data, own.surfaceId) === 'off') return null;
  return (
    <Row
      title="Blocked in system settings"
      subtitle="Android is not letting Patch show notifications."
      right={
        <SettingsButton
          label="Open settings"
          variant="quiet"
          testID="notifications-open-settings"
          onPress={() => void Linking.openSettings()}
        />
      }
    />
  );
}

export function NotificationsDevices(): React.ReactElement {
  return (
    <WithSettings testID="notification-devices">
      {(data) => (
        <>
          {devicesOf(data).map((d) => (
            <Row
              key={d.surfaceId}
              title={d.label}
              subtitle={d.isCurrent ? 'This device' : (KIND_LABELS[d.surfaceKind] ?? d.surfaceKind)}
              testID={`notifications-device-${d.surfaceId}`}
              stack
            >
              <Chips
                options={LEVELS}
                selected={levelOf(data, d.surfaceId)}
                testIDPrefix={`notifications-level-${d.surfaceId}`}
                labelPrefix={`${d.label} notifications`}
                labelOf={(l) => LEVEL_LABELS[l]}
                hintOf={(l) => LEVEL_HINTS[l]}
                onSelect={(next) =>
                  void saveSettings('Notifications', {
                    deviceNotifications: {
                      ...data.preferences.deviceNotifications,
                      [d.surfaceId]: next,
                    },
                  })
                }
              />
            </Row>
          ))}
        </>
      )}
    </WithSettings>
  );
}
