// Settings → Tools: the MCP servers in Claude Code's own config, one group per
// host that has any (spec/02 § Claude Code's MCP servers). Each host owns its
// list: a switch is that host's, and Save and Remove change that host's Claude
// Code config, in the scope the server came from. The row settles when the
// host reports again.

import { usePresenceStore, type HostPresence } from '@patch/client';
import type { JSX } from 'react';
import { useState } from 'react';
import {
  claudeMcpScope,
  claudeMcpState,
  mcpNeedsSignIn,
  mcpToolsAcrossHosts,
  type ClaudeMcpEntry,
  type McpServerConfig,
} from '@patch/wire';
import { useUiStore } from '../../../stores/uiStore.js';
import { sendHostSettings, sendToHost } from '../hostWrite.js';
import { hostLabel, sortHosts } from '../hostScope.js';
import { Group } from '../ui.js';
import { mcpListProblem, serverTarget } from './commandLine.js';
import { McpServerEditor } from './McpServerEditor.js';
import { McpServerRow } from './McpServerRow.js';
import { offersSignIn, useCredentialOf } from './McpSignIn.js';

const entryKey = (e: ClaudeMcpEntry): string =>
  `${e.origin.file}:${e.origin.folder ?? ''}:${e.name}`;

/** The entry as the editor shows it: a command or an address, the switches being the row's. */
function editable(e: ClaudeMcpEntry): McpServerConfig {
  const base = { name: e.name, enabled: e.on, voice: false, voiceOff: [] };
  const s = e.server;
  if (s !== undefined && 'url' in s) return { ...base, url: s.url };
  return { ...base, command: s?.command ?? '', args: s?.args ?? [], env: s?.env ?? {} };
}

export function ClaudeMcpGroups(): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  return (
    <>
      {sortHosts(Object.values(hosts))
        .filter((h) => (h.host?.claudeMcp.length ?? 0) > 0)
        .map((h) => (
          <HostGroup key={h.hostId} host={h} />
        ))}
    </>
  );
}

function HostGroup({ host }: { host: HostPresence }): JSX.Element {
  const [editing, setEditing] = useState<string | null>(null);
  const credentialOf = useCredentialOf();
  const label = hostLabel(host);
  const readings = mcpToolsAcrossHosts([{ label, mcpTools: host.host?.mcpTools }]);
  return (
    <Group
      label={label === null ? 'Claude Code' : `Claude Code · ${label}`}
      testid={`mcp-claude-${host.hostId}`}
    >
      {(host.host?.claudeMcp ?? []).map((e) => {
        const key = entryKey(e);
        const testid = `mcp-claude-${host.hostId}-${e.name}`;
        const reading = readings[e.name];
        const held = e.remoteUrl === undefined ? undefined : credentialOf(e.remoteUrl);
        const waiting = e.remoteUrl !== undefined && mcpNeedsSignIn(reading, held !== undefined);
        return editing === key ? (
          <McpServerEditor
            key={key}
            initial={editable(e)}
            tools={undefined}
            lockName
            problem={e.problem ?? null}
            onCancel={() => setEditing(null)}
            onSave={(next) => {
              const problem = mcpListProblem([next]);
              if (problem !== null) return problem;
              const server =
                'url' in next
                  ? { url: next.url }
                  : { command: next.command, args: next.args, env: next.env };
              if (
                !sendToHost(host, {
                  type: 'host.claude_mcp_save',
                  hostId: host.hostId,
                  name: e.name,
                  origin: e.origin,
                  server,
                })
              ) {
                return `Not sent to ${label}`;
              }
              setEditing(null);
              return null;
            }}
            onRemove={async () => {
              const ok = await useUiStore.getState().confirm({
                title: `Remove ${e.name}`,
                message: `Remove ${e.name} from Claude Code's config on ${label}? Claude Code itself loses it too.`,
                confirmLabel: 'Remove',
                danger: true,
              });
              if (!ok) return;
              if (
                sendToHost(host, {
                  type: 'host.claude_mcp_remove',
                  hostId: host.hostId,
                  name: e.name,
                  origin: e.origin,
                })
              ) {
                setEditing(null);
              }
            }}
          />
        ) : (
          <McpServerRow
            key={key}
            testid={testid}
            title={e.name}
            state={claudeMcpState(e, reading, held !== undefined)}
            scope={claudeMcpScope(e.origin)}
            target={e.server === undefined ? '' : serverTarget(editable(e))}
            {...(e.remoteUrl !== undefined && offersSignIn(held, reading)
              ? { signInUrl: e.remoteUrl }
              : {})}
            switches={{
              agent: e.on && !waiting && e.problem === undefined,
              agentDisabled: waiting || e.problem !== undefined,
              voiceTestid: `${testid}-voice`,
              agentTestid: `${testid}-enabled`,
              onAgent: (on) => void sendHostSettings(host, { claudeMcpSet: { name: e.name, on } }),
            }}
            onOpen={() => setEditing(key)}
          />
        );
      })}
    </Group>
  );
}
