// Settings → Connected services: the account's provider keys and secrets. Both are shared
// by every host, so the page has no host switch.

import type { JSX } from 'react';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  providerKeyCheckText,
  voiceLimitFor,
  voiceLimitStatus,
  knownProviderKeys,
  providerKeyInfo,
  type ProviderKeyId,
  errorCopy,
} from '@patch/wire';
import { api, type SharedState } from '../../api/rest.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { problemText, writeShared } from './sharedWrite.js';
import { Group, Note, Row, SettingsPage } from './ui.js';

export function ServicesPage(): JSX.Element {
  return (
    <SettingsPage
      intro="Sign-in keys for the voice, speech and other outside services Patch uses. Shared by every host."
      title="Connected services"
      testid="settings-services"
    >
      <section className="set-group">
        <div className="set-group-head">
          <h2 className="set-label">Provider keys</h2>
        </div>
        <ProviderKeys />
      </section>
      <Secrets />
    </SettingsPage>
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
                      className={`btn${k.workspaceId ? '' : ' btn-primary'}`}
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
                    className={`btn${k.set ? '' : ' btn-primary'}`}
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
                      className="btn btn-ghost btn-danger"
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
                  className="btn btn-ghost"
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
                    className="btn btn-ghost btn-danger"
                    data-testid={`${row}-workspace-clear`}
                    disabled={!reachable || busy}
                    onClick={() => void saveWorkspace(null)}
                  >
                    Clear
                  </button>
                ) : null}
                <button
                  type="submit"
                  className="btn btn-primary"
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
                  className="btn btn-ghost"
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
                  className="btn btn-primary"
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
            className="btn btn-ghost btn-danger"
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
          className="btn btn-ghost"
          data-testid="secret-editor-cancel"
          onClick={() => setEditing(null)}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary"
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
              className="btn"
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
              className="btn"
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
