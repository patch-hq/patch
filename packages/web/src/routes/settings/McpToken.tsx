// The bearer token of a remote MCP server (Settings → Tools): a field of the server's form.
// The account holds the token, by the server's address, and every host uses it. Write-only:
// the form shows whether one is set, never the token. Saving the form with the field filled
// stores it (McpPage); empty keeps the one already set. Remove clears it at once.

import type { JSX } from 'react';
import { api } from '../../api/rest.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { writeShared } from './sharedWrite.js';

export function McpToken(props: {
  url: string;
  value: string;
  onChange: (value: string) => void;
}): JSX.Element {
  const { url, value, onChange } = props;
  const held = usePreferencesStore((s) => s.shared?.secrets.mcpTokens)?.includes(url) ?? false;
  return (
    <div className="set-field" data-testid="mcp-token">
      <label className="set-row-title" htmlFor="mcp-token-input">
        Token
      </label>
      <input
        id="mcp-token-input"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={held ? 'Set. Paste a new one to replace it' : 'Paste token'}
        data-testid="mcp-token-input"
        disabled={!URL.canParse(url)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {held ? (
        <div className="set-inline">
          <span className="set-sub set-grow" data-testid="mcp-token-status">
            Token set
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-danger"
            data-testid="mcp-token-remove"
            onClick={() => void writeShared('MCP token', () => api.clearMcpToken(url))}
          >
            Remove
          </button>
        </div>
      ) : null}
    </div>
  );
}
