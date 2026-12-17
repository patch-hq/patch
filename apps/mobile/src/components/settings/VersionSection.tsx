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

import React from 'react';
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
import { usePresenceStore, type HostPresence, hostNameOf } from '../../stores/presenceStore';
import { SettingsSection } from '../SettingsSection';
import { sendToHost } from './hostSend';
import { sortedHosts } from './hostText';
import { SettingsPage } from './SettingsPage';
import { ErrorLine, RowValue, SettingsButton, ToggleRow, ValueRow, WithSettings } from './ui';
import { Row } from '../ui/Row';
import { patchShared } from './sharedWrite';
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

function hostStatus(h: HostPresence): string {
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
export function UpdatesPage({ voiceOnly = false }: { voiceOnly?: boolean }): React.ReactElement {
  const { isUpdatePending, isChecking, isDownloading, checkError } = useUpdates();
  const [lastChecked, setLastChecked] = React.useState<string | null>(() => getLastCheckedAt());
  const [checking, setChecking] = React.useState(false);
  const [checkedResult, setCheckedResult] = React.useState<UpdateCheckResult | null>(null);
  const apk = usePublishedApkStore((s) => s.apk);
  const install = useApkInstallStore((s) => s.state);
  const hosts = usePresenceStore((s) => s.hosts);
  const [restartError, setRestartError] = React.useState<string | null>(null);
  const [report, setReport] = React.useState<VersionReport | null>(null);
  const [reportError, setReportError] = React.useState<string | null>(null);

  const sourceProblem = updateSourceProblem();

  const readReport = React.useCallback(() => {
    setReportError(null);
    void api
      .version()
      .then(setReport)
      .catch((e: Error) => setReportError(e.message));
  }, []);
  React.useEffect(() => {
    if (!voiceOnly) readReport();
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
  // the air. (A relayed phone never reads one — publishedApk.ts.)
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
    : sortedHosts(hosts).filter((h) => h.host?.updateAvailable === true);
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
            (h) => void sendToHost(h.hostId, { type: 'host.update', hostId: h.hostId }, 'Update'),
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
  const sections = (
    <>
      <SettingsSection testID="updates-status">
        <Row title={sentence} titleTestID="update-status" right={action} />
        {reportError ? (
          <ErrorLine testID="version-error" message={reportError} onRetry={readReport} />
        ) : null}
      </SettingsSection>

      <SettingsSection testID="version-phone">
        <PhoneRow />
      </SettingsSection>

      {sortedHosts(hosts).length > 0 ? (
        <SettingsSection testID="version-hosts" title="Hosts">
          {sortedHosts(hosts).map((h) => (
            <Row
              key={h.hostId}
              title={hostNameOf(h, h.hostId)}
              subtitle={hostStatus(h)}
              testID={`version-host-${h.hostId}`}
              right={h.host ? <RowValue>{h.host.hostVersion}</RowValue> : null}
            />
          ))}
        </SettingsSection>
      ) : null}

      <WithSettings testID="update-mode">
        {(data) => (
          <SettingsSection testID="updates-mode">
            <ToggleRow
              label="Update automatically"
              testID="auto-update"
              value={data.preferences.autoUpdateHosts}
              onChange={(next) => void patchShared('Auto-update', { autoUpdateHosts: next })}
            />
          </SettingsSection>
        )}
      </WithSettings>

      <SettingsSection testID="updates-last-checked">{lastCheckedRow}</SettingsSection>
      <ExitLogSection />
    </>
  );
  if (voiceOnly) return sections;
  return (
    <SettingsPage title="Updates" testID="settings-version" right={checkButton}>
      {sections}
    </SettingsPage>
  );
}

/** The JS bundle this phone runs, the APK under it, and when it last changed. */
function PhoneRow(): React.ReactElement {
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

/** Settings -> Updates -> Exits: the on-device record of why the app stopped. */
function ExitLogSection(): React.ReactElement {
  const [entries, setEntries] = React.useState(() => readExitLog());
  const [share, setShare] = React.useState(() => telemetryEnabled());
  const shown = [...entries].reverse().slice(0, 10);
  return (
    <SettingsSection testID="exit-log" title="Exits">
      <ToggleRow
        label="Share crash reports"
        subtitle="Off: exits and crashes stay on this phone"
        testID="share-crash-reports"
        value={share}
        onChange={(next) => {
          setTelemetryEnabled(next);
          setShare(next);
        }}
      />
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
              onPress={() => {
                clearExitLog();
                setEntries([]);
              }}
            />
          }
          onPress={() => void Clipboard.setStringAsync(exitLogText(entries))}
        />
      ) : null}
      <Row
        title="Copy updater log"
        testID="updater-log-copy"
        onPress={() => void Clipboard.setStringAsync(updaterLogText(readUpdaterLog()))}
      />
    </SettingsSection>
  );
}
