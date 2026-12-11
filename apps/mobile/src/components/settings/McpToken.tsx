// The bearer token of a remote MCP server (Settings → Tools). The account holds it, by the
// server's address, and every host uses it. Write-only: the page shows whether one is set,
// never the token. It is saved on its own, not with the server's other fields.

import React from 'react';
import { api } from '../../api/rest';
import { useSettingsStore } from '../../stores/settingsStore';
import { writeShared } from './sharedWrite';
import { ButtonRow, Field, FieldLabel, RowValue, SettingsButton } from './ui';

export function McpToken({ url }: { url: string }): React.ReactElement {
  const held = useSettingsStore((s) => s.data?.shared?.secrets.mcpTokens)?.includes(url) ?? false;
  const [draft, setDraft] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const usable = URL.canParse(url);
  const run = async (call: () => ReturnType<typeof api.setMcpToken>): Promise<void> => {
    setBusy(true);
    try {
      if (await writeShared('MCP token', call)) setDraft(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <FieldLabel>Token</FieldLabel>
      {draft === null ? (
        <>
          <RowValue testID="mcp-token-status">{held ? 'Set' : 'Not set'}</RowValue>
          <ButtonRow>
            <SettingsButton
              testID="mcp-token-edit"
              label={held ? 'Replace' : 'Add'}
              variant="quiet"
              disabled={!usable || busy}
              onPress={() => setDraft('')}
            />
            {held ? (
              <SettingsButton
                testID="mcp-token-remove"
                label="Remove"
                variant="danger"
                disabled={busy}
                onPress={() => void run(() => api.clearMcpToken(url))}
              />
            ) : null}
          </ButtonRow>
        </>
      ) : (
        <>
          <Field
            testID="mcp-token-input"
            accessibilityLabel="MCP server token"
            placeholder="Paste token"
            value={draft}
            onChangeText={setDraft}
            secureTextEntry
            autoFocus
          />
          <ButtonRow>
            <SettingsButton
              testID="mcp-token-save"
              label="Save"
              disabled={busy || draft.trim() === ''}
              onPress={() => void run(() => api.setMcpToken(url, draft.trim()))}
            />
            <SettingsButton
              testID="mcp-token-cancel"
              label="Cancel"
              variant="quiet"
              onPress={() => setDraft(null)}
            />
          </ButtonRow>
        </>
      )}
    </>
  );
}
