// One provider key on Settings → Connected services: its status line and Add / Replace /
// Revoke. The key goes in a write-only field and is never shown back.

import type { SharedState } from '@patch/client';
import type { JSX } from 'react';
import { useState } from 'react';
import {
  providerKeyInfo,
  providerKeyStatus,
  voiceLimitStatus,
  type HostVoiceLimit,
  type ProviderKeyId,
  type SharedSecretsSummary,
} from '@patch/wire';
import { api } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';
import { writeShared } from './sharedWrite.js';
import { WorkspaceForm } from './WorkspaceForm.js';

type Entry = Omit<SharedSecretsSummary['providerKeys'][number], 'id'> & { id: ProviderKeyId };

export function ProviderKeyRow(props: {
  entry: Entry;
  limit: HostVoiceLimit | undefined;
  reachable: boolean;
}): JSX.Element {
  const { entry: k, limit, reachable } = props;
  const { label } = providerKeyInfo(k.id);
  const row = `provider-key-${k.id}`;
  const status = providerKeyStatus(k);
  const [editing, setEditing] = useState<'key' | 'workspace' | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  // An organisation-level Anthropic key works only once a workspace is named.
  const workspaceAsked = k.set && (k.check?.needsWorkspace === true || !!k.workspaceId);
  const close = (): void => {
    setEditing(null);
    setDraft('');
  };
  const run = async (what: string, call: () => Promise<SharedState>): Promise<void> => {
    setBusy(true);
    try {
      if (await writeShared(what, call)) close();
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (): Promise<void> => {
    const ok = await useUiStore.getState().confirm({
      title: `Revoke ${label} key`,
      message: `Delete the ${label} key? No host can use it afterwards.`,
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (ok) await run(`${label} key`, () => api.revokeProviderKey(k.id));
  };

  return (
    <div
      className={`set-row${editing !== null ? ' stack' : ''}`}
      data-testid={row}
      data-source={k.set ? 'ui' : 'none'}
    >
      <div className="set-row-head wrap">
        <div className="set-row-text">
          <span className="set-row-title">
            <span className={`set-dot ${status.tone}`} aria-hidden />
            {label}
          </span>
          <span
            className={`set-sub${status.tone === 'problem' ? ' set-sub-error' : ''}`}
            data-testid={`${row}-status`}
            data-check={k.check?.status}
          >
            {status.line}
          </span>
          {limit !== undefined ? (
            <span className="set-sub set-sub-error" data-testid={`${row}-limit`}>
              {voiceLimitStatus(limit)}
            </span>
          ) : null}
        </div>
        {editing !== null ? null : (
          <div className="set-row-ctrl">
            {workspaceAsked ? (
              <button
                type="button"
                className={`btn${k.workspaceId ? '' : ' btn-primary'}`}
                data-testid={`${row}-workspace-edit`}
                disabled={!reachable || busy}
                onClick={() => setEditing('workspace')}
              >
                {k.workspaceId ? 'Change workspace' : 'Set workspace'}
              </button>
            ) : null}
            <button
              type="button"
              className={`btn${k.set ? '' : ' btn-primary'}`}
              data-testid={`${row}-edit`}
              disabled={!reachable || busy}
              onClick={() => setEditing('key')}
            >
              {k.set ? 'Replace' : 'Add'}
            </button>
            {k.set ? (
              <button
                type="button"
                className="btn btn-ghost btn-danger"
                data-testid={`${row}-revoke`}
                disabled={!reachable || busy}
                onClick={() => void revoke()}
              >
                Revoke
              </button>
            ) : null}
          </div>
        )}
      </div>
      {editing === 'workspace' ? (
        <WorkspaceForm
          testid={`${row}-workspace`}
          initial={k.workspaceId ?? ''}
          disabled={!reachable || busy}
          onSave={(id) => void run('Anthropic workspace', () => api.setAnthropicWorkspace(id))}
          onCancel={close}
        />
      ) : null}
      {editing === 'key' ? (
        <form
          className="set-inline"
          onSubmit={(e) => {
            e.preventDefault();
            const value = draft.trim();
            if (value !== '') void run(`${label} key`, () => api.setProviderKey(k.id, value));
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
            onClick={close}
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
}
