// Connecting to one configured MCP server as a client (Settings → MCP), by
// either transport: a stdio child the host starts, or a remote Streamable HTTP
// server with a bearer token. Used wherever the host itself, not a chat's
// agent, talks to a server: the voice agent's tools (`audio/voiceTools.ts`) and
// MCP Apps (`mcpApps.ts`).
//
// An HTTP server's bearer token is the account's: held with its other secrets,
// by URL, and shared with every host (`mcpTokens`). A server with no token may
// instead be signed in to by OAuth (Settings → MCP): the server holds the
// sign-in, renews it and shares it as `mcpOAuth`, keyed by URL. The host only
// reads them. An expired sign-in is an error here, never a connection without
// credentials.

import { TurnFailedError } from './providers/claude/limits.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type { McpOAuthCredential, McpServerConfig } from '@patch/wire';

/**
 * The `instructions` each server gave Patch's own connection to it, by server name. `null`: it
 * connected and gave none. A server Patch never connected to is absent, which the context view
 * says outright rather than treating as "no instructions".
 */
const serverInstructions = new Map<string, string | null>();

/** What a server told Patch about itself when Patch last connected to it. */
export function mcpServerInstructions(): Readonly<Record<string, string | null>> {
  return Object.fromEntries(serverInstructions);
}

/** Forget what was learned (tests; a server removed from Settings). */
export function forgetMcpInstructions(name?: string): void {
  if (name === undefined) serverInstructions.clear();
  else serverInstructions.delete(name);
}

let oauthCredentials: Record<string, McpOAuthCredential> = {};
let tokens: Record<string, string> = {};

/** Replace the OAuth sign-ins the server shared with this host, by server URL. */
export function setMcpOAuthCredentials(credentials: Record<string, McpOAuthCredential>): void {
  oauthCredentials = credentials;
}

/** Replace the bearer tokens the account shared with this host, by server URL. */
export function setMcpTokens(next: Record<string, string>): void {
  tokens = next;
}

/** The headers an HTTP server is sent: its account token, else its shared OAuth sign-in. */
export function mcpHttpHeaders(
  spec: Extract<McpServerConfig, { url: string }>,
): Record<string, string> {
  const token = tokens[spec.url];
  if (token !== undefined) return { Authorization: `Bearer ${token}` };
  const shared = oauthCredentials[spec.url];
  if (shared === undefined) return {};
  if (shared.expiresAt !== undefined && shared.expiresAt <= Date.now()) {
    // Only a person signing in again changes this, so it is never tried again.
    throw new TurnFailedError(
      `MCP server "${spec.name}": its sign-in has expired and could not be renewed; sign in again (Settings → MCP)`,
      undefined,
      false,
      true,
    );
  }
  return { Authorization: `Bearer ${shared.accessToken}` };
}

/** Identifies one connection: the same key is the same server, so one client serves it. */
export function mcpConnectionKey(spec: McpServerConfig): string {
  return 'url' in spec
    ? // A changed token, or a renewed sign-in, is a new connection.
      JSON.stringify([
        spec.name,
        spec.url,
        tokens[spec.url] ?? oauthCredentials[spec.url]?.accessToken ?? null,
      ])
    : JSON.stringify([spec.name, spec.command, spec.args, spec.env]);
}

/** A connected client; `onToolsChanged` fires when the server says its tool list changed. */
export async function connectMcpClient(
  spec: McpServerConfig,
  opts: { timeoutMs: number; onToolsChanged?: () => void },
): Promise<Client> {
  const transport =
    'url' in spec
      ? new StreamableHTTPClientTransport(new URL(spec.url), {
          requestInit: { headers: mcpHttpHeaders(spec) },
        })
      : new StdioClientTransport({
          command: spec.command,
          args: spec.args,
          env: { ...(process.env as Record<string, string>), ...spec.env },
          stderr: 'inherit',
        });
  const client = new Client({ name: 'patch-host', version: '1.0.0' });
  const { onToolsChanged } = opts;
  if (onToolsChanged) {
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => onToolsChanged());
  }
  await client.connect(transport, { timeout: opts.timeoutMs });
  // The field the server sends at connect and Claude Code puts in the agent's prompt. Kept so the
  // context view can show it, labelled as what Patch's own connection was told.
  serverInstructions.set(spec.name, client.getInstructions() ?? null);
  return client;
}
