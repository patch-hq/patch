// What an open host shows in Settings → Hosts: what is wrong with it and the
// fix when there is one, its name, whether it keeps its Mac awake, its version
// and removing it.

import { errorCopy, hostIssues, type HostIssue } from '@patch/wire';
import type { JSX } from 'react';
import { useState } from 'react';
import { api, ApiError } from '../../api/rest.js';
import { Toggle } from '../../components/Toggle.js';
import { isSubmitChord } from '../../lib/submitChord.js';
import { shortcutTitle } from '../../lib/shortcuts.js';
import { useExperimental } from '../../stores/preferencesStore.js';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { HostComponents } from './HostComponents.js';
import { archLabel, looksLikeSerial } from './hostLabels.js';
import { hostLabel } from './hostScope.js';
import { sendHostSettings, sendToHost, useHostUpdate } from './hostWrite.js';
import { serverSays } from './ManagerHomeGroup.js';
import { Note, Row, useSettingsNav } from './ui.js';

export function HostDetails({ host }: { host: HostPresence }): JSX.Element {
  const report = host.host;
  const voice = useExperimental('experimentalCalls');
  return (
    <div className="hs-body" data-testid={`host-detail-${host.hostId}`}>
      {report ? (
        <>
          {hostIssues(report).map((issue) => (
            <IssueRow key={issue.id} host={host} issue={issue} />
          ))}
          {/* Keyed on the reported name: a host renamed from another surface while open re-seeds the field. */}
          <NameRow key={report.hostName} host={host} />
          {report.platform === 'darwin' && report.keepAwakeOnAc !== undefined ? (
            <Row title="Keep awake when plugged in" sub="So your phone can reach it">
              <Toggle
                testid={`host-${host.hostId}-keep-awake`}
                ariaLabel="Keep awake when plugged in"
                checked={report.keepAwakeOnAc}
                disabled={!host.online}
                onChange={(v) => void sendHostSettings(host, { keepAwakeOnAc: v })}
              />
            </Row>
          ) : null}
          <VersionRow host={host} />
          {voice ? <HostComponents host={host} /> : null}
        </>
      ) : (
        <Note testid={`host-${host.hostId}-unreported`}>{hostLabel(host)} hasn’t reported yet</Note>
      )}
      <RemoveHost host={host} />
    </div>
  );
}

function IssueRow({ host, issue }: { host: HostPresence; issue: HostIssue }): JSX.Element {
  const { updating, apply: applyUpdate } = useHostUpdate(host);
  const { fix } = issue;
  const run = (): void => {
    if (fix?.kind === 'update') applyUpdate();
    else if (fix?.kind === 'install-backend') {
      sendToHost(host, {
        type: 'host.backend_install',
        hostId: host.hostId,
        backendId: fix.backendId,
        reinstall: true,
      });
    }
  };
  return (
    <Row testid={`host-${host.hostId}-issue-${issue.id}`} title={issue.title} sub={issue.detail}>
      {fix ? (
        <button
          type="button"
          className="set-btn"
          disabled={updating || !host.online}
          data-testid={`host-${host.hostId}-issue-${issue.id}-fix`}
          onClick={run}
        >
          {updating ? 'Updating…' : 'Try again'}
        </button>
      ) : null}
    </Row>
  );
}

function NameRow({ host }: { host: HostPresence }): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const current = host.host?.hostName ?? '';
  const [draft, setDraft] = useState(current);

  function commit(): void {
    const next = draft.trim();
    if (next.length === 0) {
      // spec/02: a host must always have a name; an empty rename is refused
      // rather than leaving a nameless row.
      pushError(errorCopy.title('nameNeeded'));
      return;
    }
    if (next === current) return;
    sendToHost(host, { type: 'host.rename', hostId: host.hostId, hostName: next });
  }

  return (
    <Row
      title="Name"
      sub={
        looksLikeSerial(current) ? (
          <span data-testid={`host-${host.hostId}-name-prompt`}>
            This looks like a serial number. Give it a name you will recognise.
          </span>
        ) : undefined
      }
    >
      <input
        type="text"
        className="hs-name"
        aria-label="Host name"
        data-testid={`host-${host.hostId}-name-input`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        disabled={!host.online}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setDraft(current);
            return;
          }
          // spec/14 § Keyboard shortcuts — `⌘↵` commits the field, and a
          // single-line field takes a bare `↵` too.
          if (e.key !== 'Enter' && !isSubmitChord(e)) return;
          e.preventDefault();
          commit();
        }}
        title={shortcutTitle('Save', '↵')}
      />
    </Row>
  );
}

function VersionRow({ host }: { host: HostPresence }): JSX.Element | null {
  const { updating, apply } = useHostUpdate(host);
  const report = host.host;
  if (!report) return null;
  const version = host.online ? report.hostVersion : `${report.hostVersion} (last reported)`;
  const aside = (id: string, text: string): JSX.Element => (
    <>
      {' · '}
      <span data-testid={`host-${host.hostId}-${id}`}>{text}</span>
    </>
  );
  return (
    <Row
      title="Version"
      sub={
        <>
          <span data-testid={`host-${host.hostId}-version`}>
            {version} · {archLabel(report.platform, report.arch)}
          </span>
          {report.updateAvailable ? aside('update-available', 'Update available') : null}
          {report.updatePending ? aside('update-pending', 'Update pending') : null}
          {report.updateWaitingForCalls
            ? aside('update-waiting', 'Update waits for the call to end')
            : null}
          {report.updateRefused ? aside('update-refused', report.updateRefused) : null}
        </>
      }
    >
      {report.updateAvailable ? (
        <button
          type="button"
          className="set-btn"
          disabled={updating || !host.online}
          data-testid={`host-${host.hostId}-update`}
          onClick={apply}
        >
          {updating ? 'Updating…' : 'Update'}
        </button>
      ) : null}
    </Row>
  );
}

function RemoveHost({ host }: { host: HostPresence }): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const showSettingsPage = useSettingsNav();
  const name = hostLabel(host);

  async function remove(): Promise<void> {
    // The Manager never moves by itself (spec/06 § Changing home): its home is
    // removed only after the user has chosen another one.
    const others = Object.keys(usePresenceStore.getState().hosts).filter(
      (id) => id !== host.hostId,
    );
    if (others.length > 0) {
      let home: string | null;
      try {
        home = (await api.managerHome()).hostId;
      } catch (e) {
        pushError(errorCopy.failed('remove'), { detail: serverSays(e) });
        return;
      }
      if (home === host.hostId) {
        const choose = await useUiStore.getState().confirm({
          title: `${name} is the Manager's home`,
          message: `Choose a new home for the Manager before removing ${name}.`,
          confirmLabel: 'Choose new home',
        });
        if (choose) showSettingsPage('manager');
        return;
      }
    }
    const ok = await useUiStore.getState().confirm({
      title: `Remove ${name}`,
      message: `Remove ${name} from this account? Its chats stop, and it has to be added again to come back.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.removeHost(host.hostId);
      // The server also tells every surface (`host.removed`); dropping it here
      // too means this one does not wait on that frame to stop showing it.
      usePresenceStore.getState().removeHost(host.hostId);
    } catch (e) {
      const unknown = e instanceof ApiError && e.status === 404;
      pushError(unknown ? errorCopy.title('hostNotFound') : errorCopy.failed('remove'), {
        detail: unknown ? host.hostId : serverSays(e),
      });
    }
  }

  return (
    <div className="hs-actions">
      <button
        type="button"
        className="set-btn ghost danger"
        data-testid={`host-${host.hostId}-remove`}
        onClick={() => void remove()}
      >
        Remove
      </button>
    </div>
  );
}
