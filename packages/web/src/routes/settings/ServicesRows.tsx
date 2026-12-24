// The Connected services rows: the account's provider keys, one row each, and
// the workspace an organisation-level Anthropic key needs. Keys are shared by
// every host, so there is no host switch.

import { usePresenceStore, usePreferencesStore, writeShared } from '@patch/client';
import { useState, type JSX } from 'react';
import { knownProviderKeys, voiceLimitFor } from '@patch/wire';
import { api } from '../../api/rest.js';
import { ProviderKeyRow } from './ProviderKeyRow.js';
import { WorkspaceForm } from './WorkspaceForm.js';
import { SettingsWait } from './ui.js';

export function ProviderKeysRows(): JSX.Element {
  const shared = usePreferencesStore((s) => s.shared);
  const reachable = usePresenceStore((s) => s.connection) === 'connected';
  const hosts = usePresenceStore((s) => s.hosts);
  const hostInfo = Object.values(hosts).flatMap((h) => (h.host ? [h.host] : []));
  if (shared === null) return <SettingsWait testid="providers-keys-loading" />;
  return (
    <>
      {knownProviderKeys(shared.secrets.providerKeys).map((k) => (
        <ProviderKeyRow
          key={k.id}
          entry={k}
          limit={voiceLimitFor(hostInfo, k.id)}
          reachable={reachable}
        />
      ))}
      <AnthropicWorkspaceRow />
    </>
  );
}

/** An organisation-level Anthropic key works only once a workspace is named. */
function AnthropicWorkspaceRow(): JSX.Element | null {
  const key = usePreferencesStore((s) =>
    knownProviderKeys(s.shared?.secrets.providerKeys ?? []).find((k) => k.id === 'anthropic'),
  );
  const reachable = usePresenceStore((s) => s.connection) === 'connected';
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  if (key === undefined || !key.set || !(key.check?.needsWorkspace === true || !!key.workspaceId)) {
    return null;
  }
  const row = 'provider-key-anthropic';
  const save = async (id: string): Promise<void> => {
    setBusy(true);
    try {
      if (await writeShared('Anthropic workspace', () => api.setAnthropicWorkspace(id))) {
        setEditing(false);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`set-row${editing ? ' stack' : ''}`}>
      <div className="set-row-head wrap">
        <div className="set-row-text">
          <span className="set-row-title">Anthropic workspace</span>
          <span className="set-sub">{key.workspaceId ?? 'Not set'}</span>
        </div>
        {editing ? null : (
          <div className="set-row-ctrl">
            <button
              type="button"
              className={`btn${key.workspaceId ? '' : ' btn-primary'}`}
              data-testid={`${row}-workspace-edit`}
              disabled={!reachable || busy}
              onClick={() => setEditing(true)}
            >
              {key.workspaceId ? 'Change workspace' : 'Set workspace'}
            </button>
          </div>
        )}
      </div>
      {editing ? (
        <WorkspaceForm
          testid={`${row}-workspace`}
          initial={key.workspaceId ?? ''}
          disabled={!reachable || busy}
          onSave={(id) => void save(id)}
          onCancel={() => setEditing(false)}
        />
      ) : null}
    </div>
  );
}
