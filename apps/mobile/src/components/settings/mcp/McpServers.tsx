// Settings → Tools: the account's MCP servers (`harnessMcpServers`, shared settings, spec/01 § Settings).
// Every change sends the WHOLE list to the server, validated with the wire's McpServerList first;
// nothing is patched locally. Tapping a server opens it to edit (McpServerEditor,
// app/settings/mcp-server.tsx); Add opens the same screen empty. Why a server could not be read is
// said on its own row, naming the hosts only when another host read it.

import { saveSettings, useExperimental, usePreference, usePresenceStore } from '@patch/client';
import { useRouter } from 'expo-router';
import React from 'react';
import {
  groupsInUse,
  mcpServerProblem,
  mcpServerSummary,
  mcpToolsAcrossHosts,
  voiceToolCount,
  voiceToolCountNote,
  type McpServerConfig,
} from '@patch/wire';
import { serverTarget } from '../../../lib/mcpServers';
import { SettingsSection } from '../../SettingsSection';
import { Row } from '../../ui/Row';
import { NoticeRow, hostName, sortedHosts } from '../hostText';
import { SettingsButton } from '../ui';
import { McpServerRow } from './McpServerRow';
import { offersSignIn, useCredentialOf } from './McpSignIn';

/** What the account's hosts read from each server, by name. */
export function useReadings(): ReturnType<typeof mcpToolsAcrossHosts> {
  const hosts = usePresenceStore((s) => s.hosts);
  return mcpToolsAcrossHosts(
    sortedHosts(hosts).map((h) => ({ label: hostName(h), mcpTools: h.host?.mcpTools })),
  );
}

export function McpServers(): React.ReactElement {
  const router = useRouter();
  const preferences = usePreference((p) => p);
  const credentialOf = useCredentialOf();
  const readings = useReadings();
  const screensOn = useExperimental('experimentalScreens');
  const list = preferences.harnessMcpServers;
  const set = (name: string, patch: Partial<McpServerConfig>): void =>
    void saveSettings('MCP servers', {
      harnessMcpServers: list.map((s) =>
        s.name === name ? ({ ...s, ...patch } as McpServerConfig) : s,
      ),
    });
  return (
    <SettingsSection title="Patch MCP servers" testID="mcp-servers">
      {list.map((s) => {
        const reading = readings[s.name];
        const problem = mcpServerProblem(reading);
        const summary = mcpServerSummary(s, reading);
        return (
          <McpServerRow
            key={s.name}
            testID={`mcp-server-${s.name}`}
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
              onVoice: (voice) => set(s.name, { voice }),
              onAgent: (enabled) => set(s.name, { enabled }),
            }}
            onPress={() =>
              router.push({ pathname: '/settings/mcp-server', params: { name: s.name } })
            }
          />
        );
      })}
      <NoticeRow
        testID="mcp-voice-count"
        text={voiceToolCountNote(
          voiceToolCount(list, groupsInUse(preferences.voiceToolGroupsOff, screensOn), readings),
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
  );
}
