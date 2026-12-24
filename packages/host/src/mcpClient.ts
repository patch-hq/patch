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
import { McpServerConfig } from '@patch/wire';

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

/** Which servers the account has a token or sign-in for, and a mark that changes with it. */
let held = new Map<string, { rev: string; token: boolean }>();
let fetchCredential: ((urlDigest: string) => Promise<string>) | undefined;
let fetchServer: ((name: string) => Promise<string>) | undefined;

const digest = (url: string): string => createHash('sha256').update(url).digest('hex');

/** What the server says it holds for MCP servers, and how to ask for one. */
export function setMcpCredentials(
  next: readonly { urlDigest: string; rev: string; token: boolean }[],
  fetch: (urlDigest: string) => Promise<string>,
): void {
  held = new Map(next.map(({ urlDigest, rev, token }) => [urlDigest, { rev, token }]));
  fetchCredential = fetch;
}

/** How to ask for a whole definition of one of the account's servers. */
export function setMcpServerSource(fetch: (name: string) => Promise<string>): void {
  fetchServer = fetch;
}

/** Whether this is a server's stand-in (`held.ts` on the server): no command, environment or address of its own. */
function isStandIn(spec: { command: string } | { url: string }): boolean {
  return 'command' in spec
    ? spec.command.startsWith('held:')
    : spec.url.startsWith('https://held.invalid/');
}

/**
 * The definition to run or reach: asked of the server for one of the account's
 * servers, which this host only holds a stand-in for, and as given for any other.
 */
export async function resolveMcpSpec<S extends { name: string }>(
  spec: S & ({ command: string } | { url: string }),
): Promise<S> {
  if (!isStandIn(spec)) return spec;
  if (!fetchServer) throw new Error(`MCP server "${spec.name}": no server to ask for it`);
  const real = McpServerConfig.parse(JSON.parse(await fetchServer(spec.name)));
  return real as unknown as S;
}

/** The headers an HTTP server is sent, with its account token or sign-in asked for now. */
export async function mcpHttpHeaders(
  spec: Extract<McpServerConfig, { url: string }>,
): Promise<Record<string, string>> {
  if (!held.has(digest(spec.url)) || !fetchCredential) return {};
  try {
    return { Authorization: `Bearer ${await fetchCredential(digest(spec.url))}` };
  } catch (err) {
    throw new McpCredentialError(
      `MCP server "${spec.name}": ${(err as Error).message}`,
      (err as Error).message,
    );
  }
}

/** Whether Patch holds a token or a sign-in for this address. */
export function mcpCredentialHeld(url: string): boolean {
  return held.has(digest(url));
}

/** Identifies one connection: the same key is the same server, so one client serves it. */
export function mcpConnectionKey(spec: McpServerConfig): string {
  return 'url' in spec
    ? // A changed token, or a renewed sign-in, is a new connection.
      JSON.stringify([spec.name, spec.url, held.get(digest(spec.url))?.rev ?? null])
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
  writeFileAtomicSync(rejectionsPath, JSON.stringify(Object.fromEntries(rejections)));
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
  const tokened = held.get(digest(spec.url))?.token === true;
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
  asked: McpServerConfig,
  opts: { timeoutMs: number; onToolsChanged?: () => void },
): Promise<Client> {
  const spec = await resolveMcpSpec(asked);
  const key = mcpConnectionKey(spec);
  const rejectionKey = JSON.stringify([spec.name, 'url' in spec ? spec.url : null]);
  if ('url' in spec && rejections.get(rejectionKey) === fingerprint(key)) throw rejectionOf(spec);
  const transport =
    'url' in spec
      ? new StreamableHTTPClientTransport(new URL(spec.url), {
          requestInit: { headers: await mcpHttpHeaders(spec) },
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
