// One of Claude Code's MCP servers on one host, to edit or remove. Save and Remove change that
// host's Claude Code config, in the scope the server came from; the row settles when the host
// reports again.

import { useHostName, usePresenceStore } from '@patch/client';
import { useRouter } from 'expo-router';
import React from 'react';
import { View } from 'react-native';
import type { ClaudeMcpEntry } from '@patch/wire';
import { confirmDestructive } from '../../../lib/dialogs';
import { applyMcpDraft, commandLine, envText } from '../../../lib/mcpServers';
import { space } from '../../../lib/theme';
import { SettingsSection } from '../../SettingsSection';
import { NoticeRow } from '../hostText';
import { sendToHost } from '../hostSend';
import { SettingsPage } from '../SettingsPage';
import { McpTargetFields } from './McpTargetFields';
import { ButtonRow, ErrorLine, SettingsButton } from '../ui';

export function ClaudeMcpEditor({
  hostId,
  name,
  file,
  folder,
}: {
  hostId: string;
  name: string;
  file: ClaudeMcpEntry['origin']['file'];
  folder?: string;
}): React.ReactElement {
  const router = useRouter();
  const host = usePresenceStore((s) => s.hosts[hostId]);
  const label = useHostName(hostId);
  const entry = host?.host?.claudeMcp.find(
    (e) => e.name === name && e.origin.file === file && e.origin.folder === folder,
  );
  const s = entry?.server;
  const [transport, setTransport] = React.useState<'command' | 'url'>(
    s !== undefined && 'url' in s ? 'url' : 'command',
  );
  const [line, setLine] = React.useState(s !== undefined && 'command' in s ? commandLine(s) : '');
  const [env, setEnv] = React.useState(s !== undefined && 'command' in s ? envText(s.env) : '');
  const [url, setUrl] = React.useState(s !== undefined && 'url' in s ? s.url : '');
  const [problem, setProblem] = React.useState<string | null>(null);
  const origin = { file, ...(folder !== undefined ? { folder } : {}) };

  if (host === undefined || entry === undefined || label === null) {
    return (
      <SettingsPage title={name} testID="settings-claude-mcp-editor">
        <SettingsSection>
          <NoticeRow testID="mcp-editor-unavailable" text={`${name} is no longer listed`} />
        </SettingsSection>
      </SettingsPage>
    );
  }

  const save = (): void => {
    const draft = applyMcpDraft([], null, {
      name,
      transport,
      commandLine: line,
      envText: env,
      url,
      voiceOff: [],
    });
    if (!draft.ok) return setProblem(draft.message);
    const next = draft.list[0]!;
    const server =
      'url' in next ? { url: next.url } : { command: next.command, args: next.args, env: next.env };
    if (
      sendToHost(hostId, { type: 'host.claude_mcp_save', hostId, name, origin, server }, 'save')
    ) {
      router.back();
    }
  };

  const remove = (): void =>
    confirmDestructive({
      title: `Remove ${name}?`,
      message: `Removes it from Claude Code's config on ${label}. Claude Code itself loses it too.`,
      action: 'Remove',
      onConfirm: () => {
        if (
          sendToHost(hostId, { type: 'host.claude_mcp_remove', hostId, name, origin }, 'remove')
        ) {
          router.back();
        }
      },
    });

  return (
    <SettingsPage
      title={name}
      testID="settings-claude-mcp-editor"
      right={<SettingsButton testID="mcp-editor-save" label="Save" onPress={save} />}
    >
      <SettingsSection>
        <View style={{ padding: space.md }}>
          <McpTargetFields
            value={{ transport, url, commandLine: line, envText: env }}
            onChange={(t) => {
              setTransport(t.transport);
              setUrl(t.url);
              setLine(t.commandLine);
              setEnv(t.envText);
            }}
          />
          {entry.problem !== undefined ? (
            <ErrorLine testID="mcp-editor-read-problem" message={entry.problem} />
          ) : null}
          {problem ? <ErrorLine testID="mcp-editor-error" message={problem} /> : null}
        </View>
      </SettingsSection>
      <ButtonRow>
        <SettingsButton
          testID="mcp-editor-cancel"
          label="Cancel"
          variant="quiet"
          onPress={() => router.back()}
        />
        <SettingsButton
          testID="mcp-editor-remove"
          label="Remove"
          variant="danger"
          onPress={remove}
        />
      </ButtonRow>
    </SettingsPage>
  );
}
