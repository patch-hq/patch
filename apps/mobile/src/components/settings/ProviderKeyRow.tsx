// One provider key on Settings → Connected services: its status line and Add / Replace /
// Revoke. The key goes in a write-only field and is never shown back.

import type { SharedState } from '@patch/client';
import React from 'react';
import { Alert, View } from 'react-native';
import {
  providerKeyInfo,
  providerKeyLine,
  voiceLimitStatus,
  type HostVoiceLimit,
  type ProviderKeyId,
  type SharedSecretsSummary,
} from '@patch/wire';
import { api } from '../../api/rest';
import { space } from '../../lib/theme';
import { writeShared } from './sharedWrite';
import { ButtonRow, Field, SettingsButton } from './ui';
import { Row } from '../ui/Row';
import { WorkspaceForm } from './WorkspaceForm';

type Entry = Omit<SharedSecretsSummary['providerKeys'][number], 'id'> & { id: ProviderKeyId };

export function ProviderKeyRow(props: {
  entry: Entry;
  limit: HostVoiceLimit | undefined;
  reachable: boolean;
}): React.ReactElement {
  const { entry: k, limit, reachable } = props;
  const { label } = providerKeyInfo(k.id);
  const row = `provider-key-${k.id}`;
  const [editing, setEditing] = React.useState<'key' | 'workspace' | null>(null);
  const [draft, setDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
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

  return (
    <Row
      testID={row}
      title={label}
      subtitle={[providerKeyLine(k), ...(limit ? [voiceLimitStatus(limit)] : [])].join('\n')}
      subtitleTestID={`${row}-status`}
      right={
        editing !== null ? null : (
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
                onPress={() => setEditing('workspace')}
              />
            ) : null}
            <SettingsButton
              testID={`${row}-edit`}
              label={k.set ? 'Replace' : 'Add'}
              variant={k.set ? 'quiet' : 'primary'}
              accessibilityLabel={`${k.set ? 'Replace' : 'Add'} ${label} key`}
              disabled={!reachable || busy}
              onPress={() => setEditing('key')}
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
                      onPress: () => void run(`${label} key`, () => api.revokeProviderKey(k.id)),
                    },
                  ])
                }
              />
            ) : null}
          </>
        )
      }
    >
      {editing === 'workspace' ? (
        <WorkspaceForm
          testID={`${row}-workspace`}
          initial={k.workspaceId ?? ''}
          disabled={!reachable || busy}
          onSave={(id) => void run('Anthropic workspace', () => api.setAnthropicWorkspace(id))}
          onCancel={close}
        />
      ) : null}
      {editing === 'key' ? (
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
              onPress={() => void run(`${label} key`, () => api.setProviderKey(k.id, draft.trim()))}
            />
            <SettingsButton
              testID={`${row}-cancel`}
              label="Cancel"
              variant="quiet"
              onPress={close}
            />
          </ButtonRow>
        </View>
      ) : null}
    </Row>
  );
}
