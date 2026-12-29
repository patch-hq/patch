// Settings → Updates: one account-wide switch over every part of Patch
// (spec/11 § One update switch). On: the server and hosts move to each new release
// together in the background, and the window offers one Restart (UpdateBanner).
// Off: nothing moves until "Update everything", which updates the server, then
// every host. The user never manages parts one by one.

import { type HostPresence, usePreference, usePresenceStore, relativeIso } from '@patch/client';
import type { JSX } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { VersionReport } from '@patch/wire';
import { DEV_CHANNEL_WARNING } from '@patch/wire/settings';
import { api } from '../../api/rest.js';
import { getDesktopBridge, type DesktopUpdaterState } from '../../lib/desktopBridge.js';
import { Toggle } from '../../components/Toggle.js';
import { sortHosts } from './hostScope.js';
import { useQueryView } from '../../lib/useQueryView.js';
import { LoadNote, Row } from './ui.js';

function useVersionReport() {
  return useQuery<VersionReport>({ queryKey: ['version'], queryFn: () => api.version() });
}

/** The desktop shell's updater state, live; null outside the desktop app. */
function useShell(): { shell: DesktopUpdaterState | null; checkShell: () => void } {
  const bridge = getDesktopBridge();
  const [shell, setShell] = useState<DesktopUpdaterState | null>(null);
  // Subscribe to shell updater pushes (download finished, check failed) so the
  // row is live rather than a snapshot taken when Settings mounted.
  useEffect(() => {
    if (!bridge?.getUpdaterState) return;
    void bridge.getUpdaterState().then(setShell);
    return bridge.onUpdaterState?.(setShell);
  }, [bridge]);
  const checkShell = useCallback(() => {
    if (!bridge?.checkForUpdates) return;
    void bridge.checkForUpdates().then(setShell);
  }, [bridge]);
  return { shell, checkShell };
}

export type BehindItem =
  | { kind: 'host'; host: HostPresence }
  | { kind: 'drift'; key: string; driftKind: string; detail: string; remedy: string };

/** Everything that is behind — what the Updates page lists and the nav pip counts. */
export function useBehind(): BehindItem[] {
  const hosts = usePresenceStore((s) => s.hosts);
  const { data: report } = useVersionReport();
  const items: BehindItem[] = sortHosts(Object.values(hosts))
    .filter((h) => h.host?.updateAvailable === true)
    .map((host) => ({ kind: 'host' as const, host }));
  const hostRowsExplain = items.length > 0;
  for (const d of report?.drift ?? []) {
    // Under the Vite dev server the UI is served by Vite, so the server has none.
    if (import.meta.env.DEV && d.kind === 'web-missing') continue;
    // The agent lagging the server is the same fact as a host being behind; the
    // host row already says it (and whether it is only waiting on chats).
    if (d.kind === 'daemon-server-mismatch' && hostRowsExplain) continue;
    items.push({
      kind: 'drift',
      key: `${d.kind}-${d.detail}`,
      driftKind: d.kind,
      detail: d.detail,
      remedy: d.remedy,
    });
  }
  return items;
}

/**
 * What a drift means, said plainly. The server's own detail can carry build
 * hashes and its remedy developer commands, so neither is shown.
 */
const DRIFT_WORDS: Record<string, string> = {
  'web-missing': 'The server has no copy of the web app to serve',
  'web-unstamped': 'The web app on the server has no version, so it may be out of date',
  'web-server-mismatch': 'The web app on the server is a different version from the server',
  'version-scheme-mismatch': 'Parts of Patch report their versions in different formats',
  'daemon-server-mismatch': 'A host is on a different version from the server',
  'host-unstamped': 'A host reports no version',
  'host-unsupported': 'A host is too old to work with this server',
  'client-version-unknown': 'A device reports a version that can’t be compared',
  'client-behind': 'A device is on an older version; reload it',
};

function isNewer(candidate: string, running: string): boolean {
  const parse = (v: string): number[] | null => {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const a = parse(candidate);
  const b = parse(running);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

/** Why a host's last try at the update it is behind on failed, unless it is trying again now. */
const hostFailure = (h: HostPresence): string | undefined =>
  h.host?.update?.phase ? undefined : h.host?.updateRefused;

export const UPDATE_ALL_HINT = 'Chats run in their own processes and keep running.';

/** The version, whether an update is running or due, "Update everything" when updates are manual, and Check now. */
export function UpdatesStatusRows(): JSX.Element {
  const read = useVersionReport();
  const { data: report, error, isFetching, refetch } = read;
  const { view, retry } = useQueryView(read, ['version']);
  const { shell, checkShell } = useShell();
  const behind = useBehind();
  const autoUpdate = usePreference((p) => p.autoUpdateHosts);
  const [requested, setRequested] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);

  const running = report?.server.version ?? null;
  const available = report?.release?.available ?? null;
  const newer = running !== null && available !== null && isNewer(available, running);
  const hostsBehind = behind.some((b) => b.kind === 'host');
  const failed = report?.release?.failed ?? null;
  const hostFailed = behind.some((b) => b.kind === 'host' && hostFailure(b.host) !== undefined);
  const anyFailed = failed !== null || hostFailed;
  const updating = !anyFailed && (report?.release?.updating === true || requested);

  // Poll while an update runs, so the page follows it to the end.
  useEffect(() => {
    if (!updating) return;
    const id = window.setInterval(() => void refetch(), 10_000);
    return () => window.clearInterval(id);
  }, [updating, refetch]);
  useEffect(() => {
    if (requested && (failed || (report?.release?.updating === false && !newer && !hostsBehind))) {
      setRequested(false);
    }
  }, [requested, report, newer, hostsBehind, failed]);

  const updateEverything = (): void => {
    setRequestError(null);
    setRequested(true);
    api.updateAll().then(
      () => void refetch(),
      (err: unknown) => {
        setRequested(false);
        setRequestError(err instanceof Error ? err.message : String(err));
      },
    );
  };

  // The nav marks Updates for drift too, so the page says what it is.
  const drift = behind.flatMap((b) => (b.kind === 'drift' ? [b] : []));
  const statusSub = failed
    ? failed.reason
    : drift.length > 0
      ? [
          ...new Set(
            drift.map((d) => DRIFT_WORDS[d.driftKind] ?? 'Parts of Patch are out of step'),
          ),
        ].join('. ')
      : undefined;
  // A failed update can only be retried by asking again, whatever the switch says.
  const offerUpdateAll = anyFailed || (!autoUpdate && (newer || hostsBehind || updating));
  let status = 'Up to date';
  if (!report) status = 'Checking…';
  else if (anyFailed) status = 'Update failed';
  else if (updating || newer || hostsBehind) status = 'Updating…';
  else if (drift.length > 0) status = 'Needs attention';
  const onlyDownloadLeft = status === 'Up to date' && shell?.downloadUrl != null;

  return (
    <>
      {view === 'slow' || view === 'waiting' ? (
        <LoadNote view={view} failed="" onRetry={retry} testid="version-load" />
      ) : null}
      {error && view !== 'waiting' ? (
        <Row
          title={<span data-testid="version-error">Could not check for updates</span>}
          sub={(error as Error).message}
        >
          <button type="button" className="btn" onClick={retry}>
            Retry
          </button>
        </Row>
      ) : null}
      {shell?.downloadUrl ? (
        <Row title="Available" testid="shell-download">
          <span className="set-val set-val-available">{shell.availableVersion}</span>
          <a className="set-link" href={shell.downloadUrl} data-testid="shell-download-link">
            Download
          </a>
        </Row>
      ) : null}
      {newer && !autoUpdate ? (
        <Row title="Available" testid="version-available">
          <span className="set-val set-val-available">{available}</span>
        </Row>
      ) : null}
      {anyFailed || (!offerUpdateAll && !onlyDownloadLeft) ? (
        <Row title="Status" sub={statusSub} testid="version-status">
          <span className="set-val" data-testid="update-status">
            {status}
          </span>
        </Row>
      ) : null}
      {offerUpdateAll ? (
        <Row
          title={
            <button
              type="button"
              className="btn btn-primary"
              data-testid="update-all"
              disabled={updating}
              onClick={updateEverything}
            >
              {updating ? 'Updating…' : 'Update everything'}
            </button>
          }
          sub={requestError ?? UPDATE_ALL_HINT}
          testid="update-all-row"
        />
      ) : null}
      <Row title="Last updated" testid="version-last-updated">
        <span className="set-val">{report ? relativeIso(report.server.startedAt) : '—'}</span>
      </Row>
      <Row title="Check for updates">
        <button
          type="button"
          className="btn"
          data-testid="version-check-now"
          disabled={isFetching}
          onClick={() => {
            void refetch();
            checkShell();
          }}
        >
          {isFetching ? 'Checking…' : 'Check now'}
        </button>
      </Row>
    </>
  );
}

/** Whether tagged stable releases are all this account takes, or every development build too. */
export function ReleaseChannelRow(): JSX.Element | null {
  const { data: report, refetch } = useVersionReport();
  const [channelError, setChannelError] = useState<string | null>(null);
  const channel = report?.release?.channel ?? null;
  if (channel === null || channel === 'off') return null;
  const setDev = (next: boolean): void => {
    setChannelError(null);
    api.setReleaseChannel(next ? 'dev' : 'stable').then(
      () => void refetch(),
      (err: unknown) => setChannelError(err instanceof Error ? err.message : String(err)),
    );
  };
  return (
    <Row
      title="Include development builds"
      sub={
        channelError ??
        (channel === 'dev' ? DEV_CHANNEL_WARNING : 'Off: tagged stable releases only.')
      }
      testid="release-channel"
    >
      <Toggle checked={channel === 'dev'} onChange={setDev} testid="release-channel-toggle" />
    </Row>
  );
}

/** The hosts that have an update waiting, or that could not take it and why. */
export function UpdatesHostsRows(): JSX.Element | null {
  const hosts = useBehind().flatMap((b) => (b.kind === 'host' ? [b.host] : []));
  return (
    <>
      {hosts.map((h) => (
        <Row
          key={h.hostId}
          title={h.host?.hostName ?? h.hostId}
          sub={hostFailure(h)}
          testid={`updates-host-${h.hostId}`}
        >
          {hostFailure(h) ? null : <span className="set-val">Update available</span>}
        </Row>
      ))}
    </>
  );
}
