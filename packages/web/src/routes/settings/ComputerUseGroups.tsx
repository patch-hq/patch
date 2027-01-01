// Settings → Computer use: what agents may do with each host's apps, screen, mouse and keyboard
// (spec/02 § Screen control), whether an agent is acting right now, and a Stop button that
// cancels the action and closes the agent browser's windows (design/desktop-computer-use).

import type { ComputerUseHost } from '@patch/client';
import type { JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ScreenMode } from '@patch/wire';
import { api } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';
import { useQueryView } from '../../lib/useQueryView.js';
import { Group, LoadNote, Note, Row } from './ui.js';
import { errorCopy, screenPermissionSteps } from '@patch/wire';
import { reachLine, platformLabel } from '@patch/client';
import { Select } from '../../components/Select.js';

/** Fast while something is moving, so the banner and Stop are never stale. */
const POLL_MS = 2_000;

export const SCREEN_MODE_LABEL: Record<ScreenMode, string> = {
  disabled: 'Off',
  ask: 'Ask',
  'ask-when-in-use': 'Ask when in use',
  enabled: 'Allow',
};

/** A computer's screen setting. One control for Computer use and for Agent access, since it is one setting. */
export function ScreenModeSelect({ host }: { host: ComputerUseHost }): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const name = host.name ?? host.hostId;
  const change = useMutation({
    mutationFn: (mode: ScreenMode) => api.setScreenMode(host.hostId, mode),
    onSuccess: (r) => {
      if (r.error)
        pushError(errorCopy.failed('change screen control'), { detail: new Error(r.error) });
      void qc.invalidateQueries({ queryKey: ['computer-use'] });
    },
    onError: (e) => pushError(errorCopy.failed('change screen control'), { detail: e as Error }),
  });
  return (
    <Select
      aria-label={`Screen control on ${name}`}
      data-testid="screen-control-mode"
      value={host.screen?.mode}
      disabled={change.isPending}
      onChange={(e) => change.mutate(e.target.value as ScreenMode)}
    >
      {(Object.keys(SCREEN_MODE_LABEL) as ScreenMode[]).map((m) => (
        <option key={m} value={m}>
          {SCREEN_MODE_LABEL[m]}
        </option>
      ))}
    </Select>
  );
}

function windows(n: number): string {
  return n === 1 ? '1 browser window' : `${n} browser windows`;
}

function HostCard({
  host,
  busy,
  onStop,
  onOpenPermission,
}: {
  host: ComputerUseHost;
  busy: boolean;
  onStop: () => void;
  onOpenPermission: () => void;
}): JSX.Element {
  const name = host.name ?? host.hostId;
  const screen = host.screen;
  const label = screen ? `${name} · ${platformLabel(screen.platform)}` : name;
  const tabs = host.tabs ?? 0;
  // A host that did not answer at all has no `tabs`: it shows only why.
  if (host.error !== undefined && host.tabs === undefined) {
    return (
      <Group label={label} testid={`computer-use-${host.hostId}`}>
        <Row title="Couldn’t check" sub={host.error} />
      </Group>
    );
  }
  const screenActive = screen?.active === true;
  const active = host.active === true || screenActive;
  const youHaveIt = screenActive && screen?.driver === 'user';
  // A session waiting on a permission has no action yet; the blocked row below says what is missing.
  const action = screenActive ? screen?.actionLabel : (host.actionLabel ?? 'Working');
  const reach = screen ? reachLine(screen) : undefined;
  const blocked = screen?.blocked;
  return (
    <Group label={label} testid={`computer-use-${host.hostId}`}>
      {active ? (
        <div className="set-computer-live" role="status" data-testid="computer-use-active">
          <div className="set-computer-live-title">
            {youHaveIt ? `You have control of ${name}` : `Patch is using ${name} right now`}
          </div>
          {youHaveIt ? (
            <p className="set-computer-live-copy">The agent is paused.</p>
          ) : action ? (
            <p className="set-computer-live-copy">
              {action}. Touching the mouse or keyboard takes over.
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            data-testid="computer-use-stop"
            disabled={busy}
            onClick={onStop}
          >
            {busy ? 'Stopping…' : 'Stop now'}
          </button>
        </div>
      ) : null}
      {screen ? (
        screen.reach === 'none' && !blocked ? (
          <Row title="Screen control" sub={reach} testid="screen-control-row" />
        ) : (
          <Row title="Screen control" sub={reach} testid="screen-control-row">
            <ScreenModeSelect host={host} />
          </Row>
        )
      ) : null}
      {blocked ? (
        <Row
          title={blocked.label}
          sub={
            <span className="set-error">
              {blocked.permission === 'portal'
                ? 'Waiting for permission on the screen'
                : blocked.permission === 'package'
                  ? 'Not installed'
                  : blocked.canOpenSettings
                    ? screenPermissionSteps(blocked.label)
                    : 'Needs enabling'}
            </span>
          }
          testid="screen-control-blocked"
        >
          {blocked.canOpenSettings ? (
            <button
              type="button"
              className="btn"
              data-testid="screen-control-open-settings"
              disabled={busy}
              onClick={onOpenPermission}
            >
              Open System Settings
            </button>
          ) : undefined}
        </Row>
      ) : null}
      {host.error !== undefined ? <Row title="Couldn’t check" sub={host.error} /> : null}
      {!active && tabs > 0 ? (
        <Row title="Agent browser" sub={`${windows(tabs)} left open`}>
          <button
            type="button"
            className="btn btn-ghost btn-danger"
            data-testid="computer-use-stop"
            disabled={busy}
            onClick={onStop}
          >
            {busy ? 'Closing…' : 'Close windows'}
          </button>
        </Row>
      ) : null}
      {!screen && !active && tabs === 0 && host.error === undefined ? (
        <Row title="Patch isn’t using this computer" />
      ) : null}
    </Group>
  );
}

export function ComputerUseGroups(): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const read = useQuery({
    queryKey: ['computer-use'],
    queryFn: () => api.computerUse(),
    refetchInterval: POLL_MS,
  });
  const { data, error } = read;
  const { view, retry } = useQueryView(read, ['computer-use']);
  const done = () => qc.invalidateQueries({ queryKey: ['computer-use'] });
  const stop = useMutation({
    mutationFn: (hostId: string) => api.stopComputerUse(hostId),
    onSuccess: (r) => {
      useUiStore.getState().pushOk('Stopped', r.closed ? `Closed ${windows(r.closed)}` : undefined);
      void done();
    },
    onError: (e) => pushError(errorCopy.failed('stop'), { detail: e as Error }),
  });
  const permission = useMutation({
    mutationFn: (hostId: string) => api.openScreenPermission(hostId),
    onSuccess: (r) => {
      if (r.error)
        pushError(errorCopy.failed('open System Settings'), { detail: new Error(r.error) });
      void done();
    },
    onError: (e) => pushError(errorCopy.failed('open System Settings'), { detail: e as Error }),
  });
  const busyFor = (hostId: string) =>
    (stop.isPending && stop.variables === hostId) ||
    (permission.isPending && permission.variables === hostId);

  return (
    <>
      {error && data !== undefined ? (
        <Note testid="computer-use-error">Couldn’t check: {(error as Error).message}</Note>
      ) : data === undefined ? (
        <LoadNote
          view={view}
          failed={`Couldn’t check: ${error?.message}`}
          onRetry={retry}
          testid={view === 'failed' ? 'computer-use-error' : undefined}
        />
      ) : data.hosts.length === 0 ? (
        <Note>No hosts are online.</Note>
      ) : (
        data.hosts.map((h) => (
          <HostCard
            key={h.hostId}
            host={h}
            busy={busyFor(h.hostId)}
            onStop={() => stop.mutate(h.hostId)}
            onOpenPermission={() => permission.mutate(h.hostId)}
          />
        ))
      )}
    </>
  );
}
