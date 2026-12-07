// Settings → Providers: the account's provider keys and secrets. Both are shared
// by every host, so the page has no host switch. Claude Code's own settings.json
// is a per-host file and is edited on that host's page (HostsPage).

import type { JSX } from 'react';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PROVIDERS,
  ownSettingsGroups,
  type OwnSettingsGroup,
  providerKeyCheckText,
  voiceLimitFor,
  voiceLimitStatus,
  knownProviderKeys,
  providerKeyInfo,
  type ProviderKeyId,
  type ProviderDescriptor,
  type ProviderSettingDescriptor,
  errorCopy,
} from '@patch/wire';
import { isSubmitChord } from '../../lib/submitChord.js';
import { shortcutLabel } from '../../lib/shortcuts.js';
import { sendToHost } from './hostWrite.js';
import { api, type SharedState } from '../../api/rest.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { hostLabel, sortHosts } from './hostScope.js';
import { patchShared, problemText, writeShared } from './sharedWrite.js';
import { Group, Note, Row, SettingsPage } from './ui.js';
import { ModelEndpoints } from './ModelEndpoints.js';

export function ProvidersPage(): JSX.Element {
  return (
    <SettingsPage
      intro="Sign-in keys for the voice, speech and other outside services Patch uses. Shared by every host."
      title="Connected services"
      testid="settings-providers"
    >
      <section className="set-group">
        <div className="set-group-head">
          <h2 className="set-label">Provider keys</h2>
        </div>
        <ProviderKeys />
      </section>
      <ProviderOwnSettings />
      <ModelEndpoints />
      <Secrets />
    </SettingsPage>
  );
}

/**
 * Each provider's own settings (spec/10 § Provider settings), from the
 * provider registry: a provider with none shows no group, unless it carries a
 * note saying it has none (Codex keeps its sessions until they are deleted). The value shown is
 * the user's choice if there is one, else what a host's own configuration for
 * the provider holds, else the provider's default; Patch writes nothing until
 * the user chooses.
 */
export function ProviderOwnSettings(): JSX.Element {
  const acpAgents = usePreferencesStore((s) => s.preferences.acpAgents);
  return (
    <>
      {ownSettingsGroups(acpAgents).map((g) => (
        <Group key={g.id} label={`${g.label} settings`} testid={`provider-settings-${g.id}`}>
          {g.settings.map((setting) => (
            <ProviderSettingRow key={setting.key} group={g} setting={setting} />
          ))}
          {g.note !== undefined ? (
            <Note testid={`provider-settings-note-${g.id}`}>{g.note}</Note>
          ) : null}
        </Group>
      ))}
    </>
  );
}

/** A dotted path's number in a JSON document, or undefined. */
function numberAt(doc: unknown, key: string): number | undefined {
  let at = doc;
  for (const part of key.split('.')) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return typeof at === 'number' ? at : undefined;
}

function ProviderSettingRow({
  group,
  setting,
}: {
  group: OwnSettingsGroup;
  setting: ProviderSettingDescriptor;
}): JSX.Element {
  const chosen = usePreferencesStore(
    (s) => s.preferences.providerSettings[group.id]?.[setting.key],
  );
  const loaded = usePreferencesStore((s) => s.loaded);
  const hosts = usePresenceStore((s) => s.hosts);
  const reportedByHost = (PROVIDERS as readonly ProviderDescriptor[]).some(
    (p) => p.id === group.id && p.ownSettingsReportedByHost,
  );
  let value: number | null = setting.providerDefault;
  let source = `${group.label}'s own default`;
  let problem: string | null = null;
  if (chosen !== undefined) {
    value = chosen;
    source = 'Chosen here';
  } else if (reportedByHost) {
    // The provider's own configuration file, as the hosts report it.
    for (const h of sortHosts(Object.values(hosts))) {
      const text = h.claudeSettings?.settingsJson ?? '';
      if (text.trim() === '') continue;
      try {
        const own = numberAt(JSON.parse(text), setting.key);
        if (own !== undefined) {
          value = own;
          source = `Set in ${hostLabel(h)}'s own settings.json`;
          break;
        }
      } catch {
        problem = `${hostLabel(h)}'s settings.json is not valid JSON, so its value cannot be shown.`;
      }
    }
  }
  function commit(n: number): void {
    if (!Number.isInteger(n) || n === value) return;
    void patchShared(setting.label.toLowerCase(), {
      providerSettings: {
        ...usePreferencesStore.getState().preferences.providerSettings,
        [group.id]: {
          ...usePreferencesStore.getState().preferences.providerSettings[group.id],
          [setting.key]: n,
        },
      },
    });
  }
  const id = `provider-setting-${group.id}-${setting.key}`;
  const label = `${group.label}: ${setting.label}`;
  return (
    <Row title={setting.label} sub={problem ?? `${source}. ${setting.description}`} testid={id}>
      {setting.kind === 'toggle' ? (
        <input
          type="checkbox"
          className="set-check"
          aria-label={label}
          data-testid={`${id}-input`}
          checked={value === 1}
          disabled={!loaded}
          onChange={(e) => commit(e.target.checked ? 1 : 0)}
        />
      ) : (
        <>
          <input
            type="number"
            min={setting.min}
            max={setting.max}
            className="set-num"
            aria-label={label}
            data-testid={`${id}-input`}
            key={value ?? 'none'}
            defaultValue={value ?? ''}
            placeholder={value === null ? 'No limit' : undefined}
            disabled={!loaded}
            onBlur={(e) => {
              if (e.target.value !== '') commit(Number(e.target.value));
            }}
            onKeyDown={(e) => {
              const raw = (e.target as HTMLInputElement).value;
              if (e.key === 'Enter' && raw !== '') commit(Number(raw));
            }}
          />
          <span className="set-unit">{setting.kind === 'days' ? 'days' : 'MB'}</span>
        </>
      )}
    </Row>
  );
}

/**
 * That host's Claude Code `settings.json`, as the host holds it. Save sends
 * the text to the host, which writes the file or refuses text that is not a
 * JSON object; the editor closes when the host's report shows the file changed,
 * and stays open with the text while it has not.
 */
export function ClaudeSettingsEditor({ host }: { host: HostPresence }): JSX.Element {
  const report = host.claudeSettings;
  const [draft, setDraft] = useState<string | null>(null);
  const [sentOver, setSentOver] = useState<string | null>(null);
  const id = `host-${host.hostId}-claude-settings`;
  const value = report?.settingsJson;

  if (sentOver !== null && value !== sentOver) {
    setSentOver(null);
    setDraft(null);
  }

  function save(): void {
    if (draft === null || value === undefined) return;
    if (sendToHost(host, { type: 'host.claude_settings_set', hostId: host.hostId, text: draft })) {
      setSentOver(value);
    }
  }

  return (
    <Group testid={id}>
      <div className={`set-row${draft === null ? '' : ' stack'}`} data-testid={`${id}-row`}>
        <div className="set-row-head">
          <div className="set-row-text">
            <span className="set-row-title">Claude Code advanced settings</span>
            <span className="set-sub">
              {report === null
                ? 'Not reported yet'
                : value?.trim() === ''
                  ? 'Using defaults'
                  : 'Customised'}
            </span>
          </div>
          {draft === null ? (
            <button
              type="button"
              className="set-btn"
              data-testid={`${id}-edit`}
              disabled={value === undefined}
              onClick={() => setDraft(value ?? '')}
            >
              Edit
            </button>
          ) : null}
        </div>
        {draft !== null ? (
          <>
            <textarea
              className="claude-settings-json"
              aria-label="Claude Code settings.json"
              data-testid={`${id}-json`}
              rows={14}
              placeholder="{}"
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (!isSubmitChord(e)) return;
                e.preventDefault();
                save();
              }}
            />
            <div className="set-actions">
              <button
                type="button"
                className="set-btn ghost"
                data-testid={`${id}-cancel`}
                onClick={() => {
                  setSentOver(null);
                  setDraft(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="set-btn primary"
                data-testid={`${id}-save`}
                disabled={draft === value || sentOver !== null}
                title={shortcutLabel('⌘↵')}
                onClick={save}
              >
                Save
              </button>
            </div>
          </>
        ) : null}
      </div>
    </Group>
  );
}

/**
 * The account's provider keys — Gemini, OpenAI Realtime, Groq (spec/02 §
 * Provider keys) — held once for the account and used everywhere. Add / Replace
 * takes a value in a write-only field; Revoke deletes it. The value is never
 * shown back.
 */
function ProviderKeys(): JSX.Element {
  const connection = usePresenceStore((s) => s.connection);
  const shared = usePreferencesStore((s) => s.shared);
  const [editing, setEditing] = useState<ProviderKeyId | null>(null);
  const [draft, setDraft] = useState('');
  const [editingWorkspace, setEditingWorkspace] = useState(false);
  const [workspaceDraft, setWorkspaceDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const presence = usePresenceStore((s) => s.hosts);
  const limitFor = (id: ProviderKeyId): ReturnType<typeof voiceLimitFor> =>
    voiceLimitFor(
      Object.values(presence).flatMap((h) => (h.host ? [h.host] : [])),
      id,
    );
  if (shared === null) {
    return (
      <div className="set-card">
        <Note testid="providers-keys-loading">Loading…</Note>
      </div>
    );
  }
  const reachable = connection === 'connected';
  const run = async (what: string, call: () => Promise<SharedState>): Promise<boolean> => {
    setBusy(true);
    try {
      return await writeShared(what, call);
    } finally {
      setBusy(false);
    }
  };

  async function save(id: ProviderKeyId): Promise<void> {
    const value = draft.trim();
    if (value === '') return;
    if (await run(`${providerKeyInfo(id).label} key`, () => api.setProviderKey(id, value))) {
      setEditing(null);
      setDraft('');
    }
  }

  async function saveWorkspace(workspaceId: string | null): Promise<void> {
    if (await run('Anthropic workspace', () => api.setAnthropicWorkspace(workspaceId))) {
      setEditingWorkspace(false);
      setWorkspaceDraft('');
    }
  }

  async function revoke(id: ProviderKeyId): Promise<void> {
    const { label } = providerKeyInfo(id);
    const ok = await useUiStore.getState().confirm({
      title: `Revoke ${label} key`,
      message: `Delete the ${label} key? No host can use it afterwards.`,
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    await run(`${label} key`, () => api.revokeProviderKey(id));
  }

  return (
    <div className="set-card" data-testid="providers-keys">
      {knownProviderKeys(shared.secrets.providerKeys).map((k) => {
        const { label } = providerKeyInfo(k.id);
        const row = `provider-key-${k.id}`;
        const workspaces = k.check?.workspaces;
        const workspaceName =
          workspaces?.find((w) => w.id === k.workspaceId)?.name ?? k.workspaceId;
        const status = k.set
          ? `Set${k.last4 ? ` · ends ${k.last4}` : ''}${workspaceName ? ` · workspace ${workspaceName}` : ''}`
          : 'Not set';
        // An organisation-level Anthropic key works only once a workspace is named.
        const workspaceAsked = k.set && (k.check?.needsWorkspace === true || !!k.workspaceId);
        return (
          <div
            key={k.id}
            className={`set-row${editing === k.id || (workspaceAsked && editingWorkspace) ? ' stack' : ''}`}
            data-testid={row}
            data-source={k.set ? 'ui' : 'none'}
          >
            <div className="set-row-head">
              <div className="set-row-text">
                <span className="set-row-title">
                  <span className={`set-dot${k.set ? '' : ' off'}`} aria-hidden />
                  {label}
                </span>
                <span className="set-sub" data-testid={`${row}-status`}>
                  {status}
                </span>
                {limitFor(k.id) !== undefined ? (
                  <span className="set-sub set-sub-error" data-testid={`${row}-limit`}>
                    {voiceLimitStatus(limitFor(k.id)!)}
                  </span>
                ) : null}
                {k.set && k.check ? (
                  <span
                    className={`set-sub${k.check.status === 'ok' ? '' : ' set-sub-error'}`}
                    data-testid={`${row}-check`}
                    data-check={k.check.status}
                  >
                    {providerKeyCheckText(k.check)}
                  </span>
                ) : null}
              </div>
              {editing === k.id || (workspaceAsked && editingWorkspace) ? null : (
                <div className="set-row-ctrl">
                  {workspaceAsked ? (
                    <button
                      type="button"
                      className={`set-btn${k.workspaceId ? '' : ' primary'}`}
                      data-testid={`${row}-workspace-edit`}
                      disabled={!reachable || busy}
                      onClick={() => {
                        setEditingWorkspace(true);
                        setWorkspaceDraft(k.workspaceId ?? '');
                      }}
                    >
                      {k.workspaceId ? 'Change workspace' : 'Set workspace'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`set-btn${k.set ? '' : ' primary'}`}
                    data-testid={`${row}-edit`}
                    disabled={!reachable || busy}
                    onClick={() => {
                      setEditing(k.id);
                      setDraft('');
                    }}
                  >
                    {k.set ? 'Replace' : 'Add'}
                  </button>
                  {k.set ? (
                    <button
                      type="button"
                      className="set-btn danger"
                      data-testid={`${row}-revoke`}
                      disabled={!reachable || busy}
                      onClick={() => void revoke(k.id)}
                    >
                      Revoke
                    </button>
                  ) : null}
                </div>
              )}
            </div>
            {workspaceAsked && editingWorkspace ? (
              <form
                className="set-inline"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = workspaceDraft.trim();
                  if (v !== '') void saveWorkspace(v);
                }}
              >
                {workspaces ? (
                  <select
                    className="set-grow"
                    aria-label="Anthropic workspace"
                    data-testid={`${row}-workspace-select`}
                    value={workspaceDraft}
                    onChange={(e) => setWorkspaceDraft(e.target.value)}
                    autoFocus
                  >
                    {workspaceDraft === '' ? <option value="">Choose a workspace</option> : null}
                    {workspaces.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <>
                    {k.check?.workspacesError ? (
                      <span
                        className="set-sub set-sub-error"
                        data-testid={`${row}-workspaces-error`}
                      >
                        {k.check.workspacesError}
                      </span>
                    ) : null}
                    <input
                      type="text"
                      className="set-grow"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="Anthropic workspace ID"
                      placeholder="wrkspc_…"
                      data-testid={`${row}-workspace-input`}
                      value={workspaceDraft}
                      onChange={(e) => setWorkspaceDraft(e.target.value)}
                      autoFocus
                    />
                  </>
                )}
                <button
                  type="button"
                  className="set-btn ghost"
                  data-testid={`${row}-workspace-cancel`}
                  onClick={() => {
                    setEditingWorkspace(false);
                    setWorkspaceDraft('');
                  }}
                >
                  Cancel
                </button>
                {k.workspaceId ? (
                  <button
                    type="button"
                    className="set-btn danger"
                    data-testid={`${row}-workspace-clear`}
                    disabled={!reachable || busy}
                    onClick={() => void saveWorkspace(null)}
                  >
                    Clear
                  </button>
                ) : null}
                <button
                  type="submit"
                  className="set-btn primary"
                  data-testid={`${row}-workspace-save`}
                  disabled={!reachable || busy || workspaceDraft.trim() === ''}
                >
                  Save
                </button>
              </form>
            ) : null}
            {editing === k.id ? (
              <form
                className="set-inline"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save(k.id);
                }}
              >
                <input
                  type="password"
                  className="set-grow"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`${label} key`}
                  placeholder="Paste key"
                  data-testid={`${row}-input`}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  autoFocus
                />
                <button
                  type="button"
                  className="set-btn ghost"
                  data-testid={`${row}-cancel`}
                  onClick={() => {
                    setEditing(null);
                    setDraft('');
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="set-btn primary"
                  data-testid={`${row}-save`}
                  disabled={!reachable || busy || draft.trim() === ''}
                >
                  Save
                </button>
              </form>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The account's secrets (spec/15 § Settings tab — Secrets): key/value pairs the
 * host injects into chats. Values are masked in the list and shown only in
 * the editor. A write is answered by the host through the server; a refusal
 * or a silent host is said, and the list is re-read from the server rather
 * than patched here.
 */
function Secrets(): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const { data, error } = useQuery({ queryKey: ['secrets'], queryFn: () => api.listSecrets() });
  const [editing, setEditing] = useState<{ key: string; value: string; isNew: boolean } | null>(
    null,
  );
  const setMut = useMutation({
    mutationFn: ({ key, value }: { key: string; value: string }) => api.setSecret(key, value),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ['secrets'] });
    },
    onError: (e) => pushError(errorCopy.failed('save'), { detail: problemText(e) }),
  });
  const deleteMut = useMutation({
    mutationFn: (key: string) => api.deleteSecret(key),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ['secrets'] });
    },
    onError: (e) => pushError(errorCopy.failed('delete'), { detail: problemText(e) }),
  });

  async function remove(key: string): Promise<void> {
    const ok = await useUiStore.getState().confirm({
      title: `Delete ${key}`,
      message: `Delete the secret ${key}? Chats stop receiving it.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) deleteMut.mutate(key);
  }

  const busy = setMut.isPending || deleteMut.isPending;
  const secrets = data?.secrets ?? [];
  const editor = (e: { key: string; value: string; isNew: boolean }): JSX.Element => (
    <form
      // A new secret's key is being typed: keying on it would remount the form
      // on every keystroke and lose the value field under the user.
      key={e.isNew ? 'edit-new' : `edit-${e.key}`}
      className="set-row stack set-form"
      data-testid="secret-editor"
      onSubmit={(ev) => {
        ev.preventDefault();
        const key = e.key.trim();
        if (key === '') return;
        setMut.mutate({ key, value: e.value });
      }}
    >
      {e.isNew ? (
        <label className="set-field">
          <span className="set-row-title">Key</span>
          <input
            className="mono"
            value={e.key}
            data-testid="secret-editor-key"
            placeholder="TODOIST_TOKEN"
            autoFocus
            onChange={(ev) => setEditing({ ...e, key: ev.target.value })}
          />
        </label>
      ) : (
        <span className="set-row-title mono">{e.key}</span>
      )}
      <label className="set-field">
        <span className="set-row-title">Value</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="mono"
          value={e.value}
          data-testid="secret-editor-value"
          autoFocus={!e.isNew}
          onChange={(ev) => setEditing({ ...e, value: ev.target.value })}
        />
      </label>
      <div className="set-actions">
        {e.isNew ? null : (
          <button
            type="button"
            className="set-btn danger"
            data-testid="secret-editor-delete"
            disabled={busy}
            onClick={() => void remove(e.key)}
          >
            Delete
          </button>
        )}
        <span className="set-spacer" />
        <button
          type="button"
          className="set-btn ghost"
          data-testid="secret-editor-cancel"
          onClick={() => setEditing(null)}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="set-btn primary"
          data-testid="secret-editor-save"
          disabled={busy || e.key.trim() === ''}
        >
          {setMut.isPending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );

  return (
    <Group
      label="Secrets"
      testid="settings-secrets"
      after={
        editing?.isNew ? null : (
          <div className="set-add-bar start">
            <button
              type="button"
              className="set-btn"
              data-testid="secret-add"
              onClick={() => setEditing({ key: '', value: '', isNew: true })}
            >
              Add secret
            </button>
          </div>
        )
      }
    >
      {error ? (
        <Note testid="secrets-error">Could not read secrets: {problemText(error)}</Note>
      ) : !data ? (
        <Note>Loading…</Note>
      ) : secrets.length === 0 && !editing ? (
        <Note testid="secrets-empty">No secrets</Note>
      ) : null}
      {secrets.map((s) =>
        editing && !editing.isNew && editing.key === s.key ? (
          editor(editing)
        ) : (
          <Row
            key={s.key}
            title={<span className="mono">{s.key}</span>}
            sub="••••••••"
            testid={`secret-${s.key}`}
          >
            <button
              type="button"
              className="set-btn"
              data-testid={`secret-${s.key}-edit`}
              onClick={() => setEditing({ key: s.key, value: s.value, isNew: false })}
            >
              Edit
            </button>
          </Row>
        ),
      )}
      {editing?.isNew ? editor(editing) : null}
    </Group>
  );
}
