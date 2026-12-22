// The Notifications rows no generic row can draw: the master switch, a level
// per device, and this browser's own permissions (notifications and idle detection).

import { saveSettings, usePreference } from '@patch/client';
import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import type { NotificationLevel } from '@patch/wire';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../../stores/uiStore.js';
import {
  idleDetectionState,
  requestIdleDetection,
  type IdleDetectionState,
} from '../../lib/inputPresence.js';
import {
  browserNotificationState,
  requestBrowserNotifications,
  type BrowserNotificationState,
} from '../../lib/browserNotifications.js';
import { Toggle } from '../../components/Toggle.js';
import { levelOf, NOTIFIABLE_KINDS } from '../../lib/notificationsMaster.js';
import { useDevices } from './DevicesRows.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { Note, Pills, Row } from './ui.js';

const LEVELS = ['all', 'urgent', 'off'] as const satisfies readonly NotificationLevel[];
const LEVEL_LABELS: Record<NotificationLevel, string> = {
  all: 'All',
  urgent: 'Only urgent',
  off: 'Off',
};
const LEVEL_TITLES: Record<NotificationLevel, string> = {
  all: 'Everything',
  urgent: 'Only what needs you: permission prompts, questions, failures, calls',
  off: 'Nothing on this device; the bell still collects it',
};
const KIND_LABELS: Record<string, string> = { web: 'Web', desktop: 'Desktop', mobile: 'Android' };

/** The devices that raise notifications, and what each is set to. */
function useNotifiable() {
  const { devices } = useDevices();
  const levels = usePreference((p) => p.deviceNotifications);
  const notifiable = (devices ?? []).filter((d) => NOTIFIABLE_KINDS.has(d.surfaceKind));
  return { devices, levels, notifiable };
}

/** Write the whole map; this device's own switch follows it (useNotificationLevelSync). */
const setLevels = (next: Record<string, NotificationLevel>): Promise<boolean> =>
  saveSettings('Notifications', { deviceNotifications: next });

export function NotificationsMasterRow(): JSX.Element {
  const { devices, levels, notifiable } = useNotifiable();
  const anyOn = notifiable.some((d) => levelOf(levels, d.surfaceId) !== 'off');
  const [browserNotify] = useState<BrowserNotificationState>(browserNotificationState());
  // The desktop app raises its own native toasts; this grant is a browser's.
  const inDesktopApp = getDesktopBridge() !== undefined;
  return (
    <>
      <Row
        title="Notifications"
        sub={
          anyOn || devices === null
            ? 'Every device below. Off here turns them all off.'
            : 'Off on every device. The bell in the app still collects them.'
        }
        testid="notifications-master"
      >
        <Toggle
          checked={anyOn}
          disabled={devices === null}
          onChange={(on) =>
            void setLevels(
              Object.fromEntries(notifiable.map((d) => [d.surfaceId, on ? 'all' : 'off'] as const)),
            )
          }
          testid="notifications-master-toggle"
        />
      </Row>
      {!inDesktopApp && browserNotify === 'denied' ? (
        <Note testid="notifications-os-blocked">
          Blocked in this browser. Allow notifications for this site in the browser's site settings
          (the icon left of the address bar), then reload.
        </Note>
      ) : null}
    </>
  );
}

export function NotificationsDevicesRows(): JSX.Element {
  const { levels, notifiable } = useNotifiable();
  return (
    <>
      {notifiable.map((d) => (
        <Row
          key={d.surfaceId}
          title={d.label}
          sub={d.isCurrent ? 'This device' : (KIND_LABELS[d.surfaceKind] ?? d.surfaceKind)}
          testid={`notifications-device-${d.surfaceId}`}
        >
          <Pills
            label={`${d.label} notifications`}
            options={LEVELS}
            labels={LEVEL_LABELS}
            titles={LEVEL_TITLES}
            value={levelOf(levels, d.surfaceId)}
            testid={`notifications-level-${d.surfaceId}`}
            onChange={(next) => void setLevels({ ...levels, [d.surfaceId]: next })}
          />
        </Row>
      ))}
    </>
  );
}

/** A permission a browser grants: its state, and the button to ask. Nothing where the browser has no such thing. */
function PermissionRow({
  title,
  testid,
  state,
  allowed,
  onAsk,
}: {
  title: string;
  testid: string;
  state: 'granted' | 'denied' | 'default' | 'prompt' | null;
  allowed: string;
  onAsk: () => void;
}): JSX.Element | null {
  if (state === null) return null;
  return (
    <Row title={title} testid={testid}>
      {state === 'granted' ? (
        <span className="set-sub" data-testid={`${testid}-granted`}>
          {allowed}
        </span>
      ) : (
        <button
          type="button"
          className="btn"
          data-testid={`${testid}-grant`}
          disabled={state === 'denied'}
          onClick={onAsk}
        >
          {state === 'denied' ? 'Blocked in browser' : 'Allow'}
        </button>
      )}
    </Row>
  );
}

const failure = (err: unknown): { detail: string } => ({
  detail: err instanceof Error ? err.message : String(err),
});

export function BrowserNotificationsRow(): JSX.Element | null {
  const pushError = useUiStore((s) => s.pushError);
  const [state, setState] = useState<BrowserNotificationState>(browserNotificationState());
  if (getDesktopBridge() !== undefined || state === 'unsupported') return null;
  return (
    <PermissionRow
      title="Browser notifications"
      testid="browser-notifications"
      state={state}
      allowed="Allowed"
      onAsk={() =>
        requestBrowserNotifications().then(setState, (err: unknown) =>
          pushError(errorCopy.title('pushFailed'), failure(err)),
        )
      }
    />
  );
}

export function IdleDetectionRow(): JSX.Element | null {
  const pushError = useUiStore((s) => s.pushError);
  const [state, setState] = useState<IdleDetectionState | null>(null);
  useEffect(() => {
    idleDetectionState().then(setState, (err: unknown) =>
      pushError(errorCopy.title('idleDetectionFailed'), failure(err)),
    );
  }, [pushError]);
  if (state === null || state === 'unsupported') return null;
  return (
    <PermissionRow
      title="Idle detection"
      testid="idle-detection"
      state={state}
      allowed="Granted"
      onAsk={() =>
        requestIdleDetection().then(setState, (err: unknown) =>
          pushError(errorCopy.title('idleDetectionFailed'), failure(err)),
        )
      }
    />
  );
}
