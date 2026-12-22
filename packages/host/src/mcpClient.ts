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
//
// A server that answers 401 or 403 has refused the credential it was sent. The
// refusal is remembered against that credential and the server is not asked
// again until the token or sign-in changes: a server that bans clients which
// keep presenting a bad token (Home Assistant's `ip_ban`) must not be given the
// chance to.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFileAtomicSync } from './atomicWrite.js';
import { TurnFailedError } from './providers/claude/limits.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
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
    throw new McpCredentialError(
      `MCP server "${spec.name}": its sign-in has expired and could not be renewed; sign in again (Settings → MCP)`,
      'Sign-in expired. Sign in again',
    );
  }
  return { Authorization: `Bearer ${shared.accessToken}` };
}

/** Whether Patch holds a token or a sign-in for this address. */
export function mcpCredentialHeld(url: string): boolean {
  return tokens[url] !== undefined || oauthCredentials[url] !== undefined;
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

/**
 * Servers that refused their credential, by server, with a fingerprint of the credential refused.
 * Only a new token or sign-in lifts it. Kept in a file beside the host's state when one is set, so
 * a restart neither asks the server again nor tells the user a second time: a host that updates
 * itself restarts often, and what is told "once" must survive that. The fingerprint is a hash;
 * the credential itself is never written.
 */
const rejections = new Map<string, string>();
let rejectionsPath: string | undefined;
let onRejected: ((spec: McpServerConfig, message: string) => void) | undefined;

const fingerprint = (connectionKey: string): string =>
  createHash('sha256').update(connectionKey).digest('hex');

/**
 * Keep refusals in `path` (undefined: in memory only, tests) and load what an earlier run kept.
 * A file that cannot be read is an error, not an empty record: starting empty would ask a server
 * that bans bad tokens again.
 */
export function setMcpRejectionStore(path: string | undefined): void {
  rejectionsPath = path;
  rejections.clear();
  if (path === undefined) return;
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${path} is not a record of refused MCP credentials`);
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') throw new Error(`${path}: entry ${key} is not a fingerprint`);
    rejections.set(key, value);
  }
}

function saveRejections(): void {
  if (rejectionsPath === undefined) return;
  writeFileAtomicSync(rejectionsPath, JSON.stringify(Object.fromEntries(rejections)), 0o600);
}

/** Told once each time a server first refuses its credential (not on the refusals that follow, nor after a restart). */
export function setMcpRejectionListener(
  listener: ((spec: McpServerConfig, message: string) => void) | undefined,
): void {
  onRejected = listener;
}

/** Forget every remembered refusal (tests). */
export function forgetMcpRejections(): void {
  rejections.clear();
  saveRejections();
}

const isRefusedCredential = (err: unknown): boolean =>
  err instanceof UnauthorizedError ||
  (err instanceof StreamableHTTPError && (err.code === 401 || err.code === 403));

/**
 * A server's credential is refused or expired: only a person giving it a new one changes that, so
 * it is never tried again. `settingsText` is what Settings shows on the server's row.
 */
export class McpCredentialError extends TurnFailedError {
  constructor(
    message: string,
    readonly settingsText: string,
  ) {
    super(message, undefined, false, true);
  }
}

function rejectionOf(spec: Extract<McpServerConfig, { url: string }>): McpCredentialError {
  const tokened = tokens[spec.url] !== undefined;
  return new McpCredentialError(
    `MCP server "${spec.name}" refused its credentials and is not being retried; ${tokened ? 'give it a new token' : 'sign in to it again'} (Settings → MCP)`,
    tokened
      ? 'Refused its token. Open it and paste a new one'
      : 'Refused its sign-in. Sign in again',
  );
}

/** A server answered 401 and Patch holds no credential for it: it needs a person to sign in. Nothing is remembered, so signing in is enough. */
export class McpNeedsAuthError extends Error {}

/** A connected client; `onToolsChanged` fires when the server says its tool list changed. */
export async function connectMcpClient(
  spec: McpServerConfig,
  opts: { timeoutMs: number; onToolsChanged?: () => void },
): Promise<Client> {
  const key = mcpConnectionKey(spec);
  const rejectionKey = JSON.stringify([spec.name, 'url' in spec ? spec.url : null]);
  if ('url' in spec && rejections.get(rejectionKey) === fingerprint(key)) throw rejectionOf(spec);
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
  try {
    await client.connect(transport, { timeout: opts.timeoutMs });
  } catch (err) {
    if (!('url' in spec) || !isRefusedCredential(err)) throw err;
    if (!mcpCredentialHeld(spec.url)) {
      throw new McpNeedsAuthError(`MCP server "${spec.name}" needs sign-in`);
    }
    const error = rejectionOf(spec);
    rejections.set(rejectionKey, fingerprint(key));
    saveRejections();
    onRejected?.(spec, error.message);
    throw error;
  }
  // The field the server sends at connect and Claude Code puts in the agent's prompt. Kept so the
  // context view can show it, labelled as what Patch's own connection was told.
  serverInstructions.set(spec.name, client.getInstructions() ?? null);
  return client;
}
