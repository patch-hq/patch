// Settings → Connected services: the account's provider keys, the providers'
// own settings and the Secrets that chats are injected with.

import React from 'react';
import { Alert, View } from 'react-native';
import {
  knownProviderKeys,
  providerAttentionLines,
  providerKeyInfo,
  type ProviderKeyId,
} from '@patch/wire';
import { api, type SharedState } from '../../api/rest';
import { useSettingsStore } from '../../stores/settingsStore';
import { usePresenceStore } from '../../stores/presenceStore';
import { space } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { OptionPicker } from '../OptionPicker';
import { NoticeRow } from './HostSwitcher';
import { writeShared } from './sharedWrite';
import { Row } from '../ui/Row';
import { ButtonRow, ErrorLine, Field, SettingsButton } from './ui';

/**
 * The account's provider keys (spec/02 § Provider keys) — Gemini, OpenAI
 * Realtime, Groq, Anthropic — shared settings held on the server and sent to
 * every host, each stating whether it is set and its last four characters,
 * never the value. Separate from Secrets (which are injected into chats).
 */
export function ProviderKeys(): React.ReactElement {
  const conn = usePresenceStore((s) => s.connection);
  const hosts = usePresenceStore((s) => s.hosts);
  const shared = useSettingsStore((s) => s.data?.shared ?? null);
  const [editing, setEditing] = React.useState<ProviderKeyId | null>(null);
  const [draft, setDraft] = React.useState('');
  const [editingWorkspace, setEditingWorkspace] = React.useState(false);
  const [workspaceDraft, setWorkspaceDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  if (shared === null) {
    return (
      <SettingsSection title="Provider keys" testID="providers-keys">
        <NoticeRow testID="providers-keys-loading" text="Settings haven’t loaded yet" />
      </SettingsSection>
    );
  }
  const reachable = conn === 'connected';
  const run = async (what: string, call: () => Promise<SharedState>): Promise<boolean> => {
    setBusy(true);
    try {
      return await writeShared(what, call);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title="Provider keys" testID="providers-keys">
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
        const saveWorkspace = (workspaceId: string | null): void =>
          void run('Anthropic workspace', () => api.setAnthropicWorkspace(workspaceId)).then(
            (ok) => {
              if (ok) {
                setEditingWorkspace(false);
                setWorkspaceDraft('');
              }
            },
          );
        const attention = providerAttentionLines(
          k.id,
          k.set ? k.check : undefined,
          Object.values(hosts).flatMap((h) => (h.host ? [h.host] : [])),
        );
        return (
          <Row
            key={k.id}
            testID={row}
            title={label}
            subtitle={[status, ...attention].join('\n')}
            subtitleTestID={`${row}-status`}
            right={
              editing === k.id || (workspaceAsked && editingWorkspace) ? null : (
                <>
                  {workspaceAsked ? (
                    <SettingsButton
                      testID={`${row}-workspace-edit`}
                      label="Workspace"
                      variant={k.workspaceId ? 'quiet' : 'primary'}
                      accessibilityLabel={
                        k.workspaceId ? 'Change Anthropic workspace' : 'Set Anthropic workspace'
                      }
                      disabled={!reachable || busy}
                      onPress={() => {
                        setEditingWorkspace(true);
                        setWorkspaceDraft(k.workspaceId ?? '');
                      }}
                    />
                  ) : null}
                  <SettingsButton
                    testID={`${row}-edit`}
                    label={k.set ? 'Replace' : 'Add'}
                    variant={k.set ? 'quiet' : 'primary'}
                    accessibilityLabel={`${k.set ? 'Replace' : 'Add'} ${label} key`}
                    disabled={!reachable || busy}
                    onPress={() => {
                      setEditing(k.id);
                      setDraft('');
                    }}
                  />
                  {k.set ? (
                    <SettingsButton
                      testID={`${row}-revoke`}
                      label="Revoke"
                      variant="danger"
                      accessibilityLabel={`Revoke ${label} key`}
                      disabled={!reachable || busy}
                      onPress={() =>
                        Alert.alert(`Revoke ${label} key?`, 'It is deleted from every host.', [
                          { text: 'Cancel', style: 'cancel' },
                          {
                            text: 'Revoke',
                            style: 'destructive',
                            onPress: () =>
                              void run(`${label} key`, () => api.revokeProviderKey(k.id)),
                          },
                        ])
                      }
                    />
                  ) : null}
                </>
              )
            }
          >
            {workspaceAsked && editingWorkspace ? (
              <View style={{ marginTop: space.sm }}>
                {workspaces ? (
                  <OptionPicker
                    testID={`${row}-workspace-select`}
                    selectedId={workspaceDraft}
                    selectedLabel={
                      workspaces.find((w) => w.id === workspaceDraft)?.name ?? 'Choose a workspace'
                    }
                    options={workspaces.map((w) => ({ id: w.id, label: w.name }))}
                    disabled={!reachable || busy}
                    onSelect={setWorkspaceDraft}
                    emptyText="The organisation has no workspaces"
                  />
                ) : (
                  <>
                    {k.check?.workspacesError ? (
                      <ErrorLine
                        testID={`${row}-workspaces-error`}
                        message={k.check.workspacesError}
                      />
                    ) : null}
                    <Field
                      testID={`${row}-workspace-input`}
                      accessibilityLabel="Anthropic workspace ID"
                      placeholder="wrkspc_…"
                      value={workspaceDraft}
                      onChangeText={setWorkspaceDraft}
                      autoFocus
                    />
                  </>
                )}
                <ButtonRow>
                  <SettingsButton
                    testID={`${row}-workspace-save`}
                    label="Save"
                    disabled={!reachable || busy || workspaceDraft.trim() === ''}
                    onPress={() => saveWorkspace(workspaceDraft.trim())}
                  />
                  {k.workspaceId ? (
                    <SettingsButton
                      testID={`${row}-workspace-clear`}
                      label="Clear"
                      variant="danger"
                      disabled={!reachable || busy}
                      onPress={() => saveWorkspace(null)}
                    />
                  ) : null}
                  <SettingsButton
                    testID={`${row}-workspace-cancel`}
                    label="Cancel"
                    variant="quiet"
                    onPress={() => {
                      setEditingWorkspace(false);
                      setWorkspaceDraft('');
                    }}
                  />
                </ButtonRow>
              </View>
            ) : null}
            {editing === k.id ? (
              <View style={{ marginTop: space.sm }}>
                <Field
                  testID={`${row}-input`}
                  accessibilityLabel={`${label} key`}
                  placeholder="Paste key"
                  value={draft}
                  onChangeText={setDraft}
                  secureTextEntry
                  autoFocus
                />
                <ButtonRow>
                  <SettingsButton
                    testID={`${row}-save`}
                    label="Save"
                    disabled={!reachable || busy || draft.trim() === ''}
                    onPress={() =>
                      void run(`${label} key`, () => api.setProviderKey(k.id, draft.trim())).then(
                        (ok) => {
                          if (ok) {
                            setEditing(null);
                            setDraft('');
                          }
                        },
                      )
                    }
                  />
                  <SettingsButton
                    testID={`${row}-cancel`}
                    label="Cancel"
                    variant="quiet"
                    onPress={() => {
                      setEditing(null);
                      setDraft('');
                    }}
                  />
                </ButtonRow>
              </View>
            ) : null}
          </Row>
        );
      })}
    </SettingsSection>
  );
}
