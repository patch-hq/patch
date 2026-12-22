// Settings → Tools (design/settings-redesign): the MCP servers every host wires
// into every chat. Patch's own tools server is built in; then each of the
// account's `harnessMcpServers` with its command line and its switches. Tapping
// one opens it to edit (McpServerEditor, app/settings/mcp-server.tsx): name,
// command line, environment as KEY=VALUE lines, and Remove. Add server opens
// the same screen empty.
//
// The list is the account's (shared settings, spec/01 § Settings): every change
// sends the WHOLE list to the server, validated with the wire's McpServerList
// first; nothing is patched locally — the list settles on the server's answer.
// Why a server could not be read is said on its own row, naming the hosts only
// when another host read it.

import {
  usePresenceStore,
  useExperimental,
  usePreference,
  usePreferencesStore,
} from '@patch/client';
import React from 'react';
import { Switch, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { api } from '../../api/rest';
import {
  TOOL_GROUPS,
  groupsInUse,
  offeredToolGroups,
  mcpServerProblem,
  mcpServerSummary,
  mcpToolsAcrossHosts,
  voiceToolCount,
  voiceToolCountNote,
  withVoiceToolSwitch,
  type McpServerConfig,
  type McpServerReading,
  type ToolGroup,
} from '@patch/wire';
import { applyMcpDraft, commandLine, envText, serverTarget } from '../../lib/mcpServers';
import { space, useTheme } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow, hostName, sortedHosts } from './hostText';
import { SettingsPage } from './SettingsPage';
import { McpToken } from './McpToken';
import { saveSettings, writeShared } from '@patch/client';
import { ButtonRow, ErrorLine, Field, FieldLabel, RowValue, SettingsButton } from './ui';
import { McpSignIn } from './McpSignIn';
import { Row } from '../ui/Row';
import { confirmDestructive } from '../../lib/dialogs';

/** What the account's hosts read from each server, and the Claude Code entries they could not load. */
function useHostTools() {
  const hosts = usePresenceStore((s) => s.hosts);
  const list = sortedHosts(hosts);
  return {
    readings: mcpToolsAcrossHosts(
      list.map((h) => ({ label: hostName(h), mcpTools: h.host?.mcpTools })),
    ),
    skipped: list.flatMap((h) =>
      (h.host?.unsupportedMcpEntries ?? []).map((u) => ({ host: hostName(h), ...u })),
    ),
  };
}

export function McpBuiltin(): React.ReactElement {
  const preferences = usePreference((p) => p);
  const screensOn = useExperimental('experimentalScreens');
  return (
    <SettingsSection title="Built in" testID="mcp-builtin">
      <Row
        testID="mcp-server-patch"
        title="Patch tools"
        subtitle="Built-in MCP server"
        right={
          <Switches
            testID="mcp-server-patch"
            label="Patch tools"
            agent={preferences.patchMcpEnabled}
            onAgent={(on) => void saveSettings('Tools', { patchMcpEnabled: on })}
          />
        }
      />
      {offeredToolGroups(screensOn).map((g) => (
        <GroupRow
          key={g.id}
          group={g}
          off={preferences.voiceToolGroupsOff}
          agentOff={preferences.agentToolGroupsOff}
        />
      ))}
    </SettingsSection>
  );
}

export function McpServers(): React.ReactElement {
  const router = useRouter();
  const preferences = usePreference((p) => p);
  const { readings, skipped } = useHostTools();
  const screensOn = useExperimental('experimentalScreens');
  return (
    <>
      <SettingsSection title="MCP servers" testID="mcp-servers">
        {preferences.harnessMcpServers.map((s) => (
          <ServerRow
            key={s.name}
            list={preferences.harnessMcpServers}
            server={s}
            reading={readings[s.name]}
          />
        ))}
        <NoticeRow
          testID="mcp-voice-count"
          text={voiceToolCountNote(
            voiceToolCount(
              preferences.harnessMcpServers,
              groupsInUse(preferences.voiceToolGroupsOff, screensOn),
              readings,
            ),
          )}
        />
        <Row
          title="Add a server"
          right={
            <SettingsButton
              testID="mcp-add"
              label="Add"
              variant="quiet"
              onPress={() => router.push({ pathname: '/settings/mcp-server' })}
            />
          }
        />
      </SettingsSection>
      {skipped.length > 0 ? (
        <SettingsSection title="Needs attention" testID="mcp-problems">
          {skipped.map((u) => (
            <Row
              key={`${u.host}/${u.name}`}
              testID={`mcp-claude-skipped-${u.name}`}
              title={u.name}
              subtitle={`In Claude’s config on ${u.host}, not loaded: ${u.reason}`}
            />
          ))}
        </SettingsSection>
      ) : null}
    </>
  );
}

/** Voice and Agent switches side by side, each named. */
function Switches({
  testID,
  label,
  voice,
  agent,
  onVoice,
  onAgent,
}: {
  testID: string;
  label: string;
  voice?: boolean;
  agent?: boolean;
  onVoice?: (next: boolean) => void;
  onAgent?: (next: boolean) => void;
}): React.ReactElement {
  const colors = useTheme();
  const track = { false: colors.divider, true: colors.leafSoft };
  return (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
      {voice !== undefined && onVoice ? (
        <View style={{ alignItems: 'center' }}>
          <RowValue>Voice</RowValue>
          <Switch
            testID={`${testID}-voice`}
            accessibilityLabel={`${label} voice`}
            value={voice}
            onValueChange={onVoice}
            trackColor={track}
            thumbColor={voice ? colors.leaf : colors.paper}
          />
        </View>
      ) : null}
      {agent !== undefined && onAgent ? (
        <View style={{ alignItems: 'center' }}>
          <RowValue>Agent</RowValue>
          <Switch
            testID={`${testID}-enabled`}
            accessibilityLabel={`${label} enabled`}
            value={agent}
            onValueChange={onAgent}
            trackColor={track}
            thumbColor={agent ? colors.leaf : colors.paper}
          />
        </View>
      ) : null}
    </View>
  );
}

function GroupRow({
  group,
  off,
  agentOff,
}: {
  group: (typeof TOOL_GROUPS)[number];
  off: readonly ToolGroup[];
  agentOff: readonly ToolGroup[];
}): React.ReactElement {
  return (
    <Row
      testID={`mcp-group-${group.id}`}
      title={group.label}
      subtitle={group.description}
      right={
        <Switches
          testID={`mcp-group-${group.id}`}
          label={group.label}
          voice={!off.includes(group.id)}
          agent={!agentOff.includes(group.id)}
          onAgent={(on) =>
            void saveSettings('Agent tools', {
              agentToolGroupsOff: on
                ? agentOff.filter((x) => x !== group.id)
                : [...agentOff, group.id],
            })
          }
          onVoice={(on) =>
            void saveSettings('Voice tools', {
              voiceToolGroupsOff: on ? off.filter((x) => x !== group.id) : [...off, group.id],
            })
          }
        />
      }
    />
  );
}

function ServerRow({
  list,
  server,
  reading,
}: {
  list: McpServerConfig[];
  server: McpServerConfig;
  reading: McpServerReading | undefined;
}): React.ReactElement {
  const router = useRouter();
  const colors = useTheme();
  const problem = mcpServerProblem(reading);
  const tokened = usePreferencesStore((s) => s.shared?.secrets.mcpTokens) ?? [];
  const set = (patch: Partial<McpServerConfig>): void =>
    void saveSettings('MCP servers', {
      harnessMcpServers: list.map((s) => (s.name === server.name ? { ...s, ...patch } : s)),
    });
  return (
    <Row
      testID={`mcp-server-${server.name}`}
      accessibilityLabel={`Edit ${server.name}`}
      title={server.name}
      subtitle={
        problem === null ? (
          [mcpServerSummary(server, reading), serverTarget(server)]
            .filter((x) => x !== '')
            .join(' · ')
        ) : (
          <>
            <Text testID={`mcp-server-${server.name}-problem`} style={{ color: colors.red }}>
              {problem}
            </Text>
            {` · ${serverTarget(server)}`}
          </>
        )
      }
      onPress={() =>
        router.push({ pathname: '/settings/mcp-server', params: { name: server.name } })
      }
      right={
        <Switches
          testID={`mcp-server-${server.name}`}
          label={server.name}
          voice={server.voice}
          agent={server.enabled}
          onVoice={(voice) => set({ voice })}
          onAgent={(enabled) => set({ enabled })}
        />
      }
    >
      {'url' in server && !tokened.includes(server.url) ? <McpSignIn url={server.url} /> : null}
    </Row>
  );
}

/**
 * One MCP server, to add (`name` absent) or edit: its name, its command line,
 * its environment as KEY=VALUE lines. Save validates the whole list before it
 * is sent and returns; Remove asks first.
 */
export function McpServerEditor({ name }: { name: string | null }): React.ReactElement {
  const router = useRouter();
  const list = usePreference((p) => p.harnessMcpServers);
  const { readings } = useHostTools();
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
          <FieldLabel>Reached by</FieldLabel>
          <ButtonRow>
            <SettingsButton
              testID="mcp-editor-transport-url"
              label="Address"
              variant={transport === 'url' ? 'primary' : 'quiet'}
              onPress={() => setTransport('url')}
            />
            <SettingsButton
              testID="mcp-editor-transport-command"
              label="Command"
              variant={transport === 'command' ? 'primary' : 'quiet'}
              onPress={() => setTransport('command')}
            />
          </ButtonRow>
          {transport === 'url' ? (
            <>
              <FieldLabel>Address</FieldLabel>
              <Field
                testID="mcp-editor-url"
                accessibilityLabel="Address"
                value={url}
                onChangeText={setUrl}
                placeholder="https://example.com/mcp"
              />
              <McpToken url={url.trim()} value={token} onChange={setToken} />
            </>
          ) : (
            <>
              <FieldLabel>Command</FieldLabel>
              <Field
                testID="mcp-editor-command"
                accessibilityLabel="Command"
                value={line}
                onChangeText={setLine}
                placeholder="npx @playwright/mcp --headless"
              />
              <FieldLabel>Environment</FieldLabel>
              <Field
                testID="mcp-editor-env"
                accessibilityLabel="Environment"
                multiline
                value={env}
                onChangeText={setEnv}
                placeholder="KEY=VALUE"
                style={{ minHeight: 96, textAlignVertical: 'top' }}
              />
            </>
          )}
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
