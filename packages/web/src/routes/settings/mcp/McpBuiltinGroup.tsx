// Settings → Tools: Patch's own tools server and tool groups.

import { saveSettings, useExperimental, usePreference } from '@patch/client';
import type { JSX } from 'react';
import { offeredToolGroups } from '@patch/wire';
import { Group, Row } from '../ui.js';
import { McpSwitches } from './McpSwitches.js';

export function McpBuiltinGroup(): JSX.Element {
  const preferences = usePreference((p) => p);
  const groupsOff = preferences.voiceToolGroupsOff;
  const agentGroupsOff = preferences.agentToolGroupsOff;
  const screensOn = useExperimental('experimentalScreens');
  return (
    <Group label="Built in" testid="mcp-builtin">
      <Row title="Patch tools" sub="Built-in MCP server" testid="mcp-server-patch">
        <McpSwitches
          agent={preferences.patchMcpEnabled}
          voiceTestid="mcp-server-patch-voice"
          agentTestid="mcp-server-patch-enabled"
          onAgent={(next) => void saveSettings('tools', { patchMcpEnabled: next })}
        />
      </Row>
      {offeredToolGroups(screensOn).map((g) => (
        <Row key={g.id} title={g.label} sub={g.description} testid={`mcp-group-${g.id}`}>
          <McpSwitches
            voice={!groupsOff.includes(g.id)}
            agent={!agentGroupsOff.includes(g.id)}
            voiceTestid={`mcp-group-${g.id}-voice`}
            agentTestid={`mcp-group-${g.id}-agent`}
            onVoice={(on) =>
              void saveSettings('tools', {
                voiceToolGroupsOff: on ? groupsOff.filter((x) => x !== g.id) : [...groupsOff, g.id],
              })
            }
            onAgent={(on) =>
              void saveSettings('tools', {
                agentToolGroupsOff: on
                  ? agentGroupsOff.filter((x) => x !== g.id)
                  : [...agentGroupsOff, g.id],
              })
            }
          />
        </Row>
      ))}
    </Group>
  );
}
