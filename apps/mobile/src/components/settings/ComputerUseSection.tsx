// Settings → Computer use: what agents may do with each host's apps, screen, mouse and keyboard
// (spec/02 § Screen control), whether an agent is acting right now, and a Stop that cancels it
// and closes the agent browser's windows. Same REST calls as web's Computer use page.

import type { ComputerUseHost } from '@patch/client';
import React from 'react';
import { Text, View } from 'react-native';
import type { ScreenMode, ScreenUseStatus } from '@patch/wire';
import { api } from '../../api/rest';
import { useUiStore } from '../../stores/uiStore';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { SettingsPage } from './SettingsPage';
import { Chips, ErrorLine, Muted, SettingsButton } from './ui';
import { Row } from '../ui/Row';
import { errorCopy, screenPermissionSteps } from '@patch/wire';

/** Fast while something is moving, so the banner and Stop are never stale. */
const POLL_MS = 2_000;

const MODES: readonly ScreenMode[] = ['enabled', 'ask-when-in-use', 'ask', 'disabled'];
const MODE_LABEL: Record<ScreenMode, string> = {
  enabled: 'Fully enabled',
  'ask-when-in-use': 'Ask when in use',
  ask: 'Always ask',
  disabled: 'Disabled',
};
const PLATFORM_LABEL: Record<string, string> = { darwin: 'macOS', linux: 'Linux' };

function windows(n: number): string {
  return n === 1 ? '1 browser window' : `${n} browser windows`;
}

/** Only what limits the host is said. */
function reachLine(screen: ScreenUseStatus): string | undefined {
  if (screen.reach === 'none') return 'No screen available';
  if (screen.reach === 'controls' && screen.blocked?.permission !== 'screen-recording') {
    return 'App controls only. Screenshots need a display.';
  }
  return undefined;
}

export function ComputerUsePage(): React.ReactElement {
  return (
    <SettingsPage title="Computer use" testID="settings-page-computer">
      <ComputerUseList />
    </SettingsPage>
  );
}

function ComputerUseList(): React.ReactElement {
  const [hosts, setHosts] = React.useState<ComputerUseHost[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const load = React.useCallback(async (): Promise<void> => {
    try {
      setHosts((await api.computerUse()).hosts);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, []);

  React.useEffect(() => {
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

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
      await load();
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed(verb), { detail: e as Error });
    } finally {
      setBusy(null);
    }
  };

  if (loadError !== null) {
    return (
      <ErrorLine
        testID="computer-use-error"
        message={`Couldn’t check: ${loadError}`}
        onRetry={() => void load()}
      />
    );
  }
  if (hosts === null) return <Muted>Checking…</Muted>;
  if (hosts.length === 0) return <Muted>No hosts are online.</Muted>;
  return (
    <>
      {hosts.map((h) => (
        <HostSection
          key={h.hostId}
          host={h}
          busy={busy === h.hostId}
          onStop={() => void run(h.hostId, 'stop', () => api.stopComputerUse(h.hostId))}
          onMode={(m) =>
            void run(h.hostId, 'change screen control', () => api.setScreenMode(h.hostId, m))
          }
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
  onStop,
  onMode,
  onOpenPermission,
}: {
  host: ComputerUseHost;
  busy: boolean;
  onStop: () => void;
  onMode: (mode: ScreenMode) => void;
  onOpenPermission: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const name = host.name ?? host.hostId;
  const screen = host.screen;
  const title = screen ? `${name} · ${PLATFORM_LABEL[screen.platform] ?? screen.platform}` : name;
  const tabs = host.tabs ?? 0;
  if (host.error !== undefined && host.tabs === undefined) {
    return (
      <SettingsSection title={title}>
        <Row testID={`computer-use-${host.hostId}`} title="Couldn’t check" subtitle={host.error} />
      </SettingsSection>
    );
  }
  const screenActive = screen?.active === true;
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
            borderRadius: radii.md,
          }}
        >
          <Text style={{ ...typography.label, color: colors.ink }}>
            Patch is using {name} right now
          </Text>
          <Muted>{action}. Touching the mouse or keyboard pauses it.</Muted>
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
            <Chips
              options={MODES}
              selected={screen.mode}
              onSelect={onMode}
              labelOf={(m) => MODE_LABEL[m]}
              testIDPrefix="screen-control-mode"
              labelPrefix="Screen control"
              disabled={busy}
            />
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
