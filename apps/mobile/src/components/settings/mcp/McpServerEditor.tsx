// One MCP server, to add (`name` absent) or edit: its name, its command line, its environment as
// KEY=VALUE lines. Save validates the whole list before it is sent and returns; Remove asks first.

import { saveSettings, usePreference, writeShared } from '@patch/client';
import { useRouter } from 'expo-router';
import React from 'react';
import { Switch, View } from 'react-native';
import { mcpServerProblem, withVoiceToolSwitch } from '@patch/wire';
import { api } from '../../../api/rest';
import { confirmDestructive } from '../../../lib/dialogs';
import { applyMcpDraft, commandLine, envText } from '../../../lib/mcpServers';
import { space } from '../../../lib/theme';
import { SettingsSection } from '../../SettingsSection';
import { Row } from '../../ui/Row';
import { NoticeRow } from '../hostText';
import { SettingsPage } from '../SettingsPage';
import { ButtonRow, ErrorLine, Field, FieldLabel, SettingsButton } from '../ui';
import { McpTargetFields } from './McpTargetFields';
import { McpToken } from './McpToken';
import { useReadings } from './McpServers';

export function McpServerEditor({ name }: { name: string | null }): React.ReactElement {
  const router = useRouter();
  const list = usePreference((p) => p.harnessMcpServers);
  const readings = useReadings();
  const existing = name === null ? null : (list.find((s) => s.name === name) ?? null);
  const [draftName, setDraftName] = React.useState(existing?.name ?? '');
  const [transport, setTransport] = React.useState<'command' | 'url'>(
    existing && 'url' in existing ? 'url' : 'command',
  );
  const [line, setLine] = React.useState(
    existing && 'command' in existing ? commandLine(existing) : '',
  );
  const [env, setEnv] = React.useState(existing && 'env' in existing ? envText(existing.env) : '');
  const [url, setUrl] = React.useState(existing && 'url' in existing ? existing.url : '');
  const [voiceOff, setVoiceOff] = React.useState<string[]>(existing?.voiceOff ?? []);
  const reading = name === null ? undefined : readings[name];
  const readProblem = mcpServerProblem(reading);
  const [token, setToken] = React.useState('');
  const [problem, setProblem] = React.useState<string | null>(null);
  const title = name === null ? 'Add server' : name;

  if (name !== null && !existing) {
    return (
      <SettingsPage title={title} testID="settings-mcp-editor">
        <SettingsSection>
          <NoticeRow testID="mcp-editor-unavailable" text={`${name ?? ''} is no longer listed`} />
        </SettingsSection>
      </SettingsPage>
    );
  }

  const save = async (): Promise<void> => {
    const result = applyMcpDraft(list, name, {
      name: draftName,
      transport,
      commandLine: line,
      envText: env,
      url,
      voiceOff,
    });
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    setProblem(null);
    // A token typed into the form is stored on the account first; empty keeps the one held.
    if (transport === 'url' && token.trim() !== '') {
      if (!(await writeShared('MCP token', () => api.setMcpToken(url.trim(), token.trim()))))
        return;
    }
    void saveSettings('MCP servers', { harnessMcpServers: result.list });
    router.back();
  };

  const remove = (): void =>
    confirmDestructive({
      title: `Remove ${name ?? ''}?`,
      message: 'Chats on every host stop getting its tools.',
      action: 'Remove',
      onConfirm: () => {
        void saveSettings('MCP servers', {
          harnessMcpServers: list.filter((s) => s.name !== name),
        });
        router.back();
      },
    });

  return (
    <SettingsPage
      title={title}
      testID="settings-mcp-editor"
      right={<SettingsButton testID="mcp-editor-save" label="Save" onPress={() => void save()} />}
    >
      <SettingsSection>
        <View style={{ padding: space.md }}>
          <FieldLabel>Name</FieldLabel>
          <Field
            testID="mcp-editor-name"
            accessibilityLabel="Name"
            value={draftName}
            onChangeText={setDraftName}
            placeholder="playwright"
          />
          <McpTargetFields
            value={{ transport, url, commandLine: line, envText: env }}
            onChange={(t) => {
              setTransport(t.transport);
              setUrl(t.url);
              setLine(t.commandLine);
              setEnv(t.envText);
            }}
            urlExtra={<McpToken url={url.trim()} value={token} onChange={setToken} />}
          />
          {readProblem !== null ? (
            <ErrorLine testID="mcp-editor-read-problem" message={readProblem} />
          ) : null}
          {problem ? <ErrorLine testID="mcp-editor-error" message={problem} /> : null}
        </View>
      </SettingsSection>
      {reading?.tools !== undefined && reading.tools.length > 0 ? (
        <SettingsSection title="Tools for the voice" testID="mcp-editor-tools">
          {reading.tools.map((t) => (
            <Row
              key={t.name}
              testID={`mcp-tool-${t.name}`}
              title={t.name}
              subtitle={t.description}
              right={
                <Switch
                  testID={`mcp-tool-${t.name}-voice`}
                  accessibilityLabel={`${t.name} for the voice`}
                  value={!voiceOff.includes(t.name)}
                  onValueChange={(on) =>
                    setVoiceOff(withVoiceToolSwitch({ voiceOff }, t.name, on).voiceOff)
                  }
                />
              }
            />
          ))}
        </SettingsSection>
      ) : null}
      <ButtonRow>
        <SettingsButton
          testID="mcp-editor-cancel"
          label="Cancel"
          variant="quiet"
          onPress={() => router.back()}
        />
        {name !== null ? (
          <SettingsButton
            testID="mcp-editor-remove"
            label="Remove"
            variant="danger"
            onPress={remove}
          />
        ) : null}
      </ButtonRow>
    </SettingsPage>
  );
}
