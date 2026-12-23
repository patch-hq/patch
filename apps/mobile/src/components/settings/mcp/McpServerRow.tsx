// One MCP server's row: its state, where it is reached, its switches and a Sign in button when a
// remote server is waiting for one. Patch's own servers and Claude Code's are drawn by this.

import React from 'react';
import { Text } from 'react-native';
import { useTheme } from '../../../lib/theme';
import { Row } from '../../ui/Row';
import { McpSignIn } from './McpSignIn';
import { McpSwitches } from './McpSwitches';

export function McpServerRow({
  testID,
  title,
  state,
  scope,
  target,
  signInUrl,
  switches,
  onPress,
}: {
  testID: string;
  title: string;
  /** What the row says first: why it is unusable, else what it offers. */
  state: { text: string; error: boolean } | null;
  /** The scope, when the server has one (Claude Code's). */
  scope?: string;
  target: string;
  /** The address to show Sign in for. */
  signInUrl?: string;
  switches: Omit<React.ComponentProps<typeof McpSwitches>, 'testID' | 'label'>;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const rest = [scope, target].filter((x) => x !== undefined && x !== '').join(' · ');
  return (
    <Row
      testID={testID}
      accessibilityLabel={`Edit ${title}`}
      title={title}
      subtitle={
        <>
          {state !== null ? (
            <>
              <Text
                testID={`${testID}-${state.error ? 'problem' : 'summary'}`}
                style={state.error ? { color: colors.red } : undefined}
              >
                {state.text}
              </Text>
              {rest === '' ? '' : ' · '}
            </>
          ) : null}
          {rest}
        </>
      }
      onPress={onPress}
      right={<McpSwitches testID={testID} label={title} {...switches} />}
    >
      {signInUrl !== undefined ? <McpSignIn url={signInUrl} /> : null}
    </Row>
  );
}
