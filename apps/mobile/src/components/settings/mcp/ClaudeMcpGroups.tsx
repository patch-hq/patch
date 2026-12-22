// Settings → Tools: the MCP servers in Claude Code's own config, one group per host that has any
// (spec/02 § Claude Code's MCP servers). A switch is that host's; tapping a row opens it to edit
// in the scope it came from (ClaudeMcpEditor).

import { usePresenceStore } from '@patch/client';
import { useRouter } from 'expo-router';
import React from 'react';
import {
  claudeMcpScope,
  claudeMcpState,
  mcpNeedsSignIn,
  mcpToolsAcrossHosts,
  type ClaudeMcpEntry,
} from '@patch/wire';
import { SettingsSection } from '../../SettingsSection';
import { hostName, sortedHosts } from '../hostText';
import { sendHostSettings } from '../hostSend';
import { McpServerRow } from './McpServerRow';
import { offersSignIn, useCredentialOf } from './McpSignIn';
import { claudeTarget } from './claudeEntry';

export function ClaudeMcpGroups(): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  const router = useRouter();
  const credentialOf = useCredentialOf();
  return (
    <>
      {sortedHosts(hosts)
        .filter((h) => (h.host?.claudeMcp.length ?? 0) > 0)
        .map((h) => {
          const label = hostName(h);
          const readings = mcpToolsAcrossHosts([{ label, mcpTools: h.host?.mcpTools }]);
          return (
            <SettingsSection
              key={h.hostId}
              title={`Claude Code · ${label}`}
              testID={`mcp-claude-${h.hostId}`}
            >
              {(h.host?.claudeMcp ?? []).map((e: ClaudeMcpEntry) => {
                const reading = readings[e.name];
                const held = e.remoteUrl === undefined ? undefined : credentialOf(e.remoteUrl);
                const waiting =
                  e.remoteUrl !== undefined && mcpNeedsSignIn(reading, held !== undefined);
                return (
                  <McpServerRow
                    key={`${e.origin.file}:${e.origin.folder ?? ''}:${e.name}`}
                    testID={`mcp-claude-${h.hostId}-${e.name}`}
                    title={e.name}
                    state={claudeMcpState(e, reading, held !== undefined)}
                    scope={claudeMcpScope(e.origin)}
                    target={claudeTarget(e)}
                    {...(e.remoteUrl !== undefined && offersSignIn(held, reading)
                      ? { signInUrl: e.remoteUrl }
                      : {})}
                    switches={{
                      agent: e.on && !waiting && e.problem === undefined,
                      agentDisabled: waiting || e.problem !== undefined,
                      onAgent: (on) =>
                        void sendHostSettings(h.hostId, { claudeMcpSet: { name: e.name, on } }),
                    }}
                    onPress={() =>
                      router.push({
                        pathname: '/settings/claude-mcp-server',
                        params: {
                          hostId: h.hostId,
                          name: e.name,
                          file: e.origin.file,
                          ...(e.origin.folder !== undefined ? { folder: e.origin.folder } : {}),
                        },
                      })
                    }
                  />
                );
              })}
            </SettingsSection>
          );
        })}
    </>
  );
}
