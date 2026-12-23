// Settings → Tools: the MCP servers every host wires into every chat it runs,
// beside Patch's own tools server.
//
// The list is the account's (`harnessMcpServers` in the shared settings, spec/01
// § Settings): every edit sends the WHOLE list to the server, checked against
// the wire's own `McpServerList` first so a bad name or a duplicate is refused
// here, in the wire's words. Hosts report what they read from each server; why
// one could not be read is said on its own row, naming the hosts only when
// another host read it.

import { saveSettings, useExperimental, usePreference, usePresenceStore } from '@patch/client';
import type { JSX } from 'react';
import { useState } from 'react';
import {
  errorCopy,
  groupsInUse,
  mcpServerProblem,
  mcpServerSummary,
  mcpToolsAcrossHosts,
  voiceToolCount,
  voiceToolCountNote,
  type McpServerConfig,
} from '@patch/wire';
import { useUiStore } from '../../../stores/uiStore.js';
import { hostLabel, sortHosts } from '../hostScope.js';
import { Group, Note, Row } from '../ui.js';
import { mcpListProblem, serverTarget } from './commandLine.js';
import { McpServerEditor } from './McpServerEditor.js';
import { McpServerRow } from './McpServerRow.js';
import { offersSignIn, useCredentialOf } from './McpSignIn.js';

const NEW_SERVER: McpServerConfig = {
  name: '',
  command: '',
  args: [],
  env: {},
  enabled: true,
  voice: true,
  voiceOff: [],
};

export function McpServersGroup(): JSX.Element {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const pushError = useUiStore((s) => s.pushError);
  const preferences = usePreference((p) => p);
  const hosts = usePresenceStore((s) => s.hosts);
  const credentialOf = useCredentialOf();
  const servers = preferences.harnessMcpServers;
  const readings = mcpToolsAcrossHosts(
    sortHosts(Object.values(hosts)).map((h) => ({
      label: hostLabel(h),
      mcpTools: h.host?.mcpTools,
    })),
  );
  const screensOn = useExperimental('experimentalScreens');

  /** Validate and send the whole list; returns why it was not sent, or null. */
  function save(next: McpServerConfig[]): string | null {
    const problem = mcpListProblem(next);
    if (problem) return problem;
    void saveSettings('tools', { harnessMcpServers: next });
    return null;
  }
  const saveQuiet = (next: McpServerConfig[]): void => {
    const problem = save(next);
    if (problem !== null) pushError(errorCopy.failed('save'), { detail: problem });
  };
  const replace = (i: number, change: Partial<McpServerConfig>): McpServerConfig[] =>
    servers.map((x, j) => (j === i ? ({ ...x, ...change } as McpServerConfig) : x));

  return (
    <Group label="Patch MCP servers" testid="mcp-servers">
      {servers.map((s, i) => {
        const reading = readings[s.name];
        const problem = mcpServerProblem(reading);
        const summary = mcpServerSummary(s, reading);
        return editing === s.name ? (
          <McpServerEditor
            key={s.name}
            initial={s}
            tools={reading?.tools}
            problem={problem}
            onCancel={() => setEditing(null)}
            onSave={(next) => {
              const failed = save(replace(i, next));
              if (failed === null) setEditing(null);
              return failed;
            }}
            onRemove={async () => {
              const ok = await useUiStore.getState().confirm({
                title: `Remove ${s.name}`,
                message: `Remove the ${s.name} MCP server? New chats and calls on every host stop getting its tools.`,
                confirmLabel: 'Remove',
                danger: true,
              });
              if (!ok) return;
              const failed = save(servers.filter((_, j) => j !== i));
              if (failed === null) setEditing(null);
              else pushError(errorCopy.failed('save'), { detail: failed });
            }}
          />
        ) : (
          <McpServerRow
            key={s.name}
            testid={`mcp-server-${s.name}`}
            title={s.name}
            state={
              problem !== null
                ? { text: problem, error: true }
                : summary !== ''
                  ? { text: summary, error: false }
                  : null
            }
            target={serverTarget(s)}
            {...('url' in s && offersSignIn(credentialOf(s.url), reading)
              ? { signInUrl: s.url }
              : {})}
            switches={{
              voice: s.voice,
              agent: s.enabled,
              voiceTestid: `mcp-server-${s.name}-voice`,
              agentTestid: `mcp-server-${s.name}-enabled`,
              onVoice: (next) => saveQuiet(replace(i, { voice: next })),
              onAgent: (next) => saveQuiet(replace(i, { enabled: next })),
            }}
            onOpen={() => setEditing(s.name)}
          />
        );
      })}
      {adding ? (
        <McpServerEditor
          initial={NEW_SERVER}
          tools={undefined}
          onCancel={() => setAdding(false)}
          onSave={(next) => {
            const failed = save([...servers, next]);
            if (failed === null) setAdding(false);
            return failed;
          }}
        />
      ) : null}
      <Row title="Add MCP server">
        <button
          type="button"
          className="btn btn-primary"
          data-testid="mcp-add"
          onClick={() => setAdding(true)}
          disabled={adding}
        >
          Add MCP server
        </button>
      </Row>
      <Note testid="mcp-voice-count">
        {voiceToolCountNote(
          voiceToolCount(servers, groupsInUse(preferences.voiceToolGroupsOff, screensOn), readings),
        )}
      </Note>
    </Group>
  );
}
