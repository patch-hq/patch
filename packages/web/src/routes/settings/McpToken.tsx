// The bearer token of a remote MCP server (Settings → MCP). The account holds it, by the
// server's address, and every host uses it. Write-only: the page shows whether one is set,
// never the token. It is saved on its own, not with the server's other fields.

import type { JSX } from 'react';
import { useState } from 'react';
import { api } from '../../api/rest.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { writeShared } from './sharedWrite.js';

export function McpToken({ url }: { url: string }): JSX.Element {
  const held = usePreferencesStore((s) => s.shared?.secrets.mcpTokens)?.includes(url) ?? false;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
    <div className="set-field" data-testid="mcp-token">
      <span className="set-row-title">Token</span>
      {draft === null ? (
        <div className="set-inline">
          <span className="set-sub set-grow" data-testid="mcp-token-status">
            {held ? 'Set' : 'Not set'}
          </span>
          <button
            type="button"
            className="btn"
            data-testid="mcp-token-edit"
            disabled={!usable || busy}
            onClick={() => setDraft('')}
          >
            {held ? 'Replace' : 'Add'}
          </button>
          {held ? (
            <button
              type="button"
              className="btn btn-ghost btn-danger"
              data-testid="mcp-token-remove"
              disabled={busy}
              onClick={() => void run(() => api.clearMcpToken(url))}
            >
              Remove
            </button>
          ) : null}
        </div>
      ) : (
        <div className="set-inline">
          <input
            type="password"
            className="set-grow"
            autoComplete="off"
            spellCheck={false}
            aria-label="MCP server token"
            placeholder="Paste token"
            data-testid="mcp-token-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              if (draft.trim() !== '') void run(() => api.setMcpToken(url, draft.trim()));
            }}
            autoFocus
          />
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="mcp-token-cancel"
            onClick={() => setDraft(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="mcp-token-save"
            disabled={busy || draft.trim() === ''}
            onClick={() => void run(() => api.setMcpToken(url, draft.trim()))}
          >
            Save token
          </button>
        </div>
      )}
    </div>
  );
}
