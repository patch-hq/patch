// Settings → Hosts (spec/02 § Host identity, spec/11 § Host installation).
//
// Every host registered to the account, with its presence, and — for the
// one selected — its name, what it runs, replacing it and removing it.
//
// State comes from the live host reports. A host that has not reported yet
// is shown as awaiting its first report rather than being given a fabricated
// name or an assumed platform: unknown must never render as known.

import type { JSX } from 'react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SharedState } from '../../api/rest.js';
import {
  acpBackendStatus,
  backendStatus,
  isAcpBackendRow,
  providerDescriptor,
  providerForBackendId,
} from '@patch/wire';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { PairingCode } from '../../components/PairingCode.js';
import { isSubmitChord } from '../../lib/submitChord.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { shortcutTitle } from '../../lib/shortcuts.js';
import { hostLabel, sortHosts, useSettingsHost } from './hostScope.js';
import { agoLabel, sendToHost, useHostUpdate } from './hostWrite.js';
import { writeShared } from './sharedWrite.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { Group, Note, OnlineDot, Row, SettingsPage } from './ui.js';
import { ClaudeSettingsEditor } from './ProvidersPage.js';
import { PROVIDERS, type SharedRow } from './providers.js';
import { KeepRunningGroup } from './KeepRunningGroup.js';
import { ReplaceHostGroup } from './ReplaceHostGroup.js';
import { serverSays } from './ManagerHomeGroup.js';
import { failed } from '../../lib/errorCopy.js';

/**
 * The server's refusal, said in words. It answers a machine-readable `error`
 * plus a human `message`; the client's ApiError carries only the code, so the
 * panel was rendering `no_build_for_os` at a person — a string that names the
 * problem to a program and nothing to anyone else.
 */
function installCommandProblem(err: unknown): string {
  const code = err instanceof Error ? err.message : String(err);
  if (code === 'nothing_published') {
    return 'No host build has been published yet, so there is no install command to give.';
  }
  if (code === 'no_build_for_os') {
    return 'No host build has been published for that operating system yet.';
  }
  if (code === 'no_public_url') {
    return 'This server has no public address configured, so it cannot say where a new host should download from.';
  }
  return code;
}

/** This backend's accounts in the shared settings; null until they have loaded. */
function sharedRows(
  shared: Pick<SharedState, 'secrets'> | null,
  backendId: string,
): SharedRow[] | null {
  if (shared === null) return null;
  return PROVIDERS.find((p) => p.id === backendId)?.rows(shared.secrets) ?? [];
}

const PLATFORM_LABEL: Record<string, string> = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
};

const ARCH_LABEL: Record<string, Record<string, string>> = {
  darwin: { arm64: 'Apple Silicon', x64: 'Intel' },
};

/** `darwin arm64` as a person says it: `macOS · Apple Silicon`. */
export function machineLabel(platform: string, arch: string): string {
  const os = PLATFORM_LABEL[platform] ?? platform;
  return `${os} · ${ARCH_LABEL[platform]?.[arch] ?? arch}`;
}

export function HostsPage(): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const rows = sortHosts(Object.values(hosts));
  // Selecting a host here is the same choice the per-host pages' switcher
  // makes, so opening Agent next shows the host just looked at.
  const { hostId: selected, select } = useSettingsHost();
  const [adding, setAdding] = useState(false);
  const host = selected === null ? null : (hosts[selected] ?? null);

  return (
    <SettingsPage
      intro="The computers that run your chats."
      title="Hosts"
      testid="settings-hosts"
      actions={
        <button
          type="button"
          className="set-btn primary"
          data-testid="add-host"
          disabled={adding}
          onClick={() => setAdding(true)}
        >
          Add a host
        </button>
      }
    >
      {adding ? <AddHost onClose={() => setAdding(false)} /> : null}
      <ThisMac />
      <KeepRunningGroup />
      <Group testid="hosts-list">
        {rows.length === 0 ? (
          <Note testid="hosts-empty">
            No hosts yet. A host is a machine that runs chats; use Add a host to connect one.
          </Note>
        ) : (
          rows.map((h) => (
            <HostListRow
              key={h.hostId}
              host={h}
              selected={h.hostId === selected}
              onSelect={() => select(h.hostId)}
            />
          ))
        )}
      </Group>
      {/* Keyed on the reported name too: the name field is seeded from the
          report, so a host that reports — or is renamed from another surface —
          while open must re-seed it, rather than keep showing a stale name or
          an empty one to be refused on blur. */}
      {host ? <HostDetail key={`${host.hostId}:${host.host?.hostName ?? ''}`} host={host} /> : null}
    </SettingsPage>
  );
}

function disconnectLabel(d: NonNullable<HostPresence['host']>['lastDisconnect'] & object): string {
  if (d.cause === 'sleep') return `Host slept for ${d.sleptSeconds ?? 0}s`;
  if (d.cause === 'server-restart') return 'Server restarted';
  return `Unexplained (close ${d.code})`;
}

function HostListRow({
  host,
  selected,
  onSelect,
}: {
  host: HostPresence;
  selected: boolean;
  onSelect: () => void;
}): JSX.Element {
  const report = host.host;
  const seen = host.online ? 'online' : `seen ${agoLabel(host.lastSeenAt)}`;
  const { updating, apply: applyUpdate } = useHostUpdate(host);
  return (
    <Row
      testid={`host-${host.hostId}`}
      className={selected ? 'selected' : undefined}
      onClick={onSelect}
      title={
        <>
          <OnlineDot online={host.online} />{' '}
          {report ? (
            <span data-testid={`host-${host.hostId}-label`}>{report.hostName}</span>
          ) : (
            <span className="mono" data-testid={`host-${host.hostId}-id`}>
              {host.hostId}
            </span>
          )}
        </>
      }
      sub={
        <span data-testid={`host-${host.hostId}-status`}>
          {report
            ? `${PLATFORM_LABEL[report.platform] ?? report.platform} · ${seen}`
            : 'awaiting first report'}
        </span>
      }
    >
      {report?.updateAvailable ? (
        <button
          type="button"
          className="set-btn"
          disabled={updating || !host.online}
          onClick={applyUpdate}
          data-testid={`host-${host.hostId}-update`}
        >
          {updating ? 'Updating…' : 'Update'}
        </button>
      ) : report?.updatePending ? (
        <span data-testid={`host-${host.hostId}-update-pending`}>Update pending</span>
      ) : null}
      {report?.updateWaitingForCalls ? (
        <span data-testid={`host-${host.hostId}-update-waiting`}>
          Update waits for the call to end
        </span>
      ) : null}
      {report?.updateRefused ? (
        <span data-testid={`host-${host.hostId}-update-refused`}>{report.updateRefused}</span>
      ) : null}
      <span className="set-chev" aria-hidden="true">
        ›
      </span>
    </Row>
  );
}

function HostDetail({ host }: { host: HostPresence }): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const navigate = useNavigate();
  const report = host.host;
  const [draft, setDraft] = useState(report?.hostName ?? '');
  const shared = usePreferencesStore((s) => s.shared);
  const [openDetails, setOpenDetails] = useState<string | null>(null);
  const name = hostLabel(host);
  const { updating, apply: applyUpdate } = useHostUpdate(host);

  function commitRename(): void {
    const next = draft.trim();
    if (next.length === 0) {
      // spec/02: a host must always have a name; an empty rename is refused
      // rather than leaving a nameless row.
      pushError('a host name cannot be empty');
      return;
    }
    if (next === report?.hostName) return;
    sendToHost(host, { type: 'host.rename', hostId: host.hostId, hostName: next });
  }

  /**
   * Set a backend's credential ON THAT HOST. A pasted token wins; leaving it
   * blank re-adopts whatever that host's own agent CLI already holds — which
   * is the fix when a token expired and was renewed on the box itself.
   */
  async function connectBackend(backendId: string, backendLabel: string): Promise<void> {
    if (!host.online) {
      pushError(`${name} is offline. Sign in once it reconnects.`);
      return;
    }
    if (providerDescriptor(providerForBackendId(backendId)).hostSignIn === 'accountFlow') {
      // The provider's own sign-in is an account flow; it lives with the accounts.
      useUiStore.getState().setCodexSignInHost(host.hostId);
      navigate('/settings/usage');
      return;
    }
    // A Claude account is shared by every host (spec/01 § Settings): a pasted
    // token is added for all of them, and a blank one adopts the login already
    // on this host.
    const entered = await useUiStore.getState().prompt({
      title: `Sign in to ${backendLabel}`,
      message: `Paste a token from \`claude setup-token\`, or leave blank to use the login already on ${name}. Either way it is added for every host:`,
      placeholder: 'sk-ant-oat01-…',
      confirmLabel: 'Sign in',
    });
    if (entered === null) return;
    const token = entered.trim();
    await writeShared('sign in', () =>
      token
        ? api.addAccount('claude-code', { token })
        : api.adoptAccount('claude-code', host.hostId),
    );
  }

  async function removeHost(): Promise<void> {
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
        pushError(failed('remove'), undefined, serverSays(e));
        return;
      }
      if (home === host.hostId) {
        const choose = await useUiStore.getState().confirm({
          title: `${name} is the Manager's home`,
          message: `Choose a new home for the Manager before removing ${name}.`,
          confirmLabel: 'Choose new home',
        });
        if (choose) navigate('/settings/manager');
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
      pushError(
        unknown
          ? `remove failed: the server has no host ${host.hostId}`
          : `remove failed: ${serverSays(e)}`,
      );
    }
  }

  return (
    <div data-testid={`host-detail-${host.hostId}`}>
      <Group>
        {report ? (
          <>
            <Row
              title="Name"
              sub={
                looksLikeSerial(report.hostName) ? (
                  <span data-testid={`host-${host.hostId}-name-prompt`}>
                    This looks like a serial number. Give it a name you will recognise.
                  </span>
                ) : undefined
              }
            >
              <input
                type="text"
                className="set-word set-host-name"
                aria-label="Host name"
                data-testid={`host-${host.hostId}-name-input`}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                disabled={!host.online}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setDraft(report.hostName);
                    return;
                  }
                  // spec/14 § Keyboard shortcuts — `⌘↵` commits the field, and a
                  // single-line field takes a bare `↵` too.
                  if (e.key !== 'Enter' && !isSubmitChord(e)) return;
                  e.preventDefault();
                  commitRename();
                }}
                title={shortcutTitle('Save', '↵')}
              />
            </Row>
            <Row
              title="Host"
              sub={
                <>
                  <span data-testid={`host-${host.hostId}-platform`}>
                    {machineLabel(report.platform, report.arch)}
                  </span>
                  {' · '}
                  <span data-testid={`host-${host.hostId}-version`}>
                    {host.online ? report.hostVersion : `${report.hostVersion} (last reported)`}
                  </span>
                  {report.updateAvailable ? ' · Update available' : ''}
                </>
              }
            >
              {report.updateAvailable ? (
                <button
                  type="button"
                  className="set-btn"
                  disabled={updating || !host.online}
                  onClick={applyUpdate}
                  data-testid={`host-${host.hostId}-detail-update`}
                >
                  {updating ? 'Updating…' : 'Update'}
                </button>
              ) : null}
            </Row>
            {report.lastDisconnect ? (
              <Row
                title="Last disconnect"
                sub={
                  <span data-testid={`host-${host.hostId}-last-disconnect`}>
                    {disconnectLabel(report.lastDisconnect)} · {agoLabel(report.lastDisconnect.at)}
                  </span>
                }
              />
            ) : null}
            <SettingsVersionRow host={host} />
            {report.permissionOverrides > 0 ? (
              <Row
                title="Permission mode"
                sub={
                  <span data-testid={`host-${host.hostId}-permission-overrides`}>
                    {report.permissionOverrides} chats on their own mode
                  </span>
                }
              />
            ) : null}
          </>
        ) : (
          <Note testid={`host-${host.hostId}-unreported`}>{name} hasn’t reported yet</Note>
        )}
      </Group>

      {report && report.backends.length > 0 ? (
        <Group testid={`host-${host.hostId}-backends`}>
          {report.backends.map((b) => {
            const raw = isAcpBackendRow(b.id)
              ? acpBackendStatus(b)
              : backendStatus(b, sharedRows(shared, b.id));
            const noLogin =
              raw.needsSignIn && b.error !== undefined && /credential|claudeAiOauth/i.test(b.error);
            const status = noLogin
              ? {
                  text: `${b.label} isn’t signed in on this computer`,
                  needsSignIn: true,
                  details: undefined,
                }
              : raw;
            return (
              <Row
                key={b.id}
                testid={`host-${host.hostId}-backend-${b.id}`}
                title={b.label}
                sub={
                  <>
                    {[noLogin ? null : b.version, status.text].filter(Boolean).join(' · ')}
                    {status.details !== undefined ? (
                      <>
                        {' · '}
                        <button
                          type="button"
                          className="set-link"
                          data-testid={`host-${host.hostId}-backend-${b.id}-details-toggle`}
                          onClick={() => setOpenDetails(openDetails === b.id ? null : b.id)}
                        >
                          Details
                        </button>
                        {openDetails === b.id ? (
                          <span
                            className="set-sub"
                            data-testid={`host-${host.hostId}-backend-${b.id}-details`}
                          >
                            {status.details}
                          </span>
                        ) : null}
                      </>
                    ) : null}
                  </>
                }
              >
                {/* Signing in is an account fact shared by every host, so the button
                    follows the shared accounts, not this machine's own credential. */}
                {status.needsSignIn ? (
                  <button
                    type="button"
                    className="set-btn"
                    disabled={!host.online}
                    data-testid={`host-${host.hostId}-backend-${b.id}-connect`}
                    onClick={() => void connectBackend(b.id, b.label)}
                  >
                    Sign in
                  </button>
                ) : null}
              </Row>
            );
          })}
        </Group>
      ) : null}

      {report && report.components.length > 0 ? (
        <Group label="Optional" testid={`host-${host.hostId}-components`}>
          <details className="set-optional">
            <summary className="set-row set-optional-summary">
              <span className="set-row-title">Voice (experimental)</span>
              <span className="set-sub">Speech output and input</span>
            </summary>
            {report.components.map((c) => (
              <Row
                key={c.id}
                testid={`host-${host.hostId}-component-${c.id}`}
                title={COMPONENT_NAME[c.id] ?? c.label}
                sub={[
                  c.state === 'downloading' && c.progress !== undefined
                    ? `Downloading ${Math.round(c.progress * 100)}%`
                    : componentStateLabel(c.state),
                  c.state === 'not-installed' ? sizeLabel(c.bytes) : null,
                  c.error ?? null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              >
                {c.state === 'not-installed' || c.state === 'failed' ? (
                  <button
                    type="button"
                    className="set-btn"
                    data-testid={`host-${host.hostId}-component-${c.id}-install`}
                    onClick={() =>
                      sendToHost(host, {
                        type: 'host.component_install',
                        hostId: host.hostId,
                        componentId: c.id,
                      })
                    }
                  >
                    Install
                  </button>
                ) : c.state === 'installed' ? (
                  <button
                    type="button"
                    className="set-btn ghost"
                    data-testid={`host-${host.hostId}-component-${c.id}-remove`}
                    onClick={() =>
                      sendToHost(host, {
                        type: 'host.component_remove',
                        hostId: host.hostId,
                        componentId: c.id,
                      })
                    }
                  >
                    Remove
                  </button>
                ) : null}
              </Row>
            ))}
          </details>
        </Group>
      ) : null}

      {report ? <ClaudeSettingsEditor host={host} /> : null}

      <ReplaceHostGroup host={host} />

      <Group>
        <Row title="Remove this host">
          <button
            type="button"
            className="set-btn danger"
            data-testid={`host-${host.hostId}-remove`}
            onClick={() => void removeHost()}
          >
            Remove
          </button>
        </Row>
      </Group>
    </div>
  );
}

/** A component's state in words a person reads, not the wire value. */
function componentStateLabel(state: string): string {
  const spaced = state.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const COMPONENT_NAME: Record<string, string> = {
  kokoro: 'Read aloud',
  whisper: 'Voice typing',
};

/** `1_500_000_000` as `1.5 GB`; under a gigabyte, whole megabytes. */
function sizeLabel(bytes: number): string {
  return bytes >= 1_000_000_000
    ? `${(bytes / 1_000_000_000).toFixed(1).replace(/\.0$/, '')} GB`
    : `${Math.round(bytes / 1_000_000)} MB`;
}

/** A machine serial (`WC-M-K0X7P0RV6C`) rather than a name someone chose. */
export function looksLikeSerial(name: string): boolean {
  return /^(?=.*\d)(?=.*[A-Z])[A-Z0-9][A-Z0-9-]{7,}$/.test(name);
}

/**
 * Which version of the shared settings this host runs (spec/01 § Settings):
 * behind, or refusing part of it, is said by name rather than hidden.
 */
function SettingsVersionRow({ host }: { host: HostPresence }): JSX.Element | null {
  const shared = usePreferencesStore((s) => s.shared);
  if (shared === null) return null;
  const state = shared.hosts.find((h) => h.hostId === host.hostId);
  const text = state?.error
    ? `Could not apply: ${state.error}`
    : state?.appliedVersion === undefined
      ? host.online
        ? 'Not applied yet'
        : 'Gets them when it reconnects'
      : state.appliedVersion === shared.version
        ? 'Has your latest settings'
        : host.online
          ? 'Getting your latest settings'
          : 'Gets the latest when it reconnects';
  return (
    <Row
      title="Settings on this host"
      testid={`host-${host.hostId}-settings-version`}
      sub={<span data-testid={`host-${host.hostId}-settings-state`}>{text}</span>}
    />
  );
}

/** Which operating systems the server has actually published a build for. */
/**
 * The desktop app offering to make its own Mac a host (spec/02 § Desktop app
 * and the local host). Shown only in the desktop shell, and only while this
 * Mac has no host; once it has one it is a row in the list like any other.
 */
function ThisMac(): JSX.Element | null {
  const bridge = getDesktopBridge()?.localHost;
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['local-host-status'],
    queryFn: () => (bridge as NonNullable<typeof bridge>).status(),
    enabled: bridge !== undefined,
  });
  const [installing, setInstalling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The name step: null until Install is pressed, then the editable name.
  const [name, setName] = useState<string | null>(null);
  // A host that is connected right now is this Mac running chats, however it was
  // started; offering to install one would contradict the list below.
  const running = usePresenceStore((s) =>
    status.data?.hostId ? (s.hosts[status.data.hostId]?.online ?? false) : false,
  );
  if (!bridge || !status.data || status.data.installed || running) return null;

  async function askName(): Promise<void> {
    setFailure(null);
    try {
      setName(await (bridge as NonNullable<typeof bridge>).defaultName());
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    }
  }

  async function install(): Promise<void> {
    setInstalling(true);
    setFailure(null);
    try {
      const { nonce } = await api.hostPairStart();
      const result = await (bridge as NonNullable<typeof bridge>).install(nonce, name ?? undefined);
      if (!result.ok) setFailure(result.output.trim() || `the installer exited ${result.exitCode}`);
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
      await qc.invalidateQueries({ queryKey: ['local-host-status'] });
    }
  }

  return (
    <Group label="This Mac" testid="this-mac">
      <div className="set-row">
        <div className="set-row-head">
          <div className="set-row-text">
            <span className="set-row-title">Host</span>
            <span className="set-sub">
              Not installed. Install runs chats on this Mac and keeps them going when Patch is
              closed.
            </span>
          </div>
          {name === null ? (
            <button
              type="button"
              className="set-btn primary"
              data-testid="this-mac-install"
              onClick={() => void askName()}
            >
              Install
            </button>
          ) : null}
        </div>
      </div>
      {name !== null ? (
        <div className="set-row">
          <div className="set-row-head">
            <input
              type="text"
              className="set-word set-host-name"
              aria-label="Machine name"
              data-testid="this-mac-name"
              value={name}
              disabled={installing}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              type="button"
              className="set-btn primary"
              data-testid="this-mac-confirm"
              disabled={installing || !name.trim()}
              onClick={() => void install()}
            >
              {installing ? 'Installing…' : 'Install'}
            </button>
          </div>
        </div>
      ) : null}
      {failure ? (
        <pre className="set-pre" data-testid="this-mac-error">
          {failure.split('\n').slice(-12).join('\n')}
        </pre>
      ) : null}
    </Group>
  );
}

function osOptionsFrom(targets: string[]): { value: 'macos' | 'linux'; label: string }[] {
  const out: { value: 'macos' | 'linux'; label: string }[] = [];
  if (targets.some((t) => t.startsWith('darwin-'))) out.push({ value: 'macos', label: 'macOS' });
  if (targets.some((t) => t.startsWith('linux-'))) out.push({ value: 'linux', label: 'Linux' });
  return out;
}

/**
 * Adding a host. The registration code and the install command BOTH come
 * from the server — this screen mints nothing, and never composes the command
 * itself (spec/11 § Host installation).
 */
function AddHost({ onClose }: { onClose: () => void }): JSX.Element {
  // What is actually published. Offering an operating system with no build only
  // produces a refusal after the fact — the picker should not offer it at all.
  const manifest = useQuery({
    queryKey: ['host-manifest'],
    queryFn: () => api.hostManifest(),
    retry: false,
  });
  // A manifest with no `artifacts` is a half-written or unreadable publish, not
  // a manifest with zero builds — both mean "nothing installable", and neither
  // should throw while rendering.
  const published = Array.isArray(manifest.data?.artifacts) ? manifest.data.artifacts : [];
  const options = manifest.data ? osOptionsFrom(published.map((a) => a.target)) : [];
  // Any published OS will do: the command is identical for all of them.
  const chosen = options[0]?.value ?? null;

  const install = useQuery({
    queryKey: ['daemon-install-command', chosen],
    queryFn: () => api.hostInstallCommand(chosen as 'macos' | 'linux'),
    enabled: chosen !== null,
    retry: false,
  });

  // Nothing published: there is no command to run and no code worth showing, so
  // say the one true thing and stop. Rendering a pairing code here invited
  // someone to start a flow whose first step does not exist.
  const nothingPublished =
    manifest.isError || (manifest.data !== undefined && options.length === 0);

  return (
    <Group label="Add a host" testid="add-host-panel">
      {manifest.isPending ? <Note>…</Note> : null}
      {nothingPublished ? (
        <Note testid="add-host-error">
          No host build has been published yet. Publish one with <code>pnpm build:host</code>.
        </Note>
      ) : null}
      {!nothingPublished && options.length > 0 ? (
        <>
          {/* No operating-system picker. The install script detects the
              platform itself, so every OS produced the SAME command. What the
              OS actually decides is whether a build EXISTS, stated here. */}
          <div className="set-row stack">
            <span className="set-row-title">Run on the new host</span>
            {install.data ? (
              <pre className="set-pre" data-testid="add-host-command">
                {install.data.command}
              </pre>
            ) : install.isError ? (
              <span className="set-sub" data-testid="add-host-error">
                {installCommandProblem(install.error)}
              </span>
            ) : (
              <span className="set-sub">…</span>
            )}
            <span className="set-sub" data-testid="add-host-platforms">
              Builds: {options.map((o) => o.label).join(', ')}
            </span>
          </div>
          <div className="set-row stack">
            <span className="set-row-title">Pairing code</span>
            <PairingCode />
          </div>
        </>
      ) : null}
      <div className="set-row set-form-actions">
        <button
          type="button"
          className="set-btn ghost"
          data-testid="add-host-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </Group>
  );
}
