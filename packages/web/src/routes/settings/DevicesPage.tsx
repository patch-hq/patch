// Settings → Devices: the surfaces linked to this account, and linking another.

import type { JSX } from 'react';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { useExperimental, usePreferencesStore } from '../../stores/preferencesStore.js';
import { Toggle } from '../../components/Toggle.js';
import { patchShared } from './sharedWrite.js';
import { useUiStore } from '../../stores/uiStore.js';
import { AddDevice } from '../../components/AddDevice.js';
import { LinkDeviceQr } from '../../components/LinkDeviceQr.js';
import { Disclosure, Group, Note, OnlineDot, Row, SettingsPage } from './ui.js';
import { TvGroup } from './TvGroup.js';
import { splitByUse } from '@patch/wire/audio';
import { errorCopy } from '@patch/wire';

export type LinkedDevice = Awaited<ReturnType<typeof api.settings>>['devices'][number];

/** The account's linked surfaces (from `/api/settings`) and revoking one. */
export function useDevices(): {
  devices: LinkedDevice[] | null;
  pushCount: number | null;
  revoke: (surfaceId: string) => void;
} {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const pushOk = useUiStore((s) => s.pushOk);
  const { data: settings } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.settings(),
    refetchInterval: 15_000,
  });
  const revokeMut = useMutation({
    mutationFn: (id: string) => api.revoke(id),
    onSuccess: () => {
      pushOk('Device removed');
      qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e) => pushError(errorCopy.failed('revoke'), { detail: e as Error }),
  });
  return {
    devices: settings?.devices ?? null,
    pushCount: settings?.push.tokenCount ?? null,
    revoke: (id) => revokeMut.mutate(id),
  };
}

/** One computer's presence in words (spec/09 § Presence heuristic). */
export function presenceLine(p: NonNullable<LinkedDevice['presence']>): string {
  if (p.state === 'not-reporting') return 'Not reporting';
  if (p.state === 'away') return p.away === 'asleep' ? 'Away: asleep' : 'Away: screen locked';
  const idle = p.idleMs === undefined ? '' : ` ${formatIdle(p.idleMs)} ago`;
  return p.state === 'active' ? `Active, last input${idle}` : `Away: idle, last input${idle}`;
}

function formatIdle(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

const KIND_LABEL: Record<string, string> = {
  web: 'Web',
  desktop: 'Desktop',
  mobile: 'Android',
  'voice-app': 'Patch Voice',
  terminal: 'Terminal',
  'voice-device': 'Voice device',
  screen: 'Screen',
  tv: 'TV',
};

export function DeviceRow({
  device: d,
  onRevoke,
  extra,
}: {
  device: LinkedDevice;
  onRevoke: (surfaceId: string) => void;
  extra?: string;
}): JSX.Element {
  const sub = [
    d.isCurrent ? 'This device' : (KIND_LABEL[d.surfaceKind] ?? d.surfaceKind),
    extra ?? null,
    d.pushDead ? 'Notifications off' : null,
    d.presence ? presenceLine(d.presence) : null,
  ].filter((x): x is string => x !== null);
  return (
    <Row
      testid={`device-${d.surfaceId}`}
      title={
        <>
          <OnlineDot online={d.status === 'online'} /> {d.label}
        </>
      }
      sub={sub.join(' · ')}
    >
      {d.isCurrent ? null : (
        <button
          type="button"
          className="btn btn-ghost btn-danger"
          data-testid={`device-revoke-${d.surfaceId}`}
          onClick={() => onRevoke(d.surfaceId)}
        >
          Revoke
        </button>
      )}
    </Row>
  );
}

export function DevicesPage(): JSX.Element {
  const { devices, pushCount, revoke } = useDevices();
  const [linking, setLinking] = useState(false);
  const screensOn = useExperimental('experimentalScreens');
  const linked =
    devices?.filter(
      (d) =>
        d.surfaceKind !== 'voice-device' && d.surfaceKind !== 'screen' && d.surfaceKind !== 'tv',
    ) ?? null;
  const { active, unused } = splitByUse(linked ?? [], Date.now());
  const row = (d: LinkedDevice): JSX.Element => (
    <DeviceRow
      key={d.surfaceId}
      device={d}
      onRevoke={revoke}
      // Push registration belongs to the devices it is about, not to a
      // heading of its own stating a bare number.
      extra={
        d.surfaceKind === 'mobile' && pushCount !== null
          ? `${pushCount} registered for push`
          : undefined
      }
    />
  );

  return (
    <SettingsPage
      intro="The phones, browsers and desktops signed in to this account."
      title="Linked devices"
      testid="settings-devices"
      actions={
        <button
          type="button"
          className="btn btn-primary"
          data-testid="link-device-open"
          disabled={linking}
          onClick={() => setLinking(true)}
        >
          Link a device
        </button>
      }
    >
      {/* spec/10 § Surface linking — any linked surface can link another, so
          this works from desktop. */}
      {linking ? (
        <Group>
          <div className="set-row stack">
            <LinkDeviceQr onClose={() => setLinking(false)} />
          </div>
        </Group>
      ) : null}

      <Group label="Linked" testid="settings-linked">
        {linked === null ? (
          <Note>Loading…</Note>
        ) : linked.length === 0 ? (
          <Note>No linked surfaces.</Note>
        ) : (
          <>
            {active.map(row)}
            {unused.length > 0 ? (
              <Disclosure
                title="Not seen lately"
                summary={`${unused.length}`}
                testid="devices-unused"
              >
                {unused.map(row)}
                <RemoveUnused unused={unused} />
              </Disclosure>
            ) : null}
          </>
        )}
      </Group>
      <AppVersionsGroup />
      {screensOn ? (
        <>
          <ScreensGroup />
          <TvGroup />
        </>
      ) : null}
    </SettingsPage>
  );
}

/** Whether chats may read the app version installed on each device (`patch surfaces list`). */
function AppVersionsGroup(): JSX.Element {
  const share = usePreferencesStore((s) => s.preferences.shareAppVersions);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <Group label="Chats" testid="settings-app-versions">
      <Row title="Let chats see each device's app version" testid="share-app-versions">
        <Toggle
          checked={share === true}
          disabled={!loaded}
          onChange={(next) => void patchShared('app versions', { shareAppVersions: next })}
          testid="share-app-versions-toggle"
        />
      </Row>
    </Group>
  );
}

/** Take away the devices not used for a month, together. */
function RemoveUnused({ unused }: { unused: LinkedDevice[] }): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const [busy, setBusy] = useState(false);
  const remove = async (): Promise<void> => {
    setBusy(true);
    try {
      await Promise.all(unused.map((d) => api.revoke(d.surfaceId)));
    } catch (e) {
      pushError(errorCopy.failed('revoke'), { detail: e as Error });
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ['settings'] });
    }
  };
  return (
    <Row title="">
      <button
        type="button"
        className="btn"
        data-testid="devices-remove-unused"
        disabled={busy}
        onClick={() => void remove()}
      >
        {`Remove ${unused.length} not used for 30 days`}
      </button>
    </Row>
  );
}

/**
 * Screens (spec/16 § Screens): displays that show what Patch puts on them. A
 * screen is set up with its own token, and revoked like any device.
 */
function ScreensGroup(): JSX.Element {
  const { devices, revoke } = useDevices();
  const [adding, setAdding] = useState(false);
  const screens = devices?.filter((d) => d.surfaceKind === 'screen') ?? null;
  const addButton = adding ? null : (
    <button
      type="button"
      className="btn"
      data-testid="screen-add-open"
      onClick={() => setAdding(true)}
    >
      Add screen
    </button>
  );
  return (
    <Group label="Screens" testid="settings-screens">
      {screens === null ? (
        <Note>Loading…</Note>
      ) : screens.length === 0 ? (
        <Row title="None yet" testid="screens-empty">
          {addButton}
        </Row>
      ) : (
        <>
          {screens.map((d) => (
            <DeviceRow key={d.surfaceId} device={d} onRevoke={revoke} />
          ))}
          {addButton ? <Row title="Add another">{addButton}</Row> : null}
        </>
      )}
      {adding ? (
        <div className="set-row stack">
          <AddDevice onClose={() => setAdding(false)} />
        </div>
      ) : null}
    </Group>
  );
}
