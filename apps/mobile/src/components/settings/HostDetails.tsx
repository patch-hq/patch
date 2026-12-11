// What an open host shows in Settings → Hosts: what is wrong with it and the
// fix when there is one, its name, whether it keeps its Mac awake, its version,
// the optional components, Files and Terminal when enabled, and removing it.

import React from 'react';
import { Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { hostIssues, type HostIssue } from '@patch/wire';
import { api, ApiError } from '../../api/rest';
import { useExperimental } from '../../stores/settingsStore';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore';
import { archLabel } from '../../lib/hostLabels';
import { filesRoute, formatSize, terminalRoute } from '../../lib/hostFiles';
import { useTheme } from '../../lib/theme';
import { hostName } from './HostSwitcher';
import { sendHostSettings, sendToHost } from './hostSend';
import { Row } from '../ui/Row';
import { Chevron, Field, SettingsButton, ToggleRow } from './ui';

export function HostDetails({ host }: { host: HostPresence }): React.ReactElement | null {
  const report = host.host;
  const voice = useExperimental('experimentalCalls');
  if (!report) return <RemoveHost host={host} />;
  return (
    <>
      {hostIssues(report).map((issue) => (
        <IssueRow key={issue.id} host={host} issue={issue} />
      ))}
      <NameRow key={report.hostName} host={host} name={report.hostName} />
      {report.platform === 'darwin' && report.keepAwakeOnAc !== undefined ? (
        <ToggleRow
          testID={`host-${host.hostId}-keep-awake`}
          label="Keep awake when plugged in"
          subtitle="So your phone can reach it"
          value={report.keepAwakeOnAc}
          disabled={!host.online}
          onChange={(on) => void sendHostSettings(host.hostId, { keepAwakeOnAc: on })}
        />
      ) : null}
      <Row
        testID={`host-${host.hostId}-version`}
        title="Version"
        subtitle={`${report.hostVersion} · ${archLabel(report.platform, report.arch)}`}
      />
      {voice ? <HostComponents host={host} /> : null}
      <HostTools host={host} />
      <RemoveHost host={host} />
    </>
  );
}

function IssueRow({ host, issue }: { host: HostPresence; issue: HostIssue }): React.ReactElement {
  const { fix } = issue;
  const run = (): void => {
    if (fix?.kind === 'update') {
      sendToHost(host.hostId, { type: 'host.update', hostId: host.hostId }, 'Update');
    } else if (fix?.kind === 'install-backend') {
      sendToHost(
        host.hostId,
        {
          type: 'host.backend_install',
          hostId: host.hostId,
          backendId: fix.backendId,
          reinstall: true,
        },
        'Install',
      );
    }
  };
  return (
    <Row
      testID={`host-${host.hostId}-issue-${issue.id}`}
      title={issue.title}
      subtitle={issue.detail}
      right={
        fix ? (
          <SettingsButton
            testID={`host-${host.hostId}-issue-${issue.id}-fix`}
            label="Try again"
            variant="quiet"
            disabled={!host.online}
            onPress={run}
          />
        ) : null
      }
    />
  );
}

function NameRow({ host, name }: { host: HostPresence; name: string }): React.ReactElement {
  const hostId = host.hostId;
  const [draft, setDraft] = React.useState(name);
  const commit = (): void => {
    const next = draft.trim();
    if (next.length === 0) {
      Alert.alert('Rename failed', 'A host name cannot be empty.');
      setDraft(name);
      return;
    }
    if (next === name) return;
    if (!sendToHost(hostId, { type: 'host.rename', hostId, hostName: next }, 'Rename')) {
      setDraft(name);
    }
  };
  return (
    <Row
      title="Name"
      right={
        <>
          <Field
            testID={`host-${hostId}-name-input`}
            accessibilityLabel="Host name"
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={commit}
            editable={host.online}
            style={{ width: 150 }}
          />
          {draft.trim() !== name ? (
            <SettingsButton
              testID={`host-${hostId}-rename-save`}
              label="Save"
              disabled={draft.trim() === '' || !host.online}
              onPress={commit}
            />
          ) : null}
        </>
      }
    />
  );
}

/** The host's optional components (spec/02 § Optional components). */
function HostComponents({ host }: { host: HostPresence }): React.ReactElement | null {
  const report = host.host;
  const hostId = host.hostId;
  if (!report || report.components.length === 0) return null;
  return (
    <>
      {report.components.map((c) => {
        const state =
          c.state === 'downloading'
            ? `downloading ${Math.round((c.progress ?? 0) * 100)}%`
            : c.state === 'failed'
              ? `failed${c.error ? ` — ${c.error}` : ''}`
              : c.state === 'installed'
                ? 'installed'
                : formatSize(c.bytes);
        return (
          <Row
            key={c.id}
            testID={`host-${hostId}-component-${c.id}`}
            title={c.label}
            subtitle={state}
            right={
              c.state === 'installed' ? (
                <SettingsButton
                  testID={`host-${hostId}-component-${c.id}-remove`}
                  label="Remove"
                  variant="danger"
                  onPress={() =>
                    Alert.alert(`Remove ${c.label}?`, `Delete it from ${report.hostName}.`, [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Remove',
                        style: 'destructive',
                        onPress: () =>
                          void sendToHost(
                            hostId,
                            { type: 'host.component_remove', hostId, componentId: c.id },
                            'Remove',
                          ),
                      },
                    ])
                  }
                />
              ) : c.state === 'downloading' ? null : (
                <SettingsButton
                  testID={`host-${hostId}-component-${c.id}-install`}
                  label={c.state === 'failed' ? 'Retry' : 'Install'}
                  variant="quiet"
                  onPress={() =>
                    void sendToHost(
                      hostId,
                      { type: 'host.component_install', hostId, componentId: c.id },
                      'Install',
                    )
                  }
                />
              )
            }
          />
        );
      })}
    </>
  );
}

/**
 * Files and Terminal for this host (spec/15 § Host files and terminal).
 * Unpressable while the host or the link is down: a screen that opened only
 * to fail would be a worse answer than a dimmed row.
 */
function HostTools({ host }: { host: HostPresence }): React.ReactElement | null {
  const router = useRouter();
  const colors = useTheme();
  const filesOn = useExperimental('experimentalFiles');
  const terminalOn = useExperimental('experimentalTerminal');
  const conn = usePresenceStore((s) => s.connection);
  const reachable = conn === 'connected' && host.online;
  const tool = (key: 'files' | 'terminal', label: string, go: () => void): React.ReactElement => (
    <Row
      testID={`host-${host.hostId}-${key}`}
      accessibilityLabel={label}
      title={label}
      titleColor={reachable ? colors.ink : colors.inkFaint}
      onPress={reachable ? go : undefined}
      right={<Chevron />}
    />
  );
  return (
    <>
      {filesOn ? tool('files', 'Files', () => router.push(filesRoute(host.hostId))) : null}
      {terminalOn
        ? tool('terminal', 'Terminal', () => router.push(terminalRoute(host.hostId)))
        : null}
    </>
  );
}

/**
 * Remove this host from the account (`DELETE /api/hosts/:hostId`). Its
 * credential is revoked, so it cannot reconnect without being paired again —
 * asked first. The Manager never moves by itself (spec/06 § Changing home): its
 * home is removed only after the user has chosen another one.
 */
function RemoveHost({ host }: { host: HostPresence }): React.ReactElement {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const name = hostName(host);
  const remove = async (): Promise<void> => {
    setBusy(true);
    try {
      await api.removeHost(host.hostId);
      usePresenceStore.getState().removeHost(host.hostId);
    } catch (e) {
      const message =
        e instanceof ApiError && e.status === 404
          ? `${name} is not on this account any more.`
          : (e as Error).message;
      Alert.alert('Remove failed', message);
      setBusy(false);
    }
  };
  const ask = async (): Promise<void> => {
    const others = Object.keys(usePresenceStore.getState().hosts).filter(
      (id) => id !== host.hostId,
    );
    if (others.length > 0) {
      let home: string | null;
      try {
        home = (await api.managerHome()).hostId;
      } catch (e) {
        Alert.alert('Remove failed', (e as Error).message);
        return;
      }
      if (home === host.hostId) {
        Alert.alert(
          `${name} is the Manager's home`,
          `Choose a new home for the Manager before removing ${name}.`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Choose new home',
              onPress: () =>
                router.push({ pathname: '/settings/[page]', params: { page: 'manager' } }),
            },
          ],
        );
        return;
      }
    }
    Alert.alert(
      `Remove ${name}?`,
      `${name} is signed out and has to be paired again to come back.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: () => void remove() },
      ],
    );
  };
  return (
    <Row
      title="Remove this host"
      right={
        <SettingsButton
          testID={`host-${host.hostId}-remove`}
          label={busy ? 'Removing…' : 'Remove'}
          variant="danger"
          disabled={busy}
          onPress={() => void ask()}
        />
      }
    />
  );
}
