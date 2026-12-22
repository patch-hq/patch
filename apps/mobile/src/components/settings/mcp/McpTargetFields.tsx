// How an MCP server is reached, as the two editors draw it: an address or a command with its environment.

import React from 'react';
import { ButtonRow, Field, FieldLabel, SettingsButton } from '../ui';

export interface McpTarget {
  transport: 'command' | 'url';
  url: string;
  commandLine: string;
  envText: string;
}

export function McpTargetFields({
  value,
  onChange,
  urlExtra,
}: {
  value: McpTarget;
  onChange: (next: McpTarget) => void;
  /** Shown under the address field. */
  urlExtra?: React.ReactNode;
}): React.ReactElement {
  const set = (patch: Partial<McpTarget>): void => onChange({ ...value, ...patch });
  return (
    <>
      <FieldLabel>Reached by</FieldLabel>
      <ButtonRow>
        <SettingsButton
          testID="mcp-editor-transport-url"
          label="Address"
          variant={value.transport === 'url' ? 'primary' : 'quiet'}
          onPress={() => set({ transport: 'url' })}
        />
        <SettingsButton
          testID="mcp-editor-transport-command"
          label="Command"
          variant={value.transport === 'command' ? 'primary' : 'quiet'}
          onPress={() => set({ transport: 'command' })}
        />
      </ButtonRow>
      {value.transport === 'url' ? (
        <>
          <FieldLabel>Address</FieldLabel>
          <Field
            testID="mcp-editor-url"
            accessibilityLabel="Address"
            value={value.url}
            onChangeText={(url) => set({ url })}
            placeholder="https://example.com/mcp"
          />
          {urlExtra}
        </>
      ) : (
        <>
          <FieldLabel>Command</FieldLabel>
          <Field
            testID="mcp-editor-command"
            accessibilityLabel="Command"
            value={value.commandLine}
            onChangeText={(commandLine) => set({ commandLine })}
            placeholder="npx @playwright/mcp --headless"
          />
          <FieldLabel>Environment</FieldLabel>
          <Field
            testID="mcp-editor-env"
            accessibilityLabel="Environment"
            multiline
            value={value.envText}
            onChangeText={(envText) => set({ envText })}
            placeholder="KEY=VALUE"
            style={{ minHeight: 96, textAlignVertical: 'top' }}
          />
        </>
      )}
    </>
  );
}
