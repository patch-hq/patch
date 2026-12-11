// Settings → Providers → Your own models (spec/02 § Provider adapters): local
// model servers and routers, each run inside Codex (OpenAI-compatible) or
// Claude Code (Anthropic-compatible). The list is a shared setting; a key is a
// write-only shared secret.

import React from 'react';
import { Alert, View } from 'react-native';
import { endpointIdFor, type ModelEndpoint, type ModelEndpointApi } from '@patch/wire';
import { api } from '../../api/rest';
import { space } from '../../lib/theme';
import { usePresenceStore } from '../../stores/presenceStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { SettingsSection } from '../SettingsSection';
import { patchShared, writeShared } from './sharedWrite';
import { ButtonRow, Field, SettingsButton } from './ui';
import { Row } from '../ui/Row';

const ENDPOINT_API_LABEL: Record<ModelEndpointApi, string> = {
  openai: 'OpenAI-compatible · runs in Codex',
  anthropic: 'Anthropic-compatible · runs in Claude Code',
};

export function ModelEndpoints(): React.ReactElement {
  const reachable = usePresenceStore((s) => s.connection) === 'connected';
  const endpoints = useSettingsStore((s) => s.data?.preferences.modelEndpoints) ?? [];
  const keys = useSettingsStore((s) => s.data?.shared?.secrets.endpointKeys) ?? [];
  const loaded = useSettingsStore((s) => s.data !== null);
  const [adding, setAdding] = React.useState(false);
  const [label, setLabel] = React.useState('');
  const [endpointApi, setEndpointApi] = React.useState<ModelEndpointApi>('openai');
  const [baseUrl, setBaseUrl] = React.useState('');
  const [key, setKey] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const save = async (): Promise<void> => {
    const endpoint: ModelEndpoint = {
      id: endpointIdFor(
        label,
        endpoints.map((e) => e.id),
      ),
      label: label.trim(),
      api: endpointApi,
      baseUrl: baseUrl.trim(),
    };
    setBusy(true);
    try {
      if (!(await patchShared('Model endpoint', { modelEndpoints: [...endpoints, endpoint] })))
        return;
      if (
        key.trim() &&
        !(await writeShared('Endpoint key', () => api.setEndpointKey(endpoint.id, key.trim())))
      )
        return;
      setAdding(false);
      setLabel('');
      setBaseUrl('');
      setKey('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title="Your own models" testID="model-endpoints">
      {endpoints.map((e) => {
        const k = keys.find((x) => x.id === e.id);
        return (
          <Row
            key={e.id}
            testID={`model-endpoint-${e.id}`}
            title={e.label}
            subtitle={`${ENDPOINT_API_LABEL[e.api]} · ${e.baseUrl} · ${
              k ? `Key set${k.last4 ? ` · ends ${k.last4}` : ''}` : 'No key'
            }`}
            right={
              <SettingsButton
                testID={`model-endpoint-${e.id}-remove`}
                label="Remove"
                variant="danger"
                disabled={!reachable || busy}
                onPress={() =>
                  Alert.alert(
                    `Remove ${e.label}?`,
                    'Chats on its models stay readable but cannot continue until it is added again with the same name.',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Remove',
                        style: 'destructive',
                        onPress: () =>
                          void patchShared('Model endpoint', {
                            modelEndpoints: endpoints.filter((x) => x.id !== e.id),
                          }),
                      },
                    ],
                  )
                }
              />
            }
          />
        );
      })}
      {adding ? (
        <Row testID="model-endpoint-new" title="New server">
          <View style={{ marginTop: space.sm, gap: space.sm }}>
            <Field
              testID="model-endpoint-new-label"
              accessibilityLabel="Name"
              placeholder="Name, e.g. Ollama"
              value={label}
              onChangeText={setLabel}
            />
            <ButtonRow>
              {(['openai', 'anthropic'] as const).map((a) => (
                <SettingsButton
                  key={a}
                  testID={`model-endpoint-new-api-${a}`}
                  label={a === 'openai' ? 'Codex' : 'Claude Code'}
                  variant={endpointApi === a ? 'primary' : 'quiet'}
                  onPress={() => setEndpointApi(a)}
                />
              ))}
            </ButtonRow>
            <Field
              testID="model-endpoint-new-url"
              accessibilityLabel="Base URL"
              placeholder={
                endpointApi === 'openai' ? 'http://127.0.0.1:11434/v1' : 'http://127.0.0.1:4000'
              }
              value={baseUrl}
              onChangeText={setBaseUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
            <Field
              testID="model-endpoint-new-key"
              accessibilityLabel="Key"
              placeholder="Key (optional)"
              value={key}
              onChangeText={setKey}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
            />
            <ButtonRow>
              <SettingsButton label="Cancel" variant="quiet" onPress={() => setAdding(false)} />
              <SettingsButton
                testID="model-endpoint-new-save"
                label="Save"
                disabled={!reachable || busy || label.trim() === '' || baseUrl.trim() === ''}
                onPress={() => void save()}
              />
            </ButtonRow>
          </View>
        </Row>
      ) : (
        <Row
          testID="model-endpoint-add-row"
          title="Add a server"
          right={
            <SettingsButton
              testID="model-endpoint-add"
              label="Add"
              disabled={!reachable || !loaded}
              onPress={() => setAdding(true)}
            />
          }
        />
      )}
    </SettingsSection>
  );
}
