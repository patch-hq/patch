import React from 'react';
import { Switch, View } from 'react-native';
import { space, useTheme } from '../../../lib/theme';
import { RowValue } from '../ui';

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
            disabled={agentDisabled}
            onValueChange={onAgent}
            trackColor={track}
            thumbColor={agent ? colors.leaf : colors.paper}
          />
        </View>
      ) : null}
    </View>
  );
}
