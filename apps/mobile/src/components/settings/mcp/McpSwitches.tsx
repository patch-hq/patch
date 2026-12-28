import React from 'react';
import { View } from 'react-native';
import { space } from '../../../lib/theme';
import { RowValue, ToggleSwitch } from '../ui';

/** Voice and Agent switches side by side, each named. */
export function McpSwitches({
  testID,
  label,
  voice,
  agent,
  onVoice,
  onAgent,
  agentDisabled,
}: {
  testID: string;
  label: string;
  voice?: boolean;
  agent?: boolean;
  onVoice?: (next: boolean) => void;
  onAgent?: (next: boolean) => void;
  /** The agent switch is shown and cannot be turned on. */
  agentDisabled?: boolean;
}): React.ReactElement {
  return (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
      {voice !== undefined && onVoice ? (
        <View style={{ alignItems: 'center' }}>
          <RowValue>Voice</RowValue>
          <ToggleSwitch
            testID={`${testID}-voice`}
            label={`${label} voice`}
            value={voice}
            onChange={onVoice}
          />
        </View>
      ) : null}
      {agent !== undefined && onAgent ? (
        <View style={{ alignItems: 'center' }}>
          <RowValue>Agent</RowValue>
          <ToggleSwitch
            testID={`${testID}-enabled`}
            label={`${label} enabled`}
            value={agent}
            disabled={agentDisabled}
            onChange={onAgent}
          />
        </View>
      ) : null}
    </View>
  );
}
