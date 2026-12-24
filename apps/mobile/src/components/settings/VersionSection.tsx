// Settings → Updates (spec/11 § Mobile OTA, § Version reporting). Says whether
// Patch is up to date, with one action when it is not, what this phone and each
// host runs, a manual check and when it last ran. The
// Settings list puts a pip on Updates whenever something is behind
// (useUpdatesBehind).
//
// Three cases look alike from the OTA's own point of view and have to be told
// apart: an update downloaded but not yet launched (`checkForUpdateAsync` then
// reports nothing further, so the page must say "restart", not "up to date");
// a launch not yet checking the paired server (updateSource.ts); and a phone on
// an older native runtime, for which the server correctly offers nothing over
// the air. The published APK's runtime is what tells the last one apart from
// genuinely current: that build is INSTALLED in place, from here.

import { usePresenceStore, useLinkDown, type HostPresence } from '@patch/client';
import { DEV_CHANNEL_WARNING } from '@patch/wire/settings';
import React from 'react';
import { createAccountStore } from '@patch/client';
import * as Application from 'expo-application';
import * as Updates from 'expo-updates';
import { useUpdates } from 'expo-updates';
import { describeStuckUpdate, type VersionReport } from '@patch/wire';
import { api } from '../../api/rest';
import { appName, isVoiceApp } from '../../lib/appVariant';
import { mobileBuildInfo } from '../../lib/buildInfo';
import { getLastCheckedAt, runUpdateCheck, type UpdateCheckResult } from '../../lib/updateCheck';
import { installApk, useApkInstallStore } from '../../lib/apkInstall';
import { refreshPublishedApk, usePublishedApkStore } from '../../lib/publishedApk';
import { updateSourceProblem } from '../../lib/updateSource';
import { SettingsSection } from '../SettingsSection';
import { sendToHost } from './hostSend';
import { sortedHosts } from './hostText';
import { ErrorLine, RowValue, SettingsButton, ToggleSwitch, ValueRow } from './ui';
import { Row } from '../ui/Row';
import * as Clipboard from 'expo-clipboard';
import {
  clearExitLog,
  exitLogText,
  noteIntentionalRestart,
  readExitLog,
  runningSince,
  setTelemetryEnabled,
  telemetryEnabled,
} from '../../lib/exitLog';
import { logUpdater, readUpdaterLog, updaterLogText } from '../../lib/updaterLog';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short absolute timestamp, e.g. "31 Jul 2026, 14:07". Manual (not toLocale*,
 *  which is unreliable under Hermes) so it renders identically on every device. */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Whether anything is behind — an update downloaded and waiting for a restart,
 * a newer APK than this phone runs, or a machine with a host update. Drives the
 * pip on the Settings list's Updates row.
 */
export function useUpdatesBehind(): boolean {
  const { isUpdatePending } = useUpdates();
  const apk = usePublishedApkStore((s) => s.apk);
  const hostBehind = usePresenceStore((s) =>
    Object.values(s.hosts).some((h) => h.host?.updateAvailable === true),
  );
  return isUpdatePending || (apk?.needsInstall ?? false) || hostBehind;
}

function hostStatus(h: HostPresence, linkDown: boolean): string {
  if (linkDown) return 'Not checked while offline';
  if (!h.online) return 'Offline';
  const stuck = h.host ? describeStuckUpdate(h.host) : undefined;
  if (stuck) return stuck;
  if (h.host?.updateRefused) return h.host.updateRefused;
  if (h.host?.updateWaitingForCalls) return 'Update waits for the call to end';
  if (h.host?.updatePending) return 'Update on its way';
  return h.host?.updateAvailable ? 'Update available' : 'Up to date';
}

/** How long a reload may take to replace this page before it counts as not having happened. */
const RELOAD_WAIT_MS = 4000;

/**
 * `voiceOnly`: Patch Voice's own Updates section (spec/07 § Voice-only app), drawn inside
 * its Settings page instead of a page of its own — the status row with Check now,
 * Last checked and This phone. Hosts, the version report and the exit log
 * are the phone app's: the server refuses them to Patch Voice's credential.
 */
interface VersionReportState {
  report: VersionReport | null;
  error: string | null;
  read: () => void;
}

/** The server's version report, read once for every row on the page that needs it. */
const useVersionReport = createAccountStore<VersionReportState>((set) => ({
  report: null,
  error: null,
  read: () => {
    set({ error: null });
    api.version().then(
      (report) => set({ report }),
      (e: Error) => set({ error: e.message }),
    );
  },
}));

export function UpdatesStatus({ voiceOnly = false }: { voiceOnly?: boolean }): React.ReactElement {
  const { isUpdatePending, isChecking, isDownloading, checkError } = useUpdates();
  const [lastChecked, setLastChecked] = React.useState<string | null>(() => getLastCheckedAt());
  const [checking, setChecking] = React.useState(false);
  const [checkedResult, setCheckedResult] = React.useState<UpdateCheckResult | null>(null);
  const apk = usePublishedApkStore((s) => s.apk);
  const apkError = usePublishedApkStore((s) => s.error);
  const install = useApkInstallStore((s) => s.state);
  const hosts = usePresenceStore((s) => s.hosts);
  const [restartError, setRestartError] = React.useState<string | null>(null);
  const { report, error: reportError, read: readReport } = useVersionReport();

  const sourceProblem = updateSourceProblem();

  React.useEffect(() => {
    if (voiceOnly) return;
    // A page opened again says Checking until this read answers, never the last open's answer.
    useVersionReport.setState({ report: null });
    readReport();
  }, [readReport, voiceOnly]);

  const check = React.useCallback(async () => {
    setChecking(true);
    setCheckedResult(null);
    const res = await runUpdateCheck();
    setLastChecked(getLastCheckedAt());
    setCheckedResult(res);
    setChecking(false);
    if (!voiceOnly) readReport();
    void refreshPublishedApk();
  }, [readReport, voiceOnly]);

  const busy = checking || isChecking || isDownloading;
  const pending = isUpdatePending || checkedResult?.status === 'downloaded';
  // Only a build on another runtime: a newer one on this runtime comes over
  // the air.
  const apkAvailable = !pending && (apk?.needsInstall ?? false);
  const installing = install.phase === 'downloading' || install.phase === 'installing';
  const failure =
    checkedResult?.status === 'error'
      ? checkedResult.message
      : checkError
        ? checkError.message
        : null;

  const behindHosts = voiceOnly
    ? []
    : Object.values(hosts).filter((h) => h.host?.updateAvailable === true);
  const onlineBehind = behindHosts.filter((h) => h.online);
  // The agent lagging the server is the same fact a host row already states.
  const drift = (report?.drift ?? []).filter(
    (d) => !(d.kind === 'daemon-server-mismatch' && behindHosts.length > 0),
  );
  const anyBehind = pending || apkAvailable || behindHosts.length > 0 || drift.length > 0;

  let sentence: string;
  if (busy) sentence = isDownloading ? 'Downloading update…' : 'Checking for updates…';
  else if (install.phase === 'downloading')
    sentence = `Downloading update${install.fraction !== null ? ` · ${Math.round(install.fraction * 100)}%` : ''}`;
  else if (install.phase === 'installing') sentence = 'Installing update…';
  else if (restartError) sentence = restartError;
  else if (pending) sentence = 'Update ready';
  else if (apkAvailable) sentence = 'Update available';
  // Ahead of the over-the-air notes: where there is no over-the-air route, the
  // APK is the only update there is.
  else if (apkError) sentence = `Couldn't check for updates: ${apkError}`;
  else if (sourceProblem) sentence = sourceProblem;
  else if (failure) sentence = `Couldn't check for updates: ${failure}`;
  else if (reportError) sentence = `Couldn't check for updates: ${reportError}`;
  else if (anyBehind) sentence = 'Update available';
  else if (!report && !voiceOnly) sentence = 'Checking for updates…';
  else sentence = 'Up to date';

  // One action for the one thing that matters most; the rest follows on its own.
  let action: React.ReactElement | null = null;
  if (pending) {
    action = (
      <SettingsButton
        testID="restart-to-update"
        label="Restart to update"
        onPress={() => {
          logUpdater('install-requested', 'Restart to update pressed');
          noteIntentionalRestart();
          setRestartError(null);
          // A failed reload is shown, not swallowed.
          Updates.reloadAsync()
            .then(() => {
              // A reload that worked tears this page down. Still here after
              // the wait means the app restarted into nothing new.
              setTimeout(() => {
                logUpdater('error', 'reload returned but the app did not restart');
                setRestartError("Restart didn't apply the update. Close and reopen the app.");
              }, RELOAD_WAIT_MS);
            })
            .catch((e: Error) => {
              logUpdater('error', `reload failed: ${String(e)}`);
              setRestartError(`Couldn't restart: ${e.message}`);
            });
        }}
      />
    );
  } else if (apkAvailable && apk) {
    action = (
      <SettingsButton
        testID="install-apk"
        label={installing ? 'Installing…' : 'Update'}
        disabled={installing}
        onPress={() => void installApk(apk.url, apk.version)}
      />
    );
  } else if (onlineBehind.length > 0) {
    action = (
      <SettingsButton
        testID="update-all"
        label="Update"
        onPress={() =>
          onlineBehind.forEach(
            (h) => void sendToHost(h.hostId, { type: 'host.update', hostId: h.hostId }, 'update'),
          )
        }
      />
    );
  }

  const checkButton = (
    <SettingsButton
      testID="check-updates"
      label={busy ? 'Checking…' : 'Check now'}
      onPress={() => void check()}
      disabled={busy}
      // Beside a primary action (Restart to update, Update) it is the quiet one.
      variant={voiceOnly && action !== null ? 'quiet' : 'primary'}
    />
  );
  const lastCheckedRow = (
    <ValueRow
      label="Last checked"
      value={lastChecked ? formatWhen(lastChecked) : 'Never'}
      testID="update-last-checked"
    />
  );
  // Patch Voice's Updates is one card (design/voice-only-app/settings.html): the status
  // with its buttons, when it last checked, and what this phone runs.
  if (voiceOnly) {
    return (
      <SettingsSection testID="updates-status">
        <Row
          title={sentence}
          titleTestID="update-status"
          right={
            <>
              {action}
              {checkButton}
            </>
          }
        />
        {lastCheckedRow}
        <PhoneRow />
      </SettingsSection>
    );
  }
  return (
    <>
      <Row
        title={sentence}
        titleTestID="update-status"
        right={
          <>
            {action}
            {checkButton}
          </>
        }
      />
      {reportError ? (
        <ErrorLine testID="version-error" message={reportError} onRetry={readReport} />
      ) : null}
      {lastCheckedRow}
    </>
  );
}

/** Whether the server follows development builds, as web's Updates page offers it. */
export function ReleaseChannel(): React.ReactElement | null {
  const channel = useVersionReport((s) => s.report?.release?.channel ?? null);
  const read = useVersionReport((s) => s.read);
  const [error, setError] = React.useState<string | null>(null);
  if (channel === null || channel === 'off') return null;
  return (
    <Row
      title="Include development builds"
      subtitle={
        error ?? (channel === 'dev' ? DEV_CHANNEL_WARNING : 'Off: tagged stable releases only.')
      }
      right={
        <ToggleSwitch
          testID="release-channel"
          label="Include development builds"
          value={channel === 'dev'}
          onChange={(dev) => {
            setError(null);
            api
              .setReleaseChannel(dev ? 'dev' : 'stable')
              .then(read, (e: Error) => setError(e.message));
          }}
        />
      }
    />
  );
}

export function UpdatesHosts(): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  const linkDown = useLinkDown();
  return (
    <>
      {sortedHosts(hosts).map(({ host: h, name }) => (
        <Row
          key={h.hostId}
          title={name}
          subtitle={hostStatus(h, linkDown)}
          testID={`version-host-${h.hostId}`}
          right={h.host ? <RowValue>{h.host.hostVersion}</RowValue> : null}
        />
      ))}
    </>
  );
}

/** The JS bundle this phone runs, the APK under it, and when it last changed. */
export function PhoneRow(): React.ReactElement {
  const since = runningSince();
  const apk = Application.nativeApplicationVersion;
  return (
    <Row
      title="This phone"
      subtitle={[
        apk ? `${isVoiceApp() ? appName() : 'App'} ${apk}` : null,
        since !== null ? `Updated ${formatWhen(new Date(since).toISOString())}` : null,
      ]
        .filter((s) => s !== null)
        .join(' · ')}
      testID="version-phone-row"
      right={<RowValue>{mobileBuildInfo().version}</RowValue>}
    />
  );
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function ShareCrashReports(): React.ReactElement {
  const [share, setShare] = React.useState(() => telemetryEnabled());
  return (
    <Row
      title="Share crash reports"
      subtitle="Off: exits and crashes stay on this phone"
      right={
        <ToggleSwitch
          testID="share-crash-reports"
          label="Share crash reports"
          value={share}
          onChange={(next) => {
            setTelemetryEnabled(next);
            setShare(next);
          }}
        />
      }
    />
  );
}

/** The on-device record of why the app stopped. */
export function ExitLog(): React.ReactElement {
  const [entries, setEntries] = React.useState(() => readExitLog());
  const shown = [...entries].reverse().slice(0, 10);
  return (
    <>
      {shown.length === 0 ? (
        <Row title="Nothing recorded" testID="exit-log-empty" />
      ) : (
        shown.map((e) => {
          const d = new Date(e.at);
          return (
            <Row
              key={`${e.at}-${e.kind}`}
              title={e.detail}
              subtitle={`${e.kind} · ${d.getDate()} ${MONTHS[d.getMonth()]}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`}
              testID={`exit-log-${e.at}`}
            />
          );
        })
      )}
      {entries.length > 0 ? (
        <Row
          title="Copy log"
          testID="exit-log-copy"
          right={
            <SettingsButton
              testID="exit-log-clear"
              label="Clear"
              variant="quiet"
              onPress={() => {
                clearExitLog();
                setEntries([]);
              }}
            />
          }
          onPress={() => void Clipboard.setStringAsync(exitLogText(entries))}
        />
      ) : null}
    </>
  );
}

export function UpdaterLog(): React.ReactElement {
  return (
    <Row
      title="Copy updater log"
      testID="updater-log-copy"
      onPress={() => void Clipboard.setStringAsync(updaterLogText(readUpdaterLog()))}
    />
  );
}
