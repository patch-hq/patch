// The bearer token of a remote MCP server (Settings → Tools): a field of the server's form.
// The account holds the token, by the server's address, and every host uses it. Write-only:
// the form shows whether one is set, never the token. Saving the form with the field filled
// stores it (McpSection); empty keeps the one already set. Remove clears it at once.

import React from 'react';
import { api } from '../../api/rest';
import { useSettingsStore } from '../../stores/settingsStore';
import { writeShared } from './sharedWrite';
import { ButtonRow, Field, FieldLabel, RowValue, SettingsButton } from './ui';

export function McpToken(props: {
  url: string;
  value: string;
  onChange: (value: string) => void;
}): React.ReactElement {
  const { url, value, onChange } = props;
  const held = useSettingsStore((s) => s.data?.shared?.secrets.mcpTokens)?.includes(url) ?? false;
  return (
    <>
      <FieldLabel>Token</FieldLabel>
      <Field
        testID="mcp-token-input"
        accessibilityLabel="MCP server token"
        placeholder={held ? 'Set. Paste a new one to replace it' : 'Paste token'}
        value={value}
        onChangeText={onChange}
        editable={URL.canParse(url)}
        secureTextEntry
      />
      {held ? (
        <ButtonRow>
          <RowValue testID="mcp-token-status">Token set</RowValue>
          <SettingsButton
            testID="mcp-token-remove"
            label="Remove"
            variant="danger"
            onPress={() => void writeShared('MCP token', () => api.clearMcpToken(url))}
          />
        </ButtonRow>
      ) : null}
    </>
  );
}
