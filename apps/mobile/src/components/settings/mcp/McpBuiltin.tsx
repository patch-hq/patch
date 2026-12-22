// Settings → Tools: Patch's own tools server and tool groups.

import { saveSettings, useExperimental, usePreference } from '@patch/client';
import React from 'react';
import { TOOL_GROUPS, offeredToolGroups, type ToolGroup } from '@patch/wire';
import { SettingsSection } from '../../SettingsSection';
import { Row } from '../../ui/Row';
import { McpSwitches } from './McpSwitches';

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
          <McpSwitches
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
        <McpSwitches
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
