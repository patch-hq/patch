// Settings → Computer use: what agents may do with each host's apps, screen, mouse and keyboard
// (spec/02 § Screen control), whether an agent is acting right now, and a Stop that cancels it
// and closes the agent browser's windows. Same REST calls as web's Computer use page.

import type { ComputerUseHost } from '@patch/client';
import React from 'react';
import { Text, View } from 'react-native';
import type { ScreenMode } from '@patch/wire';
import { api } from '../../api/rest';
import { useUiStore } from '../../stores/uiStore';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { ErrorLine, LoadLine, Muted, SettingsButton } from './ui';
import { Row } from '../ui/Row';
import { OptionPicker } from '../OptionPicker';
import { errorCopy, screenPermissionSteps } from '@patch/wire';
import { reachLine, platformLabel, useScreenLoad } from '@patch/client';

/** Fast while something is moving, so the banner and Stop are never stale. */
const POLL_MS = 2_000;

const MODES: readonly ScreenMode[] = ['disabled', 'ask', 'ask-when-in-use', 'enabled'];
const MODE_LABEL: Record<ScreenMode, string> = {
  disabled: 'Off',
  ask: 'Ask',
  'ask-when-in-use': 'Ask when in use',
  enabled: 'Allow',
};
function windows(n: number): string {
  return n === 1 ? '1 browser window' : `${n} browser windows`;
}

/** The computers that report, read again every moment while this is shown, and what can be done to one. */
export function useComputerHosts() {
  const read = useScreenLoad<ComputerUseHost[]>(
    'computer-use',
    async () => (await api.computerUse()).hosts,
  );
  const { refresh, retry } = read;
  const [busy, setBusy] = React.useState<string | null>(null);

  // A tick joins an ask still out, so a page left open with no connection holds one request, not one a tick.
  React.useEffect(() => {
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  const run = async (
    hostId: string,
    verb: Parameters<typeof errorCopy.failed>[0],
    call: () => Promise<ComputerUseHost>,
  ): Promise<void> => {
    setBusy(hostId);
    try {
      const r = await call();
      if (r.error)
        useUiStore.getState().pushError(errorCopy.failed(verb), { detail: new Error(r.error) });
      await retry();
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed(verb), { detail: e as Error });
    } finally {
      setBusy(null);
    }
  };
  return { read, busy, run };
}

/** A computer's screen setting: one control for Computer use and for Agent access, since it is one setting. */
export function ScreenModePicker({
  host,
  busy,
  run,
}: {
  host: ComputerUseHost;
  busy: boolean;
  run: ReturnType<typeof useComputerHosts>['run'];
}): React.ReactElement | null {
  if (!host.screen) return null;
  return (
    <OptionPicker
      testID={`screen-control-mode-${host.hostId}`}
      selectedId={host.screen.mode}
      selectedLabel={MODE_LABEL[host.screen.mode]}
      options={MODES.map((m) => ({ id: m, label: MODE_LABEL[m] }))}
      disabled={busy}
      onSelect={(m) =>
        void run(host.hostId, 'change screen control', () =>
          api.setScreenMode(host.hostId, m as ScreenMode),
        )
      }
    />
  );
}

export function ComputerUseList(): React.ReactElement {
  const { read, busy, run } = useComputerHosts();
  const { value: hosts, error: loadError, retry } = read;

  if (hosts !== undefined && loadError !== null) {
    return (
      <ErrorLine
        testID="computer-use-error"
        message={`Couldn’t check: ${loadError}`}
        onRetry={() => void retry()}
      />
    );
  }
  if (hosts === undefined) {
    return (
      <LoadLine
        view={read.view}
        failed={`Couldn’t check: ${loadError}`}
        onRetry={() => void retry()}
        testID={read.view === 'failed' ? 'computer-use-error' : 'computer-use-load'}
      />
    );
  }
  if (hosts.length === 0) return <Muted>No hosts are online.</Muted>;
  return (
    <>
      {hosts.map((h) => (
        <HostSection
          key={h.hostId}
          host={h}
          busy={busy === h.hostId}
          run={run}
          onStop={() => void run(h.hostId, 'stop', () => api.stopComputerUse(h.hostId))}
          onOpenPermission={() =>
            void run(h.hostId, 'open System Settings', () => api.openScreenPermission(h.hostId))
          }
        />
      ))}
    </>
  );
}

function HostSection({
  host,
  busy,
  run,
  onStop,
  onOpenPermission,
}: {
  host: ComputerUseHost;
  busy: boolean;
  run: ReturnType<typeof useComputerHosts>['run'];
  onStop: () => void;
  onOpenPermission: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const name = host.name ?? host.hostId;
  const screen = host.screen;
  const title = screen ? `${name} · ${platformLabel(screen.platform)}` : name;
  const tabs = host.tabs ?? 0;
  if (host.error !== undefined && host.tabs === undefined) {
    return (
      <SettingsSection title={title}>
        <Row testID={`computer-use-${host.hostId}`} title="Couldn’t check" subtitle={host.error} />
      </SettingsSection>
    );
  }
  const screenActive = screen?.active === true;
  const youDrive = screenActive && screen?.driver === 'user';
  const active = host.active === true || screenActive;
  const action = (screenActive ? screen?.actionLabel : host.actionLabel) ?? 'Working';
  const blocked = screen?.blocked;
  const reach = screen ? reachLine(screen) : undefined;
  return (
    <SettingsSection title={title}>
      {active ? (
        <View
          testID="computer-use-active"
          accessibilityRole="alert"
          style={{
            padding: space.md,
            gap: space.xs,
            backgroundColor: colors.accentTint,
            borderRadius: radii.radius,
          }}
        >
          <Text style={{ ...typography.label, color: colors.ink }}>
            {youDrive ? `You have control of ${name}` : `Patch is using ${name} right now`}
          </Text>
          <Muted>
            {youDrive
              ? 'The agent is paused.'
              : `${action}. Touching the mouse or keyboard takes over.`}
          </Muted>
          <SettingsButton
            testID="computer-use-stop"
            label={busy ? 'Stopping…' : 'Stop now'}
            disabled={busy}
            onPress={onStop}
          />
        </View>
      ) : null}
      {screen ? (
        <View testID="screen-control-row" style={{ paddingVertical: space.sm, gap: space.xs }}>
          <Text style={{ ...typography.body, color: colors.ink }}>Screen control</Text>
          {reach ? <Muted>{reach}</Muted> : null}
          {screen.reach === 'none' && !blocked ? null : (
            <ScreenModePicker host={host} busy={busy} run={run} />
          )}
        </View>
      ) : null}
      {blocked ? (
        <Row
          testID="screen-control-blocked"
          title={blocked.label}
          subtitle={
            blocked.permission === 'portal'
              ? 'Waiting for permission on the screen'
              : blocked.permission === 'package'
                ? 'Not installed'
                : blocked.canOpenSettings
                  ? screenPermissionSteps(blocked.label)
                  : 'Needs enabling'
          }
          right={
            blocked.canOpenSettings ? (
              <SettingsButton
                testID="screen-control-open-settings"
                label="Open System Settings"
                disabled={busy}
                onPress={onOpenPermission}
              />
            ) : undefined
          }
        />
      ) : null}
      {host.error !== undefined ? <Row title="Couldn’t check" subtitle={host.error} /> : null}
      {!active && tabs > 0 ? (
        <Row
          title="Agent browser"
          subtitle={`${windows(tabs)} left open`}
          right={
            <SettingsButton
              testID="computer-use-stop"
              variant="danger"
              label={busy ? 'Closing…' : 'Close windows'}
              disabled={busy}
              onPress={onStop}
            />
          }
        />
      ) : null}
      {!screen && !active && tabs === 0 && host.error === undefined ? (
        <Row testID={`computer-use-${host.hostId}`} title="Patch isn’t using this computer" />
      ) : null}
    </SettingsSection>
  );
}
